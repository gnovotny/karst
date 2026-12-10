/** One pinned compiler over an admitted virtual CSS closure. */
import { workCount } from "@karst/crypto/work";
import postcss from "postcss";
import { compile } from "tailwindcss";
import { parseCssGraph, printCssGraph, retainThemeDeclarations } from "./css-graph.js";
import type { ResolvedCssClosure } from "./resolver.js";
import {
  markGeneratedUtilitySource,
  markGeneratedUtilityOwners,
  prepareCatalogComposition,
} from "./style-rule-normalization.js";
import {
  loadStyleDesignSystem,
  styleRuleKeys,
  type StyleDesignSystem,
} from "./tailwind-style-order.js";
import type { CatalogCandidateStyleContract } from "./catalog-style-contract-value.js";
import { compareStyleRuleKeys, type StyleRuleKey } from "./style-rule-key.js";
import { INTERNAL_CSS_ENTRY_PATH } from "./css-entry.js";
import { catalogRuleOrderWarnings } from "./catalog-style-customization.js";
import { isPinnedTailwindStructuralMarker } from "./candidate-compiler.js";
import {
  catalogThemeDefinitionsCss,
  catalogThemeDiagnostic,
  isCatalogThemeGraph,
  missingCatalogThemeVariables,
  withCatalogTailwindRoot,
} from "./catalog-theme.js";
import { resolveTailwindStylesheet } from "./authority.js";
import type { ColdStyleDiagnostic } from "./cold-style-provider.js";
const PREFIX = "host://cold-style/";
/** The pinned Tailwind entry without its preflight (`@layer base`). */
function withoutPreflight(css: string): string {
  const root = postcss.parse(css);
  for (const node of [...root.nodes]) {
    if (
      node.type === "atrule" &&
      node.name === "layer" &&
      node.nodes !== undefined &&
      node.params.trim() === "base"
    )
      node.remove();
  }
  return root.toString();
}
export interface FrozenStyleCompiler {
  readonly designSystem: StyleDesignSystem;
  readonly catalogKeys: ReadonlyMap<string, StyleRuleKey>;
  /**
   * The closure compiles Tailwind utilities (a catalog project always does, from the pinned entry
   * when it lacks its own import). Without them no class produces a generated rule, so a catalog
   * class name is an ordinary authored class and importing the catalog theme cannot style it.
   */
  readonly generatesUtilities: boolean;
  readonly warnings: readonly ColdStyleDiagnostic[];
  keys(): ReadonlyMap<string, StyleRuleKey>;
  lastCss(): string | undefined;
  /**
   * Changes whenever a build changes the output text, a rule key or the unthemed catalog classes
   * behind `warnings`. An equal revision across builds means those builds left every later build's
   * output and warnings as they would have been without them: the pinned Tailwind compiler only
   * accumulates candidates, sorts its rules by a total order ending on the candidate name, and keeps
   * a candidate without a rule (or a theme variable mark that emits nothing) out of every output.
   * Variants parsed from such candidates enter Tailwind's dense variant ranks, but only by an
   * order-preserving shift of the ranks of the variants that rules use, which leaves every
   * comparison of their variant bitsets, and so the rule order, unchanged.
   */
  revision(): number;
  build(candidates: string[]): string;
}
/** Called between steps of an idle pre-build: settles when it may go on, rejects to stop it. */
export type StylePrebuildPace = () => Promise<void>;
/** A pre-build's work between paces, past which its next step pauses. */
const PREBUILD_STEP_MS = 2;
/** `pace` once more than `PREBUILD_STEP_MS` passed since the last pause. */
function pacer(pace: StylePrebuildPace): StylePrebuildPace {
  let since = -Infinity;
  return async () => {
    if (performance.now() - since <= PREBUILD_STEP_MS) return;
    await pace();
    since = performance.now();
  };
}
/** A pre-build whose pace rejected: the session closed. */
class PrebuildStopped extends Error {}
/**
 * What a compiler's Tailwind input fixes: the design system (with the placeholders of a prebuilt
 * catalog's missing theme variables) and the catalog classes' rule keys. Reads only fill the
 * system's caches, which change no answer, so compilers with equal input share one.
 */
interface DesignMaterial {
  readonly designSystem: StyleDesignSystem;
  readonly missingTheme: readonly string[];
  readonly catalogKeys: ReadonlyMap<string, StyleRuleKey>;
}
interface DesignMaterialEntry {
  readonly material: Promise<DesignMaterial>;
  /** A compiler waits on it: a paced pre-build runs its remaining steps without pausing. */
  demand(): void;
}
/**
 * The served epoch's, the current preparation's and a pre-built catalog one, with room to spare.
 * Entries are process-wide, like `program-styles.ts`'s epoch compilers: a service process serves
 * one project, and an entry is a function of its key alone, so a later session may take it.
 */
const RETAINED_DESIGN_MATERIALS = 4;
const designMaterials = new Map<string, DesignMaterialEntry>();
function designMaterial(
  key: string,
  load: (pace: StylePrebuildPace | undefined) => Promise<DesignMaterial>,
  pace?: StylePrebuildPace,
): Promise<DesignMaterial> {
  const prior = designMaterials.get(key);
  if (prior !== undefined) {
    designMaterials.delete(key);
    designMaterials.set(key, prior);
    if (pace !== undefined) return prior.material;
    prior.demand();
    // A pre-build its session's close stopped left no entry: load it here.
    return prior.material.catch((error: unknown) => {
      if (!(error instanceof PrebuildStopped)) throw error;
      return designMaterial(key, load);
    });
  }
  let demanded = false;
  let wake = () => {};
  const woken = new Promise<void>((resolve) => (wake = resolve));
  const stopped = (cause: unknown) => {
    throw new PrebuildStopped("style pre-build stopped", { cause });
  };
  const material = load(
    pace &&
      (async () => {
        if (!demanded) await Promise.race([pace().catch(stopped), woken]);
      }),
  );
  const entry: DesignMaterialEntry = {
    material,
    demand() {
      demanded = true;
      wake();
    },
  };
  designMaterials.set(key, entry);
  while (designMaterials.size > RETAINED_DESIGN_MATERIALS)
    designMaterials.delete(designMaterials.keys().next().value!);
  void material.catch(() => {
    if (designMaterials.get(key) === entry) designMaterials.delete(key);
  });
  return material;
}
async function catalogKeysOf(
  designSystem: StyleDesignSystem,
  candidates: readonly string[],
  pace: StylePrebuildPace | undefined,
): Promise<ReadonlyMap<string, StyleRuleKey>> {
  if (pace === undefined) return styleRuleKeys(designSystem, candidates);
  // A class's key depends on that class alone, so keying between paces gives the one-call map.
  const keys = new Map<string, StyleRuleKey>();
  for (const name of candidates) {
    await pace();
    for (const [owner, key] of styleRuleKeys(designSystem, [name]))
      if (!keys.has(owner)) keys.set(owner, key);
  }
  return keys;
}
/**
 * The Tailwind input of a compiler over `closure` and the key of its design material: the root
 * source and every stylesheet text the loader can return (pinned texts follow from the paths).
 */
function tailwindInput(
  closure: ResolvedCssClosure,
  transformedCss: Readonly<Record<string, string>>,
  catalogActive: boolean,
  catalogCss: "prebuilt" | "compiled",
  contract: CatalogCandidateStyleContract,
) {
  const byPath = new Map(closure.files.map((file) => [file.logicalPath, file]));
  const root = byPath.get(closure.root);
  if (root === undefined) throw new Error("resolved CSS closure has no root");
  const prebuilt = catalogActive && catalogCss === "prebuilt";
  const themePaths = new Set(
    closure.files
      .filter((file) => isCatalogThemeGraph(file.graph, contract))
      .map((file) => file.logicalPath),
  );
  // A catalog-importing graph without Tailwind (no project stylesheet) compiles from the pinned entry.
  const pinnedTailwind = catalogActive && !byPath.has("tailwindcss");
  const pinnedText = (path: string): string | undefined => {
    if (!pinnedTailwind) return undefined;
    const pinned = resolveTailwindStylesheet(path);
    return pinned.ok ? pinned.value.content : undefined;
  };
  const textOf = (path: string) => {
    // The prebuilt catalog stylesheet already carries the pinned preflight and the rules the
    // catalog theme emits; the project part re-emitting them would reset the catalog's base layer.
    const file = byPath.get(path);
    const pinned = file === undefined ? pinnedText(path) : undefined;
    const virtualText = file !== undefined && file.origin.source !== "frozen" ? file.text : pinned;
    if (prebuilt && virtualText !== undefined) {
      if (path === "tailwindcss/preflight.css") return "";
      if (path === "tailwindcss") return markGeneratedUtilitySource(withoutPreflight(virtualText));
    }
    if (pinned !== undefined) return markGeneratedUtilitySource(pinned);
    if (prebuilt && themePaths.has(path)) return catalogThemeDefinitionsCss(contract);
    const text = transformedCss[path] ?? file?.text;
    if (
      text === undefined ||
      !catalogActive ||
      file?.origin.source !== "frozen" ||
      file.origin.trustClass !== "open-workspace"
    )
      return text === undefined ? undefined : markGeneratedUtilitySource(text);
    const parsed = parseCssGraph({ source: text, logicalPath: path });
    if (!parsed.ok) throw new Error(`invalid authored CSS ${path}`);
    return markGeneratedUtilitySource(printCssGraph(retainThemeDeclarations(parsed.value.graph)));
  };
  const texts = new Map(closure.files.map((file) => [file.logicalPath, textOf(file.logicalPath)]));
  const options = {
    base: "host://cold-style-root/",
    async loadStylesheet(id: string, base: string) {
      const importer = base.startsWith(PREFIX)
        ? base.slice(PREFIX.length)
        : INTERNAL_CSS_ENTRY_PATH;
      const edge = closure.edges.find(
        (candidate) => candidate.importer === importer && candidate.specifier === id,
      );
      const path =
        edge?.logicalPath ?? (byPath.has(id) || pinnedText(id) !== undefined ? id : undefined);
      const content =
        path === undefined ? undefined : texts.has(path) ? texts.get(path) : textOf(path);
      if (path === undefined || content === undefined)
        throw new Error(`unresolved frozen stylesheet ${JSON.stringify(id)}`);
      return { path, base: `${PREFIX}${path}`, content };
    },
  };
  const source = withCatalogTailwindRoot(texts.get(root.logicalPath)!, !pinnedTailwind);
  const key = JSON.stringify([
    source,
    catalogActive,
    prebuilt,
    contract.id,
    closure.edges.map((edge) => [edge.importer, edge.specifier, edge.logicalPath]),
    [...texts],
  ]);
  const load = async (pace: StylePrebuildPace | undefined): Promise<DesignMaterial> => {
    await pace?.();
    workCount("style-engine.design-systems");
    const designSystem = await loadStyleDesignSystem(source, options);
    const missingTheme = catalogActive
      ? missingCatalogThemeVariables(designSystem.theme, contract)
      : [];
    // Prebuilt only: the catalog stylesheet defines these variables itself, so its semantic
    // utilities still need sort keys. The project compiler never sees the placeholders; KST_CATALOG_THEME_MISSING
    // reports the gap, which a stock build of this project would render unstyled.
    if (prebuilt)
      for (const variable of missingTheme) designSystem.theme.add(variable, `var(${variable})`, 4);
    const catalogKeys = catalogActive
      ? await catalogKeysOf(designSystem, contract.candidates, pace)
      : new Map<string, StyleRuleKey>();
    return { designSystem, missingTheme, catalogKeys };
  };
  return { source, options, key, load, prebuilt };
}

/**
 * Pre-builds, at idle, the design material and the catalog stylesheet split that the first
 * catalog-importing compile over `closure` takes (`transformedCss` empty, as a delivery's program
 * compiler passes it; a preparation's equals it when no stylesheet names an asset). A step pauses
 * on `pace` once it ran `PREBUILD_STEP_MS`; a compiler that needs the material meanwhile ends the
 * pauses of its load.
 */
export async function prebuildCatalogStyleMaterial(
  closure: ResolvedCssClosure,
  catalogCss: "prebuilt" | "compiled",
  contract: CatalogCandidateStyleContract,
  pace: StylePrebuildPace,
): Promise<void> {
  const step = pacer(pace);
  await step();
  const input = tailwindInput(closure, {}, true, catalogCss, contract);
  const { catalogKeys } = await designMaterial(input.key, input.load, step);
  if (input.prebuilt) await prepareCatalogComposition(contract.stylesheet.css, catalogKeys, step);
}

export async function createFrozenStyleCompiler(
  closure: ResolvedCssClosure,
  transformedCss: Readonly<Record<string, string>>,
  catalogActive: boolean,
  catalogCss: "prebuilt" | "compiled",
  contract: CatalogCandidateStyleContract,
): Promise<FrozenStyleCompiler> {
  const generatesUtilities =
    catalogActive || closure.files.some((file) => file.logicalPath === "tailwindcss");
  const input = tailwindInput(closure, transformedCss, catalogActive, catalogCss, contract);
  const { source, options, prebuilt } = input;
  const [compiler, { designSystem, missingTheme, catalogKeys }] = await Promise.all([
    compile(source, options),
    designMaterial(input.key, input.load),
  ]);
  const currentKeys = new Map(catalogKeys);
  const staticWarnings: readonly ColdStyleDiagnostic[] = [
    ...(prebuilt ? catalogRuleOrderWarnings(contract.stylesheet.utilityOrder, catalogKeys) : []),
    ...(missingTheme.length === 0
      ? []
      : [catalogThemeDiagnostic({ closure, missing: missingTheme })]),
  ];
  // Without a catalog import, catalog classes the project's Tailwind build produces no rule for.
  const catalogCandidates = new Set(contract.candidates);
  const unthemed = new Set<string>();
  const checked = new Set<string>();
  let css: string | undefined;
  let revision = 0;
  return {
    designSystem,
    catalogKeys,
    generatesUtilities,
    get warnings() {
      return unthemed.size === 0
        ? staticWarnings
        : [
            ...staticWarnings,
            catalogThemeDiagnostic({
              closure,
              missing: missingCatalogThemeVariables(designSystem.theme, contract),
              classes: [...unthemed],
            }),
          ];
    },
    keys: () => currentKeys,
    lastCss: () => css,
    revision: () => revision,
    build(candidates: string[]): string {
      const submitted = prebuilt
        ? candidates.filter((candidate) => !catalogCandidates.has(candidate))
        : candidates;
      if (!catalogActive && generatesUtilities) {
        for (const name of candidates) {
          // Structural markers (`group`, `peer`) never emit a rule, themed or not.
          if (
            !catalogCandidates.has(name) ||
            checked.has(name) ||
            isPinnedTailwindStructuralMarker(name)
          )
            continue;
          checked.add(name);
          if (designSystem.candidatesToCss([name])[0] == null) {
            unthemed.add(name);
            revision += 1;
          }
        }
      }
      for (const [name, key] of styleRuleKeys(designSystem, candidates)) {
        const existing = currentKeys.get(name);
        if (existing !== undefined && compareStyleRuleKeys(existing, key) === 0) continue;
        currentKeys.set(name, key);
        revision += 1;
      }
      if (catalogActive && catalogCss === "compiled" && css === undefined)
        submitted.push(...contract.candidates);
      if (css !== undefined && submitted.length === 0) return css;
      const built = markGeneratedUtilityOwners(compiler.build(submitted), currentKeys);
      if (built !== css) revision += 1;
      css = built;
      return css;
    },
  };
}

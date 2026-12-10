/** Disposable per-epoch compiler; never touches the project's add-only compiler frontier. */
import postcss from "postcss";
import { hashCanonicalId } from "@karst/crypto";
import type { ColdStyleCorpusV1, ColdStyleDiagnostic } from "./cold-style-provider.js";
import { styleEpochForCorpus } from "./cold-style-provider.js";
import {
  createFrozenStyleCompiler,
  prebuildCatalogStyleMaterial,
  type StylePrebuildPace,
} from "./frozen-style-compiler.js";
import { resolveCssGraph, type ResolvedCssClosure } from "./resolver.js";
import { isPinnedTailwindStructuralMarker } from "./candidate-compiler.js";
import {
  LIGHTNINGCSS_PACKAGE,
  NATIVE_SELECTION_POLICY_VERSION,
  type StyleCompileNativeAuthority,
} from "./native-authority.js";
import { optimizeCss, type CssTransformProvider } from "./optimizer.js";
import { inspectFinalCss } from "./css-inspect.js";
import {
  GENERATED_UTILITY_SUPPORTS,
  markGeneratedUtilityOwners,
  normalizeStyleRules,
} from "./style-rule-normalization.js";
import type { CatalogCandidateStyleContract } from "./catalog-style-contract-value.js";
import { pinnedColdStyleAuthority } from "./cold-style-runtime-internal.js";
import { verifyCatalogStyleContract } from "./catalog-style-contract.js";
import { catalogThemeDiagnostic, missingCatalogThemeVariables } from "./catalog-theme.js";
/** The stand-in stylesheet path of an unstyled project's program epoch. */
export { PROGRAM_DEFAULT_STYLESHEET_PATH } from "./catalog-theme.js";
export type { StylePrebuildPace };
import { styleRuleKeys, type StyleDesignSystem } from "./tailwind-style-order.js";
import { classNamesInSelector } from "./css-class-selectors.js";
import type { StyleRuleEntry, StyleSupportEntry, StyleRuleIndex } from "./style-rule-key.js";
/** Component class candidates delivered when program source first imports the catalog. */
export function programCatalogStyleCandidatesV1(
  contract: CatalogCandidateStyleContract,
): readonly string[] {
  return contract.candidates;
}

/**
 * The version of `index`'s algorithm (`buildIndex` and the `normalizeStyleRules` split it reads).
 * Bump it when a change gives another index for the same epoch and CSS: a publication names it in
 * its index file's path, and a compiler takes only a stored index of this version.
 */
export const PROGRAM_STYLE_INDEX_VERSION = 1;

export interface ProgramStyleCompileSuccess {
  readonly ok: true;
  readonly epochId: string;
  readonly candidates: readonly string[];
  readonly classes: readonly string[];
  readonly entries: readonly StyleRuleEntry[];
  readonly support: readonly StyleSupportEntry[];
}
export type ProgramStyleCompileResult =
  | ProgramStyleCompileSuccess
  | { readonly ok: false; readonly diagnostics: readonly ColdStyleDiagnostic[] };
export interface ProgramStyleCompiler {
  readonly epochId: string;
  filterCandidates(tokens: readonly string[]): readonly string[];
  compile(
    classes: readonly string[],
    coveredClasses?: readonly string[],
  ): ProgramStyleCompileResult;
  /**
   * `stored`, called only when this compiler has no index for `css`: the index a publication
   * stored for exactly `css`, used in place of a rebuild when its epoch is this one and its
   * version `PROGRAM_STYLE_INDEX_VERSION`.
   */
  index(css: string, stored?: () => StoredStyleRuleIndex | undefined): StyleRuleIndex;
}
export interface StoredStyleRuleIndex {
  readonly version: number;
  readonly index: StyleRuleIndex;
}
export interface ProgramStyleCompilerInput {
  readonly epochId: string;
  readonly corpus: ColdStyleCorpusV1;
  readonly native: StyleCompileNativeAuthority;
  readonly cssTransformProvider?: CssTransformProvider;
  /** The session's catalog style contract; the corpus must have been built under it. */
  readonly catalogContract: CatalogCandidateStyleContract;
}
/** The stylesheet closure `corpus` froze. */
function closureOf(corpus: ColdStyleCorpusV1) {
  const facts = corpus.providerInput;
  return resolveCssGraph({
    sources: facts.sources,
    bytes: facts.bytes,
    edges: facts.edges,
    packageCssExports: facts.packageCssExports,
    candidateDiscovery: corpus.candidateDiscovery,
  });
}
/**
 * For an epoch whose project does not import the catalog: pre-builds at idle the catalog style
 * material its first catalog import takes (`prebuildCatalogStyleMaterial`). Its stylesheet closure
 * does not depend on the import. False when there is nothing to pre-build.
 */
export async function prebuildCatalogStyleV1(
  corpus: ColdStyleCorpusV1,
  contract: CatalogCandidateStyleContract,
  pace: StylePrebuildPace,
): Promise<boolean> {
  if (corpus.catalogActive) return false;
  await pace();
  const resolved = closureOf(corpus);
  if (!resolved.ok) return false;
  await prebuildCatalogStyleMaterial(
    resolved.value,
    corpus.catalogCss ?? "prebuilt",
    contract,
    pace,
  );
  return true;
}
export async function createProgramStyleCompiler(
  input: ProgramStyleCompilerInput,
): Promise<ProgramStyleCompiler> {
  if (styleEpochForCorpus(input.corpus).epochId !== input.epochId)
    throw new Error(
      "KST_STYLE_TRANSFER_INVARIANT_BROKEN: program style epoch does not match its frozen corpus",
    );
  const contract = input.catalogContract;
  // A corpus built under another contract (a publication from before a catalog swap) would compile
  // with this contract's catalog under the other contract's epoch.
  const expected = pinnedColdStyleAuthority({
    native: input.native,
    sourceSelectionId: input.corpus.authority.sourceSelectionId,
    catalogActive: input.corpus.catalogActive,
    catalogCss: input.corpus.catalogCss ?? "prebuilt",
    catalogContract: contract,
  });
  if (expected.catalogAuthorityId !== input.corpus.authority.catalogAuthorityId) {
    throw new Error(
      "KST_STYLE_TRANSFER_INVARIANT_BROKEN: program style corpus names another catalog style contract",
    );
  }
  const catalogPin = verifyCatalogStyleContract(contract, undefined, input.native);
  if (!catalogPin.ok)
    throw Object.assign(
      new Error("KST_STYLE_TRANSFER_INVARIANT_BROKEN: program style catalog pin mismatch"),
      {
        diagnostics: [catalogPin.diagnostic],
      },
    );
  const resolved = closureOf(input.corpus);
  if (!resolved.ok)
    throw Object.assign(new Error("Program style CSS graph refused"), {
      diagnostics: resolved.diagnostics,
    });
  const closure = resolved.value;
  const compiler = await createFrozenStyleCompiler(
    closure,
    {},
    input.corpus.catalogActive,
    input.corpus.catalogCss ?? "prebuilt",
    contract,
  );
  const support = epochSupportSource(compiler.designSystem);
  const catalogCandidates = new Set(contract.candidates);
  const optimize = (css: string) =>
    optimizeCss({
      css,
      compile: {
        toolchain: { lightningcssVersion: LIGHTNINGCSS_PACKAGE.version },
        optimizerPreset: "lightning-two-pass-v1",
        selectedNative: {
          lightningcss: input.native.lightningcss,
          policyVersion: NATIVE_SELECTION_POLICY_VERSION,
        },
      },
      expectedNative: input.native,
      cssTransformProvider: input.cssTransformProvider,
    });
  // Results are a pure function of (epoch, class): each class compiles alone, so the cache never changes an answer.
  const cache = new Map<string, ClassCompileResult>();
  // The index is a pure function of this compiler (epoch, design system, catalog keys) and the CSS,
  // and is frozen with its rule rows: a publication whose CSS equals the previous one's shares it.
  let lastIndex: { readonly css: string; readonly index: StyleRuleIndex } | undefined;
  const filterCandidates = (tokens: readonly string[]) =>
    Object.freeze(
      [...new Set(tokens)]
        .filter(
          (name) =>
            isPinnedTailwindStructuralMarker(name) ||
            compiler.designSystem.candidatesToCss([name])[0] != null,
        )
        .sort(),
    );
  function compileOne(name: string): ClassCompileResult {
    const prior = cache.get(name);
    if (prior !== undefined) return prior;
    const result = compileClass(name);
    cache.set(name, result);
    return result;
  }
  function compileClass(name: string): ClassCompileResult {
    const raw = compiler.designSystem.candidatesToCss([name])[0];
    const key = styleRuleKeys(compiler.designSystem, [name]).get(name);
    if (raw == null || key === undefined)
      throw new Error(
        `KST_STYLE_TRANSFER_INVARIANT_BROKEN: program style class ${JSON.stringify(name)} produced no rule`,
      );
    const keys = new Map([[name, key]]);
    // Tailwind hoists the class's own @property rules to the root; everything else is the utility.
    const utility: string[] = [],
      hoisted: string[] = [];
    for (const node of postcss.parse(raw).nodes) {
      if (node.type === "comment") continue;
      (node.type === "atrule" && (node.name === "property" || node.name === "keyframes")
        ? hoisted
        : utility
      ).push(node.toString());
    }
    const utilityCss = utility.join("\n");
    // Only an authored `@utility` can declare nothing outside `@property`/`@keyframes`: the
    // optimizer then leaves no element rule to deliver.
    if (!declaresStyle(utilityCss)) return utilityWithoutRule(name, closure);
    const source = [
      ...support.dependencies(utilityCss, hoisted),
      markGeneratedUtilityOwners(
        `@layer utilities{@supports ${GENERATED_UTILITY_SUPPORTS}{${utilityCss}}}`,
        keys,
      ),
      ...hoisted,
    ].join("\n");
    const optimized = optimize(source);
    if (!optimized.ok) return { ok: false, diagnostics: wireDiagnostics(optimized.diagnostics) };
    const normalized = normalizeStyleRules(optimized.css, keys, { generated: "marked" });
    if (normalized.entries.length === 0 || normalized.rules.length !== normalized.entries.length)
      throw new Error(
        `KST_STYLE_TRANSFER_INVARIANT_BROKEN: program style class ${JSON.stringify(name)} has no keyed rule`,
      );
    const supportEntries = normalized.support.map((css) =>
      Object.freeze({ id: hashCanonicalId("b3:", new TextEncoder().encode(css)), css }),
    );
    for (const entry of [...normalized.entries, ...supportEntries]) {
      const inspected = inspectFinalCss({
        css: entry.css,
        trust: [{ logicalPath: "program/style.css", trustClass: "open-workspace" }],
      });
      if (!inspected.ok) return { ok: false, diagnostics: wireDiagnostics(inspected.diagnostics) };
    }
    return Object.freeze({
      ok: true,
      entries: Object.freeze(normalized.entries),
      support: Object.freeze(supportEntries),
    });
  }
  return Object.freeze({
    epochId: input.epochId,
    filterCandidates,
    compile(
      classes: readonly string[],
      coveredClasses: readonly string[] = [],
    ): ProgramStyleCompileResult {
      // Tokens that produce no rule are absent from `classes`; they are not refusals.
      const filtered = filterCandidates(classes),
        covered = new Set(coveredClasses);
      // Except catalog classes (an imported catalog component's, or used directly): in an epoch
      // that compiles Tailwind they produce a rule under the catalog theme, so here the epoch lacks
      // it and they would render unstyled. Without Tailwind no class produces a rule.
      const produced = new Set(filtered);
      const unthemed = !compiler.generatesUtilities
        ? []
        : [...new Set(classes)].filter(
            (name) => catalogCandidates.has(name) && !covered.has(name) && !produced.has(name),
          );
      if (unthemed.length > 0) {
        return Object.freeze({
          ok: false,
          diagnostics: Object.freeze([
            catalogThemeDiagnostic({
              closure,
              missing: missingCatalogThemeVariables(compiler.designSystem.theme, contract),
              classes: unthemed,
              message:
                "This program uses catalog classes the project CSS cannot style: import the catalog theme",
            }),
          ]),
        });
      }
      const entries: StyleRuleEntry[] = [],
        supports = new Map<string, StyleSupportEntry>(),
        diagnostics: ColdStyleDiagnostic[] = [];
      for (const name of filtered) {
        if (covered.has(name) || isPinnedTailwindStructuralMarker(name)) continue;
        const result = compileOne(name);
        // One refused class refuses the response: the wire has no partial success, and omitting a
        // requested rule would succeed silently wrong. Every refused class is reported.
        if (!result.ok) {
          diagnostics.push(...result.diagnostics);
          continue;
        }
        entries.push(...result.entries);
        for (const entry of result.support) supports.set(entry.id, entry);
      }
      if (diagnostics.length > 0)
        return Object.freeze({ ok: false, diagnostics: Object.freeze(diagnostics) });
      return Object.freeze({
        ok: true,
        epochId: input.epochId,
        candidates: Object.freeze([...new Set(classes)].sort()),
        classes: filtered,
        entries: Object.freeze(entries),
        support: Object.freeze([...supports.values()]),
      });
    },
    index(css: string, stored?: () => StoredStyleRuleIndex | undefined): StyleRuleIndex {
      if (lastIndex?.css === css) return lastIndex.index;
      const prior = stored?.();
      const index =
        prior?.version === PROGRAM_STYLE_INDEX_VERSION && prior.index.epochId === input.epochId
          ? prior.index
          : buildIndex(css);
      lastIndex = { css, index };
      return index;
    },
  });
  function buildIndex(css: string): StyleRuleIndex {
    // Discover generated candidates from selectors, not from scanner strings or the accumulator.
    const keys = new Map(compiler.catalogKeys);
    for (const [name, key] of styleRuleKeys(compiler.designSystem, selectorClasses(css)))
      keys.set(name, key);
    const normalized = normalizeStyleRules(css, keys, { generated: "marked" });
    return Object.freeze({
      epochId: input.epochId,
      utilityInsertionIndex: normalized.utilityInsertionIndex,
      rules: normalized.rules,
    });
  }
}
type ClassCompileResult =
  | {
      readonly ok: true;
      readonly entries: readonly StyleRuleEntry[];
      readonly support: readonly StyleSupportEntry[];
    }
  | { readonly ok: false; readonly diagnostics: readonly ColdStyleDiagnostic[] };
function declaresStyle(css: string): boolean {
  let found = false;
  postcss.parse(css).walkDecls((decl) => {
    for (
      let parent: postcss.Node | undefined = decl.parent;
      parent !== undefined;
      parent = parent.parent
    )
      if (parent instanceof postcss.AtRule && ["property", "keyframes"].includes(parent.name))
        return;
    found = true;
    return false;
  });
  return found;
}
/**
 * KST_STYLESHEET_SYNTAX_INVALID: the class's `@utility` holds only `@property` or `@keyframes` rules, so it styles no
 * element. `path` names the stylesheet that defines the utility.
 */
function utilityWithoutRule(name: string, closure: ResolvedCssClosure): ClassCompileResult {
  const path = closure.files.find((file) =>
    file.graph.nodes.some(
      (node) =>
        node.kind === "at-rule" &&
        node.name === "utility" &&
        (node.params === name ||
          (node.params.endsWith("-*") && name.startsWith(node.params.slice(0, -1)))),
    ),
  )?.logicalPath;
  return Object.freeze({
    ok: false,
    diagnostics: Object.freeze([
      Object.freeze({
        code: "KST_STYLESHEET_SYNTAX_INVALID",
        fault: "user",
        message: `@utility ${name} holds only @property or @keyframes rules, so the class styles no element: add a declaration to it or move those rules out of it`,
        repair: Object.freeze({
          id: "fix-stylesheet-syntax",
          params: Object.freeze({
            reason: "utility-without-rule",
            utility: name,
            ...(path === undefined ? {} : { path }),
          }),
        }),
      }),
    ]),
  });
}
function selectorClasses(css: string): readonly string[] {
  const names = new Set<string>();
  postcss.parse(css).walkRules((rule) => {
    for (const name of classNamesInSelector(rule.selector)) names.add(name);
  });
  return [...names];
}

/** Optimizer and final-CSS inspection diagnostics carry source sites; the coded wire shape keeps code, fault, message and repair. */
function wireDiagnostics(
  diagnostics: readonly {
    readonly code: string;
    readonly fault: "user" | "system";
    readonly message: string;
    readonly repair: { readonly id: string; readonly params?: Readonly<Record<string, unknown>> };
  }[],
): readonly ColdStyleDiagnostic[] {
  return Object.freeze(
    diagnostics.map(({ code, fault, message, repair }) =>
      Object.freeze({
        code,
        fault,
        message,
        repair: Object.freeze({ id: repair.id, params: repair.params ?? {} }),
      }),
    ),
  );
}

const THEME_REFERENCE = 2; // Tailwind ThemeOptions.REFERENCE: never emitted.
const VARIABLE_REFERENCE = /var\(\s*(--[^\s,()]+)/gu;
interface TailwindAstNode {
  readonly kind: string;
  readonly name?: string;
  readonly params?: string;
  readonly selector?: string;
  readonly property?: string;
  readonly value?: string;
  readonly important?: boolean;
  readonly nodes?: readonly TailwindAstNode[];
}
function printTailwindAst(node: TailwindAstNode): string {
  const children = (node.nodes ?? []).map(printTailwindAst).join("");
  if (node.kind === "declaration")
    return node.value === undefined
      ? ""
      : `${node.property}:${node.value}${node.important ? " !important" : ""};`;
  if (node.kind === "rule") return `${node.selector}{${children}}`;
  if (node.kind === "at-rule")
    return `${node.name}${node.params ? ` ${node.params}` : ""}{${children}}`;
  return node.kind === "context" || node.kind === "at-root" ? children : "";
}
/**
 * Theme variables and theme keyframes a class depends on, selected as Tailwind's build selects them
 * (used variables and their variable dependencies; keyframes named by `animation` or `--animate-*`),
 * but from this class alone.
 */
function epochSupportSource(ds: StyleDesignSystem) {
  const variables = new Map<string, string>();
  for (const [key, entry] of ds.theme.entries()) {
    if ((entry.options & THEME_REFERENCE) !== 0) continue;
    const name = ds.theme.prefixKey(key);
    // Semantic placeholders exist only for candidate filtering; the authored sheet defines them.
    if (entry.value.trim() === `var(${name})`) continue;
    variables.set(name, entry.value);
  }
  const animatePrefix = ds.theme.prefixKey("--animate-");
  const keyframes = (ds.theme.getKeyframes() as readonly TailwindAstNode[]).map((node) => ({
    name: node.params ?? "",
    css: printTailwindAst(node),
  }));
  return Object.freeze({
    dependencies(utilityCss: string, hoisted: readonly string[]): readonly string[] {
      const used = new Set<string>(),
        names = new Set<string>();
      const addNames = (value: string) => {
        for (const token of value.split(/[\s,]+/u)) if (token !== "") names.add(token);
      };
      const visit = (text: string): void => {
        for (const match of text.matchAll(VARIABLE_REFERENCE)) {
          const name = match[1]!,
            value = variables.get(name);
          if (value === undefined || used.has(name)) continue;
          used.add(name);
          visit(value);
          if (name.startsWith(animatePrefix)) addNames(value);
        }
      };
      visit(utilityCss);
      for (const css of hoisted) visit(css);
      postcss.parse(utilityCss).walkDecls("animation", (decl) => addNames(decl.value));
      const frames: string[] = [];
      for (let grew = true; grew;) {
        grew = false;
        for (const frame of keyframes) {
          if (!names.has(frame.name) || frames.includes(frame.css)) continue;
          frames.push(frame.css);
          visit(frame.css);
          grew = true;
        }
      }
      const declarations = [...variables]
        .filter(([name]) => used.has(name))
        .map(([name, value]) => `${name}:${value};`)
        .join("");
      // Keep theme keyframe order so a redefined name resolves as in a stock build.
      const ordered = keyframes
        .filter((frame) => frames.includes(frame.css))
        .map((frame) => frame.css);
      return [
        ...(declarations === "" ? [] : [`@layer theme{:root,:host{${declarations}}}`]),
        ...ordered,
      ];
    },
  });
}

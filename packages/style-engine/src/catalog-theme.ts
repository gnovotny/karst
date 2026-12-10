/**
 * The catalog theme a project imports as `karst/catalog/theme.css`. It is recognized by the
 * graph identity of the exact bytes the catalog stylesheet was compiled with, never by path.
 */
import postcss from "postcss";
import type { ColdStyleDiagnostic } from "./cold-style-provider.js";
import {
  CATALOG_THEME_SPECIFIER,
  type CatalogCandidateStyleContract,
} from "./catalog-style-contract-value.js";
import { parseCssGraph, cssGraphIdOf, type CssGraph } from "./css-graph.js";
import { INTERNAL_CSS_ENTRY_PATH } from "./css-entry.js";
import type { ResolvedCssClosure } from "./resolver.js";

/**
 * The root a catalog-importing project compiles from. Catalog rules need Tailwind (sort keys, and
 * the rules themselves in compiled mode), so a CSS graph that never imports `tailwindcss` (a project
 * with no stylesheet) gets the pinned entry ahead of its own root.
 */
export function withCatalogTailwindRoot(root: string, importsTailwind: boolean): string {
  return importsTailwind ? root : `@import "tailwindcss";\n${root}`;
}

/** Values derived from one contract's theme, kept for the most recent contract id. */
let derived: { readonly contractId: string; graphId?: string; definitions?: string } | undefined;
function derivedFor(contract: CatalogCandidateStyleContract) {
  if (derived?.contractId !== contract.id) derived = { contractId: contract.id };
  return derived;
}

function catalogThemeGraphId(contract: CatalogCandidateStyleContract): string {
  const slot = derivedFor(contract);
  if (slot.graphId === undefined) {
    const parsed = parseCssGraph({
      source: contract.stylesheet.theme.css,
      logicalPath: "src/theme.css",
    });
    if (!parsed.ok)
      throw new Error("KST_STYLE_COMPILER_PIN_MISMATCH: pinned catalog theme does not parse");
    slot.graphId = cssGraphIdOf(parsed.value.graph);
  }
  return slot.graphId;
}

export function isCatalogThemeGraph(
  graph: CssGraph,
  contract: CatalogCandidateStyleContract,
): boolean {
  return cssGraphIdOf(graph) === catalogThemeGraphId(contract);
}

export function isCatalogThemeCss(text: string, contract: CatalogCandidateStyleContract): boolean {
  const parsed = parseCssGraph({ source: text });
  return parsed.ok && isCatalogThemeGraph(parsed.value.graph, contract);
}

/**
 * The theme without the rules it emits on its own (palettes and `@layer base`). In prebuilt mode
 * the catalog stylesheet already carries those rules, compiled from these exact bytes, so the
 * project part keeps only what its design system reads: imports, variants and `@theme`.
 */
export function catalogThemeDefinitionsCss(contract: CatalogCandidateStyleContract): string {
  const slot = derivedFor(contract);
  if (slot.definitions === undefined) {
    const root = postcss.parse(contract.stylesheet.theme.css);
    for (const node of [...root.nodes]) {
      if (node.type === "rule" || (node.type === "atrule" && node.name === "layer")) node.remove();
    }
    slot.definitions = root.toString();
  }
  return slot.definitions;
}

/**
 * The stand-in stylesheet of the program style epoch of a project with no CSS. It is not a project
 * file, so a repair against it creates the project's stylesheet instead.
 */
export const PROGRAM_DEFAULT_STYLESHEET_PATH = ".karst/program-default.css";

/** The project stylesheet the repair edits: the first CSS file the virtual entry imports. */
export function projectMainStylesheet(closure: ResolvedCssClosure | undefined): string | undefined {
  const path = closure?.edges.find(
    (edge) =>
      edge.importer === INTERNAL_CSS_ENTRY_PATH && edge.resolutionKind === "project-relative",
  )?.logicalPath;
  return path === PROGRAM_DEFAULT_STYLESHEET_PATH ? undefined : path;
}

/** Repair params cross surfaces that stringify arrays and bound each string to 512 bytes. */
const SAMPLE_JSON_BYTES = 384;
function sample(values: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const value of [...values].sort()) {
    if (JSON.stringify([...out, value]).length > SAMPLE_JSON_BYTES) break;
    out.push(value);
  }
  return Object.freeze(out);
}

/**
 * KST_CATALOG_THEME_MISSING: catalog classes need the catalog theme's semantic variables and the project's CSS does
 * not define them. Repair `import-catalog-theme` inserts the theme import after
 * `@import "tailwindcss"` in the project's main stylesheet, or creates that stylesheet. `missing` and
 * `classes` are sorted prefixes bounded for the public repair surface; the counts are exact.
 */
export function catalogThemeDiagnostic(input: {
  readonly closure?: ResolvedCssClosure;
  readonly missing: readonly string[];
  readonly classes?: readonly string[];
  readonly message?: string;
}): ColdStyleDiagnostic {
  const stylesheet = projectMainStylesheet(input.closure);
  return Object.freeze({
    code: "KST_CATALOG_THEME_MISSING",
    fault: "user",
    message:
      input.message ??
      "Catalog classes need the catalog theme; the project CSS does not define its semantic variables",
    repair: Object.freeze({
      id: "import-catalog-theme",
      params: Object.freeze({
        stylesheet: stylesheet ?? "src/app.css",
        create: stylesheet === undefined,
        after: '@import "tailwindcss";',
        insert: `@import "${CATALOG_THEME_SPECIFIER}";`,
        missing: sample(input.missing),
        missingCount: input.missing.length,
        ...(input.classes === undefined
          ? {}
          : { classes: sample(input.classes), classCount: input.classes.length }),
      }),
    }),
  });
}

/** Catalog semantic variables the design system lacks. */
export function missingCatalogThemeVariables(
  theme: { get(keys: `--${string}`[]): unknown },
  contract: CatalogCandidateStyleContract,
): readonly string[] {
  return contract.requiredSemanticVariables.filter(
    (variable) => theme.get([variable as `--${string}`]) === null,
  );
}

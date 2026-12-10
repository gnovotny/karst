#!/usr/bin/env -S pnpm exec tsx
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import * as ts from "@typescript/typescript6";
import { __unstable__loadDesignSystem, compile as compileTailwind } from "tailwindcss";

import { hashCanonicalId } from "../packages/crypto/src/js-primitives.ts";
import { CATALOG_PUBLIC_SURFACE } from "../packages/catalog/src/solid-roster/catalog-surface.ts";
import type { CatalogPublicSurfaceClassification } from "../packages/catalog/src/solid-roster/public-surface.ts";
import {
  PINNED_TAILWIND_ASSETS,
  TAILWIND_PACKAGE,
} from "../packages/style-engine/src/tailwind-assets.gen.ts";
import { discoverProjectCandidates } from "../packages/style-engine/src/oxide-scanner.ts";
import {
  OXIDE_PACKAGE,
  LIGHTNINGCSS_PACKAGE,
  type StyleCompileNativeAuthority,
  NATIVE_SELECTION_POLICY_VERSION,
} from "../packages/style-engine/src/native-authority.ts";
import { optimizeCss, OPTIMIZER_PRESET_ID } from "../packages/style-engine/src/optimizer.ts";
import { inspectFinalCss } from "../packages/style-engine/src/css-inspect.ts";
import {
  markGeneratedUtilitySource,
  markGeneratedUtilityOwners,
  normalizeStyleRules,
} from "../packages/style-engine/src/style-rule-normalization.ts";
import {
  loadStyleDesignSystem,
  styleRuleKeys,
} from "../packages/style-engine/src/tailwind-style-order.ts";
import {
  CATALOG_STYLE_CONTRACT_SCHEMA,
  CATALOG_THEME_SPECIFIER,
  catalogStyleContractId,
} from "../packages/style-engine/src/catalog-style-contract-schema.ts";
import { hostNativeBindingName } from "../packages/style-engine/src/native-binding-names.mjs";
import { packageLockIntegrity } from "./check-style-native-pins.mjs";
import { writeFileIfChanged } from "./write-if-changed.mjs";
import {
  loadCatalogProgram as loadFreshCatalogProgram,
  type LoadedCatalogProgram,
} from "./catalog-program.mts";
export type { LoadedCatalogProgram } from "./catalog-program.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const CATALOG_ROOT = join(REPO, "packages/catalog");
const CATALOG_SOURCE_ROOT = join(CATALOG_ROOT, "src");
const STYLE_ENGINE_SOURCE_ROOT = join(REPO, "packages/style-engine/src");
const PUBLIC_ROOT = join(CATALOG_SOURCE_ROOT, "index.ts");
const TEMPLATE_SOURCE_ROOT = join(CATALOG_SOURCE_ROOT, "templates");
/** Stub modules: filled into applications like templates; the directory may not exist yet. */
const STUB_SOURCE_ROOT = join(CATALOG_SOURCE_ROOT, "stubs");
const PUBLIC_SURFACE_SOURCE = join(CATALOG_SOURCE_ROOT, "solid-roster/public-surface.ts");
/** The project-facing catalog theme, installed as `karst/catalog/theme.css`. */
const THEME_SOURCE = join(CATALOG_SOURCE_ROOT, "theme.css");
/** The catalog stylesheet's compile input: exactly what a starter project's app.css imports. */
export const CATALOG_COMPILE_CSS = `@import "tailwindcss";\n@import "${CATALOG_THEME_SPECIFIER}";\n`;
const SCANNER_SOURCE = join(REPO, "packages/style-engine/src/oxide-scanner.ts");
const DEFAULT_OUTPUT = join(STYLE_ENGINE_SOURCE_ROOT, "catalog-style-contract.gen.ts");
const DERIVATION_POLICY = Object.freeze({
  version: "tailwind-theme-semantic-derivation-v1",
  semanticRoots: Object.freeze({
    "--animate-*": Object.freeze(["animate"]),
    "--color-*": Object.freeze([
      "accent",
      "bg",
      "border",
      "border-b",
      "border-l",
      "border-r",
      "border-t",
      "border-x",
      "border-y",
      "caret",
      "decoration",
      "divide",
      "fill",
      "from",
      "outline",
      "ring",
      "ring-offset",
      "shadow",
      "stroke",
      "text",
      "to",
      "via",
    ]),
  }),
  outputNamespaces: Object.freeze([
    Object.freeze({ namespace: "--animate-*", disposition: "required-semantic" }),
    Object.freeze({ namespace: "--color-*", disposition: "required-semantic" }),
    Object.freeze({ namespace: "--tw-*", disposition: "tailwind-internal" }),
    Object.freeze({ namespace: "--kb-*", disposition: "component-runtime" }),
    Object.freeze({ namespace: "--sidebar-*", disposition: "component-runtime" }),
    Object.freeze({ namespace: "--skeleton-*", disposition: "component-runtime" }),
  ]),
  ignoredCandidateNamespaces: Object.freeze([
    "--aspect",
    "--grid-column",
    "--grid-row",
    "--transition-duration",
  ]),
});
const utf8 = new TextEncoder();
const decoder = new TextDecoder();
const karstRequire = createRequire(join(REPO, "packages/karst/package.json"));
const TW_ANIMATE_PACKAGE = Object.freeze({ name: "tw-animate-css", version: "1.2.8" });
const TW_ANIMATE_CSS = karstRequire.resolve(TW_ANIMATE_PACKAGE.name);

function contentId(bytes: Uint8Array): string {
  return hashCanonicalId("b3:", bytes);
}

function canonicalId(value: unknown): string {
  return contentId(utf8.encode(JSON.stringify(value)));
}

function isPinnedTailwindStructuralMarker(candidate: string): boolean {
  const slash = candidate.indexOf("/");
  const root = slash === -1 ? candidate : candidate.slice(0, slash);
  if (root !== "group" && root !== "peer") return false;
  return slash === -1 || /^[A-Za-z0-9_.%-]+$/u.test(candidate.slice(slash + 1));
}

/** The catalog theme bytes as read from source; `readSource` lets tests substitute them. */
export function readCatalogThemeCss(
  readSource: (absolutePath: string) => Buffer = (path) => readFileSync(path),
): string {
  return readSource(THEME_SOURCE).toString("utf8");
}

export function generatorTailwindLoader(markUtilities = false, themeCss?: string) {
  return {
    base: "host://catalog-style-generator/",
    async loadStylesheet(id: string) {
      if (id === TW_ANIMATE_PACKAGE.name) {
        return {
          path: id,
          content: readFileSync(TW_ANIMATE_CSS, "utf8"),
          base: "host://catalog-style-generator/",
        };
      }
      if (id === CATALOG_THEME_SPECIFIER) {
        return {
          path: id,
          content: themeCss ?? readCatalogThemeCss(),
          base: "host://catalog-style-generator/",
        };
      }
      const normalized = id.startsWith("./") ? `tailwindcss/${id.slice(2)}` : id;
      if (!(normalized in PINNED_TAILWIND_ASSETS)) {
        throw new CatalogStyleGenerationError(`Tailwind requested an unpinned stylesheet: ${id}`);
      }
      const asset = PINNED_TAILWIND_ASSETS[normalized as keyof typeof PINNED_TAILWIND_ASSETS];
      return {
        path: normalized,
        content: markUtilities
          ? markGeneratedUtilitySource(decoder.decode(asset.bytes))
          : decoder.decode(asset.bytes),
        base: "host://catalog-style-generator/",
      };
    },
  };
}

const DERIVATION_POLICY_ID = canonicalId(DERIVATION_POLICY);

export class CatalogStyleGenerationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogStyleGenerationError";
  }
}

interface Arguments {
  readonly check: boolean;
  readonly output: string;
}

export interface CatalogRuntimeSource {
  readonly logicalPath: string;
  readonly contentId: string;
  readonly byteLength: number;
  readonly content: string;
  readonly extension: string;
}

export interface CatalogCandidateStyleContractProjection {
  readonly schema: typeof CATALOG_STYLE_CONTRACT_SCHEMA;
  readonly scanner: {
    readonly package: string;
    readonly version: string;
    readonly integrity: string;
    readonly adapterContentId: string;
    readonly adapterPolicy: "virtual-oxide-v1";
    readonly nativeSelectionPolicy: string;
  };
  readonly tailwind: {
    readonly package: string;
    readonly version: string;
    readonly integrity: string;
    readonly derivationPolicyId: string;
  };
  readonly optimizer: {
    readonly package: string;
    readonly version: string;
    readonly presetId: string;
  };
  readonly stylesheet: {
    readonly contentId: string;
    readonly byteLength: number;
    readonly css: string;
    readonly compileCss: string;
    readonly utilityOrder: readonly string[];
    readonly theme: CatalogThemeStylesheet;
    readonly twAnimate: {
      readonly package: string;
      readonly version: string;
      readonly integrity: string;
      readonly contentId: string;
      readonly css: string;
    };
  };
  readonly candidates: readonly string[];
  readonly requiredSemanticVariables: readonly string[];
}

export interface CatalogThemeStylesheet {
  readonly specifier: typeof CATALOG_THEME_SPECIFIER;
  readonly logicalPath: "src/theme.css";
  readonly contentId: string;
  readonly byteLength: number;
  readonly css: string;
}

export interface CatalogCandidateStyleContract extends CatalogCandidateStyleContractProjection {
  readonly id: string;
}

export interface BuildCatalogCandidateStyleContractOptions {
  readonly readSource?: (absolutePath: string) => Buffer;
  readonly classification?: CatalogPublicSurfaceClassification;
  readonly catalogProgram?: LoadedCatalogProgram;
}

function parseArguments(argv: readonly string[]): Arguments {
  let check = false;
  let output = DEFAULT_OUTPUT;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") check = true;
    else if (argument === "--output") {
      const value = argv[(index += 1)];
      if (value === undefined || value.startsWith("--")) {
        throw new CatalogStyleGenerationError("--output requires a path");
      }
      output = resolve(REPO, value);
    } else {
      throw new CatalogStyleGenerationError(`unknown argument: ${argument}`);
    }
  }
  return { check, output };
}

function bytewise(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function toPosix(path: string): string {
  return path.replaceAll(sep, "/");
}

function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function exactPopulation(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  const actualSet = new Set(actual);
  const expectedSet = new Set(expected);
  const missing = expected.filter((name) => !actualSet.has(name)).sort(bytewise);
  const extra = actual.filter((name) => !expectedSet.has(name)).sort(bytewise);
  if (actual.length !== actualSet.size || expected.length !== expectedSet.size) {
    throw new CatalogStyleGenerationError(`${label} contains duplicate rows`);
  }
  if (missing.length !== 0 || extra.length !== 0) {
    throw new CatalogStyleGenerationError(
      `${label} mismatch: missing=[${missing.join(",")}] extra=[${extra.join(",")}]`,
    );
  }
}

export function loadCatalogProgram(): LoadedCatalogProgram {
  try {
    return loadFreshCatalogProgram();
  } catch (error) {
    throw new CatalogStyleGenerationError(error instanceof Error ? error.message : String(error));
  }
}

function publicValueExportNames(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
): readonly string[] {
  const module = checker.getSymbolAtLocation(sourceFile);
  if (module === undefined)
    throw new CatalogStyleGenerationError("catalog public root is not a module");
  const names: string[] = [];
  for (const exported of checker.getExportsOfModule(module)) {
    if (exported.getName() === "default") {
      throw new CatalogStyleGenerationError("catalog public root has a default runtime export");
    }
    const symbol =
      (exported.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(exported) : exported;
    const valueFlags =
      ts.SymbolFlags.Function |
      ts.SymbolFlags.Variable |
      ts.SymbolFlags.Class |
      ts.SymbolFlags.Enum |
      ts.SymbolFlags.ConstEnum |
      ts.SymbolFlags.ValueModule;
    if ((symbol.flags & valueFlags) !== 0 && (symbol.flags & ts.SymbolFlags.Prototype) === 0) {
      names.push(exported.getName());
    }
  }
  return names.sort(bytewise);
}

export function validateSelectedPublicRoot(input: {
  readonly checker: ts.TypeChecker;
  readonly publicRoot: ts.SourceFile;
  readonly classification?: CatalogPublicSurfaceClassification;
}): void {
  const classification = input.classification ?? CATALOG_PUBLIC_SURFACE;
  const components = [...classification.components];
  const utilities = classification.utilities.map((row) => {
    if (
      typeof row.exportName !== "string" ||
      row.exportName.length === 0 ||
      (row.kind !== "callable" && row.kind !== "value") ||
      typeof row.reason !== "string" ||
      row.reason.trim().length === 0
    ) {
      throw new CatalogStyleGenerationError("catalog public utility classification is malformed");
    }
    return row.exportName;
  });
  for (const name of components) {
    if (typeof name !== "string" || name.length === 0) {
      throw new CatalogStyleGenerationError("catalog component classification is malformed");
    }
  }
  const selected = [...components, ...utilities];
  exactPopulation(
    publicValueExportNames(input.checker, input.publicRoot),
    selected,
    "catalog public root",
  );
  for (const row of classification.privateRuntime) {
    if (
      typeof row.exportName !== "string" ||
      row.exportName.length === 0 ||
      typeof row.reason !== "string" ||
      row.reason.trim().length === 0
    ) {
      throw new CatalogStyleGenerationError("catalog private runtime classification is malformed");
    }
    if (selected.includes(row.exportName)) {
      throw new CatalogStyleGenerationError(`private runtime export is public: ${row.exportName}`);
    }
  }
}

function importHasRuntime(importClause: ts.ImportClause | undefined): boolean {
  if (importClause === undefined) return true;
  if (importClause.isTypeOnly) return false;
  if (importClause.name !== undefined) return true;
  const bindings = importClause.namedBindings;
  if (bindings === undefined || ts.isNamespaceImport(bindings)) return true;
  return bindings.elements.some((element) => !element.isTypeOnly);
}

function exportHasRuntime(declaration: ts.ExportDeclaration): boolean {
  if (declaration.isTypeOnly) return false;
  const clause = declaration.exportClause;
  if (clause === undefined || !ts.isNamedExports(clause)) return true;
  return clause.elements.some((element) => !element.isTypeOnly);
}

function runtimeSpecifiers(sourceFile: ts.SourceFile): readonly string[] {
  const specifiers: string[] = [];
  for (const statement of sourceFile.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      importHasRuntime(statement.importClause)
    ) {
      specifiers.push(statement.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      exportHasRuntime(statement)
    ) {
      specifiers.push(statement.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(statement) &&
      !statement.isTypeOnly &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      statement.moduleReference.expression !== undefined &&
      ts.isStringLiteral(statement.moduleReference.expression)
    ) {
      specifiers.push(statement.moduleReference.expression.text);
    }
  }
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0]!)
    ) {
      specifiers.push(node.arguments[0]!.text);
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
  return [...new Set(specifiers)];
}

function resolveRuntimeModule(
  program: ts.Program,
  parsed: ts.ParsedCommandLine,
  importer: ts.SourceFile,
  specifier: string,
): ts.SourceFile | null {
  const resolved = ts.resolveModuleName(
    specifier,
    importer.fileName,
    parsed.options,
    ts.sys,
  ).resolvedModule;
  if (resolved === undefined) {
    if (specifier.startsWith(".")) {
      throw new CatalogStyleGenerationError(
        `catalog runtime module does not resolve: ${toPosix(importer.fileName)} -> ${specifier}`,
      );
    }
    return null;
  }
  const absolute = resolve(resolved.resolvedFileName);
  if (!inside(CATALOG_SOURCE_ROOT, absolute)) return null;
  if (!specifier.startsWith(".")) {
    throw new CatalogStyleGenerationError(
      `catalog runtime module must use a package-local relative import: ${specifier}`,
    );
  }
  if (resolved.isExternalLibraryImport || absolute.endsWith(".d.ts")) {
    throw new CatalogStyleGenerationError(
      `catalog runtime import resolved to declarations only: ${specifier}`,
    );
  }
  const source = program.getSourceFile(absolute) ?? program.getSourceFile(toPosix(absolute));
  if (source === undefined) {
    throw new CatalogStyleGenerationError(
      `catalog runtime module is absent from the Program: ${specifier}`,
    );
  }
  return source;
}

export function catalogRuntimeSourceClosure(input: {
  readonly program: ts.Program;
  readonly parsed: ts.ParsedCommandLine;
  readonly publicRoot: ts.SourceFile;
  readonly readSource?: (absolutePath: string) => Buffer;
}): readonly CatalogRuntimeSource[] {
  const readSource = input.readSource ?? ((absolutePath: string) => readFileSync(absolutePath));
  const queue = [input.publicRoot];
  const visited = new Set<string>();
  const sources: CatalogRuntimeSource[] = [];
  while (queue.length !== 0) {
    const sourceFile = queue.shift()!;
    const absolute = resolve(sourceFile.fileName);
    if (visited.has(absolute)) continue;
    visited.add(absolute);
    if (!inside(CATALOG_SOURCE_ROOT, absolute)) {
      throw new CatalogStyleGenerationError(
        `catalog source closure escaped src: ${toPosix(absolute)}`,
      );
    }
    const bytes = readSource(absolute);
    const logicalPath = toPosix(relative(CATALOG_ROOT, absolute));
    sources.push({
      logicalPath,
      contentId: contentId(bytes),
      byteLength: bytes.byteLength,
      content: bytes.toString("utf8"),
      extension: extname(absolute).slice(1),
    });
    for (const specifier of runtimeSpecifiers(sourceFile)) {
      const resolved = resolveRuntimeModule(input.program, input.parsed, sourceFile, specifier);
      if (resolved !== null) queue.push(resolved);
    }
  }
  return Object.freeze(
    sources.sort((left, right) => bytewise(left.logicalPath, right.logicalPath)),
  );
}

/**
 * Catalog template modules (hand-written and derived element templates) and stubs. They are not runtime
 * imports of the public root, but their fills are copied into programs, so their class
 * candidates belong to the shipped catalog stylesheet. Generated `.gen.ts` tables are excluded.
 */
export function catalogTemplateSources(
  input: {
    readonly readSource?: (absolutePath: string) => Buffer;
  } = {},
): readonly CatalogRuntimeSource[] {
  const readSource = input.readSource ?? ((absolutePath: string) => readFileSync(absolutePath));
  const sources: CatalogRuntimeSource[] = [];
  for (const entry of [
    TEMPLATE_SOURCE_ROOT,
    ...(existsSync(STUB_SOURCE_ROOT) ? [STUB_SOURCE_ROOT] : []),
  ].flatMap((root) => readdirSync(root, { recursive: true, withFileTypes: true }))) {
    if (!entry.isFile() || !entry.name.endsWith(".tsx")) continue;
    const absolute = join(entry.parentPath, entry.name);
    const bytes = readSource(absolute);
    sources.push({
      logicalPath: toPosix(relative(CATALOG_ROOT, absolute)),
      contentId: contentId(bytes),
      byteLength: bytes.byteLength,
      content: bytes.toString("utf8"),
      extension: "tsx",
    });
  }
  if (sources.length === 0)
    throw new CatalogStyleGenerationError("catalog template sources are empty");
  return Object.freeze(
    sources.sort((left, right) => bytewise(left.logicalPath, right.logicalPath)),
  );
}

/** The scanned source set: the runtime closure plus every catalog template module. */
function catalogStyleSources(
  runtime: readonly CatalogRuntimeSource[],
  templates: readonly CatalogRuntimeSource[],
): readonly CatalogRuntimeSource[] {
  const runtimePaths = new Set(runtime.map((source) => source.logicalPath));
  const overlap = templates.find((source) => runtimePaths.has(source.logicalPath));
  if (overlap !== undefined) {
    throw new CatalogStyleGenerationError(
      `catalog template is also a runtime source: ${overlap.logicalPath}`,
    );
  }
  return Object.freeze(
    [...runtime, ...templates].sort((left, right) => bytewise(left.logicalPath, right.logicalPath)),
  );
}

interface ParsedCandidate {
  readonly kind: string;
  readonly root?: string;
  readonly value?: { readonly kind?: string; readonly value?: string } | null;
}

type LoadedTailwindDesignSystem = Awaited<ReturnType<typeof __unstable__loadDesignSystem>>;
type LoadedTailwindTheme = LoadedTailwindDesignSystem["theme"];

interface TailwindDesignSystem {
  readonly parseCandidate: (candidate: string) => readonly ParsedCandidate[];
  readonly candidatesToCss: (candidates: readonly string[]) => readonly (string | null)[];
  readonly theme: {
    entries: () => Iterable<[string, unknown]>;
    resolve: LoadedTailwindTheme["resolve"];
    resolveWith: LoadedTailwindTheme["resolveWith"];
  };
}

function adaptTailwindDesignSystem(designSystem: LoadedTailwindDesignSystem): TailwindDesignSystem {
  return {
    parseCandidate: (candidate) =>
      designSystem.parseCandidate(candidate).map((parsed) => {
        const result: { kind: string; root?: string; value?: ParsedCandidate["value"] } = {
          kind: parsed.kind,
        };
        if ("root" in parsed && typeof parsed.root === "string") result.root = parsed.root;
        if ("value" in parsed) {
          if (parsed.value === null) {
            result.value = null;
          } else if (
            typeof parsed.value === "object" &&
            parsed.value !== null &&
            "kind" in parsed.value &&
            "value" in parsed.value &&
            typeof parsed.value.kind === "string" &&
            typeof parsed.value.value === "string"
          ) {
            result.value = { kind: parsed.value.kind, value: parsed.value.value };
          }
        }
        return result;
      }),
    // Tailwind owns a mutable array parameter. The generator accepts readonly
    // candidate collections, so copy only at this call boundary.
    candidatesToCss: (candidates) => designSystem.candidatesToCss([...candidates]),
    // Keep the exact theme object used by candidatesToCss so resolution probes
    // observe Tailwind's actual namespace reads.
    theme: designSystem.theme,
  };
}

interface ThemeResolutionAttempt {
  readonly value: string;
  readonly namespaces: readonly string[];
}

function candidateCssAndAttempts(
  designSystem: TailwindDesignSystem,
  candidate: string,
): { readonly css: string | null; readonly attempts: readonly ThemeResolutionAttempt[] } {
  const theme = designSystem.theme;
  const resolveTheme = theme.resolve;
  const resolveThemeWith = theme.resolveWith;
  const attempts: ThemeResolutionAttempt[] = [];
  theme.resolve = (...args: Parameters<TailwindDesignSystem["theme"]["resolve"]>) => {
    const [value, namespaces] = args;
    if (value !== null) attempts.push({ value, namespaces: [...namespaces] });
    return resolveTheme.call(theme, ...args);
  };
  theme.resolveWith = (...args: Parameters<TailwindDesignSystem["theme"]["resolveWith"]>) => {
    const [value, namespaces] = args;
    attempts.push({ value, namespaces: [...namespaces] });
    return resolveThemeWith.call(theme, ...args);
  };
  try {
    return { css: designSystem.candidatesToCss([candidate])[0] ?? null, attempts };
  } finally {
    theme.resolve = resolveTheme;
    theme.resolveWith = resolveThemeWith;
  }
}

/** Whether a parsed candidate is a named value of a root whose values come from a semantic theme namespace. */
function isSemanticParsedCandidate(parsed: ParsedCandidate): boolean {
  if (parsed.kind !== "functional" || parsed.value?.kind !== "named") return false;
  const root = parsed.root;
  const suffix = parsed.value.value;
  if (root === undefined || suffix === undefined || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(suffix))
    return false;
  return Object.values(DERIVATION_POLICY.semanticRoots).some((roots) =>
    (roots as readonly string[]).includes(root),
  );
}

function outputVariables(css: string): readonly string[] {
  return [
    ...new Set([...css.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/gu)].map((match) => match[1]!)),
  ].sort(bytewise);
}

function outputVariableIsClassified(
  variable: string,
  defaultVariables: ReadonlySet<string>,
  runtimeVariablePrefixes: readonly string[] = [],
): boolean {
  return (
    defaultVariables.has(variable) ||
    runtimeVariablePrefixes.some((prefix) => variable.startsWith(prefix)) ||
    variable.startsWith("--tw-") ||
    variable.startsWith("--kb-") ||
    variable.startsWith("--sidebar-") ||
    variable.startsWith("--skeleton-") ||
    variable.startsWith("--color-") ||
    variable.startsWith("--animate-") ||
    // Helm's resting and shown dock heights on `<html>`, unset without a shown dock; read with a
    // 0px fallback (the shown height lifts the Toaster below 640px).
    variable === "--host-helm-dock-rest" ||
    variable === "--host-helm-dock-height"
  );
}

/** Options for a non-catalog caller (Helm generator). The catalog uses the defaults. */
export interface CandidateDerivationOptions {
  /** `skip` ignores a token whose Tailwind root/namespace the policy does not classify. */
  readonly unclassifiedCandidates?: "refuse" | "skip";
  /** Output variable prefixes admitted as caller-owned runtime variables. */
  readonly runtimeVariablePrefixes?: readonly string[];
}

/**
 * Scanned tokens are lexical: a string such as a hole option `"text-fields"` parses as a utility.
 * A token stock Tailwind cannot emit but whose root names a semantic namespace is a class only when
 * the shipped catalog theme binds it, so it is compiled against that theme. A token the theme does
 * not bind emits nothing in a real build either and is dropped, so every required variable is
 * defined by the theme by construction.
 */
export async function deriveCandidatesAndRequirements(
  tokens: readonly string[],
  themeCss: string,
  options: CandidateDerivationOptions = {},
): Promise<{
  readonly candidates: readonly string[];
  readonly requiredSemanticVariables: readonly string[];
}> {
  const runtimeVariablePrefixes = options.runtimeVariablePrefixes ?? [];
  const baseCss = '@import "tailwindcss" source(none);';
  const base = adaptTailwindDesignSystem(
    await __unstable__loadDesignSystem(baseCss, generatorTailwindLoader()),
  );
  const themed = adaptTailwindDesignSystem(
    await __unstable__loadDesignSystem(
      `${baseCss}\n@import "${CATALOG_THEME_SPECIFIER}";`,
      generatorTailwindLoader(false, themeCss),
    ),
  );
  const defaultVariables = new Set([...base.theme.entries()].map(([variable]) => variable));
  const themedVariables = new Set([...themed.theme.entries()].map(([variable]) => variable));
  const checkedVariables = (candidate: string, css: string): readonly string[] => {
    const variables = outputVariables(css);
    for (const variable of variables) {
      if (!outputVariableIsClassified(variable, defaultVariables, runtimeVariablePrefixes)) {
        throw new CatalogStyleGenerationError(
          `candidate output uses an unclassified variable namespace: ${candidate} -> ${variable}`,
        );
      }
    }
    return variables;
  };
  const required = new Set<string>();
  const candidates: string[] = [];
  for (const candidate of tokens) {
    if (isPinnedTailwindStructuralMarker(candidate)) {
      candidates.push(candidate);
      continue;
    }
    const parsed = base.parseCandidate(candidate);
    if (parsed.length === 0) continue;
    const classifiedOutput = candidateCssAndAttempts(base, candidate);
    if (classifiedOutput.css !== null) {
      checkedVariables(candidate, classifiedOutput.css);
      candidates.push(candidate);
      continue;
    }
    if (!parsed.some(isSemanticParsedCandidate)) {
      if (classifiedOutput.attempts.length === 0) continue;
      const roots = [...new Set(parsed.map((row) => row.root ?? row.kind))].sort(bytewise);
      const namespaces = [
        ...new Set(classifiedOutput.attempts.flatMap((row) => row.namespaces)),
      ].sort(bytewise);
      if (
        namespaces.every((namespace) =>
          (DERIVATION_POLICY.ignoredCandidateNamespaces as readonly string[]).includes(namespace),
        )
      ) {
        continue;
      }
      if (options.unclassifiedCandidates === "skip") continue;
      throw new CatalogStyleGenerationError(
        `candidate uses an unclassified Tailwind root/namespace: ${candidate} ` +
          `[roots=${roots.join(",")}; namespaces=${namespaces.join(",")}]`,
      );
    }
    const output = candidateCssAndAttempts(themed, candidate);
    if (output.css === null) continue;
    // Required: the theme keys the class resolves through (an inline key such as tw-animate's
    // `--animate-in` makes a utility exist without its output reading the variable) and the
    // semantic variables its output reads.
    const resolved = output.attempts
      .flatMap((row) => row.namespaces.map((namespace) => `${namespace}-${row.value}`))
      .filter((variable) => themedVariables.has(variable));
    for (const variable of [...resolved, ...checkedVariables(candidate, output.css)]) {
      if (
        (variable.startsWith("--color-") || variable.startsWith("--animate-")) &&
        !defaultVariables.has(variable)
      ) {
        required.add(variable);
      }
    }
    candidates.push(candidate);
  }
  return {
    candidates: Object.freeze([...new Set(candidates)].sort(bytewise)),
    requiredSemanticVariables: Object.freeze([...required].sort(bytewise)),
  };
}

function generatorNativeAuthority(): StyleCompileNativeAuthority {
  const lock = readFileSync(join(REPO, "pnpm-lock.yaml"), "utf8");
  const binding = (role: "oxide" | "lightningcss") => {
    const pin = role === "oxide" ? OXIDE_PACKAGE : LIGHTNINGCSS_PACKAGE;
    const name = hostNativeBindingName(role);
    const wrapperIntegrity = packageLockIntegrity(lock, `${pin.name}@${pin.version}`);
    const bindingIntegrity = packageLockIntegrity(lock, `${name}@${pin.version}`);
    if (wrapperIntegrity === undefined || bindingIntegrity === undefined)
      throw new CatalogStyleGenerationError(`missing native lock integrity: ${name}`);
    return {
      role,
      wrapper: { ...pin, integrity: wrapperIntegrity },
      binding: { name, version: pin.version, integrity: bindingIntegrity },
      policyVersion: NATIVE_SELECTION_POLICY_VERSION,
    };
  };
  return {
    oxide: binding("oxide"),
    lightningcss: binding("lightningcss"),
    policyVersion: NATIVE_SELECTION_POLICY_VERSION,
  };
}

/**
 * Every composed final stylesheet copies the catalog's at-rules and declarations verbatim, so the
 * runtime checks only the project part (`checkComposedStyleOutputV1`): the catalog's check is here.
 */
export function requireInspectedCatalogStylesheet(css: string): string {
  if (
    css.includes("/__karst/style/") ||
    !inspectFinalCss({
      css,
      trust: [{ logicalPath: "@karst/catalog/full.css", trustClass: "catalog-owned" }],
    }).ok
  ) {
    throw new CatalogStyleGenerationError("catalog stylesheet fails final CSS inspection");
  }
  return css;
}

async function buildCatalogStylesheet(
  candidates: readonly string[],
  themeCss: string,
): Promise<CatalogCandidateStyleContractProjection["stylesheet"]> {
  const compiler = await compileTailwind(
    CATALOG_COMPILE_CSS,
    generatorTailwindLoader(true, themeCss),
  );
  const rawCss = compiler.build([...candidates]);
  const ds = await loadStyleDesignSystem(
    CATALOG_COMPILE_CSS,
    generatorTailwindLoader(false, themeCss),
  );
  const keys = styleRuleKeys(ds, candidates);
  const native = generatorNativeAuthority();
  const optimized = optimizeCss({
    css: markGeneratedUtilityOwners(rawCss, keys),
    compile: {
      toolchain: { lightningcssVersion: LIGHTNINGCSS_PACKAGE.version },
      optimizerPreset: OPTIMIZER_PRESET_ID,
      selectedNative: native,
    },
    expectedNative: native,
  });
  if (!optimized.ok) throw new CatalogStyleGenerationError(optimized.diagnostics[0]!.message);
  const normalized = normalizeStyleRules(optimized.css, keys, { generated: "marked" });
  const css = requireInspectedCatalogStylesheet(normalized.css);
  // The owner of each generated rule in stylesheet order, which an epoch compares by its own keys.
  const utilityOrder = normalized.rules
    .map((rule) => rule.class)
    .filter((name, index, all) => index === 0 || all[index - 1] !== name);
  const bytes = utf8.encode(css);
  const themeBytes = utf8.encode(themeCss);
  const animateBytes = readFileSync(TW_ANIMATE_CSS);
  const animateIntegrity = packageLockIntegrity(
    readFileSync(join(REPO, "pnpm-lock.yaml"), "utf8"),
    `${TW_ANIMATE_PACKAGE.name}@${TW_ANIMATE_PACKAGE.version}`,
  );
  if (animateIntegrity === undefined) {
    throw new CatalogStyleGenerationError("pinned tw-animate-css has no lockfile integrity");
  }
  return Object.freeze({
    contentId: contentId(bytes),
    byteLength: bytes.byteLength,
    css,
    compileCss: CATALOG_COMPILE_CSS,
    utilityOrder: Object.freeze(utilityOrder),
    theme: Object.freeze({
      specifier: CATALOG_THEME_SPECIFIER,
      logicalPath: "src/theme.css" as const,
      contentId: contentId(themeBytes),
      byteLength: themeBytes.byteLength,
      css: themeCss,
    }),
    twAnimate: Object.freeze({
      package: TW_ANIMATE_PACKAGE.name,
      version: TW_ANIMATE_PACKAGE.version,
      integrity: animateIntegrity,
      contentId: contentId(animateBytes),
      css: animateBytes.toString("utf8"),
    }),
  });
}

export async function buildCatalogCandidateStyleContract(
  options: BuildCatalogCandidateStyleContractOptions = {},
): Promise<CatalogCandidateStyleContract> {
  const loaded = options.catalogProgram ?? loadCatalogProgram();
  validateSelectedPublicRoot({
    checker: loaded.checker,
    publicRoot: loaded.publicRoot,
    classification: options.classification,
  });
  const sources = catalogStyleSources(
    catalogRuntimeSourceClosure({
      program: loaded.program,
      parsed: loaded.parsed,
      publicRoot: loaded.publicRoot,
      readSource: options.readSource,
    }),
    catalogTemplateSources({ readSource: options.readSource }),
  );
  const discovered = discoverProjectCandidates({
    sourceSet: {
      documents: sources.map(({ logicalPath, content, extension }) => ({
        logicalPath,
        kind: "scanner-document" as const,
        extension,
        content,
      })),
      sourceNone: false,
      includeGlobs: ["src/**/*.ts", "src/**/*.tsx"],
      // The HTTP transport is in the runtime closure, but its protocol strings
      // (for example content-length) are not UI classes and must not be scanned as styles.
      // Vendored Formisch is headless and copied verbatim; its comments (`object-specific`) read
      // as utilities.
      excludeGlobs: ["src/solid/storage-runtime.ts", "src/solid/vendor/formisch/**"],
      inlineSafelist: [],
    },
  });
  const themeCss = readCatalogThemeCss(options.readSource);
  const derived = await deriveCandidatesAndRequirements(discovered.tokens, themeCss);
  const stylesheet = await buildCatalogStylesheet(derived.candidates, themeCss);
  const oxideIntegrity = packageLockIntegrity(
    readFileSync(join(REPO, "pnpm-lock.yaml"), "utf8"),
    `${OXIDE_PACKAGE.name}@${OXIDE_PACKAGE.version}`,
  );
  if (oxideIntegrity === undefined) {
    throw new CatalogStyleGenerationError("pinned Oxide wrapper has no lockfile integrity");
  }
  const projection: CatalogCandidateStyleContractProjection = {
    schema: CATALOG_STYLE_CONTRACT_SCHEMA,
    scanner: {
      package: OXIDE_PACKAGE.name,
      version: OXIDE_PACKAGE.version,
      integrity: oxideIntegrity,
      adapterContentId: contentId(readFileSync(SCANNER_SOURCE)),
      adapterPolicy: "virtual-oxide-v1",
      nativeSelectionPolicy: NATIVE_SELECTION_POLICY_VERSION,
    },
    tailwind: {
      package: TAILWIND_PACKAGE.name,
      version: TAILWIND_PACKAGE.version,
      integrity: TAILWIND_PACKAGE.integrity,
      derivationPolicyId: DERIVATION_POLICY_ID,
    },
    optimizer: {
      package: LIGHTNINGCSS_PACKAGE.name,
      version: LIGHTNINGCSS_PACKAGE.version,
      presetId: OPTIMIZER_PRESET_ID,
    },
    stylesheet,
    candidates: derived.candidates,
    requiredSemanticVariables: derived.requiredSemanticVariables,
  };
  return Object.freeze({
    ...projection,
    id: catalogStyleContractId(projection),
  });
}

export function renderCatalogCandidateStyleContract(
  contract: CatalogCandidateStyleContract,
): string {
  return [
    "// Generated by scripts/gen-catalog-style.mts for the private style authority; do not edit.",
    "",
    `export const GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT = ${JSON.stringify(contract, null, 2)} as const;`,
    "",
  ].join("\n");
}

function assertSafeOutput(output: string): void {
  if (!inside(REPO, output)) {
    throw new CatalogStyleGenerationError(
      `generated output escapes the repository: ${toPosix(output)}`,
    );
  }
  for (const input of [
    PUBLIC_ROOT,
    PUBLIC_SURFACE_SOURCE,
    join(CATALOG_SOURCE_ROOT, "solid-roster/catalog-surface.ts"),
    SCANNER_SOURCE,
    THEME_SOURCE,
  ]) {
    if (resolve(output) === resolve(input)) {
      throw new CatalogStyleGenerationError(
        `generated output would overwrite input: ${toPosix(output)}`,
      );
    }
  }
}

export async function main(
  argv: readonly string[],
  catalogProgram?: LoadedCatalogProgram,
): Promise<number> {
  try {
    const args = parseArguments(argv);
    assertSafeOutput(args.output);
    const contract = await buildCatalogCandidateStyleContract({ catalogProgram });
    const rendered = renderCatalogCandidateStyleContract(contract);
    const shown = toPosix(relative(REPO, args.output));
    if (args.check) {
      const existing = existsSync(args.output) ? readFileSync(args.output, "utf8") : null;
      if (existing !== rendered) {
        console.error(
          `${shown} is stale relative to the selected catalog runtime closure/templates/theme/scanner/Tailwind pin — run: ` +
            `pnpm exec tsx scripts/gen-catalog-style.mts${args.output === DEFAULT_OUTPUT ? "" : ` --output ${shown}`}`,
        );
        return 1;
      }
      console.log(
        `catalog candidate/style contract up to date: ${contract.id} ` +
          `(${contract.candidates.length} candidates, ` +
          `${contract.requiredSemanticVariables.length} semantic variables)`,
      );
      return 0;
    }
    const wrote = writeFileIfChanged(args.output, rendered);
    console.log(
      `${wrote ? "wrote" : "unchanged"} ${shown}: ${contract.id} (` +
        `${contract.candidates.length} candidates, ${contract.requiredSemanticVariables.length} semantic variables)`,
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`gen-catalog-style: ${message.split("\n")[0]}`);
    return 1;
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}

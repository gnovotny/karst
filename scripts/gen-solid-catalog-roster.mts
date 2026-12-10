import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import * as ts from "@typescript/typescript6";
import {
  loadCatalogProgram as loadFreshCatalogProgram,
  type LoadedCatalogProgram,
  tsrsDiagnostics,
} from "./catalog-program.mts";

import { hashCanonicalId } from "../packages/crypto/src/js-primitives.ts";
import {
  composeSolidCatalogGuidance,
  solidCatalogGuidance,
} from "../packages/catalog/src/solid-roster/guidance.ts";
import {
  catalogComponentExports,
  catalogFamilyProbes,
} from "../packages/catalog/src/solid-roster/catalog-entry.ts";
import {
  catalogSidecarPaths,
  loadCatalogSidecars,
  renderCatalogSidecarRegistry,
} from "./catalog-sidecars.mts";
import { writeFileIfChanged } from "./write-if-changed.mjs";
import {
  solidCatalogFamilyProbes,
  type SolidCatalogFamilyProbe,
} from "../packages/catalog/src/solid-roster/guidance-examples.ts";
import {
  measureSolidCatalogKnowledge,
  SolidCatalogKnowledgeError,
} from "../packages/catalog/src/solid-roster/knowledge.ts";
import {
  CATALOG_REMOVAL_CENSUS,
  type CatalogRemovalCensus,
  type CatalogPublicSurfaceClassification,
} from "../packages/catalog/src/solid-roster/public-surface.ts";
import { CATALOG_PUBLIC_SURFACE } from "../packages/catalog/src/solid-roster/catalog-surface.ts";
import type {
  SolidCatalogDeclaration,
  SolidCatalogEntry,
  SolidCatalogEntryKind,
  SolidCatalogFamilyRole,
  SolidCatalogGuidanceComponent,
  SolidCatalogGuidanceSource,
  SolidCatalogGuidanceUtility,
  SolidCatalogKnowledge,
  SolidCatalogProp,
} from "../packages/catalog/src/solid-roster/types.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const CATALOG_ROOT = join(REPO, "packages/catalog");
const PRODUCTION_ENTRY_FILE = join(CATALOG_ROOT, "src/solid/index.ts");
const PUBLIC_ENTRY_FILE = join(CATALOG_ROOT, "src/index.ts");
const DEFAULT_OUTPUT = join(CATALOG_ROOT, "src/solid-roster/knowledge.gen.ts");
const PACKAGE_SPECIFIER = "karst/catalog" as const;
const SCHEMA_NAME = "solid-catalog-knowledge-v1" as const;
const KNOWLEDGE_DOMAIN = "solid-catalog-knowledge-id-v1";
const ENTRY_KINDS: readonly SolidCatalogEntryKind[] = [
  "component",
  "family",
  "utility",
  "composite",
  "crud",
  "example",
];
const FAMILY_ROLES: readonly SolidCatalogFamilyRole[] = ["root", "part"];
const TYPE_NODE_FLAGS = ts.NodeBuilderFlags.NoTruncation;
const TYPE_PRINTER = ts.createPrinter({ removeComments: true });
const TYPE_RENDER_FILE = ts.createSourceFile(
  "solid-catalog-knowledge.d.ts",
  "",
  ts.ScriptTarget.Latest,
  false,
  ts.ScriptKind.TS,
);
const PROTECTED_INPUTS = [
  "src/solid/index.ts",
  "src/index.ts",
  "src/solid-roster/public-surface.ts",
  "src/solid-roster/types.ts",
  "src/solid-roster/guidance.ts",
  "src/solid-roster/guidance-examples.ts",
  "src/solid-roster/guidance-utilities.ts",
  "src/solid-roster/catalog-entry.ts",
  "src/solid-roster/catalog-entries.gen.ts",
  "src/solid-roster/catalog-surface.ts",
  "src/solid-roster/knowledge.ts",
] as const;

export class Refusal extends Error {}
class UsageError extends Error {}

function usage(): string {
  return ["usage:", "  tsx scripts/gen-solid-catalog-roster.mts [--check] [--output <file>]"].join(
    "\n",
  );
}

interface Arguments {
  mode: "generate" | "check";
  output?: string;
}

function parseArguments(argv: readonly string[]): Arguments {
  const args: Arguments = { mode: "generate" };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = (): string => {
      const next = argv[index + 1];
      index += 1;
      if (next === undefined || next.startsWith("--"))
        throw new UsageError(`flag ${flag} requires a value`);
      return next;
    };
    if (flag === "--check") args.mode = "check";
    else if (flag === "--output") args.output = value();
    else if (flag === "--guidance")
      throw new UsageError(
        "--guidance is not accepted; the generator composes the authored catalog guidance module",
      );
    else if (
      flag === "--source" ||
      flag === "--validate-batch" ||
      flag === "--modules" ||
      flag === "--declaration-output"
    ) {
      throw new UsageError(
        `${flag} is not accepted; the generator uses the real catalog Program only`,
      );
    } else {
      throw new UsageError(`unknown argument: ${flag}`);
    }
  }
  return args;
}

function bytewise(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function toPosix(path: string): string {
  return path.replaceAll(sep, "/");
}

function isIdentifierText(text: string): boolean {
  const source = ts.createSourceFile(
    "identifier-text.ts",
    `type IdentifierText = { ${text}: unknown };`,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );
  const statement = source.statements[0];
  if (!ts.isTypeAliasDeclaration(statement) || !ts.isTypeLiteralNode(statement.type)) return false;
  if (statement.type.members.length !== 1) return false;
  const member = statement.type.members[0];
  return (
    ts.isPropertySignature(member) &&
    member.name !== undefined &&
    ts.isIdentifier(member.name) &&
    member.name.text === text
  );
}

function contentId(bytes: Uint8Array): string {
  return hashCanonicalId("b3:", bytes);
}

function canonicalId(value: unknown): string {
  return contentId(new TextEncoder().encode(JSON.stringify(value)));
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function statSafe(
  path: string,
  follow = false,
): {
  dev: number;
  ino: number;
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
} | null {
  try {
    const stats = follow
      ? statSync(path, { throwIfNoEntry: false })
      : lstatSync(path, { throwIfNoEntry: false });
    if (!stats) return null;
    return {
      dev: stats.dev,
      ino: stats.ino,
      isFile: stats.isFile(),
      isDirectory: stats.isDirectory(),
      isSymbolicLink: stats.isSymbolicLink(),
    };
  } catch {
    return null;
  }
}

function realpathChecked(path: string, label: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    throw new Refusal(`${label} cannot be canonicalized (${code}): ${toPosix(path)}`);
  }
}

function readUtf8(path: string, label: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    throw new Refusal(`${label} is not readable (${code}): ${toPosix(path)}`);
  }
}

const localStringConsts = new Map<string, string>();

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function literalString(node: ts.Expression, where: string): string {
  const value = unwrap(node);
  if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return value.text;
  if (ts.isIdentifier(value)) {
    const resolved = localStringConsts.get(value.text);
    if (resolved !== undefined) return resolved;
  }
  throw new Refusal(`guidance data must be literal: expected a string in ${where}`);
}

function optionalLiteralStringArray(
  node: ts.Expression | undefined,
  where: string,
): string[] | undefined {
  if (node === undefined) return undefined;
  const value = unwrap(node);
  if (!ts.isArrayLiteralExpression(value)) {
    throw new Refusal(`guidance data must be literal: expected a string array in ${where}`);
  }
  return value.elements.map((element, index) => {
    if (ts.isSpreadElement(element))
      throw new Refusal(`guidance data must be literal: spread in ${where}[${index}]`);
    return literalString(element, `${where}[${index}]`);
  });
}

function literalStringArray(node: ts.Expression, where: string): string[] {
  return optionalLiteralStringArray(node, where) ?? [];
}

function literalObject(node: ts.Expression, where: string): Map<string, ts.Expression> {
  const value = unwrap(node);
  if (!ts.isObjectLiteralExpression(value)) {
    throw new Refusal(`guidance data must be literal: expected an object in ${where}`);
  }
  const entries = new Map<string, ts.Expression>();
  for (const property of value.properties) {
    if (ts.isSpreadAssignment(property) || !ts.isPropertyAssignment(property)) {
      throw new Refusal(`guidance data must be literal: unsupported property in ${where}`);
    }
    const name = property.name;
    const key = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
    if (key === null) throw new Refusal(`guidance data must be literal: computed key in ${where}`);
    if (entries.has(key))
      throw new Refusal(`guidance data must be literal: duplicate key ${key} in ${where}`);
    entries.set(key, property.initializer);
  }
  return entries;
}

function requiredKeys(
  entries: Map<string, ts.Expression>,
  keys: readonly string[],
  where: string,
): void {
  for (const key of keys) {
    if (!entries.has(key)) throw new Refusal(`guidance missing ${key} in ${where}`);
  }
}

function parseComponentRow(node: ts.Expression, where: string): SolidCatalogGuidanceComponent {
  const entries = literalObject(node, where);
  requiredKeys(entries, ["exportName", "entry"], where);
  for (const key of entries.keys()) {
    if (!["exportName", "entry", "family"].includes(key)) {
      throw new Refusal(`unknown guidance field ${key} in ${where}`);
    }
  }
  const familyNode = entries.get("family");
  let family: SolidCatalogGuidanceComponent["family"];
  if (familyNode !== undefined) {
    const familyEntries = literalObject(familyNode, `${where}.family`);
    requiredKeys(familyEntries, ["entry", "role"], `${where}.family`);
    const role = literalString(familyEntries.get("role") as ts.Expression, `${where}.family.role`);
    if (!FAMILY_ROLES.includes(role as SolidCatalogFamilyRole)) {
      throw new Refusal(`unknown family role: ${role} in ${where}`);
    }
    const ancestors = optionalLiteralStringArray(
      familyEntries.get("ancestors"),
      `${where}.family.ancestors`,
    );
    family = {
      entry: literalString(familyEntries.get("entry") as ts.Expression, `${where}.family.entry`),
      role: role as SolidCatalogFamilyRole,
      ...(ancestors !== undefined ? { ancestors } : {}),
    };
  }
  return {
    exportName: literalString(entries.get("exportName") as ts.Expression, `${where}.exportName`),
    entry: literalString(entries.get("entry") as ts.Expression, `${where}.entry`),
    ...(family !== undefined ? { family } : {}),
  };
}

function parseUtilityRow(node: ts.Expression, where: string): SolidCatalogGuidanceUtility {
  const entries = literalObject(node, where);
  requiredKeys(entries, ["exportName", "entry"], where);
  for (const key of entries.keys()) {
    if (!["exportName", "entry"].includes(key)) {
      throw new Refusal(`unknown guidance field ${key} in ${where}`);
    }
  }
  return {
    exportName: literalString(entries.get("exportName") as ts.Expression, `${where}.exportName`),
    entry: literalString(entries.get("entry") as ts.Expression, `${where}.entry`),
  };
}

function parseEntryRow(node: ts.Expression, where: string): SolidCatalogEntry {
  const entries = literalObject(node, where);
  requiredKeys(
    entries,
    ["id", "kind", "title", "description", "relatedEntries", "guidance", "examples"],
    where,
  );
  const kind = literalString(entries.get("kind") as ts.Expression, `${where}.kind`);
  if (!ENTRY_KINDS.includes(kind as SolidCatalogEntryKind)) {
    throw new Refusal(`unknown entry kind: ${kind} in ${where}`);
  }
  const apiExports = optionalLiteralStringArray(entries.get("apiExports"), `${where}.apiExports`);
  return {
    id: literalString(entries.get("id") as ts.Expression, `${where}.id`),
    kind: kind as SolidCatalogEntryKind,
    title: literalString(entries.get("title") as ts.Expression, `${where}.title`),
    description: literalString(entries.get("description") as ts.Expression, `${where}.description`),
    ...(apiExports !== undefined ? { apiExports } : {}),
    relatedEntries: literalStringArray(
      entries.get("relatedEntries") as ts.Expression,
      `${where}.relatedEntries`,
    ),
    guidance: literalString(entries.get("guidance") as ts.Expression, `${where}.guidance`),
    examples: literalStringArray(entries.get("examples") as ts.Expression, `${where}.examples`),
  };
}

function parseArray<T>(
  node: ts.Expression | undefined,
  where: string,
  map: (element: ts.Expression, inner: string) => T,
): T[] {
  if (node === undefined) throw new Refusal(`guidance missing ${where}`);
  const value = unwrap(node);
  if (!ts.isArrayLiteralExpression(value))
    throw new Refusal(`guidance data must be literal: expected an array in ${where}`);
  return value.elements.map((element, index) => {
    if (ts.isSpreadElement(element))
      throw new Refusal(`guidance data must be literal: spread in ${where}[${index}]`);
    return map(element, `${where}[${index}]`);
  });
}

export function parseGuidanceFile(path: string): SolidCatalogGuidanceSource {
  const absolute = resolve(path);
  const stats = statSafe(absolute);
  if (stats?.isSymbolicLink)
    throw new Refusal(`guidance file is a symbolic link: ${toPosix(absolute)}`);
  if (!stats?.isFile)
    throw new Refusal(`guidance file is not a regular file: ${toPosix(absolute)}`);
  const text = readUtf8(absolute, "guidance");
  const sourceFile = ts.createSourceFile(
    absolute,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const diagnostics =
    (sourceFile as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] })
      .parseDiagnostics ?? [];
  if (diagnostics.length > 0) {
    throw new Refusal(`guidance is not parseable TypeScript: ${toPosix(absolute)}`);
  }
  localStringConsts.clear();
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (statement.importClause?.isTypeOnly === true) continue;
      throw new Refusal(`guidance data must be literal: executed import in ${toPosix(absolute)}`);
    }
    if (!ts.isVariableStatement(statement)) continue;
    const exported =
      statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ===
      true;
    if (exported) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue;
      const value = unwrap(declaration.initializer);
      if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
        localStringConsts.set(declaration.name.text, value.text);
      }
    }
  }
  let initializer: ts.Expression | undefined;
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const exported =
      statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ===
      true;
    if (!exported) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === "solidCatalogGuidance") {
        initializer = declaration.initializer;
      }
    }
  }
  if (initializer === undefined) {
    throw new Refusal(`guidance must export const solidCatalogGuidance: ${toPosix(absolute)}`);
  }
  const entries = literalObject(initializer, "solidCatalogGuidance");
  requiredKeys(entries, ["components", "utilities", "entries"], "solidCatalogGuidance");
  return {
    components: parseArray(entries.get("components"), "components", parseComponentRow),
    utilities: parseArray(entries.get("utilities"), "utilities", parseUtilityRow),
    entries: parseArray(entries.get("entries"), "entries", parseEntryRow),
  };
}

export function loadCatalogProgram(catalogRoot = CATALOG_ROOT): LoadedCatalogProgram {
  try {
    return loadFreshCatalogProgram(catalogRoot);
  } catch (error) {
    throw new Refusal(error instanceof Error ? error.message : String(error));
  }
}

export function publicValueExportsOf(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
): Map<string, ts.Symbol> {
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (moduleSymbol === undefined) {
    throw new Refusal(`entry is not a TypeScript module: ${toPosix(sourceFile.fileName)}`);
  }
  const census = new Map<string, ts.Symbol>();
  for (const symbol of checker.getExportsOfModule(moduleSymbol)) {
    const name = symbol.getName();
    if (name === "default")
      throw new Refusal(`default export is not a catalog value: ${toPosix(sourceFile.fileName)}`);
    let resolved = symbol;
    if (symbol.flags & ts.SymbolFlags.Alias) {
      resolved = checker.getAliasedSymbol(symbol);
    }
    const valueFlags =
      ts.SymbolFlags.Function |
      ts.SymbolFlags.Variable |
      ts.SymbolFlags.Class |
      ts.SymbolFlags.Enum |
      ts.SymbolFlags.ConstEnum |
      ts.SymbolFlags.ValueModule;
    if ((resolved.flags & valueFlags) === 0) continue;
    if (resolved.flags & ts.SymbolFlags.Prototype) continue;
    if (
      (resolved.flags & (ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface)) !== 0 &&
      resolved.valueDeclaration === undefined
    ) {
      continue;
    }
    if (census.has(name)) {
      throw new Refusal(`duplicate runtime export name: ${name}`);
    }
    census.set(name, lazyExportTarget(checker, resolved) ?? resolved);
  }
  return census;
}

/**
 * The implementation export behind `const X = lazyExport(module, "X")`, where `module` is (or
 * names) a literal `{ moduleUrl, load: () => import("...") }` descriptor. Generators read the
 * implementation's declaration; the facade only defers loading it.
 */
function lazyExportTarget(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol | undefined {
  const declaration = symbol.valueDeclaration;
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer === undefined
  )
    return undefined;
  const call = declaration.initializer;
  if (
    !ts.isCallExpression(call) ||
    !ts.isIdentifier(call.expression) ||
    call.expression.text !== "lazyExport"
  )
    return undefined;
  const [descriptor, name] = call.arguments;
  let module: ts.Expression | undefined = descriptor;
  if (module !== undefined && ts.isIdentifier(module)) {
    const target = checker.getSymbolAtLocation(module)?.valueDeclaration;
    module =
      target !== undefined && ts.isVariableDeclaration(target) ? target.initializer : undefined;
  }
  const where = toPosix(declaration.getSourceFile().fileName);
  const properties =
    module !== undefined && ts.isObjectLiteralExpression(module) ? module.properties : [];
  const property = (key: string): ts.Expression | undefined => {
    const row = properties.find(
      (row) =>
        ts.isPropertyAssignment(row) &&
        (ts.isIdentifier(row.name) || ts.isStringLiteral(row.name)) &&
        row.name.text === key,
    );
    return row !== undefined && ts.isPropertyAssignment(row) ? row.initializer : undefined;
  };
  const moduleUrl = property("moduleUrl");
  const arrow = property("load");
  if (
    properties.length !== 2 ||
    moduleUrl === undefined ||
    !ts.isStringLiteral(moduleUrl) ||
    arrow === undefined ||
    !ts.isArrowFunction(arrow) ||
    !ts.isCallExpression(arrow.body) ||
    arrow.body.expression.kind !== ts.SyntaxKind.ImportKeyword ||
    arrow.body.arguments.length !== 1 ||
    !ts.isStringLiteral(arrow.body.arguments[0]!) ||
    name === undefined ||
    !ts.isStringLiteral(name)
  ) {
    throw new Refusal(
      `lazyExport facade is not a literal module descriptor and export name: ${where}`,
    );
  }
  if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name.text) {
    throw new Refusal(`lazyExport facade binds a different export name: ${where}:${name.text}`);
  }
  const implementation = checker.getSymbolAtLocation(arrow.body.arguments[0]!);
  const target =
    implementation === undefined
      ? undefined
      : checker.getExportsOfModule(implementation).find((row) => row.getName() === name.text);
  if (target === undefined)
    throw new Refusal(`lazyExport facade names no implementation export: ${where}:${name.text}`);
  return (target.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(target) : target;
}

function solidElementReturn(type: ts.Type): boolean {
  const alias = type.aliasSymbol;
  if (alias?.getName() !== "Element") return false;
  return (
    alias.declarations?.some((declaration) =>
      /(?:^|\/)(?:@solidjs\/web\/types\/jsx|packages\/solid-kernel\/types\/solid\/src\/types)\.d\.ts$/u.test(
        toPosix(declaration.getSourceFile().fileName),
      ),
    ) === true
  );
}

function isComponentValuedExport(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  enclosing: ts.Node,
): boolean {
  const type = checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration ?? enclosing);
  const signatures = type.getCallSignatures();
  return (
    signatures.length > 0 &&
    signatures.every((signature) => solidElementReturn(signature.getReturnType()))
  );
}

function exactPopulation(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  const actualSet = new Set(actual);
  const expectedSet = new Set(expected);
  const missing = expected.filter((name) => !actualSet.has(name));
  const extra = actual.filter((name) => !expectedSet.has(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new Refusal(
      `${label} mismatch: missing=[${missing.sort(bytewise).join(",")}] extra=[${extra.sort(bytewise).join(",")}]`,
    );
  }
}

export function validatePublicSurfaceClassification(input: {
  checker: ts.TypeChecker;
  productionEntry: ts.SourceFile;
  publicEntry: ts.SourceFile;
  classification?: CatalogPublicSurfaceClassification;
}): void {
  const classification = input.classification ?? CATALOG_PUBLIC_SURFACE;
  const production = publicValueExportsOf(input.checker, input.productionEntry);
  const publicCensus = publicValueExportsOf(input.checker, input.publicEntry);
  const classified = new Map<string, "component" | "utility" | "private">();
  const add = (name: string, kind: "component" | "utility" | "private"): void => {
    if (classified.has(name)) throw new Refusal(`duplicate public-surface classification: ${name}`);
    if (!production.has(name))
      throw new Refusal(`classified export is not in the production UI closure: ${name}`);
    classified.set(name, kind);
  };
  for (const name of classification.components) add(name, "component");
  for (const row of classification.utilities) {
    if (row.reason.trim().length === 0)
      throw new Refusal(`public utility has no reason: ${row.exportName}`);
    add(row.exportName, "utility");
    const symbol = production.get(row.exportName)!;
    const callable =
      input.checker
        .getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration ?? input.productionEntry)
        .getCallSignatures().length > 0;
    if ((row.kind === "callable") !== callable) {
      throw new Refusal(
        `public utility kind is wrong: ${row.exportName} is ${callable ? "callable" : "a value"}`,
      );
    }
  }
  for (const row of classification.privateRuntime) {
    if (row.reason.trim().length === 0)
      throw new Refusal(`private runtime export has no reason: ${row.exportName}`);
    add(row.exportName, "private");
  }
  exactPopulation(
    [...production.keys()],
    [...classified.keys()],
    "production runtime classification",
  );

  const detectedComponents = [...production]
    .filter(([, symbol]) => isComponentValuedExport(input.checker, symbol, input.productionEntry))
    .map(([name]) => name);
  exactPopulation(detectedComponents, [...classification.components], "component classification");

  const expectedPublic = [
    ...classification.components,
    ...classification.utilities.map((row) => row.exportName),
  ];
  exactPopulation([...publicCensus.keys()], expectedPublic, "catalog public barrel");
}

const REMOVAL_TEXT_EXTENSIONS = new Set([
  ".css",
  ".js",
  ".jsx",
  ".json",
  ".md",
  ".mjs",
  ".mts",
  ".ts",
  ".tsx",
  ".yaml",
  ".yml",
]);

function scopeContains(scope: string, path: string): boolean {
  if (!scope.includes("*")) return path === scope;
  const descendants = scope.endsWith("/**");
  const source = descendants ? scope.slice(0, -3) : scope;
  let pattern = "";
  for (let index = 0; index < source.length;) {
    if (source.startsWith("**/", index)) {
      pattern += "(?:.*/)?";
      index += 3;
    } else if (source.startsWith("**", index)) {
      pattern += ".*";
      index += 2;
    } else if (source[index] === "*") {
      pattern += "[^/]*";
      index += 1;
    } else {
      pattern += source[index]!.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
      index += 1;
    }
  }
  return new RegExp(`^${pattern}${descendants ? "(?:/.*)?" : ""}$`, "u").test(path);
}

function removalFiles(repoRoot: string, census: CatalogRemovalCensus): string[] {
  const excluded = census.scannerExclusions;
  const files: string[] = [];
  const visit = (absolute: string): void => {
    const relativePath = toPosix(relative(repoRoot, absolute));
    if (excluded.some((scope) => scopeContains(scope, relativePath))) return;
    const stats = statSafe(absolute, true);
    if (stats?.isDirectory) {
      for (const entry of readdirSync(absolute, { withFileTypes: true }).sort((left, right) =>
        bytewise(left.name, right.name),
      )) {
        if (entry.isSymbolicLink()) continue;
        visit(join(absolute, entry.name));
      }
      return;
    }
    const extension = relativePath.slice(relativePath.lastIndexOf("."));
    if (stats?.isFile && REMOVAL_TEXT_EXTENSIONS.has(extension)) files.push(relativePath);
  };
  for (const root of census.scanRoots) {
    const absolute = join(repoRoot, root);
    if (statSafe(absolute, true)?.isDirectory) visit(absolute);
  }
  return files.sort(bytewise);
}

function exactRemovalSites(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  exactPopulation(actual, expected, `removal census ${label}`);
}

export function validateCatalogRemovalCensus(
  repoRoot = REPO,
  census: CatalogRemovalCensus = CATALOG_REMOVAL_CENSUS,
): void {
  const files = removalFiles(repoRoot, census);
  const content = new Map(
    files.map((path) => [path, readUtf8(join(repoRoot, path), "removal census input")]),
  );
  const matching = (pattern: RegExp): string[] =>
    files.filter((path) => pattern.test(content.get(path) ?? ""));
  const aliasSites = files.filter(
    (path) =>
      path.startsWith("packages/catalog/src/solid/") && /["']~\//u.test(content.get(path) ?? ""),
  );
  const aliasConfigSites = [
    "packages/catalog/tsconfig.json",
    "packages/catalog/tsconfig.test.json",
    "packages/catalog/vitest.config.ts",
  ].filter((path) => {
    const source = content.get(path) ?? "";
    return /["']~\/\*["']\s*:/u.test(source) || /find\s*:\s*["']~\/["']/u.test(source);
  });
  exactRemovalSites(aliasSites, census.activeAliasSites, "active aliases");
  exactRemovalSites(aliasConfigSites, census.activeAliasConfigSites, "active alias config");
  exactRemovalSites(
    matching(/@karst\/catalog\/solid(?![-A-Za-z0-9._])/u),
    census.retiredSolidSites.map((row) => row.path),
    "retired /solid consumers",
  );
  exactRemovalSites(
    matching(
      /@karst\/catalog\/theme\.css|theme\.gen|vnext-style-authority|vnext-theme\.css|vnext-catalog-theme/u,
    ),
    census.retiredThemeSites.map((row) => row.path),
    "retired theme consumers",
  );
  exactRemovalSites(
    matching(/\b(?:catalogTheme|themeBytes|themeContentId|themeAsset|themePath|themeId)\b/u),
    census.styleThemeInputIdentitySites.map((row) => row.path),
    "style theme input/identity fields",
  );
  for (const row of [
    ...census.retiredSolidSites,
    ...census.retiredThemeSites,
    ...census.styleThemeInputIdentitySites,
  ]) {
    if (row.disposition.startsWith("stage3a-") || row.disposition === "retained-negative-control")
      continue;
    // Only a theme-input/identity site may be the contract's own theme pin.
    if (
      row.disposition === "catalog-contract-theme-pin" &&
      census.styleThemeInputIdentitySites.includes(row)
    )
      continue;
    throw new Refusal(`removal census site has no selected disposition: ${row.path}`);
  }
  for (const path of census.absentPhysicalGeneratedVirtualPaths) {
    if (statSafe(join(repoRoot, path), true) !== null) {
      throw new Refusal(`removal census expected absent physical/generated/virtual path: ${path}`);
    }
  }
}

/** Rewrites `import("/abs/node_modules/pkg/x")` to `import("pkg/x")`. */
function publicImportSpecifiers(text: string): string {
  return text.replace(/import\("([^"]+)"\)/gu, (_match, specifier: string) => {
    const marker = "/node_modules/";
    const dependencyOffset = specifier.lastIndexOf(marker);
    const publicSpecifier =
      dependencyOffset === -1 ? specifier : specifier.slice(dependencyOffset + marker.length);
    return `import(${JSON.stringify(publicSpecifier)})`;
  });
}

function assertTypeText(text: string, where: string): string {
  if (/\.\.\.\s*\d+\s+more/u.test(text)) throw new Refusal(`generated type is truncated: ${where}`);
  if (/import\(["'](?:\.{1,2}\/|\/)/u.test(text) || /(?:^|\/)solid\/vendor\//u.test(text)) {
    throw new Refusal(`generated type leaks a private catalog path: ${where}`);
  }
  return text;
}

type CompilerNodeWithSymbol = ts.Node & { readonly symbol?: ts.Symbol };

function symbolAt(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  // `typeToTypeNode` attaches a transient symbol to synthetic nodes that are
  // not resolvable through the public checker lookup. Keep that compatibility
  // fallback local; all source nodes use the public lookup first.
  return checker.getSymbolAtLocation(node) ?? (node as CompilerNodeWithSymbol).symbol;
}

function rightmostSymbol(
  checker: ts.TypeChecker,
  name: ts.EntityName | ts.EntityNameExpression | undefined,
): ts.Symbol | undefined {
  if (name === undefined) return undefined;
  const right = ts.isIdentifier(name)
    ? name
    : ts.isQualifiedName(name)
      ? name.right
      : ts.isPropertyAccessExpression(name)
        ? name.name
        : undefined;
  if (right === undefined) return undefined;
  return symbolAt(checker, right);
}

function entityNameParts(name: ts.EntityName | ts.EntityNameExpression): ts.Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  if (ts.isQualifiedName(name)) return [...entityNameParts(name.left), name.right];
  if (ts.isPropertyAccessExpression(name) && ts.isIdentifier(name.name)) {
    return [...entityNameParts(name.expression), name.name];
  }
  return [];
}

function importedTypeReference(
  checker: ts.TypeChecker,
  name: ts.EntityName | ts.EntityNameExpression,
  typeArguments: readonly ts.TypeNode[] | undefined,
): ts.ImportTypeNode | undefined {
  const parts = entityNameParts(name);
  if (parts.length === 0) return undefined;
  const root = parts[0]!;
  const symbol = symbolAt(checker, root);
  const declaration = symbol?.declarations?.find(
    (row) => ts.isImportSpecifier(row) || ts.isNamespaceImport(row) || ts.isImportClause(row),
  );
  if (declaration === undefined) return undefined;
  let importDeclaration: ts.Node = declaration;
  while (!ts.isImportDeclaration(importDeclaration) && importDeclaration.parent !== undefined) {
    importDeclaration = importDeclaration.parent;
  }
  if (
    !ts.isImportDeclaration(importDeclaration) ||
    !ts.isStringLiteral(importDeclaration.moduleSpecifier)
  ) {
    return undefined;
  }
  const specifier = importDeclaration.moduleSpecifier.text;
  if (specifier.startsWith(".")) return undefined;
  const qualifierParts = parts.slice(1).map((part) => part.text);
  if (ts.isImportSpecifier(declaration)) {
    qualifierParts.unshift(declaration.propertyName?.text ?? declaration.name.text);
  } else if (ts.isImportClause(declaration)) {
    qualifierParts.unshift("default");
  }
  if (qualifierParts.length === 0) return undefined;
  let qualifier: ts.EntityName = ts.factory.createIdentifier(qualifierParts[0]!);
  for (const part of qualifierParts.slice(1)) {
    qualifier = ts.factory.createQualifiedName(qualifier, part);
  }
  return ts.factory.createImportTypeNode(
    ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(specifier)),
    undefined,
    qualifier,
    typeArguments,
    false,
  );
}

function resolvedSymbol(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  return (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
}

function declarationSource(symbol: ts.Symbol): ts.SourceFile | undefined {
  return symbol.declarations?.[0]?.getSourceFile();
}

function dependencyPackage(fileName: string): string | undefined {
  const path = toPosix(fileName);
  const marker = "/node_modules/";
  const offset = path.lastIndexOf(marker);
  if (offset === -1) return undefined;
  const parts = path.slice(offset + marker.length).split("/");
  return parts[0]?.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function closureTypeSymbol(
  checker: ts.TypeChecker,
  symbol: ts.Symbol | undefined,
  renderingSource?: ts.SourceFile,
): ts.Symbol | undefined {
  if (symbol === undefined) return undefined;
  const resolved = resolvedSymbol(checker, symbol);
  if ((resolved.flags & ts.SymbolFlags.TypeParameter) !== 0) return undefined;
  const source = declarationSource(resolved);
  if (
    source === undefined ||
    /\/typescript\/lib\/lib\.[^/]+\.d\.ts$/u.test(toPosix(source.fileName))
  ) {
    return undefined;
  }
  const sourcePackage = dependencyPackage(source.fileName);
  const renderingPackage =
    renderingSource === undefined ? undefined : dependencyPackage(renderingSource.fileName);
  return inside(CATALOG_ROOT, resolve(source.fileName)) ||
    source === renderingSource ||
    (sourcePackage !== undefined && sourcePackage === renderingPackage)
    ? resolved
    : undefined;
}

function nonLibraryTypeSymbol(
  checker: ts.TypeChecker,
  symbol: ts.Symbol | undefined,
): ts.Symbol | undefined {
  if (symbol === undefined) return undefined;
  const resolved = resolvedSymbol(checker, symbol);
  if ((resolved.flags & ts.SymbolFlags.TypeParameter) !== 0) return undefined;
  const source = declarationSource(resolved);
  return source !== undefined &&
    !/\/typescript\/lib\/lib\.[^/]+\.d\.ts$/u.test(toPosix(source.fileName))
    ? resolved
    : undefined;
}

interface SymbolAccessibilityResult {
  readonly accessibility: 0 | 1 | 2 | 3;
}

interface AccessibilityChecker extends ts.TypeChecker {
  isSymbolAccessible(
    symbol: ts.Symbol,
    enclosingDeclaration: ts.Node,
    meaning: ts.SymbolFlags,
  ): SymbolAccessibilityResult;
}

function symbolIsAccessible(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  enclosingDeclaration: ts.Node,
): boolean {
  // TypeScript still supplies this operation at runtime, but it is intentionally
  // absent from the public TypeChecker declaration. Keep the private operation at
  // one checked boundary and use its stable numeric Accessible result locally.
  return (
    (checker as AccessibilityChecker).isSymbolAccessible(
      symbol,
      enclosingDeclaration,
      ts.SymbolFlags.Type,
    ).accessibility === 0
  );
}

let activeDependencySink: Set<string> | undefined;

class PublicDeclarationClosure {
  readonly #names = new Map<ts.Symbol, string>();
  readonly #queue: ts.Symbol[] = [];
  readonly #rendered = new Set<ts.Symbol>();
  readonly #valueNames = new Map<ts.Symbol, string>();
  readonly #valueQueue: ts.Symbol[] = [];
  readonly #renderedValues = new Set<ts.Symbol>();
  #fallbackSymbols = new Map<string, ts.Symbol | undefined>();
  #renderingSource: ts.SourceFile | undefined;
  readonly #sourceAny = new Map<ts.SourceFile, boolean>();
  /**
   * Each rendered type's text, by type, enclosing node and resolution source, with the dependency
   * names its rendering added. Component props repeat the same property types (the standard
   * attributes of every polymorphic component): about 26,000 renderings of under 2,000 distinct
   * keys, each one walking every import of the catalog barrel to name its symbols. A repeat returns
   * the first rendering's text and adds its names; the first rendering named and queued its symbols.
   */
  readonly #typeTexts = new Map<
    ts.Type,
    {
      enclosing: ts.Node;
      source: ts.SourceFile;
      text: string | undefined;
      names: readonly string[];
    }[]
  >();

  constructor(
    readonly checker: ts.TypeChecker,
    readonly sourceFiles: readonly ts.SourceFile[] = [],
  ) {}

  #unresolvedSymbol(name: string): ts.Symbol | undefined {
    const indexed = this.#fallbackSymbols.get(name);
    if (indexed !== undefined) return indexed;
    const candidates: ts.Symbol[] = [];
    for (const sourceFile of this.sourceFiles) {
      const locals = (sourceFile as ts.SourceFile & { locals?: ReadonlyMap<string, ts.Symbol> })
        .locals;
      const candidate =
        locals === undefined
          ? undefined
          : [...locals.values()].find((symbol) => symbol.getName() === name);
      const resolved = nonLibraryTypeSymbol(this.checker, candidate);
      if (resolved !== undefined && !candidates.includes(resolved)) candidates.push(resolved);
    }
    const sameSource =
      this.#renderingSource === undefined
        ? []
        : candidates.filter((symbol) => declarationSource(symbol) === this.#renderingSource);
    if (sameSource.length === 1) return sameSource[0];
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  #name(symbol: ts.Symbol): string {
    const existing = this.#names.get(symbol);
    if (existing !== undefined) return existing;
    const source = declarationSource(symbol);
    if (source === undefined)
      throw new Refusal(`public type dependency has no declaration: ${symbol.getName()}`);
    const sourcePath = toPosix(source.fileName);
    const dependencyMarker = "/node_modules/";
    const dependencyOffset = sourcePath.lastIndexOf(dependencyMarker);
    const stableSource = inside(CATALOG_ROOT, resolve(source.fileName))
      ? toPosix(relative(CATALOG_ROOT, source.fileName))
      : dependencyOffset === -1
        ? basename(sourcePath)
        : sourcePath.slice(dependencyOffset + dependencyMarker.length);
    const basis = `${stableSource}:${symbol.getName()}`;
    const suffix = canonicalId({ domain: "catalog-public-type-name-v1", basis }).slice(3, 11);
    const stem = symbol.getName().replace(/[^A-Za-z0-9_$]/gu, "_");
    const name = `CatalogType_${stem}_${suffix}`;
    this.#names.set(symbol, name);
    this.#queue.push(symbol);
    return name;
  }

  #valueName(symbol: ts.Symbol): string {
    const existing = this.#valueNames.get(symbol);
    if (existing !== undefined) return existing;
    const typeName = this.#name(symbol);
    this.#queue.pop();
    this.#names.delete(symbol);
    const name = typeName.replace("CatalogType_", "CatalogValue_");
    this.#valueNames.set(symbol, name);
    this.#valueQueue.push(symbol);
    return name;
  }

  /**
   * Renames closure symbols. With `canonicalUnionsIn`, also orders each union's members by their
   * printed text in that file: the checker orders them by type id, which is the order in which it
   * first created each type, so the same type prints differently under a checker that was queried
   * in another order (the watch worker's warm program and a cold generator run query theirs in
   * different orders). For the same
   * reason it orders a type literal's property signatures by name: a mapped type such as `Omit`
   * lists properties in the type-id order of its `keyof` union, so an unrelated edit elsewhere in
   * the program reorders them. Its index signatures (one per template-literal key of the same
   * `keyof`) come in the same order; they go first, ordered by their printed text, since index
   * signatures are not overloads. A literal with call, construct or method signatures keeps the
   * checker's order, since overload order is meaningful. Source declaration nodes keep their
   * authored order, which does not depend on the checker.
   */
  #transform(root: ts.Node, where: string, canonicalUnionsIn?: ts.SourceFile): ts.Node {
    const result = ts.transform(root, [
      (context) => (node) => {
        const visit = (current: ts.Node): ts.VisitResult<ts.Node> => {
          if (canonicalUnionsIn !== undefined && ts.isUnionTypeNode(current)) {
            const visited = ts.visitEachChild(current, visit, context);
            const keyed = visited.types.map((member) => ({
              member,
              key: publicImportSpecifiers(
                TYPE_PRINTER.printNode(ts.EmitHint.Unspecified, member, canonicalUnionsIn),
              ),
            }));
            keyed.sort((left, right) => bytewise(left.key, right.key));
            return ts.factory.updateUnionTypeNode(
              visited,
              ts.factory.createNodeArray(keyed.map((row) => row.member)),
            );
          }
          if (
            canonicalUnionsIn !== undefined &&
            ts.isTypeLiteralNode(current) &&
            current.members.every(
              (member) => ts.isPropertySignature(member) || ts.isIndexSignatureDeclaration(member),
            )
          ) {
            const visited = ts.visitEachChild(current, visit, context);
            const keyed = visited.members.map((member) => ({
              member,
              index: !ts.isPropertySignature(member),
              key: TYPE_PRINTER.printNode(
                ts.EmitHint.Unspecified,
                ts.isPropertySignature(member) ? member.name : member,
                canonicalUnionsIn,
              ),
            }));
            keyed.sort(
              (left, right) =>
                Number(right.index) - Number(left.index) || bytewise(left.key, right.key),
            );
            return ts.factory.updateTypeLiteralNode(
              visited,
              ts.factory.createNodeArray(keyed.map((row) => row.member)),
            );
          }
          if (ts.isComputedPropertyName(current) && ts.isIdentifier(current.expression)) {
            const symbol = rightmostSymbol(this.checker, current.expression);
            const local = closureTypeSymbol(this.checker, symbol, this.#renderingSource);
            if (local !== undefined) {
              const name = this.#valueName(local);
              activeDependencySink?.add(name);
              return ts.factory.createComputedPropertyName(ts.factory.createIdentifier(name));
            }
          }
          if (ts.isImportTypeNode(current)) {
            const local = closureTypeSymbol(
              this.checker,
              rightmostSymbol(this.checker, current.qualifier),
              this.#renderingSource,
            );
            if (local !== undefined) {
              const name = this.#name(local);
              activeDependencySink?.add(name);
              return ts.factory.createTypeReferenceNode(
                name,
                current.typeArguments?.map(
                  (argument) => ts.visitNode(argument, visit) as ts.TypeNode,
                ),
              );
            }
          }
          if (ts.isTypeReferenceNode(current)) {
            const typeArguments = current.typeArguments?.map(
              (argument) => ts.visitNode(argument, visit) as ts.TypeNode,
            );
            const imported = importedTypeReference(this.checker, current.typeName, typeArguments);
            if (imported !== undefined) return imported;
            const direct = rightmostSymbol(this.checker, current.typeName);
            const directClosure = closureTypeSymbol(this.checker, direct, this.#renderingSource);
            const inaccessible =
              direct !== undefined &&
              this.#renderingSource !== undefined &&
              !symbolIsAccessible(this.checker, direct, this.#renderingSource)
                ? nonLibraryTypeSymbol(this.checker, direct)
                : undefined;
            const unresolvedDirect =
              direct === undefined ||
              declarationSource(resolvedSymbol(this.checker, direct)) === undefined;
            const fallback =
              directClosure === undefined &&
              inaccessible === undefined &&
              unresolvedDirect &&
              ts.isIdentifier(current.typeName)
                ? this.#unresolvedSymbol(current.typeName.text)
                : undefined;
            const local = directClosure ?? inaccessible ?? fallback;
            if (local !== undefined) {
              const name = this.#name(local);
              activeDependencySink?.add(name);
              return ts.factory.createTypeReferenceNode(name, typeArguments);
            }
            return ts.visitEachChild(current, visit, context);
          }
          if (ts.isTypeQueryNode(current)) {
            const local = closureTypeSymbol(
              this.checker,
              rightmostSymbol(this.checker, current.exprName),
              this.#renderingSource,
            );
            if (local !== undefined) {
              const name = this.#name(local);
              activeDependencySink?.add(name);
              return ts.factory.createTypeReferenceNode(name, undefined);
            }
          }
          return ts.visitEachChild(current, visit, context);
        };
        return ts.visitNode(node, visit);
      },
    ]);
    try {
      const transformed = result.transformed[0];
      if (transformed === undefined)
        throw new Refusal(`checker failed to transform public type: ${where}`);
      return transformed;
    } finally {
      result.dispose();
    }
  }

  #hasAnyKeyword(root: ts.Node): boolean {
    let found = false;
    const visit = (node: ts.Node): void => {
      if (node.kind === ts.SyntaxKind.AnyKeyword) found = true;
      if (!found) ts.forEachChild(node, visit);
    };
    visit(root);
    return found;
  }

  #sourceHasAny(sourceFile: ts.SourceFile): boolean {
    const cached = this.#sourceAny.get(sourceFile);
    if (cached !== undefined) return cached;
    const found = this.#hasAnyKeyword(sourceFile);
    this.#sourceAny.set(sourceFile, found);
    return found;
  }

  #assertAnyWitness(
    node: ts.TypeNode,
    type: ts.Type,
    where: string,
    sourceFile: ts.SourceFile,
  ): void {
    if (!this.#hasAnyKeyword(node)) return;
    if (node.kind === ts.SyntaxKind.AnyKeyword && (type.flags & ts.TypeFlags.Any) === 0) {
      throw new Refusal(`checker rendered precise public type as any: ${where}`);
    }
    const witnessSources = new Set<ts.SourceFile>([sourceFile]);
    for (const symbol of [type.aliasSymbol, type.getSymbol()]) {
      for (const declaration of symbol?.declarations ?? [])
        witnessSources.add(declaration.getSourceFile());
    }
    if (![...witnessSources].some((candidate) => this.#sourceHasAny(candidate))) {
      throw new Refusal(`generated any has no source/upstream checker witness: ${where}`);
    }
  }

  renderNode(node: ts.TypeNode, where: string, sourceFile = TYPE_RENDER_FILE): string {
    const transformed = this.#transform(node, where, sourceFile);
    const raw = TYPE_PRINTER.printNode(ts.EmitHint.Unspecified, transformed, sourceFile);
    return assertTypeText(publicImportSpecifiers(raw), where);
  }

  renderType(
    type: ts.Type,
    enclosing: ts.Node,
    where: string,
    resolutionSource?: ts.SourceFile,
  ): string {
    const text = this.renderTypeIfPossible(
      type,
      enclosing,
      where,
      resolutionSource ?? enclosing.getSourceFile(),
    );
    if (text === undefined) throw new Refusal(`checker failed to render public type: ${where}`);
    return text;
  }

  /** The type's text, or undefined when the checker renders no node for it. */
  renderTypeIfPossible(
    type: ts.Type,
    enclosing: ts.Node,
    where: string,
    source: ts.SourceFile,
  ): string | undefined {
    const rows = this.#typeTexts.get(type) ?? [];
    const known = rows.find((row) => row.enclosing === enclosing && row.source === source);
    if (known !== undefined) {
      for (const name of known.names) activeDependencySink?.add(name);
      return known.text;
    }
    const outer = activeDependencySink;
    const names = new Set<string>();
    activeDependencySink = names;
    let text: string | undefined;
    try {
      const node = this.checker.typeToTypeNode(type, enclosing, TYPE_NODE_FLAGS);
      text = node === undefined ? undefined : this.renderNodeForType(node, type, where, source);
    } finally {
      activeDependencySink = outer;
    }
    for (const name of names) outer?.add(name);
    rows.push({ enclosing, source, text, names: [...names] });
    this.#typeTexts.set(type, rows);
    return text;
  }

  renderNodeForType(
    node: ts.TypeNode,
    type: ts.Type,
    where: string,
    sourceFile = TYPE_RENDER_FILE,
  ): string {
    const previous = this.#fallbackSymbols;
    const previousSource = this.#renderingSource;
    this.#fallbackSymbols = this.#typeSymbols(type);
    this.#renderingSource = sourceFile;
    try {
      this.#assertAnyWitness(node, type, where, sourceFile);
      return this.renderNode(node, where);
    } finally {
      this.#fallbackSymbols = previous;
      this.#renderingSource = previousSource;
    }
  }

  #typeSymbols(root: ts.Type): Map<string, ts.Symbol | undefined> {
    const symbols = new Map<string, ts.Symbol | undefined>();
    const seen = new Set<ts.Type>();
    const add = (candidate: ts.Symbol | undefined): void => {
      const symbol = nonLibraryTypeSymbol(this.checker, candidate);
      if (symbol === undefined) return;
      const name = symbol.getName();
      const existing = symbols.get(name);
      if (!symbols.has(name)) symbols.set(name, symbol);
      else if (existing !== symbol) symbols.set(name, undefined);
    };
    const visit = (type: ts.Type | undefined): void => {
      if (type === undefined || seen.has(type)) return;
      seen.add(type);
      add(type.aliasSymbol);
      add(type.getSymbol());
      if (type.isUnionOrIntersection()) {
        for (const member of type.types) visit(member);
      }
      for (const argument of (type as ts.Type & { aliasTypeArguments?: readonly ts.Type[] })
        .aliasTypeArguments ?? []) {
        visit(argument);
      }
      if (
        (type.flags & ts.TypeFlags.Object) !== 0 &&
        ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0
      ) {
        for (const argument of this.checker.getTypeArguments(type as ts.TypeReference))
          visit(argument);
      }
      for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
        for (const parameter of signature.getParameters()) {
          visit(
            this.checker.getTypeOfSymbolAtLocation(
              parameter,
              parameter.valueDeclaration ?? declarationSource(parameter) ?? TYPE_RENDER_FILE,
            ),
          );
        }
        visit(signature.getReturnType());
        for (const parameter of signature.getTypeParameters() ?? []) {
          visit(parameter.getConstraint());
          visit(parameter.getDefault());
        }
      }
    };
    visit(root);
    return symbols;
  }

  #typeParameters(declaration: ts.TypeAliasDeclaration | ts.InterfaceDeclaration): string {
    if (!declaration.typeParameters?.length) return "";
    const transformed = declaration.typeParameters.map(
      (parameter) =>
        this.#transform(
          parameter,
          `${declaration.name.text}.${parameter.name.text}`,
        ) as ts.TypeParameterDeclaration,
    );
    return `<${transformed
      .map((parameter) =>
        TYPE_PRINTER.printNode(ts.EmitHint.Unspecified, parameter, declaration.getSourceFile()),
      )
      .join(", ")}>`;
  }

  #declaration(symbol: ts.Symbol): SolidCatalogDeclaration {
    const name = this.#name(symbol);
    const dependencies = new Set<string>();
    const previous = activeDependencySink;
    const previousSource = this.#renderingSource;
    activeDependencySink = dependencies;
    this.#renderingSource = declarationSource(symbol);
    try {
      const aliases = symbol.declarations?.filter(ts.isTypeAliasDeclaration) ?? [];
      if (aliases.length > 0) {
        const declaration = aliases[0]!;
        const body = this.#transform(declaration.type, name) as ts.TypeNode;
        return {
          id: name,
          text: `export type ${name}${this.#typeParameters(declaration)} = ${TYPE_PRINTER.printNode(ts.EmitHint.Unspecified, body, declaration.getSourceFile())};`,
          dependencies: [...dependencies].filter((dep) => dep !== name).sort(bytewise),
        };
      }
      const interfaces = symbol.declarations?.filter(ts.isInterfaceDeclaration) ?? [];
      if (interfaces.length > 0) {
        const declaration = interfaces[0]!;
        const parts: string[] = [];
        for (const row of interfaces) {
          for (const heritage of row.heritageClauses ?? []) {
            for (const inherited of heritage.types) {
              const inheritedType = this.checker.getTypeAtLocation(inherited);
              parts.push(this.renderType(inheritedType, inherited, `${name}.heritage`));
            }
          }
          const members = ts.factory.createTypeLiteralNode(
            row.members.map(
              (member) => this.#transform(member, `${name}.member`) as ts.TypeElement,
            ),
          );
          parts.push(TYPE_PRINTER.printNode(ts.EmitHint.Unspecified, members, row.getSourceFile()));
        }
        return {
          id: name,
          text: `export type ${name}${this.#typeParameters(declaration)} = ${parts.join(" & ")};`,
          dependencies: [...dependencies].filter((dep) => dep !== name).sort(bytewise),
        };
      }
      const enums = symbol.declarations?.filter(ts.isEnumDeclaration) ?? [];
      if (enums.length > 0) {
        const values = this.checker.getTypeOfSymbolAtLocation(symbol, enums[0]!).getProperties();
        if (values.length === 0)
          throw new Refusal(`public enum dependency is empty: ${symbol.getName()}`);
      }
      const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
      if (declaration === undefined)
        throw new Refusal(`unsupported public type dependency: ${symbol.getName()}`);
      const valueType = this.checker.getTypeOfSymbolAtLocation(symbol, declaration);
      return {
        id: name,
        text: `export type ${name} = ${this.renderType(valueType, declaration, name)};`,
        dependencies: [...dependencies].filter((dep) => dep !== name).sort(bytewise),
      };
    } finally {
      activeDependencySink = previous;
      this.#renderingSource = previousSource;
    }
  }

  drain(): SolidCatalogDeclaration[] {
    const rows: SolidCatalogDeclaration[] = [];
    let typeIndex = 0;
    let valueIndex = 0;
    while (typeIndex < this.#queue.length || valueIndex < this.#valueQueue.length) {
      while (typeIndex < this.#queue.length) {
        const symbol = this.#queue[typeIndex++]!;
        if (this.#rendered.has(symbol)) continue;
        this.#rendered.add(symbol);
        rows.push(this.#declaration(symbol));
      }
      while (valueIndex < this.#valueQueue.length) {
        const symbol = this.#valueQueue[valueIndex++]!;
        if (this.#renderedValues.has(symbol)) continue;
        this.#renderedValues.add(symbol);
        const name = this.#valueNames.get(symbol)!;
        const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
        if (declaration === undefined)
          throw new Refusal(`public value dependency has no declaration: ${symbol.getName()}`);
        const type = this.checker.getTypeOfSymbolAtLocation(symbol, declaration);
        const valueType =
          (type.flags & ts.TypeFlags.UniqueESSymbol) !== 0
            ? "unique symbol"
            : type.isStringLiteral()
              ? JSON.stringify(type.value)
              : type.isNumberLiteral()
                ? String(type.value)
                : undefined;
        if (valueType === undefined) {
          throw new Refusal(`unsupported computed public value dependency: ${symbol.getName()}`);
        }
        rows.push({
          id: name,
          text: `export declare const ${name}: ${valueType};`,
          dependencies: [],
        });
      }
    }
    return rows;
  }
}

let activeTypeClosure: PublicDeclarationClosure | undefined;

function typeText(
  checker: ts.TypeChecker,
  type: ts.Type,
  enclosing: ts.Node,
  where: string,
  resolutionSource?: ts.SourceFile,
): string {
  if (activeTypeClosure === undefined) {
    throw new Refusal(`public declaration closure is not active: ${where}`);
  }
  return activeTypeClosure.renderType(type, enclosing, where, resolutionSource);
}

function typeParametersText(
  checker: ts.TypeChecker,
  signature: ts.Signature,
  enclosing: ts.Node,
  where: string,
): string {
  const parameters = signature.getTypeParameters() ?? [];
  const declaration = signature.getDeclaration();
  const declarationParameters = ts.isFunctionLike(declaration)
    ? (declaration.typeParameters ?? [])
    : [];
  if (parameters.length === 0) return "";
  return `<${parameters
    .map((parameter) => {
      const index = parameters.indexOf(parameter);
      const name = declarationParameters[index]?.name.text;
      if (!name) throw new Refusal(`public type parameter is unnamed: ${where}`);
      const constraint = parameter.getConstraint();
      const defaultType = parameter.getDefault();
      const constraintText = constraint
        ? ` extends ${typeText(checker, constraint, enclosing, `${where}.${name}.constraint`)}`
        : "";
      const defaultText = defaultType
        ? ` = ${typeText(checker, defaultType, enclosing, `${where}.${name}.default`)}`
        : "";
      return `${name}${constraintText}${defaultText}`;
    })
    .join(", ")}>`;
}

function typeParameterNames(signature: ts.Signature, where: string): string[] {
  const parameters = signature.getTypeParameters() ?? [];
  const declaration = signature.getDeclaration();
  const declarationParameters = ts.isFunctionLike(declaration)
    ? (declaration.typeParameters ?? [])
    : [];
  return parameters.map((parameter, index) => {
    const name = declarationParameters[index]?.name.text;
    if (!name) throw new Refusal(`public type parameter is unnamed: ${where}`);
    return name;
  });
}

function publicPropsDeclarations(
  checker: ts.TypeChecker,
  exportName: string,
  signature: ts.Signature,
  propsType: ts.Type,
  enclosing: ts.Node,
): { declarations: SolidCatalogDeclaration[]; props: SolidCatalogProp[] } {
  const publicId = `${exportName}PublicProps`;
  const detailId = `${exportName}PropDetails`;
  const typeParameters = typeParametersText(checker, signature, enclosing, `${exportName}.props`);
  const typeArguments = typeParameterNames(signature, `${exportName}.props`);
  const appliedPublicType = `${publicId}${typeArguments.length === 0 ? "" : `<${typeArguments.join(", ")}>`}`;
  const signatureNode = checker.signatureToSignatureDeclaration(
    signature,
    ts.SyntaxKind.FunctionType,
    enclosing,
    TYPE_NODE_FLAGS,
  );
  const signatureProps = signatureNode?.parameters[0]?.type;
  if (signatureProps === undefined || activeTypeClosure === undefined) {
    throw new Refusal(`checker failed to render public component props: ${exportName}`);
  }
  const closure = activeTypeClosure;
  const exactProps = closure.renderNodeForType(signatureProps, propsType, `${exportName}.props`);
  const properties = checker
    .getApparentType(propsType)
    .getProperties()
    .slice()
    .sort((left, right) => bytewise(left.getName(), right.getName()));
  const props: SolidCatalogProp[] = [];
  const fields = properties.map((property) => {
    const optional = (property.flags & ts.SymbolFlags.Optional) !== 0;
    const declaration = property.valueDeclaration ?? property.declarations?.[0] ?? enclosing;
    const propertyType = checker.getTypeOfSymbolAtLocation(property, declaration);
    const text =
      closure.renderTypeIfPossible(
        propertyType,
        enclosing,
        `${exportName}.${property.getName()}`,
        declaration.getSourceFile(),
      ) ?? `${appliedPublicType}[${JSON.stringify(property.getName())}]`;
    if (keepFocusedComponentProp(checker, property)) {
      props.push({
        name: property.getName(),
        optional,
        type: text.replace(/\n\s*/gu, " "),
        ...classifyPropKind(checker, propertyType),
      });
    }
    const propertyName = isIdentifierText(property.getName())
      ? property.getName()
      : JSON.stringify(property.getName());
    return `  ${propertyName}${optional ? "?" : ""}: ${text};`;
  });
  return {
    props,
    declarations: [
      {
        id: publicId,
        text: [
          "/** Complete public props. Polymorphic props include the standard attributes, events, children and ref of T. */",
          `export type ${publicId}${typeParameters} = ${exactProps};`,
        ].join("\n"),
        dependencies: [],
      },
      {
        id: detailId,
        text: [
          "/** Named component-specific prop details; PublicProps above remains the complete authority. */",
          `export type ${detailId}${typeParameters} = {`,
          ...fields,
          "};",
        ].join("\n"),
        dependencies: [publicId],
      },
    ],
  };
}

const GENERIC_PLATFORM_ORIGIN = [
  /\/typescript\/lib\/lib\.dom(?:\.iterable|\.asynciterable)?(?:\.[^/]+)?\.d\.ts$/u,
  /\/lib\.dom(?:\.iterable|\.asynciterable)?\.d\.ts$/u,
  /\/@solidjs\/web\/types(?:-cjs)?\/jsx(?:-properties)?\.d\.ts$/u,
  /\/packages\/solid-kernel\/types\/solid\/src\/jsx(?:-runtime)?\.d\.ts$/u,
  /\/csstype\/(?:index\.d\.ts|index\.js\.d\.ts)$/u,
] as const;

export function isGenericPlatformOriginFile(fileName: string): boolean {
  const path = toPosix(fileName);
  return GENERIC_PLATFORM_ORIGIN.some((pattern) => pattern.test(path));
}

export function focusedPropOriginDeclarations(
  checker: ts.TypeChecker,
  property: ts.Symbol,
): readonly ts.Declaration[] {
  const roots = checker.getRootSymbols(property);
  const symbols = roots.length > 0 ? roots : [property];
  const declarations: ts.Declaration[] = [];
  const seen = new Set<ts.Declaration>();
  for (const symbol of symbols) {
    for (const declaration of symbol.declarations ?? []) {
      if (seen.has(declaration)) continue;
      seen.add(declaration);
      declarations.push(declaration);
    }
  }
  return declarations;
}

export function keepFocusedPropDeclarations(declarations: readonly ts.Declaration[]): boolean {
  if (declarations.length === 0) return true;
  return declarations.some(
    (declaration) => !isGenericPlatformOriginFile(declaration.getSourceFile().fileName),
  );
}

/**
 * Classifies a prop from its checker type, ignoring `undefined` and `null`.
 * Enum values are sorted bytewise so the output does not depend on checker type ids.
 */
export function classifyPropKind(
  checker: ts.TypeChecker,
  propType: ts.Type,
): Pick<SolidCatalogProp, "kind" | "values"> {
  const type = checker.getNonNullableType(propType);
  const members = type.isUnion() ? type.types : [type];
  if (members.every((member) => (member.flags & ts.TypeFlags.BooleanLiteral) !== 0)) {
    const booleans = new Set(members.map((member) => checker.typeToString(member)));
    if (booleans.size === 2) return { kind: "boolean" };
  }
  if (
    members.every(
      (member) => (member.flags & (ts.TypeFlags.Number | ts.TypeFlags.NumberLiteral)) !== 0,
    )
  ) {
    return { kind: "number" };
  }
  if (members.every((member) => member.isStringLiteral())) {
    const values = members.map((member) => (member as ts.StringLiteralType).value).sort(bytewise);
    return { kind: "enum", values };
  }
  return { kind: "other" };
}

export function keepFocusedComponentProp(checker: ts.TypeChecker, property: ts.Symbol): boolean {
  return keepFocusedPropDeclarations(focusedPropOriginDeclarations(checker, property));
}

function declarationsForExport(
  checker: ts.TypeChecker,
  exportName: string,
  symbol: ts.Symbol,
  enclosing: ts.Node,
  kind: "component" | "utility",
): {
  declarations: SolidCatalogDeclaration[];
  exportIds: string[];
  props?: readonly SolidCatalogProp[];
} {
  const dependencies = new Set<string>();
  const previous = activeDependencySink;
  activeDependencySink = dependencies;
  try {
    const type = checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration ?? enclosing);
    const signatures = type.getCallSignatures();
    if (kind === "component" && signatures.length === 0) {
      throw new Refusal(`component has no call signature: ${exportName}`);
    }
    const signatureText = typeText(checker, type, enclosing, exportName);
    const declarations: SolidCatalogDeclaration[] = [];
    let props: readonly SolidCatalogProp[] | undefined;
    if (kind === "component") {
      const propsParameter = signatures[0]!.getParameters()[0];
      if (propsParameter !== undefined) {
        const propsType = checker.getTypeOfSymbolAtLocation(
          propsParameter,
          propsParameter.valueDeclaration ?? enclosing,
        );
        const publicProps = publicPropsDeclarations(
          checker,
          exportName,
          signatures[0]!,
          propsType,
          enclosing,
        );
        declarations.push(...publicProps.declarations);
        props = publicProps.props;
      } else {
        props = [];
      }
    }
    declarations.push({
      id: exportName,
      text: `export declare const ${exportName}: ${signatureText};`,
      dependencies: [],
    });
    const closure = [...dependencies].sort(bytewise);
    const withClosure = declarations.map((row) => ({
      ...row,
      dependencies: [...new Set([...row.dependencies, ...closure])]
        .filter((dependency) => dependency !== row.id)
        .sort(bytewise),
    }));
    return {
      declarations: withClosure,
      exportIds: withClosure.map((row) => row.id),
      ...(props === undefined ? {} : { props }),
    };
  } finally {
    activeDependencySink = previous;
  }
}

function validateGuidance(
  guidance: SolidCatalogGuidanceSource,
  census: Map<string, ts.Symbol>,
  classification: CatalogPublicSurfaceClassification,
): void {
  const classified = new Map<string, "component" | "utility">();
  const entryIds = new Set<string>();
  if (guidance.components.length === 0) throw new Refusal("empty component set");
  for (const row of guidance.entries) {
    if (entryIds.has(row.id)) throw new Refusal(`duplicate guidance entry: ${row.id}`);
    entryIds.add(row.id);
    if (
      row.id.length === 0 ||
      row.title.trim().length === 0 ||
      row.description.trim().length === 0
    ) {
      throw new Refusal(
        `guidance entry has an empty id, title or description: ${row.id || "<empty>"}`,
      );
    }
    if (row.guidance.trim().length === 0)
      throw new Refusal(`guidance entry has empty guidance: ${row.id}`);
    for (const related of row.relatedEntries) {
      if (!guidance.entries.some((entry) => entry.id === related)) {
        throw new Refusal(`related entry does not resolve: ${row.id} -> ${related}`);
      }
    }
  }
  for (const row of guidance.components) {
    if (!census.has(row.exportName)) {
      throw new Refusal(`classified export is not a runtime export: ${row.exportName}`);
    }
    if (classified.has(row.exportName))
      throw new Refusal(`duplicate export classification: ${row.exportName}`);
    classified.set(row.exportName, "component");
    const entry = guidance.entries.find((candidate) => candidate.id === row.entry);
    if (entry?.kind !== "component") {
      throw new Refusal(
        `component references non-component entry: ${row.exportName} -> ${row.entry}`,
      );
    }
    if (entry.apiExports?.length !== 1 || entry.apiExports[0] !== row.exportName) {
      throw new Refusal(
        `component entry API does not equal its export: ${row.exportName} -> ${row.entry}`,
      );
    }
    if (row.family && !entryIds.has(row.family.entry)) {
      throw new Refusal(
        `component references unknown family: ${row.exportName} -> ${row.family.entry}`,
      );
    }
  }
  for (const row of guidance.utilities) {
    if (!census.has(row.exportName)) {
      throw new Refusal(`classified export is not a runtime export: ${row.exportName}`);
    }
    if (classified.get(row.exportName) === "component") {
      throw new Refusal(`export classified twice (component and utility): ${row.exportName}`);
    }
    if (classified.has(row.exportName))
      throw new Refusal(`duplicate export classification: ${row.exportName}`);
    classified.set(row.exportName, "utility");
    const entry = guidance.entries.find((candidate) => candidate.id === row.entry);
    if (entry?.kind !== "utility") {
      throw new Refusal(`utility references non-utility entry: ${row.exportName} -> ${row.entry}`);
    }
    if (entry.apiExports?.length !== 1 || entry.apiExports[0] !== row.exportName) {
      throw new Refusal(
        `utility entry API does not equal its export: ${row.exportName} -> ${row.entry}`,
      );
    }
  }
  exactPopulation(
    guidance.components.map((row) => row.exportName),
    [...classification.components],
    "authored component guidance",
  );
  exactPopulation(
    guidance.utilities.map((row) => row.exportName),
    classification.utilities.map((row) => row.exportName),
    "authored utility guidance",
  );
  const byExport = new Map(guidance.components.map((row) => [row.exportName, row]));
  for (const row of guidance.components) {
    const family = row.family;
    if (family === undefined) {
      continue;
    }
    const familyEntry = guidance.entries.find((entry) => entry.id === family.entry);
    if (familyEntry?.kind !== "family") {
      throw new Refusal(
        `component family is not a family entry: ${row.exportName} -> ${family.entry}`,
      );
    }
    if (family.role === "root" && family.ancestors && family.ancestors.length > 0) {
      throw new Refusal(`standalone or root composition carries ancestors: ${row.exportName}`);
    }
    if (family.role === "part") {
      if (!family.ancestors || family.ancestors.length === 0) {
        throw new Refusal(`part composition has no ancestors: ${row.exportName}`);
      }
    }
    for (const ancestor of family.ancestors ?? []) {
      if (ancestor === row.exportName)
        throw new Refusal(`composition ancestor is self: ${row.exportName}`);
      const parent = byExport.get(ancestor);
      if (parent === undefined)
        throw new Refusal(`unknown composition ancestor: ${row.exportName} -> ${ancestor}`);
      if (parent.family === undefined) {
        throw new Refusal(`composition ancestor is standalone: ${row.exportName} -> ${ancestor}`);
      }
      if (parent.family.entry !== family.entry) {
        throw new Refusal(`cross-family composition ancestor: ${row.exportName} -> ${ancestor}`);
      }
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const walk = (name: string): void => {
    if (visited.has(name)) return;
    if (visiting.has(name)) throw new Refusal(`composition cycle: ${name}`);
    visiting.add(name);
    for (const ancestor of byExport.get(name)?.family?.ancestors ?? []) walk(ancestor);
    visiting.delete(name);
    visited.add(name);
  };
  for (const name of byExport.keys()) walk(name);

  for (const entry of guidance.entries.filter((row) => row.kind === "family")) {
    const members = guidance.components.filter((row) => row.family?.entry === entry.id);
    if (members.length === 0)
      throw new Refusal(`family entry has no component members: ${entry.id}`);
    const roots = members.filter((row) => row.family?.role === "root");
    if (roots.length !== 1)
      throw new Refusal(`family entry must have exactly one root: ${entry.id}`);
    exactPopulation(
      entry.apiExports ?? [],
      members.map((row) => row.exportName),
      `family API exports ${entry.id}`,
    );
    for (const member of members) {
      if (!entry.relatedEntries.includes(member.entry)) {
        throw new Refusal(
          `family entry does not relate its component: ${entry.id} -> ${member.entry}`,
        );
      }
    }
  }

  const classifiedNames = new Set(classified.keys());
  for (const entry of guidance.entries) {
    const uses = new Set(entry.apiExports ?? []);
    if (uses.size !== (entry.apiExports?.length ?? 0)) {
      throw new Refusal(`duplicate example use: ${entry.id}`);
    }
    for (const name of uses) {
      if (!classifiedNames.has(name)) {
        throw new Refusal(`example uses do not equal imports: ${entry.id} -> ${name}`);
      }
    }
    if (entry.kind === "example" && entry.examples.length === 0) {
      throw new Refusal(`example entry has no example source: ${entry.id}`);
    }
    for (const [index, example] of entry.examples.entries()) {
      const source = ts.createSourceFile(
        `${entry.id.replaceAll("/", "-")}-${index}.tsx`,
        example,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      const diagnostics =
        (source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] })
          .parseDiagnostics ?? [];
      if (diagnostics.length > 0)
        throw new Refusal(`example is not parseable TSX: ${entry.id}[${index}]`);
      const imports: string[] = [];
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
          continue;
        if (statement.moduleSpecifier.text !== PACKAGE_SPECIFIER) continue;
        const bindings = statement.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) {
          throw new Refusal(
            `example catalog import must use named bindings: ${entry.id}[${index}]`,
          );
        }
        for (const element of bindings.elements)
          imports.push((element.propertyName ?? element.name).text);
      }
      const actual = [...new Set(imports)].sort(bytewise);
      if (entry.kind === "family") {
        if (actual.length !== imports.length) {
          throw new Refusal(`family example has duplicate catalog import: ${entry.id}[${index}]`);
        }
        for (const name of actual) {
          if (!classifiedNames.has(name)) {
            throw new Refusal(
              `family example imports unknown catalog export: ${entry.id}[${index}] -> ${name}`,
            );
          }
        }
        const root = guidance.components.find(
          (row) => row.family?.entry === entry.id && row.family.role === "root",
        );
        if (root === undefined || !actual.includes(root.exportName)) {
          throw new Refusal(`family example omits family root: ${entry.id}[${index}]`);
        }
        continue;
      }
      const expected = [...uses].sort(bytewise);
      if (actual.length !== imports.length || JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Refusal(`example imports do not equal apiExports: ${entry.id}[${index}]`);
      }
    }
  }
}

/** Opening's production semantic derive, with candidate catalog membership rather than stale output. */
export async function validateCatalogExampleAdmission(
  guidance: SolidCatalogGuidanceSource,
): Promise<{ examples: number; durationMs: number }> {
  const started = performance.now();
  const { deriveColdSemanticProject, unresolvedElementTagDiagnostic } =
    await import("../packages/authoring/src/project-derive.ts");
  const { ViewStateError } = await import("../packages/authoring/src/diagnostics.ts");
  const { NO_CATALOG_RECORDS_V1 } = await import("../packages/nf-core/src/catalog-record.ts");
  const membership = {
    packageSpecifier: PACKAGE_SPECIFIER,
    componentNames: guidance.components.map((row) => row.exportName),
  };
  const options = {
    // Guidance examples name no catalog records.
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: new Map([
      [
        PACKAGE_SPECIFIER,
        new Set([...guidance.components, ...guidance.utilities].map((row) => row.exportName)),
      ],
    ]),
    solidCatalogMembership: membership,
  };
  let examples = 0;
  for (const entry of guidance.entries) {
    for (const [index, source] of entry.examples.entries()) {
      try {
        const project = await deriveColdSemanticProject([{ path: "src/App.tsx", source }], options);
        const diagnostic = unresolvedElementTagDiagnostic(project, membership);
        if (diagnostic !== null) throw new ViewStateError(diagnostic);
      } catch (error) {
        throw catalogExampleAdmissionRefusal(entry.id, index, source, error);
      }
      examples += 1;
    }
  }
  return { examples, durationMs: performance.now() - started };
}

/** Preserve the gate's code and candidate span; unpositioned faults address the whole example. */
export function catalogExampleAdmissionRefusal(
  entry: string,
  index: number,
  source: string,
  error: unknown,
): Refusal {
  const diagnostic = error as {
    code?: string;
    message?: string;
    repair?: { params?: { candidateStart?: number; candidateEnd?: number } };
  } | null;
  const params = diagnostic?.repair?.params;
  const start = params?.candidateStart ?? 0;
  const end = params?.candidateEnd ?? source.length;
  const span = params?.candidateStart === undefined ? "whole-example span" : "span";
  return new Refusal(
    `example project gate refused: ${entry}[${index}] ${diagnostic?.code ?? "uncoded"} ` +
      `${span} src/App.tsx:[${start},${end}): ${diagnostic?.message ?? String(error)}`,
  );
}

/**
 * Checks the guidance examples with tsrs: each a `.tsx` root of a program under the catalog
 * tsconfig whose `karst/catalog` is the catalog barrel. Any diagnostic refuses, the first in tsc's
 * order, named by its example when it is in one.
 */
export function validateExampleTypes(
  loaded: LoadedCatalogProgram,
  guidance: SolidCatalogGuidanceSource,
): void {
  const examples = guidance.entries.flatMap((entry) =>
    entry.examples.map((source, index) => ({ entry: entry.id, index, source })),
  );
  if (examples.length === 0) return;
  const files = new Map(examples.map((example, at) => [`${at}.tsx`, example.source]));
  // An extending config's `paths` replaces the catalog's, and resolves against its own directory.
  const paths = Object.fromEntries(
    Object.entries({ ...loaded.parsed.options.paths, [PACKAGE_SPECIFIER]: ["src/index.ts"] }).map(
      ([specifier, targets]) => [specifier, targets.map((target) => resolve(CATALOG_ROOT, target))],
    ),
  );
  const { directory, diagnostics } = tsrsDiagnostics(
    CATALOG_ROOT,
    join(CATALOG_ROOT, "tsconfig.json"),
    { compilerOptions: { paths }, include: [], files: [...files.keys()] },
    files,
  );
  const first = diagnostics[0];
  if (first === undefined) return;
  const inExample = first.startsWith(`${directory}/`) ? first.slice(directory.length + 1) : "";
  const example = examples[Number.parseInt(inExample, 10)];
  throw new Refusal(
    example === undefined
      ? `example does not typecheck: ${first}`
      : `example does not typecheck: ${example.entry}[${example.index}]: ${inExample.slice(inExample.indexOf("("))}`,
  );
}

export function buildSolidCatalogKnowledge(input: {
  checker: ts.TypeChecker;
  entry: ts.SourceFile;
  sourceFiles?: readonly ts.SourceFile[];
  guidance: SolidCatalogGuidanceSource;
  packageSpecifier?: "karst/catalog";
  classification?: CatalogPublicSurfaceClassification;
}): SolidCatalogKnowledge {
  const previousClosure = activeTypeClosure;
  activeTypeClosure = new PublicDeclarationClosure(input.checker, input.sourceFiles);
  try {
    const census = publicValueExportsOf(input.checker, input.entry);
    validateGuidance(input.guidance, census, input.classification ?? CATALOG_PUBLIC_SURFACE);
    const declarations: SolidCatalogDeclaration[] = [];
    const exportRows: {
      exportName: string;
      declarationIds: readonly string[];
      props?: readonly SolidCatalogProp[];
    }[] = [];
    const seenDeclaration = new Set<string>();
    const addDeclarations = (rows: readonly SolidCatalogDeclaration[]): void => {
      for (const row of rows) {
        if (seenDeclaration.has(row.id)) {
          throw new Refusal(`duplicate declaration id: ${row.id}`);
        }
        seenDeclaration.add(row.id);
        declarations.push(row);
      }
    };
    for (const row of [...input.guidance.components].sort((left, right) =>
      bytewise(left.exportName, right.exportName),
    )) {
      const symbol = census.get(row.exportName);
      if (symbol === undefined)
        throw new Refusal(`classified export is not a runtime export: ${row.exportName}`);
      const built = declarationsForExport(
        input.checker,
        row.exportName,
        symbol,
        input.entry,
        "component",
      );
      if (built.props === undefined)
        throw new Refusal(`component prop summary is absent: ${row.exportName}`);
      addDeclarations(built.declarations);
      exportRows.push({
        exportName: row.exportName,
        declarationIds: built.exportIds,
        props: built.props,
      });
    }
    for (const row of [...input.guidance.utilities].sort((left, right) =>
      bytewise(left.exportName, right.exportName),
    )) {
      const symbol = census.get(row.exportName);
      if (symbol === undefined)
        throw new Refusal(`classified export is not a runtime export: ${row.exportName}`);
      const built = declarationsForExport(
        input.checker,
        row.exportName,
        symbol,
        input.entry,
        "utility",
      );
      addDeclarations(built.declarations);
      exportRows.push({ exportName: row.exportName, declarationIds: built.exportIds });
    }
    addDeclarations(activeTypeClosure.drain());
    const components = [...input.guidance.components]
      .sort((left, right) => bytewise(left.exportName, right.exportName))
      .map((row) => ({
        exportName: row.exportName,
        guidanceEntry: row.entry,
        ...(row.family
          ? {
              family: {
                entry: row.family.entry,
                role: row.family.role,
                ...(row.family.ancestors
                  ? { ancestors: [...row.family.ancestors].sort(bytewise) }
                  : {}),
              },
            }
          : {}),
      }));
    const utilities = [...input.guidance.utilities]
      .sort((left, right) => bytewise(left.exportName, right.exportName))
      .map((row) => ({ exportName: row.exportName, guidanceEntry: row.entry }));
    const entries = [...input.guidance.entries]
      .sort((left, right) => bytewise(left.id, right.id))
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        description: row.description,
        ...(row.apiExports ? { apiExports: [...row.apiExports].sort(bytewise) } : {}),
        relatedEntries: [...row.relatedEntries].sort(bytewise),
        guidance: row.guidance,
        examples: [...row.examples],
        ...(row.requires === undefined ? {} : { requires: row.requires }),
      }));
    const projection = {
      domain: KNOWLEDGE_DOMAIN,
      schema: SCHEMA_NAME,
      packageSpecifier: input.packageSpecifier ?? PACKAGE_SPECIFIER,
      api: {
        declarations: [...declarations].sort((left, right) => bytewise(left.id, right.id)),
        exports: [...exportRows].sort((left, right) => bytewise(left.exportName, right.exportName)),
      },
      runtime: { components, utilities },
      entries,
    };
    return {
      schema: SCHEMA_NAME,
      id: canonicalId(projection),
      packageSpecifier: input.packageSpecifier ?? PACKAGE_SPECIFIER,
      api: projection.api,
      runtime: projection.runtime,
      entries: projection.entries,
    };
  } finally {
    activeTypeClosure = previousClosure;
  }
}

function renderKnowledge(knowledge: SolidCatalogKnowledge): string {
  // Non-ASCII characters as JSON escapes: a single one would make V8 hold the whole literal, which
  // the module keeps alive, at two bytes per character.
  const payload = JSON.stringify(knowledge).replace(
    /[\u0080-\uffff]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return [
    "// Generated by scripts/gen-solid-catalog-roster.mts; do not edit.",
    'import type { SolidCatalogKnowledge } from "./types";',
    "",
    "function deepFreeze<T>(value: T): T {",
    '  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;',
    "  for (const key of Object.getOwnPropertyNames(value)) {",
    "    deepFreeze((value as Record<string, unknown>)[key]);",
    "  }",
    "  return Object.freeze(value);",
    "}",
    "",
    // The literal lives only in this function's bytecode, which V8 flushes once the function has
    // not run for a few collections; at top level the module would hold it for its lifetime.
    "function parse(): SolidCatalogKnowledge {",
    `  return JSON.parse(${JSON.stringify(payload)}) as SolidCatalogKnowledge;`,
    "}",
    "",
    "export const knowledge: SolidCatalogKnowledge = deepFreeze(parse());",
    "",
  ].join("\n");
}

function deepestExistingCanonical(absolute: string, workspaceRoot: string): string {
  const leaf = statSafe(absolute);
  if (leaf?.isSymbolicLink) {
    throw new Refusal(`generated output is a symbolic link: ${toPosix(absolute)}`);
  }
  const suffix: string[] = [];
  let probe = absolute;
  let anchor: string | null = null;
  while (probe !== dirname(probe)) {
    if (statSafe(probe) !== null) {
      anchor = realpathChecked(probe, "generated output path");
      break;
    }
    suffix.unshift(basename(probe));
    probe = dirname(probe);
  }
  if (anchor === null) {
    throw new Refusal(`generated output has no existing parent directory: ${toPosix(absolute)}`);
  }
  if (suffix.length > 0 && !statSafe(anchor, true)?.isDirectory) {
    throw new Refusal(
      `generated output parent is not a directory: ${toPosix(anchor)} under ${toPosix(absolute)}`,
    );
  }
  const canonical = suffix.length === 0 ? anchor : join(anchor, ...suffix);
  if (!inside(workspaceRoot, canonical)) {
    throw new Refusal(
      `generated output escapes the workspace through a symlink: ${toPosix(absolute)} -> ${toPosix(canonical)}`,
    );
  }
  return canonical;
}

function assertSafeOutput(outputPath: string): void {
  const protectedRealPaths = new Set<string>();
  const protectedNodes = new Set<string>();
  const protect = (absolute: string): void => {
    const stats = statSafe(absolute);
    if (!stats) return;
    protectedRealPaths.add(realpathChecked(absolute, "protected generator input"));
    protectedNodes.add(`${stats.dev}:${stats.ino}`);
  };
  protect(PRODUCTION_ENTRY_FILE);
  protect(PUBLIC_ENTRY_FILE);
  for (const relativePath of PROTECTED_INPUTS) protect(join(CATALOG_ROOT, relativePath));
  for (const path of catalogSidecarPaths(join(CATALOG_ROOT, "src/solid"))) protect(path);
  protect(join(CATALOG_ROOT, "package.json"));
  protect(join(CATALOG_ROOT, "tsconfig.json"));
  if (!inside(REPO, outputPath)) {
    throw new Refusal(`generated output escapes the workspace: ${toPosix(outputPath)}`);
  }
  const stats = statSafe(outputPath);
  if (!stats) return;
  if (stats.isDirectory)
    throw new Refusal(`generated output is a directory: ${toPosix(outputPath)}`);
  if (!stats.isFile)
    throw new Refusal(`generated output is not a regular file: ${toPosix(outputPath)}`);
  const real = realpathChecked(outputPath, "generated output");
  if (protectedRealPaths.has(real) || protectedNodes.has(`${stats.dev}:${stats.ino}`)) {
    throw new Refusal(`generated output would overwrite an input file: ${toPosix(outputPath)}`);
  }
}

function writeOutput(outputPath: string, rendered: string): void {
  let wrote: boolean;
  try {
    wrote = writeFileIfChanged(outputPath, rendered);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal(
      `generated output write failed: ${String((error as Error).message ?? error)}`,
    );
  }
  console.log(
    `gen-solid-catalog-roster: ${wrote ? "wrote" : "unchanged"} ${toPosix(outputPath)} (${Buffer.byteLength(rendered, "utf8")} bytes)`,
  );
}

function checkOutput(outputPath: string, rendered: string): number {
  const stats = statSafe(outputPath);
  if (stats !== null && !stats.isFile) {
    throw new Refusal(`generated output is not a regular file: ${toPosix(outputPath)}`);
  }
  const actual = stats?.isFile ? readUtf8(outputPath, "existing generated output") : null;
  if (actual !== rendered) {
    console.error(
      `gen-solid-catalog-roster: knowledge is stale: ${toPosix(outputPath)}\ngen-solid-catalog-roster: rerun with --output ${toPosix(outputPath)} to regenerate`,
    );
    return 1;
  }
  console.log(
    `gen-solid-catalog-roster: solid catalog knowledge up to date (${toPosix(outputPath)})`,
  );
  return 0;
}

export function validateCatalogFamilyProbes(
  guidance: SolidCatalogGuidanceSource = solidCatalogGuidance,
  probes: Readonly<Record<string, SolidCatalogFamilyProbe>> = solidCatalogFamilyProbes,
): void {
  for (const entry of guidance.entries) {
    if (entry.kind === "family" && !Object.hasOwn(probes, entry.id)) {
      throw new Refusal(
        `family has no smoke probe: ${entry.id}; add a probe to its component catalog sidecar`,
      );
    }
  }
}

export async function main(
  argv: readonly string[],
  catalogProgram?: ReturnType<typeof loadCatalogProgram>,
): Promise<number> {
  let args: Arguments;
  try {
    args = parseArguments(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`gen-solid-catalog-roster: ${error.message}\n${usage()}`);
      return 2;
    }
    throw error;
  }
  try {
    const requestedOutput = resolve(REPO, args.output ?? DEFAULT_OUTPUT);
    const outputPath = deepestExistingCanonical(requestedOutput, REPO);
    assertSafeOutput(outputPath);
    const sidecars = await loadCatalogSidecars(join(CATALOG_ROOT, "src/solid"));
    const registryPath = join(CATALOG_ROOT, "src/solid-roster/catalog-entries.gen.ts");
    if (
      readUtf8(registryPath, "catalog sidecar registry") !==
      renderCatalogSidecarRegistry(sidecars, dirname(registryPath))
    ) {
      throw new Refusal("catalog sidecar registry is stale; run pnpm catalog:regen");
    }
    const declarations = sidecars.map((row) => row.entry);
    const guidance = composeSolidCatalogGuidance(declarations);
    const classification = {
      ...CATALOG_PUBLIC_SURFACE,
      components: catalogComponentExports(declarations),
    };
    validateCatalogFamilyProbes(guidance, catalogFamilyProbes(declarations));
    const loaded = catalogProgram ?? loadCatalogProgram();
    validatePublicSurfaceClassification({
      checker: loaded.checker,
      productionEntry: loaded.entry,
      publicEntry: loaded.publicEntry,
      classification,
    });
    validateCatalogRemovalCensus();
    const admission = await validateCatalogExampleAdmission(guidance);
    validateExampleTypes(loaded, guidance);
    const knowledge = buildSolidCatalogKnowledge({
      checker: loaded.checker,
      entry: loaded.entry,
      sourceFiles: loaded.program.getSourceFiles(),
      guidance,
      classification,
    });
    let measurements;
    try {
      measurements = measureSolidCatalogKnowledge(knowledge);
    } catch (error) {
      if (error instanceof SolidCatalogKnowledgeError) {
        throw new Refusal(`${error.reason}: ${error.message}`);
      }
      throw error;
    }
    const rendered = renderKnowledge(knowledge);
    console.log(
      `gen-solid-catalog-roster: example project gate ${admission.examples} examples in ${(admission.durationMs / 1_000).toFixed(3)} s`,
    );
    console.log(`gen-solid-catalog-roster: knowledge id ${knowledge.id}`);
    console.log(
      `gen-solid-catalog-roster: sizes full=${measurements.fullPromptBytes} abridged=${measurements.abridgedPromptBytes} omitted=${measurements.omittedPromptBytes} index=${measurements.indexBytes} largest=${measurements.largestDetail.section}:${measurements.largestDetail.bytes}`,
    );
    if (args.mode === "check") return checkOutput(outputPath, rendered);
    writeOutput(outputPath, rendered);
    return 0;
  } catch (error) {
    if (error instanceof Refusal) {
      console.error(`gen-solid-catalog-roster: ${error.message}`);
      return 1;
    }
    const message = String((error as Error)?.message ?? error).split("\n")[0];
    console.error(`gen-solid-catalog-roster: refused: ${message}`);
    return 1;
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}

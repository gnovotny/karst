import { parseSync, transformFromAstSync, transformSync, types as t } from "@babel/core";
import type { NodePath } from "@babel/core";
import type { SlotId } from "@karst/atlas";
import { workCount } from "@karst/crypto/work";

import { ClientCompileError, type DroppedName } from "./contracts";
import { assertNoDroppedNamesReferenced, assertNoFreeForeignNames } from "./module-closure";
import { collectBoundNames } from "./occupancy";

/**
 * The link path's Babel work, one pure function per port op: chunk scans and
 * the merged-module check. `mergeImports` orchestrates them and keeps every
 * cache and all assembly on the calling thread.
 */

export const CLIENT_METHODS = [
  "_$at",
  "_$define",
  "_$ref",
  "_$route",
  "_$notFound",
  "_$sites",
  "_$import",
  "_$namespace",
] as const;

export const WRAP_API_KEYS: ReadonlySet<string> = new Set<string>(["client", ...CLIENT_METHODS]);

export interface NamedImport {
  readonly imported: string;
  readonly local: string;
}

export interface SourceSlice {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface ChunkParts {
  readonly imports: ReadonlyArray<{
    readonly specifier: string;
    readonly named: readonly NamedImport[];
  }>;
  readonly scopeSlices: readonly SourceSlice[];
  readonly body: SourceSlice | undefined;
  readonly events: readonly string[];
}

export interface ChunkOccupancy {
  readonly moduleTop: readonly string[];
  readonly wrapTop: readonly string[];
  readonly moduleAll: ReadonlySet<string>;
  readonly wrapAll: ReadonlySet<string>;
}

/** One chunk scan: the chunk text and the filename its Babel errors name. */
export interface ChunkScanJobV1 {
  readonly code: string;
  readonly filename: string;
}

export function mergeFail(message: string): never {
  throw new ClientCompileError("<merge>", "imports", message);
}

function parseProgram(code: string, filename: string): t.File {
  try {
    const ast = parseSync(code, {
      babelrc: false,
      configFile: false,
      sourceType: "module",
      filename,
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
    });
    if (ast == null) mergeFail("mergeImports: parse produced no AST");
    return ast;
  } catch (e) {
    if (e instanceof ClientCompileError) throw e;
    mergeFail(
      `mergeImports: merged module does not parse: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

function importedName(spec: t.ImportSpecifier): string {
  return t.isIdentifier(spec.imported) ? spec.imported.name : spec.imported.value;
}

function namedOf(decl: t.ImportDeclaration): NamedImport[] {
  const named: NamedImport[] = [];
  for (const spec of decl.specifiers) {
    if (t.isImportSpecifier(spec)) {
      named.push({ imported: importedName(spec), local: spec.local.name });
    } else if (t.isImportDefaultSpecifier(spec)) {
      named.push({ imported: "default", local: spec.local.name });
    } else if (t.isImportNamespaceSpecifier(spec)) {
      named.push({ imported: "*", local: spec.local.name });
    }
  }
  return named;
}

function isDelegateEventsCall(stmt: t.Statement): stmt is t.ExpressionStatement {
  if (!t.isExpressionStatement(stmt) || !t.isCallExpression(stmt.expression)) return false;
  const callee = stmt.expression.callee;
  return t.isIdentifier(callee) && callee.name === "_$delegateEvents";
}

function eventsOf(stmt: t.ExpressionStatement): string[] {
  const arg = stmt.expression;
  if (!t.isCallExpression(arg)) return [];
  const first = arg.arguments[0];
  if (!first || !t.isArrayExpression(first)) return [];
  const out: string[] = [];
  for (const el of first.elements) {
    if (el && t.isStringLiteral(el)) out.push(el.value);
  }
  return out;
}

function slice(code: string, node: t.Node): string {
  const start = node.start;
  const end = node.end;
  if (start == null || end == null) mergeFail("mergeImports: statement is missing a source span");
  return code.slice(start, end);
}

function extractClientBody(
  code: string,
  exported: t.ExportDefaultDeclaration,
): SourceSlice | undefined {
  const fn = exported.declaration;
  if (!t.isArrowFunctionExpression(fn) || !t.isBlockStatement(fn.body)) {
    mergeFail("mergeImports: default export is not a ClientModuleInitializer");
  }
  const stmts = fn.body.body;
  // Skip the `const { _$at, … } = client` destructure; the wrap re-emits one.
  const rest = stmts.slice(1);
  if (rest.length === 0) return undefined;
  const first = rest[0]!;
  const last = rest[rest.length - 1]!;
  if (first.start == null || last.end == null)
    mergeFail("mergeImports: ClientModuleInitializer body is missing a span");
  return { start: first.start, end: last.end, text: code.slice(first.start, last.end) };
}

function splitChunk(code: string, filename: string): ChunkParts {
  return splitParsedChunk(code, parseProgram(code, filename));
}

function splitParsedChunk(code: string, ast: t.File): ChunkParts {
  const imports: ChunkParts["imports"][number][] = [];
  const scopeSlices: SourceSlice[] = [];
  const events: string[] = [];
  let body: SourceSlice | undefined;
  for (const stmt of ast.program.body) {
    if (t.isImportDeclaration(stmt)) {
      imports.push({ specifier: stmt.source.value, named: namedOf(stmt) });
      continue;
    }
    if (isDelegateEventsCall(stmt)) {
      events.push(...eventsOf(stmt));
      continue;
    }
    if (t.isExportDefaultDeclaration(stmt)) {
      body = extractClientBody(code, stmt);
      continue;
    }
    if (stmt.start == null || stmt.end == null)
      mergeFail("mergeImports: statement is missing a source span");
    scopeSlices.push({ start: stmt.start, end: stmt.end, text: slice(code, stmt) });
  }
  return {
    imports,
    scopeSlices,
    body,
    events,
  };
}

/** Cached parts are shared across merges, so they are frozen. */
function frozenParts(parts: ChunkParts): ChunkParts {
  return Object.freeze({
    imports: Object.freeze(
      parts.imports.map((item) =>
        Object.freeze({
          specifier: item.specifier,
          named: Object.freeze(item.named.map((named) => Object.freeze({ ...named }))),
        }),
      ),
    ),
    scopeSlices: Object.freeze(parts.scopeSlices.map((slice) => Object.freeze({ ...slice }))),
    body: parts.body === undefined ? undefined : Object.freeze({ ...parts.body }),
    events: Object.freeze([...parts.events]),
  });
}

/** Import rows, module-scope slices, the wrap body and delegated events of one chunk. */
export function chunkPartsJob(job: ChunkScanJobV1): ChunkParts {
  return frozenParts(splitChunk(job.code, job.filename));
}

function collectPatternNames(id: t.LVal, into: string[]): void {
  if (t.isIdentifier(id)) {
    into.push(id.name);
    return;
  }
  if (t.isObjectPattern(id)) {
    for (const prop of id.properties) {
      if (t.isObjectProperty(prop) && t.isLVal(prop.value)) {
        collectPatternNames(prop.value, into);
      } else if (t.isRestElement(prop) && t.isLVal(prop.argument)) {
        collectPatternNames(prop.argument, into);
      }
    }
    return;
  }
  if (t.isArrayPattern(id)) {
    for (const el of id.elements) {
      if (el && t.isLVal(el)) collectPatternNames(el, into);
    }
  }
}

function collectStmtBinders(stmts: readonly t.Statement[], into: string[]): void {
  for (const stmt of stmts) {
    if (t.isVariableDeclaration(stmt)) {
      for (const decl of stmt.declarations) {
        if (t.isLVal(decl.id)) collectPatternNames(decl.id, into);
      }
    } else if (t.isFunctionDeclaration(stmt) && stmt.id) {
      into.push(stmt.id.name);
    } else if (t.isClassDeclaration(stmt) && stmt.id) {
      into.push(stmt.id.name);
    }
  }
}

/**
 * Binders owned by `path`, including the path itself when it is Scopable.
 * `NodePath.traverse` skips the root, so a module-scope `for…of` / `for…in`
 * / `for` (the statement *is* the scope that owns the head binder) is
 * invisible to a descendant-only walk. Wrap used `collectBoundNames` on the
 * arrow; module statements used `stmt.traverse({ Scopable })`. Same helper
 * on both sides.
 */
function occupancyNamesOf(path: NodePath): Set<string> {
  const scope = path.isScopable() ? path.scope : { bindings: {} as Record<string, unknown> };
  return collectBoundNames(scope, (visitor) => {
    path.traverse(visitor as Parameters<typeof path.traverse>[0]);
  });
}

interface OccupancyWalk {
  readonly visitor: { Program(path: NodePath<t.Program>): void };
  result(): ChunkOccupancy;
}

function occupancyWalk(): OccupancyWalk {
  const moduleTop: string[] = [];
  const wrapTop: string[] = [];
  const moduleAll = new Set<string>();
  const wrapAll = new Set<string>();
  return {
    visitor: {
      Program(path: NodePath<t.Program>) {
        for (const stmt of path.get("body")) {
          if (stmt.isImportDeclaration()) continue;
          if (stmt.isExportDefaultDeclaration()) {
            const decl = stmt.get("declaration");
            if (!Array.isArray(decl) && decl.isArrowFunctionExpression()) {
              const body = decl.get("body");
              if (body.isBlockStatement()) {
                collectStmtBinders(body.node.body.slice(1), wrapTop);
                for (const n of occupancyNamesOf(decl)) {
                  if (!WRAP_API_KEYS.has(n)) wrapAll.add(n);
                }
              }
            }
            continue;
          }
          collectStmtBinders([stmt.node], moduleTop);
          for (const n of occupancyNamesOf(stmt)) moduleAll.add(n);
        }
        for (const n of moduleTop) moduleAll.add(n);
      },
    },
    result: () =>
      Object.freeze({
        moduleTop: Object.freeze(moduleTop),
        wrapTop: Object.freeze(wrapTop),
        moduleAll,
        wrapAll,
      }),
  };
}

/** Module-scope and wrap-body names one chunk binds, top level and nested. */
export function chunkOccupancyJob(job: ChunkScanJobV1): ChunkOccupancy {
  const walk = occupancyWalk();
  try {
    transformSync(job.code, {
      babelrc: false,
      configFile: false,
      ast: true,
      code: false,
      filename: job.filename,
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
      plugins: [(): { visitor: object } => ({ visitor: walk.visitor })],
    });
  } catch (e) {
    if (e instanceof ClientCompileError) throw e;
    mergeFail(`mergeImports: occupancy walk failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  return walk.result();
}

/** Every identifier spelling in one chunk. */
export function chunkIdentifiersJob(job: ChunkScanJobV1): ReadonlySet<string> {
  const names = new Set<string>();
  try {
    transformSync(job.code, {
      babelrc: false,
      configFile: false,
      ast: true,
      code: false,
      filename: job.filename,
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
      plugins: [
        () => ({
          visitor: {
            Identifier(path: NodePath<t.Identifier>) {
              names.add(path.node.name);
            },
          },
        }),
      ],
    });
  } catch (error) {
    mergeFail(
      `mergeImports: identifier walk failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return names;
}

/**
 * The three scans of one chunk from one parse and one traversal. A scan this
 * job cannot produce is null; the caller runs that scan's own job, which
 * reports the failure exactly as before.
 */
export interface ChunkScanV1 {
  readonly occupancy: ChunkOccupancy | null;
  readonly parts: ChunkParts | null;
  readonly identifiers: ReadonlySet<string> | null;
}

export function chunkScanJob(job: ChunkScanJobV1): ChunkScanV1 {
  let ast: t.File | null;
  try {
    ast = parseSync(job.code, {
      babelrc: false,
      configFile: false,
      sourceType: "module",
      filename: job.filename,
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
    });
  } catch {
    ast = null;
  }
  if (ast == null) return Object.freeze({ occupancy: null, parts: null, identifiers: null });
  let parts: ChunkParts | null;
  try {
    parts = frozenParts(splitParsedChunk(job.code, ast));
  } catch {
    parts = null;
  }
  const walk = occupancyWalk();
  const identifiers = new Set<string>();
  let walked = true;
  try {
    // Both visitors only read the tree, so the parsed program is traversed in place.
    transformFromAstSync(ast, job.code, {
      babelrc: false,
      configFile: false,
      ast: false,
      code: false,
      cloneInputAst: false,
      filename: job.filename,
      plugins: [
        (): { visitor: object } => ({ visitor: walk.visitor }),
        (): { visitor: object } => ({
          visitor: {
            Identifier(path: NodePath<t.Identifier>) {
              identifiers.add(path.node.name);
            },
          },
        }),
      ],
    });
  } catch {
    walked = false;
  }
  return Object.freeze({
    occupancy: walked ? walk.result() : null,
    parts,
    identifiers: walked ? identifiers : null,
  });
}

function assertNoDuplicateModuleVars(ast: t.File, limit: number): void {
  const seen = new Set<string>();
  for (const stmt of ast.program.body) {
    if (!t.isVariableDeclaration(stmt) || stmt.kind !== "var" || stmt.start! >= limit) continue;
    for (const decl of stmt.declarations) {
      if (!t.isIdentifier(decl.id)) continue;
      if (seen.has(decl.id.name)) {
        mergeFail(`mergeImports: duplicate var ${JSON.stringify(decl.id.name)} would last-win`);
      }
      seen.add(decl.id.name);
    }
  }
}

/** Import locals no reference before `limit` reads. */
function unreferencedImportLocals(ast: t.File, limit: number): ReadonlySet<string> {
  const unused = new Set<string>();
  transformFromAstSync(ast, undefined, {
    babelrc: false,
    configFile: false,
    ast: false,
    code: false,
    // The census only reads this job-owned AST. Later checks can reuse it.
    cloneInputAst: false,
    plugins: [
      () => ({
        visitor: {
          Program(path: NodePath<t.Program>) {
            for (const statement of path.node.body) {
              if (!t.isImportDeclaration(statement)) continue;
              for (const specifier of statement.specifiers) {
                const binding = path.scope.getBinding(specifier.local.name);
                if (
                  binding?.referenced !== true ||
                  !binding.referencePaths.some((reference) => (reference.node.start ?? 0) < limit)
                ) {
                  unused.add(specifier.local.name);
                }
              }
            }
            // Scope initialization already counted references in descendants.
            path.skip();
          },
        },
      }),
    ],
  });
  return unused;
}

/** The merged module alone; its failure names the merge. */
function parseMerged(code: string): t.File {
  workCount("client-compiler.merged-module-check.parse");
  return parseProgram(code, "merged.js");
}

/** The linked text; its failure names the slot. */
function assertLinkedParses(code: string, slot: SlotId): t.File {
  workCount("client-compiler.merged-module-check.parse");
  try {
    const ast = parseSync(code, {
      babelrc: false,
      configFile: false,
      sourceType: "module",
      filename: "merged.js",
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
    });
    if (ast == null) {
      throw new ClientCompileError(slot, "imports", "merged module produced no AST");
    }
    return ast;
  } catch (e) {
    if (e instanceof ClientCompileError) throw e;
    throw new ClientCompileError(slot, "imports", e instanceof Error ? e.message : String(e), e);
  }
}

/** The assembled merged module and what its link must hold. */
export interface MergedModuleCheckJobV1 {
  /** The assembled module, ending in a newline. */
  readonly code: string;
  /**
   * Source the link appends verbatim after `code`; the linked text is parsed
   * and checked for dropped names. `null` stops after the merge checks.
   */
  readonly trailer: string | null;
  /** Report the import locals `code` never references before checking further. */
  readonly census: boolean;
  /** The slot a linked-module failure names. */
  readonly slot: SlotId;
  readonly droppedNames: readonly DroppedName[];
  /**
   * Names other chunks of the image bind that this module spells, when it shares no lexical scope
   * with them (a delta module or an SSR owner factory). Each must be bound here
   * (`assertNoFreeForeignNames`).
   */
  readonly foreignNames: readonly string[];
}

export type MergedModuleCheckV1 =
  | Readonly<{ kind: "checked" }>
  | Readonly<{ kind: "unreferenced"; locals: readonly string[] }>;

/** A projected UI island module's bytes, decoded as UTF-8. */
export interface ProjectedModuleCheckJobV1 {
  readonly code: string;
}

/**
 * `checked`, or the refusal: `unparsed` when the parser returns no program, `unused-import` when an
 * import declaration binds nothing or binds a name the module never reads (a projection that kept
 * an unselected declaration's import, server-only ones included).
 */
export type ProjectedModuleCheckV1 =
  | { readonly kind: "checked" }
  | { readonly kind: "unparsed" }
  | { readonly kind: "unused-import" };

/** The projected island module's import check, off the calling thread. */
export function checkProjectedModuleJob(job: ProjectedModuleCheckJobV1): ProjectedModuleCheckV1 {
  const ast = parseSync(job.code, {
    babelrc: false,
    configFile: false,
    parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
  });
  if (ast === null) return { kind: "unparsed" };
  let unused = false;
  transformFromAstSync(ast, undefined, {
    babelrc: false,
    configFile: false,
    ast: false,
    code: false,
    cloneInputAst: false,
    plugins: [
      () => ({
        visitor: {
          Program(path: NodePath<t.Program>) {
            for (const statement of path.node.body) {
              if (!t.isImportDeclaration(statement)) continue;
              if (
                statement.specifiers.length === 0 ||
                statement.specifiers.some(
                  (specifier) => path.scope.getBinding(specifier.local.name)?.referenced !== true,
                )
              ) {
                unused = true;
              }
            }
            // Scope initialization already counted references in descendants.
            path.skip();
          },
        },
      }),
    ],
  });
  return unused ? { kind: "unused-import" } : { kind: "checked" };
}

/**
 * One parse serves every merge and link check, in the order the merge meets them: parse,
 * unreferenced-import census (a non-empty census returns before the rest), duplicate module `var`,
 * free foreign names, then the linked text's dropped-name check. With a trailer the one parse is
 * of the linked text, and the first three checks read only the module's part of it, so each
 * verdict is the one separate parses of the module and the linked text give. When the linked text
 * does not parse, or the trailer does not stand apart from the module, the module is parsed alone
 * and its failures come first.
 */
export function checkMergedModuleJob(job: MergedModuleCheckJobV1): MergedModuleCheckV1 {
  if (job.trailer === null || job.trailer.length === 0) {
    const ast = parseMerged(job.code);
    const unreferenced = checkModulePart(job, ast, job.code, Infinity);
    if (unreferenced !== undefined || job.trailer === null) return unreferenced ?? CHECKED;
    assertNoDroppedNamesReferenced(job.code, job.droppedNames, job.slot, ast);
    return CHECKED;
  }
  const linked = `${job.code}${job.trailer}`;
  let linkedAst: t.File | undefined;
  let linkedFailure: unknown;
  try {
    linkedAst = assertLinkedParses(linked, job.slot);
  } catch (error) {
    linkedFailure = error;
  }
  const unreferenced =
    linkedAst !== undefined && trailerStandsApart(linkedAst, job.code)
      ? checkModulePart(job, linkedAst, linked, job.code.length)
      : checkModulePart(job, parseMerged(job.code), job.code, Infinity);
  if (unreferenced !== undefined) return unreferenced;
  if (linkedAst === undefined) throw linkedFailure;
  assertNoDroppedNamesReferenced(linked, job.droppedNames, job.slot, linkedAst);
  return CHECKED;
}

const CHECKED: MergedModuleCheckV1 = Object.freeze({ kind: "checked" });

/** The census, duplicate `var` and free foreign-name checks over the source before `limit`. */
function checkModulePart(
  job: MergedModuleCheckJobV1,
  ast: t.File,
  text: string,
  limit: number,
): MergedModuleCheckV1 | undefined {
  if (job.census) {
    const unused = unreferencedImportLocals(ast, limit);
    if (unused.size > 0) return { kind: "unreferenced", locals: [...unused] };
  }
  assertNoDuplicateModuleVars(ast, limit);
  assertNoFreeForeignNames(text, job.foreignNames, job.slot, ast, limit);
  return undefined;
}

/**
 * Whether the linked AST holds the module's own AST before `code.length`: no statement or comment
 * crosses that offset, every trailer statement is a declaration, an expression or empty (a block,
 * loop, label or `try` can hoist a nested `var` that `getBindingIdentifiers` does not see), and the
 * module never spells a name the trailer binds, so the module's names resolve as they do alone.
 */
function trailerStandsApart(ast: t.File, code: string): boolean {
  const limit = code.length;
  const apart = (node: { readonly start?: number | null; readonly end?: number | null }) =>
    node.end! <= limit || node.start! >= limit;
  if (!ast.program.body.every(apart) || !(ast.comments ?? []).every(apart)) return false;
  return ast.program.body.every(
    (statement) =>
      statement.start! < limit ||
      ((t.isDeclaration(statement) ||
        t.isExpressionStatement(statement) ||
        t.isEmptyStatement(statement)) &&
        Object.keys(t.getBindingIdentifiers(statement)).every((name) => !code.includes(name))),
  );
}

import { parseSync, transformFromAstSync, transformSync, types as t } from "@babel/core";
import type { NodePath } from "@babel/core";
import { isProjectSpecifier } from "@karst/nf-core";
import type { SlotId } from "@karst/atlas";

import { ClientCompileError, type DroppedName, type ClientSourceMapWarningV1 } from "./contracts";
import { applySourceMapEditsV1 } from "./source-map";

interface SourceEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function fail(
  slot: SlotId,
  phase: "transform" | "closure",
  message: string,
  cause?: unknown,
): never {
  throw new ClientCompileError(slot, phase, message, cause);
}

function isProjectImportLocal(path: NodePath<t.Identifier> | NodePath<t.JSXIdentifier>): boolean {
  const binding = path.scope.getBinding(path.node.name);
  if (binding === undefined || binding.kind !== "module") return false;
  const parent = binding.path.parentPath;
  if (parent == null || !parent.isImportDeclaration()) return false;
  return isProjectSpecifier(parent.node.source.value);
}

function isImportName(path: NodePath<t.Identifier>): boolean {
  const parent = path.parent;
  return (
    t.isImportSpecifier(parent) ||
    t.isImportDefaultSpecifier(parent) ||
    t.isImportNamespaceSpecifier(parent)
  );
}

/** Property keys, member properties, and export-as names are not references. */
function isNonReferenceName(path: NodePath<t.Identifier>): boolean {
  const parent = path.parent;
  const node = path.node;
  if (t.isExportSpecifier(parent) && parent.exported === node && parent.local !== node) {
    return true;
  }
  if (
    (t.isObjectProperty(parent) ||
      t.isObjectMethod(parent) ||
      t.isClassMethod(parent) ||
      t.isClassProperty(parent)) &&
    "key" in parent &&
    parent.key === node &&
    !parent.computed &&
    !(t.isObjectProperty(parent) && parent.shorthand)
  ) {
    return true;
  }
  if (
    (t.isMemberExpression(parent) || t.isOptionalMemberExpression(parent)) &&
    parent.property === node &&
    !parent.computed
  ) {
    return true;
  }
  return false;
}

function isJsxNonReferenceName(path: NodePath<t.JSXIdentifier>): boolean {
  const parent = path.parent;
  const node = path.node;
  if (t.isJSXAttribute(parent) && parent.name === node) return true;
  if (t.isJSXMemberExpression(parent) && parent.property === node) return true;
  return false;
}

function isShorthandPropertyName(path: NodePath<t.Identifier>): boolean {
  const parent = path.parent;
  return t.isObjectProperty(parent) && parent.shorthand && parent.key === path.node;
}

/**
 * Locals the wrap created: the object-pattern destructure of the
 * default-export arrow's parameter, plus `const local = wrapName` aliases.
 * Shape, not a reserved spelling list — the compiler's writes bind here.
 */
export function compilerOwnedLocals(program: t.Program): ReadonlySet<string> {
  const names = new Set<string>();
  const exported = program.body.find((s): s is t.ExportDefaultDeclaration =>
    t.isExportDefaultDeclaration(s),
  );
  if (exported === undefined) return names;
  const fn = exported.declaration;
  if (
    !t.isArrowFunctionExpression(fn) ||
    fn.params.length !== 1 ||
    !t.isIdentifier(fn.params[0]) ||
    !t.isBlockStatement(fn.body)
  ) {
    return names;
  }
  const param = fn.params[0].name;
  const first = fn.body.body[0];
  if (!t.isVariableDeclaration(first)) return names;
  const decl = first.declarations[0];
  if (
    decl === undefined ||
    !t.isObjectPattern(decl.id) ||
    !t.isIdentifier(decl.init) ||
    decl.init.name !== param
  ) {
    return names;
  }
  for (const prop of decl.id.properties) {
    if (!t.isObjectProperty(prop) || prop.computed || !t.isIdentifier(prop.value)) continue;
    names.add(prop.value.name);
  }
  for (const stmt of fn.body.body.slice(1)) {
    if (!t.isVariableDeclaration(stmt)) continue;
    for (const next of stmt.declarations) {
      if (t.isIdentifier(next.id) && t.isIdentifier(next.init) && names.has(next.init.name)) {
        names.add(next.id.name);
      }
    }
  }
  return names;
}

type BabelBinding = NonNullable<ReturnType<NodePath["scope"]["getBinding"]>>;

/**
 * Babel resolves an identifier in a function declaration through the
 * declaration's function scope. When that function has a same-named parameter,
 * `scope.getBinding` therefore returns the parameter binding even for the
 * declaration's own identifier. Walk outward only for binding identifiers so
 * the declaration can still be matched to its actual owning scope.
 */
function bindingOf(
  path: NodePath<t.Identifier> | NodePath<t.JSXIdentifier>,
): BabelBinding | undefined {
  let binding = path.scope.getBinding(path.node.name);
  if (!t.isIdentifier(path.node) || binding?.identifier === path.node) return binding;
  let scope = path.scope;
  while (scope.parent != null) {
    scope = scope.parent;
    const candidate = scope.getBinding(path.node.name);
    if (candidate?.identifier === path.node) return candidate;
  }
  return binding;
}

function wrapArrowOf(
  programPath: NodePath<t.Program>,
): NodePath<t.ArrowFunctionExpression> | undefined {
  for (const stmt of programPath.get("body")) {
    if (!stmt.isExportDefaultDeclaration()) continue;
    const decl = stmt.get("declaration");
    if (!Array.isArray(decl) && decl.isArrowFunctionExpression()) return decl;
  }
  return undefined;
}

/**
 * Bindings the wrap created (destructure values and `const local = wrapName`
 * aliases). Identity is the Binding object, not the spelling.
 */
function compilerOwnedBindings(programPath: NodePath<t.Program>): ReadonlySet<BabelBinding> {
  const names = compilerOwnedLocals(programPath.node);
  const owned = new Set<BabelBinding>();
  const arrow = wrapArrowOf(programPath);
  if (arrow === undefined) return owned;
  for (const name of names) {
    const binding = arrow.scope.getBinding(name);
    if (binding !== undefined) owned.add(binding);
  }
  return owned;
}

function isCompilerOwnedBinding(
  path: NodePath<t.Identifier> | NodePath<t.JSXIdentifier>,
  owned: ReadonlySet<BabelBinding>,
): boolean {
  const binding = bindingOf(path);
  return binding !== undefined && owned.has(binding);
}

/**
 * A file remap names a module binding (or an unbound reference to one in a
 * declaration split). A nested binding with the same spelling is a different
 * authored identity and must remain untouched. This matters for named
 * function expressions, whose name is deliberately visible only inside the
 * function body:
 *
 *     const value = 1;
 *     const fn = function value() { return value; };
 *
 * When the module `value` is allocated as `value$…`, the function must still
 * return its own `value`, not the outer binding's allocated spelling.
 */
function isModuleOrWrapperReference(
  path: NodePath<t.Identifier> | NodePath<t.JSXIdentifier>,
  wrapper: NodePath<t.ArrowFunctionExpression> | undefined,
): boolean {
  const binding = bindingOf(path);
  if (binding === undefined || binding.scope.path.isProgram()) return true;
  return wrapper !== undefined && binding.scope.path.node === wrapper.node;
}

/**
 * Rename identifier references and bindings the client decided to emit under a
 * different spelling. Never property keys, never the key half of a shorthand
 * or destructure — those expand to `key: renamed`. In-place span splices, so
 * later passes keep their source maps.
 *
 * A remaining `kind === "module"` binding is a library/catalog import
 * (project imports were stripped before this pass). That local is the
 * binding the compiler or the author imported, not an authored name the
 * file remapper may retarget. A wrap destructure of the default-export
 * parameter (or an alias of it) is a compiler write — same rule, by
 * binding, not by reserved spelling.
 */
export function applyNameRemap(
  code: string,
  remap: ReadonlyMap<string, string>,
  slot: SlotId,
): string {
  return applyNameRemapWithMap(code, null, remap, slot).code;
}

/** Preserve generated positions while renaming during the existing binding walk. */
export function applyNameRemapWithMap(
  code: string,
  map: unknown,
  remap: ReadonlyMap<string, string>,
  slot: SlotId,
  warn?: (warning: ClientSourceMapWarningV1) => void,
): { readonly code: string; readonly map: unknown } {
  if (remap.size === 0) return { code, map };
  const edits: SourceEdit[] = [];
  const seen = new Set<string>();
  try {
    transformSync(code, {
      babelrc: false,
      configFile: false,
      ast: true,
      code: false,
      filename: "remap.js",
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
      plugins: [
        () => ({
          visitor: {
            Program(programPath: NodePath<t.Program>) {
              const owned = compilerOwnedBindings(programPath);
              const wrapper = wrapArrowOf(programPath);
              programPath.traverse({
                Identifier(path: NodePath<t.Identifier>) {
                  const next = remap.get(path.node.name);
                  if (next === undefined || next === path.node.name) return;
                  if (isImportName(path) || isNonReferenceName(path)) return;
                  if (!isModuleOrWrapperReference(path, wrapper)) return;
                  if (bindingOf(path)?.kind === "module" && !isProjectImportLocal(path)) {
                    return;
                  }
                  if (isCompilerOwnedBinding(path, owned)) return;
                  if (path.node.start == null || path.node.end == null) {
                    fail(slot, "transform", `name remap is missing a span for ${path.node.name}`);
                  }
                  const key = `${path.node.start}:${path.node.end}`;
                  if (seen.has(key)) return;
                  seen.add(key);
                  const text = isShorthandPropertyName(path) ? `${path.node.name}: ${next}` : next;
                  edits.push({ start: path.node.start, end: path.node.end, text });
                },
                JSXIdentifier(path: NodePath<t.JSXIdentifier>) {
                  const next = remap.get(path.node.name);
                  if (next === undefined || next === path.node.name) return;
                  if (isJsxNonReferenceName(path)) return;
                  if (!isModuleOrWrapperReference(path, wrapper)) return;
                  if (bindingOf(path)?.kind === "module" && !isProjectImportLocal(path)) {
                    return;
                  }
                  if (isCompilerOwnedBinding(path, owned)) return;
                  if (path.node.start == null || path.node.end == null) {
                    fail(slot, "transform", `name remap is missing a span for ${path.node.name}`);
                  }
                  const key = `${path.node.start}:${path.node.end}`;
                  if (seen.has(key)) return;
                  seen.add(key);
                  edits.push({ start: path.node.start, end: path.node.end, text: next });
                },
              });
              // The explicit walk above has visited every remap candidate.
              programPath.skip();
            },
          },
        }),
      ],
    });
  } catch (e) {
    if (e instanceof ClientCompileError) throw e;
    fail(slot, "transform", e instanceof Error ? e.message : String(e), e);
  }
  return applySourceMapEditsV1(code, map, edits, warn);
}

/**
 * A top-level class declaration's own name read inside its heritage or body. Natively that read
 * reaches the class's inner binding, which static initializers can read before the outer one.
 */
function isClassSelfReference(path: NodePath<t.Identifier> | NodePath<t.JSXIdentifier>): boolean {
  const binding = bindingOf(path);
  if (binding === undefined || !binding.path.isClassDeclaration()) return false;
  if (binding.identifier === path.node) return false;
  const declaration = binding.path.node;
  return path.findParent((parent) => parent.node === declaration) !== null;
}

/**
 * Same remap as {@link applyNameRemap}, mutating the AST in place. Used
 * before the wrap is inserted, so author names still resolve to their own
 * bindings (or are free) instead of the wrap destructure.
 *
 * A renamed class declaration would report its emitted spelling as its `name`. Its own reads in
 * its heritage and body keep the authored spelling instead, and the result maps each renamed
 * declaration to that spelling: the caller binds it as `let X$h = class X {…}`, so the class is
 * named `X` and those reads reach its inner binding, as they do natively.
 */
export function remapIdentifierNodes(
  programPath: NodePath<t.Program>,
  remap: ReadonlyMap<string, string>,
): ReadonlyMap<t.ClassDeclaration, string> {
  const classes = new Map<t.ClassDeclaration, string>();
  if (remap.size === 0) return classes;
  const owned = compilerOwnedBindings(programPath);
  const wrapper = wrapArrowOf(programPath);
  const seen = new Set<t.Identifier | t.JSXIdentifier>();
  programPath.traverse({
    Identifier(path: NodePath<t.Identifier>) {
      const next = remap.get(path.node.name);
      if (next === undefined || next === path.node.name) return;
      if (seen.has(path.node)) return;
      if (isImportName(path) || isNonReferenceName(path)) return;
      if (!isModuleOrWrapperReference(path, wrapper)) return;
      if (bindingOf(path)?.kind === "module" && !isProjectImportLocal(path)) {
        return;
      }
      if (isCompilerOwnedBinding(path, owned)) return;
      if (isClassSelfReference(path)) return;
      if (t.isClassDeclaration(path.parent) && path.parent.id === path.node) {
        classes.set(path.parent, path.node.name);
      }
      seen.add(path.node);
      if (isShorthandPropertyName(path)) {
        const key = t.cloneNode(path.node);
        const value = t.cloneNode(path.node);
        value.name = next;
        path.parentPath.replaceWith(t.objectProperty(key, value));
      } else {
        path.node.name = next;
      }
    },
    JSXIdentifier(path: NodePath<t.JSXIdentifier>) {
      const next = remap.get(path.node.name);
      if (next === undefined || next === path.node.name) return;
      if (seen.has(path.node)) return;
      if (isJsxNonReferenceName(path)) return;
      if (!isModuleOrWrapperReference(path, wrapper)) return;
      if (bindingOf(path)?.kind === "module" && !isProjectImportLocal(path)) {
        return;
      }
      if (isCompilerOwnedBinding(path, owned)) return;
      if (isClassSelfReference(path)) return;
      seen.add(path.node);
      path.node.name = next;
    },
  });
  return classes;
}

/** `Name(…)`: the identifier is what a call invokes. */
function isCallCallee(path: NodePath<t.Identifier>): boolean {
  const parent = path.parent;
  return (
    (t.isCallExpression(parent) || t.isOptionalCallExpression(parent)) &&
    parent.callee === path.node
  );
}

/** `new Name()` or a template tag: invoked, but not as a plain call. */
function isConstructedOrTag(path: NodePath<t.Identifier>): boolean {
  const parent = path.parent;
  return (
    (t.isNewExpression(parent) && parent.callee === path.node) ||
    (t.isTaggedTemplateExpression(parent) && parent.tag === path.node)
  );
}

/**
 * Whether `name`, read from `scope`, is a project declaration other than a nested binder: a free
 * name (another declaration of the file), a project import local, or, with `own`, the declaration
 * this program itself holds at its top level.
 */
export function namesProjectDeclaration(
  scope: NodePath["scope"],
  name: string,
  own: boolean,
): boolean {
  const binding = scope.getBinding(name);
  if (binding === undefined) return true;
  if (binding.kind === "module") {
    const parent = binding.path.parentPath;
    return (
      parent != null && parent.isImportDeclaration() && isProjectSpecifier(parent.node.source.value)
    );
  }
  return own && binding.scope.path.isProgram();
}

/**
 * Rename each read of a `candidates` name that names a project declaration
 * ({@link namesProjectDeclaration}; `own` says which names this program declares itself). A
 * value read (`{ icon: Name }`, `x === Name`) takes `valueOf(name)`. A direct call (`Name(…)`)
 * of a declaration this program does not hold takes `callOf(name)`; a call of its own
 * declaration keeps its binding. A same-spelled nested binder is left alone, as is a template
 * tag, and `new Name()` unless `constructs` (then it is renamed as a call).
 */
export function renameProjectReads(
  programPath: NodePath<t.Program>,
  candidates: { has(name: string): boolean },
  own: (name: string) => boolean,
  valueOf: (name: string) => string,
  callOf: (name: string) => string,
  constructs = false,
): void {
  programPath.traverse({
    Identifier(path: NodePath<t.Identifier>) {
      const name = path.node.name;
      if (!candidates.has(name)) return;
      if (isImportName(path) || isNonReferenceName(path)) return;
      if (isConstructedOrTag(path) && !(constructs && t.isNewExpression(path.parent))) return;
      // A binding identifier (the declaration's own name, a parameter) is not a read.
      if (!path.isReferencedIdentifier() && !isShorthandPropertyName(path)) return;
      if (isCallCallee(path) || isConstructedOrTag(path)) {
        if (!own(name) && namesProjectDeclaration(path.scope, name, false))
          path.node.name = callOf(name);
        return;
      }
      if (!namesProjectDeclaration(path.scope, name, own(name))) return;
      const local = valueOf(name);
      if (isShorthandPropertyName(path)) {
        // `{ Name }` keeps its key and reads the new local.
        const value = t.cloneNode(path.node);
        value.name = local;
        path.parentPath.replaceWith(t.objectProperty(t.cloneNode(path.node), value));
      } else {
        path.node.name = local;
      }
    },
    JSXIdentifier(path: NodePath<t.JSXIdentifier>) {
      const name = path.node.name;
      if (!candidates.has(name)) return;
      if (isJsxNonReferenceName(path) || !path.isReferencedIdentifier()) return;
      if (!namesProjectDeclaration(path.scope, name, own(name))) return;
      path.node.name = valueOf(name);
    },
  });
}

const IDENTIFIER = String.raw`[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*`;
/** `_$define("<slot>", name)`, or `_$define("<slot>", <table>.d(name))` with runtime tracking on. */
const DEFINE_CALL = new RegExp(
  String.raw`_\$define\((["'])((?:\\.|(?!\1)[^\\])*)\1, (?:(${IDENTIFIER})|${IDENTIFIER}\.d\((${IDENTIFIER})\))\)`,
  "gu",
);
const IDENTIFIER_TOKEN = new RegExp(IDENTIFIER, "gu");
/** The value of a printed JavaScript string literal body (Babel escapes non-ASCII as `\xHH`/`\uHHHH`). */
function stringLiteralValue(body: string): string {
  return body.replace(
    /\\(?:x([0-9A-Fa-f]{2})|u\{([0-9A-Fa-f]+)\}|u([0-9A-Fa-f]{4})|([\s\S]))/gu,
    (
      _match,
      hex: string | undefined,
      point: string | undefined,
      unit: string | undefined,
      char: string | undefined,
    ) =>
      hex !== undefined
        ? String.fromCharCode(parseInt(hex, 16))
        : point !== undefined
          ? String.fromCodePoint(parseInt(point, 16))
          : unit !== undefined
            ? String.fromCharCode(parseInt(unit, 16))
            : ((
                { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", "0": "\0" } as Record<
                  string,
                  string
                >
              )[char!] ?? char!),
  );
}

type DefiningChunk = Readonly<{ slot: SlotId; code: string; registersSlot?: boolean }>;
const CHUNK_NAMES = new WeakMap<
  DefiningChunk,
  Readonly<{ defined: readonly string[]; spelled: ReadonlySet<string> }>
>();
/**
 * The names a chunk binds as its slot's body (`_$define("<slot>", name)`), and every identifier
 * token it spells that holds `$`, as every compiler-allocated name does. Tokens include strings
 * and members; the scope check decides.
 */
function chunkNames(
  chunk: DefiningChunk,
): Readonly<{ defined: readonly string[]; spelled: ReadonlySet<string> }> {
  let names = CHUNK_NAMES.get(chunk);
  if (names === undefined) {
    names = {
      defined:
        chunk.registersSlot === false
          ? []
          : [...chunk.code.matchAll(DEFINE_CALL)]
              .filter((match) => stringLiteralValue(match[2]!) === chunk.slot)
              .map((match) => match[3] ?? match[4]!),
      spelled: new Set(
        [...chunk.code.matchAll(IDENTIFIER_TOKEN)]
          .map((match) => match[0])
          .filter((token) => token.includes("$")),
      ),
    };
    CHUNK_NAMES.set(chunk, names);
  }
  return names;
}

const LINK_DEFINITIONS = new WeakMap<
  readonly DefiningChunk[],
  ReadonlyMap<string, DefiningChunk>
>();
/**
 * The slot-body names other chunks of `link` bind that `chunks` spell: the names a module of
 * `chunks` alone could read only by sharing those chunks' scope. Usually none.
 */
export function foreignDefinedNamesV1(
  chunks: readonly DefiningChunk[],
  link: readonly DefiningChunk[],
): readonly string[] {
  let definitions = LINK_DEFINITIONS.get(link);
  if (definitions === undefined) {
    const map = new Map<string, DefiningChunk>();
    for (const other of link) for (const name of chunkNames(other).defined) map.set(name, other);
    LINK_DEFINITIONS.set(link, (definitions = map));
  }
  const names = new Set<string>();
  for (const chunk of chunks) {
    for (const token of chunkNames(chunk).spelled) {
      const owner = definitions.get(token);
      if (owner !== undefined && !chunks.includes(owner)) names.add(token);
    }
  }
  return [...names].sort();
}

/**
 * A module that shares no lexical scope with the rest of the image (a delta module or an SSR
 * owner factory) reaches every other declaration through the client context. A name another
 * chunk binds (`foreignDefinedNamesV1`) that is free here would throw on use, or after a patch
 * run the binding the cold module still holds.
 */
export function assertNoFreeForeignNames(
  code: string,
  foreign: readonly string[],
  slot: SlotId,
  parsed: t.File,
  /** Identifiers from this offset on (a link trailer) are not the module's. */
  limit = Infinity,
): void {
  const candidates = new Set(foreign);
  if (candidates.size === 0) return;
  const free = new Set<string>();
  try {
    const result = transformFromAstSync(parsed, code, {
      babelrc: false,
      configFile: false,
      filename: "isolated.js",
      ast: true,
      code: false,
      cloneInputAst: false,
      plugins: [
        () => ({
          visitor: {
            Identifier(path: NodePath<t.Identifier>) {
              const name = path.node.name;
              if (
                !candidates.has(name) ||
                (path.node.start ?? 0) >= limit ||
                !path.isReferencedIdentifier()
              )
                return;
              if (path.scope.getBinding(name) === undefined) free.add(name);
            },
          },
        }),
      ],
    });
    if (result?.ast == null) fail(slot, "closure", "free-name check produced no AST");
  } catch (e) {
    if (e instanceof ClientCompileError) throw e;
    fail(slot, "closure", e instanceof Error ? e.message : String(e), e);
  }
  if (free.size === 0) return;
  fail(
    slot,
    "closure",
    `${[...free]
      .sort()
      .map((name) => JSON.stringify(name))
      .join(", ")}, bound by another declaration's chunk, ` +
      "is free in a module that does not share that chunk's scope; read the declaration through its slot",
  );
}

/** `path.isReferencedIdentifier()` for an `Identifier`, over the same visitor keys, without paths or scopes. */
function hasReferencedName(
  node: t.Node,
  parent: t.Node | null,
  grandparent: t.Node | null,
  names: ReadonlyMap<string, unknown>,
): boolean {
  if (
    t.isIdentifier(node) &&
    parent !== null &&
    names.has(node.name) &&
    t.isReferenced(node, parent, grandparent ?? undefined)
  )
    return true;
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const child = (node as unknown as Record<string, unknown>)[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (item != null && hasReferencedName(item as t.Node, node, parent, names)) return true;
      }
    } else if (
      child != null &&
      typeof child === "object" &&
      hasReferencedName(child as t.Node, node, parent, names)
    )
      return true;
  }
  return false;
}

/**
 * A name the client decided not to emit must not still be referenced by what
 * it did emit. The question is the binding in this code, not whether some
 * other file's import happens to share the spelling. Run per file chunk so
 * a leftover cannot bind a same-spelled import from elsewhere. A caller that
 * already parsed `code` passes its AST; the check only reads it.
 */
export function assertNoDroppedNamesReferenced(
  code: string,
  dropped: readonly DroppedName[],
  slot: SlotId,
  parsed?: t.File,
): void {
  if (dropped.length === 0) return;
  const fromsOf = new Map<string, string[]>();
  for (const item of dropped) {
    const list = fromsOf.get(item.name);
    if (list === undefined) fromsOf.set(item.name, [item.from]);
    else if (!list.includes(item.from)) list.push(item.from);
  }
  const found: DroppedName[] = [];
  const seen = new Set<string>();
  try {
    const parseOptions = {
      babelrc: false,
      configFile: false,
      filename: "cold.js",
      parserOpts: {
        sourceType: "module" as const,
        plugins: ["jsx" as const, "typescript" as const],
      },
    };
    const ast = parsed ?? parseSync(code, parseOptions);
    if (ast == null) fail(slot, "closure", "dropped-name check produced no AST");
    // A parsed spelling includes escaped identifiers. The full check reports
    // only referenced identifiers; if none is spelled like a dropped name,
    // avoid building the whole scope graph. Object keys and member properties
    // (such as a generated import map's keys) do not take the full check.
    if (!hasReferencedName(ast, null, null, fromsOf)) return;
    const options = {
      ...parseOptions,
      ast: true,
      code: false,
      plugins: [
        () => ({
          visitor: {
            Identifier(path: NodePath<t.Identifier>) {
              const name = path.node.name;
              const froms = fromsOf.get(name);
              if (froms === undefined || !path.isReferencedIdentifier()) return;
              const from = froms[0]!;
              // Bound in this module (this file's chunk) — not a leftover.
              if (path.scope.getBinding(name) !== undefined) return;
              if (seen.has(name)) return;
              seen.add(name);
              found.push({ name, from });
            },
          },
        }),
      ],
    };
    const result = transformFromAstSync(ast, code, { ...options, cloneInputAst: false });
    if (result?.ast == null) fail(slot, "closure", "dropped-name check produced no AST");
  } catch (e) {
    if (e instanceof ClientCompileError) throw e;
    fail(slot, "closure", e instanceof Error ? e.message : String(e), e);
  }
  const first = found[0];
  if (first === undefined) return;
  const also = found.slice(1).map((d) => d.name);
  const extra = also.length > 0 ? ` (also ${also.join(", ")})` : "";
  const froms = (fromsOf.get(first.name) ?? [first.from]).slice().sort();
  const fromText = froms.map((f) => JSON.stringify(f)).join(" and ");
  fail(
    slot,
    "closure",
    `dropped name ${JSON.stringify(first.name)} from ${fromText}` +
      `${extra} is still referenced; the client omitted that binding but emitted a use of it`,
  );
}

import { parseSync, transformSync, types as t } from "@babel/core";
import type { NodePath, PluginObj } from "@babel/core";
import { hashCanonicalId } from "@karst/crypto";
import { resolveSpecifier } from "@karst/nf-core";
import {
  AUTHORED_CONTROL_FLOW_BINDINGS,
  SOLID_CONTROL_SPECIFIERS,
  authoredSiteRefKey,
  type AuthoredSiteRef,
  type SiteRecord,
  type SiteTable,
  type SlotId,
  SSR_EVIDENCE_ATTRIBUTE_V1,
  ssrEvidenceReservedAttributeV1,
} from "@karst/atlas";

import {
  CLIENT_ATTACHMENT_BINDING,
  CLIENT_INJECTED_BINDINGS,
  CLIENT_SIGNAL_ORIGIN_BINDING,
  CLIENT_TRACKING_BINDING,
  ClientReservedAttributeError,
  ClientCompileError,
  ClientUnboundTagError,
  MANAGED_QUERY_FACTORIES_BINDING,
  SITE_HOLDER_MEMBER,
  type AuthoredSiteEmissionInputV1,
  type AuthoredStatementEmissionInputV1,
  type ClientInjectedBinding,
  type EmittedChainLinkV1,
  type EmittedChainPlacementV1,
  type EmittedSignalFactsV1,
  type EmittedSignalOriginV1,
  type EmittedUntaggedCreationV1,
  type ManagedQueryReadPlan,
  type NfIdRecord,
  type PrintedAuthoredUseRecord,
  type TransformInput,
  type TransformOutput,
  type TrackingEmissionPlanV1,
  type ClientSourceMapWarningV1,
} from "./contracts";
import { domainPayload, signalStateFingerprint } from "./signal-fingerprint";
import { declarationTag } from "./declaration-tag";
import { TSX_TYPE_IMPORTS_PRESETS } from "./jsx-backend";
import {
  type ChosenLocal,
  compilerIdent,
  pickClientInjectedLocal,
  pickOccupiedLocal,
  wrapMethodIdent,
} from "./occupancy";
import {
  compilerOwnedLocals,
  namesProjectDeclaration,
  remapIdentifierNodes,
  renameProjectReads,
} from "./module-closure";
import {
  moduleScopeReadStatements,
  moduleScopeRecordExpression,
  rewriteLiveScopeReferences,
} from "./module-scope-record";
import { parseManagedQueryBindingId } from "./managed-query-census";
import { forRetentionDescriptor } from "./for-retention";
import { effectiveJsxAttribute } from "./jsx-attributes";
import type { ForRetentionDescriptor } from "@karst/client-runtime/image-shared";
import { canonicalSourceKeyV1 } from "./source-map";
import { normalizeClientWrapperWithMap } from "./specifier-rewrite";
import {
  type AttachmentAnchorPlanV1,
  type AttachmentBindingFactV1,
  type AttachmentEmissionPlanV1,
  type AttachmentEventPlanV1,
} from "./attachment-hooks";

const CLIENT_METHODS = [
  "_$at",
  "_$define",
  "_$ref",
  "_$route",
  "_$notFound",
  "_$sites",
  "_$import",
  "_$namespace",
] as const;

type SiteKind = "site" | "show" | "for" | "index";

/** Stop Babel inheriting a surrounding authored location for injected syntax. */
function generatedOrigin<T extends t.Node>(node: T): T {
  // Authored subtrees keep their own positions and need no second walk.
  if (node.loc != null) return node;
  node.loc = {
    start: { line: 1, column: 0, index: 0 },
    end: { line: 1, column: 0, index: 0 },
    filename: "host-generated",
    identifierName: undefined,
  };
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const child = (node as unknown as Record<string, unknown>)[key];
    if (Array.isArray(child)) {
      for (const item of child)
        if (item !== null && typeof item === "object" && "type" in item) {
          generatedOrigin(item as t.Node);
        }
    } else if (child !== null && typeof child === "object" && "type" in child) {
      generatedOrigin(child as t.Node);
    }
  }
  return node;
}

interface AtBinding {
  readonly binding: ChosenLocal;
  readonly target: t.Expression;
  readonly siteId: string;
  readonly kind: SiteKind;
  readonly retention?: ForRetentionDescriptor | false;
}

function declNameOf(def: SlotId): string {
  const hash = def.lastIndexOf("#");
  return hash >= 0 ? def.slice(hash + 1) : def;
}

function fail(slot: SlotId, message: string): never {
  throw new ClientCompileError(slot, "transform", message);
}

function isComponentName(name: string): boolean {
  const first = name.charAt(0);
  return name.includes(".") || (first !== "" && first !== first.toLowerCase());
}

function jsxTagName(name: t.JSXOpeningElement["name"]): string | undefined {
  if (t.isJSXIdentifier(name)) return name.name;
  if (!t.isJSXMemberExpression(name)) return undefined;
  const object = jsxTagName(name.object);
  return object === undefined ? undefined : `${object}.${name.property.name}`;
}

function jsxTagExpression(name: t.JSXOpeningElement["name"]): t.Expression | undefined {
  if (t.isJSXIdentifier(name)) return t.identifier(name.name);
  if (!t.isJSXMemberExpression(name)) return undefined;
  const object = jsxTagExpression(name.object);
  return object === undefined
    ? undefined
    : t.memberExpression(object, t.identifier(name.property.name));
}

function tagRootName(tagName: string): string {
  const dot = tagName.indexOf(".");
  return dot < 0 ? tagName : tagName.slice(0, dot);
}

function unwrapTs(expr: t.Expression): t.Expression {
  while (
    t.isTSAsExpression(expr) ||
    t.isTSTypeAssertion(expr) ||
    t.isTSSatisfiesExpression(expr) ||
    t.isTSNonNullExpression(expr)
  ) {
    expr = expr.expression;
  }
  return expr;
}

function forKind(opening: t.JSXOpeningElement): "for" | "index" {
  const keyed = effectiveJsxAttribute(opening, "keyed");
  // The native mapper owns runtime mode selection. Only a proven false uses
  // the ordinal wrapper; unknown bags receive no static continuity evidence.
  return keyed.kind === "known" && t.isBooleanLiteral(keyed.value, { value: false })
    ? "index"
    : "for";
}

function solidImportedName(path: NodePath, tagName: string): string | undefined {
  const imported = importedBindingOf(path, tagName);
  if (imported === undefined || !SOLID_CONTROL_SPECIFIERS.has(imported.source)) return undefined;
  return imported.imported;
}

type AuthoredControlFlowBinding = (typeof AUTHORED_CONTROL_FLOW_BINDINGS)[number];
const AUTHORED_CONTROL_FLOW_BINDING_SET: ReadonlySet<string> = new Set(
  AUTHORED_CONTROL_FLOW_BINDINGS,
);

function solidControlBinding(
  path: NodePath,
  tagName: string,
): AuthoredControlFlowBinding | undefined {
  const imported = solidImportedName(path, tagName);
  return imported !== undefined && AUTHORED_CONTROL_FLOW_BINDING_SET.has(imported)
    ? (imported as AuthoredControlFlowBinding)
    : undefined;
}

function siteKind(path: NodePath, tagName: string, opening: t.JSXOpeningElement): SiteKind {
  const imported = solidImportedName(path, tagName);
  if (imported === "Show") return "show";
  if (imported === "For") return forKind(opening);
  return "site";
}

function filePathOfSlot(id: SlotId): string {
  const hash = id.lastIndexOf("#");
  return hash >= 0 ? id.slice(0, hash) : "";
}

/** The entry slot set as the transform reads it: by slot, and by the file paths its slots name. */
interface SlotLookupV1 {
  has(slot: SlotId): boolean;
  readonly paths: Pick<ReadonlySet<string>, "has">;
}

/**
 * `input.slotIds` behind `SlotLookupV1`, reporting each question asked to `input.recordSlotRead`
 * (`clientCompileSlotReadV1`), so a compile records exactly what of the set its output read.
 */
function slotLookupOfV1(input: TransformInput): SlotLookupV1 {
  const record = input.recordSlotRead;
  return {
    has(slot) {
      record?.(clientCompileSlotReadV1("slot", slot));
      return input.slotIds.has(slot);
    },
    paths: {
      has(path) {
        record?.(clientCompileSlotReadV1("path", path));
        return slotPathsOfV1(input.slotIds).has(path);
      },
    },
  };
}

/** One question a compile asks of its entry slot set: whether it holds a slot, or a slot of a file. */
function clientCompileSlotReadV1(kind: "slot" | "path", value: string): string {
  return `${kind === "slot" ? "s" : "p"}${value}`;
}

/** The answer `slotIds` gives each of `reads` (`clientCompileSlotReadV1`), as the transform reads it. */
export function clientCompileSlotReadAnswersV1(
  reads: readonly string[],
  slotIds: ReadonlySet<SlotId>,
): boolean[] {
  return reads.map((read) =>
    read[0] === "s"
      ? slotIds.has(read.slice(1) as SlotId)
      : slotPathsOfV1(slotIds).has(read.slice(1)),
  );
}

/** One emission's jobs share a slot set; its file paths are derived once. */
const SLOT_PATHS = new WeakMap<ReadonlySet<SlotId>, ReadonlySet<string>>();

function slotPathsOfV1(slotIds: ReadonlySet<SlotId>): ReadonlySet<string> {
  let paths = SLOT_PATHS.get(slotIds);
  if (paths === undefined) {
    paths = new Set([...slotIds].map(filePathOfSlot));
    SLOT_PATHS.set(slotIds, paths);
  }
  return paths;
}

/**
 * A JSX tag is the binding in the file the tag appears in, never a spelling
 * match against other files' declarations. Isolated compile has only this
 * decl plus the file's imports, so a same-file component compiled separately
 * is unbound here and resolves to `thisFile#tagName` when that slot exists.
 *
 * The wrap `_$ref(def)` path is only the isolated chunk's *program-scope*
 * component. A same-spelled prop or inner function is a different binding
 * and keeps `_$at` inside that function.
 *
 * An identifier with no binding in this file and no same-file slot is not
 * a resolution — refuse (KST_UNBOUND_COMPONENT_TAG) rather than emit a spelling for merge to
 * rebind.
 */
function slotIdForTag(
  tagName: string,
  slotIds: SlotLookupV1,
  def: SlotId,
  path: NodePath,
  componentRefs: ReadonlyMap<string, SlotId> | undefined,
): SlotId | undefined {
  const imported = importedBindingOf(path, tagName);
  if (imported !== undefined) {
    // A default import names its target's default declaration, whose slot is its local name
    // the compile's component references hold that resolution.
    if (imported.imported === "default") {
      const target = componentRefs?.get(tagName);
      return target !== undefined && slotIds.has(target) ? target : undefined;
    }
    const targetPath = resolveSpecifier(filePathOfSlot(def), imported.source, slotIds.paths);
    if (targetPath === null) return undefined;
    const target = `${targetPath}#${imported.imported}` as SlotId;
    return slotIds.has(target) ? target : undefined;
  }

  const binding = path.scope.getBinding(tagName);
  if (binding !== undefined) {
    // The wrap slot is this isolated chunk's program-scope component, not
    // any same-spelled binder (a prop, an inner function). Those stay
    // function-local and keep `_$at` inside the binder.
    if (
      binding.kind !== "module" &&
      binding.kind !== "param" &&
      binding.scope.path.isProgram() &&
      slotIds.has(def)
    ) {
      return def;
    }
    return undefined;
  }

  const sameFile = `${filePathOfSlot(def)}#${tagName}` as SlotId;
  if (slotIds.has(sameFile)) return sameFile;
  return undefined;
}

/** The scope that binds a tag's root below the program scope, or undefined for any other tag. */
function tagScopeOf(path: NodePath, tagName: string): NodePath | undefined {
  const binding = path.scope.getBinding(tagRootName(tagName));
  if (binding === undefined || binding.kind === "module") return undefined;
  const scopePath = binding.scope.path;
  return scopePath.isProgram() ? undefined : scopePath;
}

/** The block of each parameter default this transform wrapped to hold a site holder. */
const holderBlockOfDefault = new WeakMap<t.AssignmentPattern, t.BlockStatement>();

/**
 * Declare a site holder for `element`, whose tag is bound by `scopePath`: first in the innermost
 * statement list that holds the element. That list lies inside the binding's scope and has run
 * its first statement before the element can be created, including a bare `switch` case, which
 * the element is reached through only after its case began.
 *
 * When no statement list lies between the scope and the element, the scope gets one: the
 * expression body of an arrow and the single-statement body of a loop become blocks, and a
 * parameter default becomes `(() => { holder; return default; })()`, evaluated where the default
 * was. False for any other position (a loop head that reads its own binding).
 */
function declareSiteHolder(element: NodePath, scopePath: NodePath, stmt: t.Statement): boolean {
  let child = element;
  for (;;) {
    const parent = child.parentPath;
    if (parent === null) return false;
    const node = parent.node;
    if (t.isBlockStatement(node) || t.isStaticBlock(node)) {
      node.body.unshift(stmt);
      return true;
    }
    if (t.isSwitchCase(node) && child.listKey === "consequent") {
      node.consequent.unshift(stmt);
      return true;
    }
    if (node === scopePath.node) break;
    child = parent;
  }
  // Earlier sites may already have given this scope its block; paths created before that still
  // name the old shape, so read the node.
  const scope = scopePath.node;
  if (t.isArrowFunctionExpression(scope) && child.key === "body") {
    if (t.isBlockStatement(scope.body)) scope.body.body.unshift(stmt);
    else scope.body = generatedOrigin(t.blockStatement([stmt, t.returnStatement(scope.body)]));
    return true;
  }
  if (
    (t.isForStatement(scope) || t.isForInStatement(scope) || t.isForOfStatement(scope)) &&
    child.key === "body"
  ) {
    // A loop binding is fresh per iteration, and its body is the block that iteration runs.
    if (t.isBlockStatement(scope.body)) scope.body.body.unshift(stmt);
    else scope.body = generatedOrigin(t.blockStatement([stmt, scope.body]));
    return true;
  }
  if (t.isFunction(scope) && child.listKey === "params") {
    const value = element.find(
      (at) => at.key === "right" && at.parentPath?.isAssignmentPattern() === true,
    );
    const pattern = value?.parent;
    if (!t.isAssignmentPattern(pattern)) return false;
    let block = holderBlockOfDefault.get(pattern);
    if (block === undefined) {
      block = t.blockStatement([t.returnStatement(pattern.right)]);
      holderBlockOfDefault.set(pattern, block);
      pattern.right = generatedOrigin(t.callExpression(t.arrowFunctionExpression([], block), []));
    }
    block.body.unshift(stmt);
    return true;
  }
  return false;
}

function atCallOf(b: AtBinding, atLocal: ChosenLocal, sitesLocal: ChosenLocal): t.CallExpression {
  return t.callExpression(compilerIdent(atLocal), [
    b.target,
    t.memberExpression(compilerIdent(sitesLocal), t.identifier(b.siteId)),
    t.stringLiteral(b.kind),
    ...(b.retention === undefined
      ? []
      : b.retention === false
        ? [t.booleanLiteral(false)]
        : [
            t.objectExpression([
              t.objectProperty(
                t.identifier("selectorPath"),
                t.arrayExpression(b.retention.selectorPath.map((part) => t.stringLiteral(part))),
              ),
            ]),
          ]),
  ]);
}

function atDeclOf(
  b: AtBinding,
  atLocal: ChosenLocal,
  sitesLocal: ChosenLocal,
): t.VariableDeclaration {
  return generatedOrigin(
    t.variableDeclaration("const", [
      t.variableDeclarator(compilerIdent(b.binding), atCallOf(b, atLocal, sitesLocal)),
    ]),
  );
}

/**
 * The site of a tag bound below the program scope (a parameter, a local, a loop binding).
 *
 * Solid reads such a tag where the element is created: `<props.icon />` under a `Show` reads
 * `props.icon` each time the branch is created, and a reassigned `let` tag reads its current
 * value. A wrapper minted once in the binding's scope would keep the first value. The holder is
 * declared beside the element instead ({@link declareSiteHolder}), and the element's tag is its
 * getter (`<Holder.at />`), which mints the site wrapper from the value at that moment.
 */
function atHolderDeclOf(
  b: AtBinding,
  atLocal: ChosenLocal,
  sitesLocal: ChosenLocal,
): t.VariableDeclaration {
  return generatedOrigin(
    t.variableDeclaration("const", [
      t.variableDeclarator(
        compilerIdent(b.binding),
        t.objectExpression([
          t.objectMethod(
            "get",
            t.identifier(SITE_HOLDER_MEMBER),
            [],
            t.blockStatement([t.returnStatement(atCallOf(b, atLocal, sitesLocal))]),
          ),
        ]),
      ),
    ]),
  );
}

function spanOf(node: t.Node, slot: SlotId): SiteRecord["span"] {
  const loc = node.loc;
  if (loc == null) fail(slot, "JSX component is missing a source location");
  // SiteRecord.span: 1-based UTF-16 code units (Babel loc.column + 1).
  return [loc.start.line, loc.start.column + 1, loc.end.line, loc.end.column + 1];
}

function isWrapArrowScope(scope: NodePath["scope"]): boolean {
  const path = scope.path;
  return path.isArrowFunctionExpression() && t.isExportDefaultDeclaration(path.parent);
}

function collectAuthorTakenNames(
  programPath: NodePath<t.Program>,
  extra: ReadonlySet<string>,
): Set<string> {
  const taken = new Set<string>(extra);
  const wrapOwned = compilerOwnedLocals(programPath.node);
  const addScope = (scope: NodePath["scope"]): void => {
    const skipWrap = isWrapArrowScope(scope);
    for (const name of Object.keys(scope.bindings)) {
      if (skipWrap && wrapOwned.has(name)) continue;
      taken.add(name);
    }
  };
  addScope(programPath.scope);
  programPath.traverse({
    ReferencedIdentifier(inner) {
      // Hygiene includes unbound authored spellings. They may become bound
      // after chunks are nested in the generated register, so allocating only
      // against declarations would let a guessed compiler alias capture an
      // injected capability.
      const name = inner.node.name;
      if (!wrapOwned.has(name)) taken.add(name);
    },
    Scopable(inner) {
      addScope(inner.scope);
    },
  });
  return taken;
}

function withWrapReserved(authorTaken: ReadonlySet<string>): Set<string> {
  const taken = new Set<string>(authorTaken);
  for (const name of CLIENT_INJECTED_BINDINGS) taken.add(name);
  return taken;
}

function clientAliasDecls(
  aliases: ReadonlyMap<ClientInjectedBinding, ChosenLocal>,
): t.VariableDeclaration[] {
  const out: t.VariableDeclaration[] = [];
  for (const [method, local] of aliases) {
    if (method === local) continue;
    out.push(
      generatedOrigin(
        t.variableDeclaration("const", [
          t.variableDeclarator(compilerIdent(local), wrapMethodIdent(method)),
        ]),
      ),
    );
  }
  return out;
}

function insertClientAliases(program: t.Program, aliases: readonly t.VariableDeclaration[]): void {
  if (aliases.length === 0) return;
  const exported = program.body.find((s): s is t.ExportDefaultDeclaration =>
    t.isExportDefaultDeclaration(s),
  );
  if (exported === undefined) return;
  const fn = exported.declaration;
  if (!t.isArrowFunctionExpression(fn) || !t.isBlockStatement(fn.body)) return;
  fn.body.body.splice(1, 0, ...aliases);
}

function importedBindingOf(
  path: NodePath,
  name: string,
): { source: string; imported: string } | undefined {
  const root = tagRootName(name);
  const binding = path.scope.getBinding(root);
  if (binding === undefined || binding.kind !== "module") return undefined;
  const decl = binding.path.parent;
  if (!t.isImportDeclaration(decl)) return undefined;
  const spec = binding.path.node;
  const tail = name.slice(root.length);
  if (t.isImportSpecifier(spec)) {
    const imported = t.isIdentifier(spec.imported) ? spec.imported.name : spec.imported.value;
    return { source: decl.source.value, imported: `${imported}${tail}` };
  }
  if (t.isImportNamespaceSpecifier(spec)) {
    const member = name.startsWith(`${root}.`) ? name.slice(root.length + 1) : undefined;
    return { source: decl.source.value, imported: member ?? "*" };
  }
  if (t.isImportDefaultSpecifier(spec))
    return { source: decl.source.value, imported: `default${tail}` };
  return undefined;
}

/**
 * Start-match on a printer-authored record. A stub that rewrites the
 * record's start to the query is admitted: this check is "does this
 * record claim this start", not a second lookup. Production `nfIdOf`
 * cannot mint that shape.
 */
function verifiedNfId(
  raw: string | NfIdRecord | undefined,
  line: number,
  column: number,
  siteId: string,
  raise: (message: string) => never,
): string {
  if (raw === undefined) {
    raise(`nfIdOf returned nothing at ${line}:${column} for site ${siteId}`);
  }
  if (typeof raw === "string") {
    if (raw.trim() === "") {
      raise(`nfIdOf returned nothing at ${line}:${column} for site ${siteId}`);
    }
    raise(
      `nfIdOf payload does not verify at ${line}:${column}: a bare string is not a recorded start`,
    );
  }
  const trimmed = raw.id.trim();
  if (trimmed === "") {
    raise(`nfIdOf returned nothing at ${line}:${column} for site ${siteId}`);
  }
  if (raw.startLine !== line || raw.startColumn !== column) {
    raise(
      `nfIdOf payload does not verify at ${line}:${column}: recorded start ${raw.startLine}:${raw.startColumn}`,
    );
  }
  return trimmed;
}

/**
 * True when the `before` characters preceding `offset` are the whole of the
 * line before it and are all blanks — i.e. the node is the first token on its
 * line and only its indentation precedes it.
 */
function indentedLineStart(
  source: string,
  offset: number | null | undefined,
  before: number,
): boolean {
  if (typeof offset !== "number" || before <= 0 || offset - before < 0) return false;
  for (let i = offset - before; i < offset; i += 1) {
    const code = source.charCodeAt(i);
    if (code !== 0x20 && code !== 0x09) return false;
  }
  return true;
}

function unwrapExports(stmts: t.Statement[]): t.Statement[] {
  const out: t.Statement[] = [];
  for (const stmt of stmts) {
    if (t.isExportDefaultDeclaration(stmt)) {
      if (t.isDeclaration(stmt.declaration)) out.push(stmt.declaration);
      continue;
    }
    if (t.isExportNamedDeclaration(stmt)) {
      if (stmt.declaration) out.push(stmt.declaration);
      continue;
    }
    out.push(stmt);
  }
  return out;
}

/**
 * `let X$h = class X {…}` for a class declaration the file remap renamed to `X$h`: the class keeps
 * its authored `name`, and its own reads in heritage and body (left authored by the remap) reach
 * the class's inner binding. The outer binding is `let`, TDZ-scoped and unhoisted like the
 * declaration's.
 */
function namedClassBinding(declaration: t.ClassDeclaration, authored: string): t.Statement {
  const emitted = declaration.id!;
  const expression: t.ClassExpression = {
    ...declaration,
    type: "ClassExpression",
    id: t.inherits(t.identifier(authored), emitted),
  };
  return t.inherits(
    t.variableDeclaration("let", [
      t.inherits(t.variableDeclarator(emitted, expression), declaration),
    ]),
    declaration,
  );
}

function componentFunctionOf(
  stmts: readonly t.Statement[],
  name: string,
): t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression | undefined {
  for (const stmt of stmts) {
    if (t.isFunctionDeclaration(stmt) && stmt.id?.name === name) return stmt;
    if (t.isVariableDeclaration(stmt)) {
      for (const decl of stmt.declarations) {
        if (
          t.isIdentifier(decl.id) &&
          decl.id.name === name &&
          (t.isFunctionExpression(decl.init) || t.isArrowFunctionExpression(decl.init))
        ) {
          return decl.init;
        }
      }
    }
  }
  return undefined;
}

function ensureBlockBody(
  fn: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression,
): t.BlockStatement {
  if (t.isBlockStatement(fn.body)) return fn.body;
  const block = generatedOrigin(t.blockStatement([t.returnStatement(fn.body)]));
  fn.body = block;
  return block;
}

function exactSpanKey(node: t.Node): string | undefined {
  const loc = node.loc;
  if (loc == null) return undefined;
  return `${loc.start.line}:${loc.start.column + 1}:${loc.end.line}:${loc.end.column + 1}`;
}

function printedSpanKey(printed: PrintedAuthoredUseRecord): string {
  return `${printed.startLine}:${printed.startColumn}:${printed.endLine}:${printed.endColumn}`;
}

function hasValidPrintedSpan(printed: PrintedAuthoredUseRecord): boolean {
  const coordinates = [printed.startLine, printed.startColumn, printed.endLine, printed.endColumn];
  if (!coordinates.every((value) => Number.isSafeInteger(value) && value >= 1)) return false;
  if (printed.startLine > printed.endLine) return false;
  if (printed.startLine === printed.endLine && printed.startColumn >= printed.endColumn)
    return false;
  return true;
}

type BabelBinding = NonNullable<ReturnType<NodePath["scope"]["getBinding"]>>;

function identifierCalleePath(
  path: NodePath<t.CallExpression | t.OptionalCallExpression>,
): NodePath<t.Identifier> | undefined {
  let callee: NodePath = path.get("callee");
  while (
    callee.isTSAsExpression() ||
    callee.isTSTypeAssertion() ||
    callee.isTSSatisfiesExpression() ||
    callee.isTSNonNullExpression()
  ) {
    callee = callee.get("expression") as NodePath;
  }
  return callee.isIdentifier() ? callee : undefined;
}

function directCallOfIdentifier(
  path: NodePath<t.Identifier>,
): NodePath<t.CallExpression | t.OptionalCallExpression> | undefined {
  let callee: NodePath = path;
  while (
    callee.parentPath?.isTSAsExpression() ||
    callee.parentPath?.isTSTypeAssertion() ||
    callee.parentPath?.isTSSatisfiesExpression() ||
    callee.parentPath?.isTSNonNullExpression()
  ) {
    if (callee.parentPath.node.expression !== callee.node) return undefined;
    callee = callee.parentPath;
  }
  const call = callee.parentPath;
  if (call === null || (!call.isCallExpression() && !call.isOptionalCallExpression())) {
    return undefined;
  }
  return call.node.callee === callee.node ? call : undefined;
}

function admittedCallbackCall(
  path: NodePath<t.Identifier>,
): NodePath<t.CallExpression | t.OptionalCallExpression> | undefined {
  const parent = path.parentPath;
  if (parent === null) return undefined;
  if (!parent.isCallExpression() && !parent.isOptionalCallExpression()) return undefined;
  return parent.node.arguments.includes(path.node) ? parent : undefined;
}

const EMPTY_SIGNAL_FACTS: EmittedSignalFactsV1 = Object.freeze({
  origins: Object.freeze([]),
  links: Object.freeze([]),
  untagged: Object.freeze([]),
});

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Canonical origin order: declaration slot, then the image-local token. */
export function compareEmittedOrigins(
  left: EmittedSignalOriginV1,
  right: EmittedSignalOriginV1,
): number {
  return (
    compareText(left.declarationSlot, right.declarationSlot) ||
    compareText(left.originId, right.originId)
  );
}

/** Canonical chain-link order: declaration slot, then emitted site token. */
export function compareEmittedChainLinks(
  left: EmittedChainLinkV1,
  right: EmittedChainLinkV1,
): number {
  return (
    compareText(left.declarationSlot, right.declarationSlot) || compareText(left.site, right.site)
  );
}

function untaggedCreationKey(row: EmittedUntaggedCreationV1): string {
  return `${row.declarationSlot}\0${row.site === null ? "" : JSON.stringify(row.site.ref)}`;
}

/**
 * One row per `(declarationSlot, site)`, in key order. Two content-identical
 * statements both report `site: null`, and the manifest codec refuses a
 * duplicate key, so an ordinary edit must never produce one.
 */
export function canonicalUntaggedCreations(
  rows: readonly EmittedUntaggedCreationV1[],
): readonly EmittedUntaggedCreationV1[] {
  const byKey = new Map<string, EmittedUntaggedCreationV1>();
  for (const row of rows) {
    const key = untaggedCreationKey(row);
    if (!byKey.has(key)) byKey.set(key, row);
  }
  return Object.freeze(
    [...byKey.entries()].sort(([left], [right]) => compareText(left, right)).map(([, row]) => row),
  );
}

/**
 * True only when the syntax alone settles that the expression cannot evaluate
 * to a function. Fail closed: an identifier, call, member read, conditional,
 * logical or `await` may yield a function, so the signal it initializes is a
 * possible writable computed and is never marked transferable.
 */
function provablyNonFunction(argument: t.CallExpression["arguments"][number] | undefined): boolean {
  if (argument === undefined) return true;
  if (!t.isExpression(argument)) return false;
  const inner = unwrapTs(argument);
  if (t.isParenthesizedExpression(inner)) return provablyNonFunction(inner.expression);
  if (
    t.isStringLiteral(inner) ||
    t.isNumericLiteral(inner) ||
    t.isBooleanLiteral(inner) ||
    t.isNullLiteral(inner) ||
    t.isBigIntLiteral(inner) ||
    t.isRegExpLiteral(inner) ||
    t.isTemplateLiteral(inner) ||
    t.isArrayExpression(inner) ||
    t.isObjectExpression(inner)
  )
    return true;
  // `createSignal(undefined)` must agree with `createSignal()`, whose shape the
  // fingerprint (the declaration's local shape) also reads as `undefined`.
  if (t.isIdentifier(inner) && inner.name === "undefined") return true;
  if (t.isUnaryExpression(inner)) return provablyNonFunction(inner.argument);
  if (t.isBinaryExpression(inner)) {
    return (
      t.isExpression(inner.left) &&
      provablyNonFunction(inner.left) &&
      provablyNonFunction(inner.right)
    );
  }
  return false;
}

/** Local names this file binds to state-creating Solid exports. */
function solidStateCreationLocals(programPath: NodePath<t.Program>): readonly {
  name: string;
  primitive: "signal" | "store";
}[] {
  const locals: { name: string; primitive: "signal" | "store" }[] = [];
  for (const name of Object.keys(programPath.scope.bindings)) {
    const imported = importedBindingOf(programPath, name);
    if (imported?.source === "solid-js" && imported.imported === "createSignal") {
      locals.push({ name, primitive: "signal" });
    } else if (
      (imported?.source === "solid-js" || imported?.source === "solid-js/store") &&
      imported.imported === "createStore"
    ) {
      locals.push({ name, primitive: "store" });
    }
  }
  return locals;
}

function compareLoc(left: NodePath, right: NodePath): number {
  const a = left.node.loc?.start;
  const b = right.node.loc?.start;
  if (a === undefined || b === undefined) return 0;
  return a.line - b.line || a.column - b.column;
}

function isFunctionPath(path: NodePath): boolean {
  return (
    path.isArrowFunctionExpression() ||
    path.isFunctionExpression() ||
    path.isFunctionDeclaration() ||
    path.isObjectMethod() ||
    path.isClassMethod() ||
    path.isClassPrivateMethod() ||
    // A field initializer runs once per construction, not once per slot instance.
    path.isClassProperty() ||
    path.isClassPrivateProperty()
  );
}

/**
 * The declaration's own component body. An isolated chunk prints exactly one
 * program-scope declaration, so a function reachable from Program through only
 * declarator/export nodes is that slot body; anything else is an authored
 * helper, callback or render prop.
 */
/** How many function children (row callbacks) a JSX element has. */
function rowCallbackCount(element: t.JSXElement): number {
  return element.children.filter(
    (child) =>
      t.isJSXExpressionContainer(child) &&
      (t.isArrowFunctionExpression(child.expression) || t.isFunctionExpression(child.expression)),
  ).length;
}

function isSlotBodyFunction(fn: NodePath): boolean {
  let cursor: NodePath | null = fn.parentPath;
  while (cursor !== null && !cursor.isProgram()) {
    if (
      cursor.isVariableDeclarator() ||
      cursor.isVariableDeclaration() ||
      cursor.isExportDefaultDeclaration() ||
      cursor.isExportNamedDeclaration()
    ) {
      cursor = cursor.parentPath;
      continue;
    }
    return false;
  }
  return cursor !== null;
}

function managedComputationKind(
  path: NodePath<t.CallExpression | t.OptionalCallExpression>,
): Exclude<ManagedQueryReadPlan["invocation"], "direct"> | undefined {
  const callee = identifierCalleePath(path);
  if (callee === undefined) return undefined;
  const imported = importedBindingOf(callee, callee.node.name);
  if (imported?.source !== "solid-js") return undefined;
  switch (imported.imported) {
    case "createMemo":
    case "createProjection":
    case "createOptimistic":
    case "createOptimisticStore":
      return imported.imported;
    default:
      return undefined;
  }
}

function enclosingManagedComputation(
  path: NodePath<t.CallExpression | t.OptionalCallExpression>,
): ManagedQueryReadPlan["invocation"] {
  let parent: NodePath | null = path.parentPath;
  while (parent !== null) {
    if (parent.isCallExpression() || parent.isOptionalCallExpression()) {
      const kind = managedComputationKind(parent);
      if (kind !== undefined) return kind;
    }
    parent = parent.parentPath;
  }
  return "direct";
}

function findComponentName(stmts: readonly t.Statement[], def: SlotId): string {
  const want = declNameOf(def);
  const names: string[] = [];
  for (const stmt of stmts) {
    if (t.isFunctionDeclaration(stmt) && stmt.id) names.push(stmt.id.name);
    if (t.isVariableDeclaration(stmt)) {
      for (const decl of stmt.declarations) {
        if (
          t.isIdentifier(decl.id) &&
          (t.isFunctionExpression(decl.init) || t.isArrowFunctionExpression(decl.init))
        ) {
          names.push(decl.id.name);
        }
      }
    }
  }
  if (names.includes(want)) return want;
  if (names.length === 1) return names[0]!;
  if (names.length === 0) fail(def, `no component function for ${def}`);
  fail(def, `ambiguous component function for ${def}`);
}

function insertComponentPrelude(
  stmts: readonly t.Statement[],
  name: string,
  prelude: readonly t.Statement[],
  def: SlotId,
): void {
  for (const stmt of stmts) {
    const expression = t.isVariableDeclaration(stmt)
      ? stmt.declarations.find((decl) => t.isIdentifier(decl.id, { name }))?.init
      : undefined;
    const fn =
      t.isFunctionDeclaration(stmt) && stmt.id?.name === name
        ? stmt
        : t.isFunctionExpression(expression) || t.isArrowFunctionExpression(expression)
          ? expression
          : undefined;
    if (fn === undefined) continue;
    if (t.isArrowFunctionExpression(fn) && !t.isBlockStatement(fn.body)) {
      fn.body = generatedOrigin(t.blockStatement([t.returnStatement(fn.body)]));
    }
    if (!t.isBlockStatement(fn.body)) break;
    fn.body.body.unshift(...prelude);
    return;
  }
  fail(def, `no component body for ${def}`);
}

function shorthand(name: string): t.ObjectProperty {
  return t.objectProperty(t.identifier(name), t.identifier(name), false, true);
}

function siteRecordExpr(rec: SiteRecord): t.ObjectExpression {
  return t.objectExpression([
    t.objectProperty(t.identifier("id"), t.stringLiteral(rec.id)),
    t.objectProperty(t.identifier("nfId"), t.stringLiteral(rec.nfId)),
    t.objectProperty(t.identifier("decl"), t.stringLiteral(rec.decl)),
    t.objectProperty(
      t.identifier("span"),
      t.arrayExpression(rec.span.map((n) => t.numericLiteral(n))),
    ),
  ]);
}

function sitesObjectExpr(sites: SiteTable): t.ObjectExpression {
  return t.objectExpression(
    Object.entries(sites).map(([id, rec]) =>
      t.objectProperty(t.identifier(id), siteRecordExpr(rec)),
    ),
  );
}

function literalString(node: t.Node): string | undefined {
  return t.isStringLiteral(node) ? node.value : undefined;
}

function literalNumber(node: t.Node): number | undefined {
  return t.isNumericLiteral(node) ? node.value : undefined;
}

function readSiteRecord(expr: t.Expression): SiteRecord | undefined {
  if (!t.isObjectExpression(expr)) return undefined;
  const fields = new Map<string, t.Expression | t.PatternLike>();
  for (const prop of expr.properties) {
    if (!t.isObjectProperty(prop) || prop.computed) continue;
    const key = t.isIdentifier(prop.key)
      ? prop.key.name
      : t.isStringLiteral(prop.key)
        ? prop.key.value
        : undefined;
    if (key) fields.set(key, prop.value);
  }
  const id = fields.get("id");
  const nfId = fields.get("nfId");
  const decl = fields.get("decl");
  const spanNode = fields.get("span");
  if (!t.isExpression(id) && id !== undefined) return undefined;
  const idVal = id && t.isExpression(id) ? literalString(id) : undefined;
  const nfVal = nfId && t.isExpression(nfId) ? literalString(nfId) : undefined;
  const declVal = decl && t.isExpression(decl) ? literalString(decl) : undefined;
  if (idVal === undefined || nfVal === undefined || declVal === undefined) return undefined;
  if (!spanNode || !t.isArrayExpression(spanNode) || spanNode.elements.length !== 4)
    return undefined;
  const nums: number[] = [];
  for (const el of spanNode.elements) {
    if (!el || !t.isExpression(el)) return undefined;
    const n = literalNumber(el);
    if (n === undefined) return undefined;
    nums.push(n);
  }
  return { id: idVal, nfId: nfVal, decl: declVal, span: [nums[0]!, nums[1]!, nums[2]!, nums[3]!] };
}

function mergeSiteTableFromObject(
  expr: t.ObjectExpression,
  table: Record<string, SiteRecord>,
): void {
  for (const prop of expr.properties) {
    if (!t.isObjectProperty(prop) || !t.isExpression(prop.value)) continue;
    const key = t.isIdentifier(prop.key)
      ? prop.key.name
      : t.isStringLiteral(prop.key)
        ? prop.key.value
        : undefined;
    if (key === undefined) continue;
    const rec = readSiteRecord(prop.value);
    if (rec) table[key] = rec;
  }
}

function extractSites(program: t.Program): SiteTable {
  const table: Record<string, SiteRecord> = {};
  const visit = (node: t.Node): void => {
    if (t.isCallExpression(node) && t.isIdentifier(node.callee)) {
      const second = node.arguments[1];
      if (second && t.isObjectExpression(second)) {
        let siteShaped = 0;
        for (const prop of second.properties) {
          if (
            t.isObjectProperty(prop) &&
            t.isExpression(prop.value) &&
            readSiteRecord(prop.value)
          ) {
            siteShaped += 1;
          }
        }
        if (siteShaped > 0) mergeSiteTableFromObject(second, table);
      }
    }
    if (t.isVariableDeclaration(node)) {
      for (const decl of node.declarations) {
        if (decl.init && t.isObjectExpression(decl.init)) {
          mergeSiteTableFromObject(decl.init, table);
        }
      }
    }
    for (const child of t.VISITOR_KEYS[node.type] ?? []) {
      const value = (node as unknown as Record<string, unknown>)[child];
      if (Array.isArray(value)) {
        for (const el of value)
          if (el && typeof el === "object" && "type" in el) visit(el as t.Node);
      } else if (value && typeof value === "object" && "type" in value) {
        visit(value as t.Node);
      }
    }
  };
  visit(program);
  return table;
}

function isClientModuleInitializerModule(program: t.Program): boolean {
  const exported = program.body.find((s): s is t.ExportDefaultDeclaration =>
    t.isExportDefaultDeclaration(s),
  );
  if (exported === undefined) return false;
  const fn = exported.declaration;
  if (!t.isArrowFunctionExpression(fn) || fn.params.length !== 1 || !t.isIdentifier(fn.params[0])) {
    return false;
  }
  if (fn.params[0].name !== "client" || !t.isBlockStatement(fn.body)) return false;
  const first = fn.body.body[0];
  if (!t.isVariableDeclaration(first)) return false;
  const id = first.declarations[0]?.id;
  if (!t.isObjectPattern(id)) return false;
  const names = new Set<string>();
  for (const prop of id.properties) {
    if (t.isObjectProperty(prop) && t.isIdentifier(prop.key)) names.add(prop.key.name);
  }
  return CLIENT_METHODS.every((name) => names.has(name));
}

interface EmittedSiteInfo {
  readonly targetSlot: SlotId | undefined;
  readonly nativeControlFlow: boolean;
}

/**
 * Native controls that render their children slot once per live branch or
 * distinct key. `Repeat` runs its row per position and `Reveal` is not proven
 * here, so a site under either stays unproved.
 */
const SINGLE_RENDER_CONTROLS: ReadonlySet<AuthoredControlFlowBinding> = new Set([
  "Show",
  "For",
  "Switch",
  "Match",
  "Loading",
  "Errored",
]);

type UnprovedReason = Extract<EmittedChainPlacementV1, { kind: "unproved" }>["why"];

/** Domain of the static-attribute digest. */
const STATIC_ATTRIBUTES_DOMAIN = "static-attributes-v1";

type StaticAttributeValue = string | true;

function staticAttributeName(name: t.JSXAttribute["name"]): string {
  return t.isJSXNamespacedName(name) ? `${name.namespace.name}:${name.name.name}` : name.name;
}

/** The attribute's static value, or undefined when it is not one of the recognized static shapes. */
function staticAttributeValue(value: t.JSXAttribute["value"]): StaticAttributeValue | undefined {
  if (value == null) return true;
  if (t.isStringLiteral(value)) return value.value;
  if (!t.isJSXExpressionContainer(value)) return undefined;
  const expr = value.expression;
  if (t.isStringLiteral(expr)) return expr.value;
  if (t.isTemplateLiteral(expr) && expr.expressions.length === 0 && expr.quasis.length === 1) {
    return expr.quasis[0]!.value.cooked ?? expr.quasis[0]!.value.raw;
  }
  return undefined;
}

/**
 * Digest of an authored JSX element's static attributes: a
 * structural tie-breaker between sibling placements whose authored-site
 * roster rows carry no attributes. Any spread attribute, a duplicated
 * attribute name, or no remaining static attribute all resolve to null
 * (unknowable / absent) rather than a digest. Independent of attribute order,
 * so two revisions of the same static attributes agree regardless of
 * position, site ids, spans or head.
 */
function staticAttributesDigest(opening: t.JSXOpeningElement): `b3:${string}` | null {
  const entries = new Map<string, StaticAttributeValue>();
  for (const attr of opening.attributes) {
    if (t.isJSXSpreadAttribute(attr)) return null;
    if (!t.isJSXAttribute(attr)) continue;
    const value = staticAttributeValue(attr.value);
    if (value === undefined) continue;
    const name = staticAttributeName(attr.name);
    if (entries.has(name)) return null;
    entries.set(name, value);
  }
  if (entries.size === 0) return null;
  const sorted = [...entries.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return hashCanonicalId("b3:", domainPayload(STATIC_ATTRIBUTES_DOMAIN, JSON.stringify(sorted)));
}

function identityPlugin(
  input: TransformInput,
  state: {
    sites: Record<string, SiteRecord>;
    tag: string;
    rewrote: boolean;
    mintedSiteWrappers: Set<string>;
    authoredSiteBindings: TransformOutput["authoredSiteBindings"] extends readonly (infer T)[]
      ? T[]
      : never;
    authoredSiteAttributes: TransformOutput["authoredSiteAttributes"] extends readonly (infer T)[]
      ? T[]
      : never;
    origins: EmittedSignalOriginV1[];
    links: EmittedChainLinkV1[];
    untagged: EmittedUntaggedCreationV1[];
    /** Calls actually wrapped in `_$origin`; decided by provenance, never by the roster. */
    signalOriginTags: number;
    compileError?: ClientCompileError;
    attachment?: AttachmentEmissionPlanV1;
    tracking?: TrackingEmissionPlanV1;
  },
): PluginObj {
  const decl = declNameOf(input.def);
  const authoredSites = input.authoredSites ?? Object.freeze([]);
  const statementsByContentId = new Map<string, AuthoredStatementEmissionInputV1[]>();
  for (const row of input.authoredStatements ?? []) {
    const rows = statementsByContentId.get(row.contentId);
    if (rows === undefined) statementsByContentId.set(row.contentId, [row]);
    else rows.push(row);
  }
  const siteInfoByElement = new WeakMap<t.JSXElement, EmittedSiteInfo>();
  let nextAuthoredSite = 0;
  const atBindings: AtBinding[] = [];
  /**
   * The module-scope unit has no slot body: its code runs under whichever caller invokes it, so a
   * site there has no instance to continue and mints no runtime token. Each element is still
   * checked against its roster row and then renders as stock Solid.
   */
  const moduleScopeUnit = input.moduleScopeRecordNames !== undefined;
  /**
   * Project component slots this chunk reads through a `_$ref` local: value references in any
   * chunk. Generated local and `_$ref` local.
   */
  const moduleScopeSlotRefs = new Map<
    SlotId,
    { readonly local: ChosenLocal; readonly ref: ChosenLocal }
  >();
  /**
   * A module-scope unit's JSX heads, same shape, through `_$ref(slot, "use")`: a module scope has
   * no `_$at` site, so the handle says its calls are written uses whose rows are not proven.
   */
  const moduleScopeUseRefs = new Map<
    SlotId,
    { readonly local: ChosenLocal; readonly ref: ChosenLocal }
  >();
  /** Project component slots this chunk calls directly (`Row(props)`), same shape. */
  const componentCalls = new Map<
    SlotId,
    { readonly local: ChosenLocal; readonly ref: ChosenLocal }
  >();
  const moduleBound = input.moduleBound ?? new Set<string>();
  // Emitted names the Program exit binds from module-scope records; a JSX head may read one.
  const moduleScopeReadNames = new Set(
    (input.moduleScopeReads ?? []).flatMap((read) => read.names),
  );
  const occupiedExtra = new Set<string>([...moduleBound, ...(input.occupiedNames ?? [])]);
  let authorTakenNames: Set<string> | undefined;
  let takenNames: Set<string> | undefined;
  const clientMethodLocals = new Map<ClientInjectedBinding, ChosenLocal>();
  const mintedSiteWrappers = state.mintedSiteWrappers;
  const rewrittenSiteElements = new WeakSet<t.JSXElement>();
  const consumedAuthoredSiteNodes = new WeakSet<t.JSXElement | t.JSXFragment>();
  let sitesLocal: ChosenLocal | undefined;

  const raise = (message: string): never => {
    const err = new ClientCompileError(input.def, "transform", message);
    state.compileError = err;
    throw err;
  };

  const consumeAuthoredSite = (node: t.JSXElement | t.JSXFragment) => {
    let span: SiteRecord["span"];
    try {
      span = spanOf(node, input.def);
    } catch (error) {
      if (error instanceof ClientCompileError) state.compileError = error;
      throw error;
    }
    const authoredSite = authoredSites[nextAuthoredSite];
    if (authoredSite === undefined) {
      return raise(
        `canonical authored-site roster omitted emitted JSX occurrence ${nextAuthoredSite + 1} ` +
          `after ${authoredSites.length} authenticated rows at ${span[0]}:${span[1]}`,
      );
    }
    nextAuthoredSite += 1;
    const siteId = authoredSite.ref.siteId;
    const rawNf = input.nfIdOf(span[0], span[1]);
    const nfId = verifiedNfId(rawNf, span[0], span[1], siteId, raise);
    if (authoredSite.contentId !== nfId) {
      return raise(`canonical authored-site occurrence disagrees at ${span[0]}:${span[1]}`);
    }
    return { authoredSite, nfId, siteId, span };
  };

  const authorTakenOf = (_programPath: NodePath<t.Program>): Set<string> => {
    if (authorTakenNames === undefined) {
      const err = new ClientCompileError(
        input.def,
        "transform",
        "site rewrite ran before Program enter collected occupied names",
      );
      state.compileError = err;
      throw err;
    }
    return authorTakenNames;
  };

  const clientLocalOf = (
    programPath: NodePath<t.Program>,
    method: ClientInjectedBinding,
  ): ChosenLocal => {
    const existing = clientMethodLocals.get(method);
    if (existing !== undefined) return existing;
    const authorTaken = authorTakenOf(programPath);
    const local = pickClientInjectedLocal(authorTaken, method, state.tag);
    clientMethodLocals.set(method, local);
    authorTaken.add(local);
    takenOf(programPath).add(local);
    return local;
  };

  const takenOf = (_programPath: NodePath<t.Program>): Set<string> => {
    if (takenNames === undefined) {
      const err = new ClientCompileError(
        input.def,
        "transform",
        "site rewrite ran before Program enter collected occupied names",
      );
      state.compileError = err;
      throw err;
    }
    return takenNames;
  };

  const sitesLocalOf = (programPath: NodePath<t.Program>): ChosenLocal => {
    if (sitesLocal !== undefined) return sitesLocal;
    const authorTaken = authorTakenOf(programPath);
    const local = pickOccupiedLocal(authorTaken, `__SITES$${state.tag}`);
    sitesLocal = local;
    authorTaken.add(local);
    takenOf(programPath).add(local);
    return local;
  };

  /**
   * A recorded-start lookup, verified the way `consumeAuthoredSite` verifies an
   * emitted JSX occurrence: the payload must be a record that claims exactly
   * the queried position, and its content id must name exactly one of the
   * statement rows this declaration owns. Two content-identical rows are
   * indistinguishable here, so the caller leaves the call untagged rather than
   * claiming one of them.
   */
  const statementRowAt = (
    line: number,
    column: number,
  ): AuthoredStatementEmissionInputV1[] | undefined => {
    const raw = input.nfIdOf(line, column);
    if (raw === undefined || typeof raw === "string") return undefined;
    if (raw.startLine !== line || raw.startColumn !== column) return undefined;
    return statementsByContentId.get(raw.id.trim());
  };

  /**
   * The canonical printer marks a statement's start *before* it writes the
   * statement's indentation (`stmt` in `@karst/nf-transform`), while the element
   * printer writes the pad first so an element's record start is the `<` that
   * Babel also reports. So for an indented statement the recorded start is
   * column 1 of its line, not the column of its first token. Query the token
   * column first, then the line start when only whitespace precedes the token.
   * Both positions denote the same statement, and both are verified.
   */
  const statementRowFor = (node: t.Node): AuthoredStatementEmissionInputV1[] | undefined => {
    const start = node.loc?.start;
    if (start === undefined) return undefined;
    const line = start.line;
    const column = start.column + 1;
    const byToken = statementRowAt(line, column);
    if (byToken !== undefined) return byToken;
    if (column === 1 || !indentedLineStart(input.source, node.start, start.column)) {
      return undefined;
    }
    return statementRowAt(line, 1);
  };

  /**
   * The nearest enclosing statement-level roster row, authenticated by
   * canonical NF content id and declaration ownership — never by binder name
   * or creation order.
   */
  const statementAddressOf = (from: NodePath): EmittedSignalOriginV1["declaration"] | null => {
    if (statementsByContentId.size === 0) return null;
    let cursor: NodePath | null = from;
    while (cursor !== null) {
      if (cursor.isStatement() && !cursor.isBlockStatement()) {
        // Only the nearest statement may answer. Walking on to an outer row
        // would let a creation claim its whole component's row, and the
        // service would pair two unrelated signals that each sit alone there.
        const rows = statementRowFor(cursor.node);
        return rows?.length === 1
          ? Object.freeze({ ref: rows[0]!.ref, contentId: rows[0]!.contentId })
          : null;
      }
      cursor = cursor.parentPath;
    }
    return null;
  };

  const unproved = (why: UnprovedReason): EmittedChainPlacementV1 =>
    Object.freeze({ kind: "unproved" as const, why });

  /**
   * Which enclosing function a site's JSX sits in. Only the slot body and a
   * native control-flow row callback keep a chain link provable.
   */
  const functionRole = (fn: NodePath): "slot-body" | "control-flow-row" | UnprovedReason => {
    if (isSlotBodyFunction(fn)) return "slot-body";
    const parent = fn.parentPath;
    if (parent === null) return "helper-function";
    if (parent.isJSXExpressionContainer()) {
      const grand = parent.parentPath;
      if (grand === null) return "render-prop";
      if (grand.isJSXAttribute()) return "callback";
      if (parent.listKey === "children" && grand.isJSXElement()) {
        return siteInfoByElement.get(grand.node)?.nativeControlFlow === true
          ? "control-flow-row"
          : "render-prop";
      }
      return "render-prop";
    }
    if (
      (parent.isCallExpression() || parent.isOptionalCallExpression()) &&
      parent.node.arguments.includes(fn.node as t.CallExpression["arguments"][number])
    )
      return "callback";
    return "helper-function";
  };

  /**
   * A site token is not an invocation key. In a helper, callback or loop, even
   * a first run with only one call may later prepend another item (#1001).
   * Direct syntax, immediately invoked arrows and native keyed/branch callbacks
   * keep one invocation per enclosing instance. Do not infer keys from props.
   */
  const hasSingleInvocation = (site: NodePath<t.JSXElement>): boolean => {
    for (
      let parent: NodePath | null = site.parentPath;
      parent !== null;
      parent = parent.parentPath
    ) {
      if (parent.isLoop()) return false;
      if (!isFunctionPath(parent)) continue;
      const role = functionRole(parent);
      if (role === "slot-body") return true;
      if (role === "control-flow-row") continue;
      const call = parent.parentPath;
      if (
        parent.isArrowFunctionExpression() &&
        !parent.node.async &&
        call?.isCallExpression() &&
        call.node.callee === parent.node
      )
        continue;
      // One inline native memo callback has one site per memo evaluation.
      if (
        parent.isArrowFunctionExpression() &&
        call?.isCallExpression() &&
        call.node.arguments[0] === parent.node &&
        t.isIdentifier(call.node.callee) &&
        solidImportedName(call, call.node.callee.name) === "createMemo"
      )
        continue;
      return false;
    }
    return false;
  };

  /**
   * Signal-origin placement, fail closed. Walk from the site to its slot body: intrinsic
   * elements, fragments and native control flow pass through, a receiving
   * component is recorded, and everything else is unproved.
   */
  const placementOf = (sitePath: NodePath<t.JSXElement>): EmittedChainPlacementV1 => {
    const receivers: SlotId[] = [];
    let child: NodePath = sitePath;
    let parent: NodePath | null = sitePath.parentPath;
    while (parent !== null) {
      if (parent.isJSXElement() || parent.isJSXFragment()) {
        if (child.listKey !== "children") return unproved("render-prop");
        if (parent.isJSXElement()) {
          const info = siteInfoByElement.get(parent.node);
          if (info === undefined) {
            // Not an emitted site. Only a plain intrinsic element is known to
            // render its children once; any other unregistered tag is a
            // receiver nobody proved.
            const name = parent.node.openingElement.name;
            if (!t.isJSXIdentifier(name) || isComponentName(name.name)) {
              return unproved("foreign-receiver");
            }
          } else if (!info.nativeControlFlow) {
            if (info.targetSlot === undefined) return unproved("foreign-receiver");
            receivers.unshift(info.targetSlot);
          }
        }
      } else if (parent.isJSXAttribute() || parent.isJSXSpreadAttribute()) {
        return unproved("render-prop");
      } else if (isFunctionPath(parent)) {
        const role = functionRole(parent);
        if (role === "slot-body") {
          return receivers.length === 0
            ? Object.freeze({ kind: "body" as const })
            : Object.freeze({
                kind: "passed-children" as const,
                receivers: Object.freeze([...receivers]),
              });
        }
        if (role !== "control-flow-row") return unproved(role);
      }
      child = parent;
      parent = parent.parentPath;
    }
    return unproved("helper-function");
  };

  /**
   * Dormant attachment hook preparation (`attachment-hooks.ts` owns the
   * ABI). Only the DOM target of a project with `execution.attachmentHooks` gets here. Every
   * consumed JSX occurrence becomes one anchor row in roster order; an addressable intrinsic
   * element carries a `prop:` marker through the JSX backend; each host (a component body or
   * native control-flow row callback that lexically holds an anchor) gets one registration.
   */
  type ScopeLike = NodePath["scope"];
  const attachment =
    input.attachmentHooks === true &&
    input.authoredSites !== undefined &&
    input.moduleScopeRecordNames === undefined
      ? {
          markProperty: `__karstAnchor$${state.tag}`,
          initializer: false,
          anchors: [] as AttachmentAnchorPlanV1[],
          anchorIndex: new WeakMap<t.Node, number>(),
          hosts: [] as {
            readonly fn: NodePath;
            readonly local: ChosenLocal;
            readonly site: AuthoredSiteRef;
            readonly bindings: readonly AttachmentBindingFactV1[];
          }[],
          hostIndex: new WeakMap<t.Node, number>(),
          /** The NF binding facts of each host, by host site (`TransformInput.attachmentBindings`). */
          facts: new Map(
            (input.attachmentBindings ?? []).map((host) => [
              authoredSiteRefKey(host.host),
              host.bindings,
            ]),
          ),
        }
      : undefined;

  /**
   * Runtime tracking (`runtime/compiled-observation.ts`): this declaration's
   * own element rows in roster order, each tracked intrinsic marked with its row index for the
   * post-JSX pass (`tracking-hooks.ts`). Not for a module already in initializer form.
   */
  const tracking =
    (input.runtimeTracking === true || input.ssrTracking === true) &&
    input.authoredSites !== undefined
      ? {
          ssr: input.ssrTracking === true,
          markProperty: `__karstTrack$${state.tag}`,
          initializer: false,
          spread: false,
          rows: [] as {
            ref: AuthoredSiteRef;
            contentId: string;
            head: AuthoredSiteEmissionInputV1["head"];
          }[],
          imports: new Map<string, string>(),
          table: undefined as ChosenLocal | undefined,
          port: CLIENT_TRACKING_BINDING as string,
          /** SSR: identifiers that name the table, named once it is reserved. */
          tableRefs: [] as t.Identifier[],
          /** SSR: per outermost authored function, its instance local and alias declarations. */
          heads: new Map<
            t.Function,
            { readonly instance: t.Identifier; readonly aliases: t.Statement[] }
          >(),
          /** SSR: per authored function, its row declarations, in source order. */
          bodies: new Map<t.Function, t.Statement[]>(),
        }
      : undefined;

  /**
   * SSR evidence (`server/ssr-observation.ts`). The evidence attribute value
   * and a use's lexical parent must not depend on when the backend's holes and hoisted getters
   * run, so both are bound at the top of an authored function, while its body runs:
   *
   *     function Detail() {
   *       const _troI$ = _track$.i();                  // this body's server instance
   *       const Badge$s7$t = _track$.w(Badge$s7, _troI$); // a use that names it as parent
   *       const _tro$ = _track$.r(_troI$, 2);          // one row: `data-tro={_tro$}`
   *       …
   *
   * The instance local lives in the outermost authored function around the element; a row is
   * bound in the innermost one, so each call of a callback mints its own. An element outside
   * every function body (a parameter default) gets no evidence.
   */
  const ssrFunctionOf = (
    path: NodePath,
  ): { readonly fn: NodePath<t.Function>; readonly outer: NodePath<t.Function> } | undefined => {
    const fn = path.getFunctionParent();
    if (fn === null) return undefined;
    const body = fn.get("body") as NodePath;
    if (body.node !== path.node && !path.isDescendant(body)) return undefined;
    let outer: NodePath<t.Function> = fn;
    for (
      let up = outer.parentPath.getFunctionParent();
      up !== null;
      up = up.parentPath.getFunctionParent()
    )
      outer = up;
    return { fn, outer };
  };
  const ssrTableRef = (): t.Identifier => {
    const ref = t.identifier(CLIENT_TRACKING_BINDING);
    tracking!.tableRefs.push(ref);
    return ref;
  };
  const ssrLocal = (program: NodePath<t.Program>, hint: string): string => {
    const authorTaken = authorTakenOf(program);
    const local = pickOccupiedLocal(authorTaken, hint);
    authorTaken.add(local);
    takenOf(program).add(local);
    return local;
  };
  const ssrHeadOf = (outer: NodePath<t.Function>, program: NodePath<t.Program>) => {
    let head = tracking!.heads.get(outer.node);
    if (head === undefined) {
      head = { instance: t.identifier(ssrLocal(program, `_troI$${state.tag}`)), aliases: [] };
      tracking!.heads.set(outer.node, head);
    }
    return head;
  };
  /** `data-tro={local}` on an SSR intrinsic, with `local` bound to row `index` at its function's top. */
  const ssrRowAttribute = (path: NodePath<t.JSXElement>, index: number): void => {
    const where = ssrFunctionOf(path);
    if (where === undefined) return;
    const program = path.scope.getProgramParent().path as NodePath<t.Program>;
    const head = ssrHeadOf(where.outer, program);
    const local = ssrLocal(program, `_tro$${state.tag}`);
    let rows = tracking!.bodies.get(where.fn.node);
    if (rows === undefined) tracking!.bodies.set(where.fn.node, (rows = []));
    rows.push(
      generatedOrigin(
        t.variableDeclaration("const", [
          t.variableDeclarator(
            t.identifier(local),
            t.callExpression(t.memberExpression(ssrTableRef(), t.identifier("r")), [
              t.identifier(head.instance.name),
              t.numericLiteral(index),
            ]),
          ),
        ]),
      ),
    );
    path.node.openingElement.attributes.push(
      generatedOrigin(
        t.jsxAttribute(
          t.jsxIdentifier(SSR_EVIDENCE_ATTRIBUTE_V1),
          t.jsxExpressionContainer(t.identifier(local)),
        ),
      ),
    );
    state.rewrote = true;
  };
  /** Retag an SSR component use to a body-local alias that hands the use its lexical parent. */
  const ssrUseAlias = (path: NodePath<t.JSXElement>, binding: string): string | undefined => {
    const where = ssrFunctionOf(path);
    if (where === undefined) return undefined;
    const program = path.scope.getProgramParent().path as NodePath<t.Program>;
    const head = ssrHeadOf(where.outer, program);
    const alias = ssrLocal(program, `${binding}$t`);
    head.aliases.push(
      generatedOrigin(
        t.variableDeclaration("const", [
          t.variableDeclarator(
            t.identifier(alias),
            t.callExpression(t.memberExpression(ssrTableRef(), t.identifier("w")), [
              t.identifier(binding),
              t.identifier(head.instance.name),
            ]),
          ),
        ]),
      ),
    );
    return alias;
  };
  /** Bind each SSR function's instance, aliases and rows at its top (after the table is named). */
  const materializeSsrTracking = (): void => {
    if (tracking === undefined || tracking.table === undefined) return;
    for (const ref of tracking.tableRefs) ref.name = tracking.table;
    if (!tracking.ssr) return;
    const statementsOf = (fn: t.Function): t.Statement[] => {
      if (!t.isBlockStatement(fn.body))
        fn.body = generatedOrigin(t.blockStatement([t.returnStatement(fn.body)]));
      return fn.body.body;
    };
    for (const [fn, rows] of tracking.bodies) statementsOf(fn).unshift(...rows);
    for (const [fn, head] of tracking.heads) {
      statementsOf(fn).unshift(
        generatedOrigin(
          t.variableDeclaration("const", [
            t.variableDeclarator(
              head.instance,
              t.callExpression(
                t.memberExpression(t.identifier(tracking.table), t.identifier("i")),
                [],
              ),
            ),
          ]),
        ),
        ...head.aliases,
      );
    }
  };

  /**
   * KST_RESERVED_ATTRIBUTE: an authored intrinsic may not name a page-evidence attribute, on any target and with
   * tracking on or off, so the setting never changes admission.
   */
  const refuseReservedAttributes = (path: NodePath<t.JSXElement>): void => {
    for (const attribute of path.node.openingElement.attributes) {
      if (!t.isJSXAttribute(attribute)) continue;
      const name = t.isJSXNamespacedName(attribute.name)
        ? attribute.name.name.name
        : attribute.name.name;
      const reserved = ssrEvidenceReservedAttributeV1(name);
      if (reserved === undefined) continue;
      const error = new ClientReservedAttributeError(input.def, reserved);
      state.compileError = error;
      throw error;
    }
  };

  /** Record one element row for tracking; an intrinsic outside `<template>` content is marked. */
  const recordTrackedRow = (
    path: NodePath<t.JSXElement>,
    site: AuthoredSiteEmissionInputV1,
    tagName: string,
  ): void => {
    if (tracking === undefined || tracking.initializer) return;
    const head = site.head;
    if (head.kind === "control-flow" || head.kind === "fragment") return;
    // `<template>` content is inert: the native lowering never walks into it.
    for (
      let cursor: NodePath | null = path.parentPath;
      cursor !== null && !cursor.isFunction() && !cursor.isProgram();
      cursor = cursor.parentPath
    ) {
      if (cursor.isJSXElement() && jsxTagName(cursor.node.openingElement.name) === "template")
        return;
    }
    const index = tracking.rows.length;
    tracking.rows.push({ ref: site.ref, contentId: site.contentId, head });
    // An intrinsic spread passes through `_track$.s(…)`, which drops the evidence attributes, so
    // the row's own attribute (server) wins and no client code writes one.
    if (head.kind === "intrinsic" && !moduleScopeUnit && ssrFunctionOf(path) !== undefined) {
      for (const attribute of path.node.openingElement.attributes) {
        if (!t.isJSXSpreadAttribute(attribute)) continue;
        attribute.argument = generatedOrigin(
          t.callExpression(t.memberExpression(ssrTableRef(), t.identifier("s")), [
            attribute.argument,
          ]),
        );
        state.rewrote = true;
      }
    }
    if (head.kind === "intrinsic" && tracking.ssr) {
      if (!moduleScopeUnit) ssrRowAttribute(path, index);
      return;
    }
    if (head.kind === "intrinsic") {
      if (
        path.node.openingElement.attributes.some((attribute) => t.isJSXSpreadAttribute(attribute))
      )
        tracking.spread = true;
      path.node.openingElement.attributes.push(
        generatedOrigin(
          t.jsxAttribute(
            t.jsxNamespacedName(t.jsxIdentifier("prop"), t.jsxIdentifier(tracking.markProperty)),
            t.jsxExpressionContainer(t.numericLiteral(index)),
          ),
        ),
      );
      state.rewrote = true;
      return;
    }
    // A package head is named by its import specifier (`page-observation.ts` `headOf`).
    const root = tagRootName(tagName);
    const imported = importedBindingOf(path, root);
    if (imported !== undefined) tracking.imports.set(root, imported.source);
  };

  /** Bind the tracking port and table locals before the wrap's aliases are computed. */
  const reserveTrackingTable = (program: NodePath<t.Program>): void => {
    if (tracking === undefined || tracking.initializer) return;
    // A module-scope unit with no element has nothing to register; a component always has a
    // table, since its slot node is one instance whatever it renders.
    if (moduleScopeUnit && tracking.rows.length === 0) return;
    tracking.port = clientLocalOf(program, CLIENT_TRACKING_BINDING);
    const authorTaken = authorTakenOf(program);
    const local = pickOccupiedLocal(authorTaken, `_track$${state.tag}`);
    authorTaken.add(local);
    takenOf(program).add(local);
    tracking.table = local;
    state.tracking = Object.freeze({
      markProperty: tracking.markProperty,
      table: local,
      ...(tracking.ssr ? { ssr: true as const } : {}),
      ...(tracking.spread ? { spread: true as const } : {}),
    });
  };

  /**
   * `const _track$ = _$track(def, containers, rows, imports, sites)`; undefined without a table.
   * Each row is `[container index, site id, content id, head]` (`compiled-observation.ts`).
   */
  const trackingTableDecl = (sites: ChosenLocal | undefined): t.Statement | undefined => {
    if (tracking?.table === undefined) return undefined;
    const imports = Object.fromEntries(
      [...tracking.imports].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    const containers: AuthoredSiteRef["container"][] = [];
    const containerKeys = new Map<string, number>();
    const rows = tracking.rows.map((row) => {
      const key = JSON.stringify(row.ref.container);
      let index = containerKeys.get(key);
      if (index === undefined) {
        index = containers.push(row.ref.container) - 1;
        containerKeys.set(key, index);
      }
      return [index, row.ref.siteId, row.contentId, row.head];
    });
    return generatedOrigin(
      t.variableDeclaration("const", [
        t.variableDeclarator(
          compilerIdent(tracking.table),
          t.callExpression(t.identifier(tracking.port), [
            t.stringLiteral(input.def),
            t.valueToNode(containers),
            t.valueToNode(rows),
            t.valueToNode(imports),
            sites === undefined ? t.identifier("undefined") : compilerIdent(sites),
          ]),
        ),
      ]),
    );
  };

  /** The definition `_$define` receives, marked as this table's. */
  const trackedDefinition = (definition: t.Expression): t.Expression =>
    tracking?.table === undefined
      ? definition
      : t.callExpression(t.memberExpression(compilerIdent(tracking.table), t.identifier("d")), [
          definition,
        ]);

  /** The one statement-level row of a declaration's own statement, through its export wrapper. */
  const ownStatementSite = (fn: NodePath): AuthoredSiteRef | null => {
    for (
      let cursor: NodePath | null = fn;
      cursor !== null && !cursor.isProgram();
      cursor = cursor.parentPath
    ) {
      if (!cursor.isStatement() || cursor.isBlockStatement()) continue;
      const rows = statementRowFor(cursor.node);
      if (rows?.length === 1) return rows[0]!.ref;
    }
    return null;
  };

  /** Whether a scope declares an authored binding (a type declaration aside). */
  const declaresAuthored = (scope: ScopeLike): boolean =>
    Object.values(scope.bindings).some(
      (binding) => binding.kind !== "module" && !binding.path.node.type.startsWith("TS"),
    );

  /** The host registration index of an anchor, or null when it is outside a host's own scope. */
  const attachmentHostOf = (path: NodePath, program: NodePath<t.Program>): number | null => {
    if (attachment === undefined) return null;
    const fn = path.getFunctionParent();
    if (fn === null) return null;
    const role = functionRole(fn);
    if (role !== "slot-body" && role !== "control-flow-row") return null;
    // One registration per host invocation, at the top of the host body: the anchor must sit
    // outside any loop, and any block between it and the host must declare nothing, so the
    // accessor's bindings are exactly the ones the anchor sees.
    for (let scope: ScopeLike | undefined = path.scope; scope !== fn.scope; scope = scope.parent) {
      if (scope === undefined || declaresAuthored(scope)) return null;
    }
    for (
      let cursor = path.parentPath;
      cursor !== null && cursor !== fn;
      cursor = cursor.parentPath
    ) {
      if (cursor.isLoop()) return null;
    }
    const known = attachment.hostIndex.get(fn.node);
    if (known !== undefined) return known;
    // A host's identity: the component declaration's row, or its control-flow element's row (an
    // anchor recorded before the elements of its row callback). A host without one has no address.
    // A control element with several row-callback children has no single host: their row sites
    // coincide, so none of them is one.
    let site: AuthoredSiteRef | null;
    if (role === "slot-body") site = ownStatementSite(fn);
    else {
      const element = fn.parentPath?.parentPath?.node;
      const anchor =
        element === undefined || !t.isJSXElement(element) || rowCallbackCount(element) !== 1
          ? undefined
          : attachment.anchorIndex.get(element);
      site = anchor === undefined ? null : attachment.anchors[anchor]!.ref;
    }
    if (site === null) return null;
    const bindings = attachment.facts.get(authoredSiteRefKey(site));
    if (bindings === undefined) {
      throw new ClientCompileError(
        input.def,
        "transform",
        "attachment host has no NF binding facts",
      );
    }
    const index = attachment.hosts.length;
    const authorTaken = authorTakenOf(program);
    const local = pickOccupiedLocal(authorTaken, `_attach${index}$${state.tag}`);
    authorTaken.add(local);
    takenOf(program).add(local);
    attachment.hosts.push({ fn, local, site, bindings });
    attachment.hostIndex.set(fn.node, index);
    return index;
  };

  const recordAttachmentAnchor = (
    path: NodePath<t.JSXElement> | NodePath<t.JSXFragment>,
    ref: AttachmentAnchorPlanV1["ref"],
    kind: AttachmentAnchorPlanV1["kind"],
  ): void => {
    if (attachment === undefined) return;
    const index = attachment.anchors.length;
    attachment.anchorIndex.set(path.node, index);
    const program = path.scope.getProgramParent().path as NodePath<t.Program>;
    const host = attachment.initializer ? null : attachmentHostOf(path, program);
    let parent: AttachmentAnchorPlanV1["parent"] = "value";
    const parentPath = path.parentPath;
    if (parentPath?.isJSXFragment()) parent = "fragment";
    else if (parentPath?.isJSXElement() && path.listKey === "children") {
      const tag = jsxTagName(parentPath.node.openingElement.name);
      const parentIndex = attachment.anchorIndex.get(parentPath.node);
      if (tag !== undefined && !isComponentName(tag) && parentIndex !== undefined)
        parent = parentIndex;
    }
    const events: AttachmentEventPlanV1[] = [];
    let spread = false;
    if (kind === "intrinsic" && path.isJSXElement()) {
      for (const attribute of path.node.openingElement.attributes) {
        if (t.isJSXSpreadAttribute(attribute)) {
          spread = true;
          continue;
        }
        // A namespaced name (`on:click`) and lowercase `onclick` are attributes, not handlers
        // (Solid rc.14 `4f676973`).
        if (t.isJSXNamespacedName(attribute.name)) continue;
        const name = attribute.name.name;
        if (!/^on[A-Z]/u.test(name)) continue;
        const value = attribute.value;
        const expression = t.isJSXExpressionContainer(value) ? value.expression : undefined;
        events.push({
          attribute: name,
          event: name.slice(2).toLowerCase(),
          form:
            expression === undefined || t.isJSXEmptyExpression(expression)
              ? "unsupported"
              : t.isArrayExpression(expression)
                ? "tuple"
                : "plain",
        });
      }
    }
    // `<template>` content is inert: the native lowering never walks into it.
    let inTemplate = false;
    for (
      let cursor: NodePath | null = path.parentPath;
      cursor !== null && !cursor.isFunction() && !cursor.isProgram();
      cursor = cursor.parentPath
    ) {
      if (cursor.isJSXElement() && jsxTagName(cursor.node.openingElement.name) === "template") {
        inTemplate = true;
        break;
      }
    }
    const refusal: AttachmentAnchorPlanV1["refusal"] = attachment.initializer
      ? "initializer-module"
      : inTemplate
        ? "template-content"
        : host === null
          ? "no-owner-scope"
          : spread
            ? "spread"
            : null;
    const hasElementChild = path.node.children.some(
      (child) => t.isJSXElement(child) || t.isJSXFragment(child),
    );
    const marked =
      kind === "intrinsic" &&
      refusal === null &&
      (typeof parent === "number" ||
        events.some((event) => event.form === "plain") ||
        hasElementChild);
    if (marked && path.isJSXElement()) {
      path.node.openingElement.attributes.push(
        generatedOrigin(
          t.jsxAttribute(
            t.jsxNamespacedName(t.jsxIdentifier("prop"), t.jsxIdentifier(attachment.markProperty)),
            t.jsxExpressionContainer(t.numericLiteral(index)),
          ),
        ),
      );
      state.rewrote = true;
    }
    attachment.anchors.push(
      Object.freeze({
        ref,
        kind,
        host: refusal === null ? host : null,
        refusal,
        parent,
        marked,
        events: Object.freeze(events),
      }),
    );
  };

  /** Bind the port before the wrap's aliases are computed; only hosts need it. */
  let attachmentPort: string = CLIENT_ATTACHMENT_BINDING;
  const reserveAttachmentPort = (program: NodePath<t.Program>): void => {
    if (attachment !== undefined && attachment.hosts.length > 0) {
      attachmentPort = clientLocalOf(program, CLIENT_ATTACHMENT_BINDING);
    }
  };

  /** Insert each host's registration and record the plan the post-JSX pass consumes. */
  const emitAttachmentRegistrations = (program: NodePath<t.Program>): void => {
    if (attachment === undefined) return;
    const port = attachmentPort;
    let value: ChosenLocal | undefined;
    for (const [index, host] of attachment.hosts.entries()) {
      const fn = host.fn.node as t.Function;
      if (!t.isBlockStatement(fn.body)) {
        fn.body = generatedOrigin(t.blockStatement([t.returnStatement(fn.body)]));
      }
      const members = host.bindings.flatMap(({ name, assignable }): t.ObjectMethod[] => {
        const getter = t.objectMethod(
          "get",
          t.identifier(name),
          [],
          t.blockStatement([t.returnStatement(t.identifier(name))]),
        );
        if (!assignable) return [getter];
        value ??= (() => {
          const authorTaken = authorTakenOf(program);
          const local = pickOccupiedLocal(authorTaken, `_v$${state.tag}`);
          authorTaken.add(local);
          takenOf(program).add(local);
          return local;
        })();
        return [
          getter,
          t.objectMethod(
            "set",
            t.identifier(name),
            [compilerIdent(value)],
            t.blockStatement([
              t.expressionStatement(
                t.assignmentExpression("=", t.identifier(name), compilerIdent(value)),
              ),
            ]),
          ),
        ];
      });
      (fn.body as t.BlockStatement).body.unshift(
        generatedOrigin(
          t.variableDeclaration("const", [
            t.variableDeclarator(
              compilerIdent(host.local),
              t.callExpression(t.identifier(port), [
                t.stringLiteral(input.def),
                t.numericLiteral(index),
                t.arrowFunctionExpression([], t.objectExpression(members)),
              ]),
            ),
          ]),
        ),
      );
      state.rewrote = true;
    }
    state.attachment = Object.freeze({
      markProperty: attachment.markProperty,
      port,
      hosts: Object.freeze(attachment.hosts.map((host) => host.local)),
      hostSites: Object.freeze(attachment.hosts.map((host) => host.site)),
      hostBindings: Object.freeze(attachment.hosts.map((host) => host.bindings)),
      anchors: Object.freeze([...attachment.anchors]),
    });
  };

  /**
   * Wrap each native `createSignal` or `createStore` call in
   * `_$origin("<declarationSlot>", "<token>", …)`. The call is not relocated,
   * its arguments are untouched, and the token is an image-local ordinal with
   * no cross-revision meaning — the project service pairs revisions through the reported
   * roster ref.
   *
   * WHY THE SLOT IS AN ARGUMENT. The token `oN` is an ordinal local to the
   * declaration being compiled, so it only identifies an origin together with
   * that declaration. The runtime cannot recover it from the executing body: a
   * wrapped `createSignal` authored in `App` — inside a children expression, a
   * callback, a helper — may run while `Panel`'s body is on the stack, and
   * `Panel` has an `o0` of its own. Binding the AUTHORING slot here is what
   * makes `(declarationSlot, originId)` mean the same thing in the emitted
   * bytes and in the plan row, whose `declarationSlot` is this same `input.def`.
   * It is source-decided, exactly like the `_$define`/`_$sites` slot literals
   * below, so the emission stays head-independent.
   */
  const createdInSlotBody = (call: NodePath): boolean => {
    const fn = call.findParent((parent) => isFunctionPath(parent));
    return fn === null ? input.moduleScopeRecordNames !== undefined : isSlotBodyFunction(fn);
  };

  /** This chunk's `_$ref` local for a component slot; one per slot. */
  const componentHandleOf = (
    program: NodePath<t.Program>,
    slot: SlotId,
    hint: string,
  ): ChosenLocal => {
    let slotRef = moduleScopeSlotRefs.get(slot);
    if (slotRef === undefined) {
      const ref = clientLocalOf(program, "_$ref");
      const taken = authorTakenOf(program);
      const local = pickOccupiedLocal(taken, `${hint}$ref$${state.tag}`);
      taken.add(local);
      takenOf(program).add(local);
      slotRef = { local, ref };
      moduleScopeSlotRefs.set(slot, slotRef);
    }
    state.rewrote = true;
    return slotRef.local;
  };

  /** This chunk's `_$ref(slot, "call")` local: the function a direct call of the component runs. */
  const componentCallOf = (
    program: NodePath<t.Program>,
    slot: SlotId,
    hint: string,
  ): ChosenLocal => {
    let call = componentCalls.get(slot);
    if (call === undefined) {
      const ref = clientLocalOf(program, "_$ref");
      const taken = authorTakenOf(program);
      const local = pickOccupiedLocal(taken, `${hint}$call$${state.tag}`);
      taken.add(local);
      takenOf(program).add(local);
      call = { local, ref };
      componentCalls.set(slot, call);
    }
    state.rewrote = true;
    return call.local;
  };

  /** Whether `name` is this chunk's own component, declared at its top level. */
  const ownComponent = (name: string): boolean => input.componentRefs?.get(name) === input.def;

  /**
   * A value read of a project component (`{ icon: Dot }`, `props.as === Link`, `Tabs.List = …`)
   * reads the component's slot handle, in every chunk including the component's own. The runtime
   * keeps one handle per slot, so every read of one component is the same object, it renders the
   * current body after a patch, and a member assigned onto it is found by every reader.
   */
  const bindComponentReferences = (program: NodePath<t.Program>): void => {
    const components = input.componentRefs;
    if (components !== undefined && components.size > 0) {
      renameProjectReads(
        program,
        components,
        ownComponent,
        (name) => componentHandleOf(program, components.get(name)!, name),
        (name) => componentCallOf(program, components.get(name)!, name),
      );
    }
    // A function slot body is bound only in its own chunk, which a delta module or an owner
    // factory does not share. Every other read, a call or a value, is the slot's call handle: one
    // object per slot, which runs the current definition after a patch.
    const functions = input.functionRefs;
    if (functions === undefined || functions.size === 0) return;
    renameProjectReads(
      program,
      functions,
      (name) => functions.get(name) === input.def,
      (name) => componentCallOf(program, functions.get(name)!, name),
      (name) => componentCallOf(program, functions.get(name)!, name),
      true,
    );
  };

  const moduleScopeReadDecls = (
    program: NodePath<t.Program>,
  ): { readonly statements: t.Statement[]; readonly live: ReadonlyMap<string, string> } => {
    const reads = input.moduleScopeReads ?? [];
    if (reads.length === 0) return { statements: [], live: new Map() };
    const ref = clientLocalOf(program, "_$ref");
    const result = moduleScopeReadStatements(
      reads,
      () => compilerIdent(ref),
      (index) => {
        const authorTaken = authorTakenOf(program);
        const local = pickOccupiedLocal(authorTaken, `__SCOPE${index}$${state.tag}`);
        authorTaken.add(local);
        takenOf(program).add(local);
        return local;
      },
    );
    result.statements.forEach(generatedOrigin);
    return result;
  };

  const tagSignalOrigins = (programPath: NodePath<t.Program>): void => {
    const references: { path: NodePath<t.Identifier>; primitive: "signal" | "store" }[] = [];
    for (const { name, primitive } of solidStateCreationLocals(programPath)) {
      const binding = programPath.scope.getBinding(name);
      if (binding === undefined) continue;
      for (const reference of binding.referencePaths) {
        if (reference.isIdentifier()) references.push({ path: reference, primitive });
      }
    }
    // `import * as Solid`: provenance resolves, but the callee is a member
    // read this pass does not wrap. Report the creation instead of hiding it.
    for (const name of Object.keys(programPath.scope.bindings)) {
      const imported = importedBindingOf(programPath, name);
      if (
        (imported?.source !== "solid-js" && imported?.source !== "solid-js/store") ||
        imported.imported !== "*"
      )
        continue;
      for (const reference of programPath.scope.getBinding(name)?.referencePaths ?? []) {
        const member = reference.parentPath;
        if (
          member !== null &&
          (member.isMemberExpression() || member.isOptionalMemberExpression()) &&
          member.node.object === reference.node &&
          !member.node.computed &&
          t.isIdentifier(member.node.property) &&
          ((member.node.property.name === "createSignal" && imported.source === "solid-js") ||
            member.node.property.name === "createStore")
        ) {
          state.untagged.push(
            Object.freeze({
              declarationSlot: input.def,
              site: statementAddressOf(reference),
            }),
          );
        }
      }
    }
    if (references.length === 0) return;
    references.sort((a, b) => compareLoc(a.path, b.path));
    let ordinal = 0;
    for (const { path: reference, primitive } of references) {
      const call = directCallOfIdentifier(reference);
      if (call === undefined || !call.isCallExpression()) {
        // An alias, a value passed on, or an optional call: a creation the
        // compiler can see but cannot tag.
        state.untagged.push(
          Object.freeze({
            declarationSlot: input.def,
            site: statementAddressOf(reference),
          }),
        );
        continue;
      }
      if (call.node.arguments.some((argument) => t.isSpreadElement(argument))) {
        state.untagged.push(
          Object.freeze({
            declarationSlot: input.def,
            site: statementAddressOf(call),
          }),
        );
        continue;
      }
      // Import provenance alone decides the wrap. The roster is a
      // per-accepted-head input, so letting it decide would make the emitted
      // bytes — and with them the executable owner's identity — differ between
      // a cold compile, a retained partition and a recovery rebuild of the very
      // same source. The ordinal advances for every wrapped call, so a token is
      // a pure function of this declaration's source.
      const declaration = statementAddressOf(call);
      const originId = `o${ordinal}`;
      ordinal += 1;
      const created = call.node;
      if (declaration === null) {
        // Wrapped but unaddressed: the token is simply absent from the plan's
        // origins, so the port returns the pair unchanged and nothing transfers.
        state.untagged.push(Object.freeze({ declarationSlot: input.def, site: null }));
      } else {
        state.origins.push(
          Object.freeze({
            originId,
            declarationSlot: input.def,
            declaration,
            fingerprint: signalStateFingerprint(created, primitive),
            // A creation inside a helper or callback may run more than once per
            // instance, so only the slot body's own creations may transfer.
            transferable: provablyNonFunction(created.arguments[0]) && createdInSlotBody(call),
          }),
        );
      }
      state.signalOriginTags += 1;
      const originLocal = clientLocalOf(programPath, CLIENT_SIGNAL_ORIGIN_BINDING);
      call.replaceWith(
        generatedOrigin(
          t.callExpression(compilerIdent(originLocal), [
            t.stringLiteral(input.def),
            t.stringLiteral(originId),
            created,
          ]),
        ),
      );
      state.rewrote = true;
    }
  };

  const rewriteManagedQueryReads = (programPath: NodePath<t.Program>): void => {
    const plans = input.managedQueryReads;
    if (plans === undefined || plans.length === 0) return;

    const restRaw: t.Statement[] = [];
    for (const stmt of programPath.node.body) {
      if (!t.isImportDeclaration(stmt)) restRaw.push(stmt);
    }
    const rest = unwrapExports(restRaw);
    let componentName: string;
    try {
      componentName = findComponentName(rest, input.def);
    } catch (e) {
      if (e instanceof ClientCompileError) state.compileError = e;
      throw e;
    }
    const component = componentFunctionOf(rest, componentName);
    if (component === undefined) {
      return raise(
        `injected native Router query reads have no component function for ${JSON.stringify(input.def)}`,
      );
    }
    const body = ensureBlockBody(component);

    const identsBySpan = new Map<string, NodePath<t.Identifier>[]>();
    const bindingsBySpan = new Map<string, BabelBinding>();
    const push = <P extends NodePath>(index: Map<string, P[]>, key: string, path: P): void => {
      const bucket = index.get(key);
      if (bucket === undefined) index.set(key, [path]);
      else bucket.push(path);
    };
    programPath.traverse({
      Identifier(path) {
        const key = exactSpanKey(path.node);
        if (key === undefined) return;
        push(identsBySpan, key, path);
        const binding = path.scope.getBinding(path.node.name);
        if (binding !== undefined && binding.identifier === path.node) {
          bindingsBySpan.set(key, binding);
        }
      },
    });

    const authorTaken = authorTakenOf(programPath);
    const taken = takenOf(programPath);
    const managedFactoriesLocal = clientLocalOf(programPath, MANAGED_QUERY_FACTORIES_BINDING);

    const consumedPlans = new Set<string>();
    const consumedMarkers = new Set<string>();
    const consumedRefs = new WeakSet<t.Node>();
    const bindingByCensusId = new Map<string, BabelBinding | undefined>();
    const censusIdByBinding = new Map<BabelBinding, string>();
    const freeNameByCensusId = new Map<string, string>();
    type Rewrite =
      | {
          readonly plan: ManagedQueryReadPlan;
          readonly local: ReturnType<typeof pickOccupiedLocal>;
          readonly kind: "call";
          readonly path: NodePath<t.Identifier>;
        }
      | {
          readonly plan: ManagedQueryReadPlan;
          readonly local: ReturnType<typeof pickOccupiedLocal>;
          readonly kind: "value";
          readonly path: NodePath<t.Identifier>;
        };
    const rewrites: Rewrite[] = [];

    const isPublicQueryMetadataReference = (ref: NodePath): boolean => {
      if (!ref.isIdentifier()) return false;
      const member = ref.parentPath;
      if (member === null || !member.isMemberExpression() || member.node.object !== ref.node) {
        return false;
      }
      const property = member.node.property;
      const name = member.node.computed
        ? t.isStringLiteral(property)
          ? property.value
          : undefined
        : t.isIdentifier(property)
          ? property.name
          : undefined;
      if (name === "key") {
        const parent = member.parentPath;
        if (parent === null) return false;
        if (parent.isAssignmentExpression() && parent.node.left === member.node) return false;
        return true;
      }
      if (name !== "keyFor") return false;
      const call = member.parentPath;
      return call !== null && call.isCallExpression() && call.node.callee === member.node;
    };

    const uniqueHit = <P extends NodePath>(
      index: Map<string, P[]>,
      key: string,
      plan: ManagedQueryReadPlan,
      kind: "call" | "value",
    ): P => {
      const hits = index.get(key) ?? [];
      if (hits.length !== 1) {
        return raise(
          `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} has no unique ${kind} marker`,
        );
      }
      return hits[0]!;
    };

    const recordBinding = (plan: ManagedQueryReadPlan, ident: NodePath<t.Identifier>): void => {
      if (consumedRefs.has(ident.node)) {
        return raise(
          `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} consumed more than once`,
        );
      }
      const binding = ident.scope.getBinding(ident.node.name);
      const authority = parseManagedQueryBindingId(plan.bindingId);
      if (authority === undefined) {
        return raise(
          `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} has malformed binding authority ${JSON.stringify(plan.bindingId)}`,
        );
      }
      if (authority.kind === "declaration") {
        const expected = bindingsBySpan.get(authority.span);
        if (expected === undefined) {
          return raise(
            `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} names an unknown binding declaration ${JSON.stringify(authority.span)}`,
          );
        }
        if (binding !== expected) {
          return raise(
            `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} is not the census binding`,
          );
        }
      } else if (authority.kind === "import") {
        const imported = importedBindingOf(ident, ident.node.name);
        if (
          binding === undefined ||
          ident.node.name !== authority.local ||
          imported?.source !== authority.source ||
          imported.imported !== authority.imported
        ) {
          return raise(
            `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} is not the exact import binding`,
          );
        }
      } else if (authority.kind === "local") {
        // A component-scoped query: the `const` a direct statement of this component's body declares.
        const declarator = binding?.path;
        if (
          binding === undefined ||
          binding.kind !== "const" ||
          ident.node.name !== authority.name ||
          authority.modulePath !== filePathOfSlot(input.def) ||
          declarator === undefined ||
          !declarator.isVariableDeclarator() ||
          declarator.parentPath?.parentPath?.node !== body
        ) {
          return raise(
            `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} is not the exact component binding ${JSON.stringify(authority.name)}`,
          );
        }
      } else {
        const name = declNameOf(authority.slot);
        if (
          filePathOfSlot(authority.slot) !== filePathOfSlot(input.def) ||
          !moduleBound.has(name) ||
          ident.node.name !== name ||
          binding !== undefined
        ) {
          return raise(
            `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} is not the exact module binding ${JSON.stringify(authority.slot)}`,
          );
        }
      }
      const recorded = bindingByCensusId.get(plan.bindingId);
      if (bindingByCensusId.has(plan.bindingId)) {
        if (recorded !== binding) {
          return raise(
            `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} is not the census binding`,
          );
        }
      } else {
        bindingByCensusId.set(plan.bindingId, binding);
        if (binding !== undefined) {
          const other = censusIdByBinding.get(binding);
          if (other !== undefined && other !== plan.bindingId) {
            return raise(
              `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} is not the census binding`,
            );
          }
          censusIdByBinding.set(binding, plan.bindingId);
        } else {
          const name = ident.node.name;
          const seen = freeNameByCensusId.get(plan.bindingId);
          if (seen !== undefined && seen !== name) {
            return raise(
              `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} is not the census binding`,
            );
          }
          freeNameByCensusId.set(plan.bindingId, name);
        }
      }
      consumedRefs.add(ident.node);
    };

    const ordered = [...plans].sort(
      (left, right) =>
        left.printed.startLine - right.printed.startLine ||
        left.printed.startColumn - right.printed.startColumn ||
        (left.queryUseSiteId < right.queryUseSiteId
          ? -1
          : left.queryUseSiteId > right.queryUseSiteId
            ? 1
            : 0),
    );
    for (const plan of ordered) {
      if (
        plan.ownerSlot !== input.def ||
        plan.queryUseSiteId.length === 0 ||
        /\s/u.test(plan.queryUseSiteId) ||
        plan.printed.useSiteId !== plan.queryUseSiteId ||
        plan.queryId.length === 0 ||
        /\s/u.test(plan.queryId) ||
        !hasValidPrintedSpan(plan.printed)
      ) {
        return raise(
          `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} has inconsistent identity`,
        );
      }
      if (parseManagedQueryBindingId(plan.bindingId) === undefined) {
        return raise(
          `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} has malformed binding authority ${JSON.stringify(plan.bindingId)}`,
        );
      }
      if (
        plan.invocation !== "createMemo" &&
        plan.invocation !== "createProjection" &&
        plan.invocation !== "createOptimistic" &&
        plan.invocation !== "createOptimisticStore" &&
        plan.invocation !== "direct"
      ) {
        return raise(
          `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} has unknown invocation`,
        );
      }
      if (consumedPlans.has(plan.queryUseSiteId)) {
        return raise(
          `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} consumed more than once`,
        );
      }
      consumedPlans.add(plan.queryUseSiteId);
      const key = printedSpanKey(plan.printed);
      if (consumedMarkers.has(key)) {
        return raise(
          `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} consumed a printed marker more than once`,
        );
      }
      consumedMarkers.add(key);
      const local = pickOccupiedLocal(authorTaken, `_$mq$${state.tag}`);
      authorTaken.add(local);
      taken.add(local);
      if (plan.printed.role === "call") {
        const path = uniqueHit(identsBySpan, key, plan, "call");
        const call = directCallOfIdentifier(path);
        if (call === undefined) {
          return raise(
            `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} is not the direct callee through admitted TypeScript wrappers`,
          );
        }
        recordBinding(plan, path);
        const invocation = enclosingManagedComputation(call);
        if (invocation !== plan.invocation) {
          return raise(
            `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} invocation ${JSON.stringify(plan.invocation)} does not match ${JSON.stringify(invocation)}`,
          );
        }
        rewrites.push({ plan, local, kind: "call", path });
      } else if (plan.printed.role === "value") {
        const path = uniqueHit(identsBySpan, key, plan, "value");
        const callbackCall = admittedCallbackCall(path);
        if (callbackCall === undefined) {
          return raise(
            `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} is not in an admitted callback argument position`,
          );
        }
        const invocation = managedComputationKind(callbackCall);
        if (invocation === undefined || invocation !== plan.invocation) {
          return raise(
            `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} invocation ${JSON.stringify(plan.invocation)} does not match its callback call`,
          );
        }
        recordBinding(plan, path);
        rewrites.push({ plan, local, kind: "value", path });
      } else {
        return raise(
          `injected native Router query use ${JSON.stringify(plan.queryUseSiteId)} has unknown printed role`,
        );
      }
    }

    for (const [bindingId, binding] of bindingByCensusId) {
      if (binding === undefined) {
        const name = freeNameByCensusId.get(bindingId);
        if (name === undefined) continue;
        programPath.traverse({
          Identifier(refPath) {
            if (!refPath.isReferencedIdentifier()) return;
            if (consumedRefs.has(refPath.node)) return;
            if (refPath.scope.getBinding(refPath.node.name) !== undefined) return;
            if (refPath.node.name !== name) return;
            if (isPublicQueryMetadataReference(refPath)) {
              consumedRefs.add(refPath.node);
              return;
            }
            return raise(
              `injected native Router query binding ${JSON.stringify(bindingId)} has a leftover managed query reference`,
            );
          },
        });
        continue;
      }
      for (const ref of [...binding.referencePaths, ...binding.constantViolations]) {
        if (consumedRefs.has(ref.node)) continue;
        if (isPublicQueryMetadataReference(ref)) {
          consumedRefs.add(ref.node);
          continue;
        }
        return raise(
          `injected native Router query binding ${JSON.stringify(bindingId)} has a leftover managed query reference`,
        );
      }
    }

    const insertions: t.VariableDeclaration[] = [];
    for (const rewrite of rewrites) {
      insertions.push(
        generatedOrigin(
          t.variableDeclaration("const", [
            t.variableDeclarator(
              compilerIdent(rewrite.local),
              t.callExpression(
                t.memberExpression(
                  compilerIdent(managedFactoriesLocal),
                  t.stringLiteral(rewrite.plan.queryUseSiteId),
                  true,
                ),
                [],
              ),
            ),
          ]),
        ),
      );
      if (rewrite.kind === "call") {
        rewrite.path.replaceWith(compilerIdent(rewrite.local));
      } else if (
        rewrite.plan.contract.arguments.elements.length === 0 &&
        rewrite.plan.contract.arguments.rest === undefined
      ) {
        // Solid calls a computation with its previous value or draft. A
        // zero-parameter source ignores it, so the managed read must not
        // receive it as a query argument. A rest source receives it.
        rewrite.path.replaceWith(
          t.arrowFunctionExpression([], t.callExpression(compilerIdent(rewrite.local), [])),
        );
      } else {
        const rest = pickOccupiedLocal(authorTaken, "args");
        authorTaken.add(rest);
        taken.add(rest);
        rewrite.path.replaceWith(
          t.arrowFunctionExpression(
            [t.restElement(compilerIdent(rest))],
            t.callExpression(compilerIdent(rewrite.local), [t.spreadElement(compilerIdent(rest))]),
          ),
        );
      }
      state.rewrote = true;
    }
    body.body.unshift(...insertions);
  };

  return {
    visitor: {
      JSXFragment(path) {
        if (input.authoredSites === undefined) return;
        if (consumedAuthoredSiteNodes.has(path.node)) return;
        consumedAuthoredSiteNodes.add(path.node);
        const { authoredSite } = consumeAuthoredSite(path.node);
        if (authoredSite.head.kind !== "fragment") {
          return raise("canonical authored-site head disagrees for a JSX fragment");
        }
        recordAttachmentAnchor(path, authoredSite.ref, "fragment");
      },
      JSXElement(path) {
        const tagName = jsxTagName(path.node.openingElement.name);
        if (tagName === undefined) return;
        if (rewrittenSiteElements.has(path.node)) return;

        if (!isComponentName(tagName) && input.authoredSites === undefined) return;
        if (consumedAuthoredSiteNodes.has(path.node)) return;
        consumedAuthoredSiteNodes.add(path.node);

        const { authoredSite, nfId, siteId, span } = consumeAuthoredSite(path.node);
        // Recorded for EVERY authored element, intrinsic included, because the
        // project service's signal-only matcher needs it on containers that mint no site token.
        const attributes = staticAttributesDigest(path.node.openingElement);
        if (attributes !== null) {
          state.authoredSiteAttributes.push(
            Object.freeze({
              ref: authoredSite.ref,
              contentId: authoredSite.contentId,
              head: authoredSite.head,
              staticAttributes: attributes,
            }),
          );
        }
        if (!isComponentName(tagName)) {
          if (authoredSite.head.kind !== "intrinsic" || authoredSite.head.tag !== tagName) {
            return raise(`canonical authored-site head disagrees for ${JSON.stringify(tagName)}`);
          }
          refuseReservedAttributes(path);
          recordAttachmentAnchor(path, authoredSite.ref, "intrinsic");
          recordTrackedRow(path, authoredSite, tagName);
          return;
        }
        recordTrackedRow(path, authoredSite, tagName);

        if (!moduleScopeUnit) {
          const record: SiteRecord = { id: siteId, nfId, decl, span };
          state.sites[siteId] = record;
          state.authoredSiteBindings.push(
            Object.freeze({
              ref: authoredSite.ref,
              contentId: authoredSite.contentId,
              head: authoredSite.head,
              declarationSlot: input.def,
              siteId,
            }),
          );
        }
        recordAttachmentAnchor(path, authoredSite.ref, "component");
        const importedMount = importedBindingOf(path, tagName);
        if (
          input.authoredSites !== undefined &&
          importedMount?.source === "karst/programs" &&
          importedMount.imported === "Program"
        ) {
          // Append after author spreads so the exact admitted occurrence wins.
          path.node.openingElement.attributes.push(
            generatedOrigin(
              t.jsxAttribute(
                t.jsxIdentifier("__karstProgramSite"),
                t.jsxExpressionContainer(t.valueToNode(authoredSite.ref)),
              ),
            ),
          );
        }

        let kind: SiteKind;
        let local: SlotId | undefined;
        try {
          kind = siteKind(path, tagName, path.node.openingElement);
          const expectedControl = solidControlBinding(path, tagName);
          const head = authoredSite.head;
          if (
            (expectedControl === undefined &&
              head.kind !== "component" &&
              head.kind !== "lexical") ||
            (expectedControl !== undefined &&
              (head.kind !== "control-flow" || head.binding !== expectedControl))
          ) {
            return raise(`canonical authored-site head disagrees for ${JSON.stringify(tagName)}`);
          }
          if (
            (head.kind === "component" || head.kind === "lexical") &&
            JSON.stringify(head.members ?? []) !== JSON.stringify(tagName.split(".").slice(1))
          ) {
            return raise(
              `canonical authored-site member path disagrees for ${JSON.stringify(tagName)}`,
            );
          }
          // A lexical head names a binding of this chunk below its program scope.
          if (head.kind === "lexical") {
            const lexical = path.scope.getBinding(tagRootName(tagName));
            if (
              head.name !== tagRootName(tagName) ||
              lexical === undefined ||
              lexical.scope.path.isProgram()
            ) {
              return raise(
                `canonical authored-site lexical head disagrees for ${JSON.stringify(tagName)}`,
              );
            }
          }
          local = slotIdForTag(
            tagName,
            slotLookupOfV1(input),
            input.def,
            path,
            input.componentRefs,
          );
        } catch (e) {
          if (e instanceof ClientCompileError) state.compileError = e;
          throw e;
        }
        const control = solidControlBinding(path, tagName);
        siteInfoByElement.set(
          path.node,
          Object.freeze({
            // An unproven native control has no slot, so it reads as a foreign receiver.
            targetSlot: local,
            nativeControlFlow: control !== undefined && SINGLE_RENDER_CONTROLS.has(control),
          }),
        );
        if (moduleScopeUnit) {
          const root = tagRootName(tagName);
          if (
            local === undefined &&
            path.scope.getBinding(root) === undefined &&
            !moduleScopeReadNames.has(input.fileRemaps?.get(root) ?? root)
          ) {
            const err = new ClientUnboundTagError(input.def, tagName);
            state.compileError = err;
            throw err;
          }
          // Any other head keeps its authored binding; only a component slot needs `_$ref`.
          if (local === undefined) return;
          const scopeProgram = path.scope.getProgramParent().path;
          if (!scopeProgram.isProgram()) raise("JSX rewrite has no program");
          let slotRef = moduleScopeUseRefs.get(local);
          if (slotRef === undefined) {
            const unit = scopeProgram as NodePath<t.Program>;
            const ref = clientLocalOf(unit, "_$ref");
            const taken = authorTakenOf(unit);
            // A member root may be lowercase; its generated identifier must stay a Solid component.
            const hint = tagName
              .replace(/[^A-Za-z0-9_$]/gu, "$")
              .replace(/^[a-z]/u, (first) => first.toUpperCase());
            const chosen = pickOccupiedLocal(taken, `${hint}$ref$${state.tag}`);
            taken.add(chosen);
            takenOf(unit).add(chosen);
            slotRef = { local: chosen, ref };
            moduleScopeUseRefs.set(local, slotRef);
          }
          rewrittenSiteElements.add(path.node);
          state.rewrote = true;
          const slotRefName = t.jsxIdentifier(slotRef.local);
          path.node.openingElement.name = slotRefName;
          if (path.node.closingElement) path.node.closingElement.name = slotRefName;
          return;
        }
        state.links.push(
          Object.freeze({
            declarationSlot: input.def,
            site: siteId,
            kind,
            placement: placementOf(path),
          }),
        );
        const tagScope = local === undefined ? tagScopeOf(path, tagName) : undefined;
        // `<Tabs.List />`: the member is read from the component's slot handle, where a
        // module-scope `Tabs.List = …` put it.
        const root = tagRootName(tagName);
        const rootSlot =
          local === undefined &&
          root !== tagName &&
          namesProjectDeclaration(path.scope, root, ownComponent(root))
            ? input.componentRefs?.get(root)
            : undefined;
        if (
          local === undefined &&
          tagScope === undefined &&
          rootSlot === undefined &&
          path.scope.getBinding(tagRootName(tagName)) === undefined &&
          !moduleScopeReadNames.has(
            input.fileRemaps?.get(tagRootName(tagName)) ?? tagRootName(tagName),
          )
        ) {
          const err = new ClientUnboundTagError(input.def, tagName);
          state.compileError = err;
          throw err;
        }
        const programPath = path.scope.getProgramParent().path;
        if (!programPath.isProgram()) raise("JSX rewrite has no program");
        const program = programPath as NodePath<t.Program>;
        const atLocal = clientLocalOf(program, "_$at");
        const sitesName = sitesLocalOf(program);
        const refLocal = local === undefined ? undefined : clientLocalOf(program, "_$ref");
        const authoredTarget = jsxTagExpression(path.node.openingElement.name);
        if (authoredTarget === undefined) {
          return raise(`cannot lower JSX tag ${JSON.stringify(tagName)}`);
        }
        if (rootSlot !== undefined) {
          let object = authoredTarget;
          while (t.isMemberExpression(object) && !t.isIdentifier(object.object))
            object = object.object as t.Expression;
          if (t.isMemberExpression(object))
            object.object = compilerIdent(componentHandleOf(program, rootSlot, root));
        }
        const target =
          local === undefined
            ? authoredTarget
            : t.callExpression(compilerIdent(refLocal!), [t.stringLiteral(local)]);
        const authorTaken = authorTakenOf(program);
        // A member root may be lowercase; its generated identifier must stay a Solid component.
        const tagHint = tagName
          .replace(/[^A-Za-z0-9_$]/gu, "$")
          .replace(/^[a-z]/u, (first) => first.toUpperCase());
        const binding = pickOccupiedLocal(authorTaken, `${tagHint}$${siteId}$${state.tag}`);
        authorTaken.add(binding);
        takenOf(program).add(binding);
        mintedSiteWrappers.add(binding);
        rewrittenSiteElements.add(path.node);
        const retention =
          kind === "site" && !hasSingleInvocation(path)
            ? false
            : kind === "for"
              ? forRetentionDescriptor(path.node.openingElement)
              : undefined;
        const at: AtBinding = {
          binding,
          target,
          siteId,
          kind,
          ...(retention === undefined ? {} : { retention }),
        };
        if (tagScope === undefined) {
          atBindings.push(at);
        } else if (!declareSiteHolder(path, tagScope, atHolderDeclOf(at, atLocal, sitesName))) {
          // The tag sits where no statement list of its binding's scope reaches it (a loop head
          // reading the loop's own binding).
          const err = new ClientUnboundTagError(input.def, tagName);
          state.compileError = err;
          throw err;
        }
        state.rewrote = true;

        // SSR evidence: a component use is called through a body-local alias that names its
        // lexical parent instance (control flow and fragments are not uses).
        const useHead = authoredSite.head.kind;
        const alias =
          tracking?.ssr === true &&
          !tracking.initializer &&
          tagScope === undefined &&
          (useHead === "component" || useHead === "lexical")
            ? ssrUseAlias(path, binding)
            : undefined;
        const rewritten = (): t.JSXIdentifier | t.JSXMemberExpression =>
          tagScope === undefined
            ? t.jsxIdentifier(alias ?? binding)
            : t.jsxMemberExpression(t.jsxIdentifier(binding), t.jsxIdentifier(SITE_HOLDER_MEMBER));
        path.node.openingElement.name = rewritten();
        if (path.node.closingElement) path.node.closingElement.name = rewritten();
      },
      Program: {
        enter(path) {
          authorTakenNames = collectAuthorTakenNames(path, occupiedExtra);
          takenNames = withWrapReserved(authorTakenNames);
          if (attachment !== undefined)
            attachment.initializer = isClientModuleInitializerModule(path.node);
          if (tracking !== undefined)
            tracking.initializer = isClientModuleInitializerModule(path.node);
          // Before the TypeScript preset reaches these calls: the signal fingerprint
          // reads an explicit type argument, which type stripping removes.
          // A module already in initializer form keeps its exact bytes and
          // its own destructure, which does not list `_$origin`.
          if (!isClientModuleInitializerModule(path.node)) tagSignalOrigins(path);
        },
        exit(path) {
          if (nextAuthoredSite !== authoredSites.length) {
            raise("canonical authored-site roster contains an unlowered runtime occurrence");
          }
          // Skip-wrap on a lookalike ClientModuleInitializer would leave Show$sN$<tag> undeclared.
          if (isClientModuleInitializerModule(path.node) && atBindings.length > 0) {
            raise(
              "ClientModuleInitializer-shaped module rewrote untagged JSX; refuse rather than emit dangling site identifiers",
            );
          }
          if (isClientModuleInitializerModule(path.node)) {
            emitAttachmentRegistrations(path);
            const aliases = clientAliasDecls(clientMethodLocals);
            insertClientAliases(path.node, aliases);
            return;
          }

          reserveAttachmentPort(path);
          reserveTrackingTable(path);
          materializeSsrTracking();
          rewriteManagedQueryReads(path);
          const scopeReads = moduleScopeReadDecls(path);
          const scopeReadDecls = scopeReads.statements;
          bindComponentReferences(path);
          const aliases = clientAliasDecls(clientMethodLocals);

          const imports: t.Statement[] = [];
          const restRaw: t.Statement[] = [];
          for (const stmt of path.node.body) {
            if (t.isImportDeclaration(stmt)) imports.push(stmt);
            else restRaw.push(stmt);
          }
          const unwrapped = unwrapExports(restRaw);
          const renamedClasses =
            input.fileRemaps !== undefined && input.fileRemaps.size > 0
              ? remapIdentifierNodes(path, input.fileRemaps)
              : undefined;
          rewriteLiveScopeReferences(path, scopeReads.live, raise);
          emitAttachmentRegistrations(path);
          const rest =
            renamedClasses === undefined || renamedClasses.size === 0
              ? unwrapped
              : unwrapped.map((stmt) => {
                  if (!t.isClassDeclaration(stmt)) return stmt;
                  const authored = renamedClasses.get(stmt);
                  return authored === undefined ? stmt : namedClassBinding(stmt, authored);
                });

          const slotRefDecls = [
            ...[...moduleScopeSlotRefs].map(([slot, { local, ref }]) =>
              generatedOrigin(
                t.variableDeclaration("const", [
                  t.variableDeclarator(
                    compilerIdent(local),
                    t.callExpression(compilerIdent(ref), [t.stringLiteral(slot)]),
                  ),
                ]),
              ),
            ),
            ...[...moduleScopeUseRefs].map(([slot, { local, ref }]) =>
              generatedOrigin(
                t.variableDeclaration("const", [
                  t.variableDeclarator(
                    compilerIdent(local),
                    t.callExpression(compilerIdent(ref), [
                      t.stringLiteral(slot),
                      t.stringLiteral("use"),
                    ]),
                  ),
                ]),
              ),
            ),
            ...[...componentCalls].map(([slot, { local, ref }]) =>
              generatedOrigin(
                t.variableDeclaration("const", [
                  t.variableDeclarator(
                    compilerIdent(local),
                    t.callExpression(compilerIdent(ref), [
                      t.stringLiteral(slot),
                      t.stringLiteral("call"),
                    ]),
                  ),
                ]),
              ),
            ),
          ];
          if (input.moduleScopeRecordNames !== undefined) {
            const record = moduleScopeRecordExpression(input.moduleScopeRecordNames);
            const body = t.arrowFunctionExpression(
              [],
              t.blockStatement([
                ...scopeReadDecls,
                ...slotRefDecls,
                ...rest,
                t.returnStatement(record),
              ]),
            );
            path.node.body = [
              ...imports,
              generatedOrigin(
                t.exportDefaultDeclaration(
                  t.arrowFunctionExpression(
                    [wrapMethodIdent("client")],
                    t.blockStatement([
                      t.variableDeclaration("const", [
                        t.variableDeclarator(
                          t.objectPattern(
                            [
                              ...CLIENT_METHODS,
                              ...(clientMethodLocals.has(CLIENT_SIGNAL_ORIGIN_BINDING)
                                ? [CLIENT_SIGNAL_ORIGIN_BINDING]
                                : []),
                              ...(clientMethodLocals.has(CLIENT_TRACKING_BINDING)
                                ? [CLIENT_TRACKING_BINDING]
                                : []),
                            ].map(shorthand),
                          ),
                          wrapMethodIdent("client"),
                        ),
                      ]),
                      ...aliases,
                      ...[trackingTableDecl(undefined)].filter(
                        (stmt): stmt is t.Statement => stmt !== undefined,
                      ),
                      t.expressionStatement(
                        t.callExpression(wrapMethodIdent("_$define"), [
                          t.stringLiteral(input.def),
                          trackedDefinition(body),
                        ]),
                      ),
                    ]),
                  ),
                ),
              ),
            ];
            return;
          }

          let componentName: string;
          try {
            componentName = findComponentName(rest, input.def);
          } catch (e) {
            if (e instanceof ClientCompileError) state.compileError = e;
            throw e;
          }

          const sitesName = Object.keys(state.sites).length > 0 ? sitesLocalOf(path) : undefined;
          const atLocal =
            atBindings.length > 0 || sitesName !== undefined
              ? clientLocalOf(path, "_$at")
              : undefined;
          const sitesDecl =
            sitesName === undefined
              ? undefined
              : t.variableDeclaration("const", [
                  t.variableDeclarator(compilerIdent(sitesName), sitesObjectExpr(state.sites)),
                ]);
          const atDecls =
            atLocal === undefined || sitesName === undefined
              ? []
              : atBindings.map((b) => atDeclOf(b, atLocal, sitesName));
          if (scopeReadDecls.length > 0) {
            // The delta is evaluated before its patch commits. Reading here in
            // the initializer would capture the predecessor's record forever;
            // the body must read the scope after the scope slot has landed.
            insertComponentPrelude(rest, componentName, [...scopeReadDecls, ...atDecls], input.def);
          }
          // Wrap-tail writes the wrap destructure keys. applyNameRemap
          // skips those writes by Binding object (the destructure), not
          // by reserved spelling. Author module-scope `_$define` is
          // remapped on `rest` above, before this wrap exists, so the
          // component reference is not the destructure. NF refuses a
          // JSX-returning `_$define` (KST_COMPONENT_DECLARATION_FORM_INVALID); a non-JSX function of
          // that name is a scope chunk outside wrap; isolated
          // ComponentDecl print keeps inner functions nested.
          const sitesCall =
            sitesName === undefined
              ? undefined
              : t.expressionStatement(
                  t.callExpression(wrapMethodIdent("_$sites"), [
                    t.stringLiteral(input.def),
                    compilerIdent(sitesName),
                  ]),
                );
          const defineCall = t.expressionStatement(
            t.callExpression(wrapMethodIdent("_$define"), [
              t.stringLiteral(input.def),
              trackedDefinition(t.identifier(componentName)),
            ]),
          );

          const wrapBody: t.Statement[] = [
            t.variableDeclaration("const", [
              t.variableDeclarator(
                t.objectPattern(
                  [
                    ...CLIENT_METHODS,
                    ...(clientMethodLocals.has(CLIENT_SIGNAL_ORIGIN_BINDING)
                      ? [CLIENT_SIGNAL_ORIGIN_BINDING]
                      : []),
                    ...(clientMethodLocals.has(MANAGED_QUERY_FACTORIES_BINDING)
                      ? [MANAGED_QUERY_FACTORIES_BINDING]
                      : []),
                    ...(clientMethodLocals.has(CLIENT_ATTACHMENT_BINDING)
                      ? [CLIENT_ATTACHMENT_BINDING]
                      : []),
                    ...(clientMethodLocals.has(CLIENT_TRACKING_BINDING)
                      ? [CLIENT_TRACKING_BINDING]
                      : []),
                  ].map(shorthand),
                ),
                wrapMethodIdent("client"),
              ),
            ]),
            ...aliases,
          ];
          if (sitesDecl !== undefined) wrapBody.push(sitesDecl);
          const trackingDecl = trackingTableDecl(sitesName);
          if (trackingDecl !== undefined) wrapBody.push(trackingDecl);
          // A slot handle holds no scope value: one per module evaluation serves every body run.
          wrapBody.push(...slotRefDecls, ...(scopeReadDecls.length > 0 ? [] : atDecls), ...rest);
          if (sitesCall !== undefined) wrapBody.push(sitesCall);
          wrapBody.push(defineCall);

          const entry = generatedOrigin(
            t.exportDefaultDeclaration(
              t.arrowFunctionExpression([wrapMethodIdent("client")], t.blockStatement(wrapBody)),
            ),
          );
          path.node.body = [...imports, entry];
        },
      },
    },
  };
}

/** Read-only parse: no transform pass runs over the result. */
function parseProgram(source: string, filename: string): t.Program {
  const result = parseSync(source, {
    babelrc: false,
    configFile: false,
    sourceType: "module",
    filename,
    parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
  });
  const program = result?.program;
  if (program === undefined) throw new Error("identity-transform: parse produced no AST");
  return program;
}

export function transformDeclaration(
  input: TransformInput,
  warn?: (warning: ClientSourceMapWarningV1) => void,
): TransformOutput {
  const tag = declarationTag(input.def);
  const filename = `${input.def.replace(/[^A-Za-z0-9._-]+/g, "_")}.tsx`;

  let existing: t.Program | undefined;
  try {
    existing = parseProgram(input.source, filename);
  } catch (e) {
    if (e instanceof ClientCompileError) throw e;
    throw new ClientCompileError(
      input.def,
      "transform",
      e instanceof Error ? e.message : String(e),
      e,
    );
  }

  const alreadyEntry = isClientModuleInitializerModule(existing);

  const state: {
    sites: Record<string, SiteRecord>;
    tag: string;
    rewrote: boolean;
    mintedSiteWrappers: Set<string>;
    compileError?: ClientCompileError;
    authoredSiteBindings: Array<TransformOutput["authoredSiteBindings"][number]>;
    authoredSiteAttributes: Array<TransformOutput["authoredSiteAttributes"][number]>;
    origins: EmittedSignalOriginV1[];
    links: EmittedChainLinkV1[];
    untagged: EmittedUntaggedCreationV1[];
    signalOriginTags: number;
    attachment?: AttachmentEmissionPlanV1;
    tracking?: TrackingEmissionPlanV1;
  } = {
    sites: {},
    tag,
    rewrote: false,
    mintedSiteWrappers: new Set(input.mintedSiteWrappers),
    authoredSiteBindings: [],
    authoredSiteAttributes: [],
    origins: [],
    links: [],
    untagged: [],
    signalOriginTags: 0,
  };

  let result;
  try {
    result = transformSync(input.source, {
      babelrc: false,
      configFile: false,
      ast: false,
      code: true,
      sourceMaps: true,
      filename,
      sourceFileName: canonicalSourceKeyV1(input.def),
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
      presets: TSX_TYPE_IMPORTS_PRESETS,
      plugins: [() => identityPlugin(input, state)],
    });
  } catch (e) {
    if (state.compileError) throw state.compileError;
    if (e instanceof ClientCompileError) throw e;
    throw new ClientCompileError(
      input.def,
      "transform",
      e instanceof Error ? e.message : String(e),
      e,
    );
  }

  if (result?.code == null) {
    throw new ClientCompileError(input.def, "transform", "babel produced no code");
  }

  if (alreadyEntry && !state.rewrote) {
    return {
      code: input.source,
      map: null,
      sites: extractSites(existing),
      authoredSiteBindings: Object.freeze([]),
      authoredSiteAttributes: Object.freeze([]),
      signalFacts: EMPTY_SIGNAL_FACTS,
      signalOriginTags: 0,
      tag,
      mintedSiteWrappers: [],
      ...(state.attachment === undefined ? {} : { attachment: state.attachment }),
      ...(state.tracking === undefined ? {} : { tracking: state.tracking }),
    };
  }

  const signalFacts: EmittedSignalFactsV1 = Object.freeze({
    origins: Object.freeze([...state.origins].sort(compareEmittedOrigins)),
    links: Object.freeze([...state.links].sort(compareEmittedChainLinks)),
    untagged: canonicalUntaggedCreations(state.untagged),
  });

  // Babel omits parens on a single identifier param; the wrapper shape is `(client) =>`.
  const normalized = normalizeClientWrapperWithMap(result.code, result.map ?? null, warn);
  const code = normalized.code;

  if (alreadyEntry) {
    const generated = parseProgram(code, filename);
    return {
      code,
      map: normalized.map,
      sites: extractSites(generated),
      authoredSiteBindings: Object.freeze([...state.authoredSiteBindings]),
      authoredSiteAttributes: Object.freeze([...state.authoredSiteAttributes]),
      signalFacts,
      signalOriginTags: state.signalOriginTags,
      tag,
      mintedSiteWrappers: [...state.mintedSiteWrappers],
      ...(state.attachment === undefined ? {} : { attachment: state.attachment }),
      ...(state.tracking === undefined ? {} : { tracking: state.tracking }),
    };
  }

  return {
    code,
    map: normalized.map,
    sites: state.sites,
    authoredSiteBindings: Object.freeze([...state.authoredSiteBindings]),
    authoredSiteAttributes: Object.freeze([...state.authoredSiteAttributes]),
    signalFacts,
    signalOriginTags: state.signalOriginTags,
    tag,
    mintedSiteWrappers: [...state.mintedSiteWrappers],
    ...(state.attachment === undefined ? {} : { attachment: state.attachment }),
    ...(state.tracking === undefined ? {} : { tracking: state.tracking }),
  };
}

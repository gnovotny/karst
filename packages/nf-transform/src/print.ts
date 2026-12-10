import { PrintedCommentsV1, type CommentPrintSinkV1 } from "./print-comments";
import type {
  PrintedCommentRecordV1,
  SourceCommentRowV1,
  SourceCommentTableV1,
} from "./source-comments";
import {
  bindingNames,
  assemblyMarkerBodyV1,
  assemblyRecordNodeV1,
  instanceMetadataV1,
  instanceMarkerBodyV1,
  childAt,
  childCount,
  COLLECTION_DECLARATION_CALLEE,
  collectScopeBindings,
  EXPR_KINDS,
  METADATA_CHILD_MASK,
  ASYNC_GENERATOR_ATOM,
  GET_ARROW_ATOM,
  SERVER_FUNCTIONS_PACKAGE,
  CONTINUOUS_CHAIN_ATOM,
  chainNonNullAssertionCount,
  GENERATOR_ATOM,
  isNativeIntrinsicTagName,
  isGeneratorFunction,
  isIdentAtom,
  OPTIONAL_CHAIN_ATOM,
  isServerTierFunction,
  ambientAuthorityPolicyForTop,
  PLATFORM_CONTROLS,
  platformSlotOf,
  platformAttrSlotOf,
  someChild,
  type NormNode,
  type NormNodeOf,
  printTypeAnn,
  printTypeArgAnn,
  printTypeMember,
  printType,
  TYPE_PREC,
  importTargetOf,
  moduleStatements,
  importTargetSpecifier,
  isImportStatement,
  packageImportSpecifier,
  plainRelativeSpecifier,
  type ImportSpecifierSpelling,
  type ProjectPathLookup,
  type TypePrintSink,
} from "@karst/nf-core";
import {
  ArrayLit,
  ArrayPattern,
  Arrow,
  AsExpr,
  Assembly,
  Assign,
  Attr,
  Await,
  Binary,
  Block,
  BoolLit,
  Call,
  Case,
  ChainCall,
  ChainIndex,
  ChainMember,
  ClassConstructor,
  ClassDecl,
  AmbientVar,
  EnumDecl,
  EnumMember,
  ClassField,
  ClassMethod,
  ClassComputedField,
  ClassComputedMethod,
  ClassMethodOverload,
  FuncOverload,
  PrivateMember,
  CollectionDecl,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  ComputedMethodProp,
  ComputedProp,
  Cond,
  CoreActionDecl,
  Default,
  DynamicImport,
  Element,
  ExprStmt,
  For,
  ForOf,
  Fragment,
  FuncDecl,
  GlobalAugmentation,
  FunctionExpr,
  FunctionLike,
  Ident,
  If,
  ImportDecl,
  SideEffectImport,
  Index,
  InlineServerCallableDecl,
  Instance,
  InstanceMember,
  InlineServerFunction,
  InterfaceDecl,
  InterfaceMembers,
  JsxText,
  Logical,
  Member,
  MethodProp,
  Module,
  NamespaceImportDecl,
  New,
  NonNull,
  NumLit,
  ObjectLit,
  ObjectPattern,
  OptionalChain,
  Param,
  ParamList,
  PatternDefault,
  AssignArrayPattern,
  AssignDefault,
  AssignObjectPattern,
  AssignPatternProp,
  AssignRest,
  PatternParam,
  PatternProp,
  Prop,
  PropRead,
  RefWire,
  RegexLit,
  RestElement,
  Return,
  RouterActionDeclaration,
  RouterDeclaration,
  RouterQueryDeclaration,
  Spread,
  SpreadAttr,
  StrLit,
  SwitchStmt,
  TaggedTemplate,
  TemplateLit,
  Throw,
  Try,
  TypeAliasDecl,
  TypeAnn,
  TypeArgs,
  TypeParam,
  TypeParams,
  Unary,
  Update,
  VarDecl,
  While,
  Yield,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";
import { catalogRecordDigestOfNodeV1 } from "./catalog-record-nodes";
import {
  exactStartNfIdLookup,
  type AuthoredUseRole,
  type PrintedAuthoredUseMarker,
  type PrintedAuthoredUseRecord,
  type PrintedDecl,
  type PrintedOccurrenceSpan,
  type PrintedNfIdRecord,
} from "@karst/atlas";

import { authoredUseMarkerDeclaration, issueAuthoredUseMarker } from "./authored-use-marker";
import { escapeJsxText, jsxTextGlue } from "./jsx-text";
import { isEntityDecl } from "./decl-shape";
import {
  validatedSourceUseProjection,
  type NormFile,
  type SourceUseProvenanceRow,
} from "./project";
import { MAX_NF_DEPTH, NormalizeError } from "./proto";
import { occurrenceIndices } from "./source-use-occurrence";

export type {
  AuthoredUseRole,
  PrintedAuthoredUseMarker,
  PrintedAuthoredUseRecord,
} from "@karst/atlas";

/**
 * Canonical normal-form printer. Deterministic; parse(print(g)) ≅ g is the
 * governing invariant. This is NOT the checkpoint formatter (that is
 * backlog #3) — it is the NF's own canonical text.
 *
 * The traversal is recursive; like the parse walk it carries an explicit depth
 * bounded at MAX_NF_DEPTH so a deep tree yields a stable code
 * (KST_SOURCE_NESTING_DEPTH_EXCEEDED) instead of defining behavior by the host stack. Shapes whose native
 * ceiling sits *below* the bound (nested arrays/blocks) overflow before the
 * guard fires; that host RangeError is re-coded to KST_SOURCE_NESTING_DEPTH_EXCEEDED at the entry point
 * rather than surfacing raw.
 *
 * printTopLevelDecl and printTopLevelDeclWithSites share this walk so
 * parse(print(g)) ≅ g cannot drift between façades. nfId site records map
 * (line, col) → node.id as each node emits; authored-use markers record
 * the exact Ident-callee or identifier span of the child-index occurrence
 * on that same walk. There is no printer-introduced-callee sidecar and no
 * second parse.
 */

const INDENT = "  ";

const failDepth = (): never => {
  throw new NormalizeError(
    "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
    `normal-form nesting exceeds the depth bound (${MAX_NF_DEPTH}) while printing; split the expression or reduce nesting`,
  );
};

// Precedence ladder (higher binds tighter).
const PREC_ARROW = 2;
const PREC_ASSIGN = 2;
const PREC_COND = 3;
const PREC_AS = 10;
const PREC_POSTFIX = 18;
const PREC_PRIMARY = 20;
const PREC_UNARY = 15;
// A postfix update binds tighter than unary operators and looser than
// member/call: `-x++` needs no parentheses, `(x++).y` does.
const PREC_UPDATE = 16;

const BINARY_PREC: Record<string, number> = {
  ",": 1,
  "**": 14,
  "*": 13,
  "/": 13,
  "%": 13,
  "+": 12,
  "-": 12,
  "<<": 11,
  ">>": 11,
  ">>>": 11,
  "<": 10,
  "<=": 10,
  ">": 10,
  ">=": 10,
  in: 10,
  instanceof: 10,
  "==": 9,
  "!=": 9,
  "===": 9,
  "!==": 9,
  "&": 8,
  "^": 7,
  "|": 6,
};

const LOGICAL_PREC: Record<string, number> = { "&&": 5, "||": 4, "??": 4 };

function prec(node: NormNode): number {
  // Kinds a split shares dispatch through their guards before the kind switch.
  if (InlineServerFunction.is(node)) return PREC_ARROW;
  if (InlineServerCallableDecl.is(node)) return PREC_PRIMARY;
  // TypeScript `as` shares relational precedence: `1 + 2 as T` wraps the
  // sum; `a as T + 1` asserts first. Member/call still parenthesize.
  if (AsExpr.is(node)) return PREC_AS;
  if (NonNull.is(node) || Call.is(node) || CollectionDecl.is(node)) return PREC_POSTFIX;
  switch (node.kind) {
    case "Arrow":
      return PREC_ARROW;
    case "Assign":
      return PREC_ASSIGN;
    case "Cond":
      return PREC_COND;
    case "Logical":
      return LOGICAL_PREC[Logical.op(node)]!;
    case "Binary":
      return BINARY_PREC[Binary.op(node)]!;
    case "Unary":
    case "Await":
      // `await` is a UnaryExpression: `await 1 + 2` means `(await 1) + 2`.
      return PREC_UNARY;
    case "Update":
      return Update.fix(node) === "prefix" ? PREC_UNARY : PREC_UPDATE;
    case "Yield":
      // `yield` is an AssignmentExpression, not a UnaryExpression: `yield 1 + 2`
      // means `yield (1 + 2)`. A Yield inside any tighter operator must
      // parenthesize (`(yield 1) + 2`); its own operand need not (`yield 1 + 2`).
      return PREC_ASSIGN;
    case "Spread":
      // Spread is not a general operator. It is `... AssignmentExpression` in
      // ArgumentList / ElementList / PropertyDefinition. Same rung as
      // assignment and yield: the operand does not parenthesize
      // (`[...xs + 1]`); a constructed tighter parent would. Legal print
      // sites pass PREC_ASSIGN so the `...` itself is never parenthesized.
      return PREC_ASSIGN;
    case "DynamicImport":
    case "TaggedTemplate":
    case "New":
    case "Member":
    case "PrivateMember":
    case "Index":
    // `import.meta.env` is itself a member expression.
    case "ImportMetaEnv":
      return PREC_POSTFIX;
    case "OptionalChain":
      // A terminated optional chain sits just below postfix precedence, forcing
      // `(a?.b).c` instead of changing its grouping while remaining unwrapped
      // in ordinary binary/conditional positions.
      return PREC_POSTFIX - 1;
    case "Element":
    case "Fragment":
      // TypeScript parses JSX as an update expression, not a left-hand side: `(<b />)(n)` and
      // `(<b />).x` need their parentheses.
      return PREC_UPDATE;
    default:
      return PREC_PRIMARY;
  }
}

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
// Identifier atoms: single authority `@karst/nf-core` `isIdentAtom` (PropRead
// validation + print defense share the same grammar). Attr/tag names allow
// hyphens and stay local.
const JSX_ATTR_IDENT_RE = /^[$_\p{ID_Start}][-$_\u200c\p{ID_Continue}\u200d]*$/u;
const JSX_TAG_IDENT_RE = JSX_ATTR_IDENT_RE;
const INT_ATOM_RE = /^[0-9]+$/;

const failElementPrint = (code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD", detail: string): never => {
  throw new NormalizeError(code, detail);
};

/**
 * Each content child prints on its own line, so an empty atom would print
 * nothing and two adjacent atoms would reparse as one text child. Normalize
 * never emits either form.
 */
function refuseUnprintableJsxText(
  node: NormNodeOf<"JsxText">,
  previous: NormNode | undefined,
): void {
  if (JsxText.text(node) === "")
    failElementPrint("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD", "cannot print empty JsxText content");
  if (previous?.kind === "JsxText")
    failElementPrint("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD", "cannot print adjacent JsxText content");
}

function elementTag(tag: string | undefined): string {
  if (tag !== undefined && isNativeIntrinsicTagName(tag) && JSX_TAG_IDENT_RE.test(tag)) {
    return tag;
  }
  const parts = tag?.split(".");
  const memberTag = parts !== undefined && parts[0] !== "this" && parts.every(isIdentAtom);
  if (!tag || !memberTag || (!tag.includes(".") && /^[a-z]/.test(tag))) {
    return failElementPrint(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      `cannot print element key ${tag ?? "<missing>"}`,
    );
  }
  return tag;
}

function isJsxAttributeName(name: string): boolean {
  const parts = name.split(":");
  return parts.length <= 2 && parts.every((part) => JSX_ATTR_IDENT_RE.test(part));
}

function escapeJsxAttribute(cooked: string): string {
  // oxlint-disable-next-line eslint/no-control-regex -- control characters are escaped as numeric references
  return cooked.replace(/[&"<>\u0000-\u001f]/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case '"':
        return "&quot;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      default:
        return `&#${char.charCodeAt(0)};`;
    }
  });
}

/**
 * A literal attribute value in PropValue grammar. Atom and child counts are the kinds' fixed
 * local shape (`validateNode`, `makeNode` and decode enforce it); the atom values are checked here.
 */
function validateAttrValue(node: NormNode): void {
  switch (node.kind) {
    case "StrLit":
    case "NumLit":
    case "NullLit":
      return;
    case "BoolLit": {
      const value: string = BoolLit.value(node);
      if (value === "true" || value === "false") return;
      break;
    }
    case "Ident":
      if (isIdentAtom(Ident.name(node))) return;
      break;
    case "ObjectLit": {
      let props = true;
      for (let i = 0; i < ObjectLit.propertyCount(node) && props; i += 1) {
        const prop = ObjectLit.property(node, i);
        // A method property (`MethodProp`) is not a PropValue.
        if (Prop.is(prop)) validateAttrValue(Prop.value(prop));
        else props = false;
      }
      if (props) return;
      break;
    }
    case "ArrayLit":
      for (let i = 0; i < ArrayLit.elementCount(node); i += 1)
        validateAttrValue(ArrayLit.element(node, i));
      return;
    default:
      break;
  }
  failElementPrint(
    "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
    `cannot print malformed ${node.kind} attribute value`,
  );
}

function escapeTemplate(cooked: string): string {
  return cooked
    .replace(/\\/g, "\\\\")
    .replace(/`/g, "\\`")
    .replace(/\$\{/g, "\\${")
    .replace(/\r/g, "\\r");
}

/** The leftmost operand of a postfix or assertion form a split shares, or undefined. */
function splitLeftmostOperand(node: NormNode): NormNode | undefined {
  if (AsExpr.is(node)) return AsExpr.operand(node);
  if (NonNull.is(node)) return NonNull.operand(node);
  if (Call.is(node)) return Call.callee(node);
  return undefined;
}

/** The leftmost operand of a binary, conditional, assignment or member form. */
function leftOperand(
  node: NormNodeOf<
    | "Binary"
    | "Logical"
    | "Cond"
    | "Assign"
    | "Member"
    | "PrivateMember"
    | "Index"
    | "OptionalChain"
  >,
): NormNode {
  switch (node.kind) {
    case "Binary":
      return Binary.left(node);
    case "Logical":
      return Logical.left(node);
    case "Cond":
      return Cond.test(node);
    case "Assign":
      return Assign.target(node);
    case "Member":
      return Member.object(node);
    case "PrivateMember":
      return PrivateMember.object(node);
    case "Index":
      return Index.object(node);
    case "OptionalChain":
      return OptionalChain.base(node);
  }
}

/** Does this expression's leftmost token open an object literal? */
function startsWithObjectLit(node: NormNode): boolean {
  // A collection declaration's leftmost token is its marker identifier.
  if (CollectionDecl.is(node)) return false;
  const split = splitLeftmostOperand(node);
  if (split !== undefined) return startsWithObjectLit(split);
  switch (node.kind) {
    case "ObjectLit":
    case "AssignObjectPattern":
      return true;
    case "TaggedTemplate":
      return startsWithObjectLit(TaggedTemplate.tag(node));
    case "New":
      return startsWithObjectLit(New.callee(node));
    case "Binary":
    case "Logical":
    case "Cond":
    case "Assign":
    case "Member":
    case "PrivateMember":
    case "Index":
    case "OptionalChain":
      return startsWithObjectLit(leftOperand(node));
    case "Update":
      return Update.fix(node) === "postfix" && startsWithObjectLit(Update.target(node));
    default:
      return false;
  }
}

/** Does this expression's leftmost token open a function expression? */
function startsWithFunctionExpr(node: NormNode): boolean {
  // A collection declaration's leftmost token is its marker identifier.
  if (CollectionDecl.is(node)) return false;
  const split = splitLeftmostOperand(node);
  if (split !== undefined) return startsWithFunctionExpr(split);
  switch (node.kind) {
    case "FunctionExpr":
      return true;
    case "TaggedTemplate":
      return startsWithFunctionExpr(TaggedTemplate.tag(node));
    case "New":
      return startsWithFunctionExpr(New.callee(node));
    case "Binary":
    case "Logical":
    case "Cond":
    case "Assign":
    case "Member":
    case "PrivateMember":
    case "Index":
    case "OptionalChain":
      return startsWithFunctionExpr(leftOperand(node));
    case "Update":
      return Update.fix(node) === "postfix" && startsWithFunctionExpr(Update.target(node));
    default:
      return false;
  }
}

/**
 * Whether `node`, printed as the left operand of `<`, ends in JSX or an `as` type that the `<`
 * would continue: `<b /> < 1` parses a second JSX element and `a as T < 1` type arguments of `T`.
 * A binary operand's own right operand prints last unless grouped (`1 + <b /> < 2`).
 */
function continuedByLessThan(node: NormNode): boolean {
  if (AsExpr.is(node)) return true;
  switch (node.kind) {
    case "Element":
    case "Fragment":
      return true;
    case "Binary": {
      const right = Binary.right(node);
      return prec(right) > BINARY_PREC[Binary.op(node)]! && continuedByLessThan(right);
    }
    default:
      return false;
  }
}

/** A constructor callee cannot contain an ungrouped CallExpression spine. */
function constructorCalleeNeedsGrouping(node: NormNode): boolean {
  // Split kind: CollectionDecl cannot reach here (only a top-level declaration initializer or statement).
  if (Call.is(node)) return true;
  if (NonNull.is(node)) return constructorCalleeNeedsGrouping(NonNull.operand(node));
  if (AsExpr.is(node)) return false;
  switch (node.kind) {
    case "DynamicImport":
      return true;
    case "TaggedTemplate":
      return constructorCalleeNeedsGrouping(TaggedTemplate.tag(node));
    case "Member":
    case "PrivateMember":
    case "Index":
      return constructorCalleeNeedsGrouping(leftOperand(node));
    default:
      return false;
  }
}

/**
 * ECMA-262 line terminators (V8 / Babel source-map columns use these):
 * LF, CR, CRLF as one break, LS (U+2028), PS (U+2029).
 */
/** Whether a UTF-16 code unit is whitespace as `\s` and `trimEnd` define it. */
function isWhitespaceCode(code: number): boolean {
  if (code <= 0x20) return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  if (code < 0xa0) return false;
  return (
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function lineBreakWidth(text: string, i: number): number {
  const c = text.charCodeAt(i);
  if (c === 0x0d) return text.charCodeAt(i + 1) === 0x0a ? 2 : 1;
  if (c === 0x0a || c === 0x2028 || c === 0x2029) return 1;
  return 0;
}

/** UTF-16 length of 1-based `line`, excluding its terminator. */
function lineLengthAt(text: string, line: number): number | undefined {
  if (line < 1) return undefined;
  let current = 1;
  let start = 0;
  for (let i = 0; i < text.length;) {
    const width = lineBreakWidth(text, i);
    if (width === 0) {
      i += 1;
      continue;
    }
    if (current === line) return i - start;
    current += 1;
    i += width;
    start = i;
  }
  return current === line ? text.length - start : undefined;
}

/**
 * Print cursor. Sites are recorded by the same walk that emits text — never
 * recovered by a second parse. Ranges are inclusive at the start, exclusive
 * at the end; `nfIdAt` returns the innermost covering node, or undefined.
 * Line and column are 1-based UTF-16 code units. Non-integer, non-finite,
 * and positions past a line's last code unit + 1 return undefined.
 */
function refuseAuthoredUse(detail: string): never {
  throw new NormalizeError(
    "KST_INTERNAL_FAULT",
    detail,
    { id: "report-system-fault" },
    {
      fault: "system",
    },
  );
}

function formatOccurrencePath(path: readonly number[]): string {
  return path.length === 0 ? "<root>" : path.join(".");
}

/**
 * Detach one decoder-validated absolute provenance row for a declaration print.
 * Both paths use the decoder's canonical `root(.index)*` grammar. Prefix
 * comparison is numeric, so `root.1` can never capture `root.10`.
 */
export function authoredUseMarkerForDeclaration(
  useSiteId: string,
  provenance: SourceUseProvenanceRow,
  file: NormFile,
  declarationNode: NormNode,
  declarationOccurrencePath: string,
): PrintedAuthoredUseMarker {
  if (typeof useSiteId !== "string" || useSiteId.length === 0) {
    return refuseAuthoredUse("authored-use provenance marker is missing useSiteId");
  }
  const validated = validatedSourceUseProjection(provenance, file);
  if (validated === null) {
    return refuseAuthoredUse("authored-use provenance row was not issued by validation");
  }
  if (validated.role !== "call" && validated.role !== "value") {
    return refuseAuthoredUse(
      `authored-use provenance row has role ${JSON.stringify(validated.role)}`,
    );
  }
  if (typeof validated.occurrencePath !== "string") {
    return refuseAuthoredUse("authored-use provenance occurrence path is malformed");
  }
  const absolute = occurrenceIndices(validated.occurrencePath);
  const declaration =
    typeof declarationOccurrencePath === "string"
      ? occurrenceIndices(declarationOccurrencePath)
      : null;
  if (absolute === null || declaration === null) {
    return refuseAuthoredUse("authored-use provenance occurrence path is malformed");
  }
  if (file.nf.kind !== "Module" || declaration.length !== 1) {
    return refuseAuthoredUse(
      `authored-use declaration ${JSON.stringify(declarationOccurrencePath)} is not one top-level module declaration`,
    );
  }
  const resolvedDeclaration = nodeAtOccurrencePath(file.nf, declaration);
  if (resolvedDeclaration !== declarationNode) {
    return refuseAuthoredUse(
      `authored-use declaration ${JSON.stringify(declarationOccurrencePath)} does not resolve to the exact target node`,
    );
  }
  if (
    declaration.length > absolute.length ||
    declaration.some((index, offset) => absolute[offset] !== index)
  ) {
    return refuseAuthoredUse(
      `authored-use provenance path ${JSON.stringify(validated.occurrencePath)} is outside declaration ${JSON.stringify(declarationOccurrencePath)}`,
    );
  }
  return issueAuthoredUseMarker(declarationNode, {
    useSiteId,
    nfOccurrencePath: Object.freeze(absolute.slice(declaration.length)),
    role: validated.role,
  });
}

/** Issue a printer marker for a source occurrence already admitted by its caller. */
export function authoredUseMarkerForProjectedOccurrence(
  useSiteId: string,
  role: AuthoredUseRole,
  nfOccurrencePath: readonly number[],
  projectedDeclarationNode: NormNode,
): PrintedAuthoredUseMarker {
  if (typeof useSiteId !== "string" || useSiteId.length === 0) {
    return refuseAuthoredUse("projected authored-use marker is missing useSiteId");
  }
  if (role !== "call" && role !== "value") {
    return refuseAuthoredUse("projected authored-use marker has an unsupported role");
  }
  if (!nfOccurrencePath.every((index) => Number.isSafeInteger(index) && index >= 0)) {
    return refuseAuthoredUse("projected authored-use marker path is malformed");
  }
  const occurrence = nodeAtOccurrencePath(projectedDeclarationNode, nfOccurrencePath);
  if (
    occurrence === undefined ||
    (role === "call" && !Call.is(occurrence) && !CollectionDecl.is(occurrence)) ||
    (role === "value" && occurrence.kind !== "Ident")
  ) {
    return refuseAuthoredUse("projected authored-use marker lost its exact occurrence");
  }
  return issueAuthoredUseMarker(projectedDeclarationNode, {
    useSiteId,
    nfOccurrencePath: Object.freeze([...nfOccurrencePath]),
    role,
  });
}

function callRoleDetail(node: NormNode, path: string): string | undefined {
  // A collection declaration's callee is its marker identifier, a direct static callee.
  if (ChainCall.is(node) || CollectionDecl.is(node)) return undefined;
  if (!Call.is(node)) {
    return `authored-use role call does not match ${node.kind} at ${path}`;
  }
  const callee: NormNode | undefined = Call.callee(node);
  const directStaticCallee = callee?.kind === "Ident" || callee?.kind === "Member";
  if (!directStaticCallee) {
    return `authored-use role call does not match ${callee?.kind ?? "missing"} callee at ${path}`;
  }
  return undefined;
}

/** The node at a child-index path (structural: every child, type edges included). */
function nodeAtOccurrencePath(root: NormNode, path: readonly number[]): NormNode | undefined {
  let node = root;
  for (const index of path) {
    if (!Number.isInteger(index) || index < 0 || index >= childCount(node)) {
      return undefined;
    }
    node = childAt(node, index);
  }
  return node;
}

interface AuthoredUseMarkerState {
  readonly useSiteId: string;
  readonly path: readonly number[];
  readonly role: AuthoredUseRole;
  consumed: boolean;
}

interface SnapshotAuthoredUseMarker {
  readonly useSiteId: string;
  readonly nfOccurrencePath: readonly number[];
  readonly role: AuthoredUseRole;
}

const ARRAY_ITERATOR = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator)
  ?.value as unknown;
const EMPTY_AUTHORED_USE_MARKERS: readonly SnapshotAuthoredUseMarker[] = Object.freeze([]);

function reflectedOwnDescriptor(
  value: object,
  key: PropertyKey,
  malformedDetail: string,
): PropertyDescriptor | undefined {
  try {
    return Object.getOwnPropertyDescriptor(value, key);
  } catch {
    return refuseAuthoredUse(malformedDetail);
  }
}

function reflectedArrayCheck(value: unknown, malformedDetail: string): value is readonly unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return refuseAuthoredUse(malformedDetail);
  }
}

function reflectedPrototype(value: object, malformedDetail: string): object | null {
  try {
    return Object.getPrototypeOf(value);
  } catch {
    return refuseAuthoredUse(malformedDetail);
  }
}

function ownDataValue(value: object, key: PropertyKey, malformedDetail: string): unknown {
  const descriptor = reflectedOwnDescriptor(value, key, malformedDetail);
  if (descriptor === undefined || !("value" in descriptor)) {
    return refuseAuthoredUse(malformedDetail);
  }
  return descriptor.value;
}

/** Exact expanded occurrence count of the declaration the markers select (structural walk). */
function declarationOccurrenceCount(declaration: NormNode): number {
  const pending: NormNode[] = [declaration];
  let count = 0;
  while (pending.length > 0) {
    const node = pending.pop()!;
    count += 1;
    if (!Number.isSafeInteger(count)) {
      return refuseAuthoredUse("authored-use declaration occurrence count is malformed");
    }
    for (let index = childCount(node) - 1; index >= 0; index -= 1) {
      pending.push(childAt(node, index));
    }
  }
  return count;
}

/**
 * Authenticate and detach a caller-owned marker roster in one indexed pass.
 * The public roster must be a canonical dense Array with the intrinsic
 * iterator, but iteration is never delegated to it. Only this frozen snapshot
 * crosses into PrintSink, so a caller cannot present one roster to validation
 * and another to emission.
 */
function snapshotAuthoredUseMarkersCore(
  declaration: NormNode,
  markers: readonly PrintedAuthoredUseMarker[],
): readonly SnapshotAuthoredUseMarker[] {
  const malformedRoster = "authored-use marker roster is malformed";
  const iteratorDescriptor = reflectedOwnDescriptor(
    Array.prototype,
    Symbol.iterator,
    malformedRoster,
  );
  if (
    !reflectedArrayCheck(markers, malformedRoster) ||
    reflectedPrototype(markers, malformedRoster) !== Array.prototype ||
    reflectedOwnDescriptor(markers, Symbol.iterator, malformedRoster) !== undefined ||
    iteratorDescriptor === undefined ||
    !("value" in iteratorDescriptor) ||
    iteratorDescriptor.value !== ARRAY_ITERATOR
  ) {
    return refuseAuthoredUse(malformedRoster);
  }
  const rawMarkerCount = ownDataValue(markers, "length", malformedRoster);
  let maximumMarkerCount: number;
  try {
    maximumMarkerCount = declarationOccurrenceCount(declaration);
  } catch (error) {
    if (error instanceof NormalizeError) throw error;
    return refuseAuthoredUse(malformedRoster);
  }
  if (
    typeof rawMarkerCount !== "number" ||
    !Number.isSafeInteger(rawMarkerCount) ||
    rawMarkerCount < 0 ||
    rawMarkerCount > maximumMarkerCount
  ) {
    return refuseAuthoredUse(malformedRoster);
  }
  const markerCount = rawMarkerCount;
  const snapshot: SnapshotAuthoredUseMarker[] = [];
  const seenSiteIds = new Set<string>();
  const seenPaths = new Set<string>();
  for (let markerIndex = 0; markerIndex < markerCount; markerIndex += 1) {
    const candidate = ownDataValue(markers, markerIndex, malformedRoster);
    if (
      candidate === null ||
      typeof candidate !== "object" ||
      authoredUseMarkerDeclaration(candidate) !== declaration
    ) {
      return refuseAuthoredUse(
        "authored-use marker was not issued for the exact printed declaration",
      );
    }
    const marker = candidate as object;
    const malformedMarker = "authored-use marker is malformed";
    const useSiteId = ownDataValue(marker, "useSiteId", malformedMarker);
    const role = ownDataValue(marker, "role", malformedMarker);
    const rawPath = ownDataValue(marker, "nfOccurrencePath", malformedMarker);
    if (typeof useSiteId !== "string" || useSiteId.length === 0) {
      return refuseAuthoredUse("authored-use marker is missing useSiteId");
    }
    if (role !== "call" && role !== "value") {
      return refuseAuthoredUse(
        `authored-use marker ${JSON.stringify(useSiteId)} has role ${JSON.stringify(role)}`,
      );
    }
    const malformedPath = `authored-use marker ${JSON.stringify(useSiteId)} has a malformed occurrence path`;
    if (!reflectedArrayCheck(rawPath, malformedPath)) {
      return refuseAuthoredUse(malformedPath);
    }
    const rawPathLength = ownDataValue(rawPath, "length", malformedPath);
    if (
      typeof rawPathLength !== "number" ||
      !Number.isSafeInteger(rawPathLength) ||
      rawPathLength < 0 ||
      rawPathLength > MAX_NF_DEPTH
    ) {
      return refuseAuthoredUse(malformedPath);
    }
    const pathLength = rawPathLength;
    const path: number[] = [];
    let target = declaration;
    for (let offset = 0; offset < pathLength; offset += 1) {
      const index = ownDataValue(rawPath, offset, malformedPath);
      if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
        return refuseAuthoredUse(malformedPath);
      }
      try {
        path.push(index);
      } catch {
        return refuseAuthoredUse(malformedPath);
      }
      const child = index < childCount(target) ? childAt(target, index) : undefined;
      if (child === undefined) {
        return refuseAuthoredUse(`authored-use path ${formatOccurrencePath(path)} does not exist`);
      }
      target = child;
    }
    if (seenSiteIds.has(useSiteId)) {
      return refuseAuthoredUse(`duplicate authored-use site ${JSON.stringify(useSiteId)}`);
    }
    seenSiteIds.add(useSiteId);
    const pathKey = formatOccurrencePath(path);
    if (seenPaths.has(pathKey)) {
      return refuseAuthoredUse(`two authored-use markers on one occurrence ${pathKey}`);
    }
    seenPaths.add(pathKey);
    try {
      snapshot.push(
        Object.freeze({
          useSiteId,
          nfOccurrencePath: Object.freeze(path),
          role,
        }),
      );
    } catch {
      return refuseAuthoredUse(malformedRoster);
    }
  }
  return Object.freeze(snapshot);
}

function snapshotAuthoredUseMarkers(
  declaration: NormNode,
  markers: readonly PrintedAuthoredUseMarker[],
): readonly SnapshotAuthoredUseMarker[] {
  try {
    return snapshotAuthoredUseMarkersCore(declaration, markers);
  } catch (error) {
    if (error instanceof NormalizeError) throw error;
    return refuseAuthoredUse("authored-use marker roster is malformed");
  }
}

class PrintSink {
  /** The text written so far, and its last write. */
  private out = "";
  private lastChunk = "";
  /** The last character written that is not whitespace. */
  private lastVisible: string | undefined;
  private written = 0;
  private line = 1;
  private column = 1;
  private readonly occurrencePath: number[] = [];
  /**
   * The site path (`root.0.3`) and the comment path of each prefix of `occurrencePath`, by depth.
   * A path is formed when first read, since many entered paths are never read (comment paths
   * without comments); the entries from `occurrenceTextsFormed` and `commentPathsFormed` on are stale.
   */
  private readonly occurrenceTexts: string[] = ["root"];
  private occurrenceTextsFormed = 1;
  private readonly commentPaths: string[] = ["root"];
  private commentPathsFormed = 1;
  private codeEndOffset = 0;
  private codeEndLine = 1;
  private codeEndColumn = 1;
  /**
   * Each run of output since a code end that holds a comment, with the first code after it. A
   * span starts at code, as normalization reads it: a start taken in such a run, before a child's
   * leading comment, moves to that code (`codeStart`).
   */
  private readonly commentGaps: { readonly from: number; readonly code: Position }[] = [];
  private commentSinceCode = false;
  private readonly authoredUseByPath = new Map<string, AuthoredUseMarkerState>();
  private readonly authoredUses: PrintedAuthoredUseRecord[] = [];
  private readonly authoredUseByStart = new Map<string, PrintedAuthoredUseRecord>();
  private readonly authoredUseBySpan = new Map<string, PrintedAuthoredUseRecord>();
  /**
   * True when the previous write ended on CR; a leading LF is the same break.
   * Defensive: no printed output can currently carry a raw CR — a StrLit escapes
   * it at print, a break-free template folds to a StrLit at normalize, and JSX
   * text collapses it to a space at normalize. `element-bijection.test.ts` pins
   * that reachability claim, so if any of those three stops holding, this branch
   * goes live and that test names it.
   */
  private skipLF = false;
  /** Line feeds at the end of the text written so far. */
  private trailingLineFeeds = 0;
  private readonly sites: SiteSpan[] = [];
  /** The name tokens written, in write order, when a caller reads them. */
  private readonly names: PrintedNameSpan[] = [];
  /** Whether a caller reads the name tokens: `printModule`'s `onNameSpans`, or a focused unit. */
  recordsNames = false;
  /** Offsets of each `}` that continues a template literal or template literal type. */
  readonly templateContinuations: number[] = [];
  /** The marker comments written from NF metadata, for comment attachment of the printed text. */
  readonly markers: { start: number; end: number }[] = [];
  private readonly propContexts: PropPrintCtx[] = [];
  private readonly propShadowCounts = new Map<string, number>();
  private clientCallablesAllowed = false;
  private callableValueDepth = 0;
  private entityMarkerNames: EntityMarkerNames | undefined;
  private focus:
    | {
        readonly path: string;
        readonly pad: string;
        start: number;
        end: number;
        firstSite: number;
        siteEnd: number;
      }
    | undefined;

  private lineCommentPending = false;
  // Restricted grammar boundaries end at the first code token. Comment writes
  // do not count as code, even when their spelling contains non-whitespace.
  private restrictedCommentLeading = false;
  private commentWriteDepth = 0;
  private trailingCommentLineBreak: SourceCommentRowV1 | undefined;
  private lineIndent = "";
  private inIndent = true;
  readonly comments?: PrintedCommentsV1;
  private commentSinkView: CommentPrintSinkV1 | undefined;
  private typeSinkView: TypePrintSink | undefined;
  /** The comment printer's view of this sink, formed on first use: most prints carry no comments. */
  get commentSink(): CommentPrintSinkV1 {
    if (this.commentSinkView !== undefined) return this.commentSinkView;
    const owner = this;
    this.commentSinkView = {
      get offset() {
        return owner.offset;
      },
      get indent() {
        return owner.lineIndent;
      },
      get endsWithSpace() {
        return /[ \t]$/.test(owner.lastChunk);
      },
      get endsWithBlankLine() {
        return owner.endsWithBlankLine;
      },
      get opensScope() {
        return owner.lastVisible === undefined || owner.lastVisible === "{";
      },
      checkLineBreak(row, addsLineBreak) {
        if (!addsLineBreak) return;
        if (owner.restrictedCommentLeading) owner.comments!.refuse(row, "unsupported-placement");
        owner.trailingCommentLineBreak = row;
      },
      write(text) {
        owner.commentWriteDepth += 1;
        try {
          owner.write(text);
        } finally {
          owner.commentWriteDepth -= 1;
        }
      },
      requireLineBreak() {
        owner.lineCommentPending = true;
      },
    };
    return this.commentSinkView;
  }
  /** The type printer's view of this sink: type nodes are sites and comment owners like any node. */
  get typeSink(): TypePrintSink {
    if (this.typeSinkView !== undefined) return this.typeSinkView;
    // The type printer brackets its calls instead of passing callbacks (`TypePrintSink`): the
    // starts of open type nodes (line, column and offset, three entries a node) and the line-break
    // state saved by `sameLineOpen` stack here.
    const typeStarts: number[] = [];
    const sameLineSaved: (SourceCommentRowV1 | undefined)[] = [];
    this.typeSinkView = {
      write: (text) => this.write(text),
      writeName: (text, atom) => this.writeName(text, atom),
      enter: (index) => this.push(index),
      exit: () => this.pop(),
      open: (node, grouped) => {
        // Open type nodes count a node's depth below its type edge, as lowering does (from 0 there):
        // lowering refuses a type past `MAX_NF_DEPTH`, and a leaf may sit one below. Only a tree
        // that lowering did not build (decoded, or a raw NF operand) stops here.
        if (typeStarts.length > 3 * (MAX_NF_DEPTH + 1)) failDepth();
        this.observe(node, true);
        if (grouped) this.write("(");
        typeStarts.push(this.line, this.column, this.written);
      },
      close: (node, grouped) => {
        const offset = typeStarts.pop()!;
        const column = typeStarts.pop()!;
        this.recordAt(node, typeStarts.pop()!, column, offset);
        if (grouped) this.write(")");
      },
      sameLineOpen: () => {
        sameLineSaved.push(this.trailingCommentLineBreak);
        this.trailingCommentLineBreak = undefined;
      },
      sameLineClose: () => {
        if (this.trailingCommentLineBreak !== undefined)
          this.comments!.refuse(this.trailingCommentLineBreak, "unsupported-placement");
        this.trailingCommentLineBreak = sameLineSaved.pop();
      },
      inline: (anchor) => this.inlineComments(anchor),
      hasTrailingComment: () => this.comments?.hasAfter(this.path) ?? false,
      continueTemplate: () => {
        this.templateContinuations.push(this.offset);
      },
      importSpecifier: (target) => this.importSpecifier(target),
    };
    return this.typeSinkView;
  }
  /** How an import target is spelled in the printed module. */
  importSpecifier: ImportSpecifierSpelling = packageImportSpecifier;
  /**
   * The printed module carries the module `"use server"` directive: its exported server
   * functions print without their own directive.
   */
  serverModule = false;

  constructor(
    markers: readonly SnapshotAuthoredUseMarker[] = EMPTY_AUTHORED_USE_MARKERS,
    commentBasis?: { readonly source: string; readonly table: SourceCommentTableV1 },
  ) {
    this.comments =
      commentBasis === undefined || commentBasis.table.rows.length === 0
        ? undefined
        : new PrintedCommentsV1(commentBasis.table, commentBasis.source);
    const seenSiteIds = new Set<string>();
    for (let markerIndex = 0; markerIndex < markers.length; markerIndex += 1) {
      const marker = markers[markerIndex]!;
      const { useSiteId, role, nfOccurrencePath: path } = marker;
      if (seenSiteIds.has(useSiteId)) {
        return refuseAuthoredUse(`duplicate authored-use site ${JSON.stringify(useSiteId)}`);
      }
      seenSiteIds.add(useSiteId);
      const key = formatOccurrencePath(path);
      if (this.authoredUseByPath.has(key)) {
        return refuseAuthoredUse(`two authored-use markers on one occurrence ${key}`);
      }
      this.authoredUseByPath.set(key, {
        useSiteId,
        path,
        role,
        consumed: false,
      });
    }
  }

  get inComponentContext(): boolean {
    return this.propContexts.length > 0 || this.callableValueDepth > 0;
  }

  /** A top-level client statement is client code throughout: its JSX prints as component values. */
  withTopLevel(node: NormNode, emit: () => void): void {
    const saved = this.clientCallablesAllowed;
    const client = ambientAuthorityPolicyForTop(node) === "compiled-client-open";
    this.clientCallablesAllowed = client;
    if (client) this.callableValueDepth += 1;
    try {
      emit();
    } finally {
      if (client) this.callableValueDepth -= 1;
      this.clientCallablesAllowed = saved;
    }
  }

  withClientCallableValues(emit: () => void): void {
    if (!this.clientCallablesAllowed) {
      emit();
      return;
    }
    this.callableValueDepth += 1;
    try {
      emit();
    } finally {
      this.callableValueDepth -= 1;
    }
  }

  withEntityMarkerNames(names: EntityMarkerNames, emit: () => void): void {
    const saved = this.entityMarkerNames;
    this.entityMarkerNames = names;
    try {
      emit();
    } finally {
      this.entityMarkerNames = saved;
    }
  }

  entityMarkerName(name: "collection" | "get"): string | undefined {
    return this.entityMarkerNames?.[name];
  }

  withPropContext(context: PropPrintCtx, emit: () => void): void {
    this.propContexts.push(context);
    try {
      emit();
    } finally {
      this.propContexts.pop();
    }
  }

  withPropShadows(names: Iterable<string>, emit: () => void): void {
    const pushed: string[] = [];
    for (const name of names) {
      this.propShadowCounts.set(name, (this.propShadowCounts.get(name) ?? 0) + 1);
      pushed.push(name);
    }
    try {
      emit();
    } finally {
      for (const name of pushed) {
        const count = this.propShadowCounts.get(name)! - 1;
        if (count === 0) this.propShadowCounts.delete(name);
        else this.propShadowCounts.set(name, count);
      }
    }
  }

  /**
   * The spelling of a prop-path read: an annotated definition's `<local>.<root><tail>`, whose root
   * token is the read's name token, or a destructured definition's `<local><tail>`.
   */
  propReadSpelling(
    root: string,
    tail: string,
  ): { readonly local: string; readonly root?: string; readonly tail: string } | undefined {
    for (let index = this.propContexts.length - 1; index >= 0; index -= 1) {
      const context = this.propContexts[index]!;
      const local = context.annotated ? context.annotatedLocal : context.localOf(root);
      if (local === undefined) continue;
      if (this.propShadowCounts.has(local)) {
        return refuseAuthoredUse(`cannot print prop-path read rooted at shadowed local ${local}`);
      }
      return context.annotated ? { local: `${local}.`, root, tail } : { local, tail };
    }
    return undefined;
  }

  enter(index: number, emit: () => void): void {
    this.push(index);
    try {
      emit();
    } finally {
      this.pop();
    }
  }

  /**
   * `enter` for a unit: a statement of a statement list, a JSX content child, an array element or an
   * object literal member.
   * `emit` receives the unit's indent, which is `pad` except for the unit `focusUnit` named: that
   * one prints at its own indent, and the sink keeps the window it was written in.
   */
  enterUnit(index: number, pad: string, emit: (pad: string) => void): void {
    this.push(index);
    try {
      const focus = this.focus;
      if (focus === undefined || focus.start >= 0 || focus.path !== this.occurrenceText) {
        emit(pad);
        return;
      }
      focus.start = this.written;
      focus.firstSite = this.sites.length;
      emit(focus.pad);
      focus.end = this.written;
      focus.siteEnd = this.sites.length;
    } finally {
      this.pop();
    }
  }

  /** Name the unit at site path `path` (`root.3.1`) and the indent it prints at. */
  focusUnit(path: string, pad: string): void {
    this.focus = { path, pad, start: -1, end: -1, firstSite: 0, siteEnd: 0 };
  }

  /** The focused unit's text and its nodes' spans in that text; undefined when the walk met no unit there. */
  focusedUnit(): PrintedModuleUnit | undefined {
    const focus = this.focus;
    if (focus === undefined || focus.end < 0) return undefined;
    return {
      text: this.out.slice(focus.start, focus.end),
      occurrenceSpans: Object.freeze(
        this.sites
          .slice(focus.firstSite, focus.siteEnd)
          .map(({ occurrencePath, startOffset, endOffset, id }) =>
            Object.freeze({
              occurrencePath,
              startOffset: startOffset - focus.start,
              endOffset: endOffset - focus.start,
              id,
            }),
          ),
      ),
      nameSpans: Object.freeze(
        this.names
          .filter((name) => name.start >= focus.start && name.end <= focus.end)
          .map((name) =>
            Object.freeze({
              ...name,
              start: name.start - focus.start,
              end: name.end - focus.start,
            }),
          ),
      ),
    };
  }

  /**
   * Write `text`, the spelling of atom `atom` of the node at the current path, and record its
   * token (`role` for a second token of the atom).
   */
  writeName(text: string, atom: number, role?: "closing" | "export"): void {
    this.write(text);
    if (this.recordsNames) this.recordName(this.occurrenceText, text, atom, role);
  }

  /** Record the text just written, `text`, as a name token of the node at site path `occurrencePath`. */
  recordName(
    occurrencePath: string,
    text: string,
    atom: number,
    role?: "closing" | "export",
  ): void {
    if (!this.recordsNames) return;
    if (this.out.slice(this.written - text.length) !== text)
      throw new Error("printer: a name token is not the text just written");
    this.names.push(
      Object.freeze({
        occurrencePath,
        atom,
        ...(role === undefined ? {} : { role }),
        start: this.written - text.length,
        end: this.written,
      }),
    );
  }

  nameSpans(): readonly PrintedNameSpan[] {
    return Object.freeze([...this.names]);
  }

  /** Enter child `index` until the matching `pop`: `enter` without a callback. */
  private push(index: number): void {
    this.occurrencePath.push(index);
  }

  private pop(): void {
    this.occurrencePath.pop();
    // The paths at the new depth and above it stay formed; the next `push` may change deeper ones.
    const formed = this.occurrencePath.length + 1;
    if (this.occurrenceTextsFormed > formed) this.occurrenceTextsFormed = formed;
    if (this.commentPathsFormed > formed) this.commentPathsFormed = formed;
  }

  /** The current site path (`root.0.3`). */
  get sitePath(): string {
    return this.occurrenceText;
  }

  /** `occurrencePath` as a site path (`root.0.3`). */
  private get occurrenceText(): string {
    const path = this.occurrencePath;
    const texts = this.occurrenceTexts;
    for (let depth = this.occurrenceTextsFormed; depth <= path.length; depth += 1) {
      texts[depth] = `${texts[depth - 1]}.${path[depth - 1]}`;
    }
    this.occurrenceTextsFormed = path.length + 1;
    return texts[path.length]!;
  }

  private markerHere(): AuthoredUseMarkerState | undefined {
    // Most prints carry no markers; skip forming the key.
    if (this.authoredUseByPath.size === 0) return undefined;
    return this.authoredUseByPath.get(formatOccurrencePath(this.occurrencePath));
  }

  observe(node: NormNode, inlineBlockComments = false): void {
    this.comments?.before(this.path, "", this.commentSink, inlineBlockComments);
    const marker = this.markerHere();
    if (marker === undefined) return;
    const path = formatOccurrencePath(this.occurrencePath);
    if (marker.role === "call") {
      const detail = callRoleDetail(node, path);
      if (detail !== undefined) return refuseAuthoredUse(detail);
      return;
    }
    if (marker.role === "value" && node.kind !== "Ident") {
      return refuseAuthoredUse(`authored-use role value does not match ${node.kind} at ${path}`);
    }
  }

  /** The comments before the node at the current path, without observing it. */
  commentsBefore(): void {
    this.comments?.before(this.path, "", this.commentSink);
  }

  takeCallMarker(): AuthoredUseMarkerState | undefined {
    const marker = this.markerHere();
    return marker?.role === "call" ? marker : undefined;
  }

  recordValueHere(start: Position): void {
    const marker = this.markerHere();
    if (marker === undefined || marker.role !== "value") return;
    this.consumeMarker(marker, start);
  }

  consumeMarker(marker: AuthoredUseMarkerState, from: Position): void {
    const start = this.codeStart(from);
    if (marker.consumed) {
      return refuseAuthoredUse(`duplicate authored-use site ${JSON.stringify(marker.useSiteId)}`);
    }
    const record: PrintedAuthoredUseRecord = Object.freeze({
      useSiteId: marker.useSiteId,
      role: marker.role,
      startLine: start.line,
      startColumn: start.column,
      endLine: this.line,
      endColumn: this.column,
    });
    const startKey = `${record.startLine}:${record.startColumn}`;
    const spanKey = `${startKey}-${record.endLine}:${record.endColumn}`;
    const sameSpan = this.authoredUseBySpan.get(spanKey);
    if (sameSpan !== undefined) {
      return refuseAuthoredUse(
        `authored-use printed span ${spanKey} is claimed by both ${JSON.stringify(sameSpan.useSiteId)} and ${JSON.stringify(record.useSiteId)}`,
      );
    }
    const sameStart = this.authoredUseByStart.get(startKey);
    if (sameStart !== undefined) {
      return refuseAuthoredUse(
        `authored-use printed start ${startKey} is claimed by both ${JSON.stringify(sameStart.useSiteId)} and ${JSON.stringify(record.useSiteId)}`,
      );
    }
    marker.consumed = true;
    this.authoredUseByStart.set(startKey, record);
    this.authoredUseBySpan.set(spanKey, record);
    this.authoredUses.push(record);
  }

  writeIdent(
    node: NormNodeOf<"Ident">,
    position: "value" | "binding" = "value",
    printedName = Ident.name(node),
  ): void {
    this.observe(node);
    if (position === "binding") {
      const marker = this.markerHere();
      if (marker?.role === "value") {
        return refuseAuthoredUse(
          `authored-use role value does not match binding Ident at ${formatOccurrencePath(this.occurrencePath)}`,
        );
      }
    }
    const start = this.mark();
    this.write(printedName);
    if (position === "value") this.recordValueHere(start);
  }

  finishAuthoredUses(root: NormNode): void {
    for (const marker of this.authoredUseByPath.values()) {
      if (marker.consumed) continue;
      const node = nodeAtOccurrencePath(root, marker.path);
      if (node === undefined) {
        return refuseAuthoredUse(
          `authored-use path ${formatOccurrencePath(marker.path)} does not exist`,
        );
      }
      const path = formatOccurrencePath(marker.path);
      if (marker.role === "call") {
        const detail = callRoleDetail(node, path);
        if (detail !== undefined) return refuseAuthoredUse(detail);
      } else if (node.kind !== "Ident") {
        return refuseAuthoredUse(`authored-use role value does not match ${node.kind} at ${path}`);
      }
      return refuseAuthoredUse(
        `authored-use marker ${JSON.stringify(marker.useSiteId)} was not recorded`,
      );
    }
  }

  /** The comment path: the site path. */
  get path(): string {
    const path = this.occurrencePath;
    const paths = this.commentPaths;
    for (let depth = this.commentPathsFormed; depth <= path.length; depth += 1) {
      paths[depth] = `${paths[depth - 1]}.${path[depth - 1]!}`;
    }
    this.commentPathsFormed = path.length + 1;
    return paths[path.length]!;
  }
  /** The length of the text written so far. */
  get offset(): number {
    return this.written;
  }
  /** Whether the text written so far ends with an empty line. */
  get endsWithBlankLine(): boolean {
    return this.trailingLineFeeds >= 2;
  }
  withoutLeadingCommentLineBreak(emit: () => void): void {
    const saved = this.restrictedCommentLeading;
    this.restrictedCommentLeading = true;
    try {
      emit();
    } finally {
      this.restrictedCommentLeading = saved;
    }
  }
  withoutTrailingCommentLineBreak(emit: () => void): void {
    const saved = this.trailingCommentLineBreak;
    this.trailingCommentLineBreak = undefined;
    try {
      emit();
      if (this.trailingCommentLineBreak !== undefined)
        this.comments!.refuse(this.trailingCommentLineBreak, "unsupported-placement");
    } finally {
      this.trailingCommentLineBreak = saved;
    }
  }
  inlineComments(anchor: string): void {
    this.comments?.inline(this.path, anchor, this.commentSink);
  }
  write(text: string): void {
    if (text.length === 0) return;
    if (this.lineCommentPending) {
      this.lineCommentPending = false;
      const first = text.charCodeAt(0);
      if (first !== 0x0a && first !== 0x0d) {
        this.write("\n");
        // The separator's own space would start the new line (`// c\n = 1`).
        text = text.replace(/^[ \t]+/u, "");
        if (text.length === 0) return;
      }
    }
    // One pass: the cursor, the last character that is not whitespace (`\S`, which decides whether
    // this writes code), and where the last line of `text` starts (after its last CR or LF).
    const length = text.length;
    let line = this.line;
    let column = this.column;
    let visibleIndex = -1;
    let firstVisible: Position | undefined;
    let lineStart = -1;
    let index = 0;
    if (this.skipLF) {
      this.skipLF = false;
      if (text.charCodeAt(0) === 0x0a) {
        index = 1;
        lineStart = 1;
      }
    }
    for (; index < length; index += 1) {
      const code = text.charCodeAt(index);
      if (code > 0x20 && code < 0xa0) {
        firstVisible ??= { line, column, offset: this.written + index };
        column += 1;
        visibleIndex = index;
      } else if (code === 0x0a) {
        line += 1;
        column = 1;
        lineStart = index + 1;
      } else if (code === 0x0d) {
        line += 1;
        column = 1;
        if (index + 1 === length) this.skipLF = true;
        else if (text.charCodeAt(index + 1) === 0x0a) index += 1;
        lineStart = index + 1;
      } else if (code === 0x2028 || code === 0x2029) {
        line += 1;
        column = 1;
      } else {
        if (!isWhitespaceCode(code)) {
          firstVisible ??= { line, column, offset: this.written + index };
          visibleIndex = index;
        }
        column += 1;
      }
    }
    // The indent of the current line: its leading spaces and tabs, which may span writes.
    if (lineStart >= 0 || this.inIndent) {
      const from = lineStart >= 0 ? lineStart : 0;
      let end = from;
      while (end < length) {
        const code = text.charCodeAt(end);
        if (code !== 0x20 && code !== 0x09) break;
        end += 1;
      }
      const indent = text.slice(from, end);
      this.lineIndent = lineStart >= 0 ? indent : this.lineIndent + indent;
      this.inIndent = end === length;
    }
    this.out += text;
    this.lastChunk = text;
    let feeds = 0;
    while (feeds < length && text.charCodeAt(length - 1 - feeds) === 0x0a) feeds += 1;
    this.trailingLineFeeds = feeds === length ? this.trailingLineFeeds + feeds : feeds;
    this.written += length;
    this.line = line;
    this.column = column;
    if (visibleIndex >= 0) {
      this.lastVisible = text[visibleIndex];
      if (this.commentWriteDepth > 0) this.commentSinceCode = true;
      else {
        if (this.commentSinceCode) {
          this.commentSinceCode = false;
          this.commentGaps.push({ from: this.codeEndOffset, code: firstVisible! });
        }
        this.restrictedCommentLeading = false;
        this.trailingCommentLineBreak = undefined;
        this.codeEndOffset = this.written;
        this.codeEndLine = line;
        this.codeEndColumn = column;
      }
    }
  }

  mark(): Position {
    return { line: this.line, column: this.column, offset: this.offset };
  }

  /** `start`, or the first code after it when only whitespace and comments lie between them. */
  private codeStart(start: Position): Position {
    const gaps = this.commentGaps;
    let low = 0;
    let high = gaps.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (gaps[middle]!.from <= start.offset) low = middle + 1;
      else high = middle;
    }
    const gap = gaps[low - 1];
    return gap !== undefined && start.offset < gap.code.offset ? gap.code : start;
  }

  /** `end`: a code end taken earlier with `mark`, when the span stops before the last code written. */
  record(node: NormNode, start: Position, end?: Position): void {
    this.recordAt(node, start.line, start.column, start.offset, end);
  }

  /** `record` from a start held as numbers. */
  private recordAt(
    node: NormNode,
    startLine: number,
    startColumn: number,
    startOffset: number,
    end?: Position,
  ): void {
    // A last child's trailing comment is outside both that child and its parent.
    // Code and comment writes share the cursor, but only code advances this end.
    const endOffset = end?.offset ?? this.codeEndOffset;
    const code = this.codeStart({ line: startLine, column: startColumn, offset: startOffset });
    const { line, column, offset } =
      code.offset <= endOffset
        ? code
        : { line: startLine, column: startColumn, offset: startOffset };
    const empty = endOffset < offset;
    this.sites.push({
      id: node.id,
      occurrencePath: this.occurrenceText,
      startOffset: offset,
      endOffset: empty ? offset : endOffset,
      startLine: line,
      startCol: column,
      endLine: empty ? line : (end?.line ?? this.codeEndLine),
      endCol: empty ? column : (end?.column ?? this.codeEndColumn),
    });
    this.comments?.after(this.path, this.commentSink);
  }

  withNode(node: NormNode, emit: () => void): void {
    this.observe(node);
    const start = this.mark();
    emit();
    this.record(node, start);
  }

  get text(): string {
    return this.out;
  }

  occurrenceSpans(): readonly PrintedOccurrenceSpan[] {
    return Object.freeze(
      this.sites.map(({ occurrencePath, startOffset, endOffset, id }) =>
        Object.freeze({ occurrencePath, startOffset, endOffset, id }),
      ),
    );
  }

  nfIdAt(line: number, column: number): string | undefined {
    if (!Number.isInteger(line) || !Number.isInteger(column)) return undefined;
    if (line < 1 || column < 1) return undefined;
    const lineLen = lineLengthAt(this.text, line);
    if (lineLen === undefined || column > lineLen + 1) return undefined;
    let best: SiteSpan | undefined;
    for (const site of this.sites) {
      if (!siteContains(site, line, column)) continue;
      if (best === undefined || siteIsTighter(site, best)) best = site;
    }
    return best?.id;
  }

  /**
   * One record per distinct start: the tightest site that starts there, and
   * of equal spans the earlier (child) site. Exact-start consumers read only
   * this list, so it is the one owner of that rule.
   */
  nfIdRecords(): readonly PrintedNfIdRecord[] {
    const best = new Map<string, SiteSpan>();
    for (const site of this.sites) {
      const key = `${site.startLine}:${site.startCol}`;
      const prior = best.get(key);
      if (prior === undefined || siteIsTighter(site, prior)) best.set(key, site);
    }
    return Object.freeze(
      [...best.values()]
        .sort((a, b) => a.startLine - b.startLine || a.startCol - b.startCol)
        .map((site) =>
          Object.freeze({ id: site.id, startLine: site.startLine, startColumn: site.startCol }),
        ),
    );
  }

  authoredUseRecordAt(line: number, column: number): PrintedAuthoredUseRecord | undefined {
    if (!Number.isInteger(line) || !Number.isInteger(column)) return undefined;
    if (line < 1 || column < 1) return undefined;
    return this.authoredUseByStart.get(`${line}:${column}`);
  }

  authoredUseRecords(): readonly PrintedAuthoredUseRecord[] {
    return Object.freeze([...this.authoredUses]);
  }
}

interface Position {
  readonly line: number;
  readonly column: number;
  readonly offset: number;
}

interface PositionSpan {
  readonly startLine: number;
  readonly startCol: number;
  readonly endLine: number;
  readonly endCol: number;
}

interface SiteSpan extends PositionSpan {
  readonly id: string;
  readonly occurrencePath: string;
  readonly startOffset: number;
  readonly endOffset: number;
}

export type { PrintedOccurrenceSpan } from "@karst/atlas";

/**
 * A name token the printer wrote: `[start, end)` spells atom
 * `atom` of the node at site path `occurrencePath` (`root.0.3`).
 */
export interface PrintedNameSpan {
  readonly occurrencePath: string;
  readonly atom: number;
  readonly role?: "closing" | "export";
  readonly start: number;
  readonly end: number;
}

const posAtMost = (aLine: number, aCol: number, bLine: number, bCol: number): boolean =>
  aLine < bLine || (aLine === bLine && aCol <= bCol);

function siteContains(site: PositionSpan, line: number, column: number): boolean {
  if (site.startLine === site.endLine && site.startCol === site.endCol) return false;
  if (line < site.startLine || line > site.endLine) return false;
  if (line === site.startLine && column < site.startCol) return false;
  if (line === site.endLine && column >= site.endCol) return false;
  return true;
}

/** True when `a` is strictly inside `b`. Equal spans keep the earlier (child) site. */
function siteIsTighter(a: PositionSpan, b: PositionSpan): boolean {
  const aInsideB =
    posAtMost(b.startLine, b.startCol, a.startLine, a.startCol) &&
    posAtMost(a.endLine, a.endCol, b.endLine, b.endCol);
  const bInsideA =
    posAtMost(a.startLine, a.startCol, b.startLine, b.startCol) &&
    posAtMost(b.endLine, b.endCol, a.endLine, a.endCol);
  return aInsideB && !bInsideA;
}

function expr(node: NormNode, minPrec: number, d: number, sink: PrintSink): void {
  if (d > MAX_NF_DEPTH) return failDepth();
  sink.observe(node);
  const grouped = prec(node) < minPrec;
  if (grouped) sink.write("(");
  chainSegmentCommentsBefore(node, sink);
  const start = sink.mark();
  exprInner(node, d, sink);
  sink.record(node, start);
  if (grouped) sink.write(")");
}

/** Span `node` and emit via exprInner, skipping precedence wrapping. */
function exprRaw(node: NormNode, d: number, sink: PrintSink): void {
  sink.observe(node);
  chainSegmentCommentsBefore(node, sink);
  const start = sink.mark();
  exprInner(node, d, sink);
  sink.record(node, start);
}

/**
 * An index or call segment's span starts where its chain does, so normalization anchors a comment
 * before a parenthesized base to that segment. Its comments print at the chain start, ahead of
 * the base; a member segment's span is its name, and its comments print with it.
 */
function chainSegmentCommentsBefore(node: NormNode, sink: PrintSink): void {
  if (!OptionalChain.is(node)) return;
  for (let i = 0; i < childCount(node); i += 1) {
    if (i === OptionalChain.slots.base) continue;
    const segment = childAt(node, i);
    if (ChainIndex.is(segment) || ChainCall.is(segment)) sink.enter(i, () => sink.commentsBefore());
  }
}

function optionalChain(node: NormNodeOf<"OptionalChain">, d: number, sink: PrintSink): void {
  const base: NormNode | undefined = OptionalChain.base(node);
  if (base === undefined) throw new Error("printer: OptionalChain has no base");
  const dd = d + 1;
  const chainPrefixStart = sink.mark();
  sink.enter(OptionalChain.slots.base, () => {
    // These bases print as TS PropertyAccess / ElementAccess / Call nodes that
    // the optional-chain normalizer would otherwise absorb as continuous
    // segments. Their presence as the base therefore proves source parentheses
    // terminated the preceding postfix run. DynamicImport is distinct NF but
    // prints as a CallExpression and needs the same protection.
    // Split kind: CollectionDecl cannot reach here (only a top-level declaration initializer or statement).
    // A non-null assertion on such a base is absorbed with it (`a.b!?.c` is one chain), and so is
    // a prop read spelled as a member access (`props.title?.c`, `title.key?.c`).
    let inner: NormNode = base;
    while (NonNull.is(inner)) inner = NonNull.operand(inner);
    const groupedPostfixBase =
      inner.kind === "Member" ||
      inner.kind === "Index" ||
      Call.is(inner) ||
      inner.kind === "DynamicImport" ||
      (PropRead.is(inner) &&
        (PropRead.path(inner).length > 0 ||
          sink.propReadSpelling(PropRead.root(inner), "")?.root !== undefined));
    if (groupedPostfixBase) sink.write("(");
    expr(base, PREC_POSTFIX, dd, sink);
    if (groupedPostfixBase) sink.write(")");
  });
  // Segments are every child after the base, at their raw child indexes.
  for (let i = 0; i < childCount(node); i += 1) {
    if (i === OptionalChain.slots.base) continue;
    const segment = childAt(node, i);
    sink.enter(i, () => {
      // Spans as normalization issues them: a member's name, and an index or call from the
      // start of the chain through its closing bracket or parenthesis. A member's comments
      // print before its name; an index's or call's printed at the chain start.
      if (!ChainMember.is(segment)) sink.observe(segment);
      sink.inlineComments("chain-segment");
      const assertionCount = chainNonNullAssertionCount(segment);
      if (assertionCount === undefined)
        throw new Error("printer: malformed chain assertion suffix");
      let spanStart = chainPrefixStart;
      if (ChainMember.is(segment)) {
        const mode: string = ChainMember.mode(segment);
        const name: string | undefined = ChainMember.name(segment);
        if (
          (mode !== OPTIONAL_CHAIN_ATOM && mode !== CONTINUOUS_CHAIN_ATOM) ||
          name === undefined
        ) {
          throw new Error("printer: malformed ChainMember");
        }
        sink.write(mode === OPTIONAL_CHAIN_ATOM ? "?." : ".");
        sink.observe(segment);
        spanStart = sink.mark();
        sink.write(name);
      } else if (ChainIndex.is(segment)) {
        const mode: string = ChainIndex.mode(segment);
        if (mode !== OPTIONAL_CHAIN_ATOM && mode !== CONTINUOUS_CHAIN_ATOM) {
          throw new Error("printer: malformed ChainIndex");
        }
        sink.write(mode === OPTIONAL_CHAIN_ATOM ? "?.[" : "[");
        sink.enter(ChainIndex.slots.index, () =>
          expr(ChainIndex.index(segment), PREC_ASSIGN, dd, sink),
        );
        sink.write("]");
      } else if (ChainCall.is(segment)) {
        const callMode = ChainCall.mode(segment);
        if (callMode !== OPTIONAL_CHAIN_ATOM && callMode !== CONTINUOUS_CHAIN_ATOM) {
          throw new Error("printer: malformed ChainCall");
        }
        const callMarker = sink.takeCallMarker();
        if (callMarker !== undefined) sink.consumeMarker(callMarker, chainPrefixStart);
        if (callMode === OPTIONAL_CHAIN_ATOM) sink.write("?.");
        printCallTypeArguments(ChainCall.typeArgList(segment), ChainCall.slots.typeArgList, sink);
        sink.write("(");
        ChainCall.args(segment).forEach((argument, index) => {
          if (index > 0) sink.write(", ");
          sink.enter(ChainCall.argSlot(segment, index), () =>
            expr(argument, PREC_ASSIGN, dd, sink),
          );
        });
        sink.write(")");
      } else {
        throw new Error(`printer: ${segment.kind} is not an optional-chain segment`);
      }
      // Non-null assertions follow the segment's span.
      const spanEnd = sink.mark();
      sink.write("!".repeat(assertionCount));
      sink.record(segment, spanStart, spanEnd);
    });
  }
}

/** Kinds a split shares, dispatched through their guards before the kind switch. */
function splitExprInner(node: NormNode, dd: number, sink: PrintSink): boolean {
  if (InlineServerFunction.is(node)) {
    emitServerArrowBody(node, "", dd, sink);
    return true;
  }
  if (InlineServerCallableDecl.is(node)) {
    throw new Error("printer: a named InlineServerCallableDecl is not an expression");
  }
  if (NonNull.is(node)) {
    const operand = NonNull.operand(node);
    // A completed chain's parentheses end its short-circuit run.
    sink.withoutTrailingCommentLineBreak(() =>
      sink.enter(NonNull.slots.operand, () => expr(operand, PREC_POSTFIX, dd, sink)),
    );
    sink.write("!");
    return true;
  }
  if (AsExpr.is(node)) {
    sink.withoutTrailingCommentLineBreak(() =>
      sink.enter(AsExpr.slots.operand, () => expr(AsExpr.operand(node), PREC_AS, dd, sink)),
    );
    sink.write(`${sink.commentSink.endsWithSpace ? "" : " "}as `);
    sink.enter(AsExpr.slots.type, () => printTypeAnn(AsExpr.type(node), "", sink.typeSink));
    return true;
  }
  if (CollectionDecl.is(node)) {
    // The marker callee prints under the module's import name for `collection`. Outside a
    // module (`printTopLevelDecl`) no binding names it: a guessed `collection(` would bind to
    // whatever that name resolves to where the text lands, so it prints the reserved sentinel,
    // which no source can declare (KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE) and which fails if it is ever evaluated.
    const callee = sink.entityMarkerName("collection") ?? COLLECTION_DECLARATION_CALLEE;
    const callMarker = sink.takeCallMarker();
    const calleeStart = sink.mark();
    sink.write(callee);
    if (callMarker !== undefined) sink.consumeMarker(callMarker, calleeStart);
    sink.inlineComments("arguments-open");
    sink.write("(");
    sink.enter(CollectionDecl.slots.name, () =>
      expr(CollectionDecl.name(node), PREC_ASSIGN, dd, sink),
    );
    sink.write(", ");
    sink.enter(CollectionDecl.slots.fields, () =>
      expr(CollectionDecl.fields(node), PREC_ASSIGN, dd, sink),
    );
    const options = CollectionDecl.options(node);
    if (options !== undefined) {
      sink.write(", ");
      sink.enter(CollectionDecl.slots.options, () => expr(options, PREC_ASSIGN, dd, sink));
    }
    sink.inlineComments("arguments-close");
    sink.write(")");
    return true;
  }
  if (Call.is(node)) {
    const callee = Call.callee(node);
    const callMarker = sink.takeCallMarker();
    const calleeStart = sink.mark();
    sink.enter(Call.slots.callee, () => expr(callee, PREC_POSTFIX, dd, sink));
    if (callMarker !== undefined) sink.consumeMarker(callMarker, calleeStart);
    printCallTypeArguments(Call.typeArgList(node), Call.slots.typeArgList, sink);
    sink.inlineComments("arguments-open");
    sink.write("(");
    Call.args(node).forEach((a, i) => {
      if (i > 0) sink.write(", ");
      sink.enter(Call.argSlot(node, i), () => expr(a, PREC_ASSIGN, dd, sink));
    });
    sink.inlineComments("arguments-close");
    sink.write(")");
    return true;
  }
  return false;
}

function exprInner(node: NormNode, d: number, sink: PrintSink): void {
  const dd = d + 1;
  if (splitExprInner(node, dd, sink)) return;
  switch (node.kind) {
    case "PropRead":
      writePropRead(node, sink);
      return;
    case "Ident":
      sink.writeIdent(node);
      return;
    case "This":
      sink.write("this");
      return;
    case "Super":
      sink.write("super");
      return;
    case "ImportMetaEnv":
      sink.write("import.meta.env");
      return;
    case "NumLit":
      sink.write(NumLit.value(node));
      return;
    case "StrLit":
      sink.write(JSON.stringify(StrLit.value(node)));
      return;
    case "RegexLit":
      sink.write(`/${RegexLit.pattern(node)}/${RegexLit.flags(node)}`);
      return;
    case "BoolLit":
      sink.write(BoolLit.value(node));
      return;
    case "NullLit":
      sink.write("null");
      return;
    case "TemplateLit": {
      sink.write(`\`${escapeTemplate(TemplateLit.quasi(node, 0))}`);
      // A substitution's list index is its child index; quasi `i + 1` follows it. A callback,
      // not a loop, keeps the loop locals out of this recursive frame (host stack per level).
      TemplateLit.substitutions(node).forEach((child, i) => {
        sink.write("${");
        sink.enter(i, () => expr(child, PREC_ASSIGN, dd, sink));
        sink.templateContinuations.push(sink.offset);
        sink.write(`}${escapeTemplate(TemplateLit.quasi(node, i + 1))}`);
      });
      sink.write("`");
      return;
    }
    case "TaggedTemplate": {
      sink.enter(TaggedTemplate.slots.tag, () =>
        expr(TaggedTemplate.tag(node), PREC_POSTFIX, dd, sink),
      );
      printCallTypeArguments(
        TaggedTemplate.typeArgList(node),
        TaggedTemplate.slots.typeArgList,
        sink,
      );
      sink.enter(TaggedTemplate.slots.template, () =>
        expr(TaggedTemplate.template(node), PREC_PRIMARY, dd, sink),
      );
      return;
    }
    case "Unary": {
      const op = Unary.op(node);
      const operand: NormNode = Unary.operand(node);
      sink.write(/^[a-z]/.test(op) ? `${op} ` : op);
      // `--x` / `++x` juxtaposition and unary-of-unary readability: always paren.
      sink.enter(Unary.slots.operand, () => {
        if (operand.kind === "Unary" || (Update.is(operand) && Update.fix(operand) === "prefix")) {
          sink.write("(");
          exprRaw(operand, dd, sink);
          sink.write(")");
        } else {
          expr(operand, PREC_UNARY, dd, sink);
        }
      });
      return;
    }
    case "Await":
      // Always a space — `await` is a keyword, not a sigil. `await (await x)`
      // needs no parens (right-nesting at the same rung is legal), and
      // `(await x).y` gets its parens from `Member`'s PREC_POSTFIX demand.
      sink.write("await ");
      sink.enter(Await.slots.operand, () => expr(Await.operand(node), PREC_UNARY, dd, sink));
      return;
    case "Yield": {
      const operand = Yield.operand(node);
      if (operand === undefined) {
        sink.write("yield");
        return;
      }
      sink.write(Yield.delegate(node) ? "yield* " : "yield ");
      sink.withoutLeadingCommentLineBreak(() =>
        sink.enter(Yield.slots.operand, () => expr(operand, PREC_ASSIGN, dd, sink)),
      );
      return;
    }
    case "Spread":
      sink.write("...");
      sink.enter(Spread.slots.value, () => expr(Spread.value(node), PREC_ASSIGN, dd, sink));
      return;
    case "Binary": {
      const op: string = Binary.op(node);
      const p = BINARY_PREC[op]!;
      const l: NormNode = Binary.left(node);
      const r: NormNode = Binary.right(node);
      if (op === "**") {
        // Right-associative; a unary or `await` LHS must parenthesize (a syntax error otherwise).
        sink.enter(Binary.slots.left, () => {
          if (l.kind === "Unary" || l.kind === "Await") {
            sink.write("(");
            exprRaw(l, dd, sink);
            sink.write(")");
          } else {
            expr(l, p + 1, dd, sink);
          }
        });
        sink.write(" ** ");
        sink.enter(Binary.slots.right, () => expr(r, p, dd, sink));
        return;
      }
      const leftPrec = op === "<" && continuedByLessThan(l) ? PREC_PRIMARY : p;
      sink.enter(Binary.slots.left, () => expr(l, leftPrec, dd, sink));
      sink.write(" ");
      sink.inlineComments("operator");
      sink.write(`${op} `);
      sink.enter(Binary.slots.right, () => expr(r, p + 1, dd, sink));
      return;
    }
    case "Logical": {
      const op = Logical.op(node);
      const p = LOGICAL_PREC[op]!;
      const wrap = (child: NormNode, index: number, needed: number): void => {
        sink.enter(index, () => {
          // ?? refuses to mix bare with && / || — force parens on the mix.
          if (Logical.is(child)) {
            const childOp = Logical.op(child);
            const mixes = (op === "??") !== (childOp === "??");
            if (mixes) {
              sink.write("(");
              exprRaw(child, dd, sink);
              sink.write(")");
              return;
            }
          }
          expr(child, needed, dd, sink);
        });
      };
      wrap(Logical.left(node), Logical.slots.left, p);
      sink.write(" ");
      sink.inlineComments("operator");
      sink.write(`${op} `);
      wrap(Logical.right(node), Logical.slots.right, p + 1);
      return;
    }
    case "Cond":
      sink.enter(Cond.slots.test, () => expr(Cond.test(node), PREC_COND + 1, dd, sink));
      sink.write(" ");
      sink.inlineComments("question");
      sink.write("? ");
      sink.enter(Cond.slots.consequent, () => expr(Cond.consequent(node), PREC_ASSIGN, dd, sink));
      sink.write(" ");
      sink.inlineComments("colon");
      sink.write(": ");
      sink.enter(Cond.slots.alternate, () => expr(Cond.alternate(node), PREC_ASSIGN, dd, sink));
      return;
    case "Assign":
      sink.enter(Assign.slots.target, () => assignTarget(Assign.target(node), dd, sink));
      sink.write(" ");
      sink.inlineComments("operator");
      sink.write(`${Assign.op(node)} `);
      sink.enter(Assign.slots.value, () => expr(Assign.value(node), PREC_ASSIGN, dd, sink));
      return;
    case "Update": {
      const op = Update.op(node);
      const fix = Update.fix(node);
      if (fix === "prefix") sink.write(op);
      const operand = () =>
        sink.enter(Update.slots.target, () => expr(Update.target(node), PREC_POSTFIX, dd, sink));
      if (fix === "postfix") sink.withoutTrailingCommentLineBreak(operand);
      else operand();
      if (fix === "postfix") sink.write(op);
      return;
    }
    case "DynamicImport": {
      sink.write("import(");
      sink.enter(DynamicImport.slots.specifier, () =>
        expr(DynamicImport.specifier(node), PREC_ASSIGN, dd, sink),
      );
      sink.inlineComments("arguments-close");
      sink.write(")");
      return;
    }
    case "New": {
      // Always print the argument list so `new Foo` and `new Foo()` are one
      // NF shape. Group a call-derived callee independently of precedence:
      // `new (factory().Constructor)()` must not become `new factory().Constructor()`.
      const callee = New.callee(node);
      sink.write("new ");
      sink.enter(New.slots.callee, () => {
        const grouped = constructorCalleeNeedsGrouping(callee);
        if (grouped) sink.write("(");
        expr(callee, PREC_POSTFIX, dd, sink);
        if (grouped) sink.write(")");
      });
      printCallTypeArguments(New.typeArgList(node), New.slots.typeArgList, sink);
      sink.inlineComments("arguments-open");
      sink.write("(");
      New.args(node).forEach((a, i) => {
        if (i > 0) sink.write(", ");
        sink.enter(New.argSlot(node, i), () => expr(a, PREC_ASSIGN, dd, sink));
      });
      sink.inlineComments("arguments-close");
      sink.write(")");
      return;
    }
    case "Member": {
      const obj: NormNode = Member.object(node);
      if (NumLit.is(obj) && INT_ATOM_RE.test(NumLit.value(obj))) {
        sink.write("(");
        sink.enter(Member.slots.object, () =>
          sink.withNode(obj, () => sink.write(NumLit.value(obj))),
        );
        sink.write(")");
      } else {
        sink.enter(Member.slots.object, () => expr(obj, PREC_POSTFIX, dd, sink));
      }
      sink.inlineComments("member-dot");
      sink.write(".");
      sink.inlineComments("member-name");
      sink.writeName(Member.name(node), 0);
      return;
    }
    case "PrivateMember":
      sink.enter(PrivateMember.slots.object, () =>
        expr(PrivateMember.object(node), PREC_POSTFIX, dd, sink),
      );
      sink.write(".#");
      sink.writeName(PrivateMember.name(node), 0);
      return;
    case "Index":
      sink.enter(Index.slots.object, () => expr(Index.object(node), PREC_POSTFIX, dd, sink));
      sink.inlineComments("index-open");
      sink.write("[");
      sink.enter(Index.slots.index, () => expr(Index.index(node), PREC_ASSIGN, dd, sink));
      sink.inlineComments("index-close");
      sink.write("]");
      return;
    case "OptionalChain":
      optionalChain(node, d, sink);
      return;
    case "Arrow": {
      const paramList = Arrow.params(node);
      const body = Arrow.body(node);
      sink.withClientCallableValues(() =>
        sink.withPropShadows(collectScopeBindings(node), () => {
          if (Arrow.async(node)) sink.write("async ");
          sink.withoutLeadingCommentLineBreak(() => {
            typeParamsText(node, sink, { arrow: true });
            sink.write("(");
            sink.enter(Arrow.slots.params, () => paramsText(paramList, sink));
            sink.write(")");
          });
          sink.enter(Arrow.slots.returnType, () => arrowReturnType(Arrow.returnType(node), sink));
          sink.write(" ");
          sink.withoutLeadingCommentLineBreak(() => sink.inlineComments("arrow"));
          sink.write("=> ");
          sink.enter(Arrow.slots.body, () => {
            if (body.kind === "Block") {
              block(body, "", dd, sink);
            } else if (startsWithObjectLit(body)) {
              sink.write("(");
              expr(body, PREC_ASSIGN, dd, sink);
              sink.write(")");
            } else {
              expr(body, PREC_ASSIGN, dd, sink);
            }
          });
        }),
      );
      return;
    }
    case "FunctionExpr": {
      const flavor = FunctionExpr.flavor(node);
      const async = flavor === "async" || flavor === ASYNC_GENERATOR_ATOM;
      const star = flavor === "generator" || flavor === ASYNC_GENERATOR_ATOM;
      const selfName = FunctionExpr.name(node);
      sink.withClientCallableValues(() =>
        sink.withPropShadows(collectScopeBindings(node), () => {
          if (async) sink.write("async ");
          sink.write(`function${star ? "*" : ""}`);
          sink.write(selfName === undefined ? " " : ` ${selfName}`);
          typeParamsText(node, sink);
          sink.write("(");
          sink.enter(FunctionExpr.slots.params, () => paramsText(FunctionExpr.params(node), sink));
          sink.write(")");
          sink.enter(FunctionExpr.slots.returnType, () =>
            typeAnn(FunctionExpr.returnType(node), sink),
          );
          sink.write(" ");
          sink.enter(FunctionExpr.slots.body, () => block(FunctionExpr.body(node), "", dd, sink));
        }),
      );
      return;
    }
    case "ObjectLit": {
      if (ObjectLit.propertyCount(node) === 0) {
        sink.write("{");
        sink.inlineComments("inside");
        sink.write("}");
        return;
      }
      sink.write("{ ");
      // A member's list index is its child index.
      ObjectLit.properties(node).forEach((p, i) => {
        if (i > 0) sink.write(", ");
        sink.enterUnit(i, "", (unitPad) => {
          sink.write(unitPad);
          objectProperty(p, dd, sink);
        });
      });
      sink.write(" }");
      return;
    }
    case "ArrayLit":
      sink.write("[");
      // An element's list index is its child index (callback: see TemplateLit).
      ArrayLit.elements(node).forEach((e, i) => {
        if (i > 0) sink.write(", ");
        sink.enterUnit(i, "", (unitPad) => {
          sink.write(unitPad);
          expr(e, PREC_ASSIGN, dd, sink);
        });
      });
      sink.write("]");
      return;
    case "Element":
      element(node, "", dd, sink, undefined, false);
      return;
    case "Fragment":
      fragment(node, "", dd, sink, false);
      return;
    default:
      throw new Error(`printer: ${node.kind} is not an expression`);
  }
}

/**
 * One `ObjectLit` member: a spread, a method (`MethodProp`, `ComputedMethodProp`) or a keyed
 * value (`Prop`, `ComputedProp`). Split forms resolve through their guards.
 */
function objectProperty(p: NormNode, dd: number, sink: PrintSink): void {
  if (Spread.is(p)) {
    expr(p, PREC_ASSIGN, dd, sink);
    return;
  }
  if (MethodProp.is(p) || ComputedMethodProp.is(p)) {
    sink.withNode(p, () => {
      // The method's function spans the whole member, from `async`, as normalization records it.
      const start = sink.mark();
      const callable = MethodProp.is(p) ? MethodProp.method(p) : ComputedMethodProp.method(p);
      const callableSlot = MethodProp.is(p)
        ? MethodProp.slots.method
        : ComputedMethodProp.slots.method;
      // The function's leading comments stand before the member, where its span starts.
      sink.enter(callableSlot, () => sink.commentsBefore());
      methodFlavorPrefix(callable, sink);
      if (ComputedMethodProp.is(p)) {
        sink.write("[");
        sink.enter(ComputedMethodProp.slots.key, () =>
          expr(ComputedMethodProp.key(p), PREC_ASSIGN, dd, sink),
        );
        sink.write("]");
      } else {
        const key = MethodProp.key(p);
        sink.write(IDENT_RE.test(key) ? key : JSON.stringify(key));
      }
      methodFunction(callable, callableSlot, start, "", dd, sink);
    });
    return;
  }
  if (ComputedProp.is(p)) {
    sink.withNode(p, () => {
      sink.write("[");
      sink.enter(ComputedProp.slots.key, () => expr(ComputedProp.key(p), PREC_ASSIGN, dd, sink));
      sink.write("]");
      sink.inlineComments("colon");
      sink.write(": ");
      sink.enter(ComputedProp.slots.value, () =>
        expr(ComputedProp.value(p), PREC_ASSIGN, dd, sink),
      );
    });
    return;
  }
  if (Prop.is(p)) {
    sink.withNode(p, () => {
      const key = Prop.key(p);
      const keyText = IDENT_RE.test(key) ? key : JSON.stringify(key);
      sink.write(keyText);
      sink.inlineComments("colon");
      sink.write(": ");
      sink.enter(Prop.slots.value, () => expr(Prop.value(p), PREC_ASSIGN, dd, sink));
    });
    return;
  }
  throw new Error(`printer: ${p.kind} is not an object literal member`);
}

/**
 * A method's type parameters, parameters, return type and body, from the key onward, as the
 * `FunctionExpr` child at `callableSlot`. `start` is where its span begins; `pad` indents the
 * closing brace.
 */
function methodFunction(
  callable: NormNodeOf<"FunctionExpr">,
  callableSlot: number,
  start: Position,
  pad: string,
  dd: number,
  sink: PrintSink,
): void {
  sink.enter(callableSlot, () => {
    sink.observe(callable);
    sink.withClientCallableValues(() =>
      sink.withPropShadows(collectScopeBindings(callable), () => {
        typeParamsText(callable, sink);
        sink.write("(");
        sink.enter(FunctionExpr.slots.params, () =>
          paramsText(FunctionExpr.params(callable), sink),
        );
        sink.write(")");
        sink.enter(FunctionExpr.slots.returnType, () =>
          typeAnn(FunctionExpr.returnType(callable), sink),
        );
        sink.write(" ");
        sink.enter(FunctionExpr.slots.body, () =>
          block(FunctionExpr.body(callable), pad, dd + 1, sink),
        );
      }),
    );
    sink.record(callable, start);
  });
}

/** `async` and `*` before a method key. */
function methodFlavorPrefix(callable: NormNodeOf<"FunctionExpr">, sink: PrintSink): void {
  const flavor = FunctionExpr.flavor(callable);
  if (flavor === "async" || flavor === ASYNC_GENERATOR_ATOM) sink.write("async ");
  if (flavor === GENERATOR_ATOM || flavor === ASYNC_GENERATOR_ATOM) sink.write("*");
}

/** A class member's modifiers in TypeScript's canonical order, each followed by a space. */
function classModifiers(
  member: NormNodeOf<
    | "ClassField"
    | "ClassMethod"
    | "ClassConstructor"
    | "ClassComputedField"
    | "ClassComputedMethod"
    | "ClassMethodOverload"
  >,
  sink: PrintSink,
): void {
  const modifiers: {
    readonly accessibility?: string;
    readonly static?: boolean;
    readonly override?: boolean;
    readonly readonly?: boolean;
  } = ClassConstructor.is(member)
    ? { accessibility: ClassConstructor.accessibility(member) }
    : ClassField.is(member)
      ? {
          accessibility: ClassField.accessibility(member),
          static: ClassField.static(member),
          override: ClassField.override(member),
          readonly: ClassField.readonly(member),
        }
      : ClassMethod.is(member)
        ? {
            accessibility: ClassMethod.accessibility(member),
            static: ClassMethod.static(member),
            override: ClassMethod.override(member),
          }
        : ClassComputedField.is(member)
          ? {
              accessibility: ClassComputedField.accessibility(member),
              override: ClassComputedField.override(member),
              readonly: ClassComputedField.readonly(member),
            }
          : ClassComputedMethod.is(member)
            ? {
                accessibility: ClassComputedMethod.accessibility(member),
                override: ClassComputedMethod.override(member),
              }
            : {
                accessibility: ClassMethodOverload.accessibility(member),
                static: ClassMethodOverload.static(member),
                override: ClassMethodOverload.override(member),
              };
  if (modifiers.accessibility !== undefined) sink.write(`${modifiers.accessibility} `);
  if (modifiers.static === true) sink.write("static ");
  if (modifiers.override === true) sink.write("override ");
  if (modifiers.readonly === true) sink.write("readonly ");
}

/** A class member key: an identifier or private name as written, any other key quoted. */
function classKeyText(key: string): string {
  return IDENT_RE.test(key) || key.startsWith("#") ? key : JSON.stringify(key);
}

/** `[Symbol.iterator]`: a computed class member key. */
function computedClassKey(slot: number, key: NormNode, dd: number, sink: PrintSink): void {
  sink.write("[");
  sink.enter(slot, () => expr(key, PREC_ASSIGN, dd, sink));
  sink.write("]");
}

/** One class member on its own line at `pad`: a field, method, accessor or constructor. */
function classMember(member: NormNode, pad: string, dd: number, sink: PrintSink): void {
  sink.write(pad);
  sink.withNode(member, () => {
    if (ClassField.is(member)) {
      classModifiers(member, sink);
      sink.write(classKeyText(ClassField.key(member)));
      const marker = ClassField.marker(member);
      if (marker !== undefined) sink.write(marker === "optional" ? "?" : "!");
      sink.enter(ClassField.slots.type, () => typeAnn(ClassField.type(member), sink));
      const value = ClassField.value(member);
      if (value !== undefined) {
        sink.write(" = ");
        sink.enter(ClassField.slots.value, () => expr(value, PREC_ASSIGN, dd, sink));
      }
      sink.write(";");
      return;
    }
    if (ClassMethod.is(member)) {
      classModifiers(member, sink);
      const callable = ClassMethod.method(member);
      const slot = ClassMethod.slots.method;
      // As for an object method, the function's span starts after the modifiers.
      const start = sink.mark();
      sink.enter(slot, () => sink.commentsBefore());
      const role = ClassMethod.role(member);
      if (role === "method") methodFlavorPrefix(callable, sink);
      else sink.write(`${role} `);
      sink.write(classKeyText(ClassMethod.key(member)));
      methodFunction(callable, slot, start, pad, dd, sink);
      return;
    }
    if (ClassComputedField.is(member)) {
      classModifiers(member, sink);
      computedClassKey(ClassComputedField.slots.key, ClassComputedField.key(member), dd, sink);
      const marker = ClassComputedField.marker(member);
      if (marker !== undefined) sink.write(marker === "optional" ? "?" : "!");
      sink.enter(ClassComputedField.slots.type, () =>
        typeAnn(ClassComputedField.type(member), sink),
      );
      const value = ClassComputedField.value(member);
      if (value !== undefined) {
        sink.write(" = ");
        sink.enter(ClassComputedField.slots.value, () => expr(value, PREC_ASSIGN, dd, sink));
      }
      sink.write(";");
      return;
    }
    if (ClassComputedMethod.is(member)) {
      classModifiers(member, sink);
      const callable = ClassComputedMethod.method(member);
      const slot = ClassComputedMethod.slots.method;
      const start = sink.mark();
      sink.enter(slot, () => sink.commentsBefore());
      const role = ClassComputedMethod.role(member);
      if (role === "method") methodFlavorPrefix(callable, sink);
      else sink.write(`${role} `);
      computedClassKey(ClassComputedMethod.slots.key, ClassComputedMethod.key(member), dd, sink);
      methodFunction(callable, slot, start, pad, dd, sink);
      return;
    }
    if (ClassMethodOverload.is(member)) {
      classModifiers(member, sink);
      sink.enter(ClassMethodOverload.slots.signature, () =>
        printTypeMember(ClassMethodOverload.signature(member), ";", sink.typeSink),
      );
      return;
    }
    if (ClassConstructor.is(member)) {
      classModifiers(member, sink);
      const start = sink.mark();
      sink.enter(ClassConstructor.slots.method, () => sink.commentsBefore());
      sink.write("constructor");
      methodFunction(
        ClassConstructor.method(member),
        ClassConstructor.slots.method,
        start,
        pad,
        dd,
        sink,
      );
      return;
    }
    throw new Error(`printer: ${member.kind} is not a class member`);
  });
}

/** `key = init,`: the key canonical as an object property's. */
function enumMember(member: NormNode, pad: string, dd: number, sink: PrintSink): void {
  sink.write(pad);
  sink.withNode(member, () => {
    if (!EnumMember.is(member)) throw new Error(`printer: ${member.kind} is not an enum member`);
    const key = EnumMember.key(member);
    sink.write(IDENT_RE.test(key) ? key : JSON.stringify(key));
    const init = EnumMember.init(member);
    if (init !== undefined) {
      sink.write(" = ");
      sink.enter(EnumMember.slots.init, () => expr(init, PREC_ASSIGN, dd, sink));
    }
  });
  // The separator is outside the member's span, as TypeScript's `EnumMember` node ends before it.
  sink.write(",");
}

function typeAnn(slot: NormNode | undefined, sink: PrintSink): void {
  if (slot === undefined || !TypeAnn.is(slot)) return;
  printTypeAnn(slot, ": ", sink.typeSink);
}

/** An arrow's return type: `=>` follows on the same line, so no comment may end it with a break. */
function arrowReturnType(slot: NormNode | undefined, sink: PrintSink): void {
  sink.withoutTrailingCommentLineBreak(() => typeAnn(slot, sink));
}

/**
 * A declaration's trailing `TypeParams` child, printed as `<const T extends C = D, U>`.
 * Arrows always carry a trailing comma: in `.tsx`, `<T>(x) => x` opens JSX.
 */
function typeParamsText(
  owner: NormNode,
  sink: PrintSink,
  options: { readonly arrow: boolean } = { arrow: false },
): void {
  let typeParams: NormNodeOf<"TypeParams"> | undefined;
  let childIndex: number | undefined;
  if (ComponentDecl.is(owner)) {
    typeParams = ComponentDecl.typeParams(owner);
    childIndex = ComponentDecl.typeParamsSlot(owner);
  } else if (TypeAliasDecl.is(owner)) {
    typeParams = TypeAliasDecl.typeParams(owner);
    childIndex = TypeAliasDecl.slots.typeParams;
  } else if (InterfaceDecl.is(owner)) {
    typeParams = InterfaceDecl.typeParams(owner);
    childIndex = InterfaceDecl.typeParamsSlot(owner);
  } else if (ClassDecl.is(owner)) {
    typeParams = ClassDecl.typeParams(owner);
    childIndex = ClassDecl.slots.typeParams;
  } else {
    typeParams = FunctionLike.is(owner) ? FunctionLike.typeParams(owner) : undefined;
    childIndex = FunctionLike.slots.typeParams;
  }
  if (typeParams === undefined || childIndex === undefined) return;
  const list = typeParams;
  sink.enter(childIndex, () => {
    sink.withNode(list, () => {
      sink.write("<");
      // A type parameter's list index is its child index.
      for (let index = 0; index < TypeParams.paramCount(list); index += 1) {
        const param = TypeParams.param(list, index);
        if (index > 0) sink.write(", ");
        sink.enter(index, () => {
          sink.withNode(param, () => {
            if (TypeParam.const(param)) sink.write("const ");
            sink.write(TypeParam.name(param));
            const constraint = TypeParam.constraint(param);
            if (constraint !== undefined) {
              sink.enter(TypeParam.slots.constraint, () =>
                printTypeAnn(constraint, " extends ", sink.typeSink),
              );
            }
            const fallback = TypeParam.default(param);
            if (fallback !== undefined) {
              sink.enter(TypeParam.slots.default, () =>
                printTypeAnn(fallback, " = ", sink.typeSink),
              );
            }
          });
        });
      }
      if (options.arrow) sink.write(",");
      sink.write(">");
    });
  });
}

/**
 * Enter each step of a child-index path (an accessor's `<item>Path`). A wrapper list node
 * (`TypeArgs`, `AttrList`, `VarDeclList`, `InterfaceHeritageList`) spans its first through last
 * member, recorded with `recordList`; `Missing` gets no record.
 */
function enterPath(sink: PrintSink, path: readonly number[], emit: () => void, step = 0): void {
  if (step === path.length) emit();
  else sink.enter(path[step]!, () => enterPath(sink, path, emit, step + 1));
}

/** Record the wrapper list `list` at child `slot`, from `start` to the last code written. */
function recordList(
  sink: PrintSink,
  slot: number,
  list: NormNode | undefined,
  start: Position,
): void {
  if (list !== undefined) sink.enter(slot, () => sink.record(list, start));
}

/** A call's `<…>` type arguments: the `TypeArgs` list at child `slot`, one `TypeAnn` per argument. */
function printCallTypeArguments(
  list: NormNodeOf<"TypeArgs"> | undefined,
  slot: number,
  sink: PrintSink,
): void {
  if (list === undefined) return;
  sink.write("<");
  const start = sink.mark();
  sink.enter(slot, () =>
    TypeArgs.args(list).forEach((typeArg, index) => {
      if (index > 0) sink.write(", ");
      sink.enter(index, () => printTypeArgAnn(typeArg, index === 0, sink.typeSink));
    }),
  );
  recordList(sink, slot, list, start);
  sink.write(">");
}

function paramText(param: NormNode, d: number, sink: PrintSink): void {
  sink.withNode(param, () => {
    if (Param.is(param)) {
      sink.inlineComments("parameter-name");
      sink.writeName(Param.name(param), 0);
      if (Param.optional(param)) sink.write("?");
      sink.enter(Param.slots.type, () => typeAnn(Param.type(param), sink));
      const def = Param.default(param);
      if (def !== undefined) {
        sink.write(" = ");
        sink.enter(Param.slots.default, () => expr(def, PREC_ASSIGN, d, sink));
      }
      return;
    }
    if (!PatternParam.is(param)) throw new Error(`printer: ${param.kind} is not a parameter`);
    sink.enter(PatternParam.slots.pattern, () =>
      bindingTarget(PatternParam.pattern(param), d, sink),
    );
    sink.enter(PatternParam.slots.type, () => typeAnn(PatternParam.type(param), sink));
    const def = PatternParam.default(param);
    if (def !== undefined) {
      sink.write(" = ");
      sink.enter(PatternParam.slots.default, () => expr(def, PREC_ASSIGN, d, sink));
    }
  });
}

function paramsText(paramList: NormNode, sink: PrintSink): void {
  if (!ParamList.is(paramList))
    throw new Error(`printer: ${paramList.kind} is not a parameter list`);
  sink.withNode(paramList, () => {
    ParamList.params(paramList).forEach((p, i) => {
      if (i > 0) sink.write(", ");
      sink.enter(i, () => paramText(p, 0, sink));
    });
  });
  sink.inlineComments("parameters-end");
}

/**
 * The parameter text of a `ComponentParams` node: the
 * annotated form `<local>: T`, or the destructured form `{ <prop>[: <local>], … }: T`
 * (a shorthand `{ task }` when property and local coincide). The TypeAnn child is the props
 * contract; it is absent only when an arrow component's declarator type carries the contract.
 */
function componentParamsText(node: NormNode, sink: PrintSink): void {
  sink.withNode(node, () => {
    if (ComponentParams.is(node)) {
      sink.write("{ ");
      for (let i = 0; i < ComponentParams.bindingCount(node); i += 1) {
        const prop = ComponentParams.bindingProp(node, i);
        const local = ComponentParams.bindingLocal(node, i);
        if (i > 0) sink.write(", ");
        // A shorthand spells the prop and the local with one token, which has no name row.
        if (prop === local) sink.write(prop);
        else {
          sink.writeName(prop, 2 * i);
          sink.write(": ");
          sink.writeName(local, 2 * i + 1);
        }
      }
      sink.write(" }");
      sink.enter(ComponentParams.slots.type, () => typeAnn(ComponentParams.type(node), sink));
      return;
    }
    if (!ComponentPropsParam.is(node))
      throw new Error(`printer: ${node.kind} is not a component parameter`);
    sink.writeName(ComponentPropsParam.local(node), 0);
    sink.enter(ComponentPropsParam.slots.type, () => typeAnn(ComponentPropsParam.type(node), sink));
  });
}

/**
 * The print spelling for prop-path reads inside one definition
 * ONE spelling per definition, keyed off its parameter form. Annotated
 * definitions print `props.<prop>.<path>`; destructured definitions print the
 * alias spelling, mapping the stored prop name back to its local.
 */
interface PropPrintCtx {
  readonly annotated: boolean;
  readonly annotatedLocal?: string;
  readonly localOf: (prop: string) => string | undefined;
  readonly template?: boolean;
}

function propCtxOf(paramsNode: NormNode): PropPrintCtx {
  if (ComponentPropsParam.is(paramsNode)) {
    return {
      annotated: true,
      annotatedLocal: ComponentPropsParam.local(paramsNode),
      localOf: () => undefined,
    };
  }
  if (!ComponentParams.is(paramsNode))
    throw new Error(`printer: ${paramsNode.kind} is not a component parameter`);
  const map = new Map<string, string>();
  for (let i = 0; i < ComponentParams.bindingCount(paramsNode); i += 1) {
    map.set(
      ComponentParams.bindingProp(paramsNode, i),
      ComponentParams.bindingLocal(paramsNode, i),
    );
  }
  return { annotated: false, localOf: (prop) => map.get(prop) };
}

/** A `PropRead`'s member spelling (without the surrounding `{…}`), written at the read's path. */
function writePropRead(node: NormNode, sink: PrintSink): void {
  if (!PropRead.is(node)) {
    return failElementPrint(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      `cannot print ${node.kind} as a prop-path read`,
    );
  }
  // Defense in depth: every segment must be an identifier so concatenation into
  // TSX cannot inject attributes (validateNode is the authoritative gate).
  // Unicode-aware (isIdentAtom / ID_Start+ID_Continue) so valid TS identifiers
  // round-trip; injection-shaped atoms still fail the defensive check.
  const prop = PropRead.root(node);
  const path = PropRead.path(node);
  if (typeof prop !== "string" || !isIdentAtom(prop) || !path.every((a) => isIdentAtom(a))) {
    return failElementPrint(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      "cannot print prop-path read with non-identifier path segment",
    );
  }
  const tail = path.length > 0 ? `.${path.join(".")}` : "";
  const spelling = sink.propReadSpelling(prop, tail);
  if (spelling === undefined) {
    return failElementPrint(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      `prop-path read names an unbound prop ${prop}`,
    );
  }
  sink.write(spelling.local);
  if (spelling.root !== undefined) sink.writeName(spelling.root, 0);
  sink.write(spelling.tail);
}

/** Read-position expression attr roots — hoisted once. */
const READ_EXPR_KINDS: ReadonlySet<string> = new Set([
  "Unary",
  "Binary",
  "Logical",
  "Cond",
  "Member",
  "Index",
  "OptionalChain",
  "TemplateLit",
  "Assign",
  "Update",
  "AsExpr",
  "NonNull",
  // ObjectLit/ArrayLit roots may be pure PropValue OR lifted (reactive nested
  // body — HIGH 6). expr() prints both; nested Call/Member need the expr arm.
  "ObjectLit",
  "ArrayLit",
]);

function emitBracedExpr(name: string, value: NormNode, d: number, sink: PrintSink): void {
  sink.writeName(name, 0);
  sink.write("={");
  sink.enter(Attr.slots.value, () => expr(value, PREC_ASSIGN, d + 1, sink));
  sink.write("}");
}

/** One `Attr`; `ownerPath` is the owning element's comment path (with an `AttrList` step between). */
function attrText(
  node: NormNode,
  d: number,
  propCtx: PropPrintCtx | undefined,
  tag: string,
  pad: string,
  sink: PrintSink,
  ownerPath: string,
): void {
  if (!Attr.is(node) || !isJsxAttributeName(Attr.name(node))) {
    return failElementPrint(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      "cannot print malformed element attribute",
    );
  }
  const name = Attr.name(node);
  const value: NormNode = Attr.value(node);
  // Split kind: CollectionDecl cannot reach here (only a top-level declaration initializer or statement).
  sink.withNode(node, () => {
    if (sink.comments?.hasAttributeValue(ownerPath, name)) {
      if (StrLit.is(value) && /[\\&]/.test(StrLit.value(value))) sink.comments.refuse(undefined);
      sink.writeName(name, 0);
      sink.write("={");
      sink.comments.attribute(ownerPath, name, "value-before", pad + INDENT, sink.commentSink);
      sink.enter(Attr.slots.value, () => expr(value, PREC_ASSIGN, d + 1, sink));
      sink.comments.attribute(ownerPath, name, "value-after", pad + INDENT, sink.commentSink);
      sink.write("}");
      return;
    }
    if (
      sink.inComponentContext &&
      platformAttrSlotOf(tag, name)?.kind === "view" &&
      (Call.is(value) || value.kind === "Arrow")
    ) {
      emitBracedExpr(name, value, d, sink);
      return;
    }
    // className prints like any other attribute. It was static-string-only
    // here (rider), enforced ahead of the PropRead early return so that
    // `className={props.x}` could not print→reparse-fail. That ordering is why the
    // check had to go: it made the PRINTER, not just the parser, the thing that
    // refused a reactive class — so unjailing normalization alone produced a module
    // that admitted and then could not be printed back, which is a one-normalization
    // break in the opposite direction. The arms below print every value kind the
    // parser now admits here, and the round-trip is asserted rather than assumed.
    // A prop-path read attribute — including a handler prop passed
    // through (`onTap={props.onSave}`) — prints from the definition's param form.
    if (value.kind === "PropRead") {
      sink.writeName(name, 0);
      sink.write("={");
      sink.enter(Attr.slots.value, () => sink.withNode(value, () => writePropRead(value, sink)));
      sink.write("}");
      return;
    }
    // A view-valued prop's subtree prints as the
    // element on its own indented lines inside the braces — the pinned spelling.
    // Only a platform view-typed slot may carry it (PLATFORM_CONTROLS is the
    // sole source; everywhere else stays the view-slot reject at parse).
    if (value.kind === "Element" || value.kind === "Fragment") {
      const slotKind = platformAttrSlotOf(tag, name)?.kind;
      if (!sink.inComponentContext && slotKind !== "view" && slotKind !== "errorFallback") {
        return failElementPrint(
          "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
          `cannot print element-valued attribute ${name} outside a platform view slot`,
        );
      }
      sink.writeName(name, 0);
      sink.write("={\n");
      sink.enter(Attr.slots.value, () => {
        if (value.kind === "Fragment") {
          fragment(value, pad + INDENT, d + 1, sink);
        } else {
          element(value, pad + INDENT, d + 1, sink, propCtx);
        }
      });
      sink.write(`\n${pad}}`);
      return;
    }
    // Zero-arg getter read wires print as the call shape `{name}`:
    // platform read slots (`when={editing()}`) and general value props
    // (`value={draft()}`, #114①). Event bind and key slots admit any call. View
    // slots reject Call.
    if (Call.is(value)) {
      const slotKind = platformAttrSlotOf(tag, name)?.kind;
      const callee = Call.callee(value);
      if (/^on[A-Z]/.test(name)) {
        emitBracedExpr(name, value, d, sink);
        return;
      }
      // Bare zero-arg getter Call[Ident] — value/read slots only.
      const isBareGetter = Call.argCount(value) === 0 && callee.kind === "Ident";
      if (isBareGetter) {
        if (slotKind === "view") {
          return failElementPrint(
            "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
            `cannot print call-valued attribute ${name} outside a value/read slot`,
          );
        }
        emitBracedExpr(name, value, d, sink);
        return;
      }
      // Non-bare Call is a lifted read-position expression.
      if (slotKind === "view") {
        return failElementPrint(
          "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
          `cannot print call-valued attribute ${name} outside a value/read slot`,
        );
      }
      emitBracedExpr(name, value, d, sink);
      return;
    }
    if (value.kind === "Arrow") {
      // Platform key selector OR bind-position handler — print regenerates the
      // arrow in place.
      const slotKind = platformAttrSlotOf(tag, name)?.kind;
      if (name === "ref") {
        emitBracedExpr(name, value, d, sink);
        return;
      }
      if (slotKind === "errorFallback") {
        emitBracedExpr(name, value, d, sink);
        return;
      }
      if (sink.inComponentContext && slotKind === undefined && !/^on[A-Z]/.test(name)) {
        emitBracedExpr(name, value, d, sink);
        return;
      }
      if (slotKind === "keyFn" || /^on[A-Z]/.test(name)) {
        emitBracedExpr(name, value, d, sink);
        return;
      }
      if (!PLATFORM_CONTROLS.has(tag) && (/^[A-Z]/.test(tag) || tag.includes("."))) {
        emitBracedExpr(name, value, d, sink);
        return;
      }
      return failElementPrint(
        "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        `cannot print arrow-valued attribute ${name} outside a platform key slot or bind-position handler`,
      );
    }
    // Read-position expression subtrees: Unary /
    // Binary / Logical / Cond / Member / Index / TemplateLit — print inline via
    // the expression printer. Call (bare + non-bare) is handled above; PropValue
    // literals fall through to validateAttrValue.
    if (READ_EXPR_KINDS.has(value.kind)) {
      emitBracedExpr(name, value, d, sink);
      return;
    }
    if (
      sink.inComponentContext &&
      EXPR_KINDS.has(value.kind) &&
      value.kind !== "Spread" &&
      value.kind !== "StrLit" &&
      value.kind !== "NumLit" &&
      value.kind !== "BoolLit" &&
      value.kind !== "NullLit"
    ) {
      emitBracedExpr(name, value, d, sink);
      return;
    }
    // An event attribute holds any expression (a literal never reaches here; source refuses it).
    if (/^on[A-Z]/.test(name) && EXPR_KINDS.has(value.kind) && value.kind !== "Spread") {
      emitBracedExpr(name, value, d, sink);
      return;
    }
    validateAttrValue(value);
    if (BoolLit.is(value) && BoolLit.value(value) === "true") {
      sink.writeName(name, 0);
      return;
    }
    if (StrLit.is(value)) {
      sink.writeName(name, 0);
      sink.write("=");
      sink.enter(Attr.slots.value, () =>
        sink.withNode(value, () => sink.write(`"${escapeJsxAttribute(StrLit.value(value))}"`)),
      );
      return;
    }
    emitBracedExpr(name, value, d, sink);
  });
}

/** Whether `node` is a JSX text atom that ends with a space. */
function endsWithSpace(node: NormNode | undefined): boolean {
  return node !== undefined && JsxText.is(node) && jsxTextGlue(JsxText.text(node)).end;
}

/**
 * The text before a content child: a line break and `childPad`, or nothing when the child continues
 * the previous line because it is text starting with a space or follows text ending with one
 * (`jsxTextGlue`).
 */
function childLead(node: NormNode, previous: NormNode | undefined, childPad: string): string {
  return (JsxText.is(node) && jsxTextGlue(JsxText.text(node)).start) || endsWithSpace(previous)
    ? ""
    : childPad;
}

function element(
  node: NormNode,
  pad: string,
  d: number,
  sink: PrintSink,
  propCtx?: PropPrintCtx,
  span = true,
  lead = pad,
): void {
  if (d > MAX_NF_DEPTH) return failDepth();
  sink.observe(node);
  if (!Element.is(node)) {
    return failElementPrint(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      `printElement expects one well-formed Element, received ${node.kind}`,
    );
  }
  const tag = elementTag(Element.tag(node));
  // Attributes, then the `RefWire` (not an Attr; it prints `ref={ident}`), in print order.
  const attrs: { readonly node: NormNode; readonly path: readonly number[] }[] = [];
  const names = new Set<string>();
  Element.attrs(node).forEach((child, index) => {
    if (Attr.is(child)) {
      const name = Attr.name(child);
      if (name === undefined || names.has(name)) {
        return failElementPrint(
          "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
          `cannot print duplicate or unnamed element attribute ${name ?? "<missing>"}`,
        );
      }
      names.add(name);
    } else if (!SpreadAttr.is(child)) {
      return failElementPrint(
        "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        "cannot print malformed or misplaced SpreadAttr",
      );
    }
    attrs.push({ node: child, path: Element.attrPath(node, index) });
  });
  const ref = Element.ref(node);
  const refSlot = Element.refSlot(node);
  if (ref !== undefined && refSlot !== undefined) {
    const ident: NormNode | undefined = RefWire.target(ref);
    if (ident === undefined || !Ident.is(ident) || !isIdentAtom(Ident.name(ident))) {
      return failElementPrint(
        "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
        "cannot print malformed RefWire",
      );
    }
    attrs.push({ node: ref, path: [refSlot] });
  }
  const content = Element.content(node).map(
    (child: NormNode, index): { readonly node: NormNode; readonly index: number } => {
      if (
        child.kind !== "Element" &&
        child.kind !== "Fragment" &&
        child.kind !== "JsxText" &&
        child.kind !== "PropRead" &&
        !(EXPR_KINDS.has(child.kind) && child.kind !== "Spread")
      ) {
        return failElementPrint(
          "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
          `cannot print ${child.kind} as element content`,
        );
      }
      return { node: child, index: Element.contentChildSlot(node, index) };
    },
  );
  // Write indent first so the Element start is `<`, matching Babel
  // JSXElement.loc.start. The printed text is unchanged.
  sink.write(lead);
  const start = span ? sink.mark() : undefined;
  const ownerPath = sink.path;
  const multilineAttributes = sink.comments?.hasAttributes(ownerPath) ?? false;
  sink.write("<");
  sink.writeName(tag, 0);
  // Explicit type arguments (`<Select<Row> …>`) follow the tag; the closing
  // tag never repeats them.
  printCallTypeArguments(Element.typeArgList(node), Element.slots.typeArgList, sink);
  // The attribute list spans its attributes (not the `RefWire`), or the empty position after the tag.
  let attrsStart = sink.mark();
  let attrsEnd = attrsStart;
  for (const attr of attrs) {
    const name = Attr.is(attr.node) ? Attr.name(attr.node) : "";
    sink.comments?.attribute(ownerPath, name, "before", pad + INDENT, sink.commentSink);
    sink.write(multilineAttributes ? `\n${pad}${INDENT}` : " ");
    if (attr === attrs[0]) attrsStart = attrsEnd = sink.mark();
    enterPath(sink, attr.path, () => {
      if (RefWire.is(attr.node)) {
        const ident = RefWire.target(attr.node);
        sink.withNode(attr.node, () => {
          sink.write("ref={");
          sink.enter(RefWire.slots.target, () =>
            sink.withNode(ident, () => sink.writeIdent(ident)),
          );
          sink.write("}");
        });
        return;
      }
      const spread = attr.node;
      if (SpreadAttr.is(spread)) {
        sink.withNode(spread, () => {
          sink.write("{...");
          sink.enter(SpreadAttr.slots.value, () =>
            expr(SpreadAttr.value(spread), PREC_ASSIGN, d + 1, sink),
          );
          sink.write("}");
        });
        return;
      }
      attrText(attr.node, d, propCtx, tag, pad, sink, ownerPath);
    });
    if (!RefWire.is(attr.node)) attrsEnd = sink.mark();
    sink.comments?.attribute(ownerPath, name, "after", pad + INDENT, sink.commentSink);
  }
  sink.enter(Element.slots.attrList, () =>
    sink.record(Element.attrList(node), attrsStart, attrsEnd),
  );
  if (multilineAttributes) sink.write(`\n${pad}`);
  if (content.length === 0) {
    if (sink.comments?.hasJsx(ownerPath)) {
      sink.write(">");
      sink.comments.jsx(ownerPath, "before", sink.commentSink);
      sink.comments.jsx(ownerPath, "after", sink.commentSink);
      sink.write("</");
      sink.writeName(tag, 0, "closing");
      sink.write(">");
    } else sink.write(multilineAttributes ? "/>" : " />");
    if (start) sink.record(node, start);
    return;
  }
  sink.write(">");
  sink.comments?.jsx(ownerPath, "before", sink.commentSink);
  const childPad = pad + INDENT;
  for (const [position, child] of content.entries()) {
    // One child per line, except that an edge space of a text atom stays on its neighbour's line.
    const lineLead = childLead(child.node, content[position - 1]?.node, childPad);
    if (lineLead !== "") sink.write("\n");
    sink.enterUnit(child.index, childPad, (unitPad) => {
      const lead = lineLead === "" && unitPad === childPad ? "" : unitPad;
      if (child.node.kind === "Element") {
        element(child.node, unitPad, d + 1, sink, propCtx, true, lead);
        return;
      }
      if (child.node.kind === "Fragment") {
        fragment(child.node, unitPad, d + 1, sink, true, lead);
        return;
      }
      // A prop-path read expression child prints `{<spelling>}`.
      if (child.node.kind === "PropRead") {
        sink.write(`${lead}{`);
        sink.withNode(child.node, () => writePropRead(child.node, sink));
        sink.write("}");
        return;
      }
      // A platform template arrow prints the pinned form
      // `{(item) => (` / element / `)}` — the lift regenerates the arrow in
      // place, so this spelling is already the post-lift canonical text.
      if (child.node.kind === "Arrow") {
        if (platformSlotOf(tag, "children")?.kind === "template") {
          templateText(child.node, unitPad, d + 1, tag, sink, lead);
        } else {
          sink.write(`${lead}{`);
          expr(child.node, PREC_ASSIGN, d + 1, sink);
          sink.write("}");
        }
        return;
      }
      // Read-position expression children: print `{expr}` inline.
      const text = child.node;
      if (!JsxText.is(text)) {
        sink.write(`${lead}{`);
        expr(text, PREC_ASSIGN, d + 1, sink);
        sink.write("}");
        return;
      }
      refuseUnprintableJsxText(text, content[position - 1]?.node);
      sink.write(lead);
      sink.withNode(text, () => sink.write(escapeJsxText(JsxText.text(text))));
    });
  }
  if (!endsWithSpace(content.at(-1)?.node)) sink.write(`\n${pad}`);
  sink.comments?.jsx(ownerPath, "after", sink.commentSink);
  sink.write("</");
  sink.writeName(tag, 0, "closing");
  sink.write(">");
  if (start) sink.record(node, start);
}

function fragment(
  node: NormNode,
  pad: string,
  d: number,
  sink: PrintSink,
  span = true,
  lead = pad,
): void {
  if (d > MAX_NF_DEPTH) return failDepth();
  if (!Fragment.is(node)) {
    return failElementPrint(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      `print fragment expects one well-formed Fragment, received ${node.kind}`,
    );
  }
  if (!sink.inComponentContext) {
    return failElementPrint(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      "cannot print a fragment outside a component body",
    );
  }
  sink.observe(node);
  sink.write(lead);
  const start = span ? sink.mark() : undefined;
  const ownerPath = sink.path;
  const count = Fragment.contentChildCount(node);
  if (count === 0) {
    sink.write("<>");
    sink.comments?.jsx(ownerPath, "before", sink.commentSink);
    sink.comments?.jsx(ownerPath, "after", sink.commentSink);
    sink.write("</>");
    if (start) sink.record(node, start);
    return;
  }
  sink.write("<>");
  sink.comments?.jsx(ownerPath, "before", sink.commentSink);
  const childPad = pad + INDENT;
  // A content child's list index is its child index.
  for (let index = 0; index < count; index += 1) {
    const child: NormNode = Fragment.contentChild(node, index);
    const lineLead = childLead(
      child,
      index > 0 ? Fragment.contentChild(node, index - 1) : undefined,
      childPad,
    );
    if (lineLead !== "") sink.write("\n");
    sink.enterUnit(index, childPad, (unitPad) => {
      const lead = lineLead === "" && unitPad === childPad ? "" : unitPad;
      if (child.kind === "Element") {
        element(child, unitPad, d + 1, sink, undefined, true, lead);
        return;
      }
      if (child.kind === "Fragment") {
        fragment(child, unitPad, d + 1, sink, true, lead);
        return;
      }
      if (child.kind === "PropRead") {
        sink.write(`${lead}{`);
        sink.withNode(child, () => writePropRead(child, sink));
        sink.write("}");
        return;
      }
      if (child.kind !== "JsxText") {
        if (!EXPR_KINDS.has(child.kind) || child.kind === "Spread") {
          return failElementPrint(
            "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
            `cannot print ${child.kind} as fragment content`,
          );
        }
        sink.write(`${lead}{`);
        expr(child, PREC_ASSIGN, d + 1, sink);
        sink.write("}");
        return;
      }
      refuseUnprintableJsxText(
        child,
        index > 0 ? Fragment.contentChild(node, index - 1) : undefined,
      );
      sink.write(lead);
      sink.withNode(child, () => sink.write(escapeJsxText(JsxText.text(child))));
    });
  }
  if (!endsWithSpace(Fragment.contentChild(node, count - 1))) sink.write(`\n${pad}`);
  sink.comments?.jsx(ownerPath, "after", sink.commentSink);
  sink.write("</>");
  if (start) sink.record(node, start);
}

/**
 * The pinned print of a `<For>` template arrow child: its parameters open
 * their own prop-print scope — reads inside the body
 * print as the bare item spelling (`{label}`, `task={task}`). Enclosing reads
 * keep their owning scope, and a zero-parameter callback adds no item binding.
 */
function templateText(
  node: NormNode & { readonly kind: "Arrow" },
  pad: string,
  d: number,
  tag: string,
  sink: PrintSink,
  lead = pad,
): void {
  if (platformSlotOf(tag, "children")?.kind !== "template") {
    return failElementPrint(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      "cannot print an arrow element child outside a platform template slot",
    );
  }
  const paramList = Arrow.params(node);
  const paramNames = ParamList.params(paramList).flatMap((param) =>
    Param.is(param) ? [Param.name(param)] : [...bindingNames(PatternParam.pattern(param))],
  );
  if (paramNames.some((name) => !isIdentAtom(name))) {
    return failElementPrint(
      "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
      "cannot print a template arrow with a non-identifier binder",
    );
  }
  const body = Arrow.body(node);
  const nameSet = new Set(paramNames);
  const itemCtx: PropPrintCtx = {
    annotated: false,
    localOf: (prop) => (nameSet.has(prop) ? prop : undefined),
    template: true,
  };
  sink.write(`${lead}{`);
  sink.withNode(node, () => {
    typeParamsText(node, sink, { arrow: true });
    sink.write("(");
    // Defaults read the parameters, like the body.
    sink.enter(Arrow.slots.params, () =>
      sink.withPropContext(itemCtx, () => paramsText(paramList, sink)),
    );
    sink.write(")");
    sink.enter(Arrow.slots.returnType, () => arrowReturnType(Arrow.returnType(node), sink));
    sink.write(" => ");
    sink.enter(Arrow.slots.body, () =>
      sink.withPropContext(itemCtx, () => {
        if (body.kind === "Block") {
          block(body, pad, d, sink);
        } else if (body.kind === "Element" || body.kind === "Fragment") {
          sink.write("(\n");
          if (body.kind === "Fragment") fragment(body, pad + INDENT, d, sink);
          else element(body, pad + INDENT, d, sink, itemCtx);
          sink.write(`\n${pad})`);
        } else if (startsWithObjectLit(body)) {
          sink.write("(");
          expr(body, PREC_ASSIGN, d, sink);
          sink.write(")");
        } else {
          expr(body, PREC_ASSIGN, d, sink);
        }
      }),
    );
  });
  sink.write("}");
}

export function printElement(
  node: NormNode,
  pad: string,
  specifiers: PrintImportSpecifiersV1,
): string {
  const sink = new PrintSink();
  sink.importSpecifier = importSpecifierSpelling(specifiers);
  try {
    element(node, pad, 0, sink);
  } catch (error) {
    if (error instanceof RangeError) return failDepth();
    throw error;
  }
  return sink.text;
}

function block(
  node: NormNode,
  pad: string,
  d: number,
  sink: PrintSink,
  componentRoot = false,
): void {
  if (!Block.is(node)) throw new Error(`printer: ${node.kind} is not a block`);
  sink.observe(node);
  const start = sink.mark();
  const emit = (): void => {
    const count = Block.statementCount(node);
    if (count === 0) {
      sink.write("{");
      sink.comments?.emptyBlock(sink.path, pad, sink.commentSink);
      sink.inlineComments("inside");
      sink.write("}");
      return;
    }
    sink.write("{\n");
    // A statement's list index is its child index.
    for (let i = 0; i < count; i += 1) {
      const s = Block.statement(node, i);
      if (i > 0) sink.write("\n");
      sink.enterUnit(i, pad + INDENT, (unitPad) => stmt(s, unitPad, d, sink));
    }
    sink.write(`\n${pad}}`);
  };
  if (componentRoot) emit();
  else sink.withPropShadows(collectScopeBindings(node), emit);
  sink.record(node, start);
}

function isExported(node: NormNode): boolean {
  return node.exported === true;
}

function isDefaultExported(node: NormNode): boolean {
  return node.defaultExport === true;
}

/** Canonical declaration prefix. A dual binding prints its default alias afterward. */
function exportPrefix(node: NormNode, pad: string): string {
  if (pad !== "") return "";
  if (isDefaultExported(node) && !isExported(node)) return "export default ";
  return isExported(node) ? "export " : "";
}

function declarationStart(node: NormNode, pad: string, keyword: string, sink: PrintSink): void {
  sink.write(`${pad}${exportPrefix(node, pad)}`);
  sink.inlineComments("export-end");
  sink.write(keyword);
  sink.inlineComments("declaration-name");
}

/**
 * A `get`-marked server `FuncDecl` as its definition, `const f = GET(async (...) => { "use server"; ... });`
 * or `const f = GET(async function f(...) { "use server"; ... });`. The callee is the module's `GET`
 * import (`moduleEntityMarkerNames`).
 */
function getDefinition(
  node: NormNodeOf<"FuncDecl">,
  arrow: boolean,
  asyncKw: string,
  pad: string,
  dd: number,
  sink: PrintSink,
): void {
  const name = FuncDecl.name(node);
  const functionShadows = collectScopeBindings(node);
  declarationStart(node, pad, "const ", sink);
  sink.writeName(name, 0);
  sink.write(` = ${sink.entityMarkerName("get") ?? "GET"}(${asyncKw}`);
  if (arrow) {
    typeParamsText(node, sink, { arrow: true });
  } else {
    sink.write(`function ${name}`);
    typeParamsText(node, sink);
  }
  sink.write("(");
  sink.enter(FuncDecl.slots.params, () =>
    sink.withPropShadows(functionShadows, () => paramsText(FuncDecl.params(node), sink)),
  );
  sink.write(")");
  sink.enter(FuncDecl.slots.returnType, () =>
    arrow
      ? arrowReturnType(FuncDecl.returnType(node), sink)
      : typeAnn(FuncDecl.returnType(node), sink),
  );
  sink.write(arrow ? " => " : " ");
  const body = FuncDecl.body(node);
  const inner = pad + INDENT;
  // The body block spans from its brace, as normalization records it.
  const bodyStart = sink.mark();
  sink.write("{\n");
  sink.write(`${inner}"use server";`);
  sink.enter(FuncDecl.slots.body, () =>
    sink.withPropShadows(functionShadows, () => {
      Block.statements(body).forEach((statement, i) => {
        sink.write("\n");
        sink.enterUnit(i, inner, (unitPad) => stmt(statement, unitPad, dd, sink));
      });
    }),
  );
  sink.write(`\n${pad}}`);
  sink.enter(FuncDecl.slots.body, () => sink.record(body, bodyStart));
  sink.write(");");
}

function functionDeclarationStart(
  node: NormNodeOf<"FuncDecl">,
  pad: string,
  asyncKeyword: string,
  star: string,
  sink: PrintSink,
): void {
  sink.write(`${pad}${exportPrefix(node, pad)}`);
  sink.inlineComments("export-end");
  sink.write(asyncKeyword);
  sink.inlineComments("async-end");
  sink.write("function");
  sink.inlineComments("function-end");
  sink.write(`${star} `);
  sink.inlineComments("declaration-name");
  sink.writeName(FuncDecl.name(node), 0);
  typeParamsText(node, sink);
  sink.inlineComments("parameters-open");
}

/**
 * Whether `printModule` writes `export default <name>;` for this statement after the statements.
 * A `const` arrow component cannot carry `export default` itself, so its default export is an alias.
 */
export function printsDefaultAlias(node: NormNode): boolean {
  return (
    isDefaultExported(node) &&
    (isExported(node) || (ComponentDecl.is(node) && ComponentDecl.arrow(node)))
  );
}

/** `index`: the statement's index in the module, or undefined when the sink stands at the statement. */
function printDefaultAlias(node: NormNode, index: number | undefined, sink: PrintSink): void {
  if (!printsDefaultAlias(node)) return;
  // `validateNode` admits a default export only on a module `FuncDecl` or `ComponentDecl`.
  const name = FuncDecl.is(node)
    ? FuncDecl.name(node)
    : ComponentDecl.is(node)
      ? ComponentDecl.name(node)
      : failElementPrint(
          "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD",
          `cannot print a default export of ${node.kind}`,
        );
  sink.write("\nexport default ");
  if (index === undefined) sink.writeName(name, 0, "export");
  else sink.enter(index, () => sink.writeName(name, 0, "export"));
  sink.write(";");
}

/** Binding target / pattern piece. Not an expression — no prec() rung. */
function bindingTarget(node: NormNode, d: number, sink: PrintSink): void {
  if (d > MAX_NF_DEPTH) return failDepth();
  sink.observe(node);
  const start = sink.mark();
  // Initializer is an AssignmentExpression; PREC_ASSIGN so `a = b + c`
  // does not grow parens, while `a = (b, c)` / assignment does.
  const writeDef = (def: NormNode | undefined, slot: number): void => {
    if (def === undefined) return;
    sink.write(" = ");
    sink.enter(slot, () => expr(def, PREC_ASSIGN, d + 1, sink));
  };
  // The `PatternProp` split forms dispatch through their guards before the kind switch.
  if (PatternDefault.is(node)) {
    sink.enter(PatternDefault.slots.target, () =>
      bindingTarget(PatternDefault.target(node), d + 1, sink),
    );
    writeDef(PatternDefault.default(node), PatternDefault.slots.default);
  } else if (PatternProp.is(node)) {
    const key = PatternProp.key(node)!;
    const target = PatternProp.target(node);
    const keyText = IDENT_RE.test(key) ? key : JSON.stringify(key);
    if (Ident.is(target) && Ident.name(target) === key) {
      sink.enter(PatternProp.slots.target, () =>
        sink.withNode(target, () => sink.writeIdent(target, "binding")),
      );
    } else {
      if (keyText === key) sink.writeName(key, 0);
      else sink.write(keyText);
      sink.write(": ");
      sink.enter(PatternProp.slots.target, () => bindingTarget(target, d + 1, sink));
    }
    writeDef(PatternProp.default(node), PatternProp.slots.default);
  } else
    switch (node.kind) {
      case "Ident":
        sink.writeIdent(node, "binding");
        if (sink.recordsNames) sink.recordName(sink.sitePath, Ident.name(node), 0);
        break;
      case "ArrayPattern": {
        sink.write("[");
        // An element's list index is its child index; a hole is a `Missing` element.
        const count = ArrayPattern.elementCount(node);
        for (let i = 0; i < count; i += 1) {
          const el: NormNode = ArrayPattern.element(node, i);
          if (i > 0) sink.write(", ");
          if (el.kind !== "Missing") sink.enter(i, () => bindingTarget(el, d + 1, sink));
        }
        // `[a, ]` is a trailing comma (one element). A trailing hole needs `[a, ,]`.
        if (count > 0 && ArrayPattern.element(node, count - 1).kind === "Missing") {
          sink.write(",");
        }
        sink.write("]");
        break;
      }
      case "ObjectPattern": {
        const count = ObjectPattern.propertyCount(node);
        if (count === 0) {
          sink.write("{");
          sink.inlineComments("inside");
          sink.write("}");
          break;
        }
        sink.write("{ ");
        // A property's list index is its child index.
        for (let i = 0; i < count; i += 1) {
          const el = ObjectPattern.property(node, i);
          if (i > 0) sink.write(", ");
          sink.enter(i, () => bindingTarget(el, d + 1, sink));
        }
        sink.write(" }");
        break;
      }
      case "RestElement":
        sink.write("...");
        sink.enter(RestElement.slots.target, () =>
          bindingTarget(RestElement.target(node), d + 1, sink),
        );
        break;
      default:
        throw new Error(`printer: ${node.kind} is not a binding target`);
    }
  sink.record(node, start);
}

/**
 * An assignment target: a reference at postfix precedence, or a destructuring pattern whose
 * leaves are references (`[a, o.b = 1] = …`). Not an expression rung of its own.
 */
function assignTarget(node: NormNode, d: number, sink: PrintSink): void {
  if (d > MAX_NF_DEPTH) return failDepth();
  if (!AssignArrayPattern.is(node) && !AssignObjectPattern.is(node)) {
    return expr(node, PREC_POSTFIX, d, sink);
  }
  sink.observe(node);
  const start = sink.mark();
  const writeDef = (def: NormNode | undefined, slot: number): void => {
    if (def === undefined) return;
    sink.write(" = ");
    sink.enter(slot, () => expr(def, PREC_ASSIGN, d + 1, sink));
  };
  const member = (el: NormNode): void => {
    sink.observe(el);
    const at = sink.mark();
    if (AssignRest.is(el)) {
      sink.write("...");
      sink.enter(AssignRest.slots.target, () => assignTarget(AssignRest.target(el), d + 1, sink));
    } else if (AssignDefault.is(el)) {
      sink.enter(AssignDefault.slots.target, () =>
        assignTarget(AssignDefault.target(el), d + 1, sink),
      );
      writeDef(AssignDefault.default(el), AssignDefault.slots.default);
    } else if (AssignPatternProp.is(el)) {
      const key = AssignPatternProp.key(el)!;
      const target = AssignPatternProp.target(el);
      if (Ident.is(target) && Ident.name(target) === key) {
        sink.enter(AssignPatternProp.slots.target, () => expr(target, PREC_POSTFIX, d + 1, sink));
      } else {
        if (IDENT_RE.test(key)) sink.writeName(key, 0);
        else sink.write(JSON.stringify(key));
        sink.write(": ");
        sink.enter(AssignPatternProp.slots.target, () => assignTarget(target, d + 1, sink));
      }
      writeDef(AssignPatternProp.default(el), AssignPatternProp.slots.default);
    } else {
      return assignTarget(el, d + 1, sink);
    }
    sink.record(el, at);
  };
  if (AssignArrayPattern.is(node)) {
    const elements = AssignArrayPattern.elements(node);
    sink.write("[");
    elements.forEach((el, i) => {
      if (i > 0) sink.write(", ");
      if (el.kind !== "Missing") sink.enter(i, () => member(el));
    });
    // A trailing hole needs its own comma: `[a, ,]`.
    if (elements.at(-1)?.kind === "Missing") sink.write(",");
    sink.write("]");
  } else {
    const properties = AssignObjectPattern.properties(node);
    sink.write(properties.length === 0 ? "{" : "{ ");
    properties.forEach((el, i) => {
      if (i > 0) sink.write(", ");
      sink.enter(i, () => member(el));
    });
    sink.write(properties.length === 0 ? "}" : " }");
  }
  sink.record(node, start);
}

function emitServerArrowBody(
  source: SplitNodeOf<"InlineServerFunction">,
  pad: string,
  dd: number,
  sink: PrintSink,
): void {
  const body = InlineServerFunction.body(source);
  const inner = pad + INDENT;
  sink.withNode(source, () => {
    if (InlineServerFunction.async(source)) sink.write("async ");
    typeParamsText(source, sink, { arrow: true });
    sink.write("(");
    sink.enter(InlineServerFunction.slots.params, () =>
      paramsText(InlineServerFunction.params(source), sink),
    );
    sink.write(")");
    sink.enter(InlineServerFunction.slots.returnType, () =>
      arrowReturnType(InlineServerFunction.returnType(source), sink),
    );
    sink.write(" => ");
    const bodyStart = sink.mark();
    sink.write("{\n");
    sink.write(`${inner}"use server";`);
    sink.enter(InlineServerFunction.slots.body, () => {
      Block.statements(body).forEach((statement, i) => {
        sink.write("\n");
        sink.enterUnit(i, inner, (unitPad) => stmt(statement, unitPad, dd, sink));
      });
    });
    sink.write(`\n${pad}}`);
    sink.enter(InlineServerFunction.slots.body, () => sink.record(body, bodyStart));
  });
}

function switchClause(node: NormNode, pad: string, d: number, sink: PrintSink): void {
  if (d > MAX_NF_DEPTH) return failDepth();
  sink.observe(node);
  const start = sink.mark();
  const bodyPad = pad + INDENT;
  const statements = (
    count: number,
    statementAt: (i: number) => NormNode,
    slotOf: (i: number) => number,
  ): void => {
    for (let i = 0; i < count; i++) {
      sink.write("\n");
      sink.enterUnit(slotOf(i), bodyPad, (unitPad) => stmt(statementAt(i), unitPad, d + 1, sink));
    }
  };
  if (Case.is(node)) {
    sink.write(`${pad}case `);
    sink.enter(Case.slots.test, () => expr(Case.test(node), PREC_ASSIGN, d + 1, sink));
    sink.write(":");
    statements(
      Case.statementCount(node),
      (i) => Case.statement(node, i),
      (i) => Case.statementSlot(node, i),
    );
  } else if (Default.is(node)) {
    sink.write(`${pad}default:`);
    statements(
      Default.statementCount(node),
      (i) => Default.statement(node, i),
      (i) => Default.statementSlot(node, i),
    );
  } else {
    throw new Error(`printer: SwitchStmt child ${node.kind} is not a case or default clause`);
  }
  sink.record(node, start);
}

/**
 * Does `node` contain a Binary `in`, where a `for` initializer must parenthesize? Structural walk
 *: printed text; a type subtree holds no `Binary`.
 */
const containsInOperator = (node: NormNode): boolean =>
  (Binary.is(node) && Binary.op(node) === "in") || someChild(node, containsInOperator);

/** Statements whose kind a split shares, dispatched through their guards before the kind switch. */
function splitStmt(node: NormNode, pad: string, dd: number, sink: PrintSink): boolean {
  if (InlineServerFunction.is(node)) {
    throw new Error("printer: an InlineServerFunction is printed only as an expression");
  }
  if (InlineServerCallableDecl.is(node)) {
    const exportKw = exportPrefix(node, pad);
    const inner = pad + INDENT;
    sink.write(`${pad}${exportKw}async function `);
    sink.writeName(InlineServerCallableDecl.name(node), 0);
    typeParamsText(node, sink);
    sink.write("(");
    sink.enter(InlineServerCallableDecl.slots.params, () =>
      paramsText(InlineServerCallableDecl.params(node), sink),
    );
    sink.write(")");
    sink.enter(InlineServerCallableDecl.slots.returnType, () =>
      typeAnn(InlineServerCallableDecl.returnType(node), sink),
    );
    sink.write(" {\n");
    sink.write(`${inner}"use server";`);
    sink.enter(InlineServerCallableDecl.slots.body, () => {
      Block.statements(InlineServerCallableDecl.body(node)).forEach((statement, i) => {
        sink.write("\n");
        sink.enterUnit(i, inner, (unitPad) => stmt(statement, unitPad, dd, sink));
      });
    });
    sink.write(`\n${pad}}`);
    return true;
  }
  if (NamespaceImportDecl.is(node)) {
    // A comment inside the statement prints at its token slot (source-comments.ts `importCommentSlot`).
    const path = sink.comments === undefined ? "" : sink.path;
    sink.write(pad);
    sink.write("import");
    sink.write(" ");
    importSlot(sink, path, "import-keyword");
    if (NamespaceImportDecl.mode(node) === "type") {
      sink.write("type");
      sink.write(" ");
      importSlot(sink, path, "import-type");
    }
    sink.write("*");
    sink.write(" ");
    importSlot(sink, path, "import-star");
    sink.write("as");
    sink.write(" ");
    importSlot(sink, path, "import-as");
    sink.write(NamespaceImportDecl.local(node));
    sink.write(" ");
    importSlot(sink, path, "import-local");
    sink.write("from");
    sink.write(" ");
    importSlot(sink, path, "import-from");
    sink.write(JSON.stringify(sink.importSpecifier(importTargetOf(node)!)));
    importSlot(sink, path, "import-specifier");
    sink.write(";");
    return true;
  }
  if (ImportDecl.is(node)) {
    sink.write(pad);
    writeImportDecl(sink, node);
    return true;
  }
  if (SideEffectImport.is(node)) {
    const path = sink.comments === undefined ? "" : sink.path;
    sink.write(pad);
    sink.write("import");
    sink.write(" ");
    importSlot(sink, path, "import-keyword");
    sink.write(JSON.stringify(sink.importSpecifier(importTargetOf(node)!)));
    importSlot(sink, path, "import-specifier");
    sink.write(";");
    return true;
  }
  return false;
}

/**
 * Write a marker comment line (`pad`, the comment, a line feed), record where the comment stands,
 * and record the comment as the span of `marker`, the child at `slot`.
 */
function writeMarker(
  sink: PrintSink,
  pad: string,
  line: string,
  marker: NormNode,
  slot: number,
): void {
  const start = sink.mark();
  sink.write(line);
  const end = sink.offset - 1;
  sink.markers.push({ start: end - (line.length - pad.length - 1), end });
  sink.enter(slot, () => sink.record(marker, start));
}

function stmt(node: NormNode, pad: string, d: number, sink: PrintSink): void {
  if (d > MAX_NF_DEPTH) return failDepth();
  sink.comments?.before(sink.path, pad, sink.commentSink);
  const marker = instanceMetadataV1(node);
  if (marker !== undefined) {
    const slot = 31 - Math.clz32(METADATA_CHILD_MASK[node.kind]);
    if (Instance.is(marker)) {
      writeMarker(
        sink,
        pad,
        `${pad}/** ${instanceMarkerBodyV1(Instance.id(marker), catalogRecordDigestOfNodeV1(marker))} */\n`,
        marker,
        slot,
      );
    } else {
      writeMarker(
        sink,
        pad,
        `${pad}/** @template-instance-member ${InstanceMember.id(marker)} ${InstanceMember.key(marker)} ${InstanceMember.use(marker)} */\n`,
        marker,
        slot,
      );
    }
  }
  sink.observe(node);
  const dd = d + 1;
  const start = sink.mark();
  if (!splitStmt(node, pad, dd, sink))
    switch (node.kind) {
      case "Block":
        sink.write(pad);
        // block owns this occurrence's span, including its nested statements.
        block(node, pad, dd, sink);
        return;
      case "VarDecl": {
        const init: NormNode | undefined = VarDecl.init(node);
        declarationStart(node, pad, `${VarDecl.declKind(node)} `, sink);
        sink.enter(VarDecl.slots.target, () => bindingTarget(VarDecl.target(node), dd, sink));
        sink.enter(VarDecl.slots.type, () => typeAnn(VarDecl.type(node), sink));
        if (init === undefined) {
          sink.write(";");
          break;
        }
        if (init.kind === "Element" || init.kind === "Fragment") {
          sink.write(" ");
          sink.inlineComments("initializer");
          sink.write("= (\n");
          sink.enter(VarDecl.slots.init, () => {
            if (init.kind === "Fragment") fragment(init, pad + INDENT, dd, sink);
            else element(init, pad + INDENT, dd, sink);
          });
          sink.write(`\n${pad});`);
          break;
        }
        sink.write(" ");
        sink.inlineComments("initializer");
        sink.write("= ");
        sink.enter(VarDecl.slots.init, () => expr(init, PREC_ASSIGN, dd, sink));
        sink.write(";");
        break;
      }
      case "ExprStmt": {
        const e: NormNode = ExprStmt.expression(node);
        sink.write(pad);
        sink.enter(ExprStmt.slots.expression, () => {
          if (startsWithObjectLit(e) || startsWithFunctionExpr(e)) {
            sink.write("(");
            expr(e, 0, dd, sink);
            sink.write(")");
          } else {
            expr(e, 0, dd, sink);
          }
        });
        sink.write(";");
        break;
      }
      case "Return": {
        const value = Return.value(node);
        if (value === undefined) {
          sink.write(`${pad}return;`);
          break;
        }
        if (value.kind === "Element" || value.kind === "Fragment") {
          sink.write(`${pad}return (\n`);
          sink.enter(Return.slots.value, () => {
            if (value.kind === "Fragment") fragment(value, pad + INDENT, dd, sink);
            else element(value, pad + INDENT, dd, sink);
          });
          sink.write(`\n${pad});`);
          break;
        }
        sink.write(`${pad}return `);
        sink.withoutLeadingCommentLineBreak(() =>
          sink.enter(Return.slots.value, () => expr(value, PREC_ASSIGN, dd, sink)),
        );
        sink.write(";");
        break;
      }
      case "Throw":
        sink.write(`${pad}throw `);
        sink.withoutLeadingCommentLineBreak(() =>
          sink.enter(Throw.slots.value, () => expr(Throw.value(node), PREC_ASSIGN, dd, sink)),
        );
        sink.write(";");
        break;
      case "Try": {
        const catchBinding = Try.catchBinding(node);
        const catchType = Try.catchType(node);
        const catchBlock = Try.catchBlock(node);
        const finallyBlock = Try.finallyBlock(node);
        sink.write(`${pad}try `);
        sink.enter(Try.slots.block, () => block(Try.block(node), pad, dd, sink));
        if (catchBlock !== undefined) {
          if (catchBinding === undefined) {
            sink.write(" catch ");
          } else {
            sink.write(" catch (");
            sink.enter(Try.slots.catchBinding, () =>
              sink.withPropShadows(collectScopeBindings(node), () =>
                bindingTarget(catchBinding, dd, sink),
              ),
            );
            if (catchType !== undefined)
              sink.enter(Try.slots.catchType, () => typeAnn(catchType, sink));
            sink.write(") ");
          }
          sink.enter(Try.slots.catchBlock, () =>
            sink.withPropShadows(collectScopeBindings(node), () =>
              block(catchBlock, pad, dd, sink),
            ),
          );
        }
        if (finallyBlock !== undefined) {
          sink.write(" finally ");
          sink.enter(Try.slots.finallyBlock, () => block(finallyBlock, pad, dd, sink));
        }
        break;
      }
      case "If": {
        const els = If.alternate(node);
        sink.write(`${pad}if (`);
        sink.enter(If.slots.test, () => expr(If.test(node), 0, dd, sink));
        sink.write(") ");
        sink.enter(If.slots.consequent, () => block(If.consequent(node), pad, dd, sink));
        if (els !== undefined) {
          sink.write(" else ");
          sink.enter(If.slots.alternate, () => block(els, pad, dd, sink));
        }
        break;
      }
      case "While":
        sink.write(`${pad}while (`);
        sink.enter(While.slots.test, () => expr(While.test(node), 0, dd, sink));
        sink.write(") ");
        sink.enter(While.slots.body, () => block(While.body(node), pad, dd, sink));
        break;
      case "ForOf": {
        const awaitKw = ForOf.await(node) ? "await " : "";
        const loopShadows = collectScopeBindings(node);
        sink.write(`${pad}for ${awaitKw}(${ForOf.declKind(node)} `);
        sink.enter(ForOf.slots.target, () =>
          sink.withPropShadows(loopShadows, () => bindingTarget(ForOf.target(node), dd, sink)),
        );
        sink.write(" of ");
        sink.enter(ForOf.slots.iterable, () =>
          sink.withPropShadows(loopShadows, () =>
            expr(ForOf.iterable(node), PREC_ASSIGN, dd, sink),
          ),
        );
        sink.write(") ");
        sink.enter(ForOf.slots.body, () =>
          sink.withPropShadows(loopShadows, () => block(ForOf.body(node), pad, dd, sink)),
        );
        break;
      }
      case "For": {
        const test = For.test(node);
        const update = For.update(node);
        const initExpression = For.initExpression(node);
        const loopShadows = collectScopeBindings(node);
        // A `for` initializer may not contain a bare `in` operator (it would
        // parse as `for…in`), so such an initializer is parenthesized.
        const initExpr = (value: NormNode): void => {
          if (containsInOperator(value)) {
            sink.write("(");
            expr(value, 0, dd, sink);
            sink.write(")");
          } else {
            expr(value, PREC_ASSIGN, dd, sink);
          }
        };
        sink.write(`${pad}for (`);
        sink.withPropShadows(loopShadows, () => {
          const listStart = sink.mark();
          For.initDeclarations(node).forEach((init, index) => {
            if (index > 0) sink.write(", ");
            enterPath(sink, For.initDeclarationPath(node, index), () => {
              const value = VarDecl.init(init);
              sink.observe(init);
              const initStart = sink.mark();
              if (index === 0) sink.write(`${VarDecl.declKind(init)} `);
              sink.enter(VarDecl.slots.target, () =>
                bindingTarget(VarDecl.target(init), dd + 1, sink),
              );
              sink.enter(VarDecl.slots.type, () => typeAnn(VarDecl.type(init), sink));
              if (value !== undefined) {
                sink.write(" = ");
                sink.enter(VarDecl.slots.init, () => initExpr(value));
              }
              sink.record(init, initStart);
            });
          });
          if (For.initDeclarations(node).length > 0)
            recordList(sink, For.slots.init, For.init(node), listStart);
          const initExpressionSlot = For.initExpressionSlot(node);
          if (initExpression !== undefined && initExpressionSlot !== undefined) {
            sink.enter(initExpressionSlot, () => initExpr(initExpression));
          }
          sink.write(";");
          const testSlot = For.testSlot(node);
          if (test !== undefined && testSlot !== undefined) {
            sink.write(" ");
            sink.enter(testSlot, () => expr(test, 0, dd, sink));
          }
          sink.write(";");
          const updateSlot = For.updateSlot(node);
          if (update !== undefined && updateSlot !== undefined) {
            sink.write(" ");
            sink.enter(updateSlot, () => expr(update, 0, dd, sink));
          }
          sink.write(") ");
          sink.enter(For.bodySlot(node), () => block(For.body(node), pad, dd, sink));
        });
        break;
      }
      case "SwitchStmt": {
        const discriminant: NormNode | undefined = SwitchStmt.discriminant(node);
        if (discriminant === undefined) {
          throw new Error("printer: SwitchStmt has no discriminant");
        }
        sink.write(`${pad}switch (`);
        sink.enter(SwitchStmt.slots.discriminant, () => expr(discriminant, PREC_ASSIGN, dd, sink));
        sink.write(") {");
        const switchShadows = collectScopeBindings(node);
        // Clauses are every child after the discriminant, at their raw child indexes.
        for (let i = 0; i < childCount(node); i++) {
          if (i === SwitchStmt.slots.discriminant) continue;
          const clause = childAt(node, i);
          sink.write("\n");
          sink.enter(i, () =>
            sink.withPropShadows(switchShadows, () => switchClause(clause, pad + INDENT, dd, sink)),
          );
        }
        if (SwitchStmt.clauseCount(node) === 0) {
          sink.write("}");
        } else {
          sink.write(`\n${pad}}`);
        }
        break;
      }
      case "Break":
        sink.write(`${pad}break;`);
        break;
      case "Continue":
        sink.write(`${pad}continue;`);
        break;
      case "FuncOverload": {
        sink.write(`${pad}${FuncOverload.export(node) ? "export " : ""}function `);
        sink.writeName(FuncOverload.name(node), 0);
        sink.enter(FuncOverload.slots.signature, () =>
          printTypeMember(FuncOverload.signature(node), ";", sink.typeSink),
        );
        break;
      }
      case "FuncDecl": {
        const paramList = FuncDecl.params(node);
        const ret = FuncDecl.returnType(node);
        const body = FuncDecl.body(node);
        const functionShadows = collectScopeBindings(node);
        const flavor = FuncDecl.flavor(node);
        const serverTier = FuncDecl.serverTier(node);
        // A server-tier function prints `async` only for the plain async flavor.
        const asyncKw =
          flavor === "async" || (!serverTier && flavor === ASYNC_GENERATOR_ATOM) ? "async " : "";
        const star =
          (!serverTier && (flavor === GENERATOR_ATOM || flavor === ASYNC_GENERATOR_ATOM)) ||
          isGeneratorFunction(node)
            ? "*"
            : "";
        const get = FuncDecl.get(node);
        if (get !== undefined) {
          getDefinition(node, get === GET_ARROW_ATOM, asyncKw, pad, dd, sink);
          break;
        }
        // The declared tier prints back as the directive it was
        // authored as — the atom is where the NF keeps it, never a body statement.
        if (!isServerTierFunction(node)) {
          sink.withClientCallableValues(() => {
            functionDeclarationStart(node, pad, asyncKw, star, sink);
            sink.write("(");
            sink.enter(FuncDecl.slots.params, () =>
              sink.withPropShadows(functionShadows, () => paramsText(paramList, sink)),
            );
            sink.write(")");
            sink.enter(FuncDecl.slots.returnType, () => typeAnn(ret, sink));
            sink.write(" ");
            sink.enter(FuncDecl.slots.body, () =>
              sink.withPropShadows(functionShadows, () => block(body, pad, dd, sink)),
            );
          });
          break;
        }
        functionDeclarationStart(node, pad, asyncKw, star, sink);
        sink.write("(");
        sink.enter(FuncDecl.slots.params, () =>
          sink.withPropShadows(functionShadows, () => paramsText(paramList, sink)),
        );
        sink.write(")");
        sink.enter(FuncDecl.slots.returnType, () => typeAnn(ret, sink));
        // The module directive already declares an exported function's tier.
        if (sink.serverModule && node.exported === true) {
          sink.write(" ");
          sink.enter(FuncDecl.slots.body, () =>
            sink.withPropShadows(functionShadows, () => block(body, pad, dd, sink)),
          );
          break;
        }
        const inner = pad + INDENT;
        sink.write(" ");
        // The body block spans from its brace, as normalization records it.
        const bodyStart = sink.mark();
        sink.write("{\n");
        sink.write(`${inner}"use server";`);
        sink.enter(FuncDecl.slots.body, () =>
          sink.withPropShadows(functionShadows, () => {
            Block.statements(body).forEach((statement, i) => {
              sink.write("\n");
              sink.enterUnit(i, inner, (unitPad) => stmt(statement, unitPad, dd, sink));
            });
          }),
        );
        sink.write(`\n${pad}}`);
        sink.enter(FuncDecl.slots.body, () => sink.record(body, bodyStart));
        break;
      }
      case "CoreActionDecl":
      case "RouterClientActionDecl":
      case "RouterServerActionDecl":
      case "RouterClientQueryDecl":
      case "RouterServerQueryDecl": {
        const { name, call, callSlot, options } = RouterDeclaration.is(node)
          ? {
              name: RouterDeclaration.name(node),
              call: RouterDeclaration.call(node),
              callSlot: RouterDeclaration.slots.call,
              options: RouterDeclaration.options(node),
            }
          : {
              name: CoreActionDecl.name(node),
              call: CoreActionDecl.call(node),
              callSlot: CoreActionDecl.slots.call,
              options: undefined,
            };
        // The live-refresh or optimism wrapper call names its handle.
        const wrapper = RouterQueryDeclaration.is(node)
          ? RouterQueryDeclaration.liveRefreshHandle(node)
          : RouterActionDeclaration.is(node)
            ? RouterActionDeclaration.optimismHandle(node)
            : undefined;
        const exportKw = exportPrefix(node, pad);
        sink.write(`${pad}${exportKw}const `);
        sink.writeName(name, 0);
        sink.write(" = ");
        if (wrapper !== undefined) sink.write(`${wrapper}(`);
        sink.enter(callSlot, () => expr(call, PREC_ASSIGN, dd, sink));
        if (wrapper !== undefined && options !== undefined) {
          sink.write(", ");
          sink.enter(RouterDeclaration.slots.options, () => expr(options, PREC_ASSIGN, dd, sink));
        }
        if (wrapper !== undefined) sink.write(")");
        sink.write(";");
        break;
      }
      case "InterfaceDecl": {
        declarationStart(node, pad, "interface ", sink);
        sink.writeName(InterfaceDecl.name(node), 0);
        typeParamsText(node, sink);
        const heritage = InterfaceDecl.heritage(node);
        if (heritage.length > 0) {
          sink.write(" extends ");
          const listStart = sink.mark();
          heritage.forEach((child, position) => {
            if (position > 0) sink.write(", ");
            enterPath(sink, InterfaceDecl.heritageClausePath(node, position), () =>
              printType(child, TYPE_PREC.top, sink.typeSink),
            );
          });
          recordList(
            sink,
            InterfaceDecl.slots.heritageList,
            InterfaceDecl.heritageList(node),
            listStart,
          );
        }
        sink.write(" ");
        sink.inlineComments("members-open");
        const members = InterfaceDecl.members(node);
        // Members sit four spaces in at module top level; below it, one indent in, as the class
        // and enum bodies around them do.
        const memberPad = pad === "" ? "    " : pad + INDENT;
        sink.enter(InterfaceDecl.slots.members, () =>
          sink.withNode(members, () => {
            sink.write("{");
            const memberCount = InterfaceMembers.memberCount(members);
            // A member's list index is its child index.
            for (let index = 0; index < memberCount; index += 1) {
              const member = InterfaceMembers.member(members, index);
              sink.write(`\n${memberPad}`);
              sink.enter(index, () => printTypeMember(member, ";", sink.typeSink));
            }
            if (memberCount > 0) sink.write(`\n${pad}`);
            sink.write("}");
          }),
        );
        break;
      }
      case "ClassDecl": {
        declarationStart(node, pad, "class ", sink);
        sink.writeName(ClassDecl.name(node), 0);
        typeParamsText(node, sink);
        const heritage = ClassDecl.heritage(node);
        if (heritage !== undefined) {
          sink.write(" extends ");
          sink.enter(ClassDecl.slots.heritage, () => expr(heritage, PREC_POSTFIX, dd, sink));
          printCallTypeArguments(
            ClassDecl.heritageTypeArgList(node),
            ClassDecl.slots.heritageTypeArgList,
            sink,
          );
        }
        const implementsClauses = ClassDecl.implements(node);
        if (implementsClauses.length > 0) {
          sink.write(" implements ");
          const listStart = sink.mark();
          implementsClauses.forEach((child, position) => {
            if (position > 0) sink.write(", ");
            enterPath(sink, ClassDecl.implementsClausePath(node, position), () =>
              printType(child, TYPE_PREC.top, sink.typeSink),
            );
          });
          recordList(
            sink,
            ClassDecl.slots.implementsList,
            ClassDecl.implementsList(node),
            listStart,
          );
        }
        sink.write(" {");
        const memberCount = ClassDecl.memberCount(node);
        for (let index = 0; index < memberCount; index += 1) {
          sink.write("\n");
          // A member's child index follows the header children, `implementsList` last.
          sink.enterUnit(ClassDecl.slots.implementsList + 1 + index, pad + INDENT, (unitPad) =>
            classMember(ClassDecl.member(node, index), unitPad, dd, sink),
          );
        }
        sink.write(memberCount > 0 ? `\n${pad}}` : "}");
        break;
      }
      case "EnumDecl": {
        declarationStart(node, pad, EnumDecl.const(node) ? "const enum " : "enum ", sink);
        sink.writeName(EnumDecl.name(node), 0);
        sink.write(" {");
        const memberCount = EnumDecl.memberCount(node);
        // A member's list index is its child index.
        for (let index = 0; index < memberCount; index += 1) {
          sink.write("\n");
          sink.enterUnit(index, pad + INDENT, (unitPad) =>
            enumMember(EnumDecl.member(node, index), unitPad, dd, sink),
          );
        }
        sink.write(memberCount > 0 ? `\n${pad}}` : "}");
        break;
      }
      case "GlobalAugmentation": {
        sink.write(`${pad}declare global {`);
        const count = GlobalAugmentation.declarationCount(node);
        // A declaration's list index is its child index.
        for (let index = 0; index < count; index += 1) {
          sink.write("\n");
          const declaration = GlobalAugmentation.declaration(node, index);
          sink.enterUnit(index, pad + INDENT, (unitPad) =>
            AmbientVar.is(declaration)
              ? sink.withNode(declaration, () => {
                  sink.write(`${unitPad}${AmbientVar.declKind(declaration)} `);
                  sink.writeName(AmbientVar.name(declaration), 1);
                  sink.enter(AmbientVar.slots.type, () =>
                    typeAnn(AmbientVar.type(declaration), sink),
                  );
                  sink.write(";");
                })
              : stmt(declaration, unitPad, dd, sink),
          );
        }
        sink.write(count > 0 ? `\n${pad}}` : "}");
        break;
      }
      case "TypeAliasDecl": {
        declarationStart(node, pad, "type ", sink);
        sink.writeName(TypeAliasDecl.name(node), 0);
        typeParamsText(node, sink);
        sink.write(" ");
        sink.inlineComments("initializer");
        sink.write("= ");
        sink.enter(TypeAliasDecl.slots.type, () =>
          printTypeAnn(TypeAliasDecl.type(node), "", sink.typeSink),
        );
        sink.inlineComments("type-end");
        sink.write(";");
        break;
      }
      case "ComponentDecl": {
        const params = ComponentDecl.params(node);
        const paramsSlot = ComponentDecl.paramsSlot(node);
        const returnType = ComponentDecl.returnType(node);
        const returnTypeSlot = ComponentDecl.slots.returnType;
        // An arrow component is a `const`; `printDefaultAlias` binds a default export after it.
        const arrow = ComponentDecl.arrow(node);
        if (arrow) {
          sink.write(`${pad}${pad === "" && isExported(node) ? "export " : ""}`);
          sink.inlineComments("export-end");
          sink.write("const ");
          sink.inlineComments("declaration-name");
          sink.writeName(ComponentDecl.name(node), 0);
          const declaratorType = ComponentDecl.declaratorType(node);
          if (declaratorType !== undefined) {
            sink.enter(ComponentDecl.slots.declaratorType, () => typeAnn(declaratorType, sink));
          }
          sink.write(" = ");
          typeParamsText(node, sink, { arrow: true });
        } else {
          declarationStart(node, pad, "function ", sink);
          sink.writeName(ComponentDecl.name(node), 0);
          typeParamsText(node, sink);
        }
        sink.inlineComments("parameters-open");
        sink.write("(");
        if (params !== undefined && paramsSlot !== undefined) {
          sink.enter(paramsSlot, () => componentParamsText(params, sink));
        }
        sink.write(")");
        if (returnType !== undefined) {
          sink.enter(returnTypeSlot, () =>
            arrow ? arrowReturnType(returnType, sink) : typeAnn(returnType, sink),
          );
        }
        sink.write(arrow ? " => " : " ");
        const componentCtx: PropPrintCtx =
          params === undefined ? { annotated: false, localOf: () => undefined } : propCtxOf(params);
        sink.enter(ComponentDecl.bodySlot(node), () =>
          sink.withPropContext(componentCtx, () =>
            block(ComponentDecl.body(node), pad, dd, sink, true),
          ),
        );
        if (arrow) sink.write(";");
        break;
      }
      default:
        throw new Error(`printer: ${node.kind} is not a statement`);
    }
  sink.record(node, start);
}

function printTopLevelDeclInto(
  node: NormNode,
  specifiers: PrintImportSpecifiersV1,
  markers?: readonly PrintedAuthoredUseMarker[],
  entityMarkerNames?: EntityMarkerNames,
  serverModule = false,
): PrintSink {
  const snapshot =
    markers === undefined ? EMPTY_AUTHORED_USE_MARKERS : snapshotAuthoredUseMarkers(node, markers);
  const sink = new PrintSink(snapshot);
  sink.importSpecifier = importSpecifierSpelling(specifiers);
  // Under a module `"use server"` directive an exported function prints without its own.
  sink.serverModule = serverModule;
  try {
    sink.withTopLevel(node, () =>
      entityMarkerNames === undefined
        ? stmt(node, "", 0, sink)
        : sink.withEntityMarkerNames(entityMarkerNames, () => stmt(node, "", 0, sink)),
    );
    printDefaultAlias(node, undefined, sink);
    if (markers !== undefined) sink.finishAuthoredUses(node);
  } catch (error) {
    if (error instanceof RangeError) return failDepth();
    throw error;
  }
  return sink;
}

/** One top-level declaration; `specifiers` spells its `import("…")` type targets. */
export function printTopLevelDecl(node: NormNode, specifiers: PrintImportSpecifiersV1): string {
  return printTopLevelDeclInto(node, specifiers).text;
}

/**
 * One top-level declaration of `root` as `printModule(root)` prints it. A collection
 * declaration's callee is the module's marker name, which `printTopLevelDecl` cannot know.
 */
export function printModuleDeclaration(
  root: NormNode,
  node: NormNode,
  specifiers: PrintImportSpecifiersV1,
): string {
  if (root.kind !== "Module") throw new Error("printModuleDeclaration expects a Module");
  return printTopLevelDeclInto(
    node,
    specifiers,
    undefined,
    moduleEntityMarkerNames(root),
    Module.serverDirective(root),
  ).text;
}

type EntityMarkerNames = { readonly collection?: string; readonly get?: string };

/** Each marker callee's package and export. */
const ENTITY_MARKERS = [
  { marker: "collection", target: "karst/db", imported: "collection" },
  { marker: "get", target: SERVER_FUNCTIONS_PACKAGE, imported: "GET" },
] as const;

/**
 * The callees `root`'s marker declarations print: for a `CollectionDecl`, the local of its value
 * import of `collection` from `karst/db`, else `<ns>.collection` for a value namespace import of
 * `karst/db`; for a `get`-marked `FuncDecl`, likewise `GET` of `@solidjs/web/server-functions`
 * (`validateModuleStatements` requires one). Undefined without any.
 */
function moduleEntityMarkerNames(root: NormNode): EntityMarkerNames | undefined {
  const named: { collection?: string; get?: string } = {};
  const namespaces: { collection?: string; get?: string } = {};
  for (const statement of moduleStatements(root)) {
    if (ImportDecl.is(statement)) {
      if (statement.exported === true || ImportDecl.targetKind(statement) !== "package") continue;
      const target = ImportDecl.target(statement);
      for (const { marker, imported } of ENTITY_MARKERS.filter((row) => row.target === target)) {
        for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
          if (
            named[marker] === undefined &&
            ImportDecl.bindingMode(statement, index) === "value" &&
            ImportDecl.bindingImported(statement, index) === imported
          ) {
            named[marker] = ImportDecl.bindingLocal(statement, index);
          }
        }
      }
    } else if (
      NamespaceImportDecl.is(statement) &&
      NamespaceImportDecl.mode(statement) === "value" &&
      NamespaceImportDecl.targetKind(statement) === "package"
    ) {
      const target = NamespaceImportDecl.target(statement);
      for (const { marker, imported } of ENTITY_MARKERS.filter((row) => row.target === target))
        namespaces[marker] ??= `${NamespaceImportDecl.local(statement)}.${imported}`;
    }
  }
  const collection = named.collection ?? namespaces.collection;
  const get = named.get ?? namespaces.get;
  if (collection === undefined && get === undefined) return undefined;
  return {
    ...(collection === undefined ? {} : { collection }),
    ...(get === undefined ? {} : { get }),
  };
}

/** Whether `node` prints a marker callee (`moduleEntityMarkerNames`). */
function usesEntityMarker(node: NormNode): boolean {
  return isEntityDecl(node) || (FuncDecl.is(node) && FuncDecl.get(node) !== undefined);
}

export function printTopLevelDeclWithSites(
  node: NormNode,
  authoredUses: readonly PrintedAuthoredUseMarker[] | undefined,
  specifiers: PrintImportSpecifiersV1,
): PrintedDecl {
  const sink = printTopLevelDeclInto(node, specifiers, authoredUses);
  const nfIdRecords = sink.nfIdRecords();
  return {
    text: sink.text,
    occurrenceSpans: sink.occurrenceSpans(),
    nfIdAt: (line, column) => sink.nfIdAt(line, column),
    nfIdRecordAt: exactStartNfIdLookup(nfIdRecords),
    nfIdRecords,
    authoredUseRecordAt: (line, column) => sink.authoredUseRecordAt(line, column),
    authoredUseRecords: sink.authoredUseRecords(),
  };
}

/** One unit of a module as `printModule` prints it, at the unit's own indent. */
export interface PrintedModuleUnit {
  /** The unit's lines from its indent on, with no line break before or after. */
  readonly text: string;
  /** The spans of the unit's nodes, as offsets in `text`, at their module site paths. */
  readonly occurrenceSpans: readonly PrintedOccurrenceSpan[];
  /** The unit's name tokens, as offsets in `text`. */
  readonly nameSpans: readonly PrintedNameSpan[];
}

/**
 * The unit of `root` at child-index `path`, printed at indent `pad`: a statement of the module,
 * of a block or of a switch clause, a JSX content child, an array element, or an object literal
 * member. The walk starts at the unit's top-level statement, so the unit prints in the state its
 * ancestors set (prop spelling, shadowed names, callable context), and only the unit's text is
 * kept. It writes no comments and no `export default` alias, which `printModule` writes after the
 * statements. A top-level statement prints at indent `""`.
 */
export function printModuleUnit(
  root: NormNode,
  path: readonly number[],
  pad: string,
  specifiers: PrintImportSpecifiersV1,
): PrintedModuleUnit {
  if (!Module.is(root)) throw new Error("printModuleUnit expects a Module");
  const top = path.length === 0 ? undefined : Module.statements(root)[path[0]!];
  if (top === undefined) throw new TypeError("printModuleUnit: no top-level statement at the path");
  if (path.length === 1 && pad !== "")
    throw new TypeError('printModuleUnit: a top-level statement prints at indent ""');
  if (top === assemblyRecordNodeV1(root))
    throw new TypeError("printModuleUnit: the assembly record is not a unit");
  const sink = new PrintSink();
  sink.importSpecifier = importSpecifierSpelling(specifiers);
  sink.serverModule = Module.serverDirective(root);
  sink.focusUnit(`root.${path.join(".")}`, pad);
  sink.recordsNames = true;
  const markerNames = moduleEntityMarkerNames(root);
  try {
    sink.enterUnit(path[0]!, "", (topPad) =>
      sink.withTopLevel(top, () => {
        if (usesEntityMarker(top) && markerNames !== undefined)
          sink.withEntityMarkerNames(markerNames, () => stmt(top, topPad, 0, sink));
        else stmt(top, topPad, 0, sink);
      }),
    );
  } catch (error) {
    if (error instanceof RangeError) return failDepth();
    throw error;
  }
  const unit = sink.focusedUnit();
  if (unit === undefined) throw new TypeError("printModuleUnit: the path does not name a unit");
  return unit;
}

/**
 * One named import or re-export statement, token by token. A comment inside
 * the statement prints at its slot (source-comments.ts `importCommentSlot`):
 * statement punctuation, or a binding named by its local. Comments belong to
 * the import node at `path`.
 */
/** Comments at one token slot of the import statement at `path`; a print without comments has none. */
function importSlot(
  sink: PrintSink,
  path: string,
  event: string,
  binding?: string,
  part?: number,
): void {
  sink.comments?.importSlot(path, event, sink.commentSink, binding, part);
}

/**
 * An `ImportDecl` from its atoms: `import type { … }` is the statement flag, `import { type A }`
 * the binding mode.
 */
function writeImportDecl(sink: PrintSink, node: NormNodeOf<"ImportDecl">): void {
  const typeOnly = ImportDecl.typeOnly(node);
  const count = ImportDecl.bindingCount(node);
  const comments = sink.comments;
  const path = comments === undefined ? "" : sink.path;
  if (comments !== undefined) {
    const bindings: { readonly typeKeyword: boolean; readonly local: string }[] = [];
    const imported = new Map<string, string>();
    for (let index = 0; index < count; index += 1) {
      const local = ImportDecl.bindingLocal(node, index);
      bindings.push({
        typeKeyword: !typeOnly && ImportDecl.bindingMode(node, index) === "type",
        local,
      });
      imported.set(local, ImportDecl.bindingImported(node, index));
    }
    const importedOf = (local: string): string => imported.get(local) ?? local;
    const compare = (left: string, right: string): number =>
      left < right ? -1 : left > right ? 1 : 0;
    comments.omitImportTokens(
      path,
      bindings,
      typeOnly,
      (left, right) => compare(importedOf(left), importedOf(right)) || compare(left, right),
    );
  }
  sink.write(node.exported === true ? "export" : "import");
  sink.write(" ");
  importSlot(sink, path, "import-keyword");
  if (typeOnly) {
    sink.write("type");
    sink.write(" ");
    importSlot(sink, path, "import-type");
  }
  // A default binding prints as the default clause `import X from`. TypeScript admits a
  // type-only default clause only alone, and a per-binding `type` only inside braces.
  let clause = -1;
  if (node.exported !== true) {
    for (let index = 0; index < count && clause < 0; index += 1) {
      if (ImportDecl.bindingImported(node, index) !== "default") continue;
      if (typeOnly ? count === 1 : ImportDecl.bindingMode(node, index) === "value") clause = index;
    }
  }
  // Binding `index`'s imported atom; its local atom follows it.
  const importedAtom = (index: number): number => (typeOnly ? 3 : 2) + 3 * index + 1;
  if (clause >= 0) {
    const local = ImportDecl.bindingLocal(node, clause);
    importSlot(sink, path, "import-binding", local, 0);
    sink.writeName(local, importedAtom(clause) + 1);
    for (const part of [1, 2, 3, 4]) importSlot(sink, path, "import-binding", local, part);
    if (count === 1) {
      sink.write(" ");
      importSlot(sink, path, "import-open");
      importSlot(sink, path, "import-close");
      sink.write("from");
      sink.write(" ");
      importSlot(sink, path, "import-from");
      sink.write(JSON.stringify(sink.importSpecifier(importTargetOf(node)!)));
      importSlot(sink, path, "import-specifier");
      sink.write(";");
      return;
    }
    sink.write(", ");
  }
  sink.write("{");
  if (count === 0) importSlot(sink, path, "import-open");
  const last = clause === count - 1 ? count - 2 : count - 1;
  for (let index = 0; index < count; index += 1) {
    if (index === clause) continue;
    const imported = ImportDecl.bindingImported(node, index);
    const local = ImportDecl.bindingLocal(node, index);
    sink.write(" ");
    importSlot(sink, path, "import-binding", local, 0);
    if (!typeOnly && ImportDecl.bindingMode(node, index) === "type") {
      sink.write("type");
      sink.write(" ");
      importSlot(sink, path, "import-binding", local, 1);
    }
    // A binding written once (`{ Card }`) has one name row, on its local atom.
    sink.writeName(imported, importedAtom(index) + (local === imported ? 1 : 0));
    if (local !== imported) {
      sink.write(" ");
      importSlot(sink, path, "import-binding", local, 2);
      sink.write("as");
      sink.write(" ");
      importSlot(sink, path, "import-binding", local, 3);
      sink.writeName(local, importedAtom(index) + 1);
    }
    if (index < last) {
      importSlot(sink, path, "import-binding", local, 4);
      sink.write(",");
    } else {
      sink.write(" ");
      importSlot(sink, path, "import-binding", local, 4);
    }
  }
  sink.write("}");
  sink.write(" ");
  importSlot(sink, path, "import-close");
  sink.write("from");
  sink.write(" ");
  importSlot(sink, path, "import-from");
  sink.write(JSON.stringify(sink.importSpecifier(importTargetOf(node)!)));
  importSlot(sink, path, "import-specifier");
  sink.write(";");
}

/** The module path and project path set an import target is spelled against. */
export interface PrintImportSpecifiersV1 {
  readonly modulePath: string;
  readonly knownPaths: ProjectPathLookup;
  /** Project modules printed at another path: an import of one names its new path. */
  readonly moved?: ReadonlyMap<string, string>;
}

/** Target spelling for a print: `importTargetSpecifier` from the printed module's path. */
export function importSpecifierSpelling(
  specifiers: PrintImportSpecifiersV1,
): ImportSpecifierSpelling {
  const { modulePath, knownPaths, moved } = specifiers;
  return (target) => {
    const to = target.kind === "project" ? moved?.get(target.target) : undefined;
    return importTargetSpecifier(
      to === undefined ? target : { ...target, target: to },
      modulePath,
      knownPaths,
    );
  };
}

/**
 * Print a Module exactly as NF holds it: header comments, the `/// <reference …/>`
 * atoms, the module's assembly record, the `"use server"` directive atom, then every statement in
 * order, import statements included. A blank line separates a run of import statements from the
 * code after it. Nothing is added or dropped: `specifiers` spells each import target. Only the
 * assembly record, NF's last statement, prints away from its list position.
 */
export function printModule(
  root: NormNode,
  options: {
    /** The printed module's path and the project path set its import targets spell against. */
    readonly specifiers: PrintImportSpecifiersV1;
    /** Internal source-trivia projection; spans are in this module body's text. */
    readonly onOccurrenceSpans?: (spans: readonly PrintedOccurrenceSpan[]) => void;
    /** The name tokens written, in this module body's text. */
    readonly onNameSpans?: (names: readonly PrintedNameSpan[]) => void;
    readonly comments?: { readonly source: string; readonly table: SourceCommentTableV1 };
    /** The comments the print wrote, at their printed offsets, with the text facts attachment reads. */
    readonly onComments?: (printed: PrintedCommentRecordV1) => void;
    /**
     * Where the directive prologue ends: after the `"use server"` directive and the leading string
     * statements, else 0.
     */
    readonly onPrologueEnd?: (offset: number) => void;
  },
): string {
  if (!Module.is(root)) throw new Error("printModule expects a Module");
  // A statement's list index is its child index.
  const statements: readonly NormNode[] = Module.statements(root);
  const sink = new PrintSink(EMPTY_AUTHORED_USE_MARKERS, options.comments);
  sink.recordsNames = options.onNameSpans !== undefined;
  sink.importSpecifier = importSpecifierSpelling(options.specifiers);
  const comments = options.comments;
  let prologueEnd = 0;
  // Only a caller that asks for the prologue end has it tracked.
  let prologue = options.onPrologueEnd !== undefined;
  try {
    sink.comments?.header(sink.commentSink);
    for (let index = 0; index < Module.referenceCount(root); index += 1) {
      const kind = Module.referenceKind(root, index);
      const target = Module.referenceTarget(root, index);
      const value =
        kind === "lib" ? target : plainRelativeSpecifier(options.specifiers.modulePath, target);
      sink.write(`/// <reference ${kind}=${JSON.stringify(value)} />\n`);
    }
    // The record is the module's, not a declaration's: it stands above the code, apart from it.
    const assembly = assemblyRecordNodeV1(root);
    if (assembly !== undefined) {
      writeMarker(
        sink,
        "",
        `/** ${assemblyMarkerBodyV1(Assembly.id(assembly), catalogRecordDigestOfNodeV1(assembly))} */\n`,
        assembly,
        statements.indexOf(assembly),
      );
      if (statements.length > 1 || Module.serverDirective(root)) sink.write("\n");
    }
    // The module `"use server"` directive is the module's first statement.
    if (Module.serverDirective(root)) {
      sink.serverModule = true;
      sink.write('"use server";\n');
      prologueEnd = sink.offset - 1;
    }
    const markerNames = moduleEntityMarkerNames(root);
    const importStatement = (node: NormNode | undefined): boolean =>
      node !== undefined && isImportStatement(node) && node.exported !== true;
    statements.forEach((s, i) => {
      if (s === assembly) return;
      if (i > 0) {
        sink.write("\n");
        // A next-line directive trailing the last import keeps applying to the line after it.
        if (importStatement(statements[i - 1]) && !importStatement(s) && !sink.endsWithBlankLine) {
          const previous = `root.${i - 1}`;
          if (
            comments?.table.rows.some(
              (row) => row.ownerOccurrencePath === previous && row.printImportCollapseGap === true,
            ) !== true
          ) {
            sink.write("\n");
          }
        }
      }
      sink.enter(i, () =>
        sink.withTopLevel(s, () => {
          if (usesEntityMarker(s) && markerNames !== undefined)
            sink.withEntityMarkerNames(markerNames, () => stmt(s, "", 0, sink));
          else stmt(s, "", 0, sink);
        }),
      );
      if (prologue && ExprStmt.is(s) && StrLit.is(ExprStmt.expression(s)))
        prologueEnd = sink.offset;
      else prologue = false;
    });
    statements.forEach((declaration, index) => printDefaultAlias(declaration, index, sink));
    // A module of only its record already ends its last line.
    if (assembly === undefined || statements.length > 1) sink.write("\n");
  } catch (e) {
    // A native stack overflow on a tree deeper than the printer's own ceiling
    // (below the bound, e.g. deep arrays/blocks) surfaces as a stable code.
    if (e instanceof RangeError) return failDepth();
    throw e;
  }
  const printedComments = sink.comments?.finish() ?? [];
  options.onOccurrenceSpans?.(sink.occurrenceSpans());
  options.onNameSpans?.(sink.nameSpans());
  options.onPrologueEnd?.(prologueEnd);
  options.onComments?.({
    rows: printedComments,
    templateContinuations: sink.templateContinuations,
    markers: sink.markers,
  });
  return sink.text;
}

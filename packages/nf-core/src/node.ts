import { instanceMetadataV1 } from "./instance-record";
import { isCanonicalId } from "@karst/crypto";
import {
  ArrayPattern,
  Arrow,
  AsExpr,
  Assign,
  AssignArrayPattern,
  AssignDefault,
  AssignPatternProp,
  AssignRest,
  Attr,
  Block,
  BoolLit,
  Call,
  CallSig,
  Case,
  ChainCall,
  ClassDecl,
  ClassField,
  ClassMethod,
  PrivateMember,
  CollectionDecl,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  ComputedMethodSig,
  ConstructSig,
  ConstructorType,
  Default,
  Element,
  ExprStmt,
  ForOf,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  FunctionType,
  Ident,
  ImportDecl,
  Index,
  InlineServerCallableDecl,
  InlineServerFunction,
  InterfaceDecl,
  Member,
  MethodSig,
  Module,
  NamespaceImportDecl,
  NonNull,
  NumLit,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  PropRead,
  RestElement,
  SpreadAttr,
  Try,
  TypeAliasDecl,
  TypeAnn,
  TypeParam,
  TypeParams,
  TypeRef,
  Update,
  VarDecl,
} from "./generated/nodes.gen";
import type { NormNodeOf, NormNodeUnion } from "./generated/kinds.gen";
import { LOCAL_SHAPE, localShapeRefusal, type LocalShapeCheck } from "./generated/shape.gen";
import type { NodeLike, NodeOfFamily } from "./schema/node-family";
import {
  childAt,
  childCount,
  forEachChild,
  isTypeEdgeChild,
  isTypeEdgeIndex,
  someChild,
  typeEdgeChildMask,
} from "./schema/walk";
import { EXPR_KINDS, KINDS, type NormKind } from "./kinds";
import {
  declarationLocalNames,
  isExportableDeclaration,
  moduleTypeScopeNamesV1,
  nestedTypeShadowMessageV1,
} from "./decl-index";
import {
  lexicalBindingOccurrencesForChildren,
  lexicalBindingsForChild,
  opensChildScope,
} from "./lexical-scope";
import { isSharedMissingNode } from "./content-address";
import {
  PLATFORM_CONTROLS,
  platformSlotOf,
  PLATFORM_SLOT_ADMISSION,
  type PlatformControlContract,
} from "./platform-controls";
import {
  isServerModuleExport,
  isServerTierFunction,
  SERVER_FUNCTIONS_PACKAGE,
  serverModuleExportCallable,
} from "./tier";
import { isBindingNameAtom, isIdentAtom } from "./schema/atom-grammar";
import { isThisParam } from "./binding-names";
import { ambientAuthorityPolicyForTop } from "./executor-policy";
import { enumGlobalShadowMessageV1, enumGlobalShadowV1, moduleBindsNameV1 } from "./schema/rules";

/**
 * The normal form: one artifact serves identity (blake3 merkle) and execution
 * (one normalization). Formatting/comments are unrepresentable.
 * A discriminated union over `kind`: a
 * `kind` check narrows to `NormNodeOf<K>`, whose fields are `NormNodeFields`.
 */
export type NormNode = NormNodeUnion;

export class IrError extends Error {
  constructor(
    readonly code:
      | "KST_MALFORMED_WIRE_INPUT"
      | "KST_TEMPLATE_INSTANCE_MARKER_INVALID"
      | "KST_ASSEMBLY_RECORD_INVALID",
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "IrError";
  }
}

const fail = (detail: string): never => {
  throw new IrError("KST_MALFORMED_WIRE_INPUT", detail);
};

/** Whether a node sits in a compiled component value context (see `validate`). */
export type ValueContext = "ordinary" | "component";

// Spread is in EXPR_KINDS (it is an expression kind) but is meaningless in a
// general value slot — `1 + (...xs)` is not valid source.
const isOrdinaryExpr = (n: NormNode): boolean => EXPR_KINDS.has(n.kind) && n.kind !== "Spread";
export const isComponentValue = (n: NormNode): boolean =>
  isOrdinaryExpr(n) || n.kind === "Element" || n.kind === "Fragment" || n.kind === "PropRead";
const isStructuralJsxValue = (node: NormNode | undefined): boolean =>
  node?.kind === "Element" || node?.kind === "Fragment";
const isPlatformTemplateArrowChild = (
  parent: NormNode,
  child: NormNode,
): child is NormNode & { readonly kind: "Arrow" } =>
  Element.is(parent) &&
  Arrow.is(child) &&
  platformSlotOf(Element.tag(parent), "children")?.kind === "template";

/** The kind of a child read before its own local check, when it may be absent. */
const kindOf = (node: NormNode | undefined): NormNode["kind"] | undefined => node?.kind;

/** The parameters of a ParamList read before its local check (none when it is not one). */
const paramsOf = (list: NormNode | undefined): readonly NormNode[] =>
  list !== undefined && ParamList.is(list) ? ParamList.params(list) : [];

/** A parameter carrying the `optional` marker, in either parameter form. */
const isOptionalParameter = (param: NormNode): boolean =>
  Param.is(param) ? Param.optional(param) : PatternParam.is(param) && PatternParam.optional(param);

/**
 * Peel identity-bearing TypeScript assertion wrappers. Classification and read-edge Call
 * checks use the operand; the stored node keeps the assertion. `F` is the node's family,
 * inferred from its children (see `NodeOfFamily`).
 */
export function unwrapAsExpr<N extends NodeOfFamily<F>, F extends NodeOfFamily<F>>(
  node: N & NodeOfFamily<F>,
): N | F {
  let current: N | F = node;
  for (;;) {
    // Family nodes carry atoms; `NodeOfFamily` only leaves them out of the type.
    const wrapper = current as unknown as NodeLike & { readonly children: readonly F[] };
    const operand: F | undefined = AsExpr.is(wrapper)
      ? AsExpr.operand(wrapper)
      : NonNull.is(wrapper)
        ? NonNull.operand(wrapper)
        : undefined;
    if (operand === undefined) return current;
    current = operand;
  }
}

/** The props-parameter locals a component parameter binds: the annotated
 *  `ComponentPropsParam`'s one local, or each local of a destructured `ComponentParams`. */
const componentParamLocals = (params: NormNode): string[] => {
  if (ComponentPropsParam.is(params)) return [ComponentPropsParam.local(params)];
  if (!ComponentParams.is(params)) return fail(`unknown component parameter form ${params.kind}`);
  const locals: string[] = [];
  for (let i = 0; i < ComponentParams.bindingCount(params); i += 1) {
    locals.push(ComponentParams.bindingLocal(params, i));
  }
  return locals;
};

interface ComponentPropLocals {
  readonly annotatedLocal: string | null;
  readonly byProperty: ReadonlyMap<string, string>;
}

const componentPropLocals = (params: NormNode | null): ComponentPropLocals | null => {
  if (params === null) return null;
  if (ComponentPropsParam.is(params)) {
    return {
      annotatedLocal: ComponentPropsParam.local(params),
      byProperty: new Map(),
    };
  }
  if (!ComponentParams.is(params)) return null;
  const byProperty = new Map<string, string>();
  for (let i = 0; i < ComponentParams.bindingCount(params); i += 1) {
    byProperty.set(ComponentParams.bindingProp(params, i), ComponentParams.bindingLocal(params, i));
  }
  return { annotatedLocal: null, byProperty };
};

const printablePropLocal = (locals: ComponentPropLocals | null, root: string): string | undefined =>
  locals?.annotatedLocal ?? locals?.byProperty.get(root);

const growSet = (base: ReadonlySet<string>, names: readonly string[]): ReadonlySet<string> => {
  if (names.length === 0) return base;
  const grown = new Set(base);
  for (const name of names) grown.add(name);
  return grown;
};

const componentDeclarationNamespaceIsUnique = (node: NormNodeOf<"ComponentDecl">): boolean => {
  const params = ComponentDecl.params(node);
  const names = new Set<string>(params === undefined ? [] : componentParamLocals(params));
  for (const child of Block.statements(ComponentDecl.body(node))) {
    for (const declName of declarationLocalNames(child)) {
      if (names.has(declName)) return false;
      names.add(declName);
    }
  }
  return true;
};

export {
  isBindingNameAtom,
  isIdentAtom,
  isReservedDerivedIdentityName,
  isStrictModuleReferenceName,
} from "./schema/atom-grammar";

/**
 * Prop roots of a component parameter, or `null` for the annotated
 * `ComponentPropsParam` (`props: T`), where the IR layer cannot close over TypeAnn
 * property names. A destructured `ComponentParams` yields its property names.
 */
const componentPropRoots = (params: NormNode): ReadonlySet<string> | null => {
  if (ComponentPropsParam.is(params)) return null;
  if (!ComponentParams.is(params)) return fail(`unknown component parameter form ${params.kind}`);
  const props = new Set<string>();
  for (let i = 0; i < ComponentParams.bindingCount(params); i += 1) {
    props.add(ComponentParams.bindingProp(params, i));
  }
  return props;
};

/**
 * The **callable** a declaration carries, or `undefined` when it carries none.
 *
 * A `FuncDecl [ParamList, TypeAnn, Block]` has no wrapper after
 * convergence — the declaration IS the callable, and its `ParamList` is its own
 * slot 0.
 *
 * Ask for this whenever the answer must include the callable's SCOPE: capture
 * planning, free-reference collection, anything that must see the parameters as
 * bound. Handing such a walk a `FuncDecl`'s `Block` alone strands every
 * parameter as an unresolved free reference, and handing it `children[0]` hands
 * it the parameter list — a subtree with no free references at all, so the check
 * passes while inspecting nothing.
 *
 * Both mistakes are load-bearing and both have shipped here: `children[0]`
 * silently disarmed `wire-admission`'s strict capture-plan re-check and the
 * write-arity fence, and the `Block`-only reading silently dropped every
 * parameterized named handler — no bind edge, no diagnostic, a dead control.
 * One reader, so the next caller cannot pick a third wrong answer.
 *
 * Structural in the node type so the pre-hash `ProtoNode` population and the
 * hashed `NormNode` population share one answer.
 */
export function declCallableNode<N extends NodeLike>(node: N): N | undefined {
  return FuncDecl.is(node) ||
    InlineServerCallableDecl.is(node) ||
    node.kind === "InlineServerFunction"
    ? node
    : undefined;
}

/**
 * The **statement body** a declaration carries — the node whose content id is
 * the body id and whose children are the statements, or `undefined` when the
 * kind carries none.
 *
 * Distinct from {@link declCallableNode} for function-like declarations: the
 * callable is the declaration, while the statement body is its canonical
 * `Block` (`FuncDecl`/`InlineServerCallableDecl` slot 2 or `ComponentDecl`'s
 * params-plus-block decomposition). Ask for the CALLABLE when parameters must
 * be in scope; ask for the BODY when naming or walking statements.
 */
export function declStatementBodyNode<F extends NodeOfFamily<F>>(
  node: NodeOfFamily<F>,
): F | undefined {
  // Family nodes carry atoms; `NodeOfFamily` only leaves them out of the type.
  const decl = node as unknown as NodeLike & { readonly children: readonly F[] };
  if (FuncDecl.is(decl) || InlineServerCallableDecl.is(decl) || InlineServerFunction.is(decl)) {
    return FunctionLike.body(decl);
  }
  if (ComponentDecl.is(decl)) return ComponentDecl.body(decl);
  return undefined;
}

const EMPTY_SHADOWS: ReadonlySet<string> = new Set();
const NO_NAMES: readonly string[] = Object.freeze([]);

/** A directive-bearing anonymous function occupies an ordinary expression slot. */
export function isLegalInlineServerFunctionContext(
  node: NormNode,
  parent: NormNode | null,
  childIndex: number,
  _grandparent: NormNode | null,
  _greatGrandparent: NormNode | null,
): boolean {
  if (!InlineServerFunction.is(node)) return false;
  if (node.exported === true || node.defaultExport === true) return false;
  if (
    parent === null ||
    parent.kind === "Module" ||
    parent.kind === "Block" ||
    parent.kind === "ExprStmt"
  )
    return false;
  // A switch clause's statements are statement positions; only a case test is an expression.
  if (Case.is(parent)) return childIndex === Case.slots.test;
  if (Default.is(parent)) return false;
  return true;
}
/** Atoms that print as literals — an Ident so spelled would kind-split the
 *  identity against NullLit/BoolLit (or fail reparse) inside templates.
 *  `undefined` is a shadowable identifier, not a literal token; its ordinary
 *  lexical/PropRead rules remain authoritative in templates too.
 *  Handlers no longer use this blacklist: REPARSE-CONGRUENCE (graph
 *  {@link assertHandlerReparseCongruence}) is the single provenance law. */
const RESERVED_LITERAL_ATOMS: ReadonlySet<string> = new Set(["null", "true", "false"]);

/** The Module `validateNode` is validating, or null for a subtree validated on its own. */
let validationModule: NormNodeOf<"Module"> | null = null;

/**
 * Structural validation against the kind schema. Throws KST_MALFORMED_WIRE_INPUT. Each node's local
 * shape is checked by the generated table; the contextual rules below run over the whole tree.
 */
export function validateNode(node: NormNode): void {
  if (Module.is(node)) validateModuleStatements(node);
  const outerModule = validationModule;
  validationModule = Module.is(node) ? node : null;
  let placementRefused: boolean;
  try {
    placementRefused = validate(
      node,
      "ordinary",
      null,
      false,
      null,
      EMPTY_SHADOWS,
      null,
      EMPTY_SHADOWS,
      EMPTY_SHADOWS,
      false,
      null,
      false,
    );
  } finally {
    validationModule = outerModule;
  }
  // Judged after every other rule, so a tree with another fault reports that one. The root has
  // no parent, so an `InlineServerFunction` root stands in no expression position.
  if (placementRefused || InlineServerFunction.is(node)) {
    fail("InlineServerFunction is legal only in an expression position");
  }
}

/**
 * A module's export rules: at most one default export, and the module `"use server"` directive
 * agrees with its exports. Under the directive every exported top-level `VarDecl` is a
 * `server-export` and every exported `FuncDecl` a server function; without it no `VarDecl` is a
 * `server-export`. Unexported functions in a server module are ordinary. Reads only the atoms and
 * flags of direct statements, so it runs before their own checks.
 */
function validateModuleStatements(module: NormNodeOf<"Module">): void {
  const serverModule = Module.serverDirective(module);
  let defaultExports = 0;
  let collectionDeclaration = false;
  let collectionMarker = false;
  let getDefinition = false;
  let getMarker = false;
  const last = Module.statementCount(module) - 1;
  for (const [index, statement] of Module.statements(module).entries()) {
    // One canonical place, so a module with a record has one NF form and at most one record.
    if (statement.kind === "Assembly" && index !== last) {
      throw new IrError(
        "KST_ASSEMBLY_RECORD_INVALID",
        "an assembly record is legal only as the last Module statement",
      );
    }
    if (ImportDecl.is(statement)) {
      if (statement.exported !== true && ImportDecl.targetKind(statement) === "package") {
        const target = ImportDecl.target(statement);
        for (let index = 0; index < ImportDecl.bindingCount(statement); index += 1) {
          if (ImportDecl.bindingMode(statement, index) !== "value") continue;
          const imported = ImportDecl.bindingImported(statement, index);
          if (target === KARST_DB_PACKAGE && imported === "collection") collectionMarker = true;
          else if (target === SERVER_FUNCTIONS_PACKAGE && imported === "GET") getMarker = true;
        }
      }
    } else if (NamespaceImportDecl.is(statement)) {
      if (
        NamespaceImportDecl.mode(statement) === "value" &&
        NamespaceImportDecl.targetKind(statement) === "package"
      ) {
        const target = NamespaceImportDecl.target(statement);
        if (target === KARST_DB_PACKAGE) collectionMarker = true;
        else if (target === SERVER_FUNCTIONS_PACKAGE) getMarker = true;
      }
    } else if (FuncDecl.is(statement) && FuncDecl.get(statement) !== undefined) {
      getDefinition = true;
      // Stock Solid cannot build `GET(...)` of a module `"use server"` export.
      if (serverModule) fail("a GET server function definition is not admitted in a server module");
    } else {
      const declared = VarDecl.is(statement)
        ? VarDecl.init(statement)
        : ExprStmt.is(statement)
          ? ExprStmt.expression(statement)
          : undefined;
      if (declared !== undefined && CollectionDecl.is(declared)) collectionDeclaration = true;
    }
    if (statement.defaultExport === true && ++defaultExports > 1) {
      fail("a Module may carry exactly one default export binding");
    }
    if (isServerModuleExport(statement)) {
      if (!serverModule)
        fail("a server-module export marker requires the Module server-module directive atom");
    } else if (serverModule && statement.exported === true) {
      if (VarDecl.is(statement)) {
        fail(
          "an exported top-level VarDecl in a server module requires the server-module export marker",
        );
      }
      if (FuncDecl.is(statement) && !isServerTierFunction(statement)) {
        fail("an exported FuncDecl in a server module requires the server tier marker");
      }
    }
  }
  // The marker callee a `CollectionDecl` prints is an authored import node.
  if (collectionDeclaration && !collectionMarker) {
    fail("a Module with a CollectionDecl requires a value import of collection from karst/db");
  }
  // The `GET` callee a `get`-marked `FuncDecl` prints is an authored import node.
  if (getDefinition && !getMarker) {
    fail(
      "a Module with a GET server function definition requires a value import of GET from @solidjs/web/server-functions",
    );
  }
  // No enum member is emitted as a global this module binds.
  const enumShadow = enumGlobalShadowV1(module);
  if (enumShadow !== undefined) fail(enumGlobalShadowMessageV1(enumShadow));
}

const KARST_DB_PACKAGE = "karst/db";

/**
 * `valueContext` tracks whether the node sits in client code (a top-level client
 * statement, a `ComponentDecl` subtree or a client callable), so containment rules
 * that today's local slot matchers cannot express are still enforced — the same
 * way Element placement is context-sensitive. `Element`, `Fragment`, and `PropRead`
 * are component values there and remain outside the global expression-kind set.
 * Outside it (server code) no slot admits them; PropRead also needs a prop root.
 *
 * `propRoots` is the enclosing ComponentDecl's closed prop-name set for a
 * destructured parameter form, or `null` for annotated `props: T` (TypeAnn is
 * free text — membership is not closed at the IR layer) / outside a component.
 */
interface ValidationFrame {
  readonly phase: "node";
  readonly node: NormNode;
  readonly valueContext: ValueContext;
  readonly clientCallablesAllowed: boolean;
  readonly propRoots: ReadonlySet<string> | null;
  readonly templateArrow: boolean;
  /** The owning Element's platform slots when this node is an `Attr` of it (null elsewhere). */
  readonly attrSlots: PlatformControlContract["slots"] | null;
  /** This node is an attribute (`Attr` or `SpreadAttr`) of an Element. */
  readonly elementAttribute: boolean;
  /** This node is an Element's `AttrList`: its children are the Element's attributes. */
  readonly attributeOwner: AttributeOwner | null;
  /** Component prop locals and platform-template binders only. */
  readonly lexicalShadows: ReadonlySet<string>;
  readonly componentLocals: ComponentPropLocals | null;
  readonly propLocalShadows: ReadonlySet<string>;
  readonly templatePropRoots: ReadonlySet<string>;
  readonly directComponentBodyDeclaration: boolean;
  /**
   * This node is a top-level `const` initializer or expression statement's expression, the only
   * places a `CollectionDecl` may stand (or the validation root, whose placement is not judged).
   */
  readonly collectionDeclarationPosition: boolean;
  /** `SUPER_*` bits: where a `Super` child of this node may stand (`childSuperScope`). */
  readonly superScope: number;
  /** The private names (without `#`) the enclosing class declares: a `PrivateMember` names one. */
  readonly privateNames: ReadonlySet<string>;
  readonly parentKind: NormKind | null;
  /** Some ancestor edge is a type edge: this node is type space. */
  readonly belowTypeEdge: boolean;
  /**
   * The type position this node fills: `return` for a return type (where a type predicate is
   * legal), `as` for the type of an `as` assertion (where `const` is), or null.
   */
  readonly typeRole: TypeRole;
}

type TypeRole = "return" | "as" | null;

/**
 * The child of a `kind` node that fills a type role (`ValidationFrame.typeRole`): an `as`
 * assertion's type (role `as`) or a return type (role `return`); -1 for none. A `TypeAnn` passes
 * its own role to its child instead. Read once per kind (`KindFacts.roleSlot`).
 */
function typeRoleSlotOf(kind: NormKind): number {
  if (kind === AsExpr.kind) return AsExpr.slots.type;
  if ((FunctionLike.kinds as readonly string[]).includes(kind))
    return FunctionLike.slots.returnType;
  switch (kind) {
    case "ComponentDecl":
      return ComponentDecl.slots.returnType;
    case "FunctionType":
      return FunctionType.slots.returns;
    case "ConstructorType":
      return ConstructorType.slots.returns;
    case "MethodSig":
      return MethodSig.slots.returns;
    case "ComputedMethodSig":
      return ComputedMethodSig.slots.returns;
    case "CallSig":
      return CallSig.slots.returns;
    case "ConstructSig":
      return ConstructSig.slots.returns;
    default:
      return -1;
  }
}

/** A binding `Ident` above the type edge names a runtime binding: a strict-mode binding name. */
function fenceBindingIdent(target: NormNode | undefined): void {
  if (target !== undefined && Ident.is(target) && !isBindingNameAtom(Ident.name(target))) {
    fail(`binding name ${JSON.stringify(Ident.name(target))} is not a strict-mode binding name`);
  }
}

/**
 * The kinds besides `FunctionLike` whose `TypeParams` `declarationTypeParams` reads; `KindFacts`
 * gives these kinds `fenceDeclarationTypeParams`.
 */
const NON_FUNCTION_TYPE_PARAMETER_DECLARATIONS: readonly NormKind[] = [
  "ComponentDecl",
  "TypeAliasDecl",
  "InterfaceDecl",
  "ClassDecl",
];

/** The `TypeParams` of a value-domain declaration: the kinds above the type edge that have the field. */
function declarationTypeParams(node: NormNode): NormNodeOf<"TypeParams"> | undefined {
  if (FunctionLike.is(node)) return FunctionLike.typeParams(node);
  switch (node.kind) {
    case "ComponentDecl":
      return ComponentDecl.typeParams(node as NormNodeOf<"ComponentDecl">);
    case "TypeAliasDecl":
      return TypeAliasDecl.typeParams(node as NormNodeOf<"TypeAliasDecl">);
    case "InterfaceDecl":
      return InterfaceDecl.typeParams(node as NormNodeOf<"InterfaceDecl">);
    case "ClassDecl":
      return ClassDecl.typeParams(node as NormNodeOf<"ClassDecl">);
    default:
      return undefined;
  }
}

/** A rule one node of a kind obeys; it throws KST_MALFORMED_WIRE_INPUT. */
type NodeRule = (node: NormNode) => void;

const refuseDefaultBelowTypeEdge = (): never =>
  fail("a signature parameter or pattern below the type edge takes no default");

/**
 * The whole-tree type-space binding rules, by kind (`KindFacts`). Above the type edge a binder is a
 * strict-mode binding name and a computed pattern key is refused; below it a signature parameter
 * may be any identifier (`this` included) and binds no runtime name, so it takes no default.
 */
const BELOW_TYPE_EDGE_BINDING_RULES: { readonly [K in NormKind]?: NodeRule } = {
  Param: (node) => {
    if (Param.default(node as NormNodeOf<"Param">) !== undefined) refuseDefaultBelowTypeEdge();
  },
  PatternParam: (node) => {
    if (PatternParam.default(node as NormNodeOf<"PatternParam">) !== undefined)
      refuseDefaultBelowTypeEdge();
  },
  PatternProp: (node) => {
    if (PatternProp.default(node as NormNodeOf<"PatternProp">) !== undefined)
      refuseDefaultBelowTypeEdge();
  },
  PatternDefault: refuseDefaultBelowTypeEdge,
};

/**
 * A declaration's own type parameters sit in a type-edge `TypeParams` child but keep the fence;
 * only a signature's type parameters inside a type node are exempt.
 */
const fenceDeclarationTypeParams: NodeRule = (node) => {
  const typeParams = declarationTypeParams(node);
  if (typeParams === undefined) return;
  for (const param of TypeParams.params(typeParams)) {
    if (!isBindingNameAtom(TypeParam.name(param))) {
      fail(
        `type parameter name ${JSON.stringify(TypeParam.name(param))} is not a strict-mode binding name`,
      );
    }
  }
};

/**
 * A declared function's rule: its type parameters' fence and, for a `this` parameter
 * (`isThisParam`), an owner that has a call receiver. An arrow has no `this` parameter and a
 * server function takes only transported arguments.
 */
const fenceFunction: NodeRule = (node) => {
  fenceDeclarationTypeParams(node);
  if (!hasThisParam(node)) return;
  if (FunctionExpr.is(node) || (FuncDecl.is(node) && !isServerTierFunction(node))) return;
  fail(`a ${node.kind} has no \`this\` parameter`);
};

/** Whether a function's `ParamList` starts with a `this` parameter. */
const hasThisParam = (node: NormNode): boolean => {
  if (!FunctionLike.is(node)) return false;
  const first: NormNode | undefined = ParamList.params(FunctionLike.params(node))[0];
  return first !== undefined && isThisParam(first);
};

const ABOVE_TYPE_EDGE_BINDING_RULES: { readonly [K in NormKind]?: NodeRule } = {
  // Every name but `this` binds; the `ParamList` rule and `fenceFunction` place a `this` parameter.
  Param: (node) => {
    const name = Param.name(node as NormNodeOf<"Param">);
    if (name !== "this" && !isBindingNameAtom(name)) {
      fail(`parameter name ${JSON.stringify(name)} is not a strict-mode binding name`);
    }
  },
  ParamList: (node) => {
    ParamList.params(node as NormNodeOf<"ParamList">).forEach((param, index) => {
      if (!Param.is(param) || !isThisParam(param)) return;
      if (index !== 0) fail("a `this` parameter must be the first parameter");
      if (Param.optional(param) || Param.default(param) !== undefined)
        fail("a `this` parameter takes only a type annotation");
    });
  },
  ComputedPatternProp: () =>
    fail("a computed pattern key is legal only in a signature parameter pattern"),
  VarDecl: (node) => {
    fenceBindingIdent(VarDecl.target(node as NormNodeOf<"VarDecl">));
    // A module server export's parameters are its transported arguments.
    const callable = serverModuleExportCallable(node);
    if (callable !== undefined && hasThisParam(callable))
      fail("a server function has no `this` parameter");
  },
  ForOf: (node) => fenceBindingIdent(ForOf.target(node as NormNodeOf<"ForOf">)),
  Try: (node) => fenceBindingIdent(Try.catchBinding(node as NormNodeOf<"Try">)),
  PatternDefault: (node) =>
    fenceBindingIdent(PatternDefault.target(node as NormNodeOf<"PatternDefault">)),
  PatternProp: (node) => fenceBindingIdent(PatternProp.target(node as NormNodeOf<"PatternProp">)),
  RestElement: (node) => {
    const target = RestElement.target(node as NormNodeOf<"RestElement">);
    if (!Ident.is(target)) fail("a rest element binds one name above the type edge");
    fenceBindingIdent(target);
  },
  ArrayPattern: (node) => {
    for (const element of ArrayPattern.elements(node as NormNodeOf<"ArrayPattern">))
      fenceBindingIdent(element);
  },
  // Every other kind with a `declarationTypeParams` field gets `fenceDeclarationTypeParams`.
};

/** A type predicate stands only in a return position; `const` only as an `as` assertion's type. */
type TypeRoleRule = (node: NormNode, typeRole: TypeRole) => void;

const TYPE_ROLE_RULES: { readonly [K in NormKind]?: TypeRoleRule } = {
  TypePredicate: (_node, typeRole) => {
    if (typeRole !== "return") fail("a type predicate is legal only as a return type");
  },
  TypeRef: (node, typeRole) => {
    const ref = node as NormNodeOf<"TypeRef">;
    if (
      TypeRef.segment(ref, 0) === "const" &&
      (typeRole !== "as" || TypeRef.segmentCount(ref) !== 1 || TypeRef.argCount(ref) !== 0)
    ) {
      fail("`const` is a type only as the whole type of an `as` assertion");
    }
  },
};

/** The platform slots of the Element owning an `AttrList` (null for a non-platform tag). */
interface AttributeOwner {
  readonly slots: PlatformControlContract["slots"] | null;
}

const NON_PLATFORM_ATTRIBUTE_OWNER: AttributeOwner = Object.freeze({ slots: null });
const platformAttributeOwners = new Map<string, AttributeOwner>();

/** One shared owner per tag, so validating an Element allocates none. */
function attributeOwnerOf(tag: string): AttributeOwner {
  const contract = PLATFORM_CONTROLS.get(tag);
  if (contract === undefined) return NON_PLATFORM_ATTRIBUTE_OWNER;
  let owner = platformAttributeOwners.get(tag);
  if (owner === undefined) {
    owner = Object.freeze({ slots: contract.slots });
    platformAttributeOwners.set(tag, owner);
  }
  return owner;
}

interface ComponentNamespaceFrame {
  readonly phase: "component-namespace";
  readonly node: NormNodeOf<"ComponentDecl">;
}

type ValidationWork = ValidationFrame | ComponentNamespaceFrame;

/** `KindFacts.flags` bits. */
const KF_CLIENT_CALLABLE = 1 << 0;
const KF_FUNC_DECL = 1 << 1;
const KF_INLINE_SERVER = 1 << 2;
const KF_KIND_CONTEXT = 1 << 3;
const KF_TYPE_ANN = 1 << 4;
const KF_COMPONENT_DECL = 1 << 5;
const KF_ELEMENT = 1 << 6;
const KF_MODULE = 1 << 7;

/**
 * What `validateFrame` asks of a node's kind, read with one lookup per node: the kind tests, the
 * local check, the type-edge mask, the type role slot and the per-kind rules.
 */
interface KindFacts {
  /** `KF_*` bits. */
  readonly flags: number;
  readonly localShape: LocalShapeCheck<NormKind>;
  /** `typeEdgeChildMask` of the kind. */
  readonly typeEdgeMask: number;
  /** The child filling a type role (`typeRoleSlotOf`), -1 for none. */
  readonly roleSlot: number;
  readonly slotRole: TypeRole;
  readonly aboveTypeEdgeRule: NodeRule | undefined;
  readonly belowTypeEdgeRule: NodeRule | undefined;
  readonly typeRoleRule: TypeRoleRule | undefined;
}

/** Built on first use: `nodes.gen` may still be initializing when this module evaluates. */
let kindFacts: ReadonlyMap<string, KindFacts> | undefined;

function buildKindFacts(): ReadonlyMap<string, KindFacts> {
  const functionKinds: readonly string[] = FunctionLike.kinds;
  const facts = new Map<string, KindFacts>();
  for (const kind of KINDS) {
    const flags =
      (kind === FuncDecl.kind || kind === Arrow.kind || kind === FunctionExpr.kind
        ? KF_CLIENT_CALLABLE
        : 0) |
      (kind === FuncDecl.kind ? KF_FUNC_DECL : 0) |
      (kind === InlineServerCallableDecl.kind || kind === InlineServerFunction.kind
        ? KF_INLINE_SERVER
        : 0) |
      (KIND_CONTEXT_RULE_KINDS.has(kind) ? KF_KIND_CONTEXT : 0) |
      (kind === TypeAnn.kind ? KF_TYPE_ANN : 0) |
      (kind === ComponentDecl.kind ? KF_COMPONENT_DECL : 0) |
      (kind === Element.kind ? KF_ELEMENT : 0) |
      (kind === Module.kind ? KF_MODULE : 0);
    const declaresTypeParams =
      functionKinds.includes(kind) || NON_FUNCTION_TYPE_PARAMETER_DECLARATIONS.includes(kind);
    facts.set(
      kind,
      Object.freeze({
        flags,
        localShape: LOCAL_SHAPE[kind] as LocalShapeCheck<NormKind>,
        typeEdgeMask: typeEdgeChildMask({ kind, children: [] }),
        roleSlot: typeRoleSlotOf(kind),
        slotRole: kind === AsExpr.kind ? "as" : "return",
        aboveTypeEdgeRule:
          ABOVE_TYPE_EDGE_BINDING_RULES[kind] ??
          (functionKinds.includes(kind)
            ? fenceFunction
            : declaresTypeParams
              ? fenceDeclarationTypeParams
              : undefined),
        belowTypeEdgeRule: BELOW_TYPE_EDGE_BINDING_RULES[kind],
        typeRoleRule: TYPE_ROLE_RULES[kind],
      }),
    );
  }
  return facts;
}

/** Returns whether some `InlineServerFunction` below `node` stands outside an expression position. */
function validate(
  node: NormNode,
  valueContext: ValueContext,
  propRoots: ReadonlySet<string> | null,
  templateArrow = false,
  attrSlots: PlatformControlContract["slots"] | null = null,
  lexicalShadows: ReadonlySet<string> = EMPTY_SHADOWS,
  componentLocals: ComponentPropLocals | null = null,
  propLocalShadows: ReadonlySet<string> = EMPTY_SHADOWS,
  templatePropRoots: ReadonlySet<string> = EMPTY_SHADOWS,
  directComponentBodyDeclaration = false,
  parentKind: NormKind | null = null,
  belowTypeEdge = false,
): boolean {
  const facts = (kindFacts ??= buildKindFacts());
  // A top-level client statement is client code throughout: JSX is a component value anywhere
  // in it, as in a client callable's body. Its Module child frames say the same (`validateFrame`).
  const clientStatement = ambientAuthorityPolicyForTop(node) === "compiled-client-open";
  const pending: ValidationWork[] = [
    {
      phase: "node",
      node,
      valueContext: clientStatement ? "component" : valueContext,
      clientCallablesAllowed: clientStatement,
      propRoots: clientStatement && valueContext === "ordinary" ? EMPTY_SHADOWS : propRoots,
      templateArrow,
      attrSlots,
      elementAttribute: false,
      attributeOwner: null,
      lexicalShadows,
      componentLocals,
      propLocalShadows,
      templatePropRoots,
      directComponentBodyDeclaration,
      collectionDeclarationPosition: true,
      superScope: 0,
      privateNames: EMPTY_SHADOWS,
      parentKind,
      belowTypeEdge,
      typeRole: null,
    },
  ];
  let placementRefused = false;
  while (pending.length > 0) {
    const work = pending.pop()!;
    if (work.phase === "component-namespace") {
      if (!componentDeclarationNamespaceIsUnique(work.node)) {
        fail("ComponentDecl parameter and body declaration names must be unique");
      }
      continue;
    }
    if (validateFrame(work, pending, facts)) placementRefused = true;
  }
  return placementRefused;
}

/** The last `Missing` id found canonical; every `Missing` of one hash shares it. */
let canonicalMissingId: string | undefined;

/** A `Missing` child's own checks: the frame-level rules that apply to it (id and flags) and its local shape. */
function validateMissingChild(child: NormNode): void {
  if (isSharedMissingNode(child)) return;
  if (child.id !== canonicalMissingId) {
    if (!isCanonicalId("b3:", child.id)) fail(`malformed content id on ${child.kind}`);
    canonicalMissingId = child.id;
  }
  if ("exported" in child) {
    fail(
      child.exported !== true
        ? `malformed exported flag on ${child.kind}`
        : "exported is legal only on an exportable direct Module declaration",
    );
  }
  if ("defaultExport" in child) {
    fail(
      child.defaultExport !== true
        ? `malformed defaultExport flag on ${child.kind}`
        : "defaultExport is legal only on a direct Module FuncDecl or ComponentDecl",
    );
  }
  const localRefusal = localShapeRefusal(child, "ordinary");
  if (localRefusal !== null) fail(localRefusal);
}

/** A write's target reads `super` as its object (`super.x = v`), which the dialect refuses. */
function refuseSuperWrite(target: NormNode | undefined): void {
  const targetObject: NormNode | undefined =
    target === undefined
      ? undefined
      : Member.is(target)
        ? Member.object(target)
        : Index.is(target)
          ? Index.object(target)
          : undefined;
  if (kindOf(targetObject) === "Super") fail("Super is never an assignment target's object");
}

/**
 * The kinds `validateKindContext` has a rule for. Each of its rules first tests the node for one of
 * these kinds, so a node of any other kind (most nodes: identifiers, calls, members, literals and
 * type nodes) skips the call. A rule for another kind adds that kind here.
 */
const KIND_CONTEXT_RULE_KINDS: ReadonlySet<NormKind> = new Set<NormKind>([
  "PropRead",
  "Assign",
  "Update",
  "AssignArrayPattern",
  "AssignPatternProp",
  "AssignDefault",
  "AssignRest",
  "Fragment",
  "VarDecl",
  "InlineServerCallableDecl",
  "Case",
  "Default",
  "CollectionDecl",
  "ChainMember",
  "ChainIndex",
  "ChainCall",
  "FuncDecl",
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
  "SpreadAttr",
  "Attr",
  "Element",
  "Arrow",
  "ClassDecl",
  "EnumDecl",
  "GlobalAugmentation",
  "FuncOverload",
  "ClassComputedField",
  "ClassComputedMethod",
  "TypeAliasDecl",
  "InterfaceDecl",
]);

/**
 * The placement and value-context rules of one node of a `KIND_CONTEXT_RULE_KINDS` kind, run
 * before its local check. `valueContext` and `propRoots` are the node's own, after a client
 * callable opened them (`validateFrame`).
 */
function validateKindContext(
  frame: ValidationFrame,
  valueContext: ValueContext,
  propRoots: ReadonlySet<string> | null,
): void {
  const {
    node,
    templateArrow,
    attrSlots,
    elementAttribute,
    lexicalShadows,
    componentLocals,
    propLocalShadows,
    templatePropRoots,
    directComponentBodyDeclaration,
    parentKind,
  } = frame;
  if (PropRead.is(node)) {
    // Read before this node's local check, so the root may be absent.
    const root: string | undefined = PropRead.root(node);
    const isTemplateRead = root !== undefined && templatePropRoots.has(root);
    if (valueContext !== "component" && !isTemplateRead) {
      fail("PropRead is legal only inside a ComponentDecl body");
    }
    // Destructured form: the stored root must name a parameter property.
    if (!isTemplateRead && propRoots !== null && !propRoots.has(root!)) {
      fail(`PropRead root "${root}" is not a parameter of the enclosing ComponentDecl`);
    }
    const printableLocal = isTemplateRead
      ? root
      : root === undefined
        ? undefined
        : printablePropLocal(componentLocals, root);
    if (printableLocal !== undefined && propLocalShadows.has(printableLocal)) {
      fail(
        `PropRead root "${root}" is shadowed by printable local "${printableLocal}" at this position`,
      );
    }
  }
  if (Assign.is(node) || Update.is(node)) {
    // Read before this node's local check, so the target and its root may be absent.
    const target: NormNode | undefined = Assign.is(node)
      ? Assign.target(node)
      : Update.target(node);
    if (target !== undefined && PropRead.is(target)) {
      const targetRoot: string | undefined = PropRead.root(target);
      if (templatePropRoots.has(targetRoot ?? "")) {
        fail("a template item PropRead is not a component prop assignment target");
      }
    }
    refuseSuperWrite(target);
  }
  // A destructuring pattern's leaves are writes too.
  if (AssignArrayPattern.is(node))
    for (const element of AssignArrayPattern.elements(node)) refuseSuperWrite(element);
  if (AssignPatternProp.is(node) || AssignDefault.is(node) || AssignRest.is(node)) {
    // Read before this node's local check, so the target may be absent.
    const target: NormNode | undefined = AssignPatternProp.is(node)
      ? AssignPatternProp.target(node)
      : AssignDefault.is(node)
        ? AssignDefault.target(node)
        : AssignRest.target(node);
    refuseSuperWrite(target);
  }
  if (ClassDecl.is(node) && parentKind !== null && parentKind !== "Module") {
    fail("ClassDecl is legal only as a direct Module statement");
  }
  if (node.kind === "EnumDecl" && parentKind !== null && parentKind !== "Module") {
    fail("EnumDecl is legal only as a direct Module statement");
  }
  if (
    (node.kind === "ClassComputedField" || node.kind === "ClassComputedMethod") &&
    validationModule !== null &&
    moduleBindsNameV1(validationModule, "Symbol")
  ) {
    fail("a computed class member key reads the global Symbol, which this module rebinds");
  }
  if (node.kind === "FuncOverload" && parentKind !== null && parentKind !== "Module") {
    fail("FuncOverload is legal only as a direct Module statement");
  }
  if (node.kind === "GlobalAugmentation" && parentKind !== null && parentKind !== "Module") {
    fail("GlobalAugmentation is legal only as a direct Module statement");
  }
  if (
    (node.kind === "TypeAliasDecl" || node.kind === "InterfaceDecl") &&
    validationModule !== null &&
    parentKind !== "Module" &&
    parentKind !== "GlobalAugmentation"
  ) {
    const name = TypeAliasDecl.is(node) ? TypeAliasDecl.name(node) : InterfaceDecl.name(node);
    if (moduleTypeScopeNamesV1(validationModule).has(name)) fail(nestedTypeShadowMessageV1(name));
  }
  if (node.kind === "Fragment" && valueContext !== "component") {
    fail("Fragment requires a compiled client callable or template value context");
  }
  if (isServerModuleExport(node) && (parentKind !== "Module" || node.exported !== true)) {
    fail("a server-module export marker is legal only on an exported top-level VarDecl");
  }
  if (InlineServerCallableDecl.is(node) && parentKind !== "Module") {
    fail("InlineServerCallableDecl is legal only as a top-level Module declaration");
  }
  if ((Case.is(node) || Default.is(node)) && parentKind !== "SwitchStmt") {
    fail(`${node.kind} is legal only as a direct child of SwitchStmt`);
  }
  if (CollectionDecl.is(node) && !frame.collectionDeclarationPosition) {
    fail("CollectionDecl is legal only as a top-level const initializer or expression statement");
  }
  if (
    (node.kind === "ChainMember" || node.kind === "ChainIndex" || node.kind === "ChainCall") &&
    parentKind !== "OptionalChain"
  ) {
    fail(`${node.kind} is legal only as a direct child of OptionalChain`);
  }
  // The tier marker is a MODULE-scope declaration's property, exactly as
  // `exported` is. A component-body or block `FuncDecl` is client by position,
  // so a marker there would be a second way to say a thing that is already said
  // and the way that disagrees.
  //
  // `parentKind === null` means this node IS the validation root — a decl
  // subtree broadcast or decoded on its own (`channel`'s content-id-keyed IR).
  // There is no parent to judge placement against, so the rule has nothing to
  // say; asserting it anyway rejected a legitimately-marked declaration the
  // moment it travelled alone.
  if (isServerTierFunction(node) && parentKind !== null && parentKind !== "Module") {
    fail("the server tier marker is legal only on a top-level Module FuncDecl");
  }
  if (
    (node.kind === "CoreActionDecl" ||
      node.kind === "RouterClientActionDecl" ||
      node.kind === "RouterServerActionDecl" ||
      node.kind === "RouterClientQueryDecl" ||
      node.kind === "RouterServerQueryDecl") &&
    parentKind !== null &&
    parentKind !== "Module" &&
    !directComponentBodyDeclaration
  ) {
    fail(`${node.kind} is legal only as a direct Module or component Block declaration`);
  }
  // Platform control-flow slot containment: the extended
  // attr-value kinds (Element / Call / Arrow) are legal ONLY where the parent
  // element's platform contract declares the matching slot — `attrSlots` is
  // threaded from the parent Element (null everywhere else, including an
  // orphan Attr validated bare, which therefore keeps the bare-Attr rejects).
  if (SpreadAttr.is(node) && !elementAttribute) {
    fail("SpreadAttr is legal only in an Element attribute prefix");
  }
  if (Attr.is(node)) {
    // Read before this node's local check, so the name and value may be absent.
    const value: NormNode | undefined = Attr.value(node);
    const name: string | undefined = Attr.name(node);
    const attrName = name ?? "";
    const slotKind = attrSlots?.[attrName]?.kind;
    if (
      value?.kind === "Element" &&
      valueContext !== "component" &&
      slotKind !== "view" &&
      slotKind !== "errorFallback"
    ) {
      fail(`element-valued attribute ${name} is admissible only on a platform view-typed slot`);
    }
    // Split kind: CollectionDecl cannot reach here (a module-level statement, never an attribute value).
    if (value !== undefined && Call.is(value)) {
      // Platform read slots and ordinary value-attribute helper calls
      // share the zero-argument Ident Call form.
      // Non-bare Call is also admitted as a lifted expression tree.
      // View platform slots never carry Call. An event bind or key slot takes any
      // call, evaluated at the element.
      // Read before the Call's own local check; a malformed layout is refused there (KST_MALFORMED_WIRE_INPUT).
      const eventFactoryCall = /^on[A-Z]/.test(attrName);
      const callee: NormNode | undefined = Call.callee(value);
      if (slotKind === "view" && valueContext !== "component") {
        fail(
          `call-valued attribute ${attrName} is admissible only on a value/read slot (not a platform ${slotKind} slot)`,
        );
      }
      if (
        Call.argCount(value) === 0 &&
        callee !== undefined &&
        Ident.is(callee) &&
        !eventFactoryCall
      ) {
        // A bare getter. Structural read wires cannot borrow a same-spelled module readable.
        // Actual component Show values use installed Solid callability, as
        // ordinary value attributes do; retain the exact lexical binding.
        const calleeName: string | undefined = Ident.name(callee);
        if (
          slotKind !== "each" &&
          !(slotKind === "read" && componentLocals !== null) &&
          !(slotKind === "view" && valueContext === "component") &&
          slotKind !== undefined &&
          calleeName !== undefined &&
          lexicalShadows.has(calleeName) &&
          !templatePropRoots.has(calleeName)
        ) {
          fail(`attribute ${name} cannot call a template/prop binding as a readable`);
        }
      }
      // Non-bare Call: lifted read-position expression — structural shape only
      // here; provenance is reparse-congruence at graph wire admission.
    }
    // General expression-valued attrs (Unary/Binary/…) — not on a view slot.
    if (
      value &&
      (value.kind === "Unary" ||
        value.kind === "Binary" ||
        value.kind === "Logical" ||
        value.kind === "Cond" ||
        value.kind === "Member" ||
        value.kind === "Index" ||
        value.kind === "TemplateLit" ||
        value.kind === "Assign" ||
        value.kind === "Update")
    ) {
      if (slotKind === "view" && valueContext !== "component") {
        fail(`expression-valued attribute ${attrName} is admissible only on a value/read slot`);
      }
    }
    if (value?.kind === "Arrow") {
      // Platform key selector (single-param) OR bind-position handler using
      // the shared native-handler parameter grammar.
      if (slotKind === "keyFn") {
        if (isStructuralJsxValue(Arrow.body(value))) {
          fail(`platform key slot ${attrName} must return an ordinary expression`);
        }
      } else if (
        slotKind === "errorFallback" ||
        (slotKind === "view" && valueContext === "component")
      ) {
        // Exact compatibility belongs to the installed fallback declaration.
        // The expression retains the ordinary compiled-client callable grammar.
      } else if (attrName === "ref") {
        if (paramsOf(Arrow.params(value)).length !== 1) {
          fail("Solid callback ref must take exactly one parameter");
        }
        if (isStructuralJsxValue(Arrow.body(value))) {
          fail("Solid callback ref must not have a JSX body");
        }
      } else if (/^on[A-Z]/.test(attrName)) {
        // Structural fast-fail only (non-Element body); parameters use the
        // ordinary arrow grammar. Provenance for the body is REPARSE-CONGRUENCE
        // at graph lift/wire re-admission.
        if (isStructuralJsxValue(Arrow.body(value))) {
          fail(`bind-position arrow ${attrName} must not have a JSX body`);
        }
      } else if (!elementAttribute || attrSlots !== null) {
        fail(
          `arrow-valued attribute ${attrName} is admissible only on a platform key slot or bind-position on[A-Z] attribute`,
        );
      }
    }
    // Platform slot admissibility, from the SLOT side (#472). The
    // arms above enumerate VALUE kinds, so every kind they do not name — a
    // StrLit, BoolLit, Ident, PropRead — reached a view/keyFn slot unexamined.
    // That is the same defect this ADR closed in `normalize.ts`, mirrored: an
    // IR validator that blesses what the parser refuses breaks
    // `parse(print(g)) ≅ g` from the decoder side, exactly as the className
    // rider below already anticipated for its own case. Runs LAST so the
    // enumerated arms keep their more specific wording where they apply.
    if (slotKind !== undefined && value !== undefined) {
      const rule = PLATFORM_SLOT_ADMISSION[slotKind];
      if (rule.enforced && !rule.admits(value.kind)) {
        fail(rule.detail(attrName));
      }
    }
  }
  // An Arrow element child is the platform template: legal only where
  // the tag's contract declares a template children slot.
  if (Element.is(node)) {
    // A template arrow is element content, never an attribute or the ref.
    for (const child of Element.content(node)) {
      if (!Arrow.is(child)) continue;
      if (!isPlatformTemplateArrowChild(node, child)) {
        if (valueContext === "component" && isComponentValue(child)) continue;
        fail("an arrow element child is admissible only in a platform template slot");
      }
      // Read before this Arrow's own local check, so the body may be absent.
      const templateBody: NormNode | undefined = Arrow.body(child);
      if (
        templateBody === undefined ||
        (templateBody.kind !== "Block" && !isComponentValue(templateBody))
      ) {
        fail("a platform template arrow body must be a compiled component value or block");
      }
      // Template subtrees retain the authorable-atom and canonical attribute
      // spelling fences. General block, annotation, and expression grammar is
      // validated by the ordinary node rules below.
      // Template-only canonical-atom fence (handlers use reparse-congruence;
      // template fences stay untouched).
      const fenceTemplateAtom = (n: NormNode): void => {
        // A pattern parameter carries no name (`PatternParam`; `Param.is` excludes it).
        const atom: string | undefined = Ident.is(n)
          ? Ident.name(n)
          : PropRead.is(n)
            ? PropRead.root(n)
            : Param.is(n)
              ? Param.name(n)
              : undefined;
        if (atom !== undefined && (!isIdentAtom(atom) || RESERVED_LITERAL_ATOMS.has(atom))) {
          fail(`template identifier atom ${JSON.stringify(atom)} is not an authorable identifier`);
        }
      };
      const walkTemplate = (
        n: NormNode,
        binders: ReadonlySet<string>,
        inExprArrow: boolean,
        templatePosition = false,
      ): void => {
        fenceTemplateAtom(n);
        if (NumLit.is(n)) {
          const atom = NumLit.value(n) ?? "";
          if (atom !== String(Number(atom)) || atom[0] === "-") {
            fail(`template numeric atom ${JSON.stringify(atom)} is not the canonical spelling`);
          }
        }
        if (BoolLit.is(n)) {
          const value: string | undefined = BoolLit.value(n);
          if (value !== "true" && value !== "false") {
            fail(`template boolean atom ${JSON.stringify(value)} is not canonical`);
          }
        }
        const identName: string | undefined = Ident.is(n) ? Ident.name(n) : undefined;
        if (!inExprArrow && identName !== undefined && binders.has(identName)) {
          fail("a template binder occurrence in value position is a PropRead, never an Ident");
        }
        if (n.kind === "Element") {
          // Every child above the type edge (AttrList and Missing children included, which
          // hold no template atoms); only content arrows are templates.
          for (let i = 0; i < childCount(n); i += 1) {
            if (isTypeEdgeChild(n, i)) continue;
            const nested = childAt(n, i);
            walkTemplate(nested, binders, inExprArrow, isPlatformTemplateArrowChild(n, nested));
          }
          return;
        }
        if (Arrow.is(n) || FunctionExpr.is(n)) {
          const isTemplateArrow = Arrow.is(n) && templatePosition;
          const nestedBinders = new Set(binders);
          for (const name of lexicalBindingsForChild(n, FunctionLike.slots.body)) {
            // Only a template arrow creates PropRead roots. Ordinary callback
            // parameters are lexical Idents and may shadow an outer template item.
            if (isTemplateArrow) nestedBinders.add(name);
            else nestedBinders.delete(name);
          }
          const childInExprArrow = !isTemplateArrow;
          // Binder Idents inside parameter patterns are declarations, not value
          // occurrences; only their defaults are read, in the enclosing scope.
          const walkBinder = (target: NormNode): void => {
            if (target.kind === "Ident" || target.kind === "Missing") {
              fenceTemplateAtom(target);
              return;
            }
            if (
              target.kind === "ArrayPattern" ||
              target.kind === "ObjectPattern" ||
              target.kind === "RestElement"
            ) {
              forEachChild(target, walkBinder);
              return;
            }
            // Both keyed and array-element (`PatternDefault`) defaults: the target binds, the
            // default is read in the enclosing scope.
            if (PatternProp.is(target) || PatternDefault.is(target)) {
              const [bound, value]: readonly [NormNode | undefined, NormNode | undefined] =
                PatternProp.is(target)
                  ? [PatternProp.target(target), PatternProp.default(target)]
                  : [PatternDefault.target(target), PatternDefault.default(target)];
              if (bound !== undefined) walkBinder(bound);
              if (value !== undefined) walkTemplate(value, binders, childInExprArrow);
              return;
            }
            walkTemplate(target, binders, childInExprArrow);
          };
          // Read before the function's own local check: every field may be absent.
          const walkValue = (value: NormNode | undefined, scope: ReadonlySet<string>): void => {
            if (value !== undefined) walkTemplate(value, scope, childInExprArrow);
          };
          // Annotations, the return type and type parameters are below the type edge: type nodes
          // hold no template atoms.
          const paramList: NormNode | undefined = FunctionLike.params(n);
          for (const param of paramsOf(paramList)) {
            fenceTemplateAtom(param);
            if (Param.is(param)) {
              walkValue(Param.default(param), binders);
            } else if (PatternParam.is(param)) {
              const pattern: NormNode | undefined = PatternParam.pattern(param);
              if (pattern !== undefined) walkBinder(pattern);
              walkValue(PatternParam.default(param), binders);
            }
          }
          if (paramList !== undefined && !ParamList.is(paramList))
            walkValue(paramList, nestedBinders);
          walkValue(FunctionLike.body(n), nestedBinders);
          return;
        }
        // Split kind: CollectionDecl cannot reach here (a module-level statement, never in a template).
        if (Call.is(n)) {
          const callee: NormNode | undefined = Call.callee(n);
          if (callee !== undefined) walkTemplate(callee, binders, true);
          for (const argument of Call.args(n)) walkTemplate(argument, binders, false);
          return;
        }
        if (ChainCall.is(n)) {
          for (const argument of ChainCall.args(n)) walkTemplate(argument, binders, false);
          return;
        }
        for (let i = 0; i < childCount(n); i += 1) {
          if (!isTypeEdgeChild(n, i)) walkTemplate(childAt(n, i), binders, inExprArrow);
        }
      };
      walkTemplate(child, new Set(), false, true);
    }
  }
  // Outside a component, an element-bodied Arrow exists ONLY as a platform
  // template. Component value context deliberately admits JSX through nested
  // client callables; the template position separately passes `templateArrow`.
  if (
    Arrow.is(node) &&
    !templateArrow &&
    valueContext !== "component" &&
    kindOf(Arrow.body(node)) === "Element"
  ) {
    fail("an element-bodied arrow is admissible only in a platform template slot");
  }
}

/**
 * One node's checks, then its children's frames pushed onto `pending` (first child on top).
 * Returns whether a child is an `InlineServerFunction` outside an expression position.
 */
function validateFrame(
  frame: ValidationFrame,
  pending: ValidationWork[],
  kinds: ReadonlyMap<string, KindFacts>,
): boolean {
  const {
    node,
    clientCallablesAllowed,
    templateArrow,
    attributeOwner,
    lexicalShadows,
    componentLocals,
    propLocalShadows,
    templatePropRoots,
    parentKind,
    belowTypeEdge,
    typeRole,
  } = frame;
  const facts = kinds.get(node.kind);
  if (facts === undefined) return fail(`unknown kind ${String(node.kind)}`);
  const flags = facts.flags;
  const opensClientValues = clientCallablesAllowed && (flags & KF_CLIENT_CALLABLE) !== 0;
  const valueContext = opensClientValues ? "component" : frame.valueContext;
  const propRoots =
    opensClientValues && frame.valueContext === "ordinary" ? EMPTY_SHADOWS : frame.propRoots;
  const inlineServerCallable = (flags & KF_INLINE_SERVER) !== 0;
  const serverTierFunction = (flags & KF_FUNC_DECL) !== 0 && isServerTierFunction(node);
  // Parameters are read before this node's local check, so a malformed list reads as empty.
  if (serverTierFunction) {
    let optionalSeen = false;
    for (const param of paramsOf(FuncDecl.params(node as NormNodeOf<"FuncDecl">))) {
      if (isOptionalParameter(param)) optionalSeen = true;
      // A rest parameter is last by the ParamList grammar and takes the optional tail.
      else if (PatternParam.is(param) && kindOf(PatternParam.pattern(param)) === "RestElement")
        continue;
      else if (optionalSeen) fail("named server optional parameters must form a trailing suffix");
    }
  }
  if (
    inlineServerCallable &&
    paramsOf(
      FunctionLike.params(node as NormNodeOf<"InlineServerCallableDecl" | "InlineServerFunction">),
    ).some(isOptionalParameter)
  ) {
    fail("inline server parameters must be required");
  }
  if (!isCanonicalId("b3:", node.id)) fail(`malformed content id on ${node.kind}`);
  if ("exported" in node && node.exported !== true) {
    fail(`malformed exported flag on ${node.kind}`);
  }
  if (
    node.exported === true &&
    (parentKind !== "Module" ||
      (!isExportableDeclaration(node) && !ImportDecl.is(node) && !NamespaceImportDecl.is(node)))
  ) {
    fail(`exported is legal only on an exportable direct Module declaration`);
  }
  if ("defaultExport" in node && node.defaultExport !== true) {
    fail(`malformed defaultExport flag on ${node.kind}`);
  }
  if (
    node.defaultExport === true &&
    (parentKind !== "Module" || (node.kind !== "FuncDecl" && node.kind !== "ComponentDecl"))
  ) {
    fail("defaultExport is legal only on a direct Module FuncDecl or ComponentDecl");
  }
  if ((flags & KF_KIND_CONTEXT) !== 0) validateKindContext(frame, valueContext, propRoots);
  // className used to be static-string-only here (rider / normalize
  // KST_INVALID_JSX_ATTRIBUTE_OR_CHILD). removes that: className carries the SAME value grammar as
  // every other attribute, so a reactive class expression is admitted in place
  // exactly as `title={open() ? "a" : "b"}` already was — as a `Cond`/`Logical`/
  // `Call`/`PropRead` node, not as a hoisted memo declaration.
  //
  // The one-normalization concern this check was written for — that a
  // decoder-admitted non-`StrLit` className could print→reparse to a different
  // content id — is discharged by the same machinery that discharges it for
  // every other attribute, not waived: a lifted body is named by its own
  // content hash (`memoLiftName`), and a `PropRead` prints back to the one
  // spelling its parameter form selects. `class-canonicalize.ts` now
  // canonicalizes only `StrLit` values, so the at-rest collapse of equal static
  // spellings is unchanged. Round-trip is asserted directly rather than assumed
  // — see the className round-trip cases in the dynamic-class tests.
  const localRefusal = facts.localShape(node, valueContext);
  if (localRefusal !== null) {
    if (node.kind === "Instance" || node.kind === "InstanceMember")
      throw new IrError("KST_TEMPLATE_INSTANCE_MARKER_INVALID", localRefusal);
    if (node.kind === "Assembly") throw new IrError("KST_ASSEMBLY_RECORD_INVALID", localRefusal);
    fail(localRefusal);
  }
  if (instanceMetadataV1(node) !== undefined && parentKind !== "Module") {
    throw new IrError(
      "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
      "catalog instance metadata is legal only on direct Module declarations",
    );
  }
  const bindingRule = belowTypeEdge ? facts.belowTypeEdgeRule : facts.aboveTypeEdgeRule;
  if (bindingRule !== undefined) bindingRule(node);
  if (facts.typeRoleRule !== undefined) facts.typeRoleRule(node, typeRole);
  const count = childCount(node);
  // A leaf has no child frame to derive.
  if (count === 0) return false;
  const isComponentDecl = (flags & KF_COMPONENT_DECL) !== 0;
  const childValueContext = isComponentDecl
    ? "component"
    : inlineServerCallable
      ? "ordinary"
      : valueContext;
  const childClientCallablesAllowed =
    inlineServerCallable || serverTierFunction ? false : clientCallablesAllowed;
  let childPropRoots = propRoots;
  let childShadows = lexicalShadows;
  let childComponentLocals = componentLocals;
  let childPropLocalShadowBase = propLocalShadows;
  let childTemplatePropRoots = templatePropRoots;
  if (isComponentDecl) {
    const params = ComponentDecl.params(node as NormNodeOf<"ComponentDecl">) ?? null;
    childPropRoots = params === null ? new Set() : componentPropRoots(params);
    childComponentLocals = componentPropLocals(params);
    childPropLocalShadowBase = EMPTY_SHADOWS;
    if (params !== null) {
      // Component prop LOCALS join the
      // ACCUMULATED shadow set so read slots deep inside templates still refuse
      // them. LOCAL names, never property names — `{ source: local }` binds
      // `local`; a module memo named `source` stays callable.
      const grown = new Set(childShadows);
      for (const l of componentParamLocals(params)) grown.add(l);
      childShadows = grown;
    }
  }
  if (inlineServerCallable) {
    // Server functions execute under server authority, not the enclosing
    // component's render/prop authority. Their parameters and body therefore
    // restart every component-specific validation context. Ordinary client
    // callables intentionally inherit those contexts.
    childPropRoots = null;
    childShadows = EMPTY_SHADOWS;
    childComponentLocals = null;
    childPropLocalShadowBase = EMPTY_SHADOWS;
    childTemplatePropRoots = EMPTY_SHADOWS;
  }
  const isElement = (flags & KF_ELEMENT) !== 0;
  const isModule = (flags & KF_MODULE) !== 0;
  // An Element's attributes are the children of its `AttrList` (the local check above admitted
  // the layout); the list's frame carries the Element's platform slots to them.
  const attrListOwner: AttributeOwner | null =
    isElement && Element.attrCount(node as NormNodeOf<"Element">) > 0
      ? attributeOwnerOf(Element.tag(node as NormNodeOf<"Element">))
      : null;
  // An Arrow content child of a tag with a template children slot is the platform template.
  const templateSlotOwner =
    isElement &&
    platformSlotOf(Element.tag(node as NormNodeOf<"Element">), "children")?.kind === "template";
  // A direct Module statement, or the validation root (a declaration validated on its own).
  const topLevel = parentKind === "Module" || parentKind === null;
  // The scope this node opens is derived once for all its children: a decoded tree is not
  // issued, so the derivation is not cached, and per child it grew with every sibling.
  // Most nodes open no scope: their children then see none, and the derivation is skipped.
  const childScopes = opensChildScope(node)
    ? lexicalBindingOccurrencesForChildren(node)
    : undefined;
  let scopeNames: readonly string[] | undefined;
  /** `childPropLocalShadowBase` plus `scopeNames`, shared by the children that see the scope. */
  let grownPropShadows: ReadonlySet<string> | undefined;
  // A `TypeAnn` passes its role to its child; otherwise only `roleSlot` has one.
  const passesTypeRole = (flags & KF_TYPE_ANN) !== 0;
  const roleSlot = passesTypeRole ? -1 : facts.roleSlot;
  const slotRole = facts.slotRole;
  // Per-node facts of the child frames, read once rather than per child.
  const typeEdgeMask = belowTypeEdge ? 0 : facts.typeEdgeMask;
  const childDirectComponentBodyDeclaration =
    node.kind === "Block" && parentKind === "ComponentDecl";
  const collectionStatement = topLevel && node.kind === "ExprStmt";
  const collectionConstInitSlot =
    topLevel && VarDecl.is(node) && VarDecl.declKind(node) === "const" ? VarDecl.slots.init : -1;
  const childIsAttribute = attributeOwner !== null;
  const superScope = childSuperScope(node, parentKind, frame.superScope);
  const privateNames = ClassDecl.is(node) ? classPrivateNameSet(node) : frame.privateNames;
  const ownsTemplateArrowParams = isComponentDecl || (node.kind === "Arrow" && templateArrow);
  let placementRefused = false;
  if (isComponentDecl) {
    pending.push({ phase: "component-namespace", node: node as NormNodeOf<"ComponentDecl"> });
  }
  // Child frames are pushed in order, then that segment is reversed: the first child pops first.
  const firstFrame = pending.length;
  // Structural walk: every child, type edges included.
  for (let childIndex = 0; childIndex < count; childIndex += 1) {
    const child = childAt(node, childIndex);
    // An absent field: no contextual rule reads a `Missing` node, so it gets no frame. Whether
    // this field admits `Missing` is the parent's local check above.
    if (child.kind === "Missing") {
      validateMissingChild(child);
      continue;
    }
    if (
      child.kind === "InlineServerFunction" &&
      !isLegalInlineServerFunctionContext(child, node, childIndex, null, null)
    ) {
      placementRefused = true;
    }
    if (PrivateMember.is(child) && !privateNames.has(PrivateMember.name(child))) {
      fail(`#${PrivateMember.name(child)} is legal only inside a class that declares it`);
    }
    if (child.kind === "Super" && !isLegalSuperPosition(node, childIndex, superScope)) {
      fail(
        "Super is legal only as a derived class constructor's super call callee or a class member's super property object",
      );
    }
    const childBelowTypeEdge = belowTypeEdge || isTypeEdgeIndex(typeEdgeMask, childIndex);
    const opened = childScopes?.[childIndex];
    const openedBindings =
      opened === undefined || opened.length === 0
        ? NO_NAMES
        : (scopeNames ??= [...new Set(opened.map((binding) => binding.name))]);
    // `lexicalShadows` is the specialized read-slot fence for component prop
    // locals and platform-template binders. Ordinary lexical declarations are
    // tracked separately below for printable PropRead shadowing.
    const positionalShadows = childShadows;
    const positionalPropShadows =
      openedBindings.length === 0 || ownsTemplateArrowParams
        ? childPropLocalShadowBase
        : (grownPropShadows ??= growSet(childPropLocalShadowBase, openedBindings));
    // A platform template arrow adds its parameters as separate PropRead roots
    // and always carries compiled component-value context.
    if (templateSlotOwner && Arrow.is(child)) {
      pending.push(
        templateArrowFrame(
          node,
          child,
          childClientCallablesAllowed,
          childPropRoots,
          childComponentLocals,
          positionalShadows,
          positionalPropShadows,
          childTemplatePropRoots,
          superScope,
          privateNames,
          childBelowTypeEdge,
        ),
      );
      continue;
    }
    // A top-level client statement opens component values as a client callable does; any
    // other top-level statement is server or declaration code.
    const clientStatement =
      isModule && ambientAuthorityPolicyForTop(child) === "compiled-client-open";
    pending.push({
      phase: "node",
      node: child,
      valueContext: isModule ? (clientStatement ? "component" : "ordinary") : childValueContext,
      clientCallablesAllowed: isModule ? clientStatement : childClientCallablesAllowed,
      propRoots: clientStatement ? EMPTY_SHADOWS : childPropRoots,
      templateArrow: false,
      // An Attr of an element sees the element's platform slots (null elsewhere).
      attrSlots: childIsAttribute && Attr.is(child) ? attributeOwner.slots : null,
      elementAttribute: childIsAttribute,
      attributeOwner:
        attrListOwner !== null && childIndex === Element.slots.attrList ? attrListOwner : null,
      lexicalShadows: positionalShadows,
      componentLocals: childComponentLocals,
      propLocalShadows: positionalPropShadows,
      templatePropRoots: childTemplatePropRoots,
      directComponentBodyDeclaration: childDirectComponentBodyDeclaration,
      collectionDeclarationPosition: collectionStatement || childIndex === collectionConstInitSlot,
      superScope,
      privateNames,
      parentKind: node.kind,
      belowTypeEdge: childBelowTypeEdge,
      typeRole: passesTypeRole ? typeRole : childIndex === roleSlot ? slotRole : null,
    });
  }
  for (let low = firstFrame, high = pending.length - 1; low < high; low += 1, high -= 1) {
    const swap = pending[low]!;
    pending[low] = pending[high]!;
    pending[high] = swap;
  }
  return placementRefused;
}

/** `ValidationFrame.superScope` bits. A class member body or field initializer: `super.x`. */
const SUPER_PROPERTY = 1 << 0;
/** A derived class's constructor: `super(...)`. */
const SUPER_CALL = 1 << 1;
/** The members of a class with heritage. */
const SUPER_DERIVED = 1 << 2;

/**
 * The `superScope` of a node's children. A class member opens one; arrows and other nodes pass
 * theirs on; every other function, and a class member's FunctionExpr only through its member,
 * closes it.
 */
function childSuperScope(node: NormNode, parentKind: NormKind | null, scope: number): number {
  switch (node.kind) {
    case "ClassDecl":
      return ClassDecl.heritage(node) === undefined ? 0 : SUPER_DERIVED;
    case "ClassField":
    case "ClassMethod":
    case "ClassComputedField":
    case "ClassComputedMethod":
      return SUPER_PROPERTY;
    case "ClassConstructor":
      return SUPER_PROPERTY | ((scope & SUPER_DERIVED) === 0 ? 0 : SUPER_CALL);
    case "FunctionExpr":
      return parentKind === "ClassMethod" ||
        parentKind === "ClassComputedMethod" ||
        parentKind === "ClassConstructor"
        ? scope
        : 0;
    case "FuncDecl":
    case "InlineServerCallableDecl":
    case "InlineServerFunction":
    case "ComponentDecl":
      return 0;
    default:
      return scope;
  }
}

/** The private names (without `#`) a class's fields, methods and accessors declare. */
function classPrivateNameSet(node: NormNodeOf<"ClassDecl">): ReadonlySet<string> {
  let names: Set<string> | undefined;
  for (const member of ClassDecl.members(node) as readonly NormNode[]) {
    const key = ClassField.is(member)
      ? ClassField.key(member)
      : ClassMethod.is(member)
        ? ClassMethod.key(member)
        : undefined;
    if (key?.startsWith("#") === true) (names ??= new Set()).add(key.slice(1));
  }
  return names ?? EMPTY_SHADOWS;
}

/** A `Super` child at `childIndex` of `parent`: a super call's callee or a super property's object. */
function isLegalSuperPosition(parent: NormNode, childIndex: number, scope: number): boolean {
  if (Call.is(parent)) return childIndex === Call.slots.callee && (scope & SUPER_CALL) !== 0;
  return (
    (Member.is(parent) || Index.is(parent)) &&
    childIndex === Member.slots.object &&
    (scope & SUPER_PROPERTY) !== 0
  );
}

/** The frame of a platform template arrow, an Element content child (`validateFrame`). */
function templateArrowFrame(
  element: NormNode,
  child: NormNodeOf<"Arrow">,
  clientCallablesAllowed: boolean,
  propRoots: ReadonlySet<string> | null,
  componentLocals: ComponentPropLocals | null,
  positionalShadows: ReadonlySet<string>,
  positionalPropShadows: ReadonlySet<string>,
  templatePropRoots: ReadonlySet<string>,
  superScope: number,
  privateNames: ReadonlySet<string>,
  belowTypeEdge: boolean,
): ValidationFrame {
  // Named and destructured parameters alike bind PropRead roots.
  const params = [...lexicalBindingsForChild(child, Arrow.slots.body)];
  const body: NormNode | undefined = Arrow.body(child);
  const containsPropRoot = (candidate: NormNode | undefined, root: string): boolean =>
    candidate !== undefined &&
    ((PropRead.is(candidate) && PropRead.root(candidate) === root) ||
      someChild(candidate, (nested) => containsPropRoot(nested, root)));
  for (const root of propRoots ?? []) {
    const local = printablePropLocal(componentLocals, root);
    if (
      local !== undefined &&
      params.includes(local) &&
      !params.includes(root) &&
      containsPropRoot(body, root)
    ) {
      fail(`PropRead root "${root}" is shadowed by printable local "${local}" at this position`);
    }
  }
  const grown = new Set(positionalShadows);
  for (const b of params) grown.add(b);
  const grownTemplatePropRoots = growSet(templatePropRoots, params);
  const templatePropShadows = new Set(positionalPropShadows);
  // The template parameters are the innermost printable locals. They
  // override same-named component-body declarations for this subtree.
  for (const b of params) templatePropShadows.delete(b);
  return {
    phase: "node",
    node: child,
    valueContext: "component",
    clientCallablesAllowed,
    propRoots,
    templateArrow: true,
    attrSlots: null,
    elementAttribute: false,
    attributeOwner: null,
    lexicalShadows: grown,
    componentLocals,
    propLocalShadows: templatePropShadows,
    templatePropRoots: grownTemplatePropRoots,
    directComponentBodyDeclaration: false,
    collectionDeclarationPosition: false,
    superScope,
    privateNames,
    parentKind: element.kind,
    belowTypeEdge,
    typeRole: null,
  };
}

/** Structural + id equality. */
export function deepEqualNode(a: NormNode, b: NormNode): boolean {
  if (
    a.id !== b.id ||
    a.kind !== b.kind ||
    (a.exported === true) !== (b.exported === true) ||
    (a.defaultExport === true) !== (b.defaultExport === true)
  ) {
    return false;
  }
  // Structural walker: atoms of every kind are compared verbatim (a registered whole-node reader).
  if (a.atoms.length !== b.atoms.length || childCount(a) !== childCount(b)) return false;
  for (let i = 0; i < a.atoms.length; i++) if (a.atoms[i] !== b.atoms[i]) return false;
  for (let i = 0; i < childCount(a); i++) {
    if (!deepEqualNode(childAt(a, i), childAt(b, i))) return false;
  }
  return true;
}

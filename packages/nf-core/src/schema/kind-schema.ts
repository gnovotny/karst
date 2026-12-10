/**
 * Declarative kind schema (docs/specs/nf-ir.md#node-model). The single authority
 * for NF layouts: each kind declares its containment class, named atom fields and named child
 * fields in stored order, so positions are compiled from field order and the node stays
 * `{ kind, atoms, children }`.
 *
 * `scripts/gen-nf-schema.mts` generates from these declarations (`../generated/`): the kind list,
 * `NormKind` and the `NormNodeOf<K>` union, named accessors, local-shape builders, visitor keys,
 * the child-role function, the local-shape tables `validateNode` consumes and, with `./roster-vocabulary.ts`, `atlas`'s roster kind and role tags. Nothing in
 * product code interprets this file at runtime.
 *
 * Key order is the kind order (`KINDS`) and the roster kind tag order: append new kinds; a
 * reorder changes tags and needs a format bump.
 */
import type { NormKind } from "../kinds";
import {
  ASSIGN_OPS,
  BINARY_OPS,
  DECL_KINDS,
  LOGICAL_OPS,
  TYPE_KEYWORDS,
  UNARY_OPS,
  UPDATE_FIXES,
  UPDATE_OPS,
} from "../kinds";
import {
  ARROW_COMPONENT_ATOM,
  ASYNC_ATOM,
  ASYNC_GENERATOR_ATOM,
  CHAIN_NON_NULL_ATOM,
  FOR_AWAIT_ATOM,
  FUNCTION_FLAVOR_ATOMS,
  GENERATOR_ATOM,
  OPTIONAL_CHAIN_MODE_ATOMS,
  TYPE_PARAM_CONST_ATOM,
  YIELD_DELEGATE_ATOM,
} from "../marker";
import { IMPORT_TARGET_KINDS, TYPE_ONLY_IMPORT_ATOM } from "../import-target";
import {
  GET_ARROW_ATOM,
  GET_FUNCTION_ATOM,
  SERVER_MODULE_DIRECTIVE_ATOM,
  SERVER_MODULE_EXPORT_ATOM,
  SERVER_TIER_ATOM,
} from "../tier";
import type { ChildRole } from "./roster-vocabulary";

// ---------------------------------------------------------------------------
// Declaration format
// ---------------------------------------------------------------------------

type Cardinality = "one" | "optional" | "list";

/** Named atom grammars; `oneOf` is a closed literal set (a flag when the field is optional). */
type AtomGrammarName = "any" | "nonEmpty" | "ident" | "bindingName" | "typeBinder" | "paramName";
export type AtomGrammar =
  | AtomGrammarName
  | { readonly oneOf: readonly string[] }
  | readonly AtomGrammar[];

interface TupleMember {
  readonly name: string;
  readonly grammar: AtomGrammar;
}

/**
 * One atom field. `grammar` stores one atom per occurrence; `tuple` stores a fixed-width group
 * (`ImportDecl` triples, router `["live-refresh", handle]`). An optional field is a literal flag,
 * a single trailing group, or a free-form atom that is the last field. A list names one
 * member (`item`) for its count and index accessors; a tuple list reads each member by name
 * (`bindingImported(node, i)`).
 */
export type AtomField = {
  readonly name: string;
  readonly card: Cardinality;
  /** `list` only: minimum occurrence count. */
  readonly min?: number;
  /** `list` only: member name (`quasi` gives `quasiCount(node)` and `quasi(node, i)`). */
  readonly item?: string;
} & (
  | { readonly grammar: AtomGrammar; readonly tuple?: never }
  | { readonly tuple: readonly TupleMember[]; readonly grammar?: never }
);

/** Kind refinements selected by atoms, used where a field admits only some nodes of a kind. */
type VariantName =
  | "bindingIdent" // Ident whose atom is an authorable binding name
  | "identLeaf" // Ident with an identifier atom and no children
  | "propPath"; // PropRead with a member path

export interface AllowEntry {
  readonly kind: NormKind;
  readonly variant?: VariantName;
  /** Admitted only in a compiled component value context (today's `valueContext`). */
  readonly context?: "component";
}

export type KindClassName =
  | "Stmt"
  | "Expr"
  | "ComponentValue"
  | "BindingTarget"
  | "AssignmentTarget"
  | "AttrValue"
  | "ElementChild"
  | "FragmentChild"
  | "ChainSegment"
  | "ArrayPatternElement"
  | "AssignPatternTarget"
  | "AssignPatternElement"
  | "Type"
  | "ReturnType"
  | "TupleElement"
  | "TypeMember";

type AllowItem = NormKind | KindClassName | AllowEntry;
export type Allow = AllowItem | readonly AllowItem[];

/** A child role from the roster vocabulary (`./roster-vocabulary.ts`). */
export type Role = ChildRole;

/**
 * A field that holds a wrapper list node (`TypeArgs`, `AttrList`, `VarDeclList`,
 * `InterfaceHeritageList`), read through its owner as a flat list:
 * `<list>(node)`, `<item>Count(node)`, `<item>(node, i)` and `<item>Path(node, i)` (the child-index
 * path from the owner). The wrapper's only field is its member list.
 */
export interface FlattenedList {
  readonly wrapper: NormKind;
  readonly list: string;
  readonly item: string;
  /** Also `<other>(node)`: the field's child when it is neither the wrapper nor `Missing`. */
  readonly other?: string;
}

export interface ChildField {
  readonly name: string;
  readonly card: Cardinality;
  readonly allow: Allow;
  /** `Missing` is itself a value here (array holes); the accessor returns it. */
  readonly missingIsValue?: true;
  /** `list` only: minimum member count. */
  readonly min?: number;
  /** `list` only: member name (`arg` gives `argCount(node)` and `arg(node, i)`). */
  readonly item?: string;
  /** Type edge: runtime visitor keys skip this field. */
  readonly typeEdge?: true;
  /** Identity-bearing metadata: skipped by runtime, type and fact walks. */
  readonly metadata?: true;
  /**
   * Child-index accessor for APIs that take a position: `<name>Slot(node)`
   * (undefined when an optional field is `Missing`), or `<item>Slot(node, i)` for a list.
   */
  readonly slot?: true;
  /** The field holds a wrapper list, also read as a flat list. */
  readonly flatten?: FlattenedList;
  /** Role of each member; `roleByKind` overrides it per member kind. */
  readonly role: Role;
  readonly roleByKind?: Partial<Record<NormKind, Role>>;
}

/** Consistency rules between fields; `./rules.ts`. */
type AtomRuleName = "serverTierFlavor" | "getServerTier";
type NodeRuleName =
  | "templateQuasis"
  | "yieldDelegateOperand"
  | "routerActionOptions"
  | "routerQueryOptions"
  | "noConstTypeParams"
  | "optionalChainHasOptional"
  | "singleDefaultClause"
  | "paramListOrder"
  | "optionalParamNoDefault"
  | "restParamPlain"
  | "objectMethodValue"
  | "uniqueTypeParamNames"
  | "restLast"
  | "assignPatternOp"
  | "assignRestLast"
  | "uniqueAttrNames"
  | "varDeclListKind"
  | "uniqueComponentBindings"
  | "reexportBindings"
  | "namespaceImportMembers"
  | "importTarget"
  | "typeOnlyBindings"
  | "moduleReferences"
  | "templateTypeTexts"
  | "literalTypeValue"
  | "typeRefName"
  | "typePredicateType"
  | "setterParam"
  | "indexSigParam"
  | "tupleLabel"
  | "instanceRecord"
  | "instanceMemberRecord"
  | "assemblyRecord"
  | "classHeritage"
  | "singleClassConstructor"
  | "classFieldShape"
  | "classMethodShape"
  | "classConstructorShape"
  | "classPrivateNames"
  | "classComputedKey"
  | "classComputedMethodShape"
  | "enumMembers"
  | "componentContract";

/**
 * Containment class; `EXPR_KINDS`, `STMT_KINDS` and `TYPE_KINDS` derive from it. A
 * `type` kind is a type node: it occurs only below a type edge and has no runtime children.
 */
export type KindClass = "expr" | "stmt" | "neither" | "type";

export interface KindDecl {
  readonly class: KindClass;
  readonly atomFields: readonly AtomField[];
  readonly childFields: readonly ChildField[];
  readonly atomRules?: readonly AtomRuleName[];
  readonly rules?: readonly NodeRuleName[];
  /** Erased type-space declaration: the whole node is below the type edge. */
  readonly erased?: true;
  /**
   * The kind whose nodes held this construct before its split into its own kind (`SwitchClause` no
   * longer exists): the generated `is`
   * refuses an argument whose static kind cannot be this kind, so a guard left under a check of
   * the former host kind is a compile error instead of dead code.
   */
  readonly splitFrom?: string;
}

// ---------------------------------------------------------------------------
// Field constructors
// ---------------------------------------------------------------------------

const atom = (name: string, grammar: AtomGrammar): AtomField => ({ name, card: "one", grammar });
const flag = (name: string, ...values: readonly string[]): AtomField => ({
  name,
  card: "optional",
  grammar: { oneOf: values },
});
const optAtom = (name: string, grammar: AtomGrammar): AtomField => ({
  name,
  card: "optional",
  grammar,
});
const atomList = (name: string, item: string, grammar: AtomGrammar, min?: number): AtomField => ({
  name,
  card: "list",
  item,
  grammar,
  ...(min === undefined ? {} : { min }),
});
const atomGroup = (name: string, tuple: readonly TupleMember[]): AtomField => ({
  name,
  card: "optional",
  tuple,
});
const atomTuples = (
  name: string,
  item: string,
  tuple: readonly TupleMember[],
  min?: number,
): AtomField => ({ name, card: "list", item, tuple, ...(min === undefined ? {} : { min }) });
const oneOf = (values: Iterable<string>): AtomGrammar => ({ oneOf: [...values] });

type FieldExtra = Partial<Omit<ChildField, "name" | "card" | "allow" | "role" | "item">>;
const child = (name: string, allow: Allow, role: Role, extra: FieldExtra = {}): ChildField => ({
  name,
  card: "one",
  allow,
  role,
  ...extra,
});
/** Optional field: stores `Missing` when absent. */
const optChild = (name: string, allow: Allow, role: Role, extra: FieldExtra = {}): ChildField => ({
  name,
  card: "optional",
  allow,
  role,
  ...extra,
});
const listChild = (
  name: string,
  item: string,
  allow: Allow,
  role: Role,
  extra: FieldExtra = {},
): ChildField => ({ name, card: "list", item, allow, role, ...extra });

const typeAnnField = (name: string, role: Role, required = false): ChildField =>
  (required ? child : optChild)(name, "TypeAnn", role, { typeEdge: true });
const typeParamsField = (extra: FieldExtra = {}): ChildField =>
  optChild("typeParams", "TypeParams", "type-parameters", { typeEdge: true, ...extra });
/** `TypeArgs|Missing`, read flat as `typeArgs`/`typeArg`. */
const typeArgListField: ChildField = optChild("typeArgList", "TypeArgs", "type-arguments", {
  typeEdge: true,
  flatten: { wrapper: "TypeArgs", list: "typeArgs", item: "typeArg" },
});

const instanceField = (): ChildField =>
  optChild("instance", ["Instance", "InstanceMember"], "instance", { metadata: true, slot: true });

const functionChildren = (body: Allow): readonly ChildField[] => [
  child("params", "ParamList", "params"),
  typeAnnField("returnType", "return-type"),
  child("body", body, "body"),
  typeParamsField(),
];

const routerDeclaration = (groupName: string, literal: string, rule: NodeRuleName): KindDecl => ({
  class: "stmt",
  atomFields: [
    atom("name", "bindingName"),
    atomGroup(groupName, [
      { name: "mode", grammar: { oneOf: [literal] } },
      { name: "handle", grammar: "bindingName" },
    ]),
  ],
  childFields: [
    child("call", "Call", "call"),
    optChild("options", "Expr", "options"),
    instanceField(),
  ],
  rules: [rule],
});

const NO_ATOMS: readonly AtomField[] = [];
const NO_CHILDREN: readonly ChildField[] = [];
const leaf = (kindClass: KindClass, atomFields: readonly AtomField[] = NO_ATOMS): KindDecl => ({
  class: kindClass,
  atomFields,
  childFields: NO_CHILDREN,
});

const ORDINARY_FUNCTION_ATOMS: readonly AtomField[] = [
  atom("name", "bindingName"),
  flag("serverTier", SERVER_TIER_ATOM),
  flag("flavor", GENERATOR_ATOM, ASYNC_ATOM, ASYNC_GENERATOR_ATOM),
  // A server function defined as `const f = GET(<arrow | function expression>)`.
  flag("get", GET_ARROW_ATOM, GET_FUNCTION_ATOM),
];

/** TypeScript's erased member accessibility modifiers. */
const CLASS_ACCESSIBILITY = ["public", "private", "protected"] as const;
/** `ClassMethod.role`: a method, getter or setter. */
const CLASS_METHOD_ROLES = ["method", "get", "set"] as const;

const IMPORT_MODE: AtomGrammar = { oneOf: ["value", "type"] };
/** An import target: its kind, then a project path, package name or unresolved join. */
const IMPORT_TARGET: readonly AtomField[] = [
  atom("targetKind", oneOf(IMPORT_TARGET_KINDS)),
  atom("target", "nonEmpty"),
];

// Type kinds. Inside types, type nodes nest directly; every field of a
// type kind is below the type edge, so the kinds have no runtime children.
const typeKind = (
  atomFields: readonly AtomField[],
  childFields: readonly ChildField[] = NO_CHILDREN,
  rules?: readonly NodeRuleName[],
): KindDecl => ({
  class: "type",
  atomFields,
  childFields,
  ...(rules === undefined ? {} : { rules }),
});
/** A signature's `[params, returns?, typeParams?]`, as `Arrow` orders them. */
const signatureChildren = (
  returns: "one" | "optional",
  returnAllow: Allow = "ReturnType",
): readonly ChildField[] => [
  child("params", "ParamList", "params"),
  (returns === "one" ? child : optChild)("returns", returnAllow, "return-type"),
  optChild("typeParams", "TypeParams", "type-parameters"),
];
const typeArgsList = (): ChildField => listChild("args", "arg", "Type", "type-argument");

// ---------------------------------------------------------------------------
// Kinds (key order is the kind order)
// ---------------------------------------------------------------------------

export const KIND_SCHEMA: Readonly<Record<NormKind, KindDecl>> = {
  // `serverDirective` is the authored module `"use server"` directive; `references` are
  // the module's `/// <reference path|lib>` directives, sorted and unique. A catalog assembly
  // record, when the module holds one, is its last statement (`validateNode`).
  Module: {
    class: "neither",
    atomFields: [
      flag("serverDirective", SERVER_MODULE_DIRECTIVE_ATOM),
      atomTuples("references", "reference", [
        { name: "kind", grammar: oneOf(["path", "lib"]) },
        { name: "target", grammar: "nonEmpty" },
      ]),
    ],
    childFields: [listChild("statements", "statement", ["Stmt", "Assembly"], "statement")],
    rules: ["moduleReferences"],
  },
  // A lexical statement, and the body of callables and control flow.
  Block: {
    class: "stmt",
    atomFields: NO_ATOMS,
    childFields: [listChild("statements", "statement", "Stmt", "statement")],
  },
  // The absent-field placeholder.
  Missing: leaf("neither"),
  VarDecl: {
    class: "stmt",
    atomFields: [
      atom("declKind", oneOf(DECL_KINDS)),
      flag("serverExport", SERVER_MODULE_EXPORT_ATOM),
    ],
    childFields: [
      child("target", "BindingTarget", "binding-target"),
      typeAnnField("type", "type-annotation"),
      optChild("init", "Expr", "initializer"),
      instanceField(),
    ],
  },
  ExprStmt: {
    class: "stmt",
    atomFields: NO_ATOMS,
    childFields: [child("expression", "Expr", "expression")],
  },
  Return: {
    class: "stmt",
    atomFields: NO_ATOMS,
    childFields: [optChild("value", "Expr", "value")],
  },
  If: {
    class: "stmt",
    atomFields: NO_ATOMS,
    childFields: [
      child("test", "Expr", "test"),
      child("consequent", "Block", "consequent"),
      optChild("alternate", "Block", "alternate"),
    ],
  },
  While: {
    class: "stmt",
    atomFields: NO_ATOMS,
    childFields: [child("test", "Expr", "test"), child("body", "Block", "body")],
  },
  ForOf: {
    class: "stmt",
    atomFields: [atom("declKind", oneOf(DECL_KINDS)), flag("await", FOR_AWAIT_ATOM)],
    childFields: [
      child("target", "BindingTarget", "binding-target"),
      child("iterable", "Expr", "iterable"),
      child("body", "Block", "body"),
    ],
  },
  SwitchStmt: {
    class: "stmt",
    atomFields: NO_ATOMS,
    childFields: [
      child("discriminant", "Expr", "discriminant"),
      listChild("clauses", "clause", ["Case", "Default"], "clause"),
    ],
    rules: ["singleDefaultClause"],
  },
  // Switch clauses: structural children of SwitchStmt, not themselves statements.
  Case: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [
      child("test", "Expr", "case-test"),
      listChild("statements", "statement", "Stmt", "statement", { slot: true }),
    ],
    splitFrom: "SwitchClause",
  },
  Default: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [listChild("statements", "statement", "Stmt", "statement", { slot: true })],
    splitFrom: "SwitchClause",
  },
  Break: leaf("stmt"),
  Continue: leaf("stmt"),
  FuncDecl: {
    class: "stmt",
    atomFields: ORDINARY_FUNCTION_ATOMS,
    childFields: [...functionChildren("Block"), instanceField()],
    atomRules: ["serverTierFlavor", "getServerTier"],
  },
  // A named top-level server declaration.
  InlineServerCallableDecl: {
    class: "stmt",
    atomFields: [atom("name", "bindingName")],
    childFields: [...functionChildren("Block"), instanceField()],
  },
  // The anonymous inline-source server function, an expression.
  InlineServerFunction: {
    class: "expr",
    atomFields: [flag("async", ASYNC_ATOM)],
    childFields: functionChildren("Block"),
    splitFrom: "InlineServerCallableDecl",
  },
  // Native Solid/Router declarations: [name] and the exact authored initializer Call.
  CoreActionDecl: {
    class: "stmt",
    atomFields: [atom("name", "bindingName")],
    childFields: [child("call", "Call", "call")],
  },
  RouterClientActionDecl: routerDeclaration("optimism", "optimism", "routerActionOptions"),
  RouterServerActionDecl: routerDeclaration("optimism", "optimism", "routerActionOptions"),
  RouterClientQueryDecl: routerDeclaration("liveRefresh", "live-refresh", "routerQueryOptions"),
  RouterServerQueryDecl: routerDeclaration("liveRefresh", "live-refresh", "routerQueryOptions"),
  TypeAliasDecl: {
    class: "stmt",
    atomFields: [atom("name", "ident")],
    childFields: [
      child("type", "TypeAnn", "type-annotation", { typeEdge: true }),
      typeParamsField(),
      instanceField(),
    ],
    rules: ["noConstTypeParams"],
    erased: true,
  },
  InterfaceDecl: {
    class: "stmt",
    atomFields: [atom("name", "bindingName")],
    childFields: [
      child("members", "InterfaceMembers", "interface-members", { typeEdge: true }),
      optChild("heritageList", "InterfaceHeritageList", "interface-heritage-list", {
        typeEdge: true,
        flatten: { wrapper: "InterfaceHeritageList", list: "heritage", item: "heritageClause" },
      }),
      typeParamsField({ slot: true }),
      instanceField(),
    ],
    rules: ["noConstTypeParams"],
    erased: true,
  },
  // The `extends` clauses of an InterfaceDecl, in order: type references.
  InterfaceHeritageList: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [
      listChild("clauses", "clause", "TypeRef", "interface-heritage", { min: 1, typeEdge: true }),
    ],
  },
  // An InterfaceDecl's members, in order: type member nodes.
  InterfaceMembers: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [
      listChild("members", "member", "TypeMember", "interface-member", { typeEdge: true }),
    ],
  },
  // Named bindings: the target, the `import type` flag, then (mode, imported, local) triples.
  ImportDecl: {
    class: "stmt",
    atomFields: [
      ...IMPORT_TARGET,
      flag("typeOnly", TYPE_ONLY_IMPORT_ATOM),
      atomTuples(
        "bindings",
        "binding",
        [
          { name: "mode", grammar: IMPORT_MODE },
          { name: "imported", grammar: "ident" },
          { name: "local", grammar: "ident" },
        ],
        1,
      ),
    ],
    childFields: NO_CHILDREN,
    rules: ["reexportBindings", "importTarget", "typeOnlyBindings"],
  },
  // `import * as local`; `members` are the sorted member names read through the namespace.
  NamespaceImportDecl: {
    class: "stmt",
    atomFields: [
      ...IMPORT_TARGET,
      atom("mode", IMPORT_MODE),
      atom("local", "ident"),
      atomList("members", "member", "ident"),
    ],
    childFields: NO_CHILDREN,
    rules: ["namespaceImportMembers", "importTarget"],
    splitFrom: "ImportDecl",
  },
  ComponentDecl: {
    class: "stmt",
    atomFields: [atom("name", "bindingName"), flag("arrow", ARROW_COMPONENT_ATOM)],
    childFields: [
      optChild("params", ["ComponentParams", "ComponentPropsParam"], "params", { slot: true }),
      typeAnnField("returnType", "return-type"),
      child("body", "Block", "body", { slot: true }),
      typeParamsField({ slot: true }),
      // `const Name: T = (props) => …`: the declarator's type, a contract for an unannotated props
      // parameter (`componentContract`).
      typeAnnField("declaratorType", "type-annotation"),
      instanceField(),
    ],
    rules: ["componentContract"],
  },
  // A structural child of ComponentDecl only: destructured `{ p: l, … }: T`. The type is `Missing`
  // only under a declarator type.
  ComponentParams: {
    class: "neither",
    atomFields: [
      atomTuples(
        "bindings",
        "binding",
        [
          { name: "prop", grammar: "ident" },
          { name: "local", grammar: "bindingName" },
        ],
        1,
      ),
    ],
    childFields: [typeAnnField("type", "type-annotation")],
    rules: ["uniqueComponentBindings"],
  },
  // A structural child of ComponentDecl only: `props: T`, or `props` under a declarator type.
  ComponentPropsParam: {
    class: "neither",
    atomFields: [atom("local", "bindingName")],
    childFields: [typeAnnField("type", "type-annotation")],
    splitFrom: "ComponentParams",
  },
  Ident: leaf("expr", [atom("name", "any")]),
  NumLit: leaf("expr", [atom("value", "any")]),
  StrLit: leaf("expr", [atom("value", "any")]),
  BoolLit: leaf("expr", [atom("value", { oneOf: ["true", "false"] })]),
  NullLit: leaf("expr"),
  TemplateLit: {
    class: "expr",
    atomFields: [atomList("quasis", "quasi", "any", 1)],
    childFields: [listChild("substitutions", "substitution", "Expr", "substitution")],
    rules: ["templateQuasis"],
  },
  TaggedTemplate: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [
      child("tag", "Expr", "tag"),
      typeArgListField,
      child("template", "TemplateLit", "template"),
    ],
  },
  Unary: {
    class: "expr",
    atomFields: [atom("op", oneOf(UNARY_OPS))],
    childFields: [child("operand", "Expr", "operand")],
  },
  Await: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [child("operand", "Expr", "operand")],
  },
  Yield: {
    class: "expr",
    atomFields: [flag("delegate", YIELD_DELEGATE_ATOM)],
    childFields: [optChild("operand", "Expr", "operand")],
    rules: ["yieldDelegateOperand"],
  },
  Binary: {
    class: "expr",
    atomFields: [atom("op", oneOf(BINARY_OPS))],
    childFields: [child("left", "Expr", "left"), child("right", "Expr", "right")],
  },
  Logical: {
    class: "expr",
    atomFields: [atom("op", oneOf(LOGICAL_OPS))],
    childFields: [child("left", "Expr", "left"), child("right", "Expr", "right")],
  },
  Cond: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [
      child("test", "Expr", "test"),
      child("consequent", "Expr", "consequent"),
      child("alternate", "Expr", "alternate"),
    ],
  },
  Assign: {
    class: "expr",
    atomFields: [atom("op", oneOf(ASSIGN_OPS))],
    childFields: [
      child(
        "target",
        ["AssignmentTarget", "AssignArrayPattern", "AssignObjectPattern"],
        "assignment-target",
      ),
      child("value", "Expr", "value"),
    ],
    rules: ["assignPatternOp"],
  },
  Call: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [
      child("callee", "Expr", "callee"),
      typeArgListField,
      listChild("args", "arg", ["Expr", "Spread"], "argument", { slot: true }),
    ],
  },
  // The authored `collection(name, fields, options?)` declaration, legal only
  // as a top-level `const` initializer or expression statement. `options` is `Missing` when the
  // declaration has no options argument (its canonical form when no option is set).
  CollectionDecl: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [
      child("name", "Expr", "collection-name"),
      child("fields", "Expr", "collection-fields"),
      optChild("options", "Expr", "options"),
    ],
    splitFrom: "Call",
  },
  DynamicImport: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [child("specifier", "Expr", "specifier")],
  },
  Member: {
    class: "expr",
    atomFields: [atom("name", "any")],
    childFields: [child("object", "Expr", "object")],
  },
  Index: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [child("object", "Expr", "object"), child("index", "Expr", "index")],
  },
  OptionalChain: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [
      child("base", "Expr", "base"),
      listChild("segments", "segment", "ChainSegment", "chain-segment", { min: 1, slot: true }),
    ],
    rules: ["optionalChainHasOptional"],
  },
  // Optional-chain segments: structural, legal only as direct OptionalChain children.
  ChainMember: leaf("neither", [
    atom("mode", oneOf(OPTIONAL_CHAIN_MODE_ATOMS)),
    atom("name", "ident"),
    atomList("nonNullMarkers", "nonNullMarker", { oneOf: [CHAIN_NON_NULL_ATOM] }),
  ]),
  ChainIndex: {
    class: "neither",
    atomFields: [
      atom("mode", oneOf(OPTIONAL_CHAIN_MODE_ATOMS)),
      atomList("nonNullMarkers", "nonNullMarker", { oneOf: [CHAIN_NON_NULL_ATOM] }),
    ],
    childFields: [child("index", "Expr", "index")],
  },
  ChainCall: {
    class: "neither",
    atomFields: [
      atom("mode", oneOf(OPTIONAL_CHAIN_MODE_ATOMS)),
      atomList("nonNullMarkers", "nonNullMarker", { oneOf: [CHAIN_NON_NULL_ATOM] }),
    ],
    childFields: [
      typeArgListField,
      listChild("args", "arg", ["Expr", "Spread"], "argument", { slot: true }),
    ],
  },
  Arrow: {
    class: "expr",
    atomFields: [flag("async", ASYNC_ATOM)],
    childFields: functionChildren(["Expr", "Block"]),
  },
  FunctionExpr: {
    class: "expr",
    atomFields: [atom("flavor", oneOf(FUNCTION_FLAVOR_ATOMS)), optAtom("name", "bindingName")],
    childFields: functionChildren("Block"),
  },
  ParamList: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [listChild("params", "param", ["Param", "PatternParam"], "parameter")],
    rules: ["paramListOrder"],
  },
  // A named parameter. Above the type edge its name is a binding name (`validateNode`); a
  // signature parameter below it may be any identifier, `this` included.
  Param: {
    class: "neither",
    atomFields: [atom("name", "paramName"), flag("optional", "optional")],
    childFields: [typeAnnField("type", "type-annotation"), optChild("default", "Expr", "default")],
    rules: ["optionalParamNoDefault"],
  },
  // A destructured (`{ a }`, `[a]`) or rest (`...a`) parameter.
  PatternParam: {
    class: "neither",
    atomFields: [flag("optional", "optional")],
    childFields: [
      typeAnnField("type", "type-annotation"),
      child("pattern", ["ObjectPattern", "ArrayPattern", "RestElement"], "binding"),
      optChild("default", "Expr", "default"),
    ],
    rules: ["optionalParamNoDefault", "restParamPlain"],
    splitFrom: "Param",
  },
  ObjectLit: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [
      listChild(
        "properties",
        "property",
        ["Prop", "MethodProp", "ComputedProp", "ComputedMethodProp", "Spread"],
        "property",
        {
          roleByKind: { Spread: "spread" },
        },
      ),
    ],
  },
  Prop: {
    class: "neither",
    atomFields: [atom("key", "any")],
    childFields: [child("value", "Expr", "value")],
  },
  // `{ m() {} }`: the anonymous FunctionExpr carries the method's parameters and body.
  MethodProp: {
    class: "neither",
    atomFields: [atom("key", "any")],
    childFields: [child("method", "FunctionExpr", "method")],
    rules: ["objectMethodValue"],
    splitFrom: "Prop",
  },
  ComputedProp: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [child("key", "Expr", "key"), child("value", "Expr", "value")],
  },
  // `{ [k]() {} }`.
  ComputedMethodProp: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [child("key", "Expr", "key"), child("method", "FunctionExpr", "method")],
    rules: ["objectMethodValue"],
    splitFrom: "ComputedProp",
  },
  ArrayLit: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [
      listChild("elements", "element", ["Expr", "Spread"], "element", {
        roleByKind: { Spread: "spread" },
      }),
    ],
  },
  // The value/type edge: one type node; a return slot also admits a type predicate.
  TypeAnn: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [child("type", "ReturnType", "type", { typeEdge: true })],
  },
  // Explicit type arguments of a call, construction, tagged template or element.
  TypeArgs: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [listChild("args", "arg", "TypeAnn", "type-argument", { min: 1, typeEdge: true })],
  },
  TypeParams: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [listChild("params", "param", "TypeParam", "type-parameter", { min: 1 })],
    rules: ["uniqueTypeParamNames"],
  },
  // Above the type edge its name is a binding name (`validateNode`); in a signature, any identifier.
  TypeParam: {
    class: "neither",
    atomFields: [atom("name", "typeBinder"), flag("const", TYPE_PARAM_CONST_ATOM)],
    childFields: [typeAnnField("constraint", "constraint"), typeAnnField("default", "default")],
  },
  // `expr as T`: the type is identity-bearing; the runtime value is the operand. `as const`
  // holds `TypeRef(["const"])`, TypeScript's own form.
  AsExpr: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [
      child("operand", "Expr", "operand"),
      typeAnnField("type", "type-annotation", true),
    ],
  },
  // `expr!`.
  NonNull: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [child("operand", "Expr", "operand")],
    splitFrom: "AsExpr",
  },
  Element: {
    class: "neither",
    atomFields: [atom("tag", "nonEmpty")],
    childFields: [
      child("attrList", "AttrList", "attributes", {
        flatten: { wrapper: "AttrList", list: "attrs", item: "attr" },
      }),
      typeArgListField,
      optChild("ref", "RefWire", "ref", { slot: true }),
      listChild("content", "contentChild", "ElementChild", "content", { slot: true }),
    ],
  },
  // An Element's attributes, in order; names are unique.
  AttrList: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [listChild("attributes", "attribute", ["Attr", "SpreadAttr"], "attribute")],
    rules: ["uniqueAttrNames"],
  },
  Fragment: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [listChild("content", "contentChild", "FragmentChild", "content", { slot: true })],
  },
  Attr: {
    class: "neither",
    atomFields: [atom("name", "any")],
    childFields: [child("value", "AttrValue", "value")],
  },
  JsxText: leaf("neither", [atom("text", "any")]),
  // Structural `ref={ident}` wire, not an Attr.
  RefWire: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [child("target", { kind: "Ident", variant: "identLeaf" }, "ref")],
  },
  // Component prop-path read: a contextual component value, not a global expression.
  PropRead: leaf("neither", [atom("root", "ident"), atomList("path", "pathSegment", "ident")]),
  New: {
    class: "expr",
    atomFields: NO_ATOMS,
    childFields: [
      child("callee", "Expr", "callee"),
      typeArgListField,
      listChild("args", "arg", "Expr", "argument", { slot: true }),
    ],
  },
  Throw: { class: "stmt", atomFields: NO_ATOMS, childFields: [child("value", "Expr", "value")] },
  Try: {
    class: "stmt",
    atomFields: NO_ATOMS,
    childFields: [
      child("block", "Block", "try-block"),
      optChild("catchBinding", "BindingTarget", "catch-binding"),
      typeAnnField("catchType", "type-annotation"),
      optChild("catchBlock", "Block", "catch-block"),
      optChild("finallyBlock", "Block", "finally-block"),
    ],
  },
  // An expression kind so EXPR_KINDS contains it, but admitted only where a field names it.
  Spread: { class: "expr", atomFields: NO_ATOMS, childFields: [child("value", "Expr", "value")] },
  ArrayPattern: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [
      listChild("elements", "element", "ArrayPatternElement", "element", {
        missingIsValue: true,
        roleByKind: { RestElement: "rest" },
      }),
    ],
    rules: ["restLast"],
  },
  ObjectPattern: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [
      listChild(
        "properties",
        "property",
        ["PatternProp", "ComputedPatternProp", "RestElement"],
        "property",
        {
          roleByKind: { RestElement: "rest" },
        },
      ),
    ],
    rules: ["restLast"],
  },
  // An object-pattern property: `{ key: target = default }`.
  PatternProp: {
    class: "neither",
    atomFields: [atom("key", "any")],
    childFields: [
      child("target", "BindingTarget", "binding-target"),
      optChild("default", "Expr", "default"),
    ],
  },
  // An array-pattern element with a default: `[target = default]`.
  PatternDefault: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [
      child("target", "BindingTarget", "binding-target"),
      child("default", "Expr", "default"),
    ],
    splitFrom: "PatternProp",
  },
  RestElement: {
    class: "neither",
    atomFields: NO_ATOMS,
    // A nested pattern target occurs only below the type edge (`(...[a, b]: T) => void`; `validateNode`).
    childFields: [child("target", "BindingTarget", "binding-target")],
  },
  Update: {
    class: "expr",
    atomFields: [atom("op", oneOf(UPDATE_OPS)), atom("fix", oneOf(UPDATE_FIXES))],
    childFields: [child("target", "AssignmentTarget", "assignment-target")],
  },
  For: {
    class: "stmt",
    atomFields: NO_ATOMS,
    childFields: [
      optChild("init", ["VarDeclList", "Expr"], "initializer", {
        slot: true,
        flatten: {
          wrapper: "VarDeclList",
          list: "initDeclarations",
          item: "initDeclaration",
          other: "initExpression",
        },
      }),
      optChild("test", "Expr", "test", { slot: true }),
      optChild("update", "Expr", "update", { slot: true }),
      child("body", "Block", "body", { slot: true }),
    ],
  },
  // A `for` initializer's declarators: one `let`/`const` kind, bound in order in the loop scope.
  VarDeclList: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [listChild("declarations", "declaration", "VarDecl", "declarator", { min: 1 })],
    rules: ["varDeclListKind"],
  },
  SpreadAttr: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [child("value", "Expr", "value")],
  },
  // Compiled receiver expression.
  This: leaf("expr"),
  // An entity-name computed binding key in a signature parameter pattern, `({ [KEY]: [y] }: X) => void`:
  // legal only below the type edge, where a pattern binds no runtime name and takes no default.
  ComputedPatternProp: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [
      child("key", "ComputedName", "key", { typeEdge: true }),
      child("target", "BindingTarget", "binding-target"),
    ],
  },
  // Type references: `A.B<T>`; also an interface heritage clause and `as const` (`["const"]`).
  TypeRef: typeKind([atomList("name", "segment", "ident", 1)], [typeArgsList()], ["typeRefName"]),
  TypeKeyword: typeKind([atom("keyword", oneOf(TYPE_KEYWORDS))]),
  // The sign folds into a number or bigint `value`; numbers are canonical, as `NumLit`'s, or
  // `Infinity` for a literal past the double range (`1e400`), as TypeScript folds it.
  LiteralType: typeKind(
    [atom("type", oneOf(["string", "number", "bigint", "boolean"])), atom("value", "any")],
    NO_CHILDREN,
    ["literalTypeValue"],
  ),
  // `` `a${N}b` ``: cooked texts, one more than spans, as `TemplateLit`.
  TemplateType: typeKind(
    [atomList("texts", "text", "any", 1)],
    [listChild("spans", "span", "Type", "substitution")],
    ["templateTypeTexts"],
  ),
  UnionType: typeKind(NO_ATOMS, [
    listChild("members", "member", "Type", "constituent", { min: 2 }),
  ]),
  IntersectionType: typeKind(NO_ATOMS, [
    listChild("members", "member", "Type", "constituent", { min: 2 }),
  ]),
  ArrayType: typeKind(NO_ATOMS, [child("element", "Type", "element")]),
  TupleType: typeKind(NO_ATOMS, [listChild("elements", "element", "TupleElement", "element")]),
  // `T?` and `...T`, legal only as tuple elements (the `TupleElement` class).
  OptionalType: typeKind(NO_ATOMS, [child("type", "Type", "type")]),
  RestType: typeKind(NO_ATOMS, [child("type", "Type", "type")]),
  // TypeScript reads a reserved word as a label only after `...` or where it starts a type.
  NamedTupleMember: typeKind(
    [atom("label", "ident"), flag("marker", "optional", "rest")],
    [child("type", "Type", "type")],
    ["tupleLabel"],
  ),
  FunctionType: typeKind(NO_ATOMS, signatureChildren("one")),
  ConstructorType: typeKind([flag("abstract", "abstract")], signatureChildren("one")),
  // TypeScript's type literal, `{ a: string; m(): void }`.
  ObjectType: typeKind(NO_ATOMS, [listChild("members", "member", "TypeMember", "member")]),
  // Static member names are canonical as `Prop`'s key: identifier, string or canonical number.
  PropertySig: typeKind(
    [atom("name", "any"), flag("readonly", "readonly"), flag("optional", "optional")],
    [optChild("type", "Type", "type")],
  ),
  MethodSig: typeKind(
    [atom("name", "any"), flag("optional", "optional")],
    signatureChildren("optional"),
  ),
  GetterSig: typeKind([atom("name", "any")], [optChild("returns", "Type", "return-type")]),
  SetterSig: typeKind(
    [atom("name", "any")],
    [child("params", "ParamList", "params")],
    ["setterParam"],
  ),
  CallSig: typeKind(NO_ATOMS, signatureChildren("optional")),
  ConstructSig: typeKind(NO_ATOMS, signatureChildren("optional")),
  IndexSig: typeKind(
    [flag("readonly", "readonly")],
    [child("params", "ParamList", "params"), child("type", "Type", "type")],
    ["indexSigParam"],
  ),
  // Computed member names: split from the static members as `ComputedProp` is from `Prop`.
  ComputedPropertySig: typeKind(
    [flag("readonly", "readonly"), flag("optional", "optional")],
    [child("name", "ComputedName", "key"), optChild("type", "Type", "type")],
  ),
  ComputedMethodSig: typeKind(
    [flag("optional", "optional")],
    [child("name", "ComputedName", "key"), ...signatureChildren("optional")],
  ),
  ComputedGetterSig: typeKind(NO_ATOMS, [
    child("name", "ComputedName", "key"),
    optChild("returns", "Type", "return-type"),
  ]),
  ComputedSetterSig: typeKind(
    NO_ATOMS,
    [child("name", "ComputedName", "key"), child("params", "ParamList", "params")],
    ["setterParam"],
  ),
  // `[KEY]`, `[Symbol.iterator]`: an entity name in the value namespace.
  ComputedName: typeKind([atomList("name", "segment", "ident", 1)]),
  TypeOperator: typeKind(
    [atom("op", oneOf(["keyof", "readonly", "unique"]))],
    [child("type", "Type", "type")],
  ),
  IndexedAccessType: typeKind(NO_ATOMS, [
    child("object", "Type", "object"),
    child("index", "Type", "index"),
  ]),
  ConditionalType: typeKind(NO_ATOMS, [
    child("check", "Type", "check"),
    child("extends", "Type", "extends"),
    child("whenTrue", "Type", "consequent"),
    child("whenFalse", "Type", "alternate"),
  ]),
  // `infer U extends C`: a type binder over the conditional's `extends` and true branch.
  InferType: typeKind([atom("name", "typeBinder")], [optChild("constraint", "Type", "constraint")]),
  // A type binder `key`; the template is required (a mapped type without one is TypeScript TS7039).
  MappedType: typeKind(
    [
      atom("key", "typeBinder"),
      flag("readonly", "readonly", "+readonly", "-readonly"),
      flag("optional", "?", "+?", "-?"),
    ],
    [
      child("constraint", "Type", "constraint"),
      optChild("as", "Type", "key"),
      child("template", "Type", "template"),
    ],
  ),
  // `typeof x.y<T>`, in the value namespace; `this` may be its first segment.
  TypeQuery: typeKind([atomList("name", "segment", "ident", 1)], [typeArgsList()]),
  // `import("./m").A<T>` or `typeof import("./m")`.
  ImportType: typeKind(
    [
      ...IMPORT_TARGET,
      atom("mode", oneOf(["type", "typeof"])),
      atomList("qualifier", "segment", "ident"),
    ],
    [optChild("attributes", "ImportAttrs", "attributes"), typeArgsList()],
    ["importTarget"],
  ),
  // `{ with: { key: "value" } }` of an import type: (key, value) pairs.
  ImportAttrs: typeKind([
    atomTuples(
      "pairs",
      "pair",
      [
        { name: "key", grammar: "any" },
        { name: "value", grammar: "any" },
      ],
      1,
    ),
  ]),
  ThisType: typeKind(NO_ATOMS),
  // `x is T`, `asserts x`, `asserts this is T`: legal only in a return position (`validateNode`).
  TypePredicate: typeKind(
    [atom("mode", oneOf(["is", "asserts"])), atom("subject", "paramName")],
    [optChild("type", "Type", "type")],
    ["typePredicateType"],
  ),
  // An import statement that binds nothing (`import "./m"`, `import "./app.css"`).
  SideEffectImport: {
    class: "stmt",
    atomFields: IMPORT_TARGET,
    childFields: NO_CHILDREN,
    rules: ["importTarget"],
  },
  Instance: {
    class: "neither",
    atomFields: [
      atom("id", "nonEmpty"),
      atom("item", "nonEmpty"),
      atom("version", "nonEmpty"),
      atom("seal", "nonEmpty"),
      optAtom("data", "any"),
    ],
    childFields: NO_CHILDREN,
    rules: ["instanceRecord"],
  },
  InstanceMember: {
    class: "neither",
    atomFields: [atom("id", "nonEmpty"), atom("key", "nonEmpty"), atom("use", "nonEmpty")],
    childFields: NO_CHILDREN,
    rules: ["instanceMemberRecord"],
  },
  // The module-owned catalog assembly record: never executable, admitted
  // only in `Module.statements`. `data` is the canonical JSON of `{ borrowed, params, parts }`.
  Assembly: {
    class: "neither",
    atomFields: [
      atom("id", "nonEmpty"),
      atom("blueprint", "nonEmpty"),
      atom("version", "nonEmpty"),
      atom("seal", "nonEmpty"),
      atom("data", "nonEmpty"),
    ],
    childFields: NO_CHILDREN,
    rules: ["assemblyRecord"],
  },
  // `import.meta.env`: the public environment object (an object value). Member and computed
  // reads on it are ordinary `Member`/`Index`/`OptionalChain` nodes.
  ImportMetaEnv: leaf("expr"),
  // `class name<typeParams> extends heritage<heritageTypeArgs> implements … { members }`, legal
  // only as a direct Module statement (`validateNode`). `heritage` is `Missing` without `extends`,
  // else an `Ident` or a `Member` chain over one. `heritageTypeArgList` holds the `extends`
  // operand's type arguments, `Missing` without heritage or arguments; they read flat as
  // `heritageTypeArgs`/`heritageTypeArg`. The `implements` references read flat as
  // `implements`/`implementsClause`. `members` are in source order, at most one a
  // `ClassConstructor`.
  ClassDecl: {
    class: "stmt",
    atomFields: [atom("name", "bindingName")],
    childFields: [
      optChild("heritage", ["Ident", "Member"], "heritage"),
      optChild("heritageTypeArgList", "TypeArgs", "type-arguments", {
        typeEdge: true,
        flatten: { wrapper: "TypeArgs", list: "heritageTypeArgs", item: "heritageTypeArg" },
      }),
      typeParamsField(),
      optChild("implementsList", "InterfaceHeritageList", "interface-heritage-list", {
        typeEdge: true,
        flatten: { wrapper: "InterfaceHeritageList", list: "implements", item: "implementsClause" },
      }),
      listChild(
        "members",
        "member",
        [
          "ClassField",
          "ClassMethod",
          "ClassConstructor",
          "ClassComputedField",
          "ClassComputedMethod",
          "ClassMethodOverload",
        ],
        "class-member",
      ),
    ],
    rules: ["classHeritage", "singleClassConstructor", "classPrivateNames"],
  },
  // A field, `[accessibility] [static] [override] [readonly] key[?|!]: type = value`. `key` is
  // canonical as `Prop`'s, or a private name spelled `#name` (a string key never starts with `#`). `marker` is `optional` for `x?: T` or `definite` for `x!: T`, which
  // has a type and no value. `value` is `Missing` without an initializer. A field is never named
  // `constructor`, a static one never `prototype`.
  ClassField: {
    class: "neither",
    atomFields: [
      atom("key", "any"),
      flag("accessibility", ...CLASS_ACCESSIBILITY),
      flag("static", "static"),
      flag("override", "override"),
      flag("readonly", "readonly"),
      flag("marker", "optional", "definite"),
    ],
    childFields: [
      typeAnnField("type", "type-annotation"),
      optChild("value", "Expr", "initializer"),
    ],
    rules: ["classFieldShape"],
  },
  // A method (`role` `method`) or accessor (`get`, `set`). `role` is a marker, not a layout
  // selector: all three share the layout. The anonymous FunctionExpr carries the parameters,
  // return type, body, type parameters and a method's async/generator flavor. An accessor's is
  // ordinary without type parameters; a getter takes no parameter, a setter one plain parameter
  // and no return type. An instance member is never named `constructor`, a static one never
  // `prototype`.
  ClassMethod: {
    class: "neither",
    atomFields: [
      atom("key", "any"),
      atom("role", oneOf(CLASS_METHOD_ROLES)),
      flag("accessibility", ...CLASS_ACCESSIBILITY),
      flag("static", "static"),
      flag("override", "override"),
    ],
    childFields: [child("method", "FunctionExpr", "method")],
    rules: ["classMethodShape"],
  },
  // `constructor(…) { … }`: an anonymous ordinary FunctionExpr without return type or type
  // parameters.
  ClassConstructor: {
    class: "neither",
    atomFields: [flag("accessibility", ...CLASS_ACCESSIBILITY)],
    childFields: [child("method", "FunctionExpr", "method")],
    rules: ["classConstructorShape"],
  },
  // `super`: only the callee of a `Call` in a derived class's constructor, or the object of a
  // `Member`/`Index` read in a class member body or field initializer; arrows inherit the place,
  // nested functions do not (`validateNode`). Never an assignment target's object.
  Super: leaf("expr"),
  // `/pattern/flags`, both spelled as authored: the pattern text is identity-bearing (`/a/` and
  // `/\x61/` differ, as their `source` does). Analysis reads it as `new RegExp(pattern, flags)`.
  RegexLit: leaf("expr", [atom("pattern", "nonEmpty"), atom("flags", "any")]),
  // Destructuring assignment `[a, o.b] = …`, `({ k: a, ...r } = …)`: the target of a plain `=`
  // only. Its leaves are writes (`Ident`, `Member`, `Index`), never binders, so no scope walker
  // reads them as declarations (`ArrayPattern` binds).
  AssignArrayPattern: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [
      listChild("elements", "element", "AssignPatternElement", "element", {
        missingIsValue: true,
        roleByKind: { AssignRest: "rest" },
      }),
    ],
    rules: ["assignRestLast"],
  },
  AssignObjectPattern: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [
      listChild("properties", "property", ["AssignPatternProp", "AssignRest"], "property", {
        roleByKind: { AssignRest: "rest" },
      }),
    ],
    rules: ["assignRestLast"],
  },
  // `{ key: target = default }` in an assignment pattern; `default` is `Missing` when absent.
  AssignPatternProp: {
    class: "neither",
    atomFields: [atom("key", "any")],
    childFields: [
      child("target", "AssignPatternTarget", "assignment-target"),
      optChild("default", "Expr", "default"),
    ],
  },
  // An array assignment-pattern element with a default: `[target = default] = …`.
  AssignDefault: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [
      child("target", "AssignPatternTarget", "assignment-target"),
      child("default", "Expr", "default"),
    ],
  },
  // `...target` last in an assignment pattern; an object rest's target is no pattern.
  AssignRest: {
    class: "neither",
    atomFields: NO_ATOMS,
    childFields: [child("target", "AssignPatternTarget", "assignment-target")],
  },
  // `[export] [const] enum name { members }`, legal only as a direct Module statement
  // (`validateNode`). It binds `name` in the value and type namespaces, as a class does. Member
  // keys are unique; an initializer is a constant enum expression over literals and this enum's
  // earlier members (`enumMembers`).
  EnumDecl: {
    class: "stmt",
    atomFields: [atom("name", "bindingName"), flag("const", "const")],
    childFields: [listChild("members", "member", "EnumMember", "enum-member")],
    rules: ["enumMembers"],
  },
  // `key = init`: `key` is canonical as `Prop`'s; `init` is `Missing` for an implicit value.
  EnumMember: {
    class: "neither",
    atomFields: [atom("key", "nonEmpty")],
    childFields: [optChild("init", "Expr", "initializer")],
  },
  // `declare global { … }`, legal only as a direct Module statement (`validateNode`). Its
  // declarations are global types and ambient variables: they bind no module name, and every
  // executor erases the block.
  GlobalAugmentation: {
    class: "stmt",
    atomFields: NO_ATOMS,
    childFields: [
      listChild(
        "declarations",
        "declaration",
        ["InterfaceDecl", "TypeAliasDecl", "AmbientVar"],
        "global-declaration",
      ),
    ],
    erased: true,
  },
  // `var|let|const name: T;` in a `GlobalAugmentation`: a typed global with no initializer.
  AmbientVar: {
    class: "neither",
    atomFields: [atom("declKind", oneOf(["const", "let", "var"])), atom("name", "bindingName")],
    childFields: [typeAnnField("type", "type-annotation", true)],
    erased: true,
  },
  // An instance field whose key is computed: `[Symbol.iterator] = …`. The key is a well-known
  // symbol (`classComputedKey`), which no string key equals.
  ClassComputedField: {
    class: "neither",
    atomFields: [
      flag("accessibility", ...CLASS_ACCESSIBILITY),
      flag("override", "override"),
      flag("readonly", "readonly"),
      flag("marker", "optional", "definite"),
    ],
    childFields: [
      child("key", "Expr", "key"),
      typeAnnField("type", "type-annotation"),
      optChild("value", "Expr", "initializer"),
    ],
    rules: ["classComputedKey"],
  },
  // An instance method or accessor whose key is computed: `*[Symbol.iterator]() {…}`, as
  // `ClassMethod`.
  ClassComputedMethod: {
    class: "neither",
    atomFields: [
      atom("role", oneOf(CLASS_METHOD_ROLES)),
      flag("accessibility", ...CLASS_ACCESSIBILITY),
      flag("override", "override"),
    ],
    childFields: [child("key", "Expr", "key"), child("method", "FunctionExpr", "method")],
    rules: ["classComputedKey", "classComputedMethodShape"],
  },
  // A bodiless method overload signature, `[modifiers] key[?]<T>(params): R;`: type-only, before
  // its implementation. The signature's name is the key.
  ClassMethodOverload: {
    class: "neither",
    atomFields: [
      flag("accessibility", ...CLASS_ACCESSIBILITY),
      flag("static", "static"),
      flag("override", "override"),
    ],
    childFields: [child("signature", "MethodSig", "overload-signature", { typeEdge: true })],
    erased: true,
  },
  // `name.#key`: a private member of an instance or class. Never a `Member`, so no string-keyed
  // reader takes it for a property named `#key`. Legal only inside a class that declares `#key`.
  PrivateMember: {
    class: "expr",
    atomFields: [atom("name", "ident")],
    childFields: [child("object", "Expr", "object")],
  },
  // `[export] function name<T>(params): R;`: a bodiless function overload signature, type-only,
  // before its implementation, as a direct `Module` statement. It binds and exports nothing; the
  // implementation's `FuncDecl` does. Its `export` flag is its own, not the module's export marker.
  FuncOverload: {
    class: "stmt",
    atomFields: [atom("name", "bindingName"), flag("export", "export")],
    childFields: [child("signature", "CallSig", "overload-signature", { typeEdge: true })],
    erased: true,
  },
};

/**
 * Kinds that share fields at the same position and cardinality, read through one generated
 * accessor object (`FunctionLike.body(node)` for any of the function kinds). The generator
 * emits only the fields every member declares identically.
 */
export const KIND_GROUPS: Readonly<Record<string, readonly NormKind[]>> = {
  FunctionLike: [
    "FuncDecl",
    "FunctionExpr",
    "Arrow",
    "InlineServerCallableDecl",
    "InlineServerFunction",
  ],
  RouterActionDeclaration: ["RouterClientActionDecl", "RouterServerActionDecl"],
  RouterQueryDeclaration: ["RouterClientQueryDecl", "RouterServerQueryDecl"],
  RouterDeclaration: [
    "RouterClientActionDecl",
    "RouterServerActionDecl",
    "RouterClientQueryDecl",
    "RouterServerQueryDecl",
  ],
  ChainSegment: ["ChainMember", "ChainIndex", "ChainCall"],
};

// ---------------------------------------------------------------------------
// Kind classes (allow sets referenced by name above)
// ---------------------------------------------------------------------------

const kindsOfClass = (kindClass: KindClass): readonly NormKind[] =>
  (Object.keys(KIND_SCHEMA) as NormKind[]).filter((kind) => KIND_SCHEMA[kind].class === kindClass);

/**
 * Expression kinds legal in any expression field: the expression class without Spread and the
 * three placement-restricted expressions (`InlineServerFunction`, `CollectionDecl`, `Super`), which
 * only the `Expr` set admits and whose placement `validateNode` checks over the whole tree.
 */
const PLACED_EXPR_KINDS: ReadonlySet<NormKind> = new Set([
  "Spread",
  "InlineServerFunction",
  "CollectionDecl",
  "Super",
]);
const ORDINARY_EXPR_KINDS = kindsOfClass("expr").filter((kind) => !PLACED_EXPR_KINDS.has(kind));

const COMPONENT_ONLY_VALUES: readonly AllowEntry[] = [
  { kind: "Element", context: "component" },
  { kind: "Fragment", context: "component" },
  { kind: "PropRead", context: "component" },
];

const componentWidened = (kinds: readonly NormKind[]): readonly AllowEntry[] => {
  const present = new Set(kinds);
  return [
    ...ORDINARY_EXPR_KINDS.filter((kind) => !present.has(kind)).map((kind): AllowEntry => ({
      kind,
      context: "component",
    })),
    ...COMPONENT_ONLY_VALUES.filter((entry) => !present.has(entry.kind)),
  ];
};

const ORDINARY_ATTR_VALUE_KINDS = [
  "StrLit",
  "NumLit",
  "BoolLit",
  "NullLit",
  "Ident",
  "ObjectLit",
  "ArrayLit",
  "PropRead",
  "Element",
  "Call",
  "Arrow",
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
] as const satisfies readonly NormKind[];

/** The `Type` class: type nodes that stand for a type. */
const TYPE_NODE_KINDS = [
  "TypeRef",
  "TypeKeyword",
  "LiteralType",
  "TemplateType",
  "UnionType",
  "IntersectionType",
  "ArrayType",
  "TupleType",
  "FunctionType",
  "ConstructorType",
  "ObjectType",
  "TypeOperator",
  "IndexedAccessType",
  "ConditionalType",
  "InferType",
  "MappedType",
  "TypeQuery",
  "ImportType",
  "ThisType",
] as const satisfies readonly NormKind[];

const ORDINARY_ELEMENT_CHILD_KINDS = [
  "Element",
  "JsxText",
  "PropRead",
  "Arrow",
  "Unary",
  "Binary",
  "Logical",
  "Cond",
  "Call",
  "Member",
  "Index",
  "OptionalChain",
  "TemplateLit",
  "Assign",
  "Update",
  "AsExpr",
  "NonNull",
  "Ident",
  "NumLit",
  "StrLit",
  "BoolLit",
  "NullLit",
  "ObjectLit",
  "ArrayLit",
] as const satisfies readonly NormKind[];

export const KIND_CLASSES: Readonly<Record<KindClassName, readonly AllowEntry[]>> = {
  Stmt: kindsOfClass("stmt").map((kind): AllowEntry => ({ kind })),
  Expr: [
    ...ORDINARY_EXPR_KINDS.map((kind): AllowEntry => ({ kind })),
    { kind: "InlineServerFunction" },
    { kind: "CollectionDecl" },
    { kind: "Super" },
    ...COMPONENT_ONLY_VALUES,
  ],
  /** `isComponentValue`: ordinary expressions plus Element, Fragment and PropRead. */
  ComponentValue: [
    ...ORDINARY_EXPR_KINDS.map((kind): AllowEntry => ({ kind })),
    { kind: "Element" },
    { kind: "Fragment" },
    { kind: "PropRead" },
  ],
  BindingTarget: [
    { kind: "Ident", variant: "bindingIdent" },
    { kind: "ArrayPattern" },
    { kind: "ObjectPattern" },
  ],
  AssignmentTarget: [
    { kind: "Ident" },
    { kind: "Member" },
    { kind: "Index" },
    { kind: "PrivateMember" },
    { kind: "PropRead", variant: "propPath", context: "component" },
  ],
  AttrValue: [
    ...ORDINARY_ATTR_VALUE_KINDS.map((kind): AllowEntry => ({ kind })),
    ...componentWidened(ORDINARY_ATTR_VALUE_KINDS),
  ],
  /** Element content (attributes and the ref have their own fields). */
  ElementChild: [
    ...ORDINARY_ELEMENT_CHILD_KINDS.map((kind): AllowEntry => ({ kind })),
    ...componentWidened(ORDINARY_ELEMENT_CHILD_KINDS),
  ],
  FragmentChild: [{ kind: "JsxText", context: "component" }, ...componentWidened([])],
  ChainSegment: [{ kind: "ChainMember" }, { kind: "ChainIndex" }, { kind: "ChainCall" }],
  ArrayPatternElement: [
    { kind: "Ident", variant: "bindingIdent" },
    { kind: "ArrayPattern" },
    { kind: "ObjectPattern" },
    { kind: "Missing" },
    { kind: "RestElement" },
    { kind: "PatternDefault" },
  ],
  AssignPatternTarget: [
    { kind: "Ident" },
    { kind: "Member" },
    { kind: "Index" },
    { kind: "AssignArrayPattern" },
    { kind: "AssignObjectPattern" },
  ],
  AssignPatternElement: [
    { kind: "Ident" },
    { kind: "Member" },
    { kind: "Index" },
    { kind: "AssignArrayPattern" },
    { kind: "AssignObjectPattern" },
    { kind: "Missing" },
    { kind: "AssignDefault" },
    { kind: "AssignRest" },
  ],
  Type: TYPE_NODE_KINDS.map((kind): AllowEntry => ({ kind })),
  ReturnType: [...TYPE_NODE_KINDS, "TypePredicate"].map((kind): AllowEntry => ({
    kind: kind as NormKind,
  })),
  TupleElement: [...TYPE_NODE_KINDS, "OptionalType", "RestType", "NamedTupleMember"].map(
    (kind): AllowEntry => ({ kind: kind as NormKind }),
  ),
  TypeMember: [
    "PropertySig",
    "MethodSig",
    "GetterSig",
    "SetterSig",
    "CallSig",
    "ConstructSig",
    "IndexSig",
    "ComputedPropertySig",
    "ComputedMethodSig",
    "ComputedGetterSig",
    "ComputedSetterSig",
  ].map((kind): AllowEntry => ({ kind: kind as NormKind })),
};

const isClassName = (item: AllowItem): item is KindClassName =>
  typeof item === "string" && Object.hasOwn(KIND_CLASSES, item);

/** Flatten an allow spec into entries (classes expanded, bare kinds wrapped). */
export function allowEntries(allow: Allow): readonly AllowEntry[] {
  const items: readonly AllowItem[] = Array.isArray(allow) ? allow : [allow as AllowItem];
  const entries: AllowEntry[] = [];
  for (const item of items) {
    if (isClassName(item)) entries.push(...KIND_CLASSES[item]);
    else if (typeof item === "string") entries.push({ kind: item as NormKind });
    else entries.push(item as AllowEntry);
  }
  return entries;
}

/** Kinds an allow spec names, ignoring variants and context (the accessor return type). */
export function allowedKinds(allow: Allow): ReadonlySet<NormKind> {
  return new Set(allowEntries(allow).map((entry) => entry.kind));
}

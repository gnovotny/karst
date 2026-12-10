import type { NormKind } from "./kinds";

/**
 * Fuel step table: charged on evaluation entry; deterministic by construction.
 */
export const FUEL_COST: Readonly<Record<NormKind, number>> = Object.freeze({
  Module: 1,
  Block: 1,
  Missing: 1,
  // Source-carried catalog metadata is never evaluated.
  Instance: 0,
  InstanceMember: 0,
  Assembly: 0,
  VarDecl: 1,
  ExprStmt: 1,
  Return: 1,
  Throw: 1,
  // Entry only — the try / catch / finally Blocks charge as themselves.
  Try: 1,
  If: 1,
  While: 1,
  ForOf: 1,
  // Conventional `for`: charged per test, like While (an absent test still charges).
  For: 1,
  // SwitchStmt is a fixed entry charge; discriminant and clauses charge themselves.
  SwitchStmt: 1,
  // Case and Default are fixed per-clause entries; tests and bodies charge themselves.
  Case: 1,
  Default: 1,
  Break: 1,
  Continue: 1,
  FuncDecl: 2,
  // Canonical operation declaration and owner occurrence.
  InlineServerCallableDecl: 1,
  // Inline server function: the charge of the declaration kind it was split from.
  InlineServerFunction: 1,
  CoreActionDecl: 1,
  RouterClientActionDecl: 1,
  RouterServerActionDecl: 1,
  RouterClientQueryDecl: 1,
  RouterServerQueryDecl: 1,
  // Erased declarations are represented for compiled contract/type identity;
  // no interpreter enters them.
  TypeAliasDecl: 0,
  InterfaceDecl: 0,
  InterfaceHeritageList: 0,
  InterfaceMembers: 0,
  ImportDecl: 0,
  NamespaceImportDecl: 0,
  SideEffectImport: 0,
  // Component definition: fixed entry cost 1.
  // ComponentParams is a static structural child — no evaluation, cost 0.
  ComponentDecl: 1,
  ComponentParams: 0,
  ComponentPropsParam: 0,
  Ident: 1,
  // One read of the nearest receiver binding (relaxed); strict qualification refuses the kind.
  This: 1,
  // `import.meta.env`: one read, as `Ident`.
  ImportMetaEnv: 1,
  NumLit: 1,
  StrLit: 1,
  BoolLit: 1,
  NullLit: 1,
  TemplateLit: 1,
  // Tagged templates execute only on a compiled module vehicle. The
  // interpreted tier has no tagged-template evaluator and fails closed.
  TaggedTemplate: 0,
  Unary: 1,
  // Charged **0**: suspension spends nothing. The relaxed profile evaluates
  // `await` in every position qualification admits, and `for await` (charged
  // as ForOf, one iterStep per awaited `next`); the awaited expression and the
  // enclosing statement charge as themselves, and each continuation is a fresh
  // entry on its own meter. Strict qualification refuses the kind.
  Await: 0,
  // The hand-off to the generator's adapter; the operand charges itself. A
  // `yield*` also charges one iterStep per delegated inner step.
  Yield: 1,
  Binary: 1,
  Logical: 1,
  Cond: 1,
  Assign: 1,
  Update: 1,
  Call: 5,
  // Never evaluated (a module-level declaration); the charge of the Call it was split from.
  CollectionDecl: 5,
  // A relaxed `import()` of a partition module: a call's charge.
  DynamicImport: 5,
  New: 5,
  Member: 1,
  Index: 1,
  OptionalChain: 1,
  // Chain segments are fixed entry charges; object/callee and
  // property/index/argument children charge themselves.
  ChainMember: 1,
  ChainIndex: 1,
  ChainCall: 5,
  Arrow: 2,
  FunctionExpr: 2,
  ParamList: 0,
  Param: 0,
  PatternParam: 0,
  ObjectLit: 2,
  Prop: 1,
  MethodProp: 1,
  ComputedProp: 1,
  ComputedMethodProp: 1,
  ArrayLit: 2,
  TypeAnn: 0,
  TypeArgs: 0,
  // Type-parameter lists are erased before evaluation.
  TypeParams: 0,
  TypeParam: 0,
  // Type-only wrappers. The operand charges itself; evaluation erases `as` and `!`.
  AsExpr: 0,
  NonNull: 0,
  Element: 3,
  // Structural attribute list; each Attr charges itself.
  AttrList: 0,
  // Representation-only compiled JSX container. It has no interpreted entry.
  Fragment: 0,
  Attr: 1,
  SpreadAttr: 0, // Compiled JSX structure; never interpreted.
  JsxText: 1,
  // Ref attachment wire: structural element child, fixed cost 1.
  RefWire: 1,
  // Prop-path read: a fine-grained reactive read, charged like the
  // other read nodes (Member/Ident: 1).
  PropRead: 1,
  // Spread entry: 1. Each spliced element/property is charged as
  // FUEL_SURCHARGE.iterStep inside spliceSpread / copyOwnEnumerable
  // (same axis as ForOf). Alloc is observation-only and is not
  // the fuel axis.
  Spread: 1,
  // Array destructuring bind: charged once per pattern node when the
  // interpreter walks it. Nested patterns charge again.
  ArrayPattern: 1,
  // Object destructuring bind: one per ObjectPattern node. Each PatternProp
  // and RestElement charges itself; object rest also charges one per copied
  // own-enumerable key (`rest-own-key`) so N names are not a flat cost of 1.
  ObjectPattern: 1,
  PatternProp: 1,
  // Array-element default (`[a = 1]`): the charge of the PatternProp it was split from.
  PatternDefault: 1,
  RestElement: 1,
  // Structural `for` declarator list; each VarDecl charges itself.
  VarDeclList: 0,
  // Never charged: a computed binding key exists only in a signature parameter pattern, below the
  // type edge, and type nodes are erased before evaluation.
  ComputedPatternProp: 0,
  TypeRef: 0,
  TypeKeyword: 0,
  LiteralType: 0,
  TemplateType: 0,
  UnionType: 0,
  IntersectionType: 0,
  ArrayType: 0,
  TupleType: 0,
  OptionalType: 0,
  RestType: 0,
  NamedTupleMember: 0,
  FunctionType: 0,
  ConstructorType: 0,
  ObjectType: 0,
  PropertySig: 0,
  MethodSig: 0,
  GetterSig: 0,
  SetterSig: 0,
  CallSig: 0,
  ConstructSig: 0,
  IndexSig: 0,
  ComputedPropertySig: 0,
  ComputedMethodSig: 0,
  ComputedGetterSig: 0,
  ComputedSetterSig: 0,
  ComputedName: 0,
  TypeOperator: 0,
  IndexedAccessType: 0,
  ConditionalType: 0,
  InferType: 0,
  MappedType: 0,
  TypeQuery: 0,
  ImportType: 0,
  ImportAttrs: 0,
  ThisType: 0,
  TypePredicate: 0,
  // Class declaration: entry 2, as FuncDecl; each member charges itself when it is defined.
  ClassDecl: 2,
  ClassField: 1,
  ClassMethod: 1,
  ClassConstructor: 1,
  // A `super` read or call target: one read, as `This`'s receiver read.
  Super: 1,
  // A regex literal constructs a fresh `RegExp`, as `New`.
  RegexLit: 5,
  // Destructuring assignment: the charges of the binding pattern kinds (`ArrayPattern` with its
  // per-slot surcharge, `ObjectPattern`, `PatternProp`, `PatternDefault`, `RestElement`).
  AssignArrayPattern: 1,
  AssignObjectPattern: 1,
  AssignPatternProp: 1,
  AssignDefault: 1,
  AssignRest: 1,
  // Enum declaration: entry 2, as ClassDecl; each member charges itself when it is defined.
  EnumDecl: 2,
  EnumMember: 1,
  // `declare global` is erased.
  GlobalAugmentation: 0,
  AmbientVar: 0,
  // A private read or write as `Member`; computed class members as `ClassField` and `ClassMethod`.
  PrivateMember: 1,
  ClassComputedField: 1,
  ClassComputedMethod: 1,
  // Overload signatures are erased.
  ClassMethodOverload: 0,
  FuncOverload: 0,
});

/** Structural surcharges. */
export const FUEL_SURCHARGE = Object.freeze({
  /** Per object property / array element on allocation. */
  perElement: 1,
  /** Per expression span of a template literal. */
  perTemplateSpan: 1,
  /** Per loop back-edge (While, ForOf). */
  loopEdge: 1,
  /** Per ForOf iterator element fetch. */
  iterStep: 1,
  /** Replaces the Call charge when the callee is an injected capability. */
  capabilityCall: 25,
});

/** Budgets. `pure` inherits the calling meter. The event-scoped row is `handler`:
 * the client handler is an ordinary function. */
export const FUEL_BUDGET = Object.freeze({
  memo: 50_000,
  effect: 50_000,
  handler: 250_000,
  sharedPureServer: 250_000,
});

/**
 * Allocation-metering axis. Axis-raw units charged
 * per allocation — a second meter alongside fuel, not a surcharge on it.
 * Host-local placeholders, calibration-owed; allocation budgets are host-local
 * and not part of the fuel step table.
 */
export const ALLOC_COST = Object.freeze({
  array: 1,
  object: 1,
  string: 1,
  closure: 1,
  /** Sensor/scoped-DOM subscription site (AllocLabel growth). */
  observer: 1,
});

/**
 * Allocation budgets (placeholders). Host policy, calibration-owed —
 * `memo`/`handler` are
 * per-evaluation by node-kind class (mirrors the fuel budget's shape).
 */
export const ALLOC_BUDGET = Object.freeze({
  memo: 100_000,
  handler: 500_000,
});

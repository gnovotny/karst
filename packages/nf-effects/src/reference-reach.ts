import {
  ambientAuthorityPolicyForTop,
  assignmentWrites,
  assignPatternDefaults,
  declarationLocalNames,
  forEachChild,
  isProjectSpecifier,
  isServerTierFunction,
  moduleCodeStatementsV1,
  resolveSpecifier,
  unwrapAsExpr,
  type DeclImport,
  type DeclNode,
  constantImportSpecifierV1,
} from "@karst/nf-core";
import {
  AsExpr,
  Assign,
  Await,
  Call,
  ClassDecl,
  EnumDecl,
  Cond,
  DynamicImport,
  Element,
  ForOf,
  FuncDecl,
  FunctionLike,
  Ident,
  If,
  Index,
  Member,
  PrivateMember,
  New,
  NonNull,
  Param,
  ParamList,
  TemplateLit,
  Try,
  Unary,
  Update,
  VarDecl,
  While,
} from "@karst/nf-core/nodes";

import type { ProjectCallableRoot, ReachedProjectCallable } from "./project-callable";

/**
 * Reference reach: the top-level statements a root mentions by name, transitively, with no value
 * tracking. Using a function means naming it somewhere, so aliases, callbacks, closures and
 * factories cannot hide from it.
 *
 * - A mention is any identifier in the statement, so a shadowed name only adds reach.
 * - A namespace import or a literal dynamic `import()` of a project module reaches every
 *   statement of that module.
 * - Package code is not entered: a mention of a package import is reported, not followed.
 *
 * Mention positions. A READ of a binding `X` is a member read `X.a.b` or `X[k]` that is neither
 * called nor assigned, a call of `X` itself, or a use that cannot keep `X` (an operand, a test, an
 * expression statement). Every other mention WRITES or ESCAPES `X`: an assignment target
 * (compound included, directly or at the end of a member chain), a called member
 * chain `X.m(...)`, a call whose result is written (`X().set(...)`), a call argument, a returned
 * value, an initializer, an object or array element, a spread, an alias.
 *
 * Holders may hold a function they do not declare. Each connects in both directions with every
 * statement that mentions it, so `h.set("a", act)` in `fill` reaches a root that only reads `h`,
 * from any module. Holders are:
 * - every `let` and every class;
 * - a `const` that is not a function, a primitive literal or a frozen collection declaration,
 *   when some mention of it anywhere writes or escapes it (a `const` only ever read is not, so a
 *   shared read-only configuration object does not merge the operations that read it);
 * - a declaration assigned (`f = act`), the base of a member assignment or delete
 *   (`f.handler = act`, also through a local alias `const g = f`), or the target of
 *   `Object.assign`, `Object.defineProperty`, `Object.defineProperties`, `Object.setPrototypeOf`,
 *   `Reflect.set`, `Reflect.defineProperty` or `Reflect.setPrototypeOf`; and the declaration a
 *   top-level alias holder aliases (`const alias = f`);
 * - a declaration passed to a function that member-writes through one of its parameters;
 * - the global object, one node that every unbound mention of `globalThis`, `global`, `self`,
 *   `window`, or of any unbound name that is the base of a member write somewhere
 *   (`Symbol.x = act`), connects to.
 *
 * Conduits pass functions into holders. A function (declaration or `const` arrow or function
 * expression) is a conduit when it has a parameter (or reads `arguments`) and writes or escapes a
 * holder or conduit, or calls a conduit with a non-literal argument; when it escapes a holder or
 * conduit at all (`return registry`); or when it member-writes through a parameter. The set is the
 * least fixed point of that rule. A conduit is reached from every statement that calls it with a
 * non-literal argument or writes or escapes it: `register("a", act)` is reached from `register`,
 * and through the registry from whatever reads it. A call with only literal arguments
 * (`lookup("a")`) is not, so readers of one registry stay apart.
 *
 * Not reached: a function kept in state that lives inside package code; a global property read by
 * its bare name (`globalThis.x = act`, then `x()`); a write to a builtin's prototype read through
 * an instance (`Array.prototype.x = act`, then `[].x()`); `Reflect`, `Object.assign` and the other
 * property writers called through an alias (`const { assign } = Object`); and a write through a
 * value no rule above names.
 *
 * Dynamic imports. A closure names the first reached statement whose server code (a server-tier
 * statement, or an inline server function inside any statement) contains an `import()` other than
 * the literal `import("karst/db")`, so the off-mode twin refuses it as analysis would.
 *
 * Mentions depend only on a module's path and content: they are cached per module node, and a
 * retained copy carries the module's NF id, checked on use. Holders, conduits and reach are
 * recomputed for every root, because their edges run backwards from modules the root never reads.
 *
 * A closure lists reached declarations in `reachedDeclarations` and reached top-level statements
 * that declare no name (such as `registry.set("a", act);`) only in `reachedStatements`. Such a
 * statement can be the only change between two derivations (a new module that writes into a
 * holder), so an identity built from the closure, like an operation version, must include the
 * `statementId`s of `reachedStatements` as well as the `declarationId`s.
 */

/** How a statement's declaration takes part in holders and conduits. */
export type ReferenceStatementRole =
  /** Declares nothing a rule names: an expression statement, a type, a query declaration. */
  | "plain"
  /** Always a holder: a `let` or a class. */
  | "holder"
  /** A `const` that becomes a holder once anything writes or escapes it. */
  | "value"
  /** A function declaration or `const` function: a holder only when written, maybe a conduit. */
  | "function"
  /** A `const` primitive literal or frozen collection: never a holder. */
  | "inert";

/** One top-level statement's mentions; a pure function of the module's path and content. */
export interface ReferenceMentionStatement {
  /** The statement's NF id. */
  readonly id: string;
  /** The top-level names it declares; empty for a statement that declares none. */
  readonly names: readonly string[];
  /** Its row per declared name, as a closure that reaches it reports them. */
  readonly rows: readonly ReachedProjectCallable[];
  /** Its row when it declares no name. */
  readonly statementRow: ReachedTopLevelStatement | undefined;
  readonly role: ReferenceStatementRole;
  /** Whether its function takes a parameter or reads `arguments`. */
  readonly hasParameters: boolean;
  /** Whether it member-writes through a parameter of a function it contains. */
  readonly writesParameter: boolean;
  /** For a top-level `const x = y`, the aliased name `y`. */
  readonly aliasOf: string | undefined;
  /** The other statements of its module it mentions, by position, in first-mention order. */
  readonly localMentions: readonly number[];
  /** Mentioned names its module declares in no statement (imports, globals). */
  readonly otherMentions: readonly string[];
  /** Names it writes or escapes. */
  readonly writes: readonly string[];
  /** Names it escapes as a bare value (a subset of `writes`). */
  readonly escapes: readonly string[];
  /** Names it assigns, member-writes or passes to a property writer. */
  readonly memberWrites: readonly string[];
  /** Member-write bases no declaration inside it binds: globals unless the module binds them. */
  readonly globalWrites: readonly string[];
  /** Names it calls with at least one non-literal argument. */
  readonly calledWithArguments: readonly string[];
  /** Callee and argument name pairs, flattened, for each bare-name argument of a named call. */
  readonly callArguments: readonly string[];
  /** Literal `import()` specifiers it contains. */
  readonly dynamicImports: readonly string[];
  /** Whether its server code contains an `import()` other than the literal `"karst/db"`. */
  readonly serverDynamicImport: boolean;
}

/**
 * A module's statements with their mentions. Holds no node, so a caller may retain it for the
 * module's path and NF id.
 */
export interface ModuleReferenceMentions {
  readonly path: string;
  /** The NF id of the module it was derived from. */
  readonly moduleId: string | undefined;
  readonly statements: readonly ReferenceMentionStatement[];
  /** Each declared name's statement position. */
  readonly locals: ReadonlyMap<string, number>;
  /** The position of the default-exported statement, or -1. */
  readonly defaultExport: number;
}

export interface ReferenceReachFile {
  readonly path: string;
  readonly module: DeclNode;
  readonly imports: readonly DeclImport[];
  /** This module's mentions retained by the caller; derived (and cached by node) when absent. */
  readonly mentions?: ModuleReferenceMentions;
}

/** A reached top-level statement that declares no name, such as `registry.set("a", act);`. */
export interface ReachedTopLevelStatement {
  readonly modulePath: string;
  readonly statementId: string;
}

/** A package import local that reached code mentions. */
export interface ReachedImportLocal {
  readonly modulePath: string;
  readonly local: string;
}

export interface ReferenceReachClosure {
  readonly root: ProjectCallableRoot;
  /** Every reached declaration, the root first, then breadth-first in mention order. */
  readonly reachedDeclarations: readonly ReachedProjectCallable[];
  readonly reachedStatements: readonly ReachedTopLevelStatement[];
  /** Package import locals mentioned by reached statements, in reach order. */
  readonly importLocals: readonly ReachedImportLocal[];
  /**
   * The first reached statement whose server code has an `import()` other than the literal
   * `"karst/db"`, by its first name (the root, for a statement that declares none).
   */
  readonly serverDynamicImport: ProjectCallableRoot | undefined;
}

const IMPORT_STATEMENT_KINDS: ReadonlySet<string> = new Set([
  "ImportDecl",
  "NamespaceImportDecl",
  "SideEffectImport",
]);

/** `const` initializers whose value cannot hold a function. */
const INERT_CONST_INITIALIZERS: ReadonlySet<string> = new Set([
  "StrLit",
  "NumLit",
  "BoolLit",
  "NullLit",
  "TemplateLit",
  // `collection(...)` returns a frozen handle.
  "CollectionDecl",
]);

const LITERAL_KINDS: ReadonlySet<string> = new Set([
  "StrLit",
  "NumLit",
  "BoolLit",
  "NullLit",
  "Missing",
]);

/** Global-object names: an unbound mention of one reaches the global object. */
const GLOBAL_OBJECT_NAMES: ReadonlySet<string> = new Set([
  "globalThis",
  "global",
  "self",
  "window",
]);

/** Members of `Object` and `Reflect` that write properties onto their first argument. */
const PROPERTY_WRITERS: Readonly<Record<string, ReadonlySet<string>>> = {
  Object: new Set(["assign", "defineProperty", "defineProperties", "setPrototypeOf"]),
  Reflect: new Set(["set", "defineProperty", "setPrototypeOf"]),
};

function roleOf(statement: DeclNode): ReferenceStatementRole {
  if (statement.kind === "ClassDecl") return "holder";
  if (statement.kind === "FuncDecl" || statement.kind === "InlineServerCallableDecl") {
    return "function";
  }
  if (!VarDecl.is(statement)) return "plain";
  if (VarDecl.declKind(statement) !== "const") return "holder";
  const initializer = VarDecl.init(statement);
  if (initializer === undefined) return "holder";
  if (initializer.kind === "Arrow" || initializer.kind === "FunctionExpr") return "function";
  return INERT_CONST_INITIALIZERS.has(initializer.kind) ? "inert" : "value";
}

/** The function a `function` statement declares. */
function declaredFunction(statement: DeclNode): DeclNode | undefined {
  if (statement.kind === "FuncDecl" || statement.kind === "InlineServerCallableDecl") {
    return statement;
  }
  return VarDecl.is(statement) ? VarDecl.init(statement) : undefined;
}

/** The node under type assertions. */
function unwrap(node: DeclNode | undefined): DeclNode | undefined {
  return node === undefined ? undefined : unwrapAsExpr(node);
}

/** Positions of a visited expression; see the module comment. */
const READ = 0;
const VALUE = 1;
const CALLEE = 2;
const ASSIGN = 3;
const WRITTEN_CALL = 4;
type Position = typeof READ | typeof VALUE | typeof CALLEE | typeof ASSIGN | typeof WRITTEN_CALL;

/** What one statement's walk collects. */
class MentionWalk {
  /** `module`: the module the walked statements belong to, which resolves a constant `import()`. */
  constructor(private readonly module: DeclNode) {}

  readonly names = new Set<string>();
  readonly writes = new Set<string>();
  readonly escapes = new Set<string>();
  readonly memberWriteBases: string[] = [];
  /** Names assigned directly (`f = act`), not through a member. */
  readonly assigned: string[] = [];
  readonly calledWithArguments = new Set<string>();
  readonly callArguments: string[] = [];
  readonly aliases = new Map<string, string>();
  readonly parameters = new Set<string>();
  /** Names a declaration inside the statement binds: locals, loop and catch bindings. */
  readonly bound = new Set<string>();
  readonly dynamicImports: string[] = [];
  /** Whether the walk is inside server code. */
  server = false;
  serverDynamicImport = false;

  clear(): void {
    this.names.clear();
    this.writes.clear();
    this.escapes.clear();
    this.memberWriteBases.length = 0;
    this.assigned.length = 0;
    this.calledWithArguments.clear();
    this.callArguments.length = 0;
    this.aliases.clear();
    this.parameters.clear();
    this.bound.clear();
    this.dynamicImports.length = 0;
    this.server = false;
    this.serverDynamicImport = false;
  }

  visit(node: DeclNode, position: Position): void {
    if (
      this.server ||
      (node.kind !== "InlineServerFunction" &&
        node.kind !== "InlineServerCallableDecl" &&
        !isServerTierFunction(node))
    ) {
      this.visitNode(node, position);
      return;
    }
    this.server = true;
    this.visitNode(node, position);
    this.server = false;
  }

  private visitNode(node: DeclNode, position: Position): void {
    if (Ident.is(node)) {
      const name = Ident.name(node);
      this.names.add(name);
      if (position === ASSIGN) {
        this.writes.add(name);
        this.assigned.push(name);
      } else if (position === VALUE) {
        this.writes.add(name);
        this.escapes.add(name);
      } else if (position === WRITTEN_CALL) {
        this.writes.add(name);
      }
      return;
    }
    if (Member.is(node) || PrivateMember.is(node) || Index.is(node)) {
      this.visitChain(node, position);
      return;
    }
    if (AsExpr.is(node)) {
      this.visit(AsExpr.operand(node), position);
      this.visit(AsExpr.type(node), READ);
      return;
    }
    if (NonNull.is(node)) {
      this.visit(NonNull.operand(node), position);
      return;
    }
    if (Await.is(node)) {
      this.visit(Await.operand(node), position);
      return;
    }
    if (Call.is(node)) {
      this.visitCall(Call.callee(node), Call.typeArgList(node), Call.args(node), position);
      return;
    }
    if (New.is(node)) {
      this.visitCall(New.callee(node), New.typeArgList(node), New.args(node), position);
      return;
    }
    if (Assign.is(node)) {
      // A destructuring assignment writes each leaf; its defaults are values it may store.
      const target = Assign.target(node);
      for (const write of assignmentWrites(target)) this.visit(write, ASSIGN);
      for (const fallback of assignPatternDefaults(target)) this.visit(fallback, VALUE);
      this.visit(Assign.value(node), VALUE);
      return;
    }
    if (Update.is(node)) {
      this.visit(Update.target(node), ASSIGN);
      return;
    }
    if (Unary.is(node)) {
      this.visit(Unary.operand(node), READ);
      return;
    }
    if (node.kind === "Binary" || node.kind === "TemplateLit" || node.kind === "ExprStmt") {
      forEachChild(node, visitRead, this);
      return;
    }
    if (Cond.is(node)) {
      const branch = position === READ ? VALUE : position;
      this.visit(Cond.test(node), READ);
      this.visit(Cond.consequent(node), branch);
      this.visit(Cond.alternate(node), branch);
      return;
    }
    if (If.is(node)) {
      this.visit(If.test(node), READ);
      this.visit(If.consequent(node), VALUE);
      const alternate = If.alternate(node);
      if (alternate !== undefined) this.visit(alternate, VALUE);
      return;
    }
    if (While.is(node)) {
      this.visit(While.test(node), READ);
      this.visit(While.body(node), VALUE);
      return;
    }
    if (VarDecl.is(node)) {
      const target: DeclNode | undefined = VarDecl.target(node);
      const initializer: DeclNode | undefined = VarDecl.init(node);
      const aliased = unwrap(initializer);
      if (target !== undefined && Ident.is(target) && aliased !== undefined && Ident.is(aliased)) {
        this.aliases.set(Ident.name(target), Ident.name(aliased));
      }
      if (target !== undefined) this.collectNames(target, this.bound);
      forEachChild(node, (child: DeclNode) =>
        this.visit(child, child === initializer ? VALUE : READ),
      );
      return;
    }
    if (Param.is(node)) {
      this.parameters.add(Param.name(node));
      forEachChild(node, visitValue, this);
      return;
    }
    if (node.kind === "PatternParam") {
      this.collectNames(node, this.parameters);
      forEachChild(node, visitRead, this);
      return;
    }
    if (ForOf.is(node)) {
      this.collectNames(ForOf.target(node), this.bound);
    } else if (Try.is(node)) {
      const binding = Try.catchBinding(node);
      if (binding !== undefined) this.collectNames(binding, this.bound);
    } else if (FuncDecl.is(node)) {
      this.bound.add(FuncDecl.name(node));
    } else if (ClassDecl.is(node)) {
      this.bound.add(ClassDecl.name(node));
    } else if (EnumDecl.is(node)) {
      // Its initializers are constant enum expressions: they read only its own members.
      this.bound.add(EnumDecl.name(node));
      return;
    } else if (Element.is(node)) {
      const tag = Element.tag(node);
      const dot = tag.indexOf(".");
      this.names.add(dot < 0 ? tag : tag.slice(0, dot));
    } else if (DynamicImport.is(node)) {
      const literal = constantImportSpecifierV1(this.module, node);
      if (literal !== undefined) this.dynamicImports.push(literal);
      if (this.server && literal !== "karst/db") this.serverDynamicImport = true;
    }
    // Any other position keeps the value it holds: an escape, the conservative reading.
    forEachChild(node, visitValue, this);
  }

  private collectNames(node: DeclNode, into: Set<string>): void {
    if (Ident.is(node)) into.add(Ident.name(node));
    forEachChild(node, (child: DeclNode) => this.collectNames(child, into));
  }

  /** A member chain: its base is written when the chain is called or assigned. */
  private visitChain(node: DeclNode, position: Position): void {
    const written = position === CALLEE || position === ASSIGN || position === WRITTEN_CALL;
    let base: DeclNode = node;
    for (;;) {
      if (Member.is(base)) base = Member.object(base);
      else if (PrivateMember.is(base)) base = PrivateMember.object(base);
      else if (Index.is(base)) {
        this.visit(Index.index(base), READ);
        base = Index.object(base);
      } else if (AsExpr.is(base)) base = AsExpr.operand(base);
      else if (NonNull.is(base)) base = NonNull.operand(base);
      else break;
    }
    if (Ident.is(base)) {
      const name = Ident.name(base);
      this.names.add(name);
      if (written) this.writes.add(name);
      if (position === ASSIGN) this.memberWriteBases.push(name);
      return;
    }
    if (base.kind === "Call" || base.kind === "New") {
      this.visit(base, written ? WRITTEN_CALL : READ);
      return;
    }
    this.visit(base, READ);
  }

  /** A `Call` or `New`: its callee, type argument list and arguments. */
  private visitCall(
    calleeNode: DeclNode,
    typeArgList: DeclNode | undefined,
    args: readonly DeclNode[],
    position: Position,
  ): void {
    const callee = unwrap(calleeNode);
    const calleeName = callee !== undefined && Ident.is(callee) ? Ident.name(callee) : undefined;
    this.visit(calleeNode, position === WRITTEN_CALL ? WRITTEN_CALL : CALLEE);
    if (typeArgList !== undefined) this.visit(typeArgList, READ);
    let nonLiteral = false;
    for (const argument of args) {
      this.visit(argument, VALUE);
      if (!LITERAL_KINDS.has(argument.kind) && !isClosedTemplate(argument)) nonLiteral = true;
      const bare = unwrap(argument);
      if (calleeName !== undefined && bare !== undefined && Ident.is(bare)) {
        this.callArguments.push(calleeName, Ident.name(bare));
      }
    }
    if (calleeName !== undefined && nonLiteral) this.calledWithArguments.add(calleeName);
    // `Object.assign(f, ...)` and the other property writers write onto their first argument.
    if (callee !== undefined && Member.is(callee) && args.length > 0) {
      const receiver = unwrap(Member.object(callee));
      const writers =
        receiver !== undefined && Ident.is(receiver)
          ? PROPERTY_WRITERS[Ident.name(receiver)]
          : undefined;
      if (writers?.has(Member.name(callee)) === true) {
        let target = unwrap(args[0]);
        while (target !== undefined && (Member.is(target) || Index.is(target))) {
          target = unwrap(Member.is(target) ? Member.object(target) : Index.object(target));
        }
        if (target !== undefined && Ident.is(target)) {
          this.memberWriteBases.push(Ident.name(target));
        }
      }
    }
  }
}

function visitRead(child: DeclNode, _index: number, walk: MentionWalk): void {
  walk.visit(child, READ);
}

function visitValue(child: DeclNode, _index: number, walk: MentionWalk): void {
  walk.visit(child, VALUE);
}

function isClosedTemplate(node: DeclNode): boolean {
  return TemplateLit.is(node) && TemplateLit.substitutionCount(node) === 0;
}

const EMPTY: readonly never[] = Object.freeze([]);
const frozenOrEmpty = <T>(values: readonly T[] | ReadonlySet<T>): readonly T[] =>
  (Array.isArray(values) ? values.length : (values as ReadonlySet<T>).size) === 0
    ? EMPTY
    : Object.freeze([...values]);

/** {@link moduleReferenceMentions} without the cache. */
export function deriveModuleReferenceMentions(
  path: string,
  module: DeclNode,
): ModuleReferenceMentions {
  const kept: DeclNode[] = [];
  const namesOf: (readonly string[])[] = [];
  const locals = new Map<string, number>();
  let defaultExport = -1;
  for (const statement of moduleCodeStatementsV1(module) as readonly DeclNode[]) {
    if (IMPORT_STATEMENT_KINDS.has(statement.kind)) continue;
    const names = declarationLocalNames(statement);
    for (const name of names) locals.set(name, kept.length);
    if (statement.defaultExport === true) defaultExport = kept.length;
    kept.push(statement);
    namesOf.push(names);
  }
  const walk = new MentionWalk(module);
  const statements = kept.map((statement, position): ReferenceMentionStatement => {
    if (statement.id === undefined) {
      throw new Error(`reference reach: top-level ${statement.kind} has no NF id`);
    }
    walk.clear();
    walk.server = ambientAuthorityPolicyForTop(statement) === "server-module-permissive";
    walk.visit(statement, READ);
    const localMentions: number[] = [];
    const otherMentions: string[] = [];
    for (const name of walk.names) {
      const local = locals.get(name);
      if (local === undefined) otherMentions.push(name);
      else if (local !== position) localMentions.push(local);
    }
    // A member write through a local alias writes the aliased name too. Reassigning a parameter
    // writes nothing through it.
    let memberWrites: readonly string[] = EMPTY;
    let globalWrites: readonly string[] = EMPTY;
    let writesParameter = false;
    if (walk.assigned.length > 0 || walk.memberWriteBases.length > 0) {
      const written = new Set<string>(walk.assigned);
      const global = new Set<string>();
      for (const base of walk.memberWriteBases) {
        if (!walk.bound.has(base) && !walk.parameters.has(base)) global.add(base);
        let name: string | undefined = base;
        for (let hop = 0; name !== undefined && hop < 16; hop += 1) {
          if (walk.parameters.has(name)) writesParameter = true;
          written.add(name);
          name = walk.aliases.get(name);
        }
      }
      memberWrites = frozenOrEmpty(written);
      globalWrites = frozenOrEmpty(global);
    }
    const id = statement.id;
    const names = namesOf[position]!;
    const role = roleOf(statement);
    const fn = role === "function" ? declaredFunction(statement) : undefined;
    const parameterList =
      fn !== undefined && FunctionLike.is(fn) ? FunctionLike.params(fn) : undefined;
    return Object.freeze({
      id,
      names,
      rows: Object.freeze(
        names.map((localName) =>
          Object.freeze({
            modulePath: path,
            localName,
            declarationId: id,
            runtimeIdentity: `${path}#${localName}`,
          }),
        ),
      ),
      statementRow:
        names.length === 0 ? Object.freeze({ modulePath: path, statementId: id }) : undefined,
      role,
      // A `this` parameter counts: the function receives its receiver as a value.
      hasParameters:
        (parameterList !== undefined &&
          ParamList.is(parameterList) &&
          ParamList.paramCount(parameterList) > 0) ||
        walk.names.has("arguments"),
      writesParameter,
      aliasOf: names.length === 1 ? walk.aliases.get(names[0]!) : undefined,
      localMentions: frozenOrEmpty(localMentions),
      otherMentions: frozenOrEmpty(otherMentions),
      writes: frozenOrEmpty(walk.writes),
      escapes: frozenOrEmpty(walk.escapes),
      memberWrites,
      globalWrites,
      calledWithArguments: frozenOrEmpty(walk.calledWithArguments),
      callArguments: frozenOrEmpty(walk.callArguments),
      dynamicImports: frozenOrEmpty(walk.dynamicImports),
      serverDynamicImport: walk.serverDynamicImport,
    });
  });
  return Object.freeze({
    path,
    moduleId: module.id,
    statements: Object.freeze(statements),
    locals,
    defaultExport,
  });
}

const MODULE_MENTIONS = new WeakMap<DeclNode, ModuleReferenceMentions>();

/** A module's mentions, computed once per immutable module node and path. */
export function moduleReferenceMentions(path: string, module: DeclNode): ModuleReferenceMentions {
  let mentions = MODULE_MENTIONS.get(module);
  if (mentions?.path !== path) {
    mentions = deriveModuleReferenceMentions(path, module);
    MODULE_MENTIONS.set(module, mentions);
  }
  return mentions;
}

/** Growable list of directed edges. */
class EdgeList {
  from = new Int32Array(1024);
  to = new Int32Array(1024);
  length = 0;

  push(from: number, to: number): void {
    if (this.length === this.from.length) {
      const from = new Int32Array(this.length * 2);
      const to = new Int32Array(this.length * 2);
      from.set(this.from);
      to.set(this.to);
      this.from = from;
      this.to = to;
    }
    this.from[this.length] = from;
    this.to[this.length] = to;
    this.length += 1;
  }
}

/** How an import local resolves: a statement, a whole module, or a package local. */
type ImportTarget =
  | { readonly kind: "node"; readonly node: number }
  | { readonly kind: "module"; readonly file: number }
  | { readonly kind: "package"; readonly row: ReachedImportLocal };

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** The reference reach of each root, in root order. Throws on a root that names no declaration. */
export function analyzeReferenceReach(
  input: Readonly<{
    readonly files: readonly ReferenceReachFile[];
    readonly roots: readonly ProjectCallableRoot[];
  }>,
): readonly ReferenceReachClosure[] {
  const files = [...input.files].sort((left, right) => compareText(left.path, right.path));
  const knownPaths = new Set(files.map((file) => file.path));
  const fileIndex = new Map(files.map((file, at) => [file.path, at] as const));
  const mentionsOf = files.map((file) => {
    const mentions = file.mentions ?? moduleReferenceMentions(file.path, file.module);
    if (mentions.path !== file.path || mentions.moduleId !== file.module.id) {
      throw new Error(
        `reference reach: mentions of ${mentions.path} (${String(mentions.moduleId)}) ` +
          `supplied for ${file.path} (${String(file.module.id)})`,
      );
    }
    return mentions;
  });

  // Nodes: every kept statement, files in path order, statements in source order.
  const fileStart = new Int32Array(files.length + 1);
  for (let at = 0; at < files.length; at += 1) {
    fileStart[at + 1] = fileStart[at]! + mentionsOf[at]!.statements.length;
  }
  // One more node, after every statement: the global object.
  const globalNode = fileStart[files.length]!;
  const nodeCount = globalNode + 1;
  const nodeStatements: ReferenceMentionStatement[] = [];
  const nodeFile = new Int32Array(nodeCount);
  const holder = new Uint8Array(nodeCount);
  holder[globalNode] = 1;
  for (let at = 0; at < files.length; at += 1) {
    for (const statement of mentionsOf[at]!.statements) {
      nodeFile[nodeStatements.length] = at;
      if (statement.role === "holder") holder[nodeStatements.length] = 1;
      nodeStatements.push(statement);
    }
  }

  const resolveModule = (from: ReferenceReachFile, specifier: string): number => {
    const target = resolveSpecifier(from.path, specifier, knownPaths);
    const at = target === null ? undefined : fileIndex.get(target);
    if (at === undefined) {
      throw new Error(`reference reach: ${from.path} imports unknown module ${specifier}`);
    }
    return at;
  };

  const importsOf = files.map((file) => {
    const targets = new Map<string, ImportTarget>();
    for (const binding of file.imports) {
      if (binding.resolved === false) continue;
      if (!isProjectSpecifier(binding.specifier)) {
        targets.set(binding.local, {
          kind: "package",
          row: Object.freeze({ modulePath: file.path, local: binding.local }),
        });
        continue;
      }
      const at = resolveModule(file, binding.specifier);
      if (binding.imported === "*") {
        targets.set(binding.local, { kind: "module", file: at });
        continue;
      }
      const target = mentionsOf[at]!;
      const position =
        binding.imported === "default"
          ? target.defaultExport
          : (target.locals.get(binding.imported) ?? -1);
      if (position < 0) {
        throw new Error(
          `reference reach: ${file.path} imports ${binding.imported}, which ${files[at]!.path} does not declare`,
        );
      }
      targets.set(binding.local, { kind: "node", node: fileStart[at]! + position });
    }
    return targets;
  });

  /** The statement `name` binds in file `at`, -2 when it is unbound and not imported, else -1. */
  const resolveName = (at: number, name: string): number => {
    const local = mentionsOf[at]!.locals.get(name);
    if (local !== undefined) return fileStart[at]! + local;
    const target = importsOf[at]!.get(name);
    if (target === undefined) return -2;
    return target.kind === "node" ? target.node : -1;
  };

  // Unbound names written as a member base anywhere stand for the global object, like
  // `globalThis` does.
  const globalNames = new Set(GLOBAL_OBJECT_NAMES);
  for (let node = 0; node < globalNode; node += 1) {
    for (const name of nodeStatements[node]!.globalWrites) {
      if (resolveName(nodeFile[node]!, name) === -2) globalNames.add(name);
    }
  }
  const resolveTarget = (at: number, name: string): number => {
    const target = resolveName(at, name);
    return target === -2 ? (globalNames.has(name) ? globalNode : -1) : target;
  };
  const resolveAll = (at: number, names: readonly string[]): number[] | undefined => {
    let targets: number[] | undefined;
    for (const name of names) {
      const target = resolveTarget(at, name);
      if (target >= 0) (targets ??= []).push(target);
    }
    return targets;
  };

  // Holders, then conduits.
  const markHolder = (node: number): void => {
    for (let current = node, hop = 0; current >= 0 && hop < 16; hop += 1) {
      if (current === globalNode) return;
      const statement = nodeStatements[current]!;
      if (statement.role === "inert") return;
      holder[current] = 1;
      current =
        statement.aliasOf === undefined ? -1 : resolveTarget(nodeFile[current]!, statement.aliasOf);
    }
  };
  const writesOf: (number[] | undefined)[] = new Array<number[] | undefined>(nodeCount).fill(
    undefined,
  );
  const escapesOf = new Array<number[] | undefined>(nodeCount).fill(undefined);
  const calledOf = new Array<number[] | undefined>(nodeCount).fill(undefined);
  for (let node = 0; node < globalNode; node += 1) {
    const at = nodeFile[node]!;
    const statement = nodeStatements[node]!;
    const writes = statement.writes.length === 0 ? undefined : resolveAll(at, statement.writes);
    writesOf[node] = writes;
    if (statement.escapes.length > 0) escapesOf[node] = resolveAll(at, statement.escapes);
    if (statement.calledWithArguments.length > 0) {
      calledOf[node] = resolveAll(at, statement.calledWithArguments);
    }
    for (const target of writes ?? EMPTY) {
      if (nodeStatements[target]?.role === "value") holder[target] = 1;
    }
    for (const name of statement.memberWrites) markHolder(resolveTarget(at, name));
    const pairs = statement.callArguments;
    for (let pair = 0; pair < pairs.length; pair += 2) {
      const callee = resolveTarget(at, pairs[pair]!);
      if (callee >= 0 && callee !== globalNode && nodeStatements[callee]!.writesParameter) {
        markHolder(resolveTarget(at, pairs[pair + 1]!));
      }
    }
  }
  const conduit = new Uint8Array(nodeCount);
  const kept = (targets: number[] | undefined): boolean =>
    targets !== undefined &&
    targets.some((target) => holder[target] === 1 || conduit[target] === 1);
  const isConduit = (node: number): boolean => {
    const statement = nodeStatements[node]!;
    if (statement.role !== "function") return false;
    if (statement.writesParameter || kept(escapesOf[node])) return true;
    if (!statement.hasParameters) return false;
    return (
      kept(writesOf[node]) || (calledOf[node]?.some((target) => conduit[target] === 1) ?? false)
    );
  };
  // A function waits on the targets it writes, escapes or calls with arguments.
  const dependents = new Array<number[] | undefined>(nodeCount).fill(undefined);
  const pending: number[] = [];
  for (let node = 0; node < globalNode; node += 1) {
    if (nodeStatements[node]!.role !== "function") continue;
    if (isConduit(node)) {
      conduit[node] = 1;
      pending.push(node);
      continue;
    }
    for (const target of writesOf[node] ?? EMPTY) (dependents[target] ??= []).push(node);
    for (const target of escapesOf[node] ?? EMPTY) (dependents[target] ??= []).push(node);
    for (const target of calledOf[node] ?? EMPTY) (dependents[target] ??= []).push(node);
  }
  while (pending.length > 0) {
    for (const node of dependents[pending.pop()!] ?? EMPTY) {
      if (conduit[node] === 1 || !isConduit(node)) continue;
      conduit[node] = 1;
      pending.push(node);
    }
  }

  // Edges in node order, then mention order; an edge into a holder also runs back, and a conduit
  // is reached from what writes, escapes or calls it with arguments.
  const edges = new EdgeList();
  const link = (from: number, to: number): void => {
    if (from === to) return;
    edges.push(from, to);
    if (holder[to] === 1) edges.push(to, from);
  };
  const linkModule = (from: number, file: number): void => {
    for (let to = fileStart[file]!; to < fileStart[file + 1]!; to += 1) link(from, to);
  };
  // Preallocated, so the per-node tables stay packed arrays.
  const packageMentions = new Array<ReachedImportLocal[] | undefined>(nodeCount).fill(undefined);
  for (let at = 0; at < files.length; at += 1) {
    const file = files[at]!;
    const statements = mentionsOf[at]!.statements;
    const imports = importsOf[at]!;
    const start = fileStart[at]!;
    for (let offset = 0; offset < statements.length; offset += 1) {
      const node = start + offset;
      const statement = statements[offset]!;
      const localMentions = statement.localMentions;
      for (let mention = 0; mention < localMentions.length; mention += 1) {
        link(node, start + localMentions[mention]!);
      }
      const otherMentions = statement.otherMentions;
      for (let mention = 0; mention < otherMentions.length; mention += 1) {
        const name = otherMentions[mention]!;
        const target = imports.get(name);
        if (target === undefined) {
          if (globalNames.has(name)) link(node, globalNode);
          continue;
        }
        if (target.kind === "node") link(node, target.node);
        else if (target.kind === "module") linkModule(node, target.file);
        else (packageMentions[node] ??= []).push(target.row);
      }
      for (const specifier of statement.dynamicImports) {
        if (!isProjectSpecifier(specifier)) continue;
        // A partial project (the app host's contributor projection) holds only modules reached
        // code needs; a target it lacks is one no reached statement imports, so it adds no edge.
        const target = resolveSpecifier(file.path, specifier, knownPaths);
        const at = target === null ? undefined : fileIndex.get(target);
        if (at !== undefined) linkModule(node, at);
      }
      const writes = writesOf[node];
      if (writes !== undefined) {
        for (const target of writes) {
          if (conduit[target] === 1 && target !== node) edges.push(target, node);
        }
      }
      const called = calledOf[node];
      if (called !== undefined) {
        for (const target of called) {
          if (conduit[target] === 1 && target !== node) edges.push(target, node);
        }
      }
    }
  }

  // Compressed adjacency, in insertion order per source node.
  const offsets = new Int32Array(nodeCount + 1);
  for (let at = 0; at < edges.length; at += 1) offsets[edges.from[at]! + 1]! += 1;
  for (let node = 0; node < nodeCount; node += 1) offsets[node + 1]! += offsets[node]!;
  const targets = new Int32Array(edges.length);
  const fill = offsets.slice(0, nodeCount);
  for (let at = 0; at < edges.length; at += 1) {
    const from = edges.from[at]!;
    targets[fill[from]!] = edges.to[at]!;
    fill[from]! += 1;
  }

  const visited = new Uint32Array(nodeCount);
  const queue = new Int32Array(nodeCount);
  const packageSeen = new Map<ReachedImportLocal, number>();
  const closures: ReferenceReachClosure[] = [];
  for (let generation = 1; generation <= input.roots.length; generation += 1) {
    const root = input.roots[generation - 1]!;
    const at = fileIndex.get(root.modulePath);
    const position = at === undefined ? undefined : mentionsOf[at]!.locals.get(root.localName);
    if (at === undefined || position === undefined) {
      throw new Error(
        `reference reach: root ${root.modulePath}#${root.localName} names no top-level declaration`,
      );
    }
    const start = fileStart[at]! + position;
    const reachedDeclarations: ReachedProjectCallable[] = [];
    let reachedStatements: ReachedTopLevelStatement[] | undefined;
    let importLocals: ReachedImportLocal[] | undefined;
    let serverDynamicImport: ProjectCallableRoot | undefined;
    // The root's own row leads, as in the analyzed closure.
    const startRows = nodeStatements[start]!.rows;
    const rootRow =
      startRows.length === 1
        ? startRows[0]!
        : startRows.find((row) => row.localName === root.localName)!;
    reachedDeclarations.push(rootRow);
    for (const row of startRows) if (row !== rootRow) reachedDeclarations.push(row);
    visited[start] = generation;
    queue[0] = start;
    let head = 0;
    let tail = 1;
    while (head < tail) {
      const node = queue[head]!;
      head += 1;
      if (node !== globalNode && serverDynamicImport === undefined) {
        const statement = nodeStatements[node]!;
        if (statement.serverDynamicImport) {
          serverDynamicImport =
            statement.rows[0] === undefined
              ? root
              : {
                  modulePath: statement.rows[0].modulePath,
                  localName: statement.rows[0].localName,
                };
        }
      }
      if (node !== start && node !== globalNode) {
        const statement = nodeStatements[node]!;
        const rows = statement.rows;
        if (rows.length === 1) reachedDeclarations.push(rows[0]!);
        else if (rows.length === 0) (reachedStatements ??= []).push(statement.statementRow!);
        else for (const row of rows) reachedDeclarations.push(row);
      }
      const mentioned = packageMentions[node];
      if (mentioned !== undefined) {
        for (const row of mentioned) {
          if (packageSeen.get(row) === generation) continue;
          packageSeen.set(row, generation);
          (importLocals ??= []).push(row);
        }
      }
      const end = offsets[node + 1]!;
      for (let edge = offsets[node]!; edge < end; edge += 1) {
        const next = targets[edge]!;
        if (visited[next] === generation) continue;
        visited[next] = generation;
        queue[tail] = next;
        tail += 1;
      }
    }
    closures.push(
      Object.freeze({
        root,
        reachedDeclarations: Object.freeze(reachedDeclarations),
        reachedStatements:
          reachedStatements === undefined ? EMPTY : Object.freeze(reachedStatements),
        importLocals: importLocals === undefined ? EMPTY : Object.freeze(importLocals),
        serverDynamicImport,
      }),
    );
  }
  return Object.freeze(closures);
}

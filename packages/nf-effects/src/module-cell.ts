import {
  assignmentWrites,
  assignPatternDefaults,
  bindingNames,
  callParams,
  childAt,
  childCount,
  declarationLocalNames,
  declarationReferences,
  forEachRuntimeChild,
  moduleImportLocalsOf,
  moduleStatements,
  type NormNode,
  type NormNodeOf,
  isAssignPattern,
  unwrapAsExpr,
  walkLexicalScopes,
} from "@karst/nf-core";
import {
  ArrayLit,
  ArrayPattern,
  Assign,
  Await,
  Binary,
  Block,
  Call,
  ClassDecl,
  ClassMethod,
  ComputedPatternProp,
  Cond,
  EnumDecl,
  FunctionLike,
  Ident,
  Index,
  Logical,
  Member,
  PrivateMember,
  MethodProp,
  New,
  ObjectLit,
  ObjectPattern,
  OptionalChain,
  Param,
  PatternDefault,
  PatternParam,
  PatternProp,
  Prop,
  RestElement,
  Return,
  Try,
  StrLit,
  TemplateLit,
  This,
  Update,
  VarDecl,
} from "@karst/nf-core/nodes";

import type { LinkedLexicalCallFact } from "./model";

/** Expression kinds whose value is always a primitive, whatever their operands are. */
const PRIMITIVE_RESULT_KINDS: ReadonlySet<string> = new Set([
  "Missing",
  "StrLit",
  "NumLit",
  "BoolLit",
  "NullLit",
  "TemplateLit",
  "Unary",
  "Update",
]);

/** Compound assignment operators whose result is always a primitive. */
const ARITHMETIC_ASSIGN_OPS: ReadonlySet<string> = new Set([
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "**=",
  "<<=",
  ">>=",
  ">>>=",
  "&=",
  "|=",
  "^=",
]);

/** Whether any scope of `module` binds the name `undefined`, which then need not be the global. */
function bindsUndefined(module: NormNode): boolean {
  let bound = false;
  walkLexicalScopes(module, (_node, isBound) => (bound = isBound("undefined")));
  return bound;
}

/**
 * `undefinedIsGlobal` answers whether the identifier `undefined` names the global value; it is
 * asked only when an expression contains that identifier.
 */
function primitiveExpression(node: NormNode, undefinedIsGlobal: () => boolean): boolean {
  if (PRIMITIVE_RESULT_KINDS.has(node.kind)) return true;
  if (Ident.is(node)) return Ident.name(node) === "undefined" && undefinedIsGlobal();
  if (Binary.is(node)) {
    // A comma expression is its right operand; every other operator yields a primitive.
    return Binary.op(node) !== "," || primitiveExpression(Binary.right(node), undefinedIsGlobal);
  }
  if (Logical.is(node)) {
    return (
      primitiveExpression(Logical.left(node), undefinedIsGlobal) &&
      primitiveExpression(Logical.right(node), undefinedIsGlobal)
    );
  }
  if (Cond.is(node)) {
    return (
      primitiveExpression(Cond.consequent(node), undefinedIsGlobal) &&
      primitiveExpression(Cond.alternate(node), undefinedIsGlobal)
    );
  }
  return false;
}

/**
 * Whether the top-level `let` `name` of `module` provably holds only primitives: its initializer
 * and every value its own module assigns to that name are primitive expressions. Only the
 * declaring module can assign it, so another module may read such a cell as plain data. The check
 * is syntactic: a write to a shadowing local of the same name makes it fail, and the identifier
 * `undefined` counts as primitive only when no scope of the module binds that name.
 */
export function letHoldsOnlyPrimitives(module: NormNode, name: string): boolean {
  const declaration = moduleStatements(module).find(
    (statement): statement is NormNodeOf<"VarDecl"> =>
      VarDecl.is(statement) &&
      VarDecl.declKind(statement) === "let" &&
      declarationLocalNames(statement).includes(name),
  );
  if (declaration === undefined || !Ident.is(VarDecl.target(declaration))) return false;
  let undefinedIsGlobal: boolean | undefined;
  const isGlobal = (): boolean => (undefinedIsGlobal ??= !bindsUndefined(module));
  const init = VarDecl.init(declaration);
  if (init !== undefined && !primitiveExpression(init, isGlobal)) return false;
  const pending: NormNode[] = [module];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (Assign.is(node)) {
      const target = Assign.target(node);
      // A destructuring write's value is an unknown part of its source.
      const unknown =
        isAssignPattern(target) ||
        (!ARITHMETIC_ASSIGN_OPS.has(Assign.op(node)) &&
          !primitiveExpression(Assign.value(node), isGlobal));
      const writes = assignmentWrites(target);
      if (unknown && writes.some((write) => Ident.is(write) && Ident.name(write) === name)) {
        return false;
      }
    }
    for (let i = 0; i < childCount(node); i += 1) pending.push(childAt(node, i));
  }
  return true;
}

/** The binding a write through `o.x`, `o[k]` or `o.x.y` lands in. */
function writeRoot(node: NormNode): string | undefined {
  if (Member.is(node) || PrivateMember.is(node)) {
    const object = Member.is(node) ? Member.object(node) : PrivateMember.object(node);
    return Ident.is(object) ? Ident.name(object) : writeRoot(object);
  }
  if (Index.is(node)) {
    const object = Index.object(node);
    return Ident.is(object) ? Ident.name(object) : writeRoot(object);
  }
  return undefined;
}

/** Kinds whose value holds its runtime children: a function among them may be the value's. */
const HOLDING_KINDS: ReadonlySet<string> = new Set([
  "ArrayLit",
  "ObjectLit",
  "Prop",
  "Spread",
  "Cond",
  "Logical",
  "AsExpr",
  "NonNull",
]);

/** The bindings whose value, or part of it, `node` may be: `o`, `o.k`, `[o]`, `{ k: o }`, `c ? o : p`. */
function heldBindings(node: NormNode): readonly string[] {
  if (Ident.is(node)) return [Ident.name(node)];
  const root = writeRoot(node);
  if (root !== undefined) return [root];
  if (!HOLDING_KINDS.has(node.kind)) return [];
  const names: string[] = [];
  forEachRuntimeChild(node, (child) => void names.push(...heldBindings(child as NormNode)));
  return names;
}

/**
 * Whether `node`'s value may be or hold a function: a function literal, a bound function, an array,
 * object or conditional holding one, or a binding (or member of one) that `holdsFunction` says may.
 * Another call's result counts as data; the check is syntactic (BACKLOG #1355).
 */
export function mayHoldFunction(node: NormNode, holdsFunction: (name: string) => boolean): boolean {
  if (FunctionLike.is(node)) return true;
  if (Call.is(node)) {
    const callee: NormNode = Call.callee(node);
    return Member.is(callee) && Member.name(callee) === "bind";
  }
  if (!HOLDING_KINDS.has(node.kind)) return heldBindings(node).some(holdsFunction);
  let found = false;
  forEachRuntimeChild(node, (child) => {
    found ||= mayHoldFunction(child as NormNode, holdsFunction);
  });
  return found;
}

/** Whether `node` holds a function literal or a method. */
function containsFunction(node: NormNode): boolean {
  if (FunctionLike.is(node) || MethodProp.is(node)) return true;
  let found = false;
  forEachRuntimeChild(node, (child) => {
    found ||= containsFunction(child as NormNode);
  });
  return found;
}

function containsCall(node: NormNode): boolean {
  if (node.kind === "Call" || node.kind === "New" || node.kind === "ChainCall") return true;
  let found = false;
  forEachRuntimeChild(node, (child) => {
    found ||= containsCall(child as NormNode);
  });
  return found;
}

/** Built-in collections whose methods are the realm's own, never authored code. */
const BUILTIN_COLLECTIONS: ReadonlySet<string> = new Set([
  "Array",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
]);

/**
 * The static member path of a receiver: `CFG.items` is `["CFG", "items"]`; any other form
 * (an index, a call) has none.
 */
function memberPath(node: NormNode): readonly string[] | undefined {
  if (Ident.is(node)) return [Ident.name(node)];
  if (!Member.is(node)) return undefined;
  const object = memberPath(Member.object(node));
  return object === undefined ? undefined : [...object, Member.name(node)];
}

/**
 * Whether `init` read along `keys` is a value whose method `method` is the realm's own: an array
 * literal, a `new` built-in collection, a primitive literal, or an object literal with no
 * property of that name and no computed, spread or accessor property. `resolve` gives a module
 * value's initializer for an identifier.
 */
function builtinMethodOf(
  init: NormNode | undefined,
  keys: readonly string[],
  method: string,
  resolve: (name: string) => NormNode | undefined,
  seen = new Set<NormNode>(),
): boolean {
  if (init === undefined || seen.has(init)) return false;
  seen.add(init);
  if (Ident.is(init))
    return builtinMethodOf(resolve(Ident.name(init)), keys, method, resolve, seen);
  if (keys.length === 0) {
    if (ArrayLit.is(init) || TemplateLit.is(init) || StrLit.is(init)) return true;
    if (["NumLit", "BoolLit"].includes(init.kind)) return true;
    if (New.is(init)) {
      const callee: NormNode = New.callee(init);
      return Ident.is(callee) && BUILTIN_COLLECTIONS.has(Ident.name(callee));
    }
  }
  if (!ObjectLit.is(init)) return false;
  let value: NormNode | undefined;
  for (const property of ObjectLit.properties(init) as readonly NormNode[]) {
    if (!Prop.is(property) && !MethodProp.is(property)) return false;
    const key = Prop.is(property) ? Prop.key(property) : MethodProp.key(property);
    if (keys.length === 0 && key === method) return false;
    if (keys.length > 0 && key === keys[0]) {
      if (!Prop.is(property)) return false;
      value = Prop.value(property);
    }
  }
  if (keys.length === 0) return true;
  return builtinMethodOf(value, keys.slice(1), method, resolve, seen);
}

/**
 * The binding an expression's value is reached from: `o`, `o.k`, `o[k]`, `o.m.bind(o)`, through
 * a cast or non-null assertion (`(o as any).k`, `o!`).
 */
function reachRoot(node: NormNode): string | undefined {
  for (let current: NormNode = unwrapAsExpr(node); ; current = unwrapAsExpr(current)) {
    if (Ident.is(current)) return Ident.name(current);
    if (Member.is(current)) current = Member.object(current);
    else if (PrivateMember.is(current)) current = PrivateMember.object(current);
    else if (Index.is(current)) current = Index.object(current);
    else if (Call.is(current)) current = Call.callee(current);
    else return undefined;
  }
}

/**
 * Whether `node` names a binding of a function scope (`shadowed`), `arguments` or `this`: only
 * such a value can carry what a function was given.
 */
function mentionsLocal(node: NormNode, shadowed: (name: string) => boolean): boolean {
  if (Ident.is(node)) return shadowed(Ident.name(node)) || Ident.name(node) === "arguments";
  if (This.is(node)) return true;
  let found = false;
  forEachRuntimeChild(node, (child) => {
    found ||= mentionsLocal(child as NormNode, shadowed);
  });
  return found;
}

/** A store into module state found by {@link forEachModuleStore}. */
interface ModuleStore {
  /** The module value written, then each module value it aliases. */
  readonly cells: readonly string[];
  /** What may be stored. */
  readonly values: readonly NormNode[];
  readonly text: string;
  /** A member assignment, which writes into an imported function or class too. */
  readonly member?: true;
  /** The import local whose built-in method a call is: no store when it holds built-in data. */
  readonly unlessBuiltin?: string;
  /** The import local whose `method` a call is: no store when that method keeps nothing in it. */
  readonly unlessHolder?: string;
  readonly method?: string;
  /** The `let` an assignment rewrites, and whether its value is a primitive expression. */
  readonly rewrittenLet?: { readonly name: string; readonly primitive: boolean };
  readonly ancestors: readonly NormNode[];
  readonly shadowed: (name: string) => boolean;
}

/**
 * Every store into a module value of `module` (its own, keyed in `cells` with their initializer, or
 * an import local, keyed with `undefined`): an assignment to it or a member of it, a call through it
 * (`box.set(k, v)`, `box[k](v)`, `add(v)` with `add = box.push.bind(box)`) other than a
 * {@link NON_STORING_METHODS} method that is the realm's own on that value (`builtinMethodOf`; on
 * an import local, `unlessBuiltin` leaves it to what the import holds) or on a copy such a method
 * returns (`list.filter(f).map(g)`), and a call given it first
 * (`Object.assign(box, v)`). A local or top-level alias of a module value (`const a = box`,
 * `const { hooks } = CFG`) is that value. The check is syntactic and conservative.
 */
function forEachModuleStore(
  module: NormNode,
  cells: ReadonlyMap<string, NormNode | undefined>,
  lets: ReadonlySet<string>,
  holderKeeps: (
    holder: string,
    method: string | undefined,
  ) => StoredPositionsV1 | false | undefined,
  visit: (store: ModuleStore) => void,
): void {
  const initOf = (name: string): NormNode | undefined => cells.get(name);
  /**
   * Whether `method` of the module value `root` reads along `keys` is the realm's own; for an
   * import local, the local itself (decided by what it names).
   */
  const builtinAt = (root: string, keys: readonly string[], method: string): boolean | string =>
    cells.has(root) && cells.get(root) === undefined
      ? root
      : builtinMethodOf(initOf(root), keys, method, initOf);
  // A top-level value reached from another module value aliases it.
  const aliasesOf = (cell: string): string[] => {
    const chain = [cell];
    for (let at = cells.get(cell); at !== undefined;) {
      const root = reachRoot(at);
      if (root === undefined || !cells.has(root) || chain.includes(root)) break;
      chain.push(root);
      at = cells.get(root);
    }
    return chain;
  };
  // A local binding initialized from a module value is an alias of it.
  const localAliases = new Map<string, { readonly cell: string; readonly init: NormNode }>();
  walkLexicalScopes(module, (node, _bound, _top, ancestors, boundBelowRoot) => {
    if (!VarDecl.is(node) || ancestors.length <= 1) return;
    const init = VarDecl.init(node);
    const root = init === undefined ? undefined : reachRoot(init);
    if (root === undefined) return;
    const cell = boundBelowRoot(root)
      ? localAliases.get(root)?.cell
      : cells.has(root)
        ? root
        : undefined;
    if (cell === undefined) return;
    for (const name of declarationLocalNames(node)) localAliases.set(name, { cell, init: init! });
  });
  walkLexicalScopes(module, (node, _bound, _top, ancestors, boundBelowRoot) => {
    const cellOf = (expression: NormNode): string | undefined => {
      const root = reachRoot(expression);
      if (root === undefined) return undefined;
      if (boundBelowRoot(root)) return localAliases.get(root)?.cell;
      return cells.has(root) ? root : undefined;
    };
    /** Whether `receiver.method` is the realm's own method of the module value it reads. */
    const builtinMethod = (receiver: NormNode, method: string): boolean | string => {
      // A realm's own copying array method returns a fresh array: its methods are the realm's.
      const copied = unwrapAsExpr(receiver);
      if (Call.is(copied)) {
        const callee: NormNode = Call.callee(copied);
        return Member.is(callee) && COPYING_ARRAY_METHODS.has(Member.name(callee))
          ? builtinMethod(Member.object(callee), Member.name(callee))
          : false;
      }
      const path = memberPath(receiver);
      if (path === undefined) return false;
      const [root, ...keys] = path;
      if (boundBelowRoot(root!)) {
        const alias = localAliases.get(root!);
        const aliasPath = alias === undefined ? undefined : memberPath(alias.init);
        if (aliasPath === undefined) return false;
        const [aliasRoot, ...aliasKeys] = aliasPath;
        return builtinAt(aliasRoot!, [...aliasKeys, ...keys], method);
      }
      return builtinAt(root!, keys, method);
    };
    const emit = (cell: string, values: readonly NormNode[], text: string, extra = {}): void => {
      visit({
        cells: aliasesOf(cell),
        values,
        text,
        ancestors,
        shadowed: boundBelowRoot,
        ...extra,
      });
    };
    if (Assign.is(node)) {
      const target: NormNode = Assign.target(node);
      // A destructuring write may store any part of its source, or a default.
      const pattern = isAssignPattern(target);
      const values: NormNode[] = [Assign.value(node), ...assignPatternDefaults(target)];
      for (const write of assignmentWrites(target)) {
        if (Ident.is(write)) {
          const name = Ident.name(write);
          if (
            !lets.has(name) ||
            boundBelowRoot(name) ||
            ARITHMETIC_ASSIGN_OPS.has(Assign.op(node))
          ) {
            continue;
          }
          const text = pattern
            ? `a destructuring assignment to ${name} stores a function`
            : `${name} = … stores a function`;
          emit(name, values, text, {
            rewrittenLet: {
              name,
              primitive: !pattern && primitiveExpression(values[0]!, () => true),
            },
          });
          continue;
        }
        const cell = cellOf(write);
        if (cell !== undefined) {
          emit(cell, values, `a member assignment stores a function in ${cell}`, { member: true });
        }
      }
      return;
    }
    if (!Call.is(node)) return;
    const callee: NormNode = Call.callee(node);
    const args = Call.args(node);
    const through = cellOf(callee);
    if (through !== undefined) {
      const builtin =
        Member.is(callee) && NON_STORING_METHODS.has(Member.name(callee))
          ? builtinMethod(Member.object(callee), Member.name(callee))
          : false;
      if (builtin !== true) {
        const text = Member.is(callee)
          ? `${through}.${Member.name(callee)}(…) stores a function in ${through}`
          : `a call through ${through} stores a function in ${through}`;
        // A method of the holder a binding names directly, or a local alias of it names.
        const receiver = Member.is(callee) ? Member.object(callee) : undefined;
        const named =
          receiver === undefined || !Ident.is(receiver)
            ? undefined
            : !boundBelowRoot(Ident.name(receiver))
              ? Ident.name(receiver)
              : (() => {
                  const alias = localAliases.get(Ident.name(receiver));
                  return alias !== undefined && Ident.is(alias.init) ? alias.cell : undefined;
                })();
        const method = Member.is(callee) && named !== undefined ? Member.name(callee) : undefined;
        const imported = named !== undefined && cells.get(named) === undefined;
        // Through an own holder, only the arguments a method that writes `this` keeps.
        const kept = named === undefined || imported ? undefined : holderKeeps(named, method);
        if (kept !== false) {
          const spreadFrom = args.findIndex((argument) => argument.kind === "Spread");
          emit(
            through,
            kept === undefined
              ? args
              : args.filter((_, index) =>
                  keepsArgument(kept, index, spreadFrom < 0 ? undefined : spreadFrom),
                ),
            text,
            {
              ...(typeof builtin === "string" ? { unlessBuiltin: builtin } : {}),
              ...(imported
                ? { unlessHolder: named, ...(method === undefined ? {} : { method }) }
                : {}),
            },
          );
        }
      }
    }
    const first = args[0];
    const target = first === undefined ? undefined : cellOf(first);
    if (target !== undefined) {
      emit(target, args.slice(1), `a call given ${target} first stores a function in it`);
    }
  });
}

/**
 * The methods of a holder: an object literal's (`MethodProp`, or a `Prop` holding a function
 * literal) or a class's (`ClassMethod`, getters and setters aside), by key.
 */
function methodsOf(holder: NormNode): ReadonlyMap<string, NormNode> {
  const methods = new Map<string, NormNode>();
  if (ObjectLit.is(holder)) {
    for (const property of ObjectLit.properties(holder) as readonly NormNode[]) {
      if (property.kind === "MethodProp") {
        const method = property as NormNodeOf<"MethodProp">;
        methods.set(MethodProp.key(method), MethodProp.method(method));
      } else if (Prop.is(property) && FunctionLike.is(Prop.value(property))) {
        methods.set(Prop.key(property), Prop.value(property));
      }
    }
  } else if (ClassDecl.is(holder)) {
    for (const member of ClassDecl.members(holder) as readonly NormNode[]) {
      if (!ClassMethod.is(member) || ClassMethod.role(member) !== "method") continue;
      methods.set(ClassMethod.key(member), ClassMethod.method(member));
    }
  }
  return methods;
}

/**
 * How a method uses `this`: whether it writes through it (`this.x = v`, `this.list.push(v)`, a
 * method other than a non-storing built-in of a member of it) or lets it escape (any use but a
 * member read or a call of a method of it), and the own methods it calls (`this.m(…)`).
 */
function thisUseOf(fn: NormNode): {
  readonly writes: boolean;
  readonly calls: ReadonlySet<string>;
} {
  let writes = false;
  const calls = new Set<string>();
  const rooted = (node: NormNode): boolean => {
    let at = node;
    while (Member.is(at)) at = Member.object(at);
    return This.is(at);
  };
  const walk = (node: NormNode): void => {
    if (writes) return;
    if (Call.is(node)) {
      const callee: NormNode = Call.callee(node);
      if (Member.is(callee) && rooted(callee)) {
        const object: NormNode = Member.object(callee);
        if (This.is(object)) calls.add(Member.name(callee));
        else if (!NON_STORING_METHODS.has(Member.name(callee))) writes = true;
        for (const argument of Call.args(node) as readonly NormNode[]) walk(argument);
        return;
      }
    }
    if (Assign.is(node) || Update.is(node)) {
      const target: NormNode = Assign.is(node) ? Assign.target(node) : Update.target(node);
      if (assignmentWrites(target).some((write) => Member.is(write) && rooted(write))) {
        writes = true;
        return;
      }
    }
    if (Member.is(node) && rooted(node)) return;
    if (This.is(node)) {
      writes = true;
      return;
    }
    forEachRuntimeChild(node, (child) => walk(child as NormNode));
  };
  if (FunctionLike.is(fn)) walk(FunctionLike.body(fn) as NormNode);
  return { writes, calls };
}

/**
 * Binding-target identifiers of a pattern (`{ fn }`, `[a, ...rest]`, `{ k: v = d }`): they name
 * what they bind, so they are no occurrence of a binding.
 */
function patternTargets(node: NormNode, out: Set<NormNode>): void {
  if (Ident.is(node)) {
    out.add(node);
    return;
  }
  if (PatternProp.is(node) || PatternDefault.is(node) || ComputedPatternProp.is(node)) {
    const target: NormNode | undefined = PatternProp.is(node)
      ? PatternProp.target(node)
      : PatternDefault.is(node)
        ? PatternDefault.target(node)
        : ComputedPatternProp.target(node);
    if (target !== undefined) patternTargets(target, out);
    return;
  }
  if (ArrayPattern.is(node) || ObjectPattern.is(node) || RestElement.is(node)) {
    forEachRuntimeChild(node, (child) => patternTargets(child as NormNode, out));
  }
}

/** Built-in iteration methods: each calls its callback during the call and keeps none of it. */
/** Built-in array methods that call their first argument with each element. */
export const ITERATION_METHODS: ReadonlySet<string> = new Set([
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "reduceRight",
  "some",
]);

/** Expression kinds whose operands end in a primitive (`!f()`, `f() + 1`, `${f()}`). */
const PRIMITIVE_SINKS: ReadonlySet<string> = new Set(["Unary", "Binary", "TemplateLit"]);

const KEEPS_EVERY_POSITION: StoredPositionsV1 = Object.freeze({ indexes: [], from: 0 });

/** The realm globals a proven built-in receiver is made with. */
const REALM_BUILTINS: ReadonlySet<string> = new Set(["Array", "Map", "Set", "Object"]);

/** Array methods whose result is a new built-in array when their receiver is one. */
const ARRAY_PRODUCERS: ReadonlySet<string> = new Set([
  "concat",
  "filter",
  "flat",
  "flatMap",
  "map",
  "slice",
  "toReversed",
  "toSorted",
]);

/** What {@link parameterPositions} knows of the names around a function. */
interface PositionScope {
  /** A top-level binding or import of the module: a call of it is resolved across modules. */
  readonly topLevel: (name: string) => boolean;
  /** No binding anywhere in the module names it, so it is the realm's own global. */
  readonly global: (name: string) => boolean;
}

/** {@link parameterPositions} of a function node. */
function keptPositions(fn: NormNode, scope: PositionScope): StoredPositionsV1 {
  if (!FunctionLike.is(fn)) return { indexes: [] };
  return parameterPositions(
    callParams(FunctionLike.params(fn)) as readonly NormNode[],
    FunctionLike.body(fn),
    scope,
  );
}

/**
 * {@link parameterPositions} of a function the analyzer holds as parameter nodes and a body, with
 * nothing known of the names around it: no global is proven and nothing is passed on.
 */
export function definitionPositions(
  params: readonly NormNode[],
  body: NormNode,
): StoredPositionsV1 {
  return parameterPositions(params, body, { topLevel: () => false, global: () => false });
}

/**
 * The argument positions a function may keep: every parameter but one each of whose bindings
 * (a destructured or rest binding included) occurs only as a callee (`fn(…)`, `fn?.(…)`), in the
 * function or in a function literal given to an iteration method of a receiver proven to be a
 * built-in (`builtinReceiver`: `[1, 2].forEach((r) => fn(r))`), or, recorded in `via`, as a
 * whole argument of a call of a top-level function or import (`run(fn)`), kept as that callee
 * keeps it ({@link combineModuleStores}). Any other occurrence (an alias, another argument, a
 * member read, a spread, `.bind`, a return, a function literal given to any other call or kept
 * another way) may keep it; naming `arguments` keeps every position. `iterated` holds the kept
 * positions only a callback of an iteration method of another receiver calls
 * (`items.forEach((i) => fn(i))`), which a `for…of` loop would not keep. A parameter only called
 * is in `results` when a call's result may be kept: anywhere but a statement, a `return` of the
 * function, a test or an operand that makes a primitive.
 */
function parameterPositions(
  params: readonly NormNode[],
  body: NormNode,
  scope: PositionScope,
): StoredPositionsV1 {
  const targets = new Set<NormNode>();
  const callees = new Set<NormNode>();
  const kept = new Set<string>();
  /** Names kept only as a callee in a callback of an iteration method of another receiver. */
  const keptIterating = new Set<string>();
  const iteratingCallees = new Set<NormNode>();
  const resultKept = new Set<string>();
  let usesArguments = false;
  for (const param of params) {
    const pattern = PatternParam.is(param) ? PatternParam.pattern(param) : undefined;
    if (pattern !== undefined) patternTargets(pattern, targets);
  }
  const paramNamesAt = params.map((param): readonly string[] => {
    const pattern = PatternParam.is(param) ? PatternParam.pattern(param) : undefined;
    return Param.is(param)
      ? [Param.name(param)]
      : pattern === undefined
        ? []
        : bindingNames(pattern);
  });
  const paramNames = new Set(paramNamesAt.flat());
  // Each name `fn` declares, with its initializers, and each name it assigns.
  const declared = new Map<string, (NormNode | undefined)[]>();
  const assigned = new Set<string>();
  const collect = (node: NormNode): void => {
    if (VarDecl.is(node)) {
      const target: NormNode = VarDecl.target(node);
      for (const name of declarationLocalNames(node)) {
        const inits = declared.get(name) ?? [];
        inits.push(Ident.is(target) ? VarDecl.init(node) : undefined);
        declared.set(name, inits);
      }
    } else if (Assign.is(node) || Update.is(node)) {
      const target: NormNode = Assign.is(node) ? Assign.target(node) : Update.target(node);
      for (const write of assignmentWrites(target)) {
        if (Ident.is(write)) assigned.add(Ident.name(write));
      }
    } else if (FunctionLike.is(node) || node.kind === "ClassDecl") {
      for (const name of declarationLocalNames(node)) declared.set(name, [undefined]);
    }
    // A nested function's parameters and a catch binding bind too: no initializer is known.
    const bound = FunctionLike.is(node)
      ? (callParams(FunctionLike.params(node)) as readonly NormNode[])
      : Try.is(node)
        ? [Try.catchBinding(node)].filter((binding) => binding !== undefined)
        : [];
    for (const binding of bound as readonly NormNode[]) {
      const pattern = PatternParam.is(binding) ? PatternParam.pattern(binding) : binding;
      const names = Param.is(binding)
        ? [Param.name(binding)]
        : Ident.is(pattern)
          ? [Ident.name(pattern)]
          : bindingNames(pattern);
      for (const name of names) declared.set(name, [...(declared.get(name) ?? []), undefined]);
    }
    forEachRuntimeChild(node, (child) => collect(child as NormNode));
  };
  for (const param of params) collect(param);
  collect(body);
  /** Whether `name` is the realm's own global here: no binding anywhere shadows it. */
  const global = (name: string): boolean =>
    !declared.has(name) && !paramNames.has(name) && scope.global(name);
  // The calls whose value the function returns: a `return`'s value or an expression body,
  // through `await`, `&&`, `||`, `??` and a conditional's branches.
  const returnedCalls = new Set<NormNode>();
  const markReturned = (node: NormNode): void => {
    if (Await.is(node)) {
      markReturned(Await.operand(node));
    } else if (Logical.is(node)) {
      markReturned(Logical.left(node));
      markReturned(Logical.right(node));
    } else if (Cond.is(node)) {
      markReturned(Cond.consequent(node));
      markReturned(Cond.alternate(node));
    } else if (Call.is(node)) returnedCalls.add(node);
  };
  const findReturns = (node: NormNode): void => {
    if (FunctionLike.is(node)) return;
    if (Return.is(node)) {
      const value = Return.value(node);
      if (value !== undefined) markReturned(value);
    }
    forEachRuntimeChild(node, (child) => findReturns(child as NormNode));
  };
  if (Block.is(body)) findReturns(body);
  else markReturned(body);
  const returnedNames = new Set<string>();
  /**
   * Each parameter binding passed whole to a top-level function: [name, callee, argument index,
   * use of the call's value].
   */
  const passedOn: [string, string, number, (1 | 2)?][] = [];
  const passedOnNodes = new Set<NormNode>();
  /**
   * Whether `node` is a built-in array, Map or Set: a literal, `new Array/Map/Set`, a built-in
   * array method's result on one, `Object.keys/values/entries` or `Array.from/of`, or a local
   * declared once with one and never assigned.
   */
  const builtinReceiver = (node: NormNode, seen: Set<string> = new Set()): boolean => {
    if (ArrayLit.is(node)) return true;
    if (New.is(node)) {
      const callee: NormNode = New.callee(node);
      return (
        Ident.is(callee) &&
        Ident.name(callee) !== "Object" &&
        REALM_BUILTINS.has(Ident.name(callee)) &&
        global(Ident.name(callee))
      );
    }
    if (Call.is(node)) {
      const callee: NormNode = Call.callee(node);
      if (!Member.is(callee)) return false;
      const object: NormNode = Member.object(callee);
      const method = Member.name(callee);
      if (Ident.is(object) && global(Ident.name(object))) {
        if (Ident.name(object) === "Object") return ["keys", "values", "entries"].includes(method);
        if (Ident.name(object) === "Array") return ["from", "of"].includes(method);
      }
      return ARRAY_PRODUCERS.has(method) && builtinReceiver(object, seen);
    }
    if (!Ident.is(node)) return false;
    const name = Ident.name(node);
    const inits = declared.get(name);
    if (inits?.length !== 1 || assigned.has(name) || paramNames.has(name) || seen.has(name)) {
      return false;
    }
    seen.add(name);
    return inits[0] !== undefined && builtinReceiver(inits[0], seen);
  };
  /** The iteration method `call` is, and whether its receiver is known to be a built-in. */
  const iterates = (
    call: NormNodeOf<"Call">,
  ): { readonly method: string; readonly builtin: boolean } | undefined => {
    const callee: NormNode = Call.callee(call);
    if (!Member.is(callee) || !ITERATION_METHODS.has(Member.name(callee))) return undefined;
    return { method: Member.name(callee), builtin: builtinReceiver(Member.object(callee)) };
  };
  /** Whether the value of child `index` of `node` ends where no store reads it. */
  const sinks = (node: NormNode, index: number, sink: boolean, returns: boolean): boolean => {
    if (node.kind === "ExprStmt" || node.kind === "Throw" || PRIMITIVE_SINKS.has(node.kind)) {
      return true;
    }
    if (Return.is(node)) return returns;
    if (node.kind === "If" || node.kind === "While") return index === 0;
    if (node.kind === "For") return index === 1;
    if (Cond.is(node)) return index === 0 || sink;
    if (Logical.is(node) || node.kind === "Await") return sink;
    return false;
  };
  // A function literal not given to an iteration method may outlive the call: it keeps what it
  // calls (`list.push(Object.freeze(() => fn()))`, `const wrap = () => fn()`).
  const visit = (
    node: NormNode,
    outlives: boolean,
    sink: boolean,
    returns: boolean,
    iterating = false,
  ): void => {
    if (FunctionLike.is(node)) outlives = true;
    const calledIdent = (callee: NormNode): void => {
      if (!Ident.is(callee)) return;
      if (outlives) {
        if (iterating) iteratingCallees.add(callee);
        return;
      }
      callees.add(callee);
      if (!sink) resultKept.add(Ident.name(callee));
    };
    if (Call.is(node)) {
      const callee: NormNode = Call.callee(node);
      calledIdent(callee);
      if (!outlives && Ident.is(callee) && returnedCalls.has(node)) {
        returnedNames.add(Ident.name(callee));
      }
      visit(callee, outlives, false, returns, iterating);
      const iteration = outlives ? undefined : iterates(node);
      const args = Call.args(node) as readonly NormNode[];
      // A parameter passed whole, before any spread, to a top-level function or import.
      if (
        !outlives &&
        Ident.is(callee) &&
        !declared.has(Ident.name(callee)) &&
        !paramNames.has(Ident.name(callee)) &&
        scope.topLevel(Ident.name(callee))
      ) {
        for (const [index, argument] of args.entries()) {
          if (argument.kind === "Spread") break;
          if (!Ident.is(argument) || declared.has(Ident.name(argument))) continue;
          if (!paramNames.has(Ident.name(argument))) continue;
          const use = returnedCalls.has(node) ? 2 : sink ? undefined : 1;
          passedOn.push([
            Ident.name(argument),
            Ident.name(callee),
            index,
            ...(use === undefined ? [] : [use]),
          ] as [string, string, number, (1 | 2)?]);
          passedOnNodes.add(argument);
        }
      }
      for (const argument of args) {
        if (passedOnNodes.has(argument)) continue;
        if (iteration?.builtin === true && FunctionLike.is(argument)) {
          // The callback's result is the method's data, except `forEach`'s.
          visitFunction(argument, false, iteration.method === "forEach");
        } else if (iteration !== undefined && FunctionLike.is(argument)) {
          // Another receiver's method of that name may keep the callback.
          visitFunction(argument, true, false, true);
        } else visit(argument, outlives, false, returns, iterating);
      }
      return;
    }
    if (OptionalChain.is(node)) {
      if (OptionalChain.segments(node)[0]?.kind === "ChainCall")
        calledIdent(OptionalChain.base(node));
    } else if (Ident.is(node) && !targets.has(node) && !callees.has(node)) {
      if (Ident.name(node) === "arguments") usesArguments = true;
      (iteratingCallees.has(node) ? keptIterating : kept).add(Ident.name(node));
    }
    forEachRuntimeChild(node, (child, index) =>
      visit(child as NormNode, outlives, sinks(node, index, sink, returns), returns, iterating),
    );
  };
  /** A function's own children: its expression body is what it returns. */
  const visitFunction = (
    node: NormNode,
    outlives: boolean,
    returns: boolean,
    iterating = false,
  ): void => {
    if (!FunctionLike.is(node)) return;
    const body: NormNode = FunctionLike.body(node);
    forEachRuntimeChild(node, (child) =>
      visit(
        child as NormNode,
        outlives,
        child === body && !Block.is(body) && returns,
        returns,
        iterating,
      ),
    );
  };
  for (const param of params) visit(param, false, false, true);
  visit(body, false, !Block.is(body), true);
  if (usesArguments) return { indexes: [], from: 0 };
  const indexes: number[] = [];
  const iterated: number[] = [];
  const results: number[] = [];
  const returned: number[] = [];
  const via: (readonly [number, string, number, (1 | 2)?])[] = [];
  let from: number | undefined;
  params.forEach((param, index) => {
    const pattern = PatternParam.is(param) ? PatternParam.pattern(param) : undefined;
    const names = paramNamesAt[index]!;
    const rest = pattern !== undefined && RestElement.is(pattern);
    const passed = passedOn.filter(([name]) => names.includes(name));
    if (names.some((name) => kept.has(name)) || (rest && passed.length > 0)) {
      if (rest) from ??= index;
      else indexes.push(index);
      return;
    }
    if (names.some((name) => keptIterating.has(name))) {
      indexes.push(index);
      iterated.push(index);
      return;
    }
    if (names.some((name) => resultKept.has(name))) results.push(index);
    else if (names.some((name) => returnedNames.has(name))) returned.push(index);
    for (const [, callee, at, use] of passed) {
      via.push(Object.freeze(use === undefined ? [index, callee, at] : [index, callee, at, use]));
    }
  });
  return {
    indexes,
    ...(from === undefined ? {} : { from }),
    ...(results.length === 0 ? {} : { results }),
    ...(iterated.length === 0 ? {} : { iterated }),
    ...(returned.length === 0 ? {} : { returned }),
    ...(via.length === 0 ? {} : { via }),
  };
}

/** Whether an argument at `index` (or from a spread at `spreadFrom` on) may land at a kept position. */
export function keepsArgument(
  positions: StoredPositionsV1,
  index: number,
  spreadFrom?: number,
): boolean {
  if (spreadFrom !== undefined && index >= spreadFrom) {
    return positions.indexes.some((at) => at >= spreadFrom) || positions.from !== undefined;
  }
  return (
    positions.indexes.includes(index) || (positions.from !== undefined && index >= positions.from)
  );
}

/**
 * The repair for an argument kept only because a helper calls it in an iteration callback of a
 * receiver not known to be built-in ({@link StoredPositionsV1.iterated}).
 */
export function iterationHint(helper: string): string {
  return ` ('${helper}' calls it in an iteration method's callback on a value not known to be a built-in array, Map or Set, whose method may keep it; iterate with \`for (const item of items)\` there)`;
}

/** Whether a function may keep the result of calling an argument at `index`. */
export function keepsResult(
  positions: StoredPositionsV1,
  index: number,
  spreadFrom?: number,
): boolean {
  const results = positions.results ?? [];
  return spreadFrom !== undefined && index >= spreadFrom
    ? results.some((at) => at >= spreadFrom)
    : results.includes(index);
}

/** The values `fn` returns: its expression body, or each `return` outside a nested function. */
export function returnedValues(fn: NormNodeOf<"FuncDecl"> | NormNode): readonly NormNode[] {
  if (!FunctionLike.is(fn)) return [];
  const body: NormNode = FunctionLike.body(fn);
  if (!Block.is(body)) return [body];
  const returned: NormNode[] = [];
  const pending: NormNode[] = [body];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (FunctionLike.is(node)) continue;
    if (Return.is(node)) {
      const value = Return.value(node);
      if (value !== undefined) returned.push(value);
      continue;
    }
    forEachRuntimeChild(node, (child) => void pending.push(child as NormNode));
  }
  return returned;
}

function parameterNames(fn: NormNode): readonly (string | undefined)[] {
  if (!FunctionLike.is(fn)) return [];
  return callParams(FunctionLike.params(fn)).map((param: NormNode) =>
    Param.is(param) ? Param.name(param) : undefined,
  );
}

/**
 * Whether a value may be a function that makes a call: `true`, or the import locals that make it
 * one when any of them is not plain data.
 */
type StoreCallingV1 = true | readonly string[];

/** A store into module state, as {@link moduleStoreSummary} records it. */
interface StoreFactV1 {
  /** The module value written, then each top-level value it aliases: own values or import locals. */
  readonly cells: readonly string[];
  readonly text: string;
  /** A member assignment: an imported function or class is written too. */
  readonly member?: true;
  /** An import local whose built-in method the call is: no store when it holds built-in data. */
  readonly unlessBuiltin?: string;
  /** An import local whose `method` the call is: no store when that method keeps nothing in it. */
  readonly unlessHolder?: string;
  readonly method?: string;
  /** Whether a stored value may be a function that makes a call. */
  readonly calling?: StoreCallingV1;
  /** The top-level function the store is in, when a stored value names that function's bindings. */
  readonly carriedBy?: string;
}

/** A call of a top-level binding, as {@link moduleStoreSummary} records it. */
interface PassFactV1 {
  readonly callee: string;
  /** A call of a method of the callee (`s.forEach(cb)`, `h.call(o, cb)`): it may keep any argument. */
  readonly method?: true;
  /** Per argument: whether it may be a function that makes a call. */
  readonly calling: readonly (StoreCallingV1 | false)[];
  /**
   * When some argument's call may return such a function: per argument, whether it may, or the
   * import local whose function's result decides (`{ of }`).
   */
  readonly returns?: readonly (StoreCallingV1 | false | { readonly of: string })[];
  /** The top-level function the call is in, when an argument names that function's bindings. */
  readonly carriedBy?: string;
  /** The indexes of those arguments. */
  readonly carries?: readonly number[];
  /** The first spread argument: it and every later one may land at any later position. */
  readonly spreadFrom?: number;
}

/**
 * Argument positions a function may keep: each index, and every index from `from` on; and the
 * indexes whose argument it only calls but may keep the result of (`list.push(fn())`).
 */
export interface StoredPositionsV1 {
  readonly indexes: readonly number[];
  readonly from?: number;
  readonly results?: readonly number[];
  /** Kept indexes only an iteration callback of a receiver not known to be built-in calls. */
  readonly iterated?: readonly number[];
  /** Indexes only called, whose call's result the function returns (`return fn()`). */
  readonly returned?: readonly number[];
  /**
   * In a module's summary: each index passed whole to a top-level function or import, kept as
   * that callee keeps the argument (`[index, callee local, callee's index, use]`); `use` is 1 when
   * the call's own value may be kept and 2 when the function returns it, so a callee returning
   * that argument's call result keeps or returns it here.
   */
  readonly via?: readonly (readonly [number, string, number, (1 | 2)?])[];
}

/**
 * What one module stores in module state, a function of its source alone: imports stay import
 * locals, resolved by {@link combineModuleStores}. It is computed once per module source.
 */
export interface ModuleStoreSummaryV1 {
  /** Top-level values (`let`s and `const`s holding no function literal). */
  readonly values: readonly string[];
  /**
   * The methods (`holder.method`, a holder being a `const` object literal or a class) that write
   * through `this` or let it escape: a call of one through a module value may store in it.
   */
  readonly thisKeeping?: readonly string[];
  /** Top-level `const`s that are `new` instances of a class of the module, with the class. */
  readonly instances?: readonly (readonly [name: string, ofClass: string])[];
  /**
   * Top-level functions and holder methods (`holder.method`), with the argument positions each may
   * keep and whether what it returns may be a function that makes a call.
   */
  readonly functions: readonly (readonly [
    name: string,
    positions: StoredPositionsV1,
    returns: StoreCallingV1 | false,
  ])[];
  /** Top-level values initialized from another module value (`const H = CFG.hooks`), with its root. */
  readonly aliases: readonly (readonly [name: string, root: string])[];
  readonly stores: readonly StoreFactV1[];
  readonly passes: readonly PassFactV1[];
  /** Each `let`: whether its initializer may be a function that makes a call, and whether it is rewritten and called. */
  readonly lets: readonly (readonly [
    name: string,
    calling: StoreCallingV1 | false,
    rewrittenAndCalled: boolean,
  ])[];
}

const STORE_SUMMARIES = new WeakMap<NormNode, ModuleStoreSummaryV1>();

/** {@link ModuleStoreSummaryV1} of `module`, once per module node. */
export function moduleStoreSummary(module: NormNode): ModuleStoreSummaryV1 {
  const known = STORE_SUMMARIES.get(module);
  if (known !== undefined) return known;
  const functionNames = new Map<NormNode, string>();
  const functions = new Map<string, NormNode>();
  const values = new Map<string, NormNode | undefined>();
  const lets = new Set<string>();
  /**
   * Top-level classes and `const` object literals with methods: a store in a method counts as the
   * holder's, and a call of a method of the holder or of a local instance of it passes to it.
   */
  const holders = new Set<string>();
  for (const statement of moduleStatements(module)) {
    if (FunctionLike.is(statement)) {
      for (const name of declarationLocalNames(statement)) {
        functions.set(name, statement);
        functionNames.set(statement, name);
      }
    }
    if (statement.kind === "ClassDecl") {
      for (const name of declarationLocalNames(statement)) {
        holders.add(name);
        functionNames.set(statement, name);
      }
    }
    // An enum is an ordinary object of primitives: code may store in it as in a `const` object.
    if (EnumDecl.is(statement)) values.set(EnumDecl.name(statement), undefined);
    if (!VarDecl.is(statement)) continue;
    const init = VarDecl.init(statement);
    const isLet = VarDecl.declKind(statement) === "let";
    for (const name of declarationLocalNames(statement)) {
      if (isLet) lets.add(name);
      if (!isLet && init !== undefined && FunctionLike.is(init)) {
        functions.set(name, init);
        functionNames.set(init, name);
      } else values.set(name, init);
      if (!isLet && init !== undefined && ObjectLit.is(init) && containsFunction(init)) {
        holders.add(name);
        functionNames.set(init, name);
      }
    }
  }
  const imports = new Set(
    [...(moduleImportLocalsOf(module) ?? [])].filter(
      (local) => !values.has(local) && !functions.has(local),
    ),
  );
  const cells = new Map(values);
  for (const local of imports) cells.set(local, undefined);
  type Shadowed = (name: string) => boolean;
  const atModuleScope: Shadowed = () => false;

  const visiting = new Set<string>();
  /** Whether `node`'s value is visibly a function that makes a call; `named` collects imports that would make it one. */
  const isCallingFunction = (node: NormNode, shadowed: Shadowed, named: Set<string>): boolean => {
    if (FunctionLike.is(node)) return containsCall(node);
    if (Ident.is(node)) {
      const name = Ident.name(node);
      if (shadowed(name)) return false;
      if (imports.has(name)) {
        named.add(name);
        return false;
      }
      const body = functions.get(name);
      if (body !== undefined) return containsCall(body);
      const value = values.get(name);
      if (value === undefined || visiting.has(name)) return false;
      visiting.add(name);
      const held = isCallingFunction(value, atModuleScope, named);
      visiting.delete(name);
      return held;
    }
    if (Cond.is(node)) {
      return (
        isCallingFunction(Cond.consequent(node), shadowed, named) ||
        isCallingFunction(Cond.alternate(node), shadowed, named)
      );
    }
    if (Logical.is(node)) {
      return (
        isCallingFunction(Logical.left(node), shadowed, named) ||
        isCallingFunction(Logical.right(node), shadowed, named)
      );
    }
    if (ArrayLit.is(node) || ObjectLit.is(node) || Prop.is(node)) {
      let found = false;
      forEachRuntimeChild(node, (child) => {
        found ||= isCallingFunction(child as NormNode, shadowed, named);
      });
      return found;
    }
    if (!Call.is(node)) return false;
    const callee: NormNode = Call.callee(node);
    if (Member.is(callee)) {
      return (
        Member.name(callee) === "bind" && isCallingFunction(Member.object(callee), shadowed, named)
      );
    }
    if (!Ident.is(callee) || shadowed(Ident.name(callee))) return false;
    const target = functions.get(Ident.name(callee));
    if (target === undefined) return false;
    const params = parameterNames(target);
    return returnedValues(target).some((returned) => {
      if (FunctionLike.is(returned)) return containsCall(returned);
      if (!Ident.is(returned)) return false;
      const index = params.indexOf(Ident.name(returned));
      const argument = index < 0 ? undefined : Call.args(node)[index];
      return argument !== undefined && isCallingFunction(argument, shadowed, named);
    });
  };
  const callingOf = (nodes: readonly NormNode[], shadowed: Shadowed): StoreCallingV1 | false => {
    const named = new Set<string>();
    if (nodes.some((node) => isCallingFunction(node, shadowed, named))) return true;
    return named.size === 0 ? false : Object.freeze([...named].sort());
  };
  const helperOf = (ancestors: readonly NormNode[]): string | undefined => {
    const helper = [...ancestors].reverse().find((ancestor) => functionNames.has(ancestor));
    return helper === undefined ? undefined : functionNames.get(helper);
  };

  // `Array`, `Map`, `Set` or `Object` is the realm's own only when no binding anywhere names it.
  const shadowed = new Set<string>();
  walkLexicalScopes(module, (node, bound) => {
    if (Ident.is(node) && REALM_BUILTINS.has(Ident.name(node)) && bound(Ident.name(node))) {
      shadowed.add(Ident.name(node));
    }
  });
  const topLevel = (name: string): boolean =>
    cells.has(name) || functions.has(name) || holders.has(name);
  const scope: PositionScope = {
    topLevel,
    global: (name) => !shadowed.has(name) && !topLevel(name),
  };
  // Each holder's methods, by the holder's name: a `const` object literal's own, or a class's, which
  // its `new` instances share.
  const methodTables = new Map<string, ReadonlyMap<string, NormNode>>();
  const instanceClass = new Map<string, string>();
  for (const statement of moduleStatements(module)) {
    if (statement.kind !== "ClassDecl") continue;
    for (const name of declarationLocalNames(statement))
      methodTables.set(name, methodsOf(statement));
  }
  const classNames = new Set(methodTables.keys());
  for (const [name, init] of values) {
    if (lets.has(name) || init === undefined) continue;
    if (ObjectLit.is(init) && containsFunction(init)) methodTables.set(name, methodsOf(init));
    const made = New.is(init) ? New.callee(init) : undefined;
    if (made !== undefined && Ident.is(made) && classNames.has(Ident.name(made))) {
      instanceClass.set(name, Ident.name(made));
    }
  }
  const methodPositions = new Map<string, StoredPositionsV1>();
  const thisUses = new Map<string, ReturnType<typeof thisUseOf>>();
  for (const [holder, methods] of methodTables) {
    for (const [method, fn] of methods) {
      const name = `${holder}.${method}`;
      functionNames.set(fn, name);
      methodPositions.set(name, keptPositions(fn, scope));
      thisUses.set(name, thisUseOf(fn));
    }
  }
  // Least fixpoint: a method keeps arguments in its holder when it writes through `this`, lets it
  // escape, or calls a method of it that does or that the holder lacks.
  const thisKeeping = new Set([...thisUses].filter(([, use]) => use.writes).map(([name]) => name));
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, use] of thisUses) {
      if (thisKeeping.has(name)) continue;
      const holder = name.slice(0, name.indexOf("."));
      const methods = methodTables.get(holder)!;
      if ([...use.calls].some((m) => !methods.has(m) || thisKeeping.has(`${holder}.${m}`))) {
        thisKeeping.add(name);
        changed = true;
      }
    }
  }
  /**
   * What a call of `method` through the own module value `value` may keep in it: every argument
   * (undefined) unless the value is a holder; for a holder, nothing (`false`) unless the method
   * keeps arguments in it, then the positions it keeps, or every one when it has no such method.
   */
  const holderKeeps = (
    value: string,
    method: string | undefined,
  ): StoredPositionsV1 | false | undefined => {
    const holder = instanceClass.get(value) ?? (methodTables.has(value) ? value : undefined);
    if (holder === undefined) return undefined;
    if (method === undefined || !methodTables.get(holder)!.has(method)) return KEEPS_EVERY_POSITION;
    const name = `${holder}.${method}`;
    return thisKeeping.has(name) ? methodPositions.get(name)! : false;
  };
  const stores: StoreFactV1[] = [];
  const rewritten = new Set<string>();
  forEachModuleStore(module, cells, lets, holderKeeps, (store) => {
    if (store.rewrittenLet !== undefined) rewritten.add(store.rewrittenLet.name);
    const calling = callingOf(store.values, store.shadowed);
    const helper = helperOf(store.ancestors);
    const carriedBy =
      helper !== undefined &&
      store.rewrittenLet?.primitive !== true &&
      store.values.some((value) => mentionsLocal(value, store.shadowed))
        ? helper
        : undefined;
    if (calling === false && carriedBy === undefined) return;
    stores.push(
      Object.freeze({
        cells: Object.freeze([...store.cells]),
        text: store.text,
        ...(store.member === undefined ? {} : { member: true as const }),
        ...(store.unlessBuiltin === undefined ? {} : { unlessBuiltin: store.unlessBuiltin }),
        ...(store.unlessHolder === undefined
          ? {}
          : {
              unlessHolder: store.unlessHolder,
              ...(store.method === undefined ? {} : { method: store.method }),
            }),
        ...(calling === false ? {} : { calling }),
        ...(carriedBy === undefined ? {} : { carriedBy }),
      }),
    );
  });
  const passes: PassFactV1[] = [];
  const called = new Set<string>();
  // A local declared once as an instance of a holder or an import (`const s = new S()`), and
  // never assigned.
  const instances = new Map<string, string | undefined>();
  /** The holder or import a `new` expression constructs. */
  const instanceOf = (init: NormNode | undefined): string | undefined => {
    const callee = init !== undefined && New.is(init) ? New.callee(init) : undefined;
    return callee !== undefined &&
      Ident.is(callee) &&
      (holders.has(Ident.name(callee)) || imports.has(Ident.name(callee)))
      ? Ident.name(callee)
      : undefined;
  };
  walkLexicalScopes(module, (node, _bound, _top, ancestors) => {
    if (ancestors.length <= 1) return;
    if (Assign.is(node)) {
      for (const write of assignmentWrites(Assign.target(node))) {
        if (Ident.is(write)) instances.set(Ident.name(write), undefined);
      }
      return;
    }
    if (!VarDecl.is(node)) return;
    const of = instanceOf(VarDecl.init(node));
    for (const name of declarationLocalNames(node)) {
      instances.set(name, instances.has(name) ? undefined : of);
    }
  });
  walkLexicalScopes(module, (node, _bound, _top, ancestors, boundBelowRoot) => {
    let target: string | undefined;
    let method = false;
    if (New.is(node)) {
      const callee: NormNode = New.callee(node);
      if (Ident.is(callee) && !boundBelowRoot(Ident.name(callee))) target = Ident.name(callee);
    } else if (Call.is(node)) {
      const callee: NormNode = Call.callee(node);
      if (Ident.is(callee)) {
        if (boundBelowRoot(Ident.name(callee))) return;
        target = Ident.name(callee);
        called.add(target);
      } else if (Member.is(callee)) {
        // A method of a holder, an import, or an instance of one; of its own holder through `this`.
        const receiver: NormNode = Member.object(callee);
        method = true;
        if (This.is(receiver)) {
          const helper = helperOf(ancestors);
          const dot = helper?.indexOf(".") ?? -1;
          target = dot < 0 ? undefined : helper!.slice(0, dot);
        } else if (Ident.is(receiver)) {
          const object = Ident.name(receiver);
          target = boundBelowRoot(object)
            ? instances.get(object)
            : holders.has(object) || imports.has(object)
              ? (instanceClass.get(object) ?? object)
              : instanceOf(values.get(object));
        } else return;
        // A method the holder has, or one of an import, which the stores of all modules resolve.
        const name = Member.name(callee);
        if (
          target !== undefined &&
          (methodTables.get(target)?.has(name) === true || imports.has(target))
        ) {
          target = `${target}.${name}`;
          method = false;
        }
      }
    }
    if (target === undefined) return;
    const args = (
      New.is(node) ? New.args(node) : Call.args(node as NormNodeOf<"Call">)
    ) as readonly NormNode[];
    const calling = args.map((argument) => callingOf([argument], boundBelowRoot));
    const returns = args.map((argument): StoreCallingV1 | false | { readonly of: string } => {
      if (FunctionLike.is(argument)) return callingOf(returnedValues(argument), boundBelowRoot);
      if (!Ident.is(argument) || boundBelowRoot(Ident.name(argument))) return false;
      const name = Ident.name(argument);
      if (imports.has(name)) return Object.freeze({ of: name });
      const body = functions.get(name);
      return body === undefined ? false : callingOf(returnedValues(body), atModuleScope);
    });
    const returning = returns.some((entry) => entry !== false);
    const helper = helperOf(ancestors);
    const carries =
      helper === undefined
        ? []
        : args.flatMap((argument, index) =>
            mentionsLocal(argument, boundBelowRoot) ? [index] : [],
          );
    if (!calling.some((entry) => entry !== false) && carries.length === 0 && !returning) return;
    const spreadFrom = args.findIndex((argument) => argument.kind === "Spread");
    passes.push(
      Object.freeze({
        callee: target,
        ...(method ? { method: true as const } : {}),
        calling: Object.freeze(calling),
        ...(returning ? { returns: Object.freeze(returns) } : {}),
        ...(carries.length === 0 ? {} : { carriedBy: helper!, carries: Object.freeze(carries) }),
        ...(spreadFrom < 0 ? {} : { spreadFrom }),
      }),
    );
  });
  const aliases = [...values].flatMap(([name, init]) => {
    const root = init === undefined ? undefined : reachRoot(init);
    return root === undefined || root === name || !cells.has(root)
      ? []
      : [Object.freeze([name, root] as const)];
  });
  const summary: ModuleStoreSummaryV1 = Object.freeze({
    values: Object.freeze([...values.keys()]),
    ...(thisKeeping.size === 0 ? {} : { thisKeeping: Object.freeze([...thisKeeping].sort()) }),
    ...(instanceClass.size === 0
      ? {}
      : { instances: Object.freeze([...instanceClass].map((entry) => Object.freeze(entry))) }),
    aliases: Object.freeze(aliases),
    functions: Object.freeze([
      ...[...functions].map(([name, fn]) =>
        Object.freeze([
          name,
          keptPositions(fn, scope),
          callingOf(returnedValues(fn), atModuleScope),
        ] as const),
      ),
      ...[...methodTables].flatMap(([holder, methods]) =>
        [...methods].map(([method, fn]) =>
          Object.freeze([
            `${holder}.${method}`,
            methodPositions.get(`${holder}.${method}`)!,
            callingOf(returnedValues(fn), atModuleScope),
          ] as const),
        ),
      ),
      // A method a holder lacks may keep any argument.
      ...[...holders].map((name) => Object.freeze([name, KEEPS_EVERY_POSITION, false] as const)),
    ]),
    stores: Object.freeze(stores),
    passes: Object.freeze(passes),
    lets: Object.freeze(
      [...lets].map((name) => {
        const init = values.get(name);
        return Object.freeze([
          name,
          init === undefined ? false : callingOf([init], atModuleScope),
          rewritten.has(name) && called.has(name),
        ] as const);
      }),
    ),
  });
  STORE_SUMMARIES.set(module, summary);
  return summary;
}

/** A module for {@link combineModuleStores}: its summary and how its import locals resolve. */
export interface StoreModuleV1 {
  readonly path: string;
  readonly summary: ModuleStoreSummaryV1;
  /** The project declaration an import local names: its module path and local name there. */
  readonly target: (local: string) => { readonly path: string; readonly name: string } | undefined;
  /** Whether an import local names a module value (a `let`, or a `const` holding no function). */
  readonly isValue: (local: string) => boolean;
  /** Whether an import local counts as a function that makes a call (it is not plain data). */
  readonly isCallable: (local: string) => boolean;
  /** Whether an import local holds only built-in data (plain data or a built-in collection). */
  readonly isBuiltin: (local: string) => boolean;
}

/** A module value a function may store its arguments in: the cell and its module's path. */
interface StoredParameter {
  readonly cell: string;
  readonly path: string;
}

/** What a function may keep in module state: the module values, and the arguments it keeps there. */
export interface StoredParametersV1 {
  readonly cells: readonly StoredParameter[];
  readonly positions: StoredPositionsV1;
}

/** A module value some module clearly stores a function in. */
interface UnfollowableStoreV1 {
  readonly path: string;
  readonly cell: string;
  readonly store: string;
  /** The module whose code stores it. */
  readonly from: string;
}

/** {@link combineModuleStores}' result, plain data a caller retains and a restart restores. */
export interface CombinedStoresDataV1 {
  /** Each module value some module clearly stores a function a route cannot follow in, first store first. */
  readonly unfollowable: readonly UnfollowableStoreV1[];
  /** What each function that may store keeps, by its module path and name. */
  readonly stored: readonly (readonly [path: string, name: string, kept: StoredParametersV1])[];
  /** The positions of each function that passes a parameter on, resolved across modules. */
  readonly passedOn?: readonly (readonly [path: string, name: string, StoredPositionsV1])[];
}

export interface ProjectStoresV1 {
  readonly unfollowable: readonly UnfollowableStoreV1[];
  /**
   * The function a local of `path` names: what it may keep in module state (`cells`, empty when
   * nothing) and the argument positions it may keep; undefined when it names no project function.
   */
  readonly storedParameters: (path: string, local: string) => StoredParametersV1 | undefined;
}

/**
 * {@link ProjectStoresV1} over combined data; `functionOf` names the function a local names, and
 * `summaryOf` gives a module's summary.
 */
export function projectStoresOf(
  data: CombinedStoresDataV1,
  functionOf: (
    path: string,
    local: string,
  ) => { readonly path: string; readonly name: string } | undefined,
  summaryOf: (path: string) => ModuleStoreSummaryV1 | undefined,
): ProjectStoresV1 {
  const byKey = new Map(data.stored.map(([path, name, kept]) => [`${path}\0${name}`, kept]));
  const positions = new Map<string, StoredPositionsV1>(
    (data.passedOn ?? []).map(([path, name, at]) => [`${path}\0${name}`, at]),
  );
  const summaryPositions = new Map<string, ReadonlyMap<string, StoredPositionsV1>>();
  return {
    unfollowable: data.unfollowable,
    storedParameters: (path, local) => {
      const fn = functionOf(path, local);
      if (fn === undefined) return undefined;
      const key = `${fn.path}\0${fn.name}`;
      const stored = byKey.get(key);
      if (stored !== undefined) return stored;
      let own = summaryPositions.get(fn.path);
      if (own === undefined) {
        own = new Map(
          (summaryOf(fn.path)?.functions ?? []).map(([name, at]) => [name, at] as const),
        );
        summaryPositions.set(fn.path, own);
      }
      const at = positions.get(key) ?? own.get(fn.name);
      return at === undefined ? undefined : { cells: [], positions: at };
    },
  };
}

/**
 * The project's stores, combined from each module's {@link ModuleStoreSummaryV1}.
 *
 * Stored parameters: a function that may store at all keeps every argument at a position its
 * summary keeps (`keptPositions`). It may store when it, or a function nested in it, stores a value
 * naming its own bindings, `this` or `arguments` (a `let` rewritten with a primitive expression
 * aside), or passes such a value, at a kept position, to a function of any module that may store.
 *
 * Unfollowable values: a function that makes a call (or a non-plain import) given to a store
 * (`m.set("h", () => act())`, `o.h = act`), or at a kept position of a function that stores
 * (`add(() => act())`), or held by a `let`; and a `let` that is rewritten and called. A call's
 * result counts as a function only when the callee visibly returns one. The check is syntactic and
 * misses forms; BACKLOG #1355 lists them.
 */
export function combineModuleStores(modules: readonly StoreModuleV1[]): CombinedStoresDataV1 {
  const key = (path: string, name: string): string => `${path}\0${name}`;
  const ownValues = new Map(modules.map((module) => [module.path, new Set(module.summary.values)]));
  const positionsByKey = new Map<string, StoredPositionsV1>();
  const returnsByKey = new Map<
    string,
    { readonly module: StoreModuleV1; readonly returns: StoreCallingV1 | false }
  >();
  for (const module of modules) {
    for (const [name, positions, returns] of module.summary.functions) {
      positionsByKey.set(key(module.path, name), positions);
      returnsByKey.set(key(module.path, name), { module, returns });
    }
  }
  /** The module value a store into `cell` of `module` fills; a member store fills any import too. */
  const origin = (
    module: StoreModuleV1,
    cell: string,
    member: boolean,
  ): { readonly path: string; readonly name: string } | undefined => {
    if (ownValues.get(module.path)!.has(cell)) return { path: module.path, name: cell };
    if (!member && !module.isValue(cell)) return undefined;
    return module.target(cell);
  };
  const aliasByKey = new Map<string, { readonly module: StoreModuleV1; readonly root: string }>();
  for (const module of modules) {
    for (const [name, root] of module.summary.aliases) {
      aliasByKey.set(key(module.path, name), { module, root });
    }
  }
  /** The module values a store into `cell` of `module` fills: its origin, then what that aliases. */
  const originsOf = (
    module: StoreModuleV1,
    cell: string,
    member: boolean,
  ): { readonly path: string; readonly name: string }[] => {
    const chain: { readonly path: string; readonly name: string }[] = [];
    const seen = new Set<string>();
    for (let at = origin(module, cell, member); at !== undefined;) {
      const atKey = key(at.path, at.name);
      if (seen.has(atKey)) break;
      seen.add(atKey);
      chain.push(at);
      const alias = aliasByKey.get(atKey);
      at = alias === undefined ? undefined : origin(alias.module, alias.root, false);
    }
    return chain;
  };
  /** The function a local of `module` names, own or imported. */
  const functionKey = (module: StoreModuleV1, local: string): string | undefined => {
    const own = key(module.path, local);
    if (positionsByKey.has(own)) return own;
    const target = module.target(local);
    return target === undefined ? undefined : key(target.path, target.name);
  };
  const instanceByKey = new Map<string, string>();
  for (const module of modules) {
    for (const [name, ofClass] of module.summary.instances ?? []) {
      instanceByKey.set(key(module.path, name), ofClass);
    }
  }
  /**
   * The function a pass's callee names (`run`, `api.get`) and whether it may keep every argument:
   * a method of an import is the target holder's method, or else may keep any argument.
   */
  const calleeOf = (
    module: StoreModuleV1,
    callee: string,
    method: boolean,
  ): { readonly key: string; readonly every: boolean } | undefined => {
    const dot = callee.indexOf(".");
    const own = key(module.path, callee);
    if (dot < 0 || positionsByKey.has(own)) {
      const fn = dot < 0 ? functionKey(module, callee) : own;
      return fn === undefined ? undefined : { key: fn, every: method };
    }
    const target = module.target(callee.slice(0, dot));
    if (target === undefined) return undefined;
    const holder = instanceByKey.get(key(target.path, target.name)) ?? target.name;
    const exact = key(target.path, `${holder}.${callee.slice(dot + 1)}`);
    if (positionsByKey.has(exact)) return { key: exact, every: false };
    const whole = key(target.path, holder);
    return positionsByKey.has(whole) ? { key: whole, every: true } : undefined;
  };
  // A parameter passed on whole (`run(fn)`) is kept as its callee keeps that argument: least
  // fixpoint from each summary's own positions; an unresolved callee keeps it.
  const passing: { readonly key: string; readonly module: StoreModuleV1 }[] = [];
  for (const module of modules) {
    for (const [name, positions] of module.summary.functions) {
      if (positions.via !== undefined) passing.push({ key: key(module.path, name), module });
    }
  }
  for (let changed = passing.length > 0; changed;) {
    changed = false;
    for (const { key: at, module } of passing) {
      const positions = positionsByKey.get(at)!;
      const indexes = new Set(positions.indexes);
      const results = new Set(positions.results);
      const returned = new Set(positions.returned);
      for (const [index, callee, argument, use] of positions.via!) {
        if (keepsArgument(positions, index)) continue;
        const target = functionKey(module, callee);
        const kept = target === undefined ? undefined : positionsByKey.get(target);
        if (kept === undefined || keepsArgument(kept, argument)) indexes.add(index);
        else if (keepsResult(kept, argument)) results.add(index);
        else if (use !== undefined && kept.returned?.includes(argument) === true) {
          (use === 1 ? results : returned).add(index);
        }
      }
      if (
        indexes.size === positions.indexes.length &&
        results.size === (positions.results?.length ?? 0) &&
        returned.size === (positions.returned?.length ?? 0)
      ) {
        continue;
      }
      changed = true;
      const sorted = (set: Set<number>): number[] => [...set].sort((a, b) => a - b);
      positionsByKey.set(at, {
        ...positions,
        indexes: sorted(indexes),
        ...(results.size === 0 ? {} : { results: sorted(results) }),
        ...(returned.size === 0 ? {} : { returned: sorted(returned) }),
      });
    }
  }
  const isCalling = (module: StoreModuleV1, calling: StoreCallingV1 | false | undefined): boolean =>
    calling === true ||
    (Array.isArray(calling) && calling.some((local) => module.isCallable(local)));
  /** Whether calling an argument may return a function that makes a call. */
  const returnsCalling = (
    module: StoreModuleV1,
    returns: StoreCallingV1 | false | { readonly of: string },
  ): boolean => {
    if (returns === false || returns === true || Array.isArray(returns)) {
      return isCalling(module, returns as StoreCallingV1 | false);
    }
    const { of } = returns as { readonly of: string };
    const fn = functionKey(module, of);
    const known = fn === undefined ? undefined : returnsByKey.get(fn);
    // What an import that is no project function returns is unknown.
    return known === undefined ? module.isCallable(of) : isCalling(known.module, known.returns);
  };
  const thisKeepingByPath = new Map(
    modules.map((module) => [module.path, new Set(module.summary.thisKeeping)] as const),
  );
  // A call through an imported holder stores in it only by a method that keeps arguments there.
  const exempt = (module: StoreModuleV1, store: StoreFactV1): boolean => {
    if (store.unlessBuiltin !== undefined && module.isBuiltin(store.unlessBuiltin)) return true;
    if (store.unlessHolder === undefined || store.method === undefined) return false;
    const target = module.target(store.unlessHolder);
    if (target === undefined) return false;
    const holder = instanceByKey.get(key(target.path, target.name)) ?? target.name;
    const name = `${holder}.${store.method}`;
    return (
      positionsByKey.has(key(target.path, name)) &&
      thisKeepingByPath.get(target.path)?.has(name) !== true
    );
  };

  const stored = new Map<string, Map<string, StoredParameter>>();
  // What a holder's method stores, its holder stores too: a call of a method it lacks may run any.
  const add = (fn: string, cell: StoredParameter): boolean => {
    const entry = stored.get(fn) ?? new Map<string, StoredParameter>();
    stored.set(fn, entry);
    const cellKey = key(cell.path, cell.cell);
    if (entry.has(cellKey)) return false;
    entry.set(cellKey, cell);
    const dot = fn.indexOf(".", fn.indexOf("\0"));
    if (dot >= 0) add(fn.slice(0, dot), cell);
    return true;
  };
  const forwards: {
    readonly from: string;
    readonly to: string;
    readonly method: boolean;
    readonly carries: readonly number[];
    readonly spreadFrom?: number;
  }[] = [];
  for (const module of modules) {
    for (const store of module.summary.stores) {
      if (store.carriedBy === undefined || exempt(module, store)) continue;
      for (const cell of store.cells) {
        for (const at of originsOf(module, cell, false)) {
          add(key(module.path, store.carriedBy), { cell: at.name, path: at.path });
        }
      }
    }
    for (const pass of module.summary.passes) {
      if (pass.carriedBy === undefined) continue;
      const to = calleeOf(module, pass.callee, pass.method === true);
      if (to === undefined) continue;
      forwards.push({
        from: key(module.path, pass.carriedBy),
        to: to.key,
        method: to.every,
        carries: pass.carries ?? [],
        ...(pass.spreadFrom === undefined ? {} : { spreadFrom: pass.spreadFrom }),
      });
    }
  }
  // A function passing something on, at a kept position, to a function that may store may store.
  for (let changed = true; changed;) {
    changed = false;
    for (const { from, to, method, carries, spreadFrom } of forwards) {
      const cells = stored.get(to);
      const positions = method ? KEEPS_EVERY_POSITION : positionsByKey.get(to);
      if (cells === undefined || positions === undefined) continue;
      const forwarded = carries.some(
        (index) =>
          keepsArgument(positions, index, spreadFrom) || keepsResult(positions, index, spreadFrom),
      );
      if (!forwarded) continue;
      for (const cell of cells.values()) changed = add(from, cell) || changed;
    }
  }
  const storedParametersOfKey = (fn: string | undefined): StoredParametersV1 | undefined => {
    if (fn === undefined) return undefined;
    const cells = stored.get(fn);
    const positions = positionsByKey.get(fn);
    if (cells === undefined || cells.size === 0 || positions === undefined) return undefined;
    return { cells: [...cells.values()], positions };
  };

  const unfollowable: UnfollowableStoreV1[] = [];
  const noted = new Map<string, number>();
  const note = (
    at: { readonly path: string; readonly name: string },
    store: string,
    from: string,
    replace = false,
  ): void => {
    const cellKey = key(at.path, at.name);
    const entry = { path: at.path, cell: at.name, store, from };
    const index = noted.get(cellKey);
    if (index === undefined) {
      noted.set(cellKey, unfollowable.length);
      unfollowable.push(entry);
    } else if (replace) unfollowable[index] = entry;
  };
  for (const module of modules) {
    for (const store of module.summary.stores) {
      if (!isCalling(module, store.calling) || exempt(module, store)) continue;
      for (const cell of store.cells) {
        for (const at of originsOf(module, cell, store.member === true)) {
          note(at, store.text, module.path);
        }
      }
    }
    for (const pass of module.summary.passes) {
      const to = calleeOf(module, pass.callee, pass.method === true);
      const found = storedParametersOfKey(to?.key);
      if (found === undefined) continue;
      const callee = to!.every ? { ...found, positions: KEEPS_EVERY_POSITION } : found;
      const passed = pass.calling.findIndex(
        (calling, index) =>
          isCalling(module, calling) && keepsArgument(callee.positions, index, pass.spreadFrom),
      );
      const passes =
        passed >= 0 ||
        (pass.returns ?? []).some(
          (returns, index) =>
            keepsResult(callee.positions, index, pass.spreadFrom) &&
            returnsCalling(module, returns),
        );
      if (!passes) continue;
      const hint =
        callee.positions.iterated?.includes(passed) === true ? iterationHint(pass.callee) : "";
      for (const { cell, path } of callee.cells) {
        note(
          { path, name: cell },
          `${pass.callee}(…) stores a function in ${cell}${hint}`,
          module.path,
        );
      }
    }
    for (const [name, calling, rewrittenAndCalled] of module.summary.lets) {
      const at = { path: module.path, name };
      if (isCalling(module, calling)) note(at, `let ${name} holds a function`, module.path, true);
      else if (rewrittenAndCalled) note(at, `let ${name} is reassigned and called`, module.path);
    }
  }
  const kept: (readonly [string, string, StoredParametersV1])[] = [];
  for (const fn of [...stored.keys()].sort()) {
    const parameters = storedParametersOfKey(fn);
    if (parameters === undefined) continue;
    const at = fn.indexOf("\0");
    kept.push([fn.slice(0, at), fn.slice(at + 1), parameters]);
  }
  const passedOn = passing.map(({ key: at }) => {
    const split = at.indexOf("\0");
    return [at.slice(0, split), at.slice(split + 1), positionsByKey.get(at)!] as const;
  });
  return { unfollowable, stored: kept, ...(passedOn.length === 0 ? {} : { passedOn }) };
}

/** A single module's stores, its imports resolved by `isCallable` alone (tests, linked units). */
function singleModuleStores(
  module: NormNode,
  isCallable: (local: string) => boolean = () => false,
): ProjectStoresV1 {
  const summary = moduleStoreSummary(module);
  const own = new Set(summary.functions.map(([name]) => name));
  return projectStoresOf(
    combineModuleStores([
      {
        path: "",
        summary,
        target: () => undefined,
        isValue: () => false,
        isCallable,
        isBuiltin: () => false,
      },
    ]),
    (_path, local) => (own.has(local) ? { path: "", name: local } : undefined),
    () => summary,
  );
}

/**
 * The module values of `module` that clearly hold a function a route cannot follow, each with the
 * store that shows it ({@link combineModuleStores}), `importedCallables` counting as such functions.
 */
export function moduleValueStores(
  module: NormNode,
  importedCallables: ReadonlySet<string>,
): { readonly unfollowable: ReadonlyMap<string, string> } {
  return {
    unfollowable: new Map(
      singleModuleStores(module, (local) => importedCallables.has(local)).unfollowable.map(
        (entry) => [entry.cell, entry.store] as const,
      ),
    ),
  };
}

/**
 * Built-in methods that read their receiver and keep no argument in it. Any other method called on
 * a module-held value may store its arguments there (`set`, `add`, `splice`, `unshift`, …).
 */
export const NON_STORING_METHODS: ReadonlySet<string> = new Set([
  "at",
  "concat",
  "entries",
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flat",
  "flatMap",
  "forEach",
  "get",
  "has",
  "hasOwnProperty",
  "includes",
  "indexOf",
  "isPrototypeOf",
  "join",
  "keys",
  "lastIndexOf",
  "map",
  "propertyIsEnumerable",
  "reduce",
  "reduceRight",
  "slice",
  "some",
  "sort",
  "toLocaleString",
  "toReversed",
  "toSorted",
  "toSpliced",
  "toString",
  "valueOf",
  "values",
  "with",
]);

/** {@link NON_STORING_METHODS} that return a fresh array rather than their receiver or a part of it. */
const COPYING_ARRAY_METHODS: ReadonlySet<string> = new Set([
  "concat",
  "filter",
  "flat",
  "flatMap",
  "map",
  "slice",
  "toReversed",
  "toSorted",
  "toSpliced",
  "with",
]);

/** What each function of `module`, read alone (imports unresolved), may keep in module state. */
export function storedParameters(
  module: NormNode,
): (local: string) => StoredParametersV1 | undefined {
  const stores = singleModuleStores(module);
  return (local) => stores.storedParameters("", local);
}

/**
 * How a reader in another module is charged for a top-level `const`:
 * - `plain`: data that holds no function; reading it charges nothing.
 * - `function`: an arrow or function expression; a call or a use as a value reaches its row.
 * - `value`: anything else (a record of functions, `[helper]`, `c ? helper : null`, a call's
 *   result); any read reaches its row, which charges what code holding the value can run.
 */
export type ModuleConstKind = "plain" | "function" | "value";

/** Expressions that build data from their operands without running authored code. */
const DATA_KINDS: ReadonlySet<string> = new Set([
  "Missing",
  "StrLit",
  "NumLit",
  "BoolLit",
  "NullLit",
  "TemplateLit",
  "Unary",
  "Binary",
  "Logical",
  "Cond",
  "ArrayLit",
  "ObjectLit",
  "Prop",
  "ComputedProp",
  "Spread",
  "Member",
  "Index",
  "AsExpr",
  "NonNull",
]);

/** Globals that name primitive values. A top-level binding of the name resolves first. */
const PRIMITIVE_GLOBALS: ReadonlySet<string> = new Set(["undefined", "NaN", "Infinity"]);

/**
 * Classifies top-level `const` declarations across modules. `resolve(site, name)` resolves a name a
 * declaration's initializer references, in that declaration's module: another top-level `const`
 * (in any module), `"other"` for any other binding, or `undefined` when nothing binds it. A `const`
 * is plain when its initializer builds data only from literals and plain `const`s; a cycle is not
 * plain.
 */
export function moduleConstClassifier<Site>(
  declarationOf: (site: Site) => NormNode,
  resolve: (site: Site, name: string) => Site | "other" | undefined,
): (site: Site) => ModuleConstKind {
  const known = new Map<Site, ModuleConstKind>();
  const visiting = new Set<Site>();
  const isPlain = (site: Site, node: NormNode): boolean => {
    if (Ident.is(node)) {
      const name = Ident.name(node);
      const target = resolve(site, name);
      if (target === undefined) return PRIMITIVE_GLOBALS.has(name);
      return target !== "other" && classify(target) === "plain";
    }
    if (!DATA_KINDS.has(node.kind)) return false;
    let plain = true;
    forEachRuntimeChild(node, (child) => {
      plain &&= isPlain(site, child as NormNode);
    });
    return plain;
  };
  const classify = (site: Site): ModuleConstKind => {
    const cached = known.get(site);
    if (cached !== undefined) return cached;
    if (visiting.has(site)) return "value";
    const declaration = declarationOf(site);
    // An enum's members are primitives, as a `const` object of literals; a store in it is the
    // store analysis's, as for that object.
    if (EnumDecl.is(declaration)) return "plain";
    if (!VarDecl.is(declaration)) return "value";
    const init = VarDecl.init(declaration);
    if (init !== undefined && FunctionLike.is(init) && Ident.is(VarDecl.target(declaration))) {
      known.set(site, "function");
      return "function";
    }
    visiting.add(site);
    const kind = init !== undefined && isPlain(site, init) ? "plain" : "value";
    visiting.delete(site);
    known.set(site, kind);
    return kind;
  };
  return classify;
}

/**
 * The calls a linked unit's syntactic charge of module values adds to its analysis' own, as route
 * callable analysis charges a module value (`chargeLoadedValues`). Each statement's owner (a
 * definition `definitions` holds, else module initialization) reaches what it names directly and
 * through this module's top-level non-function values. It reaches the row of each `valueImports`
 * local, which the analysis reads as unmodelled data; and when the owner is one of `heldValues`
 * (a value code the analysis cannot read holds), or the name stands in such a value it reads, each
 * `callables` local or other definition named, since whoever holds the value may run any function
 * in it. The analysis charges a closure made inside a load-time call (`Object.freeze({ k: () =>
 * f() })`) to module initialization, so a value's own row would otherwise miss it.
 */
export function linkedValueCalls(
  statements: readonly NormNode[],
  names: {
    readonly valueImports: ReadonlySet<string>;
    readonly callables: ReadonlySet<string>;
    readonly heldValues: ReadonlySet<string>;
    readonly definitions: ReadonlySet<string>;
  },
): readonly LinkedLexicalCallFact[] {
  const values = new Map<string, NormNode>();
  for (const statement of statements) {
    if (!VarDecl.is(statement)) continue;
    const init = VarDecl.init(statement);
    if (init !== undefined && FunctionLike.is(init)) continue;
    for (const name of declarationLocalNames(statement)) values.set(name, statement);
  }
  const calls = new Map<string, LinkedLexicalCallFact>();
  const add = (caller: LinkedLexicalCallFact["caller"], calleeLocalName: string): void => {
    calls.set(JSON.stringify([caller, calleeLocalName]), {
      caller,
      calleeLocalName,
      mode: "may-call",
    });
  };
  for (const statement of statements) {
    const declared = declarationLocalNames(statement);
    const owners = declared.filter((name) => names.definitions.has(name));
    const held = owners.some((name) => names.heldValues.has(name));
    const callers =
      owners.length === 0
        ? [{ kind: "module-init" } as const]
        : owners.map((localName) => ({ kind: "definition", localName }) as const);
    // Each node with whether a value holds what it names (the owner's own code does not).
    const pending: (readonly [NormNode, boolean])[] = [[statement, held]];
    const seen = new Set<NormNode>([statement]);
    while (pending.length > 0) {
      const [node, inValue] = pending.pop()!;
      for (const { name } of declarationReferences(node, { mode: "construction" })) {
        const charged =
          names.valueImports.has(name) ||
          (inValue &&
            !declared.includes(name) &&
            (names.callables.has(name) || names.definitions.has(name)));
        if (charged) for (const caller of callers) add(caller, name);
        const value = values.get(name);
        if (value !== undefined && !seen.has(value)) {
          seen.add(value);
          pending.push([value, true]);
        }
      }
    }
  }
  return [...calls.values()];
}

import {
  assignmentWrites,
  childAt,
  childCount,
  declarationLocalNames,
  isRuntimeChild,
  lexicalBindingOccurrencesForChild,
  type LexicalBindingOccurrence,
  type NormNode,
  type NormNodeOf,
  moduleStatements,
} from "@karst/nf-core";
import {
  ArrayLit,
  Assign,
  Attr,
  Binary,
  BoolLit,
  Call,
  ComputedMethodProp,
  ComputedProp,
  Cond,
  Element,
  ForOf,
  Fragment,
  Ident,
  Index,
  Logical,
  Member,
  MethodProp,
  NumLit,
  ObjectLit,
  Param,
  PatternDefault,
  PatternParam,
  PatternProp,
  Prop,
  RestElement,
  StrLit,
  TemplateLit,
  Try,
  Unary,
  Update,
  VarDecl,
} from "@karst/nf-core/nodes";
import { isJsxComponentTag } from "../evaluator/interp";
import {
  relaxedJsxClassSplit,
  relaxedJsxIsDynamic,
  relaxedJsxStyleObjectSplits,
  relaxedJsxStyleSplitIsExact,
} from "../evaluator/relaxed-jsx-shape";

/**
 * Relaxed JSX positions where the installed Solid compiler's static analysis
 * and the relaxed evaluator would disagree (f0-donor-census.md §3.4).
 * The compiler bakes a `path.evaluate()` value into the template and
 * turns a non-confident intrinsic `class`/`style` into an effect. The
 * evaluator's `jsxConfident` folds literals, operators over confident parts
 * and `const` bindings only. Each disagreement is refused here with a typed
 * repair, so the evaluator's shape always matches compiled output:
 *
 *  - `jsx-let-confidence`: an identifier bound by a never-reassigned `let`
 *    with a confident initializer. Babel resolves it (a constant binding);
 *    the evaluator follows `const` only. Repair `declare-with-const`.
 *  - `jsx-source-order-confidence`: an identifier whose `const` declaration
 *    ends after the reference in source order (for example a module constant
 *    declared below the component that reads it). Babel deopts such a
 *    reference; the evaluator does not. Repair `declare-before-use`.
 *  - `jsx-compiler-fold`: Babel folds a form the evaluator does not: a call of
 *    an unshadowed `String`/`Number` or listed global function, of a
 *    `String.*`/`Number.*`/`Math.*` member (not `random`), or of a method on a
 *    string or number literal; a member read on such a literal; `||`/`&&`/`??`
 *    decided by a confident left side; `?:` decided by a confident test;
 *    `void`; `typeof` of a function; a destructured `const`. Repair
 *    `inline-literal`.
 *  - `jsx-compiler-deopt`: Babel deopts a form the evaluator folds: an object
 *    or array constant referenced more than once. Repair `inline-literal`.
 *  - `jsx-style-computed-order`: a `style={{…}}` literal the compiler splits
 *    (no element spread and no spread member, `relaxedJsxStyleObjectSplits`)
 *    whose members left after inlining include a computed member the rc.9
 *    split mis-splices (`relaxedJsxStyleSplitIsExact`), such as
 *    `{color: c(), [k]: "x", width: w()}`, which compiles to
 *    `style(el, {color: c()})`. Repair `move-computed-style-keys-first`
 *    (`{[k]: "x", color: c(), width: w()}` compiles exactly).
 *  - `jsx-class-empty-key`: an empty key in a split `class` object. The
 *    compiler toggles the class `class:`; `classList.toggle("")` throws.
 *    Repair `name-class-key`.
 *
 * A disagreement no rule names still refuses (`jsx-compiler-fold` or
 * `jsx-compiler-deopt` by direction), so an unmodelled difference fails
 * closed. Only positions the compiler evaluates are checked: intrinsic
 * attribute values (and `style` object properties) and intrinsic element
 * children. Paths are child-index paths from the module root; node identity is
 * never used because decoded NF may share equal nodes.
 */
type JsxConfidenceRefusalKind =
  | "jsx-let-confidence"
  | "jsx-source-order-confidence"
  | "jsx-compiler-fold"
  | "jsx-compiler-deopt"
  | "jsx-style-computed-order"
  | "jsx-class-empty-key";

export interface JsxConfidenceRefusal {
  readonly kind: JsxConfidenceRefusalKind;
  /** The binding, callee or operator the disagreement starts at. */
  readonly binding: string;
  readonly node: NormNode;
  readonly replacement:
    | "declare-with-const"
    | "declare-before-use"
    | "inline-literal"
    | "move-computed-style-keys-first"
    | "name-class-key";
}

type BindingKind = "const" | "let" | "var" | "other" | "namespace";

interface Binding {
  readonly name: string;
  readonly kind: BindingKind;
  /** Only a VarDecl whose target is exactly this Ident can be resolved to its initializer. */
  identTarget: boolean;
  /** Path of the declaring VarDecl (Babel's declarator), set when the walk reaches it. */
  declPath?: readonly number[];
  initializer?: NormNode;
  initializerPath?: readonly number[];
  /** Scope chain visible at the declaration: the initializer resolves there. */
  chain?: Chain;
  violations: number;
  /** Babel `binding.references`: reads anywhere in the module. */
  references: number;
}

interface Chain {
  readonly frame: ReadonlyMap<string, Binding>;
  readonly parent: Chain | undefined;
}

function resolve(name: string, chain: Chain | undefined): Binding | undefined {
  for (let at = chain; at !== undefined; at = at.parent) {
    const binding = at.frame.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

/** `ref` is before the end of the declaration at `decl` (inside it, or earlier). */
function referenceBefore(ref: readonly number[], decl: readonly number[]): boolean {
  for (let index = 0; index < decl.length; index += 1) {
    if (index >= ref.length) return true;
    if (ref[index]! !== decl[index]!) return ref[index]! < decl[index]!;
  }
  return true;
}

const STATIC_GLOBALS = new Map<string, unknown>([
  ["undefined", undefined],
  ["NaN", NaN],
  ["Infinity", Infinity],
]);
const MAX_CONFIDENCE_DEPTH = 32;

/** Babel `evaluation.js` callee tables (@babel/traverse 7.29). */
const VALID_OBJECT_CALLEES = new Set(["Number", "String", "Math"]);
const VALID_IDENTIFIER_CALLEES = new Set([
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
  "decodeURI",
  "decodeURIComponent",
  "encodeURI",
  "encodeURIComponent",
]);
const INVALID_METHODS = new Set(["random"]);

/** A confident Babel value this model cannot reproduce (the position is then judged conservatively). */
const UNKNOWN: unique symbol = Symbol("unknown");

interface Divergence {
  readonly kind:
    | "jsx-let-confidence"
    | "jsx-source-order-confidence"
    | "jsx-compiler-fold"
    | "jsx-compiler-deopt";
  readonly binding: string;
}

/**
 * Both models at once. `babel` follows `evaluate()`, with `value` its result
 * (meaningful when `babel`; `UNKNOWN` where this model cannot compute it);
 * `evaluator` follows `jsxConfident`. Both resolve an initializer in its
 * declaring scope.
 */
interface Judgement {
  readonly babel: boolean;
  readonly evaluator: boolean;
  readonly value: unknown;
}

const DEOPT: Judgement = { babel: false, evaluator: false, value: UNKNOWN };

interface Context {
  readonly divergences: Divergence[];
}

function confidence(
  node: NormNode,
  path: readonly number[],
  chain: Chain | undefined,
  depth: number,
  context: Context,
): Judgement {
  if (depth > MAX_CONFIDENCE_DEPTH) return DEOPT;
  /** `child` at child index `index` of `node`. */
  const sub = (child: NormNode, index: number): Judgement =>
    confidence(child, [...path, index], chain, depth + 1, context);
  switch (node.kind) {
    case "StrLit":
      return { babel: true, evaluator: true, value: StrLit.value(node) };
    case "NumLit":
      return { babel: true, evaluator: true, value: Number(NumLit.value(node)) };
    case "BoolLit":
      return { babel: true, evaluator: true, value: BoolLit.value(node) === "true" };
    case "NullLit":
      return { babel: true, evaluator: true, value: null };
    case "Ident":
      return identJudgement(Ident.name(node), path, chain, depth, context);
    case "TemplateLit": {
      // Substitution `index` is child `index`: the list is the kind's only child field.
      const parts = TemplateLit.substitutions(node).map((part, index) => sub(part, index));
      let value: unknown = TemplateLit.quasi(node, 0);
      for (const [index, part] of parts.entries()) {
        value =
          value === UNKNOWN || part.value === UNKNOWN
            ? UNKNOWN
            : attempt(
                () =>
                  `${value as string}${String(part.value)}${TemplateLit.quasi(node, index + 1)}`,
              );
      }
      return origin(
        parts,
        {
          babel: parts.every((part) => part.babel),
          evaluator: parts.every((part) => part.evaluator),
          value,
        },
        "`",
        context,
      );
    }
    case "Unary": {
      const op = Unary.op(node);
      const operand = Unary.operand(node);
      const inner = sub(operand, Unary.slots.operand);
      if (op === "void") {
        return origin(
          [inner],
          { babel: true, evaluator: inner.evaluator, value: undefined },
          "void",
          context,
        );
      }
      if (op === "typeof" && (operand.kind === "Arrow" || operand.kind === "FunctionExpr")) {
        return origin(
          [inner],
          { babel: true, evaluator: inner.evaluator, value: "function" },
          "typeof",
          context,
        );
      }
      return origin(
        [inner],
        {
          babel: inner.babel,
          evaluator: inner.evaluator,
          value: known(inner.value, (v) => unary(op, v)),
        },
        op,
        context,
      );
    }
    case "Binary": {
      const op = Binary.op(node);
      const left = sub(Binary.left(node), Binary.slots.left);
      const right = sub(Binary.right(node), Binary.slots.right);
      if (op === ",") {
        // Babel evaluates sequence confidence from the final operand only;
        // the evaluator's confidence requires every evaluated operand.
        return origin(
          [left, right],
          {
            babel: right.babel,
            evaluator: left.evaluator && right.evaluator,
            value: right.value,
          },
          op,
          context,
        );
      }
      if (op === "in" || op === "instanceof") return DEOPT;
      return origin(
        [left, right],
        {
          babel: left.babel && right.babel,
          evaluator: left.evaluator && right.evaluator,
          value:
            left.value === UNKNOWN || right.value === UNKNOWN
              ? UNKNOWN
              : attempt(() => binary(op, left.value, right.value)),
        },
        op,
        context,
      );
    }
    case "Logical": {
      const op = Logical.op(node);
      const left = sub(Logical.left(node), Logical.slots.left);
      const right = sub(Logical.right(node), Logical.slots.right);
      const evaluator = left.evaluator && right.evaluator;
      if (left.value === UNKNOWN) {
        // Whether the left side decides is unknown here: judged as a fold.
        const undecided = left.babel && !right.babel;
        return origin(
          [left, right],
          {
            babel: left.babel && (right.babel || undecided),
            evaluator,
            value: UNKNOWN,
          },
          op,
          context,
          undecided,
        );
      }
      // Babel: a confident left that decides the result needs no right side.
      const decided = op === "||" ? !!left.value : op === "&&" ? !left.value : left.value != null;
      return origin(
        [left, right],
        {
          babel: left.babel && (decided || right.babel),
          evaluator,
          value: decided ? left.value : right.value,
        },
        op,
        context,
      );
    }
    case "Cond": {
      const test = sub(Cond.test(node), Cond.slots.test);
      const consequent = sub(Cond.consequent(node), Cond.slots.consequent);
      const alternate = sub(Cond.alternate(node), Cond.slots.alternate);
      if (test.value === UNKNOWN) {
        // Which branch Babel takes is unknown here: judged as a fold.
        const unknownBranch = test.babel && consequent.babel !== alternate.babel;
        return origin(
          [test, consequent, alternate],
          {
            babel: test.babel && (unknownBranch || (consequent.babel && alternate.babel)),
            evaluator: test.evaluator && consequent.evaluator && alternate.evaluator,
            value: UNKNOWN,
          },
          "?:",
          context,
          unknownBranch,
        );
      }
      // Babel evaluates only the taken branch.
      const taken = test.value ? consequent : alternate;
      return origin(
        [test, consequent, alternate],
        {
          babel: test.babel && taken.babel,
          evaluator: test.evaluator && consequent.evaluator && alternate.evaluator,
          value: taken.value,
        },
        "?:",
        context,
      );
    }
    case "ArrayLit": {
      // Element `index` is child `index`: the list is the kind's only child field.
      const items = ArrayLit.elements(node);
      if (items.some((element) => element.kind === "Spread")) return DEOPT;
      const elements = items.map((element, index) => sub(element, index));
      return origin(
        elements,
        {
          babel: elements.every((element) => element.babel),
          evaluator: elements.every((element) => element.evaluator),
          value: elements.some((element) => element.value === UNKNOWN)
            ? UNKNOWN
            : elements.map((element) => element.value),
        },
        "[]",
        context,
      );
    }
    case "ObjectLit": {
      // Property `index` is child `index`: the list is the kind's only child field.
      const properties = ObjectLit.properties(node);
      if (properties.some((prop) => prop.kind === "Spread")) return DEOPT;
      const parts: Judgement[] = [];
      const value: Record<string, unknown> = {};
      let knownValue = true;
      properties.forEach((prop, index) => {
        const at = [...path, index];
        // A method property is a keyed property whose value is its FunctionExpr (never confident).
        if (Prop.is(prop) || MethodProp.is(prop)) {
          const keyed = Prop.is(prop) ? Prop.value(prop) : MethodProp.method(prop);
          const keyedSlot = Prop.is(prop) ? Prop.slots.value : MethodProp.slots.method;
          const part = confidence(keyed, [...at, keyedSlot], chain, depth + 2, context);
          parts.push(part);
          if (part.value === UNKNOWN) knownValue = false;
          else value[Prop.is(prop) ? Prop.key(prop) : MethodProp.key(prop)] = part.value;
          return;
        }
        const computed = ComputedProp.is(prop)
          ? {
              key: ComputedProp.key(prop),
              value: ComputedProp.value(prop),
              keySlot: ComputedProp.slots.key,
              valueSlot: ComputedProp.slots.value,
            }
          : ComputedMethodProp.is(prop)
            ? {
                key: ComputedMethodProp.key(prop),
                value: ComputedMethodProp.method(prop),
                keySlot: ComputedMethodProp.slots.key,
                valueSlot: ComputedMethodProp.slots.method,
              }
            : undefined;
        // Spreads deopt above, so every admitted property matched a form; no split kind adds another.
        if (computed === undefined) throw new Error(`unexpected ObjectLit property ${prop.kind}`);
        const key = confidence(computed.key, [...at, computed.keySlot], chain, depth + 2, context);
        const part = confidence(
          computed.value,
          [...at, computed.valueSlot],
          chain,
          depth + 2,
          context,
        );
        parts.push(key, part);
        if (key.value === UNKNOWN || part.value === UNKNOWN) knownValue = false;
        else value[String(key.value)] = part.value;
      });
      return origin(
        parts,
        {
          babel: parts.every((part) => part.babel),
          evaluator: parts.every((part) => part.evaluator),
          value: knownValue ? value : UNKNOWN,
        },
        "{}",
        context,
      );
    }
    case "Member":
    case "Index":
      return literalMember(node, path, chain, depth, context);
    case "Call":
      // Split kind: CollectionDecl cannot reach here (collection declarations are never JSX expressions).
      return Call.is(node) ? foldedCall(node, path, chain, depth, context) : DEOPT;
    default:
      return DEOPT;
  }
}

/**
 * Record a disagreement that starts at `node`: the two models differ here but
 * agree on every part. `forced` records one this model cannot decide.
 */
function origin(
  parts: readonly Judgement[],
  result: Judgement,
  label: string,
  context: Context,
  forced = false,
): Judgement {
  if (
    (result.babel !== result.evaluator || forced) &&
    parts.every((part) => part.babel === part.evaluator)
  ) {
    context.divergences.push({
      kind: result.babel || forced ? "jsx-compiler-fold" : "jsx-compiler-deopt",
      binding: label,
    });
  }
  return result;
}

function identJudgement(
  name: string,
  path: readonly number[],
  chain: Chain | undefined,
  depth: number,
  context: Context,
): Judgement {
  const binding = resolve(name, chain);
  if (binding === undefined) {
    const known = STATIC_GLOBALS.has(name);
    return { babel: known, evaluator: known, value: known ? STATIC_GLOBALS.get(name) : UNKNOWN };
  }
  if (
    (binding.kind !== "const" && binding.kind !== "let" && binding.kind !== "var") ||
    binding.initializer === undefined ||
    binding.initializer.kind === "Missing" ||
    binding.declPath === undefined ||
    binding.initializerPath === undefined
  ) {
    return DEOPT;
  }
  const inner = confidence(
    binding.initializer,
    binding.initializerPath,
    binding.chain,
    depth + 1,
    context,
  );
  const sourceOrder = !referenceBefore(path, binding.declPath);
  const objectValue = inner.value !== null && typeof inner.value === "object";
  // Babel: a constant binding referenced after its declarator; an object
  // value deopts when the binding is referenced more than once.
  const babel =
    binding.violations === 0 &&
    sourceOrder &&
    inner.babel &&
    !(
      (objectValue || (inner.value === UNKNOWN && isContainer(binding.initializer))) &&
      binding.references > 1
    );
  const evaluator = binding.kind === "const" && binding.identTarget && inner.evaluator;
  if (babel !== evaluator && inner.babel === inner.evaluator) {
    let kind: Divergence["kind"];
    if (babel) kind = binding.identTarget ? "jsx-let-confidence" : "jsx-compiler-fold";
    else kind = sourceOrder ? "jsx-compiler-deopt" : "jsx-source-order-confidence";
    context.divergences.push({ kind, binding: name });
  }
  // A destructured binding evaluates, as Babel does, to the whole initializer.
  return { babel, evaluator, value: inner.value };
}

/** `"ab".length`, `"ab"[0]`, `(1).x`: Babel reads a member of a string or number literal. */
function literalMember(
  node: NormNode,
  path: readonly number[],
  chain: Chain | undefined,
  depth: number,
  context: Context,
): Judgement {
  const object = Member.is(node)
    ? Member.object(node)
    : Index.is(node)
      ? Index.object(node)
      : undefined;
  if (object === undefined) return DEOPT;
  const base: unknown = StrLit.is(object)
    ? StrLit.value(object)
    : NumLit.is(object)
      ? Number(NumLit.value(object))
      : undefined;
  if (base === undefined) return DEOPT;
  let key: Judgement;
  if (Member.is(node)) {
    key = { babel: true, evaluator: true, value: Member.name(node) };
  } else if (Index.is(node)) {
    key = confidence(Index.index(node), [...path, Index.slots.index], chain, depth + 1, context);
    if (!key.babel) return { babel: false, evaluator: false, value: UNKNOWN };
  } else {
    return DEOPT;
  }
  if (key.value !== UNKNOWN && typeof key.value !== "string" && typeof key.value !== "number")
    return DEOPT;
  const value =
    key.value === UNKNOWN
      ? UNKNOWN
      : attempt(() => (base as Record<PropertyKey, unknown>)[key.value as PropertyKey]);
  return origin(
    [key],
    { babel: true, evaluator: false, value },
    Member.is(node) ? Member.name(node) : "[]",
    context,
  );
}

/** Babel folds a call of a listed global or of a method on a literal when every argument is confident. */
function foldedCall(
  node: NormNode & { readonly kind: "Call" },
  path: readonly number[],
  chain: Chain | undefined,
  depth: number,
  context: Context,
): Judgement {
  if (!Call.is(node)) return DEOPT;
  const callee = Call.callee(node);
  let label: string | undefined;
  let invoke: ((args: readonly unknown[]) => unknown) | undefined;
  const global = globalThis as unknown as Record<string, unknown>;
  if (Ident.is(callee)) {
    const name = Ident.name(callee);
    if (
      resolve(name, chain) === undefined &&
      (VALID_OBJECT_CALLEES.has(name) || VALID_IDENTIFIER_CALLEES.has(name))
    ) {
      label = name;
      const fn = global[name];
      invoke = (args) => Reflect.apply(fn as Function, undefined, args);
    }
  } else if (Member.is(callee) || Index.is(callee)) {
    const object = Member.is(callee) ? Member.object(callee) : Index.object(callee);
    // Babel reads the property as an identifier, computed or not (`Math[max]`), and does not check the object's binding.
    const computedKey = Index.is(callee) ? Index.index(callee) : undefined;
    const property = Member.is(callee)
      ? Member.name(callee)
      : computedKey !== undefined && Ident.is(computedKey)
        ? Ident.name(computedKey)
        : undefined;
    const objectName = Ident.is(object) ? Ident.name(object) : undefined;
    if (
      property !== undefined &&
      objectName !== undefined &&
      VALID_OBJECT_CALLEES.has(objectName) &&
      !INVALID_METHODS.has(property)
    ) {
      const receiver = global[objectName] as Record<string, unknown>;
      if (Object.hasOwn(receiver, property)) {
        label = `${objectName}.${property}`;
        invoke = (args) => Reflect.apply(receiver[property] as Function, receiver, args);
      }
    }
    const literal: unknown = StrLit.is(object)
      ? StrLit.value(object)
      : NumLit.is(object)
        ? Number(NumLit.value(object))
        : undefined;
    if (property !== undefined && literal !== undefined) {
      const receiver: unknown = literal;
      const method = (Object(receiver) as Record<string, unknown>)[property];
      if (method !== undefined && method !== null) {
        label = property;
        invoke = (args) => Reflect.apply(method as Function, receiver, args);
      } else {
        invoke = undefined;
      }
    }
  }
  if (invoke === undefined || label === undefined) return DEOPT;
  const args: Judgement[] = [];
  for (let index = 0; index < Call.argCount(node); index += 1) {
    const argument = Call.arg(node, index);
    if (argument.kind === "Spread") return DEOPT;
    args.push(
      confidence(argument, [...path, Call.argSlot(node, index)], chain, depth + 1, context),
    );
  }
  const babel = args.every((argument) => argument.babel);
  const run = invoke;
  const value =
    !babel || args.some((argument) => argument.value === UNKNOWN)
      ? UNKNOWN
      : attempt(() => run(args.map((argument) => argument.value)));
  return origin(args, { babel, evaluator: false, value }, label, context);
}

/** A fold Babel would compute; a throw (Babel fails the build) leaves the value unknown. */
function attempt(compute: () => unknown): unknown {
  try {
    return compute();
  } catch {
    return UNKNOWN;
  }
}

function known(value: unknown, compute: (value: unknown) => unknown): unknown {
  return value === UNKNOWN ? UNKNOWN : attempt(() => compute(value));
}

function unary(op: string, value: unknown): unknown {
  switch (op) {
    case "!":
      return !value;
    case "+":
      return +(value as number);
    case "-":
      return -(value as number);
    case "~":
      return ~(value as number);
    case "typeof":
      return typeof value;
    default:
      return UNKNOWN;
  }
}

function binary(op: string, left: unknown, right: unknown): unknown {
  const l = left as number;
  const r = right as number;
  switch (op) {
    case "-":
      return l - r;
    case "+":
      return (left as string) + (right as string);
    case "/":
      return l / r;
    case "*":
      return l * r;
    case "%":
      return l % r;
    case "<":
      return l < r;
    case ">":
      return l > r;
    case "<=":
      return l <= r;
    case ">=":
      return l >= r;
    // eslint-disable-next-line eqeqeq
    case "==":
      return left == right;
    // eslint-disable-next-line eqeqeq
    case "!=":
      return left != right;
    case "===":
      return left === right;
    case "!==":
      return left !== right;
    case "|":
      return l | r;
    case "&":
      return l & r;
    case "^":
      return l ^ r;
    case "<<":
      return l << r;
    case ">>":
      return l >> r;
    case ">>>":
      return l >>> r;
    case "**":
      return l ** r;
    default:
      return UNKNOWN;
  }
}

/**
 * The bindings an assignment or update target writes (Babel `constantViolations`): each `Ident`
 * the target or a destructuring pattern's leaves name. A member, index or prop path writes none.
 */
function writtenNames(target: NormNode): string[] {
  return assignmentWrites(target).flatMap((write) => (Ident.is(write) ? [Ident.name(write)] : []));
}

/**
 * What the compiler decides from a position's evaluation:
 *  - `child`: baked into template text when confident to a truthy string or
 *    number (`getStaticExpression`);
 *  - `attr`: a literal attribute when confident to a string, number or boolean;
 *  - `class-style`: a literal attribute as `attr`; otherwise an effect when
 *    the value is dynamic or not confident, else a static set;
 *  - `style-prop`: a `style` object property inlined when confident to a
 *    string, number or boolean;
 *  - `class-prop`: a member of a split `class={{…}}` object: a static class
 *    when confident and truthy, dropped when confident and falsy, else a split
 *    `classList.toggle` member.
 * Other positions follow the shared `isDynamic`, which both models apply alike.
 */
type PositionKind = "child" | "attr" | "class-style" | "style-prop" | "class-prop";

interface Position {
  readonly expression: NormNode;
  readonly path: readonly number[];
  readonly chain: Chain | undefined;
  readonly kind: PositionKind;
}

/**
 * The compiled form a `confident` evaluation to `value` selects. An unknown
 * value never compares equal, so it refuses. `dynamic` is `isDynamic` with a
 * prop read taken as a local, which can only add refusals.
 */
function outcome(kind: PositionKind, confident: boolean, value: unknown, dynamic: boolean): string {
  if (confident && value === UNKNOWN) return "unknown";
  const type = typeof value;
  if (kind === "child")
    return confident && (type === "string" || type === "number") && !!value ? "baked" : "other";
  if (kind === "class-prop") return !confident ? "split" : value ? "baked" : "dropped";
  if (confident && (type === "string" || type === "number" || type === "boolean")) return "baked";
  if (kind !== "class-style") return "other";
  return dynamic || !confident ? "effect" : "static";
}

const REPLACEMENT: Readonly<Record<Divergence["kind"], JsxConfidenceRefusal["replacement"]>> = {
  "jsx-let-confidence": "declare-with-const",
  "jsx-source-order-confidence": "declare-before-use",
  "jsx-compiler-fold": "inline-literal",
  "jsx-compiler-deopt": "inline-literal",
};

type ImportRows = readonly { readonly local: string; readonly imported: string }[];

/** What one walk of a module collects: the JSX positions to judge and the shape refusals found. */
interface JsxWalk {
  readonly positions: readonly Position[];
  /** Split-eligible `style` object literals, judged for rc.9's splice after the walk. */
  readonly styleObjects: readonly {
    readonly node: NormNodeOf<"ObjectLit">;
    readonly path: readonly number[];
    readonly chain: Chain;
  }[];
  readonly shapeRefusals: readonly JsxConfidenceRefusal[];
}

/**
 * Refusals for one relaxed module. `module` is the complete module root;
 * `imports` its import rows; `reported(topLevelIndex)` selects the top-level
 * statements this partition owns.
 */
export function jsxConfidenceRefusals(
  module: NormNode,
  imports: ImportRows,
  reported: (topLevelIndex: number) => boolean,
): readonly JsxConfidenceRefusal[] {
  const {
    positions,
    styleObjects,
    shapeRefusals: walkRefusals,
  } = walkJsx(module, imports, reported);
  const shapeRefusals = [...walkRefusals];

  const refusals: JsxConfidenceRefusal[] = [];
  for (const position of positions) {
    const context: Context = { divergences: [] };
    const result = confidence(position.expression, position.path, position.chain, 0, context);
    const dynamic =
      position.kind === "class-style" &&
      relaxedJsxIsDynamic(
        position.expression,
        false,
        () => false,
        (name) => resolve(name, position.chain)?.kind === "namespace",
      );
    const babel = outcome(position.kind, result.babel, result.value, dynamic);
    const evaluator = outcome(position.kind, result.evaluator, result.value, dynamic);
    if (babel === evaluator) continue;
    // Fail closed: a disagreement no rule recorded refuses by its direction.
    const first = context.divergences[0] ?? {
      kind: result.babel ? "jsx-compiler-fold" : "jsx-compiler-deopt",
      binding: "",
    };
    refusals.push({
      kind: first.kind,
      binding: first.binding,
      node: position.expression,
      replacement: REPLACEMENT[first.kind],
    });
  }
  // The members rc.9 splits after inlining: literals and confident strings or
  // numbers inline, `null`/`undefined` drop (babel `transformAttributes`).
  for (const style of styleObjects) {
    const kept = ObjectLit.properties(style.node).filter((prop, propIndex) => {
      if (!Prop.is(prop)) return true;
      const member = Prop.value(prop);
      if (member.kind === "NullLit" || (Ident.is(member) && Ident.name(member) === "undefined"))
        return false;
      if (member.kind === "StrLit" || member.kind === "NumLit") return false;
      const judged = confidence(
        member,
        [...style.path, propIndex, Prop.slots.value],
        style.chain,
        0,
        { divergences: [] },
      );
      return !(
        judged.babel &&
        (typeof judged.value === "string" || typeof judged.value === "number")
      );
    });
    if (!relaxedJsxStyleSplitIsExact(kept)) {
      shapeRefusals.push({
        kind: "jsx-style-computed-order",
        binding: "",
        node: style.node,
        replacement: "move-computed-style-keys-first",
      });
    }
  }
  return [...refusals, ...shapeRefusals];
}

/**
 * The chain child `index` of `node` sees: `chain`, plus a frame of the names the child's scope
 * binds there, each made by `bind`.
 */
function chainBelow<C extends Chain | undefined>(
  node: NormNode,
  index: number,
  chain: C,
  bind: (occurrence: LexicalBindingOccurrence, kind: BindingKind) => Binding,
): C | Chain {
  const occurrences = lexicalBindingOccurrencesForChild(node, index);
  if (occurrences.length === 0) return chain;
  const frame = new Map<string, Binding>();
  for (const occurrence of occurrences) {
    const kind: BindingKind =
      occurrence.bindingKind === "const" ||
      occurrence.bindingKind === "let" ||
      occurrence.bindingKind === "var"
        ? occurrence.bindingKind
        : "other";
    frame.set(occurrence.name, bind(occurrence, kind));
  }
  return { frame, parent: chain };
}

/**
 * Whether `name`, read below `ancestors` (each a node and the child index the read lies under,
 * from a module statement down), resolves to a value namespace import among `imports`: no scope
 * on the way shadows it. Built on demand, for a walk that tracks no scopes.
 */
export function namespaceImportBelow(
  name: string,
  imports: ImportRows,
  ancestors: readonly (readonly [NormNode, number])[],
): boolean {
  if (!imports.some((row) => row.local === name && row.imported === "*")) return false;
  const binding = (bound: string, kind: BindingKind): Binding => ({
    name: bound,
    kind,
    identTarget: false,
    violations: 0,
    references: 0,
  });
  let chain: Chain = { frame: new Map([[name, binding(name, "namespace")]]), parent: undefined };
  for (const [node, index] of ancestors) {
    chain = chainBelow(node, index, chain, (occurrence, kind) => binding(occurrence.name, kind));
  }
  return resolve(name, chain)?.kind === "namespace";
}

/** Walk `module` once: bindings with their scopes, and every JSX position of reported statements. */
function walkJsx(
  module: NormNode,
  imports: ImportRows,
  reported: (topLevelIndex: number) => boolean,
): JsxWalk {
  const bindings = new Map<string, Binding>();
  const bindingAt = (path: readonly number[], name: string, kind: BindingKind): Binding => {
    const key = `${path.join(".")}#${name}`;
    let binding = bindings.get(key);
    if (binding === undefined) {
      binding = { name, kind, identTarget: false, violations: 0, references: 0 };
      bindings.set(key, binding);
    }
    return binding;
  };

  // Module scope: top-level declarations and imports.
  const rootFrame = new Map<string, Binding>();
  for (const row of imports) {
    rootFrame.set(
      row.local,
      bindingAt([], row.local, row.imported === "*" ? "namespace" : "other"),
    );
  }
  // Statement `index` is child `index` of the module root.
  const statements = moduleStatements(module);
  statements.forEach((statement, index) => {
    if (VarDecl.is(statement)) {
      const kind = VarDecl.declKind(statement);
      for (const name of declarationLocalNames(statement)) {
        const binding = bindingAt([index], name, kind);
        binding.identTarget = Ident.is(VarDecl.target(statement));
        rootFrame.set(name, binding);
      }
    } else {
      for (const name of declarationLocalNames(statement))
        rootFrame.set(name, bindingAt([index], name, "other"));
    }
  });
  const root: Chain = { frame: rootFrame, parent: undefined };

  const positions: Position[] = [];
  const styleObjects: {
    readonly node: NormNodeOf<"ObjectLit">;
    readonly path: readonly number[];
    readonly chain: Chain;
  }[] = [];
  const shapeRefusals: JsxConfidenceRefusal[] = [];

  const visit = (node: NormNode, path: readonly number[], chain: Chain, report: boolean): void => {
    if (VarDecl.is(node)) {
      // Babel resolves every name a declarator binds to its whole initializer.
      for (const name of declarationLocalNames(node)) {
        const binding = resolve(name, chain);
        if (binding !== undefined && binding.declPath === undefined) {
          binding.declPath = path;
          const initializer = VarDecl.init(node);
          if (initializer !== undefined) binding.initializer = initializer;
          binding.initializerPath = [...path, VarDecl.slots.init];
          binding.chain = chain;
        }
      }
    }
    if (Assign.is(node) || Update.is(node)) {
      for (const name of writtenNames(
        Assign.is(node) ? Assign.target(node) : Update.target(node),
      )) {
        const binding = resolve(name, chain);
        if (binding !== undefined) binding.violations += 1;
      }
    }
    if (report && (node.kind === "Element" || node.kind === "Fragment")) {
      const intrinsic = Element.is(node) && !isJsxComponentTag(Element.tag(node));
      // Attributes and content with their child-index paths from `node` (a Fragment has content only).
      const entries: { readonly child: NormNode; readonly at: readonly number[] }[] = [];
      if (Element.is(node)) {
        Element.attrs(node).forEach((attr, i) =>
          entries.push({ child: attr, at: [...path, ...Element.attrPath(node, i)] }),
        );
        const first = Element.contentChildSlot(node, 0);
        Element.content(node).forEach((content, i) =>
          entries.push({ child: content, at: [...path, first + i] }),
        );
      } else if (Fragment.is(node)) {
        // Content child `index` is child `index`: the list is the kind's only child field.
        Fragment.content(node).forEach((child, index) =>
          entries.push({ child, at: [...path, index] }),
        );
      }
      const spread = entries.some(({ child }) => child.kind === "SpreadAttr");
      entries.forEach(({ child, at }) => {
        if (Attr.is(child)) {
          const name = Attr.name(child);
          if (name === "ref") return;
          const value = Attr.value(child);
          const evaluated = intrinsic && !name.startsWith("prop:");
          // `class`/`style` confidence decides static versus effect for any
          // value; elsewhere a literal container is never baked.
          const classOrStyle = name === "class" || name === "style";
          const valuePath = [...at, Attr.slots.value];
          const kind = !evaluated
            ? undefined
            : classOrStyle
              ? "class-style"
              : isContainer(value)
                ? undefined
                : "attr";
          if (kind !== undefined)
            positions.push({ expression: value, path: valuePath, chain, kind });
          const classObject =
            evaluated && name === "class" && !spread ? relaxedJsxClassSplit(value) : undefined;
          if (classObject !== undefined) {
            // Property `propIndex` is child `propIndex` of the class object.
            const classProperties = ObjectLit.is(classObject.object)
              ? ObjectLit.properties(classObject.object)
              : [];
            classProperties.forEach((prop, propIndex) => {
              if (!Prop.is(prop)) return; // relaxedJsxClassSplit admits plain properties only
              if (Prop.key(prop) === "") {
                shapeRefusals.push({
                  kind: "jsx-class-empty-key",
                  binding: "",
                  node: prop,
                  replacement: "name-class-key",
                });
              }
              positions.push({
                expression: Prop.value(prop),
                path: [...valuePath, ...classObject.path, propIndex, Prop.slots.value],
                chain,
                kind: "class-prop",
              });
            });
          }
          if (
            evaluated &&
            name === "style" &&
            ObjectLit.is(value) &&
            !spread &&
            relaxedJsxStyleObjectSplits(value)
          ) {
            styleObjects.push({ node: value, path: valuePath, chain });
          }
          if (evaluated && name === "style" && ObjectLit.is(value)) {
            // Property `propIndex` is child `propIndex` of the style object.
            ObjectLit.properties(value).forEach((prop, propIndex) => {
              // A method property's value is a FunctionExpr: never confident, so it never refuses.
              if (Prop.is(prop)) {
                positions.push({
                  expression: Prop.value(prop),
                  path: [...valuePath, propIndex, Prop.slots.value],
                  chain,
                  kind: "style-prop",
                });
              }
            });
          }
        } else if (
          child.kind !== "SpreadAttr" &&
          child.kind !== "RefWire" &&
          child.kind !== "JsxText" &&
          child.kind !== "Element" &&
          child.kind !== "Fragment"
        ) {
          // A child is baked only as a confident string or number.
          if (intrinsic && !isContainer(child))
            positions.push({ expression: child, path: at, chain, kind: "child" });
        }
      });
    }
    // Runtime analysis: bindings, reads and JSX positions never lie below a type edge.
    for (let index = 0; index < childCount(node); index += 1) {
      if (!isRuntimeChild(node, index)) continue;
      const child = childAt(node, index);
      const childChain = chainBelow(node, index, chain, (occurrence, kind) => {
        const binding = bindingAt([...path, ...occurrence.occurrencePath], occurrence.name, kind);
        // `[statement, 0]` is a VarDecl's own Ident target; deeper is a pattern.
        binding.identTarget =
          kind !== "other" && isVarDeclIdentTarget(node, occurrence.occurrencePath);
        return binding;
      });
      // A read counts toward Babel's `references`; a binder and an
      // assignment target do not.
      if (Ident.is(child) && !isBinderOrTarget(node, index)) {
        const binding = resolve(Ident.name(child), childChain);
        if (binding !== undefined) binding.references += 1;
      }
      visit(child, [...path, index], childChain, report);
    }
  };

  statements.forEach((statement, index) => visit(statement, [index], root, reported(index)));
  return { positions, styleObjects, shapeRefusals };
}

/**
 * The child-index paths (from the module root, `path.join(".")`) of the intrinsic element child
 * expressions the evaluator judges confident (`jsxConfident`): the static model qualification
 * holds. Only a confident child can fold into template text; every other expression child is a
 * hole. On an admitted module the evaluator and Babel judgements agree, because qualification
 * refuses every position where they differ.
 */
export function jsxConfidentChildren(module: NormNode, imports: ImportRows): ReadonlySet<string> {
  const confident = new Set<string>();
  for (const position of walkJsx(module, imports, () => true).positions) {
    if (position.kind !== "child") continue;
    const judged = confidence(position.expression, position.path, position.chain, 0, {
      divergences: [],
    });
    if (judged.evaluator) confident.add(position.path.join("."));
  }
  return confident;
}

/** Whether an Ident at child `index` of `parent` binds or is written rather than read. */
function isBinderOrTarget(parent: NormNode, index: number): boolean {
  if (PatternDefault.is(parent)) return index === PatternDefault.slots.target;
  // A `Param`'s name is an atom: its children are the type and the default, which is a read.
  if (Param.is(parent)) return false;
  if (PatternParam.is(parent)) return index === PatternParam.slots.pattern;
  switch (parent.kind) {
    case "VarDecl":
      return index === VarDecl.slots.target;
    case "ForOf":
      return index === ForOf.slots.target;
    case "PatternProp":
      return index === PatternProp.slots.target;
    case "RestElement":
      return index === RestElement.slots.target;
    case "Assign":
      return index === Assign.slots.target;
    case "Update":
      return index === Update.slots.target;
    case "AssignPatternProp":
    case "AssignDefault":
      return index === 0;
    case "AssignRest":
    case "AssignArrayPattern":
      return true;
    case "Try":
      return index === Try.slots.catchBinding;
    case "ArrayPattern":
      return true;
    default:
      return false;
  }
}

function isContainer(node: NormNode): boolean {
  return node.kind === "ObjectLit" || node.kind === "ArrayLit";
}

/** Whether a binder occurrence at `occurrencePath` under `parent` is a VarDecl's own Ident target. */
function isVarDeclIdentTarget(parent: NormNode, occurrencePath: readonly number[]): boolean {
  let node: NormNode | undefined = parent;
  for (let index = 0; index < occurrencePath.length; index += 1) {
    const at = occurrencePath[index]!;
    const next: NormNode | undefined =
      node !== undefined && at >= 0 && at < childCount(node) ? childAt(node, at) : undefined;
    if (node?.kind === "VarDecl")
      return index === occurrencePath.length - 1 && next?.kind === "Ident";
    node = next;
  }
  return false;
}

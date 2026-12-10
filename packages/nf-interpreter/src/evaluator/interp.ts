import type { NormNode, NormNodeOf } from "@karst/nf-core";
import {
  ASYNC_ATOM,
  bindingNames,
  chainNonNullAssertionCount,
  childAt,
  childCount,
  ASYNC_GENERATOR_ATOM,
  declarationLocalNames,
  enumMemberValuesV1,
  nativeDataDeclarationParts,
  FUEL_BUDGET,
  FUEL_SURCHARGE,
  GENERATOR_ATOM,
  HOIST_EXCLUSIONS,
  isPrivateClassKeyV1,
  isRuntimeChild,
  localShapeRefusal,
  NATIVE_MEMBER_GAPS,
  RELAXED_NATIVE_MEMBERS,
  type NativeMemberGapKind,
  OPTIONAL_CHAIN_ATOM,
  callParams,
  paramListBindingNames,
  platformSlotOf,
  QUERY_DECL_KINDS,
  SERVER_TIER_ATOM,
} from "@karst/nf-core";
import {
  ArrayLit,
  ArrayPattern,
  Arrow,
  AsExpr,
  Assign,
  AssignArrayPattern,
  AssignDefault,
  AssignObjectPattern,
  AssignPatternProp,
  AssignRest,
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
  ChainSegment,
  ClassComputedField,
  ClassComputedMethod,
  ClassConstructor,
  ClassDecl,
  ClassField,
  ClassMethod,
  ComponentDecl,
  ComponentParams,
  CoreActionDecl,
  EnumDecl,
  EnumMember,
  ComponentPropsParam,
  ComputedMethodProp,
  ComputedProp,
  Cond,
  Default,
  DynamicImport,
  Element,
  ExprStmt,
  For,
  ForOf,
  Fragment,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  If,
  ImportDecl,
  Index,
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
  PatternDefault,
  PatternParam,
  PatternProp,
  Prop,
  PrivateMember,
  PropRead,
  RefWire,
  RegexLit,
  RestElement,
  Return,
  RouterServerQueryDecl,
  Spread,
  SpreadAttr,
  StrLit,
  SwitchStmt,
  TemplateLit,
  Throw,
  Try,
  Unary,
  Update,
  VarDecl,
  While,
  Yield,
} from "@karst/nf-core/nodes";

import { isBindingError, realmReadBindingCell, swapModuleCellState } from "./cell";
import { Scope } from "./env";
import {
  err,
  HostDiagnostic,
  InterpError,
  isCallableHandleDiagnostic,
  isDiagnosticCode,
  isHostDiagnostic,
  INTERP_OWNED_CODES,
  isInterpError,
  isInterpreterHostAbort,
  isInterpretedException,
  isRepairShaped,
  isUncaughtThrow,
  InterpretedException,
  UncaughtThrow,
} from "./errors";
import { isNativePromise } from "./native-promise";
import {
  GUARD,
  isGuardNamespace,
  isNamespaceBuilder,
  isReactiveFactory,
  isReactiveReader,
  reactiveResult,
  registeringRow,
  type RegisteringRow,
  type UpdateGuard,
} from "./update-guard";
import { copyStrictCrossingData, isStrictGrantPromise, strictGrantPromiseOf } from "./strict-data";
import { deepFreeze, rebuildIn, rebuiltCopyPrototypeMembers } from "./freeze";
import { isHostHandle } from "./handle";
import { checkCancellation, type InvocationFrame } from "./invocation-frame";
import {
  externalThrowOrigin,
  isNativeError,
  markAuthoredThrow,
  recordExternalThrowOrigin,
} from "./authored-throw";
import { brandClassMinted, brandRelaxedMinted, isClassMinted, isRelaxedMinted } from "./live-brand";
import {
  IMPORT_META_ENV_ROW,
  isRelaxedAmbientRealmRead,
  type RelaxedAmbientTable,
} from "./relaxed-ambient";
import { relaxedSourceOccurrenceOf, type RelaxedSourceOccurrence } from "./occurrence-view";
import { type AllocHook, FuelMeter, type TraceEntry } from "./meter";
import type { ExposedClosureForm } from "./instance-runtime";
import type {
  RelaxedAttachmentHooks,
  RelaxedElementScope,
  RelaxedJsxCondition,
  RelaxedJsxConditionBranch,
  RelaxedJsxProp,
  RelaxedJsxValue,
  RelaxedProfileOptions,
} from "./relaxed";
import {
  relaxedJsxClassSplit,
  relaxedJsxCondition,
  relaxedJsxStyleObjectSplits,
  relaxedJsxStyleSplitIsExact,
  relaxedJsxIsDynamic,
  type RelaxedJsxMemoCondition,
  type RelaxedJsxPosition,
} from "./relaxed-jsx-shape";
import {
  ARRAY_ALLOCATING,
  ARRAY_HIGHER_ORDER,
  ARRAY_METHODS,
  ARRAY_MUTATING,
  ARRAY_OWNED,
  AUTHORED_MAP,
  AUTHORED_SET,
  AUTHORED_ERROR,
  AUTHORED_DATE,
  AUTHORED_STRING,
  JSON_STRINGIFY,
  OBJECT_IS,
  stdlibNativeReference,
  BLOCKED_KEYS,
  CONSTRUCTIBLE,
  CONSTRUCTOR_ROSTER,
  authoredDateEpochMs,
  authoredNamedError,
  DATE_METHODS,
  DATE_STATICS,
  isAuthoredDateInstance,
  isAuthoredErrorInstance,
  isRuntimeErrorSignal,
  linkRuntimeErrorOrigin,
  makeStdlib,
  markRuntimeErrorOrigin,
  MAP_METHODS,
  nativeMessageValue,
  MAP_MUTATING,
  projectThrownValue,
  raiseRuntimeError,
  runtimeErrorOrigin,
  type RuntimeErrorName,
  NUMBER_METHODS,
  RELAXED_NUMBER_METHODS,
  RELAXED_ARRAY_ALLOCATING,
  RELAXED_ARRAY_HIGHER_ORDER,
  RELAXED_ARRAY_ITERATORS,
  RELAXED_ARRAY_OWNED,
  RELAXED_STRING_METHODS,
  RELAXED_STRING_NATIVE_METHODS,
  SET_METHODS,
  SET_MUTATING,
  STDLIB_ALL_OBJECT_ARGS,
  STDLIB_ALL_SCALAR_ARGS,
  STDLIB_ALLOC_SHAPE,
  STDLIB_ARG_SPEC,
  stdlibNamespaceKind,
  STRING_METHODS,
} from "./stdlib";
import "./slots";
import type { ClosureLifetime, ClosureSlots, MethodRefSlots } from "./slots";
import type { InvocationBindingSlots } from "./slots";
import {
  authoredMapClear,
  authoredMapDelete,
  authoredMapGet,
  authoredMapHas,
  authoredMapSet,
  authoredMapSize,
  authoredSetAdd,
  authoredSetClear,
  authoredSetDelete,
  authoredSetHas,
  authoredSetSize,
  Closure,
  type BoundReceiver,
  type ClosureReceiver,
  forEachAuthoredMapEntry,
  functionUsesThis,
  forEachAuthoredSetElement,
  isAuthoredMapInstance,
  isAuthoredInstance,
  isAuthoredSetInstance,
  isClosure,
  isInvocationBinding,
  isMethodRef,
  isOwnEnumerableRecord,
  MethodRef,
  type InvocationBinding,
  SYMBOL_STRING_CONVERSION,
  SYMBOL_STRING_MESSAGE,
  toDisplayString,
  typeOf,
} from "./values";

// Instantiation-initialized (`var`, no initializer) so `slots.ts` can bind
// during the interp/slots cycle before this module body runs. dispatchMethod
// calls the bound function directly — no lock check on the per-call path.
var closureSlots: (c: Closure) => ClosureSlots;
var importedCallableTarget: (value: unknown) => unknown;
var invocationBindingSlots: (binding: InvocationBinding) => InvocationBindingSlots | undefined;
var methodRefSlots: (m: MethodRef) => MethodRefSlots;

export function provideInterpSlots(accessors: {
  closureSlots: (c: Closure) => ClosureSlots;
  importedCallableTarget: (value: unknown) => unknown;
  invocationBindingSlots: (binding: InvocationBinding) => InvocationBindingSlots | undefined;
  methodRefSlots: (m: MethodRef) => MethodRefSlots;
}): void {
  if (methodRefSlots !== undefined) throw new Error("slots already provided");
  closureSlots = accessors.closureSlots;
  importedCallableTarget = accessors.importedCallableTarget;
  invocationBindingSlots = accessors.invocationBindingSlots;
  methodRefSlots = accessors.methodRefSlots;
}

/**
 * Deterministic recursion bounds — must fire long before ANY host's native
 * stack limit (one executor, two hosts: the bound is part of the semantics,
 * the host stack is not; a host-stack overflow would be a host-dependent
 * outcome). Both are provisional, sized with margin below the observed
 * overflow window (~3–4k native frames) and re-tunable on evidence.
 *
 *  - MAX_CALL_DEPTH bounds interpreted closure recursion (fac(fac(…))).
 *  - MAX_EVAL_DEPTH bounds raw tree-walk nesting (expressions/statements),
 *    the vector a single deeply-nested expression would otherwise overflow.
 */
const MAX_CALL_DEPTH = 256;
const MAX_EVAL_DEPTH = 1000;

/**
 * Tree-walk depth one nested array conversion counts. A level runs about ten host frames, several
 * expression levels' worth, so an array nested 200 deep stops with KST_EVALUATION_DEPTH_EXCEEDED inside the same frame
 * window; Node overflows near 1,000 levels.
 */
const JOIN_NESTING_DEPTH = 5;

/**
 * Relaxed mode: arrays whose interpreted `join` or `toLocaleString` is running, realm-wide as the
 * engine's own join stack is; one is joined again as `""`, as engines do.
 */
const JOINING = new Set<unknown[]>();

/**
 * Relaxed mode: host calls of interpreted closures with an object receiver, running now
 * ({@link Interpreter.callClosureInFrame}). One whose closure is the receiver's conversion member
 * is host code converting an interpreter-owned value; the engine's join stack and {@link JOINING}
 * do not see each other, so an interpreted join of an array holding that receiver refuses
 * KST_INTERPRETED_FORM_UNSUPPORTED ({@link Interpreter.refuseCrossedJoin}). Whether the closure is a conversion member is
 * decided there, only for a receiver the join reaches.
 */
interface HostReceiverCall {
  readonly receiver: object;
  readonly closure: Closure;
  readonly owner: Interpreter;
}
const HOST_RECEIVER_CALLS: HostReceiverCall[] = [];

/** Members native ToPrimitive, `join` and `toLocaleString` call on a value they convert. */
const CONVERSION_KEYS: readonly PropertyKey[] = [
  Symbol.toPrimitive,
  "toString",
  "valueOf",
  "toLocaleString",
];

/**
 * `target` is an element of `root`, or of an array nested in it that `owned` accepts, as a join
 * walks them.
 */
function joinReaches(
  root: unknown[],
  target: object,
  owned: (array: unknown[]) => boolean,
): boolean {
  const seen = new Set<unknown[]>();
  const pending = [root];
  while (pending.length > 0) {
    const array = pending.pop()!;
    if (seen.has(array)) continue;
    seen.add(array);
    for (let i = 0; i < array.length; i++) {
      const element: unknown = array[i];
      if (element === target) return true;
      if (Array.isArray(element) && owned(element)) pending.push(element);
    }
  }
  return false;
}

/**
 * Relaxed mode only: default nested host-to-interpreted entries (a callback
 * that calls host code that calls back, or a component rendering a
 * component). Derived from measured stack headroom:
 *
 * Method: Node 26 in a vitest fork (V8's default ~984 KB stack, the limit
 * Chrome's V8 also applies to a page's main thread), `relaxedHarness` with
 * `maxEntryDepth` lifted, recursion until the stack overflows. A plain JS
 * frame recursion reaches 10,258 frames. Nested entries reached before
 * overflow, by host frames added per re-entry:
 *
 *   callback body                     0 host   40 host   80 host
 *   `callWith(() => f(n + 1))`        127*     102       71
 *   map + if + for-of + callWith      104      77        58
 *   component rendering a component   177      103 (at 20 host frames: 133)
 *   (* MAX_CALL_DEPTH fired first)
 *
 * Chrome (Google Chrome 149.0.7827.53, headless, through the program probe:
 * `program-cost.test.ts` "finds component nesting headroom", run with
 * `KARST_MEASURE_PROGRAM=1`, 2026-09-30): the production client
 * adapter renders `Tree n={n}` (a component rendering a component, n levels)
 * to n = 155 with `maxEntryDepth` lifted and overflows at 156; the default
 * cap of 32 stops it at n = 10, so a level costs about 3.2 nested entries and
 * the page's headroom is about 500 nested entries of that shape. Native
 * Solid reaches n = 820.
 *
 * 128 (`[HUMAN]` 2026-09-30, backlog #1013) gives about 40 component levels
 * in Chrome, about 4x below its measured headroom. It is above the worst
 * measured Node row (58), and Firefox and Safari are unmeasured: where a host
 * stack runs out before the cap, the overflow still leaves coded as KST_HOST_STACK_EXHAUSTED
 * (`stackAbort`), never as an uncoded error. `maxEntryDepth` overrides the
 * default.
 */
const MAX_ENTRY_DEPTH = 128;

export interface RunOptions {
  /** Explicit step budget… */
  budget?: number;
  /** …or a named budget from `FUEL_BUDGET`. */
  budgetKind?: keyof typeof FUEL_BUDGET;
  /** Pre-existing meter — `pure` inherits the calling meter. */
  meter?: FuelMeter;
  /** Values crossing into the node — deep-frozen before binding. */
  inputs?: Record<string, unknown>;
  /**
   * Injected authority — frozen, capability-tainted, 25-step calls.
   * run() declares these as bindings. callClosure() re-crosses the VALUES
   * (taint is per-run) AND additively declares them into the invocation scope
   * so free-identifier spelling of an injected capability name resolves to the
   * per-call injected capability without consuming an authored argument.
   * Capabilities stay injected per-call — never ambient-discovered.
   */
  capabilities?: Record<string, unknown>;
  /** Record a [label, cost] fuel trace (determinism suites). */
  traceFuel?: boolean;
  /** Allocation-observation hook (the metered-axis seam) — observation-only. */
  alloc?: AllocHook;
  /**
   * The instant this run observes, in epoch ms. ABSENT means the tier has no
   * clock and every clock read refuses — that absence is the fence for shared
   * pure nodes, which are evaluated on two hosts and must not
   * disagree. Supplied by the host: a live run passes its own reading, a
   * replayed run passes the recorded one, which is what makes replay reproduce.
   */
  nowMs?: number;
}

export interface RunResult {
  value: unknown;
  fuelUsed: number;
  trace?: readonly TraceEntry[];
}

/**
 * Relaxed crossing mode (`relaxed.ts`). Only
 * the relaxed interpreter entry (`relaxed-entry.ts`) mints one, through
 * {@link createRelaxedInterpreter}; the public constructor refuses any other
 * object.
 */
export interface RelaxedRuntime {
  readonly profile: RelaxedProfileOptions;
  /** The owning interpreter instance lifetime; evaluator-minted reads refuse once it ends. */
  readonly lifetime: ClosureLifetime;
  readonly exposeClosure: (
    closure: Closure,
    frame: InvocationFrame,
    form?: ExposedClosureForm,
  ) => unknown;
  readonly ambient: RelaxedAmbient;
  /** Platform lifecycle interception; imported native function identities remain unchanged. */
  readonly invokeHost?: (
    callable: Function,
    args: readonly unknown[],
    invoke: () => unknown,
    site: RelaxedHostCallSite,
  ) => unknown;
}

/** The validated ambient table: the root of every module scope. */
export interface RelaxedAmbient {
  readonly table: RelaxedAmbientTable;
  /**
   * The instance's host values by row name, its own map. Host rows are stable for the activation;
   * an in-place update replaces frozen-data rows (`Interpreter.replaceAmbientRows`).
   */
  readonly hostValues: Map<string, unknown>;
}

/** Runtimes minted by {@link createRelaxedInterpreter}; nothing else selects relaxed mode. */
const RELAXED_RUNTIMES = new WeakSet<RelaxedRuntime>();

/**
 * This realm's code-evaluating callables. No relaxed host value may be one
 * (`liveIn`). Every adapter reads its ambient table from this realm's
 * `globalThis`; constructors of another realm are not covered.
 */
const REALM_EVALUATORS: ReadonlySet<unknown> = new Set<unknown>([
  Function,
  Object.getPrototypeOf(async function () {}).constructor,
  Object.getPrototypeOf(function* () {}).constructor,
  Object.getPrototypeOf(async function* () {}).constructor,
  // oxlint-disable-next-line eslint/no-eval -- identity reference to deny the realm's eval, never called
  globalThis.eval,
]);

/**
 * The realm's `RegExp` legacy statics. They hold the realm's last match, so one invocation could
 * read another's input (`RegExp.input`, `RegExp.$1`). A read refuses KST_INTERPRETED_FORM_UNSUPPORTED when this realm's
 * `RegExp` is on the holder's chain (`readLive`, `hostGet`): a subclass and `Object.create(RegExp)`
 * reach the same accessors. A getter taken out through `Object.getOwnPropertyDescriptor` or
 * `__lookupGetter__`, then called or defined on another object, is not covered (HRD-432).
 */
const REGEXP_LEGACY_STATICS: ReadonlySet<string> = new Set([
  "input",
  "$_",
  "lastMatch",
  "$&",
  "lastParen",
  "$+",
  "leftContext",
  "$`",
  "rightContext",
  "$'",
  "$1",
  "$2",
  "$3",
  "$4",
  "$5",
  "$6",
  "$7",
  "$8",
  "$9",
]);
const REALM_REGEXP: object = RegExp;

/**
 * Module-private relaxed construction for `instance-runtime.ts`. Not exported
 * from the package index.
 */
export function createRelaxedInterpreter(runtime: RelaxedRuntime): Interpreter {
  RELAXED_RUNTIMES.add(runtime);
  return new Interpreter(runtime);
}

/**
 * One intrinsic element's captured scope (`RelaxedElementScope`): its lexical attachment host, and
 * the scope its JSX evaluated in, the element node and the lifetime of the run that evaluated it,
 * opaque outside this module. Minted only with attachment hooks.
 */
class CapturedElementScope {
  readonly #scope: Scope;
  readonly #node: NormNode;
  readonly #owner: object;
  readonly #lifetime: ClosureLifetime;
  constructor(
    readonly host: unknown,
    scope: Scope,
    node: NormNode,
    owner: object,
    lifetime: ClosureLifetime,
  ) {
    this.#scope = scope;
    this.#node = node;
    this.#owner = owner;
    this.#lifetime = lifetime;
  }
  /** What `owner` captured in `value`; undefined for anything else. */
  static open(
    value: unknown,
    owner: object,
  ):
    | { readonly scope: Scope; readonly node: NormNode; readonly lifetime: ClosureLifetime }
    | undefined {
    return value instanceof CapturedElementScope && value.#owner === owner
      ? { scope: value.#scope, node: value.#node, lifetime: value.#lifetime }
      : undefined;
  }
}

/** One binding an attachment accessor resolved: its read and, for an admitted `let`, its write. */
interface AccessorBinding {
  readonly read: () => unknown;
  readonly write: ((value: unknown) => void) | undefined;
}

/** Scope-private binding names: none is an authorable identifier. */
const RELAXED_PROPS = "%props";
/** A receiver-binding closure's `this`, in its invocation scope. */
const RECEIVER = "%this";
/** A class member's home object (`super` lookups start at its prototype). */
const HOME = "%home";
/** A class constructor invocation's class and `new.target` (`super(...)`). */
const CLASS = "%class";
const NEW_TARGET = "%newTarget";
/** A class evaluation's private names (`PrivateNames`), in its class scope. */
const PRIVATE = "%private";
/** A derived constructor's receiver before `super(...)` returns: reading `this` throws. */
const PENDING_RECEIVER: object = Object.freeze(Object.create(null) as object);
/**
 * Relaxed mode: the `Function.prototype` methods an interpreted function, a method reference and a
 * stdlib callable answer.
 */
const CLOSURE_METHODS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
/** Scalar stdlib functions that read every argument, past their `length`. */
const STDLIB_VARIADIC: ReadonlySet<Function> = new Set([
  Math.hypot,
  Math.max,
  Math.min,
  String.fromCharCode,
  String.fromCodePoint,
]);
const FUNCTION_CALL = Function.prototype.call;
const FUNCTION_APPLY = Function.prototype.apply;
const FUNCTION_BIND = Function.prototype.bind;
const FUNCTION_TO_STRING = Function.prototype.toString;
const REFLECT_APPLY = Reflect.apply;
const REFLECT_CONSTRUCT = Reflect.construct;
const OBJECT_VALUE_OF = Object.prototype.valueOf;

/** `readArrayMember`'s answer for an object that is not an array. */
const NOT_AN_ARRAY: object = Object.freeze({});

/** Functions {@link shapeHandleConversion} shaped: each owns {@link handleToPrimitive}. */
const SHAPED_HANDLES = new WeakSet<Function>();

/**
 * Give a function that stands in for interpreted code {@link handleToPrimitive} as its own
 * `Symbol.toPrimitive`, so no host conversion of it answers the stand-in's own source.
 */
export function shapeHandleConversion(handle: Function): void {
  // A handle is shaped once per exposure, on hot paths: the own-key test allocates no descriptor.
  if (Object.hasOwn(handle, Symbol.toPrimitive)) {
    const descriptor = Object.getOwnPropertyDescriptor(handle, Symbol.toPrimitive);
    if (descriptor !== undefined && descriptor.configurable !== true) return;
  }
  Object.defineProperty(handle, Symbol.toPrimitive, HANDLE_TO_PRIMITIVE_DESCRIPTOR);
  SHAPED_HANDLES.add(handle);
}

/**
 * Define a shaped handle's own `length` or `name` as native: non-writable, non-enumerable,
 * configurable. A non-configurable own one stays; one that already reads so is left as is.
 */
function shapeHandleProperty(handle: Function, key: "length" | "name", value: unknown): void {
  const descriptor = Object.getOwnPropertyDescriptor(handle, key);
  if (
    descriptor !== undefined &&
    (descriptor.configurable !== true ||
      (descriptor.writable === false &&
        descriptor.enumerable === false &&
        Object.is(descriptor.value, value)))
  )
    return;
  Object.defineProperty(handle, key, {
    value,
    writable: false,
    enumerable: false,
    configurable: true,
  });
}

/** `value` is a function {@link shapeHandleConversion} shaped. */
function isShapedHandle(value: unknown): boolean {
  return typeof value === "function" && SHAPED_HANDLES.has(value);
}

/** Host functions that list a value's own Symbol keys (`Symbol.toPrimitive` on a shaped function). */
const SYMBOL_KEY_LISTINGS: ReadonlySet<unknown> = new Set([
  Object.getOwnPropertySymbols,
  Object.getOwnPropertyDescriptors,
  Reflect.ownKeys,
]);

const FUNCTION_TEXT_REFUSAL =
  "an interpreted function converts to its source text, which the interpreted tier does not have";

/** Statics that construct their receiver when it is a constructor. */
const CONSTRUCTOR_SENSITIVE_STATICS: ReadonlySet<Function> = new Set(
  [
    Array.of,
    Array.from,
    (Array as unknown as Record<string, unknown>).fromAsync,
    ...["resolve", "reject", "all", "allSettled", "any", "race", "withResolvers", "try"].map(
      (name) => (Promise as unknown as Record<string, unknown>)[name],
    ),
  ].filter((fn): fn is Function => typeof fn === "function"),
);
/** Methods whose object result is a new array (`update-guard.ts`: the re-run's own). */
const FRESH_RESULT_METHODS: ReadonlySet<string> = new Set([
  "map",
  "filter",
  "flatMap",
  "slice",
  "concat",
  "flat",
  "splice",
  "toReversed",
  "toSorted",
  "toSpliced",
  "with",
  "split",
]);
/**
 * Realm built-ins that keep nothing they are given (`update-guard.ts`): `reads` reads its receiver
 * and arguments; `writes` also writes its receiver, `writes-first` its first argument.
 */
type RealmEffect = "reads" | "writes" | "writes-first" | "output";
/** A host function's name for a refusal detail. */
function hostFunctionName(fn: Function): string {
  const name: unknown = Reflect.get(fn, "name");
  return typeof name === "string" && name !== "" ? name : "(anonymous)";
}
/**
 * The realm's `Intl` constructors: each copies its locales and options and keeps nothing it is
 * given, so its instance is the statement's own (`guardHostConstruct`).
 */
const INTL_CONSTRUCTORS: ReadonlySet<unknown> = new Set<unknown>(
  [
    "NumberFormat",
    "DateTimeFormat",
    "Collator",
    "PluralRules",
    "RelativeTimeFormat",
    "ListFormat",
    "Segmenter",
    "DisplayNames",
  ].flatMap((name) => {
    const value: unknown = typeof Intl === "object" ? Reflect.get(Intl, name) : undefined;
    return typeof value === "function" ? [value] : [];
  }),
);
/** The `Intl` prototype methods that read their receiver and arguments and keep nothing. */
const INTL_METHOD_NAMES: readonly string[] = [
  "format",
  "formatToParts",
  "formatRange",
  "formatRangeToParts",
  "compare",
  "select",
  "selectRange",
  "resolvedOptions",
  "segment",
  "of",
];
/** `Intl` prototypes whose `format` or `compare` getter answers a bound function, by prototype. */
const INTL_BOUND_GETTERS: ReadonlyMap<unknown, Function> = new Map(
  [...INTL_CONSTRUCTORS].flatMap((constructor) => {
    const prototype = (constructor as { prototype: object }).prototype;
    return ["format", "compare"].flatMap((name) => {
      const get = Reflect.getOwnPropertyDescriptor(prototype, name)?.get;
      return get === undefined ? [] : [[prototype, get] as const];
    });
  }),
);
const REALM_METHODS: ReadonlyMap<unknown, RealmEffect> = (() => {
  const methods = new Map<unknown, RealmEffect>();
  const add = (holder: object, names: readonly string[], effect: RealmEffect): void => {
    for (const name of names) {
      const value: unknown = Reflect.get(holder, name);
      if (typeof value === "function") methods.set(value, effect);
    }
  };
  add(
    Object,
    ["keys", "values", "entries", "hasOwn", "fromEntries", "getOwnPropertyNames", "is"],
    "reads",
  );
  add(Object, ["assign", "defineProperty", "defineProperties", "freeze"], "writes-first");
  add(Array, ["isArray", "from", "of"], "reads");
  add(globalThis, ["Array"], "reads");
  add(JSON, ["stringify", "parse"], "reads");
  add(Math, Object.getOwnPropertyNames(Math), "reads");
  add(Number, Object.getOwnPropertyNames(Number), "reads");
  add(String, ["fromCharCode", "fromCodePoint", "raw"], "reads");
  add(
    globalThis,
    ["String", "Number", "Boolean", "parseInt", "parseFloat", "isNaN", "isFinite"],
    "reads",
  );
  add(globalThis, ["encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI"], "reads");
  add(Date, ["now"], "reads");
  // Output and randomness keep no interpreted state; a fresh start differs either way.
  add(console, Object.getOwnPropertyNames(console), "output");
  if (globalThis.crypto !== undefined) add(globalThis.crypto, ["randomUUID"], "output");
  add(
    String.prototype,
    Object.getOwnPropertyNames(String.prototype).filter((name) => name !== "constructor"),
    "reads",
  );
  add(
    Array.prototype,
    [
      "at",
      "concat",
      "every",
      "filter",
      "find",
      "findIndex",
      "findLast",
      "findLastIndex",
      "flat",
      "flatMap",
      "forEach",
      "includes",
      "indexOf",
      "join",
      "lastIndexOf",
      "map",
      "reduce",
      "reduceRight",
      "slice",
      "some",
      "toReversed",
      "toSorted",
      "toSpliced",
      "with",
    ],
    "reads",
  );
  add(
    Array.prototype,
    ["copyWithin", "fill", "pop", "push", "reverse", "shift", "sort", "splice", "unshift"],
    "writes",
  );
  add(Map.prototype, ["get", "has", "forEach"], "reads");
  add(Map.prototype, ["set", "delete", "clear"], "writes");
  add(Set.prototype, ["has", "forEach"], "reads");
  add(Set.prototype, ["add", "delete", "clear"], "writes");
  // An `Intl` formatter's methods read it and their arguments; its options were copied at
  // construction. `format` and `compare` are getters of a bound function (`intlBoundMethod`).
  for (const constructor of INTL_CONSTRUCTORS) {
    const prototype = (constructor as { prototype: object }).prototype;
    for (const name of INTL_METHOD_NAMES) {
      const descriptor = Reflect.getOwnPropertyDescriptor(prototype, name);
      if (descriptor !== undefined && typeof descriptor.value === "function")
        methods.set(descriptor.value, "reads");
    }
  }
  return methods;
})();
/**
 * In-place update guard: a function the page holds on `console` now is output, as the method it
 * replaced is. A page replaces console methods after this module loaded: the shell's page-event
 * reporter wraps `error` and `warn` while a chat is subscribed, and an error reporter does the
 * same. Looked up only when the table above has no row for the callee.
 */
function consoleMethodNow(callee: Function): RealmEffect | undefined {
  for (const name of Object.getOwnPropertyNames(console))
    if (Reflect.get(console, name) === callee) return "output";
  return undefined;
}
/**
 * In-place update guard: iterating `value` starts over each time (an array, a store proxy over
 * one, a typed array, a Map, Set, `URLSearchParams` or `Headers`). Reads no property.
 */
function restartsIteration(value: object): boolean {
  return (
    Array.isArray(value) ||
    ArrayBuffer.isView(value) ||
    value instanceof Map ||
    value instanceof Set ||
    (typeof URLSearchParams === "function" && value instanceof URLSearchParams) ||
    (typeof Headers === "function" && value instanceof Headers)
  );
}

/** `%IteratorPrototype%`: every built-in iterator and generator inherits it. */
const ITERATOR_PROTOTYPE: object = Object.getPrototypeOf(
  Object.getPrototypeOf([][Symbol.iterator]()),
) as object;
/** Prototypes an object literal, array or function inherits by default: realm built-ins, not state. */
const INTRINSIC_PROTOTYPES: ReadonlySet<unknown> = new Set([
  null,
  Object.prototype,
  Array.prototype,
  Function.prototype,
]);
/** String methods that read and write a RegExp argument's `lastIndex`. */
const REGEXP_METHOD_NAMES: ReadonlySet<string> = new Set([
  "match",
  "matchAll",
  "replace",
  "replaceAll",
  "search",
  "split",
]);
const REGEXP_STRING_METHODS: ReadonlySet<unknown> = new Set<unknown>(
  [...REGEXP_METHOD_NAMES].map((name) => Reflect.get(String.prototype, name) as unknown),
);
/** The `Intl` prototype methods above whose result is new: parts, options, a `Segments` object. */
const FRESH_INTL_RESULTS: readonly unknown[] = [...INTL_CONSTRUCTORS].flatMap((constructor) =>
  ["formatToParts", "formatRangeToParts", "resolvedOptions", "segment"].flatMap((name) => {
    const value = Reflect.getOwnPropertyDescriptor(
      (constructor as { prototype: object }).prototype,
      name,
    )?.value;
    return typeof value === "function" ? [value] : [];
  }),
);
/** Of those, the ones whose result is an array of new objects (`formatToParts`). */
const PAIRS_REALM_RESULTS: ReadonlySet<unknown> = new Set<unknown>([
  Object.entries,
  ...FRESH_INTL_RESULTS.filter((value) => (value as Function).name.endsWith("ToParts")),
]);
/** The realm built-ins above whose result is new. */
const FRESH_REALM_RESULTS: ReadonlySet<unknown> = new Set<unknown>([
  ...FRESH_INTL_RESULTS,
  Object.keys,
  Object.values,
  Object.entries,
  Object.fromEntries,
  Object.getOwnPropertyNames,
  Array,
  Array.from,
  Array.of,
  JSON.parse,
  String.prototype.split,
  ...[
    "concat",
    "filter",
    "flat",
    "flatMap",
    "map",
    "slice",
    "splice",
    "toReversed",
    "toSorted",
    "toSpliced",
    "with",
  ].map((name) => Reflect.get(Array.prototype, name) as unknown),
]);
/** In-place update guard: the objects a parse with a reviver created, by its call's arguments. */
const REVIVED = new WeakMap<readonly unknown[], Set<object>>();
/** Realm constructors that copy their arguments and keep no function (`update-guard.ts`). */
const REALM_COPYING_CONSTRUCTORS: ReadonlySet<unknown> = new Set<unknown>([
  Map,
  Set,
  Date,
  RegExp,
  Error,
  TypeError,
  RangeError,
  globalThis.URL,
  globalThis.URLSearchParams,
]);
/** Relaxed mode: the `Object.prototype` members an authored array answers, run as on a record. */
const ARRAY_OBJECT_MEMBERS: ReadonlySet<string> = new Set([
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "valueOf",
]);
/** Array callbacks whose second argument is the callback's receiver (`thisArg`). */
const THIS_ARG_METHODS: ReadonlySet<string> = new Set([
  "map",
  "flatMap",
  "filter",
  "forEach",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "some",
  "every",
]);
const RELAXED_TEMPLATE_ROOT = "%template:";

/** KST_INTERPRETER_EVALUATION_INVALID refusals of calls bound to an ended lifetime, with that lifetime; see {@link retiredLifetimeOf}. */
const RETIRED_REFUSALS = new WeakMap<object, ClosureLifetime>();

/**
 * A server function's own commit directive, `"use autocommit"` or `"use transaction"` in its body's
 * directive prologue; null when it has none, which the host resolves to the project default.
 */
type ServerCommitV1 = "autocommit" | "transaction" | null;
/** The server function closures, each with its directive: every call crosses the commit boundary. */
const SERVER_COMMITS = new WeakMap<Closure, ServerCommitV1>();

/** Mark `closure`, created from a server function whose body is `body`. */
export function markServerFunction(closure: Closure, body: NormNode): void {
  let commit: ServerCommitV1 = null;
  if (Block.is(body)) {
    for (const statement of Block.statements(body) as readonly NormNode[]) {
      const expression = ExprStmt.is(statement)
        ? (ExprStmt.expression(statement) as NormNode)
        : null;
      if (expression === null || !StrLit.is(expression)) break;
      const text = StrLit.value(expression);
      if (text === "use autocommit" || text === "use transaction") {
        commit = text === "use autocommit" ? "autocommit" : "transaction";
        break;
      }
    }
  }
  SERVER_COMMITS.set(closure, commit);
}

/**
 * The host's commit boundary around a server function call, which decides the callee's mode at run
 * time. `run` runs the call synchronously: on `frame` when the host derived one for the callee
 * (explicit frames), else on the caller's.
 */
export type ServerCommitBoundaryV1 = (
  commit: ServerCommitV1,
  run: (frame?: InvocationFrame) => unknown,
) => unknown;

/** The KST_INTERPRETER_EVALUATION_INVALID refusal of a call bound to an ended lifetime. */
export function retired(lifetime: ClosureLifetime, node?: NormNode, detail?: string): InterpError {
  const refusal = new InterpError(
    "KST_INTERPRETER_EVALUATION_INVALID",
    detail ?? lifetime.refusal ?? "interpreted callable is retired",
    node,
  );
  RETIRED_REFUSALS.set(refusal, lifetime);
  return refusal;
}

function throwRetired(lifetime: ClosureLifetime, node?: NormNode): never {
  throw retired(lifetime, node);
}

/** The ended lifetime a KST_INTERPRETER_EVALUATION_INVALID refusal names: a host recognizes the refusals of its own retired runs. */
export function retiredLifetimeOf(error: unknown): ClosureLifetime | undefined {
  return typeof error === "object" && error !== null ? RETIRED_REFUSALS.get(error) : undefined;
}

/**
 * Relaxed mode: where the host call in progress was made (in-place update).
 * `binding` is the local names, comma-joined in authored
 * order, of the `let`/`const`/`var` declaration whose initializer is exactly
 * this call (`const [n, setN] = createSignal(0)` gives `"n,setN"`), else null.
 * `moduleStatement` is the module-level statement being evaluated, when the
 * call happens during module initialization or an update's re-evaluation.
 */
export interface RelaxedHostCallSite {
  readonly binding: string | null;
  readonly moduleStatement: NormNode | null;
  /**
   * The Router query declaration whose constructor or `withLiveRefresh` wrapper is being
   * evaluated, at module level or directly in a component body; null otherwise.
   */
  readonly nativeDeclaration: NormNode | null;
  readonly callNode: NormNode | null;
  /** Private evaluator evidence used by the instance host to find the owning module. */
  readonly callScope: Scope | null;
}

/** The enclosing component's props as PropRead sees them. */
type RelaxedProps = {
  /** `props: T` form: a root PropRead prints as `props.x`. Destructured: as the local. */
  readonly annotated: boolean;
  readonly props: unknown;
};

/** A run's exposure seam: `form` defaults to `receiver` (`ExposedClosureForm`). */
type ExposeClosure = (closure: Closure, form?: ExposedClosureForm) => unknown;

interface InvocationRunState {
  readonly meter: FuelMeter;
  readonly alloc: AllocHook | undefined;
  readonly nowMs: number | undefined;
  readonly clockBudgetKind: keyof typeof FUEL_BUDGET | undefined;
  readonly frame: InvocationFrame | undefined;
  readonly cancelled: () => boolean;
  readonly taintSet: WeakSet<object>;
  /** Elements whose subtree `validateElementTree` certified, with their parts. */
  readonly validatedElements: WeakMap<NormNode, ElementParts>;
  readonly exposeClosure: ExposeClosure | undefined;
  /** What closures this run creates are bound to; a module declaration's initializer switches it. */
  lifetime: ClosureLifetime | undefined;
  depth: number;
  evalDepth: number;
}

type OutboundEntry = {
  readonly key: string | symbol;
  readonly slot: OutboundSlot;
  readonly enumerable: boolean;
};

type OutboundSlot = {
  readonly source: unknown;
  converted?: unknown;
};

type OutboundFrame =
  | {
      readonly kind: "visit";
      readonly slot: OutboundSlot;
    }
  | {
      readonly kind: "seal";
      readonly copy: object;
      readonly entries: readonly OutboundEntry[];
      readonly tag: "array" | "record";
    };

type Completion =
  | { kind: "normal"; value?: unknown }
  | { kind: "return"; value: unknown }
  | { kind: "break" }
  | { kind: "continue" };

/**
 * Relaxed mode: one suspension of a resumable body. An async body awaits an operand at its `Await`
 * node (or a `for await` step); a generator body yields a value or delegates to an inner iterator
 * (`yield*`) at its `Yield` node.
 */
type AwaitRequest =
  | { readonly kind: "await" | "yield"; readonly value: unknown; readonly node: NormNode }
  | { readonly kind: "delegate"; readonly iterator: DelegateIterator; readonly node: NormNode };
/** A resumable statement run: each `yield` is one suspension, the result its completion. */
type AsyncStatements = Generator<AwaitRequest, Completion, unknown>;
/**
 * What a generator body resumes a `yield` with: the value `next` sent, or a `return` that
 * completes the `yield` statement. A `throw` resumes through the body's own `throw`.
 */
type GeneratorResumption =
  | { readonly kind: "next"; readonly value: unknown }
  | { readonly kind: "return"; readonly value: unknown };
/**
 * The inner iterator of a `yield*`, called inside a generator resumption. Each call returns the
 * inner IteratorResult object; `throw` and `return` give undefined when the inner iterator has none.
 */
type DelegateIterator = {
  readonly next: (value: unknown) => object;
  /** Undefined when the inner iterator has no `throw` (looked up at each call, as natively). */
  readonly throw: (value: unknown) => object | undefined;
  /** Undefined when the inner iterator has no `return`. */
  readonly return: (value: unknown) => object | undefined;
  /** IteratorClose after a `throw` the inner iterator cannot take; its own throw propagates. */
  readonly close: () => void;
};
/** One generator object's resumable state: its body, and the `yield*` it is delegating to. */
type GeneratorState = {
  readonly body: AsyncStatements;
  readonly site: NormNode;
  delegate: DelegateIterator | undefined;
  /** The delegating `Yield` node, while `delegate` is set. */
  delegateNode: NormNode;
};
/** KST_INTERPRETER_EVALUATION_INVALID refusals of retired resumptions (`resumeAsync`, a generator's); see {@link isContinuationRefusal}. */
const CONTINUATION_REFUSALS = new WeakSet<object>();

/**
 * True for the KST_INTERPRETER_EVALUATION_INVALID a retired body's `await` continuation or generator resumption raises
 * before resuming: a refusal, not a fault of the running instance, so a host keeps the instance
 * running.
 */
export function isContinuationRefusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && CONTINUATION_REFUSALS.has(error);
}

/** KST_INTERPRETER_EVALUATION_INVALID refusals of interpreted calls into a retired closure; see {@link isRetiredCallRefusal}. */
const RETIRED_CALL_REFUSALS = new WeakSet<object>();

/**
 * True for the refusal interpreted code met when it called a closure bound to an ended lifetime
 * (`invoke`): a value it reached through live state, not a fault of the host's own ordering.
 */
export function isRetiredCallRefusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && RETIRED_CALL_REFUSALS.has(error);
}

/**
 * The refusal of a call into a closure bound to the ended `lifetime`, marked as one
 * ({@link isRetiredCallRefusal}): interpreted code's own call (`invoke`), or a host's call of an
 * exposed closure (`supersededRefusal`), which interpreted code reached through host code.
 * `detail` replaces the lifetime's own refusal text.
 */
export function retiredCall(
  lifetime: ClosureLifetime,
  node?: NormNode,
  detail?: string,
): InterpError {
  const refusal = retired(lifetime, node, detail);
  RETIRED_CALL_REFUSALS.add(refusal);
  return refusal;
}

type AsyncSettle = {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  /** The async call's Promise these settle. */
  readonly promise: Promise<unknown>;
};
/** What one async call runs: its closure and the lifetime its first segment ran under. */
type AsyncOwner = {
  readonly closure: Closure;
  readonly lifetime: ClosureLifetime | undefined;
};
type AsyncOutcome =
  | { readonly fulfilled: true; readonly value: unknown }
  | { readonly fulfilled: false; readonly reason: unknown };

/**
 * GetIterator(value, async) for `for await`: a live value's own async protocol, or its sync
 * iteration wrapped as CreateAsyncFromSyncIterator wraps it. Each member recodes host throws.
 */
type AsyncIteration = {
  /** Calls `next`: the value the loop awaits for this step. */
  readonly next: () => unknown;
  /** The awaited `next` value as one step. */
  readonly step: (settled: unknown) => { readonly done: boolean; readonly value: unknown };
  /** A rejected step: the sync wrapper closes its iterator, as native closes it on rejection. */
  readonly rejected: () => void;
  /** AsyncIteratorClose's call of `return`: what to await, or undefined when there is none. */
  readonly return: () => { readonly result: unknown } | undefined;
  /** Checks the awaited `return` value of a normal close. */
  readonly returned: (settled: unknown) => void;
};

type EvaluatedReference = {
  readonly value: unknown;
  readonly receiver: unknown;
  readonly hasReceiver: boolean;
};

/**
 * Relaxed mode: one evaluated `ClassDecl`. `minted` is its minted constructor
 * and `prototype` its minted prototype; `closure` is the constructor closure
 * exposed as `minted` (the explicit constructor's, else a bodiless stand-in).
 * Members are installed on `minted` and `prototype`; instance fields
 * initialize on each receiver.
 */
interface MintedClass {
  readonly name: string;
  readonly minted: Function;
  readonly prototype: object;
  readonly derived: boolean;
  readonly closure: Closure;
  readonly explicit: boolean;
  /** Home `prototype`: instance members, the constructor and instance field initializers. */
  readonly instanceScope: Scope;
  readonly instanceFields: readonly ClassFieldSlot[];
  /** Private instance methods and accessors: each receiver gets them before its fields. */
  readonly privateMethods: readonly PrivateName[];
}

/** A field of a class and its key: a computed key evaluated at definition, or a private name. */
interface ClassFieldSlot {
  readonly node: NormNodeOf<"ClassField" | "ClassComputedField">;
  readonly key: PropertyKey | PrivateName;
}

/**
 * Relaxed mode: one `#name` of one class evaluation. Each `evalClassDecl` makes its own, so
 * private state is never shared between evaluations. `holders` has each object that has the name:
 * a field's value per object; a method's or accessor's objects map to `undefined` (the functions
 * are shared). A static name's only holder is the constructor.
 */
interface PrivateName {
  /** `#name`, as native messages print it. */
  readonly name: string;
  readonly className: string;
  readonly isStatic: boolean;
  readonly kind: "field" | "method" | "accessor";
  readonly holders: WeakMap<object, unknown>;
  method?: Closure;
  get?: Closure;
  set?: Closure;
}

/** The private names a class evaluation declares, by name without `#` (`PrivateMember.name`). */
type PrivateNames = Map<string, PrivateName>;

type ResolvedBindingSeed = {
  readonly binding: InvocationBinding;
  readonly value: unknown;
};

/** An optional call's callee; `binding` is the import cell it resolved from. */
type ChainCallee = {
  readonly value: unknown;
  readonly kind: InvocationBindingSlots["kind"] | undefined;
  readonly binding: InvocationBinding | undefined;
};

/** A short-circuited optional chain: `undefined`, with no receiver for an enclosing call. */
const SHORT_CIRCUIT: EvaluatedReference = Object.freeze({
  value: undefined,
  receiver: undefined,
  hasReceiver: false,
});

const NORMAL: Completion = { kind: "normal" };
/** The realm's Promise and `then`, captured at load: `await` builds and subscribes with them. */
const HostPromise = Promise;
const PROMISE_THEN = Promise.prototype.then;
/** Host Promise subscriptions that run their callbacks later: `holdFrame` holds their frame. */
const PROMISE_SUBSCRIPTIONS: ReadonlySet<Function> = new Set([
  PROMISE_THEN,
  Promise.prototype.catch,
  Promise.prototype.finally,
]);
/**
 * Nodes whose body is its own function: an `await` below one belongs to it. `FunctionLike`
 * includes `InlineServerCallableDecl` and `InlineServerFunction`.
 */
const isFunctionBoundary = (node: NormNode): boolean =>
  FunctionLike.is(node) || ComponentDecl.is(node);
const EQUALITY_OPS: ReadonlySet<string> = new Set(["===", "!==", "==", "!="]);

const EMPTY_BINDINGS: Readonly<Record<string, unknown>> = Object.freeze(
  Object.create(null) as Record<string, unknown>,
);

/**
 * The callee of a `Call` as an error message names it: an `Ident`, `Member` or
 * `PropRead` chain as source text, anything else as `expression`.
 */
function calleeText(site: NormNode): string {
  const callee =
    site.kind === "Call" ? Call.callee(site) : site.kind === "New" ? New.callee(site) : undefined;
  return (callee && chainText(callee)) ?? "expression";
}

/** What the run's allocation hook threw (a budget abort), by identity. */
const ALLOC_HOOK_THROWS = new WeakSet<object>();

/**
 * The run's allocation hook, with its throws branded: a charge can land inside
 * a host-trap recoder or `native()` (a raise's charge, a Map pair's), and every
 * recoder passes a branded throw through unchanged, so a budget abort never
 * becomes a catchable or recoded error.
 */
function brandAllocHook(hook: AllocHook | undefined): AllocHook | undefined {
  if (hook === undefined) return undefined;
  return (label, units, node) => {
    try {
      hook(label, units, node);
    } catch (e) {
      if (e !== null && (typeof e === "object" || typeof e === "function"))
        ALLOC_HOOK_THROWS.add(e);
      throw e;
    }
  };
}

function isAllocHookThrow(e: unknown): boolean {
  return (
    e !== null && (typeof e === "object" || typeof e === "function") && ALLOC_HOOK_THROWS.has(e)
  );
}

/**
 * `Number`, `Object` or `Array` of the stdlib: natively callable and constructible, a plain
 * record here, so calling or constructing one is a Karst limitation, not a native `TypeError`.
 */
function callableNamespaceRecord(v: unknown): string | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const kind = stdlibNamespaceKind(v);
  return kind === "Number" || kind === "Object" || kind === "Array" ? kind : undefined;
}

/** `null`, `undefined` or a primitive: where native JS needs an object it throws a `TypeError`. */
function isNonObject(v: unknown): boolean {
  return v === null || (typeof v !== "object" && typeof v !== "function");
}

/** Source text of an `Ident` / `Member` / `PropRead` chain, else undefined. */
function chainText(node: NormNode): string | undefined {
  if (Ident.is(node)) return Ident.name(node);
  if (PropRead.is(node)) return [PropRead.root(node), ...PropRead.path(node)].join(".");
  if (Member.is(node)) {
    const object = chainText(Member.object(node));
    return object === undefined ? undefined : `${object}.${Member.name(node)}`;
  }
  return undefined;
}

/** Name the value in runtime diagnostics — `typeof null === "object"`. */
function describeRuntimeValue(v: unknown): string {
  if (v === null) return "null";
  if (v === undefined) return "undefined";
  if (isAuthoredSetInstance(v)) return "Set";
  if (isAuthoredMapInstance(v)) return "Map";
  return typeOf(v);
}

/**
 * A key an interpreter-owned value does not have. A native member the
 * interpreted tier does not implement (`NATIVE_MEMBER_GAPS`) refuses, so no
 * later `try`/`catch` mistakes the gap for a native `TypeError`; any other key
 * reads `undefined`, as natively.
 */
function missingMember(kind: NativeMemberGapKind, key: string, node: NormNode): undefined {
  if (NATIVE_MEMBER_GAPS[kind].has(key)) {
    const owner =
      kind === "object" ||
      kind === "function" ||
      kind === "array" ||
      kind === "string" ||
      kind === "number" ||
      kind === "boolean"
        ? `${kind[0]!.toUpperCase()}${kind.slice(1)}.prototype`
        : kind;
    err(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      `${owner}.${key} is not available on the interpreted tier`,
      node,
    );
  }
  return undefined;
}

export class Interpreter {
  private readonly stdlibScope: Scope;
  /** Root of linked module scopes: the stdlib, or the relaxed ambient table in relaxed mode. */
  private readonly moduleRoot: Scope;
  /**
   * The module scope created last. A bound native function's closure takes it as its env: it
   * binds nothing, and the env only names this evaluator to the instance.
   */
  private latestModuleScope: Scope | undefined;
  private readonly runStack: InvocationRunState[] = [];
  private readonly linkedExternalPromises = new WeakSet<object>();
  /** Opaque stored-value tokens keep authority provenance on lexical edges, not raw identities. */
  private readonly retainedAuthority = new WeakMap<object, unknown>();
  /** Authority retained by one interpreter-owned object/array property edge. */
  private readonly retainedObjectEdges = new WeakMap<object, Map<PropertyKey, unknown>>();
  /** Authority retained by exact entries in interpreter-owned Set instances. */
  private readonly retainedSetEdges = new WeakMap<object, Set<unknown>>();
  /** Authority retained separately for keys and values in interpreter-owned Map entries. */
  private readonly retainedMapEdges = new WeakMap<
    object,
    Map<unknown, { readonly key: boolean; readonly value: unknown }>
  >();

  /** Relaxed mode only: host values that crossed in by identity (live references). */
  private readonly live = new WeakSet<object>();
  /** Relaxed mode: each generator function's native wrapper (`generatorFunction`). */
  private readonly generatorFunctions = new WeakMap<
    Closure,
    (adapter: Iterable<unknown>) => object
  >();
  /** Relaxed mode only: the server's narrowed ambient records (`process`, `globalThis`) → name. */
  private readonly closedAmbientRecords = new WeakMap<object, string>();
  /** Relaxed mode only: component closures and their ComponentParams node. */
  private readonly components = new WeakMap<Closure, NormNode | null>();
  /** Relaxed mode only: minted class constructor → its class. */
  private readonly mintedClasses = new WeakMap<Function, MintedClass>();
  /** Relaxed mode only: a class's constructor closure → its class. */
  private readonly classOfConstructor = new WeakMap<Closure, MintedClass>();
  /**
   * Relaxed mode only: ordinary objects a minted base constructor created
   * (`createReceiver`). Their member reads and writes walk own descriptors
   * through the minted prototypes in the interpreter (`getMember`).
   */
  private readonly classInstances = new WeakSet<object>();
  /**
   * Relaxed mode: the ambient rows' values (`Math`, `JSON`, `console`): realm built-ins, not state.
   * A frozen-data row's objects are here too (`frozenRowValue`).
   */
  private readonly realmValues = new WeakSet<object>();
  /**
   * Relaxed mode only: objects a host super constructor returned
   * (`hostSuperConstruct`), possibly exotic (a Proxy, a `Map`). Their member
   * reads and writes are the host `[[Get]]`/`[[Set]]`; a minted getter or
   * setter then runs through its exposed callable. Like `classInstances`,
   * they admit the narrow `constructor` read.
   */
  private readonly hostClassInstances = new WeakSet<object>();
  /** Relaxed mode only: exposed host handle → the closure it exposes. */
  private readonly exposedClosures = new WeakMap<object, Closure>();
  /** Relaxed mode only: interpreter-raised binding error → its one host Error. */
  private readonly hostErrors = new WeakMap<object, Error>();
  /** Relaxed mode only: nested host-to-interpreted entries on the current stack. */
  private entryDepth = 0;
  /** Relaxed mode only: the declaration initializer call being evaluated and the binding it initializes. */
  private declarationInitializer: { readonly node: NormNode; readonly binding: string } | undefined;
  /** Relaxed mode only: the binding the host call in progress initializes (`hostCallSite`). */
  private hostCallBinding: string | null = null;
  private hostCallNode: NormNode | null = null;
  private hostCallScope: Scope | null = null;
  private evaluatingScope: Scope | undefined;
  /** Relaxed mode only: the module-level statement being evaluated (`hostCallSite`). */
  private moduleStatement: NormNode | undefined;
  /**
   * The body position of the module statement `initializeModule` last started. A throw leaves it
   * set, so the instance names the statement a refusal escaped (`initializationSiteOf`).
   */
  initializingStatement: number | undefined;
  /** Relaxed mode only: the Router query declaration being evaluated (`hostCallSite`). */
  private nativeDeclaration: NormNode | undefined;
  /** Relaxed mode only: closures a program in-place update replaced, `from → to` (`redirectClosure`). */
  private closureRedirects: WeakMap<Closure, Closure> | undefined;
  /** Relaxed mode only: whether a statement has an `await` of its own function below it. */
  private readonly awaitContainment = new WeakMap<NormNode, boolean>();
  private readonly relaxed: RelaxedRuntime | undefined;
  /** Relaxed mode with attachment hooks only (`RelaxedJsxHost.attachment`). */
  private readonly attachmentHooks: RelaxedAttachmentHooks | undefined;
  /** Attachment hooks: each tagged closure's invocation scope, and its host answer. */
  private readonly scopeHosts = new WeakMap<Scope, unknown>();
  /**
   * Attachment hooks: each function written as a component element's content, with that element
   * (`RelaxedAttachmentHooks.row`).
   */
  private readonly rowTags = new WeakMap<
    Closure,
    { readonly occurrence: RelaxedSourceOccurrence | null; readonly single: boolean }
  >();
  /** Relaxed mode: the table's `import.meta.env` value, which an `ImportMetaEnv` expression reads. */
  private importMetaEnv: unknown;
  /** Relaxed mode, server: the `global-this` row's name and its current frozen record of the rows. */
  private globalThisRow:
    | { readonly name: string; record: Readonly<Record<string, unknown>> }
    | undefined;
  /** Ordinary linked mode: `InstanceEnvironment.comparedAs` (#1010). */
  private readonly comparedAs: ((value: unknown) => unknown) | undefined;
  /** The host's commit boundary around server function calls (application server instances). */
  private serverCommitBoundary: ServerCommitBoundaryV1 | undefined;
  /** The server function the boundary is entering; `invoke` consumes it and runs the call. */
  private boundaryEntered: Closure | undefined;
  setServerCommitBoundary(boundary: ServerCommitBoundaryV1 | undefined): void {
    this.serverCommitBoundary = boundary;
  }
  /** Relaxed instances: the namespace `import(specifier)` evaluated in `scope` fulfils with. */
  private dynamicImport: ((scope: Scope, specifier: unknown, node: NormNode) => object) | undefined;
  setDynamicImport(resolve: (scope: Scope, specifier: unknown, node: NormNode) => object): void {
    this.dynamicImport = resolve;
  }

  /**
   * Relaxed mode: a module namespace object over `keys`, which a native namespace's descriptors
   * match: a Proxy over a null-prototype, non-extensible target with one writable,
   * non-configurable data property per key in code-unit order and a non-writable
   * `Symbol.toStringTag` `"Module"`. `get` and `getOwnPropertyDescriptor` read the export's cell
   * (`cellOf`) on each access under a fresh entry, so the value crosses outbound (a closure as its
   * exposed function) and an in-place update of the cell shows through. `set`, `defineProperty`
   * and `deleteProperty` fail, as on a native namespace.
   */
  moduleNamespace(
    keys: readonly string[],
    cellOf: (key: string) => { read(node?: NormNode): unknown } | undefined,
    node: NormNode,
  ): object {
    const relaxed = this.relaxed!;
    const exported = new Set(keys);
    const target = Object.create(null) as object;
    for (const key of [...keys].sort())
      Object.defineProperty(target, key, {
        value: undefined,
        writable: true,
        enumerable: true,
        configurable: false,
      });
    Object.defineProperty(target, Symbol.toStringTag, { value: "Module" });
    Object.preventExtensions(target);
    const read = (key: string): unknown =>
      this.relaxedEntry(
        node,
        () => {
          const cell =
            cellOf(key) ??
            err(
              "KST_INTERPRETER_EVALUATION_INVALID",
              `namespace export ${key} has no linked cell`,
              node,
            );
          const value = this.readStored(cell.read(node));
          return isInvocationBinding(value) && this.runState.frame !== undefined
            ? this.resolveInvocationBinding(value, node, this.runState)
            : value;
        },
        relaxed.lifetime,
      );
    return new Proxy(target, {
      get: (on, key) =>
        typeof key === "string" && exported.has(key) ? read(key) : Reflect.get(on, key),
      getOwnPropertyDescriptor: (on, key) => {
        const descriptor = Reflect.getOwnPropertyDescriptor(on, key);
        if (descriptor !== undefined && typeof key === "string" && exported.has(key))
          descriptor.value = read(key);
        return descriptor;
      },
      set: () => false,
      defineProperty: () => false,
      deleteProperty: () => false,
    });
  }

  constructor(relaxed?: RelaxedRuntime, comparedAs?: (value: unknown) => unknown) {
    if (relaxed !== undefined && !RELAXED_RUNTIMES.has(relaxed)) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "relaxed crossings are selectable only through the relaxed entry",
      );
    }
    const maxEntryDepth = relaxed?.profile.maxEntryDepth;
    if (
      maxEntryDepth !== undefined &&
      !(Number.isSafeInteger(maxEntryDepth) && maxEntryDepth > 0)
    ) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "relaxed maxEntryDepth must be a positive integer",
      );
    }
    this.relaxed = relaxed;
    this.attachmentHooks = relaxed?.profile.jsx.attachment;
    this.comparedAs = relaxed === undefined ? comparedAs : undefined;
    this.stdlibScope = new Scope();
    const std = makeStdlib(
      (value) => this.isReadonlyValue(value),
      (value) => this.assertReadableValue(value),
    );
    for (const [name, value] of Object.entries(std)) {
      this.stdlibScope.declare(name, value, false);
    }
    this.moduleRoot =
      relaxed === undefined ? this.stdlibScope : this.createAmbientScope(relaxed.ambient, std);
  }

  /**
   * Relaxed mode: the relaxed ambient table as the lexical root.
   * Module and local declarations shadow it; an unlisted name is
   * unbound (KST_UNBOUND_IDENTIFIER_AT_RUNTIME), never a process-global lookup. Rows are immutable, so
   * assigning one refuses. A `global-this` row (the server's `globalThis`) is
   * a frozen record of these same bindings, not the host global object. A
   * `frozen-data` row crosses in like a host value; the `import.meta.env` row
   * is no identifier's binding and is read only by `ImportMetaEnv`.
   */
  private createAmbientScope(
    ambient: RelaxedAmbient,
    std: Readonly<Record<string, unknown>>,
  ): Scope {
    const scope = new Scope();
    const globalRecord = Object.create(null) as Record<string, unknown>;
    for (const row of ambient.table.rows) {
      let value: unknown;
      if (row.source === "stdlib") {
        if (!Object.hasOwn(std, row.name))
          err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            `ambient row ${row.name} names no stdlib value`,
          );
        value = std[row.name];
      } else if (row.source === "host") {
        if (!ambient.hostValues.has(row.name))
          err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            `ambient host value ${row.name} was not supplied`,
          );
        const supplied = ambient.hostValues.get(row.name);
        if (isRelaxedAmbientRealmRead(supplied)) {
          // Minted for client rows only; `globalRecord` serves the server's `global-this` row.
          const { realm, name } = supplied;
          scope.declareCell(
            row.name,
            realmReadBindingCell(realm, name, (node) => this.readLive(realm, name, node)),
          );
          continue;
        }
        value = this.liveIn(supplied);
      } else if (row.source === "frozen-data") {
        if (!ambient.hostValues.has(row.name))
          err("KST_INTERPRETER_EVALUATION_INVALID", `ambient value ${row.name} was not supplied`);
        value = this.frozenRowValue(ambient.table, row.name, ambient.hostValues.get(row.name));
        if (row.name === IMPORT_META_ENV_ROW) {
          this.importMetaEnv = value;
          continue;
        }
      } else {
        value = globalRecord;
        this.closedAmbientRecords.set(globalRecord, "globalThis");
        this.globalThisRow = { name: row.name, record: globalRecord };
      }
      if (value !== null && (typeof value === "object" || typeof value === "function"))
        this.realmValues.add(value);
      scope.declare(row.name, value, false);
      globalRecord[row.name] = value;
    }
    Object.freeze(globalRecord);
    return scope;
  }

  /**
   * A frozen-data row's supplied value as the evaluator binds it: live, the server's `process`
   * closed, and each object of it a realm value. The row is deeply frozen, so no code writes it:
   * the update guard reads it as it reads a realm built-in, not as state host code may have
   * written since.
   */
  private frozenRowValue(table: RelaxedAmbientTable, name: string, supplied: unknown): unknown {
    const value = this.liveIn(supplied);
    if (typeof value !== "object" || value === null) return value;
    if (name === "process" && table.projection === "server")
      this.closedAmbientRecords.set(value, "process");
    const pending: object[] = [value];
    for (let object = pending.pop(); object !== undefined; object = pending.pop()) {
      if (this.realmValues.has(object)) continue;
      this.realmValues.add(object);
      for (const key of Reflect.ownKeys(object)) {
        const held: unknown = Reflect.getOwnPropertyDescriptor(object, key)?.value;
        if (typeof held === "object" && held !== null) pending.push(held);
      }
    }
    return value;
  }

  /**
   * Relaxed mode, in-place update only (instance runtime): bind `rows`, frozen-data rows by name
   * with values validated as at activation, in place of the current ones, as `createAmbientScope`
   * binds them. Code that runs afterwards reads the new rows; a value read earlier stays what it
   * was. The server's `globalThis` record is frozen, so a replaced row it holds takes a new record
   * of the same rows. Returns the undo, which restores every replaced binding exactly; a throw
   * leaves every row as it was.
   */
  replaceAmbientRows(rows: ReadonlyMap<string, unknown>): () => void {
    const relaxed = this.relaxed;
    if (relaxed === undefined)
      return err("KST_INTERPRETER_EVALUATION_INVALID", "ambient rows are a relaxed input");
    const { table, hostValues } = relaxed.ambient;
    const steps: (() => void)[] = [];
    const undo = (): void => {
      for (let index = steps.length - 1; index >= 0; index--) steps[index]!();
    };
    const rebind = (name: string, value: unknown): void => {
      const cell = this.moduleRoot.ownCell(name);
      if (cell === undefined)
        return err("KST_INTERPRETER_EVALUATION_INVALID", `ambient row ${name} has no binding`);
      const previous = swapModuleCellState(cell, { state: "initialized", value, mutable: false });
      steps.push(() => {
        swapModuleCellState(cell, previous);
      });
    };
    try {
      for (const [name, supplied] of rows) {
        const value = this.frozenRowValue(table, name, supplied);
        const previous = hostValues.get(name);
        hostValues.set(name, supplied);
        steps.push(() => {
          hostValues.set(name, previous);
        });
        if (name === IMPORT_META_ENV_ROW) {
          const bound = this.importMetaEnv;
          this.importMetaEnv = value;
          steps.push(() => {
            this.importMetaEnv = bound;
          });
          continue;
        }
        rebind(name, value);
        const held = this.globalThisRow;
        if (held === undefined) continue;
        const running = held.record;
        const record = Object.create(null) as Record<string, unknown>;
        for (const key of Object.keys(running))
          record[key] = key === name ? value : key === held.name ? record : running[key];
        Object.freeze(record);
        this.closedAmbientRecords.set(record, "globalThis");
        this.realmValues.add(record);
        held.record = record;
        steps.push(() => {
          held.record = running;
        });
        rebind(held.name, record);
      }
    } catch (error) {
      undo();
      throw error;
    }
    return undo;
  }

  createMeter(budget: number, trace = false): FuelMeter {
    return new FuelMeter(budget, trace);
  }

  /**
   * Fresh linked-module lexical root: the deterministic stdlib, or in relaxed
   * mode the relaxed ambient table.
   */
  createModuleScope(): Scope {
    const scope = this.moduleRoot.child();
    if (this.relaxed !== undefined) scope.markModuleRoot();
    this.latestModuleScope = scope;
    return scope;
  }

  /**
   * Relaxed mode: the closure created directly in a module scope whose
   * invocation lexically encloses `scope`, else undefined. A host call's scope
   * names the module-level function whose body contains the call, not the
   * caller that reached it: scopes nest lexically.
   */
  lexicalClosureOf(scope: Scope): Closure | undefined {
    const invoker = scope.nearestInvoker();
    return invoker !== undefined && isClosure(invoker) ? invoker : undefined;
  }

  private get runState(): InvocationRunState {
    const state = this.runStack[this.runStack.length - 1];
    if (state === undefined) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "interpreter execution state is unavailable",
      );
    }
    return state;
  }

  private get meter(): FuelMeter {
    return this.runState.meter;
  }
  private get alloc(): AllocHook | undefined {
    return this.runState.alloc;
  }
  private get nowMs(): number | undefined {
    return this.runState.nowMs;
  }
  private get clockBudgetKind(): keyof typeof FUEL_BUDGET | undefined {
    return this.runState.clockBudgetKind;
  }
  private get taintSet(): WeakSet<object> {
    return this.runState.taintSet;
  }
  private get validatedElements(): WeakMap<NormNode, ElementParts> {
    return this.runState.validatedElements;
  }
  private get depth(): number {
    return this.runState.depth;
  }
  private set depth(value: number) {
    this.runState.depth = value;
  }
  private get evalDepth(): number {
    return this.runState.evalDepth;
  }
  private set evalDepth(value: number) {
    this.runState.evalDepth = value;
  }

  private createRunState(
    meter: FuelMeter,
    opts: Pick<RunOptions, "alloc" | "nowMs" | "budgetKind">,
    frame?: InvocationFrame,
    exposeClosure?: ExposeClosure,
    lifetime?: ClosureLifetime,
  ): InvocationRunState {
    // Relaxed mode: a nested host re-entry continues the enclosing entry's
    // depth counts, so the recursion bounds span host frames too.
    const enclosing =
      this.relaxed === undefined ? undefined : this.runStack[this.runStack.length - 1];
    return {
      meter,
      alloc: brandAllocHook(opts.alloc),
      nowMs: opts.nowMs,
      clockBudgetKind: opts.budgetKind,
      frame,
      cancelled: frame?.cancelled ?? (() => false),
      taintSet: new WeakSet(),
      validatedElements: new WeakMap(),
      exposeClosure,
      lifetime,
      depth: enclosing?.depth ?? 0,
      evalDepth: enclosing?.evalDepth ?? 0,
    };
  }

  /**
   * Relaxed mode: bound nested host-to-interpreted entries interpreter-wide.
   * Each crossing adds host frames the per-entry bounds cannot see, so this
   * refusal (KST_EVALUATION_DEPTH_EXCEEDED, uncatchable) must fire before any host stack limit.
   */
  /** Relaxed mode: count one nested host-to-interpreted entry; pair with `leaveEntryDepth`. */
  private enterEntryDepth(site: NormNode): void {
    if (this.relaxed === undefined) return;
    const limit = this.relaxed.profile.maxEntryDepth ?? MAX_ENTRY_DEPTH;
    if (this.entryDepth >= limit) {
      err("KST_EVALUATION_DEPTH_EXCEEDED", `nested host re-entry depth exceeded (${limit})`, site);
    }
    this.entryDepth++;
  }

  private leaveEntryDepth(): void {
    if (this.relaxed !== undefined) this.entryDepth--;
  }

  /**
   * Relaxed mode backstop at an entry or module-initialization boundary: a
   * host stack overflow in the evaluator's own frames leaves as an
   * uncatchable KST_HOST_STACK_EXHAUSTED abort instead of an uncoded host error. Host frames
   * per re-entry are unbounded, so `maxEntryDepth` cannot exclude it; unlike
   * KST_EVALUATION_DEPTH_EXCEEDED the point where it fires depends on the host stack. Only the
   * engine's own overflow error qualifies (`isHostStackOverflow`): another
   * `RangeError` such as `Invalid string length` keeps its identity.
   */
  private stackAbort(e: unknown, site: NormNode): unknown {
    if (this.relaxed === undefined || !isHostStackOverflow(e)) return e;
    return new InterpError(
      "KST_HOST_STACK_EXHAUSTED",
      "host stack exhausted inside a nested entry",
      site,
    );
  }

  /**
   * A host stack overflow caught where a host call, host callback chain or
   * conversion returns to the evaluator refuses uncatchably (KST_HOST_STACK_EXHAUSTED) in
   * every mode, before any arm that would hand the host error to authored
   * `catch`. Code continuing near the host stack limit is host-stack
   * dependent, as KST_EVALUATION_DEPTH_EXCEEDED is not. This runs after the overflowing frames have
   * unwound; if the check or the refusal still overflows, the raw `RangeError`
   * is itself an uncatchable abort.
   */
  private refuseHostStackOverflow(e: unknown, node: NormNode): void {
    if (isHostStackOverflow(e)) {
      throw new InterpError(
        "KST_HOST_STACK_EXHAUSTED",
        "host stack exhausted in a host call",
        node,
      );
    }
  }

  private withRunState<T>(state: InvocationRunState, operation: () => T): T {
    this.runStack.push(state);
    try {
      return operation();
    } finally {
      this.leaveRunState(state);
    }
  }

  private leaveRunState(state: InvocationRunState): void {
    const popped = this.runStack.pop();
    if (popped !== state) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "interpreter execution state stack corrupted",
      );
    }
  }

  // ── capability taint (per-run) ──────────────────────────────────────────────

  private taint<T>(v: T): T {
    if (v !== null && (typeof v === "object" || typeof v === "function")) {
      this.taintSet.add(v as object);
    }
    return v;
  }

  private isTainted(v: unknown): boolean {
    return (
      v !== null &&
      (typeof v === "object" || typeof v === "function") &&
      this.taintSet.has(v as object)
    );
  }

  /** Retain provenance on a lexical storage edge without wrapping the observable value. */
  private retainForStorage(value: unknown): unknown {
    if (!this.isTainted(value)) return value;
    const token = Object.freeze(Object.create(null) as object);
    this.retainedAuthority.set(token, value);
    return token;
  }

  /** Restore the exact stored identity and reintroduce its authority into this run. */
  private readStored(value: unknown): unknown {
    if (value !== null && typeof value === "object" && this.retainedAuthority.has(value)) {
      return this.taint(this.retainedAuthority.get(value));
    }
    return value;
  }

  /** Record or clear provenance for one mutable interpreter-owned container edge. */
  private retainObjectEdge(container: object, key: PropertyKey, value: unknown): void {
    const current = this.retainedObjectEdges.get(container);
    if (!this.isTainted(value)) {
      current?.delete(key);
      if (current?.size === 0) this.retainedObjectEdges.delete(container);
      return;
    }
    const edges = current ?? new Map<PropertyKey, unknown>();
    edges.set(key, value);
    if (current === undefined) this.retainedObjectEdges.set(container, edges);
  }

  /** Restore provenance from the exact container edge, never from raw identity alone. */
  private readObjectEdge(container: unknown, key: PropertyKey, value: unknown): unknown {
    // Relaxed mode has no capability taint; only the host-shape mapping applies.
    if (this.relaxed !== undefined) return this.relaxedEdgeRead(value);
    if (container !== null && typeof container === "object") {
      const edges = this.retainedObjectEdges.get(container);
      if (edges?.has(key)) {
        const retained = edges.get(key);
        if (retained === value) return this.taint(value);
        // A later write that did not pass through the interpreter invalidated
        // the edge. Never transfer the old authority to a replacement value.
        edges.delete(key);
        if (edges.size === 0) this.retainedObjectEdges.delete(container);
      }
    }
    return this.propagate(container, value);
  }

  /** Append to an evaluator-internal scratch list (argument lists, iteration snapshots). */
  private pushRetained(out: unknown[], value: unknown): void {
    const key = String(out.length);
    out.push(value);
    this.retainObjectEdge(out, key, value);
  }

  /** Append to an authored container: relaxed mode stores a closure as its host function. */
  private pushEdge(out: unknown[], value: unknown): void {
    this.pushRetained(out, this.edgeValue(value));
  }

  private writeArrayEdge(array: unknown[], index: number, value: unknown): void {
    const stored = this.edgeValue(value);
    array[index] = stored;
    this.retainObjectEdge(array, String(index), stored);
  }

  /**
   * Relaxed mode: an authored container crosses out
   * by identity, so host code must see only host-shaped values in it. A
   * closure written into an authored object or array is stored as its exposed
   * host function (one per closure); reads map it back (`relaxedEdgeRead`), so
   * interpreted code still sees the closure itself.
   */
  private edgeValue(value: unknown): unknown {
    if (this.relaxed === undefined) return value;
    if (isMethodRef(value)) return this.detachedMethod(value);
    if (!isClosure(value)) return value;
    return this.exposeClosureHandle(value, closureSlots(value).body, this.runState);
  }

  /**
   * Relaxed mode: a method reference as host code sees it, the native member it names, detached
   * from its receiver as natively (`p.then(xs.push)` calls `push` with no receiver). A member
   * with no native counterpart cannot leave interpreted code.
   */
  private detachedMethod(ref: MethodRef, node?: NormNode): Function {
    return (
      refNativeMethod(ref) ??
      err(
        "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
        `method ${methodRefSlots(ref).method} has no native function to cross to a host`,
        node,
      )
    );
  }

  /**
   * Relaxed mode: a value read out of an authored container. The exposed
   * function of an own closure is the closure; a plain record or array stays
   * interpreted data; any other object (one host code wrote into a container
   * that crossed out) is a live host reference.
   */
  private relaxedEdgeRead(value: unknown): unknown {
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
    const exposed = this.exposedClosures.get(value);
    if (exposed !== undefined) return exposed;
    if (this.live.has(value)) return value;
    let plain: boolean;
    try {
      const proto: unknown = Array.isArray(value) ? Array.prototype : Object.getPrototypeOf(value);
      plain = proto === Array.prototype || proto === Object.prototype || proto === null;
    } catch {
      plain = false;
    }
    return plain ? value : this.liveIn(value);
  }

  private deleteArrayEdge(array: unknown[], index: number): void {
    // oxlint-disable-next-line typescript/no-array-delete -- implements authored `delete` on an array element, which leaves a hole
    delete array[index];
    this.retainObjectEdge(array, String(index), undefined);
  }

  private truncateArrayEdges(array: unknown[], length: number): void {
    const edges = this.retainedObjectEdges.get(array);
    if (edges === undefined) return;
    for (const key of edges.keys()) {
      const index = typeof key === "string" ? asIndex(key) : undefined;
      if (index !== undefined && index >= length) edges.delete(key);
    }
    if (edges.size === 0) this.retainedObjectEdges.delete(array);
  }

  private flattenRetainedArrays(
    source: unknown[],
    depth: number,
    out: unknown[],
    node: NormNode,
  ): void {
    const len = ownArrayLength(source);
    for (let i = 0; i < len; i++) {
      this.chargeArrayWalk(node);
      const element = this.readObjectEdge(source, String(i), source[i]);
      if (depth > 0 && Array.isArray(element)) {
        this.flattenRetainedArrays(element, depth - 1, out, node);
      } else {
        this.pushEdge(out, element);
      }
    }
  }

  private readSetEdge(container: object, value: unknown): unknown {
    if (this.retainedSetEdges.get(container)?.has(value)) return this.taint(value);
    return this.propagate(container, value);
  }

  private retainMapEdge(
    container: object,
    key: unknown,
    value: unknown,
    keyWasPresent: boolean,
  ): void {
    const current = this.retainedMapEdges.get(container);
    const prior = current?.get(key);
    const keyRetained = keyWasPresent ? prior?.key === true : this.isTainted(key);
    const retainedValue = this.isTainted(value) ? value : undefined;
    if (!keyRetained && retainedValue === undefined) {
      current?.delete(key);
      if (current?.size === 0) this.retainedMapEdges.delete(container);
      return;
    }
    const edges = current ?? new Map<unknown, { readonly key: boolean; readonly value: unknown }>();
    edges.set(key, { key: keyRetained, value: retainedValue });
    if (current === undefined) this.retainedMapEdges.set(container, edges);
  }

  private readMapKey(container: object, key: unknown): unknown {
    if (this.retainedMapEdges.get(container)?.get(key)?.key === true) return this.taint(key);
    return this.propagate(container, key);
  }

  private readMapValue(container: object, key: unknown, value: unknown): unknown {
    const edges = this.retainedMapEdges.get(container);
    const retained = edges?.get(key);
    if (retained?.value !== undefined) {
      if (retained.value === value) return this.taint(value);
      if (retained.key) edges?.set(key, { key: true, value: undefined });
      else edges?.delete(key);
      if (edges?.size === 0) this.retainedMapEdges.delete(container);
    }
    return this.propagate(container, value);
  }

  /** A value read out of `container` inherits its authority. */
  private propagate(container: unknown, value: unknown): unknown {
    if (this.isTainted(container)) this.taint(value);
    return value;
  }

  /** A capability endowment is authority only for the current invocation. */
  private crossIn(value: unknown): unknown {
    return this.taint(deepFreeze(value));
  }

  /** A concrete capability result may persist in module/local/closure storage. */
  private crossInResult(value: unknown): unknown {
    if (this.relaxed !== undefined) return this.liveIn(value);
    return this.taint(rebuildIn(value));
  }

  // ── relaxed crossings (relaxed profile) ──────

  /** Host throws keep their identity unless the recoding negative control is on. */
  private get relaxedIdentity(): boolean {
    return this.relaxed !== undefined && this.relaxed.profile.controls?.recodeHostThrows !== true;
  }

  private isLive(value: unknown): boolean {
    return (
      value !== null &&
      (typeof value === "object" || typeof value === "function") &&
      this.live.has(value)
    );
  }

  /**
   * A host value crosses in by identity and is branded live: property reads,
   * writes and calls on it use ordinary JS semantics. Interpreter-owned brands
   * keep their own representation. The mark is per interpreter: an ordinary
   * interpreter never treats the value as live, and its crossings copy it.
   */
  private liveIn(value: unknown): unknown {
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
    // Code-evaluating callables are outside every ambient table:
    // refused here, where every host value enters, whatever read produced it.
    if (REALM_EVALUATORS.has(value))
      err("KST_PROTOTYPE_MEMBER_AT_RUNTIME", "forbidden access to a code-evaluating constructor");
    // Values the evaluator itself sent out come back as themselves.
    const exposed = this.exposedClosures.get(value);
    if (exposed !== undefined) return exposed;
    if (
      isClosure(value) ||
      isMethodRef(value) ||
      isInvocationBinding(value) ||
      isAuthoredDateInstance(value) ||
      isAuthoredSetInstance(value) ||
      isAuthoredMapInstance(value) ||
      isAuthoredErrorInstance(value) ||
      // Stdlib callables stay stdlib whatever path returned them, so their
      // price never depends on history.
      STDLIB_ARG_SPEC.has(value) ||
      CONSTRUCTOR_ROSTER.get(value) !== undefined
    ) {
      return value;
    }
    this.live.add(value);
    return value;
  }

  /**
   * Relaxed mode: an error the interpreter raises itself (a TDZ read, a
   * `const` assignment) is one real host `Error` per raised instance, created
   * where interpreted code first sees it (a `catch` binding) or where it
   * leaves. Its name selects the realm constructor, so `e instanceof
   * TypeError` holds as in native code, and it reports the record's coded
   * origin. The relaxed profile binds `Error` to
   * the host constructor, so authored `new Error()` is already a host value.
   */
  private hostErrorFor(authored: object): Error {
    const existing = this.hostErrors.get(authored);
    if (existing !== undefined) return existing;
    const record = authored as { readonly name: string; readonly message: string };
    const Constructor = this.hostErrorConstructor(record.name);
    const hostError = new Constructor(record.message);
    if (hostError.name !== record.name) hostError.name = record.name;
    this.hostErrors.set(authored, hostError);
    linkRuntimeErrorOrigin(authored, hostError);
    brandRelaxedMinted(hostError);
    this.live.add(hostError);
    return hostError;
  }

  /** The ambient table's error constructor of that name, else this realm's. */
  private hostErrorConstructor(name: string): ErrorConstructor {
    const ambient = this.relaxed?.ambient.hostValues.get(name);
    if (typeof ambient === "function") return ambient as ErrorConstructor;
    return HOST_ERROR_CONSTRUCTORS.get(name) ?? Error;
  }

  /** Relaxed mode: what an interpreted `catch` binds for a caught throw. */
  private caughtValue(value: unknown): unknown {
    return this.relaxed !== undefined && (isBindingError(value) || isAuthoredErrorInstance(value))
      ? this.hostErrorFor(value as object)
      : value;
  }

  /** `toDisplayString`, raising native ToString's TypeError on a Symbol, catchable. */
  private displayText(value: unknown, node: NormNode): string {
    try {
      return toDisplayString(value);
    } catch (e) {
      if (e !== SYMBOL_STRING_CONVERSION) throw e;
      return this.raise(
        "TypeError",
        SYMBOL_STRING_MESSAGE,
        "a Symbol has no string conversion",
        node,
      );
    }
  }

  /**
   * A catchable native-equivalent error (`raiseRuntimeError`), charged as the
   * object literal it allocates.
   */
  private raise(name: RuntimeErrorName, message: string, detail: string, node: NormNode): never {
    this.alloc?.("object", 1, node);
    return raiseRuntimeError(name, message, detail, node);
  }

  /** Relaxed mode resolves a symbolic import cell to its live value before structural use. */
  private relaxedResolve(value: unknown, node: NormNode): unknown {
    return this.relaxed !== undefined && isInvocationBinding(value)
      ? this.resolveInvocationBinding(value, node, this.runState)
      : value;
  }

  /**
   * The value an import cell stands for where a value is observed (an
   * operator, a template part, a stdlib argument; #1010). Ordinary mode
   * resolves it against the current frame through the ordinary crossing
   * (`rebuildIn` and taint, so authority stays priced); flows (locals,
   * containers, arguments, returns, module state) keep the cell, so a
   * captured import still resolves against each later frame. Relaxed mode
   * resolves as `relaxedResolve`. Without a frame the cell is kept.
   */
  private observedValue(value: unknown, node: NormNode): unknown {
    if (this.relaxed !== undefined) return this.relaxedResolve(value, node);
    return isInvocationBinding(value) && this.runState.frame !== undefined
      ? this.resolveInvocationBinding(value, node, this.runState)
      : value;
  }

  /**
   * Ordinary mode: `value` with every import cell nested in an array or
   * authored record resolved as `observedValue` resolves one, copying only
   * the containers on a path to a cell. A container reached again returns
   * what its first visit produced; an edge back into a container still being
   * walked keeps the original, and the serializer's circular-structure
   * TypeError then refuses as KST_INTERPRETED_FORM_UNSUPPORTED. Depth is bounded by MAX_EVAL_DEPTH
   * (KST_EVALUATION_DEPTH_EXCEEDED).
   */
  private deepObserved(
    value: unknown,
    node: NormNode,
    seen: Map<object, unknown>,
    depth: number,
  ): unknown {
    if (isInvocationBinding(value)) return this.observedValue(value, node);
    this.assertReadableValue(value, node);
    if (value === null || typeof value !== "object" || isClosure(value) || isMethodRef(value))
      return value;
    if (depth > MAX_EVAL_DEPTH)
      err(
        "KST_EVALUATION_DEPTH_EXCEEDED",
        `value nested deeper than ${MAX_EVAL_DEPTH} for JSON.stringify`,
        node,
      );
    const known = seen.get(value);
    if (known !== undefined) return known;
    seen.set(value, value);
    if (Array.isArray(value)) {
      let copy: unknown[] | undefined;
      for (let index = 0; index < value.length; index += 1) {
        const element: unknown = value[index];
        const observed = this.deepObserved(element, node, seen, depth + 1);
        if (observed !== element) (copy ??= [...value])[index] = observed;
      }
      if (copy !== undefined) seen.set(value, copy);
      return copy ?? value;
    }
    if (!isOwnEnumerableRecord(value)) return value;
    let copy: Record<string, unknown> | undefined;
    for (const key of Object.keys(value)) {
      const field = (value as Record<string, unknown>)[key];
      const observed = this.deepObserved(field, node, seen, depth + 1);
      if (observed !== field) (copy ??= { ...(value as Record<string, unknown>) })[key] = observed;
    }
    if (copy !== undefined) seen.set(value, copy);
    return copy ?? value;
  }

  /**
   * Ordinary mode: a host function (an imported callable, a capability, a
   * stdlib function) has no string form on the interpreted tier. Native code
   * would produce its source text; the interpreter refuses (KST_INTERPRETED_FORM_UNSUPPORTED) instead
   * of producing a different string (#1010). Arrays are walked as
   * `toDisplayString` joins them, so `${[fn]}` refuses too. Relaxed mode
   * converts natively.
   */
  private refuseHostFunctionText(value: unknown, node: NormNode): void {
    if (this.relaxed !== undefined) return;
    const seen = new Set<unknown>();
    const pending: unknown[] = [value];
    while (pending.length > 0) {
      const item = pending.pop();
      if (typeof item === "function" || isClosure(item) || isMethodRef(item)) {
        err(
          "KST_VALUE_HAS_NO_TEXT",
          "a function cannot be converted to a string on the interpreted tier",
          node,
        );
      }
      if (!Array.isArray(item) || seen.has(item)) continue;
      seen.add(item);
      for (const element of item) pending.push(element);
    }
  }

  /**
   * One array element against a search value, import cells compared by the
   * value they resolve to (#1010). The element is read once by the caller; the
   * same cell on both sides matches without resolving it.
   */
  private importAwareMatch(
    element: unknown,
    cell: unknown,
    search: unknown,
    node: NormNode,
    same: (a: unknown, b: unknown) => boolean,
  ): boolean {
    if (isInvocationBinding(element) && element === cell) return true;
    return same(this.comparedValue(element, node), search);
  }

  /**
   * What an import cell compares by in ordinary mode (`===`, `==`, `switch`,
   * `includes`/`indexOf`; #1010): the host value it resolves to in the current
   * frame, uncopied, so two imports of one export and a host-supplied
   * reference to it compare equal as in native code. An import adapter
   * (`importCallable`) compares as the function it wraps, and a handle the
   * environment minted for a function the instance handed out (`comparedAs`)
   * as that function. It is only compared, never bound. Relaxed mode
   * resolves as `relaxedResolve`. In both modes a method reference (`a.push`)
   * compares as the native function a store detaches it to (`detachedMethod`),
   * so a stored copy equals a fresh read and `[].push === [1].push`, as natively.
   */
  private comparedValue(value: unknown, node: NormNode): unknown {
    if (isMethodRef(value)) return refNativeMethod(value) ?? value;
    if (this.relaxed !== undefined) return this.relaxedResolve(value, node);
    if (!isInvocationBinding(value)) return this.hostComparand(value, node);
    const frame = this.runState.frame;
    if (frame === undefined) return value;
    const slots = invocationBindingSlots(value);
    if (slots === undefined)
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "invocation binding has no private resolver",
        node,
      );
    return importedCallableTarget(this.recodeHostTrap(node, () => slots.resolve(frame)));
  }

  /** A host function compares as the import it stands for: an adapter, or a handle the environment minted. */
  private hostComparand(value: unknown, node: NormNode): unknown {
    if (typeof value !== "function") return value;
    const comparedAs = this.comparedAs;
    const unwrapped =
      comparedAs === undefined ? value : this.recodeHostTrap(node, () => comparedAs(value));
    return importedCallableTarget(unwrapped);
  }

  /**
   * Relaxed host-call throw. Interpreter-minted aborts stay coded and
   * uncatchable, and a host stack overflow refuses KST_HOST_STACK_EXHAUSTED; anything else
   * becomes a catchable InterpretedException carrying the thrown object itself. The negative control restores the message-only
   * recoding of `externalInterpretedException`.
   */
  private hostThrow(e: unknown, node: NormNode): never {
    if (
      isInterpretedException(e) ||
      isAllocHookThrow(e) ||
      isInterpError(e) ||
      isHostDiagnostic(e) ||
      isInterpreterHostAbort(e) ||
      isCallableHandleDiagnostic(e) ||
      isUncaughtThrow(e)
    ) {
      throw e;
    }
    this.refuseHostStackOverflow(e, node);
    if (!this.relaxedIdentity) throw this.externalInterpretedException(e, node);
    throw new InterpretedException(this.liveIn(e), node);
  }

  /** The generic KST_INTERPRETED_FORM_UNSUPPORTED host-throw fallback, identity-preserving in relaxed mode.
   *  A host stack overflow refuses KST_HOST_STACK_EXHAUSTED in either mode. */
  private uncodedHostThrow(e: unknown, node: NormNode): never {
    if (isAllocHookThrow(e)) throw e;
    this.refuseHostStackOverflow(e, node);
    if (this.relaxedIdentity) throw new InterpretedException(this.liveIn(e), node);
    return err("KST_INTERPRETED_FORM_UNSUPPORTED", "uncoded host throw", node);
  }

  /** Remint any trap that fires while walking a host-supplied value. Identity
   *  predicates and `typeof` are trap-free; `Array.isArray` / `Object.keys` /
   *  `[[Get]]` / `Object.hasOwn` on a Proxy are not. */
  private recodeHostTrap<T>(node: NormNode, fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      if (isInterpretedException(e) || isAllocHookThrow(e)) throw e;
      if (isInterpError(e)) throw e;
      if (isHostDiagnostic(e) || isInterpreterHostAbort(e)) throw e;
      return this.uncodedHostThrow(e, node);
    }
  }

  private checkCancelled(node: NormNode): void {
    checkCancellation(this.runState.cancelled, "interpreter invocation cancelled", node);
  }

  run(root: NormNode, opts: RunOptions = {}): RunResult {
    if (root.kind !== "Module")
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `run() expects a Module, got ${root.kind}`,
        root,
      );
    const meter =
      opts.meter ??
      (opts.budget !== undefined
        ? new FuelMeter(opts.budget, opts.traceFuel)
        : opts.budgetKind !== undefined
          ? new FuelMeter(FUEL_BUDGET[opts.budgetKind], opts.traceFuel)
          : err(
              "KST_INTERPRETER_EVALUATION_INVALID",
              "no fuel budget supplied (budget, budgetKind, or meter)",
              root,
            ));
    const state = this.createRunState(meter as FuelMeter, opts);
    return this.withRunState(state, () => {
      try {
        const startFuel = this.meter.used;
        const traceStart = this.meter.trace?.length ?? 0;

        const injected = this.stdlibScope.child();
        // One run() is one crossing: the whole inputs bag shares one intern
        // table, the same way callClosure rebuilds the args array once.
        // Each name is still rebuildIn(value) so a fuel spy can wrap a
        // single input identity (Object.is(value, xs)).
        const inbound = new WeakMap<object, object>();
        for (const [name, value] of Object.entries(opts.inputs ?? {})) {
          injected.declare(
            name,
            this.recodeHostTrap(root, () => rebuildIn(value, inbound)),
            false,
          ); // inputs cross in: rebuilt + frozen, NOT authority
        }
        for (const [name, value] of Object.entries(opts.capabilities ?? EMPTY_BINDINGS)) {
          injected.declare(
            name,
            this.recodeHostTrap(root, () => this.crossIn(value)),
            false,
          ); // capabilities: frozen + tainted
        }

        this.meter.charge("Module", root);
        const scope = injected.child();
        const completion = this.execBody(root, scope);
        const value =
          completion.kind === "normal" || completion.kind === "return"
            ? completion.value
            : undefined;
        return this.finish(value, startFuel, traceStart);
      } catch (e) {
        this.rethrowBoundary(e, root);
      }
    });
  }

  /**
   * Evaluate one already-allocated linked module. Unlike {@link run}, this
   * path does not hoist or declare bindings: the linked initialization plan
   * allocated them first, and function hoists have already initialized
   * their cells. Isolated-wrapper callers never enter this path.
   */
  initializeModule(
    root: NormNode,
    body: readonly NormNode[],
    scope: Scope,
    /**
     * `lifetime`: ordinary mode's instance lifetime, which the closures module initialization
     * creates (`const f = () => …`) are bound to, as hoisted function closures are.
     */
    opts: Pick<RunOptions, "meter" | "alloc"> & { readonly lifetime?: ClosureLifetime },
    /**
     * Relaxed mode only: the activation frame module initialization runs in,
     * so imports and callbacks used at initialization resolve and expose as
     * they do in an invocation.
     */
    initialization?: InvocationFrame,
    /**
     * Relaxed mode only: the lifetime the closures a module declaration's
     * initializer creates (directly or in the calls it makes) are bound to;
     * the instance lifetime when absent. An in-place update retires a
     * declaration's lifetime when it re-evaluates or replaces the declaration.
     */
    declarationLifetime?: (statement: NormNode) => ClosureLifetime | undefined,
  ): RunResult {
    if (root.kind !== "Module") {
      err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `initializeModule() expects a Module, got ${root.kind}`,
        root,
      );
    }
    const meter =
      opts.meter ??
      err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "linked module initialization requires an activation meter",
        root,
      );
    const relaxed = this.relaxed;
    if (initialization !== undefined && relaxed === undefined) {
      err("KST_INTERPRETER_EVALUATION_INVALID", "an initialization frame is a relaxed input", root);
    }
    const state =
      initialization === undefined || relaxed === undefined
        ? this.createRunState(meter, opts, undefined, undefined, opts.lifetime)
        : this.createRunState(
            meter,
            opts,
            initialization,
            (closure, form) => relaxed.exposeClosure(closure, initialization, form),
            relaxed.lifetime,
          );
    return this.withRunState(state, () => {
      try {
        const startFuel = this.meter.used;
        const traceStart = this.meter.trace?.length ?? 0;
        this.meter.charge("Module", root);
        const completion = this.execModuleBody(
          body,
          scope,
          relaxed === undefined ? undefined : declarationLifetime,
        );
        const value =
          completion.kind === "normal" || completion.kind === "return"
            ? completion.value
            : undefined;
        return this.finish(value, startFuel, traceStart);
      } catch (e) {
        this.rethrowBoundary(this.stackAbort(e, root), root);
      }
    });
  }

  /**
   * The instant this run observes. One allowlist: only `handler` and `effect`
   * may see a clock. `memo` / `sharedPureServer` and any unrecognized future
   * kind fail closed (KST_CLOCK_UNAVAILABLE, author: pass time as a parameter). `undefined`
   * kind is treated as clock-bearing — replay's invokeWithOpsFuel and any
   * `budget:`-only call pass a number, not a named kind.
   *
   * A missing or non-finite reading in a clock-bearing context is a host
   * misconfiguration (KST_INTERPRETER_EVALUATION_INVALID), not an author error: the interpreted code is correct
   * and the host forgot to inject the recorded instant. Never falls back to
   * the host wall clock.
   *
   * A capability that returns a timestamp into a memo is not a hole.
   * Time entered as an explicit parameter; shared-pure hosts
   * pass `capabilities: {}` today regardless. Out of scope.
   * The clock is not a capability but a per-run reading a host either
   * supplies or withholds.
   */
  private clockReading(node: NormNode): number {
    const kind = this.clockBudgetKind;
    if (kind !== undefined && kind !== "handler" && kind !== "effect") {
      return err(
        "KST_CLOCK_UNAVAILABLE",
        "this context has no clock; pass time as an explicit parameter",
        node,
      );
    }
    if (this.nowMs === undefined || !Number.isFinite(this.nowMs)) {
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "clock-bearing evaluation was not given a finite recorded reading",
        node,
      );
    }
    return this.nowMs;
  }

  /** RunResult with fuel + trace scoped to THIS run's window (not the meter's history). */
  private finish(value: unknown, startFuel: number, traceStart: number): RunResult {
    const result: RunResult = { value, fuelUsed: this.meter.used - startFuel };
    if (this.meter.trace) result.trace = this.meter.trace.slice(traceStart);
    return result;
  }

  /** Host-side invocation of an interpreted closure (a node boundary). */
  callClosure(closure: unknown, args: readonly unknown[], opts: RunOptions = {}): RunResult {
    if (!isClosure(closure)) {
      return err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `callClosure expects a closure, got ${typeOf(closure)}`,
      );
    }
    const meter =
      opts.meter ??
      (opts.budget !== undefined
        ? new FuelMeter(opts.budget, opts.traceFuel)
        : opts.budgetKind !== undefined
          ? new FuelMeter(FUEL_BUDGET[opts.budgetKind], opts.traceFuel)
          : err(
              "KST_INTERPRETER_EVALUATION_INVALID",
              "no fuel budget supplied (budget, budgetKind, or meter)",
            ));
    const state = this.createRunState(meter as FuelMeter, opts);
    return this.callClosureWithState(closure, args, opts.capabilities ?? EMPTY_BINDINGS, state);
  }

  /**
   * Linked entry. Nested calls retain this exact state. `run` (relaxed
   * in-place update): the lifetime the closures this call creates are bound
   * to, in place of the called closure's own. `receiver` (relaxed only): the
   * `this` host code called a receiver-aware exposed callable with; it crosses
   * in as an argument does. `externalCallback`: an external callback re-entry,
   * whose callable arguments cross as authority. One method, not a wrapper per
   * crossing: this is the per-entry path, and each frame costs host stack per
   * nested entry (`MAX_ENTRY_DEPTH`).
   */
  callClosureInFrame(
    closure: Closure,
    args: readonly unknown[],
    frame: InvocationFrame,
    exposeClosure?: ExposeClosure,
    run?: ClosureLifetime,
    receiver?: unknown,
    externalCallback = false,
  ): RunResult {
    const hostCall: HostReceiverCall | undefined =
      this.relaxed !== undefined && receiver !== null && typeof receiver === "object"
        ? { receiver, closure, owner: this }
        : undefined;
    // A replaced declaration closure runs its successor, under the successor's lifetime.
    closure = this.currentClosure(closure);
    let lifetime = closureSlots(closure).lifetime;
    if (lifetime !== undefined && !lifetime.active)
      lifetime = this.released(lifetime, closure) ?? throwRetired(lifetime);
    if (run !== undefined && !run.active) throw retired(run);
    const state = this.createRunState(
      frame.meter,
      { alloc: frame.alloc, nowMs: frame.nowMs },
      frame,
      exposeClosure,
      run ?? lifetime,
    );
    const site = closureSlots(closure).body;
    if (hostCall !== undefined) HOST_RECEIVER_CALLS.push(hostCall);
    let result: RunResult;
    try {
      result = this.callClosureWithState(
        closure,
        args,
        EMPTY_BINDINGS,
        state,
        externalCallback,
        receiver,
      );
    } finally {
      if (hostCall !== undefined) HOST_RECEIVER_CALLS.pop();
    }
    return this.projectLinkedResult(result, site, state);
  }

  /**
   * Relaxed mode: host code called `closure` as one of `receiver`'s conversion members
   * (`Symbol.toPrimitive`, `toString`, `valueOf`, `toLocaleString`, an array's `join`), so host
   * code is converting it; the receiver is an interpreter-owned array or record or a class
   * instance. Read by own data descriptors along its prototype chain, so no getter runs.
   */
  private isHostConversion(closure: Closure, receiver: object): boolean {
    try {
      const array = Array.isArray(receiver);
      if (
        !(array && !this.isLive(receiver)) &&
        !isOwnEnumerableRecord(receiver) &&
        !this.classInstances.has(receiver)
      )
        return false;
      for (const key of array ? [...CONVERSION_KEYS, "join"] : CONVERSION_KEYS) {
        for (
          let holder: object | null = receiver;
          holder !== null;
          holder = Object.getPrototypeOf(holder) as object | null
        ) {
          const descriptor = Object.getOwnPropertyDescriptor(holder, key);
          if (descriptor === undefined) continue;
          if (
            "value" in descriptor &&
            this.exposedClosures.get(descriptor.value as object) === closure
          )
            return true;
          break;
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  /**
   * Relaxed linked entry through a class's minted constructor (`isClassConstructor`):
   * `[[Construct]]` with `newTarget`, or the native `TypeError` without one. Apart
   * from the plain-call path (`callClosureInFrame`), whose host stack per nested
   * entry it must not grow.
   */
  constructInFrame(
    closure: Closure,
    args: readonly unknown[],
    frame: InvocationFrame,
    exposeClosure: ExposeClosure,
    run: ClosureLifetime | undefined,
    newTarget: unknown,
  ): RunResult {
    const record = this.classOfConstructor.get(closure);
    if (this.relaxed === undefined || record === undefined)
      return err("KST_INTERPRETER_EVALUATION_INVALID", "not a class constructor of this evaluator");
    const lifetime = closureSlots(closure).lifetime;
    if (lifetime !== undefined && !lifetime.active) throw retired(lifetime);
    if (run !== undefined && !run.active) throw retired(run);
    const state = this.createRunState(
      frame.meter,
      { alloc: frame.alloc, nowMs: frame.nowMs },
      frame,
      exposeClosure,
      run ?? lifetime,
    );
    const site = closureSlots(closure).body;
    this.enterEntryDepth(site);
    this.runStack.push(state);
    let result: RunResult;
    try {
      const startFuel = this.meter.used;
      const traceStart = this.meter.trace?.length ?? 0;
      const value = this.constructFromHost(
        record,
        args.map((arg) => this.liveIn(arg)),
        this.liveIn(newTarget),
        site,
      );
      result = this.finish(value, startFuel, traceStart);
    } catch (e) {
      this.rethrowBoundary(this.stackAbort(e, site), site);
    } finally {
      this.leaveRunState(state);
      this.leaveEntryDepth();
    }
    return this.projectLinkedResult(result, site, state);
  }

  /** A class's constructor closure: host code reaches it only through its minted constructor. */
  isClassConstructor(closure: Closure): boolean {
    return this.classOfConstructor.has(closure);
  }

  private projectLinkedResult(
    result: RunResult,
    site: NormNode,
    state: InvocationRunState,
  ): RunResult {
    const projected = this.withRunState(state, () => ({
      ...result,
      value: this.convertOutboundValue(
        result.value,
        site,
        state,
        (closure) => this.exposeClosureHandle(closure, site, state),
        true,
      ),
    }));
    this.guardHandedBack(projected.value);
    return projected;
  }

  /**
   * Host code running outside the guard holds what an interpreted callback returns or throws to
   * it: a Router builder reads it in a re-run; a host call at load may keep and later write it.
   */
  private guardHandedBack(value: unknown): void {
    const guard = GUARD.active;
    if (guard?.mode === "rerun") guard.callbackResult(value, this.guardBuilderWalk);
    else guard?.hostCallbackResult(value, this.guardReachWalk);
  }

  private callClosureWithState(
    closure: Closure,
    args: readonly unknown[],
    capabilities: Readonly<Record<string, unknown>>,
    state: InvocationRunState,
    externalCallback = false,
    receiver?: unknown,
  ): RunResult {
    // The entry-depth and run-state brackets are inline, not `withEntryDepth`
    // and `withRunState` closures: this is the per-entry path, and each
    // wrapper costs two host stack frames per nested entry.
    const site = closureSlots(closure).body;
    this.enterEntryDepth(site);
    this.runStack.push(state);
    try {
      // Taint is per-run, so authority captured at module eval
      // is invisible here unless the invoker re-presents it: re-cross each
      // capability (freeze + taint) so freezing and authority pricing hold on
      // every store-driven invocation, not only the closure-producing run().
      //
      // Bind crossed capabilities into the invocation scope. Bodies that name
      // an injected capability (`function q() { return Cap.service.invoke(...) }`)
      // resolve that binding without consuming an authored argument. This is
      // still per-call endowment, and the parameter frame below shadows
      // like-named capability bindings — including a legitimate parameter named
      // `ctx`.
      const body = closureSlots(closure).body;
      const capBindings = Object.create(null) as Record<string, unknown>;
      for (const [name, value] of Object.entries(capabilities)) {
        capBindings[name] = this.recodeHostTrap(body, () => this.crossIn(value));
      }
      const startFuel = this.meter.used;
      const traceStart = this.meter.trace?.length ?? 0;
      // Host → interpreter is a node boundary: incoming args cross in rebuilt + frozen.
      // One rebuildIn walk so two positional args that are the same host object
      // still compare === (within-crossing intern).
      // Relaxed mode: host arguments cross by identity as live references.
      const frozenArgs =
        this.relaxed !== undefined
          ? args.map((arg) => this.liveIn(arg))
          : this.recodeHostTrap(body, () => rebuildIn(args as unknown[]));
      if (externalCallback && this.relaxed === undefined) {
        this.recodeHostTrap(body, () => this.taintCallbackCallables(frozenArgs));
      }
      const value = this.invoke(
        closure,
        frozenArgs,
        body,
        capBindings,
        state,
        this.relaxed === undefined ? undefined : this.liveIn(receiver),
      );
      return this.finish(value, startFuel, traceStart);
    } catch (e) {
      this.rethrowBoundary(this.stackAbort(e, site), site);
    } finally {
      this.leaveRunState(state);
      this.leaveEntryDepth();
    }
  }

  // ── statements ────────────────────────────────────────────────────────────

  /** Executes a statement list with function declarations hoisted (their scope). */
  private execBody(list: StatementList, scope: Scope): Completion {
    const count = statementCount(list);
    for (let i = 0; i < count; i++) this.predeclareLexical(statementAt(list, i), scope);
    for (let i = 0; i < count; i++) this.hoistFunctionDeclaration(statementAt(list, i), scope);
    // Statements run in this frame: every interpreted call nests a body, so a separate
    // statement-loop frame would cost host stack per re-entry (`MAX_ENTRY_DEPTH`).
    let last: unknown;
    for (let i = 0; i < count; i++) {
      const stmt = statementAt(list, i);
      if (stmt.kind === "FuncDecl") continue;
      const c = this.execStmt(stmt, scope);
      if (c.kind === "return" || c.kind === "break" || c.kind === "continue") return c;
      if (c.value !== undefined || stmt.kind === "ExprStmt") last = c.value;
    }
    return { kind: "normal", value: last };
  }

  /**
   * Allocate a block's direct `let`/`const` binding in its temporal dead
   * zone before any statement runs, as native code does: a read or write
   * before the declaration throws a catchable ReferenceError instead of
   * reaching an outer binding of the same name.
   */
  private predeclareLexical(stmt: NormNode, scope: Scope): void {
    // An arrow component is a `const`.
    if (ComponentDecl.is(stmt) && ComponentDecl.arrow(stmt)) {
      scope.predeclareLexical(ComponentDecl.name(stmt), false, stmt);
      return;
    }
    // A component-scoped Router query or core action is a `const` of its component body.
    if (this.relaxed !== undefined && (RouterServerQueryDecl.is(stmt) || CoreActionDecl.is(stmt))) {
      const native = nativeDataDeclarationParts(stmt);
      if (native !== null) scope.predeclareLexical(native.name, false, stmt);
      return;
    }
    if (stmt.kind !== "VarDecl") return;
    const mutable = VarDecl.declKind(stmt) === "let";
    for (const name of declarationLocalNames(stmt)) scope.predeclareLexical(name, mutable, stmt);
  }

  /** `predeclareLexical` for each of a `for` statement's declarations. */
  private predeclareLexicals(stmts: readonly NormNode[], scope: Scope): void {
    for (const stmt of stmts) this.predeclareLexical(stmt, scope);
  }

  private hoistFunctionDeclaration(stmt: NormNode, scope: Scope): void {
    if (stmt.kind === "FuncDecl") {
      this.refuseCompiledOnlyFunction(stmt);
      this.meter.charge("FuncDecl", stmt);
      const closure = this.makeClosure(stmt, scope);
      scope.declare(FuncDecl.name(stmt), closure, true, stmt);
    } else if (ComponentDecl.is(stmt) && !ComponentDecl.arrow(stmt) && this.relaxed !== undefined) {
      // Relaxed mode: a `function` component declared in a function body hoists like a
      // function declaration, as compiled Solid emits it.
      this.meter.charge("ComponentDecl", stmt);
      this.alloc?.("closure", 1, stmt);
      const closure = this.makeComponentClosure(
        stmt,
        scope,
        this.runState.lifetime ?? this.relaxed.lifetime,
      );
      scope.declare(ComponentDecl.name(stmt), closure, true, stmt);
    }
  }

  /** Top-level evaluate phase for linked modules; declarations already exist as cells. */
  private execModuleBody(
    stmts: readonly NormNode[],
    scope: Scope,
    declarationLifetime?: (statement: NormNode) => ClosureLifetime | undefined,
  ): Completion {
    let last: unknown;
    for (let position = 0; position < stmts.length; position += 1) {
      const stmt = stmts[position]!;
      this.initializingStatement = position;
      GUARD.active?.statement(stmt);
      // Split kind: InlineServerFunction cannot reach here (expression position only; these are statements).
      if (stmt.kind === "FuncDecl" || stmt.kind === "InlineServerCallableDecl") continue;
      // Relaxed mode: an arrow component is a `const`, initialized here; before this
      // statement its binding is in its temporal dead zone.
      if (this.relaxed !== undefined && ComponentDecl.is(stmt) && ComponentDecl.arrow(stmt)) {
        this.meter.charge("ComponentDecl", stmt);
        this.alloc?.("closure", 1, stmt);
        scope.initialize(
          ComponentDecl.name(stmt),
          this.makeComponentClosure(stmt, scope, this.relaxed.lifetime),
          stmt,
        );
        continue;
      }
      // Relaxed mode: `function` components are hoisted like functions, import bindings
      // (named and namespace) already exist as linked alias cells, and type
      // declarations are erased (TypeScript emits nothing for them).
      if (
        this.relaxed !== undefined &&
        (stmt.kind === "ComponentDecl" ||
          ImportDecl.is(stmt) ||
          NamespaceImportDecl.is(stmt) ||
          stmt.kind === "SideEffectImport" ||
          stmt.kind === "TypeAliasDecl" ||
          stmt.kind === "InterfaceDecl" ||
          stmt.kind === "GlobalAugmentation" ||
          stmt.kind === "FuncOverload")
      ) {
        continue;
      }
      const native = this.relaxed === undefined ? null : nativeDataDeclarationParts(stmt);
      if (native !== null) {
        this.meter.charge(stmt.kind, stmt);
        const previousStatement = this.moduleStatement;
        const run = this.runState;
        const previousLifetime = run.lifetime;
        this.moduleStatement = stmt;
        const own = declarationLifetime?.(stmt);
        if (own !== undefined) run.lifetime = own;
        try {
          scope.initialize(native.name, this.evalNativeDeclaration(stmt, native, scope), stmt);
        } finally {
          this.moduleStatement = previousStatement;
          run.lifetime = previousLifetime;
        }
        continue;
      }
      if (this.relaxed !== undefined && ClassDecl.is(stmt)) {
        // A class name binds like `let`: in its temporal dead zone until its class is minted.
        const previousStatement = this.moduleStatement;
        this.moduleStatement = stmt;
        const run = this.runState;
        const previousLifetime = run.lifetime;
        const own = declarationLifetime?.(stmt);
        if (own !== undefined) run.lifetime = own;
        try {
          scope.initialize(ClassDecl.name(stmt), this.evalClassDecl(stmt, scope), stmt);
        } finally {
          this.moduleStatement = previousStatement;
          run.lifetime = previousLifetime;
        }
        continue;
      }
      if (this.relaxed !== undefined && EnumDecl.is(stmt)) {
        // An enum name binds like `let`: in its temporal dead zone until its object is built.
        scope.initialize(EnumDecl.name(stmt), this.evalEnumDecl(stmt), stmt);
        continue;
      }
      if (stmt.kind === "VarDecl") {
        this.meter.charge("VarDecl", stmt);
        const target = VarDecl.target(stmt);
        const initializer = VarDecl.init(stmt);
        const previousStatement = this.moduleStatement;
        if (this.relaxed !== undefined) this.moduleStatement = stmt;
        const run = this.runState;
        const previousLifetime = run.lifetime;
        const own = declarationLifetime?.(stmt);
        if (own !== undefined) run.lifetime = own;
        let value: unknown;
        try {
          value =
            initializer === undefined
              ? undefined
              : this.evalDeclarationInitializer(stmt, initializer, scope);
        } finally {
          this.moduleStatement = previousStatement;
          run.lifetime = previousLifetime;
        }
        // An exported function of a `"use server"` module is a server function.
        if (
          VarDecl.serverExport(stmt) &&
          value instanceof Closure &&
          initializer !== undefined &&
          (Arrow.is(initializer) || FunctionExpr.is(initializer))
        )
          markServerFunction(value, FunctionLike.body(initializer));
        this.bindPattern(
          target,
          value,
          scope,
          VarDecl.declKind(stmt) === "let",
          stmt,
          (name, bound) => {
            scope.initialize(name, bound, stmt);
          },
        );
        continue;
      }
      const previousStatement = this.moduleStatement;
      if (this.relaxed !== undefined) this.moduleStatement = stmt;
      let completion: Completion;
      try {
        completion = this.execStmt(stmt, scope);
      } finally {
        this.moduleStatement = previousStatement;
      }
      if (
        completion.kind === "return" ||
        completion.kind === "break" ||
        completion.kind === "continue"
      ) {
        return completion;
      }
      if (completion.value !== undefined || stmt.kind === "ExprStmt") last = completion.value;
    }
    return { kind: "normal", value: last };
  }

  /**
   * Relaxed mode: a Router data declaration's value, its constructor call then its `withLiveRefresh`
   * (query) or `withOptimism` (action) wrapper, if any. Both host calls report the declaration
   * (`hostCallSite`). A core action is Solid's own value, evaluated as its `const`: its host call
   * names no declaration.
   */
  private evalNativeDeclaration(
    stmt: NormNode,
    native: NonNullable<ReturnType<typeof nativeDataDeclarationParts>>,
    scope: Scope,
  ): unknown {
    if (CoreActionDecl.is(stmt))
      return this.evalDeclarationInitializer(stmt, native.call as NormNode, scope);
    // Both host calls carry the declaration's own scope, so the host finds its declaring module
    // even when a run of another module's view reaches the component.
    const previous = this.nativeDeclaration;
    const previousScope = this.evaluatingScope;
    this.nativeDeclaration = stmt;
    this.evaluatingScope = scope;
    try {
      const inner = this.evalDeclarationInitializer(stmt, native.call as NormNode, scope);
      if (native.liveRefreshLocal !== undefined) {
        return this.evalDeclarationWrapper(
          stmt,
          native.name,
          native.liveRefreshLocal,
          native.liveRefreshOptions as NormNode | undefined,
          inner,
          scope,
        );
      }
      return native.optimismLocal === undefined
        ? inner
        : this.evalDeclarationWrapper(
            stmt,
            native.name,
            native.optimismLocal,
            native.optimismOptions as NormNode | undefined,
            inner,
            scope,
          );
    } finally {
      this.nativeDeclaration = previous;
      this.evaluatingScope = previousScope;
    }
  }

  /**
   * Relaxed mode: a Router query or a core action declared directly in a component body. Every
   * run evaluates it. For the query the host answers its constructor and wrapper calls
   * (`hostCallSite` names the declaration) and keeps one value per installed query binding, so
   * every instance and re-render binds one public query; qualification admits no other position.
   */
  private execNativeDeclarationStatement(stmt: NormNode, scope: Scope): Completion {
    const native = nativeDataDeclarationParts(stmt);
    if (native === null || native.optimismLocal !== undefined) {
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "unsupported native data declaration adapter",
        stmt,
      );
    }
    this.meter.charge(stmt.kind, stmt);
    scope.bindLexical(native.name, this.evalNativeDeclaration(stmt, native, scope), false, stmt);
    return NORMAL;
  }

  /**
   * Relaxed mode: `withLiveRefresh(inner, options?)` of a client Router query declaration or
   * `withOptimism(inner, options)` of a module-level client Router action, the admitted
   * `relaxed-live/v1` wrapper rows. The wrapper is the module's import
   * binding `local`; qualification admits only a direct `karst/reactive-data` import. Its host
   * call site is the declaration itself, so the host correlates a wrapped query.
   */
  private evalDeclarationWrapper(
    stmt: NormNode,
    name: string,
    local: string,
    options: NormNode | undefined,
    inner: unknown,
    scope: Scope,
  ): unknown {
    const wrapper = this.readStored(scope.get(local, stmt));
    const args = options === undefined ? [inner] : [inner, this.evalExpr(options, scope)];
    const previous = this.declarationInitializer;
    this.declarationInitializer = { node: stmt, binding: name };
    try {
      return this.invokeValue(wrapper, args, stmt, this.runState);
    } finally {
      this.declarationInitializer = previous;
    }
  }

  /**
   * A declaration's initializer. Relaxed mode: when it is exactly a call,
   * under erased `as` assertions, that call's host crossing reports the
   * declared binding (`hostCallSite`).
   */
  private evalDeclarationInitializer(stmt: NormNode, initializer: NormNode, scope: Scope): unknown {
    const target = VarDecl.is(stmt) ? VarDecl.target(stmt) : undefined;
    if (target !== undefined && Ident.is(target)) {
      const fn = this.anonymousFunction(initializer);
      if (fn !== undefined) return this.namedFunction(fn, scope, Ident.name(target));
    }
    if (this.relaxed === undefined) return this.evalExpr(initializer, scope);
    let call = initializer;
    for (
      let operand = assertionOperand(call);
      operand !== undefined;
      operand = assertionOperand(call)
    )
      call = operand;
    // Split kind: CollectionDecl cannot reach here (NF records never evaluate collection declarations).
    if (call.kind !== "Call") return this.evalExpr(initializer, scope);
    const previous = this.declarationInitializer;
    this.declarationInitializer = { node: call, binding: declarationLocalNames(stmt).join(",") };
    try {
      return this.evalExpr(initializer, scope);
    } finally {
      this.declarationInitializer = previous;
    }
  }

  /** Depth-guarded statement dispatch — bounds raw tree-walk recursion (metering determinism). */
  private execStmt(node: NormNode, scope: Scope): Completion {
    this.checkCancelled(node);
    if (++this.evalDepth > MAX_EVAL_DEPTH) {
      this.evalDepth--;
      return err(
        "KST_EVALUATION_DEPTH_EXCEEDED",
        `nesting depth exceeded (${MAX_EVAL_DEPTH}) at ${node.kind}`,
        node,
      );
    }
    try {
      return this.execStmtInner(node, scope);
    } finally {
      this.evalDepth--;
    }
  }

  /**
   * An escaping InterpretedException becomes a coded user diagnostic. Identity
   * only — never `instanceof` on this untrusted catch binding. The authored
   * value is projected to a display string; the raw object does not cross.
   * An error the interpreter raised itself reports its KST_INTERPRETED_FORM_UNSUPPORTED origin.
   */
  private rethrowBoundary(e: unknown, site: NormNode): never {
    if (isInterpretedException(e)) {
      // Relaxed mode: the thrown value leaves toward the host as the
      // same value it would be as an argument or result: authored containers
      // and live references by identity, closures exposed, an authored Error
      // as its host Error. Re-entering, each maps back to the original.
      if (this.relaxedIdentity) {
        const thrown = this.relaxedOutbound(e.value, site);
        this.guardHandedBack(thrown);
        throw thrown;
      }
      const origin = runtimeErrorOrigin(e.value);
      if (origin !== undefined) throw origin;
      const external = externalThrowOrigin(e.value) ?? externalThrowOrigin(e);
      if (external !== undefined) throw external.original;
      throw new UncaughtThrow(
        projectThrownValue(e.value),
        { nodeId: e.nodeId, nodeKind: e.nodeKind },
        this.meter.used,
      );
    }
    throw e;
  }

  private execStmtInner(node: NormNode, scope: Scope): Completion {
    switch (node.kind) {
      case "VarDecl": {
        this.meter.charge("VarDecl", node);
        // `let x;` binds undefined, as the module and switch paths already do.
        const initializer = VarDecl.init(node);
        const value =
          initializer === undefined
            ? VarDecl.declKind(node) === "const"
              ? refuseMissingConstInitializer(node)
              : undefined
            : this.evalDeclarationInitializer(node, initializer, scope);
        const mutable = VarDecl.declKind(node) === "let";
        this.bindPattern(VarDecl.target(node), value, scope, mutable, node, (name, bound) => {
          scope.bindLexical(name, bound, mutable, node);
        });
        return NORMAL;
      }
      case "ExprStmt": {
        this.meter.charge("ExprStmt", node);
        return { kind: "normal", value: this.evalExpr(ExprStmt.expression(node), scope) };
      }
      case "Return": {
        this.meter.charge("Return", node);
        const operand = Return.value(node);
        const value = operand === undefined ? undefined : this.evalExpr(operand, scope);
        return { kind: "return", value };
      }
      case "Throw": {
        this.meter.charge("Throw", node);
        // The value is evaluated BEFORE the exception is constructed, so a fuel abort
        // inside the operand aborts as a fuel abort — it does not become a catchable
        // interpreted exception. Ordering is the whole safety property here.
        const value = this.evalExpr(Throw.value(node), scope);
        this.markRelaxedThrow(value);
        throw new InterpretedException(value, node);
      }
      case "Try": {
        this.meter.charge("Try", node);
        const tryBlock = Try.block(node);
        const catchBinding = Try.catchBinding(node);
        const catchBlock = Try.catchBlock(node);
        const finallyBlock = Try.finallyBlock(node);

        // `pending` is LOCAL to this arm. It is deliberately not a new Completion
        // variant: a "throw completion" can only ever exist between these lines, and
        // widening the shared type would force every loop and block arm to answer a
        // question that cannot reach them.
        type Pending = { done: Completion } | { thrown: InterpretedException };
        let pending: Pending;

        try {
          pending = { done: this.execStmt(tryBlock, scope) };
        } catch (e) {
          // THE ESCAPE RULE. Not "is it an InterpError or a HostDiagnostic" — that is
          // an allow-list, and an allow-list fails OPEN on the next error class added.
          // Anything that is not a branded interpreted throw is a host abort: fuel
          // (KST_FUEL_EXHAUSTED), depth (KST_EVALUATION_DEPTH_EXCEEDED), frozen write (KST_FROZEN_VALUE_MUTATED), a Karst limitation,
          // crossing refusal or uncoded host throw (KST_INTERPRETED_FORM_UNSUPPORTED), a capability's
          // HostDiagnostic, or a genuine bug in this file. A native-equivalent runtime
          // error (`raise`: destructuring null, a non-iterable spread, a strict built-in's
          // TypeError) is a branded throw, so `catch` binds it as native JS would.
          // It still runs `finally` (server-lane cleanup) UNLESS the meter is
          // exhausted, and it wins over whatever `finally` completes with.
          // Identity only — never `instanceof` on this untrusted catch binding.
          if (!isInterpretedException(e)) {
            this.runFinallyForAbort(finallyBlock, scope);
            throw e;
          }
          if (catchBlock === undefined) {
            pending = { thrown: e };
          } else {
            // Fresh child for the catch binding only. execStmt(Block) already
            // makes the block's own child, so wrapping try/finally in extra
            // child() scopes would be redundant — but the binding MUST NOT be
            // declared on `scope` (it would leak into the enclosing function
            // and become visible to `finally`, which JS does not).
            const catchScope = scope.child();
            try {
              // Declared into a FRESH child scope, never hoisted: env.ts's binding model
              // has no TDZ slots, so the binding must appear exactly here. MUTABLE (`true`):
              // a JS catch binding is assignable; an immutable one would make
              // `catch (err) { err = "b"; }` throw "Assignment to constant variable.".
              // Inside this try: a destructured binding can itself throw
              // (`catch ({ a })` of null), and `finally` must still run.
              if (catchBinding !== undefined) {
                this.bindPattern(catchBinding, this.caughtValue(e.value), catchScope, true, node);
              }
              pending = { done: this.execStmt(catchBlock, catchScope) };
            } catch (e2) {
              // Host abort raised inside catch: it still runs finally (unless
              // the meter is exhausted). The sketch rethrew e2 bare, which
              // would skip server-lane cleanup on a capability throw in catch.
              if (!isInterpretedException(e2)) {
                this.runFinallyForAbort(finallyBlock, scope);
                throw e2;
              }
              pending = { thrown: e2 };
            }
          }
        }

        if (finallyBlock !== undefined) {
          // Interpreted-exception path. An abrupt `finally` REPLACES whatever was pending,
          // including a pending interpreted throw — JS's rule, and the semantics
          // question left open, resolved this way deliberately and pinned
          // by a test rather than left to fall out.
          const fin = this.execStmt(finallyBlock, scope);
          if (fin.kind !== "normal") return fin;
        }

        if ("thrown" in pending) throw pending.thrown;
        return pending.done;
      }
      case "If": {
        this.meter.charge("If", node);
        const taken = truthy(this.evalExpr(If.test(node), scope))
          ? If.consequent(node)
          : If.alternate(node);
        if (taken === undefined) return NORMAL;
        return this.execStmt(taken, scope);
      }
      case "Block": {
        this.meter.charge("Block", node);
        return this.execBody(node, scope.child());
      }
      case "While": {
        for (;;) {
          this.meter.charge("While", node); // per test
          if (!truthy(this.evalExpr(While.test(node), scope))) return NORMAL;
          const c = this.execStmt(While.body(node), scope);
          if (c.kind === "break") return NORMAL;
          if (c.kind === "return") return c;
          this.meter.chargeLabel("loop-edge", FUEL_SURCHARGE.loopEdge, node);
        }
      }
      case "ForOf": {
        if (ForOf.await(node)) {
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "for await runs only on the resumable path of a relaxed async function or on a " +
              "compiled module vehicle. Reaching this point means admission routed a " +
              "for-await statement to the synchronous interpreter.",
            node,
          );
        }
        this.meter.charge("ForOf", node); // setup
        const iterable = this.relaxedResolve(this.evalExpr(ForOf.iterable(node), scope), node);
        const target = ForOf.target(node);
        const mutable = ForOf.declKind(node) === "let";
        if (this.isLive(iterable) || this.authoredIterable(iterable)) {
          return this.execLiveForOf(node, iterable as object, target, mutable, scope);
        }
        const items: ArrayLike<unknown> = this.recodeHostTrap(node, () =>
          this.materializeIterable(iterable, node),
        );
        for (let i = 0; i < items.length; i++) {
          this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, node);
          const iter = scope.child(); // fresh binding per iteration
          // Iterating a tainted container yields tainted elements.
          this.bindPattern(
            target,
            this.readObjectEdge(items, String(i), items[i]),
            iter,
            mutable,
            node,
          );
          const c = this.execStmt(ForOf.body(node), iter);
          if (c.kind === "break") return NORMAL;
          if (c.kind === "return") return c;
          this.meter.chargeLabel("loop-edge", FUEL_SURCHARGE.loopEdge, node);
        }
        return NORMAL;
      }
      case "For": {
        const declarations = For.initDeclarations(node);
        let loopScope = scope.child();
        const perIterationNames = forPerIterationNames(declarations);
        this.predeclareLexicals(declarations, loopScope);
        for (const declaration of declarations) {
          const c = this.execStmt(declaration, loopScope);
          if (c.kind !== "normal") return c;
        }
        const initExpression = For.initExpression(node);
        if (initExpression !== undefined) this.evalExpr(initExpression, loopScope);
        const test = For.test(node);
        const update = For.update(node);
        const body = For.body(node);
        // A `let` init gets a fresh binding per iteration, copied from the
        // previous one before the update runs, so a body closure keeps its
        // iteration's value (ECMAScript CreatePerIterationEnvironment).
        const nextIteration = (): void => {
          if (perIterationNames.length === 0) return;
          const next = scope.child();
          for (const name of perIterationNames) {
            next.declare(name, loopScope.get(name, node), true, node);
          }
          loopScope = next;
        };
        nextIteration();
        for (;;) {
          this.meter.charge("For", node); // per test, present or absent
          if (test !== undefined && !truthy(this.evalExpr(test, loopScope))) return NORMAL;
          const c = this.execStmt(body, loopScope);
          if (c.kind === "break") return NORMAL;
          if (c.kind === "return") return c;
          nextIteration();
          if (update !== undefined) this.evalExpr(update, loopScope);
          this.meter.chargeLabel("loop-edge", FUEL_SURCHARGE.loopEdge, node);
        }
      }
      case "SwitchStmt": {
        const selected = this.selectSwitchClause(node, scope);
        if (selected === undefined) return NORMAL;
        const { clauses, switchScope, start, chargeClause } = selected;
        for (let i = start; i < clauses.length; i++) {
          chargeClause(i);
          const completion = this.execSwitchStatements(
            switchClauseStatements(clauses[i]!),
            switchScope,
          );
          if (completion.kind === "break") return NORMAL;
          if (completion.kind === "return" || completion.kind === "continue") {
            return completion;
          }
        }
        return NORMAL;
      }
      case "Break":
        this.meter.charge("Break", node);
        return { kind: "break" };
      case "Continue":
        this.meter.charge("Continue", node);
        return { kind: "continue" };
      case "FuncDecl":
        return NORMAL; // hoisted by execBody
      case "ImportDecl":
      case "NamespaceImportDecl":
      case "SideEffectImport":
        // Bindings resolve before evaluation: linked alias cells, or an isolated run's
        // injected endowment. The statement itself evaluates nothing.
        return NORMAL;
      case "ComponentDecl":
        if (this.relaxed === undefined)
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            `unexpected statement kind ${node.kind}`,
            node,
          );
        // An arrow component is initialized here, like the `const` it is; a `function` one is hoisted by execBody.
        if (ComponentDecl.arrow(node)) {
          this.meter.charge("ComponentDecl", node);
          this.alloc?.("closure", 1, node);
          const lifetime = this.runState.lifetime ?? this.relaxed.lifetime;
          scope.initialize(
            ComponentDecl.name(node),
            this.makeComponentClosure(node, scope, lifetime),
            node,
          );
        }
        return NORMAL;
      case "TypeAliasDecl":
      case "InterfaceDecl":
      case "GlobalAugmentation":
      case "FuncOverload":
        // Relaxed mode erases type declarations; ordinary evaluation refuses.
        if (this.relaxed !== undefined) return NORMAL;
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected statement kind ${node.kind}`,
          node,
        );
      case "Fragment":
        // Structural JSX is not a statement. Keep a reached fragment on the
        // same compiled-only refusal path as value-position fragments rather
        // than letting a malformed partition fall through as a no-op.
        return this.refuseCompiledOnlyFragment(node);
      case "RouterServerQueryDecl":
      case "CoreActionDecl":
        if (this.relaxed !== undefined) return this.execNativeDeclarationStatement(node, scope);
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected statement kind ${node.kind}`,
          node,
        );
      default:
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected statement kind ${node.kind}`,
          node,
        );
    }
  }

  /**
   * A host abort runs `finally` for its effects, then wins. It does NOT run
   * when the meter is exhausted — a KST_FUEL_EXHAUSTED quarantine must be immediate
   * and a `finally` body would spend fuel that does not exist. Any completion
   * `finally` produces is discarded: the abort is not a completion it can replace,
   * which is what makes the abort win. A SECOND abort raised inside `finally` is
   * swallowed in favour of the first — the original abort is the diagnosis.
   */
  private runFinallyForAbort(finallyBlock: NormNode | undefined, scope: Scope): void {
    if (finallyBlock === undefined) return;
    if (this.meter.used >= this.meter.budget) return;
    try {
      this.execStmt(finallyBlock, scope);
    } catch {
      /* the pending abort wins */
    }
  }

  /** Allocate every direct switch lexical without evaluating an initializer. */
  private predeclareSwitchLexicals(stmts: readonly NormNode[], scope: Scope): void {
    for (const stmt of stmts) {
      if (
        stmt.kind === "FuncDecl" ||
        Object.prototype.hasOwnProperty.call(HOIST_EXCLUSIONS, stmt.kind)
      ) {
        continue;
      }
      for (const name of declarationLocalNames(stmt)) {
        scope.predeclareLexical(
          name,
          stmt.kind === "VarDecl" && VarDecl.declKind(stmt) === "let",
          stmt,
        );
      }
    }
  }

  /**
   * The switch prelude shared by the synchronous and async statement paths:
   * charge, evaluate the discriminant, instantiate the case block, and find
   * the first clause to run (undefined when none matches and there is no
   * default).
   */
  private selectSwitchClause(
    node: NormNodeOf<"SwitchStmt">,
    scope: Scope,
  ):
    | {
        readonly clauses: readonly NormNode[];
        readonly switchScope: Scope;
        readonly start: number;
        readonly chargeClause: (index: number) => void;
      }
    | undefined {
    this.meter.charge("SwitchStmt", node);
    const discriminantCell = this.evalExpr(SwitchStmt.discriminant(node), scope);
    const discriminant = this.comparedValue(discriminantCell, node);
    const clauses = SwitchStmt.clauses(node);
    const switchScope = scope.child();
    const clauseStatements = clauses.flatMap(switchClauseStatements);
    this.predeclareSwitchLexicals(clauseStatements, switchScope);
    for (const stmt of clauseStatements) this.hoistFunctionDeclaration(stmt, switchScope);
    // The discriminant evaluates first in the enclosing scope. CaseBlock
    // instantiation then completes before any clause test or body runs, so
    // those clauses see every direct declaration through its TDZ cell.

    const charged = new Set<number>();
    const chargeClause = (index: number): void => {
      if (charged.has(index)) return;
      const clause = clauses[index]!;
      this.meter.charge(clause.kind, clause);
      charged.add(index);
    };
    let defaultIndex = -1;
    let start = -1;
    for (let i = 0; i < clauses.length; i++) {
      const clause = clauses[i]!;
      if (Default.is(clause)) {
        defaultIndex = i;
        continue;
      }
      chargeClause(i);
      const test = this.evalExpr(Case.test(clause), switchScope);
      if (
        (isInvocationBinding(test) && test === discriminantCell) ||
        this.comparedValue(test, clause) === discriminant
      ) {
        start = i;
        break;
      }
    }
    if (start < 0) start = defaultIndex;
    if (start < 0) return undefined;
    return { clauses, switchScope, start, chargeClause };
  }

  /** Execute direct clause statements against their already-instantiated cells. */
  private execSwitchStatements(stmts: readonly NormNode[], scope: Scope): Completion {
    for (const stmt of stmts) {
      if (stmt.kind === "FuncDecl") continue;
      if (stmt.kind === "VarDecl") {
        this.meter.charge("VarDecl", stmt);
        const initializer = VarDecl.init(stmt);
        const value = initializer === undefined ? undefined : this.evalExpr(initializer, scope);
        this.bindPattern(
          VarDecl.target(stmt),
          value,
          scope,
          VarDecl.declKind(stmt) === "let",
          stmt,
          (name, bound) => scope.initialize(name, bound, stmt),
        );
        continue;
      }
      const completion = this.execStmt(stmt, scope);
      if (completion.kind !== "normal") return completion;
    }
    return NORMAL;
  }

  // ── async statements (relaxed profile) ────────────────────────────
  //
  // An async function body runs as a host generator over the statement layer.
  // A statement with no `await` below it (an `await` inside a nested function
  // belongs to that function) runs on the synchronous path above, unchanged.
  // A statement that contains one runs here, and every `yield` is one
  // suspension. The suspended generator chain is the continuation stack: for
  // each enclosing block its statement index and scope, for each loop its
  // iteration state and scope, for each `try` which of try, catch and finally
  // is running. Supported expressions retain their evaluated operands on the
  // same continuation stack. Qualification refuses positions whose evaluator
  // stays synchronous; the ordinary interpreted profile is unchanged.
  //
  // The first segment runs inside the call that started it. Each later segment
  // is a fresh host-to-interpreted entry through the profile's `enter`, with
  // its own frame and meter, so fuel is charged per segment and suspension time
  // costs nothing. It runs from a Promise reaction: on the client with no
  // Solid owner or observer, so reads after an `await` are untracked as in
  // native Solid 2; on the server inside the invocation's Node async context.
  // A continuation of a retired instance refuses (KST_INTERPRETER_EVALUATION_INVALID) instead of running.
  // An authored throw rejects the async function's Promise with the thrown
  // value by identity; a host abort (fuel, depth, cancellation, retirement)
  // stays uncatchable: in the first segment it propagates synchronously, in a
  // later one it leaves that entry, so the host sees it, and rejects the
  // Promise with the coded abort.

  /**
   * Whether `node` has a suspension of its own function below it (cached per node): an `await`, a
   * `for await`, or a generator's `yield`.
   */
  private containsAwait(node: NormNode): boolean {
    if (isFunctionBoundary(node)) return false;
    const known = this.awaitContainment.get(node);
    if (known !== undefined) return known;
    // A `for await` suspends at each step and at its iterator's `return`.
    let found =
      node.kind === "Await" || node.kind === "Yield" || (ForOf.is(node) && ForOf.await(node));
    if (!found) {
      const count = childCount(node);
      for (let i = 0; i < count; i++) {
        if (!isRuntimeChild(node, i)) continue;
        const child = childAt(node, i);
        if (isFunctionBoundary(child)) continue;
        if (this.containsAwait(child)) {
          found = true;
          break;
        }
      }
    }
    this.awaitContainment.set(node, found);
    return found;
  }

  /** The body of one async call: parameters bind in the first segment, so their throw rejects. */
  private *asyncInvocation(
    closure: Closure,
    slots: ClosureSlots,
    args: readonly unknown[],
    scope: Scope,
    site: NormNode,
  ): AsyncStatements {
    this.bindInvocationParams(closure, slots, args, scope, site);
    const body = slots.body;
    if (body.kind === "Block") {
      this.meter.charge("Block", body);
      return yield* this.execBodyAsync(body, scope.child(), 0);
    }
    // An async arrow's expression body: `async () => await save()`.
    const value = this.containsAwait(body)
      ? yield* this.evalExprAsync(body, scope)
      : this.evalExpr(body, scope);
    return { kind: "return", value };
  }

  /** Run the first segment in the current entry and return the call's native Promise. */
  private startAsync(body: AsyncStatements, site: NormNode, owner: AsyncOwner): Promise<unknown> {
    GUARD.active?.escape("starts an async function");
    let resolveCall!: (value: unknown) => void;
    let rejectCall!: (reason: unknown) => void;
    const promise = new HostPromise<unknown>((resolve, reject) => {
      resolveCall = resolve;
      rejectCall = reject;
    });
    // The call holds its frame until its Promise settles: its continuations run on that frame.
    let release: (() => void) | undefined;
    const settle: AsyncSettle = {
      resolve: (value) => {
        release?.();
        resolveCall(value);
      },
      reject: (reason) => {
        release?.();
        rejectCall(reason);
      },
      promise,
    };
    // A host value: it crosses out, and back in, by identity.
    this.live.add(promise);
    this.relaxed!.profile.ownPromise?.(promise);
    try {
      const frame = this.runState.frame;
      if (frame !== undefined) release = this.relaxed!.profile.holdFrame?.(frame);
      this.stepAsync(body, () => body.next(), settle, site, owner);
    } catch (e) {
      // A host abort in the first segment leaves synchronously and never settles the Promise.
      release?.();
      throw e;
    }
    return promise;
  }

  /**
   * A native Promise a host call or `new` returned into the instance (a
   * `.then` derivative included) is registered with the host, so a rejection
   * nobody handles is attributed to this instance. `instanceof` walks the
   * prototype chain, so a revoked Proxy's throw recodes as a host trap.
   */
  private ownHostPromise(value: unknown, node: NormNode): unknown {
    if (this.recodeHostTrap(node, () => value instanceof HostPromise))
      this.relaxed!.profile.ownPromise?.(value as Promise<unknown>);
    return value;
  }

  /**
   * Run one segment in the current run state: to the next suspension, which
   * subscribes the continuation, or to completion, which settles the Promise.
   * An authored throw rejects; a host abort leaves as itself.
   */
  private stepAsync(
    body: AsyncStatements,
    resume: () => IteratorResult<AwaitRequest, Completion>,
    settle: AsyncSettle,
    site: NormNode,
    owner: AsyncOwner,
  ): void {
    let next = resume;
    for (;;) {
      let step: IteratorResult<AwaitRequest, Completion>;
      let settled: unknown;
      try {
        step = next();
        if (step.done === true) {
          settled = this.relaxedOutbound(
            step.value.kind === "return" ? step.value.value : undefined,
            site,
          );
        }
      } catch (e) {
        if (!isInterpretedException(e)) throw e;
        settle.reject(this.boundaryThrow(e, site));
        return;
      }
      if (step.done === true) {
        settle.resolve(settled);
        return;
      }
      const request = step.value;
      if (request.kind !== "await")
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "an async body yielded; qualification admits yield only in a generator",
          request.node,
        );
      const { value, node } = request;
      let awaited: Promise<unknown>;
      try {
        awaited = this.awaitable(value, node);
      } catch (e) {
        // A value whose Promise conversion throws throws at the `await`.
        const thrown = this.caughtHostThrow(e, node);
        next = () => body.throw(thrown);
        continue;
      }
      const suspended = this.runState.frame;
      void PROMISE_THEN.call(
        awaited,
        (fulfilled: unknown) =>
          this.resumeAsync(
            body,
            { fulfilled: true, value: fulfilled },
            node,
            settle,
            owner,
            suspended,
          ),
        (reason: unknown) =>
          this.resumeAsync(body, { fulfilled: false, reason }, node, settle, owner, suspended),
      );
      return;
    }
  }

  /**
   * The Promise an `await` waits on, as native `await` builds it
   * (`PromiseResolve(%Promise%, v)`): a native Promise is itself, a thenable
   * is adopted by calling its `then`, any other value fulfills. An authored
   * object stores its methods as exposed host functions, so an interpreted
   * `then` is adopted natively too, entering as any host callback does.
   */
  private awaitable(value: unknown, node: NormNode): Promise<unknown> {
    return HostPromise.resolve(this.relaxedResolve(value, node));
  }

  /**
   * One continuation after settlement: a fresh host-to-interpreted entry
   * through the profile's `enter`. The settled value crosses in live; a
   * rejection reaches the await site as a host throw would (catchable with
   * its identity, or an abort if it is one). If the entry does not reach its
   * next suspension or completion (retirement, the host refusing the entry,
   * an abort), the Promise rejects with that refusal.
   *
   * A continuation of a body a committed in-place update superseded (its
   * closure replaced, or the lifetime it ran under retired) refuses KST_INTERPRETER_EVALUATION_INVALID
   * `superseded-run` instead of resuming the old body against the running
   * revision's bindings. It runs under the lifetime its first segment ran
   * under, so closures it creates retire with that run. `enter` receives the
   * frame the suspended segment ran on (`suspended`).
   */
  private resumeAsync(
    body: AsyncStatements,
    outcome: AsyncOutcome,
    node: NormNode,
    settle: AsyncSettle,
    owner: AsyncOwner,
    suspended: InvocationFrame | undefined,
  ): void {
    const relaxed = this.relaxed!;
    /** The retirement refusal this continuation raised, if it raised one. */
    let refusal: InterpError | undefined;
    try {
      this.enterResumption(
        owner,
        node,
        suspended,
        "the async body this continuation resumes",
        (raised) => {
          refusal = raised;
        },
        () =>
          this.stepAsync(
            body,
            outcome.fulfilled
              ? () => body.next(this.liveIn(outcome.value))
              : () => body.throw(this.caughtHostThrow(outcome.reason, node)),
            settle,
            node,
            owner,
          ),
      );
    } catch (e) {
      if (e === refusal && refusal !== undefined) {
        try {
          relaxed.profile.continuationRefused?.(refusal, settle.promise);
        } catch {
          /* reporting never changes the refusal */
        }
      }
      settle.reject(e);
    }
  }

  /**
   * One host-to-interpreted entry that resumes a suspended body (an `await` continuation or a
   * generator resumption) through the profile's `enter`, with its own frame, meter, run state and
   * entry depth. A body of a retired instance, or one a committed in-place update superseded (its
   * closure replaced, or the lifetime it ran under retired), refuses KST_INTERPRETER_EVALUATION_INVALID instead of resuming
   * against the running revision's bindings; `raised` sees that refusal first, marked as a
   * continuation refusal ({@link isContinuationRefusal}). `body` names the body in the refusal.
   */
  private enterResumption<T>(
    owner: AsyncOwner,
    node: NormNode,
    suspended: InvocationFrame | undefined,
    body: string,
    raised: (refusal: InterpError) => void,
    run: () => T,
  ): T {
    const relaxed = this.relaxed!;
    const refuse = (message: string): InterpError => {
      const refusal = new InterpError("KST_INTERPRETER_EVALUATION_INVALID", message, node);
      CONTINUATION_REFUSALS.add(refusal);
      raised(refusal);
      return refusal;
    };
    return relaxed.profile.enter((frame) => {
      this.enterEntryDepth(node);
      try {
        if (!relaxed.lifetime.active) {
          throw refuse("interpreted callable is retired");
        }
        const own = closureSlots(owner.closure).lifetime;
        let lifetime = owner.lifetime ?? relaxed.lifetime;
        if (
          this.currentClosure(owner.closure) !== owner.closure ||
          (own !== undefined && !own.active) ||
          (owner.lifetime !== undefined && !owner.lifetime.active)
        ) {
          const resumes = this.resumedLifetime(owner, own, lifetime);
          if (resumes === undefined)
            throw refuse(
              `interpreted callable is retired: an in-place update superseded ${body} (superseded-run)`,
            );
          lifetime = resumes;
        }
        checkCancellation(frame.cancelled, "interpreter invocation cancelled", node);
        const state = this.createRunState(
          frame.meter,
          { alloc: frame.alloc, nowMs: frame.nowMs },
          frame,
          (closure, form) => relaxed.exposeClosure(closure, frame, form),
          lifetime,
        );
        this.runStack.push(state);
        try {
          return run();
        } catch (e) {
          throw this.stackAbort(e, node);
        } finally {
          this.leaveRunState(state);
        }
      } finally {
        this.leaveEntryDepth();
      }
    }, suspended);
  }

  // ── generators (relaxed profile) ──────────────────────────────────
  //
  // A sync generator call binds its parameters, runs no body code and returns
  // a native generator object: a per-function `function*` wrapper whose body
  // is `return yield* adapter`, so `next`, `throw`, `return`, the "already
  // running" TypeError and the prototype chain are native. The generator body
  // runs on the resumable path async bodies use. Each adapter call (`next`,
  // `throw`, `return`) is one resumption entry (`enterResumption`): it steps the
  // body to its next `yield`, which passes out as a fresh IteratorResult, or
  // to its end. A `yield*` hands the adapter its inner iterator, and the
  // adapter forwards each resumption to it by kind until it is done.

  /**
   * A sync generator call: parameters bind now (a default's throw throws from the call), and
   * the result is a generator object registered as a live host value.
   */
  private startGenerator(
    closure: Closure,
    slots: ClosureSlots,
    args: readonly unknown[],
    scope: Scope,
    site: NormNode,
    lifetime: ClosureLifetime | undefined,
  ): object {
    this.bindInvocationParams(closure, slots, args, scope, site);
    const state: GeneratorState = {
      body: this.generatorBody(slots.body, scope),
      site,
      delegate: undefined,
      delegateNode: site,
    };
    const owner: AsyncOwner = { closure, lifetime };
    const created = this.runState.frame;
    let generator!: object;
    // As an exposed callable: a resumption inside a run enters on that run's frame (its request,
    // meter and commit context); only one from host code with no run falls back to the frame
    // the generator was created on.
    const resume = (kind: "next" | "throw" | "return", value: unknown): IteratorResult<unknown> =>
      this.enterResumption(
        owner,
        site,
        this.runStack.at(-1)?.frame ?? created,
        "the generator body this resumption resumes",
        () => {},
        () => {
          // Resuming runs the body: a re-run that resumes a kept generator writes it.
          GUARD.active?.object(generator, undefined);
          return this.stepGenerator(state, kind, value);
        },
      );
    const adapter = {
      [Symbol.iterator]() {
        return this;
      },
      next: (value?: unknown): IteratorResult<unknown> => resume("next", value),
      throw: (value?: unknown): IteratorResult<unknown> => resume("throw", value),
      return: (value?: unknown): IteratorResult<unknown> => resume("return", value),
    };
    generator = this.generatorFunction(closure)(adapter);
    this.live.add(generator);
    GUARD.active?.born(generator);
    return generator;
  }

  /** The body of one generator call; it starts at the first `next`. */
  private *generatorBody(body: NormNode, scope: Scope): AsyncStatements {
    if (body.kind !== "Block")
      return err("KST_INTERPRETER_EVALUATION_INVALID", "a generator body is a block", body);
    this.meter.charge("Block", body);
    return yield* this.execBodyAsync(body, scope.child(), 0);
  }

  /** One native `function*` wrapper per generator function: its `prototype` is the objects'. */
  private generatorFunction(closure: Closure): (adapter: Iterable<unknown>) => object {
    let made = this.generatorFunctions.get(closure);
    if (made === undefined) {
      made = function* (adapter: Iterable<unknown>): Generator<unknown, unknown, unknown> {
        return yield* adapter;
      };
      this.generatorFunctions.set(closure, made);
    }
    return made;
  }

  /**
   * One resumption, inside its entry: forward it to the `yield*` in progress, or resume the body
   * at its `yield`. Returns the IteratorResult the adapter gives the native wrapper: a delegated
   * non-done result unchanged, a yielded value, or the body's completion. An authored throw that
   * escapes the body leaves as its thrown value.
   */
  private stepGenerator(
    state: GeneratorState,
    kind: "next" | "throw" | "return",
    value: unknown,
  ): IteratorResult<unknown> {
    const { body, site } = state;
    for (;;) {
      let resume: () => IteratorResult<AwaitRequest, Completion>;
      const delegate = state.delegate;
      if (delegate === undefined) {
        const resumption: GeneratorResumption | undefined =
          kind === "throw" ? undefined : { kind, value: this.liveIn(value) };
        resume =
          resumption === undefined
            ? () => body.throw(this.caughtHostThrow(value, site))
            : () => body.next(resumption);
      } else {
        const node = state.delegateNode;
        this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, node);
        try {
          let result: object | undefined;
          if (kind === "next") result = delegate.next(value);
          else if (kind === "throw") {
            result = delegate.throw(value);
            if (result === undefined) {
              // As the spec's `yield*`: close the inner iterator, then throw a TypeError there.
              delegate.close();
              this.raise(
                "TypeError",
                "The iterator does not provide a 'throw' method",
                "yield* forwarded a throw to an iterator that has no throw method",
                node,
              );
            }
          } else result = delegate.return(value);
          state.delegate = undefined;
          if (result === undefined) {
            // `return` with no inner `return`: the body completes its `yield*` with `return`.
            resume = () => body.next({ kind: "return", value: this.liveIn(value) });
          } else {
            const done = this.hostStep(node, () => Boolean(Reflect.get(result, "done")));
            if (!done) {
              // Re-wrapped, so the native wrapper's own `yield*` reads `done` of a plain object:
              // the inner result's `done` and `value` are each read once.
              state.delegate = delegate;
              return {
                value: this.hostStep(node, () => Reflect.get(result, "value")),
                done: false,
              };
            }
            const resumption: GeneratorResumption = {
              kind: kind === "return" ? "return" : "next",
              value: this.liveIn(this.hostStep(node, () => Reflect.get(result, "value"))),
            };
            resume = () => body.next(resumption);
          }
        } catch (e) {
          if (!isInterpretedException(e)) throw e;
          state.delegate = undefined;
          resume = () => body.throw(e);
        }
      }
      let step: IteratorResult<AwaitRequest, Completion>;
      try {
        step = resume();
      } catch (e) {
        if (!isInterpretedException(e)) throw e;
        throw this.boundaryThrow(e, site);
      }
      if (step.done === true) {
        const completion = step.value;
        return {
          value: this.relaxedOutbound(
            completion.kind === "return" ? completion.value : undefined,
            site,
          ),
          done: true,
        };
      }
      const request = step.value;
      if (request.kind !== "delegate") {
        if (request.kind === "await")
          err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "a generator body awaited; qualification refuses await there",
            request.node,
          );
        return { value: this.relaxedOutbound(request.value, request.node), done: false };
      }
      // A `yield*` starts: its first inner step is `next(undefined)`.
      state.delegate = request.iterator;
      state.delegateNode = request.node;
      kind = "next";
      value = undefined;
    }
  }

  /**
   * A statement-level `yield` or `yield*` (qualification admits no other position): suspends the
   * body with the operand's value, or with a delegation to its iterator, and resolves to how the
   * adapter resumes it. A `throw` resumption throws here, catchable by identity.
   */
  private *yieldAsync(
    node: NormNodeOf<"Yield">,
    scope: Scope,
    depth: number,
  ): Generator<AwaitRequest, GeneratorResumption, unknown> {
    this.meter.charge("Yield", node);
    const operand = Yield.operand(node);
    const value =
      operand === undefined ? undefined : yield* this.evalExprAsync(operand, scope, depth);
    const request: AwaitRequest = Yield.delegate(node)
      ? { kind: "delegate", iterator: this.delegateIterator(value, node), node }
      : { kind: "yield", value, node };
    return (yield request) as GeneratorResumption;
  }

  /**
   * GetIterator for a `yield*` operand, by the dispatch `for…of` uses: a live value or an authored
   * iterable through its `[Symbol.iterator]`; an array (or another authored iterable the
   * interpreter materializes) by index through its edge reads, with no `throw` or `return`.
   */
  private delegateIterator(operand: unknown, node: NormNode): DelegateIterator {
    const iterable = this.relaxedResolve(operand, node);
    if (this.isLive(iterable) || this.authoredIterable(iterable))
      return this.protocolDelegate(iterable as object, node);
    const items = this.recodeHostTrap(node, () => this.materializeIterable(iterable, node));
    let index = 0;
    return {
      next: () => {
        if (index >= items.length) return { value: undefined, done: true };
        const item = this.readObjectEdge(items, String(index), items[index]);
        index += 1;
        return { value: this.relaxedOutbound(item, node), done: false };
      },
      throw: () => undefined,
      return: () => undefined,
      close: () => {},
    };
  }

  /** A `yield*` inner iterator over the iteration protocol; each call recodes host throws. */
  private protocolDelegate(iterable: object, node: NormNode): DelegateIterator {
    const guard = GUARD.active;
    if (guard !== undefined) {
      this.guardIteration(guard, iterable);
      if (!restartsIteration(iterable)) guard.object(iterable, undefined);
    }
    const isObject = (value: unknown): value is object =>
      value !== null && (typeof value === "object" || typeof value === "function");
    const iterator = this.hostStep(node, () => {
      const method = Reflect.get(iterable, Symbol.iterator);
      if (typeof method !== "function") throw new TypeError("object is not iterable");
      const made: unknown = Reflect.apply(method, iterable, []);
      if (!isObject(made))
        throw new TypeError("Result of the Symbol.iterator method is not an object");
      return made;
    });
    const nextMethod = this.hostStep(node, () => Reflect.get(iterator, "next"));
    const call = (method: unknown, value: unknown): object =>
      this.hostStep(node, () => {
        if (typeof method !== "function")
          throw new TypeError(`${String(method)} is not a function`);
        const result: unknown = Reflect.apply(method, iterator, [value]);
        if (!isObject(result))
          throw new TypeError(`Iterator result ${String(result)} is not an object`);
        return result;
      });
    const optional = (name: "throw" | "return"): unknown =>
      this.hostStep(node, () => Reflect.get(iterator, name));
    return {
      next: (value) => call(nextMethod, value),
      throw: (value) => {
        const method = optional("throw");
        return method === undefined || method === null ? undefined : call(method, value);
      },
      return: (value) => {
        const method = optional("return");
        return method === undefined || method === null ? undefined : call(method, value);
      },
      close: () => {
        const method = optional("return");
        if (method !== undefined && method !== null) call(method, undefined);
      },
    };
  }

  /** What `rethrowBoundary` throws for an escaping authored throw: the rejection reason. */
  private boundaryThrow(e: InterpretedException, site: NormNode): unknown {
    try {
      this.rethrowBoundary(e, site);
    } catch (thrown) {
      return thrown;
    }
  }

  /** What a host throw becomes at an interpreted call site: a InterpretedException, or the abort itself. */
  private caughtHostThrow(e: unknown, node: NormNode): unknown {
    try {
      this.hostThrow(e, node);
    } catch (thrown) {
      return thrown;
    }
  }

  /** `execBody` on the resumable path. */
  private *execBodyAsync(list: StatementList, scope: Scope, depth: number): AsyncStatements {
    const count = statementCount(list);
    for (let i = 0; i < count; i++) this.predeclareLexical(statementAt(list, i), scope);
    for (let i = 0; i < count; i++) this.hoistFunctionDeclaration(statementAt(list, i), scope);
    for (let i = 0; i < count; i++) {
      const stmt = statementAt(list, i);
      if (stmt.kind === "FuncDecl" || (ComponentDecl.is(stmt) && !ComponentDecl.arrow(stmt)))
        continue;
      const c = yield* this.execStmtAsync(stmt, scope, depth);
      if (c.kind === "return" || c.kind === "break" || c.kind === "continue") return c;
    }
    return NORMAL;
  }

  /**
   * `execStmt` on the resumable path, with the same charges in the same
   * order. `depth` bounds the resumable nesting (KST_EVALUATION_DEPTH_EXCEEDED) without holding the
   * run state's counter across a suspension.
   */
  private *execStmtAsync(node: NormNode, scope: Scope, depth: number): AsyncStatements {
    if (!this.containsAwait(node)) return this.execStmt(node, scope);
    this.checkCancelled(node);
    if (this.evalDepth + depth >= MAX_EVAL_DEPTH) {
      return err(
        "KST_EVALUATION_DEPTH_EXCEEDED",
        `nesting depth exceeded (${MAX_EVAL_DEPTH}) at ${node.kind}`,
        node,
      );
    }
    const inner = depth + 1;
    switch (node.kind) {
      case "VarDecl": {
        this.meter.charge("VarDecl", node);
        const initializer = VarDecl.init(node);
        let value: unknown;
        const yielded = initializer === undefined ? undefined : positionYield(initializer);
        if (initializer === undefined) value = refuseMissingInitializer(node);
        else if (yielded !== undefined) {
          // `const x = yield v;`: a `return` resumption completes the declaration.
          const resumed = yield* this.yieldAsync(yielded, scope, inner);
          if (resumed.kind === "return") return resumed;
          value = resumed.value;
        } else value = yield* this.evalExprAsync(initializer, scope, inner);
        const mutable = VarDecl.declKind(node) === "let";
        this.bindPattern(VarDecl.target(node), value, scope, mutable, node, (name, bound) => {
          scope.bindLexical(name, bound, mutable, node);
        });
        return NORMAL;
      }
      case "ExprStmt": {
        this.meter.charge("ExprStmt", node);
        const expression = ExprStmt.expression(node);
        const yielded = statementYield(expression);
        if (yielded === undefined) {
          const value = yield* this.evalExprAsync(expression, scope, inner);
          return { kind: "normal", value };
        }
        // `yield v;` or `x = yield v;`: a `return` resumption completes the statement.
        const assign = Assign.is(expression) ? expression : undefined;
        if (assign !== undefined) this.meter.charge("Assign", assign);
        const resumed = yield* this.yieldAsync(yielded, scope, inner);
        if (resumed.kind === "return") return resumed;
        if (assign !== undefined) {
          const target = Assign.target(assign) as NormNodeOf<"Ident">;
          scope.assign(Ident.name(target), this.retainForStorage(resumed.value), expression);
        }
        return { kind: "normal", value: resumed.value };
      }
      case "Return": {
        this.meter.charge("Return", node);
        const operand = Return.value(node);
        // `return yield v;`: the body returns what the adapter resumes it with; a `return`
        // resumption returns its own value, the same completion.
        const yielded = operand === undefined ? undefined : positionYield(operand);
        if (yielded !== undefined) {
          const resumed = yield* this.yieldAsync(yielded, scope, inner);
          return { kind: "return", value: resumed.value };
        }
        return {
          kind: "return",
          value:
            operand === undefined ? undefined : yield* this.evalExprAsync(operand, scope, inner),
        };
      }
      case "Throw": {
        this.meter.charge("Throw", node);
        const value = yield* this.evalExprAsync(Throw.value(node), scope, inner);
        this.markRelaxedThrow(value);
        throw new InterpretedException(value, node);
      }
      case "Block": {
        this.meter.charge("Block", node);
        return yield* this.execBodyAsync(node, scope.child(), inner);
      }
      case "If": {
        this.meter.charge("If", node);
        const taken = truthy(yield* this.evalExprAsync(If.test(node), scope, inner))
          ? If.consequent(node)
          : If.alternate(node);
        if (taken === undefined) return NORMAL;
        return yield* this.execStmtAsync(taken, scope, inner);
      }
      case "While": {
        for (;;) {
          this.meter.charge("While", node);
          if (!truthy(yield* this.evalExprAsync(While.test(node), scope, inner))) return NORMAL;
          const c = yield* this.execStmtAsync(While.body(node), scope, inner);
          if (c.kind === "break") return NORMAL;
          if (c.kind === "return") return c;
          this.meter.chargeLabel("loop-edge", FUEL_SURCHARGE.loopEdge, node);
        }
      }
      case "ForOf": {
        if (ForOf.await(node)) return yield* this.execForAwaitAsync(node, scope, inner);
        this.meter.charge("ForOf", node);
        const iterable = this.relaxedResolve(
          yield* this.evalExprAsync(ForOf.iterable(node), scope, inner),
          node,
        );
        const target = ForOf.target(node);
        const mutable = ForOf.declKind(node) === "let";
        if (this.isLive(iterable) || this.authoredIterable(iterable)) {
          return yield* this.execLiveForOfAsync(
            node,
            iterable as object,
            target,
            mutable,
            scope,
            inner,
          );
        }
        const items: ArrayLike<unknown> = this.recodeHostTrap(node, () =>
          this.materializeIterable(iterable, node),
        );
        for (let i = 0; i < items.length; i++) {
          this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, node);
          const iter = scope.child();
          this.bindPattern(
            target,
            this.readObjectEdge(items, String(i), items[i]),
            iter,
            mutable,
            node,
          );
          const c = yield* this.execStmtAsync(ForOf.body(node), iter, inner);
          if (c.kind === "break") return NORMAL;
          if (c.kind === "return") return c;
          this.meter.chargeLabel("loop-edge", FUEL_SURCHARGE.loopEdge, node);
        }
        return NORMAL;
      }
      case "For": {
        const declarations = For.initDeclarations(node);
        let loopScope = scope.child();
        const perIterationNames = forPerIterationNames(declarations);
        this.predeclareLexicals(declarations, loopScope);
        for (const declaration of declarations) {
          const c = yield* this.execStmtAsync(declaration, loopScope, inner);
          if (c.kind !== "normal") return c;
        }
        const initExpression = For.initExpression(node);
        if (initExpression !== undefined)
          yield* this.evalExprAsync(initExpression, loopScope, inner);
        const test = For.test(node);
        const update = For.update(node);
        const body = For.body(node);
        const nextIteration = (): void => {
          if (perIterationNames.length === 0) return;
          const next = scope.child();
          for (const name of perIterationNames) {
            next.declare(name, loopScope.get(name, node), true, node);
          }
          loopScope = next;
        };
        nextIteration();
        for (;;) {
          this.meter.charge("For", node);
          if (test !== undefined && !truthy(yield* this.evalExprAsync(test, loopScope, inner)))
            return NORMAL;
          const c = yield* this.execStmtAsync(body, loopScope, inner);
          if (c.kind === "break") return NORMAL;
          if (c.kind === "return") return c;
          nextIteration();
          if (update !== undefined) yield* this.evalExprAsync(update, loopScope, inner);
          this.meter.chargeLabel("loop-edge", FUEL_SURCHARGE.loopEdge, node);
        }
      }
      case "Try": {
        this.meter.charge("Try", node);
        const tryBlock = Try.block(node);
        const catchBinding = Try.catchBinding(node);
        const catchBlock = Try.catchBlock(node);
        const finallyBlock = Try.finallyBlock(node);
        // As the synchronous arm, across suspensions: a rejection
        // thrown in at an `await` is caught here like any throw.
        type Pending = { done: Completion } | { thrown: InterpretedException };
        let pending: Pending;
        try {
          pending = { done: yield* this.execStmtAsync(tryBlock, scope, inner) };
        } catch (e) {
          if (!isInterpretedException(e)) {
            this.runFinallyForAbortAsync(finallyBlock, scope);
            throw e;
          }
          if (catchBlock === undefined) {
            pending = { thrown: e };
          } else {
            const catchScope = scope.child();
            try {
              if (catchBinding !== undefined) {
                this.bindPattern(catchBinding, this.caughtValue(e.value), catchScope, true, node);
              }
              pending = { done: yield* this.execStmtAsync(catchBlock, catchScope, inner) };
            } catch (e2) {
              if (!isInterpretedException(e2)) {
                this.runFinallyForAbortAsync(finallyBlock, scope);
                throw e2;
              }
              pending = { thrown: e2 };
            }
          }
        }
        if (finallyBlock !== undefined) {
          const fin = yield* this.execStmtAsync(finallyBlock, scope, inner);
          if (fin.kind !== "normal") return fin;
        }
        if ("thrown" in pending) throw pending.thrown;
        return pending.done;
      }
      case "SwitchStmt": {
        const selected = this.selectSwitchClause(node, scope);
        if (selected === undefined) return NORMAL;
        const { clauses, switchScope, start, chargeClause } = selected;
        for (let i = start; i < clauses.length; i++) {
          chargeClause(i);
          const completion = yield* this.execSwitchStatementsAsync(
            switchClauseStatements(clauses[i]!),
            switchScope,
            inner,
          );
          if (completion.kind === "break") return NORMAL;
          if (completion.kind === "return" || completion.kind === "continue") return completion;
        }
        return NORMAL;
      }
      default:
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `await is not evaluated inside a ${node.kind} statement`,
          node,
        );
    }
  }

  /**
   * Host-abort `finally` on the resumable path. A `finally` that itself awaits does not run for
   * an abort: the abort is immediate and does not wait for a later segment.
   */
  private runFinallyForAbortAsync(finallyBlock: NormNode | undefined, scope: Scope): void {
    if (finallyBlock !== undefined && this.containsAwait(finallyBlock)) return;
    this.runFinallyForAbort(finallyBlock, scope);
  }

  /** `execLiveForOf` on the resumable path: the host iterator stays open across suspensions. */
  private *execLiveForOfAsync(
    node: NormNodeOf<"ForOf">,
    iterable: object,
    target: NormNode,
    mutable: boolean,
    scope: Scope,
    depth: number,
  ): AsyncStatements {
    const iterator = this.liveIterator(iterable, node);
    try {
      for (;;) {
        this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, node);
        const step = iterator.next();
        if (step.done) return NORMAL;
        const iter = scope.child();
        this.bindPattern(target, step.value, iter, mutable, node);
        const c = yield* this.execStmtAsync(ForOf.body(node), iter, depth);
        if (c.kind === "break" || c.kind === "return") {
          iterator.close(false);
          return c.kind === "break" ? NORMAL : c;
        }
        this.meter.chargeLabel("loop-edge", FUEL_SURCHARGE.loopEdge, node);
      }
    } catch (e) {
      if (isInterpretedException(e)) iterator.close(true);
      throw e;
    }
  }

  /**
   * `for await`, as ForIn/OfBodyEvaluation with an async iterator: each step awaits `next`'s
   * result; `break`, `return`, a throw from the binding or the body await the iterator's
   * `return`. A `return` that throws or rejects propagates on `break` and `return`; a body throw
   * wins over it. A host abort leaves without calling `return`, and a continuation the host
   * refuses (a drained invocation, a retired run) never resumes, so `return` does not run after
   * the invocation ended. Each step and each close resumes as its own entry.
   */
  private *execForAwaitAsync(
    node: NormNodeOf<"ForOf">,
    scope: Scope,
    depth: number,
  ): AsyncStatements {
    this.meter.charge("ForOf", node);
    const iterable = this.relaxedResolve(
      yield* this.evalExprAsync(ForOf.iterable(node), scope, depth),
      node,
    );
    const iteration = this.asyncIteration(iterable, node);
    const target = ForOf.target(node);
    const mutable = ForOf.declKind(node) === "let";
    for (;;) {
      this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, node);
      const pending = iteration.next();
      let settled: unknown;
      try {
        settled = yield { kind: "await", value: pending, node };
      } catch (e) {
        if (isInterpretedException(e)) iteration.rejected();
        throw e;
      }
      const step = iteration.step(settled);
      if (step.done) return NORMAL;
      const iter = scope.child(); // fresh binding per iteration
      let c: Completion;
      try {
        this.bindPattern(target, step.value, iter, mutable, node);
        c = yield* this.execStmtAsync(ForOf.body(node), iter, depth);
      } catch (e) {
        if (isInterpretedException(e)) yield* this.closeAsyncIteration(iteration, true, node);
        throw e;
      }
      if (c.kind === "break" || c.kind === "return") {
        yield* this.closeAsyncIteration(iteration, false, node);
        return c.kind === "break" ? NORMAL : c;
      }
      this.meter.chargeLabel("loop-edge", FUEL_SURCHARGE.loopEdge, node);
    }
  }

  /**
   * AsyncIteratorClose: call `return` and await it. After a throw (`abrupt`) its own throw,
   * rejection or non-object result is dropped for the original throw; a host abort never is.
   */
  private *closeAsyncIteration(
    iteration: AsyncIteration,
    abrupt: boolean,
    node: NormNode,
  ): Generator<AwaitRequest, void, unknown> {
    try {
      const call = iteration.return();
      if (call === undefined) return;
      const settled: unknown = yield { kind: "await", value: call.result, node };
      if (!abrupt) iteration.returned(settled);
    } catch (e) {
      if (!abrupt || !isInterpretedException(e)) throw e;
    }
  }

  /** Runs host protocol code with its throw recoded at `node`. */
  private hostStep<T>(node: NormNode, run: () => T): T {
    try {
      return run();
    } catch (e) {
      this.hostThrow(e, node);
    }
  }

  /** IteratorClose after a throw: the iterator's own catchable throw is dropped, an abort is not. */
  private closeSuppressed(iterator: object, node: NormNode): void {
    try {
      const method = Reflect.get(iterator, "return");
      if (method === undefined || method === null) return;
      Reflect.apply(method as Function, iterator, []);
    } catch (e) {
      try {
        this.hostThrow(e, node);
      } catch (coded) {
        if (!isInterpretedException(coded)) throw coded;
      }
    }
  }

  /**
   * GetIterator(value, async). A live value with `@@asyncIterator` runs its own protocol; any
   * other live iterable and an authored array, string, Set or Map iterate synchronously, each
   * value awaited. An authored async iterable is not evaluated.
   */
  private asyncIteration(value: unknown, node: NormNode): AsyncIteration {
    if (this.isLive(value)) {
      const live = value as object;
      const method = this.hostStep(node, () => Reflect.get(live, Symbol.asyncIterator));
      if (method !== undefined && method !== null)
        return this.liveAsyncIteration(live, method, node);
      const iterator = this.hostStep(node, () => {
        const syncMethod = Reflect.get(live, Symbol.iterator);
        if (typeof syncMethod !== "function") throw new TypeError("object is not async iterable");
        const made: unknown = Reflect.apply(syncMethod, live, []);
        if (made === null || (typeof made !== "object" && typeof made !== "function")) {
          throw new TypeError("Result of the Symbol.iterator method is not an object");
        }
        return made;
      });
      const nextMethod = this.hostStep(node, () => Reflect.get(iterator, "next"));
      return this.syncAsyncIteration(
        () => {
          if (typeof nextMethod !== "function")
            throw new TypeError("iterator.next is not a function");
          const result: unknown = Reflect.apply(nextMethod, iterator, []);
          if (result === null || (typeof result !== "object" && typeof result !== "function")) {
            throw new TypeError(`Iterator result ${String(result)} is not an object`);
          }
          const done = Boolean(Reflect.get(result, "done"));
          return { done, value: this.liveIn(Reflect.get(result, "value")) };
        },
        iterator,
        node,
      );
    }
    if (value === null || (typeof value !== "object" && typeof value !== "string")) {
      return this.raise(
        "TypeError",
        `${nativeMessageValue(value)} is not async iterable`,
        `${describeRuntimeValue(value)} is not async iterable`,
        node,
      );
    }
    // An authored iterable of either kind is deferred, as `materializeIterable` refuses it.
    if (
      typeof value === "object" &&
      (Object.hasOwn(value, Symbol.asyncIterator) ||
        Object.hasOwn(value, Symbol.iterator) ||
        this.authoredIterable(value))
    ) {
      return err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        "an authored iterable is not evaluated by for await; iterate a host value",
        node,
      );
    }
    const items = this.recodeHostTrap(node, () => this.materializeIterable(value, node));
    let index = 0;
    return this.syncAsyncIteration(
      () => {
        if (index >= items.length) return { done: true, value: undefined };
        const item = this.readObjectEdge(items, String(index), items[index]);
        index += 1;
        return { done: false, value: item };
      },
      undefined,
      node,
    );
  }

  /** A live async iterator: `next` and `return` are called as they are and their results awaited. */
  private liveAsyncIteration(live: object, method: unknown, node: NormNode): AsyncIteration {
    const isObject = (value: unknown): value is object =>
      value !== null && (typeof value === "object" || typeof value === "function");
    const notObject = (value: unknown): never => {
      throw new TypeError(`Iterator result ${String(value)} is not an object`);
    };
    const iterator = this.hostStep(node, () => {
      if (typeof method !== "function")
        throw new TypeError("Symbol.asyncIterator is not a function");
      const made: unknown = Reflect.apply(method, live, []);
      if (!isObject(made))
        throw new TypeError("Result of the Symbol.asyncIterator method is not an object");
      return made;
    });
    const nextMethod = this.hostStep(node, () => Reflect.get(iterator, "next"));
    return {
      next: () =>
        this.hostStep(node, () => {
          if (typeof nextMethod !== "function")
            throw new TypeError("iterator.next is not a function");
          return Reflect.apply(nextMethod, iterator, []);
        }),
      step: (settled) => {
        if (!isObject(settled)) this.hostStep(node, () => notObject(settled));
        const result = settled as object;
        if (truthy(this.readProperty(result, "done", node)))
          return { done: true, value: undefined };
        return { done: false, value: this.readProperty(result, "value", node) };
      },
      rejected: () => {},
      return: () =>
        this.hostStep(node, () => {
          const returnMethod = Reflect.get(iterator, "return");
          if (returnMethod === undefined || returnMethod === null) return undefined;
          if (typeof returnMethod !== "function")
            throw new TypeError("iterator.return is not a function");
          return { result: Reflect.apply(returnMethod, iterator, []) };
        }),
      returned: (settled) => {
        if (!isObject(settled)) this.hostStep(node, () => notObject(settled));
      },
    };
  }

  /**
   * CreateAsyncFromSyncIterator over one sync step function: each value is awaited before the
   * loop sees it, a rejected value closes the sync iterator, and `return` awaits the sync
   * `return`'s value. `iterator` is the host iterator a close calls, absent for an authored one.
   */
  private syncAsyncIteration(
    next: () => { readonly done: boolean; readonly value: unknown },
    iterator: object | undefined,
    node: NormNode,
  ): AsyncIteration {
    let done = false;
    /** The awaited value, one reaction later as natively; a throwing `then` getter closes. */
    const settle = (value: unknown, closeOnRejection: boolean): Promise<unknown> => {
      let wrapper: Promise<unknown>;
      try {
        wrapper = HostPromise.resolve(this.relaxedResolve(value, node));
      } catch (e) {
        if (closeOnRejection && iterator !== undefined) this.closeSuppressed(iterator, node);
        this.hostThrow(e, node);
      }
      return PROMISE_THEN.call(wrapper, (settled: unknown) => settled) as Promise<unknown>;
    };
    return {
      next: () => {
        const step = this.hostStep(node, next);
        done = step.done;
        return settle(step.value, !step.done);
      },
      step: (settled) =>
        done ? { done: true, value: undefined } : { done: false, value: settled },
      rejected: () => {
        if (!done && iterator !== undefined) this.closeSuppressed(iterator, node);
      },
      return: () => {
        // The wrapper's `return` always exists; with no sync `return` it fulfills at once.
        if (iterator === undefined) return { result: undefined };
        return this.hostStep(node, () => {
          const method = Reflect.get(iterator, "return");
          if (method === undefined || method === null) return { result: undefined };
          if (typeof method !== "function")
            throw new TypeError("iterator.return is not a function");
          const result: unknown = Reflect.apply(method, iterator, []);
          if (result === null || (typeof result !== "object" && typeof result !== "function")) {
            throw new TypeError(`Iterator result ${String(result)} is not an object`);
          }
          Reflect.get(result, "done");
          return { result: settle(this.liveIn(Reflect.get(result, "value")), false) };
        });
      },
      returned: () => {},
    };
  }

  /** `execSwitchStatements` on the resumable path. */
  private *execSwitchStatementsAsync(
    stmts: readonly NormNode[],
    scope: Scope,
    depth: number,
  ): AsyncStatements {
    for (const stmt of stmts) {
      if (stmt.kind === "FuncDecl") continue;
      if (stmt.kind === "VarDecl") {
        this.meter.charge("VarDecl", stmt);
        const initializer = VarDecl.init(stmt);
        let value: unknown;
        const yielded = initializer === undefined ? undefined : positionYield(initializer);
        if (initializer === undefined) value = undefined;
        else if (yielded !== undefined) {
          const resumed = yield* this.yieldAsync(yielded, scope, depth + 1);
          if (resumed.kind === "return") return resumed;
          value = resumed.value;
        } else
          value = this.containsAwait(initializer)
            ? yield* this.evalExprAsync(initializer, scope, depth + 1)
            : this.evalExpr(initializer, scope);
        this.bindPattern(
          VarDecl.target(stmt),
          value,
          scope,
          VarDecl.declKind(stmt) === "let",
          stmt,
          (name, bound) => scope.initialize(name, bound, stmt),
        );
        continue;
      }
      const completion = yield* this.execStmtAsync(stmt, scope, depth);
      if (completion.kind !== "normal") return completion;
    }
    return NORMAL;
  }

  /**
   * Program expression continuation. Only Await yields; an ordinary Promise
   * remains an ordinary value. Locals retain already-evaluated operands across
   * suspension, so getters, arguments and selected branches run exactly once.
   * The synchronous evaluator remains the path for every await-free subtree.
   */
  private *evalExprAsync(
    node: NormNode,
    scope: Scope,
    depth = 0,
  ): Generator<AwaitRequest, unknown, unknown> {
    this.checkCancelled(node);
    if (this.evalDepth + depth >= MAX_EVAL_DEPTH) {
      return err(
        "KST_EVALUATION_DEPTH_EXCEEDED",
        `nesting depth exceeded (${MAX_EVAL_DEPTH}) at ${node.kind}`,
        node,
      );
    }
    if (!this.containsAwait(node)) {
      // Include suspended ancestors in the synchronous subtree's depth bound,
      // without retaining a run-state counter across a suspension.
      this.evalDepth += depth;
      try {
        return this.evalExpr(node, scope);
      } finally {
        this.evalDepth -= depth;
      }
    }
    const inner = depth + 1;
    switch (node.kind) {
      case "Await": {
        this.meter.charge("Await", node);
        const value = yield* this.evalExprAsync(Await.operand(node), scope, inner);
        return yield { kind: "await", value, node };
      }
      case "Call": {
        const target = yield* this.evalReferenceAsync(Call.callee(node), scope, inner);
        // Capture an imported callee before the first argument can suspend.
        const binding = isInvocationBinding(target.value) ? target.value : undefined;
        const resolved =
          binding === undefined
            ? undefined
            : this.resolveInvocationBindingForUse(binding, node, this.runState);
        const args = yield* this.spliceSpreadAsync(node, scope, inner);
        const receiver = target.hasReceiver ? target.receiver : undefined;
        // A resumed segment does not run under its own `evalExpr`: a host call reads its scope here.
        const previousScope = this.evaluatingScope;
        this.evaluatingScope = scope;
        try {
          return resolved === undefined
            ? this.invokeValue(target.value, args, node, this.runState, receiver)
            : this.invokeResolvedInvocationBinding(
                resolved.kind,
                resolved.value,
                args,
                node,
                this.runState,
                receiver,
                { binding: binding!, value: resolved.value },
              );
        } finally {
          this.evaluatingScope = previousScope;
        }
      }
      case "New": {
        this.meter.charge("New", node);
        const callee = this.relaxedResolve(
          yield* this.evalExprAsync(New.callee(node), scope, inner),
          node,
        );
        // The callee is captured before an argument suspends, as natively.
        const hostConstructor = this.isRelaxedHostConstructor(callee);
        let args: unknown[];
        if (hostConstructor) args = yield* this.spliceSpreadAsync(node, scope, inner);
        else {
          args = [];
          const argCount = New.argCount(node);
          for (let i = 0; i < argCount; i++)
            args.push(yield* this.evalExprAsync(New.arg(node, i), scope, inner));
        }
        const previousScope = this.evaluatingScope;
        this.evaluatingScope = scope;
        try {
          return hostConstructor
            ? this.relaxedHostConstruct(callee as Function, args, node)
            : this.constructRostered(callee, args, node);
        } finally {
          this.evaluatingScope = previousScope;
        }
      }
      case "OptionalChain":
        return (yield* this.evalOptionalChainReferenceAsync(node, scope, inner)).value;
      case "Assign": {
        // Native order: the target's receiver and key, a compound write's read, the awaited value,
        // then the store. Only the value may await; the target is evaluated synchronously.
        const target = Assign.target(node);
        if (this.containsAwait(target)) {
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "await is not evaluated inside an assignment target; program qualification should have refused this position",
            node,
          );
        }
        this.meter.charge("Assign", node);
        const op = Assign.op(node);
        let reference: WriteReference;
        let before: unknown;
        // The target and a compound write's read run synchronously, under the suspended
        // ancestors' depth as other synchronous subtrees do.
        this.evalDepth += depth;
        try {
          reference =
            target.kind === "Ident"
              ? { kind: "binding", name: Ident.name(target) }
              : this.writeReference(node, target, scope);
          if (op !== "=") {
            before =
              reference.kind === "binding"
                ? this.readStored(scope.get(reference.name, target))
                : this.readWriteTarget(reference, node);
          }
        } finally {
          this.evalDepth -= depth;
        }
        const rhs = yield* this.evalExprAsync(Assign.value(node), scope, inner);
        const value = op === "=" ? rhs : this.binary(node, op.slice(0, -1), before, rhs);
        if (reference.kind === "binding")
          scope.assign(reference.name, this.retainForStorage(value), node);
        else this.storeWriteTarget(reference, value, node);
        return value;
      }
      case "TemplateLit": {
        const substitutionCount = TemplateLit.substitutionCount(node);
        this.meter.charge("TemplateLit", node, substitutionCount * FUEL_SURCHARGE.perTemplateSpan);
        let out = TemplateLit.quasi(node, 0);
        for (let i = 0; i < substitutionCount; i++) {
          const part = this.observedValue(
            yield* this.evalExprAsync(TemplateLit.substitution(node, i), scope, inner),
            node,
          );
          this.refuseHostFunctionText(part, node);
          out += this.templateText(part, node);
          out += TemplateLit.quasi(node, i + 1);
        }
        this.alloc?.("string", out.length, node);
        return out;
      }
      case "Unary": {
        this.meter.charge("Unary", node);
        const op = Unary.op(node);
        const child = Unary.operand(node);
        if (op === "typeof" && child.kind === "Ident") {
          this.meter.charge("Ident", child);
          const value = this.readStored(scope.tryGet(Ident.name(child), child));
          return typeOf(
            isInvocationBinding(value)
              ? this.resolveInvocationBinding(value, child, this.runState)
              : value,
          );
        }
        // Every operand sees the import's value, not a stored cell (#1010):
        // `typeof o.f`, `typeof [fn][0]`.
        const v = this.observedValue(yield* this.evalExprAsync(child, scope, inner), node);
        switch (op) {
          case "-": {
            const operand = this.numberOperand(v, node);
            return this.nativeBuiltin(node, () => -(operand as number));
          }
          case "+": {
            const operand = this.numberOperand(v, node);
            return this.nativeBuiltin(node, () => +(operand as number));
          }
          case "~": {
            const operand = this.numberOperand(v, node);
            return this.nativeBuiltin(node, () => ~(operand as number));
          }
          case "!":
            return !truthy(v);
          case "typeof":
            return typeOf(v);
          case "void":
            return undefined;
          default:
            return err("KST_INTERPRETER_EVALUATION_INVALID", `unknown unary ${String(op)}`, node);
        }
      }
      case "Binary": {
        this.meter.charge("Binary", node);
        // Operators see the import's value, not its symbolic cell (#1010).
        const op = Binary.op(node);
        if (op === ",") {
          this.observedValue(yield* this.evalExprAsync(Binary.left(node), scope, inner), node);
          return this.observedValue(
            yield* this.evalExprAsync(Binary.right(node), scope, inner),
            node,
          );
        }
        let l = yield* this.evalExprAsync(Binary.left(node), scope, inner);
        let r = yield* this.evalExprAsync(Binary.right(node), scope, inner);
        if (!EQUALITY_OPS.has(op)) {
          l = this.observedValue(l, node);
          r = this.observedValue(r, node);
          if (op === "+") {
            this.refuseHostFunctionText(l, node);
            this.refuseHostFunctionText(r, node);
          }
        } else if (!(isInvocationBinding(l) && l === r)) {
          // One import cell is one value: it compares equal to itself without
          // resolving (a per-read resolver need not be idempotent).
          l = this.comparedValue(l, node);
          r = this.comparedValue(r, node);
        }
        const v = this.binary(node, op, l, r);
        if (typeof v === "string") this.alloc?.("string", v.length, node);
        return v;
      }
      case "Logical": {
        this.meter.charge("Logical", node);
        const l = yield* this.evalExprAsync(Logical.left(node), scope, inner);
        const op = Logical.op(node);
        if (op === "&&")
          return truthy(l) ? yield* this.evalExprAsync(Logical.right(node), scope, inner) : l;
        if (op === "||")
          return truthy(l) ? l : yield* this.evalExprAsync(Logical.right(node), scope, inner);
        return l ?? (yield* this.evalExprAsync(Logical.right(node), scope, inner)); // ??
      }
      case "Cond": {
        this.meter.charge("Cond", node);
        return truthy(yield* this.evalExprAsync(Cond.test(node), scope, inner))
          ? yield* this.evalExprAsync(Cond.consequent(node), scope, inner)
          : yield* this.evalExprAsync(Cond.alternate(node), scope, inner);
      }
      case "Member": {
        this.meter.charge("Member", node);
        const obj = yield* this.evalExprAsync(Member.object(node), scope, inner);
        return this.readProperty(obj, Member.name(node), node);
      }
      case "PrivateMember": {
        this.meter.charge("PrivateMember", node);
        const obj = yield* this.evalExprAsync(PrivateMember.object(node), scope, inner);
        return this.readPrivate(
          this.relaxedResolve(obj, node),
          this.privateNameOf(node, scope),
          node,
        );
      }
      case "Index": {
        this.meter.charge("Index", node);
        const obj = yield* this.evalExprAsync(Index.object(node), scope, inner);
        const key = yield* this.evalExprAsync(Index.index(node), scope, inner);
        return this.readIndexed(obj, key, node);
      }
      case "ObjectLit": {
        if (this.relaxed === undefined) this.refuseObjectMethods(node);
        const propertyCount = ObjectLit.propertyCount(node);
        this.meter.charge("ObjectLit", node, propertyCount * FUEL_SURCHARGE.perElement);
        const out: Record<PropertyKey, unknown> = {};
        for (let i = 0; i < propertyCount; i++) {
          const prop = ObjectLit.property(node, i);
          if (prop.kind === "Spread") {
            this.meter.charge("Spread", prop);
            this.copyOwnEnumerable(
              out,
              yield* this.evalExprAsync(Spread.value(prop), scope, inner),
              prop,
            );
            continue;
          }
          let key: PropertyKey;
          let valueNode: NormNode;
          if (Prop.is(prop) || MethodProp.is(prop)) {
            this.meter.charge(prop.kind, prop);
            key = Prop.is(prop) ? Prop.key(prop) : MethodProp.key(prop);
            valueNode = Prop.is(prop) ? Prop.value(prop) : MethodProp.method(prop);
          } else if (ComputedProp.is(prop) || ComputedMethodProp.is(prop)) {
            this.meter.charge(prop.kind, prop);
            key = this.literalKey(
              yield* this.evalExprAsync(
                ComputedProp.is(prop) ? ComputedProp.key(prop) : ComputedMethodProp.key(prop),
                scope,
                inner,
              ),
              prop,
            );
            valueNode = ComputedProp.is(prop)
              ? ComputedProp.value(prop)
              : ComputedMethodProp.method(prop);
          } else {
            return err(
              "KST_INTERPRETER_EVALUATION_INVALID",
              "unexpected object-literal member",
              node,
            );
          }
          // `out[key] = v` invokes the inherited __proto__ setter for the
          // magic keys → prototype pollution. Refuse them on BOTH the static
          // and computed construction paths, matching read/write.
          if (typeof key === "string" && BLOCKED_KEYS.has(key))
            err("KST_PROTOTYPE_MEMBER_AT_RUNTIME", `forbidden object-literal key ${key}`, prop);
          const value =
            MethodProp.is(prop) || ComputedMethodProp.is(prop)
              ? this.objectMethod(valueNode as NormNodeOf<"FunctionExpr">, scope, key)
              : this.anonymousFunction(valueNode) !== undefined
                ? this.evalNamed(valueNode, scope, keyFunctionName(key))
                : yield* this.evalExprAsync(valueNode, scope, inner);
          out[key] = this.edgeValue(value);
          this.retainObjectEdge(out, key, value);
        }
        this.alloc?.("object", Reflect.ownKeys(out).length, node);
        GUARD.active?.born(out);
        return out;
      }
      case "ArrayLit": {
        this.meter.charge(
          "ArrayLit",
          node,
          ArrayLit.elementCount(node) * FUEL_SURCHARGE.perElement,
        );
        const out = yield* this.spliceSpreadAsync(node, scope, inner, true);
        this.alloc?.("array", out.length, node);
        GUARD.active?.born(out);
        return out;
      }
      default: {
        // Split kind: `x as T` and `x!` (`NonNull`) are dispatched by guards, not by kind.
        const operand = assertionOperand(node);
        if (operand !== undefined) {
          // Relaxed mode erases the assertion (`x as T` and `x!` evaluate `x`).
          if (this.relaxed !== undefined) return yield* this.evalExprAsync(operand, scope, inner);
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            `unexpected expression kind ${node.kind}`,
            node,
          );
        }
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `await is not evaluated inside ${node.kind}; program qualification should have refused this position`,
          node,
        );
      }
    }
  }

  /** A method reference is captured before its arguments, including its receiver. */
  private *evalReferenceAsync(
    node: NormNode,
    scope: Scope,
    depth: number,
  ): Generator<AwaitRequest, EvaluatedReference, unknown> {
    this.checkCancelled(node);
    if (this.evalDepth + depth >= MAX_EVAL_DEPTH) {
      return err(
        "KST_EVALUATION_DEPTH_EXCEEDED",
        `nesting depth exceeded (${MAX_EVAL_DEPTH}) at ${node.kind}`,
        node,
      );
    }
    if (!this.containsAwait(node)) {
      this.evalDepth += depth;
      try {
        return this.evalReference(node, scope);
      } finally {
        this.evalDepth -= depth;
      }
    }
    const operand = assertionOperand(node);
    if (operand !== undefined) return yield* this.evalReferenceAsync(operand, scope, depth + 1);
    if (node.kind === "Member" || node.kind === "Index") {
      this.meter.charge(node.kind, node);
      const candidate = yield* this.evalExprAsync(
        node.kind === "Member" ? Member.object(node) : Index.object(node),
        scope,
        depth + 1,
      );
      const receiver = this.relaxedResolve(candidate, node);
      const key =
        node.kind === "Member"
          ? Member.name(node)
          : yield* this.evalExprAsync(Index.index(node), scope, depth + 1);
      const value =
        node.kind === "Member"
          ? this.readProperty(receiver, key as string, node)
          : this.readIndexed(receiver, key, node);
      return { value, receiver, hasReceiver: true };
    }
    if (PrivateMember.is(node)) {
      this.meter.charge("PrivateMember", node);
      const receiver = this.relaxedResolve(
        yield* this.evalExprAsync(PrivateMember.object(node), scope, depth + 1),
        node,
      );
      const value = this.readPrivate(receiver, this.privateNameOf(node, scope), node);
      return { value, receiver, hasReceiver: true };
    }
    if (node.kind === "OptionalChain")
      return yield* this.evalOptionalChainReferenceAsync(node, scope, depth + 1);
    return {
      value: yield* this.evalExprAsync(node, scope, depth),
      receiver: undefined,
      hasReceiver: false,
    };
  }

  /**
   * `evalOptionalChainReference` with resumable operands: the base, a computed key or an
   * optional call's arguments may await. Each segment's object and callee are captured before a
   * later operand suspends, and a short circuit skips every later operand, awaited ones included.
   */
  private *evalOptionalChainReferenceAsync(
    node: NormNodeOf<"OptionalChain">,
    scope: Scope,
    depth: number,
  ): Generator<AwaitRequest, EvaluatedReference, unknown> {
    this.meter.charge("OptionalChain", node);
    const base = yield* this.evalReferenceAsync(OptionalChain.base(node), scope, depth);
    let value = base.value;
    let receiver = base.receiver;
    let hasReceiver = base.hasReceiver;
    const segmentCount = OptionalChain.segmentCount(node);
    for (let i = 0; i < segmentCount; i++) {
      const segment = OptionalChain.segment(node, i);
      const optional = ChainSegment.mode(segment) === OPTIONAL_CHAIN_ATOM;
      if (segment.kind === "ChainMember" || segment.kind === "ChainIndex") {
        this.meter.charge(segment.kind, segment);
        const object = this.chainObject(value, segment);
        if (optional && isNullish(object)) return SHORT_CIRCUIT;
        receiver = object;
        hasReceiver = true;
        value =
          segment.kind === "ChainMember"
            ? this.readProperty(object, ChainMember.name(segment), segment)
            : this.readIndexed(
                object,
                yield* this.evalExprAsync(ChainIndex.index(segment), scope, depth),
                segment,
              );
        continue;
      }
      if (segment.kind === "ChainCall") {
        const callee = this.chainCallee(value, segment);
        if (optional && isNullish(callee.value)) {
          this.meter.charge("ChainCall", segment);
          return SHORT_CIRCUIT;
        }
        const thisArg = hasReceiver ? receiver : undefined;
        const args = yield* this.spliceSpreadAsync(segment, scope, depth);
        // A resumed segment does not run under its own `evalExpr`: a host call reads its scope here.
        const previousScope = this.evaluatingScope;
        this.evaluatingScope = scope;
        try {
          value = this.invokeChainCall(callee, args, segment, thisArg);
        } finally {
          this.evaluatingScope = previousScope;
        }
        hasReceiver = false;
        receiver = undefined;
        continue;
      }
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `unexpected optional-chain segment ${(segment as NormNode).kind}`,
        segment,
      );
    }
    return { value, receiver, hasReceiver };
  }

  /**
   * A call's, `new`'s or optional call's arguments, or an ArrayLit's elements, read by index so no
   * list is copied per evaluation. Spread conversion happens before evaluating the next one.
   */
  private *spliceSpreadAsync(
    owner:
      | NormNodeOf<"Call">
      | NormNodeOf<"ArrayLit">
      | NormNodeOf<"New">
      | NormNodeOf<"ChainCall">,
    scope: Scope,
    depth: number,
    container = false,
  ): Generator<AwaitRequest, unknown[], unknown> {
    const out: unknown[] = [];
    const push = (value: unknown): void => {
      if (container) this.pushEdge(out, value);
      else this.pushRetained(out, value);
    };
    const count = Call.is(owner)
      ? Call.argCount(owner)
      : New.is(owner)
        ? New.argCount(owner)
        : ChainCall.is(owner)
          ? ChainCall.argCount(owner)
          : ArrayLit.elementCount(owner);
    for (let at = 0; at < count; at += 1) {
      const node: NormNode = Call.is(owner)
        ? Call.arg(owner, at)
        : New.is(owner)
          ? New.arg(owner, at)
          : ChainCall.is(owner)
            ? ChainCall.arg(owner, at)
            : ArrayLit.element(owner, at);
      if (node.kind === "Spread") {
        this.meter.charge("Spread", node);
        const source = yield* this.evalExprAsync(Spread.value(node), scope, depth + 1);
        const items = this.requireIterable(source, node);
        for (let i = 0; i < items.length; i++) {
          this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, node);
          push(this.readObjectEdge(items, String(i), items[i]));
        }
      } else push(yield* this.evalExprAsync(node, scope, depth));
    }
    return out;
  }

  /**
   * Bind a VarDecl / ForOf / parameter target. Ordinary evaluation declares
   * names when bound; linked-module evaluation initializes its preallocated cells.
   * Nested patterns recurse in authored order; Missing is a hole.
   * Defaults fire only on `undefined` (JS). Rest copies own enumerable keys
   * (object) or the remaining elements (array) into a fresh allocation — the
   * source is never mutated. null/undefined object destructure raises a
   * catchable TypeError, as natively; uncaught it reports KST_INTERPRETED_FORM_UNSUPPORTED.
   */
  private bindPattern(
    target: NormNode,
    value: unknown,
    scope: Scope,
    mutable: boolean,
    node: NormNode,
    bindIdentifier?: (name: string, value: unknown) => void,
  ): void {
    if (target.kind === "Ident") {
      const name = Ident.name(target);
      const stored = this.retainForStorage(value);
      if (bindIdentifier === undefined) scope.declare(name, stored, mutable, node);
      else bindIdentifier(name, stored);
      return;
    }
    if (target.kind === "Missing") return;
    if (target.kind === "RestElement") {
      this.meter.charge("RestElement", target);
      this.bindPattern(RestElement.target(target), value, scope, mutable, node, bindIdentifier);
      return;
    }
    // An array-pattern element with a default (`[a = 1]`); ObjectPattern binds its keyed
    // properties below.
    if (PatternDefault.is(target)) {
      this.meter.charge("PatternDefault", target);
      const bound =
        value === undefined
          ? this.evalBindingDefault(
              PatternDefault.default(target),
              PatternDefault.target(target),
              scope,
            )
          : value;
      this.bindPattern(PatternDefault.target(target), bound, scope, mutable, node, bindIdentifier);
      return;
    }
    if (target.kind === "ArrayPattern") {
      const elementCount = ArrayPattern.elementCount(target);
      let slots = 0;
      for (let i = 0; i < elementCount; i++) {
        if (ArrayPattern.element(target, i).kind !== "Missing") slots += 1;
      }
      this.meter.charge("ArrayPattern", target, slots * FUEL_SURCHARGE.perElement);
      this.withPatternItems(value, node, (items) => {
        for (let i = 0; i < elementCount; i++) {
          const slot = ArrayPattern.element(target, i);
          if (slot.kind === "Missing") items.skip();
          else
            this.bindPattern(
              slot,
              slot.kind === "RestElement" ? items.rest(slot) : items.item(),
              scope,
              mutable,
              node,
              bindIdentifier,
            );
        }
      });
      return;
    }
    if (target.kind === "ObjectPattern") {
      this.meter.charge("ObjectPattern", target);
      this.requireDestructurable(value, node);
      const extracted = new Set<string>();
      const propertyCount = ObjectPattern.propertyCount(target);
      for (let i = 0; i < propertyCount; i++) {
        const child = ObjectPattern.property(target, i);
        if (PatternProp.is(child)) {
          const key = PatternProp.key(child);
          extracted.add(key);
          this.meter.charge("PatternProp", child);
          const read = this.readProperty(value, key, node);
          const def = PatternProp.default(child);
          const bound =
            read === undefined && def !== undefined
              ? this.evalBindingDefault(def, PatternProp.target(child), scope)
              : read;
          this.bindPattern(PatternProp.target(child), bound, scope, mutable, node, bindIdentifier);
          continue;
        }
        if (child.kind === "RestElement") {
          this.bindPattern(
            child,
            this.ownEnumerableRest(value, extracted, node),
            scope,
            mutable,
            node,
            bindIdentifier,
          );
          continue;
        }
        err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected object-pattern child ${(child as NormNode).kind}`,
          node,
        );
      }
      return;
    }
    err(
      "KST_INTERPRETER_EVALUATION_INVALID",
      `unexpected binding target kind ${target.kind}`,
      node,
    );
  }

  /** Object destructuring of `null` or `undefined` throws the catchable TypeError, as natively. */
  private requireDestructurable(value: unknown, node: NormNode): void {
    if (value === null || value === undefined) {
      const name = value === null ? "null" : "undefined";
      this.raise(
        "TypeError",
        `Cannot destructure '${name}' as it is ${name}.`,
        `cannot destructure ${name}`,
        node,
      );
    }
  }

  /** A destructuring default: a function literal takes the name of the identifier it binds. */
  private evalBindingDefault(def: NormNode, target: NormNode, scope: Scope): unknown {
    return Ident.is(target)
      ? this.evalNamed(def, scope, Ident.name(target))
      : this.evalExpr(def, scope);
  }

  /**
   * Object-rest copy: own enumerable keys, Symbols after strings, matching `readProperty`'s
   * own-only model and JS `const {a, ...rest} = o`. A blocked key left in the rest refuses
   * KST_PROTOTYPE_MEMBER_AT_RUNTIME, as object spread does, so rest never writes `__proto__` or drops a key.
   * Non-records (Closure / MethodRef / host functions / future wrappers)
   * contribute an empty rest — matching JS `{...fn}`, not a coded refusal.
   */
  private ownEnumerableRest(
    value: unknown,
    extracted: ReadonlySet<string>,
    node: NormNode,
  ): Record<PropertyKey, unknown> {
    const out: Record<PropertyKey, unknown> = {};
    this.alloc?.("object", 1, node);
    value = this.relaxedResolve(value, node);
    this.assertReadableValue(value, node);
    this.guardReadWhole(value);
    if (typeof value === "string") {
      for (let i = 0; i < value.length; i++) {
        const key = String(i);
        if (extracted.has(key)) continue;
        this.meter.chargeLabel("rest-own-key", FUEL_SURCHARGE.perElement, node);
        out[key] = value[i]!;
      }
      return out;
    }
    if (this.isLive(value)) {
      for (const key of this.liveOwnKeys(value as object, node)) {
        if (extracted.has(key)) continue;
        if (BLOCKED_KEYS.has(key))
          err("KST_PROTOTYPE_MEMBER_AT_RUNTIME", `forbidden object-rest key ${key}`, node);
        this.meter.chargeLabel("rest-own-key", FUEL_SURCHARGE.perElement, node);
        out[key] = this.edgeValue(this.readLive(value as object, key, node));
      }
      for (const key of this.ownEnumerableSymbols(value as object, node)) {
        this.meter.chargeLabel("rest-own-key", FUEL_SURCHARGE.perElement, node);
        refuseWellKnownKey(key, node);
        out[key] = this.edgeValue(this.readLive(value as object, key, node));
      }
      return out;
    }
    if (!isOwnEnumerableRecord(value)) return out;
    for (const key of Object.keys(value)) {
      if (extracted.has(key)) continue;
      if (BLOCKED_KEYS.has(key))
        err("KST_PROTOTYPE_MEMBER_AT_RUNTIME", `forbidden object-rest key ${key}`, node);
      this.meter.chargeLabel("rest-own-key", FUEL_SURCHARGE.perElement, node);
      const copied = this.readProperty(value, key, node);
      out[key] = this.edgeValue(copied);
      this.retainObjectEdge(out, key, copied);
    }
    // A pattern's keys are strings, so no Symbol was extracted.
    for (const key of this.ownEnumerableSymbols(value, node)) {
      this.meter.chargeLabel("rest-own-key", FUEL_SURCHARGE.perElement, node);
      refuseWellKnownKey(key, node);
      const copied = this.readSymbolKey(value, key, node);
      out[key] = this.edgeValue(copied);
      this.retainObjectEdge(out, key, copied);
    }
    return out;
  }

  /**
   * Call-time parameter bind: defaults, rest, and destructuring. A list with a default or a
   * pattern binds left to right with every parameter in its temporal dead zone until bound, as
   * natively: `(a = b, b = 1) => …` throws a ReferenceError, and a later parameter shadows an
   * outer name while an earlier default evaluates.
   */
  private bindCallParams(
    paramNodes: readonly NormNode[],
    args: readonly unknown[],
    scope: Scope,
    site: NormNode,
  ): void {
    const simple = paramNodes.every(
      (param) => Param.is(param) && Param.default(param) === undefined,
    );
    if (!simple) {
      for (const param of paramNodes) {
        const names = Param.is(param)
          ? [Param.name(param)]
          : PatternParam.is(param)
            ? bindingNames(PatternParam.pattern(param))
            : [];
        for (const name of names) scope.predeclareLexical(name, true, site);
      }
    }
    const bind = (name: string, value: unknown): void => {
      if (simple) scope.declare(name, value, true, site);
      else scope.bindLexical(name, value, true, site);
    };
    paramNodes.forEach((param, i) => {
      if (Param.is(param)) {
        let value = args[i];
        const def = Param.default(param);
        if (value === undefined && def !== undefined) {
          value = this.evalNamed(def, scope, Param.name(param));
        }
        bind(Param.name(param), this.retainForStorage(value));
        return;
      }
      if (!PatternParam.is(param))
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected parameter kind ${param.kind}`,
          param,
        );
      const pattern = PatternParam.pattern(param);
      if (pattern.kind === "RestElement") {
        const rest: unknown[] = [];
        for (let j = i; j < args.length; j++) this.pushEdge(rest, args[j]);
        this.alloc?.("array", 1, site);
        this.meter.charge("RestElement", pattern);
        if (rest.length > 0) {
          this.meter.chargeLabel("rest-own-key", rest.length * FUEL_SURCHARGE.perElement, pattern);
        }
        this.bindPattern(RestElement.target(pattern), rest, scope, true, site, bind);
        return;
      }
      let value = args[i];
      const def = PatternParam.default(param);
      if (value === undefined && def !== undefined) {
        value = this.evalBindingDefault(def, pattern, scope);
      }
      this.bindPattern(pattern, value, scope, true, site, bind);
    });
  }

  // ── expressions ───────────────────────────────────────────────────────────

  /** Depth-guarded expression dispatch — bounds raw tree-walk recursion (metering determinism). */
  private evalExpr(node: NormNode, scope: Scope): unknown {
    this.checkCancelled(node);
    if (++this.evalDepth > MAX_EVAL_DEPTH) {
      this.evalDepth--;
      return err(
        "KST_EVALUATION_DEPTH_EXCEEDED",
        `nesting depth exceeded (${MAX_EVAL_DEPTH}) at ${node.kind}`,
        node,
      );
    }
    const previousScope = this.evaluatingScope;
    this.evaluatingScope = scope;
    try {
      return this.evalExprInner(node, scope);
    } finally {
      this.evaluatingScope = previousScope;
      this.evalDepth--;
    }
  }

  /** An identifier's stored value, symbolic import cells included. */
  private evalIdentCell(node: NormNodeOf<"Ident">, scope: Scope): unknown {
    this.meter.charge("Ident", node);
    return this.readStored(scope.get(Ident.name(node), node));
  }

  private evalExprInner(node: NormNode, scope: Scope): unknown {
    switch (node.kind) {
      case "This":
        // Relaxed mode reads the nearest receiver binding (`invoke`); module code binds none, so
        // top-level `this` is `undefined`. Strict qualification refuses the kind (KST_EXECUTION_PROFILE_UNSUPPORTED).
        if (this.relaxed === undefined)
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "this expressions require a compiled module vehicle",
            node,
          );
        this.meter.charge("This", node);
        return this.thisValue(scope, node);
      // Relaxed mode reads the table's frozen public environment; strict qualification refuses the
      // kind (KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-construct`, after the gate's KST_STRICT_MODULE_READS_ENV).
      case "ImportMetaEnv":
        this.meter.charge("ImportMetaEnv", node);
        return (
          this.importMetaEnv ??
          err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "import.meta.env is not bound in this evaluation",
            node,
          )
        );
      case "Ident": {
        // Linked imports are identity-bearing symbolic cells. Ordinary mode
        // keeps that identity while the value flows through locals or module
        // state; call/member dispatch, host crossings and observation points
        // (`observedValue`, `comparedValue`) resolve it against the active
        // frame. Relaxed mode resolves it here whenever a frame is
        // active, so every value position (operators, templates, stdlib
        // arguments, literals, aliases) sees the live value. Only a callee
        // keeps the cell (`evalReference`), for the resolved-binding seed.
        const value = this.evalIdentCell(node, scope);
        return this.relaxed !== undefined &&
          isInvocationBinding(value) &&
          this.runState.frame !== undefined
          ? this.resolveInvocationBinding(value, node, this.runState)
          : value;
      }
      case "NumLit":
        this.meter.charge("NumLit", node);
        return Number(NumLit.value(node));
      case "StrLit":
        this.meter.charge("StrLit", node);
        return StrLit.value(node);
      case "DynamicImport": {
        // Relaxed mode: a native Promise of the partition module's namespace. Every module
        // initializes during activation, before any Promise reaction runs, so it fulfils after
        // the target initialized; strict qualification refuses the kind.
        if (this.relaxed === undefined || this.dynamicImport === undefined)
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "import() is evaluated only in a relaxed instance",
            node,
          );
        this.meter.charge("DynamicImport", node);
        const specifier = this.evalExpr(DynamicImport.specifier(node), scope);
        const namespace = this.dynamicImport(scope, specifier, node);
        GUARD.active?.escape("imports a module");
        const promise = HostPromise.resolve(namespace);
        this.live.add(promise);
        this.relaxed.profile.ownPromise?.(promise);
        return promise;
      }
      case "RegexLit":
        // A fresh realm `RegExp` per evaluation, as natively; strict qualification refuses it.
        if (this.relaxed === undefined)
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "a regex literal is evaluated only in relaxed mode",
            node,
          );
        this.meter.charge("RegexLit", node);
        return this.relaxedHostConstruct(
          RegExp,
          [RegexLit.pattern(node), RegexLit.flags(node)],
          node,
        );
      case "BoolLit":
        this.meter.charge("BoolLit", node);
        return BoolLit.value(node) === "true";
      case "NullLit":
        this.meter.charge("NullLit", node);
        return null;
      case "TemplateLit": {
        const substitutionCount = TemplateLit.substitutionCount(node);
        this.meter.charge("TemplateLit", node, substitutionCount * FUEL_SURCHARGE.perTemplateSpan);
        let out = TemplateLit.quasi(node, 0);
        for (let i = 0; i < substitutionCount; i++) {
          const part = this.observedValue(
            this.evalExpr(TemplateLit.substitution(node, i), scope),
            node,
          );
          this.refuseHostFunctionText(part, node);
          out += this.templateText(part, node);
          out += TemplateLit.quasi(node, i + 1);
        }
        this.alloc?.("string", out.length, node);
        return out;
      }
      case "Unary": {
        this.meter.charge("Unary", node);
        const op = Unary.op(node);
        const child = Unary.operand(node);
        if (op === "typeof" && child.kind === "Ident") {
          this.meter.charge("Ident", child);
          const value = this.readStored(scope.tryGet(Ident.name(child), child));
          return typeOf(
            isInvocationBinding(value)
              ? this.resolveInvocationBinding(value, child, this.runState)
              : value,
          );
        }
        // Every operand sees the import's value, not a stored cell (#1010):
        // `typeof o.f`, `typeof [fn][0]`.
        const v = this.observedValue(this.evalExpr(child, scope), node);
        switch (op) {
          case "-": {
            const operand = this.numberOperand(v, node);
            return this.nativeBuiltin(node, () => -(operand as number));
          }
          case "+": {
            const operand = this.numberOperand(v, node);
            return this.nativeBuiltin(node, () => +(operand as number));
          }
          case "~": {
            const operand = this.numberOperand(v, node);
            return this.nativeBuiltin(node, () => ~(operand as number));
          }
          case "!":
            return !truthy(v);
          case "typeof":
            return typeOf(v);
          case "void":
            return undefined;
          default:
            return err("KST_INTERPRETER_EVALUATION_INVALID", `unknown unary ${String(op)}`, node);
        }
      }
      case "Binary": {
        this.meter.charge("Binary", node);
        // Operators see the import's value, not its symbolic cell (#1010).
        const op = Binary.op(node);
        if (op === ",") {
          this.observedValue(this.evalExpr(Binary.left(node), scope), node);
          return this.observedValue(this.evalExpr(Binary.right(node), scope), node);
        }
        let l = this.evalExpr(Binary.left(node), scope);
        let r = this.evalExpr(Binary.right(node), scope);
        if (!EQUALITY_OPS.has(op)) {
          l = this.observedValue(l, node);
          r = this.observedValue(r, node);
          if (op === "+") {
            this.refuseHostFunctionText(l, node);
            this.refuseHostFunctionText(r, node);
          }
        } else if (!(isInvocationBinding(l) && l === r)) {
          // One import cell is one value: it compares equal to itself without
          // resolving (a per-read resolver need not be idempotent).
          l = this.comparedValue(l, node);
          r = this.comparedValue(r, node);
        }
        const v = this.binary(node, op, l, r);
        if (typeof v === "string") this.alloc?.("string", v.length, node);
        return v;
      }
      case "Logical": {
        this.meter.charge("Logical", node);
        const l = this.evalExpr(Logical.left(node), scope);
        const op = Logical.op(node);
        if (op === "&&") return truthy(l) ? this.evalExpr(Logical.right(node), scope) : l;
        if (op === "||") return truthy(l) ? l : this.evalExpr(Logical.right(node), scope);
        return l ?? this.evalExpr(Logical.right(node), scope); // ??
      }
      case "Cond": {
        this.meter.charge("Cond", node);
        return truthy(this.evalExpr(Cond.test(node), scope))
          ? this.evalExpr(Cond.consequent(node), scope)
          : this.evalExpr(Cond.alternate(node), scope);
      }
      case "Assign":
        return this.evalAssign(node, scope);
      case "Update":
        return this.evalUpdate(node, scope);
      case "Call":
        return this.evalCall(node, scope);
      case "New": {
        this.meter.charge("New", node);
        const callee = this.relaxedResolve(this.evalExpr(New.callee(node), scope), node);
        const hostConstructor = this.isRelaxedHostConstructor(callee);
        const argCount = New.argCount(node);
        const args: unknown[] = [];
        for (let i = 0; i < argCount; i++) {
          if (hostConstructor) this.spliceInto(args, New.arg(node, i), scope, false);
          else args.push(this.evalExpr(New.arg(node, i), scope));
        }
        return hostConstructor
          ? this.relaxedHostConstruct(callee as Function, args, node)
          : this.constructRostered(callee, args, node);
      }
      case "Member": {
        this.meter.charge("Member", node);
        if (Member.object(node).kind === "Super") return this.superReference(node, scope).value;
        const obj = this.evalExpr(Member.object(node), scope);
        return this.readProperty(obj, Member.name(node), node);
      }
      case "PrivateMember": {
        this.meter.charge("PrivateMember", node);
        const obj = this.evalExpr(PrivateMember.object(node), scope);
        return this.readPrivate(
          this.relaxedResolve(obj, node),
          this.privateNameOf(node, scope),
          node,
        );
      }
      case "Index": {
        this.meter.charge("Index", node);
        if (Index.object(node).kind === "Super") return this.superReference(node, scope).value;
        const obj = this.evalExpr(Index.object(node), scope);
        const key = this.evalExpr(Index.index(node), scope);
        return this.readIndexed(obj, key, node);
      }
      case "OptionalChain":
        return this.evalOptionalChain(node, scope);
      case "Arrow": {
        this.refuseCompiledOnlyFunction(node);
        this.meter.charge("Arrow", node);
        return this.makeClosure(node, scope);
      }
      case "FunctionExpr": {
        this.refuseCompiledOnlyFunction(node);
        this.meter.charge("FunctionExpr", node);
        return this.makeClosure(node, scope);
      }
      case "ObjectLit": {
        if (this.relaxed === undefined) this.refuseObjectMethods(node);
        const propertyCount = ObjectLit.propertyCount(node);
        this.meter.charge("ObjectLit", node, propertyCount * FUEL_SURCHARGE.perElement);
        const out: Record<PropertyKey, unknown> = {};
        for (let i = 0; i < propertyCount; i++) {
          const prop = ObjectLit.property(node, i);
          if (prop.kind === "Spread") {
            this.meter.charge("Spread", prop);
            this.copyOwnEnumerable(out, this.evalExpr(Spread.value(prop), scope), prop);
            continue;
          }
          let key: PropertyKey;
          let valueNode: NormNode;
          if (Prop.is(prop) || MethodProp.is(prop)) {
            this.meter.charge(prop.kind, prop);
            key = Prop.is(prop) ? Prop.key(prop) : MethodProp.key(prop);
            valueNode = Prop.is(prop) ? Prop.value(prop) : MethodProp.method(prop);
          } else if (ComputedProp.is(prop) || ComputedMethodProp.is(prop)) {
            this.meter.charge(prop.kind, prop);
            key = this.literalKey(
              this.evalExpr(
                ComputedProp.is(prop) ? ComputedProp.key(prop) : ComputedMethodProp.key(prop),
                scope,
              ),
              prop,
            );
            valueNode = ComputedProp.is(prop)
              ? ComputedProp.value(prop)
              : ComputedMethodProp.method(prop);
          } else {
            return err(
              "KST_INTERPRETER_EVALUATION_INVALID",
              "unexpected object-literal member",
              node,
            );
          }
          // `out[key] = v` invokes the inherited __proto__ setter for the
          // magic keys → prototype pollution. Refuse them on BOTH the static
          // and computed construction paths, matching read/write.
          if (typeof key === "string" && BLOCKED_KEYS.has(key))
            err("KST_PROTOTYPE_MEMBER_AT_RUNTIME", `forbidden object-literal key ${key}`, prop);
          let value: unknown;
          if (MethodProp.is(prop) || ComputedMethodProp.is(prop)) {
            value = this.objectMethod(valueNode as NormNodeOf<"FunctionExpr">, scope, key);
          } else {
            const fn = this.anonymousFunction(valueNode);
            value =
              fn === undefined
                ? this.evalExpr(valueNode, scope)
                : this.namedFunction(fn, scope, keyFunctionName(key));
          }
          out[key] = this.edgeValue(value);
          this.retainObjectEdge(out, key, value);
        }
        this.alloc?.("object", Reflect.ownKeys(out).length, node);
        GUARD.active?.born(out);
        return out;
      }
      case "ArrayLit": {
        const elementCount = ArrayLit.elementCount(node);
        this.meter.charge("ArrayLit", node, elementCount * FUEL_SURCHARGE.perElement);
        const out: unknown[] = [];
        for (let i = 0; i < elementCount; i++)
          this.spliceInto(out, ArrayLit.element(node, i), scope, true);
        this.alloc?.("array", out.length, node);
        GUARD.active?.born(out);
        return out;
      }
      case "Element":
        if (this.relaxed !== undefined) return this.evalRelaxedElement(node, scope, true);
        return this.evalElement(node, scope);
      case "PropRead":
        if (this.relaxed !== undefined) return this.evalPropRead(node, scope);
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected expression kind ${node.kind}`,
          node,
        );
      case "Fragment":
        if (this.relaxed !== undefined) return this.evalRelaxedFragment(node, scope);
        // Representation-only compiled JSX. This is deliberately a refusal
        // arm, not an evaluator: a fragment must never acquire interpreted
        // array/descriptor semantics or ambient authority.
        return this.refuseCompiledOnlyFragment(node);
      case "Attr":
      case "JsxText":
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected expression kind ${node.kind}`,
          node,
        );
      case "Await":
        // Relaxed mode evaluates Await on the resumable path only.
        if (this.relaxed !== undefined) {
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "await requires the resumable path of an async function; " +
              "Program qualification should have refused this position",
            node,
          );
        }
        // This arm is UNREACHABLE by construction and is written
        // out so it cannot be mistaken for a TODO. `Await` is admitted only in
        // the native server-module lane, which executes as an ES module in the
        // worker — never here, and with no meter running. Evaluating one would
        // need a suspension point inside a synchronous evaluator, which is a new
        // window in all three of: deterministic fuel, transactional
        // disposal, and frozen interpreted-tier inputs (docs/specs/product-invariants.md). If this
        // ever fires, the defect is upstream — graph normalize admitted the node
        // somewhere it should not have — and the right repair is there, not a
        // suspension implementation here. Fuel row `Await: 0`
        // depends on this staying unreachable.
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "await cannot be evaluated on the interpreted tier: it is admitted only in the " +
            "native server-module lane, which runs as an ES module. Reaching this " +
            "point means the normal form carried an Await where graph admission should have " +
            "refused it.",
          node,
        );
      case "Yield":
        // A generator body evaluates `yield` only at statement level, on the resumable path
        // (`yieldAsync`); qualification refuses every other position (`yield-position`).
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "yield is evaluated only at statement level in a generator body; reaching this point " +
            "means qualification admitted a yield in another position",
          node,
        );
      case "Spread":
        // Containers splice; a bare eval would silently treat the operand as one
        // element. Fail closed so a missed splice cannot succeed wrong.
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "spread cannot be evaluated as a value: it is admitted only as a child of ArrayLit, " +
            "ObjectLit, or Call, where the interpreter splices the operand",
          node,
        );
      default: {
        // Split forms are dispatched by guards, not by kind: `x as T` and `x!` (`NonNull`).
        // An inline `"use server"` function is never evaluated: a linked view replaces it
        // with a reference.
        const operand = assertionOperand(node);
        // Relaxed mode erases the assertion (`x as T` and `x!` evaluate `x`).
        if (operand !== undefined && this.relaxed !== undefined)
          return this.evalExpr(operand, scope);
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected expression kind ${node.kind}`,
          node,
        );
      }
    }
  }

  /** Relaxed mode: `new` on a live host value is native [[Construct]]; its arguments splice spreads. */
  private isRelaxedHostConstructor(callee: unknown): boolean {
    return (
      this.relaxed !== undefined &&
      typeof callee === "function" &&
      CONSTRUCTOR_ROSTER.get(callee) === undefined
    );
  }

  /** `new` on an interpreter-owned constructor, with its arguments already evaluated. */
  private constructRostered(callee: unknown, args: unknown[], node: NormNodeOf<"New">): unknown {
    const rostered = CONSTRUCTOR_ROSTER.get(callee);
    if (rostered === undefined) {
      const detail =
        "`new` requires a rostered constructor; capabilities and ordinary functions are not constructible";
      // Native throws for a non-function; it would construct a closure, MethodRef or host
      // function, which Karst refuses (a Karst limitation, not an interpreted-code error).
      if (
        isNonObject(callee) ||
        (typeof callee === "object" &&
          !isClosure(callee) &&
          !isMethodRef(callee) &&
          !isInvocationBinding(callee) &&
          callableNamespaceRecord(callee) === undefined)
      ) {
        this.raise("TypeError", `${calleeText(node)} is not a constructor`, detail, node);
      }
      return err("KST_INTERPRETED_FORM_UNSUPPORTED", detail, node);
    }
    if (!CONSTRUCTIBLE.has(rostered)) {
      // Fail-closed default for the next roster addition. CONSTRUCTIBLE is
      // currently universal, so this arm is unreachable today. Without it a
      // future non-constructible name falls through to native(), which
      // recodes the host throw as KST_INTERPRETED_FORM_UNSUPPORTED "uncoded host throw". Keep the
      // arm: KST_INTERPRETER_EVALUATION_INVALID is the right code; KST_INTERPRETED_FORM_UNSUPPORTED would be the wrong one.
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `new ${rostered}() cannot be evaluated on the interpreted tier: the constructor is rostered but not constructible`,
        node,
      );
    }
    // No-arg `new Date()` takes the per-run reading. The constructor itself
    // refuses empty args (no host Date.now), so this is the only admission.
    let constructArgs =
      callee === AUTHORED_DATE && args.length === 0 ? [this.clockReading(node)] : args;
    if (
      (callee === AUTHORED_SET || callee === AUTHORED_MAP) &&
      args.length > 0 &&
      args[0] !== undefined &&
      args[0] !== null
    ) {
      const items = this.materializeIterable(args[0], node, false);
      const copy: unknown[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = this.readObjectEdge(items, String(i), items[i]);
        if (callee === AUTHORED_MAP && !Array.isArray(item) && isNonObject(item)) {
          // Native `new Map([5])` throws; an object entry that is not an array stays the
          // refusal in `mintAuthoredMap`.
          this.raise(
            "TypeError",
            `Iterator value ${nativeMessageValue(item)} is not an entry object`,
            "Map constructor iterable entries must be arrays of [key, value]",
            node,
          );
        }
        if (callee === AUTHORED_MAP && Array.isArray(item)) {
          const pair: unknown[] = [];
          const pairLength = ownArrayLength(item);
          for (let j = 0; j < pairLength; j++) {
            this.pushRetained(pair, this.readObjectEdge(item, String(j), item[j]));
          }
          copy.push(pair);
        } else {
          copy.push(item);
        }
      }
      constructArgs = [copy];
    }
    const instance = this.nativeBuiltin(node, () =>
      (callee as (...a: readonly unknown[]) => unknown)(...constructArgs),
    );
    if (args.some((a) => this.isTainted(a))) this.taint(instance);
    // Construction copies members. A tainted iterable taints the copies
    // (same as reading them out); a tainted copy taints the collection
    // (same as add / Map.set).
    const iterableTainted = args.length > 0 && this.isTainted(args[0]);
    const collection = instance as object;
    forEachAuthoredSetElement(instance, (el) => {
      if (iterableTainted) this.taint(el);
      if (this.isTainted(el)) {
        const retained = this.retainedSetEdges.get(collection) ?? new Set<unknown>();
        retained.add(el);
        this.retainedSetEdges.set(collection, retained);
        this.taint(instance);
      }
    });
    forEachAuthoredMapEntry(instance, (k, v) => {
      if (iterableTainted) {
        this.taint(k);
        this.taint(v);
      }
      this.retainMapEdge(collection, k, v, false);
      if (this.isTainted(k) || this.isTainted(v)) this.taint(instance);
    });
    // Construction from an iterable is O(n). Charge alloc at the resulting
    // length — same rule as chargeResultAlloc. Do not invent a per-element
    // FuelMeter policy (#877).
    if (args.length > 0 && args[0] !== undefined) {
      const setSize = authoredSetSize(instance);
      if (setSize !== undefined) this.alloc?.("array", setSize, node);
      else {
        const mapSize = authoredMapSize(instance);
        if (mapSize !== undefined) this.alloc?.("array", mapSize, node);
      }
    }
    return instance;
  }

  /** An Element is an inert, recursively frozen pure value. */
  private evalElement(node: NormNodeOf<"Element">, scope: Scope): unknown {
    this.validateElementTree(node);
    const parts = this.validatedElements.get(node)!;
    this.meter.charge("Element", node);
    const attrs: Record<string, unknown> = {};
    const children: unknown[] = [];

    for (const attr of parts.attrs) {
      if (attr.kind !== "Attr")
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected Element child kind ${attr.kind}`,
          attr,
        );
      this.meter.charge("Attr", attr);
      const name = Attr.name(attr);
      const value = this.evalExpr(Attr.value(attr), scope);
      // Define an own data property so even a hand-built `__proto__` attr is
      // inert descriptor data rather than an inherited setter invocation.
      Object.defineProperty(attrs, name, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      this.retainObjectEdge(attrs, name, value);
    }
    // Structural attachment wire — charge fuel, not a rendered child.
    if (parts.ref !== undefined) this.meter.charge("RefWire", parts.ref);
    for (const child of parts.content) {
      if (child.kind === "Element") {
        this.pushRetained(children, this.evalExpr(child, scope));
      } else if (child.kind === "JsxText") {
        this.meter.charge("JsxText", child);
        this.pushRetained(children, JsxText.text(child));
      } else {
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected Element child kind ${child.kind}`,
          child,
        );
      }
    }

    const descriptor = { $element: Element.tag(node), attrs, children };
    // Allocation convention: fresh objects charge property count;
    // fresh arrays charge element count. All three containers are owned by
    // this Element and named by its node in deterministic post-order.
    this.alloc?.("object", Object.keys(attrs).length, node);
    this.alloc?.("array", children.length, node);
    this.alloc?.("object", Object.keys(descriptor).length, node);
    return deepFreeze(descriptor);
  }

  /**
   * Defense in depth for hand-built IR: validate the complete subtree before
   * evaluating its first Attr. This prevents an invalid value (notably Call)
   * from invoking authority before a later malformed child is discovered.
   */
  private validateElementTree(node: NormNode): void {
    if (this.validatedElements.has(node)) return;

    type Work = readonly [role: "element" | "value", node: NormNode];
    const work: Work[] = [["element", node]];
    const seenElements = new Set<NormNode>();
    const seenValues = new Set<NormNode>();
    const elementsToCertify: [NormNode, ElementParts][] = [];

    while (work.length > 0) {
      const [role, current] = work.pop()!;
      if (role === "element") {
        if (this.validatedElements.has(current) || seenElements.has(current)) continue;
        seenElements.add(current);
        // The schema's local shape: one non-empty tag atom and
        // AttrList · TypeArgs|Missing · RefWire|Missing · content*, so the fixed fields exist
        // before any accessor reads them.
        if (current.kind !== "Element" || !wellShaped(current)) {
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "malformed Element atoms or arity",
            current,
          );
        }
        // No type arguments.
        if (Element.typeArgList(current) !== undefined) {
          return err("KST_INTERPRETER_EVALUATION_INVALID", "malformed Element atoms", current);
        }
        const parts = elementParts(current);
        elementsToCertify.push([current, parts]);
        const names = new Set<string>();
        for (const child of parts.attrs) {
          if (child.kind !== "Attr")
            return err(
              "KST_INTERPRETER_EVALUATION_INVALID",
              `unexpected Element child kind ${child.kind}`,
              child,
            );
          if (!wellShaped(child)) {
            return err(
              "KST_INTERPRETER_EVALUATION_INVALID",
              "malformed Attr atoms or arity",
              child,
            );
          }
          const name = Attr.name(child);
          if (names.has(name))
            return err("KST_INTERPRETER_EVALUATION_INVALID", `duplicate Attr ${name}`, child);
          names.add(name);
          work.push(["value", Attr.value(child)]);
        }
        const ref = parts.ref;
        if (
          ref !== undefined &&
          (ref.kind !== "RefWire" ||
            // The local shape admits one Ident leaf as the target.
            !wellShaped(ref) ||
            !wellShaped(RefWire.target(ref)))
        ) {
          return err("KST_INTERPRETER_EVALUATION_INVALID", "malformed RefWire atoms or arity", ref);
        }
        for (const child of parts.content) {
          if (child.kind === "Element") {
            work.push(["element", child]);
          } else if (child.kind === "JsxText") {
            if (!wellShaped(child)) {
              return err(
                "KST_INTERPRETER_EVALUATION_INVALID",
                "malformed JsxText atoms or arity",
                child,
              );
            }
          } else if (child.kind === "Fragment") {
            return this.refuseCompiledOnlyFragment(child);
          } else {
            return err(
              "KST_INTERPRETER_EVALUATION_INVALID",
              `unexpected Element child kind ${child.kind}`,
              child,
            );
          }
        }
        continue;
      }

      if (seenValues.has(current)) continue;
      seenValues.add(current);
      switch (current.kind) {
        case "StrLit":
        case "NumLit":
        case "Ident":
        case "BoolLit":
        case "NullLit":
          if (wellShaped(current)) continue;
          break;
        case "ArrayLit": {
          if (!wellShaped(current)) break;
          const elementCount = ArrayLit.elementCount(current);
          for (let i = 0; i < elementCount; i++) work.push(["value", ArrayLit.element(current, i)]);
          continue;
        }
        case "ObjectLit": {
          if (!wellShaped(current)) break;
          const propertyCount = ObjectLit.propertyCount(current);
          for (let i = 0; i < propertyCount; i++) {
            const prop = ObjectLit.property(current, i);
            // Split kind: a MethodProp is no ordinary Prop and refuses here.
            if (!Prop.is(prop) || !wellShaped(prop)) {
              return err(
                "KST_INTERPRETER_EVALUATION_INVALID",
                "object Attr value admits ordinary Prop entries only",
                prop,
              );
            }
            work.push(["value", Prop.value(prop)]);
          }
          continue;
        }
        case "Fragment":
          return this.refuseCompiledOnlyFragment(current);
        default:
          break;
      }
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `malformed or forbidden Attr value kind ${current.kind}`,
        current,
      );
    }

    // Transactional certificate: a failed walk above writes nothing, so no
    // later evaluation can observe a partially validated subtree.
    for (const [element, parts] of elementsToCertify) this.validatedElements.set(element, parts);
  }

  /**
   * In-place update guard (`update-guard.ts`): `value` is read whole, by a built-in or host code
   * that walks it. A deep read reaches the own data of interpreter-owned objects.
   */
  private guardReadWhole(value: unknown): void {
    const guard = GUARD.active;
    if (guard?.mode !== "rerun" || value === null || typeof value !== "object") return;
    guard.readWhole(value, this.guardWalk, this.guardHostValue);
  }

  /**
   * The update guard's walk of a value: the own data of interpreter-owned objects. A host object is
   * not walked (a store proxy tracks reads), so a re-run cannot see the authored values a kept one
   * holds (`Array.of(o)`, an element a host iterator yielded): reading it whole falls back.
   */
  private readonly guardWalk = (object: object): unknown[] => {
    if (this.live.has(object) && !this.classInstances.has(object)) {
      const guard = GUARD.active;
      if (guard?.mode === "rerun" && !this.realmValues.has(object) && !guard.fresh(object))
        guard.readHostWhole(object);
      return [];
    }
    const values: unknown[] = [];
    for (const key of Reflect.ownKeys(object)) {
      const descriptor = Reflect.getOwnPropertyDescriptor(object, key);
      if (descriptor !== undefined && "value" in descriptor) values.push(descriptor.value);
    }
    return values;
  };

  /**
   * The update guard's walk of what a Router builder reads (`BuilderWalk`): the own data, accessor
   * functions and prototype of an interpreter-owned object or of a builder's result. An exposed
   * closure's body runs under the guard; a realm built-in is not state. An object host code holds
   * may reach anything (a store proxy, a `Map`, a host function's captures): `undefined`.
   */
  private readonly guardBuilderWalk = (object: object): readonly unknown[] | undefined => {
    // A namespace builder is what each schema it built refers to (`reference`): host code, not
    // state.
    if (
      this.exposedClosures.has(object) ||
      this.realmValues.has(object) ||
      isNamespaceBuilder(object)
    )
      return [];
    if (this.live.has(object) && !this.classInstances.has(object) && !GUARD.active!.built(object))
      return undefined;
    const values: unknown[] = [];
    for (const key of Reflect.ownKeys(object)) {
      const descriptor = Reflect.getOwnPropertyDescriptor(object, key);
      if (descriptor === undefined) continue;
      if ("value" in descriptor) values.push(descriptor.value);
      else values.push(descriptor.get, descriptor.set);
    }
    const proto: unknown = Reflect.getPrototypeOf(object);
    if (!INTRINSIC_PROTOTYPES.has(proto)) values.push(proto);
    return values;
  };

  /**
   * The update guard's walk of what host code can reach from `object` at load
   * (`UpdateGuard.reach`): the entries of a realm `Map` or `Set`, the elements of an array, and the
   * own data and prototype of an object or class constructor the interpreter allocated, or of an
   * object that is not host code's. A realm built-in is not state, and an interpreted function runs
   * under the guard. Host code's own representation is not walked: what it holds, host code had.
   */
  private readonly guardReachWalk = (object: object): unknown[] => {
    if (this.realmValues.has(object) || isClosure(object) || isMethodRef(object)) return [];
    const values: unknown[] = [];
    const live =
      this.live.has(object) &&
      !this.classInstances.has(object) &&
      GUARD.active?.allocated(object) !== true;
    try {
      if (object instanceof Map)
        Map.prototype.forEach.call(object, (value: unknown, key: unknown) => {
          values.push(key, value);
        });
      else if (object instanceof Set)
        Set.prototype.forEach.call(object, (value: unknown) => {
          values.push(value);
        });
      else if (live && Array.isArray(object))
        for (let index = 0; index < object.length; index++) values.push(object[index]);
    } catch {
      // A proxy or another realm's collection: host code's own representation.
    }
    if (live) return values;
    for (const key of Reflect.ownKeys(object)) {
      const descriptor = Reflect.getOwnPropertyDescriptor(object, key);
      if (descriptor !== undefined && "value" in descriptor) values.push(descriptor.value);
    }
    const proto: unknown = Reflect.getPrototypeOf(object);
    if (!INTRINSIC_PROTOTYPES.has(proto)) values.push(proto);
    return values;
  };

  /**
   * Update guard, load: whether host code can reach what interpreted code stores into `target`:
   * `target` is in reach, a realm value, or live and not allocated by the interpreter.
   */
  private guardHeld(guard: UpdateGuard, target: object): boolean {
    return (
      guard.mode === "load" &&
      (guard.reaches(target) ||
        this.realmValues.has(target) ||
        (this.live.has(target) && !guard.allocated(target)))
    );
  }

  /** Host code created `object` and may still write it; a realm built-in is not state. */
  private readonly guardHostValue = (object: object): boolean =>
    this.live.has(object) && !this.realmValues.has(object);

  /**
   * In-place update guard: iterating `value` reads it, and advances it when it is an iterator (it
   * inherits `%IteratorPrototype%`; a collection or array restarts), which writes it. The check
   * reads no property: a store proxy tracks reads, and a pending projection's throw.
   */
  private guardIteration(guard: UpdateGuard, value: unknown): void {
    if (value === null || typeof value !== "object") return;
    if (Object.prototype.isPrototypeOf.call(ITERATOR_PROTOTYPE, value))
      guard.object(value, undefined);
    this.guardReadWhole(value);
  }

  /**
   * In-place update guard: a host call. Host code runs outside the guard, so a guarded statement
   * calls only host functions whose effect it sees: a realm built-in that keeps nothing (a callback
   * it calls runs now, under the guard; it reads its receiver and arguments, may write one of them,
   * and advances an iterator it consumes), output and nondeterministic sources (`console`,
   * `Math.random`), a reactive factory, Router builder or namespace builder (the catalog's `v`)
   * given only interpreted functions or read-only ones (its callbacks run under the guard while it
   * runs; a builder's own reads do not, `UpdateGuard.builderCall`), and a read-only function a
   * factory returned. A Router query declaration's own constructor and wrapper calls build it. A
   * registering row (Router's `action`, `withOptimism`) runs in a re-run only under the instance's
   * registration journal (`UpdateGuard.registering`). Any other call aborts a re-run; at load it
   * marks what it reaches as written by host code, and returns true: the caller ends the call
   * (`UpdateGuard.hostReturned`).
   */
  private guardHostCall(
    guard: UpdateGuard,
    callee: Function,
    realm: RealmEffect | undefined,
    factory: boolean,
    registering: RegisteringRow | undefined,
    outThis: unknown,
    outArgs: readonly unknown[],
    node: NormNode,
  ): boolean {
    if (realm !== undefined) {
      if (realm === "output") return false;
      const written = realm === "writes" ? outThis : realm === "writes-first" ? outArgs[0] : null;
      if ((typeof written === "object" && written !== null) || typeof written === "function") {
        guard.object(written, undefined, this.guardHostValue(written));
        if (this.guardHeld(guard, written))
          guard.stored(realm === "writes" ? outArgs : outArgs.slice(1), this.guardReachWalk);
      }
      // A RegExp argument's `lastIndex` is read and written.
      if (REGEXP_STRING_METHODS.has(callee) && outArgs[0] instanceof RegExp)
        guard.object(outArgs[0], undefined);
      // A parse with a reviver: what it created is the statement's own, a value the reviver
      // returned (a kept object) is not. The reviver is handed each created value.
      if (callee === JSON.parse && typeof outArgs[1] === "function") {
        const reviver = outArgs[1];
        const parsed = new Set<object>();
        REVIVED.set(outArgs, parsed);
        // Every argument is forwarded (`context` included); only a value not yet born is the parse's.
        (outArgs as unknown[])[1] = function (this: unknown, ...args: unknown[]) {
          const value = args[1];
          if (typeof value === "object" && value !== null && !guard.allocated(value))
            parsed.add(value);
          return Reflect.apply(reviver, this, args) as unknown;
        };
      }
      this.guardReadWhole(outThis);
      for (const value of outArgs) {
        this.guardIteration(guard, value);
        // A reader the built-in calls natively reads host state, as a call of it does.
        if (guard.mode === "rerun" && isReactiveReader(value)) guard.readHost(value as object);
      }
      return false;
    }
    // A realm namespace (`Reflect`, `Intl`) is the receiver, not state.
    const values = this.realmValues.has(outThis as object) ? outArgs : [outThis, ...outArgs];
    if (registering !== undefined) {
      // A listed row: it keeps what it is given (an action its function and options).
      guard.registering(
        registering,
        outArgs[0],
        () => `calls host function ${hostFunctionName(callee)}`,
      );
      return guard.hostCall(values, this.guardReachWalk, false);
    }
    if (factory) {
      // A host function it is given would run outside the guard.
      const handed = outArgs.find(
        (value) =>
          typeof value === "function" &&
          !this.exposedClosures.has(value) &&
          !isReactiveReader(value) &&
          !REALM_METHODS.has(value),
      );
      // A listed row may keep what it is given: at load, host code can reach it.
      if (handed === undefined) return guard.hostCall(values, this.guardReachWalk, false);
      guard.escape(
        () => `hands host function ${hostFunctionName(handed as Function)} to a reactive factory`,
      );
    } else if (isReactiveReader(callee)) {
      // It reads host state, which host code may have written later at load (a signal's setter).
      guard.readHost(callee);
      return guard.hostCall(values, this.guardReachWalk, false);
    } else if (
      this.nativeDeclaration !== undefined &&
      (QUERY_DECL_KINDS as readonly string[]).includes(this.nativeDeclaration.kind) &&
      (node === this.nativeDeclaration || this.declarationInitializer?.node === node)
    )
      return guard.hostCall(values, this.guardReachWalk, false);
    else guard.escape(() => `calls host function ${hostFunctionName(callee)}`);
    return guard.hostCall(values, this.guardReachWalk);
  }

  /**
   * In-place update guard: `callee` is the bound `format` or `compare` function of `receiver`, an
   * `Intl` instance (`INTL_BOUND_GETTERS`), which reads like the realm method it binds.
   */
  private intlBoundMethod(callee: Function, receiver: unknown): RealmEffect | undefined {
    if (typeof receiver !== "object" || receiver === null) return undefined;
    try {
      const get = INTL_BOUND_GETTERS.get(Reflect.getPrototypeOf(receiver));
      return get !== undefined && Reflect.apply(get, receiver, []) === callee ? "reads" : undefined;
    } catch {
      // A proxy's trap, or a receiver without the getter's internal slots.
      return undefined;
    }
  }

  /**
   * In-place update guard: values a realm constructor copies (`new Map(entries)`). It reads them,
   * through their non-intrinsic prototypes too (an `Intl` or `Error` options bag is read by
   * `[[Get]]`), and keeps any function they hold, which would run outside the guard.
   */
  private guardCopiedArguments(guard: UpdateGuard, values: readonly unknown[]): void {
    const seen = new Set<object>();
    const visit = (value: unknown): void => {
      if (value === null || (typeof value !== "object" && typeof value !== "function")) return;
      if (seen.has(value)) return;
      seen.add(value);
      if (this.exposedClosures.has(value))
        return guard.escape("hands an interpreted function to host code");
      if (this.realmValues.has(value)) return;
      this.guardReadWhole(value);
      if (this.live.has(value) && !this.classInstances.has(value)) return;
      for (const key of Reflect.ownKeys(value)) {
        const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
        if (descriptor === undefined) continue;
        if ("value" in descriptor) visit(descriptor.value);
        else if (descriptor.get !== undefined || descriptor.set !== undefined)
          return guard.escape("hands an interpreted accessor to host code");
      }
      const proto: unknown = Reflect.getPrototypeOf(value);
      if (!INTRINSIC_PROTOTYPES.has(proto)) visit(proto);
    };
    for (const value of values) {
      this.guardIteration(guard, value);
      visit(value);
    }
  }

  /**
   * In-place update guard: a built-in's new result is the statement's own: the whole graph of a
   * parse (`deep`), the result and its pair arrays (`Object.entries`), or the result alone.
   */
  private guardBornResult(
    guard: UpdateGuard,
    result: unknown,
    extent: "deep" | "pairs" | "shallow",
  ): void {
    if (result === null || typeof result !== "object" || guard.fresh(result)) return;
    guard.born(result);
    if (extent === "shallow") return;
    for (const child of Object.values(result))
      this.guardBornResult(guard, child, extent === "deep" ? "deep" : "shallow");
  }

  /** External ESM Promises keep host identity without admitting strict writes to that identity. */
  private isReadonlyValue(value: object): boolean {
    return (
      (this.relaxed === undefined && this.linkedExternalPromises.has(value)) ||
      Object.isFrozen(value)
    );
  }

  /** A pass-through Promise's own properties never crossed the strict data boundary. */
  private assertReadableValue(value: unknown, node?: NormNode): void {
    if (
      this.relaxed === undefined &&
      value !== null &&
      typeof value === "object" &&
      this.linkedExternalPromises.has(value)
    ) {
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        "external Promise is pass-through only; its properties cannot be inspected",
        node,
      );
    }
  }

  private evalAssign(node: NormNodeOf<"Assign">, scope: Scope): unknown {
    this.meter.charge("Assign", node);
    const op = Assign.op(node);
    const rhsNode = Assign.value(node);
    const target = Assign.target(node);
    if (AssignArrayPattern.is(target) || AssignObjectPattern.is(target)) {
      // Strict qualification refuses a destructuring assignment.
      if (this.relaxed === undefined)
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "a destructuring assignment is evaluated only in relaxed mode",
          node,
        );
      const value = this.evalExpr(rhsNode, scope);
      this.assignPattern(target, value, scope);
      return value;
    }
    return this.evalWriteTarget(node, target, scope, (current) => {
      if (op === "=")
        return written(
          Ident.is(target)
            ? this.evalNamed(rhsNode, scope, Ident.name(target))
            : this.evalExpr(rhsNode, scope),
        );
      const before = current(); // read target, then rhs (JS order)
      const rhs = this.evalExpr(rhsNode, scope);
      return written(this.binary(node, op.slice(0, -1), before, rhs));
    });
  }

  /**
   * A destructuring assignment target (`[a, o.b = d] = v`, `({ k: a, ...r } = v)`) given its
   * evaluated source. Each leaf runs in JavaScript's order: its reference (a member leaf's object
   * and key), the element read, the default when the read is `undefined`, then the store, which
   * writes as a plain `=` does (`evalWriteTarget`). A nested pattern takes the defaulted value.
   */
  private assignPattern(target: NormNode, value: unknown, scope: Scope): void {
    if (AssignArrayPattern.is(target)) {
      const elementCount = AssignArrayPattern.elementCount(target);
      let slots = 0;
      for (let i = 0; i < elementCount; i++) {
        if (AssignArrayPattern.element(target, i).kind !== "Missing") slots += 1;
      }
      this.meter.charge("AssignArrayPattern", target, slots * FUEL_SURCHARGE.perElement);
      this.withPatternItems(value, target, (items) => {
        for (let i = 0; i < elementCount; i++) {
          const slot = AssignArrayPattern.element(target, i);
          if (slot.kind === "Missing") {
            items.skip();
          } else if (AssignRest.is(slot)) {
            this.meter.charge("AssignRest", slot);
            this.assignLeaf(AssignRest.target(slot), () => items.rest(slot), undefined, scope);
          } else if (AssignDefault.is(slot)) {
            this.meter.charge("AssignDefault", slot);
            this.assignLeaf(
              AssignDefault.target(slot),
              items.item,
              AssignDefault.default(slot),
              scope,
            );
          } else {
            this.assignLeaf(slot, items.item, undefined, scope);
          }
        }
      });
      return;
    }
    if (!AssignObjectPattern.is(target))
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `unexpected assignment pattern kind ${target.kind}`,
        target,
      );
    this.meter.charge("AssignObjectPattern", target);
    this.requireDestructurable(value, target);
    const extracted = new Set<string>();
    const propertyCount = AssignObjectPattern.propertyCount(target);
    for (let i = 0; i < propertyCount; i++) {
      const child = AssignObjectPattern.property(target, i);
      if (AssignPatternProp.is(child)) {
        const key = AssignPatternProp.key(child);
        extracted.add(key);
        this.meter.charge("AssignPatternProp", child);
        this.assignLeaf(
          AssignPatternProp.target(child),
          () => this.readProperty(value, key, child),
          AssignPatternProp.default(child),
          scope,
        );
      } else {
        this.meter.charge("AssignRest", child);
        this.assignLeaf(
          AssignRest.target(child),
          () => this.ownEnumerableRest(value, extracted, child),
          undefined,
          scope,
        );
      }
    }
  }

  /** One destructuring-assignment leaf: its reference, `read`, its default, the store. */
  private assignLeaf(
    leaf: NormNode,
    read: () => unknown,
    def: NormNode | undefined,
    scope: Scope,
  ): void {
    const assigned = (): unknown => {
      const value = read();
      return value === undefined && def !== undefined
        ? this.evalBindingDefault(def, leaf, scope)
        : value;
    };
    if (AssignArrayPattern.is(leaf) || AssignObjectPattern.is(leaf))
      this.assignPattern(leaf, assigned(), scope);
    else this.evalWriteTarget(leaf, leaf, scope, () => written(assigned()));
  }

  private evalUpdate(node: NormNodeOf<"Update">, scope: Scope): unknown {
    this.meter.charge("Update", node);
    const op = Update.op(node);
    const fix = Update.fix(node);
    return this.evalWriteTarget(node, Update.target(node), scope, (current) => {
      const before = current();
      // Host update semantics: ToNumeric on the old value, then +/- 1.
      const numeric =
        this.relaxed === undefined || typeof before === "number"
          ? asHostScalar(before, node)
          : this.numericOf(before, node);
      return this.nativeBuiltin(node, () => {
        let value = numeric as number;
        const old = op === "++" ? value++ : value--;
        return { stored: value, result: fix === "prefix" ? value : old };
      });
    });
  }

  /**
   * Write the target of an `Assign` or `Update`. `compute` receives a reader
   * for the target's current value and returns the value to store and the
   * expression result.
   */
  private evalWriteTarget(
    node: NormNode,
    target: NormNode,
    scope: Scope,
    compute: (current: () => unknown) => WriteResult,
  ): unknown {
    if (target.kind === "Ident")
      return this.writeBinding(Ident.name(target), node, target, scope, compute);
    const reference = this.writeReference(node, target, scope);
    if (reference.kind === "binding")
      return this.writeBinding(reference.name, node, target, scope, compute);
    const { stored, result } = compute(() => this.readWriteTarget(reference, node));
    this.storeWriteTarget(reference, stored, node);
    return result;
  }

  private writeBinding(
    name: string,
    node: NormNode,
    target: NormNode,
    scope: Scope,
    compute: (current: () => unknown) => WriteResult,
  ): unknown {
    const { stored, result } = compute(() => this.readStored(scope.get(name, target)));
    scope.assign(name, this.retainForStorage(stored), node);
    return result;
  }

  /**
   * A non-identifier write target, with its receiver and key evaluated in source order. Writing
   * and, for a compound write, reading it are separate steps, so an awaited value can come between.
   */
  private writeReference(node: NormNode, target: NormNode, scope: Scope): WriteReference {
    if (target.kind === "PrivateMember") {
      this.meter.charge("PrivateMember", target);
      const object = this.evalExpr(PrivateMember.object(target), scope);
      return {
        kind: "private",
        object: this.relaxedResolve(object, target),
        name: this.privateNameOf(target, scope),
      };
    }
    let obj: unknown;
    let key: PropertyKey;
    if (target.kind === "PropRead" && this.relaxed !== undefined) {
      this.meter.charge("PropRead", target);
      const base = this.propReadWriteBase(target, scope);
      if (base.kind === "binding") return base;
      obj = base.object;
      key = base.key;
    } else if (target.kind === "Member" || target.kind === "Index") {
      // Member / Index targets: charge the access node, resolve receiver + key.
      this.meter.charge(target.kind, target);
      obj = this.evalExpr(
        target.kind === "Member" ? Member.object(target) : Index.object(target),
        scope,
      );
      key =
        target.kind === "Member"
          ? Member.name(target)
          : toPropertyKey(
              this.evalExpr(Index.index(target), scope),
              target,
              this.relaxed !== undefined,
            );
    } else {
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `unexpected assignment target kind ${target.kind}`,
        target,
      );
    }
    if (this.relaxed !== undefined && isInvocationBinding(obj)) {
      obj = this.resolveInvocationBinding(obj, node, this.runState);
    }
    if (typeof key === "string" && BLOCKED_KEYS.has(key))
      err("KST_PROTOTYPE_MEMBER_AT_RUNTIME", `forbidden property ${key}`, node);
    refuseWellKnownKey(key, node);
    if (!this.isLive(obj)) this.refuseInterpreterWrite(obj, key, node);
    return { kind: "property", object: obj, key };
  }

  /** The current value of a property write target, read as a compound write reads it. */
  private readWriteTarget(reference: TargetWriteReference, node: NormNode): unknown {
    if (reference.kind === "private")
      return this.privateValue(reference.object, reference.name, node);
    const { object: obj, key } = reference;
    if (this.isLive(obj)) {
      const live = obj as Record<PropertyKey, unknown>;
      // An authored-class receiver resolves minted getters and setters in the interpreter.
      return this.isClassHolder(live)
        ? this.getMember(live, key, live, node)
        : this.readLive(live, key, node);
    }
    if (obj === null || obj === undefined) {
      // As natively: a compound write (`this.n++`) fails reading the target.
      this.raise(
        "TypeError",
        `Cannot read properties of ${String(obj)} (reading '${keyText(key)}')`,
        `cannot write property ${keyText(key)} of ${describeRuntimeValue(obj)}`,
        node,
      );
    }
    const container = this.writableContainer(obj, key, node);
    return Object.hasOwn(container, key)
      ? this.readObjectEdge(container, key, container[key])
      : undefined;
  }

  /** Store into a property write target, after its value was evaluated (native PutValue order). */
  private storeWriteTarget(reference: TargetWriteReference, stored: unknown, node: NormNode): void {
    if (reference.kind === "private") {
      this.writePrivate(reference.object, reference.name, stored, node);
      return;
    }
    const { object: obj, key } = reference;
    this.guardWrite(obj, key, stored);
    if (this.isLive(obj)) {
      const live = obj as Record<PropertyKey, unknown>;
      if (this.isClassHolder(live)) {
        this.setMember(live, key, stored, node);
        return;
      }
      // Relaxed live reference: ordinary strict-mode [[Set]] with the live
      // receiver; a failed set is the host TypeError, catchable by identity.
      const outbound = this.relaxedOutbound(stored, node);
      try {
        live[key] = outbound;
      } catch (e) {
        this.hostThrow(e, node);
      }
      return;
    }
    if (obj === null || obj === undefined) {
      this.raise(
        "TypeError",
        `Cannot set properties of ${nativeMessageValue(obj)} (setting '${keyText(key)}')`,
        `cannot write property ${keyText(key)} of ${describeRuntimeValue(obj)}`,
        node,
      );
    }
    const container = this.writableContainer(obj, key, node);
    const edge = this.edgeValue(stored);
    if (key === "length" && Array.isArray(container)) {
      // Only an array's length can throw here: natively, `a.length = -1` is a catchable RangeError.
      this.nativeBuiltin(node, () => {
        (container as Record<string, unknown>).length = edge;
      });
    } else {
      container[key] = edge;
    }
    this.retainObjectEdge(container, key, stored);
  }

  /**
   * An interpreter-owned object a write target may read and store. A primitive base throws the
   * strict-mode TypeError natively, after the value; the Karst refusals are rechecked here because
   * the object can be frozen while the value is evaluated.
   */
  private writableContainer(
    obj: unknown,
    key: PropertyKey,
    node: NormNode,
  ): Record<PropertyKey, unknown> {
    this.refuseInterpreterWrite(obj, key, node);
    if (obj === null || obj === undefined || typeof obj !== "object") {
      const detail = `cannot write property ${keyText(key)} of ${describeRuntimeValue(obj)}`;
      // Modules are strict-mode code: a string's own index or `length` is read-only, any other key is not created.
      const readOnly =
        typeof obj === "string" &&
        typeof key === "string" &&
        (key === "length" || (/^\d+$/.test(key) && Number(key) < obj.length));
      this.raise(
        "TypeError",
        readOnly
          ? `Cannot assign to read only property '${keyText(key)}' of string '${nativeMessageValue(obj)}'`
          : `Cannot create property '${keyText(key)}' on ${typeof obj} '${nativeMessageValue(obj)}'`,
        detail,
        node,
      );
    }
    return obj as Record<PropertyKey, unknown>;
  }

  /**
   * The Karst refusals of a write to an interpreter-owned value. `writeReference` runs them before
   * the value is evaluated, so a refused write runs none of its value's effects.
   */
  private refuseInterpreterWrite(obj: unknown, key: PropertyKey, node: NormNode): void {
    // A `typeof "function"` value stays the refusal, though native sets the property. An
    // interpreted function is not one: it reaches the read-only refusal below (KST_FROZEN_VALUE_MUTATED).
    if (typeof obj === "function") {
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `cannot write property ${keyText(key)} of ${describeRuntimeValue(obj)}`,
        node,
      );
    }
    if (obj === null || typeof obj !== "object") return;
    if (this.isReadonlyValue(obj))
      err(
        "KST_FROZEN_VALUE_MUTATED",
        `mutation of read-only value (property ${keyText(key)})`,
        node,
      );
    if (isAuthoredDateInstance(obj)) {
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `cannot write property ${keyText(key)} of Date`,
        node,
      );
    }
    if (isAuthoredSetInstance(obj) || isAuthoredMapInstance(obj)) {
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `cannot write property ${keyText(key)} of ${isAuthoredSetInstance(obj) ? "Set" : "Map"}`,
        node,
      );
    }
  }

  private evalCall(node: NormNodeOf<"Call">, scope: Scope): unknown {
    if (Call.callee(node).kind === "Super") return this.superCall(node, scope);
    const target = this.evalReference(Call.callee(node), scope);
    const args: unknown[] = [];
    const argCount = Call.argCount(node);
    for (let i = 0; i < argCount; i++) this.spliceInto(args, Call.arg(node, i), scope, false);
    return this.invokeValue(
      target.value,
      args,
      node,
      this.runState,
      target.hasReceiver ? target.receiver : undefined,
    );
  }

  /** One continuous optional chain. A short circuit suppresses every later segment. */
  private evalOptionalChain(node: NormNodeOf<"OptionalChain">, scope: Scope): unknown {
    return this.evalOptionalChainReference(node, scope).value;
  }

  /**
   * Evaluate a callee while retaining its ECMAScript reference receiver.
   * Parentheses normalize out, so an OptionalChain ending in a property must
   * carry this reference internally until an enclosing Call consumes it.
   */
  private evalReference(node: NormNode, scope: Scope): EvaluatedReference {
    if (
      node.kind === "PropRead" &&
      this.relaxed !== undefined &&
      this.propReadIsMember(node, scope)
    ) {
      // PropRead folds a component/row property path into one node. In callee
      // position its last property still has a receiver, just like Member.
      this.meter.charge("PropRead", node);
      const count = PropRead.pathSegmentCount(node);
      let receiver =
        count === 0
          ? this.relaxedProps(scope, node).props
          : this.propReadRoot(PropRead.root(node), scope, node);
      for (let i = 0; i < count - 1; i++)
        receiver = this.readProperty(receiver, PropRead.pathSegment(node, i), node);
      receiver = this.relaxedResolve(receiver, node);
      const key = count === 0 ? PropRead.root(node) : PropRead.pathSegment(node, count - 1);
      return { value: this.readProperty(receiver, key, node), receiver, hasReceiver: true };
    }
    if (node.kind === "Member") {
      this.meter.charge("Member", node);
      if (Member.object(node).kind === "Super") return this.superReference(node, scope);
      const candidate = this.evalExpr(Member.object(node), scope);
      const resolution = isInvocationBinding(candidate)
        ? this.resolveInvocationBindingForUse(candidate, node, this.runState)
        : undefined;
      const receiver = resolution === undefined ? candidate : resolution.value;
      return {
        value: this.readProperty(receiver, Member.name(node), node),
        receiver,
        hasReceiver: true,
      };
    }
    if (node.kind === "PrivateMember") {
      this.meter.charge("PrivateMember", node);
      const receiver = this.relaxedResolve(this.evalExpr(PrivateMember.object(node), scope), node);
      return {
        value: this.readPrivate(receiver, this.privateNameOf(node, scope), node),
        receiver,
        hasReceiver: true,
      };
    }
    if (node.kind === "Index") {
      this.meter.charge("Index", node);
      if (Index.object(node).kind === "Super") return this.superReference(node, scope);
      const candidate = this.evalExpr(Index.object(node), scope);
      const resolution = isInvocationBinding(candidate)
        ? this.resolveInvocationBindingForUse(candidate, node, this.runState)
        : undefined;
      const receiver = resolution === undefined ? candidate : resolution.value;
      const key = this.evalExpr(Index.index(node), scope);
      return {
        value: this.readIndexed(receiver, key, node),
        receiver,
        hasReceiver: true,
      };
    }
    if (node.kind === "OptionalChain") return this.evalOptionalChainReference(node, scope);
    // `(o.m as T)()` and `o.m!()` keep `o` as the receiver: TypeScript emits `o.m()`.
    if (this.relaxed !== undefined) {
      const operand = assertionOperand(node);
      if (operand !== undefined) return this.evalReference(operand, scope);
    }
    if (node.kind === "Ident" && this.relaxed !== undefined) {
      // Callee position: keep the symbolic cell so the call carries its seed.
      this.checkCancelled(node);
      return { value: this.evalIdentCell(node, scope), receiver: undefined, hasReceiver: false };
    }
    return { value: this.evalExpr(node, scope), receiver: undefined, hasReceiver: false };
  }

  private evalOptionalChainReference(
    node: NormNodeOf<"OptionalChain">,
    scope: Scope,
  ): EvaluatedReference {
    const segmentCount = OptionalChain.segmentCount(node);
    // Type assertions belong to compiled source or the relaxed profile.
    // Scan before the base: neither effects nor an early nullish short circuit
    // may hide a retained assertion on a later segment.
    if (this.relaxed === undefined) {
      for (let i = 0; i < segmentCount; i++) {
        const segment = OptionalChain.segment(node, i);
        if ((chainNonNullAssertionCount(segment) ?? 0) > 0) {
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "non-null assertions require compiled source or the relaxed profile",
            segment,
          );
        }
      }
    }
    this.meter.charge("OptionalChain", node);
    const base = this.evalReference(OptionalChain.base(node), scope);
    let value = base.value;
    let receiver = base.receiver;
    let hasReceiver = base.hasReceiver;

    for (let i = 0; i < segmentCount; i++) {
      const segment = OptionalChain.segment(node, i);
      const optional = ChainSegment.mode(segment) === OPTIONAL_CHAIN_ATOM;
      if (segment.kind === "ChainMember" || segment.kind === "ChainIndex") {
        this.meter.charge(segment.kind, segment);
        const object = this.chainObject(value, segment);
        if (optional && isNullish(object)) return SHORT_CIRCUIT;
        receiver = object;
        hasReceiver = true;
        value =
          segment.kind === "ChainMember"
            ? this.readProperty(object, ChainMember.name(segment), segment)
            : this.readIndexed(object, this.evalExpr(ChainIndex.index(segment), scope), segment);
        continue;
      }
      if (segment.kind === "ChainCall") {
        const callee = this.chainCallee(value, segment);
        if (optional && isNullish(callee.value)) {
          this.meter.charge("ChainCall", segment);
          return SHORT_CIRCUIT;
        }
        const args: unknown[] = [];
        const argCount = ChainCall.argCount(segment);
        for (let index = 0; index < argCount; index++)
          this.spliceInto(args, ChainCall.arg(segment, index), scope, false);
        value = this.invokeChainCall(callee, args, segment, hasReceiver ? receiver : undefined);
        hasReceiver = false;
        receiver = undefined;
        continue;
      }
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `unexpected optional-chain segment ${(segment as NormNode).kind}`,
        segment,
      );
    }
    return { value, receiver, hasReceiver };
  }

  /** An optional-chain segment's object: an import cell stands for the value it resolves to. */
  private chainObject(value: unknown, segment: NormNode): unknown {
    return isInvocationBinding(value)
      ? this.resolveInvocationBindingForUse(value, segment, this.runState).value
      : value;
  }

  /** An optional call's callee, resolved once before its arguments are evaluated. */
  private chainCallee(value: unknown, segment: NormNode): ChainCallee {
    if (!isInvocationBinding(value)) return { value, kind: undefined, binding: undefined };
    const resolved = this.resolveInvocationBindingForUse(value, segment, this.runState);
    return { value: resolved.value, kind: resolved.kind, binding: value };
  }

  private invokeChainCall(
    callee: ChainCallee,
    args: readonly unknown[],
    segment: NormNode,
    thisArg: unknown,
  ): unknown {
    return callee.binding === undefined
      ? this.invokeValue(callee.value, args, segment, this.runState, thisArg)
      : this.invokeResolvedInvocationBinding(
          callee.kind!,
          callee.value,
          args,
          segment,
          this.runState,
          thisArg,
          { binding: callee.binding, value: callee.value },
        );
  }

  /**
   * Materialize an owned iterable for ForOf / spread / destructure / New.
   * String and Array keep their existing snapshots; authored Set yields
   * elements; authored Map yields fresh `[k, v]` pairs (charged at length 2).
   * An import cell iterates as the value it resolves to, in both modes.
   */
  private materializeIterable(
    value: unknown,
    node: NormNode,
    chargeMapPairs = true,
  ): ArrayLike<unknown> {
    if (isInvocationBinding(value))
      value = this.resolveInvocationBinding(value, node, this.runState);
    this.guardReadWhole(value);
    // A live value iterates through `liveIterator`, which the update guard checks.
    if (this.isLive(value)) return this.drainLive(value as object, node);
    // oxlint-disable-next-line typescript/no-misused-spread -- string iteration yields code points, as JS iteration of a string does
    if (typeof value === "string") return [...value];
    if (
      this.relaxed !== undefined &&
      typeof value === "object" &&
      value !== null &&
      Object.hasOwn(value, Symbol.iterator)
    ) {
      // An array, Set or Map iterates by its own representation below, which would ignore it.
      if (Array.isArray(value) || isAuthoredSetInstance(value) || isAuthoredMapInstance(value))
        err(
          "KST_INTERPRETED_FORM_UNSUPPORTED",
          "an own [Symbol.iterator] on an interpreter-owned array, Set or Map is not iterated on the interpreted tier",
          node,
        );
      return this.drainLive(value, node);
    }
    if (Array.isArray(value)) return value;
    const setEls: unknown[] = [];
    if (
      forEachAuthoredSetElement(value, (el) =>
        this.pushRetained(setEls, this.readSetEdge(value as object, el)),
      )
    ) {
      return setEls;
    }
    const pairs: unknown[][] = [];
    if (
      forEachAuthoredMapEntry(value, (k, v) => {
        const pair: unknown[] = [];
        this.pushRetained(pair, this.readMapKey(value as object, k));
        this.pushRetained(pair, this.readMapValue(value as object, k, v));
        if (chargeMapPairs) this.alloc?.("array", pair.length, node);
        pairs.push(pair);
      })
    ) {
      return pairs;
    }
    // An authored iterable whose `[Symbol.iterator]` is inherited (a class instance's).
    if (this.authoredIterable(value)) return this.drainLive(value, node);
    // A copied host object dropped its prototype, which may hold `[Symbol.iterator]`.
    if (typeof value === "object" && value !== null && rebuiltCopyPrototypeMembers(value))
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        "a host object copied into strict code is not iterable; strict crossings copy own data only",
        node,
      );
    return this.raise(
      "TypeError",
      `${nativeMessageValue(value)} is not iterable`,
      `${describeRuntimeValue(value)} is not iterable`,
      node,
    );
  }

  /** Splice `Spread` children the way ForOf admits iterables. */
  private requireIterable(value: unknown, node: NormNode): ArrayLike<unknown> {
    return this.materializeIterable(value, node);
  }

  /** Append one list member to `out`, splicing a `Spread` the way ForOf admits iterables. */
  private spliceInto(out: unknown[], n: NormNode, scope: Scope, container: boolean): void {
    if (n.kind === "Spread") {
      this.meter.charge("Spread", n);
      const source = this.evalExpr(Spread.value(n), scope);
      const items = this.requireIterable(source, n);
      for (let i = 0; i < items.length; i++) {
        this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, n);
        const item = this.readObjectEdge(items, String(i), items[i]);
        if (container) this.pushEdge(out, item);
        else this.pushRetained(out, item);
      }
    } else {
      const value = this.evalExpr(n, scope);
      if (container) this.pushEdge(out, value);
      else this.pushRetained(out, value);
    }
  }

  /**
   * Object-spread copies own enumerable keys, Symbols after strings; null/undefined/primitives
   * are no-ops (JS). Closures, MethodRefs, and host functions contribute
   * nothing — `readProperty` already exposes no function own-keys, and
   * walking them would leak the NF body / env / a live receiver handle.
   */
  private copyOwnEnumerable(
    out: Record<PropertyKey, unknown>,
    source: unknown,
    site: NormNode,
  ): void {
    source = this.relaxedResolve(source, site);
    this.assertReadableValue(source, site);
    if (source === null || source === undefined) return;
    this.guardReadWhole(source);
    if (this.isLive(source)) {
      // Relaxed live source: `{...x}` reads own enumerable keys through [[Get]], Symbols last.
      for (const key of this.liveOwnKeys(source as object, site)) {
        this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, site);
        if (BLOCKED_KEYS.has(key))
          err("KST_PROTOTYPE_MEMBER_AT_RUNTIME", `forbidden object-literal key ${key}`, site);
        out[key] = this.edgeValue(this.readLive(source as object, key, site));
      }
      for (const key of this.ownEnumerableSymbols(source as object, site)) {
        this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, site);
        refuseWellKnownKey(key, site);
        out[key] = this.edgeValue(this.readLive(source as object, key, site));
      }
      return;
    }
    if (source instanceof Closure || source instanceof MethodRef || typeof source === "function") {
      return;
    }
    if (typeof source === "string") {
      // fall through — `{..."ab"}` copies index keys, matching JS
    } else if (typeof source !== "object" || !isOwnEnumerableRecord(source)) {
      return;
    }
    // Same as ForOf / ownEnumerableRest / ArrayPattern rest: a tainted
    // source taints the copy and each own value. Object-spread was
    // the last consumer that dropped it (`{...pair}[1]()` priced 5).
    if (this.isTainted(source)) this.taint(out);
    const keys: readonly PropertyKey[] =
      typeof source === "string"
        ? Object.keys(source)
        : [...Object.keys(source as object), ...this.ownEnumerableSymbols(source as object, site)];
    for (const key of keys) {
      this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, site);
      if (typeof key === "string" && BLOCKED_KEYS.has(key))
        err("KST_PROTOTYPE_MEMBER_AT_RUNTIME", `forbidden object-literal key ${key}`, site);
      refuseWellKnownKey(key, site);
      // A host-defined getter on an authored record runs here; its throw is catchable.
      const copied = this.readObjectEdge(
        source,
        key,
        this.recodeHostTrap(site, () => (source as Record<PropertyKey, unknown>)[key]),
      );
      out[key] = this.edgeValue(copied);
      this.retainObjectEdge(out, key, copied);
    }
  }

  /**
   * Charges the invocation and dispatches — shared by Call and HO callbacks.
   * A callee that carries authority (a tainted host function, or a MethodRef
   * on a tainted receiver) is priced at the capability rate (25) through
   * WHICHEVER branch it takes, its outbound args cross out frozen, and its
   * result crosses in frozen + tainted. Authority cannot be laundered into a
   * cheaper or freezing-free call by routing it through a closure, a
   * container, or a stdlib return. `precharged`: the call's `Call` charge was
   * already taken (`f.call(r)` runs `f` as the one call `call` charged).
   */
  private invokeValue(
    callee: unknown,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState = this.runState,
    thisArg?: unknown,
    resolvedBinding?: ResolvedBindingSeed,
    precharged = false,
  ): unknown {
    if (isInvocationBinding(callee)) {
      const binding = callee;
      const resolution = this.resolveInvocationBindingForUse(binding, node, state);
      return this.invokeResolvedInvocationBinding(
        resolution.kind,
        resolution.value,
        args,
        node,
        state,
        thisArg,
        { binding, value: resolution.value },
      );
    }
    const authority = this.isTainted(callee);

    if (isClosure(callee)) {
      if (!precharged) this.meter.charge(callFuelKind(node), node);
      return this.invoke(callee, args, node, EMPTY_BINDINGS, state, thisArg);
    }
    if (isMethodRef(callee)) {
      if (!precharged) this.chargeCall(node, authority);
      const result = this.dispatchMethod(callee, args, node, state);
      return authority ? this.recodeHostTrap(node, () => this.crossInResult(result)) : result;
    }
    if (typeof callee === "function") {
      const rostered = CONSTRUCTOR_ROSTER.get(callee);
      if (rostered !== undefined) {
        const detail = `${rostered} is a constructor and is not callable without new`;
        // Native `Set()` and `Map()` throw; `Error()` and `Date()` return a value, which Karst refuses.
        if (rostered === "Set" || rostered === "Map") {
          this.raise("TypeError", `Constructor ${rostered} requires 'new'`, detail, node);
        }
        return err("KST_INTERPRETED_FORM_UNSUPPORTED", detail, node);
      }
      // Relaxed mode: every non-stdlib host function is a live host call. A
      // registered stdlib function keeps the stdlib path and price.
      if (this.relaxed !== undefined && !STDLIB_ARG_SPEC.has(callee)) {
        if (this.mintedClasses.has(callee)) this.refuseClassCall(callee, node);
        return this.relaxedHostCall(callee, thisArg, args, node, state, resolvedBinding);
      }
      if (authority) {
        this.meter.chargeLabel("cap-call", FUEL_SURCHARGE.capabilityCall, node);
        const revokeCallbacks: Array<() => void> = [];
        const [frozenThisArg, frozenArgs] = this.convertOutboundCall(
          thisArg,
          args,
          node,
          state,
          (closure) =>
            state.exposeClosure === undefined
              ? this.temporaryCallbackFor(closure, node, state, revokeCallbacks)
              : this.exposeClosureHandle(closure, node, state),
          resolvedBinding,
        );
        let result: unknown;
        try {
          result = this.native(node, () => Reflect.apply(callee, frozenThisArg, frozenArgs));
        } finally {
          for (const revoke of revokeCallbacks) revoke();
        }
        // A strict data grant's eventual result (`callStrictDataGrant`) settles to copied/frozen data.
        // Like an external-ESM Promise it is pass-through only: strict code cannot await it.
        if (isStrictGrantPromise(result)) {
          this.linkedExternalPromises.add(result);
          return result;
        }
        return this.recodeHostTrap(node, () => this.crossInResult(result)); // result crosses IN rebuilt + tainted
      }
      // Deterministic stdlib/native call. Not authority, so Call-priced — but a
      // tainted ARGUMENT still taints the result (Object.values(cap)[0]… is a
      // laundering path): the derived value keeps the container's authority.
      if (!precharged) this.meter.charge(callFuelKind(node), node);
      // A stdlib or host function observes its arguments: an import cell
      // passes as its value (#1010), keeping its taint.
      // `Object.is` compares imports as `===` does, uncopied (#1012).
      if (this.relaxed === undefined && callee === OBJECT_IS) {
        if (isInvocationBinding(args[0]) && args[0] === args[1]) return true;
        return Object.is(this.comparedValue(args[0], node), this.comparedValue(args[1], node));
      }
      const observed =
        this.relaxed === undefined ? args.map((arg) => this.observedValue(arg, node)) : args;
      if (this.relaxed === undefined) {
        // `JSON.stringify` walks the whole value, so nested import cells resolve first (#1012).
        if (callee === JSON_STRINGIFY && observed.length > 0) {
          (observed as unknown[])[0] = this.deepObserved(observed[0], node, new Map(), 0);
        }
      }
      // A registered stdlib function on primitive arguments is a built-in: its realm error is
      // catchable. An object argument may be a capability whose traps run host code, and an
      // injected host function is host code: both keep the uncatchable fallback.
      const guard = GUARD.active;
      if (guard !== undefined) {
        if (
          stdlibNativeReference(callee) === Object.assign &&
          typeof observed[0] === "object" &&
          observed[0] !== null
        )
          guard.object(observed[0], undefined);
        for (const arg of observed) this.guardReadWhole(arg);
      }
      const result = this.native(
        node,
        () => this.stdlibCall(callee as (...args: never[]) => unknown, observed, node, thisArg),
        STDLIB_ARG_SPEC.has(callee) && observed.every(isNonObject) ? "builtin" : "host",
      );
      const shape = guard === undefined ? undefined : STDLIB_ALLOC_SHAPE.get(callee);
      if (
        guard !== undefined &&
        stdlibNativeReference(callee) !== Object.assign &&
        !observed.includes(result) &&
        // A reviver can return kept objects into a parse's result.
        !(shape === "graph" && observed[1] !== undefined && observed[1] !== null)
      ) {
        this.guardBornResult(
          guard,
          result,
          shape === "graph" ? "deep" : shape === "entries" ? "pairs" : "shallow",
        );
      }
      // A free-function materializer charges the alloc axis by
      // its registered result shape — outside native(), so a budget-enforcing
      // hook's throw propagates raw. Loops/HO callbacks route through here
      // too, so amplification cannot bypass the bound (the review's vector).
      this.chargeFreeFnAlloc(callee, result, node);
      // A host function on the data path is a factory. Rebuild
      // every non-stdlib result so `inputs: { give: () => proxy }` cannot
      // hand authored code a live Proxy that never existed at the crossing.
      const crossed =
        STDLIB_ARG_SPEC.get(callee) === undefined
          ? this.recodeHostTrap(node, () => rebuildIn(result))
          : result;
      return observed.some((a) => this.isTainted(a)) ? this.taint(crossed) : crossed;
    }
    const namespace = callableNamespaceRecord(callee);
    if (namespace !== undefined)
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `${namespace}(…) is not available on the interpreted tier`,
        node,
      );
    return this.raise(
      "TypeError",
      `${calleeText(node)} is not a function`,
      `${typeOf(callee)} is not callable`,
      node,
    );
  }

  private invokeExternal(
    callee: unknown,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
    thisArg?: unknown,
    resolvedBinding?: ResolvedBindingSeed,
  ): unknown {
    if (typeof callee !== "function") {
      return this.raise(
        "TypeError",
        `${calleeText(node)} is not a function`,
        `${describeRuntimeValue(callee)} is not callable`,
        node,
      );
    }
    if (this.relaxed !== undefined) {
      // A returned native Promise is an ordinary live value here: it passes
      // back out by identity, so no Node-only brand check is needed.
      return this.relaxedHostCall(callee, thisArg, args, node, state, resolvedBinding);
    }
    this.meter.chargeLabel("cap-call", FUEL_SURCHARGE.capabilityCall, node);
    const [frozenThisArg, frozenArgs] = this.convertOutboundCall(
      thisArg,
      args,
      node,
      state,
      (closure) => this.exposeClosureHandle(closure, node, state),
      resolvedBinding,
    );
    let result: unknown;
    try {
      result = Reflect.apply(callee, frozenThisArg, frozenArgs);
    } catch (error) {
      if (
        isInterpretedException(error) ||
        isInterpError(error) ||
        isCallableHandleDiagnostic(error) ||
        isHostDiagnostic(error) ||
        isInterpreterHostAbort(error) ||
        isUncaughtThrow(error)
      ) {
        throw error;
      }
      this.refuseHostStackOverflow(error, node);
      throw this.externalInterpretedException(error, node);
    }
    if (isNativePromise(result)) {
      // The initial linked-async profile is pass-through only: this exact ESM
      // Promise is the RunResult value. Do not await, rebuild, translate, or
      // attach a settlement finalizer here; the callable-handle frame carrier owns the
      // active-authority lifetime around settlement.
      this.linkedExternalPromises.add(result);
      return result;
    }
    return this.recodeHostTrap(node, () => this.crossInResult(result));
  }

  /**
   * Relaxed host call: a live receiver and live arguments pass by
   * identity, interpreted closures cross through `exposeClosure`, interpreted
   * containers cross as unfrozen copies, and the result crosses in live. The
   * call keeps the capability price.
   */
  private relaxedHostCall(
    callee: Function,
    thisArg: unknown,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
    resolvedBinding?: ResolvedBindingSeed,
  ): unknown {
    this.meter.chargeLabel("cap-call", FUEL_SURCHARGE.capabilityCall, node);
    this.refuseInterpretedConstructorReceiver(callee, thisArg, args, node);
    if (JOINING.size > 0) this.refuseHostJoining([thisArg, ...args], node);
    const [outThis, outArgs] = this.convertOutboundCall(
      thisArg,
      args,
      node,
      state,
      (closure) => this.exposeClosureHandle(closure, node, state),
      resolvedBinding,
    );
    const guard = GUARD.active;
    let realm: RealmEffect | undefined;
    let factory = false;
    let registering: RegisteringRow | undefined;
    let builder = false;
    let hostRunning = false;
    if (guard !== undefined) {
      realm =
        REALM_METHODS.get(callee) ??
        this.intlBoundMethod(callee, outThis) ??
        consoleMethodNow(callee);
      factory = realm === undefined && isReactiveFactory(callee);
      registering = realm === undefined && !factory ? registeringRow(callee) : undefined;
      hostRunning = this.guardHostCall(
        guard,
        callee,
        realm,
        factory,
        registering,
        outThis,
        outArgs,
        node,
      );
      // A Router builder or registering row reads its arguments, not its receiver.
      builder =
        (factory || registering !== undefined) &&
        guard.builderCall(callee, outArgs, this.guardBuilderWalk);
    }
    let result: unknown;
    const previousBinding = this.hostCallBinding;
    const previousNode = this.hostCallNode;
    const previousScope = this.hostCallScope;
    const initializer = this.declarationInitializer;
    this.hostCallBinding =
      initializer !== undefined && initializer.node === node ? initializer.binding : null;
    this.hostCallNode = node;
    this.hostCallScope = this.evaluatingScope ?? null;
    try {
      const invoke = () => Reflect.apply(callee, outThis, outArgs);
      result =
        this.relaxed!.invokeHost === undefined
          ? invoke()
          : this.relaxed!.invokeHost(callee, outArgs, invoke, this.hostCallSite());
    } catch (e) {
      this.refuseFunctionClone(e, [outThis, ...outArgs], node);
      if (this.isBuiltinCall(callee, outThis, outArgs)) markBuiltinThrow(e, node);
      this.hostThrow(e, node);
    } finally {
      if (builder) guard!.builderReturned(result);
      if (hostRunning) guard!.hostReturned();
      this.hostCallBinding = previousBinding;
      this.hostCallNode = previousNode;
      this.hostCallScope = previousScope;
    }
    if (PROMISE_SUBSCRIPTIONS.has(callee) && args.some(isClosure)) this.holdReactions(outThis);
    // A reviver can return kept objects into a parse's result.
    if (realm !== undefined && FRESH_REALM_RESULTS.has(callee)) {
      const parsed = REVIVED.get(outArgs);
      if (parsed !== undefined) for (const value of parsed) guard!.born(value);
      else if (!(callee === JSON.parse && outArgs[1] !== undefined && outArgs[1] !== null))
        this.guardBornResult(
          guard!,
          result,
          callee === JSON.parse ? "deep" : PAIRS_REALM_RESULTS.has(callee) ? "pairs" : "shallow",
        );
    }
    if (factory) reactiveResult(callee, result);
    if (registering === "action") guard!.registered(result);
    return this.liveIn(this.ownHostPromise(result, node));
  }

  /**
   * Relaxed mode: a host call that runs only a realm built-in (`REALM_METHODS`, an ambient row's
   * value) on primitives, with a primitive or realm receiver: no authored or host code runs inside
   * it, so its throw is the built-in's own (`markBuiltinThrow`). Read only on the throw.
   */
  private isBuiltinCall(callee: Function, receiver: unknown, args: readonly unknown[]): boolean {
    return (
      (REALM_METHODS.has(callee) || this.realmValues.has(callee)) &&
      (isNonObject(receiver) || this.realmValues.has(receiver as object)) &&
      args.every(isNonObject)
    );
  }

  /**
   * Relaxed mode: a host clone (`structuredClone`, `postMessage`) names a function it cannot clone
   * by its source text in the `DataCloneError` message. An interpreted function's would be its
   * exposed function's, the interpreter's own source, so when the call's receiver or arguments
   * reach one, through own data properties and `Map` and `Set` entries, the throw refuses KST_INTERPRETED_FORM_UNSUPPORTED
   * instead. Runs only on the throw.
   */
  private refuseFunctionClone(e: unknown, values: readonly unknown[], node: NormNode): void {
    try {
      if (
        e === null ||
        typeof e !== "object" ||
        (e as { name?: unknown }).name !== "DataCloneError"
      )
        return;
      const seen = new Set<object>();
      const pending: unknown[] = [...values];
      let found = false;
      while (!found && pending.length > 0) {
        const value = pending.pop();
        if (value === null || (typeof value !== "object" && typeof value !== "function")) continue;
        if (seen.has(value)) continue;
        seen.add(value);
        if (typeof value === "function") {
          found = isRelaxedMinted(value);
          continue;
        }
        if (value instanceof Map)
          Map.prototype.forEach.call(value, (item: unknown, key: unknown) =>
            pending.push(key, item),
          );
        else if (value instanceof Set)
          Set.prototype.forEach.call(value, (item: unknown) => pending.push(item));
        for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value)))
          if ("value" in descriptor) pending.push(descriptor.value);
      }
      if (!found) return;
    } catch {
      // A value the walk cannot read (a revoked Proxy) leaves the host's throw as it is.
      return;
    }
    err(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      "an interpreted function cannot be cloned; the clone error would name it by source text the interpreted tier does not have",
      node,
    );
  }

  /**
   * Relaxed mode: a static that constructs its receiver when it is a constructor (`Array.of`,
   * `Array.from`, the `Promise` statics) refuses an interpreted function as that receiver. Natively
   * a plain function is a constructor and is constructed; its exposed function is not one, so the
   * static would silently build an array or throw instead. `Function.prototype.toString` refuses an
   * interpreted function or class as its receiver: natively it answers the source text, which the
   * interpreted tier does not have, and the exposed function's own text is the interpreter's.
   * `call`, `apply`, `bind` and `Reflect.apply` route the receiver to the static, so the check
   * follows them. `Reflect.construct` refuses an interpreted function that is not a class as its
   * target or `newTarget`: natively it is a constructor; its exposed function is not one, and the
   * realm's `TypeError` would name it by the interpreter's own source.
   */
  private refuseInterpretedConstructorReceiver(
    callee: Function,
    thisArg: unknown,
    args: readonly unknown[],
    node: NormNode,
  ): void {
    let fn: unknown = callee;
    let receiver = thisArg;
    let rest = args;
    for (;;) {
      if (fn === FUNCTION_CALL || fn === FUNCTION_APPLY || fn === FUNCTION_BIND) {
        const forwarded = fn === FUNCTION_APPLY ? [] : rest.slice(1);
        fn = this.relaxedResolve(receiver, node);
        receiver = rest[0];
        rest = forwarded;
      } else if (fn === REFLECT_APPLY) {
        const list = this.relaxedResolve(rest[2], node);
        fn = this.relaxedResolve(rest[0], node);
        receiver = rest[1];
        rest = this.recodeHostTrap(node, (): readonly unknown[] =>
          Array.isArray(list) ? Array.prototype.slice.call(list) : [],
        );
      } else break;
    }
    if (fn === REFLECT_CONSTRUCT) {
      for (const candidate of rest.length > 2 ? [rest[0], rest[2]] : [rest[0]]) {
        const target = this.relaxedResolve(candidate, node);
        if (
          isClosure(target) ||
          (typeof target === "function" &&
            this.exposedClosures.has(target) &&
            !this.mintedClasses.has(target))
        )
          err(
            "KST_INTERPRETED_FORM_UNSUPPORTED",
            "Reflect.construct of an interpreted function that is not a class is not available on the interpreted tier",
            node,
          );
      }
      return;
    }
    if (
      SYMBOL_KEY_LISTINGS.has(fn) ||
      (fn === Object.getOwnPropertyDescriptor && rest[1] === Symbol.toPrimitive)
    ) {
      const target = this.relaxedResolve(rest[0], node);
      if (isClosure(target) || isShapedHandle(target)) this.refuseHandleToPrimitive(node);
      return;
    }
    if (fn === FUNCTION_TO_STRING) {
      const target = this.relaxedResolve(receiver, node);
      if (isClosure(target) || (typeof target === "function" && isRelaxedMinted(target)))
        err(
          "KST_INTERPRETED_FORM_UNSUPPORTED",
          "an interpreted function's source text is not available on the interpreted tier",
          node,
        );
      return;
    }
    if (!CONSTRUCTOR_SENSITIVE_STATICS.has(fn as Function)) return;
    const target = this.relaxedResolve(receiver, node);
    if (
      isClosure(target) ||
      isMethodRef(target) ||
      (target !== null && typeof target === "object" && this.exposedClosures.has(target)) ||
      (typeof target === "function" && this.exposedClosures.has(target))
    ) {
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `${(fn as Function).name} with an interpreted function as its receiver is not available on the interpreted tier`,
        node,
      );
    }
  }

  /**
   * A host Promise's `then`, `catch` or `finally` just subscribed an interpreted callback to
   * `receiver`: hold the frame until the receiver's reactions ran. This reaction is subscribed
   * after the callback's, so it runs after it; a receiver that is no native Promise holds nothing.
   */
  private holdReactions(receiver: unknown): void {
    const frame = this.runState.frame;
    const hold = this.relaxed!.profile.holdFrame;
    if (frame === undefined || hold === undefined) return;
    const release = hold(frame);
    try {
      void PROMISE_THEN.call(receiver, release, release);
    } catch {
      release();
    }
  }

  /**
   * Relaxed mode: the binding site of the host call in progress
   * ({@link RelaxedHostCallSite}). A host function the call reaches reads it
   * synchronously, before it calls anything else.
   */
  hostCallSite(): RelaxedHostCallSite {
    if (this.relaxed === undefined)
      return err("KST_INTERPRETER_EVALUATION_INVALID", "host call sites are a relaxed input");
    return {
      binding: this.hostCallBinding,
      moduleStatement: this.moduleStatement ?? null,
      nativeDeclaration: this.nativeDeclaration ?? null,
      callNode: this.hostCallNode,
      callScope: this.hostCallScope,
    };
  }

  /**
   * Relaxed mode, program in-place update: every later
   * invocation of `from` runs `to` instead, so a host-held or aliased
   * declaration closure runs the current revision's body. `to` undefined
   * removes the redirect. Redirects chain across successive updates; one that
   * would close a cycle refuses, so resolving a chain always ends.
   */
  /** The closure an invocation of `closure` runs: the end of its redirect chain. */
  currentClosure(closure: Closure): Closure {
    const redirects = this.closureRedirects;
    if (redirects === undefined) return closure;
    // Acyclic: `redirectClosure` refuses a redirect that would close a cycle.
    for (let next = redirects.get(closure); next !== undefined; next = redirects.get(closure))
      closure = next;
    return closure;
  }

  redirectClosure(from: Closure, to: Closure | undefined): void {
    if (this.relaxed === undefined)
      return err("KST_INTERPRETER_EVALUATION_INVALID", "closure redirects are a relaxed input");
    if (to === undefined) {
      this.closureRedirects?.delete(from);
      return;
    }
    const redirects = (this.closureRedirects ??= new WeakMap());
    for (let next: Closure | undefined = to; next !== undefined; next = redirects.get(next)) {
      if (next === from)
        return err("KST_INTERPRETER_EVALUATION_INVALID", "a closure redirect would form a cycle");
    }
    redirects.set(from, to);
  }

  /**
   * Relaxed `new` on a live host constructor: native [[Construct]] with the
   * arguments crossed like a host call's, the capability price, and the
   * instance crossing in live. A value that is not a constructor throws the
   * realm's `TypeError`, catchable by identity as native code would see it.
   */
  private relaxedHostConstruct(
    callee: Function,
    args: readonly unknown[],
    node: NormNode,
  ): unknown {
    // A minted class constructs in the interpreter, never through host `[[Construct]]`.
    const minted = this.mintedClasses.get(callee);
    if (minted !== undefined) return this.construct(minted, args, callee, node);
    const state = this.runState;
    this.meter.chargeLabel("cap-call", FUEL_SURCHARGE.capabilityCall, node);
    if (JOINING.size > 0) this.refuseHostJoining(args, node);
    const [, outArgs] = this.convertOutboundCall(undefined, args, node, state, (closure) =>
      this.exposeClosureHandle(closure, node, state),
    );
    const guard = GUARD.active;
    const guarded =
      guard === undefined ? undefined : this.guardHostConstruct(guard, callee, outArgs);
    let instance: unknown;
    try {
      instance = Reflect.construct(callee, outArgs);
    } catch (e) {
      this.refuseFunctionClone(e, outArgs, node);
      if (this.isBuiltinCall(callee, undefined, outArgs)) markBuiltinThrow(e, node);
      this.hostThrow(e, node);
    } finally {
      if (guarded === "running") guard!.hostReturned();
    }
    if (guarded === "own" && typeof instance === "object" && instance !== null)
      guard!.born(instance);
    return this.liveIn(this.ownHostPromise(instance, node));
  }

  /**
   * In-place update guard: a host `[[Construct]]` of `callee`, `new` or a host parent's `super`. A
   * realm collection, value or `Intl` constructor copies what it is given and keeps no function,
   * and its result is the statement's own (`own`); any other host constructor runs outside the guard, as an
   * unlisted host call the caller ends (`running`, `UpdateGuard.hostReturned`). As a `super`
   * parent a realm collection constructor calls a method the subclass may override
   * (`new Counted(entries)` calls `this.set`); that override runs before the instance is the
   * statement's own, so its write to the instance falls back.
   */
  private guardHostConstruct(
    guard: UpdateGuard,
    callee: Function,
    outArgs: readonly unknown[],
  ): "own" | "running" | undefined {
    if (callee === Array) return "own";
    if (
      (this.realmValues.has(callee) && REALM_COPYING_CONSTRUCTORS.has(callee)) ||
      INTL_CONSTRUCTORS.has(callee)
    ) {
      this.guardCopiedArguments(guard, outArgs);
      return "own";
    }
    guard.escape(() => `constructs host class ${hostFunctionName(callee)}`);
    return guard.hostCall(outArgs, this.guardReachWalk) ? "running" : undefined;
  }

  /** Relaxed outbound value crossing in the active run state. */
  private relaxedOutbound(value: unknown, node: NormNode): unknown {
    const state = this.runState;
    return this.convertOutboundValue(
      value,
      node,
      state,
      (closure) => this.exposeClosureHandle(closure, node, state),
      true,
    );
  }

  /**
   * Interpreter → host argument crossing. Containers are copied so replacing a
   * private Closure / InvocationBinding cannot mutate authored state. One memo
   * covers the complete positional argument list, preserving aliases and cycles.
   * Values come from own data descriptors only; accessors refuse without a Get.
   * The explicit worklist keeps attacker-influenced nesting off the host stack.
   */
  private convertOutboundArguments(
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
    exposeClosure: (closure: Closure) => unknown,
    resolvedBinding?: ResolvedBindingSeed,
  ): readonly unknown[] {
    return this.convertOutboundValue(
      args,
      node,
      state,
      exposeClosure,
      false,
      resolvedBinding,
    ) as readonly unknown[];
  }

  /**
   * Project a host call's receiver and arguments as one graph. A local object
   * used as both `this` and an argument must become one frozen copy, and no
   * mutable interpreter-owned receiver may reach authority by a side channel.
   */
  private convertOutboundCall(
    thisArg: unknown,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
    exposeClosure: (closure: Closure) => unknown,
    resolvedBinding?: ResolvedBindingSeed,
  ): readonly [thisArg: unknown, args: readonly unknown[]] {
    if (this.relaxed !== undefined) {
      // Relaxed crossings convert each value on its own: containers cross by
      // identity, so there is no shared copy graph to keep aliases in.
      const one = (value: unknown): unknown =>
        this.relaxedOutboundValue(value, node, state, exposeClosure, resolvedBinding);
      return [one(thisArg), args.map(one)];
    }
    const projected = this.convertOutboundArguments(
      [thisArg, ...args],
      node,
      state,
      exposeClosure,
      resolvedBinding,
    );
    return [projected[0], projected.slice(1)];
  }

  /**
   * Shared interpreter → host graph projection. Argument crossings keep their
   * existing admitted shapes. Linked public results additionally retain exact
   * native Promise identities as opaque leaves; the walk neither observes
   * settlement nor reads Promise properties.
   */
  private convertOutboundValue(
    value: unknown,
    node: NormNode,
    state: InvocationRunState,
    exposeClosure: (closure: Closure) => unknown,
    preserveNativePromises: boolean,
    resolvedBinding?: ResolvedBindingSeed,
  ): unknown {
    if (this.relaxed !== undefined) {
      return this.relaxedOutboundValue(value, node, state, exposeClosure, resolvedBinding);
    }
    type Memo = { readonly value: unknown };
    const memo = new WeakMap<object, Memo>();
    const root: OutboundSlot = { source: value };
    const stack: OutboundFrame[] = [{ kind: "visit", slot: root }];

    const remember = (source: object, slot: OutboundSlot, value: unknown): void => {
      const boxed: Memo = { value };
      memo.set(source, boxed);
      slot.converted = value;
    };

    while (stack.length > 0) {
      const frame = stack.pop()!;
      if (frame.kind === "seal") {
        if (frame.tag === "array") {
          const copy = frame.copy as unknown[];
          let length: number | undefined;
          for (const entry of frame.entries) {
            if (entry.key === "length") {
              if (typeof entry.slot.converted === "number") length = entry.slot.converted;
              continue;
            }
            Object.defineProperty(copy, entry.key, {
              value: entry.slot.converted,
              writable: true,
              enumerable: entry.enumerable,
              configurable: true,
            });
          }
          if (length !== undefined) copy.length = length;
          Object.freeze(copy);
        } else {
          for (const entry of frame.entries) {
            Object.defineProperty(frame.copy, entry.key, {
              value: entry.slot.converted,
              writable: true,
              enumerable: entry.enumerable,
              configurable: true,
            });
          }
          Object.freeze(frame.copy);
        }
        continue;
      }

      let current: unknown = frame.slot.source;
      const resolving = new Set<object>();
      while (isInvocationBinding(current)) {
        const binding = current as object;
        if (resolving.has(binding)) {
          return err(
            "KST_INTERPRETER_EVALUATION_INVALID",
            "invocation binding resolver returned a cycle",
            node,
          );
        }
        resolving.add(binding);
        current =
          resolvedBinding?.binding === binding
            ? resolvedBinding.value
            : this.resolveInvocationBinding(current, node, state);
      }

      if (current === null || (typeof current !== "object" && typeof current !== "function")) {
        frame.slot.converted = current;
        continue;
      }

      const source = current as object;
      const existing = memo.get(source);
      if (existing !== undefined) {
        frame.slot.converted = existing.value;
        continue;
      }
      if (preserveNativePromises && this.linkedExternalPromises.has(source)) {
        remember(source, frame.slot, source);
        continue;
      }
      if (isClosure(source)) {
        remember(source, frame.slot, exposeClosure(source));
        continue;
      }
      if (isMethodRef(source)) {
        // Existing accepted opaque wrapper: slots stay in the private WeakMap,
        // so host code can neither recover nor invoke the bound receiver.
        remember(source, frame.slot, source);
        continue;
      }
      const epoch = authoredDateEpochMs(source);
      if (epoch !== undefined) {
        // An interpreter-owned Date would reach the host as an empty object.
        remember(source, frame.slot, new Date(epoch));
        continue;
      }
      if (isAuthoredSetInstance(source) || isAuthoredMapInstance(source)) {
        return err(
          "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
          "a Set or Map cannot leave interpreted execution; pass an array of its entries",
          node,
        );
      }
      if (typeof source === "function" || isHostHandle(source) || isAuthoredErrorInstance(source)) {
        // Opaque host/authored brands cross by identity. In particular, do not
        // inspect a callable Proxy or a callable handle returned by exposure.
        remember(source, frame.slot, source);
        continue;
      }

      const asArray = this.recodeHostTrap(node, () => Array.isArray(source));
      if (!asArray) {
        const proto = this.recodeHostTrap(node, () => Object.getPrototypeOf(source));
        if (proto !== Object.prototype && proto !== null) {
          return err(
            "KST_INTERPRETED_FORM_UNSUPPORTED",
            "unsupported outbound object; pass an array, plain record, or opaque handle",
            node,
          );
        }
      }

      const entries = this.recodeHostTrap(node, (): OutboundEntry[] => {
        const collected: OutboundEntry[] = [];
        for (const key of Reflect.ownKeys(source)) {
          const descriptor = Object.getOwnPropertyDescriptor(source, key);
          if (descriptor === undefined) continue;
          if (descriptor.get !== undefined || descriptor.set !== undefined) {
            const name = typeof key === "symbol" ? key.toString() : key;
            return err(
              "KST_INTERPRETED_FORM_UNSUPPORTED",
              `own accessor '${name}' cannot cross the outbound boundary; pass a data property`,
              node,
            );
          }
          collected.push({
            key,
            slot: { source: descriptor.value },
            enumerable: descriptor.enumerable !== false,
          });
        }
        return collected;
      });
      const copy: object = asArray ? [] : {};
      remember(source, frame.slot, copy);
      stack.push({ kind: "seal", copy, entries, tag: asArray ? "array" : "record" });
      for (let i = entries.length - 1; i >= 0; i--) {
        stack.push({ kind: "visit", slot: entries[i]!.slot });
      }
    }

    return root.converted;
  }

  /**
   * Relaxed interpreter → host crossing of one value.
   * Authored objects and arrays cross by identity, unfrozen, so host writes
   * are visible to interpreted code and the host sees one object however
   * often it crosses. Their closures are already host functions
   * (`edgeValue`). A closure crosses as its exposed function, an authored
   * `Error` as its host `Error`, a symbolic import cell as its live value;
   * live references are themselves.
   */
  private relaxedOutboundValue(
    value: unknown,
    node: NormNode,
    state: InvocationRunState,
    exposeClosure: (closure: Closure) => unknown,
    resolvedBinding?: ResolvedBindingSeed,
  ): unknown {
    let current = value;
    const resolving = new Set<object>();
    while (isInvocationBinding(current)) {
      const binding = current as object;
      if (resolving.has(binding)) {
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "invocation binding resolver returned a cycle",
          node,
        );
      }
      resolving.add(binding);
      current =
        resolvedBinding?.binding === binding
          ? resolvedBinding.value
          : this.resolveInvocationBinding(current, node, state);
    }
    if (current === null || (typeof current !== "object" && typeof current !== "function"))
      return current;
    if (isClosure(current)) return exposeClosure(current);
    if (isMethodRef(current)) return this.detachedMethod(current, node);
    if (isAuthoredErrorInstance(current) || isBindingError(current))
      return this.hostErrorFor(current);
    return current;
  }

  private externalInterpretedException(error: unknown, node: NormNode): InterpretedException {
    let value: unknown;
    try {
      if (error !== null && typeof error === "object" && isNativeError(error)) {
        const descriptor = Object.getOwnPropertyDescriptor(error, "message");
        const message =
          descriptor?.get === undefined && descriptor?.set === undefined
            ? descriptor?.value
            : undefined;
        const text =
          typeof message === "string" || message === undefined ? message : "external error";
        // A realm `TypeError`, `RangeError`, `SyntaxError` or `URIError` keeps its name;
        // a relaxed runtime error keeps its KST_INTERPRETED_FORM_UNSUPPORTED origin, so uncaught it reports the relaxed raise site.
        const name = REALM_ERROR_NAMES.get(Object.getPrototypeOf(error));
        value =
          name === undefined
            ? AUTHORED_ERROR(text)
            : authoredNamedError(name, text ?? "", runtimeErrorOrigin(error));
      } else {
        value = copyStrictCrossingData(error);
      }
    } catch (caught) {
      if (isInterpError(caught) || isHostDiagnostic(caught) || isInterpreterHostAbort(caught))
        throw caught;
      throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", "uncoded external throw", node);
    }
    recordExternalThrowOrigin(value, error);
    const exception = new InterpretedException(value, node);
    // A primitive has no identity to survive a catch; uncaught, its exception still names it.
    recordExternalThrowOrigin(exception, error);
    return exception;
  }

  /** The host value a relaxed `throw` statement throws is the author's; strict has its own exit. */
  private markRelaxedThrow(value: unknown): void {
    if (!this.relaxedIdentity) return;
    markAuthoredThrow(
      isAuthoredErrorInstance(value) || isBindingError(value)
        ? this.hostErrorFor(value as object)
        : value,
    );
  }

  /**
   * Callable values supplied by external ESM during callback re-entry are
   * authority even when nested in rebuilt data. Mark only the callable value:
   * ordinary callback data stays frozen data, while aliases, extraction, and
   * stdlib callbacks retain the callable's exact capability price.
   */
  private taintCallbackCallables(root: unknown): void {
    const pending: unknown[] = [root];
    const seen = new WeakSet<object>();
    while (pending.length > 0) {
      const value = pending.pop();
      if (value === null || (typeof value !== "object" && typeof value !== "function")) continue;
      if (typeof value === "function" || isClosure(value) || isMethodRef(value)) {
        this.taint(value);
        continue;
      }
      if (seen.has(value)) continue;
      seen.add(value);

      if (forEachAuthoredSetElement(value, (item) => pending.push(item))) continue;
      if (forEachAuthoredMapEntry(value, (key, item) => pending.push(key, item))) continue;
      if (!Array.isArray(value) && !isOwnEnumerableRecord(value)) continue;
      for (const key of Object.getOwnPropertyNames(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor !== undefined && "value" in descriptor) pending.push(descriptor.value);
      }
    }
  }

  private resolveInvocationBinding(
    binding: InvocationBinding,
    node: NormNode,
    state: InvocationRunState,
  ): unknown {
    return this.resolveInvocationBindingForUse(binding, node, state).value;
  }

  private resolveInvocationBindingForUse(
    binding: InvocationBinding,
    node: NormNode,
    state: InvocationRunState,
  ): { readonly kind: InvocationBindingSlots["kind"]; readonly value: unknown } {
    const frame = state.frame;
    if (frame === undefined) {
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "dynamic module binding requires an invocation frame",
        node,
      );
    }
    const slots = invocationBindingSlots(binding);
    if (slots === undefined) {
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "invocation binding has no private resolver",
        node,
      );
    }
    const value = this.recodeHostTrap(node, () => slots.resolve(frame));
    return {
      kind: slots.kind,
      value:
        this.relaxed !== undefined
          ? this.liveIn(value)
          : this.recodeHostTrap(node, () => this.taint(rebuildIn(value))),
    };
  }

  private invokeResolvedInvocationBinding(
    kind: InvocationBindingSlots["kind"],
    callee: unknown,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
    thisArg?: unknown,
    resolvedBinding?: ResolvedBindingSeed,
  ): unknown {
    return kind === "external"
      ? this.invokeExternal(callee, args, node, state, thisArg, resolvedBinding)
      : this.invokeValue(callee, args, node, state, thisArg, resolvedBinding);
  }

  private exposeClosureHandle(
    closure: Closure,
    site: NormNode,
    state: InvocationRunState,
  ): unknown {
    if (state.exposeClosure === undefined) {
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "linked callback requires the callable-handle exposure seam",
        site,
      );
    }
    const handle = this.native(site, () => state.exposeClosure!(closure));
    if (
      this.relaxed !== undefined &&
      handle !== null &&
      (typeof handle === "object" || typeof handle === "function")
    ) {
      if (!this.exposedClosures.has(handle)) {
        this.exposedClosures.set(handle, closure);
        brandRelaxedMinted(handle);
        if (typeof handle === "function") this.shapeExposedHandle(handle, closure);
      }
    }
    return handle;
  }

  /**
   * Native `name` / `length` of an interpreted function (#1012). A closure's
   * `length` counts parameters before the first default or rest; its `name`
   * is its declared name, else the name NamedEvaluation gave it from the
   * binding, key or field it initialized ({@link evalNamed}), else `""`, as
   * natively. A bound method reads the native method's own values.
   */
  private interpretedFunctionProperty(
    fn: Closure | MethodRef,
    key: "name" | "length",
    node: NormNode,
  ): unknown {
    if (isClosure(fn)) {
      if (key === "length") return this.closureLength(fn);
      return closureSlots(fn).name ?? "";
    }
    const { receiver, method } = methodRefSlots(fn);
    const native = nativeMethodOf(receiver, method);
    if (native === undefined) {
      return err(
        "KST_VALUE_HAS_NO_TEXT",
        `the native ${key} of method ${method} is not known on the interpreted tier`,
        node,
      );
    }
    return native[key];
  }

  /** A closure's native `length`; a bound closure's is its target's less its bound arguments. */
  private closureLength(closure: Closure): number {
    const binding = closureSlots(closure).receiver;
    if (binding !== undefined && binding !== "call") return binding.length;
    return closureNativeLength(closureSlots(closure), this.components.get(closure));
  }

  /**
   * Relaxed mode: the host sees the exposed function with the closure's native
   * `length` and `name`. Solid branches on callback arity (`Errored` fallback
   * `(err, reset)`, keyed `Show`/`Match` children, `mapArray` indexes,
   * accessor-shaped children). Defined once, non-writable like native. Its
   * own `Symbol.toPrimitive` ({@link handleToPrimitive}) refuses KST_INTERPRETED_FORM_UNSUPPORTED where
   * native code would convert it to its source text, so no host conversion of it
   * answers the interpreter's own source.
   */
  shapeExposedHandle(handle: Function, closure: Closure): void {
    shapeHandleProperty(handle, "length", this.closureLength(closure));
    shapeHandleProperty(handle, "name", closureSlots(closure).name ?? "");
    shapeHandleConversion(handle);
  }

  /** Legacy non-linked capability callback: callable only during this exact host apply. */
  private temporaryCallbackFor(
    closure: Closure,
    site: NormNode,
    state: InvocationRunState,
    revokers: Array<() => void>,
  ): (...args: unknown[]) => unknown {
    let active = true;
    revokers.push(() => {
      active = false;
    });
    return (...args: unknown[]): unknown => {
      if (!active) {
        throw new InterpError(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "interpreter callback outlived its host call",
          site,
        );
      }
      return this.withRunState(state, () => {
        this.checkCancelled(site);
        const frozenArgs = this.recodeHostTrap(site, () => rebuildIn(args));
        const value = this.invoke(closure, frozenArgs, site, EMPTY_BINDINGS, state);
        return this.recodeHostTrap(site, () => deepFreeze(value));
      });
    };
  }

  /**
   * Non-capability host apply. The one stdlib chokepoint: every argument
   * the callee would ToPrimitive goes through {@link asHostScalar} so an
   * injected function planted as `valueOf`/`toString` is never invoked by
   * a host operator. Object-taking callees (Object.keys, JSON.stringify, …)
   * keep structured args; `Object.hasOwn`'s key is still a scalar.
   *
   * String/number methods coerce every arg. Registered array methods never
   * reach this function — they are interpreter-owned ({@link ARRAY_OWNED} /
   * {@link ARRAY_HIGHER_ORDER}). A table slip that reopens host apply on an
   * array receiver would `[[Get]]` `length` on a Proxy planted getter.
   */
  private stdlibCall(
    callee: (...args: never[]) => unknown,
    args: readonly unknown[],
    node: NormNode,
    thisArg?: unknown,
  ): unknown {
    try {
      return this.stdlibCallUnraised(callee, args, node, thisArg);
    } catch (e) {
      // A stdlib function signals a native `TypeError` and the interpreter raises it here, charged.
      if (isRuntimeErrorSignal(e)) return this.raise(e.name, e.message, e.detail, node);
      throw e;
    }
  }

  private stdlibCallUnraised(
    callee: (...args: never[]) => unknown,
    args: readonly unknown[],
    node: NormNode,
    thisArg?: unknown,
  ): unknown {
    const spec = STDLIB_ARG_SPEC.get(callee);
    if (spec !== undefined) {
      // A fixed-arity built-in never reads an argument past its `length`, so an extra one is not
      // converted: `[-1].map(Math.abs)` passes the array third, as natively, and it is ignored.
      const read =
        spec === STDLIB_ALL_OBJECT_ARGS || STDLIB_VARIADIC.has(callee)
          ? args
          : args.slice(0, stdlibNativeReference(callee).length);
      const prepared = read.map((a, i) => {
        if (spec === STDLIB_ALL_OBJECT_ARGS) return a;
        if (spec === STDLIB_ALL_SCALAR_ARGS) return this.stdlibScalar(a, node);
        if (spec.has(i)) return a;
        return this.stdlibScalar(a, node);
      });
      return Reflect.apply(callee, thisArg, prepared as never[]);
    }
    if (thisArg !== undefined) {
      if (typeof thisArg === "string" || typeof thisArg === "number") {
        return Reflect.apply(callee, thisArg, args.map((a) => asHostScalar(a, node)) as never[]);
      }
      return Reflect.apply(callee, thisArg, args as never[]);
    }
    // Not a registered stdlib function (un-presented capability, host
    // callback). Do not treat its arguments as host scalars.
    return callee(...(args as never[]));
  }

  /**
   * A stdlib scalar argument. Relaxed mode converts an array natively, as array `toString` does,
   * its walk charged and a function element refused ({@link chargeConversion}): an array callback
   * passes its array, so `["1", "2"].map(parseInt)` and `[1].map(Math.max)` run as natively.
   * Any other object refuses ({@link asHostScalar}).
   */
  private stdlibScalar(value: unknown, node: NormNode): unknown {
    if (this.relaxed !== undefined && Array.isArray(value)) {
      this.chargeConversion(value, "toString", node);
      return this.relaxedOutbound(value, node);
    }
    return asHostScalar(value, node);
  }

  private chargeCall(node: NormNode, authority: boolean): void {
    if (authority) this.meter.chargeLabel("cap-call", FUEL_SURCHARGE.capabilityCall, node);
    else this.meter.charge(callFuelKind(node), node);
  }

  /**
   * Interpreter-internal closure invocation. Args are NOT re-frozen here: the
   * freeze boundary is the NODE ("values crossing into a node"), not
   * every internal helper call. Passing a local you own to a helper must keep
   * it mutable afterward ("local allocation remains freely mutable"); an
   * already-frozen input stays frozen because it was frozen at node entry, so
   * "a helper cannot mutate its caller's [external] object" still holds.
   * (Host → interpreter boundaries — run inputs, callClosure args,
   * capability results — freeze at their own boundary.)
   *
   * `receiver` is the call's `this`: a closure that binds it (relaxed mode,
   * {@link ClosureReceiver}) declares it in its invocation scope, where `This`
   * and nested arrows read it. A bound closure runs its target with its own
   * receiver and leading arguments instead.
   */
  private invoke(
    closure: Closure,
    args: readonly unknown[],
    site: NormNode,
    capBindings: Readonly<Record<string, unknown>> = EMPTY_BINDINGS,
    state: InvocationRunState = this.runState,
    receiver?: unknown,
  ): unknown {
    if (state !== this.runState) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "closure invocation state is not active",
        site,
      );
    }
    if (this.relaxed === undefined && GUARD.active?.mode === "rerun")
      GUARD.active.escape("runs a strict module's function");
    closure = this.currentClosure(closure);
    GUARD.active?.enter(closure);
    if (state.lifetime !== undefined && !state.lifetime.active) throw retired(state.lifetime, site);
    // A closure bound to another lifetime (a superseded program component
    // run's) that reached this run as a value refuses once that lifetime ends,
    // unless the running revision still runs its code (`released`): it then
    // runs on this run, as any closure of another lifetime does.
    const own = closureSlots(closure).lifetime;
    if (
      own !== undefined &&
      own !== state.lifetime &&
      !own.active &&
      this.released(own, closure) === undefined
    )
      throw retiredCall(own, site);
    const binding = closureSlots(closure).receiver;
    if (binding !== undefined && binding !== "call") {
      return this.invokeBound(binding, args, site, capBindings, state);
    }
    // Every call of a server function, from any path, crosses its commit boundary. Out of line, so
    // an ordinary call keeps one host frame per interpreted call (the call-depth tests rely on it).
    if (this.serverCommitBoundary !== undefined && SERVER_COMMITS.has(closure)) {
      if (this.boundaryEntered === closure) this.boundaryEntered = undefined;
      else return this.invokeServerFunction(closure, args, site, capBindings, state, receiver);
    }
    if (this.depth >= MAX_CALL_DEPTH) {
      err("KST_EVALUATION_DEPTH_EXCEEDED", `call depth exceeded (${MAX_CALL_DEPTH})`, site);
    }
    this.depth++;
    try {
      // Capability endowment frame, then the authored-parameter shadow frame.
      const slots = closureSlots(closure);
      const endowed = slots.env.invocationChild(closure);
      if (this.attachmentHooks !== undefined) this.registerAttachmentHost(closure, endowed);
      for (const [name, value] of Object.entries(capBindings)) {
        endowed.declare(name, value, false);
      }
      if (binding === "call") endowed.declare(RECEIVER, receiver, false);
      const scope = endowed.child();
      // Relaxed mode: an async body runs its first segment now, inside
      // this call, and returns its Promise. A parameter binding
      // throw rejects it, as in native code.
      if (slots.async === true && this.relaxed !== undefined) {
        return this.startAsync(this.asyncInvocation(closure, slots, args, scope, site), site, {
          closure,
          lifetime: state.lifetime,
        });
      }
      // A sync generator binds its parameters now and returns its generator object.
      if (slots.generator === true && this.relaxed !== undefined)
        return this.startGenerator(closure, slots, args, scope, site, state.lifetime);
      this.bindInvocationParams(closure, slots, args, scope, site);
      const body = slots.body;

      if (body.kind === "Block") {
        this.meter.charge("Block", body);
        const c = this.execBody(body, scope.child());
        return c.kind === "return" ? c.value : undefined;
      }
      return this.evalExpr(body, scope);
    } finally {
      this.depth--;
    }
  }

  /**
   * A server function call through the host's commit boundary. The boundary runs the call
   * synchronously: `invoke` again with the decision taken, on the caller's frame or, with
   * explicit frames, as a nested entry on the frame the boundary derived.
   */
  private invokeServerFunction(
    closure: Closure,
    args: readonly unknown[],
    site: NormNode,
    capBindings: Readonly<Record<string, unknown>>,
    state: InvocationRunState,
    receiver: unknown,
  ): unknown {
    let inner: unknown;
    const value = this.serverCommitBoundary!(SERVER_COMMITS.get(closure)!, (frame) => {
      this.boundaryEntered = closure;
      try {
        if (frame === undefined || frame === state.frame || this.relaxed === undefined)
          return (inner = this.invoke(closure, args, site, capBindings, state, receiver));
        // Explicit frames: continuations resume on the frame their segment ran on. The nested
        // entry sends its result and a throw out as host values; they come back in as a host
        // call's do, so the caller's `catch` receives what the callee threw. It binds no
        // capabilities: a linked entry's are always empty (`callClosureInFrame`).
        const relaxed = this.relaxed;
        let value: unknown;
        try {
          value = this.callClosureInFrame(
            closure,
            args,
            frame,
            (nested, form) => relaxed.exposeClosure(nested, frame, form),
            state.lifetime,
            receiver,
          ).value;
        } catch (error) {
          this.hostThrow(error, site);
        }
        return (inner = this.liveIn(value));
      } finally {
        this.boundaryEntered = undefined;
      }
    });
    // A strict evaluator holds only data and grant promises: the boundary's own promise (the
    // callee's transaction settling) re-enters as one, carrying the callee's strict result.
    if (this.relaxed !== undefined || value === inner || isStrictGrantPromise(value)) return value;
    const granted = strictGrantPromiseOf(value as Promise<unknown>);
    this.linkedExternalPromises.add(granted);
    return granted;
  }

  private bindInvocationParams(
    closure: Closure,
    slots: ClosureSlots,
    args: readonly unknown[],
    scope: Scope,
    site: NormNode,
  ): void {
    const component = this.relaxed === undefined ? undefined : this.components.get(closure);
    if (component !== undefined) {
      this.bindComponentProps(component, args[0], scope, site);
    } else if (slots.paramNodes.length > 0) {
      this.bindCallParams(slots.paramNodes, args, scope, site);
    } else {
      slots.params.forEach((param, i) => {
        scope.declare(param, this.retainForStorage(args[i]), true);
      });
    }
  }

  /**
   * A bound closure runs its target with its fixed receiver and leading
   * arguments. Out of line: `invoke` is on every call's host stack.
   */
  private invokeBound(
    binding: BoundReceiver,
    args: readonly unknown[],
    site: NormNode,
    capBindings: Readonly<Record<string, unknown>>,
    state: InvocationRunState,
  ): unknown {
    const bound = binding.args.length === 0 ? args : [...binding.args, ...args];
    const target = binding.target;
    return isClosure(target)
      ? this.invoke(target, bound, site, capBindings, state, binding.receiver)
      : this.callFunction(target, binding.receiver, bound, site, state);
  }

  /**
   * NamedEvaluation: an anonymous function literal, under erased `as` and `!` in relaxed code,
   * takes `name` from the binding, key or field it initializes, as natively (`const f = () => 1`
   * names it `f`). Any other expression evaluates as usual.
   */
  private evalNamed(node: NormNode, scope: Scope, name: string): unknown {
    const fn = this.anonymousFunction(node);
    return fn === undefined ? this.evalExpr(node, scope) : this.namedFunction(fn, scope, name);
  }

  /** {@link evalNamed} on the anonymous function literal {@link anonymousFunction} found. */
  private namedFunction(
    fn: NormNodeOf<"FunctionExpr" | "Arrow">,
    scope: Scope,
    name: string,
  ): Closure {
    this.checkCancelled(fn);
    this.refuseCompiledOnlyFunction(fn);
    this.meter.charge(fn.kind, fn);
    return this.makeClosure(fn, scope, name);
  }

  /** The anonymous function literal `node` is, under erased assertions in relaxed code. */
  private anonymousFunction(node: NormNode): NormNodeOf<"FunctionExpr" | "Arrow"> | undefined {
    // Every declaration initializer, default and `=` value asks: one `kind` read per node.
    let current = node;
    let kind = current.kind;
    if (this.relaxed !== undefined)
      while (kind === "AsExpr" || kind === "NonNull") {
        current = assertionOperand(current)!;
        kind = current.kind;
      }
    if (kind === "Arrow") return current as NormNodeOf<"Arrow">;
    if (kind !== "FunctionExpr") return undefined;
    return FunctionExpr.name(current as NormNodeOf<"FunctionExpr">) === undefined
      ? (current as NormNodeOf<"FunctionExpr">)
      : undefined;
  }

  private makeClosure(
    node: NormNodeOf<"FuncDecl" | "FunctionExpr" | "Arrow">,
    scope: Scope,
    inferredName?: string,
  ): Closure {
    const { params, paramNodes } = closureParameters(FunctionLike.params(node));
    const body = FunctionLike.body(node);
    const name =
      node.kind === "FuncDecl"
        ? FuncDecl.name(node)
        : node.kind === "FunctionExpr"
          ? FunctionExpr.name(node)
          : undefined;
    this.alloc?.("closure", 1, node); // covers Arrow and FuncDecl alike
    // Only the relaxed mode admits an async function or a generator (`refuseCompiledOnlyFunction`).
    const flavor =
      this.relaxed === undefined ? undefined : closureFlavor(this.functionFlavor(node));
    const isAsync = flavor === "async";
    // Relaxed mode: a non-arrow function that uses `this` binds each call's receiver; an arrow
    // reads its creating scope's.
    const receiver: ClosureReceiver | undefined =
      this.relaxed !== undefined && node.kind !== "Arrow" && functionUsesThis(node)
        ? "call"
        : undefined;
    if (node.kind === "FunctionExpr" && name !== undefined) {
      const namedScope = scope.child();
      const closure = new Closure(
        params,
        body,
        namedScope,
        name,
        paramNodes,
        this.runState.lifetime,
        flavor,
        receiver,
        isAsync,
      );
      namedScope.declare(name, closure, false, node);
      return closure;
    }
    return new Closure(
      params,
      body,
      scope,
      name ?? inferredName,
      paramNodes,
      this.runState.lifetime,
      flavor,
      receiver,
      node.kind === "Arrow" || isAsync,
    );
  }

  // ── enums (relaxed mode) ──────────────────────────────────────────────────

  /**
   * Relaxed mode: evaluate a module `EnumDecl` to the object TypeScript emits for it: each
   * member's value under its key and, for a number, its key under the value (the reverse
   * mapping), in member order. An implicit value is the previous member's number plus one, 0 for
   * the first. Initializers are constant enum expressions (`enumMembers`).
   */
  private evalEnumDecl(node: NormNodeOf<"EnumDecl">): Record<string, unknown> {
    this.meter.charge("EnumDecl", node);
    this.alloc?.("object", 1, node);
    // Validation folded every initializer (the `enumMembers` rule).
    const values = enumMemberValuesV1(node) as readonly (string | number)[];
    const object: Record<string, unknown> = {};
    for (const [index, member] of EnumDecl.members(node).entries()) {
      this.meter.charge("EnumMember", member);
      const key = EnumMember.key(member);
      const value = values[index]!;
      object[key] = value;
      if (typeof value === "number") object[String(value)] = key;
    }
    return object;
  }

  // ── classes (relaxed mode) ────────────────────────────────────────────────

  /**
   * Relaxed mode: evaluate a module `ClassDecl` to its minted constructor, a
   * constructible host function created through the exposure seam (form
   * `constructor`), linked to its heritage as natively: `C.prototype` is
   * `Object.create(Base.prototype)`, non-writable, with an own non-enumerable
   * `constructor`. Methods and accessors are exposed closures installed with
   * `defineProperty`, non-enumerable; static fields then initialize in order.
   * `C` and `C.prototype` join the mint registry (`brandClassMinted`).
   */
  private evalClassDecl(node: NormNodeOf<"ClassDecl">, scope: Scope): Function {
    this.meter.charge("ClassDecl", node);
    const name = ClassDecl.name(node);
    const heritageNode = ClassDecl.heritage(node);
    let protoParent: object | null = Object.prototype;
    let constructorParent: object = Function.prototype;
    if (heritageNode !== undefined) {
      const heritage = this.relaxedResolve(this.evalExpr(heritageNode, scope), heritageNode);
      if (heritage === null) protoParent = null;
      else {
        if (isClosure(heritage) || isMethodRef(heritage))
          err(
            "KST_INTERPRETED_FORM_UNSUPPORTED",
            "a class extends a class or a host constructor, not a function",
            node,
          );
        if (!isConstructor(heritage)) {
          this.raise(
            "TypeError",
            `Class extends value ${nativeMessageValue(heritage)} is not a constructor or null`,
            "class heritage is not a constructor",
            heritageNode,
          );
        }
        const parentPrototype = this.recodeHostTrap(heritageNode, () =>
          Reflect.get(heritage as Function, "prototype"),
        );
        if (parentPrototype !== null && isNonObject(parentPrototype)) {
          this.raise(
            "TypeError",
            `Class extends value does not have valid prototype property ${nativeMessageValue(parentPrototype)}`,
            "class heritage prototype is not an object or null",
            heritageNode,
          );
        }
        protoParent = parentPrototype as object | null;
        constructorParent = heritage as Function;
      }
    }
    const prototype: object = Object.create(protoParent) as object;
    const classScope = scope.child();
    const privateNames: PrivateNames = new Map();
    classScope.declare(PRIVATE, privateNames, false);
    const instanceScope = classScope.child();
    instanceScope.declare(HOME, prototype, false);
    const count = ClassDecl.memberCount(node);
    let constructorNode: NormNodeOf<"ClassConstructor"> | undefined;
    for (let i = 0; i < count; i++) {
      const member = ClassDecl.member(node, i);
      if (ClassConstructor.is(member)) constructorNode = member;
    }
    let closure: Closure;
    if (constructorNode === undefined) {
      // No constructor: a bodiless stand-in the seam exposes; `construct` runs the implicit one.
      this.alloc?.("closure", 1, node);
      closure = new Closure([], node, instanceScope, name, [], this.runState.lifetime);
    } else {
      this.meter.charge("ClassConstructor", constructorNode);
      closure = this.memberClosure(ClassConstructor.method(constructorNode), instanceScope, name);
    }
    const minted = this.mintConstructor(closure, node);
    this.recodeHostTrap(node, () => {
      Object.setPrototypeOf(minted, constructorParent);
      Object.defineProperty(minted, "prototype", {
        value: prototype,
        writable: false,
        enumerable: false,
        configurable: false,
      });
      Object.defineProperty(prototype, "constructor", {
        value: minted,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    });
    brandClassMinted(minted);
    brandClassMinted(prototype);
    this.live.add(minted);
    this.live.add(prototype);
    // The interpreter made them: the update guard's own state, not objects host code created.
    GUARD.active?.born(minted);
    GUARD.active?.born(prototype);
    // The class's own immutable inner binding, as natively.
    classScope.declare(name, minted, false, node);
    const instanceFields: ClassFieldSlot[] = [];
    const privateMethods: PrivateName[] = [];
    const record: MintedClass = {
      name,
      minted,
      prototype,
      derived: heritageNode !== undefined,
      closure,
      explicit: constructorNode !== undefined,
      instanceScope,
      instanceFields,
      privateMethods,
    };
    this.mintedClasses.set(minted, record);
    this.classOfConstructor.set(closure, record);
    const staticScope = classScope.child();
    staticScope.declare(HOME, minted, false);
    // Elements in source order: methods install, computed keys evaluate once, private names are
    // made. Static private methods are on the class before any static field runs.
    const staticFields: ClassFieldSlot[] = [];
    for (let i = 0; i < count; i++) {
      const member = ClassDecl.member(node, i);
      if (ClassMethod.is(member)) {
        const isStatic = ClassMethod.static(member);
        const key = ClassMethod.key(member);
        const env = isStatic ? staticScope : instanceScope;
        if (!isPrivateClassKeyV1(key)) {
          this.defineClassMethod(member, key, isStatic ? minted : prototype, env);
          continue;
        }
        const role = ClassMethod.role(member);
        const named = this.privateName(privateNames, key, name, isStatic, role);
        if (named.added && !isStatic) privateMethods.push(named.name);
        this.definePrivateMethod(member, named.name, role, env);
        if (named.added && isStatic) this.addPrivate(named.name, minted, undefined, member);
      } else if (ClassComputedMethod.is(member)) {
        const key = this.literalKey(
          this.evalExpr(ClassComputedMethod.key(member), classScope),
          member,
        );
        this.defineClassMethod(member, key, prototype, instanceScope);
      } else if (ClassComputedField.is(member)) {
        const key = this.literalKey(
          this.evalExpr(ClassComputedField.key(member), classScope),
          member,
        );
        instanceFields.push({ node: member, key });
      } else if (ClassField.is(member)) {
        const isStatic = ClassField.static(member);
        const key = ClassField.key(member);
        const slot: ClassFieldSlot = {
          node: member,
          key: isPrivateClassKeyV1(key)
            ? this.privateName(privateNames, key, name, isStatic, "field").name
            : key,
        };
        (isStatic ? staticFields : instanceFields).push(slot);
      }
    }
    if (staticFields.length > 0) {
      const fieldScope = staticScope.child();
      fieldScope.declare(RECEIVER, minted, false);
      for (const field of staticFields) this.defineField(field, minted, fieldScope);
    }
    return minted;
  }

  /**
   * The private name `key` (`#x`) of a class evaluation, made at its first member: an accessor's
   * getter and setter share one. `added` is true for the member that made it.
   */
  private privateName(
    names: PrivateNames,
    key: string,
    className: string,
    isStatic: boolean,
    role: "field" | "method" | "get" | "set",
  ): { readonly name: PrivateName; readonly added: boolean } {
    const known = names.get(key.slice(1));
    if (known !== undefined) return { name: known, added: false };
    const name: PrivateName = {
      name: key,
      className,
      isStatic,
      kind: role === "field" ? "field" : role === "method" ? "method" : "accessor",
      holders: new WeakMap(),
    };
    names.set(key.slice(1), name);
    return { name, added: true };
  }

  /**
   * A class's constructor closure as host code sees it: the seam's
   * constructible `constructor` form, named and sized as the class.
   */
  private mintConstructor(closure: Closure, node: NormNode): Function {
    const state = this.runState;
    const expose = state.exposeClosure;
    if (expose === undefined)
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "a class requires the callable-handle exposure seam",
        node,
      );
    const minted = this.native(node, () => expose(closure, "constructor"));
    if (typeof minted !== "function")
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "a class constructor was not exposed as a function",
        node,
      );
    brandRelaxedMinted(minted);
    this.shapeExposedHandle(minted, closure);
    return minted;
  }

  /**
   * A class member's closure (a method, accessor or constructor body) or an
   * object-literal method's. It always binds its call's receiver (`super`
   * reads use it too); a class member's scope holds its home object.
   */
  private memberClosure(fn: NormNodeOf<"FunctionExpr">, env: Scope, name: string): Closure {
    this.refuseCompiledOnlyFunction(fn);
    this.alloc?.("closure", 1, fn);
    const { params, paramNodes } = closureParameters(FunctionLike.params(fn));
    const flavor = closureFlavor(this.functionFlavor(fn));
    return new Closure(
      params,
      FunctionLike.body(fn),
      env,
      name,
      paramNodes,
      this.runState.lifetime,
      flavor,
      "call",
      flavor !== "generator",
    );
  }

  /** Install a method or accessor on `holder` as natively: non-enumerable, configurable. */
  private defineClassMethod(
    member: NormNodeOf<"ClassMethod" | "ClassComputedMethod">,
    key: PropertyKey,
    holder: object,
    env: Scope,
  ): void {
    this.meter.charge(member.kind, member);
    const computed = ClassComputedMethod.is(member);
    const role = computed ? ClassComputedMethod.role(member) : ClassMethod.role(member);
    const functionName = keyFunctionName(key);
    const closure = this.memberClosure(
      computed ? ClassComputedMethod.method(member) : ClassMethod.method(member),
      env,
      role === "method" ? functionName : `${role} ${functionName}`,
    );
    const handle = this.exposeClosureHandle(closure, member, this.runState);
    const descriptor: PropertyDescriptor =
      role === "method"
        ? { value: handle, writable: true, enumerable: false, configurable: true }
        : role === "get"
          ? { get: handle as () => unknown, enumerable: false, configurable: true }
          : { set: handle as (value: unknown) => void, enumerable: false, configurable: true };
    this.recodeHostTrap(member, () => Object.defineProperty(holder, key, descriptor));
  }

  /**
   * A private method or accessor of a class evaluation: an interpreted closure the private name
   * holds, never a property. Its receivers get the name when they are constructed (`initializeFields`).
   */
  private definePrivateMethod(
    member: NormNodeOf<"ClassMethod">,
    name: PrivateName,
    role: "method" | "get" | "set",
    env: Scope,
  ): void {
    this.meter.charge("ClassMethod", member);
    const closure = this.memberClosure(
      ClassMethod.method(member),
      env,
      role === "method" ? name.name : `${role} ${name.name}`,
    );
    if (role === "method") name.method = closure;
    else name[role] = closure;
  }

  /**
   * Define one field on `receiver` with define semantics: an own enumerable
   * data property, `undefined` without an initializer; a private field adds
   * its name to `receiver`. `scope` binds `this`.
   */
  private defineField(field: ClassFieldSlot, receiver: object, scope: Scope): void {
    const { node, key } = field;
    this.meter.charge(node.kind, node);
    const initializer = ClassField.is(node)
      ? ClassField.value(node)
      : ClassComputedField.value(node);
    const named = typeof key === "object";
    const value =
      initializer === undefined
        ? undefined
        : this.evalNamed(initializer, scope, named ? key.name : keyFunctionName(key));
    if (named) {
      this.addPrivate(key, receiver, value, node);
      return;
    }
    this.guardWrite(receiver, key, value);
    const stored = this.relaxedOutbound(value, node);
    try {
      Object.defineProperty(receiver, key, {
        value: stored,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    } catch (e) {
      this.hostThrow(e, node);
    }
  }

  /**
   * A class level's private methods, then its instance fields in source
   * order, on its receiver.
   */
  private initializeFields(record: MintedClass, receiver: object, site: NormNode): void {
    for (const name of record.privateMethods) this.addPrivate(name, receiver, undefined, site);
    if (record.instanceFields.length === 0) return;
    const scope = record.instanceScope.child();
    scope.declare(RECEIVER, receiver, false);
    for (const field of record.instanceFields) this.defineField(field, receiver, scope);
  }

  /** Give `object` the private name `name`, as natively: an object gets each name once. */
  private addPrivate(name: PrivateName, object: object, value: unknown, node: NormNode): void {
    this.guardWrite(object, name.name, value);
    if (name.holders.has(object)) {
      this.raise(
        "TypeError",
        name.kind === "field"
          ? `Cannot initialize ${name.name} twice on the same object`
          : `Cannot initialize private methods of class ${name.className} twice on the same object`,
        `${name.name} is added to an object that has it`,
        node,
      );
    }
    name.holders.set(object, this.privateStored(value, node));
  }

  /**
   * A value as a private field holds it: a method reference detached from its receiver, as a
   * property store detaches it (`edgeValue`), so `this.#f = a.push; const g = this.#f; g()` has no
   * receiver, as natively. Any other value is kept as interpreted code made it.
   */
  private privateStored(value: unknown, node: NormNode): unknown {
    return isMethodRef(value) ? this.detachedMethod(value, node) : value;
  }

  /** In-place update guard, re-run: a read of `object`'s member `key` (a class's static included). */
  private guardReadKey(object: unknown, key: PropertyKey): void {
    const guard = GUARD.active;
    // A marked namespace (`v`) is immutable, as a realm value is: not state.
    if (
      guard?.mode === "rerun" &&
      ((typeof object === "object" && object !== null) || typeof object === "function") &&
      !isGuardNamespace(object)
    )
      guard.readKey(object, key, this.guardHostValue(object));
  }

  /**
   * In-place update guard: a write of `object`'s member `key` (a field definition included) storing
   * `value`; at load, what host code can reach `object` from then reaches `value`.
   */
  private guardWrite(object: unknown, key: PropertyKey, value: unknown): void {
    const guard = GUARD.active;
    if (
      guard === undefined ||
      ((typeof object !== "object" || object === null) && typeof object !== "function")
    )
      return;
    guard.object(object, key, this.guardHostValue(object));
    if (this.guardHeld(guard, object)) guard.stored([value], this.guardReachWalk);
  }

  /** The private name a `PrivateMember` names: its class evaluation's, found in the class scope. */
  private privateNameOf(node: NormNodeOf<"PrivateMember">, scope: Scope): PrivateName {
    const names = scope.get(PRIVATE, node) as PrivateNames;
    return names.get(PrivateMember.name(node))!;
  }

  /**
   * `object.#name` read. The update guard sees it as a member read of `object` keyed `#name`, as
   * `readProperty` reports one.
   */
  private readPrivate(object: unknown, name: PrivateName, node: NormNode): unknown {
    this.guardReadKey(object, name.name);
    return this.privateValue(object, name, node);
  }

  /** `object.#name`'s value: a field's own, a method, or what a getter returns. */
  private privateValue(object: unknown, name: PrivateName, node: NormNode): unknown {
    if (object === null || object === undefined) {
      this.raise(
        "TypeError",
        `Cannot read properties of ${String(object)} (reading '${name.name}')`,
        `cannot read private member ${name.name} of ${describeRuntimeValue(object)}`,
        node,
      );
    }
    if (!name.holders.has(object as object)) this.missingPrivate(name, "read", node);
    if (name.kind === "field") return name.holders.get(object as object);
    if (name.kind === "method") return name.method;
    if (name.get === undefined) {
      this.raise(
        "TypeError",
        `'${name.name}' was defined without a getter`,
        `private accessor ${name.name} has no getter`,
        node,
      );
    }
    this.meter.charge("Call", node);
    return this.invoke(name.get, [], node, EMPTY_BINDINGS, this.runState, object);
  }

  /**
   * `object.#name = value`, after the value was evaluated. The update guard sees it as a member
   * write of `object` keyed `#name`, as `storeWriteTarget` reports one.
   */
  private writePrivate(object: unknown, name: PrivateName, value: unknown, node: NormNode): void {
    this.guardWrite(object, name.name, value);
    if (object === null || object === undefined) {
      this.raise(
        "TypeError",
        `Cannot set properties of ${String(object)} (setting '${name.name}')`,
        `cannot write private member ${name.name} of ${describeRuntimeValue(object)}`,
        node,
      );
    }
    if (!name.holders.has(object as object)) this.missingPrivate(name, "write", node);
    if (name.kind === "field") {
      name.holders.set(object as object, this.privateStored(value, node));
      return;
    }
    if (name.kind === "method" || name.set === undefined) {
      this.raise(
        "TypeError",
        name.kind === "method"
          ? `Private method '${name.name}' is not writable`
          : `'${name.name}' was defined without a setter`,
        `private ${name.kind} ${name.name} is not writable`,
        node,
      );
    }
    this.meter.charge("Call", node);
    this.invoke(name.set!, [value], node, EMPTY_BINDINGS, this.runState, object);
  }

  /** Native: an object without the private name `name` throws a `TypeError`. */
  private missingPrivate(name: PrivateName, access: "read" | "write", node: NormNode): never {
    return this.raise(
      "TypeError",
      name.kind === "field"
        ? access === "read"
          ? `Cannot read private member ${name.name} from an object whose class did not declare it`
          : `Cannot write private member ${name.name} to an object whose class did not declare it`
        : name.isStatic
          ? `Receiver must be class ${name.className}`
          : `Receiver must be an instance of class ${name.className}`,
      `the object has no private member ${name.name}`,
      node,
    );
  }

  /** Native: a class constructor called without `new` throws a `TypeError`. */
  private refuseClassCall(minted: Function, node: NormNode): never {
    return this.raise(
      "TypeError",
      `Class constructor ${this.mintedClasses.get(minted)!.name} cannot be invoked without 'new'`,
      "a class constructor is called without new",
      node,
    );
  }

  /** Host code called a minted constructor: `new.target` is undefined without `new`. */
  private constructFromHost(
    record: MintedClass,
    args: readonly unknown[],
    newTarget: unknown,
    site: NormNode,
  ): object {
    if (newTarget === undefined) this.refuseClassCall(record.minted, site);
    return this.construct(record, args, newTarget as Function, site);
  }

  /**
   * `[[Construct]]` of a minted class with `newTarget`, in the interpreter. A
   * base class creates its receiver from `newTarget.prototype` and
   * initializes its fields before the body; a derived class's receiver is
   * pending until `super(...)` returns (`superConstruct`). A returned object
   * replaces the receiver; a derived constructor returning another
   * non-undefined value throws `TypeError`, and one that never called
   * `super(...)` throws `ReferenceError`, as natively.
   */
  private construct(
    record: MintedClass,
    args: readonly unknown[],
    newTarget: Function,
    site: NormNode,
  ): object {
    const state = this.runState;
    const closure = this.currentClosure(record.closure);
    const slots = closureSlots(closure);
    if (state.lifetime !== undefined && !state.lifetime.active) throw retired(state.lifetime, site);
    const own = slots.lifetime;
    if (own !== undefined && own !== state.lifetime && !own.active) throw retired(own, site);
    if (this.depth >= MAX_CALL_DEPTH) {
      err("KST_EVALUATION_DEPTH_EXCEEDED", `call depth exceeded (${MAX_CALL_DEPTH})`, site);
    }
    this.depth++;
    try {
      const scope = record.instanceScope.child();
      scope.declare(CLASS, record, false);
      scope.declare(NEW_TARGET, newTarget, false);
      if (record.derived) scope.declare(RECEIVER, PENDING_RECEIVER, true);
      else {
        const receiver = this.createReceiver(newTarget, site);
        scope.declare(RECEIVER, receiver, false);
        this.initializeFields(record, receiver, site);
      }
      let result: unknown;
      if (record.explicit) {
        const params = scope.child();
        this.bindInvocationParams(closure, slots, args, params, site);
        this.meter.charge("Block", slots.body);
        const completion = this.execBody(slots.body as StatementList, params.child());
        if (completion.kind === "return") result = completion.value;
      } else if (record.derived) {
        // The implicit `constructor(...args) { super(...args); }`.
        this.superConstruct(scope, args, site);
      }
      if (result !== null && (typeof result === "object" || typeof result === "function"))
        return result as object;
      if (record.derived && result !== undefined) {
        this.raise(
          "TypeError",
          "Derived constructors may only return object or undefined",
          "a derived class constructor returned a primitive",
          site,
        );
      }
      return this.thisValue(scope, site) as object;
    } finally {
      this.depth--;
    }
  }

  /** A base class's receiver: `Object.create(newTarget.prototype)`, as natively. */
  private createReceiver(newTarget: Function, node: NormNode): object {
    let proto: unknown;
    try {
      proto = Reflect.get(newTarget, "prototype");
    } catch (e) {
      this.hostThrow(e, node);
    }
    this.alloc?.("object", 1, node);
    const receiver: object = Object.create(
      isNonObject(proto) ? Object.prototype : (proto as object),
    ) as object;
    this.live.add(receiver);
    this.classInstances.add(receiver);
    GUARD.active?.born(receiver);
    return receiver;
  }

  /**
   * `super(...args)` in the constructor invocation `scope`: the parent is
   * the class constructor's current prototype. A minted parent constructs in
   * the interpreter; a host parent (`Error`, `Map`, a library class) creates
   * the receiver with `Reflect.construct(Parent, args, newTarget)`. Then this
   * level's fields initialize on it. A second call throws `ReferenceError`
   * after the parent ran, as natively.
   */
  private superConstruct(scope: Scope, args: readonly unknown[], node: NormNode): object {
    const record = scope.get(CLASS, node) as MintedClass;
    const newTarget = scope.get(NEW_TARGET, node) as Function;
    const parent: unknown = Object.getPrototypeOf(record.minted);
    const parentRecord = typeof parent === "function" ? this.mintedClasses.get(parent) : undefined;
    let instance: object;
    if (parentRecord !== undefined) instance = this.construct(parentRecord, args, newTarget, node);
    else {
      if (!isConstructor(parent)) {
        this.raise(
          "TypeError",
          `Super constructor ${nativeMessageValue(parent)} of anonymous class is not a constructor`,
          "the class heritage is not a constructor",
          node,
        );
      }
      instance = this.hostSuperConstruct(parent as Function, args, newTarget, node);
    }
    if (scope.get(RECEIVER, node) !== PENDING_RECEIVER) {
      this.raise(
        "ReferenceError",
        "Super constructor may only be called once",
        "super() is called twice",
        node,
      );
    }
    scope.assign(RECEIVER, instance, node);
    this.initializeFields(record, instance, node);
    return instance;
  }

  /** A host parent's `[[Construct]]` with the arguments crossed like a host call's. */
  private hostSuperConstruct(
    parent: Function,
    args: readonly unknown[],
    newTarget: Function,
    node: NormNode,
  ): object {
    const state = this.runState;
    this.meter.chargeLabel("cap-call", FUEL_SURCHARGE.capabilityCall, node);
    if (JOINING.size > 0) this.refuseHostJoining(args, node);
    const [, outArgs] = this.convertOutboundCall(undefined, args, node, state, (closure) =>
      this.exposeClosureHandle(closure, node, state),
    );
    const guard = GUARD.active;
    const guarded =
      guard === undefined ? undefined : this.guardHostConstruct(guard, parent, outArgs);
    let instance: object;
    try {
      instance = Reflect.construct(parent, outArgs, newTarget) as object;
    } catch (e) {
      this.hostThrow(e, node);
    } finally {
      if (guarded === "running") guard!.hostReturned();
    }
    if (guarded === "own") guard!.born(instance);
    this.alloc?.("object", 1, node);
    // Admitted (`liveIn`) before it joins an instance set.
    const admitted = this.liveIn(instance) as object;
    if (this.live.has(admitted)) this.hostClassInstances.add(admitted);
    return admitted;
  }

  /** `super(...args)`: the arguments, then `superConstruct`. */
  private superCall(node: NormNodeOf<"Call">, scope: Scope): unknown {
    this.meter.charge("Super", Call.callee(node));
    this.meter.charge("Call", node);
    const args: unknown[] = [];
    const argCount = Call.argCount(node);
    for (let i = 0; i < argCount; i++) this.spliceInto(args, Call.arg(node, i), scope, false);
    return this.superConstruct(scope, args, node);
  }

  /**
   * `super.k` / `super[k]` as a reference: the lookup starts at the home
   * object's current prototype (`Object.getPrototypeOf(HomeObject)`), and
   * the receiver is the current `this`. A blocked key takes the narrow-read
   * rule, as `this.k` does.
   */
  private superReference(node: NormNode, scope: Scope): EvaluatedReference {
    this.meter.charge("Super", Member.is(node) ? Member.object(node) : Index.object(node as never));
    // As natively: `this` is read before a computed key evaluates.
    const receiver = this.thisValue(scope, node);
    const key = Member.is(node)
      ? Member.name(node)
      : toPropertyKey(
          this.evalExpr(Index.index(node as NormNodeOf<"Index">), scope),
          node,
          this.relaxed !== undefined,
        );
    const start: object | null = Object.getPrototypeOf(scope.get(HOME, node) as object);
    if (typeof key === "string" && BLOCKED_KEYS.has(key))
      return {
        value: this.blockedKeyRead(start, key, receiver, node),
        receiver,
        hasReceiver: true,
      };
    if (start === null) {
      this.raise(
        "TypeError",
        `Cannot read properties of null (reading '${keyText(key)}')`,
        "the home object has no prototype",
        node,
      );
    }
    const value = isClassMinted(start)
      ? this.getMember(start, key, receiver, node)
      : this.hostGet(start, key, receiver, node);
    return { value, receiver, hasReceiver: true };
  }

  /** The nearest receiver binding; a derived constructor's before `super(...)` throws. */
  private thisValue(scope: Scope, node: NormNode): unknown {
    const receiver = scope.tryGet(RECEIVER, node);
    if (receiver === PENDING_RECEIVER) {
      this.raise(
        "ReferenceError",
        "Must call super constructor in derived class before accessing 'this' or returning from derived constructor",
        "this is read before super() returned",
        node,
      );
    }
    return receiver;
  }

  /**
   * A receiver whose members `getMember`/`setMember` resolve: an ordinary
   * object a minted constructor created, or a minted constructor or prototype.
   */
  private isClassHolder(value: object): boolean {
    return this.classInstances.has(value) || isClassMinted(value);
  }

  /**
   * `[[Get]]` of `key` on an authored-class receiver: own descriptors of
   * `holder`, then of each minted prototype. A minted getter is an interpreted
   * call with `receiver`; any other value read passes `relaxedEdgeRead`
   * (`liveIn`), so a realm code evaluator installed on a minted object still
   * refuses. Past the minted chain the host `[[Get]]` applies.
   */
  private getMember(holder: object, key: PropertyKey, receiver: unknown, node: NormNode): unknown {
    let current = holder;
    for (;;) {
      let descriptor: PropertyDescriptor | undefined;
      let next: object | null = null;
      try {
        descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (descriptor === undefined) next = Object.getPrototypeOf(current) as object | null;
      } catch (e) {
        this.hostThrow(e, node);
      }
      if (descriptor !== undefined) {
        if ("value" in descriptor) return this.relaxedEdgeRead(descriptor.value);
        const getter = descriptor.get;
        if (getter === undefined) return undefined;
        const closure = this.exposedClosures.get(getter);
        if (closure !== undefined) {
          this.meter.charge("Call", node);
          return this.invoke(closure, [], node, EMPTY_BINDINGS, this.runState, receiver);
        }
        let value: unknown;
        try {
          value = Reflect.apply(getter, this.relaxedOutbound(receiver, node), []);
        } catch (e) {
          this.hostThrow(e, node);
        }
        return this.liveIn(value);
      }
      if (next === null) return undefined;
      if (!isClassMinted(next)) return this.hostGet(next, key, receiver, node);
      current = next;
    }
  }

  /**
   * `[[Set]]` of `key` on an authored-class receiver: a minted setter found
   * on it or its minted prototypes is an interpreted call; otherwise the
   * host `[[Set]]` applies (a getter-only accessor throws its `TypeError`).
   */
  private setMember(receiver: object, key: PropertyKey, value: unknown, node: NormNode): void {
    GUARD.active?.object(receiver, key, this.guardHostValue(receiver));
    let current = receiver;
    for (;;) {
      let descriptor: PropertyDescriptor | undefined;
      let next: object | null = null;
      try {
        descriptor = Object.getOwnPropertyDescriptor(current, key);
        if (descriptor === undefined) next = Object.getPrototypeOf(current) as object | null;
      } catch (e) {
        this.hostThrow(e, node);
      }
      if (descriptor !== undefined) {
        const setter = descriptor.set;
        const closure = setter === undefined ? undefined : this.exposedClosures.get(setter);
        if (closure !== undefined) {
          this.meter.charge("Call", node);
          this.invoke(closure, [value], node, EMPTY_BINDINGS, this.runState, receiver);
          return;
        }
        break;
      }
      if (next === null || !isClassMinted(next)) break;
      current = next;
    }
    const outbound = this.relaxedOutbound(value, node);
    try {
      (receiver as Record<PropertyKey, unknown>)[key] = outbound;
    } catch (e) {
      this.hostThrow(e, node);
    }
  }

  /** Host `[[Get]]` of `key` on `holder` with `receiver`; the value crosses in live. */
  private hostGet(holder: object, key: PropertyKey, receiver: unknown, node: NormNode): unknown {
    if (typeof key === "string" && REGEXP_LEGACY_STATICS.has(key))
      this.refuseRegExpLegacyStatic(holder, key, node);
    let value: unknown;
    try {
      value = Reflect.get(holder, key, this.relaxedOutbound(receiver, node));
    } catch (e) {
      this.hostThrow(e, node);
    }
    return this.liveIn(value);
  }

  /**
   * A read of a `BLOCKED_KEYS` key: KST_PROTOTYPE_MEMBER_AT_RUNTIME, except the relaxed narrow
   * reads, by dot or literal index (`literalKeyAccess`).
   *
   * Security chokepoint (I00: FILE). `constructor` returns only a value in the
   * mint registry (`isClassMinted`), checked here by identity: when `receiver`
   * is an object a minted constructor created or a host super constructor
   * returned, and the own-or-minted data property found from `start` is a
   * minted constructor. `prototype` on a minted constructor returns only a
   * minted prototype; on a live host function (a library class) it is the
   * native `[[Get]]`, the object `Object.getPrototypeOf` of an instance
   * already reaches, entering through `liveIn`, which refuses a realm
   * evaluator. Minted accessors are never run. Writes of any blocked key and
   * `__proto__` reads anywhere stay refused at their own checks.
   */
  private blockedKeyRead(start: unknown, key: string, receiver: unknown, node: NormNode): unknown {
    if (
      this.relaxed !== undefined &&
      start !== null &&
      (typeof start === "object" || typeof start === "function") &&
      literalKeyAccess(node)
    ) {
      if (
        key === "constructor" &&
        typeof receiver === "object" &&
        receiver !== null &&
        (this.classInstances.has(receiver) || this.hostClassInstances.has(receiver))
      ) {
        const value = this.mintedDataProperty(start, key, receiver, node);
        if (typeof value === "function" && isClassMinted(value)) return value;
      } else if (key === "prototype" && typeof receiver === "function") {
        if (isClassMinted(receiver)) {
          const value = this.mintedDataProperty(start, key, receiver, node);
          if (typeof value === "object" && isClassMinted(value)) return value;
        } else if (start === receiver && this.isLive(receiver)) {
          // A host function's `prototype`, as natively (`undefined` for an arrow or a bound
          // function): the object `Object.getPrototypeOf(new F())` already reaches. The value
          // crosses in through `liveIn`, which refuses a realm evaluator.
          return this.readLive(receiver, key, node);
        }
      }
    }
    return err("KST_PROTOTYPE_MEMBER_AT_RUNTIME", `forbidden property ${key}`, node);
  }

  /**
   * The data property `key` found on `start` (when it is `receiver` or
   * minted) or on the minted prototypes after it; undefined for an accessor
   * or past the minted chain.
   */
  private mintedDataProperty(
    start: object,
    key: string,
    receiver: object,
    node: NormNode,
  ): unknown {
    let current: object | null = start;
    while (current !== null && (current === receiver || isClassMinted(current))) {
      const holder: object = current;
      const descriptor = this.recodeHostTrap(node, () =>
        Object.getOwnPropertyDescriptor(holder, key),
      );
      if (descriptor !== undefined) return "value" in descriptor ? descriptor.value : undefined;
      current = this.recodeHostTrap(node, () => Object.getPrototypeOf(holder) as object | null);
    }
    return undefined;
  }

  /**
   * `{ m() {} }` in relaxed mode: a member closure named by its key that binds
   * each call's receiver. `new` on it refuses KST_INTERPRETED_FORM_UNSUPPORTED, as on an arrow; `super`
   * in its body refuses at normalization, since it has no HomeObject.
   */
  private objectMethod(fn: NormNodeOf<"FunctionExpr">, scope: Scope, key: PropertyKey): Closure {
    this.meter.charge("FunctionExpr", fn);
    return this.memberClosure(fn, scope, keyFunctionName(key));
  }

  /**
   * A computed object-literal key. Relaxed code admits a Symbol, except a refused well-known one
   * (`REFUSED_WELL_KNOWN_SYMBOLS`).
   */
  private literalKey(raw: unknown, prop: NormNode): PropertyKey {
    const key = toPropertyKey(raw, prop, this.relaxed !== undefined);
    refuseWellKnownKey(key, prop);
    return key;
  }

  private refuseObjectMethods(node: NormNodeOf<"ObjectLit">): void {
    // Strict mode: a method has native receiver/HomeObject and constructibility
    // semantics, not ordinary FunctionExpr semantics. Refuse before any sibling
    // value or computed key executes, in both synchronous and resumable evaluation.
    const count = ObjectLit.propertyCount(node);
    for (let i = 0; i < count; i++) {
      const property = ObjectLit.property(node, i);
      if (MethodProp.is(property) || ComputedMethodProp.is(property)) {
        err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "object methods require a compiled module vehicle",
          property,
        );
      }
    }
  }

  /**
   * The function flavor: Arrow's async marker, FunctionExpr's flavor, and FuncDecl's atom after
   * its name, which is the tier marker for a `"use server"` function (as `closureFor` reads it).
   */
  private functionFlavor(
    node: NormNodeOf<"FuncDecl" | "FunctionExpr" | "Arrow">,
  ): string | undefined {
    if (node.kind === "Arrow") return Arrow.async(node) ? ASYNC_ATOM : undefined;
    if (node.kind === "FunctionExpr") return FunctionExpr.flavor(node);
    return FuncDecl.serverTier(node) ? SERVER_TIER_ATOM : FuncDecl.flavor(node);
  }

  private refuseCompiledOnlyFunction(
    node: NormNodeOf<"FuncDecl" | "FunctionExpr" | "Arrow">,
  ): void {
    const flavor = this.functionFlavor(node);
    // Relaxed mode evaluates `async` functions and sync generators.
    const refused =
      flavor === ASYNC_GENERATOR_ATOM ||
      (this.relaxed === undefined && (flavor === ASYNC_ATOM || flavor === GENERATOR_ATOM));
    if (!refused) return;
    return err(
      "KST_INTERPRETER_EVALUATION_INVALID",
      `${flavor} function cannot be evaluated on the interpreted tier: async and generator ` +
        "forms run only on an admitted compiled module vehicle. Reaching this point means " +
        "admission routed a compiled-only function to the synchronous interpreter.",
      node,
    );
  }

  /**
   * Fragment is structural syntax for the compiled Solid vehicle. Keep this
   * separate from `evalElement`: an interpreted fragment must fail closed at
   * every value boundary, without being mistaken for an array or descriptor.
   */
  private refuseCompiledOnlyFragment(node: NormNode): never {
    return err(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "Fragment cannot be evaluated on the interpreted tier: it is a compiled-only JSX " +
        "representation for the compiled Solid vehicle. Reaching this point means admission " +
        "routed a Fragment to the synchronous interpreter.",
      node,
    );
  }

  // ── relaxed components and JSX (relaxed profile) ──────────────────

  /**
   * Relaxed mode: an admitted ComponentDecl (params plus Block) as a
   * closure over its Block. `invoke` binds the props argument.
   */
  makeComponentClosure(node: NormNode, scope: Scope, lifetime: ClosureLifetime): Closure {
    if (this.relaxed === undefined) {
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "ComponentDecl evaluates only in the relaxed profile",
        node,
      );
    }
    if (!ComponentDecl.is(node))
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `expected a ComponentDecl, got ${node.kind}`,
        node,
      );
    const closure = new Closure(
      [],
      ComponentDecl.body(node),
      scope,
      ComponentDecl.name(node),
      [],
      lifetime,
    );
    this.components.set(closure, ComponentDecl.params(node) ?? null);
    return closure;
  }

  private bindComponentProps(
    params: NormNode | null,
    props: unknown,
    scope: Scope,
    site: NormNode,
  ): void {
    if (params === null || ComponentPropsParam.is(params)) {
      if (params !== null) {
        scope.declare(ComponentPropsParam.local(params), this.retainForStorage(props), true, site);
      }
      const record: RelaxedProps = Object.freeze({ annotated: true, props });
      scope.declare(RELAXED_PROPS, record, false, site);
      return;
    }
    if (!ComponentParams.is(params))
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `unexpected component parameter ${params.kind}`,
        params,
      );
    // Destructured `{ p: local }`: native code reads each prop once, at entry.
    const snapshot = Object.create(null) as Record<string, unknown>;
    const count = ComponentParams.bindingCount(params);
    for (let i = 0; i < count; i++) {
      const key = ComponentParams.bindingProp(params, i);
      snapshot[key] = this.readProperty(props, key, site);
    }
    const record: RelaxedProps = Object.freeze({ annotated: false, props: snapshot });
    scope.declare(RELAXED_PROPS, record, false, site);
  }

  private relaxedProps(scope: Scope, node: NormNode): RelaxedProps {
    if (!scope.has(RELAXED_PROPS)) {
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "PropRead outside a relaxed component body",
        node,
      );
    }
    return scope.get(RELAXED_PROPS, node) as RelaxedProps;
  }

  private isTemplateRoot(root: string, scope: Scope): boolean {
    return scope.has(RELAXED_TEMPLATE_ROOT + root);
  }

  /** A `<For>` row binder is a lexical parameter; any other root is a component prop. */
  private propReadRoot(root: string, scope: Scope, node: NormNode): unknown {
    if (this.isTemplateRoot(root, scope)) return this.readStored(scope.get(root, node));
    return this.readProperty(this.relaxedProps(scope, node).props, root, node);
  }

  private evalPropRead(node: NormNodeOf<"PropRead">, scope: Scope): unknown {
    this.meter.charge("PropRead", node);
    let value = this.propReadRoot(PropRead.root(node), scope, node);
    const segmentCount = PropRead.pathSegmentCount(node);
    for (let i = 0; i < segmentCount; i++)
      value = this.readProperty(value, PropRead.pathSegment(node, i), node);
    return value;
  }

  /** Assignment target of a PropRead: the row binder itself, or the last path property. */
  private propReadWriteBase(
    node: NormNodeOf<"PropRead">,
    scope: Scope,
  ):
    | { readonly kind: "binding"; readonly name: string }
    | { readonly kind: "property"; readonly object: unknown; readonly key: string } {
    const root = PropRead.root(node);
    const segmentCount = PropRead.pathSegmentCount(node);
    if (segmentCount === 0) {
      if (this.isTemplateRoot(root, scope)) return { kind: "binding", name: root };
      return { kind: "property", object: this.relaxedProps(scope, node).props, key: root };
    }
    let object = this.propReadRoot(root, scope, node);
    for (let i = 0; i < segmentCount - 1; i++)
      object = this.readProperty(object, PropRead.pathSegment(node, i), node);
    return { kind: "property", object, key: PropRead.pathSegment(node, segmentCount - 1) };
  }

  /** Whether the authored spelling is a member read (`props.x`, `row.x`) or a bare local. */
  private propReadIsMember(node: NormNode, scope: Scope): boolean {
    if (!PropRead.is(node))
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `unexpected PropRead kind ${node.kind}`,
        node,
      );
    if (PropRead.pathSegmentCount(node) > 0) return true;
    if (this.isTemplateRoot(PropRead.root(node), scope)) return false;
    return this.relaxedProps(scope, node).annotated;
  }

  /**
   * One relaxed Element. `root` is false only for a direct Element child of an
   * intrinsic element (the compiler puts it in the parent's template).
   */
  private evalRelaxedElement(node: NormNodeOf<"Element">, scope: Scope, root: boolean): unknown {
    if (GUARD.active?.mode === "rerun") GUARD.active.escape("renders JSX");
    this.meter.charge("Element", node);
    const tag = Element.tag(node);
    const intrinsic = !isJsxComponentTag(tag);
    const component = intrinsic
      ? undefined
      : this.relaxedOutbound(this.resolveJsxTag(tag, node, scope), node);
    // Accessors read in place: no copy or slice per evaluation.
    const attrCount = Element.attrCount(node);
    const contentCount = Element.contentChildCount(node);
    const hasContent = contentCount > 0;
    const template = !intrinsic && platformSlotOf(tag, "children")?.kind === "template";
    const props: RelaxedJsxProp[] = [];
    const children: RelaxedJsxValue[] = [];
    // After a spread every attribute is a `spread` source, so nothing splits.
    let splitClassStyle = intrinsic;
    for (let index = 0; splitClassStyle && index < attrCount; index += 1) {
      if (Element.attr(node, index).kind === "SpreadAttr") splitClassStyle = false;
    }
    const inlinedStyle = { text: "" };
    for (let index = 0; index < attrCount; index += 1) {
      const attr = Element.attr(node, index);
      if (attr.kind === "Attr") {
        this.meter.charge("Attr", attr);
        const name = Attr.name(attr);
        const value = Attr.value(attr);
        if (name === "ref") {
          props.push(this.jsxRef(value, scope));
        } else if (splitClassStyle && (name === "class" || name === "style")) {
          this.jsxClassStyle(name, value, scope, props, inlinedStyle);
        } else if (!(hasContent && !intrinsic && name === "children")) {
          // A component's `children` attribute loses to content children, as compiled.
          props.push(
            Object.freeze({
              kind: "attr" as const,
              name,
              value: this.jsxValue(value, scope, intrinsic ? "attr" : "component", name),
            }),
          );
        }
      } else if (attr.kind === "SpreadAttr") {
        this.meter.charge("SpreadAttr", attr);
        props.push(
          Object.freeze({
            kind: "spread" as const,
            value: this.jsxValue(SpreadAttr.value(attr), scope, "spread"),
          }),
        );
      }
    }
    const ref = Element.ref(node);
    if (ref !== undefined) {
      this.meter.charge("RefWire", ref);
      props.push(this.jsxRef(RefWire.target(ref), scope));
    }
    for (let index = 0; index < contentCount; index += 1) {
      const child = Element.contentChild(node, index);
      switch (child.kind) {
        case "JsxText":
          this.meter.charge("JsxText", child);
          children.push(jsxStatic(JsxText.text(child), false, true));
          break;
        case "Element":
          if (intrinsic) {
            // Template content (or an eager `createComponent`) of this element.
            children.push(
              jsxStatic(
                this.relaxedOutbound(this.evalRelaxedElement(child, scope, false), child),
                false,
                false,
                true,
              ),
            );
          } else {
            children.push(this.jsxValue(child, scope, "component"));
          }
          break;
        case "Fragment":
          if (intrinsic) {
            // The compiler throws: fragments are top-level JSX only.
            return err(
              "KST_INTERPRETER_EVALUATION_INVALID",
              `a Fragment cannot be a child of intrinsic <${tag}>`,
              child,
            );
          }
          children.push(this.jsxValue(child, scope, "component"));
          break;
        default:
          if (template && child.kind === "Arrow") {
            const row = this.templateClosure(child, scope);
            if (this.attachmentHooks !== undefined) this.tagRowCallback(row, node, contentCount);
            children.push(jsxStatic(this.relaxedOutbound(row, child), false, false));
          } else if (
            !intrinsic &&
            (child.kind === "Arrow" || child.kind === "FunctionExpr") &&
            this.attachmentHooks !== undefined
          ) {
            // Any other function written as a component element's content (a `function`, or a
            // `For` imported under another name): the static value `jsxValue` gives a function,
            // created here so it is tagged with the element, whose roster row decides.
            const row = this.evalExpr(child, scope) as Closure;
            this.tagRowCallback(row, node, contentCount);
            children.push(jsxStatic(this.relaxedOutbound(row, child), false, false, false));
          } else {
            children.push(this.jsxValue(child, scope, intrinsic ? "element-child" : "component"));
          }
      }
    }
    if (inlinedStyle.text !== "") {
      // The compiler appends the inlined style after every other attribute.
      props.push(
        Object.freeze({
          kind: "attr" as const,
          name: "style",
          value: jsxStatic(inlinedStyle.text.replace(/;$/, ""), false, true),
        }),
      );
    }
    Object.freeze(props);
    Object.freeze(children);
    const jsx = this.relaxed!.profile.jsx;
    let result: unknown;
    const previousNode = this.hostCallNode;
    const previousScope = this.hostCallScope;
    this.hostCallNode = node;
    this.hostCallScope = scope;
    try {
      if (this.relaxed!.profile.occurrences === true) {
        const occurrence = relaxedSourceOccurrenceOf(node);
        result = !intrinsic
          ? jsx.component(component, props, children, occurrence)
          : this.attachmentHooks === undefined
            ? jsx.element(tag, props, children, root, occurrence)
            : jsx.element(tag, props, children, root, occurrence, this.elementScope(scope, node));
      } else {
        result = !intrinsic
          ? jsx.component(component, props, children)
          : this.attachmentHooks === undefined
            ? jsx.element(tag, props, children, root)
            : jsx.element(tag, props, children, root, undefined, this.elementScope(scope, node));
      }
    } catch (e) {
      this.hostThrow(e, node);
    } finally {
      this.hostCallNode = previousNode;
      this.hostCallScope = previousScope;
    }
    return this.liveIn(result);
  }

  private evalRelaxedFragment(node: NormNodeOf<"Fragment">, scope: Scope): unknown {
    if (GUARD.active?.mode === "rerun") GUARD.active.escape("renders JSX");
    this.meter.charge("Fragment", node);
    const children: RelaxedJsxValue[] = [];
    const contentCount = Fragment.contentChildCount(node);
    for (let i = 0; i < contentCount; i++) {
      const child = Fragment.contentChild(node, i);
      if (child.kind === "JsxText") {
        this.meter.charge("JsxText", child);
        children.push(jsxStatic(JsxText.text(child), false, true));
      } else if (child.kind === "Element" || child.kind === "Fragment") {
        // Fragment JSX children are built eagerly, each as its own template.
        children.push(
          jsxStatic(this.relaxedOutbound(this.evalExpr(child, scope), child), false, false, true),
        );
      } else {
        children.push(this.jsxValue(child, scope, "fragment-child"));
      }
    }
    Object.freeze(children);
    let result: unknown;
    try {
      result = this.relaxed!.profile.jsx.fragment(children);
    } catch (e) {
      this.hostThrow(e, node);
    }
    return this.liveIn(result);
  }

  /**
   * Intrinsic `class`/`style` on an element without spreads, preprocessed as
   * the installed compiler does (babel-plugin `transformAttributes`,
   * f0-donor-census.md §3.4):
   *  - a `style` string literal, and every plain `style={{…}}` member whose
   *    value is a string or number literal or confident to one, is inlined into
   *    one static `style` text the caller appends after every other attribute;
   *    `undefined`/`null` members are dropped;
   *  - an object with a spread member is never split
   *    (`relaxedJsxStyleObjectSplits`): its members left after inlining stay
   *    one whole-object `style`;
   *  - otherwise the other plain members of a `style` object become split
   *    members (`property: "style"`); computed members stay in one
   *    whole-object `style`. Where rc.9's split leaves other members in that object
   *    (`relaxedJsxStyleSplitIsExact`), program qualification refuses the
   *    order (`jsx-style-computed-order`) and this stays a defensive guard;
   *  - a `class` value `relaxedJsxClassSplit` accepts splits per key: a
   *    confident truthy key joins the static `class` text, a confident falsy
   *    one is dropped, and every other key is a split member
   *    (`property: "class"`). An empty key refuses (`jsx-class-empty-key`).
   * A split member is dynamic exactly when its value is (`isDynamic`); the
   * `class`/`style` confidence rule applies only to whole values. Any other
   * value is one whole attribute.
   */
  private jsxClassStyle(
    name: "class" | "style",
    value: NormNode,
    scope: Scope,
    props: RelaxedJsxProp[],
    inlinedStyle: { text: string },
  ): void {
    const whole = (expr: NormNode): void => {
      props.push(
        Object.freeze({
          kind: "attr" as const,
          name,
          value: this.jsxValue(expr, scope, "attr", name, true),
        }),
      );
    };
    const split = (key: string, expr: NormNode): void => {
      props.push(
        Object.freeze({
          kind: "attr" as const,
          name: key,
          value: this.jsxValue(expr, scope, "attr"),
          property: name,
        }),
      );
    };
    const evaluated = (expr: NormNode): unknown =>
      this.relaxedOutbound(this.evalExpr(expr, scope), expr);

    if (name === "style") {
      if (value.kind === "StrLit") {
        inlinedStyle.text += `${String(evaluated(value)).replace(/;$/, "")};`;
        return;
      }
      if (value.kind !== "ObjectLit") return whole(value);
      const kept: NormNode[] = [];
      const propertyCount = ObjectLit.propertyCount(value);
      for (let i = 0; i < propertyCount; i++) {
        const prop = ObjectLit.property(value, i);
        // Split kind: no MethodProp reaches here; a method in a `style` literal refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD
        // at normalization.
        if (!Prop.is(prop)) {
          kept.push(prop);
          continue;
        }
        const key = Prop.key(prop);
        const member = Prop.value(prop);
        if (
          member.kind === "NullLit" ||
          (member.kind === "Ident" && Ident.name(member) === "undefined")
        )
          continue;
        if (
          member.kind === "StrLit" ||
          member.kind === "NumLit" ||
          this.jsxConfident(member, scope)
        ) {
          const text = evaluated(member);
          if (typeof text === "string" || typeof text === "number") {
            inlinedStyle.text += `${key}:${text};`;
            continue;
          }
        }
        kept.push(prop);
      }
      if (!relaxedJsxStyleObjectSplits(value)) {
        return whole(kept.length === propertyCount ? value : { ...value, children: kept });
      }
      if (!relaxedJsxStyleSplitIsExact(kept)) {
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "this computed style member order is not supported by the relaxed profile",
          value,
        );
      }
      const residual = kept.filter((prop) => !Prop.is(prop));
      if (residual.length > 0) {
        whole(residual.length === propertyCount ? value : { ...value, children: residual });
      }
      for (const prop of kept) if (Prop.is(prop)) split(Prop.key(prop), Prop.value(prop));
      return;
    }

    const shape = relaxedJsxClassSplit(value);
    if (shape === undefined) return whole(value);
    const statics = shape.leading.map((literal) => String(evaluated(literal)));
    const members: [string, NormNode][] = [];
    const classPropertyCount = ObjectLit.propertyCount(shape.object);
    for (let i = 0; i < classPropertyCount; i++) {
      const prop = ObjectLit.property(shape.object, i);
      // `relaxedJsxClassSplit` admits an object of plain `Prop` members only.
      if (!Prop.is(prop))
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unexpected class member ${prop.kind}`,
          prop,
        );
      const key = Prop.key(prop);
      if (key === "") {
        // Program qualification refuses this first (`jsx-class-empty-key`).
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          "an empty class key is not supported by the relaxed profile",
          prop,
        );
      }
      const member = Prop.value(prop);
      if (!this.jsxConfident(member, scope)) members.push([key, member]);
      else if (evaluated(member)) statics.push(key);
    }
    if (statics.length > 0) {
      props.push(
        Object.freeze({
          kind: "attr" as const,
          name: "class",
          value: jsxStatic(statics.join(" "), false, true),
        }),
      );
    }
    for (const [key, member] of members) split(key, member);
  }

  /** A component tag resolves lexically; a member tag (`Ctx.Provider`) reads its path. */
  private resolveJsxTag(tag: string, node: NormNode, scope: Scope): unknown {
    const [head, ...path] = tag.split(".") as [string, ...string[]];
    let value = this.readStored(scope.get(head, node));
    if (isInvocationBinding(value))
      value = this.resolveInvocationBinding(value, node, this.runState);
    for (const segment of path) value = this.readProperty(value, segment, node);
    return value;
  }

  /**
   * Attachment hooks: an invocation of a tagged closure (a component's, or a `For` row
   * callback's) maps its invocation scope to the host's answer (`RelaxedAttachmentHooks`).
   */
  private registerAttachmentHost(closure: Closure, endowed: Scope): void {
    const row = this.rowTags.get(closure);
    if (row !== undefined)
      this.scopeHosts.set(endowed, this.attachmentHooks!.row(row.occurrence, row.single));
    else if (this.components.has(closure))
      this.scopeHosts.set(endowed, this.attachmentHooks!.component(closure));
  }

  /** Attachment hooks: tag a function written as component `element`'s content with it. */
  private tagRowCallback(
    closure: Closure,
    element: NormNodeOf<"Element">,
    contentCount: number,
  ): void {
    let functions = 0;
    for (let index = 0; index < contentCount; index += 1) {
      const kind = Element.contentChild(element, index).kind;
      if (kind === "Arrow" || kind === "FunctionExpr") functions += 1;
    }
    this.rowTags.set(closure, {
      occurrence: relaxedSourceOccurrenceOf(element),
      single: functions === 1,
    });
  }

  /** A `<For>` row callback: its parameters are PropRead roots in its body. */
  private templateClosure(arrow: NormNodeOf<"Arrow">, scope: Scope): Closure {
    this.refuseCompiledOnlyFunction(arrow);
    this.meter.charge("Arrow", arrow);
    const env = scope.child();
    for (const name of paramListBindingNames(Arrow.params(arrow))) {
      env.declare(RELAXED_TEMPLATE_ROOT + name, true, false, arrow);
    }
    return this.makeClosure(arrow, env);
  }

  /**
   * Classify one JSX position with the installed compiler's rules
   * (f0-donor-census.md §3.4). Dynamic positions defer to `read`; static ones
   * evaluate once now.
   */
  private jsxValue(
    expr: NormNode,
    scope: Scope,
    position: RelaxedJsxPosition,
    attrName?: string,
    /**
     * A whole intrinsic `class`/`style` value on an element without spreads (`jsxClassStyle`):
     * it compiles to an effect unless the value is a constant the compiler folds
     * (`dom/element.ts`: `!evaluate().confident`). Beside a spread every attribute joins the
     * `spread` object by `isDynamic` alone.
     */
    classOrStyle = false,
  ): RelaxedJsxValue {
    const checkTags = position === "component";
    const dynamic =
      this.relaxed!.profile.controls?.staticReactiveReads !== true &&
      (this.jsxIsDynamic(expr, scope, checkTags) ||
        (classOrStyle && !this.jsxConfident(expr, scope)));
    if (!dynamic) {
      const value = this.relaxedOutbound(this.evalExpr(expr, scope), expr);
      return jsxStatic(
        value,
        position === "element-child" && isFunctionShapedHole(expr),
        this.jsxBaked(expr, value, position, attrName, scope),
        isJsxNode(expr),
      );
    }
    const shape =
      position === "attr" || position === "spread"
        ? undefined
        : this.jsxConditionShape(expr, scope);
    const condition = shape === undefined ? undefined : this.jsxCondition(shape, scope);
    // The compiler decides `scope()` after the condition transform.
    const scoped =
      position === "element-child" &&
      (shape === undefined
        ? this.jsxCanReturnHydratableChild(expr, scope)
        : this.jsxConditionHydratable(shape, scope));
    const lifetime = this.mintLifetime();
    return Object.freeze({
      kind: "dynamic" as const,
      read: () => this.relaxedRead(expr, scope, lifetime),
      scoped,
      ...(checkTags && (expr.kind === "Element" || expr.kind === "Fragment")
        ? { jsx: true as const }
        : {}),
      ...(condition === undefined ? {} : { condition }),
    });
  }

  /**
   * Whether the compiler bakes this static position into the template:
   *  - element child: `evaluate()` confident to a truthy string or number
   *    (`getStaticExpression`, folded into template text);
   *  - intrinsic attribute other than `prop:*`: confident to a string, number
   *    or boolean (`evaluate().value`, then a literal attribute).
   * An object or array value is never baked whole: `jsxClassStyle` inlines
   * and splits intrinsic `style`/`class` literals before this runs.
   */
  private jsxBaked(
    expr: NormNode,
    value: unknown,
    position: RelaxedJsxPosition,
    attrName: string | undefined,
    scope: Scope,
  ): boolean {
    if (position === "element-child") {
      // `getStaticExpression` bakes only a truthy value: `{0}` and `{""}` are inserted.
      return (
        this.jsxConfident(expr, scope) &&
        (typeof value === "string" || typeof value === "number") &&
        !!value
      );
    }
    if (position !== "attr" || attrName === undefined || attrName.startsWith("prop:")) return false;
    // Objects and arrays never bake whole: `jsxClassStyle` inlines a `style`
    // literal's confident members itself.
    if (expr.kind === "ObjectLit" || expr.kind === "ArrayLit") return false;
    return (
      this.jsxConfident(expr, scope) &&
      (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    );
  }

  /**
   * Babel `path.evaluate().confident` over NF: literals; templates, unary,
   * binary (not `in`/`instanceof`), logical and conditional operators, arrays
   * and object literals whose parts are confident; `undefined`/`NaN`/
   * `Infinity` when not shadowed; and an identifier bound by a `const`
   * declaration whose initializer is itself confident. A never-reassigned
   * `let`/`var` (confident to Babel) and a reference before its `const`
   * declaration ends (a Babel deopt) are not modelled here: program
   * qualification refuses both positions (`jsx-confidence.ts`).
   */
  private jsxConfident(node: NormNode, scope: Scope, depth = 0): boolean {
    if (depth > 32) return false;
    // Object members. Split kind: a method (MethodProp, ComputedMethodProp) is never confident.
    if (Prop.is(node)) return this.jsxConfident(Prop.value(node), scope, depth + 1);
    if (ComputedProp.is(node)) {
      return (
        this.jsxConfident(ComputedProp.key(node), scope, depth + 1) &&
        this.jsxConfident(ComputedProp.value(node), scope, depth + 1)
      );
    }
    switch (node.kind) {
      case "StrLit":
      case "NumLit":
      case "BoolLit":
      case "NullLit":
        return true;
      case "Ident":
        return this.jsxConfidentIdent(Ident.name(node), scope, depth);
      case "Binary":
        if (Binary.op(node) === "in" || Binary.op(node) === "instanceof") return false;
        return this.jsxConfidentChildren(node, scope, depth);
      case "TemplateLit":
      case "Unary":
      case "Logical":
      case "Cond":
      case "ArrayLit":
      case "ObjectLit":
        return this.jsxConfidentChildren(node, scope, depth);
      default:
        return false;
    }
  }

  /** Every runtime child of an operator or literal container is confident. */
  private jsxConfidentChildren(node: NormNode, scope: Scope, depth: number): boolean {
    const count = childCount(node);
    for (let i = 0; i < count; i++) {
      if (isRuntimeChild(node, i) && !this.jsxConfident(childAt(node, i), scope, depth + 1))
        return false;
    }
    return true;
  }

  /**
   * The initializer is judged in its declaring scope, as Babel's `resolve()`
   * evaluates the declarator's own `init` path: a name the initializer reads
   * resolves there, not to a shadow at the use site.
   */
  private jsxConfidentIdent(name: string, scope: Scope, depth: number): boolean {
    const declaration = scope.declarationOf(name);
    if (declaration === undefined) {
      // Unshadowed globals Babel knows; stdlib bindings carry no declaration.
      return (
        (name === "undefined" || name === "NaN" || name === "Infinity") &&
        scope.isMutable(name) === false
      );
    }
    if (declaration.kind !== "VarDecl" || VarDecl.declKind(declaration) !== "const") return false;
    const target = VarDecl.target(declaration);
    const initializer = VarDecl.init(declaration);
    return (
      target.kind === "Ident" &&
      Ident.name(target) === name &&
      initializer !== undefined &&
      this.jsxConfident(initializer, scope.declaringScope(name) ?? scope, depth + 1)
    );
  }

  /**
   * Babel `isDynamic`; the pure classifier is shared with program qualification. A namespace
   * import is answered at `scope` each time, not cached per node: decoded NF shares equal
   * subtrees, so one `ns.x` node can sit where `ns` is the import and where a local shadows it.
   */
  private jsxIsDynamic(node: NormNode, scope: Scope, checkTags: boolean): boolean {
    return relaxedJsxIsDynamic(
      node,
      checkTags,
      (read) => this.propReadIsMember(read, scope),
      (name) => scope.isNamespaceImport(name),
    );
  }

  /** Babel `canReturnHydratableChild`: the element-child `scope()` predicate. */
  private jsxCanReturnHydratableChild(node: NormNode, scope: Scope): boolean {
    // Split kind: `x as T` and `x!` (`NonNull`) by guard, before the kind switch.
    const operand = assertionOperand(node);
    if (operand !== undefined) return this.jsxCanReturnHydratableChild(operand, scope);
    switch (node.kind) {
      case "Element":
      case "Fragment":
      // Split kind: CollectionDecl cannot reach here (a top-level declaration, never a JSX value).
      case "Call":
      case "Arrow":
      case "FunctionExpr":
        return true;
      case "Member":
        return Member.name(node) === "children";
      case "OptionalChain": {
        const last = OptionalChain.segment(node, OptionalChain.segmentCount(node) - 1);
        return last.kind === "ChainMember" && ChainMember.name(last) === "children";
      }
      case "PropRead": {
        const segmentCount = PropRead.pathSegmentCount(node);
        return (
          this.propReadIsMember(node, scope) &&
          (segmentCount === 0
            ? PropRead.root(node)
            : PropRead.pathSegment(node, segmentCount - 1)) === "children"
        );
      }
      case "Cond":
        return (
          this.jsxCanReturnHydratableChild(Cond.consequent(node), scope) ||
          this.jsxCanReturnHydratableChild(Cond.alternate(node), scope)
        );
      case "Logical":
        return this.jsxCanReturnHydratableChild(Logical.right(node), scope);
      default:
        return false;
    }
  }

  /**
   * Babel `transformCondition` (`wrapConditionals`): the condition is memoized
   * only for a dynamic test with a dynamic (tag-checked) branch. A branch that
   * memoizes is a nested condition the host builds inline; the one shape whose
   * compiled form the evaluator does not reproduce (`&&` under `||`) refuses.
   */
  private jsxConditionShape(expr: NormNode, scope: Scope): RelaxedJsxMemoCondition | undefined {
    const shape = relaxedJsxCondition(
      expr,
      (node) => this.propReadIsMember(node, scope),
      (name) => scope.isNamespaceImport(name),
    );
    if (shape === undefined) return undefined;
    // Program qualification refuses these shapes statically; this stays defensive.
    if (shape.kind === "refused")
      return err("KST_INTERPRETER_EVALUATION_INVALID", shape.detail, shape.node);
    return shape;
  }

  /** The host's condition parts for `shape`, a nested branch as a nested condition. */
  private jsxCondition(shape: RelaxedJsxMemoCondition, scope: Scope): RelaxedJsxCondition {
    const lifetime = this.mintLifetime();
    const part = (branch: NormNode | RelaxedJsxMemoCondition): RelaxedJsxConditionBranch => {
      if (branch.kind === "memo") return convert(branch);
      return (): unknown => this.relaxedRead(branch, scope, lifetime);
    };
    const convert = (memo: RelaxedJsxMemoCondition): RelaxedJsxCondition => {
      const whenFalse = memo.whenFalse;
      return Object.freeze({
        test: (): unknown => this.relaxedRead(memo.test, scope, lifetime),
        whenTrue: part(memo.whenTrue),
        whenFalse: whenFalse === false ? (): unknown => false : part(whenFalse),
      });
    };
    return convert(shape);
  }

  /**
   * Babel `canReturnHydratableChild` over the condition-transformed tree: a memoized
   * non-boolean `a && b` has become `c() ? b : a`, and so has each nested one.
   */
  private jsxConditionHydratable(
    branch: NormNode | RelaxedJsxMemoCondition | false,
    scope: Scope,
  ): boolean {
    if (branch === false) return false;
    if (branch.kind !== "memo") return this.jsxCanReturnHydratableChild(branch, scope);
    return (
      this.jsxConditionHydratable(branch.whenTrue, scope) ||
      this.jsxConditionHydratable(branch.whenFalse, scope)
    );
  }

  /**
   * Compiled `ref`: a function/array value is applied; otherwise an assignable
   * expression receives the element. Other ref shapes refuse.
   */
  private jsxRef(expr: NormNode, scope: Scope): RelaxedJsxProp {
    let assignable: boolean;
    switch (expr.kind) {
      case "Ident":
        assignable = scope.isMutable(Ident.name(expr)) === true;
        break;
      case "Member":
      case "Index":
      case "PropRead":
        assignable = true;
        break;
      case "Arrow":
      case "FunctionExpr":
      case "ArrayLit":
      // Split kind: CollectionDecl cannot reach here (a top-level declaration, never a ref value).
      case "Call":
        assignable = false;
        break;
      default:
        return err(
          "KST_INTERPRETER_EVALUATION_INVALID",
          `unsupported ref expression ${expr.kind} in the relaxed profile`,
          expr,
        );
    }
    const value = jsxStatic(this.relaxedOutbound(this.evalExpr(expr, scope), expr), false, false);
    if (!assignable) return Object.freeze({ kind: "ref" as const, value });
    const lifetime = this.mintLifetime();
    return Object.freeze({
      kind: "ref" as const,
      value,
      assign: (element: unknown): void => {
        this.relaxedEntry(
          expr,
          () => {
            this.evalWriteTarget(expr, expr, scope, () => written(this.liveIn(element)));
            return undefined;
          },
          lifetime,
        );
      },
    });
  }

  /** A reactive read the evaluator minted: one fresh `enter` per call. */
  private relaxedRead(node: NormNode, scope: Scope, lifetime: ClosureLifetime): unknown {
    return this.relaxedEntry(node, () => this.evalExpr(node, scope), lifetime, scope);
  }

  /**
   * Attachment hooks: the scope one intrinsic element's JSX evaluates in, with its lexical host:
   * the answer of the nearest tagged invocation scope up its chain.
   */
  private elementScope(scope: Scope, node: NormNode): RelaxedElementScope {
    const host = scope.resolveLocal((at) => this.scopeHosts.get(at));
    return new CapturedElementScope(
      host,
      scope,
      node,
      this,
      this.mintLifetime(),
    ) as unknown as RelaxedElementScope;
  }

  /**
   * Relaxed mode: an attachment accessor over a scope this interpreter captured for an element.
   * A property read resolves an authored name declaration-locally, innermost first (block,
   * function, then component scope; module bindings, imports and the ambient table are outside
   * it), and returns the value crossed outbound under a fresh `enter` of this instance: a closure
   * crosses as its exposed host function and keeps the lifetime of the run that created it, so a
   * call after that run or the instance retired refuses KST_INTERPRETER_EVALUATION_INVALID. A binding in its temporal dead
   * zone throws as native code does. A destructured prop (`{ title: local }`) reads its entry of
   * the component's props snapshot: no `local` cell exists, and an outer binding of that name is
   * never read. Only an admitted `let` takes a write; any other write fails as a write to a
   * getter-only property does, and a write once the run that evaluated the element (or the
   * instance) retired refuses KST_INTERPRETER_EVALUATION_INVALID, unless a revert retired it and its
   * component is still current. An unresolved name reads `undefined`.
   */
  attachmentAccessor(captured: unknown): object {
    const relaxed = this.relaxed;
    const opened = relaxed === undefined ? undefined : CapturedElementScope.open(captured, this);
    if (relaxed === undefined || opened === undefined)
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "not an element scope this interpreter captured",
      );
    const { scope, node, lifetime } = opened;
    const resolve = (key: string | symbol): AccessorBinding | undefined =>
      typeof key !== "string" || key.startsWith("%")
        ? undefined
        : scope.resolveLocal((at) => this.accessorBinding(at, key, node));
    const enter = <T>(run: () => T): T => this.relaxedEntry(node, run, relaxed.lifetime) as T;
    return new Proxy(Object.create(null) as object, {
      get: (_target, key) => {
        const binding = resolve(key);
        return binding === undefined ? undefined : enter(binding.read);
      },
      set: (_target, key, value) => {
        const write = resolve(key)?.write;
        if (write === undefined) return false;
        enter(() => {
          // A run a revert retired writes on while its component is current (`releasedIn`).
          if (!lifetime.active && this.releasedIn(lifetime, scope) === undefined)
            throw retired(lifetime, node);
          write(value);
          return undefined;
        });
        return true;
      },
      has: (_target, key) => resolve(key) !== undefined,
      defineProperty: () => false,
      deleteProperty: () => false,
    });
  }

  /** The binding `name` names at `scope` itself, for {@link attachmentAccessor}. */
  private accessorBinding(scope: Scope, name: string, node: NormNode): AccessorBinding | undefined {
    const cell = scope.ownCell(name);
    if (cell !== undefined) {
      const declaration = scope.ownDeclaration(name);
      const read = (): unknown => {
        const value = this.readStored(cell.read(node));
        return isInvocationBinding(value) && this.runState.frame !== undefined
          ? this.resolveInvocationBinding(value, node, this.runState)
          : value;
      };
      return {
        read,
        write:
          declaration?.kind === "VarDecl" && VarDecl.declKind(declaration) === "let"
            ? (value) => cell.write(this.retainForStorage(this.liveIn(value)), node)
            : undefined,
      };
    }
    // A destructured component parameter: the local reads its props snapshot entry.
    const propsCell = scope.ownCell(RELAXED_PROPS);
    if (propsCell === undefined) return undefined;
    const record = propsCell.read(node) as RelaxedProps;
    if (record.annotated) return undefined;
    const closure = this.lexicalClosureOf(scope);
    const params = closure === undefined ? undefined : this.components.get(closure);
    if (params === undefined || params === null || !ComponentParams.is(params)) return undefined;
    const count = ComponentParams.bindingCount(params);
    for (let i = 0; i < count; i++) {
      if (ComponentParams.bindingLocal(params, i) !== name) continue;
      const key = ComponentParams.bindingProp(params, i);
      const snapshot = record.props as Readonly<Record<string, unknown>>;
      return { read: () => snapshot[key], write: undefined };
    }
    return undefined;
  }

  /**
   * The lifetime an entry the evaluator mints now is bound to: the current
   * run's, which is a program component run's when the host supplied one.
   */
  private mintLifetime(): ClosureLifetime {
    return this.runState.lifetime ?? this.relaxed!.lifetime;
  }

  /**
   * Relaxed mode: the lifetime `closure` runs under although `lifetime`, which it was created or
   * suspended under, ended; undefined when it stays retired. A run whose update reverted
   * (`reverted`) retires only that update's code: a closure whose module-level function (the one
   * whose invocation lexically encloses it, or itself) the running revision still runs, with that
   * function's lifetime active, runs under that lifetime. Shared module code that a reverted
   * preview's component called thus finishes. Called only once a check found `lifetime` inactive.
   */
  released(lifetime: ClosureLifetime, closure: Closure): ClosureLifetime | undefined {
    return this.releasedIn(lifetime, closureSlots(closure).env, closure);
  }

  /**
   * `released` for code at `scope`: its module-level function is the one whose invocation
   * lexically encloses `scope`, else `self`. An entry the evaluator minted (a JSX read) has no
   * closure of its own and is judged by its scope.
   */
  private releasedIn(
    lifetime: ClosureLifetime,
    scope: Scope,
    self?: Closure,
  ): ClosureLifetime | undefined {
    const relaxed = this.relaxed;
    if (lifetime.reverted !== true || relaxed === undefined || !relaxed.lifetime.active)
      return undefined;
    const declaration = this.lexicalClosureOf(scope) ?? self;
    if (declaration === undefined || this.currentClosure(declaration) !== declaration)
      return undefined;
    const own = closureSlots(declaration).lifetime ?? relaxed.lifetime;
    return own.active ? own : undefined;
  }

  /**
   * The lifetime a suspended body resumes under once a check found it superseded: a body a
   * reverted update's run suspended resumes when the running revision still runs its code
   * (`released`), under that code's lifetime; undefined refuses.
   */
  private resumedLifetime(
    owner: AsyncOwner,
    own: ClosureLifetime | undefined,
    lifetime: ClosureLifetime,
  ): ClosureLifetime | undefined {
    if (this.currentClosure(owner.closure) !== owner.closure) return undefined;
    if (own !== undefined && !own.active && this.released(own, owner.closure) === undefined)
      return undefined;
    return lifetime.active ? lifetime : this.released(lifetime, owner.closure);
  }

  /**
   * One host-to-interpreted entry minted by the evaluator:
   * a fresh frame and meter from `enter`, retired with the instance or
   * with the run that minted it (`minted`), and the relaxed exception rule
   * at its boundary. `scope`: where the entry's code sits. A run a revert retired lets it run on
   * when the running revision still runs that code (`releasedIn`), as a closure of that run does.
   */
  private relaxedEntry(
    node: NormNode,
    run: () => unknown,
    minted: ClosureLifetime,
    scope?: Scope,
  ): unknown {
    const relaxed = this.relaxed!;
    if (!relaxed.lifetime.active) throw retired(relaxed.lifetime, node);
    const lifetime = minted.active
      ? minted
      : ((scope === undefined ? undefined : this.releasedIn(minted, scope)) ??
        throwRetired(minted, node));
    return relaxed.profile.enter((frame) => {
      this.enterEntryDepth(node);
      try {
        if (!lifetime.active) throw retired(lifetime, node);
        checkCancellation(frame.cancelled, "interpreter invocation cancelled", node);
        const state = this.createRunState(
          frame.meter,
          { alloc: frame.alloc, nowMs: frame.nowMs },
          frame,
          (closure, form) => relaxed.exposeClosure(closure, frame, form),
          lifetime,
        );
        this.runStack.push(state);
        try {
          return this.relaxedOutbound(run(), node);
        } catch (e) {
          this.rethrowBoundary(this.stackAbort(e, node), node);
        } finally {
          this.leaveRunState(state);
        }
      } finally {
        this.leaveEntryDepth();
      }
    });
  }

  // ── property access ───────────────────────────────────────────────────────

  private readProperty(obj: unknown, key: string, node: NormNode): unknown {
    if (isInvocationBinding(obj)) {
      return this.readProperty(this.resolveInvocationBinding(obj, node, this.runState), key, node);
    }
    this.guardReadKey(obj, key);
    this.assertReadableValue(obj, node);
    if (BLOCKED_KEYS.has(key)) return this.blockedKeyRead(obj, key, obj, node);
    if (obj === null || obj === undefined) {
      this.raise(
        "TypeError",
        `Cannot read properties of ${String(obj)} (reading '${key}')`,
        `cannot read property ${key} of ${describeRuntimeValue(obj)}`,
        node,
      );
    }
    if (typeof obj === "object" && obj !== null) this.readClosedRecordKey(obj, key, node);
    if (this.isLive(obj)) {
      return this.isClassHolder(obj as object)
        ? this.getMember(obj as object, key, obj, node)
        : this.readLive(obj as object, key, node);
    }
    // An interpreter-owned array: none of the branches below between here and the record arm
    // answers one, so it skips their identity lookups.
    if (typeof obj === "object") {
      const member = this.readArrayMember(obj as object, key, node);
      if (member !== NOT_AN_ARRAY) return member;
    }
    if (typeof obj === "string") {
      if (key === "length") return obj.length;
      if ((this.relaxed === undefined ? STRING_METHODS : RELAXED_STRING_METHODS).has(key))
        return new MethodRef(obj, key);
      const idx = asIndex(key);
      return idx !== undefined ? obj[idx] : missingMember("string", key, node);
    }
    if (typeof obj === "number") {
      return (this.relaxed === undefined ? NUMBER_METHODS : RELAXED_NUMBER_METHODS).has(key)
        ? new MethodRef(obj, key)
        : missingMember("number", key, node);
    }
    if (typeof obj === "boolean") return missingMember("boolean", key, node);
    if (typeof obj === "symbol") {
      if (this.relaxed !== undefined) return this.readSymbolMember(obj, key, node);
      // Strict code has no Symbol members; a host-originated Symbol reaches it as data.
      if (key in Symbol.prototype)
        err(
          "KST_INTERPRETED_FORM_UNSUPPORTED",
          `Symbol.prototype.${key} is not available on the interpreted tier`,
          node,
        );
      return undefined;
    }
    if (obj === AUTHORED_DATE) {
      if (DATE_STATICS.has(key)) return new MethodRef(obj, key);
      err("KST_INTERPRETED_FORM_UNSUPPORTED", `no method ${key} in DATE_STATICS`, node);
    }
    if (isAuthoredDateInstance(obj)) {
      if (DATE_METHODS.has(key)) return new MethodRef(obj, key);
      err("KST_INTERPRETED_FORM_UNSUPPORTED", `no method ${key} in DATE_METHODS`, node);
    }
    if (isAuthoredSetInstance(obj)) {
      if (key === "size") return authoredSetSize(obj);
      if (SET_METHODS.has(key)) return this.propagate(obj, new MethodRef(obj, key));
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `no method ${key} in SET_METHODS; iterate with for…of`,
        node,
      );
    }
    if (isAuthoredMapInstance(obj)) {
      if (key === "size") return authoredMapSize(obj);
      if (MAP_METHODS.has(key)) return this.propagate(obj, new MethodRef(obj, key));
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `no method ${key} in MAP_METHODS; iterate with for…of`,
        node,
      );
    }
    if (obj === AUTHORED_STRING && (key === "fromCharCode" || key === "fromCodePoint")) {
      return AUTHORED_STRING[key];
    }
    if (typeof obj === "function" && (key === "name" || key === "length")) {
      // A host function's native `name` / `length` (#1012): an import adapter
      // or outbound handle reads as the function it stands for, a stdlib
      // function as its native counterpart.
      const target = this.hostComparand(obj, node);
      if (typeof target === "function") {
        const reference = stdlibNativeReference(target);
        const read = this.native(node, () => Object.getOwnPropertyDescriptor(reference, key));
        const own = read !== undefined && "value" in read ? read.value : undefined;
        return typeof own === "string" || typeof own === "number" ? own : undefined;
      }
    }
    // Every record and array read passes here: one identity lookup pair, not two.
    const interpretedFunction = isClosure(obj) || isMethodRef(obj);
    if (interpretedFunction && (key === "name" || key === "length")) {
      return this.interpretedFunctionProperty(obj, key, node);
    }
    if (this.relaxed !== undefined && CLOSURE_METHODS.has(key)) {
      if (isClosure(obj)) return new MethodRef(obj, key);
      if (
        isMethodRef(obj) ||
        (typeof obj === "function" &&
          STDLIB_ARG_SPEC.has(obj) &&
          CONSTRUCTOR_ROSTER.get(obj) === undefined)
      ) {
        return this.propagate(obj, new MethodRef(obj, key));
      }
    }
    if (interpretedFunction) return missingMember("function", key, node);
    if (typeof obj === "function") {
      // Functions expose nothing else; `String` and `Error` are stdlib namespaces.
      return missingMember(stdlibNamespaceKind(obj) ?? "function", key, node);
    }
    try {
      const rec = obj as Record<string, unknown>;
      // Own-only: no prototype walk.
      if (Object.hasOwn(rec, key)) return this.readObjectEdge(obj, key, rec[key]);
      if (rebuiltCopyPrototypeMembers(rec)?.has(key)) {
        err(
          "KST_INTERPRETED_FORM_UNSUPPORTED",
          `${key} is a prototype member of a host object copied into strict code; strict crossings copy own data only`,
          node,
        );
      }
      if (key === "stack") this.refuseErrorRecordStack(rec, node);
      const namespace = stdlibNamespaceKind(rec);
      if (
        this.relaxed !== undefined &&
        namespace === undefined &&
        RELAXED_NATIVE_MEMBERS.object.has(key) &&
        !isAuthoredErrorInstance(rec) &&
        !isBindingError(rec)
      ) {
        return new MethodRef(rec, key);
      }
      return missingMember(namespace ?? "object", key, node);
    } catch (e) {
      if (
        isInterpretedException(e) ||
        isInterpError(e) ||
        isHostDiagnostic(e) ||
        isInterpreterHostAbort(e)
      )
        throw e;
      return this.uncodedHostThrow(e, node);
    }
  }

  /** `readProperty` on a non-live array; {@link NOT_AN_ARRAY} for any other object. */
  private readArrayMember(obj: object, key: string, node: NormNode): unknown {
    try {
      if (!Array.isArray(obj)) return NOT_AN_ARRAY;
      if (key === "length") return obj.length;
      const idx = asIndex(key);
      if (idx !== undefined) return this.readObjectEdge(obj, String(idx), obj[idx]);
      // A method extracted from a tainted array carries the array's authority
      // (`log.push` where `log` is a capability array): the MethodRef is tainted.
      if (ARRAY_HIGHER_ORDER.has(key) || ARRAY_METHODS.has(key)) {
        return this.propagate(obj, new MethodRef(obj, key));
      }
      if (Object.hasOwn(obj, key)) return this.readObjectEdge(obj, key, (obj as never)[key]);
      return this.relaxed !== undefined && RELAXED_NATIVE_MEMBERS.array.has(key)
        ? new MethodRef(obj, key)
        : missingMember("array", key, node);
    } catch (e) {
      if (
        isInterpretedException(e) ||
        isInterpError(e) ||
        isHostDiagnostic(e) ||
        isInterpreterHostAbort(e)
      )
        throw e;
      return this.uncodedHostThrow(e, node);
    }
  }

  /**
   * The server's narrowed `process` and `globalThis` records are closed: a key
   * the narrowing removed (`process.getBuiltinModule`) is a policy refusal,
   * not `undefined`. Their own keys read as usual.
   */
  private readClosedRecordKey(obj: object, key: PropertyKey, node: NormNode): void {
    const name = this.closedAmbientRecords.get(obj);
    if (name !== undefined && !Object.hasOwn(obj, key))
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `${name}${typeof key === "symbol" ? `[${keyText(key)}]` : `.${key}`} is not bound on the program server`,
        node,
      );
  }

  /**
   * Relaxed live reference: ordinary `[[Get]]` with the prototype chain,
   * getters and proxy traps, and the live object as receiver. What it reads
   * is live too.
   */
  private readLive(obj: object, key: PropertyKey, node: NormNode): unknown {
    if (typeof key === "string" && REGEXP_LEGACY_STATICS.has(key))
      this.refuseRegExpLegacyStatic(obj, key, node);
    let value: unknown;
    try {
      value = Reflect.get(obj, key);
    } catch (e) {
      this.hostThrow(e, node);
    }
    return this.liveIn(value);
  }

  /** KST_INTERPRETED_FORM_UNSUPPORTED when the realm's `RegExp` is `holder` or on its prototype chain. */
  private refuseRegExpLegacyStatic(holder: object, key: string, node: NormNode): void {
    let current: object | null = holder;
    try {
      while (current !== null && current !== REALM_REGEXP)
        current = Object.getPrototypeOf(current) as object | null;
    } catch (e) {
      this.hostThrow(e, node);
    }
    if (current === null) return;
    err(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      `RegExp.${key} is a legacy static holding the realm's last match; read the match result instead`,
      node,
    );
  }

  /**
   * The ECMAScript iteration protocol over a live value, stepped one item at a
   * time so fuel is charged per item and an early exit can close it. A value
   * with no `@@iterator` throws the native TypeError, catchable by identity.
   */
  private liveIterator(
    value: object,
    node: NormNode,
  ): {
    readonly next: () => { readonly done: boolean; readonly value: unknown };
    /** IteratorClose. An abrupt (throw) completion suppresses `return()`'s own throw. */
    readonly close: (abrupt: boolean) => void;
  } {
    let iterator!: object;
    let nextMethod: unknown;
    const guard = GUARD.active;
    if (guard !== undefined) {
      this.guardIteration(guard, value);
      // Only a collection restarts; any other iterable (a package's iterator) may be consumed.
      if (!restartsIteration(value)) guard.object(value, undefined);
    }
    try {
      const method = Reflect.get(value, Symbol.iterator);
      if (typeof method !== "function") throw new TypeError("object is not iterable");
      const made: unknown = Reflect.apply(method, value, []);
      if (made === null || (typeof made !== "object" && typeof made !== "function")) {
        throw new TypeError("Result of the Symbol.iterator method is not an object");
      }
      iterator = made;
      nextMethod = Reflect.get(iterator, "next");
    } catch (e) {
      this.hostThrow(e, node);
    }
    let done = false;
    return {
      next: () => {
        try {
          if (typeof nextMethod !== "function")
            throw new TypeError("iterator.next is not a function");
          const result: unknown = Reflect.apply(nextMethod, iterator, []);
          if (result === null || (typeof result !== "object" && typeof result !== "function")) {
            throw new TypeError("Iterator result is not an object");
          }
          if (Reflect.get(result, "done")) {
            done = true;
            return { done: true, value: undefined };
          }
          return { done: false, value: this.liveIn(Reflect.get(result, "value")) };
        } catch (e) {
          done = true;
          this.hostThrow(e, node);
        }
      },
      close: (abrupt) => {
        if (done) return;
        done = true;
        try {
          const method = Reflect.get(iterator, "return");
          if (method === undefined || method === null) return;
          if (typeof method !== "function")
            throw new TypeError("iterator.return is not a function");
          const result: unknown = Reflect.apply(method, iterator, []);
          if (result === null || (typeof result !== "object" && typeof result !== "function")) {
            throw new TypeError("Iterator result is not an object");
          }
        } catch (e) {
          if (!abrupt) this.hostThrow(e, node);
        }
      },
    };
  }

  /**
   * Relaxed mode: an interpreter-owned object other than an array, Set or Map whose own or
   * inherited `[Symbol.iterator]` is a function. It iterates through the protocol, as a live value
   * does: its iterator method is an exposed host function (`edgeValue`), so `liveIterator` calls
   * it as any host callback. Callers test a live value and an array first.
   */
  private authoredIterable(value: unknown): value is object {
    return (
      this.relaxed !== undefined &&
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      !isAuthoredSetInstance(value) &&
      !isAuthoredMapInstance(value) &&
      typeof Reflect.get(value, Symbol.iterator) === "function"
    );
  }

  /** Spread / `new Set(x)` over a live iterable: every item, each one charged. */
  private drainLive(value: object, node: NormNode): unknown[] {
    const iterator = this.liveIterator(value, node);
    const items: unknown[] = [];
    try {
      for (;;) {
        this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, node);
        const step = iterator.next();
        if (step.done) return items;
        items.push(step.value);
        this.alloc?.("array", 1, node);
      }
    } catch (e) {
      // A host abort (fuel, depth) stays immediate; only an interpreted throw closes.
      if (isInterpretedException(e)) iterator.close(true);
      throw e;
    }
  }

  /** `for…of` over a live iterable: lazy, closed on break, return and throw. */
  private execLiveForOf(
    node: NormNodeOf<"ForOf">,
    iterable: object,
    target: NormNode,
    mutable: boolean,
    scope: Scope,
  ): Completion {
    const iterator = this.liveIterator(iterable, node);
    try {
      for (;;) {
        this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, node);
        const step = iterator.next();
        if (step.done) return NORMAL;
        const iter = scope.child(); // fresh binding per iteration
        this.bindPattern(target, step.value, iter, mutable, node);
        const c = this.execStmt(ForOf.body(node), iter);
        if (c.kind === "break" || c.kind === "return") {
          iterator.close(false);
          return c.kind === "break" ? NORMAL : c;
        }
        this.meter.chargeLabel("loop-edge", FUEL_SURCHARGE.loopEdge, node);
      }
    } catch (e) {
      if (isInterpretedException(e)) iterator.close(true);
      throw e;
    }
  }

  /**
   * Array destructuring's iteration, for binding and assignment patterns: `run` takes the
   * source's items one element at a time. A live source steps `liveIterator` once per element,
   * pulling only what the pattern takes, and is closed when `run` ends before exhausting it or
   * throws. Any other source is materialized first (`materializeIterable`).
   */
  private withPatternItems(
    value: unknown,
    node: NormNode,
    run: (items: PatternItems) => void,
  ): void {
    const source = this.relaxedResolve(value, node);
    if (this.isLive(source) || this.authoredIterable(source)) {
      const iterator = this.liveIterator(source as object, node);
      let exhausted = false;
      const pull = (): unknown => {
        if (exhausted) return undefined;
        this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, node);
        const step = iterator.next();
        if (step.done) exhausted = true;
        return step.value;
      };
      try {
        run({
          item: pull,
          skip: pull,
          rest: () => {
            const rest: unknown[] = [];
            while (!exhausted) {
              const item = pull();
              if (!exhausted) {
                rest.push(item);
                this.alloc?.("array", 1, node);
              }
            }
            return rest;
          },
        });
        iterator.close(false);
      } catch (e) {
        // A host abort (fuel, depth) stays immediate; only an interpreted throw closes.
        if (isInterpretedException(e)) iterator.close(true);
        throw e;
      }
      return;
    }
    // An array is read in place, as its native iterator reads it: each step checks the current
    // length, and once a step finds the end the iterator stays done, though a default or store
    // grows the array later.
    const items = this.materializeIterable(source, node);
    let next = 0;
    let done = false;
    const exhausted = (): boolean => (done ||= next >= items.length);
    run({
      item: () => {
        if (exhausted()) return undefined;
        const i = next++;
        return this.readObjectEdge(items, String(i), items[i]);
      },
      skip: () => {
        if (!exhausted()) next += 1;
      },
      rest: (slot) => {
        const rest: unknown[] = [];
        for (; !exhausted(); next++) {
          this.meter.chargeLabel("rest-own-key", FUEL_SURCHARGE.perElement, slot);
          this.pushEdge(rest, this.readObjectEdge(items, String(next), items[next]));
        }
        this.alloc?.("array", 1, node);
        if (this.isTainted(value)) this.taint(rest);
        return rest;
      },
    });
  }

  /** Own enumerable string keys of a live value (`Object.keys`, trap-visible). */
  private liveOwnKeys(obj: object, node: NormNode): readonly string[] {
    try {
      return Object.keys(obj);
    } catch (e) {
      this.hostThrow(e, node);
    }
  }

  /**
   * Relaxed mode: own enumerable Symbol keys, which an object spread or rest copies after the string
   * keys. Strict values hold none.
   */
  private ownEnumerableSymbols(obj: object, node: NormNode): readonly symbol[] {
    if (this.relaxed === undefined) return [];
    try {
      const symbols = Object.getOwnPropertySymbols(obj);
      return symbols.length === 0
        ? symbols
        : symbols.filter((key) => Object.prototype.propertyIsEnumerable.call(obj, key));
    } catch (e) {
      this.hostThrow(e, node);
    }
  }

  private readIndexed(obj: unknown, key: unknown, node: NormNode): unknown {
    try {
      if (Array.isArray(obj) && typeof key === "number" && !this.isLive(obj)) {
        return this.readObjectEdge(obj, String(key), obj[key]);
      }
      if (typeof obj === "string" && typeof key === "number") return obj[key];
    } catch (e) {
      if (
        isInterpretedException(e) ||
        isInterpError(e) ||
        isHostDiagnostic(e) ||
        isInterpreterHostAbort(e)
      )
        throw e;
      return this.uncodedHostThrow(e, node);
    }
    const property = toPropertyKey(key, node, this.relaxed !== undefined);
    return typeof property === "symbol"
      ? this.readSymbolKey(obj, property, node)
      : this.readProperty(obj, property, node);
  }

  /**
   * Relaxed mode: `obj[key]` for a Symbol key. A live value reads it with `[[Get]]`; an
   * interpreter-owned value reads its own property, or the native one its realm prototype holds when
   * that is plain data (`Symbol.toStringTag` of a `Map`). An array's `Symbol.iterator` is its
   * `values`, as natively. Any other native method found there, such as a string's
   * `Symbol.iterator`, has no interpreter arm and refuses KST_INTERPRETED_FORM_UNSUPPORTED.
   */
  private readSymbolKey(obj: unknown, key: symbol, node: NormNode): unknown {
    if (isInvocationBinding(obj)) obj = this.resolveInvocationBinding(obj, node, this.runState);
    this.guardReadKey(obj, key);
    if (obj === null || obj === undefined) {
      this.raise(
        "TypeError",
        `Cannot read properties of ${String(obj)} (reading '${keyText(key)}')`,
        `cannot read property ${keyText(key)} of ${describeRuntimeValue(obj)}`,
        node,
      );
    }
    if (typeof obj === "object") this.readClosedRecordKey(obj, key, node);
    if (key === Symbol.toPrimitive && isShapedHandle(obj)) this.refuseHandleToPrimitive(node);
    if (this.isLive(obj)) {
      return this.isClassHolder(obj as object)
        ? this.getMember(obj as object, key, obj, node)
        : this.readLive(obj as object, key, node);
    }
    if (typeof obj === "symbol") return this.readSymbolMember(obj, key, node);
    if (typeof obj === "object" && Object.hasOwn(obj, key)) {
      // A host-defined getter on an authored record runs here; its throw is catchable.
      const own = obj;
      return this.readObjectEdge(
        own,
        key,
        this.recodeHostTrap(node, () => (own as Record<symbol, unknown>)[key]),
      );
    }
    if (key === Symbol.iterator && Array.isArray(obj)) return new MethodRef(obj, "values");
    const native = nativeHolderOf(obj);
    if (native === undefined) return undefined;
    const [holder, owner] = native;
    for (let current: object | null = holder; current !== null;) {
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (descriptor !== undefined) {
        if ("value" in descriptor && isPrimitive(descriptor.value)) return descriptor.value;
        return err(
          "KST_INTERPRETED_FORM_UNSUPPORTED",
          `${owner}[${keyText(key)}] is not available on the interpreted tier`,
          node,
        );
      }
      current = Object.getPrototypeOf(current) as object | null;
    }
    return undefined;
  }

  /**
   * Relaxed mode: a member of a Symbol, read from the realm's `Symbol.prototype` with the Symbol as
   * receiver (`description`); a method read crosses in live and is called with it.
   */
  private readSymbolMember(obj: symbol, key: PropertyKey, node: NormNode): unknown {
    let value: unknown;
    try {
      value = Reflect.get(Symbol.prototype, key, obj);
    } catch (e) {
      this.hostThrow(e, node);
    }
    return this.liveIn(value);
  }

  // ── stdlib method dispatch ────────────────────────────────────────────────

  private dispatchMethod(
    ref: MethodRef,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
  ): unknown {
    const guard = GUARD.active;
    if (guard === undefined) return this.dispatchMethodUnguarded(ref, args, node, state);
    const { receiver, method } = methodRefSlots(ref);
    if (typeof receiver === "object" && receiver !== null) {
      if (
        (Array.isArray(receiver) && ARRAY_MUTATING.has(method)) ||
        (isAuthoredSetInstance(receiver) && SET_MUTATING.has(method)) ||
        (isAuthoredMapInstance(receiver) && MAP_MUTATING.has(method))
      )
        guard.object(receiver, undefined);
      this.guardReadWhole(receiver);
    }
    // A RegExp argument's `lastIndex` is read and written.
    if (REGEXP_METHOD_NAMES.has(method) && args[0] instanceof RegExp)
      guard.object(args[0], undefined);
    for (const arg of args) this.guardIteration(guard, arg);
    const result = this.dispatchMethodUnguarded(ref, args, node, state);
    if (
      typeof result === "object" &&
      result !== null &&
      result !== receiver &&
      (Array.isArray(receiver) || typeof receiver === "string") &&
      FRESH_RESULT_METHODS.has(method)
    )
      guard.born(result);
    return result;
  }

  private dispatchMethodUnguarded(
    ref: MethodRef,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
  ): unknown {
    const { receiver, method } = methodRefSlots(ref);
    // An array receiver takes no branch before its own: test it first, without identity lookups.
    if (Array.isArray(receiver)) return this.arrayMethod(receiver, method, args, node, state);
    if (
      isClosure(receiver) ||
      isMethodRef(receiver) ||
      (typeof receiver === "function" && CLOSURE_METHODS.has(method))
    ) {
      return this.functionMethod(receiver, method, args, node, state);
    }
    if (
      (typeof receiver === "number" || typeof receiver === "string") &&
      method === "toLocaleString"
    ) {
      // Relaxed only (`RELAXED_NUMBER_METHODS`, `RELAXED_STRING_METHODS`): the locale and options
      // cross as relaxed host values, as for any host call, and the realm's `Intl` formats.
      const result = this.native(node, () =>
        Reflect.apply(
          typeof receiver === "number"
            ? Number.prototype.toLocaleString
            : Object.prototype.toLocaleString,
          receiver,
          args.map((arg) => this.relaxedOutbound(arg, node)),
        ),
      );
      this.chargeResultAlloc(result, node);
      return result;
    }
    if (
      typeof receiver === "string" &&
      (RELAXED_STRING_NATIVE_METHODS.has(method) ||
        (method === "split" && this.relaxed !== undefined))
    ) {
      return this.relaxedStringMember(receiver, method, args, node, state);
    }
    if (typeof receiver === "string" || typeof receiver === "number") {
      // String/number methods are pure and NEVER return the receiver: every
      // string-typed result is a freshly materialized string, and `split`
      // materializes a fresh array. Charge on the result's own size; the
      // size-amplifying methods charge it before the call (`amplifiedLength`).
      const preCharged =
        typeof receiver === "string" ? amplifiedLength(receiver, method, args) : undefined;
      if (preCharged !== undefined) this.alloc?.("string", preCharged, node);
      const result = this.nativeBuiltin(node, () =>
        this.stdlibCall(
          (receiver as never as Record<string, (...a: unknown[]) => unknown>)[method]!,
          args,
          node,
          receiver,
        ),
      );
      if (preCharged === undefined) this.chargeResultAlloc(result, node);
      return result;
    }
    if (receiver === AUTHORED_DATE) {
      if (method === "now") return this.clockReading(node);
      return err("KST_INTERPRETED_FORM_UNSUPPORTED", `no method ${method} in DATE_STATICS`, node);
    }
    if (isAuthoredDateInstance(receiver)) {
      return this.dateOwned(receiver, method, node);
    }
    if (isAuthoredSetInstance(receiver)) {
      if (SET_MUTATING.has(method) && Object.isFrozen(receiver)) {
        err("KST_FROZEN_VALUE_MUTATED", `mutation of frozen set (${method})`, node);
      }
      return this.setOwned(receiver, method, args, node);
    }
    if (isAuthoredMapInstance(receiver)) {
      if (MAP_MUTATING.has(method) && Object.isFrozen(receiver)) {
        err("KST_FROZEN_VALUE_MUTATED", `mutation of frozen map (${method})`, node);
      }
      return this.mapOwned(receiver, method, args, node);
    }
    if (
      this.relaxed !== undefined &&
      typeof receiver === "object" &&
      receiver !== null &&
      RELAXED_NATIVE_MEMBERS.object.has(method)
    ) {
      return this.recordMember(receiver, method, args, node);
    }
    return err(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      `no method ${method} on ${typeOf(receiver)}`,
      node,
    );
  }

  /** `dispatchMethodUnguarded` on an array receiver. */
  private arrayMethod(
    receiver: unknown[],
    method: string,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
  ): unknown {
    if (ARRAY_MUTATING.has(method) && Object.isFrozen(receiver)) {
      err("KST_FROZEN_VALUE_MUTATED", `mutation of frozen array (${method})`, node);
    }
    if (ARRAY_HIGHER_ORDER.has(method) || RELAXED_ARRAY_HIGHER_ORDER.has(method)) {
      return this.arrayHigherOrder(receiver, method, args, node, this.isTainted(receiver), state);
    }
    if (ARRAY_OWNED.has(method) || RELAXED_ARRAY_OWNED.has(method)) {
      return this.arrayOwned(receiver, method, args, node);
    }
    if (RELAXED_ARRAY_ITERATORS.has(method)) return this.arrayIterator(receiver, method, node);
    if (this.relaxed !== undefined && ARRAY_OBJECT_MEMBERS.has(method)) {
      return this.recordMember(receiver, method, args, node);
    }
    if (method === "toString" || method === "toLocaleString") {
      return this.arrayText(receiver, method, args, node);
    }
    const fn = (receiver as never as Record<string, (...a: unknown[]) => unknown>)[method]!;
    const result = this.native(
      node,
      () => this.stdlibCall(fn, args, node, receiver),
      args.every(isNonObject) ? "builtin" : "host",
    );
    // Fallback for a MethodRef whose name is not ARRAY_OWNED /
    // ARRAY_HIGHER_ORDER. Registered array methods must not take this
    // arm: host apply [[Get]]s length. Charge only a fresh materializer.
    if (ARRAY_ALLOCATING.has(method) && Array.isArray(result)) {
      this.alloc?.("array", result.length, node);
    }
    return result;
  }

  /**
   * Relaxed mode: an `Object.prototype` member of an authored record or array, or of another
   * receiver `call` names, run by the realm. A record
   * crosses by identity with its closures already host functions, so `toLocaleString` calls the
   * record's own `toString` as natively. `valueOf` returns the record itself, which stays authored.
   */
  private recordMember(
    receiver: unknown,
    method: string,
    args: readonly unknown[],
    node: NormNode,
  ): unknown {
    // Only these two convert an argument, to a property key.
    if (method === "hasOwnProperty" || method === "propertyIsEnumerable") {
      this.recodeHostTrap(node, () => this.chargeConversion(args[0], "toString", node));
      if (JOINING.size > 0) this.refuseHostJoining(args, node);
    }
    let result: unknown;
    try {
      result = Reflect.apply(
        (Object.prototype as unknown as Record<string, Function>)[method]!,
        receiver,
        args.map((arg) => this.relaxedOutbound(arg, node)),
      );
    } catch (e) {
      this.hostThrow(e, node);
    }
    this.chargeResultAlloc(result, node);
    return result === receiver ? result : this.liveIn(result);
  }

  /**
   * A member of {@link RELAXED_STRING_NATIVE_METHODS}, or relaxed `split` (its separator may be a
   * live RegExp), run by the realm's `String.prototype`. It
   * may run host code and interpreted callbacks, so its throws take the relaxed host-call rule.
   * A `match` or `matchAll` result is a host value and enters live, with native members.
   */
  private relaxedStringMember(
    receiver: string,
    method: string,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
  ): unknown {
    const call = (outArgs: readonly unknown[]): unknown => {
      try {
        return Reflect.apply(
          (String.prototype as unknown as Record<string, Function>)[method]!,
          receiver,
          outArgs,
        );
      } catch (e) {
        return this.hostThrow(e, node);
      }
    };
    if (method === "replace" || method === "replaceAll") {
      return this.stringReplace(receiver, method, args, node, state, call);
    }
    if (method === "match" || method === "matchAll" || method === "search") {
      const result = call([this.stringOperand(args[0], node)]);
      if (method === "matchAll") this.alloc?.("object", 1, node);
      else this.chargeResultAlloc(result, node);
      return this.liveIn(result);
    }
    if (method === "split") {
      // A live RegExp separator splits by its own `@@split`, as natively.
      const result = call(args.slice(0, 2).map((arg) => this.stringOperand(arg, node)));
      this.chargeResultAlloc(result, node);
      return this.liveIn(result);
    }
    for (const arg of args) {
      this.recodeHostTrap(node, () => this.chargeConversion(arg, "toString", node));
    }
    if (JOINING.size > 0) this.refuseHostJoining(args, node);
    const result = call(args.map((arg) => this.relaxedOutbound(arg, node)));
    this.chargeResultAlloc(result, node);
    return result;
  }

  /**
   * `replace` and `replaceAll`, charged before the engine builds what they can amplify. A string
   * pattern and replacement charge the exact result first (`replacedLength`). A callback runs as
   * `map`'s does, on this run's frame and meter, and each result is charged as it returns, so
   * reusing one long string cannot reach the engine's limit first; the rest of the result is
   * charged after. A RegExp with a replacement string charges its result after the call.
   */
  private stringReplace(
    receiver: string,
    method: string,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
    call: (outArgs: readonly unknown[]) => unknown,
  ): unknown {
    const pattern = this.stringOperand(args[0], node);
    const replacement = this.relaxedResolve(args[1], node);
    if (!isClosure(replacement) && !isMethodRef(replacement) && typeof replacement !== "function") {
      const template = this.stringOperand(replacement, node);
      const exact =
        this.alloc === undefined ? undefined : replacedLength(receiver, method, pattern, template);
      if (exact !== undefined) this.alloc?.("string", exact, node);
      const result = call([pattern, template]);
      if (exact === undefined) this.chargeResultAlloc(result, node);
      return this.liveIn(result);
    }
    let charged = 0;
    const replacer = (...cbArgs: unknown[]): string => {
      const returned = this.relaxedResolve(
        this.invokeValue(
          replacement,
          cbArgs.map((arg) => this.liveIn(arg)),
          node,
          state,
        ),
        node,
      );
      this.chargeConversion(returned, "toString", node);
      // Native ToString, so a Symbol throws its TypeError and an array or record converts.
      const text = `${this.relaxedOutbound(returned, node) as string}`;
      this.alloc?.("string", text.length, node);
      charged += text.length;
      return text;
    };
    const result = call([pattern, replacer]);
    if (typeof result === "string" && result.length > charged) {
      this.alloc?.("string", result.length - charged, node);
    }
    return this.liveIn(result);
  }

  /**
   * A pattern or replacement operand. A live value converts natively, RegExp protocol included.
   * An authored object or function has no exact native conversion here, so it refuses as every
   * other string method's argument does.
   */
  private stringOperand(value: unknown, node: NormNode): unknown {
    const resolved = this.relaxedResolve(value, node);
    return this.isLive(resolved) ? resolved : asHostScalar(resolved, node);
  }

  /**
   * Relaxed mode: `keys`, `values` and `entries` return the realm's Array Iterator, the one array
   * member not owned: it is lazy and sees later writes, has `next` and the iterator helpers, and
   * reads no species. An array of pairs would have none of that. Reading a yielded value brands it
   * live ({@link Interpreter.liveIn}), and each step charges `iter-step` where it is pulled.
   */
  private arrayIterator(arr: unknown[], method: string, node: NormNode): unknown {
    const iterator: unknown = this.recodeHostTrap(node, () =>
      Reflect.apply(Array.prototype[method as "values"], arr, []),
    );
    this.alloc?.("object", 1, node);
    return this.liveIn(iterator);
  }

  /**
   * Relaxed mode: walks what a native conversion of `value` is about to walk, because the engine
   * runs it on no meter. An authored array converts its elements, so each element charges a walk
   * step and a shared array charges once per path, as the engine visits it. An interpreted function
   * reached that way refuses: its native text would be the interpreter's own wrapper source. The
   * walk stops where the engine leaves the array's own code: a record converts by its own
   * conversion method or to `[object Object]`, not through its fields, and an own `join` or
   * conversion method is authored code that runs metered. A cycle converts to `""`, as natively.
   */
  private chargeConversion(
    value: unknown,
    method: "toString" | "toLocaleString",
    node: NormNode,
    visiting: Set<unknown[]> = new Set(),
  ): void {
    const resolved = this.relaxedResolve(value, node);
    if (
      isClosure(resolved) ||
      isMethodRef(resolved) ||
      this.exposedClosures.has(resolved as object)
    ) {
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `the native ${method} of a function has no text here`,
        node,
      );
    }
    // Native conversion reads the elements, nested arrays included.
    if (visiting.size === 0) this.guardReadWhole(resolved);
    if (
      !Array.isArray(resolved) ||
      this.isLive(resolved) ||
      visiting.has(resolved) ||
      Object.hasOwn(resolved, method) ||
      (method === "toString" && Object.hasOwn(resolved, "join"))
    ) {
      return;
    }
    visiting.add(resolved);
    const length = ownArrayLength(resolved);
    for (let i = 0; i < length; i++) {
      this.chargeArrayWalk(node);
      this.chargeConversion(
        this.readObjectEdge(resolved, String(i), resolved[i]),
        method,
        node,
        visiting,
      );
    }
    visiting.delete(resolved);
  }

  /**
   * Relaxed mode: array `toString` and `toLocaleString`. `toString` is the realm's
   * ({@link arrayToString}): it calls the array's `join`, an own one included. `toLocaleString` is
   * joined by {@link arrayJoin} so each piece charges before it is appended, and an element converts
   * natively, its own conversion methods included, after {@link chargeConversion}.
   */
  private arrayText(
    arr: unknown[],
    method: "toString" | "toLocaleString",
    args: readonly unknown[],
    node: NormNode,
  ): unknown {
    if (method === "toString") return this.arrayToString(arr, node);
    const host = <T>(run: () => T): T => {
      try {
        return run();
      } catch (e) {
        return this.hostThrow(e, node);
      }
    };
    for (const arg of args) {
      this.recodeHostTrap(node, () => this.chargeConversion(arg, "toString", node));
    }
    const outArgs = args.map((a) => this.relaxedOutbound(a, node));
    return this.joinOnce(arr, node, (enter) =>
      this.arrayJoin(
        arr,
        [],
        node,
        (element) => {
          // A nested interpreter-owned array with the realm's member joins here, on the same stack.
          if (
            Array.isArray(element) &&
            !this.isLive(element) &&
            Reflect.get(element, "toLocaleString") === Array.prototype.toLocaleString
          )
            return this.arrayText(element, method, args, node) as string;
          this.chargeConversion(element, method, node);
          const out = this.relaxedOutbound(element, node) as {
            toLocaleString(...a: unknown[]): string;
          };
          return host(() => `${Reflect.apply(out.toLocaleString, out, outArgs) as string}`);
        },
        undefined,
        enter,
      ),
    );
  }

  /**
   * Relaxed mode: `f.call(r, ...a)`, `f.apply(r, a)` and `f.bind(r, ...a)` on an interpreted
   * function, a method reference or a stdlib callable. The method call already charged `Call`, so
   * `call` and `apply` run `f` as that one call; `bind` allocates one closure that ignores any
   * later receiver, as a native bound function does. A bound closure crosses to a host as any
   * closure does, as a callable with the native bound `name` and `length`.
   */
  private functionMethod(
    fn: Closure | MethodRef | Function,
    method: string,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
  ): unknown {
    const receiver = args[0];
    switch (method) {
      case "call":
        return this.callFunction(fn, receiver, args.slice(1), node, state);
      case "apply":
        return this.callFunction(fn, receiver, this.applyArguments(args[1], node), node, state);
      case "bind": {
        this.alloc?.("closure", 1, node);
        const leading = args.slice(1);
        if (!isClosure(fn)) {
          const name = this.functionProperty(fn, "name", node) as string;
          const length = this.functionProperty(fn, "length", node) as number;
          const scope = this.latestModuleScope;
          if (scope === undefined)
            return err("KST_INTERPRETER_EVALUATION_INVALID", "bind before any module scope", node);
          // The bind site stands for the body: a bound native function has no source.
          return new Closure(
            [],
            node,
            scope,
            `bound ${name}`,
            [],
            this.runState.lifetime,
            undefined,
            {
              target: fn,
              receiver,
              args: leading,
              length: Math.max(0, length - leading.length),
            },
            true,
          );
        }
        const slots = closureSlots(fn);
        const length = Math.max(0, this.closureLength(fn) - leading.length);
        // Flattened: binding a bound closure keeps its target, receiver and leading arguments.
        const prior = slots.receiver;
        const binding =
          prior !== undefined && prior !== "call"
            ? { target: prior.target, receiver: prior.receiver, args: [...prior.args, ...leading] }
            : { target: fn, receiver, args: leading };
        return new Closure(
          slots.params,
          slots.body,
          slots.env,
          `bound ${slots.name ?? ""}`,
          slots.paramNodes,
          this.runState.lifetime,
          undefined,
          { ...binding, length },
          true,
        );
      }
    }
    return err("KST_INTERPRETED_FORM_UNSUPPORTED", `no method ${method} on function`, node);
  }

  /** The native `name` or `length` of a method reference or stdlib callable. */
  private functionProperty(fn: MethodRef | Function, key: "name" | "length", node: NormNode) {
    if (isMethodRef(fn)) return this.interpretedFunctionProperty(fn, key, node);
    return (stdlibNativeReference(fn) as unknown as Record<string, unknown>)[key];
  }

  /**
   * Relaxed mode: `fn` called with `receiver` as `this`, its `Call` already charged: by `call`,
   * `apply` or a bound closure's own call.
   */
  private callFunction(
    fn: Closure | MethodRef | Function,
    receiver: unknown,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
  ): unknown {
    if (isClosure(fn)) return this.invoke(fn, args, node, EMPTY_BINDINGS, state, receiver);
    if (isMethodRef(fn)) return this.methodOnReceiver(fn, receiver, args, node, state);
    return this.invokeValue(fn, args, node, state, receiver, undefined, true);
  }

  /**
   * Relaxed mode: a method reference's member run on another receiver (`[].push.call(xs, 1)`,
   * `({}).toString.call([])`). The member is the native one the reference names.
   *
   * - A string member converts the receiver to a string as natively, then runs as on that string,
   *   charged for what it builds. `null`, `undefined` and a Symbol throw the native TypeError, as
   *   does a non-string receiver of `toString` and `valueOf`, which do not convert.
   * - Any other member runs as a host call on a live receiver.
   * - An interpreter-owned receiver whose own member is that same native one takes the arm a
   *   direct call takes, charged the same.
   * - A record member runs by the realm on any other receiver, as on a record.
   * - An array, number or function member runs as a host call, the receiver crossing as any host
   *   argument does.
   *
   * An interpreted function, method reference, stdlib value or interpreter-owned error has no exact
   * native counterpart as another member's receiver, so it refuses KST_INTERPRETED_FORM_UNSUPPORTED.
   */
  private methodOnReceiver(
    ref: MethodRef,
    receiver: unknown,
    args: readonly unknown[],
    node: NormNode,
    state: InvocationRunState,
  ): unknown {
    const { receiver: owner, method } = methodRefSlots(ref);
    const target = this.relaxedResolve(receiver, node);
    const native = nativeMethodOf(owner, method);
    if (native === undefined)
      return err("KST_INTERPRETED_FORM_UNSUPPORTED", `no native ${method} to call`, node);
    const live = this.isLive(target);
    const member = (holder: object): boolean =>
      Object.hasOwn(holder, method) &&
      native === (holder as unknown as Record<string, unknown>)[method];
    if (
      member(String.prototype) &&
      // `String.prototype.toString` and `valueOf` take no ToString: a non-string throws natively.
      method !== "toString" &&
      method !== "valueOf" &&
      target !== null &&
      target !== undefined &&
      typeof target !== "symbol" &&
      typeof target !== "string"
    ) {
      // ToString of the receiver, as native does before the member reads its arguments.
      this.recodeHostTrap(node, () => this.chargeConversion(target, "toString", node));
      let text: string;
      try {
        text = `${this.relaxedOutbound(target, node) as string}`;
      } catch (e) {
        return this.hostThrow(e, node);
      }
      this.alloc?.("string", text.length, node);
      return this.dispatchMethod(new MethodRef(text, method), args, node, state);
    }
    if (live) return this.relaxedHostCall(native, target, args, node, state);
    const stdlibOrError =
      typeof target === "object" &&
      target !== null &&
      (stdlibNamespaceKind(target) !== undefined ||
        isAuthoredErrorInstance(target) ||
        isBindingError(target));
    if (!stdlibOrError && nativeMethodOf(target, method) === native) {
      const same = this.propagate(target, new MethodRef(target, method)) as MethodRef;
      return this.dispatchMethod(same, args, node, state);
    }
    if (
      stdlibOrError ||
      isClosure(target) ||
      isMethodRef(target) ||
      typeof target === "function" ||
      isAuthoredDateInstance(target) ||
      isAuthoredSetInstance(target) ||
      isAuthoredMapInstance(target)
    ) {
      return err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `${method} called on ${typeOf(target)} is not available on the interpreted tier`,
        node,
      );
    }
    if (member(Object.prototype)) {
      // `Object.prototype.toLocaleString` calls the receiver's `toString`, which converts an array.
      if (method === "toLocaleString") {
        this.recodeHostTrap(node, () => this.chargeConversion(target, "toString", node));
      }
      return this.recordMember(target, method, args, node);
    }
    return this.relaxedHostCall(native, target, args, node, state);
  }

  /**
   * `apply`'s argument list: an array or array-like, or none for `null` / `undefined`. Each
   * element is charged an iterator step, as a spread argument is. An array-like's `length`
   * converts as natively when it is a primitive; an object `length` would run its conversion
   * methods, and a function as the list has no exact native counterpart, so both refuse.
   */
  private applyArguments(list: unknown, node: NormNode): readonly unknown[] {
    list = this.relaxedResolve(list, node);
    if (list === undefined || list === null) return [];
    if (typeof list !== "object" && typeof list !== "function")
      this.hostThrow(new TypeError("CreateListFromArrayLike called on non-object"), node);
    if (!this.isLive(list) && (typeof list === "function" || isClosure(list) || isMethodRef(list)))
      return err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        "apply takes an array argument list on the interpreted tier",
        node,
      );
    let length: number;
    // A revoked Proxy throws from `Array.isArray`.
    if (this.recodeHostTrap(node, () => Array.isArray(list)) && !this.isLive(list)) {
      length = this.recodeHostTrap(node, () => ownArrayLength(list as unknown[]));
    } else {
      const raw = this.readProperty(list, "length", node);
      if (raw !== null && (typeof raw === "object" || typeof raw === "function"))
        return err(
          "KST_INTERPRETED_FORM_UNSUPPORTED",
          "apply's array-like length must be a primitive",
          node,
        );
      let n: number;
      try {
        // ToNumber: a Symbol or BigInt length throws the native TypeError.
        n = Math.trunc(+(raw as number));
      } catch (e) {
        return this.hostThrow(e, node);
      }
      length = Number.isNaN(n) || n <= 0 ? 0 : Math.min(n, Number.MAX_SAFE_INTEGER);
    }
    const out: unknown[] = [];
    for (let i = 0; i < length; i++) {
      this.meter.chargeLabel("iter-step", FUEL_SURCHARGE.iterStep, node);
      out.push(this.readProperty(list, String(i), node));
    }
    return out;
  }

  /**
   * Charge a stdlib result on the alloc axis at RESULT-size
   * units. Safe only where the result is always freshly materialized (string/
   * number methods, which never return the receiver). Fires AFTER the result is
   * memo, BEFORE it is returned; outside `native()`, so a throwing
   * (budget-enforcing) hook aborts evaluation raw rather than being wrapped.
   */
  private chargeResultAlloc(result: unknown, node: NormNode): void {
    if (typeof result === "string") this.alloc?.("string", result.length, node);
    else if (Array.isArray(result)) this.alloc?.("array", result.length, node);
  }

  /**
   * Free-function stdlib materializers
   * (Object.keys/values/entries/fromEntries, JSON.parse/stringify, Array.of,
   * String.fromCharCode/fromCodePoint) charge by their registered result
   * shape — exactly what the native fn ITSELF materializes, at result size.
   * Pre-existing references are never re-charged (Object.values/Array.of are
   * shallow; entries walks only its fresh pair-arrays + key strings), which
   * also keeps every walk cycle-safe: only `graph` recurses into values, and
   * JSON.parse output is acyclic by construction. Fires AFTER the result,
   * BEFORE return, outside native() — a budget hook's throw propagates raw.
   */
  private chargeFreeFnAlloc(callee: unknown, result: unknown, node: NormNode): void {
    if (!this.alloc) return;
    const shape = STDLIB_ALLOC_SHAPE.get(callee as object);
    if (shape === undefined) return;
    switch (shape) {
      case "string":
        if (typeof result === "string") this.alloc("string", result.length, node);
        return;
      case "array":
        if (Array.isArray(result)) this.alloc("array", result.length, node);
        return;
      case "keys":
        if (Array.isArray(result)) {
          this.alloc("array", result.length, node);
          for (const k of result) {
            if (typeof k === "string") this.alloc("string", k.length, node);
          }
        }
        return;
      case "entries":
        if (Array.isArray(result)) {
          this.alloc("array", result.length, node);
          for (const pair of result) {
            if (Array.isArray(pair)) {
              this.alloc("array", pair.length, node);
              if (typeof pair[0] === "string") this.alloc("string", pair[0].length, node);
            }
          }
        }
        return;
      case "object":
        if (result !== null && typeof result === "object" && !Array.isArray(result)) {
          this.alloc("object", Object.keys(result).length, node);
        }
        return;
      case "graph":
        this.chargeAllocGraph(result, node);
        return;
    }
  }

  /**
   * Full-materialized-graph charge (JSON.parse — every node of the result is
   * fresh): per array node its length, per object node its own-key count, per
   * string leaf its length. O(result) — proportional to what was just
   * materialized. Deterministic order: depth-first, insertion/key order.
   *
   * ITERATIVE by requirement: input-supplied JSON can nest
   * deeper than the host call stack even when the engine's own parse survives
   * it; a recursive walk would throw a raw host RangeError outside native(),
   * only when a hook is installed. Explicit work stack instead — children are
   * pushed in REVERSE so pop order reproduces the recursive (pinned) event
   * order exactly: parent first, then children depth-first, source order.
   */
  private chargeAllocGraph(root: unknown, node: NormNode): void {
    const alloc = this.alloc;
    if (!alloc) return;
    const stack: unknown[] = [root];
    while (stack.length > 0) {
      const v = stack.pop();
      if (typeof v === "string") {
        alloc("string", v.length, node);
        continue;
      }
      if (Array.isArray(v)) {
        alloc("array", v.length, node);
        for (let i = v.length - 1; i >= 0; i--) stack.push(v[i]);
        continue;
      }
      if (v !== null && typeof v === "object") {
        const rec = v as Record<string, unknown>;
        const keys = Object.keys(rec);
        alloc("object", keys.length, node);
        for (let i = keys.length - 1; i >= 0; i--) stack.push(rec[keys[i]!]);
      }
    }
  }

  private arrayHigherOrder(
    arr: unknown[],
    method: string,
    args: readonly unknown[],
    node: NormNode,
    receiverTainted: boolean,
    state: InvocationRunState,
  ): unknown {
    // Elements of a tainted array carry its authority into every callback,
    // whatever position they occupy. Taint once up front (idempotent,
    // WeakSet — safe on the frozen capability array). Length is the own
    // data descriptor — `arr.length`, for-of, and spread are [[Get]].
    // Wrap the snapshot: GOPD on a Proxy that hides non-configurable
    // `length` is a host TypeError. arrayOwned already recodes that;
    // an unwrapped call here is a bare throw across the boundary.
    const len = this.recodeHostTrap(node, () => ownArrayLength(arr));
    if (receiverTainted) {
      for (let i = 0; i < len; i++) this.taint(arr[i]);
    }
    const cb = args[0];
    // As natively, a non-callable callback throws before any element is visited.
    if (
      !((method === "sort" || method === "toSorted") && cb === undefined) &&
      !isClosure(cb) &&
      !isMethodRef(cb) &&
      !isInvocationBinding(cb) &&
      typeof cb !== "function" &&
      callableNamespaceRecord(cb) === undefined
    ) {
      this.raise(
        "TypeError",
        method === "sort" || method === "toSorted"
          ? "The comparison function must be either a function or undefined"
          : `${nativeMessageValue(cb)} is not a function`,
        `${method} callback ${typeOf(cb)} is not callable`,
        node,
      );
    }
    // Relaxed mode: the native `thisArg` is the callback's receiver.
    const thisArg =
      this.relaxed !== undefined && THIS_ARG_METHODS.has(method) ? args[1] : undefined;
    const call = (...cbArgs: unknown[]): unknown =>
      this.invokeValue(cb, cbArgs, node, state, thisArg);
    const element = (index: number): unknown => this.readObjectEdge(arr, String(index), arr[index]);
    // `sort` and `toSorted`: each comparison charges a walk step, and so does each copied element.
    // Relaxed `undefined` sorts last without a comparator call, as natively.
    const sortCompare = (a: unknown, b: unknown): number => {
      this.chargeArrayWalk(node);
      if (cb === undefined || (this.relaxed !== undefined && (a === undefined || b === undefined)))
        return defaultSortCompare(a, b, (value) =>
          this.relaxed === undefined ? this.displayText(value, node) : this.stringOf(value, node),
        );
      // Strict does not Number() an object: that is host ToPrimitive.
      const order = call(a, b);
      return Number(
        this.relaxed === undefined ? asHostScalar(order, node) : this.numericOf(order, node),
      );
    };
    switch (method) {
      case "map": {
        const out: unknown[] = [];
        for (let i = 0; i < len; i++) this.pushEdge(out, call(element(i), i, arr));
        this.alloc?.("array", out.length, node); // Fresh result array
        return out;
      }
      case "flatMap": {
        const out: unknown[] = [];
        for (let i = 0; i < len; i++) {
          const r = call(element(i), i, arr);
          // A revoked Proxy throws from `Array.isArray`.
          if (this.recodeHostTrap(node, () => Array.isArray(r))) {
            const items = r as unknown[];
            const rlen = this.recodeHostTrap(node, () => ownArrayLength(items));
            for (let j = 0; j < rlen; j++) {
              this.pushEdge(out, this.readObjectEdge(items, String(j), items[j]));
            }
          } else this.pushEdge(out, r);
        }
        this.alloc?.("array", out.length, node); // Flattened result array
        return out;
      }
      case "filter": {
        const out: unknown[] = [];
        for (let i = 0; i < len; i++) {
          const value = element(i);
          if (truthy(call(value, i, arr))) this.pushEdge(out, value);
        }
        this.alloc?.("array", out.length, node); // Fresh (filtered) result array
        return out;
      }
      case "forEach": {
        for (let i = 0; i < len; i++) call(element(i), i, arr);
        return undefined;
      }
      case "find": {
        for (let i = 0; i < len; i++) {
          const value = element(i);
          if (truthy(call(value, i, arr))) return value;
        }
        return undefined;
      }
      case "findIndex": {
        for (let i = 0; i < len; i++) if (truthy(call(element(i), i, arr))) return i;
        return -1;
      }
      case "some": {
        for (let i = 0; i < len; i++) if (truthy(call(element(i), i, arr))) return true;
        return false;
      }
      case "every": {
        for (let i = 0; i < len; i++) if (!truthy(call(element(i), i, arr))) return false;
        return true;
      }
      case "reduce": {
        let acc: unknown;
        let start = 0;
        if (args.length >= 2) acc = args[1];
        else if (len === 0)
          return this.raise(
            "TypeError",
            "Reduce of empty array with no initial value",
            "reduce of empty array with no initial value",
            node,
          );
        else {
          acc = element(0);
          start = 1;
        }
        for (let i = start; i < len; i++) acc = call(acc, element(i), i, arr);
        return acc;
      }
      case "sort": {
        // Interpreter-owned stable merge sort: the comparison SEQUENCE (and so
        // the fuel trace) must be deterministic across hosts — engine sort
        // internals are not part of the contract.
        const copy: unknown[] = [];
        for (let i = 0; i < len; i++) {
          this.chargeArrayWalk(node);
          this.pushRetained(copy, element(i));
        }
        const sorted = mergeSort(copy, sortCompare);
        for (let i = 0; i < len; i++) {
          arr[i] = this.edgeValue(sorted[i]);
          this.retainObjectEdge(arr, String(i), sorted[i]);
        }
        return arr;
      }
      case "toSorted": {
        // `sort`'s merge sort over a copy. As natively, holes read as `undefined`.
        const copy: unknown[] = [];
        for (let i = 0; i < len; i++) {
          this.chargeArrayWalk(node);
          this.pushRetained(copy, element(i));
        }
        const sorted = mergeSort(copy, sortCompare);
        const out: unknown[] = [];
        for (const value of sorted) this.pushEdge(out, value);
        this.alloc?.("array", out.length, node);
        return out;
      }
      case "findLast": {
        for (let i = len - 1; i >= 0; i--) {
          const value = element(i);
          if (truthy(call(value, i, arr))) return value;
        }
        return undefined;
      }
      case "findLastIndex": {
        for (let i = len - 1; i >= 0; i--) if (truthy(call(element(i), i, arr))) return i;
        return -1;
      }
      case "reduceRight": {
        // Unlike `findLast`, native `reduceRight` skips holes.
        const present = (index: number): boolean => {
          this.chargeArrayWalk(node);
          return this.recodeHostTrap(node, () => Object.hasOwn(arr, index));
        };
        let i = len - 1;
        let acc: unknown;
        if (args.length >= 2) acc = args[1];
        else {
          while (i >= 0 && !present(i)) i--;
          if (i < 0) {
            return this.raise(
              "TypeError",
              "Reduce of empty array with no initial value",
              "reduceRight of empty array with no initial value",
              node,
            );
          }
          acc = element(i--);
        }
        for (; i >= 0; i--) if (present(i)) acc = call(acc, element(i), i, arr);
        return acc;
      }
      default:
        return err("KST_INTERPRETED_FORM_UNSUPPORTED", `no method ${method} on array`, node);
    }
  }

  private setOwned(
    receiver: unknown,
    method: string,
    args: readonly unknown[],
    node: NormNode,
  ): unknown {
    if (!isAuthoredSetInstance(receiver)) {
      return err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `no method ${method} in SET_METHODS; iterate with for…of`,
        node,
      );
    }
    const container = receiver as object;
    switch (method) {
      case "has":
        return authoredSetHas(receiver, args[0]);
      case "add": {
        const present = authoredSetHas(receiver, args[0]) === true;
        authoredSetAdd(receiver, args[0]);
        if (!present && this.isTainted(args[0])) {
          const retained = this.retainedSetEdges.get(container) ?? new Set<unknown>();
          retained.add(args[0]);
          this.retainedSetEdges.set(container, retained);
        }
        if (this.isTainted(args[0])) this.taint(receiver);
        return receiver;
      }
      case "delete": {
        const deleted = authoredSetDelete(receiver, args[0]);
        if (deleted) {
          const retained = this.retainedSetEdges.get(container);
          retained?.delete(args[0]);
          if (retained?.size === 0) this.retainedSetEdges.delete(container);
        }
        return deleted;
      }
      case "clear":
        authoredSetClear(receiver);
        this.retainedSetEdges.delete(container);
        return undefined;
      default:
        return err(
          "KST_INTERPRETED_FORM_UNSUPPORTED",
          `no method ${method} in SET_METHODS; iterate with for…of`,
          node,
        );
    }
  }

  private mapOwned(
    receiver: unknown,
    method: string,
    args: readonly unknown[],
    node: NormNode,
  ): unknown {
    if (!isAuthoredMapInstance(receiver)) {
      return err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        `no method ${method} in MAP_METHODS; iterate with for…of`,
        node,
      );
    }
    const container = receiver as object;
    switch (method) {
      case "get":
        return this.readMapValue(container, args[0], authoredMapGet(receiver, args[0]));
      case "has":
        return authoredMapHas(receiver, args[0]);
      case "set": {
        const present = authoredMapHas(receiver, args[0]) === true;
        authoredMapSet(receiver, args[0], args[1]);
        this.retainMapEdge(container, args[0], args[1], present);
        if (this.isTainted(args[0]) || this.isTainted(args[1])) this.taint(receiver);
        return receiver;
      }
      case "delete": {
        const deleted = authoredMapDelete(receiver, args[0]);
        if (deleted) {
          const retained = this.retainedMapEdges.get(container);
          retained?.delete(args[0]);
          if (retained?.size === 0) this.retainedMapEdges.delete(container);
        }
        return deleted;
      }
      case "clear":
        authoredMapClear(receiver);
        this.retainedMapEdges.delete(container);
        return undefined;
      default:
        return err(
          "KST_INTERPRETED_FORM_UNSUPPORTED",
          `no method ${method} in MAP_METHODS; iterate with for…of`,
          node,
        );
    }
  }

  /**
   * UTC-explicit Date methods over the stored epoch. Host `Date` is used only
   * as specified civil-time arithmetic from a numeric epoch — never as the
   * authored instance, and never to read the host clock or locale.
   */
  private dateOwned(receiver: unknown, method: string, node: NormNode): unknown {
    const epoch = authoredDateEpochMs(receiver);
    if (epoch === undefined) {
      return err("KST_INTERPRETED_FORM_UNSUPPORTED", `no method ${method} in DATE_METHODS`, node);
    }
    switch (method) {
      case "getTime":
      case "valueOf":
        return epoch;
      case "toISOString": {
        if (!Number.isFinite(epoch)) {
          return this.raise(
            "RangeError",
            "Invalid time value",
            "Date.prototype.toISOString called on an invalid date",
            node,
          );
        }
        return new Date(epoch).toISOString();
      }
      case "getUTCFullYear":
        return new Date(epoch).getUTCFullYear();
      case "getUTCMonth":
        return new Date(epoch).getUTCMonth();
      case "getUTCDate":
        return new Date(epoch).getUTCDate();
      case "getUTCDay":
        return new Date(epoch).getUTCDay();
      case "getUTCHours":
        return new Date(epoch).getUTCHours();
      case "getUTCMinutes":
        return new Date(epoch).getUTCMinutes();
      case "getUTCSeconds":
        return new Date(epoch).getUTCSeconds();
      case "getUTCMilliseconds":
        return new Date(epoch).getUTCMilliseconds();
      default:
        return err("KST_INTERPRETED_FORM_UNSUPPORTED", `no method ${method} in DATE_METHODS`, node);
    }
  }

  /**
   * Interpreter-owned registered array methods. Do not call host
   * `Array.prototype.*`: those `Get` `constructor` / `@@species` (and
   * `concat`/`flat` also `Get` `@@isConcatSpreadable`) and — for the
   * remaining eleven — `Get` `length` on the receiver. `arr.length` is
   * that same `[[Get]]`; a Proxy planted getter would run with no
   * cap-call. Length is the own data descriptor
   * ({@link ownArrayLength}). Spreads only `Array.isArray` values.
   * Alloc matches the pre-ownership bill: ARRAY_ALLOCATING at result
   * length, `join` as a string, mutators/scalars uncharged. Each O(n)
   * walk (includes/indexOf/lastIndexOf/shift/unshift/reverse/join/
   * slice/fill/concat/flat/splice) charges one FuelMeter `array-walk`
   * step *inside* the visit, before the host step — same shape as ForOf
   * `iter-step`, not a post-loop lump and not alloc. Exhaustion must
   * stop the walk (spec 4.8). `chargeArrayWalk` throws InterpError;
   * recodeHostTrap passes that through unchanged so a budget abort
   * stays raw KST_FUEL_EXHAUSTED.
   */
  private chargeArrayWalk(node: NormNode): void {
    this.meter.chargeLabel("array-walk", FUEL_SURCHARGE.iterStep, node);
  }

  private arrayOwned(
    arr: unknown[],
    method: string,
    args: readonly unknown[],
    node: NormNode,
  ): unknown {
    if (method === "join") {
      return this.relaxed === undefined
        ? this.arrayJoin(arr, args, node)
        : this.realmJoin(arr, args, node);
    }
    const out = this.recodeHostTrap(node, () => {
      switch (method) {
        case "slice": {
          const len = ownArrayLength(arr);
          const start = args.length > 0 ? relativeIndex(toInteger(args[0], node), len) : 0;
          const end = args.length > 1 ? relativeIndex(toInteger(args[1], node), len) : len;
          const copy: unknown[] = [];
          for (let i = start; i < end; i++) {
            this.chargeArrayWalk(node);
            this.pushEdge(copy, this.readObjectEdge(arr, String(i), arr[i]));
          }
          return copy;
        }
        case "concat": {
          const copy: unknown[] = [];
          const recvLen = ownArrayLength(arr);
          for (let i = 0; i < recvLen; i++) {
            this.chargeArrayWalk(node);
            this.pushEdge(copy, this.readObjectEdge(arr, String(i), arr[i]));
          }
          for (const a of args) {
            if (Array.isArray(a)) {
              const alen = ownArrayLength(a);
              for (let i = 0; i < alen; i++) {
                this.chargeArrayWalk(node);
                this.pushEdge(copy, this.readObjectEdge(a, String(i), a[i]));
              }
            } else {
              this.chargeArrayWalk(node);
              this.pushEdge(copy, a);
            }
          }
          return copy;
        }
        case "flat": {
          const depth = args.length > 0 ? toInteger(args[0], node) : 1;
          const copy: unknown[] = [];
          this.flattenRetainedArrays(arr, depth, copy, node);
          return copy;
        }
        case "splice": {
          const len = ownArrayLength(arr);
          const actualStart = args.length > 0 ? relativeIndex(toInteger(args[0], node), len) : 0;
          let actualDeleteCount: number;
          if (args.length === 0) actualDeleteCount = 0;
          else if (args.length === 1) actualDeleteCount = len - actualStart;
          else {
            const dc = toInteger(args[1], node);
            actualDeleteCount = Math.min(Math.max(dc, 0), len - actualStart);
          }
          const items = args.length > 2 ? args.slice(2) : [];
          const insertCount = items.length;
          const removed: unknown[] = [];
          for (let i = 0; i < actualDeleteCount; i++) {
            this.chargeArrayWalk(node);
            const index = actualStart + i;
            this.pushEdge(removed, this.readObjectEdge(arr, String(index), arr[index]));
          }
          if (insertCount < actualDeleteCount) {
            for (let i = actualStart; i < len - actualDeleteCount; i++) {
              this.chargeArrayWalk(node);
              const sourceIndex = i + actualDeleteCount;
              this.writeArrayEdge(
                arr,
                i + insertCount,
                this.readObjectEdge(arr, String(sourceIndex), arr[sourceIndex]),
              );
            }
            const nextLength = len - actualDeleteCount + insertCount;
            arr.length = nextLength;
            this.truncateArrayEdges(arr, nextLength);
          } else if (insertCount > actualDeleteCount) {
            for (let i = len - actualDeleteCount; i > actualStart; i--) {
              this.chargeArrayWalk(node);
              const sourceIndex = i + actualDeleteCount - 1;
              this.writeArrayEdge(
                arr,
                i + insertCount - 1,
                this.readObjectEdge(arr, String(sourceIndex), arr[sourceIndex]),
              );
            }
          }
          for (let i = 0; i < insertCount; i++) {
            this.writeArrayEdge(arr, actualStart + i, items[i]);
          }
          return removed;
        }
        case "push": {
          let len = ownArrayLength(arr);
          for (let i = 0; i < args.length; i++) {
            this.writeArrayEdge(arr, len, args[i]);
            len++;
          }
          arr.length = len;
          return len;
        }
        case "pop": {
          const len = ownArrayLength(arr);
          if (len === 0) {
            arr.length = 0;
            return undefined;
          }
          const last = this.readObjectEdge(arr, String(len - 1), arr[len - 1]);
          arr.length = len - 1;
          this.truncateArrayEdges(arr, len - 1);
          return last;
        }
        case "shift": {
          const len = ownArrayLength(arr);
          if (len === 0) {
            arr.length = 0;
            return undefined;
          }
          const first = this.readObjectEdge(arr, "0", arr[0]);
          for (let k = 1; k < len; k++) {
            this.chargeArrayWalk(node);
            if (Object.hasOwn(arr, k)) {
              this.writeArrayEdge(arr, k - 1, this.readObjectEdge(arr, String(k), arr[k]));
            } else this.deleteArrayEdge(arr, k - 1);
          }
          arr.length = len - 1;
          this.truncateArrayEdges(arr, len - 1);
          return first;
        }
        case "unshift": {
          const len = ownArrayLength(arr);
          const argCount = args.length;
          if (argCount > 0) {
            for (let k = len; k > 0; k--) {
              this.chargeArrayWalk(node);
              if (Object.hasOwn(arr, k - 1)) {
                this.writeArrayEdge(
                  arr,
                  k + argCount - 1,
                  this.readObjectEdge(arr, String(k - 1), arr[k - 1]),
                );
              } else this.deleteArrayEdge(arr, k + argCount - 1);
            }
            for (let i = 0; i < argCount; i++) this.writeArrayEdge(arr, i, args[i]);
          }
          const newLen = len + argCount;
          arr.length = newLen;
          return newLen;
        }
        case "fill": {
          const len = ownArrayLength(arr);
          const value = args[0];
          const start = relativeIndex(toInteger(args[1], node), len);
          const end = args[2] === undefined ? len : relativeIndex(toInteger(args[2], node), len);
          for (let i = start; i < end; i++) {
            this.chargeArrayWalk(node);
            this.writeArrayEdge(arr, i, value);
          }
          return arr;
        }
        case "reverse": {
          const len = ownArrayLength(arr);
          let lo = 0;
          let hi = len - 1;
          while (lo < hi) {
            this.chargeArrayWalk(node);
            const loOwn = Object.hasOwn(arr, lo);
            const hiOwn = Object.hasOwn(arr, hi);
            if (loOwn && hiOwn) {
              const low = this.readObjectEdge(arr, String(lo), arr[lo]);
              const high = this.readObjectEdge(arr, String(hi), arr[hi]);
              this.writeArrayEdge(arr, lo, high);
              this.writeArrayEdge(arr, hi, low);
            } else if (loOwn) {
              this.writeArrayEdge(arr, hi, this.readObjectEdge(arr, String(lo), arr[lo]));
              this.deleteArrayEdge(arr, lo);
            } else if (hiOwn) {
              this.writeArrayEdge(arr, lo, this.readObjectEdge(arr, String(hi), arr[hi]));
              this.deleteArrayEdge(arr, hi);
            }
            lo++;
            hi--;
          }
          return arr;
        }
        case "includes": {
          const len = ownArrayLength(arr);
          if (len === 0) return false;
          const start = relativeIndex(args.length >= 2 ? toInteger(args[1], node) : 0, len);
          const cell = this.edgeValue(args[0]);
          const search = this.comparedValue(cell, node);
          for (let i = start; i < len; i++) {
            this.chargeArrayWalk(node);
            if (this.importAwareMatch(arr[i], cell, search, node, sameValueZero)) return true;
          }
          return false;
        }
        case "indexOf": {
          const len = ownArrayLength(arr);
          if (len === 0) return -1;
          const start = relativeIndex(args.length >= 2 ? toInteger(args[1], node) : 0, len);
          const cell = this.edgeValue(args[0]);
          const search = this.comparedValue(cell, node);
          for (let i = start; i < len; i++) {
            this.chargeArrayWalk(node);
            if (
              Object.hasOwn(arr, i) &&
              this.importAwareMatch(arr[i], cell, search, node, strictEqual)
            )
              return i;
          }
          return -1;
        }
        case "lastIndexOf": {
          const len = ownArrayLength(arr);
          if (len === 0) return -1;
          const n = args.length >= 2 ? toInteger(args[1], node) : len - 1;
          let k: number;
          if (n === Number.POSITIVE_INFINITY) k = len - 1;
          else if (n === Number.NEGATIVE_INFINITY) return -1;
          else if (n >= 0) k = Math.min(n, len - 1);
          else k = len + n;
          const cell = this.edgeValue(args[0]);
          const search = this.comparedValue(cell, node);
          for (let i = k; i >= 0; i--) {
            this.chargeArrayWalk(node);
            if (
              Object.hasOwn(arr, i) &&
              this.importAwareMatch(arr[i], cell, search, node, strictEqual)
            )
              return i;
          }
          return -1;
        }
        case "at": {
          const len = ownArrayLength(arr);
          const relative = args.length > 0 ? toInteger(args[0], node) : 0;
          const k = relative >= 0 ? relative : len + relative;
          if (k < 0 || k >= len) return undefined;
          return this.readObjectEdge(arr, String(k), arr[k]);
        }
        case "copyWithin": {
          const len = ownArrayLength(arr);
          const to = relativeIndex(toInteger(args[0], node), len);
          const from = relativeIndex(toInteger(args[1], node), len);
          const final = args[2] === undefined ? len : relativeIndex(toInteger(args[2], node), len);
          const count = Math.min(final - from, len - to);
          // As natively, an overlapping range copies from its end, and a hole copies as a hole.
          const backward = from < to && to < from + count;
          for (let n = 0; n < count; n++) {
            this.chargeArrayWalk(node);
            const offset = backward ? count - 1 - n : n;
            const source = from + offset;
            if (Object.hasOwn(arr, source)) {
              this.writeArrayEdge(
                arr,
                to + offset,
                this.readObjectEdge(arr, String(source), arr[source]),
              );
            } else this.deleteArrayEdge(arr, to + offset);
          }
          return arr;
        }
        case "toReversed": {
          const copy: unknown[] = [];
          for (let i = ownArrayLength(arr) - 1; i >= 0; i--) {
            this.chargeArrayWalk(node);
            this.pushEdge(copy, this.readObjectEdge(arr, String(i), arr[i]));
          }
          return copy;
        }
        case "toSpliced": {
          const len = ownArrayLength(arr);
          const start = args.length > 0 ? relativeIndex(toInteger(args[0], node), len) : 0;
          let skip: number;
          if (args.length === 0) skip = 0;
          else if (args.length === 1) skip = len - start;
          else skip = Math.min(Math.max(toInteger(args[1], node), 0), len - start);
          const copy: unknown[] = [];
          const pushRange = (from: number, to: number): void => {
            for (let i = from; i < to; i++) {
              this.chargeArrayWalk(node);
              this.pushEdge(copy, this.readObjectEdge(arr, String(i), arr[i]));
            }
          };
          pushRange(0, start);
          for (let i = 2; i < args.length; i++) this.pushEdge(copy, args[i]);
          pushRange(start + skip, len);
          return copy;
        }
        case "with": {
          const len = ownArrayLength(arr);
          const relative = args.length > 0 ? toInteger(args[0], node) : 0;
          const target = relative >= 0 ? relative : len + relative;
          if (target < 0 || target >= len) {
            return this.raise(
              "RangeError",
              `Invalid index : ${relative}`,
              `with index ${relative} is out of range for length ${len}`,
              node,
            );
          }
          const copy: unknown[] = [];
          for (let i = 0; i < len; i++) {
            this.chargeArrayWalk(node);
            this.pushEdge(
              copy,
              i === target ? args[1] : this.readObjectEdge(arr, String(i), arr[i]),
            );
          }
          return copy;
        }
        default:
          return err("KST_INTERPRETED_FORM_UNSUPPORTED", `no method ${method} on array`, node);
      }
    });
    if (
      (ARRAY_ALLOCATING.has(method) || RELAXED_ARRAY_ALLOCATING.has(method)) &&
      Array.isArray(out)
    ) {
      this.alloc?.("array", out.length, node);
    }
    return out;
  }

  /**
   * `join` charges each appended piece (separator plus element text) before
   * appending it, so the budget aborts before the engine's string-length limit;
   * the pieces sum to the result length, as one post-loop charge did. Host
   * reads are recoded; the charge is not, so a budget hook's throw propagates raw.
   */
  private arrayJoin(
    arr: unknown[],
    args: readonly unknown[],
    node: NormNode,
    elementText: (element: unknown) => string = (element) => this.scalarText(element, node),
    separatorText: (separator: unknown) => string = (separator) => this.scalarText(separator, node),
    /** After the separator converts, as engines check for a cycle: `false` joins as `""`. */
    enter?: () => boolean,
  ): string {
    // As natively, the length is read before the separator converts.
    const len = this.recodeHostTrap(node, () => ownArrayLength(arr));
    const sep = args.length === 0 || args[0] === undefined ? "," : separatorText(args[0]);
    if (enter !== undefined && !enter()) return "";
    let s = "";
    for (let i = 0; i < len; i++) {
      this.chargeArrayWalk(node);
      const text = this.recodeHostTrap(node, () => {
        const el = arr[i];
        return el === null || el === undefined ? "" : elementText(el);
      });
      const units = (i > 0 ? sep.length : 0) + text.length;
      if (units > 0) this.alloc?.("string", units, node);
      if (i > 0) s += sep;
      s += text;
    }
    return s;
  }

  /** Native ToString of a scalar (`asHostScalar`): a Symbol throws its TypeError, catchable. */
  private scalarText(value: unknown, node: NormNode): string {
    const scalar = asHostScalar(value, node);
    if (typeof scalar === "symbol")
      this.raise("TypeError", SYMBOL_STRING_MESSAGE, "a Symbol has no string conversion", node);
    return String(scalar);
  }

  // ── relaxed coercion ─────────────────────────────────────────────────────

  /**
   * Relaxed mode: native ToPrimitive. `Symbol.toPrimitive` is called with the hint when the object
   * has one, else `valueOf` and `toString` are tried in hint order and the first primitive result
   * wins; none gives the native TypeError. Members are read with native [[Get]], so an accessor a
   * host route defined runs as natively. An authored method runs as an interpreted call with the
   * object as `this`, on this run's frame, charged and depth-bounded like any call, and its throw
   * is catchable. A live value's own members run natively. An interpreted function refuses
   * KST_INTERPRETED_FORM_UNSUPPORTED: natively it converts to its source text, which the interpreted tier does not have.
   * A method reference converts as the native member it names (`function push() { [native code]
   * }`).
   */
  private toPrimitive(
    value: unknown,
    hint: "default" | "number" | "string",
    node: NormNode,
  ): unknown {
    let object = this.relaxedResolve(value, node);
    if (isPrimitive(object)) return object;
    // An interpreted function has no own conversion member (a write to it refuses KST_FROZEN_VALUE_MUTATED).
    if (isClosure(object))
      return err("KST_INTERPRETED_FORM_UNSUPPORTED", FUNCTION_TEXT_REFUSAL, node);
    if (isMethodRef(object)) object = this.detachedMethod(object, node);
    // A native conversion (a Date's `valueOf`, an array's `join`) reads the object.
    this.guardReadWhole(object);
    const exotic = this.native(node, () => Reflect.get(object as object, Symbol.toPrimitive));
    // A shaped function (a minted class) converts by its members here, as interpreted calls.
    if (exotic !== undefined && exotic !== null && exotic !== handleToPrimitive) {
      if (!this.isConversionCallable(exotic)) {
        const shown = isNonObject(exotic) ? `${typeof exotic} ${String(exotic)}` : typeOf(exotic);
        this.raise(
          "TypeError",
          `${shown} is not a function`,
          "Symbol.toPrimitive is not callable",
          node,
        );
      }
      const result = this.runConversion(exotic, object as object, [hint], node);
      if (isPrimitive(result)) return result;
    } else {
      for (const name of hint === "string" ? ["toString", "valueOf"] : ["valueOf", "toString"]) {
        const method = this.native(node, () => Reflect.get(object as object, name));
        if (!this.isConversionCallable(method)) continue;
        if (method === FUNCTION_TO_STRING && exotic === handleToPrimitive)
          return err("KST_INTERPRETED_FORM_UNSUPPORTED", FUNCTION_TEXT_REFUSAL, node);
        const result = this.runConversion(method, object as object, [], node);
        if (isPrimitive(result)) return result;
      }
    }
    return this.raise(
      "TypeError",
      "Cannot convert object to primitive value",
      "no conversion method returned a primitive",
      node,
    );
  }

  /** A conversion member native code would call: a host function, or an authored one's handle. */
  private isConversionCallable(member: unknown): boolean {
    return typeof member === "function" || isClosure(member) || isMethodRef(member);
  }

  /**
   * Call one conversion member on `receiver`. The realm's `Object.prototype.valueOf` returns the
   * receiver, and the realm's array `toString` and `join` on an interpreter-owned array join here
   * ({@link realmJoin}); a function an interpreter-owned value holds is its exposed closure.
   */
  private runConversion(
    member: unknown,
    receiver: object,
    args: readonly unknown[],
    node: NormNode,
  ): unknown {
    if (member === Object.prototype.valueOf) return receiver;
    const owned = Array.isArray(receiver) && !this.isLive(receiver);
    if (owned && member === Array.prototype.toString) {
      return this.arrayToString(receiver as unknown[], node);
    }
    if (owned && member === Array.prototype.join)
      return this.realmJoin(receiver as unknown[], [], node);
    const callee =
      typeof member === "function" ? (this.exposedClosures.get(member) ?? member) : member;
    if (isMethodRef(callee)) {
      return err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        "a bound stdlib method as a conversion method is not modelled on the interpreted tier",
        node,
      );
    }
    if (isClosure(callee)) {
      return this.relaxedResolve(
        this.invokeValue(callee, args, node, this.runState, receiver),
        node,
      );
    }
    return this.liveIn(this.native(node, () => Reflect.apply(callee as Function, receiver, args)));
  }

  /**
   * Relaxed mode: the realm's `Array.prototype.toString` on an interpreter-owned array. It calls
   * the array's `join` when callable, an own one included, else `Object.prototype.toString`.
   */
  private arrayToString(arr: unknown[], node: NormNode): unknown {
    const join = this.native(node, () => Reflect.get(arr, "join"));
    if (this.isConversionCallable(join)) return this.runConversion(join, arr, [], node);
    return this.native(node, () => Reflect.apply(Object.prototype.toString, arr, []));
  }

  /**
   * Relaxed mode: the realm's `Array.prototype.join` on an interpreter-owned array, run here so
   * each element charges a walk step and its string before it is appended, and converts by
   * {@link stringOf}. An array already being joined joins as `""` after its separator converts,
   * as engines do. Each nesting level counts {@link JOIN_NESTING_DEPTH} toward the tree-walk depth
   * (KST_EVALUATION_DEPTH_EXCEEDED).
   */
  private realmJoin(arr: unknown[], args: readonly unknown[], node: NormNode): string {
    return this.joinOnce(arr, node, (enter) =>
      this.arrayJoin(
        arr,
        args,
        node,
        (element) => this.stringOf(this.relaxedEdgeRead(element), node),
        (separator) => this.stringOf(separator, node),
        enter,
      ),
    );
  }

  /**
   * Relaxed mode: run one interpreted join of `arr` (`join`, `toLocaleString`). `enter`, called
   * once the separator converted, answers `false` when `arr` is already being joined, else
   * refuses a join crossing a host conversion ({@link refuseCrossedJoin}) and puts `arr` on the
   * join stack until `run` returns.
   */
  private joinOnce(arr: unknown[], node: NormNode, run: (enter: () => boolean) => string): string {
    if (this.evalDepth + JOIN_NESTING_DEPTH > MAX_EVAL_DEPTH) {
      return err(
        "KST_EVALUATION_DEPTH_EXCEEDED",
        `nesting depth exceeded (${MAX_EVAL_DEPTH}) at array join`,
        node,
      );
    }
    this.evalDepth += JOIN_NESTING_DEPTH;
    let entered = false;
    try {
      return run(() => {
        if (JOINING.has(arr)) return false;
        for (const call of HOST_RECEIVER_CALLS) this.refuseCrossedJoin(arr, call, node);
        JOINING.add(arr);
        entered = true;
        return true;
      });
    } finally {
      if (entered) JOINING.delete(arr);
      this.evalDepth -= JOIN_NESTING_DEPTH;
    }
  }

  /**
   * Relaxed mode: the engine's join stack and {@link JOINING} do not see each other, so an engine
   * join and an interpreted join of one array, nested in either order, would each join it in
   * full, where natively the inner one answers `""`. With `const a = [1]; a.push({ toString() {
   * return a.join(); } })`, `String(a)` would be `"1,1,"` where native gives `"1,"`. Both orders
   * refuse KST_INTERPRETED_FORM_UNSUPPORTED: an interpreted join of `arr` while host code converts `call.receiver`, an
   * element of `arr` or of an interpreter-owned array nested in it (here), and a host call
   * reaching an array an interpreted join is running ({@link refuseHostJoining}).
   */
  private refuseCrossedJoin(arr: unknown[], call: HostReceiverCall, node: NormNode): void {
    if (
      this.recodeHostTrap(node, () => joinReaches(arr, call.receiver, (a) => !this.isLive(a))) &&
      call.owner.isHostConversion(call.closure, call.receiver)
    )
      this.refuseJoinCrossing(node);
  }

  /**
   * Relaxed mode: KST_INTERPRETED_FORM_UNSUPPORTED when a host call's receiver or arguments reach an array an interpreted
   * join is running, itself or nested in interpreter-owned arrays ({@link refuseCrossedJoin}).
   */
  private refuseHostJoining(values: readonly unknown[], node: NormNode): void {
    const owned = (array: unknown[]): boolean => !this.isLive(array);
    for (const value of values) {
      if (!Array.isArray(value) || !owned(value)) continue;
      for (const array of JOINING)
        if (value === array || this.recodeHostTrap(node, () => joinReaches(value, array, owned)))
          this.refuseJoinCrossing(node);
    }
  }

  /**
   * An interpreter-owned error record (strict `new Error()`, an error the interpreter raised) has
   * no `stack`, where a native error has one, so reading it or testing it with `in` refuses
   * KST_INTERPRETED_FORM_UNSUPPORTED.
   */
  private refuseErrorRecordStack(value: object, node: NormNode): void {
    if (isAuthoredErrorInstance(value) || isBindingError(value))
      err(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        "an interpreted error has no stack on the interpreted tier",
        node,
      );
  }

  /**
   * Relaxed mode: an exposed function's own `Symbol.toPrimitive` ({@link handleToPrimitive}) is
   * the interpreter's, where natively the function has none, so interpreted code reading it,
   * testing it with `in` or listing it refuses KST_INTERPRETED_FORM_UNSUPPORTED.
   */
  private refuseHandleToPrimitive(node: NormNode): never {
    return err(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      "an interpreted function's Symbol.toPrimitive is the interpreted tier's own; native functions have none",
      node,
    );
  }

  private refuseJoinCrossing(node: NormNode): never {
    return err(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      "an engine join and an interpreted join of one array nest; the engine's join cycle check does not see the interpreter's",
      node,
    );
  }

  /**
   * Relaxed mode: native ToString. A Symbol throws its TypeError; an object converts by
   * {@link toPrimitive} with hint `string`. An interpreted function refuses KST_INTERPRETED_FORM_UNSUPPORTED: its native
   * text would be the interpreter's own wrapper source.
   */
  private stringOf(value: unknown, node: NormNode): string {
    const resolved = this.relaxedResolve(value, node);
    if (typeof resolved === "string") return resolved;
    const primitive = this.toPrimitive(resolved, "string", node);
    if (typeof primitive === "symbol")
      this.raise("TypeError", SYMBOL_STRING_MESSAGE, "a Symbol has no string conversion", node);
    return String(primitive);
  }

  /**
   * Relaxed mode: native ToNumeric, so a Symbol throws before the other operand converts. An
   * interpreted function keeps its KST_INTERPRETED_FORM_UNSUPPORTED refusal.
   */
  private numericOf(value: unknown, node: NormNode): unknown {
    const primitive = this.toPrimitive(value, "number", node);
    if (typeof primitive === "bigint") return primitive;
    return this.nativeBuiltin(node, () => Number(primitive));
  }

  /**
   * A unary `-` or `+` operand: relaxed mode converts an object with the `number` hint; strict
   * refuses it KST_INTERPRETED_FORM_UNSUPPORTED.
   */
  private numberOperand(value: unknown, node: NormNode): unknown {
    return this.relaxed === undefined
      ? asHostScalar(value, node)
      : this.toPrimitive(value, "number", node);
  }

  /**
   * A template substitution's text. Relaxed mode converts by native ToString ({@link stringOf});
   * strict converts by `toDisplayString`.
   */
  private templateText(value: unknown, node: NormNode): string {
    return this.relaxed === undefined ? this.displayText(value, node) : this.stringOf(value, node);
  }

  // ── native op safety net ──────────────────────────────────────────────────

  /**
   * Relaxed mode: operands as the operator's native conversion leaves them, left first. `+` and
   * loose equality take ToPrimitive with no hint, relational operators the `number` hint, and
   * arithmetic ToNumeric, so a Symbol throws before the right operand converts. Loose equality
   * converts only an object compared with a primitive other than `null` and `undefined`. An
   * interpreted function refuses KST_INTERPRETED_FORM_UNSUPPORTED ({@link toPrimitive}).
   */
  private relaxedOperands(
    node: NormNode,
    op: string,
    l: unknown,
    r: unknown,
  ): readonly [unknown, unknown] {
    switch (op) {
      case "+": {
        const lp = this.toPrimitive(l, "default", node);
        return [lp, this.toPrimitive(r, "default", node)];
      }
      case "-":
      case "*":
      case "/":
      case "%":
      case "&":
      case "|":
      case "^":
      case "<<":
      case ">>":
      case ">>>":
      case "**": {
        const ln = this.numericOf(l, node);
        return [ln, this.numericOf(r, node)];
      }
      case "<":
      case "<=":
      case ">":
      case ">=": {
        const lp = this.toPrimitive(l, "number", node);
        return [lp, this.toPrimitive(r, "number", node)];
      }
      case "==":
      case "!=":
        if (isPrimitive(l) === isPrimitive(r) || l === null || l === undefined) return [l, r];
        if (r === null || r === undefined) return [l, r];
        return isPrimitive(l)
          ? [l, this.toPrimitive(r, "default", node)]
          : [this.toPrimitive(l, "default", node), r];
      default:
        return [l, r];
    }
  }

  private binary(node: NormNode, op: string, l: unknown, r: unknown): unknown {
    if (this.relaxed === undefined || (isPrimitive(l) && isPrimitive(r))) {
      return this.applyBinary(node, op, l, r);
    }
    const [lp, rp] = this.relaxedOperands(node, op, l, r);
    return this.applyBinary(node, op, lp, rp);
  }

  /** `binary` on operands already converted as the operator's native conversion leaves them. */
  private applyBinary(node: NormNode, op: string, l: unknown, r: unknown): unknown {
    return this.nativeBuiltin(node, () => {
      switch (op) {
        case "+": {
          const lp = isPrimitive(l) ? l : this.displayText(l, node);
          const rp = isPrimitive(r) ? r : this.displayText(r, node);
          return (lp as number) + (rp as number);
        }
        case "-":
          return (asHostScalar(l, node) as number) - (asHostScalar(r, node) as number);
        case "*":
          return (asHostScalar(l, node) as number) * (asHostScalar(r, node) as number);
        case "/":
          return (asHostScalar(l, node) as number) / (asHostScalar(r, node) as number);
        case "%":
          return (asHostScalar(l, node) as number) % (asHostScalar(r, node) as number);
        case "&":
          return (asHostScalar(l, node) as number) & (asHostScalar(r, node) as number);
        case "|":
          return (asHostScalar(l, node) as number) | (asHostScalar(r, node) as number);
        case "^":
          return (asHostScalar(l, node) as number) ^ (asHostScalar(r, node) as number);
        case "<<":
          return (asHostScalar(l, node) as number) << (asHostScalar(r, node) as number);
        case ">>":
          return (asHostScalar(l, node) as number) >> (asHostScalar(r, node) as number);
        case ">>>":
          return (asHostScalar(l, node) as number) >>> (asHostScalar(r, node) as number);
        case "**":
          return (asHostScalar(l, node) as number) ** (asHostScalar(r, node) as number);
        case "<":
          return (asHostScalar(l, node) as number) < (asHostScalar(r, node) as number);
        case "<=":
          return (asHostScalar(l, node) as number) <= (asHostScalar(r, node) as number);
        case ">":
          return (asHostScalar(l, node) as number) > (asHostScalar(r, node) as number);
        case ">=":
          return (asHostScalar(l, node) as number) >= (asHostScalar(r, node) as number);
        // eslint-disable-next-line eqeqeq
        case "==":
          return abstractLooseEqual(l, r, node);
        // eslint-disable-next-line eqeqeq
        case "!=":
          return !abstractLooseEqual(l, r, node);
        case "===":
          return l === r;
        case "!==":
          return l !== r;
        case "in": {
          if (GUARD.active?.mode === "rerun" && typeof r === "object" && r !== null)
            GUARD.active.readKey(
              r,
              toPropertyKey(l, node, this.relaxed !== undefined),
              this.guardHostValue(r),
            );
          if (this.isLive(r)) {
            const key = toPropertyKey(l, node, this.relaxed !== undefined);
            if (key === Symbol.toPrimitive && isShapedHandle(r)) this.refuseHandleToPrimitive(node);
            return Reflect.has(r as object, key);
          }
          if (r === null || typeof r !== "object") {
            const detail = "'in' requires an object operand";
            // A function is an object natively, so it stays the refusal.
            if (isNonObject(r)) {
              this.raise(
                "TypeError",
                `Cannot use 'in' operator to search for '${nativeMessageValue(l)}' in ${nativeMessageValue(r)}`,
                detail,
                node,
              );
            }
            return err("KST_INTERPRETED_FORM_UNSUPPORTED", detail, node);
          }
          const key = toPropertyKey(l, node, this.relaxed !== undefined);
          return this.recodeHostTrap(node, () => this.hasMember(r, key, node));
        }
        case "instanceof":
          // Relaxed mode: a live host constructor answers ordinary `instanceof`
          // (Solid checks `e instanceof NotReadyError`).
          if (typeof r === "function" && this.isLive(r)) return l instanceof r;
          if (isNonObject(r)) {
            this.raise(
              "TypeError",
              "Right-hand side of 'instanceof' is not an object",
              "instanceof has no constructable operands in the v0.1 slice",
              node,
            );
          }
          return err(
            "KST_INTERPRETED_FORM_UNSUPPORTED",
            "instanceof has no constructable operands in the v0.1 slice",
            node,
          );
        default:
          return err("KST_INTERPRETER_EVALUATION_INVALID", `unknown binary ${op}`, node);
      }
    });
  }

  /**
   * `key in value` for an interpreter-owned object: an own key, else what native code finds on its
   * prototype. A Symbol answers natively. A string key native code finds answers as reading it
   * does: `true` for a member this profile models, the read's refusal for a gap or a forbidden key
   * (`"constructor" in {}`), and KST_INTERPRETED_FORM_UNSUPPORTED for a member the interpreted tier does not model. So
   * `"toString" in {}` and `"map" in []` are `true` in relaxed code, and the first refuses in
   * strict code, which has no record `toString`.
   */
  private hasMember(value: object, key: string | symbol, node: NormNode): boolean {
    if (Object.hasOwn(value, key)) return true;
    if (key === "stack") this.refuseErrorRecordStack(value, node);
    const fn = isClosure(value) || isMethodRef(value);
    const holder: object =
      fn || isAuthoredInstance(value) ? (nativeHolderOf(value)?.[0] ?? Object.prototype) : value;
    if (typeof key === "symbol") return key in holder;
    if (fn && key === "prototype") {
      if (isMethodRef(value) || closureSlots(value as Closure).withoutPrototype) return false;
    } else if (!(key in holder)) return false;
    if (this.readProperty(value, key, node) !== undefined) return true;
    return err(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      `'${key}' in ${describeRuntimeValue(value)}: the interpreted tier does not model this member`,
      node,
    );
  }

  /** `native` for a built-in evaluated on interpreter values (exit (3b)). */
  private nativeBuiltin<T>(node: NormNode, fn: () => T): T {
    return this.native(node, fn, "builtin");
  }

  /** Wraps host-level throws as stable-coded diagnostics. Four exits:
   *  (0) a InterpretedException is an interpreted throw crossing a host frame —
   *  pass through UNCHANGED. This arm is reachable today, not defensive:
   *  a host capability that throws, and a host-function callback to a
   *  higher-order array method (`[1,2,3].filter(hostCb)` → `invokeValue` →
   *  here). `ARRAY_HIGHER_ORDER` still routes *interpreted* Closures through
   *  the interpreter-owned loop; it is the *host-function* callback that
   *  hits this arm. Recoding a real InterpretedException to KST_INTERPRETED_FORM_UNSUPPORTED would turn
   *  an interpreted throw into a host abort.
   *  (1) an InterpError is ours already — pass through by WeakSet identity;
   *  (1b) a HostDiagnostic we already minted — same. `instanceof` is not
   *  used on this binding: OrdinaryHasInstance walks `[[GetPrototypeOf]]`,
   *  which a Proxy forges (`return HostDiagnostic.prototype`) or throws.
   *  (2) a DIAGNOSTIC-SHAPED host throw (a `code` of diagnostics.md's `KST_`
   *  form + a valid `fault`) is RE-MINTED interp-side — only {code, fault,
   *  repair} are copied. Each field is `[[Get]]`'d ONCE into a local and the
   *  local is validated (`isDiagnosticCode` + fault enum) before mint. A second
   *  `[[Get]]` of the same field is the TOCTOU that let a Proxy probe as
   *  a code name and lift as `"HACKED"` / `""` / an interp-owned code.
   *  {@link HostDiagnostic} carries the node locus; the host object
   *  (prototype chain, message, stack, extra props) NEVER crosses the seam:
   *  structural confinement (#69, stable codes + typed repair). A genuine
   *  foreign diagnostic (e.g. KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS) remints. Codes in
   *  {@link INTERP_OWNED_CODES} are code-space collisions — a capability is not
   *  privileged to mint them, and a forged `KST_FUEL_EXHAUSTED` must not impersonate a fuel
   *  quarantine — so they fall through to (3).
   *  (2b) a host stack overflow (`isHostStackOverflow`, any realm) refuses
   *  uncatchably as KST_HOST_STACK_EXHAUSTED in every mode, before (3) could hand it to
   *  authored `catch` in relaxed mode.
   *  (3) anything else (a raw host Error, a foreign `code`) still flattens to the
   *  generic KST_INTERPRETED_FORM_UNSUPPORTED with a fixed literal message — never `String(e)` — except
   *  (3b): when `caller` is `"builtin"` (an operator, rostered constructor,
   *  registered stdlib function or string/number/array method evaluated on
   *  interpreter values), a strict realm `TypeError`, `RangeError`,
   *  `SyntaxError` or `URIError` that is neither a stack overflow nor an engine
   *  limit is raised catchable with its own data `message`, as native JS throws
   *  it (`builtinErrorParts`). A capability call, an injected host function or
   *  a descriptor read passes `"host"`: its uncoded throw is a Karst defect.
   *  Every read of the untrusted value sits in one inner try whose catch
   *  falls through to (3) without reading, coercing, or `instanceof`-ing
   *  what it caught. A throwing `repair` getter is that catch: it drops a
   *  valid `code`/`fault` to KST_INTERPRETED_FORM_UNSUPPORTED. `isRepairShaped` would drop only the
   *  repair; the divergence is deliberate. */
  private native<T>(node: NormNode, fn: () => T, caller: "builtin" | "host" = "host"): T {
    try {
      return fn();
    } catch (e) {
      if (isInterpretedException(e)) throw e; // interpreted throw crossing a host frame
      if (isAllocHookThrow(e)) throw e; // the run's allocation budget, as thrown
      if (isInterpError(e)) throw e; // already coded by us
      if (isHostDiagnostic(e) || isInterpreterHostAbort(e)) throw e; // already minted by us
      this.refuseHostStackOverflow(e, node);
      let shaped: { code: string; fault: "user" | "system"; repair?: unknown } | undefined;
      const msg = "uncoded host throw";
      try {
        if (e !== null && (typeof e === "object" || typeof e === "function")) {
          // Read-once-then-validate: the value we mint from is the value we
          // just [[Get]]'d. Do not call isDiagnosticShaped(e) — that is a
          // first get we would then throw away.
          const rec = e as { code?: unknown; fault?: unknown; repair?: unknown };
          const code = rec.code;
          const fault = rec.fault;
          if (
            isDiagnosticCode(code) &&
            !INTERP_OWNED_CODES.has(code) &&
            (fault === "user" || fault === "system")
          ) {
            const lifted: { code: string; fault: "user" | "system"; repair?: unknown } = {
              code,
              fault,
            };
            const repair = rec.repair;
            if (isRepairShaped(repair)) {
              lifted.repair = {
                id: repair.id,
                params: { add: [...repair.params.add], remove: [...repair.params.remove] },
              };
            }
            shaped = lifted;
          }
        }
      } catch {
        // hostile [[Get]] / revoked target / throwing `repair` getter —
        // keep defaults; do not inspect. A valid code/fault paired with a
        // throwing repair getter therefore remints KST_INTERPRETED_FORM_UNSUPPORTED. Deliberate:
        // this catch reads nothing. isRepairShaped's
        // documented behaviour ("malformed repair is dropped, code/fault
        // still pass") does not apply to a trap that throws.
      }
      if (shaped) {
        throw new HostDiagnostic(shaped, node);
      }
      if (this.relaxedIdentity) {
        if (caller === "builtin") markBuiltinThrow(e, node);
        throw new InterpretedException(this.liveIn(e), node);
      }
      const builtin = caller === "builtin" ? builtinErrorParts(e) : undefined;
      if (builtin !== undefined) {
        const { name, message } = builtin;
        return this.raise(name, message, `${name}: ${message}`, node);
      }
      return err("KST_INTERPRETED_FORM_UNSUPPORTED", msg, node);
    }
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────

const truthy = (v: unknown): boolean => !!v;

/** Relaxed mode: host constructors for authored errors by `name`. */
const HOST_ERROR_CONSTRUCTORS: ReadonlyMap<string, ErrorConstructor> = new Map<
  string,
  ErrorConstructor
>([
  ["Error", Error],
  ["TypeError", TypeError],
  ["RangeError", RangeError],
  ["ReferenceError", ReferenceError],
  ["SyntaxError", SyntaxError],
  ["EvalError", EvalError],
  ["URIError", URIError],
]);

const jsxStatic = (
  value: unknown,
  scoped: boolean,
  literal: boolean,
  jsx = false,
): RelaxedJsxValue =>
  Object.freeze({
    kind: "static" as const,
    value,
    scoped,
    literal,
    ...(jsx ? { jsx: true as const } : {}),
  });

const isJsxNode = (node: NormNode): boolean => node.kind === "Element" || node.kind === "Fragment";

/**
 * Babel `isComponent`: uppercase or non-letter first character, or a member
 * tag. The one predicate for "this Element tag names a binding" (the linker's
 * tag references use it too).
 */
export const isJsxComponentTag = (tag: string): boolean =>
  (tag[0] !== undefined && tag[0].toLowerCase() !== tag[0]) ||
  tag.includes(".") ||
  /[^a-zA-Z]/.test(tag[0] ?? "");

/** Babel `isFunctionShapedHole`: a function literal child, `as` and `!` wrappers peeled. */
function isFunctionShapedHole(node: NormNode): boolean {
  let current = node;
  for (
    let operand = assertionOperand(current);
    operand !== undefined;
    operand = assertionOperand(current)
  ) {
    current = operand;
  }
  return current.kind === "Arrow" || current.kind === "FunctionExpr";
}

/**
 * An exposed function's `Symbol.toPrimitive`: native OrdinaryToPrimitive, except that reaching
 * `Function.prototype.toString` refuses KST_INTERPRETED_FORM_UNSUPPORTED. Native code converts an interpreted function to
 * its source text, which the interpreted tier does not have, and the exposed function's own text
 * is the interpreter's. ToPrimitive reads this member first, so every host conversion of the
 * exposed function refuses, however it reached the host: `String(f)`, `String([f])`,
 * `[f].map(String)`, `encodeURIComponent(f)`, `new URLSearchParams({ f })`. A class's own static
 * `toString` or `valueOf` runs as natively.
 */
function handleToPrimitive(this: Function, hint: unknown): unknown {
  for (const name of hint === "string" ? ["toString", "valueOf"] : ["valueOf", "toString"]) {
    const method: unknown = Reflect.get(this, name);
    if (typeof method !== "function" || method === OBJECT_VALUE_OF) continue;
    if (method === FUNCTION_TO_STRING)
      throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", FUNCTION_TEXT_REFUSAL);
    const result: unknown = Reflect.apply(method, this, []);
    if (isPrimitive(result)) return result;
  }
  throw new TypeError("Cannot convert object to primitive value");
}

/** {@link handleToPrimitive} as an exposed function's own member, non-writable like native. */
const HANDLE_TO_PRIMITIVE_DESCRIPTOR: PropertyDescriptor = Object.freeze({
  value: handleToPrimitive,
  writable: false,
  enumerable: false,
  configurable: true,
});

/** The operand of `x as T` or `x!` (`NonNull`), else undefined. */
export function assertionOperand(node: NormNode): NormNode | undefined {
  if (AsExpr.is(node)) return AsExpr.operand(node);
  if (NonNull.is(node)) return NonNull.operand(node);
  return undefined;
}

/** The fuel row of a call site: a chain call, else a `Call`. */
const callFuelKind = (node: NormNode): "Call" | "ChainCall" =>
  node.kind === "ChainCall" ? "ChainCall" : "Call";

/**
 * A statement list read by index: a `Block` or the `Module` root given to `run`. A `Module` may
 * end with an assembly record, which is no statement; none reaches the interpreter, because the
 * linked unit bodies it runs for project and program modules omit the record.
 */
type StatementList = NormNodeOf<"Block"> | NormNodeOf<"Module">;

const statementCount = (list: StatementList): number =>
  list.kind === "Block" ? Block.statementCount(list) : Module.statementCount(list);

const statementAt = (list: StatementList, i: number): NormNode =>
  list.kind === "Block" ? Block.statement(list, i) : Module.statement(list, i);

/** A `const` declaration stores no initializer: refuse instead of binding `undefined`. */
function refuseMissingConstInitializer(node: NormNode): never {
  return err(
    "KST_INTERPRETER_EVALUATION_INVALID",
    "a const declaration without an initializer cannot be evaluated",
    node,
  );
}

/** A declaration on the resumable path stores no initializer, so there is no `await` to run. */
function refuseMissingInitializer(node: NormNode): never {
  return err(
    "KST_INTERPRETER_EVALUATION_INVALID",
    "a declaration without an initializer cannot be evaluated on the resumable path",
    node,
  );
}

/**
 * Strict Element defense in depth: a hand-built node has its kind's local schema shape (atom
 * count and values, child count and child kinds). Component context admits a `Fragment` child,
 * which evaluation refuses with its own diagnostic.
 */
function wellShaped(node: NormNode): boolean {
  return localShapeRefusal(node, "component") === null;
}

/** A `case` or `default` clause's statements. */
function switchClauseStatements(clause: NormNode): readonly NormNode[] {
  if (Case.is(clause)) return Case.statements(clause);
  if (Default.is(clause)) return Default.statements(clause);
  return err(
    "KST_INTERPRETER_EVALUATION_INVALID",
    `unexpected switch clause ${clause.kind}`,
    clause,
  );
}

/** The names a `for` statement's `let` declarations bind: each iteration gets fresh bindings. */
function forPerIterationNames(declarations: readonly NormNodeOf<"VarDecl">[]): readonly string[] {
  return declarations
    .filter((declaration) => VarDecl.declKind(declaration) === "let")
    .flatMap((declaration) => bindingNames(VarDecl.target(declaration)));
}

/**
 * A function's parameter names and nodes, as a `Closure` takes them. A destructured or rest
 * parameter (`PatternParam`) has no name and binds from its node; a `this` parameter takes no
 * argument and is left out.
 */
export function closureParameters(list: NormNodeOf<"ParamList">): {
  readonly params: readonly string[];
  readonly paramNodes: readonly NormNode[];
} {
  const paramNodes = callParams(list);
  const params = paramNodes.map((param) => (Param.is(param) ? Param.name(param) : ""));
  return { params, paramNodes };
}

/** An Element's attributes, ref and content (`Element` accessors). */
interface ElementParts {
  readonly attrs: readonly (NormNode & { readonly kind: "Attr" | "SpreadAttr" })[];
  readonly ref: (NormNode & { readonly kind: "RefWire" }) | undefined;
  readonly content: readonly NormNode[];
}

/**
 * Strict validation only: the certified parts are kept for strict evaluation, so evaluation reads
 * exactly what validation checked. The relaxed path reads the accessors in place.
 */
function elementParts(node: NormNodeOf<"Element">): ElementParts {
  return { attrs: Element.attrs(node), ref: Element.ref(node), content: Element.content(node) };
}

const isNullish = (v: unknown): v is null | undefined => v === null || v === undefined;

/** `construct` trap of the `isConstructor` probe: never reaches the probed value. */
const CONSTRUCT_PROBE: ProxyHandler<Function> = { construct: () => CONSTRUCT_PROBE };

/** IsConstructor: a Proxy has `[[Construct]]` exactly when its target does. */
function isConstructor(value: unknown): boolean {
  if (typeof value !== "function") return false;
  try {
    Reflect.construct(new Proxy(value, CONSTRUCT_PROBE), []);
    return true;
  } catch {
    return false;
  }
}

/** A member access by dot or by string-literal index (`x.k`, `x["k"]`). */
function literalKeyAccess(node: NormNode): boolean {
  if (node.kind === "Member" || node.kind === "ChainMember" || node.kind === "PropRead")
    return true;
  if (Index.is(node)) return Index.index(node).kind === "StrLit";
  if (ChainIndex.is(node)) return ChainIndex.index(node).kind === "StrLit";
  return false;
}

const isPrimitive = (v: unknown): boolean =>
  v === null || (typeof v !== "object" && typeof v !== "function");

/**
 * Safe replacement for host ToPrimitive / ToNumber / ToString on a value
 * about to enter a host operator. Strict operators use it; relaxed operators
 * convert by native ToPrimitive (`Interpreter.toPrimitive`), and relaxed stdlib
 * arguments still use it.
 *
 * Refuse, do not route `valueOf`/`toString`/`toJSON` through invokeValue.
 * Why: capabilities are injected, never discovered. Finding a planted
 * function on an object and calling it — even metered, even frozen — is
 * still discovery. The interpreter already refuses this class of coercion
 * in `toDisplayString` (binary `+`, templates) and `toPropertyKey`. Date
 * is an object, so `+date` is refused here; no Date-shaped second fence.
 *
 * An injected host function planted as `valueOf` is therefore never
 * invoked by `+`, `-`, relational ops, `==`/`!=`, or a scalar stdlib arg
 * (including the ToInteger slots of registered array methods).
 *
 * An explicit capability call may ToPrimitive its argument inside the
 * capability's own body; that is the capability doing its job, not a
 * discovery path. That carve-out does not excuse registered stdlib
 * methods (`slice`/`concat`/`at`/`splice`/`fill`/`flat`/`indexOf`/
 * `lastIndexOf`/`includes`/`sort`): those are not the capability's body.
 * Registered array methods are interpreter-owned (no host
 * `Array.prototype.*`); their start/end/depth/deleteCount/fromIndex
 * slots still go through asHostScalar.
 */
const HOST_SCALAR_MSG = "cannot coerce object to host scalar";

/** A property write target: its receiver and key, evaluated before the value. */
type PropertyWriteReference = {
  readonly kind: "property";
  readonly object: unknown;
  readonly key: PropertyKey;
};

/** `object.#name` as a write target. */
type PrivateWriteReference = {
  readonly kind: "private";
  readonly object: unknown;
  readonly name: PrivateName;
};

/** A write target that is not a binding. */
type TargetWriteReference = PropertyWriteReference | PrivateWriteReference;

/** A non-identifier write target; a relaxed PropRead may name a template binding. */
type WriteReference = { readonly kind: "binding"; readonly name: string } | TargetWriteReference;

interface WriteResult {
  readonly stored: unknown;
  readonly result: unknown;
}

const written = (value: unknown): WriteResult => ({ stored: value, result: value });

/** An array pattern's source, read one element at a time (`withPatternItems`). */
interface PatternItems {
  /** The next item; `undefined` past the end. */
  readonly item: () => unknown;
  /** Step past a hole. */
  readonly skip: () => void;
  /** Every remaining item, in a fresh array; `slot` is the rest element charged per item. */
  readonly rest: (slot: NormNode) => unknown[];
}

function asHostScalar(
  v: unknown,
  node: NormNode,
): string | number | boolean | bigint | symbol | null | undefined {
  if (v !== null && (typeof v === "object" || typeof v === "function")) {
    return err("KST_INTERPRETED_FORM_UNSUPPORTED", HOST_SCALAR_MSG, node);
  }
  return v as string | number | boolean | bigint | symbol | null | undefined;
}

/** Host ToInteger, after asHostScalar so a planted valueOf is never invoked. */
function toInteger(v: unknown, node: NormNode): number {
  const n = Number(asHostScalar(v, node));
  if (Number.isNaN(n) || n === 0) return 0;
  if (!Number.isFinite(n)) return n;
  return Math.trunc(n);
}

/**
 * Exact result length of `repeat`, `padStart` or `padEnd` on `receiver`, so the
 * allocation charge lands before the engine materializes or refuses the string
 * (an engine limit such as V8's `Invalid string length` differs across engines;
 * the budget does not). The count is the first argument after the native
 * coercion: ToNumber, then ToIntegerOrInfinity (`NaN` is 0, fractions truncate),
 * then for the pads ToLength; a pad with an empty fill string returns the
 * receiver. Coercion is mirrored only on primitives, whose ToNumber and ToString
 * run no authored code. `undefined` where the native call throws instead of
 * returning: a negative or infinite `repeat` count ("Invalid count value"), a
 * BigInt or Symbol count, a Symbol fill string that is used, or a non-scalar
 * argument (`stdlibCall` refuses it). The caller then charges the result after
 * the call, as for other string methods.
 */
function amplifiedLength(
  receiver: string,
  method: string,
  args: readonly unknown[],
): number | undefined {
  if (method !== "repeat" && method !== "padStart" && method !== "padEnd") return undefined;
  if (args.some((a) => a !== null && (typeof a === "object" || typeof a === "function"))) {
    return undefined;
  }
  const raw = args[0];
  if (typeof raw === "bigint" || typeof raw === "symbol") return undefined;
  const n = Number(raw);
  // `+ 0` folds -0 (from a count in (-1, 0)) to 0.
  const count = Number.isNaN(n) ? 0 : Math.trunc(n) + 0;
  if (method === "repeat") {
    if (count < 0 || count === Number.POSITIVE_INFINITY) return undefined;
    // A finite count can still overflow the product; the charge is capped like the pads'.
    return Math.min(receiver.length * count, Number.MAX_SAFE_INTEGER);
  }
  const target = Math.min(Math.max(count, 0), Number.MAX_SAFE_INTEGER);
  if (target <= receiver.length) return receiver.length;
  const fill = args[1];
  if (fill === "") return receiver.length;
  return typeof fill === "symbol" ? undefined : target;
}

/**
 * Exact result length of `replace` or `replaceAll` with primitive operands, before the engine
 * builds it: `"aaaa".replaceAll("a", "$`")` is quadratic in its inputs, so neither bounds it. With
 * a string pattern there are no captures, so `$1` and `$<` are literal, as is an unrecognized `$`.
 * `undefined` for a live operand or a Symbol, where the native call decides.
 */
function replacedLength(
  receiver: string,
  method: string,
  pattern: unknown,
  template: unknown,
): number | undefined {
  if (!isStringConvertible(pattern) || !isStringConvertible(template)) return undefined;
  const search = String(pattern);
  const text = String(template);
  let literal = 0;
  let whole = 0;
  let before = 0;
  let after = 0;
  for (let i = 0; i < text.length; i++) {
    const next = text[i] === "$" ? text[i + 1] : undefined;
    if (next === "&") whole++;
    else if (next === "`") before++;
    else if (next === "'") after++;
    else literal++;
    if (next === "&" || next === "`" || next === "'" || next === "$") i++;
  }
  // Native steps past each match, and at least one code unit, so "" matches at every index.
  const advance = Math.max(search.length, 1);
  const last = receiver.length - search.length;
  let length = receiver.length;
  for (
    let at = receiver.indexOf(search);
    at !== -1;
    at =
      method === "replaceAll" && at + advance <= receiver.length
        ? receiver.indexOf(search, at + advance)
        : -1
  ) {
    length += literal + (whole - 1) * search.length + before * at + after * (last - at);
  }
  return length;
}

/** A primitive whose ToString runs no authored code and does not throw. */
function isStringConvertible(value: unknown): boolean {
  return (
    value === null ||
    (typeof value !== "object" && typeof value !== "function" && typeof value !== "symbol")
  );
}

function relativeIndex(index: number, length: number): number {
  return index < 0 ? Math.max(length + index, 0) : Math.min(index, length);
}

/**
 * Array length without `[[Get]]`. On a real array `length` is a
 * non-configurable data property; `Object.getOwnPropertyDescriptor`
 * reads that slot. `arr.length` is `[[Get]]` and on a Proxy runs a
 * planted getter with no cap-call. An accessor or missing
 * descriptor is treated as 0 — do not fall back to `[[Get]]`.
 */
function ownArrayLength(arr: unknown[]): number {
  const desc = Object.getOwnPropertyDescriptor(arr, "length");
  if (
    desc === undefined ||
    !Object.prototype.hasOwnProperty.call(desc, "value") ||
    typeof desc.value !== "number"
  ) {
    return 0;
  }
  const n = desc.value;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.trunc(n), Number.MAX_SAFE_INTEGER);
}

/** SameValueZero — `includes` (NaN matches; −0 equals +0). */
/**
 * Native `length` of an interpreted function: parameters before the first
 * default or rest (a component takes its one props parameter, or none).
 */
function closureNativeLength(slots: ClosureSlots, component: NormNode | null | undefined): number {
  if (component !== undefined) return component === null ? 0 : 1;
  let length = 0;
  for (const param of slots.paramNodes) {
    let defaulted: boolean;
    if (Param.is(param)) defaulted = Param.default(param) !== undefined;
    else if (PatternParam.is(param)) {
      defaulted =
        PatternParam.pattern(param).kind === "RestElement" ||
        PatternParam.default(param) !== undefined;
    } else
      return err(
        "KST_INTERPRETER_EVALUATION_INVALID",
        `unexpected parameter kind ${param.kind}`,
        param,
      );
    if (defaulted) break;
    length += 1;
  }
  return length;
}

/** The native method a bound method reference stands for, by receiver kind. */
function nativeMethodOf(receiver: unknown, method: string): Function | undefined {
  let holder: object | undefined;
  if (typeof receiver === "string") holder = String.prototype;
  else if (typeof receiver === "number") holder = Number.prototype;
  else if (Array.isArray(receiver))
    holder = ARRAY_OBJECT_MEMBERS.has(method) ? Object.prototype : Array.prototype;
  else if (isAuthoredSetInstance(receiver)) holder = Set.prototype;
  else if (isAuthoredMapInstance(receiver)) holder = Map.prototype;
  else if (isAuthoredDateInstance(receiver)) holder = Date.prototype;
  else if (receiver === AUTHORED_DATE) holder = Date;
  else if (isClosure(receiver) || isMethodRef(receiver) || typeof receiver === "function")
    holder = Function.prototype;
  else if (typeof receiver === "object" && receiver !== null) holder = Object.prototype;
  if (holder === undefined || !Object.hasOwn(holder, method)) return undefined;
  const native = (holder as Record<string, unknown>)[method];
  return typeof native === "function" ? native : undefined;
}

/** The native function a method reference names, as `nativeMethodOf` finds it for its receiver. */
function refNativeMethod(ref: MethodRef): Function | undefined {
  const { receiver, method } = methodRefSlots(ref);
  return nativeMethodOf(receiver, method);
}

function strictEqual(x: unknown, y: unknown): boolean {
  return x === y;
}

/**
 * The engine's own stack-overflow message, recorded once at load by
 * overflowing a probe: V8 and JavaScriptCore throw `RangeError: Maximum call
 * stack size exceeded`, SpiderMonkey `InternalError: too much recursion`.
 * KST_HOST_STACK_EXHAUSTED matches a genuine error (`Error.isError`, which holds across
 * realms) whose own data `message` is exactly this text, so an overflow from
 * another realm (a `vm` context, an iframe) qualifies and a `RangeError` of
 * another kind (`Invalid string length`, `Invalid array length`) does not.
 */
const HOST_STACK_OVERFLOW_MESSAGE: unknown = (() => {
  const overflow = (): number => overflow() + 1;
  try {
    overflow();
  } catch (e) {
    if (isRealError(e)) return ownMessage(e);
  }
  return undefined;
})();

function isRealError(e: unknown): e is Error {
  const isError = (Error as { isError?: (value: unknown) => boolean }).isError;
  return typeof isError === "function" ? isError(e) : e instanceof Error;
}

function ownMessage(e: Error): unknown {
  return Object.getOwnPropertyDescriptor(e, "message")?.value;
}

function isHostStackOverflow(e: unknown): boolean {
  if (!isRealError(e) || isInterpretedException(e)) return false;
  const message = ownMessage(e);
  if (typeof message !== "string") return false;
  if (message === HOST_STACK_OVERFLOW_MESSAGE) return true;
  // V8 reports exhaustion inside the regular-expression engine (a host
  // diagnostic-code check near the stack limit) as a SyntaxError, suffixed
  // either `Stack overflow` or the engine's overflow message. The Chrome
  // measurement (MAX_ENTRY_DEPTH) hit it as the first failure.
  return (
    message.startsWith("Invalid regular expression: ") &&
    (message.endsWith(": Stack overflow") ||
      (typeof HOST_STACK_OVERFLOW_MESSAGE === "string" &&
        message.endsWith(`: ${HOST_STACK_OVERFLOW_MESSAGE}`)))
  );
}

/**
 * The engine's own size-limit errors, recorded once at load by probes past
 * every engine's maximum (V8: `RangeError: Invalid string length`,
 * `RangeError: Maximum BigInt size exceeded`). Like a stack overflow they
 * report the host engine, not the interpreted code's values, so a strict built-in
 * throw of one stays the uncatchable KST_INTERPRETED_FORM_UNSUPPORTED fallback.
 */
const HOST_ENGINE_LIMITS: readonly {
  readonly prototype: object | null;
  readonly message: unknown;
}[] = [() => void "x".repeat(2 ** 31), () => void (BigInt(1) << BigInt(2 ** 40))].flatMap(
  (probe) => {
    try {
      probe();
    } catch (e) {
      if (isRealError(e)) return [{ prototype: Object.getPrototypeOf(e), message: ownMessage(e) }];
    }
    return [];
  },
);

function isHostEngineLimit(e: unknown): boolean {
  if (!isRealError(e) || isInterpretedException(e)) return false;
  const prototype = Object.getPrototypeOf(e);
  const message = ownMessage(e);
  return HOST_ENGINE_LIMITS.some(
    (limit) => limit.prototype === prototype && limit.message === message,
  );
}

/** This realm's native error prototypes whose name a strict throw keeps. */
const REALM_ERROR_NAMES: ReadonlyMap<object, RuntimeErrorName> = new Map<object, RuntimeErrorName>([
  [TypeError.prototype, "TypeError"],
  [RangeError.prototype, "RangeError"],
  [SyntaxError.prototype, "SyntaxError"],
  [URIError.prototype, "URIError"],
]);

/**
 * A strict built-in's throw as the parts of the catchable error native JS
 * would throw: a realm error of a {@link REALM_ERROR_NAMES} prototype with an
 * own data `message`, other than an engine limit (a stack overflow refused
 * KST_HOST_STACK_EXHAUSTED before this is consulted). Reads
 * only the error brand, the prototype and own descriptors; any trap that
 * throws yields `undefined`, the uncatchable fallback.
 */
function builtinErrorParts(e: unknown): { name: RuntimeErrorName; message: string } | undefined {
  try {
    if (e === null || typeof e !== "object" || !isNativeError(e)) return undefined;
    const name = REALM_ERROR_NAMES.get(Object.getPrototypeOf(e));
    const message = ownMessage(e as Error);
    if (name === undefined || typeof message !== "string") return undefined;
    if (isHostEngineLimit(e)) return undefined;
    return { name, message };
  } catch {
    return undefined;
  }
}

/**
 * Relaxed mode: a built-in's own realm error (`builtinErrorParts`) keeps its identity, catchable as
 * natively; uncaught it reports KST_INTERPRETED_FORM_UNSUPPORTED at `node`, as a strict raise does.
 */
function markBuiltinThrow(e: unknown, node: NormNode): void {
  const builtin = builtinErrorParts(e);
  if (builtin === undefined) return;
  const { name, message } = builtin;
  markRuntimeErrorOrigin(
    e as object,
    new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", `${name}: ${message}`, node),
  );
}

function sameValueZero(x: unknown, y: unknown): boolean {
  return (
    x === y ||
    (typeof x === "number" && typeof y === "number" && Number.isNaN(x) && Number.isNaN(y))
  );
}

/**
 * Abstract Equality, minus host ToPrimitive. `== null` / `== undefined` on
 * an object is false without coercing (spec steps 2–3 / 12) — `me != null`
 * is the seed/authz predicate and must not become a KST_INTERPRETED_FORM_UNSUPPORTED. Number/string/
 * boolean vs object is the reproducing hole and goes through asHostScalar.
 */
function abstractLooseEqual(l: unknown, r: unknown, node: NormNode): boolean {
  if (isPrimitive(l) && isPrimitive(r)) {
    // eslint-disable-next-line eqeqeq
    return l == r;
  }
  if (!isPrimitive(l) && !isPrimitive(r)) return l === r;
  if (l === null || l === undefined || r === null || r === undefined) return false;
  // eslint-disable-next-line eqeqeq
  return asHostScalar(l, node) == asHostScalar(r, node);
}

const asIndex = (key: string): number | undefined => {
  const n = Number(key);
  return Number.isInteger(n) && n >= 0 && String(n) === key ? n : undefined;
};

/** A property key: relaxed code admits a Symbol (`symbols`); strict code refuses it as any non-primitive. */
function toPropertyKey(v: unknown, node: NormNode, symbols: true): string | symbol;
function toPropertyKey(v: unknown, node: NormNode, symbols?: false): string;
function toPropertyKey(v: unknown, node: NormNode, symbols: boolean): string | symbol;
function toPropertyKey(v: unknown, node: NormNode, symbols = false): string | symbol {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || v === null || v === undefined) {
    return String(v);
  }
  if (symbols && typeof v === "symbol") return v;
  return err("KST_INTERPRETED_FORM_UNSUPPORTED", "property keys must be primitive", node);
}

/** A key as native messages print it: `Symbol(k)` for a Symbol. */
function keyText(key: PropertyKey): string {
  return typeof key === "symbol" ? key.toString() : String(key);
}

/**
 * Well-known symbols a host operation reads and calls, so defining one would run authored code inside
 * that operation. Authored key sites (an object-literal key, a member write) refuse them; host routes
 * such as `Object.defineProperty` still define them.
 */
const REFUSED_WELL_KNOWN_SYMBOLS: ReadonlySet<symbol> = new Set([
  Symbol.toPrimitive,
  Symbol.hasInstance,
  Symbol.species,
  Symbol.replace,
  Symbol.match,
  Symbol.matchAll,
  Symbol.search,
  Symbol.split,
  Symbol.isConcatSpreadable,
  Symbol.unscopables,
]);

/** An authored key site defining `key`: a refused well-known symbol is KST_INTERPRETED_FORM_UNSUPPORTED. */
function refuseWellKnownKey(key: PropertyKey, node: NormNode): void {
  if (typeof key === "symbol" && REFUSED_WELL_KNOWN_SYMBOLS.has(key)) {
    err(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      `defining ${keyText(key)} is not available on the interpreted tier; a host operation would call it`,
      node,
    );
  }
}

/** The `Yield` `node` is, under erased type-only `as` and `!` wrappers, if it is one. */
function positionYield(node: NormNode): NormNodeOf<"Yield"> | undefined {
  let at = node;
  for (let operand = assertionOperand(at); operand !== undefined; operand = assertionOperand(at))
    at = operand;
  return Yield.is(at) ? at : undefined;
}

/**
 * The `Yield` of a statement-level `yield v` or `x = yield v` expression statement (each under
 * type-only wrappers, `positionYield`); qualification admits a `yield` nowhere else but a
 * declaration initializer or a `return` operand (`yield-position`).
 */
function statementYield(expression: NormNode): NormNodeOf<"Yield"> | undefined {
  const bare = positionYield(expression);
  if (bare !== undefined) return bare;
  if (
    !Assign.is(expression) ||
    Assign.op(expression) !== "=" ||
    !Ident.is(Assign.target(expression))
  )
    return undefined;
  return positionYield(Assign.value(expression));
}

/** The closure flavor of a function flavor atom the relaxed mode evaluates. */
function closureFlavor(flavor: string | undefined): "async" | "generator" | undefined {
  return flavor === ASYNC_ATOM ? "async" : flavor === GENERATOR_ATOM ? "generator" : undefined;
}

/** A function's native `name` from a method key: `[description]` for a Symbol, `""` without one. */
function keyFunctionName(key: PropertyKey): string {
  if (typeof key !== "symbol") return String(key);
  return key.description === undefined ? "" : `[${key.description}]`;
}

/**
 * The realm object a native lookup on an interpreter-owned value starts at, and its name for
 * diagnostics.
 */
function nativeHolderOf(receiver: unknown): readonly [object, string] | undefined {
  if (typeof receiver === "string") return [String.prototype, "String.prototype"];
  if (typeof receiver === "number") return [Number.prototype, "Number.prototype"];
  if (typeof receiver === "boolean") return [Boolean.prototype, "Boolean.prototype"];
  if (typeof receiver === "symbol") return [Symbol.prototype, "Symbol.prototype"];
  if (Array.isArray(receiver)) return [Array.prototype, "Array.prototype"];
  if (isAuthoredSetInstance(receiver)) return [Set.prototype, "Set.prototype"];
  if (isAuthoredMapInstance(receiver)) return [Map.prototype, "Map.prototype"];
  if (isAuthoredDateInstance(receiver)) return [Date.prototype, "Date.prototype"];
  if (receiver === AUTHORED_DATE) return [Date, "Date"];
  if (isClosure(receiver) || isMethodRef(receiver) || typeof receiver === "function")
    return [Function.prototype, "Function.prototype"];
  if (typeof receiver === "object" && receiver !== null)
    return [Object.prototype, "Object.prototype"];
  return undefined;
}

/** Native sort order without a comparator: `undefined` last, the rest by string. */
function defaultSortCompare(a: unknown, b: unknown, text: (value: unknown) => string): number {
  if (a === undefined) return b === undefined ? 0 : 1;
  if (b === undefined) return -1;
  const sa = text(a);
  const sb = text(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function mergeSort(items: unknown[], cmp: (a: unknown, b: unknown) => number): unknown[] {
  if (items.length <= 1) return items;
  const mid = items.length >> 1;
  const left = mergeSort(items.slice(0, mid), cmp);
  const right = mergeSort(items.slice(mid), cmp);
  const out: unknown[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    out.push(cmp(right[j], left[i]) < 0 ? right[j++] : left[i++]); // stable: left wins ties
  }
  while (i < left.length) out.push(left[i++]);
  while (j < right.length) out.push(right[j++]);
  return out;
}

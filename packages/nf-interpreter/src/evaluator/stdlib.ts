/**
 * The deterministic stdlib subset bound into every strict root scope, and the source of the
 * relaxed ambient table's `stdlib` rows: collections, math, string operations. No Intl/locale,
 * no randomness.
 * `Date` is rostered: construction plus the UTC-explicit instance table
 * and `Date.now`. The clock reading is injected per run (`RunOptions.nowMs`);
 * shared pure nodes keep refusing it. Randomness is a capability. The
 * interpreter owns no regex surface: strict qualification refuses a regex literal (KST_EXECUTION_PROFILE_UNSUPPORTED), relaxed
 * mode constructs the realm's `RegExp` for one, `RegExp` is a host row of both relaxed tables, and
 * relaxed string members use the realm's engine.
 */
import type { NativeMemberGapKind, NormNode } from "@karst/nf-core";
import { DETERMINISTIC_STDLIB_GLOBAL_NAMES, RELAXED_NATIVE_MEMBERS } from "@karst/nf-core";

import { isBindingError } from "./cell";
import { InterpError, InterpretedException } from "./errors";
import { deepFreeze, preserveCrossingIdentity, rebuiltCopyPrototypeMembers } from "./freeze";
import {
  forEachAuthoredMapEntry,
  forEachAuthoredSetElement,
  isAuthoredMapInstance,
  isAuthoredSetInstance,
  isClosure,
  isInvocationBinding,
  isMethodRef,
  isOwnEnumerableRecord,
  markNonEnumerableRecord,
  mintAuthoredInstance,
  mintAuthoredMap,
  mintAuthoredSet,
  toDisplayString,
  toProjectedDisplayString,
  typeOf,
} from "./values";

export { isAuthoredMapInstance, isAuthoredSetInstance } from "./values";

/** Property names whose traversal would open the prototype-chain escape hatch. */
export const BLOCKED_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Array methods extractable as MethodRef (receiver-mutating ones listed separately). With
 * {@link ARRAY_HIGHER_ORDER} this is the array member surface: an unlisted native member
 * (`NATIVE_MEMBER_GAPS`) refuses KST_INTERPRETED_FORM_UNSUPPORTED at the read, any other unlisted key reads `undefined`.
 */
export const ARRAY_METHODS: ReadonlySet<string> = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "fill",
  "reverse",
  "slice",
  "concat",
  "join",
  "includes",
  "indexOf",
  "lastIndexOf",
  "flat",
  "at",
]);
/**
 * Registered array methods implemented by the interpreter — never
 * `Array.prototype.*`. Host `slice`/`concat`/`flat`/`splice` `Get`
 * `constructor` / `@@species` (ArraySpeciesCreate) and `concat`/`flat`
 * also `Get` `@@isConcatSpreadable`. Host `push`/`pop`/`shift`/`unshift`/
 * `fill`/`reverse`/`join`/`includes`/`indexOf`/`lastIndexOf`/`at` `Get`
 * `length` — on a Proxy that is a planted getter with no cap-call.
 * An index map cannot close those. `map`/`filter`/`sort` and the rest of
 * {@link ARRAY_HIGHER_ORDER} are already owned and also take length via
 * the own data descriptor — they must not `[[Get]]` `length` either.
 */
export const ARRAY_OWNED: ReadonlySet<string> = new Set([
  "slice",
  "concat",
  "flat",
  "splice",
  "push",
  "pop",
  "shift",
  "unshift",
  "fill",
  "reverse",
  "join",
  "includes",
  "indexOf",
  "lastIndexOf",
  "at",
]);
export const ARRAY_MUTATING: ReadonlySet<string> = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "fill",
  "reverse",
  "sort",
  "copyWithin",
]);
/** Array methods that drive interpreted callbacks — implemented by the interpreter. */
export const ARRAY_HIGHER_ORDER: ReadonlySet<string> = new Set([
  "map",
  "filter",
  "forEach",
  "reduce",
  "find",
  "findIndex",
  "some",
  "every",
  "sort",
  "flatMap",
]);
/**
 * Non-higher-order array methods that MATERIALIZE a fresh
 * array result — charged on the alloc axis at result length. Excludes the
 * receiver-returning mutators (reverse/fill/sort) and scalar/element returns
 * (pop/shift/at/indexOf/includes/lastIndexOf); `join` produces a string and is
 * charged separately. `splice` returns a fresh array of removed elements.
 */
export const ARRAY_ALLOCATING: ReadonlySet<string> = new Set(["slice", "concat", "flat", "splice"]);

/**
 * String and number methods extractable as MethodRef. An unlisted native member
 * (`NATIVE_MEMBER_GAPS`) refuses KST_INTERPRETED_FORM_UNSUPPORTED at the read; any other unlisted key reads `undefined`.
 */
export const STRING_METHODS: ReadonlySet<string> = new Set([
  "slice",
  "toUpperCase",
  "toLowerCase",
  "includes",
  "indexOf",
  "lastIndexOf",
  "startsWith",
  "endsWith",
  "trim",
  "trimStart",
  "trimEnd",
  "split",
  "repeat",
  "padStart",
  "padEnd",
  "charAt",
  "charCodeAt",
  "codePointAt",
  "concat",
  "at",
]);

export const NUMBER_METHODS: ReadonlySet<string> = new Set(["toFixed", "toPrecision", "toString"]);

/**
 * Number methods of the relaxed profile (`relaxed/v10`): the shared table plus `toLocaleString`, which
 * formats with the realm's `Intl` (the viewer's locale on the client). Locale output is not
 * deterministic across hosts, so the strict and ordinary interpreters keep the shared tables. A
 * relaxed host `Date` is live, so its locale methods need no table.
 */
export const RELAXED_NUMBER_METHODS: ReadonlySet<string> = new Set([
  ...NUMBER_METHODS,
  ...RELAXED_NATIVE_MEMBERS.number,
]);
export const RELAXED_STRING_METHODS: ReadonlySet<string> = new Set([
  ...STRING_METHODS,
  ...RELAXED_NATIVE_MEMBERS.string,
]);
/**
 * Relaxed string members the realm's `String.prototype` runs: their arguments may be a live
 * RegExp, a callback or locale data, which the shared host-scalar path refuses, and their
 * replacement patterns and locale data are the engine's.
 */
export const RELAXED_STRING_NATIVE_METHODS: ReadonlySet<string> = new Set([
  "replace",
  "replaceAll",
  "match",
  "matchAll",
  "search",
  "localeCompare",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "normalize",
]);

/** Relaxed array members that drive a callback, implemented with {@link ARRAY_HIGHER_ORDER}. */
export const RELAXED_ARRAY_HIGHER_ORDER: ReadonlySet<string> = new Set([
  "findLast",
  "findLastIndex",
  "reduceRight",
  "toSorted",
]);
/** Relaxed array members implemented with {@link ARRAY_OWNED}. */
export const RELAXED_ARRAY_OWNED: ReadonlySet<string> = new Set([
  "copyWithin",
  "toReversed",
  "toSpliced",
  "with",
]);
/** The {@link RELAXED_ARRAY_OWNED} members that return a fresh array. */
export const RELAXED_ARRAY_ALLOCATING: ReadonlySet<string> = new Set([
  "toReversed",
  "toSpliced",
  "with",
]);
/** Relaxed array members that return the realm's lazy Array Iterator, as a live value. */
export const RELAXED_ARRAY_ITERATORS: ReadonlySet<string> = new Set(["keys", "values", "entries"]);

/** Set methods extractable as MethodRef. Unlisted names refuse KST_INTERPRETED_FORM_UNSUPPORTED naming this table. */
export const SET_METHODS: ReadonlySet<string> = new Set(["has", "add", "delete", "clear"]);
export const SET_MUTATING: ReadonlySet<string> = new Set(["add", "delete", "clear"]);

/** Map methods extractable as MethodRef. Unlisted names refuse KST_INTERPRETED_FORM_UNSUPPORTED naming this table. */
export const MAP_METHODS: ReadonlySet<string> = new Set(["get", "has", "set", "delete", "clear"]);
export const MAP_MUTATING: ReadonlySet<string> = new Set(["set", "delete", "clear"]);

/**
 * Date statics extractable from the constructor. `readProperty` is own-only,
 * so every admitted static is an explicit entry. Unlisted names refuse
 * KST_INTERPRETED_FORM_UNSUPPORTED naming this table.
 */
export const DATE_STATICS: ReadonlySet<string> = new Set(["now"]);

/**
 * Date instance methods extractable as MethodRef. Restricted to UTC-explicit,
 * host-locale-independent names — the same position the constructor already
 * took by refusing non-ISO-8601-UTC strings. Locale-dependent names
 * (`getFullYear`, `toString`, `toLocaleString`, …) refuse KST_INTERPRETED_FORM_UNSUPPORTED naming
 * this table.
 */
export const DATE_METHODS: ReadonlySet<string> = new Set([
  "getTime",
  "valueOf",
  "toISOString",
  "getUTCFullYear",
  "getUTCMonth",
  "getUTCDate",
  "getUTCDay",
  "getUTCHours",
  "getUTCMinutes",
  "getUTCSeconds",
  "getUTCMilliseconds",
]);

/**
 * Alloc-charge SHAPE of a free-function
 * stdlib materializer — how its result is priced on the alloc axis. The rule
 * everywhere: charge exactly what the native fn ITSELF materializes, at
 * result size, never re-charging pre-existing references (which also keeps
 * every walk cycle-safe — only `graph` recurses into values, and JSON.parse
 * output is acyclic by construction).
 *
 *  - `string`  — fresh string result: ("string", result.length).
 *  - `array`   — fresh array, elements are pre-existing references
 *                (Object.values, Array.of): ("array", result.length) only.
 *  - `keys`    — fresh array of fresh key strings (Object.keys): the array
 *                plus each key string's length.
 *  - `entries` — fresh outer array of fresh pair-arrays (Object.entries):
 *                outer + ("array", 2) per pair + each key string; pair VALUES
 *                are pre-existing references, not walked.
 *  - `object`  — fresh object, values pre-existing (Object.fromEntries):
 *                ("object", #own keys).
 *  - `graph`   — the fn materializes an entire fresh graph (JSON.parse):
 *                deep walk — per array node its length, per object node its
 *                key count, per string leaf its length.
 */
export type StdlibAllocShape = "string" | "array" | "keys" | "entries" | "object" | "graph";

/**
 * Free-function materializers, keyed by function identity (the values bound
 * by makeStdlib). Module-level WeakMap: native builtins registered here are
 * shared across makeStdlib calls (idempotent set), per-call wrappers are
 * registered when their table is built. Scalar-returning stdlib functions
 * (the Math table, Number.isFinite-family and parseInt/parseFloat,
 * Array.isArray, Object.hasOwn/isFrozen) are
 * deliberately absent — they materialize nothing. Object.assign returns its
 * (pre-existing) target — the receiver-returning convention, uncharged like
 * reverse/fill.
 */
export const STDLIB_ALLOC_SHAPE: WeakMap<object, StdlibAllocShape> = new WeakMap();

/**
 * The only constructors `new` may call. Identity-checked, never name-checked:
 * `New` compares the EVALUATED callee against these values, so a shadowed
 * binding named `Error` is not this Error. Admitting `new` without this table
 * would make every function value a constructor — including injected
 * capabilities — which is ambient authority.
 *
 * `Set`/`Map` are interp-owned: the authored instance is an empty non-record
 * and the host collection lives in a `values.ts` WeakMap. That is
 * what makes own-only `readProperty`, `deepFreeze`, frozen `add`/`set`, and
 * `for…of` answerable — a host collection with a guard in front of it is not.
 *
 * `Date` IS on the roster (`[HUMAN]` 2026-08-15). Instances are interp-owned
 * objects — never a host `Date` — so `+d` / `JSON.stringify(d)` cannot reach
 * host `valueOf` / `toJSON`. The epoch lives in a module-private WeakMap.
 * `DATE_STATICS` / `DATE_METHODS` are the own-only member surface; the no-arg
 * constructor and `Date.now` both take the per-run reading, never the host
 * wall clock.
 *
 * Neither factory hands an authored value to a host coercion: both accept
 * primitives only. Host `String()` / `new Date(object)` would ToPrimitive the
 * argument and invoke an injected `valueOf`/`toString` outside `invokeValue`.
 */
const isPrimitiveArg = (value: unknown): boolean =>
  value === null || (typeof value !== "object" && typeof value !== "function");

/** Interp-owned `Error`: instances carry an OWN `message`, which own-only readProperty can read. */
export const AUTHORED_ERROR = function AuthoredError(message?: unknown, options?: unknown) {
  if (message !== undefined && !isPrimitiveArg(message)) {
    throw new InterpError(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      "Error constructor argument must be a primitive; authored objects are not coerced",
    );
  }
  // A native error takes its options' `cause` as its own; this record has no `cause`.
  if (options !== null && typeof options === "object" && Object.hasOwn(options, "cause")) {
    throw new InterpError(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      "an Error cause is not available on the interpreted tier",
    );
  }
  const instance = {
    message: message === undefined ? "" : toDisplayString(message),
    name: "Error",
  };
  AUTHORED_ERRORS.add(instance);
  // Native `message` and `name` are not own enumerable: key walks and JSON see none.
  markNonEnumerableRecord(instance);
  preserveCrossingIdentity(instance);
  return Object.freeze(instance);
};
/** Identity tag for authored Error — own-data projection, not a duck-typed guess. */
const AUTHORED_ERRORS = new WeakSet<object>();
export function isAuthoredErrorInstance(value: unknown): boolean {
  return typeof value === "object" && value !== null && AUTHORED_ERRORS.has(value);
}

/** The native error names an interpreter-raised catchable error may carry. */
export type RuntimeErrorName =
  | "TypeError"
  | "RangeError"
  | "ReferenceError"
  | "SyntaxError"
  | "URIError";

/**
 * The KST_INTERPRETED_FORM_UNSUPPORTED each interpreter-raised runtime error reports when nothing
 * catches it, keyed by the error record and by each host error made for it.
 */
const RUNTIME_ERROR_ORIGINS = new WeakMap<object, InterpError>();

/**
 * Raise a catchable error where native JS throws one: an authored `Error`
 * record of the given `name`, so catch, display and every crossing treat it
 * as an authored `Error`. `detail` and `node` form the coded origin an
 * uncaught one reports. The caller charges the allocation.
 */
export function raiseRuntimeError(
  name: RuntimeErrorName,
  message: string,
  detail: string,
  node: NormNode,
  origin: InterpError = new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", detail, node),
): never {
  throw new InterpretedException(authoredNamedError(name, message, origin), node);
}

/**
 * An authored `Error` record of a native error name. With an `origin` it is a
 * runtime error that reports that KST_INTERPRETED_FORM_UNSUPPORTED uncaught; without one it is an
 * ordinary authored throw (an external ESM `TypeError` entering strict code).
 */
export function authoredNamedError(
  name: RuntimeErrorName,
  message: string,
  origin?: InterpError,
): object {
  const instance = { message, name };
  AUTHORED_ERRORS.add(instance);
  markNonEnumerableRecord(instance);
  preserveCrossingIdentity(instance);
  Object.freeze(instance);
  if (origin !== undefined) RUNTIME_ERROR_ORIGINS.set(instance, origin);
  return instance;
}

/** The coded origin of an interpreter-raised runtime error or its host error; identity only. */
export function runtimeErrorOrigin(value: unknown): InterpError | undefined {
  return typeof value === "object" && value !== null ? RUNTIME_ERROR_ORIGINS.get(value) : undefined;
}

/** A value as a native error message names it: a primitive by value, an object by type. */
export function nativeMessageValue(v: unknown): string {
  return v === null || (typeof v !== "object" && typeof v !== "function") ? String(v) : typeOf(v);
}

const RUNTIME_ERROR_SIGNALS = new WeakSet<object>();

/**
 * What a stdlib function throws where native JS throws a `TypeError`: stdlib
 * has no node or meter, so the interpreter's `stdlibCall` catches it and
 * raises the catchable error at the call node (`Interpreter.raise`).
 */
export class RuntimeErrorSignal {
  constructor(
    readonly name: RuntimeErrorName,
    readonly message: string,
    readonly detail: string,
  ) {
    RUNTIME_ERROR_SIGNALS.add(this);
  }
}

/** Identity test, never `instanceof`: a host function's throw may forge a prototype. */
export function isRuntimeErrorSignal(value: unknown): value is RuntimeErrorSignal {
  return typeof value === "object" && value !== null && RUNTIME_ERROR_SIGNALS.has(value);
}

/** Relaxed mode: a built-in's own realm error reports `origin` uncaught, unless it has one. */
export function markRuntimeErrorOrigin(hostError: object, origin: InterpError): void {
  if (!RUNTIME_ERROR_ORIGINS.has(hostError)) RUNTIME_ERROR_ORIGINS.set(hostError, origin);
}

/** Relaxed mode: the host error made for `record` reports the record's origin. */
export function linkRuntimeErrorOrigin(record: object, hostError: object): void {
  const origin = RUNTIME_ERROR_ORIGINS.get(record);
  if (origin !== undefined) RUNTIME_ERROR_ORIGINS.set(hostError, origin);
}

/**
 * PINNED throw serialisation: a display string. Authored `Error` is identified
 * by WeakSet (we minted it; own `name`/`message` are primitives). Every other
 * value goes through {@link toProjectedDisplayString} — never `String(value)` /
 * host ToPrimitive, which would invoke an injected `valueOf` — so a record with
 * its own `toString` projects as `[object Object]` rather than refusing.
 */
export function projectThrownValue(value: unknown): string {
  // Binding errors (TDZ, const assignment) are the interpreter's own frozen
  // `{name, message}` records, identified by WeakSet like authored `Error`.
  if (isAuthoredErrorInstance(value) || isBindingError(value)) {
    const rec = value as { readonly message: unknown; readonly name: unknown };
    const name = toProjectedDisplayString(rec.name);
    const message = toProjectedDisplayString(rec.message);
    return message.length > 0 ? `${name}: ${message}` : name;
  }
  return toProjectedDisplayString(value);
}
/** Epoch ms keyed by the interp-owned Date instance — identity, not duck type. */
const AUTHORED_DATE_EPOCHS: WeakMap<object, number> = new WeakMap();

function authoredDateEpochFromArgs(args: readonly unknown[]): number {
  if (args.length > 1) {
    throw new InterpError(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      "Date constructor admits at most one primitive argument; multi-argument civil-time forms are not implemented",
    );
  }
  if (args.length === 0) {
    throw new InterpError(
      "KST_CLOCK_UNAVAILABLE",
      "this context has no clock; pass time as an explicit parameter",
    );
  }
  const arg = args[0];
  if (!isPrimitiveArg(arg) || typeof arg === "bigint" || typeof arg === "symbol") {
    throw new InterpError(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      "Date constructor argument must be a primitive; authored objects are not coerced",
    );
  }
  // Primitive only — host Date here cannot ToPrimitive an authored object.
  // Strings are ISO 8601 UTC only. Host `Date.parse` / `new Date(string)` is
  // implementation-defined for locale and date-only forms; storing that epoch
  // would make the WeakMap host-dependent the moment a Date method lands.
  if (typeof arg === "string") return epochMsFromIso8601Utc(arg);
  if (typeof arg === "number") return Number.isFinite(arg) ? arg : Number.NaN;
  if (arg === undefined) return Number.NaN;
  const n = Number(arg);
  return Number.isFinite(n) ? n : Number.NaN;
}

const ISO8601_UTC_RULE =
  "Date constructor string argument must be ISO 8601 UTC (`YYYY-MM-DDTHH:mm:ss.sssZ`); locale and date-only forms are host-dependent and are refused";

function refuseNonIso8601(): never {
  throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", ISO8601_UTC_RULE);
}

/**
 * Strict ISO 8601 UTC instant: `YYYY-MM-DDTHH:mm:ss[.sss]Z`. Date-only
 * (`YYYY-MM-DD`) and locale forms (`1/2/2020`) are refused — they are
 * ISO-or-not in the host parser, not here. Numeric components go through
 * `Date.UTC` + `setUTCFullYear` (specified civil-time arithmetic), never
 * `Date.parse`.
 */
function epochMsFromIso8601Utc(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/.exec(s);
  if (!m) refuseNonIso8601();
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const ms = m[7] === undefined ? 0 : Number(m[7]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    refuseNonIso8601();
  }
  // Date.UTC remaps years 0–99 to 1900–1999; pin the year after construction.
  const probe = new Date(Date.UTC(2000, month - 1, day, hour, minute, second, ms));
  probe.setUTCFullYear(year);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    probe.getUTCHours() !== hour ||
    probe.getUTCMinutes() !== minute ||
    probe.getUTCSeconds() !== second ||
    probe.getUTCMilliseconds() !== ms
  ) {
    refuseNonIso8601();
  }
  return probe.getTime();
}

/** Interp-owned `Date`. No-arg construction is the interpreter's clock path. */
export const AUTHORED_DATE = function AuthoredDate(...args: readonly unknown[]) {
  const instance = mintAuthoredInstance();
  AUTHORED_DATE_EPOCHS.set(instance, authoredDateEpochFromArgs(args));
  return instance;
};
/** Identity tag for Date property reads — not a duck-typed guess. */
export function isAuthoredDateInstance(value: unknown): boolean {
  return typeof value === "object" && value !== null && AUTHORED_DATE_EPOCHS.has(value);
}
/** Epoch ms for a roster Date instance; undefined for anything else. */
export function authoredDateEpochMs(value: unknown): number | undefined {
  return typeof value === "object" && value !== null ? AUTHORED_DATE_EPOCHS.get(value) : undefined;
}
/**
 * Array length without `[[Get]]`. Same rule as interp `ownArrayLength`:
 * `arr.length` is a Get and would honour a planted getter. Spread /
 * `for…of` honour a planted own `@@iterator` and would pull live host
 * values that never existed at a crossing.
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

/** Index walk. Does not honour `@@iterator`. Holes become `undefined`. */
function itemsFromArrayIndexWalk(value: unknown[]): unknown[] {
  const len = ownArrayLength(value);
  const out: unknown[] = [];
  for (let i = 0; i < len; i++) {
    out.push(Object.hasOwn(value, i) ? value[i] : undefined);
  }
  return out;
}

/**
 * Items of an owned iterable for Set/Map construction. Same kinds ForOf
 * admits: string, Array, authored Set, authored Map. Anything else is a
 * coded refusal — never a host TypeError from `new Set(hostValue)`.
 */
function itemsFromOwnedIterable(value: unknown): unknown[] {
  // oxlint-disable-next-line typescript/no-misused-spread -- a string's items are its code points, as JS iteration yields them
  if (typeof value === "string") return [...value];
  if (Array.isArray(value)) return itemsFromArrayIndexWalk(value);
  const setEls: unknown[] = [];
  if (forEachAuthoredSetElement(value, (el) => setEls.push(el))) return setEls;
  const pairs: unknown[][] = [];
  if (forEachAuthoredMapEntry(value, (k, v) => pairs.push([k, v]))) return pairs;
  throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", `${typeOf(value)} is not iterable`);
}

/** Interp-owned `Set`: empty non-record + module-private backing store. */
export const AUTHORED_SET = function AuthoredSet(...args: readonly unknown[]) {
  if (args.length === 0 || args[0] === undefined || args[0] === null) return mintAuthoredSet();
  return mintAuthoredSet(itemsFromOwnedIterable(args[0]));
};

/** Interp-owned `Map`: empty non-record + module-private backing store. */
export const AUTHORED_MAP = function AuthoredMap(...args: readonly unknown[]) {
  if (args.length === 0 || args[0] === undefined || args[0] === null) return mintAuthoredMap();
  return mintAuthoredMap(itemsFromOwnedIterable(args[0]));
};

type RosterName = "Error" | "Date" | "Set" | "Map";

/**
 * Identity table behind the roster facade. `Object.freeze` does not seal a
 * Map's [[MapData]] slot — `Map.prototype.set.call(frozenMap, …)` writes
 * through — so this Map is module-private and never exported.
 */
const ROSTER_BY_IDENTITY: ReadonlyMap<unknown, RosterName> = new Map<unknown, RosterName>([
  [AUTHORED_ERROR, "Error"],
  [AUTHORED_DATE, "Date"],
  [AUTHORED_SET, "Set"],
  [AUTHORED_MAP, "Map"],
]);

/**
 * The only constructors `new` may call, exposed as a frozen facade with
 * `get` only. Not a Map: `Map.prototype.set.call` cannot reach the private
 * table. Lookup stays identity, never name.
 */
export const CONSTRUCTOR_ROSTER: {
  readonly get: (callee: unknown) => RosterName | undefined;
  readonly names: readonly RosterName[];
} = Object.freeze({
  get(callee: unknown): RosterName | undefined {
    return ROSTER_BY_IDENTITY.get(callee);
  },
  // The NAME half of the roster is `CONSTRUCTOR_ROSTER_NAMES` in
  // `@karst/nf-core`. This frozen array is the identity half's own view of
  // it, so a test can pin that the two agree without re-exposing the private
  // table. A frozen array really is immutable — unlike a frozen Map or Set,
  // whose data lives in internal slots `Object.freeze` does not reach.
  names: Object.freeze([...ROSTER_BY_IDENTITY.values()]),
});
/** The subset the interpreted tier can actually construct. */
export const CONSTRUCTIBLE: ReadonlySet<string> = new Set(["Error", "Date", "Set", "Map"]);

/**
 * How a *registered* free stdlib function treats arguments. Unknown host
 * functions (an un-presented capability, a host callback bound as an input)
 * are absent and pass args through — they are not stdlib.
 *
 *  - `STDLIB_ALL_SCALAR_ARGS` — every arg is a host scalar (Math.*, parseInt).
 *  - `STDLIB_ALL_OBJECT_ARGS` — every arg is structured (Array.of, assign).
 *  - `ReadonlySet<number>` — those indices are structured; the rest are scalars
 *    (`Object.hasOwn`'s object is 0, its key is a scalar).
 */
export const STDLIB_ALL_SCALAR_ARGS = Symbol("stdlib-all-scalar-args");
export const STDLIB_ALL_OBJECT_ARGS = Symbol("stdlib-all-object-args");
export const STDLIB_ARG_SPEC: WeakMap<
  object,
  ReadonlySet<number> | typeof STDLIB_ALL_SCALAR_ARGS | typeof STDLIB_ALL_OBJECT_ARGS
> = new WeakMap();

/**

/**
 * Own-enumerable walk used by Object.keys/values/entries/assign and
 * JSON.stringify. Same predicate as object rest (`isOwnEnumerableRecord`):
 * Closure / MethodRef / host wrappers / a class added tomorrow contribute
 * no keys. Primitives keep host ToObject (Object.keys("ab") still works);
 * null/undefined still throw at the host.
 */
function enumerableOwn(value: unknown): object | undefined {
  if (value === null || typeof value !== "object") return undefined;
  return isOwnEnumerableRecord(value) ? value : undefined;
}

/**
 * Stdlib globals. Host functions here are *stdlib* callables (Call charge),
 * not capabilities. `Object.assign` shares the interpreter's readonly target
 * check, including host identities that must not be frozen in place, and the
 * same record predicate as object rest.
 */
export function makeStdlib(
  isReadonly: (value: object) => boolean = Object.isFrozen,
  assertReadable?: (value: unknown) => void,
): Record<string, unknown> {
  const std: Record<string, unknown> = {
    undefined,
    NaN: Number.NaN,
    Infinity: Number.POSITIVE_INFINITY,
    Math: {
      // The host engine's own functions. `exp`, `log`, `pow` and the like may differ from
      // another engine's in the last bit; no path needs server and client to compute the same
      // number. Deliberately absent: random (capability); trig kept out until needed.
      abs: Math.abs,
      ceil: Math.ceil,
      floor: Math.floor,
      round: Math.round,
      trunc: Math.trunc,
      sign: Math.sign,
      sqrt: Math.sqrt,
      min: Math.min,
      max: Math.max,
      pow: Math.pow,
      exp: Math.exp,
      log: Math.log,
      log2: Math.log2,
      log10: Math.log10,
      cbrt: Math.cbrt,
      hypot: Math.hypot,
      E: Math.E,
      PI: Math.PI,
      SQRT2: Math.SQRT2,
      LN2: Math.LN2,
      LN10: Math.LN10,
    },
    JSON: {
      parse: (s: string) => JSON.parse(s) as unknown,
      stringify: JSON_STRINGIFY,
    },
    Number: {
      isFinite: Number.isFinite,
      isInteger: Number.isInteger,
      isNaN: Number.isNaN,
      isSafeInteger: Number.isSafeInteger,
      parseFloat: Number.parseFloat,
      parseInt: Number.parseInt,
      MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER,
      MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER,
      EPSILON: Number.EPSILON,
      MAX_VALUE: Number.MAX_VALUE,
      MIN_VALUE: Number.MIN_VALUE,
      POSITIVE_INFINITY: Number.POSITIVE_INFINITY,
      NEGATIVE_INFINITY: Number.NEGATIVE_INFINITY,
      NaN: Number.NaN,
    },
    String: AUTHORED_STRING,
    Array: {
      isArray: Array.isArray,
      of: (...xs: unknown[]) => xs,
    },
    Error: AUTHORED_ERROR,
    Date: AUTHORED_DATE,
    Set: AUTHORED_SET,
    Map: AUTHORED_MAP,
    Object: {
      keys: (o: object) => {
        assertReadable?.(o);
        if (typeof o === "function") return [];
        if (o !== null && typeof o === "object") {
          const rec = enumerableOwn(o);
          return rec === undefined ? [] : Object.keys(rec);
        }
        return Object.keys(o);
      },
      values: (o: object) => {
        assertReadable?.(o);
        if (typeof o === "function") return [];
        if (o !== null && typeof o === "object") {
          const rec = enumerableOwn(o);
          return rec === undefined ? [] : Object.values(rec);
        }
        return Object.values(o);
      },
      entries: (o: object) => {
        assertReadable?.(o);
        if (typeof o === "function") return [];
        if (o !== null && typeof o === "object") {
          const rec = enumerableOwn(o);
          return rec === undefined ? [] : Object.entries(rec);
        }
        return Object.entries(o);
      },
      fromEntries: (e: unknown) => {
        // Authored Map/Set are empty non-records — host fromEntries throws
        // TypeError ("not iterable") and native() remints that as KST_INTERPRETED_FORM_UNSUPPORTED
        // "uncoded host throw". Name the real problem, same shape as
        // SET_METHODS / MAP_METHODS.
        if (isAuthoredMapInstance(e)) {
          throw new InterpError(
            "KST_INTERPRETED_FORM_UNSUPPORTED",
            "Map is not iterable; iterate with for…of",
          );
        }
        if (isAuthoredSetInstance(e)) {
          throw new InterpError(
            "KST_INTERPRETED_FORM_UNSUPPORTED",
            "Set is not iterable; iterate with for…of",
          );
        }
        if (!Array.isArray(e)) {
          // Native iterates a string (an empty one succeeds) and may iterate a copied host object
          // through its dropped prototype, so both stay the abort.
          const detail = `${e === null ? "null" : typeOf(e)} is not iterable`;
          if (
            typeof e === "string" ||
            (typeof e === "object" && e !== null && rebuiltCopyPrototypeMembers(e) !== undefined)
          ) {
            throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", detail);
          }
          throw new RuntimeErrorSignal(
            "TypeError",
            `${nativeMessageValue(e)} is not iterable`,
            detail,
          );
        }
        // Index walk — do not honour a planted own @@iterator. Host
        // Object.fromEntries would call it inside apply; the yielded
        // values would never exist at a crossing.
        // Stay in STDLIB_ARG_SPEC so the result remains a mutable local.
        const entries = itemsFromArrayIndexWalk(e).map((entry): readonly [PropertyKey, unknown] => {
          // An entry's indexed fields must be readable before either is accessed.
          assertReadable?.(entry);
          const detail = "Object.fromEntries entries must be objects";
          // A host function entry is an object natively (it reads as `[undefined, undefined]`): it stays the abort.
          if (typeof entry === "function")
            throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", detail);
          if (entry === null || typeof entry !== "object") {
            throw new RuntimeErrorSignal(
              "TypeError",
              `Iterator value ${nativeMessageValue(entry)} is not an entry object`,
              detail,
            );
          }
          const pair = entry as Record<string, unknown>;
          const key = pair[0];
          // Like scalar stdlib argument slots, keys cannot invoke host coercion.
          // In particular, an array key can contain an opaque external Promise.
          if (!isPrimitiveArg(key)) {
            throw new InterpError(
              "KST_INTERPRETED_FORM_UNSUPPORTED",
              "Object.fromEntries keys must be primitive",
            );
          }
          return [typeof key === "symbol" ? key : String(key), pair[1]];
        });
        return Object.fromEntries(entries);
      },
      hasOwn: (o: object, k: PropertyKey) => Object.hasOwn(o, k),
      isFrozen: (o: unknown) => Object.isFrozen(o),
      is: OBJECT_IS,
      assign: (target: unknown, ...sources: unknown[]) => {
        if (target === null || typeof target !== "object") {
          const detail = "Object.assign target must be an object";
          // Native boxes any other primitive and a function is an object, so those stay the refusal.
          if (target === null || target === undefined) {
            throw new RuntimeErrorSignal(
              "TypeError",
              "Cannot convert undefined or null to object",
              detail,
            );
          }
          throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", detail);
        }
        if (isReadonly(target)) {
          throw new InterpError(
            "KST_FROZEN_VALUE_MUTATED",
            "Object.assign into a read-only target",
          );
        }
        for (const s of sources) {
          assertReadable?.(s);
          const rec = enumerableOwn(s);
          if (rec === undefined) continue;
          for (const k of Object.keys(rec)) {
            if (BLOCKED_KEYS.has(k))
              throw new InterpError(
                "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
                `Object.assign of forbidden key ${k}`,
              );
            (target as Record<string, unknown>)[k] = (rec as Record<string, unknown>)[k];
          }
        }
        return target;
      },
    },
  };

  // Register the free-function materializers by identity so the
  // interpreter's stdlib-call path can charge the alloc axis by result shape.
  const shape = (fn: unknown, s: StdlibAllocShape): void => {
    STDLIB_ALLOC_SHAPE.set(fn as object, s);
  };
  const spec = (
    fn: unknown,
    s: ReadonlySet<number> | typeof STDLIB_ALL_SCALAR_ARGS | typeof STDLIB_ALL_OBJECT_ARGS,
  ): void => {
    STDLIB_ARG_SPEC.set(fn as object, s);
  };
  const json = std.JSON as Record<string, unknown>;
  shape(json.parse, "graph");
  shape(json.stringify, "string");
  spec(json.parse, STDLIB_ALL_SCALAR_ARGS);
  spec(json.stringify, new Set([0]));
  const str = std.String as unknown as Record<string, unknown>;
  shape(AUTHORED_STRING, "string");
  shape(str.fromCharCode, "string");
  shape(str.fromCodePoint, "string");
  spec(str.fromCharCode, STDLIB_ALL_SCALAR_ARGS);
  spec(str.fromCodePoint, STDLIB_ALL_SCALAR_ARGS);
  const arr = std.Array as Record<string, unknown>;
  shape(arr.of, "array");
  spec(arr.isArray, new Set([0]));
  spec(arr.of, STDLIB_ALL_OBJECT_ARGS);
  const obj = std.Object as Record<string, unknown>;
  shape(obj.keys, "keys");
  shape(obj.values, "array");
  shape(obj.entries, "entries");
  shape(obj.fromEntries, "object");
  spec(obj.keys, new Set([0]));
  spec(obj.values, new Set([0]));
  spec(obj.entries, new Set([0]));
  spec(obj.fromEntries, new Set([0]));
  spec(obj.hasOwn, new Set([0]));
  spec(obj.isFrozen, new Set([0]));
  spec(obj.assign, STDLIB_ALL_OBJECT_ARGS);
  spec(obj.is, STDLIB_ALL_OBJECT_ARGS);

  // `.name` / `.length` of a stdlib function read as its native counterpart's.
  const native = (fn: unknown, reference: Function): void => {
    STDLIB_NATIVE_REFERENCE.set(fn as object, reference);
  };
  native(json.parse, JSON.parse);
  native(json.stringify, JSON.stringify);
  native(arr.of, Array.of);
  for (const name of [
    "keys",
    "values",
    "entries",
    "fromEntries",
    "hasOwn",
    "isFrozen",
    "assign",
    "is",
  ] as const) {
    native(obj[name], Object[name]);
  }
  native(AUTHORED_ERROR, Error);
  native(AUTHORED_SET, Set);
  native(AUTHORED_MAP, Map);
  native(AUTHORED_STRING, String);
  const math = std.Math as Record<string, unknown>;
  for (const name of [
    "abs",
    "ceil",
    "floor",
    "round",
    "trunc",
    "sign",
    "sqrt",
    "min",
    "max",
    "pow",
    "exp",
    "log",
    "log2",
    "log10",
    "cbrt",
    "hypot",
  ] as const) {
    spec(math[name], STDLIB_ALL_SCALAR_ARGS);
  }
  const num = std.Number as Record<string, unknown>;
  for (const name of [
    "isFinite",
    "isInteger",
    "isNaN",
    "isSafeInteger",
    "parseFloat",
    "parseInt",
  ] as const) {
    spec(num[name], STDLIB_ALL_SCALAR_ARGS);
  }

  // The linker treats exactly this neutral roster as lexical roots. Refuse a
  // developer drift here before an admitted name can become unbound at runtime.
  const globalNames = Object.keys(std);
  if (
    globalNames.length !== DETERMINISTIC_STDLIB_GLOBAL_NAMES.size ||
    globalNames.some((name) => !DETERMINISTIC_STDLIB_GLOBAL_NAMES.has(name))
  ) {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "deterministic stdlib global roster mismatch",
    );
  }

  for (const kind of ["Math", "JSON", "Number", "Object", "Array", "String", "Error"] as const) {
    STDLIB_NAMESPACE_KIND.set(std[kind] as object, kind);
  }

  return deepFreeze(std);
}

/** Stdlib namespace value -> its `NATIVE_MEMBER_GAPS` kind, by identity. */
const STDLIB_NAMESPACE_KIND = new WeakMap<object, NativeMemberGapKind>();

/** The gap kind of a stdlib namespace (`Math`, `JSON`, `String`, …), else undefined. */
export function stdlibNamespaceKind(value: object): NativeMemberGapKind | undefined {
  return STDLIB_NAMESPACE_KIND.get(value);
}

/** Stdlib function -> the native function whose `name` / `length` it reports. */
const STDLIB_NATIVE_REFERENCE = new WeakMap<object, Function>();

/** The native function whose `name` and `length` a stdlib function reports (itself when native). */
export function stdlibNativeReference(fn: Function): Function {
  return STDLIB_NATIVE_REFERENCE.get(fn) ?? fn;
}

/**
 * `String(value)`: native for a primitive (`String()` is `""`). An object or
 * function converts through its own `toString` natively, which the
 * interpreted tier cannot reproduce exactly, so it refuses (KST_VALUE_HAS_NO_TEXT). The
 * static members are the native ones.
 */
export const AUTHORED_STRING = Object.assign(
  function String(value?: unknown): string {
    // eslint-disable-next-line prefer-rest-params
    if (arguments.length === 0) return "";
    if (value !== null && (typeof value === "object" || typeof value === "function")) {
      throw new InterpError(
        "KST_VALUE_HAS_NO_TEXT",
        "String() of an object or function has no exact text on the interpreted tier",
      );
    }
    return globalThis.String(value);
  },
  { fromCharCode: String.fromCharCode, fromCodePoint: String.fromCodePoint },
);

/** `Object.is`; the interpreter compares imported callables by the function an adapter wraps first. */
export const OBJECT_IS = function is(left: unknown, right: unknown): boolean {
  return Object.is(left, right);
};

/**
 * `JSON.stringify(value, replacer, space)`: `space` is native; a replacer
 * would call back into interpreted code from the host serializer, so a
 * non-null one refuses (KST_INTERPRETED_FORM_UNSUPPORTED).
 */
export const JSON_STRINGIFY = function stringify(
  value: unknown,
  replacer?: unknown,
  space?: unknown,
): string {
  if (replacer !== null && replacer !== undefined) {
    throw new InterpError(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      "JSON.stringify with a replacer is not supported on the interpreted tier",
    );
  }
  return jsonStringifyNoHooks(value, space as string | number | undefined);
};

/**
 * JSON.stringify without ever invoking `toJSON` (own or inherited). A
 * callable `toJSON` is the same discovery path as host ToPrimitive: an
 * injected function planted on a value would run unmetered with `this`
 * bound to authored data. Refuse with KST_INTERPRETED_FORM_UNSUPPORTED; do not name Date — Date
 * is an object with a callable `toJSON` and is covered by this walk.
 */
function jsonStringifyNoHooks(v: unknown, space?: string | number): string {
  refuseCallableToJSON(v);
  // Same own-enumerable-record predicate the rest of the stdlib walks use.
  // Without it `JSON.stringify` reaches an injected wrapper's own fields —
  // `JSON.stringify(w)` on a host `class Wrap { live }` printed
  // `{"live":[1]}` while `Object.keys(w)` / `Object.values(w)` /
  // `Object.assign({}, w)` all correctly saw nothing. One serializer must not
  // disagree with the other three about what an authored object is.
  // An interpreted function serializes as native JSON treats a function
  // (omitted, `null` in an array). The interpreter resolves nested import
  // cells before the call (#1012); one left without a frame refuses rather
  // than printing `{}`.
  return JSON.stringify(
    v,
    (_key, value: unknown) => {
      if (isInvocationBinding(value)) {
        throw new InterpError(
          "KST_VALUE_HAS_NO_TEXT",
          "an imported binding nested in a value cannot be serialized on the interpreted tier",
        );
      }
      if (isClosure(value) || isMethodRef(value)) return undefined;
      // An authored Date serializes as native `Date.prototype.toJSON` does.
      const epoch = authoredDateEpochMs(value);
      if (epoch !== undefined) return Number.isFinite(epoch) ? new Date(epoch).toISOString() : null;
      return value !== null && typeof value === "object" && !isOwnEnumerableRecord(value)
        ? {}
        : value;
    },
    space,
  );
}

function refuseCallableToJSON(v: unknown): void {
  const seen = new WeakSet<object>();
  const stack: unknown[] = [v];
  while (stack.length > 0) {
    const x = stack.pop();
    // A host function's own hook runs natively too. `in`, not a read: a getter would run here.
    if (typeof x === "function" && "toJSON" in x) {
      throw new InterpError(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        "JSON.stringify of a value with a toJSON method is not supported on the interpreted tier",
      );
    }
    if (x === null || typeof x !== "object") continue;
    if (seen.has(x)) continue;
    seen.add(x);
    const toJSON = (x as { toJSON?: unknown }).toJSON;
    // An authored `toJSON` (an interpreted closure or a bound method) would
    // run natively as a hook; the interpreted tier cannot call it there.
    if (typeof toJSON === "function" || isClosure(toJSON) || isMethodRef(toJSON)) {
      throw new InterpError(
        "KST_INTERPRETED_FORM_UNSUPPORTED",
        "JSON.stringify of a value with a toJSON method is not supported on the interpreted tier",
      );
    }
    if (Array.isArray(x)) {
      for (const el of itemsFromArrayIndexWalk(x)) stack.push(el);
    } else {
      for (const k of Object.keys(x)) stack.push((x as Record<string, unknown>)[k]);
    }
  }
}

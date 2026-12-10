import type { NormNode } from "@karst/nf-core";
import { childAt, childCount, isRuntimeChild } from "@karst/nf-core";

import {
  InterpError,
  isHostDiagnostic,
  isInterpError,
  isInterpreterHostAbort,
  isInterpretedException,
} from "./errors";
import type { Scope } from "./env";

const CLOSURES = new WeakSet<object>();
const METHOD_REFS = new WeakSet<object>();
const INVOCATION_BINDINGS = new WeakSet<object>();
const CLOSURE_NAMES = new WeakMap<Closure, string | undefined>();
const METHOD_NAMES = new WeakMap<MethodRef, string>();

type ClosureInitialization = {
  params: readonly string[];
  body: NormNode;
  env: Scope;
  name: string | undefined;
  paramNodes: readonly NormNode[];
  lifetime?: { active: boolean };
  withoutPrototype: boolean;
  async?: true;
  generator?: true;
  receiver?: ClosureReceiver;
};

/**
 * How a closure binds `this` (relaxed profile only). `"call"`: a non-arrow
 * function that uses `this` binds the receiver of each call. A bound closure
 * (`f.bind(r, ...a)`) runs `target` with a fixed receiver and leading
 * arguments. Absent: an arrow, or a function that never reads its receiver.
 */
export type ClosureReceiver = "call" | BoundReceiver;

/**
 * Binding a bound closure flattens: `target` is never itself bound, so a call
 * of any bound closure is one hop. `target` is an interpreted function, a
 * method reference (`xs.push.bind(xs)`) or a stdlib callable
 * (`Math.max.bind(null)`). `length` is the native bound length.
 */
export interface BoundReceiver {
  readonly target: Closure | MethodRef | Function;
  readonly receiver: unknown;
  readonly args: readonly unknown[];
  readonly length: number;
}

type MethodRefInitialization = {
  receiver: unknown;
  method: string;
};

// Instantiation-initialized (`var`, no initializer). Direct relative imports
// may construct a wrapper before the authorized slots hub loads, so writes
// queue until the one provider binds; package entry imports bind immediately.
var setClosureSlots: (c: Closure, slots: ClosureInitialization) => void;
var setMethodRefSlots: (m: MethodRef, slots: MethodRefInitialization) => void;
const pendingClosureSlots: Array<readonly [Closure, ClosureInitialization]> = [];
const pendingMethodRefSlots: Array<readonly [MethodRef, MethodRefInitialization]> = [];

export function provideValueSlots(accessors: {
  setClosureSlots: (c: Closure, slots: ClosureInitialization) => void;
  setMethodRefSlots: (m: MethodRef, slots: MethodRefInitialization) => void;
}): void {
  if (setClosureSlots !== undefined) throw new Error("slots already provided");
  setClosureSlots = accessors.setClosureSlots;
  setMethodRefSlots = accessors.setMethodRefSlots;
  for (const [closure, slots] of pendingClosureSlots) setClosureSlots(closure, slots);
  for (const [method, slots] of pendingMethodRefSlots) setMethodRefSlots(method, slots);
  pendingClosureSlots.length = 0;
  pendingMethodRefSlots.length = 0;
}

/**
 * An interpreted function value. Exposes no properties to interpreted code.
 * Slots live in a WeakMap in `slots.ts` — not enumerable own keys,
 * not GOPN-visible, and not prototype getters. Host JS `wrapper.env` /
 * `wrapper.params` / `wrapper.body` read `undefined`. Identity is the
 * WeakSet, not these names. This file does not re-export the slot accessors;
 * a relative import of `values.ts` cannot recover `env` or `receiver`.
 */
export class Closure {
  // Nominal brand only. Slots are in the slots-module WeakMap; this field is
  // not a getter and is invisible to host JS. An empty class is structurally
  // `{}` and collapses every `isClosure` type predicate to `never`.
  // oxlint-disable-next-line eslint/no-unused-private-class-members -- nominal brand: keeps the class from typing as `{}`
  readonly #nominal = true;

  constructor(
    params: readonly string[],
    /** Arrow expression body or Block. */
    body: NormNode,
    env: Scope,
    name: string | undefined,
    /** Full Param nodes — defaults, rest, and destructuring bind from these. */
    paramNodes: readonly NormNode[] = [],
    lifetime?: { active: boolean },
    /**
     * Relaxed profile only: an `async` function, whose calls return a Promise, or a sync
     * generator, whose calls return a generator object.
     */
    flavor?: "async" | "generator",
    /** Relaxed profile only: how the closure binds `this`. */
    receiver?: ClosureReceiver,
    /**
     * Native code creates it without an own `prototype`: an arrow, method, async or bound
     * function. `"prototype" in f` is `false` for it; a plain function's `prototype` is a
     * forbidden read. A slot, not a WeakSet: arrows are created on hot paths.
     */
    withoutPrototype = false,
  ) {
    const slots: ClosureInitialization = {
      params,
      body,
      env,
      name,
      paramNodes,
      lifetime,
      withoutPrototype,
    };
    if (flavor === "async") slots.async = true;
    else if (flavor === "generator") slots.generator = true;
    if (receiver !== undefined) slots.receiver = receiver;
    if (setClosureSlots === undefined) pendingClosureSlots.push([this, slots]);
    else setClosureSlots(this, slots);
    CLOSURE_NAMES.set(this, name);
    Object.freeze(this);
    CLOSURES.add(this);
  }
}

/**
 * A bound stdlib method (`xs.push`, `"a".toUpperCase`) extracted by member
 * read. Dispatched by the interpreter; carries no host `this` leakage.
 * WeakMap slots for the same reason as {@link Closure}: a getter named
 * `receiver` is a live handle (`cap(xs.push)` then `w.receiver.push(9)`).
 */
export class MethodRef {
  // oxlint-disable-next-line eslint/no-unused-private-class-members -- nominal brand: keeps the class from typing as `{}`
  readonly #nominal = true;

  constructor(receiver: unknown, method: string) {
    const slots = { receiver, method };
    if (setMethodRefSlots === undefined) pendingMethodRefSlots.push([this, slots]);
    else setMethodRefSlots(this, slots);
    METHOD_NAMES.set(this, method);
    Object.freeze(this);
    METHOD_REFS.add(this);
  }
}

/** Opaque symbolic import resolved only against an active linked invocation. */
export class InvocationBinding {
  // oxlint-disable-next-line eslint/no-unused-private-class-members -- nominal brand: keeps the class from typing as `{}`
  readonly #nominal = true;

  constructor() {
    Object.freeze(this);
    INVOCATION_BINDINGS.add(this);
  }
}

const USES_THIS = new WeakMap<NormNode, boolean>();

/**
 * A non-arrow function node uses `this`: its parameters or body contain
 * `This` outside every nested non-arrow function (the effects analyzer's
 * `usesThis`). Computed once per node.
 */
export function functionUsesThis(fn: NormNode): boolean {
  const known = USES_THIS.get(fn);
  if (known !== undefined) return known;
  let uses = false;
  const pending: NormNode[] = [];
  for (let i = 0; i < childCount(fn); i += 1)
    if (isRuntimeChild(fn, i)) pending.push(childAt(fn, i));
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.kind === "This") {
      uses = true;
      break;
    }
    if (node.kind === "FuncDecl" || node.kind === "FunctionExpr") continue;
    for (let i = 0; i < childCount(node); i += 1) {
      if (isRuntimeChild(node, i)) pending.push(childAt(node, i));
    }
  }
  USES_THIS.set(fn, uses);
  return uses;
}

/** Trap-free identity. `instanceof Closure` walks `[[GetPrototypeOf]]` and
 *  is forgeable / throwable by a hostile Proxy; this is not. Never
 *  `instanceof` a value the host supplied. */
export const isClosure = (v: unknown): v is Closure =>
  typeof v === "object" && v !== null && CLOSURES.has(v as object);

/** Trap-free identity. Same reason as {@link isClosure}. */
export const isMethodRef = (v: unknown): v is MethodRef =>
  typeof v === "object" && v !== null && METHOD_REFS.has(v as object);

export const isInvocationBinding = (v: unknown): v is InvocationBinding =>
  typeof v === "object" && v !== null && INVOCATION_BINDINGS.has(v as object);

export type Callable = Closure | MethodRef | ((...args: unknown[]) => unknown);

export const isCallableValue = (v: unknown): boolean =>
  isClosure(v) || isMethodRef(v) || typeof v === "function";

/**
 * Prototype for interp-owned Date / Set / Map instances. Neither
 * `Object.prototype` nor `null`, so {@link isOwnEnumerableRecord} is false
 * and a planted own key is invisible to Object.keys/values/assign and
 * object rest/spread. Not `preventExtensions`: an empty non-extensible
 * object is vacuously `Object.isFrozen`, and the KST_FROZEN_VALUE_MUTATED mutation guard
 * reads that bit — a fresh collection must stay mutable.
 */
const AUTHORED_INSTANCE_PROTO: object = Object.freeze(Object.create(null));
const AUTHORED_NON_RECORDS: WeakSet<object> = new WeakSet();

/** Empty authored instance — Date / Set / Map constructors. */
export function mintAuthoredInstance(): object {
  const instance = Object.create(AUTHORED_INSTANCE_PROTO) as object;
  AUTHORED_NON_RECORDS.add(instance);
  return instance;
}

/**
 * Authored records whose own fields native code does not enumerate (an
 * authored `Error`'s `message` and `name`): readable by name, invisible to
 * key walks, spread, rest and JSON.
 */
const NON_ENUMERABLE_RECORDS: WeakSet<object> = new WeakSet();

export function markNonEnumerableRecord(record: object): void {
  NON_ENUMERABLE_RECORDS.add(record);
}

/** Interp-owned Date / Set / Map identity. WeakSet membership, not a duck type. */
export function isAuthoredInstance(value: unknown): boolean {
  return typeof value === "object" && value !== null && AUTHORED_NON_RECORDS.has(value);
}

/**
 * Own-enumerable rest/spread/stdlib source. Deny-by-default: only arrays
 * and null-proto / Object.prototype records. Closures, MethodRefs, host
 * functions, host handles, authored Date/Set/Map, and any later wrapper
 * class are not records — object rest is empty and Object.keys/values/
 * entries/assign plus JSON.stringify walk nothing, matching JS `{...fn}`
 * and `readProperty`'s "functions expose nothing" contract.
 */
export function isOwnEnumerableRecord(value: unknown): value is object {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return true;
  if (AUTHORED_NON_RECORDS.has(value) || NON_ENUMERABLE_RECORDS.has(value)) return false;
  // Unreachable for anything minted via mintAuthoredInstance (Date/Set/Map).
  // Labelled belt-and-braces if a later constructor attaches a store without
  // going through that mint.
  if (isAuthoredSetInstance(value) || isAuthoredMapInstance(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Interp-owned Set/Map backing stores. The authored instance is an empty
 * non-record; the host collection is never handed to authored code.
 * Identity is WeakMap membership, never `instanceof` and never a duck type.
 * Lives here so `freeze.ts` and `stdlib.ts` can both see it without a cycle
 * (`stdlib` already imports `freeze`).
 *
 * The WeakMaps, attach, and store getters stay module-private — exporting
 * them would re-open the host-collection fence (a relative import recovering the
 * host collection and calling `Set.prototype.add` past KST_FROZEN_VALUE_MUTATED).
 */
const AUTHORED_SETS: WeakMap<object, Set<unknown>> = new WeakMap();
const AUTHORED_MAPS: WeakMap<object, Map<unknown, unknown>> = new WeakMap();

function setStoreOf(value: unknown): Set<unknown> | undefined {
  return typeof value === "object" && value !== null ? AUTHORED_SETS.get(value) : undefined;
}

function mapStoreOf(value: unknown): Map<unknown, unknown> | undefined {
  return typeof value === "object" && value !== null ? AUTHORED_MAPS.get(value) : undefined;
}

export function isAuthoredSetInstance(value: unknown): boolean {
  return setStoreOf(value) !== undefined;
}

export function isAuthoredMapInstance(value: unknown): boolean {
  return mapStoreOf(value) !== undefined;
}

export function mintAuthoredSet(items?: readonly unknown[]): object {
  const instance = mintAuthoredInstance();
  AUTHORED_SETS.set(instance, new Set(items));
  return instance;
}

export function mintAuthoredMap(pairs?: readonly unknown[]): object {
  const instance = mintAuthoredInstance();
  const store = new Map<unknown, unknown>();
  AUTHORED_MAPS.set(instance, store);
  if (pairs !== undefined) {
    for (const item of pairs) {
      if (!Array.isArray(item)) {
        throw new InterpError(
          "KST_INTERPRETED_FORM_UNSUPPORTED",
          "Map constructor iterable entries must be arrays of [key, value]",
        );
      }
      store.set(item[0], item[1]);
    }
  }
  return instance;
}

export function authoredSetSize(value: unknown): number | undefined {
  return setStoreOf(value)?.size;
}

export function authoredMapSize(value: unknown): number | undefined {
  return mapStoreOf(value)?.size;
}

export function authoredSetHas(value: unknown, item: unknown): boolean | undefined {
  const store = setStoreOf(value);
  return store === undefined ? undefined : store.has(item);
}

export function authoredSetAdd(value: unknown, item: unknown): boolean {
  const store = setStoreOf(value);
  if (store === undefined) return false;
  store.add(item);
  return true;
}

export function authoredSetDelete(value: unknown, item: unknown): boolean | undefined {
  const store = setStoreOf(value);
  return store === undefined ? undefined : store.delete(item);
}

export function authoredSetClear(value: unknown): boolean {
  const store = setStoreOf(value);
  if (store === undefined) return false;
  store.clear();
  return true;
}

export function authoredMapHas(value: unknown, key: unknown): boolean | undefined {
  const store = mapStoreOf(value);
  return store === undefined ? undefined : store.has(key);
}

/** Missing key and non-map both return `undefined` — same as `Map.get`.
 *  The only caller already checked `isAuthoredMapInstance`. */
export function authoredMapGet(value: unknown, key: unknown): unknown {
  return mapStoreOf(value)?.get(key);
}

export function authoredMapSet(value: unknown, key: unknown, item: unknown): boolean {
  const store = mapStoreOf(value);
  if (store === undefined) return false;
  store.set(key, item);
  return true;
}

export function authoredMapDelete(value: unknown, key: unknown): boolean | undefined {
  const store = mapStoreOf(value);
  return store === undefined ? undefined : store.delete(key);
}

export function authoredMapClear(value: unknown): boolean {
  const store = mapStoreOf(value);
  if (store === undefined) return false;
  store.clear();
  return true;
}

/** Visit backing elements. Returns false when `value` is not an authored Set. */
export function forEachAuthoredSetElement(value: unknown, visit: (el: unknown) => void): boolean {
  const store = setStoreOf(value);
  if (store === undefined) return false;
  for (const el of store) visit(el);
  return true;
}

/** Visit backing entries. Returns false when `value` is not an authored Map. */
export function forEachAuthoredMapEntry(
  value: unknown,
  visit: (key: unknown, item: unknown) => void,
): boolean {
  const store = mapStoreOf(value);
  if (store === undefined) return false;
  for (const [k, v] of store) visit(k, v);
  return true;
}

/** `typeof` for interpreter values. */
export function typeOf(v: unknown): string {
  if (isClosure(v) || isMethodRef(v)) return "function";
  return typeof v;
}

/**
 * What `toDisplayString` throws for a Symbol, where native ToString throws its
 * TypeError; the evaluator raises that error, catchable, at its node.
 */
export const SYMBOL_STRING_CONVERSION: object = Object.freeze({});

/** Native ToString's message for a Symbol. */
export const SYMBOL_STRING_MESSAGE = "Cannot convert a Symbol value to a string";

/**
 * Strict string conversion (templates, `+` concatenation, the default sort
 * order); relaxed code converts by native ToPrimitive in the evaluator. An
 * array with its own `toString`, `join` or `valueOf`, or a record with its own
 * `toString` or `valueOf`, either with its own `Symbol.toPrimitive`, refuses
 * KST_INTERPRETED_FORM_UNSUPPORTED: native conversion may call it, and strict conversion calls no
 * authored code. A function, nested ones included, refuses KST_VALUE_HAS_NO_TEXT: its native
 * text is its source, which the interpreted tier does not have. A Symbol,
 * nested ones included, throws `SYMBOL_STRING_CONVERSION`.
 */
export function toDisplayString(v: unknown): string {
  return displayString(v, true);
}

/**
 * A display string that never refuses for a conversion member: an array joins
 * its elements and a record is `[object Object]`. For an uncaught throw's
 * projection, which reports the value and calls nothing.
 */
export function toProjectedDisplayString(v: unknown): string {
  return displayString(v, false);
}

const CONVERSION_MEMBERS: readonly string[] = ["toString", "valueOf"];
const ARRAY_CONVERSION_MEMBERS: readonly string[] = ["toString", "join", "valueOf"];

/** An own `Symbol.toPrimitive` is what native conversion calls first, so it refuses too. */
function refuseOwnConversion(v: object, members: readonly string[], kind: string): void {
  if (members.some((member) => Object.hasOwn(v, member)) || Object.hasOwn(v, Symbol.toPrimitive)) {
    throw new InterpError(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      `converting ${kind} with its own ${members.join(" or ")} or Symbol.toPrimitive is not modelled on the interpreted tier`,
    );
  }
}

/**
 * A record's own `Symbol.toStringTag` string, which native `Object.prototype.toString` prints. An
 * accessor refuses KST_INTERPRETED_FORM_UNSUPPORTED where conversion refuses, since reading it would run its getter.
 */
function ownStringTag(v: object, refuse: boolean): string | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(v, Symbol.toStringTag);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) {
    if (!refuse) return undefined;
    throw new InterpError(
      "KST_INTERPRETED_FORM_UNSUPPORTED",
      "converting a record with a Symbol.toStringTag accessor is not modelled on the interpreted tier",
    );
  }
  return typeof descriptor.value === "string" ? descriptor.value : undefined;
}

function displayString(v: unknown, refuse: boolean): string {
  if (typeof v === "string") return v;
  // oxlint-disable-next-line no-throw-literal -- an identity marker the evaluator recodes
  if (typeof v === "symbol" && refuse) throw SYMBOL_STRING_CONVERSION;
  if (refuse && (isClosure(v) || isMethodRef(v) || typeof v === "function")) {
    throw new InterpError(
      "KST_VALUE_HAS_NO_TEXT",
      "a function's text is its source, which the interpreted tier does not have",
    );
  }
  if (isClosure(v)) return `[function ${CLOSURE_NAMES.get(v) ?? "anonymous"}]`;
  if (isMethodRef(v)) return `[function ${METHOD_NAMES.get(v)}]`;
  if (typeof v === "function") return "[function host]";
  if (v === null || v === undefined || typeof v !== "object") return String(v);
  // A nested import cell (`${[fn]}`) has no string form of its own (#1010).
  if (isInvocationBinding(v)) {
    throw new InterpError(
      "KST_VALUE_HAS_NO_TEXT",
      "an imported binding nested in a value cannot be converted to a string on the interpreted tier",
    );
  }
  try {
    if (Array.isArray(v)) {
      if (refuse) refuseOwnConversion(v, ARRAY_CONVERSION_MEMBERS, "an array");
      return v
        .map((x) => (x === null || x === undefined ? "" : displayString(x, refuse)))
        .join(",");
    }
    if (isAuthoredSetInstance(v)) return "[object Set]";
    if (isAuthoredMapInstance(v)) return "[object Map]";
    if (refuse) refuseOwnConversion(v, CONVERSION_MEMBERS, "a record");
    return `[object ${ownStringTag(v, refuse) ?? "Object"}]`;
  } catch (e) {
    if (
      e === SYMBOL_STRING_CONVERSION ||
      isInterpError(e) ||
      isInterpretedException(e) ||
      isHostDiagnostic(e) ||
      isInterpreterHostAbort(e)
    )
      throw e;
    throw new InterpError("KST_INTERPRETED_FORM_UNSUPPORTED", "uncoded host throw");
  }
}

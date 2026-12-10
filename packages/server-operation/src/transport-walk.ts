/**
 * Single fail-closed transport walker — sole authority on valid transport shape.
 * Portable structural checks only: no Node builtins (`.` surface).
 * Accepts plain objects, plain arrays, JSON primitives and finite Date snapshots. Refuses cycles,
 * accessors, symbol/non-enumerable/extra array keys, typed arrays, Map/Set/
 * RegExp/functions/class instances, non-finite/bigint/
 * top-level/array undefined and symbol. Own record undefined retains presence.
 * Transparent Proxy is not portably detectable; `./host`
 * injects `util.types.isProxy`; a non-Node host must provide an equivalent
 * or accept the limit. Never silent strip/mangle/throw-of-raw.
 */

import { transportDateMilliseconds } from "./transport-date";

/**
 * Typed refusal reasons from the walker. Callers map these to ValidationFailure,
 * StructuralCopyError, or journal/codec failures as appropriate.
 */
export type TransportWalkRefuseReason = "cycle" | "exotic" | "unsupported-value" | "accessor";

export type TransportWalkResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: TransportWalkRefuseReason;
      readonly path?: readonly string[];
    };

export type TransportWalkOptions = {
  /**
   * Optional engine-specific exotic detector (e.g. Node `util.types.isProxy`).
   * Invoked after portable checks pass for objects; if it returns true the
   * value is refused as `exotic`. Never required on the `.` surface.
   */
  readonly isExotic?: (value: object) => boolean;
};

/** A path under walk: a stack the walk pushes and pops, spelled only when it refuses. */
type WalkPath = readonly (string | number)[];

const OK: TransportWalkResult = Object.freeze({ ok: true });

function fail(reason: TransportWalkRefuseReason, path: WalkPath): TransportWalkResult {
  return {
    ok: false,
    reason,
    ...(path.length > 0 ? { path: Object.freeze(path.map(String)) as readonly string[] } : {}),
  };
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const MAX_ARRAY_INDEX = 2 ** 32 - 2;

function parseCanonicalArrayIndex(name: string): number | undefined {
  if (!/^(0|[1-9]\d*)$/.test(name)) return undefined;
  const index = Number(name);
  if (!Number.isInteger(index) || index < 0 || index > MAX_ARRAY_INDEX || String(index) !== name) {
    return undefined;
  }
  return index;
}

/**
 * Own-key inventory for plain objects and arrays: refuse symbols, non-enumerable
 * names, accessors, and (on arrays) non-index own properties.
 */
function inspectOwnKeys(obj: object, path: WalkPath, arrayMode: boolean): TransportWalkResult {
  const symbols = Object.getOwnPropertySymbols(obj);
  if (symbols.length > 0) {
    return fail("unsupported-value", [...path, String(symbols[0])]);
  }
  const names = Object.getOwnPropertyNames(obj);
  let arrayLength = 0;
  let arrayIndexCount = 0;
  if (arrayMode) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(obj, "length");
    if (
      !lengthDescriptor ||
      typeof lengthDescriptor.value !== "number" ||
      !Number.isInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0
    ) {
      return fail("exotic", [...path, "length"]);
    }
    arrayLength = lengthDescriptor.value;
  }
  for (const name of names) {
    const desc = Object.getOwnPropertyDescriptor(obj, name);
    if (!desc) continue;
    if (typeof desc.get === "function" || typeof desc.set === "function") {
      return fail("accessor", [...path, name]);
    }
    if (!desc.enumerable) {
      // Array `length` is non-enumerable by definition — allow it only there.
      if (arrayMode && name === "length") continue;
      return fail("unsupported-value", [...path, name]);
    }
    if (arrayMode) {
      // Only dense canonical uint32 index names + length are allowed.
      if (name === "length") continue;
      const index = parseCanonicalArrayIndex(name);
      if (index === undefined || index >= arrayLength) {
        return fail("exotic", [...path, name]);
      }
      arrayIndexCount += 1;
    }
  }
  if (arrayMode && arrayIndexCount !== arrayLength) {
    return fail("exotic", path);
  }
  return OK;
}

/**
 * Walk a value with portable structural rules. Pure check — does not copy,
 * freeze, or mutate. Shared non-cyclic DAG substructure is allowed.
 */
export function walkTransportValue(
  value: unknown,
  path: readonly string[] = [],
  options?: TransportWalkOptions,
): TransportWalkResult {
  try {
    return walkInner(value, [...path], new WeakSet<object>(), options);
  } catch {
    // Reflective operations on Proxy/revoked Proxy values may throw. The
    // transport interface never exposes the trap exception or its payload.
    return fail("exotic", path);
  }
}

/** Dense ordinary argument-array inventory; each slot has its own value gate. */
export function walkTransportTupleShape(
  value: unknown,
  options?: TransportWalkOptions,
): TransportWalkResult {
  try {
    if (!Array.isArray(value)) return fail("exotic", []);
    if (options?.isExotic?.(value) || Object.getPrototypeOf(value) !== Array.prototype) {
      return fail("exotic", []);
    }
    return inspectOwnKeys(value, [], true);
  } catch {
    return fail("exotic", []);
  }
}

function walkInner(
  value: unknown,
  path: (string | number)[],
  visiting: WeakSet<object>,
  options: TransportWalkOptions | undefined,
): TransportWalkResult {
  if (value === null) return OK;
  const t = typeof value;
  if (t === "boolean" || t === "string") return OK;
  if (t === "number") {
    if (!Number.isFinite(value as number) || Object.is(value, -0)) {
      return fail("unsupported-value", path);
    }
    return OK;
  }
  if (t === "undefined" || t === "symbol" || t === "bigint" || t === "function") {
    return fail("unsupported-value", path);
  }
  if (t !== "object") {
    return fail("exotic", path);
  }

  const obj = value as object;
  if (visiting.has(obj)) {
    return fail("cycle", path);
  }

  // A trusted host detector must run before *any* reflective or brand check.
  // `instanceof`, `ArrayBuffer.isView`, prototype reads, and own-key inventory
  // can all invoke Proxy traps. Refuse a known exotic identity first.
  if (options?.isExotic?.(obj)) {
    return fail("exotic", path);
  }

  // Typed arrays / buffers / host collections before plain-object checks.
  if (
    ArrayBuffer.isView(obj) ||
    obj instanceof ArrayBuffer ||
    obj instanceof Map ||
    obj instanceof Set ||
    obj instanceof WeakMap ||
    obj instanceof WeakSet ||
    obj instanceof RegExp ||
    obj instanceof Error ||
    obj instanceof Promise
  ) {
    return fail("exotic", path);
  }

  if (obj instanceof Date || Object.getPrototypeOf(obj) === Date.prototype) {
    return transportDateMilliseconds(obj) === undefined ? fail("exotic", path) : OK;
  }

  if (Array.isArray(obj)) {
    // Only ordinary arrays are transport values. Subclasses/custom prototypes
    // can replace inherited traversal methods or supply inherited indices.
    if (Object.getPrototypeOf(obj) !== Array.prototype) {
      return fail("exotic", path);
    }
    // Extra own properties / accessors / symbols on the array itself.
    const keysOk = inspectOwnKeys(obj, path, true);
    if (!keysOk.ok) return keysOk;
    visiting.add(obj);
    try {
      for (let i = 0; i < obj.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(obj, i);
        if (!descriptor || !("value" in descriptor)) {
          return fail("exotic", [...path, i]);
        }
        path.push(i);
        const r = walkInner(descriptor.value, path, visiting, options);
        path.pop();
        if (!r.ok) return r;
      }
      return OK;
    } finally {
      visiting.delete(obj);
    }
  }

  if (!isPlainObject(obj)) {
    return fail("exotic", path);
  }

  const keysOk = inspectOwnKeys(obj, path, false);
  if (!keysOk.ok) return keysOk;

  visiting.add(obj);
  try {
    // Enumerate only own enumerable string keys (already validated above).
    for (const k of Object.keys(obj as object)) {
      const descriptor = Object.getOwnPropertyDescriptor(obj, k);
      if (!descriptor || !("value" in descriptor)) {
        return fail("exotic", [...path, k]);
      }
      // Optional record fields preserve explicit presence; array slots and roots
      // still use the ordinary value gate above.
      if (descriptor.value === undefined) continue;
      path.push(k);
      const r = walkInner(descriptor.value, path, visiting, options);
      path.pop();
      if (!r.ok) return r;
    }
    return OK;
  } finally {
    visiting.delete(obj);
  }
}

/**
 * Map a walker refusal to a stable ValidationFailure-style reason string used
 * by validate/codec surfaces.
 */
export function walkReasonToValidationReason(reason: TransportWalkRefuseReason): string {
  switch (reason) {
    case "cycle":
      return "cycle";
    case "accessor":
      return "unsupported-value";
    case "exotic":
      return "mutable-host-object";
    case "unsupported-value":
      return "unsupported-value";
    default:
      return "unsupported-value";
  }
}

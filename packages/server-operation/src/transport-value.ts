/**
 * Validate + deep-freeze transport values against a contract.
 * Refuse cycles, refs, capabilities, signals, mutable host objects.
 * Structural gates owned by the fail-closed walker in {@link ./transport-walk};
 * the host remains the validation gate and downstream primitives are
 * defense-in-depth, not second validators.
 * Portable: no Node builtins / no `node:util` (browser-shared `.` surface).
 */

import type { TransportTupleContract, TransportValueContract } from "./contracts";
import type { ValidationFailure } from "./failure";
import { isServerFunctionRef } from "./contracts";
import { transportDateMilliseconds } from "./transport-date";
import {
  walkReasonToValidationReason,
  walkTransportValue,
  walkTransportTupleShape,
  type TransportWalkOptions,
  type TransportWalkRefuseReason,
} from "./transport-walk";

export type TransportValidationResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: ValidationFailure };

function fail(reason: string, path: readonly string[]): TransportValidationResult {
  return {
    ok: false,
    failure: Object.freeze({
      reason,
      ...(path.length > 0 ? { path: Object.freeze([...path]) } : {}),
    }),
  };
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function looksLikeSignal(value: object): boolean {
  // Refuse common signal shapes without importing client-runtime.
  if ("peek" in value && typeof (value as { peek: unknown }).peek === "function") {
    return true;
  }
  if ("subscribe" in value && typeof (value as { subscribe: unknown }).subscribe === "function") {
    return true;
  }
  return false;
}

function looksLikeCapability(value: object): boolean {
  if (isServerFunctionRef(value)) return true;
  // Frozen brand-less objects that carry call/apply host methods are refused.
  if (typeof (value as { call?: unknown }).call === "function") return true;
  return false;
}

/** Typed refusal codes from {@link structuralCopyAndFreeze}. */
export type StructuralCopyErrorCode = "structural-copy-cycle" | "structural-copy-exotic";

/**
 * Thrown when {@link structuralCopyAndFreeze} refuses a value: true cycle or
 * unsupported shape (class instance, Map/Set, invalid/decorated Date, function, accessors, …).
 * Fail-closed escape hatch for unvalidated / exotic graphs at copy boundaries.
 *
 * Transparent Proxy-of-plain-object is **not** portably detected (see
 * transport-walk residual risk).
 */
export class StructuralCopyError extends Error {
  readonly code: StructuralCopyErrorCode;
  constructor(code: StructuralCopyErrorCode, message?: string) {
    super(
      message ??
        (code === "structural-copy-cycle"
          ? "cycle detected during structural copy"
          : "exotic value refused during structural copy"),
    );
    this.name = "StructuralCopyError";
    this.code = code;
  }
}

/**
 * Cycle-specific subclass of {@link StructuralCopyError} (stable public
 * name). Prefer catching {@link StructuralCopyError} and branching on
 * `code` when both cycle and exotic matter.
 */
export class StructuralCopyCycleError extends StructuralCopyError {
  constructor(message = "cycle detected during structural copy") {
    super("structural-copy-cycle", message);
    this.name = "StructuralCopyCycleError";
  }
}

function throwFromWalk(reason: TransportWalkRefuseReason): never {
  if (reason === "cycle") {
    throw new StructuralCopyCycleError();
  }
  throw new StructuralCopyError("structural-copy-exotic");
}

/**
 * Structural deep-copy then freeze a JSON-like transport shape. Always
 * copies — never early-returns on a shallow-frozen outer (child graphs may
 * still be mutable). Cycle-safe (gray/visiting WeakSet): shared non-cyclic
 * DAGs succeed; a true cycle throws {@link StructuralCopyCycleError}.
 *
 * Runs the canonical transport walker **first** (fail-closed). Accepts only
 * plain records (including explicit undefined properties), arrays and finite Date
 * snapshots. Never mangles/strips; refuses with typed
 * {@link StructuralCopyError}. Cheap structural gate only; host validation
 * remains the authority.
 */
export function structuralCopyAndFreeze(
  value: unknown,
  walkOptions?: TransportWalkOptions,
): unknown {
  const walked = walkTransportValue(value, [], walkOptions);
  if (!walked.ok) {
    throwFromWalk(walked.reason);
  }
  return structuralCopyAndFreezeInner(value, new WeakSet<object>());
}

function structuralCopyAndFreezeInner(value: unknown, visiting: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "string" || t === "number" || t === "boolean") {
    return value;
  }
  // Walker permits undefined only within own plain-record properties.
  if (t !== "object") {
    throwFromWalk("exotic");
  }

  const obj = value as object;
  if (Object.getPrototypeOf(obj) === Date.prototype) {
    const milliseconds = transportDateMilliseconds(obj);
    if (milliseconds === undefined) throwFromWalk("exotic");
    return Object.freeze(new Date(milliseconds));
  }
  if (visiting.has(obj)) {
    throw new StructuralCopyCycleError();
  }

  if (Array.isArray(obj)) {
    visiting.add(obj);
    try {
      const out: unknown[] = [];
      for (let i = 0; i < obj.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(obj, String(i));
        if (!descriptor || !("value" in descriptor)) {
          throwFromWalk("exotic");
        }
        out.push(structuralCopyAndFreezeInner(descriptor.value, visiting));
      }
      return Object.freeze(out);
    } finally {
      visiting.delete(obj);
    }
  }

  visiting.add(obj);
  try {
    const out: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      // Own enumerable data only — walker already refused accessors.
      Object.defineProperty(out, k, {
        value: structuralCopyAndFreezeInner(v, visiting),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return Object.freeze(out);
  } finally {
    // Gray set: leave after finishing so shared (non-cyclic) substructure
    // may be re-copied; re-entry while still visiting is a true cycle.
    visiting.delete(obj);
  }
}

/**
 * Deep-freeze a transport shape in place. Date internal values remain mutable;
 * detached copies and canonical bytes, rather than freeze, own their snapshots.
 * Assumes validation already refused
 * cycles and non-plain structures. Still walks children of a frozen outer.
 */
export function deepFreezeTransport<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      deepFreezeTransport(value[i]);
    }
    return Object.freeze(value);
  }
  for (const v of Object.values(value as Record<string, unknown>)) {
    deepFreezeTransport(v);
  }
  return Object.freeze(value);
}

/**
 * Validate against contract via the canonical walker (structural) then
 * contract-shape rules. Same refusal set as copy/encode — no
 * validate-normalizes-Proxy / copy-refuses-it asymmetry.
 */
export function validateTransportValue(
  value: unknown,
  contract: TransportValueContract,
  path: readonly string[] = [],
  walkOptions?: TransportWalkOptions,
): TransportValidationResult {
  if (contract.kind === "server-function-argument") {
    if (typeof FormData !== "undefined" && value instanceof FormData) {
      return validateTransportValue(value, { kind: "form-data" }, path, walkOptions);
    }
    if (typeof URLSearchParams !== "undefined" && value instanceof URLSearchParams) {
      return validateTransportValue(value, { kind: "url-search-params" }, path, walkOptions);
    }
  }
  if (contract.kind === "form-data" || contract.kind === "url-search-params") {
    try {
      if (contract.kind === "form-data") {
        if (!(value instanceof FormData)) return fail("type-mismatch", path);
        const copy = new FormData();
        for (const [name, entry] of value) {
          if (typeof entry !== "string") return fail("unsupported-value", path);
          copy.append(name, entry);
        }
        return { ok: true, value: Object.freeze(copy) };
      }
      if (!(value instanceof URLSearchParams)) return fail("type-mismatch", path);
      return { ok: true, value: Object.freeze(new URLSearchParams(value)) };
    } catch {
      return fail("mutable-host-object", path);
    }
  }
  // One structural authority first (cycles, exotics, accessors).
  const structural = walkTransportValue(value, path, walkOptions);
  if (!structural.ok) {
    return fail(walkReasonToValidationReason(structural.reason), structural.path ?? path);
  }
  // Contract-aware descent + deep-freeze accepted shape. A behaviorally
  // hostile Proxy may pass portable identity checks but reflective/property
  // traps still collapse to a typed exotic refusal.
  try {
    return validateValue(value, contract, path, new WeakSet<object>());
  } catch {
    return fail("mutable-host-object", path);
  }
}

function validateValue(
  value: unknown,
  contract: TransportValueContract,
  path: readonly string[],
  visiting: WeakSet<object>,
): TransportValidationResult {
  // Structure already walker-accepted at the root. Still refuse signal /
  // capability shapes (plain objects the walker accepts but transport forbids)
  // and detect cycles during contract descent (defense; walker already did).
  if (typeof value === "object" && value !== null) {
    if (visiting.has(value)) return fail("cycle", path);
    if (!Array.isArray(value) && isPlainObject(value)) {
      if (looksLikeSignal(value)) return fail("signal", path);
      if (looksLikeCapability(value)) return fail("capability-or-ref", path);
    }
  }

  if (value === undefined) return fail("type-mismatch", path);

  switch (contract.kind) {
    case "canonical":
    case "server-function-argument":
      return {
        ok: true,
        value: structuralCopyAndFreezeInner(value, new WeakSet<object>()),
      };
    case "null":
      if (value !== null) return fail("type-mismatch", path);
      return { ok: true, value: null };
    case "boolean":
      if (typeof value !== "boolean") return fail("type-mismatch", path);
      return { ok: true, value };
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return fail("type-mismatch", path);
      }
      return { ok: true, value };
    case "string":
      if (typeof value !== "string") return fail("type-mismatch", path);
      return { ok: true, value };
    case "date": {
      if (typeof value !== "object" || value === null) return fail("type-mismatch", path);
      const milliseconds = transportDateMilliseconds(value);
      if (milliseconds === undefined) return fail("type-mismatch", path);
      return { ok: true, value: Object.freeze(new Date(milliseconds)) };
    }
    case "literal":
      if (value !== contract.value) return fail("literal-mismatch", path);
      return { ok: true, value };
    case "array": {
      if (!Array.isArray(value)) return fail("type-mismatch", path);
      visiting.add(value);
      try {
        const out: unknown[] = [];
        for (let i = 0; i < value.length; i++) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
          if (!descriptor || !("value" in descriptor)) {
            return fail("mutable-host-object", [...path, String(i)]);
          }
          const r = validateValue(
            descriptor.value,
            contract.element,
            [...path, String(i)],
            visiting,
          );
          if (!r.ok) return r;
          out.push(r.value);
        }
        return { ok: true, value: deepFreezeTransport(out) };
      } finally {
        visiting.delete(value);
      }
    }
    case "tuple": {
      if (!Array.isArray(value)) return fail("type-mismatch", path);
      if (value.length !== contract.elements.length) {
        return fail("tuple-arity", path);
      }
      visiting.add(value);
      try {
        const out: unknown[] = [];
        for (let i = 0; i < contract.elements.length; i++) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
          if (!descriptor || !("value" in descriptor)) {
            return fail("mutable-host-object", [...path, String(i)]);
          }
          const r = validateValue(
            descriptor.value,
            contract.elements[i]!,
            [...path, String(i)],
            visiting,
          );
          if (!r.ok) return r;
          out.push(r.value);
        }
        return { ok: true, value: deepFreezeTransport(out) };
      } finally {
        visiting.delete(value);
      }
    }
    case "object": {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return fail("type-mismatch", path);
      }
      if (!isPlainObject(value)) return fail("mutable-host-object", path);
      visiting.add(value);
      try {
        const optional = new Set(contract.optional ?? []);
        const keys = Object.keys(value as object);
        for (const k of keys) {
          // Own-keys only on the contract map (not `in`, which hits Object.prototype
          // for toString/constructor/hasOwnProperty and silently dropped them).
          if (!Object.hasOwn(contract.fields, k)) {
            return fail("unknown-field", [...path, k]);
          }
        }
        // Null-prototype builder so assignment cannot hit inherited setters.
        const out: Record<string, unknown> = Object.create(null);
        for (const [field, fieldContract] of Object.entries(contract.fields)) {
          const has = Object.prototype.hasOwnProperty.call(value, field);
          if (!has) {
            if (optional.has(field)) continue;
            return fail("missing-field", [...path, field]);
          }
          const descriptor = Object.getOwnPropertyDescriptor(value, field);
          if (!descriptor || !("value" in descriptor)) {
            return fail("mutable-host-object", [...path, field]);
          }
          const r: TransportValidationResult =
            descriptor.value === undefined && optional.has(field)
              ? { ok: true, value: undefined }
              : validateValue(descriptor.value, fieldContract, [...path, field], visiting);
          if (!r.ok) return r;
          Object.defineProperty(out, field, {
            value: r.value,
            writable: true,
            enumerable: true,
            configurable: true,
          });
        }
        return { ok: true, value: deepFreezeTransport(out) };
      } finally {
        visiting.delete(value);
      }
    }
    case "union": {
      for (const variant of contract.variants) {
        const r = validateValue(value, variant, path, new WeakSet<object>());
        if (r.ok) return r;
      }
      return fail("union-mismatch", path);
    }
    default:
      return fail("unknown-contract-kind", path);
  }
}

/**
 * The most arguments one call may transport. A rest parameter has no arity of its own, and an
 * executor spreads the tuple into the call, so the cap stays far below V8's spread limit.
 */
export const MAX_TRANSPORT_ARGUMENTS = 4096;

/** Whether `contract` refuses `count` arguments by their number alone (`tuple-arity`). */
export function transportTupleArityRefuses(
  contract: TransportTupleContract,
  count: number,
): boolean {
  return (
    count < (contract.optionalFrom ?? contract.elements.length) ||
    count > MAX_TRANSPORT_ARGUMENTS ||
    (contract.rest === undefined && count > contract.elements.length)
  );
}

export function validateTransportTuple(
  args: unknown,
  contract: TransportTupleContract,
  walkOptions?: TransportWalkOptions,
): TransportValidationResult {
  if (!Array.isArray(args)) {
    return fail("tuple-not-array", []);
  }
  const shape = walkTransportTupleShape(args, walkOptions);
  if (!shape.ok) return fail(walkReasonToValidationReason(shape.reason), shape.path ?? []);
  const optionalFrom = contract.optionalFrom ?? contract.elements.length;
  if (
    !Number.isInteger(optionalFrom) ||
    optionalFrom < 0 ||
    (contract.optionalFrom !== undefined && optionalFrom >= contract.elements.length)
  ) {
    return fail("tuple-optional-bound", []);
  }
  if (transportTupleArityRefuses(contract, args.length)) return fail("tuple-arity", []);
  try {
    const out: unknown[] = [];
    for (let index = 0; index < args.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(args, String(index));
      if (descriptor === undefined || !("value" in descriptor)) {
        return fail("mutable-host-object", [String(index)]);
      }
      if (descriptor.value === undefined && index >= optionalFrom) {
        out.push(undefined);
        continue;
      }
      // Every argument past the named elements is a rest argument, optional like the suffix.
      const validated = validateTransportValue(
        descriptor.value,
        index < contract.elements.length ? contract.elements[index]! : contract.rest!,
        [String(index)],
        walkOptions,
      );
      if (!validated.ok) return validated;
      out.push(validated.value);
    }
    return { ok: true, value: Object.freeze(out) };
  } catch {
    return fail("mutable-host-object", []);
  }
}

/** Validate then freeze; convenience for acceptance path. */
export function validateAndFreeze(
  value: unknown,
  contract: TransportValueContract,
  walkOptions?: TransportWalkOptions,
): TransportValidationResult {
  const r = validateTransportValue(value, contract, [], walkOptions);
  if (!r.ok) return r;
  return { ok: true, value: deepFreezeTransport(r.value) };
}

import type { NormNode } from "@karst/nf-core";

/**
 * Provisional runtime diagnostic codes (the interpreter fault codes, fuel exhaustion
 * included). Pending the diagnostics-registry fill-in
 * codes are stable once minted, wording is not.
 */
export type InterpCode =
  | "KST_FUEL_EXHAUSTED" // fuel exhausted — evaluation aborted, node quarantined
  | "KST_FROZEN_VALUE_MUTATED" // mutation of a frozen value (frozen inputs)
  | "KST_UNBOUND_IDENTIFIER_AT_RUNTIME" // unbound identifier (a TDZ read throws a catchable ReferenceError)
  | "KST_INTERPRETED_FORM_UNSUPPORTED" // Karst limitation or host fault; also an uncaught native-equivalent error's code
  | "KST_INTERPRETER_EVALUATION_INVALID" // malformed IR or misconfigured evaluation (no budget, redeclaration)
  | "KST_EVALUATION_DEPTH_EXCEEDED" // call depth exceeded (deterministic bound, host-stack independent)
  | "KST_PROTOTYPE_MEMBER_AT_RUNTIME" // forbidden property access (__proto__ / constructor / prototype)
  | "KST_CLOCK_UNAVAILABLE" // this context has no clock (shared-pure / unrecognized budget kind)
  | "KST_RELAXED_VALUE_AT_STRICT_CROSSING" // a value a relaxed program instance minted reached an ordinary crossing
  | "KST_HOST_STACK_EXHAUSTED" // the host stack ran out during evaluation (evaluator frames, a host call or callback)
  | "KST_VALUE_HAS_NO_TEXT" // a value with no exact interpreted-tier text reached an ordinary string conversion
  | "KST_CLASS_INSTANCE_AT_STRICT_CROSSING"; // a class instance or an accessor-prototype object reached a strict crossing

/** Typed repair tags (docs/specs/product-invariants.md#diagnostics: diagnostics carry typed repair metadata). */
const REPAIR: Partial<Record<InterpCode, string>> = {
  KST_FUEL_EXHAUSTED: "reduce-iteration-or-split-node",
  KST_FROZEN_VALUE_MUTATED: "clone-before-mutate",
  KST_UNBOUND_IDENTIFIER_AT_RUNTIME: "declare-before-use",
  KST_EVALUATION_DEPTH_EXCEEDED: "bound-recursion-depth",
  KST_PROTOTYPE_MEMBER_AT_RUNTIME: "avoid-prototype-access",
  KST_HOST_STACK_EXHAUSTED: "bound-recursion-depth",
  KST_VALUE_HAS_NO_TEXT: "use-primitive-text",
  KST_CLASS_INSTANCE_AT_STRICT_CROSSING: "pass-plain-data-to-strict",
};

/** Fault class of each code (diagnostics.md row's Fault column). `system` names a host or
 *  Karst defect; `user` points the authoring model at its own source. InterpError carries a
 *  code only, so every consumer that reports one reads its fault here. */
export const INTERP_CODE_FAULT: Readonly<Record<InterpCode, "user" | "system">> = Object.freeze({
  KST_FUEL_EXHAUSTED: "user",
  KST_FROZEN_VALUE_MUTATED: "user",
  KST_UNBOUND_IDENTIFIER_AT_RUNTIME: "user",
  KST_INTERPRETED_FORM_UNSUPPORTED: "user",
  KST_INTERPRETER_EVALUATION_INVALID: "system",
  KST_EVALUATION_DEPTH_EXCEEDED: "user",
  KST_PROTOTYPE_MEMBER_AT_RUNTIME: "user",
  KST_CLOCK_UNAVAILABLE: "user",
  KST_RELAXED_VALUE_AT_STRICT_CROSSING: "system",
  KST_HOST_STACK_EXHAUSTED: "user",
  KST_VALUE_HAS_NO_TEXT: "user",
  KST_CLASS_INSTANCE_AT_STRICT_CROSSING: "user",
});

const INTERP_ERRORS = new WeakSet<object>();

export class InterpError extends Error {
  readonly code: InterpCode;
  /** Content id of the offending expression, when known. */
  readonly nodeId?: string;
  readonly nodeKind?: string;
  /** Fuel consumed at abort (KST_FUEL_EXHAUSTED: clamped to the budget). */
  readonly fuelUsed?: number;
  /** True for diagnostics that quarantine the node. */
  readonly quarantine: boolean;
  readonly repair?: string;

  constructor(code: InterpCode, detail: string, node?: NormNode, fuelUsed?: number) {
    super(`${code}: ${detail}`);
    this.name = "InterpError";
    this.code = code;
    if (node) {
      this.nodeId = node.id;
      this.nodeKind = node.kind;
    }
    if (fuelUsed !== undefined) this.fuelUsed = fuelUsed;
    this.quarantine = code === "KST_FUEL_EXHAUSTED";
    const repair = REPAIR[code];
    if (repair) this.repair = repair;
    INTERP_ERRORS.add(this);
  }
}

/** Trap-free identity. `instanceof InterpError` walks `[[GetPrototypeOf]]` and
 *  is forgeable / throwable by a hostile Proxy; this is not. Keep `instanceof`
 *  for values the interpreter itself minted. Any catch of an untrusted host
 *  value (and any `OrdinaryHasInstance` walk of one) must use this predicate. */
export const isInterpError = (e: unknown): e is InterpError =>
  typeof e === "object" && e !== null && INTERP_ERRORS.has(e as object);

export const err = (code: InterpCode, detail: string, node?: NormNode): never => {
  throw new InterpError(code, detail, node);
};

/**
 * Typed repair metadata: a repair `id` plus structured `params`. The
 * canonical carrier is server-host's `CapabilityDenial` repair
 * (`{id, params: {add, remove}}`, narrow.ts) — the shape a host diagnostic may
 * carry across the FFI seam.
 */
export interface DiagnosticRepair {
  readonly id: string;
  readonly params: { readonly add: string[]; readonly remove: string[] };
}

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

/** Validate a host-supplied repair against the typed repair shape. A repair that
 *  does not match is DROPPED — a malformed repair never crosses the seam.
 *  A throwing `repair` getter is a different case: `native()`'s inner catch
 *  reads nothing, so a valid `code`/`fault` fall to KST_INTERPRETED_FORM_UNSUPPORTED. Deliberate. */
export const isRepairShaped = (r: unknown): r is DiagnosticRepair => {
  if (typeof r !== "object" || r === null) return false;
  const { id, params } = r as { id?: unknown; params?: unknown };
  if (typeof id !== "string" || typeof params !== "object" || params === null) return false;
  const { add, remove } = params as { add?: unknown; remove?: unknown };
  return isStringArray(add) && isStringArray(remove);
};

const DIAGNOSTIC_CODE_RE = /^KST_[A-Z0-9_]+$/;

/** True when `code` is already in hand and has diagnostics.md's code form (`KST_NAME`).
 *  Apply this to a value you have already `[[Get]]`'d — never as a reason to
 *  `[[Get]]` again. */
export const isDiagnosticCode = (code: unknown): code is string =>
  typeof code === "string" && DIAGNOSTIC_CODE_RE.test(code);

/**
 * The codes this package mints, which no host throw may carry across the
 * capability seam. A host throw whose `code` is in this set is never reminted
 * as HostDiagnostic nor minted as InterpreterHostAbort: a forged `KST_FUEL_EXHAUSTED`
 * would impersonate a fuel quarantine (`quarantine: true`, the same code the
 * meter aborts with). `isDiagnosticCode` accepts every one of them; this set
 * is what stops that mint.
 *
 * Every {@link InterpCode} is here, among them KST_CLOCK_UNAVAILABLE (no clock), KST_RELAXED_VALUE_AT_STRICT_CROSSING
 * (relaxed-minted value at an ordinary crossing), KST_HOST_STACK_EXHAUSTED (host stack exhausted
 * during evaluation), KST_VALUE_HAS_NO_TEXT (function text on the ordinary tier) and KST_CLASS_INSTANCE_AT_STRICT_CROSSING
 * (a class instance at a strict crossing). KST_CALLABLE_HANDLE_INVALID is
 * {@link CallableHandleDiagnostic}. KST_UNCAUGHT_THROW is minted by {@link UncaughtThrow}:
 * a capability that threw `{code:"KST_UNCAUGHT_THROW"}` would otherwise be reminted as an
 * authored throw and settle on the user's fault ledger instead of the host's.
 * KST_ALLOCATION_EXHAUSTED is not here: it is the host's MeterAbort, which remints.
 */
export const INTERP_OWNED_CODES: ReadonlySet<string> = new Set([
  "KST_FUEL_EXHAUSTED",
  "KST_FROZEN_VALUE_MUTATED",
  "KST_UNBOUND_IDENTIFIER_AT_RUNTIME",
  "KST_INTERPRETED_FORM_UNSUPPORTED",
  "KST_INTERPRETER_EVALUATION_INVALID",
  "KST_EVALUATION_DEPTH_EXCEEDED",
  "KST_PROTOTYPE_MEMBER_AT_RUNTIME",
  "KST_CLOCK_UNAVAILABLE",
  "KST_CALLABLE_HANDLE_INVALID",
  "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
  "KST_HOST_STACK_EXHAUSTED",
  "KST_VALUE_HAS_NO_TEXT",
  "KST_CLASS_INSTANCE_AT_STRICT_CROSSING",
  "KST_UNCAUGHT_THROW",
]);

/** A host throw is a Karst diagnostic when it carries a stable `code` (`KST_`
 *  + SCREAMING_SNAKE — the code form diagnostics.md owns) AND a valid
 *  `fault`. Shape, not `instanceof`: the classes that carry it (server-host's
 *  ShapeRejectError / CapabilityDeniedError / MeterAbort) are not visible here. */
export const isDiagnosticShaped = (
  e: unknown,
): e is { code: string; fault: "user" | "system"; repair?: unknown } => {
  if (typeof e !== "object" || e === null) return false;
  const { code, fault } = e as { code?: unknown; fault?: unknown };
  return isDiagnosticCode(code) && (fault === "user" || fault === "system");
};

/**
 * A host diagnostic RE-MINTED interp-side (#69). The host error object is NEVER
 * rethrown by reference across the FFI seam: only the whitelisted diagnostic
 * fields ({code, fault, repair}) are COPIED into this fresh interp-owned error,
 * and the node locus (nodeId/nodeKind) is re-attached — the value the old
 * `KST_INTERPRETED_FORM_UNSUPPORTED` flatten carried and the by-reference path loses. Confinement is
 * STRUCTURAL — the host prototype chain, message, stack, and any extra props do
 * not cross — not merely "the language has no catch construct". A `repair` that
 * fails {@link isRepairShaped} is dropped. The `code`/`fault` are the caller's
 * to classify (host `faultOf` reads both off this object verbatim).
 */
const HOST_DIAGNOSTICS = new WeakSet<object>();
const CALLABLE_HANDLE_DIAGNOSTICS = new WeakSet<object>();

export class HostDiagnostic extends Error {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repair?: DiagnosticRepair;
  /** Content id of the offending expression, when known (mirrors InterpError). */
  readonly nodeId?: string;
  readonly nodeKind?: string;

  constructor(
    fields: { code: string; fault: "user" | "system"; repair?: unknown },
    node?: NormNode,
  ) {
    super(`${fields.code}: host diagnostic passed through the interp seam`);
    this.name = "HostDiagnostic";
    this.code = fields.code;
    this.fault = fields.fault;
    if (isRepairShaped(fields.repair)) {
      // Deep-copy into a fresh interp-owned object: assigning the host's `repair`
      // by reference (with any extra keys + prototype) would re-open the seam the
      // field-copy closes. Only the three typed repair fields cross.
      const r = fields.repair;
      this.repair = { id: r.id, params: { add: [...r.params.add], remove: [...r.params.remove] } };
    }
    if (node) {
      this.nodeId = node.id;
      this.nodeKind = node.kind;
    }
    HOST_DIAGNOSTICS.add(this);
  }
}

export type CallableHandleDiagnosticReason =
  | "forged-handle"
  | "foreign-instance"
  | "retired-instance";

export interface CallableHandleDiagnostic extends Error {
  readonly code: "KST_CALLABLE_HANDLE_INVALID";
  readonly fault: "user";
  readonly reason: CallableHandleDiagnosticReason;
  readonly repair: {
    readonly id: "reacquire-callable";
    readonly params: { readonly reason: CallableHandleDiagnosticReason };
  };
}

class MintedCallableHandleDiagnostic extends Error implements CallableHandleDiagnostic {
  readonly code = "KST_CALLABLE_HANDLE_INVALID" as const;
  readonly fault = "user" as const;
  readonly reason: CallableHandleDiagnosticReason;
  readonly repair: CallableHandleDiagnostic["repair"];

  constructor(reason: CallableHandleDiagnosticReason) {
    super(`KST_CALLABLE_HANDLE_INVALID: linked callable handle refused (${reason})`);
    this.name = "CallableHandleDiagnostic";
    this.reason = reason;
    this.repair = Object.freeze({
      id: "reacquire-callable" as const,
      params: Object.freeze({ reason }),
    });
    CALLABLE_HANDLE_DIAGNOSTICS.add(this);
    Object.freeze(this);
  }
}

/** Mint the only callable-handle host abort. Identity, rather than its
 * public diagnostic shape, authorizes pass-through across external ESM. */
export function mintCallableHandleDiagnostic(
  reason: CallableHandleDiagnosticReason,
): CallableHandleDiagnostic {
  if (
    reason !== "forged-handle" &&
    reason !== "foreign-instance" &&
    reason !== "retired-instance"
  ) {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "unknown callable-handle diagnostic reason",
    );
  }
  return new MintedCallableHandleDiagnostic(reason);
}

/**
 * A coded host abort raised by a program host adapter:
 * identity, image, retirement and similar host refusals thrown from binding
 * resolution or from a live host call. The evaluator passes it through
 * unchanged, so interpreted `catch` never intercepts it (only a
 * `InterpretedException` is catchable). Identity, not shape, authorizes the
 * pass-through: a structural twin is an ordinary host throw.
 */
export interface InterpreterHostAbort extends Error {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}

const INTERPRETER_HOST_ABORTS = new WeakSet<object>();

class MintedInterpreterHostAbort extends Error implements InterpreterHostAbort {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repair?: InterpreterHostAbort["repair"];

  constructor(
    code: string,
    fault: "user" | "system",
    repair: InterpreterHostAbort["repair"] | undefined,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "InterpreterHostAbort";
    this.code = code;
    this.fault = fault;
    if (repair !== undefined) this.repair = repair;
    INTERPRETER_HOST_ABORTS.add(this);
    Object.freeze(this);
  }
}

function frozenJsonCopy(value: unknown): unknown {
  return deepFreezeJson(JSON.parse(JSON.stringify(value)) as unknown);
}

function deepFreezeJson(value: unknown): unknown {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreezeJson(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Mint a {@link InterpreterHostAbort}. Host adapters only: it is not an ambient
 * table row and authored source cannot import it. `code` must be a host code
 * (a code name outside the interpreter-owned codes); `repair.params`
 * is copied as frozen JSON data.
 */
export function mintInterpreterHostAbort(fields: {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
  readonly detail?: string;
}): InterpreterHostAbort {
  const { code, fault, repair, detail } = fields;
  if (!isDiagnosticCode(code) || INTERP_OWNED_CODES.has(code)) {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "an interpreter host abort needs a host-owned diagnostic code",
    );
  }
  if (fault !== "user" && fault !== "system") {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "an interpreter host abort needs a user or system fault",
    );
  }
  let copied: InterpreterHostAbort["repair"];
  if (repair !== undefined) {
    if (
      typeof repair.id !== "string" ||
      repair.params === null ||
      typeof repair.params !== "object" ||
      Array.isArray(repair.params)
    ) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "an interpreter host abort repair needs an id and a params record",
      );
    }
    let params: Readonly<Record<string, unknown>>;
    try {
      params = frozenJsonCopy(repair.params) as Readonly<Record<string, unknown>>;
    } catch {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "an interpreter host abort repair must be JSON data",
      );
    }
    copied = Object.freeze({ id: repair.id, params });
  }
  return new MintedInterpreterHostAbort(code, fault, copied, detail ?? "Interpreter host abort");
}

/** Trap-free identity for {@link mintInterpreterHostAbort} products. */
export const isInterpreterHostAbort = (e: unknown): e is InterpreterHostAbort =>
  typeof e === "object" && e !== null && INTERPRETER_HOST_ABORTS.has(e as object);

/** Trap-free identity. Same reason as {@link isInterpError}: `instanceof` is
 *  not safe on an untrusted catch binding. */
export const isHostDiagnostic = (e: unknown): e is HostDiagnostic =>
  typeof e === "object" && e !== null && HOST_DIAGNOSTICS.has(e as object);

/** Trap-free identity for the closed callable-handle abort. This stays
 * separate from HostDiagnostic because its typed repair is `{reason}`, while
 * the legacy host diagnostic contract is exactly `{add, remove}`. */
export const isCallableHandleDiagnostic = (e: unknown): e is CallableHandleDiagnostic =>
  typeof e === "object" && e !== null && CALLABLE_HANDLE_DIAGNOSTICS.has(e as object);

/**
 * An interpreted `throw` in flight. THE one thing an interpreted `catch` may
 * intercept (`quarantine-firewall.test.ts` Group B).
 *
 * Why a wrapper and not the raw value: `isDiagnosticShaped` (above) is
 * STRUCTURAL, so an authored `throw {code:"KST_FUEL_EXHAUSTED", fault:"system"}` thrown by
 * reference would be classified as a host diagnostic at `native()` and at every
 * boundary keyed on `code`. Wrapping puts the authored value
 * behind a field where no host predicate can reach it.
 *
 * Why a WeakSet, not a readable slot: `e[brand] === true` is a `[[Get]]`. A
 * Proxy get-trap or `Object.create(real)` forges it, and a throwing get-trap
 * makes the predicate itself throw — so `native()` would emit an uncoded host
 * object. Membership is identity; no trap or prototype can fake it.
 *
 * Why freeze: an unfrozen wrapper can be assigned `code`/`fault` after
 * construction and then satisfy `isDiagnosticShaped` while still branded.
 *
 * Why `prototype.constructor` is `Error`: a leaked instance must not mint a
 * real branded twin via `new instance.constructor(...)`. The package `exports`
 * map already refuses `@karst/nf-interpreter/src/evaluator/errors`; a same-repo relative
 * import of this file remains possible and is a convention, not a fence.
 *
 * Why interpreted catch still keys only on this brand: the escape rule is
 * "not a InterpretedException", so every present and future host error class
 * escapes interpreted catch WITHOUT anyone adding it to a list.
 * `InterpError` / `HostDiagnostic` carry their own WeakSets so `native()`
 * can classify an untrusted throw without `instanceof` (which a Proxy
 * `getPrototypeOf` trap forges or throws through). Those classes stay
 * `instanceof`-usable for the 15 sites that classify values we minted.
 */
const INTERPRETED_EXCEPTIONS = new WeakSet<object>();

export class InterpretedException extends Error {
  readonly value: unknown;
  readonly nodeId?: string;
  readonly nodeKind?: string;

  constructor(value: unknown, node?: NormNode) {
    super("interpreted throw in flight");
    this.name = "InterpretedException";
    this.value = value;
    if (node) {
      this.nodeId = node.id;
      this.nodeKind = node.kind;
    }
    INTERPRETED_EXCEPTIONS.add(this);
    Object.freeze(this);
  }
}

Object.defineProperty(InterpretedException.prototype, "constructor", {
  value: Error,
  writable: false,
  enumerable: false,
  configurable: false,
});
Object.freeze(InterpretedException.prototype);

export const isInterpretedException = (e: unknown): e is InterpretedException =>
  typeof e === "object" && e !== null && INTERPRETED_EXCEPTIONS.has(e as object);

/**
 * An uncaught interpreted throw at the `run()` / `callClosure()` boundary.
 *
 * PINNED serialisation: the authored value does not cross. The wrapper exists
 * so authored data cannot be mistaken for a host diagnostic;
 * `thrown` is a display-string projection produced by the interpreter's own
 * `toDisplayString` (authored `Error` via WeakSet identity). Never
 * `String(value)` / host ToPrimitive.
 *
 * `code` + `fault: "user"` are what `faultOf` reads. Repair is the registered
 * id. WeakSet identity, not `instanceof`, for the same reason as
 * {@link isInterpretedException}.
 */
const UNCAUGHT_THROWS = new WeakSet<object>();

/** Minted 2026-08-15 — the one carrier for an uncaught authored `throw`. */
const UNCAUGHT_THROW_DIAGNOSTIC = Object.freeze({
  code: "KST_UNCAUGHT_THROW",
  fault: "user" as const,
  repair: Object.freeze({
    id: "inspect-thrown-value",
    params: Object.freeze({ add: [] as string[], remove: [] as string[] }),
  }),
});

export class UncaughtThrow extends Error {
  readonly code = UNCAUGHT_THROW_DIAGNOSTIC.code;
  readonly fault = UNCAUGHT_THROW_DIAGNOSTIC.fault;
  /** Display-string projection of the authored thrown value. */
  readonly thrown: string;
  readonly repair: DiagnosticRepair;
  readonly nodeId?: string;
  readonly nodeKind?: string;
  /** Fuel spent when the throw escaped — metering honesty at the handler seam. */
  readonly fuelUsed?: number;

  constructor(
    thrown: string,
    locus?: { readonly nodeId?: string; readonly nodeKind?: string },
    fuelUsed?: number,
  ) {
    super(`${UNCAUGHT_THROW_DIAGNOSTIC.code}: ${thrown}`);
    this.name = "UncaughtThrow";
    this.thrown = thrown;
    this.repair = {
      id: UNCAUGHT_THROW_DIAGNOSTIC.repair.id,
      params: {
        add: [...UNCAUGHT_THROW_DIAGNOSTIC.repair.params.add],
        remove: [...UNCAUGHT_THROW_DIAGNOSTIC.repair.params.remove],
      },
    };
    if (locus?.nodeId !== undefined) this.nodeId = locus.nodeId;
    if (locus?.nodeKind !== undefined) this.nodeKind = locus.nodeKind;
    if (fuelUsed !== undefined) this.fuelUsed = fuelUsed;
    UNCAUGHT_THROWS.add(this);
    Object.freeze(this);
  }
}

Object.defineProperty(UncaughtThrow.prototype, "constructor", {
  value: Error,
  writable: false,
  enumerable: false,
  configurable: false,
});
Object.freeze(UncaughtThrow.prototype);

export const isUncaughtThrow = (e: unknown): e is UncaughtThrow =>
  typeof e === "object" && e !== null && UNCAUGHT_THROWS.has(e as object);

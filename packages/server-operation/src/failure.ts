/**
 * Sanitized fault projection + the two diagnostic codes this package owns
 * (docs/specs/diagnostics.md KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN/KST_SERVER_TRANSPORT_UNAVAILABLE).
 * Raw exceptions, stacks, provider/DB payloads, secrets, and cross-tenant facts
 * never cross the boundary. Neither outcome throws into a handler.
 * System-fault messages come only from internal constants — constructors
 * do not accept a caller-supplied `message`.
 */

/** Durable acceptance / attempt-fence / recovery / atomic terminal-settlement system invariant. */
export const KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN =
  "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" as const;

/** Pre-accept transport/session infrastructure system refusal (fallback only). */
export const KST_SERVER_TRANSPORT_UNAVAILABLE = "KST_SERVER_TRANSPORT_UNAVAILABLE" as const;

/** An immediate attempt that no live run on this host owns; its writes may have saved. */
export const KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN =
  "KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN" as const;

export type ServerOperationSystemCode =
  | typeof KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN
  | typeof KST_SERVER_TRANSPORT_UNAVAILABLE
  | typeof KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN;

/** Closed set of system codes this package may publish as system faults. */
export const SYSTEM_FAULT_CODES = Object.freeze([
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  KST_SERVER_TRANSPORT_UNAVAILABLE,
  KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
] as const);

export const MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN =
  "durable invocation system invariant" as const;
/** KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN `handler`: no invariant failed; the server function's own code threw. */
export const MSG_HANDLER_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN =
  "server function threw an uncoded error" as const;
export const MSG_KST_SERVER_TRANSPORT_UNAVAILABLE =
  "pre-accept transport/session infrastructure refusal" as const;
export const MSG_KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN =
  "immediate server function's outcome is unknown; its host stopped and its writes may have saved" as const;

export type SanitizedFaultPhase =
  | "pre-accept"
  | "accept"
  | "attempt"
  | "handler"
  | "commit"
  | "settle"
  | "recover"
  | "fence";

export type DurableFaultPhase = Exclude<SanitizedFaultPhase, "pre-accept">;

export type SanitizeFailureOptions =
  | {
      readonly phase: "pre-accept";
      readonly code?: typeof KST_SERVER_TRANSPORT_UNAVAILABLE;
      readonly invocationId?: never;
      readonly fence?: never;
    }
  | {
      readonly phase: DurableFaultPhase;
      readonly code?: typeof KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN;
      readonly invocationId?: string;
      readonly fence?: number;
    };

const PHASES = new Set<SanitizedFaultPhase>([
  "pre-accept",
  "accept",
  "attempt",
  "handler",
  "commit",
  "settle",
  "recover",
  "fence",
]);

interface SanitizedFaultBase {
  readonly fault: "system";
  readonly message: string;
}

export type SanitizedFault =
  | (SanitizedFaultBase & {
      readonly code: typeof KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: {
          readonly phase: DurableFaultPhase;
          readonly invocationId?: string;
          readonly fence?: number;
          readonly key?: string;
        };
      };
    })
  | (SanitizedFaultBase & {
      readonly code: typeof KST_SERVER_TRANSPORT_UNAVAILABLE;
      readonly repair: {
        readonly id: "retry-after";
        readonly params: { readonly phase: "pre-accept" };
      };
    })
  | (SanitizedFaultBase & {
      readonly code: typeof KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN;
      readonly repair: {
        readonly id: "check-kept-writes";
        readonly params: { readonly invocationId: string; readonly fence: number };
      };
    });

const UNCODED_HANDLER_FAILURES = new WeakSet<object>();

/**
 * What a domain operation throws when the server function's own code raised an uncoded error. It
 * holds no text: the attempt settles KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN `handler` and the error stays with the host.
 */
export function uncodedHandlerFailure(): Error {
  const failure = new Error(MSG_HANDLER_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN);
  UNCODED_HANDLER_FAILURES.add(failure);
  return failure;
}

export function isUncodedHandlerFailure(value: unknown): boolean {
  return typeof value === "object" && value !== null && UNCODED_HANDLER_FAILURES.has(value);
}

/**
 * Typed validation failure for transport/argument contract mismatches.
 * The host later maps this to its invocation-envelope diagnostic.
 */
export interface ValidationFailure {
  readonly reason: string;
  readonly path?: readonly string[];
}

export function isValidationFailure(value: unknown): value is ValidationFailure {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as ValidationFailure).reason === "string" &&
    !("code" in (value as object) && typeof (value as { code: unknown }).code === "string")
  );
}

export function systemFault4723(input: {
  phase: DurableFaultPhase;
  invocationId?: string;
  fence?: number;
  key?: string;
}): Extract<
  SanitizedFault,
  { readonly code: typeof KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN }
> {
  return Object.freeze({
    code: KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
    fault: "system" as const,
    message:
      input.phase === "handler"
        ? MSG_HANDLER_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN
        : MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({
        phase: input.phase,
        ...(input.invocationId !== undefined ? { invocationId: input.invocationId } : {}),
        ...(input.fence !== undefined ? { fence: input.fence } : {}),
        ...(input.key !== undefined ? { key: input.key } : {}),
      }),
    }),
  });
}

export function systemFault4724(input: {
  phase: "pre-accept";
}): Extract<SanitizedFault, { readonly code: typeof KST_SERVER_TRANSPORT_UNAVAILABLE }> {
  return Object.freeze({
    code: KST_SERVER_TRANSPORT_UNAVAILABLE,
    fault: "system" as const,
    message: MSG_KST_SERVER_TRANSPORT_UNAVAILABLE,
    repair: Object.freeze({
      id: "retry-after" as const,
      params: Object.freeze({ phase: input.phase }),
    }),
  });
}

export function systemFault4836(input: { invocationId: string; fence: number }): SanitizedFault {
  return Object.freeze({
    code: KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
    fault: "system" as const,
    message: MSG_KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
    repair: Object.freeze({
      id: "check-kept-writes" as const,
      params: Object.freeze({ invocationId: input.invocationId, fence: input.fence }),
    }),
  });
}

/**
 * Validate a fault at the journal publication boundary.
 *
 * Closed code set (only this package's KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN/KST_SERVER_TRANSPORT_UNAVAILABLE/KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN), message replaced from
 * internal constants (caller-supplied raw messages like `"…password=hunter2"`
 * are never published), and repair shape validated. Returns a frozen safe fault
 * or a typed refusal reason.
 */
export type FaultValidationResult =
  | { readonly ok: true; readonly fault: SanitizedFault }
  | { readonly ok: false; readonly reason: string };

export function validateAndSanitizePublishedFault(
  raw: unknown,
  authority?: {
    readonly invocationId?: string;
    readonly fence?: number;
  },
): FaultValidationResult {
  try {
    return validateAndSanitizePublishedFaultInternal(raw, authority);
  } catch {
    return { ok: false, reason: "fault-exotic" };
  }
}

function validateAndSanitizePublishedFaultInternal(
  raw: unknown,
  authority?: {
    readonly invocationId?: string;
    readonly fence?: number;
  },
): FaultValidationResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "fault-not-object" };
  }
  const f = raw as Record<string, unknown>;
  const code = f["code"];
  if (
    code !== KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN &&
    code !== KST_SERVER_TRANSPORT_UNAVAILABLE &&
    code !== KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN
  ) {
    // Foreign/squatted codes refuse — never publish.
    return { ok: false, reason: "fault-code-not-system" };
  }
  if (f["fault"] !== "system") {
    return { ok: false, reason: "fault-kind-not-system" };
  }
  const repair = f["repair"];
  if (repair === null || typeof repair !== "object" || Array.isArray(repair)) {
    return { ok: false, reason: "fault-repair-invalid" };
  }
  const r = repair as Record<string, unknown>;
  const params = r["params"];
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    return { ok: false, reason: "fault-repair-params-invalid" };
  }
  const p = params as Record<string, unknown>;

  if (code === KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN) {
    if (r["id"] !== "check-kept-writes") {
      return { ok: false, reason: "fault-repair-id-mismatch" };
    }
    if (authority?.invocationId === undefined || authority.fence === undefined) {
      return { ok: false, reason: "fault-authority-fence-invalid" };
    }
    if (!Number.isInteger(authority.fence) || authority.fence < 1) {
      return { ok: false, reason: "fault-authority-fence-invalid" };
    }
    return {
      ok: true,
      fault: systemFault4836({ invocationId: authority.invocationId, fence: authority.fence }),
    };
  }

  const phase = p["phase"];
  if (typeof phase !== "string" || !PHASES.has(phase as SanitizedFaultPhase)) {
    return { ok: false, reason: "fault-phase-invalid" };
  }

  if (code === KST_SERVER_TRANSPORT_UNAVAILABLE) {
    if (phase !== "pre-accept") {
      return { ok: false, reason: "fault-code-phase-mismatch" };
    }
    if (r["id"] !== "retry-after") {
      return { ok: false, reason: "fault-repair-id-mismatch" };
    }
    // Rebuild from constants — drop caller message and unknown repair keys.
    return {
      ok: true,
      fault: systemFault4724({ phase: "pre-accept" }),
    };
  }

  // KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN
  if (phase === "pre-accept") {
    return { ok: false, reason: "fault-code-phase-mismatch" };
  }
  if (r["id"] !== "report-system-fault") {
    return { ok: false, reason: "fault-repair-id-mismatch" };
  }
  if (p["invocationId"] !== undefined && typeof p["invocationId"] !== "string") {
    return { ok: false, reason: "fault-invocation-id-invalid" };
  }
  if (
    p["fence"] !== undefined &&
    (typeof p["fence"] !== "number" || !Number.isInteger(p["fence"]) || p["fence"] < 1)
  ) {
    return { ok: false, reason: "fault-fence-invalid" };
  }
  if (p["key"] !== undefined && typeof p["key"] !== "string") {
    return { ok: false, reason: "fault-key-invalid" };
  }
  if (
    authority?.fence !== undefined &&
    (!Number.isInteger(authority.fence) || authority.fence < 1)
  ) {
    return { ok: false, reason: "fault-authority-fence-invalid" };
  }
  return {
    ok: true,
    fault: systemFault4723({
      phase: phase as DurableFaultPhase,
      ...(authority?.invocationId !== undefined ? { invocationId: authority.invocationId } : {}),
      ...(authority?.fence !== undefined ? { fence: authority.fence } : {}),
      ...(typeof p["key"] === "string" ? { key: p["key"] } : {}),
    }),
  };
}

const SECRET_KEY = /password|secret|token|credential|authorization|cookie/i;

/**
 * Host utilities for projecting unknown failures into sanitized faults.
 * Re-exported from `./host` (not the public `.` barrel). The foundation's
 * drive path uses `systemFault4723`/`systemFault4724` directly; these helpers
 * are for host-side catch → boundary projection.
 */
export function sanitizeFailure(err: unknown, opts: SanitizeFailureOptions): FaultValidationResult {
  // `err` is intentionally unread — never surface message/stack/provider detail.
  void err;
  const code =
    opts.code ??
    (opts.phase === "pre-accept"
      ? KST_SERVER_TRANSPORT_UNAVAILABLE
      : KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN);

  if (code === KST_SERVER_TRANSPORT_UNAVAILABLE) {
    if (opts.phase !== "pre-accept") {
      return { ok: false, reason: "fault-code-phase-mismatch" };
    }
    return { ok: true, fault: systemFault4724({ phase: "pre-accept" }) };
  }
  if (opts.phase === "pre-accept") {
    return { ok: false, reason: "fault-code-phase-mismatch" };
  }
  return {
    ok: true,
    fault: systemFault4723({
      phase: opts.phase,
      invocationId: opts.invocationId,
      fence: opts.fence,
    }),
  };
}

/** True if a plain object key looks secret-bearing (host utility). */
export function isSecretBearingKey(key: string): boolean {
  return SECRET_KEY.test(key);
}

/**
 * Deep-strip secret-looking keys and Error stacks from a payload before any
 * boundary crossing. Host utility (exported from `./host`). Returns a plain
 * JSON-safe structure or undefined.
 *
 * Note: only **keys** matching secret patterns are stripped — a secret-looking
 * value under a non-secret key (e.g. `{ detail: "password=x" }`) is retained
 * as opaque string data; hosts must not put secrets in non-secret keys.
 */
export function stripUnsafePayload(value: unknown, depth = 0): unknown {
  if (depth > 32) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  if (typeof value === "string") return value;
  if (typeof value === "bigint" || typeof value === "symbol" || typeof value === "function") {
    return undefined;
  }
  if (value instanceof Error) {
    return Object.freeze({ name: "Error" });
  }
  if (Array.isArray(value)) {
    return Object.freeze(value.map((v) => stripUnsafePayload(v, depth + 1)));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "stack" || isSecretBearingKey(k)) continue;
      Object.defineProperty(out, k, {
        value: stripUnsafePayload(v, depth + 1),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return Object.freeze(out);
  }
  return undefined;
}

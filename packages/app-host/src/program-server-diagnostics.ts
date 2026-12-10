/**
 * Program server runtime diagnostics.
 * Shared by the parent `ModuleExecutor` and the Worker
 * runtime, so it imports nothing.
 *
 * - KST_PROGRAM_SERVER_BINDING_REFUSED: an activation's binding to the source image or its activation id was refused.
 * - KST_PROGRAM_ACTIVATION_NOT_STARTED: the executor did not start the activation.
 * - KST_PROGRAM_SERVER_INIT_FAILED: the candidate's module initialization failed; it was disposed.
 * - KST_PROGRAM_DISPATCH_REFUSED: dispatch named no live activation, published entry or query source.
 * - KST_CALLABLE_OUTSIDE_INVOCATION: a program callable ran outside an invocation of its instance.
 * - KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED: a server-projection construct the runtime does not execute.
 * - KST_PROGRAM_CALL_VALUE_NOT_JSON: a call's argument or result is not exactly representable as JSON.
 * - KST_PROGRAM_SERVER_UPDATE_REFUSED: an in-place update was refused; nothing was applied.
 *
 * The last number of this range stays reserved (`docs/specs/diagnostics.md`).
 */

export type ProgramServerActivationUnavailableReason =
  | "source-image-not-loaded"
  | "source-image-retiring"
  | "executor-unsupported"
  | "handshake-malformed";

export type ProgramServerInitializationReason = "initialization-threw" | "deadline-exceeded";

export type ProgramServerDispatchReason =
  | "unknown-activation"
  | "retired-activation"
  | "unknown-entry"
  /** The host retired the activation to free a live-pin slot for a publication. */
  | "pin-width-shed"
  /** An earlier revision of the activation published the entry; an in-place update replaced it. */
  | "superseded-entry"
  /**
   * The activation was disposed (retired, shed or its Worker drained) while this invocation was
   * already running: it ran, and its outcome is unknown. Never safe to dispatch again blindly.
   */
  | "abandoned-in-flight";

export type ProgramServerValueReason = "argument-not-json" | "result-not-json";

export type ProgramServerCallbackReason = "no-invocation" | "drained-invocation";

export type ProgramServerUnsupportedReason = "jsx-unsupported" | "environment-unsupported";

export type ProgramServerUpdateRefusalReason =
  /** The target envelope names another source image than the activation's. */
  | "image-mismatch"
  /** The target's execution profile differs from the activation's. */
  | "profile-changed"
  /** The interpreter's in-place update refusals (`RelaxedInstanceUpdateRefusalReason`). */
  | "modules-changed"
  | "module-statement-changed"
  | "class-changed"
  | "module-state-written"
  | "roster-changed"
  /** Another update of the activation is applying. */
  | "update-in-progress"
  /** An invocation of the activation was still running when the update would apply. */
  | "invocation-in-flight";

export type ProgramServerDiagnosticTarget = string | null | Readonly<{ querySourceId: string }>;
type ProgramServerDiagnosticTargetParams =
  | { readonly entryId: string | null; readonly querySourceId?: never }
  | { readonly querySourceId: string; readonly entryId?: never };

function targetParams(target: ProgramServerDiagnosticTarget): ProgramServerDiagnosticTargetParams {
  return typeof target === "object" && target !== null
    ? { querySourceId: target.querySourceId }
    : { entryId: target };
}

export type ProgramServerRuntimeDiagnostic =
  | {
      readonly code: "KST_PROGRAM_ACTIVATION_NOT_STARTED";
      readonly fault: "system";
      readonly reason: ProgramServerActivationUnavailableReason;
      readonly repair: {
        readonly id: "readmit-program";
        readonly params: {
          readonly reason: ProgramServerActivationUnavailableReason;
          readonly activationId: string;
          readonly sourceReleaseImageId: string;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_SERVER_INIT_FAILED";
      readonly fault: "user";
      readonly reason: ProgramServerInitializationReason;
      readonly repair: {
        readonly id: "resubmit-program";
        readonly params: {
          readonly reason: ProgramServerInitializationReason;
          readonly activationId: string;
          readonly programRevisionId: string;
          readonly causeCode: string | null;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_DISPATCH_REFUSED";
      readonly fault: "system";
      readonly reason: ProgramServerDispatchReason;
      readonly repair: {
        readonly id: "readmit-program";
        readonly params: ProgramServerDiagnosticTargetParams & {
          readonly reason: ProgramServerDispatchReason;
          readonly activationId: string;
        };
      };
    }
  | {
      readonly code: "KST_CALLABLE_OUTSIDE_INVOCATION";
      readonly fault: "user";
      readonly reason: ProgramServerCallbackReason;
      readonly repair: {
        readonly id: "read-during-invocation";
        readonly params: { readonly reason: ProgramServerCallbackReason };
      };
    }
  | {
      readonly code: "KST_PROGRAM_CALL_VALUE_NOT_JSON";
      readonly fault: "user";
      readonly reason: ProgramServerValueReason;
      readonly repair: {
        readonly id: "resubmit-program";
        readonly params: ProgramServerDiagnosticTargetParams & {
          readonly reason: ProgramServerValueReason;
          readonly activationId: string;
          readonly path: string;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_SERVER_UPDATE_REFUSED";
      readonly fault: "system";
      readonly reason: ProgramServerUpdateRefusalReason;
      readonly repair: {
        readonly id: "readmit-program";
        readonly params: {
          readonly reason: ProgramServerUpdateRefusalReason;
          readonly activationId: string;
          readonly detail: string;
        };
      };
    }
  | {
      readonly code: "KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED";
      readonly fault: "user";
      readonly reason: ProgramServerUnsupportedReason;
      readonly repair: {
        readonly id: "rewrite-unsupported-program-form";
        readonly params: {
          readonly reason: ProgramServerUnsupportedReason;
          readonly specifier: string | null;
        };
      };
    };

function diagnostic<T extends ProgramServerRuntimeDiagnostic>(value: T): T {
  return Object.freeze({
    ...value,
    repair: Object.freeze({
      id: value.repair.id,
      params: Object.freeze({ ...value.repair.params }),
    }),
  }) as T;
}

export function programActivationUnavailable(
  reason: ProgramServerActivationUnavailableReason,
  activationId: string,
  sourceReleaseImageId: string,
): ProgramServerRuntimeDiagnostic {
  return diagnostic({
    code: "KST_PROGRAM_ACTIVATION_NOT_STARTED",
    fault: "system",
    reason,
    repair: {
      id: "readmit-program",
      params: { reason, activationId, sourceReleaseImageId },
    },
  });
}

export function programInitializationFailed(
  reason: ProgramServerInitializationReason,
  activationId: string,
  programRevisionId: string,
  causeCode: string | null,
): ProgramServerRuntimeDiagnostic {
  return diagnostic({
    code: "KST_PROGRAM_SERVER_INIT_FAILED",
    fault: "user",
    reason,
    repair: {
      id: "resubmit-program",
      params: { reason, activationId, programRevisionId, causeCode },
    },
  });
}

export function programDispatchRefused(
  reason: ProgramServerDispatchReason,
  activationId: string,
  target: ProgramServerDiagnosticTarget,
): ProgramServerRuntimeDiagnostic {
  return diagnostic({
    code: "KST_PROGRAM_DISPATCH_REFUSED",
    fault: "system",
    reason,
    repair: {
      id: "readmit-program",
      params: { reason, activationId, ...targetParams(target) },
    },
  });
}

/**
 * KST_PROGRAM_SERVER_UPDATE_REFUSED: an in-place update of a live activation was refused before
 * anything applied; the activation keeps running its revision. `detail` is
 * the target revision, source image or profile id, or the differing module.
 */
export function programUpdateRefused(
  reason: ProgramServerUpdateRefusalReason,
  activationId: string,
  detail: string,
): ProgramServerRuntimeDiagnostic {
  return diagnostic({
    code: "KST_PROGRAM_SERVER_UPDATE_REFUSED",
    fault: "system",
    reason,
    repair: { id: "readmit-program", params: { reason, activationId, detail } },
  });
}

export function operationTransportPathOf(path: readonly string[] | undefined): string {
  return (
    "$" +
    (path ?? [])
      .map((part) =>
        /^(0|[1-9][0-9]*)$/u.test(part)
          ? `[${part}]`
          : /^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(part)
            ? `.${part}`
            : `[${JSON.stringify(part)}]`,
      )
      .join("")
  );
}

/** KST_PROGRAM_CALL_VALUE_NOT_JSON: `path` is the first location JSON cannot carry exactly (`$` the whole value). */
export function programValueNotJson(
  reason: ProgramServerValueReason,
  activationId: string,
  target: ProgramServerDiagnosticTarget,
  path: string,
): ProgramServerRuntimeDiagnostic {
  return diagnostic({
    code: "KST_PROGRAM_CALL_VALUE_NOT_JSON",
    fault: "user",
    reason,
    repair: {
      id: "resubmit-program",
      params: { reason, activationId, ...targetParams(target), path },
    },
  });
}

export function programCallbackOutsideInvocation(
  reason: ProgramServerCallbackReason,
): ProgramServerRuntimeDiagnostic {
  return diagnostic({
    code: "KST_CALLABLE_OUTSIDE_INVOCATION",
    fault: "user",
    reason,
    repair: { id: "read-during-invocation", params: { reason } },
  });
}

export function programServerUnsupported(
  reason: ProgramServerUnsupportedReason,
  specifier: string | null,
): ProgramServerRuntimeDiagnostic {
  return diagnostic({
    code: "KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED",
    fault: "user",
    reason,
    repair: { id: "rewrite-unsupported-program-form", params: { reason, specifier } },
  });
}

/**
 * A coded program server runtime refusal. Its own fields are exactly what the
 * Worker boundary serializes (`name`, `message`, `code`, `fault`, `reason`,
 * `repair`), so a Worker-raised refusal reaches the parent with the same shape.
 */
export class ProgramServerRuntimeError extends Error {
  readonly code: ProgramServerRuntimeDiagnostic["code"];
  readonly fault: ProgramServerRuntimeDiagnostic["fault"];
  readonly reason: ProgramServerRuntimeDiagnostic["reason"];
  readonly repair: ProgramServerRuntimeDiagnostic["repair"];

  constructor(
    readonly diagnostic: ProgramServerRuntimeDiagnostic,
    detail: string,
  ) {
    super(`${diagnostic.code}: ${detail}`);
    this.name = "ProgramServerRuntimeError";
    this.code = diagnostic.code;
    this.fault = diagnostic.fault;
    this.reason = diagnostic.reason;
    this.repair = diagnostic.repair;
  }
}

/** KST_PROGRAM_SERVER_BINDING_REFUSED reasons that survive the server successor message. */
export type ProgramServerBindingReason =
  /** A record external target, or a native query source, is not the source image's own `esm` export. */
  | "target-mismatch"
  /** The activation id was already presented to this executor or Worker. */
  | "activation-reused";

export interface ProgramServerBindingDiagnostic {
  readonly code: "KST_PROGRAM_SERVER_BINDING_REFUSED";
  readonly fault: "system";
  readonly reason: ProgramServerBindingReason;
  readonly field: string;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: { readonly reason: ProgramServerBindingReason; readonly field: string };
  };
}

export function programServerBindingDiagnostic(
  reason: ProgramServerBindingReason,
  field: string,
): ProgramServerBindingDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_SERVER_BINDING_REFUSED" as const,
    fault: "system" as const,
    reason,
    field,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({ reason, field }),
    }),
  });
}

/** A KST_PROGRAM_SERVER_BINDING_REFUSED refusal; its own fields are what the Worker boundary and host routes carry. */
export class ProgramServerBindingError extends Error {
  readonly code = "KST_PROGRAM_SERVER_BINDING_REFUSED" as const;
  readonly fault = "system" as const;
  readonly reason: ProgramServerBindingReason;
  readonly field: string;
  readonly repair: ProgramServerBindingDiagnostic["repair"];

  constructor(readonly diagnostic: ProgramServerBindingDiagnostic) {
    super(
      `KST_PROGRAM_SERVER_BINDING_REFUSED: program server activation ${diagnostic.reason} at ${diagnostic.field}`,
    );
    this.name = "ProgramServerBindingError";
    this.reason = diagnostic.reason;
    this.field = diagnostic.field;
    this.repair = diagnostic.repair;
  }
}

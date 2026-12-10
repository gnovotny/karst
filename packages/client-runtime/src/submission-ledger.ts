import { QUERY_WIRE_MAX_ARGUMENT_BYTES } from "@karst/server-operation/query";
import {
  decodeTransportTuple,
  encodeOperationResult,
  encodeTransportTuple,
  encodeTransportValue,
  StructuralCopyError,
  structuralCopyAndFreeze,
  type InvocationId,
} from "@karst/server-operation";

import type { InstanceKey } from "./instance-key";

declare const submissionIdBrand: unique symbol;
export type SubmissionId = string & { readonly [submissionIdBrand]: true };

export const SUBMISSION_LEDGER_LIMITS = Object.freeze({
  pendingPerOwnerAction: 16,
  pendingPerSession: 256,
  terminalPerOwnerAction: 64,
  terminalPerSession: 4096,
  argsBytes: QUERY_WIRE_MAX_ARGUMENT_BYTES,
  resultBytes: 262_144,
});

export type SubmissionBoundDiagnostic =
  | {
      readonly code:
        | "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED"
        | "KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED";
      readonly fault: "user";
      readonly message: string;
      readonly params: {
        readonly owner: string;
        readonly occurrence: string;
        readonly pending: number;
        readonly limit: number;
      };
      readonly repair: {
        readonly id: "reduce-concurrent-submissions";
        readonly params: {
          readonly owner: string;
          readonly occurrence: string;
          readonly pending: number;
          readonly limit: number;
        };
      };
    }
  | {
      readonly code: "KST_ACTION_ARGUMENTS_TOO_LARGE" | "KST_ACTION_RESULT_TOO_LARGE";
      readonly fault: "user";
      readonly message: string;
      readonly params: {
        readonly owner: string;
        readonly occurrence: string;
        readonly bytes: number;
        readonly limit: number;
      };
      readonly repair: {
        readonly id: "reduce-operation-arguments" | "reduce-operation-result";
        readonly params: {
          readonly owner: string;
          readonly occurrence: string;
          readonly bytes: number;
          readonly limit: number;
        };
      };
    };

export type SubmissionLostResponseDiagnostic = {
  readonly code: "KST_ACTION_OUTCOME_UNKNOWN";
  readonly fault: "system";
  readonly message: string;
  readonly params: {
    readonly owner: string;
    readonly occurrence: string;
    readonly submissionId: string;
  };
  readonly repair: {
    readonly id: "restart-client-session";
    readonly params: {
      readonly owner: string;
      readonly occurrence: string;
      readonly submissionId: string;
    };
  };
};

type SubmissionDisposedDiagnostic = {
  readonly code: "KST_ACTION_OBSERVATION_ABORTED";
  readonly fault: "system";
  readonly message: string;
  readonly params: {
    readonly owner: string;
    readonly occurrence: string;
    readonly submissionId: string;
  };
  readonly repair: {
    readonly id: "retry-submission-after-remount";
    readonly params: {
      readonly owner: string;
      readonly occurrence: string;
      readonly submissionId: string;
    };
  };
};

type SubmissionTransportValueShape =
  | "array"
  | "bigint"
  | "boolean"
  | "date"
  | "function"
  | "map"
  | "non-finite-number"
  | "null"
  | "number"
  | "plain-object"
  | "set"
  | "string"
  | "symbol"
  | "undefined"
  | "unknown-object";

const CANONICAL_ARGUMENT_TRANSPORT_SUBSET =
  "null, boolean, finite number, string, arrays, plain string-keyed objects, finite Dates without own properties, FormData, URLSearchParams, and undefined positional arguments";
const CANONICAL_RESULT_TRANSPORT_SUBSET =
  "null, boolean, finite number, string, arrays, plain string-keyed objects, and finite Dates without own properties";

export type SubmissionTransportDiagnostic =
  | {
      readonly code: "KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE";
      readonly fault: "user";
      readonly message: string;
      readonly params: {
        readonly owner: string;
        readonly occurrence: string;
        readonly argumentIndex: number;
        readonly argumentShape: SubmissionTransportValueShape;
        readonly reason: string;
        readonly transportSubset: typeof CANONICAL_ARGUMENT_TRANSPORT_SUBSET;
      };
      readonly repair: {
        readonly id: "use-canonical-transport-arguments";
        readonly params: {
          readonly owner: string;
          readonly occurrence: string;
          readonly argumentIndex: number;
          readonly argumentShape: SubmissionTransportValueShape;
          readonly reason: string;
          readonly transportSubset: typeof CANONICAL_ARGUMENT_TRANSPORT_SUBSET;
        };
      };
    }
  | {
      readonly code: "KST_ACTION_RESULT_NOT_TRANSPORTABLE";
      readonly fault: "system";
      readonly message: string;
      readonly params: {
        readonly owner: string;
        readonly occurrence: string;
        readonly invocationId: string;
        readonly resultShape: SubmissionTransportValueShape;
        readonly reason: string;
        readonly transportSubset: typeof CANONICAL_RESULT_TRANSPORT_SUBSET;
      };
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: {
          readonly owner: string;
          readonly occurrence: string;
          readonly invocationId: string;
          readonly resultShape: SubmissionTransportValueShape;
          readonly reason: string;
          readonly transportSubset: typeof CANONICAL_RESULT_TRANSPORT_SUBSET;
        };
      };
    };

export type SubmissionDiagnostic =
  | SubmissionBoundDiagnostic
  | SubmissionLostResponseDiagnostic
  | SubmissionDisposedDiagnostic
  | SubmissionTransportDiagnostic
  | {
      readonly ok: false;
      readonly code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN";
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly phase: "outcome-unknown" };
      };
    };

interface SubmissionIdentity {
  readonly id: SubmissionId;
  readonly ownerId: string;
  readonly occurrenceId: string;
  readonly actionId: string;
  readonly instanceKey: InstanceKey;
  readonly decoderPin: string;
  readonly created: number;
  readonly correlationToken?: string;
}

export type SubmissionRecord =
  | (SubmissionIdentity & {
      readonly status: "pending";
      readonly input: readonly unknown[];
      readonly resolution: "in-flight" | "outcome-unknown" | "unrecoverable";
      readonly repair: {
        readonly id:
          | "wait-for-invocation-settlement"
          | "resolve-same-token"
          | "restart-client-session";
      };
      readonly invocationId?: InvocationId;
    })
  | (SubmissionIdentity & {
      readonly status: "succeeded";
      readonly input: readonly unknown[];
      readonly result: unknown;
      readonly invocationId: InvocationId;
    })
  | (SubmissionIdentity & {
      readonly status: "failed";
      readonly input: readonly unknown[];
      readonly fault: unknown;
      readonly invocationId?: InvocationId;
      /** The write committed; only client installation/observation failed. Never retry it. */
      readonly committed?: { readonly result?: unknown };
    });

export type SubmissionLatestState = { readonly status: "idle" } | SubmissionRecord;

export interface SubmissionSelection {
  readonly actionId: string;
  readonly instanceKey: InstanceKey;
  readonly mode: "exact" | "descendants";
  readonly occurrenceId?: string;
}

interface LedgerEntry {
  record: SubmissionRecord;
  visible: boolean;
  readonly attachments: readonly SubmissionSuccessorAttachment[];
}

export interface SubmissionSuccessorAttachment {
  readonly id: string;
  readonly succeeded?: (
    record: Extract<SubmissionRecord, { readonly status: "succeeded" }>,
  ) => void;
  readonly failed?: (record: Extract<SubmissionRecord, { readonly status: "failed" }>) => void;
  readonly active: () => boolean;
}

export interface SubmissionAttachmentContext {
  readonly ownerId: string;
  readonly occurrenceId: string;
  readonly actionId: string;
  readonly instanceKey: InstanceKey;
  readonly decoderPin: string;
  readonly created: number;
}

export interface SubmissionLedgerHooks {
  readonly attach?: (
    context: SubmissionAttachmentContext,
  ) => readonly SubmissionSuccessorAttachment[];
  readonly terminal?: (
    record: Exclude<SubmissionRecord, { readonly status: "pending" }>,
    attachments: readonly SubmissionSuccessorAttachment[],
  ) => void;
}

export interface CreateSubmissionInput {
  readonly ownerId: string;
  readonly occurrenceId: string;
  readonly actionId: string;
  readonly instanceKey: InstanceKey;
  readonly decoderPin: string;
  readonly args: readonly unknown[];
  readonly correlationToken?: string;
}

export type CreateSubmissionResult =
  | {
      readonly accepted: true;
      readonly record: SubmissionRecord;
      /** Fresh private reconstruction; never aliases the observable ledger input. */
      readonly transportInput: readonly unknown[];
    }
  | {
      readonly accepted: false;
      readonly record: SubmissionRecord;
      readonly diagnostic: SubmissionDiagnostic;
    };

const IDLE: SubmissionLatestState = Object.freeze({ status: "idle" });

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

/** @internal Proves a codec refusal remains data rather than a bare throw. */
export function submissionEncodedByteLength(encoded: ReturnType<typeof encodeTransportTuple>):
  | { readonly ok: true; readonly bytes: number }
  | {
      readonly ok: false;
      readonly failure: Extract<typeof encoded, { readonly ok: false }>["failure"];
    } {
  return encoded.ok
    ? Object.freeze({ ok: true, bytes: byteLength(encoded.encoded) })
    : Object.freeze({ ok: false, failure: encoded.failure });
}

function transportValueShape(value: unknown): SubmissionTransportValueShape {
  if (value === null) return "null";
  if (typeof value === "number") {
    return Number.isFinite(value) ? "number" : "non-finite-number";
  }
  if (typeof value !== "object") {
    switch (typeof value) {
      case "bigint":
        return "bigint";
      case "boolean":
        return "boolean";
      case "function":
        return "function";
      case "string":
        return "string";
      case "symbol":
        return "symbol";
      case "undefined":
        return "undefined";
      default:
        return "unknown-object";
    }
  }
  try {
    if (Array.isArray(value)) return "array";
    if (value instanceof Date) return "date";
    if (value instanceof Map) return "map";
    if (value instanceof Set) return "set";
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null ? "plain-object" : "unknown-object";
  } catch {
    return "unknown-object";
  }
}

function argumentIndex(path: readonly string[] | undefined): number {
  const segment = path?.[0];
  if (segment === undefined || !/^\d+$/.test(segment)) return 0;
  return Number(segment);
}

function argumentTransportDiagnostic(
  input: CreateSubmissionInput,
  reason: string,
  path?: readonly string[],
): SubmissionTransportDiagnostic {
  const index = argumentIndex(path);
  const params = Object.freeze({
    owner: input.ownerId,
    occurrence: input.occurrenceId,
    argumentIndex: index,
    argumentShape: transportValueShape(input.args[index]),
    reason,
    transportSubset: CANONICAL_ARGUMENT_TRANSPORT_SUBSET,
  });
  return Object.freeze({
    code: "KST_ACTION_ARGUMENT_NOT_TRANSPORTABLE",
    fault: "user",
    message: "client submission argument is outside the canonical transport subset",
    params,
    repair: Object.freeze({
      id: "use-canonical-transport-arguments",
      params,
    }),
  });
}

function resultTransportDiagnostic(
  record: Extract<SubmissionRecord, { readonly status: "pending" }>,
  invocationId: InvocationId,
  result: unknown,
  reason: string,
): SubmissionTransportDiagnostic {
  const params = Object.freeze({
    owner: record.ownerId,
    occurrence: record.occurrenceId,
    invocationId: String(invocationId),
    resultShape: transportValueShape(result),
    reason,
    transportSubset: CANONICAL_RESULT_TRANSPORT_SUBSET,
  });
  return Object.freeze({
    code: "KST_ACTION_RESULT_NOT_TRANSPORTABLE",
    fault: "system",
    message: "host submission result is outside the canonical transport subset",
    params,
    repair: Object.freeze({ id: "report-system-fault", params }),
  });
}

function keySnapshot(key: InstanceKey): InstanceKey {
  return Object.freeze({
    chain: Object.freeze([...key.chain]),
    ...(key.scope === undefined ? {} : { scope: key.scope }),
  });
}

function sameScope(left: InstanceKey, right: InstanceKey): boolean {
  return left.scope === undefined || right.scope === undefined
    ? left.scope === right.scope
    : left.scope === right.scope;
}

export function isInstanceKeyPrefix(ancestor: InstanceKey, descendant: InstanceKey): boolean {
  return (
    sameScope(ancestor, descendant) &&
    ancestor.chain.length <= descendant.chain.length &&
    ancestor.chain.every((segment, index) => descendant.chain[index] === segment)
  );
}

export function submissionMatchesSelection(
  context: Pick<SubmissionAttachmentContext, "actionId" | "occurrenceId" | "instanceKey">,
  selection: SubmissionSelection,
): boolean {
  if (context.actionId !== selection.actionId) return false;
  // Descendant views deliberately include the selected instance itself and
  // span every occurrence of this action beneath it. `occurrenceId` narrows
  // exact views only; descendant identity is the raw instance-key ancestry.
  return selection.mode === "exact"
    ? sameScope(selection.instanceKey, context.instanceKey) &&
        (selection.occurrenceId === undefined || selection.occurrenceId === context.occurrenceId) &&
        selection.instanceKey.chain.length === context.instanceKey.chain.length &&
        selection.instanceKey.chain.every(
          (segment, index) => context.instanceKey.chain[index] === segment,
        )
    : isInstanceKeyPrefix(selection.instanceKey, context.instanceKey);
}

function pendingDiagnostic(
  code: "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED" | "KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED",
  input: CreateSubmissionInput,
  pending: number,
  limit: number,
): SubmissionBoundDiagnostic {
  const params = Object.freeze({
    owner: input.ownerId,
    occurrence: input.occurrenceId,
    pending,
    limit,
  });
  return Object.freeze({
    code,
    fault: "user",
    message:
      code === "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED"
        ? "client submission per-owner pending ceiling exceeded"
        : "client submission per-session pending ceiling exceeded",
    params,
    repair: Object.freeze({
      id: "reduce-concurrent-submissions",
      params,
    }),
  });
}

function byteDiagnostic(
  code: "KST_ACTION_ARGUMENTS_TOO_LARGE" | "KST_ACTION_RESULT_TOO_LARGE",
  identity: Pick<CreateSubmissionInput, "ownerId" | "occurrenceId">,
  bytes: number,
  limit: number,
): SubmissionBoundDiagnostic {
  const params = Object.freeze({
    owner: identity.ownerId,
    occurrence: identity.occurrenceId,
    bytes,
    limit,
  });
  return Object.freeze({
    code,
    fault: "user",
    message:
      code === "KST_ACTION_ARGUMENTS_TOO_LARGE"
        ? "client submission argument-retention ceiling exceeded"
        : "client submission result-retention ceiling exceeded",
    params,
    repair: Object.freeze({
      id:
        code === "KST_ACTION_ARGUMENTS_TOO_LARGE"
          ? "reduce-operation-arguments"
          : "reduce-operation-result",
      params,
    }),
  });
}

function lostResponseDiagnostic(
  input: CreateSubmissionInput,
  unresolved: SubmissionRecord,
): SubmissionLostResponseDiagnostic {
  const params = Object.freeze({
    owner: input.ownerId,
    occurrence: input.occurrenceId,
    submissionId: String(unresolved.id),
  });
  return Object.freeze({
    code: "KST_ACTION_OUTCOME_UNKNOWN",
    fault: "system",
    message: "prior submission outcome is unknown and unrecoverable in this client session",
    params,
    repair: Object.freeze({ id: "restart-client-session", params }),
  });
}

function correlatedUnknownDiagnostic(): Extract<
  SubmissionDiagnostic,
  { readonly code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN" }
> {
  return Object.freeze({
    ok: false,
    code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
    fault: "system",
    message: "prior correlated submission outcome remains unknown",
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ phase: "outcome-unknown" }),
    }),
  });
}

function disposedDiagnostic(record: SubmissionRecord): SubmissionDisposedDiagnostic {
  const params = Object.freeze({
    owner: record.ownerId,
    occurrence: record.occurrenceId,
    submissionId: String(record.id),
  });
  return Object.freeze({
    code: "KST_ACTION_OBSERVATION_ABORTED",
    fault: "system",
    message: "client submission observation aborted by declaration disposal",
    params,
    repair: Object.freeze({
      id: "retry-submission-after-remount",
      params,
    }),
  });
}

const EMPTY_RETAINED_INPUT = Object.freeze([]) as readonly unknown[];

/** The sole mutable authority for client-local submission records. */
export class SubmissionLedger {
  private readonly entries: LedgerEntry[] = [];
  private readonly hostIds = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private sequence = 0;

  constructor(private readonly hooks: SubmissionLedgerHooks = {}) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    let live = true;
    return () => {
      if (!live) return;
      live = false;
      this.listeners.delete(listener);
    };
  }

  create(input: CreateSubmissionInput): CreateSubmissionResult {
    let frozenInput = EMPTY_RETAINED_INPUT;
    let transportInput = EMPTY_RETAINED_INPUT;
    let inputBytes = 0;
    let transportDiagnostic: SubmissionTransportDiagnostic | undefined;
    const encoded = encodeTransportTuple(input.args);
    if (!encoded.ok) {
      transportDiagnostic = argumentTransportDiagnostic(
        input,
        encoded.failure.reason,
        encoded.failure.path,
      );
    } else {
      const decoded = decodeTransportTuple(encoded.encoded);
      if (!decoded.ok || !Array.isArray(decoded.value)) {
        transportDiagnostic = argumentTransportDiagnostic(
          input,
          decoded.ok ? "tuple-not-array" : decoded.failure.reason,
          decoded.ok ? undefined : decoded.failure.path,
        );
      } else {
        frozenInput = decoded.value;
        const privateDecoded = decodeTransportTuple(encoded.encoded);
        if (!privateDecoded.ok || !Array.isArray(privateDecoded.value)) {
          transportDiagnostic = argumentTransportDiagnostic(
            input,
            privateDecoded.ok ? "tuple-not-array" : privateDecoded.failure.reason,
            privateDecoded.ok ? undefined : privateDecoded.failure.path,
          );
        } else {
          transportInput = privateDecoded.value;
          const measured = submissionEncodedByteLength(encoded);
          if (measured.ok) inputBytes = measured.bytes;
          else {
            transportDiagnostic = argumentTransportDiagnostic(
              input,
              measured.failure.reason,
              measured.failure.path,
            );
          }
        }
      }
    }
    const id = `submission:${(++this.sequence).toString(36)}` as SubmissionId;
    const retainedInput =
      inputBytes > SUBMISSION_LEDGER_LIMITS.argsBytes
        ? EMPTY_RETAINED_INPUT
        : transportDiagnostic === undefined
          ? frozenInput
          : EMPTY_RETAINED_INPUT;
    const base: SubmissionIdentity = Object.freeze({
      id,
      ownerId: input.ownerId,
      occurrenceId: input.occurrenceId,
      actionId: input.actionId,
      instanceKey: keySnapshot(input.instanceKey),
      decoderPin: input.decoderPin,
      created: this.sequence,
      ...(input.correlationToken === undefined ? {} : { correlationToken: input.correlationToken }),
    });
    const ownerPending = this.entries.filter(
      ({ record }) =>
        record.status === "pending" &&
        record.ownerId === input.ownerId &&
        record.actionId === input.actionId,
    ).length;
    const sessionPending = this.entries.filter(({ record }) => record.status === "pending").length;
    const unresolved = this.entries.find(
      ({ record }) =>
        record.status === "pending" &&
        (record.resolution === "unrecoverable" || record.resolution === "outcome-unknown") &&
        record.ownerId === input.ownerId &&
        record.occurrenceId === input.occurrenceId &&
        record.actionId === input.actionId,
    )?.record;
    let diagnostic: SubmissionDiagnostic | undefined = transportDiagnostic;
    if (diagnostic !== undefined) {
      // The authored value itself must be repaired before any capacity or
      // transport decision can be meaningful.
    } else if (unresolved !== undefined) {
      diagnostic =
        unresolved.status === "pending" && unresolved.resolution === "outcome-unknown"
          ? correlatedUnknownDiagnostic()
          : lostResponseDiagnostic(input, unresolved);
    } else if (ownerPending >= SUBMISSION_LEDGER_LIMITS.pendingPerOwnerAction) {
      diagnostic = pendingDiagnostic(
        "KST_ACTION_OWNER_PENDING_LIMIT_EXCEEDED",
        input,
        ownerPending,
        SUBMISSION_LEDGER_LIMITS.pendingPerOwnerAction,
      );
    } else if (sessionPending >= SUBMISSION_LEDGER_LIMITS.pendingPerSession) {
      diagnostic = pendingDiagnostic(
        "KST_ACTION_SESSION_PENDING_LIMIT_EXCEEDED",
        input,
        sessionPending,
        SUBMISSION_LEDGER_LIMITS.pendingPerSession,
      );
    } else {
      if (inputBytes > SUBMISSION_LEDGER_LIMITS.argsBytes) {
        diagnostic = byteDiagnostic(
          "KST_ACTION_ARGUMENTS_TOO_LARGE",
          input,
          inputBytes,
          SUBMISSION_LEDGER_LIMITS.argsBytes,
        );
      }
    }

    const record: SubmissionRecord =
      diagnostic === undefined
        ? Object.freeze({
            ...base,
            status: "pending",
            input: retainedInput,
            resolution: "in-flight",
            repair: Object.freeze({ id: "wait-for-invocation-settlement" }),
          })
        : Object.freeze({
            ...base,
            status: "failed",
            input: retainedInput,
            fault: diagnostic,
          });
    const attachmentContext: SubmissionAttachmentContext = Object.freeze({
      ownerId: base.ownerId,
      occurrenceId: base.occurrenceId,
      actionId: base.actionId,
      instanceKey: base.instanceKey,
      decoderPin: base.decoderPin,
      created: base.created,
    });
    const attachments = Object.freeze([...(this.hooks.attach?.(attachmentContext) ?? [])]);
    if (record.status !== "pending") this.makeTerminalRoom(record);
    this.entries.push({ record, visible: true, attachments });
    this.publish();
    if (record.status !== "pending") this.hooks.terminal?.(record, attachments);
    return diagnostic === undefined
      ? Object.freeze({ accepted: true, record, transportInput })
      : Object.freeze({ accepted: false, record, diagnostic });
  }

  correlate(id: SubmissionId, invocationId: InvocationId): SubmissionRecord | undefined {
    const entry = this.entry(id);
    if (entry?.record.status !== "pending" || this.hostIds.has(String(invocationId))) {
      return undefined;
    }
    this.hostIds.add(String(invocationId));
    entry.record = Object.freeze({ ...entry.record, invocationId });
    this.publish();
    return entry.record;
  }

  markUnrecoverable(id: SubmissionId): SubmissionRecord | undefined {
    const entry = this.entry(id);
    if (entry?.record.status !== "pending" || entry.record.resolution === "unrecoverable") {
      return entry?.record;
    }
    entry.record = Object.freeze({
      ...entry.record,
      resolution: "unrecoverable",
      repair: Object.freeze({ id: "restart-client-session" }),
    });
    this.publish();
    return entry.record;
  }

  markOutcomeUnknown(id: SubmissionId): SubmissionRecord | undefined {
    const entry = this.entry(id);
    if (entry?.record.status !== "pending" || entry.record.correlationToken === undefined) {
      return entry?.record;
    }
    if (entry.record.resolution === "outcome-unknown") return entry.record;
    entry.record = Object.freeze({
      ...entry.record,
      resolution: "outcome-unknown",
      repair: Object.freeze({ id: "resolve-same-token" }),
    });
    this.publish();
    return entry.record;
  }

  record(id: SubmissionId): SubmissionRecord | undefined {
    return this.entry(id)?.record;
  }

  /** Resolve one visible submission from the token issued for its original request. */
  recordForCorrelationToken(token: string): SubmissionRecord | undefined {
    let found: SubmissionRecord | undefined;
    for (const { record, visible } of this.entries) {
      if (!visible || record.correlationToken !== token) continue;
      if (found !== undefined) return undefined;
      found = record;
    }
    return found;
  }

  /**
   * Local ordering authority for same-response committed query installation.
   * The sequence is exposed only for the exact still-pending invocation pair;
   * response data never supplies or overrides it.
   */
  settlementContext(
    id: SubmissionId,
    invocationId: InvocationId,
  ): { readonly actionId: string; readonly sequence: number } | undefined {
    const record = this.entry(id)?.record;
    return record?.status === "pending" && record.invocationId === invocationId
      ? Object.freeze({ actionId: record.actionId, sequence: record.created })
      : undefined;
  }

  /**
   * Exact still-live record for an install-before-success path that must wait
   * for newer query evidence. This is observation only: it never changes the
   * submission or treats a different invocation as corresponding.
   */
  pendingSettlement(
    id: SubmissionId,
    invocationId: InvocationId,
  ): Extract<SubmissionRecord, { readonly status: "pending" }> | undefined {
    const record = this.entry(id)?.record;
    return record?.status === "pending" && record.invocationId === invocationId
      ? record
      : undefined;
  }

  settleSucceeded(
    id: SubmissionId,
    invocationId: InvocationId,
    result: unknown,
  ): SubmissionRecord | undefined {
    return this.settleCommitted(id, invocationId, result);
  }

  settleCommittedFailure(
    id: SubmissionId,
    invocationId: InvocationId,
    result: unknown,
    fault: unknown,
  ): SubmissionRecord | undefined {
    return this.settleCommitted(id, invocationId, result, { fault });
  }

  private settleCommitted(
    id: SubmissionId,
    invocationId: InvocationId,
    result: unknown,
    observation?: { readonly fault: unknown },
  ): SubmissionRecord | undefined {
    const entry = this.entry(id);
    if (entry?.record.status !== "pending" || entry.record.invocationId !== invocationId) {
      return undefined;
    }
    // Top-level `undefined` is the unit result of a callable that completed
    // without a value; any other result must be a transport value.
    let frozenResult: unknown;
    try {
      frozenResult = result === undefined ? undefined : structuralCopyAndFreeze(result);
    } catch (error) {
      const encoded = encodeTransportValue(result);
      return this.settleFailed(
        id,
        invocationId,
        resultTransportDiagnostic(
          entry.record,
          invocationId,
          result,
          encoded.ok
            ? error instanceof StructuralCopyError
              ? error.code
              : "structural-copy-failed"
            : encoded.failure.reason,
        ),
        Object.freeze({}),
      );
    }
    const measured = submissionEncodedByteLength(encodeOperationResult(frozenResult));
    if (!measured.ok) {
      return this.settleFailed(
        id,
        invocationId,
        resultTransportDiagnostic(entry.record, invocationId, result, measured.failure.reason),
        Object.freeze({}),
      );
    }
    const bytes = measured.bytes;
    if (bytes > SUBMISSION_LEDGER_LIMITS.resultBytes) {
      return this.settleFailed(
        id,
        invocationId,
        byteDiagnostic(
          "KST_ACTION_RESULT_TOO_LARGE",
          entry.record,
          bytes,
          SUBMISSION_LEDGER_LIMITS.resultBytes,
        ),
        Object.freeze({}),
      );
    }
    const next: SubmissionRecord =
      observation === undefined
        ? Object.freeze({
            ...entry.record,
            status: "succeeded",
            result: frozenResult,
            invocationId,
          })
        : Object.freeze({
            ...entry.record,
            status: "failed",
            invocationId,
            fault: structuralCopyAndFreeze(observation.fault),
            committed: Object.freeze({ result: frozenResult }),
          });
    this.makeTerminalRoom(next);
    entry.record = next;
    this.publish();
    this.hooks.terminal?.(next, entry.attachments);
    return next;
  }

  settleFailed(
    id: SubmissionId,
    invocationId: InvocationId | undefined,
    fault: unknown,
    committed?: { readonly result?: unknown },
  ): SubmissionRecord | undefined {
    const entry = this.entry(id);
    if (entry?.record.status !== "pending") return undefined;
    if (entry.record.invocationId !== undefined && entry.record.invocationId !== invocationId) {
      return undefined;
    }
    const next: SubmissionRecord = Object.freeze({
      ...entry.record,
      status: "failed",
      fault: structuralCopyAndFreeze(fault),
      ...(committed === undefined ? {} : { committed }),
      ...(invocationId === undefined ? {} : { invocationId }),
    });
    this.makeTerminalRoom(next);
    entry.record = next;
    this.publish();
    this.hooks.terminal?.(next, entry.attachments);
    return next;
  }

  latest(selection: SubmissionSelection): SubmissionLatestState {
    const matches = this.matches(selection);
    return matches[matches.length - 1] ?? IDLE;
  }

  all(selection: SubmissionSelection): readonly SubmissionRecord[] {
    return Object.freeze([...this.matches(selection)]);
  }

  pending(selection: SubmissionSelection): boolean {
    return this.matches(selection).some((record) => record.status === "pending");
  }

  disposeScope(key: InstanceKey, actionId?: string): void {
    const matches = this.entries.filter(
      ({ record }) =>
        isInstanceKeyPrefix(key, record.instanceKey) &&
        (actionId === undefined || record.actionId === actionId),
    );
    let changed = false;
    for (const entry of matches) {
      if (entry.record.status === "pending") {
        // Release ledger capacity without delivering declaration-owned
        // successors after that declaration has been torn down.
        const next: SubmissionRecord = Object.freeze({
          ...entry.record,
          status: "failed",
          fault: disposedDiagnostic(entry.record),
        });
        this.makeTerminalRoom(next);
        entry.record = next;
        changed = true;
      }
      if (entry.visible) {
        entry.visible = false;
        changed = true;
      }
    }
    if (changed) this.publish();
  }

  private entry(id: SubmissionId): LedgerEntry | undefined {
    return this.entries.find(({ record }) => record.id === id);
  }

  private matches(selection: SubmissionSelection): SubmissionRecord[] {
    return this.entries
      .filter(({ record, visible }) => {
        return visible && submissionMatchesSelection(record, selection);
      })
      .map(({ record }) => record);
  }

  private makeTerminalRoom(incoming: SubmissionRecord): void {
    const ownerTerminals = (): LedgerEntry[] =>
      this.entries.filter(
        ({ record }) =>
          record.status !== "pending" &&
          record.ownerId === incoming.ownerId &&
          record.actionId === incoming.actionId,
      );
    while (ownerTerminals().length >= SUBMISSION_LEDGER_LIMITS.terminalPerOwnerAction) {
      this.evict(ownerTerminals()[0]!);
    }
    while (
      this.entries.filter(({ record }) => record.status !== "pending").length >=
      SUBMISSION_LEDGER_LIMITS.terminalPerSession
    ) {
      const oldest = this.entries.find(({ record }) => record.status !== "pending");
      if (oldest === undefined) break;
      this.evict(oldest);
    }
  }

  private evict(entry: LedgerEntry): void {
    const index = this.entries.indexOf(entry);
    if (index >= 0) this.entries.splice(index, 1);
  }

  private publish(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // The ledger mutation is committed before observation; one consumer
        // cannot prevent sibling views from seeing the new frozen snapshot.
      }
    }
  }
}

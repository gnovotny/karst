/**
 * HTTP-neutral invocation service for admitted native Solid server references.
 * HTTP adapters decode `{ serverReferenceId, transport, args }`; this service
 * resolves every executable coordinate from the pinned T4D artifact and keeps
 * the existing durable operation runtime as sole execution authority.
 */

import {
  mintInvocationId,
  mintServerFunctionRef,
  systemFault4723,
  systemFault4724,
  type InvocationId,
  type SanitizedFault,
} from "@karst/server-operation/host";
import {
  decodeTransportTuple,
  handlerRejectDiagnostic,
  validateCallableContract,
} from "@karst/server-operation";
import type { OperationRedirect } from "@karst/server-operation";
import type {
  InvocationCoverageV1,
  QueryCoverageRequestV1,
  QueryVersionId,
} from "@karst/server-operation/query";
import type { ChangeCursor } from "@karst/server-operation/query";
import {
  boundNativeSolidDataOperationsOf,
  nativeServerReferenceIdOf,
  type NativeServerReferenceRecord,
} from "@karst/atlas";

import type { ArtifactPins, ServerOperationArtifactRow } from "./artifact.js";
import type { CtxMe } from "./me-stage.js";
import {
  type RuntimeInvocationHandle,
  type RuntimeServing,
  type ServerOperationRuntime,
  type ServerOperationRuntimeResult,
} from "./server-operation-runtime.js";
import type {
  AnonymousSessionIncarnation,
  OperationEnvelopeRefusal,
} from "./server-operation-transport.js";
import { selectedImageIdOf, type PinnedVersion } from "./serving-state.js";
import type { ReplayInvokeResultV1 } from "./replay-invoke-protocol.js";

export interface OperationInvocationSuccess {
  readonly ok: true;
  readonly value: {
    readonly invocationId: string;
    readonly outcome:
      | {
          readonly kind: "succeeded";
          readonly encodedResult: string;
          readonly result: unknown;
          /** The committed raw `X-Revalidate` selection; absent when omitted. */
          readonly revalidate?: string;
          /** A thrown `redirect(...)` delivered after its writes rolled back. */
          readonly redirect?: OperationRedirect;
        }
      | {
          readonly kind: "failed";
          readonly fault: SanitizedFault;
        };
    readonly queryBindingHandle?: string;
    readonly querySnapshot?: Readonly<{
      readonly binding: string;
      readonly head: ChangeCursor;
      readonly encodedArguments: string;
      readonly coverage: InvocationCoverageV1 | null;
      readonly coverageCapacity?: Readonly<{
        readonly axis: "coverage-bytes";
        readonly actual: number;
        readonly limit: number;
      }>;
    }>;
  };
}

export type OperationInvocationFailure =
  | ({ readonly ok: false } & OperationEnvelopeRefusal)
  | {
      readonly ok: false;
      readonly code:
        | "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN"
        | "KST_SERVER_TRANSPORT_UNAVAILABLE";
      readonly fault: "system";
      readonly message: string;
      readonly repair: SanitizedFault["repair"];
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly fault: "user" | "system";
      readonly message: string;
      /** Present only after the durable runtime accepted the invocation. */
      readonly invocationId?: string;
      readonly thrown?: string;
      readonly repair?: unknown;
      readonly correlationState?: "unknown" | "refused";
    };

export type OperationInvocationResponse = OperationInvocationSuccess | OperationInvocationFailure;

export interface OperationInvocationRequest {
  readonly serverReferenceId: string;
  readonly transport: "operation" | "query";
  readonly args: readonly unknown[];
}

export interface OperationInvocationService {
  owns(serverReferenceId: string, pinned: PinnedVersion): boolean;
  invoke(
    request: OperationInvocationRequest,
    pinned?: PinnedVersion,
    queryRefresh?: {
      readonly versionId: QueryVersionId;
      readonly pins: ArtifactPins;
      readonly coverage?: QueryCoverageRequestV1;
      /** Host-issued mounted-document lineage, used only to read prior coverage. */
      readonly coverageOwners?: ReadonlyMap<string, AnonymousSessionIncarnation>;
      /**
       * Present (even as undefined) when the caller owns a captured session, e.g. an SSR render
       * lease; absent reads the host's current session.
       */
      readonly session?: AnonymousSessionIncarnation | undefined;
      /** The reader's abort (a retired render); cancels only this read's snapshot. */
      readonly signal?: AbortSignal;
    },
    correlation?: { readonly revision: 1; readonly token: string },
    resolveOnly?: boolean,
    capturedSession?: Readonly<{
      session: AnonymousSessionIncarnation | undefined;
      onAcceptedCorrelation?: (token: string, owner: AnonymousSessionIncarnation) => boolean;
      /** The calling page is shown a partial component preview: a call that writes refuses. */
      partialPreview?: true;
      /** The page made the call while running an agent's app action. */
      requester?: "agent";
      /** A replay's recorded id in place of a minted one; only `invokeRecorded` sets it. */
      invocationId?: InvocationId;
    }>,
    /** The originating HTTP request's URL under the caller's public origin, for the request event. */
    requestUrl?: string,
    /** The verified user this invocation acts as; absent is anonymous. */
    me?: CtxMe | null,
  ): Promise<OperationInvocationResponse>;
  /**
   * A replay's recorded call: the operation of `callableId` at `version` that `pinned` serves, run
   * with `encodedArgs` under `session` and with the recorded `invocationId` in place of a minted
   * one, so its rows get their recorded ids. Answers the terminal the invocation's journal row
   * holds (`terminalOf`: kind and code, as the recording's row states them), or the refusal's code
   * when nothing was accepted or the row did not settle. A callable `pinned` does not serve at that
   * version refuses before acceptance (KST_SERVER_OPERATION_IDENTITY_REFUSED). Only the host's
   * replay route calls it.
   */
  invokeRecorded(
    request: RecordedInvocationRequest,
    pinned: PinnedVersion,
    session: AnonymousSessionIncarnation | undefined,
  ): Promise<ReplayInvokeResultV1>;
}

/** A recorded journal row's call, as a replay sends it again (`REPLAY_INVOKE_PATH`). */
export interface RecordedInvocationRequest {
  readonly invocationId: string;
  readonly callableId: string;
  readonly version: string;
  /** The row's canonical tuple bytes. */
  readonly encodedArgs: string;
}

export interface OperationInvocationServiceOptions {
  /** The same live serving authority consumed by the runtime. */
  readonly serving: RuntimeServing;
  readonly runtime: ServerOperationRuntime;
}

export const INVOCATION_CORRELATION_HEADER = "x-karst-submission-correlation";
export const INVOCATION_CORRELATION_RESOLVE_HEADER = "x-karst-correlation-resolve";
export const INVOCATION_CORRELATION_STATE_HEADER = "x-karst-correlation-state";
const MAX_CORRELATION_HEADER_BYTES = 12 * 1024;

/** The browser supplies only lookup material; the host still mints authority. */
export function decodeInvocationCorrelationHeader(
  header: unknown,
): { readonly revision: 1; readonly token: string } | undefined {
  if (
    typeof header !== "string" ||
    header.length === 0 ||
    header.length > MAX_CORRELATION_HEADER_BYTES ||
    !/^[A-Za-z0-9_-]+$/.test(header)
  )
    return undefined;
  let decoded: string;
  try {
    decoded = Buffer.from(header, "base64url").toString("utf8");
    if (Buffer.from(decoded, "utf8").toString("base64url") !== header) return undefined;
    const value: unknown = JSON.parse(decoded);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (
      Object.keys(record).length !== 2 ||
      record["revision"] !== 1 ||
      typeof record["token"] !== "string" ||
      !/^[0-9a-f]{32}$/.test(record["token"])
    )
      return undefined;
    const normalized = Object.freeze({ revision: 1 as const, token: record["token"] });
    return JSON.stringify(normalized) === decoded ? normalized : undefined;
  } catch {
    return undefined;
  }
}

/** A production invocation id (`inv:<random UUID>`), as a replay sends a recorded one. */
const RECORDED_INVOCATION_ID =
  /^inv:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const REQUEST_KEYS: ReadonlySet<string> = new Set(["serverReferenceId", "transport", "args"]);
const AUTHORITY_KEYS: ReadonlySet<string> = new Set([
  "callable",
  "occurrence",
  "tenant",
  "principal",
  "owner",
  "invocationId",
  "version",
  "program",
  "credential",
  "endpoint",
  "scope",
  "activation",
]);

function userRefusal(
  reason: string,
  path?: readonly string[],
  repairId:
    | "correct-server-operation-input"
    | "use-opaque-operation-ref" = "correct-server-operation-input",
): OperationInvocationFailure {
  const params =
    path === undefined
      ? Object.freeze({ reason })
      : Object.freeze({ reason, path: Object.freeze([...path]) });
  return Object.freeze({
    ok: false,
    code:
      repairId === "use-opaque-operation-ref"
        ? "KST_SERVER_OPERATION_IDENTITY_REFUSED"
        : "KST_SERVER_OPERATION_INPUT_REFUSED",
    fault: "user",
    message: `server-operation invocation refused before acceptance: ${reason}`,
    repair: Object.freeze({ id: repairId, params }),
  }) as OperationInvocationFailure;
}

function systemFailure(fault: SanitizedFault): OperationInvocationFailure {
  // KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN names an accepted invocation, so it reaches `acceptedFailure`, not here.
  const sanitized =
    fault.code === "KST_SERVER_TRANSPORT_UNAVAILABLE"
      ? systemFault4724({ phase: "pre-accept" })
      : systemFault4723(
          fault.code === "KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN"
            ? { phase: "recover", ...fault.repair.params }
            : {
                phase: fault.repair.params.phase,
                ...(fault.repair.params.invocationId !== undefined
                  ? { invocationId: fault.repair.params.invocationId }
                  : {}),
                ...(fault.repair.params.fence !== undefined
                  ? { fence: fault.repair.params.fence }
                  : {}),
              },
        );
  const repair =
    sanitized.repair.id === "retry-after"
      ? Object.freeze({
          id: "retry-after" as const,
          params: Object.freeze({ phase: sanitized.repair.params.phase }),
        })
      : Object.freeze({
          id: "report-system-fault" as const,
          params: Object.freeze({
            phase: sanitized.repair.params.phase,
            ...(sanitized.repair.params.invocationId === undefined
              ? {}
              : { invocationId: sanitized.repair.params.invocationId }),
            ...(sanitized.repair.params.fence === undefined
              ? {}
              : { fence: sanitized.repair.params.fence }),
          }),
        });
  return Object.freeze({
    ok: false,
    code: sanitized.code,
    fault: "system",
    message: sanitized.message,
    repair,
  });
}

function refusalFailure(refusal: OperationEnvelopeRefusal): OperationInvocationFailure {
  return userRefusal(refusal.repair.params.reason, refusal.repair.params.path, refusal.repair.id);
}

/**
 * Close the already-decoded service request. Deep argument validation remains
 * the landed operation transport's one normalization.
 */
function readInvocationRequest(
  body: unknown,
):
  | { readonly ok: true; readonly request: OperationInvocationRequest }
  | { readonly ok: false; readonly response: OperationInvocationFailure } {
  if (
    body === null ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    (Object.getPrototypeOf(body) !== Object.prototype && Object.getPrototypeOf(body) !== null)
  ) {
    return {
      ok: false,
      response: userRefusal("envelope-not-object"),
    };
  }

  const ownKeys = Reflect.ownKeys(body);
  for (const key of ownKeys) {
    if (typeof key !== "string") {
      return {
        ok: false,
        response: userRefusal("envelope-exotic"),
      };
    }
    if (!REQUEST_KEYS.has(key)) {
      return {
        ok: false,
        response: userRefusal(
          AUTHORITY_KEYS.has(key) ? "envelope-attachment-material" : "envelope-unknown-field",
          [key],
          AUTHORITY_KEYS.has(key) ? "use-opaque-operation-ref" : "correct-server-operation-input",
        ),
      };
    }
    const descriptor = Object.getOwnPropertyDescriptor(body, key);
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      return {
        ok: false,
        response: userRefusal("envelope-exotic", [key]),
      };
    }
  }

  if (ownKeys.length !== REQUEST_KEYS.size) {
    return {
      ok: false,
      response: userRefusal("envelope-missing-field"),
    };
  }

  const record = body as Record<string, unknown>;
  if (typeof record["serverReferenceId"] !== "string" || record["serverReferenceId"].length === 0) {
    return {
      ok: false,
      response: userRefusal("not-opaque-ref", ["serverReferenceId"], "use-opaque-operation-ref"),
    };
  }
  if (!Array.isArray(record["args"])) {
    return {
      ok: false,
      response: userRefusal("tuple-required", ["args"]),
    };
  }
  if (record["transport"] !== "operation" && record["transport"] !== "query") {
    return {
      ok: false,
      response: userRefusal("transport-mismatch", ["transport"]),
    };
  }
  return {
    ok: true,
    request: {
      serverReferenceId: record["serverReferenceId"],
      transport: record["transport"],
      args: Object.freeze([...record["args"]]),
    },
  };
}

type ServerReferenceResolution =
  | {
      readonly ok: true;
      readonly row: ServerOperationArtifactRow;
      readonly reference: NativeServerReferenceRecord;
    }
  | {
      readonly ok: false;
      readonly response: OperationInvocationFailure;
    };

function resolveServerReference(
  pinned: PinnedVersion,
  serverReferenceId: string,
  transport: OperationInvocationRequest["transport"],
): ServerReferenceResolution {
  const artifact = pinned.artifact;
  const selected = pinned.selected;
  const bound = selected?.nativeSolidDataOperations;
  if (
    artifact.serverOperations === undefined ||
    selected === undefined ||
    bound === undefined ||
    selected.releaseImageId !== selectedImageIdOf(pinned)
  ) {
    return {
      ok: false,
      response: systemFailure(systemFault4724({ phase: "pre-accept" })),
    };
  }
  let references: readonly NativeServerReferenceRecord[];
  try {
    const admitted = boundNativeSolidDataOperationsOf(bound);
    if (admitted.releaseImageId !== selectedImageIdOf(pinned)) {
      return {
        ok: false,
        response: systemFailure(systemFault4724({ phase: "pre-accept" })),
      };
    }
    references = admitted.operations.serverReferences;
  } catch {
    return {
      ok: false,
      response: systemFailure(systemFault4724({ phase: "pre-accept" })),
    };
  }
  const rows = artifact.serverOperations ?? [];
  const activationId = artifact.operationPins?.activationId;
  if (activationId === undefined) {
    return { ok: false, response: systemFailure(systemFault4724({ phase: "pre-accept" })) };
  }
  const matches: Array<{
    readonly row: ServerOperationArtifactRow;
    readonly reference: NativeServerReferenceRecord;
  }> = [];
  for (const reference of references) {
    if (reference.serverReferenceId !== serverReferenceId || reference.transport !== transport)
      continue;
    const candidateRows = rows.filter(
      (row) =>
        row.callableId === reference.callableId &&
        row.operationVersion === reference.callableVersion &&
        row.declarationId === reference.declarationId,
    );
    if (candidateRows.length !== 1) continue;
    const row = candidateRows[0]!;
    const contract = validateCallableContract(row.contract);
    if (!contract.ok) continue;
    const expected = nativeServerReferenceIdOf({
      callableId: reference.callableId,
      callableVersion: reference.callableVersion,
      transport: reference.transport,
      activationId,
    });
    if (
      expected !== reference.serverReferenceId ||
      contract.contract.callableId !== row.callableId ||
      contract.contract.version !== row.operationVersion ||
      row.projection.callableId !== reference.callableId
    )
      continue;
    matches.push({ row, reference });
  }
  if (matches.length !== 1) {
    return {
      ok: false,
      response: userRefusal(
        matches.length === 0 ? "unknown-server-reference" : "ambiguous-server-reference",
        ["serverReferenceId"],
        "use-opaque-operation-ref",
      ),
    };
  }
  return { ok: true, ...matches[0]! };
}

function serializeRuntimeResult(result: ServerOperationRuntimeResult): OperationInvocationResponse {
  if (!result.ok) {
    if ("refusal" in result) {
      return refusalFailure(result.refusal);
    }
    if ("handlerReject" in result) {
      const reject = result.handlerReject;
      return Object.freeze({
        ok: false,
        code: reject.code,
        fault: reject.fault,
        message:
          handlerRejectDiagnostic(reject.code, reject.fault, reject.repair, reject.thrown)
            ?.message ?? reject.code,
        ...(result.invocationId === undefined ? {} : { invocationId: result.invocationId }),
        ...(reject.thrown !== undefined ? { thrown: reject.thrown } : {}),
        ...(reject.repair !== undefined ? { repair: reject.repair } : {}),
      });
    }
    if (result.correlationState !== undefined) {
      return Object.freeze({
        ok: false,
        code: result.fault.code,
        fault: result.fault.fault,
        message: result.fault.message,
        repair: result.fault.repair,
        correlationState: result.correlationState,
      });
    }
    if (result.invocationId !== undefined) {
      return acceptedFailure(result.invocationId, result.fault);
    }
    return systemFailure(result.fault);
  }
  if ("fault" in result.outcome) {
    return acceptedFailure(result.invocationId, result.outcome.fault);
  }
  if ("reject" in result.outcome) {
    const reject = result.outcome.reject;
    return Object.freeze({
      ok: false,
      code: reject.code,
      fault: reject.fault,
      message:
        handlerRejectDiagnostic(reject.code, reject.fault, reject.repair, reject.thrown)?.message ??
        reject.code,
      invocationId: result.invocationId,
      ...(reject.thrown !== undefined ? { thrown: reject.thrown } : {}),
      ...(reject.repair !== undefined ? { repair: reject.repair } : {}),
    });
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      invocationId: result.invocationId,
      outcome: Object.freeze({
        kind: "succeeded" as const,
        encodedResult: result.outcome.encodedResult,
        result: result.outcome.result,
        ...(result.outcome.revalidate === undefined
          ? {}
          : { revalidate: result.outcome.revalidate }),
        ...(result.outcome.redirect === undefined ? {} : { redirect: result.outcome.redirect }),
      }),
      ...(result.queryBindingHandle === undefined
        ? {}
        : { queryBindingHandle: result.queryBindingHandle }),
      ...(result.querySnapshot === undefined ? {} : { querySnapshot: result.querySnapshot }),
    }),
  });
}

function acceptedFailure(invocationId: string, fault: SanitizedFault): OperationInvocationSuccess {
  let sanitized = fault;
  if (fault.code !== "KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN") {
    const params = fault.repair.params;
    sanitized = systemFault4723({
      phase: params.phase === "pre-accept" ? "accept" : params.phase,
      invocationId,
      ...("fence" in params && params.fence !== undefined ? { fence: params.fence } : {}),
    });
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      invocationId,
      outcome: Object.freeze({
        kind: "failed" as const,
        fault: sanitized,
      }),
    }),
  });
}

export function createOperationInvocationService(
  options: OperationInvocationServiceOptions,
): OperationInvocationService {
  if (typeof options.serving?.pin !== "function" || typeof options.runtime?.invoke !== "function") {
    throw new Error("createOperationInvocationService: invalid host configuration");
  }

  let nextSequence = 0;

  const service: OperationInvocationService = Object.freeze({
    owns(serverReferenceId: string, pinned: PinnedVersion): boolean {
      try {
        const bound = pinned.selected?.nativeSolidDataOperations;
        if (bound === undefined) return false;
        const admitted = boundNativeSolidDataOperationsOf(bound);
        return (
          admitted.releaseImageId === selectedImageIdOf(pinned) &&
          admitted.operations.serverReferences.filter(
            (reference) => reference.serverReferenceId === serverReferenceId,
          ).length === 1
        );
      } catch {
        return false;
      }
    },
    async invoke(
      request: OperationInvocationRequest,
      hostPinned?: PinnedVersion,
      queryRefresh?: {
        readonly versionId: QueryVersionId;
        readonly pins: ArtifactPins;
        readonly coverage?: QueryCoverageRequestV1;
        readonly coverageOwners?: ReadonlyMap<string, AnonymousSessionIncarnation>;
        readonly session?: AnonymousSessionIncarnation | undefined;
        readonly signal?: AbortSignal;
      },
      correlation?: { readonly revision: 1; readonly token: string },
      resolveOnly = false,
      capturedSession?: Readonly<{
        session: AnonymousSessionIncarnation | undefined;
        onAcceptedCorrelation?: (token: string, owner: AnonymousSessionIncarnation) => boolean;
        partialPreview?: true;
        requester?: "agent";
        invocationId?: InvocationId;
      }>,
      requestUrl?: string,
      me?: CtxMe | null,
    ): Promise<OperationInvocationResponse> {
      let pinned = hostPinned;
      let ownsPin = false;
      try {
        const read = readInvocationRequest(request);
        if (!read.ok) return read.response;
        if (queryRefresh !== undefined && read.request.transport !== "query") {
          return userRefusal("transport-mismatch", ["transport"]);
        }
        if (
          (correlation !== undefined || resolveOnly) &&
          (read.request.transport !== "operation" || (resolveOnly && correlation === undefined))
        ) {
          return userRefusal("transport-mismatch", ["transport"]);
        }

        if (pinned === undefined) {
          pinned = options.serving.pin();
          ownsPin = true;
        }
        const resolved = resolveServerReference(
          pinned,
          read.request.serverReferenceId,
          read.request.transport,
        );
        if (!resolved.ok) return resolved.response;
        if (nextSequence > Number.MAX_SAFE_INTEGER) {
          return systemFailure(systemFault4724({ phase: "pre-accept" }));
        }
        const sequence = nextSequence++;
        const handle: RuntimeInvocationHandle = Object.freeze({
          owner: Object.freeze({ ownerId: resolved.reference.serverReferenceId }),
          occurrence: Object.freeze({
            occurrenceId: resolved.reference.declarationId,
            sequence,
          }),
        });
        const ref = mintServerFunctionRef({
          callableId: resolved.reference.callableId,
          version: resolved.reference.callableVersion,
        });
        const authority = {
          pinned,
          handle,
          transport: read.request.transport,
          ...(requestUrl === undefined ? {} : { requestUrl }),
          ...(me === undefined || me === null ? {} : { me }),
          ...(correlation === undefined ? {} : { correlation }),
          ...(capturedSession === undefined ? {} : { session: capturedSession.session }),
          ...(capturedSession?.onAcceptedCorrelation === undefined
            ? {}
            : { onAcceptedCorrelation: capturedSession.onAcceptedCorrelation }),
          ...(capturedSession?.partialPreview === true ? { partialPreview: true as const } : {}),
          ...(capturedSession?.requester === undefined
            ? {}
            : { requester: capturedSession.requester }),
          ...(capturedSession?.invocationId === undefined
            ? {}
            : { invocationId: capturedSession.invocationId }),
          ...(queryRefresh === undefined ? {} : { queryRefresh }),
        } as const;
        const result = await (resolveOnly
          ? options.runtime.resolveCorrelation?.({ ref, args: read.request.args }, authority)
          : options.runtime.invoke(
              {
                ref,
                args: read.request.args,
              },
              authority,
            ));
        if (result === undefined) return systemFailure(systemFault4724({ phase: "pre-accept" }));
        return serializeRuntimeResult(result);
      } catch {
        return systemFailure(systemFault4724({ phase: "pre-accept" }));
      } finally {
        if (ownsPin) pinned?.release();
      }
    },
    async invokeRecorded(
      request: RecordedInvocationRequest,
      pinned: PinnedVersion,
      session: AnonymousSessionIncarnation | undefined,
    ): Promise<ReplayInvokeResultV1> {
      const response = await invokeRecordedCall(request, pinned, session);
      const invocationId = response.ok
        ? response.value.invocationId
        : "invocationId" in response
          ? response.invocationId
          : undefined;
      const terminal =
        invocationId === undefined
          ? undefined
          : await options.runtime.terminalOf(mintInvocationId(invocationId));
      if (terminal === undefined) return { refused: response.ok ? "unsettled" : response.code };
      return terminal.code === undefined
        ? { terminalKind: terminal.kind }
        : { terminalKind: terminal.kind, code: terminal.code };
    },
  });
  async function invokeRecordedCall(
    request: RecordedInvocationRequest,
    pinned: PinnedVersion,
    session: AnonymousSessionIncarnation | undefined,
  ): Promise<OperationInvocationResponse> {
    // A production id (`inv:<random UUID>`): the rows' ids derive from it.
    if (!RECORDED_INVOCATION_ID.test(request.invocationId))
      return userRefusal("invocation-id-invalid", ["invocationId"]);
    const args = decodeTransportTuple(request.encodedArgs);
    if (!args.ok) return userRefusal("tuple-required", ["encodedArgs"]);
    let reference: NativeServerReferenceRecord | undefined;
    try {
      const bound = pinned.selected?.nativeSolidDataOperations;
      reference =
        bound === undefined
          ? undefined
          : boundNativeSolidDataOperationsOf(bound).operations.serverReferences.find(
              (candidate) =>
                candidate.transport === "operation" &&
                candidate.callableId === request.callableId &&
                candidate.callableVersion === request.version,
            );
    } catch {
      reference = undefined;
    }
    if (reference === undefined)
      return userRefusal(
        "unknown-server-reference",
        ["serverReferenceId"],
        "use-opaque-operation-ref",
      );
    return service.invoke(
      {
        serverReferenceId: reference.serverReferenceId,
        transport: "operation",
        args: args.value as readonly unknown[],
      },
      pinned,
      undefined,
      undefined,
      false,
      { session, invocationId: mintInvocationId(request.invocationId) },
    );
  }
  return service;
}

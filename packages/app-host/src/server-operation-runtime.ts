/**
 * Durable server-operation execution. Composition: ServingState pin →
 * admitted catalog → transport → ExecutionCoordinator → NF worker
 * → the exact-image application writer. One publication authority: the coordinator.
 */

import {
  routeMayWriteDatabase,
  routeReadsInPreview,
  routeWritesNothing,
  routeShapeEntities,
  routeUsesDatabase,
} from "./route-database-authority.js";
import { renderEffect, type EffectEdge, type Signature, type Tier } from "@karst/nf-effects";
import { decode, type EntityStatement, moduleStatements, serverRoutePathOf } from "@karst/nf-core";
import { encodeTransportValue, type ServerCallableContract } from "@karst/server-operation";
import type {
  InvocationCoverageV1,
  QueryCoverageRequestV1,
  QueryVersionId,
} from "@karst/server-operation/query";
import type { ChangeCursor } from "@karst/server-operation/query";
import {
  callableIdentityKey,
  createExecutionCoordinator,
  createImmediateRunSet,
  immediateCompletion,
  immediateWroteNothing,
  HandlerReject,
  isHandlerReject,
  KST_SERVER_RESULT_NOT_TRANSPORTABLE,
  operationResponse,
  publishHandlerReject,
  resultNotTransportable,
  runRead,
  systemFault4723,
  systemFault4724,
  uncodedHandlerFailure,
  validateCatalogRef,
  type DriveResult,
  type DurableJournalRecord,
  type ExecutionBindingResolver,
  type HostRefValidation,
  type InvocationId,
  type JournalPort,
  type PublishedHandlerReject,
  type ReadOutcome,
  type SanitizedFault,
  type TerminalOutcome,
  type UnsettledFailure,
} from "@karst/server-operation/host";

import {
  ArtifactAdmissionError,
  type ArtifactPins,
  type ServerOperationAdmissionFailure,
  type RouteEntry,
  type ServerOperationArtifactRow,
  type VersionArtifact,
} from "./artifact.js";
import { invokeApplicationDatabaseWorker } from "./application-database-error-roundtrip.js";
import type {
  ApplicationStorageReads,
  ApplicationTransaction,
  ApplicationTransactionRunner,
} from "./application-transaction.js";
import type { ShapeProjection } from "@karst/db/shape";
import {
  readTrustedApplicationWriteReject,
  type ApplicationWriteStage,
} from "./application-write-stage.js";
import { storageRefusalOf } from "./invocation-attempts.js";
import {
  encodeInvocationCorrelationOwner,
  encodeInvocationCorrelationRequest,
} from "./invocation-correlation.js";
import { linkedMetersOf, RequestMeter, type HostBudgets } from "./metering.js";
import type { NfInvocationResult } from "./nf-worker-runtime.js";
import {
  createModuleInsertPreparation,
  type ModuleDatabaseQueryCall,
  type ModuleInsertPreparation,
} from "./module-database.js";
import {
  isModuleAuthoredThrow,
  isModuleExecutorRefusal,
  moduleFailureKeepsItsAnswer,
  moduleUncodedFailureText,
  type ModuleActionResponse,
} from "./module-executor.js";
import { stagedModuleDatabaseQuery } from "./module-database-stage.js";
import { immediateHttpEntryTransaction, type ImmediateHttpEntryTransaction } from "./http-entry.js";
import { DatabasePortRefusal } from "./database-port.js";
import { readTrustedApplicationDatabaseError } from "./physical-database.js";
import { previewInProgress } from "./preview-database-binding.js";
import { assertedRolesOf, assertedSessionOf } from "./me-stage.js";
import type { QueryRefreshBindingIdentity } from "./query-refresh-binding.js";
import { mintQueryScope } from "./query-scope.js";
import type {
  QuerySnapshotAttemptAuthority,
  QuerySnapshotExecutionFault,
  QuerySnapshotPacketOps,
  QuerySnapshotProducer,
} from "./query-snapshot-producer.js";
import { argsHash, type RequestCtx } from "./pipeline.js";
import type { RequestRecord } from "./record.js";
import { entityMapFromArtifact, makeNowPin, pinsOf, type NowPin } from "./serve-helpers.js";
import { buildServerCtx } from "./server-ctx.js";
import {
  createServerOperationTransport,
  mintTrustedInvocationContext,
  type AnonymousSessionIncarnation,
  type CallOccurrence,
  type OperationEnvelopeRefusal,
  type RuntimeOwner,
  type ServerOperationTransport,
  type TrustedInvocationMint,
} from "./server-operation-transport.js";
import type { PinnedVersion } from "./serving-state.js";
import { WriteSet, type WriteOpSpec } from "./write-set.js";

/* A missing selected brand is a serving-path bypass, not an authored error. */
const SELECTED_ADMISSION_MISSING: ServerOperationAdmissionFailure = Object.freeze({
  code: "KST_SERVER_OPERATION_ARTIFACT_MISMATCH",
  fault: "system",
  message:
    "operation-selected-admission-missing: operation-bearing pin lacks selected-image admission",
  repair: Object.freeze({
    id: "report-system-fault",
    params: Object.freeze({ phase: "rederive" }),
  }),
});

/** The request-record label is observability only. It is never a dispatch key. */
const OPERATION_RECORD_LANE = "[server-operation]";

const EFFECT_TIERS: readonly Tier[] = ["exact", "entity", "envelope"];
const EFFECT_KINDS = ["reads", "writes"] as const;

interface OperationIndex {
  readonly catalog: ReadonlyMap<string, ServerCallableContract>;
  readonly rows: ReadonlyMap<string, ServerOperationArtifactRow<ServerCallableContract>>;
}

/**
 * Build the admitted operation index. Admission has already validated and
 * frozen every row; this consumer indexes it without re-deriving its meaning.
 * Reading `serverOperations` into one local is load-bearing for getter/proxy
 * resistance and for the once-per-version cache proof.
 */
function operationIndexFor(artifact: VersionArtifact): OperationIndex {
  const catalog = new Map<string, ServerCallableContract>();
  const rowsByIdentity = new Map<string, ServerOperationArtifactRow<ServerCallableContract>>();
  const rows = artifact.serverOperations;
  if (rows !== undefined) {
    for (const admitted of rows) {
      const row = admitted as ServerOperationArtifactRow<ServerCallableContract>;
      const key = callableIdentityKey({
        callableId: row.callableId,
        version: row.operationVersion,
      });
      catalog.set(key, row.contract);
      rowsByIdentity.set(key, row);
    }
  }
  return Object.freeze({
    catalog,
    rows: rowsByIdentity,
  });
}

/**
 * Catalog projection consumed by the operation host/coordinator.
 *
 * Absence is intentionally an empty lookup result, not an artifact refusal.
 * The runtime calls the underlying builder once per live version and evicts the
 * result from its `onRetire` subscriber.
 */
export function operationCatalogFor(
  artifact: VersionArtifact,
): ReadonlyMap<string, ServerCallableContract> {
  return operationIndexFor(artifact).catalog;
}

export interface RuntimeInvocationHandle {
  readonly owner: RuntimeOwner;
  readonly occurrence: CallOccurrence;
}

/**
 * Host-injected handle port for callers that do not carry an explicit handle.
 *
 * On native Solid `/_server`, the invocation service derives the handle from
 * the pinned admitted server-reference row; the port is not consulted.
 * `sequence` remains host-owned.
 */
interface RuntimeInvocationStore {
  currentHandle():
    | RuntimeInvocationHandle
    | undefined
    | Promise<RuntimeInvocationHandle | undefined>;
}

/**
 * Minimal host session authority. Implementations read their server-side
 * session store; the request body is deliberately absent from this interface.
 */
export interface RuntimeSessionStore {
  currentSession():
    | AnonymousSessionIncarnation
    | undefined
    | Promise<AnonymousSessionIncarnation | undefined>;
}

/** The exact ServingState surface this composition consumes. */
export interface RuntimeServing {
  pin(): PinnedVersion;
  onRetire(
    cb: (version: string, releaseImageId: PinnedVersion["releaseImageId"]) => void | Promise<void>,
  ): void;
  /** Host-owned NF authority for an exact admitted artifact route. */
  readonly invokeLinked?: (input: {
    readonly releaseImageId: PinnedVersion["releaseImageId"];
    readonly version: string;
    readonly route: RouteEntry;
    readonly serverTableEntities?: Readonly<Record<string, string>>;
    readonly args: readonly unknown[];
    readonly ctx: unknown;
    readonly me: RequestCtx["me"];
    readonly nowMs: number;
    readonly requestId: string;
    /** The originating HTTP request's URL, under the caller's public origin; absent without one. */
    readonly requestUrl?: string;
    /** Exact transaction-local packet adapter; absence never falls back globally. */
    readonly databaseQuery?: ModuleDatabaseQueryCall;
    /** Exact shape context for linked collection inserts. */
    readonly insertPreparation?: ModuleInsertPreparation;
    /** Present only for a native action, which records its response selection. */
    readonly onResponse?: (response: ModuleActionResponse) => void;
    /** The route's collection operations each commit alone (`execution.commit`). */
    readonly immediate?: true;
    /** The query this invocation runs: the Worker refuses its writes (KST_WRITE_IN_QUERY, user). */
    readonly query?: string;
  }) => Promise<NfInvocationResult>;
  /** Exact admitted compiled-module authority for native query production. */
  readonly invokeModule?: (input: {
    readonly releaseImageId: PinnedVersion["releaseImageId"];
    readonly version: string;
    readonly route: RouteEntry;
    readonly args: readonly unknown[];
    readonly ctx: unknown;
    readonly me: RequestCtx["me"];
    readonly nowMs: number;
    readonly requestId: string;
    readonly requestUrl?: string;
    readonly databaseQuery?: ModuleDatabaseQueryCall;
    readonly insertPreparation?: ModuleInsertPreparation;
    readonly onResponse?: (response: ModuleActionResponse) => void;
    readonly immediate?: true;
    readonly query?: string;
  }) => Promise<unknown>;
  /** Host-owned `Storage` for one invocation attempt; absent on a host without storage. */
  readonly storageFor?: (input: {
    readonly route: RouteEntry;
    readonly nowPin: NowPin;
    /** A Router query reads metadata only: its value is cached, and a grant is for one upload. */
    readonly query: boolean;
    /** The image whose collections' read rules decide a metadata read. */
    readonly image: Pick<PinnedVersion, "artifact" | "releaseImageId">;
    /** The caller those rules run for. */
    readonly me: RequestCtx["me"];
    /** The invocation's own reads; absent where no transaction can be open across authored code. */
    readonly reads?: ApplicationStorageReads;
  }) => RuntimeInvocationStorage | undefined;
  /** Exact-image application authority installed during materialization. */
  readonly applicationTransactionFor?: (
    releaseImageId: PinnedVersion["releaseImageId"],
  ) => RuntimeApplicationTransactionAuthority | undefined;
  /** Exact-image packet-consuming producer for admitted query GET. */
  readonly querySnapshotFor?: (
    releaseImageId: PinnedVersion["releaseImageId"],
  ) => RuntimeQuerySnapshotAuthority | undefined;
}

/** One invocation's `Storage`: the narrowed capability and the grants it recorded. */
export interface RuntimeInvocationStorage {
  readonly capability: unknown;
  readonly pins: () => RequestRecord["pins"];
}

/** Serving producer only. Coordinator snapshot capture is package-private. */
interface RuntimeQuerySnapshotAuthority {
  readonly producer: QuerySnapshotProducer;
}

export interface RuntimeApplicationTransactionAuthority {
  readonly runner: Pick<
    ApplicationTransactionRunner,
    "transaction" | "transactInvocationAttempt" | "moduleAuthority"
  >;
  readonly writeStage: Pick<ApplicationWriteStage, "prepare" | "writeIn"> &
    Partial<Pick<ApplicationWriteStage, "writeRowsIn">>;
  readonly projection?: ShapeProjection;
  /**
   * A server preview's provisional image (`preview-database-binding.ts`): every use of project data
   * refuses KST_PREVIEW_BLOCKS_DATA_ACCESS, so an immediate entry refuses before its transaction begins and writes nothing.
   */
  readonly preview?: true;
}

interface OperationAttemptContext {
  readonly application: ApplicationTransaction;
  readonly invocationId: InvocationId;
}

/**
 * The construction chokepoint.
 *
 * Its only value sources are the host session store and the runtime handle.
 * There is no request/envelope parameter to launder through an `as` cast. The
 * The brand remains valuable after this point: a caller cannot replace the
 * returned context with an object literal without a visible cast.
 */
async function trustedInvocationContextAtChokepoint(
  sessionStore: RuntimeSessionStore,
  invocationStore: RuntimeInvocationStore,
): Promise<TrustedInvocationMint> {
  const session = await sessionStore.currentSession();
  const handle = await invocationStore.currentHandle();
  if (session === undefined || handle === undefined) return { ok: false };
  return mintTrustedInvocationContext(session, handle.owner, handle.occurrence);
}

/** The text a server function's uncoded failure leaves with the project's log and authoring agent. */
export interface HandlerFailureReport {
  /** A server function's name, or an HTTP entry's method and route. */
  readonly entry: string;
  /** A server function's; an HTTP request has none. */
  readonly invocationId?: string;
  readonly text: string;
}

export interface ServerOperationRuntimeOptions {
  /** Fixed host configuration, never request input. */
  readonly tenantId: string;
  /** Host serving authority; the caller cannot select a version. */
  readonly serving: RuntimeServing;
  /** Host session store used only at the branded construction chokepoint. */
  readonly sessionStore: RuntimeSessionStore;
  /** Host owner/occurrence store used only at the construction chokepoint. */
  readonly invocationStore: RuntimeInvocationStore;
  readonly journal: JournalPort;
  readonly budgets: HostBudgets;
  /**
   * The existing host identity minter. This runtime consumes it; it never
   * brands or concatenates an invocation identity itself.
   */
  readonly mintInvocationId: () => InvocationId;
  readonly nowSource?: () => number;
  /** A server function's own code raised an uncoded error; the caller gets only KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN `handler`. */
  readonly reportHandlerFailure?: (failure: HandlerFailureReport) => void;
  /**
   * Package-private coordinator snapshot attempt, injected at composition.
   * Not recoverable from RuntimeServing.querySnapshotFor.
   */
  readonly querySnapshotAttemptFor?: (
    releaseImageId: PinnedVersion["releaseImageId"],
  ) => QuerySnapshotAttemptAuthority | undefined;
  /**
   * Source-only GET/produce failure injection. Tests arm this; production
   * omits it.
   */
  readonly querySnapshotFaultFor?: (
    releaseImageId: PinnedVersion["releaseImageId"],
  ) => QuerySnapshotExecutionFault | undefined;
}

export type ServerOperationRuntimeResult =
  | {
      readonly ok: true;
      readonly invocationId: InvocationId;
      readonly outcome: TerminalOutcome;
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
    }
  | {
      readonly ok: false;
      readonly refusal: OperationEnvelopeRefusal;
    }
  | {
      readonly ok: false;
      readonly fault: SanitizedFault;
      /** Present only after durable acceptance. */
      readonly invocationId?: InvocationId;
      /** Explicit same-token lookup result; ingress retains its existing fault floor. */
      readonly correlationState?: "unknown" | "refused";
    }
  | {
      readonly ok: false;
      /** Coded handler reject. Distinct from a coordinator SanitizedFault. */
      readonly handlerReject: {
        readonly code: string;
        readonly fault: "user" | "system";
        readonly thrown?: string;
        readonly repair?: unknown;
      };
      /** Present only after durable acceptance. */
      readonly invocationId?: InvocationId;
    };

export interface RuntimeInvocationAuthority {
  /** The request's existing host serving pin; membership and execution share it. */
  readonly pinned: PinnedVersion;
  /** Re-derived from the verified artifact row; never copied from wire strings. */
  readonly handle: RuntimeInvocationHandle;
  /** Request transport. Query refresh is legal only for `query`. */
  readonly transport?: "operation" | "query";
  /**
   * The HTTP request's URL under the caller's public origin, which the module's request event
   * names. Absent for an invocation no HTTP request carries; it is never durable.
   */
  readonly requestUrl?: string;
  /** The verified user this request acts as; absent is anonymous. Never durable. */
  readonly me?: RequestCtx["me"];
  /** Parsed by the ingress from the bounded correlation header; never authority. */
  readonly correlation?: { readonly revision: 1; readonly token: string };
  /** Host-captured mounted request session. Present even when unavailable, so it cannot drift after an await. */
  readonly session?: AnonymousSessionIncarnation | undefined;
  /** Called after durable coordinator acceptance with the runtime's exact trusted owner. */
  readonly onAcceptedCorrelation?: (token: string, owner: AnonymousSessionIncarnation) => boolean;
  /**
   * The gateway shows the calling page a partial component preview (`PARTIAL_PREVIEW_HEADER`):
   * only a query or a server function that writes nothing runs.
   */
  readonly partialPreview?: true;
  /** The page made the call while running an agent's app action (`REQUESTER_HEADER`). */
  readonly requester?: "agent";
  /**
   * A replay's recorded invocation id, used in place of a minted one so the rows the call writes
   * get their recorded ids (`mintRowId(invocationId, n)`). Only the host's replay route
   * (`REPLAY_INVOKE_PATH`) sets it.
   */
  readonly invocationId?: InvocationId;
  /** Host-owned query projection for the read-snapshot path. */
  readonly queryRefresh?: {
    readonly versionId: QueryVersionId;
    readonly pins: ArtifactPins;
    readonly coverage?: QueryCoverageRequestV1;
    /** Exact prior owners for gateway-attested tokens in a retained whole-root mount. */
    readonly coverageOwners?: ReadonlyMap<string, AnonymousSessionIncarnation>;
    /** A caller-captured session (SSR render lease); absent reads the store's current session. */
    readonly session?: AnonymousSessionIncarnation | undefined;
    /**
     * The reader's own abort (a retired render). It cancels only this invocation's read
     * snapshot: queued work never opens and an open snapshot releases at statement end.
     */
    readonly signal?: AbortSignal;
  };
}

export interface ServerOperationRuntime {
  /**
   * Validate, durably accept, execute, and settle one invocation. Total at the
   * caller boundary: neither domain outcomes nor faults throw. Anonymous
   * callers must forward the artifact-verified authority explicitly.
   */
  invoke(
    requestBody: unknown,
    authority: RuntimeInvocationAuthority,
  ): Promise<ServerOperationRuntimeResult>;
  /** Resolve the original request/token without creating a new claim. */
  resolveCorrelation?(
    requestBody: unknown,
    authority: RuntimeInvocationAuthority,
  ): Promise<ServerOperationRuntimeResult>;
  /**
   * The terminal invocation `invocationId`'s journal row holds: its kind (`succeeded`, `failed`,
   * `rejected`, `kept-writes`, `outcome-unknown`) and its fault's or reject's code. Undefined
   * while the row is unsettled or when the journal holds none. A replay compares it with the
   * recorded row's.
   */
  terminalOf(invocationId: InvocationId): Promise<RecordedTerminal | undefined>;
}

/** A journal row's terminal as a replay compares it (`ServerOperationRuntime.terminalOf`). */
export interface RecordedTerminal {
  readonly kind: string;
  readonly code?: string;
}

/**
 * Explicit legacy opt-in for non-ingress callers whose authority still comes
 * from RuntimeInvocationStore. Keeping this off ServerOperationRuntime makes a
 * body-only anonymous decorator fail to compile instead of discovering ambient
 * process state.
 */
export interface AmbientServerOperationRuntime extends ServerOperationRuntime {
  invokeWithAmbientAuthority(requestBody: unknown): Promise<ServerOperationRuntimeResult>;
}

interface VersionRuntime {
  readonly releaseImageId: PinnedVersion["releaseImageId"];
  readonly artifact: VersionArtifact;
  readonly index: OperationIndex;
  readonly executableDeclarations: ReadonlySet<string>;
  readonly entities: ReadonlyMap<string, EntityStatement>;
  readonly transport?: ServerOperationTransport;
  readonly execution: VersionExecution;
  /** A server preview's provisional image: its request records carry the `preview` pin. */
  readonly preview?: true;
}

interface VersionExecutionAcceptInput {
  readonly invocationId: InvocationId;
  readonly contract: ServerCallableContract;
  readonly encodedArgs: string;
  readonly frozenArgs: readonly unknown[];
  readonly row: ServerOperationArtifactRow<ServerCallableContract>;
  readonly transport: "operation" | "query";
  readonly requestUrl?: string;
  readonly me: RequestCtx["me"];
  readonly requester?: "agent";
}

interface VersionExecution {
  accept(
    input: VersionExecutionAcceptInput,
  ): Promise<{ ok: true; record: DurableJournalRecord } | UnsettledFailure>;
  driveToTerminal(invocationId: InvocationId, accepted: DurableJournalRecord): Promise<DriveResult>;
  observeTerminal(invocationId: InvocationId): Promise<TerminalOutcome>;
}

/**
 * A coded handler reject. Thrown only so `executeInterpreted` skips
 * the application writer. The coordinator identity-checks {@link HandlerReject}
 * and settles a `rejected` journal terminal (code/fault/thrown/repair).
 * An uncoded throw still becomes KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN/`failed`.
 */
/** A server function that writes, called from a page a partial component preview is shown to. */
const partialPreviewRefusal: PublishedHandlerReject = Object.freeze({
  code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
  fault: "user",
  repair: Object.freeze({
    id: "retry-after",
    params: Object.freeze({ reason: "preview-in-progress", use: "write" }),
  }),
});

function handlerRejectResult(
  reject: PublishedHandlerReject,
  invocationId?: InvocationId,
): ServerOperationRuntimeResult {
  return {
    ok: false,
    handlerReject: {
      code: reject.code,
      fault: reject.fault,
      ...(reject.thrown !== undefined ? { thrown: reject.thrown } : {}),
      ...(reject.repair !== undefined ? { repair: reject.repair } : {}),
    },
    ...(invocationId === undefined ? {} : { invocationId }),
  };
}

/**
 * The retired interpreter executor returned a coded handler result, which the
 * operation coordinator received as a branded HandlerReject. A linked worker
 * crosses a process boundary, so its equivalent arrives as a plain error with
 * serialized fields. Re-brand only that coded shape; uncoded worker failures
 * must still become the coordinator's KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN system fault.
 */
function handlerRejectFromLinkedFailure(error: unknown): HandlerReject | undefined {
  if (isHandlerReject(error) || typeof error !== "object" || error === null) return undefined;
  const value = error as {
    readonly code?: unknown;
    readonly fault?: unknown;
    readonly repair?: unknown;
    readonly thrown?: unknown;
  };
  if (typeof value.code !== "string" || (value.fault !== "user" && value.fault !== "system"))
    return undefined;
  return new HandlerReject({
    code: value.code,
    fault: value.fault,
    ...(value.repair === undefined ? {} : { repair: value.repair }),
    ...(typeof value.thrown === "string" ? { thrown: value.thrown } : {}),
  });
}

/**
 * The Worker's own KST_SERVER_RESULT_NOT_TRANSPORTABLE refusal of a result structured cloning cannot
 * carry (a function, a symbol, an authored class instance): its `path` and `type`, which the host
 * completes with the operation. An error authored code threw with that code is not one.
 */
function workerResultRefusal(
  error: unknown,
): { readonly path: string; readonly type: string } | undefined {
  if (!isModuleExecutorRefusal(error)) return undefined;
  const { code, fault, repair } = error as {
    readonly code?: unknown;
    readonly fault?: unknown;
    readonly repair?: { readonly params?: { readonly path?: unknown; readonly type?: unknown } };
  };
  const params = repair?.params;
  return code === KST_SERVER_RESULT_NOT_TRANSPORTABLE &&
    fault === "user" &&
    typeof params?.path === "string" &&
    typeof params.type === "string"
    ? { path: params.path, type: params.type }
    : undefined;
}

function handlerRejectFromApplicationWrite(error: unknown): HandlerReject | undefined {
  if (isHandlerReject(error)) return undefined;
  const value = readTrustedApplicationWriteReject(error);
  if (value === undefined) return undefined;
  return new HandlerReject({
    code: value.code,
    fault: value.fault,
    ...(value.repair === undefined ? {} : { repair: value.repair }),
  });
}

/** A full store refusing the request record, which leaves the write stage as the physical error. */
function handlerRejectFromStorageRefusal(error: unknown): HandlerReject | undefined {
  const refusal = storageRefusalOf(error);
  return refusal === undefined ? undefined : new HandlerReject(refusal);
}

function handlerRejectFromPhysicalOrCoded(error: unknown): HandlerReject | undefined {
  if (isHandlerReject(error)) return error;
  const linked = handlerRejectFromLinkedFailure(error);
  if (linked !== undefined) return linked;
  const value = readTrustedApplicationDatabaseError(error);
  if (value === undefined) return undefined;
  return new HandlerReject({
    code: value.code,
    fault: value.fault,
    ...(value.repair === undefined ? {} : { repair: value.repair }),
  });
}

/** `query-snapshot-write`: the Worker's query mode (KST_WRITE_IN_QUERY), or the read-only transaction (KST_QUERY_HOST_AUTHORITY_FAILED), refused a write. */
function isQuerySnapshotWrite(error: unknown): boolean {
  const { code, repair } = (error ?? {}) as {
    readonly code?: unknown;
    readonly repair?: { readonly params?: { readonly reason?: unknown } };
  };
  return (
    (code === "KST_WRITE_IN_QUERY" || code === "KST_QUERY_HOST_AUTHORITY_FAILED") &&
    repair?.params?.reason === "query-snapshot-write"
  );
}

/** KST_SHAPE_CHANGED_DURING_WRITE from a preview transaction: a save is activating or landed, so the preview is ending. */
function isPreviewSuperseded(error: unknown): boolean {
  return (
    (error as { readonly code?: unknown } | null | undefined)?.code ===
    "KST_SHAPE_CHANGED_DURING_WRITE"
  );
}

/** A preview transaction that stayed idle past its limit (`DatabasePort.previewSnapshot`). */
function isIdleTimeout(error: unknown): boolean {
  return error instanceof DatabasePortRefusal && error.kind === "snapshot-idle-timeout";
}

/** Query snapshots are read-only. A non-empty write set must not become HTTP 200. */
export function assertQuerySnapshotHasNoWrites(ops: { readonly length: number }): void {
  if (ops.length === 0) return;
  throw new HandlerReject({
    code: "KST_QUERY_HOST_AUTHORITY_FAILED",
    fault: "system",
    repair: {
      id: "report-system-fault",
      params: { reason: "query-snapshot-write" },
    },
  });
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function validateRefAgainst(
  ref: unknown,
  catalog: ReadonlyMap<string, ServerCallableContract>,
  rows: ReadonlyMap<string, ServerOperationArtifactRow<ServerCallableContract>>,
  executableDeclarations: ReadonlySet<string>,
): HostRefValidation {
  const verdict = validateCatalogRef(ref, catalog);
  if (!verdict.ok) return verdict;
  // A cataloged callable runs only while its declaration is executable in this image.
  const row = rows.get(callableIdentityKey(verdict.contract));
  if (row === undefined || !executableDeclarations.has(row.declarationId)) {
    return { ok: false, fault: systemFault4724({ phase: "pre-accept" }) };
  }
  return verdict;
}

/**
 * Reconstitute only storage grants whose exact canonical spellings already
 * occur in the admitted contract. This is not a parser: candidates come from
 * the admitted entity declarations and the owner renderer, and membership is
 * byte equality. Unknown effects grant nothing. Calls/external capabilities
 * are never materialized here.
 */
function operationSignature(
  row: ServerOperationArtifactRow<ServerCallableContract>,
  entities: ReadonlyMap<string, EntityStatement>,
): Signature {
  const admitted = new Set([...row.contract.effects.direct, ...row.contract.effects.transitive]);
  const edges = new Map<string, EffectEdge>();

  for (const entity of entities.values()) {
    const subjects = new Set<string>([
      entity.name,
      entity.name.length === 0
        ? entity.name
        : entity.name.charAt(0).toLowerCase() + entity.name.slice(1),
    ]);
    for (const field of Object.keys(entity.fields)) {
      for (const name of [...subjects]) subjects.add(`${name}.${field}`);
    }
    for (const kind of EFFECT_KINDS) {
      for (const subject of subjects) {
        for (const tier of EFFECT_TIERS) {
          const edge = { kind, subject, tier } as const;
          const rendered = renderEffect(edge);
          if (admitted.has(rendered)) edges.set(rendered, edge);
        }
      }
    }
  }

  return Object.freeze({
    name: row.contract.callableId,
    effects: Object.freeze([...edges.values()]),
  });
}

function preAcceptFault(): ServerOperationRuntimeResult {
  return {
    ok: false,
    fault: systemFault4724({ phase: "pre-accept" }),
  };
}

function driveFault(
  invocationId: InvocationId,
  result: Exclude<DriveResult, { readonly ok: true }>,
): SanitizedFault {
  if ("fault" in result) return result.fault;
  return systemFault4723({
    phase: result.reason === "stale-fence" ? "fence" : "attempt",
    invocationId,
  });
}

export function createServerOperationRuntime(
  options: ServerOperationRuntimeOptions,
): AmbientServerOperationRuntime {
  if (
    !isNonEmptyString(options.tenantId) ||
    typeof options.serving?.pin !== "function" ||
    typeof options.serving?.onRetire !== "function" ||
    typeof options.sessionStore?.currentSession !== "function" ||
    typeof options.invocationStore?.currentHandle !== "function" ||
    typeof options.journal !== "object" ||
    options.journal === null ||
    typeof options.mintInvocationId !== "function"
  ) {
    throw new Error("createServerOperationRuntime: invalid host configuration");
  }

  const versions = new Map<string, VersionRuntime>();
  const nowSource = options.nowSource ?? Date.now;
  const immediateRuns = createImmediateRunSet();
  /**
   * The user of the request driving each invocation. A recovered attempt's binding is resolved from
   * the journal and is only ever driven by a same-token request, which the journal admits only for
   * the user the token was claimed by.
   */
  const drivingUsers = new Map<string, { readonly me: RequestCtx["me"] }>();

  options.serving.onRetire((_version, releaseImageId) => {
    versions.delete(releaseImageId);
  });

  function routeForOperation(
    version: Pick<VersionRuntime, "artifact">,
    row: ServerOperationArtifactRow<ServerCallableContract>,
  ): RouteEntry {
    const candidates = version.artifact.routes.filter(
      (route) =>
        (route.handler.kind === "nf" || route.handler.kind === "module") &&
        route.path === serverRoutePathOf(row.callableId),
    );
    if (candidates.length !== 1) {
      throw new Error("admitted server operation has no exact executable route");
    }
    return candidates[0]!;
  }

  function applicationAttemptJournal(
    authority: RuntimeApplicationTransactionAuthority,
  ): JournalPort<OperationAttemptContext> {
    const lifecycle = options.journal;
    const journal: JournalPort<OperationAttemptContext> = {
      accept: (record) => lifecycle.accept(record),
      openAttempt: (invocationId) => lifecycle.openAttempt(invocationId),
      transactAttempt: (invocationId, fence, work) =>
        authority.runner.transactInvocationAttempt(invocationId, fence, (application) =>
          work(Object.freeze({ application, invocationId })),
        ),
      rollbackAttempt: (invocationId, fence) => lifecycle.rollbackAttempt(invocationId, fence),
      settle: (invocationId, outcome) => lifecycle.settle(invocationId, outcome),
      get: (invocationId) => lifecycle.get(invocationId),
      recover: (invocationId) => lifecycle.recover(invocationId),
    };
    return Object.freeze(journal);
  }

  /**
   * The selected image's writer declarations for one attempt. A pure projection of the admitted
   * route; packet admission still checks the actual table.
   */
  function insertPreparationFor(
    version: Pick<VersionRuntime, "artifact">,
    route: RouteEntry,
    invocationId: InvocationId,
  ): ModuleInsertPreparation | undefined {
    if (!routeMayWriteDatabase(route, version.artifact.serverTableEntities)) return undefined;
    const entities = new Set(routeShapeEntities(route, version.artifact.serverTableEntities));
    if (entities.size === 0) return undefined;
    return createModuleInsertPreparation({
      mutationId: invocationId,
      entities: (version.artifact.entities ?? []).filter((entity) => entities.has(entity.name)),
      serverTableEntities: version.artifact.serverTableEntities,
    });
  }

  function bindVersionExecution<TTransaction>(
    journal: JournalPort<TTransaction>,
    execute: (
      input: VersionExecutionAcceptInput,
      args: readonly unknown[],
      transaction: TTransaction,
    ) => Promise<unknown>,
    resolveBinding?: ExecutionBindingResolver<TTransaction>,
  ): VersionExecution {
    const coordinator = createExecutionCoordinator(journal, {
      immediateRuns,
      ...(resolveBinding === undefined ? {} : { resolveBinding }),
    });
    return Object.freeze({
      accept(input: VersionExecutionAcceptInput) {
        return coordinator.accept({
          invocationId: input.invocationId,
          contract: input.contract,
          encodedArgs: input.encodedArgs,
          frozenArgs: input.frozenArgs,
          ...(input.requester === undefined ? {} : { requester: input.requester }),
          domainOp: async (args, transaction) => {
            const value = await execute(input, args, transaction);
            // The unit result is an operation completion. A query value feeds
            // the Router cache and paired metadata, so a query returns one.
            if (value === undefined && input.transport === "query") {
              throw resultNotTransportable(input.contract.meaning, {
                path: "result",
                type: "undefined",
              });
            }
            return value;
          },
        });
      },
      driveToTerminal: (invocationId: InvocationId, accepted: DurableJournalRecord) =>
        coordinator.driveToTerminal(invocationId, accepted),
      observeTerminal: (invocationId: InvocationId) => coordinator.observeTerminal(invocationId),
    });
  }

  function versionFor(pinned: PinnedVersion): VersionRuntime {
    let cached = versions.get(pinned.releaseImageId);
    if (cached !== undefined) return cached;

    if (
      (pinned.artifact.serverOperations?.length ?? 0) > 0 &&
      pinned.selected === undefined &&
      options.serving.invokeLinked !== undefined
    ) {
      throw new ArtifactAdmissionError([SELECTED_ADMISSION_MISSING]);
    }
    const index =
      pinned.selected === undefined
        ? operationIndexFor(pinned.artifact)
        : operationIndexFor({
            ...pinned.artifact,
            serverOperations: [...pinned.selected.operationCatalog.values()],
          });
    const first = index.catalog.values().next().value as ServerCallableContract | undefined;
    const executableDeclarations = new Set<string>();
    if (first !== undefined && pinned.selected !== undefined) {
      for (const row of pinned.selected.operationCatalog.values()) {
        executableDeclarations.add(row.declarationId);
      }
    } else if (first !== undefined && options.serving.invokeLinked === undefined) {
      const module = decode(new TextDecoder().decode(pinned.artifact.nfProto));
      for (const child of moduleStatements(module)) {
        // InlineServerFunction cannot reach here (module children are statements).
        if (child.kind === "FuncDecl" || child.kind === "InlineServerCallableDecl") {
          executableDeclarations.add(child.id);
        }
      }
    }
    const entities = entityMapFromArtifact(pinned.artifact);
    const application = options.serving.applicationTransactionFor?.(pinned.releaseImageId);
    if (
      first !== undefined &&
      pinned.selected !== undefined &&
      options.serving.invokeLinked !== undefined &&
      application === undefined
    ) {
      throw new ArtifactAdmissionError([SELECTED_ADMISSION_MISSING]);
    }
    if (first !== undefined && application === undefined) {
      throw new ArtifactAdmissionError([SELECTED_ADMISSION_MISSING]);
    }
    let created!: VersionRuntime;
    const execution =
      application === undefined
        ? bindVersionExecution(options.journal, async () => {
            throw new ArtifactAdmissionError([SELECTED_ADMISSION_MISSING]);
          })
        : bindVersionExecution(
            applicationAttemptJournal(application),
            (input, args, attempt) =>
              executeApplication(
                created,
                input.row,
                input.invocationId,
                args,
                attempt,
                application,
                input.me,
                input.transport === "operation",
                input.requestUrl,
              ),
            // Recovered invocations are always operations (queries are never
            // correlated), so the query unit refusal in `accept` is not needed here.
            // Its request event names no request URL: the original request's URL was not durable.
            // It acts as the request driving it: the journal binds a token to its user, so only that
            // user's request can reach this invocation.
            (identity, invocationId) => {
              const row = index.rows.get(callableIdentityKey(identity));
              if (row === undefined) return undefined;
              return Object.freeze({
                contract: row.contract,
                domainOp: (args: readonly unknown[], attempt: OperationAttemptContext) => {
                  const driving = drivingUsers.get(String(invocationId));
                  if (driving === undefined) {
                    throw new Error("recovered invocation has no driving request");
                  }
                  return executeApplication(
                    created,
                    row,
                    invocationId,
                    args,
                    attempt,
                    application,
                    driving.me,
                    true,
                  );
                },
              });
            },
          );
    created = {
      releaseImageId: pinned.releaseImageId,
      artifact: pinned.artifact,
      index,
      executableDeclarations,
      entities,
      execution,
      ...(application?.preview === true ? { preview: true as const } : {}),
      ...(first === undefined || pinned.artifact.operationPins === undefined
        ? {}
        : {
            transport: createServerOperationTransport({
              tenantId: options.tenantId,
              program: {
                programId: pinned.artifact.operationPins.programId,
                activationId: pinned.artifact.operationPins.activationId,
              },
              validateRef: (ref) =>
                validateRefAgainst(ref, index.catalog, index.rows, executableDeclarations),
              mintInvocationId: options.mintInvocationId,
            }),
          }),
    };
    versions.set(pinned.releaseImageId, created);
    return created;
  }

  async function invokeInterpreted(
    version: VersionRuntime,
    row: ServerOperationArtifactRow<ServerCallableContract>,
    invocationId: InvocationId,
    args: readonly unknown[],
    me: RequestCtx["me"],
    executeAuthorized?: ModuleDatabaseQueryCall,
    insertPreparation?: ModuleInsertPreparation,
    action = false,
    requestUrl?: string,
    immediate = false,
    storageReads?: ApplicationStorageReads,
    query = false,
  ): Promise<{
    readonly value: unknown;
    readonly ops: readonly WriteOpSpec[];
    readonly record: RequestRecord;
    /** A native action's raw `X-Revalidate` selection; absent when omitted. */
    readonly revalidate?: string;
    /** A native action's thrown `redirect(...)`. */
    readonly redirect?: ModuleActionResponse["redirect"];
  }> {
    const meter = new RequestMeter(options.budgets);
    const nowPin = makeNowPin(nowSource);
    const writeSet = new WriteSet(version.entities);
    const identity: RequestCtx = Object.freeze({
      tenantId: options.tenantId,
      me,
      requestId: invocationId,
    });
    const signature = operationSignature(row, version.entities);
    const executableRoute = routeForOperation(version, row);
    const storage = options.serving.storageFor?.({
      route: executableRoute,
      nowPin,
      query: !action,
      image: version,
      me,
      ...(storageReads === undefined ? {} : { reads: storageReads }),
    });
    const ctx = buildServerCtx(identity, signature, writeSet, {
      entities: version.entities,
      fetchRow: async () => null,
      pinNow: nowPin.pinNow,
      mutationId: invocationId,
      ...(storage === undefined ? {} : { storage: storage.capability }),
    });
    Object.freeze(ctx);

    let value: unknown;
    let revalidate: string | undefined;
    let redirect: ModuleActionResponse["redirect"];
    // Only an action records response metadata; a query's helper result refuses (KST_SERVER_ACTION_RESPONSE_UNSUPPORTED).
    const onResponse = action
      ? (response: ModuleActionResponse) => {
          revalidate = response.revalidate;
          redirect = response.redirect;
        }
      : undefined;
    // A thrown redirect discards the attempt's writes, so an aborted transaction refuses nothing.
    const worker = {
      discardsWrites: () => redirect !== undefined,
      ...(immediate ? { statementsCommitAlone: true } : {}),
    };
    const mode = immediate
      ? ({ immediate: true } as const)
      : query
        ? { query: executableRoute.envelope.name }
        : {};
    try {
      if (executableRoute.handler.kind === "nf" && options.serving.invokeLinked !== undefined) {
        const invoked = await invokeApplicationDatabaseWorker(
          executeAuthorized,
          (databaseQuery) =>
            options.serving.invokeLinked!({
              releaseImageId: version.releaseImageId,
              version: version.artifact.v,
              route: executableRoute,
              serverTableEntities: version.artifact.serverTableEntities,
              args,
              ctx,
              me: identity.me,
              nowMs: nowPin.pinNow(),
              requestId: invocationId,
              ...(requestUrl === undefined ? {} : { requestUrl }),
              ...(databaseQuery === undefined ? {} : { databaseQuery }),
              ...(insertPreparation === undefined ? {} : { insertPreparation }),
              ...(onResponse === undefined ? {} : { onResponse }),
              ...mode,
            }),
          worker,
        );
        meter.addLinkedInvocation(invoked.meters);
        value = invoked.value;
      } else if (
        executableRoute.handler.kind === "module" &&
        options.serving.invokeModule !== undefined
      ) {
        value = await invokeApplicationDatabaseWorker(
          executeAuthorized,
          (databaseQuery) =>
            options.serving.invokeModule!({
              releaseImageId: version.releaseImageId,
              version: version.artifact.v,
              route: executableRoute,
              args,
              ctx,
              me: identity.me,
              nowMs: nowPin.pinNow(),
              requestId: invocationId,
              ...(requestUrl === undefined ? {} : { requestUrl }),
              ...(databaseQuery === undefined ? {} : { databaseQuery }),
              ...(insertPreparation === undefined ? {} : { insertPreparation }),
              ...(onResponse === undefined ? {} : { onResponse }),
              ...mode,
            }),
          worker,
        );
      } else {
        throw new Error("admitted server operation executor is unavailable");
      }
    } catch (error) {
      const meters = linkedMetersOf(error);
      if (meters !== undefined) meter.addLinkedInvocation(meters);
      // A module can author diagnostic-shaped objects; only the worker's private
      // throw provenance may admit its bounded KST_UNCAUGHT_THROW projection. NF has
      // its existing separately selected interpreted diagnostic boundary.
      if (
        executableRoute.handler.kind === "module" &&
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "KST_UNCAUGHT_THROW" &&
        !isModuleAuthoredThrow(error)
      ) {
        throw new Error("untrusted module throw diagnostic");
      }
      // The server code itself failed: its text goes to the project's log. An uncoded failure
      // answers as the handler fault; an interpreted runtime error keeps its coded answer.
      const text = moduleUncodedFailureText(error);
      if (text !== undefined) {
        options.reportHandlerFailure?.({
          entry: executableRoute.envelope.name,
          invocationId,
          text,
        });
        if (!moduleFailureKeepsItsAnswer(error as object)) throw uncodedHandlerFailure();
      }
      const refusedResult = workerResultRefusal(error);
      if (refusedResult !== undefined) {
        throw resultNotTransportable(row.contract.meaning, refusedResult);
      }
      throw handlerRejectFromLinkedFailure(error) ?? error;
    }

    // The executor settled every capability call before the invocation did, so the grants are all here.
    const pins = storage?.pins() ?? pinsOf(nowPin);
    const record = {
      requestId: invocationId,
      tenantId: options.tenantId,
      route: OPERATION_RECORD_LANE,
      v: version.artifact.v,
      meters: meter.meters,
      outcome: "ok" as const,
      argsHash: argsHash(args),
      ...(pins === undefined ? {} : { pins }),
      ...(version.preview === true ? { pin: { source: "preview" as const } } : {}),
    };
    return Object.freeze({
      value,
      ops: writeSet.ops,
      record,
      ...(revalidate === undefined ? {} : { revalidate }),
      ...(redirect === undefined ? {} : { redirect }),
    });
  }

  /**
   * A read-only server function under a server preview's provisional key (`routeReadsInPreview`):
   * its body runs as a query's does, in one read-only preview transaction over the candidate's
   * views, with the Worker's query mode refusing every write before a packet. It holds no
   * application transaction meanwhile (a transaction-mode attempt's begins lazily, after it, to
   * record the result). A write it reached, an idle transaction and a transaction a landing save
   * refused (KST_SHAPE_CHANGED_DURING_WRITE: a query's GET waits for that save and re-reads, a call has no such path)
   * answer KST_PREVIEW_BLOCKS_DATA_ACCESS.
   */
  async function invokePreviewRead(
    version: VersionRuntime,
    row: ServerOperationArtifactRow<ServerCallableContract>,
    invocationId: InvocationId,
    args: readonly unknown[],
    me: RequestCtx["me"],
    action: boolean,
    requestUrl: string | undefined,
  ): Promise<Awaited<ReturnType<typeof invokeInterpreted>>> {
    const attempt = options.querySnapshotAttemptFor?.(version.releaseImageId);
    if (attempt === undefined) throw new Error("preview snapshot authority is unavailable");
    try {
      const captured = await attempt.transactQuerySnapshotAttempt((ops) =>
        invokeInterpreted(
          version,
          row,
          invocationId,
          args,
          me,
          ops.executeAuthorized,
          undefined,
          action,
          requestUrl,
          false,
          ops.storageReads,
          true,
        ),
      );
      // A guard: no server function stages `ctx` writes today, and the caller prepares none here.
      if (captured.value.ops.length > 0) throw previewInProgress("write");
      return captured.value;
    } catch (error) {
      const refusal = isQuerySnapshotWrite(error)
        ? previewInProgress("write")
        : isIdleTimeout(error) || isPreviewSuperseded(error)
          ? previewInProgress("read")
          : error;
      throw handlerRejectFromPhysicalOrCoded(refusal) ?? refusal;
    }
  }

  function querySnapshotHeadUnavailable(): Error {
    return Object.assign(
      new Error("KST_SERVER_TRANSPORT_UNAVAILABLE: query snapshot missing incarnation stream head"),
      {
        code: "KST_SERVER_TRANSPORT_UNAVAILABLE" as const,
        fault: "system" as const,
      },
    );
  }

  /** What a query run read for its coverage roster, when the request sent one. */
  type CoverageRead = Awaited<ReturnType<QuerySnapshotPacketOps["readInvocationCoverage"]>>;

  /**
   * A native query: its handler runs once in a `repeatable read read only` snapshot, as a program
   * query's does, and writes no journal row. A read changes nothing, so it has no write to apply
   * twice or lose; a client's retry is a new read. A failure of the snapshot itself answers its
   * coded reject, or KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN `commit`.
   */
  async function invokeQuery(
    version: VersionRuntime,
    row: ServerOperationArtifactRow<ServerCallableContract>,
    invocationId: InvocationId,
    contract: ServerCallableContract,
    args: readonly unknown[],
    assembly: RuntimeQuerySnapshotAuthority,
    attempt: QuerySnapshotAttemptAuthority,
    identity: QueryRefreshBindingIdentity,
    queryRefresh: NonNullable<RuntimeInvocationAuthority["queryRefresh"]>,
    requestUrl: string | undefined,
    me: RequestCtx["me"],
  ): Promise<ServerOperationRuntimeResult> {
    const callableId = contract.callableId;
    const snapshotFailure = (error: unknown): ServerOperationRuntimeResult => {
      const coded = handlerRejectFromPhysicalOrCoded(error);
      const reject = coded === undefined ? undefined : publishHandlerReject(coded);
      return reject === undefined
        ? { ok: false, invocationId, fault: systemFault4723({ phase: "commit", invocationId }) }
        : handlerRejectResult(reject, invocationId);
    };
    let coverage: CoverageRead | undefined;
    let captured: {
      readonly value: ReadOutcome;
      readonly head?: ChangeCursor;
      readonly reads?: ReadonlySet<string>;
    };
    try {
      captured = await attempt.transactQuerySnapshotAttempt(
        (ops) =>
          runRead({
            invocationId,
            contract,
            args,
            run: async (validated) => {
              const read = await executeQuery(
                version,
                row,
                invocationId,
                validated,
                ops,
                identity,
                queryRefresh.coverage,
                queryRefresh.coverageOwners,
                requestUrl,
                me,
              );
              coverage = read.coverage;
              // A query value feeds the Router cache and paired metadata, so a query returns one.
              if (read.value === undefined) {
                throw resultNotTransportable(contract.meaning, {
                  path: "result",
                  type: "undefined",
                });
              }
              return read.value;
            },
          }),
        queryRefresh.signal,
        callableId,
      );
    } catch (error) {
      return snapshotFailure(error);
    }
    const outcome = captured.value;
    if (outcome.kind === "rejected") return handlerRejectResult(outcome.reject, invocationId);
    if (outcome.kind === "failed") return { ok: false, invocationId, fault: outcome.fault };
    if (captured.head === undefined) return snapshotFailure(querySnapshotHeadUnavailable());
    let binding: ReturnType<RuntimeQuerySnapshotAuthority["producer"]["mint"]>;
    try {
      binding = assembly.producer.mint(identity, captured.head, callableId, captured.reads);
    } catch (error) {
      return snapshotFailure(error);
    }
    const querySnapshot = Object.freeze({
      binding: binding.handle,
      head: captured.head,
      encodedArguments: identity.query.encodedArguments,
      coverage: coverage?.coverage ?? null,
      ...(coverage?.coverageCapacity === undefined
        ? {}
        : { coverageCapacity: coverage.coverageCapacity }),
    });
    return {
      ok: true,
      invocationId,
      outcome,
      queryBindingHandle: querySnapshot.binding,
      querySnapshot,
    };
  }

  async function executeQuery(
    version: VersionRuntime,
    row: ServerOperationArtifactRow<ServerCallableContract>,
    invocationId: InvocationId,
    args: readonly unknown[],
    ops: QuerySnapshotPacketOps,
    identity: QueryRefreshBindingIdentity,
    coverageRequest: QueryCoverageRequestV1 | undefined,
    coverageOwners: ReadonlyMap<string, AnonymousSessionIncarnation> | undefined,
    requestUrl: string | undefined,
    me: RequestCtx["me"],
  ): Promise<{ readonly value: unknown; readonly coverage?: CoverageRead }> {
    if (
      options
        .querySnapshotFaultFor?.(identity.releaseImageId)
        ?.consumeAuthorizedSelectFailure(identity.query.encodedArguments) === true
    ) {
      throw Object.freeze({ name: "QueryRefreshTransientProducerFailure" });
    }
    const invoked = await invokeInterpreted(
      version,
      row,
      invocationId,
      args,
      me,
      ops.executeAuthorized,
      undefined,
      false,
      requestUrl,
      false,
      ops.storageReads,
      true,
    );
    assertQuerySnapshotHasNoWrites(invoked.ops);
    // The handler may await non-database work before its first read. Capture
    // the head afterwards, inside the same repeatable-read snapshot as any
    // authorized selects, so that wait does not occupy PGlite's queue.
    try {
      await ops.readHead();
    } catch (error) {
      throw handlerRejectFromPhysicalOrCoded(error) ?? error;
    }
    if (coverageRequest === undefined) return { value: invoked.value };
    return {
      value: invoked.value,
      coverage: await ops.readInvocationCoverage(
        {
          sessionId: identity.sessionId,
          incarnation: identity.sessionIncarnation,
          userId: identity.userId,
        },
        coverageRequest,
        coverageOwners,
      ),
    };
  }

  async function executeApplication(
    version: VersionRuntime,
    row: ServerOperationArtifactRow<ServerCallableContract>,
    invocationId: InvocationId,
    args: readonly unknown[],
    attempt: OperationAttemptContext,
    application: RuntimeApplicationTransactionAuthority,
    me: RequestCtx["me"],
    action: boolean,
    requestUrl?: string,
  ): Promise<unknown> {
    if (row.contract.execution.commit === "autocommit") {
      return executeImmediate(
        version,
        row,
        invocationId,
        args,
        application,
        me,
        action,
        requestUrl,
      );
    }
    const executeAuthorized = attempt.application.project.executeAuthorized;
    const route = routeForOperation(version, row);
    // A route that is not a database route has no `db` capability import, so the import roster
    // refuses `db.query` before any packet reaches the raw adapter: no statement, no abort check.
    const databaseQuery = routeUsesDatabase(route, version.artifact.serverTableEntities)
      ? (() => {
          if (
            application.runner.moduleAuthority === undefined ||
            application.projection === undefined ||
            executeAuthorized === undefined
          ) {
            throw new Error("module database stage is unavailable");
          }
          if (application.writeStage.writeRowsIn === undefined) {
            throw new Error("module database row stage is unavailable");
          }
          return stagedModuleDatabaseQuery({
            transaction: attempt.application,
            authority: application.runner.moduleAuthority,
            projection: application.projection,
            writeStage: { writeRowsIn: application.writeStage.writeRowsIn },
          });
        })()
      : executeAuthorized;
    const previewRead =
      application.preview === true && routeReadsInPreview(route, version.artifact);
    const invoked = previewRead
      ? await invokePreviewRead(version, row, invocationId, args, me, action, requestUrl)
      : await invokeInterpreted(
          version,
          row,
          invocationId,
          args,
          me,
          databaseQuery,
          insertPreparationFor(version, route, invocationId),
          action,
          requestUrl,
          false,
          attempt.application,
        );
    // A thrown redirect commits as the outcome while the attempt discards every write it made,
    // so its staged writes and request record are never prepared.
    if (invoked.redirect !== undefined) {
      return operationResponse(invoked.value, {
        redirect: invoked.redirect,
        ...(invoked.revalidate === undefined ? {} : { revalidate: invoked.revalidate }),
      });
    }
    // A preview read writes no request record, as a query writes none: the attempt commits only
    // its journal row, which an empty database holds before any save creates `request_records`.
    if (!previewRead) {
      try {
        const prepared = application.writeStage.prepare(invoked.ops, invoked.record);
        await application.writeStage.writeIn(attempt.application, prepared);
      } catch (error) {
        throw (
          handlerRejectFromApplicationWrite(error) ??
          handlerRejectFromStorageRefusal(error) ??
          error
        );
      }
    }
    // The selection commits inside `encodedResult` with the value it accompanies.
    return invoked.revalidate === undefined
      ? invoked.value
      : operationResponse(invoked.value, { revalidate: invoked.revalidate });
  }

  /**
   * An immediate server function: authored code runs outside the attempt and each of its
   * collection operations commits alone, as on an immediate HTTP handler. What it staged and its
   * request record commit afterwards with its result. A thrown redirect keeps every write, so it
   * has no discard here. The coordinator passes no attempt context to this path.
   */
  async function executeImmediate(
    version: VersionRuntime,
    row: ServerOperationArtifactRow<ServerCallableContract>,
    invocationId: InvocationId,
    args: readonly unknown[],
    application: RuntimeApplicationTransactionAuthority,
    me: RequestCtx["me"],
    action: boolean,
    requestUrl?: string,
  ): Promise<object> {
    const route = routeForOperation(version, row);
    const { runner, projection, writeStage } = application;
    let transaction: ImmediateHttpEntryTransaction<ApplicationTransaction> | undefined;
    let storageReads: ApplicationStorageReads | undefined;
    const previewRead =
      application.preview === true && routeReadsInPreview(route, version.artifact);
    if (!previewRead && routeUsesDatabase(route, version.artifact.serverTableEntities)) {
      const { moduleAuthority } = runner;
      const { writeRowsIn } = writeStage;
      if (moduleAuthority === undefined || projection === undefined || writeRowsIn === undefined) {
        throw new Error("module database stage is unavailable");
      }
      const opened = immediateHttpEntryTransaction<ApplicationTransaction>({
        // No `BEGIN` (on SQLite `BEGIN IMMEDIATE`, a write lock) for a use that refuses anyway.
        begin: (run) =>
          application.preview === true
            ? Promise.reject(previewInProgress("transaction"))
            : runner.transaction(run),
        stage: (held) =>
          stagedModuleDatabaseQuery({
            transaction: held,
            authority: moduleAuthority,
            projection,
            writeStage: { writeRowsIn },
          }),
        lifetime: () =>
          Object.assign(
            new Error(
              "KST_CAPABILITY_USED_OUTSIDE_REQUEST: database work outlived the server function",
            ),
            {
              code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" as const,
              fault: "user" as const,
            },
          ),
      });
      transaction = opened;
      storageReads = {
        storage: {
          lookupObject: (hash) => opened.read((held) => held.storage.lookupObject(hash)),
          lookupRefs: (hash) => opened.read((held) => held.storage.lookupRefs(hash)),
        },
        project: {
          readable: (entity, id, context) =>
            opened.read((held) => held.project.readable(entity, id, context)),
        },
      };
    }
    let invoked: Awaited<ReturnType<typeof invokeInterpreted>>;
    try {
      invoked = previewRead
        ? await invokePreviewRead(version, row, invocationId, args, me, action, requestUrl)
        : await invokeInterpreted(
            version,
            row,
            invocationId,
            args,
            me,
            transaction?.databaseQuery,
            insertPreparationFor(version, route, invocationId),
            action,
            requestUrl,
            true,
            storageReads,
          );
      await transaction?.commit();
    } catch (error) {
      await transaction?.rollback(error);
      const thrown = handlerRejectFromLinkedFailure(error) ?? error;
      throw application.preview === true ? immediateWroteNothing(thrown) : thrown;
    }
    const metadata = {
      ...(invoked.redirect === undefined ? {} : { redirect: invoked.redirect }),
      ...(invoked.revalidate === undefined ? {} : { revalidate: invoked.revalidate }),
    };
    return immediateCompletion(
      Object.keys(metadata).length === 0
        ? invoked.value
        : operationResponse(invoked.value, metadata),
      async (attempt: OperationAttemptContext) => {
        if (previewRead) return;
        try {
          await writeStage.writeIn(
            attempt.application,
            writeStage.prepare(invoked.ops, invoked.record),
          );
        } catch (error) {
          throw (
            handlerRejectFromApplicationWrite(error) ??
            handlerRejectFromStorageRefusal(error) ??
            error
          );
        }
      },
    );
  }

  const AMBIENT_AUTHORITY = Symbol("ambient-invocation-authority");

  async function invokeWithAuthority(
    requestBody: unknown,
    authority: RuntimeInvocationAuthority | typeof AMBIENT_AUTHORITY,
    resolveOnly = false,
  ): Promise<ServerOperationRuntimeResult> {
    let pinned: PinnedVersion | undefined;
    const ownsPin = authority === AMBIENT_AUTHORITY;
    let acceptedInvocationId: InvocationId | undefined;
    // An untyped caller can omit the authority; reading its pin below refuses that.
    const me =
      authority === AMBIENT_AUTHORITY
        ? null
        : ((authority as RuntimeInvocationAuthority | undefined)?.me ?? null);
    const driving = Object.freeze({ me });
    let drivenInvocationId: string | undefined;
    try {
      pinned = ownsPin ? options.serving.pin() : authority.pinned;
      const version = versionFor(pinned);
      const transport = version.transport;
      if (transport === undefined) return preAcceptFault();

      const trusted = ownsPin
        ? await trustedInvocationContextAtChokepoint(options.sessionStore, options.invocationStore)
        : await (async (): Promise<TrustedInvocationMint> => {
            const session = Object.hasOwn(authority, "session")
              ? authority.session
              : authority.queryRefresh !== undefined &&
                  Object.hasOwn(authority.queryRefresh, "session")
                ? authority.queryRefresh.session
                : await options.sessionStore.currentSession();
            return session === undefined
              ? { ok: false }
              : mintTrustedInvocationContext(
                  session,
                  authority.handle.owner,
                  authority.handle.occurrence,
                );
          })();
      if (!trusted.ok) return preAcceptFault();

      const accepted = transport.accept(requestBody, trusted.trusted);
      if (!accepted.ok) {
        if ("refusal" in accepted) {
          return { ok: false, refusal: accepted.refusal };
        }
        return { ok: false, fault: accepted.fault };
      }

      const requester = authority === AMBIENT_AUTHORITY ? undefined : authority.requester;
      let invocationId =
        (authority === AMBIENT_AUTHORITY ? undefined : authority.invocationId) ??
        accepted.accepted.attachment.invocationId;
      const key = callableIdentityKey({
        callableId: accepted.accepted.contract.callableId,
        version: accepted.accepted.contract.version,
      });
      const row = version.index.rows.get(key);
      if (row === undefined) {
        return {
          ok: false,
          fault: systemFault4724({ phase: "pre-accept" }),
        };
      }

      // A page a partial component preview is shown to may only read: any other server function
      // refuses here, before acceptance, so nothing ran and the journal holds nothing. A
      // correlated retransmit of a call accepted before the preview joins it instead.
      const refusesWrite =
        authority !== AMBIENT_AUTHORITY &&
        authority.partialPreview === true &&
        authority.transport !== "query" &&
        !resolveOnly &&
        !routeWritesNothing(routeForOperation(version, row), version.artifact);
      const correlation = authority === AMBIENT_AUTHORITY ? undefined : authority.correlation;
      if (resolveOnly && correlation === undefined) return preAcceptFault();
      if (refusesWrite && correlation === undefined)
        return handlerRejectResult(partialPreviewRefusal);
      if (correlation !== undefined) {
        if (
          authority === AMBIENT_AUTHORITY ||
          authority.transport === "query" ||
          correlation.revision !== 1 ||
          !/^[0-9a-f]{32}$/.test(correlation.token)
        ) {
          return preAcceptFault();
        }
        const encodedBinding = encodeTransportValue(accepted.accepted.contract);
        if (!encodedBinding.ok) return preAcceptFault();
        const request = {
          token: correlation.token,
          owner: encodeInvocationCorrelationOwner(
            trusted.trusted.session.sessionId,
            trusted.trusted.session.incarnation,
          ),
          user: me?.id ?? null,
          request: encodeInvocationCorrelationRequest({
            programId: accepted.accepted.attachment.program.programId,
            version: pinned.v,
            imageId: String(pinned.releaseImageId),
            activationId: accepted.accepted.attachment.program.activationId,
            serverReferenceId: authority.handle.owner.ownerId,
          }),
          callableId: accepted.accepted.contract.callableId,
          version: accepted.accepted.contract.version,
          encodedBinding: encodedBinding.encoded,
          encodedArgs: accepted.accepted.encodedArgs,
        };
        if (refusesWrite) {
          const prior = await options.journal.resolveCorrelation?.(request);
          if (prior === undefined || !("invocationId" in prior))
            return handlerRejectResult(partialPreviewRefusal);
        }
        const correlated = resolveOnly
          ? await options.journal.resolveCorrelation?.(request)
          : await options.journal.claimCorrelation?.({
              ...request,
              invocationId,
              ...(requester === undefined ? {} : { requester }),
            });
        if (correlated?.state === "adapter-failure" && correlated.refusal !== undefined) {
          return handlerRejectResult(correlated.refusal);
        }
        if (
          correlated === undefined ||
          correlated.state === "adapter-failure" ||
          correlated.state === "invalid-value"
        )
          return preAcceptFault();
        switch (correlated.state) {
          case "unknown":
          case "refused":
            return {
              ok: false,
              correlationState: correlated.state,
              fault: systemFault4724({ phase: "pre-accept" }),
            };
          case "accepted":
          case "joined":
          case "committed":
          case "terminal":
            invocationId = correlated.invocationId;
            break;
        }
        if (resolveOnly && (correlated.state === "accepted" || correlated.state === "joined")) {
          // Lookup alone cannot start the accepted invocation. The caller may
          // retransmit the original request with this same token to join it.
          return {
            ok: false,
            correlationState: "unknown",
            fault: systemFault4724({ phase: "pre-accept" }),
          };
        }
        // The journal has durably claimed the token. Publish its trusted owner before
        // execution can become terminal through another same-token request.
        if (
          authority.onAcceptedCorrelation !== undefined &&
          !authority.onAcceptedCorrelation(correlation.token, trusted.trusted.session)
        ) {
          acceptedInvocationId = invocationId;
          throw new Error("mounted correlation owner could not be retained");
        }
      }

      const queryRefresh = authority === AMBIENT_AUTHORITY ? undefined : authority.queryRefresh;
      if (
        queryRefresh !== undefined &&
        (authority === AMBIENT_AUTHORITY || authority.transport !== "query")
      ) {
        return preAcceptFault();
      }
      if (queryRefresh !== undefined && authority !== AMBIENT_AUTHORITY) {
        const assembly = options.serving.querySnapshotFor?.(pinned.releaseImageId);
        const attempt = options.querySnapshotAttemptFor?.(pinned.releaseImageId);
        if (assembly === undefined || attempt === undefined) {
          return {
            ok: false,
            fault: systemFault4724({ phase: "pre-accept" }),
          };
        }
        // Bootstrap completion may retire the request's lease after transport
        // admission. Its snapshot must keep that invocation's captured authority.
        const session = accepted.accepted.attachment.session;
        const request: RequestCtx = Object.freeze({
          tenantId: options.tenantId,
          me,
          requestId: invocationId,
        });
        const minted = mintQueryScope(request, queryRefresh.pins, session);
        if (!minted.ok) {
          return {
            ok: false,
            handlerReject: {
              code: minted.refusal.code,
              fault: minted.refusal.fault,
              repair: minted.refusal.repair,
            },
          };
        }
        const identity: QueryRefreshBindingIdentity = Object.freeze({
          sessionId: session.sessionId,
          sessionIncarnation: session.incarnation,
          userId: me?.id ?? null,
          userSessionId: assertedSessionOf(me),
          callerRoles: assertedRolesOf(me),
          releaseImageId: pinned.releaseImageId,
          activationId: queryRefresh.pins.activationId,
          query: Object.freeze({
            versionId: queryRefresh.versionId,
            encodedArguments: accepted.accepted.encodedArgs,
            scope: minted.scope,
          }),
          generation: assembly.producer.nextGeneration(),
        });
        return await invokeQuery(
          version,
          row,
          invocationId,
          accepted.accepted.contract,
          accepted.accepted.frozenArgs,
          assembly,
          attempt,
          identity,
          queryRefresh,
          authority.requestUrl,
          me,
        );
      }

      const execution = version.execution;
      drivenInvocationId = String(invocationId);
      drivingUsers.set(drivenInvocationId, driving);
      const acceptedByCoordinator = await execution.accept({
        invocationId,
        contract: accepted.accepted.contract,
        encodedArgs: accepted.accepted.encodedArgs,
        frozenArgs: accepted.accepted.frozenArgs,
        row,
        transport:
          authority === AMBIENT_AUTHORITY ? "operation" : (authority.transport ?? "operation"),
        me,
        ...(requester === undefined ? {} : { requester }),
        ...(authority === AMBIENT_AUTHORITY || authority.requestUrl === undefined
          ? {}
          : { requestUrl: authority.requestUrl }),
      });
      if (!acceptedByCoordinator.ok) {
        // A refused acceptance recorded nothing, so the caller gets no invocation id.
        if (acceptedByCoordinator.refusal !== undefined) {
          return handlerRejectResult(acceptedByCoordinator.refusal);
        }
        return {
          ok: false,
          invocationId,
          fault: acceptedByCoordinator.fault,
        };
      }
      acceptedInvocationId = invocationId;

      let driven = await execution.driveToTerminal(invocationId, acceptedByCoordinator.record);
      if (
        !driven.ok &&
        "reason" in driven &&
        driven.reason === "attempt-in-progress" &&
        correlation !== undefined
      ) {
        driven = { ok: true, outcome: await execution.observeTerminal(invocationId) };
      }
      if (!driven.ok) {
        if ("refusal" in driven && driven.refusal !== undefined) {
          return handlerRejectResult(driven.refusal, invocationId);
        }
        return {
          ok: false,
          invocationId,
          fault: driveFault(invocationId, driven),
        };
      }
      if ("reject" in driven.outcome) {
        return handlerRejectResult(driven.outcome.reject, invocationId);
      }
      if ("fault" in driven.outcome) {
        return {
          ok: false,
          invocationId,
          fault: driven.outcome.fault,
        };
      }
      return { ok: true, invocationId, outcome: driven.outcome };
    } catch (error) {
      if (isHandlerReject(error)) {
        return handlerRejectResult(error, acceptedInvocationId);
      }
      return acceptedInvocationId === undefined
        ? preAcceptFault()
        : {
            ok: false,
            invocationId: acceptedInvocationId,
            fault: systemFault4723({
              phase: "attempt",
              invocationId: acceptedInvocationId,
            }),
          };
    } finally {
      if (ownsPin) pinned?.release();
      // A later same-token request may already drive this invocation under its own entry.
      if (drivenInvocationId !== undefined && drivingUsers.get(drivenInvocationId) === driving) {
        drivingUsers.delete(drivenInvocationId);
      }
    }
  }

  const runtime: AmbientServerOperationRuntime = {
    async invoke(requestBody, authority) {
      return invokeWithAuthority(requestBody, authority);
    },
    async invokeWithAmbientAuthority(requestBody) {
      return invokeWithAuthority(requestBody, AMBIENT_AUTHORITY);
    },
    async resolveCorrelation(requestBody, authority) {
      return invokeWithAuthority(requestBody, authority, true);
    },
    async terminalOf(invocationId) {
      const terminal = (await options.journal.get(invocationId))?.terminal;
      if (terminal === undefined) return undefined;
      const code =
        "fault" in terminal
          ? terminal.fault.code
          : "reject" in terminal
            ? terminal.reject.code
            : undefined;
      return Object.freeze({ kind: terminal.kind, ...(code === undefined ? {} : { code }) });
    },
  };

  return Object.freeze(runtime);
}

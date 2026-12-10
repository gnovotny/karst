export type {
  QueryBinding,
  QuerySelectResult,
  QuerySelection,
  QueryStateListener,
} from "./binding";
export type {
  ActiveQuerySnapshotCapture,
  AuthoritativeDelta,
  AuthoritativeSnapshot,
  DeferredQueryFeature,
  QueryContract,
  QueryDisconnect,
  QueryProducerClose,
  QueryProducerEvent,
  QueryProducerPort,
  QueryProducerRequest,
  QueryProducerSink,
  QueryProducerSubscription,
  QuerySnapshotOffer,
  QuerySnapshotOfferResult,
  QuerySnapshotTarget,
  QueryTerminalFailure,
} from "./contracts";
export { DEFERRED_QUERY_FEATURES } from "./contracts";
export type {
  QueryFailure,
  QueryFaultPhase,
  QueryRepairParam,
  QueryRepairParams,
  QuerySystemCode,
  SanitizedQueryFault,
} from "./failure";
export type { QueryCommitFrontier } from "./commit-frontier";
export {
  MSG_KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN,
  MSG_KST_QUERY_PRODUCER_INVARIANT_BROKEN,
  KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN,
  KST_QUERY_PRODUCER_INVARIANT_BROKEN,
  // The canonical KST_LIVE_QUERY_RUNTIME_INVARIANT_BROKEN minter. Exported so a consumer emits the code through
  // the constructor that owns its phase vocabulary rather than assembling the
  // shape inline — which is the drift this export exists to prevent.
  occurrenceFault,
  producerCauseFault,
  producerFault,
} from "./failure";
export type { QueryScopeId, QuerySubscriberIdentity, QueryVersionId } from "./identity";
export { queryVersionId } from "./identity";
export { QUERY_WIRE_MAX_ARGUMENT_BYTES } from "./limits";
export {
  createQueryResponseMetadataV3,
  queryResponseValueDigest,
  validateQueryResponseMetadataV3,
  type QueryResponseMetadataV3,
  type QueryResponseMetadataInput,
} from "./response-metadata";
export {
  QUERY_COVERAGE_HEADER,
  QUERY_COVERAGE_REVISION,
  INVOCATION_COVERAGE_MAX_BYTES,
  encodeQueryCoverageRequest,
  decodeQueryCoverageRequest,
  validateInvocationCoverage,
  type QueryCoverageRequestV1,
  type QueryCoverageRequestResult,
  type QueryCoverageRequestRefusal,
  type InvocationCoverageV1,
  type InvocationCoverageRowV1,
  type InvocationCoverageResult,
  type InvocationCoverageRefusal,
} from "./coverage";
export {
  ACTIVE_QUERY_KEYS_HEADER,
  ACTIVE_QUERY_KEYS_MAX_HEADER_BYTES,
  ACTIVE_QUERY_KEYS_MAX_ROWS,
  ACTIVE_QUERY_KEYS_REVISION,
  decodeActiveQueryKeyRequest,
  encodeActiveQueryKeyRequest,
  type ActiveQueryKeyRequest,
  type ActiveQueryKeyRequestRefusalReason,
  type ActiveQueryKeyRequestResult,
  type ActiveQueryKeyRequestRow,
  type ActiveQueryRouteMatch,
  type DecodedActiveQueryKeyRequest,
  type DecodedActiveQueryKeyRequestRow,
} from "./active-key";
export type { OpenQueryBindingResult, QueryRuntime, QueryRuntimeOptions } from "./runtime";
export { createQueryRuntime } from "./runtime";
export type {
  FailedQueryState,
  PendingQueryState,
  QueryState,
  QueryStatus,
  ReadyQueryState,
  StaleQueryState,
  UnresolvedQueryState,
} from "./state";

export {
  admitChangeCursor,
  canonicalChangeFacts,
  changeCursor,
  changeFactGroup,
  changeFloor,
  cursorReaches,
  MAX_CHANGE_FACT_SCOPE_LENGTH,
  MAX_CHANGE_FACTS_PER_TRANSACTION,
  MAX_CHANGE_CURSOR_POSITION_LENGTH,
  MAX_CHANGE_STREAM_ID_LENGTH,
  PROJECT_SHAPE_SCOPE,
  shapeScopeTable,
  tableShapeScope,
} from "./change-stream";
export type {
  ChangeCursor,
  ChangeFact,
  ChangeFactGroup,
  ChangeFactInput,
  ChangeFloor,
  ChangeRead,
  ChangeStreamReader,
  FullSnapshotChangeRead,
  IncrementalChangeRead,
} from "./change-stream";
export { normalizeLsn } from "./lsn";

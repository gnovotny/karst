/** @karst/client-runtime — style revision ids, transports and invocation. */
export const PACKAGE_NAME = "@karst/client-runtime";
export * from "./managed-resources.js";
export type { StyleRevisionId } from "./style-revision";
export { asStyleRevisionId } from "./style-revision";

export {
  createHttpInvocationTransport,
  createInvocationTransportPort,
} from "./invocation-transport";
export type {
  InvocationFetch,
  InvocationAcceptance,
  InvocationRefusal,
  InvocationSettlement,
  InvocationTransportPort,
  SolidServerFunctionClientAdapter,
  SolidServerFunctionClientContext,
  SolidServerFunctionMetadata,
  SolidServerFunctionResponseContext,
} from "./invocation-transport";
export { createHttpQueryRefreshTransport } from "./query-transport";
export type {
  QueryRefreshFetch,
  QueryRefreshEvent,
  QueryRefreshRequest,
  QueryRefreshSink,
} from "./query-transport";
export { createQueryOccurrence } from "./query-occurrence";
export type {
  CreateQueryOccurrenceOptions,
  CreateQueryOccurrenceResult,
  QueryOccurrence,
  QueryOccurrenceResourcePort,
  QueryOccurrenceRuntimePort,
} from "./query-occurrence";
export {
  settleSingleFlightSubmission,
  singleFlightSettlementFault,
} from "./single-flight-settlement";
export type {
  SettleSingleFlightSubmissionInput,
  SingleFlightCommittedSnapshot,
  SingleFlightSettlementFault,
  SingleFlightSubmissionSettlementResult,
} from "./single-flight-settlement";
export type {
  QueryCommitFrontier,
  QueryContract,
  QueryScopeId,
  QuerySelection,
  QueryState,
} from "@karst/server-operation/query";
export { InvocationRuntime } from "./invocation-runtime";
export type {
  InvocationDiagnostic,
  InvocationHandle,
  InvocationRuntimeOptions,
  InvocationRuntimeOwner,
  SubmissionFailureEvent,
  SubmissionFailureNotice,
  SubmissionSuccessorQuarantineEvent,
  SubmissionSuccessorHandle,
  SubmissionSuccessorInput,
} from "./invocation-runtime";
export { projectInvocation } from "./invocation-projection";
export {
  isInstanceKeyPrefix,
  SubmissionLedger,
  SUBMISSION_LEDGER_LIMITS,
} from "./submission-ledger";
export type {
  CreateSubmissionInput,
  CreateSubmissionResult,
  SubmissionBoundDiagnostic,
  SubmissionId,
  SubmissionLatestState,
  SubmissionLostResponseDiagnostic,
  SubmissionRecord,
  SubmissionSelection,
  SubmissionTransportDiagnostic,
} from "./submission-ledger";
export type { InvocationProjectionRuntime, ProjectInvocationInput } from "./invocation-projection";

export { instanceScopedId, type InstanceKey } from "./instance-key";

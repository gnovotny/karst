/**
 * @karst/server-operation — shared foundation for typed server operations
 * Public consumer-safe surface.
 *
 * Privileged mint/inspect lives on `./host`. Test suites live on `./testing`.
 * The query lifecycle lives on `./query`.
 */

export const PACKAGE_NAME = "@karst/server-operation";

export { createTransportQuery, revalidateSelectionMatcher } from "./native-query";
export {
  handlerRejectDiagnostic,
  isTypedHandlerRejectCode,
  MSG_DATA_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  MSG_ENVIRONMENT_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  MSG_PROGRAM_KST_PREVIEW_BLOCKS_DATA_ACCESS,
  MSG_KST_PREVIEW_BLOCKS_UPLOAD_GRANT,
  PARTIAL_PREVIEW_HEADER,
  REQUESTER_HEADER,
  serverFuelExhaustedDiagnostic,
  STORAGE_GRANT_REFUSAL_REASONS,
  type StorageGrantRefusalReason,
} from "./handler-reject-diagnostic";
export type { TypedHandlerRejectDiagnostic } from "./handler-reject-diagnostic";

// ── contracts & opaque refs (types + predicate only; mint/inspect → ./host) ─
export type {
  CallableContractValidation,
  ServerCallableAuthorizationContract,
  ServerCallableContract,
  ServerCallableEffectsContract,
  ServerCallableExecutionContract,
  ServerCallablePinsContract,
  ServerFunctionRef,
  ServerFunctionRefMeta,
  TransportTupleContract,
  TransportValueContract,
} from "./contracts";
export { isServerFunctionRef, validateCallableContract } from "./contracts";

// ── transport walk (sole structural authority) ───────────────────────
export type {
  TransportWalkOptions,
  TransportWalkRefuseReason,
  TransportWalkResult,
} from "./transport-walk";
export { walkReasonToValidationReason, walkTransportValue } from "./transport-walk";

// ── transport validation & freeze ─────────────────────────────────────────
export type { StructuralCopyErrorCode, TransportValidationResult } from "./transport-value";
export {
  StructuralCopyCycleError,
  StructuralCopyError,
  deepFreezeTransport,
  structuralCopyAndFreeze,
  validateAndFreeze,
  validateTransportTuple,
  transportTupleArityRefuses,
  MAX_TRANSPORT_ARGUMENTS,
  validateTransportValue,
} from "./transport-value";

// ── canonical codec ───────────────────────────────────────────────────────
export type {
  CodecResult,
  DecodeResult,
  OperationRedirect,
  OperationResponseDecodeResult,
  OperationResponseMetadata,
  TransportJsonResult,
} from "./canonical-codec";
export {
  CODEC_DOMAIN_TUPLE,
  CODEC_DOMAIN_UNIT,
  CODEC_DOMAIN_VALUE,
  ENCODED_UNIT_RESULT,
  REDIRECT_RESULT_HEADER,
  REVALIDATE_SELECTION_INVALID_CHAR,
  REVALIDATE_SELECTION_LIMIT,
  UNIT_RESULT_HEADER,
  TRANSPORT_CODEC_HEADER,
  TRANSPORT_CODEC_REVISION,
  admittedRedirect,
  decodeOperationResponse,
  decodeOperationResult,
  decodeTransportTuple,
  decodeTransportJson,
  decodeTransportTupleJson,
  decodeTransportValue,
  encodeOperationResponse,
  encodeOperationResult,
  encodeTransportTuple,
  encodeTransportJson,
  encodeTransportTupleJson,
  encodeTransportValue,
  encodeValidatedTuple,
  encodeValidatedValue,
} from "./canonical-codec";

// ── identity (types + catalog key only; mint → ./host) ──────────────────────
export type { CallableIdentity, InvocationId } from "./identity";
export { callableIdentityKey } from "./identity";

// ── invocation state ────────────────────────────────────────────────────────
export type {
  InvocationState,
  InvocationStateListener,
  InvocationStatus,
  SettleRefusal,
} from "./invocation-state";
export { InvocationOccurrence } from "./invocation-state";

// ── failure projection (host constructors/sanitizers → ./host) ──────────────
export type {
  DurableFaultPhase,
  SanitizedFault,
  SanitizedFaultPhase,
  ServerOperationSystemCode,
  ValidationFailure,
} from "./failure";
export {
  isUncodedHandlerFailure,
  MSG_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  MSG_HANDLER_KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  MSG_KST_SERVER_TRANSPORT_UNAVAILABLE,
  uncodedHandlerFailure,
  MSG_KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
  SYSTEM_FAULT_CODES,
  KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN,
  KST_SERVER_TRANSPORT_UNAVAILABLE,
  KST_IMMEDIATE_FUNCTION_OUTCOME_UNKNOWN,
  isValidationFailure,
} from "./failure";

export { validateResultValue } from "./result-value";
export type { ResultValueIssue, ResultValueValidation } from "./result-value";

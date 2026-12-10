/**
 * `@karst/nf-interpreter/shared-instance`: the host-input types of a relaxed instance.
 * Instantiation is `instantiateSharedInterpreter` over a host-composed
 * `QualifiedSharedNfExecution`. Browser-safe.
 */
export type {
  InterpreterActivation,
  CrossHostAbortDiagnostic,
  CrossHostAbortReason,
} from "./shared-runtime";
export { crossHostAbort } from "./shared-runtime";

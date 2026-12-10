/**
 * Test-only surface for `@karst/server-operation` (`./testing` export).
 * Nothing test-only is re-exported from the public `.` barrel.
 */

export {
  runJournalContractSuite,
  type JournalContractOptions,
  type JournalFactory,
  type JournalTransactionProbe,
} from "./journal-contract";

export {
  buildInvocationRecoveryCandidate,
  type RecoveryFixture,
  type RecoveryResult,
} from "./execution-model";

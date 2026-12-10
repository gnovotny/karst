/**
 * `@karst/nf-interpreter/shared-test-controls`: test-only. Shared instantiation with the probe's
 * negative controls (`staticReactiveReads`, `recodeHostThrows`), which must make
 * native/interpreted parity fail. Only test files may import this subpath.
 */
import type { RelaxedControls } from "../evaluator/relaxed";
import type { RelaxedInterpreterInstance } from "../evaluator/instance-runtime";

import { instantiateSharedExecution, type SharedActivation } from "./shared-runtime";
import type { QualifiedSharedNfExecution } from "./host-qualification";

export function instantiateSharedInterpreterWithControls(
  execution: QualifiedSharedNfExecution,
  activation: SharedActivation,
  controls: RelaxedControls,
): RelaxedInterpreterInstance {
  return instantiateSharedExecution(execution, activation, controls);
}

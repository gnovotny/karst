/**
 * `karst start`'s service. The boundary mode selects which side this thread loads: `worker` mode,
 * the default, loads serving's composition only (`serving-thread.ts`), and its Worker loads authoring's
 * (`authoring-worker.ts`); `direct` and `loopback` load both here (`native-project-service.ts`).
 */
import { boundaryModeOfEnvironmentV1 } from "./boundary-mode.js";
import type {
  NodeProjectServiceDependencies,
  RunningNodeProjectService,
  StartNodeProjectServiceInput,
} from "./native-project-service.js";
import type { ValidatedProjectRoot } from "./project-root.js";

export type {
  InstalledLibrarySwapInputV1,
  InstalledLibrarySwapResultV1,
  NodeProjectServiceDependencies,
  ProjectLifecycleSupervisorV1,
  RunningNodeProjectService,
  StartNodeProjectServiceInput,
} from "./native-project-service.js";

/** Sole production composition root for `karst start`. */
export async function startNodeProjectService(
  project: ValidatedProjectRoot,
  input: StartNodeProjectServiceInput = {},
  dependencies: NodeProjectServiceDependencies = {},
): Promise<RunningNodeProjectService> {
  const boundaryMode = dependencies.boundaryMode ?? boundaryModeOfEnvironmentV1();
  if (boundaryMode === "worker") {
    const { startServingThread } = await import("./serving-thread.js");
    return startServingThread(project, input, dependencies);
  }
  const { startNativeProjectService } = await import("./native-project-service.js");
  return startNativeProjectService(project, input, { ...dependencies, boundaryMode });
}

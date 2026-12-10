import { join } from "node:path";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import {
  errorDetail,
  isProjectBoundaryDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import { mutationLeaseHostFailed, projectHostFailed } from "./diagnostics.js";
import {
  acquireProjectMutationLease,
  nodeProjectMutationLeaseDependencies,
  verifyProjectMutationLease,
  type ProjectMutationLease,
  type ProjectMutationLeaseDependencies,
} from "./mutation-lease.js";
import {
  validateProjectRoot,
  type ProjectRootFileSystem,
  type ValidatedProjectRoot,
} from "./project-root.js";
import {
  authoredSourceMapsForConfiguration,
  autoRepairForConfiguration,
  previewImpactForConfiguration,
  autoReprintForConfiguration,
  defaultExecutorForConfiguration,
  DEFAULT_KARST_PARTIAL_COMPONENT_PREVIEWS,
  interpreterProfileForConfiguration,
  instructionSelectionForConfiguration,
  nativeFilesystemForConfiguration,
  previewsForConfiguration,
  removedDataForConfiguration,
  ssrForConfiguration,
} from "./definition.js";
import { nodeProjectRootFileSystem } from "./node-adapters.js";
import { projectIpcPaths } from "./project-ipc-paths.js";

export interface StartProjectServiceInput {
  readonly project: ValidatedProjectRoot;
  /**
   * A lease the caller acquired for this root, so the work it did before the open ran leased. The
   * service owns it from `start` on, and releases it as if it had acquired it.
   */
  readonly lease?: ProjectMutationLease;
}

/** A rejected close has not proved quiescence and may be retried. */
export interface MutableProjectState {
  close(): Promise<void>;
}

/**
 * Staged mutable-state open. Construction is pure; `open` owns all mutation and
 * `rollback` quiesces every partial resource created by a failed `open`.
 */
export interface MutableProjectStateOpening {
  open(): Promise<MutableProjectState>;
  rollback(): Promise<void>;
}

export interface ProjectServiceDependencies {
  readonly createMutableStateOpening: (
    project: ValidatedProjectRoot,
    lease: ProjectMutationLease,
  ) => MutableProjectStateOpening;
  /** Low-level lease ports only; acquisition remains owned by this service. */
  readonly mutationLease?: ProjectMutationLeaseDependencies;
  /** Acquired installed authority selects the sandbox lease for this service lifetime. */
  readonly browserProfile?: BrowserRuntimeProfile;
  /** Read-only root adapter used to revalidate structurally supplied input. */
  readonly projectRootFileSystem?: ProjectRootFileSystem;
}

export interface ProjectService {
  start(input: StartProjectServiceInput): Promise<RunningProjectService>;
}

export interface RunningProjectService {
  readonly project: ValidatedProjectRoot;
  readonly mutationSocketPath: string;
  readonly controlSocketPath: string;
  readonly agentSocketPath: string;
  /**
   * Quiesces mutable state, then releases the lease. A state-close rejection is
   * retryable and retains the lease; a lease-close rejection is terminal.
   */
  close(): Promise<void>;
}

function endpointPaths(
  project: ValidatedProjectRoot,
  browserProfile?: BrowserRuntimeProfile,
): {
  readonly mutationSocketPath: string;
  readonly controlSocketPath: string;
  readonly agentSocketPath: string;
} {
  return Object.freeze({
    mutationSocketPath: projectIpcPaths(project, browserProfile).mutationSocketPath,
    controlSocketPath: project.controlSocketPath,
    agentSocketPath: join(project.socketsDirectory, "agent.sock"),
  });
}

function sameValidatedRoot(left: ValidatedProjectRoot, right: ValidatedProjectRoot): boolean {
  return (
    left.root === right.root &&
    left.karstDirectory === right.karstDirectory &&
    left.configurationPath === right.configurationPath &&
    left.socketsDirectory === right.socketsDirectory &&
    left.controlSocketPath === right.controlSocketPath &&
    left.configuration.data.database.kind === right.configuration.data.database.kind &&
    removedDataForConfiguration(left.configuration) ===
      removedDataForConfiguration(right.configuration) &&
    left.configuration.style.nfCandidateDiscovery ===
      right.configuration.style.nfCandidateDiscovery &&
    defaultExecutorForConfiguration(left.configuration).client ===
      defaultExecutorForConfiguration(right.configuration).client &&
    defaultExecutorForConfiguration(left.configuration).server ===
      defaultExecutorForConfiguration(right.configuration).server &&
    interpreterProfileForConfiguration(left.configuration) ===
      interpreterProfileForConfiguration(right.configuration) &&
    previewsForConfiguration(left.configuration) ===
      previewsForConfiguration(right.configuration) &&
    (left.configuration.execution?.partialComponentPreviews ??
      DEFAULT_KARST_PARTIAL_COMPONENT_PREVIEWS) ===
      (right.configuration.execution?.partialComponentPreviews ??
        DEFAULT_KARST_PARTIAL_COMPONENT_PREVIEWS) &&
    ssrForConfiguration(left.configuration) === ssrForConfiguration(right.configuration) &&
    authoredSourceMapsForConfiguration(left.configuration) ===
      authoredSourceMapsForConfiguration(right.configuration) &&
    autoRepairForConfiguration(left.configuration) ===
      autoRepairForConfiguration(right.configuration) &&
    autoReprintForConfiguration(left.configuration) ===
      autoReprintForConfiguration(right.configuration) &&
    previewImpactForConfiguration(left.configuration) ===
      previewImpactForConfiguration(right.configuration) &&
    nativeFilesystemForConfiguration(left.configuration) ===
      nativeFilesystemForConfiguration(right.configuration) &&
    instructionSelectionForConfiguration(left.configuration).join("+") ===
      instructionSelectionForConfiguration(right.configuration).join("+") &&
    left.configuration.agent.protocols.length === right.configuration.agent.protocols.length &&
    left.configuration.agent.protocols.every(
      (id, index) => id === right.configuration.agent.protocols[index],
    )
  );
}

function boundaryFailure(path: string, phase: string, error: unknown): Error {
  if (isProjectBoundaryDiagnosticError(error)) return error;
  return projectHostFailed(path, "session-state-failed", `${phase}: ${errorDetail(error)}`, error);
}

function cleanupFailure(
  path: string,
  primary: unknown,
  secondary: unknown,
  message: string,
): Error {
  const causes = new AggregateError([primary, secondary], message, { cause: primary });
  return projectHostFailed(path, "session-state-failed", errorDetail(causes), causes);
}

async function closeLeaseAfterFailure(
  lease: ProjectMutationLease,
  primary: unknown,
  message: string,
): Promise<never> {
  try {
    await lease.close();
  } catch (secondary) {
    throw cleanupFailure(lease.socketPath, primary, secondary, message);
  }
  throw primary;
}

function runningService(
  project: ValidatedProjectRoot,
  paths: ReturnType<typeof endpointPaths>,
  mutableState: MutableProjectState,
  lease: ProjectMutationLease,
): RunningProjectService {
  let stateClosed = false;
  let closePromise: Promise<void> | undefined;

  const close = (): Promise<void> => {
    closePromise ??= (async () => {
      if (!stateClosed) {
        try {
          await mutableState.close();
          stateClosed = true;
        } catch (error) {
          closePromise = undefined;
          throw boundaryFailure(project.karstDirectory, "mutable state close failed", error);
        }
      }
      try {
        await lease.close();
      } catch (error) {
        throw boundaryFailure(lease.socketPath, "mutation lease close failed", error);
      }
    })();
    return closePromise;
  };

  return Object.freeze({ project, ...paths, close });
}

async function startProjectService(
  input: StartProjectServiceInput,
  dependencies: ProjectServiceDependencies,
): Promise<RunningProjectService> {
  const rootFileSystem = dependencies.projectRootFileSystem ?? nodeProjectRootFileSystem;
  const supplied = input.project;
  let project: ValidatedProjectRoot;
  try {
    project = await validateProjectRoot(supplied.root, rootFileSystem, dependencies.browserProfile);
    if (!sameValidatedRoot(supplied, project)) {
      throw projectHostFailed(
        supplied.root,
        "root-canonicalization-failed",
        "supplied validated project root does not match exact revalidation",
      );
    }
  } catch (error) {
    if (input.lease === undefined) throw error;
    return closeLeaseAfterFailure(
      input.lease,
      error,
      "project root validation and lease cleanup both failed",
    );
  }

  const paths = endpointPaths(project, dependencies.browserProfile);
  const leaseDependencies = dependencies.mutationLease ?? nodeProjectMutationLeaseDependencies;
  const lease =
    input.lease ??
    (await acquireProjectMutationLease(project, leaseDependencies, dependencies.browserProfile));
  try {
    await verifyProjectMutationLease(project, lease, leaseDependencies);
  } catch (error) {
    const failure = boundaryFailure(
      project.karstDirectory,
      "mutation lease verification failed",
      error,
    );
    return closeLeaseAfterFailure(
      lease,
      failure,
      "project mutation lease verification and cleanup both failed",
    );
  }

  let opening: MutableProjectStateOpening;
  try {
    opening = dependencies.createMutableStateOpening(project, lease);
  } catch (error) {
    const failure = boundaryFailure(
      project.karstDirectory,
      "mutable-state opening construction failed",
      error,
    );
    return closeLeaseAfterFailure(
      lease,
      failure,
      "mutable-state opening construction and lease cleanup both failed",
    );
  }

  let mutableState: MutableProjectState;
  try {
    mutableState = await opening.open();
  } catch (openError) {
    const failure = boundaryFailure(project.karstDirectory, "mutable state open failed", openError);
    try {
      await opening.rollback();
    } catch (rollbackError) {
      // Partial state is not proven quiescent. Keep the lease live; process exit
      // remains the final forced release boundary.
      throw cleanupFailure(
        project.karstDirectory,
        failure,
        rollbackError,
        "mutable project state open and rollback both failed; mutation lease retained",
      );
    }
    return closeLeaseAfterFailure(
      lease,
      failure,
      "mutable-state open and mutation-lease cleanup both failed",
    );
  }

  if (lease.root !== project.root || lease.socketPath !== paths.mutationSocketPath) {
    const mismatch = mutationLeaseHostFailed(
      paths.mutationSocketPath,
      "publication-mismatch",
      "acquired mutation lease does not match the validated project root",
    );
    try {
      await mutableState.close();
    } catch (stateError) {
      throw cleanupFailure(
        project.karstDirectory,
        mismatch,
        stateError,
        "lease mismatch and mutable-state cleanup both failed",
      );
    }
    return closeLeaseAfterFailure(lease, mismatch, "lease mismatch and cleanup both failed");
  }

  return runningService(project, paths, mutableState, lease);
}

export function createProjectService(dependencies: ProjectServiceDependencies): ProjectService {
  return Object.freeze({
    start(input: StartProjectServiceInput): Promise<RunningProjectService> {
      return startProjectService(input, dependencies);
    },
  });
}

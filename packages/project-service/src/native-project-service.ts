import { realpathSync } from "node:fs";
import { AcceptedProjectHistoryRecoveryError } from "@karst/authoring/accepted-project-history";
import { parseKarstVerification, type KarstVerification } from "./verification.js";
import {
  BrowserRuntimeProfileError,
  readValidatedBrowserRuntimeProfile,
} from "@karst/os/browser-profile";
import type { WorkerFactory } from "@karst/os";
import { decodeUiArtifactV1 } from "@karst/atlas";
import {
  acceptedServerArtifactPieceSource,
  decodeAcceptedServerArtifact,
} from "@karst/app-host/publication";
import { acquireClientTransformPool } from "./client-transform-pool.js";
import { serviceIdle } from "./service-idle.js";
import {
  errorDetail,
  isProjectBoundaryDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import { projectHostFailed, karstConfigurationInvalid } from "./diagnostics.js";
import { nativeFilesystemForConfiguration, ssrForConfiguration } from "./definition.js";
import { createProjectService, type RunningProjectService } from "./project-service.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import {
  openProjectServiceHistory,
  type OpenedProjectServiceHistory,
} from "./session-composition.js";
import {
  createProjectRuntimeOpening,
  type ProjectAuthStartOutput,
  type ProjectRuntimeDependencies,
  type ProjectRuntimeState,
} from "./runtime.js";
import type { ProjectSessionAuthorities } from "./session-authorities.js";
import type { ProjectControlStatus } from "./control-protocol.js";
import type { ProjectActivityBus } from "./activity.js";
import type { ProjectLifecycleSupervisorV1 } from "./project-lifecycle-routes.js";
export type { ProjectLifecycleSupervisorV1 } from "./project-lifecycle-routes.js";
import type { ProjectAgentCompositionMaterialResolver } from "./agent-composition.js";
import { serviceProfileInputs } from "./service-profile-inputs.js";
import type { BoundaryModeV1, SameThreadBoundaryModeV1, ServingEndV1 } from "./boundary-mode.js";
import type { ProjectExportPortV1 } from "./source-export.js";
import { readRunningReleaseV1 } from "./running-release.js";
import { diskFileStore } from "@karst/dependencies/files-node";
import {
  readProjectDependencies,
  readProjectDependenciesOf,
  startDependencyReader,
  runningReleaseDependencies,
  type RunningReleaseDependencies,
  type ProjectDependencies,
} from "./project-dependencies.js";
import {
  installAcceptedDependencyFiles,
  runDependencyManager,
  type DependencyInstaller,
  type DependencyManagerRunner,
} from "./dependency-transaction.js";
import { dependencyContentIds } from "./dependency-files.js";
import { installedKarstRuntimeAuthority } from "./installed-runtime-authority.js";
import type { InstalledKarstRuntimeAuthority } from "./installed-runtime-authority.js";
import { loadFrozenProjectRuntimeInputs } from "./publication-frozen.js";
import {
  acquireProjectMutationLease,
  projectMutationLeaseReleasedAfter,
  type ProjectMutationLease,
} from "./mutation-lease.js";
import {
  browserRuntimeDependencyInstaller,
  browserRuntimeExportLockfile,
  prepareBrowserRuntimeDependencies,
} from "./dependency-browser-runtime.js";
import type { InstalledLibrarySwapInputV1, InstalledLibrarySwapResultV1 } from "./library-swap.js";
export type { InstalledLibrarySwapInputV1, InstalledLibrarySwapResultV1 } from "./library-swap.js";

export interface RunningNodeProjectService {
  readonly project: ValidatedProjectRoot;
  readonly mutationSocketPath: string;
  readonly controlSocketPath: string;
  readonly agentSocketPath: string;
  readonly browserUrl: string;
  /** Present with auth enabled. Status, control and activity never carry the admin link. */
  readonly auth?: ProjectAuthStartOutput;
  status(): Promise<ProjectControlStatus>;
  /**
   * Adopt rebuilt `karst/helm` and `karst/catalog` libraries from
   * `overlayRoot`, as one `library` revision. Swaps run one at a time; the overlay lasts until close.
   */
  swapInstalledLibraries(input: InstalledLibrarySwapInputV1): Promise<InstalledLibrarySwapResultV1>;
  close(): Promise<void>;
}

export interface NodeProjectServiceDependencies {
  readonly authorities?: ProjectSessionAuthorities;
  readonly deliveryFaults?: ProjectRuntimeDependencies["deliveryFaults"];
  readonly deliveryRetryBaseMs?: ProjectRuntimeDependencies["deliveryRetryBaseMs"];
  /** Test-only deterministic patch-coordinator fault injection. */
  readonly patchFaults?: ProjectRuntimeDependencies["patchFaults"];
  /** Test-only future-registry resolver for saved-configuration drift. */
  readonly configurationDriftMaterialResolver?: ProjectRuntimeDependencies["configurationDriftMaterialResolver"];
  /** Explicit experiment/test registry resolver; ordinary startup uses the production registry. */
  readonly agentCompositionMaterialResolver?: ProjectAgentCompositionMaterialResolver;
  /** Test-only source-tree override; production launches the packed adjacent child entry. */
  readonly serverHostChildEntryPath?: string;
  /** Test-only worker override; production launches the packed adjacent worker entry. */
  readonly pgliteWorkerEntryPath?: string;
  /** Test-only allowance for loading the source-tree child bundle under shared CI load. */
  readonly localProcessReadinessTimeoutMs?: number;
  /** Explicit source-tree dependency root; installed production uses the project root. */
  readonly installedAuthorityRoot?: string;
  /**
   * Test seam: the directory of the `karst` package the service runs. Production uses Node's
   * lookup of `karst` from the dependency root.
   */
  readonly installedRuntimePackageRoot?: string;
  /** A prepared source runtime's compiled library partition, for the dependency root it was prepared with. */
  readonly installedLibraryPartitionPath?: string;
  /** Test seam: the runtime authority's `libraryPartitionStore`, a module URL. */
  readonly installedLibraryPartitionStore?: string;
  /**
   * Source mode, when the project root is the dependency root (a project with its own packages):
   * `lockBytes` is the source runtime's authority lock, whose rows join the project's
   * (`readProjectDependencies` `sourceRuntimeLock`). Once the start holds the project's mutation
   * lease, so a start never re-points a running service's packages, it loads `linkModule` (a module
   * URL, so a `worker` mode Worker receives it as data) and calls its
   * `linkSourceRuntimePackages(projectRoot, authorityRoot)`, which links the authority's packages
   * into the project.
   */
  readonly sourceRuntime?: {
    readonly lockBytes: Uint8Array;
    readonly linkModule: string;
    readonly authorityRoot: string;
  };
  /**
   * Test seam; production reads the dependency files under the dependency root once at start.
   * Supplied `authorities` carry their own.
   */
  readonly projectDependencies?: ProjectDependencies;
  /** Source-tree Pi entry paths and test seams for Helm's Pi session. */
  readonly helmLaunch?: ProjectRuntimeDependencies["helmLaunch"];
  /**
   * `karst start`'s `karst eject --native` projection for the `export` method: the URL of a module
   * whose `projectExportPort` export is the port, loaded on first use on the thread that holds
   * history (a `worker` mode Worker takes data, not a function).
   */
  readonly exporterModule?: string;
  /** How serving and authoring reach each other; `KARST_BOUNDARY_MODE` when absent. */
  readonly boundaryMode?: BoundaryModeV1;
  /** Test-only source-tree override of the `worker` mode entry; releases start `authoring-worker.js`. */
  readonly authoringWorkerEntryPath?: string;
  /** Test-only: how long `worker` mode's `close()` waits for the Worker's close (30 s). */
  readonly authoringWorkerCloseDeadlineMs?: number;
  /** Internal: set by `authoring-worker.ts`, whose runtime reaches serving through it. */
  readonly servingEnd?: ServingEndV1;
  /**
   * Where client compile Babel work runs: a warm worker pool shared by every
   * service in this process (Node default), or the calling thread (browser default).
   * The first service to take the
   * pool fixes its options for the process; an in-process service started while another holds
   * the pool still compiles on that pool.
   */
  readonly clientTransform?: "worker" | "in-process";
  /** Creates the client transform workers; defaults to Node `worker_threads`. */
  readonly clientTransformWorkerFactory?: WorkerFactory;
  /**
   * Run dependency changes in the service: `karst start` sets it. Start
   * installs the dependency files as found, and the running service takes the `dependency_*`
   * operations, observed changes and dependency restores through its transaction. The project
   * root must be the dependency root: it excludes `authorities`, `projectDependencies` and another
   * `installedAuthorityRoot`. In the browser runtime the Karst installer runs them.
   */
  readonly observeDependencyChanges?:
    | boolean
    | Readonly<{
        quietMs?: number;
        auditMs?: number;
        /** Test seam for the manager runs; production runs the project's manager. */
        runManager?: DependencyManagerRunner;
        /** Test seam for registry maintainer names. */
        maintainers?: (name: string) => Promise<readonly string[]>;
        /** Test seam for the browser runtime installer's registry requests. */
        fetch?: typeof fetch;
      }>;
  /** Internal: the transaction options handed to the runtime. */
  readonly dependencyChanges?: ProjectRuntimeDependencies["dependencyChanges"];
}

export interface StartNodeProjectServiceInput {
  /** Invocation-only browser port; it is never written to Karst Configuration. */
  readonly browserPort?: number;
  /** Invocation-only browser bind address; omitted binds loopback. */
  readonly browserHost?: string;
  /** Caller-created bus, so startup and recovery events reach its subscribers. */
  readonly activity?: ProjectActivityBus;
  /**
   * The operator's terminal, for auth's console mail codes and error lines with auth enabled.
   * Never the activity log or a file. Defaults to standard error.
   */
  readonly writeTerminal?: (line: string) => void;
  /** `karst start`'s restart and reset; installs `/__karst/project/{restart,reset}`. */
  readonly lifecycle?: ProjectLifecycleSupervisorV1;
  /**
   * Settles once the caller has reported the start (`karst start`'s ready block): a fresh
   * opening's warm list waits for it, so it holds neither the report nor what the caller's first
   * reader asks. Absent, the list starts when the start returns.
   */
  readonly startReported?: Promise<void>;
}

function codedHostFailure(project: ValidatedProjectRoot, phase: string, error: unknown): Error {
  if (isProjectBoundaryDiagnosticError(error)) return error;
  return projectHostFailed(
    project.karstDirectory,
    "session-state-failed",
    `${phase}: ${errorDetail(error)}`,
    error,
  );
}

/** A retained server-owned root cannot run in a CSR document without a new admission. */
async function requireCompatibleSsrConfiguration(
  project: ValidatedProjectRoot,
  runtime: ProjectRuntimeState,
): Promise<void> {
  if (ssrForConfiguration(project.configuration) || runtime.session.kind !== "ready") return;
  const history = runtime.session.acceptedHistory;
  const status = await runtime.status();
  const selected = status.promotion.kind === "served" ? status.promotion : history.accepted();
  if (selected === null) return;
  const loaded = await history.loadAcceptedRevision(selected);
  // The start loaded the head already; a served historical revision loads here, and a held load
  // refuses with its coded diagnostics (KST_HISTORY_INTEGRITY_FAILED names a missing artifact).
  if (loaded.kind !== "loaded") throw new AcceptedProjectHistoryRecoveryError(loaded.diagnostics);
  const intent = loaded.material.deliveryIntent;
  if (intent === undefined) return;
  const artifact = loaded.material.sidecars.find(
    (row) => row.kind === "artifact" && row.id === intent.serverArtifactId,
  );
  if (artifact === undefined) throw new TypeError("selected revision has no server artifact");
  const server = decodeAcceptedServerArtifact(
    artifact.bytes,
    acceptedServerArtifactPieceSource(
      loaded.material.sidecars.filter((row) => row.kind === "artifact"),
    ),
  );
  if (
    server.uiArtifact === undefined ||
    decodeUiArtifactV1(server.uiArtifact).plan.entry.client !== null
  )
    return;
  throw karstConfigurationInvalid(
    project.configurationPath,
    "ssr-image-requires-bootstrap",
    "the selected accepted image requires an SSR bootstrap; restore delivery.ssr: true and restart. " +
      "Switching this image to CSR requires a newly admitted CSR revision; restart cannot rewrite accepted history.",
  );
}

/** The export port a module URL names, loaded on first use (`exporterModule`). */
function moduleExportPort(url: string): ProjectExportPortV1 {
  const port = async (): Promise<ProjectExportPortV1> =>
    ((await import(url)) as { readonly projectExportPort: ProjectExportPortV1 }).projectExportPort;
  return Object.freeze<ProjectExportPortV1>({
    export: async (input) => (await port()).export(input),
    availability: async () => (await port()).availability(),
  });
}

/**
 * The service on this thread (`direct` or `loopback`), or authoring's half in a `worker` mode
 * Worker (`servingEnd`); `startNodeProjectService` (`node-project-service.ts`) selects it.
 */
export async function startNativeProjectService(
  project: ValidatedProjectRoot,
  input: StartNodeProjectServiceInput = {},
  dependencies: NodeProjectServiceDependencies = {},
): Promise<RunningNodeProjectService> {
  const browserProfile = readValidatedBrowserRuntimeProfile();
  // The browser runtime opens history-sourced projects only: no browser writer needs a folder
  // observed, so no binding, snapshotter or capture timer runs under the profile.
  if (browserProfile !== undefined && nativeFilesystemForConfiguration(project.configuration))
    throw new BrowserRuntimeProfileError("folder-sourced");
  const verification = parseKarstVerification(process.env.KARST_VERIFY);
  if (
    dependencies.agentCompositionMaterialResolver !== undefined &&
    dependencies.configurationDriftMaterialResolver !== undefined &&
    dependencies.agentCompositionMaterialResolver !==
      dependencies.configurationDriftMaterialResolver
  ) {
    throw new TypeError(
      "startup and drift composition resolvers must be the same explicit authority",
    );
  }
  // The browser client transform runs in process; select the image profile
  // before selecting its in-process default. Node loads Babel while history recovers.
  const clientTransform =
    dependencies.clientTransform ?? (browserProfile === undefined ? "worker" : "in-process");
  const releaseClientTransform =
    clientTransform === "worker"
      ? acquireClientTransformPool(
          dependencies.clientTransformWorkerFactory === undefined
            ? {}
            : { workerFactory: dependencies.clientTransformWorkerFactory },
        )
      : async () => undefined;
  // One lease from the history open through the dependency install and the service open, so no
  // install or recovery write runs unleased and no other writer moves the head between them. The
  // service owns it once its start begins.
  const lease: ServiceLease = { lease: undefined, owned: false };
  let history: OpenedProjectServiceHistory | undefined;
  let running: RunningNodeProjectService;
  try {
    lease.lease = await acquireProjectMutationLease(project, undefined, browserProfile);
    if (dependencies.sourceRuntime !== undefined) {
      const { linkModule, authorityRoot } = dependencies.sourceRuntime;
      const linker = (await import(linkModule)) as {
        readonly linkSourceRuntimePackages: (root: string, authority: string) => Promise<unknown>;
      };
      await linker.linkSourceRuntimePackages(project.root, authorityRoot);
    }
    // The service's own history, opened and recovered once: the start loads the head from it and
    // installs its dependency files, then the session opening takes it with that material retained.
    history = await openProjectServiceHistory(project, { browserProfile });
    // The running release, read and digested once per start; every later step takes this value.
    const release = runningReleaseDependencies(readRunningReleaseV1());
    running =
      dependencies.observeDependencyChanges !== undefined &&
      dependencies.observeDependencyChanges !== false
        ? await startObservingNodeProjectService(
            project,
            input,
            dependencies,
            verification,
            lease,
            history,
            release,
          )
        : await openNodeProjectService(
            project,
            input,
            dependencies,
            verification,
            lease,
            history,
            release,
          );
  } catch (error) {
    // Once the service owns the lease, its release closes the history first.
    if (!lease.owned) {
      try {
        await history?.close();
      } catch (closeError) {
        await releaseClientTransform();
        // The history is not proven closed, so the lease stays held; process exit releases it.
        throw projectHostFailed(
          project.karstDirectory,
          "session-state-failed",
          "project start and its accepted history close both failed; mutation lease retained",
          new AggregateError([error, closeError], "project start and history close both failed", {
            cause: error,
          }),
        );
      }
      await lease.lease?.close().catch(() => undefined);
    }
    await releaseClientTransform();
    throw error;
  }
  // Start an idle period now, so a service that is never edited still trims its startup memory.
  serviceIdle.busy()();
  return Object.freeze({
    ...running,
    async close() {
      try {
        await running.close();
      } finally {
        await releaseClientTransform();
      }
    },
  });
}

/** The start's mutation lease, and whether the project service owns it yet. */
interface ServiceLease {
  lease: ProjectMutationLease | undefined;
  owned: boolean;
}

function heldLease(lease: ServiceLease): ProjectMutationLease {
  if (lease.lease === undefined || lease.owned)
    throw new TypeError("the start's mutation lease is not held");
  return lease.lease;
}

/**
 * A service that runs dependency changes. Start installs the latest accepted
 * revision's dependency files, so the service opens on accepted state; a failed install refuses
 * the start (KST_DEPENDENCY_NOT_INSTALLED). Files on disk that differ (edited while the service was stopped) are kept
 * on disk, and the running service runs them as an observed change, with its approval and
 * write-back.
 */
async function startObservingNodeProjectService(
  project: ValidatedProjectRoot,
  input: StartNodeProjectServiceInput,
  dependencies: NodeProjectServiceDependencies,
  verification: KarstVerification,
  lease: ServiceLease,
  history: OpenedProjectServiceHistory,
  release: RunningReleaseDependencies | null,
): Promise<RunningNodeProjectService> {
  if (
    dependencies.authorities !== undefined ||
    dependencies.projectDependencies !== undefined ||
    dependencies.sourceRuntime !== undefined ||
    (dependencies.installedAuthorityRoot !== undefined &&
      realpathSync(dependencies.installedAuthorityRoot) !== realpathSync(project.root))
  ) {
    throw new TypeError("dependency observation needs the project root as its dependency root");
  }
  const options =
    typeof dependencies.observeDependencyChanges === "object"
      ? dependencies.observeDependencyChanges
      : {};
  const profile = readValidatedBrowserRuntimeProfile();
  let projectDependencies: ProjectDependencies;
  let installer: DependencyInstaller | undefined;
  // The start's dependency content ids, reused by the service's dependency transactions; the
  // history's derivation stands for the lockfile parse when files and release are unchanged.
  const contentIds = dependencyContentIds();
  const read = startDependencyReader(
    project.root,
    release,
    history.dependencyDerivations(),
    contentIds,
  );
  if (profile === undefined) {
    const files = await installAcceptedDependencyFiles({
      root: project.root,
      accepted: await history.loadHeadDependencyFiles(),
      runManager: options.runManager ?? runDependencyManager,
      check: read,
    });
    projectDependencies = await read(files);
  } else {
    // The browser runtime recovers its accepted files and installs them before the service opens.
    const installed = await prepareBrowserRuntimeDependencies(
      project,
      () => history.loadHeadDependencyFiles(),
      profile,
      options.fetch,
      release,
    );
    projectDependencies = await read(installed!);
    installer = browserRuntimeDependencyInstaller({
      root: project.root,
      profile,
      release,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }
  return openNodeProjectService(
    project,
    input,
    {
      ...dependencies,
      projectDependencies,
      dependencyChanges: Object.freeze({
        ...(options.quietMs === undefined ? {} : { quietMs: options.quietMs }),
        ...(options.auditMs === undefined ? {} : { auditMs: options.auditMs }),
        // Only Karst writes browser runtime project files; the start's check covers earlier edits.
        ...(profile === undefined ? {} : { observeFiles: false }),
        ...(options.runManager === undefined ? {} : { runManager: options.runManager }),
        ...(installer === undefined ? {} : { installer }),
        ...(options.maintainers === undefined ? {} : { maintainers: options.maintainers }),
        contentIds,
      }),
    },
    verification,
    lease,
    history,
    release,
  );
}

async function openNodeProjectService(
  project: ValidatedProjectRoot,
  input: StartNodeProjectServiceInput,
  dependencies: NodeProjectServiceDependencies,
  verification: KarstVerification,
  lease: ServiceLease,
  history: OpenedProjectServiceHistory,
  release: RunningReleaseDependencies | null,
): Promise<RunningNodeProjectService> {
  const browserProfile = readValidatedBrowserRuntimeProfile();
  // `worker` mode's serving reads the same inputs (`serving-thread.ts`).
  const {
    composition: { material: agentCompositionMaterial, catalog: catalogServing },
    browserAdvertisedOrigin,
    browserPageOrigin,
  } = serviceProfileInputs(
    project,
    dependencies,
    browserProfile,
    dependencies.agentCompositionMaterialResolver,
  );
  // The dependency files, read once at start. The browser runtime first recovers and
  // installs them, answering the files it installed.
  const prepared =
    dependencies.authorities === undefined && dependencies.projectDependencies === undefined
      ? await prepareBrowserRuntimeDependencies(
          project,
          () => history.loadHeadDependencyFiles(),
          undefined,
          undefined,
          release,
        )
      : undefined;
  const derivations = history.dependencyDerivations();
  const projectDependencies: ProjectDependencies =
    dependencies.authorities?.projectDependencies ??
    dependencies.projectDependencies ??
    (prepared !== undefined && dependencies.installedAuthorityRoot === undefined
      ? await readProjectDependenciesOf(project.root, prepared.files, release, {
          contentIds: dependencyContentIds(prepared),
          ...(derivations === undefined ? { keepDerivation: true } : { derivations }),
        })
      : await readProjectDependencies({
          files: diskFileStore(),
          root: dependencies.installedAuthorityRoot ?? project.root,
          release,
          ...(dependencies.sourceRuntime === undefined
            ? {}
            : { sourceRuntimeLock: dependencies.sourceRuntime.lockBytes }),
          ...(derivations === undefined ? { keepDerivation: true } : { derivations }),
        }));
  const installedRuntime: InstalledKarstRuntimeAuthority = installedKarstRuntimeAuthority(
    projectDependencies,
    dependencies.installedRuntimePackageRoot,
    dependencies.installedLibraryPartitionPath,
    dependencies.installedLibraryPartitionStore,
  );
  await loadFrozenProjectRuntimeInputs(installedRuntime);
  let runtime: ProjectRuntimeState | undefined;
  // Every release path of the service closes the start's history and browser pool first (a no-op
  // once the session opening took them); a failed close keeps the lease.
  const serviceLease = projectMutationLeaseReleasedAfter(heldLease(lease), () => history.close());
  lease.owned = true;
  const service: RunningProjectService = await createProjectService({
    browserProfile,
    createMutableStateOpening: (root, lease) => {
      const opening = createProjectRuntimeOpening({
        verification,
        browserProfile,
        browserAdvertisedOrigin,
        browserPageOrigin,
        authorities: dependencies.authorities,
        installedAuthorityRoot: dependencies.installedAuthorityRoot,
        projectDependencies,
        openedHistory: history,
        dependencyChanges: dependencies.dependencyChanges,
        installedRuntimeAuthority: installedRuntime,
        solidCatalog: catalogServing.catalogSurface,
        browserPort: input.browserPort,
        browserHost: input.browserHost,
        writeTerminal: input.writeTerminal,
        activity: input.activity,
        serverHostChildEntryPath: dependencies.serverHostChildEntryPath,
        pgliteWorkerEntryPath: dependencies.pgliteWorkerEntryPath,
        localProcessReadinessTimeoutMs: dependencies.localProcessReadinessTimeoutMs,
        helmLaunch: dependencies.helmLaunch,
        exporter:
          dependencies.exporterModule === undefined
            ? undefined
            : moduleExportPort(dependencies.exporterModule),
        // The browser runtime has no package manager: its export resolves the lockfile in process.
        ...(browserProfile === undefined || dependencies.exporterModule === undefined
          ? {}
          : {
              exportLockfile: browserRuntimeExportLockfile({
                release,
                ...(typeof dependencies.observeDependencyChanges === "object" &&
                dependencies.observeDependencyChanges.fetch !== undefined
                  ? { fetch: dependencies.observeDependencyChanges.fetch }
                  : {}),
              }),
            }),
        // `startNodeProjectService` resolved the mode; `worker` reaches here only with `servingEnd`.
        ...(dependencies.servingEnd === undefined
          ? { boundaryMode: (dependencies.boundaryMode ?? "direct") as SameThreadBoundaryModeV1 }
          : { servingEnd: dependencies.servingEnd }),
        projectLifecycle: input.lifecycle,
        ...(input.startReported === undefined ? {} : { startReported: input.startReported }),
        deliveryFaults: dependencies.deliveryFaults,
        deliveryRetryBaseMs: dependencies.deliveryRetryBaseMs,
        patchFaults: dependencies.patchFaults,
        agentCompositionMaterial,
        configurationDriftMaterialResolver:
          dependencies.agentCompositionMaterialResolver ??
          dependencies.configurationDriftMaterialResolver,
      })(root, lease);
      return {
        async open() {
          runtime = (await opening.open()) as ProjectRuntimeState;
          await requireCompatibleSsrConfiguration(root, runtime);
          return runtime;
        },
        rollback: () => opening.rollback(),
      };
    },
  }).start({ project, lease: serviceLease });

  if (runtime === undefined) {
    await service.close().catch(() => undefined);
    throw projectHostFailed(
      project.karstDirectory,
      "session-state-failed",
      "project runtime did not publish mutable state",
    );
  }

  const running = runtime;
  return Object.freeze({
    project: service.project,
    mutationSocketPath: service.mutationSocketPath,
    controlSocketPath: service.controlSocketPath,
    agentSocketPath: service.agentSocketPath,
    browserUrl: running.browserUrl,
    ...(running.auth === undefined ? {} : { auth: running.auth }),
    status: () => running.status(),
    swapInstalledLibraries: (swap: InstalledLibrarySwapInputV1) =>
      running.swapInstalledLibraries(swap),
    async close() {
      try {
        await service.close();
      } catch (error) {
        throw codedHostFailure(service.project, "node project service close failed", error);
      }
    },
  });
}

import type { EntityStatement } from "@karst/nf-core";
import { projectDatabaseUnavailable } from "./project-history-diagnostics.js";
import { awaitProjectDelivery } from "./project-delivery-order.js";
import { constants } from "node:fs";
import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { workEnd, workStart, workTimedAsync } from "@karst/crypto/work";
import type { LaunchedProcess, ProcessIdentity, ProcessLauncher } from "@karst/os";
import {
  nodeOwnedDirectory,
  nodeProcessIdentity,
  nodeProcessLauncher,
  processStatStartTime,
} from "@karst/os/node";

import {
  parseProjectInstanceId,
  projectLifecycleFailure,
  type ProjectDatabaseCleanupLifecycleEvidenceV1,
  type ProjectDurableGateV1,
  type ProjectInstanceId,
  type ProjectLifecycleActiveV1,
  type ProjectLifecycleFailure,
  type ProjectLifecycleInspectResult,
  type ProjectLifecycleReconcileResult,
  type ProjectLifecycleStopResult,
  type ProjectLifecycleTransitionObserver,
} from "./project-lifecycle.js";
import {
  openOwnedDirectory,
  ownedFileIdentity,
  removeOwnedEntry,
  sameOwnedFile,
  type OwnedFileIdentity,
} from "@karst/app-host/owned-filesystem";
import {
  resolveProjectServiceShapeActivationRefs,
  type DatabasePort,
} from "@karst/app-host/project-database";

import {
  canonicalDigest,
  decodeAtomicEnvelope,
  FsAtomicEnvelopeStore,
  type AtomicEnvelopeCodec,
} from "./atomic-store.js";
import type { ProjectMutationLease, ProjectMutationLeaseDependencies } from "./mutation-lease.js";
import {
  nodeProjectMutationLeaseDependencies,
  verifyProjectMutationLease,
} from "./mutation-lease.js";
import {
  connectBorrowedPGlite,
  ownPGliteWorkerBinding,
  type PGliteWorkerBindingV1,
} from "./pglite-transport.js";
import {
  ownBorrowedPgliteBinding,
  type BorrowedPgliteBindingV1,
} from "./pglite-runtime-manifest.js";
import type {
  PGliteWorkerLaunchOwnerV1,
  PGliteWorkerReadyV1,
  PGliteWorkerStartupEnvelopeV1,
} from "./pglite-worker.js";
import { PGLITE_WORKER_CHANNELS } from "./pglite-worker-channels.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import { removePublishedUnixSocket } from "./unix-socket.js";
import {
  createProjectLocalProcessLifecycle,
  noExitObserved,
  type AcknowledgedShapeActivationV1,
  type FreshPgliteV1,
  type LocalProcessAdapterDependencies,
  type LocalProcessAdapterOptions,
  type ProjectLocalProcessLifecycle,
  type RuntimeSuccessorExecutionDispositionV1,
  type RuntimeSuccessorStateResetV1,
} from "./local-process-lifecycle.js";
import {
  publicationNeedsProjectDatabase,
  type ProjectPublicationReceipt,
} from "./publication-receipt.js";
import { PRODUCTION_HOST_PROCESS_TENANT_ID } from "./production-host-activation.js";
import {
  assessPublishedProjectShapeMisfits,
  assessPublishedProjectShapeRenames,
  assessPublishedProjectShapeTransition,
  NO_SHAPE_RENAMES,
  type ProjectShapeMisfitDatabaseAssessmentV1,
  type ProjectShapeRenameAssessmentV1,
  type ProjectShapeRenameInputV1,
  type ProjectShapeTransitionReadInputV1,
  type ProjectShapeTransitionDatabaseAssessmentV1,
} from "./project-shape-misfits.js";
import {
  NO_SHAPE_TRANSITION_READ,
  type AssessedShapeMisfit,
  type ShapeRename,
} from "@karst/app-host/shape-activation";
import { publishEditStage } from "./installed-measurement.js";
import type {
  BoundProjectPublication,
  ProjectPublicationActivationSelector,
} from "./publication-store.js";

const B3 = /^b3:[0-9a-f]{32}$/u;
const TOKEN = /^[0-9a-f]{32}$/u;
const PGLITE_INFRASTRUCTURE_RESOURCE_ID = "pglite-infrastructure:data-directory";

export interface PgliteInfrastructureLaunchV1 {
  readonly binding: PGliteWorkerBindingV1;
  readonly resourceManifestDigest: `b3:${string}`;
  readonly socketPath: string;
  readonly launchDirectory: string;
  readonly launchDirectoryIdentity: OwnedFileIdentity;
  readonly startupPath: string;
  readonly launchOwnerPath: string;
  readonly readinessPath: string;
}

export interface PgliteInfrastructureStateV1 {
  readonly revision: 1;
  readonly generation: number;
  readonly projectRoot: string;
  readonly projectInstanceId: ProjectInstanceId;
  readonly dataDirectory: Readonly<{
    readonly resourceId: typeof PGLITE_INFRASTRUCTURE_RESOURCE_ID;
    readonly path: string;
    readonly identity: OwnedFileIdentity;
  }>;
  readonly incarnation: number;
  readonly phase:
    | Readonly<{ readonly kind: "stopped" }>
    | Readonly<{
        readonly kind: "launching";
        readonly launch: PgliteInfrastructureLaunchV1;
        readonly owner?: PGliteWorkerLaunchOwnerV1;
      }>
    | Readonly<{
        readonly kind: "ready";
        readonly launch: PgliteInfrastructureLaunchV1;
        readonly owner: PGliteWorkerLaunchOwnerV1;
        readonly socketPublication: PGliteWorkerReadyV1["socketPublication"];
      }>;
}

export interface PgliteInfrastructureStore {
  readonly serializationKey: string;
  read(): Promise<PgliteInfrastructureStateV1 | null>;
  create(state: PgliteInfrastructureStateV1): Promise<"created" | "exists">;
  replace(state: PgliteInfrastructureStateV1): Promise<void>;
}

export interface PgliteInfrastructureLaunchInput {
  readonly childEntryPath: string;
  readonly projectRoot?: string;
  readonly startupPath: string;
}

export interface LaunchedPgliteInfrastructure {
  readonly child: LaunchedProcess;
  readonly gate: Writable;
  readonly lifeline: Writable;
  readonly readiness: Readable;
}

interface PgliteInfrastructureProcessIdentityV1 {
  readonly processId: number;
  readonly startTime: string;
  readonly executable: Readonly<{
    readonly path: string;
    readonly identity: OwnedFileIdentity;
  }>;
}

export interface PgliteInfrastructureDependencies {
  /** Starts the worker. Default: `launchPgliteWorker` over `processLauncher`. */
  readonly launch: (
    input: PgliteInfrastructureLaunchInput,
  ) => LaunchedPgliteInfrastructure | Promise<LaunchedPgliteInfrastructure>;
  /** Launches workers and signals a recovered worker this parent did not start. */
  readonly processLauncher: ProcessLauncher;
  readonly processIdentity: ProcessIdentity;
  readonly now: () => number;
  readonly sleep: (milliseconds: number) => Promise<void>;
  readonly checkpoint: (
    point: "launch-intent" | "launch-owner" | "gate-open" | "ready",
    state: PgliteInfrastructureStateV1,
  ) => void | Promise<void>;
}

export interface PgliteInfrastructureOptions {
  readonly project: ValidatedProjectRoot;
  readonly lease: ProjectMutationLease;
  readonly workerEntryPath?: string;
  readonly store?: PgliteInfrastructureStore;
  readonly dependencies?: Partial<PgliteInfrastructureDependencies>;
  readonly mutationLeaseDependencies?: ProjectMutationLeaseDependencies;
  readonly mintProjectInstanceId?: () => string;
  readonly mintToken?: () => string;
  readonly readinessTimeoutMs?: number;
  /**
   * Per-user directory of verified fresh-database templates (`pglite-data-template.ts`). Default:
   * `KARST_PGLITE_TEMPLATE_DIRECTORY` when set (tests set it per file), otherwise
   * `~/.local/share/karst/pglite-templates`, beside the local release cache. `null` lets PGlite
   * create every fresh database itself.
   */
  readonly dataTemplateDirectory?: string | null;
}

export type PgliteInfrastructureInspectResult =
  | Readonly<{ readonly status: "absent" }>
  | Readonly<{
      readonly status: "stopped" | "launching" | "ready" | "unavailable";
      readonly projectInstanceId: ProjectInstanceId;
      readonly dataDirectory: PgliteInfrastructureStateV1["dataDirectory"];
      readonly binding?: BorrowedPgliteBindingV1;
    }>;

/** Lifecycle-facing seam; a browser service process has a store-name owner instead of a Node data directory. */
export interface PgliteInfrastructurePort {
  inspect(): Promise<
    | Readonly<{ readonly status: "absent" }>
    | Readonly<{
        readonly status: "stopped" | "launching" | "ready" | "unavailable";
        readonly projectInstanceId: ProjectInstanceId;
        readonly binding?: BorrowedPgliteBindingV1;
      }>
  >;
  /** `onLaunching` receives a worker's binding once its launch is recorded, before it is ready. */
  ensure(
    onLaunching?: (binding: BorrowedPgliteBindingV1) => void,
  ): Promise<BorrowedPgliteBindingV1>;
  binding(): Promise<BorrowedPgliteBindingV1>;
  validateRetainedBinding(value: BorrowedPgliteBindingV1): Promise<void>;
  stop(): Promise<void>;
  withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T>;
  /** The ready worker's binding while that worker is running (see `PgliteInfrastructure`). */
  liveBinding?(): Promise<BorrowedPgliteBindingV1 | undefined>;
  forgetLive?(): void;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

function exactRecord(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
  at = "PGlite infrastructure record",
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const row = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  if (
    required.some((key) => !Object.hasOwn(row, key)) ||
    Object.keys(row).some((key) => !allowed.has(key))
  ) {
    throw new TypeError(`${at} keys are invalid`);
  }
  return row;
}

function ownString(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`${at} is invalid`);
  return value;
}

function ownIdentity(value: unknown, at: string): OwnedFileIdentity {
  const row = exactRecord(value, ["dev", "ino", "mode"], [], at);
  if (
    ![row.dev, row.ino, row.mode].every(
      (entry) => Number.isSafeInteger(entry) && (entry as number) >= 0,
    )
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({
    dev: row.dev as number,
    ino: row.ino as number,
    mode: row.mode as number,
  });
}

function ownProcessIdentity(value: unknown, at: string): PgliteInfrastructureProcessIdentityV1 {
  const row = exactRecord(value, ["processId", "startTime", "executable"], [], at);
  const executable = exactRecord(row.executable, ["path", "identity"], [], `${at}.executable`);
  if (
    !Number.isSafeInteger(row.processId) ||
    (row.processId as number) < 1 ||
    typeof row.startTime !== "string" ||
    !/^\d+$/u.test(row.startTime)
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({
    processId: row.processId as number,
    startTime: row.startTime,
    executable: Object.freeze({
      path: basename(ownString(executable.path, `${at}.executable.path`)),
      identity: ownIdentity(executable.identity, `${at}.executable.identity`),
    }),
  });
}

function ownLaunch(value: unknown): PgliteInfrastructureLaunchV1 {
  const row = exactRecord(
    value,
    [
      "binding",
      "resourceManifestDigest",
      "socketPath",
      "launchDirectory",
      "launchDirectoryIdentity",
      "startupPath",
      "launchOwnerPath",
      "readinessPath",
    ],
    [],
    "PGlite infrastructure launch",
  );
  const resourceManifestDigest = ownString(
    row.resourceManifestDigest,
    "PGlite resource manifest digest",
  );
  if (!B3.test(resourceManifestDigest)) {
    throw new TypeError("PGlite resource manifest digest is invalid");
  }
  return Object.freeze({
    binding: ownPGliteWorkerBinding(row.binding),
    resourceManifestDigest: resourceManifestDigest as `b3:${string}`,
    socketPath: ownString(row.socketPath, "PGlite worker socket path"),
    launchDirectory: ownString(row.launchDirectory, "PGlite worker launch directory"),
    launchDirectoryIdentity: ownIdentity(
      row.launchDirectoryIdentity,
      "PGlite worker launch directory identity",
    ),
    startupPath: ownString(row.startupPath, "PGlite worker startup path"),
    launchOwnerPath: ownString(row.launchOwnerPath, "PGlite worker launch owner path"),
    readinessPath: ownString(row.readinessPath, "PGlite worker readiness path"),
  });
}

function sameProcessIdentity(
  left: PgliteInfrastructureProcessIdentityV1,
  right: PgliteInfrastructureProcessIdentityV1,
): boolean {
  return (
    left.processId === right.processId &&
    left.startTime === right.startTime &&
    basename(left.executable.path) === basename(right.executable.path) &&
    sameOwnedFile(left.executable.identity, right.executable.identity)
  );
}

function samePGliteWorkerBinding(
  left: PGliteWorkerBindingV1,
  right: PGliteWorkerBindingV1,
): boolean {
  return (
    left.revision === right.revision &&
    left.projectInstanceId === right.projectInstanceId &&
    left.incarnation === right.incarnation &&
    left.token === right.token &&
    left.manifestDigest === right.manifestDigest
  );
}

function ownLaunchOwner(
  value: unknown,
  launch: PgliteInfrastructureLaunchV1,
): PGliteWorkerLaunchOwnerV1 {
  const row = exactRecord(
    value,
    ["revision", "kind", "binding", "processId", "startTime", "executable"],
    [],
    "PGlite worker launch owner",
  );
  const process = ownProcessIdentity(
    {
      processId: row.processId,
      startTime: row.startTime,
      executable: row.executable,
    },
    "PGlite worker launch owner identity",
  );
  if (
    row.revision !== 1 ||
    row.kind !== "pglite-worker-launch-owner" ||
    !samePGliteWorkerBinding(ownPGliteWorkerBinding(row.binding), launch.binding)
  ) {
    throw new TypeError("PGlite worker launch owner differs from launch intent");
  }
  return Object.freeze({
    revision: 1,
    kind: "pglite-worker-launch-owner",
    binding: launch.binding,
    ...process,
  });
}

function ownSocketIdentity(
  value: unknown,
  at: string,
): Readonly<{ readonly dev: number; readonly ino: number }> {
  const row = exactRecord(value, ["dev", "ino"], [], at);
  if (
    !Number.isSafeInteger(row.dev) ||
    (row.dev as number) < 0 ||
    !Number.isSafeInteger(row.ino) ||
    (row.ino as number) < 0
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({ dev: row.dev as number, ino: row.ino as number });
}

function ownSocketPublication(value: unknown): PGliteWorkerReadyV1["socketPublication"] {
  const row = exactRecord(
    value,
    [
      "socketIdentity",
      "privateDirectory",
      "privateDirectoryIdentity",
      "backingPath",
      "backingIdentity",
    ],
    [],
    "PGlite worker socket publication",
  );
  return Object.freeze({
    socketIdentity: ownSocketIdentity(row.socketIdentity, "PGlite worker socket identity"),
    privateDirectory: ownString(row.privateDirectory, "PGlite worker private socket directory"),
    privateDirectoryIdentity: ownSocketIdentity(
      row.privateDirectoryIdentity,
      "PGlite worker private socket directory identity",
    ),
    backingPath: ownString(row.backingPath, "PGlite worker backing socket path"),
    backingIdentity: ownSocketIdentity(
      row.backingIdentity,
      "PGlite worker backing socket identity",
    ),
  });
}

function ownState(value: unknown): PgliteInfrastructureStateV1 {
  const row = exactRecord(value, [
    "revision",
    "generation",
    "projectRoot",
    "projectInstanceId",
    "dataDirectory",
    "incarnation",
    "phase",
  ]);
  const parsedId = parseProjectInstanceId(row.projectInstanceId);
  if (
    row.revision !== 1 ||
    !Number.isSafeInteger(row.generation) ||
    (row.generation as number) < 1 ||
    !parsedId.ok ||
    !Number.isSafeInteger(row.incarnation) ||
    (row.incarnation as number) < 0
  ) {
    throw new TypeError("PGlite infrastructure identity is invalid");
  }
  const data = exactRecord(
    row.dataDirectory,
    ["resourceId", "path", "identity"],
    [],
    "PGlite data directory",
  );
  if (data.resourceId !== PGLITE_INFRASTRUCTURE_RESOURCE_ID) {
    throw new TypeError("PGlite data directory resource id is invalid");
  }
  const phase = exactRecord(
    row.phase,
    ["kind"],
    ["launch", "owner", "socketPublication"],
    "PGlite infrastructure phase",
  );
  let ownedPhase: PgliteInfrastructureStateV1["phase"];
  if (phase.kind === "stopped") {
    exactRecord(row.phase, ["kind"], [], "PGlite infrastructure phase");
    ownedPhase = Object.freeze({ kind: "stopped" });
  } else if (phase.kind === "launching") {
    exactRecord(row.phase, ["kind", "launch"], ["owner"], "PGlite infrastructure launching phase");
    const launch = ownLaunch(phase.launch);
    ownedPhase = Object.freeze({
      kind: "launching",
      launch,
      ...(phase.owner === undefined ? {} : { owner: ownLaunchOwner(phase.owner, launch) }),
    });
  } else if (phase.kind === "ready") {
    exactRecord(
      row.phase,
      ["kind", "launch", "owner", "socketPublication"],
      [],
      "PGlite infrastructure ready phase",
    );
    const launch = ownLaunch(phase.launch);
    ownedPhase = Object.freeze({
      kind: "ready",
      launch,
      owner: ownLaunchOwner(phase.owner, launch),
      socketPublication: ownSocketPublication(phase.socketPublication),
    });
  } else {
    throw new TypeError("PGlite infrastructure phase is invalid");
  }
  const state = Object.freeze({
    revision: 1 as const,
    generation: row.generation as number,
    projectRoot: ownString(row.projectRoot, "PGlite project root"),
    projectInstanceId: parsedId.value,
    dataDirectory: Object.freeze({
      resourceId: PGLITE_INFRASTRUCTURE_RESOURCE_ID,
      path: ownString(data.path, "PGlite data directory path"),
      identity: ownIdentity(data.identity, "PGlite data directory identity"),
    }),
    incarnation: row.incarnation as number,
    phase: ownedPhase,
  });
  if (ownedPhase.kind === "launching" || ownedPhase.kind === "ready") {
    if (
      ownedPhase.launch.binding.projectInstanceId !== state.projectInstanceId ||
      ownedPhase.launch.binding.incarnation !== String(state.incarnation) ||
      ownedPhase.launch.resourceManifestDigest !==
        canonicalDigest({
          revision: 1,
          projectRoot: state.projectRoot,
          projectInstanceId: state.projectInstanceId,
          dataDirectory: state.dataDirectory,
        })
    ) {
      throw new TypeError("PGlite worker binding differs from infrastructure identity");
    }
  }
  return state;
}

const PGLITE_INFRASTRUCTURE_CODEC: AtomicEnvelopeCodec<PgliteInfrastructureStateV1> = Object.freeze(
  {
    format: 1,
    kind: "project-pglite-infrastructure",
    maxBytes: 64_000,
    own: ownState,
  },
);

/** The durable PGlite infrastructure record of one project. */
export function pgliteInfrastructureStatePath(karstDirectory: string): string {
  return join(karstDirectory, "state", "lifecycle", "pglite-infrastructure.json");
}

export class FsPgliteInfrastructureStore implements PgliteInfrastructureStore {
  readonly #store: FsAtomicEnvelopeStore<PgliteInfrastructureStateV1>;
  readonly serializationKey: string;
  /** The last record bytes this store decoded and their (frozen) state. */
  #decoded: { readonly bytes: Uint8Array; readonly state: PgliteInfrastructureStateV1 } | undefined;

  constructor(readonly path: string) {
    this.#store = new FsAtomicEnvelopeStore(path, PGLITE_INFRASTRUCTURE_CODEC);
    this.serializationKey = `fs:${resolve(path)}`;
  }

  /**
   * Every read reads the durable record's bytes; bytes equal to the last ones decoded are the
   * same state, so only changed bytes are decoded again.
   */
  async read(): Promise<PgliteInfrastructureStateV1 | null> {
    const bytes = await this.#store.readEncoded();
    if (bytes === null) return null;
    const last = this.#decoded;
    if (last !== undefined && Buffer.from(last.bytes).equals(bytes)) return last.state;
    const state = decodeAtomicEnvelope(bytes, PGLITE_INFRASTRUCTURE_CODEC);
    this.#decoded = Object.freeze({ bytes, state });
    return state;
  }
  async create(state: PgliteInfrastructureStateV1) {
    return (await this.#store.createNew(state)).kind === "created"
      ? ("created" as const)
      : ("exists" as const);
  }
  async replace(state: PgliteInfrastructureStateV1) {
    await this.#store.replace(state);
  }
}

export class MemoryPgliteInfrastructureStore implements PgliteInfrastructureStore {
  #state: PgliteInfrastructureStateV1 | null;
  readonly serializationKey = `memory:pglite:${globalThis.crypto.randomUUID()}`;

  constructor(initial: PgliteInfrastructureStateV1 | null = null) {
    this.#state = initial === null ? null : ownState(initial);
  }
  async read() {
    return this.#state;
  }
  async create(state: PgliteInfrastructureStateV1) {
    if (this.#state !== null) return "exists" as const;
    this.#state = ownState(state);
    return "created" as const;
  }
  async replace(state: PgliteInfrastructureStateV1) {
    this.#state = ownState(state);
  }
}

/**
 * The worker's environment: this process's, plus `--experimental-ffi` in `NODE_OPTIONS` where
 * Node has the flag, so the idle worker can load `node:ffi` and trim (`pglite-worker.ts`).
 * `undefined` inherits the environment unchanged.
 */
function pgliteWorkerEnvironment(): NodeJS.ProcessEnv | undefined {
  const options = process.env.NODE_OPTIONS ?? "";
  if (
    !process.allowedNodeEnvironmentFlags.has("--experimental-ffi") ||
    options.split(/\s+/u).includes("--experimental-ffi")
  )
    return undefined;
  return { ...process.env, NODE_OPTIONS: `${options} --experimental-ffi`.trim() };
}

/** Launches the worker with `PGLITE_WORKER_CHANNELS`; stdin and stdout ignored, stderr piped. */
export function launchPgliteWorker(
  launcher: ProcessLauncher,
  input: PgliteInfrastructureLaunchInput,
): LaunchedPgliteInfrastructure {
  const env = pgliteWorkerEnvironment();
  const child = launcher.launch({
    program: { kind: "runtime-script", path: input.childEntryPath },
    args: ["--pglite-worker", input.startupPath],
    layout: PGLITE_WORKER_CHANNELS,
    stderr: "pipe",
    ...(input.projectRoot === undefined ? {} : { cwd: input.projectRoot }),
    ...(env === undefined ? {} : { env }),
  });
  return Object.freeze({
    child,
    gate: child.writable("gate"),
    lifeline: child.writable("lifeline"),
    readiness: child.readable("readiness"),
  });
}

interface RetainedPgliteWorker {
  readonly child: LaunchedProcess;
  readonly lifeline: Writable;
}

/** A ready worker this process launched, its binding and its owner's process identity. */
interface LivePgliteWorker {
  readonly binding: BorrowedPgliteBindingV1;
  readonly digest: string;
  readonly child: LaunchedProcess;
  readonly owner: PGliteWorkerLaunchOwnerV1;
}

/**
 * True while `owner`'s process runs: its `/proc/<pid>/stat` names its start time and a running,
 * sleeping or disk-waiting state. A worker that died before its exit reached this thread is a
 * zombie (`Z`) or gone; anything unreadable answers false, and the caller probes. macOS has no
 * `/proc`, and a `ps` per reconcile would cost every edit a spawn: there signal 0 answers. The
 * worker is this process's own child, so its pid cannot be reused before Node reaps it, and a
 * zombie lasts only until that reap, whose observed exit clears the binding.
 */
export async function workerProcessRunning(
  owner: PGliteWorkerLaunchOwnerV1,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  if (platform === "darwin") {
    try {
      process.kill(owner.processId, 0);
      return true;
    } catch (error) {
      return (error as { code?: unknown }).code === "EPERM";
    }
  }
  let source: string;
  try {
    source = await readFile(`/proc/${String(owner.processId)}/stat`, "utf8");
  } catch {
    return false;
  }
  const state = source.slice(source.lastIndexOf(")") + 2, source.lastIndexOf(")") + 3);
  try {
    return /^[RSD]$/u.test(state) && processStatStartTime(source) === owner.startTime;
  } catch {
    return false;
  }
}

/** `process.kill` threw ESRCH at these sites before the launcher port; the stop still fails on it. */
function signalExactWorker(
  launcher: ProcessLauncher,
  processId: number,
  signal: NodeJS.Signals,
): void {
  if (!launcher.signal(processId, signal)) {
    throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH", errno: -3, syscall: "kill" });
  }
}

/**
 * A held worker must confirm exit through its child handle: its executable identity can disappear
 * before it exits. End its lifeline, allow 5 s with an owner (2 s without), then SIGKILL on the
 * handle and allow 2 s more. A recovered worker uses exact identity polling after each signal.
 */
export async function terminatePgliteWorker(
  owner: PGliteWorkerLaunchOwnerV1 | null,
  retained: RetainedPgliteWorker | undefined,
  dependencies: Pick<
    PgliteInfrastructureDependencies,
    "processLauncher" | "processIdentity" | "now" | "sleep"
  >,
): Promise<void> {
  if (retained !== undefined && (owner === null || retained.child.processId === owner.processId)) {
    const waitForExit = async (milliseconds: number): Promise<boolean> => {
      const deadline = dependencies.now() + milliseconds;
      while (noExitObserved(retained.child) && dependencies.now() < deadline) {
        await dependencies.sleep(20);
      }
      return !noExitObserved(retained.child);
    };
    if (noExitObserved(retained.child)) retained.lifeline.end();
    if (!(await waitForExit(owner === null ? 2_000 : 5_000))) {
      retained.child.kill("SIGKILL");
      if (!(await waitForExit(2_000))) throw new Error("PGlite worker did not terminate");
    }
    await retained.child.exit;
    return;
  }
  if (owner !== null) {
    signalExactWorker(dependencies.processLauncher, owner.processId, "SIGTERM");
    const deadline = dependencies.now() + 5_000;
    while (dependencies.now() < deadline) {
      const observed = await dependencies.processIdentity.of(owner.processId);
      if (observed === null) break;
      if (!sameProcessIdentity(owner, observed)) {
        throw new TypeError("PGlite worker process identity changed during stop");
      }
      await dependencies.sleep(20);
    }
    const remaining = await dependencies.processIdentity.of(owner.processId);
    if (remaining !== null) {
      if (!sameProcessIdentity(owner, remaining)) {
        throw new TypeError("PGlite worker process identity changed before forced stop");
      }
      signalExactWorker(dependencies.processLauncher, owner.processId, "SIGKILL");
      const killDeadline = dependencies.now() + 2_000;
      while (
        dependencies.now() < killDeadline &&
        (await dependencies.processIdentity.of(owner.processId)) !== null
      ) {
        await dependencies.sleep(20);
      }
      if ((await dependencies.processIdentity.of(owner.processId)) !== null) {
        throw new Error("PGlite worker did not terminate");
      }
    }
  }
}

const NODE_DEPENDENCIES: PgliteInfrastructureDependencies = Object.freeze({
  launch: (input: PgliteInfrastructureLaunchInput) =>
    launchPgliteWorker(nodeProcessLauncher, input),
  processLauncher: nodeProcessLauncher,
  processIdentity: nodeProcessIdentity,
  now: () => Date.now(),
  sleep: async (milliseconds: number) => delay(milliseconds),
  checkpoint: async () => undefined,
});

const PGLITE_INFRASTRUCTURE_TAILS = new Map<string, Promise<void>>();
interface ProjectPgliteStatusMarker {
  readonly token: string;
  readonly generation: number;
  readonly application: Extract<ProjectLifecycleInspectResult, { readonly ok: true }>;
}
const PGLITE_STATUS_MARKERS = new Map<string, ProjectPgliteStatusMarker>();
const LIVE_WORKERS = new Map<string, RetainedPgliteWorker>();

function serialized<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const prior = PGLITE_INFRASTRUCTURE_TAILS.get(key) ?? Promise.resolve();
  const operationResult = prior.then(operation, operation);
  let tail: Promise<void>;
  const result = operationResult.then(
    (value) => {
      if (PGLITE_INFRASTRUCTURE_TAILS.get(key) === tail) {
        PGLITE_INFRASTRUCTURE_TAILS.delete(key);
      }
      return value;
    },
    (error: unknown) => {
      if (PGLITE_INFRASTRUCTURE_TAILS.get(key) === tail) {
        PGLITE_INFRASTRUCTURE_TAILS.delete(key);
      }
      throw error;
    },
  );
  tail = result.then(
    () => undefined,
    () => undefined,
  );
  PGLITE_INFRASTRUCTURE_TAILS.set(key, tail);
  return result;
}

function currentStatusMarker(key: string): ProjectPgliteStatusMarker | undefined {
  const marker = PGLITE_STATUS_MARKERS.get(key);
  if (marker === undefined || marker.application.generation !== marker.generation) return undefined;
  const current = PGLITE_STATUS_MARKERS.get(key);
  return current?.token === marker.token && current.generation === marker.generation
    ? marker
    : undefined;
}

function bindingOf(launch: PgliteInfrastructureLaunchV1): BorrowedPgliteBindingV1 {
  return Object.freeze({
    kind: "pglite-project" as const,
    resourceManifestDigest: launch.resourceManifestDigest,
    socketPath: launch.socketPath,
    binding: launch.binding,
  });
}

function resourceManifestDigestOf(state: PgliteInfrastructureStateV1): `b3:${string}` {
  return canonicalDigest({
    revision: 1,
    projectRoot: state.projectRoot,
    projectInstanceId: state.projectInstanceId,
    dataDirectory: state.dataDirectory,
  });
}

export interface StoppedPgliteInfrastructureEvidenceV1 {
  readonly status: "absent" | "stopped" | "running";
  readonly projectInstanceId?: ProjectInstanceId;
  readonly resourceManifestDigest?: `b3:${string}`;
}

/** Read-only stopped-command proof. It never acquires a lease, starts a worker, or recovers state. */
export async function inspectPgliteInfrastructureReadOnly(
  project: ValidatedProjectRoot,
  processIdentity: ProcessIdentity = nodeProcessIdentity,
): Promise<StoppedPgliteInfrastructureEvidenceV1> {
  const dataPath = join(project.karstDirectory, "runtime", "pglite");
  const store = new FsPgliteInfrastructureStore(
    pgliteInfrastructureStatePath(project.karstDirectory),
  );
  const state = await store.read();
  if (state === null) {
    try {
      await lstat(dataPath);
      throw new TypeError("PGlite data exists without a durable infrastructure record");
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    return Object.freeze({ status: "absent" });
  }
  const data = await lstat(dataPath);
  if (
    !data.isDirectory() ||
    data.isSymbolicLink() ||
    (await realpath(dataPath)) !== resolve(dataPath) ||
    !sameOwnedFile(state.dataDirectory.identity, data)
  ) {
    throw new TypeError("PGlite data directory differs from durable ownership");
  }
  const base = Object.freeze({
    projectInstanceId: state.projectInstanceId,
    resourceManifestDigest: resourceManifestDigestOf(state),
  });
  if (state.phase.kind === "stopped") {
    return Object.freeze({ status: "stopped" as const, ...base });
  }
  const phase = state.phase;
  const published = await readFile(
    join(
      project.karstDirectory,
      "runtime/processes",
      `pglite-${phase.launch.binding.incarnation}-${phase.launch.binding.token}`,
      "launch-owner.json",
    ),
    "utf8",
  ).then(
    (source) => ownLaunchOwner(JSON.parse(source) as unknown, phase.launch),
    (error: unknown) => {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    },
  );
  const expected = phase.owner;
  if (published !== null && expected !== undefined && !sameProcessIdentity(published, expected)) {
    throw new TypeError("PGlite worker process evidence differs from infrastructure state");
  }
  const owner = published ?? expected;
  if (owner === undefined) {
    throw new TypeError("launching PGlite worker has no durable process identity");
  }
  const observed = await processIdentity.of(owner.processId);
  if (observed === null) return Object.freeze({ status: "stopped" as const, ...base });
  if (!sameProcessIdentity(owner, observed)) {
    throw new TypeError("PGlite worker process identity was substituted");
  }
  const command = await processIdentity.commandLine(owner.processId);
  if (
    command === null ||
    !command.includes("--pglite-worker") ||
    !command.includes(
      join(
        project.karstDirectory,
        "runtime/processes",
        `pglite-${phase.launch.binding.incarnation}-${phase.launch.binding.token}`,
        "startup.json",
      ),
    )
  ) {
    throw new TypeError("PGlite worker command differs from durable launch intent");
  }
  return Object.freeze({ status: "running" as const, ...base });
}

function nextState(
  current: PgliteInfrastructureStateV1,
  phase: PgliteInfrastructureStateV1["phase"],
  incarnation = current.incarnation,
): PgliteInfrastructureStateV1 {
  return ownState(
    Object.freeze({
      ...current,
      generation: current.generation + 1,
      incarnation,
      phase,
    }),
  );
}

async function writeJsonExclusive(path: string, value: unknown): Promise<void> {
  const directory = await openOwnedDirectory(dirname(path));
  try {
    const file = await nodeOwnedDirectory.open(
      directory,
      basename(path),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(`${JSON.stringify(value)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await directory.sync();
  } finally {
    await directory.close();
  }
}

/**
 * Reads the readiness channel's lines in order: the launch-owner notice, then readiness. Each line
 * is bounded; bytes after a line the parent has not yet asked for refuse, because the worker writes
 * readiness only after the parent opens its gate.
 */
function readinessLines(stream: Readable): (what: string, timeoutMs: number) => Promise<unknown> {
  let bytes = "";
  let failure: Error | undefined;
  let waiter: ((error?: Error) => void) | undefined;
  const fail = (error: Error): void => {
    failure ??= error;
    waiter?.(failure);
  };
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string | Buffer) => {
    bytes += String(chunk);
    if (bytes.length > 8_192) fail(new Error("PGlite worker readiness exceeded its bound"));
    else waiter?.();
  });
  stream.once("error", fail);
  stream.once("end", () =>
    fail(new Error("PGlite worker readiness channel ended without evidence")),
  );
  return (what, timeoutMs) =>
    new Promise((resolveRead, reject) => {
      const finish = (): void => {
        clearTimeout(timer);
        waiter = undefined;
      };
      const check = (error?: Error): void => {
        const newline = bytes.indexOf("\n");
        if (newline >= 0) {
          finish();
          if (bytes.length !== newline + 1) {
            reject(new Error(`PGlite worker ${what} contains trailing bytes`));
            return;
          }
          const line = bytes.slice(0, newline);
          bytes = "";
          try {
            resolveRead(JSON.parse(line) as unknown);
          } catch (cause) {
            reject(new Error(`PGlite worker ${what} is malformed`, { cause }));
          }
        } else if (error !== undefined) {
          finish();
          reject(error);
        }
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Error(`PGlite worker ${what} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      waiter = check;
      check(failure);
    });
}

export class PgliteInfrastructure {
  readonly #project: ValidatedProjectRoot;
  readonly #lease: ProjectMutationLease;
  readonly #store: PgliteInfrastructureStore;
  readonly #dependencies: PgliteInfrastructureDependencies;
  readonly #mutationLeaseDependencies: ProjectMutationLeaseDependencies;
  readonly #workerEntryPath: string;
  readonly #mintProjectInstanceId: () => string;
  readonly #mintToken: () => string;
  readonly #timeoutMs: number;
  readonly #dataPath: string;
  readonly #launchRoot: string;
  readonly #socketPath: string;
  readonly #dataTemplateDirectory: string | null;
  /**
   * The ready worker this process launched, set by a successful readiness or `ensure` proof and
   * cleared when `ensure`, a stop or {@link forgetLive} begins. While its process runs
   * (`#running`), `liveBinding`, `binding` and `validateRetainedBinding` of its binding answer from
   * it instead of reading the record, the launch owner and the data directory again: nothing but
   * this instance changes them while its worker runs.
   */
  #live: LivePgliteWorker | undefined;

  constructor(options: PgliteInfrastructureOptions) {
    this.#project = options.project;
    this.#lease = options.lease;
    this.#store =
      options.store ??
      new FsPgliteInfrastructureStore(
        pgliteInfrastructureStatePath(options.project.karstDirectory),
      );
    const dependencies = { ...NODE_DEPENDENCIES, ...options.dependencies };
    this.#dependencies = Object.freeze(
      options.dependencies?.launch === undefined
        ? {
            ...dependencies,
            launch: (input: PgliteInfrastructureLaunchInput) =>
              launchPgliteWorker(dependencies.processLauncher, input),
          }
        : dependencies,
    );
    this.#mutationLeaseDependencies =
      options.mutationLeaseDependencies ?? nodeProjectMutationLeaseDependencies;
    this.#workerEntryPath =
      options.workerEntryPath ?? fileURLToPath(new URL("./pglite-worker.js", import.meta.url));
    this.#mintProjectInstanceId =
      options.mintProjectInstanceId ??
      (() => `local-app:${globalThis.crypto.randomUUID().replaceAll("-", "")}`);
    this.#mintToken =
      options.mintToken ?? (() => globalThis.crypto.randomUUID().replaceAll("-", ""));
    this.#timeoutMs = options.readinessTimeoutMs ?? 15_000;
    this.#dataPath = join(options.project.karstDirectory, "runtime", "pglite");
    this.#launchRoot = join(options.project.karstDirectory, "runtime", "processes");
    this.#socketPath = join(options.project.socketsDirectory, "pglite.sock");
    const configured =
      options.dataTemplateDirectory === undefined
        ? process.env.KARST_PGLITE_TEMPLATE_DIRECTORY || undefined
        : options.dataTemplateDirectory;
    this.#dataTemplateDirectory =
      configured === undefined
        ? join(homedir(), ".local", "share", "karst", "pglite-templates")
        : configured === null
          ? null
          : resolve(configured);
  }

  #launchPath(
    launch: PgliteInfrastructureLaunchV1,
    field: "launchDirectory" | "startupPath" | "launchOwnerPath" | "readinessPath",
  ): string {
    const directory = join(
      this.#launchRoot,
      `pglite-${launch.binding.incarnation}-${launch.binding.token}`,
    );
    return field === "launchDirectory" ? directory : join(directory, basename(launch[field]));
  }

  #serialized<T>(operation: () => Promise<T>): Promise<T> {
    return serialized(this.#store.serializationKey, async () => {
      await verifyProjectMutationLease(this.#project, this.#lease, this.#mutationLeaseDependencies);
      return operation();
    });
  }

  async #ownedState(): Promise<PgliteInfrastructureStateV1 | null> {
    const state = await this.#store.read();
    if (state === null) return null;
    await this.#proveDataDirectory(state);
    return state;
  }

  async #proveDataDirectory(state: PgliteInfrastructureStateV1): Promise<void> {
    const observed = await lstat(this.#dataPath);
    if (
      !observed.isDirectory() ||
      observed.isSymbolicLink() ||
      (await realpath(this.#dataPath)) !== resolve(this.#dataPath) ||
      !sameOwnedFile(state.dataDirectory.identity, observed)
    ) {
      throw new TypeError("PGlite data directory differs from durable ownership");
    }
  }

  async #createInitialState(): Promise<PgliteInfrastructureStateV1> {
    const runtime = dirname(this.#dataPath);
    await openOwnedDirectory(runtime, true).then((directory) => directory.close());
    try {
      await lstat(this.#dataPath);
      throw new TypeError("PGlite data exists without a durable infrastructure record");
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    await mkdir(this.#dataPath, { mode: 0o700 });
    const observed = await lstat(this.#dataPath);
    if (
      !observed.isDirectory() ||
      observed.isSymbolicLink() ||
      (await realpath(this.#dataPath)) !== resolve(this.#dataPath)
    ) {
      throw new TypeError("new PGlite data directory is not exact");
    }
    const parsed = parseProjectInstanceId(this.#mintProjectInstanceId());
    if (!parsed.ok) throw new TypeError("minted PGlite project instance identity is invalid");
    const state = ownState(
      Object.freeze({
        revision: 1,
        generation: 1,
        projectRoot: ".",
        projectInstanceId: parsed.value,
        dataDirectory: Object.freeze({
          resourceId: PGLITE_INFRASTRUCTURE_RESOURCE_ID,
          path: relative(this.#project.root, this.#dataPath),
          identity: ownedFileIdentity(observed),
        }),
        incarnation: 0,
        phase: Object.freeze({ kind: "stopped" }),
      }),
    );
    if ((await this.#store.create(state)) !== "created") {
      throw new TypeError("PGlite infrastructure record appeared during creation");
    }
    return state;
  }

  async #readLaunchOwner(
    launch: PgliteInfrastructureLaunchV1,
  ): Promise<PGliteWorkerLaunchOwnerV1 | null> {
    try {
      return ownLaunchOwner(
        JSON.parse(await readFile(this.#launchPath(launch, "launchOwnerPath"), "utf8")) as unknown,
        launch,
      );
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
  }

  async #exactLiveOwner(
    launch: PgliteInfrastructureLaunchV1,
    expected?: PGliteWorkerLaunchOwnerV1,
  ): Promise<PGliteWorkerLaunchOwnerV1 | null> {
    const published = await this.#readLaunchOwner(launch);
    if (published !== null && expected !== undefined && !sameProcessIdentity(expected, published)) {
      throw new TypeError("PGlite worker process evidence differs from ready record");
    }
    const owner = published ?? expected;
    if (owner === undefined) return null;
    const observed = await this.#dependencies.processIdentity.of(owner.processId);
    if (observed === null) return null;
    if (!sameProcessIdentity(owner, observed)) {
      throw new TypeError("PGlite worker process identity was substituted");
    }
    const command = await this.#dependencies.processIdentity.commandLine(owner.processId);
    if (
      command === null ||
      !command.includes(this.#workerEntryPath) ||
      !command.includes(this.#launchPath(launch, "startupPath")) ||
      !command.includes("--pglite-worker")
    ) {
      throw new TypeError("PGlite worker command differs from durable launch intent");
    }
    return owner;
  }

  /** The worker announces its durable `launch-owner.json` on the readiness channel; prove it once. */
  async #waitForLaunchOwner(
    launch: PgliteInfrastructureLaunchV1,
    child: LaunchedProcess,
    nextLine: (what: string, timeoutMs: number) => Promise<unknown>,
  ): Promise<PGliteWorkerLaunchOwnerV1> {
    const exited = child.exit.then((): never => {
      throw new Error("PGlite worker exited before publishing launch ownership");
    });
    const notice = exactRecord(
      await Promise.race([nextLine("launch-owner notice", this.#timeoutMs), exited]),
      ["revision", "kind", "processId"],
      [],
      "PGlite worker launch-owner notice",
    );
    if (
      notice.revision !== 1 ||
      notice.kind !== "pglite-worker-launch-owner-published" ||
      notice.processId !== child.processId
    ) {
      throw new TypeError("PGlite worker launch-owner notice differs from spawned child");
    }
    const owner = await this.#exactLiveOwner(launch);
    if (owner === null)
      throw new Error("PGlite worker announced a launch owner it did not publish");
    if (owner.processId !== child.processId)
      throw new TypeError("PGlite worker owner differs from spawned child");
    return owner;
  }

  async #openGate(stream: Writable, token: string): Promise<void> {
    await new Promise<void>((resolveWrite, reject) => {
      stream.once("error", reject);
      stream.end(`${token}\n`, () => resolveWrite());
    });
  }

  #ownReady(value: unknown, launch: PgliteInfrastructureLaunchV1): PGliteWorkerReadyV1 {
    const row = exactRecord(
      value,
      ["revision", "kind", "binding", "socketPath", "socketPublication", "processId"],
      [],
      "PGlite worker readiness",
    );
    const binding = ownPGliteWorkerBinding(row.binding);
    if (
      row.revision !== 1 ||
      row.kind !== "pglite-worker-ready" ||
      !samePGliteWorkerBinding(binding, launch.binding) ||
      row.socketPath !== launch.socketPath ||
      !Number.isSafeInteger(row.processId) ||
      (row.processId as number) < 1
    ) {
      throw new TypeError("PGlite worker readiness differs from launch intent");
    }
    return Object.freeze({
      revision: 1,
      kind: "pglite-worker-ready",
      binding,
      socketPath: launch.socketPath,
      socketPublication: ownSocketPublication(row.socketPublication),
      processId: row.processId as number,
    });
  }

  async #readReady(launch: PgliteInfrastructureLaunchV1): Promise<PGliteWorkerReadyV1 | null> {
    try {
      return this.#ownReady(
        JSON.parse(await readFile(this.#launchPath(launch, "readinessPath"), "utf8")) as unknown,
        launch,
      );
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
  }

  async #removeLaunchDirectory(launch: PgliteInfrastructureLaunchV1): Promise<void> {
    let parent;
    try {
      parent = await openOwnedDirectory(dirname(this.#launchPath(launch, "launchDirectory")));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return;
      throw error;
    }
    try {
      await removeOwnedEntry(parent, basename(this.#launchPath(launch, "launchDirectory")), {
        expected: launch.launchDirectoryIdentity,
        missing: "ignore",
      });
    } finally {
      await parent.close();
    }
  }

  async #stopLaunch(
    launch: PgliteInfrastructureLaunchV1,
    expected?: PGliteWorkerLaunchOwnerV1,
    socketPublication?: PGliteWorkerReadyV1["socketPublication"],
  ): Promise<void> {
    const retained = LIVE_WORKERS.get(this.#launchPath(launch, "launchOwnerPath"));
    const owner = await this.#exactLiveOwner(launch, expected);
    await terminatePgliteWorker(owner, retained, this.#dependencies);
    retained?.lifeline.destroy();
    LIVE_WORKERS.delete(this.#launchPath(launch, "launchOwnerPath"));
    if (socketPublication !== undefined) {
      await removePublishedUnixSocket({
        socketPath: this.#socketPath,
        publication: {
          ...socketPublication,
          privateDirectory: resolve(this.#project.root, socketPublication.privateDirectory),
          backingPath: resolve(this.#project.root, socketPublication.backingPath),
        },
      });
    }
    await this.#removeLaunchDirectory(launch);
  }

  async #recoverStopped(state: PgliteInfrastructureStateV1): Promise<PgliteInfrastructureStateV1> {
    if (state.phase.kind !== "launching" && state.phase.kind !== "ready") return state;
    await this.#stopLaunch(
      state.phase.launch,
      state.phase.owner,
      state.phase.kind === "ready"
        ? state.phase.socketPublication
        : (await this.#readReady(state.phase.launch))?.socketPublication,
    );
    const stopped = nextState(state, Object.freeze({ kind: "stopped" }));
    await this.#store.replace(stopped);
    return stopped;
  }

  async #launch(
    state: PgliteInfrastructureStateV1,
    onLaunching?: (binding: BorrowedPgliteBindingV1) => void,
  ): Promise<BorrowedPgliteBindingV1> {
    const prepareStart = workStart();
    const incarnation = state.incarnation + 1;
    const token = this.#mintToken();
    if (!TOKEN.test(token)) throw new TypeError("minted PGlite worker token is invalid");
    await openOwnedDirectory(this.#launchRoot, true).then((directory) => directory.close());
    const launchDirectory = join(this.#launchRoot, `pglite-${String(incarnation)}-${token}`);
    await mkdir(launchDirectory, { mode: 0o700 });
    const launchStats = await lstat(launchDirectory);
    if (!launchStats.isDirectory() || launchStats.isSymbolicLink()) {
      throw new TypeError("PGlite worker launch directory is not exact");
    }
    const manifestProjection = Object.freeze({
      revision: 1 as const,
      projectRoot: state.projectRoot,
      projectInstanceId: state.projectInstanceId,
      dataDirectory: state.dataDirectory,
      incarnation: String(incarnation),
      token,
      socketPath: relative(this.#project.root, this.#socketPath),
    });
    const binding = ownPGliteWorkerBinding(
      Object.freeze({
        revision: 1,
        projectInstanceId: state.projectInstanceId,
        incarnation: String(incarnation),
        token,
        manifestDigest: canonicalDigest(manifestProjection),
      }),
    );
    const launch: PgliteInfrastructureLaunchV1 = Object.freeze({
      binding,
      resourceManifestDigest: canonicalDigest({
        revision: 1,
        projectRoot: state.projectRoot,
        projectInstanceId: state.projectInstanceId,
        dataDirectory: state.dataDirectory,
      }),
      socketPath: relative(this.#project.root, this.#socketPath),
      launchDirectory: relative(this.#project.root, launchDirectory),
      launchDirectoryIdentity: ownedFileIdentity(launchStats),
      startupPath: relative(this.#project.root, join(launchDirectory, "startup.json")),
      launchOwnerPath: relative(this.#project.root, join(launchDirectory, "launch-owner.json")),
      readinessPath: relative(this.#project.root, join(launchDirectory, "readiness.json")),
    });
    let current = nextState(state, Object.freeze({ kind: "launching", launch }), incarnation);
    await this.#store.replace(current);
    await this.#dependencies.checkpoint("launch-intent", current);
    onLaunching?.(bindingOf(launch));
    const startup: PGliteWorkerStartupEnvelopeV1 = Object.freeze({
      revision: 1,
      dataDir: relative(this.#project.root, this.#dataPath),
      socketsDirectory: relative(this.#project.root, this.#project.socketsDirectory),
      socketPath: launch.socketPath,
      launchOwnerPath: launch.launchOwnerPath,
      readinessPath: launch.readinessPath,
      binding,
      ...(this.#dataTemplateDirectory === null
        ? {}
        : { dataTemplateDirectory: this.#dataTemplateDirectory }),
    });
    await writeJsonExclusive(this.#launchPath(launch, "startupPath"), startup);
    workEnd("pglite.launch.prepare", prepareStart);
    const launched = await workTimedAsync("pglite.launch.spawn", async () =>
      this.#dependencies.launch({
        childEntryPath: this.#workerEntryPath,
        projectRoot: this.#project.root,
        startupPath: this.#launchPath(launch, "startupPath"),
      }),
    );
    if (launched.child.processId === undefined)
      throw new Error("PGlite worker did not publish a pid");
    LIVE_WORKERS.set(
      this.#launchPath(launch, "launchOwnerPath"),
      Object.freeze({
        child: launched.child,
        lifeline: launched.lifeline,
      }),
    );
    let stderr = "";
    launched.child.stderr?.setEncoding("utf8");
    launched.child.stderr?.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-2_000);
    });
    const nextLine = readinessLines(launched.readiness);
    try {
      const owner = await workTimedAsync("pglite.launch.owner", () =>
        this.#waitForLaunchOwner(launch, launched.child, nextLine),
      );
      current = nextState(current, Object.freeze({ kind: "launching", launch, owner }));
      await workTimedAsync("pglite.launch.owner-record", () => this.#store.replace(current));
      await this.#dependencies.checkpoint("launch-owner", current);
      await this.#openGate(launched.gate, token);
      await this.#dependencies.checkpoint("gate-open", current);
      const exited = launched.child.exit.then((state): never => {
        throw new Error(`PGlite worker exited before readiness (${String(state.code)}): ${stderr}`);
      });
      const ready = this.#ownReady(
        await workTimedAsync("pglite.launch.readiness", () =>
          Promise.race([nextLine("readiness", this.#timeoutMs), exited]),
        ),
        launch,
      );
      if (ready.processId !== owner.processId) {
        throw new TypeError("PGlite worker readiness process differs from launch owner");
      }
      await workTimedAsync("pglite.launch.first-connection", async () => {
        const borrowed = await connectBorrowedPGlite({ socketPath: this.#socketPath, binding });
        await borrowed.close();
      });
      current = nextState(
        current,
        Object.freeze({
          kind: "ready",
          launch,
          owner,
          socketPublication: ready.socketPublication,
        }),
      );
      await workTimedAsync("pglite.launch.ready-record", () => this.#store.replace(current));
      await this.#dependencies.checkpoint("ready", current);
      this.#proveLive(launch, owner);
      return bindingOf(launch);
    } catch (error) {
      try {
        await this.#stopLaunch(launch);
        current = nextState(current, Object.freeze({ kind: "stopped" }));
        await this.#store.replace(current);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          "PGlite worker boot and cleanup both failed",
        );
      }
      throw error;
    }
  }

  inspect(): Promise<PgliteInfrastructureInspectResult> {
    return this.#serialized(async () => {
      const state = await this.#ownedState();
      if (state === null) {
        try {
          await lstat(this.#dataPath);
          throw new TypeError("PGlite data exists without a durable infrastructure record");
        } catch (error) {
          if (errorCode(error) !== "ENOENT") throw error;
        }
        return Object.freeze({ status: "absent" as const });
      }
      const base = Object.freeze({
        projectInstanceId: state.projectInstanceId,
        dataDirectory: state.dataDirectory,
      });
      if (state.phase.kind === "stopped") {
        return Object.freeze({ status: "stopped" as const, ...base });
      }
      if (state.phase.kind === "launching") {
        return Object.freeze({
          status: "launching" as const,
          ...base,
          binding: bindingOf(state.phase.launch),
        });
      }
      const owner = await this.#exactLiveOwner(state.phase.launch, state.phase.owner);
      if (owner === null) return Object.freeze({ status: "unavailable" as const, ...base });
      try {
        const borrowed = await connectBorrowedPGlite({
          ...bindingOf(state.phase.launch),
          socketPath: this.#socketPath,
        });
        await borrowed.close();
        return Object.freeze({
          status: "ready" as const,
          ...base,
          binding: bindingOf(state.phase.launch),
        });
      } catch {
        return Object.freeze({ status: "unavailable" as const, ...base });
      }
    });
  }

  ensure(
    onLaunching?: (binding: BorrowedPgliteBindingV1) => void,
  ): Promise<BorrowedPgliteBindingV1> {
    return workTimedAsync("pglite.ensure", () =>
      this.#serialized(async () => {
        this.#live = undefined;
        let state =
          (await this.#ownedState()) ??
          (await workTimedAsync("pglite.create-state", () => this.#createInitialState()));
        if (state.phase.kind === "ready") {
          const owner = await this.#exactLiveOwner(state.phase.launch, state.phase.owner);
          if (owner !== null) {
            try {
              const borrowed = await connectBorrowedPGlite({
                ...bindingOf(state.phase.launch),
                socketPath: this.#socketPath,
              });
              await borrowed.close();
              this.#proveLive(state.phase.launch, owner);
              return bindingOf(state.phase.launch);
            } catch {
              // The caller must have stopped affected application children before
              // ensure is asked to replace this unavailable incarnation.
            }
          }
        }
        state = await workTimedAsync("pglite.recover-stopped", () => this.#recoverStopped(state));
        return this.#launch(state, onLaunching);
      }),
    );
  }

  async binding(): Promise<BorrowedPgliteBindingV1> {
    const live = await this.#running();
    if (live !== undefined) return live.binding;
    return this.#serialized(async () => {
      const state = await this.#ownedState();
      if (
        state?.phase.kind !== "ready" ||
        (await this.#exactLiveOwner(state.phase.launch, state.phase.owner)) === null
      ) {
        throw new TypeError("PGlite infrastructure has no exact live worker binding");
      }
      return bindingOf(state.phase.launch);
    });
  }

  /**
   * The binding of the ready worker this process launched while its process runs (see `#live`):
   * a reconcile on it has no worker to start or recover, so it skips `inspect` and `ensure`.
   */
  async liveBinding(): Promise<BorrowedPgliteBindingV1 | undefined> {
    return (await this.#running())?.binding;
  }

  /** Drop the live binding: the next operation reads and probes the worker again. */
  forgetLive(): void {
    this.#live = undefined;
  }

  /** `#live` while its child has no observed exit and its process runs; otherwise cleared. */
  async #running(): Promise<LivePgliteWorker | undefined> {
    const live = this.#live;
    if (live === undefined) return undefined;
    if (live.child.exitState() === undefined && (await workerProcessRunning(live.owner)))
      return live;
    if (this.#live === live) this.#live = undefined;
    return undefined;
  }

  /** `launch`'s worker, just proven ready, is live when this process launched it. */
  #proveLive(launch: PgliteInfrastructureLaunchV1, owner: PGliteWorkerLaunchOwnerV1): void {
    const child = LIVE_WORKERS.get(this.#launchPath(launch, "launchOwnerPath"))?.child;
    if (child === undefined || child.processId !== owner.processId) return;
    const binding = bindingOf(launch);
    this.#live = Object.freeze({ binding, digest: canonicalDigest(binding), child, owner });
  }

  /** Proves a retained borrower still names this durable database, without requiring its old worker. */
  async validateRetainedBinding(value: BorrowedPgliteBindingV1): Promise<void> {
    const live = await this.#running();
    if (
      live !== undefined &&
      (value === live.binding || canonicalDigest(ownBorrowedPgliteBinding(value)) === live.digest)
    )
      return;
    return this.#serialized(async () => {
      const binding = ownBorrowedPgliteBinding(value);
      const state = await this.#ownedState();
      if (state === null) {
        throw new TypeError("retained PGlite binding names absent infrastructure");
      }
      const incarnation = Number(binding.binding.incarnation);
      if (
        binding.binding.projectInstanceId !== state.projectInstanceId ||
        binding.resourceManifestDigest !== resourceManifestDigestOf(state) ||
        !Number.isSafeInteger(incarnation) ||
        incarnation < 1 ||
        incarnation > state.incarnation
      ) {
        throw new TypeError("retained PGlite binding differs from durable database ownership");
      }
      if (
        (state.phase.kind === "launching" || state.phase.kind === "ready") &&
        incarnation === state.incarnation &&
        canonicalDigest(binding) !== canonicalDigest(bindingOf(state.phase.launch))
      ) {
        throw new TypeError("retained PGlite binding differs from its durable worker incarnation");
      }
      await this.#proveDataDirectory(state);
    });
  }

  stop(): Promise<void> {
    this.#live = undefined;
    return this.#serialized(async () => {
      let state = await this.#ownedState();
      if (state === null) return;
      state = await this.#recoverStopped(state);
      await this.#proveDataDirectory(state);
    });
  }

  withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T> {
    return this.#serialized(async () => {
      const state = await this.#ownedState();
      if (
        state?.phase.kind !== "ready" ||
        (await this.#exactLiveOwner(state.phase.launch, state.phase.owner)) === null
      ) {
        throw new TypeError("PGlite infrastructure is not ready for a database operation");
      }
      const borrowed = await connectBorrowedPGlite({
        ...bindingOf(state.phase.launch),
        socketPath: this.#socketPath,
      });
      try {
        return await operation(borrowed.port);
      } finally {
        await borrowed.close();
      }
    });
  }
}

export interface ProjectPgliteLifecycle extends Pick<
  ProjectLocalProcessLifecycle,
  | "assertActivationCurrent"
  | "settleBroadcast"
  | "recoverHostLoss"
  | "reportHostLoss"
  | "onHostRecovered"
  | "deliveryKey"
  | "prepareEarlyCandidate"
  | "discardEarlyCandidate"
  | "applyPreview"
  | "previewBasis"
  | "abortPreview"
  | "onPreviewEnded"
  | "applyEnvironment"
  | "committedActivation"
> {
  inspect(): Promise<ProjectLifecycleInspectResult>;
  inspectSnapshot(): Promise<ProjectLifecycleInspectResult>;
  /** Joins already-owned transitions before reading exact lifecycle truth. */
  inspectSettled(): Promise<ProjectLifecycleInspectResult>;
  /** Joins already-owned transitions, then reads the durable active identity without observing it. */
  readActiveRecord?(): Promise<ProjectLifecycleActiveV1 | undefined>;
  reconcileAccepted(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
    observer?: ProjectLifecycleTransitionObserver,
    deferRecords?: boolean,
    whileActivating?: () => void,
    durable?: ProjectDurableGateV1,
  ): Promise<ProjectLifecycleReconcileResult>;
  reconcileHistorical(
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
    observer?: ProjectLifecycleTransitionObserver,
    deferRecords?: boolean,
  ): Promise<ProjectLifecycleReconcileResult>;
  stop(): Promise<ProjectLifecycleStopResult>;
  withDatabaseCleanup<T>(
    operation: (evidence: ProjectDatabaseCleanupLifecycleEvidenceV1) => Promise<T>,
  ): Promise<T | ProjectLifecycleFailure>;
  withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T>;
  inspectDatabaseState(): Promise<"configured-not-started" | "preparing" | "running" | "stopped">;
  /**
   * Starts the project database in the background once its need is known: at open when it
   * already exists, or for an accepted image that needs it. A later reconcile joins this start
   * through the lifecycle's serialization; a failure here is reported by that reconcile.
   */
  prepareDatabase(receipt?: ProjectPublicationReceipt): void;
  /**
   * The rows that do not fit `target`, read from the project database. An existing
   * database whose worker is not running is started, as reconcile starts it; without a project
   * database there are none.
   */
  assessShapeMisfits: ProjectShapeMisfitDatabaseAssessmentV1;
  /** The rename questions of a transition to `target`, read as `assessShapeMisfits` reads. */
  assessShapeRenames: ProjectShapeRenameAssessmentV1;
  /** Both, in one snapshot on one connection, read as `assessShapeMisfits` reads. */
  assessShapeTransition: ProjectShapeTransitionDatabaseAssessmentV1;
  /** See {@link ProjectLocalProcessLifecycle.acknowledgedShapeActivation}. */
  acknowledgedShapeActivation?(): Promise<AcknowledgedShapeActivationV1 | undefined>;
}

export interface ProjectPgliteLifecycleOptions extends PgliteInfrastructureOptions {
  readonly verifyServing?: boolean;
  readonly installationEpochIdentity?: string | (() => string);
  readonly publicationAt: LocalProcessAdapterOptions["publicationAt"];
  readonly portForGeneration: (generation: number) => number;
  /** See `LocalProcessAdapterOptions.environmentPath`. */
  readonly environmentPath?: string;
  /** See `LocalProcessAdapterOptions.userAssertion`. */
  readonly userAssertion?: LocalProcessAdapterOptions["userAssertion"];
  /** See `LocalProcessAdapterOptions.runtimeOnlyPackages`. */
  readonly runtimeOnlyPackages?: () => Promise<readonly string[]>;
  readonly processTenantId?: string;
  readonly serverHostChildEntryPath?: string;
  /** See `LocalProcessAdapterOptions.acceptedRowRules`. */
  readonly acceptedRowRules?: LocalProcessAdapterOptions["acceptedRowRules"];
  /** See `LocalProcessAdapterOptions.acceptedRenames`. */
  readonly acceptedRenames?: LocalProcessAdapterOptions["acceptedRenames"];
  readonly processDependencies?: Partial<LocalProcessAdapterDependencies>;
  readonly onHostProcessCreated?: (processId: number) => void;
  /** See `LocalProcessAdapterOptions.onHostGateOpened`. */
  readonly onHostGateOpened?: () => void;
  /** See `LocalProcessAdapterOptions.onHandlerFailure`. */
  readonly onHandlerFailure?: LocalProcessAdapterOptions["onHandlerFailure"];
  readonly onRuntimeSuccessorActivated?: (
    disposition: RuntimeSuccessorExecutionDispositionV1,
    stateReset?: RuntimeSuccessorStateResetV1,
  ) => void;
  readonly lifecycleStore?: import("./project-lifecycle.js").ProjectLifecycleStore;
  readonly infrastructure?: PgliteInfrastructurePort;
  readonly processLifecycle?: ProjectLocalProcessLifecycle;
}

/** Project owner for one persistent PGlite worker and all borrowing app generations. */
export function createProjectPgliteLifecycle(
  options: ProjectPgliteLifecycleOptions,
): ProjectPgliteLifecycle {
  const infrastructure = options.infrastructure ?? new PgliteInfrastructure(options);
  // A native worker this lifecycle creates starts beside its first host launch (`FreshPgliteV1`).
  const launchesBesideStart =
    options.processLifecycle === undefined && infrastructure instanceof PgliteInfrastructure;
  /** A created database's start not yet joined by a reconcile. */
  let freshStart: FreshPgliteV1 | undefined;
  /** The start the running reconcile joined, until its first candidate takes it. */
  let handedStart: FreshPgliteV1 | undefined;
  const processLifecycle =
    options.processLifecycle ??
    createProjectLocalProcessLifecycle({
      project: options.project,
      lease: options.lease,
      publicationAt: options.publicationAt,
      verifyServing: options.verifyServing,
      portForGeneration: options.portForGeneration,
      ...(options.environmentPath === undefined
        ? {}
        : { environmentPath: options.environmentPath }),
      ...(options.userAssertion === undefined ? {} : { userAssertion: options.userAssertion }),
      ...(options.runtimeOnlyPackages === undefined
        ? {}
        : { runtimeOnlyPackages: options.runtimeOnlyPackages }),
      ...(options.installationEpochIdentity === undefined
        ? {}
        : { installationEpochIdentity: options.installationEpochIdentity }),
      ...(options.processTenantId === undefined
        ? {}
        : { processTenantId: options.processTenantId }),
      ...(options.serverHostChildEntryPath === undefined
        ? {}
        : { serverHostChildEntryPath: options.serverHostChildEntryPath }),
      ...(options.acceptedRowRules === undefined
        ? {}
        : { acceptedRowRules: options.acceptedRowRules }),
      ...(options.acceptedRenames === undefined
        ? {}
        : { acceptedRenames: options.acceptedRenames }),
      ...(options.processDependencies === undefined
        ? {}
        : { dependencies: options.processDependencies }),
      ...(options.onHostProcessCreated === undefined
        ? {}
        : { onHostProcessCreated: options.onHostProcessCreated }),
      ...(options.onHostGateOpened === undefined
        ? {}
        : { onHostGateOpened: options.onHostGateOpened }),
      ...(options.onHandlerFailure === undefined
        ? {}
        : { onHandlerFailure: options.onHandlerFailure }),
      ...(options.onRuntimeSuccessorActivated === undefined
        ? {}
        : { onRuntimeSuccessorActivated: options.onRuntimeSuccessorActivated }),
      ...(options.lifecycleStore === undefined ? {} : { lifecycleStore: options.lifecycleStore }),
      ...(options.mutationLeaseDependencies === undefined
        ? {}
        : { mutationLeaseDependencies: options.mutationLeaseDependencies }),
      // The native worker attaches to a live host; the browser store's composition attaches none.
      ...(infrastructure instanceof PgliteInfrastructure
        ? {
            attachableDatabase: true as const,
            ensurePglite: async () => {
              await infrastructure.ensure();
              workerStarted = true;
            },
            takeFreshPglite: () => {
              const taken = handedStart;
              handedStart = undefined;
              return taken;
            },
          }
        : {}),
      borrowedPglite: () => infrastructure.binding(),
      // A durable database, once created, stays attached: its stored files remain readable.
      pgliteRetained: async () => (await infrastructure.inspect()).status !== "absent",
      validateBorrowedPgliteManifest: (binding) => infrastructure.validateRetainedBinding(binding),
      resolveShapeActivationRefs: (entities, refs, renames) =>
        infrastructure.withDatabasePort((port) =>
          resolveProjectServiceShapeActivationRefs(port, entities, refs, renames),
        ),
    });
  const wrapperKey = `pglite-profile:${
    options.store?.serializationKey ??
    `fs:${resolve(pgliteInfrastructureStatePath(options.project.karstDirectory))}`
  }`;
  const recoverUnavailableWorker = async (
    observed?: Awaited<ReturnType<PgliteInfrastructurePort["inspect"]>>,
  ): Promise<void> => {
    const status = observed ?? (await infrastructure.inspect());
    if (
      status.status === "launching" ||
      status.status === "unavailable" ||
      status.status === "stopped"
    ) {
      const application = await processLifecycle.inspect();
      if (!application.ok) {
        throw new TypeError(
          `PGlite worker replacement cannot prove borrower state: ${application.message}`,
        );
      }
      if (
        application.status === "active" &&
        application.active !== undefined &&
        (processLifecycle.borrowsPglite?.(application.active) ?? true)
      ) {
        const stopped = await processLifecycle.stop({ deliveryAlreadyOrdered: true });
        if (!stopped.ok) throw new Error(stopped.message);
      }
      if (status.status === "launching" || status.status === "unavailable") {
        await infrastructure.stop();
      }
    }
  };
  // Spares a background start once this lifecycle started the worker; reconcile still proves it.
  let workerStarted = false;
  /**
   * Starts the worker when the project database exists or the accepted image needs it. A
   * client-only image without an existing database starts none (`[HUMAN]` 2026-10-09).
   */
  const startNeededDatabase = async (
    receipt: ProjectPublicationReceipt | undefined,
  ): Promise<void> => {
    const status = await infrastructure.inspect();
    if (
      status.status === "absent" &&
      (receipt === undefined || !publicationNeedsProjectDatabase(receipt))
    )
      return;
    const starting = status.status !== "ready";
    if (starting) publishEditStage("database-start-requested");
    await recoverUnavailableWorker(status);
    await infrastructure.ensure();
    workerStarted = true;
    if (starting) publishEditStage("database-ready");
  };
  /**
   * `startNeededDatabase`, except that a database this lifecycle creates (none existed) on a native
   * worker is not awaited: its start is returned once the worker's launch is recorded, and the
   * reconcile that joins it launches its host while the worker starts. A start that fails is dropped,
   * so the next reconcile starts the worker again.
   */
  const startDatabase = async (
    receipt: ProjectPublicationReceipt | undefined,
  ): Promise<FreshPgliteV1 | undefined> => {
    if (freshStart !== undefined) return freshStart;
    // A running worker this process launched has nothing to start or recover. A dead one, its exit
    // seen or not, has no live binding, nor has one after a failed reconcile: those probe.
    if ((await infrastructure.liveBinding?.()) !== undefined) return undefined;
    if (
      !launchesBesideStart ||
      receipt === undefined ||
      !publicationNeedsProjectDatabase(receipt) ||
      (await infrastructure.inspect()).status !== "absent"
    ) {
      await startNeededDatabase(receipt);
      return undefined;
    }
    publishEditStage("database-start-requested");
    let launching!: (binding: BorrowedPgliteBindingV1) => void;
    const launched = new Promise<BorrowedPgliteBindingV1>((resolve) => {
      launching = resolve;
    });
    const ready = infrastructure.ensure(launching).then(() => {
      publishEditStage("database-ready");
    });
    ready.catch(() => {
      if (freshStart?.ready === ready) freshStart = undefined;
    });
    const binding = await Promise.race([launched, ready.then(() => undefined)]);
    // Ready without a launch of its own: another caller started the worker first.
    if (binding === undefined) return undefined;
    freshStart = Object.freeze({ binding, ready });
    return freshStart;
  };
  const inspectMarkedApplication = async (
    marker: ProjectPgliteStatusMarker,
  ): Promise<ProjectLifecycleInspectResult> => {
    if (marker.application.status !== "active" || marker.application.active === undefined) {
      return marker.application;
    }
    const observed =
      processLifecycle.observeActive === undefined
        ? "unproved"
        : await processLifecycle.observeActive(marker.application.active);
    const current = currentStatusMarker(wrapperKey);
    if (
      current?.token !== marker.token ||
      current.generation !== marker.generation ||
      current.application !== marker.application
    ) {
      return projectLifecycleFailure(
        "runtime-unproved",
        "PGlite lifecycle transition changed during application observation",
      );
    }
    return observed === "ready"
      ? marker.application
      : projectLifecycleFailure(
          "runtime-unproved",
          "PGlite lifecycle transition application is not ready",
        );
  };
  const inspectRecordedApplication = async (): Promise<ProjectLifecycleInspectResult> => {
    try {
      await recoverUnavailableWorker();
    } catch (error) {
      return projectLifecycleFailure(
        "runtime-unproved",
        `PGlite worker recovery failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return processLifecycle.inspect();
  };
  const reconcile = (
    publication: BoundProjectPublication,
    selector: ProjectPublicationActivationSelector,
    historical: boolean,
    deferRecords = false,
    whileActivating?: () => void,
    durable?: ProjectDurableGateV1,
  ): Promise<ProjectLifecycleReconcileResult> =>
    serialized(wrapperKey, async () => {
      const token = globalThis.crypto.randomUUID();
      const clearMarker = (): void => {
        const marker = PGLITE_STATUS_MARKERS.get(wrapperKey);
        if (marker?.token === token) PGLITE_STATUS_MARKERS.delete(wrapperKey);
      };
      const transitionObserver: ProjectLifecycleTransitionObserver = Object.freeze({
        clear: clearMarker,
        publish: (application: Extract<ProjectLifecycleInspectResult, { readonly ok: true }>) => {
          PGLITE_STATUS_MARKERS.set(
            wrapperKey,
            Object.freeze({
              token,
              generation: application.generation,
              application,
            }),
          );
        },
      });
      const startFailed = (error: unknown) =>
        projectLifecycleFailure(
          "runtime-unproved",
          `PGlite worker start failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      try {
        let fresh: FreshPgliteV1 | undefined;
        try {
          fresh = await startDatabase(publication.receipt);
        } catch (error) {
          return startFailed(error);
        }
        // This reconcile joins the start: its first candidate takes it.
        freshStart = undefined;
        handedStart = fresh;
        let result: ProjectLifecycleReconcileResult;
        try {
          result = historical
            ? await processLifecycle.reconcileHistorical!(
                publication,
                selector,
                transitionObserver,
                deferRecords,
              )
            : await processLifecycle.reconcileAccepted(
                publication,
                selector,
                transitionObserver,
                deferRecords,
                whileActivating,
                durable,
              );
        } catch (error) {
          infrastructure.forgetLive?.();
          throw error;
        } finally {
          handedStart = undefined;
        }
        // A worker that is up but does not serve fails the activation, not a probe: the next
        // reconcile probes it again.
        if (!result.ok) infrastructure.forgetLive?.();
        if (fresh === undefined) return result;
        try {
          await fresh.ready;
          workerStarted = true;
        } catch (error) {
          // The host launched beside the start was refused and removed; a failed removal says so.
          return !result.ok && result.reason === "candidate-cleanup-failed"
            ? result
            : startFailed(error);
        }
        return result;
      } finally {
        clearMarker();
      }
    });
  const admissionPublications = {
    tenantId: options.processTenantId ?? PRODUCTION_HOST_PROCESS_TENANT_ID,
    publicationAt: options.publicationAt,
  };
  /**
   * Admission's read of the realized database: `absent` without a project
   * database. It never stops or restarts the serving application.
   */
  const readAdmissionDatabase = async <T>(
    absent: T,
    read: (port: DatabasePort) => Promise<T>,
  ): Promise<T> => {
    const assess = () => infrastructure.withDatabasePort(read);
    const status = await infrastructure.inspect();
    if (status.status === "absent") return absent;
    if (status.status === "ready") {
      try {
        return await assess();
      } catch (error) {
        if ((await infrastructure.inspect()).status === "ready") throw error;
        throw projectDatabaseUnavailable("the project database stopped during the assessment");
      }
    }
    return serialized(wrapperKey, async () => {
      const current = await infrastructure.inspect();
      if (current.status === "absent") return absent;
      if (current.status === "stopped") {
        const application = await processLifecycle.inspect();
        if (
          !application.ok ||
          (application.status === "active" &&
            application.active !== undefined &&
            (processLifecycle.borrowsPglite?.(application.active) ?? true))
        ) {
          throw projectDatabaseUnavailable(
            "the project database is stopped while the application runs",
          );
        }
        await infrastructure.ensure();
        workerStarted = true;
      } else if (current.status !== "ready") {
        throw projectDatabaseUnavailable(`the project database worker is ${current.status}`);
      }
      return assess();
    });
  };
  return Object.freeze({
    ...(processLifecycle.deliveryKey === undefined
      ? {}
      : { deliveryKey: processLifecycle.deliveryKey }),
    ...(processLifecycle.assertActivationCurrent === undefined
      ? {}
      : { assertActivationCurrent: processLifecycle.assertActivationCurrent }),
    ...(processLifecycle.settleBroadcast === undefined
      ? {}
      : { settleBroadcast: processLifecycle.settleBroadcast }),
    ...(processLifecycle.recoverHostLoss === undefined
      ? {}
      : { recoverHostLoss: processLifecycle.recoverHostLoss }),
    ...(processLifecycle.reportHostLoss === undefined
      ? {}
      : { reportHostLoss: processLifecycle.reportHostLoss }),
    ...(processLifecycle.onHostRecovered === undefined
      ? {}
      : { onHostRecovered: processLifecycle.onHostRecovered }),
    inspectSnapshot: () => processLifecycle.inspectSnapshot?.() ?? processLifecycle.inspect(),
    inspect: async () => {
      const marker = currentStatusMarker(wrapperKey);
      if (marker !== undefined) return inspectMarkedApplication(marker);
      if (PGLITE_INFRASTRUCTURE_TAILS.has(wrapperKey)) {
        return projectLifecycleFailure(
          "runtime-unproved",
          "PGlite lifecycle transition is not yet eligible for recorded status",
        );
      }
      return serialized(wrapperKey, inspectRecordedApplication);
    },
    inspectSettled: () => serialized(wrapperKey, inspectRecordedApplication),
    ...(processLifecycle.readActiveRecord === undefined
      ? {}
      : {
          readActiveRecord: () =>
            serialized(wrapperKey, () => processLifecycle.readActiveRecord!()),
        }),
    reconcileAccepted: (
      publication: BoundProjectPublication,
      selector: ProjectPublicationActivationSelector,
      _observer?: ProjectLifecycleTransitionObserver,
      deferRecords = false,
      whileActivating?: () => void,
      durable?: ProjectDurableGateV1,
    ) => reconcile(publication, selector, false, deferRecords, whileActivating, durable),
    reconcileHistorical: (
      publication: BoundProjectPublication,
      selector: ProjectPublicationActivationSelector,
      _observer?: ProjectLifecycleTransitionObserver,
      deferRecords = false,
    ) => reconcile(publication, selector, true, deferRecords),
    // An existing database starts for the read; an absent one has no committed activation.
    committedActivation: () =>
      serialized(wrapperKey, async () => {
        if ((await infrastructure.inspect()).status === "absent") return null;
        await startNeededDatabase(undefined);
        return processLifecycle.committedActivation!();
      }),
    async stop() {
      await awaitProjectDelivery(processLifecycle.deliveryKey ?? processLifecycle);
      return serialized(wrapperKey, async () => {
        const processResult = await processLifecycle.stop({ deliveryAlreadyOrdered: true });
        if (!processResult.ok) return processResult;
        workerStarted = false;
        // The worker stop below waits for an unjoined start; a later reconcile starts it again.
        freshStart = undefined;
        try {
          await infrastructure.stop();
        } catch (error) {
          return projectLifecycleFailure(
            "runtime-unproved",
            `PGlite worker stop failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return processResult;
      });
    },
    withDatabaseCleanup<T>(
      operation: (evidence: ProjectDatabaseCleanupLifecycleEvidenceV1) => Promise<T>,
    ) {
      return serialized(wrapperKey, () => processLifecycle.withDatabaseCleanup(operation));
    },
    withDatabasePort: <T>(operation: (port: DatabasePort) => Promise<T>) =>
      infrastructure.withDatabasePort(operation),
    inspectDatabaseState: async () => {
      const marker = currentStatusMarker(wrapperKey);
      // Inspecting would queue behind the lifecycle work, and status reads do not wait for it. The
      // worker may be starting, up or dead, so this claims none of them.
      if (marker !== undefined || PGLITE_INFRASTRUCTURE_TAILS.has(wrapperKey)) return "preparing";
      const state = await infrastructure.inspect();
      if (state.status === "absent") return "configured-not-started";
      return state.status === "ready" ? "running" : "stopped";
    },
    prepareDatabase(receipt?: ProjectPublicationReceipt) {
      if (workerStarted || freshStart !== undefined) return;
      void serialized(wrapperKey, () => startDatabase(receipt)).catch(() => undefined);
    },
    /**
     * Restore admission reads the realized database; it never stops or restarts the serving
     * application. A ready worker is read without the lifecycle lock, so status reads during the
     * assessment stay ordinary. A stopped worker starts only while no application borrows it.
     */
    assessShapeMisfits: (
      target: readonly EntityStatement[],
      signal: AbortSignal,
      renames?: readonly ShapeRename[],
      removedData?: "retain" | "delete",
    ) =>
      readAdmissionDatabase(Object.freeze([]) as readonly AssessedShapeMisfit[], (port) =>
        assessPublishedProjectShapeMisfits({
          ...admissionPublications,
          port,
          target,
          ...(renames === undefined ? {} : { renames }),
          ...(removedData === undefined ? {} : { removedData }),
          signal,
        }),
      ),
    assessShapeRenames: (
      target: readonly EntityStatement[],
      renames: ProjectShapeRenameInputV1,
      signal: AbortSignal,
    ) =>
      readAdmissionDatabase(NO_SHAPE_RENAMES, (port) =>
        assessPublishedProjectShapeRenames({
          ...admissionPublications,
          port,
          target,
          renames,
          signal,
        }),
      ),
    assessShapeTransition: (
      target: readonly EntityStatement[],
      renames: ProjectShapeTransitionReadInputV1,
      signal: AbortSignal,
      removedData?: "retain" | "delete",
    ) =>
      readAdmissionDatabase(NO_SHAPE_TRANSITION_READ, (port) =>
        assessPublishedProjectShapeTransition({
          ...admissionPublications,
          port,
          target,
          renames,
          ...(removedData === undefined ? {} : { removedData }),
          ...(processLifecycle.shapeStorageRead === undefined
            ? {}
            : { noteRealized: processLifecycle.shapeStorageRead() }),
          signal,
        }),
      ),
    ...(processLifecycle.acknowledgedShapeActivation === undefined
      ? {}
      : {
          acknowledgedShapeActivation: () => processLifecycle.acknowledgedShapeActivation!(),
        }),
    prepareEarlyCandidate: (
      publication: Parameters<ProjectLocalProcessLifecycle["prepareEarlyCandidate"]>[0],
    ) => processLifecycle.prepareEarlyCandidate(publication),
    discardEarlyCandidate: (
      publicationRef: Parameters<ProjectLocalProcessLifecycle["discardEarlyCandidate"]>[0],
    ) => processLifecycle.discardEarlyCandidate(publicationRef),
    applyPreview: (...args: Parameters<ProjectLocalProcessLifecycle["applyPreview"]>) =>
      processLifecycle.applyPreview(...args),
    previewBasis: (...args: Parameters<ProjectLocalProcessLifecycle["previewBasis"]>) =>
      processLifecycle.previewBasis(...args),
    abortPreview: (epoch: string) => processLifecycle.abortPreview(epoch),
    onPreviewEnded: (...args: Parameters<ProjectLocalProcessLifecycle["onPreviewEnded"]>) =>
      processLifecycle.onPreviewEnded(...args),
    applyEnvironment: (...args: Parameters<ProjectLocalProcessLifecycle["applyEnvironment"]>) =>
      processLifecycle.applyEnvironment(...args),
  });
}

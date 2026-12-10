import { constants } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { workMark, workSpan, workTimedAsync } from "@karst/crypto/work";
import type { ChildChannels, ProcessIdentity, ProcessIdentityRecord } from "@karst/os";
import { createNodeChildChannels, nodeOwnedDirectory, nodeProcessIdentity } from "@karst/os/node";
import {
  awaitPGliteWorkerGate,
  closePGliteWorkerReadiness,
  PGLITE_WORKER_CHANNELS,
  pgliteWorkerLifeline,
  writePGliteWorkerLaunchOwnerNotice,
  writePGliteWorkerReadiness,
} from "./pglite-worker-channels.js";
import { restorePGliteDataTemplate } from "./pglite-data-template.js";
import { createServiceIdleV1, trimFreeMalloc } from "./service-idle.js";
import {
  ownPGliteWorkerBinding,
  startPGliteWorkerServer,
  type PGliteWorkerBindingV1,
} from "./pglite-transport.js";
import type { UnixSocketFileIdentity } from "./unix-socket.js";

/**
 * Opening PGlite and serving its first queries leave 40-75 MiB of free glibc malloc, mostly from
 * V8's optimizing compile of `pglite.wasm`; the compile after the open finishes within about a
 * second. Once the database has had no operation for this long, the worker returns that memory
 * with `malloc_trim` (`service-idle.ts`). Short, so a database queried every few seconds still
 * finds a gap.
 */
export const PGLITE_IDLE_MS = 5_000;

export interface PGliteWorkerStartupEnvelopeV1 {
  readonly revision: 1;
  readonly dataDir: string;
  readonly socketsDirectory: string;
  readonly socketPath: string;
  readonly launchOwnerPath: string;
  readonly readinessPath: string;
  readonly binding: PGliteWorkerBindingV1;
  /** Absolute per-user template directory; absent, PGlite creates a fresh database itself. */
  readonly dataTemplateDirectory?: string;
}

export interface PGliteWorkerLaunchOwnerV1 {
  readonly revision: 1;
  readonly kind: "pglite-worker-launch-owner";
  readonly binding: PGliteWorkerBindingV1;
  readonly processId: number;
  readonly startTime: string;
  readonly executable: Readonly<{
    readonly path: string;
    readonly identity: Readonly<{
      readonly dev: number;
      readonly ino: number;
      readonly mode: number;
    }>;
  }>;
}

export interface PGliteWorkerReadyV1 {
  readonly revision: 1;
  readonly kind: "pglite-worker-ready";
  readonly binding: PGliteWorkerBindingV1;
  readonly socketPath: string;
  readonly socketPublication: Readonly<{
    readonly socketIdentity: UnixSocketFileIdentity;
    readonly privateDirectory: string;
    readonly privateDirectoryIdentity: UnixSocketFileIdentity;
    readonly backingPath: string;
    readonly backingIdentity: UnixSocketFileIdentity;
  }>;
  readonly processId: number;
}

function exactRecord(
  value: unknown,
  keys: readonly string[],
  at: string,
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const row = value as Record<string, unknown>;
  if (
    keys.some((key) => !Object.hasOwn(row, key)) ||
    Object.keys(row).some((key) => !keys.includes(key) && !optional.includes(key))
  )
    throw new TypeError(`${at} has an invalid shape`);
  return row;
}

function pathField(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`${at} is invalid`);
  return value;
}

export function ownPGliteWorkerStartupEnvelope(value: unknown): PGliteWorkerStartupEnvelopeV1 {
  const row = exactRecord(
    value,
    [
      "revision",
      "dataDir",
      "socketsDirectory",
      "socketPath",
      "launchOwnerPath",
      "readinessPath",
      "binding",
    ],
    "PGlite worker startup envelope",
    ["dataTemplateDirectory"],
  );
  if (row.revision !== 1) throw new TypeError("PGlite worker startup revision is invalid");
  const dataTemplateDirectory =
    row.dataTemplateDirectory === undefined
      ? undefined
      : pathField(row.dataTemplateDirectory, "PGlite worker data template directory");
  if (dataTemplateDirectory !== undefined && !isAbsolute(dataTemplateDirectory)) {
    throw new TypeError("PGlite worker data template directory is not absolute");
  }
  return Object.freeze({
    revision: 1,
    dataDir: pathField(row.dataDir, "PGlite worker data directory"),
    socketsDirectory: pathField(row.socketsDirectory, "PGlite worker sockets directory"),
    socketPath: pathField(row.socketPath, "PGlite worker socket path"),
    launchOwnerPath: pathField(row.launchOwnerPath, "PGlite worker launch-owner path"),
    readinessPath: pathField(row.readinessPath, "PGlite worker readiness path"),
    binding: ownPGliteWorkerBinding(row.binding),
    ...(dataTemplateDirectory === undefined ? {} : { dataTemplateDirectory }),
  });
}

/** Unavailable or malformed identity refuses with the same text either way. */
function launchOwnerIdentity(processIdentity: ProcessIdentity): ProcessIdentityRecord {
  let identity: ProcessIdentityRecord | null;
  try {
    identity = processIdentity.self();
  } catch (error) {
    if (error instanceof TypeError) {
      throw new TypeError("PGlite worker process identity is malformed", { cause: error });
    }
    throw error;
  }
  if (identity === null) throw new TypeError("PGlite worker process identity is malformed");
  return identity;
}

/** Publishes the worker's `launch-owner.json`. Exported for the byte-format proof. */
export async function publishLaunchOwner(
  startup: PGliteWorkerStartupEnvelopeV1,
  processIdentity: ProcessIdentity = nodeProcessIdentity,
): Promise<PGliteWorkerLaunchOwnerV1> {
  const identity = launchOwnerIdentity(processIdentity);
  const owner: PGliteWorkerLaunchOwnerV1 = Object.freeze({
    revision: 1,
    kind: "pglite-worker-launch-owner",
    binding: startup.binding,
    processId: identity.processId,
    startTime: identity.startTime,
    executable: Object.freeze({
      path: identity.executable.path,
      identity: Object.freeze({
        dev: identity.executable.identity.dev,
        ino: identity.executable.identity.ino,
        mode: identity.executable.identity.mode,
      }),
    }),
  });
  const directory = await nodeOwnedDirectory.openPath(
    dirname(startup.launchOwnerPath),
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    const file = await nodeOwnedDirectory.open(
      directory,
      basename(startup.launchOwnerPath),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(`${JSON.stringify(owner)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await directory.sync();
  } finally {
    await directory.close();
  }
  return owner;
}

async function publishReadiness(
  startup: PGliteWorkerStartupEnvelopeV1,
  ready: PGliteWorkerReadyV1,
): Promise<void> {
  const directory = await nodeOwnedDirectory.openPath(
    dirname(startup.readinessPath),
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    const file = await nodeOwnedDirectory.open(
      directory,
      basename(startup.readinessPath),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(`${JSON.stringify(ready)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export interface PGliteWorkerDependencies {
  readonly processIdentity: ProcessIdentity;
  readonly channels: ChildChannels;
}

export async function runPGliteWorker(
  argv: readonly string[],
  dependencies: PGliteWorkerDependencies = {
    processIdentity: nodeProcessIdentity,
    channels: createNodeChildChannels(PGLITE_WORKER_CHANNELS),
  },
): Promise<void> {
  // Node boot plus this bundle's module evaluation, measured from the process time origin.
  workSpan("pglite.worker.boot", performance.now());
  const [marker, startupPath] = argv;
  if (marker !== "--pglite-worker" || startupPath === undefined || argv.length !== 2) {
    throw new TypeError("PGlite worker launch arguments are invalid");
  }
  const startup = ownPGliteWorkerStartupEnvelope(
    JSON.parse(await readFile(startupPath, "utf8")) as unknown,
  );
  const lifeline = pgliteWorkerLifeline(dependencies.channels);
  lifeline.resume();
  let parentLost = false;
  const parentLoss = new Promise<"parent-lost">((resolve) => {
    const lost = (): void => {
      parentLost = true;
      resolve("parent-lost");
    };
    lifeline.once("end", lost);
    lifeline.once("error", lost);
  });
  // Module evaluation touches no data; overlap it with launch admission.
  void import("@electric-sql/pglite").catch(() => undefined);
  let server: Awaited<ReturnType<typeof startPGliteWorkerServer>> | undefined;
  try {
    const owner = await workTimedAsync("pglite.worker.launch-owner", () =>
      publishLaunchOwner(startup, dependencies.processIdentity),
    );
    writePGliteWorkerLaunchOwnerNotice(dependencies.channels, owner.processId);
    await workTimedAsync("pglite.worker.gate", () =>
      awaitPGliteWorkerGate(dependencies.channels, startup.binding.token),
    );
    if (parentLost || lifeline.readableEnded || lifeline.destroyed) {
      throw new Error("PGlite worker launch parent disappeared during admission");
    }
    if (startup.dataTemplateDirectory !== undefined) {
      const templateDirectory = startup.dataTemplateDirectory;
      const outcome = await workTimedAsync("pglite.worker.template", () =>
        restorePGliteDataTemplate({
          dataDirectory: resolve(startup.dataDir),
          templateDirectory,
        }),
      );
      workMark("pglite.worker.template", { outcome });
    }
    // Portable startup paths can exceed the Unix address limit before resolution.
    server = await startPGliteWorkerServer({
      ...startup,
      socketsDirectory: resolve(startup.socketsDirectory),
      socketPath: resolve(startup.socketPath),
      idle: createServiceIdleV1({ idleMs: PGLITE_IDLE_MS, onIdle: trimFreeMalloc }),
    });
    if (server.socketPublication === undefined) {
      throw new TypeError("Node PGlite worker did not publish an owned socket");
    }
    const ready: PGliteWorkerReadyV1 = Object.freeze({
      revision: 1,
      kind: "pglite-worker-ready",
      binding: startup.binding,
      socketPath: startup.socketPath,
      socketPublication: {
        ...server.socketPublication,
        privateDirectory: relative(process.cwd(), server.socketPublication.privateDirectory),
        backingPath: relative(process.cwd(), server.socketPublication.backingPath),
      },
      processId: launchOwnerIdentity(dependencies.processIdentity).processId,
    });
    await workTimedAsync("pglite.worker.readiness", async () => {
      await publishReadiness(startup, ready);
      writePGliteWorkerReadiness(dependencies.channels, ready);
    });
    const outcome = await Promise.race([
      parentLoss,
      server.failed.then((error) => ({ error }) as const),
    ]);
    if (typeof outcome === "object") throw outcome.error;
  } finally {
    try {
      await server?.close();
    } finally {
      lifeline.destroy();
      closePGliteWorkerReadiness(dependencies.channels);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runPGliteWorker(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "PGlite worker refused");
    process.exitCode = 1;
  });
}

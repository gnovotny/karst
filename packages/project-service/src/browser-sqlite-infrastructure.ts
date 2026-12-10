import { join, relative } from "node:path";

import { nodeDuplexChannel } from "@karst/os/node";
import { SQLITE_STORE_DATABASE_PATH, SQLITE_STORE_NAME } from "@karst/os/sqlite-worker-protocol";

import { canonicalDigest, type AtomicEnvelopeCodec } from "./atomic-store.js";
import {
  BrowserPGliteStateStore,
  type BrowserStoreRegistry,
} from "./browser-pglite-state-store.js";
import { openBrowserSqliteRemote, type BrowserSqliteRemote } from "./browser-sqlite-remote.js";
import { ownPGliteWorkerBinding } from "./pglite-protocol.js";
import {
  ownBorrowedSqliteBinding,
  type BorrowedSqliteBindingV1,
  type BorrowedSqliteBrowserStoreBindingV1,
} from "./pglite-runtime-manifest.js";
import { startPGliteWorkerServer, type RunningPGliteWorkerServer } from "./pglite-transport.js";
import { parseProjectInstanceId, type ProjectInstanceId } from "./project-lifecycle.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import { startPublishedBrowserChannel } from "./published-channel.js";

const REGISTRY: BrowserStoreRegistry = Object.freeze({
  name: "karst_browser_sqlite_registry_v1",
  component: "browser-sqlite-registry",
});

/**
 * Identity survives here and nowhere else: `project-instance.json` is on memory `/workspace` and is
 * re-minted each boot, so passing its id would refuse this store's own file as `other-project`. The
 * registry is also this host's retained manifest, so `retained` is what tells a store that lost its
 * file from a project that never had one. The live Worker is this process's memory, not a record:
 * a boot finds none, and the Worker's lock excludes any other.
 */
export interface BrowserSqliteRegistryRecord {
  readonly revision: 1;
  readonly projectRoot: ".";
  readonly projectInstanceId: ProjectInstanceId;
  readonly storeName: string;
  readonly retained: boolean;
}

function ownRecord(value: unknown): BrowserSqliteRegistryRecord {
  const row = value as Record<string, unknown> | null;
  const projectId = parseProjectInstanceId(row?.projectInstanceId);
  if (
    row === null ||
    Object.keys(row).length !== 5 ||
    row.revision !== 1 ||
    row.projectRoot !== "." ||
    !projectId.ok ||
    typeof row.storeName !== "string" ||
    !SQLITE_STORE_NAME.test(row.storeName) ||
    typeof row.retained !== "boolean"
  ) {
    throw new TypeError("browser SQLite registry record is invalid");
  }
  return Object.freeze({
    revision: 1,
    projectRoot: ".",
    projectInstanceId: projectId.value,
    storeName: row.storeName,
    retained: row.retained,
  });
}

const CODEC: AtomicEnvelopeCodec<BrowserSqliteRegistryRecord> = Object.freeze({
  format: 1,
  kind: "browser-project-sqlite-registry",
  maxBytes: 4_000,
  own: ownRecord,
});

/** This project's registry record: the service's own and the kind-change inspection's. */
export const browserSqliteRegistry = (
  projectRoot: string,
): BrowserPGliteStateStore<BrowserSqliteRegistryRecord> =>
  new BrowserPGliteStateStore(projectRoot, CODEC, REGISTRY);

const resourceDigest = (record: BrowserSqliteRegistryRecord): `b3:${string}` =>
  canonicalDigest({
    revision: 1,
    projectRoot: record.projectRoot,
    projectInstanceId: record.projectInstanceId,
    storeName: record.storeName,
  });

const hex = (): string => globalThis.crypto.randomUUID().replaceAll("-", "");

/**
 * The Worker a stop left to end with the process, by registry. `karst start` restarts in one process
 * and each start builds a new infrastructure, so the next open of the store terminates it.
 */
const LEFT_TO_EXIT = new Map<string, BrowserSqliteRemote>();

interface LiveStore {
  readonly binding: BorrowedSqliteBrowserStoreBindingV1;
  readonly remote: BrowserSqliteRemote;
  readonly server: RunningPGliteWorkerServer;
}

export interface BrowserSqliteInfrastructureOptions {
  readonly project: ValidatedProjectRoot;
  readonly readinessTimeoutMs?: number;
}

/**
 * A browser project's store, serving's (`browser-store-port.ts`): the dedicated Worker that owns its
 * OPFS files for the service's whole life, and the frame server over it, whose clients are every host
 * child and authoring's reads alike. Authoring verified its lease before asking it to open. A store
 * whose Worker or server failed ends, so the next `binding()` opens a fresh one from the files: the
 * new token gives the next activation a fresh host.
 */
export class BrowserSqliteInfrastructure {
  readonly #project: ValidatedProjectRoot;
  readonly #store: BrowserPGliteStateStore<BrowserSqliteRegistryRecord>;
  readonly #socketPath: string;
  readonly #timeoutMs: number;
  #tail: Promise<unknown> = Promise.resolve();
  #live: LiveStore | undefined;
  #incarnation = 0;

  constructor(options: BrowserSqliteInfrastructureOptions) {
    this.#project = options.project;
    this.#store = browserSqliteRegistry(options.project.root);
    this.#socketPath = join(options.project.socketsDirectory, "sqlite.sock");
    // The Worker's own waits for a held store (5 s) and its first load both run inside this. It
    // also bounds how long ending a store waits on a Worker that does not answer.
    this.#timeoutMs = options.readinessTimeoutMs ?? 30_000;
  }

  #serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(operation, operation);
    this.#tail = result.catch(() => undefined);
    return result;
  }

  /** Written before the first open, so the Worker never claims a file under an id that was not kept. */
  async #initial(): Promise<BrowserSqliteRegistryRecord> {
    const projectId = parseProjectInstanceId(`local-app:${hex()}`);
    if (!projectId.ok) throw new TypeError("browser SQLite project id could not be minted");
    const record = ownRecord({
      revision: 1,
      projectRoot: ".",
      projectInstanceId: projectId.value,
      storeName: `.karst-sqlite-${hex()}`,
      retained: false,
    });
    if ((await this.#store.createNew(record)).kind === "created") return record;
    const existing = await this.#store.read();
    if (existing === null) throw new TypeError("browser SQLite registry creation was not durable");
    return existing;
  }

  /**
   * Closes the store and answers whether its Worker closed. A refused close terminates the Worker and
   * rejects, so a stop reports it. A Worker that does not answer within the bound is terminated and this
   * answers false, which a stop does not report: a statement that outlasts the bound is not a failed
   * store, and terminating is crash-safe (the next open drops the WAL's torn frames, and nothing it
   * discards was acknowledged).
   */
  async #close(live: LiveStore): Promise<boolean> {
    const closing = live.server.close().then(() => true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed: boolean;
    try {
      closed = await Promise.race([
        closing,
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), this.#timeoutMs);
        }),
      ]);
    } catch (error) {
      live.remote.terminate();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    if (closed) return true;
    live.remote.terminate();
    // The terminate failed everything pending, so what the close still waited on ends now.
    await closing.catch(() => undefined);
    return false;
  }

  async #end(live: LiveStore): Promise<void> {
    await this.#close(live);
    live.remote.terminate();
  }

  /** On the queue, so a reopen finds the old channel gone. */
  #retire(live: LiveStore): void {
    if (this.#live !== live) return;
    this.#live = undefined;
    void this.#serialized(() => this.#end(live)).catch(() => undefined);
  }

  async #open(): Promise<BorrowedSqliteBrowserStoreBindingV1> {
    LEFT_TO_EXIT.get(this.#store.path)?.terminate();
    LEFT_TO_EXIT.delete(this.#store.path);
    const record = (await this.#store.read()) ?? (await this.#initial());
    const token = hex();
    const incarnation = String((this.#incarnation += 1));
    const socketPath = relative(this.#project.root, this.#socketPath);
    const worker = ownPGliteWorkerBinding({
      revision: 1,
      projectInstanceId: record.projectInstanceId,
      incarnation,
      token,
      manifestDigest: canonicalDigest({
        revision: 1,
        resourceManifestDigest: resourceDigest(record),
        incarnation,
        token,
        socketPath,
      }),
    });
    const binding = ownBorrowedSqliteBinding({
      kind: "sqlite-browser-store",
      storeName: record.storeName,
      projectInstanceId: record.projectInstanceId,
      resourceManifestDigest: resourceDigest(record),
      socketPath,
      worker,
    }) as BorrowedSqliteBrowserStoreBindingV1;
    const { SQLITE_BOOT_DDL } = await import("@karst/app-host/sqlite-browser-database");
    const remote = await openBrowserSqliteRemote({
      storeName: record.storeName,
      workerIdentity: token,
      projectInstanceId: record.projectInstanceId,
      retained: record.retained,
      bootDdl: SQLITE_BOOT_DDL,
      timeoutMs: this.#timeoutMs,
    });
    let server: RunningPGliteWorkerServer | undefined;
    try {
      server = await startPGliteWorkerServer({
        dataDir: record.storeName,
        socketPath: this.#socketPath,
        binding: worker,
        database: remote.database,
        bootDdl: "applied-at-open",
        failedSettlementKeepsServing: true,
        previewEndedByDatabase: true,
        publish: (onConnection) =>
          startPublishedBrowserChannel({
            channel: nodeDuplexChannel,
            socketPath: this.#socketPath,
            onConnection,
          }),
      });
      // From here a missing file is lost data. Before it, a boot that died finds the file by its id.
      if (!record.retained) {
        await this.#store.replace(record, ownRecord({ ...record, retained: true }));
      }
    } catch (error) {
      try {
        await server?.close();
      } finally {
        remote.terminate();
      }
      throw error;
    }
    const live: LiveStore = Object.freeze({ binding, remote, server });
    // Held before either can fire: a Worker that died during the open retires here too, not later as
    // a cached store. Either failure ends the store, so the next use reopens from the OPFS store.
    this.#live = live;
    void remote.stopped.then(() => this.#retire(live));
    void server.failed.then(() => this.#retire(live));
    return binding;
  }

  serving(): boolean {
    return this.#live !== undefined;
  }

  async inspect(): Promise<"absent" | "present"> {
    return (await this.#store.read())?.retained === true ? "present" : "absent";
  }

  binding(): Promise<BorrowedSqliteBrowserStoreBindingV1> {
    return this.#serialized(async () => this.#live?.binding ?? (await this.#open()));
  }

  async validateRetainedBinding(
    value: BorrowedSqliteBindingV1,
    fileRequired: boolean,
  ): Promise<void> {
    const binding = ownBorrowedSqliteBinding(value);
    const record = await this.#store.read();
    if (
      record !== null &&
      (binding.kind !== "sqlite-browser-store" ||
        binding.storeName !== record.storeName ||
        binding.projectInstanceId !== record.projectInstanceId ||
        binding.resourceManifestDigest !== resourceDigest(record))
    ) {
      throw new TypeError("retained SQLite binding differs from this project's store");
    }
    // A manifest that served proves there was a database. Starting empty here would hide lost data.
    if (fileRequired && record?.retained !== true) {
      const { SqliteDatabaseFileRefusal } = await import("@karst/app-host/sqlite-browser-database");
      throw new SqliteDatabaseFileRefusal(SQLITE_STORE_DATABASE_PATH, "absent");
    }
  }

  stop(): Promise<void> {
    return this.#serialized(async () => {
      const live = this.#live;
      if (live === undefined) return;
      this.#live = undefined;
      if (await this.#close(live)) {
        // A Worker that closed its store holds nothing, so it can end with the process. Terminating it
        // just before exit left the service process's own Worker a target that never answered, and a
        // wait only shrank that.
        live.remote.leaveToExit();
        LEFT_TO_EXIT.set(this.#store.path, live.remote);
      }
    });
  }
}

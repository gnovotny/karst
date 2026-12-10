import {
  browserStoreGlobals,
  browserStoreWorkerUrl,
  openBrowserStoreWorker,
} from "./browser-store-worker.js";
import { browserStorageQuotaExceeded, projectRuntimeFailed } from "./diagnostics.js";
import type { PGliteWorkerDatabase } from "./pglite-transport.js";

export class BrowserPGliteWriterError extends Error {
  readonly code = "KST_BROWSER_RUNTIME_DATABASE_LOCKED" as const;
  readonly fault = "system" as const;
  readonly params = Object.freeze({
    component: "browser-pglite" as const,
    reason: "lock-unavailable" as const,
  });
  readonly repair = Object.freeze({ id: "report-system-fault" as const, params: this.params });

  constructor() {
    super("KST_BROWSER_RUNTIME_DATABASE_LOCKED: browser PGlite writer lock is unavailable");
    this.name = "BrowserPGliteWriterError";
  }
}

/**
 * `storage`: an OPFS operation of the Worker's store failed, or the store's file tree was incomplete
 * at open; the Worker answers nothing more and the write it answers is not acknowledged.
 */
function remoteError(value: unknown, storage = false): Error {
  if (typeof value !== "object" || value === null) return new Error("browser PGlite worker failed");
  const row = value as Record<string, unknown>;
  if (row.code === "KST_BROWSER_RUNTIME_DATABASE_LOCKED") return new BrowserPGliteWriterError();
  const error = new Error(
    typeof row.message === "string" ? row.message : "browser PGlite worker failed",
  );
  if (row.name === "QuotaExceededError")
    return browserStorageQuotaExceeded("browser-pglite", error);
  if (storage) {
    const name = typeof row.name === "string" ? `${row.name}: ` : "";
    return projectRuntimeFailed("browser-pglite", `OPFS store failed: ${name}${error.message}`);
  }
  if (typeof row.code === "string") Object.assign(error, { code: row.code });
  if (typeof row.severity === "string") Object.assign(error, { severity: row.severity });
  if (typeof row.constraint === "string") Object.assign(error, { constraint: row.constraint });
  return error;
}

const PGLITE_WORKER_PATH = "providers/pglite-worker.mjs";

export interface BrowserPGliteRemote {
  readonly database: PGliteWorkerDatabase;
  /** Settles once the Worker is gone, including after a failed flush stopped it. */
  readonly stopped: Promise<void>;
  terminate(): void;
}

/** The guest-created Worker is the only PGlite writer; the service process retains only an RPC proxy. */
export async function openBrowserPGliteRemote(input: {
  readonly storeName: string;
  readonly workerIdentity: string;
  readonly timeoutMs: number;
}): Promise<BrowserPGliteRemote> {
  const worker = await openBrowserStoreWorker({
    label: "PGlite",
    workerPath: PGLITE_WORKER_PATH,
    start: { kind: "start", mode: "open", storeName: input.storeName },
    workerIdentity: input.workerIdentity,
    timeoutMs: input.timeoutMs,
    remoteError,
  });
  const { request, terminate } = worker;
  let nextTransaction = 0;
  const database: PGliteWorkerDatabase = {
    waitReady: Promise.resolve(),
    exec: (sql) => request("exec", { sql }),
    query: async (sql, params, options) =>
      (await request("query", { sql, params, options })) as Awaited<
        ReturnType<PGliteWorkerDatabase["query"]>
      >,
    async transaction<T>(callback: Parameters<PGliteWorkerDatabase["transaction"]>[0]): Promise<T> {
      const transaction = `t${++nextTransaction}`;
      await request("begin", { transaction });
      try {
        const result = await callback({
          query: async (sql, params, options) =>
            (await request("query", {
              transaction,
              sql,
              params,
              options,
            })) as Awaited<ReturnType<PGliteWorkerDatabase["query"]>>,
        });
        await request("commit", { transaction });
        return result as T;
      } catch (error) {
        await request("rollback", { transaction }).catch(() => undefined);
        throw error;
      }
    },
    async close() {
      if (worker.isStopped()) return;
      try {
        await request("close");
      } finally {
        terminate();
      }
    },
  };
  return Object.freeze({ database, stopped: worker.stopped, terminate });
}

/** A fresh Worker proves the old writer is gone before recovery. */
export async function probeBrowserPGliteStore(input: {
  readonly storeName: string;
  readonly timeoutMs: number;
}): Promise<void> {
  const browser = browserStoreGlobals("PGlite");
  const worker = new browser.Worker(
    browserStoreWorkerUrl("PGlite", PGLITE_WORKER_PATH, browser.location.href),
    { type: "module" },
  );
  const channel = new browser.MessageChannel();
  const port = channel.port1;
  let timer: ReturnType<typeof setTimeout>;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error("browser PGlite store operation timed out")),
        input.timeoutMs,
      );
      port.addEventListener("message", ({ data }) => {
        if (typeof data !== "object" || data === null) return;
        const row = data as Record<string, unknown>;
        if (row.kind === "startup-error") reject(remoteError(row.error, row.storage === true));
        else if (row.kind === "available") resolve();
      });
      worker.addEventListener("error", (event) =>
        reject(new Error(event.message ?? "browser PGlite worker crashed")),
      );
      port.start();
      worker.postMessage({ kind: "start", mode: "probe", storeName: input.storeName }, [
        channel.port2,
      ]);
    });
  } finally {
    clearTimeout(timer!);
    port.close();
    worker.terminate();
  }
}

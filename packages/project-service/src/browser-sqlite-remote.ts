import {
  decodeSqliteWorkerFailure,
  type SqliteWorkerFailure,
} from "@karst/os/sqlite-worker-protocol";

import { openBrowserStoreWorker } from "./browser-store-worker.js";
import { browserStorageQuotaExceeded, projectRuntimeFailed } from "./diagnostics.js";
import type {
  PGliteWorkerDatabase,
  PGliteWorkerQueryOptions,
  PGliteWorkerResult,
} from "./pglite-transport.js";

export class BrowserSqliteWriterError extends Error {
  readonly code = "KST_BROWSER_RUNTIME_DATABASE_LOCKED" as const;
  readonly fault = "system" as const;
  readonly params = Object.freeze({
    component: "browser-sqlite" as const,
    reason: "lock-unavailable" as const,
  });
  readonly repair = Object.freeze({ id: "report-system-fault" as const, params: this.params });

  constructor() {
    super("KST_BROWSER_RUNTIME_DATABASE_LOCKED: browser SQLite writer lock is unavailable");
    this.name = "BrowserSqliteWriterError";
  }
}

/**
 * `code`, the failure's name and `storage` say what the Worker reported. Anything else is a statement's
 * failure, which reaches the port as its driver's. `decodeSqliteWorkerFailure` rebuilds a refusal on
 * this side, since neither `instanceof` nor the vehicle failure's brand crosses the Worker's bundle.
 */
function remoteError(value: unknown, storage: boolean): Error {
  if (typeof value !== "object" || value === null) return new Error("browser SQLite worker failed");
  const failure = value as SqliteWorkerFailure;
  if (failure.code === "KST_BROWSER_RUNTIME_DATABASE_LOCKED") return new BrowserSqliteWriterError();
  if (failure.name === "QuotaExceededError") {
    return browserStorageQuotaExceeded("browser-sqlite", new Error(failure.message));
  }
  if (storage || failure.code === "KST_RUNTIME_OPERATION_FAILED") {
    const name = failure.name === undefined ? "" : `${failure.name}: `;
    return projectRuntimeFailed("browser-sqlite", `OPFS store failed: ${name}${failure.message}`);
  }
  return decodeSqliteWorkerFailure(failure);
}

export interface BrowserSqliteRemote {
  readonly database: PGliteWorkerDatabase;
  /** Settles once the Worker is gone, including after a storage failure stopped it. */
  readonly stopped: Promise<void>;
  terminate(): void;
  leaveToExit(): void;
}

/**
 * The guest-created Worker is the store's one owner and runs the shared SQLite core. This is the frame
 * server's database over its port. The Worker waits out a held store itself, so a readiness timeout
 * covers those waits, and only `KST_BROWSER_RUNTIME_DATABASE_LOCKED` after them reaches here.
 */
const SQLITE_WORKER_PATH = "providers/sqlite-worker.mjs";

export async function openBrowserSqliteRemote(input: {
  readonly storeName: string;
  readonly workerIdentity: string;
  readonly projectInstanceId: string;
  readonly retained: boolean;
  readonly bootDdl: string;
  readonly timeoutMs: number;
}): Promise<BrowserSqliteRemote> {
  const worker = await openBrowserStoreWorker({
    label: "SQLite",
    workerPath: SQLITE_WORKER_PATH,
    start: {
      kind: "start",
      mode: "open",
      storeName: input.storeName,
      projectInstanceId: input.projectInstanceId,
      retained: input.retained,
      bootDdl: input.bootDdl,
    },
    workerIdentity: input.workerIdentity,
    timeoutMs: input.timeoutMs,
    remoteError,
  });
  const { request, terminate, leaveToExit } = worker;
  let nextTransaction = 0;
  const query = async (
    transaction: string | undefined,
    sql: string,
    params: readonly unknown[] | undefined,
    options: PGliteWorkerQueryOptions | undefined,
  ): Promise<PGliteWorkerResult> =>
    (await request("query", {
      ...(transaction === undefined ? {} : { transaction }),
      sql,
      params: params ?? [],
      rowMode: options?.rowMode ?? "object",
      expectation: options?.expectation ?? "rows",
    })) as PGliteWorkerResult;
  const database: PGliteWorkerDatabase = {
    waitReady: Promise.resolve(),
    // The boot DDL travels in the start message, so the frame server applies none.
    exec: () => Promise.reject(new TypeError("the browser SQLite Worker has no exec")),
    query: (sql, params, options) => query(undefined, sql, params, options),
    async transaction<T>(
      callback: Parameters<PGliteWorkerDatabase["transaction"]>[0],
      options: Parameters<PGliteWorkerDatabase["transaction"]>[1],
    ): Promise<T> {
      const transaction = `t${++nextTransaction}`;
      await request("begin", {
        transaction,
        mode: options?.mode ?? "write",
        ...(options?.foreignKeys === undefined ? {} : { foreignKeys: options.foreignKeys }),
      });
      try {
        const result = await callback({
          query: (sql, params, statementOptions) =>
            query(transaction, sql, params, statementOptions),
          control: async (sql) => {
            await request("control", { transaction, sql });
          },
        });
        await request("commit", { transaction });
        return result as T;
      } catch (error) {
        await request("rollback", { transaction }).catch(() => undefined);
        throw error;
      }
    },
    async close() {
      if (!worker.isStopped()) await request("close");
    },
  };
  return Object.freeze({ database, stopped: worker.stopped, terminate, leaveToExit });
}

// The service process owns this guest-created dedicated Worker; OPFS synchronous access handles exist only in one.
// The browser lock covers PGlite's entire writer lifetime.
// Relative to this Worker's image URL, so the image Service Worker serves the selected version's PGlite.
const PGLITE_ENTRY = new URL("../node_modules/@electric-sql/pglite/dist/index.js", import.meta.url)
  .href;
const PGLITE_OPFS_ENTRY = new URL(
  "../node_modules/@electric-sql/pglite/dist/fs/opfs-ahp.js",
  import.meta.url,
).href;
// `browser-pglite-infrastructure.ts` mints the name of that OPFS root entry,
// and the writer lock is `karst/pglite/<32 hex>`, under `karst/` so the browser runtime's teardown
// waits for its release.
const STORE_NAME = /^opfs-ahp:\/\/\.karst-pglite-([0-9a-f]{32})$/;
// Appended to PGlite's default start parameters: initdb's 128 MB `shared_buffers` pool would become
// resident in wasm memory, which never shrinks. Equal to PGLITE_START_SETTINGS in
// packages/project-service/src/pglite-transport.ts (browser-pglite-quota.test.ts checks it).
export const PGLITE_START_SETTINGS = ["-c", "shared_buffers=16MB"];
// PGlite 0.5.13's OPFS VFS logs these at open and continues with an incomplete or inconsistent tree.
const STORE_OPEN_WARNINGS = [
  "Error applying OPFS AHP WAL entry",
  "Error opening file handle for node",
  "File handle already exists for pool file",
];
let port;
let database;
let activeTransaction;
let releaseLifetime;
let ready = false;
// The first failed OPFS operation of the store. The engine's state is then unknown, so this Worker
// reports it at once, answers nothing more and never closes the database (its shutdown checkpoint
// writes). The service process terminates it and reopens from OPFS.
let storageFailure;
let failureReported = false;
// Access handles the VFS closed itself; only their flush refusal is expected.
const closedHandles = new WeakSet();

function failure(error) {
  const value = error instanceof Error ? error : new Error(String(error));
  // A DOMException's name (QuotaExceededError from an OPFS write) classifies the refusal in the service process.
  const name =
    typeof error?.name === "string" && /^[A-Za-z]{1,64}$/.test(error.name) ? error.name : undefined;
  return {
    message: value.message,
    ...(name === undefined ? {} : { name }),
    ...(typeof value.code === "string" ? { code: value.code } : {}),
    ...(typeof value.severity === "string" ? { severity: value.severity } : {}),
    ...(typeof value.constraint === "string" ? { constraint: value.constraint } : {}),
  };
}

function reply(id, value, error) {
  if (storageFailure !== undefined) {
    port.postMessage({ id, ok: false, error: failure(storageFailure), fatal: true });
  } else {
    port.postMessage(
      error === undefined ? { id, ok: true, value } : { id, ok: false, error: failure(error) },
    );
  }
}

/** The service process hears of a failure once, without waiting for a PGlite call that may never settle. */
function reportFailure(message) {
  if (failureReported) return;
  failureReported = true;
  port.postMessage(message);
}

function recordStorageFailure(error) {
  if (storageFailure !== undefined) return;
  storageFailure = error instanceof Error ? error : new Error(String(error));
  reportFailure(
    ready
      ? { kind: "storage-failed", error: failure(storageFailure) }
      : startupError(storageFailure),
  );
}

/**
 * Records every failed OPFS operation, whichever PGlite path started it. The VFS turns a write's
 * DOMException into a Postgres errno, swallows flush errors and logs a handle it could not open at
 * startup, so the failure is taken where the browser reports it.
 */
function observeStorage() {
  const wrap = (prototype, name, ignored = () => false) => {
    const original = prototype?.[name];
    if (typeof original !== "function") return;
    prototype[name] = function observed(...args) {
      const settle = (error) => {
        if (!ignored(error, this)) recordStorageFailure(error);
        throw error;
      };
      let result;
      try {
        result = original.apply(this, args);
      } catch (error) {
        settle(error);
      }
      // PGlite's VFS assumes full writes, including its destructive state checkpoint. A short
      // write must stop it before it can discard the recovery copy or acknowledge a commit.
      if (name === "write" && result !== args[0].byteLength) {
        settle(new Error("PGlite OPFS write was incomplete"));
      }
      return result instanceof Promise ? result.catch(settle) : result;
    };
  };
  const handle = self.FileSystemSyncAccessHandle?.prototype;
  for (const name of ["read", "write", "truncate", "getSize"]) wrap(handle, name);
  const close = handle?.close;
  if (typeof close === "function") {
    handle.close = function closed(...args) {
      closedHandles.add(this);
      return close.apply(this, args);
    };
  }
  // The VFS flushes a pool file it closed while shrinking the pool and expects that refusal.
  // Chromium also reports a failed flush of an open handle as InvalidStateError.
  wrap(
    handle,
    "flush",
    (error, target) => error?.name === "InvalidStateError" && closedHandles.has(target),
  );
  wrap(self.FileSystemFileHandle?.prototype, "createSyncAccessHandle");
  for (const name of ["getFileHandle", "getDirectoryHandle", "removeEntry"]) {
    wrap(self.FileSystemDirectoryHandle?.prototype, name);
  }
}

// The checkpoint replaces state.txt in place. Keep a complete current namespace until that
// replacement finished; unlike an old checkpoint head, this snapshot includes replayed WAL rows.
const CHECKPOINT_BACKUP = "state.checkpoint.json";

async function writeCheckpointFile(directory, name, bytes) {
  const file = await directory.getFileHandle(name, { create: true });
  const handle = await file.createSyncAccessHandle();
  try {
    handle.truncate(0);
    if (handle.write(bytes, { at: 0 }) !== bytes.byteLength) {
      throw new Error("PGlite checkpoint write was incomplete");
    }
    handle.flush();
  } finally {
    handle.close();
  }
}

/** Recover only an interrupted checkpoint. A readable primary always remains authoritative. */
export async function recoverOpfsCheckpoint(directoryName) {
  const absent = (error) => {
    if (error?.name !== "NotFoundError") throw error;
  };
  let directory;
  try {
    directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(directoryName);
  } catch (error) {
    absent(error);
    return;
  }
  let primary;
  try {
    primary = await (await (await directory.getFileHandle("state.txt")).getFile()).text();
  } catch (error) {
    absent(error);
  }
  try {
    JSON.parse(primary?.split("\n")[0]);
    return;
  } catch {
    /* Checkpoint may have been truncated. */
  }
  let backup;
  try {
    backup = await (await (await directory.getFileHandle(CHECKPOINT_BACKUP)).getFile()).text();
  } catch (error) {
    absent(error);
    return;
  }
  // An incomplete backup never authorizes replacing data. Startup's existing check refuses it.
  try {
    const state = JSON.parse(backup);
    if (state?.root?.type !== "directory" || !Array.isArray(state.pool)) return;
  } catch {
    return;
  }
  await writeCheckpointFile(directory, "state.txt", new TextEncoder().encode(backup));
  await directory.removeEntry(CHECKPOINT_BACKUP);
}

/** PGlite's OPFS VFS that refuses to start Postgres on a store it could not open completely. */
export function checkedOpfs(OpfsAhpFS) {
  return class CheckedOpfsAhpFS extends OpfsAhpFS {
    async checkpointState() {
      const directory = await (
        await navigator.storage.getDirectory()
      ).getDirectoryHandle(this.dataDir);
      await writeCheckpointFile(
        directory,
        CHECKPOINT_BACKUP,
        new TextEncoder().encode(JSON.stringify(this.state)),
      );
      await super.checkpointState();
      await directory.removeEntry(CHECKPOINT_BACKUP);
    }

    async init(pg, options) {
      const { warn, error } = console;
      const watch =
        (log) =>
        (...args) => {
          if (STORE_OPEN_WARNINGS.includes(args[0])) {
            recordStorageFailure(new Error(`PGlite OPFS store is inconsistent: ${args[0]}`));
          }
          log.apply(console, args);
        };
      console.warn = watch(warn);
      console.error = watch(error);
      try {
        const result = await super.init(pg, options);
        if (storageFailure !== undefined) throw storageFailure;
        // An interrupted initdb already has a state.txt, so PGlite restores only its normal
        // 100-handle reserve. Until the root PG_VERSION exists it will copy initdb's ~970 files
        // again, synchronously, with no chance to replenish that pool. Restore the initialization
        // reserve on that path; completed databases keep the normal maintained pool.
        if (!Object.hasOwn(this.state.root.children, "PG_VERSION")) {
          await this.maintainPool(this.initialPoolSize);
        }
        return result;
      } finally {
        console.warn = warn;
        console.error = error;
      }
    }
  };
}

/**
 * PGlite 0.5.13's VFS replaces a `state.txt` whose first line does not parse with an empty tree and
 * initdb, so an unreadable state would open as an empty database. A store with backing files must
 * have a readable state.
 */
async function checkStoreState(directory) {
  const absent = (error) => {
    if (error?.name !== "NotFoundError") throw error;
  };
  let store;
  let data;
  try {
    store = await (await navigator.storage.getDirectory()).getDirectoryHandle(directory);
    data = await store.getDirectoryHandle("data");
  } catch (error) {
    absent(error);
    return;
  }
  let files = false;
  for await (const _name of data.keys()) {
    files = true;
    break;
  }
  if (!files) return;
  let text;
  try {
    text = await (await (await store.getFileHandle("state.txt")).getFile()).text();
  } catch (error) {
    absent(error);
    throw new Error(
      "PGlite OPFS store is inconsistent: state.txt is missing beside its data files",
    );
  }
  try {
    JSON.parse(text.split("\n")[0]);
  } catch {
    throw new Error("PGlite OPFS store is inconsistent: state.txt does not parse");
  }
}

/**
 * PGlite 0.5.13's transaction() sends COMMIT while its in-transaction flag is set, so the VFS
 * sync an autocommit statement performs (flushing the WAL's access handles) is skipped. Sync
 * before answering a commit. Under the query mutex no statement's sync is pending, so this sync
 * starts after the COMMIT and is awaited.
 */
async function flushCommitted() {
  await database.runExclusive(() => database.syncToFs());
  if (storageFailure !== undefined) throw storageFailure;
}

async function execute(message) {
  const { id, kind } = message;
  if (!Number.isSafeInteger(id) || id < 1) return;
  try {
    if (storageFailure !== undefined) throw storageFailure;
    if (kind === "query") {
      const session = message.transaction ? activeTransaction?.session : database;
      if (!session || (message.transaction && message.transaction !== activeTransaction.id)) {
        throw new Error("PGlite transaction identity differs");
      }
      reply(id, await session.query(message.sql, message.params, message.options));
    } else if (kind === "exec") {
      if (activeTransaction) throw new Error("PGlite transaction is active");
      reply(id, await database.exec(message.sql));
    } else if (kind === "begin") {
      if (activeTransaction) throw new Error("PGlite transaction is already active");
      const rollback = new Error("PGlite transaction rolled back");
      const held = {
        id: message.transaction,
        session: undefined,
        resolve: undefined,
        decision: undefined,
        settlementId: undefined,
      };
      activeTransaction = held;
      void database
        .transaction(async (session) => {
          held.session = session;
          reply(id, { transaction: held.id });
          const decision = await new Promise((resolve) => {
            held.resolve = resolve;
          });
          if (decision === "rollback") throw rollback;
        })
        .then(
          async () => {
            if (held.settlementId === undefined) return;
            try {
              await flushCommitted();
            } catch (error) {
              reply(held.settlementId, undefined, error);
              return;
            }
            reply(held.settlementId);
          },
          (error) => {
            if (held.settlementId !== undefined) {
              reply(
                held.settlementId,
                undefined,
                held.decision === "rollback" && error === rollback ? undefined : error,
              );
            } else {
              reply(id, undefined, error);
            }
          },
        )
        .finally(() => {
          if (activeTransaction === held) activeTransaction = undefined;
        });
    } else if (kind === "commit" || kind === "rollback") {
      const held = activeTransaction;
      if (
        !held ||
        held.id !== message.transaction ||
        !held.resolve ||
        held.settlementId !== undefined
      ) {
        throw new Error("PGlite transaction identity differs");
      }
      held.decision = kind;
      held.settlementId = id;
      held.resolve(kind);
    } else if (kind === "close") {
      if (activeTransaction?.resolve) activeTransaction.resolve("rollback");
      const closing = database;
      database = undefined;
      // Releases every access handle of the store before the lifetime lock.
      await closing.close();
      reply(id);
      releaseLifetime?.();
    } else {
      throw new Error("PGlite worker operation is invalid");
    }
  } catch (error) {
    reply(id, undefined, error);
  }
}

/**
 * A startup refusal for the service process. NoModificationAllowedError: another Worker still holds one of the
 * store's files (a terminated writer whose handles the browser has not released yet), as KST_BROWSER_RUNTIME_DATABASE_LOCKED.
 * Any other failure is the store's (quota KST_BROWSER_STORAGE_QUOTA_EXCEEDED, otherwise KST_RUNTIME_OPERATION_FAILED), a torn state journal included.
 */
function startupError(error) {
  const cause = storageFailure ?? error;
  if (cause?.name === "NoModificationAllowedError") {
    return {
      kind: "startup-error",
      error: {
        code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
        message: `PGlite OPFS store is held: ${cause.message}`,
      },
    };
  }
  return { kind: "startup-error", error: failure(cause), storage: true };
}

self.onmessage = ({ data, ports }) => {
  if (port || !ports[0]) return;
  if (
    data?.kind !== "start" ||
    typeof data.storeName !== "string" ||
    !STORE_NAME.test(data.storeName) ||
    (data.mode === "open" && !/^[0-9a-f]{32}$/.test(data.workerIdentity))
  ) {
    // A caller built for another store protocol gets a coded refusal at once, not a readiness timeout.
    ports[0].postMessage({
      kind: "startup-error",
      error: {
        code: "KST_RUNTIME_OPERATION_FAILED",
        message: `PGlite worker refused its start message (store ${JSON.stringify(data?.storeName)})`,
      },
    });
    return;
  }
  const id = STORE_NAME.exec(data.storeName)[1];
  const lockName = `karst/pglite/${id}`;
  const directory = `.karst-pglite-${id}`;
  port = ports[0];
  port.onmessage = ({ data: message }) => {
    void execute(message);
  };
  port.start();
  void navigator.locks.request(lockName, { mode: "exclusive", ifAvailable: true }, async (lock) => {
    if (!lock) {
      port.postMessage({
        kind: "startup-error",
        error: {
          code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
          message: "PGlite writer lock is held",
        },
      });
      return;
    }
    try {
      if (data.mode === "probe") {
        port.postMessage({ kind: "available" });
        return;
      }
      if (data.mode !== "open") throw new Error("PGlite worker mode is invalid");
      const [{ PGlite }, { OpfsAhpFS }] = await Promise.all([
        import(PGLITE_ENTRY),
        import(PGLITE_OPFS_ENTRY),
      ]);
      await recoverOpfsCheckpoint(directory);
      await checkStoreState(directory);
      observeStorage();
      const CheckedOpfsAhpFS = checkedOpfs(OpfsAhpFS);
      database = new PGlite({
        fs: new CheckedOpfsAhpFS(directory),
        startParams: [...PGlite.defaultStartParams, ...PGLITE_START_SETTINGS],
      });
      await database.waitReady;
      if (storageFailure !== undefined) throw storageFailure;
      ready = true;
      port.postMessage({ kind: "ready", workerIdentity: data.workerIdentity });
      await new Promise((resolve) => {
        releaseLifetime = resolve;
      });
    } catch (error) {
      reportFailure(startupError(error));
      // A failed open may still hold some of the store's access handles. Keep the lock until the service process
      // terminates this Worker, so no successor meets them.
      if (data.mode === "open") await new Promise(() => {});
    } finally {
      if (storageFailure === undefined) await database?.close().catch(() => undefined);
      port.close();
    }
  });
};

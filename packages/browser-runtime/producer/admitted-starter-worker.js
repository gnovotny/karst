// Build-only raw export of the service process's history. No runtime is running while this worker owns the history pool.
const HISTORY_ROOT = "/workspace/.karst/state/accepted-history";
const HISTORY_PATH = `${HISTORY_ROOT}/history.sqlite`;

function selectedHeader(bytes) {
  if (
    bytes.length < 100 ||
    new TextDecoder().decode(bytes.subarray(0, 16)) !== "SQLite format 3\0"
  ) {
    throw new Error("starter is not a SQLite database");
  }
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // `user_version` and `application_id` of the history store (`SQLITE_USER_VERSION` and
  // `SQLITE_APPLICATION_ID`, authoring `accepted-project-history/sqlite-store.ts`).
  if (
    bytes[18] !== 2 ||
    bytes[19] !== 2 ||
    header.getUint32(60) !== 14 ||
    header.getUint32(68) !== 0x54524831
  ) {
    throw new Error("starter requires selected-format WAL-mode history");
  }
}

function sameBytes(left, right) {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

self.onmessage = async ({ data: { imageVersion } }) => {
  try {
    if (!/^[0-9a-f]{64}$/u.test(imageVersion)) throw new Error("invalid starter transport request");
    const hash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(HISTORY_ROOT)),
    );
    const suffix = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 32);
    const name = `host-accepted-history-${suffix}`;
    // The writer lock the service process takes (`platform/src/browser-sqlite.ts`); `name` is the pool's.
    const result = await navigator.locks.request(
      `karst/accepted-history/${suffix}`,
      { mode: "exclusive", signal: AbortSignal.timeout(30_000) },
      async () => {
        const initialize = (
          await import(
            `/host/image/${imageVersion}/node_modules/@sqlite.org/sqlite-wasm/dist/index.mjs`
          )
        ).default;
        const sqlite = await initialize();
        const pool = await sqlite.installOpfsSAHPoolVfs({ name, initialCapacity: 8, verbosity: 0 });
        try {
          const files = pool.getFileNames();
          if (files.length !== 1 || files[0] !== HISTORY_PATH) {
            throw new Error(
              `starter transport refuses missing database or sidecars: ${JSON.stringify(files)}`,
            );
          }
          const bytes = pool.exportFile(HISTORY_PATH);
          selectedHeader(bytes);
          const database = new pool.OpfsSAHPoolDb({ filename: HISTORY_PATH, flags: "r" });
          let history;
          try {
            const rows = (sql) =>
              database.exec({ sql, rowMode: "object", returnValue: "resultRows" });
            // The pool has no shared memory: a WAL-mode file opens only under exclusive locking,
            // set before the first read (`os/src/browser-sqlite.ts`).
            rows("PRAGMA locking_mode=EXCLUSIVE");
            history = {
              entries: rows(
                "SELECT sequence, entry_id, accepted_revision_id, accepted_record_id, head_session_id, head_wal_epoch, head_sequence, head_project_id FROM accepted_entries ORDER BY sequence",
              ),
              meta: rows(
                "SELECT storage_epoch, session_id, wal_epoch, current_sequence FROM store_meta WHERE singleton = 1",
              ),
            };
          } finally {
            database.close();
          }
          if (!sameBytes(bytes, pool.exportFile(HISTORY_PATH)))
            throw new Error("read-only starter inspection changed bytes");
          // Own a copy of the file; neither the worker nor its message retains pool backing storage.
          // Header bytes 18/19 become 1, as the opening's import (sqlite-wasm `importDb`) sets them.
          const exported = new Uint8Array(bytes);
          exported[18] = 1;
          exported[19] = 1;
          return { ...history, buffer: exported.buffer };
        } finally {
          // Closing SQLite and releasing SyncAccessHandles precede release of the writer lock.
          pool.pauseVfs();
        }
      },
    );
    self.postMessage({ ok: true, ...result }, [result.buffer]);
  } catch (error) {
    self.postMessage({ ok: false, error: String(error?.stack ?? error) });
  }
};

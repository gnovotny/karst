// Seeds the backup case's SQLite pools with the image's sqlite-wasm, as the service process's
// Workers lay them out: a history pool holding `history.sqlite` at user_version 14, created in
// DELETE journal mode and switched to WAL under exclusive locking as the history store does, whose
// acknowledged commit stays uncheckpointed in `history.sqlite-wal`; and a database store in WAL
// whose commit stays uncheckpointed. It answers each pool file's bytes as the pool itself exports
// them, keyed by archive path. Both connections stay open; the page terminates this Worker.
self.onmessage = async ({ data: { sqliteUrl, history, store } }) => {
  try {
    const sqlite3 = await (await import(sqliteUrl)).default();
    const exported = {};
    const exportPool = (pool, prefix) => {
      for (const name of pool.getFileNames())
        exported[`${prefix}/${name.replace(/^\/+/u, "")}`] = pool.exportFile(name);
    };
    const historyPool = await sqlite3.installOpfsSAHPoolVfs({ name: history.name });
    const historyDb = new historyPool.OpfsSAHPoolDb(history.path);
    historyDb.exec(
      "PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;" +
        "BEGIN; PRAGMA application_id=1414678577; PRAGMA user_version=14;" +
        "CREATE TABLE accepted_entries(sequence INTEGER PRIMARY KEY, body TEXT);" +
        "INSERT INTO accepted_entries(body) VALUES ('seed'); COMMIT;" +
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=10000;" +
        "INSERT INTO accepted_entries(body) VALUES ('acknowledged');",
    );
    exportPool(historyPool, history.prefix);
    const storePool = await sqlite3.installOpfsSAHPoolVfs({ name: store.name });
    const storeDb = new storePool.OpfsSAHPoolDb(store.path);
    storeDb.exec(
      "PRAGMA locking_mode=EXCLUSIVE; PRAGMA wal_autocheckpoint=0; PRAGMA journal_mode=WAL;" +
        "CREATE TABLE rows(x TEXT); INSERT INTO rows VALUES ('uncheckpointed');",
    );
    exportPool(storePool, store.prefix);
    self.postMessage({ exported });
  } catch (error) {
    self.postMessage({ error: String(error?.stack ?? error) });
  }
};

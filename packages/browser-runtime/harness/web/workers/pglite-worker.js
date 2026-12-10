// PGlite's own browser build, loaded directly as a module worker on the sandbox origin: the
// lockless store holder of `steps/pglite-opfs-store.js` (its own store). No bare-specifier
// resolution is needed here -- unlike Oxide, PGlite's dist/index.js gates every Node-only dynamic
// import (fs, zlib, stream) behind an `IN_NODE` check that short-circuits false in a plain Worker
// (no `process` global), so the same browser-facing entry point Node would use via the "import"
// export condition loads unmodified. The entry module and the assets `new PGlite(...)` fetches
// lazily (wasm, data, and the small worker.js loader it instantiates internally). A missing one of
// these is a blocked image, never a capability answer, so it is checked and tagged before PGlite
// ever sees it, using the same `IMAGE_BLOCKED:` prefix `web/lib.js`'s `imageFetch` uses
// (`src/image.ts` maps that prefix to `ImageBlockedError`).
const REQUIRED_ASSETS = ["index.js", "pglite.js", "pglite.wasm", "pglite.data"];

async function verifyImageAssets(base) {
  for (const asset of REQUIRED_ASSETS) {
    const path = `${base}/${asset}`;
    const response = await fetch(path).catch((error) => {
      throw new Error(`IMAGE_BLOCKED: image file ${path}: ${error?.message ?? error}`);
    });
    if (!response.ok) throw new Error(`IMAGE_BLOCKED: image file ${path}: HTTP ${response.status}`);
  }
}

let pglitePromise;
function loadPGlite(imageVersion) {
  const base = `/host/image/${imageVersion}/node_modules/@electric-sql/pglite/dist`;
  pglitePromise ??= verifyImageAssets(base).then(() => import(`${base}/index.js`));
  return pglitePromise;
}

let db;

self.onmessage = async (event) => {
  const { cmd, dbName, token, imageVersion } = event.data;
  try {
    if (cmd === "open") {
      const { PGlite } = await loadPGlite(imageVersion);
      db = new PGlite(`opfs-ahp://${dbName}`);
      await db.waitReady;
      self.postMessage({ ok: true });
      return;
    }
    if (cmd === "edit") {
      // One statement per query call so "the edit" is exactly one autocommit transaction, after
      // which PGlite's `opfs-ahp://` VFS flushes its WAL access handles: one accepted revision.
      await db.exec("create table if not exists probe (id serial primary key, token text)");
      await db.query("insert into probe (token) values ($1)", [token]);
      self.postMessage({ ok: true });
      return;
    }
    if (cmd === "read") {
      const result = await db.query("select token from probe order by id");
      self.postMessage({ ok: true, rows: result.rows });
      return;
    }
    if (cmd === "close") {
      await db.close();
      self.postMessage({ ok: true });
      return;
    }
    self.postMessage({ ok: false, error: `unknown cmd ${cmd}` });
  } catch (error) {
    self.postMessage({
      ok: false,
      error: { message: String(error?.message ?? error), stack: String(error?.stack ?? "") },
    });
  }
};

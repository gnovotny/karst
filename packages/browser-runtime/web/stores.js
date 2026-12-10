// The karstbox project's durable stores as the page sees them,
// for Reset, the "history already exists" persistence request, and the wait for a
// stopped runtime's locks before the next start.
//
// The stores and their writer locks (every durable writer holds an exclusive Web Lock):
//   accepted history   OPFS directory `.host-accepted-history-<32 hex>` (the opfs-sahpool VFS
//                      directory, `platform/src/browser-sqlite.ts`), lock `karst/accepted-history/<32 hex>`
//   SQLite             OPFS directory `.karst-sqlite-<32 hex>` (the opfs-sahpool VFS directory,
//                      `browser-sqlite-infrastructure.ts`, `sqlite-worker.ts`), lock
//                      `karst/sqlite/<32 hex>`; its selection record lives in IndexedDB
//                      `karst_browser_sqlite_registry_v1`
//   PGlite             OPFS directory `.karst-pglite-<32 hex>` (PGlite's `opfs-ahp` VFS, store
//                      `opfs-ahp://.karst-pglite-<32 hex>`), lock `karst/pglite/<32 hex>`
//                      (`browser-pglite-infrastructure.ts`); its selection record lives in IndexedDB
//                      `karst_browser_pglite_registry_v1`
//   accounts           OPFS directory `.karst-accounts-<32 hex>` (the opfs-sahpool VFS directory of
//                      project auth's account store, `platform/src/browser-sqlite.ts`), lock
//                      `karst/accounts/<32 hex>`
//   guest cookies      IndexedDB `karst_guest_cookies_v1`: the preview forwarder's cookies that have
//                      an expiry (`preview.js`)
//   folders            `KARSTBOX_HOST_FOLDERS` (`host-folders.js`): `.pi`, `.karst/outcomes`, the
//                      conversations, `node_modules`, the library extensions and the Secrets
//                      environment file; locks `karst/folder/<root>/<name>`
//   project record     OPFS file `host-karstbox-project.json`: the starter the project was opened
//                      from, which selects the bundle every start fetches, and the replay it was
//                      loaded for, whose scenario every start fetches
//   guest cache        Cache Storage `karst-preview-guest-<digest>`: content-addressed guest
//                      responses the preview Service Worker keeps (`preview-service-worker.js`)
// Image packs come from the HTTP cache and the image's JavaScript files from a Cache Storage script
// cache (`image-service-worker.js`); no image data is kept in a project store.
import { folderDiagnostic, StorageFolderError, KARSTBOX_HOST_FOLDERS } from "./host-folders.js";
import { resetFailure, starterRefusal, storeBusy } from "./codes.js";
import {
  FOLDER_LOCK_PREFIX,
  KARSTBOX_GUEST_COOKIES,
  KARSTBOX_PROJECT_RECORD,
  KARSTBOX_PROJECT_SCHEMA,
  KARSTBOX_RESET_MARKER,
} from "./browser-storage.js";
import { BROWSER_GUEST_CACHE_PREFIX, STARTER_NAME } from "./browser-layout.js";

export const HISTORY_POOL = /^\.(host-accepted-history-[0-9a-f]{32})$/u;
export const SQLITE_STORE = /^\.(karst-sqlite-[0-9a-f]{32})$/u;
export const SQLITE_REGISTRY = "karst_browser_sqlite_registry_v1";
export const PGLITE_STORE = /^\.(karst-pglite-[0-9a-f]{32})$/u;
export const PGLITE_REGISTRY = "karst_browser_pglite_registry_v1";
export const ACCOUNT_STORE = /^\.(karst-accounts-[0-9a-f]{32})$/u;
export { FOLDER_LOCK_PREFIX };
const STORE_LOCK = /^karst\/(?:accepted-history|sqlite|pglite|accounts)\/[0-9a-f]{32}$/u;
/** The writer lock of the history pool directory `.host-accepted-history-<32 hex>`. */
const historyLock = (pool) =>
  `karst/accepted-history/${pool.slice("host-accepted-history-".length)}`;
/** The writer lock of the SQLite pool directory `.karst-sqlite-<32 hex>`. */
const sqliteLock = (store) => `karst/sqlite/${store.slice("karst-sqlite-".length)}`;
/** The writer lock of the PGlite store directory `.karst-pglite-<32 hex>`. */
const pgliteLock = (store) => `karst/pglite/${store.slice("karst-pglite-".length)}`;
/** The writer lock of the account pool directory `.karst-accounts-<32 hex>`. */
const accountLock = (store) => `karst/accounts/${store.slice("karst-accounts-".length)}`;
/**
 * The process lock of the mutation lease (`locked-mutation-lease.ts`), which a start waits up to
 * 6 s for before it refuses.
 */
const MUTATION_LEASE_PREFIX = "karst/mutation-lease/";
const isStoreLock = (name) =>
  STORE_LOCK.test(name) ||
  name.startsWith(FOLDER_LOCK_PREFIX) ||
  name.startsWith(MUTATION_LEASE_PREFIX);
/** How long a start waits for a stopped runtime's Workers to release these locks. */
export const STORE_RELEASE_WAIT_MS = 10_000;

/**
 * The reset-pending marker: an empty OPFS file at the origin's root, written before Reset's first
 * deletion and removed only after the whole Reset succeeded. It lives in the same storage as the
 * stores, so clearing site data (or eviction) removes it with them. While it exists the page starts
 * no runtime: a partly deleted project would boot a fresh history beside the old drafts.
 */
export const RESET_MARKER = KARSTBOX_RESET_MARKER;

/**
 * Whether an earlier Reset did not complete. Storage that is unavailable altogether counts as no
 * marker (the support check refuses such a browser); a marker that cannot be read counts as present.
 */
export async function resetPending({ storage }) {
  let root;
  try {
    root = await storage.getDirectory();
  } catch {
    return false;
  }
  try {
    await root.getFileHandle(RESET_MARKER);
    return true;
  } catch (error) {
    return error?.name !== "NotFoundError";
  }
}

export const PROJECT_RECORD = KARSTBOX_PROJECT_RECORD;

/**
 * The project record: exactly `{ schema, starter }` or `{ schema, starter, replay }` with this schema,
 * a starter name and a replay name, as `{ starter }` or `{ starter, replay }`. Anything else, a record
 * of an earlier schema included, refuses KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `starter-record-unreadable`.
 */
function parseProjectRecord(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw starterRefusal("starter-record-unreadable", `${PROJECT_RECORD} is not JSON`, error);
  }
  const keys =
    value === null || typeof value !== "object" || Array.isArray(value)
      ? ""
      : Object.keys(value).sort().join(",");
  if (
    (keys !== "schema,starter" && keys !== "replay,schema,starter") ||
    value.schema !== KARSTBOX_PROJECT_SCHEMA ||
    typeof value.starter !== "string" ||
    !STARTER_NAME.test(value.starter) ||
    (keys === "replay,schema,starter" &&
      (typeof value.replay !== "string" || !STARTER_NAME.test(value.replay)))
  ) {
    throw starterRefusal(
      "starter-record-unreadable",
      `${PROJECT_RECORD} is not a ${KARSTBOX_PROJECT_SCHEMA} record`,
    );
  }
  return Object.freeze(
    value.replay === undefined
      ? { starter: value.starter }
      : { starter: value.starter, replay: value.replay },
  );
}

/**
 * The project record at the OPFS root, `{ starter, replay? }`, or null when there is none (a new
 * origin, or a finished Reset). An unreadable or malformed record refuses KST_BROWSER_RUNTIME_SUPERVISOR_FAILED
 * `starter-record-unreadable`.
 */
export async function readProjectRecord({ storage }) {
  let text;
  try {
    const root = await storage.getDirectory();
    const handle = await root.getFileHandle(PROJECT_RECORD);
    text = await (await handle.getFile()).text();
  } catch (error) {
    if (error?.name === "NotFoundError") return null;
    throw starterRefusal(
      "starter-record-unreadable",
      `${PROJECT_RECORD}: ${error?.message ?? error}`,
      error,
    );
  }
  return parseProjectRecord(text);
}

/**
 * Writes the project record naming `starter` and, for a loaded replay, `replay`, whole: a writable
 * stream replaces the file only when it closes. It precedes the start that seeds history from that
 * starter's bundle.
 */
export async function writeProjectRecord({ storage }, { starter, replay }) {
  const root = await storage.getDirectory();
  const handle = await root.getFileHandle(PROJECT_RECORD, { create: true });
  const writable = await handle.createWritable();
  await writable.write(
    `${JSON.stringify({ schema: KARSTBOX_PROJECT_SCHEMA, starter, ...(replay === undefined ? {} : { replay }) })}\n`,
  );
  await writable.close();
}

/** The OPFS root directories `pattern` names, as `{ entry, lock }`; `lockOf` maps the captured store name. */
async function storeDirectories(root, pattern, lockOf = (store) => store) {
  const stores = [];
  for await (const [name, handle] of root.entries()) {
    const match = pattern.exec(name);
    if (match !== null && handle.kind === "directory")
      stores.push({ entry: name, lock: lockOf(match[1]) });
  }
  return stores;
}

/** The accepted-history pool directories at the OPFS root. */
const historyPools = (root) => storeDirectories(root, HISTORY_POOL, historyLock);

/** True when an accepted-history pool directory exists: a returning visitor's project. */
export async function hasHistory({ storage }) {
  return (await historyPools(await storage.getDirectory())).length > 0;
}

/**
 * Wait until no store lock or mutation lease of this origin is held (a stopped or unloaded runtime's
 * Workers release them as they end, and Chrome ends a blocked Worker 2 s after its terminate), for at
 * most `timeoutMs`. Returns the names still held after the wait; the start then proceeds and the
 * owner of each refuses coded (KST_MUTATION_LEASE_UNAVAILABLE, KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT, KST_BROWSER_RUNTIME_DATABASE_LOCKED, KST_STORAGE_FOLDER_UNAVAILABLE).
 */
export async function waitForStoreLocks({ locks, timeoutMs = STORE_RELEASE_WAIT_MS }) {
  const deadline = Date.now() + timeoutMs;
  const held = (await locks.query()).held.map((lock) => lock.name).filter(isStoreLock);
  const still = [];
  for (const name of new Set(held)) {
    const remaining = deadline - Date.now();
    try {
      if (remaining <= 0) throw new DOMException("store lock wait ran out", "TimeoutError");
      await locks.request(name, { signal: AbortSignal.timeout(remaining) }, () => undefined);
    } catch (error) {
      if (error?.name !== "TimeoutError" && error?.name !== "AbortError") throw error;
      still.push(name);
    }
  }
  return still;
}

/** Hold lock `name` if nobody holds it; returns its release, or null when it is held. */
async function holdIfAvailable(locks, name) {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let granted;
  const outcome = new Promise((resolve) => {
    granted = resolve;
  });
  const lease = locks.request(name, { mode: "exclusive", ifAvailable: true }, async (lock) => {
    granted(lock !== null);
    if (lock !== null) await held;
  });
  if (!(await Promise.race([outcome, lease.then(() => false)]))) return null;
  return async () => {
    release();
    await lease.catch(() => undefined);
  };
}

function request(operation) {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error ?? new Error("IndexedDB request failed"));
    // A deletion blocked by an open connection means a writer is still alive; never wait on it.
    operation.onblocked = () =>
      reject(new Error("IndexedDB deletion is blocked by an open connection"));
  });
}

/**
 * The project's stores, held: lists the history, SQLite, PGlite and account directories at the OPFS
 * root, refuses while any folder lock is held, and takes each store's writer lock without waiting.
 * A held lock refuses (KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT, KST_BROWSER_RUNTIME_DATABASE_LOCKED or
 * KST_STORAGE_FOLDER_UNAVAILABLE) with every lock taken so far released. Holding the writer locks
 * means no access handle of these stores is open, so their files can be read or deleted. Returns
 * `{ root, pools, sqlite, pglite, accounts, release }`; a failed listing refuses with `failure`.
 */
export async function holdProjectStores({ storage, locks }, failure = resetFailure) {
  let root;
  let pools;
  let sqlite;
  let pglite;
  let accounts;
  try {
    root = await storage.getDirectory();
    pools = await historyPools(root);
    sqlite = await storeDirectories(root, SQLITE_STORE, sqliteLock);
    pglite = await storeDirectories(root, PGLITE_STORE, pgliteLock);
    accounts = await storeDirectories(root, ACCOUNT_STORE, accountLock);
  } catch (error) {
    throw failure("store listing", error);
  }
  const releases = [];
  const release = async () => {
    for (const each of releases.splice(0)) await each();
  };
  try {
    const heldFolder = (await locks.query()).held
      .map((lock) => lock.name)
      .find((name) => name.startsWith(FOLDER_LOCK_PREFIX));
    if (heldFolder !== undefined) {
      // As the host-folder handler refuses a held folder (EBUSY): KST_STORAGE_FOLDER_UNAVAILABLE `held`.
      const folder = KARSTBOX_HOST_FOLDERS.find((mount) => heldFolder.endsWith(`/${mount.name}`));
      throw new StorageFolderError(
        folderDiagnostic({
          code: "EIO",
          mount: folder?.path ?? heldFolder,
          reason: "held",
          detail: `EBUSY: ${heldFolder} is held by another runtime`,
        }),
      );
    }
    for (const [stores, code, component] of [
      [pools, "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT", "accepted-history"],
      [sqlite, "KST_BROWSER_RUNTIME_DATABASE_LOCKED", "browser-sqlite"],
      [pglite, "KST_BROWSER_RUNTIME_DATABASE_LOCKED", "browser-pglite"],
      [accounts, "KST_BROWSER_RUNTIME_DATABASE_LOCKED", "browser-accounts"],
    ]) {
      for (const { lock } of stores) {
        const held = await holdIfAvailable(locks, lock);
        if (held === null) throw storeBusy(code, component);
        releases.push(held);
      }
    }
  } catch (error) {
    await release();
    throw error;
  }
  return { root, pools, sqlite, pglite, accounts, release };
}

/**
 * karstbox Reset, with no runtime and no export sandbox live: delete accepted
 * history, the SQLite and PGlite databases and their registries, the accounts and the guest's
 * cookies, the guest cache, and every folder
 * entry except the login, Pi's settings and the launch preference (`resetFolders`,
 * `resetHostFolders` with `KARSTBOX_RESET_KEEP`). The image cache stays.
 *
 * Before deleting anything it holds the stores (`holdProjectStores`); any held lock refuses the
 * whole reset with nothing deleted. Deletion then runs the SQLite pools, the PGlite stores, the account pools,
 * the registries and cookies, history, the guest cache and the folders in that order, so an interrupted reset never leaves a database
 * newer than its history (that refuses to open, coded). The project record goes last, after the
 * folders and before the marker, so an interrupted reset leaves the marker and the next visit
 * finishes it. A storage failure refuses with KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `reset-failed`; Reset may be run again. A
 * guest cache that cannot be deleted is left: its entries are named by their bytes, so it serves
 * nothing wrong.
 *
 * Returns `{ folders, loginLost }`: `loginLost` is true when the `.pi` folder could not be opened
 * and was deleted whole, so the visitor must sign in again.
 */
export async function resetStores({ storage, indexedDB, locks, caches, resetFolders }) {
  const { root, pools, sqlite, pglite, accounts, release } = await holdProjectStores({
    storage,
    locks,
  });
  try {
    let databases;
    try {
      databases = (await indexedDB.databases())
        .map((entry) => entry.name)
        .filter((name) => typeof name === "string");
    } catch (error) {
      throw resetFailure("store listing", error);
    }
    try {
      await root.getFileHandle(RESET_MARKER, { create: true });
    } catch (error) {
      throw resetFailure("reset marker", error);
    }
    for (const { entry } of sqlite) {
      try {
        await root.removeEntry(entry, { recursive: true });
      } catch (error) {
        if (error?.name !== "NotFoundError") throw resetFailure(`SQLite database ${entry}`, error);
      }
    }
    for (const { entry } of pglite) {
      try {
        await root.removeEntry(entry, { recursive: true });
      } catch (error) {
        if (error?.name !== "NotFoundError") throw resetFailure(`PGlite database ${entry}`, error);
      }
    }
    for (const { entry } of accounts) {
      try {
        await root.removeEntry(entry, { recursive: true });
      } catch (error) {
        if (error?.name !== "NotFoundError") throw resetFailure(`account store ${entry}`, error);
      }
    }
    for (const [registry, label] of [
      [SQLITE_REGISTRY, "SQLite registry"],
      [PGLITE_REGISTRY, "PGlite registry"],
      [KARSTBOX_GUEST_COOKIES, "guest cookies"],
    ]) {
      if (!databases.includes(registry)) continue;
      try {
        await request(indexedDB.deleteDatabase(registry));
      } catch (error) {
        throw resetFailure(label, error);
      }
    }
    for (const { entry } of pools) {
      try {
        await root.removeEntry(entry, { recursive: true });
      } catch (error) {
        if (error?.name !== "NotFoundError") throw resetFailure(`accepted history ${entry}`, error);
      }
    }
    const names = await caches.keys().catch(() => []);
    await Promise.all(
      names
        .filter((name) => name.startsWith(BROWSER_GUEST_CACHE_PREFIX))
        .map((name) => caches.delete(name).catch(() => false)),
    );
  } finally {
    await release();
  }
  const folders = await resetFolders();
  try {
    await root.removeEntry(PROJECT_RECORD);
  } catch (error) {
    if (error?.name !== "NotFoundError") throw resetFailure("project record", error);
  }
  try {
    await root.removeEntry(RESET_MARKER);
  } catch (error) {
    if (error?.name !== "NotFoundError") throw resetFailure("reset marker", error);
  }
  return Object.freeze({
    folders,
    loginLost: folders?.pi?.removed === "all" && folders.pi.keepLost === true,
  });
}

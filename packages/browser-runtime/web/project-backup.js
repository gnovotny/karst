// The project backup: every byte karstbox stores for the project, read by the page straight from
// OPFS and IndexedDB, with no service process, so it works when the project cannot start. SQLite
// pool files are decoded to their logical paths (the pinned sqlite-wasm's `opfs-sahpool` layout),
// folder files to their mount-relative paths (the folder Worker reads them), PGlite's store is
// copied raw. `karst-backup.json` names the image, the source commit, the starter, the history
// format and every file. Installed packages, Pi's login, the guest's cookies and cache stay out.
//
// Zip layout:
//   karst-backup.json
//   project.json                                 the project record
//   history/<store>/<logical path>               accepted history and its journal
//   sqlite/<store>/<logical path>, accounts/…    the app database and the account store
//   pglite/<store>/<path>                        PGlite's `opfs-ahp` store, raw
//   folders/<folder>/<path>                      outcomes, conversations, library extensions, Secrets, Pi
//   unreadable/…                                 files no reader accepted, raw with their headers
import { backupFailure } from "./codes.js";
import { KARSTBOX_BACKUP_SKIP } from "./host-folders.js";
import { PROJECT_RECORD, RESET_MARKER, SQLITE_REGISTRY, PGLITE_REGISTRY } from "./stores.js";

export const BACKUP_SCHEMA = "karst.browser-backup.v1";
export const BACKUP_MANIFEST = "karst-backup.json";
/** What a backup leaves out, as its manifest lists it. */
export const BACKUP_EXCLUDED = Object.freeze([
  "folders/node-modules",
  ...Object.entries(KARSTBOX_BACKUP_SKIP).flatMap(([name, paths]) =>
    paths.map((path) => `folders/${name}/${path}`),
  ),
  "guest-cookies",
  "guest-cache",
]);

/** Every `opfs-sahpool` file starts with this header; its data follows (`HEADER_OFFSET_DATA`). */
export const SAH_HEADER_BYTES = 4096;
const PATH_BYTES = 512;
/** The path and the flags word: the bytes the digest covers. */
const CORPUS_BYTES = 516;
const OPEN_DELETEONCLOSE = 0x8;
const OPEN_MEMORY = 0x80;
const PERSISTENT = 0x100 | 0x800 | 0x4000 | 0x80000;
const OPAQUE_DIRECTORY = ".opaque";
const SQLITE_MAGIC = "SQLite format 3\0";
/** Every zip entry carries this time, so equal stores give equal entries. */
const ZIP_ENTRY_TIME = new Date(1980, 0, 1, 0, 0, 0);

/** sqlite-wasm's `computeDigest`: two words over the path and flags, zero without the digest flag. */
function poolDigest(corpus, flags) {
  if ((flags & OPEN_MEMORY) === 0) return [0, 0];
  let h1 = 3735928559;
  let h2 = 1103547991;
  for (const v of corpus) {
    h1 = Math.imul(h1 ^ v, 2654435761);
    h2 = Math.imul(h2 ^ v, 104729);
  }
  return [h1 >>> 0, h2 >>> 0];
}

/**
 * An `opfs-sahpool` file's header read as the pool reads it at install (`getAssociatedPath`):
 * `{ kind: "file", path }`, `{ kind: "free" }` for a slot without a file or one the pool drops, or
 * `{ kind: "unreadable", reason }` for a header too short (`short`), with a failed digest
 * (`digest`), or whose path would leave its store's folder in the archive (`path`).
 */
export function sahPoolEntry(header) {
  if (header.byteLength < CORPUS_BYTES + 8)
    return Object.freeze({ kind: "unreadable", reason: "short" });
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const flags = view.getUint32(PATH_BYTES);
  if (header[0] !== 0 && ((flags & OPEN_DELETEONCLOSE) !== 0 || (flags & PERSISTENT) === 0))
    return Object.freeze({ kind: "free" });
  const [h1, h2] = poolDigest(header.subarray(0, CORPUS_BYTES), flags);
  // The pool writes its two digest words in the platform's order, little-endian in every browser.
  if (view.getUint32(CORPUS_BYTES, true) !== h1 || view.getUint32(CORPUS_BYTES + 4, true) !== h2)
    return Object.freeze({ kind: "unreadable", reason: "digest" });
  const end = header.subarray(0, PATH_BYTES).indexOf(0);
  if (end === 0) return Object.freeze({ kind: "free" });
  const path = new TextDecoder().decode(header.subarray(0, end === -1 ? PATH_BYTES : end));
  if (end === -1 || path.split("/").some((part) => part === ".." || part === "."))
    return Object.freeze({ kind: "unreadable", reason: "path" });
  return Object.freeze({ kind: "file", path });
}

/** A SQLite file's `user_version` and `application_id` from its 100-byte header, or undefined. */
export function sqliteHeaderFormat(bytes) {
  if (bytes.byteLength < 100) return undefined;
  if (new TextDecoder().decode(bytes.subarray(0, 16)) !== SQLITE_MAGIC) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, 100);
  return Object.freeze({ userVersion: view.getInt32(60), applicationId: view.getInt32(68) });
}

const byPath = (left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);

/**
 * The manifest: the schema, when, why (`download`) and from which image and source commit, the starter, the
 * history's format markers, the database registries' records as JSON, every file with its size and
 * SHA-256, the files kept raw as unreadable, what was left out, and whether Secrets are in it.
 */
export function backupManifest({
  createdAt,
  reason,
  imageVersion,
  sourceCommit,
  starter,
  files,
  unreadable,
  registries,
  formats,
  excluded,
  resetPending,
}) {
  return {
    schema: BACKUP_SCHEMA,
    createdAt: createdAt.toISOString(),
    reason,
    imageVersion,
    ...(sourceCommit === undefined ? {} : { sourceCommit }),
    starter: starter ?? null,
    formats,
    registries,
    files: [...files].sort(byPath),
    unreadable: [...unreadable].sort(byPath),
    excluded: [...excluded],
    secrets: files.some((file) => /^(?:unreadable\/)?folders\/secrets\//u.test(file.path)),
    resetPending,
  };
}

/** fflate `zipSync` entries: the manifest first, then every file in path order. */
export function backupEntries(files, manifest) {
  const entries = {
    [BACKUP_MANIFEST]: [
      new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`),
      { mtime: ZIP_ENTRY_TIME },
    ],
  };
  for (const path of [...files.keys()].sort())
    entries[path] = [files.get(path), { mtime: ZIP_ENTRY_TIME }];
  return entries;
}

/** `karst-backup-<starter>-<UTC stamp>.zip`. */
export function backupArchiveName(starter, date) {
  const stamp = date
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace(/\.\d+Z$/u, "Z");
  return starter === null ? `karst-backup-${stamp}.zip` : `karst-backup-${starter}-${stamp}.zip`;
}

async function bytesOf(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

/** Each logical file of the `opfs-sahpool` directory `directory`, under `prefix`. */
async function readPool(directory, prefix, files, unreadable) {
  let opaque;
  try {
    opaque = await directory.getDirectoryHandle(OPAQUE_DIRECTORY);
  } catch (error) {
    if (error?.name === "NotFoundError") return;
    throw error;
  }
  // Pool files by logical path: two that claim one path are both kept raw, as neither is known current.
  const byPath = new Map();
  const keepRaw = async (name, file, reason) => {
    const path = `unreadable/${prefix}/${name}`;
    files.set(path, await bytesOf(file));
    unreadable.push({ path, reason });
  };
  for await (const [name, handle] of opaque.entries()) {
    if (handle.kind !== "file") continue;
    const file = await handle.getFile();
    const entry = sahPoolEntry(await bytesOf(file.slice(0, SAH_HEADER_BYTES)));
    if (entry.kind === "free") continue;
    if (entry.kind === "unreadable") await keepRaw(name, file, entry.reason);
    else byPath.set(entry.path, [...(byPath.get(entry.path) ?? []), [name, file]]);
  }
  for (const [path, claims] of byPath) {
    if (claims.length === 1) {
      files.set(
        `${prefix}/${path.replace(/^\/+/u, "")}`,
        await bytesOf(claims[0][1].slice(SAH_HEADER_BYTES)),
      );
      continue;
    }
    for (const [name, file] of claims) await keepRaw(name, file, `duplicate path ${path}`);
  }
}

/** Every file under `directory`, raw, under `prefix`. */
async function readTree(directory, prefix, files) {
  for await (const [name, handle] of directory.entries()) {
    if (handle.kind === "directory") await readTree(handle, `${prefix}/${name}`, files);
    else files.set(`${prefix}/${name}`, await bytesOf(await handle.getFile()));
  }
}

function request(operation) {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error ?? new Error("IndexedDB request failed"));
  });
}

/**
 * A registry record as the manifest holds it. The runtime stores each record as the UTF-8 bytes of
 * one JSON line (`browser-pglite-state-store.ts`), so this is that JSON; bytes that do not parse
 * stay readable as their text, and a value that is not bytes stays as it is, so a damaged record
 * does not stop the backup.
 */
function registryRecord(bytes) {
  if (!(bytes instanceof Uint8Array) && !(bytes instanceof ArrayBuffer)) return bytes;
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** A database registry's records as `[key, record]` (`registryRecord`), when the registry exists. */
async function readRegistry(indexedDB, databases, name) {
  if (!databases.includes(name)) return undefined;
  const db = await request(indexedDB.open(name));
  try {
    if (!db.objectStoreNames.contains("records")) return [];
    const store = db.transaction("records", "readonly").objectStore("records");
    const [keys, values] = await Promise.all([
      request(store.getAllKeys()),
      request(store.getAll()),
    ]);
    return keys.map((key, index) => [key, registryRecord(values[index])]);
  } finally {
    db.close();
  }
}

/**
 * Reads the held stores (`holdProjectStores`), the database registries and the folders
 * (`backupFolders`: `{ [folder]: { files } | { raw, error } | { withheld: true, error } }`, files as
 * `[[path, bytes]]`) into `{ files, unreadable, registries, resetPending }`. A withheld folder is
 * listed as unreadable without bytes. A failed read refuses KST_BROWSER_RUNTIME_SUPERVISOR_FAILED
 * `backup-failed`, naming its step.
 */
export async function readProjectBackup({ held, indexedDB, backupFolders }) {
  const files = new Map();
  const unreadable = [];
  const step = async (name, read) => {
    try {
      await read();
    } catch (error) {
      throw backupFailure(name, error);
    }
  };
  const { root } = held;
  let resetPending = false;
  await step("reset marker", async () => {
    try {
      await root.getFileHandle(RESET_MARKER);
      resetPending = true;
    } catch (error) {
      if (error?.name !== "NotFoundError") throw error;
    }
  });
  await step("project record", async () => {
    try {
      files.set(
        "project.json",
        await bytesOf(await (await root.getFileHandle(PROJECT_RECORD)).getFile()),
      );
    } catch (error) {
      if (error?.name !== "NotFoundError") throw error;
    }
  });
  for (const [kind, stores] of [
    ["history", held.pools],
    ["sqlite", held.sqlite],
    ["accounts", held.accounts],
  ]) {
    for (const { entry } of stores) {
      const store = entry.replace(/^\./u, "");
      await step(`${kind} ${store}`, async () =>
        readPool(await root.getDirectoryHandle(entry), `${kind}/${store}`, files, unreadable),
      );
    }
  }
  for (const { entry } of held.pglite) {
    const store = entry.replace(/^\./u, "");
    await step(`pglite ${store}`, async () =>
      readTree(await root.getDirectoryHandle(entry), `pglite/${store}`, files),
    );
  }
  const registries = {};
  await step("database registries", async () => {
    const databases = (await indexedDB.databases()).map((entry) => entry.name);
    for (const [key, name] of [
      ["sqlite", SQLITE_REGISTRY],
      ["pglite", PGLITE_REGISTRY],
    ]) {
      const records = await readRegistry(indexedDB, databases, name);
      if (records !== undefined) registries[key] = records;
    }
  });
  let folders;
  await step("folders", async () => {
    folders = await backupFolders();
  });
  for (const [name, folder] of Object.entries(folders)) {
    if (folder.files !== undefined) {
      for (const [path, bytes] of folder.files) files.set(`folders/${name}/${path}`, bytes);
      continue;
    }
    if (folder.withheld) {
      unreadable.push({
        path: `folders/${name}`,
        reason: `${folder.error} (not copied: it holds files a backup leaves out)`,
      });
      continue;
    }
    for (const [path, bytes] of folder.raw) {
      const kept = `unreadable/folders/${name}/${path}`;
      files.set(kept, bytes);
      unreadable.push({ path: kept, reason: folder.error });
    }
  }
  return { files, unreadable, registries, resetPending };
}

async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The archive of a read project (`readProjectBackup`): every file listed with its size and SHA-256
 * in the manifest, zipped with it. Returns `{ name, bytes, manifest }`. `context` gives `reason`,
 * `imageVersion`, `sourceCommit`, `starter` and `now`; `zipSync` is the image's fflate.
 */
export async function archiveProjectBackup(read, { zipSync, context }) {
  const createdAt = context.now();
  const listed = [];
  for (const [path, bytes] of read.files)
    listed.push({ path, bytes: bytes.byteLength, sha256: await sha256(bytes) });
  const history = [...read.files].find(
    ([path]) => path.startsWith("history/") && path.endsWith("/history.sqlite"),
  );
  const format = history === undefined ? undefined : sqliteHeaderFormat(history[1]);
  const manifest = backupManifest({
    createdAt,
    reason: context.reason,
    imageVersion: context.imageVersion,
    sourceCommit: context.sourceCommit,
    starter: context.starter,
    files: listed,
    unreadable: read.unreadable,
    registries: read.registries,
    formats: format === undefined ? {} : { history: format },
    excluded: BACKUP_EXCLUDED,
    resetPending: read.resetPending,
  });
  return {
    name: backupArchiveName(context.starter, createdAt),
    bytes: zipSync(backupEntries(read.files, manifest), { level: 6 }),
    manifest,
  };
}

/**
 * The backup archive of the project in this origin's storage: holds the stores (`holdStores`, which
 * refuses while a runtime holds one), reads them (`readProjectBackup`), and archives them
 * (`archiveProjectBackup`, reason `download`).
 */
export async function buildProjectBackup({
  holdStores,
  indexedDB,
  backupFolders,
  zipSync,
  context,
}) {
  const held = await holdStores();
  let read;
  try {
    read = await readProjectBackup({ held, indexedDB, backupFolders });
  } finally {
    await held.release();
  }
  return archiveProjectBackup(read, { zipSync, context: { ...context, reason: "download" } });
}

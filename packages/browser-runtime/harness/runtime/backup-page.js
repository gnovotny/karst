// The backup case's page: seeds a project in this origin's storage with no service process (the
// SQLite pools through `backup-seed-worker.js`, the folders through the folder Worker, the project
// record), then runs the page's own backup builder, or its Reset, over it. Bytes cross to the test
// as base64.
import { BROWSER_IMAGE_BASE } from "/host/browser-layout.js";
import { backupFailure } from "/host/codes.js";
import { loadZip } from "/host/export-project.js";
import {
  backupHostFolders,
  folderWorker,
  KARSTBOX_FOLDER_ROOT,
  KARSTBOX_HOST_FOLDERS,
  KARSTBOX_RESET_KEEP,
  resetHostFolders,
} from "/host/host-folders.js";
import { buildProjectBackup } from "/host/project-backup.js";
import { holdProjectStores, PROJECT_RECORD, resetStores } from "/host/stores.js";

const base64 = (bytes) => {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Every file under each pool's `.opaque` directory reads, so the terminated Worker's handles are gone. */
async function poolsReadable(names) {
  const root = await navigator.storage.getDirectory();
  for (let attempt = 0; ; attempt++) {
    try {
      for (const name of names) {
        const opaque = await (
          await root.getDirectoryHandle(`.${name}`)
        ).getDirectoryHandle(".opaque");
        for await (const [, handle] of opaque.entries())
          await (await handle.getFile()).arrayBuffer();
      }
      return;
    } catch (error) {
      if (attempt >= 50) throw error;
      await sleep(100);
    }
  }
}

/** Runs `requests` in one folder Worker over `mounts`, answering each request's value. */
async function inFolders(mounts, requests) {
  const worker = folderWorker();
  try {
    await worker.request({ type: "open", root: KARSTBOX_FOLDER_ROOT, mounts });
    const values = [];
    for (const request of requests) values.push(await worker.request({ type: "call", ...request }));
    await worker.request({ type: "close" });
    return values;
  } finally {
    worker.stop(new Error("backup case folders are done"));
  }
}

const mountOf = (name) => KARSTBOX_HOST_FOLDERS.find((mount) => mount.name === name);

/**
 * Each registry's records (`{ [database]: { [key]: text } }`) stored as their UTF-8 bytes, as the
 * runtime stores them; a record that is not text is stored as it is (a damaged record).
 */
async function seedRegistries(registries) {
  for (const [name, records] of Object.entries(registries)) {
    const db = await new Promise((resolve, reject) => {
      const opening = indexedDB.open(name, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore("records");
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
    });
    try {
      const transaction = db.transaction("records", "readwrite");
      for (const [key, text] of Object.entries(records))
        transaction
          .objectStore("records")
          .put(typeof text === "string" ? new TextEncoder().encode(text) : text, key);
      await new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
  }
}

/**
 * Seeds `history` and `store` (`{ name, path, prefix }`), the project record `record`, the
 * database `registries` and `folders` (`{ [folder]: { [path]: text } }`); answers the pools'
 * exported bytes by archive path.
 */
export async function seedProject({ imageVersion, history, store, record, registries, folders }) {
  const sqliteUrl = new URL(
    `${BROWSER_IMAGE_BASE}${imageVersion}/node_modules/@sqlite.org/sqlite-wasm/dist/index.mjs`,
    location.href,
  ).href;
  const worker = new Worker("/host/backup-seed-worker.js", { type: "module" });
  let answer;
  try {
    answer = await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = (event) => reject(new Error(event.message ?? "seed Worker failed"));
      worker.postMessage({ sqliteUrl, history, store });
    });
  } finally {
    worker.terminate();
  }
  if (answer.error !== undefined) throw new Error(answer.error);
  await poolsReadable([history.name, store.name]);

  const root = await navigator.storage.getDirectory();
  const writable = await (
    await root.getFileHandle(PROJECT_RECORD, { create: true })
  ).createWritable();
  await writable.write(record);
  await writable.close();
  await seedRegistries(registries);

  const mounts = Object.keys(folders).map((name) => ({ mountId: mountOf(name).mountId, name }));
  const requests = [];
  for (const [name, files] of Object.entries(folders)) {
    const mount = mountOf(name).mountId;
    for (const [path, text] of Object.entries(files)) {
      if (path.includes("/"))
        requests.push({
          mount,
          op: "mkdir",
          args: [path.slice(0, path.lastIndexOf("/")), { recursive: true }],
        });
      requests.push({ mount, op: "writeFile", args: [path, new TextEncoder().encode(text)] });
    }
  }
  await inFolders(mounts, requests);
  return Object.fromEntries(
    Object.entries(answer.exported).map(([path, bytes]) => [path, base64(bytes)]),
  );
}

/** Each folder file's bytes as the folder Worker reads them, by `folders/<folder>/<path>`. */
export async function readFolders(paths) {
  const names = [...new Set(paths.map((path) => path.split("/")[1]))];
  const mounts = names.map((name) => ({ mountId: mountOf(name).mountId, name }));
  const values = await inFolders(
    mounts,
    paths.map((path) => {
      const [, name, ...rest] = path.split("/");
      return { mount: mountOf(name).mountId, op: "readFile", args: [rest.join("/")] };
    }),
  );
  return Object.fromEntries(paths.map((path, index) => [path, base64(values[index].result)]));
}

/** The page's backup of this origin's project, as `{ name, zip }` (base64), and the held locks after. */
export async function buildBackup({ imageVersion }) {
  const archive = await buildProjectBackup({
    holdStores: () =>
      holdProjectStores({ storage: navigator.storage, locks: navigator.locks }, backupFailure),
    indexedDB,
    backupFolders: () => backupHostFolders(),
    zipSync: (await loadZip(imageVersion)).zipSync,
    context: { imageVersion, starter: "empty", now: () => new Date() },
  });
  const { held = [] } = await navigator.locks.query();
  return {
    name: archive.name,
    zip: base64(archive.bytes),
    locks: held.map((lock) => lock.name).filter((name) => name.startsWith("karst/")),
  };
}

/** The page's Reset of this origin's project: answers the OPFS root's entries and the held locks after. */
export async function resetProject() {
  const storage = navigator.storage;
  await resetStores({
    storage,
    indexedDB,
    locks: navigator.locks,
    caches,
    resetFolders: () => resetHostFolders({ keep: KARSTBOX_RESET_KEEP }),
  });
  const entries = [];
  for await (const [name] of (await storage.getDirectory()).entries()) entries.push(name);
  const { held = [] } = await navigator.locks.query();
  return {
    entries: entries.sort(),
    locks: held.map((lock) => lock.name).filter((name) => name.startsWith("karst/")),
  };
}

/** Whether `path` (`folders/<folder>/<path>`) can be read through the folder Worker. */
export async function folderReadable(path) {
  try {
    await readFolders([path]);
    return true;
  } catch {
    return false;
  }
}

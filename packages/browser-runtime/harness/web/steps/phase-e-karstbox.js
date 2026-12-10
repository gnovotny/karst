// karstbox journey helpers, run in a sandbox-origin document while no karstbox runtime runs
// (`harness.run` in karstbox mode). Actions:
//   stores               the project's stores: history pool, SQLite and PGlite directories, IndexedDB databases
//   folders              each storage-backed folder's paths (listHostFolders)
//   write-folder         writes `files` (mount-relative path -> text) into the storage-backed
//                        folder named `folder` (`conversations`, `outcomes`), making parent folders
import {
  folderWorker,
  KARSTBOX_FOLDER_ROOT,
  KARSTBOX_HOST_FOLDERS,
  listHostFolders,
} from "../host-folders.js";

async function stores() {
  const root = await navigator.storage.getDirectory();
  const history = [];
  const sqlite = [];
  const pglite = [];
  for await (const [name, handle] of root.entries()) {
    if (name.startsWith(".host-accepted-history-") && handle.kind === "directory") {
      const files = [];
      for await (const [file] of handle.entries()) files.push(file);
      history.push({ name, files: files.length });
    }
    if (name.startsWith(".karst-sqlite-") && handle.kind === "directory") sqlite.push(name);
    if (name.startsWith(".karst-pglite-") && handle.kind === "directory") pglite.push(name);
  }
  const databases = (await indexedDB.databases()).map((entry) => entry.name).sort();
  return { history, sqlite: sqlite.sort(), pglite: pglite.sort(), databases };
}

/** Writes through the folder protocol the runtime's mount uses, with the folder's lock held. */
async function writeFolder(folder, files) {
  const { mountId, name } = KARSTBOX_HOST_FOLDERS.find((mount) => mount.name === folder);
  const worker = folderWorker();
  try {
    await worker.request({ type: "open", root: KARSTBOX_FOLDER_ROOT, mounts: [{ mountId, name }] });
    for (const [path, text] of Object.entries(files)) {
      if (path.includes("/"))
        await worker.request({
          type: "call",
          mount: mountId,
          op: "mkdir",
          args: [path.slice(0, path.lastIndexOf("/")), { recursive: true }],
        });
      await worker.request({
        type: "call",
        mount: mountId,
        op: "writeFile",
        args: [path, new TextEncoder().encode(text)],
      });
    }
    await worker.request({ type: "close" });
    return { written: Object.keys(files) };
  } finally {
    worker.stop(new Error(`the ${folder} write is done`));
  }
}

export default async function phaseEKarstbox({ action, folder, files } = {}) {
  if (action === "stores") return stores();
  if (action === "folders") return listHostFolders();
  if (action === "write-folder") return writeFolder(folder, files);
  throw new Error(`unknown karstbox step action ${action}`);
}

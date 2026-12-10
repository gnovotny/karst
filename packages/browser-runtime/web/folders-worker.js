// The folder Worker of the browser runtime's storage-backed folders. OPFS synchronous access
// handles exist only in Workers. The page's browser-node filesystem relays each folder operation
// here (`folders.js`) and awaits the answer while the calling process Worker stays parked in its
// synchronous call; nothing is answered before its OPFS commit. With no runtime running, the page
// resets and lists the folders through a Worker of its own (`host-folders.js`).
//
// Page -> Worker: `{ id, type: "open", root, mounts: [{ mountId, name }] }`, `{ id, type: "close" }`
//   and `{ id, type: "call", mount, op, args }`; the `pack*` ops reach the folder's packs
//   (`folder-packs.js`), opened at their first use. `{ id, type: "reset", root, mounts: [{ mountId,
//   name, keep }] }`, `{ id, type: "list", root, mounts }` and `{ id, type: "backup", root, mounts:
//   [{ mountId, name, skip }] }` lock, change or read, and release the folders in one request.
// Worker -> page: `{ id, value }` or `{ id, error: { code, message, storage, mountId? } }`;
//   `{ fatal }` if the queue itself failed or an answer could not be posted. `open` answers each
//   folder's index (`{ index: { [mountId]: entries } }`, `FolderVolume.snapshot`). A `call`
//   answers `{ result, changes }` (a read's bytes transferred), and a failed one carries `changes`
//   and `broken` in its error: `changes` are the index entries the call committed
//   (`FolderVolume.takeChanges`), which the page applies to its index on this answer and no other.
//   A call that broke the volume fails.
// The folders' OPFS directories, journal and Web Locks are `host-folder-volume.js`'s.
import {
  backupFolders,
  closeFolders,
  FolderError,
  folderPacksDirectory,
  listFolders,
  openFolders,
  resetFolders,
  storageFailure,
} from "./host-folder-volume.js";
import { FolderPacks } from "./folder-packs.js";

/** The volume's whole-path operations the page cannot answer from its index, called by name. */
const OPS = new Set(["readFile", "writeFile", "append", "mkdir", "rm", "rename", "utimes"]);
const PACK_OPS = {
  packList: "list",
  packIndex: "index",
  packRead: "read",
  packWrite: "write",
  packRemove: "remove",
};

function errorReply(error, action) {
  const owned = error instanceof FolderError ? error : storageFailure(error, action);
  return {
    code: owned.code,
    message: owned.message,
    storage: owned.storage,
    ...(error?.mountId === undefined ? {} : { mountId: error.mountId }),
    ...(error?.changes === undefined ? {} : { changes: error.changes, broken: error.broken }),
  };
}

/**
 * Serve the folder protocol on `scope` (this Worker's global; a test passes a fake). `storage`
 * returns the OPFS root (`navigator.storage.getDirectory()`); `locks` is `navigator.locks`.
 */
export function serveFolders(
  scope,
  { storage = () => navigator.storage.getDirectory(), locks = navigator.locks } = {},
) {
  /** mountId -> { entry, name, packs } */
  const folders = new Map();
  let root;

  async function handle(data) {
    switch (data.type) {
      case "open": {
        if (folders.size > 0)
          throw new FolderError("EBUSY", "folders are already open in this Worker");
        const entries = await openFolders({
          storage: await storage(),
          locks,
          root: data.root,
          mounts: data.mounts,
        });
        root = data.root;
        const index = {};
        for (const entry of entries) {
          const name = data.mounts.find((mount) => mount.mountId === entry.mountId).name;
          folders.set(entry.mountId, { entry, name, packs: undefined });
          index[entry.mountId] = entry.volume.snapshot();
        }
        return { index };
      }
      case "close": {
        const entries = [...folders.values()].map(({ entry }) => entry);
        for (const { packs } of folders.values()) (await packs?.catch(() => undefined))?.close();
        folders.clear();
        await closeFolders(entries);
        return { closed: true };
      }
      case "call": {
        const folder = folders.get(data.mount);
        if (folder === undefined) throw new FolderError("EBADF", "folder is not open");
        if (Object.hasOwn(PACK_OPS, data.op)) {
          folder.packs ??= (async () =>
            FolderPacks.open(await folderPacksDirectory(await storage(), root, folder.name)))();
          // A failed open is retried by the next call.
          const packs = await folder.packs.catch((error) => {
            folder.packs = undefined;
            throw error;
          });
          return { result: await packs[PACK_OPS[data.op]](...data.args) };
        }
        if (!OPS.has(data.op))
          throw new FolderError("ENOTSUP", `unsupported folder operation ${String(data.op)}`);
        const { volume } = folder.entry;
        try {
          const result = await volume[data.op](...data.args);
          return { result, changes: volume.takeChanges() };
        } catch (error) {
          const owned =
            error instanceof FolderError ? error : storageFailure(error, `folder ${data.op}`);
          throw Object.assign(owned, { changes: volume.takeChanges(), broken: volume.broken });
        }
      }
      case "reset":
      case "list":
      case "backup": {
        const store = { storage: await storage(), locks, root: data.root, mounts: data.mounts };
        if (data.type === "reset") return resetFolders(store);
        return data.type === "list" ? listFolders(store) : backupFolders(store);
      }
      default:
        throw new FolderError("EINVAL", `unknown folder request ${String(data.type)}`);
    }
  }

  // One queue: each operation runs alone, so a composed operation is atomic for every caller.
  // An answer that cannot be posted is fatal, not an error reply: the call may have committed, and
  // the page would never see its changes.
  let queue = Promise.resolve();
  scope.onmessage = ({ data }) => {
    queue = queue
      .then(async () => {
        let reply;
        let transfer = [];
        try {
          const value = await handle(data);
          reply = { id: data.id, value };
          if (value?.result instanceof Uint8Array) transfer = [value.result.buffer];
        } catch (error) {
          reply = {
            id: data.id,
            error: errorReply(error, `folder ${String(data.op ?? data.type)}`),
          };
        }
        scope.postMessage(reply, transfer);
      })
      .catch((error) => {
        scope.postMessage({ fatal: String(error?.stack ?? error) });
      });
  };
}

if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope)
  serveFolders(globalThis);

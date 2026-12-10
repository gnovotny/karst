// The browser runtime's storage-backed folders, page side.
//
// `/home/karstbox/.pi` and `/workspace/.karst/outcomes` are browser-node filesystem mounts whose
// provider forwards each operation to `folders-worker.js`, which keeps the folder in OPFS
// (`host-folder-volume.js`: OPFS directories, journal and Web Locks), so Pi's login and the drafts
// survive a reload.
//
// Route: a process Worker's synchronous `fs` call parks in `Atomics.wait` while this page runs the
// browser-node dispatcher (browser-node patch 0001); the dispatcher awaits the provider, which awaits
// the folder Worker's answer. The answer comes after the OPFS commit, so a call that returns is
// durable. Asynchronous `fs` calls take the same provider.
//
// Index: the page keeps each folder's namespace (`FolderIndex`) and answers `stat` and `readdir`
// from it without asking the Worker. It starts from the index the Worker answers `open` with and
// changes only by the changes the Worker reports a call committed, applied when that call's answer
// arrives (a failed call's too). This page is the folder's only writer (the Worker holds its Web
// Lock, and every write goes through this provider), so the copy is the Worker's index.
//
// Failures: a storage failure answers the call ENOSPC (quota, KST_BROWSER_STORAGE_QUOTA_EXCEEDED) or EIO (KST_STORAGE_FOLDER_UNAVAILABLE) and is
// reported through `onDiagnostic`; when the volume's storage and index may disagree it breaks, and
// the volume and this page's index refuse every later call EIO. If the folder Worker fails (an
// error event, a fatal report, or an operation that runs longer than `callTimeoutMs`), it is
// terminated, which releases its locks and handles, and every pending and later call is answered
// EIO. Nothing is acknowledged that was not committed.
import {
  folderDiagnostic,
  folderWorker,
  KARSTBOX_FOLDER_ROOT,
  KARSTBOX_HOST_FOLDERS,
  StorageFolderError,
} from "./host-folders.js";
import { FolderError, FolderIndex } from "./host-folder-volume.js";
import { BrowserRuntimeBootError } from "./runtime-boot-error.js";

const CALL_TIMEOUT_MS = 20_000;
/** How long close waits for the Worker to close the folders before it terminates the Worker. */
const CLOSE_TIMEOUT_MS = 5_000;

/** node's error for `code` on the call `ctx`; browser-node's `fsError` when the caller supplies it. */
function errorFactory(fsError) {
  return (code, ctx, detail) => {
    const message = detail?.startsWith(`${code}: `) ? detail.slice(code.length + 2) : detail;
    if (typeof fsError === "function") {
      return fsError(code, {
        syscall: ctx?.syscall,
        reportPath: ctx?.reportPath,
        ...(message ? { message } : {}),
      });
    }
    return Object.assign(
      new Error(`${code}: ${message ?? code}, ${ctx?.syscall ?? "fs"} '${ctx?.reportPath ?? ""}'`),
      { code, syscall: ctx?.syscall, path: ctx?.reportPath },
    );
  };
}

/**
 * Lock and open the folders, then return one browser-node provider factory per mount for
 * `NodeVfs.mount(path, provider)`. Rejects with a StorageFolderError (KST_STORAGE_FOLDER_UNAVAILABLE `unavailable`, or
 * KST_BROWSER_STORAGE_QUOTA_EXCEEDED for the quota) when another runtime holds a folder or its storage cannot be opened;
 * `onDiagnostic` gets it too. `close()` closes the folders and releases their locks; call it once
 * no process can make a folder call.
 */
export async function startFolders({
  mounts = KARSTBOX_HOST_FOLDERS,
  root = KARSTBOX_FOLDER_ROOT,
  onDiagnostic = () => {},
  fsError,
  workerUrl,
  createWorker,
  callTimeoutMs = CALL_TIMEOUT_MS,
  closeTimeoutMs = CLOSE_TIMEOUT_MS,
} = {}) {
  const owned = mounts.map(({ path, mountId, name }) => ({ path, mountId, name }));
  const toError = errorFactory(fsError);
  const reported = new Set();
  const report = (diagnostic) => {
    const key = JSON.stringify([diagnostic.code, diagnostic.repair.params]);
    if (reported.has(key)) return;
    reported.add(key);
    try {
      onDiagnostic(diagnostic);
    } catch {
      /* observer only */
    }
  };

  const worker = folderWorker({
    workerUrl,
    createWorker,
    onFail(error) {
      for (const { path } of owned) {
        report(
          folderDiagnostic({
            code: "EIO",
            mount: path,
            reason: "unavailable",
            detail: error.message,
          }),
        );
      }
    },
  });
  const request = (message, transfer = [], timeoutMs = callTimeoutMs) =>
    worker.request(message, transfer, timeoutMs);

  /**
   * mountId -> `{ index, broken }`: the folder's `FolderIndex`, from `open`'s answer, and the
   * failure that broke its volume.
   */
  const indexes = new Map();
  try {
    const opened = await request(
      { type: "open", root, mounts: owned.map(({ mountId, name }) => ({ mountId, name })) },
      [],
      0,
    );
    for (const { mountId } of owned) {
      const index = new FolderIndex();
      index.apply(opened.index[mountId]);
      indexes.set(mountId, { index, broken: undefined });
    }
  } catch (error) {
    worker.stop(new Error("folders did not open"));
    const diagnostic = folderDiagnostic({
      code: error?.code === "ENOSPC" ? "ENOSPC" : "EIO",
      mount: owned.find((mount) => mount.mountId === error?.mountId)?.path ?? owned[0]?.path ?? "",
      reason: error?.code === "EBUSY" ? "held" : "unavailable",
      detail: `${error?.code ?? "EIO"}: ${error?.message ?? error}`,
    });
    report(diagnostic);
    throw new StorageFolderError(diagnostic, { cause: error });
  }

  function provider({ path, mountId, name }, { prefix, events }) {
    const folder = indexes.get(mountId);
    const { index } = folder;
    const full = (local) => (local === "/" ? prefix : prefix + local);
    /** browser-node's `FsEntry` for a volume stat of `relative` ("" the root); `ino` follows the path. */
    const entry = (relative, stat) => ({
      path: `/${relative}`,
      name: relative === "" ? "/" : relative.slice(relative.lastIndexOf("/") + 1),
      uid: `folder:${name}:/${relative}`,
      isDir: stat.kind === "directory",
      isSymlink: false,
      size: stat.size,
      modifiedMs: stat.mtime,
      createdMs: stat.mtime,
      accessedMs: stat.mtime,
      changedMs: stat.mtime,
    });
    /** The Worker's answer's `result`, its committed changes applied to the index first. */
    const call = async (op, ctx, args, transfer) => {
      let answer;
      try {
        answer = await request({ type: "call", mount: mountId, op, args }, transfer);
      } catch (error) {
        if (error?.changes !== undefined) index.apply(error.changes);
        if (error?.broken === true) folder.broken ??= error;
        if (error?.storage === true) {
          report(folderDiagnostic({ code: error.code, mount: path, detail: error.message }));
        }
        throw toError(
          typeof error?.code === "string" ? error.code : "EIO",
          ctx,
          error?.storage === true || error?.workerFailed === true ? error.message : undefined,
        );
      }
      if (answer.changes !== undefined) index.apply(answer.changes);
      return answer.result;
    };
    /** Refuses EIO once the volume broke or the Worker failed. */
    const check = (ctx) => {
      if (folder.broken !== undefined || worker.failed)
        throw toError("EIO", ctx, folder.broken?.message ?? "the folder Worker failed");
    };
    /** `read(index)`, answered here: EIO once the volume or the Worker failed. */
    const local = (ctx, read) => {
      check(ctx);
      try {
        return read(index);
      } catch (error) {
        if (error instanceof FolderError) throw toError(error.code, ctx);
        throw error;
      }
    };
    // browser-node hands a provider normalized mount-local paths ("/" the root); the volume's
    // are relative ("" the root).
    const relative = (path) => path.slice(1);
    return {
      name: `karst-folder:${name}`,
      // What a caller holding bytes it read here (`node-modules.js`) asks before it answers them.
      check,
      stat: async (ctx, at) => local(ctx, (index) => entry(relative(at), index.stat(relative(at)))),
      readdir: async (ctx, at, opts) =>
        local(ctx, (index) => ({
          entries: index
            .readdir(relative(at), {
              recursive: opts?.recursive === true,
              depth: opts?.depth ?? Infinity,
            })
            .map((stat) => entry(stat.name, stat)),
          complete: true,
        })),
      readFile: (ctx, at) => call("readFile", ctx, [relative(at)]),
      readRange: (ctx, at, offset, length) => call("readFile", ctx, [relative(at), offset, length]),
      async writeFile(ctx, at, data) {
        // `data` views the request frame: copy just its bytes and hand the copy over.
        const bytes = new Uint8Array(data);
        await call("writeFile", ctx, [relative(at), bytes], [bytes.buffer]);
        events?.write(full(at));
      },
      async append(ctx, at, data) {
        const bytes = new Uint8Array(data);
        await call("append", ctx, [relative(at), bytes], [bytes.buffer]);
        events?.write(full(at));
      },
      async mkdir(ctx, at, opts) {
        const first = await call("mkdir", ctx, [
          relative(at),
          { recursive: opts.recursive === true },
        ]);
        events?.add(full(at));
        return typeof first === "string" ? `/${first}` : undefined;
      },
      async rm(ctx, at, opts) {
        await call("rm", ctx, [
          relative(at),
          { recursive: opts.recursive === true, force: opts.force === true },
        ]);
        events?.remove(full(at));
      },
      async rename(ctx, from, to) {
        await call("rename", ctx, [relative(from), relative(to)]);
        events?.move(full(from), full(to));
      },
      // Directories only (the volume's `utimes`); `atimeMs` is not kept.
      async utimes(ctx, at, _atimeMs, mtimeMs) {
        await call("utimes", ctx, [relative(at), mtimeMs]);
        return true;
      },
      // The folder's packs (`folder-packs.js`), by name; `node-modules.js` serves packages from them.
      packs: Object.freeze({
        /** Refuses EIO once the Worker failed; the volume's breakage leaves the packs whole. */
        check(ctx) {
          if (worker.failed) throw toError("EIO", ctx, "the folder Worker failed");
        },
        list: (ctx) => call("packList", ctx, []),
        index: (ctx, pack) => call("packIndex", ctx, [pack]),
        read: (ctx, pack, offset, length) => call("packRead", ctx, [pack, offset, length]),
        async write(ctx, pack, data) {
          const bytes = new Uint8Array(data);
          await call("packWrite", ctx, [pack, bytes], [bytes.buffer]);
        },
        remove: (ctx, pack) => call("packRemove", ctx, [pack]),
      }),
    };
  }

  let closed;
  return Object.freeze({
    mounts: Object.freeze(
      owned.map((mount) =>
        Object.freeze({
          path: mount.path,
          mountId: mount.mountId,
          provider: (context) => provider(mount, context),
        }),
      ),
    ),
    close() {
      closed ??= (async () => {
        let timer;
        try {
          // A Worker that does not answer is terminated, which also releases its locks and
          // handles; every acknowledged write was committed before its answer. A failed close
          // (a final flush) rejects with KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `teardown-failed`, so teardown reports it coded.
          if (!worker.failed) {
            await Promise.race([
              request({ type: "close" }, [], 0).catch((error) => {
                if (error?.workerFailed === true) return;
                throw new BrowserRuntimeBootError(
                  "teardown-failed",
                  new Error(
                    `storage-backed folder close failed: ${error?.code ?? "EIO"}: ${error?.message ?? error}`,
                  ),
                );
              }),
              new Promise((settle) => {
                timer = setTimeout(settle, closeTimeoutMs);
              }),
            ]);
          }
        } finally {
          clearTimeout(timer);
          worker.stop(new Error("folders are closed"));
        }
      })();
      return closed;
    },
  });
}

/**
 * Mount `folders` on browser-node's `vfs`. `parents` are `[root, memoryProvider]` pairs of the
 * memory mounts above the folders (`/workspace`, `/home/karstbox`): each folder's parent
 * directory is made there, so the namespace above a mount point is a real directory.
 * `routes[path]`, when given, mounts in place of that folder's provider: it receives the folder's
 * provider factory.
 */
export function mountFolders(vfs, folders, parents, routes = {}) {
  for (const folder of folders.mounts) {
    for (const [root, memory] of parents) {
      if (folder.path.startsWith(`${root}/`))
        memory.mkdirp(folder.path.slice(root.length, folder.path.lastIndexOf("/")) || "/");
    }
    const route = routes[folder.path];
    if (route !== undefined) vfs.mount(folder.path, route(folder.provider));
    else vfs.mount(folder.path, folder.provider);
  }
}

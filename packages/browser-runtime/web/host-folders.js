// Durable browser folders: configuration, diagnostics, Reset and listing.
import {
  KARSTBOX_FOLDER_ROOT,
  KARSTBOX_PI_AGENT_SUBDIRECTORY,
  KARSTBOX_HOME,
  KARSTBOX_SECRETS_FOLDER,
} from "./browser-storage.js";

/** karstbox's folders. `name` is the OPFS directory under the root and part of the lock name. */
export const KARSTBOX_HOST_FOLDERS = Object.freeze([
  Object.freeze({ path: `${KARSTBOX_HOME}/.pi`, mountId: 1, name: "pi" }),
  // Source-target drafts (`outcomes/drafts`) persist, as on Node (`[HUMAN]` 2026-09-30).
  Object.freeze({ path: "/workspace/.karst/outcomes", mountId: 2, name: "outcomes" }),
  // Every Pi conversation of the project: development, application and program chats.
  Object.freeze({
    path: "/workspace/.karst/state/conversations",
    mountId: 3,
    name: "conversations",
  }),
  // The installed packages and the extension builds. `node_modules` mounts through
  // `node-modules.js`, which serves the image's held packages and keeps the bytes it read.
  Object.freeze({ path: "/workspace/node_modules", mountId: 4, name: "node-modules" }),
  Object.freeze({
    path: "/workspace/.karst/state/library-extensions",
    mountId: 5,
    name: "library-extensions",
  }),
  // Helm Secrets: the project's environment file and its save's temporary file, so the
  // replacing rename stays inside this folder; Deploy's list of past deploys (`deploys.json`).
  Object.freeze({ path: `/workspace/${KARSTBOX_SECRETS_FOLDER}`, mountId: 6, name: "secrets" }),
]);
export { KARSTBOX_FOLDER_ROOT };
/**
 * karstbox Reset keeps the login, the saved Karst keys (`karst-keys.json`, whose active key is a
 * login in `auth.json`), Pi's global settings and the launch
 * preference, plus the classifier settings (the classifier credential is a login in `auth.json`); it deletes the conversation store, everything under `.karst/outcomes`, the Secrets environment file and Deploy's list.
 * Paths are relative to each mount.
 */
export const KARSTBOX_RESET_KEEP = Object.freeze({
  pi: Object.freeze(
    ["auth.json", "karst-keys.json", "settings.json", "agent-provider.json", "classifier.json"].map(
      (name) => `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/${name}`,
    ),
  ),
  outcomes: Object.freeze([]),
  conversations: Object.freeze([]),
  "node-modules": Object.freeze([]),
  "library-extensions": Object.freeze([]),
  secrets: Object.freeze([]),
});

const FOLDER_FAILURES = Object.freeze({
  "commit-failed": "could not commit a write",
  unavailable: "is unavailable",
  held: "is held by another runtime",
});

/**
 * The coded report of a folder storage failure (diagnostics.md KST_BROWSER_STORAGE_QUOTA_EXCEEDED, KST_STORAGE_FOLDER_UNAVAILABLE). `code` is the
 * POSIX code the guest got: ENOSPC is the browser quota; anything else is a failed commit, or with
 * `reason: "unavailable"` a folder that could not be opened or whose handler failed, or with
 * `reason: "held"` a folder another runtime holds (EBUSY).
 */
export function folderDiagnostic({ code, mount, reason = "commit-failed", detail }) {
  if (code === "ENOSPC") {
    return Object.freeze({
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      message:
        "KST_BROWSER_STORAGE_QUOTA_EXCEEDED: durable write refused (storage-folder): the browser storage quota is exhausted; " +
        "free browser storage, or export the project and reset",
      repair: Object.freeze({
        id: "free-browser-storage",
        params: Object.freeze({ component: "storage-folder" }),
      }),
      ...(detail === undefined ? {} : { detail: String(detail).slice(0, 512) }),
    });
  }
  const state = FOLDER_FAILURES[reason];
  if (state === undefined) throw new TypeError(`unknown folder failure reason ${reason}`);
  return Object.freeze({
    code: "KST_STORAGE_FOLDER_UNAVAILABLE",
    fault: "user",
    message:
      `KST_STORAGE_FOLDER_UNAVAILABLE: storage-backed folder ${mount} ${state}; ` +
      "reload the page; if it persists, download a backup, then start fresh",
    repair: Object.freeze({
      id: "restore-storage-folder",
      params: Object.freeze({ component: "storage-folder", mount, reason }),
    }),
    ...(detail === undefined ? {} : { detail: String(detail).slice(0, 512) }),
  });
}

/** A folder that could not be opened: carries its KST_STORAGE_FOLDER_UNAVAILABLE (or KST_BROWSER_STORAGE_QUOTA_EXCEEDED) diagnostic. */
export class StorageFolderError extends Error {
  constructor(diagnostic, options) {
    super(diagnostic.message, options);
    this.name = "StorageFolderError";
    this.code = diagnostic.code;
    this.fault = diagnostic.fault;
    this.repair = diagnostic.repair;
    this.params = diagnostic.repair.params;
    this.diagnostic = diagnostic;
  }
}

function defaultWorker(url) {
  return new Worker(url, { type: "module", name: "karst-folders" });
}

/**
 * The page's client of the folder Worker (`folders-worker.js`), which runs requests one at a time
 * in posting order. `request(message, transfer, timeoutMs)` resolves with the answer's `value` or
 * rejects with its `{ code, message, storage, mountId? }`. The Worker fails on an error event, a
 * `fatal` report, an unreadable message or a request that runs past its `timeoutMs` (0: no
 * deadline): it is terminated, which releases its locks and handles, `onFail` gets the error, and
 * every pending and later request rejects `{ code: "EIO", storage: false, workerFailed: true }`.
 * `stop(reason)` terminates it the same way without `onFail`.
 */
export function folderWorker({
  workerUrl = new URL("./folders-worker.js", import.meta.url).href,
  createWorker = defaultWorker,
  onFail = () => {},
} = {}) {
  const worker = createWorker(workerUrl);
  /** id -> { resolve, reject, timeoutMs, label }, in posting order: the Worker answers in that order. */
  const pending = new Map();
  let nextId = 0;
  let failure;
  const refusal = () => ({
    code: "EIO",
    message: failure.message,
    storage: false,
    workerFailed: true,
  });
  /**
   * One deadline, for the oldest pending request: it is the one running, and it started when its
   * predecessor was answered. A backlog behind a slow operation never times out on its wait.
   */
  let watchdog;
  const arm = () => {
    clearTimeout(watchdog);
    watchdog = undefined;
    const head = pending.values().next().value;
    if (failure !== undefined || head === undefined || head.timeoutMs <= 0) return;
    watchdog = setTimeout(
      () => fail(new Error(`no answer to folder ${head.label} within ${head.timeoutMs} ms`)),
      head.timeoutMs,
    );
  };
  const stop = (reason) => {
    if (failure !== undefined) return false;
    failure = reason;
    clearTimeout(watchdog);
    try {
      worker.terminate();
    } catch {
      /* already gone */
    }
    for (const { reject } of pending.values()) reject(refusal());
    pending.clear();
    return true;
  };
  const fail = (error) => {
    if (stop(error)) onFail(error);
  };
  worker.onmessage = ({ data }) => {
    if (data?.fatal !== undefined) {
      fail(new Error(`folder Worker failed: ${data.fatal}`));
      return;
    }
    const call = pending.get(data?.id);
    if (call === undefined) return;
    pending.delete(data.id);
    arm();
    if (data.error) call.reject(data.error);
    else call.resolve(data.value);
  };
  worker.onerror = (event) =>
    fail(new Error(`folder Worker failed: ${event?.message ?? "error event"}`));
  worker.onmessageerror = () => fail(new Error("folder Worker message could not be read"));
  return {
    get failed() {
      return failure !== undefined;
    },
    stop,
    request(message, transfer = [], timeoutMs = 0) {
      if (failure !== undefined) return Promise.reject(refusal());
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject, timeoutMs, label: String(message.op ?? message.type) });
        if (pending.size === 1) arm();
        try {
          worker.postMessage({ id, ...message }, transfer);
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
  };
}

function ownMounts(mounts) {
  const ids = new Set();
  for (const { path, mountId, name } of mounts) {
    if (
      typeof path !== "string" ||
      !path.startsWith("/") ||
      typeof name !== "string" ||
      !Number.isSafeInteger(mountId) ||
      mountId < 0 ||
      ids.has(mountId)
    ) {
      throw new TypeError("host folder mounts need unique ids, absolute paths and names");
    }
    ids.add(mountId);
  }
  return mounts.map(({ path, mountId, name }) => ({ path, mountId, name }));
}

/**
 * The StorageFolderError for a folder control that failed: KST_STORAGE_FOLDER_UNAVAILABLE for the failing mount,
 * `held` when another runtime of this origin holds it (EBUSY), or KST_BROWSER_STORAGE_QUOTA_EXCEEDED for the quota.
 */
function unavailable(error, owned) {
  const diagnostic = folderDiagnostic({
    code: error?.code === "ENOSPC" ? "ENOSPC" : "EIO",
    mount: owned.find((mount) => mount.mountId === error?.mountId)?.path ?? owned[0]?.path ?? "",
    reason: error?.code === "EBUSY" ? "held" : "unavailable",
    detail: `${error?.code ?? "EIO"}: ${error?.message ?? error}`,
  });
  return new StorageFolderError(diagnostic, { cause: error });
}

/**
 * karstbox Reset: with no runtime running, delete every entry of
 * each folder except `keep[name]`. A folder whose storage cannot be opened is deleted whole.
 * Returns, by folder name, `{ removed: <entries> }` or `{ removed: "all", keepLost }`; `keepLost`
 * true means kept files were deleted too (for `pi`: the login, so the visitor must sign in again).
 * Rejects with a StorageFolderError (KST_STORAGE_FOLDER_UNAVAILABLE `unavailable`) while a runtime holds a folder or when
 * its storage cannot be changed.
 */
export async function resetHostFolders({
  mounts = KARSTBOX_HOST_FOLDERS,
  root = KARSTBOX_FOLDER_ROOT,
  keep = KARSTBOX_RESET_KEEP,
  workerUrl,
  createWorker = defaultWorker,
} = {}) {
  const owned = ownMounts(mounts);
  const worker = folderWorker({ workerUrl, createWorker });
  try {
    return await worker.request({
      type: "reset",
      root,
      mounts: owned.map(({ mountId, name }) => ({ mountId, name, keep: [...(keep[name] ?? [])] })),
    });
  } catch (error) {
    throw unavailable(error, owned);
  } finally {
    worker.stop(new Error("folder reset is done"));
  }
}

/**
 * The folders a project backup reads, and the paths it leaves out of each: every folder but the
 * installed packages, which the lockfile in history reinstalls, and Pi's login and the saved Karst
 * keys, secrets that Reset keeps, with any temporary file of their saves (`backupFolders`).
 */
export const KARSTBOX_BACKUP_FOLDERS = Object.freeze(
  KARSTBOX_HOST_FOLDERS.filter(({ name }) => name !== "node-modules"),
);
export const KARSTBOX_BACKUP_SKIP = Object.freeze({
  pi: Object.freeze(
    ["auth.json", "karst-keys.json"].map((name) => `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/${name}`),
  ),
});

/**
 * With no runtime running, every file of each backup folder but its skipped paths, by folder
 * name (`backupFolders`, `host-folder-volume.js`). Rejects with a StorageFolderError
 * (KST_STORAGE_FOLDER_UNAVAILABLE) while a runtime holds a folder.
 */
export async function backupHostFolders({
  mounts = KARSTBOX_BACKUP_FOLDERS,
  root = KARSTBOX_FOLDER_ROOT,
  skip = KARSTBOX_BACKUP_SKIP,
  workerUrl,
  createWorker = defaultWorker,
} = {}) {
  const owned = ownMounts(mounts);
  const worker = folderWorker({ workerUrl, createWorker });
  try {
    return await worker.request({
      type: "backup",
      root,
      mounts: owned.map(({ mountId, name }) => ({ mountId, name, skip: [...(skip[name] ?? [])] })),
    });
  } catch (error) {
    throw unavailable(error, owned);
  } finally {
    worker.stop(new Error("folder backup is done"));
  }
}

/**
 * With no runtime running, the paths (files and directories, relative to the mount) in each
 * folder by name. Rejects with a StorageFolderError (KST_STORAGE_FOLDER_UNAVAILABLE) while a runtime holds a folder.
 */
export async function listHostFolders({
  mounts = KARSTBOX_HOST_FOLDERS,
  root = KARSTBOX_FOLDER_ROOT,
  workerUrl,
  createWorker = defaultWorker,
} = {}) {
  const owned = ownMounts(mounts);
  const worker = folderWorker({ workerUrl, createWorker });
  try {
    return await worker.request({
      type: "list",
      root,
      mounts: owned.map(({ mountId, name }) => ({ mountId, name })),
    });
  } catch (error) {
    throw unavailable(error, owned);
  } finally {
    worker.stop(new Error("folder listing is done"));
  }
}

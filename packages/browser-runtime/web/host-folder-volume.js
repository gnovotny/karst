import { FOLDER_LOCK_PREFIX } from "./browser-storage.js";

// One storage-backed folder kept in one OPFS directory. Runs in the folder Worker
// (`folders-worker.js`), because OPFS synchronous access handles exist only in Workers; it has no
// Worker or page dependencies, so Node tests drive it over a fake directory handle.
//
// Layout of the directory: `namespace.log`, an append-only journal of namespace changes (one JSON
// record per line after a header line), and `data-<id>`, the bytes of file `<id>`. A file's size is
// its data file's size. The volume answers whole-path operations on mount-relative paths ("" is
// the root), and every change commits before it returns:
// - a namespace change (create, mkdir, remove, rename) is appended and the journal flushed;
// - a write or an append flushes the file's data handle once, after all its bytes.
//
// Each entry has a modification time (ms since the epoch, never 0): a file's is its data file's
// OPFS time at open and the time of its last write after; a directory's is recorded in its journal
// record and moves when an entry in it is created, removed or renamed. proper-lockfile reads a lock
// directory's time to decide whether the lock is stale.
//
// Errors carry POSIX codes. Storage failures are `ENOSPC` (browser quota) or `EIO` (anything else)
// and are marked `storage: true`, so the Worker reports them as KST_BROWSER_STORAGE_QUOTA_EXCEEDED or KST_STORAGE_FOLDER_UNAVAILABLE. A failure that
// leaves the volume's storage and its in-memory index possibly apart breaks the volume: every later
// call answers EIO, so no write is acknowledged on a state this volume can no longer describe.

const JOURNAL = "namespace.log";
const HEADER = '{"karstFolderJournal":1}';
/** Cached synchronous access handles, least recently used closed first. */
const IDLE_HANDLES = 64;
const DATA = /^data-(\d+)$/u;
const encoder = new TextEncoder();
/** How long a runtime waits for a folder lock a closing document may still hold (a reload). */
export const LOCK_WAIT_MS = 3_000;

/** The current time in ms, never before the last one this Worker handed out. */
let lastTime = 0;
function now() {
  lastTime = Math.max(Date.now(), lastTime);
  return lastTime;
}

export class FolderError extends Error {
  constructor(code, message, { storage = false, cause } = {}) {
    super(`${code}: ${message}`, cause === undefined ? undefined : { cause });
    this.name = "FolderError";
    this.code = code;
    this.storage = storage;
  }
}

/** A browser storage failure: `QuotaExceededError` is ENOSPC, everything else EIO. */
export function storageFailure(error, action) {
  if (error instanceof FolderError) return error;
  const quota = error?.name === "QuotaExceededError";
  return new FolderError(
    quota ? "ENOSPC" : "EIO",
    `${action} failed: ${error?.name ?? "Error"}: ${error?.message ?? error}`,
    { storage: true, cause: error },
  );
}

const fail = (code, message) => {
  throw new FolderError(code, message);
};

/** A mount-relative path: "" is the root. Rejects absolute paths, `..`, NUL and non-strings. */
export function volumePath(value) {
  if (typeof value !== "string" || value.startsWith("/") || value.includes("\0"))
    fail("EINVAL", "invalid relative path");
  const parts = value.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) fail("EACCES", "path escapes the folder");
  return parts.join("/");
}

const parentOf = (name) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");

function offset(value) {
  if (!Number.isSafeInteger(value) || value < 0) fail("EINVAL", "invalid file offset or size");
  return value;
}

function writeAll(handle, bytes, at) {
  let done = 0;
  while (done < bytes.length) {
    const count = handle.write(bytes.subarray(done), { at: at + done });
    if (!Number.isSafeInteger(count) || count <= 0)
      throw new FolderError("EIO", "short OPFS write", { storage: true });
    done += count;
  }
}

/** An entry's kind, size and modification time in ms. */
function entryStat(node) {
  return { kind: node.kind, size: node.kind === "file" ? node.size : 0, mtime: node.mtime };
}

/**
 * A folder's namespace: each entry by mount-relative name ("" the root) and each directory's
 * entries. The volume keeps one beside its storage; the page keeps a copy (`folders.js`) that
 * answers stat and readdir, changed only by the changes the volume reports it committed.
 */
export class FolderIndex {
  /** name -> { kind: "directory", mtime } | { kind: "file", size, mtime, id? } */
  nodes = new Map([["", { kind: "directory", mtime: now() }]]);
  children = new Map([["", new Set()]]);
  /** Names changed since the last `takeChanges`, when tracked. */
  #touched;

  constructor({ track = false } = {}) {
    if (track) this.#touched = new Set();
  }

  set(name, node) {
    this.nodes.set(name, node);
    if (name !== "") this.children.get(parentOf(name))?.add(name);
    if (node.kind === "directory" && !this.children.has(name)) this.children.set(name, new Set());
    this.#touched?.add(name);
  }

  delete(name) {
    this.nodes.delete(name);
    this.children.delete(name);
    this.children.get(parentOf(name))?.delete(name);
    this.#touched?.add(name);
  }

  /** `name`'s node changed in place (its size or time). */
  touch(name) {
    this.#touched?.add(name);
  }

  /** The entry at `name`; ENOTDIR when a parent of it is a file, else ENOENT. */
  lookup(name) {
    const node = this.nodes.get(name);
    if (node !== undefined) return node;
    for (let at = parentOf(name); ; at = parentOf(at)) {
      const parent = this.nodes.get(at);
      if (parent !== undefined) fail(parent.kind === "file" ? "ENOTDIR" : "ENOENT", name);
    }
  }

  stat(name) {
    return entryStat(this.lookup(name));
  }

  /**
   * The entries of directory `name`, each `{ name, kind, size, mtime }` with `name` relative to the
   * folder root; `depth` levels down when `recursive`.
   */
  readdir(name, { recursive = false, depth = Infinity } = {}) {
    const out = [];
    const walk = (dir, levels) => {
      for (const child of this.children.get(dir)) {
        const node = this.nodes.get(child);
        out.push({ name: child, ...entryStat(node) });
        if (recursive && node.kind === "directory" && levels > 1) walk(child, levels - 1);
      }
    };
    if (this.lookup(name).kind !== "directory") fail("ENOTDIR", name);
    walk(name, depth);
    return out;
  }

  /** Every entry as a change that sets it, the root first. */
  entries() {
    return [...this.nodes].map(([name, node]) => [name, entryStat(node)]);
  }

  /** `[name, stat | null]` for each name changed since the last call: null when it is gone. */
  takeChanges() {
    const changes = [...this.#touched].map((name) => {
      const node = this.nodes.get(name);
      return [name, node === undefined ? null : entryStat(node)];
    });
    this.#touched.clear();
    return changes;
  }

  /** Apply `takeChanges` (or `entries`) output: removals first, then entries parents first. */
  apply(changes) {
    for (const [name, stat] of changes) if (stat === null) this.delete(name);
    const set = changes.filter(([, stat]) => stat !== null);
    set.sort(([left], [right]) => depthOf(left) - depthOf(right));
    for (const [name, stat] of set) this.set(name, stat);
  }
}

const depthOf = (name) => (name === "" ? 0 : name.split("/").length);

export class FolderVolume {
  #directory;
  #journal;
  #position = 0;
  #closed = false;
  /** @type {FolderError | undefined} */
  #broken;
  /** The namespace; files carry their data file's `id`. */
  #index = new FolderIndex({ track: true });
  #nextFile = 0;
  /** file id -> FileSystemSyncAccessHandle; insertion order is least recently used first. */
  #handles = new Map();

  /**
   * Open the folder stored in `directory` (a FileSystemDirectoryHandle). Replays the journal,
   * drops an incomplete final record a killed writer left, removes data files no entry names, and
   * refuses (EIO) a journal or data file that does not match. The caller holds the folder's lock.
   */
  static async open(directory) {
    let journal;
    try {
      journal = await (
        await directory.getFileHandle(JOURNAL, { create: true })
      ).createSyncAccessHandle();
    } catch (error) {
      throw storageFailure(error, "journal open");
    }
    const volume = new FolderVolume(directory, journal);
    try {
      await volume.#load();
      volume.takeChanges();
    } catch (error) {
      try {
        journal.close();
      } catch {
        /* the open failure is the report */
      }
      throw error instanceof FolderError ? error : storageFailure(error, "folder open");
    }
    return volume;
  }

  constructor(directory, journal) {
    this.#directory = directory;
    this.#journal = journal;
  }

  async #load() {
    const length = this.#journal.getSize();
    const bytes = new Uint8Array(length);
    let read = 0;
    while (read < length) {
      const count = this.#journal.read(bytes.subarray(read), { at: read });
      if (count <= 0) throw new FolderError("EIO", "journal read was short", { storage: true });
      read += count;
    }
    // Only complete lines count. A killed append can leave a partial final line, never a complete
    // wrong one: records are appended with one write and replied to only after the flush.
    const end = bytes.lastIndexOf(0x0a) + 1;
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end));
    } catch {
      throw new FolderError("EIO", "journal is not UTF-8", { storage: true });
    }
    const lines = text.split("\n").slice(0, -1);
    if (lines.length === 0) {
      this.#journal.truncate(0);
      writeAll(this.#journal, encoder.encode(`${HEADER}\n`), 0);
      this.#journal.flush();
      this.#position = encoder.encode(`${HEADER}\n`).length;
    } else {
      if (lines[0] !== HEADER)
        throw new FolderError("EIO", "journal header is not a Karst folder journal", {
          storage: true,
        });
      for (const line of lines.slice(1)) {
        let record;
        try {
          record = JSON.parse(line);
        } catch {
          throw new FolderError("EIO", "journal record is not JSON", { storage: true });
        }
        this.#apply(record);
      }
      if (end < length) {
        this.#journal.truncate(end);
        this.#journal.flush();
      }
      this.#position = end;
    }
    const live = new Map();
    for (const node of this.#index.nodes.values())
      if (node.kind === "file") live.set(`data-${node.id}`, node);
    const stale = [];
    for await (const [name, handle] of this.#directory.entries()) {
      const id = DATA.exec(name)?.[1];
      if (id === undefined) continue;
      this.#nextFile = Math.max(this.#nextFile, Number(id));
      const node = live.get(name);
      if (node === undefined) {
        stale.push(name);
        continue;
      }
      const file = await handle.getFile();
      node.size = file.size;
      if (Number.isFinite(file.lastModified) && file.lastModified > 0)
        node.mtime = file.lastModified;
      live.delete(name);
    }
    if (live.size > 0)
      throw new FolderError("EIO", `journal names missing data file ${[...live.keys()][0]}`, {
        storage: true,
      });
    // Bytes of removed or replaced files that were still open, or whose removal failed. No entry
    // names them, so a failure here only leaves them for the next open.
    for (const name of stale) await this.#directory.removeEntry(name).catch(() => undefined);
  }

  #apply(record) {
    if (!Array.isArray(record))
      throw new FolderError("EIO", "journal record is not an array", { storage: true });
    const [operation, name, value] = record;
    if (typeof name !== "string" || volumePath(name) !== name || name === "") {
      throw new FolderError("EIO", "journal record path is invalid", { storage: true });
    }
    switch (operation) {
      case "dir":
        this.#index.set(name, {
          kind: "directory",
          mtime: Number.isSafeInteger(value) && value > 0 ? value : now(),
        });
        break;
      case "file":
        if (!Number.isSafeInteger(value) || value <= 0)
          throw new FolderError("EIO", "journal file id is invalid", { storage: true });
        this.#index.set(name, { kind: "file", id: value, size: 0, mtime: now() });
        this.#nextFile = Math.max(this.#nextFile, value);
        break;
      case "remove":
        this.#index.delete(name);
        break;
      case "rename": {
        if (typeof value !== "string" || volumePath(value) !== value || value === "") {
          throw new FolderError("EIO", "journal rename target is invalid", { storage: true });
        }
        const moved = [...this.#index.nodes].filter(
          ([key]) => key === name || key.startsWith(`${name}/`),
        );
        this.#index.delete(value);
        for (const [key] of moved) this.#index.delete(key);
        for (const [key, node] of moved) this.#index.set(value + key.slice(name.length), node);
        break;
      }
      default:
        throw new FolderError("EIO", "journal record kind is unknown", { storage: true });
    }
  }

  /** Append one record and flush it; on failure the journal is cut back, or the volume breaks. */
  #commit(record) {
    const bytes = encoder.encode(`${JSON.stringify(record)}\n`);
    const at = this.#position;
    try {
      writeAll(this.#journal, bytes, at);
      this.#journal.flush();
    } catch (error) {
      const failure = storageFailure(error, "journal commit");
      try {
        this.#journal.truncate(at);
        this.#journal.flush();
      } catch (rollback) {
        this.#break(storageFailure(rollback, "journal rollback"));
      }
      throw failure;
    }
    this.#position = at + bytes.length;
    this.#apply(record);
    const time = now();
    const [, name, value] = record;
    for (const changed of record[0] === "rename" ? [name, value] : [name]) {
      const parent = this.#index.nodes.get(parentOf(changed));
      if (parent === undefined) continue;
      parent.mtime = time;
      this.#index.touch(parentOf(changed));
    }
  }

  /** A write reached storage (or may have): the file's time moves and its size is what storage holds. */
  #modified(name, node, handle) {
    this.#index.touch(name);
    node.mtime = now();
    try {
      node.size = handle.getSize();
    } catch (error) {
      this.#break(storageFailure(error, "size read"));
    }
  }

  #break(failure) {
    this.#broken ??= new FolderError("EIO", `folder storage is inconsistent (${failure.message})`, {
      storage: true,
      cause: failure,
    });
  }

  #checkParent(name) {
    if (name === "") fail("EACCES", "the folder root cannot change");
    const parent = this.#index.nodes.get(parentOf(name));
    if (parent === undefined) fail("ENOENT", parentOf(name));
    if (parent.kind !== "directory") fail("ENOTDIR", parentOf(name));
  }

  async #dataHandle(node, create = false) {
    let handle = this.#handles.get(node.id);
    if (handle === undefined) {
      const file = await this.#directory.getFileHandle(`data-${node.id}`, { create });
      handle = await file.createSyncAccessHandle();
    } else {
      this.#handles.delete(node.id);
    }
    this.#handles.set(node.id, handle);
    return handle;
  }

  #trimHandles() {
    for (const [id, handle] of this.#handles) {
      if (this.#handles.size <= IDLE_HANDLES) break;
      // Flushed at its last write; closing only releases the handle.
      handle.close();
      this.#handles.delete(id);
    }
  }

  /**
   * A removed or replaced file's bytes. Its entry is already gone from the journal, so failing to
   * delete them loses nothing: the next open removes data files no entry names.
   */
  async #discard(node) {
    // A broken volume cannot tell whether a journal record naming these bytes reached storage.
    if (node.kind !== "file" || this.#broken !== undefined) return;
    try {
      this.#handles.get(node.id)?.close();
      this.#handles.delete(node.id);
      await this.#directory.removeEntry(`data-${node.id}`);
    } catch {
      /* reclaimed at the next open */
    }
  }

  /**
   * One operation: refused on a closed or broken volume; any non-folder failure is a storage one.
   * An operation that broke the volume on its way to success (a size read after the data flush)
   * answers the breakage, not its result.
   */
  async #run(action, operation) {
    if (this.#closed) fail("EBADF", "folder is closed");
    if (this.#broken !== undefined) throw this.#broken;
    let result;
    try {
      result = await operation();
    } catch (error) {
      throw error instanceof FolderError ? error : storageFailure(error, action);
    }
    if (this.#broken !== undefined) throw this.#broken;
    return result;
  }

  /** The file at `name`, created (data file first, then its journal record) when missing. */
  async #file(name) {
    this.#checkParent(name);
    const existing = this.#index.nodes.get(name);
    if (existing !== undefined) {
      if (existing.kind !== "file") fail("EISDIR", name);
      return existing;
    }
    const id = this.#nextFile + 1;
    const created = { kind: "file", id, size: 0, mtime: now() };
    // The data file exists before its entry, so a replayed entry always has bytes.
    await this.#dataHandle(created, true);
    this.#nextFile = id;
    try {
      this.#commit(["file", name, id]);
    } catch (error) {
      // Kept when the volume broke: the record may be on storage, and a reopen needs its bytes.
      await this.#discard(created);
      throw error;
    }
    return this.#index.nodes.get(name);
  }

  #mkdir(name) {
    // The mount point itself exists: `mkdir` of the folder root answers EEXIST.
    if (name === "") fail("EEXIST", "the folder root exists");
    this.#checkParent(name);
    if (this.#index.nodes.has(name)) fail("EEXIST", name);
    this.#commit(["dir", name, now()]);
  }

  async #remove(name) {
    this.#checkParent(name);
    const node = this.#index.lookup(name);
    if (node.kind === "directory" && this.#index.children.get(name).size > 0)
      fail("ENOTEMPTY", name);
    this.#commit(["remove", name]);
    await this.#discard(node);
  }

  async #removeTree(name) {
    for (const child of [...this.#index.children.get(name)]) {
      if (this.#index.nodes.get(child).kind === "directory") await this.#removeTree(child);
      else await this.#remove(child);
    }
    await this.#remove(name);
  }

  /** `path`'s kind, size and modification time. */
  stat(path) {
    return this.#run("stat", async () => this.#index.stat(volumePath(path)));
  }

  /** `FolderIndex.readdir` of `path`. */
  readdir(path, options) {
    return this.#run("readdir", async () => this.#index.readdir(volumePath(path), options));
  }

  /** File `path`'s bytes from `at`, `length` of them or to its end, cut at its end. */
  readFile(path, at = 0, length) {
    return this.#run("readFile", async () => {
      const name = volumePath(path);
      const node = this.#index.lookup(name);
      if (node.kind !== "file") fail("EISDIR", name);
      const start = offset(at);
      const end = Math.min(node.size, length === undefined ? node.size : start + offset(length));
      const bytes = new Uint8Array(Math.max(0, end - start));
      const handle = await this.#dataHandle(node);
      let done = 0;
      while (done < bytes.length) {
        const count = handle.read(bytes.subarray(done), { at: start + done });
        if (count <= 0) break;
        done += count;
      }
      this.#trimHandles();
      return done === bytes.length ? bytes : bytes.slice(0, done);
    });
  }

  /**
   * Replace file `path`'s bytes, creating it. The bytes are written over the old ones from offset 0,
   * then the file is cut to their length and flushed once: a writer killed part way leaves the old
   * bytes past what it wrote, never an emptied file.
   */
  writeFile(path, bytes) {
    return this.#run("writeFile", async () => {
      if (!(bytes instanceof Uint8Array)) fail("EINVAL", "file bytes must be a Uint8Array");
      const name = volumePath(path);
      const node = await this.#file(name);
      const handle = await this.#dataHandle(node);
      try {
        writeAll(handle, bytes, 0);
        if (handle.getSize() > bytes.length) handle.truncate(bytes.length);
        handle.flush();
      } finally {
        // A failed write may have written part of the bytes; the size is what storage holds.
        this.#modified(name, node, handle);
      }
      this.#trimHandles();
      return null;
    });
  }

  /** Add `bytes` at the end of file `path`, creating it; one flush after all of them. */
  append(path, bytes) {
    return this.#run("append", async () => {
      if (!(bytes instanceof Uint8Array)) fail("EINVAL", "file bytes must be a Uint8Array");
      const name = volumePath(path);
      const node = await this.#file(name);
      const handle = await this.#dataHandle(node);
      try {
        writeAll(handle, bytes, handle.getSize());
        handle.flush();
      } finally {
        // A failed append may have written part of the bytes; the size is what storage holds.
        this.#modified(name, node, handle);
      }
      this.#trimHandles();
      return null;
    });
  }

  /** Make directory `path`; with `recursive`, its missing parents too, returning the first made. */
  mkdir(path, { recursive = false } = {}) {
    return this.#run("mkdir", async () => {
      const name = volumePath(path);
      if (!recursive) {
        this.#mkdir(name);
        return undefined;
      }
      const parts = name === "" ? [] : name.split("/");
      let first;
      for (let index = 1; index <= parts.length; index += 1) {
        const prefix = parts.slice(0, index).join("/");
        const existing = this.#index.nodes.get(prefix);
        if (existing === undefined) {
          this.#mkdir(prefix);
          first ??= prefix;
        } else if (existing.kind !== "directory") {
          fail(index === parts.length ? "EEXIST" : "ENOTDIR", prefix);
        }
      }
      return first;
    });
  }

  /** Remove `path`; a directory with entries only when `recursive`; a missing one is fine with `force`. */
  rm(path, { recursive = false, force = false } = {}) {
    return this.#run("rm", async () => {
      const name = volumePath(path);
      if (name === "") fail("EPERM", "the folder root cannot be removed");
      if (force && !this.#index.nodes.has(name)) {
        try {
          this.#index.lookup(name);
        } catch (error) {
          if (error.code === "ENOENT") return null;
          throw error;
        }
      }
      if (this.#index.lookup(name).kind === "directory" && recursive) await this.#removeTree(name);
      else await this.#remove(name);
      return null;
    });
  }

  /** Move `from` to `to`, replacing a file there or an empty directory. */
  rename(from, to) {
    return this.#run("rename", async () => {
      const source = volumePath(from);
      const target = volumePath(to);
      this.#checkParent(source);
      this.#checkParent(target);
      const node = this.#index.lookup(source);
      if (source === target) return null;
      if (target.startsWith(`${source}/`)) fail("EINVAL", "a directory cannot move into itself");
      const replaced = this.#index.nodes.get(target);
      if (replaced !== undefined) {
        if (replaced.kind !== node.kind)
          fail(replaced.kind === "directory" ? "EISDIR" : "ENOTDIR", target);
        if (replaced.kind === "directory" && this.#index.children.get(target).size > 0)
          fail("ENOTEMPTY", target);
      }
      this.#commit(["rename", source, target]);
      if (replaced !== undefined) await this.#discard(replaced);
      return null;
    });
  }

  /**
   * Set directory `path`'s modification time: proper-lockfile refreshes its lock directory's time
   * and treats a time it did not set as a lost lock. A directory's time is journaled, so it commits
   * as a repeated `dir` record. A file's time is its data file's OPFS time, which nothing can set:
   * refused rather than reported as set.
   */
  utimes(path, mtimeMs) {
    return this.#run("utimes", async () => {
      const name = volumePath(path);
      const node = this.#index.lookup(name);
      const mtime = Math.round(Number(mtimeMs));
      if (name === "" || node.kind !== "directory")
        fail("ENOTSUP", `cannot set the time of ${name || "the folder root"}`);
      if (!Number.isSafeInteger(mtime) || mtime <= 0) fail("EINVAL", "invalid modification time");
      const parent = this.#index.nodes.get(parentOf(name));
      const parentTime = parent.mtime;
      this.#commit(["dir", name, mtime]);
      // A time change is not an entry change in the parent.
      parent.mtime = parentTime;
      return null;
    });
  }

  /**
   * Remove every entry except `keep` (mount-relative file paths) and the directories that hold
   * them, deepest first; each removal commits like a guest `remove`. Used by karstbox Reset.
   */
  async removeAllExcept(keep = []) {
    if (this.#broken !== undefined) throw this.#broken;
    const kept = new Set();
    for (const path of keep) {
      const name = volumePath(path);
      if (this.#index.nodes.get(name)?.kind !== "file") continue;
      for (let at = name; at !== ""; at = parentOf(at)) kept.add(at);
    }
    const doomed = [...this.#index.nodes.keys()]
      .filter((name) => name !== "" && !kept.has(name))
      .sort(
        (left, right) =>
          right.split("/").length - left.split("/").length || (left < right ? 1 : -1),
      );
    for (const name of doomed) {
      const node = this.#index.nodes.get(name);
      this.#commit(["remove", name]);
      await this.#discard(node);
    }
    return doomed.length;
  }

  /** Every entry, as changes that set it: what the page's index starts from. */
  snapshot() {
    return this.#index.entries();
  }

  /**
   * The entries the operations since the last call changed, as `FolderIndex.apply` takes them.
   * Taken after every operation, failed ones too: a failure can follow a committed change.
   */
  takeChanges() {
    return this.#index.takeChanges();
  }

  /** Whether storage and index may disagree, so every later call answers EIO. */
  get broken() {
    return this.#broken !== undefined;
  }

  /** The mount-relative paths of every entry, sorted; for tests and Reset reports. */
  list() {
    return [...this.#index.nodes.keys()].filter((name) => name !== "").sort();
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    let failure;
    for (const handle of this.#handles.values()) {
      try {
        handle.flush();
        handle.close();
      } catch (error) {
        failure ??= error;
      }
    }
    this.#handles.clear();
    try {
      this.#journal.flush();
      this.#journal.close();
    } catch (error) {
      failure ??= error;
    }
    if (failure !== undefined) throw storageFailure(failure, "folder close");
  }
}

/**
 * Hold the Web Lock `name` until the returned release is called; EBUSY when another holder keeps
 * it past `waitMs` (a second runtime of this origin). A reloaded page waits, because the
 * old document's Worker may still hold the lock while it closes. `locks` is `navigator.locks`.
 */
export async function holdFolderLock(locks, name, { waitMs = LOCK_WAIT_MS } = {}) {
  if (typeof locks?.request !== "function")
    throw new FolderError("EIO", "Web Locks are unavailable", { storage: true });
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let settle;
  const outcome = new Promise((resolve) => {
    settle = resolve;
  });
  const options = waitMs > 0 ? { signal: AbortSignal.timeout(waitMs) } : { ifAvailable: true };
  const lease = locks.request(name, options, async (lock) => {
    settle(lock !== null);
    if (lock !== null) await held;
  });
  const acquired = await Promise.race([
    outcome,
    lease.then(
      () => false,
      (error) => {
        // The wait ran out: the lock is still held.
        if (error?.name === "TimeoutError" || error?.name === "AbortError") return false;
        throw storageFailure(error, "folder lock request");
      },
    ),
  ]);
  if (!acquired) {
    release();
    throw new FolderError("EBUSY", `${name} is held by another runtime`);
  }
  return async () => {
    release();
    await lease.catch(() => undefined);
  };
}

/** The Web Lock of folder `name` under the folder root `root`. */
export function folderLockName(root, name) {
  return `${FOLDER_LOCK_PREFIX}${root}/${name}`;
}

const STORE_NAME = /^[A-Za-z0-9_-]{1,64}$/u;
const PACKS = "packs";

/** The OPFS directory of folder `name` under `root` in `storage` (`navigator.storage.getDirectory()`). */
async function folderDirectory(storage, root, name) {
  if (!STORE_NAME.test(root) || !STORE_NAME.test(name))
    throw new FolderError("EINVAL", "invalid folder storage name");
  try {
    const top = await storage.getDirectoryHandle(root, { create: true });
    return await top.getDirectoryHandle(name, { create: true });
  } catch (error) {
    throw storageFailure(error, "folder directory open");
  }
}

/**
 * Folder `name`'s packs directory (`folder-packs.js`), beside the volume's files, which the volume
 * ignores. The caller holds the folder's lock.
 */
export async function folderPacksDirectory(storage, root, name) {
  const directory = await folderDirectory(storage, root, name);
  try {
    return await directory.getDirectoryHandle(PACKS, { create: true });
  } catch (error) {
    throw storageFailure(error, "packs directory open");
  }
}

/** Remove folder `name`'s whole OPFS directory; the caller holds its lock and no volume is open. */
async function removeFolderDirectory(storage, root, name) {
  try {
    const top = await storage.getDirectoryHandle(root, { create: true });
    await top.removeEntry(name, { recursive: true });
  } catch (error) {
    if (error?.name !== "NotFoundError") throw storageFailure(error, "folder directory removal");
  }
}

const withMount = (error, mountId) =>
  Object.assign(error instanceof FolderError ? error : storageFailure(error, "folder open"), {
    mountId,
  });

/**
 * Lock and open each of `mounts` (`{ mountId, name }`), or none: a failure releases what was
 * taken and carries the failing `mountId`. Returns `{ mountId, volume, release }` per mount.
 */
export async function openFolders({ storage, locks, root, mounts, waitMs }) {
  const opened = [];
  try {
    for (const { mountId, name } of mounts) {
      let release;
      try {
        release = await holdFolderLock(locks, folderLockName(root, name), { waitMs });
        const volume = await FolderVolume.open(await folderDirectory(storage, root, name));
        opened.push({ mountId, volume, release });
      } catch (error) {
        await release?.();
        throw withMount(error, mountId);
      }
    }
    return opened;
  } catch (error) {
    await closeFolders(opened).catch(() => undefined);
    throw error;
  }
}

/** Close each opened folder and release its lock; the first close failure is thrown after all. */
export async function closeFolders(entries) {
  let failure;
  for (const { volume, release } of entries) {
    try {
      await volume.close();
    } catch (error) {
      failure ??= error;
    }
    await release();
  }
  if (failure !== undefined) throw failure;
}

/**
 * karstbox Reset: with each folder's lock held, remove every entry of
 * `mounts[i].name` except its `keep` paths. A folder that cannot be opened (a corrupt journal,
 * missing bytes) or that fails while its entries are removed is deleted whole instead, and its
 * keep list is lost. Returns, by folder name, `{ removed: <entries> }` or `{ removed: "all",
 * keepLost }`, where `keepLost` says kept files (the login) were deleted too. Rejects EBUSY while a
 * runtime holds a folder, with the failing `mountId`.
 */
export async function resetFolders({ storage, locks, root, mounts, waitMs }) {
  const result = {};
  for (const { mountId, name, keep = [] } of mounts) {
    let release;
    try {
      release = await holdFolderLock(locks, folderLockName(root, name), { waitMs });
      let volume;
      try {
        volume = await FolderVolume.open(await folderDirectory(storage, root, name));
      } catch {
        await removeFolderDirectory(storage, root, name);
        result[name] = { removed: "all", keepLost: keep.length > 0 };
        continue;
      }
      try {
        // Packs hold installed packages only, which Reset never keeps. They go last: a Reset that
        // stops part-way has removed the install record first, so the next launch reinstalls
        // rather than trusting a record (and a load set) whose packages are gone.
        result[name] = { removed: await volume.removeAllExcept(keep) };
        await (
          await folderDirectory(storage, root, name)
        )
          .removeEntry(PACKS, { recursive: true })
          .catch((error) => {
            if (error?.name !== "NotFoundError") throw error;
          });
        await volume.close();
      } catch {
        await volume.close().catch(() => undefined);
        await removeFolderDirectory(storage, root, name);
        result[name] = { removed: "all", keepLost: keep.length > 0 };
      }
    } catch (error) {
      throw withMount(error, mountId);
    } finally {
      await release?.();
    }
  }
  return result;
}

/** The mount-relative paths in each folder by name, with each folder's lock held. */
export async function listFolders({ storage, locks, root, mounts, waitMs }) {
  const entries = await openFolders({ storage, locks, root, mounts, waitMs });
  const paths = {};
  try {
    for (const { mountId, volume } of entries)
      paths[mounts.find((item) => item.mountId === mountId).name] = volume.list();
  } finally {
    await closeFolders(entries);
  }
  return paths;
}

/** Every file under `directory` as `[path, bytes]`, raw, read through synchronous access handles. */
async function rawFiles(directory, prefix = "") {
  const files = [];
  for await (const [name, handle] of directory.entries()) {
    const path = `${prefix}${name}`;
    if (handle.kind === "directory") {
      files.push(...(await rawFiles(handle, `${path}/`)));
      continue;
    }
    const access = await handle.createSyncAccessHandle();
    try {
      const bytes = new Uint8Array(access.getSize());
      let done = 0;
      while (done < bytes.length) {
        const count = access.read(bytes.subarray(done), { at: done });
        if (count <= 0) break;
        done += count;
      }
      files.push([path, done === bytes.length ? bytes : bytes.slice(0, done)]);
    } finally {
      access.close();
    }
  }
  return files.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * The project backup's folders: with each folder's lock held, every file of `mounts[i].name` but
 * its `skip` paths and their `<path>.<suffix>` siblings (a save's temporary file, a lock), as
 * `{ files: [[path, bytes]] }` in path order. Each folder is opened as a
 * runtime opens it (`FolderVolume.open`), which may create its journal, trim a partial last line
 * and delete data files no record names. A folder that cannot be opened (a corrupt journal,
 * missing bytes) is read raw, as `{ raw: [[path, bytes]], error }`, so the backup keeps what the
 * volume cannot read; one with `skip` paths is not, since its raw files cannot be told apart, and
 * answers `{ withheld: true, error }`. Rejects EBUSY while a runtime holds a folder, with the
 * failing `mountId`.
 */
export async function backupFolders({ storage, locks, root, mounts, waitMs }) {
  const result = {};
  for (const { mountId, name, skip = [] } of mounts) {
    let release;
    try {
      release = await holdFolderLock(locks, folderLockName(root, name), { waitMs });
      const directory = await folderDirectory(storage, root, name);
      let volume;
      try {
        volume = await FolderVolume.open(directory);
      } catch (error) {
        const reason = String(error?.message ?? error);
        result[name] =
          skip.length > 0
            ? { withheld: true, error: reason }
            : { raw: await rawFiles(directory), error: reason };
        continue;
      }
      try {
        const files = [];
        for (const entry of await volume.readdir("", { recursive: true })) {
          if (entry.kind === "file" && !skip.some((path) => skipped(entry.name, path)))
            files.push([entry.name, await volume.readFile(entry.name)]);
        }
        result[name] = { files: files.sort(([left], [right]) => (left < right ? -1 : 1)) };
      } finally {
        await volume.close();
      }
    } catch (error) {
      throw withMount(error, mountId);
    } finally {
      await release?.();
    }
  }
  return result;
}

/** `name` is the skipped `path` or a sibling named after it (`<path>.<suffix>`). */
function skipped(name, path) {
  return name === path || name.startsWith(`${path}.`);
}

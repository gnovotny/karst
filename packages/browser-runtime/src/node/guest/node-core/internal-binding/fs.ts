// internalBinding('fs') for Node's own `lib/fs.js` and `internal/fs/*`.
//
// Node's binding contract (src/node_file.cc): every method takes a trailing request argument. `undefined`
// runs synchronously and returns or throws; `kUsePromises` returns a Promise; an `FSReqCallback` settles
// through `req.oncomplete` later. Each method here is one call to the page's filesystem over the existing
// transport: `host` (shared-memory, blocking) for the synchronous form, `hostAsync` (message port) otherwise.
// Paths resolve on browser-node's page-side VFS, symbolic links included.

import nodeBuffer from "../../builtins/buffer";
import { ctx, host, hostAsync } from "../../builtins/fs/host";
import { fdTable } from "../../builtins/fs/fd-table";
import { stdioSync } from "../../builtins/fs/transport";
import * as keepalive from "../../keepalive";
import { writeStdio } from "../../stdio";
import { deliverCallback } from "../../builtins/process";
import { isRawMode } from "../../console";
import { CWD } from "../../state";
import { dirname, relative, resolveFrom } from "../../../shared/vfs/path";
import type { FsEntry, WireCtx } from "../../../shared/vfs/entry";
import { formatFsMessage, ERRNO } from "../../../shared/wire/error";

const Buffer = nodeBuffer.Buffer;
export const kUsePromises = Symbol("fs_use_promises_symbol");
const UMASK = 0o022;
const O_ACCMODE = 3;
const O_CREAT = 0o100;
const O_EXCL = 0o200;
const O_TRUNC = 0o1000;
const O_APPEND = 0o2000;
const O_DIRECTORY = 0o200000;
const O_NOFOLLOW = 0o400000;
const W_FLAGS = 1 | O_CREAT | O_TRUNC;
const A_FLAGS = 1 | O_CREAT | O_APPEND;

function uvError(code: string, syscall: string, path?: string): Error {
  const known = ERRNO[code] ?? { errno: -22, message: "invalid argument" };
  const err = new Error(formatFsMessage(code, known.message, syscall, path)) as Error &
    Record<string, unknown>;
  err.errno = known.errno;
  err.code = code;
  err.syscall = syscall;
  if (path !== undefined) err.path = path;
  return err;
}

/** A binding path argument (string or Buffer) as the caller spelled it, and absolute. */
function given(path: unknown): string {
  return typeof path === "string" ? path : Buffer.from(path as Uint8Array).toString("utf8");
}
function abs(path: unknown): string {
  const p = given(path);
  return canonical(p) ? p : resolveFrom("/", CWD, p);
}

/** Absolute with no empty, `.` or `..` segment and no trailing slash: `resolveFrom` would return it unchanged. */
function canonical(p: string): boolean {
  if (p.charCodeAt(0) !== 47) return false;
  if (p.length === 1) return true;
  return p.charCodeAt(p.length - 1) !== 47 && !NOT_CANONICAL.test(p);
}
const NOT_CANONICAL = /\/\/|\/\.\.?(?:\/|$)/;

// ------------------------------------------------------------------- requests

class FSReqCallback {
  oncomplete: ((err: Error | null, value?: unknown) => void) | null = null;
  context: unknown = undefined;
  cancelled = false;
  constructor(public bigint = false) {}
  cancel() {
    this.cancelled = true;
  }
}

type Host = typeof host | typeof hostAsync;

/**
 * Runs `op` against the blocking host (no request) or the async host (a promise or a callback request),
 * then maps its answer to the binding's shape.
 */
function run<T>(req: unknown, op: (h: Host) => T | Promise<T>, map?: (value: T) => unknown): any {
  if (req === undefined) {
    const value = op(host) as T;
    return map ? map(value) : value;
  }
  const done = new Promise<T>((resolve) => resolve(op(hostAsync))).then((value) =>
    map ? map(value) : value,
  );
  if (req === kUsePromises) return done;
  const r = req as FSReqCallback;
  done.then(
    (value) => {
      if (!r.cancelled) deliverCallback(() => r.oncomplete?.call(r, null, value));
    },
    (err) => {
      if (!r.cancelled) deliverCallback(() => r.oncomplete?.call(r, err));
    },
  );
  return undefined;
}

/** A host call (sync or async) with `onError` applied to its failure. */
function caught<T>(call: () => T | Promise<T>, onError: (err: unknown) => T): T | Promise<T> {
  try {
    const value = call();
    return value instanceof Promise ? value.catch(onError) : value;
  } catch (err) {
    return onError(err);
  }
}

/** A synchronous body run in any request mode (for work that is not one host call). */
function local<T>(req: unknown, body: () => T): any {
  if (req === undefined) return body();
  const release = keepalive.refOperation();
  const done = new Promise<T>((resolve) => resolve(body())).finally(release);
  if (req === kUsePromises) return done;
  const r = req as FSReqCallback;
  done.then(
    (value) => !r.cancelled && deliverCallback(() => r.oncomplete?.call(r, null, value)),
    (err) => !r.cancelled && deliverCallback(() => r.oncomplete?.call(r, err)),
  );
  return undefined;
}

// ---------------------------------------------------------------- conversions

function inodeFor(entry: FsEntry): number {
  const uid = entry.uid;
  if (numbered(uid)) return Number(uid);
  const key = uid || entry.path;
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash === 0 ? 1 : hash;
}

/** `^[1-9][0-9]{0,14}$`: a provider that numbers its nodes reports the number. */
function numbered(uid: string): boolean {
  const n = uid.length;
  if (n === 0 || n > 15) return false;
  const first = uid.charCodeAt(0);
  if (first < 49 || first > 57) return false;
  for (let i = 1; i < n; i++) {
    const c = uid.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

/**
 * Node's shared stat arrays. Native stat fills them and a synchronous call returns them (the
 * caller copies the fields out at once); `realpathSync` also reads the last lstat's type from
 * `statValues` after the call.
 */
const globalStatValues = new Float64Array(36);
const bigintStatValues = new BigInt64Array(36);

function setTime(out: Float64Array, at: number, ms: number): void {
  const s = Math.floor(ms / 1000);
  out[at] = s;
  out[at + 1] = Math.round((ms - s * 1000) * 1e6);
}

/**
 * `[dev, mode, nlink, uid, gid, rdev, blksize, ino, size, blocks, atime s/ns, mtime s/ns,
 * ctime s/ns, birthtime s/ns]`, written into the shared array. A synchronous call returns the
 * shared array itself, as native stat does; an asynchronous one gets its own copy.
 */
function toStatArray(entry: FsEntry, bigint: boolean, sync: boolean): Float64Array | BigInt64Array {
  const out = globalStatValues;
  out[0] = 1;
  out[1] = (entry.isDir ? 0o040000 : entry.isSymlink ? 0o120000 : 0o100000) | (entry.mode ?? 0o777);
  out[2] = entry.isDir ? 2 : 1;
  out[3] = 0;
  out[4] = 0;
  out[5] = 0;
  out[6] = 4096;
  out[7] = inodeFor(entry);
  out[8] = entry.size;
  out[9] = Math.ceil(entry.size / 4096);
  setTime(out, 10, entry.accessedMs);
  setTime(out, 12, entry.modifiedMs);
  setTime(out, 14, entry.changedMs ?? entry.createdMs);
  setTime(out, 16, entry.createdMs);
  if (!bigint) return sync ? out : out.slice(0, 18);
  const big = sync ? bigintStatValues : new BigInt64Array(18);
  for (let i = 0; i < 18; i++) big[i] = BigInt(out[i]);
  return big;
}

/** A character device, for the process's own stdio descriptors. */
function stdioStat(bigint: boolean): Float64Array | BigInt64Array {
  const values = [1, 0o020620, 1, 0, 0, 0, 4096, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  return bigint ? BigInt64Array.from(values, (v) => BigInt(v)) : Float64Array.from(values);
}

function encodeName(name: string, encoding: unknown): string | Buffer {
  if (encoding === "buffer") return Buffer.from(name, "utf8");
  if (!encoding || encoding === "utf8" || encoding === "utf-8") return name;
  return Buffer.from(name, "utf8").toString(encoding as BufferEncoding);
}

const direntType = (entry: FsEntry) => (entry.isSymlink ? 3 : entry.isDir ? 2 : 1);

// ------------------------------------------------------------------ descriptors

/** fds 0-2 are this process's stdio; aliases are `/dev/std*` opened by path. */
const aliases = new Map<number, 0 | 1 | 2>();
let nextAlias = 1 << 24;

function stdioOf(fd: number): 0 | 1 | 2 | undefined {
  if (fd === 0 || fd === 1 || fd === 2) return fd;
  return aliases.get(fd);
}

function devStdio(path: string): 0 | 1 | 2 | undefined {
  switch (path) {
    case "/dev/stdin":
    case "/dev/tty":
      return 0;
    case "/dev/stdout":
      return 1;
    case "/dev/stderr":
      return 2;
    default:
      return undefined;
  }
}

function pathOf(fd: number): string {
  return (fdTable.get(fd) as { filePath?: string } | undefined)?.filePath ?? "";
}

function readStdin(dest: Uint8Array, offset: number, length: number): number {
  if (length <= 0) return 0;
  const raw = isRawMode();
  const answer = stdioSync({ op: "io.read", fd: 0, length, blocking: !raw });
  const bytes = answer.parts[0];
  if (!bytes?.length) {
    if (raw && !answer.value?.eof) throw uvError("EAGAIN", "read");
    return 0;
  }
  const n = Math.min(bytes.length, length);
  dest.set(bytes.subarray(0, n), offset);
  return n;
}

function readAllStdin(): Buffer {
  const chunks: Uint8Array[] = [];
  for (;;) {
    const answer = stdioSync({ op: "io.read", fd: 0, length: 64 * 1024, blocking: true });
    const bytes = answer.parts[0];
    if (bytes?.length) chunks.push(new Uint8Array(bytes));
    if (answer.value.eof) break;
  }
  return Buffer.concat(chunks);
}

function position(value: unknown): number | null {
  if (typeof value === "bigint") return value < 0n ? null : Number(value);
  if (typeof value !== "number" || value < 0) return null;
  return value;
}

function view(buffer: ArrayBufferView): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

// ---------------------------------------------------------------------- jobs

class FileHandle {
  constructor(public fd: number) {}
  getAsyncId() {
    return this.fd;
  }
  close(): Promise<void> {
    return run(kUsePromises, (h) => h.close(ctx("close", ""), this.fd)).then(() => {
      fdTable.delete(this.fd);
    });
  }
  closeSync() {
    host.close(ctx("close", ""), this.fd);
    fdTable.delete(this.fd);
  }
  releaseFD() {
    return this.fd;
  }
}

class ReadFileJob {
  ondone: ((this: ReadFileJob, ...args: unknown[]) => void) | null = null;
  context: unknown;
  constructor(
    _path: unknown,
    private flags: number,
  ) {}
  run(path: unknown): undefined {
    // `readFileBytes` keeps the /dev/std* aliases and Node's `read` error on a directory.
    const work = Promise.resolve().then(() => readFileBytes(path, this.flags, kUsePromises));
    work.then(
      (bytes) =>
        deliverCallback(() => this.ondone?.call(this, null, bytes, -1, bytes.length, null)),
      (err) => deliverCallback(() => this.ondone?.call(this, err)),
    );
    return undefined;
  }
}

/**
 * `fs.promises.cp` of a tree into a new directory with no filter (lib/internal/fs/cp/cp.js
 * `copyDirNative`): the page's `cp` copies it in one call.
 */
class CpDirJob {
  ondone: ((this: CpDirJob, err: Error | null) => void) | null = null;
  constructor(
    private src: string,
    private dest: string,
    private force: boolean,
    private dereference: boolean,
    private errorOnExist: boolean,
    private verbatimSymlinks: boolean,
    private preserveTimestamps: boolean,
  ) {}
  run(): undefined {
    hostAsync
      .cp(ctx("cp", this.src), abs(this.src), abs(this.dest), {
        recursive: true,
        force: this.force,
        errorOnExist: this.errorOnExist,
        dereference: this.dereference,
        verbatimSymlinks: this.verbatimSymlinks,
        preserveTimestamps: this.preserveTimestamps,
      })
      .then(
        () => deliverCallback(() => this.ondone?.call(this, null)),
        (err) => deliverCallback(() => this.ondone?.call(this, err)),
      );
    return undefined;
  }
}

class WriteFileJob {
  ondone: ((this: WriteFileJob, err: Error | null) => void) | null = null;
  constructor(
    _path: unknown,
    private flags: number,
    private mode: number,
    private data: ArrayBufferView | string,
  ) {}
  run(path: unknown): undefined {
    const bytes = typeof this.data === "string" ? Buffer.from(this.data, "utf8") : view(this.data);
    // `writeFileBytes` keeps the /dev/std* aliases, the mode on append and the short-write loop.
    // Its request form takes only `w` and `a`; other flags (`wx`, `r+`) use its synchronous form.
    const flags = this.flags;
    const work = Promise.resolve().then(() =>
      flags === W_FLAGS || flags === A_FLAGS
        ? writeFileBytes(path, bytes, flags, this.mode, kUsePromises)
        : writeFileBytes(path, bytes, flags, this.mode),
    );
    work.then(
      () => deliverCallback(() => this.ondone?.call(this, null)),
      (err) => deliverCallback(() => this.ondone?.call(this, err)),
    );
    return undefined;
  }
}

// -------------------------------------------------------------------- readdir

function readdirShape(entries: FsEntry[], encoding: unknown, withFileTypes: boolean): unknown {
  const names = entries.map((entry) => encodeName(entry.name, encoding));
  if (!withFileTypes) return names;
  return [names, entries.map(direntType)];
}

type HostStep = (h: Host) => unknown;

/** Runs a generator of host calls on the synchronous or the asynchronous host. */
function drive<T>(h: Host, steps: Generator<HostStep, T, any>): T | Promise<T> {
  const resume = (value: unknown, error?: { error: unknown }): T | Promise<T> => {
    for (;;) {
      const next = error ? steps.throw(error.error) : steps.next(value);
      error = undefined;
      if (next.done) return next.value;
      let out: unknown;
      try {
        out = next.value(h);
      } catch (err) {
        error = { error: err };
        continue;
      }
      if (out instanceof Promise)
        return out.then(
          (v) => resume(v),
          (err) => resume(undefined, { error: err }),
        );
      value = out;
    }
  };
  return resume(undefined);
}

/**
 * Node's recursive readdir descends into a link that names a directory (node_file.cc); the page
 * lists real directories only. A link cycle ends in the page's ELOOP, as Node's does.
 */
function* listRecursive(c: WireCtx, root: string): Generator<HostStep, FsEntry[], any> {
  const out: FsEntry[] = [];
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.shift()!;
    const listing: { entries: FsEntry[] } = yield (h) => h.readdir(c, dir, { recursive: true });
    for (const entry of listing.entries) {
      out.push(entry);
      if (!entry.isSymlink) continue;
      let target: FsEntry | undefined;
      try {
        target = yield (h) => h.stat(ctx("scandir", entry.path), entry.path);
      } catch (err) {
        // A dangling link is listed and not descended, as in Node.
        if ((err as { code?: string }).code !== "ENOENT") throw err;
      }
      if (target?.isDir) pending.push(entry.path);
    }
  }
  return out;
}

/** `readdirRecursive`: relative paths, or `[names, types, counts, dirs]` grouped by directory. */
function recursiveShape(
  root: string,
  entries: FsEntry[],
  encoding: unknown,
  withFileTypes: boolean,
): unknown {
  const byDir = new Map<string, FsEntry[]>();
  for (const entry of entries) {
    const rel = relative(root, dirname(entry.path));
    const key = rel === "." ? "" : rel;
    let list = byDir.get(key);
    if (!list) byDir.set(key, (list = []));
    list.push(entry);
  }
  const order = [""];
  for (let i = 0; i < order.length; i++) {
    for (const entry of byDir.get(order[i]) ?? []) {
      // A link `listRecursive` descended into lists its children under the link's own path.
      const dir = order[i] === "" ? entry.name : `${order[i]}/${entry.name}`;
      if (entry.isDir || byDir.has(dir)) order.push(dir);
    }
  }
  if (!withFileTypes) {
    const out: unknown[] = [];
    for (const dir of order)
      for (const entry of byDir.get(dir) ?? [])
        out.push(encodeName(dir === "" ? entry.name : `${dir}/${entry.name}`, encoding));
    return out;
  }
  const names: unknown[] = [];
  const types: number[] = [];
  const counts: number[] = [];
  for (const dir of order) {
    const list = byDir.get(dir) ?? [];
    counts.push(list.length);
    for (const entry of list) {
      names.push(encodeName(entry.name, encoding));
      types.push(direntType(entry));
    }
  }
  return [
    names,
    Uint8Array.from(types),
    Uint32Array.from(counts),
    order.map((d) => encodeName(d, encoding)),
  ];
}

// ---------------------------------------------------------------------- the binding

function writeBytes(req: unknown, fd: number, bytes: Uint8Array, pos: unknown): unknown {
  const out = stdioOf(fd);
  if (out !== undefined) {
    return local(req, () => {
      if (out === 0) throw uvError("EBADF", "write");
      writeStdio(out, new Uint8Array(bytes));
      return bytes.length;
    });
  }
  return run(req, (h) => h.write(ctx("write", pathOf(fd)), fd, bytes, position(pos)));
}

function readInto(
  req: unknown,
  fd: number,
  buffer: ArrayBufferView,
  offset: number,
  length: number,
  pos: unknown,
): unknown {
  const target = view(buffer);
  if (stdioOf(fd) === 0) return local(req, () => readStdin(target, offset, length));
  if (length === 0) return local(req, () => 0);
  return run(
    req,
    (h) => h.read(ctx("read", pathOf(fd)), fd, length, position(pos)),
    (bytes: Uint8Array) => {
      target.set(bytes, offset);
      return bytes.length;
    },
  );
}

function openFd(h: Host, path: unknown, flags: number, mode: number): number | Promise<number> {
  const p = abs(path);
  const remember = (fd: number) => {
    fdTable.set(fd, { fd, filePath: p } as never);
    return fd;
  };
  const open = () => {
    const opened = h.open(ctx("open", given(path)), p, flags, (mode ?? 0o666) & ~UMASK);
    return typeof opened === "number" ? remember(opened) : opened.then(remember);
  };
  if ((flags & (O_DIRECTORY | O_NOFOLLOW)) === 0) return open();
  // An exclusive create refuses any existing entry, a link included, in the page's open, so it
  // needs no O_NOFOLLOW check.
  if ((flags & O_DIRECTORY) === 0 && (flags & (O_CREAT | O_EXCL)) === (O_CREAT | O_EXCL))
    return open();
  // The page opens by path and follows links; these two flags are checked here first. A missing
  // entry is left to the open, which creates it or reports ENOENT.
  const check = (entry: FsEntry | undefined) => {
    if (entry?.isSymlink && flags & O_NOFOLLOW) throw uvError("ELOOP", "open", given(path));
    if (entry && !entry.isDir && flags & O_DIRECTORY) throw uvError("ENOTDIR", "open", given(path));
  };
  const c = ctx("open", given(path));
  const entry = caught(
    () => (flags & O_NOFOLLOW ? h.lstat(c, p) : h.stat(c, p)) as FsEntry | Promise<FsEntry>,
    (err): undefined => {
      if ((err as { code?: string }).code === "ENOENT") return undefined;
      throw err;
    },
  );
  if (entry instanceof Promise)
    return entry.then((found) => {
      check(found);
      return open();
    });
  check(entry);
  return open();
}

function lstatOrStat(kind: "stat" | "lstat") {
  return (path: unknown, bigint: boolean, req: unknown, throwIfNoEntry?: boolean) => {
    const p = abs(path);
    if (kind === "stat" && devStdio(p) !== undefined) return local(req, () => stdioStat(!!bigint));
    const c = ctx(kind, given(path));
    // A trailing slash names a directory: Linux follows a link there even for lstat, and a file
    // answers ENOTDIR. `abs` drops the slash, so it is checked here.
    const slash = p !== "/" && given(path).endsWith("/");
    const follow = slash ? "stat" : kind;
    const map = (entry: FsEntry | undefined) => {
      if (slash && entry && !entry.isDir) {
        if (throwIfNoEntry === false) return undefined;
        throw uvError("ENOTDIR", kind, given(path));
      }
      return entry && toStatArray(entry, !!bigint, req === undefined);
    };
    if (throwIfNoEntry !== false) return run(req, (h) => h[follow](c, p), map);
    // Node answers `undefined` for a missing entry instead of throwing.
    const missing = (err: unknown): undefined => {
      const code = (err as { code?: string }).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw err;
    };
    return run(req, (h) => caught(() => h[follow](c, p), missing), map);
  };
}

/**
 * A whole file in one host call where Node's lib takes open, fstat, read and close. With a
 * request, only the read-only forms: a file descriptor (from its offset) or a path.
 */
function readFileBytes(path: unknown, flags: number, req: typeof kUsePromises): Promise<Buffer>;
function readFileBytes(path: unknown, flags: number, req?: unknown): Buffer;
function readFileBytes(path: unknown, flags: number, req?: unknown): Buffer | Promise<Buffer> {
  if (typeof path === "number") {
    if (stdioOf(path) === 0) return local(req, readAllStdin);
    return run(req, (h) => h.readFileFd(ctx("read", pathOf(path)), path));
  }
  const p = abs(path);
  if (devStdio(p) === 0) return local(req, readAllStdin);
  if ((flags & O_ACCMODE) === 0) {
    const c = ctx("open", given(path));
    return run(req, (h) => caught(() => h.readFile(c, p), readOfDirectory));
  }
  const fd = host.open(ctx("open", given(path)), p, flags, 0o644);
  try {
    return host.readFileFd(ctx("read", p), fd);
  } finally {
    host.close(ctx("close", p), fd);
  }
}

/** The host refuses a directory at the open; Node's open succeeds and its read fails. */
function readOfDirectory(err: unknown): never {
  throw (err as { code?: string }).code === "EISDIR" ? uvError("EISDIR", "read") : err;
}

function readFileUtf8(path: unknown, flags: number): string {
  return readFileBytes(path, flags).toString("utf8");
}

function writeFileUtf8(path: unknown, data: string, flags: number, mode: number): void {
  writeFileBytes(path, Buffer.from(data, "utf8"), flags, mode);
}

/**
 * A whole file written in one host call where Node's lib takes open, write and close. With a
 * request, only the path forms with flags `w` or `a`.
 */
function writeFileBytes(
  path: unknown,
  bytes: Uint8Array,
  flags: number,
  mode: number,
  req: typeof kUsePromises,
): Promise<void>;
function writeFileBytes(
  path: unknown,
  bytes: Uint8Array,
  flags: number,
  mode: number,
  req?: unknown,
): void;
function writeFileBytes(
  path: unknown,
  bytes: Uint8Array,
  flags: number,
  mode: number,
  req?: unknown,
): void | Promise<void> {
  if (req !== undefined) {
    const p = abs(path);
    const out = devStdio(p);
    if (out !== undefined && out !== 0) return local(req, () => writeStdio(out, bytes.slice()));
    const c = ctx("open", given(path));
    if (flags === A_FLAGS) return run(req, (h) => h.append(c, p, bytes, (mode ?? 0o666) & ~UMASK));
    return run(req, () => hostAsync.writeFile(c, p, bytes, undefined, (mode ?? 0o666) & ~UMASK));
  }
  if (typeof path === "number") {
    for (let at = 0; at < bytes.length;)
      at += writeBytes(undefined, path, bytes.subarray(at), null) as number;
    return;
  }
  const p = abs(path);
  const out = devStdio(p);
  if (out !== undefined && out !== 0) {
    writeStdio(out, bytes.slice());
    return;
  }
  const c = ctx("open", given(path));
  if (flags === W_FLAGS) return host.writeFile(c, p, bytes, (mode ?? 0o666) & ~UMASK);
  if (flags === A_FLAGS) return host.append(c, p, bytes, (mode ?? 0o666) & ~UMASK);
  const fd = host.open(c, p, flags, (mode ?? 0o666) & ~UMASK);
  try {
    for (let at = 0; at < bytes.length;)
      at += host.write(ctx("write", p), fd, bytes.subarray(at), null);
  } finally {
    host.close(ctx("close", p), fd);
  }
}

function statfs(path: unknown, bigint: boolean, req: unknown) {
  const p = abs(path);
  return run(
    req,
    (h) => h.statfs(ctx("statfs", given(path)), p),
    (df: { used: number; capacity: number }) => {
      const blocks = Math.ceil(df.capacity / 4096);
      const free = Math.ceil((df.capacity - df.used) / 4096);
      const values = [0x65735546, 4096, blocks, free, free, 1024, 1024];
      return bigint ? BigInt64Array.from(values, (v) => BigInt(v)) : Float64Array.from(values);
    },
  );
}

function validateExists(syscall: string) {
  return (path: unknown, _uid: number, _gid: number, req: unknown) =>
    run(
      req,
      (h) => (syscall === "lchown" ? h.lstat : h.stat)(ctx(syscall, given(path)), abs(path)),
      () => undefined,
    );
}

/**
 * The page changes an fd's mode by path (`fchmod`), so an fd opened in this Worker follows a
 * rename made here. A rename by another Worker is not seen.
 */
function renameOpenFds(from: string, to: string): void {
  for (const handle of fdTable.values()) {
    const entry = handle as { filePath?: string };
    const at = entry.filePath;
    if (at === from) entry.filePath = to;
    else if (at?.startsWith(from + "/")) entry.filePath = to + at.slice(from.length);
  }
}

function cpSyncCheckPaths(
  src: string,
  dest: string,
  _dereference: boolean,
  recursive: boolean,
): void {
  const from = abs(src);
  const to = abs(dest);
  const srcEntry = host.stat(ctx("cp", src), from);
  const fail = (code: string, message: string) => {
    throw Object.assign(new Error(message), { code });
  };
  let destEntry: FsEntry | undefined;
  try {
    destEntry = host.stat(ctx("cp", dest), to);
  } catch {}
  if (destEntry) {
    if (from === to) fail("ERR_FS_CP_EINVAL", `src and dest cannot be the same ${to}`);
    if (srcEntry.isDir && !destEntry.isDir)
      fail(
        "ERR_FS_CP_DIR_TO_NON_DIR",
        `Cannot overwrite non-directory ${to} with directory ${from}`,
      );
    if (!srcEntry.isDir && destEntry.isDir)
      fail(
        "ERR_FS_CP_NON_DIR_TO_DIR",
        `Cannot overwrite directory ${to} with non-directory ${from}`,
      );
  }
  if (srcEntry.isDir && (to + "/").startsWith(from + "/"))
    fail("ERR_FS_CP_EINVAL", `Cannot copy ${from} to a subdirectory of self ${to}`);
  if (srcEntry.isDir && !recursive)
    fail("ERR_FS_EISDIR", `Recursive option not enabled, cannot copy a directory: ${from}`);
}

export default {
  kUsePromises,
  kFsStatsFieldsNumber: 18,
  statValues: globalStatValues,
  bigintStatValues,
  FSReqCallback,
  FileHandle,
  ReadFileJob,
  WriteFileJob,
  CpDirJob,

  access: (path: unknown, _mode: number, req: unknown) =>
    run(
      req,
      (h) => h.access(ctx("access", given(path)), abs(path)),
      () => undefined,
    ),
  existsSync(path: unknown): boolean {
    try {
      const p = abs(path);
      return devStdio(p) !== undefined || host.exists(ctx("stat", given(path)), p);
    } catch {
      return false;
    }
  },
  open: (path: unknown, flags: number, mode: number, req: unknown) => {
    const out = devStdio(abs(path));
    if (out !== undefined)
      return local(req, () => {
        const fd = nextAlias++;
        aliases.set(fd, out);
        return fd;
      });
    return req === undefined
      ? openFd(host, path, flags, mode)
      : run(req, (h) => openFd(h, path, flags, mode));
  },
  openFileHandle: (path: unknown, flags: number, mode: number, req: unknown) =>
    run(
      req,
      (h) => openFd(h, path, flags, mode),
      (fd: number) => new FileHandle(fd),
    ),
  close: (fd: number, req: unknown) => {
    if (stdioOf(fd) !== undefined) return local(req, () => void aliases.delete(fd));
    return run(
      req,
      (h) => h.close(ctx("close", pathOf(fd)), fd),
      () => void fdTable.delete(fd),
    );
  },
  read: (
    fd: number,
    buffer: ArrayBufferView,
    offset: number,
    length: number,
    pos: unknown,
    req: unknown,
  ) => readInto(req, fd, buffer, offset, length, pos),
  readBuffers: (fd: number, buffers: ArrayBufferView[], pos: unknown, req: unknown) =>
    run(
      req,
      (h) =>
        h.readv(
          ctx("read", pathOf(fd)),
          fd,
          buffers.map((b) => b.byteLength),
          position(pos),
        ),
      (parts: Uint8Array[]) => {
        let total = 0;
        parts.forEach((part, i) => {
          view(buffers[i]).set(part, 0);
          total += part.length;
        });
        return total;
      },
    ),
  writeBuffer: (
    fd: number,
    buffer: ArrayBufferView,
    offset: number,
    length: number,
    pos: unknown,
    req: unknown,
  ) => writeBytes(req, fd, view(buffer).subarray(offset, offset + length), pos),
  writeBuffers: (fd: number, buffers: ArrayBufferView[], pos: unknown, req: unknown) =>
    stdioOf(fd) !== undefined
      ? writeBytes(req, fd, Buffer.concat(buffers.map(view)), pos)
      : run(req, (h) => h.writev(ctx("write", pathOf(fd)), fd, buffers.map(view), position(pos))),
  writeString: (fd: number, data: string, pos: unknown, encoding: BufferEncoding, req: unknown) =>
    writeBytes(req, fd, Buffer.from(data, encoding || "utf8"), pos),
  readFileUtf8,
  writeFileUtf8,
  // Not Node's: one-call forms for `fs.readFileSync` / `fs.writeFileSync` (builtins/fs/index.ts).
  readFileBytes,
  writeFileBytes,
  stat: lstatOrStat("stat"),
  lstat: lstatOrStat("lstat"),
  // Node reads its `shouldNotThrow` from the request slot, so a synchronous fstat always throws.
  fstat: (fd: number, bigint: boolean, req: unknown) => {
    if (stdioOf(fd) !== undefined) return local(req, () => stdioStat(!!bigint));
    return run(
      req,
      (h) => h.fstat(ctx("fstat", ""), fd),
      (entry: FsEntry) => toStatArray(entry, !!bigint, req === undefined),
    );
  },
  statfs,
  readdir: (path: unknown, encoding: unknown, withFileTypes: boolean, req: unknown) => {
    const p = abs(path);
    return run(
      req,
      (h) => h.readdir(ctx("scandir", given(path)), p),
      (listing: { entries: FsEntry[] }) => readdirShape(listing.entries, encoding, !!withFileTypes),
    );
  },
  readdirRecursive: (path: unknown, encoding: unknown, withFileTypes: boolean, req: unknown) => {
    const p = abs(path);
    return run(
      req,
      (h) => drive(h, listRecursive(ctx("scandir", given(path)), p)),
      (entries: FsEntry[]) => recursiveShape(p, entries, encoding, !!withFileTypes),
    );
  },
  mkdir: (path: unknown, mode: number, recursive: boolean, req: unknown) =>
    run(
      req,
      (h) => h.mkdir(ctx("mkdir", given(path)), abs(path), !!recursive, (mode ?? 0o777) & ~UMASK),
      (first) => (recursive ? first : undefined),
    ),
  mkdtemp: (prefix: unknown, encoding: unknown, req: unknown) =>
    run(
      req,
      (h) => h.mkdtemp(ctx("mkdtemp", given(prefix)), abs(prefix)),
      (created: string) =>
        encodeName(given(prefix).startsWith("/") ? created : relative(CWD, created), encoding),
    ),
  rmdir: (path: unknown, req: unknown) =>
    run(
      req,
      (h) => h.rm(ctx("rmdir", given(path)), abs(path), false, false),
      () => undefined,
    ),
  unlink: (path: unknown, req: unknown) =>
    run(
      req,
      (h) => h.rm(ctx("unlink", given(path)), abs(path), false, false),
      () => undefined,
    ),
  rmSync: (path: unknown, _maxRetries: number, recursive: boolean) =>
    host.rm(ctx("rm", given(path)), abs(path), !!recursive, true),
  rename: (from: unknown, to: unknown, req: unknown) =>
    run(
      req,
      (h) => h.rename(ctx("rename", given(from)), abs(from), abs(to)),
      () => renameOpenFds(abs(from), abs(to)),
    ),
  copyFile: (from: unknown, to: unknown, mode: number, req: unknown) => {
    if (mode & 4)
      return local(req, () => {
        throw uvError("ENOTSUP", "copyfile");
      });
    return run(
      req,
      (h) => h.copyFile(ctx("copyfile", given(from)), abs(from), abs(to), (mode & 1) === 0),
      () => undefined,
    );
  },
  ftruncate: (fd: number, len: number, req: unknown) =>
    run(
      req,
      (h) => h.ftruncate(ctx("ftruncate", pathOf(fd)), fd, len ?? 0),
      () => undefined,
    ),
  fsync: (fd: number, req: unknown) =>
    run(
      req,
      (h) => h.fsync(ctx("fsync", ""), fd),
      () => undefined,
    ),
  fdatasync: (fd: number, req: unknown) =>
    run(
      req,
      (h) => h.fsync(ctx("fdatasync", ""), fd),
      () => undefined,
    ),
  chmod: (path: unknown, mode: number, req: unknown) =>
    run(
      req,
      (h) => h.chmod(ctx("chmod", given(path)), abs(path), mode & 0o7777),
      () => undefined,
    ),
  // The page changes modes by path: an fd with no known path (closed, stdio) refuses EBADF
  // rather than resolving "" to the root.
  fchmod: (fd: number, mode: number, req: unknown) => {
    const p = pathOf(fd);
    if (p === "")
      return local(req, () => {
        throw uvError("EBADF", "fchmod");
      });
    return run(
      req,
      (h) => h.chmod(ctx("fchmod", ""), p, mode & 0o7777),
      () => undefined,
    );
  },
  chown: validateExists("chown"),
  lchown: validateExists("lchown"),
  fchown: (fd: number, _uid: number, _gid: number, req: unknown) =>
    run(
      req,
      (h) => h.fstat(ctx("fchown", ""), fd),
      () => undefined,
    ),
  utimes: (path: unknown, atime: number, mtime: number, req: unknown) =>
    run(
      req,
      (h) => h.utimes(ctx("utime", given(path)), abs(path), atime * 1000, mtime * 1000),
      () => undefined,
    ),
  futimes: (fd: number, atime: number, mtime: number, req: unknown) =>
    run(
      req,
      (h) => h.futimes(ctx("futime", ""), fd, atime * 1000, mtime * 1000),
      () => undefined,
    ),
  lutimes: (path: unknown, atime: number, mtime: number, req: unknown) =>
    run(
      req,
      (h) => {
        const p = abs(path);
        // The page keeps no times of its own on a link.
        const apply = (entry: FsEntry) => {
          if (entry.isSymlink) throw uvError("ENOTSUP", "lutime", given(path));
          return h.utimes(ctx("lutime", given(path)), p, atime * 1000, mtime * 1000);
        };
        const entry = h.lstat(ctx("lutime", given(path)), p);
        return entry instanceof Promise ? entry.then(apply) : apply(entry);
      },
      () => undefined,
    ),
  symlink: (target: unknown, path: unknown, _flags: number, req: unknown) =>
    run(
      req,
      (h) =>
        h.symlink(
          { syscall: "symlink", reportPath: given(target), dest: given(path) },
          abs(path),
          given(target),
        ),
      () => undefined,
    ),
  readlink: (path: unknown, encoding: unknown, req: unknown) =>
    run(
      req,
      (h) => h.readlink(ctx("readlink", given(path)), abs(path)),
      (target: string) => encodeName(target, encoding),
    ),
  realpath: (path: unknown, encoding: unknown, req: unknown) =>
    run(
      req,
      (h) => h.realpath(ctx("realpath", given(path)), abs(path)),
      (real: string) => encodeName(real, encoding),
    ),
  link: (existing: unknown, path: unknown, req: unknown) =>
    local(req, () => {
      throw Object.assign(uvError("EPERM", "link", given(existing)), { dest: given(path) });
    }),
  internalModuleStat(path: unknown): number {
    try {
      return host.stat(ctx("stat", given(path)), abs(path)).isDir ? 1 : 0;
    } catch {
      return -2;
    }
  },
  handleToFd: (handle: { fd?: number }) => handle.fd ?? -1,
  cpSyncCheckPaths,
  cpSyncOverrideFile: (src: string, dest: string, _mode: number, preserveTimestamps: boolean) => {
    host.copyFile(ctx("copyfile", src), abs(src), abs(dest), true);
    if (!preserveTimestamps) return;
    const entry = host.stat(ctx("stat", src), abs(src));
    host.utimes(ctx("utime", dest), abs(dest), entry.accessedMs, entry.modifiedMs);
  },
  cpSyncCopyDir: (
    src: string,
    dest: string,
    force: boolean,
    dereference: boolean,
    errorOnExist: boolean,
    verbatimSymlinks: boolean,
    preserveTimestamps: boolean,
  ) =>
    host.cp(ctx("cp", src), abs(src), abs(dest), {
      recursive: true,
      force,
      errorOnExist,
      dereference,
      verbatimSymlinks,
      preserveTimestamps,
    }),
};

// --------------------------------------------------------------- fs_dir binding

class DirHandle {
  #entries: FsEntry[] | undefined;
  #at = 0;
  constructor(
    private path: string,
    private report: string,
  ) {}
  #take(entries: FsEntry[], encoding: unknown, size: number) {
    this.#entries = entries;
    const out: unknown[] = [];
    for (let n = 0; this.#at < entries.length && n < size; n++, this.#at++) {
      out.push(encodeName(entries[this.#at].name, encoding), direntType(entries[this.#at]));
    }
    return out.length === 0 ? null : out;
  }
  read(encoding: unknown, bufferSize: number, req: unknown) {
    const size = bufferSize > 0 ? bufferSize : 32;
    if (this.#entries) return local(req, () => this.#take(this.#entries!, encoding, size));
    return run(
      req,
      (h) => h.readdir(ctx("scandir", this.report), this.path),
      (listing: { entries: FsEntry[] }) => this.#take(listing.entries, encoding, size),
    );
  }
  close(req: unknown) {
    return local(req, () => undefined);
  }
}

export const fsDirBinding = {
  opendir: (path: unknown, _encoding: unknown, req: unknown) =>
    run(
      req,
      (h) => h.stat(ctx("opendir", given(path)), abs(path)),
      (entry: FsEntry) => {
        if (!entry.isDir) throw uvError("ENOTDIR", "opendir", given(path));
        return new DirHandle(abs(path), given(path));
      },
    ),
  opendirSync: (path: unknown) => {
    const entry = host.stat(ctx("opendir", given(path)), abs(path));
    if (!entry.isDir) throw uvError("ENOTDIR", "opendir", given(path));
    return new DirHandle(abs(path), given(path));
  },
};

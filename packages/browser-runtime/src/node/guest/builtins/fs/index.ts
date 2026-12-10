// node:fs is Node's own `lib/fs.js` over the `fs` binding (../../node-core/internal-binding/fs.ts).
// `glob`, `globSync`, `Utf8Stream` and the watchers (`watch`, `watchFile`, `unwatchFile`,
// `promises.watch`) refuse with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE.
// @ts-ignore resolved by the worker build.
import fs from "node-core:fs";
// @ts-ignore resolved by the worker build.
import internalPromises from "node-core:internal/fs/promises";
import nodeBuffer from "../buffer";
import binding, { kUsePromises } from "../../node-core/internal-binding/fs";
import { unavailableMember } from "../unavailable-builtin";
import { deliverCallback } from "../process";
import { CWD } from "../../state";
import { resolveFrom } from "../../../shared/vfs/path";
import { openReadStream } from "./transport";

fs.glob = unavailableMember("fs.glob");
fs.globSync = unavailableMember("fs.globSync");
Object.defineProperty(fs, "Utf8Stream", {
  value: unavailableMember("fs.Utf8Stream"),
  enumerable: true,
  configurable: true,
  writable: true,
});
fs.promises.glob = unavailableMember("fs.promises.glob");
fs.watch = unavailableMember("fs.watch");
fs.watchFile = unavailableMember("fs.watchFile");
fs.unwatchFile = unavailableMember("fs.unwatchFile");
fs.promises.watch = unavailableMember("fs.promises.watch");

// Whole-file reads and writes in one host call. Node's lib reads a non-UTF-8 file with open,
// fstat, read and close, and writes bytes with open, write and close: one page round trip each.
// Only the plain forms take the shortcut; every other form is Node's own code.
const { Buffer } = nodeBuffer;
const nodeReadFileSync = fs.readFileSync;
const nodeWriteFileSync = fs.writeFileSync;
const plainPath = (path: unknown): path is string =>
  typeof path === "string" && path.length > 0 && !path.includes("\0");

/**
 * The encoding a plain whole-file read decodes with (`null` for bytes), or `false` when the
 * options ask for anything else (a flag, a signal, a target buffer, an unknown encoding).
 */
function plainRead(options: unknown): string | null | false {
  if (options == null) return null;
  if (typeof options === "string") return Buffer.isEncoding(options) ? options : false;
  if (typeof options !== "object") return false;
  const { encoding, flag, signal, buffer } = options as Record<string, unknown>;
  if (flag !== undefined || signal !== undefined || buffer !== undefined) return false;
  if (encoding == null) return null;
  return typeof encoding === "string" && Buffer.isEncoding(encoding) ? encoding : false;
}
const decode = (bytes: Buffer, encoding: string | null) =>
  encoding === null ? bytes : bytes.toString(encoding as BufferEncoding);

fs.readFileSync = function readFileSync(path: unknown, options?: unknown) {
  const encoding = plainRead(options);
  if (plainPath(path) && encoding !== false)
    return decode(binding.readFileBytes(path, 0), encoding);
  return nodeReadFileSync.apply(this, arguments as never);
};

const nodeReadFile = fs.readFile;
fs.readFile = function readFile(
  this: unknown,
  path: unknown,
  options: unknown,
  callback?: unknown,
) {
  const cb = typeof options === "function" ? options : callback;
  const encoding = plainRead(typeof options === "function" ? undefined : options);
  if (plainPath(path) && encoding !== false && typeof cb === "function") {
    const req = new binding.FSReqCallback();
    req.oncomplete = (err: Error | null, bytes?: unknown) =>
      err ? cb(err) : cb(null, decode(bytes as Buffer, encoding));
    binding.readFileBytes(path, 0, req);
    return;
  }
  return nodeReadFile.apply(this, arguments as never);
} as typeof fs.readFile;

const { FileHandle, kRef, kUnref } = internalPromises;
const nodePromisesReadFile = fs.promises.readFile;
fs.promises.readFile = async function readFile(this: unknown, path: unknown, options?: unknown) {
  const encoding = plainRead(options);
  if (plainPath(path) && encoding !== false) {
    return decode(await binding.readFileBytes(path, 0, kUsePromises), encoding);
  }
  return nodePromisesReadFile.call(this, path, options);
} as typeof fs.promises.readFile;

// FileHandle#readFile from the handle's offset, held open for the call as Node's `fsCall` does.
const nodeHandleReadFile = FileHandle.prototype.readFile;
FileHandle.prototype.readFile = async function readFile(options?: unknown) {
  const encoding = plainRead(options);
  if (encoding === false || this.fd === -1) return nodeHandleReadFile.call(this, options);
  this[kRef]();
  try {
    return decode(await binding.readFileBytes(this.fd, 0, kUsePromises), encoding);
  } finally {
    this[kUnref]();
  }
};

/**
 * The bytes and mode of a plain whole-file write (flag `w`), or `false` when the call asks for
 * anything else (another flag, a signal, `flush`, a mode string) or is invalid: those take Node's
 * own code, which also does the validation.
 */
function plainWrite(data: unknown, options: unknown): { bytes: Uint8Array; mode: number } | false {
  let encoding: unknown = "utf8";
  let mode: unknown = 0o666;
  if (typeof options === "string") encoding = options;
  else if (options != null) {
    if (typeof options !== "object") return false;
    const o = options as Record<string, unknown>;
    if ((o.flag !== undefined && o.flag !== "w") || o.signal !== undefined || o.flush) return false;
    if (o.encoding != null) encoding = o.encoding;
    if (o.mode !== undefined) mode = o.mode;
  }
  // Anything Node would validate and refuse takes Node's path, which throws as Node does.
  if (!Number.isInteger(mode) || (mode as number) < 0 || (mode as number) > 0xffffffff)
    return false;
  if (typeof encoding !== "string" || !Buffer.isEncoding(encoding)) return false;
  if (ArrayBuffer.isView(data)) {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return { bytes, mode: mode as number };
  }
  if (typeof data !== "string") return false;
  return { bytes: Buffer.from(data, encoding as BufferEncoding), mode: mode as number };
}
const W_FLAGS = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC;

fs.writeFileSync = function writeFileSync(path: unknown, data: unknown, options?: unknown) {
  const plain = plainPath(path) && plainWrite(data, options);
  if (plain) return binding.writeFileBytes(path, plain.bytes, W_FLAGS, plain.mode);
  return nodeWriteFileSync.apply(this, arguments as never);
};

const nodeWriteFile = fs.writeFile;
fs.writeFile = function writeFile(
  this: unknown,
  path: unknown,
  data: unknown,
  options: unknown,
  callback?: unknown,
) {
  const cb = typeof options === "function" ? options : callback;
  const plain =
    plainPath(path) && plainWrite(data, typeof options === "function" ? undefined : options);
  if (plain && typeof cb === "function") {
    const req = new binding.FSReqCallback();
    req.oncomplete = (err: Error | null) => cb(err);
    binding.writeFileBytes(path, plain.bytes, W_FLAGS, plain.mode, req);
    return;
  }
  return nodeWriteFile.apply(this, arguments as never);
} as typeof fs.writeFile;

const nodePromisesWriteFile = fs.promises.writeFile;
fs.promises.writeFile = async function writeFile(
  this: unknown,
  path: unknown,
  data: unknown,
  options?: unknown,
) {
  const plain = plainPath(path) && plainWrite(data, options);
  if (plain) {
    await binding.writeFileBytes(path, plain.bytes, W_FLAGS, plain.mode, kUsePromises);
    return;
  }
  return nodePromisesWriteFile.call(this, path, data, options);
} as typeof fs.promises.writeFile;

// createReadStream over a path takes its bytes from one page stream (`fs.openRead`), started
// beside the open, instead of one page round trip per highWaterMark chunk, and pushes the page's
// chunks without copying them into a fresh buffer. The fd still comes from a real open, so
// `open`, `ready`, `fd` and closing behave as Node's. Like any stream of a file, it does not
// promise to see writes made while it is being read.
const nodeCreateReadStream = fs.createReadStream;
fs.createReadStream = function createReadStream(this: unknown, path: unknown, options?: unknown) {
  const opts = (typeof options === "string" ? { encoding: options } : options) as
    | { fd?: unknown; fs?: unknown; flags?: unknown; start?: number; end?: number }
    | null
    | undefined;
  if (
    !plainPath(path) ||
    (opts != null &&
      (typeof opts !== "object" ||
        opts.fd != null ||
        opts.fs != null ||
        (opts.flags !== undefined && opts.flags !== "r")))
  ) {
    return nodeCreateReadStream.apply(this, arguments as never);
  }
  const source = pageSource(path, opts?.start, opts?.end);
  const stream = nodeCreateReadStream.call(this, path, {
    ...opts,
    fs: source.fs,
  }) as PageReadStream;
  stream._read = function read(this: typeof stream, size: number) {
    source.next(size).then(
      (chunk) =>
        deliverCallback(() => {
          if (this.destroyed) return;
          if (chunk.length === 0) return void this.push(null);
          if (this.pos !== undefined) this.pos += chunk.length;
          this.bytesRead += chunk.length;
          this.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length));
        }),
      (err) => deliverCallback(() => this.destroy(err)),
    );
  };
  return stream;
} as typeof fs.createReadStream;

type Callback = (err: Error | null, ...rest: unknown[]) => void;

/** The ReadStream members the page-stream `_read` uses. */
interface PageReadStream {
  pos?: number;
  bytesRead: number;
  destroyed: boolean;
  push(chunk: Buffer | null): boolean;
  destroy(err?: unknown): void;
  _read(size: number): void;
}

/** A page stream over `[start, end]` of `path`, and the `fs` its ReadStream opens and closes with. */
function pageSource(path: string, start?: number, end?: number) {
  let body: Promise<ReadableStreamDefaultReader<Uint8Array>> | undefined;
  let release = () => {};
  let leftover: Uint8Array | undefined;
  let ended = false;
  const finish = () => {
    if (ended) return;
    ended = true;
    void body?.then((reader) => reader.cancel()).catch(() => {});
    release();
  };
  return {
    /** Up to `size` bytes in order; empty at the end. */
    async next(size: number): Promise<Uint8Array> {
      if (leftover === undefined) {
        const { done, value } = await (await body!).read();
        if (done) {
          finish();
          return new Uint8Array(0);
        }
        leftover = value;
      }
      const chunk = leftover.subarray(0, size);
      leftover = leftover.length > size ? leftover.subarray(size) : undefined;
      return chunk;
    },
    fs: {
      open(p: string, flags: unknown, mode: unknown, cb: Callback) {
        body = openReadStream(resolveFrom("/", CWD, path), {
          start,
          end: end === Infinity ? undefined : end,
        }).then(({ stream, release: r }) => {
          release = r;
          if (ended) r();
          return stream.getReader();
        });
        body.catch(() => {});
        fs.open(
          p,
          flags as never,
          mode as never,
          ((err: Error | null, fd: number) => {
            if (err) finish();
            cb(err, fd);
          }) as never,
        );
      },
      // Node checks for it; the stream's own `_read` above does the reading.
      read: fs.read,
      close(fd: number, cb: Callback) {
        finish();
        fs.close(fd, cb as never);
      },
    },
  };
}

// Node's JS `realpath` lstats every path component, one page round trip each; the host resolves
// the whole path in one call, which is what `realpath.native` already does.
const realpathNativeSync = fs.realpathSync.native;
const realpathNative = fs.realpath.native;
fs.realpathSync = Object.assign(
  function realpathSync(path: unknown, options?: unknown) {
    return realpathNativeSync(path, options);
  },
  { native: realpathNativeSync },
);
fs.realpath = Object.assign(
  function realpath(path: unknown, options: unknown, callback?: unknown) {
    return realpathNative(path, options, callback);
  },
  { native: realpathNative },
);

export default fs as typeof import("node:fs");

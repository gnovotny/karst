// The export archive stream of the control method `export`. The service process, the native
// CLI and the browser page share this module, so it has no Node imports and does no hashing: each
// side digests with its own SHA-256 (@karst/crypto, WebCrypto).
//
// A reply to `export` starts with one ordinary control reply frame. Only an `exported` result is
// followed by the archive: one item per file, then exactly one terminal line, then end-of-stream.
//
//   {"t":"file","path":P,"size":N}\n   followed by exactly N bytes of the file
//   {"t":"end","files":F,"bytes":B,"sha256":H}\n
//   {"t":"error","error":E}\n          E is a control error reply's `error` (coded)
//
// `B` counts, and `H` is the SHA-256 (lower-case hex) of, every archive byte before the terminal
// line: the file lines and the file bytes. A client accepts the archive only when the stream ends
// right after an `end` line whose file count, byte count and digest match what it received, so a
// stream cut anywhere (peer exit, closed connection) is refused, never taken as a smaller tree.

/** Every line of the stream, the header frame included, is at most this long. */
export const EXPORT_STREAM_LINE_MAX = 64 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const NEWLINE = 0x0a;

/** The archive is malformed, truncated or does not match its terminal line. */
export class ExportStreamError extends Error {
  constructor(message) {
    super(message);
    this.name = "ExportStreamError";
  }
}

function line(value) {
  const bytes = encoder.encode(`${JSON.stringify(value)}\n`);
  if (bytes.byteLength > EXPORT_STREAM_LINE_MAX)
    throw new RangeError("export stream line exceeds 64 KiB");
  return bytes;
}

export function exportFileLine(path, size) {
  if (typeof path !== "string" || path.length === 0 || !Number.isSafeInteger(size) || size < 0) {
    throw new TypeError("export file item is invalid");
  }
  return line({ t: "file", path, size });
}

export function exportEndLine({ files, bytes, sha256 }) {
  return line({ t: "end", files, bytes, sha256 });
}

export function exportErrorLine(error) {
  return line({ t: "error", error });
}

function readLine(bytes, offset, what) {
  const limit = Math.min(bytes.byteLength, offset + EXPORT_STREAM_LINE_MAX);
  let end = offset;
  while (end < limit && bytes[end] !== NEWLINE) end += 1;
  if (end >= bytes.byteLength) throw new ExportStreamError(`export stream ended inside ${what}`);
  if (bytes[end] !== NEWLINE) throw new ExportStreamError(`${what} exceeds 64 KiB`);
  let value;
  try {
    value = JSON.parse(decoder.decode(bytes.subarray(offset, end)));
  } catch {
    throw new ExportStreamError(`${what} is not a JSON line`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ExportStreamError(`${what} is not an object`);
  }
  return { value, next: end + 1 };
}

function exactKeys(row, keys) {
  const own = Object.keys(row).sort();
  return own.length === keys.length && own.every((key, index) => key === keys[index]);
}

/**
 * The reply's header frame (with its newline) and the bytes after it. Throws `ExportStreamError`
 * when no complete header line arrived.
 */
export function splitControlReply(bytes) {
  let end = 0;
  const limit = Math.min(bytes.byteLength, EXPORT_STREAM_LINE_MAX);
  while (end < limit && bytes[end] !== NEWLINE) end += 1;
  if (end >= limit) {
    throw new ExportStreamError(
      bytes.byteLength === 0
        ? "control reply is empty"
        : "control reply has no complete header frame",
    );
  }
  return { head: bytes.subarray(0, end + 1), rest: bytes.subarray(end + 1) };
}

/**
 * Parses the archive after an `exported` header. Returns the files in stream order with the
 * digested bytes and the terminal line, or the coded error the service process sent in place of the rest. The
 * caller compares SHA-256 of `digested` with `end.sha256`. Throws `ExportStreamError` for a
 * truncated or malformed stream, a duplicate path, counts that differ from the terminal line, or
 * bytes after it.
 */
export function parseExportArchive(rest) {
  const files = [];
  const paths = new Set();
  let offset = 0;
  for (;;) {
    const { value, next } = readLine(rest, offset, "an export stream line");
    if (value.t === "file") {
      if (
        !exactKeys(value, ["path", "size", "t"]) ||
        typeof value.path !== "string" ||
        value.path.length === 0 ||
        !Number.isSafeInteger(value.size) ||
        value.size < 0
      ) {
        throw new ExportStreamError("export file line is invalid");
      }
      if (paths.has(value.path)) throw new ExportStreamError(`export stream repeats ${value.path}`);
      if (next + value.size > rest.byteLength)
        throw new ExportStreamError(`export stream ended inside ${value.path}`);
      paths.add(value.path);
      files.push(
        Object.freeze({
          path: value.path,
          bytes: new Uint8Array(rest.subarray(next, next + value.size)),
        }),
      );
      offset = next + value.size;
      continue;
    }
    if (value.t === "error") {
      if (
        !exactKeys(value, ["error", "t"]) ||
        value.error === null ||
        typeof value.error !== "object" ||
        typeof value.error.code !== "string" ||
        !/^KST_[A-Z0-9_]+$/u.test(value.error.code)
      ) {
        throw new ExportStreamError("export error line is invalid");
      }
      if (next !== rest.byteLength)
        throw new ExportStreamError("export stream continues after its error line");
      return Object.freeze({ kind: "error", error: value.error });
    }
    if (value.t === "end") {
      if (
        !exactKeys(value, ["bytes", "files", "sha256", "t"]) ||
        !Number.isSafeInteger(value.files) ||
        !Number.isSafeInteger(value.bytes) ||
        typeof value.sha256 !== "string" ||
        !/^[0-9a-f]{64}$/u.test(value.sha256)
      ) {
        throw new ExportStreamError("export end line is invalid");
      }
      if (next !== rest.byteLength)
        throw new ExportStreamError("export stream continues after its end line");
      if (value.files !== files.length || value.bytes !== offset) {
        throw new ExportStreamError(
          `export stream carried ${files.length} files in ${offset} bytes; ` +
            `its end line names ${value.files} in ${value.bytes}`,
        );
      }
      return Object.freeze({
        kind: "complete",
        files: Object.freeze(files),
        digested: rest.subarray(0, offset),
        end: Object.freeze({ files: value.files, bytes: value.bytes, sha256: value.sha256 }),
      });
    }
    throw new ExportStreamError("export stream line has an unknown kind");
  }
}

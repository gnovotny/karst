/**
 * Package archives for the Karst installer: integrity against the lock's
 * SRI string with WebCrypto, gunzip with `DecompressionStream`, a tar reader, and release-owned
 * patches applied to the unpacked files. Browser-safe: only web platform globals.
 */
import { DependencyRefusal, releasePatchMismatch, unsupportedArchiveEntry } from "./diagnostics.js";

/** One file of a package, relative to the package directory. */
export interface ArchiveFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** A release-owned patch (`RELEASE_PATCHES`): a unified diff against `name@version`. */
export interface ReleasePatch {
  readonly name: string;
  readonly version: string;
  readonly path: string;
  readonly content: string;
}

const ALGORITHMS = [
  ["sha512", "SHA-512"],
  ["sha384", "SHA-384"],
  ["sha256", "SHA-256"],
  ["sha1", "SHA-1"],
] as const;

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/**
 * The archive's digest in the strongest algorithm `integrity` names, and whether it matches one
 * of that algorithm's hashes. An SRI string with no supported algorithm never matches.
 */
export async function checkIntegrity(
  archive: Uint8Array,
  integrity: string | null,
): Promise<{ ok: boolean; actual: string }> {
  const hashes = (integrity ?? "")
    .trim()
    .split(/\s+/u)
    .filter((token) => token !== "")
    .map((token) => token.replace(/\?.*$/u, ""));
  const [prefix, algorithm] =
    ALGORITHMS.find(([name]) => hashes.some((hash) => hash.startsWith(`${name}-`))) ??
    ALGORITHMS[0];
  const digest = await crypto.subtle.digest(algorithm, archive as Uint8Array<ArrayBuffer>);
  const actual = `${prefix}-${base64(new Uint8Array(digest))}`;
  return { ok: hashes.includes(actual), actual };
}

/** Gunzips an archive; null when it is not gzip data. */
export async function gunzip(archive: Uint8Array): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([archive as Uint8Array<ArrayBuffer>])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

const decoder = new TextDecoder();

function cString(bytes: Uint8Array, start: number, length: number): string {
  const field = bytes.subarray(start, start + length);
  const end = field.indexOf(0);
  return decoder.decode(end < 0 ? field : field.subarray(0, end));
}

/** The `path` record of a pax extended header, if any. */
function paxPath(body: Uint8Array): string | undefined {
  let path: string | undefined;
  let offset = 0;
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset);
    if (space < 0) break;
    const length = Number(decoder.decode(body.subarray(offset, space)));
    if (!Number.isSafeInteger(length) || length <= 0) break;
    const record = decoder.decode(body.subarray(space + 1, offset + length)).replace(/\n$/u, "");
    if (record.startsWith("path=")) path = record.slice("path=".length);
    offset += length;
  }
  return path;
}

/**
 * The regular files of a package tarball, with the first path component (npm's `package/`)
 * removed. Directories and pax global headers are skipped; links, devices, FIFOs, paths that
 * leave the package or hold a backslash, a path that is both a file and a directory, and malformed
 * archives are refused (KST_ARCHIVE_ENTRY_UNSUPPORTED). File bytes are views into `tar`.
 */
export function untar(tar: Uint8Array, name: string, version: string): ArchiveFile[] {
  const refuse = (entry: string, reason: "link" | "type" | "path" | "format"): never => {
    throw new DependencyRefusal(unsupportedArchiveEntry(name, version, entry, reason));
  };
  const files: ArchiveFile[] = [];
  const directories = new Map<string, string>();
  let offset = 0;
  let longName: string | undefined;
  let extendedPath: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    let entry = cString(header, 0, 100);
    if (cString(header, 257, 6).startsWith("ustar")) {
      const prefix = cString(header, 345, 155);
      if (prefix !== "") entry = `${prefix}/${entry}`;
    }
    const sizeField = cString(header, 124, 12).trim();
    const size =
      (header[124]! & 0x80) !== 0 || !/^[0-7]*$/u.test(sizeField)
        ? Number.NaN
        : Number.parseInt(sizeField || "0", 8);
    const start = offset + 512;
    if (!Number.isSafeInteger(size) || start + size > tar.length) refuse(entry, "format");
    const body = tar.subarray(start, start + size);
    offset = start + Math.ceil(size / 512) * 512;
    const type = header[156] === 0 ? "0" : String.fromCharCode(header[156]!);
    if (type === "x" || type === "X") {
      extendedPath = paxPath(body) ?? extendedPath;
      continue;
    }
    if (type === "L") {
      longName = cString(body, 0, body.length);
      continue;
    }
    if (type === "g" || type === "K") continue;
    entry = extendedPath ?? longName ?? entry;
    extendedPath = undefined;
    longName = undefined;
    if (type === "1" || type === "2") refuse(entry, "link");
    if (type !== "0" && type !== "7" && type !== "5") refuse(entry, "type");
    const parts = entry.split("/").filter((part) => part !== "" && part !== ".");
    if (entry.startsWith("/") || entry.includes("\\") || parts.includes(".."))
      refuse(entry, "path");
    if (parts.length < 2) continue;
    const path = parts.slice(1).join("/");
    if (type === "5" || entry.endsWith("/")) directories.set(path, entry);
    else files.push({ path, bytes: body.subarray() });
  }
  // A path that is both a file and a directory (`a` and `a/b`) cannot be written.
  const filePaths = new Set(files.map((file) => file.path));
  for (const path of [...filePaths, ...directories.keys()]) {
    for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
      if (filePaths.has(path.slice(0, at))) refuse(`package/${path}`, "path");
    }
    if (directories.has(path) && filePaths.has(path)) refuse(directories.get(path)!, "path");
  }
  return files;
}

interface Hunk {
  readonly oldStart: number;
  readonly oldLines: string[];
  readonly newLines: string[];
}

/**
 * Parses a unified diff into its files' hunks. The same reading as the npm starter's generated
 * `patches/apply.mjs` (`cli/src/create-templates.ts`), which runs where this module cannot be
 * imported.
 */
function parsePatch(diff: string): { path: string; hunks: Hunk[] }[] {
  const files: { path: string; hunks: Hunk[] }[] = [];
  const lines = diff.split("\n");
  for (let index = 0; index < lines.length; index++) {
    if (lines[index]!.startsWith("+++ b/")) {
      files.push({ path: lines[index]!.slice("+++ b/".length), hunks: [] });
      continue;
    }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(lines[index]!);
    if (header === null) continue;
    const hunk: Hunk = { oldStart: Number(header[1]), oldLines: [], newLines: [] };
    let oldCount = Number(header[2] ?? 1);
    let newCount = Number(header[4] ?? 1);
    while (oldCount > 0 || newCount > 0) {
      const line = lines[++index];
      if (line === undefined) throw new Error("truncated patch");
      const body = line.slice(1);
      if (line.startsWith("-")) {
        hunk.oldLines.push(body);
        oldCount--;
      } else if (line.startsWith("+")) {
        hunk.newLines.push(body);
        newCount--;
      } else {
        hunk.oldLines.push(body);
        hunk.newLines.push(body);
        oldCount--;
        newCount--;
      }
    }
    files.at(-1)?.hunks.push(hunk);
  }
  return files;
}

/** Applies hunks at their exact positions; undefined when a hunk's source side does not match. */
function applyHunks(text: string, hunks: readonly Hunk[]): string | undefined {
  const lines = text.split("\n");
  let shift = 0;
  for (const hunk of hunks) {
    const at = hunk.oldStart - 1 + shift;
    if (hunk.oldLines.some((line, index) => lines[at + index] !== line)) return undefined;
    lines.splice(at, hunk.oldLines.length, ...hunk.newLines);
    shift += hunk.newLines.length - hunk.oldLines.length;
  }
  return lines.join("\n");
}

const encoder = new TextEncoder();

/**
 * Applies a release patch to a freshly unpacked package. The archive passed its integrity check,
 * so a patch that does not apply is a release defect (KST_RELEASE_PATCH_NOT_APPLICABLE), not a project fault.
 */
export function applyReleasePatch(files: ArchiveFile[], patch: ReleasePatch): ArchiveFile[] {
  const byPath = new Map(files.map((file) => [file.path, file]));
  for (const target of parsePatch(patch.content)) {
    const file = byPath.get(target.path);
    const patched =
      file === undefined ? undefined : applyHunks(decoder.decode(file.bytes), target.hunks);
    if (patched === undefined)
      throw new DependencyRefusal(
        releasePatchMismatch(patch.name, patch.version, patch.path, target.path),
      );
    byPath.set(target.path, { path: target.path, bytes: encoder.encode(patched) });
  }
  return [...byPath.values()];
}

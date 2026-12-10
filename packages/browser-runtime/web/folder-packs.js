// The packs of a storage-backed folder, Worker side.
//
// A pack holds one installed package's own files in one OPFS file: a u32 big-endian header
// length, a UTF-8 JSON header `{ "files": [[path, size], ...], "mtime": ms }` (paths relative to
// the package directory, none under its `node_modules`), then the files' bytes in header order.
// The Karst installer writes one per lock location (project-service `dependency-browser-runtime.ts`)
// and the page's `node_modules` provider serves the package from it (`node-modules.js`).
//
// Packs sit in the folder's OPFS directory under `packs/`, named by the page. A pack is written
// under a temporary name and moved into place, so each pack is whole or absent. Writing the whole
// package in one file is the point: creating an OPFS file costs about as much as writing half a
// megabyte, and a package has hundreds of files (receipts/node-modules-storage-2026-10-19).
import { FolderError, storageFailure } from "./host-folder-volume.js";

/** The temporary name's prefix; never in a page's name, which `encodeURIComponent` escapes. */
const TEMPORARY = "#";
/** Open pack handles kept between reads, least recently used closed first. */
const IDLE_HANDLES = 64;

const fail = (code, message) => {
  throw new FolderError(code, message);
};

/**
 * The header of a pack of `size` bytes whose first bytes are `head` (at least `4 + length`). A
 * malformed pack fails `code`: EINVAL for one being written, EIO for one read from storage.
 */
export function packHeader(head, size, code = "EINVAL") {
  const bad = (message) => {
    throw new FolderError(code, message, { storage: code === "EIO" });
  };
  if (head.length < 4) bad("pack is shorter than its header length");
  const length = new DataView(head.buffer, head.byteOffset, 4).getUint32(0);
  if (head.length < 4 + length) bad("pack is shorter than its header");
  let header;
  try {
    header = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(head.subarray(4, 4 + length)),
    );
  } catch {
    bad("pack header is not JSON");
  }
  if (!Array.isArray(header?.files) || typeof header.mtime !== "number")
    bad("pack header has no files and mtime");
  const seen = new Set();
  let total = 4 + length;
  for (const file of header.files) {
    const [path, bytes] = Array.isArray(file) ? file : [];
    if (typeof path !== "string" || !Number.isSafeInteger(bytes) || bytes < 0)
      bad("pack file entry is not [path, size]");
    const parts = path.split("/");
    if (
      parts.some((part) => part === "" || part === "." || part === "..") ||
      parts[0] === "node_modules"
    ) {
      bad(`pack file path ${path} is not a package file`);
    }
    for (let index = 1; index <= parts.length; index++) {
      const prefix = parts.slice(0, index).join("/");
      // A path that is both a file and a directory, or listed twice.
      if (seen.has(`f:${prefix}`) || (index === parts.length && seen.has(`d:${prefix}`)))
        bad(`pack file ${path} collides`);
      seen.add(index === parts.length ? `f:${prefix}` : `d:${prefix}`);
    }
    total += bytes;
  }
  if (total !== size) bad(`pack holds ${size} bytes, its header names ${total}`);
  return { files: header.files, mtime: header.mtime, dataOffset: 4 + length };
}

export class FolderPacks {
  #directory;
  /** name -> sync access handle, in use order. */
  #handles = new Map();

  constructor(directory) {
    this.#directory = directory;
  }

  /** The packs in `directory`, with the temporaries of a write that never finished removed. */
  static async open(directory) {
    try {
      for await (const [name] of directory.entries()) {
        if (name.startsWith(TEMPORARY)) await directory.removeEntry(name);
      }
    } catch (error) {
      throw storageFailure(error, "packs open");
    }
    return new FolderPacks(directory);
  }

  async list() {
    const names = [];
    try {
      for await (const [name] of this.#directory.entries())
        if (!name.startsWith(TEMPORARY)) names.push(name);
    } catch (error) {
      throw storageFailure(error, "packs list");
    }
    return names.sort();
  }

  async index(name) {
    const handle = await this.#handle(name);
    try {
      const size = handle.getSize();
      const prefix = new Uint8Array(Math.min(4, size));
      handle.read(prefix, { at: 0 });
      const length = prefix.length === 4 ? new DataView(prefix.buffer).getUint32(0) : 0;
      const head = new Uint8Array(Math.min(4 + length, size));
      handle.read(head, { at: 0 });
      return packHeader(head, size, "EIO");
    } catch (error) {
      throw storageFailure(error, "pack index");
    }
  }

  async read(name, offset, length) {
    const handle = await this.#handle(name);
    try {
      const bytes = new Uint8Array(length);
      for (let done = 0; done < length;) {
        const count = handle.read(bytes.subarray(done), { at: offset + done });
        if (count <= 0) fail("EIO", `pack ${name} read was short`);
        done += count;
      }
      return bytes;
    } catch (error) {
      throw storageFailure(error, "pack read");
    }
  }

  async write(name, bytes) {
    checkName(name);
    packHeader(bytes, bytes.length);
    const temporary = `${TEMPORARY}${name}`;
    try {
      const file = await this.#directory.getFileHandle(temporary, { create: true });
      const handle = await file.createSyncAccessHandle();
      try {
        handle.truncate(0);
        for (let done = 0; done < bytes.length;)
          done += handle.write(bytes.subarray(done), { at: done });
        handle.flush();
      } finally {
        handle.close();
      }
      // A move cannot replace a file with an open handle.
      this.#close(name);
      await file.move(name);
    } catch (error) {
      await this.#directory.removeEntry(temporary).catch(() => undefined);
      throw storageFailure(error, "pack write");
    }
  }

  /** Absent is ENOENT. */
  async remove(name) {
    checkName(name);
    this.#close(name);
    try {
      await this.#directory.removeEntry(name);
    } catch (error) {
      if (error?.name === "NotFoundError") fail("ENOENT", `no pack ${name}`);
      throw storageFailure(error, "pack remove");
    }
  }

  close() {
    for (const name of [...this.#handles.keys()]) this.#close(name);
  }

  async #handle(name) {
    checkName(name);
    let handle = this.#handles.get(name);
    if (handle !== undefined) {
      this.#handles.delete(name);
      this.#handles.set(name, handle);
      return handle;
    }
    try {
      handle = await (await this.#directory.getFileHandle(name)).createSyncAccessHandle();
    } catch (error) {
      if (error?.name === "NotFoundError") fail("ENOENT", `no pack ${name}`);
      throw storageFailure(error, "pack open");
    }
    this.#handles.set(name, handle);
    if (this.#handles.size > IDLE_HANDLES) this.#close(this.#handles.keys().next().value);
    return handle;
  }

  #close(name) {
    const handle = this.#handles.get(name);
    if (handle === undefined) return;
    this.#handles.delete(name);
    try {
      handle.close();
    } catch {
      /* closing releases it either way */
    }
  }
}

function checkName(name) {
  if (typeof name !== "string" || name === "" || name.startsWith(TEMPORARY) || name.includes("/")) {
    fail("EINVAL", "invalid pack name");
  }
}

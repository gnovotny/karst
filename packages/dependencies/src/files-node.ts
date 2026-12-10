/**
 * The `FileStore` over Node's `fs`: the local disk, and in the browser runtime's Node layer
 * browser-node's VFS, which serves the same `fs` calls.
 */
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";

import type { DirectoryEntry, FileStore } from "./files.js";

const isMissing = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

export function diskFileStore(): FileStore {
  return {
    async stat(path) {
      try {
        const entry = await stat(path);
        if (entry.isFile()) return { kind: "file", size: entry.size };
        if (entry.isDirectory()) return { kind: "directory", size: 0 };
        return undefined;
      } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
      }
    },
    realpath: (path) => realpath(path),
    readFile: (path) => readFile(path),
    async list(path) {
      const entries: DirectoryEntry[] = [];
      for (const entry of await readdir(path, { withFileTypes: true })) {
        const kind = entry.isSymbolicLink()
          ? "symlink"
          : entry.isDirectory()
            ? "directory"
            : entry.isFile()
              ? "file"
              : undefined;
        if (kind !== undefined) entries.push({ name: entry.name, kind });
      }
      return entries;
    },
    writeFile: (path, bytes) => writeFile(path, bytes),
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    remove: (path) => rm(path, { recursive: true, force: true }),
  };
}

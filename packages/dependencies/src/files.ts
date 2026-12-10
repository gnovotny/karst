/**
 * The file interface shared by the installed-package resolver and the Karst installer. Paths are absolute POSIX paths. A rejection
 * carries a node-style `code` (`ENOENT`, `ENOTDIR`, `EISDIR`, `EEXIST`, `ELOOP`).
 *
 * Implementations: `memoryFileStore` here (tests, browser builds) and `diskFileStore` in
 * `files-node.ts` (local disk, and the browser runtime's Node layer, whose `fs` is browser-node's VFS).
 */

export interface FileStat {
  readonly kind: "file" | "directory";
  /** Bytes for a file; 0 for a directory. */
  readonly size: number;
}

export interface DirectoryEntry {
  readonly name: string;
  /** The entry itself: a link is reported as `symlink`, not as what it points to. */
  readonly kind: "file" | "directory" | "symlink";
}

/** A file of a package, `path` relative to the package directory. */
export interface PackageFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface FileStore {
  /** The entry at `path` with every link followed; `undefined` when nothing is there. */
  stat(path: string): Promise<FileStat | undefined>;
  /** `path` with every link resolved. Rejects `ENOENT` when it does not exist. */
  realpath(path: string): Promise<string>;
  readFile(path: string): Promise<Uint8Array>;
  /** The entries of a directory, in no particular order. */
  list(path: string): Promise<readonly DirectoryEntry[]>;
  /** Creates or replaces a file. The parent directory must exist. */
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  /** Creates the directory and any missing parents; an existing directory is not an error. */
  mkdir(path: string): Promise<void>;
  /** Removes a file, link or directory tree. A link is removed, not its target. Absent is not an error. */
  remove(path: string): Promise<void>;
  /**
   * Replaces package directory `directory`'s own files with `files`; its nested `node_modules`
   * stays. A store without it gets the package file by file (`installer-frozen.ts`).
   */
  writePackage?(directory: string, files: readonly PackageFile[]): Promise<void>;
}

const decoder = new TextDecoder();

export async function readText(files: FileStore, path: string): Promise<string> {
  return decoder.decode(await files.readFile(path));
}

export function fileError(code: string, syscall: string, path: string): Error & { code: string } {
  return Object.assign(new Error(`${code}: ${syscall} '${path}'`), { code });
}

/** Normalizes an absolute POSIX path: resolves `.` and `..`, drops empty segments. */
export function normalizePath(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") out.pop();
    else if (part !== "" && part !== ".") out.push(part);
  }
  return `/${out.join("/")}`;
}

export function dirnameOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

export function joinPath(dir: string, relative: string): string {
  return normalizePath(relative.startsWith("/") ? relative : `${dir}/${relative}`);
}

/** A memory entry: a link's `target` is kept as written, relative to the link's directory or absolute. */
export type MemoryEntryInput = string | Uint8Array | { readonly link: string };

type MemoryEntry =
  | { readonly kind: "file"; bytes: Uint8Array }
  | { readonly kind: "directory"; readonly children: Set<string> }
  | { readonly kind: "symlink"; readonly target: string };

const MAX_LINK_HOPS = 40;
const encoder = new TextEncoder();

/**
 * A file store held in memory. `entries` maps absolute paths to file contents (text or bytes) or
 * to `{ link }` for a symbolic link; parent directories are created implicitly.
 */
export function memoryFileStore(
  entries: Readonly<Record<string, MemoryEntryInput>> = {},
): FileStore {
  const nodes = new Map<string, MemoryEntry>([["/", { kind: "directory", children: new Set() }]]);

  const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
  const attach = (path: string, entry: MemoryEntry): void => {
    const parent = nodes.get(dirnameOf(path));
    if (parent?.kind !== "directory") throw fileError("ENOENT", "open", path);
    parent.children.add(baseName(path));
    nodes.set(path, entry);
  };
  const ensureLiteralDirectory = (path: string): void => {
    if (nodes.has(path)) return;
    ensureLiteralDirectory(dirnameOf(path));
    attach(path, { kind: "directory", children: new Set() });
  };

  /** The real path of `path`, or `undefined` when a component is missing. */
  const real = (path: string, hops = { count: 0 }): string | undefined => {
    let current = "/";
    for (const part of normalizePath(path).split("/").slice(1)) {
      if (part === "") continue;
      if (nodes.get(current)?.kind !== "directory") return undefined;
      let next = current === "/" ? `/${part}` : `${current}/${part}`;
      const entry = nodes.get(next);
      if (entry === undefined) return undefined;
      if (entry.kind === "symlink") {
        if (++hops.count > MAX_LINK_HOPS) throw fileError("ELOOP", "stat", path);
        const resolved = real(joinPath(current, entry.target), hops);
        if (resolved === undefined) return undefined;
        next = resolved;
      }
      current = next;
    }
    return current;
  };
  /** The path with its parent's links resolved and the last component kept literal. */
  const literal = (path: string): string => {
    const normal = normalizePath(path);
    if (normal === "/") return normal;
    const parent = real(dirnameOf(normal));
    if (parent === undefined || nodes.get(parent)?.kind !== "directory")
      throw fileError("ENOENT", "open", path);
    return parent === "/" ? `/${baseName(normal)}` : `${parent}/${baseName(normal)}`;
  };

  for (const [path, value] of Object.entries(entries)) {
    const normal = normalizePath(path);
    ensureLiteralDirectory(dirnameOf(normal));
    attach(
      normal,
      typeof value === "string"
        ? { kind: "file", bytes: encoder.encode(value) }
        : value instanceof Uint8Array
          ? { kind: "file", bytes: value.slice() }
          : { kind: "symlink", target: value.link },
    );
  }

  return {
    async stat(path) {
      const at = real(path);
      const entry = at === undefined ? undefined : nodes.get(at);
      if (entry === undefined) return undefined;
      return entry.kind === "file"
        ? { kind: "file", size: entry.bytes.byteLength }
        : { kind: "directory", size: 0 };
    },
    async realpath(path) {
      const at = real(path);
      if (at === undefined) throw fileError("ENOENT", "realpath", path);
      return at;
    },
    async readFile(path) {
      const at = real(path);
      const entry = at === undefined ? undefined : nodes.get(at);
      if (entry === undefined) throw fileError("ENOENT", "open", path);
      if (entry.kind !== "file") throw fileError("EISDIR", "read", path);
      return entry.bytes.slice();
    },
    async list(path) {
      const at = real(path);
      const entry = at === undefined ? undefined : nodes.get(at);
      if (entry === undefined) throw fileError("ENOENT", "scandir", path);
      if (entry.kind !== "directory") throw fileError("ENOTDIR", "scandir", path);
      return [...entry.children].map((name) => ({
        name,
        kind: nodes.get(at === "/" ? `/${name}` : `${at}/${name}`)!.kind,
      }));
    },
    async writeFile(path, bytes) {
      const at = real(path) ?? literal(path);
      const existing = nodes.get(at);
      if (existing?.kind === "directory") throw fileError("EISDIR", "open", path);
      if (existing?.kind === "file") existing.bytes = bytes.slice();
      else attach(at, { kind: "file", bytes: bytes.slice() });
    },
    async mkdir(path) {
      let current = "/";
      for (const part of normalizePath(path).split("/").slice(1)) {
        if (part === "") continue;
        const next =
          real(current === "/" ? `/${part}` : `${current}/${part}`) ??
          (current === "/" ? `/${part}` : `${current}/${part}`);
        const entry = nodes.get(next);
        if (entry === undefined) attach(next, { kind: "directory", children: new Set() });
        else if (entry.kind !== "directory") throw fileError("EEXIST", "mkdir", path);
        current = next;
      }
    },
    async remove(path) {
      let at: string;
      try {
        at = literal(path);
      } catch {
        return;
      }
      if (at === "/" || !nodes.has(at)) return;
      for (const key of [...nodes.keys()]) {
        if (key === at || key.startsWith(`${at}/`)) nodes.delete(key);
      }
      const parent = nodes.get(dirnameOf(at));
      if (parent?.kind === "directory") parent.children.delete(baseName(at));
    },
  };
}

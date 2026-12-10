// An in-memory filesystem.
//
// A real tree — directories, mtimes, listings — not a flat path→bytes map, because the
// things built on it need to be indistinguishable from files: `statSync`, `readdirSync`
// of the parent, and the module resolver's own probing all have to work without knowing a
// path is synthetic.

import { fsError, VfsLinkHit } from "../../shared/vfs/errno";
import { basename } from "../../shared/vfs/path";
import type { FsEntry, Listing, ReaddirOpts, WireCtx } from "../../shared/vfs/entry";
import type { ProviderStream, VfsProvider } from "../../shared/vfs/provider";
import { NO_EVENTS, type FsEvents } from "./events";
import { streamOfBytes } from "./stream";

interface MemFile {
  kind: "file";
  /** This node's inode number; it moves with the node on rename (Karst patch). */
  id: number;
  /** Permission bits. */
  mode: number;
  /** node's `ctime`: the last change to content or metadata. `ctimeMs` is the birth time. */
  changeMs: number;
  /** `content.length`. */
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  atimeMs: number;
  content: Uint8Array;
  /**
   * Detached from its parent but still referenced by an open handle. Reads keep working,
   * as they do on a real filesystem; a flush must not resurrect it.
   */
  unlinked?: boolean;
}

interface MemDir {
  kind: "dir";
  id: number;
  mode: number;
  changeMs: number;
  children: Map<string, MemNode>;
  mtimeMs: number;
  ctimeMs: number;
  atimeMs: number;
}

/** A symbolic link (Karst patch). `target` is kept exactly as it was created. */
interface MemLink {
  kind: "link";
  id: number;
  mode: number;
  changeMs: number;
  target: string;
  mtimeMs: number;
  ctimeMs: number;
  atimeMs: number;
}

type MemNode = MemFile | MemDir | MemLink;

function now(): number {
  return Date.now();
}

// Page-wide, so no two memory nodes in any mount share an inode number: every mount reports the
// same `dev`, and identity checks compare the (dev, ino) pair.
let nextNodeId = 1;

/** The modes node gives a new file and directory under its default umask, 0o022. */
const FILE_MODE = 0o644;
const DIR_MODE = 0o755;

/** A content or metadata change: node moves `ctime` with every one. */
function changed(node: MemNode, mtime = true): void {
  const t = now();
  if (mtime) node.mtimeMs = t;
  node.changeMs = t;
}

function newDir(mode = DIR_MODE): MemDir {
  const t = now();
  return {
    kind: "dir",
    id: nextNodeId++,
    mode,
    changeMs: t,
    children: new Map(),
    mtimeMs: t,
    ctimeMs: t,
    atimeMs: t,
  };
}

function newFile(content: Uint8Array, mode = FILE_MODE): MemFile {
  const t = now();
  return {
    kind: "file",
    id: nextNodeId++,
    mode,
    changeMs: t,
    size: content.length,
    mtimeMs: t,
    ctimeMs: t,
    atimeMs: t,
    content,
  };
}

function newLink(target: string): MemLink {
  const t = now();
  return {
    kind: "link",
    id: nextNodeId++,
    mode: 0o777,
    changeMs: t,
    target,
    mtimeMs: t,
    ctimeMs: t,
    atimeMs: t,
  };
}

/** The link `node`, met at `parts[i]`, as the signal the facade follows. */
function linkHit(parts: string[], i: number, node: MemLink): VfsLinkHit {
  return new VfsLinkHit(
    "/" + parts.slice(0, i + 1).join("/"),
    node.target,
    parts.slice(i + 1).join("/"),
  );
}

const encoder = new TextEncoder();

function segments(path: string): string[] {
  return path.split("/").filter((s) => s.length > 0 && s !== ".");
}

/**
 * The capacity `statfs` declares for a memory mount.
 *
 * Nothing can measure the real ceiling — it is the tab's heap, and no API reports how much of that
 * is available. 1 GiB is chosen to be larger than anything a scratch mount plausibly holds while
 * staying a believable figure for a filesystem, so a caller sizing a write against `free` gets a
 * sane answer instead of a zero.
 */
const MEMORY_CAPACITY = 1024 ** 3;

export interface MemoryProviderOptions {
  name?: string;
  /**
   * The absolute path this provider is mounted at, used only to report full paths to
   * `events`. The provider never consults the mount table — this is a constant it is
   * handed, not a lookup.
   */
  prefix?: string;
  /** Seed tree. Defaults to an empty root directory. */
  root?: MemDir;
  /** Where this provider reports its mutations (./events.ts). */
  events?: FsEvents;
}

export interface MemoryProvider extends VfsProvider {
  /** @internal — the live tree, for seeding and for tests. */
  readonly root: MemDir;
  /** Create or replace a file, making parent directories as needed. */
  put(path: string, content: Uint8Array): MemFile;
  /** Create a directory and any missing parents. Existing ones are left alone. */
  mkdirp(path: string, mode?: number): MemDir;
  /** Remove a path if present. Returns whether anything was removed. */
  drop(path: string): boolean;
  /**
   * @internal — the file's **live** bytes, or undefined if the path is absent or a
   * directory.
   *
   * The imperative counterpart to `put`: no ctx, no errno — this is for the host reading
   * its own mount, not for the fs surface. Unlike `readFile` it does not copy, so
   * nothing reading this may mutate what it gets.
   */
  get(path: string): Uint8Array | undefined;
}

export function createMemoryProvider(opts: MemoryProviderOptions = {}): MemoryProvider {
  const name = opts.name ?? "memory";
  const prefix = opts.prefix ?? "";
  const root: MemDir = opts.root ?? newDir();
  const events = opts.events ?? NO_EVENTS;

  /** The absolute path a local one corresponds to, for `events`. */
  function full(local: string): string {
    if (!prefix) return local;
    return local === "/" ? prefix : prefix + local;
  }

  function lookup(path: string): MemNode | undefined {
    let node: MemNode = root;
    for (const seg of segments(path)) {
      if (node.kind !== "dir") return undefined;
      const next = node.children.get(seg);
      if (!next) return undefined;
      node = next;
    }
    return node;
  }

  /**
   * `lookup` for the filesystem surface: a link on the way is followed — thrown to the facade —
   * and so is a last component that is one, unless `final` is false (Karst patch).
   */
  function find(path: string, final = true): MemNode | undefined {
    const parts = segments(path);
    let node: MemNode = root;
    for (let i = 0; i < parts.length; i++) {
      if (node.kind !== "dir") return undefined;
      const next = node.children.get(parts[i]);
      if (!next) return undefined;
      if (next.kind === "link" && (final || i < parts.length - 1)) throw linkHit(parts, i, next);
      node = next;
    }
    return node;
  }

  function mustFind(path: string, ctx: WireCtx, final = true): MemNode {
    const node = find(path, final);
    if (!node) throw fsError("ENOENT", ctx);
    return node;
  }

  function mustFile(path: string, ctx: WireCtx): MemFile {
    const node = mustFind(path, ctx);
    if (node.kind === "dir") throw fsError("EISDIR", ctx);
    return node as MemFile;
  }

  /** The containing directory and final segment, for a mutation. */
  function parentOf(path: string, ctx: WireCtx): { dir: MemDir; name: string } {
    const parts = segments(path);
    // The mount root itself is not removable or replaceable.
    if (parts.length === 0) throw fsError("EPERM", ctx);
    const name = parts[parts.length - 1];
    let node: MemNode = root;
    for (let i = 0; i < parts.length - 1; i++) {
      if (node.kind !== "dir") throw fsError("ENOTDIR", ctx);
      const next = node.children.get(parts[i]);
      if (!next) throw fsError("ENOENT", ctx);
      if (next.kind === "link") throw linkHit(parts, i, next);
      node = next;
    }
    if (node.kind !== "dir") throw fsError("ENOTDIR", ctx);
    return { dir: node, name };
  }

  function entryFor(local: string, entryName: string, node: MemNode): FsEntry {
    return {
      // A *local* path. The facade re-roots it onto the mount before anything above
      // sees it, the same way it does for every provider.
      path: local,
      name: entryName,
      uid: String(node.id),
      isDir: node.kind === "dir",
      isSymlink: node.kind === "link",
      // A link's size is its target's length in bytes, as lstat(2) reports it.
      size:
        node.kind === "file"
          ? node.size
          : node.kind === "link"
            ? encoder.encode(node.target).length
            : 0,
      ...(node.kind === "link" ? { target: node.target } : {}),
      modifiedMs: node.mtimeMs,
      createdMs: node.ctimeMs,
      accessedMs: node.atimeMs,
      mode: node.mode,
      changedMs: node.changeMs,
    };
  }

  /** `follow`: a link on the way is followed, as `mkdir -p` does (Karst patch). */
  function mkdirp(path: string, mode?: number, follow = false): MemDir {
    let node: MemDir = root;
    const parts = segments(path);
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      let next = node.children.get(seg);
      if (follow && next?.kind === "link") throw linkHit(parts, i, next);
      if (!next) {
        next = newDir(mode);
        node.children.set(seg, next);
        changed(node);
      }
      if (next.kind !== "dir") {
        throw fsError("ENOTDIR", { syscall: "mkdir", path });
      }
      node = next;
    }
    return node;
  }

  function collect(dir: MemDir, base: string, out: FsEntry[], recursive: boolean, depth: number) {
    for (const [childName, child] of dir.children) {
      const childPath = base === "/" ? `/${childName}` : `${base}/${childName}`;
      out.push(entryFor(childPath, childName, child));
      if (recursive && child.kind === "dir" && depth > 1) {
        collect(child, childPath, out, recursive, depth - 1);
      }
    }
  }

  const provider: MemoryProvider = {
    name,
    root,

    put(path, content) {
      const parts = segments(path);
      const dir = mkdirp("/" + parts.slice(0, -1).join("/"));
      const file = newFile(content);
      dir.children.set(parts[parts.length - 1], file);
      changed(dir);
      return file;
    },

    mkdirp,

    drop(path) {
      const parts = segments(path);
      if (parts.length === 0) return false;
      const parent = lookup("/" + parts.slice(0, -1).join("/"));
      if (!parent || parent.kind !== "dir") return false;
      const removed = parent.children.delete(parts[parts.length - 1]);
      if (removed) changed(parent);
      return removed;
    },

    get(path) {
      const node = lookup(path);
      if (!node || node.kind !== "file") return undefined;
      // No atime bump: a host read is out-of-band inspection, not the program
      // touching its own file.
      return node.content;
    },

    async stat(ctx, path): Promise<FsEntry> {
      const node = mustFind(path, ctx);
      return entryFor(path, basename(path) || "/", node);
    },

    async lstat(ctx, path): Promise<FsEntry> {
      const node = mustFind(path, ctx, false);
      return entryFor(path, basename(path) || "/", node);
    },

    async symlink(ctx, path, target): Promise<void> {
      const { dir, name: base } = parentOf(path, ctx);
      if (dir.children.has(base)) throw fsError("EEXIST", ctx);
      dir.children.set(base, newLink(target));
      changed(dir);
      events.add(full(path));
    },

    /**
     * `statfs`, and answering with a real capacity is the whole point.
     *
     * Without this the facade falls back to `{ used: 0, capacity: 0 }`, which reads as a
     * filesystem with **zero bytes free** — so a program that checks for room before writing
     * concludes it has none. Not hypothetical: `/tmp` is a memory mount, Claude Code pre-flights
     * free space on its temp directory before every Bash command, and the zero made *every*
     * command fail with "the temp filesystem is full (0MB free)" while writes to that very
     * directory were succeeding.
     *
     * `used` is summed from the tree, an in-memory walk with no I/O. `capacity` is a declared budget rather
     * than a measurement: the real ceiling is the tab's heap, which nothing here can query, and
     * this number's job is to be a plausible non-zero denominator with visible headroom. It
     * grows if the contents ever approach it, so `free` never reaches zero and starves a caller
     * that is only asking whether it may proceed.
     */
    async statfs(): Promise<{ used: number; capacity: number }> {
      let used = 0;
      const walk = (dir: MemDir): void => {
        for (const child of dir.children.values()) {
          if (child.kind === "dir") walk(child);
          else if (child.kind === "file") used += child.size;
        }
      };
      walk(root);
      return { used, capacity: Math.max(MEMORY_CAPACITY, used * 2) };
    },

    async readdir(ctx, path, o?: ReaddirOpts): Promise<Listing> {
      const node = mustFind(path, ctx);
      if (node.kind !== "dir") throw fsError("ENOTDIR", ctx);
      const out: FsEntry[] = [];
      collect(node, path, out, !!o?.recursive, o?.depth ?? Infinity);
      // An in-memory listing is exhaustive by construction — there is no paging and
      // nothing to truncate, so negative inference above is always sound.
      return { entries: out, complete: true };
    },

    // Both reads hand back the stored bytes, uncopied. Stored bytes are never changed in place
    // (a write stores a new array), and every reader copies before it could change them: the
    // reply frame for a guest, a descriptor's buffer before a write (./handles.ts), and a page
    // caller of `NodeVfs.readFile` that owns what it reads.
    async readFile(ctx, path): Promise<Uint8Array> {
      const node = mustFile(path, ctx);
      node.atimeMs = now();
      return node.content;
    },

    async readRange(ctx, path, offset, length): Promise<Uint8Array> {
      const node = mustFile(path, ctx);
      return node.content.subarray(offset, offset + length);
    },

    async openRead(ctx, path, range): Promise<ProviderStream> {
      return streamOfBytes(mustFile(path, ctx).content, range);
    },

    async writeFile(ctx, path, data, mode): Promise<void> {
      const { dir, name: base } = parentOf(path, ctx);
      const existing = dir.children.get(base);
      if (existing && existing.kind === "dir") throw fsError("EISDIR", ctx);
      // Writing through a link writes its target.
      if (existing?.kind === "link")
        throw linkHit(segments(path), segments(path).length - 1, existing);
      // A copy: what arrives is a view into the request frame, which is not ours.
      const copy = new Uint8Array(data);
      if (existing) {
        existing.content = copy;
        existing.size = copy.length;
        changed(existing);
      } else {
        dir.children.set(base, newFile(copy, mode));
        changed(dir);
      }

      events.write(full(path));
    },

    async mkdir(ctx, path, o): Promise<string | undefined> {
      if (o.recursive) {
        mkdirp(path, o.mode, true);
        events.add(full(path));
        return undefined;
      }
      const { dir, name: base } = parentOf(path, ctx);
      if (dir.children.has(base)) throw fsError("EEXIST", ctx);
      dir.children.set(base, newDir(o.mode));
      changed(dir);
      events.add(full(path));
      return undefined;
    },

    async rm(ctx, path, o): Promise<void> {
      const parts = segments(path);
      if (parts.length === 0) throw fsError("EPERM", ctx);
      // The last component is removed, never followed: `rm` of a link removes the link.
      let parent: MemDir;
      try {
        parent = parentOf(path, ctx).dir;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (o.force && (code === "ENOENT" || code === "ENOTDIR")) return;
        throw err;
      }
      const base = parts[parts.length - 1];
      const node = parent.children.get(base);
      if (!node) {
        if (o.force) return;
        throw fsError("ENOENT", ctx);
      }
      if (node.kind === "dir" && node.children.size > 0 && !o.recursive) {
        throw fsError("ENOTEMPTY", ctx);
      }
      // Detach but leave the node intact: an open handle keeps reading it, and its
      // flush is suppressed rather than resurrecting the file.
      if (node.kind === "file") node.unlinked = true;
      parent.children.delete(base);
      changed(parent);
      events.remove(full(path));
    },

    async rename(ctx, from, to): Promise<void> {
      const src = parentOf(from, ctx);
      const node = src.dir.children.get(src.name);
      if (!node) throw fsError("ENOENT", ctx);
      const dst = parentOf(to, ctx);

      // `rename(2)` replaces the destination, but only where that loses nothing. Without
      // these checks a directory renamed over a *non-empty* directory silently discarded the
      // whole subtree underneath it — which is data loss dressed as a successful call, and
      // what node reports instead is ENOTEMPTY.
      const existing = dst.dir.children.get(dst.name);
      if (existing && existing !== node) {
        const intoDir = existing.kind === "dir";
        if (node.kind === "dir" && !intoDir) throw fsError("ENOTDIR", ctx);
        if (node.kind !== "dir" && intoDir) throw fsError("EISDIR", ctx);
        if (intoDir && existing.children.size > 0) {
          throw fsError("ENOTEMPTY", ctx);
        }
      }

      src.dir.children.delete(src.name);
      dst.dir.children.set(dst.name, node);
      changed(node, false);
      changed(src.dir);
      changed(dst.dir);
      events.move(full(from), full(to));
    },

    async copyFile(ctx, from, to, o): Promise<void> {
      const node = mustFile(from, ctx);
      const dst = parentOf(to, ctx);
      if (dst.dir.children.has(dst.name) && !o.overwrite) {
        throw fsError("EEXIST", ctx);
      }
      dst.dir.children.set(
        dst.name,
        // libuv gives the copy the source's permission bits.
        newFile(new Uint8Array(node.content), node.mode),
      );
      changed(dst.dir);
      events.add(full(to));
    },

    async utimes(ctx, path, atimeMs, mtimeMs): Promise<boolean> {
      const node = mustFind(path, ctx);
      node.atimeMs = atimeMs;
      node.mtimeMs = mtimeMs;
      changed(node, false);
      events.write(full(path));
      return true;
    },

    async chmod(ctx, path, mode): Promise<void> {
      const node = mustFind(path, ctx);
      node.mode = mode & 0o7777;
      changed(node, false);
    },
  };

  return provider;
}

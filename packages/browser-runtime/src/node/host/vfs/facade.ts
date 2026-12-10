// The filesystem facade: what everything above this layer calls.
//
// Resolves a path to its mount, delegates, and owns the three things that are about the
// *namespace* rather than any one backend:
//
//   - **Mount grafting.** A listing has to show mounts rooted beneath it, and a recursive
//     listing must not report the real contents of a directory that a mount shadows.
//   - **Cross-mount operations.** No single backend can rename between two of them.
//   - **The optional half of the provider interface.** `readRange`, `copyFile` and
//     `openRead` are fast paths where a backend has one and are derived here where it
//     doesn't, so no caller ever branches on provider capability.
//
// Deliberately NOT here: argument coercion and node's classes, which stay in the worker
// with the `fs` surface, and anything that reads the cwd. Every path reaching this file is
// already absolute and normalized — the worker resolves against its own `process.cwd()`
// before the call crosses, which is also the containment guarantee the mount layer relies
// on.

import { fsError, isLinkHit, VfsLinkHit } from "../../shared/vfs/errno";
import { basename, dirname, resolveFrom, under } from "../../shared/vfs/path";

/** What `statfs` reports for a backend that has no notion of capacity. See `statfs` below. */
const UNKNOWN_CAPACITY = 1024 ** 3;
import type { FsEntry, Listing, ReaddirOpts, WireCtx } from "../../shared/vfs/entry";
import type { ProviderStream } from "../../shared/vfs/provider";
import type { Mount, MountTable, Resolved } from "./mounts";
import { streamOfBytes } from "./stream";

/** Links followed in one resolution before ELOOP, as Linux's MAXSYMLINKS. */
const MAX_LINK_HOPS = 40;

/**
 * Where the link `hit`, met in mount `m`, leads: its target against the link's own directory,
 * then whatever was left to walk below it. The directory holds no links — the provider stops at
 * the first one — so `..` in a relative target is resolved against a real directory.
 */
function followed(m: Mount, hit: VfsLinkHit): string {
  const at = m.root === "/" ? hit.at : m.root + hit.at;
  const base = resolveFrom(dirname(at), hit.target);
  return hit.rest ? resolveFrom(base, hit.rest) : base;
}

function missing(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** The refusal of a filesystem that cannot hold links, as on one that genuinely lacks them. */
function noLinks(ctx: WireCtx) {
  return fsError("EPERM", {
    ...ctx,
    message: "operation not permitted: this filesystem cannot hold symbolic links",
  });
}

/** Lift a provider's mount-local entry onto the absolute namespace. */
function reroot(root: string, entry: FsEntry): FsEntry {
  if (root === "/") return entry;
  return { ...entry, path: entry.path === "/" ? root : root + entry.path };
}

/** The directory entry a mount point presents to a listing of its parent. */
function mountPointEntry(m: Mount): FsEntry {
  return {
    path: m.root,
    name: basename(m.root),
    uid: "",
    isDir: true,
    isSymlink: false,
    size: 0,
    modifiedMs: m.createdMs,
    createdMs: m.createdMs,
    accessedMs: m.createdMs,
  };
}

export class Facade {
  #table: MountTable;
  constructor(table: MountTable) {
    this.#table = table;
  }

  #resolve(path: string, _ctx: WireCtx) {
    return this.#table.resolve(path);
  }

  #assertWritable(m: Mount, ctx: WireCtx) {
    if (m.readOnly) throw fsError("EROFS", ctx);
  }

  /**
   * Runs `op` on `path`, following every symbolic link a provider reports (Karst patch).
   *
   * Costs nothing on a path without links: a provider signals a link only when its lookup
   * reaches one, and the retry re-resolves the mount, since a target may lie in another one.
   * `op` receives the path it is answering for, which is free of links once it succeeds.
   */
  async #follow<T>(
    ctx: WireCtx,
    path: string,
    op: (r: Resolved, path: string) => Promise<T>,
  ): Promise<T> {
    for (let hops = 0; ; hops++) {
      const r = this.#resolve(path, ctx);
      try {
        return await op(r, path);
      } catch (err) {
        if (!isLinkHit(err)) throw err;
        if (hops === MAX_LINK_HOPS) throw fsError("ELOOP", ctx);
        path = followed(r.mount, err);
      }
    }
  }

  /** `lstat` where the provider can hold links, `stat` where it cannot. */
  #lstatLocal(r: Resolved, ctx: WireCtx): Promise<FsEntry> {
    const p = r.mount.provider;
    return p.lstat ? p.lstat(ctx, r.local) : p.stat(ctx, r.local);
  }

  /**
   * `path` with the links on the way resolved, and its last component too when `final`. A path
   * that does not exist comes back as far as it resolved, for the operation to report or create.
   * For two-path operations, whose ends are resolved independently before the call.
   */
  async canonical(ctx: WireCtx, path: string, final: boolean): Promise<string> {
    for (let hops = 0; ; hops++) {
      const r = this.#resolve(path, ctx);
      // A provider without `lstat` holds no links and a mount point is never one, so the rest of
      // the path is canonical as it stands: no lookup, which on a folder is a Worker round trip.
      if (!r.mount.provider.lstat) return path;
      let entry: FsEntry;
      try {
        entry = await this.#lstatLocal(r, ctx);
      } catch (err) {
        if (missing(err)) return path;
        if (!isLinkHit(err)) throw err;
        if (hops === MAX_LINK_HOPS) throw fsError("ELOOP", ctx);
        path = followed(r.mount, err);
        continue;
      }
      if (!final || !entry.isSymlink || entry.target === undefined) return path;
      if (hops === MAX_LINK_HOPS) throw fsError("ELOOP", ctx);
      path = resolveFrom(dirname(path), entry.target);
    }
  }

  // ------------------------------------------------------------- primitives

  async stat(ctx: WireCtx, path: string): Promise<FsEntry> {
    // Named by the path it was found at, every link resolved: a stat answers `realpath` too.
    return this.#follow(ctx, path, async (r, real) => ({
      ...(await r.mount.provider.stat(ctx, r.local)),
      path: real,
    }));
  }

  async lstat(ctx: WireCtx, path: string): Promise<FsEntry> {
    return this.#follow(ctx, path, async (r) =>
      reroot(r.mount.root, await this.#lstatLocal(r, ctx)),
    );
  }

  async readlink(ctx: WireCtx, path: string): Promise<string> {
    const entry = await this.lstat(ctx, path);
    if (!entry.isSymlink || entry.target === undefined) throw fsError("EINVAL", ctx);
    return entry.target;
  }

  /** The path with every link resolved; ENOENT when it does not exist, as node's. */
  async realpath(ctx: WireCtx, path: string): Promise<string> {
    return this.#follow(ctx, path, async (r, real) => {
      await r.mount.provider.stat(ctx, r.local);
      return real;
    });
  }

  /** The link is made as asked; its target is neither resolved nor required to exist. */
  async symlink(ctx: WireCtx, path: string, target: string): Promise<void> {
    await this.#follow(ctx, path, async (r) => {
      if (r.mount.root === r.full) throw fsError("EEXIST", ctx);
      this.#assertWritable(r.mount, ctx);
      if (!r.mount.provider.symlink) throw noLinks(ctx);
      await r.mount.provider.symlink(ctx, r.local, target);
    });
  }

  async readdir(ctx: WireCtx, path: string, opts?: ReaddirOpts): Promise<Listing> {
    const listing = await this.#follow(ctx, path, (r, real) => this.#readdirAt(ctx, r, real, opts));
    // Through a link: the entries are named under the path that was asked about, as node's.
    const real = listing.at;
    if (real === path) return { ...listing.listing, real };
    const rename = (p: string) => {
      const suffix = real === "/" ? p : p.slice(real.length);
      return path === "/" ? suffix : path + suffix;
    };
    const entries = listing.listing.entries.map((e) => ({ ...e, path: rename(e.path) }));
    return { entries, complete: listing.listing.complete, real };
  }

  async #readdirAt(
    ctx: WireCtx,
    r: Resolved,
    path: string,
    opts?: ReaddirOpts,
  ): Promise<{ at: string; listing: Listing }> {
    const listing = await r.mount.provider.readdir(ctx, r.local, opts);
    let entries = listing.entries.map((e) => reroot(r.mount.root, e));
    let complete = listing.complete;

    if (opts?.recursive) {
      // The provider happily listed the real contents of a directory that a mount
      // shadows. Drop them; the recursion below contributes the mount's own view.
      entries = entries.filter((e) => !this.#shadowed(path, e.path));
    }

    // Graft in mounts rooted directly beneath this directory. Never stats them: a stat
    // per mount per listing is a hidden round trip on a hot path, and a caller that
    // wants real numbers stats the path, which resolves *into* the mount and gets the
    // truth.
    for (const m of this.#table.childMounts(path)) {
      const name = basename(m.root);
      const i = entries.findIndex((e) => e.name === name);
      // A mount over a real directory keeps that directory's timestamps, the way a
      // mount point reports the underlying dentry on Linux.
      if (i >= 0) entries[i] = { ...entries[i], isDir: true, isSymlink: false };
      else entries.push(mountPointEntry(m));
    }

    if (opts?.recursive) {
      for (const m of this.#table.mountsUnder(path)) {
        const sub = await this.readdir(ctx, m.root, opts);
        entries.push(...sub.entries);
        complete = complete && sub.complete;
      }
    }

    return { at: path, listing: { entries, complete } };
  }

  async readFile(ctx: WireCtx, path: string): Promise<Uint8Array> {
    return this.#follow(ctx, path, (r) => r.mount.provider.readFile(ctx, r.local));
  }

  async writeFile(ctx: WireCtx, path: string, data: Uint8Array, mode?: number): Promise<void> {
    await this.#follow(ctx, path, async (r) => {
      this.#assertWritable(r.mount, ctx);
      await r.mount.provider.writeFile(ctx, r.local, data, mode);
    });
  }

  /** The provider's own append where it has one; else read, then write back with `data` after. */
  async append(ctx: WireCtx, path: string, data: Uint8Array, mode?: number): Promise<void> {
    await this.#follow(ctx, path, async (r) => {
      this.#assertWritable(r.mount, ctx);
      const p = r.mount.provider;
      if (p.append) return p.append(ctx, r.local, data, mode);
      // Reading the existing bytes rather than text: appending is a byte operation, and decoding
      // then re-encoding would corrupt any file that isn't valid text in the requested encoding.
      let old: Uint8Array;
      try {
        old = await p.readFile(ctx, r.local);
      } catch (err) {
        // ONLY a missing file means "start from empty". Any other failure — EACCES, EISDIR, an
        // aborted read — must not become a silent truncation that writes back only `data`.
        if (!missing(err)) throw err;
        return p.writeFile(ctx, r.local, data, mode);
      }
      const out = new Uint8Array(old.length + data.length);
      out.set(old, 0);
      out.set(data, old.length);
      await p.writeFile(ctx, r.local, out);
    });
  }

  async chmod(ctx: WireCtx, path: string, mode: number): Promise<void> {
    await this.#follow(ctx, path, async (r) => {
      this.#assertWritable(r.mount, ctx);
      if (!r.mount.provider.chmod) throw fsError("ENOTSUP", ctx);
      await r.mount.provider.chmod(ctx, r.local, mode);
    });
  }

  async mkdir(
    ctx: WireCtx,
    path: string,
    opts: { recursive: boolean; mode?: number },
  ): Promise<string | undefined> {
    return this.#follow(ctx, path, (r) => this.#mkdirAt(ctx, r, opts));
  }

  async #mkdirAt(
    ctx: WireCtx,
    r: Resolved,
    opts: { recursive: boolean; mode?: number },
  ): Promise<string | undefined> {
    // A mount root is an existing directory: node answers EEXIST, and a recursive mkdir of
    // it succeeds, as for any directory that exists — ahead of EROFS, as on a read-only
    // filesystem. Providers would otherwise see their own root, which they cannot create
    // and so refused with EPERM.
    if (r.mount.root === r.full) {
      if (opts.recursive) return undefined;
      throw fsError("EEXIST", ctx);
    }
    this.#assertWritable(r.mount, ctx);
    // node reports the first directory a recursive mkdir created; the provider names it
    // in its own local terms, so lift it back onto the mount.
    let first: string | undefined;
    try {
      first = await r.mount.provider.mkdir(ctx, r.local, opts);
    } catch (err) {
      // A recursive mkdir goes on through a link only to an existing directory, and is done
      // when the last component is one; it never creates a link's target, as node's does not.
      if (!isLinkHit(err) || !opts.recursive) throw err;
      const linked = await this.stat(
        ctx,
        followed(r.mount, new VfsLinkHit(err.at, err.target, "")),
      ).catch((e) => {
        if (missing(e)) return undefined;
        throw e;
      });
      if (linked?.isDir) {
        if (err.rest === "") return undefined;
        throw err;
      }
      throw fsError(linked ? (err.rest === "" ? "EEXIST" : "ENOTDIR") : "ENOENT", ctx);
    }
    if (first === undefined) return undefined;
    return r.mount.root === "/" ? first : r.mount.root + first;
  }

  async rm(
    ctx: WireCtx,
    path: string,
    opts: { recursive: boolean; force: boolean },
  ): Promise<void> {
    await this.#follow(ctx, path, (r) => this.#rmAt(ctx, r, opts));
  }

  /** The last component is removed, never followed: removing a link leaves its target. */
  async #rmAt(
    ctx: WireCtx,
    r: Resolved,
    opts: { recursive: boolean; force: boolean },
  ): Promise<void> {
    this.#assertWritable(r.mount, ctx);
    // node's kind rules (Karst patch), checked here because the worker names the syscall
    // and a stat on this side costs no round trip: `unlink` and a non-recursive `rm` refuse
    // a directory, `rmdir` refuses anything else. Providers remove whatever is there.
    if (!opts.recursive) {
      let entry: FsEntry;
      try {
        entry = await this.#lstatLocal(r, ctx);
      } catch (err) {
        if (opts.force && (err as NodeJS.ErrnoException).code === "ENOENT") return;
        throw err;
      }
      if (ctx.syscall === "rmdir" ? !entry.isDir : entry.isDir) {
        throw fsError(entry.isDir ? "EISDIR" : "ENOTDIR", ctx);
      }
    }
    await r.mount.provider.rm(ctx, r.local, opts);
  }

  async rename(ctx: WireCtx, from: string, to: string): Promise<void> {
    // Both ends name the entry itself — a link is moved or replaced, never followed — so only
    // the links above them are resolved.
    const src = this.#resolve(await this.canonical(ctx, from, false), ctx);
    const dst = this.#resolve(await this.canonical(ctx, to, false), ctx);
    this.#assertWritable(src.mount, ctx);
    this.#assertWritable(dst.mount, ctx);

    if (src.mount === dst.mount) {
      await src.mount.provider.rename(ctx, src.local, dst.local);
      return;
    }

    // No backend can move bytes into another one, so this degrades to copy-then-delete.
    // Deliberately transparent rather than EXDEV: vite and npm both rename a temp file
    // into place, and those two paths will routinely straddle a mount boundary once
    // node_modules is served from an archive. The cost is that it is not atomic, which
    // is worth stating out loud.
    // A link cannot be carried over as bytes either: that would turn it into a copy of its target.
    const entry = await this.#lstatLocal(src, ctx);
    if (entry.isDir || entry.isSymlink) throw fsError("EXDEV", { ...ctx, path: from });
    const data = await src.mount.provider.readFile(ctx, src.local);
    await dst.mount.provider.writeFile(ctx, dst.local, data);
    await src.mount.provider.rm(ctx, src.local, {
      recursive: false,
      force: false,
    });
  }

  async utimes(ctx: WireCtx, path: string, atimeMs: number, mtimeMs: number): Promise<boolean> {
    return this.#follow(ctx, path, (r) => {
      this.#assertWritable(r.mount, ctx);
      return r.mount.provider.utimes(ctx, r.local, atimeMs, mtimeMs);
    });
  }

  // --------------------------------------------- always available, sometimes derived

  /** Sliced out of a whole-file read when the backend has no positioned read. */
  async readRange(ctx: WireCtx, path: string, offset: number, length: number): Promise<Uint8Array> {
    return this.#follow(ctx, path, async (r) => {
      const p = r.mount.provider;
      if (p.readRange) return p.readRange(ctx, r.local, offset, length);
      const whole = await p.readFile(ctx, r.local);
      return whole.subarray(offset, offset + length);
    });
  }

  /** Read-then-write when the backend has no server-side copy. */
  async copyFile(
    ctx: WireCtx,
    from: string,
    to: string,
    opts: { overwrite: boolean },
  ): Promise<void> {
    // A copy reads through a link at the source and writes through one at the destination.
    const src = this.#resolve(await this.canonical(ctx, from, true), ctx);
    const dst = this.#resolve(await this.canonical(ctx, to, true), ctx);
    this.#assertWritable(dst.mount, ctx);
    // node copies files only (Karst patch): a directory at either end is EISDIR, where the
    // providers would replace the destination directory's whole subtree.
    for (const [end, report] of [
      [src, from],
      [dst, to],
    ] as const) {
      let entry: FsEntry | undefined;
      try {
        entry = await end.mount.provider.stat(
          { syscall: "copyfile", reportPath: report },
          end.local,
        );
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (end === src || (code !== "ENOENT" && code !== "ENOTDIR")) throw err;
      }
      if (entry?.isDir)
        throw fsError("EISDIR", { syscall: "copyfile", reportPath: from, dest: to });
    }

    // The server-side copy is only usable when both ends are the same backend.
    if (src.mount === dst.mount && src.mount.provider.copyFile) {
      await src.mount.provider.copyFile(ctx, src.local, dst.local, opts);
      return;
    }
    if (!opts.overwrite) {
      let exists = true;
      try {
        await dst.mount.provider.stat({ syscall: "stat", reportPath: to }, dst.local);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
        exists = false;
      }
      if (exists) throw fsError("EEXIST", { ...ctx, path: to });
    }
    const data = await src.mount.provider.readFile(ctx, src.local);
    await dst.mount.provider.writeFile(ctx, dst.local, data);
  }

  async openRead(
    ctx: WireCtx,
    path: string,
    range?: { start: number; end?: number },
  ): Promise<ProviderStream> {
    return this.#follow(ctx, path, async (r) => {
      const p = r.mount.provider;
      if (p.openRead) return p.openRead(ctx, r.local, range);
      return streamOfBytes(await p.readFile(ctx, r.local), range);
    });
  }

  async statfs(ctx: WireCtx, path: string): Promise<{ used: number; capacity: number }> {
    const r = this.#resolve(path, ctx);
    const p = r.mount.provider;
    // A backend with no notion of capacity still must not look *full*. Zeros here were read as
    // "no bytes free" by anything that checks for room before writing — which is how a memory
    // `/tmp` with plenty of space failed every Claude Code Bash command. Report a plausible
    // capacity that is entirely free instead: unknown is closer to "room available" than to
    // "none", and the honest alternative — refusing to answer — is not open to us, because
    // node's `statfs` has no way to say "I don't know".
    if (!p.statfs) return { used: 0, capacity: UNKNOWN_CAPACITY };
    return p.statfs(ctx);
  }

  /** Whether `p` lies inside a mount grafted somewhere beneath `dir`. */
  #shadowed(dir: string, p: string): boolean {
    return this.#table.mountsUnder(dir).some((m) => under(m.root, p));
  }
}

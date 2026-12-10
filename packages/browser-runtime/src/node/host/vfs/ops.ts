// Operations that are compositions of other operations rather than backend primitives.
//
// These sit above the mount layer on purpose: `cp` between two different mounts has to
// become read-then-write. Pushing them down into providers would mean every provider
// reimplementing them.
//
// They live *here*, on the host, rather than in the worker, and that is the whole reason
// every `fs.*Sync` call is now exactly one blocking round trip. As worker-side compositions
// each of these cost one round trip per step: `cpSync` of a tree
// O(entries), `mkdtempSync` one plus its mkdir. Composed next to the
// providers they are one each.
//
// The exception is `cp` with a filter, which cannot come here at all: the filter is a user
// callback living in the worker, so a filtered copy stays a worker-driven walk over the
// primitives. That is the same reason `fs.promises.cp` has always had its own
// implementation — a user callback in the middle of an operation, not anything about the
// transport.

import { fsError } from "../../shared/vfs/errno";
import { dirname, join, resolveFrom } from "../../shared/vfs/path";
import type { WireCtx } from "../../shared/vfs/entry";
import type { Facade } from "./facade";

/** Generates a 6-character random suffix for mkdtemp(), matching node's length. */
function randomTempSuffix(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function isMissing(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export async function exists(fs: Facade, ctx: WireCtx, path: string): Promise<boolean> {
  try {
    await fs.stat(ctx, path);
    return true;
  } catch (err) {
    if (isMissing(err)) return false;
    throw err;
  }
}

export async function mkdtemp(fs: Facade, ctx: WireCtx, prefix: string): Promise<string> {
  const path = prefix + randomTempSuffix();
  await fs.mkdir({ ...ctx, syscall: "mkdir" }, path, { recursive: false });
  return path;
}

export async function mkdirp(fs: Facade, ctx: WireCtx, path: string): Promise<void> {
  await fs.mkdir(ctx, path, { recursive: true });
}

export async function rmrf(fs: Facade, ctx: WireCtx, path: string, force: boolean): Promise<void> {
  await fs.rm(ctx, path, { recursive: true, force });
}

export interface CpOptions {
  force?: boolean;
  errorOnExist?: boolean;
  recursive?: boolean;
  /** Copy what a link points at instead of the link (Node's `dereference`). */
  dereference?: boolean;
  /** Keep a copied link's target as written instead of resolving it (Node's `verbatimSymlinks`). */
  verbatimSymlinks?: boolean;
  /** Give each copied file its source's access and modification times. */
  preserveTimestamps?: boolean;
}

/**
 * Recursive copy, without a filter — see the note at the top of this file for why a
 * filtered copy cannot be composed here.
 */
export async function cp(
  fs: Facade,
  ctx: WireCtx,
  source: string,
  destination: string,
  opts: CpOptions,
): Promise<void> {
  const force = opts.force !== false;
  const errorOnExist = opts.errorOnExist || false;
  const recursive = opts.recursive || false;

  async function copyEntry(src: string, dest: string, top: boolean): Promise<void> {
    // Node copies a link as a link below the top level unless `dereference` is set.
    const srcStat =
      top || opts.dereference
        ? await fs.stat({ syscall: "stat", reportPath: src }, src)
        : await fs.lstat({ syscall: "lstat", reportPath: src }, src);
    if (srcStat.isSymlink) {
      // As Node's `cp`: an existing entry at `dest` is replaced, whatever `force` says.
      const target = await fs.readlink({ syscall: "readlink", reportPath: src }, src);
      await fs.rm({ syscall: "rm", reportPath: dest }, dest, { recursive: false, force: true });
      await fs.symlink(
        { syscall: "symlink", reportPath: dest },
        dest,
        opts.verbatimSymlinks ? target : resolveFrom("/", dirname(src), target),
      );
      return;
    }
    if (srcStat.isDir) {
      if (!recursive) {
        throw fsError("EISDIR", {
          syscall: "cp",
          path: src,
          message: "recursive option not enabled, cannot copy a directory",
        });
      }
      await fs.mkdir({ syscall: "mkdir", reportPath: dest }, dest, {
        recursive: true,
      });
      const listing = await fs.readdir({ syscall: "scandir", reportPath: src }, src);
      for (const entry of listing.entries) {
        await copyEntry(join(src, entry.name), join(dest, entry.name), false);
      }
      return;
    }

    if (await exists(fs, { syscall: "stat", reportPath: dest }, dest)) {
      if (errorOnExist) throw fsError("EEXIST", { syscall: "cp", path: dest });
      if (!force) return;
    }
    await fs.copyFile({ syscall: "copyfile", reportPath: src }, src, dest, {
      overwrite: true,
    });
    if (opts.preserveTimestamps)
      await fs.utimes(
        { syscall: "utime", reportPath: dest },
        dest,
        srcStat.accessedMs,
        srcStat.modifiedMs,
      );
  }

  await copyEntry(source, destination, true);
}

export async function utimes(
  fs: Facade,
  ctx: WireCtx,
  path: string,
  atimeMs: number,
  mtimeMs: number,
): Promise<boolean> {
  const applied = await fs.utimes(ctx, path, atimeMs, mtimeMs);
  if (!applied) await fs.stat({ syscall: "stat", reportPath: path }, path);
  return applied;
}

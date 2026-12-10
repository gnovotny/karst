// oxlint-disable-next-line eslint/no-unused-vars -- resolves the {@link VfsLinkHit} in the provider JSDoc
import type { VfsLinkHit } from "./errno";
import type { FsEntry, Listing, ReaddirOpts, WireCtx } from "./entry";

/**
 * A streamed read.
 *
 * A plain web `ReadableStream` rather than a pull interface of our own, because that is
 * what every backend already hands you: `(await handle.getFile()).stream()` on OPFS or a
 * picked directory, `res.body` from a fetch, `new Blob([bytes]).stream()` from memory.
 * It is also transferable, so it crosses to the worker without being copied.
 *
 * Streaming sits outside the request/reply protocol on purpose — a frame's result is an
 * answer that has already completed, which is the one thing a stream is not — so this is
 * reachable only from the async transport. There is no synchronous streaming, and never
 * was.
 */
export interface ProviderStream {
  stream: ReadableStream<Uint8Array>;
  /** Total length, when the source knows it without reading. */
  size?: number;
}

export interface VfsProvider {
  /** For diagnostics. */
  readonly name: string;

  // --- primitives: every provider implements these ---

  /** Throws a node-shaped ENOENT (or ENOTDIR) when the path isn't there — see `fsError`. */
  stat(ctx: WireCtx, path: string): Promise<FsEntry>;
  readdir(ctx: WireCtx, path: string, opts?: ReaddirOpts): Promise<Listing>;
  readFile(ctx: WireCtx, path: string): Promise<Uint8Array>;
  /** `mode`: permission bits for a file this call creates (Karst patch). */
  writeFile(ctx: WireCtx, path: string, data: Uint8Array, mode?: number): Promise<void>;
  mkdir(
    ctx: WireCtx,
    path: string,
    opts: { recursive: boolean; mode?: number },
  ): Promise<string | undefined>;
  rm(ctx: WireCtx, path: string, opts: { recursive: boolean; force: boolean }): Promise<void>;
  rename(ctx: WireCtx, from: string, to: string): Promise<void>;

  utimes(ctx: WireCtx, path: string, atimeMs: number, mtimeMs: number): Promise<boolean>;

  /**
   * Set permission bits (Karst patch). A backend without them leaves this out, and `chmod`
   * then refuses with ENOTSUP rather than reporting a change it did not make.
   */
  chmod?(ctx: WireCtx, path: string, mode: number): Promise<void>;

  /**
   * Symbolic links (Karst patch). A provider that holds them implements both, and throws a
   * {@link VfsLinkHit} wherever a lookup reaches a link it would have to follow: on an inner
   * component always, on the last one for every operation except `lstat`, `symlink`, `rm` and
   * `rename`, which act on the link itself. The facade resolves the target, which may lie in
   * another mount. A provider without them holds no links: the facade answers `lstat` with
   * `stat` and refuses `symlink` with EPERM.
   */
  lstat?(ctx: WireCtx, path: string): Promise<FsEntry>;
  symlink?(ctx: WireCtx, path: string, target: string): Promise<void>;

  // --- optional fast paths: the facade derives these when absent ---

  /**
   * Add `data` at the end of the file, creating it with `mode` when missing (Karst patch). Absent ⇒
   * the facade reads the whole file and writes it back with `data` after it.
   */
  append?(ctx: WireCtx, path: string, data: Uint8Array, mode?: number): Promise<void>;

  copyFile?(ctx: WireCtx, from: string, to: string, opts: { overwrite: boolean }): Promise<void>;
  /**
   * Positioned read.
   *
   * Absent ⇒ the facade serves it by slicing a whole-file read, and the mount reports
   * `hasNativeRange: false` so a positioned-read loop buffers the file once instead of
   * re-reading it per chunk. Implementing this when it is *not* genuinely positioned
   * is the one mistake here that costs quadratic transfer, so leave it off unless the
   * backend really can seek — `Blob.slice()` can, a `Range` header can, a re-read
   * cannot.
   */
  readRange?(ctx: WireCtx, path: string, offset: number, length: number): Promise<Uint8Array>;
  statfs?(ctx: WireCtx): Promise<{ used: number; capacity: number }>;
  /** Absent ⇒ the facade synthesizes one from `readFile`, so callers never branch on this. */
  openRead?(
    ctx: WireCtx,
    path: string,
    range?: { start: number; end?: number },
  ): Promise<ProviderStream>;
}

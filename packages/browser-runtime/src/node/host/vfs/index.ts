// The host-side filesystem a `NodeGuest` runs on.
//
// One of these per worker by default: each worker has its own `/tmp` and root layer. Pass an
// explicit instance to share one namespace between workers.

import { LOAD_SET_NAME, resolveFrom } from "../../shared/vfs/path";
import { SHARED_GENERATION } from "../../shared/wire/shared-sync";
import type { FsEntry, Listing, ReaddirOpts } from "../../shared/vfs/entry";
import { WIRE_PROTO } from "../../shared/wire/frame";
import type { ProviderStream, VfsProvider } from "../../shared/vfs/provider";
import type { FsEvents } from "./events";
import { Facade } from "./facade";
import { MountTable } from "./mounts";
import { handleFrame, type DispatchDeps } from "./dispatch";
import type { DispatchResult } from "../../shared/wire/router";
import { createDevProvider } from "./dev";
import { HandleRegistry } from "./handles";
import { createMemoryProvider, type MemoryProvider } from "./memory";

const encoder = new TextEncoder();

export interface NodeVfsOptions {
  /** Mount a memory-backed `/tmp`. Default true. */
  tmp?: boolean;
  /** Mount `/dev` with `null`, `zero` and `full`. Default true. See ./dev.ts on why it matters. */
  dev?: boolean;
  /** Identifies this session on the wire. Generated when absent. */
  sid?: string;
}

/**
 * What a provider factory is handed at mount time.
 *
 * Shaped to be spread straight into a provider's options, so the two things a provider cannot work
 * out for itself arrive together and cannot disagree.
 */
export interface MountContext {
  /** Where the provider reports its mutations, so workers' resolvers see this mount's changes. */
  events: FsEvents;
  /** The absolute path this provider is mounted at, for reporting those mutations. */
  prefix: string;
}

export class NodeVfs {
  readonly sid: string;
  #table = new MountTable();
  #facade: Facade;
  #handles: HandleRegistry;
  #events: FsEvents;

  /** The sparse in-memory layer over the root mount. */
  #overlay: MemoryProvider;
  #tmp: MemoryProvider | undefined;

  /**
   * Whether a guest has sent a frame. Mounts are refused from then on: a guest's resolver keeps
   * what it concluded about the tree, a mount changes the tree under it, and nothing tells it.
   */
  #attached = false;
  /** Each attached worker's shared control slots, whose generation slot counts tree changes. */
  #generations = new Set<Int32Array>();

  constructor(opts: NodeVfsOptions = {}) {
    this.sid = opts.sid ?? randomSid();
    this.#facade = new Facade(this.#table);
    this.#handles = new HandleRegistry(this.#facade);
    // A removed or moved directory may hold a `node_modules`; anything else counts by its path.
    this.#events = {
      write: (path) => this.#treeChanged(path),
      add: (path) => this.#treeChanged(path),
      remove: () => this.#treeChanged(null),
      move: () => this.#treeChanged(null),
    };

    // Mounted at "/", so a local path already is the absolute one.
    this.#overlay = createMemoryProvider({
      name: "overlay",
      prefix: "",
      events: this.#events,
    });

    this.#table.mount("/", this.#overlay);

    if (opts.tmp !== false) {
      this.#tmp = createMemoryProvider({
        name: "tmp",
        prefix: "/tmp",
        events: this.#events,
      });
      this.#table.mount("/tmp", this.#tmp);
    }

    if (opts.dev !== false) {
      // `os.devNull` has always answered "/dev/null", and until now nothing provided it — so
      // every `>/dev/null` in a shell script failed at the redirect. See ./dev.ts.
      this.#table.mount("/dev", createDevProvider());
    }
  }

  // -------------------------------------------------------------- the mount table

  mount(
    root: string,
    provider: VfsProvider | ((mount: MountContext) => VfsProvider),
    opts?: { readOnly?: boolean },
  ): void {
    if (this.#attached) {
      throw Object.assign(new Error(`cannot mount ${root}: a guest is already attached`), {
        code: "ERR_BROWSER_NODE_LATE_MOUNT",
      });
    }
    const normalized = normalizeRoot(root);
    const built =
      typeof provider === "function"
        ? provider({ events: this.#events, prefix: normalized })
        : provider;
    this.#table.mount(normalized, built, opts);
  }

  // --------------------------------------------------- the filesystem, from here
  //
  // The host's own way in, and it is not a convenience: a write made *behind* the filesystem —
  // straight to OPFS, say — is invisible to it, so the provider reports nothing and a worker's
  // resolver keeps answering from a listing the write made stale. Going through the facade means
  // a host write is an ordinary filesystem write: the provider runs and reports it.
  //
  // Async, because that is what a provider is.

  async stat(path: string): Promise<FsEntry> {
    const p = resolveFrom("/", path);
    return this.#facade.stat({ syscall: "stat", reportPath: p }, p);
  }

  /** A copy the caller owns: a provider may hand back the bytes it stores. */
  async readFile(path: string): Promise<Uint8Array> {
    const p = resolveFrom("/", path);
    return new Uint8Array(await this.#facade.readFile({ syscall: "open", reportPath: p }, p));
  }

  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    const p = resolveFrom("/", path);
    await this.#facade.writeFile({ syscall: "write", reportPath: p }, p, toBytes(data));
  }

  async readdir(path: string, opts?: ReaddirOpts): Promise<Listing> {
    const p = resolveFrom("/", path);
    return this.#facade.readdir({ syscall: "scandir", reportPath: p }, p, opts);
  }

  async mkdir(path: string, opts: { recursive?: boolean } = {}): Promise<void> {
    const p = resolveFrom("/", path);
    await this.#facade.mkdir({ syscall: "mkdir", reportPath: p }, p, {
      recursive: !!opts.recursive,
    });
  }

  async rm(path: string, opts: { recursive?: boolean; force?: boolean } = {}): Promise<void> {
    const p = resolveFrom("/", path);
    await this.#facade.rm({ syscall: "unlink", reportPath: p }, p, {
      recursive: !!opts.recursive,
      force: !!opts.force,
    });
  }

  // ------------------------------------------------------- tree generation

  /**
   * Count changes to what `node_modules` paths are in `control`'s generation slot, until the
   * returned function is called (Karst patch). `control` is a worker's shared-memory control
   * region (../../shared/wire/shared-sync.ts). The worker's resolver answers probes under
   * `node_modules` from listings it was given while the count stands, so every change that can
   * make a path appear, vanish or change kind there is counted before its call answers.
   *
   * Counted: calls through the transport (`treeChange` in ./dispatch.ts), every mutation a
   * provider reports (which also covers a write through a link into a `node_modules`) and host
   * writes. Mounts come before any guest attaches. Not seen: a change made behind this
   * filesystem.
   */
  watchGeneration(control: Int32Array): () => void {
    this.#generations.add(control);
    return () => this.#generations.delete(control);
  }

  /** `path` may have changed kind; null when the change may reach any `node_modules`. */
  #treeChanged(path: string | null) {
    if (path !== null && (!inNodeModules(path) || path.endsWith(`/node_modules/${LOAD_SET_NAME}`)))
      return;
    for (const control of this.#generations) Atomics.add(control, SHARED_GENERATION, 1);
  }

  // ------------------------------------------------------------- the transport

  /**
   * @internal — the one entry point both transports call.
   *
   * `sid` is the *transport* session the frame arrived on, which is not the same thing as this
   * filesystem's identity once more than one worker is mounted on it. The probe echoes it back so
   * a misrouted frame is still caught (see dispatch), and each worker checks the answer against
   * the id it was given. Omitted, it falls back to this vfs's own id — the single-worker case,
   * and what every caller did before this was a parameter.
   */
  handleFrame(frame: ArrayBuffer | Uint8Array, sid: string = this.sid): Promise<DispatchResult> {
    this.#attached = true;
    return handleFrame(this.#deps(sid), frame);
  }

  /**
   * Drop this session's open files.
   *
   * Called when the worker goes away, and it has to be: a handle lives here now and outlives
   * the worker that opened it, so without this every run leaks its open files — and for a
   * memory mount that means leaking the contents of unlinked files, which stay alive on
   * purpose for exactly as long as a handle refers to them.
   *
   * Each fd is closed as `close(fd)` would close it, so its buffered writes land, as a node
   * process's do when it exits without closing them. Resolves once they have; rejects with
   * `ERR_BROWSER_NODE_FD_FLUSH` naming the files whose writes could not be saved.
   */
  closeSession(sid?: string): Promise<void> {
    // Scoped to the session, because one vfs may back several workers at once and the others
    // are still reading their descriptors. Without a sid this means "all of them", which is
    // what `dispose` wants and nothing else does.
    return this.#handles.closeAll(sid);
  }

  /** Land one session's buffered fd writes, leaving its fds open. See `HandleRegistry#syncAll`. */
  syncSession(sid: string): Promise<void> {
    return this.#handles.syncAll(sid);
  }

  /**
   * Give up this filesystem for good.
   *
   * Distinct from `closeSession`, which ends one *worker's* use of a namespace
   * that may outlive it. This ends the namespace: every session's open files close.
   *
   * A `NodeGuest` calls this on the filesystem it created for itself. One
   * handed in from outside belongs to whoever handed it in.
   */
  async dispose(): Promise<void> {
    await this.closeSession();
  }

  /** @internal — `createReadStream`, which is async-only and so sits outside the frames. */
  openRead(path: string, range?: { start: number; end?: number }): Promise<ProviderStream> {
    return this.#facade.openRead(
      { syscall: "read", reportPath: path },
      resolveFrom("/", path),
      range,
    );
  }

  #deps(sid: string = this.sid): DispatchDeps {
    return {
      fs: this.#facade,
      table: this.#table,
      handles: this.#handles,
      sid,
      proto: WIRE_PROTO,
      openRead: (path, range) => this.openRead(path, range),
      treeChanged: (path) => this.#treeChanged(path),
    };
  }
}

/** Whether `path` is a `node_modules` directory or inside one. */
function inNodeModules(path: string): boolean {
  return path.endsWith("/node_modules") || path.includes("/node_modules/");
}

export function randomSid(): string {
  return [...Array(10)].reduce((a) => a + Math.random().toString(36)[2], "");
}

function toBytes(data: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof data === "string") return encoder.encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  // A copy, because the tree must own its bytes rather than pin whatever the caller
  // happened to slice this view out of.
  return new Uint8Array(data);
}

/** Absolute, no trailing slash, no `.`/`..`/`//` — the form the mount table demands. */
function normalizeRoot(root: string): string {
  const resolved = resolveFrom("/", root);
  return resolved.length > 1 && resolved.endsWith("/") ? resolved.slice(0, -1) : resolved;
}

export { createMemoryProvider };
export type { FsEvents } from "./events";

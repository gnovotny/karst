import { Console } from "./console";
import { NetworkService } from "./network";
import type { NodeNetInit } from "./net-options";
import type { NetCall } from "../shared/wire/net";
import { fromWireError } from "../shared/wire/error";
import { decodeFrame, frameKind, WIRE_PROTO } from "../shared/wire/frame";
import type { NodeFsCapabilities } from "../shared/wire/fs";
import { makeDispatcher } from "../shared/wire/router";
import { PortEndpoint } from "../shared/wire/endpoint";
import {
  KIND_CHAN,
  KIND_CONTROL,
  KIND_NET,
  KIND_FS,
  KIND_STDIO,
  isAsyncOnlyOp,
  isSyncCapable,
  kindName,
} from "../shared/wire/kinds";
import type { ControlCall, ControlResult, LowerRequest } from "../shared/wire/control";
import type { StdioCall } from "../shared/wire/stdio";
import { channelAttachment, type ChanCall } from "../shared/wire/channels";
import type { RunOptions } from "../shared/types";
import {
  SHARED_CHUNK,
  SHARED_HEADER_BYTES,
  SHARED_READY,
  SHARED_STATE,
  SHARED_TOTAL,
  type SharedSyncMessage,
} from "../shared/wire/shared-sync";
import { replyToBrokenFrame } from "../shared/wire/router";
import { NodeVfs, randomSid } from "./vfs/index";
import { SyncFsUnavailable } from "./sync-fs";

export { Console } from "./console";

// The filesystem, and everything needed to extend it.
//
// `NodeVfs` is the host-side namespace a worker runs on; a consumer mounts providers on it.
// `VfsProvider` is the extension point — implement it with ordinary async code (OPFS,
// IndexedDB, a fetch) and mount it.
export {
  NodeVfs,
  createMemoryProvider,
  type NodeVfsOptions,
  type MountContext,
  type FsEvents,
} from "./vfs/index";
export type { VfsProvider, ProviderStream } from "../shared/vfs/provider";
export type { FsEntry, Listing, ReaddirOpts, WireCtx } from "../shared/vfs/entry";
export type { NodeFsCapabilities } from "../shared/wire/fs";
export { fsError, VfsError, type WireError } from "../shared/vfs/errno";
export { SyncFsUnavailable } from "./sync-fs";
export type { NodeNetInit } from "./net-options";

export { createProcessHost } from "./process-host";
export type {
  ProcessHost,
  ProcessHostOptions,
  HostNodeGuest,
  ProcessView,
  EndpointView,
  HostRunRequest,
  PreparedRun,
  HostEvent,
  LaunchOptions,
  LaunchRequest,
  ProcessHandle,
} from "./process-host";
export type {
  RunOptions,
  ExitState,
  InitializerContext,
  RuntimeIdentity,
  RuntimeContext,
  Entry,
  ModuleKind,
} from "../shared/types";
export {
  createPidCounter,
  allocatePid,
  createStartTime,
  SIGNAL_NUMBERS,
  createLinkCounts,
  postCounted,
  openLink,
  INITIATOR_SIDE,
  ACCEPTOR_SIDE,
} from "../shared/shared.js";

/** One async cloned answer; the continuation is local and never serialized. */
export type ChannelAnswer =
  | {
      value?: unknown;
      transfer?: readonly Transferable[];
      afterReply?(posted: boolean): void;
      error?: never;
    }
  | {
      error: unknown;
      afterReply?(posted: boolean): void;
      value?: never;
      transfer?: never;
    };

export type ChannelRequestHandler = (args: unknown) => ChannelAnswer | Promise<ChannelAnswer>;

/**
 * The worker called `process.exit`, so it has been terminated.
 *
 * Every promise in flight at that moment rejects with this, including the `execute`
 * that was running — a dead worker cannot answer, and leaving those pending would
 * hang the caller forever. `code` is the program's exit status, so a caller driving
 * a CLI can report it rather than treat the rejection as a failure.
 */
export class WorkerExitError extends Error {
  constructor(
    readonly code: number,
    detail?: string,
  ) {
    super(`worker exited with code ${code}${detail ? `: ${detail}` : ""}`);
    this.name = "WorkerExitError";
  }
}

export interface NodeGuestOptions {
  keepalive?: boolean;
  /** Shared memory is the synchronous transport; requires cross-origin isolation. */
  sharedSync?: boolean;
  /**
   * The filesystem this worker runs on. A fresh one per worker by default; pass an instance to
   * share a namespace between workers.
   */
  vfs?: NodeVfs;
  /**
   * Reject if synchronous `fs` turns out to be unavailable. **Default true.**
   *
   * The module resolver is synchronous end to end, so without this transport there is no
   * `require` and nothing runs at all. Failing at startup with the reason named beats every
   * program failing to resolve its first import with something unrecognizable.
   *
   * Set false only if you genuinely intend to run with `fs.promises` alone; a `*Sync` call
   * will then throw ENOSYS naming why.
   */
  requireSyncFs?: boolean;
  /** Network relay settings remain on the page. */
  net?: NodeNetInit;
  /**
   * Where to load epoxy from, without the trailing slash. `<base>/full.js` is imported
   * and `<base>/full.wasm` fetched. Required when network relay settings are supplied.
   *
   * epoxy is the whole network stack — TCP, TLS and everything above it — and it is loaded
   * **lazily**, on the page, the first time something actually opens a socket. A
   * worker that never touches the network never fetches it, which is what keeps a
   * worker-per-child-process page from paying a CDN import and a wasm compile per command.
   *
   * The tradeoff is where an unreachable base shows up: not at startup, but as a failure on
   * the first connection, naming this option. Point this at a copy you serve yourself to
   * remove the dependency, or at a local build to test a change to epoxy itself.
   *
   * Cross-origin bases must be CORS-readable: the `import()` is a module fetch and the
   * wasm arrives through `fetch`.
   */
  epoxyBase?: string;
  /**
   * Whether this worker's stdio is a terminal. Default `true`.
   *
   * Set it `false` when the output is being captured rather than shown to someone: node
   * colourises on `process.stdout.getColorDepth()`, which reports truecolor for a TTY, so a
   * captured `console.log(1 + 1)` arrives as `\x1b[33m2\x1b[39m` and compares unequal to `2`
   * for reasons nothing in the output makes visible.
   *
   */
  isTTY?: boolean;
  /**
   * Keep what resolving learns under `root` (a `node_modules`) in its load set, keyed by the bytes
   * of the install record `record`, which must name image `image`, for the next process (Karst
   * patch, guest/module/resolve.ts).
   */
  loadSet?: { root: string; record: string; image: string };
  /**
   * This Worker's key in the page's module-thread registry and the absolute URL of the page's
   * filesystem route, and the absolute URL of the directory of the image's builtin shims, sent in
   * `ctl.init`. The Worker loads every ES module
   * through them; the page relays requests for this thread's route URLs to `lowerModule`.
   */
  moduleRoute: { thread: string; moduleBase: string; builtinBase: string };
  /**
   * The Worker URL's fragment (`pid=N&g=G`), which names the Worker in the page's memory
   * measurement (`performance.measureUserAgentSpecificMemory()` attribution). A fragment is not
   * fetched, so the script and its module loads are unchanged.
   */
  urlTag?: string;
}

/** A module this Worker served for a relayed request (`lowerModule`). */
export interface LoweredModule {
  status: number;
  contentType: string;
  body: Uint8Array;
}

export type { LowerKind, LowerRequest } from "../shared/wire/control";

/**
 * One NodeGuest's module loading so far: the
 * modules it served for relayed requests (`lowerModule`), their bytes and the summed round-trip
 * time.
 */
export interface ModuleStats {
  readonly thread: string;
  readonly modules: number;
  readonly bytes: number;
  readonly lowerMs: number;
}

/** Every NodeGuest of this realm, ended ones included: the rows `moduleStats` reads. */
const statRows: { thread: string; modules: number; bytes: number; lowerMs: number }[] = [];

/** `ModuleStats` of every NodeGuest created in this realm, in creation order, ended ones included. */
export function moduleStats(): ModuleStats[] {
  return statRows.map((row) => ({ ...row }));
}

/**
 * How long a program's own `beforeExit`/`exit` handlers get before the exit is reported anyway.
 *
 * Generous: they legitimately write files, and a slow mount is not a wedged one. What it bounds
 * is the case where they never finish at all, which on this runtime takes the thread with them.
 */
const EXIT_TEARDOWN_GRACE_MS = 10_000;

let workers = 0;

export class NodeGuest {
  /** The host-side filesystem. Mount providers on it. */
  readonly vfs: NodeVfs;
  /** Whether synchronous `fs` works, and if not, why. Resolves with `ready`. */
  readonly capabilities: Promise<NodeFsCapabilities>;

  private worker!: Worker;

  #terminated = false;
  /** Resolves when `terminate` runs, however the Worker ended. Never rejects. */
  readonly ended: Promise<void>;
  #markEnded!: () => void;
  /** This Worker's row of `moduleStats`. */
  #stats: (typeof statRows)[number];
  /** Armed by `ctl.exiting`, cleared by `ctl.exit`. See the handler. */
  #exitDeadline: ReturnType<typeof setTimeout> | undefined;
  /**
   * The worker's filesystem channel. `port2` is transferred with `init`; this side keeps
   * `port1` and answers frames on it. See {@link VfsInit.port} for why it is separate from
   * the general channel.
   */
  /**
   * The worker's own channel for messages of every kind.
   *
   * Named for the wire rather than the filesystem because it stopped being the
   * filesystem's: process, stdio and control messages ride the same port to the same
   * router. Keeping them off the general worker channel is what stops a reply queueing
   * behind the console output of the very program waiting for it.
   */
  #wireChannel: MessageChannel | undefined;
  #sharedChannel: MessageChannel | undefined;
  /** Stops counting tree changes into this worker's shared control slots. */
  #unwatchGeneration: (() => void) | undefined;
  #closing: Promise<void> | undefined;
  /** Session identity belongs to the worker even when several workers share its filesystem. */
  readonly #syncSid: string = randomSid();

  /**
   * What answers a program's `chan.request`, by name. See `registerChannelRequest`.
   *
   * Read at call time rather than captured, so a handler registered after the worker started
   * works.
   */
  readonly #channelHandlers = new Map<string, ChannelRequestHandler>();

  readonly #wire = new PortEndpoint();

  readonly #network!: NetworkService;

  /** Whether `terminate` may dispose of `vfs`, or only end this session on it. */
  #ownsVfs = false;
  ready: Promise<void>;
  console: Console;

  async #call<R>(
    call: unknown,
    opts?: { transfer?: Transferable[]; attach?: unknown[] },
  ): Promise<R> {
    const { decoded, attachments } = await this.#wire.call(KIND_CONTROL, call, opts);
    const header = decoded.header;
    if (!header.result.ok) throw fromWireError(header.result.error, false, attachments);
    return header.result.value as R;
  }

  /** Starts a worker with a memory filesystem unless a host filesystem is supplied. */
  constructor(workerURL: string, cwd: string, options: NodeGuestOptions) {
    const route = options?.moduleRoute as Partial<NodeGuestOptions["moduleRoute"]> | undefined;
    if (
      typeof route?.thread !== "string" ||
      typeof route.moduleBase !== "string" ||
      typeof route.builtinBase !== "string"
    )
      throw Object.assign(
        new Error(
          "NodeGuest needs options.moduleRoute with thread, moduleBase and builtinBase, as strings",
        ),
        { code: "ERR_BROWSER_NODE_MODULE_ROUTE" },
      );
    this.ended = new Promise((resolve) => {
      this.#markEnded = resolve;
    });
    this.#stats = { thread: options.moduleRoute.thread, modules: 0, bytes: 0, lowerMs: 0 };
    statRows.push(this.#stats);

    let keepalive = !!options?.keepalive;
    const vfs = options?.vfs ?? new NodeVfs();
    this.vfs = vfs;
    // A filesystem this worker made is this worker's to dispose of; one handed in
    // belongs to whoever handed it in and may well outlive several workers. The
    // distinction matters now that a `NodeVfs` holds a change-feed subscription,
    // and with it a socket — disposing a shared one would take that away from
    // every other worker on it.
    this.#ownsVfs = !options?.vfs;
    this.#network = new NetworkService(options?.net, options?.epoxyBase);
    // One table, registered once. The filesystem dispatcher runs under `#syncSid`, the session
    // the probe answers for and whose descriptors close with this worker.
    this.#wire.router.register(KIND_FS, (frame: ArrayBuffer | Uint8Array) =>
      vfs.handleFrame(frame as ArrayBuffer, this.#syncSid),
    );

    let capabilities!: (c: NodeFsCapabilities) => void;
    this.capabilities = new Promise((r) => (capabilities = r));

    let console = new Console(options?.isTTY ?? true);
    this.console = console;

    // Control, in the worker-to-page direction. The other direction — `ctl.init`,
    // `ctl.execute` and friends — is answered by the worker's own dispatcher.
    //
    // There is no `hi` any more. The page used to wait for one before sending `init`,
    // which is a handshake the platform already provides: a `postMessage` to a worker
    // whose script has not finished evaluating is queued, not dropped.
    this.#wire.router.register(
      KIND_CONTROL,
      makeDispatcher<ControlCall>(KIND_CONTROL, async (msg) => {
        if (msg.op === "ctl.exiting") {
          /*
           * The program said it is on its way out, and its own cleanup runs next.
           *
           * That cleanup is synchronous and can block this worker's thread for good,
           * which would mean no `ctl.exit` ever arrives and a run that never settles.
           * Nothing inside the worker can bound that. This can: the intent is known,
           * so silence past the deadline is a wedged teardown rather than a program
           * still doing its job.
           *
           * Armed only by the program declaring an exit, which is what keeps it away
           * from a worker that is merely parked in a long blocking call — that worker
           * never said any of this.
           */
          clearTimeout(this.#exitDeadline);
          this.#exitDeadline = setTimeout(() => {
            globalThis.console.warn("[node-worker] exit handlers did not finish; terminating");
            this.terminate(new WorkerExitError(msg.code));
          }, EXIT_TEARDOWN_GRACE_MS);
          return;
        }
        if (msg.op === "ctl.exit") {
          clearTimeout(this.#exitDeadline);
          // The worker is the process, so `process.exit` is the process dying and the
          // worker goes with it.
          this.terminate(new WorkerExitError(msg.code));
          return;
        }
        throw Object.assign(new Error(`control op ${msg.op} is not for the page`), {
          code: "ENOSYS",
        });
      }),
    );

    /*
     * Named questions from a program to its host (`chan.request`), each answered by the
     * handler `registerChannelRequest` installed under its name.
     */
    this.#wire.router.register(
      KIND_CHAN,
      makeDispatcher<ChanCall>(
        KIND_CHAN,
        async (call, _parts, attachments) => {
          if (call.op === "chan.request") {
            const handler = this.#channelHandlers.get(call.name);
            if (!handler) {
              throw Object.assign(
                new Error(
                  `no handler for channel "${call.name}" — call ` +
                    `worker.registerChannelRequest(${JSON.stringify(call.name)}, fn)`,
                ),
                { code: "ENOSYS" },
              );
            }
            const answer = await handler(channelAttachment(attachments, call.valueAttachment));
            if ("error" in answer) return { error: answer.error, afterReply: answer.afterReply };
            const transfer = answer.transfer ? [...answer.transfer] : undefined;
            return {
              value: { valueAttachment: transfer?.length ?? 0 },
              attach: [answer.value],
              transfer,
              afterReply: answer.afterReply,
            };
          }
          // `chan.open` and `chan.event` travel page → worker; the worker answers them.
          // Arriving here means a frame went the wrong way, which is worth saying rather
          // than silently treating as a question with no handler.
          throw Object.assign(new Error(`${call.op} is not for the page`), { code: "ENOSYS" });
        },
        () => "chan",
      ),
    );

    // Stdio. The kind the merge was for: `readSync(0)` and `writeSync(1)` throw EBADF
    // without it, because stdio lived on an envelope that could never be synchronous.
    //
    // Writes normally arrive as *sidebands* on some other message rather than as calls of
    // their own — the router delivers those before the message they rode on, which is what
    // keeps a program's output ahead of the call that carried it.
    this.#wire.router.register(
      KIND_STDIO,
      makeDispatcher<StdioCall>(KIND_STDIO, async (msg, parts) => {
        if (msg.op === "io.write") {
          console.writeStdio(msg.fd, parts[0] as Uint8Array<ArrayBuffer>);
          return;
        }
        if (msg.op === "io.flush") {
          await console.flushStdio();
          return;
        }
        const { bytes, eof } = await console.readStdio(msg.length, msg.blocking);
        return { value: { eof }, parts: bytes.length ? [bytes] : undefined };
      }),
    );

    this.#wire.router.register(
      KIND_NET,
      makeDispatcher<NetCall>(KIND_NET, (call, _parts, attachments) =>
        this.#network.handle(call, attachments),
      ),
    );

    this.#wireChannel = new MessageChannel();

    this.ready = (async () => {
      if (this.#terminated) throw new Error("terminated before start");

      if (options?.sharedSync !== false) {
        if (!globalThis.crossOriginIsolated) {
          throw new SyncFsUnavailable({
            sync: false,
            reason: "probe-failed",
            detail: "sharedSync needs a cross-origin isolated page",
          });
        }
        this.#sharedChannel = this.#openSharedSync();
      } else if (options?.requireSyncFs !== false) {
        throw new SyncFsUnavailable({
          sync: false,
          reason: "probe-failed",
          detail: "enable sharedSync for synchronous fs",
        });
      }

      if (this.#terminated) throw new Error("terminated before start");

      this.worker = new Worker(options.urlTag ? `${workerURL}#${options.urlTag}` : workerURL, {
        name: "node-worker-" + workers++,
        type: "module",
      });
      /*
       * A failure the worker cannot report itself: a script that fails to load, a throw its
       * own uncaught-error handler did not take, an out-of-memory abort. It arrives here and
       * nowhere else, and nothing in the worker will answer again — so without this the run in
       * flight never settles. It ends the way node ends on a fatal error: the message on
       * stderr and exit code 1. The rejection carries the message too, because a launch that
       * fails here rejects before anyone reads its stderr.
       */
      this.worker.addEventListener("error", (event: ErrorEvent) => {
        if (this.#terminated) return;
        const text = event.message || "worker failed";
        this.console.writeStdio(
          2,
          new TextEncoder().encode(`${text}\n`) as Uint8Array<ArrayBuffer>,
        );
        this.terminate(new WorkerExitError(1, text));
      });
      // The bootstrap, and the only message that does not go over the port — it is what
      // delivers the port, as its first attachment. Posted without waiting for the worker
      // to announce itself, because a message to a worker whose script is still
      // evaluating is queued rather than dropped.
      const transfer: Transferable[] = this.#sharedChannel
        ? [this.#wireChannel!.port2, this.#sharedChannel.port2]
        : [this.#wireChannel!.port2];
      this.#wire.attach(this.#wireChannel!.port1);
      let settled = await this.#wire.bootstrap(
        this.worker,
        KIND_CONTROL,
        {
          op: "ctl.init",
          cwd,
          keepalive,
          isTTY: console.isTTY,
          ...(options?.loadSet === undefined ? {} : { loadSet: options.loadSet }),
          thread: options.moduleRoute.thread,
          moduleBase: options.moduleRoute.moduleBase,
          builtinBase: options.moduleRoute.builtinBase,
          vfs: {
            sid: this.#syncSid,
            proto: WIRE_PROTO,
            sharedSync: this.#sharedChannel !== undefined,
          },
        },
        { transfer },
      );
      let init = settled.decoded.header;
      if (!init.result.ok) throw fromWireError(init.result.error);
      let reply = init.result.value as ControlResult<"ctl.init">;
      capabilities(reply.capabilities);

      if (!reply.capabilities.sync && options?.requireSyncFs !== false) {
        throw new SyncFsUnavailable(reply.capabilities);
      }
    })();
    // Nothing necessarily awaits `capabilities` if `ready` rejected first.
    this.ready.catch(() => capabilities({ sync: false, reason: "probe-failed" }));
  }

  /**
   * The page half of the shared-memory channel: run each blocking request through the router
   * and copy the answer into the worker's buffer, a chunk at a time (../shared/wire/shared-sync.ts).
   */
  #openSharedSync(): MessageChannel {
    const channel = new MessageChannel();
    let control: Int32Array | undefined;
    let data: Uint8Array | undefined;
    channel.port1.onmessage = async (e: MessageEvent) => {
      const message = e.data as SharedSyncMessage;
      if (message.t === "buffer") {
        control = new Int32Array(message.buffer, 0, SHARED_HEADER_BYTES / 4);
        data = new Uint8Array(message.buffer, SHARED_HEADER_BYTES);
        // Before the probe that follows on this port, so no change goes uncounted once
        // the worker can ask anything.
        this.#unwatchGeneration?.();
        this.#unwatchGeneration = this.vfs.watchGeneration(control);
        return;
      }
      if (message.t !== "op" || !control || !data) return;
      let out: Uint8Array;
      try {
        // The host owns this boundary: a manually formed blocking request must be refused
        // before any async handler can allocate or transfer resources.
        const kind = frameKind(message.frame);
        const { header } = decodeFrame<{ call: { op: string } }>(message.frame);
        if (!isSyncCapable(kind) || isAsyncOnlyOp(header.call.op)) {
          out = replyToBrokenFrame(
            message.frame,
            Object.assign(
              new Error(`${kindName(kind)}.${header.call.op} cannot be sent synchronously`),
              { code: "ENOSYS" },
            ),
          );
        } else {
          out = (await this.#wire.router.handle(message.frame)).frame;
        }
      } catch (err) {
        globalThis.console.error("[node-worker] dispatch failed", err);
        out = replyToBrokenFrame(message.frame, err);
      }
      Atomics.store(control, SHARED_TOTAL, out.length);
      for (let offset = 0; ;) {
        const size = Math.min(data.length, out.length - offset);
        data.set(out.subarray(offset, offset + size));
        Atomics.store(control, SHARED_CHUNK, size);
        Atomics.store(control, SHARED_STATE, SHARED_READY);
        Atomics.notify(control, SHARED_STATE);
        offset += size;
        if (offset >= out.length) return;
        // The worker flips the state back once it has copied the chunk. A wake is not that
        // flip: the worker's notify for the previous chunk can land after this page already saw
        // its store and wrote this chunk, so the state is checked again after every wake.
        while (Atomics.load(control, SHARED_STATE) === SHARED_READY) {
          // `waitAsync` is ES2024; this package targets an older lib.
          const taken = (
            Atomics as unknown as {
              waitAsync(
                array: Int32Array,
                index: number,
                value: number,
              ): { async: boolean; value: unknown };
            }
          ).waitAsync(control, SHARED_STATE, SHARED_READY);
          if (taken.async) await taken.value;
        }
      }
    };
    return channel;
  }

  /** Answer an async request whose whole argument and result cross by structured clone. */
  registerChannelRequest(name: string, handler: ChannelRequestHandler): () => void {
    this.#channelHandlers.set(name, handler);
    return () => {
      if (this.#channelHandlers.get(name) === handler) this.#channelHandlers.delete(name);
    };
  }

  /** Post an unsolicited host event; false means it could not be posted. */
  postChannelEvent(name: string, value: unknown, transfer: readonly Transferable[] = []): boolean {
    if (this.#terminated) return false;
    return this.#wire.post(
      KIND_CHAN,
      { op: "chan.event", name, valueAttachment: transfer.length },
      { transfer, attach: [value] },
    );
  }

  /**
   * Hand this worker a port the *caller* made, under `name`.
   *
   * For two workers, the page makes one `MessageChannel` and gives an end to each, after which
   * they talk directly and the page is not in the data path. That is what `worker_threads`
   * needs to be worth having.
   */
  async openChannelWith(name: string, port: MessagePort): Promise<void> {
    await this.ready;
    await this.#wire.call(KIND_CHAN, { op: "chan.open", name }, { transfer: [port] });
  }

  /**
   * Ask this Worker to serve one module of its route (`ctl.lower`): the page relays the image
   * Service Worker's `module-read` here. Rejects with the Worker's coded error, and with the
   * termination reason once the Worker ends, including for a request still pending then.
   */
  async lowerModule(request: LowerRequest): Promise<LoweredModule> {
    await this.ready;
    const started = performance.now();
    const { decoded, attachments } = await this.#wire.call(KIND_CONTROL, {
      op: "ctl.lower",
      thread: request.thread,
      kind: request.kind,
      path: request.path,
      query: request.query,
    });
    this.#stats.lowerMs += performance.now() - started;
    const header = decoded.header;
    if (!header.result.ok) throw fromWireError(header.result.error, false, attachments);
    const { status, contentType } = header.result.value as ControlResult<"ctl.lower">;
    const body = decoded.parts[0] ?? new Uint8Array();
    this.#stats.modules++;
    this.#stats.bytes += body.byteLength;
    return { status, contentType, body };
  }

  /**
   * Run `path` as CommonJS and resolve with its exit code.
   *
   * Rejects with `WorkerExitError` if the program called `process.exit`, which also
   * terminates the worker — read `err.code` for the status.
   */
  async require(path: string, options?: RunOptions): Promise<number> {
    return this.execute("cjs", path, options);
  }

  /** As `require`, but run `path` as an ES module. */
  async import(path: string, options?: RunOptions): Promise<number> {
    return this.execute("esm", path, options);
  }

  private async execute(
    module: "cjs" | "esm",
    target: string,
    options?: RunOptions,
  ): Promise<number> {
    await this.ready;
    let reply: ControlResult<"ctl.execute">;
    try {
      reply = await this.#call<ControlResult<"ctl.execute">>(
        { op: "ctl.execute", module, target, optionsAttachment: 0 },
        // Clone the whole run context, retaining nested shared buffers and workerData.
        { attach: [options ?? {}] },
      );
    } finally {
      // Exceptions and normal returns both leave buffered descriptors. Flush before
      // publishing either outcome; a flush refusal outranks the program error.
      try {
        await this.vfs.syncSession(this.#syncSid);
      } finally {
        await this.#closing;
      }
    }
    return reply.exitCode;
  }

  /**
   * Stop the worker. Idempotent.
   *
   * Every request still in flight is rejected with `reason`, because a terminated
   * worker will never answer one. That matters most for the `execute` of a program
   * that just called `process.exit`: without this it would stay pending forever, and
   * the caller would be left waiting on a run that has already finished.
   */
  terminate(reason?: Error) {
    if (this.#terminated) return;
    this.#terminated = true;
    this.#markEnded();
    this.#network.close();

    // The host owns this session's open files, and they outlive the worker unless closed —
    // which for a memory mount means leaking the contents of unlinked files, kept alive on
    // purpose for exactly as long as a handle refers to them. Closing lands their buffered
    // writes, as a node process's `writeSync` bytes are in the file however it ends; the
    // pending run settles only after that (below).
    //
    // A filesystem this worker created goes further and is disposed of outright,
    // since nothing else can be holding it — that also releases its change-feed
    // subscription, which would otherwise keep a socket open for the life of the
    // page. See `#ownsVfs`.
    const closed = (this.#closing = this.#ownsVfs
      ? this.vfs.dispose()
      : this.vfs.closeSession(this.#syncSid));

    // The filesystem channel outlives the worker otherwise: a port with a live `onmessage`
    // keeps this side reachable, and the handler closes over the vfs that was just disposed
    // of above.
    this.#wireChannel?.port1.close();
    this.#wireChannel = undefined;
    this.#sharedChannel?.port1.close();
    this.#sharedChannel = undefined;
    this.#unwatchGeneration?.();
    this.#unwatchGeneration = undefined;

    this.worker?.terminate();
    this.worker = undefined!;

    const error = reason ?? new Error("Worker terminated");
    // After the open files are closed: whoever awaits the run may read them, or close the
    // store under them, as soon as it settles. A write that could not land is reported on
    // stderr and settles the run with the coded error instead, never as a clean exit.
    void closed.then(
      () => this.#settleTerminated(error),
      (flushError: Error) => {
        this.console.writeStdio(
          2,
          new TextEncoder().encode(`${flushError.message}\n`) as Uint8Array<ArrayBuffer>,
        );
        this.#settleTerminated(Object.assign(flushError, { cause: error }));
      },
    );

    this.ready = Promise.reject(error);
    // Nothing necessarily awaits the replacement `ready`, and an unobserved
    // rejected promise is a console warning in every browser.
    this.ready.catch(() => {});
  }

  #settleTerminated(error: Error) {
    // End stdout/stderr, so a page reading them stops waiting. Nothing will write again, and
    // a `TransformStream` readable only ends when this side closes its writable — so without
    // this, "read the output until it ends" never returns. Not awaited: the close only has
    // queued writes ahead of it.
    void this.console.closeStdio().catch(() => {});
    // One call, where there used to be a hand-rolled drain of an inflight map that the
    // worker's own half never had at all — so a terminated worker left its side parked
    // forever on promises nothing would settle.
    this.#wire.close(error);
  }
}

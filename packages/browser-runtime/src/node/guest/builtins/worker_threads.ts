import { EmitterBase, ReadableBase } from "./fs/lazy-base";
import { request as channelRequest, on as channelOn, takeChannel } from "../channels";
import { openLink, type CountedPort } from "../../shared/shared.js";
import type { ThreadInit } from "../../shared/types";
import * as keepalive from "../keepalive";
import { layerRefusal } from "../layer-refusal";
import { platformPrimordials as platform } from "../platform-primordials";
import { nodePrimordials as nodeP } from "../node-primordials";
import { callbackScope, deliverCallback, snapshotEnv } from "./process";

declare const Buffer: any;

// ------------------------------------------------------------------- ports

/**
 * A browser `MessagePort` given node's `MessagePort` manners.
 *
 * The two are the same object with different surfaces: the platform's is an `EventTarget`
 * (`onmessage`, `addEventListener`), and node's is an `EventEmitter` (`.on("message")`, and the
 * message's *data* rather than a `MessageEvent`). Every worker_threads example ever written uses
 * the second, so a port handed to a program without this fails on its first line — which is
 * exactly how it presented: "Failed to load module", because `parentPort.on` is not a function.
 *
 * Patched onto the instance rather than wrapped in a class of our own, deliberately. A wrapper
 * would not be a `MessagePort` any more, and could therefore not be transferred — which is the
 * one property that makes any of this worth having.
 */
type NodeMessagePort = MessagePort & {
  on(event: "message", listener: (data: unknown) => void): NodeMessagePort;
};

/**
 * Each patched port's release when it is transferred away: as in node, where transferring a port
 * closes it here, it then holds this thread no longer, whatever listeners it had.
 */
const transferredAway = new WeakMap<object, () => void>();

/** After a post that transferred `transfer`, releases each patched port in it. */
function releaseTransferred(transfer: readonly unknown[]): void {
  for (let index = 0; index < transfer.length; index++) {
    const item = transfer[index];
    if (typeof item === "object" && item !== null) transferredAway.get(item)?.();
  }
}

/** A `postMessage` transfer argument (a list or `{transfer}`) as a list. */
function transferList(transfer: Transferable[] | StructuredSerializeOptions | undefined) {
  return nodeP.ArrayIsArray(transfer) ? transfer : (transfer?.transfer ?? []);
}

function nodeifyPort(port: MessagePort): NodeMessagePort {
  const p = port as any;
  if (p.__nodeified) return port as NodeMessagePort;
  p.__nodeified = true;

  /*
   * A real `EventEmitter` does the work, rather than a listener map of our own: `once`,
   * ordering, `prependListener`, the max-listeners warning and the special meaning of an
   * unhandled `error` are all things node programs rely on and none of them are worth
   * reimplementing. It is delegated to rather than inherited from because the port already
   * exists — and it has to stay the *same object*, or it could not be transferred, which is the
   * one property that makes this worth having at all.
   */
  const emitter: any = new EmitterBase();
  const DELEGATED = [
    "on",
    "once",
    "off",
    "addListener",
    "removeListener",
    "removeAllListeners",
    "emit",
    "listenerCount",
    "listeners",
    "rawListeners",
    "eventNames",
    "prependListener",
    "prependOnceListener",
    "setMaxListeners",
    "getMaxListeners",
  ];
  const STARTS = new Set(["on", "once", "addListener", "prependListener", "prependOnceListener"]);
  /*
   * node's liveness rule for a port (`setupPortReferencing` in lib/internal/worker/io.js): a
   * port starts unreferenced; its first `message` listener refs it, whether added with `on`,
   * `addEventListener` or `onmessage`, and removing the last one unrefs it. `ref()`/`unref()`
   * set it directly, and a closed port holds nothing. `MessagePort` has no `ref`/`unref` in the
   * browser, so they are added here to mean what node means by them.
   *
   * Counted after every call that can change the listeners rather than through
   * `newListener`/`removeListener`, which a program's `removeAllListeners()` would remove.
   */
  let referenced = false;
  let closed = false;
  let release: (() => void) | null = null;
  let listening = 0;
  /** `message` listeners on the EventTarget side, by the listener the program passed. */
  const targetListeners = new Map<unknown, EventListener>();
  const apply = () => {
    if (referenced && !closed) release ??= keepalive.refOperation();
    else if (release) {
      release();
      release = null;
    }
  };
  const recount = () => {
    const now = emitter.listenerCount("message") + targetListeners.size;
    if (listening === 0 && now > 0) {
      referenced = true;
      platform.messagePortStart(port);
    } else if (listening > 0 && now === 0) referenced = false;
    listening = now;
    apply();
  };

  for (const name of DELEGATED) {
    p[name] = (...args: any[]) => {
      // A port with a listener is one somebody is waiting on. The platform does not
      // deliver until `start()`, and only `onmessage =` implies it.
      if (STARTS.has(name)) platform.messagePortStart(port);
      const result = emitter[name](...args);
      recount();
      // Keep the chainable ones chaining on the port rather than on the emitter behind it.
      return result === emitter ? p : result;
    };
  }

  // node hands a listener the message's *data*; the platform hands it the event.
  platform.eventTargetAddEventListener(port, "message", (event: Event) => {
    /*
     * A port that arrives in a message is a node `MessagePort` in node, wherever it sits in the
     * data. The platform lists every transferred port in `ports`, and these are the same objects
     * the data holds, so patching them here, before any listener runs, reaches each one. This
     * listener is the port's first, so EventTarget listeners see the patched ports too.
     */
    const received = (event as MessageEvent).ports;
    for (let index = 0; index < received.length; index++) nodeifyPort(received[index]!);
    // A message is a callback from outside the loop (see callbackScope).
    callbackScope(() => emitter.emit("message", (event as MessageEvent).data));
    // A `once` listener has just removed itself.
    recount();
  });
  platform.eventTargetAddEventListener(port, "messageerror", (event: Event) =>
    emitter.emit("messageerror", event),
  );

  p.addEventListener = (type: string, listener: any, options?: any) => {
    if (type !== "message" || listener == null || targetListeners.has(listener)) {
      platform.eventTargetAddEventListener(port, type, listener, options);
      return;
    }
    const once = options !== null && typeof options === "object" && !!options.once;
    const registered = (event: Event) => {
      if (once) {
        targetListeners.delete(listener);
        recount();
      }
      callbackScope(() => {
        if (typeof listener === "function") platform.reflectApply(listener, port, [event]);
        else listener.handleEvent(event);
      });
    };
    targetListeners.set(listener, registered);
    platform.eventTargetAddEventListener(port, type, registered, options);
    recount();
  };
  p.removeEventListener = (type: string, listener: any, options?: any) => {
    const registered = type === "message" ? targetListeners.get(listener) : undefined;
    platform.eventTargetRemoveEventListener(port, type, registered ?? listener, options);
    if (registered && targetListeners.delete(listener)) recount();
  };
  let onmessage: ((event: MessageEvent) => unknown) | null = null;
  nodeP.ObjectDefineProperty(p, "onmessage", {
    configurable: true,
    get: () => onmessage,
    set: (handler: unknown) => {
      if (onmessage) p.removeEventListener("message", onmessage);
      onmessage =
        typeof handler === "function" ? (handler as (event: MessageEvent) => unknown) : null;
      if (onmessage) p.addEventListener("message", onmessage);
      // The platform's setter starts the port, whatever is assigned.
      platform.messagePortStart(port);
    },
  });

  transferredAway.set(port, () => {
    closed = true;
    apply();
  });
  p.postMessage = (message: unknown, transfer?: Transferable[] | StructuredSerializeOptions) => {
    const list = transferList(transfer);
    platform.messagePortPostMessage(port, message, list);
    releaseTransferred(list);
  };

  p.close = () => {
    closed = true;
    apply();
    const counted = countedPorts.get(port);
    if (counted) counted.close();
    else platform.messagePortClose(port);
  };
  p.unref = () => {
    referenced = false;
    apply();
  };
  p.ref = () => {
    referenced = true;
    apply();
  };

  return port as NodeMessagePort;
}

/**
 * `MessageChannel`, with both ends given node's manners.
 *
 * The platform's own class otherwise, so `instanceof MessagePort` and transferring still work.
 */
class NodeMessageChannel {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  constructor() {
    const channel = new platform.MessageChannel();
    this.port1 = nodeifyPort(channel.port1);
    this.port2 = nodeifyPort(channel.port2);
  }
}

// ---------------------------------------------------------------- this thread

let isMainThread = true;
let threadId = 0;
let parentPort: MessagePort | null = null;
let workerData: unknown = undefined;

/**
 * @internal Called from `ctl.execute` before the module runs.
 *
 * Before, not after, and that is the whole reason this is not just another async lookup:
 * `require("worker_threads").parentPort` is read at module scope constantly, and a promise cannot
 * stand in for a port there. The page makes it possible by awaiting `chan.open` before it sends
 * `ctl.execute`, so the port is already delivered and `takeChannel` finds it synchronously.
 */
const countedPorts = new WeakMap<MessagePort, CountedPort>();

/** Runtime sends use this path too, so captured platform methods cannot bypass counting. */
function postPort(port: MessagePort, message: unknown, transfer: Transferable[] = []): void {
  const counted = countedPorts.get(port);
  if (counted) counted.post(message, transfer);
  else platform.messagePortPostMessage(port, message, transfer);
  releaseTransferred(transfer);
}

function countedPort(
  port: MessagePort,
  counts: SharedArrayBuffer,
  side: 0 | 1,
  drained: () => void,
): NodeMessagePort {
  const nodePort = nodeifyPort(port);
  // Internal accounting listens through native methods: it must not ref an unref'd user port.
  const native = {
    postMessage: (message: unknown, transfer: Transferable[]) =>
      platform.messagePortPostMessage(port, message, transfer),
    addEventListener: (type: string, listener: EventListener) =>
      platform.eventTargetAddEventListener(port, type, listener),
    // Preserve queued posts while an async initializer runs, before user listeners exist.
    start: () => {},
    close: () => platform.messagePortClose(port),
  } as unknown as MessagePort;
  let didDrain = false;
  const finishDrain = () => {
    if (!didDrain) {
      didDrain = true;
      platform.queueMicrotask(drained);
    }
  };
  const link = openLink(native, counts, side, {
    message: () => {},
    messageError: () => {},
    // Last user EventTarget listeners run after the internal listener; exit follows the dispatch.
    drained: finishDrain,
  });
  countedPorts.set(port, {
    ...link,
    close() {
      link.close();
      finishDrain();
    },
  });
  nodePort.postMessage = (
    message: unknown,
    transfer?: Transferable[] | StructuredSerializeOptions,
  ) => postPort(port, message, transferList(transfer));
  return nodePort;
}

export function initThread(init: ThreadInit | undefined): void {
  isMainThread = init === undefined;
  threadId = init?.threadId ?? 0;
  workerData = init?.workerData;
  parentPort = null;
  if (!init) return;
  const delivered = takeChannel(init.portChannel);
  if (!delivered) throw new Error("thread initialization carried no parentPort");
  parentPort = countedPort(delivered, init.counts, 1, () => parentPort?.close());
  channelOn("browser-node:runtime", (event) => {
    const message = event as { t?: string; endpoint?: number };
    if (message.t === "peer-gone" && message.endpoint === init.peer)
      countedPorts.get(delivered)!.peerGone();
  });
}

// ------------------------------------------------------------------- children

/** One thread's lifecycle events ride the existing runtime wire. */
export interface ControlMessage {
  id: number;
  type: "stdout" | "stderr" | "error" | "exit";
  code?: number | string | null;
  metadata?: unknown;
  signal?: string | null;
  message?: string;
  stack?: string;
  bytes?: Uint8Array;
  stderrTail?: string;
}

interface RealmSpec {
  target: string;
  argv?: string[];
  env?: Record<string, string>;
  stdout?: boolean;
  stderr?: boolean;
  name?: string;
  workerData?: unknown;
  output?: "parent" | "page";
}

interface Realm {
  id: number;
  pid: number;
  threadId: number;
  port: NodeMessagePort;
  peerGone(): void;
}

const subscriptions = new Map<number, () => void>();

export async function spawnRealm(
  spec: RealmSpec,
  onControl: (message: ControlMessage) => void,
): Promise<Realm> {
  let id: number | undefined;
  const early: ControlMessage[] = [];
  const unsubscribe = channelOn("browser-node:runtime", (event) => {
    const msg = event as ControlMessage & { t?: string };
    if (msg.t !== "realm") return;
    if (id === undefined) early.push(msg);
    else if (msg.id === id) deliverCallback(() => onControl(msg));
  });
  try {
    const answer = await channelRequest<{
      id: number;
      pid: number;
      threadId: number;
      port: MessagePort;
      counts: SharedArrayBuffer;
    }>("browser-node:spawn", {
      target: spec.target,
      argv: spec.argv,
      env: spec.env ?? snapshotEnv(),
      stdout: !!spec.stdout,
      stderr: !!spec.stderr,
      name: spec.name,
      workerData: spec.workerData,
      output: spec.output ?? "parent",
    });
    id = answer.id;
    subscriptions.set(id, unsubscribe);
    let exited: ControlMessage | undefined;
    let drained = false;
    let exitNotified = false;
    const finish = () => {
      if (!drained) return;
      if (exited && !exitNotified) {
        exitNotified = true;
        deliverCallback(() => onControl(exited!));
      }
    };
    const port = countedPort(answer.port, answer.counts, 0, () => {
      drained = true;
      finish();
    });
    // Exit rides the runtime wire and can overtake the thread's last direct messages; it waits
    // until every counted message reached its listener.
    const handle = (msg: ControlMessage) => {
      if (msg.type === "exit") {
        exited ??= msg;
        countedPorts.get(port)!.peerGone();
        finish();
      } else onControl(msg);
    };
    unsubscribe();
    const live = channelOn("browser-node:runtime", (event) => {
      const msg = event as ControlMessage & { t?: string };
      // A listener's throw is this process's uncaught exception, not an error reply to the page.
      if (msg.t === "realm" && msg.id === id) deliverCallback(() => handle(msg));
    });
    subscriptions.set(id, live);
    for (const msg of early) if (msg.id === id) deliverCallback(() => handle(msg));
    return {
      id,
      pid: answer.pid,
      threadId: answer.threadId,
      port,
      peerGone: () => countedPorts.get(port)!.peerGone(),
    };
  } catch (error) {
    unsubscribe();
    throw error;
  }
}

function forgetRealm(id: number): void {
  subscriptions.get(id)?.();
  subscriptions.delete(id);
}

async function terminateRealm(id: number): Promise<void> {
  try {
    await channelRequest("browser-node:terminate", { id });
  } catch {
    /* already ended */
  }
}

const kHandle = Symbol("handleControl");

export interface WorkerOptions {
  workerData?: unknown;
  env?: Record<string, string> | symbol;
  argv?: unknown[];
  eval?: boolean;
  name?: string;
  transferList?: Transferable[];
  stdout?: boolean;
  stderr?: boolean;
  /** Nonempty limits are refused: this browser realm has no V8 heap limits. */
  resourceLimits?: Record<string, unknown>;
  execArgv?: string[];
  stdin?: boolean;
}

export class Worker extends EmitterBase {
  threadId = -1;
  stdout: any = null;
  stderr: any = null;
  stdin: any = null;

  #id: number | null = null;
  #port: NodeMessagePort | null = null;
  #queued: Array<[unknown, Transferable[] | undefined]> = [];
  #release: (() => void) | null = null;
  #exited = false;
  #exitCode = 0;
  #errored = false;
  #terminating: Promise<number> | null = null;

  constructor(
    filename: string | URL,
    options: WorkerOptions = {},
    readonly extension: { output?: "parent" | "page" } = {},
  ) {
    super();

    for (const [name, value] of [
      ["eval", options.eval],
      ["transferList", options.transferList?.length],
      ["resourceLimits", options.resourceLimits && Object.keys(options.resourceLimits).length],
      ["execArgv", options.execArgv?.length],
      ["stdin", options.stdin],
    ] as const) {
      if (value)
        throw nodeP.ObjectAssign(new Error(`worker_threads: ${name} is unavailable`), {
          code: "ERR_BROWSER_NODE_WORKER_OPTION",
        });
    }

    // A thread is another realm, so there is no environment to share with it.
    if (typeof options.env === "symbol")
      throw layerRefusal("member-unavailable", "worker_threads.SHARE_ENV");

    /*
     * A live thread is a reason for this program to stay alive, exactly as it is in node,
     * where an unfinished worker keeps the parent's loop open. Without the hold, a parent
     * whose only outstanding work is a thread looks finished and the host tears it down
     * mid-run. `unref()` gives it up, as node's does.
     */
    this.#release = keepalive.refOperation();

    if (options.stdout) this.stdout = new ReadableBase({ read() {} });
    if (options.stderr) this.stderr = new ReadableBase({ read() {} });

    void this.#start(String(filename), options);
  }

  async #start(filename: string, options: WorkerOptions) {
    try {
      const realm = await spawnRealm(
        {
          target: filename,
          argv: options.argv?.map(String),
          env: options.env as Record<string, string> | undefined,
          stdout: !!options.stdout,
          stderr: !!options.stderr,
          name: options.name,
          workerData: options.workerData,
          output: this.extension.output ?? "parent",
        },
        (msg) => this[kHandle](msg),
      );

      // Terminated (or failed) while the page was still starting it: the thread is running
      // by now, and nothing else will stop it.
      if (this.#exited || this.#terminating) {
        forgetRealm(realm.id);
        realm.port?.close();
        void terminateRealm(realm.id);
        return;
      }
      this.#id = realm.id;
      this.threadId = realm.threadId;
      this.#port = realm.port;
      if (this.#port) {
        this.#port.on("message", (data: unknown) => this.emit("message", data));
        // The `Worker` holds this program alive itself, and gives that up on `unref()` or
        // exit, as node's does; its port must not hold it as well.
        (this.#port as NodeMessagePort & { unref(): void }).unref();
      }
      for (const [value, transfer] of this.#queued.splice(0)) {
        if (this.#port) postPort(this.#port, value, transfer ?? []);
      }
      deliverCallback(() => this.emit("online"));
    } catch (err) {
      if (this.#id !== null) void terminateRealm(this.#id);
      this.emit("error", err as Error);
      this.#finish(1);
    }
  }

  /** @internal Control-port traffic for this child. */
  [kHandle](msg: ControlMessage) {
    if (msg.type === "stdout" || msg.type === "stderr") {
      const stream = msg.type === "stdout" ? this.stdout : this.stderr;
      stream?.push(msg.bytes ? Buffer.from(msg.bytes) : null);
      return;
    }
    if (msg.type === "error") {
      this.#errored = true;
      const err = nodeP.ObjectAssign(new Error(msg.message ?? "worker error"), {
        code: msg.code,
        ...(msg.metadata === undefined ? {} : { metadata: msg.metadata }),
      });
      if (msg.stack) err.stack = msg.stack;
      this.emit("error", err);
      return;
    }
    if (msg.type === "exit") {
      try {
        if (
          this.extension.output === "page" &&
          msg.code !== 0 &&
          !this.#terminating &&
          !this.#errored
        )
          this.emit(
            "error",
            Object.assign(
              new Error(
                `worker exited with code ${msg.code}${msg.stderrTail ? `: ${msg.stderrTail}` : ""}`,
              ),
              { exitCode: msg.code, stderrTail: msg.stderrTail },
            ),
          );
      } finally {
        // Recorded even when an `error` listener throws: the Worker still ends and unrefs.
        this.#finish(typeof msg.code === "number" ? msg.code : 0);
      }
    }
  }

  #finish(code: number) {
    if (this.#exited) return;
    this.#exited = true;
    this.#exitCode = code;
    if (this.#id !== null) forgetRealm(this.#id);
    this.stdout?.push(null);
    this.stderr?.push(null);
    // Closed here rather than left to collection: a port pair that outlives its thread is a
    // leak with no reader, and nothing else will ever close this one.
    try {
      this.#port?.close();
    } catch {
      // Already gone.
    }
    this.#port = null;
    this.unref();
    this.emit("exit", code);
  }

  postMessage(value: unknown, transferList?: Transferable[]) {
    if (this.#exited) return;
    // Before `online` the port does not exist yet. Queued rather than dropped, because
    // posting immediately after `new Worker(...)` is ordinary and node accepts it.
    if (!this.#port) {
      this.#queued.push([value, transferList]);
      return;
    }
    postPort(this.#port, value, transferList ?? []);
  }

  terminate(): Promise<number> {
    if (this.#terminating) return this.#terminating;
    if (this.#exited) return Promise.resolve(this.#exitCode);
    this.#terminating = new Promise<number>((resolve) => {
      this.once("exit", resolve);
      if (this.#id === null) {
        // A thread stopped before online keeps the existing asynchronous exit-0 behavior.
        platform.queueMicrotask(() => this.#finish(0));
      } else {
        // The reply can overtake direct-port messages; only the counted exit path finishes.
        void terminateRealm(this.#id);
      }
    });
    return this.#terminating;
  }

  ref() {
    this.#release ??= keepalive.refOperation();
  }

  unref() {
    this.#release?.();
    this.#release = null;
  }
}

function unsupported(name: string) {
  return () => {
    throw new Error(`node:worker_threads.${name} is not supported in this runtime`);
  };
}

export const MessageChannel = NodeMessageChannel as unknown as typeof globalThis.MessageChannel;
export const MessagePort = platform.MessagePort;
export const BroadcastChannel = platform.BroadcastChannel;
const SHARE_ENV = Symbol("SHARE_ENV");
const resourceLimits = {};
const moveMessagePortToContext = unsupported("moveMessagePortToContext");
const receiveMessageOnPort = unsupported("receiveMessageOnPort");
const setEnvironmentData = () => {};
const getEnvironmentData = () => undefined;
const markAsUntransferable = () => {};
const isMarkedAsUntransferable = () => false;
const markAsUncloneable = () => {};

/*
 * Getters, not values: `initThread` runs after this module is evaluated but before the program's
 * first line, so a snapshot taken here would be the pre-init one forever. That is how
 * `isMainThread` came to be hardcoded `false` — a value where a view was needed.
 */
export default {
  Worker,
  MessageChannel,
  MessagePort,
  BroadcastChannel,
  get isMainThread() {
    return isMainThread;
  },
  get parentPort() {
    return parentPort;
  },
  get threadId() {
    return threadId;
  },
  get workerData() {
    return workerData;
  },
  resourceLimits,
  SHARE_ENV,
  moveMessagePortToContext,
  receiveMessageOnPort,
  setEnvironmentData,
  getEnvironmentData,
  markAsUntransferable,
  isMarkedAsUntransferable,
  markAsUncloneable,
};

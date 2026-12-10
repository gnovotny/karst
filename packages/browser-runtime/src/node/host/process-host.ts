import type { ChannelAnswer, ChannelRequestHandler } from "./index";
import type { Entry, ExitError, ExitState, RunOptions } from "../shared/types";
import {
  allocatePid,
  createPidCounter,
  createStartTime,
  createLinkCounts,
  deliverableSignal,
  SIGNAL_NUMBERS,
  type ProcessSignal,
} from "../shared/shared.js";

const DRAIN_GRACE_MS = 1_000;
const STDERR_TAIL = 8 * 1024;
const STDIO = ["stdin", "stdout", "stderr"] as const;
const EVENT_CHANNEL = "browser-node:runtime";
const PARENT_PORT_CHANNEL = "browser-node:parentPort";

export interface HostNodeGuest {
  readonly ready: Promise<void>;
  require(path: string, options?: RunOptions): Promise<number>;
  import(path: string, options?: RunOptions): Promise<number>;
  openChannelWith(name: string, port: MessagePort): Promise<void>;
  registerChannelRequest(name: string, handler: ChannelRequestHandler): () => void;
  postChannelEvent(name: string, value: unknown, transfer?: readonly Transferable[]): boolean;
  terminate(reason?: Error): void;
  readonly console: {
    readonly stdin: WritableStream<Uint8Array>;
    readonly stdout: ReadableStream<Uint8Array>;
    readonly stderr: ReadableStream<Uint8Array>;
    writeStdio(fd: 1 | 2, bytes: Uint8Array<ArrayBuffer>): void;
  };
}

export interface ProcessView {
  readonly pid: number;
  readonly ppid: number;
  readonly startTime: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly data: unknown;
  readonly threads: readonly number[];
}

export interface EndpointView {
  readonly id: number;
  readonly pid: number;
  readonly kind: "process" | "thread";
  readonly process: ProcessView;
  readonly live: boolean;
}

export interface HostRunRequest extends Entry {
  readonly kind: "launch" | "thread";
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly data?: unknown;
  readonly output?: "parent" | "page";
}

export interface PreparedRun extends Entry {
  readonly initializer?: RunOptions["initializer"];
  readonly data?: unknown;
}

export type HostEvent =
  | {
      readonly type: "process-launch";
      readonly pid: number;
      readonly ppid: number;
      readonly argv: readonly string[];
      /** The launching thread's id, when a thread of `ppid` launched it. */
      readonly workerId?: number;
    }
  | ({ readonly type: "process-exit"; readonly pid: number } & ExitState)
  | {
      readonly type: "worker-spawn";
      readonly pid: number;
      readonly workerId: number;
      readonly entry: string;
    }
  | {
      readonly type: "worker-exit";
      readonly pid: number;
      readonly workerId: number;
      readonly code: number;
    }
  | {
      readonly type: "output";
      readonly pid: number;
      readonly workerId?: number;
      readonly stream: "stdout" | "stderr";
      readonly text: string;
    }
  | { readonly type: "teardown-error"; readonly pid: number; readonly error: string };

export interface ProcessHostOptions {
  /** `tag` names the Worker: `pid=N` for a process, `pid=N.tT` for its thread `T` (`urlTag`). */
  readonly createNodeGuest: (cwd: string, tag: string) => HostNodeGuest;
  readonly prepareRun?: (request: HostRunRequest, parent: EndpointView | undefined) => PreparedRun;
  readonly processEnding?: (process: ProcessView, liveChildren: readonly ProcessView[]) => void;
  /** `launched`: the live children this endpoint launched. */
  readonly endpointEnding?: (endpoint: EndpointView, launched: readonly ProcessView[]) => void;
  /**
   * A Worker booted and takes `post`ed events: a process's (`threadId` undefined) before its
   * program runs, a thread's at its `worker-spawn`.
   */
  readonly endpointReady?: (endpoint: EndpointView, threadId: number | undefined) => void;
  readonly onEvent?: (event: HostEvent) => void;
}

export interface LaunchOptions {
  readonly argv: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly startTime?: string;
  readonly data?: unknown;
}

/**
 * `browser-node:launch`: a Worker starts a child process. The requester allocated `pid` from the
 * shared counter and `startTime`, so it knows both before the reply. `argv[1]` is the entry module;
 * `data` is the embedder's (`prepareRun`). The reply carries the streams of each `"pipe"`.
 */
export interface LaunchRequest extends LaunchOptions {
  readonly pid: number;
  readonly startTime: string;
  readonly env: Readonly<Record<string, string>>;
  /** `"inherit"` stdin is `"ignore"`; `"inherit"` output goes to the launcher's own stdout or stderr. */
  readonly stdin: StdioMode;
  readonly stdout: StdioMode;
  readonly stderr: StdioMode;
}

type StdioMode = "pipe" | "inherit" | "ignore";

export interface ProcessHandle {
  readonly pid: number;
  readonly startTime: string;
  readonly stdin: WritableStream<Uint8Array>;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<ExitState>;
}

export interface ProcessHost {
  readonly pidCounter: SharedArrayBuffer;
  launchRoot(options: LaunchOptions): Promise<ProcessHandle>;
  launch(options: LaunchOptions): Promise<ProcessHandle>;
  /** True when `pid` is live; a signal the runtime cannot deliver refuses EINVAL (KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE). */
  signal(pid: number, signal: string | number): boolean;
  stopWorkers(graceMs?: number): Promise<void>;
  bindRequest(
    name: string,
    handler: (endpoint: EndpointView, args: unknown) => ChannelAnswer | Promise<ChannelAnswer>,
  ): () => void;
  post(endpoint: EndpointView, event: unknown, transfer?: readonly Transferable[]): boolean;
  watchEndpoint(id: number, onGone: () => void): () => void;
  processes(): readonly ProcessView[];
  registries(): { readonly processes: number; readonly endpoints: number };
}

interface Endpoint {
  readonly view: EndpointView;
  readonly proc: Process;
  readonly nw: HostNodeGuest;
  live: boolean;
  readonly unbind: Map<string, () => void>;
}

interface Process {
  readonly view: ProcessView;
  readonly request: HostRunRequest;
  readonly prepared: PreparedRun;
  endpoint?: Endpoint;
  readonly launcher?: Endpoint;
  readonly children: Set<Process>;
  readonly threads: Map<number, Thread>;
  nextThreadId: number;
  killed: boolean;
  created: boolean;
  readonly delivered: Set<ProcessSignal>;
  readonly outputDecoders: Map<string, TextDecoder>;
  /** A launched child's stdio, once wired: its launcher's endpoint ended, or it ended itself. */
  stdio?: { orphaned(): void; ended(): void };
  state?: ExitState;
  readonly exited: Promise<ExitState>;
  settle(state: ExitState): void;
  started: boolean;
}

interface Thread {
  readonly id: number;
  readonly threadId: number;
  readonly proc: Process;
  readonly endpoint: Endpoint;
  readonly parent: Endpoint;
  readonly request: HostRunRequest;
  readonly prepared: PreparedRun;
  readonly counts: SharedArrayBuffer;
  terminated: boolean;
  code?: number;
  readonly exited: Promise<number>;
  settle(code: number): void;
}

interface RealmRequest {
  readonly target: string;
  readonly argv?: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly workerData?: unknown;
  readonly stdout?: boolean;
  readonly stderr?: boolean;
  readonly output?: "parent" | "page";
}

function errno(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isWorkerExit(error: unknown): error is Error & { code: number } {
  const candidate = error as { name?: unknown; code?: unknown } | undefined;
  return candidate?.name === "WorkerExitError" && typeof candidate.code === "number";
}

function exitError(error: unknown): ExitError {
  const candidate = error as { code?: unknown; message?: unknown; metadata?: unknown } | undefined;
  return {
    code: typeof candidate?.code === "string" ? candidate.code : "ERR_BROWSER_NODE_RUNTIME",
    message: String(candidate?.message ?? error),
    ...(candidate?.metadata === undefined ? {} : { metadata: candidate.metadata }),
  };
}

function delay(ms: number) {
  let timer: ReturnType<typeof setTimeout>;
  const promise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

async function pump(
  stream: ReadableStream<Uint8Array>,
  onBytes: (bytes: Uint8Array<ArrayBuffer>) => void | Promise<void>,
) {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      if (value.byteLength > 0) await onBytes(value as Uint8Array<ArrayBuffer>);
    }
  } catch {
    // A terminated Worker's streams may error rather than end.
  } finally {
    reader.releaseLock();
  }
}

/** Every start refused because the runtime is stopping (KST_BROWSER_RUNTIME_SUPERVISOR_FAILED is the supervisor's teardown). */
function stoppingError() {
  return errno(
    "EAGAIN",
    "spawn EAGAIN: KST_BROWSER_RUNTIME_SUPERVISOR_FAILED the runtime is stopping",
  );
}

/**
 * node's `shouldUseESMLoader` by the name alone. Any other entry starts in the CommonJS loader,
 * which runs it as an ES module when its package type or syntax says so (guest `requireMain`).
 */
function moduleOf(target: string): Entry["module"] {
  return target.split(/[?#]/u, 1)[0].endsWith(".mjs") ? "esm" : "cjs";
}

function realmTarget(target: string): string {
  if (!target.startsWith("file:")) return target;
  const url = new URL(target);
  return decodeURIComponent(url.pathname) + url.search + url.hash;
}

/** One page-wide process table, used by Node APIs and by embedder launchers alike. */
export function createProcessHost(options: ProcessHostOptions): ProcessHost {
  const pidCounter = createPidCounter();
  const processes = new Map<number, Process>();
  const endpoints = new Map<number, Endpoint>();
  const realms = new Map<number, Thread>();
  const watchers = new Map<number, Set<() => void>>();
  const bindings = new Map<
    string,
    (endpoint: EndpointView, args: unknown) => ChannelAnswer | Promise<ChannelAnswer>
  >();
  const runs = new Set<Promise<unknown>>();
  let nextEndpointId = 1;
  let nextRealmId = 1;
  let root: Process | undefined;
  let stopping = false;
  let stopped: Promise<void> | undefined;

  const report = (event: HostEvent) => {
    try {
      options.onEvent?.(event);
    } catch {
      /* observer only */
    }
  };
  const attempt = (pid: number, fn: () => void) => {
    try {
      fn();
    } catch (error) {
      report({ type: "teardown-error", pid, error: String((error as Error)?.stack ?? error) });
    }
  };
  const track = (promise: Promise<unknown>) => {
    runs.add(promise);
    void promise.then(
      () => runs.delete(promise),
      () => runs.delete(promise),
    );
  };

  function endpointOf(view: EndpointView): Endpoint {
    const endpoint = endpoints.get(view.id);
    if (!endpoint?.live || endpoint.view !== view) throw errno("ESRCH", "the endpoint has ended");
    return endpoint;
  }

  function post(
    view: EndpointView,
    event: unknown,
    transfer: readonly Transferable[] = [],
  ): boolean {
    const endpoint = endpoints.get(view.id);
    return (
      endpoint?.live === true &&
      endpoint.view === view &&
      endpoint.nw.postChannelEvent(EVENT_CHANNEL, event, transfer)
    );
  }

  function closeEndpoint(endpoint: Endpoint) {
    if (!endpoint.live) return;
    const launched = [...endpoint.proc.children].filter(
      (child) => child.launcher === endpoint && child.state === undefined,
    );
    attempt(endpoint.proc.view.pid, () =>
      options.endpointEnding?.(
        endpoint.view,
        launched.map((child) => child.view),
      ),
    );
    endpoint.live = false;
    endpoints.delete(endpoint.view.id);
    for (const unbind of endpoint.unbind.values()) attempt(endpoint.view.pid, unbind);
    endpoint.unbind.clear();
    for (const live of endpoints.values())
      attempt(endpoint.view.pid, () => {
        post(live.view, { t: "peer-gone", endpoint: endpoint.view.id });
      });
    const listeners = watchers.get(endpoint.view.id);
    watchers.delete(endpoint.view.id);
    for (const listener of listeners ?? []) attempt(endpoint.view.pid, listener);
    // A child's process outlives the endpoint that launched it (the embedder closes its launch
    // rings in `endpointEnding`); its stdio to that endpoint does not.
    for (const child of launched) attempt(child.view.pid, () => child.stdio?.orphaned());
  }

  function bind(
    endpoint: Endpoint,
    name: string,
    handler: (endpoint: EndpointView, args: unknown) => ChannelAnswer | Promise<ChannelAnswer>,
  ) {
    endpoint.unbind.get(name)?.();
    endpoint.unbind.set(
      name,
      endpoint.nw.registerChannelRequest(name, (args) => handler(endpoint.view, args)),
    );
  }

  function openEndpoint(proc: Process, kind: EndpointView["kind"], nw: HostNodeGuest): Endpoint {
    const id = nextEndpointId++;
    const endpoint: Endpoint = {
      view: Object.freeze({
        id,
        pid: proc.view.pid,
        kind,
        process: proc.view,
        get live() {
          return endpoint.live;
        },
      }),
      proc,
      nw,
      live: true,
      unbind: new Map(),
    };
    endpoints.set(id, endpoint);
    for (const [name, handler] of bindings) bind(endpoint, name, handler);
    bind(endpoint, "browser-node:spawn", (view, args) =>
      spawnRealm(endpointOf(view), args as RealmRequest),
    );
    bind(endpoint, "browser-node:launch", (view, args) => launchRequest(view, launchArgs(args)));
    bind(endpoint, "browser-node:signal", (_view, args) => {
      const { pid, signal: name } = (args ?? {}) as { pid?: unknown; signal?: unknown };
      if (!Number.isInteger(pid)) throw errno("EINVAL", "signal pid must be an integer");
      return { value: signal(pid as number, name as string) };
    });
    bind(endpoint, "browser-node:terminate", async (view, args) => {
      const parent = endpointOf(view);
      const id = (args as { id: number }).id;
      const realm = realms.get(id);
      if (!realm || realm.proc !== parent.proc) throw errno("ESRCH", `realm ${id} has ended`);
      terminateThread(realm);
      return { value: await realm.exited };
    });
    return endpoint;
  }

  function prepare(request: HostRunRequest, parent?: Endpoint): PreparedRun {
    // The one stopping check for every start: a launch, a root and a thread.
    if (stopping) throw stoppingError();
    if (parent && !parent.live) throw errno("ESRCH", "the parent endpoint has ended");
    return (
      options.prepareRun?.(request, parent?.view) ?? {
        target: request.target,
        module: request.module,
        data: request.data,
      }
    );
  }

  function newProcess(
    request: HostRunRequest,
    parent?: Endpoint,
    suppliedPid?: number,
    suppliedStartTime?: string,
  ): Process {
    const prepared = prepare(request, parent);
    const pid = suppliedPid ?? allocatePid(pidCounter);
    const startTime = suppliedStartTime ?? createStartTime();
    if (!Number.isInteger(pid) || pid < 1 || processes.has(pid))
      throw errno("EINVAL", `pid ${pid} is invalid or in use`);
    let settle!: (state: ExitState) => void;
    const exited = new Promise<ExitState>((resolve) => {
      settle = resolve;
    });
    const proc: Process = {
      view: Object.freeze({
        pid,
        ppid: parent?.proc.view.pid ?? 0,
        startTime,
        argv: Object.freeze([...request.argv]),
        cwd: request.cwd,
        data: prepared.data,
        get threads() {
          return Object.freeze([...proc.threads.keys()]);
        },
      }),
      request,
      prepared,
      launcher: parent,
      children: new Set(),
      threads: new Map(),
      nextThreadId: 1,
      killed: false,
      created: false,
      delivered: new Set(),
      outputDecoders: new Map(),
      exited,
      settle,
      started: false,
    };
    processes.set(pid, proc);
    parent?.proc.children.add(proc);
    track(exited);
    const launcher =
      parent?.view.kind === "thread"
        ? [...parent.proc.threads.values()].find((thread) => thread.endpoint === parent)?.threadId
        : undefined;
    report({
      type: "process-launch",
      pid,
      ppid: proc.view.ppid,
      argv: proc.view.argv,
      ...(launcher === undefined ? {} : { workerId: launcher }),
    });
    return proc;
  }

  /** A process's Worker, ready to run: the start a root, a page launch and a Worker launch share. */
  async function createWorker(proc: Process) {
    // Stored before the first await, so stop and signals also own a Worker still in ctl.init.
    const nw = options.createNodeGuest(proc.request.cwd, `pid=${proc.view.pid}`);
    const endpoint = openEndpoint(proc, "process", nw);
    proc.endpoint = endpoint;
    if (proc.killed) nw.terminate();
    await nw.ready;
    proc.created = true;
    if (endpoint.live)
      attempt(proc.view.pid, () => options.endpointReady?.(endpoint.view, undefined));
    return nw;
  }

  function exitStateOf(proc: Process, error: unknown): ExitState {
    if ((error as { code?: unknown })?.code === "ERR_BROWSER_NODE_FD_FLUSH")
      return { code: null, signal: null, error: exitError(error) };
    if (isWorkerExit(error)) {
      for (const name of proc.delivered)
        if (error.code === 128 + SIGNAL_NUMBERS[name]) return { code: null, signal: name };
      return { code: error.code, signal: null };
    }
    if (proc.killed) return { code: null, signal: "SIGKILL" };
    return { code: null, signal: null, error: exitError(error) };
  }

  function finishProcess(proc: Process, state: ExitState) {
    if (proc.state !== undefined) return;
    proc.state = state;
    const { pid } = proc.view;
    processes.delete(pid);
    proc.launcher?.proc.children.delete(proc);
    attempt(pid, () => proc.endpoint?.nw.terminate());
    attempt(pid, () =>
      options.processEnding?.(
        proc.view,
        [...proc.children].filter((child) => child.state === undefined).map((child) => child.view),
      ),
    );
    for (const thread of proc.threads.values()) attempt(pid, () => terminateThread(thread));
    if (proc.endpoint) closeEndpoint(proc.endpoint);
    attempt(pid, () => proc.stdio?.ended());
    if (proc.launcher)
      attempt(pid, () => {
        post(proc.launcher!.view, { t: "exit", pid, ...state });
      });
    report({ type: "process-exit", pid, ...state });
    proc.settle(state);
  }

  function runOptions(proc: Process, endpoint: Endpoint, prepared = proc.prepared): RunOptions {
    return {
      argv: [...proc.request.argv],
      env: { ...proc.request.env },
      runtime: {
        identity: {
          pid: proc.view.pid,
          ppid: proc.view.ppid,
          startTime: proc.view.startTime,
          endpointId: endpoint.view.id,
          kind: endpoint.view.kind,
          pidCounter,
        },
        data: prepared.data,
      },
      initializer: prepared.initializer,
    };
  }

  function execute(nw: HostNodeGuest, prepared: PreparedRun, run: RunOptions) {
    return prepared.module === "esm"
      ? nw.import(prepared.target, run)
      : nw.require(prepared.target, run);
  }

  function startProcess(proc: Process) {
    if (proc.started || proc.state !== undefined) return;
    proc.started = true;
    void (async () => {
      let state: ExitState;
      try {
        state = {
          code: await execute(proc.endpoint!.nw, proc.prepared, runOptions(proc, proc.endpoint!)),
          signal: null,
        };
      } catch (error) {
        state = exitStateOf(proc, error);
      }
      finishProcess(proc, state);
    })();
  }

  function deliver(proc: Process, name: ProcessSignal) {
    if (name === "SIGKILL") {
      proc.killed = true;
      attempt(proc.view.pid, () => proc.endpoint?.nw.terminate());
    } else {
      proc.delivered.add(name);
      if (proc.endpoint) post(proc.endpoint.view, { t: "signal", signal: name });
    }
  }

  function signal(pid: number, raw: string | number): boolean {
    const name = deliverableSignal(raw);
    if (name === undefined)
      throw errno(
        "EINVAL",
        `kill EINVAL: KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE browser runtime cannot deliver ${String(raw)}`,
      );
    const proc = processes.get(pid);
    if (!proc || proc.state !== undefined) return false;
    if (name !== 0) deliver(proc, name);
    return true;
  }

  function output(
    proc: Process,
    stream: "stdout" | "stderr",
    bytes: Uint8Array,
    workerId?: number,
    final = false,
  ) {
    const key = `${workerId ?? "process"}:${stream}`;
    let decoder = proc.outputDecoders.get(key);
    if (!decoder) proc.outputDecoders.set(key, (decoder = new TextDecoder()));
    const text = decoder.decode(bytes, { stream: !final });
    if (final) proc.outputDecoders.delete(key);
    if (text)
      report({
        type: "output",
        pid: proc.view.pid,
        stream,
        text,
        ...(workerId === undefined ? {} : { workerId }),
      });
  }

  /**
   * A launched child's stdio, as its launcher asked. A `"pipe"` is a page stream pumped to or from
   * the child's console and transferred to the launcher; `"inherit"` output goes into the
   * launcher's own stdout or stderr; `"ignore"` output becomes page `output` events. Once the
   * launcher's endpoint ends while the child runs on, the child's stdin ends and its piped or
   * inherited output is dropped and counted, reported when the child ends.
   */
  function launchStdio(
    proc: Process,
    launcher: Endpoint,
    modes: Pick<LaunchRequest, "stdin" | "stdout" | "stderr">,
    transfer: Transferable[],
  ) {
    const value: { stdin?: WritableStream; stdout?: ReadableStream; stderr?: ReadableStream } = {};
    const streams = proc.endpoint!.nw.console;
    let orphaned = false;
    let dropped = 0;
    const cut: (() => void)[] = [];
    if (modes.stdin === "pipe") {
      const pipe = new TransformStream<Uint8Array, Uint8Array>();
      const ended = new AbortController();
      value.stdin = pipe.writable;
      transfer.push(pipe.writable);
      // The launcher's end of stdin closing ends the child's; so does the launcher going away.
      void pipe.readable
        .pipeTo(streams.stdin, { signal: ended.signal, preventAbort: true })
        .catch(() => streams.stdin.close())
        .catch(() => {});
      cut.push(() => ended.abort());
    } else void streams.stdin.close().catch(() => {});
    const pumps = (["stdout", "stderr"] as const).map((name) => {
      const mode = modes[name];
      if (mode === "ignore")
        return pump(streams[name], (bytes) => output(proc, name, bytes)).then(() =>
          output(proc, name, new Uint8Array(), undefined, true),
        );
      if (mode === "inherit")
        return pump(streams[name], (bytes) => {
          if (orphaned || !launcher.live) dropped += bytes.byteLength;
          else launcher.nw.console.writeStdio(name === "stdout" ? 1 : 2, bytes);
        });
      const pipe = new TransformStream<Uint8Array, Uint8Array>();
      const writer = pipe.writable.getWriter();
      value[name] = pipe.readable;
      transfer.push(pipe.readable);
      cut.push(() => void writer.abort().catch(() => {}));
      return pump(streams[name], async (bytes) => {
        if (orphaned) dropped += bytes.byteLength;
        else
          await writer.write(bytes).catch(() => {
            dropped += bytes.byteLength;
          });
      }).then(() => writer.close().catch(() => {}));
    });
    proc.stdio = {
      orphaned() {
        orphaned = true;
        for (const action of cut) action();
      },
      ended() {
        void Promise.all(pumps).then(() => {
          if (dropped > 0)
            report({
              type: "output",
              pid: proc.view.pid,
              stream: "stderr",
              text: `[browser runtime] ${dropped} bytes of output had no reader and were dropped\n`,
            });
        });
      },
    };
    return value;
  }

  function launchRun(options: LaunchOptions): HostRunRequest {
    const target = options.argv[1];
    if (typeof target !== "string" || typeof options.cwd !== "string")
      throw errno("EINVAL", "launch arguments are malformed");
    return {
      kind: "launch",
      target,
      module: moduleOf(target),
      argv: options.argv,
      env: options.env ?? {},
      cwd: options.cwd,
      data: options.data,
    };
  }

  async function launchPage(options: LaunchOptions, isRoot: boolean): Promise<ProcessHandle> {
    if (isRoot ? root !== undefined : root === undefined)
      throw errno(
        "ERR_BROWSER_NODE_LAUNCH",
        isRoot ? "the root process was launched" : "the root process is not running",
      );
    const proc = newProcess(launchRun(options), undefined, undefined, options.startTime);
    if (isRoot) root = proc;
    try {
      const nw = await createWorker(proc);
      const handle = Object.freeze({
        pid: proc.view.pid,
        startTime: proc.view.startTime,
        stdin: nw.console.stdin,
        stdout: nw.console.stdout,
        stderr: nw.console.stderr,
        exited: proc.exited,
      });
      startProcess(proc);
      return handle;
    } catch (error) {
      finishProcess(proc, exitStateOf(proc, error));
      throw error;
    }
  }

  function launchArgs(args: unknown): LaunchRequest {
    const request = (args ?? {}) as Partial<Record<keyof LaunchRequest, unknown>>;
    const strings = (value: unknown): boolean =>
      Array.isArray(value) && value.every((entry) => typeof entry === "string");
    if (
      !Number.isInteger(request.pid) ||
      typeof request.startTime !== "string" ||
      !strings(request.argv) ||
      (request.argv as string[]).length < 2 ||
      typeof request.env !== "object" ||
      request.env === null ||
      !strings(Object.values(request.env)) ||
      typeof request.cwd !== "string" ||
      !STDIO.every((name) => ["pipe", "inherit", "ignore"].includes(request[name] as string))
    )
      throw errno("EINVAL", "launch arguments are malformed");
    return request as LaunchRequest;
  }

  async function launchRequest(view: EndpointView, request: LaunchRequest): Promise<ChannelAnswer> {
    const parent = endpointOf(view);
    const proc = newProcess(launchRun(request), parent, request.pid, request.startTime);
    try {
      await createWorker(proc);
      // The launcher may have ended while the Worker booted: its stdio could never be wired.
      if (!parent.live) throw errno("ESRCH", "the launcher ended while its child started");
      const transfer: Transferable[] = [];
      const value = launchStdio(proc, parent, request, transfer);
      return {
        value,
        transfer,
        afterReply(posted) {
          if (posted) startProcess(proc);
          else {
            deliver(proc, "SIGKILL");
            finishProcess(
              proc,
              exitStateOf(
                proc,
                errno("ERR_BROWSER_NODE_LAUNCH", "launch reply could not be posted"),
              ),
            );
          }
        },
      };
    } catch (error) {
      return { error, afterReply: () => finishProcess(proc, exitStateOf(proc, error)) };
    }
  }

  function terminateThread(thread: Thread) {
    thread.terminated = true;
    attempt(thread.proc.view.pid, () => thread.endpoint.nw.terminate());
  }

  async function finishThread(
    thread: Thread,
    code: number,
    drains: readonly Promise<void>[],
    stderrTail: () => string,
    error?: unknown,
  ) {
    if (thread.code !== undefined) return;
    thread.code = code;
    const { proc, endpoint, parent, id } = thread;
    proc.threads.delete(thread.threadId);
    attempt(proc.view.pid, () => endpoint.nw.terminate());
    closeEndpoint(endpoint);
    const grace = delay(DRAIN_GRACE_MS);
    await Promise.race([Promise.all(drains), grace.promise]);
    grace.cancel();
    if (error !== undefined)
      post(parent.view, {
        t: "realm",
        id,
        type: "error",
        ...exitError(error),
        stack: (error as Error)?.stack,
      });
    post(parent.view, { t: "realm", id, type: "exit", code, stderrTail: stderrTail() });
    report({ type: "worker-exit", pid: proc.view.pid, workerId: thread.threadId, code });
    realms.delete(id);
    thread.settle(code);
  }

  function realmOutput(
    parent: Endpoint,
    proc: Process,
    id: number,
    threadId: number | undefined,
    nw: HostNodeGuest,
    request: RealmRequest,
  ) {
    let stderrTail = "";
    const stderrDecoder = new TextDecoder();
    const drains = (["stdout", "stderr"] as const).map((stream) =>
      pump(nw.console[stream], (bytes) => {
        if (stream === "stderr")
          stderrTail = (stderrTail + stderrDecoder.decode(bytes, { stream: true })).slice(
            -STDERR_TAIL,
          );
        if (request.output === "page") output(proc, stream, bytes, threadId);
        else if (request[stream]) post(parent.view, { t: "realm", id, type: stream, bytes });
        else if (parent.live) parent.nw.console.writeStdio(stream === "stdout" ? 1 : 2, bytes);
      }).then(() => {
        if (stream === "stderr")
          stderrTail = (stderrTail + stderrDecoder.decode()).slice(-STDERR_TAIL);
        if (request.output === "page") output(proc, stream, new Uint8Array(), threadId, true);
      }),
    );
    void nw.console.stdin.close().catch(() => {});
    return { drains, stderrTail: () => stderrTail };
  }

  async function spawnRealm(parent: Endpoint, args: RealmRequest): Promise<ChannelAnswer> {
    const target = realmTarget(args.target);
    const request: HostRunRequest = {
      kind: "thread",
      target,
      module: moduleOf(target),
      argv: [parent.proc.request.argv[0], target, ...(args.argv ?? [])],
      env: args.env,
      cwd: parent.proc.request.cwd,
      output: args.output ?? "parent",
    };
    // Admission owns the allocation boundary, including ports and thread identity.
    const prepared = prepare(request, parent);
    const id = nextRealmId++;
    const pair = new MessageChannel();
    const counts = createLinkCounts();
    const proc = parent.proc;
    let thread: Thread | undefined;
    let nw: HostNodeGuest | undefined;
    try {
      // Taken first, so a guest that fails to open never leaves its tag to the next thread.
      const threadId = proc.nextThreadId++;
      nw = options.createNodeGuest(request.cwd, `pid=${proc.view.pid}.t${threadId}`);
      const endpoint = openEndpoint(proc, "thread", nw);
      let settle!: (code: number) => void;
      const exited = new Promise<number>((resolve) => {
        settle = resolve;
      });
      thread = {
        id,
        threadId,
        proc,
        endpoint,
        parent,
        request,
        prepared,
        counts,
        terminated: false,
        exited,
        settle,
      };
      proc.threads.set(thread.threadId, thread);
      realms.set(id, thread);
      track(exited);
      await nw.openChannelWith(PARENT_PORT_CHANNEL, pair.port2);
      if (stopping) throw stoppingError();
      if (proc.state !== undefined || !parent.live)
        throw errno("ESRCH", "the parent ended while starting a realm");
      const running = thread;
      const result = realmOutput(parent, proc, id, running.threadId, nw, args);
      return {
        value: {
          id,
          pid: proc.view.pid,
          threadId: running.threadId,
          port: pair.port1,
          counts,
        },
        transfer: [pair.port1],
        afterReply(posted) {
          if (!posted) {
            pair.port1.close();
            terminateThread(running);
            void finishThread(running, 1, result.drains, result.stderrTail);
            return;
          }
          report({
            type: "worker-spawn",
            pid: proc.view.pid,
            workerId: running.threadId,
            entry: target,
          });
          attempt(proc.view.pid, () => options.endpointReady?.(endpoint.view, running.threadId));
          void (async () => {
            let code = 0;
            let error: unknown;
            try {
              code = await execute(nw!, running.prepared, {
                ...runOptions(proc, endpoint, running.prepared),
                argv: [...request.argv],
                env: { ...request.env },
                thread: {
                  threadId: running.threadId,
                  workerData: args.workerData,
                  portChannel: PARENT_PORT_CHANNEL,
                  counts,
                  peer: parent.view.id,
                },
              });
            } catch (caught) {
              if (isWorkerExit(caught)) code = caught.code;
              else {
                code = 1;
                // A requested termination produces exit, not a program error. Failed
                // descriptor flush still reports data loss ahead of that termination.
                if (
                  !running.terminated ||
                  (caught as { code?: unknown })?.code === "ERR_BROWSER_NODE_FD_FLUSH"
                )
                  error = caught;
              }
            }
            await finishThread(
              running,
              running.terminated ? 1 : code,
              result.drains,
              result.stderrTail,
              error,
            );
          })();
        },
      };
    } catch (error) {
      return {
        error,
        afterReply() {
          pair.port1.close();
          pair.port2.close();
          nw?.terminate();
          if (thread) {
            thread.proc.threads.delete(thread.threadId);
            closeEndpoint(thread.endpoint);
            realms.delete(id);
            thread.settle(1);
          }
        },
      };
    }
  }

  function stopWorkers(graceMs = 10_000): Promise<void> {
    if (stopped) return stopped;
    stopping = true;
    stopped = (async () => {
      if (root?.created && root.state === undefined) {
        deliver(root, "SIGTERM");
        const grace = delay(graceMs);
        await Promise.race([root.exited, grace.promise]);
        grace.cancel();
      }
      for (const proc of processes.values()) {
        for (const thread of proc.threads.values()) terminateThread(thread);
        deliver(proc, "SIGKILL");
      }
      await Promise.all([...runs]);
      for (const endpoint of [...endpoints.values()]) closeEndpoint(endpoint);
      realms.clear();
    })();
    return stopped;
  }

  return Object.freeze({
    pidCounter,
    launchRoot: (request: LaunchOptions) => launchPage(request, true),
    launch: (request: LaunchOptions) => launchPage(request, false),
    signal,
    stopWorkers,
    post,
    bindRequest(
      name: string,
      handler: (endpoint: EndpointView, args: unknown) => ChannelAnswer | Promise<ChannelAnswer>,
    ) {
      bindings.set(name, handler);
      for (const endpoint of endpoints.values()) bind(endpoint, name, handler);
      return () => {
        if (bindings.get(name) !== handler) return;
        bindings.delete(name);
        for (const endpoint of endpoints.values()) {
          endpoint.unbind.get(name)?.();
          endpoint.unbind.delete(name);
        }
      };
    },
    watchEndpoint(id: number, onGone: () => void) {
      if (!endpoints.has(id)) {
        let active = true;
        queueMicrotask(() => {
          if (active) onGone();
        });
        return () => {
          active = false;
        };
      }
      let listeners = watchers.get(id);
      if (!listeners) watchers.set(id, (listeners = new Set()));
      const listener = () => onGone();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) watchers.delete(id);
      };
    },
    processes: () => [...processes.values()].map((proc) => proc.view),
    registries: () => Object.freeze({ processes: processes.size, endpoints: endpoints.size }),
  });
}

/*
 * The bases come from ./fs/lazy-base, not from `events`/`stream` directly, and that is not
 * stylistic: this module is reachable from the node builtin barrel, which sits inside a
 * module-init cycle, so `class X extends EventEmitter` read at definition time gets
 * `undefined.EventEmitter` and the whole worker fails to start with no error anywhere useful.
 * It cost an afternoon once already — see the header of ./fs/lazy-base.ts.
 *
 * A child is a process the page's process host starts on `browser-node:launch`, the one launch
 * every Worker uses (Karst's ProcessLauncher included). This side allocates the pid from the
 * shared counter, so `child.pid` is set when `spawn()` returns; piped stdio arrives as web streams
 * transferred with the reply, and the end as an `exit` event on `browser-node:runtime`.
 */
import { EmitterBase, ReadableBase, WritableBase } from "./fs/lazy-base";
import { request as channelRequest, on as channelOn } from "../channels";
import * as keepalive from "../keepalive";
import { platformPrimordials as platform } from "../platform-primordials";
import { nodePrimordials as nodeP } from "../node-primordials";
import { layerRefusal } from "../layer-refusal";
import { runtimeModule } from "../runtime";
import nodeProcess, { deliverCallback, snapshotEnv } from "./process";
import { unavailableMember } from "./unavailable-builtin";
import { allocatePid, createStartTime, deliverableSignal } from "../../shared/shared.js";
import type { ExitEvent, ExitError } from "../../shared/types";

declare const Buffer: any;

/** What one descriptor is wired to. Descriptors 0-2 are the parent's own stdio, as "inherit". */
type Stdio = "pipe" | "inherit" | "ignore" | number;
type StdioMode = "pipe" | "inherit" | "ignore";

interface Options {
  cwd?: string;
  env?: Record<string, string | number | boolean | undefined>;
  stdio?: Stdio | (Stdio | null | undefined)[];
  shell?: boolean | string;
  timeout?: number;
  signal?: AbortSignal;
  detached?: boolean;
}

/** What Karst's ProcessLauncher adds to a launch (`browser-node/runtime`'s `spawn`). */
export interface LaunchExtension {
  /** The embedder's launch data (`prepareRun`): the launch rings. */
  readonly data?: unknown;
}

interface LaunchReply {
  readonly stdin?: WritableStream<Uint8Array>;
  readonly stdout?: ReadableStream<Uint8Array>;
  readonly stderr?: ReadableStream<Uint8Array>;
}

/**
 * KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE on use for what the runtime cannot honor: no shell ships in the image, no timer or
 * signal ends a child, nothing detaches, a descriptor of this process other than 0-2 has no
 * meaning in the child's Worker, and the child has no descriptor beyond 2 (no `ipc` channel).
 */
function checkOptions(options: Options, triple: readonly (Stdio | null | undefined)[]): void {
  for (const [name, value] of [
    ["shell", options.shell],
    ["timeout", options.timeout],
    ["signal", options.signal],
    ["detached", options.detached],
  ] as const) {
    if (value) throw layerRefusal("spawn-option-unavailable", `child_process.spawn ${name}`);
  }
  for (const one of triple) {
    if (typeof one === "number" && !isStdioFd(one))
      throw layerRefusal("spawn-option-unavailable", `child_process.spawn stdio fd ${one}`);
    // `ipc` and anything else a caller's types did not rule out.
    const word: unknown = one;
    if (typeof word === "string" && word !== "pipe" && word !== "inherit" && word !== "ignore")
      throw layerRefusal("spawn-option-unavailable", `child_process.spawn stdio ${word}`);
  }
  const extra = nodeP.ArrayIsArray(options.stdio)
    ? nodeP.ArrayPrototypeSlice(options.stdio, 3)
    : [];
  for (const [index, one] of extra.entries()) {
    if (one !== undefined && one !== null && one !== "ignore")
      throw layerRefusal("spawn-option-unavailable", `child_process.spawn stdio[${index + 3}]`);
  }
}

/** node lets `stdio` be one word for all three. */
function stdioTriple(stdio: Options["stdio"]): (Stdio | null | undefined)[] {
  if (nodeP.ArrayIsArray(stdio)) return nodeP.ArrayPrototypeSlice(stdio, 0, 3);
  if (typeof stdio === "string") return [stdio, stdio, stdio];
  return ["pipe", "pipe", "pipe"];
}

/** 0, 1 and 2 are the parent's own stdio; handing those over is what node calls "inherit". */
function isStdioFd(one: Stdio | null | undefined): boolean {
  return typeof one === "number" && one >= 0 && one <= 2;
}

/** The mode the page sees: descriptors 0-2 are "inherit"; null or undefined is "pipe". */
function modeOf(one: Stdio | null | undefined): StdioMode {
  return typeof one === "number" ? "inherit" : (one ?? "pipe");
}

/** The runtime runs `node` (or this process's own `argv[0]`) with an absolute script path. */
function runnable(file: string, args: readonly string[]): boolean {
  return (
    (file === "node" || file === nodeProcess.argv[0] || file === nodeProcess.execPath) &&
    typeof args[0] === "string" &&
    args[0].startsWith("/")
  );
}

/** Node's env handling: undefined drops the variable, anything else becomes its string. */
function environment(env: Options["env"]): Record<string, string> {
  if (env === undefined) return snapshotEnv();
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env))
    if (value !== undefined) out[name] = String(value);
  return out;
}

function errnoError(code: string, errno: number, syscall: string, message: string): Error {
  return nodeP.ObjectAssign(new platform.Error(message), { code, errno, syscall });
}

/** The coded failure the page reported for a child (its exit `error`). */
function exitFailure(error: ExitError): Error {
  return nodeP.ObjectAssign(new platform.Error(error.message), {
    code: error.code,
    ...(error.metadata === undefined ? {} : { metadata: error.metadata }),
    ...(error.metadata as object | undefined),
  });
}

function toBytes(v: string | Uint8Array): Uint8Array {
  return typeof v === "string" ? Buffer.from(v, "utf8") : v;
}

/** Node's Readable over a web stream that arrives with the launch reply; ends if none does. */
function readableFrom(source: Promise<ReadableStream<Uint8Array> | undefined>): any {
  const reader = platform.promiseThen(source, (stream) => stream?.getReader());
  return new ReadableBase({
    read(this: any) {
      void platform
        .promiseThen(
          reader,
          async (current: ReadableStreamDefaultReader<Uint8Array> | undefined) => {
            for (;;) {
              const next = await current?.read();
              if (next === undefined || next.done) {
                this.push(null);
                return;
              }
              if (next.value.byteLength === 0) continue;
              // The chunk is this realm's own copy, made by the transfer: wrapped, not copied.
              this.push(
                Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength),
              );
              return;
            }
          },
        )
        .catch((error: Error) => this.destroy(error));
    },
    destroy(error: Error | null, callback: (error: Error | null) => void) {
      void platform
        .promiseThen(reader, (current) => current?.cancel(error ?? undefined))
        .catch(() => {});
      callback(error);
    },
  });
}

/** Node's Writable over the child's stdin, which arrives with the launch reply; EPIPE if none. */
function writableFrom(sink: Promise<WritableStream<Uint8Array> | undefined>): any {
  const writer = platform.promiseThen(sink, (stream) => stream?.getWriter());
  // The last write's outcome. Earlier failures reject the next `ready`; this one `final` reports.
  let lastWrite: Promise<void> = Promise.resolve();
  const epipe = () => errnoError("EPIPE", -32, "write", "write EPIPE");
  return new WritableBase({
    write(chunk: Uint8Array | string, _encoding: unknown, callback: (error?: Error) => void) {
      void platform
        .promiseThen(
          writer,
          async (current: WritableStreamDefaultWriter<Uint8Array> | undefined) => {
            if (current === undefined) throw epipe();
            await current.ready;
            lastWrite = current.write(new Uint8Array(toBytes(chunk)));
            lastWrite.catch(() => {});
          },
        )
        .then(
          () => callback(),
          (error: Error) => callback(error),
        );
    },
    final(callback: (error?: Error) => void) {
      void platform
        .promiseThen(writer, async (current) => {
          await lastWrite;
          await current?.close();
        })
        .then(
          () => callback(),
          (error: Error) => callback(error),
        );
    },
    destroy(error: Error | null, callback: (error: Error | null) => void) {
      void platform
        .promiseThen(writer, (current) => current?.abort(error ?? undefined))
        .catch(() => {});
      callback(error);
    },
  });
}

// ------------------------------------------------------------------ the child

export class ChildProcess extends EmitterBase {
  pid: number | undefined;
  exitCode: number | null = null;
  signalCode: string | null = null;
  killed = false;
  stdin: any = null;
  stdout: any = null;
  stderr: any = null;
  readonly stdio: any[] = [null, null, null];
  /** @internal The start time the page records for this child. */
  readonly startTime: string | undefined;

  #file: string;
  #running = false;
  #exited = false;
  #closed = false;
  /** `exit` plus each piped output stream: `close` follows once all of them ended. */
  #closesNeeded = 1;
  #release: (() => void) | null = null;
  #unsubscribe: (() => void) | undefined;

  constructor(file: string, args: string[], opts: Options, extension: LaunchExtension = {}) {
    super();
    const triple = stdioTriple(opts.stdio);
    checkOptions(opts, triple);
    this.#file = file;
    const modes = [modeOf(triple[0]), modeOf(triple[1]), modeOf(triple[2])];

    let deliver!: (reply: LaunchReply | undefined) => void;
    const reply = new Promise<LaunchReply | undefined>((resolve) => {
      deliver = resolve;
    });
    if (modes[0] === "pipe") this.stdin = writableFrom(reply.then((value) => value?.stdin));
    if (modes[1] === "pipe") this.stdout = readableFrom(reply.then((value) => value?.stdout));
    if (modes[2] === "pipe") this.stderr = readableFrom(reply.then((value) => value?.stderr));
    this.stdio[0] = this.stdin;
    this.stdio[1] = this.stdout;
    this.stdio[2] = this.stderr;
    for (const stream of [this.stdout, this.stderr]) {
      if (stream === null) continue;
      this.#closesNeeded += 1;
      stream.on("close", () => this.#closeOne());
    }

    // As node for a program it cannot find: no throw, `error` ENOENT, then `close`.
    const runtime = runtimeModule.context();
    if (!runnable(file, args) || runtime === undefined) {
      deliver(undefined);
      const error =
        runtime === undefined
          ? errnoError("ENOSYS", -38, "spawn", `spawn ${file} ENOSYS: no process host`)
          : errnoError(
              "ENOENT",
              -2,
              `spawn ${file}`,
              `spawn ${file} ENOENT: KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE browser runtime runs only node with an absolute script path`,
            );
      queueMicrotask(() => deliverCallback(() => this.#failed(error, -2)));
      return;
    }

    const pid = allocatePid(runtime.identity.pidCounter);
    this.pid = pid;
    this.startTime = createStartTime();
    this.#running = true;
    this.#release = keepalive.refOperation();
    this.#unsubscribe = channelOn("browser-node:runtime", (value) => {
      const event = value as ExitEvent;
      // Delivered as node delivers a child's events: a listener's throw is this process's
      // uncaught exception, not an error reply to the page's event.
      if (event?.t === "exit" && event.pid === pid) deliverCallback(() => this.#onExit(event));
    });
    void platform.promiseThen(
      channelRequest<LaunchReply>("browser-node:launch", {
        pid,
        startTime: this.startTime,
        argv: [nodeProcess.argv[0] ?? "node", ...args.map(String)],
        env: environment(opts.env),
        cwd: opts.cwd ?? nodeProcess.cwd(),
        ...(extension.data === undefined ? {} : { data: extension.data }),
        stdin: modes[0],
        stdout: modes[1],
        stderr: modes[2],
      }),
      (value) => {
        deliver(value);
        if (this.#running) deliverCallback(() => this.emit("spawn"));
      },
      (error: Error) => {
        deliver(undefined);
        deliverCallback(() => this.#failed(error, null));
      },
    );
  }

  get spawnfile(): string {
    return this.#file;
  }

  /** The launch was refused: `error`, then `close`, and the child never ran. */
  #failed(error: Error, code: number | null) {
    if (this.#exited) return;
    this.pid = undefined;
    this.#running = false;
    this.#exited = true;
    this.#unsubscribe?.();
    this.exitCode = code;
    try {
      this.emit("error", error);
    } finally {
      for (const stream of this.stdio) stream?.destroy();
      this.#closeOne();
    }
  }

  /**
   * The page reported the end. A coded failure (`error`, for example a filesystem flush that lost
   * data) is emitted as `error` first, so a caller cannot read the end as a plain exit. `close`
   * waits for each piped output to end: output the child wrote is never cut by its exit.
   */
  #onExit(event: ExitEvent) {
    if (!this.#running) return;
    this.#running = false;
    this.#exited = true;
    this.#unsubscribe?.();
    this.exitCode = event.code;
    this.signalCode = event.signal;
    // As node: stdin is destroyed before the `exit` listeners run.
    this.stdin?.destroy();
    // A listener that throws is the caller's uncaught exception; the end is recorded regardless,
    // so `close` still follows and the keepalive is released.
    try {
      if (event.error !== undefined) this.emit("error", exitFailure(event.error));
    } finally {
      try {
        this.emit("exit", event.code, event.signal);
      } finally {
        // As node's flushStdio: an output nobody reads is resumed, so it ends and `close` follows.
        for (const stream of [this.stdout, this.stderr])
          if (stream !== null && !stream.destroyed && !stream._readableState?.readableListening)
            stream.resume();
        this.#closeOne();
      }
    }
  }

  /** One of `exit` and the piped outputs ended; the last one emits `close`. */
  #closeOne() {
    if (--this.#closesNeeded > 0) return;
    this.#closed = true;
    this.#release?.();
    this.#release = null;
    queueMicrotask(() => deliverCallback(() => this.emit("close", this.exitCode, this.signalCode)));
  }

  kill(signal: string | number = "SIGTERM"): boolean {
    const name = deliverableSignal(signal);
    if (name === undefined)
      throw errnoError(
        "EINVAL",
        -22,
        "kill",
        `kill EINVAL: KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE browser runtime cannot deliver ${String(signal)}`,
      );
    if (!this.#running || this.pid === undefined) return false;
    this.killed = true;
    void platform.promiseCatch(
      channelRequest("browser-node:signal", { pid: this.pid, signal: name }),
      () => {
        // A child that already ended answers through its `exit`.
      },
    );
    return true;
  }

  ref() {
    if (!this.#closed) this.#release ??= keepalive.refOperation();
  }

  unref() {
    this.#release?.();
    this.#release = null;
  }
}

// ------------------------------------------------------------------- the api

export function spawn(file: string, args?: string[] | Options, opts?: Options): ChildProcess {
  const [argv, options] = nodeP.ArrayIsArray(args)
    ? [args, opts ?? {}]
    : [[] as string[], (args as Options) ?? {}];
  return new ChildProcess(file, argv, options);
}

/*
 * `spawn` is the one form a Karst run reaches (Pi starting the MCP proxy). `exec`, `execFile`,
 * the synchronous forms and `fork` with its IPC channel refuse with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE
 * `member-unavailable` (`docs/specs/browser-runtime.md#node-layer`).
 */
const childProcess = {
  ChildProcess,
  exec: unavailableMember("child_process.exec"),
  execFile: unavailableMember("child_process.execFile"),
  execFileSync: unavailableMember("child_process.execFileSync"),
  execSync: unavailableMember("child_process.execSync"),
  fork: unavailableMember("child_process.fork"),
  spawn,
  spawnSync: unavailableMember("child_process.spawnSync"),
};

export default childProcess as unknown as typeof import("node:child_process");

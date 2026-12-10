import { CWD, setCWD } from "../state";
import nodeEvents from "./events";
import { announceExit, ProcessExit, requestExit } from "../exit";
import { wire } from "../port";
import { availableMemory, maxResidentSetKb, memoryUsage, residentSetSize } from "./memory";
import { holder as asyncContextHolder } from "../node-core/internal-binding/async_context_frame";
import {
  postTurn,
  registerTickQueue,
  startLoop,
  stopLoop,
} from "../node-core/internal-binding/timers";
import { ref as keepaliveRef, unref as keepaliveUnref, unrefSetTimeout } from "../keepalive";

const queue: {
  callback: (...args: any[]) => void;
  args: any[];
  frame: any;
}[] = [];
/** Whether pending ticks hold the loop open (one ref for the whole queue). */
let ticksHeld = false;
/** Set once `exit` is emitted: node runs no tick, timer or immediate after it. */
let exiting = false;

/**
 * Run every queued tick, including ticks queued by these, as node's `processTicksAndRejections`
 * does before the microtask queue. Called synchronously at the end of each callback the loop runs
 * (node-core/internal-binding/timers.ts) and after the main module; ticks queued from a microtask
 * run in the loop's next turn, after the microtask queue has drained, as in node.
 */
function runNextTicks(): void {
  // A scope opened by a tick does not run the queue under it.
  callbackDepth++;
  try {
    runQueue();
  } finally {
    callbackDepth--;
  }
  if (ticksHeld) {
    ticksHeld = false;
    keepaliveUnref();
  }
}

function runQueue(): void {
  while (queue.length > 0) {
    const { callback, args, frame } = queue.shift()!;
    // Run each tick under the async context frame that was current when it was
    // scheduled, matching how V8 would preserve continuation data for nextTick.
    const prev = asyncContextHolder.frame;
    asyncContextHolder.frame = frame;
    try {
      callback(...args);
    } catch (e) {
      queueMicrotask(() => {
        throw e;
      });
    } finally {
      asyncContextHolder.frame = prev;
    }
  }
}

/** Callbacks in progress whose end runs the ticks: the depth of node's InternalCallbackScope. */
let callbackDepth = 0;

/**
 * Run `fn` as node's MakeCallback runs a callback: when the outermost one returns, the ticks it
 * queued run before the microtasks it queued. Every place that calls into the program from
 * outside the loop's own turns (an fs completion, socket data, a port message, a child's event)
 * goes through this. A callback that throws leaves its ticks to the next loop turn.
 */
export function callbackScope<T>(fn: () => T): T {
  callbackDepth++;
  let returned = false;
  try {
    const result = fn();
    returned = true;
    return result;
  } finally {
    callbackDepth--;
    if (returned && callbackDepth === 0) runNextTicks();
  }
}

/**
 * `callbackScope` for a callback delivered from inside a promise reaction or a read loop: a throw
 * is reported once as an uncaught exception, as node reports one from a callback, instead of
 * rejecting the promise (an `unhandledRejection`) or failing the caller's own work.
 */
export function deliverCallback(fn: () => void): void {
  try {
    callbackScope(fn);
  } catch (error) {
    queueMicrotask(() => {
      throw error;
    });
  }
}

/** `callback` wrapped in `callbackScope` when it is called later; a call made synchronously, from
 * inside the API call that took it, is left as it is (the caller's own scope runs its ticks). */
export function deferredCallback<A extends unknown[]>(
  callback: (...args: A) => unknown,
): { callback: (...args: A) => void; settle(): void } {
  let synchronous = true;
  return {
    callback: (...args: A) => {
      if (synchronous) callback(...args);
      else deliverCallback(() => callback(...args));
    },
    settle: () => {
      synchronous = false;
    },
  };
}

registerTickQueue({ pending: () => queue.length > 0, run: runNextTicks, scope: callbackScope });

function nextTick(callback: (...args: any[]) => void, ...args: any[]) {
  if (typeof callback !== "function") {
    throw new TypeError("callback must be a function");
  }
  if (exiting) return;

  queue.push({ callback, args, frame: asyncContextHolder.frame });
  if (!ticksHeld) {
    ticksHeld = true;
    keepaliveRef();
  }
  postTurn();
}

const nodeProcess: any = {
  env: { TERM: "xterm-256color" },
  // node reports the platform its POSIX surface follows. The VFS paths, `os.constants` and
  // `path` are Linux's, and a program that branches on "linux" means that surface; "browser" is
  // not a value node can return, so every such branch took its unknown-platform path.
  platform: "linux",
  arch: "wasm",
  pid: 1,
  ppid: 0,
  argv: ["node"],
  argv0: "node",
  // Read by Node's warning printer, `(node:1) ...`.
  release: { name: "node" },
  execPath: "node",
  execArgv: [],
  // Set by a program to pick an exit code without exiting. The `execute` reply
  // carries whatever it holds when the run finishes; see `takeExitCode`.
  exitCode: undefined as number | undefined,
  // Must track node_core: see NODE_{MAJOR,MINOR,PATCH}_VERSION in
  // node_core/src/node_version.h. The leading "v" is part of node's own
  // `process.version` and semver parsers reject the string without it, so a
  // program that gates a feature on the runtime version silently took the
  // wrong branch while these two disagreed.
  version: "v26.13.0",
  versions: {
    node: "26.13.0",
    v8: "14.6.202.34-node.40",
    uv: "1.52.1",
    modules: "147",
  },
  features: {
    require_module: false,
    cached_builtins: true,
    debug: false,
    inspector: false,
    ipv6: true, // false
    tls: false, // TODO
    tls_alpn: false, // TODO
    tls_ocsp: false, // TODO
    tls_sni: false, // TODO
    typescript: false,
    uv: true, // false
    // internal/crypto/util.js gates some WebCrypto algorithms on BoringSSL;
    // `crypto.subtle` is the browser's own, so none are gated here.
    openssl_is_boringssl: false,
  },
  // process is `inject`-ed into upstream node-core, so importing ../console
  // here would form a cycle through builtins/stream's wrapper. console.ts assigns
  // stdin/stdout/stderr in `initConsole`.
  stdin: undefined as any,
  stdout: undefined as any,
  stderr: undefined as any,
  cwd() {
    return CWD;
  },
  chdir(dir: string) {
    // TODO ?
    setCWD(dir);
  },
  nextTick,
  /*
   * This worker is one process with no view of any other. A signal to itself is delivered as
   * node delivers it — the listeners, or node's default of ending the process — and signal 0
   * answers that it is alive. Any other pid is not one this process can see: ESRCH, as node
   * says for a pid that does not exist, rather than `false` reporting a send that never
   * happened.
   */
  kill(pid: number, signal: string | number = "SIGTERM") {
    if (pid !== nodeProcess.pid) {
      throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH", errno: -3, syscall: "kill" });
    }
    if (signal === 0) return true;
    const name = typeof signal === "number" ? SIGNAL_NAMES[signal] : signal;
    if (name === undefined || !(name in SIGNALS)) {
      throw Object.assign(new TypeError(`Unknown signal: ${signal}`), {
        code: "ERR_UNKNOWN_SIGNAL",
      });
    }
    queueMicrotask(() => deliverSignal(name));
    return true;
  },
  exit(code?: number) {
    const status = code ?? nodeProcess.exitCode ?? 0;
    // node emits both before the process goes away, and a surprising amount of
    // code does its only cleanup here: restoring the terminal, flushing state to
    // disk, releasing a lock. `requestExit` throws the ProcessExit sentinel and
    // the host then tears the worker down, so this is the last point at which a
    // listener can run at all.
    //
    // A listener that throws must not keep the process alive — that would turn a
    // clean exit into a hang — so each is isolated.
    //
    // A listener that *blocks* is the case the try/catch cannot touch, and nothing on this
    // thread can: synchronous `fs` is a blocking request, so one bad cleanup parks the
    // worker before `requestExit` below is ever reached and the exit is never reported at
    // all. So the page is told first, while this thread still turns.
    // Only `exit`: node emits `beforeExit` when the loop empties, never on an explicit exit.
    // From inside an `exit` listener node does not emit it again: the process ends with
    // the new code at once.
    if (exiting) requestExit(status);
    announceExit(status);
    nodeProcess.exitCode = status;
    emitExit(status);
    requestExit(nodeProcess.exitCode ?? status);
  },
  /** Some teardown paths reach past a wrapped `exit` to the raw one. */
  reallyExit(code?: number) {
    requestExit(code ?? nodeProcess.exitCode ?? 0);
  },
  hrtime: Object.assign(
    (time?: [number, number]): [number, number] => {
      const now = performance.now() * 1e6;
      const seconds = Math.floor(now / 1e9);
      const nanos = Math.floor(now % 1e9);
      if (time) {
        // A difference, normalized as node's: nanoseconds borrow from seconds.
        let s = seconds - time[0];
        let ns = nanos - time[1];
        if (ns < 0) {
          s -= 1;
          ns += 1e9;
        }
        return [s, ns];
      }
      return [seconds, nanos];
    },
    {
      bigint(): bigint {
        return BigInt(Math.floor(performance.now() * 1e6));
      },
    },
  ),
  uptime() {
    return performance.now() / 1000;
  },
  binding() {
    throw new Error("process.binding is not supported");
  },
  setSourceMapsEnabled() {},

  // ------------------------------------------------------------------ memory
  //
  // Call sites for these are routinely *unguarded* — `memoryUsage()` in particular reads like
  // something that cannot fail — so their absence surfaces as a TypeError in the middle of
  // ordinary work rather than as a missing-feature branch. See ../memory.ts on the numbers.
  memoryUsage: Object.assign(() => memoryUsage(), { rss: () => residentSetSize() }),
  constrainedMemory() {
    return 0;
  },
  availableMemory() {
    return availableMemory();
  },
  cpuUsage() {
    return { user: 0, system: 0 };
  },
  resourceUsage() {
    return {
      userCPUTime: 0,
      systemCPUTime: 0,
      maxRSS: maxResidentSetKb(),
      sharedMemorySize: 0,
      unsharedDataSize: 0,
      unsharedStackSize: 0,
      minorPageFault: 0,
      majorPageFault: 0,
      swappedOut: 0,
      fsRead: 0,
      fsWrite: 0,
      ipcSent: 0,
      ipcReceived: 0,
      signalsCount: 0,
      voluntaryContextSwitches: 0,
      involuntaryContextSwitches: 0,
    };
  },
  umask() {
    return 0o022;
  },

  // ------------------------------------------------------------ misc surface
  /*
   * The uncaught-exception capture hooks, all three inert.
   *
   * Upstream these divert an exception that reached the top of the stack to a callback
   * instead of emitting `uncaughtException`. There is no such top here — a throw leaves
   * through the Worker's own error path — so there is nothing to divert, and reporting
   * "no callback installed" keeps callers on the branch that still works.
   *
   * `add...` is node 25's, and `lib/repl.js:197` calls it while constructing a REPLServer:
   * it is what replaced the old domain-based error routing. Leaving it out is not an option
   * that degrades — the constructor throws and there is no prompt at all. Inert costs the
   * REPL only its handling of an exception thrown *asynchronously*, after the eval that
   * started it returned; a `throw` typed at the prompt is caught by `defaultEval` itself.
   */
  addUncaughtExceptionCaptureCallback() {},
  setUncaughtExceptionCaptureCallback() {},
  hasUncaughtExceptionCaptureCallback() {
    return false;
  },
  // `getBuiltinModule` is attached by ./index.ts, next to `module.builtinModules`: it needs the
  // module registry, and importing that here would cycle straight back through this file.

  // ---------------------------------------------------- deliberately absent
  //
  // getuid / geteuid / getgid / getegid — this runtime has no uids, and the VFS reports 0 from
  //   `stat()`. Every reasonable caller guards on `typeof process.getuid === "function"`, so
  //   absence makes ownership checks *skip*, which is right. Defining them would make those
  //   checks compare a fabricated uid against the VFS's 0 and fail on files the caller does own.
  //
  // send — its presence is how a program detects that it was forked over an IPC channel. It was
  //   not, and there is no channel to answer on.
};

Object.setPrototypeOf(nodeProcess, nodeEvents.EventEmitter.prototype);
(nodeEvents.EventEmitter as any).call(nodeProcess);

(globalThis as any).process = nodeProcess;

// ------------------------------------------------------------ per-run state
//
// argv, env and the exit code belong to a run, not to the worker, and the host sets
// them on the `execute` message. These are exported rather than left to the message
// handler because guest/index.ts must not reference `process` even once — the build's
// `inject` would hoist an import for it above the bootstrap. See the header
// comment there.

/** Install the run's `process.argv`. `argv[0]` also becomes `argv0`. */
export function setArgv(argv: string[]): void {
  nodeProcess.argv = [...argv];
  nodeProcess.argv0 = argv[0] ?? "node";
}

/**
 * Replace `process.env`'s contents.
 *
 * Mutates in place rather than assigning a new object: `process` is injected into
 * upstream node-core, and modules there capture `process.env` itself, so swapping
 * the reference would leave them reading the old one forever.
 */
export function setEnv(env: Record<string, string>): void {
  let target = nodeProcess.env as Record<string, string>;
  for (let key of Object.keys(target)) delete target[key];
  Object.assign(target, env);
}

/** A spawn copies the caller's environment at the call, including mutations since launch. */
export function snapshotEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(nodeProcess.env)) {
    if (typeof value === "string") env[name] = value;
  }
  return env;
}

export function setIdentity(pid: number, ppid: number): void {
  nodeProcess.pid = pid;
  nodeProcess.ppid = ppid;
}

/** The run's exit code, clearing it so it cannot carry into the next one. */
export function takeExitCode(): number {
  let code = nodeProcess.exitCode ?? 0;
  nodeProcess.exitCode = undefined;
  return code;
}

// ------------------------------------------------------------ signals
//
// Linux numbering, matching `os.constants.signals`.
const SIGNALS: Record<string, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGILL: 4,
  SIGTRAP: 5,
  SIGABRT: 6,
  SIGBUS: 7,
  SIGFPE: 8,
  SIGKILL: 9,
  SIGUSR1: 10,
  SIGSEGV: 11,
  SIGUSR2: 12,
  SIGPIPE: 13,
  SIGALRM: 14,
  SIGTERM: 15,
  SIGCHLD: 17,
  SIGCONT: 18,
  SIGSTOP: 19,
  SIGTSTP: 20,
  SIGTTIN: 21,
  SIGTTOU: 22,
  SIGURG: 23,
  SIGXCPU: 24,
  SIGXFSZ: 25,
  SIGVTALRM: 26,
  SIGPROF: 27,
  SIGWINCH: 28,
  SIGIO: 29,
  SIGPWR: 30,
  SIGSYS: 31,
};
const SIGNAL_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(SIGNALS).map(([name, number]) => [number, name]),
);
/** Signals whose default action is to do nothing. */
const IGNORED_BY_DEFAULT = new Set(["SIGCHLD", "SIGCONT", "SIGURG", "SIGWINCH"]);

/**
 * A signal arriving at this process, from itself or from the host: the listeners when there are
 * any (SIGKILL and SIGSTOP cannot be caught), otherwise node's default — the process ends with
 * 128 + the signal number.
 */
export function deliverSignal(name: string): void {
  const catchable = name !== "SIGKILL" && name !== "SIGSTOP";
  if (catchable && nodeProcess.listenerCount(name) > 0) {
    nodeProcess.emit(name, name, SIGNALS[name]);
    return;
  }
  if (IGNORED_BY_DEFAULT.has(name)) return;
  try {
    nodeProcess.reallyExit(128 + SIGNALS[name]);
  } catch (error) {
    if (!(error instanceof ProcessExit)) throw error;
  }
}

// ------------------------------------------------------------ uncaught errors
//
// node routes an exception nobody caught, and a rejection nobody handled, to `process`: the
// `uncaughtException` / `unhandledRejection` listeners when there are any, otherwise the
// error's stack on stderr and exit code 1. Without these the browser only logs it to the
// console and the program keeps running half-broken, still answering as alive.
//
// `ProcessExit` is the sentinel `process.exit` throws to unwind; from a callback it arrives
// here, and it is an exit already under way, not an error.

function fatal(error: unknown, code: number): void {
  try {
    const stack = (error as { stack?: unknown } | null)?.stack;
    const text = typeof stack === "string" ? stack : String(error);
    nodeProcess.stderr?.write(`${text}\n\nNode.js ${nodeProcess.version}\n`);
  } catch {
    /* the exit below is what matters */
  }
  try {
    nodeProcess.exit(code);
  } catch (exit) {
    if (!(exit instanceof ProcessExit)) throw exit;
  }
}

function uncaught(error: unknown, origin: "uncaughtException" | "unhandledRejection"): void {
  if (nodeProcess.listenerCount("uncaughtException") === 0) {
    fatal(error, 1);
    return;
  }
  try {
    nodeProcess.emit("uncaughtException", error, origin);
  } catch (thrown) {
    // node: a throw from the handler itself ends the process with 7.
    if (thrown instanceof ProcessExit) return;
    fatal(thrown, 7);
  }
}

// A Worker always has the listener API; node-worker's own bundle test evaluates this under Node,
// which does not.
const onGlobal: typeof globalThis.addEventListener | undefined =
  typeof globalThis.addEventListener === "function"
    ? globalThis.addEventListener.bind(globalThis)
    : undefined;

// Claimed only once the wire is attached, because `fatal` reports over it. Before then (a throw
// while this bundle evaluates, ahead of `bootstrap()`) the page's `error` listener on the Worker
// is the only one that can end the launch, so the event goes on to it.
onGlobal?.("error", (event: ErrorEvent) => {
  if (!wire.attached) return;
  event.preventDefault();
  if (event.error instanceof ProcessExit) return;
  uncaught(event.error ?? new Error(event.message), "uncaughtException");
});

onGlobal?.("unhandledrejection", (event: PromiseRejectionEvent) => {
  event.preventDefault();
  if (event.reason instanceof ProcessExit) return;
  // node's default mode, `throw`: the listeners, else the rejection is an uncaught exception.
  if (nodeProcess.listenerCount("unhandledRejection") > 0) {
    try {
      nodeProcess.emit("unhandledRejection", event.reason, event.promise);
    } catch (thrown) {
      if (!(thrown instanceof ProcessExit)) uncaught(thrown, "uncaughtException");
    }
    return;
  }
  uncaught(event.reason, "unhandledRejection");
});

/**
 * The end of a run whose loop emptied: `beforeExit`, again for as long as its listeners
 * schedule more work, then `exit`. `drain` waits for the loop to empty.
 */
export async function finishRun(
  drain: () => Promise<void>,
  pending: () => number,
): Promise<number> {
  // Once per run: an `exit` already emitted (an explicit exit) is not emitted again.
  if (exiting) return nodeProcess.exitCode ?? 0;
  await drain();
  while (nodeProcess.listenerCount("beforeExit") > 0) {
    callbackScope(() => nodeProcess.emit("beforeExit", nodeProcess.exitCode ?? 0));
    // A listener that started a timer, a server or an operation has reffed the loop by
    // the end of a full task, including work its microtasks started.
    await new Promise<void>((resolve) => unrefSetTimeout(resolve, 0));
    if (pending() === 0) break;
    await drain();
  }
  if (exiting) return nodeProcess.exitCode ?? 0;
  emitExit(nodeProcess.exitCode ?? 0);
  return nodeProcess.exitCode ?? 0;
}

/**
 * Emit `exit`, once per run. After it no tick, timer or immediate runs (microtasks still do,
 * as in node). A listener that throws ends the process with 1 after printing the error, and the
 * listeners after it do not run; `process.exit` from a listener unwinds through here.
 */
function emitExit(code: number): void {
  exiting = true;
  stopLoop();
  queue.length = 0;
  if (ticksHeld) {
    ticksHeld = false;
    keepaliveUnref();
  }
  try {
    nodeProcess.emit("exit", code);
  } catch (error) {
    if (error instanceof ProcessExit) throw error;
    try {
      const stack = (error as { stack?: unknown } | null)?.stack;
      const text = typeof stack === "string" ? stack : String(error);
      nodeProcess.stderr?.write(`${text}\n\nNode.js ${nodeProcess.version}\n`);
    } catch {
      /* the status below is what matters */
    }
    nodeProcess.exitCode = 1;
  }
}

/** A run starts with nothing exited, whatever an earlier run on this worker did. */
export function startRun(): void {
  exiting = false;
  startLoop();
}

export default nodeProcess as typeof import("node:process");

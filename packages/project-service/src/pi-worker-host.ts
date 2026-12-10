// The service side of the Pi Worker (`pi-worker.ts`), natively and in the browser runtime: Helm's
// `spawn` launch port and the service's own Pi calls (`pi-service.ts`). One Worker thread holds
// every live conversation as a Pi SDK session; each launch returns a child-process-shaped handle
// whose stdin and stdout carry that conversation's JSONL over the thread's port, so
// `helm-session.ts` drives it exactly as it drove a `pi --mode rpc` child. A call runs one
// `pi-service-operations.ts` operation there; the functions its caller passes (login prompts, a
// test's fetch) are called back over the same port.
//
// The Worker starts on the first launch, call or hold and stops 5 minutes after its last
// conversation ended, its last call settled and its last hold was released. A hold (a connected
// Helm client) also warms it: it imports Pi's library and Karst's extension, opening no session.
// Its environment is fixed at start: a launch's provider
// environment without the launch's own overlay, which reaches the session as options; a call
// joins the current thread, or starts one with the service's provider environment. Pi writes
// nothing to the service's stdio: the Worker drops its own stdout and stderr writes, as the service
// discarded a child's stderr. Nothing of an idle thread holds the process open: its stdio is not
// piped (a piped Worker stream keeps the event loop alive even after `unref`), and the thread and
// its idle timer are unreferenced.
//
// A handle's `exit` and `close` mean its session can no longer write its session file: the Worker
// reports a conversation's exit only after stopping its writes, and a thread that ended ends every
// handle it held. SIGKILL asks the Worker to stop the session at once; a Worker that does not
// confirm within `PI_WORKER_KILL_MS` is terminated, ending its other conversations as a crash does.
// A thread that ends fails every call it held with `PiWorkerEndedError`.
//
// The same host runs in the browser runtime, where the Worker is a guest thread of the service
// process; what differs (installing Pi, the Worker's environment) is `pi-worker-platform.ts`, which
// the browser image build replaces with `browser-pi-worker-platform.ts`.

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import { Worker } from "node:worker_threads";

import {
  PI_LAUNCH_OVERLAY_NAMES,
  composeProviderEnvironment,
} from "./agent-provider-capabilities.js";
import type { PiRpcSessionOptions, ProviderCommand } from "./agent-provider-command.js";
import type {
  PiServiceCallbacks,
  PiServiceCallOptions,
  PiServiceInput,
  PiServiceOperation,
  PiServiceOutput,
} from "./pi-service-operations.js";
import { piWorkerPlatform } from "./pi-worker-platform.js";

/** An error crossing the Worker's port: its name, message and string `code`, if any. */
export interface PiWorkerError {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
}

/** Service to Pi Worker: per conversation `id`, or per call `id`. */
export type PiWorkerRequest =
  | {
      readonly type: "open";
      readonly id: number;
      readonly cwd: string;
      readonly options: PiRpcSessionOptions;
    }
  | { readonly type: "input"; readonly id: number; readonly chunk: Uint8Array }
  | { readonly type: "end-input"; readonly id: number }
  | { readonly type: "terminate"; readonly id: number }
  | { readonly type: "kill"; readonly id: number }
  | {
      readonly type: "call";
      readonly id: number;
      readonly operation: string;
      readonly input: unknown;
      /** The names of the functions the caller passed. */
      readonly callbacks: readonly string[];
      /** The caller's signal had already aborted. */
      readonly aborted: boolean;
    }
  | { readonly type: "abort"; readonly id: number }
  /** Import Pi's library and the extension a session would, opening no session. */
  | { readonly type: "warm"; readonly extensionPath: string }
  | {
      readonly type: "callback-result";
      readonly id: number;
      readonly callback: number;
      readonly value?: unknown;
      readonly error?: PiWorkerError;
    };

/**
 * Pi Worker to service: one record line or the conversation's end with its exit code; a call's
 * value or error; a call of one of its caller's functions, or that call withdrawn.
 */
export type PiWorkerReply =
  | { readonly type: "output"; readonly id: number; readonly line: string }
  | { readonly type: "exit"; readonly id: number; readonly code: number }
  | { readonly type: "result"; readonly id: number; readonly value: unknown }
  | { readonly type: "fail"; readonly id: number; readonly error: PiWorkerError }
  | {
      readonly type: "callback";
      readonly id: number;
      readonly callback: number;
      readonly name: string;
      readonly argument: unknown;
    }
  | { readonly type: "callback-abort"; readonly id: number; readonly callback: number };

/** How long the Worker outlives its last conversation, call and hold (design D6). */
const PI_WORKER_IDLE_MS = 300_000;
/** How long a SIGKILL waits for the Worker to confirm the session stopped before ending it. */
const PI_WORKER_KILL_MS = 3_000;

/** The Pi Worker ended (crashed, or was terminated) before it answered a call. */
export class PiWorkerEndedError extends Error {
  readonly code = "pi-worker-ended";
  constructor(operation: string) {
    super(`the Pi Worker ended before it answered ${operation}`);
    this.name = "PiWorkerEndedError";
  }
}

/** The error a {@link PiWorkerError} names, on this side of the port. */
export function decodePiWorkerError(encoded: PiWorkerError): Error {
  const error = new Error(encoded.message);
  error.name = encoded.name;
  if (encoded.code !== undefined) Object.assign(error, { code: encoded.code });
  return error;
}

/** A thrown value as a {@link PiWorkerError}. */
export function encodePiWorkerError(error: unknown): PiWorkerError {
  if (!(error instanceof Error)) return { name: "Error", message: String(error) };
  const code = (error as { code?: unknown }).code;
  return {
    name: error.name,
    message: error.message,
    ...(typeof code === "string" ? { code } : {}),
  };
}

interface Conversation {
  readonly stdout: Readable;
  finish(code: number | null, signal: NodeJS.Signals | null): void;
}

interface Call {
  readonly operation: string;
  readonly callbacks: PiServiceCallbacks;
  /** The caller's functions now running, by the Worker's callback number. */
  readonly running: Map<number, AbortController>;
  settle(outcome: { readonly value: unknown } | { readonly error: Error }): void;
}

/** One Worker thread and the conversations and calls it holds. */
interface WorkerThread {
  readonly worker: Worker;
  readonly environment: string;
  readonly conversations: Map<number, Conversation>;
  readonly calls: Map<number, Call>;
  /** No longer current: it ends once its last call settles. */
  retiring: boolean;
}

/** Source-tree execution installs tsx in the Worker; the release starts its bundled entry. */
function piWorkerLaunch(): { readonly url: URL; readonly execArgv?: string[] } {
  const fromTypeScript = import.meta.url.endsWith(".ts");
  return {
    url: new URL(fromTypeScript ? "./pi-worker.ts" : "./pi-worker.js", import.meta.url),
    ...(fromTypeScript ? { execArgv: ["--import", import.meta.resolve("tsx")] } : {}),
  };
}

function environmentKey(env: Readonly<Record<string, string>>): string {
  return JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The environment a Pi launch from this service would give the Worker. */
function serviceEnvironment(): Readonly<Record<string, string>> {
  const composed = composeProviderEnvironment({
    harness: "pi",
    ambient: piWorkerPlatform.serviceAmbient(),
    overlay: {},
  });
  return piWorkerPlatform.environment(
    Object.fromEntries(
      Object.entries(composed).filter(
        ([name]) => !(PI_LAUNCH_OVERLAY_NAMES as readonly string[]).includes(name),
      ),
    ),
  );
}

export class PiWorkerHost {
  /** The thread new conversations and calls join; a thread being ended is no longer current. */
  private current: WorkerThread | undefined;
  private nextId = 1;
  private idleTimer: NodeJS.Timeout | undefined;
  /** Unreleased holds: while any is, the current thread does not idle out. */
  private holds = 0;

  constructor(
    private readonly killConfirmMs = PI_WORKER_KILL_MS,
    private readonly idleMs = PI_WORKER_IDLE_MS,
  ) {}

  spawn(command: ProviderCommand, env: Readonly<Record<string, string>>) {
    const options = command.piRpcSession;
    if (command.harness !== "pi" || options === undefined) {
      throw new TypeError("the Pi Worker runs only Pi RPC launches");
    }
    // The overlay is this launch's own (its MCP configuration and presentation profile): it reaches
    // the session as options, never the shared Worker's environment.
    const shared = Object.fromEntries(
      Object.entries(env).filter(([name]) => !Object.hasOwn(command.environmentOverlay, name)),
    );
    const thread = this.threadFor(piWorkerPlatform.environment(shared));
    const id = this.nextId++;
    return this.conversation(thread, id, command.cwd, options);
  }

  /**
   * Keeps the Worker running until the returned release, and warms it in the background: the
   * first hold starts it as a call would and has it import Pi's library and the extension at
   * `extensionPath`, so a first conversation finds both loaded. Warming opens no session and reads
   * no credential; a failed warm leaves the next launch or call to start the Worker as before.
   */
  hold(extensionPath: string): () => void {
    this.holds += 1;
    this.clearIdle();
    if (this.holds === 1) void this.warm(extensionPath).catch(() => undefined);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.holds -= 1;
      if (this.holds === 0 && this.current !== undefined) this.released(this.current);
    };
  }

  private async warm(extensionPath: string): Promise<void> {
    if (this.current === undefined) await piWorkerPlatform.install();
    if (this.holds === 0) return;
    let thread = this.current;
    if (thread === undefined) {
      thread = this.start(serviceEnvironment());
      this.released(thread);
    }
    thread.worker.postMessage({ type: "warm", extensionPath } satisfies PiWorkerRequest);
  }

  /** The current thread's Worker, while one runs. */
  worker(): Worker | undefined {
    return this.current?.worker;
  }

  /** Runs one Pi service operation in the Worker. */
  async call<K extends PiServiceOperation>(
    operation: K,
    input: PiServiceInput<K>,
    options: PiServiceCallOptions = {},
  ): Promise<PiServiceOutput<K>> {
    if (this.current === undefined) await piWorkerPlatform.install();
    const thread = this.current ?? this.start(serviceEnvironment());
    this.busy(thread);
    const id = this.nextId++;
    const callbacks = options.callbacks ?? {};
    const signal = options.signal;
    return new Promise<PiServiceOutput<K>>((resolve, reject) => {
      const abort = (): void => {
        if (thread.calls.has(id)) thread.worker.postMessage({ type: "abort", id });
      };
      thread.calls.set(id, {
        operation,
        callbacks,
        running: new Map(),
        settle: (outcome) => {
          const call = thread.calls.get(id);
          if (call === undefined) return;
          thread.calls.delete(id);
          signal?.removeEventListener("abort", abort);
          // A login prompt still open on this side is withdrawn: nothing will read its answer.
          for (const running of call.running.values()) running.abort();
          this.released(thread);
          if ("error" in outcome) reject(outcome.error);
          else resolve(outcome.value as PiServiceOutput<K>);
        },
      });
      try {
        thread.worker.postMessage({
          type: "call",
          id,
          operation,
          input,
          callbacks: Object.keys(callbacks),
          aborted: signal?.aborted === true,
        } satisfies PiWorkerRequest);
      } catch (error) {
        // An input the port cannot clone: nothing was sent.
        thread.calls.get(id)!.settle({ error: error as Error });
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  /** The current thread when its environment matches; else a fresh one once none is live. */
  private threadFor(env: Readonly<Record<string, string>>): WorkerThread {
    const key = environmentKey(env);
    let thread = this.current;
    if (thread !== undefined && thread.environment !== key) {
      if (thread.conversations.size > 0) {
        throw new Error(
          "the Pi Worker holds live conversations under another provider environment",
        );
      }
      this.end(thread);
      thread = undefined;
    }
    thread ??= this.start(env);
    this.busy(thread);
    return thread;
  }

  /** A new current thread with `env`. */
  private start(env: Readonly<Record<string, string>>): WorkerThread {
    // Pi is loadable here, else KST_HELM_CLIENT_UNAVAILABLE `client-missing` before anything starts.
    piWorkerPlatform.check();
    const launch = piWorkerLaunch();
    const worker = new Worker(launch.url, {
      env: { ...env },
      ...(launch.execArgv === undefined ? {} : { execArgv: launch.execArgv }),
    });
    const started: WorkerThread = {
      worker,
      environment: environmentKey(env),
      conversations: new Map(),
      calls: new Map(),
      retiring: false,
    };
    worker.on("message", (reply: PiWorkerReply) => this.received(started, reply));
    // An uncaught error ends the thread; its `exit` follows and ends the conversations and calls.
    worker.on("error", () => undefined);
    // Only a stopped thread proves its sessions can no longer write.
    worker.on("exit", () => {
      if (this.current === started) {
        this.current = undefined;
        this.clearIdle();
      }
      for (const conversation of [...started.conversations.values()]) conversation.finish(1, null);
      for (const call of [...started.calls.values()])
        call.settle({ error: new PiWorkerEndedError(call.operation) });
    });
    this.current = started;
    return started;
  }

  private received(thread: WorkerThread, reply: PiWorkerReply): void {
    switch (reply.type) {
      case "output":
        thread.conversations.get(reply.id)?.stdout.push(Buffer.from(reply.line, "utf8"));
        return;
      case "exit":
        thread.conversations.get(reply.id)?.finish(reply.code, null);
        return;
      case "result":
        thread.calls.get(reply.id)?.settle({ value: reply.value });
        return;
      case "fail":
        thread.calls.get(reply.id)?.settle({ error: decodePiWorkerError(reply.error) });
        return;
      case "callback": {
        const call = thread.calls.get(reply.id);
        const callback = call?.callbacks[reply.name];
        if (call === undefined) return;
        const controller = new AbortController();
        call.running.set(reply.callback, controller);
        const answer = (result: { value: unknown } | { error: PiWorkerError }): void => {
          call.running.delete(reply.callback);
          if (!thread.calls.has(reply.id)) return;
          const send = (outcome: { value: unknown } | { error: PiWorkerError }) =>
            thread.worker.postMessage({
              type: "callback-result",
              id: reply.id,
              callback: reply.callback,
              ...outcome,
            } satisfies PiWorkerRequest);
          try {
            send(result);
          } catch (error) {
            // A return value the port cannot clone fails that callback, and so its call.
            send({ error: encodePiWorkerError(error) });
          }
        };
        void (async () => {
          if (callback === undefined) throw new TypeError(`no ${reply.name} function was passed`);
          return callback(reply.argument as never, controller.signal);
        })().then(
          (value) => answer({ value }),
          (error: unknown) => answer({ error: encodePiWorkerError(error) }),
        );
        return;
      }
      case "callback-abort":
        thread.calls.get(reply.id)?.running.get(reply.callback)?.abort();
        return;
    }
  }

  /** A conversation or call joined `thread`: it is no longer idle. */
  private busy(thread: WorkerThread): void {
    if (thread === this.current) this.clearIdle();
    thread.worker.ref();
  }

  private clearIdle(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  /** Ends a thread: at once without calls, else once they settle (no new work joins it). */
  private end(thread: WorkerThread): void {
    if (this.current === thread) {
      this.current = undefined;
      this.clearIdle();
    }
    if (thread.calls.size > 0) {
      thread.retiring = true;
      return;
    }
    void thread.worker.terminate();
  }

  /** A conversation ended, a call settled or a hold was released: an idle thread stops after the idle period. */
  private released(thread: WorkerThread): void {
    if (thread.conversations.size > 0 || thread.calls.size > 0) return;
    if (thread.retiring) {
      void thread.worker.terminate();
      return;
    }
    if (this.current !== thread) return;
    // Idle: nothing of the thread holds the process open (its stdio is not piped), so the
    // process may exit without waiting for the idle stop.
    thread.worker.unref();
    this.clearIdle();
    if (this.holds > 0) return;
    this.idleTimer = setTimeout(() => this.end(thread), this.idleMs);
    this.idleTimer.unref();
  }

  /** Terminates a thread now; its `exit` ends whatever conversations and calls it held. */
  private terminate(thread: WorkerThread): void {
    if (this.current === thread) {
      this.current = undefined;
      this.clearIdle();
    }
    void thread.worker.terminate();
  }

  private conversation(
    thread: WorkerThread,
    id: number,
    cwd: string,
    options: PiRpcSessionOptions,
  ): ChildProcessWithoutNullStreams {
    const post = (request: PiWorkerRequest): void => {
      thread.worker.postMessage(request);
    };
    const events = new EventEmitter();
    const stdout = new Readable({ read() {} });
    const stderr = new Readable({ read() {} });
    let exited = false;
    let killed = false;
    let killTimer: NodeJS.Timeout | undefined;
    const stdin = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        if (!exited) post({ type: "input", id, chunk });
        callback();
      },
      final(callback) {
        if (!exited) post({ type: "end-input", id });
        callback();
      },
    });
    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (exited) return;
      exited = true;
      if (killTimer !== undefined) clearTimeout(killTimer);
      thread.conversations.delete(id);
      this.released(thread);
      // A killed conversation reports the signal, whether the Worker confirmed it or ended.
      const [exitCode, exitSignal] = killed ? [null, "SIGKILL" as const] : [code, signal];
      events.emit("exit", exitCode, exitSignal);
      stdout.push(null);
      stderr.push(null);
      stdin.destroy();
      setImmediate(() => events.emit("close", exitCode, exitSignal));
    };
    thread.conversations.set(id, { stdout, finish });
    post({ type: "open", id, cwd, options });
    const child = Object.assign(events, {
      // The session runs in this process; a provider claim binds the service's own identity.
      pid: process.pid,
      stdin,
      stdout,
      stderr,
      kill: (signal: NodeJS.Signals = "SIGTERM"): boolean => {
        if (exited) return false;
        if (signal !== "SIGKILL") {
          post({ type: "terminate", id });
          return true;
        }
        if (killed) return true;
        killed = true;
        post({ type: "kill", id });
        // No confirmation in time (a blocked thread, a session still being created): end the
        // thread, which ends this conversation and every other one, and every call, it holds.
        killTimer = setTimeout(() => this.terminate(thread), this.killConfirmMs);
        return true;
      },
    });
    queueMicrotask(() => events.emit("spawn"));
    // HelmSession uses only this structural subset of a child process.
    return child as unknown as ChildProcessWithoutNullStreams;
  }
}

const host = new PiWorkerHost();

/** Helm's `spawn` port: the conversation as a session of the shared Pi Worker. */
export function nodePiWorkerSpawn(
  command: ProviderCommand,
  env: Readonly<Record<string, string>>,
): ChildProcessWithoutNullStreams {
  return host.spawn(command, env);
}

/** Helm's hold on the shared Pi Worker while a client is connected ({@link PiWorkerHost.hold}). */
export function nodePiWorkerHold(extensionPath: string): () => void {
  return host.hold(extensionPath);
}

/** The shared Pi Worker, while it runs (Helm's Resources tab reads it). */
export function piWorkerThread(): Worker | undefined {
  return host.worker();
}

/** One of the service's Pi calls, run in the shared Pi Worker. */
export function piWorkerCall<K extends PiServiceOperation>(
  operation: K,
  input: PiServiceInput<K>,
  options?: PiServiceCallOptions,
): Promise<PiServiceOutput<K>> {
  return host.call(operation, input, options);
}

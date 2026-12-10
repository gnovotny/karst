import type { ChannelAnswer, ChannelRequestHandler } from "../../src/node/host/index";
import type { HostNodeGuest } from "../../src/node/host/process-host";
import type { RunOptions } from "../../src/node/shared/types";

export class FakeWorkerExit extends Error {
  constructor(readonly code: number) {
    super(`worker exited with code ${code}`);
    this.name = "WorkerExitError";
  }
}

/** Exercises the production page host without starting a browser Worker. */
export class FakeNodeGuest implements HostNodeGuest {
  readonly channels = new Map<string, MessagePort>();
  readonly requests = new Map<string, ChannelRequestHandler>();
  readonly inbox: unknown[] = [];
  readonly events: { readonly name: string; readonly value: unknown }[] = [];
  readonly ready: Promise<void>;
  terminated = false;
  terminateError: Error | undefined;
  run: { readonly path: string; readonly module: "cjs" | "esm"; readonly options?: RunOptions } | undefined;
  readonly console: HostNodeGuest["console"];
  readonly stdinReader: ReadableStreamDefaultReader<Uint8Array>;
  readonly inherited: { readonly fd: number; readonly bytes: Uint8Array }[] = [];
  readonly #stdout: WritableStreamDefaultWriter<Uint8Array>;
  readonly #stderr: WritableStreamDefaultWriter<Uint8Array>;
  #notReady: ((error: Error) => void) | undefined;
  #becomeReady: (() => void) | undefined;
  #settle: { resolve(code: number): void; reject(error: Error): void } | undefined;

  constructor(readonly cwd: string, readonly exitOnRun?: number, hangs = false) {
    this.ready = hangs
      ? new Promise((resolve, reject) => { this.#becomeReady = resolve; this.#notReady = reject; })
      : Promise.resolve();
    this.ready.catch(() => {});
    const stdin = new TransformStream<Uint8Array, Uint8Array>();
    const stdout = new TransformStream<Uint8Array, Uint8Array>();
    const stderr = new TransformStream<Uint8Array, Uint8Array>();
    this.console = { stdin: stdin.writable, stdout: stdout.readable, stderr: stderr.readable,
      writeStdio: (fd, bytes) => { this.inherited.push({ fd, bytes }); } };
    this.stdinReader = stdin.readable.getReader();
    this.#stdout = stdout.writable.getWriter();
    this.#stderr = stderr.writable.getWriter();
  }

  registerChannelRequest(name: string, handler: ChannelRequestHandler): () => void {
    this.requests.set(name, handler);
    return () => { if (this.requests.get(name) === handler) this.requests.delete(name); };
  }

  postChannelEvent(name: string, value: unknown): boolean {
    if (this.terminated) return false;
    this.events.push({ name, value });
    this.inbox.push(value);
    return true;
  }

  async request<T = unknown>(name: string, args: unknown, posted = true): Promise<T> {
    const handler = this.requests.get(name);
    if (!handler) throw new Error(`no request handler for ${name}`);
    const answer: ChannelAnswer = await handler(args);
    this.inbox.push("error" in answer ? { reply: name, error: answer.error } : { reply: name, value: answer.value });
    answer.afterReply?.(posted);
    if ("error" in answer) throw answer.error;
    if (!posted) throw new Error("reply could not be posted");
    return answer.value as T;
  }

  async openChannelWith(name: string, port: MessagePort): Promise<void> {
    await this.ready;
    if (this.terminated) throw this.terminateError ?? new Error("Worker terminated");
    this.channels.set(name, port);
  }

  require(path: string, options?: RunOptions): Promise<number> { return this.#run("cjs", path, options); }
  import(path: string, options?: RunOptions): Promise<number> { return this.#run("esm", path, options); }

  #run(module: "cjs" | "esm", path: string, options?: RunOptions): Promise<number> {
    this.run = { module, path, options };
    if (this.terminated) return Promise.reject(this.terminateError ?? new Error("Worker terminated"));
    if (this.exitOnRun !== undefined) {
      this.terminate();
      return Promise.reject(new FakeWorkerExit(this.exitOnRun));
    }
    return new Promise((resolve, reject) => { this.#settle = { resolve, reject }; });
  }

  write(stream: "stdout" | "stderr", text: string): Promise<void> {
    return this.writeBytes(stream, new TextEncoder().encode(text));
  }

  writeBytes(stream: "stdout" | "stderr", bytes: Uint8Array): Promise<void> {
    return (stream === "stdout" ? this.#stdout : this.#stderr).write(bytes);
  }

  /** A Worker constructed with `hangs` finishes booting. */
  becomeReady(): void { this.#becomeReady?.(); }

  returns(code: number): void { this.#settle?.resolve(code); }
  exits(code: number): void { this.#settle?.reject(new FakeWorkerExit(code)); this.terminate(); }

  terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    const error = this.terminateError ?? new Error("terminated before start");
    this.#notReady?.(error);
    void this.#stdout.close().catch(() => {});
    void this.#stderr.close().catch(() => {});
    this.#settle?.reject(error);
    for (const port of this.channels.values()) port.close();
  }
}

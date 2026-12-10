// The browser ProcessLauncher, ChildChannels, ProcessIdentity and WorkerFactory against a fake
// browser-node `spawn` that runs launched children and threads on node:worker_threads.
import { EventEmitter } from "node:events";
import { statSync } from "node:fs";
import { basename } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel, Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";

import { closeParentEnds, type SharedChannelSetInit } from "@karst/os/shared-channel";

import { allocatePid, createPidCounter, createStartTime } from "../web/protocol.js";
import {
  createChildChannels,
  createProcessRuntime,
  type SpawnOptions,
  type SpawnedChild,
} from "../src/runtime/process.js";
import {
  adoptControlPort,
  createWorkerFactory,
  type NativeWorker,
} from "../src/runtime/guest-factory.js";
import { THIN_TEST_LAYOUT } from "./fixtures/process-layout.js";

const TSX = import.meta.resolve("tsx");
const CHILD = fileURLToPath(new URL("./fixtures/process-child.ts", import.meta.url));
const THREAD = new URL("file:///runtime/worker.mjs");

interface FakePageOptions {
  /** Start nothing: the child runs until signalled. */
  readonly inert?: boolean;
  /** Acknowledge SIGTERM without ending the process, as a child that handles it would. */
  readonly ignoreSigterm?: boolean;
  readonly refuseLaunch?: boolean;
}

interface FakeProcess {
  readonly channels: SharedChannelSetInit;
  worker?: Worker;
  live: boolean;
  delivered?: string;
}

interface Spawned {
  readonly file: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions;
  readonly pid: number;
  readonly startTime: string;
}

/** browser-node's `spawn` and page for one parent process (pid 1): Node's ChildProcess events. */
function createFakePage(options: FakePageOptions = {}) {
  const pidCounter = createPidCounter();
  const parent = Object.freeze({
    pid: allocatePid(pidCounter),
    startTime: createStartTime(),
    channels: Object.freeze({ layout: [], channels: {} }),
    pidCounter,
  });
  const spawned: Spawned[] = [];
  const signals: string[] = [];
  const childMessages: unknown[] = [];
  const processes = new Map<number, FakeProcess>();
  const spawn = (
    file: string,
    args: readonly string[],
    spawnOptions: SpawnOptions,
    extension: { readonly data: unknown },
  ): SpawnedChild => {
    const pid = allocatePid(pidCounter);
    const startTime = createStartTime();
    const entry: FakeProcess = {
      channels: (extension.data as { channels: SharedChannelSetInit }).channels,
      live: true,
    };
    processes.set(pid, entry);
    spawned.push({ file, args, options: spawnOptions, pid, startTime });
    const child = Object.assign(new EventEmitter(), {
      pid: pid as number | undefined,
      startTime,
      stdin: null,
      stdout: null,
      stderr: null,
      kill(signal: string): boolean {
        if (!entry.live) return false;
        signals.push(signal);
        if (signal === "SIGTERM" && options.ignoreSigterm) return true;
        entry.delivered = signal;
        if (entry.worker === undefined) end(null, signal);
        else void entry.worker.terminate();
        return true;
      },
    });
    const end = (code: number | null, signal: string | null): void => {
      if (!entry.live) return;
      entry.live = false;
      child.emit("exit", code, signal);
      setImmediate(() => child.emit("close", code, signal));
    };
    if (options.refuseLaunch) {
      entry.live = false;
      setImmediate(() => {
        child.pid = undefined;
        child.emit("error", Object.assign(new Error("no such entry"), { code: "ENOENT" }));
        child.emit("close", -2, null);
      });
      return child;
    }
    if (options.inert) return child;
    const pipe = (fd: number): boolean => spawnOptions.stdio[fd] === "pipe";
    const worker = new Worker(pathToFileURL(args[0]!), {
      workerData: {
        thin: {
          pid,
          ppid: parent.pid,
          startTime,
          channels: entry.channels,
          pidCounter,
          argv: [file, ...args],
        },
      },
      env: (spawnOptions.env ?? process.env) as Record<string, string>,
      execArgv: ["--import", TSX],
      stdin: pipe(0),
      stdout: pipe(1),
      stderr: pipe(2),
    });
    entry.worker = worker;
    Object.assign(child, {
      stdin: pipe(0) ? worker.stdin : null,
      stdout: pipe(1) ? worker.stdout : null,
      stderr: pipe(2) ? worker.stderr : null,
    });
    worker.on("message", (message) => childMessages.push(message));
    worker.on("error", (error) => childMessages.push({ error: error.message }));
    worker.once("exit", (code) =>
      end(entry.delivered === undefined ? code : null, entry.delivered ?? null),
    );
    return child as SpawnedChild;
  };
  return {
    parent,
    spawned,
    signals,
    childMessages,
    runtime: createProcessRuntime({ spawn, process: () => parent }),
    /** The parent process ended: the page closes the parent's ring ends of each live child. */
    parentExited(): void {
      for (const entry of processes.values()) if (entry.live) closeParentEnds(entry.channels);
    },
    async nextChildMessage(): Promise<unknown> {
      while (childMessages.length === 0) await delay(10);
      return childMessages.shift();
    },
    async close(): Promise<void> {
      await Promise.all(
        [...processes.values()].flatMap(({ worker }) => (worker ? [worker.terminate()] : [])),
      );
    },
  };
}

type FakePage = ReturnType<typeof createFakePage>;
const pages: FakePage[] = [];
function page(options?: FakePageOptions): FakePage {
  const created = createFakePage(options);
  pages.push(created);
  return created;
}
afterEach(async () => {
  await Promise.all(pages.splice(0).map((created) => created.close()));
});

async function collect(stream: Readable): Promise<string> {
  let text = "";
  stream.setEncoding("utf8");
  for await (const chunk of stream) text += chunk as string;
  return text;
}

async function firstLine(stream: Readable): Promise<string> {
  stream.setEncoding("utf8");
  let text = "";
  return new Promise((resolve, reject) => {
    const onData = (chunk: string): void => {
      text += chunk;
      const newline = text.indexOf("\n");
      if (newline === -1) return;
      stream.off("data", onData);
      stream.pause();
      resolve(text.slice(0, newline));
    };
    stream.on("data", onData);
    stream.once("error", reject);
    stream.once("end", () => reject(new Error(`ended before a line: ${JSON.stringify(text)}`)));
  });
}

function refusal(action: () => unknown): { code?: unknown; params?: unknown } {
  try {
    action();
  } catch (error) {
    return error as { code?: unknown; params?: unknown };
  }
  throw new Error("expected a refusal");
}

describe("browser ProcessLauncher", () => {
  it("refuses programs, inputs and signals it cannot honor before posting anything", async () => {
    const fake = page({ inert: true });
    const { launcher } = fake.runtime;
    const executable = refusal(() =>
      launcher.launch({ program: { kind: "executable", path: process.execPath }, args: [] }),
    );
    expect(executable).toMatchObject({
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      params: {
        component: "browser-node-layer",
        reason: "spawn-option-unavailable",
        subject: "launch program kind executable",
      },
    });
    const unknown = { program: { kind: "runtime-script", path: CHILD }, args: [], detached: true };
    expect(refusal(() => launcher.launch(unknown as never))).toMatchObject({
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      params: { subject: "launch input detached" },
    });
    const inherit = {
      program: { kind: "runtime-script", path: CHILD },
      args: [],
      stdout: "inherit",
    };
    expect(refusal(() => launcher.launch(inherit as never))).toMatchObject({
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
    });
    expect(fake.spawned).toEqual([]);

    const launched = launcher.launch({
      program: { kind: "runtime-script", path: CHILD },
      args: [],
    });
    expect(refusal(() => launched.kill("SIGUSR1"))).toMatchObject({
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      params: { subject: "signal SIGUSR1" },
    });
    expect(fake.spawned).toHaveLength(1);
    expect(fake.signals).toEqual([]);
  });

  it("reports a missing program as a start failure without a pid or a spawn", async () => {
    const fake = page({ inert: true });
    const launched = fake.runtime.launcher.launch({
      program: { kind: "runtime-script", path: "/absent/entry.js" },
      args: [],
    });
    expect(launched.processId).toBeUndefined();
    expect(launched.exitState()?.error).toMatchObject({ code: "ENOENT" });
    expect(await launched.exit).toMatchObject({
      code: null,
      signal: null,
      error: { code: "ENOENT" },
    });
    expect(launched.kill("SIGTERM")).toBe(false);
    expect(() => launched.writable("gate")).toThrow(TypeError);
    expect(fake.spawned).toEqual([]);
  });

  it("allocates pids synchronously from the shared counter and answers identity from the roster", async () => {
    const fake = page({ inert: true });
    const { launcher, identity } = fake.runtime;
    const first = launcher.launch({
      program: { kind: "runtime-script", path: CHILD },
      args: ["one"],
    });
    // Another process's launch draws from the same counter.
    const elsewhere = allocatePid(fake.parent.pidCounter);
    const second = launcher.launch({
      program: { kind: "runtime-script", path: CHILD },
      args: ["two"],
      cwd: "/workspace",
      env: { KEEP: "yes", DROP: undefined },
    });
    expect([first.processId, elsewhere, second.processId]).toEqual([2, 3, 4]);
    expect(first.stdout).toBeUndefined();
    const [firstRequest, secondRequest] = fake.spawned;
    expect(firstRequest).toMatchObject({
      file: process.execPath,
      args: [CHILD, "one"],
      options: { cwd: undefined, env: undefined, stdio: ["ignore", "ignore", "ignore"] },
    });
    expect(secondRequest).toMatchObject({
      pid: 4,
      options: { cwd: "/workspace", env: { KEEP: "yes", DROP: undefined } },
    });

    const file = statSync(CHILD);
    expect(await identity.of(4)).toEqual({
      processId: 4,
      startTime: secondRequest!.startTime,
      executable: {
        path: basename(CHILD),
        identity: { dev: file.dev, ino: file.ino, mode: file.mode & 0o170000 },
      },
    });
    expect(await identity.startTime(2)).toBe(firstRequest!.startTime);
    expect(await identity.commandLine(4)).toEqual([process.execPath, CHILD, "two"]);
    expect(await identity.of(3)).toBeNull();
    expect(identity.self()).toMatchObject({ processId: 1, startTime: fake.parent.startTime });
    expect(await identity.startTime(1)).toBe(fake.parent.startTime);
  });

  it("kill posts the signal, terminate escalates to SIGKILL, and signal() reaches only roster children", async () => {
    const fake = page({ inert: true, ignoreSigterm: true });
    const { launcher, identity } = fake.runtime;
    const launched = launcher.launch({
      program: { kind: "runtime-script", path: CHILD },
      args: [],
    });
    const pid = launched.processId!;
    expect(launcher.signal(999, "SIGTERM")).toBe(false);
    expect(launched.exitState()).toBeUndefined();
    expect(await launched.terminate(50)).toEqual({ code: null, signal: "SIGKILL" });
    expect(fake.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(launched.exitState()).toEqual({ code: null, signal: "SIGKILL" });
    expect(launched.kill("SIGTERM")).toBe(false);
    expect(launcher.signal(pid, "SIGTERM")).toBe(false);
    expect(await identity.of(pid)).toBeNull();

    const other = launcher.launch({ program: { kind: "runtime-script", path: CHILD }, args: [] });
    expect(launcher.signal(other.processId!, "SIGINT")).toBe(true);
    expect(await other.exit).toEqual({ code: null, signal: "SIGINT" });
  });

  it("settles a launch the page refuses as a start failure and ends its channels", async () => {
    const fake = page({ refuseLaunch: true });
    const launched = fake.runtime.launcher.launch({
      program: { kind: "runtime-script", path: CHILD },
      args: [],
      layout: THIN_TEST_LAYOUT,
    });
    expect(launched.processId).toBe(2);
    expect(await launched.exit).toMatchObject({
      code: null,
      signal: null,
      error: { code: "ENOENT" },
    });
    expect(await collect(launched.readable("readiness"))).toBe("");
  });

  it("settles a child's coded failure, emitted as error before exit, as its exit state", async () => {
    const child = Object.assign(new EventEmitter(), {
      pid: 7,
      startTime: "1",
      stdin: null,
      stdout: null,
      stderr: null,
      kill: () => true,
    });
    const parent = { pid: 1, startTime: "0", channels: { layout: [], channels: {} } };
    const { launcher } = createProcessRuntime({ spawn: () => child, process: () => parent });
    const launched = launcher.launch({
      program: { kind: "runtime-script", path: CHILD },
      args: [],
    });
    const failure = Object.assign(new Error("descriptor flush lost data"), {
      code: "ERR_BROWSER_NODE_FD_FLUSH",
    });
    child.emit("error", failure);
    child.emit("exit", null, null);
    expect(await launched.exit).toEqual({ code: null, signal: null, error: failure });
    child.emit("close", null, null);
    expect(launched.exitState()).toEqual({ code: null, signal: null, error: failure });
  });

  it("runs a child whose blocking reads, identity and lifeline cross threads", async () => {
    const fake = page();
    const { launcher, identity } = fake.runtime;
    const launched = launcher.launch({
      program: { kind: "runtime-script", path: CHILD },
      args: ["protocol"],
      layout: THIN_TEST_LAYOUT,
    });
    const readiness = launched.readable("readiness");
    expect(launched.readable("readiness")).toBe(readiness);
    const credential = launched.writable("credential");
    credential.write("secret-");
    await delay(100);
    // readAllSync returns only at the end of the channel.
    credential.end("credential");
    const gate = launched.writable("gate");
    gate.write("tok");
    await delay(100);
    gate.write("en\n");
    const ready = JSON.parse(await firstLine(readiness)) as Record<string, unknown>;
    expect(ready).toEqual({
      credential: "secret-credential",
      gate: "token\n",
      self: await identity.of(launched.processId!),
    });
    // Held by the lifeline read alone.
    await delay(200);
    expect(launched.exitState()).toBeUndefined();
    fake.parentExited();
    expect(await fake.nextChildMessage()).toEqual({ lifelineEnded: true, afterParent: "EPIPE" });
    expect(await launched.exit).toEqual({ code: 5, signal: null });
  });

  it("ends from-child channels after buffered bytes at child exit; parent writes then fail with EPIPE", async () => {
    const fake = page();
    const launched = fake.runtime.launcher.launch({
      program: { kind: "runtime-script", path: CHILD },
      args: ["exit-early"],
      layout: THIN_TEST_LAYOUT,
    });
    const readiness = collect(launched.readable("readiness"));
    expect(await launched.exit).toEqual({ code: 0, signal: null });
    expect(await readiness).toBe("bye\n");
    const error = await new Promise<Error | null | undefined>((resolve) => {
      const gate = launched.writable("gate");
      gate.once("error", () => undefined);
      gate.write("late", resolve);
    });
    expect(error).toMatchObject({ code: "EPIPE" });
  });
});

describe("browser ChildChannels", () => {
  it("refuses a layout other than the one the process was launched with", () => {
    const channels = Object.freeze({ layout: THIN_TEST_LAYOUT, channels: {} });
    const context = {
      process: () => ({ pid: 2, startTime: "1", channels, pidCounter: createPidCounter() }),
    };
    expect(() => createChildChannels(THIN_TEST_LAYOUT.slice(0, 3), context)).toThrow(
      /layout differs/u,
    );
    expect(() => createChildChannels([...THIN_TEST_LAYOUT].reverse(), context)).toThrow(
      /layout differs/u,
    );
    expect(createChildChannels(THIN_TEST_LAYOUT, context)).toBeDefined();
  });
});

describe("browser WorkerFactory", () => {
  class FakeWorker extends EventEmitter implements NativeWorker {
    readonly sent: unknown[] = [];
    postMessage(value: unknown): void {
      this.sent.push(value);
    }
    async terminate(): Promise<number> {
      this.emit("exit", 1);
      return 1;
    }
  }
  function factory() {
    const worker = new FakeWorker();
    const calls: unknown[] = [];
    const parentOutput: string[] = [];
    const pageOutput: string[] = [];
    return {
      worker,
      calls,
      parentOutput,
      pageOutput,
      create: createWorkerFactory({
        createWorker(url, options, policy) {
          calls.push({ url, options, policy });
          // The owning native host routes output by this option; spoofed control lines stay page-only.
          (policy.output === "page" ? pageOutput : parentOutput).push("control: /spoof.sock\n");
          return worker;
        },
      }),
    };
  }
  it.each([
    ["execArgv", { execArgv: ["--inspect"] }],
    ["resourceLimits", { resourceLimits: { maxOldGenerationSizeMb: 64 } }],
    ["eval", { eval: true }],
    ["stdin", { stdin: true }],
    ["stdout", { stdout: true }],
    ["stderr", { stderr: true }],
    ["transferList", { transferList: [new MessageChannel().port1] }],
  ] as const)("refuses %s before creating a native Worker", (_name, options) => {
    const fake = factory();
    expect(refusal(() => fake.create(THREAD, options as never))).toMatchObject({
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      params: { reason: "spawn-option-unavailable" },
    });
    expect(fake.calls).toEqual([]);
  });
  it("selects page output so a factory thread cannot inject the parent's control stdout", async () => {
    const fake = factory();
    const options = {
      workerData: new SharedArrayBuffer(4),
      env: { MARK: "explicit" },
      argv: ["a"],
    };
    const handle = fake.create(THREAD, options);
    expect(fake.calls).toEqual([{ url: THREAD, options, policy: { output: "page" } }]);
    expect(fake.parentOutput).toEqual([]);
    expect(fake.pageOutput).toEqual(["control: /spoof.sock\n"]);
    expect(await handle.terminate()).toBe(1);
    expect(await handle.exit).toBe(1);
  });
  it("forwards native messages, errors and exit once and supports unsubscribe", async () => {
    const fake = factory();
    const handle = fake.create(THREAD, {});
    const seen: unknown[] = [];
    const off = handle.subscribe({
      message: (value) => seen.push(value),
      error: (error) => seen.push(error.message),
      exit: (code) => seen.push(code),
    });
    const cancelled = handle.subscribe({ message: () => seen.push("cancelled") });
    cancelled();
    handle.postMessage("outbound");
    fake.worker.emit("message", "reply");
    fake.worker.emit("error", new Error("native failure"));
    expect(fake.worker.sent).toEqual(["outbound"]);
    expect(await handle.terminate()).toBe(1);
    expect(await handle.exit).toBe(1);
    expect(seen).toEqual(["reply", "native failure", 1]);
    off();
  });
  it("adopts a transferred control port by its browser shape", async () => {
    expect(adoptControlPort({ postMessage() {} })).toBeUndefined();
    const { port1, port2 } = new globalThis.MessageChannel();
    const control = adoptControlPort(port1)!;
    const received = new Promise<unknown>((resolve) => {
      port2.onmessage = ({ data }) => resolve(data);
    });
    control.postMessage("ping");
    expect(await received).toBe("ping");
    const reply = new Promise<unknown>((resolve) => {
      const off = control.subscribe((value) => {
        off();
        resolve(value);
      });
    });
    port2.postMessage("pong");
    expect(await reply).toBe("pong");
    control.close();
    port2.close();
  });
});

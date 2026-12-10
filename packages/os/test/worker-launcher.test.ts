import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";

import type { ControlPort, LaunchedProcess, ProcessLauncher, WorkerHandle } from "../src/index.js";
import { nodeProcessLauncher, nodeWorkerFactory } from "../src/node/index.js";
import { closeChildEnds, closeParentEnds } from "../src/shared-channel.js";
import {
  createInProcessWorkerFactory,
  createSharedChannelSet,
  createThreadLauncher,
  EventTargetPort,
  SharedByteChannel,
  sharedChildChannels,
} from "../src/testing/index.js";
import { CHECKPOINT_LAYOUT, runCheckpointParent } from "./fixtures/checkpoint-protocol.js";
import { OMIT_LAYOUT } from "./fixtures/omit-node-child.js";

const TSX_ENV = { ...process.env, NODE_OPTIONS: `--import ${import.meta.resolve("tsx")}` };

/** The executor-shaped parent side: admit the transferred port by shape, then round-trip. */
async function controlRoundTrip(worker: WorkerHandle, value: unknown): Promise<unknown> {
  const port = await new Promise<ControlPort>((resolve, reject) => {
    const unsubscribe = worker.subscribe({
      message(message) {
        const candidate = (message as { port?: unknown }).port;
        const adopted = worker.adoptControlPort(candidate);
        if (adopted === undefined) return;
        unsubscribe();
        resolve(adopted);
      },
      error: reject,
    });
  });
  const reply = await new Promise<unknown>((resolve) => {
    const unsubscribe = port.subscribe((message) => {
      unsubscribe();
      resolve(message);
    });
    port.postMessage(value);
  });
  port.close();
  return reply;
}

describe("WorkerFactory and ControlPort", () => {
  it("node: adopts the transferred MessagePort by shape, forwards caller options and exit", async () => {
    const worker = nodeWorkerFactory(
      new URL("./fixtures/control-port-worker.mjs", import.meta.url),
      {
        workerData: { seed: 7 },
      },
    );
    const exits: number[] = [];
    worker.subscribe({ exit: (code) => exits.push(code) });
    expect(worker.adoptControlPort({ postMessage() {} })).toBeUndefined();
    expect(await controlRoundTrip(worker, "ping")).toEqual({ echo: "ping", seed: 7 });
    expect(await worker.terminate()).toBe(1);
    expect(await worker.exit).toBe(1);
    // Pools fail a pending job when a real worker exits; that path needs the forwarded event.
    expect(exits).toEqual([1]);
  });

  it("in-process: the same parent code runs over EventTarget ports with no worker_threads class", async () => {
    const { factory, created } = createInProcessWorkerFactory(({ parentPort, options }) => {
      const [mine, theirs] = EventTargetPort.pair();
      mine.addEventListener("message", (event) => {
        mine.postMessage({
          echo: (event as MessageEvent).data,
          seed: (options.workerData as { seed: number }).seed,
        });
      });
      mine.start();
      parentPort.postMessage({ type: "control-port", port: theirs });
    });
    const url = new URL("file:///virtual/worker.js");
    const worker = factory(url, { workerData: { seed: 9 } });
    let adoptedPort: unknown;
    const original = worker.adoptControlPort;
    const reply = await controlRoundTrip(
      {
        ...worker,
        adoptControlPort(value) {
          adoptedPort = value;
          return original(value);
        },
      },
      "ping",
    );
    expect(reply).toEqual({ echo: "ping", seed: 9 });
    expect(adoptedPort).not.toBeInstanceOf((await import("node:worker_threads")).MessagePort);
    expect(created).toEqual([{ url, options: { workerData: { seed: 9 } } }]);
    expect(await worker.terminate()).toBe(1);
  });

  it("in-process: a throwing body surfaces as error then exit code 1", async () => {
    const { factory } = createInProcessWorkerFactory(() => {
      throw new Error("boom");
    });
    const worker = factory(new URL("file:///virtual/fail.js"), {});
    const events: string[] = [];
    worker.subscribe({
      error: (error) => events.push(`error:${error.message}`),
      exit: (code) => events.push(`exit:${code}`),
    });
    expect(await worker.exit).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(["error:boom", "exit:1"]);
  });
});

describe("SharedByteChannel", () => {
  it.each([
    ["read", "data and EOF"],
    ["read", "destroy"],
    ["write", "drain"],
    ["write", "destroy"],
    ["write", "reader close"],
  ] as const)(
    "keeps a pending %s alive until %s, then releases the worker",
    async (operation, completion) => {
      const channel = SharedByteChannel.create(4);
      const worker = new Worker(
        new URL("./fixtures/shared-channel-wait-child.ts", import.meta.url),
        {
          workerData: { operation, state: channel.state },
          execArgv: ["--import", import.meta.resolve("tsx")],
        },
      );
      let exitCode: number | undefined;
      const exit = new Promise<number>((resolve) =>
        worker.once("exit", (code) => {
          exitCode = code;
          resolve(code);
        }),
      );
      const messages: unknown[] = [];
      worker.on("message", (message) => messages.push(message));
      try {
        expect(await once(worker, "message")).toEqual(["waiting"]);
        // The child has no other referenced handle. An unresolved Atomics.waitAsync
        // alone lets Node exit with code 13 during this idle interval.
        await delay(250);
        expect(exitCode).toBeUndefined();
        if (completion === "data and EOF") {
          await channel.write(Buffer.from("ping"));
          channel.closeWriter();
        } else if (completion === "destroy") {
          worker.postMessage("destroy");
        } else if (completion === "reader close") {
          channel.closeReader();
        } else {
          const bytes = new Uint8Array(8);
          expect(channel.tryRead(bytes.subarray(0, 4))).toBe(4);
          await channel.waitReadable();
          expect(channel.tryRead(bytes.subarray(4))).toBe(4);
          expect(Buffer.from(bytes).toString()).toBe("abcdefgh");
        }
        expect(await exit).toBe(0);
        expect(messages).toEqual([
          "waiting",
          completion === "data and EOF"
            ? "ping"
            : completion === "reader close"
              ? "write EPIPE"
              : operation === "write" && completion === "destroy"
                ? "write after end"
                : "",
        ]);
      } finally {
        await worker.terminate();
        channel.closeReader();
        channel.closeWriter();
      }
    },
  );

  it("serves receiveSync, readAllSync and writeSync to a child on the same thread when data is present", async () => {
    const set = createSharedChannelSet([
      { name: "credential", direction: "to-child" },
      { name: "readiness", direction: "from-child" },
    ]);
    const child = sharedChildChannels(set.init);
    const credential = set.writable("credential");
    await new Promise<void>((resolve) => credential.end("secret", resolve));
    expect(Buffer.from(child.readAllSync("credential")).toString("utf8")).toBe("secret");
    child.writeSync("readiness", "ready\n");
    const readiness = set.readable("readiness");
    child.close("readiness");
    let text = "";
    for await (const chunk of readiness) text += String(chunk);
    expect(text).toBe("ready\n");
  });

  it("rejects a non-power-of-two capacity", () => {
    expect(() => SharedByteChannel.create(1000)).toThrow(RangeError);
  });

  const ENDS_LAYOUT = [
    { name: "in", direction: "to-child" },
    { name: "out", direction: "from-child" },
    { name: "reserved", direction: "to-child" },
  ] as const;

  it("closeChildEnds: parent reads buffered child output then end; parent writes fail with EPIPE", async () => {
    const set = createSharedChannelSet(ENDS_LAYOUT, ["reserved"]);
    const child = sharedChildChannels(set.init);
    child.writeSync("out", "last words");
    closeChildEnds(set.init);
    closeChildEnds(set.init);
    expect(new SharedByteChannel(set.init.channels.in!).readerClosed).toBe(true);
    expect(new SharedByteChannel(set.init.channels.out!).writerClosed).toBe(true);
    let text = "";
    for await (const chunk of set.readable("out")) text += String(chunk);
    expect(text).toBe("last words");
    const input = set.writable("in");
    const failure = new Promise<NodeJS.ErrnoException>((resolve) => input.once("error", resolve));
    input.write("ignored");
    expect(await failure).toMatchObject({ code: "EPIPE" });
  });

  it("closeParentEnds: child reads buffered input then end; child writes fail with EPIPE", async () => {
    const set = createSharedChannelSet(ENDS_LAYOUT, ["reserved"]);
    await new SharedByteChannel(set.init.channels.in!).write(Buffer.from("lifeline"));
    closeParentEnds(set.init);
    expect(new SharedByteChannel(set.init.channels.in!).writerClosed).toBe(true);
    expect(new SharedByteChannel(set.init.channels.out!).readerClosed).toBe(true);
    const child = sharedChildChannels(set.init);
    expect(Buffer.from(child.readAllSync("in")).toString("utf8")).toBe("lifeline");
    expect(child.receiveSync("in", new Uint8Array(4))).toBe(0);
    expect(() => child.writeSync("out", "x")).toThrow(expect.objectContaining({ code: "EPIPE" }));
  });

  it("closeParentEnds wakes a child blocked in writeSync with EPIPE, then its reads end", async () => {
    const set = createSharedChannelSet(ENDS_LAYOUT, ["reserved"]);
    await new SharedByteChannel(set.init.channels.in!).write(Buffer.from("tail"));
    // The pure ring module needs no loader, so the child runs it from an eval worker.
    const worker = new Worker(
      `
      const { parentPort, workerData } = require("node:worker_threads");
      import(workerData.module).then(({ SharedByteChannel }) => {
        const out = new SharedByteChannel(workerData.channels.out);
        const input = new SharedByteChannel(workerData.channels.in);
        parentPort.postMessage("writing");
        let write = "written";
        try { out.writeSync(new Uint8Array(128 * 1024)); } catch (error) { write = error.code; }
        const buffer = new Uint8Array(16);
        let read = "";
        for (let count; (count = input.receiveSync(buffer)) > 0;) {
          read += String.fromCharCode(...buffer.subarray(0, count));
        }
        parentPort.postMessage({ write, read });
      });
    `,
      {
        eval: true,
        workerData: {
          module: new URL("../src/shared-byte-channel.js", import.meta.url).href,
          channels: set.init.channels,
        },
      },
    );
    try {
      expect(await once(worker, "message")).toEqual(["writing"]);
      // The 64 KiB ring fills; the child then blocks in Atomics.wait until the parent ends close.
      await delay(100);
      closeParentEnds(set.init);
      expect(await once(worker, "message")).toEqual([{ write: "EPIPE", read: "tail" }]);
    } finally {
      await worker.terminate();
    }
  });
});

async function checkpointJourney(
  launcher: ProcessLauncher,
  launched: LaunchedProcess,
): Promise<void> {
  expect(await runCheckpointParent(launched, "token-1")).toBe("token-1:ready\n");
  expect(await launched.exit).toMatchObject({ code: 0, signal: null });
  void launcher;
}

describe("ProcessLauncher and ChildChannels", () => {
  it("node: gate, synchronous checkpoint and readiness over inherited descriptors", async () => {
    const launched = nodeProcessLauncher.launch({
      program: {
        kind: "runtime-script",
        path: new URL("./fixtures/checkpoint-node-child.ts", import.meta.url).pathname,
      },
      args: ["token-1"],
      layout: CHECKPOINT_LAYOUT,
      stderr: "pipe",
      env: TSX_ENV,
    });
    let stderr = "";
    launched.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    try {
      await checkpointJourney(nodeProcessLauncher, launched);
    } catch (error) {
      throw new Error(`${String(error)}\n${stderr}`);
    }
  }, 30_000);

  // The child blocks in receiveSync (Atomics.wait) on its own thread until the parent answers.
  it("thread: the same protocol code over shared memory with no descriptor", async () => {
    const launcher = createThreadLauncher();
    const launched = launcher.launch({
      program: {
        kind: "runtime-script",
        path: new URL("./fixtures/checkpoint-thread-child.ts", import.meta.url).pathname,
      },
      args: ["token-1"],
      layout: CHECKPOINT_LAYOUT,
    });
    await checkpointJourney(launcher, launched);
  }, 30_000);

  it("node: terminate sends SIGTERM, waits the grace period, then SIGKILL", async () => {
    const launched = nodeProcessLauncher.launch({
      program: { kind: "executable", path: process.execPath },
      args: [
        "-e",
        'process.on("SIGTERM", () => {}); process.stdout.write("ready\\n"); setInterval(() => {}, 1000);',
      ],
      stdout: "pipe",
    });
    await new Promise<void>((resolve) => launched.stdout!.once("data", () => resolve()));
    const started = Date.now();
    expect(await launched.terminate(300)).toMatchObject({ code: null, signal: "SIGKILL" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(launched.kill("SIGTERM")).toBe(false);
  }, 20_000);

  it("node: a missing executable resolves exit with the spawn error, and exitState agrees", async () => {
    const launched = nodeProcessLauncher.launch({
      program: { kind: "executable", path: "/nonexistent/karst-platform-missing" },
      args: [],
    });
    const exit = await launched.exit;
    expect(exit.error).toMatchObject({ code: "ENOENT" });
    expect(launched.exitState()).toEqual(exit);
    expect(launched.kill("SIGTERM")).toBe(false);
  });

  it("node: an omitted channel keeps its slot reserved; readAllSync reads to end", async () => {
    const launched = nodeProcessLauncher.launch({
      program: {
        kind: "runtime-script",
        path: new URL("./fixtures/omit-node-child.ts", import.meta.url).pathname,
      },
      args: ["child"],
      layout: OMIT_LAYOUT,
      omit: ["reserved"],
      env: TSX_ENV,
    });
    expect(() => launched.writable("reserved")).toThrow(/omitted/u);
    launched.writable("credential").end("secret-value");
    const echo = launched.readable("echo");
    echo.setEncoding("utf8");
    let text = "";
    for await (const chunk of echo) text += chunk as string;
    expect(JSON.parse(text)).toEqual({ credential: "secret-value" });
    expect(launched.exitState()).toBeUndefined();
    expect(await launched.exit).toMatchObject({ code: 0 });
  }, 30_000);

  it("thread: kill terminates the child and reports the signal", async () => {
    const launcher = createThreadLauncher();
    const launched = launcher.launch({
      program: {
        kind: "runtime-script",
        path: new URL("./fixtures/checkpoint-thread-child.ts", import.meta.url).pathname,
      },
      args: ["token-1"],
      layout: CHECKPOINT_LAYOUT,
    });
    // The child waits on its gate forever; nothing is written.
    expect(launched.kill("SIGKILL")).toBe(true);
    expect(await launched.exit).toEqual({ code: null, signal: "SIGKILL" });
    expect(launcher.signals).toEqual([{ processId: launched.processId, signal: "SIGKILL" }]);
  }, 30_000);

  it("node: signal() reports an absent process", () => {
    expect(nodeProcessLauncher.signal(2 ** 22 + 17, "SIGTERM")).toBe(false);
  });
});

// Sandbox policy and cleanup against the production browser-node process host.
import { SharedByteChannel, type SharedChannelSetInit } from "@karst/os/shared-byte-channel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProcessHost } from "../../src/node/host/process-host.js";
import { FakeNodeGuest } from "../../test/fixtures/runtime.js";
import { hostChannel } from "../../test/fixtures/host-channel.js";
import { BrokerRequestError, createBroker, type Broker } from "../../src/runtime/broker.js";
import { createRuntime, type Runtime, type RuntimeEvent } from "../../web/runtime.js";
import {
  allocatePid,
  createStartTime,
  requestOverPort,
  type BrowserProcess,
  type BrokerEvent,
  type ChannelClient,
} from "../../web/protocol.js";
import type { ExitEvent } from "../../src/node/shared/types.js";
import { Request as NodeRequest, Response as NodeResponse } from "../../web/fetch-classes.js";

interface Program {
  readonly worker: FakeNodeGuest;
  readonly context: BrowserProcess & {
    kind: "process" | "thread";
    relay: boolean;
  };
  readonly inbox: unknown[];
  readonly channel: ChannelClient;
  readonly broker: Broker;
}
const ports: MessagePort[] = [];
let runtime: Runtime | undefined;
afterEach(async () => {
  await runtime?.stop(0).catch(() => {});
  runtime = undefined;
  for (const port of ports.splice(0)) port.close();
});
function setup(
  options: {
    failCreate?: boolean;
    locks?: { query(): Promise<{ held?: { name?: string }[] }> };
    lockQuiescenceMs?: number;
    closeStores?: () => Promise<void>;
    hostFetch?: (request: Request, redirect: RequestRedirect) => Promise<Response>;
    relay?: boolean;
    stopError?: Error;
  } = {},
) {
  const workers: FakeNodeGuest[] = [];
  const tags: string[] = [];
  const events: RuntimeEvent[] = [];
  const vfs = { dispose: vi.fn() };
  runtime = createRuntime({
    createProcessHost: (config) => {
      const host = createProcessHost(config);
      return options.stopError === undefined
        ? host
        : {
            ...host,
            async stopWorkers(graceMs) {
              await host.stopWorkers(graceMs);
              throw options.stopError;
            },
          };
    },
    createNodeGuest(cwd, tag) {
      if (options.failCreate && workers.length > 0) throw new Error("no Worker for you");
      const worker = new FakeNodeGuest(cwd);
      workers.push(worker);
      tags.push(tag);
      return worker;
    },
    bootPath: "/.browser-runtime/boot.cjs",
    vfs,
    onEvent: (event) => events.push(event),
    locks: options.locks ?? { query: async () => ({ held: [] }) },
    ...(options.lockQuiescenceMs === undefined
      ? {}
      : { lockQuiescenceMs: options.lockQuiescenceMs }),
    ...(options.closeStores === undefined ? {} : { closeStores: options.closeStores }),
    ...(options.hostFetch === undefined ? {} : { hostFetch: options.hostFetch }),
    ...(options.relay === undefined ? {} : { relay: options.relay }),
  });
  return { runtime, workers, tags, events, vfs };
}
async function program(workers: FakeNodeGuest[], index: number): Promise<Program> {
  const worker = await vi.waitFor(() => {
    const candidate = workers[index];
    if (candidate?.run === undefined) throw new Error("no run");
    return candidate;
  });
  const run = worker.run!.options!.runtime!;
  const data = run.data as { channels: SharedChannelSetInit; relay: boolean };
  const channel = hostChannel(worker);
  return {
    worker,
    context: { ...run.identity, ...data },
    inbox: worker.inbox,
    channel,
    broker: createBroker(channel),
  };
}
async function launchRoot(workers: FakeNodeGuest[]) {
  const root = await runtime!.launchRoot({
    argv: ["node", "/runtime/karst/dist/bin.js", "start"],
    env: { HOME: "/home/karstbox" },
    cwd: "/workspace",
  });
  return { root, rootProcess: await program(workers, workers.length - 1) };
}
const LAYOUT = [
  { name: "control", direction: "to-child" },
  { name: "readiness", direction: "from-child" },
] as const;
function ringSet(): SharedChannelSetInit {
  return {
    layout: LAYOUT,
    channels: {
      control: SharedByteChannel.create(1024).state,
      readiness: SharedByteChannel.create(1024).state,
    },
  };
}
async function launch(
  parent: Program,
  workers: FakeNodeGuest[],
  overrides: Partial<{
    channels: SharedChannelSetInit;
    stdin: "pipe" | "ignore";
    stdout: "pipe" | "ignore";
    stderr: "pipe" | "ignore";
  }> = {},
) {
  const pid = allocatePid(parent.context.pidCounter);
  const index = workers.length;
  const streams = await parent.channel.request("browser-node:launch", {
    pid,
    startTime: createStartTime(),
    argv: ["node", "/runtime/karst/dist/host-child.js", "--serve"],
    env: { CHILD: "1" },
    cwd: "/workspace/app",
    data: { channels: overrides.channels ?? { layout: [], channels: {} } },
    stdin: overrides.stdin ?? "ignore",
    stdout: overrides.stdout ?? "ignore",
    stderr: overrides.stderr ?? "ignore",
  });
  return { pid, streams, child: await program(workers, index) };
}
function eventsOf<T extends string>(inbox: readonly unknown[], tag: T) {
  return inbox.filter(
    (
      message,
    ): message is Extract<BrokerEvent | ExitEvent | { t: "signal"; signal: string }, { t: T }> =>
      typeof message === "object" && message !== null && "t" in message && message.t === tag,
  );
}
async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.catch((error: unknown) => error);
  expect(error).toBeInstanceOf(BrokerRequestError);
  return (error as BrokerRequestError).code;
}

describe("browser runtime guest table", () => {
  it("tags each Worker with its pid, thread and runtime generation, so a restart's pid 1 is another key", async () => {
    const first = setup();
    const { rootProcess } = await launchRoot(first.workers);
    const spawned = await rootProcess.worker.request<{ port: MessagePort }>("browser-node:spawn", {
      target: "file:///runtime/karst/dist/authoring-worker.js",
      env: {},
    });
    ports.push(spawned.port);
    const g = first.runtime.generation;
    expect(first.tags).toEqual([`pid=1&g=${g}`, `pid=1.t1&g=${g}`]);
    expect(first.runtime.guests().map((row) => row.key)).toEqual([`g${g}:p1`, `g${g}:p1.t1`]);
    await first.runtime.stop(0);

    // The page's next runtime (a Restart) starts pid 1 again, under the next generation.
    const second = setup();
    await launchRoot(second.workers);
    expect(second.runtime.generation).toBe(g + 1);
    expect(second.tags).toEqual([`pid=1&g=${g + 1}`]);
    expect(second.runtime.guests().map((row) => row.key)).toEqual([`g${g + 1}:p1`]);
  });

  it("lists a thread from its worker-spawn until its worker-exit, labelled from its entry", async () => {
    const { runtime, workers, events } = setup();
    const { rootProcess } = await launchRoot(workers);
    const g = runtime.generation;
    expect(runtime.guests()).toEqual([
      { key: `g${g}:p1`, kind: "process", pid: 1, label: "Service" },
    ]);
    const thread = await rootProcess.worker.request<{ id: number; port: MessagePort }>(
      "browser-node:spawn",
      { target: "file:///runtime/karst/dist/authoring-worker.js", env: {} },
    );
    ports.push(thread.port);
    expect(events.at(-1)).toMatchObject({ type: "worker-spawn", pid: 1, workerId: 1 });
    expect(runtime.guests()).toContainEqual({
      key: `g${g}:p1.t1`,
      kind: "thread",
      pid: 1,
      label: "Authoring",
    });
    await rootProcess.worker.request("browser-node:terminate", { id: thread.id });
    expect(events.at(-1)).toMatchObject({ type: "worker-exit", pid: 1, workerId: 1 });
    expect(runtime.guests().map((row) => row.key)).toEqual([`g${g}:p1`]);
  });

  it("drops a process and its threads at the process's exit, and labels an unknown entry by its file name", async () => {
    const { runtime, workers } = setup();
    const { rootProcess } = await launchRoot(workers);
    const { pid, child } = await launch(rootProcess, workers);
    const spawned = await child.worker.request<{ port: MessagePort }>("browser-node:spawn", {
      target: "file:///workspace/app/server-entry.mjs?v=2",
      env: {},
    });
    ports.push(spawned.port);
    const g = runtime.generation;
    expect(runtime.guests().map((row) => [row.key, row.label])).toEqual([
      [`g${g}:p1`, "Service"],
      [`g${g}:p${pid}`, "host-child.js"],
      [`g${g}:p${pid}.t1`, "server-entry.mjs"],
    ]);
    child.worker.exits(0);
    await vi.waitFor(() => expect(runtime.guests().map((row) => row.key)).toEqual([`g${g}:p1`]));
  });
});

describe("browser runtime guest monitor", () => {
  const latenessEvents = (worker: FakeNodeGuest) =>
    worker.events
      .map(({ value }) => value as { t?: string; on?: boolean })
      .filter((event) => event.t === "lateness")
      .map((event) => event.on);
  const memoryEvents = (worker: FakeNodeGuest) =>
    worker.events
      .map(({ value }) => value as { t?: string; memory?: unknown })
      .filter((event) => event.t === "memory")
      .map((event) => event.memory);
  const spawnThread = async (parent: Program, target: string) => {
    const spawned = await parent.worker.request<{ id: number; port: MessagePort }>(
      "browser-node:spawn",
      { target, env: {} },
    );
    ports.push(spawned.port);
    return spawned;
  };

  it("starts lateness in every booted guest and each one booted while on, and stops each started one", async () => {
    const { runtime, workers } = setup();
    const { rootProcess } = await launchRoot(workers);
    await spawnThread(rootProcess, "file:///runtime/karst/dist/authoring-worker.js");
    const g = runtime.generation;
    expect(runtime.lateness()).toBeUndefined();
    runtime.setLateness(true);
    runtime.setLateness(true);
    expect(workers.map(latenessEvents)).toEqual([[true], [true]]);
    expect([...runtime.lateness()!.keys()]).toEqual([`g${g}:p1`, `g${g}:p1.t1`]);

    // A process and a thread started while lateness runs get a start once booted.
    const { child } = await launch(rootProcess, workers);
    await spawnThread(child, "file:///workspace/app/server-entry.mjs");
    expect(workers.map(latenessEvents)).toEqual([[true], [true], [true], [true]]);

    runtime.setLateness(false);
    runtime.setLateness(false);
    expect(workers.map(latenessEvents)).toEqual([
      [true, false],
      [true, false],
      [true, false],
      [true, false],
    ]);
    expect(runtime.lateness()).toBeUndefined();
    // Off: a guest booted now gets nothing.
    await spawnThread(rootProcess, "file:///runtime/karst/dist/pi-worker.js");
    expect(latenessEvents(workers.at(-1)!)).toEqual([]);
  });

  it("keeps each started guest's last well-formed report, drops the rest, and forgets an ended guest", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { runtime, workers } = setup();
      const { rootProcess } = await launchRoot(workers);
      const thread = await spawnThread(
        rootProcess,
        "file:///runtime/karst/dist/authoring-worker.js",
      );
      const g = runtime.generation;
      const report = (worker: FakeNodeGuest, value: unknown) =>
        worker.request("browser-node:lateness", value);
      // Before a start, a report is dropped.
      await report(workers[0]!, { worstMs: 9 });
      vi.setSystemTime(1_000);
      runtime.setLateness(true);
      expect(Object.fromEntries(runtime.lateness()!)).toEqual({
        [`g${g}:p1`]: { since: 1_000 },
        [`g${g}:p1.t1`]: { since: 1_000 },
      });
      vi.setSystemTime(3_000);
      await report(workers[0]!, { worstMs: 12 });
      for (const bad of [{ worstMs: -1 }, { worstMs: 1.5 }, { worstMs: 3, extra: 1 }, null, 7])
        await report(workers[1]!, bad);
      expect(Object.fromEntries(runtime.lateness()!)).toEqual({
        [`g${g}:p1`]: { since: 1_000, worstMs: 12, at: 3_000 },
        [`g${g}:p1.t1`]: { since: 1_000 },
      });
      await rootProcess.worker.request("browser-node:terminate", { id: thread.id });
      expect([...runtime.lateness()!.keys()]).toEqual([`g${g}:p1`]);
      // A stop forgets every report; a later start begins again.
      runtime.setLateness(false);
      runtime.setLateness(true);
      expect(Object.fromEntries(runtime.lateness()!)).toEqual({ [`g${g}:p1`]: { since: 3_000 } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("pushes each measured guest its process's sum and its own bytes, with the page's heap limit", async () => {
    const { runtime, workers } = setup();
    const { rootProcess } = await launchRoot(workers);
    await spawnThread(rootProcess, "file:///runtime/karst/dist/authoring-worker.js");
    const { pid } = await launch(rootProcess, workers);
    const g = runtime.generation;
    runtime.pushMemory(
      new Map([
        [`g${g}:p1`, 100],
        [`g${g}:p1.t1`, 1_000],
        // A thread of pid 1 that has since exited still counted in its process at the measurement.
        [`g${g}:p1.t9`, 10],
        // An earlier runtime's Worker, the page and SQLite are no guest's.
        [`g${g - 1}:p1`, 5],
        ["page", 7],
        ["sqlite", 3],
      ]),
      4_000,
    );
    expect(workers.map(memoryEvents)).toEqual([
      [{ rss: 1_110, heapUsed: 100, heapLimit: 4_000 }],
      [{ rss: 1_110, heapUsed: 1_000, heapLimit: 4_000 }],
      // The child the measurement did not name keeps its figure.
      [],
    ]);
    runtime.pushMemory(new Map([[`g${g}:p${pid}`, 50]]), undefined);
    expect(memoryEvents(workers[2]!)).toEqual([{ rss: 50, heapUsed: 50 }]);
  });
});

describe("browser runtime sandbox policy", () => {
  it.each(["channel", "HTTP"])(
    "publishes %s only after its registration reply is posted",
    async (kind) => {
      const { workers, events } = setup();
      const { rootProcess } = await launchRoot(workers);
      const request = kind === "channel" ? "karst:channel.listen" : "karst:http.serve";
      const args =
        kind === "channel" ? { address: "/control.sock" } : { host: "127.0.0.1", port: 4100 };
      const connect = () =>
        kind === "channel"
          ? runtime!.connectChannel("/control.sock")
          : runtime!.connectHttp("127.0.0.1", 4100);
      const published = kind === "channel" ? "channel-listen" : "http-serve";
      const registration = await rootProcess.worker.requests.get(request)!(args);
      if ("error" in registration) throw registration.error;
      expect(events.filter((event) => event.type === published)).toEqual([]);
      expect(() => connect()).toThrow(
        expect.objectContaining({ code: kind === "channel" ? "ENOENT" : "ECONNREFUSED" }),
      );
      rootProcess.worker.inbox.push({ reply: request, value: registration.value });
      registration.afterReply?.(true);
      expect(events.filter((event) => event.type === published)).toHaveLength(1);
      const link = connect();
      ports.push(link.port);
      const tag = kind === "channel" ? "accept" : "http";
      const accepted = eventsOf(rootProcess.inbox, tag)[0]!;
      ports.push(accepted.port);
      expect(rootProcess.inbox.indexOf(accepted)).toBeGreaterThan(
        rootProcess.inbox.findIndex(
          (value) =>
            typeof value === "object" &&
            value !== null &&
            "reply" in value &&
            value.reply === request,
        ),
      );
    },
  );

  it.each(["channel", "HTTP"])(
    "releases an unpublished %s reservation when its reply fails",
    async (kind) => {
      const { workers, events } = setup();
      const { rootProcess } = await launchRoot(workers);
      const request = kind === "channel" ? "karst:channel.listen" : "karst:http.serve";
      const args =
        kind === "channel" ? { address: "/control.sock" } : { host: "127.0.0.1", port: 4100 };
      const published = kind === "channel" ? "channel-listen" : "http-serve";
      const register = rootProcess.worker.requests.get(request)!;
      const registration = await register(args);
      if ("error" in registration) throw registration.error;
      await expect(Promise.resolve().then(() => register(args))).rejects.toMatchObject({
        code: "EADDRINUSE",
      });
      registration.afterReply?.(false);
      expect(events.filter((event) => event.type === published)).toEqual([]);
      expect(runtime!.registries()).toMatchObject({ channels: 0, http: 0 });
      await expect(rootProcess.worker.request(request, args)).resolves.toBeDefined();
      expect(events.filter((event) => event.type === published)).toHaveLength(1);
    },
  );

  it("tells every process and thread that the runtime has a guest network relay", async () => {
    const { workers } = setup({ relay: true });
    const { rootProcess } = await launchRoot(workers);
    const { child } = await launch(rootProcess, workers);
    const threadReply = await child.worker.request<{ port: MessagePort }>("browser-node:spawn", {
      target: "file:///runtime/thread.mjs",
      env: {},
      output: "page",
    });
    ports.push(threadReply.port);
    const thread = await program(workers, workers.length - 1);
    expect([rootProcess.context.relay, child.context.relay, thread.context.relay]).toEqual([
      true,
      true,
      true,
    ]);
    for (const worker of workers)
      expect(worker.run?.options?.initializer).toEqual({
        target: "/.browser-runtime/boot.cjs",
        module: "cjs",
      });
  });

  it("on exit closes ring ends, reports exit to the parent and drops registry rows", async () => {
    const { workers, events } = setup();
    const { rootProcess } = await launchRoot(workers);
    const channels = ringSet();
    const { pid, child } = await launch(rootProcess, workers, { channels });
    const { child: peer } = await launch(rootProcess, workers);
    await child.broker.request("channel.listen", { address: "/workspace/.karst/control.sock" });
    await child.broker.request("http.serve", { host: "127.0.0.1", port: 4100 });
    const connected = await peer.broker.request("channel.connect", {
      address: "/workspace/.karst/control.sock",
    });
    ports.push(connected.port);
    expect(runtime!.registries()).toMatchObject({ channels: 1, http: 1 });

    const readiness = new SharedByteChannel(channels.channels.readiness!);
    new SharedByteChannel(child.context.channels.channels.readiness!).writeSync(
      new TextEncoder().encode("ready"),
    );
    child.worker.exits(3);

    await vi.waitFor(() =>
      expect(eventsOf(rootProcess.inbox, "exit")).toEqual([
        { t: "exit", pid, code: 3, signal: null },
      ]),
    );
    // Every pair with the dead process learns it through `peer-gone`, naming its broker endpoint.
    expect(eventsOf(peer.inbox, "peer-gone")).toEqual([
      { t: "peer-gone", endpoint: connected.peer },
    ]);
    expect(eventsOf(rootProcess.inbox, "peer-gone")).toEqual([
      { t: "peer-gone", endpoint: connected.peer },
    ]);
    // From-child: the buffered bytes, then end-of-stream. To-child: the parent's writes fail.
    const bytes = new Uint8Array(16);
    expect(new TextDecoder().decode(bytes.subarray(0, readiness.receiveSync(bytes)))).toBe("ready");
    expect(readiness.receiveSync(bytes)).toBe(0);
    expect(() =>
      new SharedByteChannel(channels.channels.control!).tryWrite(new Uint8Array([1])),
    ).toThrow(expect.objectContaining({ code: "EPIPE" }));
    expect(runtime!.registries()).toMatchObject({ processes: 2, channels: 0, http: 0 });
    expect(events).toContainEqual({
      type: "http-unserve",
      pid,
      serverId: 1,
      host: "127.0.0.1",
      port: 4100,
    });
    expect(
      await refusal(
        peer.broker.request("channel.connect", { address: "/workspace/.karst/control.sock" }),
      ),
    ).toBe("ENOENT");
    expect(
      await refusal(peer.broker.request("http.connect", { host: "127.0.0.1", port: 4100 })),
    ).toBe("ECONNREFUSED");
    expect(
      await rootProcess.channel.request("browser-node:signal", { pid, signal: "SIGTERM" }),
    ).toBe(false);
  });

  it("terminates a Worker whose program returned and ends its children's lifeline when it exits", async () => {
    const { workers } = setup();
    const { rootProcess } = await launchRoot(workers);
    const { child: parent } = await launch(rootProcess, workers);
    const channels = ringSet();
    const { pid, child } = await launch(parent, workers, { channels });
    expect(child.context.ppid).toBe(parent.context.pid);
    const control = new SharedByteChannel(channels.channels.control!);
    control.writeSync(new Uint8Array([1, 2]));

    parent.worker.returns(0);
    await vi.waitFor(() =>
      expect(eventsOf(rootProcess.inbox, "exit")).toEqual([
        { t: "exit", pid: parent.context.pid, code: 0, signal: null },
      ]),
    );
    expect(parent.worker.terminated).toBe(true);
    // The orphan keeps running; its to-child channels end after the buffered bytes.
    expect(child.worker.terminated).toBe(false);
    const childControl = new SharedByteChannel(child.context.channels.channels.control!);
    const buffer = new Uint8Array(4);
    expect(childControl.receiveSync(buffer)).toBe(2);
    expect(childControl.receiveSync(buffer)).toBe(0);
    expect(() =>
      new SharedByteChannel(child.context.channels.channels.readiness!).tryWrite(
        new Uint8Array([1]),
      ),
    ).toThrow(expect.objectContaining({ code: "EPIPE" }));
    expect(
      await rootProcess.channel.request("browser-node:signal", { pid, signal: "SIGHUP" }),
    ).toBe(true);
  });

  it("joins channel connections and HTTP requests, refusing taken and absent addresses", async () => {
    const { workers, events } = setup();
    const { rootProcess } = await launchRoot(workers);
    const { pid, child } = await launch(rootProcess, workers);
    const { listenerId } = await child.broker.request("channel.listen", { address: "/a.sock" });
    expect(
      await refusal(rootProcess.broker.request("channel.listen", { address: "/a.sock" })),
    ).toBe("EADDRINUSE");
    expect(
      await refusal(rootProcess.broker.request("channel.connect", { address: "/b.sock" })),
    ).toBe("ENOENT");

    const connected = await rootProcess.broker.request("channel.connect", { address: "/a.sock" });
    ports.push(connected.port);
    expect(connected.peerPid).toBe(pid);
    // Registrations and joins are reported to the page (refused ones are not).
    expect(
      events.filter((event) => event.type === "channel-listen" || event.type === "channel-connect"),
    ).toEqual([
      { type: "channel-listen", pid, address: "/a.sock" },
      { type: "channel-connect", pid: 1, address: "/a.sock", peerPid: pid },
    ]);
    const [accept] = await vi.waitFor(() => {
      const found = eventsOf(child.inbox, "accept");
      if (found.length === 0) throw new Error("no accept yet");
      return found;
    });
    expect(accept).toMatchObject({ listenerId, connectionId: connected.connectionId, peerPid: 1 });
    expect(connected.peer).not.toBe(accept!.peer);
    // One counter pair, shared by both ends.
    Atomics.add(new Int32Array(connected.counts), 0, 1);
    expect(Atomics.load(new Int32Array(accept!.counts), 0)).toBe(1);
    ports.push(accept!.port);
    const delivered = new Promise((resolve) => {
      accept!.port.onmessage = ({ data }) => resolve(data);
    });
    connected.port.postMessage({ t: "end" });
    expect(await delivered).toEqual({ t: "end" });

    expect(await refusal(rootProcess.broker.request("channel.unlisten", { listenerId }))).toBe(
      "ENOENT",
    );
    await child.broker.request("channel.unlisten", { listenerId });
    expect(
      await refusal(rootProcess.broker.request("channel.connect", { address: "/a.sock" })),
    ).toBe("ENOENT");

    const serving = await child.broker.request("http.serve", { host: "127.0.0.1", port: 3000 });
    expect(serving.port).toBe(3000);
    // Every loopback name keys the one interface, as runtime fetch routes them.
    for (const host of [
      "localhost",
      "localhost.",
      "app.localhost",
      "127.4.5.6",
      "::1",
      "[::1]",
      "::ffff:127.0.0.1",
      "::",
      "",
    ]) {
      expect(
        await refusal(rootProcess.broker.request("http.serve", { host, port: 3000 })),
        host,
      ).toBe("EADDRINUSE");
    }
    const assigned = await rootProcess.broker.request("http.serve", { host: "127.0.0.1", port: 0 });
    expect(assigned.port).toBeGreaterThanOrEqual(49_152);
    expect(events).toContainEqual({
      type: "http-serve",
      pid,
      serverId: serving.serverId,
      host: "127.0.0.1",
      port: 3000,
    });
    expect(
      await refusal(rootProcess.broker.request("http.connect", { host: "127.0.0.1", port: 3001 })),
    ).toBe("ECONNREFUSED");
    expect(() => runtime!.connectHttp("127.0.0.1", 3001)).toThrow(
      expect.objectContaining({ code: "ECONNREFUSED" }),
    );

    const request = await rootProcess.broker.request("http.connect", {
      host: "localhost",
      port: 3000,
    });
    ports.push(request.port);
    const fromPage = runtime!.connectHttp("127.0.0.1", 3000);
    ports.push(fromPage.port);
    expect([request.peerPid, fromPage.peerPid]).toEqual([pid, pid]);
    // Each request pair is reported with its caller (0: the page) and the serving process.
    expect(events.filter((event) => event.type === "http-connect")).toEqual([
      { type: "http-connect", pid: 1, serverPid: pid, host: "127.0.0.1", port: 3000 },
      { type: "http-connect", pid: 0, serverPid: pid, host: "127.0.0.1", port: 3000 },
    ]);
    const httpEvents = await vi.waitFor(() => {
      const found = eventsOf(child.inbox, "http");
      if (found.length < 2) throw new Error("requests not delivered");
      return found;
    });
    expect(httpEvents.map((event) => [event.serverId, event.peerPid])).toEqual([
      [serving.serverId, 1],
      [serving.serverId, 0],
    ]);
    // The page's own request names peer endpoint 0; both callers watch the serving endpoint.
    expect(httpEvents.map((event) => event.peer)).toEqual([accept!.peer, 0]);
    expect(request.peer).toBe(connected.peer);
    expect(httpEvents.every((event) => event.counts instanceof SharedArrayBuffer)).toBe(true);
    for (const event of httpEvents) ports.push(event.port);

    await child.broker.request("http.unserve", { serverId: serving.serverId });
    expect(
      await refusal(rootProcess.broker.request("http.connect", { host: "127.0.0.1", port: 3000 })),
    ).toBe("ECONNREFUSED");

    // The page's own link reports its server's end, also to a watch made after it.
    const gone: string[] = [];
    fromPage.watch(() => gone.push("before"));
    child.worker.exits(0);
    await vi.waitFor(() => expect(gone).toEqual(["before"]));
    fromPage.watch(() => gone.push("after"));
    const off = fromPage.watch(() => gone.push("unsubscribed"));
    off();
    await Promise.resolve();
    expect(gone).toEqual(["before", "after"]);
  });

  it("answers the fetch op with the page's network over a request pair", async () => {
    const seen: string[] = [];
    const { workers } = setup({
      hostFetch: async (request, redirect) => {
        seen.push(`${request.method} ${request.url} ${redirect} ${await request.text()}`);
        return new NodeResponse("from the page", { status: 201 });
      },
    });
    const { rootProcess } = await launchRoot(workers);
    const end = await rootProcess.broker.request("fetch", { redirect: "error" });
    ports.push(end.port);
    expect([end.peerPid, end.peer]).toEqual([0, 0]);
    const response = await requestOverPort(
      { port: end.port, counts: end.counts, watch: () => () => {} },
      new NodeRequest("https://api.openai.com/v1/responses", { method: "POST", body: "payload" }),
    );
    expect([response.status, await response.text()]).toEqual([201, "from the page"]);
    expect(seen).toEqual(["POST https://api.openai.com/v1/responses error payload"]);
    expect(
      await refusal(
        rootProcess.broker.request("fetch", { redirect: "sideways" as RequestRedirect }),
      ),
    ).toBe("EINVAL");
  });

  it("posts the service process's photo requests to the page's route, and no other process's", async () => {
    const fetch = vi.fn(async () =>
      NodeResponse.json({ refused: "hourly-limit" }, { status: 429 }),
    );
    vi.stubGlobal("fetch", fetch);
    try {
      const { workers } = setup();
      const { rootProcess } = await launchRoot(workers);
      const { child } = await launch(rootProcess, workers);
      const photos = { operation: "search", body: '{"query":"door","count":2}' } as const;
      expect(await rootProcess.broker.request("photos", photos)).toEqual({
        status: 429,
        body: '{"refused":"hourly-limit"}',
      });
      expect(fetch.mock.calls).toEqual([
        ["/host/photos/search", expect.objectContaining({ method: "POST", body: photos.body })],
      ]);
      expect(await refusal(child.broker.request("photos", photos))).toBe("EACCES");
      for (const malformed of [
        { operation: "../relay", body: "{}" },
        { operation: "search", body: {} },
      ])
        expect(await refusal(rootProcess.broker.request("photos", malformed as never))).toBe(
          "EINVAL",
        );
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("SIGTERMs the root process, then terminates every process and thread, clears the registries and disposes the VFS", async () => {
    const held = [{ name: "karst/mutation-lease/workspace" }, { name: "other/lock" }];
    let queries = 0;
    const { workers, vfs } = setup({
      locks: {
        async query() {
          queries += 1;
          return { held: queries < 3 ? held : held.slice(1) };
        },
      },
    });
    const { root, rootProcess } = await launchRoot(workers);
    const { child } = await launch(rootProcess, workers);
    const spawned = await child.worker.request<{ port: MessagePort }>("browser-node:spawn", {
      target: "file:///runtime/w.js",
      env: {},
      argv: [],
      output: "page",
    });
    ports.push(spawned.port);
    const thread = await program(workers, workers.length - 1);
    await child.broker.request("channel.listen", { address: "/control.sock" });
    await rootProcess.broker.request("http.serve", { host: "127.0.0.1", port: 3000 });

    // The root process ignores SIGTERM: the grace ends and it is killed.
    await runtime!.stop(20);
    expect(eventsOf(rootProcess.inbox, "signal")).toEqual([{ t: "signal", signal: "SIGTERM" }]);
    expect(await root.exited).toEqual({ code: null, signal: "SIGKILL" });
    expect(workers.map((worker) => worker.terminated)).toEqual([true, true, true]);
    expect(thread.worker.terminated).toBe(true);
    expect(runtime!.registries()).toEqual({ processes: 0, endpoints: 0, channels: 0, http: 0 });
    expect(runtime!.processes()).toEqual([]);
    expect(vfs.dispose).toHaveBeenCalledTimes(1);
    expect(queries).toBe(3);
    await expect(runtime!.launchRoot({ argv: ["node", "/x.js"], cwd: "/" })).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
    });
  });

  it("closes the durable stores after every Worker ended and before lock quiescence", async () => {
    // The storage-backed folders' Worker holds `karst/folder/` locks until its stores close.
    let open = true;
    const order: string[] = [];
    const { workers, vfs } = setup({
      closeStores: async () => {
        order.push(
          `close: ${workers.every((worker) => worker.terminated)} ${vfs.dispose.mock.calls.length}`,
        );
        open = false;
      },
      locks: {
        async query() {
          order.push(`query: ${open}`);
          return { held: open ? [{ name: "karst/folder/root/pi" }] : [] };
        },
      },
    });
    await launchRoot(workers);
    await runtime!.stop(0);
    expect(order).toEqual(["close: true 1", "query: false"]);
  });

  it("fails stop after lock quiescence when the durable stores fail to close", async () => {
    let queried = false;
    const { workers } = setup({
      closeStores: async () => {
        throw new Error("folder close failed: EIO");
      },
      locks: {
        async query() {
          queried = true;
          return { held: [] };
        },
      },
    });
    await launchRoot(workers);
    await expect(runtime!.stop(0)).rejects.toThrow("folder close failed: EIO");
    expect(queried).toBe(true);
  });

  it("closes the stores and quiesces locks when the VFS disposal fails, then fails stop with it", async () => {
    let closed = false;
    let queried = false;
    const { workers, vfs } = setup({
      closeStores: async () => {
        closed = true;
      },
      locks: {
        async query() {
          queried = true;
          return { held: [] };
        },
      },
    });
    vfs.dispose.mockRejectedValueOnce(new Error("flush failed"));
    await launchRoot(workers);
    await expect(runtime!.stop(0)).rejects.toThrow("flush failed");
    expect(closed).toBe(true);
    expect(queried).toBe(true);
  });

  it("fails with a coded error when a karst Web Lock outlives teardown", async () => {
    const { workers } = setup({
      lockQuiescenceMs: 30,
      locks: { query: async () => ({ held: [{ name: "karst/activation/1:2" }] }) },
    });
    await launchRoot(workers);
    await expect(runtime!.stop(0)).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      cause: expect.objectContaining({
        message: expect.stringContaining("karst/activation/1:2"),
      }),
    });
  });
  it("refuses a signal the runtime cannot deliver", async () => {
    const { workers } = setup();
    const { rootProcess } = await launchRoot(workers);
    const { pid } = await launch(rootProcess, workers);
    await expect(
      rootProcess.channel.request("browser-node:signal", { pid, signal: "SIGUSR1" }),
    ).rejects.toMatchObject({
      code: "EINVAL",
      message: expect.stringContaining("KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE"),
    });
  });
  it("wraps a page launch failure after host cleanup while retaining its cause", async () => {
    const { workers } = setup({ failCreate: true });
    await launchRoot(workers);
    await expect(runtime!.launch({ argv: ["node", "/x.js"], cwd: "/" })).rejects.toMatchObject({
      code: "KST_BROWSER_RUNTIME_SUPERVISOR_FAILED",
      params: { reason: "launch-failed" },
      cause: { message: "no Worker for you" },
    });
    expect(runtime!.registries()).toMatchObject({ processes: 1, endpoints: 1 });
  });

  it("still closes stores and quiesces locks when host teardown fails", async () => {
    let closed = false;
    let queried = false;
    const error = new Error("host teardown failed");
    const { workers, vfs } = setup({
      stopError: error,
      closeStores: async () => {
        closed = true;
      },
      locks: {
        async query() {
          queried = true;
          return { held: [] };
        },
      },
    });
    await launchRoot(workers);
    await expect(runtime!.stop(0)).rejects.toBe(error);
    expect(vfs.dispose).toHaveBeenCalledTimes(1);
    expect(closed).toBe(true);
    expect(queried).toBe(true);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createProcessHost,
  type ProcessHost,
  type ProcessHostOptions,
  type HostEvent,
} from "../src/node/host/process-host";
import { allocatePid } from "../src/node/shared/shared.js";
import { FakeNodeGuest } from "./fixtures/runtime";

const hosts: ProcessHost[] = [];
const ports: MessagePort[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stopWorkers(0)));
  for (const port of ports.splice(0)) port.close();
});
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
function setup(
  extra: Partial<ProcessHostOptions> = {},
  factory?: (cwd: string, index: number) => FakeNodeGuest,
) {
  const workers: FakeNodeGuest[] = [];
  const events: HostEvent[] = [];
  const host = createProcessHost({
    createNodeGuest(cwd) {
      const worker = factory?.(cwd, workers.length) ?? new FakeNodeGuest(cwd);
      workers.push(worker);
      return worker;
    },
    onEvent: (event) => events.push(event),
    ...extra,
  });
  hosts.push(host);
  return { host, workers, events };
}
async function root(host: ProcessHost) {
  return host.launchRoot({ argv: ["node", "/root.cjs"], cwd: "/work", env: { ROOT: "1" } });
}
function messages(worker: FakeNodeGuest, t: string) {
  return worker.inbox.filter((m) => (m as { t?: string })?.t === t);
}
interface RealmReply {
  id: number;
  pid: number;
  threadId: number;
  port: MessagePort;
  counts: SharedArrayBuffer;
}
async function realm(parent: FakeNodeGuest, extra: object = {}) {
  const reply = await parent.request<RealmReply>("browser-node:spawn", {
    target: "file:///child.cjs",
    env: { CURRENT: "copied" },
    ...extra,
  });
  ports.push(reply.port);
  return reply;
}
function launchArgs(host: ProcessHost) {
  return {
    pid: allocatePid(host.pidCounter),
    startTime: "99",
    argv: ["node", "/child.cjs"],
    env: {},
    cwd: "/work",
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  } as const;
}

describe("production process host: identity and initializer context", () => {
  it("runs every process, spawned child and nested thread with one identity owner and prepared initializer", async () => {
    const prepared: string[] = [];
    const { host, workers, events } = setup({
      prepareRun(request, parent) {
        prepared.push(request.kind);
        return {
          target: request.target,
          module: request.module,
          initializer: { target: "/init.cjs", module: "cjs" },
          data: { parent: parent?.pid, values: new Map([["shared", new SharedArrayBuffer(4)]]) },
        };
      },
    });
    const main = await root(host);
    const thread = await realm(workers[0]);
    const nested = await realm(workers[1]);
    const child = { pid: allocatePid(host.pidCounter) };
    await workers[1].request("browser-node:launch", {
      ...launchArgs(host),
      pid: child.pid,
      env: { CURRENT: "copied" },
    });
    const childThread = await realm(workers[3]);
    expect([main.pid, thread.pid, nested.pid, child.pid, childThread.pid]).toEqual([1, 1, 1, 2, 2]);
    expect([thread.threadId, nested.threadId, childThread.threadId]).toEqual([1, 2, 1]);
    expect(host.processes().map((p) => [p.pid, p.ppid, p.threads])).toEqual([
      [1, 0, [1, 2]],
      [2, 1, [1]],
    ]);
    expect(workers.map((w) => w.run?.options?.runtime?.identity)).toEqual([
      expect.objectContaining({ pid: 1, ppid: 0, kind: "process" }),
      expect.objectContaining({ pid: 1, ppid: 0, kind: "thread" }),
      expect.objectContaining({ pid: 1, ppid: 0, kind: "thread" }),
      expect.objectContaining({ pid: 2, ppid: 1, kind: "process" }),
      expect.objectContaining({ pid: 2, ppid: 1, kind: "thread" }),
    ]);
    expect(workers[3].run?.options?.thread).toBeUndefined();
    expect(workers[1].run?.options).toMatchObject({
      env: { CURRENT: "copied" },
      argv: ["node", "/child.cjs"],
      initializer: { target: "/init.cjs", module: "cjs" },
      thread: { threadId: 1, counts: thread.counts },
    });
    expect(workers[1].run?.options?.runtime?.data).toMatchObject({ values: expect.any(Map) });
    expect(prepared).toEqual(["launch", "thread", "thread", "launch", "thread"]);
    expect(events.filter((e) => e.type === "worker-spawn").map((e) => [e.pid, e.workerId])).toEqual(
      [
        [1, 1],
        [1, 2],
        [2, 1],
      ],
    );
  });

  it("refuses a start once stopping, before consuming a pid or creating a Worker", async () => {
    const { host, workers } = setup();
    await root(host);
    await host.stopWorkers(0);
    await expect(host.launch({ argv: ["node", "/child.cjs"], cwd: "/" })).rejects.toMatchObject({
      code: "EAGAIN",
    });
    expect(workers).toHaveLength(1);
    expect(allocatePid(host.pidCounter)).toBe(2);
  });

  it("uses prepared module selection while preserving original argv", async () => {
    const { host, workers } = setup({
      prepareRun(request) {
        return { target: "/lowered.mjs", module: "esm", data: request.data };
      },
    });
    await root(host);
    expect(workers[0].run).toMatchObject({
      module: "esm",
      path: "/lowered.mjs",
      options: { argv: ["node", "/root.cjs"] },
    });
  });
});

describe("production process host: reply and exit ordering", () => {
  it("posts launch and thread replies before execution and immediate exit", async () => {
    const { host, workers } = setup({}, (cwd, i) => new FakeNodeGuest(cwd, i ? 4 : undefined));
    await root(host);
    await workers[0].request("browser-node:launch", launchArgs(host));
    await realm(workers[0]);
    await vi.waitFor(() =>
      expect(
        messages(workers[0], "realm").filter((m) => (m as { type: string }).type === "exit"),
      ).toHaveLength(1),
    );
    const order = workers[0].inbox.map(
      (m) => (m as { reply?: string; t?: string }).reply ?? (m as { t?: string }).t,
    );
    expect(order.indexOf("browser-node:launch")).toBeLessThan(order.indexOf("exit"));
    expect(order.indexOf("browser-node:spawn")).toBeLessThan(order.lastIndexOf("realm"));
    expect(messages(workers[0], "exit")).toContainEqual(expect.objectContaining({ code: 4 }));
  });

  it("holds failed initialization cleanup behind the actual error reply", async () => {
    const failure = Object.assign(new Error("allocation refused"), {
      code: "EMBEDDER_INIT",
      metadata: { any: [1, 2] },
    });
    const { host, workers } = setup({
      createNodeGuest(cwd) {
        if (workers.length) throw failure;
        const w = new FakeNodeGuest(cwd);
        workers.push(w);
        return w;
      },
    });
    await root(host);
    await expect(workers[0].request("browser-node:launch", launchArgs(host))).rejects.toBe(failure);
    const order = workers[0].inbox.map(
      (m) => (m as { reply?: string; t?: string }).reply ?? (m as { t?: string }).t,
    );
    expect(order.indexOf("browser-node:launch")).toBeLessThan(order.indexOf("exit"));
    expect(messages(workers[0], "exit")).toContainEqual(
      expect.objectContaining({
        error: { code: "EMBEDDER_INIT", message: "allocation refused", metadata: { any: [1, 2] } },
      }),
    );
    expect(host.registries()).toEqual({ processes: 1, endpoints: 1 });
  });

  it("does not run a realm whose transferred reply fails", async () => {
    const { host, workers } = setup();
    await root(host);
    await expect(
      workers[0].request("browser-node:spawn", { target: "/child.cjs", env: {} }, false),
    ).rejects.toThrow("reply could not be posted");
    expect(workers[1].run).toBeUndefined();
    await vi.waitFor(() => expect(host.processes()[0].threads).toEqual([]));
    expect(workers[1].terminated).toBe(true);
  });

  it("terminates pending process and thread initialization and waits their cleanup", async () => {
    const { host, workers } = setup({}, (cwd, i) => new FakeNodeGuest(cwd, undefined, i > 0));
    await root(host);
    const launch = workers[0]
      .request("browser-node:launch", launchArgs(host))
      .catch((error) => error);
    const thread = realm(workers[0]).catch((error) => error);
    await tick();
    const stopped = host.stopWorkers(0);
    await Promise.all([launch, thread, stopped]);
    expect(workers.every((w) => w.terminated)).toBe(true);
    expect(host.registries()).toEqual({ processes: 0, endpoints: 0 });
  });
});

describe("production process host: signals and teardown", () => {
  it("decodes only signals actually delivered and preserves fd-flush errors over killed state", async () => {
    const { host, workers } = setup();
    await root(host);
    const child = await host.launch({ argv: ["node", "/child.cjs"], cwd: "/" });
    host.signal(child.pid, "SIGTERM");
    workers[1].exits(143);
    expect(await child.exited).toEqual({ code: null, signal: "SIGTERM" });
    const other = await host.launch({ argv: ["node", "/other.cjs"], cwd: "/" });
    workers[2].exits(143);
    expect(await other.exited).toEqual({ code: 143, signal: null });
    const broken = await host.launch({ argv: ["node", "/broken.cjs"], cwd: "/" });
    workers[3].terminateError = Object.assign(new Error("write refused"), {
      code: "ERR_BROWSER_NODE_FD_FLUSH",
    });
    host.signal(broken.pid, "SIGKILL");
    expect(await broken.exited).toEqual({
      code: null,
      signal: null,
      error: { code: "ERR_BROWSER_NODE_FD_FLUSH", message: "write refused" },
    });
  });

  it("runs process and endpoint cleanup before peer-gone, and root alone receives stop grace", async () => {
    const order: string[] = [];
    const { host, workers } = setup({
      processEnding: (p) => order.push(`process:${p.pid}`),
      endpointEnding: (e) => order.push(`endpoint:${e.id}`),
    });
    const main = await root(host);
    const sibling = await host.launch({ argv: ["node", "/sibling.cjs"], cwd: "/" });
    const thread = await realm(workers[1]);
    const stopped = host.stopWorkers(10_000);
    await vi.waitFor(() => expect(messages(workers[0], "signal")).toHaveLength(1));
    expect(messages(workers[1], "signal")).toEqual([]);
    workers[0].exits(143);
    await stopped;
    expect(await main.exited).toEqual({ code: null, signal: "SIGTERM" });
    expect(await sibling.exited).toEqual({ code: null, signal: "SIGKILL" });
    expect(order.indexOf("process:1")).toBeLessThan(order.indexOf("endpoint:1"));
    expect(thread.threadId).toBe(1);
    expect(host.registries()).toEqual({ processes: 0, endpoints: 0 });
  });

  it("cleans a root that never became ready", async () => {
    const { host, workers } = setup({}, (cwd) => new FakeNodeGuest(cwd, undefined, true));
    const launched = root(host).catch((error) => error);
    await host.stopWorkers(0);
    await launched;
    expect(workers[0].terminated).toBe(true);
    expect(host.registries()).toEqual({ processes: 0, endpoints: 0 });
  });
});

describe("production process host: output and launched stdio", () => {
  it("routes native output to the caller and embedder page output to the observer", async () => {
    const { host, workers, events } = setup();
    await root(host);
    await realm(workers[0]);
    await workers[1].write("stdout", "native");
    expect(workers[0].inherited.map((entry) => new TextDecoder().decode(entry.bytes))).toEqual([
      "native",
    ]);
    await realm(workers[0], { output: "page" });
    await workers[2].write("stdout", "page");
    expect(events).toContainEqual({
      type: "output",
      pid: 1,
      workerId: 2,
      stream: "stdout",
      text: "page",
    });
    expect(workers[0].inherited).toHaveLength(1);
  });

  it("preserves UTF-8 code points split across page output and stderr-tail chunks", async () => {
    const { host, workers, events } = setup();
    await root(host);
    const child = await realm(workers[0], { output: "page" });
    const bytes = new TextEncoder().encode("€😀");
    for (const byte of bytes) {
      await workers[1].writeBytes("stdout", new Uint8Array([byte]));
      await workers[1].writeBytes("stderr", new Uint8Array([byte]));
    }
    workers[1].returns(1);
    await vi.waitFor(() =>
      expect(messages(workers[0], "realm")).toContainEqual(
        expect.objectContaining({ id: child.id, type: "exit", stderrTail: "€😀" }),
      ),
    );
    const text = (stream: string) =>
      events
        .filter((e) => e.type === "output" && e.stream === stream)
        .map((e) => (e.type === "output" ? e.text : ""))
        .join("");
    expect(text("stdout")).toBe("€😀");
    expect(text("stderr")).toBe("€😀");
  });

  it("preserves generic initializer errors in native realm events", async () => {
    const { host, workers } = setup();
    await root(host);
    const thread = await realm(workers[0]);
    workers[1].terminateError = Object.assign(new Error("initializer refused"), {
      code: "CUSTOM_INIT",
      metadata: { data: new Map([["a", 4]]) },
    });
    workers[1].terminate();
    await vi.waitFor(() =>
      expect(messages(workers[0], "realm")).toContainEqual(
        expect.objectContaining({
          id: thread.id,
          type: "error",
          code: "CUSTOM_INIT",
          metadata: { data: new Map([["a", 4]]) },
        }),
      ),
    );
  });

  it("pipes, inherits and ignores a launched child's stdio, and ends output only after the last byte", async () => {
    const { host, workers, events } = setup();
    await root(host);
    const pid = allocatePid(host.pidCounter);
    const reply = await workers[0].request<{
      stdin: WritableStream<Uint8Array>;
      stdout: ReadableStream<Uint8Array>;
    }>("browser-node:launch", {
      ...launchArgs(host),
      pid,
      argv: ["node", "/child.cjs", "a"],
      env: { CURRENT: "1" },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
    expect(Object.keys(reply).sort()).toEqual(["stdin", "stdout"]);
    expect(workers[1].run?.options).toMatchObject({
      argv: ["node", "/child.cjs", "a"],
      env: { CURRENT: "1" },
    });
    const stdin = reply.stdin.getWriter();
    await stdin.write(new TextEncoder().encode("in"));
    expect(new TextDecoder().decode((await workers[1].stdinReader.read()).value)).toBe("in");
    await workers[1].write("stderr", "inherit");
    expect(workers[0].inherited).toEqual([{ fd: 2, bytes: new TextEncoder().encode("inherit") }]);
    // The child writes and exits at once; every byte still reaches its launcher before the end.
    const lines = Array.from({ length: 200 }, (_, index) => `line ${index}\n`);
    for (const line of lines) void workers[1].write("stdout", line);
    workers[1].exits(5);
    let text = "";
    for (const reader = reply.stdout.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    expect(text).toBe(lines.join(""));
    expect(messages(workers[0], "exit")).toEqual([{ t: "exit", pid, code: 5, signal: null }]);
    await stdin.close();
    expect(host.signal(pid, "SIGTERM")).toBe(false);
    expect(events.filter((event) => event.type === "output" && event.pid === pid)).toEqual([]);

    const ignored = allocatePid(host.pidCounter);
    await workers[0].request("browser-node:launch", { ...launchArgs(host), pid: ignored });
    await workers[2].write("stdout", "observer");
    expect(events).toContainEqual({
      type: "output",
      pid: ignored,
      stream: "stdout",
      text: "observer",
    });
  });

  it("refuses a launch whose launcher ended while the child's Worker booted, and ends the child", async () => {
    const { host, workers } = setup(
      {},
      (cwd, index) => new FakeNodeGuest(cwd, undefined, index === 2),
    );
    await root(host);
    const thread = await realm(workers[0]);
    const pid = allocatePid(host.pidCounter);
    const launched = workers[1].request("browser-node:launch", {
      ...launchArgs(host),
      pid,
      stdin: "pipe",
      stdout: "pipe",
    });
    await vi.waitFor(() => expect(workers).toHaveLength(3));
    expect(await workers[0].request("browser-node:terminate", { id: thread.id })).toBe(1);
    workers[2].becomeReady();
    await expect(launched).rejects.toMatchObject({ code: "ESRCH" });
    expect(workers[2].terminated).toBe(true);
    expect(workers[2].run).toBeUndefined();
    expect(host.processes().map((proc) => proc.pid)).toEqual([1]);
  });

  it("hands an ending thread's hook only the live children that thread launched", async () => {
    const endings: { kind: string; launched: number[] }[] = [];
    const { host, workers } = setup({
      endpointEnding: (endpoint, launched) =>
        endings.push({ kind: endpoint.kind, launched: launched.map((child) => child.pid) }),
    });
    await root(host);
    const ending = await realm(workers[0]);
    await realm(workers[0]);
    const launch = async (launcher: FakeNodeGuest) => {
      const pid = allocatePid(host.pidCounter);
      await launcher.request("browser-node:launch", { ...launchArgs(host), pid });
      return { pid, worker: workers.at(-1)! };
    };
    const ofMain = await launch(workers[0]);
    const ofOther = await launch(workers[2]);
    const exited = await launch(workers[1]);
    const live = await launch(workers[1]);
    exited.worker.exits(0);
    await vi.waitFor(() =>
      expect(host.processes().map((proc) => proc.pid)).not.toContain(exited.pid),
    );
    expect(await workers[0].request("browser-node:terminate", { id: ending.id })).toBe(1);
    // One thread ended (the other runs on), with its one live child: not the main endpoint's,
    // not the other thread's, not the one that exited first.
    await vi.waitFor(() =>
      expect(endings.filter((row) => row.kind === "thread")).toEqual([
        { kind: "thread", launched: [live.pid] },
      ]),
    );
    expect(host.processes().map((proc) => proc.pid)).toEqual(
      expect.arrayContaining([1, ofMain.pid, ofOther.pid, live.pid]),
    );
  });

  it("ends a child's stdin and drops its output once the thread that launched it ends", async () => {
    const { host, workers, events } = setup();
    await root(host);
    const thread = await realm(workers[0]);
    const pid = allocatePid(host.pidCounter);
    await workers[1].request("browser-node:launch", {
      ...launchArgs(host),
      pid,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
    expect(await workers[0].request("browser-node:terminate", { id: thread.id })).toBe(1);
    expect(await workers[2].stdinReader.read()).toEqual({ done: true, value: undefined });
    expect(workers[2].terminated).toBe(false);
    await workers[2].write("stdout", "lost");
    await workers[2].write("stderr", "lost");
    workers[2].exits(0);
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "output",
          pid,
          text: "[browser runtime] 8 bytes of output had no reader and were dropped\n",
        }),
      ),
    );
    expect(host.processes().map((proc) => proc.pid)).toEqual([1]);
  });
});

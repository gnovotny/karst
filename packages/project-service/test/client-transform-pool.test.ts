import type { ClientTransformInput } from "@karst/client-compiler/session-compile";
import type { WorkerFactory, WorkerHandle } from "@karst/os";
import { createInProcessWorkerFactory, type InProcessWorkerScope } from "@karst/os/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clientTransformPort,
  inProcessClientTransformPort,
} from "../../client-compiler/src/compile/client-transform-port.js";
import {
  acquireClientTransformPool,
  CLIENT_TRANSFORM_IDLE_MS,
  createClientTransformPool,
  type ClientTransformPool,
} from "../src/client-transform-pool.js";

type Request = {
  readonly kind: "request";
  readonly id: number;
  readonly request: { readonly input: unknown };
};

/** A fake worker: posts `ready`, then hands every request to `answer`. */
function fakeWorkers(answer: (request: Request, scope: InProcessWorkerScope) => void) {
  return createInProcessWorkerFactory((scope) => {
    scope.parentPort.addEventListener("message", (event) =>
      answer((event as MessageEvent).data as Request, scope),
    );
    scope.parentPort.start();
    scope.parentPort.postMessage({ kind: "ready" });
  });
}

const echo = (request: Request, scope: InProcessWorkerScope) =>
  scope.parentPort.postMessage({
    kind: "reply",
    id: request.id,
    reply: {
      ok: true,
      op: "checkMergedModule",
      output: echoed(request.request.input),
      frozen: [0],
    },
  });

/** A valid `checkMergedModule` output naming the request it answers. */
function echoed(input: unknown) {
  return { kind: "unreferenced", locals: [JSON.stringify(input)] };
}

const INPUT = { job: 1 } as unknown as ClientTransformInput<"checkMergedModule">;

function settle(promise: Promise<unknown>) {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

function expectCoded(error: unknown, message: RegExp) {
  expect(error).toMatchObject({
    name: "ClientCompileError",
    code: "KST_CLIENT_COMPILE_FAILED",
    fault: "system",
    repair: { id: "report-system-fault" },
  });
  expect((error as Error).message).toMatch(message);
}

const pools: ClientTransformPool[] = [];
afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
});

function pool(factory: ReturnType<typeof fakeWorkers>["factory"], size?: number) {
  const created = createClientTransformPool({
    workerFactory: factory,
    ...(size === undefined ? {} : { size }),
  });
  pools.push(created);
  return created;
}

describe("client transform pool", () => {
  it("answers through one warm worker with the reply's freezing restored", async () => {
    const workers = fakeWorkers(echo);
    const running = pool(workers.factory);
    expect(workers.created).toHaveLength(1);
    const output = await running.run("checkMergedModule", INPUT);
    expect(output).toEqual(echoed({ job: 1 }));
    expect(Object.isFrozen(output)).toBe(true);
    expect(workers.created).toHaveLength(1);
  });

  it("sends each job to the least-loaded worker", async () => {
    const seen: number[] = [];
    const held: Array<() => void> = [];
    let started = 0;
    const workers = createInProcessWorkerFactory((scope) => {
      const index = started++;
      scope.parentPort.addEventListener("message", (event) => {
        seen.push(index);
        held.push(() => echo((event as MessageEvent).data as Request, scope));
      });
      scope.parentPort.start();
    });
    const running = pool(workers.factory, 2);
    const replies = [
      running.run("checkMergedModule", INPUT),
      running.run("checkMergedModule", INPUT),
    ];
    await expect.poll(() => seen.length).toBe(2);
    expect(seen.sort()).toEqual([0, 1]);
    for (const release of held) release();
    await Promise.all(replies);
  });

  it("rejects a malformed reply with a coded fault and keeps the worker", async () => {
    let calls = 0;
    const workers = fakeWorkers((request, scope) => {
      calls += 1;
      if (calls === 1)
        scope.parentPort.postMessage({ kind: "reply", id: request.id, reply: { ok: "yes" } });
      else echo(request, scope);
    });
    const running = pool(workers.factory);
    const failed = await settle(running.run("checkMergedModule", INPUT));
    expect(failed.ok).toBe(false);
    expectCoded((failed as { error: unknown }).error, /client transform reply is malformed/);
    await expect(running.run("checkMergedModule", INPUT)).resolves.toEqual(echoed({ job: 1 }));
    expect(workers.created).toHaveLength(1);
  });

  it("fails every pending job of a worker that breaks protocol, then replaces it", async () => {
    let started = 0;
    const workers = createInProcessWorkerFactory((scope) => {
      const generation = started++;
      const held: Request[] = [];
      scope.parentPort.addEventListener("message", (event) => {
        const request = (event as MessageEvent).data as Request;
        if (generation > 0) echo(request, scope);
        else if (held.push(request) === 2) scope.parentPort.postMessage({ kind: "surprise" });
      });
      scope.parentPort.start();
    });
    const running = pool(workers.factory);
    const results = await Promise.all([
      settle(running.run("checkMergedModule", INPUT)),
      settle(running.run("checkMergedModule", INPUT)),
    ]);
    for (const result of results) {
      expect(result.ok).toBe(false);
      expectCoded((result as { error: unknown }).error, /worker sent a malformed message/);
    }
    await expect(running.run("checkMergedModule", INPUT)).resolves.toEqual(echoed({ job: 1 }));
    expect(workers.created).toHaveLength(2);
  });

  it("fails a job whose worker exits and serves the next job on a replacement", async () => {
    let started = 0;
    const workers = createInProcessWorkerFactory((scope) => {
      const generation = started++;
      scope.parentPort.addEventListener("message", (event) => {
        if (generation === 0) scope.exit(3);
        else echo((event as MessageEvent).data as Request, scope);
      });
      scope.parentPort.start();
    });
    const running = pool(workers.factory);
    const failed = await settle(running.run("checkMergedModule", INPUT));
    expectCoded((failed as { error: unknown }).error, /client transform worker exited with code 3/);
    await expect(running.run("checkMergedModule", INPUT)).resolves.toEqual(echoed({ job: 1 }));
    expect(workers.created).toHaveLength(2);
  });

  it("refuses input that is not clone data without sending it or failing the pool", async () => {
    let requests = 0;
    const workers = fakeWorkers((request, scope) => {
      requests += 1;
      echo(request, scope);
    });
    const running = pool(workers.factory);
    const refused = await settle(
      running.run("checkMergedModule", {
        lookup: () => undefined,
      } as unknown as ClientTransformInput<"checkMergedModule">),
    );
    expectCoded(
      (refused as { error: unknown }).error,
      /not structured-clone data at <root>\.lookup: function/,
    );
    await expect(running.run("checkMergedModule", INPUT)).resolves.toEqual(echoed({ job: 1 }));
    expect(requests).toBe(1);
  });

  it("close rejects pending jobs, terminates workers, and refuses later jobs", async () => {
    const workers = fakeWorkers(() => undefined);
    const running = createClientTransformPool({ workerFactory: workers.factory });
    const pending = settle(running.run("checkMergedModule", INPUT));
    await running.close();
    expectCoded(((await pending) as { error: unknown }).error, /client transform pool closed/);
    expectCoded(
      ((await settle(running.run("checkMergedModule", INPUT))) as { error: unknown }).error,
      /client transform pool is closed/,
    );
  });
});

describe("client transform pool idle stop", () => {
  /** A factory that records each worker's handle, in creation order. */
  function recording(workers: ReturnType<typeof fakeWorkers>) {
    const handles: WorkerHandle[] = [];
    const factory: WorkerFactory = (url, options) => {
      const handle = workers.factory(url, options);
      handles.push(handle);
      return handle;
    };
    return { handles, factory };
  }

  it("terminates an idle worker and starts a new one for the next job", async () => {
    const workers = fakeWorkers(echo);
    const { handles, factory } = recording(workers);
    const running = pool(factory);
    await running.run("checkMergedModule", INPUT);
    await running.stopIdle();
    await expect(handles[0]!.exit).resolves.toBe(1);
    expect(workers.created).toHaveLength(1);
    await expect(running.run("checkMergedModule", INPUT)).resolves.toEqual(echoed({ job: 1 }));
    expect(workers.created).toHaveLength(2);
  });

  it("keeps a worker whose job is in flight until a later stop", async () => {
    const held: Array<() => void> = [];
    const workers = fakeWorkers((request, scope) => held.push(() => echo(request, scope)));
    const { handles, factory } = recording(workers);
    const running = pool(factory);
    const reply = running.run("checkMergedModule", INPUT);
    await expect.poll(() => held.length).toBe(1);
    await running.stopIdle();
    held[0]!();
    await expect(reply).resolves.toEqual(echoed({ job: 1 }));
    await running.stopIdle();
    await expect(handles[0]!.exit).resolves.toBe(1);
    expect(workers.created).toHaveLength(1);
  });

  it("serves a job sent while the stopped worker exits on a fresh worker", async () => {
    const workers = fakeWorkers(echo);
    const { handles, factory } = recording(workers);
    const running = pool(factory);
    const stopping = running.stopIdle();
    const reply = running.run("checkMergedModule", INPUT);
    await stopping;
    await expect(handles[0]!.exit).resolves.toBe(1);
    await expect(reply).resolves.toEqual(echoed({ job: 1 }));
    expect(workers.created).toHaveLength(2);
  });

  it("tells each worker when its idle scans are held, a worker started while held first", async () => {
    // Each worker's messages in arrival order: `held`/`released`, or the request's job.
    const seen: string[][] = [];
    const workers = createInProcessWorkerFactory((scope) => {
      const log: string[] = [];
      seen.push(log);
      scope.parentPort.addEventListener("message", (event) => {
        const data = (event as MessageEvent).data as
          | Request
          | { kind: "idle-scans"; held: boolean };
        if (data.kind === "idle-scans") log.push(data.held ? "held" : "released");
        else {
          log.push("request");
          echo(data, scope);
        }
      });
      scope.parentPort.start();
      scope.parentPort.postMessage({ kind: "ready" });
    });
    const running = pool(workers.factory);
    const outer = running.holdIdleScans();
    const inner = running.holdIdleScans();
    await running.run("checkMergedModule", INPUT);
    inner();
    inner();
    await running.run("checkMergedModule", INPUT);
    outer();
    await running.run("checkMergedModule", INPUT);
    expect(seen).toEqual([["held", "request", "request", "released", "request"]]);
    // A replacement started while held is told before its first request.
    const again = running.holdIdleScans();
    await running.stopIdle();
    await running.run("checkMergedModule", INPUT);
    again();
    await running.run("checkMergedModule", INPUT);
    expect(seen[1]).toEqual(["held", "request", "released", "request"]);
  });

  it("holds its idle hook busy from each job's send until it settles", async () => {
    const held: Array<() => void> = [];
    const workers = fakeWorkers((request, scope) => held.push(() => echo(request, scope)));
    let running = 0;
    const idle = {
      quiet: () => Promise.resolve(),
      busy() {
        running += 1;
        let released = false;
        return () => {
          if (!released) running -= 1;
          released = true;
        };
      },
    };
    const created = createClientTransformPool({ workerFactory: workers.factory, idle });
    pools.push(created);
    const first = created.run("checkMergedModule", INPUT);
    const second = created.run("checkMergedModule", INPUT);
    expect(running).toBe(2);
    await expect.poll(() => held.length).toBe(2);
    held[0]!();
    await first;
    expect(running).toBe(1);
    held[1]!();
    await second;
    expect(running).toBe(0);
  });

  it("the shared pool stops its worker once no job ran for its idle period", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    /** Step the fake clock 1 ms at a time (the fake ports deliver on timers) until `promise` settles. */
    const drain = async <T>(promise: Promise<T>): Promise<T> => {
      let settled = false;
      promise.then(
        () => (settled = true),
        () => (settled = true),
      );
      while (!settled) await vi.advanceTimersByTimeAsync(1);
      return promise;
    };
    const workers = fakeWorkers(echo);
    const { handles, factory } = recording(workers);
    const release = acquireClientTransformPool({ workerFactory: factory });
    try {
      let exited = false;
      void handles[0]!.exit.then(() => (exited = true));
      // A job inside the period restarts it.
      await vi.advanceTimersByTimeAsync(CLIENT_TRANSFORM_IDLE_MS - 1_000);
      await expect(drain(clientTransformPort().run("checkMergedModule", INPUT))).resolves.toEqual(
        echoed({ job: 1 }),
      );
      // The reply's delivery steps the clock a few ms past the release that restarted the period.
      await vi.advanceTimersByTimeAsync(CLIENT_TRANSFORM_IDLE_MS - 100);
      expect(exited).toBe(false);
      await vi.advanceTimersByTimeAsync(100);
      await drain(handles[0]!.exit);
      expect(exited).toBe(true);
      expect(workers.created).toHaveLength(1);
      await expect(drain(clientTransformPort().run("checkMergedModule", INPUT))).resolves.toEqual(
        echoed({ job: 1 }),
      );
      expect(workers.created).toHaveLength(2);
    } finally {
      await drain(release());
      vi.useRealTimers();
    }
  });
});

describe("client transform pool lease", () => {
  it("shares one pool across leases and restores the in-process port after the last release", async () => {
    const workers = fakeWorkers(echo);
    const handles: WorkerHandle[] = [];
    const factory: WorkerFactory = (url, options) => {
      const handle = workers.factory(url, options);
      handles.push(handle);
      return handle;
    };
    expect(clientTransformPort()).toBe(inProcessClientTransformPort);
    const first = acquireClientTransformPool({ workerFactory: factory });
    const port = clientTransformPort();
    expect(port).not.toBe(inProcessClientTransformPort);
    const second = acquireClientTransformPool({ workerFactory: factory });
    expect(clientTransformPort()).toBe(port);
    expect(workers.created).toHaveLength(1);

    await first();
    await first();
    expect(clientTransformPort()).toBe(port);
    await expect(port.run("checkMergedModule", INPUT)).resolves.toEqual(echoed({ job: 1 }));

    await second();
    await expect(handles[0]!.exit).resolves.toBe(1);
    expect(clientTransformPort()).toBe(inProcessClientTransformPort);
    expectCoded(
      ((await settle(port.run("checkMergedModule", INPUT))) as { error: unknown }).error,
      /pool is closed/,
    );

    const third = acquireClientTransformPool({ workerFactory: factory });
    expect(workers.created).toHaveLength(2);
    expect(clientTransformPort()).not.toBe(port);
    await third();
    expect(clientTransformPort()).toBe(inProcessClientTransformPort);
  });
});

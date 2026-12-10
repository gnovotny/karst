import { EventEmitter } from "node:events";
import { MessageChannel, Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkMarkFieldsV1, WorkSinkV1 } from "@karst/crypto/work";
import {
  createBoundaryChannel,
  type BoundaryChannelOptionsV1,
  type BoundaryChannelV1,
  type BoundaryTimingV1,
} from "../src/boundary-channel.js";
import {
  isProjectDiagnosticError,
  ProjectDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import { agentAttachmentRefused, projectHistoryStartupUpgradeHeld } from "../src/diagnostics.js";
import { HistoryRequestError, HistoryStateError } from "../src/project-history-diagnostics.js";
import { ProviderSessionClaimError } from "../src/provider-session-claims.js";

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const rethrow = (error: unknown): never => {
  throw error;
};

function pair(
  a: Omit<BoundaryChannelOptionsV1, "onError">,
  b: Omit<BoundaryChannelOptionsV1, "onError">,
): readonly [BoundaryChannelV1, BoundaryChannelV1] {
  const { port1, port2 } = new MessageChannel();
  closers.push(() => port1.close());
  return [
    createBoundaryChannel(port1, { onError: rethrow, ...a }),
    createBoundaryChannel(port2, { onError: rethrow, ...b }),
  ];
}

function deferred<T = void>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** Lets every message in flight on a same-thread channel arrive and be handled. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

function expectBoundaryFailure(error: unknown): void {
  expect(isProjectDiagnosticError(error)).toBe(true);
  expect(error).toMatchObject({
    code: "KST_RUNTIME_OPERATION_FAILED",
    repair: { id: "report-system-fault", params: { component: "boundary-channel" } },
  });
}

/**
 * A body like the lifecycle routes' accepted reply: `take` runs on the pull after the last chunk.
 * `highWaterMark: 0` keeps the source from prefetching: with the default of 1, the callee's eager
 * read of the first chunk would itself run that pull.
 */
function handOffResponse(chunks: readonly string[], take: () => void): Response {
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const chunk = chunks[index++];
          if (chunk !== undefined) {
            controller.enqueue(new TextEncoder().encode(chunk));
            return;
          }
          controller.close();
          take();
        },
        cancel: take,
      },
      { highWaterMark: 0 },
    ),
    { status: 202, headers: { "content-type": "text/plain" } },
  );
}

describe("boundary channel", () => {
  it("delivers a reply after every event and post the callee sent before it", async () => {
    const log: string[] = [];
    const [a, b] = pair(
      {
        events: { handle: (value) => log.push(`event ${String(value)}`) },
        posts: { note: { handle: (member) => log.push(`post ${member}`) } },
      },
      {
        requests: {
          run: {
            handle(member, value) {
              b.event(1);
              b.post("note", member, null);
              b.event(2);
              return value;
            },
          },
        },
      },
    );
    const reply = await a.request("run", "first", { n: 1 });
    log.push(`reply ${JSON.stringify(reply)}`);
    expect(log).toEqual(["event 1", "post first", "event 2", 'reply {"n":1}']);
  });

  it("carries an abort to the callee, also while an ordered handler holds the queue", async () => {
    const aborted = deferred<unknown>();
    const [a] = pair(
      {},
      {
        requests: {
          wait: {
            ordered: true,
            handle: (_member, _value, signal) =>
              new Promise((_resolve, reject) =>
                signal.addEventListener("abort", () => {
                  aborted.resolve(signal.reason);
                  reject(signal.reason as Error);
                }),
              ),
          },
        },
      },
    );
    const controller = new AbortController();
    const request = a.request("wait", "", null, { signal: controller.signal });
    await settle();
    controller.abort();
    await expect(aborted.promise).resolves.toMatchObject({ name: "AbortError" });
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
  });

  it("streams a reply: the first chunk eagerly, each later one on a pull, the hand-off last", async () => {
    let handedOff = false;
    const [a] = pair(
      {},
      {
        requests: {
          restart: {
            handle: () =>
              handOffResponse(["a", "b"], () => {
                handedOff = true;
              }),
          },
        },
      },
    );
    const response = (await a.request("restart", "", null)) as Response;
    expect(response.status).toBe(202);
    expect(response.headers.get("content-type")).toBe("text/plain");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe("a");
    await settle();
    expect(handedOff).toBe(false);
    expect(decoder.decode((await reader.read()).value)).toBe("b");
    expect((await reader.read()).done).toBe(true);
    expect(handedOff).toBe(true);
  });

  it("carries a cancel of the receiving stream to the callee's body", async () => {
    const cancelled = deferred();
    const [a] = pair(
      {},
      { requests: { export: { handle: () => handOffResponse(["a", "b"], cancelled.resolve) } } },
    );
    const response = (await a.request("export", "", null)) as Response;
    await response.body!.cancel();
    await cancelled.promise;
  });

  it("streams a reply value's stream fields item by item, its other fields as data; a cancel reaches the source", async () => {
    const pulled: string[] = [];
    const cancelled = deferred<unknown>();
    const items = (paths: readonly string[], cancel?: (reason: unknown) => void) => {
      let index = 0;
      return new ReadableStream<{ path: string; bytes: Uint8Array }>(
        {
          pull(controller) {
            const path = paths[index++];
            if (path === undefined) return controller.close();
            pulled.push(path);
            controller.enqueue({ path, bytes: new TextEncoder().encode(path) });
          },
          ...(cancel === undefined ? {} : { cancel }),
        },
        { highWaterMark: 0 },
      );
    };
    const [a] = pair(
      {},
      {
        requests: {
          export: {
            handle: () => ({
              outcome: "exported",
              files: items(["a.ts", "b.ts"]),
              rest: items(["c.ts", "d.ts"], cancelled.resolve),
            }),
          },
        },
      },
    );
    const reply = (await a.request("export", "", null)) as {
      readonly outcome: string;
      readonly files: ReadableStream<{ path: string; bytes: Uint8Array }>;
      readonly rest: ReadableStream<unknown>;
    };
    expect(reply.outcome).toBe("exported");
    // Each stream crossed with its first item only.
    expect(pulled).toEqual(["a.ts", "c.ts"]);
    const read: string[] = [];
    for await (const file of reply.files)
      read.push(`${file.path}=${new TextDecoder().decode(file.bytes)}`);
    expect(read).toEqual(["a.ts=a.ts", "b.ts=b.ts"]);
    await reply.rest.cancel();
    await cancelled.promise;
    expect(pulled).toEqual(["a.ts", "c.ts", "b.ts"]);
  });

  it("sends a large Uint8Array reply unscanned for stream fields, its bytes intact", async () => {
    // Scanning an 8 MiB array's entries took about 2.5 s and 770 MB; cloning it takes milliseconds.
    const bytes = new Uint8Array(8 * 1024 * 1024).map((_, index) => index % 251);
    const [a] = pair({}, { requests: { bytes: { handle: () => bytes } } });
    const start = performance.now();
    const reply = await a.request("bytes", "", null);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(reply).toBeInstanceOf(Uint8Array);
    // `toEqual` walks 8 Mi entries for seconds; Buffer compares the bytes at once.
    expect(Buffer.from(reply as Uint8Array).equals(Buffer.from(bytes))).toBe(true);
  });

  it("rebuilds the instanceof-checked classes and keeps every error's coded fields", async () => {
    const refused = agentAttachmentRefused("/p", "held", "another conversation holds it");
    const row = { code: "KST_PARSE_ERROR", message: "a re-check row" };
    const withRows = projectHistoryStartupUpgradeHeld(
      "installed-dependencies",
      [row],
      new HistoryStateError("dirty-draft", "the draft is dirty"),
    );
    const thrown = [
      refused,
      new HistoryRequestError("bound", "too many revisions", "limit"),
      new ProviderSessionClaimError("session-in-use", "held by another process"),
      new TypeError("plain"),
      withRows,
    ];
    const [a] = pair(
      {},
      {
        requests: {
          fail: {
            handle(member) {
              throw thrown[Number(member)];
            },
          },
        },
      },
    );
    const errors = await Promise.all(
      thrown.map((_, index) => a.request("fail", String(index), null).catch((error) => error)),
    );

    const diagnostic = errors[0] as ProjectDiagnosticError;
    expect(diagnostic).toBeInstanceOf(ProjectDiagnosticError);
    expect(isProjectDiagnosticError(diagnostic)).toBe(true);
    expect(diagnostic.code).toBe("KST_AGENT_ATTACHMENT_REFUSED");
    expect(diagnostic.fault).toBe("user");
    expect(diagnostic.repair).toEqual(refused.repair);
    expect(diagnostic.message).toBe(refused.message);

    // No receiver checks it by class: an Error that keeps its user fault and repair.
    expect(errors[1]).toMatchObject({
      name: "HistoryRequestError",
      code: "KST_HISTORY_REQUEST_INVALID",
      fault: "user",
      reason: "bound",
      message: "too many revisions",
      repair: (thrown[1] as HistoryRequestError).repair,
    });

    expect(errors[2]).toBeInstanceOf(ProviderSessionClaimError);
    expect(errors[2]).toMatchObject({ reason: "session-in-use", message: thrown[2]!.message });

    expect(errors[3]).toBeInstanceOf(Error);
    expect(errors[3]).toMatchObject({ name: "TypeError", message: "plain" });

    // KST_STARTUP_UPGRADE_HELD keeps its re-check rows and its coded cause (`project-readiness.ts` reads both).
    const rows = errors[4] as ProjectDiagnosticError;
    expect(isProjectDiagnosticError(rows)).toBe(true);
    expect(rows.code).toBe("KST_STARTUP_UPGRADE_HELD");
    expect(rows.diagnostics).toEqual([rows, row]);
    expect(rows.cause).toMatchObject({
      name: "HistoryStateError",
      code: "KST_HISTORY_STATE_CONFLICT",
      fault: "user",
      reason: "dirty-draft",
    });
  });

  it("fails both ends on fail(), once", async () => {
    const [a, b] = pair({}, { requests: { hang: { handle: () => new Promise(() => undefined) } } });
    const fromB = b.request("hang", "", null).catch((error) => error);
    const fromA = a.request("hang", "", null).catch((error) => error);
    a.fail("first");
    a.fail("second");
    for (const error of await Promise.all([fromA, fromB])) expectBoundaryFailure(error);
    expect(await fromA).toMatchObject({ repair: { params: { evidence: "first" } } });
  });

  it("fails on messageerror, and ignores what the peer sends after a failure", async () => {
    const port = Object.assign(new EventEmitter(), { postMessage: () => undefined });
    const channel = createBoundaryChannel(port, { onError: rethrow });
    const pending = channel.request("x", "", null).catch((error) => error);
    port.emit("messageerror", new Error("cannot deserialize"));
    const error = await pending;
    expectBoundaryFailure(error);
    expect(error).toMatchObject({
      repair: { params: { evidence: "a message could not be read: cannot deserialize" } },
    });
    expect(port.listenerCount("message")).toBe(0);
    port.emit("message", { k: "reply", id: 0, value: 1 });
    expectBoundaryFailure(await channel.request("x", "", null).catch((failed) => failed));
  });

  it("errors the receiving stream when the callee's body fails mid-stream", async () => {
    const [a] = pair(
      {},
      {
        requests: {
          broken: {
            handle: () =>
              new Response(
                new ReadableStream({
                  start: (controller) => controller.enqueue(new Uint8Array([1])),
                  pull: () => {
                    throw agentAttachmentRefused("/p", "held", "mid-stream");
                  },
                }),
              ),
          },
        },
      },
    );
    const reader = ((await a.request("broken", "", null)) as Response).body!.getReader();
    expect((await reader.read()).value).toEqual(new Uint8Array([1]));
    const error = await reader.read().catch((failed) => failed);
    expect(isProjectDiagnosticError(error)).toBe(true);
    expect(error).toMatchObject({ code: "KST_AGENT_ATTACHMENT_REFUSED" });
  });

  it("ignores a chunk that arrives after the receiver cancelled", async () => {
    const cancelled = deferred();
    let pulls = 0;
    const [a] = pair(
      {},
      {
        requests: {
          body: {
            handle: () =>
              new Response(
                new ReadableStream(
                  {
                    pull(controller) {
                      controller.enqueue(new Uint8Array([++pulls]));
                    },
                    cancel: () => cancelled.resolve(),
                  },
                  { highWaterMark: 0 },
                ),
              ),
          },
          echo: { handle: (_member, value) => value },
        },
      },
    );
    const reader = ((await a.request("body", "", null)) as Response).body!.getReader();
    await reader.read();
    // The second read sends a pull; cancel follows it, so the callee answers the pull with a
    // chunk the receiver no longer holds a sink for.
    const pending = reader.read();
    await reader.cancel();
    expect((await pending).done).toBe(true);
    await cancelled.promise;
    await settle();
    expect(pulls).toBe(2);
    expect(await a.request("echo", "", "still open")).toBe("still open");
  });

  it("answers a reply that cannot be cloned with the clone error", async () => {
    const [a] = pair({}, { requests: { bad: { handle: () => () => undefined } } });
    await expect(a.request("bad", "", null)).rejects.toMatchObject({ name: "DataCloneError" });
    expect(() => a.post("bad", "", () => undefined)).toThrow();
  });

  it("rejects every pending request in both directions and errors open streams when the port closes", async () => {
    const calleeAborted = deferred<unknown>();
    const sourceCancelled = deferred<unknown>();
    const [a, b] = pair(
      { requests: { hang: { handle: () => new Promise(() => undefined) } } },
      {
        requests: {
          hang: {
            handle: (_member, _value, signal) =>
              new Promise(() =>
                signal.addEventListener("abort", () => calleeAborted.resolve(signal.reason)),
              ),
          },
          stream: {
            handle: () =>
              new Response(
                new ReadableStream({
                  start: (controller) => controller.enqueue(new Uint8Array([1])),
                  // Every later chunk waits, so the receiver's next read is pending at the close.
                  pull: () => new Promise(() => undefined),
                  cancel: sourceCancelled.resolve,
                }),
              ),
          },
        },
      },
    );
    const fromA = a.request("hang", "", null);
    const fromB = b.request("hang", "", null);
    const reader = ((await a.request("stream", "", null)) as Response).body!.getReader();
    await reader.read();
    const reading = reader.read();
    const outcomes = [fromA, fromB, reading].map((promise) => promise.catch((error) => error));

    a.close();
    for (const error of await Promise.all(outcomes)) expectBoundaryFailure(error);
    expectBoundaryFailure(await calleeAborted.promise);
    expectBoundaryFailure(await sourceCancelled.promise);
    expectBoundaryFailure(await a.request("hang", "", null).catch((error) => error));
    // A post after the failure is dropped: the failure was reported once.
    expect(() => b.post("note", "", null)).not.toThrow();
    expect(() => b.event(null)).not.toThrow();
  });

  it("holds later messages, a reply included, behind an ordered handler and not behind others", async () => {
    const log: string[] = [];
    const gate = deferred();
    const [a, b] = pair(
      {
        requests: {
          ping: {
            handle() {
              a.post("slow", "", null);
              a.post("quick", "", null);
              return "pong";
            },
          },
        },
      },
      {
        posts: {
          slow: {
            ordered: true,
            async handle() {
              log.push("slow start");
              await gate.promise;
              log.push("slow end");
            },
          },
          quick: { handle: () => log.push("quick") },
        },
        events: {
          async handle(value) {
            log.push(`event ${String(value)} start`);
            await gate.promise;
            log.push(`event ${String(value)} end`);
          },
        },
      },
    );
    a.event(1);
    a.event(2);
    const reply = b.request("ping", "", null).then((value) => log.push(`reply ${String(value)}`));
    await settle();
    expect(log).toEqual(["event 1 start", "event 2 start", "slow start"]);
    gate.resolve();
    await reply;
    expect(log).toEqual([
      "event 1 start",
      "event 2 start",
      "slow start",
      "event 1 end",
      "event 2 end",
      "slow end",
      "quick",
      "reply pong",
    ]);
  });

  it("rejects at once the reply or chunk an ordered handler awaits from its peer, which would wait behind it", async () => {
    const settled: string[] = [];
    const errors: unknown[] = [];
    const ask = (label: string) => async () => {
      try {
        settled.push(`${label} ${String(await b.request("ask", "", null))}`);
      } catch (error) {
        settled.push(`${label} ${(error as ProjectDiagnosticError).code}`);
      }
    };
    let reader: ReadableStreamDefaultReader<string> | undefined;
    const open = async () => {
      const { body } = (await b.request("body", "", null)) as { body: ReadableStream<string> };
      reader = body.getReader();
      settled.push(`first ${String((await reader.read()).value)}`);
    };
    const readNext = async () => {
      try {
        await reader!.read();
      } catch (error) {
        settled.push(`read ${(error as ProjectDiagnosticError).code}`);
      }
    };
    const { port1, port2 } = new MessageChannel();
    closers.push(() => port1.close());
    const a = createBoundaryChannel(port1, {
      onError: rethrow,
      requests: {
        ask: { handle: () => "answer" },
        body: {
          handle: () => ({
            body: new ReadableStream<string>(
              { pull: (controller) => controller.enqueue("chunk") },
              { highWaterMark: 0 },
            ),
          }),
        },
      },
    });
    const b = createBoundaryChannel(port2, {
      onError: (error) => errors.push(error),
      posts: {
        ordered: { ordered: true, handle: ask("ordered") },
        free: { handle: ask("free") },
        open: { handle: open },
        reads: { ordered: true, handle: readNext },
      },
    });
    a.post("free", "", null);
    await settle();
    a.post("ordered", "", null);
    await settle();
    expect(settled).toEqual(["free answer", "ordered KST_RUNTIME_OPERATION_FAILED"]);
    // A reply's first chunk crosses with it; the next one, pulled inside a hold, would wait.
    a.post("open", "", null);
    await settle();
    a.post("reads", "", null);
    await settle();
    expect(settled.slice(2)).toEqual(["first chunk", "read KST_RUNTIME_OPERATION_FAILED"]);
    expect(errors).toHaveLength(2);
    for (const error of errors) expectBoundaryFailure(error);
    expect(String((errors[0] as Error).message)).toContain("post ordered.");
    // The channel still works.
    expect(await b.request("ask", "", null)).toBe("answer");
  });

  it("aborts a request still queued behind an ordered handler", async () => {
    const gate = deferred();
    const [a] = pair(
      {},
      {
        posts: { slow: { ordered: true, handle: () => gate.promise } },
        requests: {
          work: {
            handle(_member, _value, signal) {
              signal.throwIfAborted();
              return "done";
            },
          },
        },
      },
    );
    const controller = new AbortController();
    a.post("slow", "", null);
    const request = a.request("work", "", null, { signal: controller.signal });
    await settle();
    controller.abort();
    await settle();
    gate.resolve();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
  });

  it("measures each sent message in timing mode", async () => {
    const records: BoundaryTimingV1[] = [];
    const [a] = pair(
      { timing: (record) => records.push(record) },
      {
        timing: (record) => records.push(record),
        requests: { echo: { handle: (_member, value) => value } },
      },
    );
    await a.request("echo", "member", "x".repeat(1000));
    expect(records.map((record) => record.kind)).toEqual([
      "request echo.member",
      "reply echo.member",
    ]);
    for (const record of records) {
      expect(record.bytes).toBeGreaterThan(1000);
      expect(record.serializeMs).toBeGreaterThanOrEqual(0);
      expect(record.deserializeMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("times a structured clone with no byte count under the browser runtime profile", async () => {
    const records: BoundaryTimingV1[] = [];
    const previous = process.env.KARST_RUNTIME_PROFILE;
    process.env.KARST_RUNTIME_PROFILE = "browser-runtime";
    try {
      const [a] = pair(
        { timing: (record) => records.push(record) },
        { requests: { echo: { handle: (_member, value) => value } } },
      );
      await a.request("echo", "member", "x".repeat(1000));
    } finally {
      if (previous === undefined) delete process.env.KARST_RUNTIME_PROFILE;
      else process.env.KARST_RUNTIME_PROFILE = previous;
    }
    expect(records).toEqual([{ kind: "request echo.member", serializeMs: expect.any(Number) }]);
  });

  it("marks each sent message as boundary.clone when a work sink asks for the timing, and only then", async () => {
    const work = globalThis as { __karstWorkSinkV1?: WorkSinkV1 };
    const previous = work.__karstWorkSinkV1;
    const marks: { readonly name: string; readonly fields?: WorkMarkFieldsV1 }[] = [];
    const sink = (asks: boolean): WorkSinkV1 => ({
      count: () => undefined,
      span: () => undefined,
      mark: (name, fields) => marks.push({ name, ...(fields === undefined ? {} : { fields }) }),
      measured: (name) => asks && name === "boundary-channel.clone",
    });
    try {
      work.__karstWorkSinkV1 = sink(false);
      const [quiet] = pair({}, { requests: { echo: { handle: (_member, value) => value } } });
      await quiet.request("echo", "member", "x");
      expect(marks).toEqual([]);

      work.__karstWorkSinkV1 = sink(true);
      const [a] = pair(
        {},
        {
          requests: { echo: { handle: (_member, value) => value } },
          events: { handle: () => undefined },
        },
      );
      await a.request("echo", "member", "x".repeat(1000));
      // An event names its kind and its update's.
      a.event({ kind: "served", update: { kind: "preview" } });
      a.event({ kind: "history-changed" });
      expect(marks.map((mark) => [mark.name, mark.fields?.kind])).toEqual([
        ["boundary.clone", "request echo.member"],
        ["boundary.clone", "reply echo.member"],
        ["boundary.clone", "event served/preview"],
        ["boundary.clone", "event history-changed"],
      ]);
      expect(marks[0]!.fields?.bytes).toBeGreaterThan(1000);
    } finally {
      if (previous === undefined) delete work.__karstWorkSinkV1;
      else work.__karstWorkSinkV1 = previous;
    }
  });

  it("works over a worker_threads Worker", { timeout: 30_000 }, async () => {
    const worker = new Worker(new URL("./fixtures/boundary-channel-worker.ts", import.meta.url), {
      execArgv: ["--import", import.meta.resolve("tsx")],
    });
    closers.push(() => worker.terminate());
    const events: unknown[] = [];
    const channel = createBoundaryChannel(worker, {
      onError: rethrow,
      events: { handle: (value) => events.push(value) },
    });
    worker.once("exit", () => channel.fail("the authoring Worker exited"));

    expect(await channel.request("echo", "value", { n: 1 })).toEqual({ n: 1 });
    expect(events).toEqual([{ before: "value" }]);

    const body = new Uint8Array([1, 2, 3]);
    expect(await channel.request("echo", "bytes", body, { transfer: [body.buffer] })).toBe(3);
    expect(body.byteLength).toBe(0);

    await expect(channel.request("echo", "fail", null)).rejects.toMatchObject({
      name: "HistoryRequestError",
      code: "KST_HISTORY_REQUEST_INVALID",
      fault: "user",
    });

    const response = (await channel.request("echo", "response", null)) as Response;
    expect(response.status).toBe(201);
    expect(await response.text()).toBe("streamed");

    const pending = channel.request("hang", "", null).catch((error) => error);
    await worker.terminate();
    expectBoundaryFailure(await pending);
  });
});

/// <reference lib="dom.iterable" />
import { afterEach, describe, expect, it, vi } from "vitest";

import { NodeGuest } from "../src/node/host/index";
import { asArrayBuffer, PortEndpoint } from "../src/node/shared/wire/endpoint";
import { decodeFrame, encodeFrame } from "../src/node/shared/wire/frame";
import { channelAttachment, type ChanAttachment } from "../src/node/shared/wire/channels";
import { KIND_CHAN, KIND_CONTROL, KIND_STDIO } from "../src/node/shared/wire/kinds";
import type { ControlCall } from "../src/node/shared/wire/control";
import type { PortEnvelope, WireReply } from "../src/node/shared/wire/message";
import { encodeReply, makeDispatcher } from "../src/node/shared/wire/router";
import {
  SHARED_CHUNK,
  SHARED_HEADER_BYTES,
  SHARED_READY,
  SHARED_STATE,
  SHARED_TOTAL,
  SHARED_WAIT,
} from "../src/node/shared/wire/shared-sync";

const cleanups: (() => void)[] = [];
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  await turn();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const THREAD = `~${"a".repeat(32)}`;
const ROUTE = {
  thread: THREAD,
  moduleBase: "http://127.0.0.1/host/image-v/fs/page/",
  builtinBase: "http://127.0.0.1/host/image-v/v/browser/layer/builtin/",
};

/** Replace only Worker startup: all named requests/events use the real host and MessagePorts. */
async function connected() {
  let transport!: StartupWorker;
  class StartupWorker extends EventTarget {
    wirePort!: MessagePort;
    syncPort!: MessagePort;
    init!: Record<string, unknown>;
    constructor() {
      super();
      transport = this;
    }
    postMessage(envelope: PortEnvelope) {
      this.wirePort = envelope.a![0] as MessagePort;
      this.syncPort = envelope.a![1] as MessagePort;
      const { header } = decodeFrame<{ seq: number; call: Record<string, unknown> }>(envelope.f);
      this.init = header.call;
      const frame = asArrayBuffer(
        encodeReply(KIND_CONTROL, {
          seq: header.seq,
          result: { ok: true, value: { capabilities: { sync: true } } },
        }),
      );
      this.wirePort.postMessage({ f: frame }, [frame]);
    }
    terminate() {}
  }
  vi.stubGlobal("Worker", StartupWorker);
  vi.stubGlobal("crossOriginIsolated", true);
  const host = new NodeGuest("/worker.js", "/", {
    keepalive: true,
    isTTY: false,
    moduleRoute: ROUTE,
  });
  cleanups.push(() => {
    host.terminate();
    transport.wirePort.close();
    transport.syncPort.close();
  });
  await host.ready;
  const channels = await import("../src/node/guest/channels");
  const { wire } = await import("../src/node/guest/port");
  const keepalive = await import("../src/node/guest/keepalive");
  keepalive.setKeepaliveEnabled(true);
  wire.attach(transport.wirePort);
  cleanups.push(() => wire.close());
  return { host, channels, wire, keepalive, transport };
}

function pair() {
  const ports = new MessageChannel();
  cleanups.push(() => {
    ports.port1.close();
    ports.port2.close();
  });
  return ports;
}

describe("async cloned host channels", () => {
  it("round-trips nested handles, streams and clone values and delivers cloned events", async () => {
    const { host, channels, keepalive } = await connected();
    const ports = pair();
    const replyPorts = pair();
    const eventPorts = pair();
    const shared = new SharedArrayBuffer(4);
    const bytes = new Uint8Array([4, 5, 6]);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([7, 8]));
        controller.close();
      },
    });
    const receivedPort = new Promise((resolve) => {
      ports.port1.onmessage = (event) => resolve(event.data);
    });
    host.registerChannelRequest("clones", async (value) => {
      const payload = value as {
        nested: { port: MessagePort };
        map: Map<string, Uint8Array>;
        shared: SharedArrayBuffer;
        stream: ReadableStream<Uint8Array>;
      };
      expect(payload.map).toEqual(new Map([["bytes", bytes]]));
      expect(await new Response(payload.stream).arrayBuffer()).toEqual(
        new Uint8Array([7, 8]).buffer,
      );
      Atomics.store(new Int32Array(payload.shared), 0, 73);
      payload.nested.port.postMessage("request port works");
      cleanups.push(() => payload.nested.port.close());
      const buffer = new ArrayBuffer(3);
      new Uint8Array(buffer).set([9, 10, 11]);
      return {
        value: {
          nested: { port: replyPorts.port2 },
          shared: payload.shared,
          map: new Map([["reply", new Uint8Array(buffer)]]),
        },
        transfer: [replyPorts.port2, buffer],
        afterReply(posted) {
          expect(posted).toBe(true);
          expect(buffer.byteLength).toBe(0);
        },
      };
    });
    const answer = await channels.request<{
      nested: { port: MessagePort };
      shared: SharedArrayBuffer;
      map: Map<string, Uint8Array>;
    }>(
      "clones",
      { nested: { port: ports.port2 }, map: new Map([["bytes", bytes]]), shared, stream },
      [ports.port2, stream],
    );
    expect(await receivedPort).toBe("request port works");
    expect(Atomics.load(new Int32Array(shared), 0)).toBe(73);
    expect(answer.map).toEqual(new Map([["reply", new Uint8Array([9, 10, 11])]]));
    cleanups.push(() => answer.nested.port.close());
    const replyMessage = new Promise((resolve) => {
      replyPorts.port1.onmessage = (event) => resolve(event.data);
    });
    answer.nested.port.postMessage("reply port works");
    expect(await replyMessage).toBe("reply port works");

    const event = new Promise<unknown>((resolve) => {
      cleanups.push(channels.on("change", resolve));
    });
    const replyStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([12]));
        controller.close();
      },
    });
    expect(
      host.postChannelEvent(
        "change",
        {
          nested: { port: eventPorts.port2 },
          shared,
          stream: replyStream,
          map: new Map([["typed", bytes]]),
        },
        [eventPorts.port2, replyStream],
      ),
    ).toBe(true);
    const value = (await event) as {
      nested: { port: MessagePort };
      shared: SharedArrayBuffer;
      stream: ReadableStream<Uint8Array>;
      map: Map<string, Uint8Array>;
    };
    expect(value.map).toEqual(new Map([["typed", bytes]]));
    expect(await new Response(value.stream).arrayBuffer()).toEqual(new Uint8Array([12]).buffer);
    const eventMessage = new Promise((resolve) => {
      eventPorts.port1.onmessage = (event) => resolve(event.data);
    });
    value.nested.port.postMessage("event port works");
    expect(await eventMessage).toBe("event port works");
    value.nested.port.close();
    await turn();
    expect(keepalive.refCount()).toBe(0);
  });

  it("holds a pending request, releases rejection paths, and leaves event subscriptions unrefed", async () => {
    const { host, channels, keepalive } = await connected();
    let finish!: (answer: { value: unknown }) => void;
    const entered = deferred<void>();
    host.registerChannelRequest("pending", () => {
      entered.resolve();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    cleanups.push(channels.on("change", () => {}));
    expect(keepalive.refCount()).toBe(0);
    const request = channels.request("pending", undefined);
    await entered.promise;
    expect(keepalive.refCount()).toBe(1);
    finish({ value: undefined });
    expect(await request).toBeUndefined();
    await turn();
    expect(keepalive.refCount()).toBe(0);
    await expect(channels.request("pending", { uncloneable() {} })).rejects.toMatchObject({
      name: "DataCloneError",
    });
    await expect(channels.request("unregistered", null)).rejects.toMatchObject({ code: "ENOSYS" });
    await turn();
    expect(keepalive.refCount()).toBe(0);
    expect(host.postChannelEvent("change", { uncloneable() {} })).toBe(false);
  });

  it("runs the lateness probe and its reports outside the keepalive count, so an idle guest still exits", async () => {
    const { host, keepalive } = await connected();
    await import("../src/node/guest/resources");
    const reports: unknown[] = [];
    const reported = deferred<void>();
    host.registerChannelRequest("browser-node:lateness", (report) => {
      reports.push(report);
      reported.resolve();
      return { value: null };
    });
    expect(host.postChannelEvent("browser-node:runtime", { t: "lateness", on: true })).toBe(true);
    await turn();
    expect(keepalive.refCount()).toBe(0);
    await reported.promise;
    expect(reports[0]).toEqual({ worstMs: expect.any(Number) });
    expect(keepalive.refCount()).toBe(0);
    host.postChannelEvent("browser-node:runtime", { t: "lateness", on: false });
    await turn();
    expect(keepalive.refCount()).toBe(0);
  });

  it("preserves generic refusal codes, exact messages and opaque structured-clone metadata", async () => {
    const { host, channels } = await connected();
    const metadata = {
      map: new Map([["repair", new Uint8Array([3, 2, 1])]]),
      shared: new SharedArrayBuffer(4),
    };
    host.registerChannelRequest("refuse", () => {
      throw Object.assign(new Error("embedder refusal text"), {
        code: "EMBEDDER_DENIED",
        metadata,
      });
    });
    const failure = await channels.request("refuse", {}).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      name: "Error",
      code: "EMBEDDER_DENIED",
      message: "embedder refusal text",
      metadata,
    });
    expect(failure).not.toHaveProperty("errno");
    for (const code of [
      "ERR_BROWSER_NODE_CHANNEL_REFUSED",
      "ESRCH",
      "EPIPE",
      "EADDRINUSE",
      "ECONNREFUSED",
    ]) {
      host.registerChannelRequest("refuse", () => {
        throw Object.assign(new Error(`${code} text`), { code });
      });
      await expect(channels.request("refuse", {})).rejects.toMatchObject({
        code,
        message: `${code} text`,
      });
    }
  });

  it("posts the reply before its continuation, which may then publish a lifecycle event", async () => {
    const { host, channels } = await connected();
    const order: string[] = [];
    const continuation = vi.fn((posted: boolean) => {
      expect(posted).toBe(true);
      host.postChannelEvent("exit", 0);
    });
    const event = new Promise<void>((resolve) => {
      cleanups.push(
        channels.on("exit", () => {
          order.push("exit");
          resolve();
        }),
      );
    });
    host.registerChannelRequest("start", () => ({ value: "handle", afterReply: continuation }));
    expect(
      await channels.request("start", null).then((value) => {
        order.push("reply");
        return value;
      }),
    ).toBe("handle");
    await event;
    expect(order).toEqual(["reply", "exit"]);
    expect(continuation).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("posts an explicit refusal with metadata before its cleanup publishes exit", async () => {
    const { host, channels } = await connected();
    const order: string[] = [];
    const metadata = new Map([["reason", "failed init"]]);
    const afterReply = vi.fn((posted: boolean) => {
      expect(posted).toBe(true);
      host.postChannelEvent("exit", 1);
    });
    const event = new Promise<void>((resolve) => {
      cleanups.push(
        channels.on("exit", () => {
          order.push("exit");
          resolve();
        }),
      );
    });
    host.registerChannelRequest("start", () => ({
      error: Object.assign(new Error("initialization refused"), {
        code: "EMBEDDER_INIT",
        metadata,
      }),
      afterReply,
    }));
    const failure = await channels.request("start", null).catch((error: unknown) => {
      order.push("refusal");
      return error;
    });
    expect(failure).toMatchObject({
      code: "EMBEDDER_INIT",
      message: "initialization refused",
      metadata,
    });
    await event;
    expect(order).toEqual(["refusal", "exit"]);
    expect(afterReply).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("rejects an uncloneable reply and runs its cleanup exactly once with false", async () => {
    const { host, channels, keepalive } = await connected();
    const cleanup = vi.fn();
    host.registerChannelRequest("bad-reply", () => ({
      value: { uncloneable() {} },
      afterReply: cleanup,
    }));
    await expect(channels.request("bad-reply", null)).rejects.toMatchObject({ code: "EIO" });
    expect(cleanup).toHaveBeenCalledExactlyOnceWith(false);
    await turn();
    expect(keepalive.refCount()).toBe(0);
  });

  it("rejects a failed reply transfer and runs its cleanup exactly once with false", async () => {
    const { host, channels } = await connected();
    const cleanup = vi.fn();
    const ports = pair();
    // A handle present in the cloned payload but absent from the transfer list cannot post.
    host.registerChannelRequest("bad-transfer", () => ({
      value: { port: ports.port2 },
      afterReply: cleanup,
    }));
    await expect(channels.request("bad-transfer", null)).rejects.toMatchObject({ code: "EIO" });
    expect(cleanup).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("retains queued stdout in order when a carrier fails encoding or structured clone", async () => {
    const { host, channels, wire } = await connected();
    host.registerChannelRequest("ok", () => ({ value: "ok" }));
    const enqueue = (text: string) =>
      wire.outbound.enqueue(KIND_STDIO, "io.write", { fd: 1 }, [new TextEncoder().encode(text)]);
    enqueue("before clone\n");
    await expect(channels.request("ok", { uncloneable() {} })).rejects.toMatchObject({
      name: "DataCloneError",
    });
    enqueue("before encode\n");
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    await expect(
      wire.call(KIND_CHAN, { op: "chan.request", name: "ok", valueAttachment: 0, cyclic }),
    ).rejects.toThrow();
    enqueue("before event\n");
    expect(
      wire.post(
        KIND_CHAN,
        { op: "chan.event", name: "bad", valueAttachment: 0 },
        { attach: [{ uncloneable() {} }] },
      ),
    ).toBe(false);
    const reader = host.console.stdout.getReader();
    try {
      expect(await channels.request("ok", null)).toBe("ok");
      let stdout = "";
      while (stdout.split("\n").length < 4) {
        const { value, done } = await reader.read();
        if (done) break;
        stdout += new TextDecoder().decode(value);
      }
      expect(stdout).toBe("before clone\nbefore encode\nbefore event\n");
    } finally {
      reader.releaseLock();
    }
  });

  it("runs cleanup with false if the endpoint closes while a handler is pending", async () => {
    const { host, channels, keepalive } = await connected();
    let finish!: (answer: { value: unknown; afterReply(posted: boolean): void }) => void;
    const entered = deferred<void>();
    const cleaned = deferred<boolean>();
    host.registerChannelRequest("pending", () => {
      entered.resolve();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const request = channels.request("pending", null);
    await entered.promise;
    const rejected = expect(request).rejects.toThrow("Worker terminated");
    host.terminate();
    // Flush settlement owns closing the host endpoint. Wait for the request's failure first.
    // A real terminating Worker closes its own endpoint too; this fake worker only closes ports.
    const { wire } = await import("../src/node/guest/port");
    wire.close(new Error("Worker terminated"));
    await rejected;
    await turn();
    finish({ value: "late", afterReply: cleaned.resolve });
    expect(await cleaned.promise).toBe(false);
    expect(host.postChannelEvent("exit", 0)).toBe(false);
    await turn();
    expect(keepalive.refCount()).toBe(0);
  });

  it("runs a cloned request once per call, even under a repeated sequence number", async () => {
    const { host, wire } = await connected();
    let clonedRuns = 0;
    host.registerChannelRequest("cloned", () => ({ value: ++clonedRuns }));
    for (let run = 1; run <= 2; run++) {
      const answer = await wire.callWithSeq(
        101,
        KIND_CHAN,
        { op: "chan.request", name: "cloned", valueAttachment: 0 },
        { attach: [null] },
      );
      expect(answer.decoded.header.result.ok).toBe(true);
      if (!answer.decoded.header.result.ok) throw new Error("request failed");
      const descriptor = answer.decoded.header.result.value as ChanAttachment;
      expect(channelAttachment(answer.attachments, descriptor.valueAttachment)).toBe(run);
    }
  });

  it("refuses manually formed async-only operations at the host shared-sync boundary", async () => {
    const { host, transport } = await connected();
    const handler = vi.fn(() => ({ value: "must not run" }));
    host.registerChannelRequest("cloned", handler);
    const buffer = new SharedArrayBuffer(SHARED_HEADER_BYTES + 4096);
    const control = new Int32Array(buffer, 0, SHARED_HEADER_BYTES / 4);
    transport.syncPort.postMessage({ t: "buffer", buffer });
    for (const op of ["chan.request", "chan.event"]) {
      Atomics.store(control, SHARED_STATE, SHARED_WAIT);
      const frame = asArrayBuffer(
        encodeFrame(
          { seq: 87, call: { op, name: "cloned", valueAttachment: 0 } },
          undefined,
          KIND_CHAN,
        ),
      );
      transport.syncPort.postMessage({ t: "op", frame }, [frame]);
      while (Atomics.load(control, SHARED_STATE) !== SHARED_READY) {
        const waitAsync: (array: Int32Array, index: number, value: number) => { value: unknown } =
          Reflect.get(Atomics, "waitAsync");
        await waitAsync(control, SHARED_STATE, SHARED_WAIT).value;
      }
      const data = new Uint8Array(buffer, SHARED_HEADER_BYTES, Atomics.load(control, SHARED_TOTAL));
      const answer = decodeFrame<WireReply>(data).header;
      expect(answer).toMatchObject({ seq: 87, result: { ok: false, error: { code: "ENOSYS" } } });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("writes the next chunk of a shared-sync answer only after the worker took the last one", async () => {
    const { transport } = await connected();
    // A 16-byte data region splits the refusal answer into several chunks.
    const buffer = new SharedArrayBuffer(SHARED_HEADER_BYTES + 16);
    const control = new Int32Array(buffer, 0, SHARED_HEADER_BYTES / 4);
    const data = new Uint8Array(buffer, SHARED_HEADER_BYTES);
    const waitAsync: (
      array: Int32Array,
      index: number,
      value: number,
      timeout: number,
    ) => { value: unknown } = Reflect.get(Atomics, "waitAsync");
    const ready = async () => {
      for (const deadline = Date.now() + 5_000; ;) {
        if (Atomics.load(control, SHARED_STATE) === SHARED_READY) return;
        if (Date.now() > deadline) throw new Error("the page wrote no further chunk");
        await waitAsync(control, SHARED_STATE, SHARED_WAIT, 100).value;
      }
    };
    transport.syncPort.postMessage({ t: "buffer", buffer });
    Atomics.store(control, SHARED_STATE, SHARED_WAIT);
    const frame = asArrayBuffer(
      encodeFrame(
        { seq: 88, call: { op: "chan.request", name: "cloned", valueAttachment: 0 } },
        undefined,
        KIND_CHAN,
      ),
    );
    transport.syncPort.postMessage({ t: "op", frame }, [frame]);
    await ready();
    const total = Atomics.load(control, SHARED_TOTAL);
    expect(total).toBeGreaterThan(3 * data.length);
    const answer = new Uint8Array(total);
    for (let offset = 0, taken = 0; ;) {
      const size = Atomics.load(control, SHARED_CHUNK);
      answer.set(data.subarray(0, size), offset);
      offset += size;
      taken += 1;
      if (offset >= total) break;
      Atomics.store(control, SHARED_STATE, SHARED_WAIT);
      Atomics.notify(control, SHARED_STATE);
      await ready();
      if (taken === 1) {
        // A wake that matches no state change: a worker preempted between its store and its
        // notify wakes the page only after the page saw the store, wrote this chunk and parked.
        Atomics.notify(control, SHARED_STATE);
        for (let turns = 0; turns < 5; turns++) await turn();
      }
    }
    expect(decodeFrame<WireReply>(answer).header).toMatchObject({
      seq: 88,
      result: { ok: false, error: { code: "ENOSYS" } },
    });
  });
});

describe("reply encoding continuation", () => {
  it("reports false exactly once when a handler's JSON reply cannot be encoded", async () => {
    const endpoint = new PortEndpoint();
    const ports = pair();
    endpoint.attach(ports.port1);
    cleanups.push(() => endpoint.close());
    const client = new PortEndpoint();
    client.attach(ports.port2);
    cleanups.push(() => client.close());
    const afterReply = vi.fn();
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    endpoint.router.register(
      KIND_CHAN,
      makeDispatcher(KIND_CHAN, async () => ({ value: cyclic, afterReply })),
    );
    const answer = await client.call(KIND_CHAN, {
      op: "chan.request",
      name: "cyclic",
      valueAttachment: 0,
    });
    expect(answer.decoded.header.result).toMatchObject({ ok: false, error: { code: "EIO" } });
    expect(afterReply).toHaveBeenCalledExactlyOnceWith(false);
  });
});

describe("run fd settlement", () => {
  it.each(["saved", "failed"] as const)(
    "awaits a termination close started after the control reply (%s)",
    async (outcome) => {
      const { host, wire } = await connected();
      wire.router.register(
        KIND_CONTROL,
        makeDispatcher(KIND_CONTROL, async () => ({ value: { exitCode: 0 } })),
      );
      const closed = deferred<"saved" | "failed">();
      const flushError = Object.assign(new Error("fd 3 close could not be saved"), {
        code: "ERR_BROWSER_NODE_FD_FLUSH",
      });
      const order: string[] = [];
      const close = vi.spyOn(host.vfs, "closeSession").mockImplementation(() => {
        order.push("close");
        return closed.promise.then((result) => {
          if (result === "failed") throw flushError;
        });
      });
      const sync = vi.spyOn(host.vfs, "syncSession").mockImplementation(async () => {
        // Termination removed the descriptors already; this flush has no remaining handles.
        expect(close).toHaveBeenCalledTimes(1);
        order.push("sync");
      });
      const call = PortEndpoint.prototype.call;
      const intercept = vi.spyOn(PortEndpoint.prototype, "call").mockImplementation(function (
        this: PortEndpoint,
        ...args
      ) {
        return call.apply(this, args).then((answer) => {
          if (args[0] === KIND_CONTROL) {
            expect(answer.decoded.header.result).toEqual({ ok: true, value: { exitCode: 0 } });
            // The real reply has settled, before NodeGuest's execute continuation resumes.
            order.push("reply");
            host.terminate();
          }
          return answer;
        });
      });
      cleanups.push(() => intercept.mockRestore());
      let settled = false;
      const result = host
        .require("/target.cjs")
        .then(
          (code) => code,
          (error: unknown) => error,
        )
        .then((value) => {
          settled = true;
          return value;
        });
      await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
      await turn();
      expect(order).toEqual(["reply", "close", "sync"]);
      expect(settled).toBe(false);
      closed.resolve(outcome);
      if (outcome === "saved") expect(await result).toBe(0);
      else expect(await result).toBe(flushError);
      expect(close).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps a target error pending until buffered fd writes land, retaining its code and metadata", async () => {
    const { host, wire } = await connected();
    const metadata = { stage: "target", details: new Map([["file", "/target.cjs"]]) };
    wire.router.register(
      KIND_CONTROL,
      makeDispatcher(KIND_CONTROL, () => {
        throw Object.assign(new Error("target failed"), { code: "TARGET_FAILED", metadata });
      }),
    );
    const flush = deferred<void>();
    const sync = vi.spyOn(host.vfs, "syncSession").mockImplementation(() => flush.promise);
    let settled = false;
    const failure = host
      .require("/target.cjs")
      .catch((error: unknown) => error)
      .then((error) => {
        settled = true;
        return error;
      });
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    expect(settled).toBe(false);
    flush.resolve();
    expect(await failure).toMatchObject({
      code: "TARGET_FAILED",
      message: "target failed",
      metadata,
    });
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("reports a failed fd flush before an initializer error can settle the run", async () => {
    const { host, wire } = await connected();
    wire.router.register(
      KIND_CONTROL,
      makeDispatcher(KIND_CONTROL, (call, _parts, attachments) => {
        expect(call).toMatchObject({
          op: "ctl.execute",
          target: "/target.cjs",
          optionsAttachment: 0,
        });
        expect(attachments[0]).toMatchObject({
          initializer: { target: "/init.cjs", module: "cjs" },
        });
        throw Object.assign(new Error("initializer failed"), { code: "INIT_FAILED" });
      }),
    );
    const flushError = Object.assign(new Error("fd 3 could not be saved"), {
      code: "ERR_BROWSER_NODE_FD_FLUSH",
    });
    const sync = vi.spyOn(host.vfs, "syncSession").mockRejectedValue(flushError);
    await expect(
      host.require("/target.cjs", { initializer: { target: "/init.cjs", module: "cjs" } }),
    ).rejects.toBe(flushError);
    expect(sync).toHaveBeenCalledTimes(1);
  });
});

describe("module requests relayed to a Worker (ctl.lower)", () => {
  const route = ROUTE;
  const request = { thread: THREAD, kind: "esm" as const, path: "/workspace/a.js", query: "?q=1" };

  /** The Worker half as guest/index.ts wires it: `ctl.init` stores the route and `ctl.lower` goes to the handler. */
  async function lowering() {
    const connection = await connected();
    const handler = await import("../src/node/guest/module/lower-handler");
    handler.setModuleRoute(
      connection.transport.init.thread,
      connection.transport.init.moduleBase,
      connection.transport.init.builtinBase,
    );
    connection.wire.router.register(
      KIND_CONTROL,
      makeDispatcher<ControlCall>(KIND_CONTROL, async (call) => {
        if (call.op !== "ctl.lower") throw new Error(`unexpected ${call.op}`);
        return handler.answerLower(call);
      }),
    );
    return { ...connection, handler };
  }

  it("relays a request to the installed handler and returns its status, content type and body bytes", async () => {
    const { host, handler, transport } = await lowering();
    expect(transport.init).toMatchObject({
      thread: THREAD,
      moduleBase: route.moduleBase,
      builtinBase: route.builtinBase,
    });
    expect(handler.moduleRoute()).toEqual(route);
    const seen: unknown[] = [];
    let body: string | Uint8Array = "export const a = 1;\n";
    handler.setLowerHandler(async (asked: unknown) => {
      seen.push(asked);
      return { status: 200, contentType: "text/javascript; charset=utf-8", body };
    });
    const served = await host.lowerModule(request);
    expect(seen).toEqual([request]);
    expect(served.status).toBe(200);
    expect(served.contentType).toBe("text/javascript; charset=utf-8");
    expect(new TextDecoder().decode(served.body)).toBe("export const a = 1;\n");
    body = new TextEncoder().encode('{"a":1}');
    expect(
      new TextDecoder().decode(
        (await host.lowerModule({ ...request, kind: "json", path: "/workspace/a.json", query: "" }))
          .body,
      ),
    ).toBe('{"a":1}');
  });

  it("answers coded errors, never an empty module: no handler, another thread, a malformed answer", async () => {
    const { host, handler } = await lowering();
    await expect(host.lowerModule(request)).rejects.toMatchObject({
      code: "ERR_BROWSER_NODE_LOWER_UNAVAILABLE",
    });
    let answer: () => unknown = () => ({ status: 204, contentType: "text/javascript", body: "" });
    handler.setLowerHandler(() => answer());
    expect(() => handler.setLowerHandler(() => undefined)).toThrow(
      expect.objectContaining({ code: "ERR_BROWSER_NODE_LOWER_HANDLER_SET" }),
    );
    await expect(
      host.lowerModule({ ...request, thread: `~${"b".repeat(32)}` }),
    ).rejects.toMatchObject({ code: "ERR_BROWSER_NODE_LOWER_THREAD" });
    await expect(host.lowerModule(request)).rejects.toMatchObject({
      code: "ERR_BROWSER_NODE_LOWER_ANSWER",
    });
    answer = () => undefined;
    await expect(host.lowerModule(request)).rejects.toMatchObject({
      code: "ERR_BROWSER_NODE_LOWER_ANSWER",
    });
    answer = () => {
      throw Object.assign(new Error("cannot find module"), { code: "ERR_MODULE_NOT_FOUND" });
    };
    await expect(host.lowerModule(request)).rejects.toMatchObject({
      code: "ERR_MODULE_NOT_FOUND",
      message: "cannot find module",
    });
  });

  it("refuses a ctl.init without the whole route, coded", async () => {
    const handler = await import("../src/node/guest/module/lower-handler");
    const refused = expect.objectContaining({ code: "ERR_BROWSER_NODE_MODULE_ROUTE" });
    expect(() => handler.moduleRoute()).toThrow(refused);
    expect(() => handler.setModuleRoute(undefined, undefined, undefined)).toThrow(refused);
    expect(() => handler.setModuleRoute(THREAD, route.moduleBase, undefined)).toThrow(refused);
  });

  it("refuses to construct a NodeGuest without the whole route, coded, before starting a Worker", () => {
    const started = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        constructor() {
          started();
        }
      },
    );
    const refused = expect.objectContaining({ code: "ERR_BROWSER_NODE_MODULE_ROUTE" });
    const make = (options: unknown) => () =>
      new NodeGuest("/worker.js", "/", options as ConstructorParameters<typeof NodeGuest>[2]);
    expect(make(undefined)).toThrow(refused);
    expect(make({})).toThrow(refused);
    expect(make({ moduleRoute: { thread: THREAD, moduleBase: route.moduleBase } })).toThrow(
      refused,
    );
    expect(started).not.toHaveBeenCalled();
  });

  it("rejects a request pending when the Worker ends, and every later one; `ended` resolves", async () => {
    const { host, handler, wire } = await lowering();
    const entered = deferred<void>();
    handler.setLowerHandler(() => {
      entered.resolve();
      return new Promise(() => {});
    });
    let ended = false;
    void host.ended.then(() => {
      ended = true;
    });
    const pending = host.lowerModule(request);
    const rejected = expect(pending).rejects.toThrow("Worker terminated");
    await entered.promise;
    expect(ended).toBe(false);
    host.terminate();
    // A real Worker's endpoint ends with it; this fake one only loses its ports.
    wire.close(new Error("Worker terminated"));
    await rejected;
    await host.ended;
    await expect(host.lowerModule(request)).rejects.toThrow("Worker terminated");
  });
});

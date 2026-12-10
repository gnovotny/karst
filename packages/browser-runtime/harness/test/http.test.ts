// HTTP over a per-request counted port pair. The framing helpers run
// over Node MessageChannels with the page's counters; no case relies on the port `close` event,
// which Chrome does not fire: a peer's end is reported as the page reports it (`peer-gone`). The
// browser HTTP endpoints run against the real page broker (`runtime.js`) with a fake NodeGuest,
// so peers are the ids the page assigns.
import { Worker, type TransferListItem } from "node:worker_threads";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Request as NodeRequest, Response as NodeResponse } from "../../web/fetch-classes.js";
import {
  ACCEPTOR_SIDE,
  INITIATOR_SIDE,
  createLinkCounts,
  postCounted,
  requestOverPort,
  serveOverPort,
  type FetchHandler,
  type Link,
} from "../../web/protocol.js";
import { startHttpRuntime, type HttpFixture } from "./http-fixture.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const text = (bytes: Uint8Array | undefined): string => decoder.decode(bytes);

async function until<T>(read: () => T | undefined | false, ms = 2_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error("the exchange did not advance");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** A body source the test drives: `push`/`end`/`fail`, with pulls and cancels recorded. */
function source() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const state = { pulls: 0, cancelled: undefined as unknown, cancelledAt: 0 };
  const stream = new ReadableStream<Uint8Array>(
    {
      start(created) {
        controller = created;
      },
      pull() {
        state.pulls += 1;
      },
      cancel(reason) {
        state.cancelled = reason ?? "cancelled";
        state.cancelledAt = Date.now();
      },
    },
    { highWaterMark: 0 },
  );
  return {
    stream,
    state,
    push: (value: string) => controller.enqueue(encoder.encode(value)),
    end: () => controller.close(),
    fail: (error: Error) => controller.error(error),
  };
}

/**
 * A request pair as the page mints it: `caller` and `server` links over one MessageChannel and its
 * counters. `callerGone()`/`serverGone()` report that side's Worker ended, as the page's
 * `peer-gone` does; nothing else tells the other side.
 */
function pair() {
  const { port1, port2 } = new MessageChannel();
  const counts = createLinkCounts();
  const watching = [new Set<() => void>(), new Set<() => void>()] as const;
  const link = (port: MessagePort, peer: 0 | 1): Link => ({
    port,
    counts,
    watch(onGone) {
      watching[peer].add(onGone);
      return () => {
        watching[peer].delete(onGone);
      };
    },
  });
  const gone = (side: 0 | 1) => () => {
    for (const onGone of [...watching[side]]) onGone();
  };
  return {
    caller: link(port1, ACCEPTOR_SIDE),
    server: link(port2, INITIATOR_SIDE),
    counts,
    callerGone: gone(INITIATOR_SIDE),
    serverGone: gone(ACCEPTOR_SIDE),
  };
}

/** One exchange over a fresh pair: `caller` is the request side, `server` the handler's. */
function exchange(handler: FetchHandler) {
  const links = pair();
  const served = serveOverPort(links.server, handler);
  return { ...links, served };
}

const opened: Array<() => void> = [];
/**
 * A peer in its own `worker_threads` thread with `protocol` (protocol.js) loaded; it receives
 * its end as `{ port, counts }` and builds its link with `link(message)`. Terminating it ends the
 * peer without any of its code running; the test then reports the end, as the page would.
 */
function peerThread(body: string) {
  const worker = new Worker(
    `
    const { parentPort, workerData } = require("node:worker_threads");
    setInterval(() => {}, 2 ** 30);
    const link = ({ port, counts }) => ({ port, counts, watch: () => () => {} });
    import(workerData.protocol).then((protocol) => {
      ${body}
      parentPort.postMessage("ready");
    });`,
    {
      eval: true,
      workerData: { protocol: new URL("../../web/protocol.js", import.meta.url).href },
    },
  );
  const next = (expected: string) =>
    new Promise<void>((resolve, reject) => {
      const onMessage = (message: unknown) => {
        if (message !== expected) return;
        worker.off("message", onMessage);
        resolve();
      };
      worker.on("message", onMessage);
      worker.once("error", reject);
    });
  const ready = next("ready");
  opened.push(() => {
    void worker.terminate();
  });
  return { worker, ready, next };
}

afterEach(() => {
  for (const close of opened.splice(0)) close();
});

describe("HTTP over a request port", () => {
  it("streams the request and the response body both ways, chunk by chunk", async () => {
    const upload = source();
    const download = source();
    const seen: string[] = [];
    let handlerRequest: Request | undefined;
    const { caller, served } = exchange(async (request) => {
      handlerRequest = request;
      void (async () => {
        for await (const chunk of request.body!) seen.push(text(chunk));
      })();
      return new Response(download.stream, { status: 201, statusText: "Made" });
    });
    const responding = requestOverPort(
      caller,
      new Request("http://127.0.0.1:4100/upload", {
        method: "POST",
        body: upload.stream,
        duplex: "half",
      } as RequestInit),
    );
    upload.push("one");
    await until(() => seen.includes("one"));
    const response = await responding;
    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Made");
    expect(handlerRequest?.headers.get("host")).toBe("127.0.0.1:4100");
    // The response is already readable while the request body still streams.
    upload.push("two");
    await until(() => seen.includes("two"));
    upload.end();
    const reader = response.body!.getReader();
    const first = reader.read();
    download.push("alpha");
    expect(text((await first).value)).toBe("alpha");
    const second = reader.read();
    download.push("beta");
    download.end();
    expect(text((await second).value)).toBe("beta");
    expect((await reader.read()).done).toBe(true);
    await served;
    expect(seen).toEqual(["one", "two"]);
  });

  it("pulls the server's source only as the caller reads", async () => {
    let produced = 0;
    const endless = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          produced += 1;
          controller.enqueue(encoder.encode(String(produced)));
        },
      },
      { highWaterMark: 0 },
    );
    const { caller } = exchange(async () => new Response(endless));
    const response = await requestOverPort(caller, new Request("http://127.0.0.1:4100/"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Nothing read yet: one chunk crosses per pull, so nothing is read ahead.
    expect(produced).toBe(0);
    const reader = response.body!.getReader();
    for (let read = 0; read < 5; read += 1) await reader.read();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(produced).toBe(5);
    await reader.cancel();
  });

  it("carries the headers browsers guard: Cookie, Host, Origin, Referer and every Set-Cookie", async () => {
    let received: Request | undefined;
    let rebuilt: Request | undefined;
    const { caller } = exchange(async (incoming) => {
      received = incoming;
      // As projectBrowserHttpHandler: a new URL with the incoming headers, signal and byte body.
      rebuilt = new NodeRequest(`http://app.test:3000${new URL(incoming.url).pathname}`, {
        method: incoming.method,
        headers: incoming.headers,
        signal: incoming.signal,
        body: new Uint8Array(await incoming.arrayBuffer()),
      });
      const response = new NodeResponse(await rebuilt.text(), {
        headers: [
          ["set-cookie", "a=1; HttpOnly"],
          ["x-kind", "test"],
        ],
      });
      // As the gateway's reload marker: a cookie set on a constructed response.
      response.headers.append("set-cookie", "b=2");
      return response;
    });
    const request = new NodeRequest("http://127.0.0.1:4100/path", {
      method: "POST",
      body: "sent",
      headers: [
        ["cookie", "session=keep"],
        ["host", "127.0.0.1:4003"],
        ["origin", "http://127.0.0.1:4003"],
        ["referer", "http://127.0.0.1:4003/page"],
      ],
    });
    const response = await requestOverPort(caller, request);
    const guarded = {
      cookie: "session=keep",
      host: "127.0.0.1:4003",
      origin: "http://127.0.0.1:4003",
      referer: "http://127.0.0.1:4003/page",
    };
    for (const seen of [received!, rebuilt!]) {
      expect(seen).toBeInstanceOf(NodeRequest);
      expect(
        Object.fromEntries(Object.keys(guarded).map((name) => [name, seen.headers.get(name)])),
      ).toEqual(guarded);
    }
    expect(response).toBeInstanceOf(NodeResponse);
    expect(response.headers.getSetCookie()).toEqual(["a=1; HttpOnly", "b=2"]);
    expect(response.headers.get("x-kind")).toBe("test");
    expect(await response.text()).toBe("sent");
  });

  it("aborts the handler's signal and rejects with the reason when the caller aborts before the response", async () => {
    let signal: AbortSignal | undefined;
    const { caller, served } = exchange((request) => {
      signal = request.signal;
      return new Promise<Response>(() => {});
    });
    const controller = new AbortController();
    const responding = requestOverPort(caller, new Request("http://127.0.0.1:4100/"), {
      signal: controller.signal,
    });
    await until(() => signal);
    controller.abort();
    await expect(responding).rejects.toMatchObject({ name: "AbortError" });
    await served;
    expect(signal?.aborted).toBe(true);
  });

  it("errors the body, cancels the server's source and aborts its signal when the caller aborts mid-body", async () => {
    const download = source();
    let signal: AbortSignal | undefined;
    const { caller, served } = exchange(async (request) => {
      signal = request.signal;
      return new Response(download.stream);
    });
    const controller = new AbortController();
    const response = await requestOverPort(caller, new Request("http://127.0.0.1:4100/"), {
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    const first = reader.read();
    download.push("partial");
    expect(text((await first).value)).toBe("partial");
    const pending = reader.read();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await served;
    expect(signal?.aborted).toBe(true);
    await until(() => download.state.cancelled !== undefined);
  });

  it("cancels the server's source when the caller cancels the response body", async () => {
    const download = source();
    let signal: AbortSignal | undefined;
    const { caller, served } = exchange(async (request) => {
      signal = request.signal;
      return new Response(download.stream);
    });
    const response = await requestOverPort(caller, new Request("http://127.0.0.1:4100/"));
    const reader = response.body!.getReader();
    const first = reader.read();
    download.push("first");
    await first;
    await reader.cancel("enough");
    await until(() => download.state.cancelled !== undefined);
    await served;
    expect(signal?.aborted).toBe(true);
  });

  it("delivers what the server sent before its Worker exited, then errors the body with ECONNRESET", async () => {
    // The server posts its last chunk and exits at once; the end is reported after the thread is
    // gone, possibly ahead of that chunk, which must still arrive.
    const server = peerThread(`
      parentPort.once("message", (end) => {
        let pulls = 0;
        void protocol.serveOverPort(link(end), async () => new Response(new ReadableStream({
          pull(controller) {
            pulls += 1;
            controller.enqueue(new TextEncoder().encode(pulls === 1 ? "before" : "last"));
            if (pulls === 2) setTimeout(() => process.exit(0), 0);
          },
        }, { highWaterMark: 0 })));
      });`);
    const { caller, server: serverEnd, counts, serverGone } = pair();
    await server.ready;
    server.worker.postMessage({ port: serverEnd.port, counts }, [
      serverEnd.port,
    ] as unknown as TransferListItem[]);
    const exited = new Promise((resolve) => server.worker.once("exit", resolve));
    const response = await requestOverPort(caller, new Request("http://127.0.0.1:4100/"));
    const reader = response.body!.getReader();
    expect(text((await reader.read()).value)).toBe("before");
    const last = reader.read();
    await exited;
    serverGone();
    expect(text((await last).value)).toBe("last");
    await expect(reader.read()).rejects.toMatchObject({ code: "ECONNRESET" });
  });

  it("errors a pending body read with ECONNRESET when the server's Worker is terminated mid-stream", async () => {
    // The server runs in a thread that is terminated: nothing of it reacts, as with an ended Worker.
    const server = peerThread(`
      parentPort.once("message", (end) => {
        let sent = false;
        void protocol.serveOverPort(link(end), async () => new Response(new ReadableStream({
          pull(controller) {
            if (sent) { parentPort.postMessage("stalled"); return new Promise(() => {}); }
            sent = true;
            controller.enqueue(new TextEncoder().encode("before"));
          },
        }, { highWaterMark: 0 })));
      });`);
    const { caller, server: serverEnd, counts, serverGone } = pair();
    await server.ready;
    server.worker.postMessage({ port: serverEnd.port, counts }, [
      serverEnd.port,
    ] as unknown as TransferListItem[]);
    const response = await requestOverPort(caller, new Request("http://127.0.0.1:4100/"));
    const reader = response.body!.getReader();
    expect(text((await reader.read()).value)).toBe("before");
    const pending = reader.read().then(
      () => undefined,
      (error: unknown) => error,
    );
    await server.next("stalled");
    await server.worker.terminate();
    serverGone();
    expect(await pending).toMatchObject({ code: "ECONNRESET" });
  });

  it("keeps replies the server posted before a peer-gone report that overtook them", async () => {
    const { caller, server, serverGone } = pair();
    const request = new Promise<unknown>((resolve) => {
      server.port.addEventListener("message", ({ data }) => resolve(data), { once: true });
      server.port.start();
    });
    const responding = requestOverPort(caller, new Request("http://127.0.0.1:4100/"));
    expect(await request).toMatchObject({ t: "request", body: false });
    const pulled = new Promise((resolve) => {
      server.port.addEventListener("message", resolve, { once: true });
    });
    postCounted(server.port, server.counts, ACCEPTOR_SIDE, {
      t: "response",
      status: 200,
      statusText: "",
      headers: [],
      body: true,
    });
    const response = await responding;
    const reader = response.body!.getReader();
    const first = reader.read();
    expect(await pulled).toMatchObject({ data: { t: "pull" } });
    const chunk = encoder.encode("final").buffer;
    postCounted(server.port, server.counts, ACCEPTOR_SIDE, { t: "chunk", b: chunk }, [chunk]);
    // Reported in the same task as the post, so the report reaches the caller first.
    serverGone();
    expect(text((await first).value)).toBe("final");
    await expect(reader.read()).rejects.toMatchObject({ code: "ECONNRESET" });
  });

  it("rejects with ECONNRESET when the server's Worker ends before it answered", async () => {
    const { caller, server, serverGone } = pair();
    server.port.start();
    const responding = requestOverPort(caller, new Request("http://127.0.0.1:4100/"));
    serverGone();
    await expect(responding).rejects.toMatchObject({ code: "ECONNRESET" });
  });

  it("aborts the handler and errors its request body when the caller's Worker ends mid-upload", async () => {
    const callerThread = peerThread(`
      parentPort.once("message", (end) => {
        let sent = false;
        const body = new ReadableStream({
          pull(controller) {
            if (sent) return new Promise(() => {});
            sent = true;
            controller.enqueue(new TextEncoder().encode("some"));
          },
        }, { highWaterMark: 0 });
        void protocol.requestOverPort(link(end), new Request("http://127.0.0.1:4100/", { method: "POST", body, duplex: "half" }))
          .catch(() => {});
      });`);
    let signal: AbortSignal | undefined;
    let bodyError: unknown;
    let first: string | undefined;
    const { caller, server, counts, callerGone } = pair();
    const served = serveOverPort(server, async (request) => {
      signal = request.signal;
      const reader = request.body!.getReader();
      try {
        first = text((await reader.read()).value);
        for (;;) if ((await reader.read()).done) break;
      } catch (error) {
        bodyError = error;
      }
      return new Response("late");
    });
    await callerThread.ready;
    callerThread.worker.postMessage({ port: caller.port, counts }, [
      caller.port,
    ] as unknown as TransferListItem[]);
    await until(() => first);
    expect(first).toBe("some");
    await callerThread.worker.terminate();
    callerGone();
    await served;
    expect(signal?.aborted).toBe(true);
    await until(() => bodyError);
    expect(bodyError).toMatchObject({ code: "ECONNRESET" });
  });

  it("maps a handler throw, Response.error() and a refused request to coded errors", async () => {
    const thrown = exchange(async () => {
      throw new Error("handler broke");
    });
    await expect(
      requestOverPort(thrown.caller, new Request("http://127.0.0.1:4100/")),
    ).rejects.toMatchObject({ code: "http-handler-failed", message: "the HTTP handler failed" });
    await thrown.served;

    const cut = exchange(async () => Response.error());
    await expect(
      requestOverPort(cut.caller, new Request("http://127.0.0.1:4100/")),
    ).rejects.toMatchObject({ code: "ECONNRESET" });

    const { caller, server } = pair();
    const served = serveOverPort(server, async () => new Response("never"));
    postCounted(caller.port, caller.counts, INITIATOR_SIDE, {
      t: "request",
      url: "not a url",
      method: "GET",
      headers: [],
      body: false,
    });
    const reply = await new Promise<{ t: string; code: string }>((resolve) => {
      caller.port.addEventListener(
        "message",
        (event) => resolve(event.data as { t: string; code: string }),
        { once: true },
      );
      caller.port.start();
    });
    expect(reply).toMatchObject({ t: "error", code: "http-request-invalid" });
    caller.port.close();
    await served;
  });

  it("errors the caller's body when the handler's body errors after the status line", async () => {
    const download = source();
    const { caller } = exchange(async () => new Response(download.stream));
    const response = await requestOverPort(caller, new Request("http://127.0.0.1:4100/"));
    const reader = response.body!.getReader();
    const pending = reader.read();
    download.fail(new Error("disk gone"));
    await expect(pending).rejects.toMatchObject({ code: "ECONNRESET" });
  });

  it("drops a body the status or method cannot carry", async () => {
    const head = exchange(async () => new Response("ignored"));
    const response = await requestOverPort(
      head.caller,
      new Request("http://127.0.0.1:4100/", { method: "HEAD" }),
    );
    expect(response.body).toBeNull();
    await head.served;
    const empty = exchange(async () => new Response(null, { status: 204 }));
    expect(
      (await requestOverPort(empty.caller, new Request("http://127.0.0.1:4100/"))).status,
    ).toBe(204);
  });
});

// ---------------------------------------------------------------------------------------------
// The browser HTTP endpoints through the page broker.

async function runtimeFixture(): Promise<HttpFixture> {
  const fixture = await startHttpRuntime();
  opened.push(() => {
    void fixture.runtime.stop(0);
  });
  return fixture;
}

describe("browser HTTP endpoints", () => {
  it("serves and fetches within the runtime", async () => {
    const { endpoints, holds } = await runtimeFixture();
    const serving = await endpoints.serve({ host: "127.0.0.1", port: 4100 }, async (request) => {
      return new Response(
        `${request.method} ${new URL(request.url).pathname} ${await request.text()}`,
      );
    });
    expect(serving).toMatchObject({ host: "127.0.0.1", port: 4100 });
    const response = await endpoints.fetch("http://localhost:4100/echo", {
      method: "POST",
      body: "payload",
    });
    expect(await response.text()).toBe("POST /echo payload");
    await serving.close();
    await until(() => holds.held === 0);
  });

  it("refuses every URL that is not an http:// serving of this runtime, never using the global fetch", async () => {
    const { endpoints } = await runtimeFixture();
    const globalFetch = vi.spyOn(globalThis, "fetch");
    try {
      for (const url of [
        "https://127.0.0.1:4100/",
        "http://example.com/",
        "http://127.0.0.1:4999/",
      ]) {
        const failure = await endpoints.fetch(url).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(TypeError);
        expect((failure as TypeError).cause).toMatchObject({ code: "ECONNREFUSED" });
      }
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      globalFetch.mockRestore();
    }
  });

  it("refuses a taken endpoint and reports handler failures as fetch failures", async () => {
    const { endpoints } = await runtimeFixture();
    const serving = await endpoints.serve({ host: "127.0.0.1", port: 4100 }, async () => {
      throw new Error("boom");
    });
    await expect(
      endpoints.serve({ host: "localhost", port: 4100 }, async () => new Response()),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
    const failure = await endpoints.fetch("http://127.0.0.1:4100/").then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(TypeError);
    expect((failure as TypeError).cause).toMatchObject({ code: "http-handler-failed" });
    await serving.close();
  });

  it("rejects an aborted fetch with the signal's reason", async () => {
    const { endpoints } = await runtimeFixture();
    let started = false;
    const serving = await endpoints.serve({ host: "127.0.0.1", port: 4100 }, (request) => {
      started = true;
      return new Promise((_, reject) =>
        request.signal.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    });
    const controller = new AbortController();
    const fetching = endpoints.fetch("http://127.0.0.1:4100/", { signal: controller.signal });
    await until(() => started);
    controller.abort();
    await expect(fetching).rejects.toMatchObject({ name: "AbortError" });
    await serving.close();
  });

  it("withdraws on close, then cuts in-flight exchanges after the drain window", async () => {
    const { endpoints, holds } = await runtimeFixture();
    const download = source();
    const serving = await endpoints.serve(
      { host: "127.0.0.1", port: 4100 },
      async () => new Response(download.stream),
    );
    const response = await endpoints.fetch("http://127.0.0.1:4100/stream");
    const reader = response.body!.getReader();
    const pending = reader.read();
    const started = Date.now();
    await serving.close({ drainMs: 30 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    await expect(pending).rejects.toMatchObject({ code: "ECONNRESET" });
    const refused = await endpoints.fetch("http://127.0.0.1:4100/").then(
      () => undefined,
      (error: TypeError) => error,
    );
    expect(refused?.cause).toMatchObject({ code: "ECONNREFUSED" });
    await until(() => download.state.cancelled !== undefined);
    await until(() => holds.held === 0);
  });

  it("does not hold the event loop for a serving that asked not to", async () => {
    const { endpoints, holds } = await runtimeFixture();
    const serving = await endpoints.serve(
      { host: "127.0.0.1", port: 0 },
      async () => new Response(),
      { keepsProcessAlive: false },
    );
    expect(serving.port).toBeGreaterThanOrEqual(49_152);
    expect(holds.held).toBe(0);
    await serving.close();
  });
});

// The native HTTP adapter: a fetch-style handler served on
// node:http with streamed request and response bodies, backpressure, caller abort and no upgrades.
import { Agent, request as httpRequest, type IncomingMessage } from "node:http";
import { connect } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import type { FetchHandler, HttpClientInfo, HttpServing } from "../src/index.js";
import { nodeHttpEndpoints } from "../src/node/index.js";

const servings: HttpServing[] = [];

afterEach(async () => {
  await Promise.all(servings.splice(0).map((serving) => serving.close()));
});

async function serve(handler: FetchHandler): Promise<number> {
  const serving = await nodeHttpEndpoints.serve({ host: "127.0.0.1", port: 0 }, handler);
  servings.push(serving);
  return serving.port;
}

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe("nodeHttpEndpoints", () => {
  it("streams the request body to the handler before the client finishes sending it", async () => {
    const firstSeen = deferred<string>();
    const port = await serve(async (request) => {
      const reader = request.body!.getReader();
      const first = await reader.read();
      firstSeen.resolve(text(first.value!));
      let rest = "";
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        rest += text(next.value);
      }
      return new Response(`${text(first.value!)}|${rest}`);
    });
    const response = deferred<{ status: number; body: string }>();
    const outgoing = httpRequest(
      { host: "127.0.0.1", port, method: "POST", path: "/upload" },
      (incoming) => {
        let body = "";
        incoming.setEncoding("utf8");
        incoming.on("data", (chunk: string) => {
          body += chunk;
        });
        incoming.on("end", () => response.resolve({ status: incoming.statusCode ?? 0, body }));
      },
    );
    outgoing.flushHeaders();
    outgoing.write("first");
    // The handler holds the first chunk while the client has not sent the rest.
    expect(await firstSeen.promise).toBe("first");
    outgoing.end("second");
    expect(await response.promise).toEqual({ status: 200, body: "first|second" });
  });

  it("delivers a GET without a body", async () => {
    let seen: { body: ReadableStream | null; url: string; auth: string | null } | undefined;
    const port = await serve(async (request) => {
      seen = { body: request.body, url: request.url, auth: request.headers.get("authorization") };
      return new Response(null, { status: 204 });
    });
    const status = await new Promise<number>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: "127.0.0.1",
          port,
          path: "/a//b?x=1",
          headers: [
            "Host",
            `127.0.0.1:${String(port)}`,
            "Authorization",
            "one",
            "Authorization",
            "two",
            "X-Forwarded-For",
            "10.0.0.9",
          ],
        },
        (incoming) => {
          incoming.resume();
          resolve(incoming.statusCode ?? 0);
        },
      );
      outgoing.once("error", reject);
      outgoing.end();
    });
    expect(status).toBe(204);
    expect(seen?.body).toBeNull();
    expect(seen?.url).toBe(`http://127.0.0.1:${String(port)}/a//b?x=1`);
    // Repeated fields reach the handler joined, as fetch `Headers` joins them; none is dropped.
    expect(seen?.auth).toBe("one, two");
  });

  it("tells the handler the socket's address, whatever the request claims", async () => {
    let seen: HttpClientInfo | undefined;
    const port = await serve((_request, client) => {
      seen = client;
      return Promise.resolve(new Response("ok"));
    });
    await fetch(`http://127.0.0.1:${String(port)}/`, {
      headers: { "x-forwarded-for": "203.0.113.9" },
    });
    expect(seen).toEqual({ remoteAddress: "127.0.0.1" });
  });

  it("keeps every Set-Cookie field of the response", async () => {
    const port = await serve(async () => {
      const headers = new Headers({ "content-type": "text/plain" });
      headers.append("set-cookie", "a=1; Path=/");
      headers.append("set-cookie", "b=2; Path=/");
      return new Response("ok", { headers });
    });
    const cookies = await new Promise<string[] | undefined>((resolve, reject) => {
      const outgoing = httpRequest({ host: "127.0.0.1", port, path: "/" }, (incoming) => {
        incoming.resume();
        resolve(incoming.headers["set-cookie"]);
      });
      outgoing.once("error", reject);
      outgoing.end();
    });
    expect(cookies).toEqual(["a=1; Path=/", "b=2; Path=/"]);
  });

  it("pulls the response body only as fast as the client reads it", async () => {
    const chunk = new Uint8Array(64 * 1024).fill(97);
    const total = 256;
    let pulled = 0;
    const port = await serve(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                if (pulled === total) {
                  controller.close();
                  return;
                }
                pulled += 1;
                controller.enqueue(chunk);
              },
            },
            { highWaterMark: 0 },
          ),
        ),
    );
    const incoming = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = httpRequest({ host: "127.0.0.1", port, path: "/stream" }, resolve);
      outgoing.once("error", reject);
      outgoing.end();
    });
    incoming.pause();
    // The client reads nothing: the socket buffers fill and the adapter stops pulling.
    let previous = -1;
    while (previous !== pulled) {
      previous = pulled;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(pulled).toBeGreaterThan(0);
    expect(pulled).toBeLessThan(total);
    let received = 0;
    incoming.on("data", (data: Buffer) => {
      received += data.byteLength;
    });
    incoming.resume();
    await new Promise((resolve) => incoming.once("end", resolve));
    expect(received).toBe(total * chunk.byteLength);
    expect(pulled).toBe(total);
  });

  it("sends a stream's status line before its first body bytes exist", async () => {
    const release = deferred();
    const port = await serve(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            async start(controller) {
              await release.promise;
              controller.enqueue(new TextEncoder().encode("late"));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/plain" } },
        ),
    );
    const incoming = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = httpRequest({ host: "127.0.0.1", port, path: "/" }, resolve);
      outgoing.once("error", reject);
      outgoing.end();
    });
    expect(incoming.statusCode).toBe(200);
    release.resolve();
    let body = "";
    incoming.setEncoding("utf8");
    for await (const part of incoming) body += part as string;
    expect(body).toBe("late");
  });

  it("aborts the request signal and cancels the response body when the caller goes away", async () => {
    const aborted = deferred();
    const cancelled = deferred<unknown>();
    const port = await serve(async (request) => {
      request.signal.addEventListener("abort", () => aborted.resolve(), { once: true });
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("partial\n"));
          },
          cancel(reason) {
            cancelled.resolve(reason);
          },
        }),
      );
    });
    const incoming = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = httpRequest({ host: "127.0.0.1", port, path: "/live" }, resolve);
      outgoing.once("error", reject);
      outgoing.end();
    });
    await new Promise((resolve) => incoming.once("data", resolve));
    incoming.destroy();
    await aborted.promise;
    await cancelled.promise;
  });

  it("cuts the response when the body errors after the status line", async () => {
    const port = await serve(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("partial"));
              setTimeout(() => controller.error(new Error("producer failed")), 20);
            },
          }),
        ),
    );
    const outcome = await new Promise<string>((resolve) => {
      const outgoing = httpRequest({ host: "127.0.0.1", port, path: "/" }, (incoming) => {
        incoming.on("data", () => undefined);
        incoming.once("end", () => resolve("ended"));
        incoming.once("error", () => resolve("cut"));
        incoming.once("aborted", () => resolve("cut"));
      });
      outgoing.once("error", () => resolve("cut"));
      outgoing.end();
    });
    expect(outcome).toBe("cut");
  });

  it("refuses a protocol upgrade with a coded 501 and never calls the handler", async () => {
    let called = false;
    const port = await serve(async () => {
      called = true;
      return new Response("no");
    });
    const wire = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1");
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        data += chunk;
      });
      socket.once("error", reject);
      socket.once("close", () => resolve(data));
      socket.write(
        "GET /socket HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      );
    });
    expect(wire.startsWith("HTTP/1.1 501 Not Implemented\r\n")).toBe(true);
    expect(JSON.parse(wire.slice(wire.indexOf("\r\n\r\n") + 4))).toEqual({
      ok: false,
      code: "http-upgrade-unsupported",
      fault: "user",
    });
    expect(called).toBe(false);
  });

  it("refuses a request target that is not origin-form", async () => {
    const port = await serve(async () => new Response("no"));
    const wire = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1");
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        data += chunk;
      });
      socket.once("error", reject);
      socket.once("close", () => resolve(data));
      socket.write(
        "GET http://elsewhere.invalid/x HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
      );
    });
    expect(wire.startsWith("HTTP/1.1 400 Bad Request\r\n")).toBe(true);
    expect(wire).toContain("http-request-target-invalid");
  });
});

describe("nodeHttpEndpoints refusals and unread bodies", () => {
  function exchange(
    port: number,
    agent: Agent,
    method: string,
    body?: Uint8Array,
  ): Promise<{
    status: number;
    text: string;
    reused: boolean;
  }> {
    return new Promise((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: "127.0.0.1",
          port,
          path: "/x",
          method,
          agent,
          headers: body === undefined ? {} : { "content-length": String(body.byteLength) },
        },
        (incoming) => {
          let text = "";
          incoming.setEncoding("utf8");
          incoming.on("data", (chunk: string) => {
            text += chunk;
          });
          incoming.on("end", () =>
            resolve({ status: incoming.statusCode ?? 0, text, reused: outgoing.reusedSocket }),
          );
        },
      );
      outgoing.once("error", reject);
      outgoing.end(body);
    });
  }

  it("answers before reading a large body and keeps the connection reusable", async () => {
    const port = await serve(async (request) =>
      request.method === "POST"
        ? new Response("unauthorized", { status: 401 })
        : new Response("next"),
    );
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      // A body the client is still sending: the answer arrives whole, with no reset.
      expect(await exchange(port, agent, "POST", new Uint8Array(8 * 1024 * 1024))).toMatchObject({
        status: 401,
        text: "unauthorized",
      });
      expect(await exchange(port, agent, "GET")).toMatchObject({ status: 200, text: "next" });
      // A body the client finished sending: Node discards it and the connection carries the next.
      expect(await exchange(port, agent, "POST", new Uint8Array(4 * 1024))).toMatchObject({
        status: 401,
        text: "unauthorized",
      });
      expect(await exchange(port, agent, "GET")).toEqual({
        status: 200,
        text: "next",
        reused: true,
      });
    } finally {
      agent.destroy();
    }
  });

  it("discards the rest of a body whose reader cancelled, keeping the connection reusable", async () => {
    const port = await serve(async (request) => {
      if (request.method !== "POST") return new Response("next");
      const reader = request.body!.getReader();
      await reader.read();
      await reader.cancel();
      return new Response("too large", { status: 413 });
    });
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      expect(await exchange(port, agent, "POST", new Uint8Array(256 * 1024))).toMatchObject({
        status: 413,
        text: "too large",
      });
      expect(await exchange(port, agent, "GET")).toEqual({
        status: 200,
        text: "next",
        reused: true,
      });
    } finally {
      agent.destroy();
    }
  });

  it("answers a handler throw with a coded 500", async () => {
    const port = await serve(async () => {
      throw new Error("handler failed");
    });
    const agent = new Agent();
    try {
      const failed = await exchange(port, agent, "GET");
      expect(failed.status).toBe(500);
      expect(JSON.parse(failed.text)).toEqual({
        ok: false,
        code: "http-handler-failed",
        fault: "system",
      });
    } finally {
      agent.destroy();
    }
  });

  it("refuses a method a fetch Request cannot carry with a coded 501", async () => {
    let called = false;
    const port = await serve(async () => {
      called = true;
      return new Response("no");
    });
    const agent = new Agent();
    try {
      const refused = await exchange(port, agent, "TRACE");
      expect(refused.status).toBe(501);
      expect(JSON.parse(refused.text)).toEqual({
        ok: false,
        code: "http-method-unsupported",
        fault: "user",
      });
      expect(called).toBe(false);
    } finally {
      agent.destroy();
    }
  });

  it("hands the handler a URL with dot segments resolved", async () => {
    let seen = "";
    const port = await serve(async (request) => {
      seen = new URL(request.url).pathname;
      return new Response(null, { status: 204 });
    });
    const status = await new Promise<number>((resolve, reject) => {
      const outgoing = httpRequest(
        { host: "127.0.0.1", port, path: "/a/./b/../c?q=1" },
        (incoming) => {
          incoming.resume();
          resolve(incoming.statusCode ?? 0);
        },
      );
      outgoing.once("error", reject);
      outgoing.end();
    });
    expect(status).toBe(204);
    expect(seen).toBe("/a/c");
  });
});

describe("nodeHttpEndpoints.serve", () => {
  it("assigns a port, refuses a taken one with EADDRINUSE and closes", async () => {
    const first = await nodeHttpEndpoints.serve(
      { host: "127.0.0.1", port: 0 },
      async () => new Response("one"),
    );
    servings.push(first);
    expect(first.host).toBe("127.0.0.1");
    expect(first.port).toBeGreaterThan(0);
    await expect(
      nodeHttpEndpoints.serve(
        { host: "127.0.0.1", port: first.port },
        async () => new Response("two"),
      ),
    ).rejects.toMatchObject({ code: "EADDRINUSE" });
    const response = await nodeHttpEndpoints.fetch(`http://127.0.0.1:${String(first.port)}/`);
    expect(await response.text()).toBe("one");
    await first.close();
    servings.splice(servings.indexOf(first), 1);
    await expect(
      nodeHttpEndpoints.fetch(`http://127.0.0.1:${String(first.port)}/`),
    ).rejects.toThrow();
  });

  it("cuts an in-flight stream once the close drain window ends", async () => {
    const started = deferred();
    const serving = await nodeHttpEndpoints.serve({ host: "127.0.0.1", port: 0 }, async () => {
      started.resolve();
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("open"));
          },
        }),
      );
    });
    const incoming = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = httpRequest({ host: "127.0.0.1", port: serving.port, path: "/" }, resolve);
      outgoing.once("error", reject);
      outgoing.end();
    });
    await started.promise;
    const cut = new Promise<void>((resolve) => incoming.once("close", resolve));
    incoming.resume();
    const begun = Date.now();
    await serving.close({ drainMs: 50 });
    await cut;
    expect(Date.now() - begun).toBeGreaterThanOrEqual(40);
  });
});

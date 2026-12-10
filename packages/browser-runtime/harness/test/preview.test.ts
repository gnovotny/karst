// The browser runtime's preview path. The real preview Service Worker
// (`src/preview-service-worker.js`, loaded with fake `clients` as in
// `preview-service-worker.test.ts`) forwards to `createPreviewForwarder`, which reaches the
// karstbox serving through the page broker, with its cookie jar.
import { afterEach, describe, expect, it, vi } from "vitest";

import { createCookieJar, type CookieJar, type GuestCookie } from "../../src/preview-http.js";
import {
  createPreview,
  createPreviewForwarder,
  createPreviewIframe,
  BROWSER_RUNTIME_SERVING_PORT,
} from "../../web/preview.js";
import { startHttpRuntime, type HttpFixture } from "./http-fixture.js";

type Listener = (event: Record<string, unknown>) => void;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function until<T>(read: () => T | undefined | false, ms = 2_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error("the preview exchange did not advance");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

const saved = new Map<string, unknown>();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const [name, value] of saved) (globalThis as Record<string, unknown>)[name] = value;
  saved.clear();
  vi.resetModules();
});

async function runtime(): Promise<HttpFixture> {
  const fixture = await startHttpRuntime();
  cleanups.push(() => fixture.runtime.stop(0));
  return fixture;
}

/** Loads the preview Service Worker into this scope with one live launcher client. */
async function loadServiceWorker() {
  const listeners = new Map<string, Listener>();
  const install = (name: string, value: unknown) => {
    saved.set(name, (globalThis as Record<string, unknown>)[name]);
    (globalThis as Record<string, unknown>)[name] = value;
  };
  install("addEventListener", (type: string, listener: Listener) => {
    listeners.set(type, listener);
  });
  install("location", {
    origin: "http://127.0.0.1:4003",
    href: "http://127.0.0.1:4003/host/preview/service-worker.js?originMode=single",
  });
  install("skipWaiting", async () => undefined);
  install("clients", {
    claim: async () => undefined,
    matchAll: async () => [],
    get: async (id: string) =>
      id === "launcher" ? { id, url: "http://127.0.0.1:4003/" } : undefined,
  });
  vi.resetModules();
  await import("../../src/preview-service-worker.js");
  const message = listeners.get("message")!;
  return {
    async register(serverId: string, port: MessagePort) {
      let pending: Promise<unknown> = Promise.resolve();
      message({
        data: { type: "karst-preview:http-register", serverId },
        ports: [port],
        source: { id: "launcher" },
        waitUntil: (promise: Promise<unknown>) => {
          pending = promise;
        },
      });
      await pending;
    },
    fetch(request: Request): Promise<Response> {
      Object.defineProperty(request, "destination", { value: "" });
      let result: Response | Promise<Response> | undefined;
      listeners.get("fetch")!({
        request,
        clientId: "launcher",
        respondWith: (response: Response | Promise<Response>) => {
          result = response;
        },
      });
      if (result === undefined)
        throw new Error("the Service Worker left the request to the network");
      return Promise.resolve(result);
    },
  };
}

/** The Service Worker routed to a browser runtime forwarder over the runtime's page connection to :3000. */
async function previewThroughServiceWorker(fixture: HttpFixture) {
  const worker = await loadServiceWorker();
  const route = new MessageChannel();
  const forwarder = createPreviewForwarder({
    connect: () => fixture.runtime.connectHttp("127.0.0.1", BROWSER_RUNTIME_SERVING_PORT),
    send: (message) => route.port2.postMessage(message),
  });
  route.port2.addEventListener("message", (event) => forwarder.handle(event.data));
  route.port2.start();
  cleanups.push(() => {
    forwarder.close();
    route.port2.close();
  });
  await worker.register("thin-route", route.port1);
  return worker;
}

describe("browser preview forwarder through the preview Service Worker", () => {
  it("streams a guest response by pull", async () => {
    const fixture = await runtime();
    const seen: Array<{ host: string | null; origin: string | null; body: string }> = [];
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let cancelled = false;
    const serving = await fixture.endpoints.serve(
      { host: "127.0.0.1", port: BROWSER_RUNTIME_SERVING_PORT },
      async (request) => {
        seen.push({
          host: request.headers.get("host"),
          origin: request.headers.get("origin"),
          body: await request.text(),
        });
        return new Response(
          new ReadableStream<Uint8Array>({
            start(created) {
              controller = created;
            },
            cancel() {
              cancelled = true;
            },
          }),
          { headers: { "content-type": "text/event-stream", connection: "keep-alive" } },
        );
      },
    );
    cleanups.push(() => serving.close());
    const worker = await previewThroughServiceWorker(fixture);
    const response = await worker.fetch(
      new Request("http://127.0.0.1:4003/events?x=1", {
        method: "POST",
        body: "form=1",
        headers: { origin: "http://127.0.0.1:4003" },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cross-origin-embedder-policy")).toBe("credentialless");
    expect(response.headers.has("connection")).toBe(false);
    expect(seen).toEqual([
      { host: "127.0.0.1:4003", origin: "http://127.0.0.1:4003", body: "form=1" },
    ]);
    const reader = response.body!.getReader();
    const first = reader.read();
    controller.enqueue(encoder.encode("hello"));
    expect(decoder.decode((await first).value)).toBe("hello");
    await reader.cancel();
    await until(() => cancelled);
  });

  it("bounds what a stalled reader leaves pulled ahead, independently of the response size", async () => {
    // karstbox hops of an HTTP entry response: runtime serving, page
    // broker, forwarder and Service Worker pull one chunk per read, so a reader that stops
    // leaves the source pulled a fixed count ahead however long the response would run.
    const fixture = await runtime();
    let pulls = 0;
    let cancelled = false;
    const serving = await fixture.endpoints.serve(
      { port: BROWSER_RUNTIME_SERVING_PORT },
      async () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                pulls += 1;
                controller.enqueue(new Uint8Array(16_384).fill(97));
              },
              cancel() {
                cancelled = true;
              },
            },
            { highWaterMark: 0 },
          ),
        ),
    );
    cleanups.push(() => serving.close());
    const worker = await previewThroughServiceWorker(fixture);
    const response = await worker.fetch(new Request("http://127.0.0.1:4003/api/big"));
    const reader = response.body!.getReader();
    let read = 0;
    let bytes = 0;
    while (read < 8) {
      const part = await reader.read();
      bytes += part.value!.byteLength;
      read += 1;
    }
    // A stalled reader: the pipeline settles with a bounded number of chunks in flight.
    const settled = async () => {
      let last = -1;
      while (last !== pulls) {
        last = pulls;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return pulls;
    };
    const ahead = (await settled()) - Math.ceil(bytes / 16_384);
    expect(ahead).toBeLessThanOrEqual(2);
    await reader.cancel();
    await until(() => cancelled);
  });

  it("finishes bodyless responses and answers a stopped serving with an explicit failure", async () => {
    const fixture = await runtime();
    const serving = await fixture.endpoints.serve(
      { port: BROWSER_RUNTIME_SERVING_PORT },
      async () => new Response(null, { status: 204 }),
    );
    const worker = await previewThroughServiceWorker(fixture);
    expect((await worker.fetch(new Request("http://127.0.0.1:4003/empty"))).status).toBe(204);
    await serving.close();
    const refused = await worker.fetch(new Request("http://127.0.0.1:4003/gone"));
    expect(refused.status).toBe(502);
    expect(await refused.text()).toContain("ECONNREFUSED");
  });
});

describe("browser preview forwarder when the serving Worker ends", () => {
  it("forwards the bytes the serving sent, then fails the response instead of hanging", async () => {
    const fixture = await runtime();
    await fixture.endpoints.serve({ port: BROWSER_RUNTIME_SERVING_PORT }, async () => {
      let sent = false;
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (sent) return new Promise<void>(() => {});
              sent = true;
              controller.enqueue(encoder.encode("partial"));
              return undefined;
            },
          },
          { highWaterMark: 0 },
        ),
      );
    });
    const sent: Array<Record<string, unknown>> = [];
    const forwarder = createPreviewForwarder({
      connect: () => fixture.runtime.connectHttp("127.0.0.1", BROWSER_RUNTIME_SERVING_PORT),
      send: (message) => sent.push(message),
    });
    cleanups.push(() => forwarder.close());
    const ids = { serverId: "server", requestId: "r1" };
    forwarder.handle({
      type: "karst-preview:http-request",
      ...ids,
      method: "GET",
      path: "/",
      url: "http://127.0.0.1:4003/",
      headers: [],
      body: new Uint8Array(0),
    });
    await until(() => sent.find((message) => message.type === "karst-preview:http-headers"));
    forwarder.handle({ type: "karst-preview:http-pull", ...ids });
    const chunk = await until(() =>
      sent.find((message) => message.type === "karst-preview:http-chunk"),
    );
    expect(decoder.decode(chunk.body as Uint8Array)).toBe("partial");
    forwarder.handle({ type: "karst-preview:http-pull", ...ids });
    // The service process, the serving process, ends: the page terminates its Worker and reports it to its peers.
    await fixture.runtime.stop(0);
    const failed = await until(() =>
      sent.find((message) => message.type === "karst-preview:http-error"),
    );
    expect(failed.error).toBe("ECONNRESET: the HTTP server went away");
  });
});

describe("browser preview cookie jar", () => {
  const marker = `pba1_${"a".repeat(32)}`;
  const reserved = `host-reload-3000=${marker}; Path=/; Max-Age=60; SameSite=Strict; HttpOnly`;

  /** A store that keeps what the jar saves, as IndexedDB does across a reload. */
  function memoryStore(failSave = false) {
    let saved: readonly GuestCookie[] = [];
    return {
      get saved() {
        return saved;
      },
      load: async () => saved,
      save: async (cookies: readonly GuestCookie[]) => {
        if (failSave) throw new Error("QuotaExceededError: the store is full");
        saved = cookies;
      },
    };
  }

  /** A forwarder over the runtime, driven with bridge messages; the handler answers by path. */
  async function owner(
    answer: (request: Request) => Response | Promise<Response>,
    jar?: CookieJar,
  ) {
    const fixture = await runtime();
    const cookies: Array<string | null> = [];
    const serving = await fixture.endpoints.serve(
      { port: BROWSER_RUNTIME_SERVING_PORT },
      async (request) => {
        cookies.push(request.headers.get("cookie"));
        return answer(request);
      },
    );
    cleanups.push(() => serving.close());
    const sent: Array<Record<string, unknown>> = [];
    const forwarder = createPreviewForwarder({
      connect: () => fixture.runtime.connectHttp("127.0.0.1", BROWSER_RUNTIME_SERVING_PORT),
      send: (message) => sent.push(message),
      ...(jar === undefined ? {} : { jar }),
    });
    cleanups.push(() => forwarder.close());
    let serial = 0;
    const request = (path: string, headers: string[][] = []) => {
      const requestId = `request-${++serial}`;
      forwarder.handle({
        type: "karst-preview:http-request",
        serverId: "server",
        requestId,
        method: "GET",
        path,
        url: `http://127.0.0.1:4003${path}`,
        headers,
        body: new Uint8Array(0),
      });
      return requestId;
    };
    const exchange = async (path: string, headers: string[][] = []) => {
      const id = request(path, headers);
      const answered = await until(() =>
        sent.find(
          (message) =>
            message.requestId === id &&
            (message.type === "karst-preview:http-headers" ||
              message.type === "karst-preview:http-error"),
        ),
      );
      return { answered, cookie: cookies.at(-1) };
    };
    return { forwarder, sent, request, exchange, cookies };
  }

  it("keeps answers' cookies, sends them back in place of the request's, and drops a cleared one", async () => {
    const sdk = await owner((request) => {
      const path = new URL(request.url).pathname;
      const headers = new Headers();
      if (path === "/__karst/project/reload-target") headers.append("set-cookie", reserved);
      if (path === "/sign-in") headers.append("set-cookie", "auth=secret; Path=/; HttpOnly");
      if (path === "/clear")
        headers.append("set-cookie", "host-reload-3000=; Path=/; Max-Age=0; HttpOnly");
      return new Response(null, { status: 204, headers });
    });
    await sdk.exchange("/__karst/project/reload-target");
    const document = await sdk.exchange("/projects/one", [
      ["Cookie", "session=keep; host-reload-3000=stale"],
    ]);
    expect(document.cookie).toBe(`session=keep; host-reload-3000=${marker}`);
    await sdk.exchange("/sign-in");
    expect((await sdk.exchange("/clear")).cookie).toBe(`host-reload-3000=${marker}; auth=secret`);
    expect((await sdk.exchange("/next", [["cookie", "session=keep"]])).cookie).toBe(
      "session=keep; auth=secret",
    );
    // Nothing of the jar reaches the frame: every answer's headers went out without `set-cookie`.
    const answers = sdk.sent.filter((message) => message.type === "karst-preview:http-headers");
    expect(answers).toHaveLength(5);
    for (const message of answers)
      expect(
        (message.headers as string[][]).some(([name]) => name.toLowerCase() === "set-cookie"),
      ).toBe(false);
  });

  it("answers the Service Worker without `set-cookie`", async () => {
    const fixture = await runtime();
    await fixture.endpoints.serve(
      { port: BROWSER_RUNTIME_SERVING_PORT },
      async (request) =>
        new Response(request.headers.get("cookie") ?? "none", {
          headers: [["set-cookie", "auth=secret; Path=/; Max-Age=600; HttpOnly"]],
        }),
    );
    const worker = await previewThroughServiceWorker(fixture);
    const first = await worker.fetch(new Request("http://127.0.0.1:4003/sign-in"));
    expect(first.headers.has("set-cookie")).toBe(false);
    expect(await first.text()).toBe("none");
    expect(await (await worker.fetch(new Request("http://127.0.0.1:4003/me"))).text()).toBe(
      "auth=secret",
    );
  });

  it.each(["cancel", "close"])("never installs a late reservation after %s", async (action) => {
    let release!: () => void;
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = false;
    const jar = createCookieJar();
    const sdk = await owner(async (request) => {
      if (new URL(request.url).pathname === "/__karst/project/reload-target") {
        arrived = true;
        await answered;
        return new Response(null, { status: 204, headers: [["set-cookie", reserved]] });
      }
      return new Response(null, { status: 204 });
    }, jar);
    const id = sdk.request("/__karst/project/reload-target");
    await until(() => arrived);
    if (action === "close") sdk.forwarder.close();
    else
      sdk.forwarder.handle({
        type: "karst-preview:http-cancel",
        serverId: "server",
        requestId: id,
      });
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sdk.sent.some((message) => message.requestId === id)).toBe(false);
    expect(jar.apply([], "/")).toEqual([]);
  });

  it("drops a cookie at its Max-Age or Expires, and at a past one at once", () => {
    const jar = createCookieJar();
    const now = Date.parse("2026-01-01T00:00:00Z");
    void jar.receive(
      [
        ["set-cookie", "short=1; Max-Age=10"],
        ["set-cookie", `dated=2; Expires=${new Date(now + 20_000).toUTCString()}`],
        // Max-Age wins over Expires.
        ["set-cookie", `both=3; Expires=${new Date(now - 1).toUTCString()}; Max-Age=30`],
        ["set-cookie", "session=4"],
        ["set-cookie", `gone=5; Expires=${new Date(now - 1).toUTCString()}`],
      ],
      "/",
      now,
    );
    const sent = (at: number) => jar.apply([], "/", at)[0]?.[1];
    expect(sent(now)).toBe("short=1; dated=2; both=3; session=4");
    expect(sent(now + 10_000)).toBe("dated=2; both=3; session=4");
    expect(sent(now + 20_000)).toBe("both=3; session=4");
    expect(sent(now + 30_000)).toBe("session=4");
    void jar.receive([["Set-Cookie", "session=; Max-Age=0"]], "/", now + 30_000);
    expect(jar.apply([], "/", now + 30_000)).toEqual([]);
  });

  it("sends a cookie only under its Path, its default the answer's directory", () => {
    const jar = createCookieJar();
    void jar.receive(
      [
        ["set-cookie", "root=1; Path=/"],
        ["set-cookie", "app=2; Path=/app"],
        ["set-cookie", "here=3"],
        ["set-cookie", "app=4; Path=/app/admin"],
      ],
      "/app/admin/users",
    );
    const sent = (path: string) => jar.apply([], path)[0]?.[1];
    // Longer paths first, then older; the same name under two paths is two cookies.
    expect(sent("/app/admin/users")).toBe("here=3; app=4; app=2; root=1");
    expect(sent("/app/other")).toBe("app=2; root=1");
    expect(sent("/application")).toBe("root=1");
    expect(sent("/")).toBe("root=1");
    // Deleting is per name and path.
    void jar.receive([["set-cookie", "app=; Path=/app; Max-Age=0"]], "/");
    expect(sent("/app/admin")).toBe("here=3; app=4; root=1");
  });

  it("brings back cookies with an expiry in a new jar over the same store", async () => {
    const store = memoryStore();
    const first = createCookieJar(store);
    await first.ready;
    const now = Date.now();
    await first.receive(
      [
        ["set-cookie", "kept=1; Path=/; Max-Age=600"],
        ["set-cookie", "brief=2; Path=/; Max-Age=1"],
        ["set-cookie", "session=3; Path=/"],
      ],
      "/",
      now,
    );
    expect(store.saved.map((cookie) => cookie.name)).toEqual(["kept", "brief"]);
    // The page reloads: a new jar reads the store.
    const second = createCookieJar(store);
    await second.ready;
    expect(second.apply([], "/", now)[0]?.[1]).toBe("kept=1; brief=2");
    expect(second.apply([], "/", now + 1_000)[0]?.[1]).toBe("kept=1");
    await second.receive([["set-cookie", "kept=; Path=/; Max-Age=0"]], "/", now + 1_000);
    expect(store.saved).toEqual([]);
  });

  it("fails the answer instead of forwarding it when its cookies cannot be stored", async () => {
    const jar = createCookieJar(memoryStore(true));
    const sdk = await owner(
      () =>
        new Response(null, {
          status: 204,
          headers: [["set-cookie", "auth=secret; Path=/; Max-Age=600"]],
        }),
      jar,
    );
    const { answered } = await sdk.exchange("/sign-in");
    expect(answered.type).toBe("karst-preview:http-error");
    expect(answered.error).toContain("QuotaExceededError");
  });
});

describe("browser preview route", () => {
  it("registers while the karstbox port is served and withdraws on unserve and on stop", async () => {
    const registrations: Array<{ message: Record<string, unknown>; port: MessagePort }> = [];
    const events: unknown[] = [];
    let fixture!: HttpFixture;
    const preview = createPreview({
      connectHttp: (host, port) => fixture.runtime.connectHttp(host, port),
      imageVersion: "a".repeat(64),
      jar: createCookieJar(),
      origin: "http://127.0.0.1:4003",
      connectHost: async () => ({
        worker: {
          ready: async () => ({}) as ServiceWorker,
          postMessage: (message: unknown, ports: readonly MessagePort[] = []) => {
            registrations.push({ message: message as Record<string, unknown>, port: ports[0]! });
          },
        },
      }),
      onEvent: (event) => events.push(event),
    });
    fixture = await startHttpRuntime((event) => preview.observe(event));
    cleanups.push(() => fixture.runtime.stop(0));
    // Another port is not the preview.
    const other = await fixture.endpoints.serve({ port: 4100 }, async () => new Response("other"));
    await preview.registered();
    expect(registrations).toEqual([]);

    const first = await fixture.endpoints.serve(
      { port: BROWSER_RUNTIME_SERVING_PORT },
      async () => new Response("first"),
    );
    await preview.registered();
    expect(registrations).toHaveLength(1);
    const route = registrations[0]!;
    expect(route.message).toMatchObject({ type: "karst-preview:http-register" });
    const routeId = route.message.serverId as string;
    const received: Array<Record<string, unknown>> = [];
    route.port.addEventListener("message", (event) =>
      received.push(event.data as Record<string, unknown>),
    );
    route.port.start();
    route.port.postMessage({ type: "karst-preview:http-ready", serverId: routeId });
    await until(() => events.length > 0);
    expect(events[0]).toMatchObject({ type: "preview-ready", routeId });
    route.port.postMessage({
      type: "karst-preview:http-request",
      serverId: routeId,
      requestId: "r1",
      method: "GET",
      path: "/",
      url: "http://127.0.0.1:4003/",
      headers: [],
      body: new Uint8Array(0),
    });
    await until(() => received.find((message) => message.type === "karst-preview:http-headers"));
    route.port.postMessage({ type: "karst-preview:http-pull", serverId: routeId, requestId: "r1" });
    const chunk = await until(() =>
      received.find((message) => message.type === "karst-preview:http-chunk"),
    );
    expect(decoder.decode(chunk.body as Uint8Array)).toBe("first");

    await first.close();
    await until(() => received.find((message) => message.type === "karst-preview:http-close"));
    expect(received.at(-1)).toEqual({ type: "karst-preview:http-close", serverId: routeId });

    // A new serving registers a new route; stopping the runtime withdraws it.
    await fixture.endpoints.serve(
      { port: BROWSER_RUNTIME_SERVING_PORT },
      async () => new Response("second"),
    );
    await preview.registered();
    expect(registrations).toHaveLength(2);
    const second = registrations[1]!;
    const closed: Array<Record<string, unknown>> = [];
    second.port.addEventListener("message", (event) =>
      closed.push(event.data as Record<string, unknown>),
    );
    second.port.start();
    await other.close();
    await fixture.runtime.stop(0);
    await until(() => closed.find((message) => message.type === "karst-preview:http-close"));
  });
});

describe("browser preview frame", () => {
  // Helm renders inside this frame. A sign-in link it opens (claude.ai, auth.openai.com) loads in a
  // new tab that sets COOP; a tab still sandboxed refuses it (Chrome ERR_BLOCKED_BY_RESPONSE,
  // Firefox NS_ERROR_DOM_COOP_FAILED), so the frame's popups leave its sandbox.
  it("lets the frame's popups leave its sandbox", () => {
    const tokens: string[] = [];
    const created = { src: "", title: "", sandbox: { add: (token: string) => tokens.push(token) } };
    saved.set("document", (globalThis as Record<string, unknown>).document);
    (globalThis as Record<string, unknown>).document = { createElement: () => created };
    createPreviewIframe("/preview/");
    expect(tokens).toContain("allow-popups");
    expect(tokens).toContain("allow-popups-to-escape-sandbox");
  });
});

// The preview Service Worker (`src/preview-service-worker.js`) exposes one guest
// server at a time. A registration is refused while the current route's host document is a live
// client (a second live sandbox), and replaces the route whose host document is gone (the sandbox
// page was reloaded without closing its server). Chrome proves the reload in `karstbox-journey.test.ts`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto/canonical";

type Listener = (event: Record<string, unknown>) => void;

interface FakePort {
  readonly sent: Array<Record<string, unknown>>;
  closed: boolean;
  postMessage(message: Record<string, unknown>): void;
  close(): void;
  addEventListener(
    type: string,
    listener: (event: { data: Record<string, unknown> }) => void,
  ): void;
  receive(message: Record<string, unknown>): void;
  start(): void;
}

function port(): FakePort {
  let listener: ((event: { data: Record<string, unknown> }) => void) | undefined;
  return {
    sent: [],
    closed: false,
    postMessage(message) {
      this.sent.push(message);
    },
    close() {
      this.closed = true;
    },
    addEventListener(_type, callback) {
      listener = callback;
    },
    receive(message) {
      listener?.({ data: message });
    },
    start() {},
  };
}

const saved = new Map<string, unknown>();
let savedNavigator: PropertyDescriptor | undefined;
afterEach(() => {
  for (const [name, value] of saved) (globalThis as Record<string, unknown>)[name] = value;
  saved.clear();
  if (savedNavigator !== undefined) Object.defineProperty(globalThis, "navigator", savedNavigator);
  savedNavigator = undefined;
  vi.resetModules();
});

/**
 * A host document still open after the worker restarted: it answers the worker's recovery request
 * with its server's id and a new port, as the SDK's host page does.
 */
interface RecoverableHost {
  readonly id: string;
  readonly serverId: string;
  readonly channel: MessageChannel;
  readonly url?: string;
  readonly frameType?: string;
  /** Never answers: a tab that has no listener yet, sits on the lock screen, or is frozen. */
  readonly silent?: boolean;
  readonly onAsk?: (message: unknown) => void;
}

const READY = (serverId: string) => ({
  type: "karst-preview:http-ready",
  serverId,
  worker: expect.any(String),
});

/** Settles with whether `promise` ended well before a recovery's 5 s timer could have fired. */
const settlesPromptly = (promise: Promise<unknown>) =>
  Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1_000)),
  ]);

/** One stored answer of a fake cache. */
interface StoredAnswer {
  readonly body: Uint8Array;
  readonly init: ResponseInit;
}

/**
 * The Cache Storage surface the worker uses, in memory; each cache keeps its entries in write order,
 * as Cache Storage lists them. `fail` makes each named call reject.
 */
class FakeCaches {
  readonly stores = new Map<string, Map<string, StoredAnswer>>();
  readonly fail = new Set<"open" | "match" | "put" | "keys">();
  /** Every response `match()` returned, so a test can tell the worker answered with that object. */
  readonly matched: Response[] = [];
  /** How many times a cache's `keys()` was called. */
  keysCalls = 0;
  /** When set, `keys()` lists the entries at its call and answers once this settles. */
  keysGate: Promise<void> | undefined;

  seed(name: string, urls: readonly string[]) {
    const store = this.stores.get(name) ?? new Map<string, StoredAnswer>();
    for (const url of urls) store.set(url, { body: new Uint8Array(), init: {} });
    this.stores.set(name, store);
  }

  async open(name: string) {
    if (this.fail.has("open")) throw new Error("open failed");
    let answers = this.stores.get(name);
    if (answers === undefined) this.stores.set(name, (answers = new Map()));
    const store = answers;
    const key = (request: Request | string) =>
      typeof request === "string" ? request : request.url;
    return {
      match: async (request: Request | string) => {
        if (this.fail.has("match")) throw new Error("match failed");
        const stored = store.get(key(request));
        if (stored === undefined) return undefined;
        const response = new Response(stored.body.slice(), stored.init);
        this.matched.push(response);
        return response;
      },
      put: async (request: Request | string, response: Response) => {
        const body = new Uint8Array(await response.arrayBuffer());
        if (this.fail.has("put")) throw new Error("quota exceeded");
        store.delete(key(request));
        store.set(key(request), {
          body,
          init: {
            status: response.status,
            statusText: response.statusText,
            headers: [...response.headers],
          },
        });
      },
      keys: async () => {
        this.keysCalls += 1;
        if (this.fail.has("keys")) throw new Error("keys failed");
        const listed = [...store.keys()];
        await this.keysGate;
        return listed.map((url) => new Request(url));
      },
      delete: async (request: Request | string) => store.delete(key(request)),
    };
  }

  async keys() {
    return [...this.stores.keys()];
  }

  async delete(name: string) {
    return this.stores.delete(name);
  }
}

/** Load the worker script into this global scope with fake `clients`; returns its message handler. */
async function loadWorker(
  live: Set<string>,
  hosts: readonly RecoverableHost[] = [],
  originMode = "separate",
  userAgent?: string,
  caches = new FakeCaches(),
) {
  const listeners = new Map<string, Listener>();
  if (userAgent !== undefined) {
    savedNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { value: { userAgent }, configurable: true });
  }
  const install = (name: string, value: unknown) => {
    saved.set(name, (globalThis as Record<string, unknown>)[name]);
    (globalThis as Record<string, unknown>)[name] = value;
  };
  install("addEventListener", (type: string, listener: Listener) => {
    listeners.set(type, listener);
  });
  install("location", {
    origin: "http://127.0.0.1:4003",
    href: `http://127.0.0.1:4003/host/preview/service-worker.js?originMode=${originMode}`,
  });
  install("skipWaiting", async () => undefined);
  install("clients", {
    claim: async () => undefined,
    matchAll: async () =>
      hosts.map((host) => ({
        id: host.id,
        url: host.url ?? "http://127.0.0.1:4003/host/preview/host.html",
        frameType: host.frameType ?? "top-level",
        postMessage: (message: unknown, [reply]: [MessagePort]) => {
          host.onAsk?.(message);
          if (!host.silent) reply.postMessage({ serverId: host.serverId }, [host.channel.port1]);
        },
      })),
    get: async (id: string) => (live.has(id) ? { id } : undefined),
  });
  install("caches", caches);
  const extended: Promise<unknown>[] = [];
  vi.resetModules();
  await import("../../src/preview-service-worker.js");
  const message = listeners.get("message");
  if (message === undefined) throw new Error("the worker registered no message listener");
  const register = async (serverId: string, owner: string | undefined, target: FakePort) => {
    let pending: Promise<unknown> = Promise.resolve();
    message({
      data: { type: "karst-preview:http-register", serverId },
      ports: [target],
      source: owner === undefined ? null : { id: owner },
      waitUntil: (promise: Promise<unknown>) => {
        pending = promise;
      },
    });
    await pending;
  };
  return Object.assign(register, {
    caches,
    fetch(path: string, destination = "", clientId = "frame", init?: RequestInit) {
      const request = new Request(`http://127.0.0.1:4003${path}`, init);
      Object.defineProperty(request, "destination", { value: destination });
      let result: Response | Promise<Response> | undefined;
      listeners.get("fetch")?.({
        request,
        clientId,
        respondWith: (response: Response | Promise<Response>) => {
          result = response;
        },
        waitUntil: (promise: Promise<unknown>) => {
          extended.push(promise);
        },
      });
      return result;
    },
    /** Settles every promise a fetch event extended its life with, also ones added meanwhile. */
    async settle() {
      for (let settled = 0; settled < extended.length;) {
        const batch = extended.slice(settled);
        settled += batch.length;
        await Promise.allSettled(batch);
      }
    },
  });
}

/** Runs `send` and resolves once a request arrives on the port a host handed the worker. */
function requestReaches(hostPort: MessagePort, send: () => unknown) {
  return new Promise<Record<string, unknown>>((resolve) => {
    hostPort.onmessage = ({ data }) => {
      if (data?.type === "karst-preview:http-request") resolve(data);
    };
    send();
  });
}

describe("preview Service Worker route ownership", () => {
  it("refuses a second server while the first owner is live", async () => {
    const register = await loadWorker(new Set(["host-a", "host-b"]));
    const first = port();
    await register("server-a", "host-a", first);
    expect(first.sent).toEqual([READY("server-a")]);
    const second = port();
    await register("server-b", "host-b", second);
    expect(second.sent).toEqual([
      {
        type: "karst-preview:http-error",
        serverId: "server-b",
        error: "this service worker already exposes another guest server",
      },
    ]);
    expect(second.closed).toBe(true);
    expect(first.closed).toBe(false);
  });

  it("replaces the route whose owner is gone", async () => {
    const live = new Set(["host-a"]);
    const register = await loadWorker(live);
    const first = port();
    await register("server-a", "host-a", first);
    live.delete("host-a");
    live.add("host-b");
    const second = port();
    await register("server-b", "host-b", second);
    expect(first.closed).toBe(true);
    expect(second.sent).toEqual([READY("server-b")]);
    // The new route is the one a third registration is measured against.
    const third = port();
    await register("server-c", "host-c", third);
    expect(third.sent[0]).toMatchObject({ type: "karst-preview:http-error" });
  });

  it("refuses the second of two registrations racing for a gone owner's route", async () => {
    const live = new Set(["host-a"]);
    const register = await loadWorker(live);
    const first = port();
    await register("server-a", "host-a", first);
    live.delete("host-a");
    live.add("host-b");
    live.add("host-c");
    const second = port();
    const third = port();
    // Both check the gone owner before either replaces the route.
    await Promise.all([
      register("server-b", "host-b", second),
      register("server-c", "host-c", third),
    ]);
    expect(first.closed).toBe(true);
    expect(second.sent).toEqual([READY("server-b")]);
    expect(second.closed).toBe(false);
    expect(third.sent[0]).toMatchObject({ type: "karst-preview:http-error", serverId: "server-c" });
    expect(third.closed).toBe(true);
  });

  it("records the recovered host document as owner after a worker restart", async () => {
    const recovered = { id: "host-a", serverId: "server-a", channel: new MessageChannel() };
    const live = new Set(["host-a", "host-b"]);
    const register = await loadWorker(live, [recovered]);
    try {
      // A request recovers the route, and the recovering host is live, so its route stands.
      await requestReaches(recovered.channel.port2, () => register.fetch("/guest"));
      const refused = port();
      await register("server-b", "host-b", refused);
      expect(refused.sent[0]).toMatchObject({ type: "karst-preview:http-error" });
      // Once that host is gone, its recovered route is replaced: the owner was recorded.
      live.delete("host-a");
      const replacing = port();
      await register("server-b", "host-b", replacing);
      expect(replacing.sent).toEqual([READY("server-b")]);
    } finally {
      recovered.channel.port1.close();
      recovered.channel.port2.close();
    }
  });

  it("keeps a route whose owner is unknown", async () => {
    const register = await loadWorker(new Set());
    const first = port();
    await register("server-a", undefined, first);
    const second = port();
    await register("server-b", "host-b", second);
    expect(second.sent[0]).toMatchObject({ type: "karst-preview:http-error" });
    expect(first.closed).toBe(false);
  });
});

describe("a tab that never answers a route recovery", () => {
  const launcher = "http://127.0.0.1:4003/projects/one";
  const silent = {
    id: "lock-screen",
    serverId: "",
    channel: new MessageChannel(),
    url: launcher,
    silent: true,
  };

  it("does not delay a registration", async () => {
    const register = await loadWorker(new Set(["launcher"]), [silent], "single");
    const route = port();
    expect(await settlesPromptly(register("server", "launcher", route))).toBe(true);
    expect(route.sent).toEqual([READY("server")]);
  });

  it("does not hold a registration behind an earlier request, and that request reaches the route", async () => {
    // Chrome's own /favicon.ico wakes a stopped worker before the launcher has a listener.
    const worker = await loadWorker(
      new Set(["launcher"]),
      [{ ...silent, id: "launcher" }],
      "single",
    );
    void worker.fetch("/favicon.ico", "image", "launcher");
    await new Promise((resolve) => setTimeout(resolve));
    const route = port();
    expect(await settlesPromptly(worker("server", "launcher", route))).toBe(true);
    expect(route.sent[0]).toEqual(READY("server"));
    await vi.waitFor(() =>
      expect(
        route.sent.find((message) => message.type === "karst-preview:http-request"),
      ).toMatchObject({
        path: "/favicon.ico",
      }),
    );
  });

  it("does not delay a guest request once another tab has handed over its route", async () => {
    const owner = {
      id: "launcher",
      serverId: "server",
      channel: new MessageChannel(),
      url: launcher,
    };
    try {
      const worker = await loadWorker(new Set(["launcher"]), [silent, owner], "single");
      const reached = requestReaches(owner.channel.port2, () => worker.fetch("/guest"));
      expect(await settlesPromptly(reached)).toBe(true);
    } finally {
      owner.channel.port1.close();
      owner.channel.port2.close();
    }
  });

  it("ends a request that no route can serve after 5 s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const worker = await loadWorker(new Set(), [silent], "single");
      const response = worker.fetch("/guest");
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await response)?.status).toBe(503);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks hosts with this worker's id, the one its ready message carries", async () => {
    const asked: unknown[] = [];
    const worker = await loadWorker(
      new Set(["launcher"]),
      [{ ...silent, onAsk: (m: unknown) => asked.push(m) }],
      "single",
    );
    void worker.fetch("/guest");
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const route = port();
    await worker("server", "launcher", route);
    expect(asked[0]).toEqual({ type: "karst-preview:http-recover", worker: route.sent[0]!.worker });
  });
});

describe("single-origin preview request routing", () => {
  it("allows the separate SDK host to reconnect under an existing preview controller", async () => {
    const worker = await loadWorker(new Set(), [], "separate");
    expect(
      worker.fetch("/host/preview/host.html?parentOrigin=http%3A%2F%2F127.0.0.1%3A4002", "iframe"),
    ).toBeUndefined();
    expect((await worker.fetch("/host/worker.js", "iframe"))?.status).toBe(403);
  });

  it("bypasses launcher, blob-Worker dependencies and versioned image paths before recovery", async () => {
    const worker = await loadWorker(new Set(), [], "single");
    for (const path of [
      "/host/worker.js",
      `/host/image/${"a".repeat(64)}/boot.json`,
      `/host/image-v/${"a".repeat(64)}/a.js`,
      "/host/image.json",
      "/host/config.json",
      "/host/preview/service-worker.js",
      "/host/preview/host.html",
      // A replay's scenario.
      `/host/replays/0.0.0-dev.g${"a".repeat(40)}/bakery-${"b".repeat(64)}.json`,
      // Release library modules and shell assets: the host serves them, so the HTTP and code
      // caches apply.
      `/m/r/b3-${"a".repeat(32)}.js`,
      `/__karst/project/shell/javascript/b3:${"a".repeat(32)}`,
      `/__karst/project/shell/font/b3:${"a".repeat(32)}`,
    ]) {
      expect(worker.fetch(path)).toBeUndefined();
    }
    // The logo Helm's replay card shows in an <img> in the project's document.
    expect(
      worker.fetch(`/host/replays/local/bakery-${"b".repeat(64)}.svg`, "image"),
    ).toBeUndefined();
    const missing = await worker.fetch("/m/hash.js");
    expect(missing?.status).toBe(503);
    expect(await missing?.json()).toMatchObject({
      code: "KST_GUEST_ROUTE_UNAVAILABLE",
      fault: "system",
      repair: { id: "retry-browser-runtime" },
    });
  });

  it("leaves the page's HTTP relay envelopes to the host server, at any path", async () => {
    // The launcher's relay requests come from a client this worker controls; the guest has no
    // `/relay`, so forwarding one answered the guest's 404.
    const worker = await loadWorker(new Set(), [], "single");
    const envelope = {
      method: "POST",
      headers: { "x-karst-relay-url": "https://api.cloudflare.com/client/v4/x" },
      body: "{}",
    };
    for (const path of ["/relay", "/other/relay"])
      expect(worker.fetch(path, "", "launcher", envelope)).toBeUndefined();
    // A guest request to the same path without the envelope stays the guest's.
    expect(
      (await worker.fetch("/relay", "", "frame", { method: "POST", body: "{}" }))?.status,
    ).toBe(503);
  });

  it("leaves top-level guest links to the launcher server and refuses reserved iframe navigation", async () => {
    const worker = await loadWorker(new Set(["launcher"]), [], "single");
    for (const path of ["/", "/project?query=one"])
      expect(worker.fetch(path, "document")).toBeUndefined();
    for (const path of ["/host/worker.js", "/host/image/entry.js"]) {
      const response = await worker.fetch(path, "iframe");
      expect(response?.status).toBe(403);
      expect(await response?.json()).toMatchObject({
        code: "KST_IFRAME_HOST_NAMESPACE_NAVIGATION",
        repair: { params: { reason: "host-navigation" } },
      });
    }
    expect((await worker.fetch("/", "iframe"))?.status).toBe(503);
    await worker("server", "launcher", port());
    expect(worker.fetch("/project", "document")).toBeUndefined();
    expect((await worker.fetch("/host/worker.js", "iframe"))?.status).toBe(403);
  });

  it("recovers only the top launcher owner and preserves its live route against another tab", async () => {
    const recovered = {
      id: "launcher",
      serverId: "server-a",
      channel: new MessageChannel(),
      url: "http://127.0.0.1:4003/projects/one?sort=recent#details",
    };
    const frame = {
      id: "project",
      serverId: "server-frame",
      channel: new MessageChannel(),
      url: recovered.url,
      frameType: "nested",
    };
    try {
      const register = await loadWorker(
        new Set(["launcher", "second"]),
        [recovered, frame],
        "single",
      );
      await requestReaches(recovered.channel.port2, () => register.fetch("/guest"));
      const refused = port();
      await register("server-b", "second", refused);
      expect(refused.sent[0]).toMatchObject({ type: "karst-preview:http-error" });
      const next = port();
      await register("server-frame", "project", next);
      expect(next.sent[0]).toMatchObject({ type: "karst-preview:http-error" });
    } finally {
      for (const host of [recovered, frame]) {
        host.channel.port1.close();
        host.channel.port2.close();
      }
    }
  });

  it("returns an explicit HTTP failure and refuses guest requests after route close", async () => {
    const worker = await loadWorker(new Set(["launcher"]), [], "single");
    const route = port();
    await worker("server", "launcher", route);
    const result = worker.fetch("/failed");
    await vi.waitFor(() =>
      expect(route.sent.some((message) => message.type === "karst-preview:http-request")).toBe(
        true,
      ),
    );
    const request = route.sent.find((message) => message.type === "karst-preview:http-request")!;
    route.receive({
      type: "karst-preview:http-error",
      serverId: "server",
      requestId: request.requestId,
      error: "guest TCP failed",
    });
    const response = await result;
    expect(response?.status).toBe(502);
    expect(await response?.text()).toBe("guest TCP failed");
    const closing = worker.fetch("/closing");
    route.receive({ type: "karst-preview:http-close", serverId: "server" });
    expect(route.closed).toBe(true);
    expect((await closing)?.status).toBe(502);
    expect((await worker.fetch("/failed"))?.status).toBe(503);
  });

  // A request the gone page never answers keeps the worker busy, and Chrome holds a new version
  // behind a busy one even after skipWaiting: a tab open across a redeploy then failed its start
  // after reload with "the preview service worker became redundant".
  it("closes a route within OWNER_CHECK_MS once its owner is gone, ending its requests", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      const live = new Set(["launcher"]);
      const worker = await loadWorker(live, [], "single");
      const route = port();
      await worker("server", "launcher", route);
      const waiting = worker.fetch("/poll");
      const streaming = worker.fetch("/events");
      await vi.waitFor(() =>
        expect(route.sent.filter((m) => m.type === "karst-preview:http-request")).toHaveLength(2),
      );
      const [, events] = route.sent.filter((m) => m.type === "karst-preview:http-request");
      route.receive({
        type: "karst-preview:http-headers",
        serverId: "server",
        requestId: events!.requestId,
        status: 200,
        headers: [["content-type", "text/event-stream"]],
      });
      const body = (await streaming)!.body!.getReader();
      // Still live: nothing ends.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(route.closed).toBe(false);
      live.delete("launcher");
      await vi.advanceTimersByTimeAsync(2_000);
      expect(route.closed).toBe(true);
      expect((await waiting)?.status).toBe(502);
      await expect(body.read()).rejects.toThrow("the preview server was closed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("forwards guest bytes, attaches actual isolated headers and propagates stream cancellation", async () => {
    const worker = await loadWorker(new Set(["launcher"]), [], "single");
    const route = port();
    await worker("server", "launcher", route);
    const responsePromise = worker.fetch("/events");
    await vi.waitFor(() =>
      expect(route.sent.some((message) => message.type === "karst-preview:http-request")).toBe(
        true,
      ),
    );
    const request = route.sent.find((message) => message.type === "karst-preview:http-request")!;
    route.receive({
      type: "karst-preview:http-headers",
      serverId: "server",
      requestId: request.requestId,
      status: 200,
      statusText: "OK",
      headers: [["content-type", "text/event-stream"]],
    });
    const response = await responsePromise;
    expect(response?.headers.get("cross-origin-embedder-policy")).toBe("credentialless");
    expect(response?.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(response?.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    const reader = response!.body!.getReader();
    const pending = reader.read();
    await vi.waitFor(() =>
      expect(route.sent.some((message) => message.type === "karst-preview:http-pull")).toBe(true),
    );
    route.receive({
      type: "karst-preview:http-chunk",
      serverId: "server",
      requestId: request.requestId,
      body: new TextEncoder().encode("hello"),
    });
    expect(new TextDecoder().decode((await pending).value)).toBe("hello");
    await reader.cancel();
    expect(route.sent.at(-1)).toMatchObject({
      type: "karst-preview:http-cancel",
      requestId: request.requestId,
    });
    route.receive({ type: "karst-preview:http-close", serverId: "server" });
  });
});

describe("guest response embedder policy", () => {
  const safari =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  const iosChrome =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1";
  const chrome =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
  const firefox = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

  async function guestPolicy(userAgent: string): Promise<string | null | undefined> {
    const worker = await loadWorker(new Set(["launcher"]), [], "single", userAgent);
    const route = port();
    await worker("server", "launcher", route);
    const responsePromise = worker.fetch("/events");
    await vi.waitFor(() =>
      expect(route.sent.some((message) => message.type === "karst-preview:http-request")).toBe(
        true,
      ),
    );
    const request = route.sent.find((message) => message.type === "karst-preview:http-request")!;
    route.receive({
      type: "karst-preview:http-headers",
      serverId: "server",
      requestId: request.requestId,
      status: 204,
      statusText: "No Content",
      headers: [],
    });
    return (await responsePromise)?.headers.get("cross-origin-embedder-policy");
  }

  it("is credentialless where implemented and require-corp on WebKit", async () => {
    expect(await guestPolicy(chrome)).toBe("credentialless");
    expect(await guestPolicy(firefox)).toBe("credentialless");
    expect(await guestPolicy(safari)).toBe("require-corp");
    expect(await guestPolicy(iosChrome)).toBe("require-corp");
  });
});

describe("guest content cache", () => {
  const GUEST_CACHE_PREFIX = "karst-preview-guest-";
  const hex = (digit: string) => digit.repeat(CANONICAL_DIGEST_HEX_LENGTH);
  // A link module, an interpreted unit, the stylesheet and the style index.
  const CONTENT = [
    `/m/b3-${hex("a")}.js`,
    `/m/b3-${hex("b")}.json`,
    `/__karst/stylesheet/${hex("c")}`,
    `/assets/style-index.v1.${hex("d")}.json`,
  ];
  const IMMUTABLE = "public, max-age=31536000, immutable";
  /** The gateway's row for a published file (`publishedFileRoute`). */
  const published = (cacheControl = IMMUTABLE): Array<[string, string]> => [
    ["content-type", "text/javascript"],
    ["cache-control", cacheControl],
    ["x-karst-revision", `b3:${hex("e")}`],
  ];

  /** The guest end of `route`: it answers each forwarded request for `path` once. */
  function guest(route: FakePort) {
    const answered = new Set<unknown>();
    const requests = () =>
      route.sent.filter((message) => message.type === "karst-preview:http-request");
    return {
      requests,
      async answer(path: string, headers: Array<[string, string]>, body: string, status = 200) {
        let request: Record<string, unknown> | undefined;
        await vi.waitFor(() => {
          request = requests().find(
            (message) => message.path === path && !answered.has(message.requestId),
          );
          expect(request).toBeDefined();
        });
        const requestId = request!.requestId;
        answered.add(requestId);
        const reply = (message: Record<string, unknown>) =>
          route.receive({ serverId: "server", requestId, ...message });
        reply({ type: "karst-preview:http-headers", status, statusText: "", headers });
        await vi.waitFor(() =>
          expect(
            route.sent.some(
              (message) =>
                message.type === "karst-preview:http-pull" && message.requestId === requestId,
            ),
          ).toBe(true),
        );
        reply({ type: "karst-preview:http-chunk", body: new TextEncoder().encode(body) });
        reply({ type: "karst-preview:http-end" });
      },
    };
  }

  async function served(caches?: FakeCaches) {
    const worker = await loadWorker(new Set(["launcher"]), [], "single", undefined, caches);
    const route = port();
    await worker("server", "launcher", route);
    return { worker, route, host: guest(route) };
  }

  /** A miss: the guest answers `path`; resolves with the answer once its write has settled. */
  async function miss(
    { worker, host }: Awaited<ReturnType<typeof served>>,
    path: string,
    headers = published(),
    body = `bytes of ${path}`,
    status = 200,
  ) {
    const response = worker.fetch(path)!;
    await host.answer(path, headers, body, status);
    const answer = await response;
    const text = await answer.text();
    await worker.settle();
    return { answer, text };
  }

  const guestEntries = (caches: FakeCaches) =>
    [...caches.stores]
      .filter(([name]) => name.startsWith(GUEST_CACHE_PREFIX))
      .flatMap(([, store]) => [...store.keys()].map((url) => new URL(url).pathname));

  it("answers a later request with the match() response, equal to the guest's answer (warm = cold)", async () => {
    const scene = await served();
    const { worker, host, route } = scene;
    for (const path of CONTENT) {
      const cold = await miss(scene, path);
      const asked = host.requests().length;
      const warm = await worker.fetch(path)!;
      expect(host.requests()).toHaveLength(asked);
      expect(worker.caches.matched).toContain(warm);
      expect(warm.status).toBe(200);
      expect(await warm.text()).toBe(cold.text);
      // Every header: the guest's row and the row this worker adds.
      expect([...warm.headers]).toEqual([...cold.answer.headers]);
      expect(warm.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    }
    expect(guestEntries(worker.caches).sort()).toEqual([...CONTENT].sort());
    // With no route, a kept answer is still served; anything else waits for a route.
    route.receive({ type: "karst-preview:http-close", serverId: "server" });
    expect(await (await worker.fetch(CONTENT[0]!))!.text()).toBe(`bytes of ${CONTENT[0]}`);
  });

  it("keeps only content-addressed GET paths the guest answered 200, immutable and not private", async () => {
    const scene = await served();
    const { worker, host } = scene;
    for (const path of [
      `/m/debug/p-one/b3-${hex("a")}.map`,
      "/assets/client-revision.json",
      `/m/b3-${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH - 1)}.js`,
      `/__karst/style/sci2_b3:${hex("a")}/${hex("b")}`,
    ])
      await miss(scene, path);
    const path = CONTENT[0]!;
    for (const [headers, status] of [
      // `/m/debug/` with auth on: the gate answers per caller.
      [published(`private, no-store, ${IMMUTABLE}`), 200],
      [published(`private, ${IMMUTABLE}`), 200],
      [published(`no-store, ${IMMUTABLE}`), 200],
      [published("public, max-age=31536000"), 200],
      [published(), 404],
    ] as const)
      await miss(scene, path, [...headers], "refused", status);
    const post = worker.fetch(path, "", "frame", { method: "POST", body: "x" })!;
    await host.answer(path, published(), "posted");
    expect(await (await post).text()).toBe("posted");
    await worker.settle();
    expect(guestEntries(worker.caches)).toEqual([]);
  });

  it("only loses the saving when Cache Storage fails", async () => {
    for (const failing of ["open", "match", "put", "keys"] as const) {
      const caches = new FakeCaches();
      caches.fail.add(failing);
      const scene = await served(caches);
      const path = CONTENT[0]!;
      const first = await miss(scene, path);
      expect(first.answer.status).toBe(200);
      expect(first.text).toBe(`bytes of ${path}`);
      // A failed open, read or write sends the next request to the guest again.
      if (failing !== "keys") {
        const again = await miss(scene, path);
        expect(again.text).toBe(`bytes of ${path}`);
      }
    }
  });

  const moduleUrl = (index: number) =>
    `http://127.0.0.1:4003/m/b3-${index.toString(16).padStart(CANONICAL_DIGEST_HEX_LENGTH, "0")}.js`;
  const full = Array.from({ length: 1024 }, (_, index) => moduleUrl(index));

  /** The guest cache's name, as a first worker life over `caches` opens it. */
  async function guestCacheName(caches: FakeCaches) {
    await miss(await served(caches), CONTENT[0]!);
    const name = [...caches.stores.keys()].find((key) => key.startsWith(GUEST_CACHE_PREFIX))!;
    caches.stores.clear();
    caches.keysCalls = 0;
    return name;
  }

  it("past 1024 entries deletes the oldest down to 768, and every other guest cache once per worker life", async () => {
    const caches = new FakeCaches();
    const name = await guestCacheName(caches);
    // The format and the added header row name the cache.
    expect(name).toMatch(/^karst-preview-guest-v1-[0-9a-f]{8}$/u);
    // At the bound nothing is deleted.
    caches.seed(name, full.slice(1));
    await miss(await served(caches), CONTENT[1]!);
    expect(caches.stores.get(name)!.size).toBe(1024);
    caches.stores.clear();
    caches.keysCalls = 0;
    // A new worker life over a full cache, beside an older format's, another row's and a foreign cache.
    caches.seed(name, full);
    caches.seed(`${GUEST_CACHE_PREFIX}v0-0123abcd`, ["http://127.0.0.1:4003/m/old.js"]);
    caches.seed(`${GUEST_CACHE_PREFIX}v1-00000000`, ["http://127.0.0.1:4003/m/old.js"]);
    caches.seed("somebody-elses-cache", ["http://127.0.0.1:4003/kept.js"]);
    const scene = await served(caches);
    await miss(scene, CONTENT[1]!);
    expect([...caches.stores.keys()].sort()).toEqual([name, "somebody-elses-cache"]);
    let kept = [...caches.stores.get(name)!.keys()];
    expect(kept).toHaveLength(768);
    expect(kept[0]).toBe(full[257]);
    expect(kept.at(-1)).toBe(`http://127.0.0.1:4003${CONTENT[1]}`);
    expect(caches.keysCalls).toBe(1);
    // Later writes in the same life count without listing until they pass the bound again.
    await miss(scene, CONTENT[2]!);
    expect(caches.keysCalls).toBe(1);
    kept = [...caches.stores.get(name)!.keys()];
    expect(kept).toHaveLength(769);
  });

  it("counts again after a trim that writes overtook, so the bound holds and the count is exact", async () => {
    const caches = new FakeCaches();
    const name = await guestCacheName(caches);
    caches.seed(name, full);
    let open!: () => void;
    caches.keysGate = new Promise((resolve) => {
      open = resolve;
    });
    const scene = await served(caches);
    const { worker, host } = scene;
    // The first write of the life starts a trim, whose listing waits.
    const first = worker.fetch(CONTENT[0]!)!;
    await host.answer(CONTENT[0]!, published(), "first");
    await (await first).text();
    await vi.waitFor(() => expect(caches.keysCalls).toBe(1));
    // Two writes land while it waits; neither starts a trim of its own.
    for (const path of [CONTENT[1]!, CONTENT[2]!]) {
      const response = worker.fetch(path)!;
      await host.answer(path, published(), path);
      await (await response).text();
    }
    await vi.waitFor(() => expect(caches.stores.get(name)!.size).toBe(1027));
    expect(caches.keysCalls).toBe(1);
    open();
    await worker.settle();
    // The listing missed those two writes; the trim ran again and counted them.
    expect(caches.keysCalls).toBe(2);
    expect(caches.stores.get(name)!.size).toBe(770);
    // A write under the bound needs no listing.
    await miss(scene, CONTENT[3]!);
    expect(caches.keysCalls).toBe(2);
    expect(caches.stores.get(name)!.size).toBe(771);
  });
});

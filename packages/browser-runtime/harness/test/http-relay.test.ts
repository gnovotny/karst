// karstbox's HTTP relay: the Worker's handler (`src/http-relay-handler.js`) with an
// injected upstream `fetch`, the page's envelope client (`http-relay.ts`) against that handler, and
// browser-node's `NetworkService` choosing between the HTTP and WISP relays.
import { afterEach, describe, expect, it, vi } from "vitest";

import { handleRelay } from "../../src/http-relay-handler.js";
import {
  followRedirects,
  relayHop,
  type Hop,
  type RelayRequest,
} from "../../src/node/host/http-relay.js";
import { NetworkService } from "../../src/node/host/network.js";

const ORIGIN = "https://karstbox.example";
const RELAY = `${ORIGIN}/relay`;

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly redirect: RequestRedirect;
  readonly signal: AbortSignal;
}

/** An upstream that records each request and answers with `answer(request, index)`. */
function upstream(answer: (seen: Seen, index: number) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetch = vi.fn(async (request: Request) => {
    const entry: Seen = {
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
      redirect: request.redirect,
      signal: request.signal,
    };
    seen.push(entry);
    return answer(entry, seen.length - 1);
  });
  return { seen, fetch };
}

function envelope(
  url: string,
  init: {
    method?: string;
    headers?: [string, string][];
    body?: string;
    origin?: string | null;
  } = {},
  signal?: AbortSignal,
): Request {
  const headers = new Headers({
    "x-karst-relay-url": url,
    "x-karst-relay-method": init.method ?? "GET",
    "x-karst-relay-headers": JSON.stringify(init.headers ?? []),
  });
  if (init.origin !== null) headers.set("origin", init.origin ?? ORIGIN);
  return new Request(RELAY, {
    method: "POST",
    headers,
    ...(init.body === undefined ? {} : { body: init.body }),
    ...(signal === undefined ? {} : { signal }),
  });
}

async function refusal(response: Response) {
  return { status: response.status, ...((await response.json()) as object) };
}

describe("HTTP relay Worker handler", () => {
  it("admits only listed hosts over https: on 443, refusing lookalikes before any upstream request", async () => {
    const { fetch } = upstream(() => new Response("ok"));
    for (const url of [
      "https://api.anthropic.com/v1/messages",
      "https://API.Anthropic.com:443/v1/messages",
      "https://console.platform.claude.com/x",
    ]) {
      const answer = await handleRelay(envelope(url), {}, fetch);
      expect(answer.headers.get("x-karst-relay-status"), url).toBe("200");
    }
    expect(fetch).toHaveBeenCalledTimes(3);
    fetch.mockClear();
    for (const url of [
      "https://evilanthropic.com/",
      "https://api.anthropic.com.evil.example/",
      "https://api.anthropic.com./v1/messages",
      "http://api.anthropic.com/v1/messages",
      "https://api.anthropic.com:8443/v1/messages",
      "https://user:pass@api.anthropic.com/v1/messages",
      "https://user@api.anthropic.com/v1/messages",
      "https://example.org/",
      "https://1.1.1.1/",
      "wss://chatgpt.com/backend-api/codex/responses",
      "not a url",
    ]) {
      expect(await refusal(await handleRelay(envelope(url), {}, fetch)), url).toMatchObject({
        status: 403,
        code: "relay-host-refused",
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses another origin, another method and a malformed envelope, coded", async () => {
    const { fetch } = upstream(() => new Response("ok"));
    const target = "https://api.anthropic.com/v1/messages";
    expect(
      await refusal(await handleRelay(envelope(target, { origin: null }), {}, fetch)),
    ).toMatchObject({
      status: 403,
      code: "relay-origin-refused",
    });
    expect(
      await refusal(
        await handleRelay(envelope(target, { origin: "https://evil.example" }), {}, fetch),
      ),
    ).toMatchObject({ status: 403, code: "relay-origin-refused" });
    expect(
      await refusal(
        await handleRelay(new Request(RELAY, { headers: { origin: ORIGIN } }), {}, fetch),
      ),
    ).toMatchObject({ status: 405, code: "relay-method-refused" });
    const malformed = envelope(target);
    malformed.headers.set("x-karst-relay-headers", "{");
    expect(await refusal(await handleRelay(malformed, {}, fetch))).toMatchObject({
      status: 400,
      code: "relay-request-invalid",
    });
    expect(fetch).not.toHaveBeenCalled();
    const failing = vi.fn(async () => {
      throw new TypeError("connect ECONNREFUSED");
    });
    expect(await refusal(await handleRelay(envelope(target), {}, failing))).toMatchObject({
      status: 502,
      code: "relay-upstream-failed",
      message: expect.stringContaining("api.anthropic.com"),
    });
  });

  it("sends the guest's request without hop-by-hop headers and never follows a redirect", async () => {
    const { seen, fetch } = upstream(() => new Response("ok"));
    await handleRelay(
      envelope("https://platform.claude.com/v1/oauth/token", {
        method: "POST",
        headers: [
          ["content-type", "application/json"],
          ["authorization", "Bearer token"],
          ["accept-encoding", "br"],
          ["connection", "keep-alive"],
          ["transfer-encoding", "chunked"],
          ["host", "evil.example"],
        ],
        body: '{"grant_type":"refresh_token"}',
      }),
      {},
      fetch,
    );
    expect(seen).toEqual([
      expect.objectContaining({
        url: "https://platform.claude.com/v1/oauth/token",
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer token" },
        body: '{"grant_type":"refresh_token"}',
        redirect: "manual",
      }),
    ]);
  });

  it("answers a 3xx in the envelope with its Location and every Set-Cookie, and passes the coding on", async () => {
    const { fetch } = upstream(
      () =>
        new Response(new TextEncoder().encode("moved"), {
          status: 302,
          statusText: "Found",
          headers: [
            ["location", "https://auth.openai.com/next"],
            ["set-cookie", "a=1"],
            ["set-cookie", "b=2"],
            ["content-encoding", "gzip"],
            ["content-length", "5"],
            // Hop-by-hop: the upstream connection's, not the guest's (seen from workerd).
            ["connection", "keep-alive"],
            ["keep-alive", "timeout=5"],
            ["transfer-encoding", "chunked"],
          ],
        }),
    );
    const answer = await handleRelay(
      envelope("https://auth.openai.com/oauth/authorize"),
      {},
      fetch,
    );
    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-karst-relay-status")).toBe("302");
    expect(answer.headers.get("x-karst-relay-status-text")).toBe("Found");
    expect(answer.headers.get("content-encoding")).toBe("gzip");
    expect(JSON.parse(answer.headers.get("x-karst-relay-headers")!)).toEqual([
      ["location", "https://auth.openai.com/next"],
      ["set-cookie", "a=1"],
      ["set-cookie", "b=2"],
    ]);
    expect(await answer.text()).toBe("moved");
  });

  it("takes each Set-Cookie from getSetCookie, where iteration joins them (workerd)", async () => {
    const cookies = [
      "a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/",
      "b=2; Expires=Thu, 22 Oct 2026 07:28:00 GMT; Secure",
    ];
    const headers = new Headers({ "content-type": "application/json" });
    for (const cookie of cookies) headers.append("set-cookie", cookie);
    // workerd's iteration yields one comma-joined set-cookie entry.
    const joined = Object.assign(Object.create(headers) as Headers, {
      *[Symbol.iterator]() {
        yield ["content-type", "application/json"];
        yield ["set-cookie", cookies.join(", ")];
      },
      get: (name: string) => headers.get(name),
      getSetCookie: () => headers.getSetCookie(),
    });
    const answer = await handleRelay(
      envelope("https://auth.openai.com/x"),
      {},
      async () =>
        ({
          status: 200,
          statusText: "OK",
          headers: joined,
          body: null,
        }) as unknown as Response,
    );
    expect(JSON.parse(answer.headers.get("x-karst-relay-headers")!)).toEqual([
      ["content-type", "application/json"],
      ["set-cookie", cookies[0]],
      ["set-cookie", cookies[1]],
    ]);
  });

  it("streams an SSE body through before the upstream ends", async () => {
    let finish!: () => void;
    const encoder = new TextEncoder();
    const { fetch } = upstream(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode("event: one\ndata: 1\n\n"));
              finish = () => {
                controller.enqueue(encoder.encode("event: two\ndata: 2\n\n"));
                controller.close();
              };
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const answer = await handleRelay(
      envelope("https://api.anthropic.com/v1/messages", { method: "POST", body: "{}" }),
      {},
      fetch,
    );
    const reader = answer.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe("event: one\ndata: 1\n\n");
    finish();
    expect(decoder.decode((await reader.read()).value)).toBe("event: two\ndata: 2\n\n");
    expect((await reader.read()).done).toBe(true);
  });

  it("aborts the upstream request with the page's, and cancels its body with the answer's", async () => {
    const controller = new AbortController();
    const pending = upstream(
      ({ signal }) =>
        new Promise<Response>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        ),
    );
    const answering = handleRelay(
      envelope("https://api.anthropic.com/v1/messages", {}, controller.signal),
      {},
      pending.fetch,
    );
    await vi.waitFor(() => expect(pending.seen).toHaveLength(1));
    controller.abort();
    await expect(answering).rejects.toThrow();
    expect(pending.seen[0]!.signal.aborted).toBe(true);

    const cancelled = vi.fn();
    const streaming = upstream(
      () => new Response(new ReadableStream({ pull() {}, cancel: cancelled })),
    );
    const answer = await handleRelay(envelope("https://api.anthropic.com/"), {}, streaming.fetch);
    await answer.body!.cancel("gone");
    expect(cancelled).toHaveBeenCalledWith("gone");
  });
});

describe("HTTP relay page client", () => {
  /** A guest fetch with every hop over the relay. */
  const relayFetch = (request: RelayRequest, signal: AbortSignal, send: typeof fetch) =>
    followRedirects(request, (hop) => relayHop(RELAY, hop, signal, send));
  /** The page's `fetch` of the relay, as the browser sends it: with the page's `Origin`. */
  function sendTo(upstreamFetch: (request: Request) => Promise<Response>) {
    const outer: Request[] = [];
    const send = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      request.headers.set("origin", ORIGIN);
      outer.push(request.clone());
      return handleRelay(request, {}, upstreamFetch);
    });
    return { send: send as unknown as typeof fetch, outer };
  }
  const request = (overrides: Partial<RelayRequest> = {}): RelayRequest => ({
    url: "https://auth.openai.com/oauth/token",
    method: "POST",
    headers: [
      ["content-type", "application/x-www-form-urlencoded"],
      ["authorization", "Bearer secret"],
    ],
    redirect: "follow",
    body: new TextEncoder().encode("grant_type=authorization_code").buffer as ArrayBuffer,
    ...overrides,
  });

  it("sends a credential-free envelope and answers the upstream response", async () => {
    const { fetch } = upstream(
      () =>
        new Response("event: done\ndata: {}\n\n", {
          status: 201,
          statusText: "Created",
          headers: { "content-type": "text/event-stream" },
        }),
    );
    const { send, outer } = sendTo(fetch);
    const answer = await relayFetch(request(), new AbortController().signal, send);
    expect(outer[0]!.credentials).toBe("omit");
    expect(outer[0]!.method).toBe("POST");
    expect(answer).toMatchObject({
      status: 201,
      statusText: "Created",
      headers: [["content-type", "text/event-stream"]],
      url: "https://auth.openai.com/oauth/token",
      redirected: false,
    });
    expect(await new Response(answer.body).text()).toBe("event: done\ndata: {}\n\n");
  });

  it("follows redirects hop by hop as the fetch standard does", async () => {
    const hops: [number, string][] = [
      [307, "https://auth.openai.com/keep"],
      [302, "/as-get"],
      [303, "https://chatgpt.com/elsewhere"],
    ];
    const { seen, fetch } = upstream((_seen, index) =>
      index < hops.length
        ? new Response(null, { status: hops[index]![0], headers: { location: hops[index]![1] } })
        : new Response("final"),
    );
    const { send, outer } = sendTo(fetch);
    const base = request();
    const answer = await relayFetch(
      {
        ...base,
        headers: [...base.headers, ["cookie", "session=1"], ["proxy-authorization", "Basic p"]],
      },
      new AbortController().signal,
      send,
    );
    const credentials = { authorization: "Bearer secret", cookie: "session=1" };
    expect(seen.map(({ url, method, body, headers }) => [url, method, body, headers])).toEqual([
      [
        "https://auth.openai.com/oauth/token",
        "POST",
        "grant_type=authorization_code",
        { "content-type": "application/x-www-form-urlencoded", ...credentials },
      ],
      // 307 keeps the method and body.
      [
        "https://auth.openai.com/keep",
        "POST",
        "grant_type=authorization_code",
        { "content-type": "application/x-www-form-urlencoded", ...credentials },
      ],
      // 302 after a POST: GET without the body or its headers.
      ["https://auth.openai.com/as-get", "GET", "", credentials],
      // Another origin: the credentials stay behind.
      ["https://chatgpt.com/elsewhere", "GET", "", {}],
    ]);
    // The relay drops proxy-authorization itself; the page no longer sends it across origins.
    const sentNames = outer.map((envelope) =>
      (JSON.parse(envelope.headers.get("x-karst-relay-headers")!) as [string, string][]).map(
        ([name]) => name,
      ),
    );
    expect(sentNames[2]).toContain("proxy-authorization");
    expect(sentNames[3]).toEqual([]);
    expect(answer).toMatchObject({
      status: 200,
      url: "https://chatgpt.com/elsewhere",
      redirected: true,
    });
    expect(await new Response(answer.body).text()).toBe("final");
  });

  it("answers a manual redirect, refuses one under error, and stops after 20", async () => {
    const { fetch } = upstream(
      () =>
        new Response("moved", { status: 302, headers: { location: "https://auth.openai.com/a" } }),
    );
    const { send } = sendTo(fetch);
    const signal = new AbortController().signal;
    const manual = await relayFetch(request({ redirect: "manual" }), signal, send);
    expect(manual.status).toBe(302);
    expect(manual.headers).toContainEqual(["location", "https://auth.openai.com/a"]);
    await expect(relayFetch(request({ redirect: "error" }), signal, send)).rejects.toMatchObject({
      code: "redirect-refused",
    });
    fetch.mockClear();
    await expect(relayFetch(request(), signal, send)).rejects.toMatchObject({
      code: "redirect-limit",
    });
    expect(fetch).toHaveBeenCalledTimes(21);
  });

  it("codes the relay's rate limit (429, from the rule in front of it) relay-rate-limited", async () => {
    const send = (async () =>
      new Response("<html>rate limited</html>", { status: 429 })) as unknown as typeof fetch;
    await expect(relayFetch(request(), new AbortController().signal, send)).rejects.toMatchObject({
      code: "relay-rate-limited",
    });
  });

  it("re-admits each hop: a redirect off the list is EACCES", async () => {
    const { seen, fetch } = upstream(
      () => new Response(null, { status: 302, headers: { location: "https://example.org/" } }),
    );
    const { send } = sendTo(fetch);
    await expect(relayFetch(request(), new AbortController().signal, send)).rejects.toMatchObject({
      code: "EACCES",
      message: expect.stringContaining("example.org"),
    });
    expect(seen).toHaveLength(1);
  });

  it("gives a HEAD answer no body", async () => {
    const { send } = sendTo(upstream(() => new Response("ignored")).fetch);
    const answer = await relayFetch(
      request({ method: "HEAD", body: undefined }),
      new AbortController().signal,
      send,
    );
    expect(answer).toMatchObject({ status: 200, body: null });
  });

  it("sends each hop over the relay its sender chooses, a WISP host's hop never over HTTP", async () => {
    const { seen, fetch } = upstream(
      () => new Response(null, { status: 303, headers: { location: "https://chatgpt.com/next" } }),
    );
    const { send } = sendTo(fetch);
    const signal = new AbortController().signal;
    const handed: Hop[] = [];
    const answer = await followRedirects(request(), async (hop) => {
      if (new URL(hop.url).hostname !== "chatgpt.com") return relayHop(RELAY, hop, signal, send);
      handed.push(hop);
      return { status: 200, statusText: "", headers: [], body: null };
    });
    expect(seen).toHaveLength(1);
    // The hop as the redirect rules left it: GET, no body, no credential across origins.
    expect(handed).toEqual([
      { url: "https://chatgpt.com/next", method: "GET", headers: [], body: undefined },
    ]);
    expect(answer).toMatchObject({ url: "https://chatgpt.com/next", redirected: true });
  });

  it("gives a null-body status no body", async () => {
    const { send } = sendTo(upstream(() => new Response(null, { status: 204 })).fetch);
    const answer = await relayFetch(request(), new AbortController().signal, send);
    expect(answer).toMatchObject({ status: 204, body: null });
  });
});

describe("browser-node network service relay choice", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function fetchOver(service: NetworkService, url: string) {
    const { port1, port2 } = new MessageChannel();
    try {
      return await service.handle(
        { op: "net.fetch", url, method: "GET", headers: [], hasBody: false },
        [port2],
      );
    } finally {
      port1.close();
    }
  }

  it("sends fetch over the HTTP relay except to WISP hosts, and refuses sockets without WISP", async () => {
    const pageFetch = vi.fn(async (_input: unknown, _init?: RequestInit) => {
      return new Response("", {
        headers: {
          "x-karst-relay-status": "200",
          "x-karst-relay-headers": JSON.stringify([
            ["set-cookie", "a=1"],
            ["set-cookie", "b=2"],
            ["vary", "origin"],
          ]),
        },
      });
    });
    vi.stubGlobal("fetch", pageFetch);
    const mixed = new NetworkService(
      { httpUrl: RELAY, wispUrl: "wss://wisp.example/wisp/", wispHosts: ["chatgpt.com"] },
      undefined,
    );
    const relayed = (await fetchOver(mixed, "https://api.anthropic.com/v1/messages")) as {
      value: { rawHeaders: unknown };
    };
    expect(pageFetch).toHaveBeenCalledTimes(1);
    // The guest's `rawHeaders` shape (epoxy's): name to every value.
    expect(relayed.value.rawHeaders).toEqual({ "set-cookie": ["a=1", "b=2"], vary: ["origin"] });
    expect(new Headers(pageFetch.mock.calls[0]![1]!.headers).get("x-karst-relay-url")).toBe(
      "https://api.anthropic.com/v1/messages",
    );
    // chatgpt.com and its subdomains take WISP (here: no epoxy base, so it refuses before dialing).
    for (const url of [
      "https://chatgpt.com/backend-api/codex/responses",
      "https://ab.chatgpt.com/",
    ])
      await expect(fetchOver(mixed, url)).rejects.toMatchObject({
        code: "ERR_BROWSER_NODE_NETWORK_UNAVAILABLE",
      });
    expect(pageFetch).toHaveBeenCalledTimes(1);
    // A redirect to a WISP host leaves the HTTP relay for WISP.
    pageFetch.mockImplementationOnce(
      async () =>
        new Response("", {
          headers: {
            "x-karst-relay-status": "302",
            "x-karst-relay-headers": JSON.stringify([["location", "https://chatgpt.com/x"]]),
          },
        }),
    );
    await expect(fetchOver(mixed, "https://auth.openai.com/authorize")).rejects.toMatchObject({
      code: "ERR_BROWSER_NODE_NETWORK_UNAVAILABLE",
    });
    expect(pageFetch).toHaveBeenCalledTimes(2);

    const httpOnly = new NetworkService({ httpUrl: RELAY }, "https://karstbox.example/epoxy");
    await fetchOver(httpOnly, "https://chatgpt.com/");
    expect(pageFetch).toHaveBeenCalledTimes(3);
    await expect(
      httpOnly.handle({ op: "net.tls", host: "chatgpt.com", port: 443 }, []),
    ).rejects.toMatchObject({ code: "ERR_BROWSER_NODE_NETWORK_UNAVAILABLE" });
    await expect(
      httpOnly.handle({ op: "net.websocket", url: "wss://chatgpt.com/" }, []),
    ).rejects.toMatchObject({ code: "ERR_BROWSER_NODE_NETWORK_UNAVAILABLE" });
    mixed.close();
    httpOnly.close();
  });

  it("cancels the guest's upload when the fetch is aborted while its body is read", async () => {
    const pageFetch = vi.fn(async () => new Response(""));
    vi.stubGlobal("fetch", pageFetch);
    const service = new NetworkService({ httpUrl: RELAY }, undefined);
    let canceled: unknown;
    let pulled!: () => void;
    const firstPull = new Promise<void>((resolve) => (pulled = resolve));
    // An upload that sends one chunk and then waits.
    const upload = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("part"));
      },
      pull() {
        pulled();
        return new Promise(() => {});
      },
      cancel(reason) {
        canceled = reason ?? "canceled";
      },
    });
    const { port1, port2 } = new MessageChannel();
    const fetching = service.handle(
      {
        op: "net.fetch",
        url: "https://api.anthropic.com/v1/messages",
        method: "POST",
        headers: [],
        hasBody: true,
      },
      [upload, port2],
    );
    await firstPull;
    port1.postMessage("abort");
    await expect(fetching).rejects.toMatchObject({ name: "AbortError" });
    expect(canceled).toBeDefined();
    expect(pageFetch).not.toHaveBeenCalled();
    port1.close();
    service.close();
  });
});

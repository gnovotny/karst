// The gateway stream mux (`src/gateway/stream-mux.ts`) over a stub `handle` serving the three stream
// routes: sessions and control, dispatch, each inner stream's lifetime, and the pump's backpressure.
// The perimeter each inner request passes is the real gateway's, in `project-route-gate.test.ts`.
import {
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_TAB_HEADER,
} from "@karst/browser-shell/project-browser-protocol";
import {
  STREAM_MUX_CONTROL_PATH,
  STREAM_MUX_PATH,
  type StreamMuxClientFrame,
  type StreamMuxServerFrame,
} from "@karst/browser-shell/stream-mux-protocol";
import type { FetchHandler, HttpServing } from "@karst/os";
import { nodeHttpEndpoints } from "@karst/os/node";
import { createStreamMux as createClientStreamMux } from "@karst/browser-shell/stream-mux";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createStreamMux } from "../src/gateway/stream-mux.js";
import { carrierFrames } from "./stream-mux-frames.js";

const CLIENT = `pbc1_${"a".repeat(32)}`;
const FEED = "/__karst/project/events";
const CONVERSATIONS = "/__karst/conversations/events";
const REFRESH = "/_server/query-refresh";

/** One inner request the stub `handle` received, and the body it answered with. */
interface Inner {
  readonly request: Request;
  readonly route: string;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  pulls: number;
  cancelled: boolean;
  aborted: boolean;
}

/** A `handle` serving the three stream routes as bodies each test writes; `override` answers first. */
function stubHandle() {
  const inners: Inner[] = [];
  const state: {
    override?: (inner: Inner) => Promise<Response> | Response | undefined;
  } = {};
  const handle = vi.fn(async (request: Request): Promise<Response> => {
    const inner: Inner = {
      request,
      route: `${request.method} ${new URL(request.url).pathname}`,
      pulls: 0,
      cancelled: false,
      aborted: false,
    };
    inners.push(inner);
    request.signal.addEventListener("abort", () => {
      inner.aborted = true;
    });
    const special = await state.override?.(inner);
    if (special !== undefined) return special;
    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          inner.controller = controller;
        },
        pull() {
          inner.pulls += 1;
        },
        cancel() {
          inner.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, {
      headers: {
        "content-type":
          inner.route === `POST ${REFRESH}` ? "application/x-ndjson" : "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
      },
    });
  });
  /** The inner request of `route`, once it arrived. */
  const innerOf = (route: string, nth = 0) =>
    vi.waitFor(() => {
      const found = inners.filter((inner) => inner.route === route)[nth];
      if (found === undefined) throw new Error(`no inner ${route} yet`);
      return found;
    });
  return { handle, inners, state, innerOf };
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Opens a carrier for `clientId` and reads its hello; `control` posts a batch for it. */
async function openCarrier(fetch: Fetch, base: string, clientId = CLIENT) {
  const response = await fetch(`${base}${STREAM_MUX_PATH}`, {
    headers: { accept: "text/event-stream", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const frames = carrierFrames(response.body!);
  const hello = await frames.next();
  if (hello?.t !== "hello") throw new Error("carrier did not start with hello");
  expect(hello.v).toBe(1);
  const control = (
    batch: readonly StreamMuxClientFrame[],
    mux = hello.mux,
    headers: Readonly<Record<string, string>> = {},
  ) =>
    fetch(`${base}${STREAM_MUX_CONTROL_PATH}`, {
      method: "POST",
      headers: {
        origin: base,
        "content-type": "application/json",
        [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
        ...headers,
      },
      body: JSON.stringify({ mux, frames: batch }),
    });
  return { frames, mux: hello.mux, control };
}

const open = (
  s: number,
  path: string,
  extra: Partial<Extract<StreamMuxClientFrame, { t: "open" }>> = {},
): StreamMuxClientFrame => ({
  t: "open",
  s,
  method: "GET",
  path,
  headers: [["accept", "text/event-stream"]],
  ...extra,
});
const close = (s: number): StreamMuxClientFrame => ({ t: "close", s });
const ofStream = (s: number) => (frame: StreamMuxServerFrame) => "s" in frame && frame.s === s;
const closeOf = (s: number) => (frame: StreamMuxServerFrame) =>
  frame.t === "close" && frame.s === s;
const bytes = (text: string) => new TextEncoder().encode(text);
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

/** The mux over loopback HTTP, as the gateway's listener serves it. */
const servings: HttpServing[] = [];
async function serve(handle: (request: Request) => Promise<Response>) {
  const mux = createStreamMux({ handle });
  const counts = { carriers: 0, inFlight: 0, direct: 0 };
  const handler: FetchHandler = async (request, client) => {
    const { pathname } = new URL(request.url);
    if (pathname === STREAM_MUX_PATH) counts.carriers += 1;
    if ([FEED, CONVERSATIONS, REFRESH].includes(pathname)) counts.direct += 1;
    counts.inFlight += 1;
    let done = false;
    const settled = (): void => {
      if (done) return;
      done = true;
      counts.inFlight -= 1;
    };
    request.signal.addEventListener("abort", settled);
    const response = await (mux.route(request, client) ??
      Promise.resolve(new Response("not-found", { status: 404 })));
    if (response.body === null) {
      settled();
      return response;
    }
    return new Response(
      response.body.pipeThrough(new TransformStream({ flush: settled })),
      response,
    );
  };
  const serving = await nodeHttpEndpoints.serve({ host: "127.0.0.1", port: 0 }, handler, {
    keepsProcessAlive: false,
  });
  servings.push(serving);
  return { base: `http://127.0.0.1:${String(serving.port)}`, counts };
}

/** The mux called in process: the carrier body is read only as far as the test reads it. */
function inProcess(handle: (request: Request) => Promise<Response>): Fetch {
  const mux = createStreamMux({ handle });
  return (url, init) =>
    mux.route(new Request(url, init)) ?? Promise.resolve(new Response(null, { status: 404 }));
}

afterEach(async () => {
  await Promise.all(servings.splice(0).map((serving) => serving.close()));
});

describe("sessions and control", () => {
  it("refuses a carrier or control without a client id, and a stale or unknown mux", async () => {
    const { handle } = stubHandle();
    const { base } = await serve(handle);
    const carrier = await fetch(`${base}${STREAM_MUX_PATH}`);
    expect([carrier.status, await carrier.text()]).toEqual([403, "project-client-refused"]);
    const { control, frames } = await openCarrier(fetch, base);
    const stale = await control([open(1, FEED)], "f".repeat(32));
    expect([stale.status, await stale.text()]).toEqual([409, "mux-session-gone"]);
    const other = await openCarrier(fetch, base, `pbc1_${"b".repeat(32)}`);
    // Another client's session id is not this client's session.
    expect((await control([open(1, FEED)], other.mux)).status).toBe(409);
    expect(handle).not.toHaveBeenCalled();
    await frames.cancel();
    await other.frames.cancel();
  });

  it("refuses a batch whole: a malformed frame, an id not above the last, a close of an unopened id", async () => {
    const { handle } = stubHandle();
    const { base } = await serve(handle);
    const { control, frames } = await openCarrier(fetch, base);
    expect((await control([open(2, FEED)])).status).toBe(204);
    for (const batch of [
      [open(3, CONVERSATIONS), { t: "open", s: 4 }],
      [open(3, CONVERSATIONS), open(2, REFRESH, { method: "POST" })],
      [open(3, CONVERSATIONS), close(4)],
      [open(1, CONVERSATIONS)],
    ] as StreamMuxClientFrame[][]) {
      const refused = await control(batch);
      expect([refused.status, await refused.text()]).toEqual([400, "mux-batch-invalid"]);
    }
    const malformed = await fetch(`${base}${STREAM_MUX_CONTROL_PATH}`, {
      method: "POST",
      headers: { [PROJECT_BROWSER_CLIENT_HEADER]: CLIENT },
      body: "{",
    });
    expect(malformed.status).toBe(400);
    // No refused batch applied: only stream 2 ever ran.
    expect(handle.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([FEED]);
    await frames.cancel();
  });

  it("ends the previous carrier and all its streams when the client opens a second one", async () => {
    const { handle, innerOf } = stubHandle();
    const { base } = await serve(handle);
    const first = await openCarrier(fetch, base);
    expect((await first.control([open(1, FEED)])).status).toBe(204);
    const feed = await innerOf(`GET ${FEED}`);
    await first.frames.until(ofStream(1));
    const second = await openCarrier(fetch, base);
    expect(second.mux).not.toBe(first.mux);
    expect(await first.frames.end()).toEqual([]);
    await vi.waitFor(() => expect([feed.aborted, feed.cancelled]).toEqual([true, true]));
    expect((await first.control([open(2, FEED)])).status).toBe(409);
    // Ids belong to a session: the new one starts from 1 again.
    expect((await second.control([open(1, FEED)])).status).toBe(204);
    await second.frames.until(ofStream(1));
    await second.frames.cancel();
  });
});

describe("carrier hooks", () => {
  it("tells its observer each carrier that opens, with the tab it names, and each that ends", async () => {
    const { handle } = stubHandle();
    const seen: string[] = [];
    const short = (clientId: string) => clientId.slice(5, 6);
    const mux = createStreamMux({
      handle,
      opened: (clientId, tabId) => {
        seen.push(`opened ${short(clientId)} ${String(tabId)}`);
        if (tabId === "faulty") throw new Error("observer fault");
      },
      ended: (clientId) => {
        seen.push(`ended ${short(clientId)}`);
        throw new Error("observer fault");
      },
    });
    const carrier = async (letter: string, tab?: string) => {
      const response = await mux.route(
        new Request(`http://gateway.test${STREAM_MUX_PATH}`, {
          headers: {
            [PROJECT_BROWSER_CLIENT_HEADER]: `pbc1_${letter.repeat(32)}`,
            ...(tab === undefined ? {} : { [PROJECT_BROWSER_TAB_HEADER]: tab }),
          },
        }),
      )!;
      const frames = carrierFrames(response.body!);
      expect((await frames.next())?.t).toBe("hello");
      return frames;
    };
    const tab = "3f0c2a52-6c1b-4a8e-9a55-0d6c1f0e7b11";
    // A refused carrier is none.
    await mux.route(new Request(`http://gateway.test${STREAM_MUX_PATH}`));
    expect(seen).toEqual([]);
    const first = await carrier("a", tab);
    // No header, and a value that is no tab id, name no tab.
    const untabbed = await carrier("b");
    const others = [
      await carrier("c", "not a tab id"),
      await carrier("d", "x".repeat(129)),
      // The id `tab-storage.ts` mints without `crypto.randomUUID`.
      await carrier("e", "1795000000000-0.4821"),
    ];
    expect(seen).toEqual([
      `opened a ${tab}`,
      "opened b undefined",
      "opened c undefined",
      "opened d undefined",
      "opened e 1795000000000-0.4821",
    ]);
    seen.length = 0;
    // The same document reopens its carrier: the old one's end comes first, then the new one.
    const second = await carrier("a", tab);
    expect(await first.end()).toEqual([]);
    expect(seen).toEqual(["ended a", `opened a ${tab}`]);
    // A carrier the page drops ends once; an observer's fault reaches neither carrier.
    await untabbed.cancel();
    await second.cancel();
    expect(seen.slice(2).sort()).toEqual(["ended a", "ended b"]);
    const faulty = await carrier("f", "faulty");
    await faulty.cancel();
    expect(seen.slice(4)).toEqual(["opened f faulty", "ended f"]);
    await Promise.all(others.map((frames) => frames.cancel()));
  });
});

describe("dispatch", () => {
  it("runs the inner request with the control request's host, cookie and origin and the session's client", async () => {
    const { handle, innerOf } = stubHandle();
    const { base } = await serve(handle);
    const { control, mux, frames } = await openCarrier(fetch, base);
    const response = await control(
      [
        open(1, REFRESH, {
          method: "POST",
          headers: [
            ["content-type", "application/json"],
            ["cookie", "session=frame"],
            ["origin", "http://evil.example"],
            ["host", "evil.example"],
            [PROJECT_BROWSER_CLIENT_HEADER, `pbc1_${"c".repeat(32)}`],
            ["x-karst-user", "forged"],
            ["x-karst-attempt", "a1"],
          ],
          body: '{"bindings":[]}',
        }),
      ],
      mux,
      { cookie: "session=control" },
    );
    expect(response.status).toBe(204);
    await frames.until(ofStream(1));
    const refresh = await innerOf(`POST ${REFRESH}`);
    const headers = Object.fromEntries(refresh.request.headers);
    expect(refresh.request.url).toBe(`${base}${REFRESH}`);
    expect(headers).toEqual({
      "content-type": "application/json",
      cookie: "session=control",
      origin: base,
      host: new URL(base).host,
      [PROJECT_BROWSER_CLIENT_HEADER]: CLIENT,
      "x-karst-attempt": "a1",
    });
    expect(await refresh.request.text()).toBe('{"bindings":[]}');
    await frames.cancel();
  });

  it("closes a path outside the allowlist with mux-path-refused, never running it", async () => {
    const { handle } = stubHandle();
    const { base } = await serve(handle);
    const { control, frames } = await openCarrier(fetch, base);
    const refused = [
      `${FEED}?x=1`,
      "/__karst/project/snapshot",
      "/__karst/project/../project/events",
      `//evil.example${FEED}`,
      `http://evil.example${FEED}`,
    ];
    expect(
      (
        await control([
          ...refused.map((path, index) => open(index + 1, path)),
          open(refused.length + 1, CONVERSATIONS, { method: "POST" }),
        ])
      ).status,
    ).toBe(204);
    expect(await frames.until(closeOf(refused.length + 1))).toEqual(
      [...refused, CONVERSATIONS].map((_, index) => ({
        t: "close",
        s: index + 1,
        error: "mux-path-refused",
      })),
    );
    expect(handle).not.toHaveBeenCalled();
    await frames.cancel();
  });
});

describe("inner lifetime", () => {
  it("a client close aborts and cancels exactly its stream and sends nothing more for it", async () => {
    const { handle, innerOf } = stubHandle();
    const { base } = await serve(handle);
    const { control, frames } = await openCarrier(fetch, base);
    expect((await control([open(1, FEED), open(2, CONVERSATIONS)])).status).toBe(204);
    const feed = await innerOf(`GET ${FEED}`);
    const conversations = await innerOf(`GET ${CONVERSATIONS}`);
    await frames.until(ofStream(1));
    await frames.until(ofStream(2));
    expect((await control([close(1)])).status).toBe(204);
    await vi.waitFor(() => expect([feed.aborted, feed.cancelled]).toEqual([true, true]));
    expect([conversations.aborted, conversations.cancelled]).toEqual([false, false]);
    const seen = frames.seen.length;
    conversations.controller!.enqueue(bytes("data: 2\n\n"));
    await frames.until(ofStream(2));
    expect(frames.seen.slice(seen)).toEqual([{ t: "data", s: 2, d: "data: 2\n\n" }]);
    // A close of a stream already gone is no error.
    expect((await control([close(1)])).status).toBe(204);
    await frames.cancel();
  });

  it("a carrier end aborts and cancels every inner stream", async () => {
    const { handle, innerOf } = stubHandle();
    const { base, counts } = await serve(handle);
    const { control, frames } = await openCarrier(fetch, base);
    expect(
      (await control([open(1, FEED), open(2, CONVERSATIONS), open(3, REFRESH, { method: "POST" })]))
        .status,
    ).toBe(204);
    const inners = await Promise.all([
      innerOf(`GET ${FEED}`),
      innerOf(`GET ${CONVERSATIONS}`),
      innerOf(`POST ${REFRESH}`),
    ]);
    await frames.until(ofStream(3));
    await frames.cancel();
    await vi.waitFor(() =>
      expect(inners.map((inner) => [inner.aborted, inner.cancelled])).toEqual([
        [true, true],
        [true, true],
        [true, true],
      ]),
    );
    expect((await control([open(4, FEED)])).status).toBe(409);
    await vi.waitFor(() => expect(counts.inFlight).toBe(0));
  });

  it("cancels the body of a handle that answers after its stream closed, and sends nothing for it", async () => {
    const { handle, state, innerOf } = stubHandle();
    const { base } = await serve(handle);
    let answer!: (response: Response) => void;
    let cancelled = false;
    state.override = (inner) =>
      inner.route === `GET ${FEED}`
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : undefined;
    const { control, frames } = await openCarrier(fetch, base);
    expect((await control([open(1, FEED)])).status).toBe(204);
    const feed = await innerOf(`GET ${FEED}`);
    expect((await control([close(1)])).status).toBe(204);
    expect(feed.aborted).toBe(true);
    answer(
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
      ),
    );
    await vi.waitFor(() => expect(cancelled).toBe(true));
    expect((await control([open(2, CONVERSATIONS)])).status).toBe(204);
    await frames.until(ofStream(2));
    expect(frames.seen.filter(ofStream(1))).toEqual([]);
    await frames.cancel();
  });

  it("answers a rejecting handle with a 500 head, Response.error() with a lone close", async () => {
    const { handle, state } = stubHandle();
    const { base } = await serve(handle);
    state.override = (inner) => {
      if (inner.route === `GET ${FEED}`) return Promise.reject(new Error("handler threw"));
      if (inner.route === `GET ${CONVERSATIONS}`) return Response.error();
      return undefined;
    };
    const { control, frames } = await openCarrier(fetch, base);
    expect((await control([open(1, FEED)])).status).toBe(204);
    expect(await frames.until(closeOf(1))).toEqual([
      {
        t: "open",
        s: 1,
        status: 500,
        headers: [
          ["cache-control", "no-store"],
          ["content-type", "text/plain; charset=utf-8"],
        ],
      },
      { t: "data", s: 1, d: "project-browser-failed" },
      { t: "close", s: 1 },
    ]);
    expect((await control([open(2, CONVERSATIONS)])).status).toBe(204);
    expect(await frames.until(closeOf(2))).toEqual([
      { t: "close", s: 2, error: "mux-inner-failed" },
    ]);
    await frames.cancel();
  });

  it("passes refusal heads through with their bodies, and closes a set-cookie head unsent", async () => {
    const { handle, state } = stubHandle();
    const { base } = await serve(handle);
    let cookieBodyCancelled = false;
    state.override = (inner) => {
      if (inner.route === `GET ${FEED}`)
        return new Response("project-client-refused", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      if (inner.route === `GET ${CONVERSATIONS}`)
        return new Response("helm-feed-refused", {
          status: 406,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      return new Response(
        new ReadableStream({
          cancel() {
            cookieBodyCancelled = true;
          },
        }),
        { headers: { "set-cookie": "a=b" } },
      );
    };
    const { control, frames } = await openCarrier(fetch, base);
    expect((await control([open(1, FEED)])).status).toBe(204);
    expect(await frames.until(closeOf(1))).toEqual([
      { t: "open", s: 1, status: 403, headers: [["content-type", "text/plain; charset=utf-8"]] },
      { t: "data", s: 1, d: "project-client-refused" },
      { t: "close", s: 1 },
    ]);
    expect((await control([open(2, CONVERSATIONS)])).status).toBe(204);
    expect(await frames.until(closeOf(2))).toEqual([
      { t: "open", s: 2, status: 406, headers: [["content-type", "text/plain; charset=utf-8"]] },
      { t: "data", s: 2, d: "helm-feed-refused" },
      { t: "close", s: 2 },
    ]);
    expect((await control([open(3, REFRESH, { method: "POST" })])).status).toBe(204);
    expect(await frames.until(closeOf(3))).toEqual([{ t: "close", s: 3, error: "mux-set-cookie" }]);
    expect(cookieBodyCancelled).toBe(true);
    await frames.cancel();
  });

  it("strips hop-by-hop names from a head, and closes a 204 at once", async () => {
    const { handle, state } = stubHandle();
    const { base } = await serve(handle);
    state.override = (inner) =>
      inner.route === `POST ${REFRESH}` ? new Response(null, { status: 204 }) : undefined;
    const { control, frames } = await openCarrier(fetch, base);
    expect((await control([open(1, FEED), open(2, REFRESH, { method: "POST" })])).status).toBe(204);
    const read = await frames.until(closeOf(2));
    expect(read.filter(ofStream(1))).toEqual([
      {
        t: "open",
        s: 1,
        status: 200,
        headers: [
          ["cache-control", "no-store"],
          ["content-type", "text/event-stream"],
        ],
      },
    ]);
    expect(read.filter(ofStream(2))).toEqual([
      { t: "open", s: 2, status: 204, headers: [] },
      { t: "close", s: 2 },
    ]);
    await frames.cancel();
  });
});

describe("the pump", () => {
  it("keeps UTF-8 split across chunks whole, and closes invalid UTF-8 with mux-body-not-utf8", async () => {
    const { handle, innerOf } = stubHandle();
    const { base } = await serve(handle);
    const { control, frames } = await openCarrier(fetch, base);
    expect((await control([open(1, REFRESH, { method: "POST" }), open(2, FEED)])).status).toBe(204);
    const refresh = await innerOf(`POST ${REFRESH}`);
    const feed = await innerOf(`GET ${FEED}`);
    const line = bytes('{"q":"é😀"}\n');
    refresh.controller!.enqueue(line.subarray(0, 7));
    refresh.controller!.enqueue(line.subarray(7));
    refresh.controller!.close();
    const read = await frames.until(closeOf(1));
    expect(
      read
        .filter(ofStream(1))
        .flatMap((frame) => (frame.t === "data" ? [frame.d] : []))
        .join(""),
    ).toBe('{"q":"é😀"}\n');
    expect(read.at(-1)).toEqual({ t: "close", s: 1 });
    feed.controller!.enqueue(bytes("ok"));
    feed.controller!.enqueue(new Uint8Array([0xff]));
    await frames.until(closeOf(2));
    expect(frames.seen.filter(ofStream(2)).slice(1)).toEqual([
      { t: "data", s: 2, d: "ok" },
      { t: "close", s: 2, error: "mux-body-not-utf8" },
    ]);
    await vi.waitFor(() => expect(feed.cancelled).toBe(true));
    await frames.cancel();
  });

  it("closes an erroring inner body with mux-inner-failed", async () => {
    const { handle, innerOf } = stubHandle();
    const { base } = await serve(handle);
    const { control, frames } = await openCarrier(fetch, base);
    expect((await control([open(1, FEED)])).status).toBe(204);
    const feed = await innerOf(`GET ${FEED}`);
    await frames.until(ofStream(1));
    feed.controller!.error(new Error("feed failed"));
    expect(await frames.until(closeOf(1))).toEqual([
      { t: "close", s: 1, error: "mux-inner-failed" },
    ]);
    await frames.cancel();
  });

  it("stops reading inner bodies while the carrier reader stalls, and resumes once it reads", async () => {
    const chunk = bytes("x".repeat(64 * 1024));
    const { handle, state, innerOf } = stubHandle();
    state.override = (inner) =>
      new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              inner.pulls += 1;
              controller.enqueue(chunk);
            },
          },
          { highWaterMark: 0 },
        ),
      );
    const fetch = inProcess(handle);
    const base = "http://127.0.0.1:4310";
    const { control, frames } = await openCarrier(fetch, base);
    expect((await control([open(1, FEED)])).status).toBe(204);
    const feed = await innerOf(`GET ${FEED}`);
    await settle();
    const stalled = feed.pulls;
    await settle();
    expect(feed.pulls).toBe(stalled);
    // 1 MiB of 64 KiB data frames, give or take the chunk the pump held when the queue filled.
    expect(stalled).toBeGreaterThanOrEqual(15);
    expect(stalled).toBeLessThanOrEqual(18);
    for (let read = 0; read < 32; read += 1) await frames.next();
    await vi.waitFor(() => expect(feed.pulls).toBeGreaterThan(stalled + 10));
    await frames.cancel();
  });
});

describe("node-level proof", () => {
  it("delivers three interleaved virtual streams over exactly one in-flight carrier request", async () => {
    const { handle, innerOf } = stubHandle();
    const { base, counts } = await serve(handle);
    const reload = vi.fn();
    const page = createClientStreamMux({
      // The page's fetch states its Origin itself; Node's does not.
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          headers: { ...Object.fromEntries(new Headers(init?.headers)), origin: base },
        }),
      origin: base,
      clientId: CLIENT,
      reload,
    });
    const responses = await Promise.all([
      page.fetch(FEED, { headers: { accept: "text/event-stream" } }),
      page.fetch(CONVERSATIONS, { headers: { accept: "text/event-stream" } }),
      page.fetch(REFRESH, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    const inners = await Promise.all([
      innerOf(`GET ${FEED}`),
      innerOf(`GET ${CONVERSATIONS}`),
      innerOf(`POST ${REFRESH}`),
    ]);
    const readers = responses.map((response) => response.body!.getReader());
    const decoder = new TextDecoder();
    const delivered: string[] = [];
    for (let round = 1; round <= 3; round += 1) {
      for (const [index, inner] of inners.entries()) {
        const chunk = `${String(index + 1)}.${String(round)}\n`;
        inner.controller!.enqueue(bytes(chunk));
        const part = await readers[index]!.read();
        delivered.push(decoder.decode(part.value));
      }
    }
    expect(delivered).toEqual([
      "1.1\n",
      "2.1\n",
      "3.1\n",
      "1.2\n",
      "2.2\n",
      "3.2\n",
      "1.3\n",
      "2.3\n",
      "3.3\n",
    ]);
    expect(await (await fetch(`${base}${FEED}`)).text()).toBe("not-found");
    expect(counts).toEqual({ carriers: 1, inFlight: 1, direct: 1 });
    expect(reload).not.toHaveBeenCalled();
    page.close();
    await vi.waitFor(() => expect(counts.inFlight).toBe(0));
    await vi.waitFor(() =>
      expect(inners.every((inner) => inner.aborted && inner.cancelled)).toBe(true),
    );
  });
});

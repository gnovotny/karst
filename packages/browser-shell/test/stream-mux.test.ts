import { afterEach, describe, expect, it, vi } from "vitest";

import { TAB_ID_STORAGE_KEY } from "@karst/chat/tab-storage";

import {
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_PATHS_V1,
  PROJECT_BROWSER_TAB_HEADER,
} from "../src/project-browser-protocol";
import { createProjectBrowserTransport } from "../src/project-browser-transport";
import { createStreamMux, type StreamMux } from "../src/stream-mux";
import {
  STREAM_MUX_CONTROL_MAX_BYTES,
  STREAM_MUX_CONTROL_PATH,
  STREAM_MUX_PATH,
  type StreamMuxClientFrame,
} from "../src/stream-mux-protocol";

const ORIGIN = "http://127.0.0.1:4100";
const MUX_A = "a".repeat(32);
const MUX_B = "b".repeat(32);
const FEED = "/__karst/project/events";
const REFRESH = "/_server/query-refresh";
const ENDED = "stream mux ended";

interface Carrier {
  readonly init: RequestInit;
  answer(response: Response): void;
  /** Answers 200 and sends `hello`. */
  accept(mux?: string): void;
  push(frame: unknown): void;
  text(text: string): void;
  end(): void;
}

interface Control {
  readonly mux: string;
  readonly frames: readonly StreamMuxClientFrame[];
  readonly init: RequestInit;
  answer(status: number): void;
}

const encoder = new TextEncoder();
let mux: StreamMux | undefined;
afterEach(() => mux?.close());

/** A mux over a scripted carrier: each carrier GET and control POST waits for the test to answer. */
function harness(timing: { idleMs?: number; controlTimeoutMs?: number; tabId?: string } = {}) {
  const carriers: Carrier[] = [];
  const controls: Control[] = [];
  const reload = vi.fn();
  const fetch = (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const path = (input as URL).pathname;
    if (path === STREAM_MUX_CONTROL_PATH) {
      const batch = JSON.parse(init.body as string) as Control;
      return new Promise((resolve) =>
        controls.push({
          ...batch,
          init,
          answer: (status) => resolve(new Response(null, { status })),
        }),
      );
    }
    expect(path).toBe(STREAM_MUX_PATH);
    return new Promise((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      let body!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          body = controller;
        },
      });
      const text = (value: string) => body.enqueue(encoder.encode(value));
      const push = (frame: unknown) => text(`data: ${JSON.stringify(frame)}\n\n`);
      carriers.push({
        init,
        answer: resolve,
        accept(id = MUX_A) {
          resolve(new Response(stream, { headers: { "content-type": "text/event-stream" } }));
          push({ t: "hello", v: 1, mux: id });
        },
        push,
        text,
        end: () => body.close(),
      });
    });
  };
  const instance = createStreamMux({
    fetch,
    origin: ORIGIN,
    clientId: "client-1",
    ...(timing.tabId === undefined ? {} : { tabId: timing.tabId }),
    reload,
    idleMs: timing.idleMs ?? 10_000,
    controlTimeoutMs: timing.controlTimeoutMs ?? 10_000,
    backoffInitialMs: 1,
    backoffMaxMs: 1,
  });
  mux = instance;
  const open = (path: string | URL = FEED, init: RequestInit = {}) => instance.fetch(path, init);
  return { carriers, controls, reload, open };
}

const until = (check: () => void) => vi.waitFor(check, { interval: 1 });

/** `promise`, marked handled: a stream left pending is rejected by the teardown's `close`. */
function quiet<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}

/** A harness whose carrier (`MUX_A`) is accepted, with a control POST opening `first` in flight. */
async function connected(timing?: Parameters<typeof harness>[0], init?: RequestInit) {
  const h = harness(timing);
  const first = quiet(h.open(FEED, init));
  await until(() => expect(h.carriers).toHaveLength(1));
  const carrier = h.carriers[0]!;
  carrier.accept();
  await until(() => expect(h.controls).toHaveLength(1));
  return { ...h, carrier, first };
}

async function bytesOf(response: Response): Promise<Uint8Array> {
  return new Uint8Array(await response.arrayBuffer());
}

describe("stream mux client", () => {
  it("opens streams on one carrier and delivers their bytes exactly", async () => {
    const h = harness();
    const feed = h.open(new URL(FEED, ORIGIN), {
      headers: { accept: "text/event-stream", "last-event-id": "e-1", connection: "keep-alive" },
    });
    const refresh = h.open(REFRESH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"q":1}',
    });
    await until(() => expect(h.carriers).toHaveLength(1));
    const carrier = h.carriers[0]!;
    expect(carrier.init.cache).toBe("no-store");
    expect(new Headers(carrier.init.headers).get(PROJECT_BROWSER_CLIENT_HEADER)).toBe("client-1");
    expect(h.controls).toHaveLength(0);

    carrier.accept();
    await until(() => expect(h.controls).toHaveLength(1));
    const control = h.controls[0]!;
    expect(control.mux).toBe(MUX_A);
    expect(new Headers(control.init.headers).get(PROJECT_BROWSER_CLIENT_HEADER)).toBe("client-1");
    expect(control.frames).toEqual([
      {
        t: "open",
        s: 1,
        method: "GET",
        path: FEED,
        headers: [
          ["accept", "text/event-stream"],
          ["last-event-id", "e-1"],
        ],
      },
      {
        t: "open",
        s: 2,
        method: "POST",
        path: REFRESH,
        headers: [["content-type", "application/json"]],
        body: '{"q":1}',
      },
    ]);
    control.answer(204);

    carrier.push({
      t: "open",
      s: 1,
      status: 200,
      headers: [["content-type", "text/event-stream"]],
    });
    carrier.push({ t: "open", s: 2, status: 200, headers: [] });
    carrier.push({ t: "data", s: 1, d: "data: é" });
    carrier.text(":\n\n");
    carrier.push({ t: "data", s: 2, d: '{"a":' });
    carrier.push({ t: "data", s: 1, d: "😀\n\n" });
    carrier.push({ t: "data", s: 2, d: "1}\n" });
    carrier.push({ t: "close", s: 1 });
    carrier.push({ t: "close", s: 2 });
    const [feedAnswer, refreshAnswer] = await Promise.all([feed, refresh]);
    expect(feedAnswer.status).toBe(200);
    expect(feedAnswer.headers.get("content-type")).toBe("text/event-stream");
    expect(await bytesOf(feedAnswer)).toEqual(encoder.encode("data: é😀\n\n"));
    expect(await bytesOf(refreshAnswer)).toEqual(encoder.encode('{"a":1}\n'));
  });

  it("sends close for an abort or a cancelled body, batching frames queued during a POST", async () => {
    const owner = new AbortController();
    const h = await connected(undefined, { signal: owner.signal });
    owner.abort(new Error("owner aborted"));
    await expect(h.first).rejects.toThrow("owner aborted");
    const second = new AbortController();
    const headed = h.open(FEED, { signal: second.signal });
    const cancelled = h.open(FEED);
    expect(h.controls).toHaveLength(1);
    h.controls[0]!.answer(204);
    await until(() => expect(h.controls).toHaveLength(2));
    expect(h.controls[1]!.frames.map((frame) => [frame.t, frame.s])).toEqual([
      ["close", 1],
      ["open", 2],
      ["open", 3],
    ]);
    h.controls[1]!.answer(204);

    // A frame for a stream the page closed is dropped.
    h.carrier.push({ t: "data", s: 1, d: "late" });
    h.carrier.push({ t: "open", s: 2, status: 200, headers: [] });
    h.carrier.push({ t: "open", s: 3, status: 200, headers: [] });
    const reader = (await headed).body!.getReader();
    second.abort(new Error("owner left"));
    await expect(reader.read()).rejects.toThrow("owner left");
    await (await cancelled).body!.cancel();
    expect(h.controls[2]!.frames).toEqual([{ t: "close", s: 2 }]);
    h.controls[2]!.answer(204);
    await until(() => expect(h.controls).toHaveLength(4));
    expect(h.controls[3]!.frames).toEqual([{ t: "close", s: 3 }]);
  });

  it("rejects a fetch closed by a lone close with its code and keeps the carrier", async () => {
    const h = await connected();
    h.controls[0]!.answer(204);
    h.carrier.push({ t: "close", s: 1, error: "mux-path-refused" });
    await expect(h.first).rejects.toThrow(TypeError);
    await expect(h.first).rejects.toMatchObject({ code: "mux-path-refused" });
    void quiet(h.open(FEED));
    await until(() => expect(h.controls).toHaveLength(2));
    expect(h.carriers).toHaveLength(1);
  });

  it("refuses another route, a foreign origin or a non-string body without a carrier", async () => {
    const h = harness();
    await expect(h.open("/__karst/project/snapshot")).rejects.toThrow(TypeError);
    await expect(h.open(`${FEED}?x=1`)).rejects.toThrow(TypeError);
    await expect(h.open(`http://other.test${FEED}`)).rejects.toThrow(TypeError);
    await expect(h.open(FEED, { body: "x" })).rejects.toThrow(TypeError);
    await expect(h.open(REFRESH, { method: "POST", body: new Blob(["x"]) })).rejects.toThrow(
      TypeError,
    );
    expect(h.carriers).toHaveLength(0);
  });

  it.each([
    ["data before its open", (c: Carrier) => c.push({ t: "data", s: 2, d: "x" })],
    ["a frame above the last opened id", (c: Carrier) => c.push({ t: "data", s: 9, d: "x" })],
    ["a malformed frame", (c: Carrier) => c.text("data: {}\n\n")],
    ["a non-data field", (c: Carrier) => c.text("event: x\n\n")],
    ["the carrier body ending", (c: Carrier) => c.end()],
  ])("ends the carrier on %s, failing every stream", async (_, trigger) => {
    const h = await connected();
    const pending = quiet(h.open(FEED));
    h.controls[0]!.answer(204);
    h.carrier.push({ t: "open", s: 1, status: 200, headers: [] });
    const reader = (await h.first).body!.getReader();

    trigger(h.carrier);
    await expect(reader.read()).rejects.toThrow(ENDED);
    await expect(pending).rejects.toThrow(ENDED);
    expect(h.carrier.init.signal?.aborted).toBe(true);
    void quiet(h.open(FEED));
    await until(() => expect(h.carriers).toHaveLength(2));
  });

  it("ends a silent carrier", async () => {
    const h = await connected({ idleMs: 50 });
    await expect(h.first).rejects.toThrow(ENDED);
    expect(h.carrier.init.signal?.aborted).toBe(true);
  });

  it.each([
    ["a 409", (c: Control) => c.answer(409)],
    ["a 500", (c: Control) => c.answer(500)],
    ["no answer", () => undefined],
  ])("ends the carrier on a control request with %s", async (_, answer) => {
    const h = await connected({ controlTimeoutMs: 50 });
    answer(h.controls[0]!);
    await expect(h.first).rejects.toThrow(ENDED);
    expect(h.carrier.init.signal?.aborted).toBe(true);
  });

  it("ignores a late 409 answered for an older session", async () => {
    const h = await connected();
    h.carrier.end();
    await expect(h.first).rejects.toThrow(ENDED);
    const next = h.open(FEED);
    await until(() => expect(h.carriers).toHaveLength(2));
    h.carriers[1]!.accept(MUX_B);
    await until(() => expect(h.controls).toHaveLength(2));
    expect(h.controls[1]!.mux).toBe(MUX_B);
    h.controls[0]!.answer(409);
    h.controls[1]!.answer(204);
    h.carriers[1]!.push({ t: "open", s: 1, status: 200, headers: [] });
    expect((await next).status).toBe(200);
    expect(h.carriers[1]!.init.signal?.aborted).toBe(false);
  });

  it("fails an oversize open alone", async () => {
    const h = await connected();
    const body = "x".repeat(STREAM_MUX_CONTROL_MAX_BYTES);
    await expect(h.open(REFRESH, { method: "POST", body })).rejects.toMatchObject({
      code: "mux-open-oversize",
    });
    h.controls[0]!.answer(204);
    void quiet(h.open(FEED));
    await until(() => expect(h.controls).toHaveLength(2));
    expect(h.controls[1]!.frames).toEqual([expect.objectContaining({ t: "open", path: FEED })]);
    expect(h.carrier.init.signal?.aborted).toBe(false);
  });

  it("fails an open the gateway's codec would refuse alone, before any carrier", async () => {
    const h = harness();
    await expect(
      h.open(FEED, { headers: { "x-karst-conversation-cursors": "x".repeat(9000) } }),
    ).rejects.toMatchObject({ code: "mux-open-invalid" });
    await expect(
      h.open(REFRESH, { method: "POST", body: "x".repeat(STREAM_MUX_CONTROL_MAX_BYTES) }),
    ).rejects.toMatchObject({ code: "mux-open-oversize" });
    expect(h.carriers).toHaveLength(0);
  });

  it("hands a non-200 carrier answer to every waiting fetch", async () => {
    const h = harness();
    const waiting = [h.open(FEED), h.open(REFRESH, { method: "POST", body: "{}" })];
    await until(() => expect(h.carriers).toHaveLength(1));
    h.carriers[0]!.answer(
      new Response('{"code":"project-client-refused"}', {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );
    for (const answer of await Promise.all(waiting)) {
      expect(answer.status).toBe(403);
      expect(answer.headers.get("content-type")).toBe("application/json");
      expect(await answer.json()).toEqual({ code: "project-client-refused" });
    }
    expect(h.controls).toHaveLength(0);
    void quiet(h.open(FEED));
    await until(() => expect(h.carriers).toHaveLength(2));
  });

  it.each([
    ["does not decode", "data: {\n\n"],
    ["names another version", `data: {"t":"hello","v":2,"mux":"${MUX_A}"}\n\n`],
    ["is not a hello", 'data: {"t":"close","s":1}\n\n'],
  ])("reloads when the first frame %s", async (_, first) => {
    const h = harness();
    const pending = quiet(h.open(FEED));
    await until(() => expect(h.carriers).toHaveLength(1));
    h.carriers[0]!.answer(
      new Response(new ReadableStream({ start: (c) => c.enqueue(encoder.encode(first)) })),
    );
    await expect(pending).rejects.toThrow(ENDED);
    expect(h.reload).toHaveBeenCalledTimes(1);
    expect(h.controls).toHaveLength(0);
  });
});

describe("the document's tab id on its carrier", () => {
  const tabOf = (init: RequestInit): string | null =>
    new Headers(init.headers).get(PROJECT_BROWSER_TAB_HEADER);

  it("names the tab on every carrier request and on no control request", async () => {
    const h = await connected({ tabId: "tab-1" });
    expect(tabOf(h.carrier.init)).toBe("tab-1");
    expect(tabOf(h.controls[0]!.init)).toBeNull();
    // The same document reopens its carrier after it ended: the same tab again.
    h.carrier.end();
    await expect(h.first).rejects.toThrow(ENDED);
    void quiet(h.open(FEED));
    await until(() => expect(h.carriers).toHaveLength(2));
    expect(tabOf(h.carriers[1]!.init)).toBe("tab-1");
  });

  it("sends no tab header without a tab id", async () => {
    const h = await connected();
    expect(new Headers(h.carrier.init.headers).has(PROJECT_BROWSER_TAB_HEADER)).toBe(false);
  });

  /** The tab header of the carrier a document transport opens over `storage` (undefined: blocked). */
  async function documentCarrierTab(
    storage: Map<string, string> | undefined,
    opener?: Map<string, string>,
  ): Promise<string | null> {
    const page = globalThis as Record<symbol, unknown>;
    // Tab storage decides once per page whether the tab was copied from its opener.
    delete page[Symbol.for("karst.tab-storage.v2")];
    const storageOf = (values: Map<string, string>) => ({
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    });
    if (storage === undefined) {
      vi.stubGlobal("sessionStorage", {
        getItem: () => {
          throw new DOMException("blocked", "SecurityError");
        },
      });
    } else vi.stubGlobal("sessionStorage", storageOf(storage));
    if (opener !== undefined)
      vi.stubGlobal("window", { opener: { sessionStorage: storageOf(opener) } });
    try {
      const carriers: RequestInit[] = [];
      const transport = createProjectBrowserTransport({
        bootstrap: {
          revision: 2,
          browserOrigin: ORIGIN,
          browserClientId: `pbc1_${"a".repeat(32)}`,
          paths: PROJECT_BROWSER_PATHS_V1,
          bounds: {
            sseMaxEventBytes: 32_768,
            sseMaxFieldBytes: 32_768,
            immutableCacheEntries: 2,
            immutableCacheBytes: 1_024,
            immutableAssetBytes: 512,
          },
        },
        fetch: (async (input: URL, init: RequestInit = {}) => {
          if (input.pathname === STREAM_MUX_PATH) carriers.push(init);
          throw new TypeError("offline");
        }) as unknown as typeof fetch,
      });
      await expect(transport.streamFetch!(FEED, {})).rejects.toThrow(ENDED);
      expect(carriers).toHaveLength(1);
      return tabOf(carriers[0]!);
    } finally {
      vi.unstubAllGlobals();
      delete page[Symbol.for("karst.tab-storage.v2")];
    }
  }

  it("a document's transport reads it through tab storage: created at first use, kept by a reload, fresh in a tab copied from its opener, absent when storage is blocked", async () => {
    const storage = new Map<string, string>();
    const created = await documentCarrierTab(storage);
    expect(created).toMatch(/^[\x21-\x7e]{1,128}$/u);
    expect(storage.get(TAB_ID_STORAGE_KEY)).toBe(created);
    // The next document of the tab (a reload) finds the same id.
    expect(await documentCarrierTab(storage)).toBe(created);
    // `window.open` copied the opener's storage: this tab is another tab and gets its own id.
    const copied = new Map(storage);
    const own = await documentCarrierTab(copied, storage);
    expect(own).not.toBeNull();
    expect(own).not.toBe(created);
    expect(copied.get(TAB_ID_STORAGE_KEY)).toBe(own);
    expect(await documentCarrierTab(undefined)).toBeNull();
    // A stored value that is no header value is not sent.
    expect(await documentCarrierTab(new Map([[TAB_ID_STORAGE_KEY, "tab\nid"]]))).toBeNull();
  });
});

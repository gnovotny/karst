// karstbox's photo search route (`src/photo-route.ts`) with a fake Unsplash and a Durable Object stand-in,
// and the service process's client (`src/runtime/photos.ts`) against that route. The fake upstream
// answers; nothing here reaches Unsplash.
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PHOTO_CALLS_PER_HOUR,
  PHOTO_CALLS_PER_VISITOR,
  PhotoCallLimit,
  photoRoute,
  type PhotoRouteEnv,
} from "../src/photo-route";
import { hostNetworkFacts, PHOTO_SEARCH_ENV } from "../src/runtime/network";
import { pagePhotoService } from "../src/runtime/photos";
import { routeSiteRequest } from "../src/site-worker";

const ORIGIN = "https://karstbox.example";
const KEY = "test-access-key-never-shown";
const DOWNLOAD = "https://api.unsplash.com/photos/p1/download?ixid=abc";

const ROW = {
  id: "p1",
  width: 4000,
  height: 3000,
  alt_description: "a red door",
  description: null,
  user: { name: "Ada", links: { html: "https://unsplash.com/@ada" } },
  urls: { regular: "https://images.unsplash.com/photo-1?ixid=abc&w=1080" },
  links: { download_location: DOWNLOAD },
};
const FOUND = {
  id: "p1",
  width: 4000,
  height: 3000,
  description: "a red door",
  photographer: "Ada",
  photographerUrl: "https://unsplash.com/@ada",
  url: "https://images.unsplash.com/photo-1?ixid=abc&w=1080",
  download: DOWNLOAD,
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** One site: its route, its call counter and what reached the fake Unsplash. */
function site(
  unsplash: (request: Request) => Response | Promise<Response> = () =>
    Response.json({ results: [ROW] }),
  counter?: { fetch(request: Request): Promise<Response> },
) {
  const rows = new Map<string, unknown>();
  const limit = new PhotoCallLimit({
    storage: {
      kv: { get: (name) => rows.get(name), put: (name, value) => void rows.set(name, value) },
    },
  });
  const names: string[] = [];
  const env: PhotoRouteEnv = {
    UNSPLASH_ACCESS_KEY: KEY,
    PHOTO_CALLS: { idFromName: (name) => names.push(name), get: () => counter ?? limit },
  };
  const upstream = vi.fn(async (request: Request) => unsplash(request));
  return { names, rows, upstream, route: photoRoute(env, upstream)! };
}

function post(
  operation: string,
  body: unknown,
  { origin = ORIGIN, visitor = "192.0.2.1", method = "POST" } = {},
): Request {
  return new Request(`${ORIGIN}/host/photos/${operation}`, {
    method,
    headers: { ...(origin === "" ? {} : { origin }), "cf-connecting-ip": visitor },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
}
const search = (init?: Parameters<typeof post>[2]) =>
  post("search", { query: "red door", count: 3 }, init);

async function outcome(response: Response): Promise<[number, unknown]> {
  const text = await response.text();
  expect(text).not.toContain(KEY);
  expect(JSON.stringify([...response.headers])).not.toContain(KEY);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return [response.status, text === "" ? undefined : JSON.parse(text)];
}

describe("the photo route", () => {
  it("searches with the key in the Authorization header only, and follows no redirect", async () => {
    const { route, upstream } = site();
    expect(await outcome(await route(search()))).toEqual([200, { photos: [FOUND] }]);
    const sent = upstream.mock.calls[0]![0];
    expect(sent.url).toBe("https://api.unsplash.com/search/photos?query=red+door&per_page=3");
    expect(sent.headers.get("authorization")).toBe(`Client-ID ${KEY}`);
    expect([sent.redirect, sent.cache]).toEqual(["manual", "no-store"]);
  });

  it("calls exactly the photo's download_location", async () => {
    const { route, upstream } = site(() => Response.json({ url: "ignored" }));
    expect(await outcome(await route(post("download", { download: DOWNLOAD })))).toEqual([
      200,
      { tracked: true },
    ]);
    expect(upstream.mock.calls.map(([request]) => request.url)).toEqual([DOWNLOAD]);
  });

  it("answers the availability question without an Unsplash call or a counted one", async () => {
    const { route, upstream, rows } = site();
    expect(await outcome(await route(post("", {})))).toEqual([204, undefined]);
    expect(upstream).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
  });

  it("is a 404 of the site without the secret", async () => {
    for (const env of [{}, { UNSPLASH_ACCESS_KEY: "" }]) {
      const photos = photoRoute(env);
      expect(photos).toBeUndefined();
      const assets = { fetch: vi.fn(async () => new Response("asset")) };
      for (const request of [post("", {}), search()])
        expect((await routeSiteRequest(request, { assets, photos, row: {} })).status).toBe(404);
      expect(assets.fetch).not.toHaveBeenCalled();
    }
    const { route } = site();
    const served = await routeSiteRequest(search(), {
      assets: { fetch: async () => new Response("asset") },
      photos: route,
      row: {},
    });
    expect(served.status).toBe(200);
  });

  it("refuses a foreign or missing origin, another method, an unknown operation and malformed input before any call", async () => {
    const { route, upstream, rows } = site();
    const refusals: [Request, number, string][] = [
      [search({ origin: "https://elsewhere.example" }), 403, "origin"],
      [search({ origin: "null" }), 403, "origin"],
      [search({ origin: "" }), 403, "origin"],
      [search({ method: "GET" }), 405, "method"],
      [post("photos/random", {}), 404, "operation"],
      [post("search", { query: " ", count: 3 }), 400, "request"],
      [post("search", { query: "x".repeat(201), count: 3 }), 400, "request"],
      [post("search", { query: "door", count: 11 }), 400, "request"],
      [post("search", { query: "door", count: 3, page: 2 }), 400, "request"],
      [post("search", "x".repeat(5000)), 400, "request"],
      ...[
        "https://elsewhere.example/photos/p1/download",
        "https://api.unsplash.com.elsewhere.example/photos/p1/download",
        "https://user@api.unsplash.com/photos/p1/download",
        "http://api.unsplash.com/photos/p1/download",
        "https://api.unsplash.com/photos/p1/download/../../../me",
        "https://api.unsplash.com/photos/p1/download?ixid=a&client_id=b",
        "https://api.unsplash.com/me",
      ].map(
        (download) => [post("download", { download }), 400, "request"] as [Request, number, string],
      ),
    ];
    for (const [request, status, refused] of refusals)
      expect(await outcome(await route(request)), request.url).toEqual([status, { refused }]);
    expect(upstream).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
  });

  it("refuses the 51st call in a rolling hour without calling Unsplash, and admits again as calls age out", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
    // A remaining count Unsplash reports is not read: it was seen rising within an hour.
    const { route, upstream, names } = site(() =>
      Response.json({ results: [] }, { headers: { "x-ratelimit-remaining": "49" } }),
    );
    for (let call = 0; call < PHOTO_CALLS_PER_HOUR; call += 1) {
      vi.setSystemTime(1_000_000 + call * 60_000);
      expect((await route(search({ visitor: `192.0.2.${call % 5}` }))).status).toBe(200);
    }
    expect(PHOTO_CALLS_PER_HOUR).toBe(50);
    const other = { visitor: "198.51.100.7" };
    expect(await outcome(await route(search(other)))).toEqual([429, { refused: "hourly-limit" }]);
    const download = post("download", { download: DOWNLOAD }, other);
    expect(await outcome(await route(download))).toEqual([429, { refused: "hourly-limit" }]);
    expect(upstream).toHaveBeenCalledTimes(50);
    // The first call ages out 60 minutes after it was made, which frees one slot.
    vi.setSystemTime(1_000_000 + 3_600_000 - 1);
    expect((await route(search(other))).status).toBe(429);
    vi.setSystemTime(1_000_000 + 3_600_000);
    expect((await route(search(other))).status).toBe(200);
    expect((await route(search(other))).status).toBe(429);
    expect(new Set(names)).toEqual(new Set(["unsplash"]));
  });

  it("admits no more than the cap from concurrent calls", async () => {
    const { route, upstream } = site();
    const answers = await Promise.all(
      Array.from({ length: 60 }, (_, call) => route(search({ visitor: `192.0.2.${call}` }))),
    );
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(50);
    expect(upstream).toHaveBeenCalledTimes(50);
  });

  it("refuses one visitor's calls past its share, stores no address, and still serves another", async () => {
    const { route, upstream, rows } = site();
    for (let call = 0; call < PHOTO_CALLS_PER_VISITOR; call += 1)
      expect((await route(search())).status).toBe(200);
    expect(await outcome(await route(search()))).toEqual([429, { refused: "visitor-limit" }]);
    expect(upstream).toHaveBeenCalledTimes(PHOTO_CALLS_PER_VISITOR);
    expect((await route(search({ visitor: "198.51.100.7" }))).status).toBe(200);
    expect(JSON.stringify([...rows])).not.toMatch(/192\.0\.2\.1|198\.51/u);
  });

  it("sends nothing to Unsplash when the counter fails or answers something else", async () => {
    const counters = [
      () => Promise.reject(new Error(`storage failed ${KEY}`)),
      async () => new Response("admitted", { status: 500 }),
      async () => new Response("maybe"),
    ];
    for (const fetch of counters) {
      const { route, upstream } = site(undefined, { fetch });
      expect(await outcome(await route(search()))).toEqual([
        503,
        { refused: "counter-unavailable" },
      ]);
      expect(upstream).not.toHaveBeenCalled();
    }
    const unbound = photoRoute({ UNSPLASH_ACCESS_KEY: KEY }, async () => {
      throw new Error("called");
    })!;
    expect((await unbound(search())).status).toBe(503);
    // A storage failure rejects the object's request instead of admitting it.
    const failing = new PhotoCallLimit({
      storage: {
        kv: {
          get: () => undefined,
          put: () => {
            throw new Error("disk");
          },
        },
      },
    });
    await expect(
      failing.fetch(new Request("https://photo-calls/", { method: "POST", body: "v" })),
    ).rejects.toThrow("disk");
  });

  it("answers an Unsplash refusal as its closed reason, with no upstream text, key or log", async () => {
    const logs = (["log", "warn", "error", "info", "debug"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    );
    const body = `Rate Limit Exceeded for ${KEY}`;
    const cases: [() => Response | Promise<Response>, number, string][] = [
      [() => new Response(body, { status: 403 }), 429, "provider-limit"],
      [() => new Response(body, { status: 429 }), 429, "provider-limit"],
      [() => new Response(`OAuth error ${KEY}`, { status: 401 }), 502, "key-rejected"],
      [() => new Response(`Forbidden ${KEY}`, { status: 403 }), 502, "key-rejected"],
      [() => new Response(KEY, { status: 500 }), 502, "unavailable"],
      [
        () =>
          new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } }),
        502,
        "unavailable",
      ],
      [() => new Response("not json"), 502, "unavailable"],
      [() => Promise.reject(new Error(`connect ${KEY}`)), 502, "unavailable"],
    ];
    for (const [unsplash, status, refused] of cases) {
      const { route } = site(unsplash);
      expect(await outcome(await route(search()))).toEqual([status, { refused }]);
    }
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it("drops a result it cannot show and credit", async () => {
    const { route } = site(() =>
      Response.json({
        results: [
          { ...ROW, urls: { regular: "https://elsewhere.example/x.jpg" } },
          { ...ROW, links: { download_location: "https://elsewhere.example/" } },
          { ...ROW, user: { name: "Ada", links: { html: "javascript:alert(1)" } } },
          null,
          ROW,
        ],
      }),
    );
    expect(await outcome(await route(search()))).toEqual([200, { photos: [FOUND] }]);
  });

  it("answers unavailable when Unsplash found photos and none can be shown, and an empty search as empty", async () => {
    const unusable = { ...ROW, links: {} };
    const { route } = site(() => Response.json({ results: [unusable, null] }));
    expect(await outcome(await route(search()))).toEqual([502, { refused: "unavailable" }]);
    const none = site(() => Response.json({ results: [] }));
    expect(await outcome(await none.route(search()))).toEqual([200, { photos: [] }]);
  });

  it("reads no body whose content-length is past the limit, and stops reading one without the header", async () => {
    const { route, upstream, rows } = site();
    let pulled = 0;
    const endless = (headers: Record<string, string>) =>
      new Request(`${ORIGIN}/host/photos/search`, {
        method: "POST",
        headers: { origin: ORIGIN, ...headers },
        body: new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              pulled += 1;
              // Ends at last, so a route that reads it all fails the count instead of hanging.
              if (pulled > 100) controller.close();
              else controller.enqueue(new Uint8Array(1024).fill(0x20));
            },
          },
          { highWaterMark: 0 },
        ),
        duplex: "half",
      } as RequestInit);
    expect(await outcome(await route(endless({ "content-length": "4097" })))).toEqual([
      400,
      { refused: "request" },
    ]);
    expect(pulled).toBe(0);
    expect(await outcome(await route(endless({})))).toEqual([400, { refused: "request" }]);
    expect(pulled).toBe(5);
    expect(upstream).not.toHaveBeenCalled();
    expect(rows.size).toBe(0);
  });
});

describe("the service process's photo search", () => {
  it("is a host network fact only when the page found the route", () => {
    expect(hostNetworkFacts({})).not.toHaveProperty("photos");
    expect(hostNetworkFacts({ [PHOTO_SEARCH_ENV]: "off" })).not.toHaveProperty("photos");
    expect(hostNetworkFacts({ [PHOTO_SEARCH_ENV]: "on" }).photos).toBeDefined();
  });

  /** The client over a broker whose page posts to `route`. */
  function client(route: (request: Request) => Promise<Response>) {
    return pagePhotoService(
      () =>
        ({
          request: async (
            _op: "photos",
            { operation, body }: { operation: string; body: string },
          ) => {
            const response = await route(
              new Request(`${ORIGIN}/host/photos/${operation}`, {
                method: "POST",
                headers: { origin: ORIGIN },
                body,
              }),
            );
            return { status: response.status, body: await response.text() };
          },
        }) as never,
    );
  }

  it("searches and tracks through the route, and passes its refusals on", async () => {
    const photos = client(site().route);
    expect(await photos.search({ query: "door", count: 2 })).toEqual({ photos: [FOUND] });
    expect(await photos.track(DOWNLOAD)).toEqual({ tracked: true });
    const limited = client(site(() => new Response("", { status: 429 })).route);
    expect(await limited.search({ query: "door", count: 2 })).toEqual({
      refused: "provider-limit",
    });
    expect(await limited.track(DOWNLOAD)).toEqual({ refused: "provider-limit" });
  });

  it("answers unavailable when the page or the route fails, and rejects only with the caller's abort", async () => {
    for (const route of [
      () => Promise.reject(new Error("offline")),
      async () => new Response("<html>", { status: 404 }),
      async () => Response.json({ refused: "something-else" }, { status: 500 }),
      async () => Response.json({}),
      async () => Response.json(null),
    ])
      expect(await client(route).track(DOWNLOAD)).toEqual({ refused: "unavailable" });
    const controller = new AbortController();
    const pending = client(() => new Promise(() => {})).track(DOWNLOAD, controller.signal);
    controller.abort(new Error("stopped"));
    await expect(pending).rejects.toThrow("stopped");
  });
});

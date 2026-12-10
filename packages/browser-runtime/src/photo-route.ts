// karstbox's photo search route (`POST /host/photos/*`, `BROWSER_PHOTO_ROOT`): Unsplash calls for the
// agent's photo tools, with the site's one key. `deploy/karstbox/worker/worker.js` serves it. It runs
// in a Worker: no Node APIs.
//
// Problem: the key must not reach a tab, and every visitor shares its hourly limit.
// Solution: the Worker holds the key as a secret and answers fixed operations only:
//   POST /host/photos/          204: this site has photo search (no Unsplash call)
//   POST /host/photos/search    {query, count} → {photos}
//   POST /host/photos/download  {download}     → {tracked: true}
// `PhotoCallLimit`, one Durable Object, admits each Unsplash call before it is sent. Every refusal is
// `{refused}`: `method` 405, `origin` 403 (an `Origin` other than its own, which a script outside a
// browser can forge), `operation` 404, `request` 400, or a `PhotoRefusalReason`. No response or log
// carries the key, an upstream body or an error text.
import { BROWSER_PHOTO_ROOT } from "@karst/os/browser-layout";
import {
  ownPhotoDownload,
  ownPhotoSearchRequest,
  unsplashPhotoService,
  type PhotoRefusalReason,
} from "@karst/os/photo-search";

/** Unsplash's demo limit, as the most calls in any rolling 60 minutes `[HUMAN]` 2026-12-03. */
export const PHOTO_CALLS_PER_HOUR = 50;
/** One visitor address's share of them: about four builds. */
export const PHOTO_CALLS_PER_VISITOR = 20;
const WINDOW_MS = 60 * 60 * 1000;
/** Longer than any valid request: a query of `PHOTO_SEARCH_MAX_QUERY`, or one download URL. */
const MAX_BODY = 4096;

export interface PhotoRouteEnv {
  /** The Worker secret. Without it the site has no photo search. */
  readonly UNSPLASH_ACCESS_KEY?: string;
  /** The `PhotoCallLimit` namespace (`wrangler.jsonc`). */
  readonly PHOTO_CALLS?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
}

const STATUS: Readonly<Record<PhotoRefusalReason, number>> = {
  "hourly-limit": 429,
  "visitor-limit": 429,
  "provider-limit": 429,
  "counter-unavailable": 503,
  "key-rejected": 502,
  unavailable: 502,
};

function answer(status: number, body: unknown): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
const refuse = (reason: PhotoRefusalReason) => answer(STATUS[reason], { refused: reason });

/**
 * The route for this Worker's `env`, or undefined without the secret: the site then answers 404.
 * `upstream` is the `fetch` that reaches Unsplash (tests inject one).
 */
export function photoRoute(
  env: PhotoRouteEnv,
  upstream?: (request: Request) => Promise<Response>,
): ((request: Request) => Promise<Response>) | undefined {
  const key = env.UNSPLASH_ACCESS_KEY;
  if (key === undefined || key === "") return undefined;
  const photos = unsplashPhotoService(key, upstream);
  return async (request) => {
    const url = new URL(request.url);
    if (request.method !== "POST") return answer(405, { refused: "method" });
    if (request.headers.get("origin") !== url.origin) return answer(403, { refused: "origin" });
    const operation = url.pathname.slice(BROWSER_PHOTO_ROOT.length);
    if (operation === "")
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    if (operation !== "search" && operation !== "download")
      return answer(404, { refused: "operation" });
    const body = await jsonBody(request);
    if (operation === "search") {
      const search = ownPhotoSearchRequest(body);
      if (search === undefined) return answer(400, { refused: "request" });
      const refused = await admitCall(env, key, request);
      if (refused !== undefined) return refuse(refused);
      const found = await photos.search(search, request.signal);
      return "refused" in found ? refuse(found.refused) : answer(200, found);
    }
    const download = ownPhotoDownload(body);
    if (download === undefined) return answer(400, { refused: "request" });
    const refused = await admitCall(env, key, request);
    if (refused !== undefined) return refuse(refused);
    const tracked = await photos.track(download, request.signal);
    return "refused" in tracked ? refuse(tracked.refused) : answer(200, tracked);
  };
}

/** The body's JSON, or undefined when it is none or longer than `MAX_BODY`, which is not read further. */
async function jsonBody(request: Request): Promise<unknown> {
  if (request.body === null || Number(request.headers.get("content-length") ?? 0) > MAX_BODY)
    return undefined;
  try {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      length += value.byteLength;
      if (length > MAX_BODY) {
        void reader.cancel().catch(() => {});
        return undefined;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return undefined;
  }
}

/** Counts one Unsplash call, or says why it may not be sent. A counter that does not answer refuses. */
async function admitCall(
  env: PhotoRouteEnv,
  key: string,
  request: Request,
): Promise<PhotoRefusalReason | undefined> {
  try {
    const calls = env.PHOTO_CALLS!;
    const counter = calls.get(calls.idFromName("unsplash"));
    const visitor = await visitorId(key, request.headers.get("cf-connecting-ip") ?? "");
    const counted = await counter.fetch(
      new Request("https://photo-calls/", { method: "POST", body: visitor }),
    );
    const verdict = counted.ok ? await counted.text() : "";
    if (verdict === "admitted") return undefined;
    return verdict === "hourly-limit" || verdict === "visitor-limit"
      ? verdict
      : "counter-unavailable";
  } catch {
    return "counter-unavailable";
  }
}

/** A visitor's address as a keyed digest: the counter stores no address. */
async function visitorId(key: string, address: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${key}\n${address}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.subarray(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The synchronous key-value storage of a SQLite-backed Durable Object. */
export interface PhotoCallStorage {
  get(name: string): unknown;
  put(name: string, value: unknown): void;
}

/**
 * The Durable Object that counts the site's Unsplash calls, sent or not answered. A request's body
 * names a visitor; the answer is `admitted`, which counts one call, or the limit that refuses it,
 * which counts none. The read and the write have no `await` between them, so concurrent requests
 * cannot pass one slot twice, and a storage failure rejects the request.
 */
export class PhotoCallLimit {
  readonly #storage: PhotoCallStorage;
  constructor(state: { readonly storage: { readonly kv: PhotoCallStorage } }) {
    this.#storage = state.storage.kv;
  }

  async fetch(request: Request): Promise<Response> {
    const visitor = await request.text();
    const now = Date.now();
    const stored = (this.#storage.get("calls") ?? []) as readonly (readonly [number, string])[];
    const calls = stored.filter(([at]) => at > now - WINDOW_MS);
    if (calls.length >= PHOTO_CALLS_PER_HOUR) return new Response("hourly-limit");
    if (calls.filter(([, caller]) => caller === visitor).length >= PHOTO_CALLS_PER_VISITOR)
      return new Response("visitor-limit");
    this.#storage.put("calls", [...calls, [now, visitor]]);
    return new Response("admitted");
  }
}

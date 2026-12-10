/**
 * Photo search: the contract between the agent's photo tools and what sends their calls, and the
 * Unsplash client behind it. Natively the service process sends them; in karstbox the site's Worker
 * does, with its own key (`@karst/browser-runtime` `photo-route.ts`). Nothing Node-only: the Worker
 * bundles it.
 *
 * Every refusal is a closed reason and never carries an upstream body, header or error, so the key
 * cannot reach a response, a tool result or a log through one.
 */

/**
 * The variable that holds the key: the karstbox Worker's secret, natively the service process's own
 * environment.
 */
export const UNSPLASH_KEY_ENV = "UNSPLASH_ACCESS_KEY";
/** The most photos one search returns. */
export const PHOTO_SEARCH_MAX_COUNT = 10;
export const PHOTO_SEARCH_MAX_QUERY = 200;

/** One search result. `url` and `download` reach the agent only through `photo_use`. */
export interface FoundPhoto {
  readonly id: string;
  readonly description: string;
  readonly width: number;
  readonly height: number;
  readonly photographer: string;
  /** The photographer's Unsplash page, without the referral parameters. */
  readonly photographerUrl: string;
  /** The image URL as Unsplash returned it, `ixid` included. */
  readonly url: string;
  /** Unsplash's `download_location`, called when a photo is chosen. */
  readonly download: string;
}

export const PHOTO_REFUSAL_REASONS = Object.freeze([
  /** karstbox's shared cap is used up for this hour. */
  "hourly-limit",
  /** This visitor's share of it is. */
  "visitor-limit",
  /** karstbox's call counter could not be read or written. */
  "counter-unavailable",
  /** Unsplash answered that the key's limit is reached. */
  "provider-limit",
  /** Unsplash refused the key. */
  "key-rejected",
  /** Unsplash or the karstbox route did not answer, or not as expected. */
  "unavailable",
] as const);
export type PhotoRefusalReason = (typeof PHOTO_REFUSAL_REASONS)[number];
export interface PhotoRefusal {
  readonly refused: PhotoRefusalReason;
}

export interface PhotoSearchRequest {
  readonly query: string;
  readonly count: number;
}

/** What the photo tools call. Neither method rejects except with an aborted `signal`'s reason. */
export interface PhotoService {
  search(
    request: PhotoSearchRequest,
    signal?: AbortSignal,
  ): Promise<{ readonly photos: readonly FoundPhoto[] } | PhotoRefusal>;
  /** Tells Unsplash a photo is used: one call of its `download`. */
  track(download: string, signal?: AbortSignal): Promise<{ readonly tracked: true } | PhotoRefusal>;
}

const API = "https://api.unsplash.com";
const TIMEOUT_MS = 15_000;

/** A search request, trimmed, or undefined when `value` is none. */
export function ownPhotoSearchRequest(value: unknown): PhotoSearchRequest | undefined {
  const row = exactly(value, ["query", "count"]);
  if (row === undefined || typeof row.query !== "string") return undefined;
  const query = row.query.trim();
  const count = row.count;
  if (
    query === "" ||
    query.length > PHOTO_SEARCH_MAX_QUERY ||
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > PHOTO_SEARCH_MAX_COUNT
  )
    return undefined;
  return { query, count };
}

/** `{download}` as a photo's `download_location` and nothing else, or undefined. */
export function ownPhotoDownload(value: unknown): string | undefined {
  const row = exactly(value, ["download"]);
  if (row === undefined || typeof row.download !== "string" || !URL.canParse(row.download))
    return undefined;
  const url = new URL(row.download);
  return url.href.length <= 1024 &&
    url.origin === API &&
    url.username === "" &&
    url.password === "" &&
    url.hash === "" &&
    /^\/photos\/[\w-]{1,64}\/download$/u.test(url.pathname) &&
    [...url.searchParams.keys()].every((name) => name === "ixid")
    ? url.href
    : undefined;
}

/** `signal` and this client's own time limit, whichever ends first. */
export function photoDeadline(signal: AbortSignal | undefined): AbortSignal {
  const limit = AbortSignal.timeout(TIMEOUT_MS);
  return signal === undefined ? limit : AbortSignal.any([signal, limit]);
}

/** Calls Unsplash with `key` in the `Authorization` header, through `send`. */
export function unsplashPhotoService(
  key: string,
  send: (request: Request) => Promise<Response> = (request) => fetch(request),
): PhotoService {
  async function call(
    url: URL | string,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly body: unknown } | PhotoRefusal> {
    let answer: Response;
    try {
      answer = await send(
        new Request(url, {
          headers: { authorization: `Client-ID ${key}`, "accept-version": "v1" },
          // Never followed: the key goes to Unsplash's API only.
          redirect: "manual",
          // A cached answer would skip the download tracking.
          cache: "no-store",
          signal: photoDeadline(signal),
        }),
      );
      if (answer.ok) return { body: await answer.json() };
    } catch {
      signal?.throwIfAborted();
      return { refused: "unavailable" };
    }
    // Unsplash answers 403 with this text when the hourly limit is reached.
    const text = answer.status === 403 ? await answer.text().catch(() => "") : "";
    if (answer.status === 429 || /rate limit/iu.test(text)) return { refused: "provider-limit" };
    return {
      refused: answer.status === 401 || answer.status === 403 ? "key-rejected" : "unavailable",
    };
  }

  return Object.freeze<PhotoService>({
    async search({ query, count }, signal) {
      const url = new URL("/search/photos", API);
      url.searchParams.set("query", query);
      url.searchParams.set("per_page", String(count));
      const answer = await call(url, signal);
      if ("refused" in answer) return answer;
      const results = record(answer.body)?.results;
      if (!Array.isArray(results)) return { refused: "unavailable" };
      const photos = results.flatMap((row) => foundPhoto(row) ?? []).slice(0, count);
      // Photos were found and none has the expected form: a changed API, not an empty search.
      if (results.length > 0 && photos.length === 0) return { refused: "unavailable" };
      return { photos };
    },
    async track(download, signal) {
      const answer = await call(download, signal);
      return "refused" in answer ? answer : { tracked: true };
    },
  });
}

/** One `/search/photos` row, or undefined when it lacks what a page needs to show and credit it. */
function foundPhoto(value: unknown): FoundPhoto | undefined {
  const row = record(value);
  const user = record(row?.user);
  const links = record(row?.links);
  const urls = record(row?.urls);
  const page = record(user?.links)?.html;
  const download = ownPhotoDownload({ download: links?.download_location });
  if (
    row === undefined ||
    typeof row.id !== "string" ||
    typeof row.width !== "number" ||
    typeof row.height !== "number" ||
    typeof user?.name !== "string" ||
    !isAt(page, "https://unsplash.com") ||
    !isAt(urls?.regular, "https://images.unsplash.com") ||
    download === undefined
  )
    return undefined;
  const description = [row.alt_description, row.description].find(
    (text) => typeof text === "string" && text !== "",
  ) as string | undefined;
  return {
    id: row.id,
    description: (description ?? "").slice(0, 300),
    width: row.width,
    height: row.height,
    photographer: user.name,
    photographerUrl: page,
    url: urls!.regular as string,
    download,
  };
}

function isAt(value: unknown, origin: string): value is string {
  return typeof value === "string" && URL.canParse(value) && new URL(value).origin === origin;
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function exactly(value: unknown, names: readonly string[]) {
  const row = record(value);
  return row !== undefined &&
    Object.keys(row).length === names.length &&
    names.every((name) => Object.hasOwn(row, name))
    ? row
    : undefined;
}

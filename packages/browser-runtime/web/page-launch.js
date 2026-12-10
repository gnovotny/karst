// The tab's reload policy for files a redeploy took away, for the page of one build (`page.js`), and
// its check whether a redeploy removed them; and its one reload for a preview frame no Service Worker
// routed. The launcher's loader, `launch.js`, which stays outside
// every build, repeats the policy.

import { BROWSER_UNROUTED_FRAME_MARKER } from "./browser-layout.js";

/**
 * The waits before each reload for a file of the page or its image that did not answer
 * (`imageReloadDelay`). Together they outlast a redeploy reaching every Cloudflare location ("up to
 * a few seconds").
 */
export const IMAGE_RELOAD_DELAYS_MS = Object.freeze([2_000, 5_000, 10_000]);
/** A tab's reloads for such files count within this window from its first. */
export const IMAGE_RELOAD_WINDOW_MS = 2 * 60_000;
const IMAGE_RELOAD_KEY = "karst:image-reload";
/** A tab reloads for an unrouted preview frame at most once within this window. */
export const UNROUTED_RELOAD_WINDOW_MS = 60_000;
const UNROUTED_RELOAD_KEY = "karst:unrouted-reload";

/** How long `filesRetired` waits for each answer; one not in by then counts as served. */
export const SITE_CHECK_TIMEOUT_MS = 5_000;

/**
 * Whether a redeploy removed any of `urls` (this page's build and image): one answers 404 past the
 * HTTP cache. No answer within `SITE_CHECK_TIMEOUT_MS`, or a failed request, counts as served, so a
 * stalled request cannot hold the lifecycle queue that awaits this.
 */
export async function filesRetired(urls, fetch = globalThis.fetch) {
  const unserved = async (url) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SITE_CHECK_TIMEOUT_MS);
    try {
      const response = await fetch(url, { cache: "no-store", signal: controller.signal });
      await response.body?.cancel();
      return response.status === 404;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
  return (await Promise.all(urls.map(unserved))).includes(true);
}

/**
 * The wait before the tab reloads for a file of its page or image that did not answer, or
 * undefined when its reloads in this window are spent or `storage` (the tab's sessionStorage, which
 * survives the reload) cannot count them. Counts the granted reload.
 */
export function imageReloadDelay(storage, now) {
  try {
    const stored = JSON.parse(storage.getItem(IMAGE_RELOAD_KEY) ?? '{"since":0,"count":0}');
    if (!Number.isSafeInteger(stored?.since) || !Number.isSafeInteger(stored.count))
      return undefined;
    const current = now - stored.since < IMAGE_RELOAD_WINDOW_MS ? stored : { since: now, count: 0 };
    const delay = IMAGE_RELOAD_DELAYS_MS[current.count];
    if (delay === undefined) return undefined;
    storage.setItem(
      IMAGE_RELOAD_KEY,
      JSON.stringify({ since: current.since, count: current.count + 1 }),
    );
    return delay;
  } catch {
    return undefined;
  }
}

/**
 * Whether the tab reloads for its preview frame's document `frame`: the site's unrouted frame
 * document (`BROWSER_UNROUTED_FRAME_MARKER`), which a guest frame gets when no Service Worker
 * routed it. Firefox bypasses the worker for every load of a force-reloaded page, and a normal
 * reload ends that. Grants one reload per `UNROUTED_RELOAD_WINDOW_MS` in `storage` (the tab's
 * sessionStorage), so a frame still unrouted after it stays as it is.
 */
export function unroutedFrameReload(frame, storage, now) {
  if (frame?.querySelector(`meta[name="${BROWSER_UNROUTED_FRAME_MARKER}"]`) == null) return false;
  try {
    const last = storage.getItem(UNROUTED_RELOAD_KEY);
    if (last !== null && now - Number(last) < UNROUTED_RELOAD_WINDOW_MS) return false;
    storage.setItem(UNROUTED_RELOAD_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

// karstbox's support check. It runs before any download: it imports
// the refusal codes, and the page's small store module only to ask whether a project exists; its
// one Worker is a few lines of this page's own script.
import { supportRefusal } from "./codes.js";

/**
 * Browser storage one first session writes, which the first-visit check wants free. Measured
 * 2026-11-03 in Chrome 151.0.7922.137 (headless, fresh profile, three runs, identical to 30 B): the
 * maximum `navigator.storage.estimate()` usage over a cold visit (23.14 MB), the first assistant
 * launch (28.38 MB), the first accepted edit (31.53 MB) and the first SQLite OPFS store the
 * production Worker creates, written once (40.97 MB, the maximum). The HTTP cache is not counted.
 * The constant is 40.97 MB plus a 20% margin (49.16 MB), rounded up to the next MB. A project that
 * selects PGlite peaks at 942.96 MB in the same procedure, which this check does not cover.
 */
export const FIRST_SESSION_BYTES = 50_000_000;
const WORKER_PROBE_MS = 5_000;

/**
 * True for Chrome and Chromium (User-Agent Client Hints brands), and Firefox, which sends no client
 * hints and so is read from its User-Agent.
 */
export function isRecommendedBrowser(navigator) {
  const brands = navigator?.userAgentData?.brands;
  return (
    (Array.isArray(brands) &&
      brands.some((entry) => entry?.brand === "Google Chrome" || entry?.brand === "Chromium")) ||
    /\bFirefox\//u.test(navigator?.userAgent ?? "")
  );
}

/**
 * True on a phone, whose browser gives one tab less memory than a session needs: the User-Agent
 * Client Hints' `mobile` where sent (Chromium), otherwise an iPhone or Android phone User-Agent
 * (Safari and Firefox send no client hints; an Android tablet's omits `Mobile`). Tablets pass:
 * iPadOS reports desktop Safari, and no tablet's session memory has been measured.
 */
export function isPhone(navigator) {
  const mobile = navigator?.userAgentData?.mobile;
  if (typeof mobile === "boolean") return mobile;
  return /\biPhone\b|\bAndroid\b.*\bMobile\b/u.test(navigator?.userAgent ?? "");
}

/**
 * OPFS synchronous access handles exist only in dedicated Workers, so a Worker checks the API and
 * opens the storage root. A Worker that cannot start or does not answer counts as missing.
 */
export function probeSyncAccessHandle({
  Worker: WorkerClass = globalThis.Worker,
  url = new URL("./support-worker.js", import.meta.url).href,
  timeoutMs = WORKER_PROBE_MS,
} = {}) {
  if (typeof WorkerClass !== "function") return Promise.resolve(false);
  return new Promise((resolve) => {
    let worker;
    let timer;
    const finish = (value) => {
      clearTimeout(timer);
      try {
        worker?.terminate();
      } catch {
        /* already gone */
      }
      resolve(value);
    };
    try {
      worker = new WorkerClass(url, { type: "module", name: "host-karstbox-support" });
    } catch {
      finish(false);
      return;
    }
    timer = setTimeout(() => finish(false), timeoutMs);
    worker.onmessage = ({ data }) => finish(data?.syncAccessHandle === true);
    worker.onerror = () => finish(false);
  });
}

/** Whether this origin already stores a karstbox project (an accepted-history pool directory). */
async function storedHistory() {
  const { hasHistory } = await import("./stores.js");
  return await hasHistory({ storage: globalThis.navigator.storage });
}

/**
 * The first missing feature, in the closed KST_BROWSER_FEATURE_MISSING order, as `{ ok: false, feature, diagnostic }`,
 * or `{ ok: true }`. `recommendedBrowser` says whether to omit the "works best in" note.
 * The storage check applies only to a first visit: a returning visitor's project is already
 * stored, and its Export must stay reachable however full the storage is.
 * `env` defaults to this document's globals; tests pass their own.
 */
export async function checkSupport(
  env = {
    crossOriginIsolated: globalThis.crossOriginIsolated,
    SharedArrayBuffer: globalThis.SharedArrayBuffer,
    navigator: globalThis.navigator,
    probeSyncAccessHandle,
    hasHistory: storedHistory,
  },
) {
  const recommendedBrowser = isRecommendedBrowser(env.navigator);
  const refuse = (feature) =>
    Object.freeze({ ok: false, recommendedBrowser, feature, diagnostic: supportRefusal(feature) });
  if (env.crossOriginIsolated !== true) return refuse("cross-origin-isolation");
  if (typeof env.SharedArrayBuffer !== "function") return refuse("shared-array-buffer");
  if (typeof env.navigator?.serviceWorker?.register !== "function") return refuse("service-worker");
  if (!(await env.probeSyncAccessHandle())) return refuse("opfs-sync-access-handle");
  // An unreadable OPFS root counts as no history, so the first-visit check still applies.
  if (
    (await Promise.resolve()
      .then(() => env.hasHistory())
      .catch(() => false)) === true
  ) {
    return Object.freeze({ ok: true, recommendedBrowser });
  }
  let estimate;
  try {
    estimate = await env.navigator.storage.estimate();
  } catch {
    return refuse("storage-quota");
  }
  const free = Number(estimate?.quota) - Number(estimate?.usage ?? 0);
  if (!Number.isFinite(free) || free < FIRST_SESSION_BYTES) return refuse("storage-quota");
  return Object.freeze({ ok: true, recommendedBrowser });
}

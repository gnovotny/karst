// The Worker of the supervisor's `agent` pack prefetch (`supervisor.js`). It fetches the pack and
// reads its body to the end, so the pack is in the HTTP cache when the image Service Worker reads
// it. It runs here, not on the page: on a fast link the 4.23 MB body arrives as one burst, and its
// delivery took about 60 ms of the page's main thread just after the spawn, while the service
// process's synchronous filesystem calls wait on that thread. Its URL is outside the image Service
// Worker's scope, so that Service Worker does not intercept the fetch.
//
// A pack already in the HTTP cache, as on a returning visit, is not read: the fetch would have no
// consumer.
//
// Page -> Worker: the pack's URL (a string). Worker -> page: `"done"` once the read ended or
// failed. A failure only loses the saving: the install fetches the pack itself.

/**
 * Whether the HTTP cache already answers `url`, without touching the network. A miss rejects, and so
 * does a cross-origin URL (`only-if-cached` is same-origin only); both answer no, so the pack is
 * fetched.
 */
async function inHttpCache(url) {
  try {
    const response = await fetch(url, { cache: "only-if-cached", mode: "same-origin" });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Answers each URL `scope` receives with `"done"`, after one low-priority fetch read to its end
 * unless the HTTP cache already holds the URL.
 */
export function servePrefetch(scope) {
  scope.onmessage = async ({ data }) => {
    try {
      if (!(await inHttpCache(data))) {
        const response = await fetch(data, { priority: "low" });
        const reader = response.body.getReader();
        while (!(await reader.read()).done);
      }
    } catch {
      /* the install fetches the pack on demand */
    }
    scope.postMessage("done");
  };
}

if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope)
  servePrefetch(globalThis);

// The page's side of photo search: its requests to the site's photo route (`BROWSER_PHOTO_ROOT`,
// `src/photo-route.ts`), whose Worker holds the Unsplash key. A guest's own `fetch` never reaches the
// page's origin (`pageFetch`), so the service process asks through the `photos` broker op.
import { BROWSER_PHOTO_ROOT } from "./browser-layout.js";

const CHECK_MS = 3_000;
const REQUEST_MS = 20_000;

function post(operation, body, timeoutMs) {
  return fetch(`${BROWSER_PHOTO_ROOT}${operation}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/** Whether this site answers photo search now: false without the Worker's secret, or no answer. */
export async function photoSearchAvailable() {
  try {
    return (await post("", "", CHECK_MS)).status === 204;
  } catch {
    return false;
  }
}

/** One operation's answer. Rejects when the route does not answer. */
export async function photoRequest(operation, body) {
  const response = await post(operation, body, REQUEST_MS);
  return { status: response.status, body: await response.text() };
}

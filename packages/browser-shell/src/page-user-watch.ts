// An idle page makes no `/_server` request, so no response tells it the cookie's user changed. The
// cookie is HttpOnly and no server can name the browser it belongs to, so the page asks when a change
// may have happened: it returned to the user, or its own code called a login route.
import { PROJECT_USER_TAG_PATH } from "./project-bootstrap-protocol";

const AUTH_ROUTES = "/__karst/auth/";
/** Reads: none changes the user, and asking on the tag's own read would never stop. */
const READS_ONLY: ReadonlySet<string> = new Set([
  PROJECT_USER_TAG_PATH,
  `${AUTH_ROUTES}get-session`,
  `${AUTH_ROUTES}sign-in-view`,
]);

/** Whether a `fetch` of this input is a same-origin call that can change the user. */
export function mayChangePageUser(input: RequestInfo | URL, origin: string): boolean {
  let url: URL;
  try {
    url = new URL(input instanceof Request ? input.url : input, origin);
  } catch {
    return false;
  }
  return (
    url.origin === origin && url.pathname.startsWith(AUTH_ROUTES) && !READS_ONLY.has(url.pathname)
  );
}

/**
 * Wraps the page's `fetch` rather than observing resource timing, which reports nothing for a login
 * answer whose body page code never reads, as `await fetch(signOut)` leaves it. The answer's headers
 * have set its cookie when the promise settles. A failed sign-in costs one needless read of the tag.
 */
export function watchPageUser(view: Window, check: () => void): void {
  view.addEventListener("focus", check);
  view.document.addEventListener("visibilitychange", () => {
    if (view.document.visibilityState === "visible") check();
  });
  const send = view.fetch;
  view.fetch = (input, init) => {
    const answer = send.call(view, input, init);
    if (mayChangePageUser(input, view.location.origin)) void answer.then(check, check);
    return answer;
  };
}

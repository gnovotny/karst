import { BROWSER_HOST_ROOT } from "@karst/os/browser-layout";

// karstbox OAuth return. Pi's OpenRouter login names its in-sandbox loopback server as the
// `callback_url`, which the visitor's browser cannot reach. In the single-origin karstbox the
// panel replaces it (`openRouterSignInUrl`) with a static page on its own origin (`web/oauth-return.html`,
// owned by the browser runtime), which posts its URL on `OAUTH_RETURN_CHANNEL`. The panel submits
// that URL as the answer to Pi's pending paste prompt, exactly as a pasted redirect URL.
// OpenRouter's code is useless without the PKCE verifier Pi holds, and its key exchange does not
// check `callback_url`. Other providers register their redirect URIs and keep the paste step,
// except a loopback callback (Sign in with ChatGPT, Codex) that a local launcher listens on: it
// sends the callback's address through the same page (`callback`, browser runtime
// `harness/src/oauth-loopback.ts`), and the panel answers with it when it matches the pending
// sign-in's `redirect_uri`, as it checks a paste (`loopbackReturn`).

/** Shared with `packages/browser-runtime/web/oauth-return.js`. */
export const OAUTH_RETURN_CHANNEL = "host.oauth-return.v1";
const OAUTH_RETURN_PATH = `${BROWSER_HOST_ROOT}/oauth-return.html`;

/** Return page to panel; the panel answers `received` with the same `id` once it submitted the URL. */
export type OAuthReturnMessage =
  | { readonly type: "return"; readonly id: string; readonly url: string }
  | { readonly type: "received"; readonly id: string };

/**
 * OpenRouter's sign-in URL behind its sign-in page, with its `callback_url` on `returnOrigin`'s
 * return page when one is given, or `null` when it is not OpenRouter's. A signed-out visitor to
 * `/auth` is sent to sign-up; `/sign-in` takes the same `redirect_url` and returns there.
 */
export function openRouterSignInUrl(raw: string, returnOrigin: string | null): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (
    url.origin !== "https://openrouter.ai" ||
    url.pathname !== "/auth" ||
    !url.searchParams.has("callback_url")
  )
    return null;
  if (returnOrigin !== null) url.searchParams.set("callback_url", returnOrigin + OAUTH_RETURN_PATH);
  const signIn = new URL("https://openrouter.ai/sign-in");
  signIn.searchParams.set("redirect_url", url.href);
  return signIn.href;
}

/** A `return` message's id and URL, or `null`. */
function returnMessage(data: unknown): { readonly id: string; readonly url: URL } | null {
  if (data === null || typeof data !== "object") return null;
  const value = data as Record<string, unknown>;
  if (value.type !== "return" || typeof value.id !== "string" || typeof value.url !== "string")
    return null;
  try {
    return { id: value.id, url: new URL(value.url) };
  } catch {
    return null;
  }
}

/** The return message's URL when it is `origin`'s return page carrying a `code`, else `null`. */
export function returnedUrl(
  data: unknown,
  origin: string,
): { readonly id: string; readonly url: string } | null {
  const message = returnMessage(data);
  if (message === null) return null;
  const { url } = message;
  if (url.origin !== origin || url.pathname !== OAUTH_RETURN_PATH || !url.searchParams.get("code"))
    return null;
  return { id: message.id, url: url.href };
}

/** The return message's URL when it is a return to `callback` (`pastedReturn`), else `null`. */
export function loopbackReturn(
  data: unknown,
  callback: URL | null,
): { readonly id: string; readonly url: string } | null {
  const message = returnMessage(data);
  if (message === null || callback === null || !pastedReturn(message.url.href, callback))
    return null;
  return { id: message.id, url: message.url.href };
}

/**
 * The loopback callback a sign-in URL redirects to (its `redirect_uri` on `127.0.0.1` or
 * `localhost`), or `null`. In karstbox nothing answers it: Pi's listener runs inside the
 * browser runtime, so the visitor's tab ends on a page that cannot load, and that page's address
 * is the paste step's answer (Sign in with ChatGPT, Codex's browser login).
 */
export function loopbackCallback(raw: string): URL | null {
  let callback: URL;
  try {
    callback = new URL(new URL(raw).searchParams.get("redirect_uri") ?? "");
  } catch {
    return null;
  }
  return callback.protocol === "http:" &&
    (callback.hostname === "127.0.0.1" || callback.hostname === "localhost")
    ? callback
    : null;
}

/**
 * Whether a paste is a return to `callback`: its origin and path, carrying a `code` or an `error`.
 * Pi fails the whole login on any other paste, so the panel checks before it answers.
 */
export function pastedReturn(value: string, callback: URL): boolean {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  return (
    url.origin === callback.origin &&
    url.pathname === callback.pathname &&
    (url.searchParams.has("code") || url.searchParams.has("error"))
  );
}

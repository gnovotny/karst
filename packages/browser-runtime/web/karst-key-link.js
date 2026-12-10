// A Karst key link on karstbox's page (`#karst-key=<key>`, `KARST_KEY_LINK_PARAM` of
// `@karst/chat/karst-provider`, whose `karstKeyFromLink` and `karstKeyLink` these repeat; a test
// holds them equal). The page imports no TypeScript, so it carries this copy. `page.js` takes the
// key from its own address at boot, before the preview frame copies the address, and puts it on
// that first frame's address only, where the shell bootstrap takes it as on any project page.

const PREFIX = "karst-key=";

/** `karstKeyFromLink`: `href` without the fragment's `karst-key=` parts, and the first one's key. */
export function karstKeyFromLink(href) {
  const at = href.indexOf("#");
  if (at < 0) return null;
  const parts = href.slice(at + 1).split("&");
  const found = parts.find((part) => part.startsWith(PREFIX));
  if (found === undefined) return null;
  let key;
  try {
    key = decodeURIComponent(found.slice(PREFIX.length)).trim();
  } catch {
    key = "";
  }
  const rest = parts.filter((part) => !part.startsWith(PREFIX)).join("&");
  return { key, href: href.slice(0, at) + (rest === "" ? "" : `#${rest}`) };
}

/** `karstKeyLink`: `base` with `key` as its fragment's `karst-key=` part. */
export function karstKeyLink(base, key) {
  const at = base.indexOf("#");
  const part = `${PREFIX}${encodeURIComponent(key)}`;
  if (at < 0) return `${base}#${part}`;
  return base.slice(at + 1) === "" ? `${base}${part}` : `${base}&${part}`;
}

/**
 * `followKarstKeyLinks`' listeners: a link opened later in this document (only the fragment
 * changed) reaches no later `popstate` or `hashchange` listener, so the route sync never sends it
 * to the frame; an empty key leaves the address, any other reloads the page, whose start takes it.
 * Added before the route sync's listeners.
 */
export function reloadOnPageKarstKeyLink(window) {
  const changed = (event) => {
    const link = karstKeyFromLink(window.location.href);
    if (link === null) return;
    event.stopImmediatePropagation();
    if (link.key === "") window.history.replaceState(window.history.state, "", link.href);
    else window.location.reload();
  };
  // Capture: a capture listener added later on the window would otherwise run first.
  window.addEventListener("popstate", changed, { capture: true });
  window.addEventListener("hashchange", changed, { capture: true });
}

/**
 * Takes the link from the page's address (`history.replaceState`, no new entry) and returns its
 * non-empty key, else undefined.
 */
export function takePageKarstKey(location, history) {
  const link = karstKeyFromLink(location.href);
  if (link === null) return undefined;
  history.replaceState(history.state, "", link.href);
  return link.key === "" ? undefined : link.key;
}

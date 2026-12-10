import { isBrowserHostPath } from "./browser-layout.js";
// Page side of the karstbox editor bridge.
// The contract is written in `packages/client-runtime/src/karstbox-bridge.ts`: every message is a
// plain object `{ type: "host-karstbox", action, ... }`, and no host object crosses.
// Controls/status carry both the launcher generation and this document's bootstrap client id.
//
// The page accepts a message only when `event.origin` is the preview origin AND `event.source` is
// the current preview iframe's window, and it posts only to that window with `targetOrigin` equal
// to the preview origin. It acts without its own confirmation: the visitor's app runs in the same
// document as the editor and can send the same messages (accepted).

export const KARSTBOX_MESSAGE_TYPE = "host-karstbox";
const SIMPLE = new Set(["status", "reset", "restart", "accepted", "backup"]);
const EXPORT_DATABASES = new Set(["sqlite", "postgres"]);
const DELIVERY_OUTCOMES = new Set(["installed", "refused", "held"]);
const RESOURCE_SUBSCRIPTIONS = new Set(["footer", "tab", "off"]);

/**
 * The editor message in `data`, as `{ action }`, `{ action: "export", database? }` (`sqlite` or
 * `postgres`; absent, the project's default), `{ action: "telemetry", enabled }`,
 * `{ action: "delivered", outcome }`, `{ action: "route", path }`,
 * `{ action: "resources", subscribe }` (`footer`, `tab` or `off`), `{ action: "switch", starter }` or
 * `{ action: "replay", replay, backup, confirmed }`, or null. Whether the page offers the switch's starter or
 * lists the replay is the lifecycle's to decide.
 */
export function parseEditorMessage(data) {
  if (data === null || typeof data !== "object" || data.type !== KARSTBOX_MESSAGE_TYPE) return null;
  if (data.action === "route" && typeof data.path === "string" && guestPath(data.path)) {
    return Object.freeze({ action: "route", path: data.path });
  }
  if (SIMPLE.has(data.action)) return Object.freeze({ action: data.action });
  if (data.action === "export") {
    if (data.database === undefined) return Object.freeze({ action: "export" });
    if (EXPORT_DATABASES.has(data.database))
      return Object.freeze({ action: "export", database: data.database });
    return null;
  }
  if (data.action === "telemetry" && typeof data.enabled === "boolean") {
    return Object.freeze({ action: "telemetry", enabled: data.enabled });
  }
  if (data.action === "switch" && typeof data.starter === "string") {
    return Object.freeze({ action: "switch", starter: data.starter });
  }
  if (
    data.action === "replay" &&
    typeof data.replay === "string" &&
    typeof data.backup === "boolean" &&
    typeof data.confirmed === "boolean"
  ) {
    return Object.freeze({
      action: "replay",
      replay: data.replay,
      backup: data.backup,
      confirmed: data.confirmed,
    });
  }
  if (data.action === "delivered" && DELIVERY_OUTCOMES.has(data.outcome)) {
    return Object.freeze({ action: "delivered", outcome: data.outcome });
  }
  if (data.action === "resources" && RESOURCE_SUBSCRIPTIONS.has(data.subscribe)) {
    return Object.freeze({ action: "resources", subscribe: data.subscribe });
  }
  return null;
}

/** The longest icon the page takes; the shell's is about 2 KiB. */
const FAVICON_MAX_LENGTH = 16_384;

/**
 * The icon in a `favicon` message's `href`: an inline SVG (`project-favicon.ts` in
 * `@karst/browser-shell`), or null. A tab icon is drawn as an image, which runs no script.
 */
export function faviconHref(value) {
  return typeof value === "string" &&
    value.startsWith("data:image/svg+xml,") &&
    value.length <= FAVICON_MAX_LENGTH
    ? value
    : null;
}

function exactOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("preview origin must be an exact origin");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== value) {
    throw new TypeError("preview origin must be an exact origin");
  }
  return value;
}

/**
 * Listen on `window` for editor messages. `frame()` returns the current preview iframe's window,
 * or undefined while none is shown; a message from any other window, or from another origin, is
 * ignored. `onAction(message, reply, client)` gets each accepted message, a reply to its editor
 * and the Helm client id that editor is bound to. `onUnbound()` runs whenever the binding
 * resets (a frame load, `invalidate()`, a new challenge), so what an editor subscribed to ends.
 * `onFavicon(href)` gets the frame's icon (`faviconHref`), bound or not: it carries no authority.
 */
export function createPageBridge({
  window,
  previewOrigin,
  frame,
  onAction,
  onUnbound = () => {},
  onFavicon = () => {},
  mintGeneration = () => crypto.randomUUID(),
  mintHelloToken = () => crypto.randomUUID(),
}) {
  const origin = exactOrigin(previewOrigin);
  let helloToken;
  let generation;
  let browserClientId;
  let challengedClientId;
  let boundWindow;
  const post = (message) => {
    const target = frame();
    if (target == null || target !== boundWindow || browserClientId === undefined) return false;
    target.postMessage(
      { ...message, type: KARSTBOX_MESSAGE_TYPE, generation, browserClientId },
      origin,
    );
    return true;
  };
  const challenge = (client) => {
    onUnbound();
    browserClientId = undefined;
    challengedClientId = client;
    boundWindow = frame();
    generation = mintGeneration();
    boundWindow?.postMessage(
      { type: KARSTBOX_MESSAGE_TYPE, action: "challenge", generation, browserClientId: client },
      origin,
    );
  };
  const listener = (event) => {
    const target = frame();
    if (target == null || event.source !== target || event.origin !== origin) return;
    const data = event.data;
    if (data?.type !== KARSTBOX_MESSAGE_TYPE) return;
    if (data.action === "favicon") {
      const href = faviconHref(data.href);
      if (href !== null) onFavicon(href);
      return;
    }
    // hello can request a challenge, but cannot bind a client or authorize any control.
    if (
      data.action === "hello" &&
      typeof data.browserClientId === "string" &&
      /^pbc1_[0-9a-f]{32}$/u.test(data.browserClientId)
    ) {
      if (browserClientId !== undefined && browserClientId !== data.browserClientId) return;
      if (
        helloToken !== undefined &&
        data.helloToken !== helloToken &&
        browserClientId === undefined
      ) {
        target.postMessage(
          { type: KARSTBOX_MESSAGE_TYPE, action: "hello-required", helloToken },
          origin,
        );
        return;
      }
      challenge(data.browserClientId);
      return;
    }
    if (boundWindow !== target || generation === undefined || data.generation !== generation)
      return;
    if (
      data.action === "ready" &&
      data.browserClientId === challengedClientId &&
      typeof data.browserClientId === "string" &&
      /^pbc1_[0-9a-f]{32}$/u.test(data.browserClientId)
    ) {
      if (browserClientId !== undefined && browserClientId !== data.browserClientId) return;
      browserClientId = data.browserClientId;
      target.postMessage(
        { type: KARSTBOX_MESSAGE_TYPE, action: "bound", generation, browserClientId },
        origin,
      );
      return;
    }
    if (browserClientId === undefined || data.browserClientId !== browserClientId) return;
    const message = parseEditorMessage(data);
    if (message !== null) {
      const receivedGeneration = generation;
      const receivedClient = browserClientId;
      onAction(
        message,
        (reply) => {
          if (
            frame() !== target ||
            generation !== receivedGeneration ||
            browserClientId !== receivedClient
          )
            return false;
          return post(reply);
        },
        receivedClient,
      );
    }
  };
  window.addEventListener("message", listener);
  return Object.freeze({
    // Call on every iframe load, including reloads whose WindowProxy is unchanged.
    documentLoaded() {
      onUnbound();
      generation = undefined;
      browserClientId = undefined;
      boundWindow = undefined;
      helloToken = mintHelloToken();
      frame()?.postMessage(
        { type: KARSTBOX_MESSAGE_TYPE, action: "hello-required", helloToken },
        origin,
      );
    },
    invalidate() {
      onUnbound();
      generation = undefined;
      browserClientId = undefined;
      boundWindow = undefined;
    },
    post,
    dispose() {
      window.removeEventListener("message", listener);
      generation = undefined;
      browserClientId = undefined;
    },
  });
}

// Accept only an unchanged, same-origin guest path. Host namespaces remain reserved.
function guestPath(path) {
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  const url = new URL(path, "https://project.invalid");
  return (
    url.origin === "https://project.invalid" &&
    !isBrowserHostPath(url.pathname) &&
    url.pathname + url.search + url.hash === path
  );
}

/** Native iframe history creates the tab entries. Mirroring must never add another. */
export function createPageRouteSync({ window, bridge }) {
  const current = () => window.location.pathname + window.location.search + window.location.hash;
  const traverse = () => {
    const path = current();
    if (guestPath(path)) bridge.post({ action: "navigate", path });
  };
  window.addEventListener("popstate", traverse);
  window.addEventListener("hashchange", traverse);
  return Object.freeze({
    previewUrl(origin) {
      return origin + current();
    },
    /** The address becomes `/` without a new entry: a replaced project opens at its root. */
    home() {
      if (current() !== "/") window.history.replaceState(window.history.state, "", "/");
    },
    onRoute(message) {
      if (message.action !== "route") return false;
      if (guestPath(message.path) && current() !== message.path) {
        window.history.replaceState(window.history.state, "", message.path);
      }
      return true;
    },
    dispose() {
      window.removeEventListener("popstate", traverse);
      window.removeEventListener("hashchange", traverse);
    },
  });
}

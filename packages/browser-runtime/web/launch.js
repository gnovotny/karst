// The launcher document's one script, and the one page module outside every page build: any build's
// launcher document loads it from `/host/launch.js`, so it imports nothing and reads one attribute,
// `data-page-base`, the path of the build whose `page.js` it loads (`pageSite`, `src/origins.ts`).
// It repeats the tab's reload policy of `page-launch.js` (same storage key and waits), which
// `karstbox-page.test.ts` holds equal, and the mode of Helm's stored look
// (`@karst/catalog/helm-look`), which it shows on the static screen before the launcher view
// takes the whole look over.

export const IMAGE_RELOAD_DELAYS_MS = Object.freeze([2_000, 5_000, 10_000]);
export const IMAGE_RELOAD_WINDOW_MS = 2 * 60_000;
const IMAGE_RELOAD_KEY = "karst:image-reload";
const PAGE_UNAVAILABLE = "KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID";

/** `HELM_LOOK_KEYS.mode` and `.appMode` of `@karst/catalog/helm-look`. */
const LOOK_MODE_KEY = "karst.helm.mode";
const LOOK_APP_MODE_KEY = "karst.helm.app-mode";

/**
 * The mode of `storedHelmLook` in `@karst/catalog/helm-look` when it is not the system's: Studio's
 * light or dark, else, while Studio follows the application, the application's last mode.
 * `undefined`: the system's, which `page.css` follows by itself.
 */
export function storedLookMode(storage) {
  let mode;
  let appMode;
  try {
    mode = storage?.getItem(LOOK_MODE_KEY);
    appMode = storage?.getItem(LOOK_APP_MODE_KEY);
  } catch {
    return undefined;
  }
  const own = (value) => (value === "light" || value === "dark" ? value : undefined);
  if (mode === "system") return undefined;
  return own(mode) ?? own(appMode);
}

/** As `imageReloadDelay` in `page-launch.js`. */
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
 * Loads `page.js` of the build `document` names. A module script's `error` fires only when its
 * module graph did not load (an HTTP error status or no response), never for an error the page
 * throws while it runs. During a rollout that is a Worker version without this build answering 404:
 * the tab reloads after `imageReloadDelay`; once those are spent, the static screen shows
 * KST_BROWSER_RUNTIME_BOOT_CONFIGURATION_INVALID `page-unavailable` with Reload.
 * `tab`: `{ document, storage, now, reload, setTimeout, warn }`.
 */
export function launchPage(tab) {
  const { document } = tab;
  const base = new URL(document.documentElement.dataset.pageBase, document.baseURI);
  const script = document.createElement("script");
  script.type = "module";
  script.src = new URL("page.js", base).href;
  script.addEventListener("error", () => {
    const detail = `${script.src} did not load`;
    const delay = imageReloadDelay(tab.storage, tab.now());
    if (delay === undefined) {
      showUnavailable(document, detail, tab.reload);
      return;
    }
    tab.warn(`karst: ${detail}; reloading in ${delay} ms`);
    tab.setTimeout(tab.reload, delay);
  });
  document.head.append(script);
}

/** The static `unconfigured` screen as `page.js` draws it, for a page whose modules did not load. */
function showUnavailable(document, detail, reload) {
  const html = document.documentElement;
  html.dataset.pageScreen = "unconfigured";
  html.dataset.pageCode = PAGE_UNAVAILABLE;
  document.getElementById("page-loader")?.toggleAttribute("hidden", true);
  const show = (id, text) => {
    const element = document.getElementById(id);
    if (element === null) return;
    if (text !== undefined) element.textContent = text;
    element.hidden = false;
  };
  show("page-title", "Could not load");
  show("page-message", "Couldn't load the page.");
  show(
    "page-code",
    `${PAGE_UNAVAILABLE}: browser runtime page-unavailable (${detail}); reload the page`,
  );
  show("page-details");
  const button = document.querySelector('[data-page-action="reload"]');
  if (button === null) return;
  button.hidden = false;
  button.addEventListener("click", () => reload());
}

// In the launcher document only; tests import the functions above.
if (typeof document !== "undefined") {
  let local;
  try {
    local = localStorage;
  } catch {
    /* refused: the static screen follows the system */
  }
  const mode = storedLookMode(local);
  if (mode !== undefined) document.documentElement.setAttribute("data-helm-theme", mode);
  let storage;
  try {
    storage = sessionStorage;
  } catch {
    /* refused: the policy grants no reload */
  }
  launchPage({
    document,
    storage,
    now: () => Date.now(),
    reload: () => location.reload(),
    setTimeout: (run, delay) => setTimeout(() => run(), delay),
    warn: (line) => console.warn(line),
  });
}

/**
 * Helm's look, shared by Helm (`packages/helm/src/panel/helm-theme.ts`) and the browser runtime's
 * launcher view (`packages/browser-runtime/web/page-view/`), which bundles this file, so it is plain
 * JavaScript that imports nothing (types: `helm-look.d.ts`).
 *
 * A look is a mode (`light`, `dark`) and a palette (a catalog theme id, or null for the starter's
 * values). It comes from this browser's Studio choice, a mode (follow the application, system,
 * light, dark) and a palette (follow the application, `default`, a catalog theme), and from the
 * application's look: Helm reads the application's live, and records it in `localStorage`
 * (`appMode`, `appTheme`) so the launcher, which shows while no application renders, follows the
 * look the application last had.
 *
 * Example: Studio follows the application, which last ran dark in Mocha Mousse, on a light system.
 * The launcher shows dark in Mocha Mousse. Before any application ran it follows the system, in
 * the starter's values.
 */

/** `localStorage` keys, per browser. */
export const HELM_LOOK_KEYS = Object.freeze({
  /** Studio's mode. */
  mode: "karst.helm.mode",
  /** Studio's palette. */
  palette: "karst.helm.palette",
  /** The application's mode when Helm last saw it. */
  appMode: "karst.helm.app-mode",
  /** The application's palette when Helm last saw it: a catalog theme id or `default`. */
  appTheme: "karst.helm.app-theme",
});

/** The palette that follows the application: no palette of Helm's own. */
export const HELM_PALETTE_FOLLOW = "follow-app";
/** The starter theme's values. */
export const HELM_PALETTE_DEFAULT = "default";

const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

/** A stored mode; anything else, or none, reads as `application`. */
export function ownHelmMode(stored) {
  return stored === "system" || stored === "light" || stored === "dark" ? stored : "application";
}

/**
 * The look for `appearance` (an owned mode and palette). `appDark` is the application's mode and
 * `appTheme` its palette when that is a catalog theme or `default`, else null. Following the
 * application's `default` sets no palette, so the layered starter values, and a project's own
 * values over them, apply; Studio's own `default` names the starter's values.
 */
export function helmLook(appearance, systemDark, appDark, appTheme) {
  const mode =
    appearance.mode === "application"
      ? appDark
        ? "dark"
        : "light"
      : appearance.mode === "system"
        ? systemDark
          ? "dark"
          : "light"
        : appearance.mode;
  const own = appearance.palette === HELM_PALETTE_FOLLOW ? null : appearance.palette;
  return { mode, palette: own ?? (appTheme === HELM_PALETTE_DEFAULT ? null : appTheme) };
}

/**
 * Writes `look` on `element`, or clears it (null). A dark look also carries `data-kb-theme`, so
 * the catalog's dark values, `dark:` utilities and a project's own `[data-kb-theme="dark"]` values
 * apply. The UI stylesheet selects the values under `[data-helm-shell]`; with
 * `data-helm-palette-colors` (`colorsOnly`) it leaves out the palette's fonts and radius.
 */
export function writeHelmLook(element, look) {
  if (look === null) element.removeAttribute("data-helm-theme");
  else element.setAttribute("data-helm-theme", look.mode);
  if (look?.mode === "dark") element.setAttribute("data-kb-theme", "dark");
  else element.removeAttribute("data-kb-theme");
  if (look?.palette == null) element.removeAttribute("data-helm-palette");
  else element.setAttribute("data-helm-palette", look.palette);
  element.toggleAttribute("data-helm-palette-colors", look?.colorsOnly === true);
}

/** `storage.getItem(key)`; null when storage is absent or refuses. */
function read(storage, key) {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/**
 * The look stored in `storage` (`HELM_LOOK_KEYS`) with no application on the page: the recorded
 * application look, else the system's mode and the starter's values. Every value but the mode is
 * read as Helm wrote it.
 */
export function storedHelmLook(storage, systemDark) {
  const appMode = read(storage, HELM_LOOK_KEYS.appMode);
  return helmLook(
    {
      mode: ownHelmMode(read(storage, HELM_LOOK_KEYS.mode)),
      palette: read(storage, HELM_LOOK_KEYS.palette) ?? HELM_PALETTE_FOLLOW,
    },
    systemDark,
    appMode === "dark" || appMode === "light" ? appMode === "dark" : systemDark,
    read(storage, HELM_LOOK_KEYS.appTheme),
  );
}

/**
 * Shows the stored look on `document`'s root, a page of Helm's UI with no application (the
 * launcher), and follows it: another document's change to `HELM_LOOK_KEYS` (Helm in the project
 * frame) and the system scheme. Returns the stop function, which leaves the mode last shown on the
 * root (`data-helm-theme`) for the page's own stylesheet and takes the rest away.
 */
export function watchStoredHelmLook(document) {
  const view = document.defaultView;
  const root = document.documentElement;
  let storage;
  try {
    storage = view?.localStorage;
  } catch {
    // Refused: the look is the system's, in the starter's values.
  }
  const scheme = view?.matchMedia?.(DARK_SCHEME_QUERY);
  const keys = Object.values(HELM_LOOK_KEYS);
  const apply = () => writeHelmLook(root, storedHelmLook(storage, scheme?.matches === true));
  const stored = (event) => {
    // `key` is null when storage was cleared.
    if (event.key === null || keys.includes(event.key)) apply();
  };
  root.setAttribute("data-helm-shell", "");
  apply();
  view?.addEventListener("storage", stored);
  scheme?.addEventListener("change", apply);
  return () => {
    view?.removeEventListener("storage", stored);
    scheme?.removeEventListener("change", apply);
    root.removeAttribute("data-helm-shell");
    root.removeAttribute("data-helm-palette");
    root.removeAttribute("data-kb-theme");
  };
}

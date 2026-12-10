// Helm's own appearance: its mode (the application's, the default; the system's; light; dark) and
// its palette (the application's, the default; the starter's `default`; a catalog theme). It changes
// Helm's theme names only: it writes to the `[data-helm-shell]` aside, and its `data-helm-*`
// marks to `<html>`, which no application rule reads; never `data-kb-theme` there, nor anything the
// application renders. Settings' Appearance rows choose it; the chrome applies it.
//
// The UI stylesheet redefines the theme names under `[data-helm-theme]` (the starter's values for
// a mode) and `[data-helm-palette]` (a palette's values for the mode `data-helm-theme` names), on
// the aside, on each overlay Helm portals to the body (`data-helm-overlay`), and on the resize
// handle, a sibling of the aside (`data-helm-shell-resize`). Those outside the aside take them from
// `<html>`: a `:root:has([data-helm-shell]…)` selector restyled the whole page on every change of an
// attribute or element in it. The aside and `<html>` carry the marks only while
// Helm differs from the page, so a project's own theme values still reach Helm otherwise. The
// application's catalog theme is the computed `--karst-theme` on `<html>` (`default` from the
// catalog theme, a theme id from a catalog theme file, empty before any project stylesheet), read
// again whenever the page applies its color mode, which it does after each stylesheet change.
// The look itself, and the application's last look Helm records for the browser runtime's
// launcher, are `@karst/catalog/helm-look`'s.
//
// Example: on a light application with the system dark, mode "System" writes
// `data-helm-theme="dark"` and Helm turns dark while the application stays light, in the dark
// values of the application's theme (`data-helm-palette` naming it, `data-helm-palette-colors`
// keeping the application's fonts and radius). If the application turns dark
// too, the marks go and Helm takes the application's dark values. Palette "Mono" then writes
// `data-helm-palette="mono"` with `data-helm-theme="dark"`: Mono's dark values, unless the
// application's theme is Mono, which needs no mark.
//
// Three-state preference adapted from EmDash Build `src/client/appearance.ts` at e072f0f92f35
// (MIT, Copyright 2026 Cloudflare, Inc.).

import { createEffect, createSignal, onCleanup } from "solid-js";
import { COLOR_MODE_EVENT } from "@karst/catalog/color-mode";
import {
  HELM_PALETTE_DEFAULT,
  HELM_PALETTE_FOLLOW,
  helmLook,
  ownHelmMode,
  writeHelmLook,
  type HelmAppearance,
  type HelmLook,
  type HelmThemeMode,
} from "@karst/catalog/helm-look";
import { CATALOG_THEMES } from "@karst/catalog/themes";

import { HELM_STORAGE_KEYS, readBrowserStored, writeBrowserStored } from "./storage";

/** Dispatched on the document with the new `HelmAppearance` as `detail` when a choice changes. */
export const HELM_APPEARANCE_EVENT = "karst:helm-appearance";

/** The attribute on a chat part's overlay under Helm; an application's chat has none. */
export const HELM_OVERLAY_MARKS = Object.freeze({ "data-helm-overlay": "" });

/** Whether `id` names a palette: `default` or a catalog theme. */
const isPalette = (id: string | null | undefined): id is string =>
  id === HELM_PALETTE_DEFAULT || CATALOG_THEMES.some((theme) => theme.id === id);

/** A stored palette; anything that is not `default` or a catalog theme id reads as following. */
export function ownHelmPalette(stored: string | null): string {
  return isPalette(stored) ? stored : HELM_PALETTE_FOLLOW;
}

/** An appearance event's choice, owned: a page may dispatch the event with anything. */
export function helmAppearanceOf(event: Event): HelmAppearance {
  const detail = (event as CustomEvent<unknown>).detail as Partial<
    Record<keyof HelmAppearance, unknown>
  > | null;
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    mode: ownHelmMode(text(detail?.mode)),
    palette: ownHelmPalette(text(detail?.palette)),
  };
}

/** The application's catalog theme, the computed `--karst-theme` on `<html>`; empty without one. */
export function readAppTheme(document: Document): string {
  return (
    document.defaultView
      ?.getComputedStyle?.(document.documentElement)
      .getPropertyValue("--karst-theme")
      .trim() ?? ""
  );
}

/**
 * What Helm must force on itself, or null when it follows the page in both. Following the
 * application's palette in a forced mode shows the application's theme (`appTheme`) in that mode,
 * when it is a catalog theme, for its colors only: the mode changes no font or radius, so those stay
 * the page's. Following `default` sets no palette, so the layered starter values, and a project's
 * own values over them, apply. A palette equal to the application's theme in the
 * page's mode needs no mark.
 */
export function helmOverride(
  appearance: HelmAppearance,
  systemDark: boolean,
  pageDark: boolean,
  appTheme: string,
): HelmLook | null {
  const page: HelmThemeMode = pageDark ? "dark" : "light";
  const followed = isPalette(appTheme) ? appTheme : null;
  const look = helmLook(appearance, systemDark, pageDark, followed);
  const own = appearance.palette === HELM_PALETTE_FOLLOW ? null : appearance.palette;
  if (look.mode === page && (own === null || own === followed)) return null;
  return own === null && look.palette !== null ? { ...look, colorsOnly: true } : look;
}

/** Whether `element` carries one of the marks the catalog theme's dark values select. */
export function carriesDarkMark(element: Element): boolean {
  return element.classList.contains("dark") || element.getAttribute("data-kb-theme") === "dark";
}

/** This browser's stored choice. */
export function readHelmAppearance(): HelmAppearance {
  return {
    mode: ownHelmMode(readBrowserStored(HELM_STORAGE_KEYS.mode)),
    palette: ownHelmPalette(readBrowserStored(HELM_STORAGE_KEYS.palette)),
  };
}

/** Keep `appearance` for this browser and tell the page's Helm. */
export function setHelmAppearance(document: Document, appearance: HelmAppearance): void {
  writeBrowserStored(HELM_STORAGE_KEYS.mode, appearance.mode);
  writeBrowserStored(HELM_STORAGE_KEYS.palette, appearance.palette);
  document.dispatchEvent(new CustomEvent(HELM_APPEARANCE_EVENT, { detail: appearance }));
}

/** `look`'s marks on `<html>`, for what follows Helm's theme outside the aside; null clears them. */
function writeRootMarks(document: Document, look: HelmLook | null): void {
  const root = document.documentElement;
  for (const [name, value] of [
    ["data-helm-theme", look?.mode],
    ["data-helm-palette", look?.palette],
    ["data-helm-palette-colors", look?.colorsOnly === true ? "" : null],
  ] as const) {
    if (value == null) root.removeAttribute(name);
    else root.setAttribute(name, value);
  }
}

/** Applies this browser's choice to `shell` for the calling owner's lifetime. */
export function createHelmAppearance(shell: HTMLElement): void {
  const document = shell.ownerDocument;
  const [appearance, setAppearance] = createSignal(readHelmAppearance());
  const changed = (event: Event): void => {
    setAppearance(helmAppearanceOf(event));
  };
  document.addEventListener(HELM_APPEARANCE_EVENT, changed);
  const [appTheme, setAppTheme] = createSignal(readAppTheme(document));
  const applied = (): void => {
    setAppTheme(readAppTheme(document));
  };
  document.addEventListener(COLOR_MODE_EVENT, applied);
  const pageIsDark = (): boolean =>
    carriesDarkMark(document.documentElement) ||
    (document.body !== null && carriesDarkMark(document.body));
  const [pageDark, setPageDark] = createSignal(pageIsDark());
  const observer = new MutationObserver(() => setPageDark(pageIsDark()));
  for (const element of [document.documentElement, document.body]) {
    observer.observe(element, { attributes: true, attributeFilter: ["class", "data-kb-theme"] });
  }
  const scheme = document.defaultView?.matchMedia?.("(prefers-color-scheme: dark)");
  const [systemDark, setSystemDark] = createSignal(scheme?.matches === true);
  const schemeChanged = (): void => {
    setSystemDark(scheme?.matches === true);
  };
  scheme?.addEventListener("change", schemeChanged);
  onCleanup(() => {
    document.removeEventListener(HELM_APPEARANCE_EVENT, changed);
    document.removeEventListener(COLOR_MODE_EVENT, applied);
    observer.disconnect();
    scheme?.removeEventListener("change", schemeChanged);
    writeHelmLook(shell, null);
    writeRootMarks(document, null);
  });
  createEffect(
    () => helmOverride(appearance(), systemDark(), pageDark(), appTheme()),
    (override) => {
      writeHelmLook(shell, override);
      writeRootMarks(document, override);
    },
  );
  // The application's look, for the launcher (`@karst/catalog/helm-look`). Before any project
  // stylesheet the theme is unknown and the recorded one stays.
  createEffect(
    () => ({ dark: pageDark(), theme: appTheme() }),
    ({ dark, theme }) => {
      writeBrowserStored(HELM_STORAGE_KEYS.appMode, dark ? "dark" : "light");
      if (theme !== "")
        writeBrowserStored(
          HELM_STORAGE_KEYS.appTheme,
          isPalette(theme) ? theme : HELM_PALETTE_DEFAULT,
        );
    },
  );
}

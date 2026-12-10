/**
 * The default favicon (`docs/specs/styling.md#app-color-mode`): the three hills on a tile, which
 * every project document declares first in `<head>`, so an application's own icon wins (Chrome
 * shows the last icon a page declares). A favicon is drawn as a separate image and cannot read the
 * page's CSS, so the shell writes the page's colors into it: tile `--primary-foreground`, hills
 * `--primary` mixed into the tile at 55 %, 75 % and 100 %, reflected below at 35 %. On the default
 * theme the tile is light in light mode and dark in dark mode.
 * It rewrites the icon on every `karst:color-mode`, which follows each mode change and stylesheet
 * install, so the icon shows the current theme in the current mode.
 *
 * In karstbox the document is the launcher's preview frame, and a browser shows only the top-level
 * document's icon, so the shell also posts its icon to the launcher (`relayFavicon`), which shows it.
 *
 * The embedded icon, shown before the shell runs or while the page declares no usable colors, is
 * the default catalog theme's, light or dark by `prefers-color-scheme`.
 */
import { COLOR_MODE_EVENT } from "@karst/catalog/color-mode";
import {
  KARSTBOX_MESSAGE_TYPE,
  readKarstboxPageOrigin,
} from "@karst/client-runtime/karstbox-bridge";

export interface FaviconColors {
  readonly tile: string;
  readonly hill: string;
}

/** Marks the shell's own icon link, the one this module rewrites. */
export const DEFAULT_FAVICON_ATTRIBUTE = "data-karst-default-favicon";

const DEFAULT_LIGHT: FaviconColors = {
  tile: "oklch(0.99 0.002 264)",
  hill: "oklch(0.24 0.008 264)",
};
const DEFAULT_DARK: FaviconColors = {
  tile: "oklch(0.205 0.004 264)",
  hill: "oklch(0.945 0.003 264)",
};

function palette(colors: FaviconColors): string {
  const mix = (percent: number): string =>
    `color-mix(in srgb,${colors.hill} ${percent}%,${colors.tile})`;
  return `.t{fill:${colors.tile}}.a{fill:${mix(55)}}.b{fill:${mix(75)}}.c{fill:${colors.hill}}`;
}

function faviconHref(light: FaviconColors, dark?: FaviconColors): string {
  const style =
    palette(light) +
    (dark === undefined ? "" : `@media (prefers-color-scheme:dark){${palette(dark)}}`);
  return (
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
        `<style>${style}</style>` +
        '<rect class="t" width="32" height="32" rx="7"/><g id="hills">' +
        '<path class="a" d="M17 20c1.5-2.5 3-4.5 4-6 1.2-2 1.8-5 4.5-5 2 0 2.5 2.5 3 4.5.3 1.5.5 3.5.5 6.5z"/>' +
        '<path class="b" d="M8.5 20c1.5-2 2.5-4.5 3.2-7C12.8 9 14 6 17 6s4 6.5 5 6.5c1.5 0 2.5 3.5 3 7.5z"/>' +
        '<path class="c" d="M3 20C3 15 5 10 8 10c2.5 0 2.5 4 3.5 4 1.5 0 3 3 4.5 6z"/></g>' +
        '<use href="#hills" transform="matrix(1 0 0 -.4 0 30)" opacity=".35"/></svg>',
    )
  );
}

/** The embedded icon: no page colors, so the default theme in the browser's scheme. */
export const DEFAULT_FAVICON_HREF = faviconHref(DEFAULT_LIGHT, DEFAULT_DARK);

/**
 * A computed color value written into the icon's `<style>`. It admits every CSS color syntax and
 * nothing that could close the declaration, the rule or the element. A value the browser cannot
 * paint leaves that shape unfilled; the icon is cosmetic.
 */
const COLOR_VALUE = /^[#\w\s().,%/+-]+$/u;

function pageColor(style: CSSStyleDeclaration, property: string): string | undefined {
  const value = style.getPropertyValue(property).trim();
  return value !== "" && COLOR_VALUE.test(value) ? value : undefined;
}

/** The icon for the page's current colors, or the embedded one when it declares none. */
export function themedFaviconHref(document: Document): string {
  const view = document.defaultView;
  if (typeof view?.getComputedStyle !== "function") return DEFAULT_FAVICON_HREF;
  const style = view.getComputedStyle(document.documentElement);
  const tile = pageColor(style, "--primary-foreground");
  const hill = pageColor(style, "--primary");
  return tile === undefined || hill === undefined
    ? DEFAULT_FAVICON_HREF
    : faviconHref({ tile, hill });
}

function followSafely(document: Document): void {
  try {
    const link = document.querySelector(`link[${DEFAULT_FAVICON_ATTRIBUTE}]`);
    if (link === null) return;
    const href = themedFaviconHref(document);
    if (link.getAttribute("href") !== href) link.setAttribute("href", href);
    relayFavicon(document);
  } catch {
    // The page keeps the icon it has.
  }
}

/**
 * In a karstbox frame (`data-karstbox` names the launcher's origin), post the shell's icon to the
 * launcher: `{ type: "host-karstbox", action: "favicon", href }`. It needs no bridge binding; the
 * icon carries no authority. Call again once the origin is recorded.
 */
export function relayFavicon(document: Document): void {
  try {
    const view = document.defaultView;
    const pageOrigin = readKarstboxPageOrigin(document);
    if (view === null || view.parent === view || pageOrigin === null) return;
    const href = document.querySelector(`link[${DEFAULT_FAVICON_ATTRIBUTE}]`)?.getAttribute("href");
    if (href == null) return;
    view.parent.postMessage({ type: KARSTBOX_MESSAGE_TYPE, action: "favicon", href }, pageOrigin);
  } catch {
    // The launcher keeps the icon it has.
  }
}

/** Keep the shell's icon in the page's colors for the page's lifetime. Call before the first apply. */
export function followThemeFavicon(document: Document): void {
  try {
    document.addEventListener(COLOR_MODE_EVENT, () => followSafely(document));
  } catch {
    // The embedded icon stays.
  }
}

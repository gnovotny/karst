// What the launcher document preloads for the launcher view (`page-view-build.ts`). Without it the
// view's loads start only after the page configuration and then one import level at a time, with
// its stylesheets and DM Sans after all of them: on a first visit the static screen showed for
// about 2.6 s. Image assembly writes the list beside the view; the launcher document of a page
// build whose configuration names that image carries it as preload links.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The view's file in the image tree, served at `<imageBase><version>/host/page-view.js`. */
export const PAGE_VIEW_FILE = "host/page-view.js";
/** The list in the image tree, beside the view. */
export const PAGE_VIEW_PRELOAD_FILE = "host/page-view-preload.json";

export interface PageViewPreload {
  /** The view's static release imports and theirs, breadth first: `/m/r/` URLs. */
  readonly modules: readonly string[];
  /** The stylesheets the view links (`PageViewBindings.stylesheets`). */
  readonly stylesheets: readonly string[];
  /** The DM Sans face the view's first render waits for: the Latin subset's shell font URL. */
  readonly font: string;
}

const RELEASE_MODULE_ROOT = "/m/r/";
const SHELL_STYLESHEET_URL = /^\/__karst\/project\/shell\/stylesheet\/b3:([0-9a-f]{32})$/u;
/** A static import or re-export of a release module; `import("…")` does not match. */
const STATIC_RELEASE_IMPORT = /\b(?:from|import)\s*"(\/m\/r\/b3-[0-9a-f]{32}\.js)"/gu;
const FONT_FACE = /@font-face\s*\{([^}]*)\}/gu;
const SHELL_FONT_URL = /url\(\s*"?(\/__karst\/project\/shell\/font\/b3:[0-9a-f]{32})"?\s*\)/u;

/**
 * The view's preloads: its static module graph read from the release library directory
 * (`b3-<hex>.js`), its stylesheets, and the one `"DM Sans Variable"` face whose unicode range
 * starts at U+0000 in those stylesheets as the shell asset directory holds them
 * (`project.<hex>.css`). A missing module or stylesheet, or not exactly one such face, fails the
 * build.
 */
export async function pageViewPreload(
  view: Uint8Array,
  stylesheets: readonly string[],
  releaseLibrary: string,
  shellAssets: string,
): Promise<PageViewPreload> {
  const modules: string[] = [];
  const seen = new Set<string>();
  const visit = (code: string): void => {
    for (const [, url] of code.matchAll(STATIC_RELEASE_IMPORT)) {
      if (seen.has(url!)) continue;
      seen.add(url!);
      modules.push(url!);
    }
  };
  visit(new TextDecoder().decode(view));
  for (let index = 0; index < modules.length; index++) {
    const name = modules[index]!.slice(RELEASE_MODULE_ROOT.length);
    visit(await readFile(join(releaseLibrary, name), "utf8"));
  }
  const fonts: string[] = [];
  for (const url of stylesheets) {
    const hex = SHELL_STYLESHEET_URL.exec(url)?.[1];
    if (hex === undefined) throw new TypeError(`page view stylesheet is not a shell path: ${url}`);
    const css = await readFile(join(shellAssets, `project.${hex}.css`), "utf8");
    for (const [, face] of css.matchAll(FONT_FACE)) {
      if (!/font-family:\s*"DM Sans Variable"/u.test(face!)) continue;
      if (!/unicode-range:\s*U\+0000-/u.test(face!)) continue;
      const font = SHELL_FONT_URL.exec(face!)?.[1];
      if (font !== undefined) fonts.push(font);
    }
  }
  if (fonts.length !== 1)
    throw new Error(`page view stylesheets hold ${fonts.length} Latin DM Sans faces, not 1`);
  return { modules, stylesheets: [...stylesheets], font: fonts[0]! };
}

/**
 * The launcher document's preload links for the image at `imageDir`, whose view is served at
 * `viewUrl`: the view and its modules at low fetch priority, its stylesheets (preloaded, not applied: the static screen
 * keeps `page.css` until the view links them) and its font, fetched in CORS mode as `@font-face`
 * fetches it.
 */
export async function pageViewPreloadLinks(imageDir: string, viewUrl: string): Promise<string> {
  const preload = JSON.parse(
    await readFile(join(imageDir, PAGE_VIEW_PRELOAD_FILE), "utf8"),
  ) as PageViewPreload;
  return [
    // Low priority: on HTTP/1.1 (six connections per host) the view's modules would otherwise
    // queue the page's own modules and `config.json`, which decide when the view can mount.
    ...[viewUrl, ...preload.modules].map(
      (url) => `<link rel="modulepreload" href="${url}" fetchpriority="low" />`,
    ),
    ...preload.stylesheets.map((url) => `<link rel="preload" as="style" href="${url}" />`),
    `<link rel="preload" as="font" type="font/woff2" href="${preload.font}" crossorigin />`,
  ]
    .map((link) => `    ${link}\n`)
    .join("");
}

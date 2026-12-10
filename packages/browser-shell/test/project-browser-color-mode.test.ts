// @vitest-environment jsdom
/**
 * The page shell applies the app's color mode (`project-color-mode.ts`) at start, Helm or not, and
 * again in the next frame after a project stylesheet change (`project-document-host.ts`). jsdom has
 * no `adoptedStyleSheets`, so the injected sheet host reflects the adopted sheets into one
 * `<style>` element, which the computed `--karst-color-mode` then reads.
 */
import { asStyleRevisionId } from "@karst/client-runtime/style-revision";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startProjectColorMode } from "../src/project-color-mode";
import {
  DEFAULT_FAVICON_ATTRIBUTE,
  DEFAULT_FAVICON_HREF,
  relayFavicon,
} from "../src/project-favicon";
import {
  beginProjectDocumentStyleActivation,
  projectDocumentHost,
  type AdoptedSheetsHost,
  type PreparedProjectStyle,
  type ProjectStyleSheetLike,
} from "../src/project-document-host";

const CHOICE_KEY = "karst.color-mode";
const DEFAULT_KEY = "karst.color-mode.project-default";

type CssSheet = ProjectStyleSheetLike & { readonly css: string };

function prepared(digit: string, css: string): PreparedProjectStyle {
  const sheet: CssSheet = { css, replaceSync: () => undefined };
  return {
    styleId: asStyleRevisionId(`b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`),
    sheet,
  };
}

/** Adopted sheets whose CSS the document's cascade sees. */
function reflectedSheets(): AdoptedSheetsHost {
  const style = document.createElement("style");
  document.head.append(style);
  let sheets: readonly ProjectStyleSheetLike[] = [];
  return {
    get adoptedStyleSheets() {
      return sheets;
    },
    set adoptedStyleSheets(next) {
      sheets = next;
      style.textContent = next.map((sheet) => (sheet as CssSheet).css).join("\n");
    },
  };
}

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));
const isDark = (): boolean => document.documentElement.classList.contains("dark");

beforeEach(() => {
  localStorage.clear();
  document.head.replaceChildren();
  document.body.replaceChildren();
  document.documentElement.className = "";
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the page shell applies the app's color mode", () => {
  it("applies the remembered project default at start and follows another tab's choice", () => {
    localStorage.setItem(DEFAULT_KEY, "dark");
    startProjectColorMode(document);
    expect(isDark()).toBe(true);

    localStorage.setItem(CHOICE_KEY, "light");
    window.dispatchEvent(new StorageEvent("storage", { key: CHOICE_KEY }));
    expect(isDark()).toBe(false);
  });

  it("never stops the document start, even on a view without events or styles", () => {
    const bare = new Proxy(document, {
      get: (target, key) => (key === "defaultView" ? {} : Reflect.get(target, key, target)),
    });
    expect(() => startProjectColorMode(bare)).not.toThrow();
  });

  it("reads a server-rendered document's stylesheet once it loads", () => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.setAttribute("data-release-stylesheet", "");
    document.head.append(link);
    startProjectColorMode(document);
    expect(isDark()).toBe(false);

    const declared = document.createElement("style");
    declared.textContent = ":root { --karst-color-mode: dark; }";
    document.head.append(declared);
    link.dispatchEvent(new Event("load"));
    expect(isDark()).toBe(true);
    expect(localStorage.getItem(DEFAULT_KEY)).toBe("dark");
  });

  it("reapplies once in the next frame after a stylesheet change, and not for an unchanged one", async () => {
    const sheets = reflectedSheets();
    const main = document.createElement("main");
    document.body.append(main);
    const first = prepared("1", ":root { --karst-color-mode: system; }");
    const accepted = projectDocumentHost({
      document,
      container: main,
      style: first,
      adoptedSheetsHost: () => sheets,
    });
    if (!accepted.ok) throw new Error(accepted.diagnostic.message);
    await nextFrame();
    expect(isDark()).toBe(false);
    const reads = vi.spyOn(window, "getComputedStyle");

    // A delivered stylesheet (here a preview, rolled back below) sets the default.
    const begun = beginProjectDocumentStyleActivation(
      accepted.host,
      prepared("2", ":root { --karst-color-mode: dark; }"),
    );
    if (!begun.ok) throw new Error(begun.diagnostic.message);
    expect(reads).not.toHaveBeenCalled();
    await nextFrame();
    expect(isDark()).toBe(true);
    expect(reads).toHaveBeenCalledTimes(1);

    expect(begun.activation.rollback().ok).toBe(true);
    await nextFrame();
    expect(isDark()).toBe(false);
    expect(reads).toHaveBeenCalledTimes(2);

    // The installed sheet again: the adopted list is unchanged, so nothing is read.
    const same = beginProjectDocumentStyleActivation(accepted.host, first);
    if (!same.ok) throw new Error(same.diagnostic.message);
    await nextFrame();
    expect(reads).toHaveBeenCalledTimes(2);
  });
});

describe("the page shell draws the default favicon in the page's theme colors", () => {
  const THEME =
    ":root { --primary: #112233; --primary-foreground: #ddeeff; }" +
    " .dark { --primary: #eeeeee; --primary-foreground: #111111; }";

  function icon(): HTMLLinkElement {
    const link = document.createElement("link");
    link.rel = "icon";
    link.setAttribute(DEFAULT_FAVICON_ATTRIBUTE, "");
    link.href = DEFAULT_FAVICON_HREF;
    document.head.append(link);
    return link;
  }
  const svg = (link: HTMLLinkElement): string =>
    decodeURIComponent(link.getAttribute("href")!.slice("data:image/svg+xml,".length));

  it("keeps the embedded icon, light and dark by the browser's scheme, while the page declares no colors", () => {
    const link = icon();
    startProjectColorMode(document);
    expect(link.getAttribute("href")).toBe(DEFAULT_FAVICON_HREF);
    expect(svg(link)).toContain("@media (prefers-color-scheme:dark)");
  });

  it("follows the theme's colors and the page's mode, not the browser's scheme", () => {
    const link = icon();
    const theme = document.createElement("style");
    theme.textContent = THEME;
    document.head.append(theme);
    startProjectColorMode(document);
    expect(svg(link)).toContain(".t{fill:#ddeeff}");
    expect(svg(link)).toContain(".c{fill:#112233}");
    expect(svg(link)).toContain(".b{fill:color-mix(in srgb,#112233 75%,#ddeeff)}");
    expect(svg(link)).not.toContain("prefers-color-scheme");

    localStorage.setItem(CHOICE_KEY, "dark");
    window.dispatchEvent(new StorageEvent("storage", { key: CHOICE_KEY }));
    expect(svg(link)).toContain(".t{fill:#111111}");

    theme.remove();
    localStorage.setItem(CHOICE_KEY, "light");
    window.dispatchEvent(new StorageEvent("storage", { key: CHOICE_KEY }));
    expect(link.getAttribute("href")).toBe(DEFAULT_FAVICON_HREF);
  });

  it("in a karstbox frame, posts each icon to the launcher, once the launcher's origin is recorded", () => {
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const framed = frame.contentDocument!;
    const link = framed.createElement("link");
    link.rel = "icon";
    link.setAttribute(DEFAULT_FAVICON_ATTRIBUTE, "");
    link.href = DEFAULT_FAVICON_HREF;
    framed.head.append(link);
    // jsdom's frame parent is its own window object, not vitest's `window` global.
    const posted = vi
      .spyOn(frame.contentWindow!.parent, "postMessage")
      .mockImplementation(() => undefined);
    try {
      startProjectColorMode(framed);
      expect(posted).not.toHaveBeenCalled();
      framed.documentElement.setAttribute("data-karstbox", "https://karstbox.test");
      relayFavicon(framed);
      expect(posted).toHaveBeenLastCalledWith(
        { type: "host-karstbox", action: "favicon", href: DEFAULT_FAVICON_HREF },
        "https://karstbox.test",
      );
      const theme = framed.createElement("style");
      theme.textContent = THEME;
      framed.head.append(theme);
      localStorage.setItem(CHOICE_KEY, "dark");
      frame.contentWindow!.dispatchEvent(new StorageEvent("storage", { key: CHOICE_KEY }));
      expect(posted).toHaveBeenLastCalledWith(
        { type: "host-karstbox", action: "favicon", href: link.getAttribute("href") },
        "https://karstbox.test",
      );
      expect(svg(link)).toContain(".t{fill:#111111}");
    } finally {
      posted.mockRestore();
      frame.remove();
    }
  });

  it("is the karstbox launcher's icon until the frame posts its own", async () => {
    const launcher = await readFile(
      join(dirname(fileURLToPath(import.meta.url)), "../../browser-runtime/web/index.html"),
      "utf8",
    );
    expect(launcher).toContain(`href="${DEFAULT_FAVICON_HREF}"`);
  });

  it("refuses a value that could leave its declaration, and leaves an app's own icon alone", () => {
    const link = icon();
    const own = document.createElement("link");
    own.rel = "icon";
    own.href = "/icon.png";
    document.head.append(own);
    const theme = document.createElement("style");
    // A valid custom property: a string token may hold any text, here a tag that would end the icon.
    theme.textContent = ':root { --primary: "</style><x"; --primary-foreground: white; }';
    document.head.append(theme);
    startProjectColorMode(document);
    expect(link.getAttribute("href")).toBe(DEFAULT_FAVICON_HREF);
    expect(own.getAttribute("href")).toBe("/icon.png");
  });
});

// @vitest-environment jsdom
/**
 * The app's light/dark mode (`src/color-mode.ts`): resolution, applying it as `.dark` on `<html>`,
 * the computed project default and the one remembered for loads before a stylesheet, a choice
 * storage refuses, and reapplication on another tab's choice and a system scheme change. The
 * app-facing `colorMode` / `setColorMode` (`src/solid/color-mode.ts`) ride on it.
 */
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyColorMode,
  COLOR_MODE_EVENT,
  resolveColorMode,
  setColorModeChoice,
  watchColorMode,
} from "../src/color-mode";
import { colorMode, setColorMode } from "../src/solid/color-mode";

const CHOICE_KEY = "karst.color-mode";
const DEFAULT_KEY = "karst.color-mode.project-default";

/** jsdom has no `matchMedia`: one query object whose `matches` the test flips. */
function systemScheme(dark: boolean): { set(next: boolean): void } {
  const query = Object.assign(new EventTarget(), { matches: dark });
  window.matchMedia = (() => query) as unknown as typeof window.matchMedia;
  return {
    set(next) {
      query.matches = next;
      query.dispatchEvent(new Event("change"));
    },
  };
}

/** The installed project stylesheet, as the computed `--karst-color-mode` on `<html>` sees it. */
function projectSheet(css: string | undefined): void {
  document.head.querySelector("style[data-project]")?.remove();
  if (css === undefined) return;
  const style = document.createElement("style");
  style.dataset.project = "";
  style.textContent = css;
  document.head.append(style);
}

/** The catalog theme's declaration, then a project's own. */
const CATALOG_DEFAULT = ":root { --karst-color-mode: system; }";

const isDark = (): boolean => document.documentElement.classList.contains("dark");

beforeEach(() => {
  localStorage.clear();
  document.head.replaceChildren();
  document.documentElement.className = "";
  Reflect.deleteProperty(document, Symbol.for("karst.color-mode.unkept-choice"));
});

afterEach(() => {
  Reflect.deleteProperty(window, "matchMedia");
  vi.restoreAllMocks();
});

describe("color mode resolution", () => {
  it("takes the browser choice, else the project default, else the system scheme", () => {
    expect(resolveColorMode(undefined, undefined, true)).toBe("dark");
    expect(resolveColorMode(undefined, undefined, false)).toBe("light");
    expect(resolveColorMode(undefined, "dark", false)).toBe("dark");
    expect(resolveColorMode(undefined, "system", true)).toBe("dark");
    expect(resolveColorMode("light", "dark", true)).toBe("light");
    expect(resolveColorMode("system", "light", true)).toBe("dark");
  });
});

describe("applying the color mode", () => {
  it("turns the page dark under a dark system scheme with nothing stored", () => {
    systemScheme(true);
    expect(applyColorMode(document)).toBe("dark");
    expect(isDark()).toBe(true);
  });

  it("reads the project default from the page, remembering it only for loads before a stylesheet", () => {
    systemScheme(false);
    projectSheet(`${CATALOG_DEFAULT}\n:root { --karst-color-mode: dark; }`);
    expect(applyColorMode(document)).toBe("dark");
    expect(localStorage.getItem(DEFAULT_KEY)).toBe("dark");

    // A later load before its stylesheet arrives: the remembered default applies.
    projectSheet(undefined);
    document.documentElement.className = "";
    expect(applyColorMode(document)).toBe("dark");

    // The project drops its declaration: the catalog theme's `system` follows the scheme.
    projectSheet(CATALOG_DEFAULT);
    expect(applyColorMode(document)).toBe("light");
    expect(localStorage.getItem(DEFAULT_KEY)).toBe("system");
  });

  it("prefers the page's own stylesheet over a default remembered from another page", () => {
    systemScheme(false);
    localStorage.setItem(DEFAULT_KEY, "dark");
    projectSheet(CATALOG_DEFAULT);
    const stop = watchColorMode(document);
    window.dispatchEvent(new StorageEvent("storage", { key: CHOICE_KEY }));
    expect(isDark()).toBe(false);
    setColorModeChoice(document, undefined);
    expect(isDark()).toBe(false);
    stop();
  });

  it("keeps a browser choice over the project default and returns to it when cleared", () => {
    systemScheme(false);
    projectSheet(":root { --karst-color-mode: dark; }");

    expect(setColorModeChoice(document, "light")).toBe("light");
    expect(isDark()).toBe(false);
    expect(localStorage.getItem(CHOICE_KEY)).toBe("light");

    expect(setColorModeChoice(document, undefined)).toBe("dark");
    expect(isDark()).toBe(true);
    expect(localStorage.getItem(CHOICE_KEY)).toBeNull();
  });

  it.each([
    [
      "a refused write",
      () => {
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
          throw new DOMException("full", "QuotaExceededError");
        });
      },
    ],
    [
      "blocked storage",
      () => {
        vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
          throw new DOMException("blocked", "SecurityError");
        });
      },
    ],
  ])("holds a choice for the page's lifetime under %s", (_, refuse) => {
    const scheme = systemScheme(false);
    refuse();
    const stop = watchColorMode(document);
    setColorMode("dark");
    expect(isDark()).toBe(true);
    // Every later reapplication, from any copy of the module, keeps it.
    scheme.set(true);
    scheme.set(false);
    expect(isDark()).toBe(true);
    expect(applyColorMode(document)).toBe("dark");
    setColorMode(null);
    expect(isDark()).toBe(false);
    stop();
  });
});

describe("reapplying the color mode", () => {
  it("follows another tab's choice and the system scheme until stopped", () => {
    const scheme = systemScheme(false);
    const stop = watchColorMode(document);
    applyColorMode(document);
    expect(isDark()).toBe(false);

    // Another tab stores a choice; this tab hears it as a storage event.
    localStorage.setItem(CHOICE_KEY, "dark");
    window.dispatchEvent(new StorageEvent("storage", { key: "unrelated" }));
    expect(isDark()).toBe(false);
    window.dispatchEvent(new StorageEvent("storage", { key: CHOICE_KEY }));
    expect(isDark()).toBe(true);

    // Back to the system scheme, which then turns dark and light.
    localStorage.removeItem(CHOICE_KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(isDark()).toBe(false);
    scheme.set(true);
    expect(isDark()).toBe(true);
    scheme.set(false);
    expect(isDark()).toBe(false);

    stop();
    scheme.set(true);
    expect(isDark()).toBe(false);
  });

  it("tells the page after every apply, so readers of the mode and the sheets read again", () => {
    systemScheme(false);
    let heard = 0;
    const listener = (): void => {
      heard += 1;
    };
    document.addEventListener(COLOR_MODE_EVENT, listener);
    applyColorMode(document);
    setColorModeChoice(document, "dark");
    document.removeEventListener(COLOR_MODE_EVENT, listener);
    expect(heard).toBe(2);
  });

  it("starts nothing on a view without events or media queries", () => {
    const view = {} as Window;
    const bare = new Proxy(document, {
      get: (target, key) => (key === "defaultView" ? view : Reflect.get(target, key, target)),
    });
    expect(() => watchColorMode(bare)()).not.toThrow();
    expect(applyColorMode(bare)).toBe("light");
  });
});

describe("colorMode and setColorMode", () => {
  it("reads the shown mode reactively and keeps this browser's choice", async () => {
    systemScheme(false);
    applyColorMode(document);
    expect(colorMode()).toBe("light");

    setColorMode("dark");
    expect(localStorage.getItem(CHOICE_KEY)).toBe("dark");
    expect(isDark()).toBe(true);
    // The accessor follows the page's mark through a MutationObserver, a microtask later.
    await Promise.resolve();
    flush();
    expect(colorMode()).toBe("dark");

    setColorMode(null);
    expect(localStorage.getItem(CHOICE_KEY)).toBeNull();
    await Promise.resolve();
    flush();
    expect(colorMode()).toBe("light");
  });
});

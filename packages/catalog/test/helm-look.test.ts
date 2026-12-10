// @vitest-environment jsdom
/**
 * Helm's look (`src/helm-look/helm-look.js`): the look a Studio choice and the application's give,
 * the one stored for a page with no application (the launcher), and following it there.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  helmLook,
  storedHelmLook,
  watchStoredHelmLook,
  type HelmAppearance,
} from "../src/helm-look/helm-look.js";

const follow = (mode: HelmAppearance["mode"]): HelmAppearance => ({ mode, palette: "follow-app" });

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

const storage = (entries: Record<string, string>) => ({
  getItem: (key: string) => entries[key] ?? null,
});

afterEach(() => {
  localStorage.clear();
  Reflect.deleteProperty(window, "matchMedia");
});

describe("helm look", () => {
  it("takes the mode from the choice, the system or the application", () => {
    expect(helmLook(follow("dark"), false, false, null).mode).toBe("dark");
    expect(helmLook(follow("light"), true, true, null).mode).toBe("light");
    expect(helmLook(follow("system"), true, false, null).mode).toBe("dark");
    expect(helmLook(follow("application"), true, false, null).mode).toBe("light");
  });

  it("shows its own palette, else the application's; default is the starter's values", () => {
    expect(helmLook(follow("dark"), false, false, "mono").palette).toBe("mono");
    expect(helmLook({ mode: "dark", palette: "violet-bloom" }, false, false, "mono").palette).toBe(
      "violet-bloom",
    );
    expect(helmLook({ mode: "dark", palette: "default" }, false, false, "mono").palette).toBe(
      "default",
    );
    expect(helmLook(follow("dark"), false, false, "default").palette).toBeNull();
    expect(helmLook(follow("dark"), false, false, null).palette).toBeNull();
  });
});

describe("the stored look", () => {
  it("follows the system in the starter's values before any choice or application", () => {
    expect(storedHelmLook(storage({}), true)).toEqual({ mode: "dark", palette: null });
    expect(storedHelmLook(undefined, false)).toEqual({ mode: "light", palette: null });
  });

  it("follows the application's last look by default", () => {
    const last = storage({ "karst.helm.app-mode": "dark", "karst.helm.app-theme": "mocha-mousse" });
    expect(storedHelmLook(last, false)).toEqual({ mode: "dark", palette: "mocha-mousse" });
  });

  it("keeps Studio's own choice over the application's", () => {
    const chosen = storage({
      "karst.helm.mode": "light",
      "karst.helm.palette": "violet-bloom",
      "karst.helm.app-mode": "dark",
      "karst.helm.app-theme": "mocha-mousse",
    });
    expect(storedHelmLook(chosen, true)).toEqual({ mode: "light", palette: "violet-bloom" });
    const system = storage({ "karst.helm.mode": "system", "karst.helm.app-mode": "light" });
    expect(storedHelmLook(system, true).mode).toBe("dark");
  });

  it("reads storage that refuses as empty", () => {
    const refusing = {
      getItem: () => {
        throw new Error("SecurityError");
      },
    };
    expect(storedHelmLook(refusing, true)).toEqual({ mode: "dark", palette: null });
  });
});

describe("watching the stored look", () => {
  it("shows it on the root, follows another document's change and the system, and stops", () => {
    const scheme = systemScheme(false);
    const root = document.documentElement;
    const stop = watchStoredHelmLook(document);
    expect(root.hasAttribute("data-helm-shell")).toBe(true);
    expect(root.getAttribute("data-helm-theme")).toBe("light");
    expect(root.hasAttribute("data-kb-theme")).toBe(false);

    scheme.set(true);
    expect(root.getAttribute("data-helm-theme")).toBe("dark");
    expect(root.getAttribute("data-kb-theme")).toBe("dark");

    // Helm in the project frame records the application's look.
    localStorage.setItem("karst.helm.app-mode", "light");
    localStorage.setItem("karst.helm.app-theme", "mono");
    window.dispatchEvent(new StorageEvent("storage", { key: "karst.helm.app-theme" }));
    expect(root.getAttribute("data-helm-theme")).toBe("light");
    expect(root.getAttribute("data-helm-palette")).toBe("mono");

    // Another key changes nothing.
    localStorage.setItem("karst.helm.mode", "dark");
    window.dispatchEvent(new StorageEvent("storage", { key: "karst.other" }));
    expect(root.getAttribute("data-helm-theme")).toBe("light");

    stop();
    expect(root.hasAttribute("data-helm-shell")).toBe(false);
    expect(root.hasAttribute("data-helm-palette")).toBe(false);
    // The mode last shown stays for the page's own stylesheet.
    expect(root.getAttribute("data-helm-theme")).toBe("light");
    scheme.set(false);
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(root.getAttribute("data-helm-theme")).toBe("light");
    root.removeAttribute("data-helm-theme");
  });
});

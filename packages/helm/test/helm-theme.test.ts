// @vitest-environment jsdom
// Helm's appearance: what it forces on Helm's aside, and that it stays there.
import { createRoot, flush } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";
import { applyColorMode } from "@karst/catalog/color-mode";
import {
  carriesDarkMark,
  createHelmAppearance,
  helmAppearanceOf,
  helmOverride,
  ownHelmPalette,
  readHelmAppearance,
  setHelmAppearance,
} from "../src/panel/helm-theme";
import { ownHelmMode, writeHelmLook, type HelmAppearance } from "@karst/catalog/helm-look";

afterEach(() => {
  document.documentElement.className = "";
});

const follow = (mode: HelmAppearance["mode"]): HelmAppearance => ({ mode, palette: "follow-app" });

describe("helm override", () => {
  test("nothing is forced while the page already is the wanted mode and the palette follows", () => {
    expect(helmOverride(follow("light"), false, false, "")).toBeNull();
    expect(helmOverride(follow("dark"), false, true, "")).toBeNull();
    expect(helmOverride(follow("system"), false, false, "")).toBeNull();
    expect(helmOverride(follow("system"), true, true, "")).toBeNull();
  });

  test("a chosen mode the page does not have is forced, whatever the system says", () => {
    expect(helmOverride(follow("dark"), false, false, "")).toEqual({ mode: "dark", palette: null });
    expect(helmOverride(follow("dark"), true, false, "")).toEqual({ mode: "dark", palette: null });
    expect(helmOverride(follow("light"), true, true, "")).toEqual({ mode: "light", palette: null });
    expect(helmOverride(follow("light"), false, true, "")).toEqual({
      mode: "light",
      palette: null,
    });
  });

  test("system follows the system, not the page", () => {
    expect(helmOverride(follow("system"), true, false, "")).toEqual({
      mode: "dark",
      palette: null,
    });
    expect(helmOverride(follow("system"), false, true, "")).toEqual({
      mode: "light",
      palette: null,
    });
  });

  test("following the application in both forces nothing, whatever the system and page say", () => {
    expect(helmOverride(follow("application"), true, false, "")).toBeNull();
    expect(helmOverride(follow("application"), false, true, "")).toBeNull();
  });

  test("a palette of Helm's own always forces, in the mode Helm shows", () => {
    expect(helmOverride({ mode: "application", palette: "mono" }, false, true, "")).toEqual({
      mode: "dark",
      palette: "mono",
    });
    expect(helmOverride({ mode: "application", palette: "default" }, true, false, "")).toEqual({
      mode: "light",
      palette: "default",
    });
    expect(helmOverride({ mode: "system", palette: "mono" }, true, false, "")).toEqual({
      mode: "dark",
      palette: "mono",
    });
    expect(helmOverride({ mode: "light", palette: "mono" }, true, true, "")).toEqual({
      mode: "light",
      palette: "mono",
    });
  });

  test("following in a forced mode shows the application's theme; its own theme in the page's mode needs no mark", () => {
    // Only its colors: the fonts and radius stay the page's, which a project may have set itself.
    expect(helmOverride(follow("dark"), false, false, "mono")).toEqual({
      mode: "dark",
      palette: "mono",
      colorsOnly: true,
    });
    // Following `default` keeps the layered starter values, so a project's own values win.
    expect(helmOverride(follow("light"), false, true, "default")).toEqual({
      mode: "light",
      palette: null,
    });
    expect(helmOverride({ mode: "light", palette: "default" }, false, true, "default")).toEqual({
      mode: "light",
      palette: "default",
    });
    expect(helmOverride({ mode: "application", palette: "default" }, false, true, "default")).toBe(
      null,
    );
    // An unknown theme, or none before the project's stylesheet, shows the starter's values.
    expect(helmOverride(follow("dark"), false, false, "sepia")).toEqual({
      mode: "dark",
      palette: null,
    });
    expect(helmOverride(follow("application"), true, false, "mono")).toBeNull();
    expect(helmOverride({ mode: "application", palette: "mono" }, false, true, "mono")).toBeNull();
    expect(helmOverride({ mode: "dark", palette: "mono" }, false, false, "mono")).toEqual({
      mode: "dark",
      palette: "mono",
    });
    expect(
      helmOverride({ mode: "application", palette: "violet-bloom" }, false, false, "mono"),
    ).toEqual({ mode: "light", palette: "violet-bloom" });
  });

  test("a stored mode or palette that is no choice follows the application", () => {
    expect(ownHelmMode("dark")).toBe("dark");
    expect(ownHelmMode("light")).toBe("light");
    expect(ownHelmMode("system")).toBe("system");
    expect(ownHelmMode(null)).toBe("application");
    expect(ownHelmMode("sepia")).toBe("application");
    expect(ownHelmPalette("default")).toBe("default");
    expect(ownHelmPalette("violet-bloom")).toBe("violet-bloom");
    expect(ownHelmPalette(null)).toBe("follow-app");
    expect(ownHelmPalette("sepia")).toBe("follow-app");
    // A page's appearance event is owned the same way.
    expect(helmAppearanceOf(new CustomEvent("x"))).toEqual(follow("application"));
    expect(
      helmAppearanceOf(new CustomEvent("x", { detail: { mode: "dark", palette: 3 } })),
    ).toEqual(follow("dark"));
  });
});

describe("writing the override", () => {
  test("only the aside changes, and clearing leaves it as it was", () => {
    document.documentElement.className = "app-theme";
    document.body.innerHTML = '<aside data-helm-shell=""></aside><main data-app=""></main>';
    const shell = document.querySelector("aside")!;
    const page = (): string =>
      `${document.documentElement.outerHTML.split(">")[0]}|${document.body.outerHTML.split(">")[0]}|${document.querySelector("main")!.outerHTML}`;
    const before = page();

    writeHelmLook(shell, { mode: "dark", palette: null });
    expect(shell.getAttribute("data-helm-theme")).toBe("dark");
    expect(shell.getAttribute("data-kb-theme")).toBe("dark");
    expect(shell.hasAttribute("data-helm-palette")).toBe(false);
    expect(page()).toBe(before);

    writeHelmLook(shell, { mode: "light", palette: "mono" });
    expect(shell.getAttribute("data-helm-theme")).toBe("light");
    expect(shell.hasAttribute("data-kb-theme")).toBe(false);
    expect(shell.getAttribute("data-helm-palette")).toBe("mono");
    expect(page()).toBe(before);

    expect(shell.hasAttribute("data-helm-palette-colors")).toBe(false);
    writeHelmLook(shell, { mode: "light", palette: "mono", colorsOnly: true });
    expect(shell.hasAttribute("data-helm-palette-colors")).toBe(true);

    writeHelmLook(shell, null);
    expect(shell.hasAttribute("data-helm-palette-colors")).toBe(false);
    expect(shell.hasAttribute("data-helm-theme")).toBe(false);
    expect(shell.hasAttribute("data-kb-theme")).toBe(false);
    expect(shell.hasAttribute("data-helm-palette")).toBe(false);
  });

  test("the page's dark marks are the ones the catalog theme selects", () => {
    const element = document.createElement("div");
    expect(carriesDarkMark(element)).toBe(false);
    element.classList.add("dark");
    expect(carriesDarkMark(element)).toBe(true);
    element.classList.remove("dark");
    element.setAttribute("data-kb-theme", "dark");
    expect(carriesDarkMark(element)).toBe(true);
    element.setAttribute("data-kb-theme", "light");
    expect(carriesDarkMark(element)).toBe(false);
  });
});

describe("the choice on a page", () => {
  afterEach(() => {
    localStorage.removeItem("karst.helm.mode");
    document.documentElement.style.removeProperty("--karst-theme");
    localStorage.removeItem("karst.helm.palette");
    localStorage.removeItem("karst.helm.app-mode");
    localStorage.removeItem("karst.helm.app-theme");
    Reflect.deleteProperty(window, "matchMedia");
  });

  function page(systemDark: boolean) {
    const listeners = new Set<() => void>();
    const scheme = {
      matches: systemDark,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    };
    Object.defineProperty(window, "matchMedia", { configurable: true, value: () => scheme });
    document.body.innerHTML = "<aside data-helm-shell></aside>";
    const shell = document.querySelector("aside")!;
    return createRoot((dispose) => {
      createHelmAppearance(shell);
      flush();
      return {
        shell,
        dispose,
        choose(appearance: HelmAppearance) {
          setHelmAppearance(document, appearance);
          flush();
        },
        setSystem(dark: boolean) {
          scheme.matches = dark;
          for (const listener of listeners) listener();
          flush();
        },
      };
    });
  }

  test("a choice from Settings reaches the aside, is kept for the next page and follows the page and the system", async () => {
    const first = page(false);
    expect(readHelmAppearance()).toEqual(follow("application"));
    expect(first.shell.hasAttribute("data-helm-theme")).toBe(false);

    // By default the system changes nothing; once chosen, it does.
    first.setSystem(true);
    expect(first.shell.hasAttribute("data-helm-theme")).toBe(false);
    first.choose(follow("system"));
    expect(first.shell.getAttribute("data-helm-theme")).toBe("dark");

    // The application turns dark too: Helm takes the application's values again.
    document.documentElement.classList.add("dark");
    await Promise.resolve();
    flush();
    expect(first.shell.hasAttribute("data-helm-theme")).toBe(false);
    expect(document.documentElement.className).toBe("dark");

    first.choose({ mode: "light", palette: "violet-bloom" });
    expect(first.shell.getAttribute("data-helm-theme")).toBe("light");
    expect(first.shell.getAttribute("data-helm-palette")).toBe("violet-bloom");
    // <html> carries the same marks for Helm's overlays, the dock and the resize handle, and never
    // the mark that turns the application dark.
    const root = document.documentElement;
    expect(root.getAttribute("data-helm-theme")).toBe("light");
    expect(root.getAttribute("data-helm-palette")).toBe("violet-bloom");
    first.choose({ mode: "dark", palette: "mono" });
    expect(first.shell.getAttribute("data-helm-palette")).toBe("mono");
    expect(root.getAttribute("data-helm-palette")).toBe("mono");
    expect(root.hasAttribute("data-kb-theme")).toBe(false);
    first.choose({ mode: "light", palette: "violet-bloom" });
    first.dispose();
    expect(root.hasAttribute("data-helm-theme")).toBe(false);
    expect(root.hasAttribute("data-helm-palette")).toBe(false);
    expect(first.shell.hasAttribute("data-helm-theme")).toBe(false);
    expect(first.shell.hasAttribute("data-helm-palette")).toBe(false);

    const next = page(false);
    expect(readHelmAppearance()).toEqual({ mode: "light", palette: "violet-bloom" });
    expect(next.shell.getAttribute("data-helm-theme")).toBe("light");
    expect(next.shell.getAttribute("data-helm-palette")).toBe("violet-bloom");
    next.dispose();
  });

  test("a forced mode follows the application's theme, read again when the page applies its mode", () => {
    const helm = page(false);
    helm.choose(follow("dark"));
    expect(helm.shell.hasAttribute("data-helm-palette")).toBe(false);
    // A stylesheet importing a catalog theme arrives; the shell reapplies the color mode.
    document.documentElement.style.setProperty("--karst-theme", "violet-bloom");
    expect(helm.shell.hasAttribute("data-helm-palette")).toBe(false);
    applyColorMode(document);
    flush();
    expect(helm.shell.getAttribute("data-helm-palette")).toBe("violet-bloom");
    expect(helm.shell.getAttribute("data-helm-theme")).toBe("dark");
    const root = document.documentElement;
    expect(helm.shell.hasAttribute("data-helm-palette-colors")).toBe(true);
    expect(root.hasAttribute("data-helm-palette-colors")).toBe(true);
    // The same palette chosen for Helm brings its fonts and radius.
    helm.choose({ mode: "dark", palette: "violet-bloom" });
    expect(helm.shell.hasAttribute("data-helm-palette-colors")).toBe(false);
    expect(root.hasAttribute("data-helm-palette-colors")).toBe(false);
    helm.choose(follow("dark"));
    helm.dispose();
    expect(root.hasAttribute("data-helm-palette-colors")).toBe(false);
  });

  test("the application's look is recorded for the launcher, its theme once a stylesheet names one", async () => {
    const helm = page(false);
    expect(localStorage.getItem("karst.helm.app-mode")).toBe("light");
    // No project stylesheet yet: no theme is known.
    expect(localStorage.getItem("karst.helm.app-theme")).toBeNull();
    document.documentElement.style.setProperty("--karst-theme", "violet-bloom");
    applyColorMode(document);
    document.documentElement.classList.add("dark");
    await Promise.resolve();
    flush();
    expect(localStorage.getItem("karst.helm.app-mode")).toBe("dark");
    expect(localStorage.getItem("karst.helm.app-theme")).toBe("violet-bloom");
    // A theme that is no catalog theme shows the starter's values.
    document.documentElement.style.setProperty("--karst-theme", "own-theme");
    applyColorMode(document);
    flush();
    expect(localStorage.getItem("karst.helm.app-theme")).toBe("default");
    helm.dispose();
  });
});

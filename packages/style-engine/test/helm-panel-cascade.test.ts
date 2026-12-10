/**
 * Helm stylesheet's fallback rule, computed in Chrome.
 *
 * The shell links the frozen UI stylesheet; the document host adopts the project stylesheet,
 * and document stylesheets precede adopted ones. The panel carries starter theme values in its
 * lowest layer, so a project value for a name wins in every arrangement a project stylesheet
 * produces, and a name the project does not define keeps the starter value. Project stylesheets
 * here are compiled with the pinned Tailwind. One panel fallback fixture concatenates the
 * catalog and project CSS; the A07 cases below exercise the production composition directly.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { CATALOG_COMPONENT_CLASSES } from "@karst/catalog/component-classes";
import { hashCanonicalId } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";

import { chromium, type Browser, type Page } from "playwright";
import { compile } from "tailwindcss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../src/catalog-style-contract-value";
import { virtualTailwindLoadStylesheet } from "./support/virtual-tailwind-loader";
import {
  createColdStyleProvider,
  styleEpochForCorpus,
  type AcceptedColdStyleMaterialV1,
  type ColdStyleCorpusV1,
} from "../src/cold-style-provider";
import {
  buildColdStyleCorpus,
  createPinnedColdStyleRuntime,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "../src/cold-style-runtime";
import { styleCompileNativeAuthority } from "./native-fixture";
import { optimizeCss, OPTIMIZER_PRESET_ID } from "../src/optimizer";
import { createProgramStyleCompiler } from "../src/program-style-compiler";
import {
  CATALOG_THEME_ADMITTED_MANIFEST,
  STARTER_APP_CSS,
  STARTER_THEME_INLINE_CSS,
  STOCK_PACKAGE_CSS,
} from "./catalog-theme-fixture";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const PANEL_CSS = readFileSync(
  fileURLToPath(new URL("../../helm/src/ui-style.gen.css", import.meta.url)),
  "utf8",
);
const require = createRequire(new URL("../../karst/package.json", import.meta.url));
const TW_ANIMATE = readFileSync(require.resolve("tw-animate-css"), "utf8");

const STARTER_SIDEBAR = "oklch(0.965 0.003 264)";
const STARTER_DARK_SIDEBAR = "oklch(0.212 0.003 264)";
const PROJECT_SIDEBAR = "rgb(10, 20, 30)";
const PROJECT_DARK_SIDEBAR = "rgb(40, 50, 60)";
/** Classes the panel uses; the project uses none of them, so only the UI stylesheet emits them. */
const PANEL_CLASSES = ["bg-sidebar", "text-sidebar-foreground", "rounded-lg", "text-sm"];
/** `ChatRoot`'s default root classes (`packages/chat/src/chat.tsx`). */
const CHAT_CLASSES = ["flex", "min-w-0", "flex-col", "gap-3", "text-sm"];

async function projectStylesheet(
  css: string,
  candidates: readonly string[] = ["p-4"],
): Promise<string> {
  const compiler = await compile(
    css,
    virtualTailwindLoadStylesheet({ ...STOCK_PACKAGE_CSS, "tw-animate-css": TW_ANIMATE }),
  );
  return compiler.build([...candidates]);
}

/** The scaffold theme with its light and dark `--sidebar` values replaced. */
function scaffold(light: string, dark: string): string {
  const replaced = STARTER_THEME_INLINE_CSS.replace(
    `  --sidebar: ${STARTER_SIDEBAR};`,
    `  --sidebar: ${light};`,
  ).replace(`  --sidebar: ${STARTER_DARK_SIDEBAR};`, `  --sidebar: ${dark};`);
  if (replaced.split(light).length !== 2 || replaced.split(dark).length !== 2) {
    throw new Error("the scaffold sidebar values moved");
  }
  return replaced;
}

let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage();
  await page.route("http://panel.test/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/panel.css") {
      return route.fulfill({ status: 200, contentType: "text/css", body: PANEL_CSS });
    }
    return route.fulfill({
      status: 200,
      contentType: "text/html",
      body:
        '<!doctype html><html><head><link rel="stylesheet" href="/panel.css"></head><body>' +
        '<div data-project-application><h1 id="project-heading">Project</h1><button id="project-button">Go</button>' +
        // A chat root in the application page (`ChatRoot`), inside a project card.
        '<div class="card"><section data-chat id="chat" class="' +
        CHAT_CLASSES.join(" ") +
        '"><h2 id="chat-heading">Chat</h2>' +
        '<textarea id="chat-input"></textarea><button id="chat-button">Send</button></section></div></div>' +
        '<div data-helm><aside id="panel" class="' +
        PANEL_CLASSES.join(" ") +
        '">' +
        '<h2 id="panel-heading">Helm</h2><button id="panel-button">Send</button></aside></div>' +
        '<div data-history><aside class="bg-sidebar text-sm"><h2 id="history-heading">History</h2></aside></div>' +
        "</body></html>",
    });
  });
  await page.goto("http://panel.test/");
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

interface Observed {
  readonly sidebar: string;
  readonly sidebarForeground: string;
  readonly radius: string;
}

/** Adopt `project` (or nothing) on the live document, as the document host does, and read the panel. */
// Page scripts are strings: this package's TypeScript program has no DOM library.
async function observe(project: string | null, dark = false): Promise<Observed> {
  return page.evaluate(`(() => {
    const css = ${JSON.stringify(project)};
    const sheets = [];
    if (css !== null) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      sheets.push(sheet);
    }
    document.adoptedStyleSheets = sheets;
    document.documentElement.classList.toggle("dark", ${JSON.stringify(dark)});
    const style = getComputedStyle(document.querySelector("#panel"));
    return {
      sidebar: style.backgroundColor,
      sidebarForeground: style.color,
      radius: style.borderTopLeftRadius,
    };
  })()`);
}

/** Chrome's computed spelling of a CSS color. */
async function color(value: string): Promise<string> {
  return page.evaluate(`(() => {
    const probe = document.createElement("span");
    probe.style.color = ${JSON.stringify(value)};
    document.body.append(probe);
    const computed = getComputedStyle(probe).color;
    probe.remove();
    return computed;
  })()`);
}

describe("UI stylesheet cascade", () => {
  it("carries the classes the panel uses and scopes preflight to shell hosts", () => {
    for (const name of PANEL_CLASSES) expect(PANEL_CSS).toContain(`.${name} {`);
    expect(PANEL_CSS).toContain(
      "@scope (:is([data-helm-shell], [data-helm], [data-history], [data-settings], [data-launcher], [data-chat], [data-helm-overlay], [data-helm-dock]))",
    );
    // Starter values live only in the lowest layer; nothing sets theme values unlayered.
    expect(PANEL_CSS).not.toMatch(/^:root\s*\{/mu);
  });

  it("falls back to the starter theme when the project has no stylesheet", async () => {
    expect((await observe(null)).sidebar).toBe(await color(STARTER_SIDEBAR));
    expect((await observe(null, true)).sidebar).toBe(await color(STARTER_DARK_SIDEBAR));
    expect((await observe(null)).radius).toBe("12px");
  });

  it("takes the scaffold theme's values, light and dark", async () => {
    const css = await projectStylesheet(scaffold(PROJECT_SIDEBAR, PROJECT_DARK_SIDEBAR));
    expect((await observe(css)).sidebar).toBe(PROJECT_SIDEBAR);
    expect((await observe(css, true)).sidebar).toBe(PROJECT_DARK_SIDEBAR);
  });

  it("takes the scaffold theme's values behind the prepended catalog stylesheet", async () => {
    const css = `${CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.css}\n${await projectStylesheet(
      scaffold(PROJECT_SIDEBAR, PROJECT_DARK_SIDEBAR),
    )}`;
    expect((await observe(css)).sidebar).toBe(PROJECT_SIDEBAR);
    expect((await observe(css, true)).sidebar).toBe(PROJECT_DARK_SIDEBAR);
  });

  it("lets the catalog stylesheet's md:block override the panel's global .hidden on an application element (#1043)", async () => {
    // The panel's utilities are global and it has no `md:block`; the adopted project stylesheet
    // follows it in the same `utilities` layer, so the catalog's responsive rule wins when present.
    expect(PANEL_CSS).toMatch(/^ {2}\.hidden \{$/mu);
    expect(PANEL_CSS).not.toContain("md\\:block");
    const catalog = CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.css;
    expect(catalog).toContain("md\\:block");
    const display = async (project: string | null, width: number): Promise<string> => {
      await page.setViewportSize({ width, height: 720 });
      await observe(project);
      return page.evaluate(`(() => {
        const sidebar = document.createElement("div");
        sidebar.className = "group peer hidden md:block";
        document.querySelector("[data-project-application]").append(sidebar);
        const value = getComputedStyle(sidebar).display;
        sidebar.remove();
        return value;
      })()`);
    };
    try {
      expect(await display(catalog, 1280)).toBe("block");
      expect(await display(catalog, 390)).toBe("none");
      // Without the catalog stylesheet only the panel's `.hidden` applies: the #1043 symptom.
      expect(await display(null, 1280)).toBe("none");
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  it("takes project values declared in any layer", async () => {
    for (const layer of ["theme", "base", "components", "utilities"]) {
      const css = await projectStylesheet(
        `@import "tailwindcss";\n@layer ${layer} { :root { --sidebar: ${PROJECT_SIDEBAR}; } }\n`,
      );
      expect((await observe(css)).sidebar, layer).toBe(PROJECT_SIDEBAR);
    }
  });

  it("takes a project's own theme variable when the project emits it", async () => {
    const css = await projectStylesheet(
      `@import "tailwindcss";\n@theme { --color-sidebar: ${PROJECT_SIDEBAR}; --radius-lg: 3px; }\n`,
      ["bg-sidebar", "rounded-lg"],
    );
    const observed = await observe(css);
    expect(observed.sidebar).toBe(PROJECT_SIDEBAR);
    expect(observed.radius).toBe("3px");
  });

  it("keeps the starter value for a name the project removed", async () => {
    const withoutSidebar = STARTER_THEME_INLINE_CSS.split("\n")
      .filter((line) => !/^\s*--(?:color-)?sidebar(?:-[a-z-]+)?:/u.test(line))
      .join("\n");
    expect(withoutSidebar).not.toContain("--sidebar");
    const css = await projectStylesheet(withoutSidebar);
    const observed = await observe(css);
    expect(observed.sidebar).toBe(await color(STARTER_SIDEBAR));
    expect(observed.sidebarForeground).toBe(await color("oklch(0.205 0.004 264)"));
  });

  it("resets panel elements without resetting a project that has no stylesheet", async () => {
    await observe(null);
    const observed = await page.evaluate(`(() => {
      const read = (selector) => getComputedStyle(document.querySelector(selector));
      return {
        bodyMargin: getComputedStyle(document.body).marginTop,
        bodyLineHeight: getComputedStyle(document.body).lineHeight,
        panelElementLineHeight: read("[data-helm]").lineHeight,
        projectHeading: read("#project-heading").fontSize,
        panelHeading: read("#panel-heading").fontSize,
        panelHeadingMargin: read("#panel-heading").marginTop,
        historyHeading: read("#history-heading").fontSize,
        historyHeadingMargin: read("#history-heading").marginTop,
        panelButtonBackground: read("#panel-button").backgroundColor,
      };
    })()`);
    expect(observed).toEqual({
      bodyMargin: "8px",
      bodyLineHeight: "normal",
      // Preflight's document-root rule reaches the panel element as `:scope`.
      panelElementLineHeight: "24px",
      projectHeading: "32px",
      // `text-sm` on the panel; preflight makes headings inherit it.
      panelHeading: "14px",
      panelHeadingMargin: "0px",
      historyHeading: "14px",
      historyHeadingMargin: "0px",
      panelButtonBackground: "rgba(0, 0, 0, 0)",
    });
  });

  it("resets a chat root's elements in the application page and leaves its page styles to the project (#1143)", async () => {
    for (const name of CHAT_CLASSES) expect(PANEL_CSS).toContain(`.${name} {`);
    await observe(
      "body { font-family: serif; color: rgb(1, 2, 3); } .card { background-color: rgb(9, 9, 9); }",
    );
    const observed = await page.evaluate(`(() => {
      const read = (selector) => getComputedStyle(document.querySelector(selector));
      return {
        chatDisplay: read("#chat").display,
        chatGap: read("#chat").rowGap,
        chatBackground: read("#chat").backgroundColor,
        chatColor: read("#chat").color,
        chatFont: read("#chat").fontFamily,
        chatHeading: read("#chat-heading").fontSize,
        chatHeadingMargin: read("#chat-heading").marginTop,
        chatButtonBackground: read("#chat-button").backgroundColor,
        chatButtonPadding: read("#chat-button").paddingLeft,
        chatInputFont: read("#chat-input").fontFamily,
        chatInputBorder: read("#chat-input").borderTopWidth,
        projectHeading: read("#project-heading").fontSize,
        projectButtonBackground: read("#project-button").backgroundColor,
      };
    })()`);
    expect(observed).toEqual({
      chatDisplay: "flex",
      chatGap: "12px",
      // The chat root paints nothing and inherits the page's text color and font.
      chatBackground: "rgba(0, 0, 0, 0)",
      chatColor: "rgb(1, 2, 3)",
      chatFont: "serif",
      // Preflight inside the root: headings inherit `text-sm`, controls lose their user-agent look.
      chatHeading: "14px",
      chatHeadingMargin: "0px",
      chatButtonBackground: "rgba(0, 0, 0, 0)",
      chatButtonPadding: "0px",
      chatInputFont: "serif",
      chatInputBorder: "0px",
      // Outside chat roots the project keeps the user-agent styles.
      projectHeading: "32px",
      projectButtonBackground: expect.not.stringMatching(/^rgba\(0, 0, 0, 0\)$/u),
    });
  });

  it("places Helm's toasts at the bottom right, across the bottom below 640px, above the dock", async () => {
    // The catalog Toaster's list (top end) with the class Helm passes it (`helm-toaster.tsx`), merged
    // as `cn` merges them: an inset of Helm's replaces the catalog's inset on the same side and
    // variant, and every other token stays.
    const helm = /<Toaster\s+data-helm-toasts=""\s+class="([^"]+)"/u
      .exec(
        readFileSync(
          fileURLToPath(new URL("../../helm/src/panel/helm-toaster.tsx", import.meta.url)),
          "utf8",
        ),
      )?.[1]
      ?.split(" ");
    expect(helm).toBeDefined();
    const inset = (token: string) =>
      /^(.*:)?(top|right|bottom|left)-/u.exec(token)?.slice(1, 3).join("");
    const replaced = new Set(helm!.map(inset).filter((key) => key !== undefined));
    const className = [
      ...CATALOG_COMPONENT_CLASSES.Toaster!.base.split(" ").filter((token) => {
        const key = inset(token);
        return key === undefined || !replaced.has(key);
      }),
      ...helm!,
    ].join(" ");
    const box = async (width: number) => {
      await page.setViewportSize({ width, height: 720 });
      await observe(null);
      return page.evaluate(`(() => {
        const list = document.createElement("ol");
        list.className = ${JSON.stringify(className)};
        // The application stylesheet's preflight clears the list's UA margin and padding.
        list.style.cssText = "height: 46px; margin: 0; padding: 0";
        document.body.append(list);
        const rect = list.getBoundingClientRect();
        list.remove();
        return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
      })()`);
    };
    try {
      expect(await box(1280)).toEqual({ top: 650, right: 1256, bottom: 696, left: 904 });
      expect(await box(390)).toEqual({ top: 658, right: 374, bottom: 704, left: 16 });
      // The shown dock's height (`dock-host.tsx`) raises them below 640px only.
      await page.evaluate(
        `document.documentElement.style.setProperty("--host-helm-dock-height", "96px")`,
      );
      expect(await box(390)).toEqual({ top: 562, right: 374, bottom: 608, left: 16 });
      expect(await box(1280)).toEqual({ top: 650, right: 1256, bottom: 696, left: 904 });
    } finally {
      await page.evaluate(
        `document.documentElement.style.removeProperty("--host-helm-dock-height")`,
      );
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  it("keeps the Projection filter's room for its search icon behind a project stylesheet", async () => {
    // The catalog TextFieldInput's classes with the class Helm passes it (`projection-panel.tsx`),
    // merged as `cn` merges them: Helm's padding replaces the catalog's on the same axis. A project
    // built on the catalog emits `.px-3` in its adopted stylesheet, after the panel's; only a
    // replaced token is safe from it, so a `pl-` beside the catalog's `px-3` would lose.
    const helm = /<TextFieldInput\s+type="search"[^>]*?class="([^"]+)"/u
      .exec(
        readFileSync(
          fileURLToPath(new URL("../../helm/src/panel/projection-panel.tsx", import.meta.url)),
          "utf8",
        ),
      )?.[1]
      ?.split(" ");
    expect(helm).toBeDefined();
    const axis = (token: string) => /^(.*:)?(p[xylrtbse]?)-/u.exec(token)?.slice(1, 3).join("");
    const replaced = new Set(helm!.map(axis).filter((key) => key !== undefined));
    const className = [
      ...CATALOG_COMPONENT_CLASSES.TextFieldInput!.base.split(" ").filter((token) => {
        const key = axis(token);
        return key === undefined || !replaced.has(key);
      }),
      ...helm!,
    ].join(" ");
    const project = await projectStylesheet(STARTER_APP_CSS, ["px-3", "h-8", "text-sm"]);
    expect(project).toContain(".px-3");
    await observe(project);
    try {
      const padding = await page.evaluate(`(() => {
        const input = document.createElement("input");
        input.className = ${JSON.stringify(className)};
        document.querySelector("#panel").append(input);
        const left = getComputedStyle(input).paddingLeft;
        input.remove();
        return left;
      })()`);
      expect(padding).toBe("28px");
    } finally {
      await observe(null);
    }
  });

  it.each(["data-helm", "data-helm-footer-status", "data-helm-dock"])(
    "hides the standalone panel's copy while an application's panel's is in [%s]",
    async (attribute) => {
      const displays = await page.evaluate(`(() => {
        const host =
          document.querySelector("[${attribute}]") ??
          document.body.appendChild(document.createElement("div"));
        host.setAttribute("${attribute}", "");
        const saved = [...host.childNodes];
        host.replaceChildren();
        const standalone = document.createElement("div");
        standalone.setAttribute("data-helm-standalone", "");
        host.append(document.createTextNode(""), standalone);
        const alone = getComputedStyle(standalone).display;
        const embedded = document.createElement("div");
        host.append(embedded);
        const both = getComputedStyle(standalone).display;
        host.replaceChildren(...saved);
        return { alone, both };
      })()`);
      expect(displays).toEqual({ alone: "block", both: "none" });
    },
  );

  it("resets the dock host's elements as a Helm host", async () => {
    await observe(null);
    const observed = await page.evaluate(`(() => {
      const host = document.createElement("div");
      host.setAttribute("data-helm-dock", "");
      host.innerHTML = '<h2 id="dock-heading">Dock</h2><button id="dock-button">Stop</button>';
      document.body.append(host);
      const read = (selector) => getComputedStyle(document.querySelector(selector));
      const observed = {
        headingMargin: read("#dock-heading").marginTop,
        headingSize: read("#dock-heading").fontSize,
        buttonBackground: read("#dock-button").backgroundColor,
      };
      host.remove();
      return observed;
    })()`);
    expect(observed).toEqual({
      headingMargin: "0px",
      headingSize: "16px",
      buttonBackground: "rgba(0, 0, 0, 0)",
    });
  });

  it("keeps Studio's frame over a project's type rules, important ones included", async () => {
    await observe(
      [
        "aside, div, footer { padding: 13px; margin: 7px; border: 3px solid red; font-size: 8px; letter-spacing: 2px; gap: 9px; }",
        "aside footer { order: 5; flex-shrink: 1; }",
        "@layer base { div, footer { padding-left: 9px !important; } }",
        "aside, div, footer { font-weight: 700 !important; display: grid !important; }",
      ].join("\n"),
    );
    const observed = await page.evaluate(`(() => {
      const shell = document.createElement("aside");
      shell.setAttribute("data-helm-shell", "");
      shell.style.width = "520px";
      shell.innerHTML =
        '<div data-helm-chrome><div data-helm-header></div></div>' +
        '<footer data-helm-footer><div data-helm-footer-row></div></footer>';
      const app = document.createElement("footer");
      document.querySelector("[data-project-application]").append(app);
      document.body.append(shell);
      const read = (element) => {
        const style = getComputedStyle(element);
        return [style.display, style.padding, style.marginTop, style.borderTopWidth, style.fontSize,
          style.letterSpacing, style.fontWeight, style.gap, style.order, style.flexShrink].join(" ");
      };
      const footer = shell.querySelector("[data-helm-footer]");
      const header = shell.querySelector("[data-helm-header]");
      const observed = {
        shell: read(shell),
        chrome: read(shell.querySelector("[data-helm-chrome]")),
        header: read(header) + " " + header.offsetWidth + "x" + header.offsetHeight,
        footer: read(footer),
        footerRow: read(shell.querySelector("[data-helm-footer-row]")),
        application: read(app),
      };
      footer.hidden = true;
      observed.hidden = getComputedStyle(footer).display;
      shell.remove();
      app.remove();
      return observed;
    })()`);
    expect(observed).toEqual({
      shell: "flex 0px 0px 0px 16px normal 400 0px 0 1",
      chrome: "block 0px 0px 0px 16px normal 400 normal 0 0",
      header: "flex 0px 12px 0px 0px 16px normal 400 4px 0 1 452x60",
      footer: "block 0px 0px 0px 16px normal 400 normal 1 0",
      footerRow: "flex 8px 12px 0px 0px 16px normal 400 8px 0 1",
      application: "grid 13px 13px 13px 9px 7px 3px 8px 2px 700 9px 0 1",
      hidden: "none",
    });
  });

  it("shows Helm's own palette over a catalog theme the project imports, in both modes", async () => {
    const theme = (id: string): string =>
      readFileSync(
        fileURLToPath(new URL(`../../catalog/src/themes/${id}.css`, import.meta.url)),
        "utf8",
      );
    const sidebars = (id: string): readonly string[] =>
      [...theme(id).matchAll(/^\s*--sidebar: ([^;]+);$/gmu)].map((match) => match[1]!);
    const [bloomLight, bloomDark] = sidebars("violet-bloom");
    const [monoLight, monoDark] = sidebars("mono");
    // The project imports Violet Bloom after the catalog theme (unlayered, as the import inlines it).
    // It sets its own font and radius over the theme's.
    const project = `${await projectStylesheet(STARTER_APP_CSS)}\n${theme("violet-bloom")}
:root { --font-sans: "Project Sans"; --radius: 20px; }`;
    // A shell aside as `helm-theme.ts` marks it; theme fonts are not fetched.
    await page.route("https://fonts.gstatic.com/**", (route) => route.abort());
    const read = (
      marks: Readonly<Record<string, string>>,
      dark: boolean,
    ): Promise<{ readonly sidebar: string; readonly radius: string; readonly font: string }> =>
      page.evaluate(`(() => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(${JSON.stringify(project)});
        document.adoptedStyleSheets = [sheet];
        document.documentElement.classList.toggle("dark", ${JSON.stringify(dark)});
        const shell = document.createElement("aside");
        shell.setAttribute("data-helm-shell", "");
        for (const [name, value] of Object.entries(${JSON.stringify(marks)}))
          shell.setAttribute(name, value);
        // <html> carries the two data-helm marks too, for what follows the aside outside it.
        const root = document.documentElement;
        const rootMarks = ["data-helm-theme", "data-helm-palette", "data-helm-palette-colors"].filter((name) =>
          shell.hasAttribute(name),
        );
        for (const name of rootMarks) root.setAttribute(name, shell.getAttribute(name));
        shell.className = "bg-sidebar rounded-lg";
        document.body.append(shell);
        // The dock's host, a body child after the aside, takes the aside's palette and mode from <html>.
        const dock = document.createElement("div");
        dock.setAttribute("data-helm-dock", "");
        dock.innerHTML = '<div class="bg-sidebar"></div>';
        document.body.append(dock);
        const style = getComputedStyle(shell);
        const read = {
          sidebar: style.backgroundColor,
          radius: style.borderTopLeftRadius,
          font: style.fontFamily,
          dock: getComputedStyle(dock.firstElementChild).backgroundColor,
        };
        shell.remove();
        dock.remove();
        for (const name of rootMarks) root.removeAttribute(name);
        if (read.dock !== read.sidebar) throw new Error("dock " + read.dock + " != " + read.sidebar);
        return { sidebar: read.sidebar, radius: read.radius, font: read.font };
      })()`);
    try {
      // No marks: the page's theme.
      expect((await read({}, false)).sidebar).toBe(await color(bloomLight!));
      expect((await read({}, true)).sidebar).toBe(await color(bloomDark!));
      // Mono, light under a light page: Mono's values and its radius scale, rebound on the aside.
      expect(
        await read({ "data-helm-palette": "mono", "data-helm-theme": "light" }, false),
      ).toMatchObject({ sidebar: await color(monoLight!), radius: "4px" });
      // Mono forced dark under a light page: Mono's dark values beat the theme's dark block,
      // which the aside's `data-kb-theme` also matches.
      expect(
        (
          await read(
            { "data-helm-palette": "mono", "data-helm-theme": "dark", "data-kb-theme": "dark" },
            false,
          )
        ).sidebar,
      ).toBe(await color(monoDark!));
      // Default, light under a dark page: the starter's light values and radius.
      expect(
        await read({ "data-helm-palette": "default", "data-helm-theme": "light" }, true),
      ).toMatchObject({ sidebar: await color(STARTER_SIDEBAR), radius: "12px" });
      // Following the application in the other mode: the theme's colors, the project's font and radius.
      const followed = await read({}, false);
      expect(followed.font).toContain("Project Sans");
      for (const [mode, dark, sidebar] of [
        ["dark", false, bloomDark],
        ["light", true, bloomLight],
      ] as const) {
        const marks = {
          "data-helm-palette": "violet-bloom",
          "data-helm-theme": mode,
          ...(mode === "dark" ? { "data-kb-theme": "dark" } : {}),
        };
        expect(await read({ ...marks, "data-helm-palette-colors": "" }, dark)).toEqual({
          sidebar: await color(sidebar!),
          radius: followed.radius,
          font: followed.font,
        });
        // Chosen for Helm, the palette brings its own.
        const chosen = await read(marks, dark);
        expect(chosen.font).not.toContain("Project Sans");
        expect(chosen.radius).not.toBe(followed.radius);
      }
    } finally {
      await page.unroute("https://fonts.gstatic.com/**");
      await observe(null);
    }
  });
});

// Exercise the admitted output pipeline, including Lightning, rather than reconstructing its merge.
const CASCADE_CLASSES = [
  "flex",
  "md:hidden",
  "w-13",
  "md:w-auto",
  "p-7",
  "px-4",
  "bg-primary",
  "authored-probe",
  "rounded-lg",
  "border",
];
const CASCADE_OVERRIDES = `:root { --primary: rgb(23, 45, 67); --karst-color-mode: dark; }
@theme { --radius: 1rem; }
@layer utilities { .authored-probe { padding-left: 11px; } }`;
// The starter stylesheet: Tailwind, then the catalog theme as an installed package import.
const CASCADE_CSS = `${STARTER_APP_CSS}${CASCADE_OVERRIDES}`;
const E = new TextEncoder();
function cascadeId(prefix: "npr2_b3:" | "prep3_b3:" | "apr2_b3:" | "aprr3_b3:", label: string) {
  return hashCanonicalId(prefix, E.encode(label)) as never;
}
async function cascadeCorpus(
  mode: "prebuilt" | "compiled",
  classes: readonly string[],
  css = CASCADE_CSS,
): Promise<ColdStyleCorpusV1> {
  const source = `export const App = () => <div class="${classes.join(" ")}" />;`;
  const modules = (
    await normalizeProjectModules([{ path: "src/app.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    })
  ).files.map((file) => ({
    ...file,
    imports: [...file.imports, { local: "Button", imported: "Button", specifier: "karst/catalog" }],
  }));
  const result = await buildColdStyleCorpus({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    sourceFiles: [
      { path: "src/app.tsx", kind: "module", bytes: E.encode(source) },
      { path: "styles/app.css", kind: "stylesheet", bytes: E.encode(css) },
    ],
    selectedCssPaths: ["styles/app.css"],
    modules,
    assets: [],
    candidateDiscovery: "nf",
    catalogCss: mode,
    provenance: { origin: "session", generationTier: "workspace-author" },
    native: styleCompileNativeAuthority(),
    admitted: CATALOG_THEME_ADMITTED_MANIFEST,
  });
  if (result.kind !== "selected") throw new Error(JSON.stringify(result));
  return result.corpus;
}

async function admittedCascade(mode: "prebuilt" | "compiled", css = CASCADE_CSS) {
  let accepted: AcceptedColdStyleMaterialV1 | undefined;
  const runtime = createPinnedColdStyleRuntime({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    native: styleCompileNativeAuthority(),
    admitted: CATALOG_THEME_ADMITTED_MANIFEST,
  });
  const provider = createColdStyleProvider({
    ...runtime,
    async loadAccepted() {
      if (accepted === undefined) throw new Error("no accepted cascade material");
      return { kind: "loaded" as const, material: accepted };
    },
  });
  const signal = new AbortController().signal;
  const opened = await provider.prepare(
    {
      kind: "opening",
      normalizedProjectRevisionId: cascadeId("npr2_b3:", mode),
      corpus: await cascadeCorpus(mode, CASCADE_CLASSES, css),
    },
    signal,
  );
  if (opened.kind !== "prepared") throw new Error(JSON.stringify(opened));
  // The starter imports the catalog theme, so nothing is missing and nothing is customized.
  if (css === CASCADE_CSS) expect(opened.value.material.warnings ?? []).toEqual([]);
  async function commit(
    prepared: Extract<Awaited<ReturnType<typeof provider.prepare>>, { kind: "prepared" }>,
    label: string,
  ) {
    if (prepared.kind !== "prepared") throw new Error("cascade preparation refused");
    const preparedRevisionId = cascadeId("prep3_b3:", label);
    const acceptedRevisionId = cascadeId("apr2_b3:", label);
    const bound = await provider.bindSettlement(prepared.value.settlement, preparedRevisionId);
    if (bound.kind !== "bound") throw new Error(JSON.stringify(bound));
    const settled = await provider.settle(bound.value, {
      kind: "committed",
      preparedRevisionId,
      acceptedRevisionId,
    });
    if (settled.kind !== "settled") throw new Error(JSON.stringify(settled));
    accepted = {
      acceptedRevisionId,
      acceptedRecordId: cascadeId("aprr3_b3:", label),
      ...prepared.value.material,
    };
  }
  await commit(opened, `${mode}:opening`);
  const output = new TextDecoder().decode(opened.value.material.artifact.css.bytes);
  const samples: number[] = [];
  const classes = [...CASCADE_CLASSES];
  for (const addition of process.env.KARST_RECORD_MEASUREMENTS === "1" && css === CASCADE_CSS
    ? ["rotate-12", "m-13", "gap-13"]
    : []) {
    classes.push(addition);
    const corpus = await cascadeCorpus(mode, classes, css);
    const start = performance.now();
    const edited = await provider.prepareWarm(
      {
        normalizedProjectRevisionId: cascadeId("npr2_b3:", `${mode}:${addition}`),
        corpus,
        accepted: accepted!,
        changedSourcePaths: ["src/app.tsx"],
        changedAssetPaths: [],
      },
      signal,
    );
    samples.push(performance.now() - start);
    if (edited.kind !== "prepared") throw new Error(JSON.stringify(edited));
    await commit(edited, `${mode}:${addition}`);
  }
  if (process.env.KARST_RECORD_MEASUREMENTS === "1")
    console.info(`catalog-style-edit ${mode} ms ${samples.map((ms) => ms.toFixed(2)).join(", ")}`);
  return output;
}

async function cascadeObservation(probe: Page, css: string, width: number, dark = false) {
  await probe.setViewportSize({ width, height: 720 });
  await probe.setContent(
    `<!doctype html><html${dark ? ' class="dark"' : ""}><div id="display" class="flex md:hidden"></div><div id="width" class="w-13 md:w-auto"></div><div id="padding" class="p-7 px-4"></div><div id="primary" class="bg-primary"></div><div id="authored" class="p-7 authored-probe"></div><div id="radius" class="rounded-lg border"></div></html>`,
  );
  return probe.evaluate(`(() => {
    const sheet = new CSSStyleSheet(); sheet.replaceSync(${JSON.stringify(css)});
    document.adoptedStyleSheets = [sheet];
    const read = id => getComputedStyle(document.getElementById(id));
    return { display: read("display").display, width: read("width").width,
      paddingLeft: read("padding").paddingLeft, paddingTop: read("padding").paddingTop,
      primary: read("primary").backgroundColor, authored: read("authored").paddingLeft,
      radius: read("radius").borderTopLeftRadius, borderColor: read("radius").borderTopColor,
      color: read("radius").color, bodyBackground: getComputedStyle(document.body).backgroundColor,
      mode: getComputedStyle(document.documentElement).getPropertyValue("--karst-color-mode").trim() };
  })()`);
}

describe("catalog production composition differential (A07)", () => {
  it("matches one stock build at both breakpoints in both catalog modes", async () => {
    const stock = await projectStylesheet(CASCADE_CSS, [
      ...CATALOG_CANDIDATE_STYLE_CONTRACT.candidates,
      ...CASCADE_CLASSES,
    ]);
    const prebuilt = await admittedCascade("prebuilt");
    const compiled = await admittedCascade("compiled");
    const probe = await browser.newPage();
    try {
      for (const width of [500, 1280]) {
        const expected = await cascadeObservation(probe, stock, width);
        expect(expected).toMatchObject({
          display: width < 768 ? "flex" : "none",
          width: width < 768 ? "52px" : "1280px",
          paddingLeft: "16px",
          paddingTop: "28px",
          primary: "rgb(23, 45, 67)",
          authored: "11px",
          radius: "20px",
          // The project's default mode replaces the catalog theme's `system`.
          mode: "dark",
        });
        // The theme's `* { border-color }` base rule applies: no second preflight resets it to currentColor.
        expect((expected as { borderColor: string; color: string }).borderColor).not.toBe(
          (expected as { color: string }).color,
        );
        expect(await cascadeObservation(probe, prebuilt, width), `prebuilt at ${width}`).toEqual(
          expected,
        );
        expect(await cascadeObservation(probe, compiled, width), `compiled at ${width}`).toEqual(
          expected,
        );
      }
    } finally {
      await probe.close();
    }
  }, 120_000);

  it("keeps a pasted theme's unchanged dark palette after its edited light palette", async () => {
    // The theme inlined instead of imported, with only the light `--primary` edited: the project
    // repeats the catalog's `.dark` rule after its own `:root`, and that repeat must stay.
    const edited = STARTER_THEME_INLINE_CSS.replace(
      "  --primary: oklch(0.24 0.008 264);",
      "  --primary: rgb(23, 45, 67);",
    );
    expect(edited).not.toBe(STARTER_THEME_INLINE_CSS);
    const stock = await projectStylesheet(edited, [
      ...CATALOG_CANDIDATE_STYLE_CONTRACT.candidates,
      ...CASCADE_CLASSES,
    ]);
    const prebuilt = await admittedCascade("prebuilt", edited);
    const compiled = await admittedCascade("compiled", edited);
    const probe = await browser.newPage();
    try {
      for (const dark of [false, true]) {
        const expected = await cascadeObservation(probe, stock, 1280, dark);
        expect((expected as { primary: string }).primary).toBe(
          dark ? await color("oklch(0.945 0.003 264)") : "rgb(23, 45, 67)",
        );
        // No project declaration: the catalog theme's default mode.
        expect((expected as { mode: string }).mode).toBe("system");
        expect(
          await cascadeObservation(probe, prebuilt, 1280, dark),
          `prebuilt dark=${dark}`,
        ).toEqual(expected);
        expect(
          await cascadeObservation(probe, compiled, 1280, dark),
          `compiled dark=${dark}`,
        ).toEqual(expected);
      }
    } finally {
      await probe.close();
    }
  }, 120_000);
});

/** All harvested catalog tokens, plus combinations whose support declarations interact. */
const CATALOG_PROBES = [
  ...CATALOG_CANDIDATE_STYLE_CONTRACT.candidates,
  ...[
    ["shadow-sm", "rounded-lg", "bg-primary"],
    ["translate-x-1/2", "translate-y-1/2", "rotate-90", "scale-95"],
    ["ring-1", "ring-ring", "shadow-md"],
    ["flex", "flex-col", "md:flex-row", "gap-2", "p-4"],
    ["hidden", "md:block", "w-full", "md:w-auto"],
    ["animate-in", "fade-in-0", "zoom-in-95", "duration-200"],
  ].map((names) =>
    names.filter((name) => CATALOG_CANDIDATE_STYLE_CONTRACT.candidates.includes(name)).join(" "),
  ),
];

async function catalogObservation(probe: Page, css: string, width: number): Promise<unknown> {
  await probe.setViewportSize({ width, height: 720 });
  await probe.setContent("<!doctype html><html><body></body></html>");
  return probe.evaluate(`(() => {
    const sheet = new CSSStyleSheet(); sheet.replaceSync(${JSON.stringify(css)});
    document.adoptedStyleSheets = [sheet];
    const classes = ${JSON.stringify(CATALOG_PROBES)};
    const properties = ["display", "position", "width", "height", "padding", "margin", "gap",
      "color", "background-color", "border-width", "border-color", "border-radius", "font-size",
      "font-weight", "line-height", "box-shadow", "rotate", "translate", "scale", "transform",
      "opacity", "filter", "backdrop-filter", "animation-name", "animation-duration"];
    const rows = classes.map(className => {
      const parent = document.createElement("div"); parent.className = "group peer";
      parent.dataset.state = "open"; parent.dataset.orientation = "vertical";
      const element = document.createElement("div"); element.className = className;
      element.dataset.state = "open"; element.dataset.orientation = "vertical";
      element.setAttribute("aria-expanded", "true"); element.setAttribute("aria-selected", "true");
      element.style.animationPlayState = "paused"; element.textContent = "Catalog probe";
      parent.append(element); document.body.append(parent); return element;
    });
    return rows.map(element => {
      const computed = getComputedStyle(element);
      return properties.map(property => computed.getPropertyValue(property));
    });
  })()`);
}

describe("catalog normalization Chrome differential (A02)", () => {
  it("inserts a program utility at an empty generated slot around authored overrides", async () => {
    const native = styleCompileNativeAuthority();
    const probe = await browser.newPage();
    try {
      for (const before of [true, false]) {
        const authored = ".foo { color: red }";
        const source = `@import "tailwindcss/theme.css"; @utility foo { color: blue } @layer utilities { ${before ? authored : ""} @tailwind utilities; ${before ? "" : authored} }`;
        const built = await buildColdStyleCorpus({
          catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
          sourceFiles: [{ path: "style.css", kind: "stylesheet", bytes: E.encode(source) }],
          selectedCssPaths: ["style.css"],
          modules: [],
          assets: [],
          candidateDiscovery: "nf",
          provenance: { origin: "session", generationTier: "workspace-author" },
          native,
          admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
        });
        if (built.kind !== "selected") throw new Error(JSON.stringify(built));
        const runtime = createPinnedColdStyleRuntime({
          catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
          native,
          admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
        });
        const provider = createColdStyleProvider({
          ...runtime,
          loadAccepted: async () => {
            throw new Error("no accepted material");
          },
        });
        const prepared = await provider.prepare(
          {
            kind: "opening",
            normalizedProjectRevisionId: cascadeId("npr2_b3:", `empty-slot:${before}`),
            corpus: built.corpus,
          },
          new AbortController().signal,
        );
        if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
        const css = new TextDecoder().decode(prepared.value.material.artifact.css.bytes);
        const compiler = await createProgramStyleCompiler({
          catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
          epochId: styleEpochForCorpus(built.corpus).epochId,
          corpus: built.corpus,
          native,
        });
        const index = compiler.index(css);
        expect(index.rules).toEqual([]);
        expect(index.utilityInsertionIndex).toBe(before ? 1 : 0);
        const entries = compiler.compile(["foo"]);
        if (!entries.ok) throw new Error(JSON.stringify(entries));
        const stock = await projectStylesheet(source, ["foo"]);
        await probe.setContent('<!doctype html><div class="foo" id="probe">probe</div>');
        const colors = (await probe.evaluate(`(() => {
          const sheet = new CSSStyleSheet(); sheet.replaceSync(${JSON.stringify(css)});
          document.adoptedStyleSheets = [sheet];
          const layer = [...sheet.cssRules].find(rule => rule.name === "utilities");
          layer.insertRule(${JSON.stringify(entries.entries[0]!.css)}, ${index.utilityInsertionIndex});
          const program = getComputedStyle(document.querySelector("#probe")).color;
          sheet.replaceSync(${JSON.stringify(stock)});
          return {program,stock:getComputedStyle(document.querySelector("#probe")).color};
        })()`)) as { program: string; stock: string };
        expect(colors.stock).toBe(before ? "rgb(0, 0, 255)" : "rgb(255, 0, 0)");
        expect(colors.program).toBe(colors.stock);
      }
    } finally {
      await probe.close();
    }
  }, 120_000);

  it("preserves every catalog probe and shared support at both breakpoints", async () => {
    const contract = CATALOG_CANDIDATE_STYLE_CONTRACT;
    const raw = await projectStylesheet(contract.stylesheet.compileCss, contract.candidates);
    const native = styleCompileNativeAuthority();
    const unnormalized = optimizeCss({
      css: raw,
      compile: {
        toolchain: { lightningcssVersion: contract.optimizer.version },
        optimizerPreset: OPTIMIZER_PRESET_ID,
        selectedNative: native,
      },
      expectedNative: native,
    });
    if (!unnormalized.ok) throw new Error(JSON.stringify(unnormalized));
    const probe = await browser.newPage();
    try {
      for (const width of [500, 1280]) {
        const expected = (await catalogObservation(probe, unnormalized.css, width)) as unknown[];
        const actual = (await catalogObservation(
          probe,
          contract.stylesheet.css,
          width,
        )) as unknown[];
        for (let index = 0; index < CATALOG_PROBES.length; index += 1) {
          expect(actual[index], `${CATALOG_PROBES[index]} at ${width}px`).toEqual(expected[index]);
        }
      }
    } finally {
      await probe.close();
    }
  }, 120_000);
});

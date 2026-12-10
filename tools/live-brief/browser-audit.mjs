/**
 * One audit round in a browser: a fresh context, the crawl with a Playwright adapter as its page
 * fetcher, console and page errors, two screenshots per page and what each `<main>` says.
 *
 * The browser is injected, so this module loads no Playwright.
 *
 * Only `<main>` counts as the app. Helm mounts in the light DOM, and the transcript it renders
 * carries the prompt's words, so text anywhere else in the document can pass an assertion falsely.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { auditSite } from "./site-audit.mjs";
import { canonicalPath, evaluateAssertion, mainContains } from "./helpers.mjs";

export const DESKTOP_VIEWPORT = Object.freeze({ width: 1280, height: 900 });
export const MOBILE_VIEWPORT = Object.freeze({ width: 390, height: 844 });
const MAX_RECORDED_ERRORS = 200;

const HELM_SELECTOR = "[data-helm],[data-helm-side],[data-helm-standalone],[data-programs]";

/**
 * Helm's open state (`HELM_LAYOUT_STORAGE_KEYS.open` in
 * `packages/client-runtime/src/helm-document.ts`), kept per tab in `sessionStorage`. Open, Helm
 * takes a column beside the app at 1024 px and wider and overlays the whole app below that, so an
 * audit context starts with it closed.
 */
export const HELM_OPEN_KEY = "karst.helm.open";

/**
 * Applied only while a screenshot is taken. Closed, Helm still shows its launcher, and its dock
 * (`[data-helm-dock]`, a body child outside the shell) shows the chat composer over the app; this
 * hides both, and what Helm portals to the body (overlays, toasts). In sweep16 every screenshot
 * showed the composer over the app. The app scrolls inside its pane: `<body>` clips and the pane has layout containment, so the
 * document is one viewport tall and `fullPage` alone captures one viewport. Unclipping `<main>`
 * and its ancestors vertically lets the document grow to the app's height; the horizontal axis
 * stays clipped so content an app hides sideways does not widen the shot.
 */
export const SCREENSHOT_STYLE = [
  "[data-helm-shell] { visibility: hidden !important; }",
  // Not `visibility`: a descendant's own `visible` class would show through it.
  "[data-helm-dock], [data-helm-overlay], [data-helm-toasts] { display: none !important; }",
  ":is(html, body, main, :has(main)):not([data-helm-shell], [data-helm-shell] *) { overflow-x: clip !important; overflow-y: visible !important; contain: none !important; }",
].join("\n");

/**
 * Runs in the page: the first `<main>` outside Helm's text, or null while there is none or it holds
 * a busy region (`aria-busy="true"`, e.g. a list's loading placeholder), so the wait does not take
 * a placeholder that stays the same for the quiet period as the settled page. Karst's not-found
 * page (`[data-karst-not-found]` outside Helm) has no `<main>`; its own text settles the wait.
 */
export function readMainTextInPage(helmSelector) {
  const outsideHelm = (selector) =>
    [...document.querySelectorAll(selector)].find((el) => el.closest(helmSelector) === null);
  const notFound = outsideHelm("[data-karst-not-found]");
  if (notFound !== undefined) return notFound.innerText;
  const main = outsideHelm("main");
  if (main === undefined || main.querySelector('[aria-busy="true"]') !== null) return null;
  return main.innerText;
}

/**
 * Runs in the page: the document less Helm, what its `<main>` says, the components showing
 * Karst's render-failure fallback (`[data-component-error]`, anywhere outside Helm), and whether it
 * shows Karst's not-found page (`[data-karst-not-found]` outside Helm: no route serves the path).
 */
export function readRenderedPage(helmSelector) {
  const main = [...document.querySelectorAll("main")].find(
    (el) => el.closest(helmSelector) === null,
  );
  const copy = document.documentElement.cloneNode(true);
  for (const element of copy.querySelectorAll(helmSelector)) element.remove();
  let reading = null;
  if (main !== undefined) {
    const segments = [];
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.textContent.trim();
      const parent = node.parentElement;
      if (text === "" || parent === null) continue;
      if (parent.closest("script,style,template,noscript") !== null) continue;
      // A textarea's text and a select's options are read below, as the control's value.
      if (
        parent.tagName === "TEXTAREA" ||
        (parent.tagName === "OPTION" && parent.closest("select") !== null)
      )
        continue;
      if (parent.checkVisibility({ visibilityProperty: true })) segments.push(text);
    }
    // A form control's value is no text node, yet the page shows it, such as a name in an
    // inline-edit input: the value of each visible text-like input (the DOM reads one with no type
    // as "text") and textarea, and the text of a select's chosen options. Visible as a text node's
    // parent is.
    const textLike = ["text", "search", "email", "tel", "url", "number"];
    for (const control of main.querySelectorAll("input,textarea,select")) {
      if (control.tagName === "INPUT" && !textLike.includes(control.type)) continue;
      if (!control.checkVisibility({ visibilityProperty: true })) continue;
      const value = (
        control.tagName === "SELECT"
          ? [...control.selectedOptions].map((option) => option.text).join(" ")
          : control.value
      ).trim();
      if (value !== "") segments.push(value);
    }
    const hrefs = [...main.querySelectorAll("a[href]")].map((anchor) =>
      anchor.origin === location.origin
        ? `${anchor.pathname}${anchor.search}`
        : anchor.getAttribute("href"),
    );
    reading = { innerText: main.innerText, segments, hrefs };
  }
  const componentErrors = [...document.querySelectorAll("[data-component-error]")]
    .filter((el) => el.closest(helmSelector) === null)
    .map((el) => el.getAttribute("data-component-error"));
  const notFound = [...document.querySelectorAll("[data-karst-not-found]")].some(
    (el) => el.closest(helmSelector) === null,
  );
  return { html: `<!doctype html>${copy.outerHTML}`, main: reading, componentErrors, notFound };
}

/** A CSR page's `main` fills after load: wait until its text stays non-empty and unchanged. */
async function waitForStableMain(page, { timeoutMs, quietMs, pollMs }) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  let since = Date.now();
  while (Date.now() < deadline) {
    let text = null;
    try {
      text = await page.evaluate(readMainTextInPage, HELM_SELECTOR);
    } catch {
      // A client redirect replaced the document while it was read.
    }
    if (text === null || text.trim() === "" || text !== last) {
      last = text;
      since = Date.now();
    } else if (Date.now() - since >= quietMs) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

function fileSlug(path) {
  return path === "/"
    ? "root"
    : path
        .replace(/[^a-z0-9]+/giu, "-")
        .replace(/^-|-$/gu, "")
        .slice(0, 64);
}

/**
 * The injected page fetcher: navigate a real page and hand the crawl the rendered document as a
 * `Response`. Each page's reading lands in `pages` under its crawl path.
 */
export function createPageFetcher({
  page,
  baseUrl,
  pages,
  screensDir,
  round,
  maxScreenshotPages = 8,
  navigationTimeoutMs = 30_000,
  mainTimeoutMs = 15_000,
  quietMs = 500,
  pollMs = 100,
  onPath = () => {},
}) {
  const origin = new URL(baseUrl).origin;
  let screenshotPages = 0;
  return async function fetchPage(path) {
    onPath(path);
    let response;
    try {
      response = await page.goto(new URL(path, baseUrl).href, {
        waitUntil: "load",
        timeout: navigationTimeoutMs,
      });
    } catch (error) {
      // A link to an attachment downloads instead of navigating; it is no page, and no failure.
      if (String(error?.message).includes("Download is starting")) {
        return new Response(null, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      throw error;
    }
    const status = response?.status() ?? 200;
    const contentType = response?.headers()["content-type"] ?? "text/html";
    const landedAt = new URL(page.url());
    if (landedAt.origin !== origin) {
      return new Response(null, { status: 302, headers: { location: landedAt.href } });
    }
    const hasBody = status >= 200 && ![204, 205, 304].includes(status);
    if (!contentType.toLowerCase().includes("text/html") || !hasBody) {
      return new Response(hasBody ? "" : null, {
        status: hasBody ? status : 200,
        headers: { "content-type": contentType },
      });
    }

    await waitForStableMain(page, { timeoutMs: mainTimeoutMs, quietMs, pollMs });
    const rendered = await page.evaluate(readRenderedPage, HELM_SELECTOR);
    const screenshots = [];
    if (screenshotPages < maxScreenshotPages) {
      screenshotPages += 1;
      await mkdir(screensDir, { recursive: true });
      const name = `round-${round}-${String(screenshotPages).padStart(2, "0")}-${fileSlug(path)}`;
      for (const viewport of [DESKTOP_VIEWPORT, MOBILE_VIEWPORT]) {
        await page.setViewportSize(viewport);
        const file = join(screensDir, `${name}-${viewport.width}.png`);
        await page.screenshot({ path: file, fullPage: true, style: SCREENSHOT_STYLE });
        screenshots.push(file);
      }
      await page.setViewportSize(DESKTOP_VIEWPORT);
    }
    pages.set(canonicalPath(path), {
      status,
      main: rendered.main,
      componentErrors: rendered.componentErrors,
      notFound: rendered.notFound,
      screenshots,
    });
    return new Response(rendered.html, {
      status,
      headers: { "content-type": contentType },
    });
  };
}

/**
 * The round's result from what the crawl and the pages found. `expected` lists every follow-up
 * step's label; `expectFoundOn` and `expectCaselessOn` map each label to the paths whose `<main>`
 * holds it with its case, and only in another case.
 */
export function summarizeRound({ crawl, pages, consoleErrors, pageErrors, expected, assertions }) {
  const issues = [...crawl.issues];
  const unreadablePaths = [];
  const expectFoundOn = Object.fromEntries(expected.map((label) => [label, []]));
  const expectCaselessOn = Object.fromEntries(expected.map((label) => [label, []]));
  for (const [path, page] of pages) {
    // A component that threw shows the fallback, which `empty-main` would pass.
    if (page.componentErrors?.length > 0) {
      issues.push({
        path,
        reason: "component-fallback",
        detail: `Shows the render-failure fallback for ${page.componentErrors.join(", ")}.`,
      });
    }
    // Run 20261127T131321246Z-ee94d6: the app lost its home page; `/` read as unreadable, not failed.
    if (page.notFound === true) {
      issues.push({ path, reason: "not-found", detail: "Shows Karst's not-found page." });
    }
    if (page.main === null) {
      if (page.status < 400 && page.notFound !== true) unreadablePaths.push(path);
      continue;
    }
    // The empty starter's untouched home page is an empty `<main>`.
    if (page.main.innerText.trim() === "" && page.main.segments.length === 0) {
      issues.push({ path, reason: "empty-main" });
    }
    // With its case: a build's "3 of 12 spots left" is not the follow-up's "Spots left".
    for (const label of expected) {
      if (mainContains(page.main, label, true)) expectFoundOn[label].push(path);
      else if (mainContains(page.main, label)) expectCaselessOn[label].push(path);
    }
  }
  for (const error of pageErrors) {
    issues.push({ path: error.path, reason: "page-error", detail: error.message });
  }
  return {
    success: issues.length === 0,
    checkedPaths: crawl.checkedPaths,
    issues,
    truncation: crawl.truncation,
    unreadablePaths,
    expectFoundOn,
    expectCaselessOn,
    assertions: assertions.map((assertion) =>
      evaluateAssertion(assertion, pages.get(canonicalPath(assertion.path))),
    ),
    consoleErrors,
    pageErrors,
    pages: Object.fromEntries(
      [...pages].map(([path, page]) => [
        path,
        {
          status: page.status,
          readable: page.main !== null,
          notFound: page.notFound === true,
          mainTextLength: page.main?.innerText.length ?? 0,
          mainTextStart: page.main?.innerText.slice(0, 200) ?? null,
          screenshots: page.screenshots,
        },
      ]),
    ),
  };
}

/**
 * One audit round: always a fresh context, so no tab or conversation state reaches the page.
 * `expected` lists the labels to look for (`summarizeRound`).
 */
export async function auditRound({
  browser,
  baseUrl,
  round,
  screensDir,
  expected = [],
  assertions = [],
  signal,
  limits = {},
  timing = {},
}) {
  const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT });
  try {
    await context.addInitScript((key) => {
      try {
        globalThis.sessionStorage.setItem(key, "false");
      } catch {
        // Storage blocked: Helm opens, and the screenshots show it.
      }
    }, HELM_OPEN_KEY);
    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    let currentPath = "/";
    page.on("console", (message) => {
      if (message.type() === "error" && consoleErrors.length < MAX_RECORDED_ERRORS) {
        consoleErrors.push({ path: currentPath, message: message.text().slice(0, 4_000) });
      }
    });
    page.on("pageerror", (error) => {
      if (pageErrors.length < MAX_RECORDED_ERRORS) {
        pageErrors.push({ path: currentPath, message: String(error?.message).slice(0, 4_000) });
      }
    });
    const pages = new Map();
    const fetchPage = createPageFetcher({
      page,
      baseUrl,
      pages,
      screensDir,
      round,
      onPath: (path) => {
        currentPath = path;
      },
      ...timing,
    });
    const crawl = await auditSite(fetchPage, {
      ...limits,
      signal,
      sameSiteOrigins: [new URL(baseUrl).origin],
    });
    // The crawl may not reach a path an assertion names: a page with no link to it still counts.
    for (const { path } of assertions) {
      const key = canonicalPath(path);
      if (pages.has(key) || signal?.aborted) continue;
      try {
        await fetchPage(key);
      } catch {
        pages.set(key, { status: 0, main: null, screenshots: [] });
      }
    }
    return summarizeRound({ crawl, pages, consoleErrors, pageErrors, expected, assertions });
  } finally {
    await context.close();
  }
}

/**
 * A streamed `apply_patch` that adds a file page, on a real project runtime and a real page
 * (Chrome): the preview paints the candidate's nav link and its Router renders the added page on
 * navigation before the call ends; the save keeps it; a cancel after navigating shows the saved
 * app's not-found page at the URL the person chose; a reload mid-call boots the saved release,
 * then the preview. A streamed `source_edit` writing a new file page moves the page there while it
 * streams (follow the stream), and a streamed component to a page importing it: back after a
 * refusal or cancel, staying after a save (back to where the follow started, past every page it opened), and not at all once the person edited a form control.
 * A streamed `application_write` whose entry fills a catalog template into a new page file
 * follows there too, and goes back after a refusal.
 * A stream writing inside a catalog `Dialog` of the open page holds it open while the stream is
 * inside it (reveal), and the app's own state is as it was after the call. The stream indicator
 * scrolls each newest element below the fold into view, until the person scrolls the page.
 * A stream writing a component no page mounts or imports shows it in the overlay, rendered from
 * empty props in an interpreter instance of its own: again at each prefix, until Show page, Stay
 * here, the call's end or the page file that mounts it; a component that throws, loops, navigates
 * or keeps timers there changes nothing of the page, its module state or its address.
 * The Pi bridge is not run: the test writes its notifications (`start`, deltas, the call,
 * `settled` or `cancel`). An added page's class the saved sheet lacks paints under the candidate's
 * stylesheet. The cases run in order and each leaves the page as the next expects; they share one
 * stack and page, but the last starts a second stack (routing is locked), a project whose Router
 * is a `createRouter` table: a stream writing a module on two rows follows to its first address,
 * the indicator marks the newest element there, and the page goes back after a refusal; a lazy
 * row's module and a component one page renders follow too; on a page that shows the module, and
 * for the table's own module, the page stays.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import type { WorkSinkV1 } from "@karst/crypto/work";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { createProjectActivityBus } from "../src/activity.js";

/** The browser work sink of the live measurement tools; it mirrors each mark to `__w01Mark`. */
const { BROWSER_INIT } = (await import(
  pathToFileURL(join(import.meta.dirname, "../../../tools/work-counters/live-common.mjs")).href
)) as { readonly BROWSER_INIT: string };

const ROUTER = `import { createRouter } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { pageRoutes } from "virtual:file-routes";
export const Router = createRouter({ routes: fileRoutes(pageRoutes) });
`;
const NAV = `    <nav><a id="to-home" href="/">Home</a></nav>`;
const CSS = '@import "tailwindcss";\n';
const APP = `import "./app.css";
import { createSignal } from "solid-js";
import { Router } from "./router";
export default function App() {
  const [count, setCount] = createSignal(0);
  return <main>
${NAV}
    <button id="count" onClick={() => setCount(count() + 1)}>Count {count()}</button>
    <input id="note" />
    <Router />
  </main>;
}
`;
const HOME = `export default function Home() { return <h1 id="title">Home</h1>; }\n`;
const pageSource = (id: string, label: string, className?: string) =>
  className === undefined
    ? `export default function Page() { return <h1 id="${id}">${label}</h1>; }\n`
    : `export default function Page() { return <h2 id="${id}" class="${className}">${label}</h2>; }\n`;

/** The saved nav line; a save of `addPage` moves it. */
let nav = NAV;
/** The nav line with a link `#to-<name>` added. */
const navWith = (name: string, label: string) =>
  nav.replace("</nav>", `<a id="to-${name}" href="/${name}">${label}</a></nav>`);
/** The patch adding `src/routes/<name>.tsx` and a nav link `#to-<name>` to it. */
function addPage(name: string, label: string, className?: string): string {
  const added = pageSource(name, label, className)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => `+${line}`)
    .join("\n");
  return (
    `*** Begin Patch\n*** Add File: src/routes/${name}.tsx\n${added}\n` +
    `*** Update File: src/app.tsx\n@@\n-${nav}\n+${navWith(name, label)}\n*** End Patch\n`
  );
}
const argsOf = (patch: string) => ({ target: { kind: "project" }, patch });
/** Every byte of the arguments but the closing brace: the patch string is closed, the call is not. */
const opened = (patch: string) => JSON.stringify(argsOf(patch)).slice(0, -1);

let lane: Lane;
let agent: Awaited<ReturnType<typeof openAgent>>;
let browser: Browser | undefined;
let page: Page;
const pageErrors: string[] = [];
type Mark = { readonly name: string };
const marks: Mark[] = [];
let invocation = 0x7200;
let seq = 0;

/**
 * What preview delivery counted (`project-service.preview.*`, `client-executor.preview.*`), and
 * the call sessions' steps by kind and outcome (`step.<kind>.<outcome>`).
 */
const counts: Record<string, number> = {};
const spans: Record<string, { calls: number; ms: number }> = {};
/** Preview faults the runtime logs (`source-preview` activity notes). */
const previewNotes: string[] = [];
const workGlobal = globalThis as typeof globalThis & { __karstWorkSinkV1?: WorkSinkV1 };
const previousSink = workGlobal.__karstWorkSinkV1;
workGlobal.__karstWorkSinkV1 = {
  count(name, amount) {
    if (name.includes(".preview.")) counts[name] = (counts[name] ?? 0) + amount;
  },
  span(name, ms) {
    if (!name.includes(".preview.")) return;
    const row = (spans[name] ??= { calls: 0, ms: 0 });
    row.calls += 1;
    row.ms += ms;
  },
  mark(name, fields) {
    if (name !== "project-service.call-session.step") return;
    const key = `step.${fields?.kind}.${fields?.outcome}`;
    counts[key] = (counts[key] ?? 0) + 1;
  },
};

afterAll(async () => {
  if (previousSink === undefined) delete workGlobal.__karstWorkSinkV1;
  else workGlobal.__karstWorkSinkV1 = previousSink;
  agent?.close();
  await browser?.close();
  await cleanupLifecycle();
}, 120_000);

const text = (selector: string) => page.locator(selector).textContent({ timeout: 30_000 });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const path = () => page.evaluate(() => location.pathname);
/** Coded client diagnostics the page shows (a stale slot read would publish KST_STALE_SLOT_READ). */
const diagnostics = () => page.locator("output[data-project-diagnostic]").allTextContents();
/** Whether an adopted sheet holds a rule for `selector`, at any layer or media depth. */
const hasRule = (selector: string) =>
  page.evaluate((wanted) => {
    const walk = (rules: CSSRuleList): boolean =>
      [...rules].some(
        (rule) =>
          (rule instanceof CSSStyleRule && rule.selectorText === wanted) ||
          ("cssRules" in rule && walk((rule as CSSGroupingRule).cssRules)),
      );
    return document.adoptedStyleSheets.some((sheet) => walk(sheet.cssRules));
  }, selector);
/** `selector`'s computed letter-spacing as a share of its font size. */
const spacing = (selector: string) =>
  page.evaluate((target) => {
    const style = getComputedStyle(document.querySelector(target)!);
    return Math.round((parseFloat(style.letterSpacing) / parseFloat(style.fontSize)) * 1000) / 1000;
  }, selector);

it("a streamed apply_patch adding a file page paints its link, renders it on navigation and keeps it at the save", async () => {
  const fixture = await lifecycleFixture(
    {
      "src/app.css": CSS,
      "src/app.tsx": APP,
      "src/router.ts": ROUTER,
      "src/routes/index.tsx": HOME,
    },
    {
      delivery: { ssr: false },
      routing: { directory: "src/routes", pages: "files" },
      // The fence cases below need the project's fence on.
      execution: {
        defaultExecutor: "interpreter",
        interpreterProfile: "relaxed",
        partialPreviewFence: true,
      },
      agent: { protocols: ["patch", "source-edit"] },
    },
    [],
    // The application_write case fills a catalog template; the reveal cases stream its Dialog.
    // Helm's panel loads, so its chat shows beside the app.
    { builtCatalog: true, helm: true },
  );
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "note" && event.component === "source-preview")
      previewNotes.push(event.message);
  });
  lane = await startRuntime(fixture, { activity });
  await waitForServed(lane, seq);
  agent = await openAgent(fixture.project);
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.exposeFunction("__w01Mark", (mark: Mark) => {
    marks.push(mark);
  });
  await page.addInitScript({ content: BROWSER_INIT });
  // Helm starts closed in a fresh tab; this tab chose it open, as a person driving the chat has.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("karst.helm.open") === null)
      sessionStorage.setItem("karst.helm.open", "true");
  });
  await page.goto(lane.runtime.browserUrl);
  await expect.poll(() => text("#title"), { timeout: 60_000 }).toBe("Home");
  await page.locator("#count").click();
  await expect.poll(() => text("#count")).toBe("Count 1");
  const sheetsBefore = await page.evaluate(() => document.adoptedStyleSheets.length);

  // A class no saved source uses.
  expect(await hasRule(".tracking-widest")).toBe(false);
  const patch = addPage("about", "About", "tracking-widest");
  const id = ++invocation;
  agent.notify({ phase: "start", toolName: "apply_patch" }, id);
  agent.notify({ phase: "delta", delta: opened(patch) }, id);
  await expect
    .poll(() => page.locator("#to-about").count(), {
      timeout: 60_000,
      message: JSON.stringify({ counts, previewNotes }),
    })
    .toBe(1);
  expect(await text("#count")).toBe("Count 1");
  await page.locator("#to-about").click();
  await expect.poll(() => text("#about"), { timeout: 30_000 }).toBe("About");
  expect(await path()).toBe("/about");
  expect(await text("#count")).toBe("Count 1");
  expect(await page.locator("[data-karst-not-found]").count()).toBe(0);
  expect(await spacing("#about")).toBe(0.1);

  const from = marks.length;
  agent.notify({ phase: "delta", delta: "}" }, id);
  const saved = await agent.call("apply_patch", argsOf(patch), id);
  expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
  nav = navWith("about", "About");
  agent.notify({ phase: "settled" }, id);
  await waitForServed(lane, ++seq);
  await expect
    .poll(() => marks.slice(from).some((mark) => mark.name === "browser.revision-applied"), {
      timeout: 60_000,
    })
    .toBe(true);
  expect(await text("#about")).toBe("About");
  expect(await path()).toBe("/about");
  expect(await text("#count")).toBe("Count 1");
  // The release's own sheet styles it now, and it is the only project sheet adopted.
  expect(await spacing("#about")).toBe(0.1);
  expect(await page.evaluate(() => document.adoptedStyleSheets.length)).toBe(sheetsBefore);
  // The page runs under the release: the render report lists its instance.
  await expect.poll(() => reportedModules(), { timeout: 60_000 }).toContain("src/routes/about.tsx");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 600_000);

it("a cancel after navigating to a previewed page shows the saved app's not-found page at that URL", async () => {
  // The saved sheet has `.tracking-widest` since case 1's save; this page's class it lacks.
  expect(await hasRule(".tracking-tighter")).toBe(false);
  const patch = addPage("contact", "Contact", "tracking-tighter");
  const id = ++invocation;
  agent.notify({ phase: "start", toolName: "apply_patch" }, id);
  agent.notify({ phase: "delta", delta: opened(patch) }, id);
  await expect.poll(() => page.locator("#to-contact").count(), { timeout: 60_000 }).toBe(1);
  await page.locator("#to-contact").click();
  await expect.poll(() => text("#contact"), { timeout: 30_000 }).toBe("Contact");
  expect(await spacing("#contact")).toBe(-0.05);
  agent.notify({ phase: "cancel" }, id);
  await expect
    .poll(() => page.locator("[data-karst-not-found]").count(), { timeout: 60_000 })
    .toBe(1);
  expect(await text("[data-karst-not-found]")).toContain("/contact");
  expect(await page.locator("#contact").count()).toBe(0);
  expect(await page.locator("#to-contact").count()).toBe(0);
  expect(await hasRule(".tracking-tighter")).toBe(false);
  expect(await hasRule(".tracking-widest")).toBe(true);
  expect(await path()).toBe("/contact");
  expect(await text("#count")).toBe("Count 1");
  await page.locator("#to-home").click();
  await expect.poll(() => text("#title")).toBe("Home");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("a reload of a previewed path mid-call shows the saved not-found page, then the preview", async () => {
  const patch = addPage("faq", "Questions");
  const id = ++invocation;
  agent.notify({ phase: "start", toolName: "apply_patch" }, id);
  agent.notify({ phase: "delta", delta: opened(patch) }, id);
  await expect.poll(() => page.locator("#to-faq").count(), { timeout: 60_000 }).toBe(1);
  await page.locator("#to-faq").click();
  await expect.poll(() => text("#faq"), { timeout: 30_000 }).toBe("Questions");
  // Records from document start whether the saved release's not-found page showed.
  await page.addInitScript(() => {
    const seen = { notFound: false };
    (window as unknown as { __routeSeen: typeof seen }).__routeSeen = seen;
    new MutationObserver(() => {
      if (document.querySelector("[data-karst-not-found]") !== null) seen.notFound = true;
    }).observe(document, { subtree: true, childList: true });
  });
  await page.reload();
  await expect.poll(() => text("#faq"), { timeout: 60_000 }).toBe("Questions");
  expect(await path()).toBe("/faq");
  expect(
    await page.evaluate(
      () => (window as unknown as { __routeSeen: { notFound: boolean } }).__routeSeen.notFound,
    ),
  ).toBe(true);
  agent.notify({ phase: "cancel" }, id);
  await expect
    .poll(() => page.locator("[data-karst-not-found]").count(), { timeout: 60_000 })
    .toBe(1);
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

type Written = readonly [path: string, source: string];
/** `source_edit` arguments writing each file in order. */
const writeArgs = (files: readonly Written[]) => ({
  target: { kind: "project" },
  files: files.map(([path, source]) => ({ kind: "write", path, source })),
});
/**
 * Streams a `source_edit` call writing `before`, then `source` to `path`: its argument bytes
 * through `open` (the last source string still open), then, at `finish`, the rest and the call.
 */
function streamWrite(path: string, source: string, open: string, before: readonly Written[] = []) {
  const id = ++invocation;
  const args = writeArgs([...before, [path, source]]);
  const whole = JSON.stringify(args);
  const prefix = JSON.stringify(writeArgs([...before, [path, open]])).slice(0, -'"}]}'.length);
  agent.notify({ phase: "start", toolName: "source_edit" }, id);
  agent.notify({ phase: "delta", delta: prefix }, id);
  return {
    id,
    async finish() {
      agent.notify({ phase: "delta", delta: whole.slice(prefix.length) }, id);
      const result = await agent.call("source_edit", args, id);
      agent.notify({ phase: "settled" }, id);
      return result;
    },
  };
}
const followBar = () => page.locator("[data-agent-follow]");
const status = () =>
  page.evaluate(() =>
    document.querySelector("[data-source-status]")?.getAttribute("data-source-status"),
  );

it("under a partial preview's fence Helm's portaled chat takes typing while the app takes no click", async () => {
  // Helm's chat is the app's embedded panel, which the generated root portals into the Helm aside.
  const input = page.locator("[data-helm] [data-conversation-input]");
  const typed = () => input.evaluate((element) => element.textContent ?? "");
  const why = () =>
    page.evaluate(() => {
      const target = document.querySelector("[data-helm] [data-conversation-input]");
      return JSON.stringify({
        editable: target?.getAttribute("contenteditable"),
        inert: target?.closest("[inert]")?.outerHTML.slice(0, 120) ?? null,
        mount: document.querySelector("[data-project-application]")?.hasAttribute("inert"),
      });
    });
  await expect.poll(() => input.getAttribute("contenteditable"), { timeout: 60_000 }).toBe("true");
  await page.locator("#to-home").click();
  await expect.poll(() => text("#title")).toBe("Home");
  const counted = await text("#count");
  // The open page's own component, still arriving: the page stays on it.
  const open =
    'export default function Home() { return <section><h1 id="title">Home</h1><p id="more">Mo';
  const call = streamWrite("src/routes/index.tsx", `${open}re</p></section>; }\n`, open);
  await expect
    .poll(() => page.locator("#more").count(), {
      timeout: 60_000,
      message: JSON.stringify({ counts, previewNotes }),
    })
    .toBe(1);
  expect(await status()).toBe("streaming/unsaved");
  await expect
    .poll(() => page.locator("#count").evaluate((element) => element.closest("[inert]") !== null))
    .toBe(true);
  // The app's button is under the fence: a click at its box changes nothing.
  const box = (await page.locator("#count").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await sleep(200);
  expect(await text("#count")).toBe(counted);
  // Helm's chat composer takes the person's typing.
  await input.click({ timeout: 10_000 }).catch(() => undefined);
  await page.keyboard.type("still here");
  await expect.poll(typed, { timeout: 10_000, message: await why() }).toContain("still here");
  for (let left = (await typed()).length; left > 0; left -= 1)
    await page.keyboard.press("Backspace");
  await expect.poll(typed).toBe("");
  agent.notify({ phase: "cancel" }, call.id);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  await page.locator("#count").click();
  await expect.poll(() => text("#count")).not.toBe(counted);
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("a stream writing two new file pages from / follows each and goes back to / when the gate refuses it", async () => {
  await page.locator("#to-home").click();
  await expect.poll(() => text("#title")).toBe("Home");
  await page.locator("#count").click();
  const counted = await text("#count");
  const entry = () => page.evaluate(() => navigation.currentEntry?.index);
  const start = await entry();
  const contactsOpen =
    'export default function Page() { return <section><h1 id="contacts">Contacts</h1><p>Loa';
  const contacts = `${contactsOpen}ding</p></section>; }\n`;
  const careersOpen =
    'export default function Page() { return <section><h1 id="careers">Careers</h1><p>Ask';
  // The finished second file does not type-check: the gate refuses the call, which keeps a draft.
  const careers = `${careersOpen}ed</p></section>; }\nexport const broken: number = "text";\n`;
  const id = ++invocation;
  const args = writeArgs([
    ["src/routes/contacts.tsx", contacts],
    ["src/routes/careers.tsx", careers],
  ]);
  const whole = JSON.stringify(args);
  const first = JSON.stringify(writeArgs([["src/routes/contacts.tsx", contactsOpen]])).slice(
    0,
    -'"}]}'.length,
  );
  const second = JSON.stringify(
    writeArgs([
      ["src/routes/contacts.tsx", contacts],
      ["src/routes/careers.tsx", careersOpen],
    ]),
  ).slice(0, -'"}]}'.length);
  agent.notify({ phase: "start", toolName: "source_edit" }, id);
  agent.notify({ phase: "delta", delta: first }, id);
  await expect
    .poll(() => path(), { timeout: 60_000, message: JSON.stringify({ counts, previewNotes }) })
    .toBe("/contacts");
  expect(await text("#contacts")).toBe("Contacts");
  expect(await followBar().textContent()).toContain("/contacts");
  // A Router navigation in place: the app's state stays.
  expect(await text("#count")).toBe(counted);
  agent.notify({ phase: "delta", delta: second.slice(first.length) }, id);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/careers");
  expect(await text("#careers")).toBe("Careers");
  agent.notify({ phase: "delta", delta: whole.slice(second.length) }, id);
  const result = await agent.call("source_edit", args, id);
  agent.notify({ phase: "settled" }, id);
  expect(result, JSON.stringify(result)).toMatchObject({
    status: "drafted",
    diagnostics: [{ code: "KST_TYPE_ERROR" }],
  });
  // Back to the entry the follow started from, past both pages the saved release lacks.
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/");
  expect(await entry()).toBe(start);
  await expect.poll(() => text("#title")).toBe("Home");
  expect(await followBar().count()).toBe(0);
  expect(await page.locator("#contacts, #careers").count()).toBe(0);
  // The next call starts from the saved source.
  expect(await agent.call("discard_draft", {}, ++invocation)).toMatchObject({
    status: "discarded",
  });
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

const TEAM_CARD = 'export function TeamCard() { return <p id="team-card">People</p>; }\n';

it("a followed stream whose call saves stays on the page it followed to", async () => {
  const open =
    'import { TeamCard } from "../team-card";\n' +
    'export default function Page() { return <section><h1 id="team">Team</h1><TeamCard /><p>Mo';
  const call = streamWrite("src/routes/team.tsx", `${open}re</p></section>; }\n`, open, [
    ["src/team-card.tsx", TEAM_CARD],
  ]);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/team");
  const result = await call.finish();
  expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" });
  await waitForServed(lane, ++seq);
  await expect.poll(() => followBar().count(), { timeout: 60_000 }).toBe(0);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await path()).toBe("/team");
  expect(await text("#team")).toBe("Team");
  await page.locator("#to-home").click();
  await expect.poll(() => text("#title")).toBe("Home");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("a stream writing a component no page here mounts follows to a page that imports it", async () => {
  const open = 'export function TeamCard() { return <div><p id="team-card">Our people</p><p>Mo';
  const call = streamWrite("src/team-card.tsx", `${open}re</p></div>; }\n`, open);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/team");
  expect(await text("#team-card")).toBe("Our people");
  expect(await followBar().textContent()).toContain("/team");
  agent.notify({ phase: "cancel" }, call.id);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/");
  await expect.poll(() => text("#title")).toBe("Home");
  expect(await followBar().count()).toBe(0);
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("a save that painted no preview follows to the page its change shows on, as a paint would have; a save that shows here stays", async () => {
  expect(await path()).toBe("/");
  const entry = () => page.evaluate(() => navigation.currentEntry?.index);
  /** One whole `source_edit` call writing `files`: no stream, so no preview paints. */
  const whole = async (files: readonly Written[]) => {
    const result = await agent.call("source_edit", writeArgs(files), ++invocation);
    expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" });
    await waitForServed(lane, ++seq);
  };
  // From /, the team page's save takes the page to /team.
  const team =
    'import { TeamCard } from "../team-card";\n' +
    'export default function Page() { return <section><h1 id="team">Team</h1><TeamCard /><p id="whole">Saved whole</p></section>; }\n';
  await whole([["src/routes/team.tsx", team]]);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/team");
  await expect.poll(() => text("#whole")).toBe("Saved whole");
  expect(await followBar().count()).toBe(0);
  // The next save writes the home page: back to /.
  const home = (note: string) =>
    `export default function Home() { return <section><h1 id="title">Home</h1><p id="home-whole">${note}</p></section>; }\n`;
  await whole([["src/routes/index.tsx", home("Home whole")]]);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/");
  await expect.poll(() => text("#home-whole")).toBe("Home whole");
  // A save whose change shows on this page moves nothing.
  const at = await entry();
  await whole([["src/routes/index.tsx", home("Home again")]]);
  await expect.poll(() => text("#home-whole"), { timeout: 60_000 }).toBe("Home again");
  expect(await path()).toBe("/");
  expect(await entry()).toBe(at);
  expect(await followBar().count()).toBe(0);
  // A whole application_write filling a template into a new page: the page follows there too.
  const operations = [
    {
      kind: "instance.create",
      template: { library: "BadgeElement" },
      fills: { round: { kind: "literal", value: true } },
      placement: {
        kind: "route",
        path: "src/routes/badge-list/index.tsx",
        routePath: "/badge-list",
      },
    },
  ];
  const written = await agent.call(
    "application_write",
    { target: { kind: "project" }, operations },
    ++invocation,
  );
  expect(written, JSON.stringify(written)).toMatchObject({ status: "saved" });
  await waitForServed(lane, ++seq);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/badge-list");
  await expect.poll(() => page.locator("main:has(> #count) > main > div").count()).toBe(1);
  await page.locator("#to-home").click();
  await expect.poll(() => text("#title")).toBe("Home");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("a streamed application_write creating a file page from / follows to it and goes back to / when the call is refused", async () => {
  const badge = () => page.locator("main:has(> #count) > main > div");
  expect(await path()).toBe("/");
  const entry = () => page.evaluate(() => navigation.currentEntry?.index);
  const start = await entry();
  const operations = [
    {
      kind: "instance.create",
      template: { library: "BadgeElement" },
      fills: { round: { kind: "literal", value: true } },
      placement: { kind: "route", path: "src/routes/badges/index.tsx", routePath: "/badges" },
    },
    // Refused at planning: the call refuses, and its preview reverts at settlement.
    { kind: "collection.field.add", collection: "absent", fields: [{ name: "x", type: "text" }] },
  ];
  const args = { target: { kind: "project" }, operations };
  const first = `{"target":{"kind":"project"},"operations":[${JSON.stringify(operations[0])}`;
  const whole = JSON.stringify(args);
  expect(whole.startsWith(first)).toBe(true);
  const id = ++invocation;
  agent.notify({ phase: "start", toolName: "application_write" }, id);
  // Through the first entry's closing brace: its prefix prepares and paints. The fill writes a nav
  // link into `src/app.tsx` before it creates the page file; the page is the one followed.
  agent.notify({ phase: "delta", delta: first }, id);
  await expect
    .poll(() => path(), { timeout: 60_000, message: JSON.stringify({ counts, previewNotes }) })
    .toBe("/badges");
  expect(await followBar().textContent()).toContain("/badges");
  expect(await page.locator("[data-karst-not-found]").count()).toBe(0);
  // The followed page rendered: the badge, the app's only `div` child of its `main`.
  await expect.poll(() => badge().count(), { timeout: 30_000 }).toBe(1);
  agent.notify({ phase: "delta", delta: whole.slice(first.length) }, id);
  agent.notify({ phase: "arguments-end" }, id);
  const result = await agent.call("application_write", args, id);
  expect(result, JSON.stringify(result)).toMatchObject({ status: "refused" });
  agent.notify({ phase: "settled" }, id);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/");
  expect(await entry()).toBe(start);
  await expect.poll(() => text("#title")).toBe("Home");
  expect(await followBar().count()).toBe(0);
  expect(await badge().count()).toBe(0);
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("a form control the person edited keeps the page from following", async () => {
  await page.locator("#note").fill("draft");
  const open =
    'export default function Page() { return <section><h1 id="pricing">Pricing</h1><p>Pl';
  const call = streamWrite("src/routes/pricing.tsx", `${open}ans</p></section>; }\n`, open);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("streaming/unsaved");
  // The follower decides, and shows its bar, in the task that sets the status.
  expect(await followBar().count()).toBe(0);
  expect(await path()).toBe("/");
  agent.notify({ phase: "cancel" }, call.id);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await path()).toBe("/");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

/** Whether the stream indicator's mark covers exactly `selector`'s box. */
const marked = (selector: string) =>
  page.evaluate((target) => {
    const mark = document.querySelector<HTMLElement>("[data-agent-frame] [data-agent-highlight]");
    const rect = document.querySelector(target)?.getBoundingClientRect();
    return (
      mark !== null &&
      rect !== undefined &&
      [mark.style.left, mark.style.top, mark.style.width, mark.style.height].join() ===
        [rect.left, rect.top, rect.width, rect.height].map((value) => `${value}px`).join()
    );
  }, selector);

it("the stream indicator marks the element each prefix of a streamed page wrote, and is gone after the call", async () => {
  const head =
    'export default function Home() { return <section id="home"><h1 id="title">Home</h1>' +
    '<p id="first">Fir';
  // The list's second item, closed last: it, not the open list, holds the newest bytes.
  const second = `${head}st</p><ul id="list"><li>Zero</li><li id="item">One</li>`;
  const call = streamWrite("src/routes/index.tsx", `${second}</ul></section>; }\n`, head);
  // The paragraph's text is not received yet: its opening tag is the newest rendered byte.
  await expect
    .poll(() => marked("#first"), { timeout: 60_000, message: JSON.stringify({ counts }) })
    .toBe(true);
  expect(await page.locator("[data-agent-cursor-label]").textContent()).toBe(
    "Writing Home · src/routes/index.tsx",
  );
  expect(await page.locator("[data-agent-frame-box]").count()).toBe(0);
  const delta = JSON.stringify(second.slice(head.length)).slice(1, -1);
  agent.notify({ phase: "delta", delta }, call.id);
  await expect.poll(() => marked("#item"), { timeout: 60_000 }).toBe(true);
  expect(await page.locator("[data-agent-highlight]").count()).toBe(1);
  agent.notify({ phase: "cancel" }, call.id);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  await expect
    .poll(() => page.locator("[data-agent-highlight], [data-agent-cursor]").count())
    .toBe(0);
  expect(await text("#title")).toBe("Home");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

/**
 * Streams a `source_edit` call writing `source` to `path` in steps: `to(prefix)` sends the
 * argument bytes up to `prefix` of the source, `finish` the rest and the call.
 */
function streamSteps(path: string, source: string) {
  const id = ++invocation;
  const args = writeArgs([[path, source]]);
  const whole = JSON.stringify(args);
  const head = JSON.stringify(writeArgs([[path, ""]])).slice(0, -'"}]}'.length);
  let sent = 0;
  const send = (upTo: string): void => {
    agent.notify({ phase: "delta", delta: upTo.slice(sent) }, id);
    sent = upTo.length;
  };
  agent.notify({ phase: "start", toolName: "source_edit" }, id);
  return {
    id,
    to(prefix: string): void {
      send(head + JSON.stringify(prefix).slice(1, -1));
    },
    async finish() {
      send(whole);
      const result = await agent.call("source_edit", args, id);
      agent.notify({ phase: "settled" }, id);
      return result;
    },
  };
}
const dialogs = () => page.locator('[role="dialog"]');
/**
 * What a modal dialog does to the page, none of which a held one may do. Studio's chrome (its
 * aside, resize handle and dock) is not the page, and its decorative icons are aria-hidden.
 */
const modalEffects = () =>
  page.evaluate(() => ({
    focusInDialog: document.activeElement?.closest('[role="dialog"]') != null,
    hidden: [...document.querySelectorAll('[aria-hidden="true"]')].filter(
      (element) =>
        element.closest(
          "[data-agent-frame], [data-helm-shell], [data-helm-shell-resize], [data-helm-dock]",
        ) === null,
    ).length,
    scroll: document.documentElement.style.overflow,
    pointer: document.body.style.pointerEvents,
  }));
const UNTOUCHED = { focusInDialog: false, hidden: 0, scroll: "", pointer: "" };
/** The overlay of the shown dialog as the browser paints it: its dim, its blur, whether it takes the pointer. */
const backdrop = () =>
  page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('[role="dialog"]')!.parentElement!);
    return {
      dim: style.backgroundColor,
      blur: style.backdropFilter,
      pointer: style.pointerEvents,
    };
  });
const CLEAR = { dim: "rgba(0, 0, 0, 0)", blur: "none", pointer: "none" };

const teamDialog = (intro: string) =>
  'import { createSignal } from "solid-js";\n' +
  'import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "karst/catalog";\n' +
  'import { TeamCard } from "../team-card";\n' +
  "export default function Page() {\n" +
  "  const [open, setOpen] = createSignal(false);\n" +
  `  return <section><h1 id="team">Team</h1>${intro}<p id="open">{String(open())}</p><TeamCard />` +
  '<Dialog open={open()} onOpenChange={setOpen}><DialogTrigger id="opener">Edit</DialogTrigger>' +
  '<DialogContent><DialogTitle id="dialog-title">Edit member</DialogTitle>';
const TEAM_DIALOG = teamDialog("");
const TEAM_DIALOG_BODY = `${TEAM_DIALOG}<p id="dialog-body">Name and role</p>`;
const TEAM_DIALOG_AFTER = `${TEAM_DIALOG_BODY}</DialogContent></Dialog><p id="after">More</p>`;
const TEAM_DIALOG_SOURCE = `${TEAM_DIALOG_AFTER}</section>;\n}\n`;

it("a stream writing inside a catalog Dialog of the open page holds it open until the stream leaves it, the person stays or the call ends", async () => {
  // A fresh document on the page the stream writes: no control here was edited.
  await page.goto(new URL("/team", lane.runtime.browserUrl).href);
  await expect.poll(() => text("#team"), { timeout: 60_000 }).toBe("Team");
  expect(await dialogs().count()).toBe(0);

  // Held until the person presses Stay here.
  const stayed = streamSteps("src/routes/team.tsx", TEAM_DIALOG_SOURCE);
  stayed.to(TEAM_DIALOG);
  await expect
    .poll(() => page.locator('[role="dialog"] #dialog-title').count(), {
      timeout: 60_000,
      message: JSON.stringify({ counts, previewNotes }),
    })
    .toBe(1);
  expect(await text("#dialog-title")).toBe("Edit member");
  expect(await page.locator("#dialog-title").isVisible()).toBe(true);
  // Held, not opened: the app's state says closed, and so does the dialog.
  expect(await text("#open")).toBe("false");
  expect(await dialogs().getAttribute("data-closed")).toBe("");
  expect(await modalEffects()).toEqual(UNTOUCHED);
  // Over the page, not in front of it: no dim, no blur, and what it covers takes the pointer.
  expect(await backdrop()).toEqual(CLEAR);
  // No navigation was followed: the bar is up for the held dialog.
  expect(await followBar().textContent()).toBe("Showing what the agent is writingStay here");
  await page.locator('[data-helm-dock] [data-helm-dock-action="stay"]').click();
  await expect.poll(() => dialogs().count()).toBe(0);
  expect(await followBar().count()).toBe(0);
  // The stream goes on painting, inside the dialog and past it; nothing is held for the rest of
  // the call.
  await page.evaluate(() => {
    const seen = { dialog: false };
    (window as unknown as { __stayedSeen: typeof seen }).__stayedSeen = seen;
    new MutationObserver(() => {
      if (document.querySelector('[role="dialog"]') !== null) seen.dialog = true;
    }).observe(document, { subtree: true, childList: true });
  });
  stayed.to(TEAM_DIALOG_BODY);
  stayed.to(TEAM_DIALOG_AFTER);
  await expect.poll(() => page.locator("#after").count(), { timeout: 60_000 }).toBe(1);
  expect(
    await page.evaluate(
      () => (window as unknown as { __stayedSeen: { dialog: boolean } }).__stayedSeen.dialog,
    ),
  ).toBe(false);
  expect(await dialogs().count()).toBe(0);
  expect(await followBar().count()).toBe(0);
  agent.notify({ phase: "cancel" }, stayed.id);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await dialogs().count()).toBe(0);
  expect(await page.locator("#open, #opener").count()).toBe(0);
  expect(await text("#team")).toBe("Team");

  // Held through two prefixes, closed once the stream is past it, and still closed after the save.
  const saved = streamSteps("src/routes/team.tsx", TEAM_DIALOG_SOURCE);
  saved.to(TEAM_DIALOG);
  await expect
    .poll(() => page.locator('[role="dialog"] #dialog-title').count(), { timeout: 60_000 })
    .toBe(1);
  saved.to(TEAM_DIALOG_BODY);
  await expect.poll(() => page.locator("#dialog-body").count(), { timeout: 60_000 }).toBe(1);
  expect(await page.locator('[role="dialog"]').textContent()).toContain("Name and role");
  expect(await text("#dialog-title")).toBe("Edit member");
  expect(await text("#open")).toBe("false");
  expect(await modalEffects()).toEqual(UNTOUCHED);
  expect(await followBar().count()).toBe(1);
  saved.to(TEAM_DIALOG_AFTER);
  await expect.poll(() => page.locator("#after").count(), { timeout: 60_000 }).toBe(1);
  // The candidate that painted `#after` installed with nothing held, and the bar went with it.
  expect(await dialogs().count()).toBe(0);
  expect(await followBar().count()).toBe(0);
  expect(await text("#open")).toBe("false");
  const result = await saved.finish();
  expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" });
  await waitForServed(lane, ++seq);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await dialogs().count()).toBe(0);
  expect(await text("#open")).toBe("false");
  expect(await text("#after")).toBe("More");
  // The app opens and closes it as if no hold had been: dimmed, modal, its scroll locked.
  await page.locator("#opener").click();
  await expect.poll(() => text("#open")).toBe("true");
  await expect.poll(() => dialogs().getAttribute("data-expanded")).toBe("");
  expect(await text("#dialog-title")).toBe("Edit member");
  const opened = await backdrop();
  expect(opened.dim).not.toBe(CLEAR.dim);
  expect(opened.pointer).toBe("auto");
  expect((await modalEffects()).scroll).toBe("hidden");
  await page.keyboard.press("Escape");
  await expect.poll(() => text("#open")).toBe("false");
  await expect.poll(() => dialogs().count()).toBe(0);
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 600_000);

it("a dialog of the saved page is held where the candidate has it, and a save while it is held leaves it closed", async () => {
  // The saved page's own Dialog, kept across the candidate (its trigger is the same node), at
  // another site there: a paragraph is written before it.
  await page.evaluate(() => {
    (document.querySelector("#opener") as unknown as { kept: boolean }).kept = true;
  });
  const moved = teamDialog('<p id="intro">Who we are</p>');
  const body = `${moved}<p id="dialog-body">Name, role and team</p>`;
  const call = streamSteps(
    "src/routes/team.tsx",
    `${body}</DialogContent></Dialog></section>;\n}\n`,
  );
  call.to(body);
  await expect
    .poll(() => page.locator('[role="dialog"] #dialog-body').count(), {
      timeout: 60_000,
      message: JSON.stringify({ counts, previewNotes }),
    })
    .toBe(1);
  expect(await text("#dialog-body")).toBe("Name, role and team");
  expect(await text("#intro")).toBe("Who we are");
  expect(
    await page.evaluate(
      () => (document.querySelector("#opener") as unknown as { kept?: boolean }).kept,
    ),
  ).toBe(true);
  expect(await text("#open")).toBe("false");
  expect(await page.locator("#opener").getAttribute("aria-expanded")).toBe("false");
  // Saved while held: the release renders, and the page ends, with the dialog closed.
  const result = await call.finish();
  expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" });
  await waitForServed(lane, ++seq);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await dialogs().count()).toBe(0);
  expect(await followBar().count()).toBe(0);
  expect(await text("#open")).toBe("false");
  expect(await text("#intro")).toBe("Who we are");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("a dialog of the saved page whose site the candidate gives another dialog is not held for it", async () => {
  // The saved page's Dialog and the candidate's Sheet are the same element position of `Page`,
  // so one site id; the Sheet is another component, so the saved Dialog is not continued by it.
  const sheet =
    'import { createSignal } from "solid-js";\n' +
    'import { Sheet, SheetContent, SheetTitle } from "karst/catalog";\n' +
    'import { TeamCard } from "../team-card";\n' +
    "export default function Page() {\n" +
    "  const [open] = createSignal(false);\n" +
    '  return <section><h1 id="team">Team</h1><p id="intro">Who we are</p>' +
    '<p id="open">{String(open())}</p><TeamCard /><Sheet><SheetContent>' +
    '<SheetTitle id="sheet-title">Member</SheetTitle>';
  const call = streamSteps(
    "src/routes/team.tsx",
    `${sheet}</SheetContent></Sheet></section>;\n}\n`,
  );
  call.to(sheet);
  await expect
    .poll(() => page.locator('[role="dialog"] #sheet-title').count(), {
      timeout: 60_000,
      message: JSON.stringify({ counts, previewNotes }),
    })
    .toBe(1);
  expect(await dialogs().count()).toBe(1);
  expect(await page.locator("#dialog-title, #dialog-body").count()).toBe(0);
  call.to(`${sheet}<p id="sheet-body">Role</p>`);
  await expect.poll(() => page.locator("#sheet-body").count(), { timeout: 60_000 }).toBe(1);
  expect(await dialogs().count()).toBe(1);
  expect(await page.locator("#dialog-title, #dialog-body").count()).toBe(0);
  agent.notify({ phase: "cancel" }, call.id);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await dialogs().count()).toBe(0);
  expect(await text("#intro")).toBe("Who we are");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("a stream writing inside the Dialog of a component mounted for every row holds one of them", async () => {
  const rows =
    'import { For } from "solid-js";\n' +
    'import { Dialog, DialogContent, DialogTitle } from "karst/catalog";\n' +
    "export default function Page() {\n" +
    '  return <section><h1 id="team">Team</h1><ul><For each={["Ada", "Bo", "Cy"]}>' +
    "{(name) => <Row name={name} />}</For></ul></section>;\n}\n" +
    "function Row(props: { name: string }) {\n" +
    '  return <li class="row"><span>Member</span><Dialog open={false}><DialogContent>' +
    '<DialogTitle class="row-title">Edit {props.name}</DialogTitle>';
  const call = streamSteps("src/routes/team.tsx", `${rows}</DialogContent></Dialog></li>;\n}\n`);
  call.to(rows);
  await expect
    .poll(() => page.locator(".row-title").count(), {
      timeout: 60_000,
      message: JSON.stringify({ counts, previewNotes }),
    })
    .toBe(1);
  // Three rows, one dialog: not one body and overlay per row.
  expect(await page.locator(".row").count()).toBe(3);
  expect(await dialogs().count()).toBe(1);
  const row = await page.locator(".row-title").textContent();
  expect(["Edit Ada", "Edit Bo", "Edit Cy"]).toContain(row);
  call.to(`${rows}<p class="row-body">Role</p>`);
  await expect.poll(() => page.locator(".row-body").count(), { timeout: 60_000 }).toBe(1);
  expect(await dialogs().count()).toBe(1);
  // The same row's across prefixes.
  expect(await page.locator(".row-title").textContent()).toBe(row);
  // Cancelled while held.
  agent.notify({ phase: "cancel" }, call.id);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await dialogs().count()).toBe(0);
  expect(await followBar().count()).toBe(0);
  expect(await text("#intro")).toBe("Who we are");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("a held dialog whose body throws is released and reports nothing, beside one that stays held", async () => {
  // The inner dialog's body reads state that is null while the app has it closed.
  const outer =
    'import { createSignal } from "solid-js";\n' +
    'import { Dialog, DialogContent, DialogTitle } from "karst/catalog";\n' +
    "export default function Page() {\n" +
    "  const [open] = createSignal(false);\n" +
    "  const [member] = createSignal<{ name: string } | null>(null);\n" +
    '  return <section><h1 id="team">Team</h1><Dialog open={open()}><DialogContent>' +
    '<DialogTitle id="outer-title">Members</DialogTitle>' +
    "<Dialog open={member() !== null}><DialogContent>" +
    '<DialogTitle id="inner-title">{member()!.name}</DialogTitle>';
  const more = `${outer}<p id="inner-more">Role</p></DialogContent></Dialog><p id="outer-more">Roles</p>`;
  await page.evaluate(() => {
    const seen = { inner: false };
    (window as unknown as { __revealSeen: typeof seen }).__revealSeen = seen;
    new MutationObserver(() => {
      if (document.querySelector("#inner-title, #inner-more") !== null) seen.inner = true;
    }).observe(document, { subtree: true, childList: true });
  });
  const notes = previewNotes.length;
  const call = streamSteps(
    "src/routes/team.tsx",
    `${more}</DialogContent></Dialog></section>;\n}\n`,
  );
  // The stream is inside both dialogs: the outer one is held, the inner one threw and is not.
  call.to(outer);
  await expect
    .poll(() => page.locator('[role="dialog"] #outer-title').count(), {
      timeout: 60_000,
      message: JSON.stringify({ counts, previewNotes }),
    })
    .toBe(1);
  expect(await dialogs().count()).toBe(1);
  expect(await status()).toBe("streaming/unsaved");
  call.to(more);
  await expect.poll(() => page.locator("#outer-more").count(), { timeout: 60_000 }).toBe(1);
  expect(await dialogs().count()).toBe(1);
  expect(
    await page.evaluate(
      () => (window as unknown as { __revealSeen: { inner: boolean } }).__revealSeen.inner,
    ),
  ).toBe(false);
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
  expect(previewNotes.slice(notes)).toEqual([]);
  agent.notify({ phase: "cancel" }, call.id);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await dialogs().count()).toBe(0);
  expect(await text("#open")).toBe("false");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

/** Whether `selector`'s box is wholly inside the viewport. */
const inView = (selector: string) =>
  page.evaluate((target) => {
    const rect = document.querySelector(target)?.getBoundingClientRect();
    return rect !== undefined && rect.top >= 0 && rect.bottom <= window.innerHeight;
  }, selector);
/** How far the app is scrolled: the document and every scroller around `#team`. */
const scrollY = () =>
  page.evaluate(() => {
    let top = window.scrollY;
    for (let at = document.querySelector("#team")?.parentElement; at; at = at.parentElement)
      top += at.scrollTop;
    return Math.round(top);
  });

it("the indicator scrolls each newest element below the fold into view until the person scrolls; a later call scrolls again", async () => {
  expect(await path()).toBe("/team");
  const gap = '<div style={{ height: "2000px" }} />';
  const head =
    'export default function Page() { return <section><h1 id="team">Team</h1>' +
    `${gap}<p id="far1">Fir`;
  const second = `${head}st</p>${gap}<p id="far2">Sec`;
  const third = `${second}ond</p>${gap}<p id="far3">Thi`;
  const source = `${third}rd</p></section>; }\n`;
  const call = streamSteps("src/routes/team.tsx", source);
  call.to(head);
  await expect
    .poll(() => marked("#far1"), { timeout: 60_000, message: JSON.stringify({ counts }) })
    .toBe(true);
  expect(await inView("#far1")).toBe(true);
  const first = await scrollY();
  expect(first).toBeGreaterThan(0);
  call.to(second);
  await expect.poll(() => marked("#far2"), { timeout: 60_000 }).toBe(true);
  expect(await inView("#far2")).toBe(true);
  expect(await scrollY()).toBeGreaterThan(first);
  // The person turns the wheel over the app (Helm's pane is on the left) and scrolls it. The
  // scroller is the app mount, a body child the shell's stylesheet lets overflow under a body
  // that does not; inert under the partial preview's fence, it takes no hit test, and the fence
  // scrolls it by the wheel's delta. The next paint moves the mark, not the page.
  const app = await page.locator("[data-project-application]").boundingBox();
  await page.mouse.move(app!.x + app!.width / 2, app!.y + app!.height / 2);
  const before = await scrollY();
  await page.mouse.wheel(0, -1000);
  await expect.poll(() => scrollY()).toBe(before - 1000);
  const own = await scrollY();
  call.to(third);
  await expect.poll(() => marked("#far3"), { timeout: 60_000 }).toBe(true);
  expect(await inView("#far3")).toBe(false);
  expect(await scrollY()).toBe(own);
  agent.notify({ phase: "cancel" }, call.id);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");

  // A later call scrolls again.
  const again = streamSteps("src/routes/team.tsx", source);
  again.to(head);
  await expect.poll(() => marked("#far1"), { timeout: 60_000 }).toBe(true);
  expect(await inView("#far1")).toBe(true);
  agent.notify({ phase: "cancel" }, again.id);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await text("#team")).toBe("Team");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

/**
 * Streams a `source_edit` in steps over several files: `upTo` sends the argument bytes through
 * its files, the last source string still open; `finish` sends the rest and makes the call.
 */
function streamFiles() {
  const id = ++invocation;
  let sent = "";
  agent.notify({ phase: "start", toolName: "source_edit" }, id);
  return {
    upTo(files: readonly Written[]) {
      const next = JSON.stringify(writeArgs(files)).slice(0, -'"}]}'.length);
      if (!next.startsWith(sent)) throw new Error("a step extends the bytes already sent");
      agent.notify({ phase: "delta", delta: next.slice(sent.length) }, id);
      sent = next;
    },
    async finish(files: readonly Written[]) {
      const args = writeArgs(files);
      agent.notify({ phase: "delta", delta: JSON.stringify(args).slice(sent.length) }, id);
      const result = await agent.call("source_edit", args, id);
      agent.notify({ phase: "settled" }, id);
      return result;
    },
    cancel() {
      agent.notify({ phase: "cancel" }, id);
    },
  };
}
const overlay = () => page.locator("[data-agent-overlay]");
/** Candidates this page installed. */
const applied = () => marks.filter((mark) => mark.name === "browser.preview-applied").length;
/** Runs `step` and waits for the page to install the candidate it produces. */
async function painted(step: () => void): Promise<void> {
  const before = applied();
  step();
  try {
    await expect.poll(applied, { timeout: 60_000 }).toBeGreaterThan(before);
  } catch (error) {
    // What the page and the service say about the candidate that did not paint.
    throw new Error(
      `${(error as Error).message}\n${JSON.stringify({ counts, previewNotes, shown: await diagnostics(), status: await status() })}`,
      { cause: error },
    );
  }
}
/** The lookups of a component's empty props that finished, whatever they found. */
const lookups = () =>
  ["typed", "none", "failed"].reduce(
    (sum, outcome) => sum + (counts[`project-service.preview.focus-props.${outcome}`] ?? 0),
    0,
  );
/**
 * Runs `step`, a call's first paint of a component with props, and waits for the lookup that
 * paint asks for: the next paint carries its answer.
 */
async function typed(step: () => void): Promise<void> {
  const before = lookups();
  await painted(step);
  await expect.poll(lookups, { timeout: 60_000 }).toBeGreaterThan(before);
}
/** Waits for the overlay's panel. */
async function overlaid(): Promise<void> {
  await expect
    .poll(() => overlay().count(), {
      timeout: 60_000,
      message: JSON.stringify({ counts, previewNotes }),
    })
    .toBe(1);
}
/** The modules of the page's committed component instances: what its render report lists. */
const reportedModules = () =>
  page.evaluate(() => {
    const observation = (globalThis as Record<symbol, unknown>)[
      Symbol.for("karst.runtime-observation.page")
    ] as {
      instances(): readonly { component: { declaration: { modulePath: string } } }[];
    };
    return [...new Set(observation.instances().map((row) => row.component.declaration.modulePath))];
  });
/** The page's overlay mounts so far: how many, and their total time (the work counters' span). */
const overlayMounts = () =>
  page.evaluate(
    () =>
      (
        globalThis as unknown as {
          __karstWorkSinkV1: {
            snapshot(): { spans: Record<string, { calls: number; ms: number } | undefined> };
          };
        }
      ).__karstWorkSinkV1.snapshot().spans["client-runtime.preview-overlay.mount"] ?? {
        calls: 0,
        ms: 0,
      },
  );
/** What the page's event log would hear from here on: console errors and warnings. */
function heard() {
  const messages: string[] = [];
  const listen = (message: { type(): string; text(): string }): void => {
    if (message.type() === "error" || message.type() === "warning")
      messages.push(`${message.type()} ${message.text()}`);
  };
  page.on("console", listen);
  return { messages, stop: () => page.off("console", listen) };
}

const BOARD = "src/crm-board.tsx";
const BOARD_HEAD =
  'export type Stage = "lead" | "won";\n' +
  "export function Board(props: { deals: { id: string }[]; stage: Stage; onMove: (id: string) => void }) {\n" +
  '  return <section id="board"><h2 id="board-stage">{props.stage}</h2><p id="board-count">{props.deals.length} deals</p>';

it("a streamed component with required props no page imports shows in the overlay from empty props, again at each prefix, until the page file mounts it", async () => {
  // `/` holds a control the person edited, which is never covered; this page does not.
  expect(await path()).toBe("/team");
  const first = `${BOARD_HEAD}<p id="board-first">Writ`;
  const second = `${BOARD_HEAD}<p id="board-first">Written</p><p id="board-second">Mo`;
  const third = `${BOARD_HEAD}<p id="board-first">Written</p><p id="board-second">More</p><button id="board-move" onClick={() => props.onMove("a")}>Mo`;
  const board = `${third}ve</button></section>; }\n`;
  const pageOpen =
    'import { Board } from "../crm-board";\n' +
    'export default function Page() { return <main id="deals"><Board deals={[{ id: "a" }, { id: "b" }]} stage="won" onMove={() => undefined} /><p>Pipe';
  const before = await overlayMounts();
  const call = streamFiles();
  // The first paint of the component asks for its props' types; it carries none itself.
  await typed(() => call.upTo([[BOARD, first]]));
  expect(await overlay().count()).toBe(0);
  call.upTo([[BOARD, second]]);
  await overlaid();
  // Empty values from the declared type: no deals, the union's first member.
  expect(await overlay().locator("#board-stage").textContent()).toBe("lead");
  expect(await overlay().locator("#board-count").textContent()).toBe("0 deals");
  expect(await overlay().locator("#board-first").textContent()).toBe("Written");
  expect(await overlay().locator("[role=status]").textContent()).toBe(
    `Board · ${BOARD} · not on a page yet · empty props`,
  );
  expect(await overlay().locator("[data-agent-overlay-body]").getAttribute("inert")).toBe("");
  // One bar: the panel's. Nothing of the page is marked or held under it.
  expect(await followBar().count()).toBe(0);
  expect(await page.locator("[data-agent-highlight], [data-agent-cursor]").count()).toBe(0);
  // The page under it takes no input while it is covered: the project sets the fence, which may
  // mark an ancestor of the mount (one Helm shares) rather than the mount.
  expect(
    await page
      .locator("[data-project-application]")
      .evaluate((element) => element.closest("[inert]") !== null),
  ).toBe(true);
  // The page under it is where it was, and reports no instance of the overlay's module.
  expect(await path()).toBe("/team");
  expect(await text("#team")).toBe("Team");
  expect(await reportedModules()).not.toContain(BOARD);
  // It renders again as the module grows.
  call.upTo([[BOARD, third]]);
  await expect
    .poll(() => overlay().locator("#board-second").textContent(), { timeout: 60_000 })
    .toBe("More");
  expect(await overlay().locator("#board-count").textContent()).toBe("0 deals");
  expect(await overlay().count()).toBe(1);
  // What an overlay paint cost this page: an instance over the candidate's modules and one render.
  const after = await overlayMounts();
  if (process.env["KARST_OVERLAY_COST_OUT"] !== undefined) {
    const { loadavg } = await import("node:os");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      process.env["KARST_OVERLAY_COST_OUT"],
      JSON.stringify({
        mounts: after.calls - before.calls,
        ms: after.ms - before.ms,
        load: loadavg(),
        lookup: spans["project-service.preview.focus-props.lookup"],
      }),
    );
  }
  expect(after.calls - before.calls).toBeGreaterThanOrEqual(2);
  // The page file that mounts it: the focus moves there, the overlay closes, the page follows.
  call.upTo([
    [BOARD, board],
    ["src/routes/board.tsx", pageOpen],
  ]);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/board");
  await expect.poll(() => overlay().count(), { timeout: 60_000 }).toBe(0);
  expect(await text("#deals #board-stage")).toBe("won");
  expect(await text("#deals #board-count")).toBe("2 deals");
  const result = await call.finish([
    [BOARD, board],
    ["src/routes/board.tsx", `${pageOpen}line</p></main>; }\n`],
  ]);
  expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" });
  await waitForServed(lane, ++seq);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await path()).toBe("/board");
  expect(await text("#deals #board-count")).toBe("2 deals");
  expect(await overlay().count()).toBe(0);
  // The page runs: its button's handler runs (a disposed run's closure throws) and the render
  // report lists its instance.
  await page.locator("#board-move").click();
  await expect.poll(() => reportedModules(), { timeout: 60_000 }).toContain(BOARD);
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("the overlay goes with the call's end, on Show page and on Stay here, shows again in a later call, and stays away, reporting nothing, when empty props throw", async () => {
  const EDITOR = "src/crm-editor.tsx";
  // The Router's params and location answer for the open page's address.
  const editorHead =
    'import { useLocation, useParams } from "@solidjs/router";\n' +
    'export function Editor(props: { selection: { kind: "contacts" | "deals" }; contacts: string[]; onSave: () => void }) {\n' +
    "  const params = useParams();\n" +
    "  const location = useLocation();\n" +
    '  return <form id="editor"><h2 id="editor-kind">{props.selection.kind}</h2>' +
    '<p id="editor-route">{Object.keys(params).length} params at {location.pathname}</p>';
  const shown = async (call: ReturnType<typeof streamFiles>) => {
    await typed(() => call.upTo([[EDITOR, `${editorHead}<p>Dra`]]));
    call.upTo([[EDITOR, `${editorHead}<p>Draft</p><p>Mo`]]);
    await overlaid();
    // An object prop is filled field by field.
    expect(await overlay().locator("#editor-kind").textContent()).toBe("contacts");
    expect(await overlay().locator("#editor-route").textContent()).toBe("0 params at /board");
  };

  // The call's end: a cancel reverts the candidate that defines the component.
  const cancelled = streamFiles();
  await shown(cancelled);
  cancelled.cancel();
  await expect.poll(() => overlay().count(), { timeout: 60_000 }).toBe(0);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await text("#deals #board-count")).toBe("2 deals");
  expect(
    await page
      .locator("[data-project-application]")
      .evaluate((element) => element.closest("[inert]") === null),
  ).toBe(true);

  // Show page closes it for the rest of the call.
  const dismissed = streamFiles();
  await shown(dismissed);
  await page.locator('[data-helm-dock] [data-helm-dock-action="show-page"]').click();
  expect(await overlay().count()).toBe(0);
  await painted(() => dismissed.upTo([[EDITOR, `${editorHead}<p>Draft</p><p>More</p><p>La`]]));
  expect(await overlay().count()).toBe(0);
  dismissed.cancel();
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");

  // Stay here closes it and the page follows nothing more of the call.
  const stayed = streamFiles();
  await shown(stayed);
  await page.locator('[data-helm-dock] [data-helm-dock-action="stay"]').click();
  expect(await overlay().count()).toBe(0);
  await painted(() => stayed.upTo([[EDITOR, `${editorHead}<p>Draft</p><p>More</p><p>La`]]));
  expect(await overlay().count()).toBe(0);
  await painted(() =>
    stayed.upTo([
      [EDITOR, `${editorHead}<p>Draft</p><p>More</p><p>Last</p></form>; }\n`],
      [
        "src/routes/editor.tsx",
        'export default function Page() { return <main><h1 id="editor-page">Editor</h1><p>Mo',
      ],
    ]),
  );
  expect(await path()).toBe("/board");
  expect(await overlay().count()).toBe(0);
  stayed.cancel();
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");

  // A later call shows it again.
  const later = streamFiles();
  await shown(later);
  later.cancel();
  await expect.poll(() => overlay().count(), { timeout: 60_000 }).toBe(0);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");

  // A component that throws on empty props: no panel, no note, and no failure anywhere.
  const BROKEN = "src/crm-broken.tsx";
  const brokenHead =
    "export function Broken(props: { rows: { title: string }[] }) {\n" +
    '  document.body.dataset.broken = String(Number(document.body.dataset.broken ?? "0") + 1);\n' +
    '  return <div id="broken"><h2>{props.rows[0].title}</h2>';
  /** How many times the component's body ran. */
  const brokenRuns = () => page.evaluate(() => Number(document.body.dataset["broken"] ?? "0"));
  const notesBefore = previewNotes.length;
  const log = heard();
  const layer = await page.locator("[data-agent-frame]").innerHTML();
  const broken = streamFiles();
  await typed(() => broken.upTo([[BROKEN, `${brokenHead}<p>Dra`]]));
  await painted(() => broken.upTo([[BROKEN, `${brokenHead}<p>Draft</p><p>Mo`]]));
  await expect
    .poll(brokenRuns, { timeout: 60_000, message: JSON.stringify({ counts, previewNotes }) })
    .toBe(1);
  expect(await overlay().count()).toBe(0);
  expect(await page.locator("#broken").count()).toBe(0);
  // Nothing is left in the frame layer.
  expect(await page.locator("[data-agent-frame]").innerHTML()).toBe(layer);
  // The preview itself stands, and the page shows what it showed.
  expect(await status()).toBe("streaming/unsaved");
  expect(await text("#deals #board-count")).toBe("2 deals");
  expect(await diagnostics()).toEqual([]);
  expect(previewNotes.slice(notesBefore)).toEqual([]);
  // A later paint mounts it again, since more of the module's text may make it render; this one
  // throws again.
  await painted(() => broken.upTo([[BROKEN, `${brokenHead}<p>Draft</p><p>More</p><p>La`]]));
  await expect.poll(brokenRuns, { timeout: 60_000 }).toBe(2);
  expect(await overlay().count()).toBe(0);
  broken.cancel();
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  log.stop();
  expect(log.messages).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("a component that navigates with empty props, as it renders, from a timer, through a search-param setter and a query's redirect, shows in the overlay and moves nothing", async () => {
  // The queries' sources, saved first: a query source from another module is a `GET` export
  // (KST_ROUTER_QUERY_SOURCE_INVALID), one per query (KST_SERVER_FUNCTION_SHARED_BY_QUERIES), and
  // a namespace import of the Router beside a `"use server"` function refuses on the server.
  const GATE: Written = [
    "src/crm-gate.ts",
    'import { GET } from "@solidjs/web/server-functions";\n' +
      'import { redirect } from "@solidjs/web";\n' +
      'export const guardGate = GET(async () => { "use server"; throw redirect("/about"); });\n' +
      'export const spareGate = GET(async () => { "use server"; throw redirect("/about"); });\n',
  ];
  const GUARD = "src/crm-guard.tsx";
  const guardHead =
    'import { query, useNavigate, useSearchParams } from "@solidjs/router";\n' +
    'import * as Router from "@solidjs/router";\n' +
    'import { guardGate, spareGate } from "./crm-gate";\n' +
    // The overlay's `query` is its stand-in, a namespace member's too (BUGS #1582): its key is no
    // page query's, and a call rejects before the Router or the source sees it.
    'const gate = query(guardGate, "guard-gate");\n' +
    'const spare = Router.query(spareGate, "guard-spare");\n' +
    "export function Guard(props: { contact: { name: string } | null }) {\n" +
    "  const navigate = useNavigate();\n" +
    "  const [, setSearch] = useSearchParams();\n" +
    '  navigate("/about");\n' +
    '  setSearch({ tab: "signed-out" });\n' +
    "  gate().catch(() => undefined);\n" +
    "  spare().catch(() => undefined);\n" +
    '  setTimeout(() => navigate("/about", { replace: true }), 30);\n' +
    '  return <p id="guard" data-key={gate.key} data-spare={spare.key}>signed out{props.contact?.name}';
  const gateSaved = await streamFiles().finish([GATE]);
  expect(gateSaved, JSON.stringify(gateSaved)).toMatchObject({ status: "saved" });
  await waitForServed(lane, ++seq);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  // The page's own mount, marked: a navigation away and back would build another.
  const marked = () =>
    page.evaluate(
      () => (document.querySelector("#deals") as { kept?: boolean } | null)?.kept === true,
    );
  await page.evaluate(() => {
    (document.querySelector("#deals") as unknown as { kept: boolean }).kept = true;
  });
  const address = () => page.evaluate(() => location.href);
  const here = await address();
  const entries = await page.evaluate(() => history.length);
  const log = heard();
  const call = streamFiles();
  await typed(() => call.upTo([[GUARD, `${guardHead}<span>Dra`]]));
  call.upTo([[GUARD, `${guardHead}<span>Draft</span><span>Mo`]]);
  await overlaid();
  expect(await overlay().locator("#guard").textContent()).toContain("signed out");
  expect(await overlay().locator("#guard").getAttribute("data-key")).toBe(
    "preview-overlay:guard-gate",
  );
  expect(await overlay().locator("#guard").getAttribute("data-spare")).toBe(
    "preview-overlay:guard-spare",
  );
  // Past the timer's navigation too.
  await page.waitForTimeout(300);
  expect(await overlay().count()).toBe(1);
  expect(await address()).toBe(here);
  expect(await page.evaluate(() => history.length)).toBe(entries);
  expect(await marked()).toBe(true);
  expect(await text("#deals #board-count")).toBe("2 deals");
  // Following goes on: the call's page is opened.
  call.upTo([
    [GUARD, `${guardHead}<span>Draft</span><span>More</span></p>; }\n`],
    [
      "src/routes/guarded.tsx",
      'export default function Page() { return <main><h1 id="guarded">Guarded</h1><p>Mo',
    ],
  ]);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/guarded");
  expect(await text("#guarded")).toBe("Guarded");
  expect(await overlay().count()).toBe(0);
  call.cancel();
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  await expect.poll(() => path(), { timeout: 30_000 }).toBe("/board");
  log.stop();
  expect(log.messages).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

const STORE = "src/crm-store.ts";
/** Shared async work behind a module flag, and a module's listener array. */
const STORE_SOURCE = `let state = "idle";
const listeners: (() => void)[] = [];
export async function loadOnce(): Promise<string> {
  if (state !== "idle") return state;
  state = "loading";
  await new Promise((resolve) => setTimeout(resolve, 50));
  state = "ready";
  return state;
}
export const stateOf = (): string => state;
export const listen = (fn: () => void): void => void listeners.push(fn);
export const emit = (): number => {
  for (const fn of listeners) fn();
  return listeners.length;
};
`;
const STORE_PAGE_OPEN = `import { createSignal } from "solid-js";
import { emit, loadOnce, stateOf } from "../crm-store";
export default function Page() {
  const [shown, show] = createSignal("");
  return <main id="store"><p id="store-shown">{shown()}</p>
    <button id="store-load" onClick={() => void loadOnce().then((state) => show(state))}>Load</button>
    <button id="store-emit" onClick={() => show(stateOf() + ":" + emit())}>Emit</button><p>Mo`;

it("the overlay's component runs its own copy of a saved module: the page's module state and listeners are untouched, and the page uses them afterwards", async () => {
  // A streamed write: its save's preparation is chained on the painted preview's, whose page file
  // is still open, and reads the module's private bindings through the page's handlers.
  const saving = streamFiles();
  await painted(() =>
    saving.upTo([
      [STORE, STORE_SOURCE],
      ["src/routes/store.tsx", STORE_PAGE_OPEN],
    ]),
  );
  const saved = await saving.finish([
    [STORE, STORE_SOURCE],
    ["src/routes/store.tsx", `${STORE_PAGE_OPEN}re</p></main>; }\n`],
  ]);
  expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
  await waitForServed(lane, ++seq);
  await page.goto(new URL("/store", lane.runtime.browserUrl).href);
  await expect.poll(() => text("#store-shown"), { timeout: 60_000 }).toBe("");

  const WIDGET = "src/crm-widget.tsx";
  // Starts the shared load and leaves a listener that throws, as it renders.
  const widgetHead =
    'import { listen, loadOnce, stateOf } from "./crm-store";\n' +
    "export function Widget(props: { label: string }) {\n" +
    "  void loadOnce();\n" +
    '  listen(() => { throw new Error("the overlay\'s listener ran"); });\n' +
    // An element child that reads the saved module's private `state` through its export.
    '  return <aside id="widget"><b id="widget-state">{stateOf()}</b>{props.label}';
  const call = streamFiles();
  await typed(() => call.upTo([[WIDGET, `${widgetHead}<p>Dra`]]));
  call.upTo([[WIDGET, `${widgetHead}<p>Draft</p><p>Mo`]]);
  await overlaid();
  // The overlay's copy of the module started loading.
  expect(await overlay().locator("#widget-state").textContent()).toBe("loading");
  // The overlay closes mid-load, with its preview.
  call.cancel();
  await expect.poll(() => overlay().count(), { timeout: 60_000 }).toBe(0);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  // The page's copy never started, holds no listener of the overlay's, and loads to its end.
  await page.locator("#store-emit").click();
  await expect.poll(() => text("#store-shown")).toBe("idle:0");
  await page.locator("#store-load").click();
  await expect.poll(() => text("#store-shown"), { timeout: 30_000 }).toBe("ready");
  await page.locator("#store-emit").click();
  await expect.poll(() => text("#store-shown")).toBe("ready:0");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

it("an overlay component that never ends with empty props, or leaves timers running, ends on its own budget and with its overlay: the page keeps working", async () => {
  const GRID = "src/crm-grid.tsx";
  // `columns` fills as 0: `n % 0` is NaN, so the loop runs until the overlay's budget ends.
  const gridHead =
    "export function Grid(props: { columns: number }) {\n" +
    '  document.body.dataset.grid = String(Number(document.body.dataset.grid ?? "0") + 1);\n' +
    "  const cells = [1];\n" +
    "  while (cells.length % props.columns !== 0) cells.push(0);\n" +
    '  return <ol id="grid"><li>{cells.length}</li>';
  const dataset = (name: string) =>
    page.evaluate((key) => Number(document.body.dataset[key] ?? "0"), name);
  /**
   * The page's own code runs: its shell's counter counts. The click is the script's, since a
   * partial preview's fence keeps the person's from the page while the call streams.
   */
  const pageRuns = async () => {
    const count = Number((await text("#count"))!.replace("Count ", ""));
    await page.evaluate(() => document.querySelector<HTMLElement>("#count")!.click());
    await expect.poll(() => text("#count")).toBe(`Count ${String(count + 1)}`);
  };
  const log = heard();
  const notesBefore = previewNotes.length;
  const looping = streamFiles();
  await typed(() => looping.upTo([[GRID, `${gridHead}<li>Dra`]]));
  await painted(() => looping.upTo([[GRID, `${gridHead}<li>Draft</li><li>Mo`]]));
  await expect
    .poll(() => dataset("grid"), {
      timeout: 60_000,
      message: JSON.stringify({ counts, previewNotes }),
    })
    .toBe(1);
  expect(await overlay().count()).toBe(0);
  expect(await status()).toBe("streaming/unsaved");
  await pageRuns();
  // Its budget ran out with these props: later paints of the call do not run it again.
  await painted(() => looping.upTo([[GRID, `${gridHead}<li>Draft</li><li>More</li><li>La`]]));
  await page.waitForTimeout(100);
  expect(await dataset("grid")).toBe(1);
  expect(await diagnostics()).toEqual([]);
  expect(previewNotes.slice(notesBefore)).toEqual([]);
  looping.cancel();
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  await pageRuns();

  // An interval, a document listener and a timer that throws, left by the component.
  const TICKER = "src/crm-ticker.tsx";
  const tickerHead =
    "export function Ticker(props: { label: string }) {\n" +
    "  const tick = () => {\n" +
    '    document.body.dataset.ticks = String(Number(document.body.dataset.ticks ?? "0") + 1);\n' +
    "  };\n" +
    "  setInterval(tick, 10);\n" +
    '  document.addEventListener("overlay-probe", tick);\n' +
    '  return <p id="ticker">ticking{props.label}';
  const ticking = streamFiles();
  await typed(() => ticking.upTo([[TICKER, `${tickerHead}<span>Dra`]]));
  ticking.upTo([[TICKER, `${tickerHead}<span>Draft</span><span>Mo`]]);
  await overlaid();
  await expect.poll(() => dataset("ticks"), { timeout: 30_000 }).toBeGreaterThan(3);
  ticking.cancel();
  await expect.poll(() => overlay().count(), { timeout: 60_000 }).toBe(0);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  // What it left with the browser runs none of its code any more.
  const ticks = await dataset("ticks");
  await page.evaluate(() => document.dispatchEvent(new Event("overlay-probe")));
  await page.waitForTimeout(200);
  expect(await dataset("ticks")).toBe(ticks);
  await pageRuns();
  await page.locator("#store-emit").click();
  await expect.poll(() => text("#store-shown")).toBe("ready:0");
  log.stop();
  expect(log.messages).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 300_000);

/**
 * A project whose Router is a `createRouter` table: `Home` declared in the table's module, a
 * layout, a static row, a lazy row, and `Contacts` on a second address.
 */
const TABLE_APP = `import "./app.css";
import { createRouter, type RouteSectionProps } from "@solidjs/router";
import { lazy } from "solid-js";
import { Contacts } from "./contacts";
function Home() { return <h1 id="title">Home</h1>; }
function Shell(props: RouteSectionProps) { return <section id="crm">{props.children}</section>; }
const Router = createRouter({
  routes: [
    { path: "/", component: Home },
    {
      path: "/crm",
      component: Shell,
      children: [
        { path: "/contacts", component: Contacts },
        { path: "/deals", component: lazy(() => import("./deals")) },
      ],
    },
    { path: "/people", component: Contacts },
  ],
});
export default function App() {
  return <main><nav><a id="to-home" href="/">Home</a><a id="to-people" href="/people">People</a></nav><Router /></main>;
}
`;

it("in a project whose Router is a createRouter table, a stream writing a row's module follows to its address, marks the newest element there and goes back after a refusal; the table's own module and a page already showing the module stay", async () => {
  // A stack of its own: routing is locked, so the file-pages project cannot become a table.
  agent?.close();
  await page?.close();
  await cleanupLifecycle();
  pageErrors.length = 0;
  const fixture = await lifecycleFixture(
    {
      "src/app.css": CSS,
      "src/app.tsx": TABLE_APP,
      "src/contacts.tsx":
        'import { Card } from "./card";\n' +
        'export function Contacts() { return <section><h1 id="contacts">Contacts</h1><Card /></section>; }\n',
      "src/card.tsx": 'export function Card() { return <p id="card">Card</p>; }\n',
      "src/deals.tsx": 'export default function Deals() { return <h1 id="deals">Deals</h1>; }\n',
    },
    {
      delivery: { ssr: false },
      execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
      agent: { protocols: ["patch", "source-edit"] },
    },
  );
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "note" && event.component === "source-preview")
      previewNotes.push(event.message);
  });
  lane = await startRuntime(fixture, { activity });
  await waitForServed(lane, 0);
  agent = await openAgent(fixture.project);
  browser ??= await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(lane.runtime.browserUrl);
  await expect.poll(() => text("#title"), { timeout: 60_000 }).toBe("Home");
  const entry = () => page.evaluate(() => navigation.currentEntry?.index);
  const start = await entry();

  // `Contacts`' module, on `/crm/contacts` under the `/crm` layout and on `/people`, written in two
  // prefixes: the page opens its first address.
  const open =
    'export function Contacts() { return <section><h1 id="contacts">Contacts</h1><p id="first">Fir';
  const second = `${open}st</p><ul><li>Zero</li><li id="item">One</li>`;
  // The finished file does not type-check: the gate refuses the call, which keeps a draft.
  const source = `${second}</ul></section>; }\nexport const broken: number = "text";\n`;
  const prefix = (written: string) =>
    JSON.stringify(writeArgs([["src/contacts.tsx", written]])).slice(0, -'"}]}'.length);
  const args = writeArgs([["src/contacts.tsx", source]]);
  const whole = JSON.stringify(args);
  const id = ++invocation;
  agent.notify({ phase: "start", toolName: "source_edit" }, id);
  agent.notify({ phase: "delta", delta: prefix(open) }, id);
  await expect
    .poll(() => path(), { timeout: 60_000, message: JSON.stringify({ counts, previewNotes }) })
    .toBe("/crm/contacts");
  expect(await text("#contacts")).toBe("Contacts");
  expect(await followBar().textContent()).toContain("/crm/contacts");
  agent.notify({ phase: "delta", delta: prefix(second).slice(prefix(open).length) }, id);
  await expect.poll(() => marked("#item"), { timeout: 60_000 }).toBe(true);
  expect(await page.locator("[data-agent-cursor-label]").textContent()).toBe(
    "Writing Contacts · src/contacts.tsx",
  );
  agent.notify({ phase: "delta", delta: whole.slice(prefix(second).length) }, id);
  const result = await agent.call("source_edit", args, id);
  agent.notify({ phase: "settled" }, id);
  expect(result, JSON.stringify(result)).toMatchObject({
    status: "drafted",
    diagnostics: [{ code: "KST_TYPE_ERROR" }],
  });
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/");
  expect(await entry()).toBe(start);
  await expect.poll(() => text("#title")).toBe("Home");
  expect(await followBar().count()).toBe(0);
  await expect
    .poll(() => page.locator("[data-agent-highlight], [data-agent-cursor]").count())
    .toBe(0);
  expect(await agent.call("discard_draft", {}, ++invocation)).toMatchObject({
    status: "discarded",
  });

  // The lazy row `/crm/deals`: its module is the one `lazy(() => import("./deals"))` loads.
  const deals = 'export default function Deals() { return <section><h1 id="deals">Deals</h1><p>Op';
  const call = streamWrite("src/deals.tsx", `${deals}en</p></section>; }\n`, deals);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/crm/deals");
  expect(await text("#deals")).toBe("Deals");
  agent.notify({ phase: "cancel" }, call.id);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/");
  await expect.poll(() => text("#title")).toBe("Home");

  // A component only `Contacts` renders: the table's module, which imports every page and declares
  // `Home`, adds no `/` to its addresses, so the page follows from `/`.
  const card = 'export function Card() { return <div><p id="card">Card</p><p>Mo';
  const carded = streamWrite("src/card.tsx", `${card}re</p></div>; }\n`, card);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/crm/contacts");
  agent.notify({ phase: "cancel" }, carded.id);
  await expect.poll(() => path(), { timeout: 60_000 }).toBe("/");

  // On `/people`, which shows `Contacts`: a stream of its module stays, as does one of the table's
  // own module (the nav), which is no page.
  await page.locator("#to-people").click();
  await expect.poll(() => text("#contacts")).toBe("Contacts");
  const people = streamWrite("src/contacts.tsx", `${open}st</p></section>; }\n`, open);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("streaming/unsaved");
  expect(await path()).toBe("/people");
  expect(await followBar().count()).toBe(0);
  agent.notify({ phase: "cancel" }, people.id);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  // The whole file, its entry closed: a complete candidate.
  const navCall = ++invocation;
  const navArgs = writeArgs([["src/app.tsx", TABLE_APP.replace(">People<", ">Persons<")]]);
  agent.notify({ phase: "start", toolName: "source_edit" }, navCall);
  agent.notify({ phase: "delta", delta: JSON.stringify(navArgs).slice(0, -1) }, navCall);
  await expect.poll(() => text("#to-people"), { timeout: 60_000 }).toBe("Persons");
  expect(await path()).toBe("/people");
  expect(await followBar().count()).toBe(0);
  agent.notify({ phase: "cancel" }, navCall);
  await expect.poll(() => status(), { timeout: 60_000 }).toBe("saved");
  expect(await path()).toBe("/people");
  expect(pageErrors).toEqual([]);
  expect(await diagnostics()).toEqual([]);
}, 600_000);

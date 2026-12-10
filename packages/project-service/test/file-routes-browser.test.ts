/**
 * File pages through the real project runtime, host Worker, gateway and
 * browser runtime: a small multi-file application under `routing.pages: "files"` opens a deep link
 * (compiled SSR then hydration, or CSR), navigates through its layout, reads a page's preloaded
 * query, changes a page's `route.matchFilters`, shows a live body edit, and keeps the state of a
 * mounted layout and page when a sibling route file is added. A restart serves the accepted revision
 * again from history without a new browser release. CSR runs with both compiled and default
 * interpreted Routers (the default interprets both hosts), each with an interpreted page: deep
 * links, layout navigation and live body edits without a native build of that page. The default
 * journey also adds a compiled page. Both CSR journeys render the entry the starters ship, with a
 * default `<Title>` and `<Meta>`, and edit a value it reads while a page with its own is mounted.
 * Interpreted SSR is deferred: interpreted rendering dependencies refuse when SSR is enabled.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  stop,
  submitSource,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";

const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
/** The browser work sink of the live measurement tools; it mirrors each mark to `__w01Mark`. */
const { BROWSER_INIT } = (await import(
  pathToFileURL(join(import.meta.dirname, "../../../tools/work-counters/live-common.mjs")).href
)) as { readonly BROWSER_INIT: string };
const { chromium } = requireClient("playwright") as typeof import("playwright");
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
afterAll(async () => {
  await browser?.close();
}, 120_000);

const ROUTER = `import { createRouter, intentPreload } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { pageRoutes } from "virtual:file-routes";
export const Router = createRouter({ routes: fileRoutes(pageRoutes), preloadLinks: intentPreload() });
export const { paths } = Router;
`;
const APP = `import "./App.css";
import { createSignal } from "solid-js";
import { Router } from "./router";
export default function App() {
  const [count, setCount] = createSignal(0);
  return <main><button id="app-count" onClick={() => setCount(count() + 1)}>App {count()}</button><Router /></main>;
}
`;
/** The entry the starters ship, with this journey's two probes as siblings in its fragment. */
const TITLED_APP = `import "./App.css";
import { Meta, Title } from "@solidjs/meta";
import { provideApp } from "karst/catalog";
import { Show, createSignal } from "solid-js";
import { app } from "./app-config";
import { Router } from "./router";
export default function App() {
  provideApp(app);
  const [count, setCount] = createSignal(0);
  return (
    <>
      <button id="app-count" onClick={() => setCount(count() + 1)}>App {count()}</button>
      <b id="app-name">{app.name}</b>
      <Title>{app.title ?? app.name}</Title>
      <Show when={app.description}>
        <Meta name="description" content={app.description} />
      </Show>
      <Router>{(props) => props.children}</Router>
    </>
  );
}
`;
const APP_CONFIG = (name: string) =>
  `import type { AppConfig } from "karst/catalog";\nexport const app: AppConfig = { name: ${JSON.stringify(name)}, description: ${JSON.stringify(`Desc ${name}`)} };\n`;
const DATA = `import { GET } from "@solidjs/web/server-functions";
export const loadPerson = GET(async (id: string): Promise<string> => { "use server"; return "loaded " + id; });
`;
const HOME = `import { paths } from "../router";
export default function Home() { return <section><h1 id="home">Home</h1><a id="to-one" href={paths.people(1)}>One</a></section>; }
`;
const LAYOUT = `import { createSignal } from "solid-js";
import { Router } from "../router";
export default function People(props: { children?: unknown }) {
  const [count, setCount] = createSignal(0);
  return <section><h2 id="layout">People</h2>
    <button id="layout-count" onClick={() => setCount(count() + 1)}>Layout {count()}</button>
    <a id="to-two" href={Router.paths.people(2)}>Two</a><a id="to-three" href="/people/3">Three</a><a id="to-about" href="/about">About</a>
    <a id="to-notes" href="/people/notes">Notes</a>
    {props.children}</section>;
}
`;
/** The person page, which declares its own query as generated pages do; `up` reaches `src/`. */
const PERSON = (
  label: string,
  ids: readonly string[],
  titled = false,
  up = "../../",
) => `import { query, useParams } from "@solidjs/router";
import { Loading, createMemo, createSignal } from "solid-js";
${titled ? 'import { Meta, Title } from "@solidjs/meta";\n' : ""}import { loadPerson } from "${up}people-data";
const person = query(loadPerson, "person");
export const route = { preload: ({ params }: { params: { id: string } }) => person(params.id), matchFilters: { id: ${JSON.stringify(ids)} } };
export default function Person() {
  const params = useParams();
  const name = createMemo(() => person(params.id ?? ""));
  const [count, setCount] = createSignal(0);
  return <article>${titled ? '<Title>Page title</Title><Meta name="description" content="Page desc" />' : ""}<h3 id="person">${label} {params.id}</h3>
    <button id="page-count" onClick={() => setCount(count() + 1)}>Page {count()}</button>
    <Loading fallback={<i>wait</i>}><p id="name">{name()}</p></Loading></article>;
}
`;
// A mixed route file: its GET reads a module only it imports and declines without `?data`,
// so the request falls through to its page. The `"use esm"` route file's handler runs as an ES
// module, so the helper it imports is `"use esm"` too: on the default interpreted server a plain
// helper refuses (KST_HTTP_HANDLER_PROFILE_UNSUPPORTED `handler-dependency`).
const ABOUT = `"use esm";
import { secret } from "../server-secret";
export function GET(event: { request: Request }) {
  return new URL(event.request.url).searchParams.has("data") ? { secret: secret() } : undefined;
}
export default function About() { return <h1 id="about">About</h1>; }
`;
const SECRET = `"use esm";
export function secret(): string { return "SERVER-ONLY-SECRET"; }
`;
/** A page under the layout that the relaxed interpreter runs; its label text appears in no native script. */
const NOTES = (label: string) => `"use interpreter";
import { createSignal } from "solid-js";
export default function Notes() {
  const [count, setCount] = createSignal(0);
  return <article><h3 id="notes">${label}</h3>
    <button id="notes-count" onClick={() => setCount(count() + 1)}>Notes {count()}</button></article>;
}
`;
const NOTES_LABELS = ["interpreted notes alpha", "interpreted notes beta"] as const;

type Page = Awaited<ReturnType<NonNullable<typeof browser>["newPage"]>>;
const text = (page: Page, selector: string) =>
  page.locator(selector).textContent({ timeout: 30_000 });
/** The document's title and the content of each description `<meta>`. */
const head = (page: Page) =>
  page.evaluate(() => [
    document.title,
    ...[...document.head.querySelectorAll('meta[name="description"]')].map((meta) =>
      meta.getAttribute("content"),
    ),
  ]);
type Mark = { readonly name: string; readonly fields?: Record<string, unknown> };
/** The browser marks of `page`, kept across its document loads. */
async function observeMarks(page: Page): Promise<Mark[]> {
  const marks: Mark[] = [];
  await page.exposeFunction("__w01Mark", (mark: Mark) => {
    marks.push(mark);
  });
  await page.addInitScript({ content: BROWSER_INIT });
  return marks;
}
/** The browser's next revision outcome after mark `from`: applied in place, held, refused or reloaded. */
const REVISION_OUTCOME =
  /^browser\.(revision-applied|revision-held|revision-refused|revision-terminal|reload-chosen)$/u;
async function nextRevisionOutcome(marks: readonly Mark[], from: number): Promise<string> {
  await expect
    .poll(() => marks.slice(from).some((mark) => REVISION_OUTCOME.test(mark.name)), {
      timeout: 60_000,
    })
    .toBe(true);
  return marks.slice(from).find((mark) => REVISION_OUTCOME.test(mark.name))!.name;
}

async function servedRelease(lane: Lane) {
  const accepted = lane.history.accepted();
  if (accepted === null) throw new Error("no accepted revision");
  const loaded = await lane.history.loadAcceptedRevision({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  } as never);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
    throw new Error(JSON.stringify(loaded));
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  return publication.receipt;
}

/** The page's browser work counters (the live measurement sink `BROWSER_INIT` installs). */
const browserCounts = (page: Page) =>
  page.evaluate(
    () =>
      (
        globalThis as unknown as {
          __karstWorkSinkV1: { snapshot(): { counts: Record<string, number> } };
        }
      ).__karstWorkSinkV1.snapshot().counts,
  );
const ready = (page: Page) =>
  page.waitForFunction(
    () => document.querySelector("div[data-project-application]:not([inert])") !== null,
  );

describe.each([
  { mode: "SSR", ssr: true, compiled: true },
  { mode: "CSR compiled", ssr: false, compiled: true },
  { mode: "CSR interpreted", ssr: false, compiled: false },
])("file pages ($mode)", ({ ssr, compiled }) => {
  afterAll(async () => {
    await cleanupLifecycle();
  }, 120_000);

  test("deep link, layout navigation, preload, filter change, live edit and a kept layout across a sibling addition", async () => {
    // Each execution mode needs its own fresh project; the browser is shared across the file.
    // Interpreted SSR is deferred, so only the CSR applications hold the interpreted page.
    const interpreted = !ssr;
    // On both clients the entry renders default head tags and the person page its own.
    const titled = !ssr;
    const selected = await lifecycleFixture(
      {
        "src/app.tsx": titled ? TITLED_APP : APP,
        "src/App.css": '@import "tailwindcss";\n',
        "src/router.ts": ROUTER,
        "src/people-data.ts": DATA,
        "src/routes/index.tsx": HOME,
        "src/routes/people.tsx": LAYOUT,
        "src/routes/people/[id].tsx": PERSON("Person", ["1", "2"], titled),
        ...(interpreted ? { "src/routes/people/notes.tsx": NOTES(NOTES_LABELS[0]) } : {}),
        ...(titled ? { "src/app-config.ts": APP_CONFIG("First") } : {}),
      },
      {
        delivery: { ssr },
        routing: { directory: "src/routes", pages: "files" },
        ...(compiled
          ? { execution: { defaultExecutor: "esm", interpreterProfile: "relaxed" } }
          : {}),
      },
      [],
      titled ? { builtCatalog: true } : {},
    );
    let lane = await startRuntime(selected);
    let seq = 0;
    await waitForServed(lane, seq);
    browser ??= await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    const page = await browser.newPage();
    const marks = await observeMarks(page);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "document") documents.push(new URL(request.url()).pathname);
    });
    const serverCalls: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/_server/") && path !== "/_server/query-refresh") serverCalls.push(path);
    });
    const scripts: Promise<string>[] = [];
    page.on("response", (served) => {
      if (served.request().resourceType() === "script") scripts.push(served.text().catch(() => ""));
    });

    // A deep link renders the layout and the page with the page's preloaded query: on the server
    // under SSR, in the browser under CSR (the first document carries no page).
    const response = await page.goto(`${lane.runtime.browserUrl}people/2`);
    const html = await response!.text();
    if (ssr) {
      expect(html).toContain("data-ssr-root");
      expect(html).toMatch(/People[\s\S]*Person <!--\$-->2[\s\S]*loaded 2/u);
    } else {
      expect(html).not.toContain("data-ssr-root");
      expect(html).not.toContain("loaded 2");
    }
    await ready(page);
    expect(await page.locator("output[data-project-diagnostic]").allTextContents()).toEqual([]);
    await expect.poll(() => text(page, "#person")).toBe("Person 2");
    await expect.poll(() => text(page, "#name")).toBe("loaded 2");
    expect(await text(page, "#layout")).toBe("People");
    // Live (hydrated under SSR): the layout's and the page's state respond.
    await page.locator("#layout-count").click();
    await page.locator("#page-count").click();
    await expect.poll(() => text(page, "#layout-count")).toBe("Layout 1");
    await expect.poll(() => text(page, "#page-count")).toBe("Page 1");

    // Client navigation into and through the layout; each page reads its own preloaded query.
    // A level's route identity is its own match (route id and the params its path and its
    // ancestors' paths name): the child's `id` resets the page and keeps the layout's state.
    await page.goto(`${lane.runtime.browserUrl}`);
    await ready(page);
    // Typed paths: `paths` exported by the router module, and `Router.paths` read through the
    // Router's slot handle, while a page exports `route` (the compiled Router is lazy).
    expect(await page.locator("#to-one").getAttribute("href")).toBe("/people/1");
    const opened = documents.length;
    // `preloadLinks: intentPreload()` runs the target's `route.preload` on hover.
    const beforeHover = serverCalls.length;
    await page.locator("#to-one").hover();
    await expect.poll(() => serverCalls.length).toBeGreaterThan(beforeHover);
    await page.locator("#to-one").click();
    await expect.poll(() => text(page, "#person")).toBe("Person 1");
    await expect.poll(() => text(page, "#name")).toBe("loaded 1");
    expect(await text(page, "#layout")).toBe("People");
    await page.locator("#layout-count").click();
    await page.locator("#page-count").click();
    expect(await page.locator("#to-two").getAttribute("href")).toBe("/people/2");
    await page.locator("#to-two").click();
    await expect.poll(() => page.evaluate(() => location.pathname)).toBe("/people/2");
    await expect.poll(() => text(page, "#person")).toBe("Person 2");
    await expect.poll(() => text(page, "#name")).toBe("loaded 2");
    expect(await text(page, "#layout-count")).toBe("Layout 1");
    expect(await text(page, "#page-count")).toBe("Page 0");
    expect(documents.length).toBe(opened);
    // `route.matchFilters` admits ids 1 and 2 only: /people/3 matches no page, so the Router
    // shows Karst's default page inside the authored entry. Under CSR interpreted the Router is
    // the interpreter's own `createRouter` call, wrapped at its host call.
    await page.locator("#to-three").click();
    await expect.poll(() => page.evaluate(() => location.pathname)).toBe("/people/3");
    await expect.poll(() => page.locator("#person").count()).toBe(0);
    expect(
      await text(page, titled ? "[data-karst-not-found]" : "main [data-karst-not-found]"),
    ).toContain("There's no page at /people/3 yet.");

    // A filter change: the edited `route` export admits 3, and the same URL now matches.
    await page.goBack();
    await expect.poll(() => text(page, "#person")).toBe("Person 2");
    let from = marks.length;
    await submitSource(lane, "filter", {
      "src/routes/people/[id].tsx": PERSON("Person", ["1", "2", "3"], titled),
    });
    await waitForServed(lane, ++seq);
    expect(await nextRevisionOutcome(marks, from)).toBe("browser.revision-applied");
    await page.locator("#to-three").click();
    await expect.poll(() => text(page, "#person"), { timeout: 60_000 }).toBe("Person 3");
    await expect.poll(() => text(page, "#name")).toBe("loaded 3");
    expect(await page.locator("[data-karst-not-found]").count()).toBe(0);

    // A live body edit of the mounted page shows in place.
    await page.locator("#layout-count").click();
    await page.locator("#page-count").click();
    const layoutBefore = await text(page, "#layout-count");
    const pageBefore = await text(page, "#page-count");
    from = marks.length;
    await submitSource(lane, "body", {
      "src/routes/people/[id].tsx": PERSON("Member", ["1", "2", "3"], titled),
    });
    await waitForServed(lane, ++seq);
    expect(await nextRevisionOutcome(marks, from)).toBe("browser.revision-applied");
    await expect.poll(() => text(page, "#person"), { timeout: 60_000 }).toBe("Member 3");
    expect(await text(page, "#layout-count")).toBe(layoutBefore);
    expect(await text(page, "#page-count")).toBe(pageBefore);

    if (titled) {
      // An edit of the `const` the entry's head tags read re-runs the entry in place. A library
      // component at a single source site of the re-run body is kept (execution.md, in-place update),
      // so the entry's tags keep their head registrations and order, and the page's still win.
      await expect.poll(() => head(page)).toEqual(["Page title", "Page desc"]);
      const beforeName = documents.length;
      from = marks.length;
      await submitSource(lane, "app name", { "src/app-config.ts": APP_CONFIG("Second") });
      await waitForServed(lane, ++seq);
      expect(await nextRevisionOutcome(marks, from)).toBe("browser.revision-applied");
      await expect.poll(() => text(page, "#app-name"), { timeout: 60_000 }).toBe("Second");
      expect(documents.length).toBe(beforeName);
      expect(await text(page, "#layout-count")).toBe(layoutBefore);
      expect(await text(page, "#page-count")).toBe(pageBefore);
      expect(await head(page)).toEqual(["Page title", "Page desc"]);
    }

    // Adding a sibling route file keeps the mounted layout's and page's state.
    await page.locator("#page-count").click();
    const layoutKept = await text(page, "#layout-count");
    const pageKept = await text(page, "#page-count");
    expect(pageKept).not.toBe(pageBefore);
    from = marks.length;
    await submitSource(
      lane,
      "sibling",
      {},
      { "src/routes/about.tsx": ABOUT, "src/server-secret.ts": SECRET },
    );
    await waitForServed(lane, ++seq);
    expect(await nextRevisionOutcome(marks, from)).toBe("browser.revision-applied");
    // Under CSR the document carries no page, so only SSR shows the page in the served document.
    const aboutDocument = async () => {
      const served = await fetch(`${lane.runtime.browserUrl}about`, {
        headers: { accept: "text/html" },
      });
      return ssr ? await served.text() : String(served.status);
    };
    await expect.poll(aboutDocument, { timeout: 60_000 }).toContain(ssr ? "About" : "200");
    expect(await text(page, "#layout-count")).toBe(layoutKept);
    expect(await text(page, "#page-count")).toBe(pageKept);
    expect(await text(page, "#person")).toBe("Member 3");
    // The live client Router has the added page: a link click renders it in place, and the
    // authored entry's state around the Router is kept.
    await page.locator("#app-count").click();
    const appKept = await text(page, "#app-count");
    const beforeAbout = documents.length;
    await page.locator("#to-about").click();
    await expect.poll(() => text(page, "#about"), { timeout: 30_000 }).toBe("About");
    expect(await page.evaluate(() => location.pathname)).toBe("/about");
    expect(await text(page, "#app-count")).toBe(appKept);
    expect(documents.length).toBe(beforeAbout);
    // A page without head tags shows the entry's defaults, which the in-place edit above renamed.
    if (titled) await expect.poll(() => head(page)).toEqual(["Second", "Desc Second"]);
    // The person page moves into its folder as the index (`[id].tsx` to `[id]/index.tsx`, as a hand
    // `mv` does) while it is mounted (BUGS #6556). Its query keeps its id under the moved file's
    // slot, so the release installs. A compiled page updates in place under its kept layout; an
    // interpreted instance cannot drop a mounted entry in place, so the release mounts a fresh one
    // (execution.md, State-preserving client update) and the layout starts over.
    await page.goBack();
    await expect.poll(() => text(page, "#person")).toBe("Member 3");
    await page.locator("#layout-count").click();
    const layoutMoved = compiled ? await text(page, "#layout-count") : "Layout 0";
    const beforeMove = serverCalls.length;
    from = marks.length;
    await submitSource(
      lane,
      "move",
      {},
      { "src/routes/people/[id]/index.tsx": PERSON("Moved", ["1", "2", "3"], titled, "../../../") },
      ["src/routes/people/[id].tsx"],
    );
    await waitForServed(lane, ++seq);
    // Not `nextRevisionOutcome`: the moved page's counter starts over, which marks
    // KST_SIGNAL_STATE_REINITIALIZED as refused before the release applies.
    await expect
      .poll(() => marks.slice(from).map((mark) => mark.name), { timeout: 60_000 })
      .toContain("browser.revision-applied");
    expect(marks.slice(from).map((mark) => mark.name)).not.toContain("browser.revision-held");
    await expect.poll(() => text(page, "#person"), { timeout: 60_000 }).toBe("Moved 3");
    await expect.poll(() => text(page, "#name")).toBe("loaded 3");
    expect(await text(page, "#layout-count")).toBe(layoutMoved);
    // The next save, a body edit of the moved page, applies in place with every state kept.
    await page.locator("#layout-count").click();
    await page.locator("#page-count").click();
    const layoutNext = await text(page, "#layout-count");
    const pageNext = await text(page, "#page-count");
    from = marks.length;
    await submitSource(lane, "after move", {
      "src/routes/people/[id]/index.tsx": PERSON("Shifted", ["1", "2", "3"], titled, "../../../"),
    });
    await waitForServed(lane, ++seq);
    expect(await nextRevisionOutcome(marks, from)).toBe("browser.revision-applied");
    await expect.poll(() => text(page, "#person"), { timeout: 60_000 }).toBe("Shifted 3");
    expect(await text(page, "#layout-count")).toBe(layoutNext);
    expect(await text(page, "#page-count")).toBe(pageNext);
    await page.locator("#to-two").click();
    await expect.poll(() => text(page, "#name")).toBe("loaded 2");
    expect(serverCalls.length).toBeGreaterThan(beforeMove);
    expect(documents.length).toBe(beforeAbout);
    expect(errors).toEqual([]);
    // The moved page's reset counter is the one notice the page shows.
    expect(
      (await page.locator("output[data-project-diagnostic]").allTextContents()).filter(
        (notice) => !notice.startsWith("KST_SIGNAL_STATE_REINITIALIZED:"),
      ),
    ).toEqual([]);
    // The mixed file's GET answers `?data`; the browser loaded none of its handler code.
    const data = await fetch(`${lane.runtime.browserUrl}about?data=1`, {
      headers: { accept: "application/json" },
    });
    expect([data.status, await data.json()]).toEqual([200, { secret: "SERVER-ONLY-SECRET" }]);
    const loaded = await Promise.all(scripts);
    expect(loaded.some((source) => source.includes("About"))).toBe(true);
    expect(
      loaded.filter((source) => /SERVER-ONLY-SECRET|searchParams\.has\("data"\)/u.test(source)),
    ).toEqual([]);
    await page.close();

    if (interpreted) {
      // The interpreted page: a deep link opens it from interpreted units, client navigation leaves
      // and re-enters it through the layout, and a body edit applies in place as an interpreted
      // successor. No served script carries its text, so it never ran as a native module.
      const notes = await browser.newPage();
      const notesMarks = await observeMarks(notes);
      const notesErrors: string[] = [];
      notes.on("pageerror", (error) => notesErrors.push(error.message));
      const notesDocuments: string[] = [];
      notes.on("request", (request) => {
        if (request.resourceType() === "document")
          notesDocuments.push(new URL(request.url()).pathname);
      });
      const notesScripts: Promise<string>[] = [];
      notes.on("response", (served) => {
        if (served.request().resourceType() === "script")
          notesScripts.push(served.text().catch(() => ""));
      });
      await notes.goto(`${lane.runtime.browserUrl}people/notes`);
      await ready(notes);
      await expect.poll(() => text(notes, "#notes")).toBe(NOTES_LABELS[0]);
      expect(await text(notes, "#layout")).toBe("People");
      expect(
        (await browserCounts(notes))["client-executor.interpreted-open.units"],
      ).toBeGreaterThan(0);
      // Leaving the page disposes it, as for a compiled page: re-entering it starts fresh.
      await notes.locator("#notes-count").click();
      await expect.poll(() => text(notes, "#notes-count")).toBe("Notes 1");
      await notes.locator("#to-two").click();
      await expect.poll(() => text(notes, "#person")).toBe("Shifted 2");
      expect(await notes.locator("#notes").count()).toBe(0);
      await notes.locator("#to-notes").click();
      await expect.poll(() => text(notes, "#notes")).toBe(NOTES_LABELS[0]);
      expect(await notes.evaluate(() => location.pathname)).toBe("/people/notes");
      expect(await text(notes, "#notes-count")).toBe("Notes 0");
      expect(notesDocuments).toEqual(["/people/notes"]);
      await notes.locator("#notes-count").click();
      await expect.poll(() => text(notes, "#notes-count")).toBe("Notes 1");
      from = notesMarks.length;
      const pushed =
        (await browserCounts(notes))["browser.interpreted-successor.pushed.bytes"] ?? 0;
      await submitSource(lane, "interpreted body", {
        "src/routes/people/notes.tsx": NOTES(NOTES_LABELS[1]),
      });
      await waitForServed(lane, ++seq);
      expect(await nextRevisionOutcome(notesMarks, from)).toBe("browser.revision-applied");
      await expect.poll(() => text(notes, "#notes"), { timeout: 60_000 }).toBe(NOTES_LABELS[1]);
      expect(await text(notes, "#notes-count")).toBe("Notes 1");
      expect(
        (await browserCounts(notes))["browser.interpreted-successor.pushed.bytes"] ?? 0,
      ).toBeGreaterThan(pushed);
      expect(notesDocuments).toEqual(["/people/notes"]);
      const notesLoaded = await Promise.all(notesScripts);
      expect(notesLoaded.length).toBeGreaterThan(0);
      expect(notesLoaded.filter((source) => source.includes("interpreted notes"))).toEqual([]);
      expect(notesErrors).toEqual([]);
      expect(await notes.locator("output[data-project-diagnostic]").allTextContents()).toEqual([]);
      await notes.close();
    }

    // A restart serves the accepted revision's persisted pages: the same release, no new build.
    const release = await servedRelease(lane);
    await stop();
    lane = await startRuntime(selected);
    await waitForServed(lane, seq);
    expect(await servedRelease(lane)).toEqual(release);
    const restarted = await browser.newPage();
    const restartedErrors: string[] = [];
    restarted.on("pageerror", (error) => restartedErrors.push(error.message));
    const reopened = await (await restarted.goto(`${lane.runtime.browserUrl}people/3`))!.text();
    if (ssr) expect(reopened).toMatch(/Shifted <!--\$-->3[\s\S]*loaded 3/u);
    await ready(restarted);
    await expect.poll(() => text(restarted, "#person")).toBe("Shifted 3");
    await expect.poll(() => text(restarted, "#name")).toBe("loaded 3");
    await restarted.locator("#to-two").click();
    await expect.poll(() => text(restarted, "#person")).toBe("Shifted 2");
    if (interpreted) {
      await restarted.locator("#to-notes").click();
      await expect.poll(() => text(restarted, "#notes")).toBe(NOTES_LABELS[1]);
    }
    expect(restartedErrors).toEqual([]);
    await restarted.close();
  }, 600_000);
});

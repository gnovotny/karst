/**
 * A path no route serves, through the real project runtime, host Worker, gateway and Chrome. A
 * project without a router mounts its entry on every path, so an entry that routes by hand (reads
 * `location.pathname`, navigates with `history.pushState`) renders a deep link and a reload.
 * The entry then becomes an authored Router table that keeps the landing at `/`, and
 * `route.create` adds a page to it; a path that Router does not match shows Karst's default page,
 * which names the path and links to `/`, and publishes no diagnostic. An authored catch-all route
 * replaces it.
 *
 * Without a router, a plain link is the browser's: a click loads the target as a document, a
 * `public/` file included, while Helm's navigate event still moves the generated Router.
 *
 * An explicit `createRouter({ routes: [...] })` table the entry renders, in `src/app.tsx` and then
 * in its own `src/router.tsx`, serves its pages: under SSR the server document and the hydrated
 * page agree; its links navigate in place under CSR, and under SSR load documents, since the
 * entry renders chrome around the Router (`routeChrome`: one root Frame, no levelled document to
 * stream); an unmatched path shows the default page, which under SSR the server writes into that
 * root Frame. The router module exports `paths`: the entry renders a link from it
 * (`paths.about`), and so does a compiled page the table imports (the interpreter refuses that
 * import cycle, KST_EXECUTION_PROFILE_UNSUPPORTED). An edit of the shown route component, then a row the table gains,
 * update the open page in place. A table whose rows name pages by `lazy(() => import(...))`,
 * inline or through a `const`, serves them the same way: Karst loads them with the app. The server
 * copy omits that table, so under SSR its links navigate in place and the browser renders the
 * default page. Both the compiled (SSR) and the default interpreted (CSR) Router run it.
 *
 * Browser and host code come from the generated runtime fixture; test global setup rebuilds it
 * when its sources changed.
 */
import { writeFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterAll, expect, test } from "vitest";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { APPLICATION_NAVIGATE_EVENT } from "@karst/atlas";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import type { NfOperationV1 } from "@karst/nf-transform/nf-operations";
import { executeProjectNfOperationsOnV1 } from "../src/project-nf-authoring.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  submitSource,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";

const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as typeof import("playwright");
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
}, 120_000);

/** Routes by hand, as the `editorial` trial did: the path is a signal its links push. */
const APP = `import { createSignal } from "solid-js";
export default function App() {
  const [path, setPath] = createSignal(window.location.pathname);
  const go = (url: string) => { history.pushState({}, "", url); setPath(url); };
  window.onpopstate = () => setPath(window.location.pathname);
  return <main><h1 id="page">{path()}</h1>
    <a id="to-story" href="/stories/canal" onClick={(event) => { event.preventDefault(); go("/stories/canal"); }}>Canal</a>
    <a id="plain" href="/about">About</a><a id="file" href="/pixel.png">Pixel</a></main>;
}
`;
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const ABOUT = `export function About() { return <h1 id="about">About</h1>; }
`;
const MISSING = `export function Missing() { return <h1 id="missing">Authored missing page</h1>; }
`;
/** APP's body as the `/` page of an authored Router table. */
const ROUTED_APP = `import { createRouter } from "@solidjs/router";
${APP.replace("export default function App()", "function Landing()")}
const Router = createRouter({ routes: [{ path: "/", component: Landing }] });
export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

type Page = Awaited<ReturnType<NonNullable<typeof browser>["newPage"]>>;
const text = (page: Page, selector: string) =>
  page.locator(selector).textContent({ timeout: 30_000 });
const ready = (page: Page) =>
  page.waitForFunction(
    () => document.querySelector("div[data-project-application]:not([inert])") !== null,
  );
const diagnostics = (page: Page) =>
  page.locator("output[data-project-diagnostic]").allTextContents();

/** Run `operations` through the project's NF authoring on the accepted source, then submit the result. */
async function applyOperations(lane: Lane, label: string, operations: readonly NfOperationV1[]) {
  const snapshot = lane.session.acceptedSnapshot();
  const loaded = await lane.history.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const modules = loaded.material.source.files
    .filter((file) => /\.tsx?$/u.test(file.path))
    .map((file) => ({ path: file.path, source: new TextDecoder().decode(file.bytes) }));
  const normalized = await normalizeProjectSourcesForDerive(modules, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
  });
  const accepted = lane.history.accepted()!;
  const result = executeProjectNfOperationsOnV1(
    {
      selector: {
        acceptedRevisionId: accepted.acceptedRevisionId,
        acceptedRecordId: accepted.acceptedRecordId,
      } as never,
      sourceOwner: "project",
      modules,
      normalized,
    },
    operations,
    NO_CATALOG_RECORDS_V1,
  );
  if (result.kind !== "executed") throw new Error(JSON.stringify(result));
  const prior = new Map(modules.map((module) => [module.path, module.source]));
  const changed = Object.fromEntries(
    result.files
      .filter((file) => prior.has(file.path) && prior.get(file.path) !== file.source)
      .map((file) => [file.path, file.source]),
  );
  const created = Object.fromEntries(
    result.files.filter((file) => !prior.has(file.path)).map((file) => [file.path, file.source]),
  );
  return submitSource(lane, label, changed, created);
}

test("a routeless entry renders on every path; under an authored Router an unmatched path shows the default page until a catch-all serves it", async () => {
  const fixture = await lifecycleFixture({
    "src/app.tsx": APP,
    "src/about.tsx": ABOUT,
    "src/missing.tsx": MISSING,
  });
  // A `public/` file the browser port serves at `/pixel.png`.
  const pixel = join(fixture.project.root, "public/pixel.png");
  await mkdir(dirname(pixel), { recursive: true });
  await writeFile(pixel, PIXEL);
  const lane = await startRuntime(fixture);
  let seq = 0;
  await waitForServed(lane, seq);
  browser ??= await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  const errors: string[] = [];
  // A new revision may reload an open page; each stage opens its own.
  const open = async () => {
    const opened = await browser!.newPage();
    opened.on("pageerror", (error) => errors.push(error.message));
    return opened;
  };
  let page = await open();
  const url = lane.runtime.browserUrl;

  // No router: a direct load of any path mounts the entry, which reads the path itself.
  for (const path of ["stories", "a/b"]) {
    await page.goto(`${url}${path}`);
    await ready(page);
    await expect.poll(() => text(page, "#page")).toBe(`/${path}`);
  }
  // Its own links work in the session, and a reload on the path they reached renders it again.
  await page.locator("#to-story").click();
  await expect.poll(() => text(page, "#page")).toBe("/stories/canal");
  await page.reload();
  await ready(page);
  await expect.poll(() => text(page, "#page")).toBe("/stories/canal");
  expect(await page.locator("[data-karst-not-found]").count()).toBe(0);
  // A plain link is not the generated Router's: the click loads `/about` as a document, which the
  // entry renders for its own path; a link to a `public/` file is answered by the server.
  const loads: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") loads.push(new URL(request.url()).pathname);
  });
  await page.locator("#plain").click();
  await page.waitForURL(`${url}about`);
  await ready(page);
  await expect.poll(() => text(page, "#page")).toBe("/about");
  const [served] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === "/pixel.png"),
    page.locator("#file").click(),
  ]);
  expect([served.status(), served.headers()["content-type"]]).toEqual([200, "image/png"]);
  expect(Buffer.compare(await served.body(), PIXEL)).toBe(0);
  expect(loads).toEqual(["/about", "/pixel.png"]);
  // Helm's navigate event still moves the generated Router in place.
  await page.goto(`${url}stories`);
  await ready(page);
  loads.length = 0;
  const taken = await page.evaluate(
    ([name, path]) => {
      const event = new CustomEvent(name, { detail: { path }, cancelable: true });
      document.dispatchEvent(event);
      return event.defaultPrevented;
    },
    [APPLICATION_NAVIGATE_EVENT, "/stories/canal"] as const,
  );
  expect(taken).toBe(true);
  await expect.poll(() => page.evaluate(() => location.pathname)).toBe("/stories/canal");
  expect(loads).toEqual([]);

  // The entry becomes an authored Router table (`route.create` refuses a project without one,
  // KST_ROUTER_TABLE_MISSING): the landing keeps `/`, the created route serves its own path, and any other path
  // now shows the default page.
  await submitSource(lane, "router", { "src/app.tsx": ROUTED_APP });
  await waitForServed(lane, ++seq);
  await applyOperations(lane, "route", [
    {
      kind: "route.create",
      path: "/about",
      component: { kind: "component", path: "src/about.tsx", name: "About" },
    },
  ]);
  await waitForServed(lane, ++seq);
  await page.close();
  page = await open();
  await page.goto(url);
  await ready(page);
  await expect.poll(() => text(page, "#page")).toBe("/");
  await page.goto(`${url}about`);
  await ready(page);
  await expect.poll(() => text(page, "#about")).toBe("About");
  expect(await page.locator("#page").count()).toBe(0);
  await page.goto(`${url}stories/canal`);
  await ready(page);
  await expect
    .poll(() => text(page, "[data-karst-not-found]"))
    .toContain("There's no page at /stories/canal yet.");
  expect(await page.locator("#page").count()).toBe(0);
  // Its link is the Router's: a click renders the landing in place. (The entry reads
  // `window.location` while it mounts, before Router commits the URL, so only its presence counts.)
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents.push(new URL(request.url()).pathname);
  });
  await page.locator("[data-karst-not-found] a").click();
  await expect.poll(() => page.locator("#page").count()).toBe(1);
  await expect.poll(() => page.evaluate(() => location.pathname)).toBe("/");
  expect(await page.locator("[data-karst-not-found]").count()).toBe(0);
  expect(documents).toEqual([]);
  expect(await diagnostics(page)).toEqual([]);

  // An authored catch-all matches every other path, so it replaces the default page.
  await applyOperations(lane, "catch-all", [
    {
      kind: "route.create",
      path: "/*rest",
      component: { kind: "component", path: "src/missing.tsx", name: "Missing" },
    },
  ]);
  await waitForServed(lane, ++seq);
  await page.close();
  page = await open();
  await page.goto(`${url}stories/canal`);
  await ready(page);
  await expect.poll(() => text(page, "#missing")).toBe("Authored missing page");
  expect(await page.locator("[data-karst-not-found]").count()).toBe(0);
  expect(await diagnostics(page)).toEqual([]);
  expect(errors).toEqual([]);
  await page.close();
}, 600_000);

/** An explicit table: a `defineRoute` row and a plain one, under the entry's render-prop layout. */
const TABLE = `createRouter({ routes: [defineRoute({ path: "/", component: Home }), { path: "/about", component: About }] })`;
const TABLE_IMPORTS = `import { createRouter, defineRoute } from "@solidjs/router";
import { About } from "./about";
import { Home } from "./home";
`;
/**
 * A client island in the entry's chrome, beside the Router. (An island inside the Router's content
 * puts the entry on the client: a whole-root document, no root Frame.)
 */
const COUNTER = `import { createSignal } from "solid-js";
export function Counter() {
  const [count, setCount] = createSignal(0);
  return <button id="count" onClick={() => setCount(count() + 1)}>Count {count()}</button>;
}
`;
const ENTRY = `import { Counter } from "./counter";
export default function App() {
  return <><Counter /><Router>{(props) => <main><nav><a id="to-home" href="/">Home</a><a id="to-about" href="/about">About</a></nav>{props.children}</main>}</Router></>;
}
`;
const HOME = `export function Home() { return <h1 id="home">Home page</h1>; }
`;
/** The entry with a link from the router module's `paths`. */
const ENTRY_PATHS = ENTRY.replace(
  '<a id="to-about" href="/about">About</a>',
  '<a id="to-about" href="/about">About</a><a id="paths-about" href={paths.about}>Paths</a>',
);
/** Home with a link from the router module's `paths`; the module imports Home for its table. */
const HOME_PATHS = `import { paths } from "./router";
export function Home() { return <><h1 id="home">Home page</h1><a id="home-about" href={paths.about}>About</a></>; }
`;
const ROUTER_MODULE = (table: string) =>
  `${TABLE_IMPORTS}export const Router = ${table};\nexport const { paths } = Router;\n`;
/**
 * Lazy rows: About through an inline `lazy` naming its export, Story through a `const` of `lazy`
 * (its default export). The server copy omits the table and the `const`.
 */
const LAZY_TABLE = `createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: lazy(() => import("./about"), { export: "About" }) }, { path: "/story", component: Story }] })`;
const LAZY_ROUTER = (table: string) => `import { createRouter } from "@solidjs/router";
import { lazy } from "solid-js";
import { Home } from "./home";
const Story = lazy(() => import("./story"));
export const Router = ${table};
`;
const STORY = `export default function Story() { return <h1 id="story">Story page</h1>; }
`;

test.each([
  { mode: "SSR compiled", ssr: true },
  { mode: "CSR interpreted", ssr: false },
])(
  "a createRouter table in the entry, then in its own module, serves its pages ($mode)",
  async ({ ssr }) => {
    await cleanupLifecycle();
    const fixture = await lifecycleFixture(
      {
        "src/app.tsx": `${TABLE_IMPORTS}const Router = ${TABLE};\n${ENTRY}`,
        "src/about.tsx": ABOUT,
        "src/home.tsx": HOME,
        "src/counter.tsx": COUNTER,
      },
      {
        delivery: { ssr },
        ...(ssr ? { execution: { defaultExecutor: "esm", interpreterProfile: "relaxed" } } : {}),
      },
    );
    const lane = await startRuntime(fixture);
    let seq = 0;
    await waitForServed(lane, seq);
    browser ??= await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    const errors: string[] = [];
    const url = lane.runtime.browserUrl;
    /**
     * `serverRouter`: under SSR the server copy keeps the table (here its `defineRoute` row), so
     * the entry's chrome keeps one root Frame: links load documents and the server writes the
     * default page. A table the server copy omits (plain and lazy rows, no `paths` export) keeps
     * the Router in the browser, which navigates in place and renders the default page.
     */
    const check = async (paths = false, serverRouter = ssr) => {
      const page = await browser!.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.resourceType() === "document") documents.push(new URL(request.url()).pathname);
      });
      // The server document holds the page under SSR; the browser renders the same page.
      const response = await page.goto(`${url}about`);
      const html = await response!.text();
      if (ssr) expect(html).toMatch(/data-ssr-root[\s\S]*id="about"/u);
      else expect(html).not.toContain('id="about"');
      await ready(page);
      await expect.poll(() => text(page, "#about")).toBe("About");
      // Its links are the Router's: under CSR the landing renders in place, without a document
      // load; under SSR the entry's chrome around the Router keeps one root Frame, so each link
      // loads its page as a document.
      await page.locator("#to-home").click();
      await expect.poll(() => text(page, "#home")).toBe("Home page");
      await expect.poll(() => page.evaluate(() => location.pathname)).toBe("/");
      if (paths) {
        expect(await page.locator("#paths-about").getAttribute("href")).toBe("/about");
        if (ssr) expect(await page.locator("#home-about").getAttribute("href")).toBe("/about");
      }
      await page.locator("#to-about").click();
      await expect.poll(() => text(page, "#about")).toBe("About");
      expect(documents).toEqual(serverRouter ? ["/about", "/", "/about"] : ["/about"]);
      // A path the table does not match shows the default page inside the entry's layout: under
      // SSR the server writes it into the entry's root Frame, under CSR the browser renders it.
      const missing = await page.goto(`${url}nowhere`);
      expect(missing!.status()).toBe(200);
      const missingHtml = await missing!.text();
      if (serverRouter) expect(missingHtml).toMatch(/data-ssr-root[\s\S]*data-karst-not-found/u);
      else expect(missingHtml).not.toContain("data-karst-not-found");
      await ready(page);
      await expect
        .poll(() => text(page, "main [data-karst-not-found]"))
        .toContain("There's no page at /nowhere yet.");
      expect(await page.locator("#to-home").count()).toBe(1);
      // The chrome's island mounts there too.
      await page.locator("#count").click();
      await expect.poll(() => text(page, "#count")).toBe("Count 1");
      expect(await diagnostics(page)).toEqual([]);
      await page.close();
    };
    await check();
    // The table moves to its own module, which the entry imports and which exports `paths`.
    await submitSource(
      lane,
      "router module",
      {
        "src/app.tsx": `import { Router, paths } from "./router";\n${ENTRY_PATHS}`,
        ...(ssr ? { "src/home.tsx": HOME_PATHS } : {}),
      },
      { "src/router.tsx": ROUTER_MODULE(TABLE) },
    );
    await waitForServed(lane, ++seq);
    await check(true);
    // Live edits reach the open page in place: the shown route component, then a table row. Under
    // SSR the entry's chrome keeps the Router on the server, so the new row's path loads a
    // document; neither edit reloads the open page.
    const page = await browser.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "document") documents.push(new URL(request.url()).pathname);
    });
    await page.goto(`${url}about`);
    await ready(page);
    await expect.poll(() => text(page, "#about")).toBe("About");
    await submitSource(lane, "route component", {
      "src/about.tsx": ABOUT.replace(">About<", ">About edited<"),
    });
    await waitForServed(lane, ++seq);
    await expect.poll(() => text(page, "#about"), { timeout: 60_000 }).toBe("About edited");
    await submitSource(lane, "table row", {
      "src/router.tsx": ROUTER_MODULE(
        TABLE.replace("] })", `, { path: "/again", component: Home }] })`),
      ),
    });
    await waitForServed(lane, ++seq);
    await page.evaluate(() => {
      history.pushState(null, "", "/again");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect.poll(() => text(page, "#home"), { timeout: 60_000 }).toBe("Home page");
    expect(documents).toEqual(ssr ? ["/about", "/again"] : ["/about"]);
    expect(await diagnostics(page)).toEqual([]);
    await page.close();
    // An edit of the entry's chrome reaches a page open on an unmatched path in place.
    const missing = await browser.newPage();
    missing.on("pageerror", (error) => errors.push(error.message));
    const missingDocuments: string[] = [];
    missing.on("request", (request) => {
      if (request.resourceType() === "document")
        missingDocuments.push(new URL(request.url()).pathname);
    });
    await missing.goto(`${url}nowhere`);
    await ready(missing);
    await expect
      .poll(() => text(missing, "main [data-karst-not-found]"))
      .toContain("There's no page at /nowhere yet.");
    await submitSource(lane, "chrome", {
      "src/app.tsx": `import { Router, paths } from "./router";\n${ENTRY_PATHS}`.replace(
        ">Paths</a>",
        ">Paths edited</a>",
      ),
    });
    await waitForServed(lane, ++seq);
    await expect
      .poll(() => text(missing, "#paths-about"), { timeout: 60_000 })
      .toBe("Paths edited");
    expect(await text(missing, "main [data-karst-not-found]")).toContain(
      "There's no page at /nowhere yet.",
    );
    expect(missingDocuments).toEqual(["/nowhere"]);
    expect(await diagnostics(missing)).toEqual([]);
    await missing.close();
    // The table names its pages lazily: a deep link renders one on the server and in the browser.
    await submitSource(
      lane,
      "lazy rows",
      {
        "src/app.tsx": `import { Router } from "./router";\n${ENTRY}`,
        "src/router.tsx": LAZY_ROUTER(LAZY_TABLE),
        "src/about.tsx": ABOUT,
        ...(ssr ? { "src/home.tsx": HOME } : {}),
      },
      { "src/story.tsx": STORY },
    );
    await waitForServed(lane, ++seq);
    // The server copy omits this table, so under SSR too its links navigate in place.
    await check(false, false);
    // So does the row naming Story through its `const`.
    const storyPage = await browser.newPage();
    storyPage.on("pageerror", (error) => errors.push(error.message));
    const storyHtml = await (await storyPage.goto(`${url}story`))!.text();
    if (ssr) expect(storyHtml).toMatch(/data-ssr-root[\s\S]*id="story"/u);
    await ready(storyPage);
    await expect.poll(() => text(storyPage, "#story")).toBe("Story page");
    expect(await diagnostics(storyPage)).toEqual([]);
    await storyPage.close();
    // An edit of the lazily routed page, then a lazy row added live, update the open page in
    // place.
    const lazyPage = await browser.newPage();
    lazyPage.on("pageerror", (error) => errors.push(error.message));
    const lazyDocuments: string[] = [];
    lazyPage.on("request", (request) => {
      if (request.resourceType() === "document")
        lazyDocuments.push(new URL(request.url()).pathname);
    });
    await lazyPage.goto(`${url}about`);
    await ready(lazyPage);
    await expect.poll(() => text(lazyPage, "#about")).toBe("About");
    await submitSource(lane, "lazily routed page", {
      "src/about.tsx": ABOUT.replace(">About<", ">About edited<"),
    });
    await waitForServed(lane, ++seq);
    await expect.poll(() => text(lazyPage, "#about"), { timeout: 60_000 }).toBe("About edited");
    expect(lazyDocuments).toEqual(["/about"]);
    await submitSource(lane, "lazy row", {
      "src/router.tsx": LAZY_ROUTER(
        LAZY_TABLE.replace(
          "] })",
          `, { path: "/again", component: lazy(() => import("./story")) }] })`,
        ),
      ),
    });
    await waitForServed(lane, ++seq);
    await lazyPage.evaluate(() => {
      history.pushState(null, "", "/again");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect.poll(() => text(lazyPage, "#story"), { timeout: 60_000 }).toBe("Story page");
    expect(lazyDocuments).toEqual(["/about"]);
    expect(await diagnostics(lazyPage)).toEqual([]);
    await lazyPage.close();
    expect(errors).toEqual([]);
    await cleanupLifecycle();
  },
  600_000,
);

/**
 * An interpreted file page moved into its folder as `index` while it is mounted (BUGS #6556), as an
 * agent's hand `mv` then its next source call do: the call's streamed `apply_patch` (the move) is
 * previewed on the open page before its save, then saved, then a later save edits the moved page.
 * The page is shaped as generated record pages are: a catalog library component renders a section
 * that reads a live query. The preview swaps the page in place, the saves apply, the layout keeps
 * its state, and the page shows no diagnostic. The Pi bridge is not run: the test writes its
 * notifications.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  waitForServed,
} from "./helpers/program-lifecycle.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";

/** The browser work sink of the live measurement tools; it mirrors each mark to `__w01Mark`. */
const { BROWSER_INIT } = (await import(
  pathToFileURL(join(import.meta.dirname, "../../../tools/work-counters/live-common.mjs")).href
)) as { readonly BROWSER_INIT: string };

const ROUTER = `import { createRouter } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { pageRoutes } from "virtual:file-routes";
export const Router = createRouter({ routes: fileRoutes(pageRoutes) });
`;
const APP = `import { Errored } from "solid-js";
import { Router } from "./router";
export default function App() {
  return <main><Router>{(props) => <Errored fallback={<p id="failed">Failed</p>}>{props.children}</Errored>}</Router></main>;
}
`;
const LAYOUT = `import { createSignal } from "solid-js";
export default function People(props: { children?: unknown }) {
  const [count, setCount] = createSignal(0);
  return <section><button id="layout-count" onClick={() => setCount(count() + 1)}>Layout {count()}</button>
    <a id="to-two" href="/people/2">Two</a>{props.children}</section>;
}
`;
const DATA = `import { GET } from "@solidjs/web/server-functions";
export const loadPerson = GET(async (id: string): Promise<string> => { "use server"; return "Person " + id; });
`;
/** `src/routes/people/[id].tsx`'s import of the data module, from the page at depth `depth`. */
const dataImport = (depth: number) =>
  `import { loadPerson } from "${"../".repeat(depth)}people-data";`;
/**
 * The person page, shaped as generated record pages are: a module-level query names the record, and
 * a nested section the catalog's detail view renders reads its own live query.
 */
const PERSON = (label: string) => `import { query, useParams } from "@solidjs/router";
import { withLiveRefresh } from "karst/reactive-data";
import { Errored, Loading, createMemo } from "solid-js";
import { RecordDetailView } from "karst/catalog";
${dataImport(2)}
const person = query(loadPerson, "person");
export default function Person() {
  const params = useParams();
  return <article><h3 id="person">${label} {params.id}</h3><Frame sections={<Sections id={() => params.id} />} /></article>;
}
function Frame(props: { sections: unknown }) {
  const params = useParams();
  const id = () => params.id;
  const name = createMemo(() => person(params.id ?? ""));
  const record = createMemo(() => ({ id: params.id, name: name() }));
  return <Loading fallback={<i>wait</i>}><p id="who">{name()}</p>
    <RecordDetailView collection="people" id={id} record={record} sections={props.sections as never} /></Loading>;
}
function Sections(props: { id: () => string | undefined }) {
  const load = withLiveRefresh(query(async (id: string) => { "use server"; return "loaded " + id; }, "person-sections"));
  const name = createMemo(async () => { const current = props.id(); return current === undefined ? "" : await load(current); });
  return <Errored fallback={<b id="failed">failed</b>}><Loading fallback={<i>wait</i>}><p id="name">{name()}</p></Loading></Errored>;
}
`;
const heading = (label: string) =>
  `  return <article><h3 id="person">${label} {params.id}</h3><Frame sections={<Sections id={() => params.id} />} /></article>;`;
const PATH = "src/routes/people/[id].tsx";
const MOVED = "src/routes/people/[id]/index.tsx";
/** An `apply_patch` relabelling the page at `path`; with `to`, moved there one folder deeper. */
const relabel = (path: string, from: string, label: string, to?: string) =>
  `*** Begin Patch\n*** Update File: ${path}\n` +
  (to === undefined ? "" : `*** Move to: ${to}\n@@\n-${dataImport(2)}\n+${dataImport(3)}\n`) +
  `@@\n-${heading(from)}\n+${heading(label)}\n*** End Patch\n`;
const argsOf = (patch: string) => ({ target: { kind: "project" }, patch });

let browser: Browser | undefined;
afterAll(async () => {
  await browser?.close();
  await cleanupLifecycle();
}, 120_000);

it("an interpreted page moved into its folder while mounted previews, saves and takes the next save", async () => {
  const fixture = await lifecycleFixture(
    {
      "src/app.tsx": APP,
      "src/router.ts": ROUTER,
      "src/routes/people.tsx": LAYOUT,
      "src/people-data.ts": DATA,
      [PATH]: PERSON("Person"),
    },
    {
      delivery: { ssr: false },
      routing: { directory: "src/routes", pages: "files" },
      execution: { defaultExecutor: "interpreter", interpreterProfile: "relaxed" },
      agent: { protocols: ["patch", "source-edit"] },
    },
    [],
    { builtCatalog: true },
  );
  const lane = await startRuntime(fixture);
  let seq = 0;
  await waitForServed(lane, seq);
  const agent = await openAgent(fixture.project);
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const marks: { readonly name: string }[] = [];
    await page.exposeFunction("__w01Mark", (mark: { readonly name: string }) => {
      marks.push(mark);
    });
    await page.addInitScript({ content: BROWSER_INIT });
    // The page's timers run on a clock the test can fast-forward (it flows as real time otherwise).
    await page.clock.install();
    const text = (selector: string) => page.locator(selector).textContent({ timeout: 30_000 });
    const diagnostics = () => page.locator("output[data-project-diagnostic]").allTextContents();
    /** Streams `patch` as an `apply_patch` call, its preview painting `painted`, then saves it. */
    let id = 0x6556;
    const streamAndSave = async (patch: string, painted: string) => {
      id += 1;
      agent.notify({ phase: "start", toolName: "apply_patch" }, id);
      agent.notify({ phase: "delta", delta: JSON.stringify(argsOf(patch)).slice(0, -1) }, id);
      await expect.poll(() => text("#person"), { timeout: 30_000 }).toBe(painted);
      await expect.poll(() => text("#name")).toBe("loaded 3");
      expect(await text("#who")).toBe("Person 3");
      // Past the live query's first recovery read (`RECOVERY_INITIAL_DELAY_MS`, 1 s, in
      // `live-query-refresh.ts`): a correlation the preview left to a module it drops asks its
      // binding then, and fails.
      await page.clock.runFor(2_000);
      expect(await diagnostics()).toEqual([]);
      const from = marks.length;
      agent.notify({ phase: "delta", delta: "}" }, id);
      const saved = (await agent.call("apply_patch", argsOf(patch), id)) as Record<string, unknown>;
      agent.notify({ phase: "settled" }, id);
      expect(saved, JSON.stringify(saved)).toMatchObject({ status: "saved" });
      await waitForServed(lane, ++seq);
      await expect
        .poll(() => marks.slice(from).map((mark) => mark.name), { timeout: 60_000 })
        .toContain("browser.revision-applied");
      return saved;
    };

    await page.goto(`${lane.runtime.browserUrl}people/3`);
    await expect.poll(() => text("#name"), { timeout: 60_000 }).toBe("loaded 3");
    expect(await text("#person")).toBe("Person 3");
    await page.locator("#layout-count").click();
    await expect.poll(() => text("#layout-count")).toBe("Layout 1");

    // The move: its preview runs on the open page before the call saves.
    await streamAndSave(relabel(PATH, "Person", "Moved", MOVED), "Moved 3");
    await expect.poll(() => text("#person"), { timeout: 60_000 }).toBe("Moved 3");
    await expect.poll(() => text("#name")).toBe("loaded 3");
    expect(await text("#layout-count")).toBe("Layout 1");
    expect(errors).toEqual([]);
    expect(await diagnostics()).toEqual([]);

    // The next save edits the moved page in place.
    await streamAndSave(relabel(MOVED, "Moved", "Shifted"), "Shifted 3");
    await expect.poll(() => text("#name")).toBe("loaded 3");
    expect(await text("#layout-count")).toBe("Layout 1");
    await page.locator("#to-two").click();
    await expect.poll(() => text("#name")).toBe("loaded 2");
    expect(await text("#who")).toBe("Person 2");
    expect(errors).toEqual([]);
    expect(await diagnostics()).toEqual([]);
  } finally {
    agent.close();
  }
}, 600_000);

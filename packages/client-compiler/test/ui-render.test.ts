/** The in-worker render adapter over real compiled pages and the generated route entry. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import {
  createQueryResponseMetadataV3,
  validateQueryResponseMetadataV3,
} from "@karst/server-operation/query";
import {
  encodeTransportJson,
  encodeTransportTuple,
  TRANSPORT_CODEC_HEADER,
} from "@karst/server-operation";
import {
  UI_NATIVE_FRAME_ROOT_ID_V1,
  libraryLinkRootUrls,
  nativeCallableKeyOf,
  nativeRecordRoutesV1,
  nativeSolidDataOperationsOf,
  uiLevelledRouteChainV1,
  uiRouteLevelFrameAddressV1,
  uiRouteLevelFrameIdV1,
  SsrEvidenceAttemptV1,
  type NativeRouterOutput,
  type SsrEvidenceTableV1,
} from "@karst/atlas";
import {
  UI_RENDER_QUERY_METADATA_PREFIX,
  UI_RENDER_READ_BINDER_KEY,
  uiRenderHydrationOfPlanV1,
  type UiRenderReadCallV1,
  type UiRenderReadResultV1,
  type UiRenderRequestV1,
} from "../src/server/ui-render";
import { UI_RENDER_READ_BINDER } from "../src/compile/ui-server-revision";
import { LIVE_QUERY_HYDRATION_PREFIX } from "../../client-runtime/src/image/live-query-refresh";
import {
  bundleUiRenderer as bundleUiRendererOnce,
  compileUiProject as compileUiProjectOnce,
  renderBuffered,
  renderNativeControl,
  type BufferedUiRenderOutcome,
} from "./ui-render-fixture";

/**
 * One compile per distinct source set and option in this file. Cases only read a compiled project
 * (each installs its own renderer), so a repeated source reuses the first compile.
 */
const compiledProjects = new Map<string, ReturnType<typeof compileUiProjectOnce>>();
function compileUiProject(
  ...args: Parameters<typeof compileUiProjectOnce>
): ReturnType<typeof compileUiProjectOnce> {
  const key = JSON.stringify(args);
  let compiled = compiledProjects.get(key);
  if (compiled === undefined) {
    compiled = compileUiProjectOnce(...args);
    compiledProjects.set(key, compiled);
  }
  return compiled;
}

/**
 * One esbuild bundle per distinct emitted server module set, plan, prelude and async context.
 * Equal inputs bundle to equal bytes, which Node's module cache already resolves to one module
 * instance, so a repeat only skips the rebuild. Cases still install their own renderer.
 */
const bundledRenderers = new Map<string, ReturnType<typeof bundleUiRendererOnce>>();
function bundleUiRenderer(
  ...args: Parameters<typeof bundleUiRendererOnce>
): ReturnType<typeof bundleUiRendererOnce> {
  const [compiled, prelude = "", options = {}] = args;
  const modules = compiled.artifact.serverModules;
  const key = JSON.stringify([
    modules,
    compiled.plan,
    prelude,
    options.asyncContext ?? "native",
    options.catalog ?? null,
  ]);
  let bundled = bundledRenderers.get(key);
  if (bundled === undefined) {
    bundled = bundleUiRendererOnce(...args);
    bundledRenderers.set(key, bundled);
  }
  return bundled;
}

const ORIGIN = "http://127.0.0.1:4100";

function envelope(
  payload: unknown,
  headers: readonly (readonly [string, string])[] = [],
  status = 200,
): UiRenderReadResultV1 {
  const encoded = encodeTransportJson(payload);
  if (!encoded.ok) throw new Error("fixture payload is not a transport value");
  return {
    status,
    headers: [
      ["content-type", "application/json"],
      ["x-server-function-format", "8"],
      ["cache-control", "no-store"],
      ...(encoded.codec === undefined ? [] : [[TRANSPORT_CODEC_HEADER, encoded.codec] as const]),
      ...headers,
    ],
    body: new TextEncoder().encode(encoded.body),
  };
}

/** The exact host envelope for a successful managed query snapshot. */
function querySnapshot(
  call: UiRenderReadCallV1,
  value: unknown,
  binding: string,
): UiRenderReadResultV1 {
  const encoded = encodeTransportTuple(call.args);
  if (!encoded.ok) throw new Error("fixture args are not transport values");
  const metadata = createQueryResponseMetadataV3({
    queryKey: call.queryKey!,
    sourceServerReferenceId: call.serverReferenceId,
    encodedArguments: encoded.encoded,
    binding,
    head: { streamId: "stream:s3", position: "7" },
    value,
    coverage: null,
  });
  return envelope({ value, karstQuery: metadata }, [
    ["x-karst-query-binding", binding],
    ["x-karst-query-envelope", "3"],
  ]);
}

/**
 * Decode a buffered document's hydration carriers exactly as the browser's `_$HY` receives them:
 * run its inline scripts against an empty `_$HY.r` and read each settled record.
 */
function hydrationRecords(html: string): {
  readonly markup: string;
  readonly records: Record<string, unknown>;
} {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map((match) => match[1]!);
  // Streamed fragment scripts swap templates in (`$df`); with no placeholder they only queue.
  // rc.15 fragment scripts also register document load/error listeners for asset tracking.
  const context: Record<string, unknown> = {
    _$HY: { r: {} },
    document: { getElementById: () => null, addEventListener: () => undefined },
  };
  context.self = context;
  for (const script of scripts) runInNewContext(script, context);
  const raw = (context._$HY as { r: Record<string, unknown> }).r;
  const records: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    const settled = value as { s?: unknown; v?: unknown } | null;
    const settledValue =
      settled !== null && typeof settled === "object" && "then" in settled && settled.s === 1
        ? settled.v
        : value;
    // Bring native serialized data into this realm without erasing Date identity.
    records[key] = structuredClone(settledValue);
  }
  return { markup: html.replace(/<script>[\s\S]*?<\/script>/gu, ""), records };
}

describe("render adapter contract constants", () => {
  test("agree with the emitted render context and the browser hydration reader", () => {
    expect(UI_RENDER_READ_BINDER_KEY).toBe(UI_RENDER_READ_BINDER);
    expect(UI_RENDER_QUERY_METADATA_PREFIX).toBe(LIVE_QUERY_HYDRATION_PREFIX);
  });
});

describe("render adapter over the generated route entry", () => {
  test("renders a matched route, refuses nothing, and reports an unmatched URL", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { createRouter, useParams } from "@solidjs/router";
import { createSignal } from "solid-js";
export function Home() { const [n] = createSignal(0); return <section><h1 id="page">Home</h1><button id="inc">{n()}</button></section>; }
export function Item() { const params = useParams(); return <h1 id="page">Item {params.id}</h1>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/items/:id", component: Item }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`,
      },
    ]);
    const renderer = await bundleUiRenderer(compiled);
    const installation = renderer.install();
    const hydration = uiRenderHydrationOfPlanV1(compiled.plan);
    const read = () => Promise.reject(new Error("no reads"));
    const home = await renderBuffered(installation, { url: `${ORIGIN}/`, hydration, read });
    expect(home).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    if (home.kind !== "complete") return;
    expect(home.html).toContain("Home");
    expect(compiled.plan.routeIds).toContain(home.routeId);
    const item = await renderBuffered(installation, {
      url: `${ORIGIN}/items/7?x=1`,
      hydration,
      read,
    });
    expect(item.kind === "complete" && item.html).toContain("Item <!--$-->7");
    expect(item.kind === "complete" && item.routeId).not.toBe(home.routeId);
    expect(
      await renderBuffered(installation, { url: `${ORIGIN}/missing`, hydration, read }),
    ).toEqual({ kind: "unmatched" });
  }, 180_000);

  test("renders a createRouter table's lazy rows as static rows: Karst loads their pages with the app", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { createRouter } from "@solidjs/router";
import { lazy } from "solid-js";
const Item = lazy(() => import("./pages/item"), { export: "Item" });
const Router = createRouter({ routes: [{ path: "/", component: lazy(() => import("./pages/home")) }, { path: "/items/:id", component: Item }, { path: "/in", children: [{ path: "/", component: lazy(() => import("./pages/home")) }], component: lazy(() => import("./pages/shell"), { export: "Shell" }) }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`,
      },
      {
        path: "app/pages/shell.tsx",
        source:
          'export function Shell(props: { children?: unknown }) { return <section id="shell">{props.children}</section>; }',
      },
      {
        path: "app/pages/home.tsx",
        source: 'export default function Home() { return <h1 id="page">Home</h1>; }',
      },
      {
        path: "app/pages/item.tsx",
        source:
          'import { useParams } from "@solidjs/router";\n' +
          'export function Item() { const params = useParams(); return <h1 id="page">Item {params.id}</h1>; }',
      },
    ]);
    const installation = (await bundleUiRenderer(compiled)).install();
    const hydration = uiRenderHydrationOfPlanV1(compiled.plan);
    const read = () => Promise.reject(new Error("no reads"));
    const home = await renderBuffered(installation, { url: `${ORIGIN}/`, hydration, read });
    expect(home).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    expect(home.kind === "complete" && home.html).toContain("Home");
    const item = await renderBuffered(installation, { url: `${ORIGIN}/items/7`, hydration, read });
    expect(item).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    expect(item.kind === "complete" && item.html).toContain("Item <!--$-->7");
    // A layout whose `children` precede its `component` wraps its child page.
    const nested = await renderBuffered(installation, { url: `${ORIGIN}/in`, hydration, read });
    expect(nested).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    expect(nested.kind === "complete" && nested.html).toMatch(
      /<section [^>]*id="shell">.*Home.*<\/section>/su,
    );
  }, 180_000);

  test("file pages render a deep link through the authored entry's file-routes Router", async () => {
    const compiled = await compileUiProject(
      [
        {
          path: "src/router.ts",
          source:
            'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
            'import { pageRoutes } from "virtual:file-routes"; export const Router = createRouter({ routes: fileRoutes(pageRoutes) });',
        },
        {
          path: "src/App.tsx",
          source:
            'import { Router } from "./router"; export default function App() { return <main id="app"><Router /></main>; }',
        },
        {
          path: "src/routes/index.tsx",
          source: 'export default function Home() { return <h1 id="page">Home</h1>; }',
        },
        {
          path: "src/routes/people.tsx",
          source:
            "export default function People(props: { children?: unknown }) " +
            '{ return <section id="layout">Layout {props.children}</section>; }',
        },
        {
          path: "src/people-data.ts",
          source:
            'import { query } from "@solidjs/router";\n' +
            'async function loadPerson(id: string) { "use server"; return "SERVER_ONLY_SENTINEL " + id; }\n' +
            'export const person = query(loadPerson, "person");',
        },
        {
          path: "src/routes/people/[id].tsx",
          source:
            'import { useParams } from "@solidjs/router";\n' +
            'import { Loading, createMemo } from "solid-js";\nimport { person } from "../../people-data";\n' +
            'export const route = { preload: ({ params }: { params: { id: string } }) => person(params.id), matchFilters: { id: ["1", "2"] } };\n' +
            "export default function Person() { const params = useParams(); const name = createMemo(() => person(params.id));\n" +
            '  return <Loading fallback={<i>wait</i>}><h1 id="page">Person {params.id}</h1><p id="name">{name()}</p></Loading>; }',
        },
      ],
      undefined,
      false,
      { preferredModule: "src/App.tsx", routing: { directory: "src/routes", pages: "files" } },
    );
    expect(compiled.input.revision.entry).toBe("src/App.tsx#App");
    expect(new TextDecoder().decode(compiled.browser.cold.bytes)).not.toContain(
      "SERVER_ONLY_SENTINEL",
    );
    const installation = (await bundleUiRenderer(compiled)).install();
    const hydration = uiRenderHydrationOfPlanV1(compiled.plan);
    const calls: UiRenderReadCallV1[] = [];
    const read = async (call: UiRenderReadCallV1) => {
      calls.push(call);
      return querySnapshot(call, `loaded ${String(call.args[0])}`, "binding-p");
    };
    const person = await renderBuffered(installation, {
      url: `${ORIGIN}/people/2`,
      hydration,
      read,
    });
    expect(person).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    if (person.kind !== "complete") return;
    expect(person.html).toContain('id="app"');
    expect(person.html).toMatch(/Layout [\s\S]*Person <!--\$-->2/u);
    // The page's `route.preload` and its body read one query: one server read, its value rendered.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.queryKey).toMatch(/^person/u);
    expect(person.html).toContain("loaded 2");
    expect(compiled.plan.routeIds).toContain(person.routeId);
    const home = await renderBuffered(installation, { url: `${ORIGIN}/`, hydration, read });
    expect(home.kind === "complete" && home.html).toContain("Home");
    expect(home.kind === "complete" && home.routeId).not.toBe(person.routeId);
    // The page's `route.matchFilters` refuses an id outside the filter: no page matches.
    expect(
      await renderBuffered(installation, { url: `${ORIGIN}/people/9`, hydration, read }),
    ).toEqual({ kind: "unmatched" });
  }, 180_000);

  // The Router reads a value of its own module (and, under file pages, a page's `route`), so it is
  // built lazily; its module takes `paths` while that module's scope is still evaluating.
  const FILE_PAGES_PATHS = [
    {
      path: "src/router.ts",
      source:
        'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
        'import { pageRoutes } from "virtual:file-routes"; const seen = { n: 0 };\n' +
        "export const Router = createRouter({ routes: fileRoutes(pageRoutes), transformUrl: (url) => (seen.n++, url) });\n" +
        "export const { paths } = Router;",
    },
    {
      path: "src/App.tsx",
      source:
        'import { Router } from "./router"; export default function App() { return <main id="app"><Router /></main>; }',
    },
    {
      path: "src/routes/index.tsx",
      source:
        'import { paths } from "../router"; export default function Home() { return <a id="one" href={paths.people(1)}>One</a>; }',
    },
    {
      path: "src/routes/people.tsx",
      source:
        'import { Router } from "../router"; export default function People(props: { children?: unknown }) ' +
        '{ return <section id="layout"><a id="two" href={Router.paths.people(2)}>Two</a>{props.children}</section>; }',
    },
    {
      path: "src/routes/people/[id].tsx",
      source:
        'export const route = { matchFilters: { id: ["1", "2"] } };\n' +
        'export default function Person() { return <h1 id="page">Person</h1>; }',
    },
  ];
  const TABLE_PATHS = [
    {
      path: "src/router.tsx",
      source:
        'import { createRouter, defineRoute } from "@solidjs/router"; import { Home } from "./home"; import { Person } from "./person";\n' +
        "const warmth = { n: 1 };\n" +
        'export const Router = createRouter({ routes: [defineRoute({ path: "/", component: Home }), { path: "/people/:id", component: Person, preload: () => warmth.n }] });\n' +
        "export const { paths } = Router;",
    },
    {
      path: "src/App.tsx",
      source:
        'import { Router } from "./router"; export default function App() { return <main id="app"><Router>{(props) => props.children}</Router></main>; }',
    },
    {
      path: "src/home.tsx",
      source:
        'import { paths } from "./router"; export function Home() { return <a id="one" href={paths.people(1)}>One</a>; }',
    },
    {
      path: "src/person.tsx",
      source:
        'import { Router } from "./router"; export function Person() { return <h1 id="page"><a id="two" href={Router.paths.people(2)}>Two</a></h1>; }',
    },
  ];
  test.each([
    { name: "file pages, a page exporting route", sources: FILE_PAGES_PATHS, files: true },
    { name: "a createRouter table", sources: TABLE_PATHS, files: false },
  ])(
    "$name: the server renders links from paths and Router.paths while the Router reads its module's value",
    async ({ sources, files }) => {
      const compiled = await compileUiProject(sources, undefined, false, {
        preferredModule: "src/App.tsx",
        ...(files ? { routing: { directory: "src/routes", pages: "files" as const } } : {}),
      });
      const installation = (await bundleUiRenderer(compiled)).install();
      const hydration = uiRenderHydrationOfPlanV1(compiled.plan);
      const read = async (): Promise<never> => {
        throw new Error("no server read");
      };
      const home = await renderBuffered(installation, { url: `${ORIGIN}/`, hydration, read });
      expect(home).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
      expect(home.kind === "complete" && home.html).toContain('href="/people/1"');
      const person = await renderBuffered(installation, {
        url: `${ORIGIN}/people/1`,
        hydration,
        read,
      });
      expect(person).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
      expect(person.kind === "complete" && person.html).toContain('href="/people/2"');
    },
    180_000,
  );

  test("file pages: a root layout is the Router's render-prop child, inside Router context (AppShell)", async () => {
    // A filled AppShell with AppShellNav, whose useLocation needs the Router context the
    // render-prop child runs in. AppNav is the catalog's, served by the ecosystem.
    const catalog = `import { ssr, escape } from "@solidjs/web";
export function AppNav(props) { return ssr(["<nav id=\\"nav\\">", " at ", "</nav>"], escape(props.title), escape(props.currentPath())); }`;
    const compiled = await compileUiProject(
      [
        {
          path: "src/router.ts",
          source:
            'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
            'import { pageRoutes } from "virtual:file-routes"; export const Router = createRouter({ routes: fileRoutes(pageRoutes) });',
        },
        {
          path: "src/AppShell.tsx",
          source:
            'import type { JSX } from "@solidjs/web";\nimport { AppShellNav } from "./AppShellNav";\n' +
            "export function AppShell(props: { readonly children?: JSX.Element }) {\n" +
            '  return <div class="flex"><AppShellNav /><div id="outlet">{props.children}</div></div>;\n}',
        },
        {
          path: "src/AppShellNav.tsx",
          source:
            'import { useLocation } from "@solidjs/router";\nimport { AppNav } from "karst/catalog";\n' +
            'export function AppShellNav() { const location = useLocation(); return <AppNav title="Spoon" items={[{ label: "Home", href: "/" }]} currentPath={() => location.pathname} />; }',
        },
        {
          path: "src/App.tsx",
          source:
            'import { Router } from "./router";\nimport { AppShell } from "./AppShell";\n' +
            "export default function App() { return <Router>{(props) => <AppShell>{props.children}</AppShell>}</Router>; }",
        },
        {
          path: "src/routes/index.tsx",
          source: 'export default function Home() { return <h1 id="page">Home</h1>; }',
        },
        {
          path: "src/routes/about.tsx",
          source: 'export default function About() { return <h1 id="page">About</h1>; }',
        },
      ],
      undefined,
      false,
      { preferredModule: "src/App.tsx", routing: { directory: "src/routes", pages: "files" } },
    );
    // The layout is chrome around the Router: the plan keeps one root Frame, which renders it.
    expect(compiled.plan.routeChrome).toBe(true);
    const installation = (await bundleUiRenderer(compiled, "", { catalog })).installRouted(
      nativeSolidDataOperationsOf(compiled.input.nativeSolidDataOperations!).router,
    );
    const hydration = uiRenderHydrationOfPlanV1(compiled.plan);
    const read = () => Promise.reject(new Error("no reads"));
    for (const [path, page] of [
      ["/", "Home"],
      ["/about", "About"],
    ] as const) {
      const rendered = await renderBuffered(installation, {
        url: `${ORIGIN}${path}`,
        hydration,
        read,
      });
      expect(rendered, path).toMatchObject({
        kind: "complete",
        failedFragments: [],
        handledErrors: [],
      });
      if (rendered.kind !== "complete") return;
      expect(rendered.html).toMatch(
        new RegExp(`<nav id="nav">Spoon at ${path}</nav>[\\s\\S]*id="outlet"[\\s\\S]*${page}`, "u"),
      );
    }
  }, 180_000);

  // [HUMAN] Q10: chrome the entry renders around the Router stays in the document; the route
  // components stay on the server and an island inside one still hydrates.
  const CHROME_APP =
    'export default function App() { return <Router>{(props) => <main id="chrome"><nav>NAV</nav>{props.children}</main>}</Router>; }';
  const COUNTER =
    'import { createSignal } from "solid-js";\n' +
    "export function Counter() { const [n, setN] = createSignal(0); return <button onClick={() => setN(n() + 1)}>{n()}</button>; }";
  test.each([
    {
      name: "file pages",
      routing: { directory: "src/routes", pages: "files" as const },
      sources: [
        {
          path: "src/router.ts",
          source:
            'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
            'import { pageRoutes } from "virtual:file-routes"; export const Router = createRouter({ routes: fileRoutes(pageRoutes) });',
        },
        { path: "src/App.tsx", source: `import { Router } from "./router";\n${CHROME_APP}` },
        { path: "src/counter.tsx", source: COUNTER },
        {
          path: "src/routes/index.tsx",
          source:
            'import { Counter } from "../counter";\nexport default function Home() { return <h1 id="page">Home<Counter /></h1>; }',
        },
      ],
      home: "src/routes/index.tsx#Home",
    },
    {
      name: "a createRouter table",
      routing: undefined,
      sources: [
        {
          path: "src/App.tsx",
          source:
            'import { createRouter } from "@solidjs/router";\nimport { Home, Shell } from "./pages";\n' +
            'const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [{ path: "/", component: Home }] }] });\n' +
            CHROME_APP,
        },
        { path: "src/counter.tsx", source: COUNTER },
        {
          path: "src/pages.tsx",
          source:
            'import { Counter } from "./counter";\n' +
            "export function Shell(props: { children?: unknown }) { return <section>{props.children}</section>; }\n" +
            'export function Home() { return <h1 id="page">Home<Counter /></h1>; }',
        },
      ],
      home: "src/pages.tsx#Home",
    },
  ])(
    "$name: chrome around the Router renders in one root Frame with server routes and islands",
    async ({ routing, sources, home }) => {
      const compiled = await compileUiProject(sources, undefined, true, {
        preferredModule: "src/App.tsx",
        ...(routing === undefined ? {} : { routing }),
      });
      expect(compiled.plan.routeChrome).toBe(true);
      const placement = (slot: string) =>
        compiled.plan.sites.find((site) => site.server?.declarationSlot === slot)?.placement;
      expect([placement("src/App.tsx#App"), placement(home)]).toEqual(["server", "server"]);
      expect(compiled.plan.slots).toHaveLength(1);
      const tree = nativeSolidDataOperationsOf(compiled.input.nativeSolidDataOperations!).router;
      const rendered = await renderBuffered(
        (await bundleUiRenderer(compiled)).installRouted(tree),
        {
          url: `${ORIGIN}/`,
          hydration: uiRenderHydrationOfPlanV1(compiled.plan),
          read: () => Promise.reject(new Error("no reads")),
        },
      );
      expect(rendered).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
      expect(rendered.kind === "complete" && rendered.html).toMatch(
        /<main id="chrome"><nav>NAV<\/nav>[\s\S]*id="page"[\s\S]*Home/u,
      );
    },
    180_000,
  );

  test("an early query keeps its binding and value while a blocked sibling streams later; each runs once", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
async function loadFast(name: string) { "use server"; return "fast " + name; }
async function loadSlow(name: string) { "use server"; return "slow " + name; }
const fast = query(loadFast, "fast");
const slow = query(loadSlow, "slow");
export function Fast() { const value = createMemo(() => fast("a")); return <p id="fast">{value()}</p>; }
export function Slow() { const value = createMemo(() => slow("b")); return <p id="slow">{value()}</p>; }
export default function App() { return <main>
  <Loading fallback={<i>wait fast</i>}><Fast /></Loading>
  <Loading fallback={<i>wait slow</i>}><Slow /></Loading>
</main>; }`,
      },
    ]);
    const renderer = await bundleUiRenderer(compiled);
    const calls: UiRenderReadCallV1[] = [];
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let fastSettled = false;
    const outcome = await renderBuffered(renderer.install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: async (call) => {
        calls.push(call);
        if (call.queryKey!.startsWith("fast")) {
          const snapshot = querySnapshot(call, "early", "binding-fast");
          queueMicrotask(() => {
            fastSettled = true;
            setTimeout(releaseSlow, 20);
          });
          return snapshot;
        }
        await slowGate;
        expect(fastSettled).toBe(true);
        return querySnapshot(call, "late", "binding-slow");
      },
    });
    expect(outcome.kind).toBe("complete");
    if (outcome.kind !== "complete") return;
    expect(calls.map((call) => call.queryKey!.split(/[^a-z]/u)[0])).toEqual(["fast", "slow"]);
    for (const [call, value, binding] of [
      [calls[0]!, "early", "binding-fast"],
      [calls[1]!, "late", "binding-slow"],
    ] as const) {
      expect(outcome.html).toContain(value);
      expect(outcome.html).toContain(binding);
      expect(outcome.html).toContain(
        JSON.stringify(`${UI_RENDER_QUERY_METADATA_PREFIX}${call.queryKey}`).slice(1, -1),
      );
    }
  }, 180_000);
});

describe("render adapter head tags", () => {
  test("a page's @solidjs/meta tags leave with the shell facts as head markup, never in the shell fragment", async () => {
    const TITLE = "Books </script><!-- & more";
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { Meta, Title } from "@solidjs/meta";
const TITLE = ${JSON.stringify(TITLE)};
export default function App() { return <main><Title>{TITLE}</Title><Meta name="description" content="A reading list" /><h1 id="page">Books</h1></main>; }`,
      },
    ]);
    const installation = (await bundleUiRenderer(compiled)).install();
    const rendered = await renderBuffered(installation, {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(rendered).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    if (rendered.kind !== "complete") return;
    expect(rendered.html).toContain('id="page"');
    expect(rendered.html).not.toContain("<meta");
    expect(rendered.html).not.toContain("document.querySelector");
    expect(rendered.headHtml).toContain('<meta name="description" content="A reading list"');
    // A fragment has no <head> for Solid to write a <title> into: the title is one inline script
    // that sets the document's title, its text carried as data.
    const scripts = [...rendered.headHtml.matchAll(/<script>([\s\S]*?)<\/script>/gu)];
    expect(scripts).toHaveLength(1);
    const document = { title: "", querySelector: () => null };
    runInNewContext(scripts[0]![1]!, { document });
    expect(document.title).toBe(TITLE);

    // App metadata K6: the entry's default `<Title>`, a sibling before its Router (the shape S4
    // ships), and a page's own: the page registers later, so its title is the one title script.
    const routed = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { createRouter } from "@solidjs/router";
import { Title } from "@solidjs/meta";
export function Home() { return <main><Title>Tasks - Task Tracker</Title><h1 id="page">Tasks</h1></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }] });
export default function App() { return <><Title>Task Tracker</Title><Router>{(props) => props.children}</Router></>; }`,
      },
    ]);
    const tree = nativeSolidDataOperationsOf(routed.input.nativeSolidDataOperations!).router;
    const both = await renderBuffered((await bundleUiRenderer(routed)).installRouted(tree), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(routed.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(both).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    if (both.kind !== "complete") return;
    expect(both.html).toContain('id="page"');
    const titles = [...both.headHtml.matchAll(/<script>([\s\S]*?)<\/script>/gu)];
    expect(titles).toHaveLength(1);
    const page = { title: "", querySelector: () => null };
    runInNewContext(titles[0]![1]!, { document: page });
    expect(page.title).toBe("Tasks - Task Tracker");
    expect(both.headHtml).not.toContain('"Task Tracker"');
  }, 180_000);
});

function regionOccurrence(compiled: Awaited<ReturnType<typeof compileUiProject>>, kind: string) {
  return compiled.plan.regions
    .filter((region) => region.kind === kind)
    .map((region) => ({
      declarationSlot: region.occurrence.declarationSlot,
      siteId: region.occurrence.siteId,
    }));
}

describe("render adapter failure classification", () => {
  test("failed fragments map to their plan regions; authored handled errors report separately", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { createMemo, Loading, Errored } from "solid-js";
export function Rejects() { const value = createMemo(async () => { await Promise.resolve(); throw new Error("fragment failed"); });
  return <p id="rejects">{value()}</p>; }
export function Derived() { const value = createMemo(async () => { await Promise.resolve(); throw new Error("derived failed"); });
  return <p id="derived">{value()}</p>; }
export function Broken() { throw new Error("authored failure"); }
export function Okay() { const value = createMemo(async () => "ok"); return <p id="okay">{value()}</p>; }
export default function App() { return <main>
  <Loading fallback={<i>wait</i>}><Rejects /></Loading>
  <Errored fallback={() => <b>handled</b>}><Broken /></Errored>
  <Derived /><Okay />
</main>; }`,
      },
    ]);
    const renderer = await bundleUiRenderer(compiled);
    const outcome = await renderBuffered(renderer.install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(outcome.kind).toBe("complete");
    if (outcome.kind !== "complete") return;
    const loading = regionOccurrence(compiled, "Loading");
    const failedBoundaries = outcome.failedFragments.map((row) => row.boundary);
    const derivedFailed = regionOccurrence(compiled, "derived").filter((occurrence) =>
      failedBoundaries.some(
        (row) =>
          row.siteId === occurrence.siteId && row.declarationSlot === occurrence.declarationSlot,
      ),
    );
    expect(loading).toHaveLength(1);
    expect(failedBoundaries).toContainEqual(loading[0]);
    expect(outcome.failedFragments).toHaveLength(2);
    expect(derivedFailed).toHaveLength(1);
    // Each fragment keeps its original failure and the Solid id its failed-fragment marker carries,
    // which is the id the browser reports recovery under.
    for (const fragment of outcome.failedFragments) {
      expect(fragment.diagnostic).toEqual({
        code: "KST_SSR_RENDER_FAILED",
        fault: "user",
        repairId: "fix-ssr-render",
        params: { reason: "uncaught" },
      });
      expect(outcome.html).toContain(`${fragment.hydrationId}_fr`);
    }
    expect(outcome.handledErrors).toEqual([
      {
        boundary: regionOccurrence(compiled, "Errored")[0],
        diagnostic: {
          code: "KST_SSR_RENDER_FAILED",
          fault: "user",
          repairId: "fix-ssr-render",
          params: { reason: "uncaught" },
        },
      },
    ]);
    expect(outcome.html).toContain("handled");
    expect(outcome.html).toContain("ok");
    expect(outcome.html).not.toContain("fragment failed");
    // Solid's native failed-fragment marker for each rejected fragment.
    expect(outcome.html.match(/_fr/gu)?.length ?? 0).toBeGreaterThanOrEqual(2);
  }, 180_000);

  test("a managed operation invoked in render refuses KST_ACTION_DURING_RENDER even when an authored Errored catches it", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { action } from "@solidjs/router";
import { createMemo, Errored } from "solid-js";
async function save(form: FormData) { "use server"; return String(form.get("v")); }
const saveAction = action(save, "save");
async function touch(n: number) { "use server"; return n + 1; }
export function Bad() { const value = createMemo(async () => touch(1)); return <p id="bad">{value()}</p>; }
export default function App() { return <main>
  <form action={saveAction} method="post"><button>go</button></form>
  <Errored fallback={() => <b>caught</b>}><Bad /></Errored>
</main>; }`,
      },
    ]);
    // A generic callable binds by reference id only; the host decides it is not an admitted read.
    const reads: UiRenderReadCallV1[] = [];
    const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: async (call) => {
        reads.push(call);
        return envelope(
          {
            ok: false,
            code: "KST_ACTION_DURING_RENDER",
            fault: "user",
            message: "Managed operation invoked during UI rendering",
            repair: {
              id: "move-managed-operation-out-of-render",
              params: { referenceId: call.serverReferenceId },
            },
          },
          [["x-server-function-error", "true"]],
          403,
        );
      },
    });
    expect(reads).toHaveLength(1);
    expect(reads[0]!.queryKey).toBeUndefined();
    expect(outcome).toEqual({
      kind: "refused",
      boundary: null,
      diagnostic: {
        code: "KST_ACTION_DURING_RENDER",
        fault: "user",
        repairId: "move-managed-operation-out-of-render",
        params: { referenceId: reads[0]!.serverReferenceId },
      },
    });
  }, 180_000);

  test("a managed Router action invoked during render refuses KST_ACTION_DURING_RENDER however it is called", async () => {
    const shapes = {
      // Native Router crashes on a direct call without router context; the guard refuses first.
      memo: `export function Bad() { const value = createMemo(async () => saveAction(1, 2)); return <p>{String(value())}</p>; }
export default function App() { return <main><Errored fallback={() => <b>caught</b>}><Bad /></Errored></main>; }`,
      // A dropped promise would otherwise let the document succeed silently.
      body: `export default function App() { saveAction(1, 2); return <main>x</main>; }`,
      bound: `export default function App() { const bound = saveAction.with(1); bound(2); return <main>x</main>; }`,
    };
    for (const [shape, body] of Object.entries(shapes)) {
      const compiled = await compileUiProject([
        {
          path: "app/main.tsx",
          source: `import { action } from "@solidjs/router";
import { createMemo, Errored } from "solid-js";
async function save(n: number, m: number) { "use server"; return n + m; }
const saveAction = action(save, "save");
${body}`,
        },
      ]);
      const reads: UiRenderReadCallV1[] = [];
      const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async (call) => {
          reads.push(call);
          throw new Error("no reads");
        },
      });
      expect(outcome, shape).toMatchObject({
        kind: "refused",
        boundary: null,
        diagnostic: {
          code: "KST_ACTION_DURING_RENDER",
          fault: "user",
          repairId: "move-managed-operation-out-of-render",
          params: { referenceId: expect.stringMatching(/^sha256:/u) },
        },
      });
      expect(reads, shape).toEqual([]);
    }
  }, 300_000);

  test("a server function that is also an action source binds its plain operation for direct calls", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { action } from "@solidjs/router";
import { createMemo } from "solid-js";
async function save(form: FormData) { "use server"; return String(form.get("v")); }
const saveAction = action(save, "save");
export default function App() { const value = createMemo(async () => save(new FormData()));
  return <main><form action={saveAction} method="post"><button>go</button></form><p id="value">{value()}</p></main>; }`,
      },
    ]);
    // Browser and SSR projections both bind the direct call (previously an undeclared name).
    for (const module of [
      new TextDecoder().decode(compiled.browser.cold.bytes),
      Object.values(compiled.artifact.serverModules).join("\n"),
    ]) {
      const direct = /createMemo\(async \(\) => (save\$[0-9a-f]+)\(/u.exec(module)?.[1];
      expect(direct).toBeDefined();
      expect(module).toContain(`var ${direct!};`);
      expect(module).toContain(`${direct!} = (function (bind)`);
    }
    const reads: UiRenderReadCallV1[] = [];
    const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: async (call) => {
        reads.push(call);
        return envelope("direct value");
      },
    });
    // The direct call reaches the host read binder, which owns the read/operation decision.
    expect(reads).toHaveLength(1);
    expect(reads[0]!.queryKey).toBeUndefined();
    expect(outcome.kind === "complete" && outcome.html).toContain("direct value");
    // The read carries the release's reference; the form's action URL names the callable key.
    const reference = compiled.input.nativeSolidDataOperations!.operations.serverReferences.find(
      (row) => row.serverReferenceId === reads[0]!.serverReferenceId,
    )!;
    expect(outcome.kind === "complete" && outcome.html).toContain(
      encodeURIComponent(nativeCallableKeyOf(reference)),
    );
    expect(outcome.kind === "complete" && outcome.html).not.toContain(
      encodeURIComponent(reads[0]!.serverReferenceId),
    );
  }, 180_000);

  test("captured actions and browser imports stay legal: a form action and a click handler render", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { action } from "@solidjs/router";
async function save(form: FormData) { "use server"; return String(form.get("v")); }
const saveAction = action(save, "save");
export default function App() { return <main>
  <form action={saveAction} method="post"><input name="v" /><button>go</button></form>
  <button id="later" onClick={() => import("./later").then((module) => module.run())}>later</button>
</main>; }`,
      },
      { path: "app/later.ts", source: `export function run() { return document.title; }` },
    ]);
    const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(outcome).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    expect(outcome.kind === "complete" && outcome.html).toContain("<form");
    expect(outcome.kind === "complete" && outcome.html).toContain("later");
  }, 180_000);
});

describe("render adapter read-fault classification", () => {
  test("authority refusals are refused; read-path system faults are ineligible failures, even when caught", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { createMemo, Errored } from "solid-js";
async function touch(n: number) { "use server"; return n + 1; }
export function Reader() { const value = createMemo(async () => touch(1)); return <p id="reader">{value()}</p>; }
export default function App() { return <main><h1>Title</h1><Errored fallback={() => <b>caught</b>}><Reader /></Errored></main>; }`,
      },
    ]);
    const renderer = await bundleUiRenderer(compiled);
    const failing = (payload: unknown) =>
      envelope(payload, [["x-server-function-error", "true"]], 500);
    const cases: readonly (readonly [string, UiRenderReadResultV1, unknown])[] = [
      [
        "write in a read-only snapshot",
        failing({
          code: "KST_QUERY_HOST_AUTHORITY_FAILED",
          fault: "system",
          repair: { id: "report-system-fault", params: { reason: "query-snapshot-write" } },
        }),
        {
          kind: "refused",
          diagnostic: {
            code: "KST_QUERY_HOST_AUTHORITY_FAILED",
            params: { reason: "query-snapshot-write" },
          },
        },
      ],
      [
        "query identity fault",
        failing({
          code: "KST_QUERY_HOST_AUTHORITY_FAILED",
          fault: "system",
          repair: { id: "report-system-fault", params: { reason: "query-snapshot-unavailable" } },
        }),
        {
          kind: "failed",
          eligible: false,
          diagnostic: {
            code: "KST_QUERY_HOST_AUTHORITY_FAILED",
            fault: "system",
            params: { reason: "query-snapshot-unavailable" },
          },
        },
      ],
      [
        "missing read authority",
        failing({
          code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
          fault: "system",
          repair: { id: "retry-after", params: { phase: "pre-accept" } },
        }),
        {
          kind: "failed",
          eligible: false,
          diagnostic: { code: "KST_SERVER_TRANSPORT_UNAVAILABLE", fault: "system" },
        },
      ],
      [
        "uncoded error envelope",
        failing({ message: "boom" }),
        {
          kind: "failed",
          eligible: false,
          diagnostic: {
            code: "KST_SSR_SERVER_READ_FAILED",
            fault: "system",
            params: { reason: "read-response-malformed" },
          },
        },
      ],
      [
        "undecodable body",
        {
          status: 200,
          headers: [["content-type", "application/json"]],
          body: new TextEncoder().encode("{"),
        },
        {
          kind: "failed",
          eligible: false,
          diagnostic: {
            code: "KST_SSR_SERVER_READ_FAILED",
            fault: "system",
            params: { reason: "read-response-malformed" },
          },
        },
      ],
      [
        "unknown transport codec",
        envelope("value", [[TRANSPORT_CODEC_HEADER, "unknown"]]),
        {
          kind: "failed",
          eligible: false,
          diagnostic: {
            code: "KST_SSR_SERVER_READ_FAILED",
            fault: "system",
            params: { reason: "read-response-malformed" },
          },
        },
      ],
    ];
    for (const [name, answer, expected] of cases) {
      const outcome = await renderBuffered(renderer.install(), {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async () => answer,
      });
      expect(outcome, name).toMatchObject(expected as object);
    }
    // A coded host rejection (for example a pending binding the lease could not retain) is recorded
    // where it is raised, so the authored Errored cannot hide it.
    const retention = await renderBuffered(renderer.install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: async () => {
        throw Object.assign(new Error("lost"), {
          code: "KST_SSR_SERVER_READ_FAILED",
          fault: "system",
          repair: { id: "report-system-fault", params: { reason: "binding-retention-failed" } },
        });
      },
    });
    expect(retention).toMatchObject({
      kind: "failed",
      eligible: false,
      diagnostic: {
        code: "KST_SSR_SERVER_READ_FAILED",
        params: { reason: "binding-retention-failed" },
      },
    });
  }, 180_000);

  test("before the shell a failing Router query read fails its section, keeps an authored fallback, or fails the page outside every boundary", async () => {
    const PAGE = (body: string) => `import { defineRoutes, query } from "@solidjs/router";
import { Errored, Loading, createMemo } from "solid-js";
async function loadSecond(name: string) { "use server"; return "SECOND " + name; }
const second = query(loadSecond, "second");
${body.includes("<Second") ? `export function Second() { const value = createMemo(() => second("b")); return <p id="second">{value()}</p>; }` : ""}
${body}`;
    // The host's server-function deadline answers at once, before the shell.
    const deadline = envelope(
      { ok: false, code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user", message: "deadline" },
      [["x-server-function-error", "true"]],
      504,
    );
    const diagnostic = {
      code: "KST_SERVER_DEADLINE_EXCEEDED",
      fault: "user",
      repairId: "report-system-fault",
      params: {},
    };
    const render = async (body: string) => {
      const compiled = await compileUiProject([{ path: "app/main.tsx", source: PAGE(body) }]);
      const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async () => deadline,
      });
      return { compiled, outcome };
    };
    // Inside a Loading: a failed fragment at that region, not a whole-page failure.
    const section = await render(`export default function App() { return <main><h1>SHELL</h1>
  <Loading fallback={<i>wait</i>}><Second /></Loading></main>; }`);
    expect(section.outcome).toMatchObject({
      kind: "complete",
      handledErrors: [],
      failedFragments: [{ boundary: regionOccurrence(section.compiled, "Loading")[0], diagnostic }],
    });
    // Caught by an authored Errored: its fallback stays and the error is reported at that owner.
    const owned = await render(`export default function App() { return <main><h1>SHELL</h1>
  <Loading fallback={<i>wait</i>}><Errored fallback={() => <b id="owned">OWNED</b>}><Second /></Errored></Loading></main>; }`);
    expect(owned.outcome).toMatchObject({
      kind: "complete",
      failedFragments: [],
      handledErrors: [{ boundary: regionOccurrence(owned.compiled, "Errored")[0], diagnostic }],
    });
    expect(owned.outcome.kind === "complete" && owned.outcome.html).toContain("OWNED");
    // Outside every boundary (a route component, rendered by the Router, has no plan region) Solid
    // fails the render with the error it already reported: the page falls back to the client
    // render at once, not at the render deadline.
    const started = performance.now();
    const page = await render(`export function Home() { const value = createMemo(() => second("b"));
  return <main><h1>SHELL</h1><p>{value()}</p></main>; }
export const routes = defineRoutes([{ path: "/", component: Home }]);`);
    expect(page.compiled.plan.regions.filter((region) => region.kind !== "Errored")).toEqual([]);
    expect(page.outcome).toEqual({ kind: "failed", eligible: true, diagnostic });
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 180_000);

  test("a server read during module-scope evaluation refuses KST_SERVER_READ_IN_MODULE_SCOPE and is never cached across requests", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { createMemo } from "solid-js";
import { touch } from "./touch";
const shared = touch(1);
export function Reader() { const value = createMemo(async () => shared); return <p id="reader">{value()}</p>; }
export default function App() { return <main><h1>Title</h1><Reader /></main>; }`,
      },
      {
        path: "app/touch.tsx",
        source: `"use server";
"use esm";
export async function touch(n: number): Promise<number> { return n + 1; }
`,
      },
    ]);
    const renderer = await bundleUiRenderer(compiled);
    const installation = renderer.install();
    const reads: UiRenderReadCallV1[] = [];
    for (const session of ["a", "b"]) {
      const outcome = await renderBuffered(installation, {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async (call) => {
          reads.push(call);
          return envelope(`value for ${session}`);
        },
      });
      expect(outcome, session).toMatchObject({
        kind: "failed",
        eligible: true,
        diagnostic: {
          code: "KST_SERVER_READ_IN_MODULE_SCOPE",
          fault: "user",
          repairId: "move-read-into-component",
        },
      });
    }
    expect(reads).toEqual([]);
  }, 180_000);
});

describe("render adapter module scope and cancellation", () => {
  const MODULE_MEMO_PAGE = (
    open: string,
    close: string,
  ) => `import { createSignal, createMemo, Loading } from "solid-js";
const [count] = createSignal(2);
const doubled = createMemo(() => count() * 2);
export function A() { return <p id="a">{doubled()}</p>; }
export function B() { return <p id="b">b</p>; }
export default function App() { return <main>${open}<A />${close}${open}<B />${close}</main>; }`;

  test("module scope belongs to the install: every render, the first included, matches plain Solid", async () => {
    const compiled = await compileUiProject([
      { path: "app/main.tsx", source: MODULE_MEMO_PAGE("", "") },
    ]);
    const installation = (await bundleUiRenderer(compiled)).install();
    const htmls: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const outcome = await renderBuffered(installation, {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: () => Promise.reject(new Error("no reads")),
      });
      expect(outcome.kind).toBe("complete");
      if (outcome.kind === "complete") htmls.push(outcome.html);
    }
    // The first render evaluates the module-level memo; it must not shift that render's keys.
    expect(htmls[1]).toBe(htmls[0]);
    // The control spells the plan-derived regions (one per component occurrence) as native Loading.
    expect(compiled.plan.regions.filter((region) => region.kind === "derived")).toHaveLength(2);
    expect(htmls[0]).toBe(
      (await renderNativeControl(MODULE_MEMO_PAGE("<Loading>", "</Loading>"))).html,
    );
    installation.dispose();
  }, 180_000);

  test("an effect import of a file with no scope code runs nothing on the server", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import "./comp";
export default function App() { return <main>ok</main>; }`,
      },
      { path: "app/comp.tsx", source: "export function Comp() { return <i>c</i>; }" },
    ]);
    const installation = (await bundleUiRenderer(compiled)).install();
    const outcome = await renderBuffered(installation, {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(outcome.kind).toBe("complete");
    installation.dispose();
  }, 180_000);

  test("a component's value is one object on the server: equality, members and direct calls render as in the browser", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `function Link() { return <a>l</a>; }
function Leaf(props: { label: string }) { return <u>{props.label}</u>; }
function Row(props: { label: string }) { return <b><Leaf label={props.label} /></b>; }
function Tabs(props: { children?: unknown }) { return <div>{props.children as never}</div>; }
function TabsList() { return <ul>list</ul>; }
Tabs.List = TabsList;
const routes = [{ component: Link }];
function Box(props: { as: unknown }) { return <i>{props.as === Link ? "is-link" : "not-link"}</i>; }
export default function App() {
  return <main><Box as={routes[0].component} /><Tabs><Tabs.List /></Tabs>{Row({ label: "called" })}{Row({ label: "again" })}</main>;
}`,
      },
    ]);
    const installation = (await bundleUiRenderer(compiled)).install();
    const outcome = await renderBuffered(installation, {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(outcome.kind).toBe("complete");
    const text =
      outcome.kind === "complete" ? outcome.html.replace(/<!--[^>]*-->| _hk=[^ >]+/gu, "") : "";
    expect(text).toContain("<i>is-link</i>");
    expect(text).toContain("<div><ul>list</ul></div>");
    // Two calls of a callee that renders a child component.
    expect(text).toContain("<b><u>called</u></b><b><u>again</u></b>");
    installation.dispose();
  }, 180_000);

  test("two files that each assign a member onto the other's component render on the server", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/tabs.tsx",
        source: `import { Panel } from "./panel";
export function Tabs(props: { children?: unknown }) { return <div>{props.children as never}</div>; }
Tabs.Panel = Panel;
`,
      },
      {
        path: "app/panel.tsx",
        source: `import { Tabs } from "./tabs";
export function Panel() { return <p>panel</p>; }
Panel.Tabs = Tabs;
`,
      },
      {
        path: "app/main.tsx",
        source: `import { Panel } from "./panel";
import { Tabs } from "./tabs";
export default function App() {
  return <main><Tabs><Tabs.Panel /></Tabs><Panel.Tabs><i>in</i></Panel.Tabs></main>;
}`,
      },
    ]);
    const installation = (await bundleUiRenderer(compiled)).install();
    const outcome = await renderBuffered(installation, {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(outcome.kind).toBe("complete");
    const text =
      outcome.kind === "complete" ? outcome.html.replace(/<!--[^>]*-->| _hk=[^ >]+/gu, "") : "";
    expect(text).toContain("<div><p>panel</p></div><div><i>in</i></div>");
    installation.dispose();
  }, 180_000);

  test("another file reads a wrap-resident function by import and by import(): one function object, called", async () => {
    // `later` and `lädt` hold a dynamic import, so each is a slot body in its owner's wrap, not
    // module scope. Every file must read the same function object, as the browser's one module does.
    const compiled = await compileUiProject([
      {
        path: "app/lazy.tsx",
        source: `export const label = "L";
export function helper() { return 1; }
export async function later(name: string) { return (await import("solid-js")).createSignal(name)[0](); }
export async function lädt() { return typeof (await import("solid-js")).createSignal; }
export function box() { if (Math.random() < 0) void import("solid-js"); }
box.prototype = { read: () => "constructed" };
export function Tag() { (later as unknown as { meta: number }).meta = 7; return <i>t</i>; }
export function Same(props: { f: unknown }) { return <b>{String(props.f === later)}</b>; }
`,
      },
      {
        path: "app/main.tsx",
        source: `import { createMemo } from "solid-js";
import { later, lädt, box, Tag, Same } from "./lazy";
export default function App() {
  const made = new box() as { read(): string };
  const direct = createMemo(async () => [await later("direct"), await lädt()].join(","));
  const loaded = createMemo(async () => {
    const m = await import("./lazy");
    return [typeof m.label, typeof m.helper, m.later === later, m.lädt === lädt, await m.later("namespace")].join(",");
  });
  return <main><p>{direct()}</p><p>{loaded()}</p><Tag /><p>{String((later as unknown as { meta?: number }).meta)},{later.length}</p><Same f={later} /><strong>{made.read()},{String(made instanceof box)}</strong></main>;
}`,
      },
    ]);
    const installation = (await bundleUiRenderer(compiled)).install();
    const outcome = await renderBuffered(installation, {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(outcome.kind).toBe("complete");
    const text =
      outcome.kind === "complete" ? outcome.html.replace(/<!--[^>]*-->| _hk=[^ >]+/gu, "") : "";
    expect(text).toContain(
      "<p>direct,function</p><p>string,function,true,true,namespace</p><i>t</i><p>7,1</p><b>true</b><strong>constructed,true</strong>",
    );
    installation.dispose();
  }, 180_000);
});

describe("render adapter query hydration carriers", () => {
  test("Date query values retain their native type through SSR, metadata and hydration", async () => {
    const milliseconds = Date.UTC(2026, 9, 2, 12, 34, 56, 789);
    const source = (directive: string) => `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
async function load() { ${directive} return { due: new Date(${milliseconds}) }; }
const dated = query(load, "dated");
export function Task() { const value = createMemo(() => dated());
  return <p id="due">{value().due.getTime()}</p>; }
export default function App() { return <main><Loading fallback={<i>wait</i>}><Task /></Loading></main>; }`;
    const compiled = await compileUiProject([
      { path: "app/main.tsx", source: source('"use server";') },
    ]);
    const calls: UiRenderReadCallV1[] = [];
    const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: async (call) => {
        calls.push(call);
        return querySnapshot(call, { due: new Date(milliseconds) }, "binding-date");
      },
    });
    expect(outcome).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    if (outcome.kind !== "complete") return;
    expect(calls).toHaveLength(1);
    expect(outcome.html).toContain(String(milliseconds));
    const call = calls[0]!;
    const { markup, records } = hydrationRecords(outcome.html);
    const value = records[call.queryKey!] as { due: Date };
    expect(value.due).toBeInstanceOf(Date);
    expect(value.due.getTime()).toBe(milliseconds);
    const encoded = encodeTransportTuple(call.args);
    if (!encoded.ok) throw new Error("fixture args are not transport values");
    expect(
      validateQueryResponseMetadataV3(
        records[`${UI_RENDER_QUERY_METADATA_PREFIX}${call.queryKey}`],
        {
          queryKey: call.queryKey!,
          sourceServerReferenceId: call.serverReferenceId,
          encodedArguments: encoded.encoded,
          payload: value,
        },
      ),
    ).toMatchObject({ binding: "binding-date" });
    const native = hydrationRecords((await renderNativeControl(source(""))).html);
    expect(markup).toBe(native.markup);
    expect(native.records[call.queryKey!]).toEqual(value);
  }, 180_000);

  const QUERY_SOURCE = (load: string) => `import { query } from "@solidjs/router";
import { Loading, createMemo, onCleanup } from "solid-js";
${load}
const summary = query(load, "summary");
export function Summary() {
  onCleanup(() => { const counters = (globalThis as { __s3QueryCleanup: Record<string, number> }).__s3QueryCleanup;
    counters.summary = (counters.summary || 0) + 1; });
  const value = createMemo(() => summary("x"));
  return <p id="summary">{value().label}</p>;
}
export default function App() { return <main><Loading fallback={<i>wait</i>}><Summary /></Loading></main>; }`;

  test("the SSR value, its exact metadata and binding pair under the Router key; plain Solid serializes the same value", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: QUERY_SOURCE(
          `async function load(name: string) { "use server"; return { label: "loaded " + name }; }`,
        ),
      },
    ]);
    const counters: Record<string, number> = {};
    (globalThis as { __s3QueryCleanup?: Record<string, number> }).__s3QueryCleanup = counters;
    const calls: UiRenderReadCallV1[] = [];
    const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: async (call) => {
        calls.push(call);
        return querySnapshot(call, { label: "loaded x" }, "binding-carrier");
      },
    });
    expect(outcome.kind).toBe("complete");
    if (outcome.kind !== "complete") return;
    // No second execution: the value reached the document from exactly one host read.
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    const { markup, records } = hydrationRecords(outcome.html);
    const value = records[call.queryKey!];
    expect(value).toEqual({ label: "loaded x" });
    const encoded = encodeTransportTuple(call.args);
    if (!encoded.ok) throw new Error("fixture args are not transport values");
    // The carrier's metadata is the host's exact v3 record for this value, key, source and binding.
    const metadata = validateQueryResponseMetadataV3(
      records[`${UI_RENDER_QUERY_METADATA_PREFIX}${call.queryKey}`],
      {
        queryKey: call.queryKey!,
        sourceServerReferenceId: call.serverReferenceId,
        encodedArguments: encoded.encoded,
        payload: value,
      },
    );
    expect(metadata).toMatchObject({ binding: "binding-carrier", queryKey: call.queryKey });
    const karstCleanups = { ...counters };
    for (const key of Object.keys(counters)) delete counters[key];

    // Plain Solid with the same Router query over a local loader: identical markup, the same Router
    // record, and exactly one extra carrier (the metadata) on the Karst side.
    const control = await renderNativeControl(
      QUERY_SOURCE(`async function load(name: string) { return { label: "loaded " + name }; }`),
    );
    const native = hydrationRecords(control.html);
    expect(markup).toBe(native.markup);
    expect(native.records[call.queryKey!]).toEqual(value);
    expect(Object.keys(records).filter((key) => !(key in native.records))).toEqual([
      `${UI_RENDER_QUERY_METADATA_PREFIX}${call.queryKey}`,
    ]);
    for (const key of Object.keys(native.records))
      expect(records[key], key).toEqual(native.records[key]);
    expect(karstCleanups).toEqual(counters);
    expect(karstCleanups.summary).toBe(1);
  }, 180_000);
});

describe("render adapter explicit render context", () => {
  /**
   * `second` depends on `first`, so render A's second read is issued from Solid's re-run of the
   * dependent memo after A's first read lands. That re-run happens while render B has already
   * started and finished: neither Solid's plain context slot nor a request store that does not
   * propagate names A there.
   */
  const DEPENDENT = (body: string) => `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
async function first(name: string) { "use server"; return { label: "first " + name }; }
async function second(label: string) { "use server"; return { label: "second " + label }; }
const firstQuery = query(first, "first");
const secondQuery = query(second, "second");
${body}
export default function App() { return <main><Loading fallback={<i>wait</i>}><Detail /></Loading></main>; }`;
  const IN_OWNER = DEPENDENT(`export function Detail() {
  const a = createMemo(() => firstQuery("x"));
  const b = createMemo(() => secondQuery(a().label));
  return <p id="detail">{a().label}|{b().label}</p>;
}`);
  /** The second read follows a native \`await\`: no Solid owner is current when it is issued. */
  const AFTER_AWAIT = DEPENDENT(`export function Detail() {
  const both = createMemo(async () => { const a = await firstQuery("x"); return secondQuery(a.label); });
  return <p id="detail">{both().label}</p>;
}`);

  type Session = "a" | "b";
  /**
   * Render A then B on one installation; A's first read lands only after B has completed. Solid
   * keeps its request store on a realm-global slot, created on first use from the bundle's
   * `AsyncLocalStorage`: clear it so this bundle creates its own, and restore it afterwards.
   */
  async function interleaved(source: string, asyncContext: "native" | "no-propagation") {
    const slot = Symbol.for("solid.RequestContext");
    const realm = globalThis as Record<PropertyKey, unknown>;
    const saved = realm[slot];
    delete realm[slot];
    try {
      return await interleavedRenders(source, asyncContext);
    } finally {
      realm[slot] = saved;
    }
  }
  async function interleavedRenders(source: string, asyncContext: "native" | "no-propagation") {
    const compiled = await compileUiProject([{ path: "app/main.tsx", source }]);
    const installation = (await bundleUiRenderer(compiled, "", { asyncContext })).install();
    const calls: Record<Session, UiRenderReadCallV1[]> = { a: [], b: [] };
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const render = (session: Session, gate?: Promise<void>) =>
      renderBuffered(installation, {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async (call) => {
          calls[session].push(call);
          if (gate !== undefined && calls[session].length === 1) await gate;
          const label =
            calls[session].length === 1
              ? `${session}-first`
              : `${session}-second(${String(call.args[0])})`;
          return querySnapshot(call, { label }, `binding-${session}-${calls[session].length}`);
        },
      });
    const first = render("a", gateA);
    const second = await render("b");
    releaseA();
    return { a: await first, b: second, calls };
  }

  test.each(["native", "no-propagation"] as const)(
    "%s async context: concurrent renders keep their own context across awaits in Solid's re-runs",
    async (asyncContext) => {
      const { a, b, calls } = await interleaved(IN_OWNER, asyncContext);
      for (const [session, outcome] of [
        ["a", a],
        ["b", b],
      ] as const) {
        const other = session === "a" ? "b" : "a";
        expect(outcome, session).toMatchObject({
          kind: "complete",
          failedFragments: [],
          handledErrors: [],
        });
        if (outcome.kind !== "complete") continue;
        // The second read of each render carries that render's own first value, and only its own
        // read port saw it: nothing crossed between the renders.
        expect(calls[session].map((call) => call.args)).toEqual([["x"], [`${session}-first`]]);
        expect(outcome.html).toContain(`>${session}-first<`);
        expect(outcome.html).toContain(`>${session}-second(${session}-first)<`);
        expect(outcome.html).toContain(`binding-${session}-2`);
        expect(outcome.html).not.toContain(`${other}-first`);
        expect(outcome.html).not.toContain(`binding-${other}-`);
      }
    },
    180_000,
  );

  /** One render on a fresh Solid request store of the given async context (see `interleaved`). */
  async function renderAlone(
    source: string,
    asyncContext: "native" | "no-propagation",
    read: UiRenderRequestV1["read"],
  ) {
    const slot = Symbol.for("solid.RequestContext");
    const realm = globalThis as Record<PropertyKey, unknown>;
    const saved = realm[slot];
    delete realm[slot];
    try {
      const compiled = await compileUiProject([{ path: "app/main.tsx", source }]);
      const installation = (await bundleUiRenderer(compiled, "", { asyncContext })).install();
      return await renderBuffered(installation, {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read,
      });
    } finally {
      realm[slot] = saved;
    }
  }

  test("a Loading boundary resumed after its reads land renders exactly as with native async context", async () => {
    // The outer boundary's body reads in the component body, so the boundary resumes from its
    // async loop with no owner on the stack; the nested boundary resumes inside that pass.
    const source = `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
async function first(name: string) { "use server"; return { label: "first " + name }; }
async function third(name: string) { "use server"; return { label: "third " + name }; }
const firstQuery = query(first, "first");
const thirdQuery = query(third, "third");
export function Inner() {
  const c = createMemo(() => thirdQuery("z"));
  return <b>{c().label}</b>;
}
export function Detail() {
  const a = createMemo(() => firstQuery("x"));
  const bodyRead = a().label;
  return <p id="detail">{bodyRead}<Loading fallback={<u>inner</u>}><Inner /></Loading></p>;
}
export default function App() { return <main><Loading fallback={<i>wait</i>}><Detail /></Loading></main>; }`;
    const read: UiRenderRequestV1["read"] = async (call) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return querySnapshot(
        call,
        { label: `L${String(call.args[0])}` },
        `b-${String(call.args[0])}`,
      );
    };
    const native = await renderAlone(source, "native", read);
    const unpropagated = await renderAlone(source, "no-propagation", read);
    expect(native).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    if (native.kind !== "complete") return;
    expect(native.html).toContain(">Lz<");
    expect(unpropagated).toEqual(native);
  }, 180_000);

  test.each(["native", "no-propagation"] as const)(
    "%s async context: a section error after a resume reaches only its own render",
    async (asyncContext) => {
      // B's section throws only after B's read lands, which is after A rendered completely: the
      // failure is reported from B's resumed boundary while A's context was the last one Solid set.
      const source = `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
async function load(name: string) { "use server"; return { label: name }; }
const loadQuery = query(load, "load");
export function Detail() {
  const a = createMemo(() => loadQuery("x"));
  const label = a().label;
  if (label === "fail") throw new Error("section failed");
  return <p>{label}</p>;
}
export default function App() { return <main><Loading fallback={<i>wait</i>}><Detail /></Loading></main>; }`;
      const slot = Symbol.for("solid.RequestContext");
      const realm = globalThis as Record<PropertyKey, unknown>;
      const saved = realm[slot];
      delete realm[slot];
      try {
        const compiled = await compileUiProject([{ path: "app/main.tsx", source }]);
        const installation = (await bundleUiRenderer(compiled, "", { asyncContext })).install();
        let releaseB!: () => void;
        const gateB = new Promise<void>((resolve) => {
          releaseB = resolve;
        });
        const render = (label: string, gate?: Promise<void>) =>
          renderBuffered(installation, {
            url: `${ORIGIN}/`,
            hydration: uiRenderHydrationOfPlanV1(compiled.plan),
            read: async (call) => {
              if (gate !== undefined) await gate;
              return querySnapshot(call, { label }, `binding-${label}`);
            },
          });
        const b = render("fail", gateB);
        const a = await render("ok-a");
        releaseB();
        expect(a).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
        if (a.kind === "complete") expect(a.html).toContain(">ok-a<");
        expect(await b).toMatchObject({
          kind: "complete",
          handledErrors: [],
          failedFragments: [
            {
              boundary: { declarationSlot: "app/main.tsx#App" },
              diagnostic: { code: "KST_SSR_RENDER_FAILED" },
            },
          ],
        });
      } finally {
        realm[slot] = saved;
      }
    },
    180_000,
  );

  test("cancelling a render without async context abandons it exactly as natively", async () => {
    const source = `import { query } from "@solidjs/router";
import { Loading, createMemo, onCleanup } from "solid-js";
async function first(name: string) { "use server"; return { label: "first " + name }; }
async function second(label: string) { "use server"; return { label: "second " + label }; }
const firstQuery = query(first, "first");
const secondQuery = query(second, "second");
export function Detail() {
  onCleanup(() => (globalThis as { __t7Cleaned: string[] }).__t7Cleaned.push("detail"));
  const a = createMemo(() => firstQuery("x"));
  const b = createMemo(() => secondQuery(a().label));
  return <p>{a().label}|{b().label}</p>;
}
export default function App() { return <main><h1>Title</h1><Loading fallback={<i>wait</i>}><Detail /></Loading></main>; }`;
    const cancelled = async (asyncContext: "native" | "no-propagation") => {
      const cleaned: string[] = [];
      (globalThis as { __t7Cleaned?: string[] }).__t7Cleaned = cleaned;
      let releaseFirst!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const calls: unknown[][] = [];
      const writes: { part: "shell" | "chunk"; html: string }[] = [];
      const controller = new AbortController();
      const slot = Symbol.for("solid.RequestContext");
      const realm = globalThis as Record<PropertyKey, unknown>;
      const saved = realm[slot];
      delete realm[slot];
      try {
        const compiled = await compileUiProject([{ path: "app/main.tsx", source }]);
        const installation = (await bundleUiRenderer(compiled, "", { asyncContext })).install();
        const rendering = renderBuffered(
          installation,
          {
            url: `${ORIGIN}/`,
            hydration: uiRenderHydrationOfPlanV1(compiled.plan),
            signal: controller.signal,
            read: async (call) => {
              calls.push([...call.args]);
              await gate;
              return querySnapshot(call, { label: "held" }, "binding-held");
            },
          },
          writes,
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        controller.abort();
        const outcome = await rendering;
        const written = writes.length;
        // The held read lands after the cancel: the abandoned render issues nothing further.
        releaseFirst();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(writes).toHaveLength(written);
        return { outcome, calls, cleaned, writes };
      } finally {
        realm[slot] = saved;
      }
    };
    const native = await cancelled("native");
    expect(native.outcome).toMatchObject({
      kind: "failed",
      eligible: false,
      diagnostic: { params: { reason: "cancelled" } },
    });
    expect(native.calls).toEqual([["x"]]);
    expect(native.cleaned).toEqual(["detail"]);
    expect(await cancelled("no-propagation")).toEqual(native);
  }, 180_000);

  test("a Frame refresh resumed after its async work renders exactly as with native async context", async () => {
    const sources = [
      {
        path: "app/main.tsx",
        source: `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
import { Editor } from "./editor";
async function first(name: string) { "use server"; return { label: "first " + name }; }
async function third(name: string) { "use server"; return { label: "third " + name }; }
const firstQuery = query(first, "first");
const thirdQuery = query(third, "third");
export function Inner() {
  const c = createMemo(() => thirdQuery("z"));
  return <b>{c().label}</b>;
}
export function Detail() {
  const a = createMemo(() => firstQuery("x"));
  const bodyRead = a().label;
  return <p>{bodyRead}<Loading fallback={<u>inner wait</u>}><Inner /></Loading></p>;
}
export default function App() { return <main><Loading fallback={<i>wait</i>}><Detail /></Loading><Editor item="x" /></main>; }`,
      },
      {
        path: "app/editor.tsx",
        source: `import { createSignal } from "solid-js";
export function Editor(props: { item: string }) {
  const [draft] = createSignal(props.item);
  return <button>{draft()}</button>;
}`,
      },
    ];
    const refresh = async (asyncContext: "native" | "no-propagation") => {
      const slot = Symbol.for("solid.RequestContext");
      const realm = globalThis as Record<PropertyKey, unknown>;
      const saved = realm[slot];
      delete realm[slot];
      try {
        const compiled = await compileUiProject(sources, undefined, true);
        const installation = (await bundleUiRenderer(compiled, "", { asyncContext })).install();
        const records: unknown[] = [];
        const outcome = await installation.refreshFrame({
          url: `${ORIGIN}/`,
          target: { kind: "entry" },
          frameId: UI_NATIVE_FRAME_ROOT_ID_V1,
          version: 1,
          signal: new AbortController().signal,
          deadline: new AbortController().signal,
          emit: {
            async record(record) {
              records.push(record);
            },
          },
          read: async (call) => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return querySnapshot(
              call,
              { label: `L${String(call.args[0])}` },
              `b-${String(call.args[0])}`,
            );
          },
        });
        return { outcome, records };
      } finally {
        realm[slot] = saved;
      }
    };
    const native = await refresh("native");
    expect(native.outcome).toEqual({ kind: "complete" });
    expect(JSON.stringify(native.records)).toContain(">Lz<");
    expect(await refresh("no-propagation")).toEqual(native);
  }, 180_000);

  /** Run `body` on a fresh Solid request store (see `interleaved`). */
  async function freshStore<T>(body: () => Promise<T>): Promise<T> {
    const slot = Symbol.for("solid.RequestContext");
    const realm = globalThis as Record<PropertyKey, unknown>;
    const saved = realm[slot];
    delete realm[slot];
    try {
      return await body();
    } finally {
      realm[slot] = saved;
    }
  }

  test("an error escaping every boundary before the shell is classified exactly as natively", async () => {
    // Solid fails the shell from its flush loop, where no owner is on the stack.
    const source = `import { createMemo } from "solid-js";
export default function App() { const value = createMemo(async () => { await Promise.resolve(); throw new Error("shell failed"); });
  return <main><h1>Title</h1><p>{value()}</p></main>; }`;
    const native = await renderAlone(source, "native", async () => {
      throw new Error("no reads expected");
    });
    expect(native).toMatchObject({
      kind: "failed",
      eligible: true,
      diagnostic: { code: "KST_SSR_RENDER_FAILED", params: { reason: "uncaught" } },
    });
    expect(
      await renderAlone(source, "no-propagation", async () => {
        throw new Error("no reads expected");
      }),
    ).toEqual(native);
  }, 180_000);

  /** The island document's own Frame: the entry beside a client island (`projectIslands`). */
  const islandSources = (main: string) => [
    { path: "app/main.tsx", source: main },
    {
      path: "app/editor.tsx",
      source: `import { createSignal } from "solid-js";
export function Editor(props: { item: string }) {
  const [draft] = createSignal(props.item);
  return <button>{draft()}</button>;
}`,
    },
  ];

  test("an island document's root-level async hole streams its live update after the shell exactly as natively", async () => {
    // The hole resolves in Solid's shell flush, where no owner is on the stack: unless it resolves
    // under the render, its binding never records the shell's value and drops every later one.
    const sources = islandSources(`import { createMemo } from "solid-js";
import { Editor } from "./editor";
export default function App() {
  const ticks = createMemo(async function* () { yield "one"; await new Promise((r) => setTimeout(r, 30)); yield "two"; });
  return <main><p>{ticks()}</p><Editor item="x" /></main>;
}`);
    const document = (asyncContext: "native" | "no-propagation") =>
      freshStore(async () => {
        const compiled = await compileUiProject(sources, undefined, true);
        const installation = (await bundleUiRenderer(compiled, "", { asyncContext })).install();
        const writes: { part: "shell" | "chunk"; html: string }[] = [];
        const outcome = await renderBuffered(
          installation,
          {
            url: `${ORIGIN}/`,
            hydration: uiRenderHydrationOfPlanV1(compiled.plan),
            read: async () => {
              throw new Error("no reads expected");
            },
          },
          writes,
        );
        return { outcome, writes };
      });
    const native = await document("native");
    expect(native.outcome).toMatchObject({
      kind: "complete",
      failedFragments: [],
      handledErrors: [],
    });
    expect(native.writes.map((write) => write.html).join("")).toMatch(
      /"hole:lh:0":\$R\[\d+\]=\{kind:"html",value:"two"/u,
    );
    expect(await document("no-propagation")).toEqual(native);
  }, 180_000);

  test("a Frame sweep re-renders a hole in the context it was created in, exactly as natively", async () => {
    // The hole sits in a Loading boundary, whose render context is its own; its value is a function,
    // which Solid resolves by reading the current context. Every context read during a sweep is
    // recorded as the boundary's or another.
    const source = `import { Loading, createMemo } from "solid-js";
export default function App() {
  const ticks = createMemo(async function* () { yield "one"; await new Promise((r) => setTimeout(r, 30)); yield "two"; });
  return <main><Loading fallback={<i>wait</i>}><p>{() => ticks()}</p></Loading></main>;
}`;
    const refresh = (asyncContext: "native" | "no-propagation") =>
      freshStore(async () => {
        const compiled = await compileUiProject(
          [{ path: "app/main.tsx", source }],
          undefined,
          true,
        );
        const renderer = await bundleUiRenderer(compiled, "", { asyncContext });
        const installation = renderer.install();
        const sharedConfig = renderer.solid.sharedConfig as object;
        const accessor = Object.getOwnPropertyDescriptor(sharedConfig, "context")!;
        const swept = new Set<string>();
        Object.defineProperty(sharedConfig, "context", {
          ...accessor,
          get() {
            const context = accessor.get!.call(this) as
              | { readonly liveHoles?: { readonly sweeping?: boolean } }
              | undefined;
            if (context?.liveHoles?.sweeping === true)
              swept.add(Object.hasOwn(context, "_loadingScope") ? "boundary" : "other");
            return context;
          },
        });
        try {
          const records: unknown[] = [];
          const outcome = await installation.refreshFrame({
            url: `${ORIGIN}/`,
            target: { kind: "entry" },
            frameId: UI_NATIVE_FRAME_ROOT_ID_V1,
            version: 1,
            signal: new AbortController().signal,
            deadline: new AbortController().signal,
            emit: {
              async record(record) {
                records.push(record);
              },
            },
            read: async () => {
              throw new Error("no reads expected");
            },
          });
          return { outcome, records, swept: [...swept].sort() };
        } finally {
          Object.defineProperty(sharedConfig, "context", accessor);
        }
      });
    const native = await refresh("native");
    expect(native.outcome).toEqual({ kind: "complete" });
    expect(
      native.records.flatMap((record) =>
        Object.entries((record as { r?: Record<string, { value?: unknown }> }).r ?? {})
          .filter(([key]) => key.startsWith("hole:"))
          .map(([, hole]) => hole.value),
      ),
    ).toContain("two");
    // Solid's own swap reads the resting context; the hole's value resolves in the boundary's.
    expect(native.swept).toEqual(["boundary", "other"]);
    expect(await refresh("no-propagation")).toEqual(native);
  }, 180_000);

  test("a direct server read after a native await outside every Solid owner fails its section as an authored fault", async () => {
    const source = DEPENDENT(`export function Detail() {
  const both = createMemo(async () => { const a = await firstQuery("x"); return second(a.label); });
  return <p id="detail">{both().label}</p>;
}`);
    const native = await interleaved(source, "native");
    for (const [session, outcome] of [
      ["a", native.a],
      ["b", native.b],
    ] as const) {
      expect(outcome, session).toMatchObject({ kind: "complete", failedFragments: [] });
    }
    const { a, b, calls } = await interleaved(source, "no-propagation");
    for (const [session, outcome] of [
      ["a", a],
      ["b", b],
    ] as const) {
      expect(
        calls[session].map((call) => call.args),
        session,
      ).toEqual([["x"]]);
      expect(outcome, session).toMatchObject({
        kind: "complete",
        failedFragments: [
          {
            boundary: { declarationSlot: "app/main.tsx#App" },
            diagnostic: {
              code: "KST_SSR_RENDER_FAILED",
              fault: "user",
              repairId: "fix-ssr-render",
              params: { reason: "read-outside-render" },
            },
          },
        ],
      });
    }
  }, 180_000);

  test("a managed Router action invoked after a native await refuses KST_ACTION_DURING_RENDER; unscoped where nothing names the render", async () => {
    const source = `import { action } from "@solidjs/router";
import { createMemo, Errored } from "solid-js";
async function save(n: number, m: number) { "use server"; return n + m; }
const saveAction = action(save, "save");
export function Bad() { const value = createMemo(async () => { await Promise.resolve(); return saveAction(1, 2); });
  return <p>{String(value())}</p>; }
export default function App() { return <main><Errored fallback={() => <b>caught</b>}><Bad /></Errored></main>; }`;
    const refused = async (asyncContext: "native" | "no-propagation") => {
      const reads: UiRenderReadCallV1[] = [];
      const outcome = await renderAlone(source, asyncContext, async (call) => {
        reads.push(call);
        throw new Error("no reads");
      });
      expect(reads, asyncContext).toEqual([]);
      return outcome;
    };
    const referenceId = expect.stringMatching(/^sha256:/u);
    // Natively the request store still names the render after the await.
    expect(await refused("native")).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_ACTION_DURING_RENDER",
        fault: "user",
        repairId: "move-managed-operation-out-of-render",
        params: { referenceId },
      },
    });
    expect(await refused("no-propagation")).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_ACTION_DURING_RENDER",
        fault: "user",
        repairId: "move-managed-operation-out-of-render",
        params: { referenceId, reason: "unscoped" },
      },
    });
  }, 180_000);

  test("a read issued after a native await outside every Solid owner never reads another render", async () => {
    // Natively Solid's request store still names the render there.
    const native = await interleaved(AFTER_AWAIT, "native");
    for (const [session, outcome] of [
      ["a", native.a],
      ["b", native.b],
    ] as const) {
      expect(outcome, session).toMatchObject({ kind: "complete", failedFragments: [] });
      if (outcome.kind === "complete")
        expect(outcome.html).toContain(`>${session}-second(${session}-first)<`);
    }
    // Without propagation nothing names the render there: each render's second read is never
    // issued, and its section fails at its plan region (re-rendered by the browser) instead.
    // Here the Router refuses first: `getRequestEvent()` is undefined, so it finds no query cache.
    const { a, b, calls } = await interleaved(AFTER_AWAIT, "no-propagation");
    for (const [session, outcome] of [
      ["a", a],
      ["b", b],
    ] as const) {
      const other = session === "a" ? "b" : "a";
      expect(
        calls[session].map((call) => call.args),
        session,
      ).toEqual([["x"]]);
      expect(outcome, session).toMatchObject({
        kind: "complete",
        failedFragments: [
          {
            boundary: { declarationSlot: "app/main.tsx#App" },
            diagnostic: { code: "KST_SSR_RENDER_FAILED", fault: "user" },
          },
        ],
      });
      if (outcome.kind !== "complete") continue;
      expect(outcome.html).not.toContain("-second(");
      expect(outcome.html).not.toContain(`${other}-first`);
    }
  }, 180_000);
});

describe("render adapter managed optimism", () => {
  const REACTIVE_DATA = fileURLToPath(
    new URL("../../karst/src/exports/reactive-data/index.ts", import.meta.url),
  );
  const PAGE = (add: string) => `import { action, query, useAction } from "@solidjs/router";
import { Loading } from "solid-js";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
async function countItems(): Promise<number> { "use server"; return 1; }
async function addItem(): Promise<number> { "use server"; return 2; }
const total = withLiveRefresh(query(countItems, "total"));
export const add = ${add};
export function Counter() {
  const view = createOptimisticView(total, () => []);
  const run = useAction(add);
  return <section><p id="count">{String(view.value())}</p><p id="pending">{String(view.pending().length)}</p>
    <p id="mode">{view.mode}</p><button id="add" onClick={() => { void run(); }}>add</button></section>;
}
export default function App() { return <main><Loading fallback={<i>wait</i>}><Counter /></Loading></main>; }`;
  const LIST_PAGE = `import { action, query, useAction } from "@solidjs/router";
import { For, Loading } from "solid-js";
import { createOptimisticView, withLiveRefresh, withOptimism } from "karst/reactive-data";
async function listItems(): Promise<{ id: number; title: string }[]> { "use server"; return []; }
async function removeItem(id: number): Promise<number> { "use server"; return id; }
const items = withLiveRefresh(query(listItems, "items"));
export const remove = withOptimism(action(removeItem, "remove"), { updates: [
  { query: items, args: (_args) => [], predict: ([id]) => [{ op: "remove", key: id }] },
] });
export function List() {
  const view = createOptimisticView(items, () => [], { key: "id" });
  const run = useAction(remove);
  return <ul><For each={view.rows()}>{(row) => <li>{row.data.title}</li>}</For>
    <b id="n">{String(view.rows().length)}</b><button id="remove" onClick={() => { void run(1); }}>remove</button></ul>;
}
export default function App() { return <main><Loading fallback={<i>wait</i>}><List /></Loading></main>; }`;

  async function render(source: string, value: unknown = 1) {
    const compiled = await compileUiProject([{ path: "app/main.tsx", source }]);
    const modules = compiled.artifact.serverModules as Record<string, string>;
    const artifact = {
      ...compiled.artifact,
      serverModules: Object.fromEntries(
        Object.entries(modules).map(([key, source]) => [
          key,
          source.replaceAll('"karst/reactive-data"', JSON.stringify(REACTIVE_DATA)),
        ]),
      ),
    } as typeof compiled.artifact;
    const calls: UiRenderReadCallV1[] = [];
    const outcome = await renderBuffered(
      (await bundleUiRenderer({ artifact, plan: compiled.plan, input: compiled.input })).install(),
      {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async (call) => {
          calls.push(call);
          return querySnapshot(call, value, "binding-optimistic");
        },
      },
    );
    if (outcome.kind !== "complete")
      throw new Error(`render ${outcome.kind}: ${JSON.stringify(outcome)}`);
    return { markup: hydrationRecords(outcome.html).markup, calls };
  }

  test("an image with optimistic mappings renders the paired read through the managed view and predicts nothing", async () => {
    const managed = await render(
      PAGE(`withOptimism(action(addItem, "add"), { updates: [
  { query: total, args: (_args) => [], predict: (_args) => [{ op: "add", by: 1 }] },
] })`),
    );
    // The browser selects managed optimism for this image, so the server does: one owner tree.
    expect(managed.markup).toMatch(
      /<p id="count">1<\/p><p id="pending">0<\/p><p id="mode">managed<\/p>/u,
    );
    // One query read and nothing else: no action, no prediction.
    expect(managed.calls.map((call) => call.queryKey)).toEqual(["total[]"]);
    // Without mappings the browser keeps native optimism; so does the render.
    const native = await render(PAGE(`action(addItem, "add")`));
    expect(native.markup).toMatch(
      /<p id="count">1<\/p><p id="pending">0<\/p><p id="mode">native<\/p>/u,
    );
  }, 180_000);

  test("a managed list view renders the rows of its paired read, which lands after the view binds", async () => {
    const list = await render(LIST_PAGE, [
      { id: 1, title: "one" },
      { id: 2, title: "two" },
    ]);
    expect(list.markup).toMatch(/<li[^>]*>one<\/li><li[^>]*>two<\/li><!--\/--><b id="n">2<\/b>/u);
    expect(list.calls.map((call) => call.queryKey)).toEqual(["items[]"]);
  }, 180_000);
});

describe("render adapter programs specifier", () => {
  const PROGRAMS = fileURLToPath(
    new URL("../../karst/src/exports/programs/index.ts", import.meta.url),
  );
  const PAGE = `import { Program } from "karst/programs";
export default function App() { return <main><Program id="p1" fallback={<i id="wait">wait</i>} /></main>; }`;

  test("a Program mount renders its fallback on the server without a provider", async () => {
    const compiled = await compileUiProject([{ path: "app/main.tsx", source: PAGE }]);
    const modules = compiled.artifact.serverModules as Record<string, string>;
    const artifact = {
      ...compiled.artifact,
      serverModules: Object.fromEntries(
        Object.entries(modules).map(([key, source]) => [
          key,
          source.replaceAll('"karst/programs"', JSON.stringify(PROGRAMS)),
        ]),
      ),
    } as typeof compiled.artifact;
    const outcome = await renderBuffered(
      (await bundleUiRenderer({ artifact, plan: compiled.plan, input: compiled.input })).install(),
      {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async () => {
          throw new Error("no reads expected");
        },
      },
    );
    if (outcome.kind !== "complete")
      throw new Error(`render ${outcome.kind}: ${JSON.stringify(outcome)}`);
    expect(outcome.html).toMatch(/<i[^>]*>wait<\/i>/u);
  }, 180_000);
});

describe("render adapter generated Helm root", () => {
  // What the release's `node` export condition selects for `karst/helm`.
  const SERVER_ROOT = fileURLToPath(
    new URL("../../karst/src/exports/helm.server.ts", import.meta.url),
  );
  const withServerRoot = (compiled: Awaited<ReturnType<typeof compileUiProject>>) => {
    const modules = compiled.artifact.serverModules as Record<string, string>;
    expect(Object.values(modules).join("\n")).toContain('from "karst/helm"');
    return {
      plan: compiled.plan,
      input: compiled.input,
      artifact: {
        ...compiled.artifact,
        serverModules: Object.fromEntries(
          Object.entries(modules).map(([key, source]) => [
            key,
            source.replaceAll('"karst/helm"', JSON.stringify(SERVER_ROOT)),
          ]),
        ),
      } as typeof compiled.artifact,
    };
  };
  const COUNTER = `import { createSignal } from "solid-js";
export default function App() { const [count, setCount] = createSignal(1);
  return <main><button id="count" onClick={() => setCount(count() + 1)}>{count()}</button></main>; }`;

  test("renders the wrapped entry on the server without a document and leaves the panel to the browser", async () => {
    const compiled = await compileUiProject(
      [{ path: "app/main.tsx", source: COUNTER }],
      undefined,
      false,
      { helmRoot: true },
    );
    expect(compiled.plan.entry.server.declarationSlot).toBe("s3#host-helm-root");
    expect(compiled.plan.entry.client?.declarationSlot).toBe("s3#host-helm-root");
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
    const outcome = await renderBuffered(
      (await bundleUiRenderer(withServerRoot(compiled))).install(),
      {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async () => {
          throw new Error("no reads expected");
        },
      },
    );
    if (outcome.kind !== "complete")
      throw new Error(`render ${outcome.kind}: ${JSON.stringify(outcome)}`);
    expect(outcome.html).toMatch(/<main[^>]*><button[^>]*id="count"[^>]*>1<\/button><\/main>/u);
    expect(outcome.html).not.toContain("data-helm");
    expect(outcome.html).not.toContain("data-project-failure");
  }, 180_000);

  test("an island document renders the root on the server only; its browser projection has no root", async () => {
    const compiled = await compileUiProject(
      [
        {
          path: "app/main.tsx",
          source: `import { Editor } from "./editor";
export default function App() { return <main><p id="server">server</p><Editor /></main>; }`,
        },
        {
          path: "app/editor.tsx",
          source: COUNTER.replace("export default function App", "export function Editor"),
        },
      ],
      undefined,
      true,
      { helmRoot: true },
    );
    expect(compiled.plan.entry.server.declarationSlot).toBe("s3#host-helm-root");
    expect(compiled.plan.entry.client).toBeNull();
    const browser = new TextDecoder().decode(compiled.browser.cold.bytes);
    // The island runtime never boots the root; the projection re-exports the panel mount from the
    // stable Helm root instead, and the island runtime mounts the panel as its own root.
    expect(browser).not.toContain("host-helm-root");
    expect(browser).not.toContain("_$rootClientOnly");
    const ecosystem = compiled.browser.ecosystem;
    if (ecosystem === undefined) throw new Error("island projection omitted the ecosystem module");
    const helmUrl = libraryLinkRootUrls(ecosystem.bytes)?.get("karst/helm");
    expect(helmUrl).toBeDefined();
    expect(browser).toContain(
      `export { mountEmbeddedHelmPanel as _$karstHelmPanel } from ${JSON.stringify(helmUrl)};`,
    );
    expect(
      compiled.plan.modules.some(
        (module) => module.side === "client" && module.entryKey === `assets${ecosystem.url}`,
      ),
    ).toBe(true);
    // A document with no island ships the same mount beside its empty initializer.
    const serverOnly = await compileUiProject(
      [
        {
          path: "app/main.tsx",
          source: `export default function App() { return <main><p id="server">server</p></main>; }`,
        },
      ],
      undefined,
      true,
      { helmRoot: true },
    );
    expect(new TextDecoder().decode(serverOnly.browser.cold.bytes)).toContain(
      "as _$karstHelmPanel }",
    );
    // A whole-root document boots the root itself and carries no separate mount.
    const whole = await compileUiProject(
      [{ path: "app/main.tsx", source: COUNTER }],
      undefined,
      true,
      { helmRoot: true },
    );
    expect(whole.plan.entry.client?.declarationSlot).toBe("s3#host-helm-root");
    expect(new TextDecoder().decode(whole.browser.cold.bytes)).not.toContain("_$karstHelmPanel");
    const outcome = await renderBuffered(
      (await bundleUiRenderer(withServerRoot(compiled))).install(),
      {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async () => {
          throw new Error("no reads expected");
        },
      },
    );
    if (outcome.kind !== "complete")
      throw new Error(`render ${outcome.kind}: ${JSON.stringify(outcome)}`);
    expect(outcome.html).toContain('id="server"');
    expect(outcome.html).toMatch(/<button[^>]*id="count"[^>]*>1<\/button>/u);
    expect(outcome.html).not.toContain("data-helm");
  }, 180_000);

  test("an island importing a package still projects as an island document with the root on", async () => {
    const compiled = await compileUiProject(
      [
        {
          path: "app/main.tsx",
          source: `import { Where } from "./where";
export default function App() { return <main><p id="server">server</p><Where /></main>; }`,
        },
        {
          path: "app/where.tsx",
          source: `import { createSignal } from "solid-js";
import { useLocation } from "@solidjs/router";
export function Where() { const location = useLocation(); const [n, setN] = createSignal(0);
  return <button id="where" onClick={() => setN(n() + 1)}>{location.pathname + n()}</button>; }`,
        },
      ],
      undefined,
      true,
      { helmRoot: true },
    );
    expect(compiled.plan.entry.client).toBeNull();
    const browser = new TextDecoder().decode(compiled.browser.cold.bytes);
    expect(browser).toContain("export { mountEmbeddedHelmPanel as _$karstHelmPanel }");
    expect(browser).toContain("_$karstCreateUiRouter");
  }, 180_000);

  test("a project render failure takes the render's failure path as without the root", async () => {
    // Solid's server `Errored` would keep the error and complete an empty document.
    const SYNC = `export default function App(): never { throw new Error("project exploded"); }`;
    const ASYNC = `import { createMemo } from "solid-js";
export default function App() { const value = createMemo(async () => { await Promise.resolve(); throw new Error("shell failed"); });
  return <main><h1>Title</h1><p>{value()}</p></main>; }`;
    const render = async (source: string, helmRoot: boolean) => {
      const compiled = await compileUiProject(
        [{ path: "app/main.tsx", source }],
        undefined,
        false,
        { helmRoot },
      );
      const renderer = await bundleUiRenderer(helmRoot ? withServerRoot(compiled) : compiled);
      return renderBuffered(renderer.install(), {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async () => {
          throw new Error("no reads expected");
        },
      });
    };
    for (const source of [SYNC, ASYNC]) {
      const [wrapped, plain] = await Promise.all([render(source, true), render(source, false)]);
      expect(plain).toMatchObject({
        kind: "failed",
        eligible: true,
        diagnostic: { code: "KST_SSR_RENDER_FAILED" },
      });
      expect(wrapped).toEqual(plain);
    }
  }, 180_000);

  test("a Loading section failing before the shell decides the render as without the root", async () => {
    // Since Solid 2.0.5 a `Loading` failing before the shell escalates to the nearest enclosing
    // server `Errored`; the root's would contain it and fail the whole render. Shapes: the section
    // deeper in the entry; the root still waiting on the entry's own read when the section fails;
    // an entry whose whole content is the section.
    const FLAKY = `import { createMemo, Loading } from "solid-js";
export function Flaky() {
  const value = createMemo(async () => { await Promise.resolve(); throw new Error("server fragment failed"); });
  return <p id="flaky">{value()}</p>;
}
`;
    const SECTION = `<Loading fallback={<i id="wait">wait</i>}><Flaky /></Loading>`;
    const shapes = {
      nested: `${FLAKY}export default function App() {
  return <section><h1 id="label">Recovered render</h1>${SECTION}</section>; }`,
      "root still waiting": `${FLAKY}export default function App() {
  const slow = createMemo(async () => { await new Promise((r) => setTimeout(r, 50)); return "slow"; });
  return <section><h1 id="label">Recovered render {slow()}</h1>${SECTION}</section>; }`,
      "whole entry": `${FLAKY}export default function App() { return ${SECTION}; }`,
    };
    const render = async (source: string, helmRoot: boolean) => {
      const compiled = await compileUiProject(
        [{ path: "app/main.tsx", source }],
        undefined,
        false,
        { helmRoot },
      );
      const renderer = await bundleUiRenderer(helmRoot ? withServerRoot(compiled) : compiled);
      return renderBuffered(renderer.install(), {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async () => {
          throw new Error("no reads expected");
        },
      });
    };
    // The root's owners shift hydration ids; everything else about the outcome is the same.
    const decided = (outcome: BufferedUiRenderOutcome) =>
      outcome.kind === "complete"
        ? {
            kind: outcome.kind,
            failedFragments: outcome.failedFragments.map(({ boundary, diagnostic }) => ({
              boundary,
              diagnostic,
            })),
            handledErrors: outcome.handledErrors,
            label: outcome.html.includes('id="label"'),
          }
        : outcome;
    for (const [name, source] of Object.entries(shapes)) {
      const [wrapped, plain] = await Promise.all([render(source, true), render(source, false)]);
      expect(decided(plain), name).toMatchObject({
        kind: "complete",
        failedFragments: [{ diagnostic: { code: "KST_SSR_RENDER_FAILED" } }],
        handledErrors: [],
        label: name !== "whole entry",
      });
      expect(decided(wrapped), name).toEqual(decided(plain));
    }
  }, 180_000);

  test("a server-function error or authority refusal reaching the root decides the render as without the root; the route still matches", async () => {
    // An authored `Errored` decides an earlier error first: its report must not explain the
    // server-function error that later reaches the root.
    // A route component has no plan region, so its failed read escapes every boundary.
    const SOURCE = `import { createRouter, query } from "@solidjs/router";
import { createMemo, Errored } from "solid-js";
async function loadSecond(name: string) { "use server"; return "SECOND " + name; }
const second = query(loadSecond, "second");
export function Broken(): never { throw new Error("authored failure"); }
export function Home() { const value = createMemo(() => second("b"));
  return <main><h1>SHELL</h1><Errored fallback={() => <b>handled</b>}><Broken /></Errored><p>{value()}</p></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;
    const failing = (payload: unknown, status: number) =>
      envelope(payload, [["x-server-function-error", "true"]], status);
    const deadline = failing(
      { ok: false, code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user", message: "deadline" },
      504,
    );
    const refusal = failing(
      {
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        fault: "system",
        repair: { id: "report-system-fault", params: { reason: "query-snapshot-write" } },
      },
      500,
    );
    const render = async (helmRoot: boolean, answer: UiRenderReadResultV1, source = SOURCE) => {
      const compiled = await compileUiProject(
        [{ path: "app/main.tsx", source }],
        undefined,
        false,
        { helmRoot },
      );
      const renderer = await bundleUiRenderer(helmRoot ? withServerRoot(compiled) : compiled);
      return renderBuffered(renderer.install(), {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async () => answer,
      });
    };
    const [wrappedError, plainError] = await Promise.all([
      render(true, deadline),
      render(false, deadline),
    ]);
    expect(plainError).toMatchObject({
      kind: "failed",
      diagnostic: { code: "KST_SERVER_DEADLINE_EXCEEDED" },
    });
    expect(wrappedError).toEqual(plainError);
    const [wrappedRefusal, plainRefusal] = await Promise.all([
      render(true, refusal),
      render(false, refusal),
    ]);
    expect(plainRefusal).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_QUERY_HOST_AUTHORITY_FAILED" },
    });
    expect(wrappedRefusal).toEqual(plainRefusal);
  }, 180_000);

  test("the root routes the render with the entry it wraps: generated Router root, authored nested routes", async () => {
    // The server root names the entry reference it wraps; the renderer reads that entry's
    // `match` (and `routes`/`config`), never the root's.
    const cases: readonly (readonly [string, string, string, string])[] = [
      [
        "generated Router root",
        "APP",
        "/",
        `export default function App() { return <main><h1>APP</h1></main>; }`,
      ],
      [
        "nested routes",
        "<p",
        "/projects/7/tasks",
        `import { createRouter, useParams } from "@solidjs/router";
export function Shell(props: { children?: unknown }) { return <div data-shell="">{props.children}</div>; }
export function Project(props: { children?: unknown }) { const params = useParams(); return <section><h1>project {params.id}</h1>{props.children}</section>; }
export function Tasks() { return <p>tasks</p>; }
const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/projects/:id", component: Project,
  children: [{ path: "/tasks", component: Tasks }] }] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`,
      ],
    ];
    for (const [name, heading, path, source] of cases) {
      const render = async (helmRoot: boolean) => {
        const compiled = await compileUiProject(
          [{ path: "app/main.tsx", source }],
          undefined,
          false,
          { helmRoot },
        );
        const renderer = await bundleUiRenderer(helmRoot ? withServerRoot(compiled) : compiled);
        return renderBuffered(renderer.install(), {
          url: `${ORIGIN}${path}`,
          hydration: uiRenderHydrationOfPlanV1(compiled.plan),
          read: async () => {
            throw new Error("no reads expected");
          },
        });
      };
      const [wrapped, plain] = await Promise.all([render(true), render(false)]);
      if (wrapped.kind !== "complete" || plain.kind !== "complete")
        throw new Error(`${name}: render did not complete`);
      expect(plain.routeId, name).not.toBeNull();
      expect(wrapped.routeId, name).toBe(plain.routeId);
      expect(wrapped.html, name).toContain(heading);
      if (name === "nested routes")
        expect(wrapped.html).toMatch(
          /<div[^>]*data-shell><section[^>]*><h1>project <!--\$-->7<!--\/--><\/h1><!--\$--><p[^>]*>tasks<\/p>/u,
        );
    }
  }, 180_000);

  test("a routed plan whose rendered entry carries no Router refuses at install (KST_UI_PLAN_INVALID route-match)", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { defineRoutes } from "@solidjs/router";
export function Home() { return <main><h1>HOME</h1></main>; }
export const routes = defineRoutes([{ path: "/", component: Home }]);`,
      },
    ]);
    expect(compiled.plan.routeIds.length).toBeGreaterThan(0);
    // A plan whose server entry is a plain component: rendering it would complete unrouted.
    const unrouted = {
      ...compiled.plan,
      entry: { ...compiled.plan.entry, server: { declarationSlot: "app/main.tsx#Home" } },
    };
    const renderer = await bundleUiRenderer({
      artifact: compiled.artifact,
      plan: unrouted as typeof compiled.plan,
      input: compiled.input,
    });
    expect(() => renderer.install()).toThrow(
      "KST_UI_PLAN_INVALID: invalid UI plan reference at route-match",
    );
    // A server root that names no entry is refused the same way, at its entry.
    const rooted = await compileUiProject(
      [{ path: "app/main.tsx", source: COUNTER }],
      undefined,
      false,
      { helmRoot: true },
    );
    const modules = rooted.artifact.serverModules as Record<string, string>;
    const directory = await mkdtemp(join(tmpdir(), "karst-untagged-root-"));
    try {
      const standIn = join(directory, "helm.js");
      await writeFile(
        standIn,
        "export const createHelmRoot = (entry) => entry;\nexport function mountEmbeddedHelmPanel() {}\n",
      );
      const untagged = await bundleUiRenderer({
        plan: rooted.plan,
        input: rooted.input,
        artifact: {
          ...rooted.artifact,
          serverModules: Object.fromEntries(
            Object.entries(modules).map(([key, source]) => [
              key,
              source.replaceAll('"karst/helm"', JSON.stringify(standIn)),
            ]),
          ),
        } as typeof rooted.artifact,
      });
      expect(() => untagged.install()).toThrow(
        `KST_UI_PLAN_INVALID: invalid UI plan reference at entry:${rooted.plan.entry.server.declarationSlot}`,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 180_000);

  test("an entry Frame whose project throws is refused worker-failed as without the root", async () => {
    const SOURCES = [
      {
        path: "app/main.tsx",
        source: `import { Editor } from "./editor";
export default function App() {
  if ((globalThis as { __entryFrameThrows?: boolean }).__entryFrameThrows) throw new Error("frame exploded");
  return <main><Editor /></main>; }`,
      },
      {
        path: "app/editor.tsx",
        source: COUNTER.replace("export default function App", "export function Editor"),
      },
    ];
    const refresh = async (helmRoot: boolean) => {
      const compiled = await compileUiProject(SOURCES, undefined, true, { helmRoot });
      const installation = (
        await bundleUiRenderer(helmRoot ? withServerRoot(compiled) : compiled)
      ).install();
      const records: unknown[] = [];
      const outcome = await installation.refreshFrame({
        url: `${ORIGIN}/`,
        target: { kind: "entry" },
        frameId: UI_NATIVE_FRAME_ROOT_ID_V1,
        version: 1,
        signal: new AbortController().signal,
        deadline: new AbortController().signal,
        emit: {
          async record(record) {
            records.push(record);
          },
        },
        read: () => Promise.reject(new Error("no reads")),
      });
      return { outcome, records };
    };
    for (const helmRoot of [false, true]) {
      expect((await refresh(helmRoot)).outcome, `helmRoot ${helmRoot}`).toEqual({
        kind: "complete",
      });
    }
    (globalThis as { __entryFrameThrows?: boolean }).__entryFrameThrows = true;
    try {
      for (const helmRoot of [false, true]) {
        const { outcome, records } = await refresh(helmRoot);
        expect(outcome, `helmRoot ${helmRoot}`).toEqual({
          kind: "refused",
          reason: "worker-failed",
        });
        expect(
          records.some((record) => Object.hasOwn((record as { r?: object }).r ?? {}, ":complete")),
        ).toBe(false);
      }
    } finally {
      delete (globalThis as { __entryFrameThrows?: boolean }).__entryFrameThrows;
    }
  }, 180_000);
});

describe("render adapter structural coarsening", () => {
  const BRANCH_PAGE = (open: string, close: string) => `import { createMemo, Show } from "solid-js";
export function Picker() {
  const flag = createMemo(async () => { await new Promise((r) => setTimeout(r, 5)); return true; });
  return <section><Show when={flag()} fallback={<p id="no">no</p>}><p id="yes">yes</p></Show></section>;
}
export default function App() { return <main><h1>Title</h1>${open}<Picker />${close}</main>; }`;

  test("an async value selecting a branch coarsens to the enclosing occurrence and renders the authored branch", async () => {
    const compiled = await compileUiProject([
      { path: "app/main.tsx", source: BRANCH_PAGE("", "") },
    ]);
    const derived = compiled.plan.regions.filter((region) => region.kind === "derived");
    // One derived region at the occurrence of the component whose structure the async value selects.
    expect(derived).toHaveLength(1);
    expect(derived[0]!.occurrence.declarationSlot).toBe("app/main.tsx#App");
    const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    const control = await renderNativeControl(
      BRANCH_PAGE("<Loading>", "</Loading>"),
      `import { Loading } from "solid-js";`,
    );
    expect(outcome.kind).toBe("complete");
    if (outcome.kind !== "complete") return;
    // No speculation: the resolved branch only, byte-identical to the native boundary.
    expect(outcome.html).toContain("yes");
    expect(outcome.html).not.toContain(">no<");
    expect(outcome.html).toBe(control.html);
  }, 180_000);
});

describe("render adapter plan-derived lowering", () => {
  test("client-only sites lower to native clientOnly and their browser-only module scope never runs", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/browser.tsx",
        source: `const width = (globalThis as any).__s3BrowserInit = window.innerWidth;
export function Browser() { return <p id="browser">{width} {document.title}</p>; }`,
      },
      {
        path: "app/main.tsx",
        source: `import { Browser } from "./browser";
export default function App() { return <main><h1>Server</h1><Browser /></main>; }`,
      },
    ]);
    expect(compiled.plan.sites.some((site) => site.initial === "client-only")).toBe(true);
    const renderer = await bundleUiRenderer(compiled);
    const outcome = await renderBuffered(renderer.install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(outcome).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    if (outcome.kind !== "complete") return;
    expect(outcome.html).toContain("Server");
    expect(outcome.html).not.toContain('id="browser"');
    expect((globalThis as { __s3BrowserInit?: unknown }).__s3BrowserInit).toBeUndefined();
  }, 180_000);

  test("browser-only module init beside another component in the same module never runs on the server", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/mixed.tsx",
        source: `const width = (globalThis as any).__s3MixedInit = window.innerWidth;
export function Plain() { return <p id="plain">plain</p>; }
export function Wide() { return <p id="wide">{width}</p>; }`,
      },
      {
        path: "app/main.tsx",
        source: `import { Plain } from "./mixed";
export default function App() { return <main><h1>Server</h1><Plain /></main>; }`,
      },
    ]);
    // Module scope is its own lazily evaluated definition; placement coarsens the whole module.
    expect(uiRenderHydrationOfPlanV1(compiled.plan).clientOnlySlots).toContain(
      "app/mixed.tsx#Plain",
    );
    const renderer = await bundleUiRenderer(compiled);
    const outcome = await renderBuffered(renderer.install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(outcome).toMatchObject({ kind: "complete", failedFragments: [], handledErrors: [] });
    expect(outcome.kind === "complete" && outcome.html).toContain("<h1>Server</h1>");
    expect(outcome.kind === "complete" && outcome.html).not.toContain("plain");
    expect((globalThis as { __s3MixedInit?: unknown }).__s3MixedInit).toBeUndefined();
  }, 180_000);
});

const PARITY_PAGE = (
  open: string,
  close: string,
) => `import { createContext, useContext, createMemo, Loading, Errored, onCleanup } from "solid-js";
const Theme = createContext("none");
function count(name: string) { onCleanup(() => { const counters = (globalThis as { __s3Cleanup: Record<string, number> }).__s3Cleanup; counters[name] = (counters[name] || 0) + 1; }); }
export function Label(props: { text: string }) { count("label"); const theme = useContext(Theme);
  return <span title={theme}>{props.text}</span>; }
export function Slow() { count("slow"); const value = createMemo(async () => { await Promise.resolve(); return "slow value"; });
  return <p>{value()}</p>; }
export function Derived() { count("derived"); const value = createMemo(async () => { await new Promise((r) => setTimeout(r, 5)); return "derived value"; });
  return <p>{value()}</p>; }
export function Broken() { throw new Error("authored"); }
export function Failing() { const value = createMemo(async () => { await Promise.resolve(); throw new Error("fragment"); });
  return <p>{value()}</p>; }
export default function App() { return <Theme value="dark"><main>
  ${open}<Label text="shared" />${close}
  <Loading fallback={<i>wait</i>}><Slow /></Loading>
  <Errored fallback={() => <b>caught</b>}><Broken /></Errored>
  ${open}<Derived />${close}
  ${open}<Failing />${close}
</main></Theme>; }`;

describe("render adapter parity with native-source controls", () => {
  test("shared context, authored errors, the derived boundary and owner disposal match plain Solid", async () => {
    const compiled = await compileUiProject([
      { path: "app/main.tsx", source: PARITY_PAGE("", "") },
    ]);
    const derived = compiled.plan.regions.filter((region) => region.kind === "derived");
    // Plan-derived regions: the context consumer and the two unbounded async components.
    expect(derived).toHaveLength(3);
    const counters: Record<string, number> = {};
    (globalThis as { __s3Cleanup?: Record<string, number> }).__s3Cleanup = counters;
    const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: () => Promise.reject(new Error("no reads")),
    });
    const karstCleanups = { ...counters };
    for (const key of Object.keys(counters)) delete counters[key];
    // The control spells each plan-derived region as the native Loading the adapter inserts.
    const control = await renderNativeControl(PARITY_PAGE("<Loading>", "</Loading>"));
    expect(outcome.kind).toBe("complete");
    if (outcome.kind !== "complete") return;
    expect(outcome.html).toBe(control.html);
    expect(outcome.html).toContain('title="dark"');
    expect(outcome.html).toContain("derived value");
    expect(outcome.handledErrors).toHaveLength(
      control.errors.filter((row) => row === "fallback").length,
    );
    // The authored error without an authored boundary fails only its derived fragment.
    expect(outcome.failedFragments).toHaveLength(
      control.errors.filter((row) => row === "client").length,
    );
    expect(outcome.failedFragments).toHaveLength(1);
    expect(karstCleanups).toEqual(counters);
    expect(karstCleanups.label).toBe(1);
  }, 180_000);
});

describe("S3B progressive release through the render sink", () => {
  /** A promise the test settles. */
  const gate = <T>() => {
    let open!: (value: T) => void;
    const promise = new Promise<T>((resolve) => {
      open = resolve;
    });
    return { promise, open };
  };
  /** Resolves once `test` holds, polled; the render runs on real timers. */
  const until = async (test: () => boolean): Promise<void> => {
    for (let waited = 0; !test(); waited += 5) {
      if (waited > 10_000) throw new Error("condition never held");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const GATED_PAGE = (withLate: string) => `import { query } from "@solidjs/router";
import { Loading, createMemo, onCleanup } from "solid-js";
async function loadFirst(name: string) { "use server"; return "FIRST " + name; }
async function loadSecond(name: string) { "use server"; return "SECOND " + name; }
async function touch(n: number) { "use server"; return n + 1; }
const first = query(loadFirst, "first");
const second = query(loadSecond, "second");
export function First() {
  onCleanup(() => { (globalThis as { __s3bCleaned?: string[] }).__s3bCleaned?.push("first"); });
  const value = createMemo(() => first("a")); return <p id="first">{value()}</p>;
}
export function Second() { const value = createMemo(${withLate}); return <p id="second">{value()}</p>; }
export default function App() { return <main><h1 id="title">SHELL</h1><First /><Second /></main>; }`;

  test("controlled promises, no authored Loading: the shell leaves at once and the second section's bytes precede the first's", async () => {
    const compiled = await compileUiProject([
      { path: "app/main.tsx", source: GATED_PAGE(`() => second("b")`) },
    ]);
    const firstGate = gate<void>();
    const secondGate = gate<void>();
    const writes: { part: "shell" | "chunk"; html: string }[] = [];
    let settled = false;
    const rendering = renderBuffered(
      (await bundleUiRenderer(compiled)).install(),
      {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async (call) => {
          const first = call.queryKey!.startsWith("first");
          await (first ? firstGate : secondGate).promise;
          return querySnapshot(
            call,
            first ? "FIRST a" : "SECOND b",
            first ? "binding-first" : "binding-second",
          );
        },
      },
      writes,
    ).then((outcome) => {
      settled = true;
      return outcome;
    });
    await until(() => writes.length > 0);
    // The plan-derived regions (no authored Loading) stream: the shell holds only their fallbacks.
    expect(
      compiled.plan.regions.filter((region) => region.kind === "derived").length,
    ).toBeGreaterThanOrEqual(2);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.part).toBe("shell");
    expect(writes[0]!.html).toContain("SHELL");
    expect(writes[0]!.html).not.toContain("FIRST a");
    expect(writes[0]!.html).not.toContain("SECOND b");

    secondGate.open();
    await until(() => writes.some((write) => write.html.includes("SECOND b")));
    expect(writes.some((write) => write.html.includes("FIRST a"))).toBe(false);
    expect(settled).toBe(false);
    firstGate.open();
    const outcome = await rendering;
    expect(outcome).toMatchObject({ kind: "complete", failedFragments: [] });
    const at = (text: string) => writes.findIndex((write) => write.html.includes(text));
    expect(at("SHELL")).toBe(0);
    expect(at("SECOND b")).toBeGreaterThan(0);
    expect(at("FIRST a")).toBeGreaterThan(at("SECOND b"));
    expect(writes.slice(1).every((write) => write.part === "chunk")).toBe(true);
  }, 180_000);

  test("a refusal in a delayed section stops the render at once; nothing after the stop point is written and owners are disposed", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: GATED_PAGE(`async () => touch(Number((await second("b")).length))`),
      },
    ]);
    const cleaned: string[] = [];
    (globalThis as { __s3bCleaned?: string[] }).__s3bCleaned = cleaned;
    const firstGate = gate<void>();
    const writes: { part: "shell" | "chunk"; html: string }[] = [];
    const reads: string[] = [];
    const rendering = renderBuffered(
      (await bundleUiRenderer(compiled)).install(),
      {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async (call) => {
          reads.push(call.queryKey ?? "touch");
          if (call.queryKey?.startsWith("first") === true) {
            await firstGate.promise;
            return querySnapshot(call, "FIRST a", "binding-first");
          }
          if (call.queryKey?.startsWith("second") === true) {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return querySnapshot(call, "SECOND b", "binding-second");
          }
          return envelope(
            {
              ok: false,
              code: "KST_ACTION_DURING_RENDER",
              fault: "user",
              message: "Managed operation invoked during UI rendering",
              repair: {
                id: "move-managed-operation-out-of-render",
                params: { referenceId: call.serverReferenceId },
              },
            },
            [["x-server-function-error", "true"]],
            403,
          );
        },
      },
      writes,
    );
    const outcome = await rendering;
    expect(reads).toContain("touch");
    expect(outcome).toMatchObject({
      kind: "refused-after-shell",
      diagnostic: {
        code: "KST_ACTION_DURING_RENDER",
        fault: "user",
        repairId: "move-managed-operation-out-of-render",
      },
    });
    const stoppedAt = writes.length;
    expect(writes[0]!.part).toBe("shell");
    // The held first section's owner was disposed by the stop, not left running.
    expect(cleaned).toEqual(["first"]);
    // Its read settling later writes nothing.
    firstGate.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(writes).toHaveLength(stoppedAt);
    expect(writes.some((write) => write.html.includes("FIRST a"))).toBe(false);
    expect(writes.some((write) => /<p[^>]*\bid="second"/u.test(write.html))).toBe(false);
  }, 180_000);

  test("a system fault in a delayed section fails that section at its plan region; only authority refuses after the shell", async () => {
    const compiled = await compileUiProject([
      { path: "app/main.tsx", source: GATED_PAGE(`() => second("b")`) },
    ]);
    const installation = (await bundleUiRenderer(compiled)).install();
    const derived = regionOccurrence(compiled, "derived");
    const failing = (payload: unknown, status: number) =>
      envelope(payload, [["x-server-function-error", "true"]], status);
    const render = async (answer: UiRenderReadResultV1, into = { compiled, installation }) => {
      const writes: { part: "shell" | "chunk"; html: string }[] = [];
      const outcome = await renderBuffered(
        into.installation,
        {
          url: `${ORIGIN}/`,
          hydration: uiRenderHydrationOfPlanV1(into.compiled.plan),
          read: async (call) => {
            if (call.queryKey!.startsWith("first"))
              return querySnapshot(call, "FIRST a", "binding-first");
            // The second section's read answers only after the shell has left.
            await until(() => writes.length > 0);
            return answer;
          },
        },
        writes,
      );
      expect(writes[0]!.part).toBe("shell");
      return outcome;
    };
    const systemFaults: readonly (readonly [string, UiRenderReadResultV1, object])[] = [
      // The installed proof's server-function handler deadline, in the host's shape (a user fault).
      [
        "handler deadline",
        failing(
          { ok: false, code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user", message: "deadline" },
          504,
        ),
        { code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user", repairId: "report-system-fault" },
      ],
      // A capability the server function reached outside its request scope: a fault in its own
      // code, which the browser's re-read meets again, so its section fails.
      [
        "capability outside the request scope",
        failing(
          {
            ok: false,
            code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
            fault: "user",
            message: "capability is unavailable outside an active module request",
          },
          400,
        ),
        { code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST", fault: "user" },
      ],
      [
        "missing read authority",
        failing(
          {
            ok: false,
            code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
            fault: "system",
            repair: { id: "retry-after", params: { phase: "pre-accept" } },
          },
          500,
        ),
        { code: "KST_SERVER_TRANSPORT_UNAVAILABLE", repairId: "retry-after" },
      ],
      [
        "query identity fault",
        failing(
          {
            ok: false,
            code: "KST_QUERY_HOST_AUTHORITY_FAILED",
            fault: "system",
            repair: { id: "report-system-fault", params: { reason: "query-snapshot-unavailable" } },
          },
          500,
        ),
        {
          code: "KST_QUERY_HOST_AUTHORITY_FAILED",
          params: { reason: "query-snapshot-unavailable" },
        },
      ],
      [
        "uncoded error envelope",
        failing({ message: "boom" }, 500),
        { code: "KST_SSR_SERVER_READ_FAILED", params: { reason: "read-response-malformed" } },
      ],
      [
        "missing query envelope",
        envelope("unwrapped value"),
        {
          code: "KST_QUERY_CAPABILITY_INVALID",
          params: { reason: "native-query-envelope-missing" },
        },
      ],
      [
        "invalid query metadata",
        envelope({ value: "value", karstQuery: {} }, [["x-karst-query-envelope", "3"]]),
        {
          code: "KST_QUERY_CAPABILITY_INVALID",
          params: { reason: "native-query-metadata-invalid" },
        },
      ],
    ];
    for (const [name, answer, diagnostic] of systemFaults) {
      const outcome = await render(answer);
      expect(outcome, name).toMatchObject({
        kind: "complete",
        handledErrors: [],
        failedFragments: [{ diagnostic: expect.objectContaining(diagnostic) }],
      });
      if (outcome.kind !== "complete") continue;
      expect(derived, name).toContainEqual(outcome.failedFragments[0]!.boundary);
      // The sibling section completed; the failed one carries Solid's failed-fragment marker.
      expect(outcome.html, name).toContain("FIRST a");
      expect(outcome.html, name).toContain(`${outcome.failedFragments[0]!.hydrationId}_fr`);
    }
    // A write inside the read-only snapshot is an authority refusal: it still refuses.
    expect(
      await render(
        failing(
          {
            ok: false,
            code: "KST_QUERY_HOST_AUTHORITY_FAILED",
            fault: "system",
            repair: { id: "report-system-fault", params: { reason: "query-snapshot-write" } },
          },
          500,
        ),
      ),
    ).toMatchObject({
      kind: "refused-after-shell",
      diagnostic: {
        code: "KST_QUERY_HOST_AUTHORITY_FAILED",
        params: { reason: "query-snapshot-write" },
      },
    });
    // An authored error owner inside the section catches the fault: its fallback streams and the
    // fault is reported as handled, not as a failed fragment and not as a refusal.
    const ownedPage = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { query } from "@solidjs/router";
import { Errored, Loading, createMemo } from "solid-js";
async function loadFirst(name: string) { "use server"; return "FIRST " + name; }
async function loadSecond(name: string) { "use server"; return "SECOND " + name; }
const first = query(loadFirst, "first");
const second = query(loadSecond, "second");
export function First() { const value = createMemo(() => first("a")); return <p id="first">{value()}</p>; }
export function Second() { const value = createMemo(() => second("b")); return <p id="second">{value()}</p>; }
export default function App() { return <main><h1 id="title">SHELL</h1><First />
  <Loading fallback={<i>wait</i>}><Errored fallback={() => <b id="owned">OWNED</b>}><Second /></Errored></Loading></main>; }`,
      },
    ]);
    const owned = await render(
      failing(
        { ok: false, code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user", message: "deadline" },
        504,
      ),
      { compiled: ownedPage, installation: (await bundleUiRenderer(ownedPage)).install() },
    );
    // Solid reports the thrown error once, before the Errored meets it; its error owner is kept.
    expect(owned).toMatchObject({
      kind: "complete",
      failedFragments: [],
      handledErrors: [
        {
          boundary: regionOccurrence(ownedPage, "Errored")[0],
          diagnostic: { code: "KST_SERVER_DEADLINE_EXCEEDED" },
        },
      ],
    });
    if (owned.kind === "complete") expect(owned.html).toContain("OWNED");
  }, 180_000);

  test("a refusing host answer that only Solid's thrown report carries stops before its section writes a byte", async () => {
    const compiled = await compileUiProject([
      { path: "app/main.tsx", source: GATED_PAGE(`() => second("b")`) },
    ]);
    const writes: { part: "shell" | "chunk"; html: string }[] = [];
    const outcome = await renderBuffered(
      (await bundleUiRenderer(compiled)).install(),
      {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async (call) => {
          if (call.queryKey!.startsWith("first"))
            return querySnapshot(call, "FIRST a", "binding-first");
          await until(() => writes.length > 0);
          // The host's shape for a refused managed-query capability: a user-fault error envelope.
          return envelope(
            { ok: false, code: "KST_QUERY_CAPABILITY_INVALID", fault: "user", message: "refused" },
            [["x-server-function-error", "true"]],
            400,
          );
        },
      },
      writes,
    );
    expect(outcome).toMatchObject({
      kind: "refused-after-shell",
      diagnostic: { code: "KST_QUERY_CAPABILITY_INVALID" },
    });
    // No native record for the refused or remaining sections: no template, `_fr` settlement or swap.
    const pending = [...writes[0]!.html.matchAll(/<template id="pl-([^"]+)">/gu)].map(
      (match) => match[1]!,
    );
    expect(pending.length).toBeGreaterThan(0);
    const later = writes
      .slice(1)
      .map((write) => write.html)
      .join("");
    for (const id of pending) {
      expect(later).not.toContain(`<template id="${id}">`);
      expect(later).not.toContain(`$df("${id}")`);
    }
    expect(later).not.toContain("Internal Server Error");
  }, 180_000);

  test("every section failed by one shared read is its own failed fragment", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
async function loadSecond(name: string) { "use server"; return "SECOND " + name; }
const second = query(loadSecond, "second");
export function Second() { const value = createMemo(() => second("b")); return <p id="second">{value()}</p>; }
export function Again() { const value = createMemo(() => second("b")); return <p id="again">{value()}</p>; }
export default function App() { return <main><h1 id="title">SHELL</h1>
  <Loading fallback={<i>one</i>}><Second /></Loading><Loading fallback={<i>two</i>}><Again /></Loading></main>; }`,
      },
    ]);
    const writes: { part: "shell" | "chunk"; html: string }[] = [];
    const reads: UiRenderReadCallV1[] = [];
    const outcome = await renderBuffered(
      (await bundleUiRenderer(compiled)).install(),
      {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async (call) => {
          reads.push(call);
          await until(() => writes.length > 0);
          return envelope(
            { ok: false, code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user", message: "deadline" },
            [["x-server-function-error", "true"]],
            504,
          );
        },
      },
      writes,
    );
    // One server read; its error fails both sections.
    expect(reads).toHaveLength(1);
    expect(outcome.kind).toBe("complete");
    if (outcome.kind !== "complete") return;
    const loading = regionOccurrence(compiled, "Loading");
    expect(loading).toHaveLength(2);
    expect(outcome.failedFragments).toHaveLength(2);
    expect(new Set(outcome.failedFragments.map((row) => row.hydrationId)).size).toBe(2);
    expect(outcome.failedFragments.map((row) => row.boundary)).toEqual(
      expect.arrayContaining(loading),
    );
    for (const fragment of outcome.failedFragments) {
      expect(fragment.diagnostic).toMatchObject({
        code: "KST_SERVER_DEADLINE_EXCEEDED",
        fault: "user",
      });
      expect(outcome.html).toContain(`<template id="${fragment.hydrationId}" e>`);
    }
    expect(outcome.handledErrors).toEqual([]);
  }, 180_000);

  test("a system fault on a direct read after the shell is reported where it landed, also when authored code catches it", async () => {
    const PAGE = (body: string) => `import { Loading, createMemo } from "solid-js";
async function touch(n: number) { "use server"; return n + 1; }
export function Direct() { const value = createMemo(async () => ${body}); return <p id="direct">{String(value())}</p>; }
export default function App() { return <main><h1 id="title">SHELL</h1><Loading fallback={<i>wait</i>}><Direct /></Loading></main>; }`;
    const render = async (body: string) => {
      const compiled = await compileUiProject([{ path: "app/main.tsx", source: PAGE(body) }]);
      const writes: { part: "shell" | "chunk"; html: string }[] = [];
      const outcome = await renderBuffered(
        (await bundleUiRenderer(compiled)).install(),
        {
          url: `${ORIGIN}/`,
          hydration: uiRenderHydrationOfPlanV1(compiled.plan),
          read: async () => {
            await until(() => writes.length > 0);
            return envelope(
              {
                ok: false,
                code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
                fault: "system",
                repair: { id: "retry-after", params: { phase: "pre-accept" } },
              },
              [["x-server-function-error", "true"]],
              500,
            );
          },
        },
        writes,
      );
      expect(writes[0]!.part).toBe("shell");
      return { compiled, outcome };
    };
    const diagnostic = {
      code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
      fault: "system",
      repairId: "retry-after",
      params: { phase: "pre-accept" },
    };
    // Uncaught, it fails its section once: Solid's boundary report and the recorded read are one row.
    const failed = await render(`touch(1)`);
    expect(failed.outcome).toMatchObject({
      kind: "complete",
      handledErrors: [],
      failedFragments: [{ boundary: regionOccurrence(failed.compiled, "Loading")[0], diagnostic }],
    });
    expect(failed.outcome.kind === "complete" && failed.outcome.failedFragments).toHaveLength(1);
    // Caught by authored code, the section completes and the fault is reported as handled.
    const caught = await render(`{ try { return await touch(1); } catch { return -1; } }`);
    expect(caught.outcome).toEqual(
      expect.objectContaining({
        kind: "complete",
        failedFragments: [],
        handledErrors: [{ boundary: null, diagnostic }],
      }),
    );
    expect(caught.outcome.kind === "complete" && caught.outcome.html).toContain(">-1<");
  }, 180_000);

  test.each(["authority refusal", "unplanned failure"] as const)(
    "R14: an earlier failed section remains observed after a later %s",
    async (later) => {
      const page = GATED_PAGE(`() => second("b")`);
      const source =
        later === "authority refusal"
          ? page
          : `import { query } from "@solidjs/router";
import { Loading, createMemo } from "solid-js";
async function loadFirst(name: string) { "use server"; return name; }
const first = query(loadFirst, "first");
export function First() { const value = createMemo(() => first("a")); return <p>{value()}</p>; }
function unplanned() {
  const props = { fallback: "unplanned wait" };
  Object.defineProperty(props, "children", { get: () => {
    const value = createMemo(async () => {
      await (globalThis as { __s3bLateFailure: Promise<void> }).__s3bLateFailure;
      throw new Error("unplanned failure");
    });
    return value();
  } });
  return Loading(props as never);
}
export default function App() { return <main><h1>SHELL</h1><First />{unplanned()}</main>; }`;
      const compiled = await compileUiProject([{ path: "app/main.tsx", source }]);
      const renderer = await bundleUiRenderer(compiled);
      const installation = renderer.install();
      const firstFailed = gate<void>();
      const realm = globalThis as { __s3bLateFailure?: Promise<void> };
      realm.__s3bLateFailure = firstFailed.promise;
      // Observe native fragment completion, before allowing the second read to answer. A failed
      // fragment's bytes may stay buffered while another section is pending.
      const shared = renderer.solid.sharedConfig;
      const accessor = Object.getOwnPropertyDescriptor(shared, "context")!;
      const tracked = new WeakSet<object>();
      Object.defineProperty(shared, "context", {
        ...accessor,
        get() {
          const context = accessor.get!.call(this) as
            | {
                registerFragment?: (
                  key: string,
                  options?: unknown,
                ) => (value: unknown, error: unknown) => unknown;
              }
            | undefined;
          if (
            context !== undefined &&
            typeof context.registerFragment === "function" &&
            !tracked.has(context)
          ) {
            tracked.add(context);
            const register = context.registerFragment;
            context.registerFragment = function (key, options) {
              const done = register.call(this, key, options);
              return (value, error) => {
                const result = done(value, error);
                if (error) firstFailed.open();
                return result;
              };
            };
          }
          return context;
        },
      });
      const writes: { part: "shell" | "chunk"; html: string }[] = [];
      const outcome = await renderBuffered(
        installation,
        {
          url: `${ORIGIN}/`,
          hydration: uiRenderHydrationOfPlanV1(compiled.plan),
          read: async (call) => {
            await until(() => writes.length > 0);
            const first = call.queryKey?.startsWith("first") === true;
            if (!first) await firstFailed.promise;
            const refusal = !first && later === "authority refusal";
            return envelope(
              {
                code: refusal ? "KST_ACTION_DURING_RENDER" : "KST_SERVER_DEADLINE_EXCEEDED",
                fault: "user",
                repair: {
                  id: refusal ? "move-managed-operation-out-of-render" : "report-system-fault",
                  params: {},
                },
              },
              [["x-server-function-error", "true"]],
              refusal ? 403 : 504,
            );
          },
        },
        writes,
      ).finally(() => {
        delete realm.__s3bLateFailure;
      });
      expect(outcome).toMatchObject({
        kind: "refused-after-shell",
        diagnostic: {
          code: later === "authority refusal" ? "KST_ACTION_DURING_RENDER" : "KST_UI_PLAN_INVALID",
        },
        failedFragments: [{ diagnostic: { code: "KST_SERVER_DEADLINE_EXCEEDED" } }],
        handledErrors: [],
      });
      if (outcome.kind !== "refused-after-shell") return;
      expect(outcome.failedFragments).toHaveLength(1);
      expect(regionOccurrence(compiled, "derived")).toContainEqual(
        outcome.failedFragments[0]!.boundary,
      );
    },
    180_000,
  );

  test("a thrown read still waiting in finally at the deadline is failed, not handled or also pending", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { Loading, createMemo } from "solid-js";
async function touch(n: number) { "use server"; return n + 1; }
export function Direct() {
  const value = createMemo(async () => {
    try { return await touch(1); }
    finally {
      const held = (globalThis as { __s3bFinally: { started(): void; promise: Promise<void> } }).__s3bFinally;
      held.started(); await held.promise;
    }
  });
  return <p>{String(value())}</p>;
}
export default function App() { return <main><h1>SHELL</h1><Loading fallback={<i>wait</i>}><Direct /></Loading></main>; }`,
      },
    ]);
    const held = gate<void>();
    const entered = gate<void>();
    const realm = globalThis as { __s3bFinally?: { started(): void; promise: Promise<void> } };
    realm.__s3bFinally = { started: () => entered.open(), promise: held.promise };
    const deadline = new AbortController();
    const writes: { part: "shell" | "chunk"; html: string }[] = [];
    try {
      const rendering = renderBuffered(
        (await bundleUiRenderer(compiled)).install(),
        {
          url: `${ORIGIN}/`,
          hydration: uiRenderHydrationOfPlanV1(compiled.plan),
          deadline: deadline.signal,
          read: async () => {
            await until(() => writes.length > 0);
            return envelope(
              { code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user" },
              [["x-server-function-error", "true"]],
              504,
            );
          },
        },
        writes,
      );
      await entered.promise;
      deadline.abort();
      const outcome = await rendering;
      expect(outcome).toMatchObject({
        kind: "deadline",
        pendingFragments: [],
        handledErrors: [],
        failedFragments: [
          {
            boundary: regionOccurrence(compiled, "Loading")[0],
            diagnostic: { code: "KST_SERVER_DEADLINE_EXCEEDED" },
          },
        ],
      });
      if (outcome.kind !== "deadline") return;
      expect(outcome.failedFragments).toHaveLength(1);
      expect(writes[0]!.html).toContain(`pl-${outcome.failedFragments[0]!.hydrationId}`);
    } finally {
      held.open();
      delete realm.__s3bFinally;
    }
  }, 180_000);

  test("a deadline after the shell abandons the render and lists each pending section at its plan region", async () => {
    const compiled = await compileUiProject([
      { path: "app/main.tsx", source: GATED_PAGE(`() => second("b")`) },
    ]);
    const cleaned: string[] = [];
    (globalThis as { __s3bCleaned?: string[] }).__s3bCleaned = cleaned;
    const firstGate = gate<void>();
    const deadline = new AbortController();
    const writes: { part: "shell" | "chunk"; html: string }[] = [];
    const rendering = renderBuffered(
      (await bundleUiRenderer(compiled)).install(),
      {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        deadline: deadline.signal,
        read: async (call) => {
          if (call.queryKey!.startsWith("first")) await firstGate.promise;
          return querySnapshot(
            call,
            call.queryKey!.startsWith("first") ? "FIRST a" : "SECOND b",
            "binding",
          );
        },
      },
      writes,
    );
    await until(() => writes.some((write) => write.html.includes("SECOND b")));
    deadline.abort();
    const outcome = await rendering;
    expect(outcome.kind).toBe("deadline");
    if (outcome.kind !== "deadline") return;
    const derived = regionOccurrence(compiled, "derived");
    expect(outcome.pendingFragments).toHaveLength(1);
    const [pending] = outcome.pendingFragments;
    expect(derived).toContainEqual(pending!.boundary);
    // The id is the Solid boundary id the shell's placeholder carries (the browser fails it).
    expect(writes[0]!.html).toContain(`pl-${pending!.hydrationId}`);
    expect(outcome.failedFragments).toEqual([]);
    expect(cleaned).toEqual(["first"]);
    const count = writes.length;
    firstGate.open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(writes).toHaveLength(count);
  }, 180_000);

  // The browser fails every unsettled section at a deadline terminal, so each must be on the
  // witness; one outside every plan region cannot be, as for a failed fragment there.
  test("a deadline with a section pending outside every recoverable region fails the render after the shell", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { Loading, createMemo } from "solid-js";
function unplanned() {
  const props = { fallback: "wait" };
  Object.defineProperty(props, "children", { get: () => {
    const value = createMemo(async () => (globalThis as { __s3bUnplanned?: Promise<string> }).__s3bUnplanned);
    return value();
  } });
  return Loading(props as never);
}
export default function App() { return <main><h1 id="title">SHELL</h1>{unplanned()}</main>; }`,
      },
    ]);
    expect(
      compiled.plan.regions.filter(
        (region) => region.kind === "derived" || region.kind === "Loading",
      ),
    ).toEqual([]);
    const pendingGate = gate<void>();
    (globalThis as { __s3bUnplanned?: Promise<string> }).__s3bUnplanned = pendingGate.promise.then(
      () => "late",
    );
    const deadline = new AbortController();
    const writes: { part: "shell" | "chunk"; html: string }[] = [];
    try {
      const rendering = renderBuffered(
        (await bundleUiRenderer(compiled)).install(),
        {
          url: `${ORIGIN}/`,
          hydration: uiRenderHydrationOfPlanV1(compiled.plan),
          deadline: deadline.signal,
          read: async () => {
            throw new Error("no reads");
          },
        },
        writes,
      );
      await until(() => writes.length > 0);
      expect(writes[0]!.html).toContain("SHELL");
      deadline.abort();
      const outcome = await rendering;
      expect(outcome).toMatchObject({
        kind: "refused-after-shell",
        boundary: null,
        diagnostic: {
          code: "KST_UI_PLAN_INVALID",
          fault: "system",
          params: expect.objectContaining({ field: "failed-fragment-boundary" }),
        },
      });
    } finally {
      pendingGate.open();
      delete (globalThis as { __s3bUnplanned?: Promise<string> }).__s3bUnplanned;
    }
  }, 180_000);

  test("a sink that refuses a later write ends the render incomplete; a refused shell fails it before any byte", async () => {
    const compiled = await compileUiProject([
      { path: "app/main.tsx", source: GATED_PAGE(`() => second("b")`) },
    ]);
    const installation = (await bundleUiRenderer(compiled)).install();
    // A read that settles after the shell, so its section arrives as a later write.
    const read = async (call: UiRenderReadCallV1) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return querySnapshot(call, "value", "binding");
    };
    const request = {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read,
    };
    // The Worker's sink refuses a write past the document bound with its coded error.
    const tooLarge = Object.assign(new Error("KST_SSR_RENDER_FAILED: document-too-large"), {
      code: "KST_SSR_RENDER_FAILED",
      fault: "user",
      repair: { id: "fix-ssr-render", params: { reason: "document-too-large" } },
    });
    const chunkRefused = await installation.render({
      ...request,
      sink: {
        shell: () => undefined,
        chunk: () => {
          throw tooLarge;
        },
      },
    });
    expect(chunkRefused).toMatchObject({
      kind: "incomplete",
      diagnostic: { code: "KST_SSR_RENDER_FAILED", params: { reason: "document-too-large" } },
    });
    const shellRefused = await installation.render({
      ...request,
      sink: {
        shell: () => {
          throw new Error("receiver gone");
        },
        chunk: () => undefined,
      },
    });
    expect(shellRefused.kind).toBe("failed");
  }, 180_000);
});

describe("record routes", () => {
  // A pathless Shell layout over two server levels. The People level renders record links through
  // a client island (a call `recordHref` places its component on the client): SSR renders that
  // island inside the People level's own native Frame, where no context from outside reaches.
  // `info.record` reaches the native rows through the daemon producer.
  const source = (record: boolean) => `import { createRouter, query } from "@solidjs/router";
import { Loading, Show, createMemo } from "solid-js";
import { recordHref } from "karst/catalog";
async function load(name: string) { "use server"; return name; }
const person = query(load, "person");
export function Shell(props: { children?: unknown }) { return <div data-shell="">{props.children}</div>; }
export function RecordLink(props: { collection: string; id: string; label: string }) {
  return <a href={recordHref(props.collection, props.id)}>{props.label}</a>;
}
export function People() { return <ul><li><RecordLink collection="people" id="a b" label="Ada" /></li><li><RecordLink collection="tasks" id="t1" label="T" /></li></ul>; }
export function Later() { const name = createMemo(() => person("Ada"));
  return <Loading fallback={<i>wait</i>}><Show when={name()}><RecordLink collection="people" id="a b" label="Later" /></Show></Loading>; }
export function Person() { return <p>person</p>; }
const Router = createRouter({ routes: [{ component: Shell, children: [
  { path: "/people", component: People }, { path: "/later", component: Later },
  { path: "/people/:id", component: Person${record ? `, info: { record: "people" }` : ""} }] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;
  const routerOf = (compiled: Awaited<ReturnType<typeof compileUiProject>>): NativeRouterOutput =>
    nativeSolidDataOperationsOf(compiled.input.nativeSolidDataOperations!).router;

  test("a pass-through entry whose Router passes options a level's Router drops keeps single-root documents", async () => {
    // A level's server Router is rebuilt from the tree with `base` only; `transformUrl` would
    // match differently from the authored Router the host matched with.
    const compiled = await compileUiProject(
      [
        {
          path: "app/main.tsx",
          source: source(false).replace(
            "createRouter({ routes:",
            "createRouter({ transformUrl: (url: string) => url, routes:",
          ),
        },
      ],
      undefined,
      true,
    );
    expect(compiled.plan.routeChrome).toBe(true);
    const tree = routerOf(compiled);
    const people = tree.routes.find((route) => route.pathContract === "/people")!.routeId;
    expect(uiLevelledRouteChainV1(compiled.plan, tree, people)).toBeNull();
  }, 180_000);

  test("a levelled document's server route level and its Frame refresh render the image's record links", async () => {
    const compiled = await compileUiProject(
      [{ path: "app/main.tsx", source: source(true) }],
      undefined,
      true,
    );
    const tree = routerOf(compiled);
    const people = tree.routes.find((route) => route.pathContract === "/people")!.routeId;
    const chain = uiLevelledRouteChainV1(compiled.plan, tree, people);
    expect(chain?.map((level) => level.render)).toEqual(["server", "server"]);
    const renderer = await bundleUiRenderer(compiled);
    const installation = renderer.installRouted(tree);
    const outcome = await renderBuffered(installation, {
      url: `${ORIGIN}/people`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: async () => {
        throw new Error("no reads expected");
      },
    });
    if (outcome.kind !== "complete")
      throw new Error(`render did not complete: ${JSON.stringify(outcome)}`);
    // The People level renders inside its own native Frame (a server component boundary); its
    // island renders there with the image's record routes.
    const level = outcome.html.slice(
      outcome.html.indexOf(`<solid-frame data-fid="${uiRouteLevelFrameIdV1(people)}"`),
    );
    expect(level).toMatch(
      /^<solid-frame[^>]*><ul><li><!--slot:[^>]*--><a[^>]*href="\/people\/a%20b"[^>]*>Ada<\/a>/u,
    );
    expect(level).toMatch(/<a(?![^>]*href)[^>]*>T<\/a>/u);

    const records: unknown[] = [];
    const refreshed = await installation.refreshFrame({
      url: `${ORIGIN}/people`,
      target: { kind: "route-level", routeId: people, params: {} },
      frameId: uiRouteLevelFrameAddressV1({ frameId: uiRouteLevelFrameIdV1(people), params: {} }),
      version: 1,
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      emit: {
        async record(record) {
          records.push(record);
        },
      },
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(refreshed).toEqual({ kind: "complete" });
    // A navigation delivery carries the island as a slot record: the browser renders it, reading the
    // record routes the island revision published from the same native rows.
    expect(
      records.flatMap((record) =>
        Object.entries((record as { r?: Record<string, { args?: unknown }> }).r ?? {})
          .filter(([key]) => key.startsWith("slot:"))
          .map(([, slot]) => slot.args),
      ),
    ).toContainEqual({ collection: "people", id: "a b", label: "Ada" });
    expect(JSON.stringify(records)).not.toContain("href=");
  }, 180_000);

  test("a client-owned root's server HTML carries the record links its boot publishes", async () => {
    const compiled = await compileUiProject([
      {
        path: "app/main.tsx",
        source: `import { createRouter } from "@solidjs/router";
import { createSignal } from "solid-js";
import { recordHref } from "karst/catalog";
export function Home() { const [count, setCount] = createSignal(0);
  return <main><button id="count" onClick={() => setCount(count() + 1)}>{count()}</button><a id="ada" href={recordHref("people", "a b")}>Ada</a></main>; }
export function Person() { return <p>person</p>; }
const Router = createRouter({ routes: [{ path: "/", component: Home },
  { path: "/people/:id", component: Person, info: { record: "people" } }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`,
      },
    ]);
    expect(compiled.plan.entry.client).not.toBeNull();
    const tree = routerOf(compiled);
    // The revision manifest delivers exactly this lookup of the same rows (publication
    // `clientRootRecordRoutesV1`); boot publishes it before the root hydrates.
    expect([...nativeRecordRoutesV1(tree)]).toEqual([["people", ["/people/:id"]]]);
    const outcome = await renderBuffered((await bundleUiRenderer(compiled)).installRouted(tree), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: async () => {
        throw new Error("no reads expected");
      },
    });
    if (outcome.kind !== "complete")
      throw new Error(`render did not complete: ${JSON.stringify(outcome)}`);
    // Hydration would patch a differing attribute silently, so the server HTML itself is the proof.
    expect(outcome.html).toMatch(/<a[^>]*id="ada"[^>]*href="\/people\/a%20b"[^>]*>Ada<\/a>/u);
  }, 180_000);

  test("interleaved renders of two images in one realm each read their own image's record routes", async () => {
    const image = await compileUiProject(
      [{ path: "app/main.tsx", source: source(true) }],
      undefined,
      true,
    );
    const renderer = await bundleUiRenderer(image);
    // Two installations of one realm's Solid: the image as produced, and its successor without the
    // record route (the same native rows less `record`).
    const tree = routerOf(image);
    const linked = renderer.installRouted(tree);
    const unlinked = renderer.installRouted({
      ...tree,
      routes: tree.routes.map(({ record: _record, ...route }) => route),
    });
    // Both renders block in their one read until both have started; the links render after it.
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const render = (installation: typeof linked) =>
      renderBuffered(installation, {
        url: `${ORIGIN}/later`,
        hydration: uiRenderHydrationOfPlanV1(image.plan),
        read: async (call) => {
          started += 1;
          if (started === 2) release();
          await gate;
          return querySnapshot(call, "Ada", `binding-${started}`);
        },
      });
    const [first, second] = await Promise.all([render(linked), render(unlinked)]);
    if (first.kind !== "complete" || second.kind !== "complete")
      throw new Error("render did not complete");
    expect(started).toBe(2);
    expect(first.html).toMatch(/<a[^>]*href="\/people\/a%20b"[^>]*>Later<\/a>/u);
    expect(second.html).toMatch(/<a(?![^>]*href)[^>]*>Later<\/a>/u);
    // Outside every render the realm registry holds no routes.
    expect(
      (globalThis as unknown as Record<PropertyKey, { current?: unknown }>)[
        Symbol.for("karst.record-routes.v1")
      ]?.current,
    ).toBeUndefined();
  }, 240_000);
});

describe("app record", () => {
  // `karst/catalog`'s `provideApp` and `pageTitle` over the realm's app record, which a render
  // realm answers per render. Each route records its own app before its read and titles after it.
  const catalog = `export { pageTitle, provideApp } from ${JSON.stringify(
    fileURLToPath(new URL("../../catalog/src/solid/app-config.ts", import.meta.url)),
  )};`;
  const source = `import { createRouter, query } from "@solidjs/router";
import { Loading, Show, createMemo } from "solid-js";
import { pageTitle, provideApp } from "karst/catalog";
async function load(name: string) { "use server"; return name; }
const person = query(load, "person");
function Titled() { const name = createMemo(() => person("Ada"));
  return <Loading fallback={<i>wait</i>}><Show when={name()}><h1 id="title">{pageTitle("Tasks")}</h1></Show></Loading>; }
export function Alpha() { provideApp({ name: "Alpha" }); return <Titled />; }
export function Beta() { provideApp({ name: "Beta" }); return <Titled />; }
export function Plain() { return <Titled />; }
const Router = createRouter({ routes: [{ path: "/alpha", component: Alpha }, { path: "/beta", component: Beta },
  { path: "/plain", component: Plain }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`;

  test("interleaved renders in one realm each title with their own app; a later render has none", async () => {
    const compiled = await compileUiProject([{ path: "app/main.tsx", source }]);
    const installation = (await bundleUiRenderer(compiled, "", { catalog })).installRouted(
      nativeSolidDataOperationsOf(compiled.input.nativeSolidDataOperations!).router,
    );
    // Both renders record their app, then block in their one read until both have started.
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const render = (path: string, blocked: boolean) =>
      renderBuffered(installation, {
        url: `${ORIGIN}${path}`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async (call) => {
          started += 1;
          if (started === 2) release();
          if (blocked) await gate;
          return querySnapshot(call, "Ada", `binding-${started}`);
        },
      });
    const title = (outcome: Awaited<ReturnType<typeof render>>) => {
      if (outcome.kind !== "complete") throw new Error(`render ${outcome.kind}`);
      return /<h1[^>]*id="title"[^>]*>([^<]*)<\/h1>/u.exec(outcome.html)?.[1];
    };
    const [alpha, beta] = await Promise.all([render("/alpha", true), render("/beta", true)]);
    expect(started).toBe(2);
    expect([title(alpha), title(beta)]).toEqual(["Tasks - Alpha", "Tasks - Beta"]);
    expect(title(await render("/plain", false))).toBe("Tasks");
    // Outside every render the realm record holds no app.
    expect(
      (globalThis as unknown as Record<PropertyKey, { current?: unknown }>)[
        Symbol.for("karst.app-config.v1")
      ]?.current,
    ).toBeUndefined();
  }, 240_000);
});

describe("render adapter module-scope JSX", () => {
  const EDITOR = `import { createSignal } from "solid-js";
export function Editor() { const [n, setN] = createSignal(0); return <button id="count" onClick={() => setN(n() + 1)}>{n()}</button>; }
`;
  const render = async (source: string) => {
    const compiled = await compileUiProject([{ path: "app/main.tsx", source }], undefined, true);
    const outcome = await renderBuffered((await bundleUiRenderer(compiled)).install(), {
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      read: async () => {
        throw new Error("no reads expected");
      },
    });
    if (outcome.kind !== "complete")
      throw new Error(`render ${outcome.kind}: ${JSON.stringify(outcome)}`);
    return { compiled, html: outcome.html };
  };

  test("an interactive component or handler reached through a module-scope helper is never emitted inert", async () => {
    // Control: written directly in the server-owned page, the editor is one planned slot.
    const direct = await render(
      `${EDITOR}export default function App() { return <main><p id="server">server</p><Editor /></main>; }`,
    );
    expect(direct.compiled.plan.slots).toHaveLength(1);
    expect(direct.html).toMatch(
      /<!--slot:[^>]*:start--><button _hk=[^ >]+ id="count">0<\/button>/u,
    );

    // A module-scope element has no declaration to own that slot, so the page that can read it
    // hydrates whole: the document boots the root and every element carries a hydration key.
    for (const source of [
      `${EDITOR}const cell = () => <Editor />;
export default function App() { return <main><p id="server">server</p>{cell()}</main>; }`,
      `const cell = () => <button id="count" onClick={() => console.log("x")}>0</button>;
export default function App() { return <main><p id="server">server</p>{cell()}</main>; }`,
    ]) {
      const { compiled, html } = await render(source);
      expect(compiled.plan.slots).toHaveLength(0);
      expect(compiled.plan.entry.client).not.toBeNull();
      expect(html).toMatch(/<main _hk=[^ >]+><p id="server">server<\/p>/u);
      expect(html).toMatch(/<button _hk=[^ >]+ id="count">0<\/button>/u);
    }
  }, 240_000);

  test("an element with a ref hydrates with its owner, written in the page or in a module-scope helper", async () => {
    for (const source of [
      `export default function App() { return <main><p id="server">server</p><input id="field" ref={(el) => { el.value = "x"; }} /></main>; }`,
      `const field = () => <input id="field" ref={(el) => { el.value = "x"; }} />;
export default function App() { return <main><p id="server">server</p>{field()}</main>; }`,
    ]) {
      const { compiled, html } = await render(source);
      expect(compiled.plan.entry.client).not.toBeNull();
      // The page is one hydrated root: its template root carries the key that hydrates the input.
      expect(html.replace(/<!--[^>]*-->/gu, "")).toMatch(
        /<main _hk=[^ >]+><p id="server">server<\/p><input[^>]* id="field"/u,
      );
    }
  }, 240_000);

  test("a tag read from a parameter or a block-scoped binding renders on the server and hydrates with its owner", async () => {
    const { compiled, html } =
      await render(`${EDITOR}function Row(props: { icon: typeof Editor; on: boolean }) {
  if (props.on) {
    const Icon = props.icon;
    return <i><Icon /></i>;
  }
  return <u><props.icon /></u>;
}
export default function App() { return <main><Row icon={Editor} on={true} /><Row icon={Editor} on={false} /></main>; }`);
    expect(compiled.plan.entry.client).not.toBeNull();
    expect(html.replace(/<!--[^>]*-->/gu, "")).toMatch(
      /<i _hk=[^ >]+><button _hk=[^ >]+ id="count">0<\/button><\/i><u _hk=[^ >]+><button _hk=[^ >]+ id="count">0<\/button><\/u>/u,
    );
  }, 240_000);
});

describe("island document component values", () => {
  test("a static component an island reads as a value renders inside that island's slot", async () => {
    const page = (
      scope: string,
      local: string,
      body: string,
    ) => `import { createSignal } from "solid-js";
export function Dot() { return <i>dot</i>; }
${scope}
export function Counter() { const [n, setN] = createSignal(0); ${local}
  return <button id="count" onClick={() => setN(n() + 1)}>${body}{n()}</button>; }
export default function App() { return <main><p id="server">server</p><Counter /></main>; }`;
    for (const source of [
      page("", "const Icon = Dot;", "<Icon />"),
      page("const icons = [{ icon: Dot }];", "", "{icons.map((row) => <row.icon />)}"),
    ]) {
      const compiled = await compileUiProject([{ path: "app/main.tsx", source }], undefined, true);
      const installation = (await bundleUiRenderer(compiled)).install();
      const outcome = await renderBuffered(installation, {
        url: `${ORIGIN}/`,
        hydration: uiRenderHydrationOfPlanV1(compiled.plan),
        read: async () => {
          throw new Error("no reads expected");
        },
      });
      if (outcome.kind !== "complete")
        throw new Error(`render ${outcome.kind}: ${JSON.stringify(outcome)}`);
      // The page is server-owned (no hydration key); the island and the component in it carry one.
      expect(outcome.html).toContain(`<main><p id="server">server</p>`);
      expect(outcome.html).toMatch(
        /<!--slot:[^>]*:start--><button _hk=[^ >]+ id="count"><!--\$--><i _hk=[^ >]+>dot<\/i><!--\/--><!--\$-->0<!--\/--><\/button><!--slot:[^>]*:end-->/u,
      );
      installation.dispose();
    }
  }, 240_000);
});

describe("server observation evidence", () => {
  // A server-owned `App` (the island root Frame) places two InfoCards, a table whose parser
  // normalization the browser half covers, a passed child, keyed rows, a deferred section with a
  // use resolved after the shell, and one island.
  const SOURCES = [
    {
      path: "app/main.tsx",
      source: `import { Loading, For } from "solid-js";
import { Editor } from "./editor";
import { InfoCard, Rows, Stray, Detail, Panel } from "./card";
export default function App() {
  return <main>
    <InfoCard title="Orders" />
    <InfoCard title="Customers" />
    <table><Stray /><Rows /></table>
    <Panel><p class="passed">passed</p><InfoCard title="Inner" /></Panel>
    <ul><For each={["a", "b"]}>{(item) => <li class="row">{item}</li>}</For></ul>
    <Loading fallback={<i>wait</i>}><Detail /></Loading>
    <Editor item="x" />
  </main>;
}`,
    },
    {
      path: "app/card.tsx",
      source: `import { createMemo } from "solid-js";
export function InfoCard(props: { title: string }) { return <section><h3>{props.title}</h3></section>; }
export function Panel(props: { children: unknown }) { return <div class="panel">{props.children}</div>; }
export function Rows() { return <tr><td>cell</td></tr>; }
export function Stray() { return <p>stray</p>; }
export function Badge() { return <b>new</b>; }
export function Detail() {
  const value = createMemo(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); return "late"; });
  return <p class="detail">{value()}{value() === "late" ? <Badge /> : null}</p>;
}`,
    },
    {
      path: "app/editor.tsx",
      source: `import { createSignal } from "solid-js";
export function Editor(props: { item: string }) {
  const [draft] = createSignal(props.item);
  return <button>{draft()}</button>;
}`,
    },
  ];
  // A package component as the ecosystem serves it: one template, no tracking of its own.
  const CATALOG = `import { ssr, escape } from "@solidjs/web";
export function Badge(props) { return ssr(["<span class=\\"badge\\">", "</span>"], escape(props.children)); }
export * from ${JSON.stringify(fileURLToPath(new URL("../../catalog/src/solid/record-routes.ts", import.meta.url)))};`;
  const ATTEMPT = `pba1_${"1".repeat(32)}`;
  const DELIVERY = `udd1_${"2".repeat(32)}`;
  type Write = {
    readonly part: "shell" | "chunk";
    readonly html: string;
    readonly table: SsrEvidenceTableV1 | undefined;
  };

  async function renderWrites(
    runtimeTracking: boolean,
    attempt: string | undefined,
    sources: typeof SOURCES = SOURCES,
  ): Promise<Write[]> {
    const compiled = await compileUiProject(
      sources,
      undefined,
      true,
      runtimeTracking ? {} : { runtimeTracking: false },
    );
    if (sources === SOURCES) expect(compiled.plan.entry.client).toBeNull();
    const installation = (await bundleUiRenderer(compiled, "", { catalog: CATALOG })).install();
    const writes: Write[] = [];
    const outcome = await installation.render({
      url: `${ORIGIN}/`,
      hydration: uiRenderHydrationOfPlanV1(compiled.plan),
      ...(attempt === undefined ? {} : { observation: { attempt } }),
      read: async () => {
        throw new Error("no reads expected");
      },
      sink: {
        shell(html, _facts, table) {
          writes.push({ part: "shell", html, table });
        },
        chunk(html, table) {
          writes.push({ part: "chunk", html, table });
        },
      },
    });
    expect(outcome.kind).toBe("complete");
    installation.dispose();
    return writes;
  }

  /** Every attributed element of `html`: its tag, its class (if any), its first text and its key. */
  const attributed = (html: string) =>
    [
      ...html.matchAll(/<([a-z0-9]+)([^>]*?) data-tro="([^"]+)"([^>]*)>((?:<!--[^>]*-->|[^<])*)/gu),
    ].map(([, tag, before, key, after, text]) => ({
      tag: tag!,
      key: key!,
      text: text!.replace(/<!--[^>]*-->/gu, ""),
      className: /class="([^"]*)"/u.exec(`${before}${after}`)?.[1],
    }));
  const strip = (html: string) => html.replace(/ data-tro="[^"]*"/gu, "");

  test("rows name each element's site, lexical instance and use, through the shell and a later chunk", async () => {
    const writes = await renderWrites(true, ATTEMPT);
    const evidence = new SsrEvidenceAttemptV1(ATTEMPT);
    for (const write of writes) if (write.table !== undefined) evidence.accept(write.table);
    expect(writes[0]!.table).toBeDefined();
    const nodes = writes.flatMap((write) => attributed(write.html));
    expect(
      nodes.every(
        (node) => node.key.startsWith(`${ATTEMPT}.`) && evidence.row(node.key) !== undefined,
      ),
    ).toBe(true);
    const row = (find: (node: ReturnType<typeof attributed>[number]) => boolean) => {
      const node = nodes.find(find);
      if (node === undefined) throw new Error("no such node");
      return evidence.row(node.key)!;
    };
    const site = (record: {
      readonly occurrence: {
        readonly kind: string;
        readonly site: { readonly container: unknown; readonly siteId: string };
      };
    }) => {
      const container = record.occurrence.site.container as { declaration: { localName: string } };
      return `${record.occurrence.kind}:${container.declaration.localName}#${record.occurrence.site.siteId}`;
    };
    const uses = (instance: Parameters<typeof evidence.usePath>[0]) =>
      evidence.usePath(instance).links.map((link) => site({ occurrence: link }));

    const main = row((node) => node.tag === "main");
    const [orders, customers, inner] = ["Orders", "Customers", "Inner"].map((title) =>
      row((node) => node.tag === "h3" && node.text === title),
    );
    expect(site(orders!)).toBe("intrinsic:InfoCard#s3");
    expect(site(customers!)).toBe(site(orders!));
    expect(orders!.instance).not.toBe(customers!.instance);
    const [ordersUse, customersUse, innerUse] = [orders, customers, inner].map((record) =>
      uses(record!.instance),
    );
    expect(ordersUse).toHaveLength(1);
    expect(new Set([ordersUse![0], customersUse![0], innerUse![0]]).size).toBe(3);
    // A passed child names its author: `<p>` and the inner InfoCard's use belong to App, not Panel.
    expect(row((node) => node.className === "passed").instance).toBe(main.instance);
    expect(evidence.instance(inner!.instance as number)!.parent).toBe(main.instance);
    expect(row((node) => node.tag === "li" && node.text === "b").instance).toBe(main.instance);
    expect(site(row((node) => node.tag === "td"))).toMatch(/^intrinsic:Rows#/u);
    // The island's server body is an instance of its own use.
    expect(uses(row((node) => node.tag === "button").instance)).toEqual([
      expect.stringMatching(/^component-use:App#/u),
    ]);
    // The deferred section: its rows arrive with the chunk that reveals it, and the use resolved
    // after the shell (`<Badge/>`) names its lexical parent instance.
    const shellKeys = new Set(attributed(writes[0]!.html).map((node) => node.key));
    const detail = row((node) => node.className === "detail");
    const badge = row((node) => node.tag === "b");
    expect(shellKeys.has(nodes.find((node) => node.className === "detail")!.key)).toBe(false);
    expect(evidence.instance(badge.instance as number)!.parent).toBe(detail.instance);
    expect(uses(badge.instance)).toEqual([
      expect.stringMatching(/^component-use:Detail#/u),
      expect.stringMatching(/^component-use:App#/u),
    ]);
    expect(writes.some((write) => write.html.includes("data-lha"))).toBe(false);
    // The entry is mounted by the render; every other instance by its own written use.
    expect(evidence.instance(main.instance as number)!.mount).toBe("entry");
    expect(
      [orders, customers, inner, detail, badge].map(
        (record) => evidence.instance(record!.instance as number)!.mount,
      ),
    ).toEqual(["use", "use", "use", "use", "use"]);
  }, 240_000);

  test("each instance names how it was mounted: a written use, an unproven use, or another call", async () => {
    const writes = await renderWrites(true, ATTEMPT, [
      {
        path: "app/main.tsx",
        source: `import { Dynamic } from "@solidjs/web";
import { InfoCard, Badge } from "./card";
const badge = () => <Badge />;
function Icon() { return <u>icon</u>; }
function Direct() { return <s>direct</s>; }
export default function App() {
  return <main><InfoCard title="Orders" /><Dynamic component={Icon} />{Direct()}{badge()}</main>;
}`,
      },
      SOURCES[1]!,
    ]);
    const evidence = new SsrEvidenceAttemptV1(ATTEMPT);
    for (const write of writes) if (write.table !== undefined) evidence.accept(write.table);
    const rowOf = (tag: string) =>
      evidence.row(
        writes.flatMap((write) => attributed(write.html)).find((node) => node.tag === tag)!.key,
      )!;
    const record = (tag: string) => evidence.instance(rowOf(tag).instance as number)!;
    expect(
      ["main", "h3", "u", "b"].map((tag) => [record(tag).component.localName, record(tag).mount]),
    ).toEqual([
      ["App", "entry"],
      ["InfoCard", "use"],
      ["Icon", "other"],
      ["Badge", "use"],
    ]);
    // A direct call runs the body as a plain function: no instance of its own.
    expect(rowOf("s").instance).toBe(rowOf("main").instance);
    // `<Dynamic>` has no use of its own; the helper's `<Badge/>` does, but a module scope has no
    // use site, so its row is not proven and its path ends there.
    expect([record("u").use, record("b").use]).toEqual([null, null]);
    expect(evidence.usePath(rowOf("b").instance)).toEqual({ links: [], end: "use-unavailable" });
  }, 240_000);

  test("package output carries its authored use on its first root element", async () => {
    const writes = await renderWrites(true, ATTEMPT, [
      {
        path: "app/main.tsx",
        source: `import { Badge as Chip } from "karst/catalog";
export default function App() { return <main><Chip>chip</Chip></main>; }`,
      },
    ]);
    const evidence = new SsrEvidenceAttemptV1(ATTEMPT);
    evidence.accept(writes[0]!.table);
    const [main, chip] = attributed(writes[0]!.html).map((node) => evidence.row(node.key)!);
    expect(attributed(writes[0]!.html).map((node) => node.className ?? node.tag)).toEqual([
      "main",
      "badge",
    ]);
    expect(chip!.occurrence.kind).toBe("component-use");
    expect(chip!.instance).toBe(main!.instance);
  }, 240_000);

  test("a spread naming the evidence attribute is dropped: the row's own attribute wins", async () => {
    const writes = await renderWrites(true, ATTEMPT, [
      {
        path: "app/main.tsx",
        source: `
function Box(props: Record<string, unknown>) { return <div {...props}>box</div>; }
function Late(props: Record<string, unknown>) { return <p id="late" {...props} />; }
export default function App() {
  return <main><Box data-tro="forged.1" id="box" /><Late attr:DATA-TRO="forged.2" data-tro-table="x" title="t" /></main>;
}`,
      },
    ]);
    const html = writes.map((write) => write.html).join("");
    expect(html).not.toContain("forged");
    expect(html).not.toMatch(/data-tro-table|DATA-TRO/u);
    const evidence = new SsrEvidenceAttemptV1(ATTEMPT);
    for (const write of writes) if (write.table !== undefined) evidence.accept(write.table);
    for (const id of ["box", "late"]) {
      const element = new RegExp(`<[a-z]+([^>]*\\bid="${id}"[^>]*)>`, "u").exec(html)?.[1] ?? "";
      const keys = [...element.matchAll(/data-tro="([^"]+)"/gu)].map(([, key]) => key!);
      expect(keys).toHaveLength(1);
      expect(evidence.row(keys[0]!)?.occurrence.kind).toBe("intrinsic");
    }
    expect(html).toContain('title="t"');
  }, 240_000);

  test("the attribute is the only change; a render without an attempt carries no evidence", async () => {
    const off = await renderWrites(false, undefined);
    const on = await renderWrites(true, ATTEMPT);
    // Frames re-evaluates live holes after the shell: a re-run mints the same keys, so no extra
    // live-hole update is streamed.
    expect(on.map((write) => strip(write.html))).toEqual(off.map((write) => write.html));
    // A cacheable render records nothing.
    const cacheable = await renderWrites(true, undefined);
    expect(cacheable.map((write) => write.html)).toEqual(off.map((write) => write.html));
    expect(cacheable.every((write) => write.table === undefined)).toBe(true);
  }, 240_000);

  test("under the image's Router, levelled documents and level refreshes change only by the attribute", async () => {
    // Server-owned layout and leaf levels, rendered by the package Router outside every authored
    // body, with live holes, keyed rows and a deferred section.
    const routed = [
      {
        path: "app/main.tsx",
        source: `import { createRouter, useParams } from "@solidjs/router";
import { Loading, For } from "solid-js";
import { InfoCard, Detail } from "./card";
export function Shell(props: { children?: unknown }) {
  const params = useParams();
  return <div class="layout"><h1>layout {params.id ?? "root"}</h1>{props.children}</div>;
}
export function Home() {
  const items = () => ["a", "b"];
  return <section><InfoCard title="Orders" /><ul><For each={items()}>{(item) => <li class="row">{item}</li>}</For></ul>
    <Loading fallback={<i>wait</i>}><Detail /></Loading></section>;
}
const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [{ path: "/", component: Home }] }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`,
      },
      SOURCES[1]!,
    ];
    const run = async (runtimeTracking: boolean) => {
      const compiled = await compileUiProject(
        routed,
        undefined,
        true,
        runtimeTracking ? {} : { runtimeTracking: false },
      );
      const tree = nativeSolidDataOperationsOf(compiled.input.nativeSolidDataOperations!).router;
      const installation = (await bundleUiRenderer(compiled)).installRouted(tree);
      const tables: SsrEvidenceTableV1[] = [];
      const document: string[] = [];
      expect(
        (
          await installation.render({
            url: `${ORIGIN}/`,
            hydration: uiRenderHydrationOfPlanV1(compiled.plan),
            ...(runtimeTracking ? { observation: { attempt: ATTEMPT } } : {}),
            read: async () => {
              throw new Error("no reads expected");
            },
            sink: {
              shell(html, _facts, table) {
                document.push(html);
                if (table !== undefined) tables.push(table);
              },
              chunk(html, table) {
                document.push(html);
                if (table !== undefined) tables.push(table);
              },
            },
          })
        ).kind,
      ).toBe("complete");
      const levels: string[] = [];
      const leaves = tree.routes.filter(
        (route) => uiLevelledRouteChainV1(compiled.plan, tree, route.routeId) !== null,
      );
      expect(leaves).toHaveLength(1);
      for (const route of leaves) {
        expect(
          uiLevelledRouteChainV1(compiled.plan, tree, route.routeId)!.map((level) => level.render),
        ).toEqual(["server", "server"]);
        const records: unknown[] = [];
        expect(
          await installation.refreshFrame({
            url: `${ORIGIN}/`,
            target: { kind: "route-level", routeId: route.routeId, params: {} },
            frameId: uiRouteLevelFrameAddressV1({
              frameId: uiRouteLevelFrameIdV1(route.routeId),
              params: {},
            }),
            version: 1,
            signal: new AbortController().signal,
            deadline: new AbortController().signal,
            ...(runtimeTracking ? { observation: { attempt: DELIVERY } } : {}),
            emit: {
              async record(record, table) {
                records.push(record);
                if (table !== undefined) tables.push(table);
              },
            },
            read: () => Promise.reject(new Error("no reads")),
          }),
        ).toEqual({ kind: "complete" });
        levels.push(JSON.stringify(records));
      }
      installation.dispose();
      return { document, levels, tables };
    };
    const off = await run(false);
    const on = await run(true);
    expect(on.document.map(strip)).toEqual(off.document);
    // Frames digests hash the HTML the record carries, attributes included: they differ by design.
    const undigested = (level: string) =>
      level.replace(/"digest":"[0-9a-f]+"/gu, "").replace(/"holes":\{[^}]*\}/gu, "");
    expect(
      on.levels.map((level) => undigested(level.replace(/ data-tro=\\"[^\\"]*\\"/gu, ""))),
    ).toEqual(off.levels.map(undigested));
    // Every row the attempts minted is on an element they wrote: a re-run by a sweep reuses its
    // rows (an extra row would be a re-run that minted fresh positions).
    const keys = [...on.document, ...on.levels].join("").matchAll(/data-tro=\\?"([^"\\]+)\\?"/gu);
    const written = [...keys].map(([, key]) => key!);
    expect(written.length).toBeGreaterThan(0);
    expect(new Set(written).size).toBe(written.length);
    expect(on.tables.reduce((count, table) => count + table.rows.length, 0)).toBe(written.length);
    expect(off.levels.join("")).toContain("<!--lh:");
    // The Router places the leaf level under its layout: the level's instance has no known parent
    // in the document and in its own level refresh alike; the first level has none at all.
    const parentsOf = (attempt: string) => {
      const tables = on.tables.filter((table) => table.attempt === attempt);
      const containers = tables.flatMap((table) => table.containers);
      return Object.fromEntries(
        tables
          .flatMap((table) => table.instances)
          .flatMap(([component, , parent]) => {
            const container = containers[component]!;
            const name =
              container.kind === "declaration" && container.declaration.scope === "module"
                ? container.declaration.localName
                : "";
            return name === "Shell" || name === "Home" ? [[name, parent]] : [];
          }),
      );
    };
    expect(parentsOf(ATTEMPT)).toEqual({ Shell: null, Home: "unavailable" });
    expect(parentsOf(DELIVERY)).toEqual({ Home: "unavailable" });
    // The Router mounts both levels: each is a route level, in the document and its refresh alike.
    const mountsOf = (attempt: string) => {
      const tables = on.tables.filter((table) => table.attempt === attempt);
      const containers = tables.flatMap((table) => table.containers);
      return tables
        .flatMap((table) => table.instances)
        .map(([component, mount]) => {
          const container = containers[component]!;
          return [
            container.kind === "declaration" && container.declaration.scope === "module"
              ? container.declaration.localName
              : "",
            typeof mount === "number" ? "site" : mount,
          ];
        });
    };
    expect(mountsOf(ATTEMPT)).toEqual(
      expect.arrayContaining([
        ["Shell", "route"],
        ["Home", "route"],
        ["InfoCard", "site"],
      ]),
    );
    expect(mountsOf(DELIVERY)).toEqual(expect.arrayContaining([["Home", "route"]]));
  }, 240_000);

  test("a region refresh names only its own attempt, with each table before the record that first names it", async () => {
    // A server-owned entry (the island root Frame) with one island.
    const compiled = await compileUiProject(
      [
        {
          path: "app/main.tsx",
          source: `import { InfoCard } from "./card";
import { Editor } from "./editor";
export default function App() { return <main><InfoCard title="Orders" /><InfoCard title="Customers" /><Editor item="x" /></main>; }`,
        },
        SOURCES[1]!,
        SOURCES[2]!,
      ],
      undefined,
      true,
    );
    expect(compiled.plan.entry.client).toBeNull();
    const installation = (await bundleUiRenderer(compiled)).install();
    const evidence = new SsrEvidenceAttemptV1(DELIVERY);
    const records: string[] = [];
    const outcome = await installation.refreshFrame({
      url: `${ORIGIN}/`,
      target: { kind: "entry" },
      frameId: UI_NATIVE_FRAME_ROOT_ID_V1,
      version: 1,
      signal: new AbortController().signal,
      deadline: new AbortController().signal,
      observation: { attempt: DELIVERY },
      emit: {
        async record(record, table) {
          if (table !== undefined) evidence.accept(table);
          const text = JSON.stringify(record);
          records.push(text);
          for (const [, key] of text.matchAll(/data-tro=\\"([^\\"]+)\\"/gu)) {
            expect(key!.startsWith(`${DELIVERY}.`)).toBe(true);
            expect(evidence.row(key!)).toBeDefined();
          }
        },
      },
      read: () => Promise.reject(new Error("no reads")),
    });
    expect(outcome).toEqual({ kind: "complete" });
    expect(records.join("")).toContain(`data-tro=\\"${DELIVERY}.`);
    // A Frames refresh leaves the island's slot to the browser; the document render fills it after
    // the server-owned body returned, and its server instance is still that of its own use in App.
    const writes: string[] = [];
    let table: SsrEvidenceTableV1 | undefined;
    expect(
      (
        await installation.render({
          url: `${ORIGIN}/`,
          hydration: uiRenderHydrationOfPlanV1(compiled.plan),
          observation: { attempt: ATTEMPT },
          read: async () => {
            throw new Error("no reads expected");
          },
          sink: {
            shell(html, _facts, shellTable) {
              writes.push(html);
              table = shellTable;
            },
            chunk(html) {
              writes.push(html);
            },
          },
        })
      ).kind,
    ).toBe("complete");
    const shell = new SsrEvidenceAttemptV1(ATTEMPT);
    shell.accept(table);
    const button = /<button[^>]*? data-tro="([^"]+)"/u.exec(writes.join(""))?.[1];
    const island = shell.usePath(shell.row(button!)!.instance);
    expect(island.end).toBeNull();
    expect(
      island.links.map((link) => [
        link.kind,
        (link.site.container as { declaration: { localName: string } }).declaration.localName,
      ]),
    ).toEqual([["component-use", "App"]]);
    installation.dispose();
  }, 240_000);
});

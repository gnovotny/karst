// @vitest-environment jsdom
import { TextDecoder, TextEncoder } from "node:util";
import { afterEach, expect, test } from "vitest";
import * as solid from "solid-js";
import * as router from "@solidjs/router";
import * as routerFs from "@solidjs/router/fs";
import * as web from "../../client-runtime/src/image/web-backend";
import { normalizeProjectModules } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  APPLICATION_NAVIGATE_EVENT,
  ROUTER_NAVIGATION_PROBES_KEY,
  routeLevelParamNamesV1,
  routerNavigationPendingV1,
  type SlotId,
} from "@karst/atlas";
import {
  clientInputForRevision,
  NATIVE_ROUTE_LEVEL_PARAMS_SOURCE,
} from "../src/compile/client-input";
import { emitRevision } from "../src/compile/emit-revision";
import { linkedDelta } from "./linked-deltas";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import { setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import { deriveProject, normalizeOptionsForDerive } from "../../authoring/src/project-derive";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveNativeRouterTreeFromWitness } from "../../authoring/src/native-router-tree";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import { clientEcosystemBuilderFixture } from "../../authoring/test/fixtures";
import { lazyRouteRowsOfModuleV1, NO_CATALOG_RECORDS_V1, type DeclNode } from "@karst/nf-core";
import { lazyRouteRowsView } from "../src/compile/lazy-route-rows";

Object.defineProperty(globalThis, "TextEncoder", { configurable: true, value: TextEncoder });
Object.defineProperty(globalThis, "TextDecoder", { configurable: true, value: TextDecoder });
Object.defineProperty(globalThis, "Uint8Array", {
  configurable: true,
  value: new TextEncoder().encode("").constructor,
});
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  solid.resetErrorHalt();
  setSiteModuleUrl(undefined);
});

// Only emitted ESM delivery is substituted: the compiler, Router and executor are real.
function load(bytes: Uint8Array) {
  let source = new TextDecoder().decode(bytes);
  const names: string[] = [],
    values: unknown[] = [];
  source = source
    .replace(/^import\s*\{([^}]*)\}\s*from\s*"([^"]+)";?\n/gmu, (_all, clause: string) => {
      for (const spec of clause.split(",").filter(Boolean)) {
        const [name, local = name] = spec.trim().split(/\s+as\s+/u);
        const value =
          Reflect.get(web, name!) ??
          Reflect.get(solid, name!) ??
          Reflect.get(router, name!) ??
          Reflect.get(routerFs, name!);
        if (value === undefined) throw new Error(`unknown emitted import ${name}`);
        names.push(local!);
        values.push(value);
      }
      return "";
    })
    .replace(/^export default /mu, "const init = ")
    .replace(/^export (const|let|var|function) /gmu, "$1 ")
    .replace(/^export \{\};$/gmu, "");
  return new Function(...names, `${source}\nreturn init;`)(...values) as (
    store: ClientExecutionContext,
  ) => void;
}
const layout: SlotId = "app/main.tsx#Layout";
const source = (title: string) => [
  {
    path: "app/main.tsx",
    source: `
  import { createRouter } from "@solidjs/router";
  import { Dynamic } from "@solidjs/web";
  export function Layout(props: { children?: unknown }) { return <main title="${title}">{props.children}</main>; }
  export function Leaf(props: { params: { id: string } }) {
    return <section data-id={props.params.id}><input /><Dynamic component={globalThis.routePanel} /></section>;
  }
  const Router = createRouter({ routes: [{ component: Layout, children: [
    { path: "/a/:id", component: Leaf }, { path: "/b/:id", component: Leaf }
  ] }] });
  export default function App() { return <Router />; }
`,
  },
];
async function input(title: string) {
  const files = source(title);
  const derived = await deriveProject(files, {
    routing: undefined,
    artifactPins: { programId: "route-retention", activationId: "route-retention" },
  });
  return clientInputForRevision({
    routing: undefined,
    project: await normalizeProjectModules(files, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive(),
    }),
    projectId: "route-retention",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
      sessionId: "route-retention",
      walEpoch: "test",
      seq: 0,
      projectId: `npr2_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
    nativeRouterQueries: derived.nativeSolidDataCompileWitness!.census,
    nativeRouterTree: deriveNativeRouterTreeFromWitness({
      witness: derived.nativeSolidDataCompileWitness!,
    }),
  });
}

test("an authored Router layout patch retains the exact leaf, while changed params and route occurrences reset (#998)", async () => {
  history.replaceState(null, "", "/a/1");
  let mounts = 0,
    disposals = 0;
  Object.defineProperty(globalThis, "routePanel", {
    configurable: true,
    value: () => {
      mounts += 1;
      solid.onCleanup(() => {
        disposals += 1;
      });
      const node = document.createElement("textarea");
      return node;
    },
  });
  cleanups.push(() => Reflect.deleteProperty(globalThis, "routePanel"));
  const builder = await clientEcosystemBuilderFixture();
  const before = await input("before"),
    after = await input("after");
  const cold = await emitRevision(before, builder);
  const layoutDelta = await linkedDelta(after, await emitRevision(after, builder), layout);
  const routeDelta = await linkedDelta(before, cold, before.entry);
  const store = installClientExecution();
  setSiteModuleUrl(cold.cold.url);
  load(cold.cold.bytes)(store);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = web.render(
    () => solid.createComponent(store._$ref(before.entry) as solid.Component, {}),
    host,
  );
  cleanups.push(() => {
    dispose();
    host.remove();
    store.dispose();
  });
  solid.flush();
  const land = async (slot: SlotId, delta: { url: string; bytes: Uint8Array }) => {
    const tx = beginPatch(
      { write: [slot], add: [], remove: [] },
      { store, report: () => {}, mode: "prepare" },
    );
    setSiteModuleUrl(delta.url);
    load(delta.bytes)(tx.view);
    expect(await tx.settled).toEqual({ landed: [slot], failed: [] });
    tx.commit();
    solid.flush();
  };
  // A route-owner delta installs its generated wrapper through the transaction's context too.
  await land(before.entry, routeDelta);
  const initialMounts = mounts,
    initialDisposals = disposals;
  const original = host.querySelector("input")!,
    panel = host.querySelector("textarea")!;
  expect(original).not.toBeNull();
  original.value = "kept";
  panel.value = "ecosystem";
  await land(layout, layoutDelta);
  expect(host.querySelector("main")!.title).toBe("after");
  expect(host.querySelector("input")).toBe(original);
  expect(original.value).toBe("kept");
  expect(host.querySelector("textarea")).toBe(panel);
  expect(panel.value).toBe("ecosystem");
  expect([mounts, disposals]).toEqual([initialMounts, initialDisposals]);
  history.pushState(null, "", "/a/1?search=changed");
  window.dispatchEvent(new PopStateEvent("popstate"));
  solid.flush();
  await Promise.resolve();
  solid.flush();
  expect(host.querySelector("input")).toBe(original);
  expect(host.querySelector("textarea")).toBe(panel);
  for (const url of ["/a/2", "/b/2"]) {
    const prior = host.querySelector("input")!;
    history.pushState(null, "", url);
    window.dispatchEvent(new PopStateEvent("popstate"));
    solid.flush();
    await Promise.resolve();
    solid.flush();
    expect(host.querySelector("input")).not.toBe(prior);
    expect(host.querySelector("input")!.value).toBe("");
  }
  expect([mounts, disposals]).toEqual([initialMounts + 2, initialDisposals + 2]);
}, 60_000);

test("a Router table navigates on a same-origin navigate event for its lifetime and ignores other paths", async () => {
  history.replaceState(null, "", "/a/1");
  Object.defineProperty(globalThis, "routePanel", {
    configurable: true,
    value: () => document.createElement("textarea"),
  });
  cleanups.push(() => Reflect.deleteProperty(globalThis, "routePanel"));
  const before = await input("navigate");
  const cold = await emitRevision(before, await clientEcosystemBuilderFixture());
  const store = installClientExecution();
  setSiteModuleUrl(cold.cold.url);
  load(cold.cold.bytes)(store);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = web.render(
    () => solid.createComponent(store._$ref(before.entry) as solid.Component, {}),
    host,
  );
  let mounted = true;
  cleanups.push(() => {
    if (mounted) dispose();
    host.remove();
    store.dispose();
  });
  solid.flush();
  const request = async (detail: unknown): Promise<boolean> => {
    const event = new CustomEvent(APPLICATION_NAVIGATE_EVENT, { detail, cancelable: true });
    document.dispatchEvent(event);
    solid.flush();
    await Promise.resolve();
    solid.flush();
    return event.defaultPrevented;
  };
  expect(host.querySelector("section")!.dataset.id).toBe("1");
  expect(await request({ path: "/b/2?tab=x" })).toBe(true);
  expect(location.pathname + location.search).toBe("/b/2?tab=x");
  expect(host.querySelector("section")!.dataset.id).toBe("2");
  for (const detail of [
    { path: "https://elsewhere.example/a/3" },
    { path: "//elsewhere.example/a/3" },
    { path: "/\\elsewhere.example" },
    { path: "a/3" },
    { path: 3 },
    null,
  ]) {
    expect(await request(detail)).toBe(false);
    expect(location.pathname).toBe("/b/2");
  }
  dispose();
  mounted = false;
  expect(await request({ path: "/a/4" })).toBe(false);
  expect(location.pathname).toBe("/b/2");
}, 60_000);

/** Admit `files` through the authoring admission, as the gate does. */
async function admitted(
  files: readonly { path: string; source: string }[],
  routing?: { directory: string; pages: "files" },
  authoredSourceMaps?: boolean,
) {
  const project = await normalizeProjectModules(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(),
  });
  const derived = await deriveProject(files, {
    routing,
    artifactPins: { programId: "navigate", activationId: "navigate" },
    ...(routing === undefined ? {} : { projectScope: "navigate" }),
  });
  const input = await admittedNativeClientInput({
    project,
    projectId: "navigate",
    preferredModule: "src/App.tsx",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "navigate",
      walEpoch: "test",
      seq: 0,
      projectId: `npr2_b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions,
    ...(authoredSourceMaps === undefined ? {} : { authoredSourceMaps }),
  });
  return input.revision;
}

/** Compile `files` through the authoring admission, as the gate does, and mount the entry. */
async function mounted(
  files: readonly { path: string; source: string }[],
  routing?: { directory: string; pages: "files" },
) {
  const input = { revision: await admitted(files, routing) };
  const cold = await emitRevision(input.revision, await clientEcosystemBuilderFixture());
  const store = installClientExecution();
  setSiteModuleUrl(cold.cold.url);
  load(cold.cold.bytes)(store);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = web.render(
    () => solid.createComponent(store._$ref(input.revision.entry) as solid.Component, {}),
    host,
  );
  cleanups.push(() => {
    dispose();
    host.remove();
    store.dispose();
  });
  solid.flush();
  return { host, entry: input.revision.entry, store };
}
const navigateTo = async (path: string): Promise<boolean> => {
  const event = new CustomEvent(APPLICATION_NAVIGATE_EVENT, { detail: { path }, cancelable: true });
  document.dispatchEvent(event);
  solid.flush();
  await Promise.resolve();
  solid.flush();
  return event.defaultPrevented;
};

test("a file-routes Router navigates on the event and keeps consulting its authored links plugin", async () => {
  history.replaceState(null, "", "/");
  const asked: (string | undefined)[] = [];
  Object.defineProperty(globalThis, "pendingAsked", { configurable: true, value: asked });
  cleanups.push(() => Reflect.deleteProperty(globalThis, "pendingAsked"));
  const { host } = await mounted(
    [
      {
        path: "src/router.ts",
        source:
          'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
          'import { pageRoutes } from "virtual:file-routes"; export const Router = createRouter({ routes: fileRoutes(pageRoutes), ' +
          "links: (router) => ({ track: () => router.location.pathname, pending: (target) => { globalThis.pendingAsked.push(target); return false; } }) });",
      },
      {
        path: "src/App.tsx",
        source:
          'import { Router } from "./router"; export default function App() { return <main><Router /></main>; }',
      },
      {
        path: "src/routes/index.tsx",
        source:
          'export default function Home() { return <h1 id="page"><a href="/other">Home</a></h1>; }',
      },
      {
        path: "src/routes/other.tsx",
        source:
          'export default function Other() { return <h1 id="page"><a href="/">Other</a></h1>; }',
      },
    ],
    { directory: "src/routes", pages: "files" },
  );
  expect(host.querySelector("#page")!.textContent).toBe("Home");
  expect(asked).toContain("/other");
  expect(await navigateTo("/other")).toBe(true);
  expect(location.pathname).toBe("/other");
  expect(host.querySelector("#page")!.textContent).toBe("Other");
  expect(asked).toContain("/");
}, 60_000);

test("a cancelled navigate event is left alone", async () => {
  history.replaceState(null, "", "/a/1");
  Object.defineProperty(globalThis, "routePanel", {
    configurable: true,
    value: () => document.createElement("textarea"),
  });
  cleanups.push(() => Reflect.deleteProperty(globalThis, "routePanel"));
  const before = await input("cancelled");
  const cold = await emitRevision(before, await clientEcosystemBuilderFixture());
  const store = installClientExecution();
  setSiteModuleUrl(cold.cold.url);
  load(cold.cold.bytes)(store);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = web.render(
    () => solid.createComponent(store._$ref(before.entry) as solid.Component, {}),
    host,
  );
  cleanups.push(() => {
    dispose();
    host.remove();
    store.dispose();
  });
  solid.flush();
  const first = (event: Event) => event.preventDefault();
  document.addEventListener(APPLICATION_NAVIGATE_EVENT, first, { capture: true });
  cleanups.push(() =>
    document.removeEventListener(APPLICATION_NAVIGATE_EVENT, first, { capture: true }),
  );
  expect(await navigateTo("/b/2")).toBe(true);
  expect(location.pathname).toBe("/a/1");
}, 60_000);

test("the generated root Router of a routeless project navigates on the event", async () => {
  history.replaceState(null, "", "/");
  const { host, entry } = await mounted([
    {
      path: "src/App.tsx",
      source:
        'import { useLocation } from "@solidjs/router"; ' +
        'export default function App() { const location = useLocation(); return <h1 id="page">{location.pathname}</h1>; }',
    },
  ]);
  expect(entry).toBe("navigate#native-router-root");
  expect(await navigateTo("/?tab=x")).toBe(true);
  expect(location.pathname + location.search).toBe("/?tab=x");
  expect(host.querySelector("#page")!.textContent).toBe("/");
}, 60_000);

// A path no route serves. A routeless project's generated root matches every path, so its entry
// routes by hand on any path; an authored Router that matches nothing renders the default page
// beside its empty outlet until a route matches, and an authored catch-all matches first.
const HAND_ROUTED = [
  {
    path: "src/App.tsx",
    source: `import { createSignal } from "solid-js";
export default function App() {
  const [path, setPath] = createSignal(window.location.pathname);
  const go = (url: string) => { history.pushState({}, "", url); setPath(url); };
  return <main><h1 id="page">{path()}</h1><a id="to-b" href="/a/b" onClick={(event) => { event.preventDefault(); go("/a/b"); }}>b</a></main>;
}`,
  },
];
const notFound = (host: HTMLElement) => host.querySelector<HTMLElement>("[data-karst-not-found]");

test.each(["/", "/stories", "/a/b"])(
  "a routeless project mounts its entry on %s and routes by hand from there",
  async (path) => {
    history.replaceState(null, "", path);
    const { host } = await mounted(HAND_ROUTED);
    expect(host.querySelector("#page")!.textContent).toBe(path);
    expect(notFound(host)).toBeNull();
    host.querySelector<HTMLElement>("#to-b")!.click();
    solid.flush();
    expect([location.pathname, host.querySelector("#page")!.textContent]).toEqual(["/a/b", "/a/b"]);
  },
  60_000,
);

test("a routeless project leaves a plain link click to the browser, as stock Solid does", async () => {
  history.replaceState(null, "", "/");
  const { host } = await mounted([
    {
      path: "src/App.tsx",
      source:
        'export default function App() { return <main><h1 id="page">{window.location.pathname}</h1><a id="plain" href="/about">About</a><a id="file" href="/robots.txt">robots</a></main>; }',
    },
  ]);
  // The generated root's links are explicit: the Router claims no plain anchor, so the click
  // reaches the window unhandled and the browser would load the target as a document.
  const handled: boolean[] = [];
  const record = (event: Event) => {
    handled.push(event.defaultPrevented);
    event.preventDefault();
  };
  window.addEventListener("click", record);
  cleanups.push(() => window.removeEventListener("click", record));
  for (const id of ["#plain", "#file"]) {
    host.querySelector<HTMLElement>(id)!.click();
    solid.flush();
    await Promise.resolve();
  }
  expect([handled, location.pathname]).toEqual([[false, false], "/"]);
}, 60_000);

test.each([
  ["a routeless project", HAND_ROUTED],
  ["a createRouter table", "table"],
] as const)(
  "%s shows the default page on a path with an empty segment, which no Router pattern matches",
  async (_kind, files) => {
    history.replaceState(null, "", "/a//b");
    const { host } = await mounted(files === "table" ? TABLE(false) : files);
    expect(host.querySelector("#page")).toBeNull();
    expect(notFound(host)!.textContent).toContain("There's no page at /a//b yet.");
  },
  60_000,
);

test("the default page shows the decoded path as text: an encoded tag creates no element", async () => {
  history.replaceState(null, "", "/caf%C3%A9");
  const { host } = await mounted(TABLE(false));
  expect(notFound(host)!.textContent).toContain("There's no page at /café yet.");
  for (const [path, shown] of [
    ["/%3Cimg%20src=x%20onerror=alert(1)%3E", "/<img src=x onerror=alert(1)>"],
    // A malformed escape is shown as it is.
    ["/bad%E0%A4%A", "/bad%E0%A4%A"],
  ]) {
    expect(await navigateTo(path)).toBe(true);
    const page = notFound(host)!;
    expect(page.textContent).toContain(`There's no page at ${shown} yet.`);
    expect(page.querySelectorAll("img").length).toBe(0);
  }
}, 60_000);

/** A `createRouter` table the entry renders, its rows `defineRoute` calls and plain route objects. */
const TABLE = (catchAll: boolean) => [
  {
    path: "src/App.tsx",
    source: `import { createRouter, defineRoute } from "@solidjs/router";
export function Home() { return <h1 id="page">Home</h1>; }
export function About() { return <h1 id="page">About</h1>; }
export function Missing() { return <h1 id="page">Authored missing</h1>; }
const Router = createRouter({ routes: [defineRoute({ path: "/", component: Home }), { path: "/about", component: About }${catchAll ? ', { path: "*rest", component: Missing }' : ""}] });
export default function App() { return <main id="app"><Router>{(props) => props.children}</Router></main>; }`,
  },
];

test("a createRouter table shows the default page on a path no route matches, and the served page after navigating", async () => {
  history.replaceState(null, "", "/nowhere/x");
  const { host } = await mounted(TABLE(false));
  expect(host.querySelector("#page")).toBeNull();
  const page = notFound(host)!;
  expect(page.querySelector("h1")!.textContent).toBe("Page not found");
  expect(page.textContent).toContain("There's no page at /nowhere/x yet.");
  expect(page.querySelector("a")!.getAttribute("href")).toBe("/");
  expect(await navigateTo("/about")).toBe(true);
  expect([host.querySelector("#page")!.textContent, notFound(host)]).toEqual(["About", null]);
  expect(await navigateTo("/missing")).toBe(true);
  expect(notFound(host)!.textContent).toContain("There's no page at /missing yet.");
  // Its link is an ordinary same-origin link: the Router takes the click.
  notFound(host)!.querySelector("a")!.click();
  solid.flush();
  await Promise.resolve();
  solid.flush();
  expect([location.pathname, host.querySelector("#page")!.textContent, notFound(host)]).toEqual([
    "/",
    "Home",
    null,
  ]);
}, 60_000);

test("a createRouter table: an authored catch-all route replaces the default page; the route table gains no row", async () => {
  history.replaceState(null, "", "/nowhere/x");
  const { host } = await mounted(TABLE(true));
  expect([host.querySelector("#page")!.textContent, notFound(host)]).toEqual([
    "Authored missing",
    null,
  ]);
  // The default page is not a route: the tree holds the authored rows under the generated `/`
  // layout over several roots, and nothing else.
  const derived = await deriveProject(TABLE(false), {
    routing: undefined,
    artifactPins: { programId: "navigate", activationId: "navigate" },
  });
  const tree = deriveNativeRouterTreeFromWitness({
    witness: derived.nativeSolidDataCompileWitness!,
  });
  expect(tree.routes.map((route) => route.pathContract).sort()).toEqual(["/", "/", "/about"]);
}, 60_000);

/**
 * `TABLE`'s twin whose rows name their pages by `lazy(() => import(...))`: inline for a default and a
 * named export, and through a `const` of the table's module. Karst loads the pages with the app.
 * The rows sit in the `createRouter` call or in a `defineRoutes` const it names.
 */
const LAZY_ROWS =
  '[{ path: "/", component: lazy(() => import("./pages/home")) }, ' +
  '{ path: "/about", component: lazy(() => import("./pages/about"), { export: "About" }) }, ' +
  '{ path: "/team", component: Team }]';
const LAZY_TABLE = (inTable: boolean) => [
  {
    path: "src/App.tsx",
    source: `import { createRouter, defineRoutes } from "@solidjs/router";
import { lazy } from "solid-js";
const Team = lazy(() => import("./pages/about"), { export: "Team" });
${inTable ? "" : `const rows = defineRoutes(${LAZY_ROWS});`}
const Router = createRouter({ routes: ${inTable ? LAZY_ROWS : "rows"} });
export default function App() { return <main id="app"><Router>{(props) => props.children}</Router></main>; }`,
  },
  {
    path: "src/pages/home.tsx",
    source: 'export default function Home() { return <h1 id="page">Home</h1>; }',
  },
  {
    path: "src/pages/about.tsx",
    source:
      'export function About() { return <h1 id="page">About</h1>; }\nexport function Team() { return <h1 id="page">Team</h1>; }',
  },
];

test.each([
  ["in the createRouter call", true],
  ["in a defineRoutes const", false],
])(
  "a createRouter table's lazy rows %s serve their pages on a deep link and on client navigation",
  async (_where, inTable) => {
    history.replaceState(null, "", "/about");
    const { host } = await mounted(LAZY_TABLE(inTable));
    expect([host.querySelector("#page")!.textContent, notFound(host)]).toEqual(["About", null]);
    for (const [path, page] of [
      ["/", "Home"],
      ["/team", "Team"],
      ["/about", "About"],
    ] as const) {
      expect(await navigateTo(path)).toBe(true);
      expect([host.querySelector("#page")!.textContent, notFound(host)], path).toEqual([
        page,
        null,
      ]);
    }
    expect(await navigateTo("/missing")).toBe(true);
    expect(notFound(host)!.textContent).toContain("There's no page at /missing yet.");
  },
  60_000,
);

test.each([
  ["in the createRouter call", true],
  ["in a defineRoutes const", false],
])(
  "a createRouter table's lazy rows %s compile to no import() and no project namespace",
  async (_where, inTable) => {
    const revision = await admitted(LAZY_TABLE(inTable));
    const app = revision.declarations.filter((row) => row.def.startsWith("src/App.tsx#"));
    // Each `lazy(...)`, inline or the `const Team` a row names, is its page's slot component.
    const source = app.map((row) => row.source).join("\n");
    expect(source).toContain("const Team =");
    expect(source).not.toContain("lazy(");
    expect(source).not.toContain("import(");
    expect(revision.authoredImportTables ?? []).toEqual([]);
    expect(revision.projectNamespaces ?? []).toEqual([]);
    const cold = await emitRevision(revision, await clientEcosystemBuilderFixture());
    expect(new TextDecoder().decode(cold.cold.bytes)).not.toMatch(/\bimport\(/u);
  },
  60_000,
);

test("a lazy(...) under a `component` key outside a route table keeps its import() in both clients", async () => {
  const files = [
    {
      path: "src/App.tsx",
      source: `import { lazy } from "solid-js";
import { Dynamic } from "@solidjs/web";
export default function App() {
  const panes = [{ label: "x", component: lazy(() => import("./heavy")) }];
  return <main><Dynamic component={panes[0].component} /></main>;
}`,
    },
    {
      path: "src/heavy.tsx",
      source: 'export default function Heavy() { return <h1 id="page">Heavy</h1>; }',
    },
  ];
  const project = await normalizeProjectModules(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(),
  });
  const app = project.files.find((file) => file.path === "src/App.tsx")!;
  expect(lazyRouteRowsOfModuleV1(app.nf as DeclNode, () => app.imports)).toEqual([]);
  // The interpreted view leaves the module alone, so the interpreter refuses its `import()` as before.
  const viewed = { path: app.path, module: app.nf, imports: app.imports };
  expect(
    lazyRouteRowsView(viewed, (path) => project.files.find((file) => file.path === path)?.nf),
  ).toBe(viewed);
  // The compiled client keeps the call and gives its module an import table.
  const revision = await admitted(files);
  expect(revision.authoredImportTables?.map((table) => table.importer)).toContain("src/App.tsx");
  const source = revision.declarations
    .filter((row) => row.def.startsWith("src/App.tsx#"))
    .map((row) => row.source)
    .join("\n");
  expect(source).toContain('import("./heavy")');
  await emitRevision(revision, await clientEcosystemBuilderFixture());
}, 60_000);

/**
 * A layout route whose `children` precede its `component` in source: the roster lists the layout's
 * component first, so each route pairs its own component whatever its property order. Its
 * components are named imports or lazy rows.
 */
const CHILDREN_FIRST = (lazy: boolean) => [
  {
    path: "src/App.tsx",
    source: `import { createRouter } from "@solidjs/router";
${lazy ? 'import { lazy } from "solid-js";' : 'import { Shell } from "./pages/shell";\nimport Kid from "./pages/kid";'}
function Index() { return <h1 id="page">Index</h1>; }
const Router = createRouter({ routes: [{ path: "/", children: [{ path: "/", component: Index }, { path: "/kid", component: ${lazy ? 'lazy(() => import("./pages/kid"))' : "Kid"} }], component: ${lazy ? 'lazy(() => import("./pages/shell"), { export: "Shell" })' : "Shell"} }] });
export default function App() { return <main id="app"><Router>{(props) => props.children}</Router></main>; }`,
  },
  {
    path: "src/pages/shell.tsx",
    source:
      'export function Shell(props: { children?: unknown }) { return <section id="shell">{props.children}</section>; }',
  },
  {
    path: "src/pages/kid.tsx",
    source: 'export default function Kid() { return <h1 id="page">Kid</h1>; }',
  },
];

test.each([
  ["named components", false],
  ["lazy rows", true],
])(
  "a layout route listing children before its component renders each page inside the layout (%s)",
  async (_kind, lazy) => {
    history.replaceState(null, "", "/kid");
    const { host } = await mounted(CHILDREN_FIRST(lazy));
    const page = () => host.querySelector("#shell #page")?.textContent;
    expect(page()).toBe("Kid");
    expect(await navigateTo("/")).toBe(true);
    expect(page()).toBe("Index");
    expect(await navigateTo("/kid")).toBe(true);
    expect(page()).toBe("Kid");
  },
  60_000,
);

test.each([
  [
    "a defineRoutes const",
    'const rows = defineRoutes([{ path: "/", component: Home }, { path: "/inline", component: () => <h1 id="page">Inline {label}</h1> }]);',
  ],
  [
    "a plain array const",
    'const rows = [\n  { path: "/", component: Home },\n  { path: "/inline", component: () => <h1 id="page">Inline {label}</h1> },\n];',
  ],
])(
  "a createRouter table renders an inline JSX route component of %s it names",
  async (_name, rows) => {
    history.replaceState(null, "", "/inline");
    const { host } = await mounted([
      {
        path: "src/App.tsx",
        source: `import { createRouter, defineRoutes } from "@solidjs/router";
const label = "row";
export function Home() { return <h1 id="page">Home</h1>; }
${rows}
const Router = createRouter({ routes: rows });
export default function App() { return <main id="app"><Router>{(props) => props.children}</Router></main>; }`,
      },
    ]);
    expect(host.querySelector("#page")!.textContent).toBe("Inline row");
    expect(await navigateTo("/")).toBe(true);
    expect(host.querySelector("#page")!.textContent).toBe("Home");
  },
  60_000,
);

const FILE_PAGES = (rest: boolean) => [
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
  ...(rest
    ? [
        {
          path: "src/routes/[...rest].tsx",
          source: 'export default function Rest() { return <h1 id="page">Authored rest</h1>; }',
        },
      ]
    : []),
];

/**
 * A route level's identity is its own match: a layout keys on the params of its path and its
 * ancestors' paths, never on a child's. Router hands every level the merged params of the whole
 * match, so a child's `:id` must not remount the layout above it.
 */
const SHARED_LAYOUTS = [
  FILE_PAGES(false)[0]!,
  FILE_PAGES(false)[1]!,
  {
    path: "src/routes/(shell).tsx",
    source:
      'export default function Shell(props: { children?: unknown }) { globalThis.layoutRuns.push("shell"); return <div id="shell"><input id="shell-input" />{props.children}</div>; }',
  },
  {
    path: "src/routes/(shell)/index.tsx",
    source: 'export default function Home() { return <h1 id="page">Home</h1>; }',
  },
  {
    path: "src/routes/(shell)/chat/[id].tsx",
    source:
      'export default function Chat(props: { params: { id: string } }) { return <h1 id="page">Chat {props.params.id}<input id="page-input" /></h1>; }',
  },
  {
    path: "src/routes/(shell)/teams/[team].tsx",
    source:
      'export default function Team(props: { children?: unknown; params: { team: string } }) { globalThis.layoutRuns.push("team " + props.params.team); return <section id="team">{props.children}</section>; }',
  },
  {
    path: "src/routes/(shell)/teams/[team]/[id].tsx",
    source:
      'export default function Member(props: { params: { id: string } }) { return <h1 id="page">Member {props.params.id}</h1>; }',
  },
];

test("file pages: a layout persists across its children's param changes and resets on its own", async () => {
  history.replaceState(null, "", "/");
  const runs: string[] = [];
  Object.defineProperty(globalThis, "layoutRuns", { configurable: true, value: runs });
  cleanups.push(() => Reflect.deleteProperty(globalThis, "layoutRuns"));
  const { host } = await mounted(SHARED_LAYOUTS, { directory: "src/routes", pages: "files" });
  const shell = host.querySelector("#shell")!;
  const input = host.querySelector<HTMLInputElement>("#shell-input")!;
  input.value = "kept";
  const page = () => host.querySelector("#page")!.textContent;
  expect([page(), runs]).toEqual(["Home", ["shell"]]);
  expect(await navigateTo("/chat/a")).toBe(true);
  expect(page()).toBe("Chat a");
  const chatInput = host.querySelector("#page-input");
  expect(await navigateTo("/chat/b")).toBe(true);
  expect(page()).toBe("Chat b");
  // A page's own param change still resets that page.
  expect(host.querySelector("#page-input")).not.toBe(chatInput);
  expect(await navigateTo("/teams/x/1")).toBe(true);
  expect(await navigateTo("/teams/x/2")).toBe(true);
  expect(page()).toBe("Member 2");
  // The team layout's own param resets the team layout and only it.
  expect(await navigateTo("/teams/y/2")).toBe(true);
  expect(page()).toBe("Member 2");
  expect(await navigateTo("/")).toBe(true);
  expect(page()).toBe("Home");
  expect(runs).toEqual(["shell", "team x", "team y"]);
  expect(host.querySelector("#shell")).toBe(shell);
  expect(host.querySelector<HTMLInputElement>("#shell-input")!.value).toBe("kept");
}, 60_000);

// BUGS #6612: while the Router holds a navigation (the target reads a value still loading, so the
// old page shows), its probe says so; the page port waits on it (`routerNavigationPendingV1`).
test("file pages: the Router's navigation probe is pending exactly while it holds the previous page", async () => {
  history.replaceState(null, "", "/");
  let open!: (value: string) => void;
  const gate = new Promise<string>((resolve) => (open = resolve));
  Object.defineProperty(globalThis, "slowGate", { configurable: true, value: gate });
  cleanups.push(() => Reflect.deleteProperty(globalThis, "slowGate"));
  const { host } = await mounted(
    [
      ...FILE_PAGES(false),
      {
        path: "src/routes/slow.tsx",
        source:
          'import { createMemo } from "solid-js"; export default function Slow() { const text = createMemo(() => globalThis.slowGate); return <h1 id="page">{text()}</h1>; }',
      },
    ],
    { directory: "src/routes", pages: "files" },
  );
  const page = () => host.querySelector("#page")!.textContent;
  expect([page(), routerNavigationPendingV1(globalThis)]).toEqual(["Home", false]);
  expect(await navigateTo("/slow")).toBe(true);
  expect([page(), routerNavigationPendingV1(globalThis)]).toEqual(["Home", true]);
  open("Slow");
  await gate;
  await new Promise((resolve) => setTimeout(resolve, 0));
  solid.flush();
  expect([page(), routerNavigationPendingV1(globalThis), location.pathname]).toEqual([
    "Slow",
    false,
    "/slow",
  ]);
  const probes = () =>
    (Reflect.get(globalThis, Symbol.for(ROUTER_NAVIGATION_PROBES_KEY)) as Set<unknown>).size;
  expect(probes()).toBe(1);
  // The probe leaves with the Router.
  while (cleanups.length) cleanups.pop()!();
  expect(probes()).toBe(0);
}, 60_000);

// The interpreted Router keys a level on `routeLevelParamNamesV1`, the compiled one on the
// materializer's generated copy: one table pins both.
const generatedLevelParams = new Function(`return ${NATIVE_ROUTE_LEVEL_PARAMS_SOURCE}`)() as (
  inherited: readonly string[] | undefined,
  path: unknown,
  children: unknown,
) => readonly string[] | undefined;
const CHILD = [{ path: "/" }];
test.each([
  { inherited: [], path: "/chat/:id", children: undefined, names: ["id"] },
  { inherited: [], path: "/:id?", children: undefined, names: ["id"] }, // [[id]]
  { inherited: [], path: "/files/*rest", children: undefined, names: ["rest"] }, // [...rest]
  { inherited: [], path: "/files/*rest", children: [], names: ["rest"] },
  // Router drops a level's splat when it has children: the child that names `rest` sets it.
  { inherited: [], path: "/files/*rest", children: CHILD, names: [] },
  { inherited: [], path: "/*rest", children: undefined, names: ["rest"] },
  { inherited: ["id"], path: "/:id/*rest", children: CHILD, names: ["id"] },
  { inherited: [], path: "/*", children: undefined, names: [] },
  { inherited: [], path: "/(group)", children: CHILD, names: [] },
  { inherited: ["team"], path: "/:id", children: undefined, names: ["id", "team"] },
  { inherited: ["team"], path: undefined, children: CHILD, names: ["team"] },
  { inherited: [], path: ["/a/:x", "/b/:y"], children: undefined, names: ["x", "y"] },
  // A path that is not read keys on every param, and so do its descendants.
  { inherited: [], path: 5, children: undefined, names: undefined },
  { inherited: undefined, path: "/:id", children: undefined, names: undefined },
])(
  "route level params of $path under $inherited with children $children: $names",
  ({ inherited, path, children, names }) => {
    expect(routeLevelParamNamesV1(inherited, path, children)).toEqual(names);
    expect(generatedLevelParams(inherited, path, children)).toEqual(names);
  },
);

test("file pages show the default page inside the authored entry, and a [...rest] page replaces it", async () => {
  history.replaceState(null, "", "/nowhere");
  const routing = { directory: "src/routes", pages: "files" as const };
  const { host } = await mounted(FILE_PAGES(false), routing);
  expect(host.querySelector("#app [data-karst-not-found]")!.textContent).toContain(
    "There's no page at /nowhere yet.",
  );
  expect(await navigateTo("/")).toBe(true);
  expect([host.querySelector("#page")!.textContent, notFound(host)]).toEqual(["Home", null]);
  history.replaceState(null, "", "/nowhere");
  const rest = await mounted(FILE_PAGES(true), routing);
  // Both entries are mounted: jsdom resolves a duplicate `#page` to the first host's.
  expect([rest.host.querySelector("h1")!.textContent, notFound(rest.host)]).toEqual([
    "Authored rest",
    null,
  ]);
}, 60_000);

// A page exporting `route`, or a router module value the Router reads, makes the compiled Router
// lazy; `paths` still reads through the Router's name in its module (while that module's scope
// evaluates) and through its slot handle in a page.
test.each([
  { read: "export const { paths } = Router", config: false, own: false },
  { read: "export const { paths } = Router", config: true, own: false },
  { read: "export const { paths } = Router", config: true, own: true },
  { read: "Router.paths", config: true, own: false },
])(
  "file pages: a page renders a link from $read (a page exports route: $config; the Router reads its module's value: $own)",
  async ({ read, config, own }) => {
    history.replaceState(null, "", "/");
    const [router, app] = FILE_PAGES(false);
    const exported = read !== "Router.paths";
    const routerSource = own
      ? router!.source
          .replace(
            "createRouter({ routes: fileRoutes(pageRoutes) })",
            "createRouter({ routes: fileRoutes(pageRoutes), transformUrl: (url) => (seen.n++, url) })",
          )
          .replace("export const Router", "const seen = { n: 0 }; export const Router")
      : router!.source;
    const { host } = await mounted(
      [
        { ...router!, source: `${routerSource}${exported ? `\n${read};` : ""}` },
        app!,
        {
          path: "src/routes/index.tsx",
          source: exported
            ? 'import { paths } from "../router"; export default function Home() { return <h1 id="page"><a href={paths.users(2)}>Two</a></h1>; }'
            : 'import { Router } from "../router"; export default function Home() { return <h1 id="page"><a href={Router.paths.users(2)}>Two</a></h1>; }',
        },
        {
          path: "src/routes/users/[id].tsx",
          source:
            (config ? 'export const route = { matchFilters: { id: ["1", "2"] } };\n' : "") +
            'export default function User() { return <h1 id="page">User</h1>; }',
        },
      ],
      { directory: "src/routes", pages: "files" },
    );
    expect(host.querySelector("#page a")?.getAttribute("href")).toBe("/users/2");
    expect(await navigateTo("/users/2")).toBe(true);
    expect(host.querySelector("#page")!.textContent).toBe("User");
  },
  60_000,
);

/**
 * The candidates of a call that adds a page differ in the page's text, not in the Router
 * declaration or the manifest: the second compiles the file-pages Router owner without the Babel
 * transform, and the kept output equals a fresh transform's and the first candidate's.
 */
test.each([false, true])(
  "file pages: an equal Router declaration and manifest reuse the Router transform (authored source maps: %s)",
  async (authoredSourceMaps) => {
    const routing = { directory: "src/routes", pages: "files" as const };
    const tag = `contact${authoredSourceMaps ? "Mapped" : "Plain"}`;
    const candidate = (text: string) => [
      ...FILE_PAGES(false),
      {
        path: `src/routes/${tag}.tsx`,
        source: `export default function Contact() { return <h1 id="page">${text}</h1>; }`,
      },
    ];
    const counts: Record<string, number> = {};
    const audits: { reused: unknown; rebuilt: unknown }[] = [];
    const holder = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = holder.__karstWorkSinkV1;
    const counted = async (files: readonly { path: string; source: string }[]) => {
      for (const name of Object.keys(counts)) delete counts[name];
      holder.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name.includes("file-routes-router-transform"))
            counts[name] = (counts[name] ?? 0) + amount;
        },
        span() {},
        mark() {},
        audit: (name: string, reused: unknown, rebuilt: unknown) => {
          if (name === "client-input.file-routes-router-transform")
            audits.push({ reused, rebuilt });
        },
      };
      try {
        const revision = await admitted(files, routing, authoredSourceMaps);
        const router = revision.declarations.find((row) => row.def === "src/router.ts#Router");
        const origins = revision.sourceOrigins?.get("src/router.ts#Router" as SlotId);
        return { router, origins, counts: { ...counts } };
      } finally {
        holder.__karstWorkSinkV1 = previous;
      }
    };
    const first = await counted(candidate("Con"));
    expect(first.counts).toEqual({
      "client-executor.client-input.file-routes-router-transform.derived": 1,
    });
    const second = await counted(candidate("Contact us"));
    expect(second.counts).toEqual({
      "client-executor.client-input.file-routes-router-transform.reused": 1,
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.reused).toEqual(audits[0]!.rebuilt);
    expect(second.router).toBeDefined();
    expect(second.router!.source).toBe(first.router!.source);
    expect(second.router!.source).toContain(`src/routes/${tag}.tsx#Contact`);
    expect(second.origins === undefined).toBe(!authoredSourceMaps);
    expect(second.origins).toEqual(first.origins);
    // Another page path changes the manifest: the transform runs again.
    const moved = await counted([
      ...FILE_PAGES(false),
      {
        path: `src/routes/${tag}Us.tsx`,
        source: 'export default function Contact() { return <h1 id="page">Contact us</h1>; }',
      },
    ]);
    expect(moved.counts).toEqual({
      "client-executor.client-input.file-routes-router-transform.derived": 1,
    });
  },
  60_000,
);

/**
 * A `createRouter` table in its own module exporting `paths`. A route's `preload` that reads a
 * scope value, of another module or of the router module itself, makes the compiled Router lazy;
 * the router module takes `paths` while its own scope is still evaluating.
 */
test.each(["eager", "imported value", "own module value"] as const)(
  "a createRouter table module exports paths and a page renders a link from it (Router: %s)",
  async (reads) => {
    history.replaceState(null, "", "/");
    const preload = {
      eager: "",
      "imported value": ", preload: () => warm()",
      "own module value": ", preload: () => warmth.n",
    }[reads];
    const { host } = await mounted([
      {
        path: "src/router.tsx",
        source: `import { createRouter, defineRoute } from "@solidjs/router";
import { Home } from "./home";
import { User } from "./user";${reads === "imported value" ? '\nimport { warm } from "./warm";' : ""}${reads === "own module value" ? "\nconst warmth = { n: 1 };" : ""}
export const Router = createRouter({ routes: [defineRoute({ path: "/", component: Home }), { path: "/users/:id", component: User${preload} }] });
export const { paths } = Router;`,
      },
      ...(reads === "imported value"
        ? [{ path: "src/warm.ts", source: "export const warm = () => undefined;" }]
        : []),
      {
        path: "src/home.tsx",
        source:
          'import { paths } from "./router"; export function Home() { return <h1 id="page"><a href={paths.users(2)}>Two</a></h1>; }',
      },
      {
        path: "src/user.tsx",
        source: 'export function User() { return <h1 id="page">User</h1>; }',
      },
      {
        path: "src/App.tsx",
        source:
          'import { Router } from "./router"; export default function App() { return <main id="app"><Router>{(props) => props.children}</Router></main>; }',
      },
    ]);
    expect(host.querySelector("#page a")?.getAttribute("href")).toBe("/users/2");
    expect(await navigateTo("/users/2")).toBe(true);
    expect(host.querySelector("#page")!.textContent).toBe("User");
  },
  60_000,
);

/**
 * `paths` taken once while the router module's scope evaluated follows a patch of the Router's
 * initializer, as `Router.paths` does: the module scope does not run again, so a value bound to
 * the first Router would keep its `base`.
 */
test.each([false, true])(
  "a Router patch that changes base reaches paths taken at module load (lazy Router: %s)",
  async (lazy) => {
    history.replaceState(null, "", "/");
    const files = (base: string) => [
      {
        path: "src/router.tsx",
        source: `import { createRouter, defineRoute } from "@solidjs/router";
import { Home } from "./home";
import { User } from "./user";${lazy ? "\nconst warmth = { n: 1 };" : ""}
export const Router = createRouter({ base: "${base}", routes: [defineRoute({ path: "/", component: Home }), { path: "/users/:id", component: User${lazy ? ", preload: () => warmth.n" : ""} }] });
export const { paths } = Router;`,
      },
      {
        path: "src/home.tsx",
        source:
          'import { Router, paths } from "./router";\n' +
          "export function hrefs() { return [String(paths.users(1)), String(Router.paths.users(1))]; }\n" +
          'export function Home() { return <h1 id="page">{hrefs().join(" ")}</h1>; }',
      },
      {
        path: "src/user.tsx",
        source: 'export function User() { return <h1 id="page">User</h1>; }',
      },
      {
        path: "src/App.tsx",
        source:
          'import { Router } from "./router"; export default function App() { return <main id="app"><Router>{(props) => props.children}</Router></main>; }',
      },
    ];
    const { store, host } = await mounted(files(""));
    expect(host.querySelector("#page")!.textContent).toBe("/users/1 /users/1");
    const after = await admitted(files("/app"));
    const slot = "src/router.tsx#Router" as SlotId;
    const delta = await linkedDelta(
      after,
      await emitRevision(after, await clientEcosystemBuilderFixture()),
      slot,
    );
    const tx = beginPatch(
      { write: [slot], add: [], remove: [] },
      { store, report: () => {}, mode: "prepare" },
    );
    setSiteModuleUrl(delta.url);
    load(delta.bytes)(tx.view);
    expect(await tx.settled).toEqual({ landed: [slot], failed: [] });
    tx.commit();
    solid.flush();
    // The successor Router serves under `/app`; its Home renders both links again.
    expect(await navigateTo("/app")).toBe(true);
    expect(host.querySelector("#page")!.textContent).toBe("/app/users/1 /app/users/1");
  },
  60_000,
);

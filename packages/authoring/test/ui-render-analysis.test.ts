import { nativeFactsViewV1, normalizeProjectModules } from "@karst/nf-transform";
import { describe, expect, test } from "vitest";
import { normalizeOptionsForDerive } from "../src/project-derive";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership";
import { analyzeUiRender } from "../src/ui-render-analysis";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function analyze(
  source: string,
  extra: readonly { path: string; source: string }[] = [],
  options = normalizeOptionsForDerive(),
) {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }, ...extra], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...options,
  });
  const view = nativeFactsViewV1({
    files: project.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
  const entry = view.owners("app/main.tsx").find((row) => row.name === "App");
  if (entry === undefined) throw new Error("fixture has no App owner");
  return analyzeUiRender({ view, entry: { path: "app/main.tsx", occurrence: entry.occurrence } });
}

const reasons = async (source: string) => (await analyze(source)).evidence.map((row) => row.reason);

describe("render execution phases", () => {
  test("interactive state and a browser event callback remain initial SSR eligible", async () => {
    const result = await analyze(`import { createSignal as signal } from "solid-js";
      export function App() {
        const [value, setValue] = signal(0);
        return <button onClick={() => { document.title = "clicked"; setValue(value() + 1); }}>{value()}</button>;
      }`);
    expect(result.evidence.some((row) => row.reason === "client-state")).toBe(true);
    expect(result.evidence.some((row) => row.reason === "browser-global")).toBe(false);
  });

  test("browser reads executed during render are distinguished from captures", async () => {
    expect(
      await reasons(`export function App() { return <div>{document.title}</div>; }`),
    ).toContain("browser-global");
    expect(
      await reasons(
        `export function App() { const later = () => document.title; return <button onClick={later}>Read</button>; }`,
      ),
    ).not.toContain("browser-global");
    expect(
      await reasons(
        `export function App() { const now = () => document.title; return <div>{now()}</div>; }`,
      ),
    ).toContain("browser-global");
  });

  test("a module reached through a re-export is initialized with its re-exporter", async () => {
    const result = await analyze(
      `import { label } from "./index";
      export function App() { return <div>{label}</div>; }`,
      [
        { path: "app/index.ts", source: 'export { label } from "./labels";\n' },
        { path: "app/labels.ts", source: "export const label = document.title;\n" },
      ],
    );
    expect(result.evidence.some((row) => row.reason === "browser-global")).toBe(true);
  });

  test("a project side-effect import runs its module initializer; a stylesheet import is no module", async () => {
    const result = await analyze(
      `import "./poly";
      import "./styles.css";
      export function App() { return <div>Ready</div>; }`,
      [{ path: "app/poly.ts", source: "export const title = document.title;\n" }],
    );
    expect(result.evidence).toEqual([
      expect.objectContaining({
        path: "app/poly.ts",
        reason: "browser-global",
        name: "document",
        execution: "established",
      }),
    ]);
  });

  test("a local browser-named binding and property name do not acquire browser authority", async () => {
    expect(
      await reasons(
        `export function App(document: { title: string }) { return <div>{document.title}</div>; }`,
      ),
    ).not.toContain("browser-global");
    expect(
      await reasons(
        `export function App() { const box = { document: "ok" }; return <div>{box.document}</div>; }`,
      ),
    ).not.toContain("browser-global");
    expect(
      await reasons(`export function App() { return <div>{typeof document}</div>; }`),
    ).not.toContain("browser-global");
  });

  test("a server-safe browser guard does not force clientOnly", async () => {
    expect(
      await reasons(`export function App() {
      return <div>{typeof document === "undefined" ? "server" : document.title}</div>;
    }`),
    ).not.toContain("browser-global");
    expect(
      await reasons(`export function App() {
      if (typeof window !== "undefined") return <div>{window.location.href}</div>;
      return <div>server</div>;
    }`),
    ).not.toContain("browser-global");
    expect(
      await reasons(`export function App() {
      return <div>{typeof window !== "undefined" && window.location.href}</div>;
    }`),
    ).not.toContain("browser-global");
  });

  test("an unresolved branch is possible execution, not established browser-only rendering", async () => {
    const result = await analyze(`export function App(props: { active: boolean }) {
      return <div>{props.active ? document.title : "idle"}</div>;
    }`);
    expect(result.evidence.find((row) => row.reason === "browser-global")?.execution).toBe(
      "possible",
    );
  });

  test("known immediate callbacks execute on the server; mounted callbacks wait", async () => {
    expect(
      await reasons(`import { createMemo as memo } from "solid-js";
      export function App() { const value = memo(() => document.title); return <div>{value()}</div>; }`),
    ).toContain("browser-global");
    expect(
      await reasons(`import { onSettled as mounted } from "solid-js";
      export function App() { mounted(() => { document.title = "mounted"; }); return <div />; }`),
    ).not.toContain("browser-global");
  });

  test("Solid 2 effect computes run on the server while their effect callbacks wait", async () => {
    expect(
      await reasons(`import { createEffect } from "solid-js";
      export function App() { createEffect(() => document.title, () => {}); return <div />; }`),
    ).toContain("browser-global");
    expect(
      await reasons(`import { createEffect } from "solid-js";
      export function App() { createEffect(() => 1, () => { document.title = "effect"; }); return <div />; }`),
    ).not.toContain("browser-global");
    expect(
      await reasons(`import { createEffect } from "solid-js";
      export function App() { createEffect(() => document.title, () => {}, { ssrSource: "client" }); return <div />; }`),
    ).not.toContain("browser-global");
  });

  test("an unused import is a type binding, so its module is not initialized", async () => {
    const result = await analyze(
      `import { unused } from "./helper";
      export function App() { return <div>Ready</div>; }`,
      [
        {
          path: "app/helper.ts",
          source: `export const unused = document.title;`,
        },
      ],
    );
    expect(result.evidence.filter((row) => row.path === "app/helper.ts")).toEqual([]);
  });

  test("a lazy memo executes on read, but not merely on creation", async () => {
    const prefix = `import { createMemo } from "solid-js";
      export function App() { const title = createMemo(() => document.title, { lazy: true });`;
    expect(await reasons(`${prefix} return <p>Ready</p>; }`)).not.toContain("browser-global");
    expect(await reasons(`${prefix} return <p>{title()}</p>; }`)).toContain("browser-global");
  });

  test("follows a source-resolved helper call through a project alias", async () => {
    const result = await analyze(
      `import { readTitle as read } from "./helper";
      export function App() { return <div>{read()}</div>; }`,
      [
        {
          path: "app/helper.ts",
          source: `export function readTitle() { return document.title; }`,
        },
      ],
    );
    const browser = result.evidence.find((row) => row.reason === "browser-global");
    expect(browser?.path).toBe("app/helper.ts");
    expect(browser?.via).toHaveLength(1);
  });

  test("unknown library calls retain uncertainty without claiming browser-only execution", async () => {
    expect(
      await reasons(`import { read } from "some-library";
      export function App() { return <div>{read()}</div>; }`),
    ).toContain("opaque-call");
    expect(
      await reasons(`import { read } from "some-library";
      export function App() { return <div>{read()}</div>; }`),
    ).not.toContain("browser-global");
  });

  test("karst/catalog#readableLabel and #pluralLabel are pure; a local function of that name is not", async () => {
    // The accepted-source membership classifies the catalog's exports, as the project gate does.
    const catalog = normalizeOptionsForDerive({
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    });
    const of = async (source: string, extra: readonly { path: string; source: string }[] = []) =>
      (await analyze(source, extra, catalog)).evidence.map((row) => row.reason);
    expect(
      await of(`import { readableLabel } from "karst/catalog";
      export function App() { return <h1>{readableLabel("prepMinutes")}</h1>; }`),
    ).not.toContain("opaque-call");
    expect(
      await of(`import { readableLabel as label } from "karst/catalog";
      export function App() { return <h1>{label("prepMinutes")}</h1>; }`),
    ).not.toContain("opaque-call");
    expect(
      await of(`import { pluralLabel } from "karst/catalog";
      export function App() { return <h1>{pluralLabel("task")}</h1>; }`),
    ).not.toContain("opaque-call");
    expect(
      await of(`import { readableLabel } from "some-library";
      export function App() { return <h1>{readableLabel("prepMinutes")}</h1>; }`),
    ).toContain("opaque-call");
    // A local function of that name is analyzed by its body.
    expect(
      await of(`function readableLabel(name: string) { return document.title + name; }
      export function App() { return <h1>{readableLabel("prepMinutes")}</h1>; }`),
    ).toContain("browser-global");
  });

  test("module-top managed query and action wrappers do not make an importing server component client owned", async () => {
    const result = await analyze(
      `import { Editor } from "./editor";
      export function App() { return <main><Editor /></main>; }`,
      [
        {
          path: "app/editor.tsx",
          source: `import { query, action } from "@solidjs/router";
        import { withLiveRefresh, withOptimism } from "karst/reactive-data";
        import { createSignal } from "solid-js";
        async function read() { "use server"; return 1; }
        async function write() { "use server"; return 1; }
        const value = withLiveRefresh(query(read, "value"));
        const save = withOptimism(action(write, "save"), { updates: [] });
        export function Editor() { const [draft] = createSignal(0); return <button>{draft()} {value()}</button>; }`,
        },
      ],
    );
    expect(
      result.evidence.some((row) => row.reason === "opaque-call" && row.path === "app/editor.tsx"),
    ).toBe(false);
  });

  test("an action captured for a click is not a render invocation", async () => {
    const prefix = `import { action } from "@solidjs/router";
      async function save() { "use server"; return "saved"; }
      const submit = action(save);`;
    expect(
      await reasons(
        `${prefix} export function App() { return <button onClick={() => submit()}>Save</button>; }`,
      ),
    ).not.toContain("action-invocation");
    expect(
      await reasons(`${prefix} export function App() { submit(); return <div />; }`),
    ).toContain("action-invocation");
  });
});

describe("Router state a route level's args do not carry", () => {
  const router = async (source: string, extra: readonly { path: string; source: string }[] = []) =>
    (await analyze(source, extra)).evidence
      .filter((row) => row.reason === "router-location" || row.reason === "route-props")
      .map((row) => `${row.reason}:${row.name}`)
      .sort();

  test("every Router call reads location except the location-free exports", async () => {
    for (const hook of ["useLocation", "useSearchParams", "useParams", "useRouteMatches"]) {
      expect(
        await router(`import { ${hook} } from "@solidjs/router";
        export function App() { const value = ${hook}(); return <p>{String(value)}</p>; }`),
      ).toEqual([`router-location:${hook}`]);
    }
    expect(
      await router(`import { useMatch, useLinkState } from "@solidjs/router";
      export function App() { const a = useMatch(() => "/x"); const b = useLinkState(() => "/y"); return <p>{String(a())}{String(b)}</p>; }`),
    ).toEqual(["router-location:useLinkState", "router-location:useMatch"]);
    // A namespace import and an export this list does not know are location reads too.
    expect(
      await router(`import * as R from "@solidjs/router";
      export function App() { const l = R.useLocation(); const f = R.useFuture(); return <p>{l.pathname}{f}</p>; }`),
    ).toEqual(["router-location:useFuture", "router-location:useLocation"]);
    expect(
      await router(`import { useNavigate, useHref, useResolvedPath, useIsRouting, usePreloadRoute, useBeforeLeave,
        useAction, useSubmissions, action, revalidate, useInRouter } from "@solidjs/router";
      const save = action(async () => undefined);
      export function App() {
        const navigate = useNavigate(); const href = useHref(() => "/a"); const path = useResolvedPath(() => "b");
        const routing = useIsRouting(); const preload = usePreloadRoute(); useBeforeLeave(() => undefined);
        const run = useAction(save); const submissions = useSubmissions(save); void revalidate; const inside = useInRouter();
        return <p>{href()}{path()}{String(routing())}{String(navigate)}{String(preload)}{String(run)}{String(submissions)}{String(inside)}</p>;
      }`),
    ).toEqual([]);
  });

  test("file-route construction from @solidjs/router/fs is route construction, not an opaque call", async () => {
    const result = await analyze(`import { createRouter, intentPreload } from "@solidjs/router";
      import { defineFileRoute, fileRoutes } from "@solidjs/router/fs";
      export const route = defineFileRoute("/", { info: { title: "Home" } });
      export const Router = createRouter({ routes: fileRoutes([]), preloadLinks: intentPreload() });
      export function App() { return <p>home</p>; }`);
    expect(
      result.evidence.filter(
        (row) => row.reason === "opaque-call" || row.reason === "router-location",
      ),
    ).toEqual([]);
  });

  test("route props: location and params members, including destructuring", async () => {
    expect(
      await router(
        `export function App(props: any) { return <p>{props.location.pathname}{props.params.id}{props.children}{props.data}</p>; }`,
      ),
    ).toEqual(["route-props:location", "route-props:params.id"]);
    expect(
      await router(
        `export function App(props: any) { return <p>{props["location"].search}{props.params["taskId"]}</p>; }`,
      ),
    ).toEqual(["route-props:location", "route-props:params.taskId"]);
    expect(
      await router(
        `export function App({ params, location, children }: any) { return <p>{params.id}{location.search}{children}</p>; }`,
      ),
    ).toEqual(["route-props:location", "route-props:params.id"]);
    // A whole or dynamic params use.
    expect(
      await router(
        `export function App(props: any) { return <p>{JSON.stringify(props.params)}</p>; }`,
      ),
    ).toEqual(["route-props:params"]);
    expect(
      await router(
        `export function App(props: any) { const key = "id"; return <p>{props.params[key]}</p>; }`,
      ),
    ).toEqual(["route-props:params"]);
    expect(
      await router(
        `export function App(props: any) { return <p>{props.title}{props.children}</p>; }`,
      ),
    ).toEqual([]);
  });

  test("a location read inside a captured callback still marks the level; other captured evidence does not", async () => {
    // Solid calls a JSX child function during the render: this level shows the pathname.
    expect(
      await router(
        `export function App(props: any) { return <p>{() => props.location.pathname}</p>; }`,
      ),
    ).toEqual(["route-props:location"]);
    expect(
      await router(`import { useLocation } from "@solidjs/router";
      export function App() { return <p>{() => useLocation().pathname}</p>; }`),
    ).toEqual(["router-location:useLocation"]);
    expect(
      await router(
        `export function App(props: any) { return <ul><li>{props.params.id}</li>{() => { const read = () => props.params.taskId; return read(); }}</ul>; }`,
      ),
    ).toEqual(["route-props:params.id", "route-props:params.taskId"]);
    // A handler reading location over-marks (a re-render), never a missed render-time read.
    expect(
      await router(
        `export function App(props: any) { return <button onClick={() => console.log(props.location.search)}>go</button>; }`,
      ),
    ).toEqual(["route-props:location"]);
    // Captured browser, state and opaque evidence keeps its preparation meaning: the callback has not run.
    expect(
      await reasons(
        `export function App() { return <button onClick={() => { document.title = "x"; [1].map(String); }}>go</button>; }`,
      ),
    ).toEqual([]);
  });

  test("a function passed by reference may run in the render; an unused module-scope function does not", async () => {
    // Solid calls a function child during the render, whether it is inline or a reference.
    expect(
      await router(`import { useLocation } from "@solidjs/router";
      function crumb() { return useLocation().pathname; }
      export function App() { return <p>{crumb}</p>; }`),
    ).toEqual(["router-location:useLocation"]);
    expect(
      await router(
        `import { crumb } from "./nav";
      export function App() { return <p>{crumb}</p>; }`,
        [
          {
            path: "app/nav.tsx",
            source: `import { useLocation } from "@solidjs/router";
      export function crumb() { return useLocation().pathname; }\n`,
          },
        ],
      ),
    ).toEqual(["router-location:useLocation"]);
    expect(
      await router(`import { useLocation } from "@solidjs/router";
      const crumb = () => useLocation().pathname;
      export function App() { return <p>{crumb}</p>; }`),
    ).toEqual(["router-location:useLocation"]);
    // Declaring one at module scope, in the entry module or an imported one, runs nothing.
    expect(
      await router(`import { useLocation } from "@solidjs/router";
      export const Crumb = () => <p>{useLocation().pathname}</p>;
      export function App() { return <p>hi</p>; }`),
    ).toEqual([]);
    expect(
      await router(
        `import { Other } from "./nav";
      export function App() { return <p>{Other}</p>; }`,
        [
          {
            path: "app/nav.tsx",
            source: `import { useParams } from "@solidjs/router";
      export const Other = 1;
      export const NavLink = () => <a>{useParams().id}</a>;\n`,
          },
        ],
      ),
    ).toEqual([]);
  });

  test("route props that escape static member reads are conservative", async () => {
    const escapes = [
      `export function App(props: any) { const { location } = props; return <p>{location.pathname}</p>; }`,
      `export function App(props: any) { const p = props; return <p>{p.location.pathname}</p>; }`,
      `import { crumbs } from "./crumbs";
       export function App(props: any) { return <p>{crumbs(props)}</p>; }`,
      `export function App(props: any) { const name = "location"; return <p>{props[name].pathname}</p>; }`,
    ];
    for (const source of escapes) {
      expect(
        await router(source, [
          {
            path: "app/crumbs.ts",
            source: "export const crumbs = (p: any) => p.location.pathname;\n",
          },
        ]),
      ).toContain("route-props:escape");
    }
  });
});

import { nativeFactsViewV1, normalizeProjectModules } from "@karst/nf-transform";
import { describe, expect, test } from "vitest";
import { nativeSolidDataOperationsOf } from "@karst/atlas";
import { deriveAuthenticatedAuthoredSiteRoster } from "../src/authored-site-occurrences";
import { admittedNativeClientInput } from "../src/client-revision-core";
import { deriveProject, normalizeOptionsForDerive } from "../src/project-derive";
import { prepareUiPlacementV1, uiPlacementOriginV1 } from "../src/ui-placement-projection";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership";
import { refuseUnhydratedRouteBodyV1, routeHydratedPlacementV1 } from "../src/ui-plan-emission";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

async function prepare(source: string) {
  return prepareUiPlacementV1(
    await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive(),
    }),
  );
}

function summary(projection: Awaited<ReturnType<typeof prepare>>) {
  return Object.fromEntries(
    projection.declarations.map((row) => [
      row.declaration.localName,
      {
        placement: row.placement,
        initial: row.initial,
      },
    ]),
  );
}

describe("source-owned placement preparation", () => {
  test("project derivation leaves placement to the UI delivery path", async () => {
    const source = `import { createSignal } from "solid-js";
       export function App() { const [text, setText] = createSignal("draft");
         return <button onClick={() => setText("changed")}>{text()}</button>; }`;
    const project = await deriveProject([{ path: "app/main.tsx", source }], {
      routing: undefined,
      artifactPins: { programId: "s2-project", activationId: "s2-activation" },
    });
    expect(Object.hasOwn(project, "uiPlacement")).toBe(false);
    const projection = await prepare(source);
    expect(summary(projection).App).toEqual({ placement: "client", initial: "ssr" });
    expect(uiPlacementOriginV1(projection).rows.length).toBeGreaterThan(0);
  });
  test("separates a static server shell from an interactive editor while admitting initial SSR", async () => {
    const projection = await prepare(`import { createSignal } from "solid-js";
      export function Summary() { return <p>Summary</p>; }
      export function Editor() {
        const [text, setText] = createSignal("draft");
        return <button onClick={() => setText("changed")}>{text()}</button>;
      }
      export function App() { return <main><Summary /><Editor /></main>; }`);
    expect(summary(projection)).toEqual({
      App: { placement: "server", initial: "ssr" },
      Summary: { placement: "server", initial: "ssr" },
      Editor: { placement: "client", initial: "ssr" },
    });
    expect(projection.crossings).toHaveLength(2);
    expect(uiPlacementOriginV1(projection).rows.length).toBeGreaterThan(3);
  });

  test("a component element whose head is a lexical value keeps its owner on the client", async () => {
    const projection = await prepare(`import { For } from "solid-js";
      export function Dot() { return <span>.</span>; }
      export function App() {
        const items = [{ icon: Dot }];
        return <For each={items}>{(item) => { const Icon = item.icon; return <Icon />; }}</For>;
      }`);
    expect(summary(projection).App).toEqual({ placement: "client", initial: "ssr" });
    expect(
      projection.declarations.find((row) => row.declaration.localName === "App")!.reasons,
    ).toContain("unresolved-component");
  });

  test("module-scope JSX that names a component or handles an event hydrates every component that can read its module", async () => {
    const editor = `import { createSignal } from "solid-js";
      export function Editor() { const [n, setN] = createSignal(0); return <button onClick={() => setN(n() + 1)}>{n()}</button>; }`;
    // A helper function: the component it names has no declaration that could own a crossing.
    const helper = await prepare(`${editor}
      const cell = () => <Editor />;
      export function Plain() { return <p>plain</p>; }
      export function App() { return <main><Plain />{cell()}</main>; }`);
    expect(summary(helper)).toEqual({
      App: { placement: "client", initial: "ssr" },
      Editor: { placement: "client", initial: "ssr" },
      Plain: { placement: "client", initial: "ssr" },
    });
    expect(
      helper.declarations.find((row) => row.declaration.localName === "App")!.reasons,
    ).toContain("unresolved-component");
    // A data array's cell callback with an event handler on an intrinsic element.
    const data = await prepare(`import { For } from "solid-js";
      const columns = [{ cell: (text: string) => <button onClick={() => console.log(text)}>{text}</button> }];
      export function App() { return <For each={columns}>{(column) => <div>{column.cell("x")}</div>}</For>; }`);
    expect(summary(data).App).toEqual({ placement: "client", initial: "ssr" });
    expect(data.declarations[0]!.reasons).toContain("event-or-ref");
    // Static module-scope JSX leaves its readers on the server.
    const still = await prepare(`const cell = (text: string) => <b>{text}</b>;
      export function App() { return <main>{cell("x")}</main>; }`);
    expect(summary(still).App).toEqual({ placement: "server", initial: "ssr" });
  });

  test("a ref keeps its owner on the client, in a component and in module-scope JSX", async () => {
    // Authored `ref={…}` is an attribute named `ref`, in both spellings.
    for (const ref of ["{(el) => { el.focus(); }}", "{input}"]) {
      const direct = await prepare(`export function Plain() { return <p>plain</p>; }
        export function App() { let input: HTMLInputElement | undefined; return <main><Plain /><input ref=${ref} /></main>; }`);
      const app = direct.declarations.find((row) => row.declaration.localName === "App")!;
      expect([app.placement, app.reasons]).toEqual(["client", ["event-or-ref"]]);
    }
    const helper = await prepare(`const field = () => <input ref={(el) => { el.focus(); }} />;
      export function App() { return <main>{field()}</main>; }`);
    const app = helper.declarations.find((row) => row.declaration.localName === "App")!;
    expect([app.placement, app.reasons]).toEqual(["client", ["event-or-ref"]]);
  });

  test("module-scope JSX whose tag is a parameter member or a nested binding hydrates its readers", async () => {
    // A lexical head: the component it holds is unknown here, so it may be interactive.
    for (const body of [
      "(item: { icon: () => unknown }) => <item.icon />",
      "(item: { icon: () => unknown }) => { const Icon = item.icon; return <Icon />; }",
    ]) {
      const projection = await prepare(`function Dot() { return <span>.</span>; }
        const cell = ${body};
        export function App() { return <main>{cell({ icon: Dot })}</main>; }`);
      const app = projection.declarations.find((row) => row.declaration.localName === "App")!;
      expect([app.placement, app.reasons]).toEqual(["client", ["unresolved-component"]]);
    }
  });

  test("module-scope JSX in an imported module reaches the components that import it, not their siblings", async () => {
    const files = [
      {
        path: "app/columns.tsx",
        source: `import { createSignal } from "solid-js";
        function Editor() { const [n, setN] = createSignal(0); return <button onClick={() => setN(n() + 1)}>{n()}</button>; }
        export const createColumns = () => [{ cell: () => <Editor /> }];`,
      },
      {
        path: "app/table.tsx",
        source: `import { For } from "solid-js";
        import { createColumns } from "./columns";
        export function Table() { return <For each={createColumns()}>{(column) => <div>{column.cell()}</div>}</For>; }`,
      },
      { path: "app/note.tsx", source: `export function Note() { return <p>note</p>; }` },
    ];
    const projection = prepareUiPlacementV1(
      await normalizeProjectModules(files, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        ...normalizeOptionsForDerive(),
      }),
    );
    expect(summary(projection)).toMatchObject({
      Table: { placement: "client", initial: "ssr" },
      Note: { placement: "server", initial: "ssr" },
    });
  });

  test("under file pages a client read of the generated page manifest hydrates each page's default component", async () => {
    const files = [
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
        import { pageRoutes } from "virtual:file-routes";
        export function Shell() { const [n, setN] = createSignal(0);
          return <button onClick={() => setN(n() + 1)}>{pageRoutes.length}{n()}</button>; }`,
      },
      {
        path: "app/routes/index.tsx",
        source: `export default function Home() { return <h1>Home</h1>; }`,
      },
      { path: "app/plain.tsx", source: `export function Plain() { return <p>plain</p>; }` },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive(),
    });
    const pages = prepareUiPlacementV1(project, { filePageModules: ["app/routes/index.tsx"] });
    expect(summary(pages)).toMatchObject({
      Shell: { placement: "client" },
      Home: { placement: "client" },
      Plain: { placement: "server" },
    });
    expect(pages.declarations.find((row) => row.declaration.localName === "Home")!.reasons).toEqual(
      ["client-value"],
    );
    // The manifest names no page without the file-page roster.
    expect(summary(prepareUiPlacementV1(project)).Home).toEqual({
      placement: "server",
      initial: "ssr",
    });
  });

  test("rendering an authored Router neither hydrates its renderer nor reads the pages its table names", async () => {
    const files = [
      {
        path: "app/router.ts",
        source: `import { pageRoutes } from "virtual:file-routes";
        import { createRouter } from "@solidjs/router";
        import { fileRoutes } from "@solidjs/router/fs";
        export const Router = createRouter({ routes: fileRoutes(pageRoutes) });`,
      },
      {
        path: "app/main.tsx",
        source: `import { Router } from "./router";
        export default function App() { return <Router>{(props) => <main>{props.children}</main>}</Router>; }`,
      },
      {
        path: "app/routes/index.tsx",
        source: `import { createSignal } from "solid-js";
        function Counter() { const [n, setN] = createSignal(0);
          return <button onClick={() => setN(n() + 1)}>{n()}</button>; }
        export default function Home() { return <h1>Home<Counter /></h1>; }`,
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...normalizeOptionsForDerive(),
    });
    const projection = prepareUiPlacementV1(project, { filePageModules: ["app/routes/index.tsx"] });
    expect(summary(projection)).toEqual({
      App: { placement: "server", initial: "ssr" },
      Home: { placement: "server", initial: "ssr" },
      Counter: { placement: "client", initial: "ssr" },
    });
    // `<main>` around the route content is chrome: no component passes the Router through.
    expect(projection.router).toEqual({ passThrough: null });
    const passThrough = await normalizeProjectModules(
      files.map((file) =>
        file.path === "app/main.tsx"
          ? {
              ...file,
              source: file.source.replace("<main>{props.children}</main>", "props.children"),
            }
          : file,
      ),
      { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
    );
    expect(
      prepareUiPlacementV1(passThrough, { filePageModules: ["app/routes/index.tsx"] }).router
        ?.passThrough,
    ).toMatchObject({ localName: "App" });
    // A separate default export and a wrapper that renders the pass-through component.
    for (const [main, expected] of [
      ["function App() { return <Router />; }\nexport default App;", { localName: "App" }],
      [
        "function App() { return <Router />; }\nexport default function Root() { return <div><App /></div>; }",
        null,
      ],
    ] as const) {
      const project = await normalizeProjectModules(
        files.map((file) =>
          file.path === "app/main.tsx"
            ? { ...file, source: `import { Router } from "./router";\n${main}` }
            : file,
        ),
        { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
      );
      const router = prepareUiPlacementV1(project, {
        filePageModules: ["app/routes/index.tsx"],
      }).router;
      expect(router?.passThrough ?? null, main).toEqual(
        expected === null ? null : expect.objectContaining(expected),
      );
    }
    // A level's Router keeps only `routes`, `base` and `preloadLinks`.
    for (const [options, expected] of [
      ['base: "/app", preloadLinks: false', { localName: "App" }],
      ["transformUrl: (url) => url", null],
    ] as const) {
      const project = await normalizeProjectModules(
        files.map((file) =>
          file.path === "app/router.ts"
            ? {
                ...file,
                source: file.source.replace(
                  "fileRoutes(pageRoutes)",
                  `fileRoutes(pageRoutes), ${options}`,
                ),
              }
            : file.path === "app/main.tsx"
              ? {
                  ...file,
                  source: file.source.replace("<main>{props.children}</main>", "props.children"),
                }
              : file,
        ),
        { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
      );
      const router = prepareUiPlacementV1(project, {
        filePageModules: ["app/routes/index.tsx"],
      }).router;
      expect(router?.passThrough ?? null, options).toEqual(
        expected === null ? null : expect.objectContaining(expected),
      );
    }
  });

  test("the render prop of an authored Router runs during the render: its client values hydrate the renderer", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `import { createRouter } from "@solidjs/router";
          import { createSignal, onMount } from "solid-js";
          function Home() { return <h1>Home</h1>; }
          const Router = createRouter({ routes: [{ path: "/", component: Home }] });
          export default function App() {
            return <Router>{(props) => {
              const [open, setOpen] = createSignal(false);
              onMount(() => setOpen(true));
              return <main data-open={open()}>{props.children}</main>;
            }}</Router>;
          }`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
    );
    // The client App's browser code names the table's Home (value reach), so Home follows it.
    expect(summary(prepareUiPlacementV1(project))).toMatchObject({
      App: { placement: "client" },
      Home: { placement: "client" },
    });
  });

  test("a client component hydrates each component it reads as a value, in its body or through a module scope", async () => {
    const page = (
      scope: string,
      local: string,
      body: string,
      app = "",
    ) => `import { createSignal } from "solid-js";
      export function Dot() { return <i>dot</i>; }
      export function Plain() { return <p>plain</p>; }
      ${scope}
      export function Counter() { const [n, setN] = createSignal(0); ${local}
        return <button onClick={() => setN(n() + 1)}>${body}{n()}</button>; }
      export function App() { return <main><Plain />${app}<Counter /></main>; }`;
    for (const source of [
      // A body alias, a module-scope table, and a module-scope function that returns the component.
      page("", "const Icon = Dot;", "<Icon />"),
      page("const icons = [{ icon: Dot }];", "", "{icons.map((row) => <row.icon />)}"),
      page("const pick = () => Dot;", "const Icon = pick();", "<Icon />"),
    ]) {
      const projection = await prepare(source);
      expect(summary(projection)).toEqual({
        App: { placement: "server", initial: "ssr" },
        Plain: { placement: "server", initial: "ssr" },
        Counter: { placement: "client", initial: "ssr" },
        Dot: { placement: "client", initial: "ssr" },
      });
      expect(
        projection.declarations.find((row) => row.declaration.localName === "Dot")!.reasons,
      ).toEqual(["client-value"]);
      // No tag names it, so no crossing does: it hydrates inside the island that reads it.
      expect(projection.crossings.map((crossing) => crossing.child.localName).sort()).toEqual([
        "Counter",
        "Plain",
      ]);
    }
    // Only a client reader delivers it. A server component that reads the table, and a module
    // scope no client component reads a name of, leave the component on the server.
    const server = await prepare(page("const icons = [{ icon: Dot }];", "", "", "{icons.length}"));
    expect(summary(server).Dot).toEqual({ placement: "server", initial: "ssr" });
    expect(summary(server).App).toEqual({ placement: "server", initial: "ssr" });
  });

  test("a module scope read across files delivers every component its statements name", async () => {
    const files = [
      {
        path: "app/dot.tsx",
        source: `export function Dot() { return <i>dot</i>; }
        export function Other() { return <b>other</b>; }
        export function Third() { return <u>third</u>; }`,
      },
      // `Icon` is a scope name of this file, so its reader reads the whole scope record.
      {
        path: "app/icons.ts",
        source: `import { Dot, Other } from "./dot";
        export const Icon = Dot;
        export const table = [Other];`,
      },
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
        import { Third } from "./dot";
        import { Icon } from "./icons";
        export const registry = [Third];
        export function Counter() { const [n, setN] = createSignal(0);
          return <button onClick={() => setN(n() + 1)}><Icon />{n()}</button>; }
        export function App() { return <main><Counter /></main>; }`,
      },
    ];
    const projection = prepareUiPlacementV1(
      await normalizeProjectModules(files, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        ...normalizeOptionsForDerive(),
      }),
    );
    expect(summary(projection)).toEqual({
      App: { placement: "server", initial: "ssr" },
      Counter: { placement: "client", initial: "ssr" },
      Dot: { placement: "client", initial: "ssr" },
      Other: { placement: "client", initial: "ssr" },
      // `Counter` reads no name of its own file's scope.
      Third: { placement: "server", initial: "ssr" },
    });
  });

  test("retains getter/callback relationships inside a larger hydrated subtree", async () => {
    const projection = await prepare(`import { createSignal } from "solid-js";
      export function List(props: { text: () => string }) { return <p>{props.text()}</p>; }
      export function App() {
        const [text, setText] = createSignal("draft");
        return <main><button onClick={() => setText("new")}>Change</button><List text={text} /></main>;
      }`);
    expect(summary(projection)).toEqual({
      App: { placement: "client", initial: "ssr" },
      List: { placement: "client", initial: "ssr" },
    });
    expect(projection.crossings[0]?.inputs).toBeNull();
  });

  test("browser-only rendering is distinct from event-only browser use", async () => {
    const projection = await prepare(`export function Browser() { return <p>{document.title}</p>; }
      export function Button() { return <button onClick={() => { document.title = "clicked"; }}>Click</button>; }
      export function App() { return <main><Browser /><Button /></main>; }`);
    expect(summary(projection).Browser).toEqual({ placement: "client", initial: "client-only" });
    expect(summary(projection).Button).toEqual({ placement: "client", initial: "ssr" });
    expect(summary(projection).App).toEqual({ placement: "server", initial: "ssr" });
  });

  test("an uncertain browser branch keeps SSR and a client implementation for recovery", async () => {
    const projection = await prepare(`export function App(props: { active: boolean }) {
      return <p>{props.active ? document.title : "idle"}</p>;
    }`);
    expect(summary(projection).App).toEqual({ placement: "client", initial: "ssr" });
  });

  test("keeps context consumers in their connected provider scope", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/theme.ts",
          source: `import { createContext } from "solid-js";
        export const Theme = createContext("light");`,
        },
        {
          path: "app/main.tsx",
          source: `import { useContext } from "solid-js";
        import { Theme } from "./theme";
        export function Reader() { return <p>{useContext(Theme)}</p>; }
        export function App() { return <Theme value="dark"><Reader /></Theme>; }`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
    );
    const projection = prepareUiPlacementV1(project);
    expect(summary(projection).Reader?.placement).toBe("client");
    expect(summary(projection).App?.placement).toBe("client");
    expect(projection.declarations.every((row) => row.initial === "ssr")).toBe(true);
  });

  test("proposes independent child regions but preserves authored grouping", async () => {
    const definitions = `export function First() { return <p>First</p>; }
      export function Second() { return <p>Second</p>; }`;
    const independent = await prepare(`${definitions}
      export function App() { return <main><First /><Second /></main>; }`);
    expect(independent.revealCandidates).toHaveLength(2);
    const grouped = await prepare(`import { Loading, Reveal } from "solid-js";
      ${definitions}
      export function App() { return <Reveal><Loading fallback={<p>Waiting</p>}><main><First /><Second /></main></Loading></Reveal>; }`);
    expect(grouped.revealCandidates).toHaveLength(0);
    expect(grouped.authoredRegions.map((row) => row.kind)).toEqual(["Reveal", "Loading"]);
  });

  test("does not invent independently addressable regions inside an unresolved branch", async () => {
    const projection = await prepare(`export function Child() { return <p>Child</p>; }
      export function App(props: { enabled: boolean }) {
        return props.enabled ? <main><Child /></main> : <aside>Waiting</aside>;
      }`);
    expect(projection.revealCandidates).toHaveLength(0);
  });

  test("a side-effect import's initializer places its importer; editing it invalidates the retained analysis", async () => {
    const main = {
      path: "app/main.tsx",
      source: `import "./poly";
      export function App() { return <p>Ready</p>; }`,
    };
    const project = (poly: string) =>
      normalizeProjectModules([main, { path: "app/poly.ts", source: poly }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        ...normalizeOptionsForDerive(),
      });
    const browser = await project("export const title = document.title;\n");
    const first = prepareUiPlacementV1(browser);
    expect(summary(first).App).toEqual({ placement: "client", initial: "client-only" });
    const analyzed: string[] = [];
    const observeAnalysis = (path: string) => analyzed.push(path);
    // The importer is unchanged; only the side-effect module's NF moved.
    const server = prepareUiPlacementV1(await project('export const title = "server";\n'), {
      previous: first,
      observeAnalysis,
    });
    expect(analyzed).toEqual(["app/main.tsx"]);
    expect(summary(server).App).toEqual({ placement: "server", initial: "ssr" });
    analyzed.length = 0;
    prepareUiPlacementV1(browser, { previous: first, observeAnalysis });
    expect(analyzed).toEqual([]);
  });

  test("refuses a supplied native-fact view over another NF", async () => {
    const project = (text: string) =>
      normalizeProjectModules(
        [{ path: "app/main.tsx", source: `export function App() { return <p>${text}</p>; }` }],
        { catalogRecords: NO_CATALOG_RECORDS_V1, ...normalizeOptionsForDerive() },
      );
    const stale = await project("Old");
    const view = nativeFactsViewV1({
      files: stale.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
    });
    expect(summary(prepareUiPlacementV1(stale, { view })).App).toEqual({
      placement: "server",
      initial: "ssr",
    });
    const current = await project("New");
    expect(() => prepareUiPlacementV1(current, { view })).toThrow(
      "native fact view does not read the current NF of app/main.tsx",
    );
  });

  test("the preparation origin cannot be minted by copying a plan", async () => {
    const projection = await prepare(`export function App() { return <p>Ready</p>; }`);
    expect(() => uiPlacementOriginV1({ ...projection })).toThrow("preparation origin");
    expect(Object.isFrozen(projection.declarations)).toBe(true);
    expect(Object.isFrozen(projection.declarations[0]?.reasons)).toBe(true);
  });
  test("retains dynamic browser occurrences with their native parent until a key is proved", async () => {
    const projection = await prepare(`import { For } from "solid-js";
      export function Editor() { return <button onClick={() => {}}>Edit</button>; }
      export function App() { return <For each={[1, 2]}>{(item) => <Editor />}</For>; }`);
    expect(summary(projection).App).toEqual({ placement: "client", initial: "ssr" });
    expect(projection.crossings[0]?.inputs).toBeNull();
  });
  test("selects an exact keyed For row input and leaves its native parent on the server", async () => {
    const projection = await prepare(`import { For } from "solid-js";
      export function Editor(props: { item: { id: string; name: string } }) {
        return <button onClick={() => {}}>{props.item.name}</button>; }
      export function App() { return <For each={[{ id: "a", name: "A" }]}
        keyed={(row) => row.id}>{(row) => <Editor item={row()} />}</For>; }`);
    expect(summary(projection).App).toEqual({ placement: "server", initial: "ssr" });
    expect(summary(projection).Editor).toEqual({ placement: "client", initial: "ssr" });
    const crossing = projection.crossings.find((row) => row.child.localName === "Editor");
    expect(crossing).toMatchObject({
      key: "entity",
      inputs: [{ name: "item", kind: "native-data" }],
      entityKey: { input: "item", path: ["id"] },
    });
  });
});

/** Placement and native Router data of a project, as gate sealing receives them. */
async function sealInputs(
  source: string | readonly { path: string; source: string }[],
  membership?: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const sources = typeof source === "string" ? [{ path: "app/main.tsx", source }] : source;
  const options = membership === undefined ? {} : { authorImportableMembership: membership };
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive(options),
  });
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: "s5", activationId: "s5" },
    ...options,
  });
  const sourceRoster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "s5",
    walEpoch: "e",
    seq: 0,
    projectId: `npr2_b3:${"a".repeat(32)}`,
  });
  const input = await admittedNativeClientInput({
    project,
    authoredSiteRoster: sourceRoster,
    projectId: "s5",
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness,
    nativeRouterActions: derived.nativeRouterActions,
  });
  const preparation = prepareUiPlacementV1(project);
  const placement = routeHydratedPlacementV1(preparation, input.nativeSolidDataOperations!);
  return {
    preparation,
    placement,
    router: nativeSolidDataOperationsOf(input.nativeSolidDataOperations!).router,
  };
}

// The Router renders a route body from its route table; no Frame slot can address it. A body that
// must hydrate is live only as a client level of a levelled chain or under a whole-page root.
describe("seal-time route-body placement", () => {
  const routed = (
    home: string,
    routes = `{ path: "/", component: Home }, { path: "/about", component: About }`,
  ) =>
    sealInputs(`import { createRouter } from "@solidjs/router";
      import { createSignal } from "solid-js";
      export function Counter() { const [count, setCount] = createSignal(0);
        return <button onClick={() => setCount(count() + 1)}>{count()}</button>; }
      ${home}
      export function About() { return <main><h1>About</h1></main>; }
      const Router = createRouter({ routes: [${routes}] });
      export default function App() { return <Router>{(props) => props.children}</Router>; }`);
  const interactiveHome = `export function Home() { const [count, setCount] = createSignal(0);
      return <main><button onClick={() => setCount(count() + 1)}>{count()}</button></main>; }`;
  /** Server shell -> client `Guarded` layout -> server leaf (a levelled chain). */
  const levelled = (routeExtra = "") =>
    sealInputs(`import { createRouter } from "@solidjs/router";
      import { createSignal } from "solid-js";
      export function Shell(props: { children?: unknown }) { return <main><h1>shell</h1>{props.children}</main>; }
      export function Guarded(props: { children?: unknown }) { const [open, setOpen] = createSignal(true);
        return <section><button onClick={() => setOpen(!open())}>toggle</button>{open() ? props.children : null}</section>; }
      export function Leaf() { return <p>leaf</p>; }
      const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [
        { path: "/g", component: Guarded, children: [{ path: "/:id", component: Leaf${routeExtra} }] },
      ] }] });
      export default function App() { return <Router>{(props) => props.children}</Router>; }`);
  const coarsened = ({ preparation, placement }: Awaited<ReturnType<typeof sealInputs>>) => {
    expect(placement).not.toBe(preparation);
    expect(placement.declarations.filter((row) => row.placement === "server")).toEqual([]);
    // The coarsened placement keeps its preparation origin for sealing.
    expect(uiPlacementOriginV1(placement)).toBe(uiPlacementOriginV1(preparation));
  };
  test("a client-placed route component hydrates every component", async () => {
    const inputs = await routed(interactiveHome);
    expect(summary(inputs.preparation).About).toEqual({ placement: "server", initial: "ssr" });
    coarsened(inputs);
    expect(
      inputs.placement.declarations.find((row) => row.declaration.localName === "About")?.reasons,
    ).toEqual(["client-route"]);
  });
  test("an inline arrow route body hydrates every component", async () => {
    coarsened(
      await routed(
        interactiveHome,
        `{ path: "/", component: () => <Home /> }, { path: "/about", component: About }`,
      ),
    );
  });
  test("a server route body keeps its island", async () => {
    const { preparation, placement } = await routed(
      "export function Home() { return <main><Counter /></main>; }",
    );
    expect(placement).toBe(preparation);
    expect(summary(placement)).toEqual({
      App: { placement: "server", initial: "ssr" },
      Home: { placement: "server", initial: "ssr" },
      About: { placement: "server", initial: "ssr" },
      Counter: { placement: "client", initial: "ssr" },
    });
  });
  test("a client layout between server levels stays levelled", async () => {
    const { preparation, placement } = await levelled();
    expect(placement).toBe(preparation);
    expect(summary(placement)).toEqual({
      App: { placement: "server", initial: "ssr" },
      Shell: { placement: "server", initial: "ssr" },
      Guarded: { placement: "client", initial: "ssr" },
      Leaf: { placement: "server", initial: "ssr" },
    });
  });
  test("app metadata K5: the shipped entry is a client level under delivery.ssr, and so are its routes", async () => {
    // `<Title>` and `<Meta>` are package components placement cannot resolve, so the entry is a
    // client level; the route levels below it follow.
    const { placement } = await sealInputs(
      [
        {
          path: "app/app-config.ts",
          source: `import type { AppConfig } from "karst/catalog";
          export const app: AppConfig = { name: "Task Tracker", description: "Track tasks." };`,
        },
        {
          path: "app/main.tsx",
          source: `import { Meta, Title } from "@solidjs/meta";
          import { createRouter } from "@solidjs/router";
          import { provideApp } from "karst/catalog";
          import { Show } from "solid-js";
          import { app } from "./app-config";
          export function Home() { return <main><h1>Home</h1></main>; }
          export function About() { return <main><h1>About</h1></main>; }
          const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: About }] });
          export default function App() {
            provideApp(app);
            return (
              <>
                <Title>{app.title ?? app.name}</Title>
                <Show when={app.description}>
                  <Meta name="description" content={app.description} />
                </Show>
                <Router>{(props) => props.children}</Router>
              </>
            );
          }`,
        },
      ],
      acceptedSourceAuthorImportableMembership(),
    );
    const final = summary(placement);
    expect([final.App!.placement, final.Home!.placement, final.About!.placement]).toEqual([
      "client",
      "client",
      "client",
    ]);
  });
  test("arrow-const route and JSX components place like their function spelling (#995)", async () => {
    const { preparation, placement } =
      await sealInputs(`import { createRouter } from "@solidjs/router";
      import { createSignal } from "solid-js";
      export const Counter = () => { const [count, setCount] = createSignal(0);
        return <button onClick={() => setCount(count() + 1)}>{count()}</button>; };
      export const Shell = (props: { children?: unknown }) => <main><h1>shell</h1>{props.children}</main>;
      export const Guarded = (props: { children?: unknown }) => { const [open, setOpen] = createSignal(true);
        return <section><button onClick={() => setOpen(!open())}>toggle</button>{open() ? props.children : null}</section>; };
      export const Leaf = () => <p>leaf<Counter /></p>;
      const Router = createRouter({ routes: [{ path: "/", component: Shell, children: [
        { path: "/g", component: Guarded, children: [{ path: "/:id", component: Leaf }] },
      ] }] });
      export default function App() { return <Router>{(props) => props.children}</Router>; }`);
    expect(placement).toBe(preparation);
    expect(summary(placement)).toEqual({
      App: { placement: "server", initial: "ssr" },
      Counter: { placement: "client", initial: "ssr" },
      Shell: { placement: "server", initial: "ssr" },
      Guarded: { placement: "client", initial: "ssr" },
      Leaf: { placement: "server", initial: "ssr" },
    });
  });
  test("only leaf chains decide: a client layout under an outlet root with a server leaf stays levelled", async () => {
    // The layout's own chain [outlet root, Guarded] has no server level; it is no document.
    const { preparation, placement } =
      await sealInputs(`import { createRouter } from "@solidjs/router";
      import { createSignal } from "solid-js";
      export function Guarded(props: { children?: unknown }) { const [open, setOpen] = createSignal(true);
        return <section><button onClick={() => setOpen(!open())}>toggle</button>{open() ? props.children : null}</section>; }
      export function Leaf() { return <p>leaf</p>; }
      export function About() { return <main><h1>About</h1></main>; }
      const Router = createRouter({ routes: [{ path: "/", component: Guarded, children: [{ path: "/leaf", component: Leaf }] },
        { path: "/about", component: About }] });
      export default function App() { return <Router>{(props) => props.children}</Router>; }`);
    expect(placement).toBe(preparation);
  });
  test("an all-client routed app hydrates as a whole page", async () => {
    coarsened(
      await sealInputs(`import { createRouter } from "@solidjs/router";
      import { createSignal } from "solid-js";
      export function Home() { const [count, setCount] = createSignal(0);
        return <button onClick={() => setCount(count() + 1)}>{count()}</button>; }
      export function About() { const [count, setCount] = createSignal(0);
        return <button onClick={() => setCount(count() + 1)}>{count()}</button>; }
      const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: About }] });
      export default function App() { return <Router>{(props) => props.children}</Router>; }`),
    );
  });
  test("a client route level of a project whose routes are not streamable hydrates every component", async () => {
    const inputs = await levelled(`, matchFilters: { id: ["a", "b"] }`);
    coarsened(inputs);
    expect(
      inputs.placement.declarations.find((row) => row.declaration.localName === "Shell")?.reasons,
    ).toEqual(["client-route"]);
  });
  test("sealing refuses a route body that must hydrate outside a levelled chain and a client root", () => {
    const router = {
      rootRouteId: "r",
      routes: [
        { routeId: "r", children: ["a"] },
        { routeId: "a", children: [] },
      ],
    } as never;
    const client = {
      entryKey: "assets/m/b3-x.js",
      exportName: "default",
      declarationSlot: "app/main.tsx#routes",
    };
    const plan = (root: string, leaf: string, entry: typeof client | null) =>
      ({
        entry: { server: client, client: entry },
        routes: [
          { routeId: "r", render: root },
          { routeId: "a", render: leaf },
        ],
      }) as never;
    for (const [root, leaf] of [
      ["outlet", "client"],
      ["outlet", "unbound"],
      ["server", "unbound"],
    ]) {
      expect(() => refuseUnhydratedRouteBodyV1(plan(root!, leaf!, null), router)).toThrow(
        expect.objectContaining({
          code: "KST_UI_PLAN_INVALID",
          params: { reason: "reference", field: "route-body-unhydrated" },
          repair: {
            id: "report-system-fault",
            params: { reason: "reference", field: "route-body-unhydrated" },
          },
        }),
      );
      expect(() => refuseUnhydratedRouteBodyV1(plan(root!, leaf!, client), router)).not.toThrow();
    }
    // A levelled chain mounts its client level; an all-server chain has nothing to hydrate.
    expect(() => refuseUnhydratedRouteBodyV1(plan("server", "client", null), router)).not.toThrow();
    expect(() => refuseUnhydratedRouteBodyV1(plan("server", "server", null), router)).not.toThrow();
  });
});

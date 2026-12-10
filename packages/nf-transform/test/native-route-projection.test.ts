/**
 * The shared route projection: one page-tree owner and its rows, from a
 * `createRouter` table or from the file-route inventory, with stable file-route identities.
 */
import type { RoutingConfigurationV1 } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { nativeFactsViewV1, type NativeFactsViewV1 } from "../src/native-facts";
import {
  fileRouteInventoryV1,
  fileRouteModuleFactsV1,
  type FileRouteInventoryV1,
} from "../src/native-facts-file-routes";
import {
  nativeFileRouteDiagnosticsV1,
  nativeModuleTagSlotsV1,
  nativeRouterOwnerDiagnosticsV1,
  nativeFileRouteIdV1,
  nativeFileRouteOutletIdV1,
  nativeRouteProjectionV1,
  nativeRouteRootIdV1,
  type NativeFileRouteRowV1,
  type NativeRouteProjectionV1,
} from "../src/native-route-projection";
import { normalizeProjectModules } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const FILES: RoutingConfigurationV1 = Object.freeze({ directory: "src/routes", pages: "files" });
const SCOPE = "project-a";
const ROOT = [
  'import { createRouter } from "@solidjs/router";',
  'import { fileRoutes } from "@solidjs/router/fs";',
  'import { pageRoutes } from "virtual:file-routes";',
  "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });",
].join("\n");
const page = (name = "Page") => `export default function ${name}() { return <h1>${name}</h1>; }`;

interface Snapshot {
  readonly view: NativeFactsViewV1;
  readonly paths: readonly string[];
  readonly inventory?: FileRouteInventoryV1;
}

async function snapshot(
  files: Readonly<Record<string, string>>,
  routing?: RoutingConfigurationV1,
): Promise<Snapshot> {
  const normalized = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
  );
  const view = nativeFactsViewV1({
    files: normalized.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
  const paths = normalized.files.map((file) => file.path);
  if (routing === undefined) return { view, paths };
  const project = { moduleAt: (path: string) => view.moduleAt(path) as never };
  const modules = normalized.files.flatMap(
    (file) => fileRouteModuleFactsV1(project, routing, file.path, file.nf) ?? [],
  );
  return {
    view,
    paths,
    inventory: fileRouteInventoryV1({ routing, modules, reservedHostPath: () => undefined }),
  };
}

const project = (value: Snapshot, routing?: RoutingConfigurationV1): NativeRouteProjectionV1 =>
  nativeRouteProjectionV1({
    view: value.view,
    paths: value.paths,
    routing,
    inventory: value.inventory,
    projectScope: SCOPE,
  });

const fileRows = (projection: NativeRouteProjectionV1): readonly NativeFileRouteRowV1[] =>
  projection.rows.filter((route): route is NativeFileRouteRowV1 => route.source.kind === "file");

const byFile = (projection: NativeRouteProjectionV1) =>
  new Map(fileRows(projection).map((route) => [route.source.file, route]));

describe("declared owner", () => {
  test("projects the table's rows unchanged and owns them by its declaration", async () => {
    const value = await snapshot({
      "app/main.tsx": [
        'import { createRouter } from "@solidjs/router";',
        'import { About } from "./about";',
        "export function Home() { return <p>home</p>; }",
        'const Router = createRouter({ routes: [{ path: "/", component: Home, children: [{ path: "about", component: About }] }] });',
        "export default function App() { return <Router />; }",
      ].join("\n"),
      "app/about.tsx": "export function About() { return <p>about</p>; }",
    });
    for (const routing of [
      undefined,
      Object.freeze({ directory: "src/routes", pages: "explicit" as const }),
    ]) {
      const projection = project(value, routing);
      expect(projection.rows.map((route) => route.row)).toEqual(
        value.paths.flatMap((path) => value.view.routes(path)),
      );
      expect(
        projection.rows.every(
          (route) =>
            route.source.kind === "declared" &&
            route.row.kind !== "file-route" &&
            route.source.at === route.row.at,
        ),
      ).toBe(true);
      expect(projection.owner).toMatchObject({
        kind: "declaration",
        slot: "app/main.tsx#Router",
        call: { path: "app/main.tsx" },
      });
    }
  });

  test("owns a createRouter table by its const, anchored on its routes value, through defineRoute rows and a composing defineRoutes", async () => {
    const value = await snapshot({
      "src/router.tsx": [
        'import { createRouter, defineRoute, defineRoutes } from "@solidjs/router";',
        'import { About } from "./about";',
        "function Home() { return <p>home</p>; }",
        'const about = defineRoute({ path: "about", component: About });',
        "const nested = defineRoutes([about]);",
        'export const Router = createRouter({ routes: [defineRoute({ path: "/", component: Home, children: nested })] });',
      ].join("\n"),
      "src/about.tsx": "export function About() { return <p>about</p>; }",
    });
    const projection = project(value);
    expect(projection.owner).toMatchObject({
      kind: "declaration",
      slot: "src/router.tsx#Router",
      call: { path: "src/router.tsx" },
      anchor: { path: "src/router.tsx" },
    });
    // The consumed `defineRoute` / `defineRoutes` calls are not route calls of their own.
    const owner = projection.owner;
    if (owner?.kind !== "declaration") throw new Error("no declaration owner");
    const rows = projection.rows.flatMap((route) =>
      route.row.kind === "route" ? [route.row] : [],
    );
    expect(rows.map((row) => [row.routePath, row.call])).toEqual([
      ["/", owner.call.occurrence],
      ["about", owner.call.occurrence],
    ]);
  });

  test("a lazy row's component is the declaration its module exports, as a static row's", async () => {
    const table = (imports: string, component: string) =>
      [
        'import { createRouter } from "@solidjs/router";',
        'import { lazy } from "solid-js";',
        imports,
        `export const Router = createRouter({ routes: [{ path: "/about", component: ${component} }] });`,
      ].join("\n");
    const pages = {
      "src/pages/about.tsx":
        "export default function About() { return <p>about</p>; }\nexport function Team() { return <p>team</p>; }",
    };
    const row = async (imports: string, component: string) => {
      const value = await snapshot({ "src/router.tsx": table(imports, component), ...pages });
      const [route] = value.view.routes("src/router.tsx");
      if (route?.kind !== "route") throw new Error(`no route row for ${component}`);
      return route;
    };
    const about = await row('import About from "./pages/about";', "About");
    const team = await row('import { Team } from "./pages/about";', "Team");
    expect(about).toMatchObject({ lazy: null, component: { kind: "decl" } });
    for (const [imports, component, expected] of [
      ["", 'lazy(() => import("./pages/about"))', about],
      ["", 'lazy(() => import("./pages/about"), { export: "Team" })', team],
      ['const About = lazy(() => import("./pages/about"));', "About", about],
      ["", 'lazy(() => import("./pages/about"), {})', about],
      ['const About = lazy(() => import("./pages/about")) as never;', "About", about],
    ] as const) {
      const lazy = await row(imports, component);
      expect(lazy.lazy, component).toBe("read");
      expect(lazy.component, component).toEqual(expected.component);
    }
  });

  test("has no owner without a createRouter table or with several route calls", async () => {
    expect(
      project(
        await snapshot({ "app/main.tsx": "export default function App() { return <p />; }" }),
      ),
    ).toEqual({ owner: null, rows: [] });
    // An exported `defineRoutes` const no table reads is an ordinary value: no rows, no owner.
    const stray = await snapshot({
      "app/main.tsx":
        'import { defineRoutes } from "@solidjs/router";\nexport const routes = defineRoutes([{ path: "/" }]);\n' +
        "export default function App() { return <p />; }",
    });
    expect(stray.view.routes("app/main.tsx")).toHaveLength(1);
    for (const routing of [undefined, { directory: "src/routes", pages: "explicit" as const }]) {
      const projection = project(stray, routing);
      expect(projection).toEqual({ owner: null, rows: [] });
      expect(
        nativeRouterOwnerDiagnosticsV1(
          { routing, inventory: undefined },
          projection,
          stray.view,
          stray.paths,
        ),
      ).toEqual([]);
    }
    const two = project(
      await snapshot({
        "app/main.tsx":
          'import { createRouter } from "@solidjs/router";\nexport const Router = createRouter({ routes: [{ path: "/" }] });',
        "app/more.tsx":
          'import { defineRoutes } from "@solidjs/router";\nexport const more = defineRoutes([{ path: "/more" }]);',
      }),
    );
    expect(two.owner).toBeNull();
    expect(two.rows).toHaveLength(2);
  });
});

describe("Router owner refusals", () => {
  const TABLE =
    'import { createRouter } from "@solidjs/router";\nfunction Home() { return <p />; }\n' +
    'export const Router = createRouter({ routes: [{ path: "/", component: Home }] });';
  const reasons = (value: Snapshot, routing?: RoutingConfigurationV1) =>
    nativeRouterOwnerDiagnosticsV1(
      { routing, inventory: value.inventory, projectScope: SCOPE },
      project(value, routing),
      value.view,
      value.paths,
    ).map((row) => [row.repair.params.reason, row.repair.params.files]);

  test("an authored Router renders only through a JSX tag of its binding, here or through an import", async () => {
    const entry = (body: string) =>
      `import { Router } from "./router";\nexport default function App() { ${body} }`;
    for (const [body, expected] of [
      ["return <Router>{(props) => props.children}</Router>;", []],
      ["return <main><Router /></main>;", []],
      // A call, a value read and a shadowing parameter are no render of the declaration.
      ["return Router({});", [["router-unrendered", ["src/router.tsx"]]]],
      [
        "const Router = (p: any) => <p />; return <Router />;",
        [["router-unrendered", ["src/router.tsx"]]],
      ],
    ] as const)
      expect(
        reasons(await snapshot({ "src/router.tsx": TABLE, "src/app.tsx": entry(body) })),
        body,
      ).toEqual(expected);
    // The table in the entry module, rendered by its own tag.
    expect(
      reasons(
        await snapshot({
          "src/app.tsx": `${TABLE.replace("export const", "const")}\nexport default function App() { return <Router />; }`,
        }),
      ),
    ).toEqual([]);
    // The file-pages root is held to the same rule.
    const files = { [`src/router.tsx`]: ROOT, "src/routes/index.tsx": page() };
    expect(reasons(await snapshot(files, FILES), FILES)).toEqual([
      ["router-unrendered", ["src/router.tsx"]],
    ]);
    expect(
      reasons(
        await snapshot({ ...files, "src/app.tsx": entry("return <Router />;") }, FILES),
        FILES,
      ),
    ).toEqual([]);
  });

  test("the selected client entry renders the Router, directly or through a component it renders", async () => {
    const files = {
      "src/router.tsx": TABLE,
      "src/shell.tsx": `import { Router } from "./router";\nexport function Shell() { return <main><Router>{(props) => props.children}</Router></main>; }`,
      "src/app.tsx": `import { Shell } from "./shell";\nexport function Page() { return <p />; }\nexport default function App() { return <Shell />; }`,
    };
    const value = await snapshot(files);
    const refusals = (entry: string) =>
      nativeRouterOwnerDiagnosticsV1(
        { routing: undefined, inventory: value.inventory, projectScope: SCOPE },
        project(value),
        value.view,
        value.paths,
        () => entry,
      ).map((row) => row.repair.params);
    expect(refusals("src/app.tsx#App")).toEqual([]);
    expect(refusals("src/shell.tsx#Shell")).toEqual([]);
    expect(refusals("src/app.tsx#Page")).toEqual([
      { reason: "router-unrendered", files: ["src/router.tsx"], entry: "src/app.tsx#Page" },
    ]);
  });

  test("a module's tag slots are read once per NF and path", async () => {
    const value = await snapshot({
      "src/app.tsx": `${TABLE}\nexport function App() { return <Router />; }`,
    });
    const module = value.view.moduleAt("src/app.tsx")!;
    const first = nativeModuleTagSlotsV1("src/app.tsx", module);
    expect([...first]).toEqual(["src/app.tsx#Router"]);
    expect(nativeModuleTagSlotsV1("src/app.tsx", module)).toBe(first);
  });

  test("an owned table's rows Karst does not read refuse unread-rows, before router-unrendered", async () => {
    const table = (routes: string, prelude = "") =>
      [
        'import { createRouter } from "@solidjs/router";',
        'import { lazy } from "solid-js";',
        "function Home() { return <p />; }",
        prelude,
        `export const Router = createRouter({ routes: ${routes} });`,
        "export default function App() { return <Router />; }",
      ].join("\n");
    const pages = {
      "src/pages/named.tsx": "export function Named() { return <p />; }",
      "src/pages/lazy.tsx":
        'import { lazy } from "solid-js";\nexport const Remote = lazy(() => import("./named"), { export: "Named" });',
    };
    const refusals = async (source: string) => {
      const value = await snapshot({ "src/app.tsx": source, ...pages });
      return nativeRouterOwnerDiagnosticsV1(
        { routing: undefined, inventory: undefined, projectScope: SCOPE },
        project(value),
        value.view,
        value.paths,
      ).map((row) => [row.repair.params.reason, row.repair.params.files, row.message]);
    };
    for (const [routes, prelude, named] of [
      ["make()", "function make() { return []; }", "its `routes` value is no array literal"],
      ['{ path: "/", component: Home }', "", "its `routes` value is no array literal"],
      [
        '[...base, { path: "/", component: Home }]',
        'const base = [{ path: "/b", component: Home }];',
        "an entry of its `routes` is no route object",
      ],
      [
        '[{ path: "/", component: Home, children: { path: "x", component: Home } }]',
        "",
        'a `children` value of route "/" is no route object',
      ],
      [
        '[{ path: "/n", component: lazy(() => import("./pages/named").then((m) => ({ default: m.Named }))) }]',
        "",
        'the `component` of route "/n" is a `lazy(...)`',
      ],
      [
        '[{ path: "/n", component: lazy(() => import("./pages/named")) }]',
        "",
        'the `component` of route "/n" is a `lazy(...)`',
      ],
      [
        '[{ path: "/n", component: Remote }]',
        'import { Remote } from "./pages/lazy";',
        'the `component` of route "/n" is a `lazy(...)`',
      ],
      // Forms the server copy keeps, so the facts do not read them either: an alias of a lazy
      // const, and `lazy` through a namespace.
      [
        '[{ path: "/n", component: Alias }]',
        'const Lazy = lazy(() => import("./pages/named"), { export: "Named" });\nconst Alias = Lazy;',
        'the `component` of route "/n" is a `lazy(...)`',
      ],
      [
        '[{ path: "/n", component: S.lazy(() => import("./pages/named"), { export: "Named" }) }]',
        'import * as S from "solid-js";',
        'the `component` of route "/n" is a `lazy(...)`',
      ],
    ] as const) {
      const rows = await refusals(table(routes, prelude));
      expect(rows, routes).toEqual([["unread-rows", ["src/app.tsx"], expect.any(String)]]);
      expect(rows[0]![2], routes).toContain(named);
    }
    // A table the server copy keeps, through a `defineRoute(...)` row or a `paths` export: its
    // lazy row's `import()` would run there, so it refuses with the static-import repair.
    const read = 'lazy(() => import("./pages/named"), { export: "Named" })';
    for (const source of [
      table(
        `[defineRoute({ path: "/n", component: ${read} })]`,
        'import { defineRoute } from "@solidjs/router";',
      ),
      `${table(`[{ path: "/n", component: ${read} }]`)}\nexport const { paths } = Router;`,
    ]) {
      const kept = await refusals(source);
      expect(kept, source).toEqual([["unread-rows", ["src/app.tsx"], expect.any(String)]]);
      expect(kept[0]![2], source).toContain("in a table the server copy keeps");
      expect(kept[0]![2], source).toContain('`import Page from "./page"` and `component: Page`');
    }
    // A lazy row in a route array of another module: that module's server copy keeps it.
    const imported = await snapshot({
      "src/routes.ts":
        'import { lazy } from "solid-js";\n' +
        'export const routes = [{ path: "/n", component: lazy(() => import("./pages/named"), { export: "Named" }) }];',
      "src/app.tsx":
        'import { createRouter } from "@solidjs/router";\nimport { routes } from "./routes";\n' +
        "export const Router = createRouter({ routes });\nexport default function App() { return <Router />; }",
      ...pages,
    });
    const [row] = imported.view.routes("src/app.tsx");
    expect(row).toMatchObject({ kind: "route", lazy: "unread", component: null });
    expect(
      nativeRouterOwnerDiagnosticsV1(
        { routing: undefined, inventory: undefined, projectScope: SCOPE },
        project(imported),
        imported.view,
        imported.paths,
      ).map((refusal) => refusal.repair.params),
    ).toEqual([{ reason: "unread-rows", files: ["src/routes.ts"] }]);
    // A method option is read past; an options spread is named as the call's, not as the rows'.
    // (A second `createRouter` argument refuses earlier: the const is then no Router declaration
    // and shadows its tag, KST_GENERATED_NAME_COLLISION.)
    expect(
      await refusals(
        table('[{ path: "/", component: Home }], transformUrl(url: string) { return url; }'),
      ),
    ).toEqual([]);
    const spread = await refusals(table('[{ path: "/", component: Home }], ...{ base: "/x" }'));
    expect(spread).toEqual([["unread-rows", ["src/app.tsx"], expect.any(String)]]);
    expect(spread[0]![2]).toContain("its `createRouter` call has an option or argument");
    expect(spread[0]![2]).not.toContain("array literal of route objects");
    // Read rows refuse nothing; an unrendered table refuses after its unread rows.
    expect(
      await refusals(
        table(
          '[{ path: "/n", component: lazy(() => import("./pages/named"), { export: "Named" }) }]',
        ),
      ),
    ).toEqual([]);
    expect(
      (
        await refusals(
          table("make()", "function make() { return []; }").replace("<Router />", "<p />"),
        )
      ).map((row) => row[0]),
    ).toEqual(["unread-rows", "router-unrendered"]);
  });

  test("declared rows with no owner: several route calls, or one that is no module-level const", async () => {
    expect(
      reasons(
        await snapshot({
          "src/more.tsx":
            'import { defineRoutes } from "@solidjs/router";\nexport const more = defineRoutes([{ path: "/more" }]);',
          "src/router.tsx":
            'import { createRouter } from "@solidjs/router";\nimport { more } from "./more";\nexport const Router = createRouter({ routes: more });',
        }),
      ),
    ).toEqual([["several-tables", ["src/more.tsx", "src/router.tsx"]]]);
    expect(
      reasons(
        await snapshot({
          "src/app.tsx":
            'import { createRouter } from "@solidjs/router";\nexport default function App() { const Router = createRouter({ routes: [{ path: "/" }] }); return <Router />; }',
        }),
      ),
    ).toEqual([["unread-table", ["src/app.tsx"]]]);
  });
});

describe("file-routes owner", () => {
  const files = {
    "src/router.ts": ROOT,
    "src/routes/index.tsx": page("Home"),
    "src/routes/users.tsx": page("Users"),
    "src/routes/users/index.tsx": page("UserList"),
    "src/routes/users/[id].tsx": [
      'import { defineFileRoute } from "@solidjs/router/fs";',
      "export async function loadUser(): Promise<void> {}",
      'export const route = defineFileRoute("/users/:id", { preload: loadUser, search: { q: 1 }, info: { record: "users" } });',
      page("User"),
    ].join("\n"),
    "src/routes/(admin).tsx": page("Admin"),
    "src/routes/(admin)/settings.tsx": [
      "export const route = { preload: () => undefined };",
      page("Settings"),
    ].join("\n"),
    "src/routes/api/health.ts": 'export function GET() { return "ok"; }',
  };

  test("anchors on the authored fileRoutes call and yields inventory rows under one root outlet", async () => {
    const value = await snapshot(files, FILES);
    const projection = project(value, FILES);
    const rootId = nativeRouteRootIdV1(SCOPE, FILES);
    expect(projection.owner).toMatchObject({
      kind: "file-routes",
      rootId,
      directory: "src/routes",
      routerSlot: "src/router.ts#Router",
      anchor: { path: "src/router.ts" },
      structureVersion: value.inventory!.structureVersion,
    });
    const rows = fileRows(projection);
    expect(rows).toHaveLength(projection.rows.length);
    const outlet = rows[0]!;
    expect(outlet.source).toMatchObject({
      role: "outlet",
      file: "virtual:file-routes",
      component: null,
      config: null,
    });
    expect(outlet.row).toMatchObject({ parentId: null, routePath: "/", fullPath: "/" });
    const at = byFile(projection);
    // API-only files create no page row.
    expect([...at.keys()].filter((file) => file.startsWith("src/routes/api/"))).toEqual([]);
    expect(
      Object.fromEntries(
        [...at.values()]
          .slice(1)
          .map((route) => [
            route.source.file,
            [route.source.role, route.row.routePath, route.row.fullPath],
          ]),
      ),
    ).toEqual({
      "src/routes/index.tsx": ["page", "/", "/"],
      "src/routes/users.tsx": ["layout", "/users", "/users"],
      "src/routes/users/index.tsx": ["page", "/", "/users"],
      "src/routes/users/[id].tsx": ["page", "/:id", "/users/:id"],
      "src/routes/(admin).tsx": ["layout", "/", "/"],
      "src/routes/(admin)/settings.tsx": ["page", "/settings", "/settings"],
    });
    const users = at.get("src/routes/users.tsx")!;
    expect(users.row.parentId).toBe(outlet.row.routeId);
    expect(users.row.children).toEqual([
      at.get("src/routes/users/index.tsx")!.row.routeId,
      at.get("src/routes/users/[id].tsx")!.row.routeId,
    ]);
    expect(outlet.row.children).toEqual(
      expect.arrayContaining([at.get("src/routes/index.tsx")!.row.routeId, users.row.routeId]),
    );
    expect(users.source.fileRouteId).toBe(nativeFileRouteIdV1(rootId, "users.tsx", "layout"));
    expect(users.row.component).toEqual({
      kind: "decl",
      key: { modulePath: "src/routes/users.tsx", localName: "Users" },
      within: [],
    });
    expect(users.source.component).toEqual({ path: "src/routes/users.tsx", export: "default" });
  });

  test("names the actual route configuration and preload sources", async () => {
    const at = byFile(project(await snapshot(files, FILES), FILES));
    const user = at.get("src/routes/users/[id].tsx")!;
    expect(user.source.config?.path).toBe("src/routes/users/[id].tsx");
    expect(user.row).toMatchObject({
      declaresSearch: true,
      configRead: true,
      preload: {
        site: { path: "src/routes/users/[id].tsx" },
        target: {
          kind: "decl",
          key: { modulePath: "src/routes/users/[id].tsx", localName: "loadUser" },
        },
      },
    });
    const settings = at.get("src/routes/(admin)/settings.tsx")!;
    expect(settings.row.preload?.target).toMatchObject({
      kind: "decl",
      key: { modulePath: "src/routes/(admin)/settings.tsx", localName: "route" },
    });
    expect(at.get("src/routes/index.tsx")!.source.config).toBeNull();
  });

  test("reads the route export through local exports and defineFileRoute with one argument", async () => {
    const at = byFile(
      project(
        await snapshot(
          {
            "src/router.ts": ROOT,
            "src/routes/about.tsx":
              'import { defineFileRoute } from "@solidjs/router/fs";\n' +
              'export const route = defineFileRoute("/about");\n' +
              page("About"),
            "src/routes/people/[id].tsx":
              'const route = { info: { record: "people" } };\nexport { route };\n' + page("Person"),
          },
          FILES,
        ),
        FILES,
      ),
    );
    expect(at.get("src/routes/about.tsx")!.source.config).toBeNull();
    expect(at.get("src/routes/about.tsx")!.row).toMatchObject({
      configRead: true,
      preload: null,
      declaresSearch: false,
    });
    const person = at.get("src/routes/people/[id].tsx")!;
    expect(person.source.config).toMatchObject({ path: "src/routes/people/[id].tsx" });
    expect(person.row.configRead).toBe(true);
  });

  test("refuses a route export it cannot read with KST_ROUTE_CONFIGURATION_INVALID after the inventory's diagnostics", async () => {
    const value = await snapshot(
      {
        "src/router.ts": ROOT,
        "src/routes/about.tsx":
          "function make() { return {}; }\nexport const route = make();\n" + page("About"),
        "src/routes/index.tsx": page("Home"),
      },
      FILES,
    );
    const projection = project(value, FILES);
    expect(byFile(projection).get("src/routes/about.tsx")!.row.configRead).toBe(false);
    const diagnostics = nativeFileRouteDiagnosticsV1(
      { routing: FILES, inventory: value.inventory },
      projection,
    );
    expect(diagnostics.map((row) => row.code)).toEqual([
      ...value.inventory!.diagnostics.map((row) => row.code),
      "KST_ROUTE_CONFIGURATION_INVALID",
    ]);
    expect(diagnostics.at(-1)).toMatchObject({
      fault: "user",
      file: "src/routes/about.tsx",
      repair: {
        id: "route-config-invalid",
        params: { file: "src/routes/about.tsx", reason: "config-unread" },
      },
    });
    expect(
      nativeFileRouteDiagnosticsV1({ routing: undefined, inventory: undefined }, projection),
    ).toEqual([]);
  });

  test("a reassignable `let route` is unread configuration (KST_ROUTE_CONFIGURATION_INVALID); the same object as const is read", async () => {
    const config = '{ matchFilters: { id: ["1"] } }';
    const of = async (declaration: string) => {
      const value = await snapshot(
        {
          "src/router.ts": ROOT,
          "src/routes/[id].tsx": `export ${declaration} route = ${config};\n` + page("Person"),
        },
        FILES,
      );
      const projection = project(value, FILES);
      return {
        row: byFile(projection).get("src/routes/[id].tsx")!.row,
        diagnostics: nativeFileRouteDiagnosticsV1(
          { routing: FILES, inventory: value.inventory },
          projection,
        ),
      };
    };
    const reassignable = await of("let");
    expect(reassignable.row.configRead).toBe(false);
    expect(reassignable.diagnostics.at(-1)).toMatchObject({
      code: "KST_ROUTE_CONFIGURATION_INVALID",
      file: "src/routes/[id].tsx",
      repair: { id: "route-config-invalid", params: { reason: "config-unread" } },
    });
    const constant = await of("const");
    expect(constant.row.configRead).toBe(true);
    expect(constant.diagnostics.map((row) => row.code)).not.toContain(
      "KST_ROUTE_CONFIGURATION_INVALID",
    );
  });

  test("a file's route id includes its extension, so a rename changes it", async () => {
    const id = async (file: string) =>
      byFile(
        project(
          await snapshot(
            { "src/router.ts": ROOT, [file]: "export default function About() { return null; }" },
            FILES,
          ),
          FILES,
        ),
      ).get(file)!.row.routeId;
    const tsx = await id("src/routes/about.tsx");
    expect(tsx).toBe(nativeFileRouteIdV1(nativeRouteRootIdV1(SCOPE, FILES), "about.tsx", "page"));
    expect(await id("src/routes/about.ts")).not.toBe(tsx);
  });

  test("a sibling addition leaves every existing route id unchanged", async () => {
    const before = byFile(project(await snapshot(files, FILES), FILES));
    const after = byFile(
      project(
        await snapshot(
          {
            ...files,
            "src/routes/about.tsx": page("About"),
            "src/routes/users/new.tsx": page("NewUser"),
          },
          FILES,
        ),
        FILES,
      ),
    );
    for (const [file, route] of before)
      expect(after.get(file)?.row.routeId).toBe(route.row.routeId);
    expect(after.size).toBe(before.size + 2);
  });

  test("generated outlet ids are owned by their parent and directory, never by position", async () => {
    const rootId = nativeRouteRootIdV1(SCOPE, FILES);
    const outlet = fileRows(project(await snapshot(files, FILES), FILES))[0]!;
    expect(outlet.row.routeId).toBe(nativeFileRouteOutletIdV1(null, rootId, ""));
    expect(nativeFileRouteOutletIdV1("route:b3:parent", rootId, "")).not.toBe(outlet.row.routeId);
    const moved: RoutingConfigurationV1 = { directory: "src/pages", pages: "files" };
    expect(nativeFileRouteOutletIdV1(null, nativeRouteRootIdV1(SCOPE, moved), "")).not.toBe(
      outlet.row.routeId,
    );
    // The root id is scoped by project: another project's equal directory owns other ids.
    expect(nativeRouteRootIdV1("project-b", FILES)).not.toBe(rootId);
  });

  test("has no owner or rows without exactly one router root, and ignores defineRoutes rows", async () => {
    const missing = await snapshot({ "src/routes/index.tsx": page() }, FILES);
    expect(project(missing, FILES)).toEqual({ owner: null, rows: [] });
    // A null owner under file pages always carries the inventory's coded refusal.
    expect(missing.inventory!.diagnostics.map((row) => row.code)).toContain(
      "KST_ROUTER_ROOT_MISSING",
    );
    const destructured = await snapshot(
      {
        "src/routes/index.tsx": page(),
        "src/router.ts": ROOT.replace(
          "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });",
          "export const { Router } = { Router: createRouter({ routes: fileRoutes(pageRoutes) }) };",
        ),
      },
      FILES,
    );
    expect(project(destructured, FILES).owner).toBeNull();
    expect(destructured.inventory!.diagnostics.map((row) => row.code)).toContain(
      "KST_ROUTER_ROOT_CONFLICT",
    );
    const competing = await snapshot(
      {
        ...files,
        "src/app.tsx":
          'import { defineRoutes } from "@solidjs/router";\nexport const routes = defineRoutes([{ path: "/" }]);',
      },
      FILES,
    );
    expect(project(competing, FILES).rows.every((route) => route.source.kind === "file")).toBe(
      true,
    );
    expect(() =>
      nativeRouteProjectionV1({
        view: missing.view,
        paths: missing.paths,
        routing: FILES,
        inventory: undefined,
      }),
    ).toThrow(/file-route inventory/u);
    expect(() =>
      nativeRouteProjectionV1({
        view: missing.view,
        paths: missing.paths,
        routing: FILES,
        inventory: missing.inventory,
      }),
    ).toThrow(/project scope/u);
  });
});

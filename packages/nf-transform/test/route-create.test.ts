import { describe, expect, test } from "vitest";
import { normalizeProjectModulesSync, type NormFile, type ProjectSource } from "../src/project";
import { applyNfOperationsV1, type NfOperationV1 } from "../src/nf-operations";
import {
  nfFileRoutePageRowsV1,
  nfRouteParamsOfTargetV1,
  nfRouteParentsV1,
  nfRouteOfComponentV1,
  nfRouteTableV1,
} from "../src/nf-operations/routes";
import { routeLinkLabelV1 } from "../src/nf-operations/route-paths";
import {
  nfRouteLinkPathsV1,
  nfRouteNavLinkOperationsV1,
  nfRouteNavV1,
  nfRouteParamPathsV1,
} from "../src/nf-operations/route-links";
import { TemplateFillRequestError, type FilledTemplate } from "../src/template/fill";
import { placeFilledTemplate } from "../src/template/place";
import { printProject } from "../src/print-project";
import { expectOutcomeColdParity } from "./support/operation-parity";
import { routeFileOfPathV1, routePathFromFileV1 } from "../src/native-facts-file-routes";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const NORMALIZE_OPTIONS = {
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map([["karst/catalog", new Set(["AppNav"])]]),
};
const normalize = (files: ProjectSource) =>
  normalizeProjectModulesSync(files, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...NORMALIZE_OPTIONS,
  });
const PAGE = { kind: "component" as const, path: "src/Page.tsx", name: "Page" };
const page = { path: PAGE.path, source: "export function Page() { return <p>Page</p>; }" };
const app = {
  path: "src/App.tsx",
  source: "export default function App() { return <h1>Landing</h1>; }",
};
const SHELL = { kind: "component" as const, path: "src/Shell.tsx", name: "Shell" };
const shell = {
  path: SHELL.path,
  source:
    "export function Shell(props: {children?: any}) { return <div><nav/><main>{props.children}</main></div>; }",
};
/** A layout whose menu is a same-module component rendering AppNav with `items`. */
const navShell = (items = '[{ label: "Home", href: "/" }]') => ({
  path: SHELL.path,
  source:
    'import { AppNav } from "karst/catalog"; ' +
    `function ShellNav() { return <AppNav title="App" items={${items}} currentPath={() => "/"} />; } ` +
    "export function Shell(props: {children?: any}) { return <div><ShellNav /><main>{props.children}</main></div>; }",
});
const routed = (rows: string) => ({
  path: app.path,
  source:
    'import { createRouter } from "@solidjs/router"; import { Shell } from "./Shell"; ' +
    `export function App() { return <h1>Landing</h1>; } export const Router = createRouter({ routes: ${rows} });`,
});
/** The entry with a one-row Router table and no layout module. */
const landed = {
  path: app.path,
  source:
    'import { createRouter } from "@solidjs/router"; ' +
    'export function App() { return <h1>Landing</h1>; } export const Router = createRouter({ routes: [{ path: "/", component: App }] });',
};
function text(outcome: ReturnType<typeof applyNfOperationsV1>, path: string): string | undefined {
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
  return outcome.changed.find((file) => file.path === path)?.text;
}
function routeRowsOf(files: readonly NormFile[]) {
  const file = files.find((file) => file.path === app.path)!;
  return nfRouteTableV1({ root: file.nf, imports: [...file.imports] })!.rows.map((row) => [
    row.occurrence.join("."),
    row.fullPath,
  ]);
}
function routeRows(outcome: ReturnType<typeof applyNfOperationsV1>) {
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
  return routeRowsOf(outcome.files);
}
function run(sources: ProjectSource, operations: readonly NfOperationV1[]) {
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: normalize(sources).files,
    operations,
    entryPath: app.path,
  });
  if (outcome.kind === "applied")
    expectOutcomeColdParity(outcome, sources, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...NORMALIZE_OPTIONS,
    });
  return outcome;
}

describe("hand-formatted route table and menu", () => {
  const table = (rows: string) => ({
    path: app.path,
    source:
      'import { createRouter } from "@solidjs/router";\nimport { Shell } from "./Shell";\n\n' +
      `export function App() {\n  return <h1>Landing</h1>;\n}\n\nexport const Router = createRouter({ routes: [\n  {\n    component: Shell,\n    children: [\n${rows}    ],\n  },\n] });\n`,
  });
  const menu = (rows: string) => ({
    path: SHELL.path,
    source:
      'import { AppNav } from "karst/catalog";\n\n' +
      `function ShellNav() {\n  return (\n    <AppNav\n      title="App"\n      items={[\n${rows}      ]}\n      currentPath={() => "/"}\n    />\n  );\n}\n\n` +
      "export function Shell(props: { children?: any }) {\n  return (\n    <div>\n      <ShellNav />\n      <main>{props.children}</main>\n    </div>\n  );\n}\n",
  });
  const HOME = '      { path: "/",   component: App },\n';
  const ITEM = '        { label: "Home",   href: "/" },\n';

  test("a new route and its link each add one line and one import; every other byte is kept", () => {
    const sources = [table(HOME), menu(ITEM), page];
    const outcome = run(sources, [
      { kind: "route.create", path: "/tasks", component: PAGE, link: { label: "Tasks" } },
    ]);
    expect(text(outcome, app.path)).toBe(
      table(`${HOME}      { path: "/tasks", component: Page },\n`).source.replace(
        'import { Shell } from "./Shell";\n',
        'import { Shell } from "./Shell";\nimport { Page } from "./Page";\n',
      ),
    );
    expect(text(outcome, SHELL.path)).toBe(
      menu(`${ITEM}        { label: "Tasks", href: "/tasks" },\n`).source,
    );
  });

  test("a last row without a comma gets one before the new row, and the new last row takes none", () => {
    const sources = [table(HOME.replace("},\n", "}\n")), menu(ITEM.replace("},\n", "}\n")), page];
    const outcome = run(sources, [
      { kind: "route.create", path: "/tasks", component: PAGE, link: { label: "Tasks" } },
    ]);
    // The array ended without a comma and still does: no trailing comma is invented.
    expect(text(outcome, app.path)).toContain(
      `${HOME}      { path: "/tasks", component: Page }\n    ],\n`,
    );
    expect(text(outcome, SHELL.path)).toBe(
      menu(`${ITEM}        { label: "Tasks", href: "/tasks" }\n`).source,
    );
  });

  test("route.record adds and removes the info line of a row whose members each have a line", () => {
    const row = (members: string) => `      {\n${members}      },\n`;
    const record = (name?: string): NfOperationV1[] => [
      {
        kind: "route.record",
        component: { kind: "component", path: app.path, name: "App" },
        ...(name === undefined ? {} : { record: name }),
      },
    ];
    const MEMBERS = '        path:      "/",\n        component: App';
    const INFO = '        info: { record: "tasks" }';
    // The new last member ends as the old one did: no trailing comma is added.
    for (const comma of [",", ""]) {
      expect(
        text(run([table(row(`${MEMBERS}${comma}\n`)), shell], record("tasks")), app.path),
      ).toBe(table(row(`${MEMBERS},\n${INFO}${comma}\n`)).source);
    }
    // A removed member's line goes with its comma.
    expect(text(run([table(row(`${MEMBERS},\n${INFO},\n`)), shell], record()), app.path)).toBe(
      table(row(`${MEMBERS},\n`)).source,
    );
    // Without a comma the member before it would keep one at the end, so the row is printed instead.
    expect(text(run([table(row(`${MEMBERS},\n${INFO}\n`)), shell], record()), app.path)).toBe(
      table('      { path: "/", component: App },\n').source,
    );
  });
});

describe("route.create", () => {
  test("every route operation in a project without a Router table refuses KST_ROUTER_TABLE_MISSING naming the createRouter form", () => {
    const leaf = { path: "src/Leaf.tsx", source: "export function Leaf() { return <p>Leaf</p>; }" };
    for (const operation of [
      { kind: "route.create", path: "/tasks", component: PAGE },
      { kind: "route.create", path: "/", component: PAGE },
      {
        kind: "route.create",
        path: "kid",
        component: PAGE,
        parent: { kind: "route", path: app.path, fullPath: "/" },
      },
      { kind: "route.layout", component: SHELL },
      { kind: "route.record", component: PAGE, record: "tasks" },
      { kind: "route.remove", component: PAGE },
    ] as const) {
      // An exported `routes = defineRoutes([...])` is no Router table.
      for (const entry of [
        app,
        {
          path: app.path,
          source:
            'import { defineRoutes } from "@solidjs/router"; import { Leaf } from "./Leaf"; ' +
            'export default function App() { return <h1>Landing</h1>; } export const routes = defineRoutes([{ path: "/", component: Leaf }]);',
        },
      ]) {
        const outcome = run([entry, page, shell, leaf], [operation as NfOperationV1]);
        expect(outcome, `${operation.kind} ${entry.source.slice(0, 20)}`).toMatchObject({
          kind: "refused",
          index: 0,
          diagnostic: {
            code: "KST_ROUTER_TABLE_MISSING",
            repair: {
              id: "add-router-table",
              params: { index: 0, operation: operation.kind, entry: app.path },
            },
          },
        });
        // Creating a route moves the entry's content to a page at `/`; a remove or record has no route to edit.
        expect((outcome as { diagnostic: { message: string } }).diagnostic.message).toContain(
          operation.kind === "route.remove" || operation.kind === "route.record"
            ? "no route renders Page"
            : 'createRouter({ routes: [{ path: "/", component: Home }] })',
        );
      }
    }
  });

  test("a page at a taken /, a / under a parent and two routes that render / refuse like any taken path", () => {
    const layout = routed(
      '[{ component: Shell, children: [{ path: "/", component: App }, { path: "/tasks", component: App }] }]',
    );
    const taken = (operation: NfOperationV1, sources = [layout, navShell(), page]) =>
      expect(run(sources, [operation])).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_SOURCE_OPERATION_INAPPLICABLE",
          repair: { params: { reason: "placement" } },
        },
      });
    taken({ kind: "route.create", path: "/", component: PAGE, link: {} });
    taken({ kind: "route.create", path: "/tasks", component: PAGE });
    taken({
      kind: "route.create",
      path: "/",
      component: PAGE,
      parent: { kind: "route", path: app.path, fullPath: "/", occurrence: [0] },
    });
    taken({ kind: "route.create", path: "/", component: PAGE }, [
      routed(
        '[{ path: "/", component: App }, { component: Shell, children: [{ path: "/", component: App }] }]',
      ),
      shell,
      page,
    ]);
  });

  test("routes a page component this batch creates", () => {
    const outcome = run(
      [routed('[{ path: "/", component: App }]'), shell],
      [
        { kind: "module.create", path: PAGE.path },
        {
          kind: "declaration.create",
          owner: { kind: "module", path: PAGE.path },
          placement: { kind: "start" },
          source: page.source,
        },
        { kind: "route.create", path: "/tasks", component: PAGE },
      ],
    );
    expect(routeRows(outcome)).toEqual([
      ["0", "/"],
      ["1", "/tasks"],
    ]);
  });

  test("distinguishes two layout routes using the same component, creating children only under the requested route", () => {
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; export function Layout(props: {children?: any}){return <main>{props.children}</main>;} export const Router = createRouter({ routes: [{path:"/admin",component:Layout},{path:"/account",component:Layout}] });',
    };
    const outcome = run(
      [source, page],
      [
        {
          kind: "route.create",
          path: "tasks",
          component: PAGE,
          parent: { kind: "route", path: app.path, fullPath: "/account", occurrence: [1] },
        },
      ],
    );
    expect(outcome.kind).toBe("applied");
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    const text = outcome.changed[0]!.text;
    expect(text).toMatch(/path: "\/admin", component: Layout\s*}/);
    expect(text).toMatch(/path: "\/account", component: Layout, children:/);
  });

  test("numbers a derived path while an explicit collision refuses the whole batch", () => {
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; export function App(){return <main/>;} export const Router = createRouter({ routes: [{path:"/tasks",component:App},{path:"/tasks-2",component:App}] });',
    };
    expect(
      run([source, page], [{ kind: "route.create", path: "/tasks", component: PAGE }]),
    ).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        repair: { params: { reason: "placement" } },
      },
    });
    const outcome = run(
      [source, page],
      [{ kind: "route.create", path: "/tasks", component: PAGE, derived: true }],
    );
    expect(outcome.kind).toBe("applied");
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    expect(outcome.changed[0]!.text).toContain('path: "/tasks-3"');
  });

  test("allows a layout's index child but refuses a competing root at its URL", () => {
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; export function App(props: {children?: any}){return <main>{props.children}</main>;} export const Router = createRouter({ routes: [{path:"/tasks",component:App}] });',
    };
    expect(
      run(
        [source, page],
        [
          {
            kind: "route.create",
            path: "/",
            component: PAGE,
            parent: { kind: "route", path: app.path, fullPath: "/tasks", occurrence: [0] },
          },
        ],
      ),
    ).toMatchObject({ kind: "applied" });
    const pathless = {
      ...source,
      source: source.source
        .replace('path:"/tasks"', 'path:""')
        .replace("<main>{props.children}</main>", "<main/>"),
    };
    expect(
      run([pathless, page], [{ kind: "route.create", path: "/", component: PAGE }]),
    ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_SOURCE_OPERATION_INAPPLICABLE" } });
  });

  test("refuses an invisible child below a leaf, even if it already declares children", () => {
    for (const children of ["", ',children:[{path:"old",component:App}]']) {
      const source = {
        path: app.path,
        source: `import { createRouter } from "@solidjs/router"; export function App(){return <main/>;} export const Router = createRouter({ routes: [{path:"/tasks",component:App${children}}] });`,
      };
      expect(
        run(
          [source, page],
          [
            {
              kind: "route.create",
              path: "new",
              component: PAGE,
              parent: { kind: "route", path: app.path, fullPath: "/tasks", occurrence: [0] },
            },
          ],
        ),
      ).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_SOURCE_OPERATION_INAPPLICABLE",
          repair: {
            params: {
              reason: "placement",
              detail: expect.stringContaining("forward props.children"),
            },
          },
        },
      });
    }
  });

  test("follows children through an imported wrapper and a local wrapper", () => {
    const wrapper = {
      path: "src/Shell.tsx",
      source:
        "export function Shell({children}: {children?: any}) { return <section>{children}</section>; }",
    };
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; import { Shell as ProjectShell } from "./Shell"; function Frame(props: {children?: any}){return <ProjectShell>{props.children}</ProjectShell>;} export function Layout(props: {children?: any}){return <Frame>{props.children}</Frame>;} export const Router = createRouter({ routes: [{path:"/tasks",component:Layout}] });',
    };
    expect(
      run(
        [source, wrapper, page],
        [
          {
            kind: "route.create",
            path: "new",
            component: PAGE,
            parent: { kind: "route", path: app.path, fullPath: "/tasks", occurrence: [0] },
          },
        ],
      ),
    ).toMatchObject({ kind: "applied" });
    expect(
      run(
        [source, { ...wrapper, source: "export function Shell(){return <section/>;}" }, page],
        [
          {
            kind: "route.create",
            path: "new",
            component: PAGE,
            parent: { kind: "route", path: app.path, fullPath: "/tasks", occurrence: [0] },
          },
        ],
      ),
    ).toMatchObject({ kind: "refused" });
  });

  test("refuses a forwarding parent hidden below a leaf ancestor and permits component-free groups", () => {
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; export function Leaf(){return <main/>;} export function Layout(props:{children?:any}){return <main>{props.children}</main>;} export const Router = createRouter({ routes: [{path:"/tasks",component:Leaf,children:[{path:"group",component:Layout}]}] });',
    };
    const operation: NfOperationV1 = {
      kind: "route.create",
      path: "new",
      component: PAGE,
      parent: { kind: "route", path: app.path, fullPath: "/tasks/group", occurrence: [0, 0] },
    };
    expect(run([source, page], [operation])).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_SOURCE_OPERATION_INAPPLICABLE" },
    });
    expect(
      run([{ ...source, source: source.source.replace("component:Leaf,", "") }, page], [operation]),
    ).toMatchObject({ kind: "applied" });
  });

  test("compares match patterns when refusing or numbering parameterized paths", () => {
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; export function App(){return <main/>;} export const Router = createRouter({ routes: [{path:"/tasks/:slug",component:App},{path:"/tasks-2/:key",component:App}] });',
    };
    expect(
      run([source, page], [{ kind: "route.create", path: "/tasks/:id", component: PAGE }]),
    ).toMatchObject({ kind: "refused", diagnostic: { code: "KST_SOURCE_OPERATION_INAPPLICABLE" } });
    const outcome = run(
      [source, page],
      [{ kind: "route.create", path: "/tasks/:id", component: PAGE, derived: true }],
    );
    expect(outcome.kind).toBe("applied");
    if (outcome.kind === "applied")
      expect(outcome.changed[0]!.text).toContain('path: "/tasks-3/:id"');
  });

  test("taken: refuse refuses a taken path with KST_SOURCE_REQUEST_INVALID naming the free numbered one", () => {
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; export function App(){return <main/>;} export const Router = createRouter({ routes: [{path:"/tasks/:slug",component:App},{path:"/tasks-2/:key",component:App},{path:"/:key",component:App}] });',
    };
    for (const derived of [true, false])
      expect(
        run(
          [source, page],
          [{ kind: "route.create", path: "/tasks/:id", component: PAGE, derived, taken: "refuse" }],
        ),
      ).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { reason: "invalid-path", field: "path", expected: "/tasks-3/:id" } },
        },
      });
    // A path with no static prefix to number names no free path.
    const landing = run(
      [source, page],
      [{ kind: "route.create", path: "/:id", component: PAGE, taken: "refuse" }],
    );
    expect(landing).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_SOURCE_REQUEST_INVALID" },
    });
    expect(
      (landing as { diagnostic: { repair: { params: object } } }).diagnostic.repair.params,
    ).not.toHaveProperty("expected");
    // A free path places as usual.
    expect(
      run(
        [source, page],
        [{ kind: "route.create", path: "/chores", component: PAGE, taken: "refuse" }],
      ),
    ).toMatchObject({ kind: "applied" });
  });

  test("numbers a static prefix for splats instead of only renaming the parameter", () => {
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; export function App(){return <main/>;} export const Router = createRouter({ routes: [{path:"/tasks/*rest",component:App}] });',
    };
    const outcome = run(
      [source, page],
      [{ kind: "route.create", path: "/tasks/*tail", component: PAGE, derived: true }],
    );
    expect(outcome.kind).toBe("applied");
    if (outcome.kind === "applied")
      expect(outcome.changed[0]!.text).toContain('path: "/tasks-2/*tail"');
    const parameterOnly = { ...source, source: source.source.replace("/tasks/*rest", "/:slug") };
    expect(
      run(
        [parameterOnly, page],
        [{ kind: "route.create", path: ":id", component: PAGE, derived: true }],
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        repair: { params: { detail: expect.stringContaining("static path prefix") } },
      },
    });
  });
});

describe("route.layout", () => {
  test("wraps a routed table, preserving nested children, comments and full paths", () => {
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; export function App() { return <h1>Landing</h1>; } ' +
        'export const Router = createRouter({ routes: [\n  // landing\n  { path: "/", component: App },\n  { path: "/tasks", component: App, children: [{ path: ":id", component: App }] },\n] });',
    };
    const outcome = run([source, shell], [{ kind: "route.layout", component: SHELL }]);
    expect(outcome).toMatchObject({
      kind: "applied",
      operations: [{ index: 0, status: "created", refs: [{ kind: "node", path: app.path }] }],
    });
    expect(routeRowsOf(normalize([source]).files).map(([, path]) => path)).toEqual([
      "/",
      "/tasks",
      "/tasks/:id",
    ]);
    expect(routeRows(outcome)).toEqual([
      ["0", "/"],
      ["0.0", "/"],
      ["0.1", "/tasks"],
      ["0.1.0", "/tasks/:id"],
    ]);
    const printed = text(outcome, app.path)!;
    expect(printed).toContain('import { Shell } from "./Shell"');
    expect(printed).toMatch(
      /component: Shell,\s*children: \[\s*\/\/ landing\s*\{ path: "\/", component: App \}/,
    );
  });

  test("rewrites only the routes statement; a canonical print keeps inline text spaces literal beside their elements", () => {
    // The landing module a product agent wrapped in an AppShell layout (application_write instance.create): the
    // component keeps its authored bytes. When the module is printed whole, spaces next to
    // inline elements stay literal on their neighbours' lines.
    const landing = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router";\n\n' +
        'export default function App() {\n  return (\n    <main class="min-h-screen">\n' +
        '      <h1 class="max-w-xl text-5xl">A little joy, <span class="text-rose-600">one recipe</span> at a time.</h1>\n' +
        '      <p class="mt-5">Made with love (and a pinch of salt).</p>\n    </main>\n  );\n}\n' +
        'export const Router = createRouter({ routes: [{ path: "/", component: App }] });\n',
    };
    const outcome = run([landing, shell], [{ kind: "route.layout", component: SHELL }]);
    const spliced = text(outcome, app.path)!;
    expect(spliced).toContain(
      landing.source.slice(
        landing.source.indexOf("\nexport default"),
        landing.source.indexOf("export const Router"),
      ),
    );
    expect(spliced).toContain(
      'import { createRouter } from "@solidjs/router";\nimport { Shell } from "./Shell";\n\n',
    );
    expect(spliced).toContain(
      'createRouter({ routes: [{ component: Shell, children: [{ path: "/", component: App }] }] });',
    );
    if (outcome.kind !== "applied") throw new Error("refused");
    const printed = printProject(
      {
        files: [outcome.changed.find((file) => file.path === app.path)!.file],
        autofixCount: 0,
        rewrites: [],
        classDegrades: [],
      },
      new Set(outcome.files.map((file) => file.path)),
    )[0]!.text;
    expect(printed).not.toContain("&#32;");
    expect(printed).toContain(
      [
        '      <h1 class="max-w-xl text-5xl">',
        '        A little joy, <span class="text-rose-600">',
        "          one recipe",
        "        </span> at a time.",
        "      </h1>",
      ].join("\n"),
    );
  });

  test("refuses an existing pathless root layout and a layout that does not render children", () => {
    const leafShell = { ...shell, source: "export function Shell() { return <main/>; }" };
    for (const [rows, menu, detail] of [
      [
        '[{ component: Shell, children: [{ path: "/", component: App }] }]',
        shell,
        "already has a top-level pathless layout",
      ],
      ["[{ component: Shell }]", shell, "already has a top-level pathless layout"],
      [
        '[{ children: [{ path: "/", component: App }] }]',
        shell,
        "route group already holds child routes",
      ],
      [
        '[{ component: Shell, children: [{ path: "/", component: App }] }]',
        leafShell,
        "cannot be established to render them",
      ],
    ] as const) {
      expect(run([routed(rows), menu], [{ kind: "route.layout", component: SHELL }])).toMatchObject(
        {
          kind: "refused",
          index: 0,
          diagnostic: {
            code: "KST_SOURCE_OPERATION_INAPPLICABLE",
            repair: {
              params: {
                operation: "route.layout",
                reason: "target",
                detail: expect.stringContaining(detail),
              },
            },
          },
        },
      );
    }
    const leaf = { ...shell, source: "export function Shell() { return <main/>; }" };
    expect(
      run(
        [routed('[{ path: "/", component: App }]'), leaf],
        [{ kind: "route.layout", component: SHELL }],
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        repair: { params: { reason: "placement" } },
      },
    });
  });
});

describe("route.layout comments and handles", () => {
  const rows = (inner: string) => ({
    path: app.path,
    source:
      'import { createRouter } from "@solidjs/router";\n' +
      "export function App(props: {children?: any}) { return <main>{props.children}</main>; }\n" +
      `export const Router = createRouter({ routes: [\n${inner}\n] });\n`,
  });

  test("keeps comments between rows and refuses one before the closing bracket as route.create does", () => {
    for (const inner of [
      '  { path: "/", component: App }, // home\n  { path: "/x", component: App },',
      '  { path: "/", component: App },\n  // more\n  { path: "/x", component: App },',
    ]) {
      const outcome = run([rows(inner), shell], [{ kind: "route.layout", component: SHELL }]);
      expect(routeRows(outcome)).toEqual([
        ["0", "/"],
        ["0.0", "/"],
        ["0.1", "/x"],
      ]);
      expect(text(outcome, app.path)).toMatch(
        /children: \[\{ path: "\/", component: App \}, \/\/ (home|more)\s*\{ path: "\/x", component: App \}\]/,
      );
    }
    // The canonical printer has no anchor before `]`: every edit of this module refuses alike.
    for (const inner of ['  { path: "/", component: App },\n  // trailing', "  // nothing yet"]) {
      const layout = run([rows(inner), shell, page], [{ kind: "route.layout", component: SHELL }]);
      expect(layout).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
          repair: { params: { reason: "attachment-mismatch" } },
        },
      });
      expect(
        run([rows(inner), shell, page], [{ kind: "route.create", path: "/y", component: PAGE }]),
      ).toEqual(layout);
    }
  });

  test("refuses a comment at a row's property key, which would read back at the layout's children", () => {
    // A comment at a `path` key belongs to the `routes` property (the outermost enclosing one) and
    // refuses here; the others have no anchor in the row (one before a later key belongs to the
    // `createRouter(...)` call), and the printed module's comment check refuses them.
    for (const [row, reason] of [
      ['{ path /* c */ : "/", component: App }', "unsupported-placement"],
      ['{ path: "/", /* c */ component: App }', "attachment-mismatch"],
      ['{ // c\n  path: "/", component: App }', "attachment-mismatch"],
    ] as const) {
      expect(
        run([rows(`  ${row},`), shell], [{ kind: "route.layout", component: SHELL }]),
        row,
      ).toMatchObject({
        kind: "refused",
        ...(reason === "unsupported-placement" ? { index: 0 } : {}),
        diagnostic: {
          code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
          repair: { id: "edit-comment-placement", params: { path: app.path, reason } },
        },
      });
    }
    const valued = rows('  { path: /* c */ "/", component: App /* d */ },');
    const outcome = run([valued, shell], [{ kind: "route.layout", component: SHELL }]);
    const saved = text(outcome, app.path)!;
    expect(saved).toContain('children: [{ path: /* c */ "/", component: App /* d */ }]');
    // The saved text reads back with the same comment positions on the next edit.
    const next = run(
      [{ path: app.path, source: saved }, shell, page],
      [{ kind: "route.create", path: "/x", component: PAGE }],
    );
    expect(text(next, app.path)).toContain(
      'children: [{ path: /* c */ "/", component: App /* d */ }, { path: "/x", component: Page }]',
    );
  });

  test("every route operation refuses a comment at a row's property key, which an edit would move to routes; one above routes stays", () => {
    const OTHER = { kind: "component" as const, path: "src/Other.tsx", name: "Other" };
    const other = {
      path: OTHER.path,
      source: "export function Other(props: {children?: any}) { return <p>{props.children}</p>; }",
    };
    const table = (rows: string, above = "") => ({
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router";\nimport { Page } from "./Page";\nimport { Other } from "./Other";\n' +
        "export function Home() { return <h1>Home</h1>; }\n" +
        `export const Router = createRouter({\n${above}  routes: [\n${rows}\n  ],\n});\n`,
    });
    const keyed = (path: string, component: string) =>
      `    { path /* keep */ : "${path}", component: ${component} },`;
    for (const [sources, operation] of [
      [
        [table(`    { path: "/", component: Home },\n${keyed("/p", "Page")}`), page, other],
        { kind: "route.remove", component: PAGE },
      ],
      [
        [table(`${keyed("/", "Home")}\n    { path: "/p", component: Page },`), page, other],
        { kind: "route.remove", component: PAGE },
      ],
      [
        [table(keyed("/p/:id", "Page")), page, other],
        { kind: "route.record", component: PAGE, record: "people" },
      ],
      [
        [table(keyed("/o", "Other")), page, other],
        {
          kind: "route.create",
          path: "kid",
          component: PAGE,
          parent: { kind: "route", path: app.path, fullPath: "/o" },
        },
      ],
      [
        [table(keyed("/", "Home")), page, other],
        { kind: "route.create", path: "/p", component: PAGE },
      ],
      [[table(keyed("/", "Home")), page, other, shell], { kind: "route.layout", component: SHELL }],
    ] as const) {
      expect(run(sources, [operation as NfOperationV1]), operation.kind).toMatchObject({
        kind: "refused",
        index: 0,
        diagnostic: {
          code: "KST_COMMENT_PLACEMENT_UNSUPPORTED",
          repair: {
            id: "edit-comment-placement",
            params: { path: app.path, reason: "unsupported-placement" },
          },
        },
      });
    }
    // A comment above `routes`, or at its key, belongs to `routes` and stays there.
    for (const above of ["  // the app's pages\n", "  /* pages */"]) {
      const sources = [table('    { path: "/", component: Home },', above), page, other, shell];
      const layout = run(sources, [{ kind: "route.layout", component: SHELL }]);
      expect(text(layout, app.path)).toContain(`${above}  routes: [`);
      const created = run(sources, [{ kind: "route.create", path: "/p", component: PAGE }]);
      expect(text(created, app.path)).toContain(`${above}  routes: [`);
    }
  });

  test("a route reference names the observed row after the rows move below the layout", () => {
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router";\n' +
        "export function A(props: {children?: any}) { return <main>{props.children}</main>; }\n" +
        "export function B(props: {children?: any}) { return <section>{props.children}</section>; }\n" +
        'export const Router = createRouter({ routes: [{ path: "/a", component: A, children: [{ path: "/", component: B }] }] });\n',
    };
    const create = (occurrence: number[]): NfOperationV1 => ({
      kind: "route.create",
      path: "kid",
      component: PAGE,
      parent: { kind: "route", path: app.path, fullPath: "/a", occurrence },
    });
    expect(
      routeRows(
        run([source, shell, page], [{ kind: "route.layout", component: SHELL }, create([0, 0])]),
      ),
    ).toEqual([
      ["0", "/"],
      ["0.0", "/a"],
      ["0.0.0", "/a"],
      ["0.0.0.0", "/a/kid"],
    ]);
    expect(
      routeRows(
        run([source, shell, page], [{ kind: "route.layout", component: SHELL }, create([0])]),
      ),
    ).toEqual([
      ["0", "/"],
      ["0.0", "/a"],
      ["0.0.0", "/a"],
      ["0.0.1", "/a/kid"],
    ]);
  });

  test("a route reference names a row created earlier in the batch", () => {
    const source = rows('  { path: "/", component: App },');
    const forwarding = { kind: "component" as const, path: app.path, name: "App" };
    expect(
      routeRows(
        run(
          [source, page],
          [
            { kind: "route.create", path: "/a", component: forwarding },
            {
              kind: "route.create",
              path: "kid",
              component: PAGE,
              parent: { kind: "route", path: app.path, fullPath: "/a" },
            },
          ],
        ),
      ),
    ).toEqual([
      ["0", "/"],
      ["1", "/a"],
      ["1.0", "/a/kid"],
    ]);
    // An occurrence that names no observed row does not fall through to an observed row that moved there.
    expect(
      run(
        [rows('  { path: "/a", component: App },'), shell, page],
        [
          { kind: "route.layout", component: SHELL },
          {
            kind: "route.create",
            path: "kid",
            component: PAGE,
            parent: { kind: "route", path: app.path, fullPath: "/a", occurrence: [0, 0] },
          },
        ],
      ),
    ).toMatchObject({
      kind: "refused",
      index: 1,
      diagnostic: {
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        repair: { params: { reason: "target" } },
      },
    });
  });

  test("an observed node handle names its row after the rows move below the layout", () => {
    const source = rows('  { path: "/", component: App },\n  { path: "/tasks", component: App },');
    const observed = normalize([source]).files[0]!;
    const id = (
      nfRouteTableV1({ root: observed.nf, imports: [...observed.imports] })!.rows[1]!
        .node as unknown as { id: string }
    ).id;
    const outcome = run(
      [source, shell, page],
      [
        { kind: "route.layout", component: SHELL },
        {
          kind: "route.create",
          path: "new",
          component: PAGE,
          parent: { kind: "node", path: app.path, id },
        },
      ],
    );
    expect(routeRows(outcome)).toEqual([
      ["0", "/"],
      ["0.0", "/"],
      ["0.1", "/tasks"],
      ["0.1.0", "/tasks/new"],
    ]);
  });
});

describe("route.create default parent and link", () => {
  test("defaults under the single forwarding pathless row, otherwise at the top level", () => {
    const layout = routed('[{ component: Shell, children: [{ path: "/", component: App }] }]');
    expect(
      routeRows(
        run([layout, shell, page], [{ kind: "route.create", path: "/tasks", component: PAGE }]),
      ),
    ).toEqual([
      ["0", "/"],
      ["0.0", "/"],
      ["0.1", "/tasks"],
    ]);
    const childless = routed("[{ component: Shell }]");
    expect(
      routeRows(
        run([childless, shell, page], [{ kind: "route.create", path: "/", component: PAGE }]),
      ),
    ).toEqual([
      ["0", "/"],
      ["0.0", "/"],
    ]);
    const two = routed(
      '[{ component: Shell, children: [{ path: "/a", component: App }] }, { component: Shell, children: [{ path: "/b", component: App }] }]',
    );
    expect(
      routeRows(
        run([two, shell, page], [{ kind: "route.create", path: "/tasks", component: PAGE }]),
      ).at(-1),
    ).toEqual(["2", "/tasks"]);
    const leaf = { ...shell, source: "export function Shell() { return <main/>; }" };
    expect(
      routeRows(
        run(
          [routed('[{ component: Shell }, { path: "/", component: App }]'), leaf, page],
          [{ kind: "route.create", path: "/tasks", component: PAGE }],
        ),
      ).at(-1),
    ).toEqual(["2", "/tasks"]);
    // Children named by a same-module const take the page where they are written.
    const composed = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; import { Shell } from "./Shell"; ' +
        'export function App() { return <h1>Landing</h1>; } const pages = [{ path: "/", component: App }]; ' +
        "export const Router = createRouter({ routes: [{ component: Shell, children: pages }] });",
    };
    const added = run(
      [composed, shell, page],
      [{ kind: "route.create", path: "/tasks", component: PAGE }],
    );
    expect(routeRows(added)).toEqual([
      ["0", "/"],
      ["0.0", "/"],
      ["0.1", "/tasks"],
    ]);
    expect(text(added, app.path)).toMatch(
      /const pages = \[\{ path: "\/", component: App \}, \{ path: "\/tasks", component: Page \}\]/,
    );
    const computed = {
      ...composed,
      source: composed.source.replace("children: pages", "children: pages.slice()"),
    };
    expect(
      run([computed, shell, page], [{ kind: "route.create", path: "/tasks", component: PAGE }]),
    ).toMatchObject({
      kind: "refused",
      diagnostic: {
        code: "KST_SOURCE_OPERATION_INAPPLICABLE",
        repair: {
          params: {
            reason: "target",
            detail: expect.stringContaining("the table holds another shape"),
          },
        },
      },
    });
  });

  test("adds the link once through a same-module nav component, never for a parameter or splat, skipping a listed href", () => {
    const layout = routed('[{ component: Shell, children: [{ path: "/", component: App }] }]');
    const added = run(
      [layout, navShell(), page],
      [{ kind: "route.create", path: "/tasks", component: PAGE, link: { label: "Tasks" } }],
    );
    expect(added).toMatchObject({
      kind: "applied",
      operations: [{ status: "created", link: "added" }],
    });
    const menu = text(added, SHELL.path)!;
    expect(menu).toMatch(
      /items=\{\[\s*\{ label: "Home", href: "\/" \},\s*\{ label: "Tasks", href: "\/tasks" \},?\s*\]\}/,
    );
    expect(menu.match(/href: "\/tasks"/gu)).toHaveLength(1);
    for (const path of ["/tasks/:id", "/files/*rest"]) {
      const record = run(
        [layout, navShell(), page],
        [{ kind: "route.create", path, component: PAGE, link: { label: "Record" } }],
      );
      expect(record).toMatchObject({ kind: "applied", operations: [{ status: "created" }] });
      expect(
        (record as { operations: readonly { link?: string }[] }).operations[0]!.link,
      ).toBeUndefined();
      expect(text(record, SHELL.path)).toBeUndefined();
    }
    for (const href of ["/tasks", "/Tasks/"]) {
      const listed = run(
        [layout, navShell(`[{ label: "Tasks", href: "${href}" }]`), page],
        [{ kind: "route.create", path: "/tasks", component: PAGE, link: { label: "Tasks" } }],
      );
      expect(listed).toMatchObject({ kind: "applied", operations: [{ link: "listed" }] });
      expect(text(listed, SHELL.path)).toBeUndefined();
    }
    expect(
      run(
        [layout, navShell(), page],
        [{ kind: "route.create", path: "/tasks", component: PAGE, link: { label: " " } }],
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "link" } } },
    });
  });

  test("a link without a label is labeled from the final full path", () => {
    const layout = routed(
      '[{ component: Shell, children: [{ path: "/", component: App }, { path: "/tasks", component: App }] }]',
    );
    const numbered = run(
      [layout, navShell('[{ label: "Home", href: "/" }]'), page],
      [{ kind: "route.create", path: "/tasks", component: PAGE, derived: true, link: {} }],
    );
    expect(numbered).toMatchObject({ kind: "applied", operations: [{ link: "added" }] });
    expect(text(numbered, SHELL.path)).toContain('{ label: "Tasks 2", href: "/tasks-2" }');
    const nested = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; import { Shell } from "./Shell"; ' +
        "export function Docs(props: {children?: any}) { return <section>{props.children}</section>; } " +
        'export const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/docs", component: Docs }] }] });',
    };
    const intro = run(
      [nested, navShell(), page],
      [
        {
          kind: "route.create",
          path: "intro",
          component: PAGE,
          link: {},
          parent: { kind: "route", path: app.path, fullPath: "/docs" },
        },
      ],
    );
    expect(text(intro, SHELL.path)).toContain('{ label: "Docs Intro", href: "/docs/intro" }');
    expect(routeLinkLabelV1("/")).toBe("Home");
  });

  test("walks ancestor layouts outward and reports absent without one literal AppNav", () => {
    const nested = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; import { Shell } from "./Shell"; ' +
        "export function Admin(props: {children?: any}) { return <section>{props.children}</section>; } " +
        'export const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/admin", component: Admin }] }] });',
    };
    const outcome = run(
      [nested, navShell(), page],
      [
        {
          kind: "route.create",
          path: "users",
          component: PAGE,
          link: { label: "Users" },
          parent: { kind: "route", path: app.path, fullPath: "/admin" },
        },
      ],
    );
    expect(outcome).toMatchObject({ kind: "applied", operations: [{ link: "added" }] });
    expect(text(outcome, SHELL.path)).toContain('{ label: "Users", href: "/admin/users" }');
    const layout = routed('[{ component: Shell, children: [{ path: "/", component: App }] }]');
    const twoNavs = navShell()
      .source.replace("<ShellNav />", "<ShellNav /><Other />")
      .replace(
        "function ShellNav()",
        'function Other() { return <AppNav title="B" items={[]} currentPath={() => "/"} />; } function ShellNav()',
      );
    for (const menu of [
      shell,
      navShell("ITEMS"),
      { ...shell, source: twoNavs },
      navShell('[{ label: "Home", href: HOME }]'),
    ]) {
      const source = menu.source.replace(
        "function ShellNav",
        'const HOME = "/"; const ITEMS = [{ label: "Home", href: HOME }]; function ShellNav',
      );
      expect(
        run(
          [layout, { ...menu, source }, page],
          [{ kind: "route.create", path: "/tasks", component: PAGE, link: { label: "Tasks" } }],
        ),
      ).toMatchObject({ kind: "applied", operations: [{ status: "created", link: "absent" }] });
    }
  });

  test("a menu whose items carry icons takes a link, gives up an item with its icon import, and reads an icon item as no plain link", () => {
    const NOTES = { kind: "component" as const, path: "src/Notes.tsx", name: "Notes" };
    const sources = [
      {
        path: app.path,
        source:
          'import { createRouter } from "@solidjs/router"; import { Shell } from "./Shell"; import { Page } from "./Page"; ' +
          "export function App() { return <h1>Landing</h1>; } " +
          'export const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/", component: App }, { path: "/tasks", component: Page }] }] });',
      },
      {
        path: SHELL.path,
        source:
          'import HouseIcon from "@lucide/solid/icons/house"; import ListIcon from "@lucide/solid/icons/list"; ' +
          navShell(
            '[{ label: "Home", href: "/", icon: HouseIcon }, { label: "Tasks", href: "/tasks", icon: ListIcon }]',
          ).source,
      },
      page,
      { path: NOTES.path, source: "export function Notes() { return <p>Notes</p>; }" },
    ];
    expect(nfRouteOfComponentV1(normalize(sources).files, PAGE)).toMatchObject({
      fullPath: "/tasks",
      link: "inexpressible",
    });
    const added = run(sources, [
      { kind: "route.create", path: "/notes", component: NOTES, link: { label: "Notes" } },
    ]);
    expect(added).toMatchObject({ kind: "applied", operations: [{ link: "added" }] });
    expect(text(added, SHELL.path)).toContain(
      'items={[{ label: "Home", href: "/", icon: HouseIcon }, { label: "Tasks", href: "/tasks", icon: ListIcon }, { label: "Notes", href: "/notes" }]}',
    );
    const removed = run(sources, [{ kind: "route.remove", component: PAGE }]);
    const menu = text(removed, SHELL.path)!;
    expect(menu).toContain('items={[{ label: "Home", href: "/", icon: HouseIcon }]}');
    expect(menu).toContain('import HouseIcon from "@lucide/solid/icons/house";');
    expect(menu).not.toContain("ListIcon");
  });

  test("the nearest ancestor's menu takes the link under an explicit parent", () => {
    const nested = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; import { AppNav } from "karst/catalog"; import { Shell } from "./Shell"; ' +
        'export function Admin(props: {children?: any}) { return <div><AppNav title="Admin" items={[]} currentPath={() => "/"} /><section>{props.children}</section></div>; } ' +
        'export const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/admin", component: Admin }] }] });',
    };
    const outcome = run(
      [nested, navShell(), page],
      [
        {
          kind: "route.create",
          path: "users",
          component: PAGE,
          link: { label: "Users" },
          parent: { kind: "route", path: app.path, fullPath: "/admin" },
        },
      ],
    );
    expect(outcome).toMatchObject({ kind: "applied", operations: [{ link: "added" }] });
    expect(text(outcome, app.path)).toContain('items={[{ label: "Users", href: "/admin/users" }]}');
    expect(text(outcome, SHELL.path)).toBeUndefined();
  });

  test("a menu module the printer cannot reprint stays unchanged and the page is still created", () => {
    const layout = routed('[{ component: Shell, children: [{ path: "/", component: App }] }]');
    for (const items of [
      '[\n    { label: "Home", href: "/" }, // home\n  ]',
      '[\n    { label: "Home", href: "/" },\n    // more later\n  ]',
    ]) {
      const outcome = run(
        [layout, navShell(items), page],
        [{ kind: "route.create", path: "/tasks", component: PAGE, link: { label: "Tasks" } }],
      );
      expect(outcome).toMatchObject({
        kind: "applied",
        operations: [{ status: "created", link: "absent" }],
      });
      expect(routeRows(outcome).at(-1)).toEqual(["0.1", "/tasks"]);
      expect(text(outcome, SHELL.path)).toBeUndefined();
    }
    const commented = run(
      [layout, navShell('[{ label: /* home */ "Home", href: "/" }]'), page],
      [{ kind: "route.create", path: "/tasks", component: PAGE, link: { label: "Tasks" } }],
    );
    expect(commented).toMatchObject({ kind: "applied", operations: [{ link: "added" }] });
    expect(text(commented, SHELL.path)).toContain(
      'items={[{ label: /* home */ "Home", href: "/" }, { label: "Tasks", href: "/tasks" }]}',
    );
  });

  test("the nearest menu decides even when it cannot take the link", () => {
    const admin = (items: string, extra = "") => ({
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; import { AppNav } from "karst/catalog"; import { Shell } from "./Shell"; ' +
        `const ITEMS = [{ label: "A", href: "/admin" }]; export function Admin(props: {children?: any}) { return <div><AppNav title="Admin" items={${items}} currentPath={() => "/"} />${extra}<section>{props.children}</section></div>; } ` +
        'export const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/admin", component: Admin }] }] });',
    });
    const create: NfOperationV1 = {
      kind: "route.create",
      path: "users",
      component: PAGE,
      link: { label: "Users" },
      parent: { kind: "route", path: app.path, fullPath: "/admin" },
    };
    // The third menu is in its own module, whose comment before `]` the printer cannot place.
    const commented = admin('[\n    { label: "A", href: "/admin" }, // a\n  ]').source;
    const split = [
      {
        path: app.path,
        source: commented.replace(
          /const ITEMS.*?<\/div>; \} /su,
          'import { Admin } from "./Admin"; ',
        ),
      },
      {
        path: "src/Admin.tsx",
        source:
          'import { AppNav } from "karst/catalog"; ' +
          /export function Admin.*?<\/div>; \}/su.exec(commented)![0],
      },
    ];
    for (const nearest of [
      [admin("ITEMS")],
      [admin("[]", '<AppNav title="B" items={[]} currentPath={() => "/"} />')],
      split,
    ]) {
      const outcome = run([...nearest, navShell(), page], [create]);
      expect(outcome).toMatchObject({
        kind: "applied",
        operations: [{ status: "created", link: "absent" }],
      });
      expect(routeRows(outcome).at(-1)).toEqual(["0.0.0", "/admin/users"]);
      expect(text(outcome, SHELL.path)).toBeUndefined();
      expect(text(outcome, "src/Admin.tsx")).toBeUndefined();
    }
  });

  test("a batch creates the layout and a page under it with its link", () => {
    const notes = { kind: "component" as const, path: "src/Notes.tsx", name: "Notes" };
    const shellModule = { kind: "module" as const, path: SHELL.path };
    const outcome = run(
      [landed],
      [
        { kind: "module.create", path: SHELL.path },
        {
          kind: "module.import.ensure",
          module: shellModule,
          binding: { kind: "package", packageName: "karst/catalog", exportName: "AppNav" },
        },
        {
          kind: "declaration.create",
          owner: shellModule,
          placement: { kind: "start" },
          as: "nav",
          source:
            'function ShellNav() { return <AppNav title="App" items={[{ label: "Home", href: "/" }]} currentPath={() => "/"} />; }',
        },
        {
          kind: "declaration.create",
          owner: shellModule,
          placement: { kind: "after", target: { kind: "alias", name: "nav" } },
          source:
            "export function Shell(props: {children?: any}) { return <div><ShellNav /><main>{props.children}</main></div>; }",
        },
        { kind: "route.layout", component: SHELL },
        { kind: "module.create", path: notes.path },
        {
          kind: "declaration.create",
          owner: { kind: "module", path: notes.path },
          placement: { kind: "start" },
          source: "export function Notes() { return <p>Notes</p>; }",
        },
        { kind: "route.create", path: "/notes", component: notes, link: { label: "Notes" } },
      ],
    );
    expect(outcome).toMatchObject({
      kind: "applied",
      operations: { 7: { status: "created", link: "added" } },
    });
    expect(routeRows(outcome)).toEqual([
      ["0", "/"],
      ["0.0", "/"],
      ["0.1", "/notes"],
    ]);
    expect(text(outcome, SHELL.path)).toContain('{ label: "Notes", href: "/notes" }');
  });
});

describe("a createRouter table", () => {
  const ENTRY = "src/app.tsx";
  const RENDER =
    "export default function App() { return <Router>{(props) => props.children}</Router>; }";
  const TASKS = { kind: "component" as const, path: "src/Tasks.tsx", name: "Tasks" };
  const tasks = { path: TASKS.path, source: "export function Tasks() { return <p>Tasks</p>; }" };
  const home = { path: "src/Home.tsx", source: "export function Home() { return <h1>Home</h1>; }" };
  /** The table's rows as written: `defineRoute` calls or plain objects. */
  const row = (style: "call" | "object", members: string) =>
    style === "call" ? `defineRoute({ ${members} })` : `{ ${members} }`;
  const imports = (style: "call" | "object", more = "") =>
    `import { createRouter${style === "call" ? ", defineRoute" : ""}${more} } from "@solidjs/router";\n` +
    'import { Home } from "./Home";\n';
  /** The table in `src/app.tsx`, in `src/router.tsx`, or there through a composing `defineRoutes` const. */
  const layouts = (style: "call" | "object") => {
    const first = row(style, 'path: "/", component: Home');
    return {
      entry: {
        module: ENTRY,
        files: [
          {
            path: ENTRY,
            source: `${imports(style)}const Router = createRouter({ routes: [${first}] });\n${RENDER}\n`,
          },
        ],
      },
      module: {
        module: "src/router.tsx",
        files: [
          {
            path: "src/router.tsx",
            source: `${imports(style)}export const Router = createRouter({ routes: [${first}] });\n`,
          },
          { path: ENTRY, source: `import { Router } from "./router";\n${RENDER}\n` },
        ],
      },
      composed: {
        module: "src/router.tsx",
        files: [
          {
            path: "src/router.tsx",
            source:
              `${imports(style, ", defineRoutes")}const appRoutes = defineRoutes([${first}]);\n` +
              "export const Router = createRouter({ routes: appRoutes });\n",
          },
          { path: ENTRY, source: `import { Router } from "./router";\n${RENDER}\n` },
        ],
      },
    };
  };
  const rowsOf = (files: readonly NormFile[], path: string) => {
    const file = files.find((file) => file.path === path)!;
    return nfRouteTableV1({ root: file.nf, imports: [...file.imports] })!.rows.map((row) => [
      row.occurrence.join("."),
      row.fullPath,
    ]);
  };
  /** Applies `operations`, checking each operation's result, and returns the next sources. */
  const step = (
    sources: ProjectSource,
    operations: readonly NfOperationV1[],
    expected: readonly object[],
  ) => {
    const outcome = run(sources, operations);
    expect(outcome).toMatchObject({ kind: "applied", operations: expected });
    if (outcome.kind !== "applied") throw new Error("refused");
    const changed = new Map(outcome.changed.map((file) => [file.path, file.text]));
    return {
      files: outcome.files,
      sources: sources.map((file) => ({ ...file, source: changed.get(file.path) ?? file.source })),
      text: (path: string) => changed.get(path),
    };
  };

  for (const style of ["call", "object"] as const) {
    for (const [layout, { module, files }] of Object.entries(layouts(style))) {
      test(`creates, nests, links and removes a route in a table of ${style} rows (${layout})`, () => {
        // A page at the top level, written in the table's row form, with no `routes` export added.
        const created = step(
          [...files, home, page, tasks, navShell()],
          [{ kind: "route.create", path: "/about", component: PAGE }],
          [{ status: "created" }],
        );
        expect(rowsOf(created.files, module)).toEqual([
          ["0", "/"],
          ["1", "/about"],
        ]);
        const about = row(style, 'path: "/about", component: Page');
        expect(created.text(module)).toContain(
          `${row(style, 'path: "/", component: Home')}, ${about}`,
        );
        expect(created.text(module)).toContain('import { Page } from "./Page";');
        expect(created.text(module)).not.toContain("export const routes");
        if (layout === "composed") expect(created.text(module)).toContain(`defineRoutes([`);
        if (style === "object") expect(created.text(module)).not.toContain("defineRoute(");
        // The layout takes the rows as its children.
        const nested = step(
          created.sources,
          [{ kind: "route.layout", component: SHELL }],
          [{ status: "created" }],
        );
        expect(rowsOf(nested.files, module)).toEqual([
          ["0", "/"],
          ["0.0", "/"],
          ["0.1", "/about"],
        ]);
        expect(nested.text(module)).toContain(
          `${row(style, `component: Shell, children: [${row(style, 'path: "/", component: Home')}, ${about}]`)}`,
        );
        // A page defaults under the layout, and its link joins the layout's menu.
        const linked = step(
          nested.sources,
          [{ kind: "route.create", path: "/tasks", component: TASKS, link: { label: "Tasks" } }],
          [{ status: "created", link: "added" }],
        );
        expect(rowsOf(linked.files, module).at(-1)).toEqual(["0.2", "/tasks"]);
        expect(linked.text(module)).toContain(row(style, 'path: "/tasks", component: Tasks'));
        expect(linked.text(SHELL.path)).toContain('{ label: "Tasks", href: "/tasks" }');
        expect(nfRouteLinkPathsV1(linked.files)).toEqual(["/", "/about", "/tasks"]);
        // The route leaves the table with its menu item.
        const removed = step(
          linked.sources,
          [{ kind: "route.remove", component: TASKS }],
          [{ status: "changed" }],
        );
        expect(rowsOf(removed.files, module)).toEqual([
          ["0", "/"],
          ["0.0", "/"],
          ["0.1", "/about"],
        ]);
        expect(removed.text(module)).not.toContain("Tasks");
        expect(removed.text(SHELL.path)).not.toContain("/tasks");
        // A list page takes `info.list` in its row as written.
        const listed = step(
          removed.sources,
          [{ kind: "route.record", component: PAGE, key: "list", record: "notes" }],
          [{ status: "changed" }],
        );
        expect(listed.text(module)).toContain(
          row(style, 'path: "/about", component: Page, info: { list: "notes" }'),
        );
      });
    }
  }

  const ABOUT = { kind: "component" as const, path: "src/pages/about.tsx", name: "About" };
  const about = {
    path: ABOUT.path,
    source: "export default function About() { return <p>About</p>; }",
  };
  /** The table in `src/app.tsx`, with `lazy` imported as `lazyImport` writes it. */
  const lazyTable = (rows: string, lazyImport = 'import { lazy } from "solid-js";') => ({
    path: ENTRY,
    source:
      `import { createRouter } from "@solidjs/router";\n${lazyImport}\n` +
      'import { Home } from "./Home";\nconst About = lazy(() => import("./pages/about"));\n' +
      `const Router = createRouter({ routes: ${rows} });\n${RENDER}\n`,
  });

  test("a lazy row's page is the component its module exports: a parent, linked, created under and removed", () => {
    const table = (rows: string) => lazyTable(rows);
    // The layout row is an inline lazy row naming an export; `/about` names a lazy const; `/page`
    // an inline lazy row of a default export.
    const sources = [
      table(
        '[{ component: lazy(() => import("./Shell"), { export: "Shell" }), children: [' +
          '{ path: "/", component: Home }, { path: "/about", component: About }, ' +
          '{ path: "/page", component: lazy(() => import("./Page"), { export: "Page" }) }] }]',
      ),
      home,
      about,
      page,
      tasks,
      navShell('[{ label: "Home", href: "/" }, { label: "About", href: "/about" }]'),
    ];
    const files = normalize(sources).files;
    expect(nfRouteParentsV1(files)).toEqual([
      {
        ref: { kind: "route", path: ENTRY, fullPath: "/", occurrence: [0] },
        component: { path: SHELL.path, name: "Shell" },
      },
    ]);
    expect(nfRouteOfComponentV1(files, ABOUT)).toEqual({
      routePath: "/about",
      fullPath: "/about",
      link: { label: "About" },
      menu: { path: SHELL.path, statement: 1 },
    });
    // A page defaults under the lazy layout, and its link joins the layout's menu.
    const created = step(
      sources,
      [{ kind: "route.create", path: "/tasks", component: TASKS, link: { label: "Tasks" } }],
      [{ status: "created", link: "added" }],
    );
    expect(rowsOf(created.files, ENTRY).at(-1)).toEqual(["0.3", "/tasks"]);
    expect(created.text(ENTRY)).toContain('{ path: "/tasks", component: Tasks }');
    expect(created.text(SHELL.path)).toContain('{ label: "Tasks", href: "/tasks" }');
    // A lazy row leaves the table with its menu item.
    const removed = step(
      created.sources,
      [
        { kind: "route.remove", component: ABOUT },
        { kind: "route.remove", component: PAGE },
      ],
      [{ status: "changed" }, { status: "changed" }],
    );
    expect(rowsOf(removed.files, ENTRY)).toEqual([
      ["0", "/"],
      ["0.0", "/"],
      ["0.1", "/tasks"],
    ]);
    expect(removed.text(SHELL.path)).not.toContain("/about");
    // A static row importing the default export names the same page.
    const statically = normalize([
      {
        path: ENTRY,
        source:
          'import { createRouter } from "@solidjs/router";\nimport About from "./pages/about";\n' +
          `const Router = createRouter({ routes: [{ path: "/about", component: About }] });\n${RENDER}\n`,
      },
      about,
    ]).files;
    expect(nfRouteOfComponentV1(statically, ABOUT)).toEqual({
      routePath: "/about",
      fullPath: "/about",
    });
    // A lazy form the row facts do not read names no page: the gate refuses it `unread-rows`.
    const unread = normalize([
      table('[{ path: "/about", component: lazy(() => import("./pages/about").then((m) => m)) }]'),
      home,
      about,
    ]).files;
    expect(nfRouteOfComponentV1(unread, ABOUT)).toBeUndefined();
  });

  test("a lazy row names a page only through solid-js's lazy and an export its module declares", () => {
    const IMPL = { kind: "component" as const, path: "src/pages/impl.tsx", name: "About" };
    const impl = {
      path: IMPL.path,
      source:
        "export function About() { return <p>About</p>; } function Hidden() { return <p />; } export const used = Hidden;",
    };
    const routeOf = (row: string, lazyImport?: string, target = IMPL) =>
      nfRouteOfComponentV1(
        normalize([lazyTable(`[${row}]`, lazyImport), home, about, impl]).files,
        target,
      );
    // A re-exporting module is never a lazy row's target: normalization refuses its `import()`.
    expect(() =>
      normalize([
        lazyTable("[]"),
        home,
        { path: ABOUT.path, source: 'export { About } from "./impl";' },
        impl,
      ]),
    ).toThrow(/KST_IMPORT_EXPORT_FORM_UNSUPPORTED/u);
    // An export the target lacks, or a declaration it does not export, names no page.
    expect(
      routeOf(
        '{ path: "/about", component: lazy(() => import("./pages/impl"), { export: "Missing" }) }',
      ),
    ).toBeUndefined();
    expect(
      routeOf(
        '{ path: "/about", component: lazy(() => import("./pages/impl"), { export: "Hidden" }) }',
        undefined,
        { ...IMPL, name: "Hidden" },
      ),
    ).toBeUndefined();
    const row =
      '{ path: "/about", component: lazy(() => import("./pages/impl"), { export: "About" }) }';
    expect(routeOf(row)).toEqual({ routePath: "/about", fullPath: "/about" });
    // Casts are read through.
    const SOLID = 'import { lazy } from "solid-js";';
    const LOAD = 'lazy(() => import("./pages/impl"), { export: "About" })';
    const at = { routePath: "/about", fullPath: "/about" };
    expect(routeOf(`{ path: "/about", component: ${LOAD} as any }`)).toEqual(at);
    expect(
      routeOf('{ path: "/about", component: Cast }', `${SOLID}\nconst Cast = ${LOAD} as any;`),
    ).toEqual(at);
    // A `lazy` of another package, or a module function named `lazy`, loads no page.
    expect(routeOf(row, 'import { lazy } from "other-lazy";')).toBeUndefined();
    expect(routeOf(row, "function lazy(load: any) { return load; }")).toBeUndefined();
    // A lazy row in a table the server copy keeps (`defineRoute` rows) is unread: the gate refuses
    // it `unread-rows`, and it names no page.
    expect(
      routeOf(
        `defineRoute({ path: "/about", component: ${LOAD} })`,
        `${SOLID}\nimport { defineRoute } from "@solidjs/router";`,
      ),
    ).toBeUndefined();
  });

  test("a default-imported pathless layout is a route.create's default parent, and its menu takes the link", () => {
    const layout = navShell();
    const created = step(
      [
        {
          path: ENTRY,
          source:
            'import { createRouter } from "@solidjs/router";\nimport Shell from "./Shell";\nimport { Home } from "./Home";\n' +
            `const Router = createRouter({ routes: [{ component: Shell, children: [{ path: "/", component: Home }] }] });\n${RENDER}\n`,
        },
        home,
        tasks,
        {
          ...layout,
          source: layout.source.replace("export function Shell", "export default function Shell"),
        },
      ],
      [{ kind: "route.create", path: "/tasks", component: TASKS, link: { label: "Tasks" } }],
      [{ status: "created", link: "added" }],
    );
    expect(rowsOf(created.files, ENTRY)).toEqual([
      ["0", "/"],
      ["0.0", "/"],
      ["0.1", "/tasks"],
    ]);
    expect(created.text(SHELL.path)).toContain('{ label: "Tasks", href: "/tasks" }');
  });

  test("a table holding a shape the operations do not read refuses every route operation and is never converted", () => {
    const HEAD =
      'import { createRouter, defineRoute, defineRoutes } from "@solidjs/router";\n' +
      'import { Home } from "./Home";\nimport { Shell } from "./Shell";\nimport { more } from "./more";\n';
    const more = {
      path: "src/more.tsx",
      source:
        'import { defineRoutes } from "@solidjs/router";\nimport { Home } from "./Home";\n' +
        'export const more = defineRoutes([{ path: "/more", component: Home }]);\n' +
        "export const nested = { list: more };\n",
    };
    const table = (body: string) => ({
      path: ENTRY,
      source: `${HEAD.replace('import { more } from "./more";', 'import { more, nested } from "./more";')}${body}\n${RENDER}\n`,
    });
    const HOME = '{ path: "/", component: Home }';
    for (const [shape, body] of [
      [
        "routes made by a call",
        "const table = () => [];\nconst Router = createRouter({ routes: table() });",
      ],
      [
        "a row naming a const",
        `const layout = defineRoute({ component: Shell, children: [${HOME}] });\nconst Router = createRouter({ routes: [layout] });`,
      ],
      ["a defineRoutes row", `const Router = createRouter({ routes: [defineRoutes(${HOME})] });`],
      ["a row through as", `const Router = createRouter({ routes: [${HOME} as any] });`],
      [
        "a row with a spread",
        `const base = ${HOME};\nconst Router = createRouter({ routes: [{ ...base }] });`,
      ],
      [
        "a computed path",
        'const at = "/";\nconst Router = createRouter({ routes: [{ path: at, component: Home }] });',
      ],
      [
        "children naming an imported const",
        "const Router = createRouter({ routes: [{ component: Shell, children: more }] });",
      ],
      [
        "children naming a member",
        "const Router = createRouter({ routes: [{ component: Shell, children: nested.list }] });",
      ],
      [
        "children naming a const two rows share",
        `const pages = [${HOME}];\nconst Router = createRouter({ routes: [{ path: "/a", component: Shell, children: pages }, { path: "/b", component: Shell, children: pages }] });`,
      ],
      [
        "a repeated path key",
        'const Router = createRouter({ routes: [{ path: "/", path: "/x", component: Home }] });',
      ],
      ["a repeated routes key", `const Router = createRouter({ routes: [${HOME}], routes: [] });`],
      [
        "a second Router",
        `const Router = createRouter({ routes: [${HOME}] });\nconst Other = createRouter({ routes: [] });`,
      ],
    ] as const) {
      const sources = [table(body), home, page, more, navShell()];
      for (const operation of [
        { kind: "route.create", path: "/about", component: PAGE },
        {
          kind: "route.create",
          path: "y",
          component: PAGE,
          parent: { kind: "route", path: ENTRY, fullPath: "/a" },
        },
        { kind: "route.layout", component: SHELL },
        { kind: "route.remove", component: { kind: "component", path: home.path, name: "Home" } },
      ] as const) {
        expect(
          run(sources, [operation as NfOperationV1]),
          `${shape}: ${operation.kind}`,
        ).toMatchObject({
          kind: "refused",
          diagnostic: {
            repair: {
              params: {
                reason: "target",
                detail: expect.stringContaining("the table holds another shape"),
              },
            },
          },
        });
      }
      // Nor is its entry a landing page a menu may link to.
      expect(nfRouteLinkPathsV1(normalize(sources).files), shape).toEqual([]);
    }
  });
});

describe("layout placement and link candidates", () => {
  test("a layout placement refuses a route path, parent or link", () => {
    const fill = {
      name: "Shell",
      imports: [],
      declarations: [],
      operand: { kind: "nf", nodes: [{ kind: "ComponentDecl", atoms: ["Shell"], children: [] }] },
    } as unknown as FilledTemplate;
    const route = { kind: "route" as const, path: SHELL.path, layout: true };
    expect(placeFilledTemplate(fill, route).at(-1)).toEqual({
      kind: "route.layout",
      component: SHELL,
    });
    for (const extra of [
      { routePath: "/shell" },
      { parent: { kind: "route" as const, path: app.path, fullPath: "/" } },
      { link: {} },
    ]) {
      expect(
        () => placeFilledTemplate(fill, { ...route, ...extra } as never),
        JSON.stringify(extra),
      ).toThrow(TemplateFillRequestError);
    }
  });

  test("link candidates list one path per Router pattern", () => {
    const files = normalize([
      shell,
      routed(
        '[{ path: "/Task", component: App }, { path: "/task", component: App }, { path: "/x/:id", component: App }]',
      ),
    ]).files;
    expect(nfRouteLinkPathsV1(files)).toEqual(["/Task"]);
    // A page's sub-pages follow it, wherever the table lists them.
    const nested = normalize([
      shell,
      routed(
        '[{ path: "/", component: App }, { path: "/tasks/all", component: App }, { path: "/notes", component: App }, ' +
          '{ path: "/tasks", component: App }, { path: "/tasks/done", component: App }]',
      ),
    ]).files;
    expect(nfRouteLinkPathsV1(nested)).toEqual([
      "/",
      "/tasks",
      "/tasks/all",
      "/tasks/done",
      "/notes",
    ]);
  });

  test("row link candidates list leaf pages with exactly one parameter, one path per Router pattern", () => {
    const files = normalize([
      shell,
      routed(
        '[{ path: "/Task", component: App }, { path: "/cook/:id", component: App }, { path: "/Cook/:slug", component: App }, ' +
          '{ path: "/x/:a/:b", component: App }, { path: "/files/*rest", component: App }]',
      ),
    ]).files;
    expect(nfRouteParamPathsV1(files)).toEqual(["/cook/:id"]);
  });
});

describe("the hand-written navigation a page link joins", () => {
  // Two known pages, `/` and `/about`; the new page is placed at `/tasks` beside the nav's edit.
  const navApp = (nav: string) => ({
    path: app.path,
    source:
      'import { A, createRouter } from "@solidjs/router";\n\n' +
      `${nav}\n\n` +
      "export function Home() {\n  return <main>Home</main>;\n}\n\n" +
      'export const Router = createRouter({ routes: [{ path: "/", component: Home }, { path: "/about", component: Home }] });\n',
  });
  const LINKS =
    'export function Nav() {\n  return (\n    <nav class="flex gap-2">\n      <A href="/" end>Home</A>\n      <A href="/about">About</A>\n    </nav>\n  );\n}';
  const ARRAY =
    'export const links = [\n  { href: "/", label: "Home" },\n  { href: "/about", label: "About" },\n];';
  const TASKS = [
    { label: "Tasks", href: "/tasks" },
    { label: "Tasks All", href: "/tasks/all" },
  ];
  /** The nav module's text after a page and its links: only the routes table and the nav change. */
  const linked = (nav: string) => {
    const sources = [navApp(nav), page];
    const files = normalize(sources).files;
    const read = nfRouteNavV1(files);
    if (read.kind !== "links" && read.kind !== "array") throw new Error(JSON.stringify(read));
    const outcome = run(sources, [
      { kind: "route.create", path: "/tasks", component: PAGE },
      ...nfRouteNavLinkOperationsV1(files, read, TASKS),
    ]);
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    expect(outcome.changed.map((row) => [row.path, row.reprinted])).toEqual([
      [app.path, undefined],
    ]);
    return { read, text: text(outcome, app.path)! };
  };
  const table = (source: string) =>
    source.replace(
      '{ path: "/about", component: Home }]',
      '{ path: "/about", component: Home }, { path: "/tasks", component: Page }]',
    );

  test("sibling <A> links take a copy of the last link with the new href and label, after it", () => {
    const { read, text: written } = linked(LINKS);
    expect(read).toMatchObject({ kind: "links", hrefs: ["/", "/about"] });
    expect(written).toBe(
      table(navApp(LINKS).source)
        .replace(
          'import { A, createRouter } from "@solidjs/router";\n',
          'import { A, createRouter } from "@solidjs/router";\nimport { Page } from "./Page";\n',
        )
        .replace(
          '      <A href="/about">About</A>\n',
          '      <A href="/about">About</A>\n      <A href="/tasks">\n        Tasks\n      </A>\n      <A href="/tasks/all">\n        Tasks All\n      </A>\n',
        ),
    );
  });

  test("a copied link leaves out the last link's id, which must stay unique, and keeps its other attributes", () => {
    const IDS =
      'export function Nav() {\n  return (\n    <nav class="flex gap-2">\n      <A href="/" id="to-home">Home</A>\n      <A href="/about" id="to-about" class="px-2">About</A>\n    </nav>\n  );\n}';
    const { text: written } = linked(IDS);
    expect(written).toContain('<A href="/tasks" class="px-2">');
    expect(written).toContain('<A href="/tasks/all" class="px-2">');
    expect(written.match(/id="to-about"/g)).toHaveLength(1);
  });

  test("an array of { href, label } takes new items of the same shape, each written alone", () => {
    const { read, text: written } = linked(ARRAY);
    expect(read).toMatchObject({ kind: "array", hrefs: ["/", "/about"], label: "label" });
    expect(written).toBe(
      table(navApp(ARRAY).source)
        .replace(
          'import { A, createRouter } from "@solidjs/router";\n',
          'import { A, createRouter } from "@solidjs/router";\nimport { Page } from "./Page";\n',
        )
        .replace(
          '  { href: "/about", label: "About" },\n',
          '  { href: "/about", label: "About" },\n  { href: "/tasks", label: "Tasks" },\n  { href: "/tasks/all", label: "Tasks All" },\n',
        ),
    );
  });

  test("two candidates, a conditional link, computed hrefs and text beside links are ambiguous; a lone link outside a <nav> and links to unknown pages are not navigation", () => {
    const read = (nav: string) => nfRouteNavV1(normalize([navApp(nav)]).files);
    const nav = (body: string) => `export function Nav() { return ${body}; }`;
    expect(read(`${LINKS}\n${ARRAY}`)).toEqual({
      kind: "ambiguous",
      reason: "several",
      paths: [app.path],
    });
    expect(
      read(
        'export function Nav(p: { more: boolean }) { return <nav><A href="/">Home</A>{p.more && <A href="/about">About</A>}</nav>; }',
      ),
    ).toMatchObject({ kind: "ambiguous", reason: "conditional" });
    // One computed href beside a known one, or every href computed.
    for (const source of [
      `const about = "/about"; ${nav('<nav><A href="/">Home</A><A href={about}>About</A></nav>')}`,
      `const HOME = "/", ABOUT = "/about"; ${nav("<nav><A href={HOME}>Home</A><A href={ABOUT}>About</A></nav>")}`,
      'const links = [{ href: "/", label: "Home" }, { href: String(1), label: "One" }];',
      'const HOME = "/", ABOUT = "/about"; const links = [{ href: HOME, label: "Home" }, { href: ABOUT, label: "About" }];',
    ])
      expect(read(source), source).toMatchObject({ kind: "ambiguous", reason: "computed" });
    // Text between a nav's links makes it ambiguous.
    expect(read(nav('<nav><A href="/">Home</A> | <A href="/about">About</A></nav>'))).toMatchObject(
      { kind: "ambiguous", reason: "text" },
    );
    // One link outside a <nav> is no navigation: a header's logo, an inline link, a lone item.
    for (const source of [
      nav('<header><a href="/" class="logo"><b>Logo</b></a><div class="spacer" /></header>'),
      nav('<p>Go <A href="/">home</A></p>'),
      nav('<div class="hero"><A href="/about" class="button">Get started</A></div>'),
      'const start = [{ href: "/about", label: "About" }];',
    ])
      expect(read(source), source).toEqual({ kind: "none" });
    // A <nav> with one link is a nav; links and items only to unknown pages are none.
    expect(read(nav('<nav><A href="/">Home</A></nav>'))).toMatchObject({ kind: "links" });
    expect(
      read(
        `${nav('<nav><A href="/docs">Docs</A><A href="/blog">Blog</A></nav>')} const out = [{ href: "/docs", label: "Docs" }];`,
      ),
    ).toEqual({ kind: "none" });
    // A statement the caller leaves out (a clean instance's code) holds no candidate.
    const files = normalize([navApp(LINKS)]).files;
    expect(
      nfRouteNavV1(files, undefined, (path, statement) => path === app.path && statement === 1),
    ).toEqual({ kind: "none" });
  });

  test("links that all name one URL count only when no other navigation does; a one-link <nav> outranks them", () => {
    const read = (nav: string) => nfRouteNavV1(normalize([navApp(nav)]).files);
    const nav = (name: string, body: string) => `export function ${name}() { return ${body}; }`;
    // Inline links in a sentence, all to one page.
    const terms = nav(
      "Terms",
      '<p>By continuing you accept our <A href="/about">Terms</A> and <A href="/about">Privacy</A>.</p>',
    );
    // A placeholder <nav> whose links all name one page.
    const tabs = nav(
      "Tabs",
      '<nav><A href="/about">Overview</A><A href="/about/">Customers</A><A href="/about">Settings</A></nav>',
    );
    // A placeholder sidebar whose items all name the landing page.
    const sidebar =
      'export const tabs = [{ href: "/", label: "Mail" }, { href: "/", label: "Inbox" }];';
    // Alone, each is read as any navigation is: the sentence has text, the others are candidates.
    expect(read(terms)).toMatchObject({ kind: "ambiguous", reason: "text" });
    expect(read(tabs)).toMatchObject({ kind: "links", hrefs: ["/about", "/about/", "/about"] });
    expect(read(sidebar)).toMatchObject({ kind: "array", hrefs: ["/", "/"] });
    expect(read(`${tabs}\n${sidebar}`)).toMatchObject({ kind: "ambiguous", reason: "several" });
    // Beside a navigation of distinct pages, they are left out, whether it is links or an array.
    const sameUrl = [terms, tabs, sidebar].join("\n");
    expect(read(`${sameUrl}\n${LINKS}`)).toMatchObject({ kind: "links", hrefs: ["/", "/about"] });
    expect(read(`${sameUrl}\n${ARRAY}`)).toMatchObject({ kind: "array", hrefs: ["/", "/about"] });
    // A <nav> with one link is such a navigation.
    expect(
      read(`${sameUrl}\n${nav("Nav", '<nav><A href="/about">About</A></nav>')}`),
    ).toMatchObject({
      kind: "links",
      hrefs: ["/about"],
    });
  });

  test("an ambiguous navigation names only the modules that hold its reason", () => {
    const other = {
      path: "src/other.tsx",
      source:
        'import { A } from "@solidjs/router";\n' +
        'export function Other() { return <nav><A href="/">Home</A> | <A href="/about">About</A></nav>; }\n',
    };
    const conditional =
      'export function Nav(p: { more: boolean }) { return <nav><A href="/">Home</A>{p.more && <A href="/about">About</A>}</nav>; }';
    expect(nfRouteNavV1(normalize([navApp(conditional), other]).files)).toEqual({
      kind: "ambiguous",
      reason: "conditional",
      paths: [app.path],
    });
  });

  test("expression.element.insert places one element in an array literal, and refuses another target or sibling", () => {
    const sources = [navApp(ARRAY)];
    const files = normalize(sources).files;
    const read = nfRouteNavV1(files);
    if (read.kind !== "array") throw new Error(JSON.stringify(read));
    const first = run(sources, [
      {
        kind: "expression.element.insert",
        target: read.array,
        placement: { kind: "first" },
        source: '{ href: "/tasks", label: "Tasks" }',
      },
    ]);
    expect(text(first, app.path)).toContain(
      'export const links = [\n  { href: "/tasks", label: "Tasks" },\n  { href: "/", label: "Home" },',
    );
    expect(
      run(sources, [
        {
          kind: "expression.element.insert",
          target: read.items[0]!,
          placement: { kind: "last" },
          source: '{ href: "/tasks", label: "Tasks" }',
        },
      ]),
    ).toMatchObject({
      kind: "refused",
      diagnostic: { repair: { params: { reason: "expression" } } },
    });
    // The first item's `href` value is inside the array, not one of its elements.
    const at = [...read.items[0]!.occurrence!, 0, 0];
    let href = files.find((file) => file.path === app.path)!.nf;
    for (const index of at) href = href.children[index]!;
    expect(
      run(sources, [
        {
          kind: "expression.element.insert",
          target: read.array,
          placement: {
            kind: "after",
            sibling: { kind: "node", path: app.path, id: href.id, occurrence: at },
          },
          source: { kind: "nf", nodes: [{ kind: "StrLit", atoms: ["x"], children: [] }] },
        },
      ]),
    ).toMatchObject({
      kind: "refused",
      diagnostic: { repair: { params: { reason: "placement" } } },
    });
  });
});

describe("route params of a placement target", () => {
  const route = (parent: string | undefined, routePath: string) => ({
    kind: "route" as const,
    routePath,
    ...(parent === undefined
      ? {}
      : { parent: { kind: "route" as const, path: app.path, fullPath: parent } }),
  });

  test("a route placement has the required params of its parent plus its own path", () => {
    const files = normalize([app]).files;
    expect(nfRouteParamsOfTargetV1(files, route(undefined, "/projects/:id"))).toEqual(["id"]);
    expect(
      nfRouteParamsOfTargetV1(files, route("/orgs/:org/projects/:id", "tasks/:taskId")),
    ).toEqual(["org", "id", "taskId"]);
    expect(nfRouteParamsOfTargetV1(files, route("/projects/:id", "tasks"))).toEqual(["id"]);
    expect(nfRouteParamsOfTargetV1(files, route(undefined, "/tasks"))).toEqual([]);
  });

  test("optional and rest params are excluded", () => {
    const files = normalize([app]).files;
    expect(nfRouteParamsOfTargetV1(files, route(undefined, "/projects/:id/:tab?/*rest"))).toEqual([
      "id",
    ]);
    const optional = normalize([shell, routed('[{ path: "/a/:id?", component: App }]')]).files;
    expect(
      nfRouteParamsOfTargetV1(optional, { kind: "component", path: app.path, name: "App" }),
    ).toEqual([]);
  });

  test("a component reached by two routes gets only their common params, directly or rendered in the same module", () => {
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; ' +
        "export function Tasks() { return <p>Tasks</p>; } " +
        "export function Board() { return <main><Tasks /></main>; } " +
        "export function Other() { return <p>Other</p>; } " +
        'export const Router = createRouter({ routes: [{ path: "/orgs/:org/projects/:id", component: Tasks }, { path: "/boards/:id", component: Board }, ' +
        '{ path: "/other/:x", component: Other }] });',
    };
    const files = normalize([source]).files;
    expect(
      nfRouteParamsOfTargetV1(files, { kind: "component", path: app.path, name: "Tasks" }),
    ).toEqual(["id"]);
    expect(
      nfRouteParamsOfTargetV1(files, { kind: "component", path: app.path, name: "Board" }),
    ).toEqual(["id"]);
    // A node handle names the component holding it.
    const file = files.find((row) => row.path === app.path)!;
    const board = file.nf.children.findIndex(
      (node) => node.kind === "ComponentDecl" && node.atoms[0] === "Board",
    );
    expect(
      nfRouteParamsOfTargetV1(files, {
        kind: "node",
        path: app.path,
        id: file.nf.children[board]!.id,
        occurrence: [board],
      }),
    ).toEqual(["id"]);
  });

  test("a target reached only from another module, or by no route, gets none", () => {
    const layout = {
      path: "src/Layout.tsx",
      source:
        'import { Page } from "./Page"; export function Layout() { return <main><Page /></main>; }',
    };
    const source = {
      path: app.path,
      source:
        'import { createRouter } from "@solidjs/router"; import { Layout } from "./Layout"; ' +
        'export function App() { return <h1>Landing</h1>; } export const Router = createRouter({ routes: [{ path: "/projects/:id", component: Layout }] });',
    };
    const files = normalize([source, layout, page]).files;
    expect(
      nfRouteParamsOfTargetV1(files, { kind: "component", path: "src/Layout.tsx", name: "Layout" }),
    ).toEqual(["id"]);
    expect(nfRouteParamsOfTargetV1(files, PAGE)).toEqual([]);
    expect(
      nfRouteParamsOfTargetV1(files, { kind: "component", path: app.path, name: "App" }),
    ).toEqual([]);
  });
});

describe("route parents", () => {
  test("lists the rows whose component renders children, with that component, and none without one routes table", () => {
    const rows = routed(
      '[{ path: "/", component: App }, { path: "/", component: Shell, children: [{ path: "page", component: Page }] }]',
    );
    const files = normalize([
      shell,
      page,
      { ...rows, source: `import { Page } from "./Page"; ${rows.source}` },
    ]).files;
    const parents = nfRouteParentsV1(files);
    expect(parents).toEqual([
      {
        ref: { kind: "route", path: app.path, fullPath: "/", occurrence: expect.any(Array) },
        component: { path: SHELL.path, name: "Shell" },
      },
    ]);
    expect(routeRowsOf(files)).toContainEqual([parents[0]!.ref.occurrence!.join("."), "/"]);
    // The landing page shares the layout's full path but renders no children: only the layout is a parent.
    expect(routeRowsOf(files).filter(([, fullPath]) => fullPath === "/")).toHaveLength(2);
    expect(nfRouteParentsV1(normalize([shell, page, app]).files)).toEqual([]);
  });
});

describe("route of a component", () => {
  const withPage = (rows: string, layout = shell) => {
    const table = routed(rows);
    return normalize([
      layout,
      page,
      { ...table, source: `import { Page } from "./Page"; ${table.source}` },
    ]).files;
  };
  const nested =
    '[{ path: "/", component: App }, { path: "/", component: Shell, children: [{ path: "page", component: Page }] }]';

  test("is the one row's path relative to its parent, and none for no row or several", () => {
    const files = withPage(nested);
    expect(nfRouteOfComponentV1(files, PAGE)).toEqual({ routePath: "page", fullPath: "/page" });
    expect(nfRouteOfComponentV1(files, SHELL)).toEqual({ routePath: "/", fullPath: "/" });
    expect(
      nfRouteOfComponentV1(
        withPage('[{ path: "/a", component: Page }, { path: "/b", component: Page }]'),
        PAGE,
      ),
    ).toBeUndefined();
    expect(nfRouteOfComponentV1(normalize([shell, page, app]).files, PAGE)).toBeUndefined();
  });

  test("carries the nearest menu's item label, or reads inexpressible when that item is not a plain label and href, and where a readable menu is", () => {
    // The module statement that holds the AppNav: ShellNav, which the layout renders, after the import.
    const menu = { path: "src/Shell.tsx", statement: 1 };
    expect(
      nfRouteOfComponentV1(
        withPage(
          nested,
          navShell('[{ label: "Home", href: "/" }, { label: "My page", href: "/Page" }]'),
        ),
        PAGE,
      ),
    ).toEqual({ routePath: "page", fullPath: "/page", link: { label: "My page" }, menu });
    expect(nfRouteOfComponentV1(withPage(nested, navShell()), PAGE)).toEqual({
      routePath: "page",
      fullPath: "/page",
      menu,
    });
    for (const items of [
      '[{ label: "My page", href: "/page", icon: "x" }]',
      '[{ label: "A", href: "/page" }, { label: "B", href: "/page" }]',
    ]) {
      expect(nfRouteOfComponentV1(withPage(nested, navShell(items)), PAGE)).toEqual({
        routePath: "page",
        fullPath: "/page",
        link: "inexpressible",
        menu,
      });
    }
    // A menu that cannot be read has no place to take a link; its module is named.
    expect(
      nfRouteOfComponentV1(
        withPage(nested, navShell('[{ label: "A", href: "/page" }, "x"]')),
        PAGE,
      ),
    ).toEqual({
      routePath: "page",
      fullPath: "/page",
      link: "inexpressible",
      unusableMenu: menu.path,
    });
  });
});

describe("record routes", () => {
  /** The routes module importing Page, with `table` as the Router's routes; `Org` forwards children. */
  const table = (rows: string) => ({
    path: app.path,
    source:
      'import { createRouter } from "@solidjs/router"; import { Page } from "./Page"; ' +
      "export function App() { return <h1>Landing</h1>; } export function Org(props: {children?: any}) { return <main>{props.children}</main>; } " +
      `export const Router = createRouter({ routes: ${rows} });`,
  });
  const record = (outcome: ReturnType<typeof applyNfOperationsV1>) => {
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    return nfRouteOfComponentV1(outcome.files, PAGE)?.record;
  };

  test("route.create writes info.record only when one required :name is the full path's only parameter", () => {
    const created = run(
      [landed, page],
      [{ kind: "route.create", path: "/people/:id", component: PAGE, record: "people" }],
    );
    expect(text(created, app.path)).toContain(
      '{ path: "/people/:id", component: Page, info: { record: "people" } }',
    );
    expect(record(created)).toBe("people");
    // A key-field parameter addresses the record too; admission checks the field is unique text.
    expect(
      record(
        run(
          [landed, page],
          [{ kind: "route.create", path: "/people/:slug", component: PAGE, record: "people" }],
        ),
      ),
    ).toBe("people");
    for (const path of ["/people", "/people/*rest", "/people/:id/:tab"]) {
      expect(
        record(
          run([landed, page], [{ kind: "route.create", path, component: PAGE, record: "people" }]),
        ),
        path,
      ).toBeUndefined();
    }
    expect(
      run(
        [landed, page],
        [{ kind: "route.create", path: "/people/:id", component: PAGE, record: "" }],
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "record" } } },
    });
  });

  test("a route written through a parent reference reads the parent's path: static parents keep info.record, parameterised ones do not", () => {
    const parents = table(
      '[{ path: "/", component: App }, { path: "/admin", component: Org }, { path: "/orgs/:org", component: Org }]',
    );
    const under = (fullPath: string, occurrence: number[]) =>
      run(
        [parents, page],
        [
          {
            kind: "route.create",
            path: "people/:id",
            component: PAGE,
            record: "people",
            parent: { kind: "route", path: app.path, fullPath, occurrence },
          },
        ],
      );
    const admin = under("/admin", [1]);
    expect(routeRows(admin)).toContainEqual(["1.0", "/admin/people/:id"]);
    expect(record(admin)).toBe("people");
    const org = under("/orgs/:org", [2]);
    expect(routeRows(org)).toContainEqual(["2.0", "/orgs/:org/people/:id"]);
    expect(record(org)).toBeUndefined();
    expect(text(org, app.path)).not.toContain("info");
  });

  test("route.record sets, retargets and clears info.record, keeping other info members", () => {
    const set = run(
      [table('[{ path: "/people/:id", component: Page }]'), page],
      [{ kind: "route.record", component: PAGE, record: "people" }],
    );
    expect(text(set, app.path)).toContain(
      '{ path: "/people/:id", component: Page, info: { record: "people" } }',
    );
    const recorded = table(
      '[{ path: "/people/:id", component: Page, info: { title: "Person", record: "people" } }]',
    );
    const retarget = run(
      [recorded, page],
      [{ kind: "route.record", component: PAGE, record: "staff" }],
    );
    expect(text(retarget, app.path)).toContain('info: { title: "Person", record: "staff" }');
    const cleared = run([recorded, page], [{ kind: "route.record", component: PAGE }]);
    expect(text(cleared, app.path)).toContain('info: { title: "Person" }');
    const alone = run(
      [table('[{ path: "/people/:id", component: Page, info: { record: "people" } }]'), page],
      [{ kind: "route.record", component: PAGE }],
    );
    expect(text(alone, app.path)).toContain('{ path: "/people/:id", component: Page }');
    const added = run(
      [table('[{ path: "/people/:id", component: Page, info: { title: "Person" } }]'), page],
      [{ kind: "route.record", component: PAGE, record: "people" }],
    );
    expect(text(added, app.path)).toContain('info: { title: "Person", record: "people" }');
    const same = run(
      [recorded, page],
      [{ kind: "route.record", component: PAGE, record: "people" }],
    );
    expect(same).toMatchObject({
      kind: "applied",
      verification: "none",
      operations: [{ status: "unchanged" }],
    });
  });

  test("route.create writes info.list only on a full path without parameters", () => {
    const list = run(
      [landed, page],
      [{ kind: "route.create", path: "/people", component: PAGE, list: "people" }],
    );
    expect(text(list, app.path)).toContain(
      '{ path: "/people", component: Page, info: { list: "people" } }',
    );
    for (const path of ["/people/:org", "/people/*rest"]) {
      expect(
        text(
          run([landed, page], [{ kind: "route.create", path, component: PAGE, list: "people" }]),
          app.path,
        ),
        path,
      ).not.toContain("info");
    }
    expect(
      run([landed, page], [{ kind: "route.create", path: "/people", component: PAGE, list: "" }]),
    ).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "list" } } },
    });
  });

  test("route.record with key list sets, retargets and clears info.list, keeping other members", () => {
    const listed = table(
      '[{ path: "/people", component: Page, info: { title: "People", list: "people" } }]',
    );
    expect(
      text(
        run(
          [listed, page],
          [{ kind: "route.record", component: PAGE, record: "staff", key: "list" }],
        ),
        app.path,
      ),
    ).toContain('info: { title: "People", list: "staff" }');
    expect(
      text(run([listed, page], [{ kind: "route.record", component: PAGE, key: "list" }]), app.path),
    ).toContain('info: { title: "People" }');
    expect(
      text(
        run(
          [table('[{ path: "/people", component: Page }]'), page],
          [{ kind: "route.record", component: PAGE, record: "people", key: "list" }],
        ),
        app.path,
      ),
    ).toContain('{ path: "/people", component: Page, info: { list: "people" } }');
    expect(
      run(
        [listed, page],
        [{ kind: "route.record", component: PAGE, record: "people", key: "list" }],
      ),
    ).toMatchObject({ kind: "applied", operations: [{ status: "unchanged" }] });
  });

  test("route.record edits the effective, last info and record members", () => {
    const repeated = table(
      '[{ path: "/people/:id", component: Page, info: { title: "Old" }, info: { record: "people", record: "staff" } }]',
    );
    const files = normalize([repeated, page]).files;
    expect(nfRouteOfComponentV1(files, PAGE)?.record).toBe("staff");
    const retarget = run(
      [repeated, page],
      [{ kind: "route.record", component: PAGE, record: "teams" }],
    );
    expect(text(retarget, app.path)).toContain(
      'info: { title: "Old" }, info: { record: "people", record: "teams" }',
    );
  });

  test("route.record follows a row created earlier in the batch", () => {
    const outcome = run(
      [landed, page],
      [
        { kind: "route.create", path: "/people/:id", component: PAGE, record: "people" },
        { kind: "route.record", component: PAGE, record: "staff" },
      ],
    );
    expect(record(outcome)).toBe("staff");
  });

  test("route.record refuses an unreadable info, a missing or repeated row and an empty record", () => {
    for (const rows of [
      '[{ path: "/people/:id", component: Page, info: INFO }]',
      '[{ path: "/people/:id", component: Page, info: { ...INFO } }]',
    ]) {
      const source = table(rows);
      expect(
        run(
          [{ ...source, source: `const INFO = {}; ${source.source}` }, page],
          [{ kind: "route.record", component: PAGE, record: "people" }],
        ),
      ).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_SOURCE_OPERATION_INAPPLICABLE",
          repair: { params: { reason: "target" } },
        },
      });
    }
    for (const rows of [
      '[{ path: "/", component: App }]',
      '[{ path: "/a/:id", component: Page }, { path: "/b/:id", component: Page }]',
    ]) {
      expect(
        run([table(rows), page], [{ kind: "route.record", component: PAGE, record: "people" }]),
      ).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_SOURCE_OPERATION_INAPPLICABLE",
          repair: { params: { reason: "target" } },
        },
      });
    }
    expect(
      run(
        [table('[{ path: "/people/:id", component: Page }]'), page],
        [{ kind: "route.record", component: PAGE, record: "" }],
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostic: { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "record" } } },
    });
  });

  test("placement passes a record page's collection to route.create, and a layout refuses one", () => {
    const fill = {
      name: "Page",
      imports: [],
      declarations: [],
      operand: { kind: "nf", nodes: [{ kind: "ComponentDecl", atoms: ["Page"], children: [] }] },
    } as unknown as FilledTemplate;
    expect(
      placeFilledTemplate(fill, {
        kind: "route",
        path: PAGE.path,
        routePath: "/people/:id",
        record: "people",
      }).at(-1),
    ).toMatchObject({ kind: "route.create", path: "/people/:id", record: "people" });
    expect(() =>
      placeFilledTemplate(fill, { kind: "route", path: PAGE.path, layout: true, record: "people" }),
    ).toThrow(TemplateFillRequestError);
  });
});

describe("file pages", () => {
  const routing = { directory: "src/routes", pages: "files" as const };
  const root = {
    path: "src/router.ts",
    source:
      'import { createRouter } from "@solidjs/router"; import { fileRoutes } from "@solidjs/router/fs"; ' +
      'import { pageRoutes } from "virtual:file-routes"; export const Router = createRouter({ routes: fileRoutes(pageRoutes) });',
  };
  const pageFile = (path: string, name: string, body = `<p>${name}</p>`) => ({
    path: `src/routes/${path}`,
    source: `export default function ${name}() { return ${body}; }`,
  });
  const sources = [
    root,
    pageFile("index.tsx", "Home"),
    pageFile("(shop).tsx", "Shop"),
    pageFile("(shop)/cart.tsx", "Cart"),
    pageFile("cook/[id].tsx", "Cook", "<main><Steps /></main>"),
    pageFile("Cook/[slug].tsx", "CookSlug"),
    pageFile("x/[a]/[b].tsx", "Pair"),
    pageFile("files/[...rest].tsx", "Files"),
  ];
  // `Steps` is rendered by the `[id]` page in its own module, one level deep.
  sources[4] = {
    ...sources[4]!,
    source: `function Steps() { return <ol />; } ${sources[4]!.source}`,
  };
  const files = normalize(sources).files;

  test("page rows come from the files in manifest order with group segments dropped", () => {
    // Computed once per module list and configuration.
    expect(nfFileRoutePageRowsV1(files, routing)).toBe(nfFileRoutePageRowsV1(files, routing));
    expect(
      nfFileRoutePageRowsV1(files, routing).map((row) => [row.file, row.role, row.fullPath]),
    ).toEqual([
      ["src/routes/index.tsx", "page", "/"],
      ["src/routes/(shop).tsx", "layout", "/"],
      ["src/routes/(shop)/cart.tsx", "page", "/cart"],
      ["src/routes/x/[a]/[b].tsx", "page", "/x/:a/:b"],
      ["src/routes/cook/[id].tsx", "page", "/cook/:id"],
      ["src/routes/Cook/[slug].tsx", "page", "/Cook/:slug"],
      ["src/routes/files/[...rest].tsx", "page", "/files/*rest"],
    ]);
  });

  test("link and row-link candidates read the page files, never an unrouted landing page", () => {
    // Without the routing configuration the Router's `fileRoutes(…)` is no table route operations
    // edit, and a project with a Router is never converted: no landing page is listed.
    expect(nfRouteLinkPathsV1(files)).toEqual([]);
    // Layouts are not leaves; equal Router patterns list their first page.
    expect(nfRouteLinkPathsV1(files, routing)).toEqual(["/", "/cart"]);
    expect(nfRouteParamPathsV1(files, routing)).toEqual(["/cook/:id"]);
  });

  test("a component's route params come from the pages whose default export renders it", () => {
    expect(
      nfRouteParamsOfTargetV1(
        files,
        { kind: "component", path: "src/routes/cook/[id].tsx", name: "Steps" },
        routing,
      ),
    ).toEqual(["id"]);
    expect(
      nfRouteParamsOfTargetV1(
        files,
        { kind: "component", path: "src/routes/cook/[id].tsx", name: "Cook" },
        routing,
      ),
    ).toEqual(["id"]);
    expect(
      nfRouteParamsOfTargetV1(
        files,
        { kind: "component", path: "src/routes/index.tsx", name: "Home" },
        routing,
      ),
    ).toEqual([]);
  });

  test("under file-pages routing, route operations refuse with KST_SOURCE_REQUEST_INVALID operation-precondition naming the file edit", () => {
    const project = normalize([...sources, page, shell]).files;
    const cook = { kind: "component" as const, path: "src/routes/cook/[id].tsx", name: "Cook" };
    const cookPage = { kind: "route", path: "src/routes/cook/[id].tsx", fullPath: "/cook/:id" };
    const shop = { kind: "route", path: "src/routes/(shop).tsx", fullPath: "/" };
    for (const [operation, expected, files] of [
      [
        { kind: "route.create", path: "/tasks", component: PAGE },
        "create src/routes/tasks.tsx whose default export is the page",
        { file: "src/routes/tasks.tsx" },
      ],
      [
        { kind: "route.create", path: "/", component: PAGE },
        "create src/routes/index.tsx whose default export is the page",
        { file: "src/routes/index.tsx" },
      ],
      // (a) `cook/[id].tsx` exists, so `cook.tsx` would be its layout: the page at `/cook` is `cook/index.tsx`.
      [
        { kind: "route.create", path: "/cook", component: PAGE, list: "recipes" },
        'create src/routes/cook/index.tsx whose default export is the page, and its route export sets info: { list: "recipes" }',
        { file: "src/routes/cook/index.tsx" },
      ],
      // (b) A leaf parent: its file would become the folder's layout, so its page moves to `index`.
      [
        {
          kind: "route.create",
          path: "edit",
          component: PAGE,
          record: "recipes",
          parent: cookPage,
        },
        'create src/routes/cook/[id]/edit.tsx whose default export is the page, and its route export sets info: { record: "recipes" }, ' +
          "and move src/routes/cook/[id].tsx to src/routes/cook/[id]/index.tsx so /cook/:id keeps its page",
        {
          file: "src/routes/cook/[id]/edit.tsx",
          moveFrom: "src/routes/cook/[id].tsx",
          moveTo: "src/routes/cook/[id]/index.tsx",
        },
      ],
      // (c) A group layout parent: the child goes in the group's folder.
      [
        { kind: "route.create", path: "checkout", component: PAGE, parent: shop },
        "create src/routes/(shop)/checkout.tsx whose default export is the page",
        { file: "src/routes/(shop)/checkout.tsx" },
      ],
      [
        { kind: "route.layout", component: SHELL },
        "in the module that renders <Router />, render the layout as Router's render-prop child: " +
          "<Router>{(props) => <Shell>{props.children}</Shell>}</Router>",
        {},
      ],
      [
        { kind: "route.remove", component: cook },
        "remove src/routes/cook/[id].tsx",
        { file: "src/routes/cook/[id].tsx" },
      ],
      [
        { kind: "route.remove", component: PAGE },
        "remove the page file under src/routes whose default export renders Page",
        {},
      ],
      [
        { kind: "route.record", component: cook, record: "recipes" },
        'set info: { record: "recipes" } in the route export of src/routes/cook/[id].tsx',
        { file: "src/routes/cook/[id].tsx" },
      ],
      [
        { kind: "route.record", component: cook, key: "list" },
        "remove info.list from the route export of src/routes/cook/[id].tsx",
        { file: "src/routes/cook/[id].tsx" },
      ],
    ] as unknown as [NfOperationV1, string, Record<string, string>][]) {
      const outcome = applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: project,
        operations: [operation],
        routing,
      });
      expect(outcome, expected).toMatchObject({
        kind: "refused",
        diagnostic: {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            id: "fix-source-request",
            params: {
              reason: "operation-precondition",
              field: "kind",
              index: 0,
              expected,
              ...files,
            },
          },
        },
      });
      const params =
        outcome.kind === "refused"
          ? (outcome.diagnostic.repair.params as Record<string, unknown>)
          : {};
      expect(
        ["file", "moveFrom", "moveTo"].filter((key) => key in params),
        expected,
      ).toEqual(Object.keys(files));
    }
    // The named file serves the operation's path under the convention (`routePathFromFileV1`).
    for (const path of ["/", "/tasks", "/people/:id", "/a/:b?/c", "/files/*rest"]) {
      expect(routePathFromFileV1(routeFileOfPathV1(path)), path).toBe(path);
    }
    expect(routeFileOfPathV1("/*")).toBe("/[...rest]");
    // The configuration decides, not the manifest import: without it the batch reaches the table lookup.
    expect(
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: project,
        operations: [{ kind: "route.layout", component: SHELL }] as unknown as NfOperationV1[],
      }),
    ).not.toMatchObject({
      diagnostic: { repair: { params: { reason: "operation-precondition" } } },
    });
  });
});

describe("route tables read warm equal them read cold", () => {
  // Tables are kept by module root and router bindings. A cold read takes copies, fresh roots
  // nothing was kept for; a warm read follows reads of the same roots before the change.
  const cold = (files: readonly NormFile[]): NormFile[] =>
    files.map((file) => ({ ...file, nf: structuredClone(file.nf), imports: [...file.imports] }));
  const tableOf = (file: NormFile) => nfRouteTableV1({ root: file.nf, imports: file.imports });
  const linked = (rows: string) => {
    const table = routed(rows);
    return { ...table, source: `import { Page } from "./Page"; ${table.source}` };
  };
  const nested =
    '[{ path: "/", component: App }, { path: "/", component: Shell, children: [{ path: "page", component: Page }] }]';
  const TASKS = { kind: "component" as const, path: "src/Tasks.tsx", name: "Tasks" };
  const tasks = { path: TASKS.path, source: "export function Tasks() { return <p>Tasks</p>; }" };
  const readers = (files: readonly NormFile[]) => ({
    table: tableOf(files.find((file) => file.path === app.path)!),
    links: nfRouteLinkPathsV1(files),
    page: nfRouteOfComponentV1(files, PAGE),
    parents: nfRouteParentsV1(files),
  });

  test("an edit of the route module, and a route added and removed", () => {
    const sources = [navShell(), page, tasks, linked(nested)];
    const base = normalize(sources).files;
    const entry = base.find((file) => file.path === app.path)!;
    // Issued NF is frozen, and a read of the same root and bindings is kept.
    expect(Object.isFrozen(entry.nf)).toBe(true);
    expect(tableOf(entry)).toBe(tableOf(entry));
    const before = readers(base);
    expect(before).toEqual(readers(cold(base)));
    const edited = run(sources, [{ kind: "route.record", component: PAGE, record: "tasks" }]);
    const added = run(sources, [{ kind: "route.create", path: "/tasks", component: TASKS }]);
    const removed = run(sources, [{ kind: "route.remove", component: PAGE }]);
    for (const outcome of [edited, added, removed]) {
      if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
      expect(readers(outcome.files)).toEqual(readers(cold(outcome.files)));
      expect(readers(outcome.files)).not.toEqual(before);
    }
  });

  test("a change of the imported route component", () => {
    const sources = [shell, page, linked(nested)];
    const base = normalize(sources).files;
    expect(nfRouteParentsV1(base)).toHaveLength(1);
    // The route module keeps its root while its layout stops rendering children.
    const closed = normalize([
      { path: SHELL.path, source: "export function Shell() { return <div />; }" },
      page,
      linked(nested),
    ]).files.find((file) => file.path === SHELL.path)!;
    const files = base.map((file) => (file.path === SHELL.path ? closed : file));
    expect(readers(files)).toEqual(readers(cold(files)));
    expect(nfRouteParentsV1(files)).toEqual([]);
  });

  test("the same root under other router bindings", () => {
    const entry = normalize([shell, page, linked(nested)]).files.find(
      (file) => file.path === app.path,
    )!;
    const read = tableOf(entry);
    expect(read?.rows).toHaveLength(3);
    // As a manifest re-derived for another module's exports: the binding renamed or gone.
    const rebound = entry.imports.map((binding) =>
      binding.imported === "createRouter" ? { ...binding, local: "other" } : binding,
    );
    const unbound = entry.imports.filter((binding) => binding.imported !== "createRouter");
    for (const imports of [rebound, unbound]) {
      expect(nfRouteTableV1({ root: entry.nf, imports })).toBeUndefined();
      expect(nfRouteTableV1({ root: structuredClone(entry.nf), imports })).toBeUndefined();
    }
    expect(tableOf(entry)).toEqual(read);
  });

  test("a change of the routing configuration", () => {
    const routing = { directory: "src/routes", pages: "files" as const };
    const files = normalize([
      shell,
      page,
      linked(nested),
      { path: "src/routes/index.tsx", source: "export default function Home() { return <p />; }" },
    ]).files;
    for (const config of [undefined, routing, undefined]) {
      expect(nfRouteLinkPathsV1(files, config)).toEqual(nfRouteLinkPathsV1(cold(files), config));
      expect(nfRouteParamPathsV1(files, config)).toEqual(nfRouteParamPathsV1(cold(files), config));
    }
    expect(nfRouteLinkPathsV1(files)).toEqual(["/", "/page"]);
    expect(nfRouteLinkPathsV1(files, routing)).toEqual(["/"]);
  });
});

import { expect, test } from "vitest";
import { authoredSiteRoster, type AuthoredSiteRef, type AuthoredSiteRoster } from "@karst/atlas";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { applyNfOperationsV1, type NfRouteRefV1 } from "@karst/nf-transform/nf-operations";
import { PlacementRefusal, templatePlacement } from "../src/program-source-target.js";
import { targetSourceFactsV1 } from "@karst/authoring-surface/source-candidates";
import { FILE_ROUTE_SOURCES, fileRoutePagesOf } from "./file-route-project-fixture.js";
import { fixtureSnapshotV1 } from "./helpers/source-target-snapshot.js";

const FILE_PAGES = { directory: "src/routes", pages: "files" } as const;
/** The route facts of `sources`, as source candidates and the projection read them. */
const routeFacts = async (
  sources: Parameters<typeof fixtureSnapshotV1>[0],
  options?: Parameters<typeof fixtureSnapshotV1>[1],
) => targetSourceFactsV1(await fixtureSnapshotV1(sources, options))!;

/** The refusal `place` throws. */
function refusal(place: () => unknown): PlacementRefusal {
  try {
    place();
  } catch (error) {
    if (error instanceof PlacementRefusal) return error;
    throw error;
  }
  throw new Error("the placement did not refuse");
}

test("a nested page placement lowers only an unchanged authenticated route occurrence", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source:
        'import { createRouter } from "@solidjs/router"; export function Layout(){return <main/>;} export const Router=createRouter({routes:[{path:"/admin",component:Layout},{path:"/account",component:Layout}]});',
    },
  ];
  const snapshot = await fixtureSnapshotV1(files);
  const parent = targetSourceFactsV1(snapshot)!.routes[1]!.address;
  expect(
    templatePlacement({ kind: "route", path: "src/Page.tsx", parent }, snapshot),
  ).toMatchObject({
    kind: "route",
    parent: { kind: "route", path: parent.path, fullPath: "/account", occurrence: [1] },
  });
  expect(
    refusal(() =>
      templatePlacement(
        { kind: "route", path: "src/Page.tsx", parent: { ...parent, occurrence: [0] } },
        snapshot,
      ),
    ),
  ).toMatchObject({
    diagnostic: {
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      repair: { params: { reason: "target" } },
    },
  });
  expect(
    refusal(() =>
      templatePlacement(
        {
          kind: "route",
          path: "src/Page.tsx",
          parent: { ...parent, sourceHash: `b3:${"a".repeat(32)}` },
        },
        snapshot,
      ),
    ),
  ).toMatchObject({ diagnostic: { code: "KST_SOURCE_TARGET_STALE" } });
  expect(
    refusal(() =>
      templatePlacement(
        { kind: "route", path: "src/Page.tsx", parent },
        snapshot,
        new Map([[parent.path, files[0]!.source.replace("/account", "/changed")]]),
      ),
    ),
  ).toMatchObject({ diagnostic: { code: "KST_PLACEMENT_ADDRESS_IN_CHANGED_DRAFT" } });
});

test("a parent row in a table route operations do not read passes placement; route.create refuses it coded", async () => {
  const head =
    'import { createRouter } from "@solidjs/router"; export function Layout(){return <main/>;} ';
  const page = { path: "src/Page.tsx", source: "export function Page(){return <p/>;}" };
  for (const [table, code] of [
    // The facts follow a `routes` const; route operations read only a literal `routes` array.
    [
      'const routes=[{path:"/admin",component:Layout}]; export const Router=createRouter({routes});',
      "KST_SOURCE_OPERATION_INAPPLICABLE",
    ],
    // A `let` Router holds no table route operations read.
    [
      'export let Router=createRouter({routes:[{path:"/admin",component:Layout}]});',
      "KST_ROUTER_TABLE_MISSING",
    ],
  ] as const) {
    const snapshot = await fixtureSnapshotV1([{ path: "src/app.tsx", source: head + table }, page]);
    const parent = targetSourceFactsV1(snapshot)!.routes[0]!.address;
    const placed = templatePlacement({ kind: "route", path: page.path, parent }, snapshot);
    expect(placed).toMatchObject({
      kind: "route",
      parent: { kind: "route", path: "src/app.tsx", fullPath: "/admin", occurrence: [0] },
    });
    const outcome = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: snapshot.norm.files,
      entryPath: "src/app.tsx",
      operations: [
        {
          kind: "route.create",
          path: "kid",
          component: { kind: "component", path: page.path, name: "Page" },
          parent: (placed as { readonly parent: NfRouteRefV1 }).parent,
        },
      ],
    });
    expect(outcome, table).toMatchObject({ kind: "refused", diagnostic: { code } });
  }
});

test("a file-pages project's route placement takes a page file's route address as its parent", async () => {
  const snapshot = await fixtureSnapshotV1(FILE_ROUTE_SOURCES, {
    routing: FILE_PAGES,
    filePages: await fileRoutePagesOf(FILE_ROUTE_SOURCES),
  });
  // The address as source candidates and the projection list it.
  const parent = targetSourceFactsV1(snapshot)!.routes.find(
    (route) => route.address.fullPath === "/people",
  )!.address;
  expect(
    templatePlacement({ kind: "route", path: "src/Page.tsx", parent }, snapshot),
  ).toMatchObject({
    kind: "route",
    parent: { kind: "route", path: "src/routes/people.tsx", fullPath: "/people", occurrence: [0] },
  });
});

test("a placement address resolves at the snapshot's roster to its row's NF node; another roster's refuses KST_SOURCE_TARGET_STALE", async () => {
  const files = [
    {
      path: "src/app.tsx",
      source: "export function Main() {\n  return <main><p>Same</p><p>Same</p></main>;\n}\n",
    },
  ];
  const snapshot = await fixtureSnapshotV1(files);
  const roster = snapshot.roster as AuthoredSiteRoster;
  const elements = roster.rows.filter((row) => row.kind === "element");
  const [main, first, second] = elements;
  const component = roster.rows.find((row) => row.kind === "declaration")!;
  const address = (row: { readonly ref: AuthoredSiteRef }) => ({
    rosterId: roster.rosterId,
    ref: row.ref,
  });
  const node = (row: (typeof roster.rows)[number]) => ({
    kind: "node",
    path: "src/app.tsx",
    id: row.contentId,
    occurrence: row.occurrencePath.map((step) => step.index),
  });
  // The second of two identical paragraphs: same content id, told apart by its occurrence.
  expect(first!.contentId).toBe(second!.contentId);
  expect(
    templatePlacement(
      {
        kind: "jsx",
        parent: address(main!),
        placement: { kind: "after", sibling: address(second!) },
      },
      snapshot,
    ),
  ).toEqual({
    kind: "jsx",
    path: "src/app.tsx",
    parent: node(main!),
    placement: { kind: "after", sibling: node(second!) },
  });
  expect(
    templatePlacement(
      {
        kind: "existing-module",
        module: { kind: "module", path: "src/app.tsx" },
        placement: { kind: "before", target: address(component) },
      },
      snapshot,
    ),
  ).toEqual({
    kind: "declaration",
    path: "src/app.tsx",
    placement: { kind: "before", target: node(component) },
    export: "none",
  });
  expect(
    refusal(() =>
      templatePlacement(
        { kind: "jsx", parent: address(component), placement: { kind: "first" } },
        snapshot,
      ),
    ).diagnostic,
  ).toMatchObject({
    code: "KST_SOURCE_OPERATION_INAPPLICABLE",
    repair: { params: { reason: "target" } },
  });
  const other = authoredSiteRoster({
    revision: 1,
    head: { ...roster.head, seq: roster.head.seq + 1 },
    rows: roster.rows,
  });
  expect(other.rosterId).not.toBe(roster.rosterId);
  expect(
    refusal(() =>
      templatePlacement(
        {
          kind: "jsx",
          parent: { rosterId: other.rosterId, ref: main!.ref },
          placement: { kind: "last" },
        },
        snapshot,
      ),
    ).diagnostic,
  ).toMatchObject({
    code: "KST_SOURCE_TARGET_STALE",
    repair: {
      id: "reread-source-basis",
      params: { reason: "unknown-roster", path: "src/app.tsx" },
    },
  });
});

test("a route table read through an import alias addresses full paths, distinguishing routes with one component", async () => {
  const facts = await routeFacts({
    "src/App.tsx":
      'import { createRouter as routerFor } from "@solidjs/router"; export function Layout(){return <main/>;} export const Router=routerFor({routes:[{path:"/admin",component:Layout},{path:"/account",component:Layout,children:[{path:"tasks",component:Layout}]}]});',
  });
  expect(facts.routes.map((route) => route.address.fullPath)).toEqual([
    "/admin",
    "/account",
    "/account/tasks",
  ]);
  expect(facts.routes[0]!.address).not.toEqual(facts.routes[1]!.address);
  expect(facts.routes[1]!.source).toContain('path:"/account"');
  expect(facts.routes[1]!.source).not.toContain('path:"/admin"');
});

test("file pages read their routes from the bound page structure, never a defineRoutes lookalike", async () => {
  const files = {
    "src/router.ts":
      'import { defineRoutes } from "@solidjs/router"; export const routes = defineRoutes([{ path: "/ignored" }]);',
    "src/routes/users.tsx":
      "export default function Users(props: { children?: unknown }) { return <main>{props.children}</main>; }",
    "src/routes/users/[id].tsx":
      'export const route = { info: { record: "users" } };\nexport default function User() { return <p>user</p>; }',
  };
  const row = (
    routeId: string,
    parentId: string | null,
    role: "outlet" | "page" | "layout",
    file: string,
    path: string,
    fullPath: string,
    config = false,
  ) => ({ routeId, parentId, role, file, path, fullPath, config });
  const facts = await routeFacts(files, {
    filePages: {
      revision: 1,
      rootId: "route-root:b3:r",
      directory: "src/routes",
      pages: "files",
      structureVersion: "frs1_b3:s",
      routes: [
        row("o", null, "outlet", "virtual:file-routes", "/", "/"),
        row("u", "o", "layout", "src/routes/users.tsx", "/users", "/users"),
        row("i", "u", "page", "src/routes/users/[id].tsx", "/:id", "/users/:id", true),
      ],
    },
  });
  expect(facts.routeGaps).toEqual([]);
  expect(
    facts.routes.map((route) => [
      route.address.path,
      route.address.fullPath,
      route.routePath,
      route.componentName,
    ]),
  ).toEqual([
    ["src/routes/users.tsx", "/users", "/users", "Users"],
    ["src/routes/users/[id].tsx", "/users/:id", "/:id", "User"],
  ]);
  expect(facts.routes[1]!.source).toBe("export default function User() { return <p>user</p>; }");
});

test("a module's second createRouter table is a gap, never rows that share the first table's addresses", async () => {
  const facts = await routeFacts({
    "src/App.tsx":
      'import { createRouter } from "@solidjs/router"; export function P(){return <main/>;} export const Router=createRouter({routes:[{path:"/a",component:P}]}); export const More=createRouter({routes:[{path:"/b",component:P}]});',
  });
  expect(facts.routes.map((row) => row.address.fullPath)).toEqual(["/a"]);
  expect(facts.routeGaps).toMatchObject([{ reason: "table", table: "src/App.tsx", parent: null }]);
});

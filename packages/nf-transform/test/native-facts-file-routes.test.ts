/**
 * File-route discovery: the filename convention, route roles from NF
 * exports, router-root ownership and the coded inventory refusals.
 */
import type { RoutingConfigurationV1 } from "@karst/nf-core";
import { routePathFromFile } from "filesystem-routing";
import {
  buildRouteTree as upstreamBuildRouteTree,
  stripRouteGroups as upstreamStripRouteGroups,
} from "filesystem-routing/tree";
import { describe, expect, test } from "vitest";

import {
  buildRouteTree,
  fileRouteHttpEntryIdV1,
  fileRouteHttpPageConflictsV1,
  fileRouteHttpPublicAssetConflictsV1,
  fileRouteInventoryV1,
  fileRouteModuleFactsV1,
  routePathFromFileV1,
  sameFileRouteModuleFactsV1,
  stripRouteGroups,
  type FileRouteInventoryV1,
  type FileRouteModuleFactsV1,
} from "../src/native-facts-file-routes";
import { normalizeProjectModules } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const FILES: RoutingConfigurationV1 = Object.freeze({ directory: "src/routes", pages: "files" });
const EXPLICIT: RoutingConfigurationV1 = Object.freeze({
  directory: "src/routes",
  pages: "explicit",
});
const ROOT = [
  'import { createRouter } from "@solidjs/router";',
  'import { fileRoutes } from "@solidjs/router/fs";',
  'import { pageRoutes } from "virtual:file-routes";',
  "export const Router = createRouter({ routes: fileRoutes(pageRoutes) });",
].join("\n");
const page = (text = "Page") => `export default function Page() { return <h1>${text}</h1>; }`;
/** A layout: it renders the page of its folder that matches. */
const layout = (text = "Layout") =>
  `export default function Layout(props: { children?: unknown }) { return <main><h1>${text}</h1>{props.children}</main>; }`;
const handler = (method = "GET") => `export function ${method}() { return "ok"; }`;

const reserved = (path: string, scope: "page" | "http"): string | undefined =>
  path === "/health"
    ? "health"
    : path === "/m" || path.startsWith("/m/")
      ? "client-modules"
      : path === "/" && scope === "http"
        ? "document"
        : undefined;

async function moduleFacts(
  routing: RoutingConfigurationV1,
  files: Readonly<Record<string, string>>,
): Promise<readonly FileRouteModuleFactsV1[]> {
  const normalized = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
  );
  const modules = new Map(normalized.files.map((file) => [file.path, file.nf]));
  const project = { moduleAt: (path: string) => modules.get(path) as never };
  return normalized.files.flatMap((file) => {
    const facts = fileRouteModuleFactsV1(project, routing, file.path, file.nf);
    return facts === undefined ? [] : [facts];
  });
}

async function inventory(
  routing: RoutingConfigurationV1,
  files: Readonly<Record<string, string>>,
): Promise<FileRouteInventoryV1> {
  return fileRouteInventoryV1({
    routing,
    modules: await moduleFacts(routing, files),
    reservedHostPath: reserved,
  });
}

const refusals = (value: FileRouteInventoryV1) =>
  value.diagnostics.map((row) => ({
    code: row.code,
    repair: row.repair.id,
    params: row.repair.params,
  }));

describe("filename convention", () => {
  test("maps index, parameters, optionals, catch-alls and groups like filesystem-routing 0.5.0", () => {
    expect(routePathFromFileV1("/index")).toBe("/");
    expect(routePathFromFileV1("/users")).toBe("/users");
    expect(routePathFromFileV1("/users/index")).toBe("/users/");
    expect(routePathFromFileV1("/users/[id]")).toBe("/users/:id");
    expect(routePathFromFileV1("/docs/[[page]]")).toBe("/docs/:page?");
    expect(routePathFromFileV1("/[...rest]")).toBe("/*rest");
    expect(routePathFromFileV1("/(admin)/settings")).toBe("/(admin)/settings");
    expect(routePathFromFileV1("/reindex")).toBe("/reindex");
    expect(routePathFromFileV1("/docs/(0)index")).toBe("/docs/(0)");
  });

  test("agrees with the installed filesystem-routing routePathFromFile on every admitted segment form", () => {
    const segments = [
      "index",
      "users",
      "reindex",
      "[id]",
      "[[page]]",
      "[...rest]",
      "(admin)",
      "(0)index",
      "api",
    ];
    const files = segments.flatMap((first) => [
      `/${first}`,
      ...segments.flatMap((second) => [
        `/${first}/${second}`,
        ...segments.map((third) => `/${first}/${second}/${third}`),
      ]),
    ]);
    expect(files.filter((file) => routePathFromFileV1(file) !== routePathFromFile(file))).toEqual(
      [],
    );
  });

  test("nests and strips groups like the installed filesystem-routing/tree", () => {
    const paths = [
      "/",
      "/users",
      "/users/",
      "/users/:id",
      "/users/:id/edit",
      "/(admin)",
      "/(admin)/settings",
      "/(admin)/settings/",
      "/docs/:page?",
      "/*rest",
      "/api/users",
      "/Zeta",
      "/alpha",
      "/beta/(g)/x",
    ];
    const shape = (
      entries: readonly { readonly id: string; readonly children?: readonly unknown[] }[],
    ): unknown => entries.map((entry) => [entry.id, shape((entry.children ?? []) as never)]);
    expect(shape(buildRouteTree(paths.map((path) => ({ path }))))).toEqual(
      shape(upstreamBuildRouteTree(paths.map((path) => ({ path, page: true })) as never)),
    );
    for (const path of paths) expect(stripRouteGroups(path)).toBe(upstreamStripRouteGroups(path));
  });
});

describe("route roles", () => {
  test("come from value exports; re-exports count, type exports and lowercase names do not", async () => {
    const rows = await moduleFacts(EXPLICIT, {
      "src/handlers.ts": handler("POST"),
      "src/routes/api/users.ts": [
        'export { POST } from "../../handlers";',
        handler("GET"),
        "export type PUT = string;",
        "export function get() { return 1; }",
      ].join("\n"),
      "src/routes/api/helper.ts": "export const limit = 10;",
      "src/lib/other.ts": handler("GET"),
    });
    expect(rows).toEqual([
      {
        path: "src/routes/api/helper.ts",
        roles: { page: false, config: false, methods: [] },
        handlers: [],
        roots: 0,
        strayManifestUses: 0,
        routeDeclarations: 0,
        routerTables: 0,
      },
      {
        path: "src/routes/api/users.ts",
        roles: { page: false, config: false, methods: ["GET", "POST"] },
        // A re-exported handler names the function in its declaring module.
        handlers: [
          {
            method: "GET",
            declaration: { modulePath: "src/routes/api/users.ts", localName: "GET" },
          },
          { method: "POST", declaration: { modulePath: "src/handlers.ts", localName: "POST" } },
        ],
        roots: 0,
        strayManifestUses: 0,
        routeDeclarations: 0,
        routerTables: 0,
      },
    ]);
  });

  test("a body edit keeps equal facts and structure; an export-shape change does not", async () => {
    const before = await inventory(FILES, {
      "src/router.ts": ROOT,
      "src/routes/index.tsx": page("A"),
    });
    const edited = await inventory(FILES, {
      "src/router.ts": ROOT,
      "src/routes/index.tsx": page("B"),
    });
    const [beforeFacts, editedFacts] = await Promise.all([
      moduleFacts(FILES, { "src/routes/index.tsx": page("A") }),
      moduleFacts(FILES, { "src/routes/index.tsx": page("B") }),
    ]);
    expect(sameFileRouteModuleFactsV1(beforeFacts[0], editedFacts[0])).toBe(true);
    expect(edited.structureVersion).toBe(before.structureVersion);
    const shaped = await inventory(FILES, {
      "src/router.ts": ROOT,
      "src/routes/index.tsx": `${page("A")}\nexport const route = {};`,
    });
    expect(shaped.structureVersion).not.toBe(before.structureVersion);
    const sibling = await inventory(FILES, {
      "src/router.ts": ROOT,
      "src/routes/index.tsx": page("A"),
      "src/routes/about.tsx": page(),
    });
    expect(sibling.structureVersion).not.toBe(before.structureVersion);
    expect(sibling.entries.map((entry) => [entry.relPath, entry.routePath])).toEqual([
      ["about", "/about"],
      ["index", "/"],
    ]);
  });
});

describe("explicit pages", () => {
  test("admit HTTP entries, and no page exports, OPTIONS-only files or the manifest", async () => {
    expect(
      refusals(await inventory(EXPLICIT, { "src/routes/api/users/[id].ts": handler() })),
    ).toEqual([]);
    expect(
      refusals(
        await inventory(EXPLICIT, {
          "src/routes/about.tsx": `${page()}\nexport const route = {};`,
          "src/routes/api/cors.ts": handler("OPTIONS"),
          "src/router.ts": ROOT,
        }),
      ),
    ).toEqual([
      {
        code: "KST_ROUTER_ROOT_CONFLICT",
        repair: "route-root-conflict",
        params: { reason: "manifest-without-file-pages", files: ["src/router.ts"] },
      },
      {
        code: "KST_ROUTE_EXPORTS_INVALID",
        repair: "route-export-invalid",
        params: {
          file: "src/routes/about.tsx",
          reason: "page-export-under-explicit",
          exports: ["default", "route"],
        },
      },
      {
        code: "KST_ROUTE_EXPORTS_INVALID",
        repair: "route-export-invalid",
        params: { file: "src/routes/api/cors.ts", reason: "options-only", exports: ["OPTIONS"] },
      },
    ]);
    // Ordinary modules under the directory with neither role are legal and are not routes.
    const helpers = await inventory(EXPLICIT, { "src/routes/util.ts": "export const x = 1;" });
    expect(helpers.entries).toEqual([]);
    expect(helpers.diagnostics).toEqual([]);
  });
});

describe("file pages", () => {
  test("require exactly one router root and no competing defineRoutes owner", async () => {
    expect(refusals(await inventory(FILES, { "src/routes/index.tsx": page() }))).toEqual([
      {
        code: "KST_ROUTER_ROOT_MISSING",
        repair: "route-root-missing",
        params: { directory: "src/routes" },
      },
    ]);
    // An API-only inventory has no page tree, so it needs no router root.
    const api = await inventory(FILES, { "src/routes/api/health.ts": handler() });
    expect(refusals(api)).toEqual([]);
    expect(api).toMatchObject({
      roots: [],
      pages: [],
      entries: [{ file: "src/routes/api/health.ts" }],
    });
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/other.ts": ROOT,
          "src/routes/index.tsx": page(),
        }),
      ),
    ).toEqual([
      {
        code: "KST_ROUTER_ROOT_CONFLICT",
        repair: "route-root-conflict",
        params: { reason: "duplicate-root", files: ["src/other.ts", "src/router.ts"] },
      },
    ]);
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/routes.tsx":
            'import { defineRoutes } from "@solidjs/router";\nexport const routes = defineRoutes([]);',
          "src/routes/index.tsx": page(),
        }),
      ),
    ).toEqual([
      {
        code: "KST_ROUTER_ROOT_CONFLICT",
        repair: "route-root-conflict",
        params: {
          reason: "declared-routes",
          files: ["src/router.ts", "src/routes.tsx"],
          directory: "src/routes",
        },
      },
    ]);
    // A `createRouter` table beside file pages is a second Router.
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/app.tsx":
            'import { createRouter } from "@solidjs/router";\nfunction Home() { return <h1>Home</h1>; }\n' +
            'const Table = createRouter({ routes: [{ path: "/", component: Home }] });\n' +
            "export default function App() { return <Table />; }",
          "src/routes/index.tsx": page(),
        }),
      ),
    ).toEqual([
      {
        code: "KST_ROUTER_ROOT_CONFLICT",
        repair: "route-root-conflict",
        params: {
          reason: "router-table",
          files: ["src/app.tsx", "src/router.ts"],
          directory: "src/routes",
        },
      },
    ]);
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": `${ROOT}\nexport const all = pageRoutes;`,
          "src/manifest.ts":
            'import { pageRoutes } from "virtual:file-routes";\nexport const m = pageRoutes;',
          "src/routes/index.tsx": page(),
        }),
      ),
    ).toEqual([
      {
        code: "KST_ROUTER_ROOT_CONFLICT",
        repair: "route-root-conflict",
        params: { reason: "misplaced-manifest", files: ["src/manifest.ts"] },
      },
      {
        code: "KST_ROUTER_ROOT_CONFLICT",
        repair: "route-root-conflict",
        params: { reason: "misplaced-manifest", files: ["src/router.ts"] },
      },
    ]);
  });

  test("admit pages, HTTP files and mixed files; GET/HEAD at another file's page path refuses", async () => {
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/routes/index.tsx": page(),
          "src/routes/users.tsx": layout(),
          "src/routes/users/index.tsx": page(),
          "src/routes/users/[id].tsx": page(),
          "src/routes/(admin).tsx": layout(),
          "src/routes/(admin)/settings.tsx": page(),
          "src/routes/[...rest].tsx": page(),
        }),
      ),
    ).toEqual([]);
    // A GET beside a page in the same file is legal; a catch-all page path never conflicts.
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/routes/index.tsx": page(),
          "src/routes/users.tsx": `${page()}\n${handler("POST")}\n${handler("GET")}`,
          "src/routes/[...rest].tsx": page(),
          "src/routes/api/[...rest].ts": handler("HEAD"),
          "src/routes/api/users.ts": handler("POST"),
        }),
      ),
    ).toEqual([]);
    // A GET in a layout or in its index child owns a page at that path: both fall through, as upstream.
    for (const [parent, index] of [
      [layout(), `${page()}\n${handler("GET")}`],
      [`${layout()}\n${handler("GET")}`, page()],
    ]) {
      expect(
        refusals(
          await inventory(FILES, {
            "src/router.ts": ROOT,
            "src/routes/blog.tsx": parent!,
            "src/routes/blog/index.tsx": index!,
          }),
        ),
      ).toEqual([]);
    }
    // Parameter names do not separate a handler file from another file's page.
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/routes/users/[id].tsx": page(),
          "src/routes/(api)/users/[uid].ts": handler("GET"),
        }),
      ),
    ).toEqual([
      {
        code: "KST_ROUTE_PATH_CONFLICT",
        repair: "route-pattern-conflict",
        params: {
          kind: "http-page",
          pattern: "/users/:",
          files: ["src/routes/(api)/users/[uid].ts", "src/routes/users/[id].tsx"],
          methods: ["GET"],
        },
      },
    ]);
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/routes/index.tsx": page(),
          "src/routes/about.tsx": page(),
          "src/routes/(api)/about.ts": handler("GET"),
          "src/routes/docs/[[slug]].tsx": page(),
          "src/routes/(api)/docs.ts": handler("HEAD"),
        }),
      ),
    ).toEqual([
      {
        code: "KST_ROUTE_PATH_CONFLICT",
        repair: "route-pattern-conflict",
        params: {
          kind: "http-page",
          pattern: "/about",
          files: ["src/routes/(api)/about.ts", "src/routes/about.tsx"],
          methods: ["GET"],
        },
      },
      {
        code: "KST_ROUTE_PATH_CONFLICT",
        repair: "route-pattern-conflict",
        params: {
          kind: "http-page",
          pattern: "/docs",
          files: ["src/routes/(api)/docs.ts", "src/routes/docs/[[slug]].tsx"],
          methods: ["HEAD"],
        },
      },
    ]);
  });

  test("refuses leaf pages and HTTP files that match the same path", async () => {
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/routes/users/[id].tsx": page(),
          "src/routes/(admin)/users/[slug].tsx": page(),
          "src/routes/(read)/api/users.ts": handler("GET"),
          "src/routes/(write)/api/users.ts": handler("POST"),
        }),
      ),
    ).toEqual([
      {
        code: "KST_ROUTE_PATH_CONFLICT",
        repair: "route-pattern-conflict",
        params: {
          kind: "page",
          pattern: "/users/:",
          files: ["src/routes/(admin)/users/[slug].tsx", "src/routes/users/[id].tsx"],
        },
      },
      {
        code: "KST_ROUTE_PATH_CONFLICT",
        repair: "route-pattern-conflict",
        params: {
          kind: "http",
          pattern: "/api/users",
          files: ["src/routes/(read)/api/users.ts", "src/routes/(write)/api/users.ts"],
        },
      },
    ]);
  });

  test("refuses reserved host paths, optional HTTP parameters, route config without a page and witness drift", async () => {
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/routes/health.tsx": page(),
          "src/routes/m/[id].ts": handler(),
          "src/routes/api/index.ts": handler(),
          "src/routes/index.ts": handler(),
          "src/routes/api/docs/[[page]].ts": handler(),
          "src/routes/config.ts": `${handler()}\nexport const route = {};`,
          "src/routes/users/[id].tsx": [
            'import { defineFileRoute } from "@solidjs/router/fs";',
            'export const route = defineFileRoute("/users/:userId", {});',
            page(),
          ].join("\n"),
        }),
      ),
    ).toEqual([
      {
        code: "KST_ROUTE_EXPORTS_INVALID",
        repair: "route-export-invalid",
        params: { file: "src/routes/config.ts", reason: "config-without-page", exports: ["route"] },
      },
      {
        code: "KST_HTTP_ROUTE_PATTERN_UNSUPPORTED",
        repair: "http-pattern-unsupported",
        params: {
          file: "src/routes/api/docs/[[page]].ts",
          pattern: "/api/docs/:page?",
          reason: "optional-parameter",
        },
      },
      {
        code: "KST_ROUTE_RESERVED_HOST_PATH",
        repair: "route-host-path-conflict",
        params: {
          file: "src/routes/health.tsx",
          path: "/health",
          reserved: "health",
          kind: "page",
        },
      },
      {
        code: "KST_ROUTE_RESERVED_HOST_PATH",
        repair: "route-host-path-conflict",
        params: { file: "src/routes/index.ts", path: "/", reserved: "document", kind: "http" },
      },
      {
        code: "KST_ROUTE_RESERVED_HOST_PATH",
        repair: "route-host-path-conflict",
        params: {
          file: "src/routes/m/[id].ts",
          path: "/m/:id",
          reserved: "client-modules",
          kind: "http",
        },
      },
      {
        code: "KST_ROUTE_CONFIGURATION_INVALID",
        repair: "route-config-invalid",
        params: {
          file: "src/routes/users/[id].tsx",
          reason: "path-witness",
          expected: "/users/:id",
          actual: "/users/:userId",
        },
      },
    ]);
    // A matching witness, and a page at `/`, are legal.
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/routes/index.tsx": page(),
          "src/routes/users/[id].tsx": [
            'import { defineFileRoute } from "@solidjs/router/fs";',
            'export const route = defineFileRoute("/users/:id", {});',
            page(),
          ].join("\n"),
        }),
      ).map((row) => row.code),
    ).toEqual([]);
  });
});

describe("layouts", () => {
  test("a layout whose component has no children prop refuses, naming the move to index", async () => {
    // `[id].tsx` was a page; saving a page inside `[id]/` makes it that folder's layout, and its
    // component cannot render the page that matches.
    const files = {
      "src/router.ts": ROOT,
      "src/routes/workshops/[id].tsx": page("Workshop"),
      "src/routes/workshops/[id]/attendees.tsx": page("Attendees"),
    };
    const hidden = await inventory(FILES, files);
    expect(hidden.diagnostics.map((row) => row.message)).toEqual([
      "KST_ROUTE_LAYOUT_HIDES_PAGES: src/routes/workshops/[id].tsx is the layout of src/routes/workshops/[id]/attendees.tsx but renders no props.children, so those pages never show; move it to src/routes/workshops/[id]/index.tsx to keep it a page, or render {props.children} in it",
    ]);
    expect(refusals(hidden)).toEqual([
      {
        code: "KST_ROUTE_LAYOUT_HIDES_PAGES",
        repair: "route-layout-children",
        params: {
          file: "src/routes/workshops/[id].tsx",
          pages: ["src/routes/workshops/[id]/attendees.tsx"],
          suggestedFile: "src/routes/workshops/[id]/index.tsx",
        },
      },
    ]);
    expect(hidden.diagnostics[0]!.file).toBe("src/routes/workshops/[id].tsx");
    // Moved to index, the page is the folder's index child and nothing refuses.
    expect(
      refusals(
        await inventory(FILES, {
          "src/router.ts": ROOT,
          "src/routes/workshops/[id]/index.tsx": page("Workshop"),
          "src/routes/workshops/[id]/attendees.tsx": page("Attendees"),
        }),
      ),
    ).toEqual([]);
    // Destructured props without `children`, and an arrow component: the same. With an index
    // child present the refusal names no move.
    const destructured = await inventory(FILES, {
      "src/router.ts": ROOT,
      "src/routes/(shop).tsx":
        "const Shop = ({ title }: { title?: string }) => <h1>{title}</h1>;\nexport default Shop;",
      "src/routes/(shop)/index.tsx": page(),
      "src/routes/(shop)/cart.tsx": page(),
    });
    expect(refusals(destructured)).toEqual([
      {
        code: "KST_ROUTE_LAYOUT_HIDES_PAGES",
        repair: "route-layout-children",
        params: {
          file: "src/routes/(shop).tsx",
          pages: ["src/routes/(shop)/cart.tsx", "src/routes/(shop)/index.tsx"],
        },
      },
    ]);
    expect(destructured.diagnostics[0]!.message).toBe(
      "KST_ROUTE_LAYOUT_HIDES_PAGES: src/routes/(shop).tsx is the layout of src/routes/(shop)/cart.tsx, src/routes/(shop)/index.tsx but renders no props.children, so those pages never show; render {props.children} in it",
    );
    // No move is named where it would not keep a page: a `(group)` file is meant as a layout
    // (`(shop)/index.tsx` would serve `/`, the root index's path), and another page may already
    // serve the layout's path.
    const layoutMoves = async (files: Readonly<Record<string, string>>) =>
      refusals(await inventory(FILES, { "src/router.ts": ROOT, ...files }))
        .filter((row) => row.code === "KST_ROUTE_LAYOUT_HIDES_PAGES")
        .map((row) => row.params.suggestedFile);
    expect(
      await layoutMoves({
        "src/routes/index.tsx": page(),
        "src/routes/(shop).tsx": page(),
        "src/routes/(shop)/a.tsx": page(),
      }),
    ).toEqual([undefined]);
    expect(
      await layoutMoves({
        "src/routes/workshops/[id].tsx": page(),
        "src/routes/workshops/[id]/attendees.tsx": page(),
        "src/routes/(admin)/workshops/[slug].tsx": page(),
      }),
    ).toEqual([undefined]);
    expect(
      await layoutMoves({
        "src/routes/workshops/[id].tsx": page(),
        "src/routes/workshops/[id]/index.tsx": page(),
        "src/routes/workshops/[id]/attendees.tsx": page(),
      }),
    ).toEqual([undefined]);
    // A component that takes `children`, or props Karst does not follow, is not refused.
    for (const source of [
      layout(),
      "export default function L({ children }: { children?: unknown }) { return <main>{children}</main>; }",
      "export default function L(props: { title?: string }) { return <h1>{props.title}</h1>; }",
    ]) {
      expect(
        refusals(
          await inventory(FILES, {
            "src/router.ts": ROOT,
            "src/routes/workshops/[id].tsx": source,
            "src/routes/workshops/[id]/attendees.tsx": page(),
          }),
        ),
      ).toEqual([]);
    }
    // A leaf page with no children prop is a page; the fact changes the module's facts.
    expect(
      refusals(
        await inventory(FILES, { "src/router.ts": ROOT, "src/routes/workshops/[id].tsx": page() }),
      ),
    ).toEqual([]);
    const [childless, rendering] = await Promise.all([
      moduleFacts(FILES, { "src/routes/a.tsx": page() }),
      moduleFacts(FILES, { "src/routes/a.tsx": layout() }),
    ]);
    expect(sameFileRouteModuleFactsV1(childless[0], rendering[0])).toBe(false);
  });
});

describe("HTTP entries", () => {
  const rows = (value: FileRouteInventoryV1) =>
    value.http.entries.map((row) => [
      row.method,
      row.path,
      row.file,
      row.export,
      row.declaration.modulePath,
      row.declaration.localName,
    ]);
  const ids = (value: FileRouteInventoryV1, scope = "project-scope") =>
    value.http.entries.map((row) =>
      fileRouteHttpEntryIdV1(scope, value.routing.directory, row.relPath, row.method),
    );

  test("the method table is built with the inventory; ids are stable per file and method and a body edit keeps the structure", async () => {
    const base = { "src/routes/api/users/[id].ts": `${handler("GET")}\n${handler("POST")}` };
    const before = await inventory(EXPLICIT, base);
    expect(rows(before)).toEqual([
      [
        "GET",
        "/api/users/:id",
        "src/routes/api/users/[id].ts",
        "GET",
        "src/routes/api/users/[id].ts",
        "GET",
      ],
      [
        "POST",
        "/api/users/:id",
        "src/routes/api/users/[id].ts",
        "POST",
        "src/routes/api/users/[id].ts",
        "POST",
      ],
    ]);
    // A sibling file adds rows and keeps every existing id.
    const sibling = await inventory(EXPLICIT, {
      ...base,
      "src/routes/(admin)/api/audit.ts": handler("DELETE"),
    });
    const siblingIds = ids(sibling);
    expect(
      sibling.http.entries.flatMap((row, at) =>
        row.file === "src/routes/(admin)/api/audit.ts" ? [] : [siblingIds[at]],
      ),
    ).toEqual(ids(before));
    expect(sibling.http.entries.find((row) => row.method === "DELETE")?.path).toBe("/api/audit");
    expect(sibling.http.structureVersion).not.toBe(before.http.structureVersion);
    // A handler body edit keeps the structure; another project scope changes every id.
    const edited = await inventory(EXPLICIT, {
      "src/routes/api/users/[id].ts": `export function GET() { return "changed"; }\n${handler("POST")}`,
    });
    expect(edited.http).toEqual(before.http);
    expect(ids(before, "other-scope").some((id) => ids(before).includes(id))).toBe(false);
  });

  test("an HTTP method name is reserved for handlers: a JSX tag naming one refuses with KST_HTTP_METHOD_NAME_RESERVED", async () => {
    await expect(
      moduleFacts(EXPLICIT, {
        "src/app.tsx":
          "function POST() { return <p>post</p>; }\nexport function App() { return <POST />; }",
      }),
    ).rejects.toMatchObject({
      code: "KST_HTTP_METHOD_NAME_RESERVED",
      repair: { id: "rename-declaration", params: { name: "POST" } },
    });
  });

  test("a handler is a plain top-level function, local or re-exported", async () => {
    const value = await inventory(EXPLICIT, {
      "src/handlers.ts": handler("PUT"),
      "src/routes/api/a.ts":
        'export const GET = () => "ok";\nexport { PUT } from "../../handlers";',
      "src/routes/api/b.ts": 'export async function POST() { "use server"; return 1; }',
    });
    expect(rows(value)).toEqual([
      ["PUT", "/api/a", "src/routes/api/a.ts", "PUT", "src/handlers.ts", "PUT"],
    ]);
    expect(refusals(value).filter((row) => row.code === "KST_ROUTE_EXPORTS_INVALID")).toEqual([
      {
        code: "KST_ROUTE_EXPORTS_INVALID",
        repair: "route-export-invalid",
        params: { file: "src/routes/api/a.ts", reason: "handler-not-function", exports: ["GET"] },
      },
      {
        code: "KST_ROUTE_EXPORTS_INVALID",
        repair: "route-export-invalid",
        params: {
          file: "src/routes/api/b.ts",
          reason: "handler-server-function",
          exports: ["POST"],
        },
      },
    ]);
  });

  // default.editorial.1 (run 20261128T131436991Z-3d32ef, frames 4038 and 4170): the parameter
  // shape refused first; once fixed, "remove the directive" came, which made the first fix moot.
  test('a "use server" handler refuses KST_ROUTE_EXPORTS_INVALID before any server-function form', async () => {
    const newsletter = [
      'import { create } from "karst/db";',
      "export async function POST({ request }: { request: Request }): Promise<Response> {",
      '  "use server";',
      "  const form = await request.formData();",
      '  const email = String(form.get("email") || "").trim().toLowerCase();',
      '  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) return new Response("Please enter a valid email address.", { status: 400 });',
      '  try { await create({ collection: "newsletterSubscribers", data: { email } }); }',
      '  catch { return new Response("This address may already be subscribed. Return to Field Notes and try another address.", { status: 409 }); }',
      '  return new Response("You’re on the Field Notes monthly list. Thank you.", { status: 201, headers: { "content-type": "text/plain; charset=utf-8" } });',
      "}",
      "",
    ].join("\n");
    const normalize = (path: string, source: string, routing?: RoutingConfigurationV1) =>
      normalizeProjectModules([{ path, source }], {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        admitsVehicleSpecifier: () => true,
        ...(routing === undefined ? {} : { routing }),
      });
    await expect(normalize("src/routes/newsletter.ts", newsletter, FILES)).rejects.toMatchObject({
      code: "KST_ROUTE_EXPORTS_INVALID",
      message: expect.stringContaining(
        'src/routes/newsletter.ts exports POST as a "use server" function; an HTTP handler is not a server function, so remove the directive',
      ),
      repair: {
        id: "route-export-invalid",
        params: {
          file: "src/routes/newsletter.ts",
          reason: "handler-server-function",
          exports: ["POST"],
        },
      },
    });
    // Its fix settles the parameter shape: without the directive the handler normalizes.
    await expect(
      normalize("src/routes/newsletter.ts", newsletter.replace('  "use server";\n', ""), FILES),
    ).resolves.toBeDefined();
    // Outside the route directory, unexported, or with no routing it is a server function.
    for (const [path, source, routing] of [
      ["src/server/newsletter.ts", newsletter, FILES],
      ["src/routes/newsletter.ts", newsletter.replace("export async", "async"), FILES],
      ["src/routes/newsletter.ts", newsletter, undefined],
    ] as const)
      await expect(normalize(path, source, routing)).rejects.toMatchObject({
        code: "KST_SERVER_FUNCTION_INVALID",
      });
  });

  test("GET and HEAD conflict with a declared page at the same normalized path; other methods do not", async () => {
    const value = await inventory(EXPLICIT, {
      "src/routes/(api)/users/[id].ts": `${handler("GET")}\n${handler("POST")}`,
      "src/routes/items.ts": `${handler("POST")}\n${handler("DELETE")}`,
      "src/routes/docs.ts": handler("HEAD"),
    });
    const conflicts = fileRouteHttpPageConflictsV1(value, [
      // Solid Router matches static segments case-insensitively.
      { file: "src/pages.tsx", path: "/USERS/:slug" },
      { file: "src/pages.tsx", path: "/items" },
      { file: "src/pages.tsx", path: "/docs" },
      { file: "src/pages.tsx", path: "/*all" },
    ]);
    expect(conflicts.map((row) => ({ code: row.code, params: row.repair.params }))).toEqual([
      {
        code: "KST_ROUTE_PATH_CONFLICT",
        params: {
          kind: "http-page",
          pattern: "/users/:",
          files: ["src/pages.tsx", "src/routes/(api)/users/[id].ts"],
          methods: ["GET"],
        },
      },
      {
        code: "KST_ROUTE_PATH_CONFLICT",
        params: {
          kind: "http-page",
          pattern: "/docs",
          files: ["src/pages.tsx", "src/routes/docs.ts"],
          methods: ["HEAD"],
        },
      },
    ]);
  });

  test("GET and HEAD conflict with a public asset at the same exact path; other methods and patterns do not", async () => {
    const value = await inventory(EXPLICIT, {
      "src/routes/robots.txt.ts": `${handler("GET")}\n${handler("POST")}`,
      "src/routes/feed.xml.ts": handler("POST"),
      "src/routes/[file].ts": handler("GET"),
      "src/routes/[...rest].ts": handler("HEAD"),
    });
    const conflicts = fileRouteHttpPublicAssetConflictsV1(value, [
      "public/Robots.txt",
      "public/feed.xml",
      "public/other.txt",
      "src/robots.txt",
    ]);
    expect(conflicts.map((row) => ({ code: row.code, params: row.repair.params }))).toEqual([
      {
        code: "KST_ROUTE_PATH_CONFLICT",
        params: {
          kind: "http-asset",
          pattern: "/robots.txt",
          files: ["public/Robots.txt", "src/routes/robots.txt.ts"],
          methods: ["GET"],
        },
      },
    ]);
  });
});

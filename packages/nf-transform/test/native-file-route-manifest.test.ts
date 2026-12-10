/**
 * The generated file-route modules: the bound page structure and the
 * generated-module specifiers. The manifest the Router initializer generates from the structure is
 * covered with the initializer (`authoring/test/native-router-tree.test.ts`).
 */
import type { RoutingConfigurationV1 } from "@karst/nf-core";
import { describe, expect, test } from "vitest";

import { nativeFactsViewV1 } from "../src/native-facts";
import { fileRouteInventoryV1, fileRouteModuleFactsV1 } from "../src/native-facts-file-routes";
import {
  FILE_ROUTE_FLAGS_MODULE_SOURCE,
  fileRouteGeneratedModuleTargetIdV1,
  isFileRouteGeneratedModuleSpecifierV1,
  nativeFileRoutePagesStructureV1,
} from "../src/native-file-route-manifest";
import { nativeRouteProjectionV1, type NativeFileRouteRowV1 } from "../src/native-route-projection";
import { normalizeProjectModules } from "./solid-source";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const FILES: RoutingConfigurationV1 = Object.freeze({ directory: "src/routes", pages: "files" });
const SCOPE = "project-a";
const ROOT =
  'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
  'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });';
const page = (name: string, text = name) =>
  `export default function ${name}() { return <h1>${text}</h1>; }`;
const BASE = {
  "src/router.ts": ROOT,
  "src/routes/index.tsx": page("Home"),
  "src/routes/users.tsx":
    "export default function Users(props: { children?: unknown }) { return <main>{props.children}</main>; }",
  "src/routes/users/index.tsx": page("UserList"),
  "src/routes/users/[id].tsx":
    'export const route = { info: { record: "users" } };\n' + page("User"),
  "src/routes/(admin)/settings.tsx": page("Settings"),
};

async function snapshot(files: Readonly<Record<string, string>>) {
  const normalized = await normalizeProjectModules(
    Object.entries(files)
      .filter(([, source]) => source !== undefined)
      .map(([path, source]) => ({ path, source })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
  );
  const view = nativeFactsViewV1({
    files: normalized.files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
  const project = { moduleAt: (path: string) => view.moduleAt(path) as never };
  const modules = normalized.files.flatMap(
    (file) => fileRouteModuleFactsV1(project, FILES, file.path, file.nf) ?? [],
  );
  const inventory = fileRouteInventoryV1({
    routing: FILES,
    modules,
    reservedHostPath: () => undefined,
  });
  return { view, paths: normalized.files.map((file) => file.path), inventory };
}

describe("page structure", () => {
  test("carries the shared projection's ids, parents and paths, outlet first", async () => {
    const value = await snapshot(BASE);
    const structure = nativeFileRoutePagesStructureV1(value.inventory, SCOPE);
    const projection = nativeRouteProjectionV1({ ...value, routing: FILES, projectScope: SCOPE });
    const rows = projection.rows as readonly NativeFileRouteRowV1[];
    expect(structure).toMatchObject({
      revision: 1,
      directory: "src/routes",
      pages: "files",
      structureVersion: value.inventory.structureVersion,
      rootId: projection.owner!.rootId,
    });
    expect(
      structure.routes.map((row) => [row.routeId, row.parentId, row.path, row.fullPath]),
    ).toEqual(rows.map(({ row }) => [row.routeId, row.parentId, row.routePath, row.fullPath]));
    expect(structure.routes.map((row) => [row.role, row.file, row.config])).toEqual([
      ["outlet", "virtual:file-routes", false],
      ["page", "src/routes/index.tsx", false],
      ["layout", "src/routes/users.tsx", false],
      ["page", "src/routes/users/index.tsx", false],
      ["page", "src/routes/users/[id].tsx", true],
      ["page", "src/routes/(admin)/settings.tsx", false],
    ]);
  });

  test("a body edit leaves the structure equal; a sibling addition renumbers nothing", async () => {
    const before = nativeFileRoutePagesStructureV1((await snapshot(BASE)).inventory, SCOPE);
    const body = nativeFileRoutePagesStructureV1(
      (await snapshot({ ...BASE, "src/routes/index.tsx": page("Home", "welcome") })).inventory,
      SCOPE,
    );
    expect(body).toEqual(before);
    const added = nativeFileRoutePagesStructureV1(
      (
        await snapshot({
          ...BASE,
          "src/routes/about.tsx": page("About"),
          "src/routes/users/new.tsx": page("NewUser"),
        })
      ).inventory,
      SCOPE,
    );
    const ids = (structure: typeof before) =>
      new Map(structure.routes.map((row) => [row.file, [row.routeId, row.parentId]]));
    for (const [file, id] of ids(before)) expect(ids(added).get(file)).toEqual(id);
    expect(added.routes).toHaveLength(before.routes.length + 2);
    // A rename changes the renamed page's id only (current continuity policy).
    const renamed = nativeFileRoutePagesStructureV1(
      (
        await snapshot({
          ...BASE,
          "src/routes/index.tsx": undefined as never,
          "src/routes/home.tsx": page("Home"),
        })
      ).inventory,
      SCOPE,
    );
    expect(ids(renamed).get("src/routes/home.tsx")![0]).not.toBe(
      ids(before).get("src/routes/index.tsx")![0],
    );
    expect(ids(renamed).get("src/routes/users.tsx")).toEqual(
      ids(before).get("src/routes/users.tsx"),
    );
  });
});

describe("generated modules", () => {
  test("generated modules are two constant specifiers with constant target ids", () => {
    expect(isFileRouteGeneratedModuleSpecifierV1("virtual:file-routes")).toBe(true);
    expect(isFileRouteGeneratedModuleSpecifierV1("filesystem-routing/flags")).toBe(true);
    expect(isFileRouteGeneratedModuleSpecifierV1("@solidjs/router")).toBe(false);
    expect(fileRouteGeneratedModuleTargetIdV1("virtual:file-routes")).toBe(
      fileRouteGeneratedModuleTargetIdV1("virtual:file-routes"),
    );
    expect(fileRouteGeneratedModuleTargetIdV1("virtual:file-routes")).not.toBe(
      fileRouteGeneratedModuleTargetIdV1("filesystem-routing/flags"),
    );
    expect(FILE_ROUTE_FLAGS_MODULE_SOURCE).toBe("export const serverRoutes = true;\n");
    expect(() => fileRouteGeneratedModuleTargetIdV1("solid-js")).toThrow(TypeError);
  });
});

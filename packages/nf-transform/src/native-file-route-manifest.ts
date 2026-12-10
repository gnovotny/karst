/**
 * The generated file-route modules: the page structure an image binds
 * and the generated-module specifiers. The `virtual:file-routes` manifest is generated content of
 * the authored Router initializer (`@karst/client-compiler`), derived from that structure; the
 * constant `filesystem-routing/flags` module is the one Router `/fs` imports. Both specifiers
 * resolve in the `generated-module` resolution domain, never as installed packages. Generated
 * modules are derived data, not authored source.
 */
import type { NativeFileRoutePagesV1 } from "@karst/atlas";
import { hashCanonicalId, utf8Bytes } from "@karst/crypto";

import {
  FILE_ROUTE_MANIFEST_SPECIFIER,
  type FileRouteInventoryV1,
} from "./native-facts-file-routes";
import {
  nativeFileRouteIdV1,
  nativeFileRouteOutletIdV1,
  nativeFileRoutePagesV1,
  nativeRouteRootIdV1,
} from "./native-route-projection";

/** The Router `/fs` build flag module; upstream's own fallback answers `true`. */
export const FILE_ROUTE_FLAGS_SPECIFIER = "filesystem-routing/flags";
export const FILE_ROUTE_FLAGS_MODULE_SOURCE = "export const serverRoutes = true;\n";

/** The specifiers the `generated-module` resolution domain answers under file pages. */
export const FILE_ROUTE_GENERATED_MODULE_SPECIFIERS: readonly string[] = Object.freeze([
  FILE_ROUTE_MANIFEST_SPECIFIER,
  FILE_ROUTE_FLAGS_SPECIFIER,
]);

export function isFileRouteGeneratedModuleSpecifierV1(specifier: string): boolean {
  return specifier === FILE_ROUTE_MANIFEST_SPECIFIER || specifier === FILE_ROUTE_FLAGS_SPECIFIER;
}

/**
 * The resolution target identity of a generated module: constant per specifier, so a structural
 * edit never changes an importer's resolution and importers are not re-derived or re-emitted.
 */
export function fileRouteGeneratedModuleTargetIdV1(specifier: string): string {
  if (!isFileRouteGeneratedModuleSpecifierV1(specifier))
    throw new TypeError(`${specifier} is not a generated module`);
  return hashCanonicalId("gm1_b3:", utf8Bytes(JSON.stringify(["generated-module", specifier])));
}

/**
 * The page structure of a file-pages inventory under `projectScope`: the root outlet, then each
 * page in manifest order with the shared projection's ids, parent and paths and whether it exports
 * `route`. A function of the inventory's structure and the scope only, so equal inputs give equal
 * records; ids are those `nativeRouteProjectionV1` assigns. Meaningful only for a snapshot whose
 * projection has the file-routes owner; admission refuses any other with its own codes first.
 */
export function nativeFileRoutePagesStructureV1(
  inventory: FileRouteInventoryV1,
  projectScope: string,
): NativeFileRoutePagesV1 {
  const { routing } = inventory;
  if (routing.pages !== "files") throw new TypeError("file-page structure requires file pages");
  const rootId = nativeRouteRootIdV1(projectScope, routing);
  const outletId = nativeFileRouteOutletIdV1(null, rootId, "");
  const pages = nativeFileRoutePagesV1(inventory);
  const ids = new Map(
    pages.map((page) => [page.file, nativeFileRouteIdV1(rootId, page.relFile, page.role)]),
  );
  return Object.freeze({
    revision: 1 as const,
    rootId,
    directory: routing.directory,
    pages: "files" as const,
    structureVersion: inventory.structureVersion,
    routes: Object.freeze([
      Object.freeze({
        routeId: outletId,
        parentId: null,
        role: "outlet" as const,
        file: FILE_ROUTE_MANIFEST_SPECIFIER,
        path: "/",
        fullPath: "/",
        config: false,
      }),
      ...pages.map((page) =>
        Object.freeze({
          routeId: ids.get(page.file)!,
          parentId: page.parent === null ? outletId : ids.get(page.parent)!,
          role: page.role,
          file: page.file,
          path: page.routePath,
          fullPath: page.fullPath,
          config: page.config,
        }),
      ),
    ]),
  });
}

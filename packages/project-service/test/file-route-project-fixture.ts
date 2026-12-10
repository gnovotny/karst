import {
  fileRouteInventoryV1,
  fileRouteModuleFactsV1,
  nativeFileRoutePagesStructureV1,
} from "@karst/nf-transform";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const pageFile = (path: string, name: string, before = "") => ({
  path: `src/routes/${path}`,
  source: `${before}export default function ${name}(props: { children?: any }) { return <section>${name}{props.children}</section>; }`,
});

/** A file-route project: nested layouts, a group layout and a `matchFilters` layout. */
export const FILE_ROUTE_SOURCES = [
  {
    path: "src/router.ts",
    source:
      'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
      'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });',
  },
  pageFile("index.tsx", "Home"),
  pageFile("people.tsx", "People"),
  pageFile("people/index.tsx", "Everyone"),
  // A nested layout: `[id].tsx` wraps its folder's pages under `people.tsx`.
  pageFile(
    "people/[id].tsx",
    "Person",
    'export const route = { matchFilters: { id: ["1", "2"] } };\n',
  ),
  pageFile("people/[id]/index.tsx", "Profile"),
  pageFile("people/[id]/edit.tsx", "Edit"),
  pageFile("about.tsx", "About", "export const route = { preload: () => undefined };\n"),
  // A group layout: `(shop).tsx` wraps `(shop)/cart.tsx`, which serves `/cart`.
  pageFile("(shop).tsx", "Shop"),
  pageFile("(shop)/cart.tsx", "Cart"),
];

/** The shared file-page structure from the inventory, as the preparer builds it. */
export async function fileRoutePagesOf(
  sources: readonly { readonly path: string; readonly source: string }[],
) {
  const routing = { directory: "src/routes", pages: "files" as const };
  const norm = await normalizeProjectSourcesForDerive(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
    routing,
  });
  const modules = new Map(norm.files.map((file) => [file.path, file.nf]));
  const inventory = fileRouteInventoryV1({
    routing,
    reservedHostPath: () => undefined,
    modules: norm.files.flatMap((file) => {
      const row = fileRouteModuleFactsV1(
        { moduleAt: (path: string) => modules.get(path) as never },
        routing,
        file.path,
        file.nf,
      );
      return row === undefined ? [] : [row];
    }),
  });
  if (inventory.diagnostics.length > 0) throw new Error(JSON.stringify(inventory.diagnostics));
  return nativeFileRoutePagesStructureV1(inventory, "pages");
}

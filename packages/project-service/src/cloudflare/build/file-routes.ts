/**
 * The tab build's `virtual:file-routes`: the accepted revision's file pages (the gate's inventory,
 * `DeployBuildFactsV1.pages`) as the exported `vite.config.ts` serves them (`filesystem-routing`'s
 * `PageFileSystemRouter` narrowed by the export's `OneInstancePageRouter`, delivered by
 * `filesystem-routing/vite` with code splitting off), route groups and nested layouts included. A
 * page's picked exports load through one module per pick list (`pickModuleCode`), which
 * re-exports them and a `$css` placeholder, on both targets.
 */
import type { AcceptedFileRoutePageV1 } from "@karst/authoring/accepted-deploy-facts";

/** A route module's static exports: each export's name, and whether a same-named local binding backs it. */
export interface ModuleExport {
  readonly name: string;
  readonly local: boolean;
}

/** One page route: the gate's page row and the exports its module ref picks. */
export interface PageRoute extends AcceptedFileRoutePageV1 {
  readonly pick: readonly string[];
}

const HTTP_METHODS = ["HEAD", "GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"];

/** Each page with the pick list the export's `OneInstancePageRouter` gives its module. */
export function pageRoutesOf(
  pages: readonly AcceptedFileRoutePageV1[],
  exportsOf: (file: string) => readonly ModuleExport[],
): PageRoute[] {
  return pages.map((page) => {
    const component = [
      ...exportsOf(page.file)
        .filter(
          (entry) =>
            entry.local &&
            entry.name !== "default" &&
            entry.name !== "route" &&
            !HTTP_METHODS.includes(entry.name),
        )
        .map((entry) => entry.name),
      "default",
      "$css",
    ];
    const pick = [...new Set([...component, ...(page.config ? ["route"] : [])])].sort();
    return { ...page, pick };
  });
}

export const PICK_PREFIX = "karst-pick:";

export function pickId(file: string, pick: readonly string[]): string {
  return `${PICK_PREFIX}${file}|${pick.join(",")}`;
}

/** A pick module: the picked exports of the route file, and `$css` when picked. */
export function pickModuleCode(id: string, absolute: (file: string) => string): string {
  const [file, names] = id.slice(PICK_PREFIX.length).split("|");
  const picked = names!.split(",");
  const exported = picked.filter((name) => name !== "$css");
  return (
    `export { ${exported.join(", ")} } from ${JSON.stringify(absolute(file!))};\n` +
    (picked.includes("$css") ? "export const $css = undefined;\n" : "")
  );
}

/** `virtual:file-routes`: the flat manifest (default export) and the nested `pageRoutes`. */
export function fileRoutesModuleCode(routes: readonly PageRoute[]): string {
  const imports: string[] = [];
  const bindings = routes.map((route, index) => {
    const id = pickId(route.file, route.pick);
    imports.push(`import * as routeModule${index} from ${JSON.stringify(id)};`);
    const component = `{ src: ${JSON.stringify(`${route.file}?${route.pick.map((name) => `pick=${name}`).join("&")}`)}, require: () => (routeModule${index}) }`;
    const routeRef = route.config
      ? `, $$route: { require: () => ({ ${route.pick.map((name) => `'${name}': routeModule${index}[${JSON.stringify(name)}]`).join(", ")} }) }`
      : "";
    return `const route${index} = { path: ${JSON.stringify(route.manifestPath)}, page: true, $component: ${component}${routeRef} };`;
  });
  const serializeTree = (parent: string | null): string =>
    `[${routes
      .flatMap((route, index) => {
        if (route.parent !== parent) return [];
        const fields = [
          `...route${index}`,
          `id: ${JSON.stringify(route.id)}`,
          `path: ${JSON.stringify(route.path)}`,
        ];
        if (routes.some((child) => child.parent === route.file))
          fields.push(`children: ${serializeTree(route.file)}`);
        return [`{ ${fields.join(", ")} }`];
      })
      .join(", ")}]`;
  return `${imports.join("\n")}
${bindings.join("\n")}
const routes = [${routes.map((_, index) => `route${index}`).join(", ")}];
export default routes;
export const pageRoutes = ${serializeTree(null)};
`;
}

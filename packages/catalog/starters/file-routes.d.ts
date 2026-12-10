// The file-pages starters' router imports the route manifest; projects get it from
// `filesystem-routing/types`, and Karst's checker declares it as below.
declare module "virtual:file-routes" {
  import type { FileRouteEntry } from "@solidjs/router/fs";
  export const pageRoutes: readonly FileRouteEntry[];
}

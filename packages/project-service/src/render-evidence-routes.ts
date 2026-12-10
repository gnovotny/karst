/**
 * The routes a saved project write's `rendered.observe` names (Render evidence, `helm.md`): routes
 * with no parameter that open a module the pages did not show, read from what authoring already
 * holds at the saved revision. It derives nothing: what that state does not hold names no route.
 */
import type { NativeFileRoutePagesV1 } from "@karst/atlas";
import {
  parseApplicationNodeIdV1,
  type ApplicationNodeIdV1,
} from "@karst/authoring-surface/application-projection-contract";

import type { ApplicationProjectionV1 } from "./application-projection.js";
import { OBSERVE_ROUTES_MAX } from "./render-evidence.js";

/** What authoring holds at the saved revision. */
export interface ObserveRouteFactsV1 {
  /** The file-page structure the revision's image binds; absent without file pages. */
  readonly filePages?: Pick<NativeFileRoutePagesV1, "routes">;
  /** The application projection a write already derived at the revision; absent when none did. */
  readonly projection?: Pick<ApplicationProjectionV1, "edges" | "modules">;
}

/** A full path with no parameter segment (`:id`, `:id?`, `*rest`): an address the agent can open. */
const isStatic = (fullPath: string): boolean =>
  fullPath.split("/").every((segment) => !segment.startsWith(":") && !segment.startsWith("*"));

/**
 * At most {@link OBSERVE_ROUTES_MAX} static routes for the module `paths`, nearest first: each page
 * file's own route, then the pages whose components render or use a declaration of a module,
 * walking the projection's `renders` and `uses` edges back to a page route. A layout route opens no
 * page of its own and is left out.
 */
export function observeRoutesV1(
  paths: readonly string[],
  facts: ObserveRouteFactsV1,
): readonly string[] {
  const routes = new Set<string>();
  const add = (fullPath: string) => {
    if (isStatic(fullPath)) routes.add(fullPath);
    return routes.size >= OBSERVE_ROUTES_MAX;
  };
  const wanted = new Set(paths);
  for (const row of facts.filePages?.routes ?? [])
    if (row.role === "page" && wanted.has(row.file) && add(row.fullPath)) return [...routes];
  const projection = facts.projection;
  if (projection === undefined) return [...routes];
  const stems = new Set(
    [...projection.modules].flatMap(([stem, path]) => (wanted.has(path) ? [`decl:${stem}#`] : [])),
  );
  const users = new Map<ApplicationNodeIdV1, ApplicationNodeIdV1[]>();
  const queue: ApplicationNodeIdV1[] = [];
  const seen = new Set<ApplicationNodeIdV1>();
  const visit = (id: ApplicationNodeIdV1) => {
    if (seen.has(id)) return;
    seen.add(id);
    queue.push(id);
  };
  for (const edge of projection.edges) {
    for (const id of [edge.from, edge.to])
      if ([...stems].some((stem) => id.startsWith(stem))) visit(id);
    if (edge.kind !== "renders" && edge.kind !== "uses") continue;
    const from = users.get(edge.to) ?? [];
    from.push(edge.from);
    users.set(edge.to, from);
  }
  // Breadth first, so the routes that render a module directly come before farther ones.
  for (const id of queue)
    for (const user of users.get(id) ?? []) {
      const parts = parseApplicationNodeIdV1(user);
      if (parts?.form === "route") {
        if (add(parts.fullPath)) return [...routes];
      } else if (parts?.form !== "layout") visit(user);
    }
  return [...routes];
}

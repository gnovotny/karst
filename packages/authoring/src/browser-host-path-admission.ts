import {
  browserHostPathClaim,
  isBrowserHostPath,
  type BrowserHostPathDiagnostic,
} from "@karst/os/browser-layout";
import {
  type NativeDeclaredRouteRowV1,
  type NativeFileRouteRowV1,
  type NativeResolvedRouteV1,
  type NativeRouteAnchorV1,
  type NativeRouteProjectionV1,
} from "@karst/nf-transform";
import type { ColdFactSnapshot } from "./project-revision-preparer.js";

// Router's normalizePath/joinPaths/expandOptionals semantics, also documented in
// packages/atlas/src/ui-plan.ts. A non-leaf splat is removed before joining its children.
function normalizePath(path: string): string {
  const value = path.replace(/^\/+|(\/)\/+$/gu, "$1");
  return value ? (/^[?#]/u.test(value) ? value : `/${value}`) : "";
}

function expandOptionals(pattern: string): readonly string[] {
  let match = /(\/?:[^/]+)\?/u.exec(pattern);
  if (match === null) return [pattern];
  let prefix = pattern.slice(0, match.index);
  let suffix = pattern.slice(match.index + match[0].length);
  const prefixes = [prefix, (prefix += match[1])];
  while ((match = /^(\/:[^/]+)\?/u.exec(suffix)) !== null) {
    prefixes.push((prefix += match[1]));
    suffix = suffix.slice(match[0].length);
  }
  return expandOptionals(suffix).flatMap((expanded) => prefixes.map((base) => base + expanded));
}

/** Browser-profile admission reserves host URLs, independently of single/separate layout.
 * Dynamic requests address the host normally; this gate checks declarations and published URLs.
 */
export function browserHostPathDiagnostics(
  facts: { readonly assets: Pick<ColdFactSnapshot["assets"], "complete"> },
  /** The snapshot's shared route projection (`nativeRouteProjectionV1`). */
  projection: NativeRouteProjectionV1,
): readonly BrowserHostPathDiagnostic[] {
  const diagnostics: BrowserHostPathDiagnostic[] = [];
  for (const asset of facts.assets.complete.assets) {
    // Public files publish at the origin root, not under their source `public/` directory.
    const path = `/${asset.path.slice("public/".length)}`;
    if (isBrowserHostPath(path))
      diagnostics.push(browserHostPathClaim("public-asset", path, asset.path));
  }
  if (projection.owner?.kind === "file-routes") {
    // File rows join their Router paths level by level from the root outlet, as declared rows do.
    const rows = new Map(
      (projection.rows as readonly NativeFileRouteRowV1[]).map((route) => [
        route.row.routeId,
        route,
      ]),
    );
    const visit = (route: NativeFileRouteRowV1, base: string): void => {
      for (const path of new Set(
        expandOptionals(route.row.routePath).map(
          (own) => normalizePath(base).replace(/\/*(\*.*)?$/gu, "") + normalizePath(own),
        ),
      )) {
        if (route.source.role !== "outlet" && isBrowserHostPath(path)) {
          diagnostics.push(browserHostPathClaim("route", path, route.source.file));
        }
        for (const child of route.row.children) visit(rows.get(child)!, path);
      }
    };
    const root = projection.rows[0] as NativeFileRouteRowV1 | undefined;
    if (root !== undefined) visit(root, "");
    return Object.freeze(diagnostics);
  }
  for (const { row, paths } of declaredRoutePathsV1(projection)) {
    // A generic catch-all contributes no explicit host claim. Host routing still wins at fetch.
    for (const path of new Set(paths)) {
      if (isBrowserHostPath(path))
        diagnostics.push(browserHostPathClaim("route", path, row.at.path));
    }
  }
  return Object.freeze(diagnostics);
}

/**
 * Every full path each resolved declared route row of the shared route projection serves, with
 * optionals expanded, in projection order; empty for a file-routes owner. A row whose path,
 * parent or cycle Router admission refuses has no paths. Paths join only within one route call,
 * so a projection of some modules gives their rows the paths a whole-project projection does.
 */
export function declaredRoutePathsV1(projection: NativeRouteProjectionV1): readonly {
  readonly row: NativeResolvedRouteV1;
  readonly paths: readonly string[];
}[] {
  if (projection.owner?.kind === "file-routes") return Object.freeze([]);
  const routes = (projection.rows as readonly NativeDeclaredRouteRowV1[]).flatMap((route) =>
    route.row.kind === "route"
      ? [{ modulePath: route.modulePath, row: route.row as NativeResolvedRouteV1 }]
      : [],
  );
  type Route = (typeof routes)[number];
  const key = (at: NativeRouteAnchorV1): string => `${at.path}\0${at.occurrence.join(".")}`;
  const byLocation = new Map<string, Route[]>();
  for (const route of routes) {
    const location = key(route.row.at);
    const rows = byLocation.get(location) ?? [];
    rows.push(route);
    byLocation.set(location, rows);
  }
  const resolved = new Map<Route, readonly string[] | null>();
  const visiting = new Set<Route>();
  const routePaths = (route: Route): readonly string[] | null => {
    if (resolved.has(route)) return resolved.get(route)!;
    // Existing Router admission owns unresolved paths, absent parents and cycles.
    const contract = route.row.routePath;
    if (contract === null || visiting.has(route)) return null;
    visiting.add(route);
    // A const route subtree may appear under several parents. Its route object is shared,
    // so retain every occurrence in this defineRoutes call instead of overwriting one parent.
    const parent = route.row.parent;
    const parents =
      parent === null
        ? undefined
        : byLocation
            .get(key(parent))
            ?.filter(
              (candidate) =>
                candidate.modulePath === route.modulePath &&
                candidate.row.call.join(".") === route.row.call.join("."),
            );
    const bases =
      parent === null
        ? [""]
        : parents === undefined
          ? null
          : parents.flatMap((candidate) => routePaths(candidate) ?? []);
    const paths =
      bases === null
        ? null
        : bases.flatMap((base) =>
            expandOptionals(contract).map(
              (path) => normalizePath(base).replace(/\/*(\*.*)?$/gu, "") + normalizePath(path),
            ),
          );
    visiting.delete(route);
    resolved.set(route, paths);
    return paths;
  };
  return Object.freeze(
    routes.map((route) => Object.freeze({ row: route.row, paths: routePaths(route) ?? [] })),
  );
}

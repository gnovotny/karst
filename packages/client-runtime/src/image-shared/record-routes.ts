/**
 * The realm's page-route registry, read by `karst/catalog` `recordHref` and `listHref`.
 *
 * Shape (`karst.record-routes.v1`, shared with `packages/catalog/src/solid/record-routes.ts`):
 * `{ revision: 1, current: ReadonlyMap<string, readonly string[]> | undefined,
 * lists?: ReadonlyMap<string, readonly string[]>, listeners: Set<() => void> }`. `current` maps a
 * collection to its record pages' full path patterns (`nativeRecordRoutesV1`), `lists` to its list
 * pages' full paths (`nativeListRoutesV1`), both in route order from the image's native route rows. Either side creates it on first use; neither side
 * replaces it.
 *
 * The browser holds the document's live revision and notifies on change. A server realm renders
 * several images concurrently, so `current` and `lists` answer per render there
 * (`server/ui-render.ts`).
 */
import {
  nativeListRoutesV1,
  nativeRecordRoutesV1,
  type ListRouteV1,
  type NativeRouterOutput,
  type RecordRouteV1,
} from "@karst/atlas";

const REGISTRY = Symbol.for("karst.record-routes.v1");

export interface RecordRoutesRegistryV1 {
  readonly revision: 1;
  current: ReadonlyMap<string, readonly string[]> | undefined;
  lists?: ReadonlyMap<string, readonly string[]> | undefined;
  readonly listeners: Set<() => void>;
}

/** One revision's page routes: record pages and list pages by collection, each in route order. */
export interface PageRoutesV1 {
  readonly records: ReadonlyMap<string, readonly string[]>;
  readonly lists: ReadonlyMap<string, readonly string[]>;
}

export function recordRoutesRegistryV1(): RecordRoutesRegistryV1 {
  const realm = globalThis as Record<PropertyKey, unknown>;
  const existing = realm[REGISTRY] as RecordRoutesRegistryV1 | undefined;
  if (existing !== undefined) {
    if (existing.revision !== 1 || !(existing.listeners instanceof Set)) {
      throw new TypeError("record-route registry is malformed");
    }
    return existing;
  }
  const created: RecordRoutesRegistryV1 = {
    revision: 1,
    current: undefined,
    lists: undefined,
    listeners: new Set(),
  };
  realm[REGISTRY] = created;
  return created;
}

function sameRoutes(
  left: ReadonlyMap<string, readonly string[]> | undefined,
  right: ReadonlyMap<string, readonly string[]> | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (left.size !== right.size) return false;
  for (const [collection, paths] of right) {
    const prior = left.get(collection);
    if (
      prior === undefined ||
      prior.length !== paths.length ||
      prior.some((path, index) => path !== paths[index])
    )
      return false;
  }
  return true;
}

/**
 * Browser: make `routes` the document's live lookup (`undefined`: none). Called before the root
 * renders or hydrates (so the client renders what the server rendered) and at each successor
 * commit; links read in a tracked scope follow without remounting. Listeners run only when the
 * lookup's content changes. Returns the lookup it replaced, so a rolled-back activation can
 * restore it.
 */
export function publishRecordRouteMapV1(
  routes: PageRoutesV1 | undefined,
): PageRoutesV1 | undefined {
  const registry = recordRoutesRegistryV1();
  const prior =
    registry.current === undefined
      ? undefined
      : Object.freeze({
          records: registry.current,
          lists: registry.lists ?? new Map<string, readonly string[]>(),
        });
  registry.current = routes?.records;
  registry.lists = routes?.lists;
  const changed =
    !sameRoutes(prior?.records, routes?.records) || !sameRoutes(prior?.lists, routes?.lists);
  if (changed) for (const listener of [...registry.listeners]) listener();
  return prior;
}

/**
 * Browser: a disposed installation withdraws the lookup it published, unless a later publication
 * already replaced it, so no stale lookup outlives its revision.
 */
export function retractRecordRouteMapV1(routes: PageRoutesV1 | undefined): void {
  if (routes !== undefined && recordRoutesRegistryV1().current === routes.records)
    publishRecordRouteMapV1(undefined);
}

/** The page routes of one native Router tree, as every render mode reads them. */
export function pageRoutesOfRouterV1(router: NativeRouterOutput): PageRoutesV1 {
  // Fresh maps per call: retraction compares identity.
  return Object.freeze({
    records: new Map(nativeRecordRoutesV1(router)),
    lists: new Map(nativeListRoutesV1(router)),
  });
}

/** Browser: publish `router`'s page routes (island and levelled documents carry the native rows). */
export function publishRecordRoutesV1(router: NativeRouterOutput): PageRoutesV1 {
  const routes = pageRoutesOfRouterV1(router);
  publishRecordRouteMapV1(routes);
  return routes;
}

/** Groups delivered rows by collection, keeping their order. */
function groupedRoutes(
  rows: readonly RecordRouteV1[] | readonly ListRouteV1[] | undefined,
): ReadonlyMap<string, readonly string[]> {
  const result = new Map<string, string[]>();
  for (const { collection, path } of rows ?? []) {
    const paths = result.get(collection);
    if (paths === undefined) result.set(collection, [path]);
    else paths.push(path);
  }
  return result;
}

/** A client-owned root's delivered page routes (`PatchManifest.recordRoutes`, `.listRoutes`) as a fresh lookup. */
export function recordRouteMapOfManifestV1(
  routes: readonly RecordRouteV1[] | undefined,
  lists: readonly ListRouteV1[] | undefined,
): PageRoutesV1 {
  return Object.freeze({ records: groupedRoutes(routes), lists: groupedRoutes(lists) });
}

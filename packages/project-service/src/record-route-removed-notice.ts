/**
 * KST_RECORD_ROUTE_REMOVED: a saved project source write removed the last record route of a
 * collection that a list page lists. A record route is a page route whose `info.record` names the
 * collection; `recordHref` links a record to it, and with none `recordHref` returns undefined, so
 * the list pages' titles stop linking (sweep17 luna maker: a hand rewrite of
 * `src/routes/workshop/[id].tsx` dropped `export const route = { info: { record: "workshop" } }`).
 *
 * The routes are the record and list routes the basis and candidate images carry
 * (`clientRootNativeRowsV1`, the rows a revision manifest and a preview deliver): a save whose
 * native data bytes are unchanged reads none.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import { assemblyRecordFromNodeV1, assemblyRecordNodeV1, type JsonValue } from "@karst/nf-core";
import { Assembly } from "@karst/nf-core/nodes";
import { clientRootNativeRowsV1 } from "./publication-store.js";
import type { SourceTargetSnapshotV1 } from "./source-target-authoring.js";

/** A collection whose record routes a save removed while list pages of it remain. */
export interface RemovedRecordRouteV1 {
  readonly collection: string;
  /** The URL of its record route before the save, the first when it had several. */
  readonly route: string;
  /** The URLs of its list pages after the save. */
  readonly lists: readonly string[];
}

/** The collections whose record routes the image `after` drops from `before` while it lists them. */
export function removedRecordRoutesV1(
  before: { readonly nativeSolidDataOperations?: Uint8Array | undefined },
  after: { readonly nativeSolidDataOperations?: Uint8Array | undefined },
): readonly RemovedRecordRouteV1[] {
  const left = before.nativeSolidDataOperations;
  const right = after.nativeSolidDataOperations;
  if (
    left === undefined ||
    left === right ||
    (right !== undefined &&
      Buffer.from(left.buffer, left.byteOffset, left.byteLength).equals(right))
  )
    return [];
  const records = clientRootNativeRowsV1(before)?.recordRoutes ?? [];
  if (records.length === 0) return [];
  const rows = clientRootNativeRowsV1(after);
  const kept = new Set((rows?.recordRoutes ?? []).map((row) => row.collection));
  const removed = new Map<string, RemovedRecordRouteV1>();
  for (const { collection, path } of records) {
    if (kept.has(collection) || removed.has(collection)) continue;
    const lists = (rows?.listRoutes ?? [])
      .filter((row) => row.collection === collection)
      .map((row) => row.path);
    if (lists.length > 0) removed.set(collection, { collection, route: path, lists });
  }
  return [...removed.values()];
}

/**
 * The URLs of the route parts present in `source`'s assemblies that `saved` turned off or whose
 * assembly it removed: only a catalog entry does that (`assembly.update` turning a part off,
 * `assembly.remove`), and it removes the part's page and the list's record links on purpose. A
 * part a write detaches, or a page it edits, deletes or removes as a template instance of its own,
 * is not among them.
 */
export function routePartsOffV1(
  source: SourceTargetSnapshotV1,
  saved: SourceTargetSnapshotV1,
): ReadonlySet<string> {
  const pages = source.filePages?.routes.filter((row) => row.role === "page") ?? [];
  const after = new Map<string, Readonly<Record<string, { readonly state: string }>>>();
  for (const file of saved.norm.files) {
    const node = assemblyRecordNodeV1(file.nf);
    if (node !== undefined) after.set(Assembly.id(node), assemblyRecordFromNodeV1(node).parts);
  }
  const off = new Set<string>();
  for (const file of source.norm.files) {
    const node = assemblyRecordNodeV1(file.nf);
    if (node === undefined) continue;
    const parts = after.get(Assembly.id(node));
    for (const [part, row] of Object.entries(assemblyRecordFromNodeV1(node).parts)) {
      if (row.state !== "present" || row.placement?.kind !== "route") continue;
      const state = parts?.[part]?.state;
      if (state !== undefined && state !== "off") continue;
      const url = urlOf(row.placement, pages);
      if (url !== undefined) off.add(url);
    }
  }
  return off;
}

function urlOf(
  placement: Readonly<Record<string, JsonValue>>,
  pages: readonly { readonly file: string; readonly fullPath: string }[],
): string | undefined {
  // The page file's URL first: a stored `routePath` is relative under a `parent`.
  const page = pages.find((row) => row.file === placement.path)?.fullPath;
  if (page !== undefined) return page;
  return typeof placement.routePath === "string" ? placement.routePath : undefined;
}

/**
 * The notice for each removed record route: `file` is the basis page file that served it (file
 * pages), and `exists` whether the saved revision still has that file.
 */
export function recordRouteRemovedNoticesV1(
  removed: readonly RemovedRecordRouteV1[],
  file: (route: string) => string | undefined,
  exists: (file: string) => boolean,
): readonly GateDiagnostic[] {
  return removed.map(({ collection, route, lists }) => {
    const name = JSON.stringify(collection);
    const page = file(route);
    const pages =
      lists.length === 1
        ? `the list page ${lists[0]} stops`
        : `the list pages ${lists.join(", ")} stop`;
    const declared =
      page === undefined
        ? `the route at ${route} declared route.info.record ${name}`
        : `${page} served ${route} with route.info.record ${name}`;
    const repair =
      page === undefined
        ? `If ${route} should still show one ${collection} record, put back \`info: { record: ${name} }\` on the route at ${route} to keep those links.`
        : exists(page)
          ? `If ${page} still shows one ${collection} record, put back \`export const route = { info: { record: ${name} } };\` in ${page} to keep those links.`
          : `If ${route} should still show one ${collection} record, recreate ${page} showing it, with \`export const route = { info: { record: ${name} } };\`, to keep those links.`;
    return {
      code: "KST_RECORD_ROUTE_REMOVED",
      fault: "user",
      message:
        `Saved. This write removed the record route of collection ${collection}: ${declared}, and no page declares it now. ` +
        `recordHref(${name}, …) now returns undefined, so ${pages} linking each title to its record. ` +
        `${repair} Check: app_observe on ${lists[0]} shows each title as a link.`,
      repair: {
        id: "keep-record-route",
        params: {
          collection,
          route,
          ...(page === undefined ? {} : { file: page }),
          lists: [...lists],
        },
      },
    };
  });
}

import { workCount } from "@karst/crypto/work";
import { nfQueryReadSiteV1, type NfQueryReadRowV1, type NormNode } from "@karst/nf-core";

import type { NativeActiveKeyDeliveryReadInput, NativeQueryUseSite } from "./contracts";

/**
 * The interpreted client's managed query read rows, by owner module: one row per component read
 * of the admitted census (`uses`) that has a delivery row, keyed by its use-site id and sorted by
 * it. The census gives the read's position (`sourceUse.occurrencePath`), query and contracts; the
 * delivery rows give its settlement and active leaf routes. An edit takes the delivery rows from
 * the server attempt's artifact (`nativeActiveKeyDeliveryReadsV1`), a cold image from its lane
 * input (`deriveNativeActiveKeyDelivery`); the server attempt and the artifact admission own the
 * agreement of reads, plans and census (L27), so nothing here checks it again. A use without a
 * delivery row gets no row: its read runs unclassified and an action answers directly.
 */
export function interpretedQueryReadRowsV1(
  delivery: readonly NativeActiveKeyDeliveryReadInput[],
  uses: readonly NativeQueryUseSite[],
): ReadonlyMap<string, readonly NfQueryReadRowV1[]> {
  const deliveryBySite = new Map(delivery.map((row) => [row.queryUseSiteId, row] as const));
  const byModule = new Map<string, NfQueryReadRowV1[]>();
  for (const use of uses) {
    const read = deliveryBySite.get(use.queryUseSiteId);
    if (read === undefined || read.settlement === "route-preload") continue;
    const path = use.ownerSlot.slice(0, use.ownerSlot.lastIndexOf("#"));
    const rows = byModule.get(path) ?? [];
    rows.push(
      Object.freeze({
        queryUseSiteId: use.queryUseSiteId,
        occurrencePath: use.sourceUse.occurrencePath,
        queryId: use.queryId,
        // As plain JSON: an admitted census holds null-prototype objects, a witness's do not.
        contract: JSON.parse(
          JSON.stringify({ arguments: use.contract.arguments, result: use.contract.result }),
        ) as NfQueryReadRowV1["contract"],
        delivery: Object.freeze({
          settlement: read.settlement,
          activeLeafRouteIds: read.activeLeafRouteIds,
        }),
      }),
    );
    byModule.set(path, rows);
  }
  return new Map(
    [...byModule]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([path, rows]) => [
        path,
        Object.freeze(
          rows.sort((left, right) =>
            left.queryUseSiteId < right.queryUseSiteId
              ? -1
              : left.queryUseSiteId > right.queryUseSiteId
                ? 1
                : 0,
          ),
        ),
      ]),
  );
}

/**
 * The read rows of one module whose `occurrencePath` names a read in `module`, the module NF the
 * client unit carries. The census indexes the authored module; the client views keep every
 * authored statement at its index (a mixed route file loses only import-manifest rows, an inline
 * `"use server"` site becomes an `Ident` in place and its function is appended, the generated
 * file-route manifest replaces its import in place), so a path names the same read in both, except
 * one through a lowered inline site, which leaves the tree. Such a row is dropped, not refused:
 * its read then runs unclassified and an action answers directly.
 */
export function interpretedQueryReadRowsOfModuleV1(
  rows: readonly NfQueryReadRowV1[],
  module: NormNode,
): readonly NfQueryReadRowV1[] {
  const kept = rows.filter((row) => nfQueryReadSiteV1(module, row.occurrencePath) !== undefined);
  workCount("client-executor.query-read-rows.dropped", rows.length - kept.length);
  return kept.length === rows.length ? rows : Object.freeze(kept);
}

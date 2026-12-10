import type { AdmittedCallableOccurrenceFact } from "@karst/nf-core";

import type { DerivedModule } from "./module.js";

/**
 * Exact retained-source callable facts owned by one derived module path.
 *
 * Reached callables are already represented by their own rows in
 * `admittedClosures`; cross-file closure walks may also retain those rows on a
 * consumer module. This projection selects only facts owned by `modulePath`
 * instead of rediscovering callables or combining them with projected handler
 * nodes.
 */
export function admittedCallableOccurrencesOf(
  modulePath: string,
  module: DerivedModule,
): ReadonlyMap<string, AdmittedCallableOccurrenceFact> {
  const facts = new Map<string, AdmittedCallableOccurrenceFact>();
  for (const [key, row] of module.admittedClosures) {
    if (
      row.disposition !== "retained-compiled" ||
      row.occurrence.role !== "callable" ||
      row.occurrence.owner.modulePath !== modulePath
    ) {
      continue;
    }
    facts.set(
      key,
      Object.freeze({
        occurrence: row.occurrence,
        disposition: row.disposition,
      }),
    );
  }
  return facts;
}

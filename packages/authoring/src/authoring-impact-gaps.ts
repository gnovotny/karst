import { canonicalBytewiseCompare } from "@karst/crypto";

import type {
  ImpactDeltaV1,
  ImpactGapV1,
  ImpactSideEvidenceV1,
} from "./project-authoring-contracts";

/** The flattened gap ledger of one bound side. Derived, never stored twice. */
export function impactSideGaps(side: ImpactSideEvidenceV1): readonly ImpactGapV1[] {
  return Object.freeze(
    side.coverage
      .flatMap((cell) => (cell.knowledge.precision === "unknown" ? [...cell.knowledge.gaps] : []))
      .sort((left, right) => canonicalBytewiseCompare(left.id, right.id)),
  );
}

/**
 * Resolve gap ids (by default the delta's relevant ones) back to the gap objects, out of
 * the coverage that owns them. Total: an id no cell carries is a derivation defect, so it
 * is returned as a miss rather than dropped — a silently shorter list would understate
 * what gates a change.
 */
export function resolveRelevantGaps(
  delta: ImpactDeltaV1,
  ids: Iterable<string> = delta.relevantGaps,
): {
  readonly gaps: readonly ImpactGapV1[];
  readonly unresolved: readonly string[];
} {
  const byId = new Map<string, ImpactGapV1>();
  for (const side of [delta.before, delta.after]) {
    for (const gap of impactSideGaps(side)) byId.set(gap.id, gap);
  }
  const gaps: ImpactGapV1[] = [];
  const unresolved: string[] = [];
  for (const id of ids) {
    const gap = byId.get(id);
    if (gap === undefined) unresolved.push(id);
    else gaps.push(gap);
  }
  return Object.freeze({
    gaps: Object.freeze(gaps.sort((left, right) => canonicalBytewiseCompare(left.id, right.id))),
    unresolved: Object.freeze(unresolved.sort(canonicalBytewiseCompare)),
  });
}

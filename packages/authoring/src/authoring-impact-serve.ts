/**
 * Wire projection of an impact delta — a separate named type from gate-facing
 * `ImpactDeltaV1`. With `before?:` a consumer cannot distinguish WITHHELD from
 * ABSENT. Coverage stays gate-internal; this module serves the wire value.
 */
import { canonicalBytewiseCompare } from "@karst/crypto";

import { resolveRelevantGaps } from "./authoring-impact-gaps";
import { authoredRefKey } from "./authored-ref-key";
import type { GateDiagnostic } from "./diagnostics";
import type {
  AuthoredRef,
  ImpactDeclaredLimitationV1,
  ImpactDeltaV1,
  ImpactDeltaRowV1,
  ImpactGapV1,
  ImpactModelTag,
  ImpactProviderRevisionV1,
} from "./project-authoring-contracts";

export type ServedImpactDeltaRowV1 = Omit<ImpactDeltaRowV1, "from" | "to"> & {
  readonly from: number;
  readonly to: number;
};

export interface ServedImpactDeltaV1 {
  readonly modelTag: ImpactModelTag;
  readonly provider: ImpactProviderRevisionV1;
  readonly refs: readonly AuthoredRef[];
  readonly rows: readonly ServedImpactDeltaRowV1[];
  /**
   * RESOLVED gap objects, not ids: the delta's relevant gaps plus every gap a row cites
   * in `blockingGaps`. Coverage is withheld, so this is the only place an agent can learn
   * what a cited id means; a cited id left out would gate the agent with no explanation.
   */
  readonly relevantGaps: readonly ImpactGapV1[];
  readonly declaredLimitations: readonly ImpactDeclaredLimitationV1[];
  /**
   * Served WITHOUT its inputs, so the agent cannot recompute it. That is a named trade,
   * not an oversight: its actual use is COMPARISON — measured preview and
   * apply carrying byte-identical digests — and a comparison is not a verification.
   */
  readonly evidenceDigest: string;
  readonly diagnostics: readonly GateDiagnostic[];
}

/** Copy into a stable wire order. Equality is structural; internal object identity is not served. */
function wireAuthoredRef(ref: AuthoredRef): AuthoredRef {
  switch (ref.kind) {
    case "project":
      return Object.freeze({ kind: "project" });
    case "file":
      return Object.freeze({ path: ref.path, kind: "file" });
    case "module-declaration":
      return Object.freeze({
        path: ref.path,
        declarationKind: ref.declarationKind,
        name: ref.name,
        kind: "module-declaration",
      });
    case "component-declaration":
      return Object.freeze({
        path: ref.path,
        component: ref.component,
        declarationKind: ref.declarationKind,
        name: ref.name,
        kind: "component-declaration",
      });
    case "site":
      return Object.freeze({
        owner: wireAuthoredRef(ref.owner) as typeof ref.owner,
        siteKind: ref.siteKind,
        siteId: ref.siteId,
        kind: "site",
      });
  }
}

function orphanGap(id: string): ImpactGapV1 {
  const reason = `served impact gap ${id} did not resolve against either coverage side`;
  return Object.freeze({
    id,
    subject: Object.freeze({ kind: "project" as const }),
    axis: "references" as const,
    phase: "provider" as const,
    diagnostic: Object.freeze({
      code: "KST_INTERNAL_FAULT",
      fault: "system" as const,
      message: reason,
      repair: Object.freeze({
        id: "report-system-fault",
        params: Object.freeze({ reason }),
      }),
    }),
  });
}

export function serveImpactDelta(delta: ImpactDeltaV1): ServedImpactDeltaV1 {
  const { gaps, unresolved } = resolveRelevantGaps(
    delta,
    new Set([...delta.relevantGaps, ...delta.rows.flatMap((row) => row.blockingGaps)]),
  );
  const refs: AuthoredRef[] = [];
  const refIndex = new Map<string, number>();
  const intern = (ref: AuthoredRef): number => {
    const key = authoredRefKey(ref);
    const existing = refIndex.get(key);
    if (existing !== undefined) return existing;
    const index = refs.length;
    refIndex.set(key, index);
    refs.push(wireAuthoredRef(ref));
    return index;
  };
  const rows = delta.rows.map((row): ServedImpactDeltaRowV1 =>
    Object.freeze({
      ...row,
      from: intern(row.from),
      to: intern(row.to),
    }),
  );
  // Both sides' limitations are deduped by id. The id hashes the limitation's
  // content, so equal ids denote the same declaration rather than two copies.
  const limitations = new Map<string, ImpactDeclaredLimitationV1>();
  for (const side of [delta.before, delta.after]) {
    for (const row of side.declaredLimitations) limitations.set(row.id, row);
  }
  return Object.freeze({
    modelTag: delta.modelTag,
    provider: delta.after.provider,
    refs: Object.freeze(refs),
    rows: Object.freeze(rows),
    relevantGaps: Object.freeze([
      ...gaps.map((gap) => Object.freeze({ ...gap, subject: wireAuthoredRef(gap.subject) })),
      ...unresolved.map(orphanGap),
    ]),
    declaredLimitations: Object.freeze(
      [...limitations.values()].sort((left, right) => canonicalBytewiseCompare(left.id, right.id)),
    ),
    // Named trade: the digest is served without its inputs and cannot be recomputed
    // by the agent. Its wire use is preview/apply COMPARISON, not verification.
    evidenceDigest: delta.after.evidenceDigest,
    diagnostics: delta.diagnostics,
  });
}

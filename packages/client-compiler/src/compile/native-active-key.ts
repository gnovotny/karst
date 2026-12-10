import {
  NativeSolidDataOperationsError,
  nativeSolidDataOperationsOf,
  type AdmittedNativeSolidDataOperationsArtifact,
} from "@karst/atlas";

import type {
  ManagedQueryReadPlan,
  NativeActiveKeyDeliveryInput,
  NativeActiveKeyDeliveryReadInput,
  NativeRouterQueryCensusInput,
} from "./contracts";

function refuse(at: string): never {
  throw new NativeSolidDataOperationsError("roster-disagreement", at);
}

const ownerPathOf = (slot: string): string => {
  const hash = slot.lastIndexOf("#");
  return hash < 0 ? slot : slot.slice(0, hash);
};

/**
 * The delivery row of each managed component read of the admitted artifact, with no join to the
 * census or the compiled read plans: its settlement and the leaf routes whose active view holds it.
 * Route-preload reads stay native Router calls and have none. The interpreted client's read rows
 * (`interpretedQueryReadRowsV1`) take these as they are; the artifact admission owns their roster.
 */
export function nativeActiveKeyDeliveryReadsV1(
  artifact: AdmittedNativeSolidDataOperationsArtifact,
  ownerPath?: string,
): readonly (NativeActiveKeyDeliveryReadInput & { readonly ownerId: string })[] {
  const operations = nativeSolidDataOperationsOf(artifact);
  const activeLeavesBySite = new Map<string, string[]>();
  for (const row of operations.activeView) {
    const leaves = activeLeavesBySite.get(row.queryUseSiteId) ?? [];
    leaves.push(row.leafRouteId);
    activeLeavesBySite.set(row.queryUseSiteId, leaves);
  }
  return operations.reads
    .filter(
      (read) =>
        read.settlement !== "route-preload" &&
        (ownerPath === undefined || ownerPathOf(read.ownerId) === ownerPath),
    )
    .map((read) =>
      Object.freeze({
        queryUseSiteId: read.queryUseSiteId,
        queryId: read.queryId,
        queryVersion: read.queryVersion,
        ownerRouteIds: Object.freeze([...read.ownerRouteIds]),
        settlement: read.settlement,
        activeLeafRouteIds: Object.freeze([...(activeLeavesBySite.get(read.queryUseSiteId) ?? [])]),
        ownerId: read.ownerId,
      }),
    );
}

/**
 * Project the runtime delivery rows from the one admitted native Router artifact. Source text,
 * emitted JavaScript and the earlier partial compiler lanes are not consulted.
 */
export function deriveNativeActiveKeyDelivery(input: {
  readonly artifact: AdmittedNativeSolidDataOperationsArtifact;
  readonly managedQueryReads: readonly ManagedQueryReadPlan[];
  /**
   * The admitted query census the plans came from. Plans carry no per-release field, so the
   * census's version and source reference of each read's query are checked against the artifact.
   */
  readonly censusQueries: NativeRouterQueryCensusInput["queries"];
  /** Exact owner scope for an addressed per-file compilation. Absent means the complete project. */
  readonly ownerPath?: string;
}): NativeActiveKeyDeliveryInput {
  const operations = nativeSolidDataOperationsOf(input.artifact);
  const plansBySite = new Map(
    input.managedQueryReads.map((plan) => [plan.queryUseSiteId, plan] as const),
  );
  const queriesById = new Map(operations.queries.map((query) => [query.queryId, query] as const));
  const censusById = new Map(input.censusQueries.map((query) => [query.queryId, query] as const));
  if (plansBySite.size !== input.managedQueryReads.length) {
    return refuse("active-key:duplicate-managed-read");
  }
  const reads: NativeActiveKeyDeliveryReadInput[] = nativeActiveKeyDeliveryReadsV1(
    input.artifact,
    input.ownerPath,
  ).map(({ ownerId, ...read }) => {
    const plan = plansBySite.get(read.queryUseSiteId);
    const query = queriesById.get(read.queryId);
    const census = censusById.get(read.queryId);
    if (
      plan === undefined ||
      query === undefined ||
      census === undefined ||
      plan.queryId !== read.queryId ||
      census.queryVersion !== read.queryVersion ||
      census.sourceServerReferenceId !== query.sourceServerReferenceId ||
      plan.ownerSlot !== ownerId
    ) {
      return refuse(`active-key:${read.queryUseSiteId}`);
    }
    plansBySite.delete(read.queryUseSiteId);
    return Object.freeze(read);
  });
  if (plansBySite.size !== 0) {
    return refuse(`active-key:${plansBySite.keys().next().value as string}`);
  }
  return Object.freeze({
    revision: 1 as const,
    reads: Object.freeze(reads),
  });
}

export function attachNativeActiveKeyDelivery(
  plans: readonly ManagedQueryReadPlan[],
  delivery: NativeActiveKeyDeliveryInput,
): readonly ManagedQueryReadPlan[] {
  const deliveryBySite = new Map(
    delivery.reads.map((read) => [read.queryUseSiteId, read] as const),
  );
  const attached = plans.map((plan) => {
    const row = deliveryBySite.get(plan.queryUseSiteId);
    if (row === undefined || row.queryId !== plan.queryId) {
      return refuse(`active-key:${plan.queryUseSiteId}`);
    }
    deliveryBySite.delete(plan.queryUseSiteId);
    return Object.freeze({
      ...plan,
      delivery: Object.freeze({
        settlement: row.settlement,
        activeLeafRouteIds: row.activeLeafRouteIds,
      }),
    });
  });
  if (deliveryBySite.size !== 0) {
    return refuse(`active-key:${deliveryBySite.keys().next().value as string}`);
  }
  return Object.freeze(attached);
}

import {
  NativeSolidDataOperationsError,
  nativeServerIdentitiesV1,
  nativeSolidDataOperationsOf,
  type AdmittedNativeSolidDataOperationsArtifact,
} from "@karst/atlas";

import type { NativeActiveKeyDeliveryInput, NativeSingleFlightPublicationPlan } from "./contracts";

function refuse(at: string): never {
  throw new NativeSolidDataOperationsError("roster-disagreement", at);
}

/**
 * The client single-flight publication: the Router slot and, for a file-routes Router, the entry
 * that renders it. The roster it installs with is per-release data (`nativeServerIdentitiesV1`),
 * which the compiler cross-checks here against the active-key delivery derived from the same
 * admitted native Router artifact; neither side rediscovers a roster from source, emitted
 * JavaScript, Router cache state, or runtime arguments.
 */
export function deriveNativeSingleFlightPublication(input: {
  readonly artifact: AdmittedNativeSolidDataOperationsArtifact;
  readonly activeKeyDelivery: NativeActiveKeyDeliveryInput;
  readonly routerSlot: string;
  /** The authored entry that renders a file-routes Router. */
  readonly renderedBy?: string;
}): NativeSingleFlightPublicationPlan {
  if (
    input.routerSlot.length === 0 ||
    input.renderedBy === "" ||
    input.renderedBy === input.routerSlot
  ) {
    return refuse("single-flight:router-slot");
  }
  const operations = nativeSolidDataOperationsOf(input.artifact);
  const deliveryBySite = new Map(
    input.activeKeyDelivery.reads.map((row) => [row.queryUseSiteId, row] as const),
  );
  if (
    input.activeKeyDelivery.revision !== 1 ||
    deliveryBySite.size !== input.activeKeyDelivery.reads.length
  )
    return refuse("single-flight:active-key-delivery");

  const readsBySite = new Map(operations.reads.map((row) => [row.queryUseSiteId, row] as const));
  for (const route of nativeServerIdentitiesV1(operations).routes) {
    for (const active of route.reads) {
      if (active.settlement !== "active-key") continue;
      const read = readsBySite.get(active.queryUseSiteId)!;
      const delivery = deliveryBySite.get(active.queryUseSiteId);
      if (
        delivery === undefined ||
        delivery.queryId !== active.queryId ||
        delivery.queryVersion !== active.queryVersion ||
        JSON.stringify(delivery.ownerRouteIds) !== JSON.stringify(read.ownerRouteIds) ||
        delivery.settlement !== active.settlement ||
        !delivery.activeLeafRouteIds.includes(route.leafRouteId)
      )
        return refuse(`single-flight:${active.queryUseSiteId}`);
    }
  }

  for (const read of operations.reads) {
    const delivery = deliveryBySite.get(read.queryUseSiteId);
    if (read.settlement === "route-preload") {
      if (delivery !== undefined) return refuse(`single-flight:${read.queryUseSiteId}`);
      continue;
    }
    if (
      delivery === undefined ||
      delivery.queryId !== read.queryId ||
      delivery.queryVersion !== read.queryVersion ||
      JSON.stringify(delivery.ownerRouteIds) !== JSON.stringify(read.ownerRouteIds) ||
      delivery.settlement !== read.settlement
    )
      return refuse(`single-flight:${read.queryUseSiteId}`);
    deliveryBySite.delete(read.queryUseSiteId);
  }
  if (deliveryBySite.size !== 0) {
    return refuse(`single-flight:${deliveryBySite.keys().next().value as string}`);
  }

  return Object.freeze({
    revision: 2 as const,
    routerSlot: input.routerSlot,
    ...(input.renderedBy === undefined ? {} : { renderedBy: input.renderedBy }),
  });
}

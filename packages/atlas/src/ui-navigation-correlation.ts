/**
 * Navigation correlation for levelled documents. Pure per-mount rules the host embeds and the
 * browser mirrors: intent order, level issue, adoption, conditional settlement and route receipts.
 * It holds no image, scope or matcher authority; callers pass the host-selected destination.
 */
import {
  UiDeliveryProtocolErrorV1,
  type UiConfirmedRouteV1,
  type UiDeliveryOpenV1,
  type UiDeliveryRouteV1,
  type UiDeliveryUrlV1,
  type UiNavigationAdmissionV1,
  type UiNavigationIntentV1,
  type UiRouteLevelTargetV1,
  type UiRouteReceiptResultV1,
  type UiRouteReceiptV1,
} from "./ui-delivery-protocol";
import { uiRouteLevelFrameAddressV1 } from "./ui-plan";

/** The host's validated destination for one intent: exact image, scope, matched leaf and server levels. */
export interface UiNavigationDestinationV1 {
  readonly releaseImageId: string;
  readonly versionId: string;
  /**
   * Opaque scope key the host derives from its own lease `QueryScopeId` (the lease's
   * `clientScopeEpoch`). Never read from a browser claim.
   */
  readonly clientScopeEpoch: string;
  readonly route: UiDeliveryRouteV1;
  readonly levels: readonly UiRouteLevelTargetV1[];
}
export type UiNavigationSettleOutcomeV1 = "complete" | "released" | "terminal" | "superseded";
export type UiNavigationSettleResultV1 =
  | { readonly kind: "settled"; readonly outcome: UiNavigationSettleOutcomeV1 }
  | { readonly kind: "refused"; readonly reason: "superseded" | "unknown" };
export type UiNavigationIssueResultV1 =
  | { readonly kind: "issued"; readonly epoch: number; readonly target: UiRouteLevelTargetV1 }
  | { readonly kind: "refused"; readonly reason: "superseded" | "target" | "budget" };

/**
 * Issues of one destination level per epoch, counting an adoption: the browser's first issue plus
 * its at most three re-issues after host supersession. A further issue refuses `budget`, so
 * release/re-issue churn cannot grow retired entries (and their reads) without bound in one epoch.
 */
export const UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1 = 4;

interface Delivery {
  epoch: number;
  readonly releaseImageId: string;
  readonly clientScopeEpoch: string;
  readonly target: UiRouteLevelTargetV1;
  state: "issued" | "complete" | "retired";
}

function sameTarget(left: UiRouteLevelTargetV1, right: UiRouteLevelTargetV1): boolean {
  return (
    uiRouteLevelFrameAddressV1(left) === uiRouteLevelFrameAddressV1(right) &&
    left.routeId === right.routeId &&
    JSON.stringify(left.params) === JSON.stringify(right.params) &&
    JSON.stringify(left.search) === JSON.stringify(right.search)
  );
}
function sameUrl(left: UiDeliveryUrlV1, right: UiDeliveryUrlV1): boolean {
  return left.pathname === right.pathname && left.search === right.search;
}

export class UiNavigationCorrelationV1 {
  #epoch = 0;
  #destination: (UiNavigationDestinationV1 & { readonly url: UiDeliveryUrlV1 }) | undefined;
  #confirmed: UiConfirmedRouteV1;
  #confirmation: Extract<UiRouteReceiptResultV1, { kind: "route-confirmed" }> | undefined;
  readonly #deliveries = new Map<string, Delivery>();
  /** Issues per level route id in the current epoch; reset by each accepted intent. */
  readonly #issues = new Map<string, number>();

  /** Starts from the bootstrap document, the first browser-confirmed completed route. */
  constructor(bootstrap: UiConfirmedRouteV1) {
    this.#confirmed = bootstrap;
  }

  get epoch(): number {
    return this.#epoch;
  }
  /** The exact recovery target. Only an accepted receipt for the current epoch moves it. */
  get confirmed(): UiConfirmedRouteV1 {
    return this.#confirmed;
  }

  /** A delivery may still write output or settle only while it belongs to the current epoch. */
  isCurrent(deliveryId: string): boolean {
    const delivery = this.#deliveries.get(deliveryId);
    return delivery !== undefined && delivery.state !== "retired" && delivery.epoch === this.#epoch;
  }

  accept(
    intent: UiNavigationIntentV1,
    destination: UiNavigationDestinationV1,
  ): Readonly<{ admission: UiNavigationAdmissionV1; retired: readonly string[] }> {
    const refused = (reason: "superseded" | "adoption") =>
      Object.freeze({
        retired: Object.freeze([]),
        admission: Object.freeze({
          revision: 1 as const,
          kind: "navigation-refused" as const,
          epoch: intent.epoch,
          reason,
        }),
      });
    if (intent.epoch <= this.#epoch) return refused("superseded");
    if (destination.route.routeId === null)
      throw new UiDeliveryProtocolErrorV1("identity", "destination.route");
    // An adopted delivery is older, unretired (in flight or already complete), on the same
    // image and host scope, and targets one of the destination's levels exactly once.
    const adoptedTargets: UiRouteLevelTargetV1[] = [];
    for (const id of intent.adopt) {
      const delivery = this.#deliveries.get(id);
      if (
        delivery === undefined ||
        delivery.state === "retired" ||
        delivery.epoch >= intent.epoch ||
        delivery.releaseImageId !== destination.releaseImageId ||
        delivery.clientScopeEpoch !== destination.clientScopeEpoch ||
        !destination.levels.some((level) => sameTarget(level, delivery.target)) ||
        adoptedTargets.some((target) => sameTarget(target, delivery.target))
      )
        return refused("adoption");
      adoptedTargets.push(delivery.target);
    }
    const retired: string[] = [];
    for (const [id, delivery] of this.#deliveries) {
      if (intent.adopt.includes(id)) delivery.epoch = intent.epoch;
      else if (delivery.state === "issued") {
        delivery.state = "retired";
        retired.push(id);
      } else this.#deliveries.delete(id);
    }
    this.#epoch = intent.epoch;
    this.#destination = Object.freeze({ ...destination, url: intent.url });
    this.#issues.clear();
    for (const target of adoptedTargets) this.#issues.set(target.routeId, 1);
    return Object.freeze({
      retired: Object.freeze(retired),
      admission: Object.freeze({
        revision: 1 as const,
        kind: "navigation-accepted" as const,
        epoch: intent.epoch,
        releaseImageId: destination.releaseImageId,
        versionId: destination.versionId,
        route: destination.route,
        clientScopeEpoch: destination.clientScopeEpoch,
        levels: destination.levels,
        adopted: intent.adopt,
      }),
    });
  }

  /** Revoke an unconfirmed epoch without moving its order or the last confirmed route. */
  cancel(epoch: number): boolean {
    if (
      epoch !== this.#epoch ||
      this.#destination === undefined ||
      this.#confirmation?.epoch === epoch
    )
      return false;
    this.#destination = undefined;
    for (const delivery of this.#deliveries.values()) {
      if (delivery.epoch === epoch) delivery.state = "retired";
    }
    return true;
  }

  issue(
    deliveryId: string,
    request: Readonly<{ epoch: number; routeId: string }>,
  ): UiNavigationIssueResultV1 {
    const destination = this.#destination;
    if (destination === undefined || request.epoch !== this.#epoch)
      return Object.freeze({ kind: "refused", reason: "superseded" });
    const target = destination.levels.find((level) => level.routeId === request.routeId);
    if (
      target === undefined ||
      this.#deliveries.has(deliveryId) ||
      [...this.#deliveries.values()].some(
        (delivery) =>
          delivery.epoch === this.#epoch &&
          delivery.state !== "retired" &&
          sameTarget(delivery.target, target),
      )
    ) {
      return Object.freeze({ kind: "refused", reason: "target" });
    }
    const issues = this.#issues.get(target.routeId) ?? 0;
    if (issues >= UI_NAVIGATION_LEVEL_ISSUES_PER_EPOCH_V1)
      return Object.freeze({ kind: "refused", reason: "budget" });
    this.#issues.set(target.routeId, issues + 1);
    this.#deliveries.set(deliveryId, {
      epoch: this.#epoch,
      releaseImageId: destination.releaseImageId,
      clientScopeEpoch: destination.clientScopeEpoch,
      target,
      state: "issued",
    });
    return Object.freeze({ kind: "issued", epoch: this.#epoch, target });
  }

  settle(deliveryId: string, outcome: UiNavigationSettleOutcomeV1): UiNavigationSettleResultV1 {
    const delivery = this.#deliveries.get(deliveryId);
    if (delivery === undefined) return Object.freeze({ kind: "refused", reason: "unknown" });
    if (outcome === "complete") {
      if (delivery.state === "complete" && delivery.epoch === this.#epoch)
        return Object.freeze({ kind: "settled", outcome });
      if (delivery.state !== "issued" || delivery.epoch !== this.#epoch)
        return Object.freeze({ kind: "refused", reason: "superseded" });
      delivery.state = "complete";
      return Object.freeze({ kind: "settled", outcome });
    }
    delivery.state = "retired";
    return Object.freeze({ kind: "settled", outcome });
  }

  receipt(receipt: UiRouteReceiptV1): UiRouteReceiptResultV1 {
    const refused = (reason: "superseded" | "incomplete" | "mismatch"): UiRouteReceiptResultV1 =>
      Object.freeze({ revision: 1, kind: "route-receipt-refused", epoch: receipt.epoch, reason });
    const confirmation = this.#confirmation;
    if (confirmation?.epoch === receipt.epoch) {
      return receipt.releaseImageId === confirmation.route.releaseImageId &&
        sameUrl(receipt.url, confirmation.route.url)
        ? confirmation
        : refused("mismatch");
    }
    const destination = this.#destination;
    if (destination === undefined || receipt.epoch !== this.#epoch) return refused("superseded");
    if (
      receipt.releaseImageId !== destination.releaseImageId ||
      !sameUrl(receipt.url, destination.url)
    )
      return refused("mismatch");
    // A level released or superseded within the epoch and then re-issued leaves a retired entry.
    // The receipt names exactly the epoch's unretired deliveries, and each must be complete. Levels
    // Router retained (unchanged args) are never issued, so the host cannot require every level.
    const owned = [...this.#deliveries].filter(
      ([, delivery]) => delivery.epoch === receipt.epoch && delivery.state !== "retired",
    );
    if (
      owned.length !== receipt.deliveries.length ||
      owned.some(
        ([id, delivery]) => delivery.state !== "complete" || !receipt.deliveries.includes(id),
      )
    )
      return refused("incomplete");
    this.#confirmed = Object.freeze({
      url: destination.url,
      releaseImageId: destination.releaseImageId,
      versionId: destination.versionId,
    });
    this.#confirmation = Object.freeze({
      revision: 1,
      kind: "route-confirmed",
      epoch: receipt.epoch,
      route: this.#confirmed,
    });
    return this.#confirmation;
  }
}

/**
 * Browser check of a level delivery-open against the accepted attempt that issued it; an adopted
 * delivery keeps its issuing epoch and route. KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY `identity` otherwise.
 */
export function checkUiNavigationOpenV1(
  open: UiDeliveryOpenV1,
  attempt: Readonly<{
    admission: Extract<UiNavigationAdmissionV1, { kind: "navigation-accepted" }>;
    target: UiRouteLevelTargetV1;
  }>,
): void {
  const { admission } = attempt;
  const navigation = open.navigation;
  if (navigation === null || navigation.epoch !== admission.epoch)
    throw new UiDeliveryProtocolErrorV1("identity", "navigation.epoch");
  if (open.releaseImageId !== admission.releaseImageId || open.versionId !== admission.versionId) {
    throw new UiDeliveryProtocolErrorV1("identity", "releaseImageId");
  }
  if (open.clientScopeEpoch !== admission.clientScopeEpoch)
    throw new UiDeliveryProtocolErrorV1("identity", "clientScopeEpoch");
  if (
    open.route.pathname !== admission.route.pathname ||
    open.route.search !== admission.route.search ||
    open.route.routeId !== admission.route.routeId
  )
    throw new UiDeliveryProtocolErrorV1("identity", "route");
  if (
    !sameTarget(navigation.target, attempt.target) ||
    !admission.levels.some((level) => sameTarget(level, navigation.target)) ||
    open.targetFrameId !== uiRouteLevelFrameAddressV1(attempt.target)
  ) {
    throw new UiDeliveryProtocolErrorV1("identity", "navigation.target");
  }
}

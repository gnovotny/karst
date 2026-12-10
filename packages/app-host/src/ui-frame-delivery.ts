/** Host-owned mounted Frame and one bounded, ordered native delivery. */

import { createRouter, type RouteDefinition } from "@solidjs/router";
import { hashCanonicalId, randomToken } from "@karst/crypto";
import {
  boundNativeSolidDataOperationsOf,
  nativeSolidDataOperationsEntryDigestV1,
  encodeAuthoredSiteRef,
  encodeUiDeliveryLineV1,
  NATIVE_ROUTE_ID_INFO_KEY,
  NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
  UI_DELIVERY_BOUNDS_V1,
  UI_NATIVE_FRAME_ROOT_ID_V1,
  UiDeliveryTranscriptV1,
  UiNavigationCorrelationV1,
  uiDeliveryPayloadHashV1,
  uiRouteLevelFrameAddressV1,
  uiRouteLevelFrameIdV1,
  uiRoutesStreamableV1,
  type NativeRouterOutput,
  type UiDeliveryClientModuleV1,
  type UiDeliveryFrameV1,
  type UiDeliveryNativeKindV1,
  type UiDeliveryRouteV1,
  type UiDeliveryUrlV1,
  type UiNavigationAdmissionV1,
  type UiPromotionDiscardResultV1,
  type UiJsonValueV1,
  type UiPlanV1,
  type UiRouteLevelTargetV1,
  type UiRouteReceiptResultV1,
} from "@karst/atlas";
import type { ChangeCursor } from "@karst/server-operation/query";

import type { HostRequest, HostResponse } from "./http-exchange.js";
import { readBoundedBody } from "./json-body.js";
import type { PinnedVersion } from "./serving-state.js";
import { selectedArtifactExecutionSlotOf } from "./selected-artifact-admission.js";
import type { AnonymousSessionIncarnation } from "./server-operation-transport.js";
import type { UiBootstrapHost } from "./ui-bootstrap.js";
import { uiBootstrapReloadTargetUnavailable } from "./ui-bootstrap-protocol.js";
import { UiBootstrapLease, type UiBootstrapScopeSource } from "./ui-bootstrap-lease.js";
import { atRequestSession, type CtxMe } from "./me-stage.js";
import type {
  UiDeliveryHostAttachResultV1,
  UiDeliveryHostAttachV1,
  UiDeliveryHostIssueResultV1,
  UiDeliveryHostIssueV1,
  UiDeliveryHostOpenV1,
  UiDeliveryHostSettleV1,
  UiDeliveryHostSettleResultV1,
  UiDeliveryHostRetireV1,
  UiDeliveryHostRecoverV1,
  UiDeliveryHostNavigateV1,
  UiDeliveryHostRouteReceiptV1,
  UiDeliveryHostHandoffV1,
  UiDeliveryHostReserveResultV1,
  UiDeliveryHostDiscardPromotionV1,
} from "./ui-delivery-host-protocol.js";
import {
  isUiDeliveryHostPathname,
  ownUiDeliveryHostRequestV1,
  uiDeliveryHostRequestBytesV1,
  UI_DELIVERY_HOST_PATHS_V1,
} from "./ui-delivery-host-protocol.js";
import type { UiFrameRenderPortV1 } from "./ui-render-port.js";

type Cursor = UiDeliveryHostAttachV1["cursor"];
type Route = Readonly<{ pathname: string; search: string; routeId: string | null }>;
/** A disconnected browser may lose its explicit retire; active mounts renew this on issue. */
const UI_MOUNT_IDLE_MS = 60 * 60 * 1_000;
/** The host copy of the accepted destination of the ledger's current epoch. */
interface Attempt {
  readonly epoch: number;
  readonly releaseImageId: PinnedVersion["releaseImageId"];
  readonly clientScopeEpoch: string;
  /** Scope object of the mount's navigation lease; every level lease must hold this same scope. */
  readonly scope: UiBootstrapLease["scope"];
  readonly route: UiDeliveryRouteV1;
  /** Absolute destination URL the level renders match against. */
  readonly url: string;
}
interface Mount {
  readonly id: string;
  readonly browserClientId: string;
  pinned: PinnedVersion;
  pinId: string;
  /** Current destination: the bootstrap document, then each accepted navigation. */
  url: string;
  route: Route;
  readonly origin: string;
  /** Per-mount navigation ledger: intent order, level issue, adoption, conditional settle and receipts. */
  readonly navigation: UiNavigationCorrelationV1;
  attempt?: Attempt;
  /**
   * Holds the mount's navigation query scope (and so its opaque `clientScopeEpoch`) for as long as
   * the mount navigates on this image, so every level lease of an attempt and every adoption
   * compares one host-minted scope key.
   */
  scopeLease?: UiBootstrapLease;
  readonly session: AnonymousSessionIncarnation | undefined;
  /**
   * The user the bootstrap lease captured, every frame of this mount renders as them. Each request
   * that states that user moves this to its session (`handle`).
   */
  me: CtxMe | null;
  /** Durable correlation claims made through this exact browser mount. */
  readonly coverageOwners: Map<string, AnonymousSessionIncarnation>;
  readonly durableOutcomes: Map<string, Readonly<{ imageId: string; at: number }>>;
  readonly pendingTokens: Map<string, number>;
  pendingOperations: number;
  cursor: Cursor;
  idleExpires?: ReturnType<typeof setTimeout>;
  recovery?: Readonly<{ pinned: PinnedVersion; expires: ReturnType<typeof setTimeout> }>;
  /**
   * A levelled promotion attempt (`epoch`) re-rendering the current destination under the
   * successor `pinned`. Its own pin and scope lease hold B until the attempt's route receipt commits
   * B as the mount's image, or a newer intent, handoff or retirement releases them.
   */
  promotion?: Readonly<{
    epoch: number;
    pinned: PinnedVersion;
    cursor: Cursor;
    scope: UiBootstrapLease;
  }>;
  pendingPromotion?: Readonly<{ epoch: number; release(): void }>;
  discardedPromotionEpoch?: number;
  turn: Promise<void>;
  version: number;
  retired: boolean;
}
interface Delivery {
  readonly id: string;
  readonly servingPinId: string;
  readonly pinned: PinnedVersion;
  readonly cursor: Cursor;
  readonly predecessorImageId: PinnedVersion["releaseImageId"];
  readonly predecessorVersionId: string;
  readonly predecessorPinId: string;
  pinnedTransferred: boolean;
  releaseTurn?: () => void;
  readonly mount: Mount;
  readonly abort: AbortController;
  readonly expires: ReturnType<typeof setTimeout>;
  lease?: UiBootstrapLease;
  /** One server route level of an accepted navigation; undefined for whole-root refresh/promotion. */
  readonly navigation?: Readonly<{ attempt: Attempt; target: UiRouteLevelTargetV1 }>;
  /** Host `open()` began producing this response. Browser application is never observed here. */
  opened: boolean;
  finished: boolean;
  producedComplete: boolean;
  superseded: boolean;
}

export interface UiFrameDeliveryHostOptions {
  readonly tenantId: string;
  readonly bootstrap: UiBootstrapHost;
  readonly serving: {
    pinImage(releaseImageId: PinnedVersion["releaseImageId"]): PinnedVersion;
    releaseImageIdFor(versionId: string): PinnedVersion["releaseImageId"] | undefined;
  };
  scopeSource(pinned: PinnedVersion): UiBootstrapScopeSource;
  retainPending(releaseImageId: PinnedVersion["releaseImageId"], handle: string): () => void;
  readonly renderPort: UiFrameRenderPortV1;
  /** Journal head accepted before rendering. Null only when the plan has no managed reads. */
  acceptHead(pinned: PinnedVersion): Promise<ChangeCursor | null>;
}

function fresh(prefix: string): string {
  return `${prefix}${randomToken(16, "hex")}`;
}
function refused(reason: string): UiDeliveryHostIssueResultV1 {
  return Object.freeze({ revision: 1, kind: "refused", reason });
}
function clientModules(pinned: PinnedVersion): readonly UiDeliveryClientModuleV1[] {
  const plan = pinned.selected?.uiPlan?.plan;
  if (plan === undefined || plan.browserEntryKey === undefined)
    throw new Error("S4 browser entry is unavailable");
  const digests = new Map(
    plan.modules
      .filter((module) => module.side === "client")
      .map((module) => [module.entryKey, module.digest]),
  );
  const selected = new Map<string, UiDeliveryClientModuleV1>();
  const add = (entryKey: string, exportName: string): void => {
    const digest = digests.get(entryKey);
    if (digest === undefined) throw new Error("S4 client module is outside the plan");
    selected.set(`${entryKey}\0${exportName}`, Object.freeze({ entryKey, digest, exportName }));
  };
  // Include every permitted client module, including transitive authored dependencies without a
  // direct island export. The marker is an identity row, never an import request.
  for (const module of plan.modules) if (module.side === "client") add(module.entryKey, "*");
  add(plan.browserEntryKey, "default");
  if (plan.entry.client !== null) add(plan.entry.client.entryKey, plan.entry.client.exportName);
  for (const site of plan.sites)
    if (site.client !== null) add(site.client.entryKey, site.client.exportName);
  return Object.freeze(
    [...selected.values()].sort((a, b) =>
      `${a.entryKey}\0${a.exportName}`.localeCompare(`${b.entryKey}\0${b.exportName}`),
    ),
  );
}

function nativeDataDigest(pinned: PinnedVersion): string {
  const plan = pinned.selected?.uiPlan?.plan;
  const layout =
    pinned.selected === undefined
      ? undefined
      : selectedArtifactExecutionSlotOf(pinned.selected)?.layout;
  const bytes = layout?.find(
    (entry) => entry.key === NATIVE_SOLID_DATA_OPERATIONS_ENTRY_KEY,
  )?.bytes;
  if (
    plan === undefined ||
    bytes === undefined ||
    nativeSolidDataOperationsEntryDigestV1(bytes) !== plan.nativeDataDigest
  ) {
    throw new Error("S4 native action roster differs from admitted image");
  }
  return plan.nativeDataDigest;
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Raised into a producer whose output right was revoked; nothing after it reaches the response. */
class UiDeliveryRevoked extends Error {
  constructor() {
    super("UI delivery output was revoked");
    this.name = "UiDeliveryRevoked";
  }
}

type Destination =
  | {
      readonly kind: "matched";
      readonly route: UiDeliveryRouteV1;
      readonly levels: readonly UiRouteLevelTargetV1[];
      /** Server levels whose route declares a search schema: their args need its validated output. */
      readonly search: readonly string[];
    }
  | { readonly kind: "unmatched" | "unsupported" };

/** Level search output as the recovery target carries it: canonical JSON (sorted keys) within 8 KiB. */
function canonicalSearch(value: unknown, depth = 0): { readonly value: UiJsonValueV1 } | undefined {
  const canonical = (item: unknown, level: number): UiJsonValueV1 | undefined => {
    if (level > 32) return undefined;
    if (item === null || typeof item === "string" || typeof item === "boolean") return item;
    if (typeof item === "number") return Number.isFinite(item) ? item : undefined;
    if (Array.isArray(item)) {
      const items = item.map((entry) => canonical(entry, level + 1));
      return items.some((entry) => entry === undefined)
        ? undefined
        : Object.freeze(items as UiJsonValueV1[]);
    }
    if (typeof item !== "object") return undefined;
    const out: Record<string, UiJsonValueV1> = {};
    for (const key of Object.keys(item).sort()) {
      const entry = canonical((item as Record<string, unknown>)[key], level + 1);
      if (entry === undefined) return undefined;
      out[key] = entry;
    }
    return Object.freeze(out);
  };
  const result = canonical(value, depth);
  return result === undefined || JSON.stringify(result).length > 8 * 1024
    ? undefined
    : { value: result };
}

/**
 * The selected image's own Router matcher over its sealed native route tree (the same construction
 * native single-flight uses). Routes are immutable per image, so one Router serves every match.
 * It matches exactly as the image's Router does for a streamable plan (`uiRoutesStreamableV1`): the
 * generated Router config is `{ routes }` (no authorable `base`, so both use ""), and a project with
 * authored `matchFilters` never reaches this matcher (navigate answers `unsupported`).
 */
const ROUTERS = new WeakMap<
  NativeRouterOutput,
  Readonly<{
    match(url: string): readonly Readonly<{
      params: Readonly<Record<string, unknown>>;
      info?: Readonly<Record<string, unknown>>;
    }>[];
  }>
>();
function imageRouter(router: NativeRouterOutput) {
  let selected = ROUTERS.get(router);
  if (selected === undefined) {
    const routes = new Map(router.routes.map((route) => [route.routeId, route] as const));
    const definition = (routeId: string): RouteDefinition => {
      const route = routes.get(routeId);
      if (route === undefined) throw new Error("admitted native route tree is incomplete");
      return Object.freeze({
        path: route.pathContract,
        info: Object.freeze({ [NATIVE_ROUTE_ID_INFO_KEY]: route.routeId }),
        ...(route.children.length === 0
          ? {}
          : { children: Object.freeze(route.children.map(definition)) }),
      });
    };
    selected = createRouter({ routes: Object.freeze([definition(router.rootRouteId)]) });
    ROUTERS.set(router, selected);
  }
  return selected;
}

/**
 * Validate a browser URL against the exact admitted image: Router's own match over the sealed
 * native tree selects the leaf and each level's params; the plan's route facts select which levels
 * render on the server. The URL is intent only; nothing here reads a browser claim of route,
 * image, scope or target.
 */
function destinationOf(pinned: PinnedVersion, plan: UiPlanV1, url: UiDeliveryUrlV1): Destination {
  const rows = plan.routes;
  const bound = pinned.selected?.nativeSolidDataOperations;
  if (rows === undefined || bound === undefined) return { kind: "unsupported" };
  let matches;
  try {
    matches = imageRouter(boundNativeSolidDataOperationsOf(bound).operations.router).match(
      url.pathname,
    );
  } catch {
    return { kind: "unsupported" };
  }
  if (matches.length === 0) return { kind: "unmatched" };
  const levels: UiRouteLevelTargetV1[] = [];
  const search: string[] = [];
  let leaf: string | undefined;
  for (const match of matches) {
    const routeId = match.info?.[NATIVE_ROUTE_ID_INFO_KEY];
    const row =
      typeof routeId === "string" ? rows.find((route) => route.routeId === routeId) : undefined;
    if (row === undefined) return { kind: "unsupported" };
    leaf = row.routeId;
    // No level streams whose component no plan site owns.
    if (row.render === "unbound") return { kind: "unsupported" };
    if (row.render !== "server") continue;
    // A declared search schema is authored code: the image's Worker validates it (navigate).
    if (row.search) search.push(row.routeId);
    const names = Object.keys(match.params)
      .filter((name) => typeof match.params[name] === "string")
      .sort();
    if (names.some((name) => !row.params.includes(name))) return { kind: "unsupported" };
    const params: Record<string, string> = {};
    for (const name of names) params[name] = match.params[name] as string;
    levels.push(
      Object.freeze({
        routeId: row.routeId,
        frameId: uiRouteLevelFrameIdV1(row.routeId),
        params: Object.freeze(params),
      }),
    );
  }
  return {
    kind: "matched",
    route: Object.freeze({ ...url, routeId: leaf! }),
    levels: Object.freeze(levels),
    search: Object.freeze(search),
  };
}
function refKey(ref: Parameters<typeof encodeAuthoredSiteRef>[0]): string {
  return Buffer.from(encodeAuthoredSiteRef(ref)).toString("base64");
}
function stylesheetIdentity(
  pinned: PinnedVersion,
): readonly Readonly<{ path: string; contentId: string; bytes: string }>[] {
  const layout =
    pinned.selected === undefined
      ? undefined
      : selectedArtifactExecutionSlotOf(pinned.selected)?.layout;
  if (layout === undefined) throw new Error("selected asset layout unavailable");
  return Object.freeze(
    (pinned.artifact.assets ?? [])
      .filter((asset) => asset.contentType === "text/css")
      .map((asset) => {
        const bytes = layout.find((entry) => entry.key === `assets/${asset.path}`)?.bytes;
        if (bytes === undefined) throw new Error("selected stylesheet bytes unavailable");
        return Object.freeze({
          path: asset.path,
          contentId: asset.contentId,
          bytes: Buffer.from(bytes).toString("base64"),
        });
      })
      .sort((a, b) => a.path.localeCompare(b.path)),
  );
}
function eligibleSuccessor(
  previous: PinnedVersion,
  next: PinnedVersion,
  proof: NonNullable<
    Extract<UiDeliveryHostIssueV1["trigger"], { kind: "promotion" }>["promotionProof"]
  >,
): boolean {
  const a = previous.selected?.uiPlan?.plan;
  const b = next.selected?.uiPlan?.plan;
  if (
    a === undefined ||
    b === undefined ||
    a.entry.client !== null ||
    b.entry.client !== null ||
    a.browserEntryKey === undefined ||
    b.browserEntryKey === undefined ||
    a.sourceRosterId !== proof.previousRosterId ||
    b.sourceRosterId !== proof.nextRosterId ||
    proof.stylesheetEqual !== true ||
    a.browserEntryKey !== b.browserEntryKey
  )
    return false;
  if (
    !same(clientModules(previous), clientModules(next)) ||
    !same(stylesheetIdentity(previous), stylesheetIdentity(next))
  )
    return false;
  const islandTopology = (plan: typeof a) => ({
    clients: plan.sites
      .filter((site) => site.placement === "client")
      .map((site) => ({
        ref: site.site,
        initial: site.initial,
        client: site.client,
        recovery: site.recovery,
        errorOwner: site.errorOwner,
      })),
    slots: plan.slots.map((slot) => ({
      site: slot.site,
      parent: slot.parent,
      component: slot.component,
      occurrence: slot.occurrence,
      inputs: slot.inputs,
      key: slot.key,
      entityKey: slot.entityKey ?? null,
    })),
  });
  if (!same(islandTopology(a), islandTopology(b))) return false;
  const previousSites = a.sites.filter((site) => site.placement === "server");
  const nextSites = new Map(
    b.sites.filter((site) => site.placement === "server").map((site) => [refKey(site.site), site]),
  );
  const corresponding = new Map<string, string>();
  const usedNext = new Set<string>();
  for (const pair of proof.correspondingServerSites) {
    const from = refKey(pair.previous);
    const to = refKey(pair.next);
    if (corresponding.has(from) || usedNext.has(to)) return false;
    corresponding.set(from, to);
    usedNext.add(to);
  }
  if (corresponding.size !== previousSites.length || usedNext.size !== nextSites.size) return false;
  return previousSites.every((site) => {
    const to = corresponding.get(refKey(site.site));
    return to !== undefined && nextSites.has(to);
  });
}

/** The browser never addresses this class directly; gateway bearer routes carry only issued IDs. */
export class UiFrameDeliveryHost {
  readonly #options: UiFrameDeliveryHostOptions;
  readonly #mounts = new Map<string, Mount>();
  readonly #deliveries = new Map<string, Delivery>();
  readonly #settlements = new Map<
    string,
    Readonly<{
      outcome: UiDeliveryHostSettleV1["outcome"] | null;
      result: UiDeliveryHostSettleResultV1;
      at: number;
      mountId: string;
      predecessorImageId: PinnedVersion["releaseImageId"];
      predecessorVersionId: string;
      /** A route level: its recovery target is the mount's last confirmed route, URL and image. */
      level: boolean;
    }>
  >();

  constructor(options: UiFrameDeliveryHostOptions) {
    this.#options = options;
  }

  attach(request: UiDeliveryHostAttachV1, me: CtxMe | null = null): UiDeliveryHostAttachResultV1 {
    const document = this.#options.bootstrap.mountedDocument(request.attemptId);
    const lease = document?.lease;
    if (
      lease === undefined ||
      document === undefined ||
      lease.versionId !== request.versionId ||
      lease.releaseImageId !== request.releaseImageId ||
      document.url !== request.url ||
      lease.pinned.selected?.uiPlan?.plan.entry.client !== null ||
      lease.pinned.selected?.uiPlan?.plan.browserEntryKey === undefined
    ) {
      return Object.freeze({ revision: 1, kind: "refused", reason: "bootstrap-mount-unavailable" });
    }
    let pinned: PinnedVersion | undefined;
    try {
      pinned = lease.pinExact();
      clientModules(pinned);
      nativeDataDigest(pinned);
    } catch {
      pinned?.release();
      return Object.freeze({ revision: 1, kind: "refused", reason: "exact-image-unavailable" });
    }
    const mount: Mount = {
      id: fresh("udm1_"),
      browserClientId: request.browserClientId,
      pinned,
      pinId: fresh("usp1_"),
      url: document.url,
      route: document.route,
      origin: new URL(document.url).origin,
      // The bootstrap document is the first browser-confirmed completed route.
      navigation: new UiNavigationCorrelationV1(
        Object.freeze({
          url: Object.freeze({ pathname: document.route.pathname, search: document.route.search }),
          releaseImageId: lease.releaseImageId,
          versionId: lease.versionId,
        }),
      ),
      session: lease.session,
      me: atRequestSession(lease.me, me),
      coverageOwners: new Map(),
      durableOutcomes: new Map(),
      pendingTokens: new Map(),
      pendingOperations: 0,
      cursor: request.cursor,
      turn: Promise.resolve(),
      version: 0,
      retired: false,
    };
    this.#mounts.set(mount.id, mount);
    this.#refreshMountIdle(mount);
    return Object.freeze({ revision: 1, kind: "attached", mountId: mount.id });
  }

  async issue(request: UiDeliveryHostIssueV1): Promise<UiDeliveryHostIssueResultV1> {
    const mount = this.#mounts.get(request.mountId);
    if (mount === undefined || mount.retired) return refused("mount-retired");
    if (request.trigger.kind === "navigation") return this.#issueLevel(mount, request.trigger);
    if (
      request.trigger.kind !== "promotion" &&
      [...this.#deliveries.values()].some(
        (delivery) =>
          delivery.mount === mount &&
          !delivery.superseded &&
          delivery.pinned.releaseImageId !== mount.pinned.releaseImageId,
      )
    )
      return refused("promotion-pending");
    let selected: PinnedVersion | undefined;
    let cursor = mount.cursor;
    if (request.trigger.kind === "promotion") {
      const imageId = this.#options.serving.releaseImageIdFor(request.trigger.versionId);
      if (imageId === undefined || request.trigger.promotionProof === undefined) {
        return Object.freeze({
          revision: 1,
          kind: "reload-required",
          reason: "successor-not-certified",
        });
      }
      try {
        selected = this.#options.serving.pinImage(imageId);
        if (
          selected.v !== request.trigger.versionId ||
          !eligibleSuccessor(mount.pinned, selected, request.trigger.promotionProof)
        ) {
          selected.release();
          return Object.freeze({
            revision: 1,
            kind: "reload-required",
            reason: "successor-not-certified",
          });
        }
      } catch {
        selected?.release();
        return Object.freeze({
          revision: 1,
          kind: "reload-required",
          reason: "successor-unavailable",
        });
      }
      cursor = request.trigger.cursor;
    } else {
      if (request.trigger.kind === "query-change") return refused("query-signal-unavailable");
      const outcome = mount.durableOutcomes.get(request.trigger.invocationId);
      if (
        outcome === undefined ||
        outcome.imageId !== mount.pinned.releaseImageId ||
        Date.now() - outcome.at > 30_000
      )
        return refused("durable-outcome-unavailable");
      try {
        selected = this.#options.serving.pinImage(mount.pinned.releaseImageId);
      } catch {
        return refused("exact-image-unavailable");
      }
      mount.durableOutcomes.delete(request.trigger.invocationId);
    }
    for (const delivery of [...this.#deliveries.values()]) {
      if (delivery.mount !== mount || delivery.opened || delivery.navigation !== undefined)
        continue;
      delivery.superseded = true;
      this.#releaseDelivery(delivery);
    }
    const id = fresh("udd1_");
    const abort = new AbortController();
    const expires = setTimeout(() => {
      abort.abort();
      this.#releaseDelivery(this.#deliveries.get(id));
    }, UI_DELIVERY_BOUNDS_V1.deadlineMs);
    expires.unref?.();
    this.#deliveries.set(id, {
      id,
      servingPinId: fresh("usp1_"),
      pinned: selected,
      cursor,
      predecessorImageId: mount.pinned.releaseImageId,
      predecessorVersionId: mount.pinned.v,
      predecessorPinId: mount.pinId,
      pinnedTransferred: false,
      mount,
      abort,
      expires,
      opened: false,
      finished: false,
      producedComplete: false,
      superseded: false,
    });
    this.#refreshMountIdle(mount);
    return Object.freeze({
      revision: 1,
      kind: "issued",
      deliveryId: id,
      releaseImageId: selected.releaseImageId,
    });
  }

  /**
   * Admit one navigation intent. The host validates the destination with the image's own
   * Router matcher and route facts and derives the scope key itself. Acceptance retires every
   * obsolete delivery synchronously, before any level of the new destination can be issued; it
   * never waits for an obsolete producer, read or acknowledgement.
   */
  async navigate(request: UiDeliveryHostNavigateV1): Promise<UiNavigationAdmissionV1> {
    const { intent } = request;
    const refuse = (
      reason: Extract<UiNavigationAdmissionV1, { kind: "navigation-refused" }>["reason"],
    ): UiNavigationAdmissionV1 =>
      Object.freeze({ revision: 1, kind: "navigation-refused", epoch: intent.epoch, reason });
    const mount = this.#mounts.get(request.mountId);
    if (mount === undefined || mount.retired) return refuse("image-unavailable");
    if (
      intent.epoch <=
      Math.max(
        mount.navigation.epoch,
        mount.discardedPromotionEpoch ?? 0,
        mount.pendingPromotion?.epoch ?? 0,
      )
    )
      return refuse("superseded");
    if ((intent.promotion === undefined) !== (request.promotion === undefined))
      return refuse("unsupported");
    // A whole-root promotion in flight is never mixed with a route render. A levelled
    // promotion is itself a navigation attempt: the ledger retires it like any other.
    const promoting = (): boolean =>
      [...this.#deliveries.values()].some(
        (delivery) =>
          delivery.mount === mount &&
          delivery.navigation === undefined &&
          delivery.pinned.releaseImageId !== mount.pinned.releaseImageId,
      );
    if (promoting()) return refuse("image-unavailable");
    let successor: PinnedVersion | undefined;
    if (request.promotion !== undefined) {
      const selected = this.#successor(mount, request.promotion);
      if (selected === undefined) return refuse("unsupported");
      successor = selected;
    }
    const held = { kept: false };
    let released = false;
    const pending =
      successor === undefined
        ? undefined
        : {
            epoch: intent.epoch,
            release() {
              if (!released) {
                released = true;
                successor.release();
              }
            },
          };
    if (pending !== undefined) mount.pendingPromotion = pending;
    try {
      return await this.#admit(request, mount, successor, held);
    } finally {
      if (mount.pendingPromotion === pending) mount.pendingPromotion = undefined;
      if (!held.kept) pending?.release();
    }
  }

  /**
   * Pin the certified server-only successor of a levelled mount. Beyond a whole-root document's successor
   * proof, both images must share the native route tree and route facts, so every level address and
   * the retained Router owners correspond; anything else takes the exact-image document reload.
   */
  #successor(
    mount: Mount,
    promotion: NonNullable<UiDeliveryHostNavigateV1["promotion"]>,
  ): PinnedVersion | undefined {
    const imageId = this.#options.serving.releaseImageIdFor(promotion.versionId);
    if (imageId === undefined || imageId === mount.pinned.releaseImageId) return undefined;
    let selected: PinnedVersion | undefined;
    try {
      selected = this.#options.serving.pinImage(imageId);
      const routeFacts = (pinned: PinnedVersion) => {
        const bound = pinned.selected?.nativeSolidDataOperations;
        const tree =
          bound === undefined
            ? undefined
            : boundNativeSolidDataOperationsOf(bound).operations.router;
        return JSON.stringify([
          tree?.rootRouteId,
          tree?.routes.map((route) => [route.routeId, route.pathContract, route.children]),
          pinned.selected?.uiPlan?.plan.routes?.map((route) => [
            route.routeId,
            route.render,
            route.params,
            route.search,
            route.matchFilters === true,
            route.slots,
          ]),
        ]);
      };
      if (
        selected.v !== promotion.versionId ||
        !eligibleSuccessor(mount.pinned, selected, promotion.promotionProof) ||
        selected.selected?.uiPlan?.plan === undefined ||
        !uiRoutesStreamableV1(selected.selected.uiPlan.plan) ||
        routeFacts(selected) !== routeFacts(mount.pinned)
      ) {
        selected.release();
        return undefined;
      }
      return selected;
    } catch {
      selected?.release();
      return undefined;
    }
  }

  async #admit(
    request: UiDeliveryHostNavigateV1,
    mount: Mount,
    successor: PinnedVersion | undefined,
    held: { kept: boolean },
  ): Promise<UiNavigationAdmissionV1> {
    const { intent } = request;
    const refuse = (
      reason: Extract<UiNavigationAdmissionV1, { kind: "navigation-refused" }>["reason"],
    ): UiNavigationAdmissionV1 =>
      Object.freeze({ revision: 1, kind: "navigation-refused", epoch: intent.epoch, reason });
    const current = mount.pinned;
    const pinned = successor ?? current;
    const plan = pinned.selected?.uiPlan?.plan;
    // A project with authored matchFilters keeps whole-root documents: a tree-built Router can disagree with
    // the image's Router for any URL, so no navigation of it streams. `pinned` is the successor's
    // image during a promotion, so a successor that introduces filters is refused here too.
    if (plan === undefined || !uiRoutesStreamableV1(plan)) return refuse("unsupported");
    const promoting = (): boolean =>
      [...this.#deliveries.values()].some(
        (delivery) =>
          delivery.mount === mount &&
          delivery.navigation === undefined &&
          delivery.pinned.releaseImageId !== mount.pinned.releaseImageId,
      );
    const destination = destinationOf(pinned, plan, intent.url);
    if (destination.kind !== "matched") return refuse(destination.kind);
    let levels = destination.levels;
    if (destination.search.length > 0) {
      // Router passes a search-declaring level its schema's validated output; the image's own
      // schema computes it in the image's Worker. The await is fenced: a newer intent, a retired
      // mount or a changed image makes this intent superseded or unavailable.
      const uiPlan = pinned.selected?.uiPlan;
      const values =
        uiPlan === undefined || this.#options.renderPort.levelSearch === undefined
          ? undefined
          : await this.#options.renderPort
              .levelSearch({
                releaseImageId: pinned.releaseImageId,
                pinned,
                uiPlan,
                url: `${mount.origin}${intent.url.pathname}${intent.url.search}`,
                routeIds: destination.search,
              })
              .catch(() => undefined);
      if (this.#mounts.get(request.mountId) !== mount || mount.retired || mount.pinned !== current)
        return refuse("image-unavailable");
      if (
        intent.epoch <= Math.max(mount.navigation.epoch, mount.discardedPromotionEpoch ?? 0) ||
        intent.epoch < (mount.pendingPromotion?.epoch ?? 0)
      )
        return refuse("superseded");
      // A promotion issued during the await must not be retired below as a same-image refresh.
      if (promoting()) return refuse("image-unavailable");
      if (values === undefined) return refuse("unsupported");
      const searched: UiRouteLevelTargetV1[] = [];
      for (const level of levels) {
        if (!destination.search.includes(level.routeId)) {
          searched.push(level);
          continue;
        }
        const search = canonicalSearch(values[level.routeId]);
        if (search === undefined) return refuse("unsupported");
        searched.push(Object.freeze({ ...level, search: search.value }));
      }
      levels = Object.freeze(searched);
    }
    const scope =
      successor === undefined ? this.#navigationScope(mount) : this.#scopeLease(mount, successor);
    if (scope === undefined) return refuse("image-unavailable");
    const { admission, retired } = mount.navigation.accept(
      intent,
      Object.freeze({
        releaseImageId: pinned.releaseImageId,
        versionId: pinned.v,
        clientScopeEpoch: scope.clientScopeEpoch,
        route: destination.route,
        levels,
      }),
    );
    if (admission.kind !== "navigation-accepted") {
      if (successor !== undefined) scope.release("released");
      return admission;
    }
    // A newer intent supersedes an uncommitted promotion: B's hold ends (its levels retire below).
    this.#releasePromotion(mount);
    if (successor !== undefined) {
      mount.promotion = Object.freeze({
        epoch: admission.epoch,
        pinned: successor,
        cursor: request.promotion!.cursor,
        scope,
      });
      held.kept = true;
    }
    // Revoke output and settlement of every retired delivery before any new level exists.
    for (const id of retired) this.#retire(this.#deliveries.get(id));
    // An in-flight same-image refresh renders a departed route; it is obsolete too.
    for (const delivery of [...this.#deliveries.values()]) {
      if (delivery.mount === mount && delivery.navigation === undefined) this.#retire(delivery);
    }
    const url = `${mount.origin}${intent.url.pathname}${intent.url.search}`;
    mount.attempt = Object.freeze({
      epoch: admission.epoch,
      releaseImageId: pinned.releaseImageId,
      clientScopeEpoch: scope.clientScopeEpoch,
      scope: scope.scope,
      route: destination.route,
      url,
    });
    mount.url = url;
    mount.route = destination.route;
    this.#refreshMountIdle(mount);
    return admission;
  }

  /** Release only the exact uncommitted successor; A stays mounted and confirmed. */
  discardPromotion(request: UiDeliveryHostDiscardPromotionV1): UiPromotionDiscardResultV1 {
    const mount = this.#mounts.get(request.mountId);
    if (
      mount !== undefined &&
      !mount.retired &&
      mount.pendingPromotion?.epoch === request.epoch &&
      request.epoch > Math.max(mount.navigation.epoch, mount.discardedPromotionEpoch ?? 0)
    ) {
      mount.discardedPromotionEpoch = request.epoch;
      mount.pendingPromotion.release();
      mount.pendingPromotion = undefined;
      return Object.freeze({ revision: 1, kind: "promotion-discarded", epoch: request.epoch });
    }
    if (
      mount === undefined ||
      mount.retired ||
      mount.promotion?.epoch !== request.epoch ||
      !mount.navigation.cancel(request.epoch)
    ) {
      return Object.freeze({
        revision: 1,
        kind: "promotion-discard-refused",
        epoch: request.epoch,
        reason: "superseded",
      });
    }
    for (const delivery of [...this.#deliveries.values()]) {
      if (delivery.mount === mount && delivery.navigation?.attempt.epoch === request.epoch)
        this.#retire(delivery);
    }
    mount.attempt = undefined;
    this.#releasePromotion(mount);
    return Object.freeze({ revision: 1, kind: "promotion-discarded", epoch: request.epoch });
  }

  /** Confirm the current epoch's completed route; nothing else moves the recovery target. */
  routeReceipt(request: UiDeliveryHostRouteReceiptV1): UiRouteReceiptResultV1 {
    const mount = this.#mounts.get(request.mountId);
    if (mount === undefined || mount.retired) {
      return Object.freeze({
        revision: 1,
        kind: "route-receipt-refused",
        epoch: request.receipt.epoch,
        reason: "superseded",
      });
    }
    const result = mount.navigation.receipt(request.receipt);
    const promotion = mount.promotion;
    if (
      result.kind === "route-confirmed" &&
      promotion?.epoch === result.epoch &&
      result.route.releaseImageId === promotion.pinned.releaseImageId
    ) {
      // Every level of the destination completed under B and the browser presented it:
      // B becomes the mount's image, release cursor and scope in one step. A stays held for exact
      // recovery within the bounded window, as after a whole-root successor commit.
      mount.promotion = undefined;
      this.#retainRecovery(mount, mount.pinned);
      mount.pinned = promotion.pinned;
      mount.pinId = fresh("usp1_");
      mount.cursor = promotion.cursor;
      mount.scopeLease?.release("released");
      mount.scopeLease = promotion.scope;
    }
    return result;
  }

  /** Last browser-confirmed completed route and image of a mount: its exact recovery target. */
  confirmedRoute(mountId: string): UiNavigationCorrelationV1["confirmed"] | undefined {
    const mount = this.#mounts.get(mountId);
    return mount === undefined || mount.retired ? undefined : mount.navigation.confirmed;
  }

  #issueLevel(
    mount: Mount,
    trigger: Readonly<{ epoch: number; routeId: string }>,
  ): UiDeliveryHostIssueResultV1 {
    const attempt = mount.attempt;
    const promotion = mount.promotion?.epoch === trigger.epoch ? mount.promotion : undefined;
    if (
      attempt === undefined ||
      attempt.epoch !== trigger.epoch ||
      mount.navigation.epoch !== trigger.epoch ||
      (promotion?.pinned ?? mount.pinned).releaseImageId !== attempt.releaseImageId
    )
      return refused("navigation-superseded");
    let selected: PinnedVersion;
    try {
      selected = this.#options.serving.pinImage(attempt.releaseImageId);
    } catch {
      return refused("exact-image-unavailable");
    }
    const id = fresh("udd1_");
    // The ledger refuses an older epoch, a level outside the destination, a level another live
    // delivery of this epoch already holds (a late older issue can never replace a newer one) and
    // a level past its per-epoch issue budget.
    const issued = mount.navigation.issue(id, trigger);
    if (issued.kind !== "issued") {
      selected.release();
      return refused(
        issued.reason === "superseded"
          ? "navigation-superseded"
          : issued.reason === "budget"
            ? "navigation-issue-budget"
            : "navigation-target",
      );
    }
    const abort = new AbortController();
    const expires = setTimeout(() => {
      abort.abort();
      this.#releaseDelivery(this.#deliveries.get(id));
    }, UI_DELIVERY_BOUNDS_V1.deadlineMs);
    expires.unref?.();
    this.#deliveries.set(id, {
      id,
      servingPinId: fresh("usp1_"),
      pinned: selected,
      cursor: promotion?.cursor ?? mount.cursor,
      predecessorImageId: mount.pinned.releaseImageId,
      predecessorVersionId: mount.pinned.v,
      predecessorPinId: mount.pinId,
      pinnedTransferred: false,
      mount,
      abort,
      expires,
      navigation: Object.freeze({ attempt, target: issued.target }),
      opened: false,
      finished: false,
      producedComplete: false,
      superseded: false,
    });
    this.#refreshMountIdle(mount);
    return Object.freeze({
      revision: 1,
      kind: "issued",
      deliveryId: id,
      releaseImageId: selected.releaseImageId,
    });
  }

  /** Reserve continuity before execution; the returned closure can finish after B commits. */
  beginMountedOperation(
    mountId: string,
    imageId: string,
    token: string | undefined,
  ):
    | { readonly kind: "refused"; readonly reason: "mount" | "capacity" }
    | {
        readonly kind: "begun";
        readonly accepted: (acceptedToken: string, owner: AnonymousSessionIncarnation) => boolean;
        readonly terminal: (invocationId: string, refreshable: boolean) => boolean;
        readonly release: () => void;
      } {
    const mount = this.#mounts.get(mountId);
    if (
      mount === undefined ||
      mount.retired ||
      mount.pinned.releaseImageId !== imageId ||
      (token !== undefined && !/^[0-9a-f]{32}$/.test(token))
    )
      return { kind: "refused", reason: "mount" };
    for (const [id, outcome] of mount.durableOutcomes) {
      if (Date.now() - outcome.at > 30_000) mount.durableOutcomes.delete(id);
    }
    let pendingDistinct = 0;
    for (const pending of mount.pendingTokens.keys()) {
      if (!mount.coverageOwners.has(pending)) pendingDistinct++;
    }
    if (
      mount.durableOutcomes.size + mount.pendingOperations >= 256 ||
      (token !== undefined &&
        !mount.coverageOwners.has(token) &&
        !mount.pendingTokens.has(token) &&
        mount.coverageOwners.size + pendingDistinct >= 256)
    ) {
      return { kind: "refused", reason: "capacity" };
    }
    mount.pendingOperations++;
    if (token !== undefined)
      mount.pendingTokens.set(token, (mount.pendingTokens.get(token) ?? 0) + 1);
    let released = false;
    return {
      kind: "begun",
      accepted: (acceptedToken, owner) => {
        if (
          released ||
          mount.retired ||
          this.#mounts.get(mountId) !== mount ||
          token !== acceptedToken
        )
          return false;
        const prior = mount.coverageOwners.get(acceptedToken);
        if (
          prior !== undefined &&
          (prior.sessionId !== owner.sessionId || prior.incarnation !== owner.incarnation)
        )
          return false;
        mount.coverageOwners.set(acceptedToken, owner);
        return true;
      },
      terminal: (invocationId, refreshable) => {
        if (
          released ||
          mount.retired ||
          this.#mounts.get(mountId) !== mount ||
          invocationId.length === 0 ||
          invocationId.length > 256
        )
          return false;
        if (refreshable)
          mount.durableOutcomes.set(invocationId, Object.freeze({ imageId, at: Date.now() }));
        return true;
      },
      release: () => {
        if (released) return;
        released = true;
        mount.pendingOperations--;
        if (token !== undefined) {
          const count = mount.pendingTokens.get(token);
          if (count === 1) mount.pendingTokens.delete(token);
          else if (count !== undefined) mount.pendingTokens.set(token, count - 1);
        }
      },
    };
  }

  /** Resolve token owners only from this host's durable mounted claims. */
  coverageOwnersFor(
    mountId: string,
    targetImageId: string,
    tokens: readonly string[],
  ): ReadonlyMap<string, AnonymousSessionIncarnation> | undefined {
    const mount = this.#mounts.get(mountId);
    if (mount === undefined || mount.retired || mount.pinned.releaseImageId !== targetImageId)
      return undefined;
    const owners = new Map<string, AnonymousSessionIncarnation>();
    for (const token of tokens) {
      const session = mount.coverageOwners.get(token);
      if (session !== undefined) owners.set(token, session);
    }
    return owners;
  }

  async open(
    request: UiDeliveryHostOpenV1,
    signal: AbortSignal,
    emit: (frame: UiDeliveryFrameV1) => Promise<void>,
  ): Promise<boolean> {
    const delivery = this.#deliveries.get(request.deliveryId);
    if (delivery === undefined || delivery.opened || delivery.superseded || delivery.mount.retired)
      return false;
    delivery.opened = true;
    const mount = delivery.mount;
    if (delivery.navigation !== undefined) {
      // Level deliveries of one destination render concurrently under distinct Frame addresses;
      // the ledger's current-attempt check, not the mount turn, is their single-writer fence.
      if (!this.#writable(delivery)) {
        this.#releaseDelivery(delivery);
        return false;
      }
      const onAbort = (): void => delivery.abort.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
      try {
        return await this.#produce(delivery, emit);
      } finally {
        signal.removeEventListener("abort", onAbort);
        delivery.finished = true;
      }
    }
    const previous = mount.turn;
    let releaseTurn!: () => void;
    const ownTurn = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    delivery.releaseTurn = releaseTurn;
    mount.turn = previous.then(() => ownTurn);
    await previous;
    if (
      delivery.abort.signal.aborted ||
      signal.aborted ||
      mount.retired ||
      mount.pinned.releaseImageId !== delivery.predecessorImageId ||
      mount.pinId !== delivery.predecessorPinId
    ) {
      this.#releaseDelivery(delivery);
      return false;
    }
    const onAbort = (): void => delivery.abort.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await this.#produce(delivery, emit);
    } finally {
      signal.removeEventListener("abort", onAbort);
      delivery.finished = true;
      if (!this.#deliveries.has(delivery.id)) delivery.releaseTurn?.();
    }
  }

  settle(request: UiDeliveryHostSettleV1): UiDeliveryHostSettleResultV1 {
    const delivery = this.#deliveries.get(request.deliveryId);
    if (delivery === undefined) {
      const prior = this.#settlements.get(request.deliveryId);
      // A retired delivery's later completion, adoption or failure report is inert: it cannot
      // commit, halt or move the recovery target. Its settlement stays `superseded`.
      return prior !== undefined &&
        (prior.outcome === request.outcome || prior.outcome === "superseded")
        ? prior.result
        : Object.freeze({ revision: 1, kind: "terminal", reason: "delivery-unavailable" });
    }
    if (delivery.navigation !== undefined) return this.#settleLevel(delivery, request.outcome);
    let result: UiDeliveryHostSettleResultV1;
    if (request.outcome === "superseded") {
      // The browser retired this refresh or promotion for a newer navigation before its
      // application committed anything; the mount keeps its image and cursor.
      delivery.abort.abort();
      result = Object.freeze({ revision: 1, kind: "settled", outcome: "superseded" });
    } else if (
      request.outcome === "complete" &&
      (!delivery.finished || !delivery.producedComplete || delivery.abort.signal.aborted)
    ) {
      delivery.abort.abort();
      result = Object.freeze({ revision: 1, kind: "terminal", reason: "delivery-incomplete" });
    } else if (
      request.outcome === "complete" &&
      delivery.pinned.releaseImageId !== delivery.mount.pinned.releaseImageId
    ) {
      let successor: PinnedVersion | undefined;
      try {
        successor = this.#options.serving.pinImage(delivery.pinned.releaseImageId);
        if (successor.v !== delivery.pinned.v) throw new Error("selected successor changed");
        this.#retainRecovery(delivery.mount, delivery.mount.pinned);
        delivery.mount.pinned = successor;
        delivery.mount.pinId = delivery.servingPinId;
        delivery.mount.cursor = delivery.cursor;
        result = Object.freeze({ revision: 1, kind: "settled", outcome: "complete" });
      } catch {
        successor?.release();
        delivery.abort.abort();
        result = Object.freeze({
          revision: 1,
          kind: "terminal",
          reason: "successor-commit-failed",
        });
      }
    } else {
      if (request.outcome !== "complete") delivery.abort.abort();
      else this.#releaseRecovery(delivery.mount);
      result = Object.freeze({ revision: 1, kind: "settled", outcome: request.outcome });
    }
    this.#rememberSettlement(delivery, request.outcome, result);
    this.#releaseDelivery(delivery);
    return result;
  }

  /**
   * Settle one level delivery against the ledger. `complete` is provisional (it never moves the
   * confirmed route) and needs the host's own terminal proof; every other outcome retires it.
   */
  #settleLevel(
    delivery: Delivery,
    outcome: UiDeliveryHostSettleV1["outcome"],
  ): UiDeliveryHostSettleResultV1 {
    const ledger = delivery.mount.navigation;
    let result: UiDeliveryHostSettleResultV1;
    if (
      outcome === "complete" &&
      (!delivery.finished || !delivery.producedComplete || delivery.abort.signal.aborted)
    ) {
      ledger.settle(delivery.id, "terminal");
      delivery.abort.abort();
      result = Object.freeze({ revision: 1, kind: "terminal", reason: "delivery-incomplete" });
      outcome = "terminal";
    } else if (outcome === "complete") {
      const settled = ledger.settle(delivery.id, "complete");
      if (settled.kind !== "settled") outcome = "superseded";
      result = Object.freeze({ revision: 1, kind: "settled", outcome });
    } else {
      ledger.settle(delivery.id, outcome);
      delivery.abort.abort();
      result = Object.freeze({ revision: 1, kind: "settled", outcome });
    }
    this.#rememberSettlement(delivery, outcome, result);
    this.#releaseDelivery(delivery);
    // A released or failed level of the promotion attempt ends that attempt; B's hold ends
    // with it (a pre-application refusal keeps A, a failure recovers the confirmed route).
    if (
      (outcome === "released" || outcome === "terminal") &&
      delivery.mount.promotion?.epoch === delivery.navigation?.attempt.epoch
    )
      this.#releasePromotion(delivery.mount);
    return result;
  }

  /**
   * Recover the exact predecessor still held by the delivery's mount. For a route level that
   * is the last browser-confirmed completed route: its URL and image, both host-held, never a
   * browser claim. A whole-root delivery recovers its predecessor image at the document's own route.
   */
  recover(request: UiDeliveryHostRecoverV1): UiDeliveryHostReserveResultV1 {
    const unavailable = (): UiDeliveryHostReserveResultV1 =>
      Object.freeze({
        revision: 1,
        kind: "unavailable",
        attemptId: request.attemptId,
        diagnostic: uiBootstrapReloadTargetUnavailable("not-issued"),
      });
    const mount = this.#mounts.get(request.mountId);
    if (mount === undefined || mount.retired) return unavailable();
    let target: { imageId: string; versionId: string; url: UiDeliveryHostHandoffV1["url"] };
    if ("epoch" in request) {
      // Replacement levels can fail before a delivery exists. The exact live attempt, rather
      // than a fabricated delivery, witnesses this recovery; its confirmed target stays host-owned.
      if (mount.attempt?.epoch !== request.epoch || mount.navigation.epoch !== request.epoch)
        return unavailable();
      const confirmed = mount.navigation.confirmed;
      target = {
        imageId: confirmed.releaseImageId,
        versionId: confirmed.versionId,
        url: confirmed.url,
      };
    } else {
      const settled = this.#settlements.get(request.deliveryId);
      if (
        settled === undefined ||
        settled.mountId !== mount.id ||
        settled.outcome === null ||
        settled.outcome === "released" ||
        Date.now() - settled.at > UI_DELIVERY_BOUNDS_V1.deadlineMs
      )
        return unavailable();
      const confirmed = settled.level ? mount.navigation.confirmed : undefined;
      target =
        confirmed === undefined
          ? {
              imageId: settled.predecessorImageId,
              versionId: settled.predecessorVersionId,
              url: Object.freeze({ pathname: mount.route.pathname, search: mount.route.search }),
            }
          : {
              imageId: confirmed.releaseImageId,
              versionId: confirmed.versionId,
              url: confirmed.url,
            };
    }
    const pinned = [mount.pinned, mount.recovery?.pinned].find(
      (candidate) =>
        candidate?.releaseImageId === target.imageId && candidate.v === target.versionId,
    );
    if (pinned === undefined) return unavailable();
    const reserved = this.#reserve(request.attemptId, pinned, target.url, mount.me);
    // The recovery target is a confirmed route, never an uncommitted promotion: B's hold ends.
    if ("epoch" in request && reserved.kind === "reserved") {
      // The reservation owns its own pin. Retiring the failed mount also fences admissions and
      // receipts that were already in flight when its last issued level disappeared.
      this.retire({ revision: 1, kind: "retire", mountId: mount.id });
    } else if (!("epoch" in request)) this.#releasePromotion(mount);
    return reserved;
  }

  /**
   * A newer route intent preempted a levelled promotion after its application began. The
   * document hands off to `url` on the one coherent image this host holds for the mount: the
   * promotion's successor while it is in flight, otherwise the mount's own image. Every delivery of
   * the mount retires first; nothing waits for them, and nothing is recorded as a failed transition.
   */
  handoff(request: UiDeliveryHostHandoffV1): UiDeliveryHostReserveResultV1 {
    const mount = this.#mounts.get(request.mountId);
    if (mount === undefined || mount.retired) {
      return Object.freeze({
        revision: 1,
        kind: "unavailable",
        attemptId: request.attemptId,
        diagnostic: uiBootstrapReloadTargetUnavailable("not-issued"),
      });
    }
    for (const delivery of [...this.#deliveries.values()])
      if (delivery.mount === mount) this.#retire(delivery);
    const pinned = mount.promotion?.pinned ?? mount.pinned;
    const reserved = this.#reserve(request.attemptId, pinned, request.url, mount.me);
    this.#releasePromotion(mount);
    return reserved;
  }

  #reserve(
    attemptId: UiDeliveryHostRecoverV1["attemptId"],
    pinned: PinnedVersion,
    url: UiDeliveryHostHandoffV1["url"],
    me: CtxMe | null,
  ): UiDeliveryHostReserveResultV1 {
    const reserved = this.#options.bootstrap.reserveExactImage(
      { revision: 1, kind: "reserve", attemptId, versionId: pinned.v },
      pinned.releaseImageId,
      me,
    );
    return reserved.kind === "reserved" ? Object.freeze({ ...reserved, url }) : reserved;
  }

  retire(request: UiDeliveryHostRetireV1): void {
    const mount = this.#mounts.get(request.mountId);
    if (mount === undefined || mount.retired) return;
    mount.retired = true;
    this.#mounts.delete(mount.id);
    if (mount.idleExpires !== undefined) clearTimeout(mount.idleExpires);
    mount.idleExpires = undefined;
    for (const delivery of [...this.#deliveries.values()])
      if (delivery.mount === mount) {
        delivery.abort.abort();
        this.#releaseDelivery(delivery);
      }
    this.#releaseRecovery(mount);
    this.#releasePromotion(mount);
    mount.scopeLease?.release("released");
    mount.scopeLease = undefined;
    mount.pinned.release();
  }

  closeAll(): void {
    for (const mount of [...this.#mounts.values()])
      this.retire({ revision: 1, kind: "retire", mountId: mount.id });
  }

  async handle(
    req: HostRequest,
    res: HostResponse,
    authorized: boolean,
    me: CtxMe | null = null,
  ): Promise<void> {
    const pathname = req.url.split("?", 1)[0] ?? "";
    const send = (status: number, value: unknown): void => {
      const body = JSON.stringify(value);
      res.respond(
        status,
        {
          "content-type": "application/json; charset=utf-8",
          "content-length": String(Buffer.byteLength(body)),
          "cache-control": "no-store",
        },
        body,
      );
    };
    if (!authorized) {
      send(401, { ok: false, code: "UNAUTHORIZED", fault: "user" });
      return;
    }
    if (!isUiDeliveryHostPathname(pathname)) {
      send(404, { ok: false, code: "ui-delivery-route-unknown" });
      return;
    }
    if (req.method !== "POST") {
      send(405, { ok: false, code: "ui-delivery-method-refused" });
      return;
    }
    let request;
    try {
      const bytes = await readBoundedBody(
        req,
        uiDeliveryHostRequestBytesV1(pathname),
        () => new RangeError("UI delivery request too large"),
      );
      request = ownUiDeliveryHostRequestV1(JSON.parse(new TextDecoder().decode(bytes)) as unknown);
    } catch {
      send(400, { ok: false, code: "ui-delivery-request-invalid" });
      return;
    }
    if (UI_DELIVERY_HOST_PATHS_V1[request.kind] !== pathname) {
      send(400, { ok: false, code: "ui-delivery-request-invalid" });
      return;
    }
    if (request.kind === "attach") {
      send(200, this.attach(request, me));
      return;
    }
    const mount =
      "mountId" in request
        ? this.#mounts.get(request.mountId)
        : request.kind === "open"
          ? this.#deliveries.get(request.deliveryId)?.mount
          : undefined;
    if (mount !== undefined) mount.me = atRequestSession(mount.me, me);
    if (request.kind === "issue") {
      send(200, await this.issue(request));
      return;
    }
    if (request.kind === "settle") {
      send(200, this.settle(request));
      return;
    }
    if (request.kind === "recover") {
      send(200, this.recover(request));
      return;
    }
    if (request.kind === "retire") {
      this.retire(request);
      send(200, { revision: 1, kind: "retired" });
      return;
    }
    if (request.kind === "discard-promotion") {
      send(200, this.discardPromotion(request));
      return;
    }
    if (request.kind === "navigate") {
      send(200, await this.navigate(request));
      return;
    }
    if (request.kind === "route-receipt") {
      send(200, this.routeReceipt(request));
      return;
    }
    if (request.kind === "handoff") {
      send(200, this.handoff(request));
      return;
    }
    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    res.signal.addEventListener("abort", onAbort, { once: true });
    let headed = false;
    let total = 0;
    try {
      const opened = await this.open(request, controller.signal, async (frame) => {
        const line = encodeUiDeliveryLineV1(frame);
        total += line.byteLength;
        if (total > UI_DELIVERY_BOUNDS_V1.answerBytes || controller.signal.aborted || res.aborted) {
          controller.abort();
          throw new Error("UI delivery response stopped");
        }
        if (!headed) {
          headed = true;
          res.open(200, {
            "content-type": "application/x-ndjson; charset=utf-8",
            "cache-control": "no-store",
          });
        }
        if (!res.write(line)) {
          // Pull-based backpressure: resume when the reader takes bytes again.
          await new Promise<void>((resolve, reject) => {
            const done = (): void => {
              cleanup();
              resolve();
            };
            const closed = (): void => {
              cleanup();
              reject(new Error("UI delivery reader disconnected"));
            };
            const offWritable = res.onWritable(done);
            const offClosed = res.onClosed(closed);
            const cleanup = (): void => {
              offWritable();
              offClosed();
            };
          });
        }
      });
      if (!opened && !headed) send(410, { ok: false, code: "ui-delivery-unavailable" });
      else if (!res.aborted) {
        if (headed) res.close();
        else res.respond(200);
      }
    } catch {
      controller.abort();
      if (!headed) send(503, { ok: false, code: "ui-delivery-failed" });
      else res.abort();
    } finally {
      res.signal.removeEventListener("abort", onAbort);
    }
  }

  /**
   * Leaving the delivery table revokes output and settlement at once (`#writable`), so the visible
   * writer (the mount turn) is released here too, independently of the producer's return: an
   * obsolete render, read or client acknowledgement is never a hidden drain for the next delivery.
   * Its lease (bindings, scope hold, pin) is released now; the aborted producer ends on its own.
   */
  #releaseDelivery(delivery: Delivery | undefined): void {
    if (delivery === undefined) return;
    if (!this.#settlements.has(delivery.id))
      this.#rememberSettlement(
        delivery,
        null,
        Object.freeze({ revision: 1, kind: "terminal", reason: "delivery-retired" }),
      );
    if (this.#deliveries.get(delivery.id) === delivery) this.#deliveries.delete(delivery.id);
    clearTimeout(delivery.expires);
    delivery.lease?.release("released");
    if (!delivery.pinnedTransferred) delivery.pinned.release();
    delivery.releaseTurn?.();
  }

  /** Retire for a newer accepted navigation: revoke, record `superseded`, abort, release. */
  #retire(delivery: Delivery | undefined): void {
    if (delivery === undefined || this.#deliveries.get(delivery.id) !== delivery) return;
    delivery.superseded = true;
    this.#rememberSettlement(
      delivery,
      "superseded",
      Object.freeze({ revision: 1, kind: "settled", outcome: "superseded" }),
    );
    this.#releaseDelivery(delivery);
    delivery.abort.abort();
  }

  /** Output and settlement right: still issued, not aborted, and (for a level) the ledger's current attempt. */
  #writable(delivery: Delivery): boolean {
    return (
      this.#deliveries.get(delivery.id) === delivery &&
      !delivery.abort.signal.aborted &&
      !delivery.mount.retired &&
      (delivery.navigation === undefined || delivery.mount.navigation.isCurrent(delivery.id))
    );
  }

  /** The mount's navigation scope lease on its current image; replaced only after its successor exists. */
  #navigationScope(mount: Mount): UiBootstrapLease | undefined {
    const current = mount.scopeLease;
    if (current?.live === true && current.releaseImageId === mount.pinned.releaseImageId)
      return current;
    const created = this.#scopeLease(mount, mount.pinned);
    if (created === undefined) return undefined;
    mount.scopeLease = created;
    current?.release("released");
    return created;
  }

  /** A navigation scope lease (and so a host-minted `clientScopeEpoch`) on `image` for this mount. */
  #scopeLease(mount: Mount, image: PinnedVersion): UiBootstrapLease | undefined {
    let pinned: PinnedVersion;
    try {
      pinned = this.#options.serving.pinImage(image.releaseImageId);
    } catch {
      return undefined;
    }
    const created = UiBootstrapLease.create({
      attemptId: fresh("pba1_") as `pba1_${string}`,
      versionId: pinned.v,
      ordinal: 0,
      pinned,
      tenantId: this.#options.tenantId,
      session: mount.session,
      me: mount.me,
      scopeSource: this.#options.scopeSource(pinned),
      state: "open",
      ports: {
        pinImage: (imageId) => this.#options.serving.pinImage(imageId),
        retainPending: (imageId, handle) => this.#options.retainPending(imageId, handle),
      },
    });
    return created.ok ? created.lease : undefined;
  }

  #releasePromotion(mount: Mount): void {
    const promotion = mount.promotion;
    if (promotion === undefined) return;
    mount.promotion = undefined;
    promotion.scope.release("released");
    promotion.pinned.release();
  }

  #refreshMountIdle(mount: Mount): void {
    if (mount.idleExpires !== undefined) clearTimeout(mount.idleExpires);
    mount.idleExpires = setTimeout(() => {
      if (this.#mounts.get(mount.id) === mount) {
        this.retire({ revision: 1, kind: "retire", mountId: mount.id });
      }
    }, UI_MOUNT_IDLE_MS);
    mount.idleExpires.unref?.();
  }

  #retainRecovery(mount: Mount, pinned: PinnedVersion): void {
    this.#releaseRecovery(mount);
    const expires = setTimeout(() => {
      if (mount.recovery?.pinned !== pinned) return;
      mount.recovery = undefined;
      pinned.release();
    }, UI_DELIVERY_BOUNDS_V1.deadlineMs);
    expires.unref?.();
    mount.recovery = Object.freeze({ pinned, expires });
  }

  #releaseRecovery(mount: Mount): void {
    const recovery = mount.recovery;
    if (recovery === undefined) return;
    mount.recovery = undefined;
    clearTimeout(recovery.expires);
    recovery.pinned.release();
  }

  #rememberSettlement(
    delivery: Delivery,
    outcome: UiDeliveryHostSettleV1["outcome"] | null,
    result: UiDeliveryHostSettleResultV1,
  ): void {
    this.#settlements.set(
      delivery.id,
      Object.freeze({
        outcome,
        result,
        at: Date.now(),
        mountId: delivery.mount.id,
        predecessorImageId: delivery.predecessorImageId,
        predecessorVersionId: delivery.predecessorVersionId,
        level: delivery.navigation !== undefined,
      }),
    );
    for (const [key, row] of this.#settlements) {
      if (this.#settlements.size <= 256 && Date.now() - row.at <= UI_DELIVERY_BOUNDS_V1.deadlineMs)
        break;
      this.#settlements.delete(key);
    }
  }

  async #produce(
    delivery: Delivery,
    emit: (frame: UiDeliveryFrameV1) => Promise<void>,
  ): Promise<boolean> {
    const mount = delivery.mount;
    const pinned = delivery.pinned;
    const navigation = delivery.navigation;
    // Fence every write, before and after its await: a revoked delivery never writes again, and a
    // write that completed after revocation stops the producer.
    const write = async (frame: UiDeliveryFrameV1): Promise<void> => {
      if (!this.#writable(delivery)) throw new UiDeliveryRevoked();
      await emit(frame);
      if (!this.#writable(delivery)) throw new UiDeliveryRevoked();
    };
    const created = UiBootstrapLease.create({
      attemptId: fresh("pba1_") as `pba1_${string}`,
      versionId: pinned.v,
      ordinal: 0,
      pinned,
      tenantId: this.#options.tenantId,
      session: mount.session,
      me: mount.me,
      scopeSource: this.#options.scopeSource(pinned),
      state: "open",
      ports: {
        pinImage: (imageId) => this.#options.serving.pinImage(imageId),
        retainPending: (imageId, handle) => this.#options.retainPending(imageId, handle),
      },
    });
    delivery.pinnedTransferred = true;
    if (!created.ok) return false;
    const lease = (delivery.lease = created.lease);
    // A lease released by retirement while it was being created must not survive the delivery.
    if (this.#deliveries.get(delivery.id) !== delivery) lease.release("released");
    const uiPlan = pinned.selected?.uiPlan;
    if (uiPlan === undefined) return false;
    let head: ChangeCursor | null;
    try {
      head = await this.#options.acceptHead(pinned);
    } catch {
      return false;
    }
    // Snapshot acquisition is an await: recheck the current attempt before any output.
    if (!this.#writable(delivery)) throw new UiDeliveryRevoked();
    const dependencyAcceptanceDigest = hashCanonicalId(
      "b3:",
      new TextEncoder().encode(JSON.stringify(["ui-frame-accepted-journal-head-v1", head])),
    );
    const transcript = new UiDeliveryTranscriptV1();
    const version = ++mount.version;
    // A level renders under its own Frame address; its open carries the issuing attempt's
    // epoch, route and scope key (an adopted delivery keeps them), never the adopting attempt's.
    const frameId =
      navigation === undefined
        ? UI_NATIVE_FRAME_ROOT_ID_V1
        : uiRouteLevelFrameAddressV1(navigation.target);
    if (navigation !== undefined && lease.scope !== navigation.attempt.scope) {
      await write(
        Object.freeze({
          revision: 1,
          kind: "delivery-abort",
          deliveryId: delivery.id,
          reason: "scope-retired",
        }),
      );
      return true;
    }
    const open: UiDeliveryFrameV1 = Object.freeze({
      revision: 1,
      kind: "delivery-open",
      deliveryId: delivery.id,
      browserClientId: mount.browserClientId,
      releaseImageId: lease.releaseImageId,
      versionId: pinned.v,
      cursor: delivery.cursor,
      servingPinId: delivery.servingPinId,
      predecessorImageId: delivery.predecessorImageId,
      predecessorVersionId: mount.pinned.v,
      predecessorPinId: delivery.predecessorPinId,
      clientScopeEpoch:
        navigation === undefined ? lease.clientScopeEpoch : navigation.attempt.clientScopeEpoch,
      route: navigation === undefined ? mount.route : navigation.attempt.route,
      targetFrameId: frameId,
      targetOccurrenceId: navigation === undefined ? "entry" : navigation.target.routeId,
      navigation:
        navigation === undefined
          ? null
          : Object.freeze({ epoch: navigation.attempt.epoch, target: navigation.target }),
      uiPlanDigest: uiPlan.planDigest,
      nativeDataDigest: nativeDataDigest(pinned),
      clientModules: clientModules(pinned),
    });
    transcript.accept(open);
    // Prelude first: the complete permitted module set and native index identity reach the browser before
    // any native preparation or authored render work starts.
    await write(open);
    let outputFailed = false;
    const stop = new AbortController();
    const signal = AbortSignal.any([delivery.abort.signal, lease.signal, stop.signal]);
    const { target } = navigation ?? {};
    let readPastHead = false;
    const outcome = await this.#options.renderPort.refreshFrame({
      deliveryId: delivery.id,
      releaseImageId: lease.releaseImageId,
      pinned,
      uiPlan,
      url: navigation === undefined ? mount.url : navigation.attempt.url,
      session: lease.session,
      me: lease.me,
      scope: lease.scope,
      acceptedHead: head,
      target:
        target === undefined
          ? { kind: "entry" }
          : Object.freeze({
              kind: "route-level" as const,
              routeId: target.routeId,
              params: target.params,
              ...(Object.hasOwn(target, "search") ? { search: target.search! } : {}),
            }),
      frameId,
      version,
      signal,
      deadline: delivery.abort.signal,
      retainQueryBinding: (handle) => lease.retainBinding(handle),
      readPastHead: () => {
        readPastHead = true;
      },
      emit: {
        record: async (record, observation) => {
          if (signal.aborted || outputFailed) throw new Error("Frame delivery stopped");
          const row = record as {
            readonly type?: unknown;
            readonly id?: unknown;
            readonly version?: unknown;
            readonly key?: unknown;
            readonly r?: unknown;
          };
          const nativeKind =
            row.type === undefined && typeof row.r === "object" && row.r !== null
              ? "records"
              : row.type;
          if (typeof nativeKind !== "string" || row.id !== frameId || row.version !== version) {
            outputFailed = true;
            stop.abort();
            throw new Error("Frame record address differs from selected mount");
          }
          const payload = JSON.stringify(record);
          const envelope: UiDeliveryFrameV1 = Object.freeze({
            revision: 1,
            kind: "record-envelope",
            deliveryId: delivery.id,
            index: transcript.recordCount,
            nativeKind: nativeKind as UiDeliveryNativeKindV1,
            frameId,
            address: typeof row.key === "string" ? row.key : null,
            payloadHash: uiDeliveryPayloadHashV1(payload),
            dependencyAcceptanceDigest,
            ...(observation === undefined ? {} : { observation }),
          });
          const native: UiDeliveryFrameV1 = Object.freeze({
            revision: 1,
            kind: "native-record",
            deliveryId: delivery.id,
            payload,
          });
          try {
            transcript.accept(envelope);
            transcript.accept(native);
            await write(envelope);
            await write(native);
          } catch (error) {
            outputFailed = true;
            stop.abort();
            throw error;
          }
        },
      },
    });
    // A delivery retired while it rendered ends here: no abort, no completion, no settlement.
    if (!this.#writable(delivery)) throw new UiDeliveryRevoked();
    if (signal.aborted || outputFailed || outcome.kind !== "complete") {
      let reason: "deadline" | "cancelled" | "render-failed" | "superseded" = delivery.abort.signal
        .aborted
        ? "deadline"
        : outcome.kind === "deadline"
          ? "deadline"
          : outcome.kind === "cancelled"
            ? "cancelled"
            : "render-failed";
      // Every read of one delivery answers at its accepted head. A commit that moved the
      // journal past it while a route level rendered refuses the level's later reads (coded
      // KST_QUERY_HOST_AUTHORITY_FAILED `frame-snapshot-head-mismatch`); that level was superseded by committed data, not
      // failed, and the browser re-issues it at the new head. Any other render failure, even one
      // that coincides with a commit, stays `render-failed`.
      if (reason === "render-failed" && navigation !== undefined && readPastHead && !outputFailed)
        reason = "superseded";
      const abort: UiDeliveryFrameV1 = Object.freeze({
        revision: 1,
        kind: "delivery-abort",
        deliveryId: delivery.id,
        reason,
      });
      if (reason !== "superseded") {
        await write(abort);
        return true;
      }
      // The browser re-issues the level as soon as it reads this abort, without awaiting its own
      // `superseded` settlement, and the ledger refuses a second unretired delivery of one target
      // (`target`). Retire it in the ledger and release its lease and pin before the frame leaves
      // (it was writable just above); the browser's late settlement answers from the recorded
      // `superseded`.
      mount.navigation.settle(delivery.id, "superseded");
      this.#retire(delivery);
      await emit(abort);
      return true;
    }
    const complete: UiDeliveryFrameV1 = Object.freeze({
      revision: 1,
      kind: "delivery-complete",
      deliveryId: delivery.id,
      recordCount: transcript.recordCount,
      finalHash: transcript.finalHash,
      addressedSetDigest: transcript.addressedSetDigest,
    });
    transcript.accept(complete);
    await write(complete);
    delivery.producedComplete = true;
    return true;
  }
}

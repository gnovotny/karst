/**
 * The gateway's UI delivery routes (`/__karst/ui/*`): frames, settlement, recovery, promotion
 * discard, navigation, route receipts and retirement for a page's server-owned UI mount.
 */
import { sameProjectBrowserCursor } from "@karst/browser-shell/project-browser-protocol";
import {
  ownProjectUiFrameRequestV1,
  ownProjectUiRecoverRequestV1,
  ownProjectUiSettleRequestV1,
  PROJECT_UI_DELIVERY_PATHS_V1,
} from "@karst/browser-shell/project-ui-delivery-protocol";
import type {
  UiDeliveryHostIssueResultV1,
  UiDeliveryHostNavigateV1,
  UiDeliveryHostPromotionProofV1,
  UiDeliveryHostReserveResultV1,
  UiDeliveryHostSettleResultV1,
} from "@karst/app-host/ui-delivery-host-protocol";
import {
  ownUiDeliveryUrlV1,
  ownUiNavigationIntentV1,
  ownUiPromotionDiscardV1,
  ownUiRouteReceiptV1,
  UI_DELIVERY_BOUNDS_V1,
  type UiNavigationAdmissionV1,
  type UiPromotionDiscardResultV1,
  type UiRouteReceiptResultV1,
} from "@karst/atlas";
import {
  UI_BOOTSTRAP_RETENTION_MS,
  uiBootstrapRefusalBody,
  uiBootstrapReloadTargetUnavailable,
} from "@karst/app-host/ui-bootstrap-protocol";
import { projectPublicationUiHandoff } from "../publication-reader.js";
import {
  type ActiveRelease,
  type BrowserClientState,
  cursorKey,
  cursorOf,
  exactLocalProcessManifest,
  type GatewayCore,
  type GatewayPage,
  type GatewayRequest,
  type GatewayRouted,
  json,
  PAGE_USER_CHANGED,
  ProjectHostControlRefusedError,
  releaseHeaders,
  text,
  UI_DELIVERY_USER_BOUND_PATHS,
  type UiLevelDelivery,
} from "./shared.js";
import type { ProjectBrowserUiDeliveryHostAuthority } from "../project-browser-service.js";

const hostRefused = (error: unknown): boolean => error instanceof ProjectHostControlRefusedError;

function uiPromotionProof(
  previous: ActiveRelease,
  next: ActiveRelease,
): UiDeliveryHostPromotionProofV1 | null {
  // A live Frame target is owned by the installed host. Distinct local processes cannot share
  // its mount or pinned predecessor; their successor takes the existing exact reload path.
  const previousHost = exactLocalProcessManifest(previous.record);
  const nextHost = exactLocalProcessManifest(next.record);
  if (
    previousHost.token !== nextHost.token ||
    previousHost.endpoint.host !== nextHost.endpoint.host ||
    previousHost.endpoint.port !== nextHost.endpoint.port
  )
    return null;
  // The build paired the server sites against the release it followed; any other mount reloads.
  const handoff = projectPublicationUiHandoff(next.publication);
  if (
    handoff === undefined ||
    handoff.previous !== previous.publication.material.publicationDigest ||
    previous.release.stylesheet.path !== next.release.stylesheet.path ||
    previous.release.stylesheet.digest !== next.release.stylesheet.digest ||
    previous.release.stylesheet.bytes !== next.release.stylesheet.bytes
  )
    return null;
  return Object.freeze({
    previousRosterId: handoff.previousRosterId,
    nextRosterId: handoff.nextRosterId,
    correspondingServerSites: handoff.correspondingServerSites,
    stylesheetEqual: true,
  });
}

const UI_LEVEL_OUTCOMES_BOUND = 256;

/**
 * Newest distinct releases whose completed levels stay recoverable. A release holds its whole
 * publication, so an outcome older than these keeps only its result.
 */
const UI_LEVEL_RECOVERABLE_RELEASES = 4;

/** Exported for its retention test; `Release` is the gateway's active release. */
export function rememberLevelOutcome<Release extends object>(
  state: {
    uiLevelOutcomes?: Map<
      string,
      Readonly<{ outcome: "complete" | "released" | "terminal" | "superseded"; selected?: Release }>
    >;
  },
  deliveryId: string,
  outcome: "complete" | "released" | "terminal" | "superseded",
  selected?: Release,
): void {
  const outcomes = (state.uiLevelOutcomes ??= new Map());
  outcomes.delete(deliveryId);
  // Only a completed level is recovered by the release it streamed.
  outcomes.set(
    deliveryId,
    Object.freeze({
      outcome,
      ...(selected === undefined || outcome !== "complete" ? {} : { selected }),
    }),
  );
  for (const key of outcomes.keys()) {
    if (outcomes.size <= UI_LEVEL_OUTCOMES_BOUND) break;
    outcomes.delete(key);
  }
  const recoverable = new Set<Release>();
  for (const [key, entry] of [...outcomes].reverse()) {
    if (entry.selected === undefined) continue;
    if (recoverable.has(entry.selected) || recoverable.size < UI_LEVEL_RECOVERABLE_RELEASES)
      recoverable.add(entry.selected);
    else outcomes.set(key, Object.freeze({ outcome: entry.outcome }));
  }
}

type Mounted = NonNullable<BrowserClientState["uiMount"]>;

export function uiDeliveryRoutes(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): GatewayRouted {
  const { pathname } = rq;
  const { client } = page;
  if (
    UI_DELIVERY_USER_BOUND_PATHS.has(pathname) &&
    client?.uiMount !== undefined &&
    client.uiMount.userId !== rq.requestUserId
  ) {
    return json(
      {
        revision: 1,
        kind: "reload-required",
        reason: "identity-changed",
        ...PAGE_USER_CHANGED,
      },
      409,
    );
  }
  if (pathname === PROJECT_UI_DELIVERY_PATHS_V1.frames) return framesRoute(core, rq, page);
  if (pathname === PROJECT_UI_DELIVERY_PATHS_V1.settle) return settleRoute(core, rq, page);
  if (pathname === PROJECT_UI_DELIVERY_PATHS_V1.recover) return recoverRoute(core, rq, page);
  if (pathname === PROJECT_UI_DELIVERY_PATHS_V1.discardPromotion)
    return discardPromotionRoute(core, rq, page);
  if (
    pathname === PROJECT_UI_DELIVERY_PATHS_V1.navigate ||
    pathname === PROJECT_UI_DELIVERY_PATHS_V1.receipt
  ) {
    return navigationRoute(core, rq, page);
  }
  if (pathname === PROJECT_UI_DELIVERY_PATHS_V1.retire) return retireRoute(core, rq, page);
  return undefined;
}

/**
 * Navigation intent admission. The host ledger orders intents, validates the destination and retires
 * obsolete deliveries; the gateway mirrors that retirement for its own streams and never lets a
 * late older admission undo a newer one.
 */
async function navigateMount(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  state: BrowserClientState,
  mount: Mounted,
  host: ProjectBrowserUiDeliveryHostAuthority,
  intent: ReturnType<typeof ownUiNavigationIntentV1>,
): Promise<Response> {
  const { clients } = core;
  const { clientId } = page;
  if (
    intent.epoch <= Math.max(state.uiNavigationEpoch ?? 0, state.uiDiscardedPromotionEpoch ?? 0)
  ) {
    return json(
      { revision: 1, kind: "navigation-refused", epoch: intent.epoch, reason: "superseded" },
      409,
      mount.selected.release,
    );
  }
  // A levelled promotion names only the feed cursor it was issued; the gateway derives the
  // promoted release and its certified proof from its own records, exactly as for an island promotion.
  let promoted: ActiveRelease | undefined;
  let promotion: UiDeliveryHostNavigateV1["promotion"];
  if (intent.promotion !== undefined) {
    const selected = core.active;
    const proof = selected === null ? null : uiPromotionProof(mount.selected, selected);
    if (
      selected === null ||
      !state.issued.has(cursorKey(intent.promotion)) ||
      !sameProjectBrowserCursor(intent.promotion, cursorOf(selected.record.promotionCursor)) ||
      selected.record.selection !== undefined ||
      proof === null
    ) {
      return json(
        {
          revision: 1,
          kind: "navigation-refused",
          epoch: intent.epoch,
          reason: "unsupported",
        },
        409,
        mount.selected.release,
      );
    }
    promoted = selected;
    promotion = Object.freeze({
      versionId: selected.release.versionId,
      cursor: cursorOf(selected.record.promotionCursor),
      promotionProof: proof,
    });
  }
  if (promotion !== undefined) {
    state.uiRequestedPromotionEpoch = Math.max(state.uiRequestedPromotionEpoch ?? 0, intent.epoch);
  }
  let admission: UiNavigationAdmissionV1;
  try {
    admission = await host.navigate(
      mount.selected.record,
      Object.freeze({
        revision: 1,
        kind: "navigate",
        mountId: mount.mountId,
        intent,
        ...(promotion === undefined ? {} : { promotion }),
      }),
      rq.mintAssertion,
    );
  } catch (error) {
    // A refused proof (for example one past the host's request bound) never fits on retry.
    if (promotion !== undefined && hostRefused(error)) {
      if (state.uiRequestedPromotionEpoch === intent.epoch)
        state.uiRequestedPromotionEpoch = undefined;
      return json(
        {
          revision: 1,
          kind: "navigation-refused",
          epoch: intent.epoch,
          reason: "unsupported",
        },
        409,
        mount.selected.release,
      );
    }
    return text("project-ui-delivery-unavailable", 503);
  }
  if (
    clients.get(clientId!) !== state ||
    state.uiMount !== mount ||
    state.uiFailedDelivery !== undefined ||
    state.uiRecoveryIssued === true
  ) {
    return json(
      {
        revision: 1,
        kind: "navigation-refused",
        epoch: intent.epoch,
        reason: "image-unavailable",
      },
      409,
    );
  }
  if (intent.epoch <= (state.uiDiscardedPromotionEpoch ?? 0)) {
    if (admission.kind === "navigation-accepted" && promotion !== undefined) {
      try {
        await host.discardPromotion(
          mount.selected.record,
          Object.freeze({
            revision: 1,
            kind: "discard-promotion",
            mountId: mount.mountId,
            epoch: intent.epoch,
          }),
          rq.mintAssertion,
        );
      } catch {
        return text("project-ui-discard-unavailable", 503);
      }
    }
    return json(
      { revision: 1, kind: "navigation-refused", epoch: intent.epoch, reason: "superseded" },
      409,
      mount.selected.release,
    );
  }
  if (admission.kind !== "navigation-accepted") {
    if (state.uiRequestedPromotionEpoch === intent.epoch)
      state.uiRequestedPromotionEpoch = undefined;
    return json(admission, 409, mount.selected.release);
  }
  if (
    promoted !== undefined &&
    (admission.releaseImageId === state.uiReleaseImageId ||
      admission.versionId !== promoted.release.versionId)
  ) {
    return text("project-ui-delivery-unavailable", 503);
  }
  if (admission.epoch > (state.uiNavigationEpoch ?? 0)) {
    state.uiNavigationEpoch = admission.epoch;
    if (promoted === undefined && admission.epoch > (state.uiRequestedPromotionEpoch ?? 0)) {
      state.uiRequestedPromotionEpoch = undefined;
    }
    // Every newer accepted attempt supersedes an uncommitted promotion (the host released B).
    state.uiPromotion =
      promoted === undefined
        ? undefined
        : Object.freeze({
            epoch: admission.epoch,
            selected: promoted,
            releaseImageId: admission.releaseImageId,
          });
    for (const [id, level] of state.uiLevels ?? []) {
      if (admission.adopted.includes(id)) level.epoch = admission.epoch;
      else if (level.epoch < admission.epoch) {
        level.cancel();
        state.uiLevels!.delete(id);
        rememberLevelOutcome(state, id, "superseded");
      }
    }
    // The host retired an in-flight same-image refresh with the old route.
    const refresh = state.uiDelivery;
    if (refresh !== undefined && refresh.selected === mount.selected) {
      refresh.cancelDeadline();
      state.uiDelivery = undefined;
      state.uiSettledDelivery = Object.freeze({
        deliveryId: refresh.deliveryId,
        outcome: "superseded",
        selected: refresh.selected,
        predecessor: mount.selected,
        predecessorImageId: state.uiReleaseImageId!,
      });
    }
  }
  return json(admission, 200, mount.selected.release);
}

/** One server route level of an accepted navigation, streamed beside its sibling levels. */
async function levelDelivery(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  state: BrowserClientState,
  mount: Mounted,
  host: ProjectBrowserUiDeliveryHostAuthority,
  requested: Extract<ReturnType<typeof ownProjectUiFrameRequestV1>, { kind: "navigation" }>,
): Promise<Response> {
  const { clients } = core;
  const { request } = rq;
  const { clientId } = page;
  if (
    requested.epoch < (state.uiNavigationEpoch ?? 0) ||
    requested.epoch <= (state.uiDiscardedPromotionEpoch ?? 0)
  )
    return text("project-ui-delivery-superseded", 409);
  if (clients.get(clientId!) !== state || core.phase !== "active")
    return text("project-ui-delivery-unavailable", 503);
  let issued: UiDeliveryHostIssueResultV1;
  try {
    issued = await host.issue(
      mount.selected.record,
      Object.freeze({
        revision: 1,
        kind: "issue",
        mountId: mount.mountId,
        trigger: Object.freeze({
          kind: "navigation" as const,
          epoch: requested.epoch,
          routeId: requested.routeId,
        }),
      }),
      rq.mintAssertion,
    );
  } catch {
    return text("project-ui-delivery-unavailable", 503);
  }
  if (issued.kind !== "issued") return json(issued, 409, mount.selected.release);
  const deliveryId = issued.deliveryId;
  const retireHost = (outcome: "released" | "superseded"): void => {
    void host
      .settle(
        mount.selected.record,
        Object.freeze({ revision: 1, kind: "settle", deliveryId, outcome }),
      )
      .catch(() => undefined);
  };
  // Fence after the await: a newer navigation seen here meanwhile already retired this level.
  if (
    clients.get(clientId!) !== state ||
    state.uiMount !== mount ||
    requested.epoch < (state.uiNavigationEpoch ?? 0) ||
    requested.epoch <= (state.uiDiscardedPromotionEpoch ?? 0) ||
    state.uiFailedDelivery !== undefined ||
    state.uiRecoveryIssued === true
  ) {
    retireHost("superseded");
    return text("project-ui-delivery-superseded", 409);
  }
  const abort = new AbortController();
  const timer = setTimeout(() => {
    if (state.uiLevels?.get(deliveryId) !== level) return;
    level.cancel();
    state.uiLevels.delete(deliveryId);
    rememberLevelOutcome(state, deliveryId, "released");
    retireHost("released");
  }, UI_DELIVERY_BOUNDS_V1.deadlineMs);
  timer.unref?.();
  // A level of the promotion attempt streams B's release; every other level the mount's own.
  const selected =
    state.uiPromotion?.epoch === requested.epoch ? state.uiPromotion.selected : mount.selected;
  const level: UiLevelDelivery = {
    deliveryId,
    epoch: requested.epoch,
    hostRecord: mount.selected.record,
    selected,
    cancel: () => {
      clearTimeout(timer);
      abort.abort();
    },
  };
  (state.uiLevels ??= new Map()).set(deliveryId, level);
  let body: ReadableStream<Uint8Array>;
  try {
    body = await host.open(
      mount.selected.record,
      Object.freeze({ revision: 1, kind: "open", deliveryId }),
      AbortSignal.any([request.signal, abort.signal]),
      rq.mintAssertion,
    );
  } catch {
    if (state.uiLevels.get(deliveryId) === level) {
      level.cancel();
      state.uiLevels.delete(deliveryId);
      rememberLevelOutcome(state, deliveryId, "released");
      retireHost("released");
      return text("project-ui-delivery-unavailable", 503);
    }
    return text("project-ui-delivery-superseded", 409);
  }
  if (state.uiLevels.get(deliveryId) !== level) {
    void body.cancel().catch(() => undefined);
    return text("project-ui-delivery-superseded", 409);
  }
  const reader = body.getReader();
  let total = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          if (abort.signal.aborted) throw new Error("UI level delivery retired");
          const next = await reader.read();
          if (next.done) {
            controller.close();
            return;
          }
          total += next.value.byteLength;
          if (total > UI_DELIVERY_BOUNDS_V1.answerBytes)
            throw new RangeError("UI delivery answer bound exceeded");
          controller.enqueue(next.value);
        } catch (error) {
          void reader.cancel().catch(() => undefined);
          controller.error(error);
        }
      },
      cancel() {
        void reader.cancel().catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
  const headers = releaseHeaders(selected.release);
  headers.set("content-type", "application/x-ndjson");
  headers.set("x-karst-ui-delivery-id", deliveryId);
  headers.set("cache-control", "no-store");
  return new Response(stream, { headers });
}

/**
 * Settle one level delivery. A level the gateway or host already retired answers `superseded`
 * for every later report; only a current, host-proved level completes, and completion is
 * provisional until the route receipt.
 */
async function settleLevel(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  state: BrowserClientState,
  deliveryId: string,
  outcome: "complete" | "released" | "terminal" | "superseded",
): Promise<Response> {
  const { options } = core;
  const release = state.uiMount?.selected.release;
  const recorded = state.uiLevelOutcomes?.get(deliveryId)?.outcome;
  const level = state.uiLevels?.get(deliveryId);
  if (level === undefined) {
    if (recorded === outcome)
      return json({ revision: 1, kind: "settled", deliveryId }, 200, release);
    if (recorded === "superseded")
      return json({ revision: 1, kind: "superseded", deliveryId }, 409, release);
    return json(
      { revision: 1, kind: "terminal", deliveryId, reason: "host-settlement-mismatch" },
      409,
      release,
    );
  }
  let settlement: UiDeliveryHostSettleResultV1;
  try {
    settlement = await options.application!.uiDelivery!.settle(
      level.hostRecord,
      Object.freeze({
        revision: 1,
        kind: "settle",
        deliveryId,
        outcome,
      }),
      rq.mintAssertion,
    );
  } catch {
    return text("project-ui-settle-unavailable", 503);
  }
  if (level.epoch <= (state.uiDiscardedPromotionEpoch ?? 0)) {
    return json({ revision: 1, kind: "superseded", deliveryId }, 409, release);
  }
  if (state.uiLevels?.get(deliveryId) === level) {
    level.cancel();
    state.uiLevels.delete(deliveryId);
  }
  const actual = settlement.kind === "settled" ? settlement.outcome : "terminal";
  rememberLevelOutcome(state, deliveryId, actual, level.selected);
  if (
    actual === "terminal" &&
    state.uiMount !== undefined &&
    outcome !== "superseded" &&
    state.uiFailedDelivery === undefined &&
    state.uiRecoveryIssued !== true
  ) {
    state.uiFailedDelivery = Object.freeze({
      deliveryId,
      predecessor: state.uiMount.selected,
      predecessorImageId: state.uiReleaseImageId!,
      failed: level.selected,
    });
  }
  if (actual === outcome)
    return json({ revision: 1, kind: "settled", deliveryId }, 200, level.selected.release);
  if (actual === "superseded")
    return json({ revision: 1, kind: "superseded", deliveryId }, 409, level.selected.release);
  return json(
    {
      revision: 1,
      kind: "terminal",
      deliveryId,
      reason: settlement.kind === "terminal" ? settlement.reason : "host-settlement-mismatch",
    },
    409,
    level.selected.release,
  );
}

/**
 * A newer route intent preempted a levelled promotion after its application began.
 * The host reserves the one coherent image it holds (B while the promotion is in flight) for a
 * document at the newest destination; nothing is recorded as a failed transition.
 */
async function handoffMount(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
  body: unknown,
): Promise<Response> {
  const { options, mintAttemptId, clients, settleHost, lifetimes, reloadCookie } = core;
  const { client, clientId } = page;
  let url: ReturnType<typeof ownUiDeliveryUrlV1>;
  try {
    if (
      body === null ||
      typeof body !== "object" ||
      Object.keys(body).length !== 3 ||
      (body as { revision?: unknown }).revision !== 1
    )
      throw new TypeError("handoff");
    url = ownUiDeliveryUrlV1((body as { url?: unknown }).url);
  } catch {
    return text("project-ui-recovery-invalid", 400);
  }
  const host = options.application?.uiDelivery;
  const mount = client?.uiMount;
  if (
    client === undefined ||
    mount === undefined ||
    host?.handoff === undefined ||
    client.uiRecoveryIssued === true
  ) {
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("not-issued")), 409);
  }
  const attemptId = mintAttemptId();
  const reserveRevision = core.admissionRevision;
  let reserved: UiDeliveryHostReserveResultV1;
  try {
    reserved = await host.handoff(
      mount.selected.record,
      Object.freeze({
        revision: 1,
        kind: "handoff",
        mountId: mount.mountId,
        attemptId,
        url,
      }),
      rq.mintAssertion,
    );
  } catch {
    return json(
      uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("host-unavailable")),
      503,
    );
  }
  const promoted = client.uiPromotion;
  const selected =
    reserved.kind !== "reserved"
      ? undefined
      : promoted?.releaseImageId === reserved.releaseImageId
        ? promoted.selected
        : client.uiReleaseImageId === reserved.releaseImageId
          ? mount.selected
          : undefined;
  if (
    reserved.kind !== "reserved" ||
    selected === undefined ||
    core.admissionRevision !== reserveRevision ||
    clients.get(clientId!) !== client ||
    client.uiMount !== mount
  ) {
    if (reserved.kind === "reserved") settleHost(mount.selected.record, attemptId, "released");
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("selection-moved")), 409);
  }
  // The host retired every delivery of the mount; mirror that for the gateway's streams.
  for (const [id, level] of client.uiLevels ?? []) {
    level.cancel();
    rememberLevelOutcome(client, id, "superseded");
  }
  client.uiLevels?.clear();
  const lifetime = lifetimes.issueReloadTarget({
    attemptId,
    clientId: clientId!,
    selected,
    cursor: cursorOf(selected.record.promotionCursor),
    userId: rq.requestUserId,
    releaseImageId: reserved.releaseImageId,
    url: reserved.url,
  });
  client.uiRecoveryIssued = true;
  client.uiPromotion = undefined;
  const response = json(
    {
      revision: 1,
      kind: "reload-target-reserved",
      reloadTargetId: lifetime.attemptId,
      cursor: lifetime.cursor,
      release: lifetime.release,
      url: reserved.url,
    },
    200,
    lifetime.release,
  );
  response.headers.set(
    "set-cookie",
    `${reloadCookie}=${lifetime.attemptId}; Path=/; Max-Age=${String(UI_BOOTSTRAP_RETENTION_MS / 1000)}; SameSite=Strict; HttpOnly`,
  );
  return response;
}

async function framesRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { options, clients } = core;
  const { request } = rq;
  const { client, clientId } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-ui-delivery-refused", 415);
  }
  const mount = client?.uiMount;
  const host = options.application?.uiDelivery;
  if (
    mount === undefined ||
    host === undefined ||
    client?.installed === undefined ||
    client.uiFailedDelivery !== undefined ||
    client.uiRecoveryIssued === true
  ) {
    return text("project-ui-mount-refused", 409);
  }
  let requested;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > UI_DELIVERY_BOUNDS_V1.requestBytes)
      return text("project-ui-delivery-too-large", 413);
    requested = ownProjectUiFrameRequestV1(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
    );
  } catch {
    return text("project-ui-delivery-invalid", 400);
  }
  if (requested.kind === "navigation")
    return levelDelivery(core, rq, page, client, mount, host, requested);
  if (client.uiDelivery !== undefined) return text("project-ui-delivery-busy", 409);
  const selected = requested.kind === "refresh" ? mount.selected : core.active;
  if (selected === null || clients.get(clientId!) !== client || core.phase !== "active") {
    return text("project-ui-delivery-unavailable", 503);
  }
  if (
    requested.kind === "promotion" &&
    (!client.issued.has(cursorKey(requested.cursor)) ||
      !sameProjectBrowserCursor(requested.cursor, cursorOf(selected.record.promotionCursor)) ||
      selected.record.selection !== undefined)
  ) {
    return text("project-ui-delivery-superseded", 409);
  }
  const promotionProof =
    requested.kind === "promotion" ? uiPromotionProof(mount.selected, selected) : null;
  if (requested.kind === "promotion" && promotionProof === null) {
    return json(
      { revision: 1, kind: "reload-required", reason: "successor-is-not-frame-compatible" },
      409,
      selected.release,
    );
  }
  const trigger =
    requested.kind === "promotion"
      ? Object.freeze({
          kind: "promotion" as const,
          versionId: selected.release.versionId,
          cursor: cursorOf(selected.record.promotionCursor),
          promotionProof: promotionProof!,
        })
      : client.lastDurableInvocationId === undefined
        ? Object.freeze({ kind: "query-change" as const })
        : Object.freeze({
            kind: "durable-action" as const,
            invocationId: client.lastDurableInvocationId,
          });
  let issued;
  try {
    issued = await host.issue(
      mount.selected.record,
      Object.freeze({
        revision: 1,
        kind: "issue",
        mountId: mount.mountId,
        trigger,
      }),
      rq.mintAssertion,
    );
  } catch (error) {
    // A refused proof (for example one past the host's request bound) never fits on retry.
    if (hostRefused(error)) {
      return json(
        { revision: 1, kind: "reload-required", reason: "host-refused-issue" },
        409,
        selected.release,
      );
    }
    return text("project-ui-delivery-unavailable", 503);
  }
  if (issued.kind === "reload-required") return json(issued, 409, selected.release);
  if (issued.kind !== "issued") return json(issued, 409, mount.selected.release);
  if (
    trigger.kind === "durable-action" &&
    client.lastDurableInvocationId === trigger.invocationId
  ) {
    client.lastDurableInvocationId = undefined;
  }
  if (
    clients.get(clientId!) !== client ||
    client.uiMount !== mount ||
    client.uiDelivery !== undefined ||
    (requested.kind === "promotion" && core.active !== selected)
  ) {
    void host
      .settle(
        mount.selected.record,
        Object.freeze({
          revision: 1,
          kind: "settle",
          deliveryId: issued.deliveryId,
          outcome: "released",
        }),
      )
      .catch(() => undefined);
    return text("project-ui-delivery-superseded", 409);
  }
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort();
    if (client.uiDelivery?.deliveryId === issued.deliveryId) {
      client.uiDelivery = undefined;
      void host
        .settle(
          mount.selected.record,
          Object.freeze({
            revision: 1,
            kind: "settle",
            deliveryId: issued.deliveryId,
            outcome: "released",
          }),
        )
        .catch(() => undefined);
    }
  }, UI_DELIVERY_BOUNDS_V1.deadlineMs);
  timer.unref?.();
  const cancelDeadline = (): void => {
    clearTimeout(timer);
    deadline.abort();
  };
  client.uiDelivery = Object.freeze({
    deliveryId: issued.deliveryId,
    releaseImageId: issued.releaseImageId,
    hostRecord: mount.selected.record,
    selected,
    cancelDeadline,
  });
  let body: ReadableStream<Uint8Array>;
  try {
    body = await host.open(
      mount.selected.record,
      Object.freeze({
        revision: 1,
        kind: "open",
        deliveryId: issued.deliveryId,
      }),
      AbortSignal.any([request.signal, deadline.signal]),
      rq.mintAssertion,
    );
  } catch {
    cancelDeadline();
    client.uiDelivery = undefined;
    void host
      .settle(
        mount.selected.record,
        Object.freeze({
          revision: 1,
          kind: "settle",
          deliveryId: issued.deliveryId,
          outcome: "released",
        }),
      )
      .catch(() => undefined);
    return text("project-ui-delivery-unavailable", 503);
  }
  const reader = body.getReader();
  let total = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const next = await reader.read();
          if (next.done) {
            controller.close();
            return;
          }
          total += next.value.byteLength;
          if (total > UI_DELIVERY_BOUNDS_V1.answerBytes)
            throw new RangeError("UI delivery answer bound exceeded");
          controller.enqueue(next.value);
        } catch (error) {
          void reader.cancel().catch(() => undefined);
          // The browser may already have painted records. It still owns settlement on a
          // separate request; the deadline bounds a client that disappeared entirely.
          controller.error(error);
        }
      },
      cancel() {
        void reader.cancel().catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
  const headers = releaseHeaders(selected.release);
  headers.set("content-type", "application/x-ndjson");
  headers.set("x-karst-ui-delivery-id", issued.deliveryId);
  headers.set("cache-control", "no-store");
  return new Response(stream, { headers });
}

async function settleRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { options } = core;
  const { request } = rq;
  const { client } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-ui-settle-refused", 415);
  }
  if (client === undefined) return text("project-client-refused", 403);
  let settled;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > UI_DELIVERY_BOUNDS_V1.requestBytes)
      return text("project-ui-settle-too-large", 413);
    settled = ownProjectUiSettleRequestV1(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
    );
  } catch {
    return text("project-ui-settle-invalid", 400);
  }
  if (
    client.uiLevels?.has(settled.deliveryId) === true ||
    client.uiLevelOutcomes?.has(settled.deliveryId) === true
  ) {
    return settleLevel(core, rq, page, client, settled.deliveryId, settled.outcome);
  }
  if (
    client.uiSettledDelivery?.deliveryId === settled.deliveryId &&
    client.uiSettledDelivery.outcome === "superseded"
  ) {
    // A retired refresh stays retired: a late completion or failure report is inert.
    return settled.outcome === "superseded"
      ? json(
          { revision: 1, kind: "settled", deliveryId: settled.deliveryId },
          200,
          client.uiSettledDelivery.selected.release,
        )
      : json(
          { revision: 1, kind: "superseded", deliveryId: settled.deliveryId },
          409,
          client.uiSettledDelivery.selected.release,
        );
  }
  if (
    client?.uiSettledDelivery?.deliveryId === settled.deliveryId &&
    client.uiSettledDelivery.outcome === settled.outcome
  ) {
    return json(
      { revision: 1, kind: "settled", deliveryId: settled.deliveryId },
      200,
      client.uiSettledDelivery.selected.release,
    );
  }
  if (
    client?.uiSettledDelivery?.deliveryId === settled.deliveryId &&
    client.uiSettledDelivery.outcome === "terminal"
  ) {
    return settled.outcome === "terminal"
      ? json(
          { revision: 1, kind: "settled", deliveryId: settled.deliveryId },
          200,
          client.uiSettledDelivery.selected.release,
        )
      : json(
          {
            revision: 1,
            kind: "terminal",
            deliveryId: settled.deliveryId,
            reason: "host-terminal-settlement",
          },
          409,
          client.uiSettledDelivery.selected.release,
        );
  }
  const delivery = client?.uiDelivery;
  if (delivery === undefined) return text("project-ui-delivery-not-issued", 409);
  if (settled.deliveryId !== delivery.deliveryId)
    return text("project-ui-delivery-not-issued", 409);
  let hostSettlement: UiDeliveryHostSettleResultV1;
  try {
    hostSettlement = await options.application!.uiDelivery!.settle(
      delivery.hostRecord,
      Object.freeze({
        revision: 1,
        kind: "settle",
        deliveryId: delivery.deliveryId,
        outcome: settled.outcome,
      }),
      rq.mintAssertion,
    );
  } catch {
    return text("project-ui-settle-unavailable", 503);
  }
  delivery.cancelDeadline();
  client.uiDelivery = undefined;
  const terminalSettlement =
    hostSettlement.kind !== "settled" || hostSettlement.outcome !== settled.outcome;
  const actualOutcome = terminalSettlement ? ("terminal" as const) : settled.outcome;
  client.uiSettledDelivery = Object.freeze({
    deliveryId: delivery.deliveryId,
    outcome: actualOutcome,
    selected: delivery.selected,
    predecessor: client.uiMount!.selected,
    predecessorImageId: client.uiReleaseImageId!,
  });
  if (actualOutcome === "terminal" && client.uiMount !== undefined) {
    client.uiFailedDelivery = Object.freeze({
      deliveryId: delivery.deliveryId,
      predecessor: client.uiMount.selected,
      predecessorImageId: client.uiReleaseImageId!,
      failed: delivery.selected,
    });
  }
  if (terminalSettlement) {
    return json(
      {
        revision: 1,
        kind: "terminal",
        deliveryId: delivery.deliveryId,
        reason:
          hostSettlement.kind === "terminal" ? hostSettlement.reason : "host-settlement-mismatch",
      },
      409,
      delivery.selected.release,
    );
  }
  if (settled.outcome === "complete" && delivery.selected !== client.uiMount?.selected) {
    client.uiMount = Object.freeze({ ...client.uiMount!, selected: delivery.selected });
    client.uiReleaseImageId = delivery.releaseImageId;
    client.uiCommittedRelease = delivery.selected;
  }
  return json(
    { revision: 1, kind: "settled", deliveryId: delivery.deliveryId },
    200,
    delivery.selected.release,
  );
}

async function recoverRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const {
    options,
    mintAttemptId,
    settleHost,
    clients,
    failedTransitionByTarget,
    lifetimes,
    reloadCookie,
  } = core;
  const { request } = rq;
  const { client, clientId } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-ui-recovery-refused", 415);
  }
  let recovery: unknown;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > UI_DELIVERY_BOUNDS_V1.requestBytes)
      return text("project-ui-recovery-too-large", 413);
    recovery = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return text("project-ui-recovery-invalid", 400);
  }
  if ((recovery as { kind?: unknown } | null)?.kind === "handoff")
    return handoffMount(core, rq, page, recovery);
  let recoveryRequest: ReturnType<typeof ownProjectUiRecoverRequestV1>;
  try {
    recoveryRequest = ownProjectUiRecoverRequestV1(recovery);
  } catch {
    return text("project-ui-recovery-invalid", 400);
  }
  if (
    client === undefined ||
    client.uiMount === undefined ||
    options.application?.bootstrap === undefined ||
    options.application.uiDelivery === undefined ||
    client.uiRecoveryIssued === true ||
    (client.uiFailedDelivery !== undefined && "epoch" in client.uiFailedDelivery)
  ) {
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("not-issued")), 409);
  }
  const mount = client.uiMount;
  const recoveryEpoch = client.uiNavigationEpoch;
  let failed: BrowserClientState["uiFailedDelivery"];
  if ("epoch" in recoveryRequest) {
    if (
      recoveryRequest.epoch !== recoveryEpoch ||
      client.uiFailedDelivery !== undefined ||
      recoveryRequest.epoch <= (client.uiDiscardedPromotionEpoch ?? 0)
    ) {
      return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("not-issued")), 409);
    }
    failed = Object.freeze({
      epoch: recoveryRequest.epoch,
      predecessor: mount.selected,
      predecessorImageId: client.uiReleaseImageId!,
      failed:
        client.uiPromotion?.epoch === recoveryEpoch ? client.uiPromotion.selected : mount.selected,
    });
  } else {
    const deliveryId = recoveryRequest.deliveryId;
    failed =
      client.uiFailedDelivery?.deliveryId === deliveryId ? client.uiFailedDelivery : undefined;
    if (
      failed === undefined &&
      client.uiSettledDelivery?.deliveryId === deliveryId &&
      client.uiSettledDelivery.outcome === "complete"
    ) {
      failed = Object.freeze({
        deliveryId,
        predecessor: client.uiSettledDelivery.predecessor,
        predecessorImageId: client.uiSettledDelivery.predecessorImageId,
        failed: client.uiSettledDelivery.selected,
      });
    }
    // A level that completed and whose transition failed afterwards (its route receipt refused
    // or unanswered, or B's local commit threw): the failed release is the one it streamed.
    const completedLevel = client.uiLevelOutcomes?.get(recoveryRequest.deliveryId);
    if (
      failed === undefined &&
      completedLevel?.outcome === "complete" &&
      completedLevel.selected !== undefined
    ) {
      failed = Object.freeze({
        deliveryId,
        predecessor: client.uiMount.selected,
        predecessorImageId: client.uiReleaseImageId!,
        failed: completedLevel.selected,
      });
    }
    const inFlightLevel = client.uiLevels?.get(recoveryRequest.deliveryId);
    if (failed === undefined && inFlightLevel !== undefined) {
      failed = Object.freeze({
        deliveryId,
        predecessor: client.uiMount.selected,
        predecessorImageId: client.uiReleaseImageId!,
        failed: inFlightLevel.selected,
      });
      inFlightLevel.cancel();
      client.uiLevels!.delete(recoveryRequest.deliveryId);
      rememberLevelOutcome(client, recoveryRequest.deliveryId, "terminal");
      try {
        await options.application.uiDelivery?.settle(
          inFlightLevel.hostRecord,
          Object.freeze({
            revision: 1,
            kind: "settle",
            deliveryId,
            outcome: "terminal",
          }),
          rq.mintAssertion,
        );
      } catch {
        /* the exact reserve below independently proves the image is still retained */
      }
    }
    if (failed === undefined && client.uiDelivery?.deliveryId === deliveryId) {
      failed = Object.freeze({
        deliveryId,
        predecessor: client.uiMount.selected,
        predecessorImageId: client.uiReleaseImageId!,
        failed: client.uiDelivery.selected,
      });
      client.uiDelivery.cancelDeadline();
      client.uiDelivery = undefined;
      try {
        await options.application.uiDelivery?.settle(
          failed.predecessor.record,
          Object.freeze({
            revision: 1,
            kind: "settle",
            deliveryId,
            outcome: "terminal",
          }),
          rq.mintAssertion,
        );
      } catch {
        /* the exact reserve below independently proves A is still retained */
      }
    }
  }
  if (failed === undefined) {
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("not-issued")), 409);
  }
  client.uiFailedDelivery = failed;
  const attemptId = mintAttemptId();
  const reserveRevision = core.admissionRevision;
  let reserved: UiDeliveryHostReserveResultV1;
  try {
    reserved = await options.application.uiDelivery.recover(
      failed.predecessor.record,
      Object.freeze({
        ...recoveryRequest,
        attemptId,
        mountId: mount.mountId,
      }),
      rq.mintAssertion,
    );
  } catch {
    return json(
      uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("host-unavailable")),
      503,
    );
  }
  if (reserved.kind !== "reserved" || reserved.releaseImageId !== failed.predecessorImageId) {
    if (reserved.kind === "reserved") settleHost(failed.predecessor.record, attemptId, "released");
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("selection-moved")), 409);
  }
  if (
    core.admissionRevision !== reserveRevision ||
    clients.get(clientId!) !== client ||
    client.uiFailedDelivery !== failed ||
    client.uiMount !== mount ||
    ("epoch" in recoveryRequest && client.uiNavigationEpoch !== recoveryEpoch)
  ) {
    settleHost(failed.predecessor.record, attemptId, "released");
    return json(uiBootstrapRefusalBody(uiBootstrapReloadTargetUnavailable("selection-moved")), 409);
  }
  for (const pending of failedTransitionByTarget.keys()) {
    if (lifetimes.get(pending)?.live !== true) failedTransitionByTarget.delete(pending);
  }
  // The host selected the exact URL too: the last confirmed completed route of a route level, the
  // document's own route otherwise. The document request must name it (reloadTargetDocument).
  const lifetime = lifetimes.issueReloadTarget({
    attemptId,
    clientId: clientId!,
    selected: failed.predecessor,
    cursor: cursorOf(failed.predecessor.record.promotionCursor),
    userId: rq.requestUserId,
    releaseImageId: reserved.releaseImageId,
    url: reserved.url,
  });
  // Only a failed image transition is held on the feed; a failed same-image route is not one.
  if (failed.failed !== failed.predecessor) {
    failedTransitionByTarget.set(
      attemptId,
      cursorKey(cursorOf(failed.failed.record.promotionCursor)),
    );
  }
  client.uiFailedDelivery = undefined;
  client.uiRecoveryIssued = true;
  client.uiPromotion = undefined;
  if ("epoch" in recoveryRequest) {
    for (const [id, level] of client.uiLevels ?? []) {
      level.cancel();
      rememberLevelOutcome(client, id, "superseded");
    }
    client.uiLevels?.clear();
  }
  const response = json(
    {
      revision: 1,
      kind: "reload-target-reserved",
      reloadTargetId: lifetime.attemptId,
      cursor: lifetime.cursor,
      release: lifetime.release,
      ...("epoch" in recoveryRequest
        ? { epoch: recoveryRequest.epoch }
        : { deliveryId: recoveryRequest.deliveryId }),
      url: reserved.url,
    },
    200,
    lifetime.release,
  );
  response.headers.set(
    "set-cookie",
    `${reloadCookie}=${lifetime.attemptId}; Path=/; Max-Age=${String(UI_BOOTSTRAP_RETENTION_MS / 1000)}; SameSite=Strict; HttpOnly`,
  );
  return response;
}

async function discardPromotionRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { options, clients } = core;
  const { request } = rq;
  const { client, clientId } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-ui-discard-refused", 415);
  }
  if (client === undefined) return text("project-client-refused", 403);
  let discard: ReturnType<typeof ownUiPromotionDiscardV1>;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > UI_DELIVERY_BOUNDS_V1.requestBytes)
      return text("project-ui-discard-too-large", 413);
    discard = ownUiPromotionDiscardV1(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
    );
  } catch {
    return text("project-ui-discard-invalid", 400);
  }
  const mount = client.uiMount;
  const host = options.application?.uiDelivery;
  if (
    mount === undefined ||
    host === undefined ||
    client.installed === undefined ||
    client.uiFailedDelivery !== undefined ||
    client.uiRecoveryIssued === true
  ) {
    return text("project-ui-mount-refused", 409);
  }
  if (core.phase !== "active") return text("project-ui-delivery-unavailable", 503);
  if (
    discard.epoch !== client.uiRequestedPromotionEpoch &&
    discard.epoch !== client.uiPromotion?.epoch &&
    discard.epoch !== client.uiDiscardedPromotionEpoch
  ) {
    return json(
      {
        revision: 1,
        kind: "promotion-discard-refused",
        epoch: discard.epoch,
        reason: "superseded",
      },
      409,
    );
  }
  // Revoke the epoch before awaiting host cleanup, including answers already in flight.
  client.uiDiscardedPromotionEpoch = Math.max(client.uiDiscardedPromotionEpoch ?? 0, discard.epoch);
  for (const [id, level] of client.uiLevels ?? []) {
    if (level.epoch !== discard.epoch) continue;
    level.cancel();
    client.uiLevels!.delete(id);
    rememberLevelOutcome(client, id, "superseded");
  }
  let result: UiPromotionDiscardResultV1;
  try {
    result = await host.discardPromotion(
      mount.selected.record,
      Object.freeze({ ...discard, mountId: mount.mountId }),
      rq.mintAssertion,
    );
  } catch {
    return text("project-ui-discard-unavailable", 503);
  }
  if (clients.get(clientId!) !== client || client.uiMount !== mount) {
    return json(
      {
        revision: 1,
        kind: "promotion-discard-refused",
        epoch: discard.epoch,
        reason: "superseded",
      },
      409,
    );
  }
  if (client.uiPromotion?.epoch === discard.epoch) client.uiPromotion = undefined;
  return json(result, result.kind === "promotion-discarded" ? 200 : 409, mount.selected.release);
}

async function navigationRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { options, clients } = core;
  const { request, pathname } = rq;
  const { client, clientId } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-ui-navigation-refused", 415);
  }
  if (client === undefined) return text("project-client-refused", 403);
  let body: unknown;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > UI_DELIVERY_BOUNDS_V1.requestBytes)
      return text("project-ui-navigation-too-large", 413);
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    body =
      pathname === PROJECT_UI_DELIVERY_PATHS_V1.navigate
        ? ownUiNavigationIntentV1(body)
        : ownUiRouteReceiptV1(body);
  } catch {
    return text("project-ui-navigation-invalid", 400);
  }
  const mount = client.uiMount;
  const host = options.application?.uiDelivery;
  if (
    mount === undefined ||
    host === undefined ||
    client.installed === undefined ||
    client.uiFailedDelivery !== undefined ||
    client.uiRecoveryIssued === true
  ) {
    return text("project-ui-mount-refused", 409);
  }
  if (core.phase !== "active") return text("project-ui-delivery-unavailable", 503);
  if (pathname === PROJECT_UI_DELIVERY_PATHS_V1.navigate) {
    return navigateMount(
      core,
      rq,
      page,
      client,
      mount,
      host,
      body as ReturnType<typeof ownUiNavigationIntentV1>,
    );
  }
  const receipt = body as ReturnType<typeof ownUiRouteReceiptV1>;
  if (receipt.epoch <= (client.uiDiscardedPromotionEpoch ?? 0)) {
    return json(
      {
        revision: 1,
        kind: "route-receipt-refused",
        epoch: receipt.epoch,
        reason: "superseded",
      },
      409,
    );
  }
  let result: UiRouteReceiptResultV1;
  try {
    result = await host.routeReceipt(
      mount.selected.record,
      Object.freeze({
        revision: 1,
        kind: "route-receipt",
        mountId: mount.mountId,
        receipt,
      }),
      rq.mintAssertion,
    );
  } catch {
    return text("project-ui-delivery-unavailable", 503);
  }
  if (
    client.uiFailedDelivery !== undefined ||
    Boolean(client.uiRecoveryIssued) ||
    receipt.epoch <= (client.uiDiscardedPromotionEpoch ?? 0)
  ) {
    return json(
      {
        revision: 1,
        kind: "route-receipt-refused",
        epoch: receipt.epoch,
        reason: "superseded",
      },
      409,
    );
  }
  if (result.kind !== "route-confirmed") return json(result, 409, mount.selected.release);
  // Only the host ledger moves the recovery target; a late or repeated confirmation of an
  // older epoch cannot replace a newer one here either.
  if (
    clients.get(clientId!) === client &&
    client.uiMount === mount &&
    result.epoch >= (client.uiConfirmedRoute?.epoch ?? 0)
  ) {
    client.uiConfirmedRoute = Object.freeze({ epoch: result.epoch, route: result.route });
    const promoted = client.uiPromotion;
    if (
      promoted?.epoch === result.epoch &&
      result.route.releaseImageId === promoted.releaseImageId
    ) {
      // The host committed B at this receipt; B's operations route to B from now on.
      client.uiPromotion = undefined;
      if (client.uiRequestedPromotionEpoch === result.epoch)
        client.uiRequestedPromotionEpoch = undefined;
      client.uiMount = Object.freeze({ ...mount, selected: promoted.selected });
      client.uiReleaseImageId = promoted.releaseImageId;
      client.uiCommittedRelease = promoted.selected;
    }
  }
  return json(result, 200, client.uiMount?.selected.release ?? mount.selected.release);
}

async function retireRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { options } = core;
  const { request } = rq;
  const { client } = page;
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-ui-retire-refused", 415);
  }
  if (client === undefined) return text("project-client-refused", 403);
  let body: unknown;
  try {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > UI_DELIVERY_BOUNDS_V1.requestBytes)
      return text("project-ui-retire-too-large", 413);
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return text("project-ui-retire-invalid", 400);
  }
  if (
    body === null ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 2 ||
    (body as { revision?: unknown }).revision !== 1 ||
    (body as { kind?: unknown }).kind !== "retire"
  )
    return text("project-ui-retire-invalid", 400);
  const mount = client.uiMount;
  if (mount !== undefined) {
    try {
      await options.application!.uiDelivery!.retire(
        mount.selected.record,
        Object.freeze({
          revision: 1,
          kind: "retire",
          mountId: mount.mountId,
        }),
        rq.mintAssertion,
      );
    } catch {
      return text("project-ui-retire-unavailable", 503);
    }
    client.uiMount = undefined;
    client.uiDelivery?.cancelDeadline();
    client.uiDelivery = undefined;
    for (const level of client.uiLevels?.values() ?? []) level.cancel();
    client.uiLevels?.clear();
  }
  return json({ revision: 1, kind: "retired" });
}

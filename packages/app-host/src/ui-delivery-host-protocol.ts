/** Bearer-only gateway ↔ host control for an issued whole-root document Frame. */
import { bytesToHex, hmacSha256, isCanonicalId } from "@karst/crypto";
import {
  UI_DELIVERY_BOUNDS_V1,
  decodeAuthoredSiteRef,
  encodeAuthoredSiteRef,
  ownUiDeliveryUrlV1,
  ownUiNavigationIntentV1,
  ownUiRouteReceiptV1,
  ownUiPromotionDiscardV1,
  type UiPromotionDiscardV1,
  type AuthoredSiteRef,
  type ReleaseImageId,
  type UiDeliveryUrlV1,
  type UiNavigationIntentV1,
  type UiRouteReceiptV1,
} from "@karst/atlas";
/** Gateway-only continuation. The credential is never a browser or query owner claim. */
export const UI_COVERAGE_CONTINUATION_HEADER = "x-karst-ui-coverage-continuation";
export const UI_COVERAGE_CREDENTIAL_HEADER = "x-karst-ui-coverage-credential";
/** The host token stays at the gateway; only this mount-bound proof crosses operation ingress. */
export function uiCoverageCredentialV1(secret: string, mountId: string): string {
  return bytesToHex(hmacSha256(secret, `ui-coverage-v1\0${mountId}`));
}
export interface UiCoverageContinuationV1 {
  readonly revision: 1;
  readonly mountId: string;
}
export function encodeUiCoverageContinuationV1(
  value: UiCoverageContinuationV1,
): string | undefined {
  if (!MOUNT_ID.test(value.mountId)) return undefined;
  const encoded = Buffer.from(JSON.stringify(value)).toString("base64url");
  return encoded.length <= 256 ? encoded : undefined;
}
export function decodeUiCoverageContinuationV1(
  value: unknown,
): UiCoverageContinuationV1 | undefined {
  if (typeof value !== "string" || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value))
    return undefined;
  try {
    const row: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (row === null || typeof row !== "object" || Array.isArray(row)) return undefined;
    const input = row as Record<string, unknown>;
    if (
      Object.keys(input).length !== 2 ||
      input["revision"] !== 1 ||
      typeof input["mountId"] !== "string"
    )
      return undefined;
    const checked: UiCoverageContinuationV1 = {
      revision: 1,
      mountId: input["mountId"],
    };
    return encodeUiCoverageContinuationV1(checked) === value ? checked : undefined;
  } catch {
    return undefined;
  }
}

import {
  ownUiBootstrapAttemptIdV1,
  ownUiBootstrapReserveResultV1,
  type UiBootstrapAttemptIdV1,
  type UiBootstrapReserveResultV1,
} from "./ui-bootstrap-protocol.js";

export const UI_DELIVERY_HOST_PATHS_V1 = Object.freeze({
  attach: "/__karst/ui-delivery/attach",
  issue: "/__karst/ui-delivery/issue",
  open: "/__karst/ui-delivery/open",
  settle: "/__karst/ui-delivery/settle",
  recover: "/__karst/ui-delivery/recover",
  retire: "/__karst/ui-delivery/retire",
  navigate: "/__karst/ui-delivery/navigate",
  "route-receipt": "/__karst/ui-delivery/route-receipt",
  handoff: "/__karst/ui-delivery/handoff",
  "discard-promotion": "/__karst/ui-delivery/discard-promotion",
});

/** Most corresponding server-site pairs one promotion proof carries. */
export const UI_DELIVERY_HOST_PROOF_PAIRS_V1 = 1_024;
/**
 * Encoded-size budget for one proof pair: two JSON site refs, each a container (module path, or
 * declaration path and names) and an `sN` id. A typical pair measures about 190 B; 1 KiB leaves
 * room for long paths and component-scoped declarations.
 */
export const UI_DELIVERY_HOST_PROOF_PAIR_BYTES_V1 = 1_024;
/**
 * Body bound for gateway `issue` and `navigate` control requests, which may carry a promotion
 * proof the gateway derived from its own records: 16 KiB for the browser-originated fields plus
 * 1,024 pairs x 1 KiB = 1,040 KiB. Every other control request forwards only browser-bounded
 * fields and keeps `UI_DELIVERY_BOUNDS_V1.requestBytes`. A proof beyond this bound is refused
 * (HTTP 400) and the gateway answers the browser with an exact reload.
 */
export const UI_DELIVERY_HOST_PROOF_REQUEST_BYTES_V1 =
  UI_DELIVERY_BOUNDS_V1.requestBytes +
  UI_DELIVERY_HOST_PROOF_PAIRS_V1 * UI_DELIVERY_HOST_PROOF_PAIR_BYTES_V1;

export interface UiDeliveryHostCursorV1 {
  readonly epoch: string;
  readonly seq: number;
}
/** Gateway-derived from the accepted correspondence and exact A/B publications. */
export interface UiDeliveryHostPromotionProofV1 {
  readonly previousRosterId: string;
  readonly nextRosterId: string;
  readonly correspondingServerSites: readonly Readonly<{
    previous: AuthoredSiteRef;
    next: AuthoredSiteRef;
  }>[];
  readonly stylesheetEqual: true;
}
export type UiDeliveryHostTriggerV1 =
  | { readonly kind: "durable-action"; readonly invocationId: string }
  | { readonly kind: "query-change" }
  | {
      readonly kind: "promotion";
      readonly versionId: string;
      readonly cursor: UiDeliveryHostCursorV1;
      readonly promotionProof?: UiDeliveryHostPromotionProofV1;
    }
  /** One server route level of the accepted intent `epoch`. */
  | { readonly kind: "navigation"; readonly epoch: number; readonly routeId: string };
export interface UiDeliveryHostAttachV1 {
  readonly revision: 1;
  readonly kind: "attach";
  readonly browserClientId: string;
  readonly attemptId: UiBootstrapAttemptIdV1;
  readonly versionId: string;
  readonly releaseImageId: ReleaseImageId;
  readonly url: string;
  readonly cursor: UiDeliveryHostCursorV1;
}
export interface UiDeliveryHostIssueV1 {
  readonly revision: 1;
  readonly kind: "issue";
  readonly mountId: string;
  readonly trigger: UiDeliveryHostTriggerV1;
}
export interface UiDeliveryHostOpenV1 {
  readonly revision: 1;
  readonly kind: "open";
  readonly deliveryId: string;
}
export interface UiDeliveryHostSettleV1 {
  readonly revision: 1;
  readonly kind: "settle";
  readonly deliveryId: string;
  /** Browser facts: `released` before authored execution/live mutation, `terminal` after, `superseded` for either. */
  readonly outcome: "complete" | "released" | "terminal" | "superseded";
}
export interface UiDeliveryHostDiscardPromotionV1 extends UiPromotionDiscardV1 {
  readonly mountId: string;
}
export interface UiDeliveryHostRetireV1 {
  readonly revision: 1;
  readonly kind: "retire";
  readonly mountId: string;
}
export type UiDeliveryHostRecoverV1 = Readonly<{
  readonly revision: 1;
  readonly kind: "recover";
  readonly mountId: string;
  readonly attemptId: UiBootstrapAttemptIdV1;
}> &
  (Readonly<{ deliveryId: string }> | Readonly<{ epoch: number }>);
export interface UiDeliveryHostNavigateV1 {
  readonly revision: 1;
  readonly kind: "navigate";
  readonly mountId: string;
  readonly intent: UiNavigationIntentV1;
  /**
   * Present exactly when `intent.promotion` is. The gateway derived this promoted release
   * and its certified proof from its own records; the host still pins and checks it.
   */
  readonly promotion?: Readonly<{
    versionId: string;
    cursor: UiDeliveryHostCursorV1;
    promotionProof: UiDeliveryHostPromotionProofV1;
  }>;
}
/**
 * A newer route intent preempted a promotion after its application began. Reserve the
 * coherent exact image the host selects, for a document at the newest destination `url`.
 */
export interface UiDeliveryHostHandoffV1 {
  readonly revision: 1;
  readonly kind: "handoff";
  readonly mountId: string;
  readonly attemptId: UiBootstrapAttemptIdV1;
  readonly url: UiDeliveryUrlV1;
}
/** An exact reload reservation (recovery or handoff): the host-selected image and document URL. */
export type UiDeliveryHostReserveResultV1 =
  | (Extract<UiBootstrapReserveResultV1, { kind: "reserved" }> & { readonly url: UiDeliveryUrlV1 })
  | Extract<UiBootstrapReserveResultV1, { kind: "unavailable" }>;
export interface UiDeliveryHostRouteReceiptV1 {
  readonly revision: 1;
  readonly kind: "route-receipt";
  readonly mountId: string;
  readonly receipt: UiRouteReceiptV1;
}
export type UiDeliveryHostRequestV1 =
  | UiDeliveryHostAttachV1
  | UiDeliveryHostIssueV1
  | UiDeliveryHostOpenV1
  | UiDeliveryHostSettleV1
  | UiDeliveryHostRetireV1
  | UiDeliveryHostRecoverV1
  | UiDeliveryHostNavigateV1
  | UiDeliveryHostRouteReceiptV1
  | UiDeliveryHostHandoffV1
  | UiDeliveryHostDiscardPromotionV1;

export type UiDeliveryHostAttachResultV1 =
  | { readonly revision: 1; readonly kind: "attached"; readonly mountId: string }
  | { readonly revision: 1; readonly kind: "refused"; readonly reason: string };
export type UiDeliveryHostIssueResultV1 =
  | {
      readonly revision: 1;
      readonly kind: "issued";
      readonly deliveryId: string;
      readonly releaseImageId: ReleaseImageId;
    }
  | { readonly revision: 1; readonly kind: "reload-required" | "refused"; readonly reason: string };
export type UiDeliveryHostSettleResultV1 =
  | {
      readonly revision: 1;
      readonly kind: "settled";
      readonly outcome: UiDeliveryHostSettleV1["outcome"];
    }
  | { readonly revision: 1; readonly kind: "terminal"; readonly reason: string };

const MOUNT_ID = /^udm1_[0-9a-f]{32}$/u;
const SETTLE_OUTCOMES: readonly string[] = ["complete", "released", "terminal", "superseded"];
const DELIVERY_ID = /^udd1_[0-9a-f]{32}$/u;
const BROWSER_CLIENT_ID = /^pbc1_[0-9a-f]{32}$/u;

function row(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(record, key))
  ) {
    throw new TypeError(`${at} fields are invalid`);
  }
  return record;
}
function text(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 8192)
    throw new TypeError(`${at} is invalid`);
  return value;
}
function id(value: unknown, pattern: RegExp, at: string): string {
  const selected = text(value, at);
  if (!pattern.test(selected)) throw new TypeError(`${at} is invalid`);
  return selected;
}
function digest(value: unknown, at: string): string {
  if (!isCanonicalId("b3:", value)) throw new TypeError(`${at} is invalid`);
  return value;
}
function cursor(value: unknown): UiDeliveryHostCursorV1 {
  const found = row(value, ["epoch", "seq"], "cursor");
  const epoch = text(found.epoch, "cursor.epoch");
  if (!Number.isSafeInteger(found.seq) || (found.seq as number) < 0)
    throw new TypeError("cursor.seq is invalid");
  return Object.freeze({ epoch, seq: found.seq as number });
}
function siteRef(value: unknown): AuthoredSiteRef {
  if (typeof value !== "object" || value === null) throw new TypeError("site ref is invalid");
  return decodeAuthoredSiteRef(encodeAuthoredSiteRef(value as AuthoredSiteRef));
}
function promotionProof(value: unknown): UiDeliveryHostPromotionProofV1 {
  const found = row(
    value,
    ["previousRosterId", "nextRosterId", "correspondingServerSites", "stylesheetEqual"],
    "promotionProof",
  );
  if (
    found.stylesheetEqual !== true ||
    !Array.isArray(found.correspondingServerSites) ||
    found.correspondingServerSites.length > UI_DELIVERY_HOST_PROOF_PAIRS_V1
  )
    throw new TypeError("promotion proof is invalid");
  const pairs = found.correspondingServerSites.map((value) => {
    const pair = row(value, ["previous", "next"], "correspondingServerSite");
    return Object.freeze({ previous: siteRef(pair.previous), next: siteRef(pair.next) });
  });
  return Object.freeze({
    previousRosterId: digest(found.previousRosterId, "previousRosterId"),
    nextRosterId: digest(found.nextRosterId, "nextRosterId"),
    correspondingServerSites: Object.freeze(pairs),
    stylesheetEqual: true,
  });
}
function trigger(value: unknown): UiDeliveryHostTriggerV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (kind === "durable-action") {
    const found = row(value, ["kind", "invocationId"], "trigger");
    return Object.freeze({ kind, invocationId: text(found.invocationId, "invocationId") });
  }
  if (kind === "query-change") {
    row(value, ["kind"], "trigger");
    return Object.freeze({ kind });
  }
  if (kind === "navigation") {
    const found = row(value, ["kind", "epoch", "routeId"], "trigger");
    if (!Number.isSafeInteger(found.epoch) || (found.epoch as number) < 1)
      throw new TypeError("trigger.epoch is invalid");
    return Object.freeze({
      kind,
      epoch: found.epoch as number,
      routeId: text(found.routeId, "routeId"),
    });
  }
  if (kind === "promotion") {
    const hasProof = Object.hasOwn(value as object, "promotionProof");
    const found = row(
      value,
      hasProof
        ? ["kind", "versionId", "cursor", "promotionProof"]
        : ["kind", "versionId", "cursor"],
      "trigger",
    );
    return Object.freeze({
      kind,
      versionId: digest(found.versionId, "versionId"),
      cursor: cursor(found.cursor),
      ...(hasProof ? { promotionProof: promotionProof(found.promotionProof) } : {}),
    });
  }
  throw new TypeError("trigger.kind is invalid");
}

export function ownUiDeliveryHostRequestV1(value: unknown): UiDeliveryHostRequestV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (kind === "attach") {
    const found = row(
      value,
      [
        "revision",
        "kind",
        "browserClientId",
        "attemptId",
        "versionId",
        "releaseImageId",
        "url",
        "cursor",
      ],
      kind,
    );
    if (found.revision !== 1) throw new TypeError("attach.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      browserClientId: id(found.browserClientId, BROWSER_CLIENT_ID, "browserClientId"),
      attemptId: ownUiBootstrapAttemptIdV1(found.attemptId),
      versionId: digest(found.versionId, "versionId"),
      releaseImageId: digest(found.releaseImageId, "releaseImageId") as ReleaseImageId,
      url: text(found.url, "url"),
      cursor: cursor(found.cursor),
    });
  }
  if (kind === "issue") {
    const found = row(value, ["revision", "kind", "mountId", "trigger"], kind);
    if (found.revision !== 1) throw new TypeError("issue.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      mountId: id(found.mountId, MOUNT_ID, "mountId"),
      trigger: trigger(found.trigger),
    });
  }
  if (kind === "open") {
    const found = row(value, ["revision", "kind", "deliveryId"], kind);
    if (found.revision !== 1) throw new TypeError("open.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      deliveryId: id(found.deliveryId, DELIVERY_ID, "deliveryId"),
    });
  }
  if (kind === "settle") {
    const found = row(value, ["revision", "kind", "deliveryId", "outcome"], kind);
    if (found.revision !== 1 || !SETTLE_OUTCOMES.includes(found.outcome as string)) {
      throw new TypeError("settle is invalid");
    }
    return Object.freeze({
      revision: 1,
      kind,
      deliveryId: id(found.deliveryId, DELIVERY_ID, "deliveryId"),
      outcome: found.outcome as UiDeliveryHostSettleV1["outcome"],
    });
  }
  if (kind === "discard-promotion") {
    const found = row(value, ["revision", "kind", "mountId", "epoch"], kind);
    const request = ownUiPromotionDiscardV1({ revision: found.revision, kind, epoch: found.epoch });
    return Object.freeze({ ...request, mountId: id(found.mountId, MOUNT_ID, "mountId") });
  }
  if (kind === "retire") {
    const found = row(value, ["revision", "kind", "mountId"], kind);
    if (found.revision !== 1) throw new TypeError("retire.revision is invalid");
    return Object.freeze({ revision: 1, kind, mountId: id(found.mountId, MOUNT_ID, "mountId") });
  }
  if (kind === "navigate") {
    const promoted = Object.hasOwn(value as object, "promotion");
    const found = row(
      value,
      ["revision", "kind", "mountId", "intent", ...(promoted ? ["promotion"] : [])],
      kind,
    );
    if (found.revision !== 1) throw new TypeError("navigate.revision is invalid");
    const intent = ownUiNavigationIntentV1(found.intent);
    if ((intent.promotion !== undefined) !== promoted)
      throw new TypeError("navigate.promotion is invalid");
    let promotion: UiDeliveryHostNavigateV1["promotion"];
    if (promoted) {
      const selected = row(found.promotion, ["versionId", "cursor", "promotionProof"], "promotion");
      promotion = Object.freeze({
        versionId: digest(selected.versionId, "promotion.versionId"),
        cursor: cursor(selected.cursor),
        promotionProof: promotionProof(selected.promotionProof),
      });
    }
    return Object.freeze({
      revision: 1,
      kind,
      mountId: id(found.mountId, MOUNT_ID, "mountId"),
      intent,
      ...(promotion === undefined ? {} : { promotion }),
    });
  }
  if (kind === "handoff") {
    const found = row(value, ["revision", "kind", "mountId", "attemptId", "url"], kind);
    if (found.revision !== 1) throw new TypeError("handoff.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      mountId: id(found.mountId, MOUNT_ID, "mountId"),
      attemptId: ownUiBootstrapAttemptIdV1(found.attemptId),
      url: ownUiDeliveryUrlV1(found.url),
    });
  }
  if (kind === "route-receipt") {
    const found = row(value, ["revision", "kind", "mountId", "receipt"], kind);
    if (found.revision !== 1) throw new TypeError("route-receipt.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      mountId: id(found.mountId, MOUNT_ID, "mountId"),
      receipt: ownUiRouteReceiptV1(found.receipt),
    });
  }
  if (kind === "recover") {
    const byEpoch = Object.hasOwn(value as object, "epoch");
    const found = row(
      value,
      ["revision", "kind", "mountId", byEpoch ? "epoch" : "deliveryId", "attemptId"],
      kind,
    );
    if (found.revision !== 1) throw new TypeError("recover.revision is invalid");
    if (byEpoch && (!Number.isSafeInteger(found.epoch) || (found.epoch as number) < 1)) {
      throw new TypeError("recover.epoch is invalid");
    }
    return Object.freeze({
      revision: 1,
      kind,
      mountId: id(found.mountId, MOUNT_ID, "mountId"),
      ...(byEpoch
        ? { epoch: found.epoch as number }
        : { deliveryId: id(found.deliveryId, DELIVERY_ID, "deliveryId") }),
      attemptId: ownUiBootstrapAttemptIdV1(found.attemptId),
    });
  }
  throw new TypeError("UI delivery host request kind is invalid");
}

export function ownUiDeliveryHostAttachResultV1(value: unknown): UiDeliveryHostAttachResultV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (kind === "attached") {
    const found = row(value, ["revision", "kind", "mountId"], kind);
    if (found.revision !== 1) throw new TypeError("attached.revision is invalid");
    return Object.freeze({ revision: 1, kind, mountId: id(found.mountId, MOUNT_ID, "mountId") });
  }
  if (kind === "refused") {
    const found = row(value, ["revision", "kind", "reason"], kind);
    if (found.revision !== 1) throw new TypeError("attach refusal revision is invalid");
    return Object.freeze({ revision: 1, kind, reason: text(found.reason, "reason") });
  }
  throw new TypeError("attach result kind is invalid");
}

export function ownUiDeliveryHostIssueResultV1(value: unknown): UiDeliveryHostIssueResultV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (kind === "issued") {
    const found = row(value, ["revision", "kind", "deliveryId", "releaseImageId"], kind);
    if (found.revision !== 1) throw new TypeError("issued.revision is invalid");
    return Object.freeze({
      revision: 1,
      kind,
      deliveryId: id(found.deliveryId, DELIVERY_ID, "deliveryId"),
      releaseImageId: digest(found.releaseImageId, "releaseImageId") as ReleaseImageId,
    });
  }
  if (kind === "refused" || kind === "reload-required") {
    const found = row(value, ["revision", "kind", "reason"], kind);
    if (found.revision !== 1) throw new TypeError("issue refusal revision is invalid");
    return Object.freeze({ revision: 1, kind, reason: text(found.reason, "reason") });
  }
  throw new TypeError("issue result kind is invalid");
}

export function ownUiDeliveryHostSettleResultV1(value: unknown): UiDeliveryHostSettleResultV1 {
  const kind = (value as { readonly kind?: unknown } | null)?.kind;
  if (kind === "settled") {
    const found = row(value, ["revision", "kind", "outcome"], kind);
    if (found.revision !== 1 || !SETTLE_OUTCOMES.includes(found.outcome as string)) {
      throw new TypeError("settle result is invalid");
    }
    return Object.freeze({
      revision: 1,
      kind,
      outcome: found.outcome as UiDeliveryHostSettleV1["outcome"],
    });
  }
  if (kind === "terminal") {
    const found = row(value, ["revision", "kind", "reason"], kind);
    if (found.revision !== 1) throw new TypeError("settle terminal revision is invalid");
    return Object.freeze({ revision: 1, kind, reason: text(found.reason, "reason") });
  }
  throw new TypeError("settle result kind is invalid");
}

export function ownUiDeliveryHostReserveResultV1(
  value: unknown,
  attemptId: UiBootstrapAttemptIdV1,
): UiDeliveryHostReserveResultV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("reserve result is invalid");
  const { url, ...rest } = value as Record<string, unknown>;
  const base = ownUiBootstrapReserveResultV1(rest, attemptId);
  if (base.kind !== "reserved") {
    if (url !== undefined) throw new TypeError("reserve refusal names a url");
    return base;
  }
  return Object.freeze({ ...base, url: ownUiDeliveryUrlV1(url) });
}

export function isUiDeliveryHostPathname(pathname: string): boolean {
  return Object.values(UI_DELIVERY_HOST_PATHS_V1).some((path) => path === pathname);
}

/** The request-body bound of one host control route (`isUiDeliveryHostPathname` already held). */
export function uiDeliveryHostRequestBytesV1(pathname: string): number {
  return pathname === UI_DELIVERY_HOST_PATHS_V1.issue ||
    pathname === UI_DELIVERY_HOST_PATHS_V1.navigate
    ? UI_DELIVERY_HOST_PROOF_REQUEST_BYTES_V1
    : UI_DELIVERY_BOUNDS_V1.requestBytes;
}

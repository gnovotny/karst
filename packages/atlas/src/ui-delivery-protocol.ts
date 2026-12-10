/** Closed outer wire for post-bootstrap Solid Frames delivery. Native Frames stays an inner payload. */
import { hashCanonicalId, isCanonicalId } from "@karst/crypto";
import { exactKeys, ownArray, ownRecord } from "./own-walk";
import {
  ownSsrEvidenceCarriedV1,
  SsrEvidenceCarriageErrorV1,
  type SsrEvidenceCarriedV1,
} from "./ssr-observation-evidence";
import { uiRouteLevelFrameAddressV1, uiRouteLevelFrameIdV1 } from "./ui-plan";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder("utf-8", { fatal: true });
const DOMAIN = "ui-delivery-v1";

export const UI_DELIVERY_BOUNDS_V1 = Object.freeze({
  requestBytes: 16 * 1024,
  answerBytes: 16 * 1024 * 1024,
  nativeRecordBytes: 8 * 1024 * 1024,
  records: 4_096,
  deadlineMs: 30_000,
});

export type UiDeliveryProtocolReasonV1 =
  | "shape"
  | "identity"
  | "sequence"
  | "payload-hash"
  | "limit"
  | "terminal-proof"
  | "incomplete";

/** No malformed or incomplete delivery can become an ordinary successful EOF. */
export class UiDeliveryProtocolErrorV1 extends Error {
  readonly code = "KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY" as const;
  readonly fault = "system" as const;
  readonly params: Readonly<{ reason: UiDeliveryProtocolReasonV1; field: string }>;
  readonly repair: Readonly<{
    id: "report-system-fault";
    params: UiDeliveryProtocolErrorV1["params"];
  }>;

  constructor(reason: UiDeliveryProtocolReasonV1, field: string) {
    super(`KST_UI_DELIVERY_PROTOCOL_REFUSED_BEFORE_APPLY: UI delivery ${reason} at ${field}`);
    this.name = "UiDeliveryProtocolErrorV1";
    this.params = Object.freeze({ reason, field });
    this.repair = Object.freeze({ id: "report-system-fault", params: this.params });
  }
}

function fail(reason: UiDeliveryProtocolReasonV1, field: string): never {
  throw new UiDeliveryProtocolErrorV1(reason, field);
}

function record(value: unknown, fields: readonly string[], at: string): Record<string, unknown> {
  const row = ownRecord(value, at);
  exactKeys(row, fields, [], at);
  return row;
}

function text(value: unknown, at: string, max = 256): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) fail("shape", at);
  return value;
}

function digest(value: unknown, at: string, prefix = "b3:"): string {
  if (!isCanonicalId(prefix, value)) fail("shape", at);
  return value;
}

function count(value: unknown, at: string, max: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > max)
    fail("shape", at);
  return value as number;
}

function location(row: Record<string, unknown>, at: string): UiDeliveryUrlV1 {
  const pathname = text(row.pathname, `${at}.pathname`, 8 * 1024);
  if (!pathname.startsWith("/") || pathname.includes("?") || pathname.includes("#"))
    fail("shape", `${at}.pathname`);
  const search = row.search === "" ? "" : text(row.search, `${at}.search`, 8 * 1024);
  if (search !== "" && (!search.startsWith("?") || search.includes("#")))
    fail("shape", `${at}.search`);
  return { pathname, search };
}

function route(value: unknown, at = "route"): UiDeliveryRouteV1 {
  const row = record(value, ["pathname", "search", "routeId"], at);
  // Nested native route ids embed their parent's id, so a three-level route already exceeds 256
  // characters; the bound is the level target's.
  return Object.freeze({
    ...location(row, at),
    routeId: row.routeId === null ? null : text(row.routeId, `${at}.routeId`, 8 * 1024),
  });
}

function url(value: unknown, at: string): UiDeliveryUrlV1 {
  return Object.freeze(location(record(value, ["pathname", "search"], at), at));
}

function epoch(value: unknown, at: string): number {
  const selected = count(value, at, Number.MAX_SAFE_INTEGER);
  if (selected === 0) fail("shape", at);
  return selected;
}

/** Sorted, unique delivery ids; order is canonical, never meaningful. */
function deliveryIds(value: unknown, at: string): readonly string[] {
  const ids = ownArray(value, at, (item) => text(item, at));
  if (ids.length > 64 || ids.some((item, index) => index > 0 && ids[index - 1]! >= item))
    fail("shape", at);
  return Object.freeze(ids);
}

/** Closed canonical JSON: plain values, finite numbers, sorted object keys, bounded depth. */
function canonicalJsonValue(value: unknown, at: string, depth = 0): UiJsonValueV1 {
  if (depth > 32) fail("limit", at);
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("shape", at);
    return value;
  }
  if (Array.isArray(value)) {
    return Object.freeze(
      ownArray(value, at, (item, index) => canonicalJsonValue(item, `${at}[${index}]`, depth + 1)),
    );
  }
  const row = ownRecord(value, at);
  const names = Object.keys(row);
  if (names.some((name, index) => index > 0 && names[index - 1]! >= name)) fail("shape", at);
  const result: Record<string, UiJsonValueV1> = {};
  for (const name of names)
    result[name] = canonicalJsonValue(row[name], `${at}.${name}`, depth + 1);
  return Object.freeze(result);
}

function levelTarget(value: unknown, at: string): UiRouteLevelTargetV1 {
  const row = ownRecord(value, at);
  exactKeys(row, ["routeId", "frameId", "params"], ["search"], at);
  const routeId = text(row.routeId, `${at}.routeId`, 8 * 1024);
  if (row.frameId !== uiRouteLevelFrameIdV1(routeId)) fail("identity", `${at}.frameId`);
  const params = ownRecord(row.params, `${at}.params`);
  const names = Object.keys(params);
  if (names.length > 64 || names.some((name, index) => index > 0 && names[index - 1]! >= name)) {
    fail("shape", `${at}.params`);
  }
  const values: Record<string, string> = {};
  for (const name of names) {
    const selected = params[name];
    if (typeof selected !== "string" || selected.length > 8 * 1024)
      fail("shape", `${at}.params.${name}`);
    values[name] = selected;
  }
  if (!Object.hasOwn(row, "search"))
    return Object.freeze({
      routeId,
      frameId: row.frameId as string,
      params: Object.freeze(values),
    });
  const search = canonicalJsonValue(row.search, `${at}.search`);
  if (JSON.stringify(search).length > 8 * 1024) fail("limit", `${at}.search`);
  return Object.freeze({
    routeId,
    frameId: row.frameId as string,
    params: Object.freeze(values),
    search,
  });
}

function cursor(value: unknown): UiDeliveryCursorV1 {
  const row = record(value, ["epoch", "seq"], "cursor");
  return Object.freeze({
    epoch: text(row.epoch, "cursor.epoch"),
    seq: count(row.seq, "cursor.seq", Number.MAX_SAFE_INTEGER),
  });
}

function clientModules(value: unknown): readonly UiDeliveryClientModuleV1[] {
  const modules = ownArray(value, "clientModules", (item, index) => {
    const row = record(item, ["entryKey", "digest", "exportName"], `clientModules[${index}]`);
    return Object.freeze({
      entryKey: text(row.entryKey, "clientModules.entryKey", 1024),
      digest: digest(row.digest, "clientModules.digest"),
      exportName: text(row.exportName, "clientModules.exportName"),
    });
  });
  if (
    new Set(modules.map((item) => `${item.entryKey}\0${item.exportName}`)).size !== modules.length
  ) {
    fail("shape", "clientModules.duplicate");
  }
  return Object.freeze(modules);
}

export interface UiDeliveryRouteV1 {
  readonly pathname: string;
  readonly search: string;
  readonly routeId: string | null;
}
/** A destination URL. It is navigation intent only; the host derives route, scope and image. */
export interface UiDeliveryUrlV1 {
  readonly pathname: string;
  readonly search: string;
}
export type UiJsonValueV1 =
  | null
  | boolean
  | number
  | string
  | readonly UiJsonValueV1[]
  | { readonly [key: string]: UiJsonValueV1 };
/**
 * Host-selected render target of one server route level: frame function plus the level args
 * Router derives. Its render address is `uiRouteLevelFrameAddressV1(target)`.
 */
export interface UiRouteLevelTargetV1 {
  readonly routeId: string;
  /** Always `uiRouteLevelFrameIdV1(routeId)`. */
  readonly frameId: string;
  /** Exactly the level's matched path params, keys sorted. */
  readonly params: Readonly<Record<string, string>>;
  /**
   * Present exactly when the level's route declares a `search` schema (`UiRouteV1.search`): the
   * host-validated schema output, canonical JSON with sorted keys. Absent otherwise, as in Router.
   */
  readonly search?: UiJsonValueV1;
}
/** Correlates one level delivery with the accepted navigation intent that issued or adopted it. */
export interface UiDeliveryNavigationV1 {
  readonly epoch: number;
  readonly target: UiRouteLevelTargetV1;
}
export interface UiDeliveryCursorV1 {
  readonly epoch: string;
  readonly seq: number;
}
export interface UiDeliveryClientModuleV1 {
  readonly entryKey: string;
  readonly digest: string;
  readonly exportName: string;
}

/** The issued browser client may correlate this selection; it cannot choose any of its authority. */
export interface UiDeliveryOpenV1 {
  readonly revision: 1;
  readonly kind: "delivery-open";
  /** Fresh host-issued delivery epoch and stream identity. */
  readonly deliveryId: string;
  readonly browserClientId: string;
  readonly releaseImageId: string;
  readonly versionId: string;
  readonly cursor: UiDeliveryCursorV1;
  readonly servingPinId: string;
  readonly predecessorImageId: string;
  readonly predecessorVersionId: string;
  readonly predecessorPinId: string;
  readonly clientScopeEpoch: string;
  readonly route: UiDeliveryRouteV1;
  /** Native Frame address of the target; for a route level, exactly `uiRouteLevelFrameAddressV1(target)`. */
  readonly targetFrameId: string;
  /** `entry` for a single-root refresh/promotion; the level route id for navigation. */
  readonly targetOccurrenceId: string;
  /** Null for a single-root refresh or promotion. */
  readonly navigation: UiDeliveryNavigationV1 | null;
  readonly uiPlanDigest: string;
  /** Exact admitted native operation metadata for this image, checked against the plan digest. */
  readonly nativeDataDigest: string;
  readonly clientModules: readonly UiDeliveryClientModuleV1[];
}

/** Solid's frame wire: a batch of keyed records, or one of the three messages that are not records. */
export type UiDeliveryNativeKindV1 = "start" | "records" | "data" | "outcome";
const NATIVE_KINDS: ReadonlySet<string> = new Set(["start", "records", "data", "outcome"]);

/** One native record must immediately follow its envelope. */
export interface UiDeliveryRecordEnvelopeV1 {
  readonly revision: 1;
  readonly kind: "record-envelope";
  readonly deliveryId: string;
  readonly index: number;
  readonly nativeKind: UiDeliveryNativeKindV1;
  readonly frameId: string;
  readonly address: string | null;
  readonly payloadHash: string;
  /** Digest minted after the host accepted the exact data dependencies for this render. */
  readonly dependencyAcceptanceDigest: string;
  /**
   * Server observation evidence whose rows this envelope's native record first names (attempt =
   * `deliveryId`), installed before the record is applied. Owned as plain JSON here and hashed
   * with the envelope; its table is decoded by `SsrEvidenceAttemptV1`, which downgrades a malformed
   * one (KST_SSR_EVIDENCE_MALFORMED) without failing the delivery.
   */
  readonly observation?: SsrEvidenceCarriedV1;
}
export interface UiDeliveryNativeRecordV1 {
  readonly revision: 1;
  readonly kind: "native-record";
  readonly deliveryId: string;
  /** Exact JSON text handed to native Frames only after envelope and hash admission. */
  readonly payload: string;
}
export interface UiDeliveryCompleteV1 {
  readonly revision: 1;
  readonly kind: "delivery-complete";
  readonly deliveryId: string;
  readonly recordCount: number;
  readonly finalHash: string;
  readonly addressedSetDigest: string;
}
export interface UiDeliveryAbortV1 {
  readonly revision: 1;
  readonly kind: "delivery-abort";
  readonly deliveryId: string;
  /**
   * `superseded` is not a failure. It means either a newer accepted navigation retired this
   * delivery, or the host ended a navigation level because a commit moved the accepted head during
   * its render (a read was refused past that head); the browser re-issues that level at the new head.
   */
  readonly reason: UiDeliveryAbortReasonV1;
}
export type UiDeliveryAbortReasonV1 =
  | "cancelled"
  | "deadline"
  | "render-failed"
  | "scope-retired"
  | "host-unavailable"
  | "superseded";
const ABORT_REASONS: readonly string[] = [
  "cancelled",
  "deadline",
  "render-failed",
  "scope-retired",
  "host-unavailable",
  "superseded",
];

export type UiDeliveryFrameV1 =
  | UiDeliveryOpenV1
  | UiDeliveryRecordEnvelopeV1
  | UiDeliveryNativeRecordV1
  | UiDeliveryCompleteV1
  | UiDeliveryAbortV1;

/** A non-object, over-deep or over-bound `observation` fails the envelope (`shape` at its path). */
function carried(value: unknown): SsrEvidenceCarriedV1 {
  try {
    return ownSsrEvidenceCarriedV1(value, "record-envelope.observation");
  } catch (error) {
    if (error instanceof SsrEvidenceCarriageErrorV1) fail("shape", error.field);
    throw error;
  }
}

/** Structural codec only. Image, route, module, scope and range authority belong to the admitted plan. */
export function ownUiDeliveryFrameV1(value: unknown): UiDeliveryFrameV1 {
  try {
    const kind = (value as { readonly kind?: unknown } | null)?.kind;
    if (kind === "delivery-open") {
      const row = record(
        value,
        [
          "revision",
          "kind",
          "deliveryId",
          "browserClientId",
          "releaseImageId",
          "versionId",
          "cursor",
          "servingPinId",
          "predecessorImageId",
          "predecessorVersionId",
          "predecessorPinId",
          "clientScopeEpoch",
          "route",
          "targetFrameId",
          "targetOccurrenceId",
          "navigation",
          "uiPlanDigest",
          "nativeDataDigest",
          "clientModules",
        ],
        "delivery-open",
      );
      if (row.revision !== 1) fail("shape", "delivery-open.revision");
      const nativeDataDigest = digest(row.nativeDataDigest, "nativeDataDigest");
      const selectedRoute = route(row.route);
      // A level delivery's occurrence is its route id (see `route`'s bound).
      const targetOccurrenceId = text(row.targetOccurrenceId, "targetOccurrenceId", 8 * 1024);
      const navigation =
        row.navigation === null
          ? null
          : (() => {
              const found = record(row.navigation, ["epoch", "target"], "navigation");
              const target = levelTarget(found.target, "navigation.target");
              if (targetOccurrenceId !== target.routeId || selectedRoute.routeId === null)
                fail("identity", "navigation.target");
              if (row.targetFrameId !== uiRouteLevelFrameAddressV1(target))
                fail("identity", "targetFrameId");
              return Object.freeze({ epoch: epoch(found.epoch, "navigation.epoch"), target });
            })();
      return Object.freeze({
        revision: 1,
        kind,
        deliveryId: text(row.deliveryId, "deliveryId"),
        browserClientId: text(row.browserClientId, "browserClientId"),
        releaseImageId: digest(row.releaseImageId, "releaseImageId"),
        versionId: digest(row.versionId, "versionId"),
        cursor: cursor(row.cursor),
        servingPinId: text(row.servingPinId, "servingPinId"),
        predecessorImageId: digest(row.predecessorImageId, "predecessorImageId"),
        predecessorVersionId: digest(row.predecessorVersionId, "predecessorVersionId"),
        predecessorPinId: text(row.predecessorPinId, "predecessorPinId"),
        clientScopeEpoch: digest(row.clientScopeEpoch, "clientScopeEpoch", "cse1_b3:"),
        route: selectedRoute,
        targetFrameId: text(row.targetFrameId, "targetFrameId"),
        targetOccurrenceId,
        navigation,
        uiPlanDigest: digest(row.uiPlanDigest, "uiPlanDigest"),
        nativeDataDigest,
        clientModules: clientModules(row.clientModules),
      });
    }
    if (kind === "record-envelope") {
      const observed =
        value !== null && typeof value === "object" && Object.hasOwn(value, "observation");
      const row = record(
        value,
        [
          "revision",
          "kind",
          "deliveryId",
          "index",
          "nativeKind",
          "frameId",
          "address",
          "payloadHash",
          "dependencyAcceptanceDigest",
          ...(observed ? ["observation"] : []),
        ],
        "record-envelope",
      );
      if (row.revision !== 1 || !NATIVE_KINDS.has(row.nativeKind as string))
        fail("shape", "record-envelope.kind");
      return Object.freeze({
        revision: 1,
        kind,
        deliveryId: text(row.deliveryId, "deliveryId"),
        index: count(row.index, "index", UI_DELIVERY_BOUNDS_V1.records - 1),
        nativeKind: row.nativeKind as UiDeliveryNativeKindV1,
        frameId: text(row.frameId, "frameId"),
        address: row.address === null ? null : text(row.address, "address", 1024),
        payloadHash: digest(row.payloadHash, "payloadHash"),
        dependencyAcceptanceDigest: digest(
          row.dependencyAcceptanceDigest,
          "dependencyAcceptanceDigest",
        ),
        ...(observed ? { observation: carried(row.observation) } : {}),
      });
    }
    if (kind === "native-record") {
      const row = record(value, ["revision", "kind", "deliveryId", "payload"], "native-record");
      if (
        row.revision !== 1 ||
        typeof row.payload !== "string" ||
        ENCODER.encode(row.payload).length > UI_DELIVERY_BOUNDS_V1.nativeRecordBytes
      )
        fail("limit", "native-record.payload");
      return Object.freeze({
        revision: 1,
        kind,
        deliveryId: text(row.deliveryId, "deliveryId"),
        payload: row.payload,
      });
    }
    if (kind === "delivery-complete") {
      const row = record(
        value,
        ["revision", "kind", "deliveryId", "recordCount", "finalHash", "addressedSetDigest"],
        "delivery-complete",
      );
      if (row.revision !== 1) fail("shape", "delivery-complete.revision");
      return Object.freeze({
        revision: 1,
        kind,
        deliveryId: text(row.deliveryId, "deliveryId"),
        recordCount: count(row.recordCount, "recordCount", UI_DELIVERY_BOUNDS_V1.records),
        finalHash: digest(row.finalHash, "finalHash"),
        addressedSetDigest: digest(row.addressedSetDigest, "addressedSetDigest"),
      });
    }
    if (kind === "delivery-abort") {
      const row = record(value, ["revision", "kind", "deliveryId", "reason"], "delivery-abort");
      if (row.revision !== 1 || !ABORT_REASONS.includes(row.reason as string)) {
        fail("shape", "delivery-abort.reason");
      }
      return Object.freeze({
        revision: 1,
        kind,
        deliveryId: text(row.deliveryId, "deliveryId"),
        reason: row.reason as UiDeliveryAbortV1["reason"],
      });
    }
    return fail("shape", "kind");
  } catch (error) {
    if (error instanceof UiDeliveryProtocolErrorV1) throw error;
    return fail("shape", error instanceof Error ? error.message : "frame");
  }
}

/** One newline-delimited outer frame; native JSON remains an opaque string until admitted. */
export function encodeUiDeliveryLineV1(value: UiDeliveryFrameV1): Uint8Array {
  const line = ENCODER.encode(`${JSON.stringify(ownUiDeliveryFrameV1(value))}\n`);
  if (line.length > UI_DELIVERY_BOUNDS_V1.nativeRecordBytes + 4 * 1024) fail("limit", "line");
  return line;
}

export function decodeUiDeliveryLineV1(bytes: Uint8Array): UiDeliveryFrameV1 {
  if (
    bytes.length === 0 ||
    bytes.length > UI_DELIVERY_BOUNDS_V1.nativeRecordBytes + 4 * 1024 ||
    bytes[bytes.length - 1] !== 10
  )
    fail("shape", "line");
  try {
    return ownUiDeliveryFrameV1(JSON.parse(DECODER.decode(bytes.subarray(0, -1))));
  } catch (error) {
    if (error instanceof UiDeliveryProtocolErrorV1) throw error;
    return fail("shape", "line");
  }
}

/** Browser → host: Router accepted a navigation. `adopt` names in-flight deliveries it still needs. */
export interface UiNavigationIntentV1 {
  readonly revision: 1;
  readonly kind: "navigation-intent";
  /** Monotone per browser document; 0 is the bootstrap. Orders intents; never authority. */
  readonly epoch: number;
  readonly url: UiDeliveryUrlV1;
  readonly adopt: readonly string[];
  /**
   * Additive: this intent re-renders `url` (the current destination) under the promoted
   * release at this feed cursor. The gateway derives that release and its proof from its own
   * promotion records; the cursor names which one, never an image. Absent on a route intent.
   */
  readonly promotion?: UiDeliveryCursorV1;
}
export type UiNavigationRefusalReasonV1 =
  | "superseded"
  | "unmatched"
  | "adoption"
  | "image-unavailable"
  | "unsupported";
const NAVIGATION_REFUSALS: readonly string[] = [
  "superseded",
  "unmatched",
  "adoption",
  "image-unavailable",
  "unsupported",
];
export type UiNavigationAdmissionV1 =
  | {
      readonly revision: 1;
      readonly kind: "navigation-accepted";
      readonly epoch: number;
      readonly releaseImageId: string;
      readonly versionId: string;
      /** The host lease's scope-derived epoch; every level open of this attempt carries it. */
      readonly clientScopeEpoch: string;
      /** Host-matched destination; the leaf route id is required. */
      readonly route: UiDeliveryRouteV1;
      /** Server levels of the destination chain, root to leaf. */
      readonly levels: readonly UiRouteLevelTargetV1[];
      readonly adopted: readonly string[];
    }
  | {
      readonly revision: 1;
      readonly kind: "navigation-refused";
      readonly epoch: number;
      readonly reason: UiNavigationRefusalReasonV1;
    };
/** Browser-confirmed completed route: the exact recovery target. */
export interface UiConfirmedRouteV1 {
  readonly url: UiDeliveryUrlV1;
  readonly releaseImageId: string;
  readonly versionId: string;
}
/** Browser → host: every level of `epoch` has its terminal witness and Router presented the target. */
export interface UiRouteReceiptV1 {
  readonly revision: 1;
  readonly kind: "route-receipt";
  readonly epoch: number;
  readonly url: UiDeliveryUrlV1;
  readonly releaseImageId: string;
  readonly deliveries: readonly string[];
}
export type UiRouteReceiptRefusalReasonV1 =
  | "superseded"
  | "incomplete"
  | "mismatch"
  | "unsupported";
const RECEIPT_REFUSALS: readonly string[] = ["superseded", "incomplete", "mismatch", "unsupported"];
export type UiRouteReceiptResultV1 =
  | {
      readonly revision: 1;
      readonly kind: "route-confirmed";
      readonly epoch: number;
      readonly route: UiConfirmedRouteV1;
    }
  | {
      readonly revision: 1;
      readonly kind: "route-receipt-refused";
      readonly epoch: number;
      readonly reason: UiRouteReceiptRefusalReasonV1;
    };

/** Discard one unapplied promotion; the gateway binds the current document mount. */
export interface UiPromotionDiscardV1 {
  readonly revision: 1;
  readonly kind: "discard-promotion";
  readonly epoch: number;
}
export type UiPromotionDiscardResultV1 =
  | { readonly revision: 1; readonly kind: "promotion-discarded"; readonly epoch: number }
  | {
      readonly revision: 1;
      readonly kind: "promotion-discard-refused";
      readonly epoch: number;
      readonly reason: "superseded";
    };

export function ownUiPromotionDiscardV1(value: unknown): UiPromotionDiscardV1 {
  return closedRecord(value, "discard-promotion", () => {
    const row = record(value, ["revision", "kind", "epoch"], "discard-promotion");
    if (row.revision !== 1 || row.kind !== "discard-promotion")
      fail("shape", "discard-promotion.kind");
    return Object.freeze({
      revision: 1,
      kind: "discard-promotion",
      epoch: epoch(row.epoch, "epoch"),
    });
  });
}

export function ownUiPromotionDiscardResultV1(value: unknown): UiPromotionDiscardResultV1 {
  return closedRecord(value, "promotion-discard-result", () => {
    const kind = (value as { readonly kind?: unknown } | null)?.kind;
    if (kind !== "promotion-discarded" && kind !== "promotion-discard-refused")
      fail("shape", "promotion-discard-result.kind");
    const row = record(
      value,
      ["revision", "kind", "epoch", ...(kind === "promotion-discard-refused" ? ["reason"] : [])],
      kind,
    );
    if (row.revision !== 1) fail("shape", "promotion-discard-result.revision");
    const selectedEpoch = epoch(row.epoch, "epoch");
    if (kind === "promotion-discard-refused") {
      if (row.reason !== "superseded") fail("shape", "promotion-discard-refused.reason");
      return Object.freeze({ revision: 1, kind, epoch: selectedEpoch, reason: "superseded" });
    }
    return Object.freeze({ revision: 1, kind, epoch: selectedEpoch });
  });
}

function closedRecord<T>(value: unknown, at: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof UiDeliveryProtocolErrorV1) throw error;
    return fail("shape", error instanceof Error ? error.message : at);
  }
}

export function ownUiNavigationIntentV1(value: unknown): UiNavigationIntentV1 {
  return closedRecord(value, "navigation-intent", () => {
    const promoted =
      value !== null && typeof value === "object" && Object.hasOwn(value, "promotion");
    const row = record(
      value,
      ["revision", "kind", "epoch", "url", "adopt", ...(promoted ? ["promotion"] : [])],
      "navigation-intent",
    );
    if (row.revision !== 1 || row.kind !== "navigation-intent")
      fail("shape", "navigation-intent.kind");
    const adopt = deliveryIds(row.adopt, "adopt");
    // A promotion re-renders the current destination under another image: nothing is adoptable.
    if (promoted && adopt.length > 0) fail("shape", "navigation-intent.adopt");
    return Object.freeze({
      revision: 1,
      kind: "navigation-intent",
      epoch: epoch(row.epoch, "epoch"),
      url: url(row.url, "url"),
      adopt,
      ...(promoted ? { promotion: cursor(row.promotion) } : {}),
    });
  });
}

export function ownUiNavigationAdmissionV1(value: unknown): UiNavigationAdmissionV1 {
  return closedRecord(value, "navigation-admission", () => {
    const kind = (value as { readonly kind?: unknown } | null)?.kind;
    if (kind === "navigation-refused") {
      const row = record(value, ["revision", "kind", "epoch", "reason"], kind);
      if (row.revision !== 1 || !NAVIGATION_REFUSALS.includes(row.reason as string))
        fail("shape", "navigation-refused.reason");
      return Object.freeze({
        revision: 1,
        kind,
        epoch: epoch(row.epoch, "epoch"),
        reason: row.reason as UiNavigationRefusalReasonV1,
      });
    }
    if (kind !== "navigation-accepted") return fail("shape", "navigation-admission.kind");
    const row = record(
      value,
      [
        "revision",
        "kind",
        "epoch",
        "releaseImageId",
        "versionId",
        "clientScopeEpoch",
        "route",
        "levels",
        "adopted",
      ],
      kind,
    );
    if (row.revision !== 1) fail("shape", "navigation-accepted.revision");
    const selected = route(row.route);
    if (selected.routeId === null) fail("shape", "route.routeId");
    const levels = Object.freeze(
      ownArray(row.levels, "levels", (item, index) => levelTarget(item, `levels[${index}]`)),
    );
    if (new Set(levels.map((level) => level.routeId)).size !== levels.length || levels.length > 64)
      fail("shape", "levels");
    return Object.freeze({
      revision: 1,
      kind,
      epoch: epoch(row.epoch, "epoch"),
      releaseImageId: digest(row.releaseImageId, "releaseImageId"),
      versionId: digest(row.versionId, "versionId"),
      clientScopeEpoch: digest(row.clientScopeEpoch, "clientScopeEpoch", "cse1_b3:"),
      route: selected,
      levels,
      adopted: deliveryIds(row.adopted, "adopted"),
    });
  });
}

function confirmedRoute(value: unknown): UiConfirmedRouteV1 {
  const row = record(value, ["url", "releaseImageId", "versionId"], "route");
  return Object.freeze({
    url: url(row.url, "route.url"),
    releaseImageId: digest(row.releaseImageId, "route.releaseImageId"),
    versionId: digest(row.versionId, "route.versionId"),
  });
}

export function ownUiRouteReceiptV1(value: unknown): UiRouteReceiptV1 {
  return closedRecord(value, "route-receipt", () => {
    const row = record(
      value,
      ["revision", "kind", "epoch", "url", "releaseImageId", "deliveries"],
      "route-receipt",
    );
    if (row.revision !== 1 || row.kind !== "route-receipt") fail("shape", "route-receipt.kind");
    return Object.freeze({
      revision: 1,
      kind: "route-receipt",
      epoch: epoch(row.epoch, "epoch"),
      url: url(row.url, "url"),
      releaseImageId: digest(row.releaseImageId, "releaseImageId"),
      deliveries: deliveryIds(row.deliveries, "deliveries"),
    });
  });
}

export function ownUiRouteReceiptResultV1(value: unknown): UiRouteReceiptResultV1 {
  return closedRecord(value, "route-receipt-result", () => {
    const kind = (value as { readonly kind?: unknown } | null)?.kind;
    if (kind === "route-confirmed") {
      const row = record(value, ["revision", "kind", "epoch", "route"], kind);
      if (row.revision !== 1) fail("shape", "route-confirmed.revision");
      return Object.freeze({
        revision: 1,
        kind,
        epoch: epoch(row.epoch, "epoch"),
        route: confirmedRoute(row.route),
      });
    }
    if (kind !== "route-receipt-refused") return fail("shape", "route-receipt-result.kind");
    const row = record(value, ["revision", "kind", "epoch", "reason"], kind);
    if (row.revision !== 1 || !RECEIPT_REFUSALS.includes(row.reason as string))
      fail("shape", "route-receipt-refused.reason");
    return Object.freeze({
      revision: 1,
      kind,
      epoch: epoch(row.epoch, "epoch"),
      reason: row.reason as UiRouteReceiptRefusalReasonV1,
    });
  });
}

/** A navigation URL (pathname and search, no hash): the exact recovery/handoff document address. */
export function ownUiDeliveryUrlV1(value: unknown): UiDeliveryUrlV1 {
  return closedRecord(value, "url", () => url(value, "url"));
}

export function ownUiConfirmedRouteV1(value: unknown): UiConfirmedRouteV1 {
  return closedRecord(value, "confirmed-route", () => confirmedRoute(value));
}

const INITIAL_HASH = hashCanonicalId("b3:", ENCODER.encode(`${DOMAIN}:initial`));
export function uiDeliveryPayloadHashV1(payload: string): string {
  return hashCanonicalId("b3:", ENCODER.encode(payload));
}
export function uiDeliveryNextHashV1(
  previous: string,
  envelope: UiDeliveryRecordEnvelopeV1,
): string {
  return hashCanonicalId("b3:", ENCODER.encode(JSON.stringify([DOMAIN, previous, envelope])));
}
export function uiDeliveryAddressedSetDigestV1(addresses: ReadonlySet<string>): string {
  return hashCanonicalId("b3:", ENCODER.encode(JSON.stringify([DOMAIN, [...addresses].sort()])));
}

export type UiDeliveryTranscriptEventV1 =
  | { readonly kind: "open"; readonly open: UiDeliveryOpenV1 }
  | { readonly kind: "envelope"; readonly envelope: UiDeliveryRecordEnvelopeV1 }
  | {
      readonly kind: "record";
      readonly envelope: UiDeliveryRecordEnvelopeV1;
      readonly payload: string;
    }
  | { readonly kind: "complete"; readonly complete: UiDeliveryCompleteV1 }
  | { readonly kind: "abort"; readonly abort: UiDeliveryAbortV1 };

/** Sequence and completeness proof. Caller additionally checks admitted image/plan and native address. */
export class UiDeliveryTranscriptV1 {
  #open: UiDeliveryOpenV1 | undefined;
  #pending: UiDeliveryRecordEnvelopeV1 | undefined;
  #records = 0;
  #bytes = 0;
  #hash: string = INITIAL_HASH;
  #addresses = new Set<string>();
  #closed = false;
  #refused = false;

  get recordCount(): number {
    return this.#records;
  }
  get finalHash(): string {
    return this.#hash;
  }
  get addressedSetDigest(): string {
    return uiDeliveryAddressedSetDigestV1(this.#addresses);
  }

  accept(input: UiDeliveryFrameV1): UiDeliveryTranscriptEventV1 {
    if (this.#refused || this.#closed) fail("sequence", "closed");
    try {
      return this.#accept(input);
    } catch (error) {
      this.#refused = true;
      throw error;
    }
  }

  #accept(input: UiDeliveryFrameV1): UiDeliveryTranscriptEventV1 {
    const frame = ownUiDeliveryFrameV1(input);
    if (frame.kind === "delivery-open") {
      if (this.#open !== undefined) fail("sequence", "delivery-open");
      this.#open = frame;
      return Object.freeze({ kind: "open", open: frame });
    }
    if (this.#open === undefined || frame.deliveryId !== this.#open.deliveryId)
      fail("identity", "deliveryId");
    if (frame.kind === "record-envelope") {
      if (frame.frameId !== this.#open.targetFrameId) fail("identity", "frameId");
      if (
        this.#pending !== undefined ||
        frame.index !== this.#records ||
        this.#records >= UI_DELIVERY_BOUNDS_V1.records
      ) {
        fail("sequence", "record-envelope.index");
      }
      this.#pending = frame;
      return Object.freeze({ kind: "envelope", envelope: frame });
    }
    if (frame.kind === "native-record") {
      const envelope = this.#pending;
      if (envelope === undefined) fail("sequence", "native-record.unpaired");
      if (uiDeliveryPayloadHashV1(frame.payload) !== envelope.payloadHash)
        fail("payload-hash", "native-record.payload");
      this.#bytes +=
        ENCODER.encode(frame.payload).length + ENCODER.encode(JSON.stringify(envelope)).length;
      if (this.#bytes > UI_DELIVERY_BOUNDS_V1.answerBytes) fail("limit", "answerBytes");
      this.#pending = undefined;
      this.#records += 1;
      this.#hash = uiDeliveryNextHashV1(this.#hash, envelope);
      this.#addresses.add(`${envelope.frameId}\0${envelope.address ?? ""}`);
      return Object.freeze({ kind: "record", envelope, payload: frame.payload });
    }
    if (this.#pending !== undefined) fail("sequence", "terminal.with-pending-record");
    if (frame.kind === "delivery-abort") {
      this.#closed = true;
      return Object.freeze({ kind: "abort", abort: frame });
    }
    if (
      frame.recordCount !== this.#records ||
      frame.finalHash !== this.#hash ||
      frame.addressedSetDigest !== this.addressedSetDigest
    )
      fail("terminal-proof", "delivery-complete");
    this.#closed = true;
    return Object.freeze({ kind: "complete", complete: frame });
  }

  /** EOF is never a success witness, even after a valid native `complete` record. */
  finishEof(): void {
    if (!this.#closed) fail("incomplete", "eof");
  }
}

/** Decode one bounded response incrementally. Returning early cancels the transport body. */
export async function* readUiDeliveryFramesV1(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<UiDeliveryFrameV1> {
  const reader = body.getReader();
  const transcript = new UiDeliveryTranscriptV1();
  const fragments: Uint8Array[] = [];
  let lineBytes = 0;
  let answerBytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      answerBytes += next.value.byteLength;
      if (answerBytes > UI_DELIVERY_BOUNDS_V1.answerBytes) fail("limit", "answerBytes");
      let start = 0;
      for (let index = 0; index < next.value.byteLength; index += 1) {
        if (next.value[index] !== 10) continue;
        const tail = next.value.subarray(start, index + 1);
        lineBytes += tail.byteLength;
        if (lineBytes > UI_DELIVERY_BOUNDS_V1.nativeRecordBytes + 4 * 1024) fail("limit", "line");
        const line = new Uint8Array(lineBytes);
        let offset = 0;
        for (const fragment of fragments) {
          line.set(fragment, offset);
          offset += fragment.byteLength;
        }
        line.set(tail, offset);
        fragments.length = 0;
        lineBytes = 0;
        const frame = decodeUiDeliveryLineV1(line);
        transcript.accept(frame);
        yield frame;
        start = index + 1;
      }
      if (start < next.value.byteLength) {
        const tail = next.value.subarray(start);
        lineBytes += tail.byteLength;
        if (lineBytes > UI_DELIVERY_BOUNDS_V1.nativeRecordBytes + 4 * 1024) fail("limit", "line");
        fragments.push(tail);
      }
    }
    if (lineBytes !== 0) fail("incomplete", "line");
    transcript.finishEof();
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

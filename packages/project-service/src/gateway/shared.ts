/**
 * What the browser gateway (`project-browser-service.ts`) shares with its route modules
 * (`gateway/*.ts`): its read view, a request's context, and the response, release and feed helpers.
 */
import {
  type IssuedRecordRetentionV1,
  issueInterpretedSuccessorV1,
} from "../interpreted-successor-issuer.js";
import type { UserAssertionClaims } from "@karst/app-host/user-assertion";
import type { PreviewV1 } from "@karst/browser-shell/preview-protocol";
import type { PreviewReleaseFollowV1 } from "@karst/browser-shell/preview-focus";
import { hashCanonicalId } from "@karst/crypto";
import type { PlatformRole } from "@karst/auth";
import {
  ownProjectBrowserEventIdV1,
  PROJECT_ATTACHMENT_SELECTION_EVENT_V1,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  type ProjectBrowserAttachmentSelectionEventV1,
  type ProjectBrowserAttachmentStatusV1,
  type ProjectBrowserAttachmentsV1,
  type ProjectBrowserBootHoldV1,
  type ProjectBrowserClientIdV1,
  type ProjectBrowserCursorV1,
  type ProjectBrowserDiagnosticV1,
  type ProjectBrowserPublicEnvironmentV1,
  type ProjectBrowserReleaseEventV1,
  type ProjectBrowserReleaseV1,
} from "@karst/browser-shell/project-browser-protocol";
import type { AuthorRequestsV1 } from "../author-routes.js";
import { type ProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  type BootstrapAttemptIdV1,
  type BootstrapDiagnosticV1,
  PROJECT_SIGNED_OUT_USER_TAG,
} from "@karst/browser-shell/project-bootstrap-protocol";
import {
  type ProjectShellAssetBytesV1,
  ProjectShellAssets,
} from "@karst/browser-shell/project-shell-assets";
import { PROJECT_UI_DELIVERY_PATHS_V1 } from "@karst/browser-shell/project-ui-delivery-protocol";
import {
  isServerFunctionPathname,
  serverFunctionIdFromPathname,
} from "@karst/app-host/server-function-path";
import { isReservedHostPath } from "@karst/app-host/reserved-host-paths";
import {
  type FileRouteHttpLookupV1,
  type FileRouteHttpMatchableV1,
  fileRouteHttpMatcherV1,
} from "@karst/nf-transform/file-route-http-matcher";
import { isUiDeliveryHostPathname } from "@karst/app-host/ui-delivery-host-protocol";
import type { ReleaseImageId, UiConfirmedRouteV1 } from "@karst/atlas";
import {
  isUiBootstrapPathname,
  type UiBootstrapBoundaryV1,
  type UiBootstrapFailedFragmentV1,
  type UiBootstrapHandledErrorV1,
} from "@karst/app-host/ui-bootstrap-protocol";
import type { ProjectHelmPort } from "../helm-port.js";
import type { RenderReportDiagnostic } from "../render-evidence.js";
import {
  ANONYMOUS_PROGRAM_CALLER,
  type ProgramCaller,
  type ProgramTier,
} from "../program-reach.js";
import {
  type ProjectBootstrapLifetime,
  ProjectBootstrapLifetimes,
  type ProjectBootstrapRelease,
} from "../project-bootstrap-lifetime.js";
import { ownLocalProcessManifest } from "../local-process-manifest.js";
import type { BoundProjectPublication } from "../publication-store.js";
import {
  acceptedServerArtifactOfPublishedFile,
  exactFile,
  projectPublicationHttpEntries,
  serverOwnedUiPlan,
} from "../publication-reader.js";

export { serverOwnedUiPlan };
import type {
  ProjectPromotionCursor,
  ProjectPromotionRecord,
  ProjectPromotionReplay,
} from "../project-promotion.js";
import type { ProjectActivityEventV1, ProjectActivityUiBoundaryV1 } from "../activity.js";
import type {
  MintRequestAssertion,
  ProjectBrowserGateway,
  ProjectBrowserGatewayOptions,
  ProjectGatewayAuth,
} from "../project-browser-service.js";
import { type ApplicationPreviewInterpreted, releaseIdentityKey } from "../served-release.js";
import type { FeedSubscribers } from "./feed-subscribers.js";

export { releaseIdentityKey };
import type { AuthoringEventV1 } from "../authoring-events.js";

/**
 * The authoring events route modules listen to; `served`, the issued records and `attachments`
 * are the gateway's own, only Helm's mirror reads `catalog-values`, `agent-attachments` and
 * `program-links`, only the owner mirror `program-owners`, and only Helm `created-programs`.
 */
export type GatewayEventKind = Exclude<
  AuthoringEventV1["kind"],
  | "served"
  | "issued-record"
  | "issued-record-released"
  | "attachments"
  | "catalog-values"
  | "agent-attachments"
  | "program-links"
  | "program-owners"
  | "created-programs"
>;
export type GatewayEvent<K extends GatewayEventKind> = Extract<
  AuthoringEventV1,
  { readonly kind: K }
>;

/**
 * One SSE event or field may be as large as one immutable asset: a release event can carry its
 * interpreted successor message. The closed SSE parser counts bytes linearly, so a
 * large bound costs nothing on small events.
 */
const IMMUTABLE_ASSET_BYTES = 8 * 1024 * 1024;

/** Bound on a snapshot's wait for the attachment check at its base. */

/**
 * A release event inlines its attachment selection only while the event stays within this size;
 * otherwise the selection follows as its own `attachment-selection` event. Independent of the SSE
 * bounds, so when attachments inline does not change with them.
 */
const RELEASE_ATTACHMENTS_INLINE_BYTES = 48 * 1024;

export const PROJECT_BROWSER_BOUNDS_V1 = Object.freeze({
  sseMaxEventBytes: IMMUTABLE_ASSET_BYTES,
  sseMaxFieldBytes: IMMUTABLE_ASSET_BYTES,
  immutableCacheEntries: 32,
  immutableCacheBytes: 16 * 1024 * 1024,
  immutableAssetBytes: IMMUTABLE_ASSET_BYTES,
});

export const encoder = new TextEncoder();

export function isProjectStoragePathname(pathname: string): boolean {
  return pathname === "/storage" || pathname.startsWith("/storage/");
}

/** The host routes refresh separately from functions; the project gateway forwards both. */
export function isProjectApplicationPathname(pathname: string): boolean {
  if (isUiBootstrapPathname(pathname) || isUiDeliveryHostPathname(pathname)) return false;
  return pathname === "/_server/query-refresh" || isServerFunctionPathname(pathname);
}

/** A server-function call (`/_server/<id>`): not refresh, UI bootstrap or UI delivery. */
export function isServerFunctionCallPathname(pathname: string): boolean {
  return (
    pathname !== "/_server/query-refresh" &&
    isProjectApplicationPathname(pathname) &&
    serverFunctionIdFromPathname(pathname) !== undefined
  );
}

/** A request path no host-owned namespace claims: the host matches it against its method table. */
export function isHttpEntryPathname(pathname: string): boolean {
  return !isReservedHostPath(pathname) && !isReservedHostPath(pathname.replace(/\/+$/u, ""));
}

/** The exact local-process manifest a promotion record binds. */
export function exactLocalProcessManifest(record: ProjectPromotionRecord) {
  const manifest = ownLocalProcessManifest(record.lifecycle.manifest);
  if (
    manifest.generation !== record.lifecycle.generation ||
    manifest.manifestDigest !== record.lifecycle.manifestDigest ||
    manifest.publicationRef !== record.browserRelease.publicationRef ||
    manifest.acceptedVersionId !== record.browserRelease.versionId
  ) {
    throw new TypeError("project browser application manifest differs from the active promotion");
  }
  return manifest;
}

/** A browser page load of a path outside the reserved Karst and server-function prefixes. */
export function isPageNavigation(request: Request, pathname: string): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (pathname.startsWith("/__karst/") || pathname.startsWith("/_server/")) return false;
  const destination = request.headers.get("sec-fetch-dest");
  return destination === null
    ? request.headers.get("accept")?.includes("text/html") === true
    : destination === "document";
}

/**
 * The installed host refused a control request outright (HTTP 4xx): the same request cannot
 * succeed on retry. A promotion the host refuses this way takes the exact document reload.
 */
export class ProjectHostControlRefusedError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
  ) {
    super(
      `project application control route ${path} refused the request with HTTP ${String(status)}`,
    );
    this.name = "ProjectHostControlRefusedError";
  }
}

export function cursorOf(cursor: ProjectPromotionCursor): ProjectBrowserCursorV1 {
  return Object.freeze({ epoch: cursor.epoch, seq: cursor.seq });
}

export function eventId(cursor: ProjectPromotionCursor): `pbe1.${string}.${number}` {
  return ownProjectBrowserEventIdV1(`pbe1.${cursor.epoch}.${cursor.seq}`, cursorOf(cursor));
}

const publicationUiPlans = new WeakMap<BoundProjectPublication, boolean>();

/**
 * Whether the publication carries the UI plan the host binds under `delivery.ssr`: its accepted
 * server artifact's `uiArtifact`. An island revision is published only from that artifact, so it
 * needs no separate check. The gateway serves an SSR document only for such a publication, and
 * reports KST_SSR_ACTIVATION_PENDING on activating one without.
 */
export function publicationHasUiPlan(publication: BoundProjectPublication): boolean {
  let bound = publicationUiPlans.get(publication);
  if (bound === undefined) {
    bound =
      acceptedServerArtifactOfPublishedFile(
        exactFile(
          publication,
          (file) => file.role === "server-artifact",
          "accepted server artifact",
        ),
        publication.material.files,
      ).uiArtifact !== undefined;
    publicationUiPlans.set(publication, bound);
  }
  return bound;
}

export function releaseHeaders(release: ProjectBrowserReleaseV1): Headers {
  return new Headers({
    [PROJECT_BROWSER_PROJECT_HEADER]: release.projectId,
    [PROJECT_BROWSER_VERSION_HEADER]: release.versionId,
    [PROJECT_BROWSER_PUBLICATION_HEADER]: release.publicationRef,
    [PROJECT_BROWSER_REVISION_HEADER]: release.revision.digest,
    [PROJECT_BROWSER_STYLESHEET_HEADER]: release.stylesheet.digest,
  });
}

export function json(value: unknown, status = 200, release?: ProjectBrowserReleaseV1): Response {
  const headers = release === undefined ? new Headers() : releaseHeaders(release);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(value), { status, headers });
}

const UTF8 = new TextEncoder();

/** `head` as JSON with one more member, `successor`, spliced in as the issued message bytes (no re-encode). */
export function jsonWithSuccessor(
  head: Readonly<Record<string, unknown>>,
  successor: Uint8Array,
  status: number,
  release?: ProjectBrowserReleaseV1,
): Response {
  const text = JSON.stringify(head);
  const prefix = UTF8.encode(`${text.slice(0, -1)}${text === "{}" ? "" : ","}"successor":`);
  const body = new Uint8Array(prefix.byteLength + successor.byteLength + 1);
  body.set(prefix, 0);
  body.set(successor, prefix.byteLength);
  body[body.byteLength - 1] = 0x7d;
  const headers = release === undefined ? new Headers() : releaseHeaders(release);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(body, { status, headers });
}

/** A coded diagnostic as its wire row: code, fault, message and repair. */
function diagnosticRow(error: ProjectDiagnosticError) {
  return { code: error.code, fault: error.fault, message: error.message, repair: error.repair };
}

/** Authoring stopped (KST_AUTHORING_STOPPED, KST_AUTHORING_STOPPED_NOT_RESTARTED or KST_AUTHORING_OUTCOME_UNKNOWN): HTTP 503 with the refusal envelope Helm's routes read. */
export function authoringStoppedReply(error: ProjectDiagnosticError): Response {
  return json({ revision: 1, outcome: "refused", diagnostics: [diagnosticRow(error)] }, 503);
}

/** The hold that says authoring stopped (KST_AUTHORING_STOPPED or KST_AUTHORING_STOPPED_NOT_RESTARTED), while it holds delivery. */
export function authoringStoppedHold(core: GatewayCore): ProjectBrowserBootHoldV1 | undefined {
  const code = core.held?.body.diagnostic.code;
  return code === "KST_AUTHORING_STOPPED" || code === "KST_AUTHORING_STOPPED_NOT_RESTARTED"
    ? core.held?.body
    : undefined;
}

export function text(value: string, status: number): Response {
  return new Response(value, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

export function responseBody(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

export function sameRequestRelease(request: Request, release: ProjectBrowserReleaseV1): boolean {
  return (
    request.headers.get(PROJECT_BROWSER_PROJECT_HEADER) === release.projectId &&
    request.headers.get(PROJECT_BROWSER_VERSION_HEADER) === release.versionId &&
    request.headers.get(PROJECT_BROWSER_PUBLICATION_HEADER) === release.publicationRef &&
    request.headers.get(PROJECT_BROWSER_REVISION_HEADER) === release.revision.digest &&
    request.headers.get(PROJECT_BROWSER_STYLESHEET_HEADER) === release.stylesheet.digest
  );
}

/** The pushed successor of one release: its issued message bytes, spliced in unchanged. */
export interface PushedSuccessorBytes {
  readonly basis: string | null;
  readonly want: string;
  readonly message: Uint8Array;
}

export function encodeEvent(
  record: ProjectPromotionRecord,
  release: ProjectBrowserReleaseV1,
  /** The record's host `PUBLIC_` environment and server-side members; each absent: unknown. */
  environment: {
    readonly publicEnvironment?: ProjectBrowserPublicEnvironmentV1;
    readonly serverSide?: string;
  },
  reload = false,
  attachments?: ProjectBrowserAttachmentsV1,
  pushed?: PushedSuccessorBytes,
  /** The text the revision route answers for `release` (`revisionManifest`). */
  revisionManifest?: string,
  /** The saving call and where its change shows: a live broadcast's only. */
  follow?: PreviewReleaseFollowV1,
): Uint8Array {
  const event: ProjectBrowserReleaseEventV1 = Object.freeze({
    revision: 1,
    kind: "release",
    eventId: eventId(record.promotionCursor),
    cursor: cursorOf(record.promotionCursor),
    release,
    ...(record.selection === undefined && !reload ? {} : { reload: "document" as const }),
    ...environment,
    ...(follow === undefined ? {} : { follow }),
  });
  const framed = (data: string, push?: PushedSuccessorBytes, manifest?: string): Uint8Array => {
    const head = encoder.encode(`id: ${event.eventId}\nevent: release\ndata: `);
    const open =
      manifest === undefined
        ? data
        : `${data.slice(0, -1)},"revisionManifest":${JSON.stringify(manifest)}}`;
    const body = encoder.encode(
      push === undefined
        ? open
        : `${open.slice(0, -1)},"interpreted":{"basis":${JSON.stringify(push.basis)},"want":${JSON.stringify(push.want)},"message":`,
    );
    const tail = encoder.encode(push === undefined ? "\n\n" : "}}\n\n");
    const message = push?.message;
    const out = new Uint8Array(
      head.byteLength + body.byteLength + (message?.byteLength ?? 0) + tail.byteLength,
    );
    out.set(head);
    out.set(body, head.byteLength);
    if (message !== undefined) out.set(message, head.byteLength + body.byteLength);
    out.set(tail, out.byteLength - tail.byteLength);
    return out;
  };
  // The data line is `data: <json>\n`; the whole event also counts its id, event and blank lines.
  const fits = (bytes: Uint8Array): boolean =>
    bytes.byteLength <= PROJECT_BROWSER_BOUNDS_V1.sseMaxEventBytes &&
    bytes.byteLength - (`id: ${event.eventId}\nevent: release\n`.length + 1) <=
      PROJECT_BROWSER_BOUNDS_V1.sseMaxFieldBytes;
  /**
   * The event with the manifest and the pushed message; without the manifest, then without the
   * message too, when they do not fit the SSE bounds.
   */
  const frame = (data: string): Uint8Array => {
    if (revisionManifest !== undefined) {
      const withManifest = framed(data, pushed, revisionManifest);
      if (fits(withManifest)) return withManifest;
    }
    if (pushed !== undefined) {
      const withPush = framed(data, pushed);
      if (fits(withPush)) return withPush;
    }
    return framed(data);
  };
  if (attachments === undefined) return frame(JSON.stringify(event));
  const carried = JSON.stringify(Object.freeze({ ...event, attachments }));
  if (encoder.encode(carried).byteLength <= RELEASE_ATTACHMENTS_INLINE_BYTES) return frame(carried);
  // A release whose selection would overflow the inline bound goes out bare, followed by the
  // selection as its own event (bounded by PROJECT_ATTACHMENTS_MAX_BYTES); native delivery is
  // never held by attachments.
  const bare = frame(JSON.stringify(event));
  const selection = encodeAttachmentEvent(record, attachments);
  const both = new Uint8Array(bare.byteLength + selection.byteLength);
  both.set(bare);
  both.set(selection, bare.byteLength);
  return both;
}

/**
 * A selection succession without a release. Its id repeats
 * the stream's release position, as for {@link encodeProgramEvent}.
 */
export function encodeAttachmentEvent(
  record: ProjectPromotionRecord,
  attachments: ProjectBrowserAttachmentsV1,
): Uint8Array {
  const event: ProjectBrowserAttachmentSelectionEventV1 = Object.freeze({
    revision: 1,
    kind: "attachment-selection",
    attachments,
  });
  return encoder.encode(
    `id: ${eventId(record.promotionCursor)}\nevent: ${PROJECT_ATTACHMENT_SELECTION_EVENT_V1}\n` +
      `data: ${JSON.stringify(event)}\n\n`,
  );
}

export type ActiveRelease = ProjectBootstrapRelease;

export type HttpEntryMatcher = (
  pathname: string,
  method: string,
) => FileRouteHttpLookupV1<FileRouteHttpMatchableV1>;

const HTTP_ENTRY_MATCHERS = new WeakMap<ActiveRelease, HttpEntryMatcher | null>();

/**
 * The method-table matcher of a release, built once: the host's matcher over the table its
 * publication carries, bound by the release's artifact digests. Null for a project without a
 * route directory.
 */
export function httpEntryMatcherOf(selected: ActiveRelease): HttpEntryMatcher | null {
  let matcher = HTTP_ENTRY_MATCHERS.get(selected);
  if (matcher === undefined) {
    const published = projectPublicationHttpEntries(selected.publication);
    if (published === undefined) {
      matcher = null;
    } else {
      if (
        !selected.record.browserRelease.artifactDigests.some(
          (artifact) =>
            artifact.storageKey === published.file.storageKey &&
            artifact.digest === published.file.digest,
        )
      ) {
        throw new TypeError(
          "published HTTP method table is absent from the exact promotion binding",
        );
      }
      matcher = fileRouteHttpMatcherV1(
        published.table.entries as readonly FileRouteHttpMatchableV1[],
      );
    }
    HTTP_ENTRY_MATCHERS.set(selected, matcher);
  }
  return matcher;
}

export interface UiLevelDelivery {
  readonly deliveryId: string;
  /** Issuing epoch; an adopting navigation moves it to its own epoch. */
  epoch: number;
  readonly hostRecord: ProjectPromotionRecord;
  readonly selected: ActiveRelease;
  /** Aborts the host exchange and ends the browser stream; idempotent. */
  readonly cancel: () => void;
}

/**
 * Issued releases kept per client for program admission. Least recently issued or used goes first;
 * a page held on an older release keeps it by using it (each admitted program request refreshes it).
 */
const ISSUED_RELEASES_BOUND = 16;

export function rememberIssuedRelease(
  client: BrowserClientState,
  release: ProjectBrowserReleaseV1,
): void {
  const releases = (client.issuedReleases ??= new Map());
  const key = releaseIdentityKey(release);
  releases.delete(key);
  releases.set(key, release);
  while (releases.size > ISSUED_RELEASES_BOUND) releases.delete(releases.keys().next().value!);
}

export interface BrowserClientState {
  /**
   * Each cursor issued to this client (broadcast, feed replay, snapshot, document bootstrap), by
   * `cursorKey`, with the monotonic time (`performance.now()`) it was first issued.
   */
  readonly issued: Map<string, number>;
  /**
   * Every release issued to this client, by exact identity: a program call or status
   * read from a page held on an older release reaches the owner, which answers with coded refusals.
   */
  issuedReleases?: Map<string, ProjectBrowserReleaseV1>;
  /**
   * The program activations this client opened, by id, with their program: the reach rule's
   * activation-to-program read. A release forgets one; the client's end forgets them all.
   */
  programActivations?: Map<string, string>;
  /** URL selected for this document; later Frames requests cannot change its route. */
  readonly documentUrl: string;
  uiReleaseImageId?: string;
  uiPlanDigest?: string;
  uiMount?: Readonly<{
    readonly mountId: string;
    readonly selected: ActiveRelease;
    readonly userId: string | null;
  }>;
  lastDurableInvocationId?: string;
  uiDelivery?: Readonly<{
    readonly deliveryId: string;
    readonly releaseImageId: ReleaseImageId;
    readonly hostRecord: ProjectPromotionRecord;
    readonly selected: ActiveRelease;
    readonly cancelDeadline: () => void;
  }>;
  uiFailedDelivery?: Readonly<{
    readonly predecessor: ActiveRelease;
    readonly predecessorImageId: string;
    readonly failed: ActiveRelease;
  }> &
    (Readonly<{ deliveryId: string }> | Readonly<{ epoch: number }>);
  /**
   * Level deliveries of accepted navigations, by delivery id. Several levels of one destination
   * stream at once; none of them occupies the single region-delivery slot.
   */
  uiLevels?: Map<string, UiLevelDelivery>;
  /**
   * Settled or retired level deliveries (bounded), so a repeated or late settle stays idempotent. A
   * completed level keeps the release it streamed while that release is among the newest few:
   * exact recovery may still name it.
   */
  uiLevelOutcomes?: Map<
    string,
    Readonly<{
      outcome: "complete" | "released" | "terminal" | "superseded";
      selected?: ActiveRelease;
    }>
  >;
  /** Newest navigation epoch this gateway saw accepted; an older level request or intent is superseded. */
  uiNavigationEpoch?: number;
  /** Discard revokes this epoch before host cleanup can await; older attempts are already obsolete. */
  uiDiscardedPromotionEpoch?: number;
  /** Latest promotion forwarded to the host, including an unreadable or still-pending answer. */
  uiRequestedPromotionEpoch?: number;
  /** Last browser-confirmed completed route and image (the host ledger's recovery target). */
  uiConfirmedRoute?: Readonly<{ epoch: number; route: UiConfirmedRouteV1 }>;
  /**
   * The accepted levelled promotion attempt: its level deliveries carry B's release, and its
   * route receipt moves the mount to B. A newer accepted intent or a handoff clears it.
   */
  uiPromotion?: Readonly<{ epoch: number; selected: ActiveRelease; releaseImageId: string }>;
  uiSettledDelivery?: Readonly<{
    readonly deliveryId: string;
    readonly outcome: "complete" | "released" | "terminal" | "superseded";
    readonly selected: ActiveRelease;
    readonly predecessor: ActiveRelease;
    readonly predecessorImageId: string;
  }>;
  uiRecoveryIssued?: boolean;
  uiHeldTransition?: string;
  uiHeldPredecessor?: ActiveRelease;
  uiCommittedRelease?: ActiveRelease;
  /** Last confirmed document installation; promotion and held candidates do not change it. */
  installed?: ProjectBrowserCursorV1;
  /**
   * The newest cursor this client's document was issued or installed at. A reload target must be
   * strictly after it: a reload to the document's own or an earlier release is a predecessor
   * reload, never a host-authorized successor target.
   */
  floor?: ProjectBrowserCursorV1;
  diagnostic?: ProjectBrowserDiagnosticV1;
  /** The page's latest attachment status. */
  attachmentStatus?: ProjectBrowserAttachmentStatusV1;
  /** The one bootstrap lifetime issued to this client's document, if any. */
  attempt?: ProjectBootstrapLifetime;
  /**
   * The handled errors an app `Errored` caught while the server rendered this document (at most
   * {@link SERVER_CAUGHT_MAX}), each with the `Errored`'s `slot`, until the document's render
   * report at the attempt's `cursor` hands them to Helm (`serverCaught`, `gateway/feed.ts`).
   */
  serverCaught?: Readonly<{
    cursor: ProjectBrowserCursorV1;
    diagnostics: readonly RenderReportDiagnostic[];
  }>;
}

/** The handled errors a client record keeps for its render report (`BrowserClientState.serverCaught`). */
export const SERVER_CAUGHT_MAX = 8;

/** Who an events stream was opened by, with auth enabled. */
export interface FeedViewer extends ProgramCaller {
  readonly sessionId: string | null;
  readonly expiresAt: number;
}

export const ANONYMOUS_FEED_VIEWER: FeedViewer = Object.freeze({
  ...ANONYMOUS_PROGRAM_CALLER,
  sessionId: null,
  expiresAt: Number.POSITIVE_INFINITY,
});

export interface Subscriber {
  readonly clientId: ProjectBrowserClientIdV1;
  readonly controller: ReadableStreamDefaultController<Uint8Array>;
  /** Ends the stream's program change subscription. */
  readonly release?: () => void;
  /** Absent with auth disabled. A role change or ended session replaces it in place, with no reconnect. */
  viewer?: FeedViewer;
}

export function cursorKey(cursor: ProjectBrowserCursorV1): string {
  return `${cursor.epoch}\n${cursor.seq}`;
}

/** Raise a client's successor floor; cursors of another epoch are not ordered and replace it. */
export function raiseFloor(client: BrowserClientState, cursor: ProjectBrowserCursorV1): void {
  const floor = client.floor;
  if (floor === undefined || floor.epoch !== cursor.epoch || cursor.seq > floor.seq)
    client.floor = cursor;
}

export function activityBoundary(boundary: UiBootstrapBoundaryV1): ProjectActivityUiBoundaryV1 {
  return Object.freeze({ declarationSlot: boundary.declarationSlot, siteId: boundary.siteId });
}

/**
 * A long response on a route a role holds. `signal` aborts when its caller's session ends or expires or
 * their role changes; `release` is the response ending by itself.
 */
export interface GatewayLiveView {
  readonly signal: AbortSignal;
  release(): void;
}

/** Who a request is. `fault` carries KST_ACCOUNT_STORE_UNAVAILABLE: a request the store could not answer for never runs. */
export type GatewayRequestIdentity =
  | { readonly kind: "anonymous" }
  | {
      readonly kind: "user";
      readonly userId: string;
      readonly name: string;
      readonly email: string;
      readonly sessionId: string;
      readonly expiresAt: number;
      readonly platformRole: PlatformRole | null;
      readonly roles: readonly string[];
    }
  | { readonly kind: "fault"; readonly response: Response };

/** A request's platform role, once {@link GatewayRequestIdentity} names a user. */
export type GatewayRequestRole =
  | { readonly kind: "role"; readonly role: PlatformRole | null }
  | Exclude<GatewayRequestIdentity, { readonly kind: "user" }>;

const USER_TAG_ENCODER = new TextEncoder();

/**
 * The opaque tag of a request's user, null signed out. An open page compares it with its document's
 * and refetches its queries when they differ. Equal users have equal tags across restarts.
 */
export const pageUserTag = (userId: string | null): string =>
  userId === null
    ? PROJECT_SIGNED_OUT_USER_TAG
    : hashCanonicalId("u:", USER_TAG_ENCODER.encode(userId));

/** KST_PAGE_USER_CHANGED: the browser's user is no longer the user this page was rendered for. */
export const PAGE_USER_CHANGED = Object.freeze({
  code: "KST_PAGE_USER_CHANGED",
  fault: "user",
  message: "This page was rendered for another user. Reload the document.",
  repair: Object.freeze({ id: "reload-current-release", params: Object.freeze({}) }),
});

/** The UI delivery routes bound to their mount's user. A page can still settle and retire. */
export const UI_DELIVERY_USER_BOUND_PATHS: ReadonlySet<string> = new Set([
  PROJECT_UI_DELIVERY_PATHS_V1.frames,
  PROJECT_UI_DELIVERY_PATHS_V1.recover,
  PROJECT_UI_DELIVERY_PATHS_V1.discardPromotion,
  PROJECT_UI_DELIVERY_PATHS_V1.navigate,
  PROJECT_UI_DELIVERY_PATHS_V1.receipt,
]);

/**
 * What a route module reads of the gateway. The getters read the projection of the served release
 * that only the gateway's `apply` writes, from the owner's update stream, live at each read; no
 * route assigns it. The collections are the gateway's own: routes read and update them.
 */
export interface GatewayCore {
  readonly options: ProjectBrowserGatewayOptions;
  /** The author request port: `options.authorRequests`, or one with no ports. */
  readonly author: AuthorRequestsV1;
  readonly phase: ProjectBrowserGateway["phase"];
  readonly active: ActiveRelease | null;
  /** `options.startsEmpty`, until the first promotion. */
  readonly startsEmpty: boolean;
  /** The served shell. */
  readonly shell: ProjectShellAssets;
  /** The current delivery hold, answered only while no release is active. */
  readonly held: Readonly<{ body: ProjectBrowserBootHoldV1 }> | undefined;
  readonly admissionRevision: number;
  /**
   * Resolves once the admission revision differs from `since` (true), or when `signal` aborts or
   * `timeoutMs` passes first (false).
   */
  awaitAdmissionChange(since: number, signal: AbortSignal, timeoutMs: number): Promise<boolean>;
  /**
   * `listener` hears every later authoring event of `kind`, in the port's order, until the returned
   * function runs. The gateway subscribes to the port once; listeners are its own.
   */
  listen<K extends GatewayEventKind>(
    kind: K,
    listener: (event: GatewayEvent<K>) => void,
  ): () => void;
  readonly applicationPreview: PreviewV1 | undefined;
  readonly applicationPreviewInterpreted: ApplicationPreviewInterpreted | undefined;
  /** Effective `delivery.ssr`. */
  readonly ssr: boolean;
  readonly reloadCookie: string;
  readonly clearReloadCookie: Readonly<{ "set-cookie": string }>;
  readonly mintClientId: () => ProjectBrowserClientIdV1;
  readonly mintAttemptId: () => BootstrapAttemptIdV1;
  readonly clients: Map<ProjectBrowserClientIdV1, BrowserClientState>;
  /** The open feeds; serving a document starts its client's clock (`noFeed`). */
  readonly subscribers: FeedSubscribers;
  /** Recent promoted releases by cursor; the only releases a reload target may select. */
  readonly recent: ReadonlyMap<string, ActiveRelease>;
  readonly lifetimes: ProjectBootstrapLifetimes;
  /** A failed transition follows its exact predecessor reload target into the new document. */
  readonly failedTransitionByTarget: Map<BootstrapAttemptIdV1, string>;
  readonly replacedShellAssets: ReadonlyMap<string, ProjectShellAssetBytesV1>;
  readonly replacedPanelModules: ReadonlyMap<string, Uint8Array>;
  /** With auth enabled, who last sent each conversation a prompt, steer, follow-up or send. */
  readonly turnSenders: Map<string, { readonly userId: string; readonly clientId: string }>;
  readonly issuedRecords: IssuedRecordRetentionV1;
  /** A route that needs an active release, while none is: the coded hold, else plain waiting. */
  notServing(): Response;
  /** A late-bound port; while unbound before the open bound its ports, read again once it has. */
  boundPort<T>(read: (() => T | undefined) | undefined): Promise<T | undefined>;
  readHelm(): ProjectHelmPort | undefined;
  /** A conversation request of `clientId` passed its gate and fetched `helm`. */
  helmReached(clientId: string, helm: ProjectHelmPort): void;
  /**
   * The Helm port for what a page sends outside Helm's gate (a render report, page events, a
   * carrier event): the one a conversation request of one of `clientIds` fetched, else undefined.
   * It fetches nothing, so a page that never passed Helm's gate reaches no Helm port.
   */
  helmReachedBy(...clientIds: readonly (string | undefined)[]): ProjectHelmPort | undefined;
  /** Every events answer to a known client names the current shell. */
  withShellIdentity(response: Response): Response;
  servedFactsOfRecord(record: ProjectPromotionRecord | undefined): {
    readonly publicEnvironment?: Readonly<Record<string, string>>;
    readonly serverSide?: string;
  };
  bootstrapFailed(
    lifetime: ProjectBootstrapLifetime,
    outcome: "failure-document" | "csr-fallback" | "refused-after-shell" | "incomplete",
    diagnostic: BootstrapDiagnosticV1,
    boundary: UiBootstrapBoundaryV1 | null,
  ): void;
  bootstrapRenderErrors(
    lifetime: ProjectBootstrapLifetime,
    fragments: readonly UiBootstrapFailedFragmentV1[],
    handledErrors: readonly UiBootstrapHandledErrorV1[],
  ): void;
  issued(
    clientId: ProjectBrowserClientIdV1,
    cursor: ProjectBrowserCursorV1,
    release: ProjectBrowserReleaseV1,
  ): void;
  /** End a host lease. */
  settleHost(
    record: ProjectPromotionRecord,
    attemptId: BootstrapAttemptIdV1,
    outcome: "transferred" | "released",
  ): void;
  /** Activity observation. A raw injected emit cannot affect the gateway. */
  observe(event: ProjectActivityEventV1): void;
  replayAfter(cursor: ProjectPromotionCursor): ProjectPromotionReplay;
  /** The posted attachment selection when it is built for exactly this promotion's accepted base. */
  attachmentsFor(record: ProjectPromotionRecord): ProjectBrowserAttachmentsV1 | undefined;
  /** A coordinator runs and has not checked every entry at this promotion's accepted base. */
  attachmentsPending(record: ProjectPromotionRecord): boolean;
  previewEligible(client: BrowserClientState | undefined): boolean;
  previewNotice(subscriber: Subscriber, kind: "preview-changed" | "preview-invalidated"): void;
  /** The active release and the recent promotions, each once. */
  retainedReleases(): readonly ActiveRelease[];
  retainedPublications(): readonly BoundProjectPublication[];
  /** The interpreted successor of `selected`'s manifest record against `have`, if it publishes one. */
  releaseSuccessor(
    selected: ActiveRelease,
    want: string,
    have: string | null,
  ): ReturnType<typeof issueInterpretedSuccessorV1> | undefined;
}

/**
 * One request past the shared checks in `handle` (Host, Origin, the route gate). The identity
 * reads run at most once; `mintAssertion` and `requestUserId` are set once `resolveIdentity` ran.
 */
export interface GatewayRequest {
  readonly request: Request;
  readonly url: URL;
  readonly pathname: string;
  readonly servedOrigin: string;
  readonly requestOrigin: string | null;
  /** Every host carrier calls it as it sends. */
  readonly mintAssertion: MintRequestAssertion | undefined;
  /** The claims `mintAssertion` signs: what a program request carries for authoring to sign. */
  readonly assertionClaims: UserAssertionClaims | undefined;
  /** Null is anonymous, and stays null with auth disabled. */
  readonly requestUserId: string | null;
  requestIdentity(auth: ProjectGatewayAuth): Promise<GatewayRequestIdentity>;
  resolveIdentity(auth: ProjectGatewayAuth): Promise<Response | undefined>;
  requestRole(auth: ProjectGatewayAuth): Promise<GatewayRequestRole>;
  /** Set once the gate admits a caller to a route a role holds. */
  readonly holdAdmittedView: ((tier?: ProgramTier) => GatewayLiveView) | undefined;
  /** The signed-in caller the gate admitted to a route a role holds. */
  readonly admittedUserId: string | undefined;
}

/** The page a request names by its client header; `client` is undefined for an unknown one. */
export interface GatewayPage {
  readonly clientId: ProjectBrowserClientIdV1 | null;
  readonly client: BrowserClientState | undefined;
}

/**
 * A route module's answer, or undefined when the request is none of its routes. Each module decides
 * that synchronously, so `handle` tries the next one in the same turn.
 */
export type GatewayRouted = Response | Promise<Response> | undefined;

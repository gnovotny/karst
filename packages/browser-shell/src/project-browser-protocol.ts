import {
  copyClientDiagnosticParams,
  ownAttachmentExecutionSelectionV1,
  type AttachmentExecutionSelectionV1,
  type ClientDiagnosticParams,
} from "@karst/atlas";
import { isCanonicalId } from "@karst/crypto";
import { ownPreviewReleaseFollowV1, type PreviewReleaseFollowV1 } from "./preview-focus";
import { BROWSER_SHELL_ASSET_KINDS, BROWSER_SHELL_ASSET_ROOT } from "@karst/os/browser-layout";
import { isPublicEnvironmentName, publicEnvironmentOf } from "@karst/nf-core/public-environment";
export type ProjectBrowserClientIdV1 = `pbc1_${string}`;
export type ProjectBrowserEventIdV1 = `pbe1.${string}.${number}`;

export interface ProjectBrowserCursorV1 {
  readonly epoch: string;
  readonly seq: number;
}

export interface ProjectBrowserPathsV1 {
  readonly events: "/__karst/project/events";
  readonly snapshot: "/__karst/project/snapshot";
  readonly clientState: "/__karst/project/client-state";
  readonly renderReport: "/__karst/project/render-report";
}

export interface ProjectBrowserBoundsV1 {
  readonly sseMaxEventBytes: number;
  readonly sseMaxFieldBytes: number;
  readonly immutableCacheEntries: number;
  readonly immutableCacheBytes: number;
  readonly immutableAssetBytes: number;
}

export interface ProjectBrowserAssetV1 {
  readonly path: string;
  readonly digest: `b3:${string}`;
  readonly bytes: number;
  readonly mediaType: "application/json" | "text/css";
}

/** One immutable publication selected by a durable project promotion. */
export interface ProjectBrowserReleaseV1 {
  readonly projectId: `npr2_b3:${string}`;
  readonly versionId: `b3:${string}`;
  readonly publicationRef: `pp1_b3:${string}`;
  readonly revision: ProjectBrowserAssetV1;
  readonly stylesheet: ProjectBrowserAssetV1;
  readonly styleIndex?: Omit<ProjectBrowserAssetV1, "mediaType">;
}

/**
 * The host's current Attachment Execution Selection for the release it rides with.
 * Present only while the project enables
 * `execution.attachmentHooks`; absent, the release and snapshot bytes are unchanged.
 */
export interface ProjectBrowserAttachmentsV1 {
  /** The host incarnation serving the page; a restart mints a new one. */
  readonly hostIncarnation: string;
  /** Built for the release's accepted base; the page installs it with that release. */
  readonly selection: AttachmentExecutionSelectionV1;
}

/**
 * The `PUBLIC_` environment of the host launch serving a release: only `PUBLIC_` names, string values. Present whenever the
 * gateway knows the launch's values, `{}` when it has none; absent means the values are unknown
 * (the record's host child is gone), never empty. It rides beside the release, like
 * `ProjectBrowserAttachmentsV1.hostIncarnation`, and is never part of the release's identity, a
 * revision or a publication. The page installs it before the release's first module import, or
 * reloads when a revision already ran with other values; a release with unknown values holds.
 */
export type ProjectBrowserPublicEnvironmentV1 = Readonly<Record<string, string>>;

export function ownProjectBrowserPublicEnvironmentV1(
  value: unknown,
  at: string,
): ProjectBrowserPublicEnvironmentV1 {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new TypeError(`${at} must be an object`);
  }
  for (const [name, entry] of Object.entries(value)) {
    if (!isPublicEnvironmentName(name)) throw new TypeError(`${at}.${name} is not a public name`);
    if (typeof entry !== "string") throw new TypeError(`${at}.${name} must be a string`);
  }
  return publicEnvironmentOf(value as Record<string, string>);
}

export interface ProjectBrowserReleaseEventV1 {
  readonly revision: 1;
  readonly kind: "release";
  readonly eventId: ProjectBrowserEventIdV1;
  readonly cursor: ProjectBrowserCursorV1;
  readonly release: ProjectBrowserReleaseV1;
  /** Explicit viewing switches replace the document and its application state. */
  readonly reload?: "document";
  readonly attachments?: ProjectBrowserAttachmentsV1;
  readonly publicEnvironment?: ProjectBrowserPublicEnvironmentV1;
  /**
   * Opaque: the host's value for the server side that serves the release (equal across two
   * releases only when the second one's server side answers as the first one's does). Absent:
   * unknown. The page compares it to skip a switch's reads of queries with no live binding.
   */
  readonly serverSide?: string;
  /** Releases only: the successor message the page would otherwise request. */
  readonly interpreted?: ProjectBrowserPushedSuccessorV1;
  /** Releases only: the text of `release.revision`, which the page would otherwise read. */
  readonly revisionManifest?: string;
  /**
   * Live releases only: the call whose save this release is and where its change shows; a page
   * that painted nothing of that call follows it there (`preview-follow.ts`).
   */
  readonly follow?: PreviewReleaseFollowV1;
}

/**
 * The interpreted successor message of one release, computed against the previously
 * published record `basis` and naming the release manifest's record `want`. A page that runs
 * `basis` installs from it; any other page ignores it and uses the request exchange
 * (`INTERPRETED_SUCCESSOR_PATH_V1`). `message` is the issuer's `nf-successor/6`
 * message as JSON.
 */
export interface ProjectBrowserPushedSuccessorV1 {
  readonly basis: `b3:${string}` | null;
  readonly want: `b3:${string}`;
  readonly message: object;
}

export function ownProjectBrowserPushedSuccessorV1(
  value: unknown,
): ProjectBrowserPushedSuccessorV1 {
  const record = exactRecord(
    value,
    ["basis", "want", "message"],
    "project browser release.interpreted",
  );
  if (
    (record.basis !== null && !isCanonicalId("b3:", record.basis)) ||
    !isCanonicalId("b3:", record.want) ||
    record.message === null ||
    typeof record.message !== "object" ||
    Array.isArray(record.message)
  ) {
    throw new TypeError("project browser release.interpreted is invalid");
  }
  return Object.freeze({
    basis: record.basis as `b3:${string}` | null,
    want: record.want as `b3:${string}`,
    message: record.message,
  });
}

export interface ProjectBrowserSnapshotV1 {
  readonly revision: 1;
  readonly kind: "snapshot";
  readonly cursor: ProjectBrowserCursorV1;
  readonly release: ProjectBrowserReleaseV1;
  readonly reload?: "document";
  readonly attachments?: ProjectBrowserAttachmentsV1;
  readonly publicEnvironment?: ProjectBrowserPublicEnvironmentV1;
  /** As {@link ProjectBrowserReleaseEventV1.serverSide}. */
  readonly serverSide?: string;
  /**
   * The host has not yet checked the attached programs at this release's base:
   * the page asks again with `attachments=settled`, which waits for it.
   */
  readonly attachmentsPending?: true;
}

/**
 * A selection succession that does not touch source (attach, update, detach, expiry, repair or
 * a late opening selection). Its SSE id repeats the stream's release position; the page never
 * adopts it as its resume cursor and refetches the snapshot when it cannot install it.
 */
export const PROJECT_ATTACHMENT_SELECTION_EVENT_V1 = "attachment-selection" as const;

/**
 * Bound on one delivered `ProjectBrowserAttachmentsV1` as JSON, below the SSE field bound so an
 * `attachment-selection` event always fits. The host refuses or suspends rather than exceed it;
 * a release event whose release plus selection would not fit carries the selection in a separate
 * `attachment-selection` event instead.
 */
export const PROJECT_ATTACHMENTS_MAX_BYTES = 32 * 1024;

export interface ProjectBrowserAttachmentSelectionEventV1 {
  readonly revision: 1;
  readonly kind: "attachment-selection";
  readonly attachments: ProjectBrowserAttachmentsV1;
}

/**
 * Shell identity: one digest over the shell asset manifest, which includes
 * the UI stylesheet, and the Helm panel modules (`entry`, `base`, `preloads`). A document
 * carries the identity it was served with in a `<meta>` named
 * {@link PROJECT_SHELL_IDENTITY_META_NAME}. Every events answer to a known client carries the
 * current identity in {@link PROJECT_SHELL_IDENTITY_HEADER}; a shell swap pushes a
 * {@link PROJECT_SHELL_EVENT_V1} event to every open stream. A document whose identity differs
 * reloads exactly.
 */
export const PROJECT_SHELL_IDENTITY_META_NAME = "host-project-shell";
export const PROJECT_SHELL_IDENTITY_HEADER = "x-karst-project-shell";
/** Its SSE id repeats the stream's release position (or `pbe1.shell.0` before any release); never a resume cursor. */
export const PROJECT_SHELL_EVENT_V1 = "shell" as const;

export interface ProjectShellEventV1 {
  readonly revision: 1;
  readonly kind: "shell";
  readonly identity: `b3:${string}`;
}

export function ownProjectShellEventV1(value: unknown): ProjectShellEventV1 {
  const record = exactRecord(value, ["revision", "kind", "identity"], "project shell event");
  if (record.revision !== 1 || record.kind !== "shell" || !isCanonicalId("b3:", record.identity)) {
    throw new TypeError("project shell event is invalid");
  }
  return Object.freeze({ revision: 1, kind: "shell", identity: record.identity as `b3:${string}` });
}

/**
 * A delivery hold on an open stream: its data is the {@link ProjectBrowserBootHoldV1} a reconnect
 * would read as the 503 answer. Sent when authoring stopped (KST_AUTHORING_STOPPED, KST_AUTHORING_STOPPED_NOT_RESTARTED); the stream stays open,
 * since only a restarted service lifts that hold. Its SSE id repeats the stream's release position
 * (or `pbe1.shell.0` before any release); never a resume cursor.
 */
export const PROJECT_HOLD_EVENT_V1 = "hold" as const;

/**
 * One browser document's report on the release at `cursor`. `held` is final: the document keeps
 * its running release and has no retry left. `reloading` is transient: the release did not apply
 * in place (`reason`) and this document is being replaced to install it; the replacement reports
 * `installed` with `reloadedFrom` naming this document's client id.
 */
export type ProjectBrowserClientStateRequestV1 = Readonly<{
  revision: 1;
  kind: "installed" | "held" | "reloading";
  cursor: ProjectBrowserCursorV1;
  projectId: ProjectBrowserReleaseV1["projectId"];
  versionId: ProjectBrowserReleaseV1["versionId"];
  /** `held` only: the release still running in this document, when one exists. */
  runningVersionId?: ProjectBrowserReleaseV1["versionId"];
  /** `reloading` only, required: why the release did not install in place (a lowercase token). */
  reason?: string;
  /** `reloading` only: a stop during an unsaved agent preview step caused the reload. */
  preview?: true;
  /** `installed` only: the client id of this tab's previous document, which reported `reloading`. */
  reloadedFrom?: ProjectBrowserClientIdV1;
  /**
   * `installed` only, with `visibility`: whole milliseconds from this document's code first
   * taking the cursor (its feed reader taking the event, a snapshot answer or an issued bootstrap)
   * to having applied it, the install's fetches included. The feed reader takes its next event only
   * once the page's thread runs and its previous event's install has settled, so that wait is not
   * in this time; a wait behind an install from another source is.
   * Page-written timing that is read leniently: a malformed value is dropped, never a refusal.
   */
  receivedToAppliedMs?: number;
  /** `installed` only: `document.visibilityState` when the release was applied. */
  visibility?: ProjectBrowserVisibilityV1;
  /**
   * `installed` only, beside `receivedToAppliedMs`: whole milliseconds of the longest long
   * animation frame (the browser's `long-animation-frame` entries, 50 ms and longer) that was
   * running when this document's code took the cursor or ended within the second before, among
   * the frames that had ended when the release applied; 0 when there was none. It is the time
   * the page's thread was busy up to that moment, which the receive stamp cannot show. Absent
   * where the browser reports no such entries. Read leniently, as above.
   */
  blockedBeforeReceivedMs?: number;
}>;

export type ProjectBrowserVisibilityV1 = "visible" | "hidden";

/** Upper bound of `receivedToAppliedMs` and `blockedBeforeReceivedMs`; a page omits a longer time. */
export const PROJECT_CLIENT_STATE_ELAPSED_MAX_MS = 86_400_000;

/** A whole, non-negative elapsed time within the bound, otherwise undefined. */
export function clientStateElapsedMs(value: unknown): number | undefined {
  return Number.isSafeInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= PROJECT_CLIENT_STATE_ELAPSED_MAX_MS
    ? (value as number)
    : undefined;
}

/**
 * `report: true`, on any kind: a conversation is subscribed to this client or to the client it
 * reloaded from, so the document sends a render report ({@link ProjectRenderReportV1}). The
 * document keeps the last answer's value.
 */
export type ProjectBrowserClientStateResponseV1 = (
  | Readonly<{
      revision: 1;
      kind: "installed-eligible";
      cursor: ProjectBrowserCursorV1;
      projectId: ProjectBrowserReleaseV1["projectId"];
      versionId: ProjectBrowserReleaseV1["versionId"];
    }>
  | Readonly<{
      revision: 1;
      kind: "client-held";
      cursor: ProjectBrowserCursorV1;
      projectId: ProjectBrowserReleaseV1["projectId"];
      versionId: ProjectBrowserReleaseV1["versionId"];
    }>
  | Readonly<{
      revision: 1;
      kind: "client-syncing";
      latestCursor: ProjectBrowserCursorV1;
    }>
) &
  Readonly<{ report?: true }>;

export interface ProjectShellAssetV1 {
  readonly contentId: `b3:${string}`;
  readonly path: string;
  readonly file: string;
  readonly bytes: number;
  readonly mediaType: "text/javascript" | "text/css" | "font/woff2";
}

/**
 * Revision 5 carries the frozen UI stylesheet (`uiStylesheet`: Helm, history, settings and chat
 * roots), a separate highlighter module fetched only when a code fence needs it, the projection
 * graph's G6 module fetched only when the graph first opens, the program runtime module loaded on
 * a page's first program mount, and the catalog theme's sans font (DM Sans, latin and latin-ext
 * variable woff2), which the shell stylesheet's `@font-face` rules name. The Helm panel module
 * registers the release partition's lazy table and re-exports its `karst/helm/panel` root
 * (`shellPanelLibraryV1`); it is not a shell asset. Older member sets are not retained.
 */
/** The frozen shell asset manifest's file name (`packages/browser-shell/build.mjs`). */
export const PROJECT_SHELL_ASSET_MANIFEST_FILE = "project-shell-assets.v5.json";

export interface ProjectShellAssetManifestV5 {
  readonly revision: 5;
  readonly javascript: ProjectShellAssetV1;
  readonly stylesheet: ProjectShellAssetV1;
  readonly uiStylesheet: ProjectShellAssetV1;
  readonly highlighterJavascript: ProjectShellAssetV1;
  readonly graphJavascript: ProjectShellAssetV1;
  readonly programRuntimeJavascript: ProjectShellAssetV1;
  readonly sansFontLatin: ProjectShellAssetV1;
  readonly sansFontLatinExt: ProjectShellAssetV1;
}

export const PROJECT_BROWSER_PATHS_V1: ProjectBrowserPathsV1 = Object.freeze({
  events: "/__karst/project/events",
  snapshot: "/__karst/project/snapshot",
  clientState: "/__karst/project/client-state",
  renderReport: "/__karst/project/render-report",
});

export const PROJECT_BROWSER_CLIENT_HEADER = "x-karst-project-client";
/** The document's tab id (`karst.tab-id.v1`), sent beside the client id when it opens its carrier. */
export const PROJECT_BROWSER_TAB_HEADER = "x-karst-project-tab";
export const PROJECT_BROWSER_PROJECT_HEADER = "x-karst-project-id";
export const PROJECT_BROWSER_VERSION_HEADER = "x-karst-project-version";
export const PROJECT_BROWSER_PUBLICATION_HEADER = "x-karst-project-publication";
export const PROJECT_BROWSER_REVISION_HEADER = "x-karst-project-revision";
export const PROJECT_BROWSER_STYLESHEET_HEADER = "x-karst-project-stylesheet";

/**
 * Interpreted successor exchange. Every answer that carries
 * interpreted code carries one `nf-successor/6` message as its `successor` member
 * (the release route answers with the message itself): the target record and only the units the
 * page's running record lacks.
 *
 * - Release: `POST INTERPRETED_SUCCESSOR_PATH_V1` with the five release headers of the release
 *   whose manifest names `want`, body `{revision: 1, have, want}`.
 * - Preview (`GET /__karst/preview`) and program `open`/`open-revision`/`update`/`stream`:
 *   the `INTERPRETED_HAVE_HEADER_V1` header names the record the page runs (`none` when it runs
 *   none). Every route that answers with interpreted code refuses a request without it; the
 *   other program routes carry no code and do not read it.
 */
export const INTERPRETED_SUCCESSOR_PATH_V1 = "/__karst/interpreted/successor";
export const INTERPRETED_HAVE_HEADER_V1 = "x-karst-interpreted-have";
export const INTERPRETED_SUCCESSOR_REQUEST_MAX_BYTES = 4096;

export interface InterpretedSuccessorRequestV1 {
  readonly revision: 1;
  /** The NF record the page runs; null when it runs none. */
  readonly have: `b3:${string}` | null;
  /** The NF record the release's manifest names. */
  readonly want: `b3:${string}`;
}

export function ownInterpretedSuccessorRequestV1(value: unknown): InterpretedSuccessorRequestV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("interpreted successor request must be an object");
  const row = value as Record<string, unknown>;
  if (
    Object.keys(row).length !== 3 ||
    row.revision !== 1 ||
    !Object.hasOwn(row, "have") ||
    (row.have !== null && !isCanonicalId("b3:", row.have)) ||
    !isCanonicalId("b3:", row.want)
  ) {
    throw new TypeError("interpreted successor request is invalid");
  }
  return Object.freeze({
    revision: 1,
    have: row.have as `b3:${string}` | null,
    want: row.want as `b3:${string}`,
  });
}

/**
 * The record a request names as running (`none`: null); undefined without the header, which a
 * route that answers with interpreted code refuses. Throws for any other value.
 */
export function ownInterpretedHaveHeaderV1(
  value: string | null,
): { readonly have: `b3:${string}` | null } | undefined {
  if (value === null) return undefined;
  if (value === "none") return Object.freeze({ have: null });
  if (!isCanonicalId("b3:", value)) throw new TypeError("interpreted have header is invalid");
  return Object.freeze({ have: value as `b3:${string}` });
}

const CLIENT_ID = /^pbc1_[0-9a-f]{32}$/;
const EPOCH = /^[A-Za-z0-9_-]{1,128}$/;
const EVENT_ID = /^pbe1\.([A-Za-z0-9_-]{1,128})\.(0|[1-9][0-9]*)$/;

function exactRecord(
  value: unknown,
  required: readonly string[],
  at: string,
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const record = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(record))
    if (!allowed.has(key)) throw new TypeError(`${at}.${key} is an extra key`);
  for (const key of required)
    if (!Object.hasOwn(record, key)) throw new TypeError(`${at}.${key} is required`);
  return record;
}

function positiveInteger(value: unknown, at: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0)
    throw new TypeError(`${at} must be a positive safe integer`);
  return value as number;
}

function ownRootPath(value: unknown, at: string): string {
  if (
    typeof value !== "string" ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("?") ||
    value.includes("#")
  ) {
    throw new TypeError(`${at} must be a root-relative path`);
  }
  return value;
}

export function ownProjectBrowserCursorV1(value: unknown): ProjectBrowserCursorV1 {
  const record = exactRecord(value, ["epoch", "seq"], "project browser cursor");
  if (typeof record.epoch !== "string" || !EPOCH.test(record.epoch))
    throw new TypeError("project browser cursor.epoch is invalid");
  if (!Number.isSafeInteger(record.seq) || (record.seq as number) < 0)
    throw new TypeError("project browser cursor.seq is invalid");
  return Object.freeze({ epoch: record.epoch, seq: record.seq as number });
}

export function ownProjectBrowserEventIdV1(
  value: unknown,
  cursor?: ProjectBrowserCursorV1,
): ProjectBrowserEventIdV1 {
  if (typeof value !== "string") throw new TypeError("project browser event id is invalid");
  const match = EVENT_ID.exec(value);
  if (match === null) throw new TypeError("project browser event id is invalid");
  const seq = Number(match[2]);
  if (!Number.isSafeInteger(seq) || String(seq) !== match[2])
    throw new TypeError("project browser event id is not canonical");
  if (cursor !== undefined && (match[1] !== cursor.epoch || seq !== cursor.seq)) {
    throw new TypeError("project browser event id does not match cursor");
  }
  return value as ProjectBrowserEventIdV1;
}

export function ownProjectBrowserPathsV1(value: unknown): ProjectBrowserPathsV1 {
  const record = exactRecord(
    value,
    ["events", "snapshot", "clientState", "renderReport"],
    "project browser bootstrap.paths",
  );
  for (const [key, expected] of Object.entries(PROJECT_BROWSER_PATHS_V1)) {
    if (record[key] !== expected)
      throw new TypeError(`project browser bootstrap.paths.${key} is invalid`);
  }
  return PROJECT_BROWSER_PATHS_V1;
}

export function ownProjectBrowserBoundsV1(value: unknown): ProjectBrowserBoundsV1 {
  const record = exactRecord(
    value,
    [
      "sseMaxEventBytes",
      "sseMaxFieldBytes",
      "immutableCacheEntries",
      "immutableCacheBytes",
      "immutableAssetBytes",
    ],
    "project browser bootstrap.bounds",
  );
  const result = Object.freeze({
    sseMaxEventBytes: positiveInteger(
      record.sseMaxEventBytes,
      "project browser bootstrap.bounds.sseMaxEventBytes",
    ),
    sseMaxFieldBytes: positiveInteger(
      record.sseMaxFieldBytes,
      "project browser bootstrap.bounds.sseMaxFieldBytes",
    ),
    immutableCacheEntries: positiveInteger(
      record.immutableCacheEntries,
      "project browser bootstrap.bounds.immutableCacheEntries",
    ),
    immutableCacheBytes: positiveInteger(
      record.immutableCacheBytes,
      "project browser bootstrap.bounds.immutableCacheBytes",
    ),
    immutableAssetBytes: positiveInteger(
      record.immutableAssetBytes,
      "project browser bootstrap.bounds.immutableAssetBytes",
    ),
  });
  if (result.sseMaxFieldBytes > result.sseMaxEventBytes)
    throw new TypeError("project browser SSE field bound exceeds event bound");
  if (result.immutableAssetBytes > result.immutableCacheBytes)
    throw new TypeError("project browser asset bound exceeds cache bound");
  return result;
}

/** Exact HTTP(S) origin, including the browser runtime's HTTPS preview origin. */
export function ownProjectBrowserOriginV1(value: unknown, at: string): string {
  let origin: URL;
  try {
    origin = new URL(String(value));
  } catch {
    throw new TypeError(`${at} is invalid`);
  }
  if (
    (origin.protocol !== "http:" && origin.protocol !== "https:") ||
    origin.username !== "" ||
    origin.password !== "" ||
    origin.pathname !== "/" ||
    origin.search !== "" ||
    origin.hash !== ""
  ) {
    throw new TypeError(`${at} must be an HTTP(S) origin`);
  }
  return origin.origin;
}

export function ownProjectBrowserClientIdV1(
  value: unknown,
  at = "project browser client id",
): ProjectBrowserClientIdV1 {
  if (typeof value !== "string" || !CLIENT_ID.test(value)) throw new TypeError(`${at} is invalid`);
  return value as ProjectBrowserClientIdV1;
}

function ownAsset(
  value: unknown,
  mediaType: ProjectBrowserAssetV1["mediaType"],
  at: string,
): ProjectBrowserAssetV1 {
  const record = exactRecord(value, ["path", "digest", "bytes", "mediaType"], at);
  if (
    typeof record.digest !== "string" ||
    !isCanonicalId("b3:", record.digest) ||
    record.mediaType !== mediaType
  )
    throw new TypeError(`${at} identity is invalid`);
  return Object.freeze({
    path: ownRootPath(record.path, `${at}.path`),
    digest: record.digest as `b3:${string}`,
    bytes:
      mediaType === "text/css" && record.bytes === 0
        ? 0
        : positiveInteger(record.bytes, `${at}.bytes`),
    mediaType,
  });
}

function ownStyleIndexAsset(value: unknown): Omit<ProjectBrowserAssetV1, "mediaType"> {
  const row = exactRecord(value, ["path", "digest", "bytes"], "project browser style index");
  if (!isCanonicalId("b3:", row.digest))
    throw new TypeError("project browser style index digest is invalid");
  return Object.freeze({
    path: ownRootPath(row.path, "project browser style index.path"),
    digest: row.digest as `b3:${string}`,
    bytes: positiveInteger(row.bytes, "project browser style index.bytes"),
  });
}

export function ownProjectBrowserReleaseV1(value: unknown): ProjectBrowserReleaseV1 {
  const record = exactRecord(
    value,
    ["projectId", "versionId", "publicationRef", "revision", "stylesheet"],
    "project browser release",
    ["styleIndex"],
  );
  if (
    !isCanonicalId("npr2_b3:", record.projectId) ||
    typeof record.versionId !== "string" ||
    !isCanonicalId("b3:", record.versionId) ||
    !isCanonicalId("pp1_b3:", record.publicationRef)
  ) {
    throw new TypeError("project browser release identity is invalid");
  }
  const revision = ownAsset(
    record.revision,
    "application/json",
    "project browser release.revision",
  );
  const stylesheet = ownAsset(record.stylesheet, "text/css", "project browser release.stylesheet");
  if (revision.path !== "/assets/client-revision.json") {
    throw new TypeError("project browser release.revision.path is invalid");
  }
  if (!stylesheet.path.startsWith("/__karst/stylesheet/")) {
    throw new TypeError("project browser release.stylesheet.path is invalid");
  }
  if (revision.path === stylesheet.path)
    throw new TypeError("project browser release asset paths must be distinct");
  return Object.freeze({
    projectId: record.projectId as ProjectBrowserReleaseV1["projectId"],
    versionId: record.versionId as ProjectBrowserReleaseV1["versionId"],
    publicationRef: record.publicationRef as ProjectBrowserReleaseV1["publicationRef"],
    revision,
    stylesheet,
    ...(record.styleIndex === undefined
      ? {}
      : { styleIndex: ownStyleIndexAsset(record.styleIndex) }),
  });
}

export function ownProjectBrowserAttachmentsV1(value: unknown): ProjectBrowserAttachmentsV1 {
  const record = exactRecord(
    value,
    ["hostIncarnation", "selection"],
    "project browser attachments",
  );
  if (
    typeof record.hostIncarnation !== "string" ||
    record.hostIncarnation.length === 0 ||
    record.hostIncarnation.length > 256
  ) {
    throw new TypeError("project browser attachments.hostIncarnation is invalid");
  }
  const selection = ownAttachmentExecutionSelectionV1(record.selection);
  if (selection.scope.hostIncarnation !== record.hostIncarnation) {
    throw new TypeError(
      "project browser attachments selection belongs to another host incarnation",
    );
  }
  return Object.freeze({ hostIncarnation: record.hostIncarnation, selection });
}

export function ownProjectBrowserAttachmentSelectionEventV1(
  value: unknown,
): ProjectBrowserAttachmentSelectionEventV1 {
  const record = exactRecord(
    value,
    ["revision", "kind", "attachments"],
    "project browser attachment selection event",
  );
  if (record.revision !== 1 || record.kind !== "attachment-selection") {
    throw new TypeError("project browser attachment selection event identity is invalid");
  }
  return Object.freeze({
    revision: 1,
    kind: "attachment-selection",
    attachments: ownProjectBrowserAttachmentsV1(record.attachments),
  });
}

/** An opaque server-side value: a non-empty string of at most 256 characters. */
export function ownProjectBrowserServerSideV1(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256)
    throw new TypeError(`${at} is invalid`);
  return value;
}

export function ownProjectBrowserReleaseEventV1(value: unknown): ProjectBrowserReleaseEventV1 {
  const record = exactRecord(
    value,
    ["revision", "kind", "eventId", "cursor", "release"],
    "project browser release event",
    [
      "reload",
      "attachments",
      "interpreted",
      "publicEnvironment",
      "serverSide",
      "revisionManifest",
      "follow",
    ],
  );
  if (record.reload !== undefined && record.reload !== "document")
    throw new TypeError("project browser release reload is invalid");
  if (record.revisionManifest !== undefined && typeof record.revisionManifest !== "string")
    throw new TypeError("project browser release revisionManifest is invalid");
  if (record.revision !== 1 || record.kind !== "release")
    throw new TypeError("project browser release event identity is invalid");
  const cursor = ownProjectBrowserCursorV1(record.cursor);
  return Object.freeze({
    revision: 1,
    kind: "release",
    eventId: ownProjectBrowserEventIdV1(record.eventId, cursor),
    cursor,
    release: ownProjectBrowserReleaseV1(record.release),
    ...(record.reload === undefined ? {} : { reload: "document" as const }),
    ...(record.attachments === undefined
      ? {}
      : { attachments: ownProjectBrowserAttachmentsV1(record.attachments) }),
    ...(record.interpreted === undefined
      ? {}
      : { interpreted: ownProjectBrowserPushedSuccessorV1(record.interpreted) }),
    ...(record.revisionManifest === undefined
      ? {}
      : { revisionManifest: record.revisionManifest as string }),
    ...(record.follow === undefined ? {} : { follow: ownPreviewReleaseFollowV1(record.follow) }),
    ...(record.publicEnvironment === undefined
      ? {}
      : {
          publicEnvironment: ownProjectBrowserPublicEnvironmentV1(
            record.publicEnvironment,
            "project browser release.publicEnvironment",
          ),
        }),
    ...(record.serverSide === undefined
      ? {}
      : {
          serverSide: ownProjectBrowserServerSideV1(
            record.serverSide,
            "project browser release.serverSide",
          ),
        }),
  });
}

export function ownProjectBrowserSnapshotV1(value: unknown): ProjectBrowserSnapshotV1 {
  const record = exactRecord(
    value,
    ["revision", "kind", "cursor", "release"],
    "project browser snapshot",
    ["reload", "attachments", "attachmentsPending", "publicEnvironment", "serverSide"],
  );
  if (record.reload !== undefined && record.reload !== "document")
    throw new TypeError("project browser snapshot reload is invalid");
  if (record.attachmentsPending !== undefined && record.attachmentsPending !== true) {
    throw new TypeError("project browser snapshot attachmentsPending is invalid");
  }
  if (record.revision !== 1 || record.kind !== "snapshot")
    throw new TypeError("project browser snapshot identity is invalid");
  return Object.freeze({
    revision: 1,
    kind: "snapshot",
    cursor: ownProjectBrowserCursorV1(record.cursor),
    release: ownProjectBrowserReleaseV1(record.release),
    ...(record.reload === undefined ? {} : { reload: "document" as const }),
    ...(record.attachments === undefined
      ? {}
      : { attachments: ownProjectBrowserAttachmentsV1(record.attachments) }),
    ...(record.attachmentsPending === true ? { attachmentsPending: true as const } : {}),
    ...(record.publicEnvironment === undefined
      ? {}
      : {
          publicEnvironment: ownProjectBrowserPublicEnvironmentV1(
            record.publicEnvironment,
            "project browser snapshot.publicEnvironment",
          ),
        }),
    ...(record.serverSide === undefined
      ? {}
      : {
          serverSide: ownProjectBrowserServerSideV1(
            record.serverSide,
            "project browser snapshot.serverSide",
          ),
        }),
  });
}

const CLIENT_STATE_REASON = /^[a-z][a-z0-9-]{0,63}$/;

export function ownProjectBrowserClientStateRequestV1(
  value: unknown,
): ProjectBrowserClientStateRequestV1 {
  const kind = (value as { kind?: unknown } | null)?.kind;
  const at = "project browser client state request";
  const record = exactRecord(
    value,
    [
      "revision",
      "kind",
      "cursor",
      "projectId",
      "versionId",
      ...(kind === "reloading" ? ["reason"] : []),
    ],
    at,
    kind === "held"
      ? ["runningVersionId"]
      : kind === "installed"
        ? ["reloadedFrom", "receivedToAppliedMs", "visibility", "blockedBeforeReceivedMs"]
        : ["preview"],
  );
  if (
    record.revision !== 1 ||
    (kind !== "installed" && kind !== "held" && kind !== "reloading") ||
    !isCanonicalId("npr2_b3:", record.projectId) ||
    typeof record.versionId !== "string" ||
    !isCanonicalId("b3:", record.versionId)
  ) {
    throw new TypeError(`${at} identity is invalid`);
  }
  if (
    record.runningVersionId !== undefined &&
    (typeof record.runningVersionId !== "string" || !isCanonicalId("b3:", record.runningVersionId))
  ) {
    throw new TypeError(`${at}.runningVersionId is invalid`);
  }
  if (
    record.reason !== undefined &&
    (typeof record.reason !== "string" || !CLIENT_STATE_REASON.test(record.reason))
  ) {
    throw new TypeError(`${at}.reason is invalid`);
  }
  if (record.preview !== undefined && record.preview !== true)
    throw new TypeError(`${at}.preview is invalid`);
  // Page timing is evidence only: a malformed value is dropped, so it never refuses an install.
  const receivedToAppliedMs = clientStateElapsedMs(record.receivedToAppliedMs);
  const visibility =
    record.visibility === "visible" || record.visibility === "hidden"
      ? record.visibility
      : undefined;
  const blockedBeforeReceivedMs = clientStateElapsedMs(record.blockedBeforeReceivedMs);
  return Object.freeze({
    revision: 1,
    kind,
    cursor: ownProjectBrowserCursorV1(record.cursor),
    projectId: record.projectId as ProjectBrowserReleaseV1["projectId"],
    versionId: record.versionId as ProjectBrowserReleaseV1["versionId"],
    ...(record.runningVersionId === undefined
      ? {}
      : { runningVersionId: record.runningVersionId as ProjectBrowserReleaseV1["versionId"] }),
    ...(record.reason === undefined ? {} : { reason: record.reason as string }),
    ...(record.preview === true ? { preview: true as const } : {}),
    ...(record.reloadedFrom === undefined
      ? {}
      : { reloadedFrom: ownProjectBrowserClientIdV1(record.reloadedFrom, `${at}.reloadedFrom`) }),
    ...(receivedToAppliedMs === undefined ? {} : { receivedToAppliedMs }),
    ...(visibility === undefined ? {} : { visibility }),
    ...(blockedBeforeReceivedMs === undefined ? {} : { blockedBeforeReceivedMs }),
  });
}

export function ownProjectBrowserClientStateResponseV1(
  value: unknown,
): ProjectBrowserClientStateResponseV1 {
  const kind = (value as { kind?: unknown } | null)?.kind;
  const fields =
    kind === "client-syncing"
      ? ["revision", "kind", "latestCursor"]
      : ["revision", "kind", "cursor", "projectId", "versionId"];
  const record = exactRecord(value, fields, "project browser client state response", ["report"]);
  if (record.revision !== 1)
    throw new TypeError("project browser client state response.revision is invalid");
  if (record.report !== undefined && record.report !== true)
    throw new TypeError("project browser client state response.report is invalid");
  const report = record.report === true ? { report: true as const } : {};
  if (kind === "client-syncing")
    return Object.freeze({
      revision: 1,
      kind,
      latestCursor: ownProjectBrowserCursorV1(record.latestCursor),
      ...report,
    });
  if (kind !== "installed-eligible" && kind !== "client-held")
    throw new TypeError("project browser client state response.kind is invalid");
  if (
    !isCanonicalId("npr2_b3:", record.projectId) ||
    typeof record.versionId !== "string" ||
    !isCanonicalId("b3:", record.versionId)
  ) {
    throw new TypeError("project browser client state response identity is invalid");
  }
  return Object.freeze({
    revision: 1,
    kind,
    cursor: ownProjectBrowserCursorV1(record.cursor),
    projectId: record.projectId as ProjectBrowserReleaseV1["projectId"],
    versionId: record.versionId as ProjectBrowserReleaseV1["versionId"],
    ...report,
  });
}

function ownShellAsset(
  value: unknown,
  mediaType: ProjectShellAssetV1["mediaType"],
  at: string,
): ProjectShellAssetV1 {
  const record = exactRecord(value, ["contentId", "path", "file", "bytes", "mediaType"], at);
  const { kind, extension } = BROWSER_SHELL_ASSET_KINDS[mediaType];
  if (
    typeof record.contentId !== "string" ||
    !isCanonicalId("b3:", record.contentId) ||
    record.mediaType !== mediaType ||
    record.path !== `${BROWSER_SHELL_ASSET_ROOT}${kind}/${record.contentId}` ||
    record.file !== `project.${record.contentId.slice(3)}.${extension}`
  )
    throw new TypeError(`${at} identity is invalid`);
  return Object.freeze({
    contentId: record.contentId as `b3:${string}`,
    path: record.path,
    file: record.file,
    bytes: positiveInteger(record.bytes, `${at}.bytes`),
    mediaType,
  });
}

export function ownProjectShellAssetManifestV5(value: unknown): ProjectShellAssetManifestV5 {
  const at = "project shell asset manifest";
  const record = exactRecord(
    value,
    [
      "revision",
      "javascript",
      "stylesheet",
      "uiStylesheet",
      "highlighterJavascript",
      "graphJavascript",
      "programRuntimeJavascript",
      "sansFontLatin",
      "sansFontLatinExt",
    ],
    at,
  );
  if (record.revision !== 5) throw new TypeError(`${at}.revision is invalid`);
  const manifest: ProjectShellAssetManifestV5 = Object.freeze({
    revision: 5,
    javascript: ownShellAsset(record.javascript, "text/javascript", `${at}.javascript`),
    stylesheet: ownShellAsset(record.stylesheet, "text/css", `${at}.stylesheet`),
    uiStylesheet: ownShellAsset(record.uiStylesheet, "text/css", `${at}.uiStylesheet`),
    highlighterJavascript: ownShellAsset(
      record.highlighterJavascript,
      "text/javascript",
      `${at}.highlighterJavascript`,
    ),
    graphJavascript: ownShellAsset(
      record.graphJavascript,
      "text/javascript",
      `${at}.graphJavascript`,
    ),
    programRuntimeJavascript: ownShellAsset(
      record.programRuntimeJavascript,
      "text/javascript",
      `${at}.programRuntimeJavascript`,
    ),
    sansFontLatin: ownShellAsset(record.sansFontLatin, "font/woff2", `${at}.sansFontLatin`),
    sansFontLatinExt: ownShellAsset(
      record.sansFontLatinExt,
      "font/woff2",
      `${at}.sansFontLatinExt`,
    ),
  });
  // Paths are content-addressed per media kind; two members with equal bytes would share one path.
  const paths = [
    manifest.javascript,
    manifest.stylesheet,
    manifest.uiStylesheet,
    manifest.highlighterJavascript,
    manifest.graphJavascript,
    manifest.programRuntimeJavascript,
    manifest.sansFontLatin,
    manifest.sansFontLatinExt,
  ].map((asset) => asset.path);
  if (new Set(paths).size !== paths.length)
    throw new TypeError(`${at} members must have distinct paths`);
  return manifest;
}

export function sameProjectBrowserCursor(
  left: ProjectBrowserCursorV1,
  right: ProjectBrowserCursorV1,
): boolean {
  return left.epoch === right.epoch && left.seq === right.seq;
}

export function compareProjectBrowserCursor(
  left: ProjectBrowserCursorV1,
  right: ProjectBrowserCursorV1,
): number | null {
  return left.epoch === right.epoch ? left.seq - right.seq : null;
}

export const PROJECT_BROWSER_DIAGNOSTIC_PATH = "/__karst/project/diagnostics";
export const PROJECT_BROWSER_DIAGNOSTIC_MAX_BYTES = 32 * 1024;

/** The longest `page` a browser sends: its document's pathname, cut. */
export const PROJECT_BROWSER_DIAGNOSTIC_PAGE_MAX = 200;

export interface ProjectBrowserDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly params: ClientDiagnosticParams;
  readonly repair?: Readonly<{ id: string }>;
  /**
   * The reporting document's `location.pathname`, cut at {@link PROJECT_BROWSER_DIAGNOSTIC_PAGE_MAX}.
   * Any caller can write it, so the gateway cuts a query or fragment and bounds it again.
   */
  readonly page?: string;
  /** The page reported it of an unsaved agent preview step, not of its release. */
  readonly preview?: true;
}

export function ownProjectBrowserDiagnosticV1(value: unknown): ProjectBrowserDiagnosticV1 {
  const record = exactRecord(
    value,
    ["code", "fault", "message", "params"],
    "project browser diagnostic",
    ["repair", "page", "preview"],
  );
  const hasRepair = Object.hasOwn(record, "repair");
  const hasPage = Object.hasOwn(record, "page");
  const hasPreview = Object.hasOwn(record, "preview");
  const params = copyClientDiagnosticParams(record.params);
  if (
    typeof record.code !== "string" ||
    !/^KST_[A-Z0-9_]+$/.test(record.code) ||
    (record.fault !== "user" && record.fault !== "system") ||
    typeof record.message !== "string" ||
    record.message.length === 0 ||
    params === undefined ||
    Object.values(params).some((value) => Array.isArray(value) && value.length > 64) ||
    (hasPage && typeof record.page !== "string") ||
    (hasPreview && record.preview !== true)
  ) {
    throw new TypeError("project browser diagnostic is invalid");
  }
  let repair: Readonly<{ id: string }> | undefined;
  if (hasRepair) {
    const owned = exactRecord(record.repair, ["id"], "project browser diagnostic.repair");
    if (
      typeof owned.id !== "string" ||
      owned.id.length === 0 ||
      record.code === "KST_SIGNAL_STATE_REINITIALIZED"
    ) {
      throw new TypeError("project browser diagnostic repair is invalid");
    }
    repair = Object.freeze({ id: owned.id });
  }
  const result = Object.freeze({
    code: record.code,
    fault: record.fault,
    message: record.message,
    params,
    ...(repair === undefined ? {} : { repair }),
    ...(hasPage ? { page: record.page as string } : {}),
    ...(hasPreview ? { preview: true as const } : {}),
  });
  if (
    new TextEncoder().encode(JSON.stringify(result)).byteLength >
    PROJECT_BROWSER_DIAGNOSTIC_MAX_BYTES
  ) {
    throw new RangeError("project browser diagnostic exceeds byte bound");
  }
  return result;
}

/** The longest render report body, as UTF-8 JSON. */
export const PROJECT_RENDER_REPORT_MAX_BYTES = 4 * 1024;
export const PROJECT_RENDER_REPORT_MODULES_MAX = 64;
export const PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX = 8;
/** A reported diagnostic's free text (`message`, `causeMessage`, `detail`) is cut at this length. */
const REPORT_TEXT_MAX = 240;
const UTF8 = new TextEncoder();

/**
 * One document's render report on the release at `cursor`
 * (`PROJECT_BROWSER_PATHS_V1.renderReport`): what it showed and what failed. A document sends at
 * most one per cursor, and only while its last client-state answer carried `report: true`.
 * `held` says the release did not install; `installed` is sent once the page's server calls
 * answered, or after a bound with `loading` still above zero. Any caller can post one: the
 * gateway decodes it exactly and cleans every quoted string.
 */
export interface ProjectRenderReportV1 {
  readonly cursor: ProjectBrowserCursorV1;
  readonly state: "installed" | "held";
  /** `installed` only: the client id of the tab's previous document, which reported `reloading`. */
  readonly reloadedFrom?: ProjectBrowserClientIdV1;
  /** The document's `location.pathname`, cut at {@link PROJECT_BROWSER_DIAGNOSTIC_PAGE_MAX}. */
  readonly page?: string;
  /**
   * The distinct module paths of the page's mounted project component instances (program mounts
   * left out). Cut to fit: a path left out reads as not shown. Absent when the page tracks nothing.
   */
  readonly modules?: readonly string[];
  /** The page's server calls (reads and actions) still in flight. */
  readonly loading: number;
  /** The diagnostics the document posted since this install began, oldest first. */
  readonly diagnostics: readonly ProjectBrowserDiagnosticV1[];
}

export function ownProjectRenderReportV1(value: unknown): ProjectRenderReportV1 {
  const at = "project render report";
  const state = (value as { state?: unknown } | null)?.state;
  const record = exactRecord(value, ["cursor", "state", "loading", "diagnostics"], at, [
    "page",
    "modules",
    ...(state === "installed" ? ["reloadedFrom"] : []),
  ]);
  if (state !== "installed" && state !== "held") throw new TypeError(`${at}.state is invalid`);
  if (!Number.isSafeInteger(record.loading) || (record.loading as number) < 0)
    throw new TypeError(`${at}.loading is invalid`);
  if (
    record.page !== undefined &&
    (typeof record.page !== "string" || record.page.length > PROJECT_BROWSER_DIAGNOSTIC_PAGE_MAX)
  )
    throw new TypeError(`${at}.page is invalid`);
  const modules = record.modules;
  if (
    modules !== undefined &&
    (!Array.isArray(modules) ||
      modules.length > PROJECT_RENDER_REPORT_MODULES_MAX ||
      !modules.every((path) => typeof path === "string") ||
      new Set(modules).size !== modules.length)
  )
    throw new TypeError(`${at}.modules is invalid`);
  if (
    !Array.isArray(record.diagnostics) ||
    record.diagnostics.length > PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX
  )
    throw new TypeError(`${at}.diagnostics is invalid`);
  const result: ProjectRenderReportV1 = Object.freeze({
    cursor: ownProjectBrowserCursorV1(record.cursor),
    state,
    ...(record.reloadedFrom === undefined
      ? {}
      : { reloadedFrom: ownProjectBrowserClientIdV1(record.reloadedFrom, `${at}.reloadedFrom`) }),
    ...(record.page === undefined ? {} : { page: record.page as string }),
    ...(modules === undefined ? {} : { modules: Object.freeze([...(modules as string[])]) }),
    loading: record.loading as number,
    diagnostics: Object.freeze(record.diagnostics.map(ownProjectBrowserDiagnosticV1)),
  });
  if (UTF8.encode(JSON.stringify(result)).byteLength > PROJECT_RENDER_REPORT_MAX_BYTES)
    throw new RangeError(`${at} exceeds its byte bound`);
  return result;
}

/** The params the gateway counts and describes a page failure by (`pageFailureOf`). */
const JUDGED_PARAMS = new Set([
  "slot",
  "declaration",
  "causeCode",
  "causeMessage",
  "detail",
  "kind",
  "fault",
]);

/** `text` cut at {@link REPORT_TEXT_MAX} UTF-16 units, never inside a surrogate pair. */
function reportText(text: string): string {
  if (text.length <= REPORT_TEXT_MAX) return text;
  const last = text.charCodeAt(REPORT_TEXT_MAX - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? REPORT_TEXT_MAX - 1 : REPORT_TEXT_MAX);
}

/**
 * The JSON body of a render report, within its bounds. It keeps the newest
 * {@link PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX} diagnostics without their own `page` (the report
 * names one) and with only their free text cut: `slot`, `declaration`, `causeCode`, the repair id
 * and every other param stay whole, since the gateway counts a failure by them. Room goes to the
 * diagnostics first: while they do not fit, the oldest is dropped, down to one. Then it keeps as
 * many modules as still fit, in order: a module left out reads as not shown. A last diagnostic that
 * does not fit alone keeps only the params in {@link JUDGED_PARAMS}; only then does it throw (an
 * over-long identifier).
 */
export function encodeProjectRenderReportV1(input: ProjectRenderReportV1): string {
  const fields = {
    cursor: { epoch: input.cursor.epoch, seq: input.cursor.seq },
    state: input.state,
    ...(input.reloadedFrom === undefined ? {} : { reloadedFrom: input.reloadedFrom }),
    ...(input.page === undefined
      ? {}
      : { page: input.page.slice(0, PROJECT_BROWSER_DIAGNOSTIC_PAGE_MAX) }),
    loading: input.loading,
    diagnostics: input.diagnostics
      .slice(-PROJECT_RENDER_REPORT_DIAGNOSTICS_MAX)
      .map(({ page: _page, params, message, ...rest }): ProjectBrowserDiagnosticV1 => ({
        ...rest,
        message: reportText(message),
        params: {
          ...params,
          ...(typeof params.causeMessage === "string"
            ? { causeMessage: reportText(params.causeMessage) }
            : {}),
          ...(typeof params.detail === "string" ? { detail: reportText(params.detail) } : {}),
        },
      })),
  };
  let head = fields;
  let bytes = 0;
  let judgedOnly = false;
  for (;;) {
    bytes =
      UTF8.encode(JSON.stringify(head)).byteLength +
      (input.modules === undefined ? 0 : ',"modules":[]'.length);
    if (bytes <= PROJECT_RENDER_REPORT_MAX_BYTES) break;
    if (head.diagnostics.length > 1) {
      head = { ...fields, diagnostics: head.diagnostics.slice(1) };
    } else if (!judgedOnly && head.diagnostics.length === 1) {
      // The last one alone does not fit: keep only the params the gateway judges a failure by.
      judgedOnly = true;
      const [last] = head.diagnostics as [ProjectBrowserDiagnosticV1];
      const params = Object.fromEntries(
        Object.entries(last.params).filter(([key]) => JUDGED_PARAMS.has(key)),
      );
      head = { ...fields, diagnostics: [{ ...last, params }] };
    } else throw new RangeError("project render report diagnostic exceeds its byte bound");
  }
  const kept: string[] = [];
  for (const path of input.modules ?? []) {
    const cost = UTF8.encode(JSON.stringify(path)).byteLength + (kept.length === 0 ? 0 : 1);
    if (
      kept.length === PROJECT_RENDER_REPORT_MODULES_MAX ||
      bytes + cost > PROJECT_RENDER_REPORT_MAX_BYTES
    )
      break;
    bytes += cost;
    kept.push(path);
  }
  return JSON.stringify(
    ownProjectRenderReportV1(input.modules === undefined ? head : { ...head, modules: kept }),
  );
}

/**
 * A document's page events (`ProjectPageEventsV1`): what happened in it that no coded diagnostic
 * reports. Not a member of the bootstrap's `paths`: like the diagnostic path, a constant.
 */
export const PROJECT_BROWSER_PAGE_EVENTS_PATH = "/__karst/project/page-events";
/** The longest page-events body, as UTF-8 JSON: 20 entries of the longest text fit. */
export const PROJECT_PAGE_EVENTS_MAX_BYTES = 64 * 1024;
export const PROJECT_PAGE_EVENTS_ENTRIES_MAX = 20;
/** An entry's `text` is cut at this length. */
export const PROJECT_PAGE_EVENT_TEXT_MAX = 500;
/** An entry's `address`: a path with its query and hash, as a page context snapshot bounds its route. */
export const PROJECT_PAGE_EVENT_ADDRESS_MAX = 2048;
const PAGE_EVENTS_DROPPED_MAX = 1_000_000;

/**
 * One page event. `error` and `rejection`: an uncaught error or unhandled rejection that no coded
 * diagnostic of the document reports, as `Name: message`. `console`: one `console.error` or
 * `console.warn` call, its arguments joined. `route`: the document's address changed to `address`
 * (path, query and hash). `document`: the document's first event, with the address it is on.
 * `preview: true`: recorded while an unsaved agent preview step was applying or shown.
 */
export type ProjectPageEventV1 =
  | { readonly kind: "error" | "rejection"; readonly text: string; readonly preview?: true }
  | {
      readonly kind: "console";
      readonly level: "error" | "warn";
      readonly text: string;
      readonly preview?: true;
    }
  | { readonly kind: "route" | "document"; readonly address: string };

/**
 * One post of a document's page events ({@link PROJECT_BROWSER_PAGE_EVENTS_PATH}), oldest first. A
 * document posts them as they happen, and only while its chat is subscribed to a conversation.
 * `dropped` counts the events the document left out before these (its cap on a noisy page); a
 * post with no entry carries only that count. Any caller can post one: the gateway decodes it
 * exactly and cleans every string.
 */
export interface ProjectPageEventsV1 {
  readonly revision: 1;
  readonly entries: readonly ProjectPageEventV1[];
  readonly dropped?: number;
}

function ownProjectPageEventV1(value: unknown, at: string): ProjectPageEventV1 {
  const kind = (value as { kind?: unknown } | null)?.kind;
  const bounded = (text: unknown, max: number, field: string): string => {
    if (typeof text !== "string" || text.length === 0 || text.length > max)
      throw new TypeError(`${at}.${field} is invalid`);
    return text;
  };
  const preview = (record: Record<string, unknown>): { preview?: true } => {
    if (record.preview === undefined) return {};
    if (record.preview !== true) throw new TypeError(`${at}.preview is invalid`);
    return { preview: true };
  };
  if (kind === "error" || kind === "rejection") {
    const record = exactRecord(value, ["kind", "text"], at, ["preview"]);
    return Object.freeze({
      kind,
      text: bounded(record.text, PROJECT_PAGE_EVENT_TEXT_MAX, "text"),
      ...preview(record),
    });
  }
  if (kind === "console") {
    const record = exactRecord(value, ["kind", "level", "text"], at, ["preview"]);
    if (record.level !== "error" && record.level !== "warn")
      throw new TypeError(`${at}.level is invalid`);
    return Object.freeze({
      kind,
      level: record.level,
      text: bounded(record.text, PROJECT_PAGE_EVENT_TEXT_MAX, "text"),
      ...preview(record),
    });
  }
  if (kind === "route" || kind === "document") {
    const record = exactRecord(value, ["kind", "address"], at);
    return Object.freeze({
      kind,
      address: bounded(record.address, PROJECT_PAGE_EVENT_ADDRESS_MAX, "address"),
    });
  }
  throw new TypeError(`${at}.kind is invalid`);
}

export function ownProjectPageEventsV1(value: unknown): ProjectPageEventsV1 {
  const at = "project page events";
  const record = exactRecord(value, ["revision", "entries"], at, ["dropped"]);
  if (record.revision !== 1) throw new TypeError(`${at}.revision is invalid`);
  if (
    !Array.isArray(record.entries) ||
    (record.entries.length === 0 && record.dropped === undefined) ||
    record.entries.length > PROJECT_PAGE_EVENTS_ENTRIES_MAX
  )
    throw new TypeError(`${at}.entries is invalid`);
  if (
    record.dropped !== undefined &&
    (!Number.isSafeInteger(record.dropped) ||
      (record.dropped as number) < 1 ||
      (record.dropped as number) > PAGE_EVENTS_DROPPED_MAX)
  )
    throw new TypeError(`${at}.dropped is invalid`);
  const result: ProjectPageEventsV1 = Object.freeze({
    revision: 1,
    entries: Object.freeze(
      record.entries.map((entry, n) => ownProjectPageEventV1(entry, `${at}.entries[${String(n)}]`)),
    ),
    ...(record.dropped === undefined ? {} : { dropped: record.dropped as number }),
  });
  if (UTF8.encode(JSON.stringify(result)).byteLength > PROJECT_PAGE_EVENTS_MAX_BYTES)
    throw new RangeError(`${at} exceeds its byte bound`);
  return result;
}

/** `text` cut at `max` UTF-16 units, never inside a surrogate pair. */
function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * The JSON body of one page-events post: at most {@link PROJECT_PAGE_EVENTS_ENTRIES_MAX} entries,
 * each text cut at {@link PROJECT_PAGE_EVENT_TEXT_MAX} and each address at
 * {@link PROJECT_PAGE_EVENT_ADDRESS_MAX}; an entry left empty is not sent. `dropped` is capped.
 * Undefined when no entry is left and nothing was left out.
 */
export function encodeProjectPageEventsV1(
  entries: readonly ProjectPageEventV1[],
  dropped = 0,
): string | undefined {
  const kept = entries
    .slice(0, PROJECT_PAGE_EVENTS_ENTRIES_MAX)
    .flatMap((entry): ProjectPageEventV1[] => {
      if ("address" in entry) {
        const address = cutText(entry.address, PROJECT_PAGE_EVENT_ADDRESS_MAX);
        return address.length === 0 ? [] : [{ kind: entry.kind, address }];
      }
      const text = cutText(entry.text, PROJECT_PAGE_EVENT_TEXT_MAX);
      if (text.length === 0) return [];
      const preview = entry.preview === true ? { preview: true as const } : {};
      return [
        entry.kind === "console"
          ? { kind: entry.kind, level: entry.level, text, ...preview }
          : { kind: entry.kind, text, ...preview },
      ];
    });
  if (kept.length === 0 && dropped === 0) return undefined;
  return JSON.stringify(
    ownProjectPageEventsV1({
      revision: 1,
      entries: kept,
      ...(dropped > 0 ? { dropped: Math.min(dropped, PAGE_EVENTS_DROPPED_MAX) } : {}),
    }),
  );
}

/**
 * The page's attachment status: the latest snapshot of its
 * activation controller, posted by the page whenever it changes. The host keeps the latest one per
 * live client and aggregates it per program for `read_programs`.
 */
export const PROJECT_BROWSER_ATTACHMENT_STATUS_PATH = "/__karst/project/attachment-status";
export const PROJECT_BROWSER_ATTACHMENT_STATUS_MAX_BYTES = 32 * 1024;
const ATTACHMENT_STATUS_PROGRAMS = 64;
const ATTACHMENT_STATUS_FAILURES = 16;
const ATTACHMENT_STATUS_TEXT = /^[A-Za-z0-9_.:-]{1,160}$/;

/**
 * What a failure row may carry. The text reaches the product agent through `read_programs`, and a
 * user's page posts it, so `code`, `phase` and `cause` are closed: whatever a program throws or
 * names never leaves the page. `code` is the three diagnostics the activation raises per owner
 * (KST_ATTACHED_PROGRAM_OWNER_FAILED an environment failed, KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS the base renders an owner's host twice at its position,
 * KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE an operation cannot activate). `phase` is the environment phase of the first two,
 * or `page` for KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE. `cause` is a KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE reason, `unknown`,
 * `none` (KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS, which has no cause), a standard error name, or a diagnostic code (a `KST_` name,
 * the interpreter's own origin code). `owners` counts the owners a cause disposed, or for a KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE interpreted elements
 * raise per element (`no-dispatcher`, `skeleton-mismatch`), the live elements refusing. The
 * interpreted continuity reports (KST_ATTACHED_PROGRAM_CONTINUITY_LOST) are events, never rows.
 */
export const PROJECT_BROWSER_ATTACHMENT_FAILURE_CODES = [
  "KST_ATTACHED_PROGRAM_OWNER_FAILED",
  "KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS",
  "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
] as const;
export const PROJECT_BROWSER_ATTACHMENT_FAILURE_PHASES = [
  "statements",
  "effect",
  "render",
  "placement",
  "handler",
  "cleanup",
  "refresh",
  "page",
] as const;
export const PROJECT_BROWSER_ATTACHMENT_FAILURE_CAUSES = [
  "no-support-table",
  "unknown-anchor",
  "unsupported",
  "multi-host",
  "entry-missing",
  "entry-not-function",
  "no-dispatcher",
  "skeleton-mismatch",
  "unknown",
  "none",
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "EvalError",
  "URIError",
  "AggregateError",
] as const;
const ATTACHMENT_FAILURE_CAUSE_CODE = /^KST_[A-Z0-9_]+$/;

export interface ProjectBrowserAttachmentFailureV1 {
  readonly code: (typeof PROJECT_BROWSER_ATTACHMENT_FAILURE_CODES)[number];
  readonly phase: (typeof PROJECT_BROWSER_ATTACHMENT_FAILURE_PHASES)[number];
  readonly cause: string;
  readonly owners: number;
}

export function isProjectBrowserAttachmentFailureCause(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ((PROJECT_BROWSER_ATTACHMENT_FAILURE_CAUSES as readonly string[]).includes(value) ||
      ATTACHMENT_FAILURE_CAUSE_CODE.test(value))
  );
}

export interface ProjectBrowserAttachmentProgramStatusV1 {
  readonly programId: string;
  readonly revisionId: string;
  readonly phase: "opening" | "running" | "held" | "waiting" | "refused";
  readonly environments: number;
  readonly failures: readonly ProjectBrowserAttachmentFailureV1[];
}

export interface ProjectBrowserAttachmentStatusV1 {
  readonly revision: 1;
  readonly runningSelectionId: string | null;
  readonly installedSelectionId: string | null;
  readonly programs: readonly ProjectBrowserAttachmentProgramStatusV1[];
  /** Calls still in flight per program on activations the page no longer runs (a predecessor revision or a detached program). */
  readonly draining: readonly { readonly programId: string; readonly calls: number }[];
}

function statusText(value: unknown, at: string): string {
  if (typeof value !== "string" || !ATTACHMENT_STATUS_TEXT.test(value))
    throw new TypeError(`${at} is invalid`);
  return value;
}

function statusCount(value: unknown, at: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`${at} is invalid`);
  return value;
}

export function ownProjectBrowserAttachmentStatusV1(
  value: unknown,
): ProjectBrowserAttachmentStatusV1 {
  const at = "project browser attachment status";
  const record = exactRecord(
    value,
    ["revision", "runningSelectionId", "installedSelectionId", "programs", "draining"],
    at,
  );
  if (
    record.revision !== 1 ||
    !Array.isArray(record.programs) ||
    record.programs.length > ATTACHMENT_STATUS_PROGRAMS ||
    !Array.isArray(record.draining) ||
    record.draining.length > ATTACHMENT_STATUS_PROGRAMS
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  const selection = (entry: unknown, field: string) =>
    entry === null ? null : statusText(entry, `${at}.${field}`);
  const result = Object.freeze({
    revision: 1 as const,
    runningSelectionId: selection(record.runningSelectionId, "runningSelectionId"),
    installedSelectionId: selection(record.installedSelectionId, "installedSelectionId"),
    programs: Object.freeze(
      record.programs.map((entry, index) => {
        const where = `${at}.programs[${index}]`;
        const program = exactRecord(
          entry,
          ["programId", "revisionId", "phase", "environments", "failures"],
          where,
        );
        if (
          program.phase !== "opening" &&
          program.phase !== "running" &&
          program.phase !== "held" &&
          program.phase !== "waiting" &&
          program.phase !== "refused"
        ) {
          throw new TypeError(`${where}.phase is invalid`);
        }
        if (
          !Array.isArray(program.failures) ||
          program.failures.length > ATTACHMENT_STATUS_FAILURES
        )
          throw new TypeError(`${where}.failures is invalid`);
        return Object.freeze({
          programId: statusText(program.programId, `${where}.programId`),
          revisionId: statusText(program.revisionId, `${where}.revisionId`),
          phase: program.phase,
          environments: statusCount(program.environments, `${where}.environments`),
          failures: Object.freeze(
            program.failures.map((row, failureIndex) => {
              const failure = exactRecord(
                row,
                ["code", "phase", "cause", "owners"],
                `${where}.failures[${failureIndex}]`,
              );
              const failureAt = `${where}.failures[${failureIndex}]`;
              const code = PROJECT_BROWSER_ATTACHMENT_FAILURE_CODES.find((v) => v === failure.code);
              const phase = PROJECT_BROWSER_ATTACHMENT_FAILURE_PHASES.find(
                (v) => v === failure.phase,
              );
              if (code === undefined) throw new TypeError(`${failureAt}.code is invalid`);
              if (phase === undefined) throw new TypeError(`${failureAt}.phase is invalid`);
              if (!isProjectBrowserAttachmentFailureCause(failure.cause))
                throw new TypeError(`${failureAt}.cause is invalid`);
              return Object.freeze({
                code,
                phase,
                cause: failure.cause,
                owners: statusCount(failure.owners, `${where}.failures[${failureIndex}].owners`),
              });
            }),
          ),
        });
      }),
    ),
    draining: Object.freeze(
      record.draining.map((entry, index) => {
        const row = exactRecord(entry, ["programId", "calls"], `${at}.draining[${index}]`);
        return Object.freeze({
          programId: statusText(row.programId, `${at}.draining[${index}].programId`),
          calls: statusCount(row.calls, `${at}.draining[${index}].calls`),
        });
      }),
    ),
  });
  if (
    new TextEncoder().encode(JSON.stringify(result)).byteLength >
    PROJECT_BROWSER_ATTACHMENT_STATUS_MAX_BYTES
  ) {
    throw new RangeError(`${at} exceeds its byte bound`);
  }
  return result;
}

/**
 * Bound on a boot-hold body. The projection shortens each message, leaves out the rows beneath the
 * diagnostic that do not fit and, if still needed, drops the repair parameters, so a hold is never
 * refused for its size.
 */
export const PROJECT_BROWSER_BOOT_HOLD_MAX_BYTES = 16 * 1024;
/** At most this many rows beneath a boot hold's diagnostic: eight rows in all, as the agent's held block lists. */
export const PROJECT_BROWSER_BOOT_HOLD_CAUSES_MAX = 7;
const BOOT_HOLD_MESSAGE_MAX_CHARS = 2_048;
const BOOT_HOLD_REPAIR_ID = /^[a-z][a-z0-9-]{0,127}$/;
const BOOT_HOLD_CODE = /^KST_[A-Z0-9_]+$/;
const BOOT_HOLD_STAGES: ReadonlySet<string> = new Set([
  "source-synchronizing",
  "publication-pending",
  "lifecycle-pending",
  "promotion-pending",
  "serving-ready",
]);

/** The delivery stage that held, or `serving-ready` for a startup serving hold outside delivery. */
export type ProjectBrowserBootHoldStageV1 =
  | "source-synchronizing"
  | "publication-pending"
  | "lifecycle-pending"
  | "promotion-pending"
  | "serving-ready";

export interface ProjectBrowserBootHoldDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: Readonly<{ id: string; params: ClientDiagnosticParams }>;
}

/**
 * The HTTP 503 body of a waiting route while the project has no served release and its delivery
 * is held. Without a hold the gateway keeps the bare `project-waiting` text. `causes`: the held
 * milestone's rows beneath `diagnostic` (a held start's refusal rows beneath its
 * KST_STARTUP_UPGRADE_HELD row), at most {@link PROJECT_BROWSER_BOOT_HOLD_CAUSES_MAX}; absent when
 * there are none.
 */
export interface ProjectBrowserBootHoldV1 {
  readonly revision: 2;
  readonly kind: "boot-held";
  readonly stage: ProjectBrowserBootHoldStageV1;
  readonly diagnostic: ProjectBrowserBootHoldDiagnosticV1;
  readonly causes?: readonly ProjectBrowserBootHoldDiagnosticV1[];
}

function ownBootHoldDiagnostic(value: unknown, at: string): ProjectBrowserBootHoldDiagnosticV1 {
  const hasRepair = value !== null && typeof value === "object" && Object.hasOwn(value, "repair");
  const diagnostic = exactRecord(
    value,
    ["code", "fault", "message", ...(hasRepair ? ["repair"] : [])],
    at,
  );
  if (
    typeof diagnostic.code !== "string" ||
    !BOOT_HOLD_CODE.test(diagnostic.code) ||
    (diagnostic.fault !== "user" && diagnostic.fault !== "system") ||
    typeof diagnostic.message !== "string" ||
    diagnostic.message.length === 0 ||
    diagnostic.message.length > BOOT_HOLD_MESSAGE_MAX_CHARS
  ) {
    throw new TypeError("project boot hold diagnostic is invalid");
  }
  let repair: ProjectBrowserBootHoldDiagnosticV1["repair"];
  if (hasRepair) {
    const owned = exactRecord(diagnostic.repair, ["id", "params"], `${at}.repair`);
    const params = copyClientDiagnosticParams(owned.params);
    if (
      typeof owned.id !== "string" ||
      !BOOT_HOLD_REPAIR_ID.test(owned.id) ||
      params === undefined
    ) {
      throw new TypeError("project boot hold repair is invalid");
    }
    repair = Object.freeze({ id: owned.id, params });
  }
  return Object.freeze({
    code: diagnostic.code,
    fault: diagnostic.fault,
    message: diagnostic.message,
    ...(repair === undefined ? {} : { repair }),
  });
}

export function ownProjectBrowserBootHoldV1(value: unknown): ProjectBrowserBootHoldV1 {
  const hasCauses = value !== null && typeof value === "object" && Object.hasOwn(value, "causes");
  const record = exactRecord(
    value,
    ["revision", "kind", "stage", "diagnostic", ...(hasCauses ? ["causes"] : [])],
    "project boot hold",
  );
  if (
    record.revision !== 2 ||
    record.kind !== "boot-held" ||
    typeof record.stage !== "string" ||
    !BOOT_HOLD_STAGES.has(record.stage)
  ) {
    throw new TypeError("project boot hold identity is invalid");
  }
  if (
    hasCauses &&
    (!Array.isArray(record.causes) ||
      record.causes.length === 0 ||
      record.causes.length > PROJECT_BROWSER_BOOT_HOLD_CAUSES_MAX)
  ) {
    throw new TypeError("project boot hold causes are invalid");
  }
  const causes = hasCauses
    ? Object.freeze(
        (record.causes as readonly unknown[]).map((cause, index) =>
          ownBootHoldDiagnostic(cause, `project boot hold.causes[${String(index)}]`),
        ),
      )
    : undefined;
  const result: ProjectBrowserBootHoldV1 = Object.freeze({
    revision: 2,
    kind: "boot-held",
    stage: record.stage as ProjectBrowserBootHoldStageV1,
    diagnostic: ownBootHoldDiagnostic(record.diagnostic, "project boot hold.diagnostic"),
    ...(causes === undefined ? {} : { causes }),
  });
  if (
    new TextEncoder().encode(JSON.stringify(result)).byteLength >
    PROJECT_BROWSER_BOOT_HOLD_MAX_BYTES
  ) {
    throw new RangeError("project boot hold exceeds byte bound");
  }
  return result;
}

type BootHoldInput = Readonly<{
  code: string;
  fault?: "user" | "system";
  message: string;
  repair?: unknown;
}>;

/** `held` as a boot-hold diagnostic: its message cut to the bound, its admissible repair kept. */
function projectedBootHoldDiagnostic(
  held: BootHoldInput,
  withParams: boolean,
): ProjectBrowserBootHoldDiagnosticV1 {
  const coded = BOOT_HOLD_CODE.test(held.code);
  const text = coded ? held.message || held.code : `${held.code}: ${held.message}`;
  const message =
    text.length <= BOOT_HOLD_MESSAGE_MAX_CHARS
      ? text
      : `${text.slice(0, BOOT_HOLD_MESSAGE_MAX_CHARS - 1)}…`;
  if (!coded) {
    return {
      code: "KST_PROMOTION_STATE_FAILED",
      fault: "system",
      message,
      repair: { id: "report-system-fault", params: { component: "project-delivery" } },
    };
  }
  const raw = held.repair;
  const repairId =
    typeof raw === "object" &&
    raw !== null &&
    "id" in raw &&
    typeof raw.id === "string" &&
    BOOT_HOLD_REPAIR_ID.test(raw.id)
      ? raw.id
      : undefined;
  const rawParams =
    withParams &&
    typeof raw === "object" &&
    raw !== null &&
    "params" in raw &&
    typeof raw.params === "object" &&
    raw.params !== null &&
    !Array.isArray(raw.params)
      ? raw.params
      : {};
  // Each admissible parameter is kept; one outside the client subset is dropped, not stringified.
  const params = Object.freeze(
    Object.fromEntries(
      Object.entries(rawParams).flatMap(([key, entry]) =>
        Object.entries(copyClientDiagnosticParams({ [key]: entry as unknown }) ?? {}),
      ),
    ),
  ) as ClientDiagnosticParams;
  return {
    code: held.code,
    fault: held.fault ?? "system",
    message,
    ...(repairId === undefined ? {} : { repair: { id: repairId, params } }),
  };
}

/**
 * Project a runtime hold diagnostic, and the rows beneath it (`causes`), onto the bounded
 * boot-hold body. A code outside the `KST_` name form becomes KST_PROMOTION_STATE_FAILED (system
 * fault) carrying the original text, never an uncoded body; an uncoded cause is left out. Causes
 * past {@link PROJECT_BROWSER_BOOT_HOLD_CAUSES_MAX}, or past the byte bound, are left out from the
 * last.
 */
export function projectBrowserBootHoldV1(
  stage: ProjectBrowserBootHoldStageV1,
  held: BootHoldInput,
  causes: readonly BootHoldInput[] = [],
): ProjectBrowserBootHoldV1 {
  const body = (withParams: boolean, kept: readonly BootHoldInput[]): unknown => ({
    revision: 2,
    kind: "boot-held",
    stage,
    diagnostic: projectedBootHoldDiagnostic(held, withParams),
    ...(kept.length === 0
      ? {}
      : { causes: kept.map((cause) => projectedBootHoldDiagnostic(cause, true)) }),
  });
  let kept = causes
    .filter((cause) => BOOT_HOLD_CODE.test(cause.code))
    .slice(0, PROJECT_BROWSER_BOOT_HOLD_CAUSES_MAX);
  for (;;) {
    try {
      return ownProjectBrowserBootHoldV1(body(true, kept));
    } catch {
      if (kept.length === 0) return ownProjectBrowserBootHoldV1(body(false, kept));
      kept = kept.slice(0, -1);
    }
  }
}

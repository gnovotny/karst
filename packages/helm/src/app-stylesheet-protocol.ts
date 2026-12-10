/**
 * Helm's app stylesheet routes (`docs/specs/helm.md#browser-routes`): Settings → Appearance reads
 * and edits the app stylesheet, the one project stylesheet that imports `karst/catalog/theme.css`,
 * for the app theme and the app's default mode. Both the service and the Helm channel parse with
 * this module.
 *
 * - `POST /__karst/application/stylesheet` `{}`: the app stylesheet at the accepted head, with the
 *   basis it was read at. No accepted `.css` file importing the catalog theme, or more than one,
 *   refuses KST_APP_STYLESHEET_NOT_UNIQUE.
 * - `POST /__karst/application/stylesheet/write` `{requestId, basis, path, text, title}`: replaces
 *   the text of the app stylesheet `path` read at `basis`, saved as one revision titled `title`
 *   through the gate. A basis that is no longer the accepted head refuses KST_SOURCE_TARGET_STALE; a `path` that is
 *   not the app stylesheet KST_APP_STYLESHEET_NOT_UNIQUE. `requestId`, the writer lock (KST_HELM_EDIT_DURING_AGENT_TURN) and a retry's stored
 *   outcome are the projection write's (`projection-protocol.ts`).
 *
 * Replies: 200 with a `stylesheet`, `saved` or `unchanged` reply; a refusal with 415 (not a POST
 * with a JSON content type), 400 (malformed body, KST_SOURCE_REQUEST_INVALID), 413 (bound), 409 (every coded
 * refusal, and every write refusal, which is definite) or 500 (a read refusal made only of system
 * faults; an `uncertain` write; a route failure). Both paths answer 404 where the service serves
 * no projection.
 */
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import {
  APPLICATION_PROJECTION_PATHS_V1,
  APPLICATION_PROJECTION_REQUEST_ID_MAX_LENGTH_V1,
  isApplicationProjectionDiagnosticsV1,
  parseApplicationProjectionReplyV1,
  type ApplicationProjectionDiagnosticV1,
  type ApplicationProjectionRefusalV1,
} from "./projection-protocol";

export const APP_STYLESHEET_PATHS_V1 = Object.freeze({
  read: "/__karst/application/stylesheet",
  write: "/__karst/application/stylesheet/write",
} as const);
export type AppStylesheetPathV1 =
  (typeof APP_STYLESHEET_PATHS_V1)[keyof typeof APP_STYLESHEET_PATHS_V1];

export function isAppStylesheetPathV1(pathname: string): pathname is AppStylesheetPathV1 {
  return pathname === APP_STYLESHEET_PATHS_V1.read || pathname === APP_STYLESHEET_PATHS_V1.write;
}

/** The largest request body: a stylesheet of up to `source_edit`'s 262,144 source bytes, escaped. */
export const APP_STYLESHEET_REQUEST_MAX_BYTES_V1 = 1024 * 1024;
/** The longest revision `title`, in UTF-16 code units. */
export const APP_STYLESHEET_TITLE_MAX_LENGTH_V1 = 200;

export interface AppStylesheetReplyV1 {
  readonly revision: 1;
  readonly outcome: "stylesheet";
  readonly basis: SourceTargetBasisV1;
  readonly path: string;
  readonly text: string;
}

export interface AppStylesheetWriteRequestV1 {
  readonly requestId: string;
  /** The basis of the read whose text this request replaces. */
  readonly basis: SourceTargetBasisV1;
  readonly path: string;
  readonly text: string;
  /** The revision's title in History. */
  readonly title: string;
}

/** A saved write's `basis` is the saved revision's; an unchanged write's the basis it was checked at. */
export interface AppStylesheetWriteReplyV1 {
  readonly revision: 1;
  readonly outcome: "saved" | "unchanged";
  readonly basis: SourceTargetBasisV1;
  readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[];
}

export type AppStylesheetRouteReplyV1 =
  | AppStylesheetReplyV1
  | AppStylesheetWriteReplyV1
  | ApplicationProjectionRefusalV1;

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Invalid app stylesheet ${what}`);
  return value as Record<string, unknown>;
}
const exactly = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key));

/** Owns a read body: exactly `{}`. */
export function parseAppStylesheetReadRequestV1(value: unknown): Readonly<Record<string, never>> {
  if (!exactly(record(value, "read request"), []))
    throw new TypeError("Invalid app stylesheet read request");
  return Object.freeze({});
}

/**
 * Owns a write body: exact keys, a bounded `requestId` and `title`, a `basis` object, a non-empty
 * `path` and a string `text`. The service owns the basis.
 */
export function parseAppStylesheetWriteRequestV1(value: unknown): {
  readonly requestId: string;
  readonly basis: unknown;
  readonly path: string;
  readonly text: string;
  readonly title: string;
} {
  const v = record(value, "write request");
  if (
    !exactly(v, ["requestId", "basis", "path", "text", "title"]) ||
    typeof v.requestId !== "string" ||
    v.requestId.length === 0 ||
    v.requestId.length > APPLICATION_PROJECTION_REQUEST_ID_MAX_LENGTH_V1 ||
    typeof v.path !== "string" ||
    v.path.length === 0 ||
    typeof v.text !== "string" ||
    typeof v.title !== "string" ||
    v.title.trim().length === 0 ||
    v.title.length > APP_STYLESHEET_TITLE_MAX_LENGTH_V1
  )
    throw new TypeError("Invalid app stylesheet write request");
  record(v.basis, "write basis");
  return Object.freeze({
    requestId: v.requestId,
    basis: v.basis,
    path: v.path,
    text: v.text,
    title: v.title,
  });
}

/** Owns a reply's envelope for the route at `path`; a refusal as the projection routes own one. */
export function parseAppStylesheetReplyV1(
  path: AppStylesheetPathV1,
  value: unknown,
): AppStylesheetRouteReplyV1 {
  const v = record(value, "reply");
  if (v.outcome === "refused" || v.outcome === "uncertain")
    return parseApplicationProjectionReplyV1(
      APPLICATION_PROJECTION_PATHS_V1.read,
      value,
    ) as ApplicationProjectionRefusalV1;
  const basis = v.basis !== null && typeof v.basis === "object" && !Array.isArray(v.basis);
  if (
    path === APP_STYLESHEET_PATHS_V1.read &&
    v.revision === 1 &&
    v.outcome === "stylesheet" &&
    exactly(v, ["revision", "outcome", "basis", "path", "text"]) &&
    basis &&
    typeof v.path === "string" &&
    typeof v.text === "string"
  )
    return value as AppStylesheetReplyV1;
  if (
    path === APP_STYLESHEET_PATHS_V1.write &&
    v.revision === 1 &&
    (v.outcome === "saved" || v.outcome === "unchanged") &&
    exactly(v, ["revision", "outcome", "basis", "diagnostics"]) &&
    basis &&
    isApplicationProjectionDiagnosticsV1(v.diagnostics)
  )
    return value as AppStylesheetWriteReplyV1;
  throw new TypeError("Invalid app stylesheet reply");
}

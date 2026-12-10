/**
 * Closed source-authoring revision-3 request codecs and observation cursors.
 *
 * Nothing here is advertised: no roster, schema
 * table or composition root names these tools or the `view` member yet, and the
 * revision-2 request codecs and JSON Schemas beside them are untouched.
 *
 * The three observation requests add one optional member, `view`, defaulting to
 * the working draft; everything else about them is revision 2's contract, so
 * their selections, filters and limits are owned by the revision-2 codecs
 * rather than restated here.
 */

import { decodeProjectSnapshotV3 } from "@karst/authoring/project-authoring-wire";

import { PATCH_LIMITS_V1 } from "./agent-protocol-patch.js";
import { canonicalJson } from "./authoring-results-v2.js";
import {
  DEFAULT_SOURCE_VIEW_V3,
  ownDraftIdV3,
  ownDraftRevisionIdV3,
  type DraftIdV3,
  type DraftRevisionIdV3,
  type SourceViewV3,
} from "./authoring-results-v3.js";
import {
  ownBoundedPositiveIntegerV2,
  ownBoundedRequestStringV2,
  ownExactRequestRecordV2,
  ownSelectedReadSourceArgumentsV2,
  ownSelectedSearchSourceArgumentsV2,
  ownSourcePathPrefixV2,
  type SelectedReadSourceArgumentsV2,
} from "./patch-source-request-codecs-v2.js";

const BASE64URL = /^[A-Za-z0-9_-]+$/u;
const REQUEST_HASH = /^[0-9a-f]{64}$/u;

export type SourceObservationToolNameV3 = "source_list" | "source_read" | "source_search";

export const SOURCE_OBSERVATION_TOOL_NAMES_V3 = Object.freeze([
  "source_list",
  "source_read",
  "source_search",
] as const);

export interface ListSourceRequestV3 {
  readonly view: SourceViewV3;
  readonly pathPrefix?: string;
  /** Only paths holding this text, folded for case and diacritics. */
  readonly match?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface ReadSourceRequestV3 {
  readonly view: SourceViewV3;
  readonly selections: SelectedReadSourceArgumentsV2["selections"];
  readonly cursor?: string;
}

export interface SearchSourceRequestV3 {
  readonly view: SourceViewV3;
  readonly query: string;
  readonly pathPrefix?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

/**
 * Resolve the effective view. An omitted `view` and an explicit `"draft"` are
 * the same request, so a continuation that repeats either one continues the
 * same enumeration.
 */
export function ownSourceViewV3(value: unknown, at: string): SourceViewV3 {
  if (value === undefined) return DEFAULT_SOURCE_VIEW_V3;
  if (value !== "draft" && value !== "accepted") throw new TypeError(`${at} is invalid`);
  return value;
}

const ownView = ownSourceViewV3;

function ownCursor(value: unknown, at: string): string {
  const cursor = ownBoundedRequestStringV2(value, at, PATCH_LIMITS_V1.cursorUtf8Bytes);
  if (cursor.length === 0 || !BASE64URL.test(cursor)) throw new TypeError(`${at} is invalid`);
  return cursor;
}

export function ownListSourceRequestV3(value: unknown): ListSourceRequestV3 {
  const row = ownExactRequestRecordV2(
    value,
    [],
    ["pathPrefix", "match", "limit", "cursor", "view"],
    "source_list request",
  );
  return Object.freeze({
    view: ownView(row.view, "source_list request.view"),
    ...(row.pathPrefix === undefined
      ? {}
      : {
          pathPrefix: ownSourcePathPrefixV2(row.pathPrefix, "source_list request.pathPrefix"),
        }),
    ...(row.match === undefined
      ? {}
      : {
          match: ownBoundedRequestStringV2(
            row.match,
            "source_list request.match",
            PATCH_LIMITS_V1.pathUtf8Bytes,
          ),
        }),
    ...(row.limit === undefined
      ? {}
      : {
          limit: ownBoundedPositiveIntegerV2(
            row.limit,
            "source_list request.limit",
            PATCH_LIMITS_V1.listMaximumLimit,
          ),
        }),
    ...(row.cursor === undefined
      ? {}
      : {
          cursor: ownCursor(row.cursor, "source_list request.cursor"),
        }),
  });
}

export function ownReadSourceRequestV3(value: unknown): ReadSourceRequestV3 {
  const row = ownExactRequestRecordV2(
    value,
    ["selections"],
    ["cursor", "view"],
    "source_read request",
  );
  const selected = ownSelectedReadSourceArgumentsV2({ selections: row.selections });
  return Object.freeze({
    view: ownView(row.view, "source_read request.view"),
    selections: selected.selections,
    ...(row.cursor === undefined
      ? {}
      : {
          cursor: ownCursor(row.cursor, "source_read request.cursor"),
        }),
  });
}

export function ownSearchSourceRequestV3(value: unknown): SearchSourceRequestV3 {
  const row = ownExactRequestRecordV2(
    value,
    ["query"],
    ["pathPrefix", "limit", "cursor", "view"],
    "source_search request",
  );
  const selected = ownSelectedSearchSourceArgumentsV2({
    query: row.query,
    ...(row.pathPrefix === undefined ? {} : { pathPrefix: row.pathPrefix }),
    ...(row.limit === undefined ? {} : { limit: row.limit }),
  });
  return Object.freeze({
    view: ownView(row.view, "source_search request.view"),
    ...selected,
    ...(row.cursor === undefined
      ? {}
      : {
          cursor: ownCursor(row.cursor, "source_search request.cursor"),
        }),
  });
}

/**
 * The cursor payload format. This number is the payload's own shape version and
 * has nothing to do with the source-authoring lifecycle revision; revision 2's
 * payload is format 3 and carries no view and no draft basis.
 */
export const SOURCE_OBSERVATION_CURSOR_FORMAT_V3 = 4 as const;

/**
 * What a page is pinned to. An accepted continuation keeps one immutable
 * accepted snapshot; a draft continuation
 * keeps one immutable draft revision. Either way a later live successor cannot
 * splice new bytes into a page already begun.
 */
export type SourceObservationBasisV3 =
  | { readonly kind: "accepted"; readonly snapshot: string }
  | {
      readonly kind: "draft";
      readonly draftId: DraftIdV3;
      readonly revision: DraftRevisionIdV3;
    };

export interface SourceObservationCursorPayloadV3 {
  readonly format: typeof SOURCE_OBSERVATION_CURSOR_FORMAT_V3;
  readonly tool: SourceObservationToolNameV3;
  readonly view: SourceViewV3;
  readonly basis: SourceObservationBasisV3;
  readonly requestHash: string;
  readonly position: number;
}

function ownSnapshotToken(value: unknown, at: string): string {
  const token = ownBoundedRequestStringV2(value, at, PATCH_LIMITS_V1.cursorUtf8Bytes);
  if (token.length === 0 || !BASE64URL.test(token)) throw new TypeError(`${at} is invalid`);
  const bytes = Uint8Array.from(Buffer.from(token, "base64url"));
  if (Buffer.from(bytes).toString("base64url") !== token) throw new TypeError(`${at} is invalid`);
  decodeProjectSnapshotV3(bytes);
  return token;
}

function ownBasis(value: unknown, view: SourceViewV3): SourceObservationBasisV3 {
  const at = "source observation cursor.basis";
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object`);
  }
  const kind = (value as Record<string, unknown>).kind;
  if (kind !== "accepted" && kind !== "draft") throw new TypeError(`${at}.kind is invalid`);
  if ((view === "accepted") !== (kind === "accepted")) {
    throw new TypeError("source observation cursor basis must bind its view");
  }
  if (kind === "accepted") {
    const row = ownExactRequestRecordV2(value, ["kind", "snapshot"], [], at);
    return Object.freeze({
      kind: "accepted",
      snapshot: ownSnapshotToken(row.snapshot, `${at}.snapshot`),
    });
  }
  const row = ownExactRequestRecordV2(value, ["kind", "draftId", "revision"], [], at);
  // Both halves of a draft basis are host-minted and host-consumed, so both are
  // pinned to their exact identity pattern. An unpinned `draftId` would let a
  // forged or corrupt cursor name a draft the store could never have minted.
  return Object.freeze({
    kind: "draft",
    draftId: ownDraftIdV3(row.draftId, `${at}.draftId`),
    revision: ownDraftRevisionIdV3(row.revision, `${at}.revision`),
  });
}

export function ownSourceObservationCursorPayloadV3(
  value: unknown,
): SourceObservationCursorPayloadV3 {
  const at = "source observation cursor";
  const row = ownExactRequestRecordV2(
    value,
    ["format", "tool", "view", "basis", "requestHash", "position"],
    [],
    at,
  );
  if (row.format !== SOURCE_OBSERVATION_CURSOR_FORMAT_V3) {
    throw new TypeError(`${at}.format is invalid`);
  }
  const tool = row.tool;
  if (
    typeof tool !== "string" ||
    !(SOURCE_OBSERVATION_TOOL_NAMES_V3 as readonly string[]).includes(tool)
  ) {
    throw new TypeError(`${at}.tool is invalid`);
  }
  if (row.view !== "draft" && row.view !== "accepted") throw new TypeError(`${at}.view is invalid`);
  const view = row.view;
  const requestHash = row.requestHash;
  if (typeof requestHash !== "string" || !REQUEST_HASH.test(requestHash)) {
    throw new TypeError(`${at}.requestHash is invalid`);
  }
  const position = row.position;
  if (!Number.isSafeInteger(position) || (position as number) < 0) {
    throw new TypeError(`${at}.position is invalid`);
  }
  return Object.freeze({
    format: SOURCE_OBSERVATION_CURSOR_FORMAT_V3,
    tool: tool as SourceObservationToolNameV3,
    view,
    basis: ownBasis(row.basis, view),
    requestHash,
    position: position as number,
  });
}

export function encodeSourceObservationCursorV3(payload: SourceObservationCursorPayloadV3): string {
  const owned = ownSourceObservationCursorPayloadV3(payload);
  const encoded = Buffer.from(canonicalJson(owned), "utf8").toString("base64url");
  if (Buffer.byteLength(encoded, "utf8") > PATCH_LIMITS_V1.cursorUtf8Bytes) {
    throw new RangeError("source observation cursor exceeds its bound");
  }
  return encoded;
}

/** Decode one opaque cursor. Any malformed token is simply not a continuation. */
export function decodeSourceObservationCursorV3(
  cursor: unknown,
): SourceObservationCursorPayloadV3 | undefined {
  try {
    const token = ownCursor(cursor, "source observation cursor");
    const bytes = Uint8Array.from(Buffer.from(token, "base64url"));
    if (Buffer.from(bytes).toString("base64url") !== token) return undefined;
    return ownSourceObservationCursorPayloadV3(JSON.parse(Buffer.from(bytes).toString("utf8")));
  } catch {
    return undefined;
  }
}

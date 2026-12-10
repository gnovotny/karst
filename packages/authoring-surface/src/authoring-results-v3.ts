/**
 * Source-authoring revision-3 diagnostic, draft identity, confirmation and
 * observation-result ownership. Revision 3 keeps the revision-2 result,
 * diagnostic and path bounds, so `AUTHORING_RESULT_LIMITS_V2` stays the one
 * bound table.
 */

import { PATCH_LIMITS_V1 } from "./agent-protocol-patch.js";
import type {
  ListSourceRowV1,
  ReadSourceRowV1,
  SearchSourceMatchV1,
  SearchSourcePreviewV1,
} from "./agent-protocol-patch.js";
import {
  AUTHORING_RESULT_LIMITS_V2,
  compareUtf8,
  exactOptionalRecord,
  exactRecord,
  isRecord,
  ownAuthoringDiagnosticSet,
  ownContentHash,
  ownEnum,
  ownPath,
  ownPathArray,
  ownPublicHead,
  ownRegisteredAuthoringDiagnostic,
  ownSafeInteger,
  ownString,
  type AuthoringDiagnosticSetV2,
  type AuthoringDiagnosticV2,
  type AuthoringHeadV2,
  type AuthoringMatchInputSpelling,
  type NonEmptyAuthoringDiagnosticSetV2,
} from "./authoring-results-v2.js";

/**
 * Revision 3 renames the two match-input slots. "working-draft" is the durable
 * per-attachment source a request matched against; "patch-scratch" is the
 * private per-call copy earlier members of the same request wrote. Revision 2
 * spells the same two slots "accepted" and "draft".
 */
export const AUTHORING_MATCH_INPUTS_V3: AuthoringMatchInputSpelling = Object.freeze([
  "working-draft",
  "patch-scratch",
] as const);

/**
 * Validate and own one registered diagnostic under revision-3 parameter rules.
 *
 * KST_ACCEPTED_SOURCE_CONTEXT_OMITTED cannot occur in revision 3 and is rejected by name, as
 * revision 2 rejects KST_ACCEPTED_HEAD_CHANGED: it tells the model to read accepted source, and a
 * revision-3 result is about the working draft, so its repair would steer the model back to the
 * accepted bytes it is not editing.
 */
export function ownAuthoringDiagnosticV3(value: unknown): AuthoringDiagnosticV2 {
  const owned = ownRegisteredAuthoringDiagnostic(value, AUTHORING_MATCH_INPUTS_V3);
  if (owned.code === "KST_ACCEPTED_SOURCE_CONTEXT_OMITTED") {
    throw new TypeError(`authoring diagnostic ${owned.code} cannot occur under revision 3`);
  }
  return owned;
}

export type SourceViewV3 = "draft" | "accepted";

export const SOURCE_VIEWS_V3 = Object.freeze(["draft", "accepted"] as const);

/** Omitted `view` on a revision-3 observation request selects the working draft. */
export const DEFAULT_SOURCE_VIEW_V3: SourceViewV3 = "draft";

export type DraftRevisionIdV3 = `adr1_b3:${string}`;

export const DRAFT_REVISION_ID_PATTERN_V3 = "^adr1_b3:[0-9a-f]{32}$" as const;

const DRAFT_REVISION_ID = /^adr1_b3:[0-9a-f]{32}$/u;

export function ownDraftRevisionIdV3(value: unknown, at: string): DraftRevisionIdV3 {
  if (typeof value !== "string" || !DRAFT_REVISION_ID.test(value)) {
    throw new TypeError(`${at} must be a draft revision id`);
  }
  return value as DraftRevisionIdV3;
}

/**
 * The working draft's own durable identity, minted by the project-owned draft
 * store. It never reaches the model: it appears only inside a host-minted,
 * host-consumed cursor. `@karst/authoring-surface` owns both identity patterns so the two
 * ends of that cursor cannot drift apart.
 */
export type DraftIdV3 = `adf1_b3:${string}`;

export const DRAFT_ID_PATTERN_V3 = "^adf1_b3:[0-9a-f]{32}$" as const;

const DRAFT_ID = /^adf1_b3:[0-9a-f]{32}$/u;

export function ownDraftIdV3(value: unknown, at: string): DraftIdV3 {
  if (typeof value !== "string" || !DRAFT_ID.test(value)) {
    throw new TypeError(`${at} must be a draft id`);
  }
  return value as DraftIdV3;
}

/**
 * The draft-view head. It carries no normalized-project id of its own: draft
 * source has no project-instance identity, and the base occurrence already
 * projects one.
 */
export interface DraftHeadV3 {
  readonly revision: DraftRevisionIdV3;
  readonly baseAcceptedHead: AuthoringHeadV2;
  readonly state: "clean" | "dirty";
}

export function ownDraftHeadV3(value: unknown, at = "authoring result.draftHead"): DraftHeadV3 {
  const row = exactRecord(value, ["revision", "baseAcceptedHead", "state"], at);
  return Object.freeze({
    revision: ownDraftRevisionIdV3(row.revision, `${at}.revision`),
    baseAcceptedHead: ownPublicHead(row.baseAcceptedHead, `${at}.baseAcceptedHead`),
    state: ownEnum(row.state, ["clean", "dirty"], `${at}.state`) as "clean" | "dirty",
  });
}

export interface AuthoringInvalidationV3 {
  readonly droppedPaths: readonly string[];
}

function ownInvalidation(
  value: unknown,
  at = "authoring result.invalidation",
): AuthoringInvalidationV3 {
  const row = exactRecord(value, ["droppedPaths"], at);
  return Object.freeze({
    droppedPaths: ownPathArray(row.droppedPaths, `${at}.droppedPaths`),
  });
}

/**
 * The opaque confirmation a `confirmation-required` result carries and
 * `accept_draft` submits back exactly. `assessmentId` binds the draft revision,
 * base occurrence and sorted reason set; the wire treats it as one opaque
 * bounded string.
 */
export interface AuthoringConfirmationV3 {
  readonly assessmentId: string;
  readonly reasons: readonly [string, ...string[]];
}

export function ownAuthoringConfirmationV3(
  value: unknown,
  at = "authoring result.confirmation",
): AuthoringConfirmationV3 {
  const row = exactRecord(value, ["assessmentId", "reasons"], at);
  const assessmentId = ownString(row.assessmentId, `${at}.assessmentId`, {
    nonempty: true,
    maxBytes: AUTHORING_RESULT_LIMITS_V2.headStringUtf8Bytes,
  });
  // Every JSON array is capped at 40 items. Under revision 3 the whole
  // confirmation is a model-authored `accept_draft` member, so this bound is
  // reachable from untrusted input and is enforced on the request too.
  if (
    !Array.isArray(row.reasons) ||
    row.reasons.length === 0 ||
    row.reasons.length > AUTHORING_RESULT_LIMITS_V2.diagnosticArrayItems
  ) {
    throw new TypeError(`${at}.reasons is invalid`);
  }
  const reasons = row.reasons.map((reason, index) =>
    ownString(reason, `${at}.reasons[${index}]`, {
      nonempty: true,
      maxBytes: AUTHORING_RESULT_LIMITS_V2.diagnosticStringUtf8Bytes,
    }),
  );
  if (reasons.some((reason, index) => index > 0 && compareUtf8(reasons[index - 1]!, reason) >= 0)) {
    throw new TypeError(`${at}.reasons must be UTF-8 sorted and duplicate-free`);
  }
  return Object.freeze({
    assessmentId,
    reasons: Object.freeze(reasons) as unknown as readonly [string, ...string[]],
  });
}

function ownDiagnostics(value: unknown, nonempty: boolean): AuthoringDiagnosticSetV2 {
  return ownAuthoringDiagnosticSet(value, nonempty, ownAuthoringDiagnosticV3);
}

/**
 * A revision-3 observation result names its view and carries exactly that
 * view's head. Draft source reports no accepted head and accepted source
 * reports no draft head, so a returned location can never be read against the
 * wrong bytes. A failure arm may omit its head; an absent head is omitted,
 * never null, and never replaced by the other view's head.
 *
 * A successful draft-view observation may also carry `invalidation`. The
 * first observation after an invalidation that no mutation has yet reported
 * must succeed on the clean draft and name the dropped pending paths once. Without this member the model would silently lose an edit it
 * still believes it made. Accepted-view observations never carry it: nothing
 * about accepted source was dropped.
 */
export type SourceObservationViewHeadV3 =
  | {
      readonly view: "draft";
      readonly draftHead: DraftHeadV3;
      readonly invalidation?: AuthoringInvalidationV3;
      readonly pendingMetadata?: PendingRevisionMetadataV1;
    }
  | {
      readonly view: "accepted";
      readonly acceptedHead: AuthoringHeadV2;
      readonly revisionAnnotation?: RevisionAnnotationV1;
    };

export type SourceObservationOptionalViewHeadV3 =
  | { readonly view: "draft"; readonly draftHead?: DraftHeadV3 }
  | { readonly view: "accepted"; readonly acceptedHead?: AuthoringHeadV2 };

export type SourceObservationRefusedV3 = SourceObservationOptionalViewHeadV3 & {
  readonly protocolRevision: 3;
  readonly outcome: "refused" | "stale";
  readonly diagnostics: NonEmptyAuthoringDiagnosticSetV2;
};

export type ListSourceResultV3 =
  | (SourceObservationViewHeadV3 & {
      readonly protocolRevision: 3;
      readonly outcome: "listed";
      readonly files: readonly ListSourceRowV1[];
      readonly diagnostics: AuthoringDiagnosticSetV2;
      readonly nextCursor: string | null;
    })
  | SourceObservationRefusedV3;

export type ReadSourceResultV3 =
  | (SourceObservationViewHeadV3 & {
      readonly protocolRevision: 3;
      readonly outcome: "read";
      readonly rows: readonly ReadSourceRowV1[];
      readonly diagnostics: AuthoringDiagnosticSetV2;
      readonly nextCursor: string | null;
    })
  | SourceObservationRefusedV3;

export type SearchSourceResultV3 =
  | (SourceObservationViewHeadV3 & {
      readonly protocolRevision: 3;
      readonly outcome: "searched";
      readonly matches: readonly SearchSourceMatchV1[];
      readonly stoppedBy: "none" | "match-limit" | "result-byte-limit";
      readonly diagnostics: AuthoringDiagnosticSetV2;
      readonly nextCursor: string | null;
    })
  | SourceObservationRefusedV3;

const CURSOR_TOKEN = /^[A-Za-z0-9_-]+$/u;

function ownNextCursor(value: unknown): string | null {
  if (value === null) return null;
  const cursor = ownString(value, "source observation result.nextCursor", {
    nonempty: true,
    maxBytes: PATCH_LIMITS_V1.cursorUtf8Bytes,
  });
  if (!CURSOR_TOKEN.test(cursor)) {
    throw new TypeError("source observation result.nextCursor is invalid");
  }
  return cursor;
}

function ownViewHead(
  row: Record<string, unknown>,
  at: string,
  required: boolean,
): SourceObservationViewHeadV3 | SourceObservationOptionalViewHeadV3 {
  const view = ownEnum(row.view, SOURCE_VIEWS_V3, `${at}.view`) as SourceViewV3;
  const other = view === "draft" ? "acceptedHead" : "draftHead";
  if (row[other] !== undefined) throw new TypeError(`${at} view ${view} must not carry ${other}`);
  if (view === "draft") {
    if (row.revisionAnnotation !== undefined)
      throw new TypeError(`${at} draft view must not carry revisionAnnotation`);
    if (row.draftHead === undefined) {
      if (required) throw new TypeError(`${at} draft view requires draftHead`);
      return Object.freeze({ view });
    }
    return Object.freeze({
      view,
      draftHead: ownDraftHeadV3(row.draftHead, `${at}.draftHead`),
      ...(row.pendingMetadata === undefined
        ? {}
        : { pendingMetadata: parseRevisionMetadataInputV1(row.pendingMetadata) }),
      ...(row.invalidation === undefined
        ? {}
        : { invalidation: ownInvalidation(row.invalidation, `${at}.invalidation`) }),
    });
  }
  if (row.invalidation !== undefined) {
    throw new TypeError(`${at} accepted view must not carry invalidation`);
  }
  if (row.pendingMetadata !== undefined)
    throw new TypeError(`${at} accepted view must not carry pendingMetadata`);
  if (row.acceptedHead === undefined) {
    if (required) throw new TypeError(`${at} accepted view requires acceptedHead`);
    return Object.freeze({ view });
  }
  return Object.freeze({
    view,
    acceptedHead: ownPublicHead(row.acceptedHead, `${at}.acceptedHead`),
    ...(row.revisionAnnotation === undefined
      ? {}
      : { revisionAnnotation: parseRevisionAnnotationV1(row.revisionAnnotation) }),
  });
}

function ownObservationRefusal(value: unknown, at: string): SourceObservationRefusedV3 {
  const row = exactOptionalRecord(
    value,
    ["protocolRevision", "outcome", "view", "diagnostics"],
    ["draftHead", "acceptedHead"],
    at,
  );
  return Object.freeze({
    protocolRevision: 3 as const,
    outcome: row.outcome as "refused" | "stale",
    ...ownViewHead(row, at, false),
    diagnostics: ownDiagnostics(row.diagnostics, true) as NonEmptyAuthoringDiagnosticSetV2,
  }) as SourceObservationRefusedV3;
}

function ownListRows(value: unknown): readonly ListSourceRowV1[] {
  if (!Array.isArray(value) || value.length > PATCH_LIMITS_V1.listMaximumLimit) {
    throw new TypeError("source_list result.files must be a bounded array");
  }
  const rows = value.map((raw, index): ListSourceRowV1 => {
    const at = `source_list result.files[${index}]`;
    const row = exactRecord(raw, ["path", "utf8Bytes", "logicalLines", "contentHash"], at);
    return Object.freeze({
      path: ownPath(row.path, `${at}.path`),
      utf8Bytes: ownSafeInteger(row.utf8Bytes, `${at}.utf8Bytes`),
      logicalLines: ownSafeInteger(row.logicalLines, `${at}.logicalLines`),
      contentHash: ownContentHash(row.contentHash, `${at}.contentHash`),
    });
  });
  if (rows.some((row, index) => index > 0 && compareUtf8(rows[index - 1]!.path, row.path) >= 0)) {
    throw new TypeError("source_list result.files must be UTF-8 sorted and duplicate-free");
  }
  return Object.freeze(rows);
}

function ownReadRows(value: unknown): readonly ReadSourceRowV1[] {
  if (!Array.isArray(value) || value.length > PATCH_LIMITS_V1.readSelections) {
    throw new TypeError("source_read result.rows must be a bounded array");
  }
  return Object.freeze(
    value.map((raw, index): ReadSourceRowV1 => {
      const at = `source_read result.rows[${index}]`;
      const row = exactRecord(
        raw,
        ["path", "startLine", "endLine", "endOfFile", "text", "contentHash"],
        at,
      );
      const startLine = ownSafeInteger(row.startLine, `${at}.startLine`, 1);
      const endLine = ownSafeInteger(row.endLine, `${at}.endLine`, startLine - 1);
      if (typeof row.endOfFile !== "boolean") throw new TypeError(`${at}.endOfFile is invalid`);
      return Object.freeze({
        path: ownPath(row.path, `${at}.path`),
        startLine,
        endLine,
        endOfFile: row.endOfFile,
        text: ownString(row.text, `${at}.text`),
        contentHash: ownContentHash(row.contentHash, `${at}.contentHash`),
      });
    }),
  );
}

function ownSearchPreview(value: unknown, at: string): SearchSourcePreviewV1 {
  const row = exactRecord(value, ["text", "startColumn", "endColumn", "completeLine"], at);
  const startColumn = ownSafeInteger(row.startColumn, `${at}.startColumn`, 1);
  const endColumn = ownSafeInteger(row.endColumn, `${at}.endColumn`, startColumn);
  if (typeof row.completeLine !== "boolean") throw new TypeError(`${at}.completeLine is invalid`);
  return Object.freeze({
    text: ownString(row.text, `${at}.text`, { maxBytes: PATCH_LIMITS_V1.searchPreviewUtf8Bytes }),
    startColumn,
    endColumn,
    completeLine: row.completeLine,
  });
}

function ownSearchMatches(value: unknown): readonly SearchSourceMatchV1[] {
  if (!Array.isArray(value) || value.length > PATCH_LIMITS_V1.searchMaximumLimit) {
    throw new TypeError("source_search result.matches must be a bounded array");
  }
  return Object.freeze(
    value.map((raw, index): SearchSourceMatchV1 => {
      const at = `source_search result.matches[${index}]`;
      const row = exactRecord(
        raw,
        ["path", "line", "column", "endColumn", "contentHash", "preview"],
        at,
      );
      const column = ownSafeInteger(row.column, `${at}.column`, 1);
      return Object.freeze({
        path: ownPath(row.path, `${at}.path`),
        line: ownSafeInteger(row.line, `${at}.line`, 1),
        column,
        endColumn: ownSafeInteger(row.endColumn, `${at}.endColumn`, column),
        contentHash: ownContentHash(row.contentHash, `${at}.contentHash`),
        preview: ownSearchPreview(row.preview, `${at}.preview`),
      });
    }),
  );
}

function ownObservation<T>(
  value: unknown,
  tool: "source_list" | "source_read" | "source_search",
  success: string,
  extraRequired: readonly string[],
  project: (row: Record<string, unknown>) => Record<string, unknown>,
): T {
  const at = `${tool} result`;
  if (!isRecord(value) || value.protocolRevision !== 3 || typeof value.outcome !== "string") {
    throw new TypeError(`${at} is invalid`);
  }
  if (value.outcome === "refused" || value.outcome === "stale") {
    return ownObservationRefusal(value, at) as unknown as T;
  }
  if (value.outcome !== success) throw new TypeError(`${at} outcome is invalid`);
  const row = exactOptionalRecord(
    value,
    ["protocolRevision", "outcome", "view", "diagnostics", "nextCursor", ...extraRequired],
    ["draftHead", "acceptedHead", "invalidation", "pendingMetadata", "revisionAnnotation"],
    at,
  );
  return Object.freeze({
    protocolRevision: 3 as const,
    outcome: success,
    ...ownViewHead(row, at, true),
    ...project(row),
    diagnostics: ownDiagnostics(row.diagnostics, false),
    nextCursor: ownNextCursor(row.nextCursor),
  }) as unknown as T;
}

export function ownListSourceResultV3(value: unknown): ListSourceResultV3 {
  return ownObservation<ListSourceResultV3>(value, "source_list", "listed", ["files"], (row) => ({
    files: ownListRows(row.files),
  }));
}

export function ownReadSourceResultV3(value: unknown): ReadSourceResultV3 {
  return ownObservation<ReadSourceResultV3>(value, "source_read", "read", ["rows"], (row) => ({
    rows: ownReadRows(row.rows),
  }));
}

export function ownSearchSourceResultV3(value: unknown): SearchSourceResultV3 {
  return ownObservation<SearchSourceResultV3>(
    value,
    "source_search",
    "searched",
    ["matches", "stoppedBy"],
    (row) => ({
      matches: ownSearchMatches(row.matches),
      stoppedBy: ownEnum(
        row.stoppedBy,
        ["none", "match-limit", "result-byte-limit"],
        "source_search result.stoppedBy",
      ),
    }),
  );
}
import {
  parseRevisionAnnotationV1,
  parseRevisionMetadataInputV1,
  type PendingRevisionMetadataV1,
  type RevisionAnnotationV1,
} from "@karst/authoring/project-history-metadata";

export {
  LIST_SOURCE_RESULT_SCHEMA_V3,
  READ_SOURCE_RESULT_SCHEMA_V3,
  SEARCH_SOURCE_RESULT_SCHEMA_V3,
} from "./authoring-results-v3.schemas.js";

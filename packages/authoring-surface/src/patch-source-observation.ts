/**
 * Pure source observation for the patch protocol (revision 2) and its revision-3
 * successor.
 *
 * The host contributes one immutable snapshot of the bytes to observe. This
 * module owns request decoding, paging, line slicing, search previews, and the
 * MCP result projection. It never receives a Session, a filesystem handle, or a
 * working-tree path.
 *
 * Filtering, paging, slicing, previews and byte bounding are identical for both
 * served revisions, so there is one set of projections rather than two. Exactly
 * three things differ, and one `SourceObservationBindingV1` carries all three:
 * the wire revision number, the head members a result reports, and how a
 * continuation cursor names its basis. The default binding reproduces revision 2
 * byte for byte.
 */

import {
  canonicalBytewiseCompare,
  isPortableLogicalPath,
} from "@karst/nf-transform/style-dependency";
import {
  decodeProjectSnapshotV3,
  encodeProjectSnapshotV3,
  type AcceptedSourceSnapshotV1,
  type ProjectSnapshotV3,
} from "@karst/authoring/project-authoring-wire";
import type {
  PendingRevisionMetadataV1,
  RevisionAnnotationV1,
} from "@karst/authoring/project-history-metadata";
import { sha256Hex } from "@karst/crypto";

import {
  PATCH_LIMITS_V1,
  matchingSourceFilesV1,
  type ListSourceRequestV1,
  type ListSourceResultV1,
  type PatchDiagnosticV1,
  type PatchHeadRefV1,
  type PatchMalformedReasonV1,
  type PatchResourceAxisV1,
  type PatchUnsupportedSourceReasonV1,
  type ReadSourceRequestV1,
  type ReadSourceRowV1,
  type ReadSourceResultV1,
  type SearchSourceRequestV1,
  type SearchSourceResultV1,
  type SourceObservationRefusedV1,
} from "./agent-protocol-patch";
import { jsonDomainMcpResultV1, type AuthoringDiagnosticV2 } from "./authoring-results-v2.js";
import type {
  AuthoringInvalidationV3,
  DraftHeadV3,
  DraftIdV3,
  SourceViewV3,
} from "./authoring-results-v3.js";
import type { ProtocolHost } from "./final-protocol-host.js";
import {
  ownSelectedReadSourceArgumentsV2,
  ownSelectedSearchSourceArgumentsV2,
} from "./patch-source-request-codecs-v2.js";
import {
  SOURCE_OBSERVATION_CURSOR_FORMAT_V3,
  decodeSourceObservationCursorV3,
  encodeSourceObservationCursorV3,
  type SourceObservationBasisV3,
} from "./source-authoring-requests-v3.js";

const ENCODER = new TextEncoder();
const FATAL_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const SOURCE_HASH = /^b3:[0-9a-f]{32}$/;

const OBSERVATION_TOOL_NAMES = Object.freeze([
  "source_list",
  "source_read",
  "source_search",
] as const);

export type PatchSourceObservationToolNameV1 = (typeof OBSERVATION_TOOL_NAMES)[number];

/** Structural MCP result required by `PATCH_MCP_RESULT_ENCODING_V1`. */
export interface PatchSourceObservationMcpResultV1 {
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
  readonly structuredContent: Readonly<Record<string, unknown>>;
}

export interface PatchSourceObservationToolsV1 {
  readonly source_list: (
    args: Record<string, unknown>,
  ) => Promise<PatchSourceObservationMcpResultV1>;
  readonly source_read: (
    args: Record<string, unknown>,
  ) => Promise<PatchSourceObservationMcpResultV1>;
  readonly source_search: (
    args: Record<string, unknown>,
  ) => Promise<PatchSourceObservationMcpResultV1>;
}

interface OwnedSourceFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly contentHash: `b3:${string}`;
}

interface SourceLine {
  readonly start: number;
  readonly contentEnd: number;
  readonly end: number;
  readonly text: string;
}

interface DecodedSourceFile extends OwnedSourceFile {
  readonly text: string;
  readonly lines: readonly SourceLine[];
}

/** The revision-2 continuation payload: one accepted snapshot, format 3. */
interface AcceptedCursorPayloadV2 {
  readonly revision: 3;
  readonly tool: PatchSourceObservationToolNameV1;
  readonly snapshot: string;
  readonly requestHash: string;
  readonly position: number;
}

/**
 * One decoded continuation, whichever wire format carried it. Revision 2's
 * format-3 payload names one accepted snapshot; revision 3's format-4 payload
 * names one accepted snapshot or one immutable draft revision.
 */
interface DecodedCursor {
  readonly encoded: string;
  readonly tool: PatchSourceObservationToolNameV1;
  readonly basis: SourceObservationBasisV3;
  readonly requestHash: string;
  readonly position: number;
}

/**
 * A revision-3 request adds exactly one member to its revision-2 grammar, and
 * it is the same member for all three tools.
 */
type ViewedRequest<T> = T & { readonly view?: SourceViewV3 };

type ObservationRequestV1 =
  | ViewedRequest<ListSourceRequestV1>
  | ViewedRequest<ReadSourceRequestV1>
  | ViewedRequest<SearchSourceRequestV1>;

interface DecodedObservationRequest<T> {
  readonly request: T;
  readonly cursor?: DecodedCursor;
}

interface DecodeSuccess<T> {
  readonly ok: true;
  readonly value: T;
}

/**
 * A decode failure is one diagnostic, not a framed result: the revision and
 * head members a refusal carries belong to the binding, which the caller holds.
 */
interface DecodeFailure {
  readonly ok: false;
  readonly diagnostic: PatchDiagnosticV1;
}

type DecodeResult<T> = DecodeSuccess<T> | DecodeFailure;

function decodeFailed(diagnostic: PatchDiagnosticV1): DecodeFailure {
  return { ok: false, diagnostic };
}

// ---------------------------------------------------------------------------
// The projection binding
// ---------------------------------------------------------------------------

/** The draft a revision-3 draft-view observation is bound to. */
export interface SourceObservationDraftIdentityV1 {
  readonly draftId: DraftIdV3;
  readonly head: DraftHeadV3;
}

/**
 * The one-shot working-draft invalidation notice. The host
 * owns both halves: whether a notice is outstanding, and the diagnostic that
 * reports it. This module only places them on a successful draft-view
 * result.
 */
export interface SourceObservationInvalidationNoticeV1 {
  readonly invalidation: AuthoringInvalidationV3;
  /**
   * Minted by the host that owns the draft. It is typed as the shared
   * authoring diagnostic rather than this module's exact revision-2 union: the
   * revision-3 result owner re-validates it against the registry before it
   * reaches the model.
   */
  readonly diagnostic: AuthoringDiagnosticV2;
}

/**
 * Everything a projection needs beyond the rows themselves. The
 * draft view carries `view` plus `draftHead` and forbids `acceptedHead`; the
 * accepted view is the reverse. No normalized-project id is reported for draft
 * source, which falls out of never projecting an accepted head there.
 */
export type SourceObservationBindingV1 =
  | Readonly<{ readonly protocolRevision: 2 }>
  | Readonly<{
      readonly protocolRevision: 3;
      readonly view: "accepted";
      readonly revisionAnnotation?: RevisionAnnotationV1;
    }>
  | Readonly<{
      readonly protocolRevision: 3;
      readonly view: "draft";
      /** Absent before a draft is bound, which is why a refusal may omit its head. */
      readonly draft?: SourceObservationDraftIdentityV1;
      readonly notice?: SourceObservationInvalidationNoticeV1;
      readonly pendingMetadata?: PendingRevisionMetadataV1;
    }>;

/** The default: revision 2 over one accepted snapshot, byte for byte as before. */
export const ACCEPTED_SNAPSHOT_OBSERVATION_BINDING_V2: SourceObservationBindingV1 = Object.freeze({
  protocolRevision: 2 as const,
});

function boundDraft(binding: SourceObservationBindingV1): SourceObservationDraftIdentityV1 {
  if (binding.protocolRevision !== 3 || binding.view !== "draft" || binding.draft === undefined) {
    throw new Error("a draft-view observation requires its bound draft identity");
  }
  return binding.draft;
}

/** What a continuation from this observation pins. */
function basisOf(
  binding: SourceObservationBindingV1,
  snapshot: AcceptedSourceSnapshotV1,
): SourceObservationBasisV3 {
  if (binding.protocolRevision === 2 || binding.view === "accepted") {
    return Object.freeze({ kind: "accepted" as const, snapshot: snapshotToken(snapshot.snapshot) });
  }
  const draft = boundDraft(binding);
  return Object.freeze({
    kind: "draft" as const,
    draftId: draft.draftId,
    revision: draft.head.revision,
  });
}

function sameBasis(left: SourceObservationBasisV3, right: SourceObservationBasisV3): boolean {
  if (left.kind === "accepted") {
    return right.kind === "accepted" && left.snapshot === right.snapshot;
  }
  return (
    right.kind === "draft" && left.draftId === right.draftId && left.revision === right.revision
  );
}

/** The head members a successful result carries. */
function successHead(
  binding: SourceObservationBindingV1,
  acceptedHead: PatchHeadRefV1,
): Record<string, unknown> {
  if (binding.protocolRevision === 2) return { acceptedHead };
  if (binding.view === "accepted")
    return {
      view: "accepted",
      acceptedHead,
      ...(binding.revisionAnnotation === undefined
        ? {}
        : { revisionAnnotation: binding.revisionAnnotation }),
    };
  const draft = boundDraft(binding);
  return {
    view: "draft",
    draftHead: draft.head,
    ...(binding.pendingMetadata === undefined ? {} : { pendingMetadata: binding.pendingMetadata }),
    ...(binding.notice === undefined ? {} : { invalidation: binding.notice.invalidation }),
  };
}

/**
 * The head members a refusal carries. The head is optional here and is
 * omitted rather than reported null; a refusal also
 * never carries the other view's head, and never the invalidation member.
 */
function refusalHead(
  binding: SourceObservationBindingV1,
  acceptedHead: PatchHeadRefV1 | undefined,
): Record<string, unknown> {
  if (binding.protocolRevision === 2) {
    return acceptedHead === undefined ? {} : { acceptedHead };
  }
  if (binding.view === "accepted") {
    return { view: "accepted", ...(acceptedHead === undefined ? {} : { acceptedHead }) };
  }
  return {
    view: "draft",
    ...(binding.draft === undefined ? {} : { draftHead: binding.draft.head }),
  };
}

/** The invalidation notice rides on the first successful draft observation. */
function noticeItems(binding: SourceObservationBindingV1): readonly PatchDiagnosticV1[] {
  return binding.protocolRevision === 3 && binding.view === "draft" && binding.notice !== undefined
    ? Object.freeze([binding.notice.diagnostic as unknown as PatchDiagnosticV1])
    : Object.freeze([]);
}

function successDiagnostics(binding: SourceObservationBindingV1): {
  readonly items: readonly PatchDiagnosticV1[];
  readonly omittedCount: number;
} {
  return Object.freeze({ items: noticeItems(binding), omittedCount: 0 });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

function utf8Bytes(value: string): number {
  return ENCODER.encode(value).byteLength;
}

function isBoundedHeadString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    isWellFormedUtf16(value) &&
    value.length > 0 &&
    utf8Bytes(value) <= PATCH_LIMITS_V1.acceptedHeadStringUtf8Bytes
  );
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  const accepted = new Set(allowed);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !accepted.has(key))
      return typeof key === "string" ? key : "symbol";
  }
  return undefined;
}

function malformed(
  component: "source_list" | "source_read" | "source_search",
  reason: PatchMalformedReasonV1,
  field?: string,
  index?: number,
): PatchDiagnosticV1 {
  // Unknown request keys are agent-controlled. Keep the repair payload bounded
  // even when a hostile key is used to trigger this diagnostic.
  const boundedField =
    field !== undefined && utf8Bytes(field) <= PATCH_LIMITS_V1.diagnosticRepairStringUtf8Bytes
      ? field
      : undefined;
  return Object.freeze({
    code: "KST_PATCH_REQUEST_INVALID" as const,
    fault: "user" as const,
    message: "patch observation request is malformed",
    repair: Object.freeze({
      id: "fix-patch-request" as const,
      params: Object.freeze({
        component,
        reason,
        ...(boundedField === undefined ? {} : { field: boundedField }),
        ...(index === undefined ? {} : { index }),
      }),
    }),
  });
}

function unsupported(path: string, reason: PatchUnsupportedSourceReasonV1): PatchDiagnosticV1 {
  return Object.freeze({
    code: "KST_SOURCE_PATH_CONFLICT" as const,
    fault: "user" as const,
    message: "source path is unsupported or unavailable",
    repair: Object.freeze({
      id: "choose-supported-source-path" as const,
      params: Object.freeze({ path, reason }),
    }),
  });
}

function resource(axis: PatchResourceAxisV1, limit: number, actual: number): PatchDiagnosticV1 {
  return Object.freeze({
    code: "KST_PATCH_REQUEST_TOO_LARGE" as const,
    fault: "user" as const,
    message: "patch observation resource limit exceeded",
    repair: Object.freeze({
      id: "reduce-patch-request" as const,
      params: Object.freeze({ axis, limit, actual }),
    }),
  });
}

function narrowRead(limit: number, estimated: number, selections: number): PatchDiagnosticV1 {
  return Object.freeze({
    code: "KST_SOURCE_READ_TOO_LARGE" as const,
    fault: "user" as const,
    message: "source read is too large; narrow the requested ranges",
    repair: Object.freeze({
      id: "narrow-source-read" as const,
      params: Object.freeze({ limit, estimated, selections }),
    }),
  });
}

type HeadDimension = "sessionId" | "walEpoch" | "seq" | "normalizedProjectId";

function stale(dimensions: readonly [HeadDimension, ...HeadDimension[]]): PatchDiagnosticV1 {
  return Object.freeze({
    code: "KST_PATCH_BASIS_STALE" as const,
    fault: "user" as const,
    message: "source observation continuation is no longer available",
    repair: Object.freeze({
      id: "refresh-patch-basis" as const,
      params: Object.freeze({
        dimensions: Object.freeze([...dimensions]) as readonly [HeadDimension, ...HeadDimension[]],
      }),
    }),
  });
}

function systemFault(
  reason: "record-invalid" | "basis-blob-unavailable" = "record-invalid",
): PatchDiagnosticV1 {
  return Object.freeze({
    code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN" as const,
    fault: "system" as const,
    message: "accepted source observation could not be projected",
    repair: Object.freeze({
      id: "reconcile-tool-invocation" as const,
      params: Object.freeze({ reason }),
    }),
  });
}

function refused(
  binding: SourceObservationBindingV1,
  diagnostic: PatchDiagnosticV1,
  acceptedHead?: PatchHeadRefV1,
  outcome: "refused" | "stale" = "refused",
): SourceObservationRefusedV1 {
  return Object.freeze({
    protocolRevision: binding.protocolRevision,
    outcome,
    ...refusalHead(binding, acceptedHead),
    diagnostics: Object.freeze({
      items: Object.freeze([diagnostic] as const),
      omittedCount: 0,
    }),
  }) as SourceObservationRefusedV1;
}

function headOf(snapshot: AcceptedSourceSnapshotV1): PatchHeadRefV1 {
  const carrier = isRecord(snapshot) && isRecord(snapshot.snapshot) ? snapshot.snapshot : undefined;
  const head = carrier !== undefined && isRecord(carrier.head) ? carrier.head : undefined;
  if (
    !isRecord(snapshot) ||
    snapshot.revision !== 1 ||
    head === undefined ||
    exactKeys(head, ["sessionId", "walEpoch", "seq", "projectId"]) !== undefined ||
    !isBoundedHeadString(head.sessionId) ||
    !isBoundedHeadString(head.walEpoch) ||
    !Number.isSafeInteger(head.seq) ||
    head.seq < 0 ||
    !isBoundedHeadString(head.projectId) ||
    !/^npr2_b3:[0-9a-f]{32}$/u.test(head.projectId)
  ) {
    throw new Error("malformed accepted source head");
  }
  return Object.freeze({
    sessionId: head.sessionId,
    walEpoch: head.walEpoch,
    seq: head.seq,
    normalizedProjectId: head.projectId as `npr2_b3:${string}`,
  });
}

function headForRefusal(
  snapshot: AcceptedSourceSnapshotV1 | null | undefined,
): PatchHeadRefV1 | undefined {
  if (snapshot == null) return undefined;
  try {
    return headOf(snapshot);
  } catch {
    return undefined;
  }
}

function isObservedPath(path: string): boolean {
  return (
    isPortableLogicalPath(path) &&
    (path.endsWith(".ts") ||
      path.endsWith(".tsx") ||
      (path.endsWith(".css") && !path.endsWith(".module.css")))
  );
}

function isPortablePathPrefix(prefix: string): boolean {
  if (prefix.length === 0) return true;
  const withoutSlash = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return isPortableLogicalPath(withoutSlash) && !prefix.includes("//");
}

function ownedFiles(snapshot: AcceptedSourceSnapshotV1): readonly OwnedSourceFile[] {
  const rows: OwnedSourceFile[] = [];
  const seen = new Set<string>();
  for (const file of snapshot.files) {
    if (
      typeof file.path !== "string" ||
      !isWellFormedUtf16(file.path) ||
      utf8Bytes(file.path) > PATCH_LIMITS_V1.pathUtf8Bytes ||
      !isPortableLogicalPath(file.path)
    ) {
      throw new Error("malformed accepted source row");
    }
    // The accepted source roster is the authority on selected kinds. A host that carries
    // another frozen graph kind is not widened by this adapter; it is simply not
    // addressable through the patch source observation seam.
    if (!isObservedPath(file.path)) continue;
    if (
      !(file.bytes instanceof Uint8Array) ||
      typeof file.contentHash !== "string" ||
      !SOURCE_HASH.test(file.contentHash) ||
      seen.has(file.path)
    ) {
      throw new Error("malformed accepted source row");
    }
    seen.add(file.path);
    rows.push(
      Object.freeze({
        path: file.path,
        bytes: Uint8Array.from(file.bytes),
        contentHash: file.contentHash,
      }),
    );
  }
  return Object.freeze(rows.sort((left, right) => canonicalBytewiseCompare(left.path, right.path)));
}

function sourceLines(text: string): readonly SourceLine[] {
  if (text.length === 0) return Object.freeze([]);
  const lines: SourceLine[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "\n") continue;
    const contentEnd = index > start && text[index - 1] === "\r" ? index - 1 : index;
    lines.push(
      Object.freeze({
        start,
        contentEnd,
        end: index + 1,
        text: text.slice(start, contentEnd),
      }),
    );
    start = index + 1;
  }
  if (start < text.length) {
    lines.push(
      Object.freeze({
        start,
        contentEnd: text.length,
        end: text.length,
        text: text.slice(start),
      }),
    );
  }
  return Object.freeze(lines);
}

function decodeFile(file: OwnedSourceFile): DecodedSourceFile {
  let text: string;
  try {
    text = FATAL_UTF8_DECODER.decode(file.bytes);
  } catch {
    throw new Error(`invalid UTF-8 in accepted source ${file.path}`);
  }
  return Object.freeze({ ...file, text, lines: sourceLines(text) });
}

function decodeFiles(files: readonly OwnedSourceFile[]): readonly DecodedSourceFile[] {
  return Object.freeze(files.map(decodeFile));
}

function decodeString(
  value: unknown,
  component: "source_list" | "source_read" | "source_search",
  field: string,
  index?: number,
): DecodeResult<string> {
  if (typeof value !== "string") {
    return decodeFailed(malformed(component, "request-shape", field, index));
  }
  if (!isWellFormedUtf16(value)) {
    return decodeFailed(malformed(component, "unpaired-surrogate", field, index));
  }
  return { ok: true, value };
}

function decodePath(
  value: unknown,
  component: "source_read" | "source_search",
  field: string,
  index?: number,
): DecodeResult<string> {
  const decoded = decodeString(value, component, field, index);
  if (!decoded.ok) return decoded;
  const bytes = utf8Bytes(decoded.value);
  if (bytes > PATCH_LIMITS_V1.pathUtf8Bytes) {
    return decodeFailed(resource("path-utf8-bytes", PATCH_LIMITS_V1.pathUtf8Bytes, bytes));
  }
  if (!isPortableLogicalPath(decoded.value)) {
    return decodeFailed(unsupported(decoded.value, "invalid-path"));
  }
  return decoded;
}

function decodePathPrefix(
  value: unknown,
  component: "source_list" | "source_search",
  field: string,
): DecodeResult<string> {
  const decoded = decodeString(value, component, field);
  if (!decoded.ok) return decoded;
  const prefix = decoded.value;
  const bytes = utf8Bytes(prefix);
  if (bytes > PATCH_LIMITS_V1.pathUtf8Bytes) {
    return decodeFailed(resource("path-utf8-bytes", PATCH_LIMITS_V1.pathUtf8Bytes, bytes));
  }
  if (!isPortablePathPrefix(prefix)) {
    return decodeFailed(unsupported(prefix, "invalid-path"));
  }
  return { ok: true, value: prefix };
}

function decodeLimit(
  value: unknown,
  fallback: number,
  maximum: number,
  component: "source_list" | "source_search",
  field: string,
): DecodeResult<number> {
  if (value === undefined) return { ok: true, value: fallback };
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    return decodeFailed(malformed(component, "request-shape", field));
  }
  return { ok: true, value };
}

function decodeCursor(
  value: unknown,
  component: PatchSourceObservationToolNameV1,
  binding: SourceObservationBindingV1,
): DecodeResult<DecodedCursor> {
  if (typeof value !== "string" || !isWellFormedUtf16(value)) {
    return decodeFailed(malformed(component, "cursor-shape", "cursor"));
  }
  if (utf8Bytes(value) > PATCH_LIMITS_V1.cursorUtf8Bytes || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return decodeFailed(malformed(component, "cursor-shape", "cursor"));
  }
  const payload = decodeCursorPayload(value, binding);
  if (payload === undefined) {
    return decodeFailed(malformed(component, "cursor-shape", "cursor"));
  }
  return { ok: true, value: Object.freeze({ encoded: value, ...payload }) };
}

/**
 * Under revision 3 the request grammar adds `view`, and only that. The member's
 * own value is owned before the binding is built, so the binding already says
 * which view this request selected.
 */
function requestKeys(
  binding: SourceObservationBindingV1,
  keys: readonly string[],
): readonly string[] {
  return binding.protocolRevision === 2 ? keys : [...keys, "view"];
}

function viewMember(binding: SourceObservationBindingV1): { readonly view?: SourceViewV3 } {
  return binding.protocolRevision === 2 ? {} : { view: binding.view };
}

function decodeListRequest(
  value: unknown,
  binding: SourceObservationBindingV1,
): DecodeResult<DecodedObservationRequest<ViewedRequest<ListSourceRequestV1>>> {
  if (!isRecord(value)) {
    return decodeFailed(malformed("source_list", "request-shape"));
  }
  const unknown = exactKeys(
    value,
    requestKeys(binding, ["pathPrefix", "match", "limit", "cursor"]),
  );
  if (unknown !== undefined) {
    return decodeFailed(malformed("source_list", "request-shape", unknown));
  }
  let pathPrefix: string | undefined;
  if (Object.hasOwn(value, "pathPrefix")) {
    const decoded = decodePathPrefix(value.pathPrefix, "source_list", "pathPrefix");
    if (!decoded.ok) return decoded;
    pathPrefix = decoded.value;
  }
  let match: string | undefined;
  if (Object.hasOwn(value, "match")) {
    const decoded = decodeString(value.match, "source_list", "match");
    if (!decoded.ok) return decoded;
    const bytes = utf8Bytes(decoded.value);
    if (bytes > PATCH_LIMITS_V1.pathUtf8Bytes)
      return decodeFailed(resource("path-utf8-bytes", PATCH_LIMITS_V1.pathUtf8Bytes, bytes));
    match = decoded.value;
  }
  const limit = decodeLimit(
    value.limit,
    PATCH_LIMITS_V1.listDefaultLimit,
    PATCH_LIMITS_V1.listMaximumLimit,
    "source_list",
    "limit",
  );
  if (!limit.ok) return limit;
  const cursor = Object.hasOwn(value, "cursor")
    ? decodeCursor(value.cursor, "source_list", binding)
    : undefined;
  if (cursor !== undefined && !cursor.ok) return cursor;
  return {
    ok: true,
    value: Object.freeze({
      request: Object.freeze({
        ...viewMember(binding),
        pathPrefix: pathPrefix ?? "",
        ...(match === undefined ? {} : { match }),
        limit: limit.value,
        ...(cursor === undefined ? {} : { cursor: cursor.value.encoded }),
      }),
      ...(cursor === undefined ? {} : { cursor: cursor.value }),
    }),
  };
}

function decodeReadRequest(
  value: unknown,
  binding: SourceObservationBindingV1,
): DecodeResult<DecodedObservationRequest<ViewedRequest<ReadSourceRequestV1>>> {
  if (!isRecord(value)) {
    return decodeFailed(malformed("source_read", "request-shape"));
  }
  const unknown = exactKeys(value, requestKeys(binding, ["selections", "cursor"]));
  if (unknown !== undefined) {
    return decodeFailed(malformed("source_read", "request-shape", unknown));
  }
  if (!Array.isArray(value.selections) || value.selections.length < 1) {
    return decodeFailed(malformed("source_read", "request-shape", "selections"));
  }
  if (value.selections.length > PATCH_LIMITS_V1.readSelections) {
    return decodeFailed(
      resource("read-selections", PATCH_LIMITS_V1.readSelections, value.selections.length),
    );
  }
  const selections: ReadSourceRequestV1["selections"][number][] = [];
  for (const [index, item] of value.selections.entries()) {
    if (!isRecord(item)) {
      return decodeFailed(malformed("source_read", "section-shape", "selections", index));
    }
    const itemUnknown = exactKeys(item, ["path", "startLine", "lineCount"]);
    if (itemUnknown !== undefined) {
      return decodeFailed(malformed("source_read", "section-shape", itemUnknown, index));
    }
    const path = decodePath(item.path, "source_read", "path", index);
    if (!path.ok) return path;
    const startLine = item.startLine === undefined ? 1 : item.startLine;
    if (typeof startLine !== "number" || !Number.isSafeInteger(startLine) || startLine < 1) {
      return decodeFailed(malformed("source_read", "request-shape", "startLine", index));
    }
    const lineCount =
      item.lineCount === undefined ? PATCH_LIMITS_V1.readDefaultLineCount : item.lineCount;
    if (typeof lineCount !== "number" || !Number.isSafeInteger(lineCount) || lineCount < 1) {
      return decodeFailed(malformed("source_read", "request-shape", "lineCount", index));
    }
    if (lineCount > PATCH_LIMITS_V1.readMaximumLineCount) {
      return decodeFailed(
        resource("read-line-count", PATCH_LIMITS_V1.readMaximumLineCount, lineCount),
      );
    }
    selections.push(Object.freeze({ path: path.value, startLine, lineCount }));
  }
  const cursor = Object.hasOwn(value, "cursor")
    ? decodeCursor(value.cursor, "source_read", binding)
    : undefined;
  if (cursor !== undefined && !cursor.ok) return cursor;
  const selected = ownSelectedReadSourceArgumentsV2({ selections });
  return {
    ok: true,
    value: Object.freeze({
      request: Object.freeze({
        ...viewMember(binding),
        selections: selected.selections,
        ...(cursor === undefined ? {} : { cursor: cursor.value.encoded }),
      }),
      ...(cursor === undefined ? {} : { cursor: cursor.value }),
    }),
  };
}

function decodeSearchRequest(
  value: unknown,
  binding: SourceObservationBindingV1,
): DecodeResult<DecodedObservationRequest<ViewedRequest<SearchSourceRequestV1>>> {
  if (!isRecord(value)) {
    return decodeFailed(malformed("source_search", "request-shape"));
  }
  const unknown = exactKeys(
    value,
    requestKeys(binding, ["query", "pathPrefix", "limit", "cursor"]),
  );
  if (unknown !== undefined) {
    return decodeFailed(malformed("source_search", "request-shape", unknown));
  }
  const query = decodeString(value.query, "source_search", "query");
  if (!query.ok) return query;
  if (query.value.length === 0) {
    return decodeFailed(malformed("source_search", "request-shape", "query"));
  }
  if (query.value.includes("\n") || query.value.includes("\r")) {
    return decodeFailed(malformed("source_search", "line-ending", "query"));
  }
  const queryBytes = utf8Bytes(query.value);
  if (queryBytes > PATCH_LIMITS_V1.searchQueryUtf8Bytes) {
    return decodeFailed(
      resource("search-query-utf8-bytes", PATCH_LIMITS_V1.searchQueryUtf8Bytes, queryBytes),
    );
  }
  let pathPrefix: string | undefined;
  if (Object.hasOwn(value, "pathPrefix")) {
    const decoded = decodePathPrefix(value.pathPrefix, "source_search", "pathPrefix");
    if (!decoded.ok) return decoded;
    pathPrefix = decoded.value;
  }
  const limit = decodeLimit(
    value.limit,
    PATCH_LIMITS_V1.searchDefaultLimit,
    PATCH_LIMITS_V1.searchMaximumLimit,
    "source_search",
    "limit",
  );
  if (!limit.ok) return limit;
  const cursor = Object.hasOwn(value, "cursor")
    ? decodeCursor(value.cursor, "source_search", binding)
    : undefined;
  if (cursor !== undefined && !cursor.ok) return cursor;
  const selected = ownSelectedSearchSourceArgumentsV2({
    query: query.value,
    pathPrefix: pathPrefix ?? "",
    limit: limit.value,
  });
  return {
    ok: true,
    value: Object.freeze({
      request: Object.freeze({
        ...viewMember(binding),
        ...selected,
        ...(cursor === undefined ? {} : { cursor: cursor.value.encoded }),
      }),
      ...(cursor === undefined ? {} : { cursor: cursor.value }),
    }),
  };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function mcpStructuralBytesForText(text: string): number {
  return utf8Bytes(`{"content":[{"type":"text","text":${JSON.stringify(text)}}]}`);
}

function structuralBytes(value: unknown): number {
  const text = canonicalJson(value);
  return mcpStructuralBytesForText(text);
}

function mcpResultForText(text: string): PatchSourceObservationMcpResultV1 {
  return jsonDomainMcpResultV1(JSON.parse(text));
}

function overflowRefusal(
  binding: SourceObservationBindingV1,
  actual: number,
  acceptedHead?: PatchHeadRefV1,
): SourceObservationRefusedV1 {
  const diagnostic = resource(
    "source-result-utf8-bytes",
    PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes,
    actual,
  );
  const withHead = refused(binding, diagnostic, acceptedHead);
  if (structuralBytes(withHead) > PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes) {
    // A captured head has already passed the 256-byte field contract, so this
    // branch is unreachable for a valid snapshot. Preserve the identity even
    // on the defensive system arm; dropping it would make the refusal
    // indistinguishable from a pre-capture failure.
    const fallback = refused(binding, systemFault(), acceptedHead);
    if (structuralBytes(fallback) > PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes) {
      throw new Error("accepted head cannot fit the bounded observation result");
    }
    return fallback;
  }
  return withHead;
}

function boundedObservationResult<
  T extends ListSourceResultV1 | ReadSourceResultV1 | SearchSourceResultV1,
>(value: T, binding: SourceObservationBindingV1, acceptedHead?: PatchHeadRefV1): T {
  const actual = structuralBytes(value);
  return actual <= PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes
    ? value
    : (overflowRefusal(binding, actual, acceptedHead) as T);
}

function toMcpResult(
  value: unknown,
  binding: SourceObservationBindingV1,
  acceptedHead?: PatchHeadRefV1,
): PatchSourceObservationMcpResultV1 {
  const text = canonicalJson(value);
  const actual = mcpStructuralBytesForText(text);
  if (actual <= PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes) {
    return mcpResultForText(text);
  }
  const fallback = overflowRefusal(binding, actual, acceptedHead);
  return mcpResultForText(canonicalJson(fallback));
}

function cursorFor(payload: AcceptedCursorPayloadV2): string {
  const encoded = Buffer.from(canonicalJson(payload), "utf8").toString("base64url");
  if (utf8Bytes(encoded) > PATCH_LIMITS_V1.cursorUtf8Bytes) throw new Error("cursor exceeds bound");
  return encoded;
}

/**
 * Encode one continuation in the wire format this binding's revision owns.
 * Revision 2 keeps its private format-3 payload; revision 3 uses the shared
 * format-4 payload, which is the only one that can name a draft revision.
 */
function encodeContinuation(
  binding: SourceObservationBindingV1,
  tool: PatchSourceObservationToolNameV1,
  basis: SourceObservationBasisV3,
  hash: string,
  position: number,
): string {
  if (binding.protocolRevision === 2) {
    if (basis.kind !== "accepted") throw new Error("revision 2 pins one accepted snapshot");
    return cursorFor({ revision: 3, tool, snapshot: basis.snapshot, requestHash: hash, position });
  }
  return encodeSourceObservationCursorV3({
    format: SOURCE_OBSERVATION_CURSOR_FORMAT_V3,
    tool,
    view: binding.view,
    basis,
    requestHash: hash,
    position,
  });
}

function requestHash(request: ObservationRequestV1): string {
  const { cursor: _cursor, ...basis } = request;
  return sha256Hex(canonicalJson(basis));
}

function snapshotToken(snapshot: ProjectSnapshotV3): string {
  return Buffer.from(encodeProjectSnapshotV3(snapshot)).toString("base64url");
}

function snapshotFromCursor(cursor: DecodedCursor): ProjectSnapshotV3 {
  if (cursor.basis.kind !== "accepted") {
    throw new Error("a draft continuation names no accepted snapshot");
  }
  return decodeProjectSnapshotV3(Uint8Array.from(Buffer.from(cursor.basis.snapshot, "base64url")));
}

function cursorMatches(
  cursor: DecodedCursor,
  tool: PatchSourceObservationToolNameV1,
  basis: SourceObservationBasisV3,
  request: ObservationRequestV1,
): boolean {
  return (
    cursor.tool === tool &&
    sameBasis(cursor.basis, basis) &&
    cursor.requestHash === requestHash(request)
  );
}

function cursorRequestMatches(
  cursor: DecodedCursor,
  tool: PatchSourceObservationToolNameV1,
  request: ObservationRequestV1,
): boolean {
  return cursor.tool === tool && cursor.requestHash === requestHash(request);
}

function differingHeadDimensions(
  expected: PatchHeadRefV1,
  actual: PatchHeadRefV1,
): readonly HeadDimension[] {
  return (["sessionId", "walEpoch", "seq", "normalizedProjectId"] as const).filter(
    (dimension) => expected[dimension] !== actual[dimension],
  );
}

function cursorHead(cursor: DecodedCursor): PatchHeadRefV1 {
  return headOf(
    Object.freeze({
      revision: 1 as const,
      snapshot: snapshotFromCursor(cursor),
      files: Object.freeze([]),
    }),
  );
}

function staleForUnavailableCursor(
  cursor: DecodedCursor,
  current: AcceptedSourceSnapshotV1 | undefined,
  binding: SourceObservationBindingV1,
): SourceObservationRefusedV1 {
  if (current === undefined) {
    return refused(binding, systemFault("basis-blob-unavailable"), undefined, "stale");
  }
  const actual = headOf(current);
  // A draft continuation pins one immutable draft revision, not a head, so no
  // head dimension says what moved: the pinned page is simply gone, and the
  // result reports the current draft head instead.
  const dimensions =
    cursor.basis.kind === "accepted" ? differingHeadDimensions(cursorHead(cursor), actual) : [];
  return dimensions.length === 0
    ? refused(binding, systemFault("basis-blob-unavailable"), actual, "stale")
    : refused(
        binding,
        stale(dimensions as readonly [HeadDimension, ...HeadDimension[]]),
        actual,
        "stale",
      );
}

type DecodedCursorPayload = Omit<DecodedCursor, "encoded">;

function decodeCursorPayload(
  cursor: string,
  binding: SourceObservationBindingV1,
): DecodedCursorPayload | undefined {
  try {
    if (
      !isWellFormedUtf16(cursor) ||
      utf8Bytes(cursor) > PATCH_LIMITS_V1.cursorUtf8Bytes ||
      !/^[A-Za-z0-9_-]+$/.test(cursor)
    )
      return undefined;
    if (binding.protocolRevision === 3) {
      const payload = decodeSourceObservationCursorV3(cursor);
      // A continuation repeats its view. The basis codec already binds view to
      // basis kind, so a cursor for the other view is simply not this request's.
      if (payload === undefined || payload.view !== binding.view) return undefined;
      return Object.freeze({
        tool: payload.tool,
        basis: payload.basis,
        requestHash: payload.requestHash,
        position: payload.position,
      });
    }
    const bytes = Uint8Array.from(Buffer.from(cursor, "base64url"));
    if (Buffer.from(bytes).toString("base64url") !== cursor) return undefined;
    const value: unknown = JSON.parse(FATAL_UTF8_DECODER.decode(bytes));
    if (
      !isRecord(value) ||
      exactKeys(value, ["revision", "tool", "snapshot", "requestHash", "position"]) !== undefined
    ) {
      return undefined;
    }
    const tool = value.tool as PatchSourceObservationToolNameV1;
    if (
      value.revision !== 3 ||
      !OBSERVATION_TOOL_NAMES.includes(tool) ||
      typeof value.snapshot !== "string" ||
      !/^[A-Za-z0-9_-]+$/u.test(value.snapshot) ||
      Buffer.from(Buffer.from(value.snapshot, "base64url")).toString("base64url") !==
        value.snapshot ||
      typeof value.requestHash !== "string" ||
      !/^[0-9a-f]{64}$/u.test(value.requestHash) ||
      typeof value.position !== "number" ||
      !Number.isSafeInteger(value.position) ||
      value.position < 0
    ) {
      return undefined;
    }
    decodeProjectSnapshotV3(Uint8Array.from(Buffer.from(value.snapshot, "base64url")));
    return Object.freeze({
      tool,
      basis: Object.freeze({ kind: "accepted" as const, snapshot: value.snapshot }),
      requestHash: value.requestHash,
      position: value.position,
    });
  } catch {
    return undefined;
  }
}

function listRows(files: readonly DecodedSourceFile[]): readonly {
  readonly path: string;
  readonly utf8Bytes: number;
  readonly logicalLines: number;
  readonly contentHash: `b3:${string}`;
}[] {
  return Object.freeze(
    files.map((file) =>
      Object.freeze({
        path: file.path,
        utf8Bytes: file.bytes.byteLength,
        logicalLines: file.lines.length,
        contentHash: file.contentHash,
      }),
    ),
  );
}

/** Project one list request after its cursor has been closed and decoded. */
function projectListSourceFromDecodedRequest(
  snapshot: AcceptedSourceSnapshotV1,
  request: ViewedRequest<ListSourceRequestV1>,
  cursor: DecodedCursor | undefined,
  binding: SourceObservationBindingV1,
): ListSourceResultV1 {
  const acceptedHead = headOf(snapshot);
  const basis = basisOf(binding, snapshot);
  const normalized = Object.freeze({
    ...viewMember(binding),
    pathPrefix: request.pathPrefix ?? "",
    ...(request.match === undefined ? {} : { match: request.match }),
    limit: request.limit ?? PATCH_LIMITS_V1.listDefaultLimit,
    ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
  });
  if (cursor !== undefined && !cursorMatches(cursor, "source_list", basis, normalized)) {
    const basisMismatch = !sameBasis(cursor.basis, basis);
    return boundedObservationResult(
      basisMismatch
        ? staleForUnavailableCursor(cursor, snapshot, binding)
        : refused(binding, malformed("source_list", "cursor-shape", "cursor"), acceptedHead),
      binding,
      acceptedHead,
    );
  }
  const filtered = matchingSourceFilesV1(
    decodeFiles(ownedFiles(snapshot)).filter((file) => file.path.startsWith(normalized.pathPrefix)),
    request.match,
  );
  const limit = request.limit ?? PATCH_LIMITS_V1.listDefaultLimit;
  const selected: ReturnType<typeof listRows>[number][] = [];
  const metadata = listRows(filtered);
  const first = cursor === undefined ? 0 : cursor.position;
  if (cursor !== undefined && first >= metadata.length) {
    return refused(binding, malformed("source_list", "cursor-shape", "cursor"), acceptedHead);
  }
  const continuation = (position: number) =>
    encodeContinuation(binding, "source_list", basis, requestHash(normalized), position);
  for (let index = first; index < metadata.length; index += 1) {
    if (selected.length >= limit) break;
    const nextIndex = index + 1 < metadata.length ? index + 1 : null;
    const nextCursor = nextIndex === null ? null : continuation(nextIndex);
    const candidate = Object.freeze({
      protocolRevision: binding.protocolRevision,
      outcome: "listed" as const,
      ...successHead(binding, acceptedHead),
      files: Object.freeze([...selected, metadata[index]!]),
      diagnostics: successDiagnostics(binding),
      nextCursor,
    }) as ListSourceResultV1;
    if (structuralBytes(candidate) > PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes) {
      if (selected.length === 0) {
        return boundedObservationResult(
          refused(
            binding,
            resource(
              "source-result-utf8-bytes",
              PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes,
              structuralBytes(candidate),
            ),
            acceptedHead,
          ),
          binding,
          acceptedHead,
        );
      }
      const nextCursor = continuation(index);
      const paged = Object.freeze({
        protocolRevision: binding.protocolRevision,
        outcome: "listed" as const,
        ...successHead(binding, acceptedHead),
        files: Object.freeze(selected),
        diagnostics: successDiagnostics(binding),
        nextCursor,
      }) as ListSourceResultV1;
      if (structuralBytes(paged) > PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes) {
        return boundedObservationResult(
          refused(
            binding,
            resource(
              "source-result-utf8-bytes",
              PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes,
              structuralBytes(paged),
            ),
            acceptedHead,
          ),
          binding,
          acceptedHead,
        );
      }
      return paged;
    }
    selected.push(metadata[index]!);
    if (selected.length >= limit) return candidate;
  }
  const result = Object.freeze({
    protocolRevision: binding.protocolRevision,
    outcome: "listed" as const,
    ...successHead(binding, acceptedHead),
    files: Object.freeze(selected),
    diagnostics: successDiagnostics(binding),
    nextCursor: null,
  }) as ListSourceResultV1;
  if (structuralBytes(result) > PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes) {
    return boundedObservationResult(result, binding, acceptedHead);
  }
  return result;
}

/** Project one list request from one already captured snapshot of the bound view. */
export function listSourceFromAcceptedSnapshotV1(
  snapshot: AcceptedSourceSnapshotV1,
  request: ViewedRequest<ListSourceRequestV1>,
  binding: SourceObservationBindingV1 = ACCEPTED_SNAPSHOT_OBSERVATION_BINDING_V2,
): ListSourceResultV1 {
  const cursor =
    request.cursor === undefined ? undefined : decodeCursor(request.cursor, "source_list", binding);
  if (cursor !== undefined && !cursor.ok) {
    return boundedObservationResult(refused(binding, cursor.diagnostic), binding);
  }
  return projectListSourceFromDecodedRequest(
    snapshot,
    request,
    cursor === undefined ? undefined : cursor.value,
    binding,
  );
}

/** Project one read request from one already captured snapshot of the bound view. */
export function readSourceFromAcceptedSnapshotV1(
  snapshot: AcceptedSourceSnapshotV1,
  request: ViewedRequest<ReadSourceRequestV1>,
  binding: SourceObservationBindingV1 = ACCEPTED_SNAPSHOT_OBSERVATION_BINDING_V2,
): ReadSourceResultV1 {
  const acceptedHead = headOf(snapshot);
  const basis = basisOf(binding, snapshot);
  const normalized = Object.freeze({
    ...viewMember(binding),
    selections: Object.freeze(
      request.selections.map((selection) =>
        Object.freeze({
          path: selection.path,
          startLine: selection.startLine ?? 1,
          lineCount: selection.lineCount ?? PATCH_LIMITS_V1.readDefaultLineCount,
        }),
      ),
    ),
    ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
  });
  const decodedCursor =
    request.cursor === undefined ? undefined : decodeCursor(request.cursor, "source_read", binding);
  if (decodedCursor !== undefined && !decodedCursor.ok) {
    return refused(binding, decodedCursor.diagnostic);
  }
  const cursor = decodedCursor?.value;
  if (cursor !== undefined && !cursorMatches(cursor, "source_read", basis, normalized)) {
    return !sameBasis(cursor.basis, basis)
      ? staleForUnavailableCursor(cursor, snapshot, binding)
      : refused(binding, malformed("source_read", "cursor-shape", "cursor"), acceptedHead);
  }
  const firstSelection = cursor === undefined ? 0 : cursor.position;
  if (typeof firstSelection !== "number" || firstSelection >= normalized.selections.length) {
    return refused(binding, malformed("source_read", "cursor-shape", "cursor"), acceptedHead);
  }
  const files = new Map(
    decodeFiles(ownedFiles(snapshot)).map((file) => [file.path, file] as const),
  );
  const rows: ReadSourceRowV1[] = [];
  for (
    let selectionIndex = firstSelection;
    selectionIndex < normalized.selections.length;
    selectionIndex += 1
  ) {
    const selection = normalized.selections[selectionIndex]!;
    const file = files.get(selection.path);
    if (file === undefined) {
      return boundedObservationResult(
        refused(binding, unsupported(selection.path, "missing-source"), acceptedHead),
        binding,
        acceptedHead,
      );
    }
    const startLine = selection.startLine ?? 1;
    const lineCount = selection.lineCount ?? PATCH_LIMITS_V1.readDefaultLineCount;
    const first = startLine - 1;
    const last = Math.min(file.lines.length, first + lineCount);
    const text =
      first >= file.lines.length
        ? ""
        : file.text.slice(file.lines[first]!.start, file.lines[last - 1]!.end);
    const row = Object.freeze({
      path: file.path,
      startLine,
      endLine: first >= file.lines.length ? startLine - 1 : last,
      endOfFile: last >= file.lines.length,
      text,
      contentHash: file.contentHash,
    });
    const nextIndex = selectionIndex + 1;
    const continuation = (position: number) =>
      encodeContinuation(binding, "source_read", basis, requestHash(normalized), position);
    const nextCursor = nextIndex < normalized.selections.length ? continuation(nextIndex) : null;
    const candidate = Object.freeze({
      protocolRevision: binding.protocolRevision,
      outcome: "read" as const,
      ...successHead(binding, acceptedHead),
      rows: Object.freeze([...rows, row]),
      diagnostics: successDiagnostics(binding),
      nextCursor,
    }) as ReadSourceResultV1;
    const estimated = structuralBytes(candidate);
    if (estimated > PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes) {
      if (rows.length === 0) {
        return refused(
          binding,
          narrowRead(PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes, estimated, 1),
          acceptedHead,
        );
      }
      return Object.freeze({
        protocolRevision: binding.protocolRevision,
        outcome: "read" as const,
        ...successHead(binding, acceptedHead),
        rows: Object.freeze(rows),
        diagnostics: successDiagnostics(binding),
        nextCursor: continuation(selectionIndex),
      }) as ReadSourceResultV1;
    }
    rows.push(row);
  }
  return Object.freeze({
    protocolRevision: binding.protocolRevision,
    outcome: "read" as const,
    ...successHead(binding, acceptedHead),
    rows: Object.freeze(rows),
    diagnostics: successDiagnostics(binding),
    nextCursor: null,
  }) as ReadSourceResultV1;
}

function scalarPrevious(text: string, index: number): number {
  const previous = index - 1;
  if (previous < 0) return 0;
  const code = text.charCodeAt(previous);
  return code >= 0xdc00 && code <= 0xdfff && previous > 0 ? previous - 1 : previous;
}

function scalarNext(text: string, index: number): number {
  if (index >= text.length) return text.length;
  const code = text.charCodeAt(index);
  return code >= 0xd800 && code <= 0xdbff && index + 1 < text.length ? index + 2 : index + 1;
}

export function sourceSearchPreviewV1(
  lineText: string,
  query: string,
  matchStart: number,
): {
  readonly text: string;
  readonly startColumn: number;
  readonly endColumn: number;
  readonly completeLine: boolean;
} {
  const lineBytes = utf8Bytes(lineText);
  const matchEnd = matchStart + query.length;
  if (lineBytes <= PATCH_LIMITS_V1.searchPreviewUtf8Bytes) {
    return Object.freeze({
      text: lineText,
      startColumn: 1,
      endColumn: lineText.length + 1,
      completeLine: true,
    });
  }
  const matchBytes = utf8Bytes(query);
  if (matchBytes > PATCH_LIMITS_V1.searchPreviewUtf8Bytes)
    throw new Error("search match exceeds preview bound");
  const available = PATCH_LIMITS_V1.searchPreviewUtf8Bytes - matchBytes;
  const beforeBudget = Math.floor(available / 2);
  const afterBudget = available - beforeBudget;
  let start = matchStart;
  let beforeBytes = 0;
  while (start > 0) {
    const previous = scalarPrevious(lineText, start);
    const segmentBytes = utf8Bytes(lineText.slice(previous, start));
    if (beforeBytes + segmentBytes > beforeBudget) break;
    beforeBytes += segmentBytes;
    start = previous;
  }
  let end = matchEnd;
  let afterBytes = 0;
  const expandedAfterBudget = afterBudget + (beforeBudget - beforeBytes);
  while (end < lineText.length) {
    const next = scalarNext(lineText, end);
    const segmentBytes = utf8Bytes(lineText.slice(end, next));
    if (afterBytes + segmentBytes > expandedAfterBudget) break;
    afterBytes += segmentBytes;
    end = next;
  }
  return Object.freeze({
    text: lineText.slice(start, end),
    startColumn: start + 1,
    endColumn: end + 1,
    completeLine: false,
  });
}

/** Project one search request from one already captured snapshot of the bound view. */
export function searchSourceFromAcceptedSnapshotV1(
  snapshot: AcceptedSourceSnapshotV1,
  request: ViewedRequest<SearchSourceRequestV1>,
  binding: SourceObservationBindingV1 = ACCEPTED_SNAPSHOT_OBSERVATION_BINDING_V2,
): SearchSourceResultV1 {
  const acceptedHead = headOf(snapshot);
  const basis = basisOf(binding, snapshot);
  const normalized = Object.freeze({
    ...viewMember(binding),
    query: request.query,
    pathPrefix: request.pathPrefix ?? "",
    limit: request.limit ?? PATCH_LIMITS_V1.searchDefaultLimit,
    ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
  });
  const decodedCursor =
    request.cursor === undefined
      ? undefined
      : decodeCursor(request.cursor, "source_search", binding);
  if (decodedCursor !== undefined && !decodedCursor.ok) {
    return refused(binding, decodedCursor.diagnostic);
  }
  const cursor = decodedCursor?.value;
  if (cursor !== undefined && !cursorMatches(cursor, "source_search", basis, normalized)) {
    return !sameBasis(cursor.basis, basis)
      ? staleForUnavailableCursor(cursor, snapshot, binding)
      : refused(binding, malformed("source_search", "cursor-shape", "cursor"), acceptedHead);
  }
  const files = decodeFiles(ownedFiles(snapshot));
  const matches: {
    readonly path: string;
    readonly line: number;
    readonly column: number;
    readonly endColumn: number;
    readonly contentHash: `b3:${string}`;
    readonly preview: ReturnType<typeof sourceSearchPreviewV1>;
  }[] = [];
  const firstMatch = cursor === undefined ? 0 : cursor.position;
  if (typeof firstMatch !== "number") {
    return refused(binding, malformed("source_search", "cursor-shape", "cursor"), acceptedHead);
  }
  const continuation = (position: number) =>
    encodeContinuation(binding, "source_search", basis, requestHash(normalized), position);
  const result = (
    stoppedBy: "none" | "match-limit" | "result-byte-limit",
    nextCursor: string | null,
  ): SearchSourceResultV1 =>
    Object.freeze({
      protocolRevision: binding.protocolRevision,
      outcome: "searched" as const,
      ...successHead(binding, acceptedHead),
      matches: Object.freeze(matches),
      stoppedBy,
      diagnostics: successDiagnostics(binding),
      nextCursor,
    }) as SearchSourceResultV1;
  let seen = 0;
  for (const file of files) {
    if (!file.path.startsWith(normalized.pathPrefix)) continue;
    for (const [lineIndex, line] of file.lines.entries()) {
      let offset = 0;
      while (offset <= line.text.length) {
        const found = line.text.indexOf(request.query, offset);
        if (found < 0) break;
        if (seen < firstMatch) {
          seen += 1;
          offset = found + 1;
          continue;
        }
        if (matches.length >= normalized.limit) {
          return result("match-limit", continuation(seen));
        }
        const match = Object.freeze({
          path: file.path,
          line: lineIndex + 1,
          column: found + 1,
          endColumn: found + request.query.length + 1,
          contentHash: file.contentHash,
          preview: sourceSearchPreviewV1(line.text, request.query, found),
        });
        const candidate = Object.freeze({
          protocolRevision: binding.protocolRevision,
          outcome: "searched" as const,
          ...successHead(binding, acceptedHead),
          matches: Object.freeze([...matches, match]),
          stoppedBy: "result-byte-limit" as const,
          diagnostics: successDiagnostics(binding),
          nextCursor: continuation(seen + 1),
        });
        if (structuralBytes(candidate) > PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes) {
          if (matches.length === 0) {
            return overflowRefusal(binding, structuralBytes(candidate), acceptedHead);
          }
          return result("result-byte-limit", continuation(seen));
        }
        matches.push(match);
        seen += 1;
        offset = found + 1;
      }
    }
  }
  if (cursor !== undefined && seen <= firstMatch) {
    return refused(binding, malformed("source_search", "cursor-shape", "cursor"), acceptedHead);
  }
  return result("none", null);
}

/** Build the three read-only patch observation handlers over one ProtocolHost. */
export function createPatchSourceObservationToolsV1(
  host: ProtocolHost,
): PatchSourceObservationToolsV1 {
  if (host.acceptedSource === undefined) {
    throw new TypeError("Patch source observation requires accepted-source authority");
  }
  const readAcceptedSource = host.acceptedSource;
  const acceptedSnapshot = async (
    cursor: DecodedCursor | undefined,
  ): Promise<AcceptedSourceSnapshotV1 | null> => {
    const snapshot = await readAcceptedSource(
      cursor === undefined ? undefined : snapshotFromCursor(cursor),
    );
    if (snapshot === null) return null;
    headOf(snapshot);
    snapshotToken(snapshot.snapshot);
    return snapshot;
  };
  const binding = ACCEPTED_SNAPSHOT_OBSERVATION_BINDING_V2;
  const unavailableContinuation = async (
    cursor: DecodedCursor,
  ): Promise<SourceObservationRefusedV1> => {
    try {
      const current = await acceptedSnapshot(undefined);
      return staleForUnavailableCursor(cursor, current ?? undefined, binding);
    } catch {
      return refused(binding, systemFault("record-invalid"), undefined, "stale");
    }
  };

  const tools: PatchSourceObservationToolsV1 = {
    async source_list(args) {
      const decoded = decodeListRequest(args, binding);
      if (!decoded.ok) return toMcpResult(refused(binding, decoded.diagnostic), binding);
      if (
        decoded.value.cursor !== undefined &&
        !cursorRequestMatches(decoded.value.cursor, "source_list", decoded.value.request)
      ) {
        return toMcpResult(
          refused(binding, malformed("source_list", "cursor-shape", "cursor")),
          binding,
        );
      }
      let snapshot: AcceptedSourceSnapshotV1 | null | undefined;
      try {
        snapshot = await acceptedSnapshot(decoded.value.cursor);
        if (snapshot === null) {
          return toMcpResult(
            decoded.value.cursor === undefined
              ? refused(binding, systemFault())
              : await unavailableContinuation(decoded.value.cursor),
            binding,
          );
        }
        return toMcpResult(
          projectListSourceFromDecodedRequest(
            snapshot,
            decoded.value.request,
            decoded.value.cursor,
            binding,
          ),
          binding,
          headForRefusal(snapshot),
        );
      } catch {
        return toMcpResult(
          refused(binding, systemFault(), headForRefusal(snapshot)),
          binding,
          headForRefusal(snapshot),
        );
      }
    },
    async source_read(args) {
      const decoded = decodeReadRequest(args, binding);
      if (!decoded.ok) return toMcpResult(refused(binding, decoded.diagnostic), binding);
      if (
        decoded.value.cursor !== undefined &&
        !cursorRequestMatches(decoded.value.cursor, "source_read", decoded.value.request)
      ) {
        return toMcpResult(
          refused(binding, malformed("source_read", "cursor-shape", "cursor")),
          binding,
        );
      }
      let snapshot: AcceptedSourceSnapshotV1 | null | undefined;
      try {
        snapshot = await acceptedSnapshot(decoded.value.cursor);
        if (snapshot === null) {
          return toMcpResult(
            decoded.value.cursor === undefined
              ? refused(binding, systemFault())
              : await unavailableContinuation(decoded.value.cursor),
            binding,
          );
        }
        return toMcpResult(
          readSourceFromAcceptedSnapshotV1(snapshot, decoded.value.request, binding),
          binding,
          headForRefusal(snapshot),
        );
      } catch {
        return toMcpResult(
          refused(binding, systemFault(), headForRefusal(snapshot)),
          binding,
          headForRefusal(snapshot),
        );
      }
    },
    async source_search(args) {
      const decoded = decodeSearchRequest(args, binding);
      if (!decoded.ok) return toMcpResult(refused(binding, decoded.diagnostic), binding);
      if (
        decoded.value.cursor !== undefined &&
        !cursorRequestMatches(decoded.value.cursor, "source_search", decoded.value.request)
      ) {
        return toMcpResult(
          refused(binding, malformed("source_search", "cursor-shape", "cursor")),
          binding,
        );
      }
      let snapshot: AcceptedSourceSnapshotV1 | null | undefined;
      try {
        snapshot = await acceptedSnapshot(decoded.value.cursor);
        if (snapshot === null) {
          return toMcpResult(
            decoded.value.cursor === undefined
              ? refused(binding, systemFault())
              : await unavailableContinuation(decoded.value.cursor),
            binding,
          );
        }
        return toMcpResult(
          searchSourceFromAcceptedSnapshotV1(snapshot, decoded.value.request, binding),
          binding,
          headForRefusal(snapshot),
        );
      } catch {
        return toMcpResult(
          refused(binding, systemFault(), headForRefusal(snapshot)),
          binding,
          headForRefusal(snapshot),
        );
      }
    },
  };
  return Object.freeze(tools);
}

/**
 * The revision-3 half needs the same decoding, the same cursor identity check
 * and the same projections; only the binding differs. This is the seam its tool
 * surface reuses, so there is one decoder and one projection per tool.
 */
export interface SourceObservationProjectionV1 {
  decode(
    value: unknown,
    binding: SourceObservationBindingV1,
  ): DecodeResult<DecodedObservationRequest<ObservationRequestV1>>;
  project(
    snapshot: AcceptedSourceSnapshotV1,
    decoded: DecodedObservationRequest<ObservationRequestV1>,
    binding: SourceObservationBindingV1,
  ): ListSourceResultV1 | ReadSourceResultV1 | SearchSourceResultV1;
}

export const SOURCE_OBSERVATION_PROJECTIONS_V1: Readonly<
  Record<PatchSourceObservationToolNameV1, SourceObservationProjectionV1>
> = Object.freeze({
  source_list: Object.freeze<SourceObservationProjectionV1>({
    decode: decodeListRequest,
    project: (snapshot, decoded, binding) =>
      projectListSourceFromDecodedRequest(
        snapshot,
        decoded.request as ViewedRequest<ListSourceRequestV1>,
        decoded.cursor,
        binding,
      ),
  }),
  source_read: Object.freeze<SourceObservationProjectionV1>({
    decode: decodeReadRequest,
    project: (snapshot, decoded, binding) =>
      readSourceFromAcceptedSnapshotV1(
        snapshot,
        decoded.request as ViewedRequest<ReadSourceRequestV1>,
        binding,
      ),
  }),
  source_search: Object.freeze<SourceObservationProjectionV1>({
    decode: decodeSearchRequest,
    project: (snapshot, decoded, binding) =>
      searchSourceFromAcceptedSnapshotV1(
        snapshot,
        decoded.request as ViewedRequest<SearchSourceRequestV1>,
        binding,
      ),
  }),
});

export {
  cursorRequestMatches as sourceObservationCursorMatchesRequestV1,
  malformed as sourceObservationMalformedDiagnosticV1,
  refused as refusedSourceObservationV1,
  staleForUnavailableCursor as staleSourceObservationContinuationV1,
  systemFault as sourceObservationSystemFaultV1,
  toMcpResult as sourceObservationMcpResultV1,
};
export type {
  DecodedCursor as SourceObservationDecodedCursorV1,
  DecodedObservationRequest as SourceObservationDecodedRequestV1,
  ObservationRequestV1 as SourceObservationRequestV1,
};

export { OBSERVATION_TOOL_NAMES as PATCH_SOURCE_OBSERVATION_TOOL_NAMES_V1 };
export { isObservedPath as isPatchObservedSourcePathV1 };

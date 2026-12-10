/** Pure revision annotation, milestone, and viewing contracts. */

import { isCanonicalId } from "@karst/crypto";
import type { CanonicalProjectSourceDeltaV1 } from "@karst/atlas";
import { parseRevisionOriginV1, REVISION_ID_PREFIX, type RevisionOriginV1 } from "@karst/atlas";
import type {
  AcceptedProjectRevisionSelectorV2,
  CanonicalProjectAssetDeltaV1,
} from "./project-revision-values.js";
export type { AcceptedProjectRevisionSelectorV2 } from "./project-revision-values.js";
export {
  helmRestoreOriginV1,
  MIN_SHORT_REVISION_LENGTH,
  parseRevisionOriginV1,
  REDO_OPERATION_PREFIX,
  REVISION_ORIGINS_V1,
  revisionShortLengthBetween,
  revisionShortLengthOf,
  shortRevisionId,
  UNDO_OPERATION_PREFIX,
  type RevisionCommitOriginV1,
  type RevisionOriginV1,
} from "@karst/atlas";

export const REVISION_TITLE_FORMAT_VERSION = 1 as const;
export const REVISION_TITLE_MAX_BYTES = 1024;
export const MILESTONE_TITLE_MAX_BYTES = 256;
export const REVISION_DESCRIPTION_MAX_BYTES = 4096;
export const MILESTONE_ID_MAX_BYTES = 128;

export type MilestoneIdV1 = string;

/** Omitted fields preserve pending intent; null explicitly clears it. */
export interface RevisionMetadataInputV1 {
  readonly title?: string | null;
  readonly description?: string | null;
  readonly milestoneId?: MilestoneIdV1 | null;
}

export type PendingRevisionMetadataV1 = RevisionMetadataInputV1;

export interface ResolvedRevisionMetadataV1 {
  readonly title: string;
  readonly description: string | null;
  readonly milestoneId: MilestoneIdV1 | null;
  readonly titleSource: "supplied" | "generated";
  readonly titleFormatVersion: typeof REVISION_TITLE_FORMAT_VERSION | null;
}

export type RestoreProvenanceV1 = { readonly operationId?: string } & (
  | {
      readonly kind: "revision";
      readonly target: AcceptedProjectRevisionSelectorV2;
      readonly targetTitle?: string;
    }
  | {
      readonly kind: "milestone";
      readonly milestoneId: MilestoneIdV1;
      readonly milestoneTitle: string;
      readonly target: AcceptedProjectRevisionSelectorV2;
    }
);

/** Restore provenance as history reports it: the target's sequence beside its selector. */
export type ReportedRestoreProvenanceV1 = RestoreProvenanceV1 & { readonly targetSequence: number };

/**
 * An annotation as history stores it (`annotation_json`). Mutable display fields are versioned
 * apart from immutable restore provenance.
 */
export interface StoredRevisionAnnotationV1 extends ResolvedRevisionMetadataV1 {
  readonly revision: 1;
  readonly accepted: AcceptedProjectRevisionSelectorV2;
  readonly version: number;
  readonly restoreProvenance: RestoreProvenanceV1 | null;
}

/**
 * An annotation as history reports it: the stored fields with the entry's `sequence` and the
 * restore target's, read from the accepted entries, and `acceptedAt` (epoch milliseconds) and
 * `origin`, which the accepting transaction wrote beside the annotation. None is stored in it.
 */
export interface RevisionAnnotationV1 extends Omit<
  StoredRevisionAnnotationV1,
  "restoreProvenance"
> {
  readonly sequence: number;
  readonly acceptedAt: number;
  readonly origin: RevisionOriginV1;
  readonly restoreProvenance: ReportedRestoreProvenanceV1 | null;
}

export interface ProjectMilestoneV1 {
  readonly revision: 1;
  readonly id: MilestoneIdV1;
  readonly title: string;
  readonly description: string | null;
  readonly status: "open" | "completed";
  readonly returnTarget: AcceptedProjectRevisionSelectorV2 | null;
  readonly version: number;
}

/** A milestone as history reports it; `returnTargetSequence` is the return target's sequence. */
export interface ProjectMilestoneSummaryV1 extends ProjectMilestoneV1 {
  readonly memberCount: number;
  readonly returnTargetSequence: number | null;
}

export interface MilestoneMemberHistoryPageV1 {
  readonly observationVersion: number;
  readonly milestoneId: MilestoneIdV1;
  readonly entries: readonly {
    readonly sequence: number;
    readonly selector: AcceptedProjectRevisionSelectorV2;
  }[];
  readonly nextCursor: {
    readonly observationVersion: number;
    readonly afterSequence: number;
  } | null;
}

export interface RevisionHistoryEntryV1 {
  readonly sequence: number;
  readonly annotation: RevisionAnnotationV1;
}

/** The cursor is valid only for the same metadata observation version. */
export interface RevisionHistoryCursorV1 {
  readonly observationVersion: number;
  readonly beforeSequence: number;
}

export interface RevisionHistoryPageV1 {
  readonly observationVersion: number;
  readonly order: "newest-first";
  readonly entries: readonly RevisionHistoryEntryV1[];
  readonly nextCursor: RevisionHistoryCursorV1 | null;
}

export interface MilestoneHistoryPageV1 {
  readonly observationVersion: number;
  readonly entries: readonly ProjectMilestoneSummaryV1[];
  readonly nextCursor: string | null;
  readonly defaultMilestoneId: MilestoneIdV1 | null;
}

export interface HistoryMutationResultV1<T> {
  readonly observationVersion: number;
  readonly changed: boolean;
  readonly value: T;
}

/** Phase kinds observed at restore settlement; unknown never claims a delivery succeeded. */
export interface RestoreDeliveryObservationV1 {
  readonly sourceSynchronization: {
    readonly kind: "pending" | "synchronized" | "not-applicable" | "held" | "unknown";
  };
  readonly application: {
    readonly kind: "active" | "held" | "inactive" | "none" | "unavailable" | "unknown";
  };
  readonly servedPromotion: {
    readonly kind: "served" | "pending" | "held" | "none" | "unavailable" | "unknown";
  };
}

export function parseRestoreDeliveryObservationV1(value: unknown): RestoreDeliveryObservationV1 {
  const row = record(value, "restore delivery", [
    "sourceSynchronization",
    "application",
    "servedPromotion",
  ]);
  const phase = <T extends string>(
    input: unknown,
    name: string,
    allowed: readonly T[],
  ): { kind: T } => {
    const member = record(input, name, ["kind"]);
    if (typeof member.kind !== "string" || !allowed.includes(member.kind as T)) {
      throw new TypeError(`${name} kind is invalid`);
    }
    return Object.freeze({ kind: member.kind as T });
  };
  return Object.freeze({
    sourceSynchronization: phase(row.sourceSynchronization, "source synchronization", [
      "pending",
      "synchronized",
      "not-applicable",
      "held",
      "unknown",
    ]),
    application: phase(row.application, "application", [
      "active",
      "held",
      "inactive",
      "none",
      "unavailable",
      "unknown",
    ]),
    servedPromotion: phase(row.servedPromotion, "served promotion", [
      "served",
      "pending",
      "held",
      "none",
      "unavailable",
      "unknown",
    ]),
  });
}

export const UNKNOWN_RESTORE_DELIVERY_V1: RestoreDeliveryObservationV1 = Object.freeze({
  sourceSynchronization: Object.freeze({ kind: "unknown" }),
  application: Object.freeze({ kind: "unknown" }),
  servedPromotion: Object.freeze({ kind: "unknown" }),
});

export const UNCHANGED_RESTORE_DELIVERY_V1: RestoreDeliveryObservationV1 = Object.freeze({
  sourceSynchronization: Object.freeze({ kind: "synchronized" }),
  application: Object.freeze({ kind: "unknown" }),
  servedPromotion: Object.freeze({ kind: "unknown" }),
});

export type ProjectViewOriginV1 =
  | { readonly kind: "revision" }
  | {
      readonly kind: "milestone";
      readonly milestoneId: MilestoneIdV1;
      readonly milestoneTitle: string;
    };

/** Generation orders requests independently of accepted sequence. */
export type ProjectViewSelectionV1 =
  | { readonly mode: "latest"; readonly generation: number }
  | {
      readonly mode: "historical";
      readonly generation: number;
      readonly target: AcceptedProjectRevisionSelectorV2;
      readonly origin: ProjectViewOriginV1;
    };

export type RevisionTitleInputV1 =
  | { readonly kind: "opening" }
  /** A start or `karst upgrade` successor that changed only Karst's derivation context. */
  | { readonly kind: "startup" }
  /** A karstbox replay load's restore of the opening revision, in place. */
  | { readonly kind: "replay-reset" }
  | {
      readonly kind: "successor";
      readonly sourceDelta: Pick<CanonicalProjectSourceDeltaV1, "mutations">;
      readonly assetDelta: Pick<CanonicalProjectAssetDeltaV1, "mutations">;
    }
  | { readonly kind: "restore-revision"; readonly targetTitle: string }
  | { readonly kind: "restore-milestone"; readonly milestoneTitle: string }
  | { readonly kind: "library"; readonly libraries: readonly LibraryChangeV1[] };

/**
 * An installed library a library swap replaced: its revision is a `library`
 * change, titled by what changed, with the accepted source and assets unchanged.
 */
export type LibraryChangeV1 = "helm" | "catalog";

const LIBRARY_TITLES: Readonly<Record<LibraryChangeV1, string>> = Object.freeze({
  helm: "Helm library updated",
  catalog: "Catalog library updated",
});

const encoder = new TextEncoder();

/**
 * A short revision reference as a person or agent types it: `#7` names the accepted entry with
 * sequence 7, `a49aeaf` (4 to 32 lowercase hex characters, as in git) the revisions whose id
 * digest starts with it.
 */
export type RevisionRefV1 =
  | { readonly kind: "sequence"; readonly sequence: number }
  | { readonly kind: "prefix"; readonly prefix: string };

/** The ref grammar, as the agent's request schema states it. */
export const REVISION_REF_PATTERN = "^(#[0-9]+|[0-9a-f]{4,32})$";
const REVISION_REF = new RegExp(REVISION_REF_PATTERN, "u");

export function parseRevisionRefV1(ref: unknown): RevisionRefV1 {
  if (typeof ref === "string" && REVISION_REF.test(ref)) {
    if (!ref.startsWith("#")) return Object.freeze({ kind: "prefix", prefix: ref });
    const sequence = Number(ref.slice(1));
    if (Number.isSafeInteger(sequence)) return Object.freeze({ kind: "sequence", sequence });
  }
  throw new TypeError('revision ref must be "#N" or 4-32 lowercase hex characters');
}

/**
 * The revision ids a hex prefix starts, as a binary-ordered range `[low, high)`: every id is the
 * prefix and hex digits, all below `g`.
 */
export function revisionIdPrefixRange(prefix: string): readonly [string, string] {
  return [`${REVISION_ID_PREFIX}${prefix}`, `${REVISION_ID_PREFIX}${prefix}g`];
}

function record(value: unknown, name: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some((key) => !keys.includes(key))) {
    throw new TypeError(`${name} has an unknown field`);
  }
  return row;
}

function text(value: unknown, name: string, maxBytes: number): string {
  if (typeof value !== "string") throw new TypeError(`${name} must be text`);
  const normalized = value.trim();
  if (normalized.length === 0 || encoder.encode(normalized).byteLength > maxBytes) {
    throw new TypeError(`${name} is blank or exceeds ${maxBytes} UTF-8 bytes`);
  }
  return normalized;
}

export function parseMilestoneIdV1(value: unknown): MilestoneIdV1 {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    /\s/u.test(value) ||
    encoder.encode(value).byteLength > MILESTONE_ID_MAX_BYTES
  ) {
    throw new TypeError("milestoneId must be nonempty opaque text of at most 128 UTF-8 bytes");
  }
  return value;
}

function parseDescriptionText(value: unknown): string {
  if (
    typeof value !== "string" ||
    encoder.encode(value).byteLength > REVISION_DESCRIPTION_MAX_BYTES
  ) {
    throw new TypeError("description exceeds 4096 UTF-8 bytes");
  }
  return value;
}

export function parseAcceptedProjectRevisionSelectorV2(
  value: unknown,
): AcceptedProjectRevisionSelectorV2 {
  const row = record(value, "accepted selector", ["acceptedRevisionId", "acceptedRecordId"]);
  if (
    !isCanonicalId("apr2_b3:", row.acceptedRevisionId) ||
    !isCanonicalId("aprr3_b3:", row.acceptedRecordId)
  ) {
    throw new TypeError("accepted selector has invalid identities");
  }
  return Object.freeze({
    acceptedRevisionId: row.acceptedRevisionId,
    acceptedRecordId: row.acceptedRecordId,
  });
}

export function sameAcceptedProjectRevisionSelectorV2(
  left: AcceptedProjectRevisionSelectorV2,
  right: AcceptedProjectRevisionSelectorV2,
): boolean {
  return (
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}

export function parseRevisionMetadataInputV1(value: unknown): RevisionMetadataInputV1 {
  const row = record(value, "revision metadata", ["title", "description", "milestoneId"]);
  const result: {
    title?: string | null;
    description?: string | null;
    milestoneId?: MilestoneIdV1 | null;
  } = {};
  if (Object.hasOwn(row, "title")) {
    result.title = row.title === null ? null : text(row.title, "title", REVISION_TITLE_MAX_BYTES);
  }
  if (Object.hasOwn(row, "description")) {
    result.description = row.description === null ? null : parseDescriptionText(row.description);
  }
  if (Object.hasOwn(row, "milestoneId")) {
    result.milestoneId = row.milestoneId === null ? null : parseMilestoneIdV1(row.milestoneId);
  }
  return Object.freeze(result);
}

export function mergePendingRevisionMetadataV1(
  prior: PendingRevisionMetadataV1,
  update: RevisionMetadataInputV1,
): PendingRevisionMetadataV1 {
  return parseRevisionMetadataInputV1({
    ...parseRevisionMetadataInputV1(prior),
    ...parseRevisionMetadataInputV1(update),
  });
}

/** Call once when binding a new attempt; retries retain the returned assignment. */
export function captureMilestoneAssignmentV1(
  metadata: RevisionMetadataInputV1,
  defaultMilestoneId: MilestoneIdV1 | null,
): PendingRevisionMetadataV1 {
  const normalized = parseRevisionMetadataInputV1(metadata);
  return Object.freeze({
    ...normalized,
    milestoneId:
      normalized.milestoneId === undefined
        ? defaultMilestoneId === null
          ? null
          : parseMilestoneIdV1(defaultMilestoneId)
        : normalized.milestoneId,
  });
}

function compareUtf8(left: string, right: string): number {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  }
  return a.length - b.length;
}

function boundedGeneratedTitle(title: string, fallback: string): string {
  return encoder.encode(title).byteLength <= REVISION_TITLE_MAX_BYTES ? title : fallback;
}

/** Format from the final accepted source and asset mutations, never ingress edits. */
export function formatRevisionTitleV1(input: RevisionTitleInputV1): string {
  if (input.kind === "opening") return "Initialize project";
  if (input.kind === "startup") return "Karst updated";
  if (input.kind === "replay-reset") return "Reset for a replay";
  if (input.kind === "library") {
    const names = (["helm", "catalog"] as const).filter((library) =>
      input.libraries.includes(library),
    );
    if (names.length === 0 || names.length !== input.libraries.length)
      throw new TypeError("library change names no library or an unknown one");
    return names.length === 1 ? LIBRARY_TITLES[names[0]!] : "Helm and catalog libraries updated";
  }
  if (input.kind === "restore-milestone") {
    return boundedGeneratedTitle(
      `Restore milestone: ${text(input.milestoneTitle, "milestoneTitle", MILESTONE_TITLE_MAX_BYTES)}`,
      "Restore milestone",
    );
  }
  if (input.kind === "restore-revision") {
    return boundedGeneratedTitle(
      `Restore revision: ${text(input.targetTitle, "targetTitle", REVISION_TITLE_MAX_BYTES)}`,
      "Restore revision",
    );
  }
  const paths = new Map<string, "added" | "removed" | "updated">();
  for (const mutation of [...input.sourceDelta.mutations, ...input.assetDelta.mutations]) {
    const path = mutation.path;
    if (typeof path !== "string" || path.length === 0 || paths.has(path)) {
      throw new TypeError("final delta has an invalid or duplicate path");
    }
    if (mutation.before == null && mutation.after == null) {
      throw new TypeError("final delta has an empty mutation");
    }
    paths.set(
      path,
      mutation.before == null ? "added" : mutation.after == null ? "removed" : "updated",
    );
  }
  if (paths.size === 0) return "Update project revision";
  const ordered = [...paths].sort((left, right) => compareUtf8(left[0], right[0]));
  if (ordered.length === 1) {
    const [path, kind] = ordered[0]!;
    const action = kind === "added" ? "Add" : kind === "removed" ? "Remove" : "Update";
    return boundedGeneratedTitle(`${action} ${path}`, `${action} 1 file`);
  }
  const kinds = new Set(ordered.map(([, kind]) => kind));
  if (kinds.size === 1 && kinds.has("added")) return `Add ${ordered.length} files`;
  if (kinds.size === 1 && kinds.has("removed")) return `Remove ${ordered.length} files`;
  return boundedGeneratedTitle(
    `Update ${ordered[0]![0]} and ${ordered.length - 1} other files`,
    `Update ${ordered.length} files`,
  );
}

export function resolveRevisionMetadataV1(
  metadata: PendingRevisionMetadataV1,
  titleInput: RevisionTitleInputV1,
): ResolvedRevisionMetadataV1 {
  const normalized = parseRevisionMetadataInputV1(metadata);
  const generated = normalized.title == null;
  return Object.freeze({
    title: generated ? formatRevisionTitleV1(titleInput) : normalized.title!,
    description: normalized.description ?? null,
    milestoneId: normalized.milestoneId ?? null,
    titleSource: generated ? "generated" : "supplied",
    titleFormatVersion: generated ? REVISION_TITLE_FORMAT_VERSION : null,
  });
}

const RESTORE_PROVENANCE_FIELDS = [
  "kind",
  "target",
  "targetTitle",
  "milestoneId",
  "milestoneTitle",
  "operationId",
] as const;

export function parseRestoreProvenanceV1(value: unknown): RestoreProvenanceV1 {
  return restoreProvenance(record(value, "restore provenance", RESTORE_PROVENANCE_FIELDS));
}

export function parseReportedRestoreProvenanceV1(value: unknown): ReportedRestoreProvenanceV1 {
  const row = record(value, "restore provenance", [...RESTORE_PROVENANCE_FIELDS, "targetSequence"]);
  const { targetSequence, ...stored } = row;
  return Object.freeze({
    ...restoreProvenance(stored),
    targetSequence: version(targetSequence, "restore target sequence"),
  });
}

function restoreProvenance(row: Record<string, unknown>): RestoreProvenanceV1 {
  const target = parseAcceptedProjectRevisionSelectorV2(row.target);
  const invocation =
    row.operationId === undefined
      ? {}
      : {
          operationId: text(row.operationId, "restore operationId", 256),
        };
  if (row.kind === "revision") {
    if (Object.hasOwn(row, "milestoneId") || Object.hasOwn(row, "milestoneTitle")) {
      throw new TypeError("revision restore has milestone fields");
    }
    return Object.freeze({
      kind: "revision",
      target,
      ...invocation,
      ...(row.targetTitle === undefined
        ? {}
        : { targetTitle: text(row.targetTitle, "targetTitle", REVISION_TITLE_MAX_BYTES) }),
    });
  }
  if (row.kind === "milestone") {
    if (Object.hasOwn(row, "targetTitle"))
      throw new TypeError("milestone restore has revision title");
    return Object.freeze({
      kind: "milestone",
      ...invocation,
      milestoneId: parseMilestoneIdV1(row.milestoneId),
      milestoneTitle: text(row.milestoneTitle, "milestoneTitle", MILESTONE_TITLE_MAX_BYTES),
      target,
    });
  }
  throw new TypeError("restore provenance kind is invalid");
}

/**
 * A source-target save's invocation key: stored beside its revision's annotation, outside accepted
 * identity, and read only by the source target's `lookupInvocation`.
 */
export interface SourceInvocationKeyV1 {
  readonly invocationId: string;
  readonly attachment: string;
  readonly fingerprint: string;
  readonly binding?: string;
}

export function parseSourceInvocationKeyV1(value: unknown): SourceInvocationKeyV1 {
  const row = record(value, "invocation key", [
    "invocationId",
    "attachment",
    "fingerprint",
    "binding",
  ]);
  const id = (field: string) => {
    const value = row[field];
    if (typeof value !== "string" || value.length === 0 || value.length > 256 || /\s/u.test(value))
      throw new TypeError(`invocation key ${field} is invalid`);
    return value;
  };
  return Object.freeze({
    invocationId: id("invocationId"),
    attachment: id("attachment"),
    fingerprint: id("fingerprint"),
    ...(row.binding === undefined ? {} : { binding: id("binding") }),
  });
}

function version(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new TypeError(`${name} must be a nonnegative safe integer`);
  }
  return value as number;
}

const REVISION_ANNOTATION_FIELDS = [
  "revision",
  "accepted",
  "title",
  "description",
  "milestoneId",
  "titleSource",
  "titleFormatVersion",
  "version",
  "restoreProvenance",
] as const;

/** An `annotation_json` row. */
export function parseStoredRevisionAnnotationV1(value: unknown): StoredRevisionAnnotationV1 {
  const row = record(value, "revision annotation", REVISION_ANNOTATION_FIELDS);
  return Object.freeze({
    ...annotationFields(row),
    restoreProvenance:
      row.restoreProvenance === null ? null : parseRestoreProvenanceV1(row.restoreProvenance),
  });
}

/** An annotation history reported, with its sequences, acceptance time and origin. */
export function parseRevisionAnnotationV1(value: unknown): RevisionAnnotationV1 {
  const row = record(value, "revision annotation", [
    ...REVISION_ANNOTATION_FIELDS,
    "sequence",
    "acceptedAt",
    "origin",
  ]);
  return Object.freeze({
    ...annotationFields(row),
    sequence: version(row.sequence, "revision sequence"),
    acceptedAt: version(row.acceptedAt, "revision acceptedAt"),
    origin: parseRevisionOriginV1(row.origin),
    restoreProvenance:
      row.restoreProvenance === null
        ? null
        : parseReportedRestoreProvenanceV1(row.restoreProvenance),
  });
}

function annotationFields(
  row: Record<string, unknown>,
): Omit<StoredRevisionAnnotationV1, "restoreProvenance"> {
  if (row.revision !== 1) throw new TypeError("revision annotation version is invalid");
  const title = text(row.title, "title", REVISION_TITLE_MAX_BYTES);
  const description = row.description === null ? null : parseDescriptionText(row.description);
  const milestoneId = row.milestoneId === null ? null : parseMilestoneIdV1(row.milestoneId);
  if (
    (row.titleSource !== "supplied" && row.titleSource !== "generated") ||
    row.titleFormatVersion !==
      (row.titleSource === "generated" ? REVISION_TITLE_FORMAT_VERSION : null)
  ) {
    throw new TypeError("revision title source and format version disagree");
  }
  return {
    revision: 1,
    accepted: parseAcceptedProjectRevisionSelectorV2(row.accepted),
    title,
    description,
    milestoneId,
    titleSource: row.titleSource,
    titleFormatVersion: row.titleSource === "generated" ? REVISION_TITLE_FORMAT_VERSION : null,
    version: version(row.version, "annotation version"),
  };
}

export function parseProjectMilestoneV1(value: unknown): ProjectMilestoneV1 {
  const row = record(value, "milestone", [
    "revision",
    "id",
    "title",
    "description",
    "status",
    "returnTarget",
    "version",
  ]);
  if (row.revision !== 1 || (row.status !== "open" && row.status !== "completed")) {
    throw new TypeError("milestone revision or status is invalid");
  }
  if (row.status === "completed" && row.returnTarget === null) {
    throw new TypeError("completed milestone needs an exact return target");
  }
  return Object.freeze({
    revision: 1,
    id: parseMilestoneIdV1(row.id),
    title: text(row.title, "milestone title", MILESTONE_TITLE_MAX_BYTES),
    description: row.description === null ? null : parseDescriptionText(row.description),
    status: row.status,
    returnTarget:
      row.returnTarget === null ? null : parseAcceptedProjectRevisionSelectorV2(row.returnTarget),
    version: version(row.version, "milestone version"),
  });
}

export function parseProjectViewSelectionV1(value: unknown): ProjectViewSelectionV1 {
  const row = record(value, "view selection", ["mode", "generation", "target", "origin"]);
  const generation = version(row.generation, "view generation");
  if (row.mode === "latest") {
    if (Object.hasOwn(row, "target") || Object.hasOwn(row, "origin")) {
      throw new TypeError("latest selection cannot pin a target");
    }
    return Object.freeze({ mode: "latest", generation });
  }
  if (row.mode !== "historical") throw new TypeError("view mode is invalid");
  const origin = record(row.origin, "view origin", ["kind", "milestoneId", "milestoneTitle"]);
  let normalizedOrigin: ProjectViewOriginV1;
  if (origin.kind === "revision") {
    if (Object.hasOwn(origin, "milestoneId") || Object.hasOwn(origin, "milestoneTitle")) {
      throw new TypeError("revision view has milestone fields");
    }
    normalizedOrigin = Object.freeze({ kind: "revision" });
  } else if (origin.kind === "milestone") {
    normalizedOrigin = Object.freeze({
      kind: "milestone",
      milestoneId: parseMilestoneIdV1(origin.milestoneId),
      milestoneTitle: text(origin.milestoneTitle, "milestoneTitle", MILESTONE_TITLE_MAX_BYTES),
    });
  } else {
    throw new TypeError("view origin kind is invalid");
  }
  return Object.freeze({
    mode: "historical",
    generation,
    target: parseAcceptedProjectRevisionSelectorV2(row.target),
    origin: normalizedOrigin,
  });
}

/** A fresh switch always advances generation; invocation replay returns its stored result. */
export function nextProjectViewSelectionV1(
  current: ProjectViewSelectionV1,
  choice:
    | { readonly mode: "latest" }
    | {
        readonly mode: "historical";
        readonly target: AcceptedProjectRevisionSelectorV2;
        readonly origin: ProjectViewOriginV1;
      },
): ProjectViewSelectionV1 {
  const prior = parseProjectViewSelectionV1(current);
  if (prior.generation === Number.MAX_SAFE_INTEGER) {
    throw new RangeError("view generation exhausted");
  }
  return parseProjectViewSelectionV1({ ...choice, generation: prior.generation + 1 });
}

export type HistoryMutationV1 =
  | {
      readonly kind: "bind-restore";
      readonly source: RestoreSourceV1;
      readonly metadata?: RevisionMetadataInputV1;
    }
  | {
      readonly kind: "settle-restore";
      readonly restoreOperationId: string;
      readonly outcome: "accepted" | "unchanged";
      readonly accepted: AcceptedProjectRevisionSelectorV2;
      readonly delivery: RestoreDeliveryObservationV1;
    }
  | {
      readonly kind: "create-milestone";
      readonly title: string;
      readonly description?: string | null;
    }
  | {
      readonly kind: "edit-milestone";
      readonly milestoneId: string;
      readonly expectedVersion: number;
      readonly title?: string;
      readonly description?: string | null;
    }
  | {
      readonly kind: "complete-milestone";
      readonly milestoneId: string;
      readonly expectedVersion: number;
      readonly target?: AcceptedProjectRevisionSelectorV2;
    }
  | {
      readonly kind: "reopen-milestone";
      readonly milestoneId: string;
      readonly expectedVersion: number;
    }
  | {
      readonly kind: "delete-milestone";
      readonly milestoneId: string;
      readonly expectedVersion: number;
    }
  | { readonly kind: "set-default-milestone"; readonly milestoneId: string | null }
  | {
      readonly kind: "annotate-revision";
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly expectedVersion: number;
      readonly metadata: RevisionMetadataInputV1;
    }
  | { readonly kind: "view-revision"; readonly selector: AcceptedProjectRevisionSelectorV2 }
  | { readonly kind: "view-milestone"; readonly milestoneId: string }
  | { readonly kind: "view-latest" };

export type RestoreSourceV1 =
  | { readonly kind: "revision"; readonly selector: AcceptedProjectRevisionSelectorV2 }
  | { readonly kind: "milestone"; readonly milestoneId: string }
  | { readonly kind: "view" };

export interface BoundRestoreV1 {
  readonly selectionGeneration: number;
  readonly current: AcceptedProjectRevisionSelectorV2;
  readonly target: AcceptedProjectRevisionSelectorV2;
  readonly provenance: RestoreProvenanceV1;
  readonly metadata: PendingRevisionMetadataV1;
}

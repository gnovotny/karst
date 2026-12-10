/** Shared human/agent history grammar. Storage and execution remain service-owned. */
import { isCanonicalId } from "@karst/crypto";
import {
  parseAcceptedProjectRevisionSelectorV2,
  parseMilestoneIdV1,
  parseProjectViewSelectionV1,
  parseRevisionMetadataInputV1,
  parseRevisionRefV1,
  MILESTONE_TITLE_MAX_BYTES,
  type HistoryMutationV1,
  type RevisionMetadataInputV1,
  type AcceptedProjectRevisionSelectorV2,
  type ProjectViewSelectionV1,
} from "@karst/authoring/project-history-metadata";

/**
 * A short reference in place of a revision selector: `#7` (the entry's sequence) or `a49aeaf` (4
 * to 32 hex characters of its revision id). History resolves it to one selector or refuses.
 */
export interface HistoryRevisionRefV1 {
  readonly ref: string;
}
/** What a request names a revision by: the full selector, or a ref where the tool takes one. */
export type HistoryRevisionSelectorInputV1 =
  | AcceptedProjectRevisionSelectorV2
  | HistoryRevisionRefV1;

export type HistoryReadV1<S = HistoryRevisionSelectorInputV1> =
  | {
      readonly kind: "revisions";
      readonly limit: number;
      readonly cursor?: { readonly observationVersion: number; readonly beforeSequence: number };
    }
  | { readonly kind: "revision"; readonly selector: S }
  | {
      readonly kind: "source";
      readonly selector: S;
      readonly path: string;
      readonly offset: number;
      readonly limit: number;
    }
  | { readonly kind: "milestones"; readonly limit: number; readonly cursor?: string }
  | {
      readonly kind: "milestone-members";
      readonly milestoneId: string;
      readonly limit: number;
      readonly cursor?: { readonly observationVersion: number; readonly afterSequence: number };
    }
  | { readonly kind: "milestone"; readonly milestoneId: string }
  | { readonly kind: "status"; readonly waitForDeliveryMs?: number };
type ResolvedHistoryUpdateV1 = Exclude<
  HistoryMutationV1,
  {
    readonly kind:
      | "bind-restore"
      | "settle-restore"
      | "view-revision"
      | "view-milestone"
      | "view-latest";
  }
>;
type AnnotateRevisionV1 = Extract<ResolvedHistoryUpdateV1, { readonly kind: "annotate-revision" }>;
export type HistoryUpdateV1<S = HistoryRevisionSelectorInputV1> =
  | Exclude<ResolvedHistoryUpdateV1, AnnotateRevisionV1>
  | (Omit<AnnotateRevisionV1, "selector"> & { readonly selector: S });
export type HistoryViewTargetV1<S = HistoryRevisionSelectorInputV1> =
  | { readonly kind: "revision"; readonly selector: S }
  | { readonly kind: "milestone"; readonly milestoneId: string }
  | { readonly kind: "latest" };
export type HistoryRestoreTargetV1<S = HistoryRevisionSelectorInputV1> =
  | { readonly kind: "revision"; readonly selector: S }
  | { readonly kind: "milestone"; readonly milestoneId: string }
  | { readonly kind: "view" };
/**
 * One option of a misfit: a rule over the rows a target's shape rejects. `rows` is
 * how many rows it would change or delete.
 */
export type HistoryShapeMisfitOptionV1 =
  | { readonly action: "map-value"; readonly to: string }
  | { readonly action: "remove-value" }
  | { readonly action: "set-value"; readonly value: string }
  | {
      readonly action: "set-value";
      readonly input: "string" | "number" | "boolean" | "date" | "json";
    }
  /** A multiple enum's set: a non-empty array of `values`. */
  | { readonly action: "set-value"; readonly input: "values"; readonly values: readonly string[] }
  | { readonly action: "delete-rows" }
  | { readonly action: "keep-one"; readonly keep: "lowest-id" }
  | { readonly action: "delete-retained-column" }
  | { readonly action: "delete-removed" };
/**
 * Rows of the realized database that do not fit the restore target. A delete option that
 * references would block is omitted and `blockedBy` names them; a value option that would
 * duplicate a unique value is omitted and listed in `duplicating`; a `remove-value` that would
 * leave a required multiple enum without a value is omitted, and `emptying` counts those rows. A
 * multiple enum's `enum` misfit offers `remove-value`, which drops the value from each set holding
 * it. A `removed-data` misfit is a
 * removed field (`field`) or entity (`field` `""`) whose values `data.database.removedData:
 * "delete"` would delete; its one option is `delete-removed`.
 */
export interface HistoryShapeMisfitV1 {
  readonly id: string;
  readonly kind: "enum" | "not-null" | "unique" | "retained-collision" | "removed-data";
  readonly entity: string;
  readonly field: string;
  readonly value?: string;
  readonly retainedType?: string;
  readonly declaredType?: string;
  readonly rows: number;
  readonly options: readonly (HistoryShapeMisfitOptionV1 & { readonly rows: number })[];
  readonly blockedBy?: readonly {
    readonly entity: string;
    readonly field: string;
    readonly rows: number;
  }[];
  readonly duplicating?: readonly HistoryShapeMisfitOptionV1[];
  readonly emptying?: number;
}
/** A person's answer to one misfit: an option it offers; a typed `set-value` carries the value. */
export type HistoryShapeMisfitChoiceV1 =
  | { readonly action: "map-value"; readonly to: string }
  | { readonly action: "remove-value" }
  | {
      readonly action: "set-value";
      readonly value:
        | string
        | number
        | boolean
        | readonly unknown[]
        | { readonly [key: string]: unknown };
    }
  | { readonly action: "delete-rows" }
  | { readonly action: "keep-one" }
  | { readonly action: "delete-retained-column" }
  | { readonly action: "delete-removed" };
/** One answer to a rename question: rename to an offered name, or unrelated. */
export type HistoryShapeRenameAnswerV1 =
  | { readonly action: "rename"; readonly to: string }
  | { readonly action: "unrelated" };
/**
 * A question whether a removed field or entity is a rename of an added one. `id` is
 * `rename/entity/<from>` or `rename/field/<entity>/<from>`, parts URI-component encoded; `entity`
 * is the target's name of a field's entity. The options rename to each candidate, then
 * `unrelated` (absent beside a letter-case-only entity rename). Two questions offering one name
 * are exclusive: only one may choose it.
 */
export interface HistoryShapeRenameQuestionV1 {
  readonly id: string;
  readonly kind: "entity" | "field";
  readonly entity?: string;
  readonly from: string;
  readonly options: readonly HistoryShapeRenameAnswerV1[];
}
/**
 * The resubmitted restore confirmation. `reasons` repeats the policy reasons exactly (empty when
 * the policy allowed the restore). `choices` maps every misfit id of the confirmation to one
 * option; only person channels (Helm, the CLI) may send it. `renames` maps rename question ids to
 * answers; the agent may send them too. A confirmation that listed misfits repeats
 * the `renames` it listed beside its choices.
 */
export interface RestoreConfirmationAnswerV1 {
  readonly assessmentId: `aa2_b3:${string}`;
  readonly reasons: readonly string[];
  readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
  readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
}
import {
  HISTORY_SHAPE_MISFITS_MAX,
  HISTORY_SHAPE_MISFITS_MAX_BYTES,
  HISTORY_SHAPE_RENAME_QUESTIONS_MAX,
  parseHistoryShapeMisfitChoicesV1,
  parseHistoryShapeRenameAnswersV1,
} from "./project-history-shape.js";
export {
  HISTORY_SHAPE_MISFITS_MAX,
  HISTORY_SHAPE_MISFITS_MAX_BYTES,
  HISTORY_SHAPE_RENAME_QUESTIONS_MAX,
  parseHistoryShapeMisfitChoicesV1,
  parseHistoryShapeRenameAnswersV1,
};
/**
 * A history request. On the wire (`S` the default) a revision, source, view, restore or annotate
 * selector may be a `{ref}`; the history service resolves it first (`resolvedHistoryRequestV1`).
 */
export type ProjectHistoryRequestV1<S = HistoryRevisionSelectorInputV1> =
  | { readonly kind: "read_history"; readonly query: HistoryReadV1<S> }
  | {
      readonly kind: "update_history";
      readonly operationId: string;
      readonly operation: HistoryUpdateV1<S>;
    }
  | {
      readonly kind: "view_revision";
      readonly operationId: string;
      readonly target: HistoryViewTargetV1<S>;
    }
  | {
      readonly kind: "restore_revision";
      readonly operationId: string;
      readonly target: HistoryRestoreTargetV1<S>;
      readonly metadata?: RevisionMetadataInputV1;
      readonly expectedSelection?: ProjectViewSelectionV1;
      /**
       * The latest accepted revision the caller planned against. A first invocation whose latest
       * moved refuses KST_HISTORY_STATE_CONFLICT `stale-observation` and binds nothing. Every browser restore names it.
       */
      readonly expectedLatest?: AcceptedProjectRevisionSelectorV2;
      readonly confirmation?: RestoreConfirmationAnswerV1;
    };
/** A request whose every selector is a full selector. */
export type ResolvedProjectHistoryRequestV1 =
  ProjectHistoryRequestV1<AcceptedProjectRevisionSelectorV2>;

/**
 * The one place a request may name a revision by a ref, and the request rebuilt with a full
 * selector there.
 */
interface RevisionSlotV1 {
  readonly selector: HistoryRevisionSelectorInputV1;
  readonly resolved: (
    selector: AcceptedProjectRevisionSelectorV2,
  ) => ResolvedProjectHistoryRequestV1;
}
function revisionSlot(request: ProjectHistoryRequestV1): RevisionSlotV1 | undefined {
  switch (request.kind) {
    case "read_history": {
      const query = request.query;
      return query.kind === "revision" || query.kind === "source"
        ? {
            selector: query.selector,
            resolved: (selector) => ({ ...request, query: { ...query, selector } }),
          }
        : undefined;
    }
    case "update_history": {
      const operation = request.operation;
      return operation.kind === "annotate-revision"
        ? {
            selector: operation.selector,
            resolved: (selector) => ({ ...request, operation: { ...operation, selector } }),
          }
        : undefined;
    }
    case "view_revision": {
      const target = request.target;
      return target.kind === "revision"
        ? {
            selector: target.selector,
            resolved: (selector) => ({ ...request, target: { ...target, selector } }),
          }
        : undefined;
    }
    case "restore_revision": {
      const target = request.target;
      return target.kind === "revision"
        ? {
            selector: target.selector,
            resolved: (selector) => ({ ...request, target: { ...target, selector } }),
          }
        : undefined;
    }
  }
}
/** The ref a request sends in place of its revision selector, or null. */
export function historyRequestRefV1(request: ProjectHistoryRequestV1): string | null {
  const slot = revisionSlot(request);
  return slot !== undefined && "ref" in slot.selector ? slot.selector.ref : null;
}
/**
 * The request with its ref, if any, replaced by the selector `resolve` names for it. A request
 * without a ref already names every revision by its full selector.
 */
export async function resolveHistoryRequestRefV1(
  request: ProjectHistoryRequestV1,
  resolve: (ref: string) => Promise<AcceptedProjectRevisionSelectorV2>,
): Promise<ResolvedProjectHistoryRequestV1> {
  const slot = revisionSlot(request);
  return slot === undefined || !("ref" in slot.selector)
    ? (request as ResolvedProjectHistoryRequestV1)
    : slot.resolved(await resolve(slot.selector.ref));
}

export interface HistoryDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}
/** Revision 2 reports `sequence` beside each selector and the status's `shortLength`. */
export type ProjectHistoryResultV1 =
  | { readonly revision: 2; readonly outcome: "served"; readonly value: unknown }
  | {
      readonly revision: 2;
      readonly outcome: "refused";
      readonly diagnostics: readonly HistoryDiagnosticV1[];
    };
export type ProjectHistoryPortV1 = (
  request: ProjectHistoryRequestV1,
) => Promise<ProjectHistoryResultV1>;
/** Leaves room for base64 and the control reply envelope within its 64 KiB frame. */
export const HISTORY_SOURCE_MAX_BYTES = 32768;
export const HISTORY_DELIVERY_WAIT_MAX_MS = 30_000;

function compareUtf8(left: string, right: string): number {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  }
  return a.length - b.length;
}

function object(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("history request must be an object");
  const row = value as Record<string, unknown>;
  if (
    required.some((key) => !Object.hasOwn(row, key)) ||
    Object.keys(row).some((key) => ![...required, ...optional].includes(key))
  ) {
    throw new TypeError("history request fields do not match its operation");
  }
  return row;
}
function ordinal(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new TypeError("history version must be a nonnegative integer");
  return value as number;
}
function operationId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.length ||
    new TextEncoder().encode(value).length > 256 ||
    value.trim() !== value
  )
    throw new TypeError("history operationId must be 1–256 UTF-8 bytes");
  return value;
}
function title(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    new TextEncoder().encode(value.trim()).length > MILESTONE_TITLE_MAX_BYTES
  )
    throw new TypeError("milestone title must be 1–256 UTF-8 bytes");
  return value.trim();
}
/** A full selector, or `{ref}` with a ref of the `parseRevisionRefV1` grammar. */
function revisionSelector(value: unknown): HistoryRevisionSelectorInputV1 {
  if (value !== null && typeof value === "object" && Object.hasOwn(value, "ref")) {
    const ref = object(value, ["ref"]).ref;
    parseRevisionRefV1(ref);
    return { ref: ref as string };
  }
  return parseAcceptedProjectRevisionSelectorV2(value);
}
function optionalDescription(row: Record<string, unknown>): { description?: string | null } {
  return Object.hasOwn(row, "description")
    ? parseRevisionMetadataInputV1({ description: row.description })
    : {};
}
function restoreConfirmation(value: unknown): RestoreConfirmationAnswerV1 {
  const row = object(value, ["assessmentId", "reasons"], ["choices", "renames"]);
  if (!isCanonicalId("aa2_b3:", row.assessmentId))
    throw new TypeError("restore confirmation assessmentId is invalid");
  const choices =
    row.choices === undefined ? undefined : parseHistoryShapeMisfitChoicesV1(row.choices);
  const renames =
    row.renames === undefined ? undefined : parseHistoryShapeRenameAnswersV1(row.renames);
  if (
    !Array.isArray(row.reasons) ||
    row.reasons.length < (choices === undefined && renames === undefined ? 1 : 0) ||
    row.reasons.length > 40
  ) {
    throw new TypeError(
      "restore confirmation reasons must contain 1–40 IDs, or 0–40 with choices or renames",
    );
  }
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const suppliedReasons: unknown[] = row.reasons;
  const reasons = suppliedReasons.map((reason, index) => {
    if (
      typeof reason !== "string" ||
      reason.length === 0 ||
      encoder.encode(reason).length > 512 ||
      decoder.decode(encoder.encode(reason)) !== reason
    )
      throw new TypeError("restore confirmation reason is invalid");
    if (index > 0 && compareUtf8(suppliedReasons[index - 1] as string, reason) >= 0) {
      throw new TypeError("restore confirmation reasons must be sorted and unique");
    }
    return reason;
  });
  return {
    assessmentId: row.assessmentId,
    reasons,
    ...(choices === undefined ? {} : { choices }),
    ...(renames === undefined ? {} : { renames }),
  };
}
export function parseHistoryReadV1(value: unknown): HistoryReadV1 {
  const kind = object(
    value,
    ["kind"],
    ["limit", "cursor", "selector", "milestoneId", "path", "offset", "waitForDeliveryMs"],
  ).kind;
  if (kind === "status") {
    const row = object(value, ["kind"], ["waitForDeliveryMs"]);
    if (row.waitForDeliveryMs === undefined) return { kind };
    const waitForDeliveryMs = ordinal(row.waitForDeliveryMs);
    if (waitForDeliveryMs > HISTORY_DELIVERY_WAIT_MAX_MS)
      throw new TypeError("history delivery wait exceeds 30000 ms");
    return { kind, waitForDeliveryMs };
  }
  if (kind === "revision")
    return { kind, selector: revisionSelector(object(value, ["kind", "selector"]).selector) };
  if (kind === "source") {
    const row = object(value, ["kind", "selector", "path"], ["offset", "limit"]);
    if (
      typeof row.path !== "string" ||
      !row.path ||
      new TextEncoder().encode(row.path).length > 4096
    )
      throw new TypeError("history source path must be 1–4096 UTF-8 bytes");
    const limit = row.limit === undefined ? 16384 : ordinal(row.limit);
    if (limit < 1 || limit > HISTORY_SOURCE_MAX_BYTES)
      throw new TypeError(`history source byte limit must be 1–${HISTORY_SOURCE_MAX_BYTES}`);
    return {
      kind,
      selector: revisionSelector(row.selector),
      path: row.path,
      offset: row.offset === undefined ? 0 : ordinal(row.offset),
      limit,
    };
  }
  if (kind === "milestone")
    return {
      kind,
      milestoneId: parseMilestoneIdV1(object(value, ["kind", "milestoneId"]).milestoneId),
    };
  if (kind === "milestone-members") {
    const row = object(value, ["kind", "milestoneId"], ["limit", "cursor"]);
    const limit = row.limit === undefined ? 25 : ordinal(row.limit);
    if (limit < 1 || limit > 100) throw new TypeError("history page limit must be 1–100");
    if (row.cursor === undefined)
      return { kind, milestoneId: parseMilestoneIdV1(row.milestoneId), limit };
    const cursor = object(row.cursor, ["observationVersion", "afterSequence"]);
    return {
      kind,
      milestoneId: parseMilestoneIdV1(row.milestoneId),
      limit,
      cursor: {
        observationVersion: ordinal(cursor.observationVersion),
        afterSequence: ordinal(cursor.afterSequence),
      },
    };
  }
  if (kind !== "revisions" && kind !== "milestones")
    throw new TypeError("unknown history read kind");
  const row = object(value, ["kind"], ["limit", "cursor"]);
  const limit = row.limit === undefined ? 25 : ordinal(row.limit);
  if (limit < 1 || limit > 100) throw new TypeError("history page limit must be 1–100");
  if (row.cursor === undefined) return { kind, limit };
  if (kind === "revisions") {
    const cursor = object(row.cursor, ["observationVersion", "beforeSequence"]);
    return {
      kind,
      limit,
      cursor: {
        observationVersion: ordinal(cursor.observationVersion),
        beforeSequence: ordinal(cursor.beforeSequence),
      },
    };
  }
  if (typeof row.cursor !== "string" || new TextEncoder().encode(row.cursor).length > 512)
    throw new TypeError("invalid milestone cursor");
  const cursor = object(JSON.parse(row.cursor), ["observationVersion", "afterId"]);
  return {
    kind,
    limit,
    cursor: JSON.stringify({
      observationVersion: ordinal(cursor.observationVersion),
      afterId: parseMilestoneIdV1(cursor.afterId),
    }),
  };
}
export function parseHistoryUpdateV1(value: unknown): HistoryUpdateV1 {
  const row = object(
    value,
    ["kind"],
    ["title", "description", "milestoneId", "expectedVersion", "target", "selector", "metadata"],
  );
  switch (row.kind) {
    case "create-milestone": {
      object(value, ["kind", "title"], ["description"]);
      return { kind: row.kind, title: title(row.title), ...optionalDescription(row) };
    }
    case "edit-milestone": {
      object(value, ["kind", "milestoneId", "expectedVersion"], ["title", "description"]);
      return {
        kind: row.kind,
        milestoneId: parseMilestoneIdV1(row.milestoneId),
        expectedVersion: ordinal(row.expectedVersion),
        ...(row.title === undefined ? {} : { title: title(row.title) }),
        ...optionalDescription(row),
      };
    }
    case "complete-milestone": {
      object(value, ["kind", "milestoneId", "expectedVersion"], ["target"]);
      return {
        kind: row.kind,
        milestoneId: parseMilestoneIdV1(row.milestoneId),
        expectedVersion: ordinal(row.expectedVersion),
        ...(row.target === undefined
          ? {}
          : { target: parseAcceptedProjectRevisionSelectorV2(row.target) }),
      };
    }
    case "reopen-milestone":
    case "delete-milestone": {
      object(value, ["kind", "milestoneId", "expectedVersion"]);
      return {
        kind: row.kind,
        milestoneId: parseMilestoneIdV1(row.milestoneId),
        expectedVersion: ordinal(row.expectedVersion),
      };
    }
    case "set-default-milestone": {
      object(value, ["kind", "milestoneId"]);
      return {
        kind: row.kind,
        milestoneId: row.milestoneId === null ? null : parseMilestoneIdV1(row.milestoneId),
      };
    }
    case "annotate-revision": {
      object(value, ["kind", "selector", "expectedVersion", "metadata"]);
      return {
        kind: row.kind,
        selector: revisionSelector(row.selector),
        expectedVersion: ordinal(row.expectedVersion),
        metadata: parseRevisionMetadataInputV1(row.metadata),
      };
    }
    default:
      throw new TypeError("unknown history update kind");
  }
}
function target(
  value: unknown,
  mode: "view" | "restore",
): HistoryRestoreTargetV1 | HistoryViewTargetV1 {
  const row = object(value, ["kind"], ["selector", "milestoneId"]);
  if (row.kind === "revision")
    return {
      kind: row.kind,
      selector: revisionSelector(object(value, ["kind", "selector"]).selector),
    };
  if (row.kind === "milestone")
    return {
      kind: row.kind,
      milestoneId: parseMilestoneIdV1(object(value, ["kind", "milestoneId"]).milestoneId),
    };
  if (row.kind === (mode === "view" ? "latest" : "view")) {
    object(value, ["kind"]);
    return { kind: row.kind as "latest" | "view" };
  }
  throw new TypeError("unknown history target kind");
}
export function parseProjectHistoryRequestV1(value: unknown): ProjectHistoryRequestV1 {
  const row = object(
    value,
    ["kind"],
    [
      "query",
      "operationId",
      "operation",
      "target",
      "metadata",
      "confirmation",
      "expectedSelection",
      "expectedLatest",
    ],
  );
  if (row.kind === "read_history") {
    object(value, ["kind", "query"]);
    return { kind: row.kind, query: parseHistoryReadV1(row.query) };
  }
  if (row.kind === "update_history") {
    object(value, ["kind", "operationId", "operation"]);
    return {
      kind: row.kind,
      operationId: operationId(row.operationId),
      operation: parseHistoryUpdateV1(row.operation),
    };
  }
  if (row.kind === "view_revision") {
    object(value, ["kind", "operationId", "target"]);
    return {
      kind: row.kind,
      operationId: operationId(row.operationId),
      target: target(row.target, "view") as HistoryViewTargetV1,
    };
  }
  if (row.kind === "restore_revision") {
    object(
      value,
      ["kind", "operationId", "target"],
      ["metadata", "confirmation", "expectedSelection", "expectedLatest"],
    );
    const restoreTarget = target(row.target, "restore") as HistoryRestoreTargetV1;
    if (row.expectedSelection !== undefined && restoreTarget.kind !== "view")
      throw new TypeError("expectedSelection requires target:view");
    return {
      kind: row.kind,
      operationId: operationId(row.operationId),
      target: restoreTarget,
      ...(row.metadata === undefined
        ? {}
        : { metadata: parseRevisionMetadataInputV1(row.metadata) }),
      ...(row.expectedSelection === undefined
        ? {}
        : { expectedSelection: parseProjectViewSelectionV1(row.expectedSelection) }),
      ...(row.expectedLatest === undefined
        ? {}
        : { expectedLatest: parseAcceptedProjectRevisionSelectorV2(row.expectedLatest) }),
      ...(row.confirmation === undefined
        ? {}
        : { confirmation: restoreConfirmation(row.confirmation) }),
    };
  }
  throw new TypeError("unknown history control");
}

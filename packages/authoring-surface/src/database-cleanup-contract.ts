import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";

import type { DataJsonV1 } from "./data-tools-contract.js";

/**
 * Host-owned maintenance facts; these do not describe an authored revision.
 * A `columns` plan drops every retained column of one declared entity; an
 * `entity` plan drops one retained entity's table and every row, and `columns`
 * lists the table's columns. `cleanupId` changes when any of them is retained
 * again.
 */
export interface DatabaseCleanupStoragePlanV1 {
  readonly revision: 1;
  readonly cleanupId: string;
  readonly entity: string;
  readonly scope: "columns" | "entity";
  readonly columns: readonly { readonly field: string; readonly physical: string }[];
}

/** A cell a preview shows only the head of: `bytes` is the whole cell's UTF-8 size. */
export interface DatabaseCleanupCutCellV1 {
  readonly field: string;
  readonly bytes: number;
}

/**
 * How a row plan names what it shows: `fields` maps each shown field to its readable label (a
 * reference's stored key reads without its `Id`, `employeeId` as "Employee"), and `references` maps
 * each shown reference field to the ids its shown values or `after` hold, each to that row's label
 * (title, else first text field); an id whose row has no label is absent and shows as the id.
 */
export interface DatabaseCleanupRowLabelsV1 {
  readonly fields: Readonly<Record<string, string>>;
  readonly references: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** One row a `row-remove` plan deletes, as the person reviews it. */
export interface DatabaseCleanupRemovedRowV1 {
  readonly id: string;
  /**
   * Every stored field but `id`. A blob shows as `[file]` or `[file: name]`, and a text or JSON
   * cell past 1,024 bytes as its head, named in `cut`.
   */
  readonly cells: Readonly<Record<string, DataJsonV1>>;
  readonly cut: readonly DatabaseCleanupCutCellV1[];
}

/**
 * `data_remove`'s plan: delete exactly the pinned rows of one collection. `rowsDigest` hashes those
 * rows whole as stored, so any change before the delete makes the hold stale even where a cell is
 * cut. `cleanupId` digests the scope, the collection and the pinned ids.
 */
export interface DatabaseCleanupRowRemovePlanV1 {
  readonly revision: 1;
  readonly cleanupId: string;
  readonly entity: string;
  readonly scope: "row-remove";
  readonly columns: readonly [];
  readonly collection: string;
  /** In `id` order. */
  readonly rows: readonly DatabaseCleanupRemovedRowV1[];
  readonly labels: DatabaseCleanupRowLabelsV1;
  readonly rowsDigest: string;
}

/** One row a `row-update` plan changes, as the person reviews it. */
export interface DatabaseCleanupUpdatedRowV1 {
  readonly id: string;
  /**
   * Tells rows apart: the collection's title field, else its first text field, else the id; at most
   * 120 characters.
   */
  readonly label: string;
  /**
   * The stored value of each field `after` or `stamped` names. A text or JSON value past 1,024 bytes
   * shows its head, named in `cut`.
   */
  readonly before: Readonly<Record<string, DataJsonV1>>;
  /**
   * Each date a `stampWhen` rule makes the write store in this row other than `after` names or the
   * row holds, an ISO string or null: null when the watched field leaves its value, the preview's
   * time when it reaches it. The write stores `after` with these.
   */
  readonly stamped: Readonly<Record<string, DataJsonV1>>;
  readonly cut: readonly DatabaseCleanupCutCellV1[];
}

/** What confirmation writes to one pinned row of a `row-update` plan: `after` with its `stamped` dates. */
export function rowUpdateAfter(
  plan: DatabaseCleanupRowUpdatePlanV1,
  row: DatabaseCleanupUpdatedRowV1,
): Readonly<Record<string, DataJsonV1>> {
  return { ...plan.after, ...row.stamped };
}

/**
 * `data_update`'s plan: write `after` to exactly the pinned rows of one collection. `after` is held
 * once, whole and canonical (a date as its ISO string), and is what confirmation writes, with each
 * row's `stamped` dates (`rowUpdateAfter`). Rows that already hold those values are not pinned.
 * `rowsDigest` hashes the pinned rows whole as stored, so any change before the write makes the hold
 * stale; `resultDigest` hashes them with those values applied, and settles an interrupted write as
 * completed. `cleanupId` digests the scope, the collection, the pinned ids and `after`.
 */
export interface DatabaseCleanupRowUpdatePlanV1 {
  readonly revision: 1;
  readonly cleanupId: string;
  readonly entity: string;
  readonly scope: "row-update";
  readonly columns: readonly [];
  readonly collection: string;
  readonly after: Readonly<Record<string, DataJsonV1>>;
  /** In `id` order. */
  readonly rows: readonly DatabaseCleanupUpdatedRowV1[];
  readonly labels: DatabaseCleanupRowLabelsV1;
  readonly rowsDigest: string;
  readonly resultDigest: string;
}

/** A row plan: the hold pins exact rows, and confirmation acts on those ids only. */
export type DatabaseCleanupRowPlanV1 =
  | DatabaseCleanupRowRemovePlanV1
  | DatabaseCleanupRowUpdatePlanV1;

export type DatabaseCleanupPlanV1 = DatabaseCleanupStoragePlanV1 | DatabaseCleanupRowPlanV1;

/** Whether a plan pins rows rather than retained storage. */
export function isDatabaseCleanupRowPlanV1(
  plan: DatabaseCleanupPlanV1,
): plan is DatabaseCleanupRowPlanV1 {
  return plan.scope === "row-remove" || plan.scope === "row-update";
}

export interface DatabaseCleanupPreviewV1 {
  readonly projectRoot: string;
  readonly database: {
    readonly kind: "pglite" | "postgres-managed" | "sqlite";
    readonly identity: string;
  };
  readonly acceptedRevisionId: string;
  readonly acceptedRecordId: string;
  readonly activeVersionId: string;
  readonly activeManifestDigest: string;
  readonly workspaceRevision: string;
  readonly plan: DatabaseCleanupPlanV1;
  readonly blockingRevisions: readonly string[];
  readonly dataLossWarning: string;
}

export type DatabaseCleanupOutcomeV1 =
  | "confirmation-required"
  | "waiting"
  | "completed"
  | "stale"
  | "not-eligible"
  | "refused"
  | "unknown"
  /** The person declined a row plan, or answered its open call by typing: nothing changed. */
  | "declined";

/** One result shape for the CLI, product-agent tool and project inspection. */
export interface DatabaseCleanupResultV1 {
  readonly revision: 1;
  readonly outcome: DatabaseCleanupOutcomeV1;
  readonly operationId: string | null;
  readonly preview: DatabaseCleanupPreviewV1 | null;
  readonly diagnostics: readonly GateDiagnostic[];
  /** The message the person typed while the call waited for their answer, as the agent receives it. */
  readonly reply?: string;
  /**
   * What the request took in its one reading (KST_RELATION_NAME_AS_STORED_KEY); a data tool's
   * result carries them on whatever outcome its request reached.
   */
  readonly notices?: readonly [GateDiagnostic, ...GateDiagnostic[]];
  /**
   * A row request whose `where` matched no row: `completed` with nothing changed, no hold, no
   * `operationId` or `preview`, and KST_DATA_CHANGE_NO_MATCH among `notices`.
   */
  readonly matched?: 0;
}

export interface DatabaseCleanupStatusV1 {
  /** Null means the database has not been inspected; it never means no retained columns. */
  readonly plans: readonly DatabaseCleanupPlanV1[] | null;
  readonly operation: DatabaseCleanupResultV1 | null;
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  ) {
    throw new TypeError("database cleanup record has invalid fields");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) {
    throw new TypeError("database cleanup text is invalid");
  }
  return value;
}

function isPlainJson(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isPlainJson);
  if (typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.values(value).every(isPlainJson)
  );
}

function isJsonRecord(value: unknown): value is Record<string, DataJsonV1> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && isPlainJson(value);
}

function ownTextMap(value: unknown): Readonly<Record<string, string>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.values(value).some((label) => typeof label !== "string")
  )
    throw new TypeError("database cleanup labels are invalid");
  return Object.freeze({ ...(value as Record<string, string>) });
}

function ownLabels(value: unknown): DatabaseCleanupRowLabelsV1 {
  const row = record(value, ["fields", "references"]);
  if (
    row.references === null ||
    typeof row.references !== "object" ||
    Array.isArray(row.references)
  )
    throw new TypeError("database cleanup labels are invalid");
  return Object.freeze({
    fields: ownTextMap(row.fields),
    references: Object.freeze(
      Object.fromEntries(
        Object.entries(row.references).map(([field, ids]) => [field, ownTextMap(ids)]),
      ),
    ),
  });
}

function ownCut(value: unknown): readonly DatabaseCleanupCutCellV1[] {
  if (!Array.isArray(value)) throw new TypeError("database cleanup row is invalid");
  return Object.freeze(
    value.map((member) => {
      const cell = record(member, ["field", "bytes"]);
      if (typeof cell.bytes !== "number" || !Number.isSafeInteger(cell.bytes))
        throw new TypeError("database cleanup cut cell is invalid");
      return Object.freeze({ field: text(cell.field), bytes: cell.bytes });
    }),
  );
}

function ownRowUpdatePlan(value: unknown): DatabaseCleanupRowUpdatePlanV1 {
  const row = record(value, [
    "revision",
    "cleanupId",
    "entity",
    "scope",
    "columns",
    "collection",
    "after",
    "rows",
    "labels",
    "rowsDigest",
    "resultDigest",
  ]);
  if (
    row.revision !== 1 ||
    !Array.isArray(row.columns) ||
    row.columns.length !== 0 ||
    !isJsonRecord(row.after) ||
    !Array.isArray(row.rows) ||
    row.rows.length === 0
  ) {
    throw new TypeError("database cleanup row plan is invalid");
  }
  return Object.freeze({
    revision: 1,
    cleanupId: text(row.cleanupId),
    entity: text(row.entity),
    scope: "row-update",
    columns: Object.freeze([]) as readonly [],
    collection: text(row.collection),
    after: Object.freeze({ ...row.after }),
    rows: Object.freeze(
      row.rows.map((value) => {
        const pinned = record(value, ["id", "label", "before", "stamped", "cut"]);
        if (
          typeof pinned.label !== "string" ||
          !isJsonRecord(pinned.before) ||
          !isJsonRecord(pinned.stamped)
        )
          throw new TypeError("database cleanup row is invalid");
        return Object.freeze({
          id: text(pinned.id),
          label: pinned.label,
          before: Object.freeze({ ...pinned.before }),
          stamped: Object.freeze({ ...pinned.stamped }),
          cut: ownCut(pinned.cut),
        });
      }),
    ),
    labels: ownLabels(row.labels),
    rowsDigest: text(row.rowsDigest),
    resultDigest: text(row.resultDigest),
  });
}

function ownRowRemovePlan(value: unknown): DatabaseCleanupRowRemovePlanV1 {
  const row = record(value, [
    "revision",
    "cleanupId",
    "entity",
    "scope",
    "columns",
    "collection",
    "rows",
    "labels",
    "rowsDigest",
  ]);
  if (
    row.revision !== 1 ||
    !Array.isArray(row.columns) ||
    row.columns.length !== 0 ||
    !Array.isArray(row.rows) ||
    row.rows.length === 0
  ) {
    throw new TypeError("database cleanup row plan is invalid");
  }
  return Object.freeze({
    revision: 1,
    cleanupId: text(row.cleanupId),
    entity: text(row.entity),
    scope: "row-remove",
    columns: Object.freeze([]) as readonly [],
    collection: text(row.collection),
    rows: Object.freeze(
      row.rows.map((value) => {
        const pinned = record(value, ["id", "cells", "cut"]);
        if (!isJsonRecord(pinned.cells)) throw new TypeError("database cleanup row is invalid");
        return Object.freeze({
          id: text(pinned.id),
          cells: Object.freeze({ ...pinned.cells }),
          cut: ownCut(pinned.cut),
        });
      }),
    ),
    labels: ownLabels(row.labels),
    rowsDigest: text(row.rowsDigest),
  });
}

export function ownDatabaseCleanupPlanV1(value: unknown): DatabaseCleanupPlanV1 {
  const scope =
    value !== null && typeof value === "object"
      ? (value as { readonly scope?: unknown }).scope
      : undefined;
  if (scope === "row-remove") return ownRowRemovePlan(value);
  if (scope === "row-update") return ownRowUpdatePlan(value);
  const row = record(value, ["revision", "cleanupId", "entity", "scope", "columns"]);
  if (
    row.revision !== 1 ||
    (row.scope !== "columns" && row.scope !== "entity") ||
    !Array.isArray(row.columns) ||
    (row.scope === "columns" && row.columns.length === 0)
  ) {
    throw new TypeError("database cleanup plan is invalid");
  }
  return Object.freeze({
    revision: 1,
    cleanupId: text(row.cleanupId),
    entity: text(row.entity),
    scope: row.scope,
    columns: Object.freeze(
      row.columns.map((value) => {
        const column = record(value, ["field", "physical"]);
        return Object.freeze({ field: text(column.field), physical: text(column.physical) });
      }),
    ),
  });
}

export function ownDatabaseCleanupPreviewV1(value: unknown): DatabaseCleanupPreviewV1 {
  const row = record(value, [
    "projectRoot",
    "database",
    "acceptedRevisionId",
    "acceptedRecordId",
    "activeVersionId",
    "activeManifestDigest",
    "workspaceRevision",
    "plan",
    "blockingRevisions",
    "dataLossWarning",
  ]);
  const database = record(row.database, ["kind", "identity"]);
  if (
    (database.kind !== "pglite" &&
      database.kind !== "postgres-managed" &&
      database.kind !== "sqlite") ||
    !Array.isArray(row.blockingRevisions)
  )
    throw new TypeError("database cleanup preview is invalid");
  return Object.freeze({
    projectRoot: text(row.projectRoot),
    database: Object.freeze({ kind: database.kind, identity: text(database.identity) }),
    acceptedRevisionId: text(row.acceptedRevisionId),
    acceptedRecordId: text(row.acceptedRecordId),
    activeVersionId: text(row.activeVersionId),
    activeManifestDigest: text(row.activeManifestDigest),
    workspaceRevision: text(row.workspaceRevision),
    plan: ownDatabaseCleanupPlanV1(row.plan),
    blockingRevisions: Object.freeze(row.blockingRevisions.map(text)),
    dataLossWarning: text(row.dataLossWarning),
  });
}

/** Result diagnostics use a closed, value-only carrier on both public transports. */
function ownDiagnostic(value: unknown): GateDiagnostic {
  const row = record(value, ["code", "fault", "message", "repair"]);
  const repair = record(row.repair, ["id", "params"]);
  const params = record(repair.params, ["component", "reason", "cleanupId", "operationId"]);
  if (
    (row.code !== "KST_DATA_CHANGE_REFUSED" && row.code !== "KST_DATA_CHANGE_OUTCOME_UNKNOWN") ||
    row.fault !== (row.code === "KST_DATA_CHANGE_REFUSED" ? "user" : "system") ||
    repair.id !==
      (row.code === "KST_DATA_CHANGE_REFUSED"
        ? "review-database-cleanup"
        : "report-system-fault") ||
    params.component !== "project-database-cleanup" ||
    typeof params.cleanupId !== "string" ||
    typeof params.operationId !== "string"
  ) {
    throw new TypeError("database cleanup diagnostic is invalid");
  }
  return Object.freeze({
    code: row.code,
    fault: row.code === "KST_DATA_CHANGE_REFUSED" ? "user" : "system",
    message: text(row.message),
    repair: Object.freeze({
      id:
        row.code === "KST_DATA_CHANGE_REFUSED" ? "review-database-cleanup" : "report-system-fault",
      params: Object.freeze({
        component: params.component,
        reason: text(params.reason),
        cleanupId: params.cleanupId,
        operationId: params.operationId,
      }),
    }),
  });
}

/** The notice codes a cleanup result carries, each with its closed params. */
const NOTICE_PARAMS: Readonly<Record<string, readonly string[]>> = {
  KST_RELATION_NAME_AS_STORED_KEY: ["tool", "collection", "keys"],
  KST_DATA_CHANGE_NO_MATCH: ["tool", "collection"],
};

/** A notice, a closed value-only carrier as the diagnostics are. */
function ownNotice(value: unknown): GateDiagnostic {
  const row = record(value, ["code", "fault", "message", "params"]);
  const keys = typeof row.code === "string" ? NOTICE_PARAMS[row.code] : undefined;
  if (keys === undefined || row.fault !== "user" || !isJsonRecord(row.params))
    throw new TypeError("database cleanup notice is invalid");
  record(row.params, keys);
  return Object.freeze({
    code: row.code as string,
    fault: "user",
    message: text(row.message),
    params: Object.freeze({ ...row.params }),
  });
}

export function ownDatabaseCleanupResultV1(value: unknown): DatabaseCleanupResultV1 {
  const has = (key: string) =>
    value !== null && typeof value === "object" && Object.hasOwn(value, key);
  const replied = has("reply");
  const noticed = has("notices");
  const unmatched = has("matched");
  const row = record(value, [
    "revision",
    "outcome",
    "operationId",
    "preview",
    "diagnostics",
    ...(replied ? ["reply"] : []),
    ...(noticed ? ["notices"] : []),
    ...(unmatched ? ["matched"] : []),
  ]);
  if (noticed && (!Array.isArray(row.notices) || row.notices.length === 0))
    throw new TypeError("database cleanup notices are invalid");
  const outcomes: readonly string[] = [
    "confirmation-required",
    "waiting",
    "completed",
    "stale",
    "not-eligible",
    "refused",
    "unknown",
    "declined",
  ];
  if (
    row.revision !== 1 ||
    typeof row.outcome !== "string" ||
    !outcomes.includes(row.outcome) ||
    !Array.isArray(row.diagnostics) ||
    (replied && typeof row.reply !== "string")
  )
    throw new TypeError("database cleanup result is invalid");
  const operationId = row.operationId === null ? null : text(row.operationId);
  const preview = row.preview === null ? null : ownDatabaseCleanupPreviewV1(row.preview);
  // Each of these names its held preview and carries no diagnostic; every other outcome has one.
  const success = ["confirmation-required", "waiting", "completed", "declined"].includes(
    row.outcome,
  );
  const notices = noticed ? (row.notices as unknown[]).map(ownNotice) : [];
  // A `where` that matched nothing completed with nothing held: it names no hold and says so.
  if (unmatched) {
    if (
      row.matched !== 0 ||
      replied ||
      row.outcome !== "completed" ||
      operationId !== null ||
      preview !== null ||
      row.diagnostics.length !== 0 ||
      !notices.some((notice) => notice.code === "KST_DATA_CHANGE_NO_MATCH")
    )
      throw new TypeError("database cleanup outcome evidence is invalid");
  } else if (
    (success && (operationId === null || preview === null || row.diagnostics.length !== 0)) ||
    (!success && row.diagnostics.length === 0) ||
    notices.some((notice) => notice.code === "KST_DATA_CHANGE_NO_MATCH")
  )
    throw new TypeError("database cleanup outcome evidence is invalid");
  return Object.freeze({
    revision: 1,
    outcome: row.outcome as DatabaseCleanupOutcomeV1,
    operationId,
    preview,
    diagnostics: Object.freeze(row.diagnostics.map(ownDiagnostic)),
    ...(replied ? { reply: row.reply as string } : {}),
    ...(noticed
      ? {
          notices: Object.freeze(notices) as unknown as readonly [
            GateDiagnostic,
            ...GateDiagnostic[],
          ],
        }
      : {}),
    ...(unmatched ? { matched: 0 as const } : {}),
  });
}

export function ownDatabaseCleanupStatusV1(value: unknown): DatabaseCleanupStatusV1 {
  const row = record(value, ["plans", "operation"]);
  if (row.plans !== null && !Array.isArray(row.plans))
    throw new TypeError("database cleanup plan list is invalid");
  return Object.freeze({
    plans: row.plans === null ? null : Object.freeze(row.plans.map(ownDatabaseCleanupPlanV1)),
    operation: row.operation === null ? null : ownDatabaseCleanupResultV1(row.operation),
  });
}

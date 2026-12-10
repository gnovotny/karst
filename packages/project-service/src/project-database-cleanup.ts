import { join } from "node:path";
import {
  ownDatabaseCleanupPreviewV1,
  ownDatabaseCleanupResultV1,
  rowUpdateAfter,
} from "@karst/authoring-surface/final-authoring-surface";
import {
  isDatabaseCleanupRowPlanV1,
  type DatabaseCleanupPlanV1,
  type DatabaseCleanupPreviewV1,
  type DatabaseCleanupResultV1,
  type DatabaseCleanupRowPlanV1,
  type DatabaseCleanupStatusV1,
} from "@karst/authoring-surface/final-authoring-surface";
import type {
  DataRemoveRequestV1,
  DataUpdateRequestV1,
} from "@karst/authoring-surface/data-tools-contract";
import type { CreatedRowsV1 } from "@karst/authoring-surface/tool-invocation-context-v1";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { ProjectActivityEmit, ProjectActivityEventV1 } from "./activity.js";
import {
  canonicalDigest,
  FsAtomicEnvelopeStore,
  type AtomicEnvelopeCodec,
} from "./atomic-store.js";

/** Known pre-deletion refusal; unlike a lost database reply this proves no deletion. */
export class ProjectDatabaseCleanupRefusal extends Error {
  readonly code = "KST_DATA_CHANGE_REFUSED";
  readonly fault = "user";
  readonly repair;
  constructor(
    readonly outcome: "stale" | "not-eligible" | "refused",
    message: string,
    /** What the refused row request took in its one reading, for its result to carry. */
    readonly notices: readonly GateDiagnostic[] = [],
  ) {
    super(message);
    this.name = "ProjectDatabaseCleanupRefusal";
    this.repair = Object.freeze({
      id: "review-database-cleanup",
      params: Object.freeze({
        component: "project-database-cleanup",
        reason: outcome,
        cleanupId: "",
        operationId: "",
      }),
    });
  }
}

/** What an after-drain drop removed: whole entities, and columns of declared ones. */
interface ProjectRemovedStorageDropV1 {
  readonly entities: readonly string[];
  readonly columns: readonly { readonly entity: string; readonly field: string }[];
  /** Entities a person confirmed deleting that stay retained: other tables still reference them. */
  readonly kept: readonly { readonly entity: string; readonly referencedBy: readonly string[] }[];
}

/** The most rows one row plan pins. */
export const ROW_HOLD_MAX_ROWS = 50;
/**
 * The most UTF-8 bytes of a row plan's encoded preview. A confirm reply carries the preview twice,
 * in its outcome and its status, in one 64 KiB control frame.
 */
export const ROW_HOLD_PREVIEW_MAX_BYTES = 24_000;

/** A row selection to pin and hold: the tool's request, `where` selecting the rows. */
export type ProjectRowsHoldRequest =
  | { readonly scope: "row-remove"; readonly options: DataRemoveRequestV1 }
  | { readonly scope: "row-update"; readonly options: DataUpdateRequestV1 };

/**
 * A request's pinned rows, with what the request took in its one reading (`notices`). `plan` is
 * null when `where` matched no row; `notices` then holds KST_DATA_CHANGE_NO_MATCH.
 */
export interface ProjectRowsPlan {
  readonly plan: DatabaseCleanupRowPlanV1 | null;
  readonly notices: readonly GateDiagnostic[];
}

/** The physical database owns the deletion transaction and its durable outcome. */
export interface ProjectDatabaseCleanupDatabase {
  /** One plan per retained entity, and one per declared entity with retained columns. */
  list(): Promise<readonly DatabaseCleanupPlanV1[]>;
  /**
   * The current plan with this id, or null once its columns are dropped or retained again. A row
   * plan's id cannot rebuild its pinned ids, so `held` passes the held plan; it is returned only
   * while those rows still match its `rowsDigest`.
   */
  inspect(cleanupId: string, held?: DatabaseCleanupPlanV1): Promise<DatabaseCleanupPlanV1 | null>;
  /** True when no planned column is retained or physically present; for a row plan, no pinned row is. */
  completed(expected: DatabaseCleanupPlanV1): Promise<boolean>;
  cleanup(expected: DatabaseCleanupPlanV1): Promise<"completed" | "already-completed">;
  /**
   * Pin the rows a request selects, at most {@link ROW_HOLD_MAX_ROWS}, into a row plan. Throws
   * {@link ProjectDatabaseCleanupRefusal} `refused` when the collection is not saved, the request is
   * refused, or the selection matches too many rows; for an update, also when it names a blob
   * field or every selected row already holds its values. A selection of no row returns a null
   * `plan` with KST_DATA_CHANGE_NO_MATCH in `notices`.
   */
  planRows(request: ProjectRowsHoldRequest): Promise<ProjectRowsPlan>;
  /**
   * Drop removed storage a person confirmed deleting and, under `"delete"`, removed storage
   * without values. Call only once no predecessor still serves.
   */
  dropRemoved(removedData: "retain" | "delete"): Promise<ProjectRemovedStorageDropV1>;
  /** Removed storage a person confirmed deleting that is not dropped yet (`field` `""`: an entity). */
  pendingRemoved(): Promise<readonly { readonly entity: string; readonly field: string }[]>;
}

export interface ProjectDatabaseCleanupContext {
  readonly acceptedHead: ProjectDatabaseCleanupAcceptedHead;
  readonly basis: Omit<DatabaseCleanupPreviewV1, "plan" | "blockingRevisions" | "dataLossWarning">;
  readonly database: ProjectDatabaseCleanupDatabase;
  blockingRevisions(plan: DatabaseCleanupPlanV1): readonly string[];
  /** True when no retiring predecessor still serves: everything it could read has drained. */
  readonly drained: boolean;
}

interface ProjectDatabaseCleanupAcceptedHead {
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly seq: number;
  readonly projectId: string;
}

export type ProjectDatabaseCleanupRefreshResult =
  | { readonly kind: "not-inspected" }
  | {
      readonly kind: "inspected";
      readonly acceptedHead: ProjectDatabaseCleanupAcceptedHead;
      readonly basis: ProjectDatabaseCleanupContext["basis"];
    };

/** One retained confirmation, not a database transaction ledger. */
export interface ProjectDatabaseCleanupHold {
  readonly consented: boolean;
  /** A chat call waited on this hold for the person: starting the project declines it unanswered. */
  readonly waited: boolean;
  readonly result: DatabaseCleanupResultV1;
}

export interface ProjectDatabaseCleanupHoldStore {
  read(): Promise<ProjectDatabaseCleanupHold | null>;
  replace(value: ProjectDatabaseCleanupHold): Promise<unknown>;
}

export interface ProjectDatabaseCleanupDependencies {
  readonly store: ProjectDatabaseCleanupHoldStore;
  /** Existing authoring then lifecycle fences; never application admission/drain. */
  withCurrentDatabase<T>(
    operation: (context: ProjectDatabaseCleanupContext) => Promise<T>,
  ): Promise<T>;
  readonly mintToken?: () => string;
  /** Project activity; observation only. */
  readonly emit?: ProjectActivityEmit;
  /** `data.database.removedData` of the running configuration. */
  readonly removedData?: "retain" | "delete";
}

/** Whether an after-drain drop ran, and what it removed. */
export type ProjectRemovedStorageDropResultV1 =
  | { readonly kind: "dropped"; readonly dropped: ProjectRemovedStorageDropV1 }
  /** A predecessor still serves, or no accepted application is active: a later call drops. */
  | { readonly kind: "not-drained" | "not-eligible" };

const holdCodec: AtomicEnvelopeCodec<ProjectDatabaseCleanupHold> = {
  kind: "project-database-cleanup-confirmation",
  format: 4,
  maxBytes: 64 * 1024,
  own(value) {
    if (
      value === null ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).length !== 3 ||
      !("consented" in value) ||
      typeof value.consented !== "boolean" ||
      !("waited" in value) ||
      typeof value.waited !== "boolean" ||
      !("result" in value)
    ) {
      throw new TypeError("database cleanup confirmation is invalid");
    }
    const result = ownDatabaseCleanupResultV1(value.result);
    if (
      result.operationId === null ||
      result.preview === null ||
      (!value.consented && ["waiting", "completed", "unknown"].includes(result.outcome))
    ) {
      throw new TypeError("database cleanup confirmation lacks exact consent evidence");
    }
    return Object.freeze({ consented: value.consented, waited: value.waited, result });
  },
};

/** The file holding the data confirmation a person answers, settled or not. */
export function databaseCleanupConfirmationPath(karstDirectory: string): string {
  return join(karstDirectory, "state", "lifecycle", "database-cleanup-confirmation.json");
}

export function createFsProjectDatabaseCleanupHoldStore(
  karstDirectory: string,
): ProjectDatabaseCleanupHoldStore {
  return new FsAtomicEnvelopeStore(databaseCleanupConfirmationPath(karstDirectory), holdCodec);
}

const DATA_LOSS_WARNINGS: Readonly<Record<DatabaseCleanupPlanV1["scope"], string>> = {
  entity:
    "Permanently deletes the table and every row. Declaring the entity again creates it empty. No backup or restore is provided.",
  columns:
    "Permanently deletes the listed columns and their values. Revisions requiring them will be refused. No backup or restore is provided.",
  "row-remove": "Permanently deletes these rows. Undo and restore do not bring them back.",
  "row-update": "Permanently overwrites these values. Undo and restore do not bring them back.",
};

/** The warning of a `row-update` that only fills empty values, which runs without a hold. */
const FILLS_EMPTY_VALUES = "Fills empty values only; no stored value is overwritten.";

/** The warning of a row plan on rows the calling chat created, which runs without a hold. */
const CHAT_CREATED_ROWS: Readonly<Record<DatabaseCleanupRowPlanV1["scope"], string>> = {
  "row-remove": "Deletes only rows this chat created.",
  "row-update": "Changes only rows this chat created.",
};

function preview(
  context: ProjectDatabaseCleanupContext,
  record: DatabaseCleanupPlanV1,
  dataLossWarning: string = DATA_LOSS_WARNINGS[record.scope],
): DatabaseCleanupPreviewV1 {
  return ownDatabaseCleanupPreviewV1({
    ...context.basis,
    plan: record,
    blockingRevisions: Object.freeze([...context.blockingRevisions(record)]),
    dataLossWarning,
  });
}

/**
 * A `row-update` loses no value when every field it changes, a `stamped` date included, is NULL in
 * every pinned row; a field that already holds its value does not change. The plan's `before` shows
 * a stored NULL as `null` and never shows another value as `null`; a cut value is only its head, so
 * it always changes.
 */
function fillsEmptyValues(record: DatabaseCleanupRowPlanV1): boolean {
  if (record.scope !== "row-update") return false;
  return record.rows.every((row) => {
    const after = rowUpdateAfter(record, row);
    return Object.entries(row.before).every(
      ([field, value]) =>
        value === null ||
        (!row.cut.some((cell) => cell.field === field) &&
          canonicalDigest(value) === canonicalDigest(after[field] ?? null)),
    );
  });
}

/**
 * True when the calling chat's own `data_create` calls created every row `record` pins
 * (`createdRows`): the person never confirms a change to the agent's own rows. A row of anyone else
 * in the selection, or no chat at all, holds as before.
 */
function createdByChat(
  record: DatabaseCleanupRowPlanV1,
  createdRows: CreatedRowsV1 | undefined,
): boolean {
  const created = createdRows?.get(record.collection);
  return created !== undefined && record.rows.every((row) => created.has(row.id));
}

function mintOperationId(token: string, shown: DatabaseCleanupPreviewV1): string {
  return `dbc1_${canonicalDigest({ token, preview: shown })}`;
}

const RESOLVE_HELD_FIRST =
  "Resolve the existing cleanup outcome before requesting another deletion.";

/** `value` with `notices`, when there are any. */
function noticed(
  value: DatabaseCleanupResultV1,
  notices: readonly GateDiagnostic[],
): DatabaseCleanupResultV1 {
  return notices.length === 0
    ? value
    : Object.freeze({
        ...value,
        notices: Object.freeze([...notices]) as unknown as readonly [
          GateDiagnostic,
          ...GateDiagnostic[],
        ],
      });
}

function result(
  outcome: DatabaseCleanupResultV1["outcome"],
  operationId: string | null,
  value: DatabaseCleanupPreviewV1 | null,
  reason?: string,
): DatabaseCleanupResultV1 {
  const system = outcome === "unknown";
  return Object.freeze({
    revision: 1,
    outcome,
    operationId,
    preview: value,
    diagnostics:
      reason === undefined
        ? Object.freeze([])
        : Object.freeze([
            Object.freeze({
              code: system ? "KST_DATA_CHANGE_OUTCOME_UNKNOWN" : "KST_DATA_CHANGE_REFUSED",
              fault: system ? ("system" as const) : ("user" as const),
              message: reason,
              repair: Object.freeze({
                id: system ? "report-system-fault" : "review-database-cleanup",
                params: Object.freeze({
                  component: "project-database-cleanup",
                  reason: outcome,
                  cleanupId: value?.plan.cleanupId ?? "",
                  operationId: operationId ?? "",
                }),
              }),
            }),
          ]),
  });
}

/** A refused row request, KST_DATA_CHANGE_REFUSED `refused`: it names no hold and changed nothing. */
export function rowRequestRefusedV1(message: string): DatabaseCleanupResultV1 {
  return result("refused", null, null, message);
}

/** Shared CLI/tool owner. Confirmation is available only to the human control handler. */
export function createProjectDatabaseCleanup(dependencies: ProjectDatabaseCleanupDependencies) {
  let tail: Promise<unknown> = Promise.resolve();
  let plans: DatabaseCleanupStatusV1["plans"] = null;
  let current: ProjectDatabaseCleanupHold | null = null;
  let confirmations = 0;
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = tail.then(operation, operation);
    tail = next.catch(() => undefined);
    return next;
  };
  const emitActivity = (event: ProjectActivityEventV1): void => {
    // Optional observation can never change a cleanup outcome.
    try {
      dependencies.emit?.(event);
    } catch {
      /* a listener is not this owner's business */
    }
  };
  /**
   * A confirmed deletion of removed data that has not happened yet, coded KST_DATA_CHANGE_REFUSED
   * `not-eligible` so the person sees it pending; a later run drops it once nothing blocks it.
   */
  const emitPendingRemoved = (message: string, detail: Readonly<Record<string, unknown>>): void => {
    emitActivity(
      Object.freeze({
        kind: "note",
        component: "database-cleanup",
        level: "warn",
        message,
        detail: Object.freeze({
          ...detail,
          diagnostic: Object.freeze({
            code: "KST_DATA_CHANGE_REFUSED",
            fault: "user",
            message,
            repair: Object.freeze({
              id: "review-database-cleanup",
              params: Object.freeze({
                component: "project-database-cleanup",
                reason: "not-eligible",
                cleanupId: "",
                operationId: "",
              }),
            }),
          }),
        }),
      }),
    );
  };
  /** Every durable hold transition passes through `save`, so one report covers both commands. */
  const reportHold = (value: DatabaseCleanupResultV1): void => {
    const operationId = value.operationId;
    if (operationId === null) return;
    if (value.outcome === "confirmation-required") {
      emitActivity(
        Object.freeze({
          kind: "confirmation-required",
          source: "database-cleanup",
          operationId,
        }),
      );
      return;
    }
    // `waiting` and `unknown` are unsettled: the deletion's outcome is not known yet.
    if (value.outcome === "waiting" || value.outcome === "unknown") return;
    emitActivity(
      Object.freeze({
        kind: "confirmation-resolved",
        source: "database-cleanup",
        operationId,
        resolution: value.outcome === "completed" ? "confirmed" : "cleared",
      }),
    );
  };
  /** Open calls waiting for a person's answer to their hold, by operation id. */
  const answers = new Map<string, (settled: DatabaseCleanupResultV1) => void>();
  const save = async (value: DatabaseCleanupResultV1, consented: boolean, waited = false) => {
    const held = Object.freeze({ consented, waited, result: value });
    // A claim saves the held result again, marked waited: that is no transition to report.
    const transition = current?.result !== value;
    await dependencies.store.replace(held);
    current = held;
    if (transition) reportHold(value);
    const answered = value.operationId === null ? undefined : answers.get(value.operationId);
    if (
      answered !== undefined &&
      value.outcome !== "confirmation-required" &&
      value.outcome !== "waiting"
    ) {
      answers.delete(value.operationId!);
      answered(value);
    }
    return value;
  };
  const load = async () => {
    current = await dependencies.store.read();
    return current;
  };
  const knownRefusal = (error: unknown): DatabaseCleanupResultV1 => {
    if (!(error instanceof ProjectDatabaseCleanupRefusal)) throw error;
    return result(
      error.outcome,
      current?.result.operationId ?? null,
      current?.result.preview ?? null,
      error.message,
    );
  };
  /** A refused row request names no hold: whatever is held stays, unchanged and unechoed. */
  const rowRefusal = (error: unknown): DatabaseCleanupResultV1 => {
    if (!(error instanceof ProjectDatabaseCleanupRefusal)) throw error;
    return noticed(result(error.outcome, null, null, error.message), error.notices);
  };
  /**
   * A preview as a repeated request reproduces it. A `row-update` plan's `stamped` dates take each
   * request's time, so its pinned rows and request (`rowsDigest`, `cleanupId`) stand for its plan.
   */
  const sameHold = (a: DatabaseCleanupPreviewV1, b: DatabaseCleanupPreviewV1): boolean => {
    const shape = (shown: DatabaseCleanupPreviewV1) =>
      shown.plan.scope === "row-update"
        ? { ...shown, plan: { cleanupId: shown.plan.cleanupId, rowsDigest: shown.plan.rowsDigest } }
        : shown;
    return canonicalDigest(shape(a)) === canonicalDigest(shape(b));
  };
  const mint = (shown: DatabaseCleanupPreviewV1) =>
    mintOperationId(dependencies.mintToken?.() ?? globalThis.crypto.randomUUID(), shown);
  /**
   * Hold `shown`, replacing any settled or unanswered hold; the same preview keeps its id. A hold an
   * open call waits on is not replaced: the request refuses until the person answers it. A chat's
   * own later calls wait for that answer before they request (`conversationRowHold`), so the
   * refusal reaches another chat's call.
   */
  const hold = (shown: DatabaseCleanupPreviewV1): Promise<DatabaseCleanupResultV1> => {
    const held = current?.result;
    if (held?.outcome === "confirmation-required" && answers.has(held.operationId!))
      return Promise.resolve(
        rowRequestRefusedV1(
          `Nothing was changed: data change ${held.operationId} from another chat waits for the person's answer, and only one data change waits at a time. Send this call again after the person answers it.`,
        ),
      );
    if (
      held?.outcome === "confirmation-required" &&
      held.preview !== null &&
      sameHold(held.preview, shown)
    ) {
      return Promise.resolve(held);
    }
    return save(result("confirmation-required", mint(shown), shown), false);
  };
  /**
   * Write a row plan at once, with no hold, through the confirmed write: it locks the pinned rows
   * and writes only while they still match `rowsDigest`, so a value set after the plan read it makes
   * the write `stale` and nothing is written. `dataLossWarning` says why no one was asked.
   */
  const writeAtOnce = async (
    context: ProjectDatabaseCleanupContext,
    record: DatabaseCleanupRowPlanV1,
    dataLossWarning: string,
  ): Promise<DatabaseCleanupResultV1> => {
    const shown = preview(context, record, dataLossWarning);
    const operationId = mint(shown);
    try {
      await context.database.cleanup(record);
    } catch (error) {
      if (error instanceof ProjectDatabaseCleanupRefusal)
        return result(error.outcome, operationId, shown, error.message);
      // No hold is stored, so nothing can settle it later: it names no operation to confirm.
      return result(
        "unknown",
        null,
        null,
        "The change did not return a confirmed outcome; read the rows (data_find) before retrying.",
      );
    }
    return result("completed", operationId, shown);
  };
  /**
   * Pin and hold the rows a request selects. Every request selects again: a `where` can match other
   * rows than a settled hold's, so no settled outcome answers it.
   */
  /**
   * A row request while a confirmed write is `waiting` or `unknown`. Like any refused row request it
   * names no hold and echoes no preview, which may hold another collection's or another chat's rows;
   * the message names the pending id.
   */
  const pendingRefusal = (operationId: string | null): DatabaseCleanupResultV1 =>
    result(
      "refused",
      null,
      null,
      `Operation ${operationId} has not settled. Resolve the existing cleanup outcome before requesting another change.`,
    );
  const requestRows = (
    request: ProjectRowsHoldRequest,
    createdRows: CreatedRowsV1 | undefined,
  ): Promise<DatabaseCleanupResultV1> => {
    if (current?.result.outcome === "waiting")
      return Promise.resolve(pendingRefusal(current.result.operationId));
    return serialize(async () => {
      await load();
      if (current?.result.outcome === "waiting" || current?.result.outcome === "unknown")
        return pendingRefusal(current.result.operationId);
      return dependencies.withCurrentDatabase(async (context) => {
        const { plan: record, notices } = await context.database.planRows(request);
        // Nothing matched: completed with nothing changed, and no hold to answer.
        if (record === null)
          return noticed(
            Object.freeze({
              revision: 1,
              outcome: "completed",
              operationId: null,
              preview: null,
              diagnostics: Object.freeze([]),
              matched: 0,
            }),
            notices,
          );
        // The hold stores no notice: the request's result carries them, whatever its outcome.
        return noticed(await holdRows(context, record, createdRows), notices);
      });
    }).catch(rowRefusal);
  };
  /**
   * Write a fill, or a change to rows the calling chat created, at once; else hold `record` for the
   * person, as its size allows.
   */
  const holdRows = async (
    context: ProjectDatabaseCleanupContext,
    record: DatabaseCleanupRowPlanV1,
    createdRows: CreatedRowsV1 | undefined,
  ): Promise<DatabaseCleanupResultV1> => {
    if (fillsEmptyValues(record)) return writeAtOnce(context, record, FILLS_EMPTY_VALUES);
    if (createdByChat(record, createdRows))
      return writeAtOnce(context, record, CHAT_CREATED_ROWS[record.scope]);
    const shown = preview(context, record);
    const sizeOf = (value: DatabaseCleanupPreviewV1) =>
      new TextEncoder().encode(JSON.stringify(value)).byteLength;
    const bytes = sizeOf(shown);
    if (bytes > ROW_HOLD_PREVIEW_MAX_BYTES) {
      // Narrowing helps only if some single row's preview fits; otherwise the new values alone
      // are too large for a person to be shown them.
      if (
        record.scope === "row-update" &&
        !record.rows.some(
          (row) =>
            sizeOf(preview(context, { ...record, rows: [row] })) <= ROW_HOLD_PREVIEW_MAX_BYTES,
        )
      )
        return result(
          "refused",
          null,
          null,
          `The new values are too large to show for confirmation (the preview of ${record.rows.length} rows is ${bytes} bytes; the limit is ${ROW_HOLD_PREVIEW_MAX_BYTES}), and a person never confirms a value they could not see. Change them through the application or a saved server function.`,
        );
      return result(
        "refused",
        null,
        null,
        `The preview of ${record.rows.length} rows is ${bytes} bytes; the limit is ${ROW_HOLD_PREVIEW_MAX_BYTES}: narrow \`where\`.`,
      );
    }
    return hold(shown);
  };

  return Object.freeze({
    /** Never joins the deletion queue: a queued cleanup remains inspectable. */
    status(): DatabaseCleanupStatusV1 {
      return Object.freeze({ plans, operation: current?.result ?? null });
    },
    /**
     * Drop what removals left for deletion, once the predecessor drained. Runs after
     * each delivery and at startup; a run that finds a predecessor still serving drops nothing,
     * and the next run drops it. Waits behind a person's cleanup; never asks.
     */
    dropRemoved(): Promise<ProjectRemovedStorageDropResultV1> {
      return serialize(() =>
        dependencies.withCurrentDatabase(async (context) => {
          if (!context.drained) {
            const pending = await context.database.pendingRemoved();
            if (pending.length > 0) {
              emitPendingRemoved(
                `deleting removed data waits for the previous version to stop: ${pending
                  .map((row) =>
                    row.field === "" ? `entity ${row.entity}` : `field ${row.entity}.${row.field}`,
                  )
                  .join(", ")}`,
                { waiting: "drain", pending },
              );
            }
            return Object.freeze({ kind: "not-drained" as const });
          }
          const dropped = await context.database.dropRemoved(dependencies.removedData ?? "retain");
          if (dropped.kept.length > 0) {
            emitPendingRemoved(
              `deleting removed data waits for references to go: ${dropped.kept
                .map((row) => `entity ${row.entity} (referenced by ${row.referencedBy.join(", ")})`)
                .join(", ")}`,
              { waiting: "references", kept: dropped.kept },
            );
          }
          if (dropped.entities.length > 0 || dropped.columns.length > 0) {
            plans = Object.freeze([...(await context.database.list())]);
            emitActivity(
              Object.freeze({
                kind: "note",
                component: "database-cleanup",
                level: "info",
                message: `deleted removed data: ${[
                  ...dropped.entities.map((entity) => `entity ${entity}`),
                  ...dropped.columns.map((column) => `field ${column.entity}.${column.field}`),
                ].join(", ")}`,
                detail: dropped,
              }),
            );
          }
          return Object.freeze({ kind: "dropped" as const, dropped });
        }),
      ).catch((error: unknown) => {
        if (error instanceof ProjectDatabaseCleanupRefusal)
          return Object.freeze({ kind: "not-eligible" as const });
        throw error;
      });
    },
    async recover(): Promise<void> {
      await load();
      // A hold a chat call waited on ended with that call: the agent was told it ended, so it
      // must not run after the start.
      if (current?.waited === true && current.result.outcome === "confirmation-required") {
        await save(result("declined", current.result.operationId, current.result.preview), false);
        return;
      }
      // Consent never implies commit. Exact database outcome is resolved by confirm.
      if (current?.result.outcome === "waiting") {
        await save(
          result(
            "unknown",
            current.result.operationId,
            current.result.preview,
            "Cleanup was interrupted; inspect the exact database outcome before retrying.",
          ),
          current.consented,
        );
      }
    },
    refresh(): Promise<ProjectDatabaseCleanupRefreshResult> {
      // Confirmation may already own the lifecycle queue before its SQL wait is
      // recorded. Inspection must not queue behind it during that interval.
      if (confirmations !== 0) return Promise.resolve(Object.freeze({ kind: "not-inspected" }));
      return serialize(() =>
        dependencies.withCurrentDatabase(async (context) => {
          plans = Object.freeze([...(await context.database.list())]);
          return Object.freeze({
            kind: "inspected" as const,
            acceptedHead: Object.freeze({ ...context.acceptedHead }),
            basis: Object.freeze({
              ...context.basis,
              database: Object.freeze({ ...context.basis.database }),
            }),
          });
        }),
      );
    },
    request(cleanupId: string): Promise<DatabaseCleanupResultV1> {
      if (
        current?.result.outcome === "waiting" &&
        current.result.preview?.plan.cleanupId === cleanupId
      ) {
        return Promise.resolve(current.result);
      }
      return serialize(async () => {
        await load();
        if (
          current?.result.outcome === "completed" &&
          current.result.preview?.plan.cleanupId === cleanupId &&
          !isDatabaseCleanupRowPlanV1(current.result.preview.plan)
        ) {
          return current.result;
        }
        if (current?.result.outcome === "waiting" || current?.result.outcome === "unknown") {
          return current.result.preview?.plan.cleanupId === cleanupId
            ? current.result
            : result(
                "refused",
                current.result.operationId,
                current.result.preview,
                RESOLVE_HELD_FIRST,
              );
        }
        return dependencies.withCurrentDatabase(async (context) => {
          plans = Object.freeze([...(await context.database.list())]);
          const record = await context.database.inspect(cleanupId);
          if (record === null) {
            return result(
              "refused",
              null,
              null,
              "The selected deletion plan is not current; inspect current plans.",
            );
          }
          return hold(preview(context, record));
        });
      }).catch(knownRefusal);
    },
    /**
     * `data_remove`: pin the rows `where` selects and hold them for a person's confirmation, or
     * delete them at once when the calling chat created them all (`createdRows`).
     */
    requestRowRemove(
      request: DataRemoveRequestV1,
      createdRows?: CreatedRowsV1,
    ): Promise<DatabaseCleanupResultV1> {
      return requestRows(Object.freeze({ scope: "row-remove", options: request }), createdRows);
    },
    /**
     * `data_update`: pin the rows `where` selects and hold their change for a person's confirmation,
     * or write it at once when it only fills empty values or the calling chat created every row.
     */
    requestRowUpdate(
      request: DataUpdateRequestV1,
      createdRows?: CreatedRowsV1,
    ): Promise<DatabaseCleanupResultV1> {
      return requestRows(Object.freeze({ scope: "row-update", options: request }), createdRows);
    },
    /**
     * One open call claims the hold `operationId` to wait on the person's answer: `answer` settles
     * when a confirmation or {@link decline} saves an outcome other than `confirmation-required` or
     * `waiting`. The claim registers before its first `await`, so a second call on the same hold
     * gets a refusal and never answers for the first; it is then stored as `waited`, which
     * {@link recover} declines. While the call waits, no request replaces the hold. A hold already
     * settled answers with its outcome, and one no longer held refuses; neither is claimed.
     */
    claim(
      operationId: string,
    ): Promise<{ readonly answer: Promise<DatabaseCleanupResultV1> } | DatabaseCleanupResultV1> {
      const held = current?.result;
      if (held?.operationId !== operationId)
        return Promise.resolve(
          result("refused", null, null, `Operation ${operationId} is no longer held.`),
        );
      if (held.outcome !== "confirmation-required" && held.outcome !== "waiting")
        return Promise.resolve(held);
      if (answers.has(operationId))
        return Promise.resolve(
          result("refused", null, null, `Operation ${operationId} already waits for an answer.`),
        );
      let settle!: (settled: DatabaseCleanupResultV1) => void;
      const answer = new Promise<DatabaseCleanupResultV1>((resolve) => (settle = resolve));
      answers.set(operationId, settle);
      return serialize(async () => {
        try {
          const stored = await load();
          if (
            stored?.result.operationId === operationId &&
            stored.result.outcome === "confirmation-required" &&
            !stored.waited
          )
            await save(stored.result, stored.consented, true);
        } catch (error) {
          // Unmarked, the hold must not stay claimed: the call fails and later requests proceed.
          if (answers.get(operationId) === settle) answers.delete(operationId);
          throw error;
        }
        return Object.freeze({ answer });
      });
    },
    /**
     * The person declines the row hold `operationId`, or an open call on it ends: an unanswered hold
     * settles `declined` and nothing changes. A confirmation that came first wins: its outcome is
     * returned, after it settles.
     */
    decline(operationId: string): Promise<DatabaseCleanupResultV1> {
      return serialize(async () => {
        const held = await load();
        if (held?.result.operationId !== operationId || held.result.preview === null)
          return result(
            "refused",
            operationId,
            null,
            `Operation ${operationId} is no longer held.`,
          );
        if (held.result.outcome !== "confirmation-required") return held.result;
        return save(result("declined", operationId, held.result.preview), false);
      });
    },
    confirm(operationId: string): Promise<DatabaseCleanupResultV1> {
      confirmations += 1;
      return serialize(async () => {
        const held = await load();
        if (
          held === null ||
          held.result.operationId !== operationId ||
          held.result.preview === null
        ) {
          return result(
            "refused",
            operationId,
            null,
            "Confirmation does not name the retained cleanup preview.",
          );
        }
        if (held.result.outcome === "completed") return held.result;
        if (!["confirmation-required", "waiting", "unknown"].includes(held.result.outcome)) {
          return held.result;
        }
        const shown = held.result.preview;
        return dependencies.withCurrentDatabase(async (context) => {
          const record = await context.database.inspect(shown.plan.cleanupId, shown.plan);
          if (
            held.consented &&
            record === null &&
            canonicalDigest(context.basis.database) === canonicalDigest(shown.database) &&
            (await context.database.completed(shown.plan))
          ) {
            plans = Object.freeze([...(await context.database.list())]);
            return save(result("completed", operationId, shown), true);
          }
          if (
            record === null ||
            canonicalDigest(preview(context, record)) !== canonicalDigest(shown)
          ) {
            return save(
              result(
                "stale",
                operationId,
                shown,
                "The cleanup preview changed; request and review a fresh preview.",
              ),
              held.consented,
            );
          }
          if (context.blockingRevisions(record).length !== 0) {
            return save(
              result(
                "not-eligible",
                operationId,
                shown,
                "A revision requiring these columns is still active or not proven drained.",
              ),
              held.consented,
            );
          }
          await save(result("waiting", operationId, shown), true);
          try {
            await context.database.cleanup(shown.plan);
            plans = Object.freeze([...(await context.database.list())]);
            return await save(result("completed", operationId, shown), true);
          } catch (error) {
            if (error instanceof ProjectDatabaseCleanupRefusal) {
              return save(result(error.outcome, operationId, shown, error.message), true);
            }
            // Neither a lost acknowledgement nor a failed result write proves rollback.
            // A later exact confirmation resolves the stored database outcome first.
            return save(
              result(
                "unknown",
                operationId,
                shown,
                "Cleanup did not return a confirmed outcome; retry this exact operation to inspect its database result.",
              ),
              true,
            );
          }
        });
      })
        .catch(knownRefusal)
        .finally(() => {
          confirmations -= 1;
        });
    },
  });
}

export type ProjectDatabaseCleanup = ReturnType<typeof createProjectDatabaseCleanup>;

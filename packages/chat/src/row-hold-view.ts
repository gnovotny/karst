// What the row hold card (`row-delete-confirm.tsx`) shows for a `data_remove` or `data_update` hold:
// one title, the rows with fields by label, a reference by its row's label, an empty value as an
// em dash, and what confirming cannot undo. A pure module, so a test or the service reads it
// without a DOM.

import {
  ownDatabaseCleanupResultV1,
  rowUpdateAfter,
  type DatabaseCleanupResultV1,
} from "@karst/authoring-surface/database-cleanup-contract";

import { rowHoldTitle } from "./activity-model";
import type { HelmToolCall } from "./state";
import { mcpResultOf } from "./tool-result";

/** The tools whose result may hold rows for the person to confirm. */
const ROW_HOLD_TOOLS = new Set(["data_remove", "data_update"]);

/** How the card shows an empty value. */
const EMPTY = "—";

/** One value as the card shows it, and the stored value's size when only its head shows. */
export interface RowHoldValue {
  readonly text: string;
  readonly cutBytes: number | null;
}

/** One field a `data_update` row changes: its label, its stored value and the new one. */
interface RowHoldChange {
  readonly field: string;
  readonly label: string;
  readonly before: RowHoldValue;
  readonly after: string;
}

interface RowHoldBase {
  readonly operationId: string;
  readonly collection: string;
  /**
   * `unknown`: a confirmation's reply was lost. Confirming again checks whether the change ran
   * and finishes it; until then every other data request refuses.
   */
  readonly outcome: "confirmation-required" | "unknown";
  /** "Change 2 rows in contacts", "Delete 1 row in orders". */
  readonly title: string;
  /** What confirming cannot undo, or for `unknown` what confirming again does; one short line. */
  readonly note: string;
  /** The confirm button: "Change 2 rows", "Delete 1 row". */
  readonly action: string;
}

/** A `data_remove` hold: each row's cells under the labels of every field any row lists. */
export interface RowRemoveHoldView extends RowHoldBase {
  readonly scope: "row-remove";
  readonly columns: readonly { readonly field: string; readonly label: string }[];
  readonly rows: readonly { readonly id: string; readonly cells: readonly RowHoldValue[] }[];
}

/** A `data_update` hold: each row's label with the fields `after` and its `stamped` dates name. */
export interface RowUpdateHoldView extends RowHoldBase {
  readonly scope: "row-update";
  readonly rows: readonly {
    readonly id: string;
    readonly label: string;
    readonly changes: readonly RowHoldChange[];
  }[];
}

/** A row hold a card asks about. */
export type RowHoldView = RowRemoveHoldView | RowUpdateHoldView;

export function rowCount(count: number): string {
  return `${String(count)} row${count === 1 ? "" : "s"}`;
}

const UNKNOWN_NOTE = "The outcome is unknown. Confirm again to check whether it ran and finish it.";

/**
 * The card's view of a row hold the person can confirm: `confirmation-required`, or `unknown` after
 * a lost reply; null for any other result. A value reads as text: empty as an em dash, an id in a
 * reference field as its row's label when the plan resolved one, else as itself.
 */
export function rowHoldView(result: DatabaseCleanupResultV1): RowHoldView | null {
  const preview = result.preview;
  if (
    (result.outcome !== "confirmation-required" && result.outcome !== "unknown") ||
    result.operationId === null ||
    preview === null
  )
    return null;
  const plan = preview.plan;
  if (plan.scope !== "row-update" && plan.scope !== "row-remove") return null;
  const { fields, references } = plan.labels;
  const text = (field: string, value: unknown): string =>
    value === null || value === undefined || value === ""
      ? EMPTY
      : typeof value === "string"
        ? (references[field]?.[value] ?? value)
        : JSON.stringify(value);
  const label = (field: string): string => fields[field] ?? field;
  const base = {
    operationId: result.operationId,
    collection: plan.collection,
    outcome: result.outcome,
    title: rowHoldTitle(plan.scope, plan.rows.length, plan.collection),
  };
  if (plan.scope === "row-update")
    return {
      ...base,
      scope: plan.scope,
      note: result.outcome === "unknown" ? UNKNOWN_NOTE : "Undo will not restore the old values.",
      action: `Change ${rowCount(plan.rows.length)}`,
      rows: plan.rows.map((pinned) => {
        const cut = new Map(pinned.cut.map((cell) => [cell.field, cell.bytes]));
        const after = rowUpdateAfter(plan, pinned);
        return {
          id: pinned.id,
          label: pinned.label,
          changes: Object.entries(after).map(([field, value]) => ({
            field,
            label: label(field),
            before: { text: text(field, pinned.before[field]), cutBytes: cut.get(field) ?? null },
            after: text(field, value),
          })),
        };
      }),
    };
  const shown = [...new Set(plan.rows.flatMap((pinned) => Object.keys(pinned.cells)))];
  return {
    ...base,
    scope: plan.scope,
    note: result.outcome === "unknown" ? UNKNOWN_NOTE : "Undo will not bring these rows back.",
    action: `Delete ${rowCount(plan.rows.length)}`,
    columns: shown.map((field) => ({ field, label: label(field) })),
    rows: plan.rows.map((pinned) => {
      const cut = new Map(pinned.cut.map((cell) => [cell.field, cell.bytes]));
      return {
        id: pinned.id,
        cells: shown.map((field) => ({
          text: text(field, pinned.cells[field]),
          cutBytes: cut.get(field) ?? null,
        })),
      };
    }),
  };
}

/** The row hold a `data_remove` or `data_update` call returned, or null when it asks for none. */
export function rowHoldOf(part: HelmToolCall): RowHoldView | null {
  if (!ROW_HOLD_TOOLS.has(part.toolName)) return null;
  const row = mcpResultOf(part);
  if (row === null) return null;
  try {
    return rowHoldView(ownDatabaseCleanupResultV1(row));
  } catch {
    return null;
  }
}

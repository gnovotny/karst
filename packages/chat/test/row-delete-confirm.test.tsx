// The row hold card's view (`row-hold-view.ts`): a `data_remove` or `data_update` result of
// `confirmation-required`, or `unknown` after a lost reply, read into one title, field labels,
// values (an empty one as an em dash, an id in a reference field as its row's label, else itself)
// and cut markers. The card's layout is not tested (`packages/helm/AGENTS.md`).
import { ownDatabaseCleanupResultV1 } from "@karst/authoring-surface/database-cleanup-contract";
import { describe, expect, test } from "vitest";

import { declineOutcome } from "../src/operation-confirmation";
import { rowHoldOf, rowHoldView } from "../src/row-hold-view";
import type { HelmToolCall } from "../src/state";

const OPERATION = "dbc1_rows";

function preview(plan: Record<string, unknown>): Record<string, unknown> {
  return {
    projectRoot: "/project",
    database: { kind: "sqlite", identity: "db" },
    acceptedRevisionId: "r1",
    acceptedRecordId: "rr1",
    activeVersionId: "v1",
    activeManifestDigest: "d1",
    workspaceRevision: "w1",
    plan,
    blockingRevisions: [],
    dataLossWarning: "Permanently deletes these rows. Undo and restore do not bring them back.",
  };
}

/** A `data_remove` result holding two orders, one with a cut description and a customer. */
function removeResult(outcome = "confirmation-required"): Record<string, unknown> {
  return {
    revision: 1,
    outcome,
    operationId: OPERATION,
    preview: preview({
      revision: 1,
      cleanupId: "rows-1",
      entity: "orders",
      scope: "row-remove",
      columns: [],
      collection: "orders",
      rows: [
        {
          id: "a",
          cells: { description: "x".repeat(10), customerId: "c1", total: 0 },
          cut: [{ field: "description", bytes: 2000 }],
        },
        // A text value that happens to equal a referenced id stays as it is.
        { id: "b", cells: { description: "c1", customerId: "c2", tags: ["gift"] }, cut: [] },
      ],
      labels: {
        fields: {
          description: "Description",
          customerId: "Customer",
          total: "Total",
          tags: "Tags",
        },
        references: { customerId: { c1: "Priya Natarajan" } },
      },
      rowsDigest: "digest",
    }),
    diagnostics: [],
  };
}

/** A `data_update` result: two contacts given an employee, the first with a cut note. */
function updateResult(outcome = "confirmation-required"): Record<string, unknown> {
  return {
    revision: 1,
    outcome,
    operationId: OPERATION,
    preview: preview({
      revision: 1,
      cleanupId: "rows-2",
      entity: "contacts",
      scope: "row-update",
      columns: [],
      collection: "contacts",
      after: { employeeId: "e1", note: "" },
      rows: [
        {
          id: "a",
          label: "Maya Chen",
          before: { employeeId: null, note: "y".repeat(10) },
          stamped: {},
          cut: [{ field: "note", bytes: 3000 }],
        },
        {
          id: "b",
          label: "Alex Rivera",
          before: { employeeId: "e9", note: null },
          stamped: {},
          cut: [],
        },
      ],
      labels: {
        fields: { employeeId: "Employee", note: "Note" },
        references: { employeeId: { e1: "Taylor Brooks" } },
      },
      rowsDigest: "digest",
      resultDigest: "result",
    }),
    diagnostics: [],
  };
}

/** `result` after a confirmation whose reply was lost. */
function unknownOf(result: Record<string, unknown>): Record<string, unknown> {
  return {
    ...result,
    outcome: "unknown",
    diagnostics: [
      {
        code: "KST_DATA_CHANGE_OUTCOME_UNKNOWN",
        fault: "system",
        message: "lost",
        repair: {
          id: "report-system-fault",
          params: {
            component: "project-database-cleanup",
            reason: "unknown",
            cleanupId: "rows-2",
            operationId: OPERATION,
          },
        },
      },
    ],
  };
}

function call(result: Record<string, unknown>, toolName: string): HelmToolCall {
  const content = [{ type: "text", text: JSON.stringify(result) }];
  return {
    toolCallId: "t1",
    toolName,
    status: "completed",
    args: {},
    argsText: "",
    result: {
      content,
      details: { mcpTool: toolName, result: { content, structuredContent: result } },
    },
  } as unknown as HelmToolCall;
}

describe("the row hold card's view", () => {
  test("an update reads one title, field labels, an em dash for empty and a reference's label", () => {
    expect(rowHoldView(ownDatabaseCleanupResultV1(updateResult()))).toEqual({
      operationId: OPERATION,
      collection: "contacts",
      outcome: "confirmation-required",
      title: "Change 2 rows in contacts",
      note: "Undo will not restore the old values.",
      action: "Change 2 rows",
      scope: "row-update",
      rows: [
        {
          id: "a",
          label: "Maya Chen",
          changes: [
            {
              field: "employeeId",
              label: "Employee",
              before: { text: "—", cutBytes: null },
              after: "Taylor Brooks",
            },
            {
              field: "note",
              label: "Note",
              before: { text: "y".repeat(10), cutBytes: 3000 },
              after: "—",
            },
          ],
        },
        {
          id: "b",
          label: "Alex Rivera",
          changes: [
            // An id the plan found no label for reads as the id.
            {
              field: "employeeId",
              label: "Employee",
              before: { text: "e9", cutBytes: null },
              after: "Taylor Brooks",
            },
            { field: "note", label: "Note", before: { text: "—", cutBytes: null }, after: "—" },
          ],
        },
      ],
    });
  });

  // BUGS #6457: a row's `stamped` date is a change the write makes beside `after`.
  test("an update lists a row's stamped date after the fields `after` names", () => {
    const result = updateResult();
    const [first] = (result.preview as { plan: { rows: Record<string, object>[] } }).plan.rows;
    const at = "2026-11-26T10:00:00.000Z";
    first!.before = { ...first!.before, sentAt: null };
    first!.stamped = { sentAt: at };
    const view = rowHoldView(ownDatabaseCleanupResultV1(result));
    if (view?.scope !== "row-update") throw new Error("not an update view");
    expect(view.rows[0]!.changes.map((change) => [change.field, change.after])).toEqual([
      ["employeeId", "Taylor Brooks"],
      ["note", "—"],
      ["sentAt", at],
    ]);
    expect(view.rows[1]!.changes.map((change) => change.field)).toEqual(["employeeId", "note"]);
  });

  test("a remove reads its columns by label and every row's cells, references by label", () => {
    const view = rowHoldView(ownDatabaseCleanupResultV1(removeResult()));
    expect(view).toMatchObject({
      title: "Delete 2 rows in orders",
      note: "Undo will not bring these rows back.",
      action: "Delete 2 rows",
      columns: [
        { field: "description", label: "Description" },
        { field: "customerId", label: "Customer" },
        { field: "total", label: "Total" },
        { field: "tags", label: "Tags" },
      ],
    });
    expect(view!.scope === "row-remove" && view!.rows).toEqual([
      {
        id: "a",
        cells: [
          { text: "x".repeat(10), cutBytes: 2000 },
          { text: "Priya Natarajan", cutBytes: null },
          { text: "0", cutBytes: null },
          { text: "—", cutBytes: null },
        ],
      },
      {
        id: "b",
        cells: [
          { text: "c1", cutBytes: null },
          { text: "c2", cutBytes: null },
          { text: "—", cutBytes: null },
          { text: '["gift"]', cutBytes: null },
        ],
      },
    ]);
  });

  test("a lost reply (unknown) keeps the card, saying that confirming again checks and finishes it", () => {
    expect(rowHoldView(ownDatabaseCleanupResultV1(unknownOf(updateResult())))).toMatchObject({
      outcome: "unknown",
      operationId: OPERATION,
      action: "Change 2 rows",
      note: "The outcome is unknown. Confirm again to check whether it ran and finish it.",
    });
  });

  test("only a confirmation-required or unknown result of a row hold tool holds rows", () => {
    expect(rowHoldOf(call(removeResult(), "data_remove"))?.scope).toBe("row-remove");
    expect(rowHoldOf(call(updateResult(), "data_update"))?.scope).toBe("row-update");
    expect(rowHoldOf(call(removeResult(), "cleanup_database"))).toBeNull();
    expect(rowHoldOf(call(updateResult("completed"), "data_update"))).toBeNull();
    expect(
      rowHoldOf(call({ ...updateResult("declined"), reply: "not yet" }, "data_update")),
    ).toBeNull();
  });
});

describe("a Decline", () => {
  test("shows nothing once sent, and a refusal's reason when it stays unsent", async () => {
    expect(await declineOutcome(async () => {})).toBeNull();
    expect(
      await declineOutcome(async () => {
        throw new Error("Not sent: the page is switching revisions.");
      }),
    ).toEqual({ kind: "refused", message: "Not sent: the page is switching revisions." });
  });
});

import { describe, expect, test } from "vitest";
import { formatHistoryCliResult, parseHistoryCliRequest } from "../src/project/history-command.js";

const revision = `apr2_b3:${"a".repeat(32)}`;
const record = `aprr3_b3:${"b".repeat(32)}`;
const assessment = `aa2_b3:${"c".repeat(32)}`;

describe("history command grammar", () => {
  test("binds explicit selectors, source reads and stable mutation IDs to shared requests", () => {
    expect(
      parseHistoryCliRequest("history", [
        "milestone-members",
        "--id",
        "milestone-1",
        "--limit",
        "12",
        "--cursor",
        '{"observationVersion":3,"afterSequence":8}',
      ]),
    ).toEqual({
      kind: "read_history",
      query: {
        kind: "milestone-members",
        milestoneId: "milestone-1",
        limit: 12,
        cursor: { observationVersion: 3, afterSequence: 8 },
      },
    });
    expect(
      parseHistoryCliRequest("history", [
        "source",
        "--revision",
        revision,
        "--record",
        record,
        "--path",
        "src/App.tsx",
        "--offset",
        "64",
        "--limit",
        "512",
      ]),
    ).toEqual({
      kind: "read_history",
      query: {
        kind: "source",
        selector: { acceptedRevisionId: revision, acceptedRecordId: record },
        path: "src/App.tsx",
        offset: 64,
        limit: 512,
      },
    });
    expect(
      parseHistoryCliRequest("history", [
        "complete",
        "--id",
        "milestone-1",
        "--version",
        "2",
        "--revision",
        revision,
        "--record",
        record,
        "--operation-id",
        "complete-1",
      ]),
    ).toEqual({
      kind: "update_history",
      operationId: "complete-1",
      operation: {
        kind: "complete-milestone",
        milestoneId: "milestone-1",
        expectedVersion: 2,
        target: { acceptedRevisionId: revision, acceptedRecordId: record },
      },
    });
    expect(
      parseHistoryCliRequest("restore", [
        "milestone",
        "--id",
        "milestone-1",
        "--operation-id",
        "restore-1",
      ]),
    ).toEqual({
      kind: "restore_revision",
      operationId: "restore-1",
      target: { kind: "milestone", milestoneId: "milestone-1" },
    });
    expect(
      parseHistoryCliRequest("restore", [
        "milestone",
        "--id",
        "milestone-1",
        "--operation-id",
        "restore-1",
        "--confirm-assessment",
        assessment,
        "--confirm-reasons",
        '["data-change","visibility-widening"]',
      ]),
    ).toEqual({
      kind: "restore_revision",
      operationId: "restore-1",
      target: { kind: "milestone", milestoneId: "milestone-1" },
      confirmation: { assessmentId: assessment, reasons: ["data-change", "visibility-widening"] },
    });
  });

  test("names a revision by --at <ref> on revision, source, annotate, view and restore", () => {
    expect(parseHistoryCliRequest("history", ["revision", "--at", "#3"])).toEqual({
      kind: "read_history",
      query: { kind: "revision", selector: { ref: "#3" } },
    });
    expect(
      parseHistoryCliRequest("history", ["source", "--at", "a49aeaf", "--path", "src/App.tsx"]),
    ).toMatchObject({ query: { kind: "source", selector: { ref: "a49aeaf" } } });
    expect(
      parseHistoryCliRequest("history", [
        "annotate",
        "--at",
        "#3",
        "--version",
        "0",
        "--title",
        "Named",
        "--operation-id",
        "annotate-1",
      ]),
    ).toEqual({
      kind: "update_history",
      operationId: "annotate-1",
      operation: {
        kind: "annotate-revision",
        selector: { ref: "#3" },
        expectedVersion: 0,
        metadata: { title: "Named" },
      },
    });
    expect(
      parseHistoryCliRequest("view", ["revision", "--at", "a49a", "--operation-id", "view-1"]),
    ).toEqual({
      kind: "view_revision",
      operationId: "view-1",
      target: { kind: "revision", selector: { ref: "a49a" } },
    });
    const restore = parseHistoryCliRequest("restore", [
      "revision",
      "--at",
      "#3",
      "--operation-id",
      "restore-1",
    ]);
    expect(restore).toEqual({
      kind: "restore_revision",
      operationId: "restore-1",
      target: { kind: "revision", selector: { ref: "#3" } },
    });
    // A confirmation's retry repeats the ref.
    expect(
      formatHistoryCliResult(
        restore,
        {
          revision: 2,
          outcome: "served",
          value: {
            outcome: "confirmation-required",
            target: { acceptedRevisionId: revision, acceptedRecordId: record },
            targetSequence: 3,
            confirmation: { assessmentId: assessment, reasons: ["data-change"] },
          },
        },
        false,
      ).find((line) => line.startsWith("retry:")),
    ).toContain("karst restore revision --at '#3' --operation-id restore-1");
    // --at excludes --revision and --record; a short or malformed ref refuses before a write.
    for (const args of [
      ["revision", "--at", "#3", "--revision", revision],
      ["revision", "--at", "#3", "--record", record],
      ["revision", "--at", "a49"],
      ["revision", "--at", "#x"],
    ])
      expect(() => parseHistoryCliRequest("history", args)).toThrow();
    expect(() =>
      parseHistoryCliRequest("restore", [
        "revision",
        "--at",
        "#3",
        "--revision",
        revision,
        "--record",
        record,
      ]),
    ).toThrow("--at excludes --revision and --record");
    expect(() =>
      parseHistoryCliRequest("restore", ["milestone", "--id", "milestone-1", "--at", "#3"]),
    ).toThrow("--at applies only to a revision target");
    expect(() =>
      parseHistoryCliRequest("history", ["complete", "--id", "m", "--version", "0", "--at", "#3"]),
    ).toThrow("unknown option --at");
  });

  test("rejects ambiguous and unowned fields before a write", () => {
    expect(() =>
      parseHistoryCliRequest("history", [
        "complete",
        "--id",
        "milestone-1",
        "--version",
        "2",
        "--revision",
        revision,
      ]),
    ).toThrow();
    expect(() => parseHistoryCliRequest("view", ["latest", "--id", "milestone-1"])).toThrow();
    expect(() =>
      parseHistoryCliRequest("history", [
        "source",
        "--revision",
        revision,
        "--record",
        record,
        "--path",
        "src/App.tsx",
        "--limit",
        "65537",
      ]),
    ).toThrow();
    expect(() =>
      parseHistoryCliRequest("restore", [
        "view",
        "--confirm-assessment",
        assessment,
        "--confirm-reasons",
        '["data-change"]',
      ]),
    ).toThrow();
    expect(() =>
      parseHistoryCliRequest("restore", [
        "view",
        "--operation-id",
        "restore-1",
        "--confirm-assessment",
        assessment,
        "--confirm-reasons",
        '["z","a"]',
      ]),
    ).toThrow();
  });

  test("renders restore outcomes distinctly and preserves structured JSON", () => {
    const request = parseHistoryCliRequest("restore", [
      "milestone",
      "--id",
      "ms1_one",
      "--operation-id",
      "restore-1",
    ]);
    const accepted = {
      revision: 2 as const,
      outcome: "served" as const,
      value: {
        outcome: "accepted",
        target: { acceptedRevisionId: revision, acceptedRecordId: record },
        accepted: { acceptedRevisionId: revision, acceptedRecordId: record },
        revisionAnnotation: { title: "Restore release" },
      },
    };
    expect(formatHistoryCliResult(request, accepted, false)[0]).toContain(
      "restore accepted a new revision",
    );
    expect(
      formatHistoryCliResult(
        request,
        {
          ...accepted,
          value: {
            outcome: "unchanged",
            target: accepted.value.target,
            accepted: accepted.value.accepted,
          },
        },
        false,
      )[0],
    ).toContain("restore unchanged");
    expect(
      formatHistoryCliResult(
        request,
        {
          revision: 2,
          outcome: "refused",
          diagnostics: [
            {
              code: "KST_HISTORY_STATE_CONFLICT",
              fault: "user",
              message: "Target unavailable",
              repair: { id: "choose-history-target", params: {} },
            },
          ],
        },
        false,
      )[0],
    ).toContain("restore_revision refused: KST_HISTORY_STATE_CONFLICT");
    expect(JSON.parse(formatHistoryCliResult(request, accepted, true)[0]!)).toMatchObject({
      operationId: "restore-1",
      outcome: "served",
      value: { outcome: "accepted" },
    });
    const held = formatHistoryCliResult(
      request,
      {
        revision: 2,
        outcome: "served",
        value: {
          outcome: "confirmation-required",
          target: accepted.value.target,
          confirmation: { assessmentId: assessment, reasons: ["data-change"] },
        },
      },
      false,
    );
    expect(held[0]).toContain("restore confirmation required; no revision accepted");
    expect(held.join("\n")).toContain("--operation-id restore-1");
    expect(held.join("\n")).toContain("--confirm-assessment");
  });

  test("takes a person's misfit choices and prints every misfit with its options and blocks", () => {
    const choices = '{"enum/todo/status/archived":{"action":"map-value","to":"done"}}';
    expect(
      parseHistoryCliRequest("restore", [
        "revision",
        "--revision",
        revision,
        "--record",
        record,
        "--operation-id",
        "undo-1",
        "--confirm-assessment",
        assessment,
        "--confirm-reasons",
        "[]",
        "--confirm-choices",
        choices,
      ]),
    ).toEqual({
      kind: "restore_revision",
      operationId: "undo-1",
      target: {
        kind: "revision",
        selector: { acceptedRevisionId: revision, acceptedRecordId: record },
      },
      confirmation: { assessmentId: assessment, reasons: [], choices: JSON.parse(choices) },
    });
    expect(() =>
      parseHistoryCliRequest("restore", [
        "revision",
        "--revision",
        revision,
        "--record",
        record,
        "--operation-id",
        "undo-1",
        "--confirm-choices",
        choices,
      ]),
    ).toThrow(/--confirm-assessment/u);
    const request = parseHistoryCliRequest("restore", [
      "revision",
      "--revision",
      revision,
      "--record",
      record,
      "--operation-id",
      "undo-1",
    ]);
    const held = formatHistoryCliResult(
      request,
      {
        revision: 2,
        outcome: "served",
        value: {
          outcome: "confirmation-required",
          target: { acceptedRevisionId: revision, acceptedRecordId: record },
          confirmation: {
            assessmentId: assessment,
            reasons: [],
            misfits: [
              {
                id: "enum/todo/status/archived",
                kind: "enum",
                entity: "todo",
                field: "status",
                value: "archived",
                rows: 3,
                options: [{ action: "map-value", to: "done", rows: 3 }],
                blockedBy: [{ entity: "comment", field: "todo", rows: 1 }],
              },
              {
                id: "enum/todo/shares/ben",
                kind: "enum",
                entity: "todo",
                field: "shares",
                value: "ben",
                rows: 2,
                options: [{ action: "delete-rows", rows: 2 }],
                emptying: 1,
              },
              {
                id: "not-null/todo/tags",
                kind: "not-null",
                entity: "todo",
                field: "tags",
                rows: 1,
                options: [
                  { action: "set-value", input: "values", values: ["home", "work"], rows: 1 },
                ],
              },
              {
                id: "removed-data/todo/",
                kind: "removed-data",
                entity: "todo",
                field: "",
                rows: 2,
                options: [{ action: "delete-removed", rows: 2 }],
              },
            ],
          },
        },
      },
      false,
    ).join("\n");
    expect(held).toContain(
      'misfit enum/todo/status/archived: 3 row(s) of todo.status do not fit (value "archived")',
    );
    expect(held).toContain(`option {"action":"map-value","to":"done"}: 3 row(s)`);
    expect(held).toContain("delete not offered: 1 row(s) of comment.todo reference these rows");
    expect(held).toContain(
      "misfit removed-data/todo/: removed entity todo holds 2 row(s); removed data is set to be deleted",
    );
    expect(held).toContain(`option {"action":"delete-removed"}: 2 row(s)`);
    expect(held).toContain(
      "remove-value not offered: 1 row(s) hold no value that stays in required field shares",
    );
    expect(held).toContain(
      `option {"action":"set-value","value":<a non-empty array of "home", "work">}: 1 row(s)`,
    );
    expect(held).toContain(
      `karst restore revision --revision ${revision} --record ${record} --operation-id undo-1 ` +
        `--confirm-assessment ${assessment} --confirm-reasons '[]' ` +
        `--confirm-choices '{"enum/todo/status/archived":<option>,"enum/todo/shares/ben":<option>,"not-null/todo/tags":<option>,"removed-data/todo/":<option>}'`,
    );
  });

  test("takes rename answers with --confirm-renames and prints rename questions before misfits", () => {
    const renames = '{"rename/field/Todo/title":{"action":"rename","to":"name"}}';
    expect(
      parseHistoryCliRequest("restore", [
        "revision",
        "--revision",
        revision,
        "--record",
        record,
        "--operation-id",
        "undo-1",
        "--confirm-assessment",
        assessment,
        "--confirm-reasons",
        "[]",
        "--confirm-renames",
        renames,
      ]),
    ).toEqual({
      kind: "restore_revision",
      operationId: "undo-1",
      target: {
        kind: "revision",
        selector: { acceptedRevisionId: revision, acceptedRecordId: record },
      },
      confirmation: { assessmentId: assessment, reasons: [], renames: JSON.parse(renames) },
    });
    const request = parseHistoryCliRequest("restore", [
      "revision",
      "--revision",
      revision,
      "--record",
      record,
      "--operation-id",
      "undo-1",
    ]);
    const question = {
      id: "rename/field/Todo/title",
      kind: "field",
      entity: "Todo",
      from: "title",
      options: [{ action: "rename", to: "name" }, { action: "unrelated" }],
    };
    const target = { acceptedRevisionId: revision, acceptedRecordId: record };
    const asked = formatHistoryCliResult(
      request,
      {
        revision: 2,
        outcome: "served",
        value: {
          outcome: "confirmation-required",
          target,
          confirmation: { assessmentId: assessment, reasons: [], renameQuestions: [question] },
        },
      },
      false,
    ).join("\n");
    expect(asked).toContain(
      "rename question rename/field/Todo/title: field Todo.title is removed; is it renamed?",
    );
    expect(asked).toContain(`option {"action":"unrelated"}`);
    expect(asked).toContain(
      `--confirm-reasons '[]' --confirm-renames '{"rename/field/Todo/title":<option>}'`,
    );
    // Misfits listed under the answers taken: the retry sends the answers again with the choices.
    const listed = formatHistoryCliResult(
      request,
      {
        revision: 2,
        outcome: "served",
        value: {
          outcome: "confirmation-required",
          target,
          confirmation: {
            assessmentId: assessment,
            reasons: [],
            renames: JSON.parse(renames),
            misfits: [
              {
                id: "enum/Todo/status/archived",
                kind: "enum",
                entity: "Todo",
                field: "status",
                value: "archived",
                rows: 1,
                options: [{ action: "map-value", to: "open", rows: 1 }],
              },
            ],
          },
        },
      },
      false,
    ).join("\n");
    expect(listed).toContain(
      `--confirm-renames '${renames}' --confirm-choices '{"enum/Todo/status/archived":<option>}'`,
    );
  });

  test("renders a history-sourced restore whose source delivery is not-applicable", () => {
    const request = parseHistoryCliRequest("restore", [
      "revision",
      "--revision",
      revision,
      "--record",
      record,
      "--operation-id",
      "restore-history",
    ]);
    const selector = { acceptedRevisionId: revision, acceptedRecordId: record };
    const result = {
      revision: 2 as const,
      outcome: "served" as const,
      value: {
        outcome: "accepted",
        target: selector,
        accepted: selector,
        delivery: {
          sourceSynchronization: { kind: "not-applicable" },
          application: { kind: "active" },
          servedPromotion: { kind: "served" },
        },
      },
    };
    expect(formatHistoryCliResult(request, result, false)[0]).toBe(
      `restore accepted a new revision (${record})`,
    );
    expect(JSON.parse(formatHistoryCliResult(request, result, true)[0]!)).toMatchObject({
      value: { delivery: { sourceSynchronization: { kind: "not-applicable" } } },
    });
  });
});

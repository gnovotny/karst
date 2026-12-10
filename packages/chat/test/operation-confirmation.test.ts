import { describe, expect, it } from "vitest";

import type { SourceTargetResultV1 } from "@karst/authoring-surface/source-target-contract";
import { ownHelmCommandRequestV1 } from "../src/protocol";
import {
  confirmOperationCommand,
  operationConfirmOutcome,
  pendingMisfitConfirmation,
} from "../src/operation-confirmation";

const operationId = `ati1_b3:${"1".repeat(32)}`;
const archived = {
  id: "enum/todo/status/archived",
  kind: "enum" as const,
  entity: "todo",
  field: "status",
  value: "archived",
  rows: 3,
  options: [
    { action: "map-value" as const, to: "done", rows: 3 },
    { action: "delete-rows" as const, rows: 3 },
  ],
};
const result = (
  status: SourceTargetResultV1["status"],
  confirmation?: SourceTargetResultV1["confirmation"],
) =>
  ({
    revision: 1,
    target: { kind: "project" },
    basis: { kind: "project" },
    status,
    draft: { generation: 1, dirty: true, invalidated: false },
    diagnostics: [],
    ...(confirmation === undefined ? {} : { confirmation }),
  }) as unknown as SourceTargetResultV1;
const reply = (data: unknown) =>
  ({
    ok: true as const,
    response: { id: "c", ok: true as const, command: "confirm_operation" as const, data },
  }) as never;
const failureText = () => "refused by the service";

describe("an agent change's misfit confirmation answered by the person", () => {
  it("is offered only for a held result that lists misfits", () => {
    const assessmentId = `aa2_b3:${"2".repeat(32)}` as const;
    expect(
      pendingMisfitConfirmation(
        result("confirmation-required", {
          operationId,
          assessmentId,
          reasons: [],
          misfits: [archived],
        }),
      ),
    ).toEqual({ operationId, reasons: [], misfits: [archived], renameQuestions: [] });
    // Policy reasons alone are the agent's to relay after approval; a saved result holds nothing.
    expect(
      pendingMisfitConfirmation(
        result("confirmation-required", {
          operationId,
          assessmentId,
          reasons: ["removes-authored-objects"],
        }),
      ),
    ).toBeNull();
    expect(pendingMisfitConfirmation(result("saved"))).toBeNull();
  });

  it("sends a command the panel wire decodes exactly", () => {
    const choices = { [archived.id]: { action: "map-value" as const, to: "done" } };
    const command = confirmOperationCommand(operationId, choices);
    expect(command).toEqual({ type: "confirm_operation", operationId, choices });
    expect(ownHelmCommandRequestV1({ id: "c", command }).command).toEqual(command);
    // No choices: the service lists the misfits again.
    expect(confirmOperationCommand(operationId, {})).toEqual({
      type: "confirm_operation",
      operationId,
    });
    expect(() =>
      ownHelmCommandRequestV1({
        id: "c",
        command: { type: "confirm_operation", operationId, choices: [] },
      }),
    ).toThrow(/choices/u);
    expect(() =>
      ownHelmCommandRequestV1({
        id: "c",
        command: {
          type: "confirm_operation",
          operationId,
          choices: { [archived.id]: { action: "map-value", to: "done", extra: 1 } },
        },
      }),
    ).toThrow();
  });

  it("reads the reply, never showing saved unless the service saved", () => {
    expect(
      operationConfirmOutcome(reply({ status: "saved", diagnostics: [] }), failureText),
    ).toEqual({ kind: "saved" });
    expect(
      operationConfirmOutcome(
        reply({
          status: "confirmation-required",
          confirmation: { assessmentId: "a", reasons: [], misfits: [archived] },
          diagnostics: [
            { code: "KST_CONFIRMATION_STALE", message: "The rows that do not fit changed" },
          ],
        }),
        failureText,
      ),
    ).toEqual({
      kind: "asks-again",
      misfits: [archived],
      renameQuestions: [],
      message: "KST_CONFIRMATION_STALE: The rows that do not fit changed",
    });
    expect(
      operationConfirmOutcome(
        reply({
          status: "refused",
          diagnostics: [{ code: "KST_HISTORY_STATE_CONFLICT", message: "database unavailable" }],
        }),
        failureText,
      ),
    ).toEqual({ kind: "refused", message: "KST_HISTORY_STATE_CONFLICT: database unavailable" });
    expect(
      operationConfirmOutcome(reply({ status: "unavailable", diagnostics: [] }), failureText),
    ).toMatchObject({ kind: "refused" });
    expect(
      operationConfirmOutcome(
        reply({
          status: "confirmation-required",
          confirmation: { misfits: [{ id: 1 }] },
          diagnostics: [],
        }),
        failureText,
      ),
    ).toMatchObject({ kind: "refused", message: expect.stringMatching(/malformed/u) });
    expect(operationConfirmOutcome(reply(undefined), failureText)).toMatchObject({
      kind: "refused",
    });
    expect(
      operationConfirmOutcome(
        { ok: false, failure: { kind: "transport", message: "x" } } as never,
        failureText,
      ),
    ).toEqual({ kind: "refused", message: "refused by the service" });
  });
});

describe("an agent change's rename questions answered by the person", () => {
  const assessmentId = `aa2_b3:${"2".repeat(32)}` as const;
  const question = {
    id: "rename/field/Todo/title",
    kind: "field" as const,
    entity: "Todo",
    from: "title",
    options: [{ action: "rename" as const, to: "name" }, { action: "unrelated" as const }],
  };
  const answers = { [question.id]: { action: "rename" as const, to: "name" } };

  it("is offered for a held result that lists rename questions, even without misfits or reasons", () => {
    expect(
      pendingMisfitConfirmation(
        result("confirmation-required", {
          operationId,
          assessmentId,
          reasons: [],
          renameQuestions: [question],
        }),
      ),
    ).toEqual({ operationId, reasons: [], misfits: [], renameQuestions: [question] });
  });

  it("sends the answers alone, then the choices with the answers taken, as the panel wire decodes them", () => {
    const first = confirmOperationCommand(operationId, {}, answers);
    expect(first).toEqual({ type: "confirm_operation", operationId, renames: answers });
    expect(ownHelmCommandRequestV1({ id: "c", command: first }).command).toEqual(first);
    const choices = { [archived.id]: { action: "map-value" as const, to: "done" } };
    const second = confirmOperationCommand(operationId, choices, answers);
    expect(ownHelmCommandRequestV1({ id: "c", command: second }).command).toEqual({
      type: "confirm_operation",
      operationId,
      choices,
      renames: answers,
    });
    expect(() =>
      ownHelmCommandRequestV1({
        id: "c",
        command: { type: "confirm_operation", operationId, renames: [] },
      }),
    ).toThrow(/renames/u);
  });

  it("passes the prefilled choices through, and refuses a key no listed misfit has", () => {
    const prefilled = { [archived.id]: { action: "delete-rows" as const } };
    expect(
      pendingMisfitConfirmation(
        result("confirmation-required", {
          operationId,
          assessmentId: `aa2_b3:${"a".repeat(32)}`,
          reasons: [],
          misfits: [archived],
          prefilledChoices: prefilled,
        }),
      ),
    ).toEqual({
      operationId,
      reasons: [],
      misfits: [archived],
      renameQuestions: [],
      prefilledChoices: prefilled,
    });
    expect(
      pendingMisfitConfirmation(
        result("confirmation-required", {
          operationId,
          assessmentId: `aa2_b3:${"a".repeat(32)}`,
          reasons: [],
          misfits: [archived],
          prefilledChoices: {},
        }),
      ),
    ).not.toHaveProperty("prefilledChoices");
    // The result's prefill is read by listed misfit id: a choice for a row the form does not show
    // never reaches it, and one naming no listed misfit leaves no prefill.
    const prefilledOf = (prefilledChoices: Record<string, { action: "delete-rows" }>) =>
      pendingMisfitConfirmation(
        result("confirmation-required", {
          operationId,
          assessmentId: `aa2_b3:${"a".repeat(32)}`,
          reasons: [],
          misfits: [archived],
          prefilledChoices,
        }),
      )?.prefilledChoices;
    expect(prefilledOf({ ...prefilled, "enum/other/x/y": { action: "delete-rows" } })).toEqual(
      prefilled,
    );
    expect(prefilledOf({ "enum/other/x/y": { action: "delete-rows" } })).toBeUndefined();
    const asks = (prefilledChoices: unknown, misfits: unknown[] = [archived]) =>
      operationConfirmOutcome(
        reply({
          status: "confirmation-required",
          diagnostics: [],
          confirmation: { assessmentId: "a", reasons: [], misfits, prefilledChoices },
        }),
        failureText,
      );
    expect(asks(prefilled)).toEqual({
      kind: "asks-again",
      misfits: [archived],
      renameQuestions: [],
      prefilledChoices: prefilled,
      message: "The change still needs confirmation",
    });
    expect(asks(undefined)).not.toHaveProperty("prefilledChoices");
    for (const bad of [
      { "enum/other/x/y": { action: "delete-rows" } },
      { ...prefilled, "enum/other/x/y": { action: "delete-rows" } },
      {},
      { [archived.id]: { action: "rename" } },
    ])
      expect(asks(bad)).toMatchObject({
        kind: "refused",
        message: expect.stringMatching(/malformed/u),
      });
    // Beside no misfits there is nothing to prefill.
    expect(asks(prefilled, [])).toMatchObject({ kind: "refused" });
  });

  it("reads misfits listed under the answers taken, with the answers to send again", () => {
    expect(
      operationConfirmOutcome(
        reply({
          status: "confirmation-required",
          diagnostics: [],
          confirmation: { assessmentId: "a", reasons: [], misfits: [archived], renames: answers },
        }),
        failureText,
      ),
    ).toEqual({
      kind: "asks-again",
      misfits: [archived],
      renameQuestions: [],
      renames: answers,
      message: "Renames taken; now choose what happens to the rows that do not fit",
    });
    expect(
      operationConfirmOutcome(
        reply({
          status: "confirmation-required",
          diagnostics: [],
          confirmation: {
            assessmentId: "a",
            reasons: [],
            renameQuestions: [{ ...question, kind: "table" }],
          },
        }),
        failureText,
      ),
    ).toMatchObject({ kind: "refused", message: expect.stringMatching(/malformed/u) });
  });
});

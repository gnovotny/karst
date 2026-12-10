import { describe, expect, it } from "vitest";
import { confirmHelmOperationV1, projectDraftControlStatus } from "../src/project-patch-control.js";
import {
  decodeProjectControlRequest,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  projectAgentWorkingDraftConfirmationStatusFrom,
} from "../src/control-protocol.js";

const OPERATION = `ati1_b3:${"1".repeat(32)}` as const;
const HEAD = {
  sessionId: "patch",
  walEpoch: "wal",
  seq: 1,
  projectId: `npr2_b3:${"2".repeat(32)}`,
} as const;

describe("working-draft control projection", () => {
  it("lists every confirmable working-draft acceptance, not only the first", () => {
    const second = `ati1_b3:${"5".repeat(32)}` as const;
    const status = projectDraftControlStatus([
      {
        revision: 3,
        operationId: OPERATION,
        basis: HEAD,
        confirmation: {
          assessmentId: `aa2_b3:${"4".repeat(32)}`,
          reasons: ["authority-expansion"],
        },
      },
      {
        revision: 3,
        operationId: second,
        basis: HEAD,
        confirmation: { assessmentId: `aa2_b3:${"6".repeat(32)}`, reasons: ["data-loss"] },
      },
    ]);
    // One process serves several conversations: returning one operation would
    // make the second conversation's acceptance unconfirmable.
    expect(status).toEqual({
      kind: "agent-working-draft",
      operations: [
        {
          operationId: OPERATION,
          basis: HEAD,
          classification: { reasons: ["authority-expansion"] },
        },
        { operationId: second, basis: HEAD, classification: { reasons: ["data-loss"] } },
      ],
    });
    // No hold instant and no expiry: revision 3 parks nothing.
    expect(Object.keys(status.operations[0]!)).toEqual(["operationId", "basis", "classification"]);
    expect(projectAgentWorkingDraftConfirmationStatusFrom(status)).toEqual(status);
    expect(() => projectDraftControlStatus([])).toThrow(/at least one operation/u);
  });

  it("lists an operation's misfit rows, without policy reasons when only they ask", () => {
    const misfit = {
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
    const status = projectDraftControlStatus([
      {
        revision: 3,
        operationId: OPERATION,
        basis: HEAD,
        confirmation: { assessmentId: `aa2_b3:${"4".repeat(32)}`, reasons: [], misfits: [misfit] },
      },
    ]);
    expect(status.operations[0]!.classification).toEqual({ reasons: [], misfits: [misfit] });
    expect(projectAgentWorkingDraftConfirmationStatusFrom(status)).toEqual(status);
    // Empty reasons mean only misfits ask; without misfits they are malformed.
    expect(() =>
      projectAgentWorkingDraftConfirmationStatusFrom({
        kind: "agent-working-draft",
        operations: [{ operationId: OPERATION, basis: HEAD, classification: { reasons: [] } }],
      } as never),
    ).toThrow(/non-empty/u);
  });

  it("carries the person's misfit choices on a working-draft confirm request, exactly", () => {
    const request = {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "confirm" as const,
      operationId: OPERATION,
      choices: { "enum/todo/status/archived": { action: "map-value" as const, to: "done" } },
    };
    expect(decodeProjectControlRequest(encodeProjectControlRequest(request))).toEqual(request);
    const { choices: _choices, ...bare } = request;
    expect(decodeProjectControlRequest(encodeProjectControlRequest(bare))).toEqual(bare);
    expect(() =>
      decodeProjectControlRequest(
        encodeProjectControlRequest({
          ...request,
          choices: { "enum/todo/status/archived": { action: "rename" } },
        } as never),
      ),
    ).toThrow(/choices are invalid/u);
  });
});

describe("the Helm confirm reply", () => {
  const misfit = {
    id: "enum/todo/status/archived",
    kind: "enum" as const,
    entity: "todo",
    field: "status",
    value: "archived",
    rows: 3,
    options: [{ action: "delete-rows" as const, rows: 3 }],
  };
  const asking = (prefilledChoices?: Record<string, { action: "delete-rows" }>) =>
    ({
      confirm: async () => ({
        status: "confirmation-required",
        diagnostics: [],
        confirmation: {
          operationId: OPERATION,
          assessmentId: `aa2_b3:${"4".repeat(32)}`,
          reasons: [],
          misfits: [misfit],
          ...(prefilledChoices === undefined ? {} : { prefilledChoices }),
        },
      }),
    }) as never;
  it("carries the prefilled choices beside the misfits, and omits an empty record", async () => {
    const prefilled = { [misfit.id]: { action: "delete-rows" as const } };
    expect(await confirmHelmOperationV1(asking(prefilled), OPERATION, undefined)).toEqual({
      status: "confirmation-required",
      diagnostics: [],
      confirmation: {
        assessmentId: `aa2_b3:${"4".repeat(32)}`,
        reasons: [],
        misfits: [misfit],
        prefilledChoices: prefilled,
      },
    });
    for (const none of [undefined, {}])
      expect(
        (await confirmHelmOperationV1(asking(none), OPERATION, undefined)).confirmation,
      ).not.toHaveProperty("prefilledChoices");
  });
});

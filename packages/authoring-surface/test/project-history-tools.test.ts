import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { describe, expect, it, vi } from "vitest";
import {
  CORE_REQUEST_ARMS_V1,
  createCoreAuthoringSurfaceDefinition,
} from "../src/agent-protocol-core.js";
import { preCapabilityProjection } from "../src/serving.js";
import { protocolHostMutationCompletionOf, type ProtocolHost } from "../src/final-protocol-host.js";
import type { ProjectHistoryRequestV1 } from "../src/project-history-contract.js";
import type { ToolInvocationContextV1 } from "../src/tool-invocation-context-v1.js";

const context: ToolInvocationContextV1 = {
  revision: 1,
  invocationId: `ati1_b3:${"a".repeat(32)}`,
  transport: "program-direct",
};
const selector = {
  acceptedRevisionId: `apr2_b3:${"b".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
};
const confirmation = {
  assessmentId: `aa2_b3:${"d".repeat(32)}`,
  reasons: ["data-change", "visibility-widening"],
};
function fixture() {
  const history = vi.fn(async (request: ProjectHistoryRequestV1) => ({
    revision: 1 as const,
    outcome: "served" as const,
    value: request,
  }));
  const reprint = vi.fn(async () => ({
    kind: "refused",
    diagnostics: [
      {
        code: "KST_HISTORY_STATE_CONFLICT",
        fault: "user",
        message: "Historical view",
        repair: { id: "resolve-history-state", params: { reason: "historical-mode" } },
      },
    ],
  }));
  const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface({
    history,
    reprint,
  } as unknown as ProtocolHost);
  return { surface, history, reprint };
}

describe("shared history tools", () => {
  it("dispatches reads, annotation controls, view selection and restoration through the same grammar", async () => {
    const f = fixture();
    const requests = [
      { kind: "read_history", query: { kind: "revisions", limit: 7 } },
      {
        kind: "read_history",
        query: {
          kind: "milestone-members",
          milestoneId: "ms1_chosen",
          limit: 7,
          cursor: { observationVersion: 3, afterSequence: 0 },
        },
      },
      {
        kind: "update_history",
        operationId: "edit",
        operation: {
          kind: "annotate-revision",
          selector,
          expectedVersion: 2,
          metadata: { title: null, description: "new note", milestoneId: null },
        },
      },
      {
        kind: "view_revision",
        operationId: "view",
        target: { kind: "milestone", milestoneId: "ms1_chosen" },
      },
      {
        kind: "restore_revision",
        operationId: "restore",
        target: { kind: "view" },
        metadata: { title: "Restore chosen view" },
      },
      {
        kind: "restore_revision",
        operationId: "restore",
        target: { kind: "view" },
        metadata: { title: "Restore chosen view" },
        confirmation,
      },
    ];
    for (const { kind, ...args } of requests) {
      const response = await f.surface.call(kind, args, context);
      expect(response).toMatchObject({ outcome: "served", value: { kind, ...args } });
      expect(f.history).toHaveBeenLastCalledWith({ kind, ...args });
    }
    expect(f.history).toHaveBeenCalledTimes(6);
  });

  it("takes a {ref} wherever a tool names a revision, and refuses a 3-character prefix", async () => {
    const validator = new AjvJsonSchemaValidator();
    const at = (ref: unknown) => ({ ref });
    const calls = (selector: unknown) =>
      [
        ["read_history", { query: { kind: "revision", selector } }],
        ["read_history", { query: { kind: "source", selector, path: "src/App.tsx" } }],
        ["view_revision", { operationId: "view", target: { kind: "revision", selector } }],
        ["restore_revision", { operationId: "restore", target: { kind: "revision", selector } }],
        [
          "update_history",
          {
            operationId: "annotate",
            operation: {
              kind: "annotate-revision",
              selector,
              expectedVersion: 0,
              metadata: { title: "Named" },
            },
          },
        ],
      ] as const;
    const valid = (name: keyof typeof CORE_REQUEST_ARMS_V1, args: unknown) =>
      validator.getValidator(CORE_REQUEST_ARMS_V1[name][0] as never)(args).valid;
    for (const named of [
      selector,
      at("#3"),
      at("#0"),
      at("a49a"),
      at("a49aeaf"),
      at("f".repeat(32)),
    ])
      for (const [name, args] of calls(named)) expect(valid(name, args), name).toBe(true);
    for (const named of [
      at("a49"),
      at("#"),
      at("A49A"),
      at("g49a"),
      at("f".repeat(33)),
      at(3),
      { ref: "#3", acceptedRevisionId: selector.acceptedRevisionId },
    ])
      for (const [name, args] of calls(named)) expect(valid(name, args), name).toBe(false);
    // complete-milestone keeps the full selector.
    expect(
      valid("update_history", {
        operationId: "complete",
        operation: {
          kind: "complete-milestone",
          milestoneId: "m",
          expectedVersion: 0,
          target: at("#3"),
        },
      }),
    ).toBe(false);

    const f = fixture();
    for (const [name, args] of calls(at("#3"))) {
      expect(await f.surface.call(name, args, context)).toMatchObject({ outcome: "served" });
      expect(f.history.mock.lastCall?.[0]).toMatchObject({ kind: name, ...args });
    }
    for (const [name, args] of calls(at("a49")))
      expect(await f.surface.call(name, args, context)).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_HISTORY_REQUEST_INVALID" }],
      });
    expect(f.history).toHaveBeenCalledTimes(5);
  });

  it("refuses invalid metadata and attempts to change a tool's operation before the host", async () => {
    const f = fixture();
    for (const args of [
      { operationId: "create", operation: { kind: "create-milestone", title: "  " } },
      {
        kind: "read_history",
        operationId: "create",
        operation: { kind: "create-milestone", title: "A" },
      },
      { operationId: "create", operation: { kind: "create-milestone", title: "A", unknown: true } },
    ])
      expect(await f.surface.call("update_history", args, context)).toMatchObject({
        outcome: "refused",
      });
    expect(f.history).not.toHaveBeenCalled();
  });

  it("carries reprint metadata separately while binding the parsed request bytes", async () => {
    const f = fixture();
    const args = {
      paths: ["src/App.tsx"],
      metadata: { title: "Format application", description: null, milestoneId: null },
    };
    expect(await f.surface.call("reprint", args, context)).toMatchObject({
      outcome: "served",
      value: { kind: "refused" },
    });
    expect(f.reprint).toHaveBeenCalledWith(
      expect.objectContaining({
        invocationId: context.invocationId,
        paths: args.paths,
        metadata: args.metadata,
        requestBytes: new TextEncoder().encode(JSON.stringify(args)),
      }),
    );
  });

  it("binds a whitespace-padded reprint title as the trimmed title it was validated as", async () => {
    const f = fixture();
    // The padding is far past the retained request bound; only the trimmed title is validated.
    const args = {
      paths: ["src/App.tsx"],
      metadata: { title: `${" ".repeat(200_000)}Format${" ".repeat(200_000)}` },
    };
    expect(await f.surface.call("reprint", args, context)).toMatchObject({
      outcome: "served",
      value: { kind: "refused" },
    });
    const request = (
      f.reprint.mock.calls[0] as unknown as [{ readonly requestBytes: Uint8Array }]
    )[0];
    expect(request.requestBytes.byteLength).toBeLessThan(1024);
    expect(JSON.parse(new TextDecoder().decode(request.requestBytes))).toEqual({
      paths: ["src/App.tsx"],
      metadata: { title: "Format" },
    });
  });

  it.each(["accepted", "unchanged"] as const)(
    "reports a settled %s restore to the transport",
    async (outcome) => {
      const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface(
        {
          history: async () => ({
            revision: 1,
            outcome: "served",
            value: { outcome, accepted: selector, target: selector },
          }),
        } as unknown as ProtocolHost,
      );
      const response = await surface.call(
        "restore_revision",
        { operationId: "restore", target: { kind: "view" } },
        context,
      );
      expect(protocolHostMutationCompletionOf(response)).toBe(
        outcome === "accepted" ? "accepted-delivery-required" : "no-accepted-mutation",
      );
    },
  );

  it("requires an exact sorted restore confirmation and treats a hold as no accepted mutation", async () => {
    const history = vi.fn(async () => ({
      revision: 1 as const,
      outcome: "served" as const,
      value: { outcome: "confirmation-required", target: selector, confirmation },
    }));
    const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface({
      history,
    } as unknown as ProtocolHost);
    const args = { operationId: "restore", target: { kind: "revision", selector }, confirmation };
    const held = await surface.call("restore_revision", args, context);
    expect(held).toMatchObject({ outcome: "served", value: { outcome: "confirmation-required" } });
    expect(protocolHostMutationCompletionOf(held)).toBe("no-accepted-mutation");
    expect(history).toHaveBeenCalledWith({ kind: "restore_revision", ...args });
    for (const invalid of [
      { assessmentId: "bad", reasons: confirmation.reasons },
      { assessmentId: confirmation.assessmentId, reasons: [] },
      { assessmentId: confirmation.assessmentId, reasons: ["z", "a"] },
      { assessmentId: confirmation.assessmentId, reasons: ["a", "a"] },
      { ...confirmation, extra: true },
    ])
      expect(
        await surface.call("restore_revision", { ...args, confirmation: invalid }, context),
      ).toMatchObject({ outcome: "refused" });
    expect(history).toHaveBeenCalledTimes(1);
  });

  it("refuses misfit choices from the agent before the host: only the person answers them", async () => {
    const misfits = [
      {
        id: "enum/todo/status/archived",
        kind: "enum",
        entity: "todo",
        field: "status",
        value: "archived",
        rows: 3,
        options: [
          { action: "map-value", to: "done", rows: 3 },
          { action: "delete-rows", rows: 3 },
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
    ];
    const held = { assessmentId: confirmation.assessmentId, reasons: [], misfits };
    const history = vi.fn(async () => ({
      revision: 1 as const,
      outcome: "served" as const,
      value: { outcome: "confirmation-required", target: selector, confirmation: held },
    }));
    const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface({
      history,
    } as unknown as ProtocolHost);
    const args = { operationId: "undo", target: { kind: "revision", selector } };
    expect(await surface.call("restore_revision", args, context)).toMatchObject({
      outcome: "served",
      value: { confirmation: { misfits } },
    });
    const refused = await surface.call(
      "restore_revision",
      {
        ...args,
        confirmation: {
          assessmentId: confirmation.assessmentId,
          reasons: [],
          choices: { "enum/todo/status/archived": { action: "map-value", to: "done" } },
        },
      },
      context,
    );
    expect(refused).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_HISTORY_REQUEST_INVALID",
          repair: {
            id: "fix-history-request",
            params: { reason: "unsupported-operation", field: "confirmation.choices" },
          },
        },
      ],
    });
    // Deleting removed data is the person's answer too.
    expect(
      await surface.call(
        "restore_revision",
        {
          ...args,
          confirmation: {
            assessmentId: confirmation.assessmentId,
            reasons: [],
            choices: { "removed-data/todo/": { action: "delete-removed" } },
          },
        },
        context,
      ),
    ).toMatchObject({ outcome: "refused", diagnostics: [{ code: "KST_HISTORY_REQUEST_INVALID" }] });
    expect(history).toHaveBeenCalledTimes(1);
  });

  it("serves an accepted restore's coded warnings to the agent", async () => {
    const warning = {
      code: "KST_RENAME_ANSWERS_INVALID",
      fault: "user",
      message: "KST_RENAME_ANSWERS_INVALID: the restore does not rename todo.b to a",
      repair: {
        id: "answer-shape-rename-questions",
        params: { reason: "composed-rename-dropped" },
      },
    };
    const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface({
      history: async () => ({
        revision: 1,
        outcome: "served",
        value: { outcome: "accepted", accepted: selector, target: selector, warnings: [warning] },
      }),
    } as unknown as ProtocolHost);
    const response = await surface.call(
      "restore_revision",
      { operationId: "undo", target: { kind: "revision", selector } },
      context,
    );
    expect(response).toMatchObject({
      outcome: "served",
      value: { outcome: "accepted", warnings: [warning] },
    });
  });

  it("lets the agent answer rename questions on restore_revision", async () => {
    const history = vi.fn(async () => ({
      revision: 1 as const,
      outcome: "served" as const,
      value: { outcome: "accepted", accepted: selector, target: selector },
    }));
    const surface = createCoreAuthoringSurfaceDefinition(preCapabilityProjection()).createSurface({
      history,
    } as unknown as ProtocolHost);
    const args = {
      operationId: "undo",
      target: { kind: "revision", selector },
      confirmation: {
        assessmentId: confirmation.assessmentId,
        reasons: [],
        renames: { "rename/field/Todo/title": { action: "rename", to: "name" } },
      },
    };
    expect(await surface.call("restore_revision", args, context)).toMatchObject({
      outcome: "served",
    });
    expect(history).toHaveBeenCalledWith({ kind: "restore_revision", ...args });
  });
});

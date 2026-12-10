// A program conversation's target admission.
import { describe, expect, it } from "vitest";

import { programTargetAdmission, projectChatTargetScope } from "../src/agent-composition.js";

describe("program conversation targets", () => {
  const context = (key?: string) => ({
    revision: 1 as const,
    transport: "mcp" as const,
    invocationId: `ati1_b3:${"0".repeat(31)}1` as const,
    ...(key === undefined
      ? {}
      : { attachment: { revision: 1 as const, client: "pi" as const, key } }),
  });
  const admission = (projectSource: boolean) =>
    programTargetAdmission({
      programId: "orders",
      projectSource,
      creatingConversation: async (programId) =>
        programId === "form-1"
          ? "conversation-a"
          : programId === "foreign"
            ? "conversation-b"
            : undefined,
    });
  const refusal = (tool: string, target: object) => ({
    code: "KST_TARGET_OUTSIDE_PROGRAM_GRANT",
    fault: "user",
    repair: {
      id: "use-program-conversation-tools",
      params: { reason: "target-not-granted", programId: "orders", tool, target },
    },
  });

  it("admits its own program, programs it created, unnamed creates and the project while granted", async () => {
    const admit = admission(true);
    for (const target of [
      { kind: "program", programId: "orders" },
      { kind: "program", programId: "form-1" },
      { kind: "program" },
      { kind: "project" },
    ] as const) {
      await expect(
        admit(target, context("conversation-a"), "source_edit"),
      ).resolves.toBeUndefined();
    }
  });

  it("refuses KST_TARGET_OUTSIDE_PROGRAM_GRANT target-not-granted another conversation's or an unknown program, a named create, and the project when not granted", async () => {
    const admit = admission(true);
    for (const target of [
      { kind: "program", programId: "foreign" },
      { kind: "program", programId: "unknown" },
      { kind: "program", name: "Orders board" },
    ] as const) {
      await expect(admit(target, context("conversation-a"), "source_edit")).rejects.toMatchObject(
        refusal("source_edit", target),
      );
    }
    // Without an attachment key nothing it created can be recognised.
    await expect(
      admit({ kind: "program", programId: "form-1" }, context(), "apply_patch"),
    ).rejects.toMatchObject(refusal("apply_patch", { kind: "program", programId: "form-1" }));
    await expect(
      admission(false)({ kind: "project" }, context("conversation-a"), "template_search"),
    ).rejects.toMatchObject(refusal("template_search", { kind: "project" }));
  });

  it("refuses a program the chat's owner cannot write, even one it is recorded as creating", async () => {
    const admit = programTargetAdmission({
      programId: "orders",
      projectSource: false,
      creatingConversation: async () => "conversation-a",
      writes: (programId) => programId !== "form-1",
    });
    const target = { kind: "program", programId: "form-1" } as const;
    await expect(admit(target, context("conversation-a"), "source_edit")).rejects.toMatchObject(
      refusal("source_edit", target),
    );
    // Its own program is what it is bound to.
    await expect(
      admit({ kind: "program", programId: "orders" }, context("conversation-a"), "source_edit"),
    ).resolves.toBeUndefined();
  });

  it("gives a chat with no bound program every target but a member's program, which reads as absent", async () => {
    const scope = projectChatTargetScope((programId) =>
      programId === "ada-report" ? "user-ada" : null,
    );
    expect(scope).toMatchObject({
      defaultTarget: { kind: "project" },
      projectTarget: true,
      privateNetworkDenied: false,
    });
    for (const target of [
      { kind: "project" },
      { kind: "program" },
      { kind: "program", name: "Orders board" },
      { kind: "program", programId: "project-report" },
      { kind: "program", programId: "no-such" },
    ] as const) {
      await expect(scope.admit(target, context("chat"), "source_read")).resolves.toBeUndefined();
    }
    await expect(
      scope.admit({ kind: "program", programId: "ada-report" }, context("chat"), "source_read"),
    ).rejects.toMatchObject({
      code: "KST_PROGRAM_HEAD_CONFLICT",
      fault: "user",
      message: "Program ada-report does not exist",
      repair: {
        id: "refresh-program-head",
        params: { reason: "missing", programId: "ada-report", currentHead: null },
      },
    });
  });
});

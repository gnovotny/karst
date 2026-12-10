// The bash card's data mapping: a call's script and result decoded into the view model the card
// renders. No DOM; layout is not pinned here.
import { describe, expect, test } from "vitest";

import { BASH_OUTPUT_COLLAPSE_LINES, bashCardView } from "../src/bash-card";
import { programSaveOf } from "../src/program-links";

const REV = `mpr1_b3:${"c".repeat(32)}`;
const target = { kind: "project" } as const;
const basis = { kind: "project", intent: "update", head: { seq: 3 } };

function mcp(value: Record<string, unknown>): never {
  const text = JSON.stringify(value);
  return {
    content: [{ type: "text", text }],
    details: { mcpTool: "bash", result: { content: [{ type: "text", text }] } },
  } as never;
}

function edit(status: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    revision: 1,
    target,
    status,
    basis,
    draft: { generation: 2, dirty: status !== "saved", invalidated: false },
    diagnostics: [],
    ...(status === "saved" ? { savedBasis: basis } : {}),
    ...extra,
  };
}

function envelope(
  row: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    revision: 1,
    target,
    basis,
    draftBasis: null,
    draft: { generation: 2, dirty: false, invalidated: false },
    diagnostics: { items: [], omittedCount: 0 },
    outcome: "ran",
    rows: [{ stdout: "", stderr: "", exitCode: 0, truncated: false, ...row }],
    ...extra,
  };
}

function call(
  result?: Record<string, unknown>,
  args: unknown = { script: "cat src/App.tsx" },
  partial = false,
) {
  return {
    toolName: "bash",
    args: args as never,
    ...(result === undefined
      ? {}
      : partial
        ? { partialResult: mcp(result) }
        : { result: mcp(result) }),
  };
}

describe("bash card view", () => {
  test("an exploring run shows script, output and no edit", () => {
    const view = bashCardView(
      call(envelope({ stdout: "line\n" }), { script: "ls", view: "accepted" }),
    );
    expect(view.script).toBe("ls");
    expect(view.view).toBe("accepted");
    if (view.result.kind !== "ran") throw new Error("expected ran");
    expect(view.result.run).toMatchObject({
      stdout: { text: "line\n", lines: 1, long: false },
      stderr: null,
      exitCode: 0,
      truncated: false,
      edit: null,
      discardedPaths: [],
    });
  });

  test("a saved edit carries the source_edit result", () => {
    const view = bashCardView(call(envelope({ edit: edit("saved") })));
    if (view.result.kind !== "ran") throw new Error("expected ran");
    expect(view.result.run.edit?.status).toBe("saved");
  });

  test("a drafted edit keeps its diagnostics once and the envelope's own distinct ones", () => {
    const shared = {
      code: "KST_TEST_A",
      fault: "user",
      message: "type error",
      repair: { id: "fix", params: { at: 1 } },
    };
    const view = bashCardView(
      call(
        envelope(
          { edit: edit("drafted", { diagnostics: [shared] }) },
          {
            diagnostics: {
              items: [shared, { code: "KST_TEST_B", fault: "system", message: "note" }],
              omittedCount: 2,
            },
          },
        ),
      ),
    );
    if (view.result.kind !== "ran") throw new Error("expected ran");
    expect(view.result.run.edit?.status).toBe("drafted");
    expect(view.result.run.edit?.diagnostics.map((item) => item.code)).toEqual(["KST_TEST_A"]);
    expect(view.result.diagnostics.items.map((item) => item.code)).toEqual(["KST_TEST_B"]);
    expect(view.result.diagnostics.omittedCount).toBe(2);
  });

  test("a non-zero exit lists the writes it did not submit", () => {
    const view = bashCardView(
      call(envelope({ exitCode: 2, stderr: "boom\n", discardedPaths: ["src/a.ts", "src/b.ts"] })),
    );
    if (view.result.kind !== "ran") throw new Error("expected ran");
    expect(view.result.run).toMatchObject({
      exitCode: 2,
      stderr: { text: "boom\n" },
      edit: null,
      discardedPaths: ["src/a.ts", "src/b.ts"],
    });
  });

  test("long output is marked collapsible and the truncated flag passes through", () => {
    const many = Array.from({ length: BASH_OUTPUT_COLLAPSE_LINES + 1 }, (_, i) => `row ${i}`).join(
      "\n",
    );
    const wide = "x".repeat(5000);
    const view = bashCardView(call(envelope({ stdout: many, stderr: wide, truncated: true })));
    if (view.result.kind !== "ran") throw new Error("expected ran");
    expect(view.result.run.stdout).toMatchObject({
      lines: BASH_OUTPUT_COLLAPSE_LINES + 1,
      long: true,
    });
    expect(view.result.run.stderr).toMatchObject({ lines: 1, long: true });
    expect(view.result.run.truncated).toBe(true);
    const short = bashCardView(
      call(envelope({ stdout: Array(BASH_OUTPUT_COLLAPSE_LINES).fill("a").join("\n") })),
    );
    if (short.result.kind !== "ran") throw new Error("expected ran");
    expect(short.result.run.stdout?.long).toBe(false);
  });

  test("a coded refusal carries its diagnostics and the discarded paths from their params", () => {
    const view = bashCardView(
      call({
        ...envelope({}),
        outcome: "refused",
        rows: [],
        diagnostics: {
          items: [
            {
              code: "KST_BASH_LIMIT_EXCEEDED",
              fault: "user",
              message: "limit",
              repair: {
                id: "narrow-bash-script",
                params: { limit: "output", discardedPaths: ["a.ts"] },
              },
            },
            {
              code: "KST_SOURCE_TARGET_STALE",
              fault: "user",
              message: "moved",
              params: { reason: "draft-moved", discardedPaths: ["a.ts", "b.ts"] },
            },
          ],
          omittedCount: 0,
        },
      }),
    );
    if (view.result.kind !== "refused") throw new Error("expected refused");
    expect(view.result.outcome).toBe("refused");
    expect(view.result.diagnostics.items.map((item) => item.code)).toEqual([
      "KST_BASH_LIMIT_EXCEEDED",
      "KST_SOURCE_TARGET_STALE",
    ]);
    expect(view.result.discardedPaths).toEqual(["a.ts", "b.ts"]);
  });

  test("a draft-moved stale outcome reads as a refusal", () => {
    const view = bashCardView(
      call({
        ...envelope({}),
        outcome: "stale",
        rows: [],
        diagnostics: {
          items: [
            {
              code: "KST_SOURCE_TARGET_STALE",
              fault: "user",
              message: "moved",
              params: { reason: "draft-moved" },
            },
          ],
          omittedCount: 0,
        },
      }),
    );
    expect(view.result).toMatchObject({ kind: "refused", outcome: "stale", discardedPaths: [] });
  });

  test("no result yet: streaming arguments, a running call, an undecodable partial result", () => {
    expect(bashCardView({ toolName: "bash", args: undefined }).result).toEqual({ kind: "none" });
    expect(bashCardView({ toolName: "bash", args: undefined }).script).toBeUndefined();
    expect(bashCardView(call(undefined, { script: "sleep 5" }))).toMatchObject({
      script: "sleep 5",
      result: { kind: "none" },
    });
    expect(
      bashCardView({
        toolName: "bash",
        partialResult: { content: [{ type: "text", text: "partial" }] } as never,
      }).result,
    ).toEqual({ kind: "none" });
  });

  test("a final result that is not a bash result is unreadable and malformed rows are not trusted", () => {
    expect(
      bashCardView({
        toolName: "bash",
        args: { script: "x" },
        result: { content: [{ type: "text", text: "tool failed" }] } as never,
      }).result,
    ).toEqual({ kind: "unreadable" });
    expect(bashCardView(call(envelope({ exitCode: "0" }))).result).toEqual({ kind: "unreadable" });
    expect(bashCardView(call(envelope({ edit: { status: "saved" } }))).result).toEqual({
      kind: "unreadable",
    });
    expect(
      bashCardView(
        call({
          ...envelope({}),
          outcome: "refused",
          rows: [],
          diagnostics: { items: [], omittedCount: 0 },
        }),
      ).result,
    ).toEqual({ kind: "unreadable" });
  });

  test("a dry run's preview arms decode without rows, and a real run's do not", () => {
    const script = { stdout: "line\n", stderr: "", exitCode: 0, truncated: false };
    const { rows: _rows, ...bare } = envelope({});
    const dry = { script: "sed", dryRun: true };
    for (const outcome of ["previewed", "unchanged", "ran", "refused"]) {
      const view = bashCardView(call({ ...bare, outcome, ...script }, dry));
      expect(view.result, outcome).toMatchObject({
        kind: "dry-run",
        dryRun: { outcome },
        run: { stdout: { text: "line\n" }, exitCode: 0, edit: null, discardedPaths: [] },
      });
    }
    expect(bashCardView(call({ ...bare, outcome: "ran", ...script })).result).toEqual({
      kind: "unreadable",
    });
    expect(
      bashCardView(call({ ...bare, outcome: "ran", ...script }, { script: "x", dryRun: false }))
        .result,
    ).toEqual({ kind: "unreadable" });
    expect(bashCardView(call({ ...bare, outcome: "previewed" }, dry)).result).toEqual({
      kind: "unreadable",
    });
    expect(
      bashCardView(call({ ...bare, outcome: "ran", ...script, exitCode: "0" }, dry)).result,
    ).toEqual({ kind: "unreadable" });
  });

  test("a bash edit that saved a program names its revision", () => {
    const program = { kind: "program", programId: "projects" };
    const savedBasis = { kind: "program", intent: "update", head: REV };
    const saved = {
      ...edit("saved"),
      target: program,
      basis: savedBasis,
      savedBasis,
      draft: { generation: 1, dirty: false, invalidated: false },
    };
    const part = (row: Record<string, unknown>) => ({
      toolCallId: "b1",
      toolName: "bash",
      status: "completed" as const,
      argsText: "{}",
      result: mcp({ ...envelope(row), target: program }),
    });
    expect(programSaveOf(part({ edit: saved }))).toEqual({
      programId: "projects",
      revisionId: REV,
    });
    expect(programSaveOf(part({ exitCode: 1 }))).toBeNull();
  });
});

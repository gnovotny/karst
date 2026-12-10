// @vitest-environment jsdom
// Program links in tool cards: a saved
// program's tool call names its revision; the row opens it through the view's program
// links, and without links names it as plain text.
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ActivityCard } from "../src/activity-list";
import { turnActivity, type ActivityTurn } from "../src/activity-model";
import { PROGRAM_SAVE_TOOLS, programSaveOf, ProgramLinksContext } from "../src/program-links";
import type { HelmMessage, HelmToolCall } from "../src/state";
import { ToolBody } from "../src/tool-card";

const REV_B = `mpr1_b3:${"b".repeat(32)}` as const;

afterEach(() => {
  document.body.replaceChildren();
});

function submitResult(toolName: string, value: Record<string, unknown>): Record<string, unknown> {
  const text = JSON.stringify(value);
  return {
    content: [{ type: "text", text }],
    details: { mcpTool: toolName, result: { content: [{ type: "text", text }] } },
  };
}

function saved(programId: string): Record<string, unknown> {
  const savedBasis = { kind: "program", intent: "update", head: REV_B };
  return {
    revision: 1,
    target: { kind: "program", programId },
    status: "saved",
    basis: savedBasis,
    savedBasis,
    draft: { generation: 1, dirty: false, invalidated: false },
    diagnostics: [],
  };
}

test("a saved application_write names its program revision, with its entry's facts beside the envelope; a drafted write, a refused one and a project write name none", () => {
  const part = (result: Record<string, unknown>): HelmToolCall => ({
    toolCallId: "write-1",
    toolName: "application_write",
    status: "completed",
    argsText: "{}",
    result: submitResult("application_write", result) as never,
  });
  const entries = [{ index: 0, outcome: "changed", instance: { id: "i:k0123456789" } }];
  expect(PROGRAM_SAVE_TOOLS.has("application_write")).toBe(true);
  expect(programSaveOf(part({ ...saved("projects"), entries }))).toEqual({
    programId: "projects",
    revisionId: REV_B,
  });
  const { savedBasis: _saved, ...unsaved } = saved("projects");
  expect(programSaveOf(part({ ...unsaved, status: "drafted", entries }))).toBeNull();
  expect(programSaveOf(part({ ...unsaved, status: "refused" }))).toBeNull();
  expect(
    programSaveOf(part({ ...saved("projects"), target: { kind: "project" }, entries })),
  ).toBeNull();
});

test("an ephemeral program's save (a question's form, gone with its invocation) names no program to open", () => {
  const part: HelmToolCall = {
    toolCallId: "edit-1",
    toolName: "source_edit",
    status: "completed",
    argsText: "{}",
    result: submitResult("source_edit", {
      ...saved("cosmic-question-1dc284326d43dc9b"),
      persistence: "ephemeral",
      savedHead: null,
    }) as never,
  };
  expect(programSaveOf(part)).toBeNull();
  const durable: HelmToolCall = {
    ...part,
    result: submitResult("source_edit", { ...saved("projects"), persistence: "durable" }) as never,
  };
  expect(programSaveOf(durable)?.programId).toBe("projects");
});

describe("the saved-program row", () => {
  const call = (): HelmToolCall => ({
    toolCallId: "save-1",
    toolName: "apply_patch",
    status: "completed",
    argsText: "{}",
    result: submitResult("apply_patch", saved("projects")) as never,
  });
  const mount = (element: () => unknown): HTMLElement => {
    const host = document.createElement("div");
    document.body.append(host);
    render(element as never, host);
    flush();
    return host;
  };

  test("without program links it names the program as plain text", () => {
    const host = mount(() => <ToolBody part={call()} consent />);
    expect(host.querySelector("[data-helm-program-save='projects']")?.textContent).toBe(
      "Saved program projects",
    );
    expect(host.querySelector("[data-helm-action='open-tool']")).toBeNull();
  });

  test.each(["apply_patch", "application_write"])(
    "with program links Open tool opens the program a saved %s names",
    (toolName) => {
      const open = vi.fn<(programId: string) => void>();
      const part: HelmToolCall = {
        ...call(),
        toolName,
        result: submitResult(toolName, saved("projects")) as never,
      };
      const host = mount(() => (
        <ProgramLinksContext value={{ open }}>
          <ToolBody part={part} consent />
        </ProgramLinksContext>
      ));
      host
        .querySelector<HTMLButtonElement>(
          "[data-helm-action='open-tool'][data-program='projects']",
        )!
        .click();
      expect(open).toHaveBeenCalledWith("projects");
    },
  );
});

// `BuildDetails.tsx:910-920`: the finished turn's card leads with the primary action.
describe("the turn card", () => {
  const mount = (element: () => unknown): HTMLElement => {
    const host = document.createElement("div");
    document.body.append(host);
    render(element as never, host);
    flush();
    return host;
  };
  const save = (index: number, programId: string) => ({
    kind: "tool" as const,
    key: `a:${index}` as const,
    toolCallId: `s${String(index)}`,
    toolName: "apply_patch",
    status: "completed" as const,
    argsText: "{}",
    result: submitResult("apply_patch", saved(programId)) as never,
  });
  const turn = (live: boolean, ...programs: string[]): ActivityTurn => {
    const messages: HelmMessage[] = [
      {
        role: "user",
        key: "u",
        timestamp: 0,
        parts: [{ kind: "text", key: "u:0", text: "go", final: true }],
      },
      {
        role: "assistant",
        key: "a",
        timestamp: 1,
        parts: programs.map((programId, index) => save(index, programId)),
        provider: "test",
        model: "test",
        stopReason: "stop",
      },
    ];
    const [activity] = turnActivity({
      messages,
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running: false,
    });
    return { ...activity!, live };
  };

  test("offers Open tool for each program the finished turn saved, left of Steps", () => {
    const open = vi.fn<(programId: string) => void>();
    const host = mount(() => (
      <ProgramLinksContext value={{ open }}>
        <ActivityCard turn={turn(false, "orders", "orders")} onView={() => {}} />
      </ProgramLinksContext>
    ));
    const buttons = [...host.querySelectorAll("[data-activity-card] button")];
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(["Open tool", "Steps"]);
    host
      .querySelector<HTMLButtonElement>(
        "[data-helm-program-save='orders'] [data-helm-action='open-tool'][data-program='orders']",
      )!
      .click();
    expect(open).toHaveBeenCalledWith("orders");

    const two = mount(() => (
      <ProgramLinksContext value={{ open }}>
        <ActivityCard turn={turn(false, "orders", "billing")} onView={() => {}} />
      </ProgramLinksContext>
    ));
    expect(
      [...two.querySelectorAll("[data-helm-action='open-tool']")].map((button) =>
        button.textContent?.trim(),
      ),
    ).toEqual(["Open orders", "Open billing"]);
  });

  test("offers none while the turn runs or without program links", () => {
    const live = mount(() => (
      <ProgramLinksContext value={{ open: () => {} }}>
        <ActivityCard turn={turn(true, "orders")} onView={() => {}} />
      </ProgramLinksContext>
    ));
    expect(live.querySelector("[data-helm-action='open-tool']")).toBeNull();
    const plain = mount(() => <ActivityCard turn={turn(false, "orders")} onView={() => {}} />);
    expect(plain.querySelector("[data-helm-action='open-tool']")).toBeNull();
  });
});

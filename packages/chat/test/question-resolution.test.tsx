// @vitest-environment jsdom
// A completed `ask_questions` call keeps its answers in the chat: its tool row shows them as a plain
// list (`QuestionResolution`, `questions.tsx`).
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { QuestionChannel } from "../src/program-question";
import type { HelmChoicesQuestion, HelmQuestion } from "../src/protocol";
import {
  choicesResolutionOf,
  QuestionCard,
  QuestionResolution,
  QuestionsContext,
} from "../src/questions";
import type { HelmToolCall, HelmToolPart } from "../src/state";
import { ToolRow } from "../src/activity-list";
import { toolRowView } from "../src/activity-model";
import { ToolLine } from "../src/tool-card";

afterEach(() => document.body.replaceChildren());

const QUESTIONS = [
  {
    question: "Which direction?",
    options: [{ label: "Warm", recommended: true }, { label: "Minimal" }],
  },
  { question: "Anything else?" },
];

function askCall(result: unknown, status = "completed", toolName = "ask_questions"): HelmToolCall {
  const content = [{ type: "text", text: JSON.stringify(result) }];
  return {
    toolCallId: "ask1",
    toolName,
    status,
    args: { questions: QUESTIONS },
    argsText: "",
    result: {
      content,
      details: { mcpTool: toolName, result: { content, structuredContent: result } },
    },
  } as unknown as HelmToolCall;
}

const ANSWERED = {
  status: "answered",
  answers: [
    { question: "Which direction?", selected: ["Minimal"], custom: "" },
    { question: "Anything else?", selected: [], custom: "" },
  ],
};

describe("choicesResolutionOf", () => {
  test("decodes an answered or skipped call with its questions", () => {
    expect(choicesResolutionOf(askCall(ANSWERED))).toEqual({
      questions: [
        {
          question: "Which direction?",
          options: [{ label: "Warm", recommended: true }, { label: "Minimal" }],
        },
        { question: "Anything else?" },
      ],
      resolution: ANSWERED,
    });
    expect(choicesResolutionOf(askCall({ status: "skipped" }))?.resolution).toEqual({
      status: "skipped",
    });
  });

  test("is null for a typed reply, a running call, another tool or answers that do not decode", () => {
    expect(choicesResolutionOf(askCall({ status: "replied", text: "weekly" }))).toBeNull();
    expect(choicesResolutionOf(askCall(ANSWERED, "running"))).toBeNull();
    expect(choicesResolutionOf(askCall(ANSWERED, "completed", "await_program"))).toBeNull();
    expect(
      choicesResolutionOf(askCall({ status: "answered", answers: [ANSWERED.answers[0]] })),
    ).toBeNull();
    expect(
      choicesResolutionOf(
        askCall({ status: "answered", answers: [{ question: "Which direction?", selected: [3] }] }),
      ),
    ).toBeNull();
  });
});

/** The activity row of `part`, folded unless `open`: a closed question leaves its row folded. */
const toolRow = (call: HelmToolCall, open: boolean) => {
  const part: HelmToolPart = { ...call, kind: "tool", key: "m0:0" };
  return (
    <ToolRow
      row={{
        toolCallId: part.toolCallId,
        part,
        view: toolRowView(part, { live: false }),
        open,
        stream: null,
        question: false,
        input: false,
        nested: [],
      }}
      consent
    />
  );
};

describe("the answered call's row", () => {
  test.each([
    ["a folded ToolRow", (part: HelmToolCall) => toolRow(part, false)],
    ["an open ToolRow", (part: HelmToolCall) => toolRow(part, true)],
    ["ToolLine", (part: HelmToolCall) => <ToolLine part={part} />],
  ])("%s shows the answers once, as a list without option letters", (_, view) => {
    const host = document.createElement("div");
    document.body.append(host);
    render(() => view(askCall(ANSWERED)), host);
    flush();
    expect(host.querySelectorAll("[data-question-resolution]")).toHaveLength(1);
    const summary = host.querySelector("[data-question-resolution='ask1']")!;
    const groups = [...summary.querySelectorAll("[role='group']")].map((group) => [
      group.getAttribute("aria-label"),
      [...group.querySelectorAll("li")].map((answer) => answer.textContent),
      group.textContent,
    ]);
    expect(groups).toEqual([
      ["Which direction?", ["Minimal"], "Which direction?Minimal"],
      ["Anything else?", [], "Anything else?Skipped"],
    ]);
    // Nothing to answer: no form, no button.
    expect(summary.querySelector("form, input, button")).toBeNull();
  });

  test("a typed answer shows as written, and a form left to the defaults says so", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const typed = {
      status: "answered",
      answers: [
        { question: "Which direction?", selected: [], custom: "Warm, but\nquiet" },
        { question: "Anything else?", selected: [], custom: "" },
      ],
    };
    render(
      () => [toolRow(askCall(typed), false), toolRow(askCall({ status: "skipped" }), false)],
      host,
    );
    flush();
    const [answered, skipped] = host.querySelectorAll("[data-question-resolution]");
    expect(answered!.querySelector("li")!.textContent).toBe("Warm, but\nquiet");
    expect(skipped!.textContent).toBe("Left to the defaults");
  });
});

describe("an answered question in the chat", () => {
  const OPEN: HelmChoicesQuestion = {
    kind: "choices",
    questionId: "q1",
    toolCallId: "ask1",
    sessionId: "s1",
    questions: [
      { question: "Which direction?", options: [{ label: "Warm" }, { label: "Minimal" }] },
    ],
    placement: "chat",
  };
  // The call row decodes its own arguments (two questions) and its result.
  const DONE = askCall(ANSWERED);
  const RUNNING = { ...DONE, status: "running" } as HelmToolCall;

  function chat(skip: QuestionChannel["skip"] = async () => {}) {
    const [open, setOpen] = createSignal<readonly HelmQuestion[]>([OPEN]);
    const [part, setPart] = createSignal<HelmToolCall>(RUNNING);
    const channel: QuestionChannel = {
      submit: async () => ({ ok: true }),
      cancel: async () => {},
      fail: async () => {},
      skip,
    };
    const host = document.createElement("div");
    document.body.append(host);
    render(
      () => (
        <QuestionsContext value={{ open, applicationAccess: true, channel }}>
          <QuestionCard toolCallId="ask1" />
          <QuestionResolution part={part()} />
          <div
            role="textbox"
            contenteditable="true"
            tabindex="0"
            data-conversation-input=""
            aria-label="Message"
          />
        </QuestionsContext>
      ),
      host,
    );
    flush();
    return { host, setOpen, setPart };
  }
  // The open bubble's summary, or the call row's.
  const summaries = (host: ParentNode) =>
    host.querySelectorAll("[data-choices-summary][data-pos='current'], [data-question-resolution]");

  /** Picks Minimal and presses Done with focus in the form, which then shows its summary. */
  async function answer(host: HTMLElement) {
    const minimal = [...host.querySelectorAll<HTMLInputElement>("[data-question-card] input")].find(
      (input) => input.value === "Minimal",
    )!;
    minimal.click();
    flush();
    const done = [...host.querySelectorAll<HTMLButtonElement>("footer button")].find(
      (button) => button.textContent?.trim() === "Done",
    )!;
    done.focus();
    done.click();
    await vi.waitFor(() => expect(summaries(host)).toHaveLength(1));
    expect(host.querySelector("[data-question-card]")!.contains(document.activeElement)).toBe(true);
  }

  test("one summary at a time: the open bubble's until the question closes, then the call row's, which takes focus", async () => {
    const { host, setOpen, setPart } = chat();
    await answer(host);
    // The call completes before the question closes: still the bubble's summary alone.
    setPart(DONE);
    flush();
    expect(summaries(host)).toHaveLength(1);
    expect(host.querySelector("[data-question-resolution]")).toBeNull();
    setOpen([]);
    flush();
    await vi.waitFor(() => expect(host.querySelector("[data-question-resolution]")).not.toBeNull());
    expect(summaries(host)).toHaveLength(1);
    expect(host.querySelector("[data-question-card]")).toBeNull();
    await vi.waitFor(() =>
      expect(
        host.querySelector("[data-question-resolution]")!.contains(document.activeElement),
      ).toBe(true),
    );
  });

  test("a question that closes before its call completes hands focus to the composer", async () => {
    const { host, setOpen } = chat();
    await answer(host);
    setOpen([]);
    flush();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(host.querySelector("[data-conversation-input]")),
    );
  });

  test("an expanded row's question draws no card of its own; a transcript line's does", () => {
    const channel: QuestionChannel = {
      submit: async () => ({ ok: true }),
      cancel: async () => {},
      fail: async () => {},
      skip: async () => {},
    };
    const host = document.createElement("div");
    document.body.append(host);
    render(
      () => (
        <QuestionsContext value={{ open: () => [OPEN], applicationAccess: true, channel }}>
          <div data-host="row">{toolRow(RUNNING, true)}</div>
          <div data-host="line">
            <ToolLine part={RUNNING} />
          </div>
        </QuestionsContext>
      ),
      host,
    );
    flush();
    const bubble = (where: string) =>
      host.querySelector<HTMLElement>(`[data-host='${where}'] [data-question-bubble]`)!;
    expect(bubble("row").classList.contains("bg-card")).toBe(false);
    expect(bubble("line").classList.contains("bg-card")).toBe(true);
  });

  test("a failed Use your defaults says why once and keeps the form usable", async () => {
    const { host } = chat(async () => {
      throw new Error("The question channel is offline.");
    });
    host.querySelector<HTMLButtonElement>('[aria-label="Use your defaults"]')!.click();
    await vi.waitFor(() =>
      expect(
        [...host.querySelectorAll("[role='alert']")].map((alert) => alert.textContent?.trim()),
      ).toEqual(["The question channel is offline."]),
    );
    expect(host.querySelector("[data-choices-summary] [role='status']")).toBeNull();
    expect(host.querySelector("form")!.dataset.state).toBe("idle");
    expect(
      [...host.querySelectorAll<HTMLInputElement>("[data-question-card] input")].every(
        (input) => !input.disabled,
      ),
    ).toBe(true);
  });
});

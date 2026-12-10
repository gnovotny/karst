// When the composer card shows the next-step ideas row.
import { describe, expect, test } from "vitest";
import { initialHelmState, type HelmState } from "../src/state";
import { ideasOneLineWidth, nextStepsShown, rowIdeas } from "../src/next-steps";

const ideas = [{ label: "Add a footer", prompt: "Add a footer with the site name." }];

function state(changes: Partial<HelmState> = {}): HelmState {
  return { ...initialHelmState, nextSteps: ideas, ...changes };
}

describe("next steps shown", () => {
  test("an idle, ready conversation with ideas and an empty draft shows them", () => {
    expect(nextStepsShown(state(), "", false)).toBe(true);
  });

  test("a draft of only whitespace counts as empty", () => {
    expect(nextStepsShown(state(), " \n\t", false)).toBe(true);
  });

  test("each condition hides the row", () => {
    const hidden: readonly [string, HelmState, string, boolean][] = [
      ["no ideas", state({ nextSteps: [] }), "", false],
      ["running", state({ connection: "running" }), "", false],
      ["starting", state({ connection: "starting" }), "", false],
      ["context not ready", state({ contextReady: false }), "", false],
      ["typed draft", state(), "make it blue", false],
      ["sending", state(), "", true],
      [
        "steering queue",
        state({ queue: { ...initialHelmState.queue, steering: ["x"] } }),
        "",
        false,
      ],
      [
        "follow-up queue",
        state({ queue: { ...initialHelmState.queue, followUp: ["x"] } }),
        "",
        false,
      ],
      [
        "host queue",
        state({
          queue: { ...initialHelmState.queue, host: [{ text: "x" }] as never },
        }),
        "",
        false,
      ],
      ["open question", state({ openQuestions: [{ id: "q" }] as never }), "", false],
      ["pending dialog", state({ pendingUi: [{ id: "u" }] as never }), "", false],
      ["editor request", state({ editorRequest: { id: "e", text: "t" } }), "", false],
      [
        "classifier turn",
        state({ classifierTurn: { turnId: "t", mode: "chat", stage: "running" } }),
        "",
        false,
      ],
      ["classifier waiting", state({ classifierWaiting: { runId: "r", turnId: "t" } }), "", false],
    ];
    for (const [name, value, draft, sending] of hidden)
      expect(nextStepsShown(value, draft, sending), name).toBe(false);
  });
});

describe("a host's fallback ideas", () => {
  const starter = [{ label: "Todo app", prompt: "Build a simple todo app." }];
  const message = { role: "user", content: "hi" } as unknown as HelmState["messages"][number];

  test("show while the chat has no message and no ideas of its own", () => {
    const blank = state({ nextSteps: [] });
    expect(rowIdeas(blank, starter)).toBe(starter);
    expect(nextStepsShown(blank, "", false, rowIdeas(blank, starter))).toBe(true);
  });

  test("the chat's own ideas win; a message ends the fallback", () => {
    expect(rowIdeas(state(), starter)).toBe(ideas);
    expect(rowIdeas(state({ nextSteps: [], messages: [message] }), starter)).toEqual([]);
    expect(rowIdeas(state({ nextSteps: [] }), undefined)).toEqual([]);
  });
});

describe("the card width that shows the ideas row on one line", () => {
  test("a row with room to spare asks only what its items take", () => {
    // A 672 px card whose row content is 586 px wide: the lightbulb and three ideas of 187, 142
    // and 164 px with 8 px gaps take 533 px, so 619 px is enough.
    expect(ideasOneLineWidth({ card: 672, content: 586, gap: 8, items: [16, 187, 142, 164] })).toBe(
      619,
    );
  });

  test("a row whose ideas shrank asks for their whole widths", () => {
    // The same row in a 380 px card: 294 px of content; the ideas' whole widths still count.
    expect(ideasOneLineWidth({ card: 380, content: 294, gap: 8, items: [16, 187, 142, 164] })).toBe(
      619,
    );
  });

  test("fractions round up, so the last idea does not truncate by a fraction", () => {
    expect(ideasOneLineWidth({ card: 400, content: 300, gap: 8, items: [16, 100.2] })).toBe(225);
  });
});

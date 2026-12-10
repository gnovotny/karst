// Prompt recall below the DOM: which messages Up and Down walk, when the arrows are the input's
// own, and the draft a round restores.
import { describe, expect, test } from "vitest";
import { catalogPick } from "../src/chat-pick";
import { appendAttachedContext } from "../src/classifier-context-block";
import type { ChipDraft } from "../src/composer-draft";
import {
  recallablePrompts,
  recallKey,
  recallLeft,
  recallStandIn,
  type PromptRecall,
  type RecallKey,
} from "../src/composer-recall";
import { storedDraft, storedInsteadHolds, type ChatDraft } from "../src/composer-store";
import { appendPageContextBlock, pageContextBlock } from "../src/page-context-block";
import type { HelmMessage } from "../src/state";

function message(role: "user" | "assistant", text: string, ordinal: number): HelmMessage {
  const parts = [
    { kind: "text" as const, key: `m${String(ordinal)}:0` as const, text, final: true },
  ];
  return role === "user"
    ? { role, key: `m${String(ordinal)}`, timestamp: ordinal, parts }
    : {
        role,
        key: `m${String(ordinal)}`,
        timestamp: ordinal,
        parts,
        provider: "p",
        model: "m",
        stopReason: "stop",
      };
}

const text = (value: string): ChipDraft => ({ text: value, picks: [] });
const key = (
  name: string,
  start: number | null,
  end: number | null = start,
  modified = false,
): RecallKey => ({
  key: name,
  modified,
  selection: start === null || end === null ? null : { start, end },
});

/** Presses `keys` in turn from `draft`, the draft following what each shows; the drafts shown. */
function press(
  draft: ChipDraft,
  prompts: readonly string[],
  keys: readonly ((draft: ChipDraft) => RecallKey)[],
): { readonly shown: readonly (string | null)[]; readonly draft: ChipDraft } {
  let recall: PromptRecall | null = null;
  const shown: (string | null)[] = [];
  for (const make of keys) {
    const result = recallKey(recall, make(draft), draft, () => prompts);
    recall = result.recall;
    shown.push(result.show?.draft.text ?? null);
    if (result.show !== undefined) draft = result.show.draft;
  }
  return { shown, draft };
}
const UP = (draft: ChipDraft): RecallKey => key("ArrowUp", draft.text === "" ? null : 0);
const DOWN_AT_END = (draft: ChipDraft): RecallKey => key("ArrowDown", draft.text.length);

describe("recallable prompts", () => {
  test("are the person's messages, newest first, as typed, each once", () => {
    const sent = appendPageContextBlock(
      appendAttachedContext(
        "use @Button here ",
        [],
        [{ kind: "catalog", spelling: "@Button", name: "Button" }],
      ),
      pageContextBlock(["Route /"]),
    );
    expect(
      recallablePrompts([
        message("user", "fix the header", 0),
        message("assistant", "done", 1),
        message("user", sent, 2),
        message("user", "  ", 3),
        message("user", "fix the header", 4),
      ]),
    ).toEqual(["fix the header", "use @Button here"]);
  });
});

describe("recall keys", () => {
  const PROMPTS = ["add a footer", "fix the header"];

  test("Up walks older from an empty draft, and stops at the oldest", () => {
    expect(press(text(""), PROMPTS, [UP, UP, UP]).shown).toEqual([
      "add a footer",
      "fix the header",
      null,
    ]);
  });

  test("Down walks newer and finally restores the unsent draft, chips and all", () => {
    const draft: ChipDraft = { text: "draft ￼", picks: [catalogPick("Hero")] };
    const run = press(draft, PROMPTS, [UP, UP, DOWN_AT_END, DOWN_AT_END, DOWN_AT_END]);
    expect(run.shown).toEqual(["add a footer", "fix the header", "add a footer", "draft ￼", null]);
    expect(run.draft).toBe(draft);
  });

  test("a recalled message's caret is at its start, so neither arrow opens the @ picker", () => {
    const prompts = ["use @Button", "older"];
    const up = recallKey(null, key("ArrowUp", 0), text("draft"), () => prompts);
    expect(up.show).toEqual({ draft: text("use @Button"), caret: 0, caretOnly: false });
    const older = recallKey(up.recall, key("ArrowUp", 0), text("use @Button"), () => prompts);
    const down = recallKey(older.recall, key("ArrowDown", 0), text("older"), () => prompts);
    expect(down.show).toEqual({ draft: text("use @Button"), caret: 0, caretOnly: false });
    // The restored draft takes its caret at the end, where its typing stopped.
    const back = recallKey(down.recall, key("ArrowDown", 0), text("use @Button"), () => prompts);
    expect(back.show).toEqual({ draft: text("draft"), caret: 5, caretOnly: false });
  });

  test("Up needs the caret at the very start; elsewhere the arrows are the input's", () => {
    const draft = text("first line\nsecond");
    expect(recallKey(null, key("ArrowUp", 3), draft, () => PROMPTS).show).toBeUndefined();
    expect(recallKey(null, key("ArrowUp", null), draft, () => PROMPTS).show).toBeUndefined();
    expect(recallKey(null, key("ArrowUp", 0), draft, () => PROMPTS).show?.draft).toEqual(
      text("add a footer"),
    );
    // An empty draft has its caret at the start, read or not.
    expect(recallKey(null, key("ArrowUp", null), text(""), () => PROMPTS).show).toBeDefined();
  });

  test("a selection or a modifier leaves the arrows alone", () => {
    expect(
      recallKey(null, key("ArrowUp", 0, 4), text("draft"), () => PROMPTS).show,
    ).toBeUndefined();
    expect(
      recallKey(null, key("ArrowUp", 0, 0, true), text("draft"), () => PROMPTS).show,
    ).toBeUndefined();
  });

  test("Down does nothing outside a round, and mid-text within one", () => {
    expect(recallKey(null, key("ArrowDown", 0), text(""), () => PROMPTS).show).toBeUndefined();
    const up = recallKey(null, key("ArrowUp", 0), text(""), () => PROMPTS);
    expect(up.recall).not.toBeNull();
    const mid = recallKey(up.recall, key("ArrowDown", 3), text("add a footer"), () => PROMPTS);
    expect(mid.show).toBeUndefined();
    expect(mid.recall).toBe(up.recall);
  });

  test("an edit to a recalled message ends the round: the edit is the draft", () => {
    const up = recallKey(null, key("ArrowUp", 0), text("mine"), () => PROMPTS);
    const edited = text("add a footer now");
    const down = recallKey(up.recall, key("ArrowDown", edited.text.length), edited, () => PROMPTS);
    expect(down).toEqual({ recall: null });
    // Up from the edit starts a new round, which restores the edit.
    const again = recallKey(down.recall, key("ArrowUp", 0), edited, () => PROMPTS);
    expect(again.recall?.draft).toBe(edited);
  });

  test("a round keeps the messages it began with, and reads them only when it begins", () => {
    let reads = 0;
    let prompts = PROMPTS;
    const read = () => {
      reads += 1;
      return prompts;
    };
    const up = recallKey(null, key("ArrowUp", 0), text(""), read);
    prompts = ["a newer message", ...PROMPTS];
    const second = recallKey(up.recall, key("ArrowUp", 0), text("add a footer"), read);
    expect(second.show?.draft.text).toBe("fix the header");
    expect(reads).toBe(1);
  });

  test("no earlier messages: the arrows are the input's", () => {
    expect(recallKey(null, key("ArrowUp", 0), text(""), () => [])).toEqual({ recall: null });
  });

  test("other keys pass and keep the round", () => {
    const up = recallKey(null, key("ArrowUp", 0), text(""), () => PROMPTS);
    expect(recallKey(up.recall, key("ArrowLeft", 0), text("add a footer"), () => PROMPTS)).toEqual({
      recall: up.recall,
    });
  });

  test("a draft that already shows the message only moves the caret: no write, no undo step", () => {
    const up = recallKey(null, key("ArrowUp", 0), text("add a footer"), () => PROMPTS);
    expect(up.show).toEqual({ draft: text("add a footer"), caret: 0, caretOnly: true });
    const chip = { text: "add a footer ￼", picks: [catalogPick("Button")] };
    expect(recallKey(null, key("ArrowUp", 0), chip, () => PROMPTS).show?.caretOnly).toBe(false);
  });
});

describe("leaving a round", () => {
  const own = { text: "draft ￼ ", picks: [catalogPick("Hero")] };
  const round: PromptRecall = { prompts: ["add a footer", "fix the header"], index: 0, draft: own };

  test("puts back the person's draft while the recalled message shows (another chat, unmount)", () => {
    expect(recallLeft(round, text("add a footer"))).toBe(own);
  });

  test("keeps an edited, sent or replaced draft, and does nothing without a round", () => {
    expect(recallLeft(round, text("add a footer, blue"))).toBeNull();
    expect(recallLeft(round, text(""))).toBeNull();
    expect(recallLeft(null, text("add a footer"))).toBeNull();
  });
});

describe("what tab storage holds during a round", () => {
  const draft = (value: string): ChatDraft => ({ text: value, pending: [], failed: [] });
  const round: PromptRecall = {
    prompts: ["add a footer", "fix the header"],
    index: 1,
    draft: text("my draft"),
  };
  const instead = recallStandIn(round)!;

  test("is the round's messages and its draft, and nothing outside a round", () => {
    expect(instead).toEqual({ recalled: round.prompts, stored: text("my draft") });
    expect(recallStandIn(null)).toBeUndefined();
  });

  test("the person's own text while any recalled message shows, the rest of the draft kept", () => {
    const failed = [{ id: "f1", text: "x" }];
    expect(storedDraft({ ...draft("fix the header"), failed }, instead)).toEqual({
      ...draft("my draft"),
      failed,
    });
    // Up twice then Ctrl+Z shows the first recalled message, which this round's step did not set.
    expect(storedDraft(draft("add a footer"), instead).text).toBe("my draft");
  });

  test("holds through undo and redo among the round's messages and the draft; typing ends it", () => {
    expect(storedInsteadHolds(draft("add a footer"), instead)).toBe(true);
    expect(storedInsteadHolds(draft("my draft"), instead)).toBe(true);
    expect(storedInsteadHolds(draft("add a footer!"), instead)).toBe(false);
    expect(storedInsteadHolds(draft(""), instead)).toBe(false);
  });

  test("the draft itself once it shows anything else, or with nothing held", () => {
    const edited = draft("add a footer!");
    expect(storedDraft(edited, instead)).toBe(edited);
    const shown = draft("add a footer");
    expect(storedDraft(shown, undefined)).toBe(shown);
  });
});

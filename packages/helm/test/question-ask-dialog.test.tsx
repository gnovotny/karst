// @vitest-environment jsdom
// Under Studio's shell a question opens Helm's ask dialog where nothing else shows it: a `chat` one
// while Studio's Chat tab hides and the dock is not expanded, a `dialog` one always, a `workspace`
// one while Studio's Chat tab hides (`asksInDialog`, `QuestionAskDialogs`,
// `question-placements.tsx`). The dialog holds the panel's own form; dismissing it leaves the
// question open.
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, test } from "vitest";

import { encodeOperationResult } from "../../server-operation/src/index";
import type { QuestionChannel } from "@karst/chat/program-question";
import type { HelmChoicesQuestion, HelmProgramQuestion, HelmQuestion } from "@karst/chat/protocol";
import {
  createQuestionRelay,
  QuestionCard,
  QuestionRelayContext,
  QuestionsContext,
  type HelmQuestions,
} from "@karst/chat/questions";
import { QuestionAskDialogs, QuestionPlacements } from "../src/panel/question-placements";

const PROVIDER = Symbol.for("karst.programs.provider.v7");
afterEach(() => {
  document.body.replaceChildren();
  delete (globalThis as Record<PropertyKey, unknown>)[PROVIDER];
});

const CHOICES: HelmChoicesQuestion = {
  kind: "choices",
  questionId: "q1",
  toolCallId: "ask1",
  sessionId: "s1",
  questions: [{ question: "Which direction?", options: [{ label: "Warm" }, { label: "Minimal" }] }],
  placement: "chat",
};

function program(placement: HelmProgramQuestion["placement"]): HelmProgramQuestion {
  const encoded = encodeOperationResult({});
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  return {
    kind: "program",
    questionId: "q1",
    toolCallId: "ask1",
    sessionId: "s1",
    programId: "form1",
    placement,
    propsEncoded: encoded.encoded,
  };
}

/** A program form whose count is its state: a click raises it. */
function provideForms(): void {
  (globalThis as Record<PropertyKey, unknown>)[PROVIDER] = {
    revision: 7,
    Program() {
      const [count, setCount] = createSignal(0);
      return (
        <button data-form="" onClick={() => setCount(count() + 1)}>
          {count()}
        </button>
      );
    },
  };
}

const channel: QuestionChannel = {
  submit: async () => ({ ok: true }),
  cancel: async () => {},
  fail: async () => {},
  skip: async () => {},
};

/**
 * Helm's places for a form: the panel log's card and workspace tile (the owner), the ask dialog
 * (the first guest) and the dock card (the second).
 */
function page(asked: HelmQuestion = CHOICES, locked = false) {
  const [open, setOpen] = createSignal<readonly HelmQuestion[]>([asked]);
  const [dockShows, setDockShows] = createSignal(false);
  const [chatShows, setChatShows] = createSignal(false);
  const relay = createQuestionRelay([() => true, dockShows]);
  const panel = document.createElement("div");
  const dock = document.createElement("div");
  document.body.append(panel, dock);
  const context: HelmQuestions = {
    open,
    applicationAccess: true,
    channel,
    locked: () => locked,
    cardsHoldDialogs: true,
  };
  render(
    () => (
      <QuestionsContext value={context}>
        <QuestionPlacements context={context} hidden={false} relay={relay.owner} />
        <QuestionRelayContext value={relay.owner}>
          <QuestionCard toolCallId="ask1" />
        </QuestionRelayContext>
        <QuestionAskDialogs
          context={context}
          relay={relay.guests[0]!}
          chatShown={chatShows}
          dockShown={dockShows}
        />
      </QuestionsContext>
    ),
    panel,
  );
  render(
    () => (
      <QuestionsContext value={context}>
        <QuestionRelayContext value={relay.guests[1]!}>
          <QuestionCard toolCallId="ask1" />
        </QuestionRelayContext>
      </QuestionsContext>
    ),
    dock,
  );
  flush();
  return { panel, dock, setOpen, setDockShows, setChatShows };
}

const dialog = () => document.querySelector<HTMLElement>("[data-question-ask-dialog='q1']");
const form = () => document.querySelectorAll("[data-question='q1']");
const later = () => {
  dialog()!.querySelector<HTMLButtonElement>("[data-question-ask-dialog-later]")!.click();
  flush();
};
const minimal = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLInputElement>("input")].find((input) => input.value === "Minimal");
const count = (root: ParentNode) => root.querySelector<HTMLButtonElement>("[data-form]");

test("with no chat view showing it, a chat question's own form opens in a dialog and keeps its input", () => {
  const { panel, dock, setDockShows, setChatShows } = page();
  expect(dialog()).not.toBeNull();
  expect(form()).toHaveLength(1);
  expect(dialog()!.contains(form()[0]!)).toBe(true);
  minimal(dialog()!)!.click();
  flush();

  // The dock expands: the dialog closes and the same form, its pick kept, shows in the dock.
  setDockShows(true);
  flush();
  expect(dialog()).toBeNull();
  expect(form()).toHaveLength(1);
  expect(dock.contains(form()[0]!)).toBe(true);
  expect(minimal(dock)!.checked).toBe(true);

  // Studio's Chat tab shows instead: the form is the panel log's.
  setDockShows(false);
  setChatShows(true);
  flush();
  expect(dialog()).toBeNull();
  expect(panel.contains(form()[0]!)).toBe(true);
  expect(minimal(panel)!.checked).toBe(true);
});

test("Answer later closes the dialog for good and leaves the question open in the chat", () => {
  const { panel, setChatShows } = page();
  later();
  expect(dialog()).toBeNull();
  expect(form()).toHaveLength(1);
  expect(panel.contains(form()[0]!)).toBe(true);
  expect(minimal(panel)!.disabled).toBe(false);

  // Hidden views again later: this question's dialog stays closed.
  setChatShows(true);
  flush();
  setChatShows(false);
  flush();
  expect(dialog()).toBeNull();
});

test("Escape dismisses the dialog the same way", () => {
  const { panel } = page();
  dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  flush();
  expect(dialog()).toBeNull();
  expect(panel.contains(form()[0]!)).toBe(true);
});

test("a question another actor answers (a replay's) opens no dialog; a closed question's closes", () => {
  expect(page(CHOICES, true) && dialog()).toBeNull();
  document.body.replaceChildren();
  const { setOpen } = page();
  expect(dialog()).not.toBeNull();
  setOpen([]);
  flush();
  expect(dialog()).toBeNull();
});

test("a dialog program question opens the dismissible dialog even beside the chat; dismissed, its form answers in the chat", () => {
  provideForms();
  const { panel, dock, setChatShows, setDockShows } = page(program("dialog"));
  setChatShows(true);
  setDockShows(true);
  flush();
  // No undismissable modal: the ask dialog holds the call card's form.
  expect(document.querySelector("[data-question-dialog]")).toBeNull();
  expect(form()).toHaveLength(1);
  expect(dialog()!.contains(form()[0]!)).toBe(true);
  count(dialog()!)!.click();
  flush();

  later();
  expect(dialog()).toBeNull();
  expect(dock.contains(form()[0]!)).toBe(true);
  expect(count(dock)!.textContent).toBe("1");
  setDockShows(false);
  flush();
  expect(panel.querySelector("[data-helm-tool-body], [data-question-card]")).not.toBeNull();
  expect(count(panel)!.textContent).toBe("1");
  expect(dialog()).toBeNull();
});

test("a workspace program question opens the dialog while Studio's Chat tab hides, and goes back to its tile", () => {
  provideForms();
  const { panel, setChatShows, setDockShows } = page(program("workspace"));
  const tile = () => panel.querySelector("[data-question-workspace]")!;
  expect(dialog()!.contains(form()[0]!)).toBe(true);
  count(dialog()!)!.click();
  flush();

  setChatShows(true);
  flush();
  expect(dialog()).toBeNull();
  expect(tile().contains(form()[0]!)).toBe(true);
  expect(count(tile())!.textContent).toBe("1");

  // The dock shows no workspace tile: with Studio's Chat tab hidden the dialog opens over it.
  setChatShows(false);
  setDockShows(true);
  flush();
  expect(dialog()!.contains(form()[0]!)).toBe(true);
  later();
  // Not into the dock's card, whose call only says where the form waits.
  expect(tile().contains(form()[0]!)).toBe(true);
  expect(count(tile())!.textContent).toBe("1");
});

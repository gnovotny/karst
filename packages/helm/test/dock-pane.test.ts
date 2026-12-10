// The collapsed dock pane's role (`dock-model.ts`): when it is the last turn's card (or a send's
// placeholder) and when the composer, which finished turn's card holds and what ends the hold, what the card says, and the
// strip's line while the card has the turn's Stop. No DOM.
import { describe, expect, test } from "vitest";

import { turnActivity, turnCardText, type ActivityTurn } from "@karst/chat/activity-model";
import {
  initialHelmState,
  type HelmAssistantMessage,
  type HelmMessage,
  type HelmPart,
  type HelmState,
} from "@karst/chat/state";
import type { AgentOverlayDetail } from "@karst/client-runtime/helm-document";

import {
  dockAnswerLine,
  dockCardPrimary,
  dockCardStatus,
  dockCardText,
  dockHold,
  dockLastTurn,
  dockLine,
  dockPaneCardText,
  dockPaneRole,
  dockSentTurn,
  dockUnheldSend,
  NO_DOCK_HOLD,
  type DockHold,
} from "../src/panel/dock-model";

let ordinal = 0;
const key = (): string => `m${String((ordinal += 1))}`;

function user(text: string): HelmMessage {
  const id = key();
  return {
    role: "user",
    key: id,
    timestamp: ordinal * 1000,
    parts: [{ kind: "text", key: `${id}:0`, text, final: true }],
  };
}

type PartSpec = (messageKey: string, index: number) => HelmPart;

function assistant(
  parts: readonly PartSpec[],
  stopReason: HelmAssistantMessage["stopReason"] = "toolUse",
): HelmMessage {
  const id = key();
  return {
    role: "assistant",
    key: id,
    timestamp: ordinal * 1000,
    parts: parts.map((spec, index) => spec(id, index)),
    provider: "test",
    model: "test",
    stopReason,
  };
}

const text =
  (value: string): PartSpec =>
  (messageKey, index) => ({
    kind: "text",
    key: `${messageKey}:${index}`,
    text: value,
    final: true,
  });

/** A `source_read` call, running or completed without a decoded result. */
const read =
  (status: "running" | "completed"): PartSpec =>
  (messageKey, index) => ({
    kind: "tool",
    key: `${messageKey}:${index}`,
    toolCallId: `call-${messageKey}-${String(index)}`,
    toolName: "source_read",
    status,
    argsText: "",
    args: { selections: [{ path: "src/app.tsx" }] },
  });

type PlanStatus = "pending" | "in_progress" | "completed";
const TASKS = ["Add the collection", "Add the form", "Check the page"];

/** A completed `update_plan` call that set `statuses`. */
const plan =
  (...statuses: readonly PlanStatus[]): PartSpec =>
  (messageKey, index) => ({
    kind: "tool",
    key: `${messageKey}:${index}`,
    toolCallId: `plan-${messageKey}`,
    toolName: "update_plan",
    status: "completed",
    argsText: "",
    args: { title: "Recipe list" },
    result: {
      content: [{ type: "text", text: "Plan updated." }],
      details: {
        revision: 2,
        title: "Recipe list",
        tasks: statuses.map((status, at) => ({ id: String(at), text: TASKS[at]!, status })),
      },
    },
  });

/** The conversation's last shown turn. */
function lastTurn(messages: readonly HelmMessage[], running: boolean): ActivityTurn {
  const turn = dockLastTurn(
    turnActivity({
      messages,
      openQuestions: [],
      classifierWaiting: null,
      classifierTurn: null,
      running,
    }),
  );
  if (turn === undefined) throw new Error("The conversation has no shown turn.");
  return turn;
}

const ASK = user("build a recipe list");
const STEPPED = [ASK, assistant([read("running")])];
const ANSWERED = [
  ASK,
  assistant([read("completed")]),
  assistant([text("## Done\n\nThe list is **live**. Want search?")], "stop"),
];
const stepping = lastTurn(STEPPED, true);
const answered = lastTurn(ANSWERED, false);

describe("dockPaneRole", () => {
  const free = { held: null, drafting: false, composing: false, loginRequired: false };

  test("a running turn takes the pane before its first step gives it a title", () => {
    expect(dockPaneRole({ ...free, turn: undefined })).toBe("composer");
    const thinking = lastTurn([ASK], true);
    expect(turnCardText(thinking)).toBeNull();
    expect(thinking.liveStep).not.toBeNull();
    expect(dockPaneRole({ ...free, turn: thinking })).toBe("card");
    expect(dockPaneRole({ ...free, turn: stepping })).toBe("card");
  });

  test("a plain answer has a card, running and held", () => {
    const writing = lastTurn([ASK, assistant([text("Recipes need")], "pending")], true);
    expect(turnCardText(writing)).toBeNull();
    expect(dockPaneRole({ ...free, turn: writing })).toBe("card");
    expect(dockPaneCardText(writing)).toEqual({ title: writing.liveStep, line: null });
    const finished = lastTurn([ASK, assistant([text("Recipes need a title.")], "stop")], false);
    expect(dockPaneRole({ ...free, turn: finished, held: finished.key })).toBe("card");
    expect(dockPaneCardText(finished)).toEqual({
      title: "Answered",
      line: { kind: "answer", text: "Recipes need a title." },
    });
  });

  test("a draft, a request for the composer or a required login keeps the composer", () => {
    expect(dockPaneRole({ ...free, turn: stepping, drafting: true })).toBe("composer");
    expect(dockPaneRole({ ...free, turn: stepping, composing: true })).toBe("composer");
    expect(dockPaneRole({ ...free, turn: stepping, loginRequired: true })).toBe("composer");
  });

  test("a finished turn's card shows only while it holds", () => {
    expect(dockPaneRole({ ...free, turn: answered })).toBe("composer");
    expect(dockPaneRole({ ...free, turn: answered, held: "another" })).toBe("composer");
    expect(dockPaneRole({ ...free, turn: answered, held: answered.key })).toBe("card");
    expect(dockPaneRole({ ...free, turn: answered, held: answered.key, drafting: true })).toBe(
      "composer",
    );
  });
});

describe("a send's placeholder turn", () => {
  const message = { id: "s1", text: "add search", after: 3 };
  const at = (count: number, classifier = false) => ({
    messages: Array.from({ length: count }, () => user("earlier")),
    classifierTurn: classifier ? ({} as HelmState["classifierTurn"]) : null,
  });

  test("stands until the log holds the sent message", () => {
    expect(dockUnheldSend([message], at(3))).toBe(message);
    expect(dockUnheldSend([message], at(4))).toBeUndefined();
    expect(dockUnheldSend([], at(3))).toBeUndefined();
  });

  test("gives way to a classifier turn, which is the send's", () => {
    expect(dockUnheldSend([message], at(3, true))).toBeUndefined();
  });

  test("is a starting turn, so it takes the pane with its clock from the send", () => {
    const turn = dockSentTurn(message, 5000);
    expect(turn.live).toBe(true);
    expect(turn.startedAt).toBe(5000);
    expect(dockPaneCardText(turn).title).toBe("Starting…");
    expect(
      dockPaneRole({ turn, held: null, drafting: false, composing: false, loginRequired: false }),
    ).toBe("card");
  });
});

describe("dockHold", () => {
  const live = { key: "t1", live: true };
  const ended = { key: "t1", live: false };
  const at = { expanded: false, engaged: false };
  const ran = dockHold(NO_DOCK_HOLD, { ...at, turn: live });

  test("a turn seen running holds its card from its end", () => {
    expect(ran).toEqual({ ran: "t1", held: null });
    expect(dockHold(ran, { ...at, turn: ended })).toEqual({ ran: null, held: "t1" });
  });

  test("a turn first seen finished never holds", () => {
    expect(dockHold(NO_DOCK_HOLD, { ...at, turn: ended })).toBe(NO_DOCK_HOLD);
  });

  test("an open card or the person's composer at the end prevents the hold", () => {
    expect(dockHold(ran, { turn: ended, expanded: true, engaged: false }).held).toBeNull();
    expect(dockHold(ran, { turn: ended, expanded: false, engaged: true }).held).toBeNull();
  });

  test("opening the card or taking the composer ends the hold, and it does not come back", () => {
    const held = dockHold(ran, { ...at, turn: ended });
    for (const release of [
      { expanded: true, engaged: false },
      { expanded: false, engaged: true },
    ]) {
      const released = dockHold(held, { ...release, turn: ended });
      expect(released).toEqual(NO_DOCK_HOLD);
      expect(dockHold(released, { ...at, turn: ended })).toEqual(NO_DOCK_HOLD);
    }
  });

  test("another turn or none ends the hold; a new running turn is remembered", () => {
    const held = dockHold(ran, { ...at, turn: ended });
    expect(dockHold(held, { ...at, turn: undefined })).toEqual(NO_DOCK_HOLD);
    expect(dockHold(held, { ...at, turn: { key: "t0", live: false } })).toEqual(NO_DOCK_HOLD);
    expect(dockHold(held, { ...at, turn: { key: "t2", live: true } })).toEqual({
      ran: "t2",
      held: null,
    });
  });

  test("an unchanged hold comes back as the same object", () => {
    const held: DockHold = dockHold(ran, { ...at, turn: ended });
    expect(dockHold(ran, { ...at, turn: live })).toBe(ran);
    expect(dockHold(held, { ...at, turn: ended })).toBe(held);
  });

  test("a hold drives the role: card while running, held after, composer once released", () => {
    const role = (turn: ActivityTurn, hold: DockHold) =>
      dockPaneRole({
        turn,
        held: hold.held,
        drafting: false,
        composing: false,
        loginRequired: false,
      });
    const seen = dockHold(NO_DOCK_HOLD, { ...at, turn: stepping });
    expect(role(stepping, seen)).toBe("card");
    // The turn keeps its key when it ends.
    const finished = lastTurn([...STEPPED.slice(0, 1), ...ANSWERED.slice(1)], false);
    expect(finished.key).toBe(stepping.key);
    const held = dockHold(seen, { ...at, turn: finished });
    expect(role(finished, held)).toBe("card");
    const released = dockHold(held, { turn: finished, expanded: true, engaged: false });
    expect(role(finished, released)).toBe("composer");
  });
});

describe("dockCardText", () => {
  test("a turn without a card has no text", () => {
    expect(dockCardText(lastTurn([ASK], true))).toBeNull();
  });

  test("without a plan: the card's title, and no line while it runs", () => {
    expect(dockCardText(stepping)).toEqual({ title: stepping.title, line: null });
  });

  test("under a plan: its title over the task in progress and its place", () => {
    const turn = lastTurn(
      [ASK, assistant([plan("completed", "in_progress", "pending")]), assistant([read("running")])],
      true,
    );
    expect(dockCardText(turn)).toEqual({
      title: "Recipe list",
      line: { kind: "task", label: "Add the form", position: "2 of 3" },
    });
  });

  test("under a plan between tasks: the done count", () => {
    const turn = lastTurn([ASK, assistant([plan("completed", "pending", "pending")])], true);
    expect(dockCardText(turn)?.line).toEqual({ kind: "progress", text: "1 of 3 tasks" });
  });

  test("finished: the answer's first line; without an answer, a plan's done count", () => {
    expect(dockCardText(answered)?.line).toEqual({ kind: "answer", text: "Done" });
    const stopped = lastTurn(
      [ASK, assistant([plan("completed", "in_progress", "pending")]), assistant([], "aborted")],
      false,
    );
    expect(dockCardText(stopped)).toEqual({
      title: "Recipe list",
      line: { kind: "progress", text: "1 of 3 tasks" },
    });
  });
});

describe("a finished turn's status on its column's card", () => {
  const label = (): string | null => null;

  test("a person's stop: Stopped, with a plan where it stopped", () => {
    const planned = lastTurn(
      [ASK, assistant([plan("completed", "in_progress", "pending")]), assistant([], "aborted")],
      false,
    );
    expect(dockCardStatus(planned, label)).toEqual({
      tone: "warning",
      text: "Stopped at 1 of 3 tasks",
    });
    const bare = lastTurn([ASK, assistant([read("completed")]), assistant([], "aborted")], false);
    expect(dockCardStatus(bare, label)).toEqual({ tone: "warning", text: "Stopped" });
  });

  test("a finished plan: its count; neither a plan nor a stop, or still running: none", () => {
    const done = lastTurn(
      [
        ASK,
        assistant([plan("completed", "completed", "completed")]),
        assistant([text("All set.")], "stop"),
      ],
      false,
    );
    expect(dockCardStatus(done, label)).toEqual({ tone: "plain", text: "3 of 3 tasks" });
    expect(dockCardStatus(answered, label)).toBeNull();
    expect(dockCardStatus(stepping, label)).toBeNull();
  });
});

test("an answer's first line is its first line of words, without Markdown marks", () => {
  expect(dockAnswerLine("The list is live.\nWant search?")).toBe("The list is live.");
  expect(dockAnswerLine("\n\n## Done\n\nMore.")).toBe("Done");
  expect(dockAnswerLine("- **Saved** `recipes.tsx`")).toBe("Saved recipes.tsx");
  expect(dockAnswerLine("1. First step")).toBe("First step");
  expect(dockAnswerLine("> See [the page](/recipes) now")).toBe("See the page now");
  expect(dockAnswerLine("---\n```ts\nconst a = 1;\n```")).toBe("const a = 1;");
  expect(dockAnswerLine("  \n\n")).toBeNull();
  expect(dockAnswerLine("x".repeat(500))).toHaveLength(240);
});

test("the card's main button: Replay in a replay, Answer for a question, else Steer or Reply", () => {
  const at = { live: true, waiting: false, replaying: false };
  expect(dockCardPrimary(at)).toBe("steer");
  expect(dockCardPrimary({ ...at, live: false })).toBe("reply");
  expect(dockCardPrimary({ ...at, waiting: true })).toBe("answer");
  expect(dockCardPrimary({ ...at, live: false, waiting: true })).toBe("answer");
  expect(dockCardPrimary({ ...at, waiting: true, replaying: true })).toBe("replay");
});

describe("dockLine while the pane is the card", () => {
  const NONE: AgentOverlayDetail = { frame: null, follow: null };
  const running: HelmState = { ...initialHelmState, messages: STEPPED, connection: "running" };
  const view = { loading: false, waiting: null };

  test("a running turn's line offers no Stop: the card has it", () => {
    expect(dockLine(stepping, running, NONE, view).actions).toEqual(["stop"]);
    const line = dockLine(stepping, running, NONE, { ...view, cardPane: true });
    expect(line.live).toBe(true);
    expect(line.actions).toBeUndefined();
  });

  test("the frame's Stop stays", () => {
    const frame: AgentOverlayDetail = {
      frame: { intent: "Sorting by Title", stop: () => undefined },
      follow: null,
    };
    expect(dockLine(stepping, running, frame, { ...view, cardPane: true }).actions).toEqual([
      "stop",
    ]);
  });
});

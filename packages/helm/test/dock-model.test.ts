// The dock's model (`dock-model.ts`): its line for every row of the design's state table and their
// order, where it shows beside Helm and how wide, R6's one expand per waiting question with Chat in
// front (T11), the stored front tab, which tabs show and which is in front (R1, R3, R8), and when
// the folded composer unfolds (T24). No DOM.
import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { describe, expect, test } from "vitest";

import { turnActivity, type ActivityTurn } from "@karst/chat/activity-model";
import { HELM_CLASSIFIER_CUSTOM_TYPE, type HelmQuestion } from "@karst/chat/protocol";
import { retryableReply } from "@karst/chat/retry-turn";
import {
  initialHelmState,
  type HelmAssistantMessage,
  type HelmMessage,
  type HelmState,
} from "@karst/chat/state";
import type { AgentOverlayDetail } from "@karst/client-runtime/helm-document";

import {
  dockAutoExpand,
  dockChatEmpty,
  dockReplayStarts,
  dockChatLayout,
  dockFrontTab,
  dockHomeTab,
  dockTabs,
  dockClosesSteps,
  dockToggled,
  dockComposerChangeUnfolds,
  dockComposerRest,
  dockComposerUnfolds,
  dockLastTurn,
  dockLine,
  dockPlacement,
  dockRestReported,
  dockShowsQuestionForms,
  dockSignInProvider,
  dockExpandFocus,
  dockSizedPlacement,
  dockWaitingKey,
  readDockCentring,
  readDockEmptyPage,
  readDockEnabled,
  readDockHorizontal,
  readDockState,
  readDockSettingsSection,
  readDockTab,
  reportQuestionForms,
  studioShowsChat,
  type DockPlacement,
  type DockPlacementInput,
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

function assistant(
  text: string,
  stopReason: HelmAssistantMessage["stopReason"] = "stop",
  errorMessage?: string,
): HelmMessage {
  const id = key();
  return {
    role: "assistant",
    key: id,
    timestamp: ordinal * 1000,
    parts: [{ kind: "text", key: `${id}:0`, text, final: true }],
    provider: "test",
    model: "test",
    stopReason,
    ...(errorMessage === undefined ? {} : { errorMessage }),
  };
}

function classifierAsking(turnId: string, question: string): HelmMessage {
  return {
    role: "custom",
    key: key(),
    timestamp: ordinal * 1000,
    parts: [],
    customType: HELM_CLASSIFIER_CUSTOM_TYPE,
    display: true,
    details: {
      format: 3,
      turnId,
      startedAt: ordinal * 1000 - 400,
      mode: "chat",
      route: "classifier-only",
      request: "make the title red",
      outcome: { next: "pending", summary: question },
      trace: null,
      pending: {
        question,
        form: { kind: "pick", options: [{ key: "a", label: "A" }] },
        state: null,
      },
    },
  };
}

const choices = (toolCallId: string, question: string): HelmQuestion => ({
  kind: "choices",
  questionId: `q-${toolCallId}`,
  toolCallId,
  sessionId: "s",
  questions: [{ question }],
  placement: "chat",
});

function state(fields: Partial<HelmState>): HelmState {
  return { ...initialHelmState, ...fields };
}

/** The conversation's last shown turn, as the dock's own memo computes it. */
function lastTurn(current: HelmState): ActivityTurn | undefined {
  return dockLastTurn(
    turnActivity({
      messages: current.messages,
      openQuestions: current.openQuestions,
      classifierWaiting: current.classifierWaiting,
      classifierTurn: current.classifierTurn,
      running: current.connection === "running",
    }),
  );
}

const NONE: AgentOverlayDetail = { frame: null, follow: null };
const stop = (): void => undefined;
const FRAME: AgentOverlayDetail = { frame: { intent: "Sorting by Title", stop }, follow: null };
const FOLLOW: AgentOverlayDetail = {
  frame: null,
  follow: { text: "Following the agent to /tasks", title: "/tasks", stay: stop },
};
const PANEL: AgentOverlayDetail = {
  frame: null,
  follow: {
    text: "TaskRow · src/TaskRow.tsx · not on a page yet · sample props",
    title: "TaskRow",
    stay: stop,
    showPage: stop,
  },
};

const line = (
  current: HelmState,
  overlay = NONE,
  loading = false,
  providerLabel?: (provider: string) => string | null,
) =>
  dockLine(lastTurn(current), current, overlay, {
    loading,
    waiting: dockWaitingKey(current),
    // As the chat's Retry offers it (`ChatRetry.reply`).
    retryable: retryableReply(current) !== null,
    ...(providerLabel === undefined ? {} : { providerLabel }),
  });

describe("dockLine", () => {
  test("a turn holding only Pi's system input is not the last turn: no Done for it", () => {
    const system: HelmMessage = { role: "other", key: key(), rawRole: "system" };
    expect(line(state({ messages: [system] })).text).toBe("Idle");
    const answered = state({ messages: [user("make it sortable"), assistant("Sorted."), system] });
    expect(lastTurn(answered)?.finalAnswer).not.toBeNull();
  });
  const finished = state({ messages: [user("make it sortable"), assistant("Sorted.")] });
  const running = state({ messages: [user("make it sortable")], connection: "running" });
  const asking = state({
    messages: [user("make it sortable")],
    openQuestions: [choices("ask1", "Which column sorts first?\nTitle or due date.")],
  });

  test("the frame's intent and Stop", () => {
    expect(line(running, FRAME)).toEqual({
      mark: "live",
      text: "Sorting by Title",
      actions: ["stop"],
    });
  });

  test("the follower's text and Stay here; Show page too while the overlay panel is open", () => {
    expect(line(finished, FOLLOW)).toEqual({
      mark: "follow",
      text: "Following the agent to /tasks",
      actions: ["stay"],
    });
    expect(line(finished, PANEL)).toEqual({
      mark: "follow",
      text: "TaskRow · src/TaskRow.tsx · not on a page yet · sample props",
      actions: ["show-page", "stay"],
    });
  });

  test("an open question or a classifier question needs the author's answer", () => {
    expect(line(asking)).toEqual({
      mark: "question",
      text: "Needs your answer",
      detail: "Which column sorts first?",
    });
    const classifier = state({ messages: [classifierAsking("ct1", "Which status?")] });
    expect(dockWaitingKey(classifier)).toBe("ct1");
    expect(line(classifier)).toEqual({
      mark: "question",
      text: "Needs your answer",
      detail: "Which status?",
    });
  });

  test("a running turn's live step and Stop", () => {
    expect(line(running)).toEqual({
      mark: "live",
      step: { kind: "starting" },
      live: true,
      text: "Starting…",
      actions: ["stop"],
    });
  });

  test("a failed turn's stop note with Retry; a stopped one with Continue", () => {
    const failed = state({
      messages: [user("go"), assistant("", "error", "overloaded_error: Overloaded")],
    });
    const failedLine = line(failed);
    expect(failedLine).toEqual({
      mark: "warning",
      text: "The model provider is overloaded.",
      actions: ["retry"],
    });
    expect(line(state({ messages: [user("go"), assistant("partial", "aborted")] }))).toEqual({
      mark: "stopped",
      text: "Stopped",
      actions: ["continue"],
    });
    // A sent Retry hides it until its record shows: the chat offers none.
    const view = { loading: false, waiting: null, retryable: false };
    expect(dockLine(lastTurn(failed), failed, NONE, view).actions).toEqual([]);
  });

  test("a refused login offers Sign in before Retry; other failures do not", () => {
    const refused = state({
      messages: [user("go"), assistant("", "error", "401 Unauthorized: invalid x-api-key")],
    });
    expect(line(refused)).toMatchObject({ mark: "warning", actions: ["sign-in", "retry"] });
    expect(dockSignInProvider(lastTurn(refused))).toBe("test");
    const overloaded = state({
      messages: [user("go"), assistant("", "error", "overloaded_error: Overloaded")],
    });
    expect(line(overloaded).actions).toEqual(["retry"]);
    expect(dockSignInProvider(lastTurn(overloaded))).toBeNull();
    const stopped = state({ messages: [user("go"), assistant("partial", "aborted")] });
    expect(line(stopped).actions).toEqual(["continue"]);
    expect(dockSignInProvider(lastTurn(stopped))).toBeNull();
  });

  test("a Karst key's refused login points at the Karst keys, not Sign in", () => {
    // OpenRouter refusing a disabled key: Karst has no sign-in, only its saved keys.
    const refused = state({
      messages: [
        user("go"),
        {
          ...assistant("", "error", '401 {"error":{"message":"User not found.","code":401}}'),
          provider: "karst",
        } as HelmMessage,
      ],
    });
    expect(dockSignInProvider(lastTurn(refused))).toBeNull();
    expect(line(refused, NONE, false, () => "Karst")).toMatchObject({
      mark: "warning",
      text: "Karst refused the key. Check the Karst keys in Settings.",
      actions: ["karst-keys", "retry"],
    });
  });

  test("a finished turn's card title; no turns; loading", () => {
    expect(line(finished).mark).toBe("done");
    expect(line(state({}))).toEqual({ mark: "idle", text: "Idle" });
    expect(line(state({}), NONE, true)).toEqual({ mark: "loading", text: "Loading chat…" });
    const quiet = dockLine(undefined, state({}), NONE, {
      loading: true,
      quiet: true,
      waiting: null,
    });
    expect(quiet).toEqual({ mark: null, text: "" });
  });

  test("a replay before its first turn: Replay and its name; its turns take the line after", () => {
    const view = (name: string | null) => ({ loading: false, waiting: null, replay: { name } });
    expect(dockLine(undefined, state({}), NONE, view("Sourdough Bakery"))).toEqual({
      mark: "replay",
      text: "Replay",
      detail: "Sourdough Bakery",
    });
    expect(dockLine(undefined, state({}), NONE, view(null))).toMatchObject({ text: "Replay" });
    expect(dockLine(lastTurn(finished), finished, NONE, view("Sourdough Bakery")).mark).toBe(
      "done",
    );
  });

  test("while a login is required: no model provider connected, over a question or a turn", () => {
    const required = (current: HelmState, overlay = NONE) =>
      dockLine(lastTurn(current), current, overlay, {
        loading: false,
        waiting: dockWaitingKey(current),
        loginRequired: true,
      });
    const connectLine = { mark: "disconnected", text: "No model provider connected" };
    expect(required(state({}))).toEqual(connectLine);
    expect(required(asking)).toEqual(connectLine);
    expect(required(finished)).toEqual(connectLine);
    expect(required(running, FRAME).text).toBe("Sorting by Title");
  });

  test("first match wins: frame, follow, waiting, running", () => {
    const all = state({ ...asking, connection: "running" });
    expect(line(all, { ...FRAME, follow: FOLLOW.follow }).text).toBe("Sorting by Title");
    expect(line(all, FOLLOW).mark).toBe("follow");
    expect(line(all).mark).toBe("question");
    expect(line(running).mark).toBe("live");
  });

  test("queued messages count on the line", () => {
    const queued = state({
      ...running,
      queue: { steering: ["a"], followUp: ["b"], host: ["c"] },
    });
    expect(line(queued)).toMatchObject({ mark: "live", queued: 3 });
    expect(line(queued, FRAME)).toMatchObject({ text: "Sorting by Title", queued: 3 });
  });
});

describe("dockPlacement", () => {
  const closed: DockPlacementInput = {
    enabled: true,
    open: false,
    mode: "pinned",
    width: 520,
    viewport: 1280,
    aside: 0,
  };

  test("hides when switched off; shows beside Helm on any tab", () => {
    expect(dockPlacement({ ...closed, enabled: false })).toBeNull();
    expect(dockPlacement({ ...closed, open: true })).not.toBeNull();
  });

  test("Helm closed: the whole viewport, a wide tab and the 960 px card", () => {
    expect(dockPlacement(closed)).toEqual({
      left: 0,
      width: 1280,
      narrow: false,
      tabWidth: 768,
      cardWidth: 960,
    });
  });

  test("Helm closed with the standalone side panel: the part right of the panel", () => {
    expect(dockPlacement({ ...closed, aside: 725 })).toMatchObject({ left: 725, width: 555 });
    // Helm open: Helm's edge counts; the panel never shows standalone beside it.
    expect(dockPlacement({ ...closed, open: true, aside: 725 })?.left).toBe(520);
  });

  test("beside pinned Helm, the part it leaves", () => {
    expect(dockPlacement({ ...closed, open: true })).toEqual({
      left: 520,
      width: 760,
      narrow: false,
      tabWidth: 640,
      // The part less both 30 px skirts and the 32 px margin.
      cardWidth: 668,
    });
  });

  test("the collapsed width is 60% of the part, 640 to 880 px (T16)", () => {
    const tabWidth = (viewport: number) => dockPlacement({ ...closed, viewport })?.tabWidth;
    // At 640 px the part less 16 px and both skirts is narrower than 640.
    expect(tabWidth(640)).toBe(564);
    expect(tabWidth(1000)).toBe(640);
    expect(tabWidth(1300)).toBe(780);
    expect(tabWidth(1600)).toBe(880);
    expect(tabWidth(2000)).toBe(880);
  });

  test("beside an overlay Helm, the part its width leaves", () => {
    const overlay = { ...closed, open: true, mode: "overlay" as const };
    expect(dockPlacement({ ...overlay, viewport: 900 })).toMatchObject({
      left: 520,
      width: 380,
      narrow: true,
    });
    // A phone: Helm covers the viewport and the launcher shows instead.
    expect(dockPlacement({ ...overlay, viewport: 390 })).toBeNull();
  });

  test("the width rules at their boundaries", () => {
    expect(dockPlacement({ ...closed, viewport: 359 })).toBeNull();
    expect(dockPlacement({ ...closed, viewport: 360 })).toMatchObject({ narrow: true });
    expect(dockPlacement({ ...closed, viewport: 639 })).toMatchObject({ narrow: true });
    expect(dockPlacement({ ...closed, viewport: 640 })).toMatchObject({
      narrow: false,
      tabWidth: 564,
      cardWidth: 548,
    });
    expect(dockPlacement({ ...closed, viewport: 860 })).toMatchObject({
      tabWidth: 640,
      cardWidth: 768,
    });
    expect(dockPlacement({ ...closed, viewport: 1052 })).toMatchObject({ cardWidth: 960 });
  });
});

describe("dockExpandFocus", () => {
  test("an expand focuses the composer, except a resting one under the columns", () => {
    expect(dockExpandFocus(false, 0)).toBe("composer");
    expect(dockExpandFocus(false, 3)).toBe("composer");
    // No turn yet: the columns composer does not rest.
    expect(dockExpandFocus(true, 0)).toBe("composer");
    expect(dockExpandFocus(true, 1)).toBe("tab");
  });
});

describe("dockSizedPlacement", () => {
  const place: DockPlacement = {
    left: 0,
    width: 1400,
    narrow: false,
    tabWidth: 840,
    cardWidth: 960,
  };

  test("the log keeps the placement's widths", () => {
    expect(dockSizedPlacement(place, null)).toBe(place);
  });

  test("columns: the collapsed body is never wider than the card the turns want", () => {
    // No turn or one: the card's least, 720 px and 1 px per wall; the collapsed body takes it.
    expect(dockSizedPlacement(place, 0)).toMatchObject({ tabWidth: 722, cardWidth: 722 });
    expect(dockSizedPlacement(place, 1)).toMatchObject({ tabWidth: 722, cardWidth: 722 });
    // Two turns' card is wider than the collapsed body, which keeps its own width.
    expect(dockSizedPlacement(place, 2)).toMatchObject({ tabWidth: 840, cardWidth: 906 });
  });

  test("a collapsed body narrower than the card keeps its width", () => {
    const smaller = { ...place, width: 1100, tabWidth: 660 };
    expect(dockSizedPlacement(smaller, 1)).toMatchObject({ tabWidth: 660, cardWidth: 722 });
  });
});

describe("dockChatLayout", () => {
  const wide = { width: 1280, narrow: false };

  test("columns only under Horizontal", () => {
    expect(dockChatLayout(true, wide)).toBe("columns");
    expect(dockChatLayout(false, wide)).toBe("log");
  });

  test("a phone's dock keeps the log", () => {
    expect(dockChatLayout(true, { width: 600, narrow: true })).toBe("log");
  });

  test("a part too narrow for two turns' columns card keeps the log", () => {
    // 904 px inside and 1 px per wall, both 30 px skirts and the card's 32 px margin: 998 px.
    expect(dockChatLayout(true, { width: 997, narrow: false })).toBe("log");
    expect(dockChatLayout(true, { width: 998, narrow: false })).toBe("columns");
    // Beside pinned Helm on a 1280 px viewport the part is 760 px.
    const beside = dockPlacement({
      enabled: true,
      open: true,
      mode: "pinned",
      width: 520,
      viewport: 1280,
      aside: 0,
    });
    expect(beside === null ? null : dockChatLayout(true, beside)).toBe("log");
  });
});

describe("dockAutoExpand", () => {
  test("expands with Chat in front once per waiting key; a collapse or a switch holds until the next one", () => {
    const first = dockAutoExpand({ waiting: "ask1", shown: true, seen: null });
    expect(first).toEqual({ expand: true, tab: "chat", seen: "ask1" });
    // The person collapsed or switched to Quick settings: the same question changes neither again.
    expect(dockAutoExpand({ waiting: "ask1", shown: true, seen: first.seen })).toEqual({
      expand: false,
      tab: null,
      seen: "ask1",
    });
    expect(dockAutoExpand({ waiting: null, shown: true, seen: "ask1" })).toEqual({
      expand: false,
      tab: null,
      seen: "ask1",
    });
    expect(dockAutoExpand({ waiting: "ask2", shown: true, seen: "ask1" })).toEqual({
      expand: true,
      tab: "chat",
      seen: "ask2",
    });
  });

  test("a minimized dock stays minimized for a waiting key, which then counts as seen", () => {
    const minimized = dockAutoExpand({ waiting: "ask1", shown: true, seen: null, minimized: true });
    expect(minimized).toEqual({ expand: false, tab: null, seen: "ask1" });
    // Restored, the same question does not open the card; the next one does.
    expect(dockAutoExpand({ waiting: "ask1", shown: true, seen: minimized.seen })).toMatchObject({
      expand: false,
    });
    expect(dockAutoExpand({ waiting: "ask2", shown: true, seen: minimized.seen })).toMatchObject({
      expand: true,
      tab: "chat",
    });
  });

  test("a key first seen while the dock hides counts as seen", () => {
    const hidden = dockAutoExpand({ waiting: "ask1", shown: false, seen: null });
    expect(hidden).toEqual({ expand: false, tab: null, seen: "ask1" });
    expect(dockAutoExpand({ waiting: "ask1", shown: true, seen: hidden.seen })).toMatchObject({
      expand: false,
      tab: null,
    });
  });
});

test("a change while folded unfolds on an edit's second line, an attachment, a new refusal or a record row", () => {
  const at = { key: "c1", text: "make it", error: null, records: false, attachments: 0 };
  expect(dockComposerChangeUnfolds(at, at, false, false)).toBe(false);
  // Typing in the same draft: a newline (Shift+Enter, a paste) or text that wraps.
  expect(dockComposerChangeUnfolds(at, { ...at, text: "make it\nsortable" }, false, false)).toBe(
    true,
  );
  expect(dockComposerChangeUnfolds(at, { ...at, text: "make it sortable" }, true, false)).toBe(
    true,
  );
  expect(dockComposerChangeUnfolds(at, { ...at, text: "make it sortable" }, false, false)).toBe(
    false,
  );
  // A switch to another chat's multi-line draft is not typing.
  expect(dockComposerChangeUnfolds(at, { ...at, key: "c2", text: "a\nb" }, true, false)).toBe(
    false,
  );
  // An attachment added to the same draft; not one removed, nor another chat's draft that has one.
  const attached = { ...at, attachments: 1 };
  expect(dockComposerChangeUnfolds(at, attached, false, false)).toBe(true);
  expect(dockComposerChangeUnfolds(attached, { ...at, attachments: 2 }, false, false)).toBe(true);
  expect(dockComposerChangeUnfolds(attached, at, false, false)).toBe(false);
  expect(dockComposerChangeUnfolds(at, { ...attached, key: "c2" }, false, false)).toBe(false);
  expect(dockComposerChangeUnfolds(at, attached, false, true)).toBe(false);
  // A refusal that appears or changes (a send, a context or a pick refusal); not one that stays.
  const refused = { ...at, error: "Pick again" };
  expect(dockComposerChangeUnfolds(at, refused, false, false)).toBe(true);
  expect(dockComposerChangeUnfolds(refused, { ...refused, error: "Another" }, false, false)).toBe(
    true,
  );
  expect(dockComposerChangeUnfolds(refused, refused, false, false)).toBe(false);
  expect(dockComposerChangeUnfolds(refused, at, false, false)).toBe(false);
  // A record row (an unconfirmed or failed send) that appears; not one that stays.
  const recorded = { ...at, records: true };
  expect(dockComposerChangeUnfolds(at, recorded, false, false)).toBe(true);
  expect(dockComposerChangeUnfolds(recorded, recorded, false, false)).toBe(false);
  // While Helm is open on Chat, Studio's composer shows the same draft: no change unfolds.
  expect(dockComposerChangeUnfolds(at, { ...at, text: "make it\nsortable" }, false, true)).toBe(
    false,
  );
  expect(dockComposerChangeUnfolds(at, refused, false, true)).toBe(false);
  expect(dockComposerChangeUnfolds(at, recorded, false, true)).toBe(false);
});

test("Studio shows Chat only while Helm is open on its Chat tab", () => {
  expect(studioShowsChat({ open: true, tab: "chat" })).toBe(true);
  expect(studioShowsChat({ open: true, tab: "project" })).toBe(false);
  expect(studioShowsChat({ open: false, tab: "chat" })).toBe(false);
});

test("the folded composer unfolds on a second line or an open list", () => {
  const typed = { text: "make it", wraps: false, listOpen: false };
  expect(dockComposerUnfolds(typed)).toBe(false);
  // Shift+Enter or a multi-line paste, and text that wraps.
  expect(dockComposerUnfolds({ ...typed, text: "make it\nsortable" })).toBe(true);
  expect(dockComposerUnfolds({ ...typed, wraps: true })).toBe(true);
  // The `@` or `/` list shows above the composer.
  expect(dockComposerUnfolds({ ...typed, listOpen: true })).toBe(true);
});

test("a chat form shows in the card only while the dock shows with its card open", () => {
  expect(dockShowsQuestionForms({ shown: true, expanded: true })).toBe(true);
  // Collapsed, or hidden (switched off, too narrow) with its card stored open.
  expect(dockShowsQuestionForms({ shown: true, expanded: false })).toBe(false);
  expect(dockShowsQuestionForms({ shown: false, expanded: true })).toBe(false);
});

test("the dock reports every change of where the forms show to the panel's signal", () => {
  // The panel passes a signal's setter, which returns the value it wrote: an effect callback that
  // returned it handed the kernel `false` as its cleanup, and the next change threw inside Helm's
  // root error boundary, which held every Helm render effect from then on.
  const [shown, setShown] = createSignal(false, { ownedWrite: true });
  const [expanded, setExpanded] = createSignal(true, { ownedWrite: true });
  const [forms, setForms] = createSignal(false, { ownedWrite: true });
  const seen: boolean[] = [];
  const release = createRoot((dispose) => {
    reportQuestionForms(() => ({ shown: shown(), expanded: expanded() }), setForms);
    createEffect(forms, (value) => {
      seen.push(value);
    });
    return dispose;
  });
  flush();
  for (const [nextShown, nextExpanded] of [
    [true, true],
    [true, false],
    [false, false],
    [true, true],
  ] as const) {
    setShown(nextShown);
    setExpanded(nextExpanded);
    flush();
  }
  expect(seen).toEqual([false, true, false, true]);
  release();
});

test("stored values: the dock is on unless switched off; collapsed unless another state is stored", () => {
  expect(readDockEnabled(null)).toBe(true);
  expect(readDockEnabled("false")).toBe(false);
  expect(readDockEnabled("true")).toBe(true);
  expect(readDockCentring(null)).toBe(true);
  expect(readDockCentring("false")).toBe(false);
  // Dock chat: Horizontal by default (HUMAN 2026-12-06); only a stored Standard turns it off.
  expect(readDockHorizontal("horizontal")).toBe(true);
  expect(readDockHorizontal(null)).toBe(true);
  expect(readDockHorizontal("vertical")).toBe(false);
  expect(readDockHorizontal("columns")).toBe(true);
  expect(readDockEmptyPage(null, false)).toBe(false);
  expect(readDockEmptyPage("true", false)).toBe(true);
  // The document's empty-starter mark wins over a stored answer from an earlier page.
  expect(readDockEmptyPage(null, true)).toBe(true);
  expect(readDockEmptyPage("false", true)).toBe(true);
  expect(readDockState(null)).toBe("collapsed");
  expect(readDockState("expanded")).toBe("expanded");
  expect(readDockState("minimized")).toBe("minimized");
  expect(readDockState("true")).toBe("collapsed");
});

test("the front hill or the strip toggles the card and restores a minimized dock to collapsed", () => {
  expect(dockToggled("collapsed")).toBe("expanded");
  expect(dockToggled("expanded")).toBe("collapsed");
  expect(dockToggled("minimized")).toBe("collapsed");
});

test("collapsing or minimizing the dock closes its Steps side panel; opening the card keeps it", () => {
  expect(dockClosesSteps("expanded", "collapsed")).toBe(true);
  expect(dockClosesSteps("expanded", "minimized")).toBe(true);
  expect(dockClosesSteps("collapsed", "minimized")).toBe(true);
  // Opened from the collapsed pane's card, it stays as the card opens or the state is set again.
  expect(dockClosesSteps("collapsed", "expanded")).toBe(false);
  expect(dockClosesSteps("minimized", "expanded")).toBe(false);
  expect(dockClosesSteps("collapsed", "collapsed")).toBe(false);
  // A minimized dock shows no card to have opened one.
  expect(dockClosesSteps("minimized", "collapsed")).toBe(false);
});

test("the stored front tab restores; Chat when none or another value is stored", () => {
  expect(readDockTab("settings")).toBe("settings");
  expect(readDockTab("connect")).toBe("connect");
  expect(readDockTab("chat")).toBe("chat");
  expect(readDockTab(null)).toBe("chat");
  expect(readDockTab("history")).toBe("chat");
});

describe("the dock's tabs come and go (R1, R3, R8)", () => {
  test("a chat is empty without messages and without a playing replay", () => {
    expect(dockChatEmpty({ messages: 0, replaying: false })).toBe(true);
    expect(dockChatEmpty({ messages: 0, replaying: true })).toBe(false);
    expect(dockChatEmpty({ messages: 3, replaying: false })).toBe(false);
  });

  test("R10: only a replay that starts in an empty chat collapses the card, not a reload mid-replay", () => {
    expect(dockReplayStarts({ playing: true, wasPlaying: false, messages: 0 })).toBe(true);
    // The reloaded page reads the replay as playing once its chat's snapshot, with its turns, arrives.
    expect(dockReplayStarts({ playing: true, wasPlaying: false, messages: 12 })).toBe(false);
    expect(dockReplayStarts({ playing: true, wasPlaying: true, messages: 0 })).toBe(false);
    expect(dockReplayStarts({ playing: false, wasPlaying: true, messages: 0 })).toBe(false);
  });

  test("the design's situations, front first", () => {
    // A first visit, karstbox or native, with no provider: Connect and Quick settings.
    expect(dockTabs({ loginRequired: true, chatEmpty: true })).toEqual(["connect", "settings"]);
    // A replay plays, or it ended and left its transcript: Chat joins them, never past three.
    expect(dockTabs({ loginRequired: true, chatEmpty: false })).toEqual([
      "chat",
      "connect",
      "settings",
    ]);
    // A provider runs turns: Connect goes, and Chat shows even over an empty chat.
    expect(dockTabs({ loginRequired: false, chatEmpty: true })).toEqual(["chat", "settings"]);
    expect(dockTabs({ loginRequired: false, chatEmpty: false })).toEqual(["chat", "settings"]);
  });

  test("home is Chat while it shows, else the first tab", () => {
    expect(dockHomeTab(["chat", "connect", "settings"])).toBe("chat");
    expect(dockHomeTab(["connect", "settings"])).toBe("connect");
    expect(dockHomeTab([])).toBeUndefined();
  });

  test("open, the selected tab is in front while it shows; otherwise home is", () => {
    const three = ["chat", "connect", "settings"];
    const two = ["connect", "settings"];
    expect(dockFrontTab(three, "connect", true)).toBe("connect");
    expect(dockFrontTab(three, "settings", true)).toBe("settings");
    // Collapsed or minimized, home is in front whatever is selected.
    expect(dockFrontTab(three, "connect", false)).toBe("chat");
    expect(dockFrontTab(two, "settings", false)).toBe("connect");
    // A selected tab that went (Chat before a replay, Connect after a sign-in) falls back to home.
    expect(dockFrontTab(two, "chat", true)).toBe("connect");
    expect(dockFrontTab(["chat", "settings"], "connect", true)).toBe("chat");
    expect(dockFrontTab(two, undefined, true)).toBe("connect");
  });
});

test("the stored Quick settings sub-tab restores; Settings when none or another value is stored", () => {
  expect(readDockSettingsSection("ai")).toBe("ai");
  expect(readDockSettingsSection("settings")).toBe("settings");
  expect(readDockSettingsSection(null)).toBe("settings");
  expect(readDockSettingsSection("chat")).toBe("settings");
});

describe("the columns layout's composer rests and leaves the columns room", () => {
  const resting = { mayRest: true, shift: 64, band: 57, width: 0 };
  const base = {
    columns: true,
    folded: false,
    turns: 2,
    open: false,
    report: resting,
    rowHeight: 121,
  };

  test("it rests while the person is not at it and its report says it may, leaving its band", () => {
    expect(dockComposerRest(base)).toEqual({ state: "resting", rests: true, room: 57 });
    // Under the pointer or with the focus it rises over the columns, which keep their room.
    expect(dockComposerRest({ ...base, open: true })).toEqual({
      state: "open",
      rests: true,
      room: 57,
    });
  });

  test("held open by its report, or before any report, the columns end clear of the whole row", () => {
    expect(dockComposerRest({ ...base, report: { ...resting, mayRest: false } })).toEqual({
      state: "open",
      rests: true,
      room: 121,
    });
    expect(dockComposerRest({ ...base, report: null })).toEqual({
      state: "open",
      rests: true,
      room: 121,
    });
  });

  test("before the chat's first turn it is open, never resting, so its layout holds", () => {
    expect(dockComposerRest({ ...base, turns: 0 })).toEqual({
      state: "open",
      rests: false,
      room: 121,
    });
  });

  test("folded, or in the log layout, no rest applies", () => {
    for (const change of [{ folded: true }, { columns: false }])
      expect(dockComposerRest({ ...base, ...change })).toEqual({
        state: "off",
        rests: false,
        room: 121,
      });
  });

  test("a null from an earlier watch after a later watch's report leaves the later report", () => {
    const leaving = {};
    const arriving = {};
    const first = dockRestReported(null, resting, leaving);
    const second = dockRestReported(first, { ...resting, band: 40 }, arriving);
    // The occupant that left reports its null late: the arriving one's report stays.
    expect(dockRestReported(second, null, leaving)).toBe(second);
    expect(dockRestReported(second, null, arriving)).toBeNull();
    expect(dockRestReported(null, null, leaving)).toBeNull();
  });
});

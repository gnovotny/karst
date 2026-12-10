// Replay mode's decisions below the DOM (`replay-model.ts`): the next prompt and the composer's
// phase (D26), Autoplay, the result checks and the commands they post (D4, D22), the hand-off model
// (D8), and the control route's channel.
import { describe, expect, test } from "vitest";

import { HELM_CLIENT_HEADER } from "@karst/chat/binding";
import { PROJECT_REPLAY_PATH, REPLAY_STOPPED_TEXT, type ReplayViewV1 } from "@karst/chat/replay";
import type { JsonValue } from "@karst/chat/protocol";
import type { SettingsLaunchV1 } from "@karst/chat/settings-protocol";
import {
  initialHelmState,
  type HelmMessage,
  type HelmPart,
  type HelmToolPart,
} from "@karst/chat/state";
import { createReplayChannel } from "../src/panel/replay-channel";
import {
  autoplaySends,
  replayPlayButton,
  autoplayWaitMs,
  continuationsLeft,
  conversationModel,
  currentTurn,
  cutOffTurn,
  handoffModel,
  heldStop,
  parseReplayView,
  promptsSent,
  promptTurnIndex,
  stopDue,
  replayAnswersQuestion,
  replayCommand,
  replayHome,
  replayOpening,
  replayPhase,
  replayTakes,
  replayResults,
  sameReplayResults,
  replayRetryMs,
  replayRowNote,
  replaySettled,
  replayStopNotice,
  resultOutcome,
  withoutReplayStopLine,
  type ReplayPhase,
} from "../src/panel/replay-model";

const REPLAY = { provider: "karst-replay", id: "replay" } as const;

/** Two turns: turn 1's one message calls `t1.s1` and `t1.s2`; turn 2 calls `t2.s1`. */
function view(
  overrides: Partial<Omit<ReplayViewV1, "state">> & { state?: Partial<ReplayViewV1["state"]> } = {},
): ReplayViewV1 {
  const { state, ...rest } = overrides;
  return {
    revision: 4,
    loadId: "load-1",
    prompts: ["build a todo list", "add a due date"],
    turns: [{ kind: "prompt" }, { kind: "prompt" }],
    calls: [
      {
        id: "t1.s1",
        callId: "call_t1_m1_c1",
        turn: 1,
        tool: "source_edit",
        recorded: { status: "saved", codes: [] },
      },
      {
        id: "t1.s2",
        callId: "call_t1_m1_c2",
        turn: 1,
        tool: "application_read",
        recorded: { status: "read", codes: [] },
      },
      {
        id: "t2.s1",
        callId: "call_t2_m1_c1",
        turn: 2,
        tool: "source_edit",
        recorded: { status: "saved", codes: [] },
      },
    ],
    model: "anthropic/claude-opus-5-5",
    name: null,
    onDivergence: "stop",
    holdBefore: [],
    ...rest,
    state: {
      speed: 2,
      paused: false,
      stopped: false,
      checkedThrough: null,
      held: [],
      conversation: null,
      ...state,
    },
  };
}

const user = (key: string): HelmMessage => ({
  role: "user",
  key,
  timestamp: 0,
  parts: [{ kind: "text", key: `${key}:0`, text: "prompt", final: true }],
});
/** An MCP result as Pi reports it: `{content, details: {mcpTool, result: {structuredContent}}}`. */
const tool = (
  toolCallId: string,
  status: HelmToolPart["status"],
  structured?: Record<string, unknown>,
): HelmToolPart => ({
  kind: "tool",
  key: "a:0",
  toolCallId,
  toolName: "source_edit",
  status,
  argsText: "{}",
  ...(structured === undefined
    ? {}
    : {
        result: {
          content: [],
          details: { mcpTool: "source_edit", result: { structuredContent: structured } },
        } as unknown as JsonValue,
      }),
});
const assistant = (key: string, parts: HelmToolPart[]): HelmMessage => ({
  role: "assistant",
  key,
  timestamp: 0,
  parts,
  provider: "karst-replay",
  model: "replay",
  stopReason: "toolUse",
});

describe("the composer's phase (D26)", () => {
  const phase = (input: Partial<Parameters<typeof replayPhase>[0]>): ReplayPhase =>
    replayPhase({
      view: view(),
      model: REPLAY,
      conversationId: "c1",
      sent: 0,
      running: false,
      sending: false,
      ...input,
    });

  test("plays the next recorded prompt while prompts are left", () => {
    expect(phase({})).toEqual({
      kind: "playing",
      prompt: "build a todo list",
      turn: 1,
      turns: 2,
      left: 2,
    });
    expect(phase({ sent: 1 })).toMatchObject({ prompt: "add a due date", turn: 2 });
  });

  test("keeps the replay composer, with no prompt, while a turn runs, the last one too", () => {
    expect(phase({ sent: 1, running: true })).toEqual({
      kind: "playing",
      prompt: null,
      turn: 1,
      turns: 2,
      left: 1,
    });
    // The last turn runs: no prompt is left, so its card holds once it ends (`dock-host.tsx`).
    expect(phase({ sent: 2, running: true })).toMatchObject({
      kind: "playing",
      prompt: null,
      left: 0,
    });
  });

  test("shows the sent prompt's turn while it is on its way", () => {
    expect(phase({ sending: true })).toEqual({
      kind: "playing",
      prompt: null,
      turn: 1,
      turns: 2,
      left: 2,
    });
    expect(phase({ sent: 1, sending: true })).toMatchObject({ prompt: null, turn: 2 });
    expect(phase({ sent: 1, running: true, sending: true })).toMatchObject({ turn: 2 });
  });

  test("ends after the last turn and at a stop: the pointer to Connect or the composer return", () => {
    expect(phase({ sent: 2 })).toEqual({ kind: "ended" });
    expect(phase({ view: view({ state: { stopped: true } }) })).toEqual({ kind: "ended" });
  });

  test("plays in one conversation: the one the route names, or any before it names one", () => {
    const bound = view({ state: { conversation: "c1" } });
    expect(replayHome(view(), "c1")).toBe("open");
    expect(replayHome(bound, "c1")).toBe("here");
    expect(replayHome(bound, "c2")).toBe("elsewhere");
    expect(phase({ view: bound })).toMatchObject({ kind: "playing", turn: 1 });
    // A second chat on the replay's model is ended, so its draft takes the hand-off model.
    expect(phase({ view: bound, conversationId: "c2" })).toEqual({ kind: "ended" });
    expect(phase({ view: bound, conversationId: null })).toEqual({ kind: "ended" });
  });

  test("is off without a replay or on another model", () => {
    expect(phase({ view: null })).toEqual({ kind: "off" });
    expect(phase({ model: { provider: "openrouter", id: "kimi-k2" } })).toEqual({ kind: "off" });
    expect(phase({ model: null })).toEqual({ kind: "off" });
  });

  test("reads a stored chat's model from its last assistant message before Pi starts", () => {
    const messages = [user("m0"), assistant("m1", [])];
    expect(conversationModel(null, messages)).toEqual(REPLAY);
    expect(conversationModel({ provider: "openai", id: "gpt", thinking: "low" }, messages)).toEqual(
      { provider: "openai", id: "gpt", thinking: "low" },
    );
    expect(conversationModel(null, [])).toBeNull();
    expect(promptsSent(messages)).toBe(1);
  });
});

describe("the chat a tab with none selected opens", () => {
  const row = (id: string, persisted: boolean, created: string | null = null) => ({
    id,
    persisted,
    created,
  });

  test("a project with no conversation gets one", () => {
    expect(replayOpening(view(), [])).toBe("create");
  });

  test("the conversation the replay plays in, when it is listed", () => {
    const bound = view({ state: { conversation: "c2" } });
    expect(replayOpening(bound, [row("c1", false), row("c2", true)])).toEqual({ select: "c2" });
    // Played in a chat that is gone (deleted): no other chat can play it.
    expect(replayOpening(bound, [row("c1", false)])).toBeNull();
  });

  test("while it plays nowhere, never an application's or a program's chat", () => {
    const app = {
      ...row("a1", false, "2026-12-05T19:00:00.000Z"),
      owner: { kind: "application" },
    } as const;
    const program = { ...row("p1", false), owner: { kind: "program", programId: "p" } } as const;
    expect(replayOpening(view(), [app, program])).toBeNull();
    expect(replayOpening(view(), [app, row("c1", false, "2026-12-05T18:00:00.000Z")])).toEqual({
      select: "c1",
    });
  });

  test("while it plays nowhere, the newest Helm chat nothing was sent in (another tab made it)", () => {
    expect(replayOpening(view(), [row("c1", true), row("c2", false)])).toEqual({ select: "c2" });
    expect(
      replayOpening(view(), [
        row("c1", false, "2026-12-05T18:05:21.919Z"),
        row("c2", false, "2026-12-05T18:09:00.000Z"),
        row("c3", false),
      ]),
    ).toEqual({ select: "c2" });
  });

  test("none when every chat has messages: the person picks", () => {
    expect(replayOpening(view(), [row("c1", true)])).toBeNull();
  });
});

describe("the chats the open-chat rule puts on the replay", () => {
  test("a listed Helm chat, never an application's or a program's, nor one not listed yet", () => {
    const rows = [
      { id: "c1" },
      { id: "a1", owner: { kind: "application" } },
      { id: "p1", owner: { kind: "program", programId: "p" } },
    ] as const;
    expect(replayTakes(rows, "c1")).toBe(true);
    expect(replayTakes(rows, "a1")).toBe(false);
    expect(replayTakes(rows, "p1")).toBe(false);
    expect(replayTakes(rows, "c2")).toBe(false);
  });
});

describe("the replay's opening settles (the dock waits for it)", () => {
  const LAUNCH = { provider: "openrouter", id: "kimi-k2" } as const;
  const base = {
    answered: true,
    view: view(),
    trouble: false,
    opened: true,
    conversationId: "c1",
    loading: false,
    rows: [{ id: "c1" }],
    messages: 0,
    model: REPLAY,
  } as const;

  test("waits for the route's answer; no replay settles at once", () => {
    expect(replaySettled({ ...base, answered: false })).toBe(false);
    expect(replaySettled({ ...base, view: null, opened: false, conversationId: null })).toBe(true);
  });

  test("a fresh replay's chat waits for its create, its snapshot and the replay model", () => {
    expect(replaySettled({ ...base, opened: false, conversationId: null })).toBe(false);
    expect(replaySettled({ ...base, loading: true })).toBe(false);
    expect(replaySettled({ ...base, model: null })).toBe(false);
    expect(replaySettled({ ...base, model: LAUNCH })).toBe(false);
    // Not listed yet: the probe waits for its row, and so does the dock.
    expect(replaySettled({ ...base, rows: [], model: null })).toBe(false);
    expect(replaySettled(base)).toBe(true);
  });

  test("a reload during a turn waits only for the bound chat's snapshot", () => {
    const bound = { ...base, view: view({ state: { conversation: "c1" } }), messages: 2 };
    expect(replaySettled({ ...bound, loading: true })).toBe(false);
    expect(replaySettled(bound)).toBe(true);
  });

  test("chats the replay does not take, a look that opens none, and trouble settle", () => {
    const owned = { ...base, rows: [{ id: "c1", owner: { kind: "application" } }] } as const;
    expect(replaySettled({ ...owned, model: LAUNCH })).toBe(true);
    expect(replaySettled({ ...base, model: LAUNCH, messages: 1 })).toBe(true);
    const elsewhere = { ...base, view: view({ state: { conversation: "c9" } }), model: LAUNCH };
    expect(replaySettled(elsewhere)).toBe(true);
    expect(replaySettled({ ...base, conversationId: null })).toBe(true);
    expect(replaySettled({ ...base, model: null, trouble: true })).toBe(true);
    expect(replaySettled({ ...base, opened: false, trouble: true })).toBe(true);
  });
});

describe("a cut-off turn (D27)", () => {
  const cut = (changes: Partial<Parameters<typeof cutOffTurn>[0]>) =>
    cutOffTurn({
      view: view(),
      messages: [user("m0"), assistant("m1", [tool("call_t1_m1_c1", "completed", {})])],
      idle: true,
      sentHere: () => false,
      ...changes,
    });
  const finished = { ...assistant("m3", []), stopReason: "stop" } as HelmMessage;
  const promptCut = (turn: number) => ({ turn, continuation: false });

  test("is the last prompt's turn when its Pi is gone before the turn's answer ended", () => {
    expect(cut({})).toEqual(promptCut(1));
    // Cut before any answer, and cut on turn 2.
    expect(cut({ messages: [user("m0")] })).toEqual(promptCut(1));
    expect(cut({ messages: [user("m0"), finished, user("m2")] })).toEqual(promptCut(2));
    expect(
      cut({ messages: [user("m0"), { ...finished, stopReason: "error" } as HelmMessage] }),
    ).toEqual(promptCut(1));
  });

  test("is none for a finished turn, a live one, one this page sent, or a stopped replay", () => {
    expect(cut({ messages: [user("m0"), finished] })).toBeNull();
    expect(cut({ messages: [] })).toBeNull();
    expect(cut({ idle: false })).toBeNull();
    expect(cut({ sentHere: (index) => index === 0 })).toBeNull();
    expect(cut({ view: view({ state: { stopped: true } }) })).toBeNull();
  });

  // Karst's Pi extension ends every settled run with a hidden `karst-turn-end` record; a reload
  // that kills Pi mid-run leaves none.
  const turnEnd = (key: string): HelmMessage => ({
    role: "custom",
    key,
    timestamp: 0,
    parts: [],
    customType: "karst-turn-end",
    display: false,
  });

  test("is none for a finished turn its run's end record follows, after a reload too", () => {
    // A settled turn reloaded: the record is the chat's last message.
    expect(cut({ messages: [user("m0"), finished, turnEnd("e1")] })).toBeNull();
    // The record ends the run, whatever its last message.
    expect(
      cut({
        messages: [
          user("m0"),
          assistant("m1", [tool("call_t1_m1_c1", "completed", {})]),
          turnEnd("e1"),
        ],
      }),
    ).toBeNull();
    // Turn 1's record does not finish turn 2.
    expect(
      cut({
        messages: [
          user("m0"),
          finished,
          turnEnd("e1"),
          user("m2"),
          assistant("m3", [tool("call_t2_m1_c1", "completed", {})]),
        ],
      }),
    ).toEqual(promptCut(2));
  });

  test("is none for a turn the replay's stop ended, which a new start's route no longer says", () => {
    const ended = (changes: Partial<HelmMessage>) =>
      cut({ messages: [user("m0"), { ...finished, ...changes } as HelmMessage] });
    // Helm cancelled the turn at an answer stop.
    expect(ended({ stopReason: "aborted" })).toBeNull();
    // A held save's answer failed at the stop (`response.failed`, `replay_stopped`).
    expect(
      ended({ stopReason: "error", errorMessage: "replay_stopped: " + REPLAY_STOPPED_TEXT }),
    ).toBeNull();
    expect(ended({ stopReason: "error", errorMessage: REPLAY_STOPPED_TEXT })).toBeNull();
    // Another error is a turn the reload may have cut: it is played again.
    expect(ended({ stopReason: "error", errorMessage: "terminated" })).toEqual(promptCut(1));
  });

  test("a continuation turn cut short, or one a gone Pi never sent, is a continuation cut", () => {
    // Prompt 1 is followed by two scripted continuation turns.
    const chained = view({
      prompts: ["build a todo list", "add a due date"],
      turns: [
        { kind: "prompt" },
        { kind: "continuation" },
        { kind: "continuation" },
        { kind: "prompt" },
      ],
    });
    const continued = (key: string): HelmMessage => ({
      role: "custom",
      key,
      timestamp: 0,
      parts: [],
      customType: "karst-continuation",
      display: true,
    });
    const at = (messages: HelmMessage[]) => cut({ view: chained, messages });
    const first = [user("m0"), finished, turnEnd("e1")];
    const streaming = assistant("m5", [tool("call_t2_m1_c1", "completed", {})]);
    // Cut while continuation 1 streamed: the prompt run's end record is before it, not in it.
    expect(at([...first, continued("k1"), streaming])).toEqual({ turn: 1, continuation: true });
    // Prompt 1's run ended and its first continuation never came.
    expect(at(first)).toEqual({ turn: 1, continuation: true });
    // Continuation 1 ended and continuation 2 never came.
    expect(at([...first, continued("k1"), finished, turnEnd("e2")])).toEqual({
      turn: 1,
      continuation: true,
    });
    // Both came and ended: nothing is due.
    expect(
      at([
        ...first,
        continued("k1"),
        finished,
        turnEnd("e2"),
        continued("k2"),
        finished,
        turnEnd("e3"),
      ]),
    ).toBeNull();
    // The person stopped the prompt's run: no continuation follows an aborted run.
    expect(at([user("m0"), { ...finished, stopReason: "aborted" } as HelmMessage])).toBeNull();
  });
});

describe("the stop line the stop notice replaces", () => {
  const said = (key: string, text: string): HelmMessage =>
    ({
      ...assistant(key, []),
      parts: [{ kind: "text", key: `${key}:0`, text, final: true }],
      stopReason: "stop",
    }) as HelmMessage;

  test("drops the first stop-line message only; later ones and other text stay", () => {
    const messages = [
      user("m0"),
      said("m1", "Built it."),
      said("m2", REPLAY_STOPPED_TEXT),
      user("m3"),
      said("m4", REPLAY_STOPPED_TEXT),
    ];
    const shown = withoutReplayStopLine({ ...initialHelmState, messages });
    expect(shown.messages.map((message) => message.key)).toEqual(["m0", "m1", "m3", "m4"]);
  });

  test("returns the same state when no message is the stop line", () => {
    const state = { ...initialHelmState, messages: [user("m0"), said("m1", "Built it.")] };
    expect(withoutReplayStopLine(state)).toBe(state);
  });
});

describe("Autoplay", () => {
  const at = { view: view(), model: REPLAY, conversationId: "c1", sending: false } as const;
  const playing = replayPhase({ ...at, sent: 1, running: false });
  const running = replayPhase({ ...at, sent: 1, running: true });

  const go = { autoplay: true, started: true, paused: false, sending: false } as const;

  test("sends the next prompt once the turn settled", () => {
    expect(autoplaySends({ ...go, phase: playing })).toBe(true);
    expect(autoplaySends({ ...go, phase: running })).toBe(false);
  });

  test("waits while off, not started, paused, sending, or after the last turn", () => {
    const ended = replayPhase({ ...at, sent: 2, running: false });
    expect(autoplaySends({ ...go, autoplay: false, phase: playing })).toBe(false);
    expect(autoplaySends({ ...go, started: false, phase: playing })).toBe(false);
    expect(autoplaySends({ ...go, paused: true, phase: playing })).toBe(false);
    expect(autoplaySends({ ...go, sending: true, phase: playing })).toBe(false);
    expect(autoplaySends({ ...go, phase: ended })).toBe(false);
  });

  test("the button plays until started, then pauses while the replay moves on by itself", () => {
    const idle = { ...go, started: false } as const;
    expect(replayPlayButton({ ...idle, phase: playing })).toEqual({ kind: "play", enabled: true });
    expect(replayPlayButton({ ...idle, phase: running })).toEqual({ kind: "pause", enabled: true });
    expect(replayPlayButton({ ...idle, sending: true, phase: playing })).toEqual({
      kind: "pause",
      enabled: true,
    });
    // Started, Autoplay sends the next prompt: Pause stops it.
    expect(replayPlayButton({ ...go, phase: playing })).toEqual({ kind: "pause", enabled: true });
    expect(replayPlayButton({ ...go, autoplay: false, phase: playing })).toEqual({
      kind: "play",
      enabled: true,
    });
    // Paused, Play resumes, mid-turn too.
    expect(replayPlayButton({ ...go, paused: true, phase: running })).toEqual({
      kind: "play",
      enabled: true,
    });
    expect(replayPlayButton({ ...go, phase: { kind: "ended" } })).toEqual({
      kind: "play",
      enabled: false,
    });
  });

  test("waits 1.2 s / speed after the turn and its continuations settle", () => {
    expect(autoplayWaitMs(1)).toBe(1_200);
    expect(autoplayWaitMs(2)).toBe(600);
    expect(autoplayWaitMs(4)).toBe(300);
  });
});

describe("continuation and stopped turns", () => {
  // Prompt, two continuations, a prompt the person stopped, a prompt.
  const turns: ReplayViewV1["turns"] = [
    { kind: "prompt" },
    { kind: "continuation" },
    { kind: "continuation" },
    { kind: "prompt", stopped: true },
    { kind: "prompt" },
  ];
  const scripted = view({ prompts: ["a", "b", "c"], turns });
  const continued = (key: string): HelmMessage => ({
    role: "custom",
    key,
    timestamp: 0,
    customType: "karst-continuation",
    parts: [],
    display: true,
  });
  const ended = (key: string, stopReason: "stop" | "aborted"): HelmMessage => ({
    role: "assistant",
    key,
    timestamp: 0,
    parts: [],
    provider: "karst-replay",
    model: "replay",
    stopReason,
  });

  test("maps the k-th prompt to its scenario turn, continuations counted", () => {
    expect([1, 2, 3, 4].map((prompt) => promptTurnIndex(scripted, prompt))).toEqual([0, 3, 4, -1]);
    expect(currentTurn(scripted, [])).toBeNull();
    expect(currentTurn(scripted, [user("u1")])).toBe(1);
    expect(currentTurn(scripted, [user("u1"), ended("a1", "stop"), continued("k1")])).toBe(2);
    expect(currentTurn(scripted, [user("u1"), continued("k1"), continued("k2"), user("u2")])).toBe(
      4,
    );
  });

  test("the sent prompt's scripted continuations are left until each arrived", () => {
    const first = [user("u1"), ended("a1", "stop")];
    expect(continuationsLeft(scripted, [])).toBe(0);
    expect(continuationsLeft(scripted, first)).toBe(2);
    expect(continuationsLeft(scripted, [...first, continued("k1"), ended("a2", "stop")])).toBe(1);
    expect(
      continuationsLeft(scripted, [
        ...first,
        continued("k1"),
        continued("k2"),
        ended("a3", "stop"),
      ]),
    ).toBe(0);
    // A run that ended aborted (the person's Stop) gets no continuation after it.
    expect(continuationsLeft(scripted, [user("u1"), ended("a1", "aborted")])).toBe(0);
    // A prompt with no continuation after it.
    expect(continuationsLeft(scripted, [...first, user("u2")])).toBe(0);
    // The phase keeps the turn running meanwhile: no prompt is offered.
    expect(
      replayPhase({
        view: scripted,
        model: REPLAY,
        conversationId: "c1",
        sent: 1,
        running: continuationsLeft(scripted, first) > 0,
        sending: false,
      }),
    ).toMatchObject({ kind: "playing", prompt: null, turn: 1, turns: 3 });
  });

  test("a stopped turn is read until its stop hold shows, then the hold names it", () => {
    const second = [user("u1"), continued("k1"), continued("k2"), user("u2")];
    expect(stopDue(scripted, second, true)).toBe(true);
    expect(stopDue(scripted, second, false)).toBe(false);
    expect(stopDue(scripted, [user("u1")], true)).toBe(false);
    const held = view({ turns, state: { held: [{ kind: "stop", turn: 4 }] } });
    expect(stopDue(held, second, true)).toBe(false);
    expect(heldStop(held)).toBe(4);
    expect(heldStop(scripted)).toBeNull();
  });
});

describe("checking results (D4, D22)", () => {
  const none = { through: null, stopped: false } as const;
  const saved = { status: "saved", diagnostics: [] };
  const read = { outcome: "read" };

  test("reads a result as the recording does", () => {
    expect(resultOutcome(tool("c", "completed", saved))).toEqual({ status: "saved", codes: [] });
    expect(resultOutcome(tool("c", "error"))).toEqual({ status: "error", codes: [] });
    expect(
      resultOutcome(
        tool("c", "completed", {
          status: "drafted",
          diagnostics: [{ code: "KST_B" }, { code: "KST_A" }],
        }),
      ),
    ).toEqual({ status: "refused", codes: ["KST_A", "KST_B"] });
  });

  test("a streamed delta reads no finished result again; equal to a cold read", () => {
    // BUGS #6621: the dock read every finished call's result against the recording on each
    // streamed delta, work in the conversation's call count per streamed word.
    let reads = 0;
    const counted = (part: HelmToolPart): HelmToolPart => ({
      ...part,
      result: new Proxy(part.result as object, {
        get(target, name, receiver) {
          reads += 1;
          return Reflect.get(target, name, receiver) as unknown;
        },
      }) as JsonValue,
    });
    const first = counted(
      tool("call_t1_m1_c1", "completed", { status: "drafted", diagnostics: [{ code: "KST_X" }] }),
    );
    const second = counted(tool("call_t1_m1_c2", "completed", read));
    const streaming = (text: string): HelmMessage => ({
      role: "assistant",
      key: "m2",
      timestamp: 0,
      parts: [{ kind: "text", key: "m2:0", text, final: false }],
      provider: "karst-replay",
      model: "replay",
      stopReason: "toolUse",
    });
    const done = assistant("m1", [first, second]);
    const shown = view();
    let previous = replayResults(shown, [user("m0"), done, streaming("A")]);
    expect(reads).toBeGreaterThan(0);
    for (const text of ["A b", "A b c"]) {
      const messages = [user("m0"), done, streaming(text)];
      const before = reads;
      const next = replayResults(shown, messages);
      expect(reads).toBe(before);
      expect(sameReplayResults(next, previous)).toBe(true);
      // Cold: the same messages as new objects read afresh to equal results.
      const fresh = JSON.parse(JSON.stringify([user("m0"), done])) as HelmMessage[];
      expect(next).toEqual(replayResults(view(), fresh));
      previous = next;
    }
    expect(previous.differing.map((result) => result.call.id)).toEqual(["t1.s1"]);
    // A new view's calls are read against again.
    expect(sameReplayResults(replayResults(view(), [user("m0"), done]), previous)).toBe(false);
  });

  test("a delta that finishes no call reads no finished message; warm = cold", () => {
    // BUGS #6621: each streamed delta walked every message's parts to find the calls' results.
    // Results continue the ones before them while the open message's calls stay unfinished.
    let reads = 0;
    const counted = (part: HelmToolPart): HelmToolPart =>
      new Proxy(part, {
        get(target, name, receiver) {
          reads += 1;
          return Reflect.get(target, name, receiver) as unknown;
        },
      });
    const done = assistant("m1", [
      counted(
        tool("call_t1_m1_c1", "completed", { status: "drafted", diagnostics: [{ code: "KST_X" }] }),
      ),
      counted(tool("call_t1_m1_c2", "completed", read)),
    ]);
    const open = (parts: HelmPart[]): HelmMessage => ({
      role: "assistant",
      key: "m3",
      timestamp: 0,
      parts,
      provider: "karst-replay",
      model: "replay",
      stopReason: "pending",
    });
    const text = (words: string): HelmPart => ({
      kind: "text",
      key: "m3:0",
      text: words,
      final: false,
    });
    const call = (status: HelmToolPart["status"], argsText: string): HelmToolPart => ({
      ...tool("call_t2_m1_c1", status, status === "completed" ? saved : undefined),
      key: "m3:1",
      argsText,
    });
    const head = [user("m0"), done, user("m2")];
    // Each version of the open message, and whether its delta reads no finished message.
    const versions: [HelmMessage, boolean][] = [
      [open([text("A")]), true],
      [open([text("A b")]), true],
      [open([text("A b"), call("pending", "")]), false],
      [open([text("A b"), call("pending", '{"pa')]), true],
      [open([text("A b"), call("running", '{"path": "a"}')]), true],
      [open([text("A b"), call("completed", '{"path": "a"}')]), false],
    ];
    const shown = view();
    let previous = replayResults(shown, [...head, open([])]);
    for (const [message, skips] of versions) {
      const before = reads;
      const next = replayResults(shown, [...head, message], previous);
      if (skips) expect(reads).toBe(before);
      const fresh = JSON.parse(JSON.stringify([...head, message])) as HelmMessage[];
      expect(next).toEqual(replayResults(shown, fresh));
      // What replay mode's memo keeps: equal results notify nothing, and the memo keeps the old.
      previous = sameReplayResults(previous, next) ? previous : next;
    }
    expect(previous.checked.map((result) => result.call.id)).toEqual(["t1.s1", "t1.s2", "t2.s1"]);
    // A change to an earlier message reads the results again: its second call runs once more.
    const rerun = assistant("m1", [
      (done as Extract<HelmMessage, { role: "assistant" }>).parts[0] as HelmToolPart,
      tool("call_t1_m1_c2", "running"),
    ]);
    const changed = [user("m0"), rerun, user("m2"), versions[5]![0]];
    const again = replayResults(shown, changed, previous);
    expect(again).toEqual(
      replayResults(shown, JSON.parse(JSON.stringify(changed)) as HelmMessage[]),
    );
    expect(again.checked.map((result) => result.call.id)).toEqual(["t1.s1"]);
    // Another view's results are read again.
    const other = view();
    const before = reads;
    expect(replayResults(other, [...head, versions[4]![0]], previous).checked).toHaveLength(2);
    expect(reads).toBeGreaterThan(before);
  });

  test("posts checkedThrough only once every earlier issued call has its result", () => {
    // t1.s2 finished first: posting it would also acknowledge t1.s1's unread result.
    const early = [
      user("m0"),
      assistant("m1", [
        tool("call_t1_m1_c1|fc_1", "running"),
        tool("call_t1_m1_c2|fc_2", "completed", read),
      ]),
    ];
    expect(replayCommand(view(), replayResults(view(), early), none)).toBeNull();
    const both = [
      user("m0"),
      assistant("m1", [
        tool("call_t1_m1_c1|fc_1", "completed", saved),
        tool("call_t1_m1_c2|fc_2", "completed", read),
      ]),
    ];
    expect(replayCommand(view(), replayResults(view(), both), none)).toEqual({
      checkedThrough: "t1.s2",
    });
  });

  test("checks results that agree, once, and never one the route already acknowledged", () => {
    const one = [user("m0"), assistant("m1", [tool("call_t1_m1_c1", "completed", saved)])];
    const results = replayResults(view(), one);
    expect(replayCommand(view(), results, none)).toEqual({ checkedThrough: "t1.s1" });
    expect(replayCommand(view(), results, { through: "t1.s1", stopped: false })).toBeNull();
    expect(replayCommand(view({ state: { checkedThrough: "t1.s2" } }), results, none)).toBeNull();
  });

  test("passes over calls never issued (dropped or unreplayable)", () => {
    const later = [
      user("m0"),
      assistant("m1", [tool("call_t1_m1_c2", "completed", read)]),
      user("m2"),
      assistant("m3", [tool("call_t2_m1_c1", "completed", saved)]),
    ];
    expect(replayCommand(view(), replayResults(view(), later), none)).toEqual({
      checkedThrough: "t2.s1",
    });
  });

  test("under stop, posts stop at the first difference and names the step", () => {
    const differs = [
      user("m0"),
      assistant("m1", [
        tool("call_t1_m1_c1", "completed", { status: "drafted", diagnostics: [{ code: "KST_X" }] }),
        tool("call_t1_m1_c2", "completed", read),
      ]),
    ];
    const results = replayResults(view(), differs);
    expect(results.differing.map((result) => [result.call.id, result.differs])).toEqual([
      ["t1.s1", ["status", "codes"]],
    ]);
    expect(replayCommand(view(), results, none)).toEqual({ stop: true });
    expect(replayCommand(view(), results, { through: null, stopped: true })).toBeNull();
    expect(replayCommand(view({ state: { stopped: true } }), results, none)).toBeNull();
    expect(replayStopNotice(results.differing[0]!)).toBe(
      "Replay stopped: step t1.s1 (source_edit) differs from the recording.",
    );
  });

  test("a result that differs only in rendered or its run's ending is noted, never a stop", () => {
    // The recording's tab showed the save; the replay's tab is on another page.
    const shown = view({
      calls: [
        {
          id: "t1.s1",
          callId: "call_t1_m1_c1",
          turn: 1,
          tool: "source_edit",
          recorded: { status: "saved", codes: [], rendered: { outcome: "shown" } },
        },
        // The person's navigation replaced the page the recorded observe ran on.
        {
          id: "t1.s2",
          callId: "call_t1_m1_c2",
          turn: 1,
          tool: "app_observe",
          recorded: { status: "ok", codes: ["ended:document-replaced"] },
        },
      ],
    });
    const notShown = { ...saved, rendered: { outcome: "not-shown" } };
    const results = replayResults(shown, [
      user("m0"),
      assistant("m1", [
        tool("call_t1_m1_c1", "completed", notShown),
        tool("call_t1_m1_c2", "completed", { outcome: "ok", ended: "completed" }),
      ]),
    ]);
    expect(results.differing).toEqual([]);
    expect(results.noted.map((result) => [result.call.id, replayRowNote(result)])).toEqual([
      ["t1.s1", [{ kind: "note", text: "Rendered differently: shown → not-shown." }]],
      ["t1.s2", [{ kind: "note", text: "Ended differently: document-replaced → completed." }]],
    ]);
    expect(replayCommand(shown, results, none)).toEqual({ checkedThrough: "t1.s2" });
    // Refused as well: a divergence on status and codes, which stops; the row keeps the note, in
    // the same sentence, so only the divergence takes the warning colour.
    const refused = replayResults(shown, [
      user("m0"),
      assistant("m1", [
        tool("call_t1_m1_c1", "completed", {
          status: "drafted",
          diagnostics: [{ code: "KST_X" }],
          rendered: { outcome: "not-shown" },
        }),
      ]),
    ]);
    expect(refused.differing.map((result) => result.differs)).toEqual([["status", "codes"]]);
    expect(replayRowNote(refused.differing[0]!)).toEqual([
      { kind: "divergence", text: "Differs from the recording: status, codes" },
      { kind: "note", text: "; rendered differently: shown → not-shown." },
    ]);
    expect(replayCommand(shown, refused, none)).toEqual({ stop: true });
  });

  test("an act step the replay answered with its recorded refusal agrees, and its row says it was not run", () => {
    const covered = view({
      calls: [
        {
          id: "t1.s1",
          callId: "call_t1_m1_c1",
          turn: 1,
          tool: "app_act",
          recorded: { status: "ok", codes: ["step-1:target-covered"] },
        },
      ],
    });
    const step = { kind: "click", outcome: "target-covered", detail: "covered by html.dark" };
    const results = replayResults(covered, [
      user("m0"),
      assistant("m1", [
        tool("call_t1_m1_c1", "completed", {
          outcome: "ok",
          ended: "completed",
          steps: [{ ...step, replayed: true }],
        }),
      ]),
    ]);
    expect(results.differing).toEqual([]);
    expect(results.noted.map((result) => [result.call.id, replayRowNote(result)])).toEqual([
      ["t1.s1", [{ kind: "note", text: "Step 1's failure replayed, not reproduced." }]],
    ]);
    expect(replayCommand(covered, results, none)).toEqual({ checkedThrough: "t1.s1" });
    // A step run in the replay that succeeded still diverges.
    const ran = replayResults(covered, [
      user("m0"),
      assistant("m1", [
        tool("call_t1_m1_c1", "completed", {
          outcome: "ok",
          ended: "completed",
          steps: [{ kind: "click", outcome: "ok" }],
        }),
      ]),
    ]);
    expect(ran.differing.map((result) => result.differs)).toEqual([["codes"]]);
  });

  test("under continue, never stops and never changes onDivergence: it checks on", () => {
    const differs = [
      user("m0"),
      assistant("m1", [tool("call_t1_m1_c1", "error"), tool("call_t1_m1_c2", "completed", read)]),
    ];
    const continued = view({ onDivergence: "continue" });
    const results = replayResults(continued, differs);
    expect(results.differing).toHaveLength(1);
    const command = replayCommand(continued, results, none);
    expect(command).toEqual({ checkedThrough: "t1.s2" });
    expect(command).not.toHaveProperty("onDivergence");
  });

  test("an interrupted call is finished but not compared", () => {
    const interrupted: HelmToolPart = {
      ...tool("call_t1_m1_c1", "error"),
      interruption: "message-aborted",
    };
    const results = replayResults(view(), [user("m0"), assistant("m1", [interrupted])]);
    expect(results.differing).toEqual([]);
    expect(results.checked.map((result) => result.call.id)).toEqual(["t1.s1"]);
  });

  test("an answered ask_questions result differs when its answers are not the recorded ones", () => {
    const blue = [{ question: "Which colour?", selected: ["Blue"], custom: "" }];
    const asking = view({
      calls: [
        {
          id: "t1.s1",
          callId: "call_t1_m1_c1",
          turn: 1,
          tool: "ask_questions",
          recorded: { status: "answered", codes: [] },
          answer: { answers: blue },
        },
      ],
    });
    const answered = (answers: unknown) =>
      replayResults(asking, [
        user("m0"),
        assistant("m1", [tool("call_t1_m1_c1", "completed", { status: "answered", answers })]),
      ]).differing.map((result) => result.differs);
    // The same answers, key order aside, agree.
    expect(answered([{ custom: "", selected: ["Blue"], question: "Which colour?" }])).toEqual([]);
    expect(answered([{ ...blue[0], selected: ["Red"] }])).toEqual([["answers"]]);
  });
});

describe("read-only question forms", () => {
  const playing: ReplayPhase = { kind: "playing", prompt: null, turn: 1, turns: 2, left: 1 };
  test("a question of the conversation the replay plays in is read-only while it plays", () => {
    const bound = view({ state: { conversation: "c1" } });
    expect(replayAnswersQuestion(bound, playing, { sessionId: "c1" })).toBe(true);
    expect(replayAnswersQuestion(bound, playing, { sessionId: "c2" })).toBe(false);
    expect(replayAnswersQuestion(bound, { kind: "ended" }, { sessionId: "c1" })).toBe(false);
    expect(replayAnswersQuestion(view(), playing, { sessionId: "c1" })).toBe(false);
    expect(replayAnswersQuestion(null, playing, { sessionId: "c1" })).toBe(false);
  });
});

describe("the hand-off model (D8)", () => {
  const launch = (model: string, loginRequired = false): SettingsLaunchV1 =>
    ({
      revision: 1,
      launchSelection: { model, reasoning: "medium" },
      ...(loginRequired ? { loginRequired: true as const } : {}),
      route: "agent",
      classifier: null,
      instructionSets: { projectDefault: [], options: [], groups: [] },
    }) as SettingsLaunchV1;

  test("holds the visitor's launch model once a provider is signed in", () => {
    expect(handoffModel(launch("openrouter/moonshotai/kimi-k2"))).toEqual({
      provider: "openrouter",
      modelId: "moonshotai/kimi-k2",
      thinkingLevel: "medium",
    });
  });

  test("holds none while a login is required or the launch is the replay's own model", () => {
    expect(handoffModel(launch("openrouter/kimi-k2", true))).toBeNull();
    expect(handoffModel(launch("karst-replay/replay"))).toBeNull();
  });
});

describe("the control route's channel", () => {
  const wire = (status: number, body: string) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const channel = createReplayChannel({
      clientId: () => "client-1",
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(status === 204 ? null : body, { status });
      },
    });
    return { channel, calls };
  };

  test("reads the view and posts a command as JSON with the client header", async () => {
    const { channel, calls } = wire(200, JSON.stringify(view()));
    expect(await channel.read()).toEqual({ kind: "view", view: view() });
    expect(await channel.send({ speed: 4, loadId: "load-1" })).toMatchObject({ kind: "view" });
    expect(calls.map(({ url, init }) => [url, init.method, init.body])).toEqual([
      [PROJECT_REPLAY_PATH, "GET", undefined],
      [PROJECT_REPLAY_PATH, "POST", '{"speed":4,"loadId":"load-1"}'],
    ]);
    expect(calls[1]!.init.headers).toMatchObject({
      [HELM_CLIENT_HEADER]: "client-1",
      "content-type": "application/json",
    });
  });

  test("204 and 404 are a project without a replay; 409 another load; another answer or shape fails", async () => {
    // A read without a replay answers 204, which a browser logs as no error.
    expect(await wire(204, "").channel.read()).toEqual({ kind: "unavailable" });
    expect(await wire(404, "project-replay-unavailable").channel.read()).toEqual({
      kind: "unavailable",
    });
    expect(
      await wire(400, "project-replay-invalid: speed").channel.send({ speed: 9, loadId: "load-1" }),
    ).toEqual({ kind: "failed", message: "project-replay-invalid: speed" });
    // A command of another load, or one that reaches a closed replay: not a miss.
    expect(
      await wire(409, "project-replay-closed").channel.send({ speed: 2, loadId: "load-0" }),
    ).toEqual({ kind: "closed" });
    expect((await wire(200, '{"revision":2}').channel.read()).kind).toBe("failed");
    // Revision 3 names its load and its turns.
    for (const changed of [
      { revision: 2 },
      { loadId: "" },
      { loadId: undefined },
      { turns: undefined },
      { turns: [{ kind: "steer" }] },
    ])
      expect(() => parseReplayView({ ...view(), ...changed }), JSON.stringify(changed)).toThrow();
    expect(() => parseReplayView({ ...view(), onDivergence: "maybe" })).toThrow();
    const unnamed = view() as unknown as { state: Record<string, unknown> };
    expect(() =>
      parseReplayView({ ...unnamed, state: { ...unnamed.state, conversation: 1 } }),
    ).toThrow();
  });

  test("a miss retries after 0.5 s, doubling up to 8 s", () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(replayRetryMs)).toEqual([
      500, 1_000, 2_000, 4_000, 8_000, 8_000, 8_000,
    ]);
  });
});

// Replay mode's controller below the DOM (`replay-mode.ts`) over a fake binding and control route:
// a fresh replay project opens its chat on the replay model, Send and Autoplay post the recorded
// prompts in order, Speed and Pause post to the route, results post `checkedThrough` in order and
// `stop` at the first difference, only in the conversation the route names, and failed posts and
// starts retry.
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { QuestionChannel } from "@karst/chat/program-question";
import type { HelmQuestion, HelmSessionRowV1 } from "@karst/chat/protocol";
import type { ReplayControlCommandV1, ReplayViewV1 } from "@karst/chat/replay";
import { initialHelmState, type HelmMessage, type HelmState } from "@karst/chat/state";
import type { TabStorage } from "@karst/chat/tab-storage";
import type { HistoryChannel, HistoryCommandResult } from "../src/panel/history-channel";
import type { ReplayChannel, ReplayReply } from "../src/panel/replay-channel";
import { SEND_LINES } from "../src/panel/history-view";
import { createReplayMode, type ReplayModeOptions } from "../src/panel/replay-mode";
import { REPLAY_INTERRUPTED_NOTICE, REPLAY_TROUBLE_NOTICE } from "../src/panel/replay-model";
import { PAINT_SETTLE_MS, REWIND_SEEN_MS } from "../src/panel/replay-model";
import type { HelmBinding } from "../src/panel/use-helm";

const cleanup: (() => void)[] = [];
beforeEach(() => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("karst.helm.replay.v1")];
});
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  vi.useRealTimers();
});

const VIEW: ReplayViewV1 = {
  revision: 4,
  loadId: "load-1",
  prompts: ["first prompt", "second prompt"],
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
  state: {
    speed: 4,
    paused: false,
    stopped: false,
    checkedThrough: null,
    held: [],
    conversation: null,
  },
};
/** The view once chat `c1`'s Pi posted its first request. */
const BOUND: ReplayViewV1 = { ...VIEW, state: { ...VIEW.state, conversation: "c1" } };

/** The control route; `sent` lists each command without its `loadId`, which must be the view's. */
function route(initial: ReplayViewV1 = VIEW) {
  let current = initial;
  const sent: Omit<ReplayControlCommandV1, "loadId">[] = [];
  /** Commands the route answered `closed`: another load's (409 `project-replay-closed`). */
  const closed: ReplayControlCommandV1[] = [];
  const reads = { count: 0 };
  const channel: ReplayChannel = {
    read: async () => {
      reads.count += 1;
      return { kind: "view", view: current };
    },
    send: async (command) => {
      if (command.loadId !== current.loadId) {
        closed.push(command);
        return { kind: "closed" };
      }
      const { loadId: _loadId, ...fields } = command;
      sent.push(fields);
      current = {
        ...current,
        state: {
          ...current.state,
          ...(command.speed === undefined ? {} : { speed: command.speed }),
          ...(command.paused === undefined ? {} : { paused: command.paused }),
          ...(command.stop === true ? { stopped: true } : {}),
          ...(command.checkedThrough === undefined
            ? {}
            : { checkedThrough: command.checkedThrough }),
          // The fake's scenario has one call per turn: unchecking a call goes back to none.
          ...(command.uncheck === undefined ? {} : { checkedThrough: null }),
        },
      };
      return { kind: "view", view: current };
    },
  };
  /** The route as a Pi request from `conversation` binds it. */
  const bind = (conversation: string) => {
    current = { ...current, state: { ...current.state, conversation } };
  };
  /** Another poster (another tab, an earlier check) stopped the replay; the next reply says so. */
  const stopElsewhere = () => {
    current = { ...current, state: { ...current.state, stopped: true } };
  };
  /** The service loaded `next` in place: a new load serves from now on. */
  const load = (next: ReplayViewV1) => {
    current = next;
  };
  return { channel, sent, closed, reads, bind, stopElsewhere, load };
}

const userMessage = (key: string): HelmMessage => ({
  role: "user",
  key,
  timestamp: 0,
  parts: [{ kind: "text", key: `${key}:0`, text: "p", final: true }],
});
const assistantMessage = (
  key: string,
  callId: string,
  status: string,
  extra: Readonly<Record<string, unknown>> = {},
): HelmMessage => ({
  role: "assistant",
  key,
  timestamp: 0,
  provider: "karst-replay",
  model: "replay",
  stopReason: "toolUse",
  parts: [
    {
      kind: "tool",
      key: `${key}:0`,
      toolCallId: `${callId}|fc_1`,
      toolName: "source_edit",
      status: "completed",
      argsText: "{}",
      result: {
        content: [],
        details: {
          mcpTool: "source_edit",
          result: {
            structuredContent: { status, ...extra },
          },
        },
      },
    },
  ],
});

type CommandResult = Awaited<ReturnType<HelmBinding["command"]>>;
const OK = { ok: true, response: { id: "r", data: null } } as unknown as CommandResult;

function mount(options: {
  readonly selected?: string | null;
  readonly sessions?: readonly HelmSessionRowV1[];
  readonly channel: ReplayChannel;
  readonly initial?: Partial<HelmState>;
  readonly command?: (command: unknown) => CommandResult;
  readonly questions?: QuestionChannel;
  readonly history?: Pick<HistoryChannel, "send">;
  readonly view?: ReplayModeOptions["view"];
  readonly tabStorage?: TabStorage;
  readonly loads?: (listener: (load: object) => void) => () => void;
  /** The selected chat's first snapshot has not arrived (`HelmBindingView.loading`). */
  readonly loading?: boolean;
  /** `create` answers after this many ms, and selects only when nothing was selected meanwhile. */
  readonly createAfterMs?: number;
  /** The conversation last selected in this browser. */
  readonly lastChat?: string | null;
}) {
  const [loading, setLoading] = createSignal(options.loading === true, { ownedWrite: true });
  const [conversationId, setConversationId] = createSignal<string | null>(
    options.selected === undefined ? "c1" : options.selected,
    { ownedWrite: true },
  );
  const [state, setState] = createSignal<HelmState>(
    {
      ...initialHelmState,
      attachment: "browser",
      model: { provider: "karst-replay", id: "replay", thinking: "off" },
      ...options.initial,
    },
    { ownedWrite: true },
  );
  const commands: unknown[] = [];
  /** Commands sent to a named conversation (`commandIn`). */
  const commandsIn: [string, unknown][] = [];
  const prompts: string[] = [];
  const created = { count: 0 };
  // The service lists a Helm chat it created once the page shows it.
  const [createdRow, setCreatedRow] = createSignal(false, { ownedWrite: true });
  const binding = {
    state,
    // A fixture's fields read the whole state: coarser tracking, the same values.
    get stateFields() {
      return state();
    },
    get viewFields() {
      return (this as unknown as HelmBinding).view();
    },
    conversationId,
    view: () => ({
      conversationId: conversationId(),
      state: state(),
      loading: conversationId() !== null && loading(),
      link: "open",
      linkFailure: null,
      conversationFailure: null,
      commandFailure: null,
    }),
    select: (id: string | null) => setConversationId(id),
    create: async () => {
      created.count += 1;
      setCreatedRow(true);
      if (options.createAfterMs === undefined) setConversationId("created");
      else {
        await new Promise((resolve) => setTimeout(resolve, options.createAfterMs));
        if (conversationId() === null) setConversationId("created");
      }
      return { ok: true, conversationId: "created" };
    },
    command: async (command: unknown) => {
      commands.push(command);
      return options.command?.(command) ?? OK;
    },
    submit: async (input: { readonly message: string }) => {
      prompts.push(input.message);
      return { ok: true, response: { id: "r", data: null } };
    },
    interrupt: async () => {
      commands.push({ type: "cancel" });
      return OK;
    },
    commandIn: async (id: string, command: unknown) => {
      commandsIn.push([id, command]);
      return options.command?.(command) ?? OK;
    },
  } as unknown as HelmBinding;
  const replay = createRoot((dispose) => {
    cleanup.push(dispose);
    return createReplayMode({
      binding,
      rows: {
        loaded: () => true,
        loading: () => false,
        sessions: () => [
          ...(options.sessions ?? [{ id: "c1" } as HelmSessionRowV1]),
          ...(createdRow() ? [{ id: "created", persisted: false } as HelmSessionRowV1] : []),
        ],
      },
      loginRequired: () => true,
      channel: options.channel,
      questions: options.questions ?? questionRoute().channel,
      ...(options.history === undefined ? {} : { history: options.history }),
      ...(options.view === undefined ? {} : { view: options.view }),
      tabStorage: options.tabStorage ?? memoryStorage(),
      lastChat: () => options.lastChat ?? null,
      ...(options.loads === undefined ? {} : { loads: options.loads }),
    });
  });
  const change = (next: Partial<HelmState>) => setState((current) => ({ ...current, ...next }));
  return {
    replay,
    commands,
    commandsIn,
    prompts,
    change,
    state,
    select: setConversationId,
    conversationId,
    created,
    setLoading,
  };
}

/** Tab storage in memory, as a tab's `sessionStorage` would keep it. */
function memoryStorage(initial: Record<string, string> = {}): TabStorage & {
  readonly values: Map<string, string>;
} {
  const values = new Map(Object.entries(initial));
  return {
    values,
    readable: () => true,
    read: (key) => values.get(key) ?? null,
    write: (key, value) => void (value === null ? values.delete(key) : values.set(key, value)),
  };
}

/** A question route that records each call and answers `submit` with `submitted`. */
function questionRoute(submitted: { ok: boolean } = { ok: true }) {
  const calls: unknown[][] = [];
  const channel: QuestionChannel = {
    submit: async (...args) => {
      calls.push(["submit", args[0], args[2]]);
      return submitted.ok ? { ok: true } : { ok: false, issues: [] };
    },
    skip: async (id) => void calls.push(["skip", id]),
    cancel: async (id) => void calls.push(["cancel", id]),
    fail: async (id) => void calls.push(["fail", id]),
  };
  return { channel, calls };
}

async function settled(assert: () => void): Promise<void> {
  await vi.waitFor(
    () => {
      flush();
      assert();
    },
    { timeout: 3_000 },
  );
}

const START = { type: "start" };
const SET_MODEL = { type: "set_model", provider: "karst-replay", modelId: "replay" };
/** A chat whose Pi has not started. */
const UNSTARTED: Partial<HelmState> = { attachment: "none", model: null };

describe("opening", () => {
  test("a fresh replay project's chat is created on the replay model", async () => {
    const { channel } = route();
    const { commands } = mount({ selected: null, sessions: [], channel, initial: UNSTARTED });
    await settled(() => expect(commands).toEqual([START, SET_MODEL]));
  });

  test("an empty chat reloaded before its model was set takes it, while the replay plays nowhere", async () => {
    const { channel } = route();
    const launched = { provider: "openrouter", id: "kimi-k2", thinking: "low" } as const;
    const { commands } = mount({ channel, initial: { model: launched } });
    await settled(() => expect(commands).toEqual([SET_MODEL]));

    delete (globalThis as Record<symbol, unknown>)[Symbol.for("karst.helm.replay.v1")];
    const elsewhere = mount({
      channel: route(BOUND).channel,
      selected: "c2",
      initial: { model: launched },
    });
    await settled(() => expect(elsewhere.replay.recordedModel()).not.toBeNull());
    expect(elsewhere.commands).toEqual([]);
  });

  test("an application's or a program's empty chat is left on its own model", async () => {
    for (const owner of [{ kind: "application" }, { kind: "program", programId: "p" }] as const) {
      delete (globalThis as Record<symbol, unknown>)[Symbol.for("karst.helm.replay.v1")];
      const { replay, commands } = mount({
        selected: "x1",
        sessions: [{ id: "x1", persisted: false, owner } as HelmSessionRowV1],
        channel: route().channel,
        initial: UNSTARTED,
      });
      await settled(() => expect(replay.recordedModel()).not.toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 50));
      flush();
      expect(commands).toEqual([]);
    }
  });

  test("a failed start or set_model retries", async () => {
    const { channel } = route();
    let refusals = 1;
    const { commands } = mount({
      channel,
      initial: UNSTARTED,
      command: (command) =>
        (command as { type: string }).type === "set_model" && refusals-- > 0
          ? ({ ok: false } as unknown as CommandResult)
          : OK,
    });
    await settled(() => expect(commands).toEqual([START, SET_MODEL, START, SET_MODEL]));
  });

  test("a start that failed and ended the chat's Pi starts it again, after the backoff", async () => {
    const { channel } = route();
    let failures = 1;
    let change!: (next: Partial<HelmState>) => void;
    const { commands, ...mounted } = mount({
      channel,
      initial: UNSTARTED,
      command: (command) => {
        if ((command as { type: string }).type !== "start" || failures-- <= 0) return OK;
        // The service reports the start, then, after its answer, the ended Pi on the stream.
        change({ connection: "starting" });
        setTimeout(() => change({ connection: "ended" }), 10);
        return { ok: false } as unknown as CommandResult;
      },
    });
    change = mounted.change;
    await new Promise((resolve) => setTimeout(resolve, 200));
    flush();
    expect(commands).toEqual([START]);
    await settled(() => expect(commands).toEqual([START, START, SET_MODEL]));
  });

  test("a project whose chats were all started opens none", async () => {
    const { channel } = route();
    const { replay, commands, conversationId, created } = mount({
      selected: null,
      sessions: [{ id: "c1", persisted: true } as HelmSessionRowV1],
      channel,
    });
    await settled(() => expect(replay.recordedModel()).toBe("anthropic/claude-opus-5-5"));
    expect(commands).toEqual([]);
    expect(conversationId()).toBeNull();
    expect(created.count).toBe(0);
  });

  test("a tab with none selected opens the chat another tab made, and puts it on the replay", async () => {
    const { channel } = route();
    const { commands, conversationId, created } = mount({
      selected: null,
      sessions: [{ id: "c1", persisted: false } as HelmSessionRowV1],
      channel,
      initial: UNSTARTED,
    });
    await settled(() => expect(conversationId()).toBe("c1"));
    await settled(() => expect(commands).toEqual([START, SET_MODEL]));
    expect(created.count).toBe(0);
  });

  test("a tab with none selected opens the chat the replay plays in", async () => {
    const { channel } = route({ ...VIEW, state: { ...VIEW.state, conversation: "c2" } });
    const { replay, commands, conversationId } = mount({
      selected: null,
      sessions: [
        { id: "c1", persisted: false } as HelmSessionRowV1,
        { id: "c2", persisted: true } as HelmSessionRowV1,
      ],
      channel,
    });
    await settled(() => expect(conversationId()).toBe("c2"));
    expect(replay.phase().kind).toBe("playing");
    expect(commands).toEqual([]);
  });

  test("only the page's first look opens a chat: New chat from a selected one stays", async () => {
    const { channel } = route();
    const { replay, conversationId, select } = mount({
      selected: "c9",
      sessions: [
        { id: "c1", persisted: false } as HelmSessionRowV1,
        { id: "c9", persisted: true } as HelmSessionRowV1,
      ],
      channel,
    });
    await settled(() => expect(replay.recordedModel()).not.toBeNull());
    select(null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    flush();
    expect(conversationId()).toBeNull();
  });

  test("a remembered chat the service refuses after the rows loaded still opens the replay's", async () => {
    const { channel } = route();
    const { replay, conversationId, select } = mount({
      selected: "old",
      loading: true,
      sessions: [{ id: "c1", persisted: false } as HelmSessionRowV1],
      channel,
    });
    await settled(() => expect(replay.recordedModel()).not.toBeNull());
    expect(conversationId()).toBe("old");
    // The refusal arrives: the binding forgets the id.
    select(null);
    await settled(() => expect(conversationId()).toBe("c1"));
  });

  test("a chat is opened once per page: New chat afterwards stays", async () => {
    const { channel } = route();
    const { conversationId, select } = mount({
      selected: null,
      sessions: [{ id: "c1", persisted: false } as HelmSessionRowV1],
      channel,
    });
    await settled(() => expect(conversationId()).toBe("c1"));
    select(null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    flush();
    expect(conversationId()).toBeNull();
  });

  test("a start cut short by opening another chat is no miss and does not retry", async () => {
    const { channel } = route();
    let select!: (id: string) => void;
    const { commands, replay, ...mounted } = mount({
      channel,
      sessions: [{ id: "c1" } as HelmSessionRowV1, { id: "c2" } as HelmSessionRowV1],
      initial: UNSTARTED,
      command: (command) => {
        if ((command as { type: string }).type === "start") select("c2");
        return OK;
      },
    });
    select = mounted.select;
    // c1's start ends with c2 open: c2 (empty too) takes the replay; c1 is not retried.
    await settled(() => expect(commands).toEqual([START, START, SET_MODEL]));
    await new Promise((resolve) => setTimeout(resolve, 700));
    flush();
    expect(commands).toEqual([START, START, SET_MODEL]);
    expect(replay.notice()).toBeNull();
  });
});

describe("opening with no replay", () => {
  /** The route of a project with no replay file (404). */
  const noReplay: ReplayChannel = {
    read: async () => ({ kind: "unavailable" }),
    send: async () => ({ kind: "unavailable" }),
  };
  const row = (id: string, modified: string, owner?: HelmSessionRowV1["owner"]) =>
    ({
      id,
      created: modified,
      modified,
      ...(owner === undefined ? {} : { owner }),
    }) as HelmSessionRowV1;
  const ROWS = [
    row("c1", "2026-12-01T10:00:00Z"),
    row("c2", "2026-12-03T10:00:00Z"),
    row("app", "2026-12-05T10:00:00Z", { kind: "application" }),
  ];

  test("a tab with none selected opens the browser's last chat", async () => {
    const { conversationId, created } = mount({
      selected: null,
      sessions: ROWS,
      channel: noReplay,
      lastChat: "c1",
    });
    await settled(() => expect(conversationId()).toBe("c1"));
    expect(created.count).toBe(0);
  });

  test("a last chat no longer listed gives the newest Helm chat, never an application's", async () => {
    const { conversationId } = mount({
      selected: null,
      sessions: ROWS,
      channel: noReplay,
      lastChat: "deleted",
    });
    await settled(() => expect(conversationId()).toBe("c2"));
  });

  test("a project with no chats stays on an empty new chat", async () => {
    const { conversationId, created } = mount({ selected: null, sessions: [], channel: noReplay });
    await new Promise((resolve) => setTimeout(resolve, 50));
    flush();
    expect(conversationId()).toBeNull();
    expect(created.count).toBe(0);
  });

  test("the tab's own chat stays, and New chat after the first look stays", async () => {
    const { conversationId, select } = mount({ sessions: ROWS, channel: noReplay, lastChat: "c2" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    flush();
    expect(conversationId()).toBe("c1");
    select(null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    flush();
    expect(conversationId()).toBeNull();
  });

  test("a failed read waits for its retry, so the replay's chat wins over the last chat", async () => {
    const { channel } = route({ ...VIEW, state: { ...VIEW.state, conversation: "c2" } });
    let reads = 0;
    const flaky: ReplayChannel = {
      ...channel,
      read: async () => {
        reads += 1;
        return reads === 1 ? { kind: "failed", message: "offline" } : channel.read();
      },
    };
    const { conversationId } = mount({
      selected: null,
      sessions: ROWS,
      channel: flaky,
      lastChat: "c1",
    });
    await settled(() => expect(conversationId()).toBe("c2"));
  });
});

describe("settled", () => {
  test("once the route's first read answers, for a project with no replay", async () => {
    const { channel } = route();
    let answer: (reply: ReplayReply) => void = () => {};
    const waiting: ReplayChannel = {
      ...channel,
      read: () => new Promise<ReplayReply>((resolve) => (answer = resolve)),
    };
    const { replay } = mount({ channel: waiting });
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    expect(replay.settled()).toBe(false);
    answer({ kind: "unavailable" });
    await settled(() => expect(replay.settled()).toBe(true));
  });

  test("a fresh replay settles once its created chat is on the replay model, as it plays", async () => {
    const mounted = mount({
      selected: null,
      sessions: [],
      channel: route().channel,
      initial: UNSTARTED,
    });
    await settled(() => expect(mounted.commands).toEqual([START, SET_MODEL]));
    expect(mounted.conversationId()).toBe("created");
    expect(mounted.replay.settled()).toBe(false);
    mounted.change({ model: { provider: "karst-replay", id: "replay", thinking: "off" } });
    await settled(() => expect(mounted.replay.settled()).toBe(true));
    expect(mounted.replay.phase()).toMatchObject({ kind: "playing" });
  });

  test("a reload during a turn settles once the replay's chat has its first snapshot", async () => {
    const mounted = mount({ selected: null, channel: route(BOUND).channel, loading: true });
    await settled(() => expect(mounted.conversationId()).toBe("c1"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    expect(mounted.replay.settled()).toBe(false);
    mounted.setLoading(false);
    await settled(() => expect(mounted.replay.settled()).toBe(true));
  });

  test("a load in place keeps the page settled; its session is ready once the new chat plays", async () => {
    let load!: (next: object) => void;
    const control = route();
    const mounted = mount({
      channel: control.channel,
      loads: (listener) => {
        load = listener;
        return () => undefined;
      },
    });
    await settled(() => expect(mounted.replay.ready()).toBe(true));
    control.load({ ...VIEW, loadId: "load-2" });
    mounted.change({ model: null, attachment: "none" });
    load({});
    flush();
    expect(mounted.replay.ready()).toBe(false);
    expect(mounted.replay.settled()).toBe(true);
    await settled(() => expect(mounted.conversationId()).toBe("created"));
    mounted.change({ model: { provider: "karst-replay", id: "replay", thinking: "off" } });
    await settled(() => expect(mounted.replay.ready()).toBe(true));
  });
});

describe("playing", () => {
  test("Autoplay, on by default, waits for Play; Play posts the next prompt once and starts it", async () => {
    const { channel } = route();
    const { replay, prompts, change } = mount({ channel });
    await settled(() => expect(replay.canSend()).toBe(true));
    expect(replay.autoplay()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    flush();
    expect(prompts).toEqual([]);
    replay.play();
    replay.play();
    await settled(() => expect(prompts).toEqual(["first prompt"]));
    expect(replay.canSend()).toBe(false);
    change({ connection: "running", messages: [userMessage("m0")] });
    await settled(() => expect(replay.phase()).toMatchObject({ kind: "playing", prompt: null }));
    expect(prompts).toEqual(["first prompt"]);
    change({ connection: "idle" });
    await settled(() => expect(prompts).toEqual(["first prompt", "second prompt"]));
    change({ connection: "running", messages: [userMessage("m0"), userMessage("m2")] });
    change({ connection: "idle" });
    await settled(() => expect(replay.phase()).toEqual({ kind: "ended" }));
  });

  test("a reload keeps Play for its load: Autoplay sends the next prompt; a new load waits for Play", async () => {
    const storage = memoryStorage();
    const first = mount({ channel: route().channel, tabStorage: storage });
    await settled(() => expect(first.replay.canSend()).toBe(true));
    first.replay.play();
    await settled(() => expect(first.prompts).toEqual(["first prompt"]));
    first.change({ connection: "running", messages: [userMessage("m0")] });
    flush();
    const reload = () => {
      for (const dispose of cleanup.splice(0)) dispose();
      delete (globalThis as Record<symbol, unknown>)[Symbol.for("karst.helm.replay.v1")];
    };
    // The page reloads during turn 1; the turn ends, and turn 2 goes without Play.
    reload();
    const after = mount({
      channel: route().channel,
      tabStorage: storage,
      initial: { connection: "idle", messages: [userMessage("m0")] },
    });
    await settled(() => expect(after.prompts).toEqual(["second prompt"]));
    expect(after.replay.started()).toBe(true);

    // The same replay loaded anew: Play again.
    reload();
    const fresh = mount({
      channel: route({ ...VIEW, loadId: "load-2" }).channel,
      tabStorage: storage,
      initial: { connection: "idle", messages: [userMessage("m0")] },
    });
    await settled(() => expect(fresh.replay.canSend()).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    flush();
    expect(fresh.prompts).toEqual([]);
    expect(fresh.replay.started()).toBe(false);
  });

  test("Play resumes a pause and sends; Speed and Pause post to the route", async () => {
    const { channel, sent } = route();
    const { replay, prompts } = mount({ channel });
    await settled(() => expect(replay.speed()).toBe(4));
    replay.setPaused(true);
    replay.setSpeed(1);
    await settled(() => expect(replay.paused()).toBe(true));
    expect(replay.speed()).toBe(1);
    expect(replay.button()).toEqual({ kind: "play", enabled: true });
    replay.setSpeed(4);
    replay.play();
    await settled(() => expect(prompts).toEqual(["first prompt"]));
    await settled(() =>
      expect(sent).toEqual([{ paused: true }, { speed: 1 }, { speed: 4 }, { paused: false }]),
    );
  });
});

describe("Play while History shows an older revision", () => {
  test("takes Send's return: nothing plays, Autoplay stops, and the notice says why until the next Play", async () => {
    const { channel } = route();
    let reason: string | null = SEND_LINES.noReload;
    const asked: (string | null)[] = [];
    const used: (string | null)[] = [];
    const view: ReplayModeOptions["view"] = {
      status: () => null,
      beforeSend: async (send) => {
        asked.push(send.chat);
        return reason;
      },
      returned: () => null,
      returnedDone: (chat) => void used.push(chat),
    };
    const { replay, prompts } = mount({ channel, view });
    await settled(() => expect(replay.canSend()).toBe(true));
    replay.play();
    await settled(() =>
      expect(replay.notice()).toEqual({ text: SEND_LINES.noReload, stopped: false }),
    );
    expect(asked).toEqual(["c1"]);
    expect(used).toEqual(["c1"]);
    expect(prompts).toEqual([]);
    expect(replay.started()).toBe(false);
    reason = null;
    replay.play();
    await settled(() => expect(prompts).toEqual(["first prompt"]));
    expect(replay.notice()).toBeNull();
    expect(replay.started()).toBe(true);
  });

  test("a Play while the return's gate waits joins it: one return, then one prompt", async () => {
    const { channel } = route();
    let decide!: (reason: string | null) => void;
    let asked = 0;
    const view: ReplayModeOptions["view"] = {
      status: () => null,
      beforeSend: () => {
        asked += 1;
        return new Promise((resolve) => (decide = resolve));
      },
      returned: () => null,
      returnedDone: () => {},
    };
    const { replay, prompts } = mount({ channel, view });
    await settled(() => expect(replay.canSend()).toBe(true));
    replay.play();
    replay.play();
    expect(asked).toBe(1);
    decide(null);
    await settled(() => expect(prompts).toEqual(["first prompt"]));
    expect(replay.started()).toBe(true);
    expect(asked).toBe(1);
  });

  test("after the return's reload the replay's notice says the return's line", async () => {
    const { channel } = route();
    const view: ReplayModeOptions["view"] = {
      status: () => ({}) as ReturnType<NonNullable<ReplayModeOptions["view"]>["status"]>,
      beforeSend: async () => null,
      returned: (chat) => (chat === "c1" ? SEND_LINES.returned : null),
      returnedDone: () => {},
    };
    const { replay } = mount({ channel, view });
    await settled(() =>
      expect(replay.notice()).toEqual({ text: SEND_LINES.returned, stopped: false }),
    );
  });
});

describe("continuation and stopped turns", () => {
  const continued = (key: string): HelmMessage => ({
    role: "custom",
    key,
    timestamp: 0,
    customType: "karst-continuation",
    parts: [],
    display: true,
  });
  const replied = (key: string, stopReason: "stop" | "aborted"): HelmMessage => ({
    role: "assistant",
    key,
    timestamp: 0,
    provider: "karst-replay",
    model: "replay",
    stopReason,
    parts: [],
  });

  test("Autoplay waits for the turn's scripted continuation before the next prompt", async () => {
    const { channel } = route({
      ...VIEW,
      turns: [{ kind: "prompt" }, { kind: "continuation" }, { kind: "prompt" }],
    });
    const { replay, prompts, change } = mount({ channel });
    await settled(() => expect(replay.canSend()).toBe(true));
    replay.play();
    await settled(() => expect(prompts).toEqual(["first prompt"]));
    const first = [userMessage("m0"), replied("a0", "stop")];
    change({ connection: "running", messages: first });
    change({ connection: "idle" });
    await new Promise((resolve) => setTimeout(resolve, 400));
    flush();
    expect(prompts).toEqual(["first prompt"]);
    expect(replay.phase()).toMatchObject({ kind: "playing", prompt: null });
    change({ connection: "running", messages: [...first, continued("k0")] });
    change({ connection: "idle", messages: [...first, continued("k0"), replied("a1", "stop")] });
    await settled(() => expect(prompts).toEqual(["first prompt", "second prompt"]));
  });

  test("a replay that stops before a scripted continuation ends the turn instead of waiting", async () => {
    const { channel, stopElsewhere, reads } = route({
      ...BOUND,
      turns: [{ kind: "prompt" }, { kind: "continuation" }, { kind: "prompt" }],
    });
    const { replay, prompts, change } = mount({ channel });
    await settled(() => expect(replay.canSend()).toBe(true));
    replay.send();
    await settled(() => expect(prompts).toEqual(["first prompt"]));
    change({ connection: "running", messages: [userMessage("m0")] });
    change({ connection: "idle", messages: [userMessage("m0"), replied("a0", "stop")] });
    await settled(() => expect(replay.phase()).toMatchObject({ kind: "playing", prompt: null }));
    // The service could not start the continuation: the core stopped; the page reads it.
    stopElsewhere();
    await settled(() => expect(replay.phase()).toEqual({ kind: "ended" }));
    // Then the reads stop: no continuation is due from a stopped replay.
    const after = reads.count;
    await new Promise((resolve) => setTimeout(resolve, 800));
    flush();
    expect(reads.count).toBe(after);
  });

  test("a replay-model chat the replay does not play in reads no view for a continuation", async () => {
    const { channel, reads } = route({
      ...VIEW,
      turns: [{ kind: "prompt" }, { kind: "continuation" }, { kind: "prompt" }],
      state: { ...VIEW.state, conversation: "other" },
    });
    mount({
      channel,
      initial: { messages: [userMessage("m0"), replied("a0", "stop")] },
    });
    await settled(() => expect(reads.count).toBeGreaterThan(0));
    const after = reads.count;
    await new Promise((resolve) => setTimeout(resolve, 800));
    flush();
    expect(reads.count).toBe(after);
  });

  test("a continuation cut off by a reload stops the replay with the interrupted notice", async () => {
    const { channel, sent } = route({
      ...BOUND,
      turns: [{ kind: "prompt" }, { kind: "continuation" }, { kind: "prompt" }],
    });
    const { replay, prompts } = mount({
      channel,
      initial: {
        attachment: "none",
        messages: [
          userMessage("m0"),
          replied("a0", "stop"),
          continued("k0"),
          assistantMessage("a1", "call_t2_m1_c1", "saved"),
        ],
      },
    });
    await settled(() =>
      expect(replay.notice()).toEqual({ text: REPLAY_INTERRUPTED_NOTICE, stopped: true }),
    );
    expect(sent).toContainEqual({ stop: true });
    expect(prompts).toEqual([]);
  });

  test("a failed cancel at a stop hold is sent again while the hold shows", async () => {
    const stopped: ReplayViewV1 = {
      ...BOUND,
      turns: [{ kind: "prompt", stopped: true }, { kind: "prompt" }],
      state: { ...BOUND.state, held: [{ kind: "stop", turn: 1 }] },
    };
    let failures = 1;
    const { channel } = route(stopped);
    const { commandsIn, change } = mount({
      channel,
      command: (command) =>
        (command as { type: string }).type === "cancel" && failures-- > 0
          ? ({ ok: false, failure: { kind: "transport" } } as unknown as CommandResult)
          : OK,
    });
    change({ connection: "running", messages: [userMessage("m0")] });
    await vi.waitFor(() => expect(commandsIn).toHaveLength(2), { timeout: 3_000 });
    expect(commandsIn).toEqual([
      ["c1", { type: "cancel" }],
      ["c1", { type: "cancel" }],
    ]);
  });

  test("a failed cancel is not sent again once the route shows the hold gone", async () => {
    const stopped: ReplayViewV1 = {
      ...BOUND,
      turns: [{ kind: "prompt", stopped: true }, { kind: "prompt" }],
      state: { ...BOUND.state, held: [{ kind: "stop", turn: 1 }] },
    };
    const { channel, load } = route(stopped);
    const { commandsIn, change } = mount({
      channel,
      command: (command) => {
        if ((command as { type: string }).type !== "cancel") return OK;
        // Pi aborted the turn anyway (another tab's Stop): the hold ends.
        load({ ...stopped, state: { ...stopped.state, held: [] } });
        return { ok: false, failure: { kind: "transport" } } as unknown as CommandResult;
      },
    });
    change({ connection: "running", messages: [userMessage("m0")] });
    await vi.waitFor(() => expect(commandsIn).toHaveLength(1), { timeout: 3_000 });
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(commandsIn).toHaveLength(1);
  });

  describe("a failed cancel's read of the hold", () => {
    const stopped: ReplayViewV1 = {
      ...BOUND,
      turns: [{ kind: "prompt", stopped: true }, { kind: "prompt" }],
      state: { ...BOUND.state, held: [{ kind: "stop", turn: 1 }] },
    };
    const failing = (command: unknown) =>
      (command as { type: string }).type === "cancel"
        ? ({ ok: false, failure: { kind: "transport" } } as unknown as CommandResult)
        : OK;
    /** The route's channel whose reads after the first answer from `later`. */
    const answering = (later: () => Promise<ReplayReply>) => {
      const { channel } = route(stopped);
      let first = true;
      const reads = { count: 0 };
      const wrapped: ReplayChannel = {
        ...channel,
        read: () => {
          reads.count += 1;
          if (!first) return later();
          first = false;
          return channel.read();
        },
      };
      return { channel: wrapped, reads };
    };

    test.each([
      ["no replay", { kind: "unavailable" } as const],
      ["another load", { kind: "view", view: { ...stopped, loadId: "load-2" } } as const],
    ])("judges the hold gone when it answers %s: no cancel again", async (_name, reply) => {
      const { channel, reads } = answering(async () => reply);
      const { commandsIn, change } = mount({ channel, command: failing });
      change({ connection: "running", messages: [userMessage("m0")] });
      await vi.waitFor(() => expect(reads.count).toBe(2), { timeout: 3_000 });
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      expect(commandsIn).toHaveLength(1);
      expect(reads.count).toBe(2);
    });

    test("reads again when the read fails, then cancels while the hold shows", async () => {
      let failed = false;
      const { channel } = route(stopped);
      const { channel: wrapped, reads } = answering(async () => {
        if (failed) return channel.read();
        failed = true;
        return { kind: "failed", message: "offline" };
      });
      const { commandsIn, change } = mount({ channel: wrapped, command: failing });
      change({ connection: "running", messages: [userMessage("m0")] });
      await vi.waitFor(() => expect(commandsIn).toHaveLength(2), { timeout: 4_000 });
      // The first read, the failed one, and the one that showed the hold.
      expect(reads.count).toBe(3);
    });

    test("clears the not-answering notice once a read shows the hold gone", async () => {
      let failures = 2;
      const { channel, reads } = answering(async () =>
        failures-- > 0 ? { kind: "failed", message: "offline" } : { kind: "unavailable" },
      );
      const { replay, change } = mount({ channel, command: failing });
      change({ connection: "running", messages: [userMessage("m0")] });
      // A failed cancel and two failed reads: three misses in a row.
      await vi.waitFor(() => expect(replay.notice()?.text).toBe(REPLAY_TROUBLE_NOTICE), {
        timeout: 3_000,
      });
      await vi.waitFor(() => expect(reads.count).toBe(4), { timeout: 4_000 });
      await settled(() => expect(replay.notice()).toBeNull());
    }, 10_000);

    test("still shows the notice while the cancel keeps failing with the hold shown", async () => {
      const { channel } = route(stopped);
      const { replay, commandsIn, change } = mount({ channel, command: failing });
      change({ connection: "running", messages: [userMessage("m0")] });
      await vi.waitFor(() => expect(commandsIn).toHaveLength(3), { timeout: 3_000 });
      await settled(() => expect(replay.notice()?.text).toBe(REPLAY_TROUBLE_NOTICE));
    });

    test("sends nothing once the panel is gone", async () => {
      let answer: (reply: ReplayReply) => void = () => {};
      const { channel, reads } = answering(
        () => new Promise<ReplayReply>((resolve) => (answer = resolve)),
      );
      const { commandsIn, change } = mount({ channel, command: failing });
      change({ connection: "running", messages: [userMessage("m0")] });
      await vi.waitFor(() => expect(reads.count).toBe(2), { timeout: 3_000 });
      for (const dispose of cleanup.splice(0)) dispose();
      answer({ kind: "view", view: stopped });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(commandsIn).toHaveLength(1);
    });
  });

  test("a stopped turn is cancelled once its stop hold shows", async () => {
    const stopped: ReplayViewV1 = {
      ...BOUND,
      turns: [{ kind: "prompt", stopped: true }, { kind: "prompt" }],
    };
    const { channel, load } = route(stopped);
    const { commandsIn, change } = mount({ channel });
    change({ connection: "running", messages: [userMessage("m0")] });
    flush();
    expect(commandsIn).toEqual([]);
    // Pi's request past the turn's end waits as the stop hold; the page reads the view meanwhile.
    load({ ...stopped, state: { ...stopped.state, held: [{ kind: "stop", turn: 1 }] } });
    await settled(() => expect(commandsIn).toEqual([["c1", { type: "cancel" }]]));
    change({ connection: "idle", messages: [userMessage("m0"), replied("a0", "aborted")] });
    await new Promise((resolve) => setTimeout(resolve, 400));
    flush();
    expect(commandsIn).toHaveLength(1);
  });
});

describe("the chosen speed", () => {
  test("is kept in the tab and posted again once after a new start resets the route's", async () => {
    const storage = memoryStorage();
    const first = route();
    const before = mount({ channel: first.channel, tabStorage: storage });
    await settled(() => expect(before.replay.speed()).toBe(4));
    before.replay.setSpeed(1);
    await settled(() => expect(before.replay.speed()).toBe(1));
    expect(storage.values.get("karst.helm.replay-speed.v1")).toContain('"speed":1');
    for (const dispose of cleanup.splice(0)) dispose();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("karst.helm.replay.v1")];
    // The reload: a new route at its default speed, a new page.
    const second = route();
    const after = mount({ channel: second.channel, tabStorage: storage });
    await settled(() => expect(after.replay.speed()).toBe(1));
    expect(second.sent).toEqual([{ speed: 1 }]);
  });

  test("leaves the route's speed when the tab chose none, or chose the one it has", async () => {
    const storage = memoryStorage();
    const { channel, sent } = route();
    const { replay } = mount({ channel, tabStorage: storage });
    await settled(() => expect(replay.speed()).toBe(4));
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    expect(sent).toEqual([]);
    replay.setSpeed(4);
    await settled(() => expect(sent).toEqual([{ speed: 4 }]));
    for (const dispose of cleanup.splice(0)) dispose();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("karst.helm.replay.v1")];
    const again = route();
    mount({ channel: again.channel, tabStorage: storage });
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    expect(again.sent).toEqual([]);
  });

  test("leaves another replay at its own default", async () => {
    const storage = memoryStorage();
    const first = mount({ channel: route().channel, tabStorage: storage });
    await settled(() => expect(first.replay.speed()).toBe(4));
    first.replay.setSpeed(1);
    await settled(() => expect(first.replay.speed()).toBe(1));
    for (const dispose of cleanup.splice(0)) dispose();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("karst.helm.replay.v1")];
    // Another replay loaded in the same tab.
    const other = route({ ...VIEW, prompts: ["another prompt"] });
    const after = mount({ channel: other.channel, tabStorage: storage });
    await settled(() => expect(after.replay.speed()).toBe(4));
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    expect(other.sent).toEqual([]);
  });
});

describe("checking results", () => {
  test("each agreeing result posts checkedThrough in order; a difference posts stop", async () => {
    const { channel, sent } = route(BOUND);
    const { replay, change } = mount({ channel });
    await settled(() => expect(replay.canSend()).toBe(true));
    change({ messages: [userMessage("m0"), assistantMessage("m1", "call_t1_m1_c1", "saved")] });
    await settled(() => expect(sent).toEqual([{ checkedThrough: "t1.s1" }]));
    change({
      messages: [
        userMessage("m0"),
        assistantMessage("m1", "call_t1_m1_c1", "saved"),
        userMessage("m2"),
        assistantMessage("m3", "call_t2_m1_c1", "unchanged"),
      ],
    });
    await settled(() => expect(sent).toEqual([{ checkedThrough: "t1.s1" }, { stop: true }]));
    await settled(() =>
      expect(replay.notice()).toEqual({
        text: "Replay stopped: step t2.s1 (source_edit) differs from the recording.",
        stopped: true,
      }),
    );
    expect(replay.phase()).toEqual({ kind: "ended" });
    expect(replay.notes().get("call_t2_m1_c1|fc_1")).toEqual([
      { kind: "divergence", text: "Differs from the recording: status." },
    ]);
  });

  test("under continue a difference marks the row and the replay checks on", async () => {
    const { channel, sent } = route({ ...BOUND, onDivergence: "continue" });
    const { replay, change } = mount({ channel });
    await settled(() => expect(replay.canSend()).toBe(true));
    change({ messages: [userMessage("m0"), assistantMessage("m1", "call_t1_m1_c1", "drafted")] });
    await settled(() => expect(sent).toEqual([{ checkedThrough: "t1.s1" }]));
    expect(replay.notes().size).toBe(1);
    expect(replay.notice()).toBeNull();
  });

  test("a difference describing only the tab or navigation notes the row and never stops", async () => {
    // t1.s1's save showed on the person's tab; t2.s1's page run ended when the person navigated.
    const noted: ReplayViewV1 = {
      ...BOUND,
      calls: BOUND.calls.map((call) =>
        call.id === "t1.s1"
          ? { ...call, recorded: { status: "saved", codes: [], rendered: { outcome: "shown" } } }
          : { ...call, recorded: { status: "saved", codes: ["ended:document-replaced"] } },
      ),
    };
    const { channel, sent } = route(noted);
    const { replay, change } = mount({ channel });
    await settled(() => expect(replay.canSend()).toBe(true));
    const first = [
      userMessage("m0"),
      assistantMessage("m1", "call_t1_m1_c1", "saved", { rendered: { outcome: "not-shown" } }),
    ];
    change({ messages: first });
    await settled(() => expect(sent).toEqual([{ checkedThrough: "t1.s1" }]));
    change({
      messages: [
        ...first,
        userMessage("m2"),
        assistantMessage("m3", "call_t2_m1_c1", "saved", { ended: "completed" }),
      ],
    });
    await settled(() =>
      expect(sent).toEqual([{ checkedThrough: "t1.s1" }, { checkedThrough: "t2.s1" }]),
    );
    expect(replay.notice()).toBeNull();
    expect(replay.notes().get("call_t1_m1_c1|fc_1")).toEqual([
      { kind: "note", text: "Rendered differently: shown → not-shown." },
    ]);
    expect(replay.notes().get("call_t2_m1_c1|fc_1")).toEqual([
      { kind: "note", text: "Ended differently: document-replaced → completed." },
    ]);
  });

  test("after a new start the open replay chat is checked before the route names it", async () => {
    // A reload or restart keeps the chat; the new route is unbound and has checked nothing.
    const { channel, sent, bind } = route();
    const first = [userMessage("m0"), assistantMessage("m1", "call_t1_m1_c1", "saved")];
    const { replay } = mount({ channel, initial: { messages: first } });
    // The check goes out while the view names no chat: Pi's next request, which binds the route
    // after the chat's last message change, carries this result and is not held for it.
    await settled(() => expect(sent).toEqual([{ checkedThrough: "t1.s1" }]));
    bind("c1");
    expect(await channel.read()).toMatchObject({
      view: { state: { conversation: "c1", checkedThrough: "t1.s1" } },
    });
    expect(replay.phase()).toMatchObject({ kind: "playing", turn: 2 });
  });

  test("only the conversation the route names is checked; another replay chat is ended", async () => {
    const { channel, sent, bind } = route();
    const { replay, change, select } = mount({ channel });
    await settled(() => expect(replay.canSend()).toBe(true));
    // The chat's request binds the route; its next message reads the view again.
    bind("c1");
    change({ messages: [userMessage("m0"), assistantMessage("m1", "call_t1_m1_c1", "saved")] });
    await settled(() => expect(sent).toEqual([{ checkedThrough: "t1.s1" }]));
    // A second chat on the replay's model replaying turn 1: ended, nothing posted.
    select("c2");
    change({ messages: [userMessage("x0"), assistantMessage("x1", "call_t1_m1_c1", "unchanged")] });
    await settled(() => expect(replay.phase()).toEqual({ kind: "ended" }));
    expect(sent).toEqual([{ checkedThrough: "t1.s1" }]);
    expect(replay.notes().size).toBe(0);
  });

  test("a read that went out before a post's answer does not undo it", async () => {
    const { channel } = route();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    const slow: ReplayChannel = {
      read: async () => {
        const reply = await channel.read();
        // The second read (the unbound chat's message re-read) answers after the post.
        if (++reads === 2) await gate;
        return reply;
      },
      send: channel.send,
    };
    const { replay } = mount({ channel: slow, initial: { messages: [userMessage("m0")] } });
    await settled(() => expect(reads).toBe(2));
    replay.setSpeed(1);
    await settled(() => expect(replay.speed()).toBe(1));
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    flush();
    expect(replay.speed()).toBe(1);
  });

  test("a failed post retries from the view's state; three misses in a row show a notice", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { channel, sent } = route(BOUND);
    let failures = 3;
    const tried: ReplayControlCommandV1[] = [];
    const flaky: ReplayChannel = {
      read: channel.read,
      send: async (command) => {
        tried.push(command);
        return failures-- > 0 ? { kind: "failed", message: "down" } : channel.send(command);
      },
    };
    const { replay, change } = mount({ channel: flaky });
    const tick = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      flush();
    };
    await tick(0);
    change({ messages: [userMessage("m0"), assistantMessage("m1", "call_t1_m1_c1", "saved")] });
    await tick(0);
    expect(tried).toHaveLength(1);
    await tick(500);
    expect(tried).toHaveLength(2);
    expect(replay.notice()).toBeNull();
    await tick(1_000);
    expect(tried).toHaveLength(3);
    expect(replay.notice()).toEqual({
      text: "The replay is not answering; retrying.",
      stopped: false,
    });
    // A chat on another model shows no replay notice.
    change({ model: { provider: "openrouter", id: "kimi-k2", thinking: "low" } });
    flush();
    expect(replay.notice()).toBeNull();
    change({ model: { provider: "karst-replay", id: "replay", thinking: "off" } });
    await tick(2_000);
    // Each retry carries the view's load.
    expect(tried).toEqual(
      Array.from({ length: 4 }, () => ({ checkedThrough: "t1.s1", loadId: "load-1" })),
    );
    expect(sent).toEqual([{ checkedThrough: "t1.s1" }]);
    expect(replay.notice()).toBeNull();
  });
});

describe("answering questions", () => {
  const ASKING: ReplayViewV1 = {
    ...BOUND,
    calls: [
      ...BOUND.calls,
      {
        id: "t1.s2",
        callId: "call_t1_m1_c2",
        turn: 1,
        tool: "ask_questions",
        recorded: { status: "answered", codes: [] },
        answer: { answers: [{ question: "Which colour?", selected: ["Blue"], custom: "" }] },
      },
    ],
  };
  const choices = (questionId: string, toolCallId: string): HelmQuestion => ({
    kind: "choices",
    questionId,
    toolCallId,
    sessionId: "c1",
    questions: [{ question: "Which colour?", options: [{ label: "Blue" }] }],
    placement: "chat",
  });
  const RUNNING: Partial<HelmState> = { connection: "running", messages: [userMessage("m0")] };

  test("the replay chat's question gets its recorded answer after the delay at the speed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { channel } = route(ASKING);
    const questions = questionRoute();
    const { change } = mount({ channel, questions: questions.channel, initial: RUNNING });
    await vi.advanceTimersByTimeAsync(0);
    flush();
    change({ openQuestions: [choices("q1", "call_t1_m1_c2|fc_t1_m1_c2")] });
    flush();
    // 1.5 s at the view's 4x.
    await vi.advanceTimersByTimeAsync(370);
    expect(questions.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(questions.calls).toEqual([
      ["submit", "q1", [{ question: "Which colour?", selected: ["Blue"], custom: "" }]],
    ]);
    // The same question again (the other panel, a re-render) is not answered twice.
    change({ openQuestions: [choices("q1", "call_t1_m1_c2|fc_t1_m1_c2")] });
    flush();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(questions.calls).toHaveLength(1);
  });

  test("a question no recorded call answers stops the replay, ends the turn and names the step", async () => {
    const { channel, sent } = route(ASKING);
    const { replay, change, commands, commandsIn } = mount({ channel, initial: RUNNING });
    await settled(() => expect(replay.phase().kind).toBe("playing"));
    // t1.s1 is a source_edit with no answer.
    change({ openQuestions: [choices("q1", "call_t1_m1_c1|fc_t1_m1_c1")] });
    await settled(() => expect(sent).toEqual([{ stop: true }]));
    // The turn of the conversation the replay plays in ends, not the selected one's.
    expect(commandsIn).toEqual([["c1", { type: "cancel" }]]);
    expect(commands).toEqual([]);
    await settled(() =>
      expect(replay.notice()).toEqual({
        text: "Replay stopped: step t1.s1 (source_edit) has no recorded answer.",
        stopped: true,
      }),
    );
  });

  test("a row hold is confirmed in the conversation the replay plays in; its form is read-only", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const HOLDING: ReplayViewV1 = {
      ...BOUND,
      calls: [
        ...BOUND.calls,
        {
          id: "t1.s2",
          callId: "call_t1_m1_c2",
          turn: 1,
          tool: "data_remove",
          recorded: { status: "completed", codes: [] },
          answer: { confirm: true },
        },
      ],
    };
    const hold = {
      kind: "row-hold",
      questionId: "q1",
      toolCallId: "call_t1_m1_c2|fc_t1_m1_c2",
      sessionId: "c1",
      placement: "chat",
      hold: { operationId: "op-1" },
    } as unknown as HelmQuestion;
    const { channel } = route(HOLDING);
    const { replay, change, commands, commandsIn } = mount({
      channel,
      initial: RUNNING,
      command: () => ({ ok: true, response: { id: "r", data: { status: "saved" } } }) as never,
    });
    await vi.advanceTimersByTimeAsync(0);
    flush();
    change({ openQuestions: [hold] });
    flush();
    expect(replay.answersQuestion(hold)).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(commandsIn).toEqual([["c1", { type: "confirm_operation", operationId: "op-1" }]]);
    expect(commands).toEqual([]);
  });

  test("a preview question's failed post to the route retries", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const SAVING: ReplayViewV1 = {
      ...BOUND,
      calls: [
        ...BOUND.calls,
        {
          id: "t1.s2",
          callId: "call_t1_m1_c2",
          turn: 1,
          tool: "source_edit",
          answer: { preview: { choices: { "enum/t/f/a": { action: "map-value", to: "b" } } } },
        },
      ],
    };
    const { channel } = route(SAVING);
    let failures = 1;
    const tried: ReplayControlCommandV1[] = [];
    const flaky: ReplayChannel = {
      read: channel.read,
      send: async (command) => {
        tried.push(command);
        return command.asked !== undefined && failures-- > 0
          ? { kind: "failed", message: "down" }
          : channel.send(command);
      },
    };
    const question = {
      kind: "preview",
      questionId: "e:1",
      toolCallId: "call_t1_m1_c2|fc_t1_m1_c2",
      sessionId: "c1",
      placement: "chat",
      shape: { misfits: [{ id: "enum/t/f/a" }], prefilledChoices: {} },
    } as unknown as HelmQuestion;
    const { change } = mount({
      channel: flaky,
      initial: RUNNING,
      command: () => ({ ok: true, response: { id: "r", data: { status: "taken" } } }) as never,
    });
    await vi.advanceTimersByTimeAsync(0);
    flush();
    change({ openQuestions: [question] });
    flush();
    await vi.advanceTimersByTimeAsync(0);
    const asked = { asked: { call: "t1.s2", question: "e:1" }, loadId: "load-1" };
    expect(tried.filter((command) => command.asked !== undefined)).toEqual([asked]);
    await vi.advanceTimersByTimeAsync(600);
    expect(tried.filter((command) => command.asked !== undefined)).toEqual([asked, asked]);
    expect(tried).toContainEqual({
      answered: { call: "t1.s2", question: "e:1", choices: ["enum/t/f/a"] },
      loadId: "load-1",
    });
  });
});

describe("sending", () => {
  test("a first Send on a chat whose Pi has not started sends only the prompt", async () => {
    // A separate `start` first would carry a context token the start made stale.
    const { channel } = route();
    const { replay, commands, prompts } = mount({ channel, initial: { attachment: "none" } });
    await settled(() => expect(replay.canSend()).toBe(true));
    replay.send();
    await settled(() => expect(prompts).toEqual(["first prompt"]));
    expect(commands).toEqual([]);
  });
});

describe("a turn a reload cut short (D27)", () => {
  const listed = (sequence: number, revision: string) => ({
    sequence,
    annotation: {
      accepted: { acceptedRevisionId: revision, acceptedRecordId: `record-${revision}` },
    },
  });
  const selector = { acceptedRevisionId: "rev-40", acceptedRecordId: "record-rev-40" };
  /** History listing rev-45 (newest) and rev-40, the prompt's record; `restore` answers a restore. */
  function history(restore: "accepted" | "refused") {
    const requests: { kind: string }[] = [];
    const channel: Pick<HistoryChannel, "send"> = {
      send: async (request) => {
        requests.push(request);
        if (request.kind === "read_history")
          return {
            kind: "served",
            value: {
              kind: "revisions",
              page: {
                observationVersion: 1,
                entries: [listed(45, "rev-45"), listed(40, "rev-40")],
                nextCursor: null,
              },
            },
          } as unknown as HistoryCommandResult;
        return (restore === "refused"
          ? { kind: "refused", diagnostics: [] }
          : {
              kind: "served",
              value: { kind: "restore", outcome: "accepted", target: selector, accepted: selector },
            }) as unknown as HistoryCommandResult;
      },
    };
    return { channel, requests };
  }
  // After a reload: prompt 1 and a call's result, Pi gone; the record before prompt 1 names rev-40.
  const cut: Partial<HelmState> = {
    attachment: "none",
    model: null,
    messages: [userMessage("m0"), assistantMessage("m1", "call_t1_m1_c1", "saved")],
    tree: {
      leafId: "a1",
      entries: [
        { id: "r0", parentId: null, type: "custom", timestamp: "t", acceptedRevisionId: "rev-40" },
        {
          id: "u1",
          parentId: "r0",
          type: "message",
          timestamp: "t",
          role: "user",
          messageTimestamp: 0,
        },
        {
          id: "a1",
          parentId: "u1",
          type: "message",
          timestamp: "t",
          role: "assistant",
          messageTimestamp: 1,
        },
      ],
    } as HelmState["tree"],
  };

  test("rewinds to before the prompt with its project restore, unchecks the turn and offers it again", async () => {
    const { channel, sent } = route();
    const project = history("accepted");
    const { replay, commands, change } = mount({ channel, initial: cut, history: project.channel });
    await settled(() => expect(commands).toEqual([{ type: "navigate_tree", entryId: "u1" }]));
    expect(project.requests.map((request) => request.kind)).toEqual([
      "read_history",
      "restore_revision",
    ]);
    // No prompt is offered while the turn is repaired, and no uncheck goes out before the rewound
    // chat arrives: a check of the old turn's results could land after it.
    expect(replay.canSend()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    flush();
    expect(sent.some((command) => command.uncheck !== undefined)).toBe(false);
    // The rewind lands: the chat is back before prompt 1, which is offered again.
    change({
      messages: [],
      attachment: "browser",
      model: { provider: "karst-replay", id: "replay", thinking: "off" },
    });
    await settled(() => expect(sent.at(-1)).toEqual({ uncheck: "t1.s1" }));
    await settled(() => expect(replay.canSend()).toBe(true));
    expect(replay.phase()).toMatchObject({ kind: "playing", prompt: "first prompt", turn: 1 });
    expect(replay.notice()).toBeNull();
  });

  test("a refused restore stops the replay with its notice and rewinds nothing", async () => {
    const { channel, sent } = route();
    const { replay, commands } = mount({
      channel,
      initial: cut,
      history: history("refused").channel,
    });
    await settled(() =>
      expect(replay.notice()).toEqual({
        text: "The replay was interrupted. Load it again to restart.",
        stopped: true,
      }),
    );
    expect(sent).toContainEqual({ stop: true });
    expect(commands).toEqual([]);
    expect(replay.phase()).toEqual({ kind: "ended" });
  });

  test("a finished turn reloaded is not played again: its run's end record follows it", async () => {
    const { channel, sent } = route();
    const project = history("accepted");
    const reply = { ...assistantMessage("m2", "call_t1_m1_c1", "saved"), stopReason: "stop" };
    const { replay, commands } = mount({
      channel,
      initial: {
        ...cut,
        messages: [
          userMessage("m0"),
          assistantMessage("m1", "call_t1_m1_c1", "saved"),
          { ...reply, parts: [] } as HelmMessage,
          {
            role: "custom",
            key: "e1",
            timestamp: 0,
            parts: [],
            customType: "karst-turn-end",
            display: false,
          },
        ],
      },
      history: project.channel,
    });
    await settled(() => expect(replay.canSend()).toBe(true));
    expect(replay.phase()).toMatchObject({ prompt: "second prompt", turn: 2 });
    expect(commands).toEqual([]);
    expect(project.requests).toEqual([]);
    expect(sent.some((command) => command.stop === true)).toBe(false);
  });

  test("a rewound chat that never arrives fails the repair after REWIND_SEEN_MS", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { channel, sent } = route();
    const { replay, commands } = mount({
      channel,
      initial: cut,
      history: history("accepted").channel,
    });
    await settled(() => expect(commands).toEqual([{ type: "navigate_tree", entryId: "u1" }]));
    // The rewind was answered, but its snapshot never comes: the chat still holds prompt 1.
    vi.advanceTimersByTime(REWIND_SEEN_MS);
    await settled(() =>
      expect(replay.notice()).toEqual({
        text: "The replay was interrupted. Load it again to restart.",
        stopped: true,
      }),
    );
    expect(sent).toContainEqual({ stop: true });
    expect(sent.some((command) => command.uncheck !== undefined)).toBe(false);
  });

  test("a stop during the repair ends it without the interrupted notice", async () => {
    const { channel, sent, stopElsewhere } = route();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const project = history("accepted");
    const held: Pick<HistoryChannel, "send"> = {
      send: async (request) => {
        if (request.kind === "restore_revision") await gate;
        return project.channel.send(request);
      },
    };
    const { replay, commands } = mount({ channel, initial: cut, history: held });
    await settled(() =>
      expect(project.requests.map((request) => request.kind)).toEqual(["read_history"]),
    );
    // While the restore runs, the replay is stopped elsewhere; a post's reply shows it.
    stopElsewhere();
    replay.setPaused(true);
    await settled(() => expect(replay.paused()).toBe(true));
    release();
    await new Promise((resolve) => setTimeout(resolve, 30));
    flush();
    expect(commands).toEqual([]);
    expect(replay.notice()).toBeNull();
    // The check before the repair began, then Pause: no `stop` and no `uncheck` from the repair.
    expect(sent).toEqual([{ checkedThrough: "t1.s1" }, { paused: true }]);
    expect(replay.phase()).toEqual({ kind: "ended" });
  });

  test("a cut-off turn whose result already differs is stopped by D4, not played again", async () => {
    // The reload came after the differing result reached the chat, before the stop went out.
    const { channel, sent } = route();
    const project = history("accepted");
    const { replay, commands } = mount({
      channel,
      initial: {
        ...cut,
        messages: [userMessage("m0"), assistantMessage("m1", "call_t1_m1_c1", "unchanged")],
      },
      history: project.channel,
    });
    await settled(() =>
      expect(replay.notice()).toEqual({
        text: "Replay stopped: step t1.s1 (source_edit) differs from the recording.",
        stopped: true,
      }),
    );
    expect(sent).toEqual([{ stop: true }]);
    expect(commands).toEqual([]);
    expect(project.requests).toEqual([]);
  });
});

describe("the log's view of the replay chat", () => {
  const stopLine: HelmMessage = {
    role: "assistant",
    key: "m2",
    timestamp: 0,
    provider: "karst-replay",
    model: "replay",
    stopReason: "stop",
    parts: [
      {
        kind: "text",
        key: "m2:0",
        text: "Replay: the run stopped before this request.",
        final: true,
      },
    ],
  };

  test("hides the stop line in the named chat only while a stop's notice shows", async () => {
    const { channel } = route(BOUND);
    const { replay, change, state } = mount({ channel });
    await settled(() => expect(replay.canSend()).toBe(true));
    change({ messages: [userMessage("m0"), stopLine] });
    flush();
    // No stop yet: the log shows the chat as it is.
    expect(replay.shown("c1", state())).toBe(state());
    change({
      messages: [userMessage("m0"), assistantMessage("m1", "call_t1_m1_c1", "unchanged"), stopLine],
    });
    await settled(() => expect(replay.notice()?.stopped).toBe(true));
    const shown = replay.shown("c1", state());
    expect(shown.messages.map((message) => message.key)).toEqual(["m0", "m1"]);
    // The same object for the same state; another chat is shown as it is.
    expect(replay.shown("c1", state())).toBe(shown);
    expect(replay.shown("c2", state())).toBe(state());
  });
});

describe("the next prompt after a turn", () => {
  test("is offered once the settled turn's final text painted (PAINT_SETTLE_MS)", async () => {
    const { channel } = route(BOUND);
    const { replay, change } = mount({ channel });
    await settled(() => expect(replay.canSend()).toBe(true));
    replay.send();
    change({ connection: "running", messages: [userMessage("m0")] });
    await settled(() => expect(replay.phase()).toMatchObject({ prompt: null }));
    const settledAt = Date.now();
    change({ connection: "idle" });
    flush();
    expect(replay.canSend()).toBe(false);
    await settled(() => expect(replay.canSend()).toBe(true));
    expect(Date.now() - settledAt).toBeGreaterThanOrEqual(PAINT_SETTLE_MS - 20);
    expect(replay.phase()).toMatchObject({ prompt: "second prompt", turn: 2 });
  });
});

describe("a load in place (karstbox)", () => {
  /** The page's `replay-status` `loaded` reports, which every listener hears as one object. */
  function loads() {
    const listeners = new Set<(load: object) => void>();
    return {
      subscribe: (listener: (load: object) => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      emit: () => {
        const report = { action: "replay-status", outcome: "loaded", replay: "todo" };
        for (const listener of listeners) listener(report);
      },
    };
  }
  /** The next replay's view: another load, unbound, nothing checked. */
  const NEXT: ReplayViewV1 = { ...VIEW, loadId: "load-2" };
  const differing = [userMessage("m0"), assistantMessage("m1", "call_t1_m1_c1", "unchanged")];
  const agreeing = [userMessage("m0"), assistantMessage("m1", "call_t1_m1_c1", "saved")];

  test("a load before the page saw any replay opens the created chat, not a listed one", async () => {
    // No replay is served at first; the rows are the ones read before the load.
    let served: ReplayViewV1 | null = null;
    const channel: ReplayChannel = {
      read: async () =>
        served === null ? { kind: "unavailable" } : { kind: "view", view: served },
      send: async () => ({ kind: "closed" }),
    };
    const page = loads();
    const { conversationId, created } = mount({
      selected: null,
      sessions: [{ id: "stale", persisted: false } as HelmSessionRowV1],
      channel,
      loads: page.subscribe,
      createAfterMs: 30,
    });
    // With no replay yet the first look opens the newest Helm chat (`fallbackOpening`).
    await settled(() => expect(conversationId()).toBe("stale"));
    served = NEXT;
    page.emit();
    await settled(() => expect(conversationId()).toBe("created"));
    expect(created.count).toBe(1);
  });

  test("starts afresh on a new chat: the last replay's stop does not carry over, and posts carry the new load", async () => {
    const { channel, sent, closed, bind, load } = route(BOUND);
    const page = loads();
    const storage = memoryStorage();
    const { replay, change, conversationId, created } = mount({
      channel,
      loads: page.subscribe,
      tabStorage: storage,
    });
    await settled(() => expect(replay.canSend()).toBe(true));
    replay.setSpeed(1);
    change({ messages: differing });
    await settled(() => expect(sent).toEqual([{ speed: 1 }, { stop: true }]));
    await settled(() => expect(replay.notice()).toMatchObject({ stopped: true }));
    // The service deleted every conversation and serves the next replay.
    load(NEXT);
    page.emit();
    change({ messages: [] });
    await settled(() => expect(conversationId()).toBe("created"));
    expect(created.count).toBe(1);
    // Nothing of the last replay shows: no stop notice, turn 1, its chosen speed forgotten.
    expect(replay.notice()).toBeNull();
    expect(storage.values.has("karst.helm.replay-speed.v1")).toBe(false);
    await settled(() => expect(replay.phase()).toMatchObject({ kind: "playing", turn: 1 }));
    bind("created");
    change({ messages: agreeing });
    // Posted under load-2: the route took it (a load-1 post would be `closed`).
    await settled(() =>
      expect(sent).toEqual([{ speed: 1 }, { stop: true }, { checkedThrough: "t1.s1" }]),
    );
    expect(closed).toEqual([]);
  });

  test("both panels hear one load: the page's memory is forgotten and one chat created", async () => {
    const { channel } = route(BOUND);
    const page = loads();
    const first = mount({ channel, loads: page.subscribe });
    const second = mount({ channel, loads: page.subscribe });
    page.emit();
    await settled(() => expect(first.conversationId()).toBe("created"));
    expect(first.created.count + second.created.count).toBe(1);
  });

  test("a stale command after a load is dropped: the view is read again, no miss and no stop", async () => {
    vi.useFakeTimers();
    const { channel, sent, closed, reads, load } = route(BOUND);
    const { replay, change } = mount({ channel });
    await vi.advanceTimersByTimeAsync(0);
    flush();
    expect(replay.canSend()).toBe(true);
    // The service loaded another replay before this Helm heard it.
    load(NEXT);
    const before = reads.count;
    change({ messages: agreeing });
    flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toEqual([{ checkedThrough: "t1.s1", loadId: "load-1" }]);
    expect(reads.count).toBe(before + 1);
    // Not retried, not counted, no stop; the next replay's view is not taken.
    await vi.advanceTimersByTimeAsync(20_000);
    flush();
    expect(closed).toHaveLength(1);
    expect(sent).toEqual([]);
    expect(replay.notice()).toBeNull();
  });
});

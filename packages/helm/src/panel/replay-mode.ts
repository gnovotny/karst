// Replay mode (D3, D4, D8, D10, D26), the same code in both hosts: the panel reads the replay control
// route's view (`replay-channel.ts`; 404 is a project with no replay file) and, while the open
// conversation is on `karst-replay/replay` with prompts left or a turn running, its composer
// (`replay-composer.tsx`) replaces the pointer to Connect and the composer. The decisions are pure
// (`replay-model.ts`); this runs them:
//
// - One conversation per start: the route plays the replay in the first conversation whose Pi
//   posts to it (`state.conversation`). Until the view names one, each message the open chat gains
//   reads the view again; a replay-model chat the view does not name is ended.
// - Opening, with a replay and no conversation selected (`replayOpening`): a project with none in
//   the catalogue (a fresh replay project: karstbox after a replay load, native
//   `pnpm spawn --replay`) gets a chat; a page whose first look lists the replay's chat (a second
//   tab) selects it. With no replay (the route answers none), the first look selects the browser's
//   last chat or the newest Helm chat (`fallbackOpening`, `selection.ts`).
//   While the replay plays nowhere, an open Helm chat with nothing in it starts its Pi and sets
//   `karst-replay/replay` (`set_model`, which writes no launch preference); a failure retries.
// - Send posts the next recorded prompt as a `prompt`; the service sends the scenario's continuation
//   turns after it. Play sends it too, resumes a pause and starts Autoplay (on by default): once
//   started, Autoplay sends the next prompt once the turn and its scripted continuations settled and
//   `autoplayWaitMs(speed)` passed with no new turn. Speed and Pause post to the route. With
//   Autoplay off the replay pauses at each dialog its turn opens (`replay-answers.ts`, hold): Play,
//   or the form's own Submit of its recorded answer (`recorded`), answers it and goes on.
// - A turn the person stopped: the view's `stop` hold names it and Helm cancels the turn.
// - Every finished result is checked as it lands: `checkedThrough`, or `stop` at the first
//   difference under `onDivergence: "stop"` (the core holds the next request until then). A failed
//   post retries with backoff from the view's state; after `REPLAY_TROUBLE_AFTER` misses in a row
//   (posts, reads, the chat's start, or a held turn's cancel and its check reads) a notice shows.
// - Each question the replay's calls open is answered from its recorded answer
//   (`replay-answers.ts`); one that cannot be stops the replay with its notice, posts `stop` and
//   ends the running turn, whose call would otherwise wait for the person.
// - A turn a reload or restart cut short (prompt N with Pi gone and its answer unfinished,
//   `cutOffTurn`) is played again (D27, `replay-repair.ts`): Rewind with project restore to before
//   prompt N, then, once the rewound chat arrives, `uncheck` its calls and offer prompt N. A failed
//   step stops the replay with its notice; a turn whose results already differ under `stop` is
//   stopped by D4 instead, and a stop during the repair ends it.
// - Ended with a provider signed in, the conversation's draft holds the launch model, so the next
//   Send switches the chat to it (`held-model.ts`).
//
// - Every command carries the `loadId` of the view it came from; the route answers one for another
//   load `closed` (409), and Helm reads the view again and drops the command: no miss, no stop.
//   A session takes only views of its first view's load.
// - karstbox's load in place (`replay-status` `loaded`, `loads`): the service deleted every
//   conversation and serves the new replay. Replay mode starts afresh: the session (view, checks,
//   stop, notices, composer turn) is disposed and made again, page memory and the tab's chosen
//   speed are forgotten, and a new conversation is created and selected, with no reload.
//
// Page memory (the embedded and standalone panels can both mount): the create runs once per page,
// only the page's first look selects a chat, each turn's prompt is sent once per page, each
// question is answered once per page, and each cut-off turn is repaired once per page; a load in
// place forgets it, and its created chat counts as the page's look.
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  onCleanup,
  runWithOwner,
  untrack,
  type Accessor,
} from "solid-js";

import { chatComposerStore } from "@karst/chat/composer-store";
import { launchStore } from "@karst/chat/launch-store";
import { decodeQuestionValue, type QuestionChannel } from "@karst/chat/program-question";
import type { HelmQuestion, HelmSessionRowV1 } from "@karst/chat/protocol";
import {
  KARST_REPLAY_MODEL_ID,
  KARST_REPLAY_PROVIDER_ID,
  replayCallFor,
  type ReplayControlCommandV1,
  type ReplayNotePart,
  type ReplayViewV1,
} from "@karst/chat/replay";
import type { SettingsChannel } from "@karst/chat/settings-channel";
import { createTabStorage, type TabStorage } from "@karst/chat/tab-storage";
import type { HelmState } from "@karst/chat/state";
import { rewindRevision, userMessageEntries } from "./conversation-versions";
import { historyPageChannel, type HistoryChannel } from "./history-channel";
import { readRevisionsTo, restoreRequest, runRestore } from "./history-restore";
import { revisionPages } from "./history-undo";
import { returnFirst, type HistoryView } from "./history-view";
import { createReplayAnswerer } from "./replay-answers";
import { repairCutOffTurn } from "./replay-repair";
import { replayPageChannel, type ReplayChannel, type ReplayReply } from "./replay-channel";
import {
  autoplaySends,
  autoplayWaitMs,
  continuationsLeft,
  heldStop,
  PAINT_SETTLE_MS,
  promptTurnIndex,
  STOP_POLL_MS,
  stopDue,
  REPLAY_SPEEDS,
  REWIND_SEEN_MS,
  conversationModel,
  cutOffTurn,
  handoffModel,
  isReplayModel,
  promptsSent,
  REPLAY_INTERRUPTED_NOTICE,
  REPLAY_TROUBLE_AFTER,
  REPLAY_TROUBLE_NOTICE,
  replayAnswersQuestion,
  replayCommand,
  replayHome,
  replayOpening,
  replayPhase,
  replayPlayButton,
  replayResults,
  sameReplayResults,
  replayRetryMs,
  replayRowNote,
  replaySettled,
  replayStopNotice,
  replayTakes,
  withoutReplayStopLine,
  type ReplayCommand,
  type ReplayPosted,
  type ReplayResults,
} from "./replay-model";
import { fallbackOpening } from "./selection";
import { HELM_STORAGE_KEYS, readBrowserStored } from "./storage";
import type { HelmBinding } from "./use-helm";

export interface ReplayModeOptions {
  readonly binding: HelmBinding;
  readonly rows: {
    readonly loaded: Accessor<boolean>;
    readonly loading: Accessor<boolean>;
    readonly sessions: Accessor<readonly HelmSessionRowV1[]>;
  };
  readonly loginRequired: Accessor<boolean>;
  readonly settings?: SettingsChannel | undefined;
  /** The control route; the page's by default. */
  readonly channel?: ReplayChannel;
  /** The question route the recorded answers go through (the panel's `questions.channel`). */
  readonly questions: QuestionChannel;
  /** The history route a cut-off turn's project restore goes through; the page's by default. */
  readonly history?: Pick<HistoryChannel, "send">;
  /**
   * History's view (`history-view.ts`): Play and Autoplay's sends pass Send's return to the latest
   * first (`returnFirst`). Without it they go at once.
   */
  readonly view?: Pick<HistoryView, "status" | "beforeSend" | "returned" | "returnedDone"> | null;
  /** Where the speed chosen in this tab is kept across reloads; the tab's `sessionStorage` by default. */
  readonly tabStorage?: TabStorage;
  /** The conversation last selected in this browser; `localStorage`'s by default. */
  readonly lastChat?: () => string | null;
  /**
   * karstbox: hears each replay the page loaded in place (`replay-status` `loaded`; each listener
   * gets the same report object); each starts replay mode afresh. Returns the unsubscribe.
   */
  readonly loads?: (listener: (load: object) => void) => () => void;
}

/**
 * The speed chosen in this tab, as `{replay, speed}` (`replayIdentity`): the route's restarts with
 * each start (a reload, in karstbox); another replay keeps its own default.
 */
const SPEED_KEY = "karst.helm.replay-speed.v1";
/**
 * The `loadId` of the replay whose Play was pressed in this tab: a reload of the page keeps
 * Autoplay going for the same load, and a new load (another `loadId`) waits for Play again.
 */
const STARTED_KEY = "karst.helm.replay-started.v1";

const isSelect = (opening: ReturnType<typeof replayOpening>): opening is { select: string } =>
  opening !== null && opening !== "create";

/** The tail of a cut-off key whose turn is a scripted continuation (`cutOffTurn`). */
const CONTINUATION_CUT = ":continuation";

/** A replay's identity in this tab: its prompts and calls, hashed (FNV-1a). */
export function replayIdentity(view: Pick<ReplayViewV1, "prompts" | "calls">): string {
  const text = JSON.stringify([view.prompts, view.calls.map((call) => call.callId)]);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

/** The speed this tab chose for `identity`'s replay, or null. */
function chosenSpeed(stored: string | null, identity: string): number | null {
  try {
    const value = JSON.parse(stored ?? "null") as { replay?: unknown; speed?: unknown } | null;
    return value?.replay === identity && (REPLAY_SPEEDS as readonly unknown[]).includes(value.speed)
      ? (value.speed as number)
      : null;
  } catch {
    return null;
  }
}

const PAGE_REPLAY = Symbol.for("karst.helm.replay.v1");
interface ReplayPageMemory {
  /** This page creates, or created, the replay's chat. */
  opening: boolean;
  /** The replay's chat this page is creating; null once the create answered. It never rejects. */
  creating: Promise<void> | null;
  /** This page saw the replay with its rows: only that first look selects a chat. */
  looked: boolean;
  /** `<conversation id>:<turn index>` of each prompt sent from this page. */
  readonly sent: Set<string>;
  /** Conversations this page put on the replay's model (or is putting). */
  readonly probed: Set<string>;
  /** The question ids this page answered (or is answering). */
  readonly answered: Set<string>;
  /** `<conversation id>:<turn>` of each cut-off turn this page repaired (or is repairing). */
  readonly repaired: Set<string>;
  /** `<conversation id>:<turn>` of each stopped turn this page cancelled at its stop hold. */
  readonly cancelled: Set<string>;
  /** The tab's chosen speed was compared with the route's first view on this page. */
  speedRestored: boolean;
  /** The last load in place this page started afresh for (`ReplayModeOptions.loads`). */
  load: object | null;
}
function pageMemory(): ReplayPageMemory {
  const holder = globalThis as { [PAGE_REPLAY]?: ReplayPageMemory };
  return (holder[PAGE_REPLAY] ??= {
    opening: false,
    creating: null,
    looked: false,
    sent: new Set(),
    probed: new Set(),
    answered: new Set(),
    repaired: new Set(),
    cancelled: new Set(),
    speedRestored: false,
    load: null,
  });
}

/**
 * Replay mode over the panel's binding. Its state lives in a session, one per replay: a load in
 * place (`loads`) disposes it and starts the next on a new conversation.
 */
export function createReplayMode(options: ReplayModeOptions) {
  const owner = getOwner();
  const memory = pageMemory();
  const tab = options.tabStorage ?? createTabStorage([SPEED_KEY, STARTED_KEY]);
  // The first session settled (`replaySettled`): until then the hosts do not know whether the
  // composer's place is the replay's. A load in place keeps it: the dock stays.
  const [settled, setSettled] = createSignal(false, { ownedWrite: true });
  const start = () =>
    createRoot((dispose) => ({
      dispose,
      mode: createReplaySession(options, memory, tab, () => setSettled(true)),
    }));
  const [session, setSession] = createSignal(start(), { ownedWrite: true });
  if (options.loads !== undefined)
    onCleanup(
      options.loads((load) => {
        untrack(session).dispose();
        // Both panels hear one load; the first forgets the page's memory and creates the chat.
        const first = memory.load !== load;
        if (first) {
          memory.load = load;
          memory.sent.clear();
          memory.probed.clear();
          memory.answered.clear();
          memory.repaired.clear();
          memory.cancelled.clear();
          memory.speedRestored = false;
          memory.opening = true;
          // The chat created below is this page's: no listed one is selected over it.
          memory.looked = true;
          tab.write(SPEED_KEY, null);
          tab.write(STARTED_KEY, null);
        }
        // The open chat was the last replay's; nothing of it is checked against the next one.
        options.binding.select(null);
        setSession(runWithOwner(owner, start)!);
        if (first) createReplayChat(options.binding, memory);
      }),
    );
  const mode = (): ReplaySession => session().mode;
  return {
    phase: (): ReturnType<ReplaySession["phase"]> => mode().phase(),
    /**
     * The page's first opening of the replay settled (`replaySettled`): the dock and the composer's
     * place wait for it, so the replay list does not show before the replay's chat. It stays true.
     */
    settled,
    /** This session's opening settled: false from a load in place until its chat is open. */
    ready: (): boolean => mode().ready(),
    recordedModel: (): string | null => mode().recordedModel(),
    name: (): string | null => mode().name(),
    autoplay: (): boolean => mode().autoplay(),
    setAutoplay: (next: boolean): void => void mode().setAutoplay(next),
    paused: (): boolean => mode().paused(),
    setPaused: (next: boolean): void => mode().setPaused(next),
    speed: (): number => mode().speed(),
    setSpeed: (next: number): void => mode().setSpeed(next),
    send: (): void => mode().send(),
    play: (): void => void mode().play(),
    started: (): boolean => mode().started(),
    button: (): ReturnType<ReplaySession["button"]> => mode().button(),
    answersQuestion: (question: HelmQuestion): boolean => mode().answersQuestion(question),
    recorded: (question: HelmQuestion): ReplayHeldAnswer | null => mode().recorded(question),
    /** The question ids held for Play (Autoplay off), in the order they opened. */
    held: (): readonly string[] => mode().held(),
    canSend: (): boolean => mode().canSend(),
    notice: (): ReplayModeNotice | null => mode().notice(),
    shown: (conversationId: string | null, state: HelmState): HelmState =>
      mode().shown(conversationId, state),
    notes: (): ReadonlyMap<string, readonly ReplayNotePart[]> => mode().notes(),
  };
}
export type ReplayMode = ReturnType<typeof createReplayMode>;

/** A held question's recorded answers and the Submit that plays on (`recorded`). */
export interface ReplayHeldAnswer {
  readonly answers: readonly {
    readonly question: string;
    readonly selected: readonly string[];
    readonly custom: string;
  }[];
  /** Plays on as Play does: null once it went, else why it did not (`afterReturn`). */
  readonly submit: () => Promise<string | null>;
}

/** Creates the replay's chat, once per page: the looks wait for it (`ReplayPageMemory.creating`). */
function createReplayChat(binding: HelmBinding, memory: ReplayPageMemory): void {
  memory.opening = true;
  const creating: Promise<void> = binding
    .create()
    .then(
      (created) => {
        if (!created.ok) memory.opening = false;
      },
      () => {
        memory.opening = false;
      },
    )
    .then(() => {
      if (memory.creating === creating) memory.creating = null;
    });
  memory.creating = creating;
}

function createReplaySession(
  options: ReplayModeOptions,
  memory: ReplayPageMemory,
  tab: TabStorage,
  onSettled: () => void,
) {
  const { binding, rows } = options;
  const channel = options.channel ?? replayPageChannel();
  const [view, setView] = createSignal<ReplayViewV1 | null>(null, { ownedWrite: true });
  // The route answered that the project has no replay: the page's first look takes no replay's chat.
  const [none, setNone] = createSignal(false, { ownedWrite: true });
  // The route's first read answered: a view, none or a failure.
  const [answered, setAnswered] = createSignal(false, { ownedWrite: true });
  // The first look ran and the chat it selects or creates is selected, or the create failed.
  const [opened, setOpened] = createSignal(false, { ownedWrite: true });
  const [autoplay, setAutoplay] = createSignal(true, { ownedWrite: true });
  // Play was pressed in this session: Autoplay sends only after it.
  const [started, setStartedSignal] = createSignal(false, { ownedWrite: true });
  const setStarted = (next: boolean): void => {
    setStartedSignal(next);
    const loadId = untrack(view)?.loadId;
    if (!next) tab.write(STARTED_KEY, null);
    else if (loadId !== undefined) tab.write(STARTED_KEY, loadId);
  };
  // From Send until the prompt's user message lands, a turn runs or the send fails.
  const [sending, setSending] = createSignal<number | null>(null, { ownedWrite: true });
  let disposed = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => {
    disposed = true;
    for (const timer of timers) clearTimeout(timer);
  });

  // Misses in a row per kind of call; each retries after `replayRetryMs`, and the notice shows
  // once any kind reaches `REPLAY_TROUBLE_AFTER`.
  const misses = { read: 0, check: 0, open: 0, answer: 0, cancel: 0 };
  type Miss = keyof typeof misses;
  const [trouble, setTrouble] = createSignal(false, { ownedWrite: true });
  // Bumped by a retry: the checks and the open read it, so they run again.
  const [retries, setRetries] = createSignal(0, { ownedWrite: true });
  const counted = (kind: Miss, missed: boolean): void => {
    misses[kind] = missed ? misses[kind] + 1 : 0;
    setTrouble(Object.values(misses).some((count) => count >= REPLAY_TROUBLE_AFTER));
  };
  const retry = (kind: Miss, run: () => void): void => {
    counted(kind, true);
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!disposed) run();
    }, replayRetryMs(misses[kind]));
    timers.add(timer);
  };
  const bump = () => setRetries((count) => count + 1);

  // Each read and post is numbered as it goes out; a view older than the last one taken (a read
  // that went out before a post's answer came back) is dropped.
  let issued = 0;
  let taken = 0;
  // The load this session plays: its first view's. A view of a later load is the next session's.
  let loadId: string | null = null;
  // A command was answered `closed`: the route serves another load or none.
  let closed = false;
  const take = (reply: ReplayReply, number: number): boolean => {
    if (disposed || reply.kind !== "view") return false;
    if (number < taken) return true;
    if (loadId !== null && reply.view.loadId !== loadId) return true;
    loadId = reply.view.loadId;
    taken = number;
    setView(reply.view);
    return true;
  };
  const read = (): void => {
    if (disposed) return;
    const number = ++issued;
    void channel.read().then((reply) => {
      if (!disposed) setAnswered(true);
      if (!disposed && reply.kind === "unavailable") setNone(true);
      if (take(reply, number)) counted("read", false);
      else if (reply.kind === "failed") retry("read", read);
    });
  };
  read();
  // Commands go one at a time, so the route sees them in Helm's order.
  let posting: Promise<void> = Promise.resolve();
  const post = (command: ReplayCommand): Promise<ReplayReply> => {
    const reply = posting.then((): Promise<ReplayReply> | ReplayReply => {
      if (disposed || loadId === null) return { kind: "closed" };
      const number = ++issued;
      return channel.send({ ...command, loadId } as ReplayControlCommandV1).then((answer) => {
        if (answer.kind === "closed") {
          closed = true;
          read();
        } else take(answer, number);
        return answer;
      });
    });
    posting = reply.then(() => undefined);
    return reply;
  };

  // Play pressed for this load before the page reloaded: Autoplay goes on.
  createEffect(view, (current) => {
    if (current !== null && !untrack(started) && tab.read(STARTED_KEY) === current.loadId)
      setStartedSignal(true);
  });

  // A new start resets the route's speed: the speed this tab chose is posted again, once per page.
  createEffect(view, (current) => {
    if (current === null || memory.speedRestored) return;
    memory.speedRestored = true;
    const chosen = chosenSpeed(tab.read(SPEED_KEY), replayIdentity(current));
    if (chosen !== null && chosen !== current.state.speed) void post({ speed: chosen });
  });

  // Field by field: a computation below re-runs for a field it read, not for every streamed delta.
  const state = (): HelmState => binding.stateFields;
  const model = createMemo(() => conversationModel(state().model, state().messages), {
    equals: (a, b) => a === b || (a?.provider === b?.provider && a?.id === b?.id),
  });
  const onReplay = createMemo(() => view() !== null && isReplayModel(model()));
  const sent = createMemo(() => promptsSent(state().messages));
  const running = createMemo(() => state().connection === "running");
  createEffect(
    () => sending() !== null && (running() || sent() > sending()!),
    (landed) => {
      if (landed) setSending(null);
    },
  );
  // The cut-off turn (D27) while it is found or played again: the composer offers no prompt.
  const cutOff = createMemo(() => {
    const current = view();
    const id = binding.conversationId();
    const now = state();
    if (
      current === null ||
      id === null ||
      !onReplay() ||
      replayHome(current, id) === "elsewhere" ||
      binding.viewFields.loading
    )
      return null;
    const found = cutOffTurn({
      view: current,
      messages: now.messages,
      idle: now.connection === "idle" && now.attachment === "none" && sending() === null,
      sentHere: (index) => memory.sent.has(`${id}:${String(index)}`),
    });
    if (found === null) return null;
    const key = `${id}:${String(found.turn)}`;
    return found.continuation ? `${key}${CONTINUATION_CUT}` : key;
  });
  const [repairing, setRepairing] = createSignal(false, { ownedWrite: true });
  // A turn that just settled still paints its final text (`PAINT_SETTLE_MS`): the next prompt waits.
  const [painting, setPainting] = createSignal(false, { ownedWrite: true });
  createEffect(running, (live, was) => {
    if (live || was !== true) return;
    setPainting(true);
    const timer = setTimeout(() => setPainting(false), PAINT_SETTLE_MS);
    return () => {
      clearTimeout(timer);
      setPainting(false);
    };
  });
  // The sent prompt's scripted continuations the service has still to send: the turn runs on.
  // None from a stopped replay, nor in a chat the replay does not play in.
  const continuing = createMemo(() => {
    const current = view();
    return (
      current !== null &&
      onReplay() &&
      !current.state.stopped &&
      replayHome(current, binding.conversationId()) !== "elsewhere" &&
      continuationsLeft(current, state().messages) > 0
    );
  });
  // Between a settle and its scripted continuation's start the replay may stop (the turn did not
  // end as recorded, or the service could not start the continuation), which only the view shows:
  // it is read now and every `STOP_POLL_MS` until the continuation starts.
  createEffect(
    () => continuing() && !running(),
    (between) => {
      if (!between) return;
      read();
      const timer = setInterval(read, STOP_POLL_MS);
      return () => clearInterval(timer);
    },
  );
  const phase = createMemo(() =>
    replayPhase({
      view: view(),
      model: model(),
      conversationId: binding.conversationId(),
      sent: sent(),
      running: running() || painting() || repairing() || cutOff() !== null || continuing(),
      sending: sending() !== null,
    }),
  );
  // The conversation the replay plays in is checked, and an open replay chat while the view names
  // none: after a new start (a reload, a restart) the route is unbound with nothing checked, and
  // Pi's next request, which binds it, carries this chat's results. A post binds nothing.
  // None while a cut-off turn is played again: the rewound turn's results are checked anew.
  // Read on every streamed delta; equal results notify nothing, so the check below runs only when
  // a result landed.
  const results = createMemo(
    (previous?: ReplayResults | null) => {
      const current = view();
      return current === null ||
        repairing() ||
        !onReplay() ||
        replayHome(current, binding.conversationId()) === "elsewhere"
        ? null
        : replayResults(current, state().messages, previous);
    },
    { equals: sameReplayResults },
  );
  // A cut-off turn whose results already differ under `stop` is not played again: D4 stops it.
  const divergedHere = createMemo(() => {
    const current = view();
    return current?.onDivergence === "stop" && (results()?.differing.length ?? 0) > 0;
  });
  // Until the view names the replay's conversation, each message the open replay chat gains reads
  // it again: its first request (before its first answer) binds the replay.
  const unbound = createMemo(() => {
    const current = view();
    return current !== null && onReplay() && replayHome(current, null) === "open"
      ? state().messages.length
      : 0;
  });
  createEffect(unbound, (count) => {
    if (count > 0) read();
  });

  // Each result is checked as it lands; the reply's view carries what the route acknowledged. A
  // failed post goes back to what the view acknowledged and runs the check again later.
  let posted: ReplayPosted = { through: null, stopped: false };
  createEffect(
    () => {
      retries();
      return results();
    },
    (found) => {
      const current = untrack(view);
      if (found === null || current === null) return;
      const command = replayCommand(current, found, posted);
      if (command === null) return;
      posted =
        command.stop === true
          ? { ...posted, stopped: true }
          : { ...posted, through: command.checkedThrough ?? posted.through };
      void post(command).then((reply) => {
        if (reply.kind === "view") return counted("check", false);
        const acknowledged = untrack(view)?.state;
        posted = {
          through: acknowledged?.checkedThrough ?? null,
          stopped: acknowledged?.stopped ?? false,
        };
        // Another load's route: the command is dropped, not retried.
        if (reply.kind !== "closed") retry("check", bump);
      });
    },
  );

  // A page with no chat selected opens the replay's (`replayOpening`): a project with no
  // conversation gets one, and the page's first look selects a chat another tab made; the rule
  // below puts it on the replay. With no replay it selects the browser's last chat, else the
  // newest Helm chat (`fallbackOpening`). The look waits for the route's answer (a failed read
  // waits for its retry, so a replay's chat wins), the rows and a selected chat's first snapshot,
  // so a remembered chat the service refuses (the binding then selects none) still gets it. Later,
  // no selection is the person's "New chat", which stays.
  const lastChat =
    options.lastChat ?? ((): string | null => readBrowserStored(HELM_STORAGE_KEYS.lastChat));
  const known = createMemo(() => (view() !== null || none()) && rows.loaded() && !rows.loading());
  const looks = createMemo(
    () => known() && (binding.conversationId() === null || !binding.viewFields.loading),
  );
  const opens = createMemo(
    () => {
      const current = view();
      if (!known() || binding.conversationId() !== null) return null;
      return current === null
        ? fallbackOpening(untrack(lastChat), rows.sessions())
        : replayOpening(current, rows.sessions());
    },
    { equals: (a, b) => a === b || (isSelect(a) && isSelect(b) && a.select === b.select) },
  );
  createEffect(
    () => ({ looks: looks(), open: opens() }),
    ({ looks: look, open }) => {
      if (!look) return;
      const first = !memory.looked;
      memory.looked = true;
      if (open === "create" && !memory.opening) createReplayChat(binding, memory);
      else if (open !== null && open !== "create" && first) binding.select(open.select);
      // A create's answer selects its chat (another panel's create too): the look ends after it.
      const creating = memory.creating;
      if (creating === null) setOpened(true);
      else
        void creating.then(() => {
          if (!disposed) setOpened(true);
        });
    },
  );

  // While the replay plays nowhere, an open Helm chat with nothing in it (just created, or reloaded
  // before its model was set) starts its Pi and takes the replay's model, once per page. A failed
  // start leaves its Pi `ended`, which a start begins again. An application's or a program's chat
  // keeps its model (`replayTakes`): the rows say whose it is, so the chat waits for its row.
  const probe = createMemo(() => {
    const id = binding.conversationId();
    const current = view();
    const connection = state().connection;
    return current !== null &&
      replayHome(current, null) === "open" &&
      id !== null &&
      replayTakes(rows.sessions(), id) &&
      !binding.viewFields.loading &&
      state().messages.length === 0 &&
      (connection === "idle" || connection === "ended") &&
      !isReplayModel(state().model)
      ? id
      : null;
  });
  createEffect(
    () => {
      retries();
      return probe();
    },
    (id) => {
      if (id === null || memory.probed.has(id)) return;
      memory.probed.add(id);
      const command = (next: Parameters<HelmBinding["command"]>[0]) =>
        binding.conversationId() === id ? binding.command(next) : Promise.resolve(null);
      void (async () => {
        const started =
          untrack(state).attachment === "browser" ||
          (await command({ type: "start" }))?.ok === true;
        const set =
          started &&
          (
            await command({
              type: "set_model",
              provider: KARST_REPLAY_PROVIDER_ID,
              modelId: KARST_REPLAY_MODEL_ID,
            })
          )?.ok === true;
        if (disposed) return;
        if (set) return counted("open", false);
        // Another chat was opened meanwhile: not a miss; coming back probes again.
        if (binding.conversationId() !== id) return void memory.probed.delete(id);
        // Probed again after the backoff, not when the failed start's `ended` arrives.
        retry("open", () => {
          memory.probed.delete(id);
          bump();
        });
      })();
    },
  );

  // The rewind's snapshot arrives on its own stream, after `navigate_tree`'s answer: the uncheck
  // waits until the chat no longer holds the turn's prompt, so no check of the old turn's results
  // lands after it (up to `REWIND_SEEN_MS`).
  let rewound: { readonly turn: number; readonly done: (seen: boolean) => void } | null = null;
  createEffect(sent, (count) => {
    if (rewound === null || count >= rewound.turn) return;
    const waiting = rewound;
    rewound = null;
    waiting.done(true);
  });
  const rewindSeen = (turn: number): Promise<boolean> =>
    untrack(sent) < turn
      ? Promise.resolve(true)
      : new Promise((resolve) => {
          const timer = setTimeout(() => {
            timers.delete(timer);
            if (rewound?.turn === turn) rewound = null;
            resolve(false);
          }, REWIND_SEEN_MS);
          timers.add(timer);
          rewound = {
            turn,
            done: (seen) => {
              clearTimeout(timer);
              timers.delete(timer);
              resolve(seen);
            },
          };
        });
  // Plays the cut-off turn again, once per page; a failure stops the replay with its notice.
  const [interrupted, setInterrupted] = createSignal(false, { ownedWrite: true });
  const stoppedNow = (): boolean => untrack(view)?.state.stopped === true;
  createEffect(cutOff, (key) => {
    if (key === null || memory.repaired.has(key) || untrack(divergedHere)) return;
    memory.repaired.add(key);
    // A continuation turn cut off, or one its gone Pi never sent: Helm cannot send it again.
    if (key.endsWith(CONTINUATION_CUT)) {
      setInterrupted(true);
      void post({ stop: true });
      return;
    }
    const id = key.slice(0, key.lastIndexOf(":"));
    const turn = Number(key.slice(key.lastIndexOf(":") + 1));
    const now = untrack(state);
    const prompt = [...now.messages].reverse().find((message) => message.role === "user");
    const entryId =
      prompt === undefined ? undefined : userMessageEntries(now.tree).get(prompt.timestamp);
    const shown = untrack(view);
    const scenarioTurn = shown === null ? 0 : promptTurnIndex(shown, turn) + 1;
    const first = shown?.calls.find((call) => call.turn === scenarioTurn)?.id;
    const owned = options.history === undefined ? historyPageChannel() : null;
    const history = options.history ?? owned!;
    setRepairing(true);
    void repairCutOffTurn(entryId === undefined ? null : rewindRevision(now.tree, entryId), {
      revisions: (revision) => readRevisionsTo(revisionPages(history.send), revision),
      restore: (offer) =>
        runRestore(restoreRequest({ kind: "revision", selector: offer.target }, offer.latest), {
          send: (request) => history.send(request),
          // A restore that asks the person (misfit rows) is not played through: it fails.
          ask: async () => null,
        }),
      rewind: () =>
        binding.conversationId() === id
          ? binding.command({ type: "navigate_tree", entryId: entryId! })
          : binding.commandIn(id, { type: "navigate_tree", entryId: entryId! }),
      uncheck: async () => {
        if (!(await rewindSeen(turn)) || stoppedNow()) return false;
        if (first === undefined) return true;
        const reply = await post({ uncheck: first });
        if (reply.kind !== "view") return false;
        // The turn's results are compared and posted anew.
        posted = { through: reply.view.state.checkedThrough, stopped: posted.stopped };
        return true;
      },
      stopped: stoppedNow,
    }).then((repaired) => {
      owned?.close();
      if (disposed) return;
      setRepairing(false);
      // A stop meanwhile (a check posted before the repair began, an unanswerable question, the
      // person's Stop) is explained by its own notice, or needs none; a closed load needs none.
      if (repaired || stoppedNow() || closed) return;
      setInterrupted(true);
      void post({ stop: true });
    });
  });

  const send = (): void => {
    const current = untrack(phase);
    const id = binding.conversationId();
    if (current.kind !== "playing" || current.prompt === null || untrack(sending) !== null) return;
    if (id === null) return;
    const turn = untrack(sent);
    const key = `${id}:${String(turn)}`;
    if (memory.sent.has(key)) return;
    memory.sent.add(key);
    setSending(turn);
    const prompt = current.prompt;
    void (async () => {
      // A chat whose Pi has not started (after a reload) starts it with the prompt, as the
      // composer's Send does: a separate `start` first would leave the prompt's context token stale.
      const result = await binding.submit({ kind: "prompt", message: prompt });
      if (result.ok) return;
      memory.sent.delete(key);
      if (!disposed) setSending(null);
    })();
  };

  // Play and Autoplay's sends pass Send's return first (`returnFirst`): while an older revision
  // shows nothing plays, Autoplay stops, and the page returns to the latest; the reason, or after
  // the reload the return's line, shows in the notice until the next Play. A Play while a gate
  // runs waits on it. Resolves null once `go` ran, else the reason.
  const history = options.view ?? null;
  const [unsent, setUnsent] = createSignal<string | null>(null, { ownedWrite: true });
  let gate: { readonly waiting: (() => void)[]; readonly decided: Promise<string | null> } | null =
    null;
  const afterReturn = (go: () => void): Promise<string | null> => {
    if (history === null) {
      go();
      return Promise.resolve(null);
    }
    if (gate !== null) {
      gate.waiting.push(go);
      return gate.decided;
    }
    setUnsent(null);
    const waiting = [go];
    const decided = returnFirst(history, binding.conversationId()).then((reason) => {
      gate = null;
      if (disposed) return reason;
      if (reason === null) for (const next of waiting) next();
      else {
        setUnsent(reason);
        setStarted(false);
      }
      return reason;
    });
    gate = { waiting, decided };
    return decided;
  };
  if (history !== null) {
    const shownChat = createMemo(() =>
      history.status() === null ? undefined : binding.conversationId(),
    );
    createEffect(shownChat, (chat) => {
      const line = chat === undefined ? null : history.returned(chat);
      if (line !== null) setUnsent(line);
    });
  }

  const paused = (): boolean => view()?.state.paused ?? false;
  const speed = (): number => view()?.state.speed ?? 2;

  // The recorded answers; a question none answers stops the replay here. Their commands go to the
  // conversation the replay plays in, whichever chat is open by then.
  const [answerStop, setAnswerStop] = createSignal<string | null>(null, { ownedWrite: true });
  const bound = (): string | null => untrack(view)?.state.conversation ?? null;
  // The dialogs held for Play with Autoplay off; a hold pauses the replay.
  const [held, setHeld] = createSignal<readonly string[]>([], { ownedWrite: true });
  const answerer = createReplayAnswerer({
    channel: options.questions,
    command: (command) => {
      const id = bound();
      return id === null
        ? Promise.resolve({
            ok: false,
            failure: {
              kind: "transport",
              requestId: null,
              command: command.type,
              message: "the replay plays in no conversation",
            },
          })
        : binding.commandIn(id, command);
    },
    // A preview question's `asked` or `answered`: the save waits on it, so a failed post retries.
    control: function control(command) {
      void post(command).then((reply) => {
        if (reply.kind === "view") counted("answer", false);
        else if (reply.kind === "failed") retry("answer", () => control(command));
      });
    },
    stop: (notice) => {
      setAnswerStop(notice);
      void post({ stop: true });
      // The call waits for the person: only ending the turn ends it.
      const id = bound();
      void (id === null ? binding.interrupt() : binding.commandIn(id, { type: "cancel" }));
    },
    decode: decodeQuestionValue,
    mountId: () => crypto.randomUUID(),
    handled: memory.answered,
    held: (ids) => {
      setHeld(ids);
      if (ids.length > 0 && !untrack(paused)) void post({ paused: true });
    },
  });
  onCleanup(() => answerer.dispose());
  createEffect(
    () => {
      const current = view();
      return {
        view: current,
        questions: state().openQuestions,
        active:
          current !== null &&
          phase().kind === "playing" &&
          replayHome(current, binding.conversationId()) === "here",
        paused: paused(),
        speed: speed(),
        hold: !autoplay(),
      };
    },
    (input) => answerer.update(input),
  );

  // A turn the person stopped (R3): its request past the turn's end waits as the view's `stop`
  // hold, and Helm cancels the turn as the Stop button does, once per page, so Pi aborts it and
  // records the aborted message. The hold comes with Pi's request, so the view is read until it shows.
  const pollStop = createMemo(() => {
    const current = view();
    return (
      current !== null &&
      onReplay() &&
      replayHome(current, binding.conversationId()) === "here" &&
      stopDue(current, state().messages, running())
    );
  });
  createEffect(pollStop, (due) => {
    if (!due) return;
    const timer = setInterval(read, STOP_POLL_MS);
    return () => clearInterval(timer);
  });
  createEffect(
    () => {
      const current = view();
      return current === null ? null : heldStop(current);
    },
    (turn) => {
      const id = bound();
      if (turn === null || id === null) return;
      const key = `${id}:${String(turn)}`;
      if (memory.cancelled.has(key)) return;
      // Held while the cancel is on its way; a failed one retries while the hold still shows.
      memory.cancelled.add(key);
      // The view is read again first: the stop poll ended once the hold showed. Only a view of this
      // session's load can show the hold; a failed read reads again.
      const check = (): void => {
        const number = ++issued;
        void channel.read().then((reply) => {
          if (disposed) return;
          if (reply.kind === "failed") return retry("cancel", check);
          take(reply, number);
          // The reply itself: a signal write shows only after the next flush.
          if (
            reply.kind === "view" &&
            reply.view.loadId === loadId &&
            heldStop(reply.view) === turn
          )
            cancel();
          else {
            // No cancel is due: the misses end with the retries. A cancel that keeps failing while
            // the hold shows keeps counting, and backing off.
            counted("cancel", false);
            memory.cancelled.delete(key);
          }
        });
      };
      const cancel = (): void => {
        void binding.commandIn(id, { type: "cancel" }).then((result) => {
          if (disposed) return;
          if (result.ok) counted("cancel", false);
          else retry("cancel", check);
        });
      };
      cancel();
    },
  );

  const autoplayNow = createMemo(() =>
    autoplaySends({
      autoplay: autoplay(),
      started: started(),
      paused: paused(),
      phase: phase(),
      sending: sending() !== null,
    }),
  );
  createEffect(autoplayNow, (go) => {
    if (!go) return;
    const timer = setTimeout(
      () => {
        if (untrack(autoplayNow))
          void afterReturn(() => {
            if (untrack(autoplayNow)) send();
          });
      },
      autoplayWaitMs(untrack(speed)),
    );
    return () => clearTimeout(timer);
  });

  // The visitor's model for the next Send, once the replay ended and a provider is signed in (D8).
  const handoff = createMemo(() =>
    phase().kind === "ended" && !options.loginRequired() ? binding.conversationId() : null,
  );
  createEffect(handoff, (id) => {
    if (id === null) return;
    void launchStore(options.settings)
      .read()
      .then(
        (launch) => {
          const held = handoffModel(launch);
          const store = chatComposerStore();
          if (held === null || binding.conversationId() !== id || store.get(id).model !== undefined)
            return;
          if (!isReplayModel(untrack(model))) return;
          store.update(id, (draft) => ({ ...draft, model: held }));
        },
        () => undefined,
      );
  });

  const differing = createMemo(() => results()?.differing ?? []);
  /**
   * The stop's notice, naming the step no recorded answer answered or the first differing one,
   * else the misses'; null without any.
   */
  const notice = createMemo((): ReplayModeNotice | null => {
    const unanswered = answerStop();
    if (unanswered !== null) return { text: unanswered, stopped: true };
    if (interrupted()) return { text: REPLAY_INTERRUPTED_NOTICE, stopped: true };
    const first = differing()[0];
    if (view()?.state.stopped === true && first !== undefined)
      return { text: replayStopNotice(first), stopped: true };
    // Only in the replay's composer place: elsewhere Helm's composer says the return's line.
    const line = unsent();
    if (line !== null && phase().kind === "playing") return { text: line, stopped: false };
    const current = view();
    return current !== null && trouble() && (onReplay() || replayHome(current, null) === "open")
      ? { text: REPLAY_TROUBLE_NOTICE, stopped: false }
      : null;
  });
  // The opening settled (`replaySettled`); it stays so. Once it is, no state change reads it again.
  const [ready, setReady] = createSignal(false, { ownedWrite: true });
  createEffect(
    () =>
      ready() ||
      replaySettled({
        answered: answered(),
        view: view(),
        trouble: trouble(),
        opened: opened(),
        conversationId: binding.conversationId(),
        loading: binding.viewFields.loading,
        rows: rows.sessions(),
        messages: state().messages.length,
        model: model(),
      }),
    (now) => {
      if (!now || disposed) return;
      setReady(true);
      onSettled();
    },
  );
  // One filtered state per state object: the log reads `shown` often.
  const stopLineless = new WeakMap<HelmState, HelmState>();
  const session = {
    phase,
    ready,
    /** The recorded model's name for the model pill (`source.model`). */
    recordedModel: () => view()?.model ?? null,
    /** The replay's name (`ReplayViewV1.name`), for the dock's line before the first turn. */
    name: () => view()?.name ?? null,
    autoplay,
    setAutoplay,
    paused,
    setPaused: (next: boolean) => void post({ paused: next }),
    speed,
    setSpeed: (next: number) => {
      const current = untrack(view);
      if (current !== null)
        tab.write(SPEED_KEY, JSON.stringify({ replay: replayIdentity(current), speed: next }));
      void post({ speed: next });
    },
    send,
    /** Play was pressed in this session: until then the composer's Play pulses. */
    started,
    /** The composer's Play or Pause (`replayPlayButton`). */
    button: createMemo(() =>
      replayPlayButton({
        autoplay: autoplay(),
        started: started(),
        paused: paused(),
        phase: phase(),
        sending: sending() !== null,
      }),
    ),
    held,
    /**
     * Play: starts Autoplay, resumes a pause, answers the held questions and sends the next prompt
     * when one is due, after Send's return (`afterReturn`): null once it played, else why not.
     */
    play: (): Promise<string | null> =>
      afterReturn(() => {
        setStarted(true);
        answerer.release();
        if (untrack(paused)) void post({ paused: false });
        send();
      }),
    /**
     * A held `choices` question's recorded answers, for its form to show fixed, and its Submit,
     * which plays on as Play does; null for any other question.
     */
    recorded: (question: HelmQuestion): ReplayHeldAnswer | null => {
      if (question.kind !== "choices" || !held().includes(question.questionId)) return null;
      const current = view();
      const answer =
        current === null ? undefined : replayCallFor(current, question.toolCallId)?.answer;
      return answer !== undefined && answer !== null && "answers" in answer
        ? { answers: answer.answers, submit: () => session.play() }
        : null;
    },
    /** The replay answers `question` from its recording: its form shows read-only. */
    answersQuestion: (question: HelmQuestion): boolean =>
      replayAnswersQuestion(view(), phase(), question),
    /** Send applies: a prompt is next and none is on its way. */
    canSend: () => {
      const current = phase();
      return current.kind === "playing" && current.prompt !== null && sending() === null;
    },
    notice,
    /**
     * `state` as `conversationId`'s log shows it: the bound chat hides the stop line that ended the
     * replay while the stop's notice says it (`withoutReplayStopLine`).
     */
    shown: (conversationId: string | null, state: HelmState): HelmState => {
      if (
        conversationId === null ||
        conversationId !== view()?.state.conversation ||
        notice()?.stopped !== true
      )
        return state;
      let without = stopLineless.get(state);
      if (without === undefined) {
        without = withoutReplayStopLine(state);
        stopLineless.set(state, without);
      }
      return without;
    },
    /** Each differing or noted row's note (`replayRowNote`), by tool call id. */
    notes: createMemo(
      () =>
        new Map(
          [...differing(), ...(results()?.noted ?? [])].map(
            (result) => [result.toolCallId, replayRowNote(result)] as const,
          ),
        ),
    ),
  };
  return session;
}
type ReplaySession = ReturnType<typeof createReplaySession>;
/** The notice above the composer's place: a stop's, or the misses' (`stopped` false). */
export interface ReplayModeNotice {
  readonly text: string;
  readonly stopped: boolean;
}

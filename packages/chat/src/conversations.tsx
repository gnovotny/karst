// Application conversations: the
// browser implementation behind `karst/chat`'s `conversations` and a mount handle's
// `conversation`, which the chat parts (`chat.tsx`) render. The `karst/chat` module installs it
// on the page global when it loads in a browser, with or without a Helm
// root, so it runs in the application's Solid instance and shares the page's conversation channel
// with the panel: one stream, one reference-counted subscription per conversation id.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { pageObservationDiagnosticV1 } from "@karst/atlas";
import { Dialog, DialogContent, DialogTitle } from "@karst/catalog";
import {
  createMemo,
  createSignal,
  createStore,
  For,
  getOwner,
  markRaw,
  onCleanup,
  reconcile,
  Show,
  untrack,
  type Accessor,
  type StoreSetter,
} from "solid-js";

import {
  HELM_COMMAND_MAX_BYTES,
  ownConversationCreateRequestV1,
  ownConversationSendDataV1,
  type HelmProgramQuestion,
  type HelmSessionRowV1,
} from "./protocol";
import {
  createQuestionChannel,
  createQuestionMount,
  type QuestionChannel,
} from "./program-question";
import { PROGRAM_WORKSPACE_CHANGED_EVENT } from "./program-changed-event";
import { initialHelmState, type HelmState } from "./state";
import type {
  Conversation,
  ConversationState,
  ConversationSummary,
  ConversationsImplementationV1,
  OpenConversationOptions,
  ProgramConversationSource,
  RunQuestionMount,
} from "@karst/client-runtime/conversations";
import {
  CONVERSATIONS_IMPLEMENTATION,
  conversationsUnavailable,
} from "@karst/client-runtime/conversations";
import type { ProgramsRefusal, RunQuestion } from "@karst/client-runtime/programs/provider";
import {
  helmPageChannel,
  readHelmClientId,
  type HelmCommandFailure,
  type ConversationAppOpenRequest,
  type ConversationsChannel,
  type ConversationView,
} from "./binding";
import {
  applicationPlacesQuestion,
  claimApplicationQuestions,
  claimQuestionForms,
  keepOpen,
  QuestionDialogs,
  type HelmQuestions,
  type QuestionClaim,
} from "./questions";
import {
  ClassifierQuestionForm,
  ClassifierQuestionText,
  openClassifierQuestion,
  type OpenClassifierRecord,
} from "./classifier-question-form";
import { createSnapshotSignal } from "./snapshot-signal";
import { afterHydration } from "./transcript-gate";
import { chatHandoff } from "./chat-handoff";
import { chatComposerStore, type ChatDraftKey } from "./composer-store";
import { refusalOf, requestFault } from "./refusal";
import {
  APPLICATION_PLACED,
  classifierAnswerer,
  internals,
  type ConversationSendRequest,
  type ConversationSendResult,
  type ConversationWhileRunning,
  type Segment,
} from "./conversation-internals";
import { pageRunStatus, type RunStatusRead } from "./run-status";

// ---------------------------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------------------------

/** `ConversationState.classifierQuestion`: the open classifier question without its form definition. */
function classifierQuestionOf(state: HelmState): ConversationState["classifierQuestion"] {
  const record = openClassifierQuestion(state.messages, state.classifierWaiting);
  return record === undefined
    ? undefined
    : {
        turnId: record.turnId,
        question: record.pending.question,
        kind: record.pending.form.kind,
        ...(record.runId === undefined ? {} : { runId: record.runId }),
      };
}

/**
 * The channel's states are frozen and share structure: the reducer reuses unchanged parts, and every
 * conversation starts from `initialHelmState`. A store wraps a nested object once for all stores that
 * hold it, so a `reconcile` into one store (a program mount's waiting `queue.host`) would show in an
 * opened conversation holding the same `queue`. Raw, each store serves the object as a value and
 * replaces it whole. The walk stops at adopted objects, so a record costs only the objects it made.
 */
const adopted = new WeakSet<object>();
function adoptRaw<T>(value: T): T {
  if (value !== null && typeof value === "object" && !adopted.has(value)) {
    adopted.add(value);
    markRaw(value);
    for (const child of Object.values(value)) adoptRaw(child);
  }
  return value;
}
adoptRaw(initialHelmState);

/**
 * The public view of one reducer state. Unchanged rows keep their identity, so reconcile is cheap.
 * `waiting` are a mount's sends held in the browser until its program's conversation exists; they
 * show after the host queue.
 */
function project(
  conversationId: string | undefined,
  name: string | undefined,
  state: HelmState,
  waiting: readonly string[] = [],
): ConversationState {
  const classifierQuestion = classifierQuestionOf(state);
  return {
    id: conversationId,
    ...(name === undefined ? {} : { name }),
    messages: state.messages,
    running: state.connection === "running" || state.classifierTurn !== null,
    queue:
      waiting.length === 0
        ? state.queue
        : { ...state.queue, host: [...state.queue.host, ...waiting] },
    // A streamed call's preview question and a row hold are answered on the call's tool row, not
    // through this API.
    questions: state.openQuestions.flatMap((question) =>
      question.kind === "preview" || question.kind === "row-hold"
        ? []
        : [
            {
              questionId: question.questionId,
              toolCallId: question.toolCallId,
              ...(question.kind === "program"
                ? {
                    kind: question.kind,
                    programId: question.programId,
                    placement: question.placement,
                  }
                : {
                    kind: question.kind,
                    questions: question.questions,
                    placement: question.placement,
                  }),
              ...(question.runId === undefined ? {} : { runId: question.runId }),
            },
          ],
    ),
    ...(classifierQuestion === undefined ? {} : { classifierQuestion }),
    notices: state.notices,
    programs: state.programs,
    route: state.route,
  };
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

/**
 * `CONFIG_CHILDREN_FORBIDDEN` (bit 4 of an owner's `_config`, `signals/src/core/constants.ts` in
 * the vendored kernel, which does not export it): tracked effects and `onSettled` forbid
 * `onCleanup`.
 */
const CHILDREN_FORBIDDEN = 1 << 4;

/**
 * Runs `fn` when the calling owner re-runs or is disposed. A tracked effect (and `onSettled`)
 * forbids `onCleanup` but runs its owner's disposal list on every re-run and at disposal, so the
 * entry goes there directly, as the kernel's unchecked `cleanup` primitive does. Without an owner
 * (an event handler, an effect's apply callback, a promise continuation) nothing closes the
 * conversation but `close()`. client-executor's `onOwnerCleanup` (`runtime/program.ts`)
 * copies this rule; both change together.
 */
function onCallerCleanup(fn: () => void): void {
  const owner = getOwner();
  if (owner === null) return;
  if ((owner._config & CHILDREN_FORBIDDEN) === 0) {
    onCleanup(fn);
    return;
  }
  const disposal = owner._disposal;
  if (disposal === null) owner._disposal = fn;
  else if (Array.isArray(disposal)) disposal.push(fn);
  else owner._disposal = [disposal, fn];
}

/** Subscribes `conversationId` and holds a page-host claim on its forms until `release`. */
function followSegment(
  channel: ConversationsChannel,
  questions: () => QuestionChannel,
  host: PageQuestionHost,
  conversationId: string,
  changed: (state: HelmState) => void,
): Segment & { readonly release: () => void } {
  const view: ConversationView = channel.subscribe(conversationId);
  // `isClosed` decides; the signal carries it to rendering (a write is read back only after the flush).
  let isClosed = false;
  const [closed, setClosed] = createSignal(false, { ownedWrite: true });
  const closeListeners = new Set<() => void>();
  // Outside recorded signal values: the journal would hash the whole state on every change.
  const [raw, setRaw] = createSnapshotSignal<HelmState>(adoptRaw(view.state() ?? initialHelmState));
  const [failure, setFailure] = createSignal<HelmCommandFailure | null>(view.failure());
  const stop = view.onChange(() => {
    const next = adoptRaw(view.state() ?? initialHelmState);
    setRaw(next);
    setFailure(() => view.failure());
    changed(next);
  });
  const onClose = (listener: () => void): (() => void) => {
    if (isClosed) {
      listener();
      return () => {};
    }
    closeListeners.add(listener);
    return () => {
      closeListeners.delete(listener);
    };
  };
  const segment = {
    conversationId,
    channel,
    questions,
    raw,
    failure,
    closed,
    isClosed: () => isClosed,
    onClose,
    release(): void {
      if (isClosed) return;
      isClosed = true;
      setClosed(true);
      stop();
      view.release();
      for (const listener of [...closeListeners]) listener();
      closeListeners.clear();
    },
  };
  host.add(segment);
  return segment;
}

function sendText(text: string): void {
  if (typeof text !== "string" || text.trim().length === 0)
    throw new TypeError("send needs non-empty text");
  if (utf8Bytes(text) > HELM_COMMAND_MAX_BYTES) {
    throw new TypeError(`send text exceeds ${String(HELM_COMMAND_MAX_BYTES)} UTF-8 bytes`);
  }
}

const WHILE_RUNNING: ReadonlySet<unknown> = new Set(["queue", "steer", "follow-up"]);

/** `send`'s options; throws `TypeError` for anything else. */
function sendMode(options: unknown): ConversationWhileRunning {
  if (options === undefined) return "queue";
  if (options === null || typeof options !== "object" || Array.isArray(options))
    throw new TypeError("send takes an options object");
  for (const key of Object.keys(options)) {
    if (key !== "whileRunning") throw new TypeError(`send does not take ${JSON.stringify(key)}`);
  }
  const { whileRunning } = options as { readonly whileRunning?: unknown };
  if (whileRunning === undefined) return "queue";
  if (!WHILE_RUNNING.has(whileRunning))
    throw new TypeError('send needs whileRunning "queue", "steer" or "follow-up"');
  return whileRunning as ConversationWhileRunning;
}

/**
 * One `send` to `conversationId`. The service decides on arrival: a routed turn now when the
 * conversation is free, else the host queue; with `whileRunning` `steer` or `follow-up`, a running
 * Pi chat turn takes it through Pi's steering or follow-up queue instead, skipping
 * classifier routing. Its page context goes with it whichever way it runs. `queued` is the
 * service's answer: the message waits in either queue.
 */
function sendTo(
  channel: ConversationsChannel,
  conversationId: string,
  text: string,
  request: ConversationSendRequest,
): Promise<ConversationSendResult> {
  return channel
    .command(conversationId, {
      type: "send",
      message: text,
      ...(request.whileRunning === "queue" ? {} : { whileRunning: request.whileRunning }),
      ...(request.classifierForm === undefined ? {} : { classifierForm: request.classifierForm }),
      ...(request.pageContext === undefined ? {} : { pageContext: request.pageContext }),
      ...(request.applicationNodes === undefined
        ? {}
        : { applicationNodes: request.applicationNodes }),
      ...(request.references === undefined ? {} : { references: request.references }),
      ...(request.appUse === undefined ? {} : { appUse: request.appUse }),
    })
    .then((result) => {
      if (!result.ok) return refusalOf(result.failure);
      try {
        return Object.freeze({
          ok: true as const,
          queued: ownConversationSendDataV1(result.response.data).queued,
        });
      } catch {
        return requestFault(
          "transport",
          "the send reply does not say whether the message was queued",
        );
      }
    });
}

function cancelCommand(
  channel: ConversationsChannel,
  conversationId: string,
): Promise<{ readonly ok: true } | ProgramsRefusal> {
  return channel
    .command(conversationId, { type: "cancel" })
    .then((result) =>
      result.ok ? Object.freeze({ ok: true as const }) : refusalOf(result.failure),
    );
}

function openConversation(
  channel: ConversationsChannel,
  questions: () => QuestionChannel,
  host: PageQuestionHost,
  conversationId: string,
  name: string | undefined,
): Conversation {
  let setState!: StoreSetter<ConversationState>;
  const segment = followSegment(channel, questions, host, conversationId, (next) => {
    setState(reconcile(project(conversationId, name, next), "key"));
  });
  const [state, set] = createStore<ConversationState>(project(conversationId, name, segment.raw()));
  setState = set;
  const [connected, setConnected] = createSignal(channel.link().link === "open", {
    ownedWrite: true,
  });
  const unlink = channel.onLink((view) => setConnected(view.link === "open"));
  segment.onClose(unlink);
  const sendWith = (
    text: string,
    request: ConversationSendRequest,
  ): Promise<ConversationSendResult> => {
    sendText(text);
    return sendTo(channel, conversationId, text, request);
  };
  const conversation: Conversation = Object.freeze({
    id: conversationId,
    ...(name === undefined ? {} : { name }),
    state,
    send: (text: string, options?: unknown) => sendWith(text, { whileRunning: sendMode(options) }),
    cancel: () => cancelCommand(channel, conversationId),
    close: segment.release,
  });
  internals.set(conversation, {
    segment: () => segment,
    closed: segment.closed,
    unresolved: () => null,
    draftKey: () => conversationId,
    connected,
    start: () => {},
    send: sendWith,
  });
  return conversation;
}

// ---------------------------------------------------------------------------------------------
// A mount handle's conversation
// ---------------------------------------------------------------------------------------------

type ProgramResolution = { readonly ok: true; readonly conversationId: string } | ProgramsRefusal;
type SendResult = ConversationSendResult;

interface ProgramConversationDeps {
  readonly channel: () => ConversationsChannel;
  readonly questions: () => QuestionChannel;
  readonly host: PageQuestionHost;
  /** The program's conversation id; one request per program at a time, joined across mounts. */
  readonly resolve: (programId: string) => Promise<ProgramResolution>;
}

/**
 * KST_PROGRAM_HEAD_CONFLICT `missing`, as the mount handle refuses when it has no program: the conversation was closed
 * (its mount disposed) before the mount knew which program its name shows.
 */
function unknownProgram(): ProgramsRefusal {
  const message = "KST_PROGRAM_HEAD_CONFLICT: the mount was closed before it knew its program";
  return Object.freeze({
    ok: false as const,
    code: "KST_PROGRAM_HEAD_CONFLICT",
    reason: "missing",
    message,
    diagnostic: Object.freeze({
      code: "KST_PROGRAM_HEAD_CONFLICT",
      fault: "user" as const,
      message,
      repair: Object.freeze({
        id: "refresh-program-head",
        params: Object.freeze({ reason: "missing", programId: "", currentHead: null }),
      }),
    }),
  });
}

/**
 * KST_PAGE_SELECTION_STALE for every pick of a message whose program went away before it was sent: the mount shows
 * no program now (a reset), so the message would generate a new one, and `generate(text)` takes no
 * page context. The refusal returns the message and its picks to the composer, marked to select again.
 */
function picksWithoutProgram(count: number): ProgramsRefusal {
  const diagnostic = pageObservationDiagnosticV1({
    code: "KST_PAGE_SELECTION_STALE",
    params: { selections: Array.from({ length: count }, (_, at) => at) },
  });
  return Object.freeze({
    ok: false as const,
    code: diagnostic.code,
    reason: diagnostic.repair!.id,
    message: diagnostic.message,
    diagnostic,
  });
}

/**
 * `handle.conversation`. It follows `source.programId()`: each program's
 * conversation id comes from the `program` create kind, and the mount's current program is followed
 * through one channel reference (mounts showing one program share the subscription). While the
 * mount does not know its program (undefined: before hydration ended, after a remount until its
 * name resolved) the followed conversation stays and sends wait. Only a mount known to be empty
 * (null) runs a send as `generate(text)`; sends and cancels made meanwhile wait until that program's
 * conversation exists. A create that joined another caller's (another mount of the name, another
 * tab) ran that caller's prompt, so this text goes to the program's chat as a send.
 *
 * Every send and cancel runs in call order and picks its program when it runs, not when it was
 * called: a send waiting behind a create or a `reset` goes to the program current then. Its text
 * shows in `state.queue.host` until its send or create is answered. `whileRunning` applies once the
 * program's chat exists; a send that generates the program starts its first run, so no turn
 * runs that it could join.
 *
 * Reading `state` writes no store: the store is written from channel and promise callbacks, from a
 * program change (delivered in a microtask) and from `send`, which callers make from events or
 * effects. A failed conversation lookup is asked again on the next read and when the stream
 * reconnects. `close` stops following; later sends and cancels still go to the program's chat.
 */
function programConversation(
  deps: ProgramConversationDeps,
  source: ProgramConversationSource,
): Conversation {
  let channel: ConversationsChannel | undefined;
  const channelNow = (): ConversationsChannel => (channel ??= deps.channel());
  let started = false;
  let isClosed = false;
  const [closed, setClosed] = createSignal(false, { ownedWrite: true });
  // `current` follows `currentProgram`'s conversation once resolved; undefined until the mount
  // first knew its program.
  let currentProgram: string | null | undefined;
  let current: (Segment & { readonly release: () => void }) | undefined;
  const [segment, setSegment] = createSignal<Segment | undefined>(undefined, { ownedWrite: true });
  const [unresolved, setUnresolved] = createSignal<ProgramsRefusal | null>(null, {
    ownedWrite: true,
  });
  const [connected, setConnected] = createSignal(false, { ownedWrite: true });
  // `currentProgram`'s lookup failed: asked again on the next read or stream reconnect.
  let lookupFailed = false;
  // The program the first send generated, until the mount reports a program change.
  let generated: string | null = null;
  let programChanges = 0;
  // Texts of sends not yet answered.
  let waiting: readonly string[] = [];
  let enqueued = 0;
  // The sends enqueued while a refused generate ran share its refusal instead of generating again.
  let refusedCreate: {
    readonly from: number;
    readonly through: number;
    readonly result: ProgramsRefusal;
  } | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  let unwatch: (() => void) | undefined;
  let unlink: (() => void) | undefined;
  // Operations waiting for the mount to know its program.
  const known = new Set<() => void>();
  const [state, setState] = createStore<ConversationState>(
    project(undefined, undefined, initialHelmState),
  );
  // The composer store key of this conversation's draft: the followed id, else this object (unset:
  // this object). Plain, so a handler reads the key the draft is under now; the signal carries changes.
  let draftKey: ChatDraftKey | undefined;
  const [draftKeyChanged, setDraftKeyChanged] = createSignal(0, { ownedWrite: true });

  // The composer stays with this conversation: its draft, pending and failed submissions move
  // with every change of the followed id, in-flight sends with them. A mount switching program, or
  // a program created by its first send, keeps the text in its composer, also while no view shows it.
  const followDraft = (): void => {
    const previous = draftKey ?? conversation;
    const next = current?.conversationId ?? conversation;
    if (next === previous) return;
    draftKey = next;
    chatComposerStore().move(previous, next);
    setDraftKeyChanged((value) => value + 1);
  };
  const publish = (): void => {
    followDraft();
    setState(
      reconcile(
        project(current?.conversationId, undefined, current?.raw() ?? initialHelmState, waiting),
        "key",
      ),
    );
  };
  const program = (): string | null | undefined => {
    const reported = source.programId();
    return reported === undefined ? (generated ?? undefined) : (reported ?? generated);
  };
  const ensure = (programId: string): Promise<ProgramResolution> =>
    deps.resolve(programId).then((result) => {
      const following = !isClosed && currentProgram === programId && current === undefined;
      if (!result.ok) {
        if (following) {
          lookupFailed = true;
          setUnresolved(result);
        }
        return result;
      }
      if (!following) {
        // The create pre-subscribed this tab; nothing here follows it (a no-op when a view does).
        channelNow().forget(result.conversationId);
        return result;
      }
      lookupFailed = false;
      setUnresolved(null);
      current = followSegment(
        channelNow(),
        deps.questions,
        deps.host,
        result.conversationId,
        publish,
      );
      setSegment(current);
      publish();
      return result;
    });
  const retryLookup = (): void => {
    if (!lookupFailed || isClosed || typeof currentProgram !== "string" || current !== undefined)
      return;
    lookupFailed = false;
    void ensure(currentProgram);
  };
  const sync = (): void => {
    if (!started || isClosed) return;
    const next = program();
    // Not known yet: keep the followed conversation (and the transcript showing it).
    if (next === undefined || next === currentProgram) return;
    currentProgram = next;
    const previous = current;
    current = undefined;
    if (previous !== undefined) {
      previous.release();
      setSegment(undefined);
      publish();
    }
    lookupFailed = false;
    setUnresolved(null);
    if (next !== null) void ensure(next);
  };
  const wakeKnown = (): void => {
    for (const wake of [...known]) wake();
    known.clear();
  };
  const start = (): void => {
    if (started || isClosed) return;
    started = true;
    const opened = channelNow();
    opened.connect();
    unwatch = source.onProgramChange(() => {
      programChanges += 1;
      generated = null;
      queueMicrotask(() => {
        sync();
        wakeKnown();
      });
    });
    setConnected(opened.link().link === "open");
    unlink = opened.onLink((view) => {
      setConnected(view.link === "open");
      if (view.link === "open") retryLookup();
    });
    sync();
  };
  /** The program to use now, once the mount knows it; undefined when closed before that. */
  const knownProgram = async (): Promise<string | null | undefined> => {
    for (;;) {
      const programId = program();
      if (programId !== undefined || isClosed) return programId;
      await new Promise<void>((resolve) => {
        known.add(resolve);
      });
    }
  };
  const enqueue = <T,>(op: () => Promise<T>): Promise<T> => {
    const run = tail.then(op, op);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const take = (text: string): void => {
    const index = waiting.indexOf(text);
    if (index < 0) return;
    waiting = [...waiting.slice(0, index), ...waiting.slice(index + 1)];
    publish();
  };
  const sendToProgram = async (
    programId: string,
    text: string,
    request: ConversationSendRequest,
  ): Promise<SendResult> => {
    const resolved = await ensure(programId);
    return resolved.ok ? sendTo(channelNow(), resolved.conversationId, text, request) : resolved;
  };
  // `classifierForm` belongs to the followed conversation's open question, so only a send to an existing program carries it.
  const deliver = async (
    text: string,
    index: number,
    request: ConversationSendRequest,
  ): Promise<SendResult> => {
    const programId = await knownProgram();
    if (programId === undefined) return unknownProgram();
    if (programId !== null) return sendToProgram(programId, text, request);
    // `generate(text)` takes no page context, and the picks part offers none while the mount has no
    // program (`picks-model.ts`). Picks made while it had one are refused back to the composer, never
    // dropped; automatic context alone is left out. A send to the program's chat keeps the context.
    const selections = request.pageContext?.selections.length ?? 0;
    if (selections > 0) return picksWithoutProgram(selections);
    const chatSend: ConversationSendRequest = {
      whileRunning: request.whileRunning,
      ...(request.pageContext === undefined ? {} : { pageContext: request.pageContext }),
      ...(request.applicationNodes === undefined
        ? {}
        : { applicationNodes: request.applicationNodes }),
      ...(request.references === undefined ? {} : { references: request.references }),
      ...(request.appUse === undefined ? {} : { appUse: request.appUse }),
    };
    if (refusedCreate !== null && index > refusedCreate.from && index <= refusedCreate.through)
      return refusedCreate.result;
    const before = programChanges;
    const result = await source.generate(text);
    if (!result.ok) {
      refusedCreate = { from: index, through: enqueued, result };
      // The mount may have learned its program meanwhile (another caller created it): a chat send.
      const now = program();
      return typeof now === "string" ? sendToProgram(now, text, chatSend) : result;
    }
    // The mount still shows no program (no change reported), or does not know its program now (a
    // remount, or its disposal closed this conversation): follow the created one until the mount
    // reports a program. A mount that reports another program, or empty again (a reset), wins.
    const reported = source.programId();
    if (reported === undefined || (reported === null && programChanges === before)) {
      generated = result.programId;
      sync();
    }
    // A joined create ran the other caller's prompt, not this one: it goes to the program's chat.
    return result.joined === true
      ? sendToProgram(result.programId, text, chatSend)
      : Object.freeze({ ok: true as const, queued: false });
  };
  const sendWith = (text: string, request: ConversationSendRequest): Promise<SendResult> => {
    sendText(text);
    start();
    const index = ++enqueued;
    waiting = [...waiting, text];
    publish();
    return enqueue(async (): Promise<SendResult> => {
      try {
        return await deliver(text, index, request);
      } finally {
        take(text);
      }
    });
  };
  const conversation: Conversation = Object.freeze({
    get id(): string | undefined {
      start();
      retryLookup();
      return state.id;
    },
    get state(): ConversationState {
      start();
      retryLookup();
      return state;
    },
    send: (text: string, options?: unknown) => sendWith(text, { whileRunning: sendMode(options) }),
    cancel(): Promise<{ readonly ok: true } | ProgramsRefusal> {
      start();
      return enqueue(async () => {
        const programId = await knownProgram();
        if (programId === undefined) return unknownProgram();
        if (programId === null) return Object.freeze({ ok: true as const });
        const resolved = await ensure(programId);
        return resolved.ok ? cancelCommand(channelNow(), resolved.conversationId) : resolved;
      });
    },
    close(): void {
      if (isClosed) return;
      isClosed = true;
      setClosed(true);
      unwatch?.();
      unlink?.();
      current?.release();
      wakeKnown();
    },
  });
  const followedDraftKey = (): ChatDraftKey => {
    draftKeyChanged();
    return draftKey ?? conversation;
  };
  internals.set(conversation, {
    segment,
    closed,
    unresolved,
    draftKey: followedDraftKey,
    connected,
    start,
    send: sendWith,
  });
  return conversation;
}

// ---------------------------------------------------------------------------------------------
// The page host
// ---------------------------------------------------------------------------------------------

/**
 * Every open `Conversation` holds a host claim on its id's question forms, behind any transcript
 * of that id. When no transcript claims an open question, the host shows it as a modal in the
 * application page, `chat` and `dialog` placements alike, so an application that builds its own
 * view from `state` can answer it. `{ name }` questions wait in their named mount. The host's own
 * Solid root exists while any conversation is open; it renders after hydration, outside the
 * application's markup.
 */
interface PageQuestionHost {
  add(segment: Segment): void;
}

interface HostedConversation {
  readonly internal: Segment;
  readonly claim: QuestionClaim;
}

function createPageQuestionHost(): PageQuestionHost {
  // `entries` is the source of truth; the signal carries it to the host root (a write is read
  // back only after the flush).
  let entries: readonly HostedConversation[] = [];
  const [hosted, setHosted] = createSignal<readonly HostedConversation[]>([], { ownedWrite: true });
  let root: { readonly element: HTMLElement; readonly dispose: () => void } | null = null;
  let mountWanted = false;
  const mount = (): void => {
    if (!mountWanted || root !== null) return;
    const element = document.createElement("div");
    element.setAttribute("data-conversation-questions", "");
    document.body.append(element);
    root = {
      element,
      dispose: render(
        () => <For each={hosted()}>{(entry) => <HostedQuestions entry={entry} />}</For>,
        element,
      ),
    };
  };
  return {
    add(internal) {
      const entry: HostedConversation = {
        internal,
        claim: claimQuestionForms(internal.conversationId, "host"),
      };
      entries = [...entries, entry];
      setHosted(entries);
      if (!mountWanted) {
        mountWanted = true;
        afterHydration(mount);
      }
      internal.onClose(() => {
        entry.claim.release();
        entries = entries.filter((held) => held !== entry);
        setHosted(entries);
        if (entries.length > 0) return;
        mountWanted = false;
        const current = root;
        root = null;
        current?.dispose();
        current?.element.remove();
      });
    },
  };
}

function HostedQuestions(props: { readonly entry: HostedConversation }): JSX.Element {
  const internal = props.entry.internal;
  const context: HelmQuestions = {
    open: () => internal.raw().openQuestions,
    applicationAccess: true,
    channel: internal.questions(),
    deferred: (questionId) =>
      props.entry.claim.first(questionId)
        ? null
        : applicationPlacesQuestion(internal.conversationId, questionId)
          ? APPLICATION_PLACED
          : "Shown in another view on this page.",
  };
  // The open classifier question's turn while this host shows it; its modal and form are made once per turn.
  const open = () =>
    openClassifierQuestion(internal.raw().messages, internal.raw().classifierWaiting);
  const classifierTurn = createMemo((): string | undefined => {
    const turnId = open()?.turnId;
    return turnId !== undefined && context.deferred!(turnId) === null ? turnId : undefined;
  });
  const answer = classifierAnswerer(internal.channel, internal.conversationId);
  return (
    <>
      <QuestionDialogs context={context} chat />
      <Show when={classifierTurn()} keyed>
        {(turnId: string) => {
          const record = untrack(open)!;
          return (
            <Dialog open>
              <DialogContent
                data-classifier-question-dialog={turnId}
                // Karst's question, not the app's: it stays modal while an agent run's frame
                // shows (catalog `dialog.tsx`).
                data-helm-overlay=""
                showCloseButton={false}
                onEscapeKeyDown={keepOpen}
                onInteractOutside={keepOpen}
              >
                <DialogTitle>Classifier question</DialogTitle>
                <div class="flex flex-col gap-2 text-sm">
                  <ClassifierQuestionText pending={record.pending} />
                  <ClassifierQuestionForm
                    record={record}
                    answer={answer}
                    turnRunning={internal.raw().classifierTurn !== null}
                  />
                </div>
              </DialogContent>
            </Dialog>
          );
        }}
      </Show>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Questions from `generate` runs
// ---------------------------------------------------------------------------------------------

export type { RunStatusRead } from "./run-status";
/** The published `karst/chat` conversation, for the chat parts (`chat.tsx`). */
export type { Conversation };

interface RunWatchListener {
  /** Once, when the run is no longer running. */
  readonly settled: () => void;
  /** On each other change event naming the program and after each status read that did not settle the run. */
  readonly changed: () => void;
}

interface RunWatch {
  /** Reports run `runId` of `programId` to `listener` until it settled. Returns the unwatch. */
  watch(programId: string, runId: string, listener: RunWatchListener): () => void;
}

/**
 * Run settlement for `followRun`. The browser shell dispatches a document event for every
 * `program-generation-changed` record of the project events stream (with the run's id and status)
 * and one `feed-open` per (re)connect of that stream, whose records missed meanwhile are not
 * replayed. So a run ends on its own non-running change or on another run of its program
 * starting, and one status read covers what the events cannot: a settlement before the watch began
 * (its event can arrive before the `generate` answer) and one missed while the stream reconnected.
 * The conversation's `running` cannot decide it: a run's child start and its settlement after the
 * Pi turn run outside any turn, and a run that fails before its turn never shows one. Every other
 * event naming the program and every read that did not settle the run is reported as a change, on
 * which a follow asks its failed conversation lookup again.
 */
function createRunWatch(read: () => RunStatusRead): RunWatch {
  const watched = new Map<
    string,
    { readonly programId: string; readonly listeners: Set<RunWatchListener> }
  >();
  let listening = false;
  const settle = (runId: string): void => {
    const entry = watched.get(runId);
    if (entry === undefined) return;
    watched.delete(runId);
    if (watched.size === 0) stopListening();
    for (const listener of [...entry.listeners]) listener.settled();
  };
  const poke = (runId: string): void => {
    for (const listener of [...(watched.get(runId)?.listeners ?? [])]) listener.changed();
  };
  const check = (programId: string, runId: string): void => {
    void read()(programId).then(
      (run) => {
        if (run !== undefined && (run === null || run.runId !== runId || run.status !== "running"))
          settle(runId);
        else poke(runId);
      },
      () => poke(runId),
    );
  };
  const changed = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail as
      | Readonly<Record<string, unknown>>
      | null
      | undefined;
    if (detail?.kind === "feed-open") {
      for (const [runId, entry] of [...watched]) check(entry.programId, runId);
      return;
    }
    for (const [runId, entry] of [...watched]) {
      if (entry.programId !== detail?.programId) continue;
      if (
        detail.kind === "program-generation-changed" &&
        (detail.runId === runId ? detail.status !== "running" : detail.status === "running")
      )
        settle(runId);
      else poke(runId);
    }
  };
  function stopListening(): void {
    if (!listening) return;
    listening = false;
    document.removeEventListener(PROGRAM_WORKSPACE_CHANGED_EVENT, changed);
  }
  return {
    watch(programId, runId, listener) {
      let entry = watched.get(runId);
      const first = entry === undefined;
      if (entry === undefined) {
        entry = { programId, listeners: new Set() };
        watched.set(runId, entry);
      }
      const held = entry;
      held.listeners.add(listener);
      if (!listening) {
        listening = true;
        document.addEventListener(PROGRAM_WORKSPACE_CHANGED_EVENT, changed);
      }
      // After the listener: a change from now on is seen, an earlier one is read.
      if (first) check(programId, runId);
      return () => {
        held.listeners.delete(listener);
        if (held.listeners.size > 0 || watched.get(runId) !== held) return;
        watched.delete(runId);
        if (watched.size === 0) stopListening();
      };
    },
  };
}

/**
 * A `RunQuestion` this page issued and whether it closed for its follow: an `await_program` question
 * record, or the classifier record its run waits on with the followed conversation that answers it.
 */
type IssuedQuestion =
  | {
      readonly kind: "program";
      readonly question: HelmProgramQuestion;
      readonly closed: Accessor<boolean>;
    }
  | {
      readonly kind: "classifier";
      readonly record: OpenClassifierRecord;
      readonly segment: Segment;
      readonly closed: Accessor<boolean>;
    };

const issuedQuestions = new WeakMap<object, IssuedQuestion>();

interface RunFollowDeps {
  readonly channel: () => ConversationsChannel;
  readonly questions: () => QuestionChannel;
  readonly host: PageQuestionHost;
  readonly resolve: (programId: string) => Promise<ProgramResolution>;
  readonly runs: RunWatch;
}

/**
 * Each delivered question's close, by question id or classifier record turn id; called once it leaves the
 * open questions (a classifier record once `classifierWaiting` no longer names it) or the follow ends.
 */
type Delivered = Map<string, () => void>;

/** The classifier record run `runId` waits on, or undefined. */
function runClassifierQuestion(state: HelmState, runId: string): OpenClassifierRecord | undefined {
  if (state.classifierWaiting?.runId !== runId) return undefined;
  const record = openClassifierQuestion(state.messages, state.classifierWaiting);
  return record?.runId === runId ? record : undefined;
}

function deliverRunQuestions(
  segment: Segment,
  state: HelmState,
  runId: string,
  delivered: Delivered,
  claim: ReturnType<typeof claimApplicationQuestions>,
  onAsk: (ask: RunQuestion) => void,
): void {
  const classifier = runClassifierQuestion(state, runId);
  const open = new Set(state.openQuestions.map((question) => question.questionId));
  if (classifier !== undefined) open.add(classifier.turnId);
  for (const [questionId, close] of delivered) if (!open.has(questionId)) close();
  const issue = (
    questionId: string,
    ask: (closed: Accessor<boolean>) => RunQuestion,
    issued: (closed: Accessor<boolean>) => IssuedQuestion,
  ): void => {
    // Covered before the readers flush: no transcript or host copy shows it first.
    claim.cover(questionId);
    const [closed, setClosed] = createSignal(false, { ownedWrite: true });
    delivered.set(questionId, () => setClosed(true));
    const value = Object.freeze(ask(closed));
    issuedQuestions.set(value, issued(closed));
    try {
      onAsk(value);
    } catch (error) {
      // The application's callback fails on its own; delivery and the stream go on.
      queueMicrotask(() => {
        throw error;
      });
    }
  };
  // A `choices` question shows in the transcript or page host, never through `onAsk`.
  for (const question of state.openQuestions) {
    if (
      question.kind !== "program" ||
      question.runId !== runId ||
      (question.placement !== "chat" && question.placement !== "dialog") ||
      delivered.has(question.questionId)
    )
      continue;
    const placement = question.placement;
    issue(
      question.questionId,
      (closed) => ({
        kind: "program",
        questionId: question.questionId,
        runId,
        programId: question.programId,
        placement,
        closed,
      }),
      (closed) => ({ kind: "program", question, closed }),
    );
  }
  if (classifier !== undefined && !delivered.has(classifier.turnId)) {
    issue(
      classifier.turnId,
      (closed) => ({
        kind: "classifier",
        questionId: classifier.turnId,
        runId,
        placement: "chat",
        closed,
      }),
      (closed) => ({ kind: "classifier", record: classifier, segment, closed }),
    );
  }
}

/** `followRun` (added in implementation contract revision 2). */
function followRun(
  deps: RunFollowDeps,
  request: {
    readonly programId: string;
    readonly runId: string;
    readonly onAsk?: (ask: RunQuestion) => void;
  },
): () => void {
  if (
    request === null ||
    typeof request !== "object" ||
    typeof request.programId !== "string" ||
    typeof request.runId !== "string" ||
    (request.onAsk !== undefined && typeof request.onAsk !== "function")
  ) {
    throw new TypeError("followRun needs a programId, a runId and an optional onAsk function");
  }
  const { programId, runId, onAsk } = request;
  let ended = false;
  let segment: (Segment & { readonly release: () => void }) | undefined;
  let claim: ReturnType<typeof claimApplicationQuestions> | undefined;
  let unlink: (() => void) | undefined;
  let resolving = false;
  const delivered: Delivered = new Map();
  const end = (): void => {
    if (ended) return;
    ended = true;
    unwatch();
    unlink?.();
    for (const close of delivered.values()) close();
    claim?.release();
    segment?.release();
  };
  const changed = (state: HelmState): void => {
    if (!ended && segment !== undefined && claim !== undefined && onAsk !== undefined) {
      deliverRunQuestions(segment, state, runId, delivered, claim, onAsk);
    }
  };
  // A refused lookup is asked again until the follow ends: when the conversations stream
  // reconnects, on the next change event naming the program and after each status read of the run.
  const follow = (): void => {
    if (ended || segment !== undefined || resolving) return;
    resolving = true;
    void deps.resolve(programId).then((result) => {
      resolving = false;
      if (!result.ok) return;
      const channel = deps.channel();
      if (ended) {
        // The create pre-subscribed this tab; nothing here follows it.
        channel.forget(result.conversationId);
        return;
      }
      unlink?.();
      unlink = undefined;
      if (onAsk !== undefined) claim = claimApplicationQuestions(result.conversationId);
      segment = followSegment(channel, deps.questions, deps.host, result.conversationId, changed);
      changed(segment.raw());
    });
  };
  const unwatch = deps.runs.watch(programId, runId, { settled: end, changed: follow });
  const channel = deps.channel();
  channel.connect();
  unlink = channel.onLink((view) => {
    if (view.link === "open") follow();
  });
  follow();
  return end;
}

/**
 * `questionMount` (added in implementation contract revision 2; classifier questions in revision 3). A classifier
 * question renders its record's question and form, answering on the followed conversation; it
 * reports no form values for chat edits.
 */
function questionMount(questions: () => QuestionChannel, ask: RunQuestion): RunQuestionMount {
  const issued = ask !== null && typeof ask === "object" ? issuedQuestions.get(ask) : undefined;
  if (issued === undefined)
    throw new TypeError(
      "Program question needs a RunQuestion that generate's onAsk issued on this page",
    );
  if (issued.kind === "classifier") {
    const { record, segment } = issued;
    const answer = classifierAnswerer(segment.channel, segment.conversationId);
    return Object.freeze({
      kind: "classifier" as const,
      render: () => (
        <div
          data-classifier-run-question={record.turnId}
          role="group"
          aria-label={record.pending.question}
          class="flex flex-col gap-2 text-sm"
        >
          <ClassifierQuestionText pending={record.pending} />
          <ClassifierQuestionForm record={record} answer={answer} />
        </div>
      ),
      closed: issued.closed,
    });
  }
  const [answered, setAnswered] = createSignal(false, { ownedWrite: true });
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  const mount = createQuestionMount(issued.question, questions(), {
    closed: () => setAnswered(true),
    failed: setError,
  });
  return Object.freeze({
    kind: "program" as const,
    programId: issued.question.programId,
    props: mount.props,
    status: mount.status,
    closed: () => issued.closed() || answered(),
    error,
  });
}

/** `open` options as the collection request; throws `TypeError` for what the wire cannot carry. */
function appRequest(options: OpenConversationOptions): ConversationAppOpenRequest {
  const request: ConversationAppOpenRequest = {
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(options.id === undefined ? {} : { conversationId: options.id }),
    ...(options.route === undefined ? {} : { route: options.route }),
    ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
    ...(options.policy === undefined ? {} : { policy: options.policy }),
  };
  // The exact wire decoder: an id the service could never name refuses here, synchronously.
  ownConversationCreateRequestV1({ id: "open", kind: "app", ...request });
  return request;
}

function summaryOf(row: HelmSessionRowV1): ConversationSummary {
  const name = row.owner?.kind === "application" ? row.owner.name : undefined;
  return Object.freeze({
    id: row.id,
    ...(name === undefined ? {} : { name }),
    preview: row.preview,
    created: row.created,
    modified: row.modified,
    running: row.busy === true,
  });
}

export interface ApplicationConversationsOptions {
  /**
   * Defaults to the page channel, which needs a Karst project page: on a page without the project
   * client identity (an exported app) `open`, `list` and a mount's sends refuse KST_CONVERSATION_API_OUTSIDE_BROWSER. Read at
   * first use.
   */
  readonly channel?: () => ConversationsChannel;
  /** Defaults to the page's question routes. Read at first use. */
  readonly questions?: () => QuestionChannel;
  /** The generation status read a run follow settles on; defaults to the page's (`run-status.ts`). Read at first use. */
  readonly runStatus?: () => RunStatusRead;
}

export function createApplicationConversations(
  options: ApplicationConversationsOptions = {},
): ConversationsImplementationV1 {
  const channelOf = options.channel ?? helmPageChannel;
  let questionChannel: QuestionChannel | undefined;
  const questions = (): QuestionChannel => {
    questionChannel ??=
      options.questions?.() ??
      createQuestionChannel({
        fetch: (url, init) => globalThis.fetch(url, init),
        clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
      });
    return questionChannel;
  };
  const host = createPageQuestionHost();
  const offProjectPage = (): boolean =>
    options.channel === undefined &&
    (typeof document === "undefined" || readHelmClientId(document) === null);
  let runStatus: RunStatusRead | undefined;
  const runs = createRunWatch(() => (runStatus ??= (options.runStatus ?? pageRunStatus)()));
  // A program's conversation never changes, so a resolved id is kept; a refusal is asked again.
  const programConversations = new Map<string, Promise<ProgramResolution>>();
  const resolveProgram = (programId: string): Promise<ProgramResolution> => {
    if (offProjectPage()) return Promise.resolve(conversationsUnavailable());
    let pending = programConversations.get(programId);
    if (pending === undefined) {
      pending = channelOf()
        .create({ kind: "program", programId })
        .then((result): ProgramResolution => {
          if (result.ok)
            return Object.freeze({ ok: true as const, conversationId: result.conversationId });
          programConversations.delete(programId);
          return refusalOf(result.failure);
        });
      programConversations.set(programId, pending);
    }
    return pending;
  };
  return Object.freeze({
    revision: 3 as const,
    conversations: Object.freeze({
      open(options: OpenConversationOptions): Promise<Conversation> {
        const request = appRequest(options);
        if (offProjectPage()) return Promise.reject(conversationsUnavailable());
        // Registered before awaiting: the caller's cleanup (its disposal, or its effect's re-run)
        // closes the conversation, also when that cleanup runs before the conversation opened.
        let disposed = false;
        let opened: Conversation | undefined;
        onCallerCleanup(() => {
          disposed = true;
          opened?.close();
        });
        const pending = (async () => {
          const channel = channelOf();
          channel.connect();
          const result = await channel.create(request);
          if (!result.ok) throw refusalOf(result.failure);
          // The service names the chat, also one reopened by id.
          const conversation = openConversation(
            channel,
            questions,
            host,
            result.conversationId,
            result.name ?? options.name,
          );
          if (disposed) {
            conversation.close();
            // The create pre-subscribed this tab, and the closed view may not have subscribed yet.
            channel.forget(result.conversationId);
          } else opened = conversation;
          return conversation;
        })();
        // A chat handoff waits for opens a change started before deciding the chat is gone.
        chatHandoff()?.opening(pending);
        return pending;
      },
      async list(): Promise<readonly ConversationSummary[]> {
        if (offProjectPage()) throw conversationsUnavailable();
        const result = await channelOf().list({ kind: "app" });
        if (!result.ok) throw refusalOf(result.failure);
        return Object.freeze(
          result.list.sessions.filter((row) => row.owner?.kind === "application").map(summaryOf),
        );
      },
    }),
    programConversation: (source: ProgramConversationSource): Conversation =>
      programConversation({ channel: channelOf, questions, host, resolve: resolveProgram }, source),
    followRun: (request: Parameters<ConversationsImplementationV1["followRun"]>[0]): (() => void) =>
      followRun({ channel: channelOf, questions, host, resolve: resolveProgram, runs }, request),
    questionMount: (ask: RunQuestion): RunQuestionMount => questionMount(questions, ask),
  });
}

/** Installs the implementation on the page global `karst/chat`'s `conversations` and `<Program>` handles read. */
export function installApplicationConversations(
  options: ApplicationConversationsOptions = {},
): void {
  if (typeof document === "undefined") return;
  (globalThis as Record<PropertyKey, unknown>)[CONVERSATIONS_IMPLEMENTATION] =
    createApplicationConversations(options);
}

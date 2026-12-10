// HelmState: the one interpretation of Pi's events, held by the service for reconnect
// snapshots and by the panel for rendering. The exact wire codec is
// `ownHelmStateV1` in `./protocol`.
//
// `reduceHelm` is pure and framework-free. The service applies every input it relays, in relay
// order, to its own state; a browser that starts from a snapshot and applies the same subsequent
// inputs reaches the identical state.

import {
  HELM_MESSAGE_MAX_CHARS,
  HELM_NOTICES_MAX,
  HELM_RAW_TYPE_MAX_CHARS,
  decodePiMessagesData,
  decodePiOutputLine,
  decodePiSessionState,
  type HelmActionV1,
  type HelmConversationRouteV1,
  type HelmNextStepV1,
  type HelmClassifierTurnV1,
  type HelmClassifierWaitingV1,
  type HelmContextUsageV1,
  type HelmNotice,
  type HelmSseRecordV1,
  type HelmTreeV1,
  type JsonValue,
  type PiAssistantMessageEvent,
  type PiContentBlock,
  type PiEvent,
  type PiExtensionDialogRequest,
  type PiMessage,
  type PiOutput,
  type PiStopReason,
  type PiThinkingLevel,
  type PiToolCallBlock,
  type PiNestedToolCalls,
  type PiUsage,
} from "./protocol";
import { carryStreamedArgs } from "./streamed-args";

/**
 * Pi process and run lifecycle. `idle`: no run in progress (before `start`, or after
 * `agent_settled`); `starting`: the Pi child is being spawned and attached; `running`: a run is in
 * progress (`agent_start` until `agent_settled`); `ended`: the Pi child exited. Whether Pi is up
 * while `idle` is `attachment === "browser"`.
 */
export type HelmConnection = "idle" | "starting" | "running" | "ended";

/** Who holds the single mutable agent attachment, from the panel's point of view. */
export type HelmAttachment = "none" | "browser" | "terminal-held";

export interface HelmSession {
  readonly id: string;
  readonly name?: string;
}

/**
 * `messageKey:contentIndex`. Pi stream events carry no part ids, so a part is identified by its
 * message and its content index. A message key never contains `:`.
 */
export type HelmPartKey = `${string}:${number}`;

/** `final` is false while built from deltas and true once `*_end` or `message_end` replaced it. */
export interface HelmTextPart {
  readonly kind: "text";
  readonly key: HelmPartKey;
  readonly text: string;
  readonly final: boolean;
}

export interface HelmThinkingPart {
  readonly kind: "thinking";
  readonly key: HelmPartKey;
  readonly text: string;
  readonly redacted: boolean;
  readonly final: boolean;
}

export interface HelmImagePart {
  readonly kind: "image";
  readonly key: HelmPartKey;
  readonly mimeType: string;
}

export type HelmToolStatus = "pending" | "running" | "completed" | "error" | "unfinished";

/**
 * Why a tool part reached `error` without a result of its own: its assistant message ended
 * `aborted` or `error` before the call ran, or Pi exited while it was pending or running.
 */
export type HelmToolInterruption = "message-aborted" | "message-error" | "session-ended";

/**
 * One tool call, joined on `toolCallId` across Helm `toolCall` block,
 * `tool_execution_start/update/end` and the `toolResult` message:
 * `pending` (call streamed or complete, not executing) → `running` → `completed` | `error`.
 */
export interface HelmToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly status: HelmToolStatus;
  /** Serialized arguments accumulated from `toolcall_delta`; provisional until `args` is set. */
  readonly argsText: string;
  /** Complete arguments from `toolcall_end`, `message_end` or `tool_execution_start`. */
  readonly args?: JsonValue;
  /** Latest `tool_execution_update.partialResult`. */
  readonly partialResult?: JsonValue;
  /** `tool_execution_end.result`, or the joined `toolResult` message's content and details. */
  readonly result?: JsonValue;
  /** Present only with `status: "error"` when the call was interrupted rather than failed. */
  readonly interruption?: HelmToolInterruption;
  readonly nestedCalls?: readonly HelmNestedToolCall[];
  /** Pi's bounded summary is incomplete when calls or arguments were omitted, or calls unfinished. */
  readonly nestedCallsComplete?: boolean;
}

export interface HelmToolPart extends HelmToolCall {
  readonly kind: "tool";
  readonly key: HelmPartKey;
}

export interface HelmNestedToolCall extends HelmToolCall {
  readonly parentToolCallId: string;
  /** The summary has no retained final child result; Pi does not persist its result body. */
  readonly summaryOnly?: boolean;
  readonly argumentsBytes?: number;
  readonly durationMs?: number;
  readonly error?: string;
}

/** A Pi content block of an unrecognized type, kept visible by its raw type. */
export interface HelmUnknownPart {
  readonly kind: "unknown";
  readonly key: HelmPartKey;
  readonly rawType: string;
}

export type HelmPart =
  | HelmTextPart
  | HelmThinkingPart
  | HelmImagePart
  | HelmToolPart
  | HelmUnknownPart;

export interface HelmUserMessage {
  readonly role: "user";
  readonly key: string;
  readonly timestamp: number;
  readonly parts: readonly HelmPart[];
}

/**
 * `stopReason === "pending"` while the message streams. A message still open when Pi exits is
 * closed as `aborted`, with its parts final and `errorMessage` saying so.
 */
export interface HelmAssistantMessage {
  readonly role: "assistant";
  readonly key: string;
  readonly timestamp: number;
  readonly parts: readonly HelmPart[];
  readonly provider: string;
  readonly model: string;
  readonly stopReason: PiStopReason;
  readonly errorMessage?: string;
  readonly usage?: PiUsage;
  /**
   * Pi's run end said it will retry this failed message (`agent_end` `willRetry`); `cancelled`: a
   * Stop ended the run before Pi scheduled the retry.
   */
  readonly willRetry?: true | "cancelled";
  /** Pi scheduled an automatic retry after this message failed (`auto_retry_start`). */
  readonly retry?: HelmAssistantRetry;
}

/**
 * Pi's retry of a failed assistant message. The next assistant message is the retry's attempt;
 * `outcome` is `cancelled` when Pi ended the retry before any attempt ran (a Stop during the wait).
 */
export interface HelmAssistantRetry {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly delayMs: number;
  readonly outcome?: "cancelled";
}

/**
 * A `toolResult` message whose `toolCallId` matches no tool part. A matched result is joined into
 * its tool part and does not appear as a message.
 */
export interface HelmToolResultMessage {
  readonly role: "toolResult";
  readonly key: string;
  readonly timestamp: number;
  readonly parts: readonly HelmPart[];
  readonly toolCallId: string;
  readonly toolName: string;
  readonly isError: boolean;
  readonly details?: JsonValue;
}

export interface HelmCustomMessage {
  readonly role: "custom";
  readonly key: string;
  readonly timestamp: number;
  readonly parts: readonly HelmPart[];
  readonly customType: string;
  readonly display: boolean;
  /** Kept for `karst-classifier`, `karst-continuation` and `karst-turn-end` records only (their `own…` decoders read it). */
  readonly details?: JsonValue;
}

/** Pi `compactionSummary` and `branchSummary` messages. */
export interface HelmSummaryMessage {
  readonly role: "summary";
  readonly key: string;
  readonly timestamp: number;
  readonly source: "compaction" | "branch";
  readonly summary: string;
}

/** A Pi message of another role, kept visible by its raw role. */
export interface HelmOtherMessage {
  readonly role: "other";
  readonly key: string;
  readonly timestamp?: number;
  readonly rawRole: string;
}

export type HelmMessage =
  | HelmUserMessage
  | HelmAssistantMessage
  | HelmToolResultMessage
  | HelmCustomMessage
  | HelmSummaryMessage
  | HelmOtherMessage;

export interface HelmQueue {
  readonly steering: readonly string[];
  readonly followUp: readonly string[];
  /** Host-queued application API sends, oldest first. */
  readonly host: readonly string[];
}

export interface HelmModel {
  readonly provider: string;
  readonly id: string;
  /** Pi's model API, where Pi's state names it. */
  readonly api?: string;
  readonly thinking: PiThinkingLevel;
}

export interface HelmState {
  readonly openQuestions: readonly import("./protocol").HelmQuestion[];
  /** Streamed calls whose last painted preview had type errors; a call's result drops its entry. */
  readonly previewTypeErrors: readonly import("./protocol").HelmPreviewTypeErrorsV1[];
  /** The conversation's open app requests; the document a request names runs it. */
  readonly appRequests: readonly import("./protocol").HelmAppRequestV1[];
  readonly connection: HelmConnection;
  readonly attachment: HelmAttachment;
  readonly session: HelmSession | null;
  /** Changes only after an acknowledged context transition; scoped to the service incarnation. */
  readonly contextToken: string | null;
  /** False after failed transition hydration; context-sensitive commands must be withheld. */
  readonly contextReady: boolean;
  readonly tree: HelmTreeV1 | null;
  readonly messages: readonly HelmMessage[];
  readonly queue: HelmQueue;
  readonly model: HelmModel | null;
  /** Blocking extension dialogs awaiting an answer, retained for reconnect. */
  readonly pendingUi: readonly PiExtensionDialogRequest[];
  /** Pi-requested composer text, offered for explicit insertion without overwriting a draft. */
  readonly editorRequest: Readonly<{ readonly id: string; readonly text: string }> | null;
  /** A ring of at most `HELM_NOTICES_MAX` notices, oldest first. */
  readonly notices: readonly HelmNotice[];
  /** The ordinal of the next minted message key `m<ordinal>`. Never decreases. */
  readonly nextMessageOrdinal: number;
  /** The message opened by `message_start` and not yet closed by `message_end`. */
  readonly openMessageKey: string | null;
  /** The running classifier turn; null when none runs. */
  readonly classifierTurn: HelmClassifierTurnV1 | null;
  /** The classifier question this program conversation's generation run waits on. */
  readonly classifierWaiting: HelmClassifierWaitingV1 | null;
  /** Live programs whose creating conversation is this one (application chats). */
  readonly programs: readonly string[];
  /** The route the chat follows and the one its last turn took (`HelmConversationRouteV1`). */
  readonly route: HelmConversationRouteV1;
  /** Ideas for the author's next request; the service sets them, the reducer clears them. */
  readonly nextSteps: readonly HelmNextStepV1[];
  /**
   * How full Pi's context was when the service last asked, or of a stored conversation shown without
   * Pi; null without a count (a new chat Pi has not opened, no model, or just compacted) and after
   * the conversation was replaced.
   */
  readonly contextUsage: HelmContextUsageV1 | null;
}

export const initialHelmState: HelmState = Object.freeze({
  openQuestions: Object.freeze([]),
  previewTypeErrors: Object.freeze([]),
  appRequests: Object.freeze([]),
  connection: "idle",
  attachment: "none",
  session: null,
  contextToken: null,
  contextReady: true,
  tree: null,
  messages: Object.freeze([]),
  queue: Object.freeze({
    steering: Object.freeze([]),
    followUp: Object.freeze([]),
    host: Object.freeze([]),
  }),
  model: null,
  pendingUi: Object.freeze([]),
  editorRequest: null,
  notices: Object.freeze([]),
  nextMessageOrdinal: 0,
  openMessageKey: null,
  classifierTurn: null,
  classifierWaiting: null,
  programs: Object.freeze([]),
  route: Object.freeze({ requested: null, effective: null }),
  nextSteps: Object.freeze([]),
  contextUsage: null,
});

/** One reducer input: a relayed Pi event or a service action. */
export type HelmStateInput =
  | { readonly kind: "pi"; readonly event: PiEvent }
  | { readonly kind: "action"; readonly action: HelmActionV1 };

/** The input an SSE record carries; `null` for a snapshot, which replaces the state instead. */
export function helmInputOfSseRecord(record: HelmSseRecordV1): HelmStateInput | null {
  switch (record.kind) {
    case "snapshot":
      return null;
    case "event":
      return { kind: "pi", event: record.event };
    case "action":
      return { kind: "action", action: record.action };
  }
}

// ---------------------------------------------------------------------------------------------
// Pi stdout → reducer input (one rule for the service and recorded-transcript tests)
// ---------------------------------------------------------------------------------------------

/**
 * One LF-framed Pi stdout record, read. `output` is the decoded record (absent when the line did
 * not decode); `input` is the reducer input the service applies and relays for it, or `null`.
 *
 * - a session event → `{kind: "pi", event}` (unrecognized types decode to the `unknown` event);
 * - a line that fails to decode → a `notice` action, `unknown-pi-event` / `malformed`;
 * - a successful `get_state` / `get_messages` response → a `hydrate-state` / `hydrate-messages`
 *   action, or a `malformed` notice when its data does not decode; every other response is
 *   consumed by the service's command correlation and is not a reducer input.
 */
export interface PiOutputLineReading {
  readonly output: PiOutput | null;
  readonly input: HelmStateInput | null;
}

/** Read one Pi stdout line. The caller strips the LF and an optional CR. Never throws. */
export function readPiOutputLine(line: string): PiOutputLineReading {
  let output: PiOutput;
  try {
    output = decodePiOutputLine(line);
  } catch {
    return { output: null, input: malformedPiLine(rawTypeOfLine(line)) };
  }
  if (output.type !== "response") return { output, input: { kind: "pi", event: output } };
  if (!output.success) return { output, input: null };
  try {
    if (output.command === "get_state") {
      const { sessionFile: _privatePath, ...state } = decodePiSessionState(output.data);
      return { output, input: { kind: "action", action: { type: "hydrate-state", state } } };
    }
    if (output.command === "get_messages") {
      return {
        output,
        input: {
          kind: "action",
          action: { type: "hydrate-messages", messages: decodePiMessagesData(output.data) },
        },
      };
    }
  } catch {
    return { output, input: malformedPiLine("response") };
  }
  return { output, input: null };
}

function malformedPiLine(rawType: string | null): HelmStateInput {
  return {
    kind: "action",
    action: { type: "notice", notice: { kind: "unknown-pi-event", reason: "malformed", rawType } },
  };
}

function rawTypeOfLine(line: string): string | null {
  try {
    const parsed: unknown = JSON.parse(line);
    const type =
      parsed !== null && typeof parsed === "object"
        ? (parsed as { type?: unknown }).type
        : undefined;
    return typeof type === "string" ? type.slice(0, HELM_RAW_TYPE_MAX_CHARS) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------------------------
//
// Rules:
//
// - Message keys are `m<ordinal>`, minted from `nextMessageOrdinal`: never from wall clock or
//   randomness. Pi 0.87.1 emits `entry_appended` for custom, context-edit, compaction and cache
//   entries only, never for the message entries it persists at `message_end`
//   (`agent-session.ts` message persistence), and `get_messages` carries no entry ids. No Pi record
//   therefore yields a stable id for a displayed message, and `entry_appended` changes no state.
// - Part keys are `messageKey:contentIndex`.
// - `message_start` appends and opens a message; `message_update` edits the open assistant message;
//   `message_end` replaces the open message of the same role authoritatively (parts included), or
//   appends when none is open. Deltas are provisional (`final: false`); `text_end`, `thinking_end`
//   and `toolcall_end` replace their part.
// - A `toolResult` message whose `toolCallId` names a held tool part is joined into it and never
//   becomes a message; an unmatched one stays a message.
// - Tool status only advances: pending → running → completed | error. The joined `toolResult`
//   message is authoritative for the final status and result.
// - An assistant message that ends `aborted` or `error` moves its pending and running tool parts
//   to `error` with an `interruption`; `ended` closes the open message as `aborted` and does the
//   same for every pending or running tool part. Nothing is left streaming or running after Pi
//   is gone.
// - Every string the reducer copies into a bounded field is cut to that field's wire bound, so the
//   held state always encodes as a snapshot.
// - `agent_start` → running; `agent_settled` → idle. `agent_end` does not change the connection;
//   one that will retry marks the failed message `willRetry`.
// - Unrecognized records and records whose target is missing append an `unknown-pi-event` notice.
//   Known records with nothing to render (`turn_*`, `entry_appended`, `setStatus`, `setWidget`,
//   `setTitle`, `set_editor_text`) change no state.

export function reduceHelm(state: HelmState, input: HelmStateInput): HelmState {
  return input.kind === "pi"
    ? reducePiEvent(state, input.event)
    : reduceAction(state, input.action);
}

function reducePiEvent(state: HelmState, event: PiEvent): HelmState {
  switch (event.type) {
    case "agent_start":
      return patch(state, { connection: "running" });
    case "agent_settled":
      return patch(event.aborted === true ? cancelAnnouncedRetry(state) : state, {
        connection: "idle",
      });
    case "agent_end": {
      // Pi will retry the failed message; `auto_retry_start` follows once its post-run steps end.
      const failed = lastAssistant(state);
      if (!event.willRetry || failed?.stopReason !== "error" || failed.retry !== undefined)
        return state;
      const next = freeze({ ...failed, willRetry: true as const });
      return patch(state, { messages: replaceMessage(state.messages, failed.key, next) });
    }
    case "turn_start":
    case "turn_end":
    case "entry_appended":
      return state;
    case "message_start":
      return messageStart(state, event.message);
    case "message_update":
      return messageUpdate(state, event.usage, event.assistantMessageEvent);
    case "message_end":
      return messageEnd(state, event.message);
    case "tool_execution_start":
      return executionTool(state, event, (part) =>
        freeze({
          ...part,
          status: advance(part.status, "running"),
          ...(event.args === undefined ? {} : { args: frozenJson(event.args) }),
        }),
      );
    case "tool_execution_update":
      return executionTool(state, event, (part) =>
        freeze({
          ...part,
          status: advance(part.status, "running"),
          ...(event.partialResult === undefined
            ? {}
            : { partialResult: frozenJson(event.partialResult) }),
        }),
      );
    case "tool_execution_end":
      return executionTool(withoutPreviewTypeErrors(state, event.toolCallId), event, (part) =>
        freeze({
          ...part,
          status: advance(part.status, event.isError ? "error" : "completed"),
          ...(event.result === undefined ? {} : { result: frozenJson(event.result) }),
        }),
      );
    case "queue_update":
      return patch(state, {
        queue: freeze({
          steering: freeze([...event.steering]),
          followUp: freeze([...event.followUp]),
          host: state.queue.host,
        }),
      });
    case "session_info_changed":
      // Before `hydrate-state` no session id is held; the next hydration carries the name.
      return state.session === null
        ? state
        : patch(state, {
            session: freeze({
              id: state.session.id,
              ...(event.name === undefined ? {} : { name: event.name }),
            }),
          });
    case "thinking_level_changed":
      // Before `hydrate-state` no model is held; the next hydration carries the level.
      return state.model === null
        ? state
        : patch(state, { model: freeze({ ...state.model, thinking: event.level }) });
    case "compaction_start":
      return withNotice(state, { kind: "compaction", reason: event.reason, outcome: "started" });
    case "compaction_end":
      return withNotice(state, {
        kind: "compaction",
        reason: event.reason,
        ...(event.result !== undefined
          ? { outcome: "completed" as const, tokensBefore: event.result.tokensBefore }
          : event.aborted
            ? { outcome: "aborted" as const }
            : { outcome: "failed" as const }),
        ...(event.errorMessage === undefined ? {} : { errorMessage: event.errorMessage }),
      });
    case "auto_retry_start": {
      const failed = lastAssistant(state);
      if (failed?.stopReason !== "error") return unmapped(state, "unmatched", event.type);
      return withAssistant(state, failed, {
        attempt: event.attempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
      });
    }
    case "auto_retry_end": {
      // A failure with no attempt after the scheduled retry: Pi cancelled it during the wait.
      const last = lastAssistant(state);
      if (event.success) return state;
      if (last?.retry === undefined) return cancelAnnouncedRetry(state);
      if (last.retry.outcome !== undefined) return state;
      return withAssistant(state, last, { ...last.retry, outcome: "cancelled" });
    }
    case "summarization_retry_scheduled":
      return withNotice(state, {
        kind: "retry",
        source: "summarization",
        outcome: "scheduled",
        attempt: event.attempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        errorMessage: event.errorMessage,
      });
    case "summarization_retry_attempt_start":
      return withNotice(state, { kind: "retry", source: event.source, outcome: "attempting" });
    case "summarization_retry_finished":
      return withNotice(state, { kind: "retry", source: "summarization", outcome: "finished" });
    case "extension_ui_request":
      return extensionUi(state, event);
    case "extension_error":
      return withNotice(state, {
        kind: "extension-error",
        extensionPath: event.extensionPath,
        event: event.event,
        error: event.error,
      });
    case "unknown":
      return unmapped(state, "unrecognized", event.rawType);
  }
}

function extensionUi(
  state: HelmState,
  event: Extract<PiEvent, { type: "extension_ui_request" }>,
): HelmState {
  switch (event.method) {
    case "select":
    case "confirm":
    case "input":
    case "editor": {
      const request = freeze(
        event.method === "select"
          ? { ...event, options: freeze([...event.options]) }
          : { ...event },
      );
      const held = state.pendingUi.findIndex((item) => item.id === event.id);
      return patch(state, {
        pendingUi: freeze(
          held === -1
            ? [...state.pendingUi, request]
            : state.pendingUi.map((item, index) => (index === held ? request : item)),
        ),
      });
    }
    case "notify":
      return withNotice(state, {
        kind: "notify",
        level: event.notifyType ?? "info",
        message: event.message,
      });
    case "setStatus":
    case "setWidget":
    case "setTitle":
      return withNotice(state, {
        kind: "extension-ui-unsupported",
        method: event.method,
        requestId: event.id,
      });
    case "set_editor_text":
      return withNotice(
        patch(state, { editorRequest: freeze({ id: event.id, text: event.text }) }),
        { kind: "editor-text-request", requestId: event.id, text: event.text },
      );
  }
}

/** Pi's queues cleared, the service's host queue kept (it outlives a Pi child and a rehydration). */
function hostQueueOnly(state: HelmState): HelmQueue {
  return state.queue.host.length === 0
    ? initialHelmState.queue
    : freeze({
        steering: initialHelmState.queue.steering,
        followUp: initialHelmState.queue.followUp,
        host: state.queue.host,
      });
}

function reduceAction(state: HelmState, action: HelmActionV1): HelmState {
  switch (action.type) {
    case "app-request-opened":
      return patch(state, {
        appRequests: freeze([
          ...state.appRequests.filter((open) => open.requestId !== action.request.requestId),
          frozenJson(action.request),
        ]),
      });
    case "app-request-closed":
      return patch(state, {
        appRequests: freeze(
          state.appRequests.filter((open) => open.requestId !== action.requestId),
        ),
      });
    case "question-opened":
      return patch(state, {
        openQuestions: freeze([
          ...state.openQuestions.filter(
            (question) => question.questionId !== action.question.questionId,
          ),
          frozenJson(action.question),
        ]),
      });
    case "question-resolved":
      return patch(state, {
        openQuestions: freeze(
          state.openQuestions.filter((question) => question.questionId !== action.questionId),
        ),
      });
    case "preview-type-errors": {
      const others = state.previewTypeErrors.filter(
        (entry) => entry.toolCallId !== action.toolCallId,
      );
      if (action.count === 0 && others.length === state.previewTypeErrors.length) return state;
      return patch(state, {
        previewTypeErrors: freeze(
          action.count === 0
            ? others
            : [...others, freeze({ toolCallId: action.toolCallId, count: action.count })],
        ),
      });
    }
    case "starting":
      return patch(state, { connection: "starting" });
    case "started":
      return patch(state, { connection: "idle" });
    case "karst-key-switch":
      if (action.phase === "switching" && state.connection === "idle")
        return patch(state, { connection: "running" });
      if (action.phase === "ended" && state.connection === "running")
        return patch(state, { connection: "idle" });
      return state;
    case "ended":
      return withNotice(
        patch(state, {
          connection: "ended",
          messages: interruptAll(closeOpenMessage(state)),
          // Pi's queues end with Pi; the host queue is the service's and outlives it.
          queue: hostQueueOnly(state),
          pendingUi: initialHelmState.pendingUi,
          editorRequest: null,
          openMessageKey: null,
          classifierTurn: null,
          previewTypeErrors: initialHelmState.previewTypeErrors,
        }),
        {
          kind: "session-ended",
          exitCode: action.exitCode,
          signal: action.signal,
          ...(action.diagnostic === undefined
            ? {}
            : { diagnostic: frozenJson(action.diagnostic) as typeof action.diagnostic }),
        },
      );
    case "attachment":
      return patch(state, { attachment: action.attachment });
    case "hydrate-state": {
      const data = action.state;
      return patch(state, {
        session: freeze({
          id: data.sessionId,
          ...(data.sessionName === undefined ? {} : { name: data.sessionName }),
        }),
        model:
          data.model === undefined
            ? null
            : freeze({
                provider: data.model.provider,
                id: data.model.id,
                ...(data.model.api === undefined ? {} : { api: data.model.api }),
                thinking: data.thinkingLevel,
              }),
      });
    }
    case "hydrate-messages": {
      const open = openMessage(state);
      // get_messages describes this conversation but omits live nested result bodies.
      const previous = state.messages.flatMap((message) =>
        "parts" in message ? message.parts.filter((part) => part.kind === "tool") : [],
      );
      let next = patch(state, { messages: freeze([]), openMessageKey: null });
      for (const message of action.messages) next = appendOrJoin(next, message, previous);
      return open === null
        ? next
        : patch(next, { messages: freeze([...next.messages, open]), openMessageKey: open.key });
    }
    case "replace-conversation": {
      const data = action.state;
      let next = patch(state, {
        connection: "idle",
        session: freeze({
          id: data.sessionId,
          ...(data.sessionName === undefined ? {} : { name: data.sessionName }),
        }),
        model:
          data.model === undefined
            ? null
            : freeze({
                provider: data.model.provider,
                id: data.model.id,
                ...(data.model.api === undefined ? {} : { api: data.model.api }),
                thinking: data.thinkingLevel,
              }),
        contextToken: action.contextToken,
        contextReady: true,
        tree: frozenJson(action.tree),
        messages: freeze([]),
        queue: hostQueueOnly(state),
        pendingUi: initialHelmState.pendingUi,
        editorRequest: action.editorRequest === undefined ? null : frozenJson(action.editorRequest),
        openMessageKey: null,
        nextSteps: initialHelmState.nextSteps,
        // Another conversation's or branch's count; the service asks again.
        contextUsage: null,
        previewTypeErrors: initialHelmState.previewTypeErrors,
      });
      for (const message of action.messages) next = appendOrJoin(next, message);
      return next;
    }
    case "context-invalidated":
      return patch(state, { contextReady: false });
    case "tree-updated":
      return state.session?.id === action.sessionId
        ? patch(state, { tree: frozenJson(action.tree) })
        : state;
    case "dialog-resolved": {
      const request = state.pendingUi.find((item) => item.id === action.requestId);
      if (request === undefined) return state;
      const next = patch(state, {
        pendingUi: freeze(state.pendingUi.filter((item) => item !== request)),
      });
      return action.outcome === "cancelled" || action.outcome === "timed-out"
        ? withNotice(next, {
            kind: action.outcome === "cancelled" ? "dialog-cancelled" : "dialog-timed-out",
            requestId: request.id,
            method: request.method,
            title: request.title.slice(0, HELM_MESSAGE_MAX_CHARS),
          })
        : next;
    }
    case "editor-text-dismissed":
      return state.editorRequest?.id === action.requestId
        ? patch(state, { editorRequest: null })
        : state;
    case "classifier-turn":
      return patch(state, {
        classifierTurn: action.turn === null ? null : frozenJson(action.turn),
        // A classifier turn replaces the ideas the last Pi turn left.
        ...(action.turn === null ? {} : { nextSteps: initialHelmState.nextSteps }),
      });
    case "classifier-waiting":
      return patch(state, {
        classifierWaiting: action.waiting === null ? null : frozenJson(action.waiting),
      });
    case "host-queue-updated":
      return patch(state, {
        queue: freeze({ ...state.queue, host: freeze([...action.messages]) }),
      });
    case "programs-updated":
      return patch(state, { programs: freeze([...action.programIds]) });
    case "route-updated":
      return patch(state, {
        route: freeze({
          requested: action.requested,
          effective: action.effective,
          ...(action.fixed === true ? { fixed: true as const } : {}),
        }),
      });
    case "next-steps-updated":
      return patch(state, { nextSteps: frozenJson(action.nextSteps) });
    case "context-usage-updated":
      return patch(state, {
        contextUsage: action.usage === null ? null : frozenJson(action.usage),
      });
    // A stream fact for clients that wait on the service's turns; the panel shows nothing of it.
    case "continuation":
      return state;
    case "notice":
      return withNotice(state, frozenJson(action.notice) as HelmNotice);
  }
}

// ---------------------------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------------------------

function messageStart(state: HelmState, message: PiMessage): HelmState {
  if (message.role === "toolResult" && findTool(state.messages, message.toolCallId) !== null) {
    return joinToolResult(state, message);
  }
  const { key, state: minted } = mint(state);
  return patch(minted, {
    messages: freeze([...minted.messages, convert(key, message, message.role !== "assistant", [])]),
    openMessageKey: key,
  });
}

function messageEnd(state: HelmState, message: PiMessage): HelmState {
  if (message.role === "toolResult" && findTool(state.messages, message.toolCallId) !== null) {
    return joinToolResult(state, message);
  }
  const open = openMessage(state);
  if (
    open !== null &&
    open.role === roleOf(message) &&
    (message.role !== "toolResult" ||
      (open.role === "toolResult" && open.toolCallId === message.toolCallId))
  ) {
    const parts = "parts" in open ? open.parts : [];
    return patch(state, {
      messages: replaceMessage(state.messages, open.key, convert(open.key, message, true, parts)),
      openMessageKey: null,
    });
  }
  return appendOrJoin(state, message);
}

/** Join a matched `toolResult`, otherwise append the message under a fresh key. Does not open it. */
function appendOrJoin(
  state: HelmState,
  message: PiMessage,
  previous: readonly HelmPart[] = [],
): HelmState {
  if (message.role === "toolResult" && findTool(state.messages, message.toolCallId) !== null) {
    return joinToolResult(state, message);
  }
  const { key, state: minted } = mint(state);
  return patch(minted, {
    messages: freeze([...minted.messages, convert(key, message, true, previous)]),
  });
}

function joinToolResult(
  state: HelmState,
  message: Extract<PiMessage, { role: "toolResult" }>,
): HelmState {
  // The joined result is authoritative: it replaces an earlier interruption.
  return updateTool(
    state,
    message.toolCallId,
    "message_end",
    ({ interruption: _interrupted, ...part }) =>
      freeze({
        ...part,
        status: message.isError ? "error" : "completed",
        result: frozenJson({
          content: message.content as unknown as JsonValue,
          ...(message.details === undefined ? {} : { details: message.details }),
        }),
        ...(message.nestedCalls === undefined
          ? {}
          : {
              nestedCalls: restoreNestedCalls(part, message.nestedCalls),
              nestedCallsComplete: message.nestedCalls.complete,
            }),
      }),
  );
}

function messageUpdate(
  state: HelmState,
  usage: PiUsage,
  update: PiAssistantMessageEvent,
): HelmState {
  if (update.type === "unknown")
    return unmapped(state, "unrecognized", `assistantMessageEvent.${update.rawType}`);
  const open = openMessage(state);
  if (open === null || open.role !== "assistant")
    return unmapped(state, "unmatched", "message_update");
  const withUsage: HelmAssistantMessage = freeze({ ...open, usage: frozenJson(usage) });
  const commit = (message: HelmAssistantMessage) =>
    patch(state, { messages: replaceMessage(state.messages, open.key, message) });
  const edit = (
    index: number,
    next: (part: HelmPart | undefined, key: HelmPartKey) => HelmPart | null,
  ) => {
    const key = partKey(open.key, index);
    const current = open.parts.find((part) => part.key === key);
    const replacement = next(current, key);
    if (replacement === null)
      return unmapped(state, "unmatched", `assistantMessageEvent.${update.type}`);
    return commit(freeze({ ...withUsage, parts: setPart(open.parts, replacement) }));
  };
  switch (update.type) {
    case "start":
      return commit(withUsage);
    case "done":
    case "error":
      return commit(freeze({ ...withUsage, stopReason: update.reason }));
    case "text_start":
      return edit(update.contentIndex, (part, key) =>
        part === undefined || part.kind === "text"
          ? freeze({ kind: "text", key, text: "", final: false })
          : null,
      );
    case "text_delta":
      return edit(update.contentIndex, (part, key) =>
        part === undefined
          ? freeze({ kind: "text", key, text: update.delta, final: false })
          : part.kind === "text"
            ? freeze({ ...part, text: part.text + update.delta, final: false })
            : null,
      );
    case "text_end":
      return edit(update.contentIndex, (part, key) =>
        part === undefined || part.kind === "text"
          ? freeze({ kind: "text", key, text: update.content, final: true })
          : null,
      );
    case "thinking_start":
      return edit(update.contentIndex, (part, key) =>
        part === undefined || part.kind === "thinking"
          ? freeze({ kind: "thinking", key, text: "", redacted: false, final: false })
          : null,
      );
    case "thinking_delta":
      return edit(update.contentIndex, (part, key) =>
        part === undefined
          ? freeze({ kind: "thinking", key, text: update.delta, redacted: false, final: false })
          : part.kind === "thinking"
            ? freeze({ ...part, text: part.text + update.delta, final: false })
            : null,
      );
    case "thinking_end":
      return edit(update.contentIndex, (part, key) =>
        part === undefined || part.kind === "thinking"
          ? freeze({
              kind: "thinking",
              key,
              text: update.content,
              redacted: part?.redacted ?? false,
              final: true,
            })
          : null,
      );
    case "toolcall_start":
      return edit(update.contentIndex, (part, key) =>
        part === undefined || (part.kind === "tool" && part.toolCallId === update.id)
          ? freeze({
              kind: "tool",
              key,
              toolCallId: update.id,
              toolName: update.toolName,
              status: part?.status ?? "pending",
              argsText: "",
            })
          : null,
      );
    case "toolcall_delta":
      return edit(update.contentIndex, (part) => {
        if (part?.kind !== "tool") return null;
        const next = freeze({ ...part, argsText: part.argsText + update.delta });
        carryStreamedArgs(part, next, update.delta);
        return next;
      });
    case "toolcall_end":
      return edit(update.contentIndex, (part, key) =>
        part === undefined || part.kind === "tool"
          ? toolPart(key, update.toolCall, part?.kind === "tool" ? part : undefined)
          : null,
      );
  }
}

function roleOf(message: PiMessage): HelmMessage["role"] {
  switch (message.role) {
    case "branchSummary":
    case "compactionSummary":
      return "summary";
    default:
      return message.role;
  }
}

/** A Pi message in its held shape. `previous` parts keep tool progress across a replacement. */
function convert(
  key: string,
  message: PiMessage,
  final: boolean,
  previous: readonly HelmPart[],
): HelmMessage {
  switch (message.role) {
    case "user":
      return freeze({
        role: "user",
        key,
        timestamp: message.timestamp,
        parts: partsOf(key, message.content, final, previous),
      });
    case "assistant": {
      const parts = partsOf(key, message.content, final, previous);
      const interruption = final ? messageInterruption(message.stopReason) : undefined;
      return freeze({
        role: "assistant",
        key,
        timestamp: message.timestamp,
        parts: interruption === undefined ? parts : interruptTools(parts, interruption),
        provider: message.provider,
        model: message.model,
        stopReason: message.stopReason,
        ...(message.errorMessage === undefined ? {} : { errorMessage: message.errorMessage }),
        usage: frozenJson(message.usage),
      });
    }
    case "toolResult":
      return freeze({
        role: "toolResult",
        key,
        timestamp: message.timestamp,
        parts: partsOf(key, message.content, final, previous),
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        isError: message.isError,
        ...(message.details === undefined ? {} : { details: frozenJson(message.details) }),
      });
    case "custom":
      return freeze({
        role: "custom",
        key,
        timestamp: message.timestamp,
        parts: partsOf(key, message.content, final, previous),
        customType: message.customType,
        display: message.display,
        ...(message.details === undefined ? {} : { details: frozenJson(message.details) }),
      });
    case "branchSummary":
    case "compactionSummary":
      return freeze({
        role: "summary",
        key,
        timestamp: message.timestamp,
        source: message.role === "branchSummary" ? "branch" : "compaction",
        summary: message.summary,
      });
    case "other":
      return freeze({
        role: "other",
        key,
        rawRole: message.rawRole,
        ...(message.timestamp === undefined ? {} : { timestamp: message.timestamp }),
      });
  }
}

function partsOf(
  key: string,
  content: readonly PiContentBlock[],
  final: boolean,
  previous: readonly HelmPart[],
): readonly HelmPart[] {
  return freeze(
    content.map((block, index): HelmPart => {
      const partKeyValue = partKey(key, index);
      switch (block.type) {
        case "text":
          return freeze({ kind: "text", key: partKeyValue, text: block.text, final });
        case "thinking":
          return freeze({
            kind: "thinking",
            key: partKeyValue,
            text: block.thinking,
            redacted: block.redacted ?? false,
            final,
          });
        case "image":
          return freeze({ kind: "image", key: partKeyValue, mimeType: block.mimeType });
        case "toolCall": {
          const prior = previous.find(
            (part): part is HelmToolPart => part.kind === "tool" && part.toolCallId === block.id,
          );
          return toolPart(partKeyValue, block, prior);
        }
        case "unknown":
          return freeze({ kind: "unknown", key: partKeyValue, rawType: block.rawType });
      }
    }),
  );
}

/** A tool part from a complete `toolCall` block, keeping status, results and streamed text of `prior`. */
function toolPart(
  key: HelmPartKey,
  block: PiToolCallBlock,
  prior: HelmToolPart | undefined,
): HelmToolPart {
  return freeze({
    ...prior,
    kind: "tool",
    key,
    toolCallId: block.id,
    toolName: block.name,
    status: prior?.status ?? "pending",
    argsText: prior?.argsText ?? "",
    args: frozenJson(block.arguments),
    ...(prior?.partialResult === undefined ? {} : { partialResult: prior.partialResult }),
    ...(prior?.result === undefined ? {} : { result: prior.result }),
    ...(prior?.interruption === undefined ? {} : { interruption: prior.interruption }),
  });
}

function messageInterruption(stopReason: PiStopReason): HelmToolInterruption | undefined {
  return stopReason === "aborted"
    ? "message-aborted"
    : stopReason === "error"
      ? "message-error"
      : undefined;
}

/** Pending and running tool parts become `error` with `interruption`; others are unchanged. */
function interruptTools(
  parts: readonly HelmPart[],
  interruption: HelmToolInterruption,
): readonly HelmPart[] {
  return freeze(
    parts.map((part) => (part.kind === "tool" ? interruptTool(part, interruption) : part)),
  );
}

function interruptTool<T extends HelmToolCall>(part: T, interruption: HelmToolInterruption): T {
  return freeze({
    ...part,
    ...(STATUS_RANK[part.status] < STATUS_RANK.error
      ? { status: "error" as const, interruption }
      : {}),
    ...(part.nestedCalls === undefined
      ? {}
      : {
          nestedCalls: freeze(part.nestedCalls.map((child) => interruptTool(child, interruption))),
        }),
  });
}

/** Every message's pending and running tool parts, interrupted by the session ending. */
function interruptAll(messages: readonly HelmMessage[]): readonly HelmMessage[] {
  return freeze(
    messages.map((message) => {
      if (!("parts" in message)) return message;
      const parts = interruptTools(message.parts, "session-ended");
      return parts === message.parts ? message : freeze({ ...message, parts });
    }),
  );
}

/**
 * The id prefix of an editor request that gives back a rewound or forked user message's text, as
 * against one a Pi extension sent (`set_editor_text`).
 */
export const RESTORED_TEXT_ID_PREFIX = "transition-";

/** Whether `request` gives back a rewound or forked user message's text. */
export function isRestoredText(request: { readonly id: string }): boolean {
  return request.id.startsWith(RESTORED_TEXT_ID_PREFIX);
}

/** Why an open message closed as `aborted` when Pi exited, rather than from an abort signal. */
export const PI_EXITED_MID_MESSAGE = "Pi exited before this message finished";

/**
 * The messages with the open message closed: its streamed parts final and, for an assistant
 * message still `pending`, `stopReason: "aborted"` with an `errorMessage` naming why.
 */
function closeOpenMessage(state: HelmState): readonly HelmMessage[] {
  const open = openMessage(state);
  if (open === null || !("parts" in open)) return state.messages;
  const parts = freeze(
    open.parts.map((part) =>
      (part.kind === "text" || part.kind === "thinking") && !part.final
        ? freeze({ ...part, final: true })
        : part,
    ),
  );
  const closed: HelmMessage =
    open.role === "assistant" && open.stopReason === "pending"
      ? freeze({
          ...open,
          parts,
          stopReason: "aborted",
          errorMessage: open.errorMessage ?? PI_EXITED_MID_MESSAGE,
        })
      : freeze({ ...open, parts });
  return replaceMessage(state.messages, open.key, closed);
}

// ---------------------------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------------------------

const STATUS_RANK: Readonly<Record<HelmToolStatus, number>> = {
  pending: 0,
  running: 1,
  completed: 2,
  error: 2,
  unfinished: 2,
};

function advance(current: HelmToolStatus, next: HelmToolStatus): HelmToolStatus {
  if (current === "unfinished" && (next === "completed" || next === "error")) return next;
  return STATUS_RANK[next] > STATUS_RANK[current] ? next : current;
}

function hasTool(part: HelmToolCall, id: string): boolean {
  return part.toolCallId === id || (part.nestedCalls?.some((child) => hasTool(child, id)) ?? false);
}

function mapTool<T extends HelmToolCall>(
  part: T,
  id: string,
  update: (part: HelmToolCall) => HelmToolCall,
): T {
  // Updates return a replacement, including intentional removal of an interruption.
  if (part.toolCallId === id) return update(part) as T;
  return part.nestedCalls === undefined
    ? part
    : freeze({
        ...part,
        nestedCalls: freeze(part.nestedCalls.map((child) => mapTool(child, id, update))),
      });
}

/** The call's result ends its preview's type-error note. */
function withoutPreviewTypeErrors(state: HelmState, toolCallId: string): HelmState {
  const kept = state.previewTypeErrors.filter((entry) => entry.toolCallId !== toolCallId);
  return kept.length === state.previewTypeErrors.length
    ? state
    : patch(state, { previewTypeErrors: freeze(kept) });
}

function executionTool(
  state: HelmState,
  event: Extract<
    PiEvent,
    { type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end" }
  >,
  update: (part: HelmToolCall) => HelmToolCall,
): HelmState {
  if (event.parentToolCallId === undefined)
    return updateTool(state, event.toolCallId, event.type, update);
  // Nested execution has no assistant toolCall block. It belongs only to the actual caller.
  return updateTool(state, event.parentToolCallId, event.type, (parent) => {
    const held = parent.nestedCalls ?? [];
    const prior = held.find((child) => child.toolCallId === event.toolCallId);
    const child: HelmNestedToolCall =
      prior ??
      freeze({
        parentToolCallId: event.parentToolCallId!,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        status: "pending",
        argsText: "",
      });
    const next = freeze({ ...child, ...update(child) });
    return freeze({
      ...parent,
      nestedCalls: freeze(
        prior === undefined ? [...held, next] : held.map((item) => (item === prior ? next : item)),
      ),
    });
  });
}

function restoreNestedCalls(
  parent: HelmToolCall,
  summary: PiNestedToolCalls,
): readonly HelmNestedToolCall[] {
  let restored = parent;
  for (const call of summary.calls) {
    // Pi generates descendant IDs as <callerId>/<ordinal>, including deeper nested callers.
    const parentId = call.id.slice(0, call.id.lastIndexOf("/"));
    if (!hasTool(restored, parentId)) continue;
    restored = mapTool(restored, parentId, (caller) => {
      const children = caller.nestedCalls ?? [];
      const prior = children.find((child) => child.toolCallId === call.id);
      const { interruption: _interruption, ...retained } = prior ?? {};
      const child: HelmNestedToolCall = freeze({
        ...retained,
        toolCallId: call.id,
        parentToolCallId: parentId,
        toolName: call.name,
        // A bounded summary may precede a late child end; retain known terminal status.
        status:
          call.status === "ok"
            ? "completed"
            : call.status === "error"
              ? "error"
              : prior?.status === "completed" || prior?.status === "error"
                ? prior.status
                : "unfinished",
        ...(call.status === "unfinished" && prior?.interruption !== undefined
          ? { interruption: prior.interruption }
          : {}),
        argsText: prior?.argsText ?? "",
        ...(call.arguments === undefined ? {} : { args: frozenJson(call.arguments) }),
        ...(prior?.result === undefined ? { summaryOnly: true } : {}),
        ...(call.argumentsBytes === undefined ? {} : { argumentsBytes: call.argumentsBytes }),
        ...(call.durationMs === undefined ? {} : { durationMs: call.durationMs }),
        ...(call.error === undefined ? {} : { error: call.error }),
      });
      return freeze({
        ...caller,
        nestedCalls: freeze(
          prior === undefined
            ? [...children, child]
            : children.map((item) => (item === prior ? child : item)),
        ),
      });
    });
  }
  return restored.nestedCalls ?? freeze([]);
}

/** The latest tool part with `toolCallId`, searched from the newest message. */
function findTool(
  messages: readonly HelmMessage[],
  toolCallId: string,
): { message: number; part: number } | null {
  for (let message = messages.length - 1; message >= 0; message -= 1) {
    const held = messages[message] as HelmMessage;
    if (!("parts" in held)) continue;
    for (let part = held.parts.length - 1; part >= 0; part -= 1) {
      const candidate = held.parts[part] as HelmPart;
      if (candidate.kind === "tool" && hasTool(candidate, toolCallId)) return { message, part };
    }
  }
  return null;
}

function updateTool(
  state: HelmState,
  toolCallId: string,
  rawType: string,
  update: (part: HelmToolCall) => HelmToolCall,
): HelmState {
  const found = findTool(state.messages, toolCallId);
  if (found === null) return unmapped(state, "unmatched", rawType);
  const message = state.messages[found.message] as Extract<
    HelmMessage,
    { parts: readonly HelmPart[] }
  >;
  const parts = freeze(
    message.parts.map((part, index) =>
      index === found.part ? mapTool(part as HelmToolPart, toolCallId, update) : part,
    ),
  );
  return patch(state, {
    messages: freeze(
      state.messages.map((item, index) =>
        index === found.message ? freeze({ ...message, parts }) : item,
      ),
    ),
  });
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function patch(state: HelmState, changes: Partial<HelmState>): HelmState {
  return freeze({ ...state, ...changes });
}

function mint(state: HelmState): { readonly key: string; readonly state: HelmState } {
  return {
    key: `m${String(state.nextMessageOrdinal)}`,
    state: patch(state, { nextMessageOrdinal: state.nextMessageOrdinal + 1 }),
  };
}

function partKey(messageKey: string, contentIndex: number): HelmPartKey {
  return `${messageKey}:${contentIndex}`;
}

function openMessage(state: HelmState): HelmMessage | null {
  return state.openMessageKey === null
    ? null
    : (state.messages.find((message) => message.key === state.openMessageKey) ?? null);
}

function lastAssistant(state: HelmState): HelmAssistantMessage | undefined {
  for (let index = state.messages.length - 1; index >= 0; index -= 1) {
    const message = state.messages[index]!;
    if (message.role === "assistant") return message;
  }
  return undefined;
}

/**
 * A Stop before Pi scheduled the retry its run end announced: Pi sends a failed `auto_retry_end`
 * after a retried attempt, else only `agent_settled` `aborted`.
 */
function cancelAnnouncedRetry(state: HelmState): HelmState {
  const last = lastAssistant(state);
  if (last?.willRetry !== true || last.retry !== undefined) return state;
  const next = freeze({ ...last, willRetry: "cancelled" as const });
  return patch(state, { messages: replaceMessage(state.messages, last.key, next) });
}

function withAssistant(
  state: HelmState,
  message: HelmAssistantMessage,
  retry: HelmAssistantRetry,
): HelmState {
  const next = freeze({ ...message, retry: freeze(retry) });
  return patch(state, { messages: replaceMessage(state.messages, message.key, next) });
}

function replaceMessage(
  messages: readonly HelmMessage[],
  key: string,
  next: HelmMessage,
): readonly HelmMessage[] {
  return freeze(messages.map((message) => (message.key === key ? next : message)));
}

/** Parts stay ordered by content index. */
function setPart(parts: readonly HelmPart[], next: HelmPart): readonly HelmPart[] {
  const index = (part: HelmPart) => Number(part.key.slice(part.key.lastIndexOf(":") + 1));
  const kept = parts.filter((part) => part.key !== next.key);
  return freeze([...kept, next].sort((left, right) => index(left) - index(right)));
}

function withNotice(state: HelmState, notice: HelmNotice): HelmState {
  const notices = [...state.notices, freeze(notice)];
  return patch(state, {
    notices: freeze(notices.slice(Math.max(0, notices.length - HELM_NOTICES_MAX))),
  });
}

function unmapped(
  state: HelmState,
  reason: "unrecognized" | "unmatched",
  rawType: string,
): HelmState {
  return withNotice(state, {
    kind: "unknown-pi-event",
    reason,
    rawType: rawType.slice(0, HELM_RAW_TYPE_MAX_CHARS),
  });
}

function freeze<T>(value: T): T {
  return Object.freeze(value);
}

/** A deeply frozen structural copy, so held state never aliases a caller's input. */
function frozenJson<T extends JsonValue | object>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value))
    return freeze(value.map((item: JsonValue) => frozenJson(item))) as unknown as T;
  return freeze(
    Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, frozenJson(item as JsonValue)]),
    ),
  ) as T;
}

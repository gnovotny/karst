// Wire protocol v1 between the project service and Helm.
//
// Two decoding regimes share one set of record shapes:
//
// - Pi stdout (pinned `@earendil-works/pi-coding-agent` 0.87.1, `JsonAgentSessionEvent` and
//   `rpc-types.ts`) is decoded LENIENTLY: extra fields are dropped, an unrecognized event, content
//   block, message role or stream-delta type maps to an `unknown`/`other` variant carrying the raw
//   type, and only the fields the reducer and panel use are kept. A recognized record whose kept
//   fields are missing or mistyped is refused with a TypeError; the caller surfaces it as a notice.
// - Everything crossing the browser boundary (commands in; snapshot, event and action records out)
//   is decoded EXACTLY: closed unions, exact key sets, bounded identifiers.
//
// Framework-free: the service and the panel both import this module. Its one dependency is the
// neutral program package's page-context codec, which decodes a message's `pageContext`, besides
// framework-free contract modules (`ask_questions` questions, history rows).

import {
  PAGE_CONTEXT_COMMAND_BODY_MAX_BYTES,
  PAGE_CONTEXT_MAX_BYTES,
  PageContextErrorV1,
  decodePageContextV1,
  decodeSourceOccurrenceV1,
  type PageContextSnapshotV1,
  type SourceOccurrenceV1,
} from "@karst/atlas";
import {
  NODE_PICKS_MAX,
  NODE_PICK_ID_MAX_CHARS,
  NODE_PICK_KIND_MAX_CHARS,
  NODE_PICK_NAME_MAX_CHARS,
} from "./chat-pick";
import {
  HELM_REFERENCES_MAX,
  isCatalogExportName,
  isProjectRelativePath,
  isReferenceSpelling,
  spellingCount,
  type HelmReferenceV1,
} from "./chat-references";
import { withoutHostBlocks } from "./classifier-context-block";
import { KARST_RETRY_CUSTOM_TYPE } from "./karst-provider";
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeMisfitV1,
  HistoryShapeRenameAnswerV1,
  HistoryShapeRenameQuestionV1,
} from "@karst/authoring-surface/project-history-contract";
// The shape codec imports nothing at runtime, so the project browser bundle stays census-clean.
import {
  parseHistoryShapeMisfitsV1,
  parseHistoryShapePrefilledChoicesV1,
  parseHistoryShapeRenameAnswersV1,
  parseHistoryShapeRenameQuestionsV1,
} from "@karst/authoring-surface/project-history-shape";
import {
  ownAskQuestionsV1,
  type AskQuestionV1,
} from "@karst/authoring-surface/ask-questions-contract";
import {
  APP_RELEASES_V1,
  APP_REQUEST_CLOSE_REASONS_V1,
  APP_REQUEST_KINDS_V1,
  APP_UNAVAILABLE_V1,
  APP_VISIBILITIES_V1,
  APP_ACT_MAX_STEPS,
  APP_INTENT_MAX_CHARS,
  isAppSiteRouteV1,
  ownAppSettleV1,
  ownAppStepResultsV1,
  ownAppStepsV1,
  type AppReleaseV1,
  type AppRequestCloseReasonV1,
  type AppRequestKindV1,
  type AppSettlePendingV1,
  type AppStepResultV1,
  type AppStepV1,
  type AppUnavailableV1,
  type AppVisibilityV1,
} from "@karst/authoring-surface/app-tools-contract";
import {
  ownDatabaseCleanupResultV1,
  type DatabaseCleanupResultV1,
} from "@karst/authoring-surface/database-cleanup-contract";
import type {
  HelmAssistantRetry,
  HelmMessage,
  HelmNestedToolCall,
  HelmPart,
  HelmState,
} from "./state";

// ---------------------------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------------------------

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
export type JsonObject = { readonly [key: string]: JsonValue };

/** Nesting bound for opaque JSON payloads (tool arguments, results, details, response data). */
export const HELM_JSON_MAX_DEPTH = 64;
/** Bound for identifier-like strings: ids, tool and model names, record types. */
export const HELM_IDENTIFIER_MAX_CHARS = 1024;
/**
 * Bound for the raw type carried by an `unknown` variant. Longer Pi types are truncated; an empty
 * Pi type is carried as the empty string.
 */
export const HELM_RAW_TYPE_MAX_CHARS = 128;
/**
 * Bound for diagnostic messages, Pi error texts in command responses, and text the reducer copies
 * into a bounded notice field (a dialog title). The service and reducer cut to it before encoding.
 */
export const HELM_MESSAGE_MAX_CHARS = 4096;
/**
 * Largest stream `contentIndex`. A part key is `messageKey:contentIndex` with at most nine index
 * digits; a Pi record with a larger index is refused as malformed.
 */
export const HELM_CONTENT_INDEX_MAX = 999_999_999;

// ---------------------------------------------------------------------------------------------
// Pi RPC output shapes (the kept subset)
// ---------------------------------------------------------------------------------------------

export type PiThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type PiStopReason =
  | "pending"
  | "stop"
  | "length"
  | "toolUse"
  | "error"
  | "aborted"
  | "deferred";
export type PiCompactionReason = "manual" | "threshold" | "overflow";

export interface PiUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly totalTokens: number;
  readonly cost: { readonly total: number };
}

export interface PiTextBlock {
  readonly type: "text";
  readonly text: string;
}
export interface PiThinkingBlock {
  readonly type: "thinking";
  readonly thinking: string;
  readonly redacted?: boolean;
}
export interface PiToolCallBlock {
  readonly type: "toolCall";
  readonly id: string;
  readonly name: string;
  readonly arguments: JsonValue;
}
/** Image block. The base64 `data` is not kept: the chat renders a placeholder only. */
export interface PiImageBlock {
  readonly type: "image";
  readonly mimeType: string;
}
export interface PiUnknownBlock {
  readonly type: "unknown";
  readonly rawType: string;
}
export type PiContentBlock =
  | PiTextBlock
  | PiThinkingBlock
  | PiToolCallBlock
  | PiImageBlock
  | PiUnknownBlock;

/** A Pi user message. String content is normalized to one text block. */
export interface PiUserMessage {
  readonly role: "user";
  readonly content: readonly PiContentBlock[];
  readonly timestamp: number;
}
export interface PiAssistantMessage {
  readonly role: "assistant";
  readonly content: readonly PiContentBlock[];
  readonly provider: string;
  readonly model: string;
  readonly usage: PiUsage;
  readonly stopReason: PiStopReason;
  readonly errorMessage?: string;
  readonly timestamp: number;
}
export interface PiToolResultMessage {
  readonly role: "toolResult";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly content: readonly PiContentBlock[];
  readonly details?: JsonValue;
  readonly nestedCalls?: PiNestedToolCalls;
  readonly isError: boolean;
  readonly timestamp: number;
}
/** Pi 1.5.0 persists metadata only; child result bodies are available only from live events. */
export interface PiNestedToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments?: JsonObject;
  readonly argumentsBytes?: number;
  readonly status: "ok" | "error" | "unfinished";
  readonly durationMs?: number;
  readonly error?: string;
}
export interface PiNestedToolCalls {
  readonly calls: readonly PiNestedToolCall[];
  readonly complete: boolean;
}
export interface PiCustomMessage {
  readonly role: "custom";
  readonly customType: string;
  readonly content: readonly PiContentBlock[];
  readonly display: boolean;
  /**
   * Kept only for `karst-classifier` (the classifier turn record), `karst-continuation` (an
   * automatic continuation) and `karst-turn-end` (a run's turn ends); other extensions' details stay
   * in Pi.
   */
  readonly details?: JsonValue;
  readonly timestamp: number;
}
export interface PiBranchSummaryMessage {
  readonly role: "branchSummary";
  readonly summary: string;
  readonly timestamp: number;
}
export interface PiCompactionSummaryMessage {
  readonly role: "compactionSummary";
  readonly summary: string;
  readonly tokensBefore: number;
  readonly timestamp: number;
}
/** Any other Pi role (`system`, `bashExecution`, a future role), kept visible by its raw role. */
export interface PiOtherMessage {
  readonly role: "other";
  readonly rawRole: string;
  readonly timestamp?: number;
}
export type PiMessage =
  | PiUserMessage
  | PiAssistantMessage
  | PiToolResultMessage
  | PiCustomMessage
  | PiBranchSummaryMessage
  | PiCompactionSummaryMessage
  | PiOtherMessage;

/** `message_update.assistantMessageEvent` on the wire (delta-only; `partial` is never sent). */
export type PiAssistantMessageEvent =
  | { readonly type: "start" }
  | { readonly type: "text_start"; readonly contentIndex: number }
  | { readonly type: "text_delta"; readonly contentIndex: number; readonly delta: string }
  | { readonly type: "text_end"; readonly contentIndex: number; readonly content: string }
  | { readonly type: "thinking_start"; readonly contentIndex: number }
  | { readonly type: "thinking_delta"; readonly contentIndex: number; readonly delta: string }
  | { readonly type: "thinking_end"; readonly contentIndex: number; readonly content: string }
  | {
      readonly type: "toolcall_start";
      readonly contentIndex: number;
      readonly id: string;
      readonly toolName: string;
    }
  | { readonly type: "toolcall_delta"; readonly contentIndex: number; readonly delta: string }
  | {
      readonly type: "toolcall_end";
      readonly contentIndex: number;
      readonly toolCall: PiToolCallBlock;
    }
  | { readonly type: "done"; readonly reason: PiStopReason }
  | { readonly type: "error"; readonly reason: PiStopReason }
  | { readonly type: "unknown"; readonly rawType: string };

export type PiDialogMethod = "select" | "confirm" | "input" | "editor";

/** Blocking extension dialogs. Pi waits for an `extension_ui_response` with the same `id`. */
export type PiExtensionDialogRequest =
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "select";
      readonly title: string;
      readonly options: readonly string[];
      readonly timeout?: number;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "confirm";
      readonly title: string;
      readonly message: string;
      readonly timeout?: number;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "input";
      readonly title: string;
      readonly placeholder?: string;
      readonly timeout?: number;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "editor";
      readonly title: string;
      readonly prefill?: string;
    };

/** Fire-and-forget extension UI records. No response is sent. */
export type PiExtensionNotification =
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "notify";
      readonly message: string;
      readonly notifyType?: "info" | "warning" | "error";
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "setStatus";
      readonly statusKey: string;
      readonly statusText?: string;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "setWidget";
      readonly widgetKey: string;
      readonly widgetLines?: readonly string[];
      readonly widgetPlacement?: "aboveEditor" | "belowEditor";
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "setTitle";
      readonly title: string;
    }
  | {
      readonly type: "extension_ui_request";
      readonly id: string;
      readonly method: "set_editor_text";
      readonly text: string;
    };

export type PiExtensionUiRequest = PiExtensionDialogRequest | PiExtensionNotification;

/** Session events Pi writes to stdout in RPC mode, in their kept shape. */
export type PiEvent =
  | { readonly type: "agent_start" }
  | { readonly type: "agent_end"; readonly willRetry: boolean }
  /** `aborted` is Pi's report that a Stop ended the run, including during its post-run steps. */
  | { readonly type: "agent_settled"; readonly aborted?: boolean }
  | { readonly type: "turn_start" }
  | { readonly type: "turn_end" }
  | { readonly type: "message_start"; readonly message: PiMessage }
  | {
      readonly type: "message_update";
      readonly usage: PiUsage;
      readonly assistantMessageEvent: PiAssistantMessageEvent;
    }
  | { readonly type: "message_end"; readonly message: PiMessage }
  | {
      readonly type: "tool_execution_start";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly args?: JsonValue;
      readonly parentToolCallId?: string;
    }
  | {
      readonly type: "tool_execution_update";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly partialResult?: JsonValue;
      readonly parentToolCallId?: string;
    }
  | {
      readonly type: "tool_execution_end";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly result?: JsonValue;
      readonly isError: boolean;
      readonly parentToolCallId?: string;
    }
  | {
      readonly type: "queue_update";
      readonly steering: readonly string[];
      readonly followUp: readonly string[];
    }
  | {
      readonly type: "entry_appended";
      readonly entry: {
        readonly id: string;
        readonly type: string;
        readonly parentId: string | null;
      };
    }
  | { readonly type: "session_info_changed"; readonly name?: string }
  | { readonly type: "thinking_level_changed"; readonly level: PiThinkingLevel }
  | { readonly type: "compaction_start"; readonly reason: PiCompactionReason }
  | {
      readonly type: "compaction_end";
      readonly reason: PiCompactionReason;
      readonly result?: { readonly summary: string; readonly tokensBefore: number };
      readonly aborted: boolean;
      readonly willRetry: boolean;
      readonly errorMessage?: string;
    }
  | {
      readonly type: "auto_retry_start";
      readonly attempt: number;
      readonly maxAttempts: number;
      readonly delayMs: number;
      readonly errorMessage: string;
    }
  | {
      readonly type: "auto_retry_end";
      readonly success: boolean;
      readonly attempt: number;
      readonly finalError?: string;
    }
  | {
      readonly type: "summarization_retry_scheduled";
      readonly attempt: number;
      readonly maxAttempts: number;
      readonly delayMs: number;
      readonly errorMessage: string;
    }
  | {
      readonly type: "summarization_retry_attempt_start";
      readonly source: "compaction" | "branchSummary";
    }
  | { readonly type: "summarization_retry_finished" }
  | PiExtensionUiRequest
  | {
      readonly type: "extension_error";
      readonly extensionPath: string;
      readonly event: string;
      readonly error: string;
    }
  | { readonly type: "unknown"; readonly rawType: string };

export type PiEventType = PiEvent["type"];

/** A correlated RPC response. `data` is kept as opaque JSON; see the typed data decoders below. */
export type PiResponse =
  | {
      readonly type: "response";
      readonly id?: string;
      readonly command: string;
      readonly success: true;
      readonly data?: JsonValue;
    }
  | {
      readonly type: "response";
      readonly id?: string;
      readonly command: string;
      readonly success: false;
      readonly error: string;
    };

export type PiOutput = PiEvent | PiResponse;

/** `get_state` response data, kept subset. */
export interface PiSessionState {
  /** `api`: Pi's model API (`anthropic-messages`, ...), which decides how its requests travel. */
  readonly model?: { readonly provider: string; readonly id: string; readonly api?: string };
  readonly thinkingLevel: PiThinkingLevel;
  readonly isStreaming: boolean;
  readonly isCompacting: boolean;
  readonly sessionId: string;
  readonly sessionName?: string;
  readonly sessionFile?: string;
}
export type HelmBrowserSessionStateV1 = Omit<PiSessionState, "sessionFile">;

/** Projected from Pi's nested get_tree response. File paths and opaque entry payloads stay in the service. */
export interface HelmTreeEntryV1 {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly timestamp: string;
  readonly label?: string;
  readonly role?: string;
  readonly preview?: string;
  /** A message entry's Pi `message.timestamp` (ms): the transcript message it renders as carries the same value. */
  readonly messageTimestamp?: number;
  /** A `karst-revision` custom entry's accepted revision: the latest when the next user message was sent. */
  readonly acceptedRevisionId?: string;
  /**
   * A `karst-web-search` custom entry's sources, at most `HELM_WEB_SOURCES_MAX`, `http:` and
   * `https:` URLs only; present exactly when `webSourcesReply` is.
   */
  readonly webSources?: readonly HelmWebSourceV1[];
  /** The Pi `message.timestamp` (ms) of the assistant reply whose search found `webSources`. */
  readonly webSourcesReply?: number;
}

/** One web search source of a reply, as its Sources row links it. */
export interface HelmWebSourceV1 {
  readonly url: string;
  readonly title?: string;
}

export const HELM_WEB_SOURCES_MAX = 20;
export const HELM_WEB_SOURCE_URL_MAX_CHARS = 2_048;
export const HELM_WEB_SOURCE_TITLE_MAX_CHARS = 300;

export interface HelmTreeV1 {
  readonly leafId: string | null;
  readonly entries: readonly HelmTreeEntryV1[];
}

/** A possibly partial get_entries projection; parent and leaf may precede `since`. */
export interface HelmEntriesV1 {
  readonly leafId: string | null;
  readonly entries: readonly HelmTreeEntryV1[];
}

/** The browser commands a conversation's policy can refuse (KST_CONVERSATION_COMMAND_REFUSED). */
export const HELM_REFUSABLE_COMMANDS = Object.freeze([
  "fork",
  "set_session_name",
  "navigate_tree",
  "confirm_operation",
  "answer_preview",
  "classifier_route",
] as const);
export type HelmRefusableCommandV1 = (typeof HELM_REFUSABLE_COMMANDS)[number];

/** What a client needs of a conversation's policy: the commands it refuses. */
export interface HelmConversationPolicyV1 {
  readonly refusedCommands: readonly HelmRefusableCommandV1[];
}

export interface HelmSessionRowV1 {
  readonly id: string;
  readonly name?: string;
  readonly preview: string;
  readonly created: string | null;
  readonly modified: string | null;
  readonly parentSessionId?: string;
  readonly active: boolean;
  readonly persisted: boolean;
  readonly busy?: boolean;
  readonly inUse?: boolean;
  readonly interrupted?: boolean;
  /** The conversation's policy: panel controls follow it, never the owner. */
  readonly policy: HelmConversationPolicyV1;
  /** The row's instruction options, sorted; present only when they are not the project's. */
  readonly instructionSet?: readonly string[];
  /**
   * Present for a program conversation: the project-owned
   * conversation of one program. Opening it uses that program's restricted profile.
   */
  readonly owner?: HelmSessionOwnerV1;
}

export type HelmSessionOwnerV1 =
  | { readonly kind: "program"; readonly programId: string }
  /** An application chat; `name` is the application-chosen name, absent when unnamed. */
  | { readonly kind: "application"; readonly name?: string };

/**
 * Working state an open could not read and moved aside (saved chats, drafts and call records, Helm
 * run markers, provider session claims); the list names each, across restarts, until a new Helm chat.
 */
export interface HelmSessionSetAsideV1 {
  /** What was moved, as a sentence subject ("Saved chats"). */
  readonly label: string;
  /** The folder it was moved to, relative to the project root. */
  readonly folder: string;
  /** Why it could not be read. */
  readonly reason: string;
}

/** Bound of a set-aside label, folder path and reason. */
export const HELM_SET_ASIDE_MAX_CHARS = 1024;
/** Bound of the set-aside folders a list names (the newest). */
export const HELM_SET_ASIDE_MAX_ROWS = 16;

export interface HelmSessionListV1 {
  readonly sessions: readonly HelmSessionRowV1[];
  /** Oldest set-aside first; absent when there are none. */
  readonly setAside?: readonly HelmSessionSetAsideV1[];
}

// ---------------------------------------------------------------------------------------------
// automatic continuation records
// ---------------------------------------------------------------------------------------------

/** The Pi custom message type that starts an automatic continuation turn. */
export const HELM_CONTINUATION_CUSTOM_TYPE = "karst-continuation" as const;
/** Automatic continuations after one person's message. */
export const HELM_CONTINUATION_LIMIT = 3 as const;
/**
 * Why a turn continued: open tasks in its plan, a next step it named but did not take, a save
 * that left `/` as the starter's placeholder page, an answer that said the request is not done, or
 * a call Karst's argument guards stopped (KST_TOOL_ARGUMENT_WHITESPACE_STALL,
 * KST_TOOL_ARGUMENT_REPEATED_TOKEN), which ended the turn.
 */
export const HELM_CONTINUATION_KINDS = Object.freeze([
  "plan",
  "next-step",
  "home-page",
  "unfinished",
  "stopped-call",
] as const);
export type HelmContinuationKindV1 = (typeof HELM_CONTINUATION_KINDS)[number];

/** `details` of a `karst-continuation` custom message. */
export interface HelmContinuationDetailsV1 {
  readonly v: 1;
  readonly kind: HelmContinuationKindV1;
  /** Always true: the record starts an agent turn. */
  readonly triggerTurn: true;
  /** This continuation's number, from 1. */
  readonly count: number;
  /** The most continuations of its kind this request can still reach; at most 3. */
  readonly limit: number;
}

/**
 * Exact decode of a `karst-continuation` record's `details`. The panel renders a record that fails
 * it as a plain custom message, and it starts no activity turn.
 */
export function ownHelmContinuationDetailsV1(value: unknown): HelmContinuationDetailsV1 {
  const at = "Continuation details";
  const source = record(value, at, "pi", ["v", "kind", "triggerTurn", "count", "limit"]);
  if (source.v !== 1) fail(`${at}.v`, "must be 1");
  const kind = oneOf(source.kind, HELM_CONTINUATION_KINDS, `${at}.kind`);
  if (flag(source.triggerTurn, `${at}.triggerTurn`) !== true)
    fail(`${at}.triggerTurn`, "must be true");
  const limit = count(source.limit, `${at}.limit`);
  const current = count(source.count, `${at}.count`);
  if (limit < 1 || limit > HELM_CONTINUATION_LIMIT) fail(`${at}.limit`, "is out of range");
  if (current < 1 || current > limit) fail(`${at}.count`, "is out of range");
  return { v: 1, kind, triggerTurn: true, count: current, limit };
}

/**
 * Why a continuation did not start: its error acknowledgement (any other is `start-failed`), or
 * `policy-changed` when the chat's instructions or policy changed before its admission.
 */
export const HELM_CONTINUATION_START_ERRORS = Object.freeze([
  "no-model",
  "no-auth",
  "start-failed",
  "policy-changed",
] as const);
export type HelmContinuationStartErrorV1 = (typeof HELM_CONTINUATION_START_ERRORS)[number];

// ---------------------------------------------------------------------------------------------
// agent turn ends
// ---------------------------------------------------------------------------------------------

/**
 * The Pi custom message type that records when an agent run's turns ended: Karst's Pi extension
 * appends one when Pi settles, outside model context. Pi stamps an assistant message when it starts
 * streaming and keeps no end time, so this is the only end a reloaded transcript has.
 */
export const HELM_TURN_END_CUSTOM_TYPE = "karst-turn-end" as const;

/**
 * The hidden, empty custom message with which the service re-runs a request that ran out of its
 * Karst key's limit on the next key, or was refused an output cap the key can afford a lower one
 * of (`karst_retry`). It follows the failed reply and renders as nothing; the reply after it is
 * the re-run's.
 */
export const HELM_KARST_RETRY_CUSTOM_TYPE = KARST_RETRY_CUSTOM_TYPE;

/**
 * The hidden, empty custom message with which the service re-runs a failed request when a person
 * pressed Retry (`retry`, `karst_retry` with `by: "person"`). It follows the failed reply and
 * renders as nothing; the reply after it is the re-run's, in the same turn.
 */
export const HELM_RETRY_CUSTOM_TYPE = "karst-retry" as const;

/** The most reply ends one record carries; the extension keeps the latest. */
export const HELM_TURN_END_REPLIES_MAX = 256;

/** `details` of a `karst-turn-end` custom message: one settled run. */
export interface HelmTurnEndDetailsV2 {
  readonly v: 2;
  /** Epoch ms of the run's first `agent_start`. */
  readonly runStartedAt: number;
  /**
   * Each assistant reply of the run that did not stop `toolUse`, by its message `timestamp`, with
   * the epoch ms its message ended. Such a reply ends its turn when it is the turn's last.
   */
  readonly ends: readonly { readonly reply: number; readonly endedAt: number }[];
}

/** Exact decode of a `karst-turn-end` message's `details`; one that fails it marks no end. */
export function ownHelmTurnEndDetailsV2(value: unknown): HelmTurnEndDetailsV2 {
  const at = "Turn end details";
  const source = record(value, at, "wire", ["v", "runStartedAt", "ends"]);
  if (source.v !== 2) fail(`${at}.v`, "must be 2");
  const ends = list(source.ends, `${at}.ends`, (entry, path) => {
    const end = record(entry, path, "wire", ["reply", "endedAt"]);
    return {
      reply: count(end.reply, `${path}.reply`),
      endedAt: count(end.endedAt, `${path}.endedAt`),
    };
  });
  if (ends.length > HELM_TURN_END_REPLIES_MAX)
    fail(`${at}.ends`, `must hold at most ${String(HELM_TURN_END_REPLIES_MAX)} entries`);
  return { v: 2, runStartedAt: count(source.runStartedAt, `${at}.runStartedAt`), ends };
}

// ---------------------------------------------------------------------------------------------
// classifier turns
// ---------------------------------------------------------------------------------------------

/** The Pi custom message type that records one classifier turn in the conversation. */
export const HELM_CLASSIFIER_CUSTOM_TYPE = "karst-classifier" as const;
/** Where a request goes: the agent, the classifier with the agent as fallback, or the classifier alone. */
export const HELM_ROUTES = Object.freeze([
  "agent",
  "classifier-then-agent",
  "classifier-only",
] as const);
export type HelmRouteV1 = (typeof HELM_ROUTES)[number];
/** A route that runs the classifier (the classifier controller). */
export type HelmClassifierRouteV1 = Exclude<HelmRouteV1, "agent">;
export type HelmClassifierModeV1 = "chat" | "generation";
/** What the host did after a recorded turn: nothing more, ask the user, refuse, or hand off to Pi. */
export type HelmClassifierNextV1 = "done" | "pending" | "refused" | "handoff";

export const HELM_CLASSIFIER_MAX_OPTIONS = 64;
/**
 * A recorded request: a chat prompt (32 KiB) or a generation run's request, whose repair form adds
 * the program's current diagnostics. The whole record command stays under 256 KiB.
 */
export const HELM_CLASSIFIER_REQUEST_MAX_CHARS = 64 * 1024;
const CLASSIFIER_SUMMARY_MAX_CHARS = 16 * 1024;
const CLASSIFIER_LABEL_MAX_CHARS = 1024;

export interface HelmClassifierOptionV1 {
  readonly key: string;
  readonly label: string;
}

/** At most this many nodes in a classifier `input` form's definition. */
export const CLASSIFIER_FORM_MAX_NODES = 256;
/** At most this many options on one node: 64, and the `targets` step's "something not listed" beside 64 candidates. */
export const CLASSIFIER_FORM_NODE_MAX_OPTIONS = HELM_CLASSIFIER_MAX_OPTIONS + 1;
/** One node of a classifier `input` form; the catalog's `InputFormNode` as plain data. */
export interface ClassifierInputFormNodeV1 {
  readonly kind:
    | "object"
    | "array"
    | "text"
    | "number"
    | "boolean"
    | "date"
    | "choice"
    | "multi-choice"
    | "constant";
  /** The parent node's index, before this node; -1 for the root (node 0). */
  readonly parent: number;
  readonly name: string;
  readonly required: boolean;
  readonly nullable?: boolean;
  readonly multiline?: boolean;
  readonly withTime?: boolean;
  readonly options: readonly string[];
  readonly optionKinds: readonly string[];
}
/** The catalog's `InputFormDefinition` as plain data; the catalog component consumes it unchanged. */
export interface ClassifierInputFormDefinitionV1 {
  readonly wrapped: boolean;
  readonly nodes: readonly ClassifierInputFormNodeV1[];
}

/** The form a pending classifier question renders as. */
export type ClassifierFormV1 =
  | { readonly kind: "pick"; readonly options: readonly HelmClassifierOptionV1[] }
  | {
      readonly kind: "confirm";
      readonly summary: string;
      readonly approve: string;
      readonly reject: string;
    }
  | {
      readonly kind: "input";
      /**
       * `fields` and `pages`: a new collection's forms. `targets`: the things an edit changes, one
       * switch each. `rows` and `places`: the fields an edit adds to an existing collection, and the
       * places that show them, one switch each.
       */
      readonly step: "fields" | "pages" | "targets" | "rows" | "places";
      readonly definition: ClassifierInputFormDefinitionV1;
      /** Index-free paths, e.g. `fields.*.kind`. */
      readonly labels: readonly { readonly path: string; readonly label: string }[];
      readonly optionLabels: readonly {
        readonly path: string;
        readonly option: string;
        readonly label: string;
      }[];
      readonly values: JsonValue;
    };
export type ClassifierFormKindV1 = ClassifierFormV1["kind"];

/** The user's answer to a pending classifier question: `pick`, `confirm`, `input`, or any form's Cancel. */
export type ClassifierAnswerV1 =
  | { readonly option: string }
  | { readonly confirm: boolean }
  | { readonly value: JsonValue }
  | { readonly cancel: true };

/** At most this many page occurrences per option of {@link HelmClassifierPendingV2.pageTargets}. */
export const HELM_CLASSIFIER_PAGE_TARGET_MAX_OCCURRENCES = 8;

/**
 * One option of a target question and the page occurrences it joined, in the page bases of the
 * snapshot the question was asked with. The panel highlights their current renderings; an option
 * with none rendered stays usable without a highlight.
 */
export interface HelmClassifierPageTargetV1 {
  readonly key: string;
  readonly occurrences: readonly SourceOccurrenceV1[];
}

/** A question the user answers with `classifier_answer`. `state` is the controller's own resume state. */
export interface HelmClassifierPendingV2 {
  readonly question: string;
  readonly form: ClassifierFormV1;
  /** What a form edit could not decide, or why the form is asked again. */
  readonly note?: string;
  /** For a target question asked with page context: the page occurrences of its options. Display only. */
  readonly pageTargets?: readonly HelmClassifierPageTargetV1[];
  readonly state: JsonValue;
}

/** `details` of a `karst-classifier` custom message: one recorded classifier turn. */
export interface HelmClassifierRecordV1 {
  readonly format: 3;
  readonly turnId: string;
  /** Epoch ms when the host began the turn; the record message's `timestamp` is when it ended. */
  readonly startedAt: number;
  readonly mode: HelmClassifierModeV1;
  readonly route: HelmClassifierRouteV1;
  /** What the user asked: the prompt, or the answer's text for an answer. */
  readonly request: string;
  /** Present for an answer: the answered turn and the answer. */
  readonly answer?: { readonly turnId: string; readonly answer: ClassifierAnswerV1 };
  readonly outcome: {
    readonly next: HelmClassifierNextV1;
    readonly summary: string;
    readonly diagnostic?: HelmDiagnosticV1;
  };
  /** Present exactly when `outcome.next` is `pending`. */
  readonly pending?: HelmClassifierPendingV2;
  /** The page context the asking message carried; only with `pending`. */
  readonly pageSnapshotId?: string;
  /** The generation run whose question this is; only that run's classifier turns receive it. */
  readonly runId?: string;
  /**
   * The controller's bounded trace. Kept as JSON here so a trace the panel cannot read never hides
   * the turn or its question; the panel renders it only through `ownHelmClassifierTraceV1`.
   */
  readonly trace: JsonValue;
}

// Classifier turn trace. The controller (`classifier/src/controller.ts`) writes it; the
// panel decodes it exactly and renders the decoded value only. It holds labels, keys of options,
// probabilities and counts: never request or response bodies, headers or the key.

/** A Choice's answer: its option count and its top options (at most 3) with labels and probabilities. */
export interface HelmClassifierTraceChoiceAnswerV1 {
  readonly options: number;
  readonly top: readonly {
    readonly key: string;
    readonly label: string;
    readonly probability: number;
  }[];
}
/** A Noul's answer: the probability of yes. */
export interface HelmClassifierTraceNoulAnswerV1 {
  readonly yes: number;
}

export interface HelmClassifierTraceQuestionV1 {
  readonly id: string;
  /** `kind`, `leftover`, `member`, `placement`, a review group, or the construction id of a slot question. */
  readonly group: string;
  readonly label: string;
  readonly type: "choice" | "noul";
  /** Absent when the question was built but not asked (a split request skipped it). */
  readonly answer?: HelmClassifierTraceChoiceAnswerV1 | HelmClassifierTraceNoulAnswerV1;
  /** Read for the result; false for an answer the chosen branch ignored (a speculative slot). */
  readonly used: boolean;
}

export interface HelmClassifierTraceOptionV1 {
  readonly key: string;
  readonly label: string;
}
/** Why the turn could not finish on its own: a tie, a missing slot or an uncovered part. */
export type HelmClassifierTraceProblemV1 =
  | {
      readonly kind: "tie";
      readonly question: string;
      readonly label: string;
      readonly required: boolean;
      readonly options: readonly HelmClassifierTraceOptionV1[];
    }
  | {
      readonly kind: "missing";
      readonly question: string | null;
      readonly label: string;
      readonly required: boolean;
      readonly options: readonly HelmClassifierTraceOptionV1[];
    }
  | {
      readonly kind: "uncovered";
      readonly label: string;
      readonly code: string;
      readonly reason: string;
    };

/**
 * One review round: the leftover check against the built result and the next-step Choice, with
 * what the round concluded. Optional on the trace.
 * - `unsatisfied`: the part the review named (a span), null for "a part not listed here"; absent
 *   when it found nothing missing.
 * - `added`: construction ids the round added or changed in the fill set.
 * - `verdict`: `done` ("nothing missing"), `continue` (another round), `unsupported`, or a stop:
 *   `round-budget` (rounds exhausted) or `unchanged` (same evidence as the round before); `tie`
 *   (a review answer tied, so the user was asked).
 */
export interface HelmClassifierTraceReviewV1 {
  readonly round: number;
  readonly questions: readonly HelmClassifierTraceQuestionV1[];
  readonly unsatisfied?: string | null;
  readonly added?: readonly string[];
  readonly verdict: "done" | "continue" | "unsupported" | "round-budget" | "unchanged" | "tie";
}

export interface HelmClassifierTraceRequestV1 {
  /** `classifier-spelling`, `classifier-round-1`, `classifier-round-1-membership`, `classifier-round-1-slots…`, `classifier-round-2-placement`, review requests. */
  readonly purpose: string;
  readonly questions: number;
  readonly estimatedTokens: number;
  /** Metered usage; null when the provider gave none. */
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number } | null;
}

/** The fill set's result as the source target answered it. */
export interface HelmClassifierTraceResultV1 {
  readonly status:
    | "saved"
    | "unchanged"
    | "drafted"
    | "refused"
    | "uncertain"
    | "discarded"
    | "confirmation-required";
  readonly templates: readonly { readonly name: string; readonly covered: boolean }[];
  /** Diagnostic codes. */
  readonly diagnostics: readonly string[];
  readonly draft: {
    readonly generation: number;
    readonly dirty: boolean;
    readonly invalidated: boolean;
  };
}

/**
 * `details.trace` of a `karst-classifier` record. A trace over its byte bound keeps only used questions
 * (`truncated`); one still over it keeps only `format`, `outcome`, `selected`, `questionCount` and
 * `truncated`, so every other field is optional.
 */
export interface HelmClassifierTraceV1 {
  readonly format: 1;
  readonly spelling?: {
    readonly enabled: boolean;
    readonly changes: readonly {
      readonly word: string;
      readonly replacement: string;
      readonly reason: "common misspelling" | "only close match" | "chosen";
    }[];
    /** Ambiguous words asked of the classifier. */
    readonly asked: number;
    readonly failed: boolean;
    /** Words kept as typed because the classifier's answer tied. */
    readonly ties: readonly string[];
    /** Why the check was skipped (classifier unavailable). */
    readonly skipped?: string;
  };
  readonly spans?: {
    readonly count: number;
    readonly omitted: number;
    readonly numbers: number;
    readonly dates: number;
  };
  readonly constructions?: readonly { readonly id: string; readonly label: string }[];
  readonly requests?: readonly HelmClassifierTraceRequestV1[];
  readonly questions?: readonly HelmClassifierTraceQuestionV1[];
  /** Every question asked this turn; `questions` may hold fewer. */
  readonly questionCount: number;
  /** Construction ids chosen by membership. */
  readonly selected: readonly string[];
  readonly interpretations?: readonly string[];
  readonly problems?: readonly HelmClassifierTraceProblemV1[];
  readonly reviews?: readonly HelmClassifierTraceReviewV1[];
  readonly placement?:
    | { readonly kind: "entry" }
    | { readonly kind: "component"; readonly path: string; readonly name: string };
  readonly scope?: HelmClassifierTraceScopeV1;
  readonly result?: HelmClassifierTraceResultV1;
  readonly outcome?: HelmClassifierNextV1 | null;
  readonly truncated?: true;
}

/** Scope nodes listed in `HelmClassifierTraceScopeV1.yes`; `yesCount` counts the rest. */
export const HELM_CLASSIFIER_TRACE_SCOPE_YES_MAX = 32;

/**
 * The scope round of an edit turn: whether it was asked,
 * or why not; a graph read that failed, so the turn ran without scope; the scope nodes and the
 * questions asked; the nodes answered yes or unsure; the closure's size; why the turn widened
 * to every candidate; and how a page the request names took its candidates.
 */
export interface HelmClassifierTraceScopeV1 {
  readonly asked: boolean;
  readonly skipped?: "helm-picks" | "program" | "no-nodes" | "over-cap" | "alike";
  /** `replay`: the turn this one resumes ran without the graph, so its replay does too. */
  readonly fallback?: {
    readonly reason: "refused" | "fault" | "basis" | "unavailable" | "replay";
    readonly code?: string;
  };
  readonly nodes: number;
  readonly questions: number;
  readonly yes: readonly string[];
  readonly yesCount: number;
  readonly closure?: number;
  readonly widened?: { readonly reason: string; readonly node?: string };
  /** The named page's closure on the graph, its source traversal without the graph, or that traversal because its route has no graph node. */
  readonly page?: {
    readonly via: "graph" | "source" | "no-route-node";
    readonly widened?: { readonly reason: string; readonly node?: string };
  };
}

/** The running classifier turn shown as progress until its record lands. */
export interface HelmClassifierTurnV1 {
  readonly turnId: string;
  readonly mode: HelmClassifierModeV1;
  /** `selecting-context`: the classifier selects context for a prompt bound for Pi (helpers). */
  readonly stage: "running" | "recording" | "handing-off" | "selecting-context";
}

/**
 * A streamed call whose last painted preview had type errors: `count` KST_TYPE_ERROR rows. Its tool
 * row says so until the call's result.
 */
export interface HelmPreviewTypeErrorsV1 {
  readonly toolCallId: string;
  readonly count: number;
}

/**
 * The classifier question a program conversation's generation run waits on: the
 * run and the record (`turnId`) holding the question. A run's record not named here is closed.
 */
export interface HelmClassifierWaitingV1 {
  readonly runId: string;
  readonly turnId: string;
}

/** The route one turn of an application chat actually takes. */
export type HelmEffectiveRouteV1 = "agent" | "classifier";

/**
 * `HelmState.route`. `requested` is the route the chat follows: the one its application fixed, else
 * its override, else the project route (or its default); the service publishes it again for every
 * shown chat when the project route or the override changes. Null while unknown (route files not
 * read yet, or unreadable at first). `effective` is the route the last chat turn took, null before
 * one and after a refused one.
 * `fixed`: the application set `requested` (`open({ route })`), so the chat refuses a
 * `classifier_route` override; absent otherwise.
 */
export interface HelmConversationRouteV1 {
  readonly requested: HelmRouteV1 | null;
  readonly effective: HelmEffectiveRouteV1 | null;
  readonly fixed?: true;
}

/** One idea for the author's next request: the row's button text and the prompt a click fills in. */
export interface HelmNextStepV1 {
  readonly label: string;
  readonly prompt: string;
}

export const HELM_NEXT_STEPS_MAX = 3;
export const HELM_NEXT_STEP_LABEL_MAX_CHARS = 32;
export const HELM_NEXT_STEP_PROMPT_MAX_CHARS = 200;

/**
 * How full Pi's context is, from its last `get_session_stats` answer. `tokens` is Pi's count of the
 * context it would send now and `contextWindow` its model's window. `autoCompactAt` is the token
 * count past which Pi compacts by itself (`contextWindow - reserveTokens`), `"off"` when its
 * settings turn automatic compaction off, `"unknown"` when the service could not read them.
 */
export interface HelmContextUsageV1 {
  readonly tokens: number;
  readonly contextWindow: number;
  readonly autoCompactAt: number | "off" | "unknown";
}

/**
 * `classifier_route` data: the project route, this session's override and the route it resolves to. An
 * unset project route reads as `agent`.
 */
export interface HelmRouteStateV1 {
  readonly route: HelmRouteV1;
  readonly projectRoute: HelmRouteV1;
  readonly sessionRoute: HelmRouteV1 | null;
}

// ---------------------------------------------------------------------------------------------
// Browser → service commands
// ---------------------------------------------------------------------------------------------

/** The Pi RPC commands the browser may send. Closed: `bash`, `export_html` and the rest are not expressible. */
export const HELM_PI_COMMAND_TYPES = Object.freeze([
  "prompt",
  "steer",
  "follow_up",
  "abort",
  "clear_queue",
  "get_state",
  "get_messages",
  "get_entries",
  "get_available_models",
  "set_model",
  "get_available_thinking_levels",
  "set_thinking_level",
  "compact",
  "get_commands",
  "fork",
  "get_tree",
  "set_session_name",
  "extension_ui_response",
] as const);
/** Panel-level commands the service handles itself. */
export const HELM_PANEL_COMMAND_TYPES = Object.freeze([
  "start",
  "stop",
  "source_list",
  "catalog_components",
  "navigate_tree",
  "dismiss_editor_request",
  "classifier_answer",
  "classifier_route",
  "set_instruction_set",
  "delete_conversation",
  "send",
  "cancel",
  "retry",
  "confirm_operation",
  "answer_preview",
  "app_started",
  "app_step",
  "app_result",
  "app_stop",
] as const);
export const HELM_COMMAND_TYPES = Object.freeze([
  ...HELM_PANEL_COMMAND_TYPES,
  ...HELM_PI_COMMAND_TYPES,
] as const);

export type HelmPiCommandType = (typeof HELM_PI_COMMAND_TYPES)[number];
export type HelmPanelCommandType = (typeof HELM_PANEL_COMMAND_TYPES)[number];
export type HelmCommandType = (typeof HELM_COMMAND_TYPES)[number];

/**
 * An image a message carries to Pi, in Pi's shape: base64 without a `data:` prefix. Only PNG and
 * JPEG, each at most {@link HELM_IMAGE_BASE64_MAX_CHARS} characters, its bytes starting with the
 * format's signature.
 */
export interface HelmImageAttachmentV1 {
  readonly type: "image";
  readonly mimeType: "image/png" | "image/jpeg";
  readonly data: string;
}

/**
 * A UTF-8 text file a message carries: the service keeps it beside the conversation as a
 * `karst-attachments` entry and lists it in the message's `<karst-attachments>` block; Pi never
 * receives its text. `name` is at most {@link HELM_FILE_NAME_MAX_BYTES} UTF-8 bytes.
 */
export interface HelmFileAttachmentV1 {
  readonly name: string;
  readonly text: string;
}

/** Attachments a message carries, images and files together. */
export const HELM_ATTACHMENTS_MAX = 4;
/** Base64 characters an image. */
export const HELM_IMAGE_BASE64_MAX_CHARS = 1_500_000;
/** UTF-8 bytes of each file's `JSON.stringify(text)`, summed over a message's files. */
export const HELM_FILES_MAX_BYTES = 128 * 1024;
/** UTF-8 bytes of a file's name. */
export const HELM_FILE_NAME_MAX_BYTES = 255;

/**
 * Pi RPC commands. `new_session`, `switch_session` and `get_session_stats` are service-internal;
 * the browser cannot send them. A message command's `images` go to Pi as they are.
 */
export type HelmPiCommandV1 =
  | {
      readonly type: "prompt";
      readonly message: string;
      readonly streamingBehavior?: "steer" | "followUp";
      readonly images?: readonly HelmImageAttachmentV1[];
    }
  | {
      readonly type: "steer";
      readonly message: string;
      readonly images?: readonly HelmImageAttachmentV1[];
    }
  | {
      readonly type: "follow_up";
      readonly message: string;
      readonly images?: readonly HelmImageAttachmentV1[];
    }
  | { readonly type: "abort" }
  | { readonly type: "clear_queue" }
  | { readonly type: "get_state" }
  | { readonly type: "get_messages" }
  | { readonly type: "get_entries"; readonly since?: string }
  | { readonly type: "get_available_models" }
  | { readonly type: "set_model"; readonly provider: string; readonly modelId: string }
  | { readonly type: "get_available_thinking_levels" }
  | { readonly type: "set_thinking_level"; readonly level: PiThinkingLevel }
  | { readonly type: "compact"; readonly customInstructions?: string }
  | { readonly type: "get_commands" }
  | { readonly type: "new_session"; readonly parentSession?: string }
  | { readonly type: "switch_session"; readonly sessionPath: string }
  | { readonly type: "get_session_stats" }
  | { readonly type: "fork"; readonly entryId: string }
  | { readonly type: "get_tree" }
  | { readonly type: "set_session_name"; readonly name: string }
  | { readonly type: "extension_ui_response"; readonly id: string; readonly value: string }
  | { readonly type: "extension_ui_response"; readonly id: string; readonly confirmed: boolean }
  | { readonly type: "extension_ui_response"; readonly id: string; readonly cancelled: true };

/**
 * The open classifier `input` form's current values, sent with a chat message: `turnId` names the
 * open question. The service checks only their shape against that form's definition; they may be
 * incomplete. Never sent to Pi.
 */
export interface HelmClassifierFormValuesV1 {
  readonly turnId: string;
  readonly values: JsonValue;
}

/**
 * An application node the person attached to a message: `id` is an
 * `application_read` node id, `kind` the node's kind and `name` its display name. The service lists
 * them in the prompt Pi receives; it does not check that the node exists.
 */
export interface HelmApplicationNodeV1 {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
}

export type { HelmReferenceV1 } from "./chat-references";

/**
 * What a message command (`prompt`, `steer`, `follow_up`, `send`) says of the app in the document
 * that sends it. `appUse: false`: the person turned "Agent can use the app" off, so an app request
 * of the turn this message starts refuses `app-use-off`; absent is on. `noApp: true`: the sending
 * document shows no app (the standalone panel), so it can run no app request and one refuses
 * `app-detached`; a document that shows the app leaves it out. The service removes both before Pi.
 */
export interface HelmMessageAppV1 {
  readonly appUse?: false;
  readonly noApp?: true;
}

/**
 * A browser `prompt`: Pi's, plus the open classifier form's values, the page context captured
 * when it was sent, the application nodes attached to it, the references its spellings name
 * (`chat-references.ts`) and the text files attached to it. The service removes all five before
 * Pi; `images` reach Pi. Images and files together are at most {@link HELM_ATTACHMENTS_MAX}.
 */
export type HelmBrowserPromptCommandV1 = Extract<HelmPiCommandV1, { readonly type: "prompt" }> & {
  readonly classifierForm?: HelmClassifierFormValuesV1;
  readonly pageContext?: PageContextSnapshotV1;
  readonly applicationNodes?: readonly HelmApplicationNodeV1[];
  readonly references?: readonly HelmReferenceV1[];
  readonly files?: readonly HelmFileAttachmentV1[];
} & HelmMessageAppV1;

/**
 * A browser `steer` or `follow_up` with the page context captured when it was sent, the
 * application nodes attached, the references its spellings name and the text files attached. The
 * user's text stays in `message`; the context is never parsed out of prose. The service removes
 * them before Pi; `images` reach Pi.
 */
export type HelmBrowserMessageCommandV1 = Extract<
  HelmPiCommandV1,
  { readonly type: "steer" | "follow_up" }
> & {
  readonly pageContext?: PageContextSnapshotV1;
  readonly applicationNodes?: readonly HelmApplicationNodeV1[];
  readonly references?: readonly HelmReferenceV1[];
  readonly files?: readonly HelmFileAttachmentV1[];
} & HelmMessageAppV1;

export type HelmBrowserPiCommandV1 =
  | Exclude<
      HelmPiCommandV1,
      {
        readonly type:
          | "switch_session"
          | "new_session"
          | "get_session_stats"
          | "prompt"
          | "steer"
          | "follow_up";
      }
    >
  | HelmBrowserPromptCommandV1
  | HelmBrowserMessageCommandV1;

/**
 * The message commands; each may carry `pageContext`, and its body limit is then
 * {@link PAGE_CONTEXT_COMMAND_BODY_MAX_BYTES}. `app_result` carries a snapshot under the same member
 * and limit, and is not a message.
 */
export const HELM_PAGE_CONTEXT_COMMAND_TYPES = Object.freeze([
  "prompt",
  "steer",
  "follow_up",
  "send",
] as const);

/** A release cursor of the project's feed, as the document shell reports the one it installed. */
export interface HelmAppCursorV1 {
  readonly epoch: string;
  readonly seq: number;
}

/**
 * An act's `token` when its call named an observation the host no longer keeps. A document mints
 * 32 hex digits, so no observation's token is this one.
 */
export const APP_UNKNOWN_OBSERVATION_TOKEN = "unknown-observation";

/**
 * An open `app_observe` or `app_act` request (`@karst/authoring-surface/app-tools-contract`), in
 * `HelmState.appRequests` from `app-request-opened` to `app-request-closed`. Every subscriber
 * receives it; only the document whose carrier has `clientId` runs it, once per `requestId`.
 * `route` is the address an `observe` opens first. `cursor` is the release the document waits for
 * before it captures (an `act`: before its first step); without one it does not wait.
 *
 * An `act` carries its `steps` (1..20) and, when the call named a `snapshotId`, `token`: the
 * document's own name for that observation, or {@link APP_UNKNOWN_OBSERVATION_TOKEN} when the host
 * no longer keeps it. A token that is not the document's latest observation's, or none on a list
 * with a handle step, refuses the list `target-stale`.
 */
export interface HelmAppRequestV1 {
  readonly requestId: string;
  readonly clientId: string;
  readonly kind: AppRequestKindV1;
  /** The call's `intent`, as the host kept it (at most `APP_INTENT_MAX_CHARS`). */
  readonly intent: string;
  readonly route?: string;
  readonly cursor?: HelmAppCursorV1;
  readonly token?: string;
  readonly steps?: readonly AppStepV1[];
  /**
   * The conversation's data tools were called since its previous app request: the document reads
   * its queries again before it settles, so it shows those rows without waiting for their live
   * refresh.
   */
  readonly rowsWritten?: true;
  /**
   * A replayed act's recorded step results (`AppRequestV1.recordedSteps`): a step recorded with
   * another outcome than `ok` is not run; the document answers its recorded result, `replayed`.
   */
  readonly recordedSteps?: readonly AppStepResultV1[];
}

/**
 * The target document's answer to an open app request.
 *
 * Captured: `pageContext` is the snapshot (the one member with the large body limit), `token` the
 * document's own name for that observation, and `release` how the document's installed cursor
 * stands to the request's `cursor`. A snapshot of a page without runtime tracking says so itself
 * (`tracking: false`): it holds the route and title.
 *
 * `unavailable`: the document could not capture, and why, as a token the host words.
 *
 * Both carry the document's `visibility` when it answered and the outcomes of the `steps` it ran.
 * A capture also says what only the document knows of how the run ended: `interrupted` when the
 * person's own input in the app ended the run before its next step, and `settled: false` with what
 * was `pending` when the document captured before it settled within its bound.
 */
export type HelmAppResultCommandV1 = {
  readonly type: "app_result";
  readonly requestId: string;
  readonly visibility: AppVisibilityV1;
  readonly steps?: readonly AppStepResultV1[];
} & (
  | {
      readonly token: string;
      readonly release: AppReleaseV1;
      readonly pageContext: PageContextSnapshotV1;
      readonly interrupted?: true;
      readonly settled?: false;
      readonly pending?: readonly AppSettlePendingV1[];
    }
  | { readonly unavailable: AppUnavailableV1 }
);

export type HelmCommandV1 =
  | { readonly type: "start" }
  | { readonly type: "stop" }
  | {
      readonly type: "source_list";
      readonly request: {
        readonly view?: "accepted" | "draft";
        readonly pathPrefix?: string;
        /** Only paths holding this text, folded for case and diacritics. */
        readonly match?: string;
        readonly limit?: number;
        readonly cursor?: string;
      };
    }
  /** The served catalog projection's components ({@link HelmCatalogComponentsV1}). */
  | { readonly type: "catalog_components" }
  | { readonly type: "navigate_tree"; readonly entryId: string }
  | { readonly type: "dismiss_editor_request"; readonly id: string }
  /** Answer the newest recorded classifier turn's pending question. */
  | {
      readonly type: "classifier_answer";
      readonly turnId: string;
      readonly answer: ClassifierAnswerV1;
    }
  /** Read this session's route; with `route`, set (a route) or clear (null) its override first. */
  | { readonly type: "classifier_route"; readonly route?: HelmRouteV1 | null }
  /**
   * A Helm chat no message was sent in takes another selection of instruction options (any order;
   * stored sorted); its Pi, when started, starts again on it. Refused once the chat has a message
   * or a send runs, and for an unknown or repeated option or two options of one group.
   */
  | { readonly type: "set_instruction_set"; readonly instructionSet: readonly string[] }
  /**
   * Delete a Helm or application chat: its Pi stops, its session file and index row go, and every
   * client watching it gets `unavailable` (`session-not-found`). Refused while it works or a
   * terminal holds it, and for a program conversation.
   */
  | { readonly type: "delete_conversation" }
  /**
   * Application API send: a routed `prompt` turn now when idle, else appended to the host queue.
   * With `whileRunning` (and no form values), a running Pi chat turn takes it through Pi's steering
   * or follow-up queue instead; the service decides on arrival. `pageContext`
   * is received once on arrival and goes with the message whichever way it runs, the host
   * queue included. The ok reply carries {@link ConversationSendDataV1}.
   */
  | ({
      readonly type: "send";
      readonly message: string;
      readonly whileRunning?: "steer" | "follow-up";
      readonly classifierForm?: HelmClassifierFormValuesV1;
      readonly pageContext?: PageContextSnapshotV1;
      readonly applicationNodes?: readonly HelmApplicationNodeV1[];
      readonly references?: readonly HelmReferenceV1[];
    } & HelmMessageAppV1)
  /** Application API cancel: abort the running turn and clear the host queue and Pi's queue. */
  | { readonly type: "cancel" }
  /**
   * The person's Retry: Pi re-runs the conversation's failed last request in the same turn, with no
   * new user message (`retry-turn.ts`). Refused while a turn runs or waits, and when the last turn
   * did not end in a provider error.
   */
  | { readonly type: "retry" }
  /**
   * The person confirms an agent's held source change, as `karst confirm` does:
   * `choices` answers each misfit row the confirmation lists, `renames` each rename question.
   * Never sent by the agent. The ok reply carries {@link HelmOperationConfirmationV1}.
   */
  | {
      readonly type: "confirm_operation";
      readonly operationId: string;
      readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
      readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
    }
  /**
   * The person answers the open `preview` question `questionId` of a streamed call of this
   * conversation: `consent` exactly when it asks admission, a choice per listed misfit, an answer
   * per listed rename question. Never sent by the agent. The ok reply is
   * {@link HelmPreviewAnswerV1}; a refusal is KST_PREVIEW_ANSWER_NOT_RECORDED.
   */
  | {
      readonly type: "answer_preview";
      readonly questionId: string;
      readonly consent?: boolean;
      readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
      readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
    }
  /**
   * The target document began the open app request `requestId`. `from` is the address it is on
   * (path, query and hash, cut at 2,048 characters) and `visibility` its `visibilityState`. Sent
   * before anything else, so both are known when a navigation replaces the document. Never sent
   * by the agent, as the two below.
   */
  | {
      readonly type: "app_started";
      readonly requestId: string;
      readonly from: string;
      readonly visibility: AppVisibilityV1;
    }
  /**
   * The target document starts step `index` of the open `act` request; `steps` are the outcomes of
   * the steps before it (`index` of them). Sent before each step and answered before it runs, so
   * the host can name the step a document replaced during it had started. Not published.
   */
  | {
      readonly type: "app_step";
      readonly requestId: string;
      readonly index: number;
      readonly steps: readonly AppStepResultV1[];
    }
  | HelmAppResultCommandV1
  /** The person pressed Stop on the frame around the app: the request ends `stopped-by-user`. */
  | { readonly type: "app_stop"; readonly requestId: string }
  | HelmBrowserPiCommandV1;

/**
 * A `catalog_components` reply: the components the served catalog projection teaches, by export
 * name, in catalog order; one the posture withholds (an auth component with auth off) is absent.
 */
export interface HelmCatalogComponentsV1 {
  readonly components: readonly { readonly name: string; readonly description: string }[];
}

/** At most this many components; a description is cut to {@link HELM_CATALOG_DESCRIPTION_MAX_CHARS}. */
export const HELM_CATALOG_COMPONENTS_MAX = 1024;
export const HELM_CATALOG_DESCRIPTION_MAX_CHARS = 512;

/** An `answer_preview` reply: the answer was recorded into the call and the question closed. */
export interface HelmPreviewAnswerV1 {
  readonly status: "taken";
}

/**
 * A `confirm_operation` reply: the change was saved, still asks (with the confirmation now
 * pending and why), or refused; `unavailable` when nothing pending has that operation id.
 */
export interface HelmOperationConfirmationV1 {
  readonly status: "saved" | "confirmation-required" | "refused" | "uncertain" | "unavailable";
  readonly confirmation?: {
    readonly assessmentId: string;
    readonly reasons: readonly string[];
    readonly misfits?: readonly HistoryShapeMisfitV1[];
    /** The person's earlier choices, keyed by listed misfit ids: a form's starting point. Output only. */
    readonly prefilledChoices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
    readonly renameQuestions?: readonly HistoryShapeRenameQuestionV1[];
    readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
  };
  readonly diagnostics: readonly { readonly code: string; readonly message: string }[];
}

/** `POST /__karst/conversations/<id>/commands` body. `id` is the browser's correlation id. */
export interface HelmCommandRequestV1 {
  readonly id: string;
  readonly command: HelmCommandV1;
  /** Service-incarnation-scoped ordering token. Required by the service for context-sensitive work. */
  readonly expectedContextToken?: string;
}

/**
 * Request body bound: the gateway's existing request limit. A command carrying page
 * context, application nodes or attachments is bounded by it without them, each by its own bound,
 * and the whole request by {@link HELM_COMMAND_BODY_MAX_BYTES}.
 */
export const HELM_COMMAND_MAX_BYTES = 32 * 1024;
/**
 * Each attachment's JSON beside its image data or file text: its keys and punctuation (under 64
 * bytes) and a name at its worst, every byte a control character JSON writes as `\u00XX` (6 bytes).
 */
const HELM_ATTACHMENT_FRAME_MAX_BYTES = 64 + 6 * HELM_FILE_NAME_MAX_BYTES;
/**
 * Bound of any command request body: the 32 KiB limit and the page-context bound, plus four
 * images at their bound, the files' bound and four attachments' frames (names and keys).
 */
export const HELM_COMMAND_BODY_MAX_BYTES =
  PAGE_CONTEXT_COMMAND_BODY_MAX_BYTES +
  HELM_ATTACHMENTS_MAX * HELM_IMAGE_BASE64_MAX_CHARS +
  HELM_FILES_MAX_BYTES +
  HELM_ATTACHMENTS_MAX * HELM_ATTACHMENT_FRAME_MAX_BYTES +
  64;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const PATH_MAX_CHARS = 4096;

export type HelmCommandRefusalReason = "not-allowlisted" | "malformed" | "oversize";

/** A command the service must refuse before anything is written to Pi. Maps to KST_HELM_COMMAND_REFUSED. */
export class HelmCommandRefusalError extends TypeError {
  constructor(
    readonly reason: HelmCommandRefusalReason,
    /** The request id when it was readable, so the refusal can still be correlated. */
    readonly requestId: string | null,
    /** The command type when it was a string (truncated to the raw-type bound). */
    readonly command: string | null,
    detail: string,
  ) {
    super(`helm command refused (${reason}): ${detail}`);
    this.name = "HelmCommandRefusalError";
  }
}

// ---------------------------------------------------------------------------------------------
// Service → browser records
// ---------------------------------------------------------------------------------------------

/**
 * Conversation routes. One events stream per tab carries every subscribed conversation;
 * commands are addressed per conversation with {@link conversationCommandsPathV1}.
 */
export const CONVERSATION_PATHS_V1 = Object.freeze({
  /** `GET`, SSE, one per tab (client id). */
  events: "/__karst/conversations/events",
  /** `POST` {@link ConversationSubscriptionsRequestV1}, keyed by the client id. */
  subscriptions: "/__karst/conversations/subscriptions",
  /** `GET` the catalogue ({@link HelmSessionListV1}); `POST` {@link ConversationCreateRequestV1}. */
  collection: "/__karst/conversations",
} as const);

/**
 * The client's complete subscription set, sent on every events request:
 * `<encodeURIComponent(id)>=<incarnation>.<seq>` resumes that conversation, `<encodeURIComponent(id)>=`
 * asks for a fresh snapshot. Entries are comma-separated. No header means an empty set. On stream
 * open the service replaces the client's subscription set with exactly these ids.
 */
export const CONVERSATION_CURSORS_HEADER = "x-karst-conversation-cursors";

const CONVERSATION_COMMANDS_PREFIX = `${CONVERSATION_PATHS_V1.collection}/`;
const CONVERSATION_COMMANDS_SUFFIX = "/commands";

/** A conversation id: a Pi session id minted by the service. */
export function ownConversationIdV1(value: unknown, at = "conversation id"): string {
  const id = identifier(value, at, 256);
  // `.` and `..` would be collapsed by URL path normalization.
  if (id === "." || id === "..") fail(at, "is not a conversation id");
  // A lone surrogate has no UTF-8 form, so it cannot appear in a path or header.
  try {
    encodeURIComponent(id);
  } catch {
    fail(at, "is not well-formed UTF-16");
  }
  return id;
}

/** `/__karst/conversations/<encodeURIComponent(id)>/commands`. Throws TypeError for an invalid id. */
export function conversationCommandsPathV1(conversationId: string): string {
  return `${CONVERSATION_COMMANDS_PREFIX}${encodeURIComponent(ownConversationIdV1(conversationId))}${CONVERSATION_COMMANDS_SUFFIX}`;
}

/** The conversation id of a canonical commands path, or null when `pathname` is not one. */
export function parseConversationCommandsPathV1(pathname: string): string | null {
  if (
    !pathname.startsWith(CONVERSATION_COMMANDS_PREFIX) ||
    !pathname.endsWith(CONVERSATION_COMMANDS_SUFFIX)
  )
    return null;
  const segment = pathname.slice(
    CONVERSATION_COMMANDS_PREFIX.length,
    pathname.length - CONVERSATION_COMMANDS_SUFFIX.length,
  );
  if (segment === "" || segment.includes("/")) return null;
  try {
    const id = ownConversationIdV1(decodeURIComponent(segment));
    return encodeURIComponent(id) === segment ? id : null;
  } catch {
    return null;
  }
}

/** An attachment id as the service mints it for the `<karst-attachments>` block: 12 hex characters. */
export const HELM_ATTACHMENT_ID_PATTERN = /^[0-9a-f]{12}$/u;

/**
 * `GET`: the image block at content index `index` of the user message whose Pi timestamp is
 * `timestamp`, as stored (`PiImageBlock` and the state carry no bytes).
 */
export function conversationImagePathV1(
  conversationId: string,
  timestamp: number,
  index: number,
): string {
  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0 ||
    !Number.isSafeInteger(index) ||
    index < 0
  )
    throw new TypeError("an image path takes a non-negative integer timestamp and index");
  return `${CONVERSATION_COMMANDS_PREFIX}${encodeURIComponent(ownConversationIdV1(conversationId))}/images/${String(timestamp)}/${String(index)}`;
}

/** `GET`: the text of the file attachment `attachmentId`, from its `karst-attachments` entry. */
export function conversationFilePathV1(conversationId: string, attachmentId: string): string {
  if (!HELM_ATTACHMENT_ID_PATTERN.test(attachmentId))
    throw new TypeError("a file path takes an attachment id");
  return `${CONVERSATION_COMMANDS_PREFIX}${encodeURIComponent(ownConversationIdV1(conversationId))}/files/${attachmentId}`;
}

/** What an attachment read route names. */
export type ConversationAttachmentRequestV1 =
  | { readonly kind: "image"; readonly timestamp: number; readonly index: number }
  | { readonly kind: "file"; readonly attachmentId: string };

const DECIMAL = /^(?:0|[1-9]\d{0,15})$/u;

/**
 * The conversation and the attachment a canonical image or file path names: the id as
 * {@link conversationCommandsPathV1} encodes it, the timestamp and index as decimal safe integers
 * without leading zeros, the attachment id as minted. `invalid` for another path under a
 * conversation's `images/` or `files/`; null for any other path.
 */
export function parseConversationAttachmentPathV1(
  pathname: string,
):
  | { readonly conversationId: string; readonly request: ConversationAttachmentRequestV1 }
  | "invalid"
  | null {
  if (!pathname.startsWith(CONVERSATION_COMMANDS_PREFIX)) return null;
  const segments = pathname.slice(CONVERSATION_COMMANDS_PREFIX.length).split("/");
  if (segments[1] !== "images" && segments[1] !== "files") return null;
  const parsed = attachmentPath(segments);
  return parsed ?? "invalid";
}

function attachmentPath(
  segments: readonly string[],
): { readonly conversationId: string; readonly request: ConversationAttachmentRequestV1 } | null {
  let request: ConversationAttachmentRequestV1;
  if (
    segments.length === 4 &&
    segments[1] === "images" &&
    DECIMAL.test(segments[2]!) &&
    DECIMAL.test(segments[3]!)
  ) {
    const timestamp = Number(segments[2]);
    const index = Number(segments[3]);
    if (!Number.isSafeInteger(timestamp) || !Number.isSafeInteger(index)) return null;
    request = { kind: "image", timestamp, index };
  } else if (
    segments.length === 3 &&
    segments[1] === "files" &&
    HELM_ATTACHMENT_ID_PATTERN.test(segments[2]!)
  ) {
    request = { kind: "file", attachmentId: segments[2]! };
  } else return null;
  const segment = segments[0]!;
  if (segment === "") return null;
  try {
    const conversationId = ownConversationIdV1(decodeURIComponent(segment));
    return encodeURIComponent(conversationId) === segment ? { conversationId, request } : null;
  } catch {
    return null;
  }
}

/** The cursors header value; a null cursor asks for a snapshot. An empty set has no header. */
export function formatConversationCursorsV1(
  cursors: ReadonlyMap<string, HelmCursorV1 | null>,
): string {
  return [...cursors]
    .map(
      ([id, cursor]) =>
        `${encodeURIComponent(ownConversationIdV1(id))}=${cursor === null ? "" : formatHelmEventIdV1(cursor)}`,
    )
    .join(",");
}

/**
 * Exact parse of the cursors header: each id with its cursor, or null for an empty cursor. Throws
 * TypeError for a malformed value or a repeated id.
 */
export function parseConversationCursorsV1(
  value: string,
): ReadonlyMap<string, HelmCursorV1 | null> {
  const cursors = new Map<string, HelmCursorV1 | null>();
  const entries = value.split(",");
  if (entries.length > CONVERSATION_LIST_MAX)
    fail(CONVERSATION_CURSORS_HEADER, `exceeds ${String(CONVERSATION_LIST_MAX)} entries`);
  for (const entry of entries) {
    const parts = entry.split("=");
    if (parts.length !== 2)
      fail(CONVERSATION_CURSORS_HEADER, "entry is not <id>=[<incarnation>.<seq>]");
    const [segment, eventId] = parts as [string, string];
    let id: string;
    try {
      id = ownConversationIdV1(decodeURIComponent(segment));
    } catch {
      fail(CONVERSATION_CURSORS_HEADER, "names an invalid conversation id");
    }
    if (encodeURIComponent(id) !== segment)
      fail(CONVERSATION_CURSORS_HEADER, "conversation id is not canonically encoded");
    if (cursors.has(id)) fail(CONVERSATION_CURSORS_HEADER, "repeats a conversation id");
    cursors.set(id, eventId === "" ? null : parseHelmEventIdV1(eventId));
  }
  return cursors;
}

/** One subscription: without `lastEventId` the service emits a fresh snapshot. */
export interface ConversationSubscribeV1 {
  readonly conversationId: string;
  readonly lastEventId?: string;
}

/** `POST /__karst/conversations/subscriptions` body. */
export interface ConversationSubscriptionsRequestV1 {
  readonly subscribe?: readonly ConversationSubscribeV1[];
  readonly unsubscribe?: readonly string[];
}

/** The client's whole subscription set after the request, or the refusal (`session-not-found` for an unknown id). */
export type ConversationSubscriptionsReplyV1 =
  | { readonly ok: true; readonly subscriptions: readonly string[] }
  | { readonly ok: false; readonly error: HelmDiagnosticV1 };

/** An application chat name is 1..this many UTF-8 bytes. */
export const CONVERSATION_APP_NAME_MAX_BYTES = 128;
/** Application chat instructions are at most this many UTF-8 bytes. */
export const CONVERSATION_APP_INSTRUCTIONS_MAX_BYTES = 8 * 1024;
/** The policy presets an application chat can ask for (the default, development, is the absence of one). */
export const CONVERSATION_APP_POLICIES = ["reduced"] as const;
export type ConversationAppPolicyV1 = (typeof CONVERSATION_APP_POLICIES)[number];

/**
 * `POST /__karst/conversations` body. No kind starts Pi: the conversation's first send or `start`
 * does. `kind: "helm"` creates a Helm conversation (its index row first); `route` sets its
 * route override before it is returned; `instructionSet` lists the instruction options the
 * conversation starts with (omitted: the project's), which change only until its first message. `kind: "app"` opens or creates
 * an application chat: `name` and `conversationId` are mutually exclusive; `route` and
 * `instructions` apply from the next turn. A given `route` fixes the chat's route and an omitted one
 * clears it (the chat then follows its override and the project route); omitted `instructions` keep
 * the stored ones. `policy` names the chat's preset and applies from the next turn; an omitted one
 * clears a stored one (the chat takes the default policy).
 * `kind: "program"` returns a program's conversation, minting and linking it (index row
 * first) without starting Pi when the program has none yet (`handle.conversation`).
 */
export type ConversationCreateRequestV1 =
  | {
      readonly id: string;
      readonly kind: "helm";
      readonly route?: HelmRouteV1;
      readonly instructionSet?: readonly string[];
    }
  | { readonly id: string; readonly kind: "program"; readonly programId: string }
  | {
      readonly id: string;
      readonly kind: "app";
      readonly name?: string;
      readonly conversationId?: string;
      readonly route?: HelmRouteV1;
      readonly instructions?: string;
      readonly policy?: ConversationAppPolicyV1;
    };

/** An ok reply names the conversation; an application chat with a stored name also carries it. */
export type ConversationCreateReplyV1 =
  | { readonly ok: true; readonly conversationId: string; readonly name?: string }
  | { readonly ok: false; readonly error: HelmDiagnosticV1 };

/**
 * The `data` of an ok `send` command response: whether the message waits, in the host queue or in
 * Pi's steering or follow-up queue, rather than having started its own turn.
 */
export interface ConversationSendDataV1 {
  readonly queued: boolean;
}

/** One issue of a refused `{ value }` answer: the answer-relative path and what was expected there. */
export interface ClassifierAnswerIssueV1 {
  readonly path: readonly (string | number)[];
  /** Phrased for the form's "Expected …". */
  readonly expected: string;
}

/**
 * The `data` of an ok `classifier_answer` response whose `{ value }` failed the host's check: no
 * turn started. An accepted answer's response carries no data.
 */
export interface ClassifierAnswerDataV1 {
  readonly accepted: false;
  readonly issues: readonly ClassifierAnswerIssueV1[];
}

/** The `data` of an ok `fork` command response: the new conversation. */
export interface ConversationForkDataV1 {
  readonly conversationId: string;
}

/** Subscription and request lists are bounded by this count. */
export const CONVERSATION_LIST_MAX = 256;

/** A diagnostic as the browser sees it: stable code, fault, message and typed repair. */
export interface HelmDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: { readonly id: string; readonly params: JsonObject };
}

export interface HelmActivityDiagnosticV1 {
  readonly code: string;
  readonly message: string;
  readonly repair?: { readonly id: string; readonly params?: JsonValue };
}

export type HelmCommandResponseV1 =
  | {
      readonly id: string;
      readonly ok: true;
      readonly command: HelmCommandType;
      readonly data?: JsonValue;
    }
  | {
      readonly id: string | null;
      readonly ok: false;
      readonly failure:
        | { readonly kind: "pi"; readonly command: HelmPiCommandType; readonly error: string }
        | { readonly kind: "diagnostic"; readonly diagnostic: HelmDiagnosticV1 };
    };

export type HelmNotice =
  /** One project activity event, summarized by the service (never carries credentials). */
  | {
      readonly kind: "activity";
      readonly activityKind: string;
      readonly level: "info" | "warn" | "error";
      readonly summary: string;
    }
  /** A result reported by one browser, separate from server publication. */
  | {
      readonly kind: "browser-client-state";
      readonly browserClientId: string;
      readonly projectId: string;
      readonly candidateVersionId: string;
      readonly cursor: { readonly epoch: string; readonly seq: number };
      readonly outcome: "installed" | "held";
      readonly runningVersionId?: string;
    }
  | {
      readonly kind: "browser-diagnostic";
      readonly browserClientId: string;
      readonly projectId: string;
      readonly versionId: string;
      readonly publicationRef: string;
      readonly attemptId?: string;
      /** The reporting document's pathname, bounded by the gateway. */
      readonly page?: string;
      readonly params: JsonObject;
      readonly diagnostic: HelmActivityDiagnosticV1;
    }
  | {
      readonly kind: "ui-bootstrap";
      readonly activityKind:
        | "ssr-pending-activation"
        | "ui-bootstrap-failed"
        | "ui-bootstrap-fragment-failed"
        | "ui-bootstrap-handled-error"
        | "ui-bootstrap-recovery";
      readonly attemptId?: string;
      readonly outcome?: string;
      readonly fragmentId?: string;
      readonly boundary?: { readonly declarationSlot: string; readonly siteId: string } | null;
      readonly diagnostic?: HelmActivityDiagnosticV1;
    }
  /** A blocking extension dialog was explicitly cancelled. */
  | {
      readonly kind: "dialog-cancelled";
      readonly requestId: string;
      readonly method: PiDialogMethod;
      readonly title: string;
    }
  | {
      readonly kind: "dialog-timed-out";
      readonly requestId: string;
      readonly method: PiDialogMethod;
      readonly title: string;
    }
  /** Pi requested text for the composer; the panel presents it without replacing an unsent draft. */
  | { readonly kind: "editor-text-request"; readonly requestId: string; readonly text: string }
  /** Pi asked for a UI method the panel does not implement. */
  | {
      readonly kind: "extension-ui-unsupported";
      readonly method: "setStatus" | "setWidget" | "setTitle";
      readonly requestId: string;
    }
  /**
   * A Pi stdout record that could not be applied: an unrecognized type, a recognized one with
   * malformed fields (service decode failure), or a well-formed one whose target the reducer does
   * not hold (`unmatched`: a stream delta with no open assistant message, a tool execution event
   * with no tool part for its `toolCallId`, a delta on a part of another kind).
   */
  | {
      readonly kind: "unknown-pi-event";
      readonly reason: "unrecognized" | "malformed" | "unmatched";
      readonly rawType: string | null;
    }
  /** Pi `compaction_start` (`started`) and `compaction_end` (the other outcomes). */
  | {
      readonly kind: "compaction";
      readonly reason: PiCompactionReason;
      readonly outcome: "started" | "completed" | "aborted" | "failed";
      readonly tokensBefore?: number;
      readonly errorMessage?: string;
    }
  /**
   * Pi `summarization_retry_*`; `auto_retry_*` marks the failed message (`HelmAssistantRetry`).
   * `scheduled` and `finished` records do not name their source, so they carry `summarization`.
   */
  | {
      readonly kind: "retry";
      readonly source: "summarization" | "compaction" | "branchSummary";
      readonly outcome: "scheduled" | "attempting" | "finished";
      readonly attempt?: number;
      readonly maxAttempts?: number;
      readonly delayMs?: number;
      readonly errorMessage?: string;
    }
  /** Pi exited. `diagnostic` (KST_HELM_SESSION_ENDED) is present unless the exit was requested by `stop` or shutdown. */
  | {
      readonly kind: "session-ended";
      readonly exitCode: number | null;
      readonly signal: string | null;
      readonly diagnostic?: HelmDiagnosticV1;
    }
  /** A command was refused (KST_HELM_COMMAND_REFUSED, KST_AGENT_ATTACHMENT_REFUSED `held`, KST_HELM_CLIENT_UNAVAILABLE, KST_HELM_SESSION_ENDED). */
  | {
      readonly kind: "command-refused";
      readonly requestId: string | null;
      readonly diagnostic: HelmDiagnosticV1;
    }
  /** Pi extension `ctx.ui.notify`. */
  | {
      readonly kind: "notify";
      readonly level: "info" | "warning" | "error";
      readonly message: string;
    }
  /** Pi `extension_error`. */
  | {
      readonly kind: "extension-error";
      readonly extensionPath: string;
      readonly event: string;
      readonly error: string;
    };

/** Seqs restart per service incarnation. `Last-Event-ID` is `<incarnation>.<seq>`. */
export interface HelmCursorV1 {
  readonly incarnation: string;
  readonly seq: number;
}

/** The notices ring bound held in `HelmState.notices`; the oldest notice is dropped first. */
export const HELM_NOTICES_MAX = 100;

/**
 * Service-originated reducer inputs. The service applies each action to its
 * own `HelmState` and relays it as an `action` record; the browser applies the same action.
 *
 * - `starting`: the Pi child is being spawned (`connection` → `starting`).
 * - `started`: Pi is up and attached (`connection` → `idle`).
 * - `ended`: Pi exited. `connection` → `ended`; Pi-owned live state (queue, pending dialogs, the
 *   open message) is cleared; a `session-ended` notice is appended. `diagnostic` (KST_HELM_SESSION_ENDED) is
 *   present unless the exit was requested.
 * - `attachment`: the single mutable attachment changed hands.
 * - `hydrate-state`: `get_state` data. Sets `session` and `model`; leaves `connection` alone.
 * - `hydrate-messages`: `get_messages` data. Replaces `messages` with freshly keyed messages; a
 *   message still open (streaming) is kept after them under its key.
 * - `dialog-resolved`: a blocking dialog was answered or cancelled and leaves `pendingUi`;
 *   `cancelled` appends a `dialog-cancelled` notice built from the pending request.
 * - `notice`: append a service notice (activity, command refusal, malformed Pi record, ...).
 */
export type HelmQuestionPlacement = "chat" | "dialog" | "workspace" | { readonly name: string };
/** An `await_program` question: a program form mounted in its placement. */
export interface HelmProgramQuestion {
  readonly kind: "program";
  readonly questionId: string;
  readonly toolCallId: string;
  readonly sessionId: string;
  readonly programId: string;
  /** Canonical server-call codec bytes, so Date props survive snapshots. */
  readonly propsEncoded: string;
  readonly placement: HelmQuestionPlacement;
  /** The generation run that asked (questions from `handle.generate` runs); absent for chat turns. */
  readonly runId?: string;
}
/** An `ask_questions` question: simple choices with no program, always in chat. */
export interface HelmChoicesQuestion {
  readonly kind: "choices";
  readonly questionId: string;
  readonly toolCallId: string;
  readonly sessionId: string;
  readonly questions: readonly AskQuestionV1[];
  readonly placement: "chat";
  readonly runId?: string;
}
/** Subject labels a `preview` question shows at most; `more` counts the rest. */
export const HELM_PREVIEW_QUESTION_LABELS_MAX = 64;
/**
 * The display form of one admission subject (`AdmissionReasonSubjectLabelV1`): an element or
 * binding names its owning declaration (`name`) and accepted site id (`site`); a callable its new
 * edge.
 */
export interface HelmPreviewSubjectLabelV1 {
  readonly kind: "file" | "declaration" | "element" | "binding" | "callable" | "gap";
  readonly path: string;
  readonly name?: string;
  readonly site?: string;
  readonly event?: string;
  readonly edge?: { readonly kind: string; readonly subject: string };
}
/**
 * A streamed call's preview question, on the call's tool row in chat: what its save would ask that
 * the person's answers during the stream have not settled. `questionId` is `<epoch>:<n>`; a newer
 * question of the call replaces it. `admission`: the reasons, labels of the subjects already
 * allowed and of those asked now (each at most 64), `more` asked beyond the labels shown and
 * `total` asked; a consent covers all `total`. `shape`: the rename questions (with earlier answers
 * still offered), or else the misfits (with earlier choices still offered). Typed text never
 * answers it; only `answer_preview` does.
 */
export interface HelmPreviewQuestion {
  readonly kind: "preview";
  readonly questionId: string;
  readonly toolCallId: string;
  readonly sessionId: string;
  readonly placement: "chat";
  readonly admission?: {
    readonly reasons: readonly string[];
    readonly allowed: readonly HelmPreviewSubjectLabelV1[];
    readonly asked: readonly HelmPreviewSubjectLabelV1[];
    readonly more: number;
    readonly total: number;
  };
  readonly shape?:
    | {
        readonly renameQuestions: readonly HistoryShapeRenameQuestionV1[];
        readonly renames: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
      }
    | {
        readonly misfits: readonly HistoryShapeMisfitV1[];
        readonly prefilledChoices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
      };
  /** Never set: a preview question belongs to no generation run. */
  readonly runId?: undefined;
}
/**
 * A `data_update` or `data_remove` call holding rows for the person, on the call's tool row in chat:
 * `hold` is the call's `confirmation-required` result. The call stays open until the person confirms
 * (`confirm_operation`), declines (the question route's `cancel`) or types a message, which
 * declines it with the message as the reply.
 */
export interface HelmRowHoldQuestion {
  readonly kind: "row-hold";
  readonly questionId: string;
  readonly toolCallId: string;
  readonly sessionId: string;
  readonly placement: "chat";
  readonly hold: DatabaseCleanupResultV1;
  /** Never set: a row hold belongs to no generation run. */
  readonly runId?: undefined;
}
export type HelmQuestion =
  | HelmProgramQuestion
  | HelmChoicesQuestion
  | HelmPreviewQuestion
  | HelmRowHoldQuestion;

export function ownHelmQuestionPlacement(value: unknown): HelmQuestionPlacement {
  if (typeof value === "string")
    return oneOf(value, ["chat", "dialog", "workspace"] as const, "question placement");
  const source = record(value, "question placement", "wire", ["name"]);
  const name = text(source.name, "question placement.name", 128);
  if (name.length === 0 || new TextEncoder().encode(name).byteLength > 128)
    fail("question placement.name", "must contain 1..128 UTF-8 bytes");
  return Object.freeze({ name });
}

function ownPreviewSubjectLabel(value: unknown, at: string): HelmPreviewSubjectLabelV1 {
  const source = record(value, at, "wire", ["kind", "path"], ["name", "site", "event", "edge"]);
  const bounded = (key: "name" | "site" | "event") =>
    optional(source, key, (item, itemAt) => text(item, itemAt, PATH_MAX_CHARS), at);
  return Object.freeze({
    kind: oneOf(
      source.kind,
      ["file", "declaration", "element", "binding", "callable", "gap"] as const,
      `${at}.kind`,
    ),
    path: text(source.path, `${at}.path`, PATH_MAX_CHARS),
    ...bounded("name"),
    ...bounded("site"),
    ...bounded("event"),
    ...optional(
      source,
      "edge",
      (item, itemAt) => {
        const edge = record(item, itemAt, "wire", ["kind", "subject"]);
        return Object.freeze({
          kind: identifier(edge.kind, `${itemAt}.kind`, 64),
          subject: text(edge.subject, `${itemAt}.subject`, PATH_MAX_CHARS),
        });
      },
      at,
    ),
  });
}

function ownPreviewSubjectLabels(value: unknown, at: string): readonly HelmPreviewSubjectLabelV1[] {
  const labels = list(value, at, ownPreviewSubjectLabel);
  if (labels.length > HELM_PREVIEW_QUESTION_LABELS_MAX)
    fail(at, `must list at most ${String(HELM_PREVIEW_QUESTION_LABELS_MAX)} labels`);
  return Object.freeze(labels);
}

/** A history contract parser's TypeError, re-raised at this record's path. */
function historyShape<T>(parse: () => T, at: string): T {
  try {
    return parse();
  } catch (error) {
    return fail(at, `is malformed (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** A `preview` question: at least one of `admission` and `shape`, each exact. */
function ownHelmPreviewQuestion(
  source: Record<string, unknown>,
  at: string,
  common: { readonly questionId: string; readonly toolCallId: string; readonly sessionId: string },
): HelmPreviewQuestion {
  if (!has(source, "admission") && !has(source, "shape")) fail(at, "must ask admission or shape");
  const admission = optional(
    source,
    "admission",
    (item, itemAt) => {
      const row = record(item, itemAt, "wire", ["reasons", "allowed", "asked", "more", "total"]);
      const reasons = list(row.reasons, `${itemAt}.reasons`, (reason, reasonAt) =>
        identifier(reason, reasonAt, 128),
      );
      if (reasons.length === 0) fail(`${itemAt}.reasons`, "must not be empty");
      const asked = ownPreviewSubjectLabels(row.asked, `${itemAt}.asked`);
      const more = count(row.more, `${itemAt}.more`);
      const total = count(row.total, `${itemAt}.total`);
      if (total === 0 || total !== asked.length + more)
        fail(`${itemAt}.total`, "must count the labels asked and `more`, at least one");
      if (more > 0 && asked.length < HELM_PREVIEW_QUESTION_LABELS_MAX)
        fail(`${itemAt}.more`, "counts only subjects beyond the labels shown");
      return Object.freeze({
        reasons: Object.freeze(reasons),
        allowed: ownPreviewSubjectLabels(row.allowed, `${itemAt}.allowed`),
        asked,
        more,
        total,
      });
    },
    at,
  );
  const shape = optional(
    source,
    "shape",
    (item, itemAt) => {
      const row = record(
        item,
        itemAt,
        "wire",
        [],
        ["renameQuestions", "renames", "misfits", "prefilledChoices"],
      );
      const answers = <T>(value: unknown, parse: (value: unknown) => T, valueAt: string) =>
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.keys(value).length === 0
          ? (Object.freeze({}) as T)
          : historyShape(() => parse(value), valueAt);
      if (has(row, "renameQuestions")) {
        record(item, itemAt, "wire", ["renameQuestions", "renames"]);
        const renameQuestions = historyShape(
          () => parseHistoryShapeRenameQuestionsV1(row.renameQuestions),
          `${itemAt}.renameQuestions`,
        );
        const renames = answers(row.renames, parseHistoryShapeRenameAnswersV1, `${itemAt}.renames`);
        const listed = new Set(renameQuestions.map((question) => question.id));
        if (Object.keys(renames).some((id) => !listed.has(id)))
          fail(`${itemAt}.renames`, "names a rename question the question does not list");
        return Object.freeze({ renameQuestions, renames });
      }
      record(item, itemAt, "wire", ["misfits", "prefilledChoices"]);
      const misfits = historyShape(
        () => parseHistoryShapeMisfitsV1(row.misfits),
        `${itemAt}.misfits`,
      );
      const prefilledChoices = answers(
        row.prefilledChoices,
        (value) => parseHistoryShapePrefilledChoicesV1(value, misfits),
        `${itemAt}.prefilledChoices`,
      );
      return Object.freeze({ misfits, prefilledChoices });
    },
    at,
  );
  return Object.freeze({
    kind: "preview",
    ...common,
    placement: oneOf(source.placement, ["chat"] as const, `${at}.placement`),
    ...admission,
    ...shape,
  });
}

export function ownHelmQuestion(value: unknown): HelmQuestion {
  const at = "helm question";
  const kind = oneOf(
    (value as { readonly kind?: unknown } | null)?.kind,
    ["program", "choices", "preview", "row-hold"] as const,
    `${at}.kind`,
  );
  if (kind === "row-hold") {
    const source = record(value, at, "wire", [
      "kind",
      "questionId",
      "toolCallId",
      "sessionId",
      "placement",
      "hold",
    ]);
    let hold: DatabaseCleanupResultV1;
    try {
      hold = ownDatabaseCleanupResultV1(source.hold);
    } catch (error) {
      return fail(
        `${at}.hold`,
        `is malformed (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    if (hold.outcome !== "confirmation-required")
      fail(`${at}.hold`, "must be a confirmation-required result");
    return Object.freeze({
      kind,
      questionId: identifier(source.questionId, `${at}.questionId`),
      toolCallId: identifier(source.toolCallId, `${at}.toolCallId`),
      sessionId: identifier(source.sessionId, `${at}.sessionId`),
      placement: oneOf(source.placement, ["chat"] as const, `${at}.placement`),
      hold,
    });
  }
  if (kind === "preview") {
    const source = record(
      value,
      at,
      "wire",
      ["kind", "questionId", "toolCallId", "sessionId", "placement"],
      ["admission", "shape"],
    );
    return ownHelmPreviewQuestion(source, at, {
      questionId: identifier(source.questionId, `${at}.questionId`, 128),
      toolCallId: identifier(source.toolCallId, `${at}.toolCallId`),
      sessionId: identifier(source.sessionId, `${at}.sessionId`),
    });
  }
  const identity = ["kind", "questionId", "toolCallId", "sessionId", "placement"];
  const source = record(
    value,
    at,
    "wire",
    kind === "program" ? [...identity, "programId", "propsEncoded"] : [...identity, "questions"],
    ["runId"],
  );
  const common = {
    questionId: identifier(source.questionId, `${at}.questionId`),
    toolCallId: identifier(source.toolCallId, `${at}.toolCallId`),
    sessionId: identifier(source.sessionId, `${at}.sessionId`),
  };
  const runId =
    source.runId === undefined ? {} : { runId: identifier(source.runId, `${at}.runId`) };
  if (kind === "choices")
    return Object.freeze({
      kind,
      ...common,
      questions: ownAskQuestionsV1(source.questions, `${at}.questions`),
      placement: oneOf(source.placement, ["chat"] as const, `${at}.placement`),
      ...runId,
    });
  return Object.freeze({
    kind,
    ...common,
    programId: identifier(source.programId, `${at}.programId`, 64),
    propsEncoded: text(source.propsEncoded, `${at}.propsEncoded`, HELM_COMMAND_MAX_BYTES),
    placement: ownHelmQuestionPlacement(source.placement),
    ...runId,
  });
}

/** A request's `intent`: 1 to `APP_INTENT_MAX_CHARS` characters, counted by code point. */
function appIntent(value: unknown, at: string): string {
  const intent = identifier(value, at, APP_INTENT_MAX_CHARS * 2);
  if (Array.from(intent).length > APP_INTENT_MAX_CHARS)
    throw new BoundError(`${at} exceeds ${String(APP_INTENT_MAX_CHARS)} characters`);
  return intent;
}

/** Exact decode of an open app request. */
export function ownHelmAppRequestV1(value: unknown, at = "helm app request"): HelmAppRequestV1 {
  const kind = oneOf(record(value, at, "pi", ["kind"]).kind, APP_REQUEST_KINDS_V1, `${at}.kind`);
  // An observation opens a route; an act names its steps and the observation's token.
  const source =
    kind === "act"
      ? record(
          value,
          at,
          "wire",
          ["requestId", "clientId", "kind", "intent", "steps"],
          ["cursor", "token", "rowsWritten", "recordedSteps"],
        )
      : record(
          value,
          at,
          "wire",
          ["requestId", "clientId", "kind", "intent"],
          ["route", "cursor", "rowsWritten"],
        );
  return Object.freeze({
    requestId: identifier(source.requestId, `${at}.requestId`, 128),
    clientId: identifier(source.clientId, `${at}.clientId`),
    kind,
    intent: appIntent(source.intent, `${at}.intent`),
    ...optional(
      source,
      "route",
      (item, itemAt) =>
        isAppSiteRouteV1(item) ? item : fail(itemAt, "must be a path on the serving origin"),
      at,
    ),
    ...optional(
      source,
      "cursor",
      (item, itemAt) => {
        const cursor = record(item, itemAt, "wire", ["epoch", "seq"]);
        return Object.freeze({
          epoch: identifier(cursor.epoch, `${itemAt}.epoch`, 128),
          seq: count(cursor.seq, `${itemAt}.seq`),
        });
      },
      at,
    ),
    ...optional(source, "token", (item, itemAt) => identifier(item, itemAt, 128), at),
    ...optional(source, "steps", ownAppStepsV1, at),
    ...optional(source, "recordedSteps", ownAppStepResultsV1, at),
    ...optional(
      source,
      "rowsWritten",
      (item, itemAt) => (item === true ? (true as const) : fail(itemAt, "must be true")),
      at,
    ),
  });
}

export type HelmActionV1 =
  /** Opens `request`, or replaces the open request with its `requestId` (another target document). */
  | { readonly type: "app-request-opened"; readonly request: HelmAppRequestV1 }
  /** Closes the open request `requestId`; `steps` are the outcomes of the steps it ran. */
  | {
      readonly type: "app-request-closed";
      readonly requestId: string;
      readonly reason: AppRequestCloseReasonV1;
      readonly steps?: readonly AppStepResultV1[];
    }
  | { readonly type: "question-opened"; readonly question: HelmQuestion }
  | {
      readonly type: "question-resolved";
      readonly questionId: string;
      readonly placement: HelmQuestionPlacement;
    }
  /** The type errors of the call's last painted preview; 0 (a clean paint) drops its note. */
  | ({ readonly type: "preview-type-errors" } & HelmPreviewTypeErrorsV1)
  | { readonly type: "starting" }
  | { readonly type: "started" }
  /**
   * The settled turn's request ran out of its Karst key and the service switches keys to re-run
   * it, or it re-runs it on the same key under a lower output cap: from `switching` the turn reads
   * as running, until the re-run's `agent_start` or `ended` (no re-run). `switched`: the active
   * key changed, so settings views read the keys again.
   */
  | { readonly type: "karst-key-switch"; readonly phase: "switching" | "switched" | "ended" }
  | {
      readonly type: "ended";
      readonly exitCode: number | null;
      readonly signal: string | null;
      readonly diagnostic?: HelmDiagnosticV1;
    }
  | { readonly type: "attachment"; readonly attachment: HelmState["attachment"] }
  | { readonly type: "hydrate-state"; readonly state: HelmBrowserSessionStateV1 }
  | { readonly type: "hydrate-messages"; readonly messages: readonly PiMessage[] }
  | {
      readonly type: "replace-conversation";
      readonly contextToken: string;
      readonly state: HelmBrowserSessionStateV1;
      readonly messages: readonly PiMessage[];
      readonly tree: HelmTreeV1;
      readonly editorRequest?: { readonly id: string; readonly text: string };
    }
  | { readonly type: "tree-updated"; readonly sessionId: string; readonly tree: HelmTreeV1 }
  | { readonly type: "context-invalidated" }
  | {
      readonly type: "dialog-resolved";
      readonly requestId: string;
      readonly outcome: "answered" | "cancelled" | "timed-out";
    }
  | { readonly type: "editor-text-dismissed"; readonly requestId: string }
  /** The running classifier turn's progress; null once its record landed or it ended. */
  | { readonly type: "classifier-turn"; readonly turn: HelmClassifierTurnV1 | null }
  /** The run's classifier question this conversation waits on; null when no run waits. */
  | { readonly type: "classifier-waiting"; readonly waiting: HelmClassifierWaitingV1 | null }
  /** The host-queued API sends, oldest first (application chats). */
  | { readonly type: "host-queue-updated"; readonly messages: readonly string[] }
  /** The live programs whose creating conversation is this one. */
  | { readonly type: "programs-updated"; readonly programIds: readonly string[] }
  | ({ readonly type: "route-updated" } & HelmConversationRouteV1)
  /** The ideas for the author's next request; empty when none are offered. */
  | { readonly type: "next-steps-updated"; readonly nextSteps: readonly HelmNextStepV1[] }
  /** Pi's context usage, newly asked; null when Pi reports none (no model, or just compacted). */
  | { readonly type: "context-usage-updated"; readonly usage: HelmContextUsageV1 | null }
  /**
   * The continuation decision for each `agent_settled` of a chat that can continue, published in
   * the settle's own handler, before any later Pi event; and `not-started` for a `starting` one
   * that will not start (no `error`: overtaken by a person's command, a cancel, a restart or
   * shutdown). It changes no state, so a snapshot does not carry it.
   */
  | { readonly type: "continuation"; readonly outcome: "none" }
  | {
      readonly type: "continuation";
      readonly outcome: "starting";
      readonly details: HelmContinuationDetailsV1;
    }
  | {
      readonly type: "continuation";
      readonly outcome: "not-started";
      readonly error?: HelmContinuationStartErrorV1;
    }
  | { readonly type: "notice"; readonly notice: HelmNotice };

/**
 * Every record after a `snapshot` is exactly one reducer input: `event` is a relayed Pi event,
 * `action` a service action. Notices travel as `action {type: "notice"}` because appending one
 * changes `HelmState.notices` like any other input.
 */
export type HelmSseRecordV1 =
  | {
      readonly kind: "snapshot";
      readonly incarnation: string;
      readonly seq: number;
      readonly state: HelmState;
    }
  | {
      readonly kind: "event";
      readonly incarnation: string;
      readonly seq: number;
      readonly event: PiEvent;
    }
  | {
      readonly kind: "action";
      readonly incarnation: string;
      readonly seq: number;
      readonly action: HelmActionV1;
    };

/** A record on the shared conversations stream. Sequence continuity is per conversation. */
export type HelmConversationRecordV1 = HelmSseRecordV1 & { readonly conversationId: string };

/**
 * `event: unavailable` (no SSE id): the service cannot serve a conversation the events request's
 * cursors header named, and dropped it from the client's subscription set. Sent once per stream
 * open for each such id. `session-not-found` means the id names no conversation in the project; a
 * system fault means its session file could not be read.
 */
export interface HelmConversationUnavailableV1 {
  readonly kind: "unavailable";
  readonly conversationId: string;
  readonly error: HelmDiagnosticV1;
}

/** Every frame the shared stream carries for a conversation. */
export type HelmConversationFrameV1 = HelmConversationRecordV1 | HelmConversationUnavailableV1;

const INCARNATION = /^[A-Za-z0-9_-]{1,64}$/;
const EVENT_ID = /^([A-Za-z0-9_-]{1,64})\.(0|[1-9][0-9]{0,15})$/;

// ---------------------------------------------------------------------------------------------
// Decoding primitives
// ---------------------------------------------------------------------------------------------

type Mode = "pi" | "wire";

/** A string over its bound. Commands map it to `oversize` rather than `malformed`. */
class BoundError extends TypeError {}

function fail(at: string, what: string): never {
  throw new TypeError(`${at} ${what}`);
}

function has(record: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(record, key) && record[key] !== undefined;
}

/** Required keys must be present; in wire mode no other keys may be. */
function record(
  value: unknown,
  at: string,
  mode: Mode,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    fail(at, "must be an object");
  const result = value as Record<string, unknown>;
  for (const key of required) if (!has(result, key)) fail(`${at}.${key}`, "is required");
  if (mode === "wire") {
    const allowed = new Set([...required, ...optional]);
    for (const key of Object.keys(result)) {
      if (!allowed.has(key) && result[key] !== undefined) fail(`${at}.${key}`, "is an extra key");
    }
  }
  return result;
}

function text(value: unknown, at: string, max = Number.POSITIVE_INFINITY): string {
  if (typeof value !== "string") fail(at, "must be a string");
  if (value.length > max) throw new BoundError(`${at} exceeds ${String(max)} characters`);
  return value;
}

function identifier(value: unknown, at: string, max = HELM_IDENTIFIER_MAX_CHARS): string {
  const result = text(value, at, max);
  if (result.length === 0) fail(at, "must be non-empty");
  return result;
}

function finite(value: unknown, at: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(at, "must be a finite number");
  return value;
}

function count(value: unknown, at: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    fail(at, "must be a non-negative safe integer");
  return value as number;
}

function flag(value: unknown, at: string): boolean {
  if (typeof value !== "boolean") fail(at, "must be a boolean");
  return value;
}

function oneOf<const T extends string>(value: unknown, allowed: readonly T[], at: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    fail(at, `must be one of ${allowed.join(", ")}`);
  }
  return value as T;
}

function texts(value: unknown, at: string): readonly string[] {
  if (!Array.isArray(value)) fail(at, "must be an array");
  return value.map((item, index) => text(item, `${at}[${String(index)}]`));
}

function list<T>(
  value: unknown,
  at: string,
  item: (value: unknown, at: string) => T,
): readonly T[] {
  if (!Array.isArray(value)) fail(at, "must be an array");
  return value.map((entry, index) => item(entry, `${at}[${String(index)}]`));
}

/** A selection of instruction options: at most 32 ids (the registry's bound), each 1 to 128 characters. */
function instructionSelection(value: unknown, at: string): readonly string[] {
  if (Array.isArray(value) && value.length > 32)
    throw new BoundError(`${at} exceeds 32 instruction options`);
  return list(value, at, (item, itemAt) => identifier(item, itemAt, 128));
}

function rawType(value: string): string {
  return value.slice(0, HELM_RAW_TYPE_MAX_CHARS);
}

/** A carried raw type on the wire: a string within its bound, possibly empty. */
function rawTypeText(value: unknown, at: string): string {
  return text(value, at, HELM_RAW_TYPE_MAX_CHARS);
}

function plainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/**
 * A structural JSON copy. `Object.fromEntries` keeps a `__proto__` key as an own data property.
 * `depth` is where the value will sit inside the held JSON value that carries it, so a payload the
 * reducer nests (a tool result's `details`, a tool call inside a result's content) leaves room.
 */
function json(value: unknown, at: string, depth = 0): JsonValue {
  if (depth > HELM_JSON_MAX_DEPTH) fail(at, "exceeds the JSON depth bound");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return finite(value, at);
  if (Array.isArray(value))
    return value.map((item, index) => json(item, `${at}[${String(index)}]`, depth + 1));
  if (typeof value === "object" && plainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, json(item, `${at}.${key}`, depth + 1)]),
    );
  }
  return fail(at, "must be JSON");
}

/**
 * A successful `get_tree` response's data. Pi nests each child node inside its parent's `children`,
 * so a straight conversation of n entries is about 2n JSON levels deep and {@link json} would refuse
 * an ordinary long conversation. The node structure (`tree` and every `children`) is therefore copied
 * with an explicit stack and no depth bound; the Pi line byte bound caps its size. Every other field,
 * including each node's `entry`, keeps the JSON depth bound. Data of another shape takes {@link json}.
 */
function piTreeData(value: unknown, at: string): JsonValue {
  const isObject = (item: unknown): item is Record<string, unknown> =>
    item !== null && typeof item === "object" && !Array.isArray(item) && plainObject(item);
  if (!isObject(value) || !Array.isArray(value.tree)) return json(value, at);
  const nodesAt = `${at}.tree`;
  const tree: JsonValue[] = [];
  const pending: {
    readonly nodes: readonly unknown[];
    readonly at: string;
    readonly into: JsonValue[];
  }[] = [{ nodes: value.tree, at: nodesAt, into: tree }];
  for (let work = pending.pop(); work !== undefined; work = pending.pop()) {
    for (const [index, item] of work.nodes.entries()) {
      const nodeAt = `${work.at}[${String(index)}]`;
      if (!isObject(item)) fail(nodeAt, "must be a JSON object");
      const fields: [string, JsonValue][] = [];
      for (const [key, field] of Object.entries(item)) {
        if (key === "children" && Array.isArray(field)) {
          const children: JsonValue[] = [];
          pending.push({ nodes: field, at: `${nodeAt}.children`, into: children });
          fields.push([key, children]);
        } else {
          fields.push([key, json(field, `${nodeAt}.${key}`, 3)]);
        }
      }
      work.into.push(Object.fromEntries(fields));
    }
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]): [string, JsonValue] => [
      key,
      key === "tree" ? tree : json(item, `${at}.${key}`, 1),
    ]),
  );
}

function jsonObject(value: unknown, at: string): JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    fail(at, "must be a JSON object");
  return json(value, at) as JsonObject;
}

function optional<const K extends string, T>(
  source: Record<string, unknown>,
  key: K,
  decode: (value: unknown, at: string) => T,
  at: string,
): { readonly [P in K]?: T } {
  return (has(source, key) ? { [key]: decode(source[key], `${at}.${key}`) } : {}) as {
    readonly [P in K]?: T;
  };
}

// ---------------------------------------------------------------------------------------------
// Pi shapes (shared by both regimes)
// ---------------------------------------------------------------------------------------------

const THINKING_LEVELS: readonly PiThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
const STOP_REASONS: readonly PiStopReason[] = [
  "pending",
  "stop",
  "length",
  "toolUse",
  "error",
  "aborted",
  "deferred",
];
const COMPACTION_REASONS: readonly PiCompactionReason[] = ["manual", "threshold", "overflow"];

function usage(value: unknown, at: string, mode: Mode): PiUsage {
  const source = record(value, at, mode, [
    "input",
    "output",
    "cacheRead",
    "cacheWrite",
    "totalTokens",
    "cost",
  ]);
  const cost = record(source.cost, `${at}.cost`, mode, ["total"]);
  return {
    input: finite(source.input, `${at}.input`),
    output: finite(source.output, `${at}.output`),
    cacheRead: finite(source.cacheRead, `${at}.cacheRead`),
    cacheWrite: finite(source.cacheWrite, `${at}.cacheWrite`),
    totalTokens: finite(source.totalTokens, `${at}.totalTokens`),
    cost: { total: finite(cost.total, `${at}.cost.total`) },
  };
}

/** Depth of a content block's `arguments` inside a joined tool part's `result`. */
const TOOL_RESULT_CONTENT_ARGUMENTS_DEPTH = 3;
/** Depth of a tool result's `details` inside a joined tool part's `result` (`{content, details}`). */
const TOOL_RESULT_DETAILS_DEPTH = 1;

function toolCall(value: unknown, at: string, mode: Mode): PiToolCallBlock {
  const source = record(value, at, mode, ["type", "id", "name", "arguments"]);
  if (source.type !== "toolCall") fail(`${at}.type`, "must be toolCall");
  return {
    type: "toolCall",
    id: identifier(source.id, `${at}.id`),
    name: identifier(source.name, `${at}.name`),
    // A toolCall block may sit at `result.content[i].arguments` of a joined tool part.
    arguments: json(source.arguments, `${at}.arguments`, TOOL_RESULT_CONTENT_ARGUMENTS_DEPTH),
  };
}

function contentBlock(value: unknown, at: string, mode: Mode): PiContentBlock {
  const kind = record(value, at, "pi", ["type"]).type;
  if (typeof kind !== "string") fail(`${at}.type`, "must be a string");
  switch (kind) {
    case "text": {
      const source = record(value, at, mode, ["type", "text"]);
      return { type: "text", text: text(source.text, `${at}.text`) };
    }
    case "thinking": {
      const source = record(value, at, mode, ["type", "thinking"], ["redacted"]);
      return {
        type: "thinking",
        thinking: text(source.thinking, `${at}.thinking`),
        ...optional(source, "redacted", flag, at),
      };
    }
    case "toolCall":
      return toolCall(value, at, mode);
    case "image": {
      const source = record(value, at, mode, ["type", "mimeType"]);
      return { type: "image", mimeType: identifier(source.mimeType, `${at}.mimeType`) };
    }
    case "unknown":
      if (mode === "wire") {
        const source = record(value, at, mode, ["type", "rawType"]);
        return { type: "unknown", rawType: rawTypeText(source.rawType, `${at}.rawType`) };
      }
      return { type: "unknown", rawType: "unknown" };
    default:
      if (mode === "wire") fail(`${at}.type`, `is not a content block type: ${rawType(kind)}`);
      return { type: "unknown", rawType: rawType(kind) };
  }
}

/** Pi content is `string | block[]`; the kept shape is always `block[]`. */
function content(value: unknown, at: string, mode: Mode): readonly PiContentBlock[] {
  if (mode === "pi" && typeof value === "string") return [{ type: "text", text: value }];
  return list(value, at, (item, itemAt) => contentBlock(item, itemAt, mode));
}

function message(value: unknown, at: string, mode: Mode): PiMessage {
  const role = record(value, at, "pi", ["role"]).role;
  if (typeof role !== "string") fail(`${at}.role`, "must be a string");
  switch (role) {
    case "user": {
      const source = record(value, at, mode, ["role", "content", "timestamp"]);
      return {
        role: "user",
        content: content(source.content, `${at}.content`, mode),
        timestamp: finite(source.timestamp, `${at}.timestamp`),
      };
    }
    case "assistant": {
      const source = record(
        value,
        at,
        mode,
        ["role", "content", "provider", "model", "usage", "stopReason", "timestamp"],
        ["errorMessage"],
      );
      return {
        role: "assistant",
        content: content(source.content, `${at}.content`, mode),
        provider: identifier(source.provider, `${at}.provider`),
        model: identifier(source.model, `${at}.model`),
        usage: usage(source.usage, `${at}.usage`, mode),
        stopReason: oneOf(source.stopReason, STOP_REASONS, `${at}.stopReason`),
        ...optional(source, "errorMessage", text, at),
        timestamp: finite(source.timestamp, `${at}.timestamp`),
      };
    }
    case "toolResult": {
      const source = record(
        value,
        at,
        mode,
        ["role", "toolCallId", "toolName", "content", "isError", "timestamp"],
        ["details", "nestedCalls"],
      );
      return {
        role: "toolResult",
        toolCallId: identifier(source.toolCallId, `${at}.toolCallId`),
        toolName: identifier(source.toolName, `${at}.toolName`),
        content: content(source.content, `${at}.content`, mode),
        ...optional(
          source,
          "details",
          (item, itemAt) => json(item, itemAt, TOOL_RESULT_DETAILS_DEPTH),
          at,
        ),
        ...optional(
          source,
          "nestedCalls",
          (item, itemAt) =>
            nestedCalls(item, itemAt, mode, identifier(source.toolCallId, `${at}.toolCallId`)),
          at,
        ),
        isError: flag(source.isError, `${at}.isError`),
        timestamp: finite(source.timestamp, `${at}.timestamp`),
      };
    }
    case "custom": {
      const source = record(
        value,
        at,
        mode,
        ["role", "customType", "content", "display", "timestamp"],
        ["details"],
      );
      const customType = identifier(source.customType, `${at}.customType`);
      return {
        role: "custom",
        customType,
        content: content(source.content, `${at}.content`, mode),
        display: flag(source.display, `${at}.display`),
        ...(mode === "pi" &&
        customType !== HELM_CLASSIFIER_CUSTOM_TYPE &&
        customType !== HELM_CONTINUATION_CUSTOM_TYPE &&
        customType !== HELM_TURN_END_CUSTOM_TYPE
          ? {}
          : optional(source, "details", json, at)),
        timestamp: finite(source.timestamp, `${at}.timestamp`),
      };
    }
    case "branchSummary": {
      const source = record(value, at, mode, ["role", "summary", "timestamp"]);
      return {
        role: "branchSummary",
        summary: text(source.summary, `${at}.summary`),
        timestamp: finite(source.timestamp, `${at}.timestamp`),
      };
    }
    case "compactionSummary": {
      const source = record(value, at, mode, ["role", "summary", "tokensBefore", "timestamp"]);
      return {
        role: "compactionSummary",
        summary: text(source.summary, `${at}.summary`),
        tokensBefore: finite(source.tokensBefore, `${at}.tokensBefore`),
        timestamp: finite(source.timestamp, `${at}.timestamp`),
      };
    }
    case "other":
      if (mode === "wire") {
        const source = record(value, at, mode, ["role", "rawRole"], ["timestamp"]);
        return {
          role: "other",
          rawRole: rawTypeText(source.rawRole, `${at}.rawRole`),
          ...optional(source, "timestamp", finite, at),
        };
      }
      return otherMessage(value, role, at);
    default:
      if (mode === "wire") fail(`${at}.role`, `is not a message role: ${rawType(role)}`);
      return otherMessage(value, role, at);
  }
}

function nestedCalls(value: unknown, at: string, mode: Mode, parentId: string): PiNestedToolCalls {
  const source = record(value, at, mode, ["calls", "complete"]);
  const calls = list(source.calls, `${at}.calls`, (item, itemAt): PiNestedToolCall => {
    const call = record(
      item,
      itemAt,
      mode,
      ["id", "name", "status"],
      ["arguments", "argumentsBytes", "durationMs", "error"],
    );
    return {
      id: identifier(call.id, `${itemAt}.id`),
      name: identifier(call.name, `${itemAt}.name`),
      status: oneOf(call.status, ["ok", "error", "unfinished"] as const, `${itemAt}.status`),
      ...optional(call, "arguments", jsonObject, itemAt),
      ...optional(call, "argumentsBytes", count, itemAt),
      ...optional(call, "durationMs", finite, itemAt),
      ...optional(call, "error", (error, errorAt) => text(error, errorAt, 500), itemAt),
    };
  });
  if (calls.length > 256) fail(`${at}.calls`, "exceeds Pi's nested-call bound");
  if (new Set(calls.map((call) => call.id)).size !== calls.length)
    fail(`${at}.calls`, "has a duplicate call id");
  const callers = new Set([parentId]);
  for (const call of calls) {
    if (
      !call.id.startsWith(`${parentId}/`) ||
      !callers.has(call.id.slice(0, call.id.lastIndexOf("/")))
    ) {
      fail(`${at}.calls`, "has a child without its recorded parent");
    }
    callers.add(call.id);
  }
  return { calls, complete: flag(source.complete, `${at}.complete`) };
}

function otherMessage(value: unknown, role: string, at: string): PiOtherMessage {
  const source = value as Record<string, unknown>;
  return { role: "other", rawRole: rawType(role), ...optional(source, "timestamp", finite, at) };
}

function assistantMessageEvent(value: unknown, at: string, mode: Mode): PiAssistantMessageEvent {
  const kind = record(value, at, "pi", ["type"]).type;
  if (typeof kind !== "string") fail(`${at}.type`, "must be a string");
  const indexed = (extra: readonly string[]) => {
    const source = record(value, at, mode, ["type", "contentIndex", ...extra]);
    const contentIndex = count(source.contentIndex, `${at}.contentIndex`);
    if (contentIndex > HELM_CONTENT_INDEX_MAX)
      fail(`${at}.contentIndex`, "exceeds the content index bound");
    return { source, contentIndex };
  };
  switch (kind) {
    case "start":
      record(value, at, mode, ["type"]);
      return { type: "start" };
    case "text_start":
    case "thinking_start":
      return { type: kind, contentIndex: indexed([]).contentIndex };
    case "text_delta":
    case "thinking_delta":
    case "toolcall_delta": {
      const { source, contentIndex } = indexed(["delta"]);
      return { type: kind, contentIndex, delta: text(source.delta, `${at}.delta`) };
    }
    case "text_end":
    case "thinking_end": {
      const { source, contentIndex } = indexed(["content"]);
      return { type: kind, contentIndex, content: text(source.content, `${at}.content`) };
    }
    case "toolcall_start": {
      const { source, contentIndex } = indexed(["id", "toolName"]);
      return {
        type: "toolcall_start",
        contentIndex,
        id: identifier(source.id, `${at}.id`),
        toolName: identifier(source.toolName, `${at}.toolName`),
      };
    }
    case "toolcall_end": {
      const { source, contentIndex } = indexed(["toolCall"]);
      return {
        type: "toolcall_end",
        contentIndex,
        toolCall: toolCall(source.toolCall, `${at}.toolCall`, mode),
      };
    }
    case "done":
    case "error": {
      const source = record(value, at, mode, ["type", "reason"]);
      return { type: kind, reason: oneOf(source.reason, STOP_REASONS, `${at}.reason`) };
    }
    case "unknown":
      if (mode === "wire") {
        const source = record(value, at, mode, ["type", "rawType"]);
        return { type: "unknown", rawType: rawTypeText(source.rawType, `${at}.rawType`) };
      }
      return { type: "unknown", rawType: "unknown" };
    default:
      if (mode === "wire")
        fail(`${at}.type`, `is not an assistant message event type: ${rawType(kind)}`);
      return { type: "unknown", rawType: rawType(kind) };
  }
}

const DIALOG_METHODS: readonly PiDialogMethod[] = ["select", "confirm", "input", "editor"];

function extensionUiRequest(value: unknown, at: string, mode: Mode): PiExtensionUiRequest | null {
  const head = record(value, at, "pi", ["type", "id", "method"]);
  const id = identifier(head.id, `${at}.id`);
  const method = head.method;
  switch (method) {
    case "select": {
      const source = record(
        value,
        at,
        mode,
        ["type", "id", "method", "title", "options"],
        ["timeout"],
      );
      return {
        type: "extension_ui_request",
        id,
        method,
        title: text(source.title, `${at}.title`),
        options: texts(source.options, `${at}.options`),
        ...optional(source, "timeout", finite, at),
      };
    }
    case "confirm": {
      const source = record(
        value,
        at,
        mode,
        ["type", "id", "method", "title", "message"],
        ["timeout"],
      );
      return {
        type: "extension_ui_request",
        id,
        method,
        title: text(source.title, `${at}.title`),
        message: text(source.message, `${at}.message`),
        ...optional(source, "timeout", finite, at),
      };
    }
    case "input": {
      const source = record(
        value,
        at,
        mode,
        ["type", "id", "method", "title"],
        ["placeholder", "timeout"],
      );
      return {
        type: "extension_ui_request",
        id,
        method,
        title: text(source.title, `${at}.title`),
        ...optional(source, "placeholder", text, at),
        ...optional(source, "timeout", finite, at),
      };
    }
    case "editor": {
      const source = record(value, at, mode, ["type", "id", "method", "title"], ["prefill"]);
      return {
        type: "extension_ui_request",
        id,
        method,
        title: text(source.title, `${at}.title`),
        ...optional(source, "prefill", text, at),
      };
    }
    case "notify": {
      const source = record(value, at, mode, ["type", "id", "method", "message"], ["notifyType"]);
      return {
        type: "extension_ui_request",
        id,
        method,
        message: text(source.message, `${at}.message`),
        ...optional(
          source,
          "notifyType",
          (item, itemAt) => oneOf(item, ["info", "warning", "error"] as const, itemAt),
          at,
        ),
      };
    }
    case "setStatus": {
      const source = record(value, at, mode, ["type", "id", "method", "statusKey"], ["statusText"]);
      return {
        type: "extension_ui_request",
        id,
        method,
        statusKey: identifier(source.statusKey, `${at}.statusKey`),
        ...optional(source, "statusText", text, at),
      };
    }
    case "setWidget": {
      const source = record(
        value,
        at,
        mode,
        ["type", "id", "method", "widgetKey"],
        ["widgetLines", "widgetPlacement"],
      );
      return {
        type: "extension_ui_request",
        id,
        method,
        widgetKey: identifier(source.widgetKey, `${at}.widgetKey`),
        ...optional(source, "widgetLines", texts, at),
        ...optional(
          source,
          "widgetPlacement",
          (item, itemAt) => oneOf(item, ["aboveEditor", "belowEditor"] as const, itemAt),
          at,
        ),
      };
    }
    case "setTitle": {
      const source = record(value, at, mode, ["type", "id", "method", "title"]);
      return { type: "extension_ui_request", id, method, title: text(source.title, `${at}.title`) };
    }
    case "set_editor_text": {
      const source = record(value, at, mode, ["type", "id", "method", "text"]);
      return {
        type: "extension_ui_request",
        id,
        method,
        text: text(source.text, `${at}.text`, HELM_COMMAND_MAX_BYTES),
      };
    }
    default:
      if (mode === "wire") fail(`${at}.method`, "is not an extension UI method");
      return null;
  }
}

function event(value: unknown, at: string, mode: Mode): PiEvent {
  const kind = record(value, at, "pi", ["type"]).type;
  if (typeof kind !== "string") fail(`${at}.type`, "must be a string");
  const exact = (required: readonly string[], optionalKeys: readonly string[] = []) =>
    record(value, at, mode, ["type", ...required], optionalKeys);
  const caller = (source: Record<string, unknown>) =>
    optional(
      source,
      "parentToolCallId",
      (value, valueAt) => {
        const id = identifier(value, valueAt);
        if (typeof source.toolCallId !== "string" || !source.toolCallId.startsWith(`${id}/`)) {
          fail(valueAt, "must name the call's actual caller");
        }
        return id;
      },
      at,
    );
  switch (kind) {
    case "agent_settled": {
      const source = exact([], ["aborted"]);
      return { type: kind, ...optional(source, "aborted", flag, at) };
    }
    case "agent_start":
    case "turn_start":
    case "turn_end":
    case "summarization_retry_finished":
      exact([]);
      return { type: kind };
    case "agent_end":
      return { type: kind, willRetry: flag(exact(["willRetry"]).willRetry, `${at}.willRetry`) };
    case "message_start":
    case "message_end":
      return { type: kind, message: message(exact(["message"]).message, `${at}.message`, mode) };
    case "message_update": {
      const source = exact(["usage", "assistantMessageEvent"]);
      return {
        type: kind,
        usage: usage(source.usage, `${at}.usage`, mode),
        assistantMessageEvent: assistantMessageEvent(
          source.assistantMessageEvent,
          `${at}.assistantMessageEvent`,
          mode,
        ),
      };
    }
    case "tool_execution_start": {
      const source = exact(["toolCallId", "toolName"], ["args", "parentToolCallId"]);
      return {
        type: kind,
        toolCallId: identifier(source.toolCallId, `${at}.toolCallId`),
        toolName: identifier(source.toolName, `${at}.toolName`),
        ...optional(source, "args", json, at),
        ...caller(source),
      };
    }
    case "tool_execution_update": {
      const source = exact(["toolCallId", "toolName"], ["partialResult", "parentToolCallId"]);
      return {
        type: kind,
        toolCallId: identifier(source.toolCallId, `${at}.toolCallId`),
        toolName: identifier(source.toolName, `${at}.toolName`),
        ...optional(source, "partialResult", json, at),
        ...caller(source),
      };
    }
    case "tool_execution_end": {
      const source = exact(["toolCallId", "toolName", "isError"], ["result", "parentToolCallId"]);
      return {
        type: kind,
        toolCallId: identifier(source.toolCallId, `${at}.toolCallId`),
        toolName: identifier(source.toolName, `${at}.toolName`),
        ...optional(source, "result", json, at),
        ...caller(source),
        isError: flag(source.isError, `${at}.isError`),
      };
    }
    case "queue_update": {
      const source = exact(["steering", "followUp"]);
      return {
        type: kind,
        steering: texts(source.steering, `${at}.steering`),
        followUp: texts(source.followUp, `${at}.followUp`),
      };
    }
    case "entry_appended": {
      const entry = record(exact(["entry"]).entry, `${at}.entry`, mode, ["id", "type", "parentId"]);
      return {
        type: kind,
        entry: {
          id: identifier(entry.id, `${at}.entry.id`),
          type: identifier(entry.type, `${at}.entry.type`),
          parentId:
            entry.parentId === null ? null : identifier(entry.parentId, `${at}.entry.parentId`),
        },
      };
    }
    case "session_info_changed": {
      const source = exact([], ["name"]);
      return { type: kind, ...optional(source, "name", text, at) };
    }
    case "thinking_level_changed":
      return { type: kind, level: oneOf(exact(["level"]).level, THINKING_LEVELS, `${at}.level`) };
    case "compaction_start":
      return {
        type: kind,
        reason: oneOf(exact(["reason"]).reason, COMPACTION_REASONS, `${at}.reason`),
      };
    case "compaction_end": {
      const source = exact(["reason", "aborted", "willRetry"], ["result", "errorMessage"]);
      const result = has(source, "result")
        ? record(source.result, `${at}.result`, mode, ["summary", "tokensBefore"])
        : undefined;
      return {
        type: kind,
        reason: oneOf(source.reason, COMPACTION_REASONS, `${at}.reason`),
        ...(result === undefined
          ? {}
          : {
              result: {
                summary: text(result.summary, `${at}.result.summary`),
                tokensBefore: finite(result.tokensBefore, `${at}.result.tokensBefore`),
              },
            }),
        aborted: flag(source.aborted, `${at}.aborted`),
        willRetry: flag(source.willRetry, `${at}.willRetry`),
        ...optional(source, "errorMessage", text, at),
      };
    }
    case "auto_retry_start":
    case "summarization_retry_scheduled": {
      const source = exact(["attempt", "maxAttempts", "delayMs", "errorMessage"]);
      return {
        type: kind,
        attempt: count(source.attempt, `${at}.attempt`),
        maxAttempts: count(source.maxAttempts, `${at}.maxAttempts`),
        delayMs: finite(source.delayMs, `${at}.delayMs`),
        errorMessage: text(source.errorMessage, `${at}.errorMessage`),
      };
    }
    case "auto_retry_end": {
      const source = exact(["success", "attempt"], ["finalError"]);
      return {
        type: kind,
        success: flag(source.success, `${at}.success`),
        attempt: count(source.attempt, `${at}.attempt`),
        ...optional(source, "finalError", text, at),
      };
    }
    case "summarization_retry_attempt_start": {
      const source = exact(["source"]);
      return {
        type: kind,
        source: oneOf(source.source, ["compaction", "branchSummary"] as const, `${at}.source`),
      };
    }
    case "extension_ui_request":
      return extensionUiRequest(value, at, mode) ?? { type: "unknown", rawType: kind };
    case "extension_error": {
      const source = exact(["extensionPath", "event", "error"]);
      return {
        type: kind,
        extensionPath: text(source.extensionPath, `${at}.extensionPath`),
        event: text(source.event, `${at}.event`),
        error: text(source.error, `${at}.error`),
      };
    }
    case "unknown":
      if (mode === "wire") {
        return {
          type: "unknown",
          rawType: rawTypeText(exact(["rawType"]).rawType, `${at}.rawType`),
        };
      }
      return { type: "unknown", rawType: "unknown" };
    default:
      if (mode === "wire") fail(`${at}.type`, `is not a Pi event type: ${rawType(kind)}`);
      return { type: "unknown", rawType: rawType(kind) };
  }
}

// ---------------------------------------------------------------------------------------------
// Pi stdout (lenient)
// ---------------------------------------------------------------------------------------------

/**
 * Decode one LF-framed Pi stdout record (the caller strips the LF and an optional CR).
 * Throws TypeError for invalid JSON, a non-object, a missing `type`, or a recognized record whose
 * kept fields are malformed. Unrecognized types return the `unknown` event.
 */
export function decodePiOutputLine(line: string): PiOutput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new TypeError("Pi output line is not JSON");
  }
  return decodePiOutput(parsed);
}

export function decodePiOutput(value: unknown): PiOutput {
  const head = record(value, "Pi output", "pi", ["type"]);
  if (head.type !== "response") return event(value, "Pi event", "pi");
  const source = record(value, "Pi response", "pi", ["type", "command", "success"]);
  const command = identifier(source.command, "Pi response.command");
  const id = has(source, "id") ? { id: identifier(source.id, "Pi response.id") } : {};
  if (source.success === true) {
    const data = command === "get_tree" ? piTreeData : json;
    return {
      type: "response",
      ...id,
      command,
      success: true,
      ...optional(source, "data", data, "Pi response"),
    };
  }
  if (source.success === false) {
    return {
      type: "response",
      ...id,
      command,
      success: false,
      error: text(record(value, "Pi response", "pi", ["error"]).error, "Pi response.error"),
    };
  }
  return fail("Pi response.success", "must be a boolean");
}

/** Lenient decode of one message value, as found in `get_messages` data. */
export function decodePiMessage(value: unknown): PiMessage {
  return message(value, "Pi message", "pi");
}

/** Lenient decode of `get_messages` response data. */
export function decodePiMessagesData(value: unknown): readonly PiMessage[] {
  const source = record(value, "Pi get_messages data", "pi", ["messages"]);
  return list(source.messages, "Pi get_messages data.messages", (item, at) =>
    message(item, at, "pi"),
  );
}

/** Lenient decode of `get_state` response data. */
export function decodePiSessionState(value: unknown): PiSessionState {
  return sessionState(value, "Pi get_state data", "pi");
}

function sessionState(value: unknown, at: string, mode: Mode): PiSessionState {
  const source = record(
    value,
    at,
    mode,
    ["thinkingLevel", "isStreaming", "isCompacting", "sessionId"],
    mode === "wire" ? ["model", "sessionName"] : ["model", "sessionName", "sessionFile"],
  );
  const model = has(source, "model")
    ? record(source.model, `${at}.model`, mode, ["provider", "id"], ["api"])
    : undefined;
  return {
    ...(model === undefined
      ? {}
      : {
          model: {
            provider: identifier(model.provider, `${at}.model.provider`),
            id: identifier(model.id, `${at}.model.id`),
            ...optional(model, "api", identifier, `${at}.model`),
          },
        }),
    thinkingLevel: oneOf(source.thinkingLevel, THINKING_LEVELS, `${at}.thinkingLevel`),
    isStreaming: flag(source.isStreaming, `${at}.isStreaming`),
    isCompacting: flag(source.isCompacting, `${at}.isCompacting`),
    sessionId: identifier(source.sessionId, `${at}.sessionId`),
    ...optional(source, "sessionName", text, at),
    ...(mode === "pi" ? optional(source, "sessionFile", text, at) : {}),
  };
}

function treeEntry(value: unknown, at: string): HelmTreeEntryV1 {
  const source = record(
    value,
    at,
    "wire",
    ["id", "parentId", "type", "timestamp"],
    [
      "label",
      "role",
      "preview",
      "messageTimestamp",
      "acceptedRevisionId",
      "webSources",
      "webSourcesReply",
    ],
  );
  if (has(source, "webSources") !== has(source, "webSourcesReply"))
    fail(`${at}.webSources`, "must come with webSourcesReply");
  return {
    id: identifier(source.id, `${at}.id`, 256),
    parentId: source.parentId === null ? null : identifier(source.parentId, `${at}.parentId`, 256),
    type: identifier(source.type, `${at}.type`, 128),
    timestamp: text(source.timestamp, `${at}.timestamp`, 128),
    ...optional(source, "label", (item, itemAt) => text(item, itemAt, 256), at),
    ...optional(source, "role", (item, itemAt) => identifier(item, itemAt, 128), at),
    ...optional(source, "preview", (item, itemAt) => text(item, itemAt, 512), at),
    ...optional(source, "messageTimestamp", finite, at),
    ...optional(source, "acceptedRevisionId", (item, itemAt) => identifier(item, itemAt, 256), at),
    ...optional(source, "webSources", webSources, at),
    ...optional(source, "webSourcesReply", finite, at),
  };
}

function webSources(value: unknown, at: string): readonly HelmWebSourceV1[] {
  const sources = list(value, at, (item, itemAt): HelmWebSourceV1 => {
    const source = record(item, itemAt, "wire", ["url"], ["title"]);
    const url = text(source.url, `${itemAt}.url`, HELM_WEB_SOURCE_URL_MAX_CHARS);
    if (webSourceUrl(url) !== url)
      fail(`${itemAt}.url`, "must be a normalized absolute http: or https: URL");
    return {
      url,
      ...optional(
        source,
        "title",
        (title, titleAt) => identifier(title, titleAt, HELM_WEB_SOURCE_TITLE_MAX_CHARS),
        itemAt,
      ),
    };
  });
  if (sources.length === 0 || sources.length > HELM_WEB_SOURCES_MAX)
    fail(at, `must hold 1 to ${String(HELM_WEB_SOURCES_MAX)} sources`);
  return sources;
}

/**
 * `url` normalized (`URL.href`) when it is an `http:` or `https:` URL within its bound after
 * normalizing; undefined otherwise. A Sources row links only normalized URLs: `http:api/session`
 * parses as `http://api/session`, but as an `href` it would resolve against Helm's own origin.
 */
function webSourceUrl(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  return (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    parsed.href.length <= HELM_WEB_SOURCE_URL_MAX_CHARS
    ? parsed.href
    : undefined;
}

/** Exact browser shape, including tree identity and duplicate checks. */
export function ownHelmTreeV1(value: unknown): HelmTreeV1 {
  const at = "helm tree";
  const source = record(value, at, "wire", ["leafId", "entries"]);
  const entries = list(source.entries, `${at}.entries`, treeEntry);
  const ids = new Set(entries.map((entry) => entry.id));
  if (ids.size !== entries.length) fail(`${at}.entries`, "has a duplicate id");
  const leafId = source.leafId === null ? null : identifier(source.leafId, `${at}.leafId`, 256);
  if (leafId !== null && !ids.has(leafId)) fail(`${at}.leafId`, "must name a tree entry");
  for (const entry of entries) {
    if (entry.parentId !== null && !ids.has(entry.parentId))
      fail(`${at}.entries`, "has a missing parent");
  }
  return { leafId, entries };
}

/** `user`: a user message shows as typed, without the host blocks appended to it (`classifier-context-block.ts`). */
function previewFromPiContent(content: unknown, user = false): string | undefined {
  const shown = (text: string) => (user ? withoutHostBlocks(text) : text).slice(0, 512);
  if (typeof content === "string") return shown(content);
  if (!Array.isArray(content)) return undefined;
  const textParts = content.filter(
    (part): part is { text: string } =>
      part !== null &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string",
  );
  return textParts.length === 0 ? undefined : shown(textParts.map((part) => part.text).join(" "));
}

function projectPiEntry(value: unknown, at: string, label?: unknown): HelmTreeEntryV1 {
  const entry = record(value, at, "pi", ["id", "parentId", "type", "timestamp"]);
  const message =
    entry.type === "message" && has(entry, "message")
      ? record(entry.message, `${at}.message`, "pi", ["role"])
      : undefined;
  const role = message?.role;
  const preview =
    entry.type === "message" && has(entry, "message")
      ? previewFromPiContent((entry.message as { content?: unknown }).content, role === "user")
      : entry.type === "custom_message"
        ? previewFromPiContent(entry.content)
        : typeof entry.summary === "string"
          ? entry.summary.slice(0, 512)
          : undefined;
  return {
    id: identifier(entry.id, `${at}.id`, 256),
    parentId: entry.parentId === null ? null : identifier(entry.parentId, `${at}.parentId`, 256),
    type: identifier(entry.type, `${at}.type`, 128),
    timestamp: text(entry.timestamp, `${at}.timestamp`, 128),
    ...(label === undefined ? {} : { label: text(label, `${at}.label`, 256) }),
    ...(typeof role === "string" ? { role: role.slice(0, 128) } : {}),
    ...(preview === undefined ? {} : { preview }),
    ...(typeof message?.timestamp === "number" && Number.isFinite(message.timestamp)
      ? { messageTimestamp: message.timestamp }
      : {}),
    ...revisionRecord(entry),
    ...webSearchRecord(entry),
  };
}

/** The custom entry type of a revision record (`/karst-page-record {token, revision}`). */
const REVISION_RECORD_TYPE = "karst-revision";

/** A custom payload the panel sees: a revision record's accepted revision id; a malformed one carries none. */
function revisionRecord(entry: Record<string, unknown>): { acceptedRevisionId?: string } {
  if (entry.type !== "custom" || entry.customType !== REVISION_RECORD_TYPE) return {};
  const data = entry.data;
  const id =
    data !== null && typeof data === "object"
      ? (data as { acceptedRevisionId?: unknown }).acceptedRevisionId
      : undefined;
  return typeof id === "string" && id.length >= 1 && id.length <= 256
    ? { acceptedRevisionId: id }
    : {};
}

/** The custom entry type of a reply's web search record (`{v: 1, reply, sources, blocks?}`). */
const WEB_SEARCH_RECORD_TYPE = "karst-web-search";

/**
 * A web search record's sources and reply timestamp, the second custom payload the panel sees:
 * each source's normalized URL and title only, never its quoted text or the record's blocks. A
 * source with another URL scheme, a malformed or over-long URL is dropped, a title is cut to its bound, and the
 * first `HELM_WEB_SOURCES_MAX` remain. A malformed record, or one left without sources, carries none.
 */
function webSearchRecord(entry: Record<string, unknown>): {
  webSources?: readonly HelmWebSourceV1[];
  webSourcesReply?: number;
} {
  if (entry.type !== "custom" || entry.customType !== WEB_SEARCH_RECORD_TYPE) return {};
  const data = entry.data;
  if (data === null || typeof data !== "object") return {};
  const { v, reply, sources } = data as { v?: unknown; reply?: unknown; sources?: unknown };
  if (v !== 1 || typeof reply !== "number" || !Number.isFinite(reply) || !Array.isArray(sources))
    return {};
  const shown: HelmWebSourceV1[] = [];
  for (const source of sources as unknown[]) {
    if (shown.length === HELM_WEB_SOURCES_MAX) break;
    if (source === null || typeof source !== "object") continue;
    const { url: raw, title } = source as { url?: unknown; title?: unknown };
    const url = typeof raw === "string" ? webSourceUrl(raw) : undefined;
    if (url === undefined) continue;
    shown.push(
      typeof title === "string" && title !== ""
        ? { url, title: title.slice(0, HELM_WEB_SOURCE_TITLE_MAX_CHARS) }
        : { url },
    );
  }
  return shown.length === 0 ? {} : { webSources: shown, webSourcesReply: reply };
}

/** Lenient projection of pinned Pi `get_tree` data. No arbitrary entry payload crosses to the panel. */
export function decodePiTreeData(value: unknown): HelmTreeV1 {
  const source = record(value, "Pi get_tree data", "pi", ["tree", "leafId"]);
  const entries: HelmTreeEntryV1[] = [];
  // Pre-order with an explicit stack: a long conversation is a deep chain (see `piTreeData`).
  const pending: { readonly node: unknown; readonly at: string }[] = [];
  const push = (nodes: unknown, at: string): void => {
    const items = list(nodes, at, (node) => node);
    for (let index = items.length - 1; index >= 0; index -= 1) {
      pending.push({ node: items[index], at: `${at}[${String(index)}]` });
    }
  };
  push(source.tree, "Pi get_tree data.tree");
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const node = record(next.node, next.at, "pi", ["entry", "children"]);
    entries.push(projectPiEntry(node.entry, `${next.at}.entry`, node.label));
    push(node.children, `${next.at}.children`);
  }
  return ownHelmTreeV1({ leafId: source.leafId, entries });
}

/** Lenient, bounded projection of Pi `get_entries` data, including partial `since` reads. */
export function decodePiEntriesData(value: unknown): HelmEntriesV1 {
  const at = "Pi get_entries data";
  const source = record(value, at, "pi", ["entries", "leafId"]);
  const entries = list(source.entries, `${at}.entries`, projectPiEntry);
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length)
    fail(`${at}.entries`, "has a duplicate id");
  return {
    leafId: source.leafId === null ? null : identifier(source.leafId, `${at}.leafId`, 256),
    entries,
  };
}

/** Exact catalogue result sent by the service; browser selectors never contain file paths. */
export function ownHelmSessionListV1(value: unknown): HelmSessionListV1 {
  const at = "helm session list";
  const source = record(value, at, "wire", ["sessions"], ["setAside"]);
  const sessions = list(source.sessions, `${at}.sessions`, (item, itemAt): HelmSessionRowV1 => {
    const row = record(
      item,
      itemAt,
      "wire",
      ["id", "preview", "created", "modified", "active", "persisted", "policy"],
      ["name", "parentSessionId", "busy", "inUse", "interrupted", "instructionSet", "owner"],
    );
    const policy = record(row.policy, `${itemAt}.policy`, "wire", ["refusedCommands"]);
    return {
      policy: {
        refusedCommands: list(
          policy.refusedCommands,
          `${itemAt}.policy.refusedCommands`,
          (entry, entryAt) => oneOf(entry, HELM_REFUSABLE_COMMANDS, entryAt),
        ),
      },
      id: identifier(row.id, `${itemAt}.id`, 256),
      preview: text(row.preview, `${itemAt}.preview`, 512),
      created: row.created === null ? null : text(row.created, `${itemAt}.created`, 128),
      modified: row.modified === null ? null : text(row.modified, `${itemAt}.modified`, 128),
      active: flag(row.active, `${itemAt}.active`),
      persisted: flag(row.persisted, `${itemAt}.persisted`),
      ...optional(row, "busy", flag, itemAt),
      ...optional(row, "inUse", flag, itemAt),
      ...optional(row, "interrupted", flag, itemAt),
      ...optional(row, "name", (entry, entryAt) => text(entry, entryAt, 256), itemAt),
      ...optional(row, "instructionSet", instructionSelection, itemAt),
      ...optional(
        row,
        "parentSessionId",
        (entry, entryAt) => identifier(entry, entryAt, 256),
        itemAt,
      ),
      ...optional(
        row,
        "owner",
        (entry, entryAt): HelmSessionOwnerV1 => {
          const kind = oneOf(
            record(entry, entryAt, "pi", ["kind"]).kind,
            ["program", "application"] as const,
            `${entryAt}.kind`,
          );
          if (kind === "application") {
            const owner = record(entry, entryAt, "wire", ["kind"], ["name"]);
            return { kind, ...optional(owner, "name", conversationAppName, entryAt) };
          }
          const owner = record(entry, entryAt, "wire", ["kind", "programId"]);
          return { kind, programId: identifier(owner.programId, `${entryAt}.programId`, 64) };
        },
        itemAt,
      ),
    };
  });
  if (new Set(sessions.map((row) => row.id)).size !== sessions.length)
    fail(`${at}.sessions`, "has a duplicate id");
  return {
    sessions,
    ...optional(
      source,
      "setAside",
      (entries, entriesAt): readonly HelmSessionSetAsideV1[] => {
        const rows = list(entries, entriesAt, (entry, entryAt): HelmSessionSetAsideV1 => {
          const aside = record(entry, entryAt, "wire", ["label", "folder", "reason"]);
          const bounded = (field: "label" | "folder" | "reason") => {
            const value = text(aside[field], `${entryAt}.${field}`, HELM_SET_ASIDE_MAX_CHARS);
            if (value === "") fail(`${entryAt}.${field}`, "must not be empty");
            return value;
          };
          return {
            label: bounded("label"),
            folder: bounded("folder"),
            reason: bounded("reason"),
          };
        });
        if (rows.length === 0 || rows.length > HELM_SET_ASIDE_MAX_ROWS)
          fail(entriesAt, `must hold 1 to ${String(HELM_SET_ASIDE_MAX_ROWS)} folders`);
        return rows;
      },
      at,
    ),
  };
}

/**
 * The Pi stdin line for an admitted command. `rpcId` is the service's own correlation id.
 * `extension_ui_response` carries the dialog id and is sent as-is.
 */
export function encodePiCommandLine(command: HelmPiCommandV1, rpcId: string): string {
  const body = command.type === "extension_ui_response" ? command : { ...command, id: rpcId };
  return `${JSON.stringify(body)}\n`;
}

export function isHelmPiCommand(command: HelmCommandV1): command is HelmBrowserPiCommandV1 {
  return !(HELM_PANEL_COMMAND_TYPES as readonly string[]).includes(command.type);
}

// ---------------------------------------------------------------------------------------------
// Commands (exact)
// ---------------------------------------------------------------------------------------------

/**
 * A person's shape answers (`confirm_operation`, `answer_preview`): one record per misfit or rename
 * question id, each with a string `action`; the service decodes each exactly against its contract.
 */
function shapeAnswers(
  source: Record<string, unknown>,
  at: string,
): {
  readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
  readonly renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
} {
  const answers = (key: "choices" | "renames", optional: readonly string[]) => {
    const value = source[key];
    if (value === null || typeof value !== "object" || Array.isArray(value))
      fail(`${at}.${key}`, "must be an object");
    for (const [id, answer] of Object.entries(value as object)) {
      if (
        typeof record(answer, `${at}.${key}[${JSON.stringify(id)}]`, "wire", ["action"], optional)
          .action !== "string"
      ) {
        fail(`${at}.${key}[${JSON.stringify(id)}].action`, "must be a string");
      }
    }
    return value;
  };
  return {
    ...(has(source, "choices")
      ? {
          choices: answers("choices", ["to", "value"]) as Readonly<
            Record<string, HistoryShapeMisfitChoiceV1>
          >,
        }
      : {}),
    ...(has(source, "renames")
      ? {
          renames: answers("renames", ["to"]) as Readonly<
            Record<string, HistoryShapeRenameAnswerV1>
          >,
        }
      : {}),
  };
}

const MESSAGE_APP_KEYS = Object.freeze(["appUse", "noApp"] as const);

/** The bytes each format starts with: PNG's signature, JPEG's start-of-image and next marker. */
const IMAGE_SIGNATURES: Readonly<Record<HelmImageAttachmentV1["mimeType"], readonly number[]>> = {
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/jpeg": [0xff, 0xd8, 0xff],
};
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;

/** An image of a message command: PNG or JPEG, valid base64 within its bound, its format's signature first. */
function imageAttachment(value: unknown, at: string): HelmImageAttachmentV1 {
  const source = record(value, at, "wire", ["type", "mimeType", "data"]);
  if (source.type !== "image") fail(`${at}.type`, 'must be "image"');
  const mimeType = oneOf(source.mimeType, ["image/png", "image/jpeg"] as const, `${at}.mimeType`);
  const data = text(source.data, `${at}.data`, HELM_IMAGE_BASE64_MAX_CHARS);
  if (data.length === 0 || data.length % 4 !== 0 || !BASE64.test(data))
    fail(`${at}.data`, "is not base64");
  const signature = IMAGE_SIGNATURES[mimeType];
  const head = atob(data.slice(0, 12));
  if (head.length < signature.length || signature.some((byte, i) => head.charCodeAt(i) !== byte))
    fail(`${at}.data`, `does not start with the ${mimeType} signature`);
  return { type: "image", mimeType, data };
}

/**
 * A text file of a message command: a name of 1 to {@link HELM_FILE_NAME_MAX_BYTES} UTF-8 bytes
 * that is one path segment: not `.` or `..`, and no `/`, `\` or NUL, so its `bash` path
 * `/attachments/<id>/<name>` names one file in its id's directory (a browser `File.name` has none).
 */
function fileAttachment(value: unknown, at: string): HelmFileAttachmentV1 {
  const source = record(value, at, "wire", ["name", "text"]);
  const name = text(source.name, `${at}.name`);
  if (name.length === 0) fail(`${at}.name`, "must be non-empty");
  if (name === "." || name === ".." || /[/\\\0]/u.test(name))
    fail(`${at}.name`, "must be one path segment: not . or .., and no /, \\ or NUL");
  if (utf8Bytes(name) > HELM_FILE_NAME_MAX_BYTES)
    throw new BoundError(`${at}.name exceeds ${String(HELM_FILE_NAME_MAX_BYTES)} bytes`);
  return { name, text: text(source.text, `${at}.text`) };
}

function commandBody(value: unknown, requestId: string): HelmCommandV1 {
  const head = record(value, "helm command", "pi", ["type"]);
  const type = head.type;
  if (typeof type !== "string") fail("helm command.type", "must be a string");
  if (!(HELM_COMMAND_TYPES as readonly string[]).includes(type)) {
    throw new HelmCommandRefusalError(
      "not-allowlisted",
      requestId,
      rawType(type),
      `command type ${JSON.stringify(rawType(type))} is not allowlisted`,
    );
  }
  const at = "helm command";
  const exact = (required: readonly string[], optionalKeys: readonly string[] = []) =>
    record(value, at, "wire", ["type", ...required], optionalKeys);
  const promptText = (source: Record<string, unknown>) =>
    text(source.message, `${at}.message`, HELM_COMMAND_MAX_BYTES);
  // The program codec decodes it exactly against its own byte bound (KST_PAGE_CONTEXT_MALFORMED detail on refusal).
  // A message's snapshot is captured at Send and names no targets: only an app result's does.
  const pageContext = (item: unknown, itemAt: string, targets = true): PageContextSnapshotV1 => {
    if (utf8Bytes(JSON.stringify(item) ?? "") > PAGE_CONTEXT_MAX_BYTES) {
      throw new BoundError(`${itemAt} exceeds ${String(PAGE_CONTEXT_MAX_BYTES)} bytes`);
    }
    try {
      const snapshot = decodePageContextV1(item);
      if (!targets && snapshot.targets.length > 0) throw new PageContextErrorV1("targets");
      return snapshot;
    } catch (error) {
      if (error instanceof PageContextErrorV1) fail(itemAt, `is malformed (${error.message})`);
      throw error;
    }
  };
  const messagePageContext = (item: unknown, itemAt: string) => pageContext(item, itemAt, false);
  const applicationNodes = (item: unknown, itemAt: string): readonly HelmApplicationNodeV1[] => {
    if (!Array.isArray(item)) fail(itemAt, "must be an array");
    if (item.length > NODE_PICKS_MAX)
      throw new BoundError(`${itemAt} exceeds ${String(NODE_PICKS_MAX)} nodes`);
    return item.map((entry: unknown, index) => {
      const nodeAt = `${itemAt}[${String(index)}]`;
      const source = record(entry, nodeAt, "wire", ["id", "kind", "name"]);
      return {
        id: identifier(source.id, `${nodeAt}.id`, NODE_PICK_ID_MAX_CHARS),
        kind: identifier(source.kind, `${nodeAt}.kind`, NODE_PICK_KIND_MAX_CHARS),
        name: text(source.name, `${nodeAt}.name`, NODE_PICK_NAME_MAX_CHARS),
      };
    });
  };
  const bounded = (max: number) => (item: unknown, itemAt: string) => identifier(item, itemAt, max);
  /** `command` with the decoded `references` of `source`, checked against its message, selections and nodes. */
  const withReferences = <
    C extends {
      readonly message: string;
      readonly pageContext?: PageContextSnapshotV1;
      readonly applicationNodes?: readonly HelmApplicationNodeV1[];
    },
  >(
    source: Record<string, unknown>,
    command: C,
  ): C =>
    has(source, "references")
      ? {
          ...command,
          references: references(source.references, `${at}.references`, {
            message: command.message,
            selections: command.pageContext?.selections.length ?? 0,
            nodes: command.applicationNodes?.length ?? 0,
          }),
        }
      : command;
  /** A message command's `HelmMessageAppV1`: `appUse` only false, `noApp` only true. */
  const messageApp = (source: Record<string, unknown>): HelmMessageAppV1 => {
    if (has(source, "appUse") && source.appUse !== false)
      fail(`${at}.appUse`, "must be false or absent");
    if (has(source, "noApp") && source.noApp !== true)
      fail(`${at}.noApp`, "must be true or absent");
    return {
      ...(source.appUse === false ? { appUse: false } : {}),
      ...(source.noApp === true ? { noApp: true } : {}),
    };
  };
  /** A message command's `images` and `files`, decoded exactly; at most {@link HELM_ATTACHMENTS_MAX} together. */
  const attachments = (
    source: Record<string, unknown>,
  ): {
    readonly images?: readonly HelmImageAttachmentV1[];
    readonly files?: readonly HelmFileAttachmentV1[];
  } => {
    const nonEmpty = <T>(value: unknown, itemAt: string, item: (v: unknown, a: string) => T) => {
      const decoded = list(value, itemAt, item);
      if (decoded.length === 0) fail(itemAt, "must hold at least one attachment, or be absent");
      return decoded;
    };
    const decoded = {
      ...optional(
        source,
        "images",
        (value, itemAt) => nonEmpty(value, itemAt, imageAttachment),
        at,
      ),
      ...optional(source, "files", (value, itemAt) => nonEmpty(value, itemAt, fileAttachment), at),
    };
    const total = (decoded.images?.length ?? 0) + (decoded.files?.length ?? 0);
    if (total > HELM_ATTACHMENTS_MAX)
      throw new BoundError(`${at} carries more than ${String(HELM_ATTACHMENTS_MAX)} attachments`);
    const fileBytes = (decoded.files ?? []).reduce(
      (sum, file) => sum + utf8Bytes(JSON.stringify(file.text)),
      0,
    );
    if (fileBytes > HELM_FILES_MAX_BYTES)
      throw new BoundError(
        `${at}.files exceed ${String(HELM_FILES_MAX_BYTES)} bytes of JSON-encoded text`,
      );
    return decoded;
  };
  const commandType = type as HelmCommandType;
  switch (commandType) {
    case "start":
    case "stop":
    case "abort":
    case "cancel":
    case "retry":
    case "clear_queue":
    case "get_state":
    case "get_messages":
    case "get_available_models":
    case "get_available_thinking_levels":
    case "get_commands":
    case "get_tree":
    case "catalog_components":
    case "delete_conversation":
      exact([]);
      return { type: commandType };
    case "source_list": {
      const request = record(
        exact(["request"]).request,
        `${at}.request`,
        "wire",
        [],
        ["view", "pathPrefix", "match", "limit", "cursor"],
      );
      const limit = has(request, "limit") ? count(request.limit, `${at}.request.limit`) : undefined;
      if (limit !== undefined && (limit < 1 || limit > 200))
        fail(`${at}.request.limit`, "must be 1..200");
      return {
        type: commandType,
        request: {
          ...optional(
            request,
            "view",
            (item, itemAt) => oneOf(item, ["accepted", "draft"] as const, itemAt),
            `${at}.request`,
          ),
          ...optional(
            request,
            "pathPrefix",
            (item, itemAt) => text(item, itemAt, PATH_MAX_CHARS),
            `${at}.request`,
          ),
          ...optional(
            request,
            "match",
            (item, itemAt) => text(item, itemAt, PATH_MAX_CHARS),
            `${at}.request`,
          ),
          ...(limit === undefined ? {} : { limit }),
          ...optional(
            request,
            "cursor",
            (item, itemAt) => identifier(item, itemAt, PATH_MAX_CHARS),
            `${at}.request`,
          ),
        },
      };
    }
    case "dismiss_editor_request":
      return { type: commandType, id: identifier(exact(["id"]).id, `${at}.id`, 256) };
    case "set_instruction_set":
      return {
        type: commandType,
        instructionSet: instructionSelection(
          exact(["instructionSet"]).instructionSet,
          `${at}.instructionSet`,
        ),
      };
    case "confirm_operation": {
      const source = exact(["operationId"], ["choices", "renames"]);
      const operationId = identifier(source.operationId, `${at}.operationId`, 64);
      // A tool invocation's held question, or a database row hold (`dbc1_`) the service routes.
      if (!/^(?:ati1|dbc1)_b3:[0-9a-f]{32}$/u.test(operationId))
        fail(`${at}.operationId`, "must be a tool invocation or database hold id");
      return { type: commandType, operationId, ...shapeAnswers(source, at) };
    }
    case "answer_preview": {
      const source = exact(["questionId"], ["consent", "choices", "renames"]);
      return {
        type: commandType,
        questionId: identifier(source.questionId, `${at}.questionId`, 128),
        ...optional(source, "consent", flag, at),
        ...shapeAnswers(source, at),
      };
    }
    case "app_started": {
      const source = exact(["requestId", "from", "visibility"]);
      return {
        type: commandType,
        requestId: identifier(source.requestId, `${at}.requestId`, 128),
        from: isAppSiteRouteV1(source.from)
          ? source.from
          : fail(`${at}.from`, "must be a path on the serving origin"),
        visibility: oneOf(source.visibility, APP_VISIBILITIES_V1, `${at}.visibility`),
      };
    }
    case "app_step": {
      const source = exact(["requestId", "index", "steps"]);
      const index = count(source.index, `${at}.index`);
      if (index >= APP_ACT_MAX_STEPS) fail(`${at}.index`, "must name one of the request's steps");
      const steps = ownAppStepResultsV1(source.steps, `${at}.steps`);
      if (steps.length !== index) fail(`${at}.steps`, "must hold the outcome of each earlier step");
      return {
        type: commandType,
        requestId: identifier(source.requestId, `${at}.requestId`, 128),
        index,
        steps,
      };
    }
    case "app_result": {
      const captured = has(head, "pageContext");
      const source = captured
        ? exact(
            ["requestId", "visibility", "token", "release", "pageContext"],
            ["steps", "interrupted", "settled", "pending"],
          )
        : exact(["requestId", "visibility", "unavailable"], ["steps"]);
      const common = {
        type: commandType,
        requestId: identifier(source.requestId, `${at}.requestId`, 128),
        visibility: oneOf(source.visibility, APP_VISIBILITIES_V1, `${at}.visibility`),
        ...optional(source, "steps", ownAppStepResultsV1, at),
      };
      if (!captured)
        return {
          ...common,
          unavailable: oneOf(source.unavailable, APP_UNAVAILABLE_V1, `${at}.unavailable`),
        };
      if (has(source, "interrupted") && source.interrupted !== true)
        fail(`${at}.interrupted`, "is true, or absent");
      return {
        ...common,
        token: identifier(source.token, `${at}.token`, 128),
        release: oneOf(source.release, APP_RELEASES_V1, `${at}.release`),
        pageContext: pageContext(source.pageContext, `${at}.pageContext`),
        ...(source.interrupted === true ? { interrupted: true as const } : {}),
        ...ownAppSettleV1(source.settled, source.pending, at),
      };
    }
    case "app_stop":
      return {
        type: commandType,
        requestId: identifier(exact(["requestId"]).requestId, `${at}.requestId`, 128),
      };
    case "navigate_tree":
      return {
        type: commandType,
        entryId: identifier(exact(["entryId"]).entryId, `${at}.entryId`, 256),
      };
    case "classifier_answer": {
      const source = exact(["turnId", "answer"]);
      return {
        type: commandType,
        turnId: identifier(source.turnId, `${at}.turnId`, 128),
        answer: classifierAnswer(source.answer, `${at}.answer`),
      };
    }
    case "classifier_route": {
      const source = exact([], ["route"]);
      if (!Object.hasOwn(source, "route") || source.route === undefined)
        return { type: commandType };
      return {
        type: commandType,
        route: source.route === null ? null : oneOf(source.route, HELM_ROUTES, `${at}.route`),
      };
    }
    case "send": {
      const source = exact(
        ["message"],
        [
          "whileRunning",
          "classifierForm",
          "pageContext",
          "applicationNodes",
          "references",
          ...MESSAGE_APP_KEYS,
        ],
      );
      return withReferences(source, {
        type: commandType,
        message: promptText(source),
        ...messageApp(source),
        ...optional(
          source,
          "whileRunning",
          (item, itemAt) => oneOf(item, ["steer", "follow-up"] as const, itemAt),
          at,
        ),
        ...optional(source, "classifierForm", classifierFormValues, at),
        ...optional(source, "pageContext", messagePageContext, at),
        ...optional(source, "applicationNodes", applicationNodes, at),
      });
    }
    case "prompt": {
      const source = exact(
        ["message"],
        [
          "streamingBehavior",
          "classifierForm",
          "pageContext",
          "applicationNodes",
          "references",
          "images",
          "files",
          ...MESSAGE_APP_KEYS,
        ],
      );
      return withReferences(source, {
        type: commandType,
        message: promptText(source),
        ...messageApp(source),
        ...attachments(source),
        ...optional(
          source,
          "streamingBehavior",
          (item, itemAt) => oneOf(item, ["steer", "followUp"] as const, itemAt),
          at,
        ),
        ...optional(source, "classifierForm", classifierFormValues, at),
        ...optional(source, "pageContext", messagePageContext, at),
        ...optional(source, "applicationNodes", applicationNodes, at),
      });
    }
    case "steer":
    case "follow_up": {
      const source = exact(
        ["message"],
        ["pageContext", "applicationNodes", "references", "images", "files", ...MESSAGE_APP_KEYS],
      );
      return withReferences(source, {
        type: commandType,
        message: promptText(source),
        ...messageApp(source),
        ...attachments(source),
        ...optional(source, "pageContext", messagePageContext, at),
        ...optional(source, "applicationNodes", applicationNodes, at),
      });
    }
    case "get_entries":
      return { type: commandType, ...optional(exact([], ["since"]), "since", bounded(256), at) };
    case "set_model": {
      const source = exact(["provider", "modelId"]);
      return {
        type: commandType,
        provider: identifier(source.provider, `${at}.provider`, 256),
        modelId: identifier(source.modelId, `${at}.modelId`, 256),
      };
    }
    case "set_thinking_level":
      return {
        type: commandType,
        level: oneOf(exact(["level"]).level, THINKING_LEVELS, `${at}.level`),
      };
    case "compact":
      return {
        type: commandType,
        ...optional(
          exact([], ["customInstructions"]),
          "customInstructions",
          (item, itemAt) => text(item, itemAt, HELM_COMMAND_MAX_BYTES),
          at,
        ),
      };
    case "fork":
      return {
        type: commandType,
        entryId: identifier(exact(["entryId"]).entryId, `${at}.entryId`, 256),
      };
    case "set_session_name":
      return { type: commandType, name: text(exact(["name"]).name, `${at}.name`, 256) };
    case "extension_ui_response": {
      const source = value as Record<string, unknown>;
      const id = (item: unknown) => identifier(item, `${at}.id`, 256);
      if (has(source, "value")) {
        const exactSource = exact(["id", "value"]);
        return {
          type: commandType,
          id: id(exactSource.id),
          value: text(exactSource.value, `${at}.value`, HELM_COMMAND_MAX_BYTES),
        };
      }
      if (has(source, "confirmed")) {
        const exactSource = exact(["id", "confirmed"]);
        return {
          type: commandType,
          id: id(exactSource.id),
          confirmed: flag(exactSource.confirmed, `${at}.confirmed`),
        };
      }
      const exactSource = exact(["id", "cancelled"]);
      if (exactSource.cancelled !== true) fail(`${at}.cancelled`, "must be true");
      return { type: commandType, id: id(exactSource.id), cancelled: true };
    }
  }
}

/** What a message's references are checked against: its text and how many selections and nodes it carries. */
export interface HelmReferenceScopeV1 {
  readonly message: string;
  readonly selections: number;
  readonly nodes: number;
}

/**
 * A message's references: at most {@link HELM_REFERENCES_MAX}; each spelling stands exactly once
 * as a whole token in the message and names one reference; an element's index names one of the
 * message's page selections and a node's one of its nodes, each named once.
 */
function references(
  value: unknown,
  at: string,
  command: HelmReferenceScopeV1,
): readonly HelmReferenceV1[] {
  if (!Array.isArray(value)) fail(at, "must be an array");
  if (value.length > HELM_REFERENCES_MAX)
    throw new BoundError(`${at} exceeds ${String(HELM_REFERENCES_MAX)} references`);
  const spellings = new Set<string>();
  const selections = new Set<number>();
  const nodes = new Set<number>();
  return Object.freeze(
    value.map((entry: unknown, index): HelmReferenceV1 => {
      const itemAt = `${at}[${String(index)}]`;
      const head = record(entry, itemAt, "pi", ["kind", "spelling"]);
      const kind = oneOf(
        head.kind,
        ["element", "node", "file", "catalog"] as const,
        `${itemAt}.kind`,
      );
      const field = { element: "selection", node: "node", file: "path", catalog: "name" }[kind];
      const source = record(entry, itemAt, "wire", ["kind", "spelling", field]);
      const spelling = text(source.spelling, `${itemAt}.spelling`);
      if (!isReferenceSpelling(spelling)) fail(`${itemAt}.spelling`, "is not a reference spelling");
      if (spellings.has(spelling)) fail(`${itemAt}.spelling`, "names a second reference");
      spellings.add(spelling);
      if (spellingCount(command.message, spelling) !== 1)
        fail(`${itemAt}.spelling`, "does not stand exactly once as a token in the message");
      switch (kind) {
        case "element": {
          const selection = count(source.selection, `${itemAt}.selection`);
          if (selection >= command.selections)
            fail(`${itemAt}.selection`, "names no page selection of the message");
          if (selections.has(selection)) fail(`${itemAt}.selection`, "is named twice");
          selections.add(selection);
          return Object.freeze({ kind, spelling, selection });
        }
        case "node": {
          const node = count(source.node, `${itemAt}.node`);
          if (node >= command.nodes)
            fail(`${itemAt}.node`, "names no application node of the message");
          if (nodes.has(node)) fail(`${itemAt}.node`, "is named twice");
          nodes.add(node);
          return Object.freeze({ kind, spelling, node });
        }
        case "file": {
          const path = text(source.path, `${itemAt}.path`, PATH_MAX_CHARS);
          if (!isProjectRelativePath(path))
            fail(`${itemAt}.path`, "is not a project-relative path");
          return Object.freeze({ kind, spelling, path });
        }
        case "catalog": {
          const name = text(source.name, `${itemAt}.name`);
          if (!isCatalogExportName(name)) fail(`${itemAt}.name`, "is not a catalog export name");
          return Object.freeze({ kind, spelling, name });
        }
      }
    }),
  );
}

/** Exact decode of references stored beside a message the service already received (its host queue). */
export function ownHelmReferencesV1(
  value: unknown,
  scope: HelmReferenceScopeV1,
): readonly HelmReferenceV1[] {
  return references(value, "references", scope);
}

/** Exact decode of a `catalog_components` reply's data. */
export function ownHelmCatalogComponentsV1(value: unknown): HelmCatalogComponentsV1 {
  const at = "catalog components";
  const source = record(value, at, "wire", ["components"]);
  if (!Array.isArray(source.components)) fail(`${at}.components`, "must be an array");
  if (source.components.length > HELM_CATALOG_COMPONENTS_MAX)
    fail(`${at}.components`, `exceeds ${String(HELM_CATALOG_COMPONENTS_MAX)} rows`);
  return Object.freeze({
    components: Object.freeze(
      source.components.map((row: unknown, index) => {
        const rowAt = `${at}.components[${String(index)}]`;
        const item = record(row, rowAt, "wire", ["name", "description"]);
        const name = text(item.name, `${rowAt}.name`);
        if (!isCatalogExportName(name)) fail(`${rowAt}.name`, "is not an export name");
        return Object.freeze({
          name,
          description: text(
            item.description,
            `${rowAt}.description`,
            HELM_CATALOG_DESCRIPTION_MAX_CHARS,
          ),
        });
      }),
    ),
  });
}

/** Exact decode of a parsed command request. Throws {@link HelmCommandRefusalError} only. */
export function ownHelmCommandRequestV1(value: unknown): HelmCommandRequestV1 {
  let requestId: string | null = null;
  let commandType: string | null = null;
  try {
    const source = record(
      value,
      "helm command request",
      "wire",
      ["id", "command"],
      ["expectedContextToken"],
    );
    const id = text(source.id, "helm command request.id", 128);
    if (!REQUEST_ID.test(id)) fail("helm command request.id", "is not a request id");
    requestId = id;
    const head = source.command;
    if (
      head !== null &&
      typeof head === "object" &&
      typeof (head as { type?: unknown }).type === "string"
    ) {
      commandType = rawType((head as { type: string }).type);
    }
    const result: HelmCommandRequestV1 = {
      id,
      command: commandBody(source.command, id),
      ...optional(
        source,
        "expectedContextToken",
        (item, at) => identifier(item, at, 128),
        "helm command request",
      ),
    };
    // The page context, the attached nodes and the attachments have their own bounds (checked
    // when decoded); the rest keeps the command limit.
    const {
      pageContext,
      applicationNodes: nodes,
      images,
      files,
      ...command
    } = result.command as HelmCommandV1 & {
      readonly pageContext?: PageContextSnapshotV1;
      readonly applicationNodes?: readonly HelmApplicationNodeV1[];
      readonly images?: readonly HelmImageAttachmentV1[];
      readonly files?: readonly HelmFileAttachmentV1[];
    };
    const attached =
      pageContext !== undefined ||
      nodes !== undefined ||
      images !== undefined ||
      files !== undefined;
    if (
      utf8Bytes(JSON.stringify(attached ? { ...result, command } : result)) > HELM_COMMAND_MAX_BYTES
    ) {
      throw new BoundError(`helm command request exceeds ${String(HELM_COMMAND_MAX_BYTES)} bytes`);
    }
    if (attached && utf8Bytes(JSON.stringify(result)) > HELM_COMMAND_BODY_MAX_BYTES) {
      throw new BoundError(
        `helm command request exceeds ${String(HELM_COMMAND_BODY_MAX_BYTES)} bytes`,
      );
    }
    return result;
  } catch (error) {
    if (error instanceof HelmCommandRefusalError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new HelmCommandRefusalError(
      error instanceof BoundError ? "oversize" : "malformed",
      requestId,
      commandType,
      detail,
    );
  }
}

/**
 * Exact decode of a request body. The body bound ({@link HELM_COMMAND_BODY_MAX_BYTES}) is checked
 * before parsing; the per-command bounds after.
 */
export function decodeHelmCommandRequestTextV1(body: string): HelmCommandRequestV1 {
  if (utf8Bytes(body) > HELM_COMMAND_BODY_MAX_BYTES) {
    throw new HelmCommandRefusalError(
      "oversize",
      null,
      null,
      `helm command request exceeds ${String(HELM_COMMAND_BODY_MAX_BYTES)} bytes`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new HelmCommandRefusalError("malformed", null, null, "helm command request is not JSON");
  }
  return ownHelmCommandRequestV1(parsed);
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

// ---------------------------------------------------------------------------------------------
// Service → browser records (exact)
// ---------------------------------------------------------------------------------------------

const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/;
const REPAIR_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function ownHelmDiagnosticV1(value: unknown): HelmDiagnosticV1 {
  const at = "helm diagnostic";
  const source = record(value, at, "wire", ["code", "fault", "message", "repair"]);
  const repair = record(source.repair, `${at}.repair`, "wire", ["id", "params"]);
  const code = identifier(source.code, `${at}.code`, 48);
  if (!DIAGNOSTIC_CODE.test(code)) fail(`${at}.code`, "is not a diagnostic code");
  const repairId = identifier(repair.id, `${at}.repair.id`, 128);
  if (!REPAIR_ID.test(repairId)) fail(`${at}.repair.id`, "is not a repair id");
  return {
    code,
    fault: oneOf(source.fault, ["user", "system"] as const, `${at}.fault`),
    message: identifier(source.message, `${at}.message`, HELM_MESSAGE_MAX_CHARS),
    repair: { id: repairId, params: jsonObject(repair.params, `${at}.repair.params`) },
  };
}

function activityDiagnostic(value: unknown, at: string): HelmActivityDiagnosticV1 {
  const source = record(value, at, "wire", ["code", "message"], ["repair"]);
  const code = identifier(source.code, `${at}.code`, 48);
  if (!DIAGNOSTIC_CODE.test(code)) fail(`${at}.code`, "is not a diagnostic code");
  const repair = has(source, "repair")
    ? record(source.repair, `${at}.repair`, "wire", ["id"], ["params"])
    : undefined;
  return {
    code,
    message: text(source.message, `${at}.message`, HELM_MESSAGE_MAX_CHARS),
    ...(repair === undefined
      ? {}
      : {
          repair: {
            id: identifier(repair.id, `${at}.repair.id`, 128),
            ...optional(repair, "params", json, `${at}.repair`),
          },
        }),
  };
}

export function ownHelmCommandResponseV1(value: unknown): HelmCommandResponseV1 {
  const at = "helm command response";
  const ok = record(value, at, "pi", ["ok"]).ok;
  if (ok === true) {
    const source = record(value, at, "wire", ["id", "ok", "command"], ["data"]);
    return {
      id: requestId(source.id, `${at}.id`),
      ok: true,
      command: oneOf(source.command, HELM_COMMAND_TYPES, `${at}.command`),
      ...optional(source, "data", json, at),
    };
  }
  if (ok !== false) fail(`${at}.ok`, "must be a boolean");
  const source = record(value, at, "wire", ["id", "ok", "failure"]);
  const kind = record(source.failure, `${at}.failure`, "pi", ["kind"]).kind;
  const id = source.id === null ? null : requestId(source.id, `${at}.id`);
  if (kind === "pi") {
    const failure = record(source.failure, `${at}.failure`, "wire", ["kind", "command", "error"]);
    return {
      id,
      ok: false,
      failure: {
        kind: "pi",
        command: oneOf(failure.command, HELM_PI_COMMAND_TYPES, `${at}.failure.command`),
        error: text(failure.error, `${at}.failure.error`, HELM_MESSAGE_MAX_CHARS),
      },
    };
  }
  if (kind !== "diagnostic") fail(`${at}.failure.kind`, "must be pi or diagnostic");
  const failure = record(source.failure, `${at}.failure`, "wire", ["kind", "diagnostic"]);
  return {
    id,
    ok: false,
    failure: { kind: "diagnostic", diagnostic: ownHelmDiagnosticV1(failure.diagnostic) },
  };
}

// ---------------------------------------------------------------------------------------------
// Conversation subscriptions and collection (exact)
// ---------------------------------------------------------------------------------------------

function distinctIds(ids: readonly string[], at: string): void {
  if (new Set(ids).size !== ids.length) fail(at, "repeats a conversation id");
}

function boundedList<T>(
  value: unknown,
  at: string,
  item: (value: unknown, at: string) => T,
): readonly T[] {
  if (Array.isArray(value) && value.length > CONVERSATION_LIST_MAX)
    fail(at, `exceeds ${String(CONVERSATION_LIST_MAX)} entries`);
  return list(value, at, item);
}

export function ownConversationSubscriptionsRequestV1(
  value: unknown,
): ConversationSubscriptionsRequestV1 {
  const at = "conversation subscriptions request";
  const source = record(value, at, "wire", [], ["subscribe", "unsubscribe"]);
  const subscribe = has(source, "subscribe")
    ? boundedList(source.subscribe, `${at}.subscribe`, (item, itemAt): ConversationSubscribeV1 => {
        const entry = record(item, itemAt, "wire", ["conversationId"], ["lastEventId"]);
        const lastEventId = has(entry, "lastEventId")
          ? text(entry.lastEventId, `${itemAt}.lastEventId`, 128)
          : undefined;
        if (lastEventId !== undefined) parseHelmEventIdV1(lastEventId);
        return {
          conversationId: ownConversationIdV1(entry.conversationId, `${itemAt}.conversationId`),
          ...(lastEventId === undefined ? {} : { lastEventId }),
        };
      })
    : undefined;
  const unsubscribe = has(source, "unsubscribe")
    ? boundedList(source.unsubscribe, `${at}.unsubscribe`, (item, itemAt) =>
        ownConversationIdV1(item, itemAt),
      )
    : undefined;
  const subscribed = subscribe?.map((entry) => entry.conversationId) ?? [];
  distinctIds(subscribed, `${at}.subscribe`);
  distinctIds(unsubscribe ?? [], `${at}.unsubscribe`);
  if (unsubscribe?.some((id) => subscribed.includes(id)))
    fail(at, "subscribes and unsubscribes the same conversation");
  return {
    ...(subscribe === undefined ? {} : { subscribe }),
    ...(unsubscribe === undefined ? {} : { unsubscribe }),
  };
}

export function ownConversationSubscriptionsReplyV1(
  value: unknown,
): ConversationSubscriptionsReplyV1 {
  const at = "conversation subscriptions reply";
  const ok = record(value, at, "pi", ["ok"]).ok;
  if (ok === true) {
    const source = record(value, at, "wire", ["ok", "subscriptions"]);
    const subscriptions = list(source.subscriptions, `${at}.subscriptions`, (item, itemAt) =>
      ownConversationIdV1(item, itemAt),
    );
    distinctIds(subscriptions, `${at}.subscriptions`);
    return { ok: true, subscriptions };
  }
  if (ok !== false) fail(`${at}.ok`, "must be a boolean");
  return {
    ok: false,
    error: ownHelmDiagnosticV1(record(value, at, "wire", ["ok", "error"]).error),
  };
}

export function ownConversationCreateRequestV1(value: unknown): ConversationCreateRequestV1 {
  const at = "conversation create request";
  const kind = oneOf(
    record(value, at, "pi", ["kind"]).kind,
    ["helm", "app", "program"] as const,
    `${at}.kind`,
  );
  if (kind === "helm") {
    const source = record(value, at, "wire", ["id", "kind"], ["route", "instructionSet"]);
    return {
      id: requestId(source.id, `${at}.id`),
      kind,
      ...optional(source, "route", (item, itemAt) => oneOf(item, HELM_ROUTES, itemAt), at),
      ...optional(source, "instructionSet", instructionSelection, at),
    };
  }
  if (kind === "program") {
    const source = record(value, at, "wire", ["id", "kind", "programId"]);
    return {
      id: requestId(source.id, `${at}.id`),
      kind,
      programId: identifier(source.programId, `${at}.programId`, 64),
    };
  }
  const source = record(
    value,
    at,
    "wire",
    ["id", "kind"],
    ["name", "conversationId", "route", "instructions", "policy"],
  );
  if (has(source, "name") && has(source, "conversationId"))
    fail(at, "names both name and conversationId");
  return {
    id: requestId(source.id, `${at}.id`),
    kind,
    ...optional(source, "name", conversationAppName, at),
    ...optional(source, "conversationId", ownConversationIdV1, at),
    ...optional(source, "route", (item, itemAt) => oneOf(item, HELM_ROUTES, itemAt), at),
    ...optional(
      source,
      "instructions",
      (item, itemAt) => utf8Text(item, itemAt, CONVERSATION_APP_INSTRUCTIONS_MAX_BYTES),
      at,
    ),
    ...optional(
      source,
      "policy",
      (item, itemAt) => oneOf(item, CONVERSATION_APP_POLICIES, itemAt),
      at,
    ),
  };
}

/** A string of at most `max` UTF-8 bytes. */
function utf8Text(value: unknown, at: string, max: number): string {
  const result = text(value, at);
  if (utf8Bytes(result) > max) fail(at, `exceeds ${String(max)} UTF-8 bytes`);
  return result;
}

function conversationAppName(value: unknown, at: string): string {
  const name = utf8Text(value, at, CONVERSATION_APP_NAME_MAX_BYTES);
  if (name.length === 0) fail(at, "must be non-empty");
  return name;
}

export function ownConversationCreateReplyV1(value: unknown): ConversationCreateReplyV1 {
  const at = "conversation create reply";
  const ok = record(value, at, "pi", ["ok"]).ok;
  if (ok === true) {
    const source = record(value, at, "wire", ["ok", "conversationId"], ["name"]);
    return {
      ok: true,
      conversationId: ownConversationIdV1(source.conversationId, `${at}.conversationId`),
      ...optional(source, "name", conversationAppName, at),
    };
  }
  if (ok !== false) fail(`${at}.ok`, "must be a boolean");
  return {
    ok: false,
    error: ownHelmDiagnosticV1(record(value, at, "wire", ["ok", "error"]).error),
  };
}

export function ownConversationSendDataV1(value: unknown): ConversationSendDataV1 {
  const at = "send data";
  return { queued: flag(record(value, at, "wire", ["queued"]).queued, `${at}.queued`) };
}

/** A `classifier_answer` response's `data`: undefined when the answer was accepted. */
export function ownClassifierAnswerDataV1(value: unknown): ClassifierAnswerDataV1 | undefined {
  if (value === undefined) return undefined;
  const at = "classifier_answer data";
  const source = record(value, at, "wire", ["accepted", "issues"]);
  if (source.accepted !== false) fail(`${at}.accepted`, "must be false");
  if (Array.isArray(source.issues) && source.issues.length > CLASSIFIER_FORM_MAX_NODES)
    fail(`${at}.issues`, `must hold at most ${String(CLASSIFIER_FORM_MAX_NODES)} issues`);
  const issues = list(source.issues, `${at}.issues`, (item, itemAt): ClassifierAnswerIssueV1 => {
    const issue = record(item, itemAt, "wire", ["path", "expected"]);
    return {
      path: list(issue.path, `${itemAt}.path`, (part, partAt) =>
        typeof part === "number"
          ? Number.isSafeInteger(part) && part >= 0
            ? part
            : fail(partAt, "must be an index")
          : text(part, partAt, CLASSIFIER_LABEL_MAX_CHARS),
      ),
      expected: identifier(issue.expected, `${itemAt}.expected`, CLASSIFIER_LABEL_MAX_CHARS),
    };
  });
  if (issues.length === 0) fail(`${at}.issues`, "must hold an issue");
  return { accepted: false, issues };
}

export function ownConversationForkDataV1(value: unknown): ConversationForkDataV1 {
  const at = "fork data";
  const source = record(value, at, "wire", ["conversationId"]);
  return { conversationId: ownConversationIdV1(source.conversationId, `${at}.conversationId`) };
}

function requestId(value: unknown, at: string): string {
  const id = text(value, at, 128);
  if (!REQUEST_ID.test(id)) fail(at, "is not a request id");
  return id;
}

const NOTICE_KINDS = [
  "activity",
  "browser-client-state",
  "browser-diagnostic",
  "ui-bootstrap",
  "dialog-cancelled",
  "dialog-timed-out",
  "editor-text-request",
  "extension-ui-unsupported",
  "unknown-pi-event",
  "session-ended",
  "command-refused",
  "notify",
  "extension-error",
  "compaction",
  "retry",
] as const;

export function ownHelmNoticeV1(value: unknown): HelmNotice {
  const at = "helm notice";
  const kind = oneOf(record(value, at, "pi", ["kind"]).kind, NOTICE_KINDS, `${at}.kind`);
  switch (kind) {
    case "activity": {
      const source = record(value, at, "wire", ["kind", "activityKind", "level", "summary"]);
      return {
        kind,
        activityKind: identifier(source.activityKind, `${at}.activityKind`, 128),
        level: oneOf(source.level, ["info", "warn", "error"] as const, `${at}.level`),
        summary: identifier(source.summary, `${at}.summary`, HELM_MESSAGE_MAX_CHARS),
      };
    }
    case "browser-client-state": {
      const source = record(
        value,
        at,
        "wire",
        ["kind", "browserClientId", "projectId", "candidateVersionId", "cursor", "outcome"],
        ["runningVersionId"],
      );
      const cursor = record(source.cursor, `${at}.cursor`, "wire", ["epoch", "seq"]);
      return {
        kind,
        browserClientId: identifier(source.browserClientId, `${at}.browserClientId`),
        projectId: identifier(source.projectId, `${at}.projectId`),
        candidateVersionId: identifier(source.candidateVersionId, `${at}.candidateVersionId`),
        cursor: {
          epoch: identifier(cursor.epoch, `${at}.cursor.epoch`),
          seq: count(cursor.seq, `${at}.cursor.seq`),
        },
        outcome: oneOf(source.outcome, ["installed", "held"] as const, `${at}.outcome`),
        ...optional(source, "runningVersionId", identifier, at),
      };
    }
    case "browser-diagnostic": {
      const source = record(
        value,
        at,
        "wire",
        [
          "kind",
          "browserClientId",
          "projectId",
          "versionId",
          "publicationRef",
          "params",
          "diagnostic",
        ],
        ["attemptId", "page"],
      );
      return {
        kind,
        browserClientId: identifier(source.browserClientId, `${at}.browserClientId`),
        projectId: identifier(source.projectId, `${at}.projectId`),
        versionId: identifier(source.versionId, `${at}.versionId`),
        publicationRef: identifier(source.publicationRef, `${at}.publicationRef`),
        ...optional(source, "attemptId", identifier, at),
        ...optional(source, "page", (value, path) => identifier(value, path, 200), at),
        params: jsonObject(source.params, `${at}.params`),
        diagnostic: activityDiagnostic(source.diagnostic, `${at}.diagnostic`),
      };
    }
    case "ui-bootstrap": {
      const source = record(
        value,
        at,
        "wire",
        ["kind", "activityKind"],
        ["attemptId", "outcome", "fragmentId", "boundary", "diagnostic"],
      );
      const boundary =
        has(source, "boundary") && source.boundary !== null
          ? record(source.boundary, `${at}.boundary`, "wire", ["declarationSlot", "siteId"])
          : undefined;
      return {
        kind,
        activityKind: oneOf(
          source.activityKind,
          [
            "ssr-pending-activation",
            "ui-bootstrap-failed",
            "ui-bootstrap-fragment-failed",
            "ui-bootstrap-handled-error",
            "ui-bootstrap-recovery",
          ] as const,
          `${at}.activityKind`,
        ),
        ...optional(source, "attemptId", identifier, at),
        ...optional(source, "outcome", identifier, at),
        ...optional(source, "fragmentId", identifier, at),
        ...(has(source, "boundary")
          ? {
              boundary:
                boundary === undefined
                  ? null
                  : {
                      declarationSlot: identifier(
                        boundary.declarationSlot,
                        `${at}.boundary.declarationSlot`,
                      ),
                      siteId: identifier(boundary.siteId, `${at}.boundary.siteId`),
                    },
            }
          : {}),
        ...(has(source, "diagnostic")
          ? { diagnostic: activityDiagnostic(source.diagnostic, `${at}.diagnostic`) }
          : {}),
      };
    }
    case "dialog-cancelled":
    case "dialog-timed-out": {
      const source = record(value, at, "wire", ["kind", "requestId", "method", "title"]);
      return {
        kind,
        requestId: identifier(source.requestId, `${at}.requestId`),
        method: oneOf(source.method, DIALOG_METHODS, `${at}.method`),
        title: text(source.title, `${at}.title`, HELM_MESSAGE_MAX_CHARS),
      };
    }
    case "editor-text-request": {
      const source = record(value, at, "wire", ["kind", "requestId", "text"]);
      return {
        kind,
        requestId: identifier(source.requestId, `${at}.requestId`),
        text: text(source.text, `${at}.text`, HELM_COMMAND_MAX_BYTES),
      };
    }
    case "extension-ui-unsupported": {
      const source = record(value, at, "wire", ["kind", "method", "requestId"]);
      return {
        kind,
        method: oneOf(
          source.method,
          ["setStatus", "setWidget", "setTitle"] as const,
          `${at}.method`,
        ),
        requestId: identifier(source.requestId, `${at}.requestId`),
      };
    }
    case "unknown-pi-event": {
      const source = record(value, at, "wire", ["kind", "reason", "rawType"]);
      return {
        kind,
        reason: oneOf(
          source.reason,
          ["unrecognized", "malformed", "unmatched"] as const,
          `${at}.reason`,
        ),
        rawType: source.rawType === null ? null : rawTypeText(source.rawType, `${at}.rawType`),
      };
    }
    case "session-ended": {
      const source = record(value, at, "wire", ["kind", "exitCode", "signal"], ["diagnostic"]);
      if (source.exitCode !== null && !Number.isSafeInteger(source.exitCode))
        fail(`${at}.exitCode`, "must be an integer or null");
      return {
        kind,
        exitCode: source.exitCode as number | null,
        signal: source.signal === null ? null : identifier(source.signal, `${at}.signal`, 32),
        ...(has(source, "diagnostic")
          ? { diagnostic: ownHelmDiagnosticV1(source.diagnostic) }
          : {}),
      };
    }
    case "command-refused": {
      const source = record(value, at, "wire", ["kind", "requestId", "diagnostic"]);
      return {
        kind,
        requestId:
          source.requestId === null ? null : requestId(source.requestId, `${at}.requestId`),
        diagnostic: ownHelmDiagnosticV1(source.diagnostic),
      };
    }
    case "notify": {
      const source = record(value, at, "wire", ["kind", "level", "message"]);
      return {
        kind,
        level: oneOf(source.level, ["info", "warning", "error"] as const, `${at}.level`),
        message: text(source.message, `${at}.message`),
      };
    }
    case "extension-error": {
      const source = record(value, at, "wire", ["kind", "extensionPath", "event", "error"]);
      return {
        kind,
        extensionPath: text(source.extensionPath, `${at}.extensionPath`),
        event: text(source.event, `${at}.event`),
        error: text(source.error, `${at}.error`),
      };
    }
    case "compaction": {
      const source = record(
        value,
        at,
        "wire",
        ["kind", "reason", "outcome"],
        ["tokensBefore", "errorMessage"],
      );
      return {
        kind,
        reason: oneOf(source.reason, COMPACTION_REASONS, `${at}.reason`),
        outcome: oneOf(
          source.outcome,
          ["started", "completed", "aborted", "failed"] as const,
          `${at}.outcome`,
        ),
        ...optional(source, "tokensBefore", finite, at),
        ...optional(source, "errorMessage", text, at),
      };
    }
    case "retry": {
      const source = record(
        value,
        at,
        "wire",
        ["kind", "source", "outcome"],
        ["attempt", "maxAttempts", "delayMs", "errorMessage"],
      );
      return {
        kind,
        source: oneOf(
          source.source,
          ["summarization", "compaction", "branchSummary"] as const,
          `${at}.source`,
        ),
        outcome: oneOf(
          source.outcome,
          ["scheduled", "attempting", "finished"] as const,
          `${at}.outcome`,
        ),
        ...optional(source, "attempt", count, at),
        ...optional(source, "maxAttempts", count, at),
        ...optional(source, "delayMs", finite, at),
        ...optional(source, "errorMessage", text, at),
      };
    }
  }
}

const ACTION_TYPES = [
  "app-request-opened",
  "app-request-closed",
  "question-opened",
  "question-resolved",
  "preview-type-errors",
  "starting",
  "started",
  "karst-key-switch",
  "ended",
  "attachment",
  "hydrate-state",
  "hydrate-messages",
  "replace-conversation",
  "tree-updated",
  "context-invalidated",
  "dialog-resolved",
  "editor-text-dismissed",
  "classifier-turn",
  "classifier-waiting",
  "host-queue-updated",
  "programs-updated",
  "route-updated",
  "next-steps-updated",
  "context-usage-updated",
  "continuation",
  "notice",
] as const;

function classifierTurn(value: unknown, at: string): HelmClassifierTurnV1 {
  const source = record(value, at, "wire", ["turnId", "mode", "stage"]);
  return {
    turnId: identifier(source.turnId, `${at}.turnId`, 128),
    mode: oneOf(source.mode, ["chat", "generation"] as const, `${at}.mode`),
    stage: oneOf(
      source.stage,
      ["running", "recording", "handing-off", "selecting-context"] as const,
      `${at}.stage`,
    ),
  };
}

function classifierWaiting(value: unknown, at: string): HelmClassifierWaitingV1 {
  const source = record(value, at, "wire", ["runId", "turnId"]);
  return {
    runId: identifier(source.runId, `${at}.runId`, 128),
    turnId: identifier(source.turnId, `${at}.turnId`, 128),
  };
}

/** A message's `classifierForm`: the open question's turn and the form's values as JSON; the request bound caps their size. */
function classifierFormValues(value: unknown, at: string): HelmClassifierFormValuesV1 {
  const source = record(value, at, "wire", ["turnId", "values"]);
  return {
    turnId: identifier(source.turnId, `${at}.turnId`, 128),
    values: json(source.values, `${at}.values`),
  };
}

/** A `ClassifierAnswerV1`: exactly one of `option`, `confirm`, `value` or `cancel`. */
function classifierAnswer(value: unknown, at: string): ClassifierAnswerV1 {
  const source = record(value, at, "wire", [], ["option", "confirm", "value", "cancel"]);
  const keys = Object.keys(source).filter((key) => source[key] !== undefined);
  if (keys.length !== 1) fail(at, "must hold exactly one of option, confirm, value or cancel");
  switch (keys[0]) {
    case "option":
      return { option: identifier(source.option, `${at}.option`, 256) };
    case "confirm":
      return { confirm: flag(source.confirm, `${at}.confirm`) };
    case "value":
      return { value: json(source.value, `${at}.value`) };
    default:
      if (source.cancel !== true) fail(`${at}.cancel`, "must be true");
      return { cancel: true };
  }
}

const CLASSIFIER_FORM_NODE_KINDS = [
  "object",
  "array",
  "text",
  "number",
  "boolean",
  "date",
  "choice",
  "multi-choice",
  "constant",
] as const;
const CLASSIFIER_FORM_OPTION_KINDS = ["null", "string", "number", "boolean"] as const;

function classifierLabel(value: unknown, at: string): string {
  return identifier(value, at, CLASSIFIER_LABEL_MAX_CHARS);
}

/** A list of 1 to 64 options with distinct keys. */
function classifierOptions(value: unknown, at: string): readonly HelmClassifierOptionV1[] {
  const options = list(value, at, (item, itemAt): HelmClassifierOptionV1 => {
    const option = record(item, itemAt, "wire", ["key", "label"]);
    return {
      key: identifier(option.key, `${itemAt}.key`, 256),
      label: classifierLabel(option.label, `${itemAt}.label`),
    };
  });
  if (options.length === 0 || options.length > HELM_CLASSIFIER_MAX_OPTIONS)
    fail(at, `must hold 1 to ${String(HELM_CLASSIFIER_MAX_OPTIONS)} options`);
  if (new Set(options.map((option) => option.key)).size !== options.length)
    fail(at, "has a duplicate key");
  return options;
}

/** An `input` form's definition: at most 256 nodes, node 0 the root object, every parent an earlier object or array. */
function classifierFormDefinition(value: unknown, at: string): ClassifierInputFormDefinitionV1 {
  const source = record(value, at, "wire", ["wrapped", "nodes"]);
  if (
    !Array.isArray(source.nodes) ||
    source.nodes.length === 0 ||
    source.nodes.length > CLASSIFIER_FORM_MAX_NODES
  ) {
    fail(`${at}.nodes`, `must hold 1 to ${String(CLASSIFIER_FORM_MAX_NODES)} nodes`);
  }
  const nodes = list(source.nodes, `${at}.nodes`, (item, itemAt): ClassifierInputFormNodeV1 => {
    const node = record(
      item,
      itemAt,
      "wire",
      ["kind", "parent", "name", "required", "options", "optionKinds"],
      ["nullable", "multiline", "withTime"],
    );
    const options = list(node.options, `${itemAt}.options`, (option, optionAt) =>
      text(option, optionAt, CLASSIFIER_LABEL_MAX_CHARS),
    );
    const optionKinds = list(node.optionKinds, `${itemAt}.optionKinds`, (kind, kindAt) =>
      oneOf(kind, CLASSIFIER_FORM_OPTION_KINDS, kindAt),
    );
    if (options.length > CLASSIFIER_FORM_NODE_MAX_OPTIONS)
      fail(
        `${itemAt}.options`,
        `must hold at most ${String(CLASSIFIER_FORM_NODE_MAX_OPTIONS)} options`,
      );
    if (optionKinds.length !== options.length) fail(`${itemAt}.optionKinds`, "must match options");
    if (!Number.isSafeInteger(node.parent)) fail(`${itemAt}.parent`, "must be an integer");
    return {
      kind: oneOf(node.kind, CLASSIFIER_FORM_NODE_KINDS, `${itemAt}.kind`),
      parent: node.parent as number,
      name: text(node.name, `${itemAt}.name`, CLASSIFIER_LABEL_MAX_CHARS),
      required: flag(node.required, `${itemAt}.required`),
      ...optional(node, "nullable", flag, itemAt),
      ...optional(node, "multiline", flag, itemAt),
      ...optional(node, "withTime", flag, itemAt),
      options,
      optionKinds,
    };
  });
  nodes.forEach((node, index) => {
    if (
      index === 0
        ? node.parent !== -1 || node.kind !== "object"
        : node.parent < 0 ||
          node.parent >= index ||
          (nodes[node.parent]!.kind !== "object" && nodes[node.parent]!.kind !== "array")
    ) {
      fail(
        `${at}.nodes[${String(index)}].parent`,
        index === 0 ? "must be -1 on the root object" : "must name an earlier object or array node",
      );
    }
  });
  // The form reads an array's element and a wrapped root's `value` as their first child.
  const children = nodes.map((): number[] => []);
  nodes.forEach((node, index) => {
    if (index > 0) children[node.parent]!.push(index);
  });
  nodes.forEach((node, index) => {
    if (node.kind === "array" && children[index]!.length !== 1)
      fail(`${at}.nodes[${String(index)}]`, "must be an array with exactly one element node");
  });
  const wrapped = flag(source.wrapped, `${at}.wrapped`);
  if (wrapped && (children[0]!.length !== 1 || nodes[children[0]![0]!]!.name !== "value")) {
    fail(`${at}.nodes`, "must give a wrapped root exactly one child named value");
  }
  return { wrapped, nodes };
}

function classifierForm(value: unknown, at: string): ClassifierFormV1 {
  const kind = oneOf(
    record(value, at, "pi", ["kind"]).kind,
    ["pick", "confirm", "input"] as const,
    `${at}.kind`,
  );
  switch (kind) {
    case "pick":
      return {
        kind,
        options: classifierOptions(
          record(value, at, "wire", ["kind", "options"]).options,
          `${at}.options`,
        ),
      };
    case "confirm": {
      const source = record(value, at, "wire", ["kind", "summary", "approve", "reject"]);
      return {
        kind,
        summary: text(source.summary, `${at}.summary`, CLASSIFIER_SUMMARY_MAX_CHARS),
        approve: classifierLabel(source.approve, `${at}.approve`),
        reject: classifierLabel(source.reject, `${at}.reject`),
      };
    }
    case "input": {
      const source = record(value, at, "wire", [
        "kind",
        "step",
        "definition",
        "labels",
        "optionLabels",
        "values",
      ]);
      const labels = list(source.labels, `${at}.labels`, (item, itemAt) => {
        const label = record(item, itemAt, "wire", ["path", "label"]);
        return {
          path: text(label.path, `${itemAt}.path`, CLASSIFIER_LABEL_MAX_CHARS),
          label: classifierLabel(label.label, `${itemAt}.label`),
        };
      });
      const optionLabels = list(source.optionLabels, `${at}.optionLabels`, (item, itemAt) => {
        const label = record(item, itemAt, "wire", ["path", "option", "label"]);
        return {
          path: text(label.path, `${itemAt}.path`, CLASSIFIER_LABEL_MAX_CHARS),
          option: text(label.option, `${itemAt}.option`, CLASSIFIER_LABEL_MAX_CHARS),
          label: classifierLabel(label.label, `${itemAt}.label`),
        };
      });
      if (labels.length > CLASSIFIER_FORM_MAX_NODES)
        fail(`${at}.labels`, `must hold at most ${String(CLASSIFIER_FORM_MAX_NODES)} labels`);
      if (optionLabels.length > CLASSIFIER_FORM_MAX_NODES * CLASSIFIER_FORM_NODE_MAX_OPTIONS)
        fail(`${at}.optionLabels`, "has too many labels");
      return {
        kind,
        step: oneOf(
          source.step,
          ["fields", "pages", "targets", "rows", "places"] as const,
          `${at}.step`,
        ),
        definition: classifierFormDefinition(source.definition, `${at}.definition`),
        labels,
        optionLabels,
        values: json(source.values, `${at}.values`),
      };
    }
  }
}

/** The option keys a form offers: a pick's options, or the options of an `input` form's choice nodes. */
function classifierFormKeys(form: ClassifierFormV1): ReadonlySet<string> {
  switch (form.kind) {
    case "pick":
      return new Set(form.options.map((option) => option.key));
    case "confirm":
      return new Set();
    case "input":
      return new Set(form.definition.nodes.flatMap((node) => node.options));
  }
}

/** Page targets: distinct keys the form offers, each with 1 to 8 strictly decoded occurrences. */
function classifierPageTargets(
  value: unknown,
  at: string,
  form: ClassifierFormV1,
): readonly HelmClassifierPageTargetV1[] {
  const keys = classifierFormKeys(form);
  // Distinct keys of the form: no more targets than options, each key within the form's own key bound.
  if (Array.isArray(value) && value.length > keys.size)
    fail(at, `must hold at most ${String(keys.size)} targets, one per option`);
  const targets = list(value, at, (item, itemAt): HelmClassifierPageTargetV1 => {
    const target = record(item, itemAt, "wire", ["key", "occurrences"]);
    const key =
      form.kind === "pick"
        ? identifier(target.key, `${itemAt}.key`, 256)
        : text(target.key, `${itemAt}.key`, CLASSIFIER_LABEL_MAX_CHARS);
    if (!keys.has(key)) fail(`${itemAt}.key`, "must name an option of the form");
    const occurrences = list(
      target.occurrences,
      `${itemAt}.occurrences`,
      (occurrence, occurrenceAt) => {
        try {
          return decodeSourceOccurrenceV1(occurrence, occurrenceAt);
        } catch (error) {
          if (error instanceof PageContextErrorV1) fail(error.field, "must be a page occurrence");
          throw error;
        }
      },
    );
    if (
      occurrences.length === 0 ||
      occurrences.length > HELM_CLASSIFIER_PAGE_TARGET_MAX_OCCURRENCES
    ) {
      fail(
        `${itemAt}.occurrences`,
        `must hold 1 to ${String(HELM_CLASSIFIER_PAGE_TARGET_MAX_OCCURRENCES)} occurrences`,
      );
    }
    return { key, occurrences };
  });
  if (new Set(targets.map((target) => target.key)).size !== targets.length)
    fail(at, "has a duplicate key");
  return targets;
}

function classifierPending(value: unknown, at: string): HelmClassifierPendingV2 {
  const owned = record(value, at, "wire", ["question", "form", "state"], ["note", "pageTargets"]);
  const form = classifierForm(owned.form, `${at}.form`);
  return {
    question: identifier(owned.question, `${at}.question`, HELM_MESSAGE_MAX_CHARS),
    form,
    ...optional(
      owned,
      "note",
      (item, itemAt) => identifier(item, itemAt, HELM_MESSAGE_MAX_CHARS),
      at,
    ),
    ...optional(
      owned,
      "pageTargets",
      (item, itemAt) => classifierPageTargets(item, itemAt, form),
      at,
    ),
    state: json(owned.state, `${at}.state`),
  };
}

/** Exact decode of a pending classifier question (a record's `pending`, or one a controller state keeps). */
export function ownHelmClassifierPendingV2(value: unknown): HelmClassifierPendingV2 {
  return classifierPending(value, "Classifier pending question");
}

/**
 * Exact decode of a `karst-classifier` record's `details`. The panel renders a record that fails it as a
 * plain custom message; the host never records one that fails it. A format-2 record fails it.
 */
export function ownHelmClassifierRecordV1(value: unknown): HelmClassifierRecordV1 {
  const at = "Classifier record";
  const source = record(
    value,
    at,
    "wire",
    ["format", "turnId", "startedAt", "mode", "route", "request", "outcome", "trace"],
    ["answer", "pending", "pageSnapshotId", "runId"],
  );
  if (source.format !== 3) fail(`${at}.format`, "must be 3");
  const outcomeSource = record(
    source.outcome,
    `${at}.outcome`,
    "wire",
    ["next", "summary"],
    ["diagnostic"],
  );
  const next = oneOf(
    outcomeSource.next,
    ["done", "pending", "refused", "handoff"] as const,
    `${at}.outcome.next`,
  );
  const outcome = {
    next,
    summary: text(outcomeSource.summary, `${at}.outcome.summary`, CLASSIFIER_SUMMARY_MAX_CHARS),
    ...(has(outcomeSource, "diagnostic")
      ? { diagnostic: ownHelmDiagnosticV1(outcomeSource.diagnostic) }
      : {}),
  };
  const pending = has(source, "pending")
    ? classifierPending(source.pending, `${at}.pending`)
    : undefined;
  if ((next === "pending") !== (pending !== undefined))
    fail(`${at}.pending`, "must be present exactly when the outcome is pending");
  const answer = has(source, "answer")
    ? (() => {
        const owned = record(source.answer, `${at}.answer`, "wire", ["turnId", "answer"]);
        return {
          turnId: identifier(owned.turnId, `${at}.answer.turnId`, 128),
          answer: classifierAnswer(owned.answer, `${at}.answer.answer`),
        };
      })()
    : undefined;
  return {
    format: 3,
    turnId: identifier(source.turnId, `${at}.turnId`, 128),
    startedAt: count(source.startedAt, `${at}.startedAt`),
    mode: oneOf(source.mode, ["chat", "generation"] as const, `${at}.mode`),
    route: oneOf(
      source.route,
      ["classifier-then-agent", "classifier-only"] as const,
      `${at}.route`,
    ),
    request: text(source.request, `${at}.request`, HELM_CLASSIFIER_REQUEST_MAX_CHARS),
    ...(answer === undefined ? {} : { answer }),
    outcome,
    ...(pending === undefined ? {} : { pending }),
    ...optional(
      source,
      "pageSnapshotId",
      (item, itemAt) => {
        if (pending === undefined) fail(itemAt, "is present only with pending");
        return identifier(item, itemAt, 128);
      },
      at,
    ),
    ...optional(source, "runId", (item, itemAt) => identifier(item, itemAt, 128), at),
    trace: json(source.trace, `${at}.trace`),
  };
}

const CLASSIFIER_TRACE_TEXT_MAX_CHARS = 4096;

function classifierProbability(value: unknown, at: string): number {
  const result = finite(value, at);
  if (result < 0 || result > 1) fail(at, "must be a probability in [0, 1]");
  return result;
}

function classifierTraceText(value: unknown, at: string): string {
  return text(value, at, CLASSIFIER_TRACE_TEXT_MAX_CHARS);
}

function classifierTraceKey(value: unknown, at: string): string {
  return identifier(value, at, 256);
}

function classifierTraceOption(value: unknown, at: string): HelmClassifierTraceOptionV1 {
  const source = record(value, at, "wire", ["key", "label"]);
  return {
    key: classifierTraceKey(source.key, `${at}.key`),
    label: classifierTraceText(source.label, `${at}.label`),
  };
}

function classifierTraceQuestion(value: unknown, at: string): HelmClassifierTraceQuestionV1 {
  const source = record(value, at, "wire", ["id", "group", "label", "type", "used"], ["answer"]);
  const type = oneOf(source.type, ["choice", "noul"] as const, `${at}.type`);
  const answer = !has(source, "answer")
    ? undefined
    : type === "noul"
      ? (() => {
          const owned = record(source.answer, `${at}.answer`, "wire", ["yes"]);
          return { yes: classifierProbability(owned.yes, `${at}.answer.yes`) };
        })()
      : (() => {
          const owned = record(source.answer, `${at}.answer`, "wire", ["options", "top"]);
          const top = list(owned.top, `${at}.answer.top`, (item, itemAt) => {
            const option = record(item, itemAt, "wire", ["key", "label", "probability"]);
            return {
              key: classifierTraceKey(option.key, `${itemAt}.key`),
              label: classifierTraceText(option.label, `${itemAt}.label`),
              probability: classifierProbability(option.probability, `${itemAt}.probability`),
            };
          });
          if (top.length > 3) fail(`${at}.answer.top`, "holds at most 3 options");
          return { options: count(owned.options, `${at}.answer.options`), top };
        })();
  return {
    id: classifierTraceKey(source.id, `${at}.id`),
    group: classifierTraceKey(source.group, `${at}.group`),
    label: classifierTraceText(source.label, `${at}.label`),
    type,
    ...(answer === undefined ? {} : { answer }),
    used: flag(source.used, `${at}.used`),
  };
}

function classifierTraceProblem(value: unknown, at: string): HelmClassifierTraceProblemV1 {
  const kind = oneOf(
    record(value, at, "pi", ["kind"]).kind,
    ["tie", "missing", "uncovered"] as const,
    `${at}.kind`,
  );
  if (kind === "uncovered") {
    // The controller copies every problem with an `options` list; an uncovered one's is empty.
    const source = record(value, at, "wire", ["kind", "label", "code", "reason"], ["options"]);
    if (has(source, "options") && (!Array.isArray(source.options) || source.options.length !== 0))
      fail(`${at}.options`, "must be empty");
    return {
      kind,
      label: classifierTraceText(source.label, `${at}.label`),
      code: classifierTraceKey(source.code, `${at}.code`),
      reason: classifierTraceText(source.reason, `${at}.reason`),
    };
  }
  const source = record(value, at, "wire", ["kind", "question", "label", "required", "options"]);
  const options = list(source.options, `${at}.options`, classifierTraceOption);
  const label = classifierTraceText(source.label, `${at}.label`);
  const required = flag(source.required, `${at}.required`);
  if (kind === "tie")
    return {
      kind,
      question: classifierTraceKey(source.question, `${at}.question`),
      label,
      required,
      options,
    };
  return {
    kind,
    question:
      source.question === null ? null : classifierTraceKey(source.question, `${at}.question`),
    label,
    required,
    options,
  };
}

function classifierTraceReview(value: unknown, at: string): HelmClassifierTraceReviewV1 {
  const source = record(
    value,
    at,
    "wire",
    ["round", "questions", "verdict"],
    ["unsatisfied", "added"],
  );
  const round = count(source.round, `${at}.round`);
  if (round < 1) fail(`${at}.round`, "must be at least 1");
  return {
    round,
    questions: list(source.questions, `${at}.questions`, classifierTraceQuestion),
    ...(has(source, "unsatisfied")
      ? {
          unsatisfied:
            source.unsatisfied === null
              ? null
              : classifierTraceText(source.unsatisfied, `${at}.unsatisfied`),
        }
      : {}),
    ...optional(source, "added", (item, itemAt) => list(item, itemAt, classifierTraceKey), at),
    verdict: oneOf(
      source.verdict,
      ["done", "continue", "unsupported", "round-budget", "unchanged", "tie"] as const,
      `${at}.verdict`,
    ),
  };
}

function classifierTraceRequest(value: unknown, at: string): HelmClassifierTraceRequestV1 {
  const source = record(value, at, "wire", ["purpose", "questions", "estimatedTokens", "usage"]);
  const usage =
    source.usage === null
      ? null
      : (() => {
          const owned = record(source.usage, `${at}.usage`, "wire", [
            "inputTokens",
            "outputTokens",
          ]);
          return {
            inputTokens: count(owned.inputTokens, `${at}.usage.inputTokens`),
            outputTokens: count(owned.outputTokens, `${at}.usage.outputTokens`),
          };
        })();
  return {
    purpose: classifierTraceKey(source.purpose, `${at}.purpose`),
    questions: count(source.questions, `${at}.questions`),
    estimatedTokens: count(source.estimatedTokens, `${at}.estimatedTokens`),
    usage,
  };
}

function classifierTraceScope(value: unknown, at: string): HelmClassifierTraceScopeV1 {
  const source = record(
    value,
    at,
    "wire",
    ["asked", "nodes", "questions", "yes", "yesCount"],
    ["skipped", "fallback", "closure", "widened", "page"],
  );
  const yes = list(source.yes, `${at}.yes`, classifierTraceKey);
  const yesCount = count(source.yesCount, `${at}.yesCount`);
  if (yes.length > HELM_CLASSIFIER_TRACE_SCOPE_YES_MAX)
    fail(`${at}.yes`, `holds at most ${String(HELM_CLASSIFIER_TRACE_SCOPE_YES_MAX)} nodes`);
  if (yes.length > yesCount) fail(`${at}.yes`, "holds at most yesCount nodes");
  const fallback = has(source, "fallback")
    ? (() => {
        const owned = record(source.fallback, `${at}.fallback`, "wire", ["reason"], ["code"]);
        return {
          reason: oneOf(
            owned.reason,
            ["refused", "fault", "basis", "unavailable", "replay"] as const,
            `${at}.fallback.reason`,
          ),
          ...optional(owned, "code", classifierTraceKey, `${at}.fallback`),
        };
      })()
    : undefined;
  const widening = (item: unknown, itemAt: string) => {
    const owned = record(item, itemAt, "wire", ["reason"], ["node"]);
    return {
      reason: classifierTraceKey(owned.reason, `${itemAt}.reason`),
      ...optional(owned, "node", classifierTraceKey, itemAt),
    };
  };
  const widened = has(source, "widened") ? widening(source.widened, `${at}.widened`) : undefined;
  const page = has(source, "page")
    ? (() => {
        const owned = record(source.page, `${at}.page`, "wire", ["via"], ["widened"]);
        return {
          via: oneOf(owned.via, ["graph", "source", "no-route-node"] as const, `${at}.page.via`),
          ...(has(owned, "widened")
            ? { widened: widening(owned.widened, `${at}.page.widened`) }
            : {}),
        };
      })()
    : undefined;
  return {
    asked: flag(source.asked, `${at}.asked`),
    ...optional(
      source,
      "skipped",
      (item, itemAt) =>
        oneOf(item, ["helm-picks", "program", "no-nodes", "over-cap", "alike"] as const, itemAt),
      at,
    ),
    ...(fallback === undefined ? {} : { fallback }),
    nodes: count(source.nodes, `${at}.nodes`),
    questions: count(source.questions, `${at}.questions`),
    yes,
    yesCount,
    ...optional(source, "closure", count, at),
    ...(widened === undefined ? {} : { widened }),
    ...(page === undefined ? {} : { page }),
  };
}

/**
 * Exact decode of a classifier record's `trace` (`HelmClassifierTraceV1`). The panel renders only what this
 * returns; a trace that fails it is reported as unavailable, never shown raw.
 */
export function ownHelmClassifierTraceV1(value: unknown): HelmClassifierTraceV1 {
  const at = "Classifier trace";
  const source = record(
    value,
    at,
    "wire",
    ["format", "questionCount", "selected"],
    [
      "spelling",
      "spans",
      "constructions",
      "requests",
      "questions",
      "interpretations",
      "problems",
      "reviews",
      "placement",
      "scope",
      "result",
      "outcome",
      "truncated",
    ],
  );
  if (source.format !== 1) fail(`${at}.format`, "must be 1");
  if (has(source, "truncated") && source.truncated !== true)
    fail(`${at}.truncated`, "must be true when present");
  const spelling = has(source, "spelling")
    ? (() => {
        const owned = record(
          source.spelling,
          `${at}.spelling`,
          "wire",
          ["enabled", "changes", "asked", "failed", "ties"],
          ["skipped"],
        );
        return {
          enabled: flag(owned.enabled, `${at}.spelling.enabled`),
          changes: list(owned.changes, `${at}.spelling.changes`, (item, itemAt) => {
            const change = record(item, itemAt, "wire", ["word", "replacement", "reason"]);
            return {
              word: classifierTraceText(change.word, `${itemAt}.word`),
              replacement: classifierTraceText(change.replacement, `${itemAt}.replacement`),
              reason: oneOf(
                change.reason,
                ["common misspelling", "only close match", "chosen"] as const,
                `${itemAt}.reason`,
              ),
            };
          }),
          asked: count(owned.asked, `${at}.spelling.asked`),
          failed: flag(owned.failed, `${at}.spelling.failed`),
          ties: list(owned.ties, `${at}.spelling.ties`, classifierTraceText),
          ...optional(
            owned,
            "skipped",
            (item, itemAt) => text(item, itemAt, CLASSIFIER_SUMMARY_MAX_CHARS),
            `${at}.spelling`,
          ),
        };
      })()
    : undefined;
  const spans = has(source, "spans")
    ? (() => {
        const owned = record(source.spans, `${at}.spans`, "wire", [
          "count",
          "omitted",
          "numbers",
          "dates",
        ]);
        return {
          count: count(owned.count, `${at}.spans.count`),
          omitted: count(owned.omitted, `${at}.spans.omitted`),
          numbers: count(owned.numbers, `${at}.spans.numbers`),
          dates: count(owned.dates, `${at}.spans.dates`),
        };
      })()
    : undefined;
  const placement = has(source, "placement")
    ? (() => {
        const kind = oneOf(
          record(source.placement, `${at}.placement`, "pi", ["kind"]).kind,
          ["entry", "component"] as const,
          `${at}.placement.kind`,
        );
        if (kind === "entry") {
          record(source.placement, `${at}.placement`, "wire", ["kind"]);
          return { kind };
        }
        const owned = record(source.placement, `${at}.placement`, "wire", ["kind", "path", "name"]);
        return {
          kind,
          path: classifierTraceText(owned.path, `${at}.placement.path`),
          name: classifierTraceText(owned.name, `${at}.placement.name`),
        };
      })()
    : undefined;
  const scope = has(source, "scope")
    ? classifierTraceScope(source.scope, `${at}.scope`)
    : undefined;
  const result = has(source, "result")
    ? (() => {
        const owned = record(source.result, `${at}.result`, "wire", [
          "status",
          "templates",
          "diagnostics",
          "draft",
        ]);
        const draft = record(owned.draft, `${at}.result.draft`, "wire", [
          "generation",
          "dirty",
          "invalidated",
        ]);
        return {
          status: oneOf(
            owned.status,
            [
              "saved",
              "unchanged",
              "drafted",
              "refused",
              "uncertain",
              "discarded",
              "confirmation-required",
            ] as const,
            `${at}.result.status`,
          ),
          templates: list(owned.templates, `${at}.result.templates`, (item, itemAt) => {
            const template = record(item, itemAt, "wire", ["name", "covered"]);
            return {
              name: classifierTraceText(template.name, `${itemAt}.name`),
              covered: flag(template.covered, `${itemAt}.covered`),
            };
          }),
          diagnostics: list(owned.diagnostics, `${at}.result.diagnostics`, classifierTraceKey),
          draft: {
            generation: count(draft.generation, `${at}.result.draft.generation`),
            dirty: flag(draft.dirty, `${at}.result.draft.dirty`),
            invalidated: flag(draft.invalidated, `${at}.result.draft.invalidated`),
          },
        };
      })()
    : undefined;
  return {
    format: 1,
    ...(spelling === undefined ? {} : { spelling }),
    ...(spans === undefined ? {} : { spans }),
    ...optional(
      source,
      "constructions",
      (item, itemAt) =>
        list(item, itemAt, (row, rowAt) => {
          const owned = record(row, rowAt, "wire", ["id", "label"]);
          return {
            id: classifierTraceKey(owned.id, `${rowAt}.id`),
            label: classifierTraceText(owned.label, `${rowAt}.label`),
          };
        }),
      at,
    ),
    ...optional(
      source,
      "requests",
      (item, itemAt) => list(item, itemAt, classifierTraceRequest),
      at,
    ),
    ...optional(
      source,
      "questions",
      (item, itemAt) => list(item, itemAt, classifierTraceQuestion),
      at,
    ),
    questionCount: count(source.questionCount, `${at}.questionCount`),
    selected: list(source.selected, `${at}.selected`, classifierTraceKey),
    ...optional(
      source,
      "interpretations",
      (item, itemAt) => list(item, itemAt, classifierTraceText),
      at,
    ),
    ...optional(
      source,
      "problems",
      (item, itemAt) => list(item, itemAt, classifierTraceProblem),
      at,
    ),
    ...optional(source, "reviews", (item, itemAt) => list(item, itemAt, classifierTraceReview), at),
    ...(placement === undefined ? {} : { placement }),
    ...(scope === undefined ? {} : { scope }),
    ...(result === undefined ? {} : { result }),
    ...(has(source, "outcome")
      ? {
          outcome:
            source.outcome === null
              ? null
              : oneOf(
                  source.outcome,
                  ["done", "pending", "refused", "handoff"] as const,
                  `${at}.outcome`,
                ),
        }
      : {}),
    ...(has(source, "truncated") ? { truncated: true as const } : {}),
  };
}

/** Exact decode of a service action. */
export function ownHelmActionV1(value: unknown): HelmActionV1 {
  const at = "helm action";
  const type = oneOf(record(value, at, "pi", ["type"]).type, ACTION_TYPES, `${at}.type`);
  const exact = (required: readonly string[], optionalKeys: readonly string[] = []) =>
    record(value, at, "wire", ["type", ...required], optionalKeys);
  switch (type) {
    case "app-request-opened":
      return { type, request: ownHelmAppRequestV1(exact(["request"]).request, `${at}.request`) };
    case "app-request-closed": {
      const source = exact(["requestId", "reason"], ["steps"]);
      return {
        type,
        requestId: identifier(source.requestId, `${at}.requestId`, 128),
        reason: oneOf(source.reason, APP_REQUEST_CLOSE_REASONS_V1, `${at}.reason`),
        ...optional(source, "steps", ownAppStepResultsV1, at),
      };
    }
    case "question-opened":
      return { type, question: ownHelmQuestion(exact(["question"]).question) };
    case "question-resolved": {
      const source = exact(["questionId", "placement"]);
      return {
        type,
        questionId: identifier(source.questionId, `${at}.questionId`),
        placement: ownHelmQuestionPlacement(source.placement),
      };
    }
    case "preview-type-errors": {
      const source = exact(["toolCallId", "count"]);
      return {
        type,
        toolCallId: identifier(source.toolCallId, `${at}.toolCallId`),
        count: count(source.count, `${at}.count`),
      };
    }
    case "starting":
    case "started":
      exact([]);
      return { type };
    case "karst-key-switch": {
      const source = exact(["phase"]);
      return {
        type,
        phase: oneOf(source.phase, ["switching", "switched", "ended"] as const, `${at}.phase`),
      };
    }
    case "ended": {
      const source = exact(["exitCode", "signal"], ["diagnostic"]);
      if (source.exitCode !== null && !Number.isSafeInteger(source.exitCode))
        fail(`${at}.exitCode`, "must be an integer or null");
      return {
        type,
        exitCode: source.exitCode as number | null,
        signal: source.signal === null ? null : identifier(source.signal, `${at}.signal`, 32),
        ...(has(source, "diagnostic")
          ? { diagnostic: ownHelmDiagnosticV1(source.diagnostic) }
          : {}),
      };
    }
    case "attachment":
      return {
        type,
        attachment: oneOf(
          exact(["attachment"]).attachment,
          ["none", "browser", "terminal-held"] as const,
          `${at}.attachment`,
        ),
      };
    case "hydrate-state":
      return { type, state: sessionState(exact(["state"]).state, `${at}.state`, "wire") };
    case "hydrate-messages":
      return {
        type,
        messages: list(exact(["messages"]).messages, `${at}.messages`, (item, itemAt) =>
          message(item, itemAt, "wire"),
        ),
      };
    case "replace-conversation": {
      const source = exact(["contextToken", "state", "messages", "tree"], ["editorRequest"]);
      const editorRequest = has(source, "editorRequest")
        ? record(source.editorRequest, `${at}.editorRequest`, "wire", ["id", "text"])
        : undefined;
      return {
        type,
        contextToken: identifier(source.contextToken, `${at}.contextToken`, 128),
        state: sessionState(source.state, `${at}.state`, "wire"),
        messages: list(source.messages, `${at}.messages`, (item, itemAt) =>
          message(item, itemAt, "wire"),
        ),
        tree: ownHelmTreeV1(source.tree),
        ...(editorRequest === undefined
          ? {}
          : {
              editorRequest: {
                id: identifier(editorRequest.id, `${at}.editorRequest.id`, 256),
                text: text(editorRequest.text, `${at}.editorRequest.text`, HELM_COMMAND_MAX_BYTES),
              },
            }),
      };
    }
    case "context-invalidated":
      exact([]);
      return { type };
    case "tree-updated": {
      const source = exact(["sessionId", "tree"]);
      return {
        type,
        sessionId: identifier(source.sessionId, `${at}.sessionId`, 256),
        tree: ownHelmTreeV1(source.tree),
      };
    }
    case "dialog-resolved": {
      const source = exact(["requestId", "outcome"]);
      return {
        type,
        requestId: identifier(source.requestId, `${at}.requestId`),
        outcome: oneOf(
          source.outcome,
          ["answered", "cancelled", "timed-out"] as const,
          `${at}.outcome`,
        ),
      };
    }
    case "editor-text-dismissed":
      return { type, requestId: identifier(exact(["requestId"]).requestId, `${at}.requestId`) };
    case "classifier-turn": {
      const source = exact(["turn"]);
      return {
        type,
        turn: source.turn === null ? null : classifierTurn(source.turn, `${at}.turn`),
      };
    }
    case "classifier-waiting": {
      const source = exact(["waiting"]);
      return {
        type,
        waiting:
          source.waiting === null ? null : classifierWaiting(source.waiting, `${at}.waiting`),
      };
    }
    case "host-queue-updated":
      return { type, messages: hostQueue(exact(["messages"]).messages, `${at}.messages`) };
    case "programs-updated":
      return { type, programIds: programIds(exact(["programIds"]).programIds, `${at}.programIds`) };
    case "route-updated": {
      const source = exact(["requested", "effective"], ["fixed"]);
      return { type, ...routeState(source, at) };
    }
    case "next-steps-updated":
      return { type, nextSteps: nextSteps(exact(["nextSteps"]).nextSteps, `${at}.nextSteps`) };
    case "context-usage-updated": {
      const usage = exact(["usage"]).usage;
      return { type, usage: usage === null ? null : contextUsage(usage, `${at}.usage`) };
    }
    case "continuation": {
      const outcome = oneOf(
        record(value, at, "pi", ["outcome"]).outcome,
        ["none", "starting", "not-started"] as const,
        `${at}.outcome`,
      );
      if (outcome === "starting") {
        const { details } = exact(["outcome", "details"]);
        const keys = ["v", "kind", "triggerTurn", "count", "limit"];
        record(details, `${at}.details`, "wire", keys);
        return { type, outcome, details: ownHelmContinuationDetailsV1(details) };
      }
      const source = exact(["outcome"], outcome === "none" ? [] : ["error"]);
      return outcome === "not-started" && has(source, "error")
        ? {
            type,
            outcome,
            error: oneOf(source.error, HELM_CONTINUATION_START_ERRORS, `${at}.error`),
          }
        : { type, outcome };
    }
    case "notice":
      return { type, notice: ownHelmNoticeV1(exact(["notice"]).notice) };
  }
}

function nextSteps(value: unknown, at: string): readonly HelmNextStepV1[] {
  if (Array.isArray(value) && value.length > HELM_NEXT_STEPS_MAX)
    fail(at, `exceeds ${String(HELM_NEXT_STEPS_MAX)} entries`);
  return list(value, at, (item, itemAt) => {
    const source = record(item, itemAt, "wire", ["label", "prompt"]);
    return {
      label: identifier(source.label, `${itemAt}.label`, HELM_NEXT_STEP_LABEL_MAX_CHARS),
      prompt: identifier(source.prompt, `${itemAt}.prompt`, HELM_NEXT_STEP_PROMPT_MAX_CHARS),
    };
  });
}

function contextUsage(value: unknown, at: string): HelmContextUsageV1 {
  const source = record(value, at, "wire", ["tokens", "contextWindow", "autoCompactAt"]);
  const contextWindow = count(source.contextWindow, `${at}.contextWindow`);
  if (contextWindow === 0) fail(`${at}.contextWindow`, "must be positive");
  const autoCompactAt =
    typeof source.autoCompactAt === "number"
      ? count(source.autoCompactAt, `${at}.autoCompactAt`)
      : oneOf(source.autoCompactAt, ["off", "unknown"] as const, `${at}.autoCompactAt`);
  if (typeof autoCompactAt === "number" && autoCompactAt > contextWindow)
    fail(`${at}.autoCompactAt`, "must not exceed contextWindow");
  return { tokens: count(source.tokens, `${at}.tokens`), contextWindow, autoCompactAt };
}

/**
 * Lenient decode of `get_session_stats` data down to its context usage: `null` when Pi reports
 * none (no model or no window) or does not know the count (`tokens: null`, after a compaction until
 * the next response). Pi's estimate is rounded to whole tokens; the rest of the stats, its session
 * file path included, is not kept.
 */
export function decodePiContextUsage(
  value: unknown,
): { readonly tokens: number; readonly contextWindow: number } | null {
  const source = record(value, "Pi get_session_stats data", "pi", []);
  if (!has(source, "contextUsage")) return null;
  const at = "Pi get_session_stats data.contextUsage";
  const usage = record(source.contextUsage, at, "pi", ["tokens", "contextWindow"]);
  if (usage.tokens === null) return null;
  const tokens = Math.round(finite(usage.tokens, `${at}.tokens`));
  const contextWindow = Math.round(finite(usage.contextWindow, `${at}.contextWindow`));
  if (tokens < 0) fail(`${at}.tokens`, "must not be negative");
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0)
    fail(`${at}.contextWindow`, "must be a positive integer");
  return { tokens, contextWindow };
}

function hostQueue(value: unknown, at: string): readonly string[] {
  return list(value, at, (item, itemAt) => text(item, itemAt, HELM_COMMAND_MAX_BYTES));
}

function programIds(value: unknown, at: string): readonly string[] {
  const ids = boundedList(value, at, (item, itemAt) => identifier(item, itemAt, 64));
  if (new Set(ids).size !== ids.length) fail(at, "has a duplicate program id");
  return ids;
}

function routeState(source: Record<string, unknown>, at: string): HelmConversationRouteV1 {
  return {
    requested:
      source.requested === null ? null : oneOf(source.requested, HELM_ROUTES, `${at}.requested`),
    effective:
      source.effective === null
        ? null
        : oneOf(source.effective, ["agent", "classifier"] as const, `${at}.effective`),
    ...optional(
      source,
      "fixed",
      (item, itemAt): true => {
        if (item !== true) fail(itemAt, "must be true");
        return true;
      },
      at,
    ),
  };
}

/** Exact decode of `classifier_route` response data. */
export function ownHelmRouteStateV1(value: unknown): HelmRouteStateV1 {
  const at = "route state";
  const source = record(value, at, "wire", ["route", "projectRoute", "sessionRoute"]);
  return {
    route: oneOf(source.route, HELM_ROUTES, `${at}.route`),
    projectRoute: oneOf(source.projectRoute, HELM_ROUTES, `${at}.projectRoute`),
    sessionRoute:
      source.sessionRoute === null
        ? null
        : oneOf(source.sessionRoute, HELM_ROUTES, `${at}.sessionRoute`),
  };
}

/** Exact decode of a relayed Pi event (the service's lenient decode, re-serialized). */
export function ownHelmPiEventV1(value: unknown): PiEvent {
  return event(value, "helm event", "wire");
}

const PART_KEY = /^(.+):(0|[1-9][0-9]{0,8})$/;
const TOOL_STATUSES = ["pending", "running", "completed", "error", "unfinished"] as const;
const TOOL_INTERRUPTIONS = ["message-aborted", "message-error", "session-ended"] as const;

function nestedParts(
  value: unknown,
  at: string,
  parentId: string,
  depth = 0,
): readonly HelmNestedToolCall[] {
  if (depth > HELM_JSON_MAX_DEPTH) fail(at, "exceeds nested-call depth bound");
  const calls = list(value, at, (item, itemAt): HelmNestedToolCall => {
    const source = record(
      item,
      itemAt,
      "wire",
      ["toolCallId", "parentToolCallId", "toolName", "status", "argsText"],
      [
        "args",
        "partialResult",
        "result",
        "interruption",
        "nestedCalls",
        "nestedCallsComplete",
        "summaryOnly",
        "argumentsBytes",
        "durationMs",
        "error",
      ],
    );
    const id = identifier(source.toolCallId, `${itemAt}.toolCallId`);
    if (!id.startsWith(`${parentId}/`) || source.parentToolCallId !== parentId)
      fail(`${itemAt}.parentToolCallId`, "must name its actual parent");
    if (has(source, "interruption") && source.status !== "error")
      fail(`${itemAt}.interruption`, "requires status error");
    return {
      toolCallId: id,
      parentToolCallId: parentId,
      toolName: identifier(source.toolName, `${itemAt}.toolName`),
      status: oneOf(source.status, TOOL_STATUSES, `${itemAt}.status`),
      argsText: text(source.argsText, `${itemAt}.argsText`),
      ...optional(source, "args", json, itemAt),
      ...optional(source, "partialResult", json, itemAt),
      ...optional(source, "result", json, itemAt),
      ...optional(
        source,
        "interruption",
        (entry, entryAt) => oneOf(entry, TOOL_INTERRUPTIONS, entryAt),
        itemAt,
      ),
      ...optional(
        source,
        "nestedCalls",
        (entry, entryAt) => nestedParts(entry, entryAt, id, depth + 1),
        itemAt,
      ),
      ...optional(source, "nestedCallsComplete", flag, itemAt),
      ...optional(source, "summaryOnly", flag, itemAt),
      ...optional(source, "argumentsBytes", count, itemAt),
      ...optional(source, "durationMs", finite, itemAt),
      ...optional(source, "error", (entry, entryAt) => text(entry, entryAt, 500), itemAt),
    };
  });
  if (new Set(calls.map((call) => call.toolCallId)).size !== calls.length)
    fail(at, "has a duplicate nested-call id");
  return calls;
}

function part(value: unknown, at: string, messageKey: string): HelmPart {
  const kind = record(value, at, "pi", ["kind"]).kind;
  const key = (source: Record<string, unknown>) => {
    const result = identifier(source.key, `${at}.key`);
    const match = PART_KEY.exec(result);
    if (match === null || match[1] !== messageKey)
      fail(`${at}.key`, `must be ${messageKey}:<contentIndex>`);
    return result as HelmPart["key"];
  };
  switch (kind) {
    case "text": {
      const source = record(value, at, "wire", ["kind", "key", "text", "final"]);
      return {
        kind,
        key: key(source),
        text: text(source.text, `${at}.text`),
        final: flag(source.final, `${at}.final`),
      };
    }
    case "thinking": {
      const source = record(value, at, "wire", ["kind", "key", "text", "redacted", "final"]);
      return {
        kind,
        key: key(source),
        text: text(source.text, `${at}.text`),
        redacted: flag(source.redacted, `${at}.redacted`),
        final: flag(source.final, `${at}.final`),
      };
    }
    case "image": {
      const source = record(value, at, "wire", ["kind", "key", "mimeType"]);
      return { kind, key: key(source), mimeType: identifier(source.mimeType, `${at}.mimeType`) };
    }
    case "tool": {
      const source = record(
        value,
        at,
        "wire",
        ["kind", "key", "toolCallId", "toolName", "status", "argsText"],
        ["args", "partialResult", "result", "interruption", "nestedCalls", "nestedCallsComplete"],
      );
      const interruption = has(source, "interruption")
        ? { interruption: oneOf(source.interruption, TOOL_INTERRUPTIONS, `${at}.interruption`) }
        : {};
      if (has(source, "interruption") && source.status !== "error")
        fail(`${at}.interruption`, "requires status error");
      return {
        kind,
        key: key(source),
        toolCallId: identifier(source.toolCallId, `${at}.toolCallId`),
        toolName: identifier(source.toolName, `${at}.toolName`),
        status: oneOf(source.status, TOOL_STATUSES, `${at}.status`),
        argsText: text(source.argsText, `${at}.argsText`),
        ...optional(source, "args", json, at),
        ...optional(source, "partialResult", json, at),
        ...optional(source, "result", json, at),
        ...optional(
          source,
          "nestedCalls",
          (item, itemAt) =>
            nestedParts(item, itemAt, identifier(source.toolCallId, `${at}.toolCallId`)),
          at,
        ),
        ...optional(source, "nestedCallsComplete", flag, at),
        ...interruption,
      };
    }
    case "unknown": {
      const source = record(value, at, "wire", ["kind", "key", "rawType"]);
      return { kind, key: key(source), rawType: rawTypeText(source.rawType, `${at}.rawType`) };
    }
    default:
      return fail(`${at}.kind`, "is not a part kind");
  }
}

function parts(
  value: unknown,
  at: string,
  messageKey: string,
  seen: Set<string>,
): readonly HelmPart[] {
  return list(value, at, (item, itemAt) => {
    const result = part(item, itemAt, messageKey);
    if (seen.has(result.key)) fail(`${itemAt}.key`, "is a duplicate part key");
    seen.add(result.key);
    return result;
  });
}

function assistantRetry(value: unknown, at: string): HelmAssistantRetry {
  const source = record(value, at, "wire", ["attempt", "maxAttempts", "delayMs"], ["outcome"]);
  return {
    attempt: count(source.attempt, `${at}.attempt`),
    maxAttempts: count(source.maxAttempts, `${at}.maxAttempts`),
    delayMs: finite(source.delayMs, `${at}.delayMs`),
    ...optional(
      source,
      "outcome",
      (item, itemAt) => oneOf(item, ["cancelled"] as const, itemAt),
      at,
    ),
  };
}

function assistantMessage(
  value: unknown,
  at: string,
  seenMessages: Set<string>,
  seenParts: Set<string>,
): HelmMessage {
  const role = record(value, at, "pi", ["role"]).role;
  const head = record(value, at, "pi", ["key"]);
  const key = identifier(head.key, `${at}.key`);
  if (key.includes(":")) fail(`${at}.key`, "must not contain ':'");
  if (seenMessages.has(key)) fail(`${at}.key`, "is a duplicate message key");
  seenMessages.add(key);
  const timestamp = (source: Record<string, unknown>) =>
    finite(source.timestamp, `${at}.timestamp`);
  const partsOf = (source: Record<string, unknown>) =>
    parts(source.parts, `${at}.parts`, key, seenParts);
  switch (role) {
    case "user": {
      const source = record(value, at, "wire", ["role", "key", "timestamp", "parts"]);
      return { role, key, timestamp: timestamp(source), parts: partsOf(source) };
    }
    case "assistant": {
      const source = record(
        value,
        at,
        "wire",
        ["role", "key", "timestamp", "parts", "provider", "model", "stopReason"],
        ["errorMessage", "usage", "willRetry", "retry"],
      );
      return {
        role,
        key,
        timestamp: timestamp(source),
        parts: partsOf(source),
        provider: identifier(source.provider, `${at}.provider`),
        model: identifier(source.model, `${at}.model`),
        stopReason: oneOf(source.stopReason, STOP_REASONS, `${at}.stopReason`),
        ...optional(source, "errorMessage", text, at),
        ...(has(source, "usage") ? { usage: usage(source.usage, `${at}.usage`, "wire") } : {}),
        ...optional(
          source,
          "willRetry",
          (item, itemAt): true | "cancelled" => {
            if (item !== true && item !== "cancelled") fail(itemAt, 'must be true or "cancelled"');
            return item;
          },
          at,
        ),
        ...optional(source, "retry", assistantRetry, at),
      };
    }
    case "toolResult": {
      const source = record(
        value,
        at,
        "wire",
        ["role", "key", "timestamp", "parts", "toolCallId", "toolName", "isError"],
        ["details"],
      );
      return {
        role,
        key,
        timestamp: timestamp(source),
        parts: partsOf(source),
        toolCallId: identifier(source.toolCallId, `${at}.toolCallId`),
        toolName: identifier(source.toolName, `${at}.toolName`),
        isError: flag(source.isError, `${at}.isError`),
        ...optional(source, "details", json, at),
      };
    }
    case "custom": {
      const source = record(
        value,
        at,
        "wire",
        ["role", "key", "timestamp", "parts", "customType", "display"],
        ["details"],
      );
      return {
        role,
        key,
        timestamp: timestamp(source),
        parts: partsOf(source),
        customType: identifier(source.customType, `${at}.customType`),
        display: flag(source.display, `${at}.display`),
        ...optional(source, "details", json, at),
      };
    }
    case "summary": {
      const source = record(value, at, "wire", ["role", "key", "timestamp", "source", "summary"]);
      return {
        role,
        key,
        timestamp: timestamp(source),
        source: oneOf(source.source, ["compaction", "branch"] as const, `${at}.source`),
        summary: text(source.summary, `${at}.summary`),
      };
    }
    case "other": {
      const source = record(value, at, "wire", ["role", "key", "rawRole"], ["timestamp"]);
      return {
        role,
        key,
        rawRole: rawTypeText(source.rawRole, `${at}.rawRole`),
        ...optional(source, "timestamp", finite, at),
      };
    }
    default:
      return fail(`${at}.role`, "is not an assistant message role");
  }
}

function dialogRequest(value: unknown, at: string): PiExtensionDialogRequest {
  if (record(value, at, "pi", ["type"]).type !== "extension_ui_request")
    fail(`${at}.type`, "must be extension_ui_request");
  const decoded = extensionUiRequest(value, at, "wire");
  if (decoded === null || !(DIALOG_METHODS as readonly string[]).includes(decoded.method)) {
    fail(`${at}.method`, "must be a dialog method");
  }
  return decoded as PiExtensionDialogRequest;
}

const MESSAGE_KEY = /^m(0|[1-9][0-9]{0,15})$/;

/**
 * Exact decode of a snapshot state. Returns a deeply frozen value, so a reducer continuing from a
 * snapshot keeps returning frozen structures. Message keys are `m<ordinal>` below
 * `nextMessageOrdinal`, so keys minted after the snapshot cannot collide with held ones.
 */
export function ownHelmStateV1(value: unknown): HelmState {
  const at = "helm state";
  const source = record(value, at, "wire", [
    "connection",
    "attachment",
    "session",
    "contextToken",
    "contextReady",
    "tree",
    "messages",
    "queue",
    "model",
    "pendingUi",
    "editorRequest",
    "notices",
    "nextMessageOrdinal",
    "openMessageKey",
    "classifierTurn",
    "classifierWaiting",
    "openQuestions",
    "previewTypeErrors",
    "appRequests",
    "programs",
    "route",
    "nextSteps",
    "contextUsage",
  ]);
  const nextMessageOrdinal = count(source.nextMessageOrdinal, `${at}.nextMessageOrdinal`);
  const session =
    source.session === null
      ? null
      : (() => {
          const owned = record(source.session, `${at}.session`, "wire", ["id"], ["name"]);
          return {
            id: identifier(owned.id, `${at}.session.id`),
            ...optional(owned, "name", text, `${at}.session`),
          };
        })();
  const queue = record(source.queue, `${at}.queue`, "wire", ["steering", "followUp", "host"]);
  const model =
    source.model === null
      ? null
      : (() => {
          const owned = record(
            source.model,
            `${at}.model`,
            "wire",
            ["provider", "id", "thinking"],
            ["api"],
          );
          return {
            provider: identifier(owned.provider, `${at}.model.provider`),
            id: identifier(owned.id, `${at}.model.id`),
            ...optional(owned, "api", identifier, `${at}.model`),
            thinking: oneOf(owned.thinking, THINKING_LEVELS, `${at}.model.thinking`),
          };
        })();
  const seenMessages = new Set<string>();
  const seenParts = new Set<string>();
  const messages = list(source.messages, `${at}.messages`, (item, itemAt) => {
    const owned = assistantMessage(item, itemAt, seenMessages, seenParts);
    const match = MESSAGE_KEY.exec(owned.key);
    if (match === null || Number(match[1]) >= nextMessageOrdinal) {
      fail(`${itemAt}.key`, "must be m<ordinal> below nextMessageOrdinal");
    }
    return owned;
  });
  const openMessageKey =
    source.openMessageKey === null
      ? null
      : identifier(source.openMessageKey, `${at}.openMessageKey`);
  if (openMessageKey !== null && !seenMessages.has(openMessageKey))
    fail(`${at}.openMessageKey`, "must name a held message");
  const notices = list(source.notices, `${at}.notices`, ownHelmNoticeV1);
  if (notices.length > HELM_NOTICES_MAX)
    fail(`${at}.notices`, `exceeds ${String(HELM_NOTICES_MAX)} notices`);
  const pendingUi = list(source.pendingUi, `${at}.pendingUi`, dialogRequest);
  if (new Set(pendingUi.map((request) => request.id)).size !== pendingUi.length)
    fail(`${at}.pendingUi`, "has a duplicate request id");
  const editorRequest =
    source.editorRequest === null
      ? null
      : (() => {
          const owned = record(source.editorRequest, `${at}.editorRequest`, "wire", ["id", "text"]);
          return {
            id: identifier(owned.id, `${at}.editorRequest.id`),
            text: text(owned.text, `${at}.editorRequest.text`, HELM_COMMAND_MAX_BYTES),
          };
        })();
  return deepFreeze({
    connection: oneOf(
      source.connection,
      ["idle", "starting", "running", "ended"] as const,
      `${at}.connection`,
    ),
    attachment: oneOf(
      source.attachment,
      ["none", "browser", "terminal-held"] as const,
      `${at}.attachment`,
    ),
    session,
    contextToken:
      source.contextToken === null
        ? null
        : identifier(source.contextToken, `${at}.contextToken`, 128),
    contextReady: flag(source.contextReady, `${at}.contextReady`),
    tree: source.tree === null ? null : ownHelmTreeV1(source.tree),
    messages,
    queue: {
      steering: texts(queue.steering, `${at}.queue.steering`),
      followUp: texts(queue.followUp, `${at}.queue.followUp`),
      host: hostQueue(queue.host, `${at}.queue.host`),
    },
    model,
    pendingUi,
    openQuestions: list(source.openQuestions, `${at}.openQuestions`, ownHelmQuestion),
    previewTypeErrors: list(source.previewTypeErrors, `${at}.previewTypeErrors`, (item, itemAt) => {
      const entry = record(item, itemAt, "wire", ["toolCallId", "count"]);
      return {
        toolCallId: identifier(entry.toolCallId, `${itemAt}.toolCallId`),
        count: count(entry.count, `${itemAt}.count`),
      };
    }),
    appRequests: list(source.appRequests, `${at}.appRequests`, ownHelmAppRequestV1),
    editorRequest,
    notices,
    nextMessageOrdinal,
    openMessageKey,
    classifierTurn:
      source.classifierTurn === null
        ? null
        : classifierTurn(source.classifierTurn, `${at}.classifierTurn`),
    classifierWaiting:
      source.classifierWaiting === null
        ? null
        : classifierWaiting(source.classifierWaiting, `${at}.classifierWaiting`),
    programs: programIds(source.programs, `${at}.programs`),
    route: routeState(
      record(source.route, `${at}.route`, "wire", ["requested", "effective"], ["fixed"]),
      `${at}.route`,
    ),
    nextSteps: nextSteps(source.nextSteps, `${at}.nextSteps`),
    contextUsage:
      source.contextUsage === null ? null : contextUsage(source.contextUsage, `${at}.contextUsage`),
  });
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

function incarnation(value: unknown, at: string): string {
  const result = text(value, at, 64);
  if (!INCARNATION.test(result)) fail(at, "is not an incarnation id");
  return result;
}

export function ownHelmSseRecordV1(value: unknown): HelmSseRecordV1 {
  return sseRecord(value, "helm SSE record", []).owned;
}

/** Exact decode of a shared-stream record: an {@link HelmSseRecordV1} plus its `conversationId`. */
export function ownHelmConversationRecordV1(value: unknown): HelmConversationRecordV1 {
  const at = "helm conversation record";
  const { owned, source } = sseRecord(value, at, ["conversationId"]);
  return {
    ...owned,
    conversationId: ownConversationIdV1(source.conversationId, `${at}.conversationId`),
  };
}

function sseRecord(
  value: unknown,
  at: string,
  extra: readonly string[],
): { readonly owned: HelmSseRecordV1; readonly source: Record<string, unknown> } {
  const kind = oneOf(
    record(value, at, "pi", ["kind"]).kind,
    ["snapshot", "event", "action"] as const,
    `${at}.kind`,
  );
  const payload = kind === "snapshot" ? "state" : kind;
  const source = record(value, at, "wire", ["kind", "incarnation", "seq", payload, ...extra]);
  return { owned: sseRecordBody(kind, source, at), source };
}

function sseRecordBody(
  kind: HelmSseRecordV1["kind"],
  source: Record<string, unknown>,
  at: string,
): HelmSseRecordV1 {
  const cursor = {
    incarnation: incarnation(source.incarnation, `${at}.incarnation`),
    seq: count(source.seq, `${at}.seq`),
  };
  switch (kind) {
    case "snapshot":
      return { kind, ...cursor, state: ownHelmStateV1(source.state) };
    case "event":
      return { kind, ...cursor, event: ownHelmPiEventV1(source.event) };
    case "action":
      return { kind, ...cursor, action: ownHelmActionV1(source.action) };
  }
}

/** `<incarnation>.<seq>`, the SSE `id` and `Last-Event-ID` form. */
export function formatHelmEventIdV1(cursor: HelmCursorV1): string {
  incarnation(cursor.incarnation, "helm cursor.incarnation");
  return `${cursor.incarnation}.${String(count(cursor.seq, "helm cursor.seq"))}`;
}

/** Parse a `Last-Event-ID`. Throws TypeError when it is not a canonical `<incarnation>.<seq>`. */
export function parseHelmEventIdV1(value: string): HelmCursorV1 {
  const match = EVENT_ID.exec(value);
  if (match === null) fail("helm event id", "is not <incarnation>.<seq>");
  const seq = Number(match[2]);
  if (!Number.isSafeInteger(seq)) fail("helm event id", "seq is not a safe integer");
  return { incarnation: match[1] as string, seq };
}

/** One SSE frame: `id`, `event` (the record kind) and single-line JSON `data`. Validates first. */
export function encodeHelmSseFrameV1(record: HelmSseRecordV1): string {
  const owned = ownHelmSseRecordV1(record);
  return `id: ${formatHelmEventIdV1(owned)}\nevent: ${owned.kind}\ndata: ${JSON.stringify(owned)}\n\n`;
}

/** Exact decode of an `unavailable` frame's data. */
export function ownHelmConversationUnavailableV1(value: unknown): HelmConversationUnavailableV1 {
  const at = "helm conversation unavailable";
  const source = record(value, at, "wire", ["kind", "conversationId", "error"]);
  oneOf(source.kind, ["unavailable"] as const, `${at}.kind`);
  return {
    kind: "unavailable",
    conversationId: ownConversationIdV1(source.conversationId, `${at}.conversationId`),
    error: ownHelmDiagnosticV1(source.error),
  };
}

/**
 * One shared-stream frame; `data` carries the record with its `conversationId`. An `unavailable`
 * frame has no `id`: it is not in the conversation's sequence. Validates first.
 */
export function encodeHelmConversationSseFrameV1(frame: HelmConversationFrameV1): string {
  if (frame.kind === "unavailable") {
    return `event: unavailable\ndata: ${JSON.stringify(ownHelmConversationUnavailableV1(frame))}\n\n`;
  }
  const owned = ownHelmConversationRecordV1(frame);
  return `id: ${formatHelmEventIdV1(owned)}\nevent: ${owned.kind}\ndata: ${JSON.stringify(owned)}\n\n`;
}

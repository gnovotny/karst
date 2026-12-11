import { existsSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  type StdioServerParameters,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { parseCodemodeSource } from "@earendil-works/pi-codemode";
import { getCurrentSystemMessage, validateToolArguments } from "@earendil-works/pi-ai";
import type { ProviderConfig } from "@earendil-works/pi-coding-agent";
import {
  TOOL_GROUP_META_KEY,
  TOOL_INPUT_LARK_META_KEY,
  modelToolParametersV1,
  registeredDiagnosticGuide,
  serveRegisteredDiagnosticV1,
  toolArgumentDiagnosticsV1,
  unemittableRequestRootViolationsV1,
} from "@karst/authoring-surface/final-authoring-surface";
import { lazyJsonSchemaValidator } from "@karst/authoring-surface/lazy-json-schema-validator";
import { DATA_READ_TOOLS_V1 } from "@karst/authoring-surface/data-tools-contract";
import { isSourceDryRunV1 } from "@karst/authoring-surface/source-target-contract";
import { SOURCE_MUTATION_STOPPED_V1 } from "@karst/authoring-surface/source-mutation-stopped";
import {
  diagnosticGuideCodesV1,
  diagnosticGuideStopsV1,
  listedToolSpecsV1,
  withDiagnosticGuideV1,
} from "@karst/authoring-surface/diagnostic-guide";
import {
  LOAD_TOOLS_TOOL_NAME,
  grantedToolGroupsV1,
  loadToolsSpecV1,
  toolGroupOfV1,
} from "@karst/authoring-surface/tool-groups";
import {
  UPDATE_PLAN_TOOL_NAME,
  planDetailsOfV1,
  planResultTextV1,
  updatePlanSpecV1,
} from "@karst/authoring-surface/plan-tool";
import {
  HELD_CALL_TOOL_NAMES_V1,
  TOOL_ATTACHMENT_KEY_MAX_UTF8_BYTES_V1,
  TOOL_SCRIPT_CALL_METADATA_KEY_V1,
  missingAttachmentKeyDiagnosticPayloadV3,
  toolAttachmentMetadataV1,
  toolInvocationMetadataV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import {
  decodeExplainDiagnosticMcpResultV1,
  EXPLAIN_DIAGNOSTIC_UNSERVED_CODES_META_KEY,
  ownExplainDiagnosticUnservedCodesV1,
  decodeAwaitProgramResult,
  encodeAwaitProgramProps,
  AWAIT_PROGRAM_PROPS_CODEC_META,
} from "@karst/authoring-surface/agent-protocol-core";
import {
  SOURCE_PREVIEW_TOOL_NAMES_V1,
  importPiLibrary,
  piSourceRecoverySessionRecordPath,
  KARST_PROVIDER_ID,
  staticKarstProviderConfig,
} from "@karst/project-service/agent-provider";
import type {
  LocatedProjectRoot,
  ProjectControlProviderSessionRequest,
} from "@karst/project-service";
import { nodeDuplexChannel } from "@karst/os/node";
import { InProcessAgentMcpProxyTransport } from "./agent-mcp-proxy.js";
import { providerSessionControl } from "./control-client.js";
import {
  derivePiToolInvocationId,
  mintAgentToolOwnerEpoch,
  ownAgentToolOwnerEpoch,
} from "./agent-tool-invocation.js";
import { PiStaticTextComponent } from "./pi-static-text-component.js";
import {
  PENDING_SOURCE_RECOVERY_REFUSAL,
  clearSourceTargetRecoveryV1,
  isSourceTargetMutationV1,
  loadSourceTargetRecoveryV1,
  persistSourceTargetRecoveryV1,
  recoverWriteArgumentsV1,
  sourceTargetRecoveryForV1,
  sourceTargetSettlementV1,
  type SourceTargetRecoveryV1,
} from "./source-target-recovery.js";
import { modelToolContentV1 } from "@karst/authoring-surface/model-tool-text";
import {
  PiJsonWhitespaceStall,
  piJsonWhitespaceStallDiagnostic,
} from "./pi-json-whitespace-stall.js";
import { PiArgumentRepetition, piArgumentRepetitionDiagnostic } from "./pi-argument-repetition.js";
import {
  PI_WEB_SEARCH_CUSTOM_TYPE,
  PiWebSearchResponse,
  piAnthropicSignedIn,
  piSentReplies,
  piWebSearchRecordsOnBranch,
  piWebSearchTool,
  withWebSearchReplay,
  withWebSearchTool,
  type PiAgentNetwork,
  type PiSentReply,
  type PiWebSearchRecord,
} from "./pi-web-search.js";
import { PiKarstOutputCap } from "./pi-karst-output-cap.js";

/** Why the bridge stopped a call's argument stream: the diagnostic the model reads after settle. */
type PiGenerationStop =
  | ReturnType<typeof piJsonWhitespaceStallDiagnostic>
  | ReturnType<typeof piArgumentRepetitionDiagnostic>;

export const AGENT_PI_MCP_BRIDGE_SCHEMA = "karst.project/agent-pi-mcp-bridge/1" as const;
/** Private RPC notification consumed by the project service, not shown as a user notice. */
export const PI_TREE_OUTCOME_PREFIX = "karst-tree/1:" as const;
/** Private acknowledgement of `/karst-classifier-record`, consumed by the project service like the tree outcome. */
export const PI_CLASSIFIER_RECORD_OUTCOME_PREFIX = "karst-classifier-record/1:" as const;
/** The custom message type of a recorded classifier turn. */
export const PI_CLASSIFIER_RECORD_CUSTOM_TYPE = "karst-classifier" as const;
/** The host refuses a larger record before sending it; this bounds the command's own argument. */
const PI_CLASSIFIER_RECORD_MAX_BYTES = 256 * 1024;
/** Private acknowledgement of `/karst-page-record`, consumed by the project service. */
export const PI_PAGE_RECORD_OUTCOME_PREFIX = "karst-page-record/1:" as const;
/** The custom entry type of a kept page-context snapshot; never model context. */
export const PI_PAGE_RECORD_CUSTOM_TYPE = "karst-page-context" as const;
/** The custom entry type of a message Pi refused before its run started; never model context. */
const PI_FAILED_MESSAGE_CUSTOM_TYPE = "karst-failed-message" as const;
/** The custom entry type of a message's attached text files (`{files: [{id, name, text}]}`); never model context. */
export const PI_ATTACHMENTS_CUSTOM_TYPE = "karst-attachments" as const;
/**
 * The custom entry type of the latest accepted revision when a message was sent
 * (`{acceptedRevisionId}`, `REVISION_RECORD_TYPE` in `@karst/chat`); never model context.
 */
export const PI_REVISION_RECORD_CUSTOM_TYPE = "karst-revision" as const;
/** The host refuses a larger record before sending it; this bounds the command's own argument. */
export const PI_PAGE_RECORD_MAX_BYTES = 512 * 1024;
/** Private acknowledgement of `/karst-continuation`, consumed by the project service. */
export const PI_CONTINUATION_OUTCOME_PREFIX = "karst-continuation/1:" as const;
/** The custom message type of an automatic continuation (`plan-continuation.ts`). */
export const PI_CONTINUATION_CUSTOM_TYPE = "karst-continuation" as const;
/**
 * A run's turn ends (`HELM_TURN_END_CUSTOM_TYPE` in `@karst/chat`), appended when Pi settles: Pi
 * stamps an assistant message when it starts streaming and keeps no end time. Outside model context.
 */
export const PI_TURN_END_CUSTOM_TYPE = "karst-turn-end" as const;
/** The most reply ends one record carries (`HELM_TURN_END_REPLIES_MAX` in `@karst/chat`). */
export const PI_TURN_END_REPLIES_MAX = 256;
/** The service builds a shorter text; this bounds the command's own argument. */
const PI_AUTOMATIC_MESSAGE_MAX_CONTENT_CHARS = 4096;
const PI_AUTOMATIC_MESSAGE_MAX_BYTES = 64 * 1024;
const AGENT_PI_MCP_TOOL_CALL_TIMEOUT_MS = 300_000;
export interface PiMcpBridgeIdentity {
  readonly schema: string;
  readonly clientName: string;
  readonly clientVersion: string;
}

export const AGENT_PI_MCP_BRIDGE_IDENTITY: PiMcpBridgeIdentity = Object.freeze({
  schema: AGENT_PI_MCP_BRIDGE_SCHEMA,
  clientName: "karst-agent-pi-mcp-bridge",
  clientVersion: "1",
});

export interface PiMcpBridgeToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
  readonly outputSchema?: object;
  readonly privateBridgeMetadata?: Readonly<Record<string, unknown>>;
}

export interface PiMcpProviderClaimConfig {
  readonly controlSocketPath: string;
  readonly attachmentId: string;
  readonly credential: string;
  readonly reservationToken?: string;
}

export interface PiMcpBridgeConfig {
  readonly schema: string;
  /**
   * Exactly one of `server` and `agentClientPath` says how the bridge reaches agent.sock: `server`
   * launches a stdio proxy process (`karst agent`); `agentClientPath` names the `mcp-client.json`
   * descriptor of the proxy that runs in this process (`InProcessAgentMcpProxyTransport`).
   */
  readonly server?: Readonly<{
    command: string;
    args: readonly string[];
    env: Readonly<Record<string, string>>;
  }>;
  readonly agentClientPath?: string;
  readonly expectedTools: readonly PiMcpBridgeToolSpec[];
  readonly sourceRecoveryRecordPath?: string;
  readonly providerClaim?: PiMcpProviderClaimConfig;
  /** The conversation gets `update_plan` (`planToolGrantedV1`): set by the launch, never by Pi. */
  readonly planTool?: true;
  /** The grant's `agent.network`: `"full"` adds the provider's web search tool to each request. */
  readonly agentNetwork?: PiAgentNetwork;
}

export interface PiMcpBridgeCallResult {
  readonly content: readonly Readonly<Record<string, unknown>>[];
  readonly isError?: boolean;
  readonly [key: string]: unknown;
}

export interface PiMcpBridgeClient {
  listTools(): Promise<{ readonly tools: readonly PiMcpBridgeToolSpec[] }>;
  callTool(
    input: {
      readonly name: string;
      readonly arguments: Record<string, unknown>;
      readonly _meta: Readonly<Record<string, unknown>>;
    },
    options?: { readonly signal?: AbortSignal; readonly timeout?: number },
  ): Promise<PiMcpBridgeCallResult>;
  notifySourcePreview?(input: {
    readonly event: Readonly<Record<string, unknown>>;
    readonly _meta: Readonly<Record<string, unknown>>;
  }): Promise<void>;
  close(): Promise<void>;
}

export interface PiRegisteredTool {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly parameters: object;
  readonly outputSchema?: object;
  readonly exposure?: "direct" | "model-only" | "deferred" | "hidden";
  /** Pi runs a turn's `parallel` tool calls concurrently (its default) and a `sequential` one alone. */
  readonly executionMode?: "sequential" | "parallel";
  readonly namespace?: Readonly<{ name: string; description: string }>;
  readonly constrainedSampling?: Readonly<{
    type: "grammar";
    variants: Readonly<{ openai_lark: string }>;
  }>;
  /** Runs before Pi validates the arguments against `parameters`; a throw becomes the tool result text. */
  readonly prepareArguments?: (args: unknown) => unknown;
  /** Pi calls it whenever the active tools change; codemode lists its script tools from `callable`. */
  readonly prepareLoadout?: (loadout: PiToolLoadout) => unknown;
  readonly renderCall?: (
    args: Record<string, unknown>,
    theme: unknown,
    context: Readonly<{
      readonly expanded: boolean;
      readonly argsComplete?: boolean;
      readonly executionStarted?: boolean;
    }>,
  ) => PiTextComponent;
  readonly renderResult?: (
    result: Readonly<{
      readonly content: readonly Readonly<Record<string, unknown>>[];
      readonly details: unknown;
      readonly isError?: boolean;
    }>,
    options: Readonly<{ readonly expanded: boolean; readonly isPartial: boolean }>,
    theme: unknown,
    context: Readonly<{ readonly expanded: boolean }>,
  ) => PiTextComponent;
  execute(
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate?: unknown,
    context?: unknown,
  ): Promise<{
    readonly content: readonly Readonly<Record<string, unknown>>[];
    readonly details: unknown;
    readonly structuredContent?: unknown;
  }>;
}

/** The part of Pi's `ToolLoadout` the bridge reads: the tools another tool may call. */
export interface PiToolLoadout {
  readonly callable: readonly { readonly name: string }[];
  readonly [key: string]: unknown;
}

export interface PiTextComponent {
  render(width: number): string[];
  invalidate(): void;
}

/** Pi fires it for a user prompt and, since 1.2, for an idle `sendMessage(..., { triggerTurn: true })`. */
export type PiBeforeAgentStartEvent = {
  readonly type: "before_agent_start";
  readonly systemPrompt: string;
  readonly systemPromptOptions: unknown;
} & (
  | { readonly messageType: "user"; readonly prompt: string; readonly images?: readonly unknown[] }
  | { readonly messageType: "custom"; readonly message: unknown }
);

interface PiEndedMessage {
  readonly role: string;
  readonly provider?: string;
  readonly model?: string;
  readonly stopReason?: string;
  readonly errorMessage?: string;
  readonly timestamp?: number;
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly isError?: boolean;
  readonly content?: unknown;
  readonly details?: unknown;
}

const BATCH_WRITE_STOPPED =
  "This call was not sent. Read the earlier write result before choosing the next call.";

export interface PiMessageUpdateEvent {
  readonly type: "message_update";
  readonly assistantMessageEvent: {
    readonly type: string;
    readonly contentIndex?: number;
    readonly delta?: string;
    readonly partial?: {
      readonly content: readonly {
        readonly type: string;
        readonly id?: string;
        readonly name?: string;
        readonly partialJson?: string;
      }[];
    };
  };
}

export interface PiToolCallEvent {
  readonly type: "tool_call";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
}

export interface PiToolCallEventResult {
  readonly block?: boolean;
  readonly reason?: string;
  readonly terminate?: boolean;
}

export interface PiCustomMessage<T = unknown> {
  readonly customType: string;
  readonly content: string | readonly unknown[];
  readonly display: boolean;
  readonly details?: T;
}

export interface PiBeforeAgentStartEventResult {
  readonly message?: PiCustomMessage;
  readonly systemPrompt?: string;
}

export interface PiAgentEndEvent {
  readonly type: "agent_end";
  readonly messages: readonly unknown[];
}

export interface PiMessageRenderOptions {
  readonly expanded: boolean;
  readonly outputPad: number;
}

/**
 * Pi's conversation identity.
 *
 * Installed Pi 0.85.1 passes every extension handler a second argument whose
 * `sessionManager.getSessionId()` returns the current session id. That id is
 * the attachment key: it is stable across a reconnect,
 * it changes for `/new`, `/resume` and a fork, and it is the only durable
 * conversation identity the bridge has. It is read here and delivered as
 * trusted private request metadata; it never enters a tool schema, the system
 * prompt, a model argument or a log.
 *
 * The members are optional because the bridge must keep working against a Pi
 * that does not supply them: it then has no key, and a draft-bearing surface
 * refuses the attachment rather than handing out a draft it would lose.
 */
export interface PiSessionManager {
  getSessionId?: () => unknown;
  buildSessionContext?: () => { readonly messages: readonly unknown[] };
  getEntry?: (id: string) => PiTreeEntry | undefined;
  getLeafId?: () => string | null;
  isPersisted?: () => boolean;
  getSessionFile?: () => string | undefined;
  getHeader?: () => unknown;
  getEntries?: () => readonly { readonly id: string }[];
  /** The entries from the root to the current leaf (Pi's `SessionManager.getBranch`). */
  getBranch?: () => readonly unknown[];
}

interface PiTreeEntry {
  readonly id: string;
  readonly type: string;
  readonly parentId: string | null;
  readonly message?: Readonly<{ readonly role: string; readonly content: unknown }>;
  readonly content?: unknown;
}

export interface PiExtensionContext {
  readonly sessionManager?: PiSessionManager;
  readonly signal?: AbortSignal;
  readonly abort?: () => void;
  /** The session's current model; undefined when none is selected (Pi's `ExtensionContext.model`). */
  readonly model?: { readonly provider: string; readonly api?: string; readonly id?: string };
  /**
   * Pi's `ModelRegistry` facade, narrowed to the two auth reads Pi's own `prompt` check maps to and
   * `isUsingOAuth` (a subscription sign-in for `anthropic`).
   */
  readonly modelRegistry?: {
    hasConfiguredAuth(model: { readonly provider: string }): boolean;
    getProviderAuth(provider: string): Promise<unknown>;
    isUsingOAuth?(model: { readonly provider: string }): boolean;
  };
  /** Pi's run mode (`ExtensionContext.mode`). */
  readonly mode?: "tui" | "rpc" | "json" | "print";
  /** Human-only surface: a notice never enters the model's context. */
  readonly ui?: {
    notify(message: string, type?: "info" | "warning" | "error"): void;
  };
}

interface PiTreeCommandContext extends PiExtensionContext {
  readonly sessionManager: PiSessionManager &
    Readonly<{
      getEntry(id: string): PiTreeEntry | undefined;
      getLeafId(): string | null;
    }>;
  navigateTree(
    targetId: string,
    options?: { readonly summarize?: boolean },
  ): Promise<{
    readonly cancelled: boolean;
  }>;
}

export interface PiSessionStartEvent {
  readonly type?: "session_start";
  /** `/new`, `/resume` and a fork each re-enter with a different session id. */
  readonly reason?: "new" | "resume" | "fork";
}

export interface PiSessionBeforeSwitchEvent {
  readonly type: "session_before_switch";
  readonly reason: "new" | "resume";
  readonly targetSessionFile?: string;
}

export interface PiSessionBeforeForkEvent {
  readonly type: "session_before_fork";
  readonly entryId: string;
  readonly position: "before" | "at";
}

export interface PiSessionShutdownEvent {
  readonly type: "session_shutdown";
  readonly reason: "quit" | "reload" | "new" | "resume" | "fork";
}

export interface PiExtensionApi {
  /** Pi queues a registration made while the extension loads and applies it before any model lookup. */
  registerProvider?(name: string, config: ProviderConfig): void;
  sendMessage?(message: PiCustomMessage, options: { readonly triggerTurn: boolean }): void;
  /** A custom session entry: persisted with the conversation, never part of model context. */
  appendEntry?(customType: string, data?: unknown): void;
  registerCommand(
    name: string,
    options: Readonly<{
      description: string;
      handler(args: string, context: PiTreeCommandContext): Promise<void>;
    }>,
  ): void;
  registerTool(tool: PiRegisteredTool): void;
  getActiveTools(): readonly string[];
  setActiveTools(names: readonly string[]): void;
  registerMessageRenderer<T = unknown>(
    customType: string,
    renderer: (
      message: PiCustomMessage<T>,
      options: PiMessageRenderOptions,
      theme: unknown,
    ) => PiTextComponent | undefined,
  ): void;
  on(
    event: "session_start",
    handler: (event?: PiSessionStartEvent, context?: PiExtensionContext) => void | Promise<void>,
  ): void;
  on(
    event: "session_before_switch",
    handler: (
      event: PiSessionBeforeSwitchEvent,
      context?: PiExtensionContext,
    ) =>
      | void
      | Readonly<{ readonly cancel?: boolean }>
      | Promise<void | Readonly<{ readonly cancel?: boolean }>>,
  ): void;
  on(
    event: "session_before_fork",
    handler: (
      event: PiSessionBeforeForkEvent,
      context?: PiExtensionContext,
    ) =>
      | void
      | Readonly<{ readonly cancel?: boolean }>
      | Promise<void | Readonly<{ readonly cancel?: boolean }>>,
  ): void;
  on(
    event: "session_shutdown",
    handler: (event?: PiSessionShutdownEvent, context?: PiExtensionContext) => void | Promise<void>,
  ): void;
  on(
    event: "before_agent_start",
    handler: (
      event: PiBeforeAgentStartEvent,
      context?: PiExtensionContext,
    ) => void | PiBeforeAgentStartEventResult | Promise<void | PiBeforeAgentStartEventResult>,
  ): void;
  on(
    event: "agent_end",
    handler: (event: PiAgentEndEvent, context?: PiExtensionContext) => void | Promise<void>,
  ): void;
  on(
    event: "message_update",
    handler: (event: PiMessageUpdateEvent, context?: PiExtensionContext) => void | Promise<void>,
  ): void;
  on(
    event: "message_start",
    handler: (
      event: { readonly message: { readonly role: string } },
      context?: PiExtensionContext,
    ) => void | Promise<void>,
  ): void;
  on(
    event: "agent_start",
    handler: (event: unknown, context?: PiExtensionContext) => void | Promise<void>,
  ): void;
  /** Pi persists the replacement when a stopped batch overrides a local argument refusal. */
  on(
    event: "message_end",
    handler: (
      event: { readonly message: PiEndedMessage },
      context?: PiExtensionContext,
    ) => void | Promise<void | { readonly message: PiEndedMessage }>,
  ): void;
  on(
    event: "agent_settled",
    handler: (event: unknown, context?: PiExtensionContext) => void | Promise<void>,
  ): void;
  on(
    event: "tool_call",
    handler: (
      event: PiToolCallEvent,
      context?: PiExtensionContext,
    ) => void | PiToolCallEventResult | Promise<void | PiToolCallEventResult>,
  ): void;
  /** Pi sends the returned messages to the model instead of `event.messages`; undefined keeps them. */
  on(
    event: "context_with_system",
    handler: (event: {
      readonly messages: readonly unknown[];
    }) => { readonly messages: readonly unknown[] } | undefined,
  ): void;
  /** Pi sends the returned payload instead of `event.payload`; undefined keeps it. */
  on(
    event: "before_provider_request",
    handler: (event: { readonly payload: unknown }, context?: PiExtensionContext) => unknown,
  ): void;
  /** Each parsed event of a provider response stream, in order, before Pi handles it. */
  on(
    event: "provider_stream_event",
    handler: (
      event: {
        readonly provider: string;
        readonly api: string;
        readonly model: string;
        readonly data: unknown;
      },
      context?: PiExtensionContext,
    ) => void | Promise<void>,
  ): void;
  /** Pi takes the returned action over its own decision to send a cache warm-up request. */
  on(event: "cache_warming_decision", handler: () => { readonly action: "warm" | "stop" }): void;
}

/**
 * `messages` with Pi's own "Tool <name> not found" answer naming the group, for a granted grouped
 * tool called before `load_tools` loaded its group. Pi answers such a call before any extension hook
 * runs, so the model reads the group only here. The text depends on the grant alone, never on what
 * is loaded now, so every request sends the same transcript bytes. This runs on
 * `context_with_system`: a `context` handler that changes a message makes Pi fold every system
 * message into a leading one, which changes the tool list and misses the whole prompt cache.
 * Undefined when no message changes.
 */
export function withGroupNamedNotFound(
  messages: readonly unknown[],
  groupOf: ReadonlyMap<string, string>,
): { readonly messages: readonly unknown[] } | undefined {
  let changed = false;
  const next = messages.map((message) => {
    const row = message as {
      readonly role?: unknown;
      readonly toolName?: unknown;
      readonly content?: unknown;
    } | null;
    if (row === null || typeof row !== "object" || row.role !== "toolResult") return message;
    const name = row.toolName;
    const group = typeof name === "string" ? groupOf.get(name) : undefined;
    const content = row.content;
    if (
      group === undefined ||
      !Array.isArray(content) ||
      content.length !== 1 ||
      (content[0] as { readonly text?: unknown }).text !== `Tool ${name as string} not found`
    )
      return message;
    changed = true;
    return {
      ...row,
      content: [
        {
          ...(content[0] as object),
          text: `Tool ${name as string} not found: it is in group ${group}, which load_tools had not loaded. Call load_tools with groups ["${group}"], then repeat the call.`,
        },
      ],
    };
  });
  return changed ? { messages: next } : undefined;
}

/**
 * `messages` without the `karst-turn-end` records, which no model reads. `context_with_system` sees
 * Pi's agent messages before `convertToLlm`, so a record is still `role: "custom"` with its
 * `customType` there (`display` changes nothing). Undefined when there is none.
 */
function withoutTurnEnds(
  messages: readonly unknown[],
): { readonly messages: readonly unknown[] } | undefined {
  const isTurnEnd = (message: unknown): boolean => {
    const row = message as { readonly role?: unknown; readonly customType?: unknown } | null;
    return (
      row !== null &&
      typeof row === "object" &&
      row.role === "custom" &&
      row.customType === PI_TURN_END_CUSTOM_TYPE
    );
  };
  return messages.some(isTurnEnd)
    ? { messages: messages.filter((message) => !isTurnEnd(message)) }
    : undefined;
}

/**
 * The line the model reads after a message that starts a turn: the message's own time in
 * `timeZone` (absent: the host's), with the weekday and the offset, so that "next Saturday" needs
 * no date arithmetic. Example: `Now: Sunday 2026-11-29 19:21 (UTC+01:00).`
 */
function piTurnTimeLine(timeZone?: string): (timestamp: number) => string {
  const format = new Intl.DateTimeFormat("en-US", {
    ...(timeZone === undefined ? {} : { timeZone }),
    weekday: "long",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  });
  return (timestamp) => {
    const part: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
    for (const { type, value } of format.formatToParts(timestamp)) part[type] = value;
    // `longOffset` writes "GMT+01:00", and "GMT" alone for a zero offset.
    const offset = (part.timeZoneName ?? "").replace(/^GMT/u, "") || "+00:00";
    return `Now: ${part.weekday} ${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute} (UTC${offset}).`;
  };
}

/**
 * `messages` with each message that starts a turn (a person's `user` message, a
 * `karst-continuation` record) followed, in the same message, by a text block with its time
 * ({@link piTurnTimeLine}). The time is the message's own `timestamp`, so every request writes
 * the same bytes for an earlier message and the cached prefix holds; nothing is stored, and the
 * transcript never shows it. Undefined when no message starts a turn.
 */
function withTurnTimes(
  messages: readonly unknown[],
  timeOf: (timestamp: number) => string,
): { readonly messages: readonly unknown[] } | undefined {
  let changed = false;
  const next = messages.map((message) => {
    const row = message as {
      readonly role?: unknown;
      readonly customType?: unknown;
      readonly content?: unknown;
      readonly timestamp?: unknown;
    } | null;
    if (
      row === null ||
      typeof row !== "object" ||
      typeof row.timestamp !== "number" ||
      !Number.isFinite(row.timestamp) ||
      !(
        row.role === "user" ||
        (row.role === "custom" && row.customType === PI_CONTINUATION_CUSTOM_TYPE)
      )
    )
      return message;
    const content =
      typeof row.content === "string"
        ? [{ type: "text", text: row.content }]
        : Array.isArray(row.content)
          ? row.content
          : undefined;
    if (content === undefined) return message;
    changed = true;
    return { ...row, content: [...content, { type: "text", text: timeOf(row.timestamp) }] };
  });
  return changed ? { messages: next } : undefined;
}

/**
 * The transcript the model reads: without turn end records, with each turn's time, then with
 * grouped tools' "not found" answers naming the group. All run on `context_with_system` (see
 * `withGroupNamedNotFound`). Undefined when no message changes.
 */
function modelTranscript(
  messages: readonly unknown[],
  groupOf: ReadonlyMap<string, string>,
  timeOf: (timestamp: number) => string,
): { readonly messages: readonly unknown[] } | undefined {
  const kept = withoutTurnEnds(messages);
  const timed = withTurnTimes(kept?.messages ?? messages, timeOf) ?? kept;
  return withGroupNamedNotFound(timed?.messages ?? messages, groupOf) ?? timed;
}

/** Copy an Anthropic wire array only when a declaration inside it changes. */
function mapAnthropicItems(items: unknown, rewrite: (item: unknown) => unknown): unknown {
  if (!Array.isArray(items)) return items;
  let changed: unknown[] | undefined;
  for (const [index, item] of items.entries()) {
    const next = rewrite(item);
    if (next === item) continue;
    changed ??= items.slice() as unknown[];
    changed[index] = next;
  }
  return changed ?? items;
}

/** Apply per-tool streaming to Pi's initial roster and its later tool definitions. */
export function anthropicToolInputStreaming(payload: unknown, bufferPreviews: boolean): unknown {
  if (payload === null || typeof payload !== "object") return payload;
  const request = payload as Record<string, unknown>;
  function definition(value: unknown): unknown {
    const tool = value as Record<string, unknown> | null | undefined;
    if (tool?.eager_input_streaming === undefined) return value;
    if (
      !bufferPreviews &&
      typeof tool.name === "string" &&
      SOURCE_PREVIEW_TOOL_NAMES_V1.has(tool.name)
    )
      return value;
    const { eager_input_streaming: _dropped, ...buffered } = tool;
    return buffered;
  }

  const tools = mapAnthropicItems(request.tools, definition);
  const messages = mapAnthropicItems(request.messages, (item) => {
    const message = item as { role?: string; content?: unknown } | null;
    if (message?.role !== "system") return item;
    const content = mapAnthropicItems(message.content, (item) => {
      const block = item as {
        type?: string;
        tool?: { type?: string; definition?: unknown };
      } | null;
      if (block?.type !== "tool_addition" || block.tool?.type !== "tool_definition") return item;
      const next = definition(block.tool.definition);
      return next === block.tool.definition
        ? item
        : { ...block, tool: { ...block.tool, definition: next } };
    });
    return content === message.content ? item : { ...message, content };
  });
  // Older routes offer only a request-wide switch, so they buffer every tool.
  const legacyBeta = "fine-grained-tool-streaming-2025-05-14";
  const betas =
    Array.isArray(request.betas) && request.betas.includes(legacyBeta)
      ? request.betas.filter((beta) => beta !== legacyBeta)
      : request.betas;
  if (tools === request.tools && messages === request.messages && betas === request.betas)
    return payload;
  return {
    ...request,
    ...(tools !== request.tools && { tools }),
    ...(messages !== request.messages && { messages }),
    ...(betas !== request.betas && { betas }),
  };
}

function treeEntryEditorText(entry: PiTreeEntry): string | undefined {
  const content =
    entry.type === "custom_message"
      ? entry.content
      : entry.type === "message" && entry.message?.role === "user"
        ? entry.message.content
        : undefined;
  if (content === undefined) return undefined;
  // Pi 0.87.1 uses contentText(content, "") for these exact entry kinds.
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) throw new Error("invalid tree entry content");
  return content
    .filter((block) => block !== null && typeof block === "object" && block.type === "text")
    .map((block) => {
      if (typeof block.text !== "string") throw new Error("invalid tree entry text");
      return block.text;
    })
    .join("");
}

function treeCommandArguments(args: string): { token: string; entryId: string } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || !keys.includes("token") || !keys.includes("entryId")) return undefined;
  if (typeof record.token !== "string" || record.token.length === 0 || record.token.length > 128) {
    return undefined;
  }
  if (
    typeof record.entryId !== "string" ||
    record.entryId.length === 0 ||
    record.entryId.length > 256
  ) {
    return undefined;
  }
  return { token: record.token, entryId: record.entryId };
}

function registerTreeNavigationCommand(pi: PiExtensionApi): void {
  pi.registerCommand("karst-tree", {
    description: "Navigate to a conversation tree entry",
    async handler(args, context) {
      const command = treeCommandArguments(args);
      if (command === undefined) return;
      const { token, entryId } = command;
      const notify = (
        outcome: Readonly<Record<string, unknown>>,
        type: "info" | "warning" | "error",
      ) => {
        context.ui?.notify(
          `${PI_TREE_OUTCOME_PREFIX}${JSON.stringify({ token, entryId, ...outcome })}`,
          type,
        );
      };
      try {
        const entry = context.sessionManager.getEntry(entryId);
        if (entry === undefined) {
          notify({ status: "error", error: "entry-not-found" }, "error");
          return;
        }
        const editorText = treeEntryEditorText(entry);
        const expectedLeafId = editorText === undefined ? entryId : entry.parentId;
        const result = await context.navigateTree(entryId, { summarize: false });
        if (result.cancelled === true) {
          notify({ status: "cancelled" }, "warning");
          return;
        }
        if (result.cancelled !== false || context.sessionManager.getLeafId() !== expectedLeafId) {
          notify({ status: "error", error: "navigation-failed" }, "error");
          return;
        }
        notify(
          {
            status: "ok",
            leafId: expectedLeafId,
            ...(editorText === undefined ? {} : { editorText }),
          },
          "info",
        );
      } catch {
        notify({ status: "error", error: "navigation-failed" }, "error");
      }
    },
  });
}

type ClassifierRecordArguments =
  | {
      readonly ok: true;
      readonly token: string;
      readonly details: Record<string, unknown>;
      readonly text: string;
    }
  /** `token` when it was readable, so the host's wait ends with an error instead of its timeout. */
  | { readonly ok: false; readonly token: string | undefined };

function classifierRecordArguments(args: string): ClassifierRecordArguments {
  if (Buffer.byteLength(args, "utf8") > PI_CLASSIFIER_RECORD_MAX_BYTES)
    return { ok: false, token: undefined };
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    return { ok: false, token: undefined };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    return { ok: false, token: undefined };
  const record = parsed as Record<string, unknown>;
  const { token, details } = record;
  if (typeof token !== "string" || token.length === 0 || token.length > 128)
    return { ok: false, token: undefined };
  const keys = Object.keys(record);
  if (keys.length !== 2 || !keys.includes("details")) return { ok: false, token };
  if (details === null || typeof details !== "object" || Array.isArray(details))
    return { ok: false, token };
  const { request, outcome } = details as Record<string, unknown>;
  const summary =
    outcome !== null && typeof outcome === "object"
      ? (outcome as Record<string, unknown>).summary
      : undefined;
  if (typeof request !== "string" || typeof summary !== "string") return { ok: false, token };
  return {
    ok: true,
    token,
    details: details as Record<string, unknown>,
    text: `Classifier request: ${request}\nClassifier outcome: ${summary}`,
  };
}

/**
 * `/karst-classifier-record {token, details}`: the host records a finished classifier turn in the conversation.
 * The message enters Pi's session (and later model context) without starting a turn; the host's
 * own validation already happened, so this checks only the frame it reads.
 */
function registerClassifierRecordCommand(pi: PiExtensionApi): void {
  pi.registerCommand("karst-classifier-record", {
    description: "Record a classifier turn in the conversation",
    async handler(args, context) {
      // The token is not authenticated: the host refuses any caller prompt that starts with this
      // command, so only the service sends it (FILE: verify a per-run token here if that changes).
      const command = classifierRecordArguments(args);
      const notify = (outcome: Readonly<Record<string, unknown>>, type: "info" | "error") => {
        context.ui?.notify(
          `${PI_CLASSIFIER_RECORD_OUTCOME_PREFIX}${JSON.stringify({ token: command.token, ...outcome })}`,
          type,
        );
      };
      if (!command.ok) {
        if (command.token !== undefined) notify({ status: "error", error: "malformed" }, "error");
        return;
      }
      if (pi.sendMessage === undefined) {
        notify({ status: "error", error: "send-unavailable" }, "error");
        return;
      }
      try {
        pi.sendMessage(
          {
            customType: PI_CLASSIFIER_RECORD_CUSTOM_TYPE,
            content: command.text,
            display: true,
            details: command.details,
          },
          { triggerTurn: false },
        );
      } catch {
        notify({ status: "error", error: "send-failed" }, "error");
        return;
      }
      try {
        persistRecordedSession(context.sessionManager);
      } catch {
        // Never acknowledged while the record exists only in memory.
        notify({ status: "error", error: "persist-failed" }, "error");
        return;
      }
      notify({ status: "ok" }, "info");
    },
  });
}

type AutomaticMessageArguments =
  | {
      readonly ok: true;
      readonly token: string;
      readonly content: string;
      readonly details: Record<string, unknown>;
    }
  | { readonly ok: false; readonly token: string | undefined };

function automaticMessageArguments(args: string): AutomaticMessageArguments {
  if (Buffer.byteLength(args, "utf8") > PI_AUTOMATIC_MESSAGE_MAX_BYTES)
    return { ok: false, token: undefined };
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    return { ok: false, token: undefined };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    return { ok: false, token: undefined };
  const record = parsed as Record<string, unknown>;
  const { token, content, details } = record;
  if (typeof token !== "string" || token.length === 0 || token.length > 128)
    return { ok: false, token: undefined };
  if (
    Object.keys(record).length !== 3 ||
    typeof content !== "string" ||
    content.length === 0 ||
    content.length > PI_AUTOMATIC_MESSAGE_MAX_CONTENT_CHARS ||
    details === null ||
    typeof details !== "object" ||
    Array.isArray(details)
  )
    return { ok: false, token };
  const frame = details as Record<string, unknown>;
  if (frame.v !== 1 || typeof frame.kind !== "string" || frame.triggerTurn !== true)
    return { ok: false, token };
  return { ok: true, token, content, details: frame };
}

/**
 * `/karst-continuation {token, content, details}`: the host sends an automatic continuation
 * (`plan-continuation.ts`), which appends the message and starts a turn. An extension command runs
 * before Pi's `prompt` checks the model and its auth, so it makes the same two checks here and
 * acknowledges `no-model` or `no-auth` instead of a turn that cannot run. The acknowledgement
 * follows the send, not the turn: `pi.sendMessage` does not wait on the run. The token is not
 * authenticated: the host refuses any caller prompt that starts with this command, so only the
 * service sends it. The message needs no explicit persist: it is written on `message_end` and the
 * run adds an assistant message.
 */
function registerContinuationCommand(pi: PiExtensionApi): void {
  pi.registerCommand("karst-continuation", {
    description: "Send an automatic continuation message",
    async handler(args, context) {
      const command = automaticMessageArguments(args);
      const notify = (outcome: Readonly<Record<string, unknown>>, type: "info" | "error") => {
        context.ui?.notify(
          `${PI_CONTINUATION_OUTCOME_PREFIX}${JSON.stringify({ token: command.token, ...outcome })}`,
          type,
        );
      };
      const fail = (error: string) => notify({ status: "error", error }, "error");
      if (!command.ok) {
        if (command.token !== undefined) fail("malformed");
        return;
      }
      if (pi.sendMessage === undefined) return fail("send-unavailable");
      // The checks of `AgentSession.prompt` (agent-session.js: "Validate model").
      const { model, modelRegistry } = context;
      if (model === undefined || model === null) return fail("no-model");
      let hasAuth = false;
      try {
        hasAuth =
          modelRegistry !== undefined &&
          (modelRegistry.hasConfiguredAuth(model) ||
            (await modelRegistry.getProviderAuth(model.provider)) !== undefined);
      } catch {
        hasAuth = false;
      }
      if (!hasAuth) return fail("no-auth");
      try {
        pi.sendMessage(
          {
            customType: PI_CONTINUATION_CUSTOM_TYPE,
            content: command.content,
            display: true,
            details: command.details,
          },
          { triggerTurn: true },
        );
      } catch {
        return fail("start-failed");
      }
      notify({ status: "ok" }, "info");
    },
  });
}

/**
 * `/karst-page-record {token, page}`: the host keeps a message's validated page context with the
 * conversation, as a custom entry outside model context, so read_page_context
 * finds it after a restart and in a fork of the branch. `{token, failedMessage}` keeps a message Pi
 * refused before its run started the same way, for a later audit of the session file, and
 * `{token, attachments}` a message's attached text files, read back by attachment id, and
 * `{token, revision}` the latest accepted revision before a message, which Rewind and Fork restore.
 * Like the classifier record, only the service sends it; this checks only the frame it reads.
 */
function registerPageRecordCommand(pi: PiExtensionApi): void {
  pi.registerCommand("karst-page-record", {
    description: "Keep a message's page context, files, refusal or revision with the conversation",
    async handler(args, context) {
      let token: string | undefined;
      let entry: { readonly customType: string; readonly data: unknown } | undefined;
      try {
        if (Buffer.byteLength(args, "utf8") <= PI_PAGE_RECORD_MAX_BYTES) {
          const parsed = JSON.parse(args) as Record<string, unknown>;
          if (
            typeof parsed.token === "string" &&
            parsed.token.length > 0 &&
            parsed.token.length <= 128
          )
            token = parsed.token;
          const record = (value: unknown): boolean =>
            value !== null && typeof value === "object" && !Array.isArray(value);
          if (Object.keys(parsed).length === 2) {
            if (record(parsed.page))
              entry = { customType: PI_PAGE_RECORD_CUSTOM_TYPE, data: parsed.page };
            else if (record(parsed.failedMessage))
              entry = { customType: PI_FAILED_MESSAGE_CUSTOM_TYPE, data: parsed.failedMessage };
            else if (record(parsed.attachments))
              entry = { customType: PI_ATTACHMENTS_CUSTOM_TYPE, data: parsed.attachments };
            else if (record(parsed.revision))
              entry = { customType: PI_REVISION_RECORD_CUSTOM_TYPE, data: parsed.revision };
          }
        }
      } catch {
        /* malformed: no token, the host's wait times out */
      }
      if (token === undefined) return;
      const notify = (outcome: Readonly<Record<string, unknown>>, type: "info" | "error") => {
        context.ui?.notify(
          `${PI_PAGE_RECORD_OUTCOME_PREFIX}${JSON.stringify({ token, ...outcome })}`,
          type,
        );
      };
      if (entry === undefined) return notify({ status: "error", error: "malformed" }, "error");
      if (pi.appendEntry === undefined)
        return notify({ status: "error", error: "append-unavailable" }, "error");
      try {
        pi.appendEntry(entry.customType, entry.data);
        persistRecordedSession(context.sessionManager);
      } catch {
        return notify({ status: "error", error: "persist-failed" }, "error");
      }
      notify({ status: "ok" }, "info");
    },
  });
}

/**
 * Pi writes a session's file only once the session holds a user or assistant message
 * (`SessionManager._persist`), so a conversation whose turns all ran on the classifier would keep its records
 * only in memory and lose them, open question included, at the next restart. After a record, a
 * persisted session whose file does not exist yet gets one: its header and entries, written
 * exclusively, then loaded back with Pi's own `setSessionFile`, which marks the file written so Pi
 * appends every later entry itself. The reload rebuilds the leaf as the last entry, so it runs only
 * while the leaf is the last entry. An in-memory session (`isPersisted()` false, no file) and a
 * session whose file exists are left as they are. Throws when the file cannot be made.
 */
function persistRecordedSession(manager: PiSessionManager | undefined): void {
  if (manager === undefined || manager.isPersisted?.() === false) return;
  const file = manager.getSessionFile?.();
  if (typeof file !== "string" || existsSync(file)) return;
  // `ReadonlySessionManager` is a type-level view of Pi's `SessionManager`; the method exists at run time.
  const setSessionFile = (manager as { readonly setSessionFile?: unknown }).setSessionFile;
  const header = manager.getHeader?.();
  const entries = manager.getEntries?.();
  if (
    typeof setSessionFile !== "function" ||
    header === null ||
    header === undefined ||
    entries === undefined ||
    manager.getLeafId?.() !== (entries.at(-1)?.id ?? null)
  ) {
    throw new Error("the session cannot be written");
  }
  writeFileSync(file, [header, ...entries].map((entry) => `${JSON.stringify(entry)}\n`).join(""), {
    flag: "wx",
  });
  (setSessionFile as (path: string) => void).call(manager, file);
}

/**
 * Read one trusted conversation key from a Pi handler context.
 *
 * Defensive on purpose: an absent context, an absent accessor, a throwing
 * accessor or a value the host cannot use as an attachment key all mean the
 * same thing — this client has no durable conversation identity — and that
 * must be refused, never silently replaced by a per-connection substitute.
 */
export function piAttachmentKeyFromContext(context: unknown): string | undefined {
  if (context === null || typeof context !== "object") return undefined;
  const manager = (context as PiExtensionContext).sessionManager;
  if (manager === null || typeof manager !== "object") return undefined;
  const read = manager.getSessionId;
  if (typeof read !== "function") return undefined;
  let value: unknown;
  try {
    value = read.call(manager);
  } catch {
    return undefined;
  }
  if (typeof value !== "string" || value.includes("\0")) return undefined;
  const bytes = new TextEncoder().encode(value).byteLength;
  return bytes === 0 || bytes > TOOL_ATTACHMENT_KEY_MAX_UTF8_BYTES_V1 ? undefined : value;
}

export type PiMcpBridgeFailureReason =
  | "configuration-invalid"
  | "tool-catalog-drift"
  | "tool-call-failed"
  | "mutation-outcome-unknown";

/** A fenced mutation's text; its result's `details.notSent` is {@link SOURCE_MUTATION_STOPPED_V1}. */
const MUTATION_STOPPED_TEXT = "Source mutation stopped for authoritative review";

export class PiMcpBridgeRefusal extends Error {
  readonly details?: unknown;

  constructor(
    readonly reason: PiMcpBridgeFailureReason,
    detail: string,
    options: {
      readonly cause?: unknown;
      readonly details?: unknown;
    } = {},
  ) {
    super(
      `pi-mcp-bridge: ${reason}: ${detail}`,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "PiMcpBridgeRefusal";
    this.details = options.details;
  }
}

function refusal(
  reason: PiMcpBridgeFailureReason,
  detail: string,
  options: {
    readonly cause?: unknown;
    readonly details?: unknown;
  } = {},
): PiMcpBridgeRefusal {
  return new PiMcpBridgeRefusal(reason, detail, options);
}

function exactRecord(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw refusal("configuration-invalid", `${at} must be an object`);
  }
  const actual = Reflect.ownKeys(value);
  if (actual.some((key) => typeof key !== "string")) {
    throw refusal("configuration-invalid", `${at} keys are invalid`);
  }
  const names = (actual as string[]).sort();
  const expected = [...keys].sort();
  if (names.length !== expected.length || names.some((name, index) => name !== expected[index])) {
    throw refusal("configuration-invalid", `${at} keys are invalid`);
  }
  return value as Record<string, unknown>;
}

function ownText(value: unknown, at: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.includes("\0")) {
    throw refusal("configuration-invalid", `${at} must be non-empty text without NUL`);
  }
  return value;
}

function ownJson(value: unknown, at: string, seen: Set<object> = new Set()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object") {
    throw refusal("configuration-invalid", `${at} is not JSON data`);
  }
  if (seen.has(value)) throw refusal("configuration-invalid", `${at} is cyclic`);
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return Object.freeze(value.map((entry, index) => ownJson(entry, `${at}[${index}]`, seen)));
    }
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== "string")) {
      throw refusal("configuration-invalid", `${at} contains a symbol key`);
    }
    const entries = (keys as string[])
      .sort()
      .map(
        (key) =>
          [key, ownJson((value as Record<string, unknown>)[key], `${at}.${key}`, seen)] as const,
      );
    return Object.freeze(Object.fromEntries(entries));
  } finally {
    seen.delete(value);
  }
}

function ownIdentity(value: PiMcpBridgeIdentity): PiMcpBridgeIdentity {
  const record = exactRecord(value, ["schema", "clientName", "clientVersion"], "bridge identity");
  const schema = record.schema;
  const clientName = record.clientName;
  const clientVersion = record.clientVersion;
  return Object.freeze({
    schema: ownText(schema, "bridge identity.schema"),
    clientName: ownText(clientName, "bridge identity.clientName"),
    clientVersion: ownText(clientVersion, "bridge identity.clientVersion"),
  });
}

function ownToolSpec(value: unknown, at: string): PiMcpBridgeToolSpec {
  const hasMetadata =
    value !== null && typeof value === "object" && Object.hasOwn(value, "privateBridgeMetadata");
  const hasOutputSchema =
    value !== null && typeof value === "object" && Object.hasOwn(value, "outputSchema");
  const record = exactRecord(
    value,
    [
      "name",
      "description",
      "inputSchema",
      ...(hasOutputSchema ? ["outputSchema"] : []),
      ...(hasMetadata ? ["privateBridgeMetadata"] : []),
    ],
    at,
  );
  const name = record.name;
  const description = record.description;
  const inputSchema = record.inputSchema;
  if (inputSchema === null || typeof inputSchema !== "object" || Array.isArray(inputSchema)) {
    throw refusal("configuration-invalid", `${at}.inputSchema must be an object`);
  }
  if (
    hasOutputSchema &&
    (record.outputSchema === null ||
      typeof record.outputSchema !== "object" ||
      Array.isArray(record.outputSchema))
  ) {
    throw refusal("configuration-invalid", `${at}.outputSchema must be an object`);
  }
  if (
    record.privateBridgeMetadata !== undefined &&
    (record.privateBridgeMetadata === null ||
      typeof record.privateBridgeMetadata !== "object" ||
      Array.isArray(record.privateBridgeMetadata))
  ) {
    throw refusal("configuration-invalid", `${at}.privateBridgeMetadata must be an object`);
  }
  return Object.freeze({
    name: ownText(name, `${at}.name`),
    description: ownText(description, `${at}.description`),
    inputSchema: ownJson(inputSchema, `${at}.inputSchema`) as object,
    ...(hasOutputSchema
      ? {
          outputSchema: ownJson(record.outputSchema, `${at}.outputSchema`) as object,
        }
      : {}),
    ...(record.privateBridgeMetadata === undefined
      ? {}
      : {
          privateBridgeMetadata: ownJson(
            record.privateBridgeMetadata,
            `${at}.privateBridgeMetadata`,
          ) as Readonly<Record<string, unknown>>,
        }),
  });
}

function assertExactArray(value: readonly unknown[], at: string): void {
  const expected = new Set([
    "length",
    ...Array.from({ length: value.length }, (_entry, index) => String(index)),
  ]);
  const actual = Reflect.ownKeys(value);
  if (
    actual.length !== expected.size ||
    actual.some((key) => typeof key !== "string" || !expected.has(key))
  ) {
    throw refusal("configuration-invalid", `${at} must be a dense array without extra keys`);
  }
}

function ownCanonicalExpectedTools(value: unknown): readonly PiMcpBridgeToolSpec[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw refusal("configuration-invalid", "expectedTools must be a non-empty array");
  }
  assertExactArray(value, "expectedTools");
  let previous: string | undefined;
  const tools = value.map((entry, index) => {
    const spec = ownToolSpec(entry, `expectedTools[${index}]`);
    if (spec.name.includes(",") || (previous !== undefined && previous >= spec.name)) {
      throw refusal(
        "configuration-invalid",
        "expectedTools names are duplicate, noncanonical, or invalid",
      );
    }
    previous = spec.name;
    return spec;
  });
  return Object.freeze(tools);
}

function ownServer(value: unknown): PiMcpBridgeConfig["server"] {
  const record = exactRecord(value, ["command", "args", "env"], "server");
  const command = record.command;
  const args = record.args;
  const env = record.env;
  if (
    !Array.isArray(args) ||
    args.some((entry) => typeof entry !== "string" || entry.includes("\0"))
  ) {
    throw refusal("configuration-invalid", "server.args must contain only text without NUL");
  }
  assertExactArray(args, "server.args");
  if (env === null || typeof env !== "object" || Array.isArray(env)) {
    throw refusal("configuration-invalid", "server.env must be an object");
  }
  const ownedEnvironment: Record<string, string> = {};
  for (const key of Reflect.ownKeys(env)) {
    if (typeof key !== "string")
      throw refusal("configuration-invalid", "server.env keys are invalid");
    const entry = (env as Record<string, unknown>)[key];
    if (typeof entry !== "string" || entry.includes("\0")) {
      throw refusal("configuration-invalid", `server.env.${key} must be text without NUL`);
    }
    ownedEnvironment[key] = entry;
  }
  return Object.freeze({
    command: ownText(command, "server.command"),
    args: Object.freeze([...args]),
    env: Object.freeze(ownedEnvironment),
  });
}

export function ownPiMcpBridgeConfig(value: unknown, schema: string): PiMcpBridgeConfig {
  const expectedSchema = ownText(schema, "expected bridge schema");
  const hasAgentClient =
    value !== null && typeof value === "object" && Object.hasOwn(value, "agentClientPath");
  const hasRecoveryPath =
    value !== null && typeof value === "object" && Object.hasOwn(value, "sourceRecoveryRecordPath");
  const hasProviderClaim =
    value !== null && typeof value === "object" && Object.hasOwn(value, "providerClaim");
  const hasPlanTool =
    value !== null && typeof value === "object" && Object.hasOwn(value, "planTool");
  const hasAgentNetwork =
    value !== null && typeof value === "object" && Object.hasOwn(value, "agentNetwork");
  const record = exactRecord(
    value,
    [
      "schema",
      hasAgentClient ? "agentClientPath" : "server",
      "expectedTools",
      ...(hasRecoveryPath ? ["sourceRecoveryRecordPath"] : []),
      ...(hasProviderClaim ? ["providerClaim"] : []),
      ...(hasPlanTool ? ["planTool"] : []),
      ...(hasAgentNetwork ? ["agentNetwork"] : []),
    ],
    "bridge config",
  );
  const actualSchema = record.schema;
  const expectedTools = record.expectedTools;
  if (actualSchema !== expectedSchema) {
    throw refusal("configuration-invalid", "bridge config schema is invalid");
  }
  return Object.freeze({
    schema: expectedSchema,
    ...(hasAgentClient
      ? { agentClientPath: ownAgentClientPath(record.agentClientPath) }
      : { server: ownServer(record.server) }),
    expectedTools: ownCanonicalExpectedTools(expectedTools),
    ...(hasRecoveryPath
      ? {
          sourceRecoveryRecordPath: ownText(
            record.sourceRecoveryRecordPath,
            "bridge config.sourceRecoveryRecordPath",
          ),
        }
      : {}),
    ...(hasProviderClaim ? { providerClaim: ownPiMcpProviderClaim(record.providerClaim) } : {}),
    ...(hasPlanTool ? { planTool: ownPlanToolFlag(record.planTool) } : {}),
    ...(hasAgentNetwork ? { agentNetwork: ownAgentNetwork(record.agentNetwork) } : {}),
  });
}

function ownAgentClientPath(value: unknown): string {
  const path = ownText(value, "bridge config.agentClientPath");
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw refusal("configuration-invalid", "bridge config.agentClientPath must be absolute");
  }
  return path;
}

function ownPlanToolFlag(value: unknown): true {
  if (value !== true) throw refusal("configuration-invalid", "bridge config.planTool must be true");
  return true;
}

function ownAgentNetwork(value: unknown): PiAgentNetwork {
  if (value !== "full" && value !== "allowlist")
    throw refusal(
      "configuration-invalid",
      'bridge config.agentNetwork must be "full" or "allowlist"',
    );
  return value;
}

function ownPiMcpProviderClaim(value: unknown): PiMcpProviderClaimConfig {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw refusal("configuration-invalid", "bridge config.providerClaim must be an object");
  }
  const row = value as Record<string, unknown>;
  const hasReservationToken = Object.hasOwn(row, "reservationToken");
  const claim = exactRecord(
    value,
    hasReservationToken
      ? ["controlSocketPath", "attachmentId", "credential", "reservationToken"]
      : ["controlSocketPath", "attachmentId", "credential"],
    "bridge config.providerClaim",
  );
  const controlSocketPath = ownText(claim.controlSocketPath, "providerClaim.controlSocketPath");
  const attachmentId = ownText(claim.attachmentId, "providerClaim.attachmentId");
  const credential = ownText(claim.credential, "providerClaim.credential");
  if (
    !isAbsolute(controlSocketPath) ||
    resolve(controlSocketPath) !== controlSocketPath ||
    !/^paa1_[0-9a-f]{32}$/u.test(attachmentId) ||
    credential.includes("\0")
  ) {
    throw refusal("configuration-invalid", "bridge config.providerClaim is invalid");
  }
  const reservationToken = hasReservationToken
    ? ownText(claim.reservationToken, "providerClaim.reservationToken")
    : undefined;
  if (reservationToken !== undefined && !/^[0-9a-f]{32}$/u.test(reservationToken)) {
    throw refusal(
      "configuration-invalid",
      "bridge config.providerClaim.reservationToken is invalid",
    );
  }
  return Object.freeze({
    controlSocketPath,
    attachmentId,
    credential,
    ...(reservationToken === undefined ? {} : { reservationToken }),
  });
}

function piSessionIdFromFileText(text: string, workspace: string): string {
  const firstLine = text.split("\n", 1)[0];
  if (firstLine === undefined)
    throw refusal("configuration-invalid", "Pi resume target has no session header");
  let parsed: unknown;
  try {
    parsed = JSON.parse(firstLine);
  } catch (error) {
    throw refusal("configuration-invalid", "Pi resume target header is invalid", { cause: error });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw refusal("configuration-invalid", "Pi resume target header is invalid");
  }
  const header = parsed as Record<string, unknown>;
  if (
    header.type !== "session" ||
    typeof header.id !== "string" ||
    header.id.length === 0 ||
    header.id.includes("\0") ||
    typeof header.cwd !== "string" ||
    resolve(header.cwd) !== resolve(workspace)
  ) {
    throw refusal("configuration-invalid", "Pi resume target is not a session in this workspace");
  }
  return header.id;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * The model's text blocks must be the projection of the structured result they accompany: the
 * first block the same JSON value, the rest the same text.
 */
function assertResultCorrespondence(result: PiMcpBridgeCallResult): void {
  if (result.structuredContent === undefined) return;
  const [json, ...blocks] = modelToolContentV1(result.structuredContent);
  const [first, ...rest] = Array.isArray(result.content) ? result.content : [];
  if (
    first?.type !== "text" ||
    typeof first.text !== "string" ||
    canonical(JSON.parse(first.text)) !== canonical(JSON.parse(json!.text)) ||
    canonical(rest) !== canonical(blocks)
  ) {
    throw new Error("structured result differs from its model text projection");
  }
}

/**
 * Whether `actual` is the JSON value `expected`, key order aside. The walk follows `expected`'s
 * keys and elements, so it ends on any `actual`; nothing is copied or serialized.
 */
function sameJsonValue(expected: unknown, actual: unknown): boolean {
  if (expected === actual) return true;
  if (expected === null || typeof expected !== "object") return false;
  if (actual === null || typeof actual !== "object") return false;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    for (let index = 0; index < expected.length; index += 1) {
      if (!sameJsonValue(expected[index], actual[index])) return false;
    }
    return true;
  }
  if (Array.isArray(actual)) return false;
  const keys = Object.keys(expected);
  if (Object.keys(actual).length !== keys.length) return false;
  for (const key of keys) {
    if (
      !Object.hasOwn(actual, key) ||
      !sameJsonValue(
        (expected as Record<string, unknown>)[key],
        (actual as Record<string, unknown>)[key],
      )
    )
      return false;
  }
  return true;
}

/**
 * The live catalog must be the attached one as the server lists it (`listedToolSpecsV1`: each
 * output schema admits the result's `diagnosticGuide`). `attached` is the owned config's
 * `expectedTools`, already validated; the live list is compared in place against it, field by
 * field, so it is neither copied nor serialized. Returns the attached specs: Pi declares the domain
 * output schema, so codemode's description of a call's value is unchanged.
 */
export function assertPiMcpBridgeToolParity(
  attached: readonly PiMcpBridgeToolSpec[],
  actualValue: unknown,
): readonly PiMcpBridgeToolSpec[] {
  const expected = listedToolSpecsV1(attached);
  if (!Array.isArray(actualValue) || actualValue.length !== expected.length) {
    throw refusal("tool-catalog-drift", "live tool count differs from the attached catalog");
  }
  const actualByName = new Map<unknown, Readonly<Record<string, unknown>>>();
  for (const tool of actualValue as unknown[]) {
    if (tool === null || typeof tool !== "object" || Array.isArray(tool)) {
      throw refusal("tool-catalog-drift", "live tool catalog contains a non-object member");
    }
    actualByName.set((tool as Record<string, unknown>).name, tool as Record<string, unknown>);
  }
  if (actualByName.size !== expected.length) {
    throw refusal("tool-catalog-drift", "live tool names contain a duplicate");
  }
  for (const expectedTool of expected) {
    const actualTool = actualByName.get(expectedTool.name);
    if (
      actualTool === undefined ||
      actualTool.description !== expectedTool.description ||
      !sameJsonValue(expectedTool.inputSchema, actualTool.inputSchema) ||
      !sameJsonValue(expectedTool.outputSchema, actualTool.outputSchema)
    ) {
      throw refusal(
        "tool-catalog-drift",
        `live specification for ${expectedTool.name} differs from the expected catalog`,
      );
    }
  }
  return attached;
}

export async function loadPiMcpBridgeConfig(
  path: string,
  schema: string = AGENT_PI_MCP_BRIDGE_SCHEMA,
): Promise<PiMcpBridgeConfig> {
  if (typeof path !== "string" || path.trim().length === 0 || path.includes("\0")) {
    throw refusal("configuration-invalid", "bridge config path is invalid");
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw refusal("configuration-invalid", "bridge config could not be decoded", { cause: error });
  }
  return ownPiMcpBridgeConfig(decoded, schema);
}

/** The bridge's own connection: the proxy in this process, or a stdio proxy process. */
function connectBridge(
  config: PiMcpBridgeConfig,
  identity: PiMcpBridgeIdentity,
): Promise<PiMcpBridgeClient> {
  return connectClient(
    config.agentClientPath === undefined
      ? new StdioClientTransport(piMcpStdioParameters(config))
      : new InProcessAgentMcpProxyTransport(config.agentClientPath),
    identity,
  );
}

async function connectClient(
  transport: Transport,
  identity: PiMcpBridgeIdentity,
): Promise<PiMcpBridgeClient> {
  const client = new Client(
    { name: identity.clientName, version: identity.clientVersion },
    { jsonSchemaValidator: lazyJsonSchemaValidator() },
  );
  // The pinned MCP SDK has no untimed request option. Skip only its timeout setup for this
  // bridge's sentinel; response handling, cancellation and disconnect remain SDK-owned.
  const timers = client as unknown as {
    _setupTimeout: (id: number, timeout: number, ...rest: unknown[]) => void;
  };
  const setupTimeout = timers._setupTimeout.bind(client);
  timers._setupTimeout = (id, timeout, ...rest) => {
    if (timeout !== -1) setupTimeout(id, timeout, ...rest);
  };
  await client.connect(transport);
  return {
    async listTools() {
      const answer = await client.listTools();
      return {
        tools: answer.tools.map((tool) => ({
          name: tool.name,
          description: tool.description ?? "",
          inputSchema: tool.inputSchema as Record<string, unknown>,
          ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
        })),
      };
    },
    async callTool(input, options) {
      const result = await client.callTool(input, undefined, options);
      if (!("content" in result) || !Array.isArray(result.content)) {
        throw refusal(
          "tool-call-failed",
          `${input.name} returned a task handle instead of a completed result`,
        );
      }
      return {
        ...result,
        content: result.content as readonly Record<string, unknown>[],
      };
    },
    async notifySourcePreview(input) {
      await client.notification({ method: "notifications/karst/source-preview", params: input });
    },
    async close() {
      await client.close();
    },
  };
}

/**
 * A coded refusal raised while Pi prepares a call's arguments, before any MCP call. Pi returns its
 * `toolResult` as the call's result (`patches/@earendil-works__pi-agent-core@1.7.0.patch`): a
 * non-error result shaped as `execute` returns a bridged MCP result, so the refusal is counted and
 * shown as any domain refusal. A Pi without the patch, such as the bundle `karst agent` runs, shows
 * the model the message, the same JSON, as an error result. Its codes' `fix`, `stop` and `topic`
 * come in the refusal's `diagnosticGuide`, as the server adds them.
 */
function argumentRefusal(toolName: string, refused: Readonly<Record<string, unknown>>): Error {
  const value = withDiagnosticGuideV1(refused, registeredDiagnosticGuide);
  const result = Object.freeze({
    content: Object.freeze([...modelToolContentV1(value)]),
    structuredContent: value,
  });
  return Object.assign(new Error(JSON.stringify(value)), {
    toolResult: Object.freeze({
      content: result.content,
      details: Object.freeze({ mcpTool: toolName, result }),
      structuredContent: value,
    }),
  });
}

/**
 * Pi validates model arguments against the tool's `parameters` before `execute`, and on failure
 * shows the model its uncoded text. The bridge runs the same validator first and throws the coded
 * refusal instead (`argumentRefusal`): a refused JSON-domain result with one KST_SOURCE_REQUEST_INVALID per
 * offending argument path.
 *
 * Pi's validator also coerces, and some coercions change the value: `null` becomes `"null"`, `""`,
 * `0` or `false`, and 3.5 becomes 3 for an integer. Those are refused the same way. Coercions that
 * keep the value (`"5"` to 5, one value to a one-item array, dropping an optional `null`, inside a
 * union arm too, and an array or object sent as its JSON text) pass, and arguments a coercion changed are returned coerced: Pi validates them
 * again against the model schema, which reduces some shapes to a described object and so cannot
 * coerce inside them.
 *
 * An empty `{}` the schema refuses passes unchanged: it is what Pi hands a tool for malformed JSON,
 * and Pi's own validation then shows the model the parse error and the text it sent.
 */
const isEmptyArguments = (args: unknown): boolean =>
  args !== null &&
  typeof args === "object" &&
  Object.getPrototypeOf(args) === Object.prototype &&
  Object.keys(args).length === 0;

export function piToolArguments(name: string, parameters: object, args: unknown): unknown {
  const refuse = (fallback: string, reported: readonly string[]): never => {
    const { diagnostics, omittedCount } = toolArgumentDiagnosticsV1(
      name,
      parameters,
      args,
      fallback,
      reported,
    );
    throw argumentRefusal(name, {
      revision: 1,
      outcome: "refused",
      diagnostics,
      ...(omittedCount === 0 ? {} : { omittedCount }),
    });
  };
  const prepared = withoutModelSlips(parameters, args, parameters as SchemaNode);
  let coerced: unknown;
  try {
    coerced = validateToolArguments({ name, description: "", parameters } as never, {
      type: "toolCall",
      id: "",
      name,
      arguments: prepared as never,
    });
  } catch (error) {
    // Pi hands a tool `{}` for arguments that are not valid JSON and reports the parse error, with
    // the text, when it validates them; refusing a missing field here would hide that.
    if (isEmptyArguments(args)) return args;
    const fallback = (error instanceof Error ? error.message : String(error)).split(
      "\n\nReceived arguments:",
    )[0]!;
    // Pi lists each rejected path as "  - <dotted path>: <message>", the root as "root".
    return refuse(
      fallback,
      [...fallback.matchAll(/^ {2}- (.+?): /gmu)].map(([, path]) => (path === "root" ? "" : path!)),
    );
  }
  const lossy = lossyCoercionPaths(prepared, coerced, "");
  if (lossy.length > 0) {
    return refuse(`coercion would change the value at: ${lossy.join(", ")}`, lossy);
  }
  return isDeepStrictEqual(args, coerced) ? args : coerced;
}

type SchemaNode = Readonly<Record<string, unknown>>;
const isSchemaNode = (value: unknown): value is SchemaNode =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** `schema` with a root `$defs` reference followed. */
function resolvedSchema(schema: unknown, root: SchemaNode): unknown {
  if (!isSchemaNode(schema) || typeof schema.$ref !== "string") return schema;
  const name = /^#\/\$defs\/([^/]+)$/u.exec(schema.$ref)?.[1];
  const definitions = root.$defs;
  return name !== undefined && isSchemaNode(definitions) ? definitions[name] : schema;
}

/** The JSON value `text` spells, or undefined when it is not JSON. */
function jsonTextValue(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Whether `schema` admits `null`: no type constraint, a `null` type or const, or a union arm that does. */
function admitsNull(schema: unknown, root: SchemaNode): boolean {
  const node = resolvedSchema(schema, root);
  if (!isSchemaNode(node)) return true;
  const arms = node.anyOf ?? node.oneOf;
  if (Array.isArray(arms)) return arms.some((arm) => admitsNull(arm, root));
  if ("const" in node) return node.const === null;
  if (Array.isArray(node.enum)) return node.enum.includes(null);
  if (node.type === undefined) return true;
  return Array.isArray(node.type) ? node.type.includes("null") : node.type === "null";
}

/**
 * `value` with two model slips undone. A string where the schema wants an array or object, and that
 * parses as JSON to one, becomes it: models sometimes send a whole argument as its JSON text. A
 * `null` member its schema makes optional and not nullable is dropped: Pi's coercion drops those
 * itself, but not inside a union, whose arm it does not know; here a union's arm is the one whose
 * `const` members `value` matches, and a union with no single such arm is left as is.
 */
function withoutModelSlips(schema: unknown, value: unknown, root: SchemaNode): unknown {
  const node = resolvedSchema(schema, root);
  if (!isSchemaNode(node)) return value;
  if (typeof value === "string" && (node.type === "array" || node.type === "object")) {
    const parsed = jsonTextValue(value);
    if (node.type === "array" ? Array.isArray(parsed) : isSchemaNode(parsed))
      return withoutModelSlips(node, parsed, root);
  }
  const arms = node.anyOf ?? node.oneOf;
  if (Array.isArray(arms)) {
    const matching = arms
      .map((arm) => resolvedSchema(arm, root))
      .filter((arm): arm is SchemaNode => {
        if (!isSchemaNode(arm) || !isSchemaNode(arm.properties) || !isSchemaNode(value))
          return false;
        const constants = Object.entries(arm.properties).filter(
          (entry): entry is [string, SchemaNode] => isSchemaNode(entry[1]) && "const" in entry[1],
        );
        return (
          constants.length > 0 &&
          constants.every(([key, property]) => isDeepStrictEqual(value[key], property.const))
        );
      });
    return matching.length === 1 ? withoutModelSlips(matching[0], value, root) : value;
  }
  if (Array.isArray(value)) {
    return node.items === undefined
      ? value
      : value.map((item) => withoutModelSlips(node.items, item, root));
  }
  if (!isSchemaNode(value)) return value;
  const properties = isSchemaNode(node.properties) ? node.properties : {};
  const required = Array.isArray(node.required) ? (node.required as readonly unknown[]) : [];
  const out: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value)) {
    const property = Object.hasOwn(properties, key) ? properties[key] : undefined;
    if (member === null && property !== undefined && !required.includes(key)) {
      if (!admitsNull(property, root)) continue;
    }
    const memberSchema =
      property ?? (isSchemaNode(node.additionalProperties) ? node.additionalProperties : undefined);
    out[key] = memberSchema === undefined ? member : withoutModelSlips(memberSchema, member, root);
  }
  return out;
}

/** The dotted argument paths where coercion changed a value rather than only its JSON type. */
function lossyCoercionPaths(raw: unknown, coerced: unknown, path: string): readonly string[] {
  if (raw === null) return coerced === null ? [] : [path];
  if (typeof coerced === "number") return Number(raw) === coerced ? [] : [path];
  const member = (key: string | number): string => (path === "" ? `${key}` : `${path}.${key}`);
  if (Array.isArray(coerced)) {
    if (!Array.isArray(raw)) return lossyCoercionPaths(raw, coerced[0], path);
    return raw.flatMap((item, index) => lossyCoercionPaths(item, coerced[index], member(index)));
  }
  if (typeof coerced !== "object" || coerced === null || typeof raw !== "object") return [];
  const members = raw as Readonly<Record<string, unknown>>;
  const kept = coerced as Readonly<Record<string, unknown>>;
  return Object.keys(members)
    .filter((key) => Object.hasOwn(kept, key))
    .flatMap((key) => lossyCoercionPaths(members[key], kept[key], member(key)));
}

/**
 * Refuse a tool schema no function-calling provider can emit arguments for.
 *
 * A provider derives the arguments a model may emit from the ROOT schema's `properties`.
 * A root combinator leaves it none, and the model can then only ever send `{}` — which is
 * what Grok-4.5 sent for every affected call while property-rooted tools carried full
 * nested payloads. The remote catalogue owns the advertised spelling, so this bridge
 * validates the root as received rather than widening it locally.
 *
 * The final MCP surface owns the one generic predicate. This is a live remote catalogue,
 * so the bridge does not compare it to this build's selected request grammar.
 */
export function assertPiEmittableToolSchema(inputSchema: object, at: string): object {
  const [violation] = unemittableRequestRootViolationsV1([{ name: at, inputSchema }]);
  if (violation === undefined) return inputSchema;
  const why =
    violation.reason === "root-combinator"
      ? `advertises a root ${violation.keyword}, which leaves a function-calling provider no emittable argument`
      : violation.reason === "grammar-not-advertised"
        ? `never advertises ${violation.missing?.join(", ")}, which its own request grammar admits`
        : "parameter schema must be an object";
  throw refusal("tool-catalog-drift", `${at} ${why}`);
}

export function piMcpStdioParameters(config: PiMcpBridgeConfig): StdioServerParameters {
  const server = config.server;
  if (server === undefined) throw refusal("configuration-invalid", "bridge config has no server");
  return {
    command: server.command,
    args: [...server.args],
    env: { ...server.env },
    stderr: "inherit",
  };
}

export type PiPresentationProfile = "direct" | "codemode" | "codemode-discovery";

/** Temporary launch selector for the plan's matched comparison; direct is the pending default. */
export function piPresentationProfile(value: unknown): PiPresentationProfile {
  if (value === undefined || value === "direct") return "direct";
  if (value === "codemode" || value === "codemode-discovery") return value;
  throw refusal("configuration-invalid", "Pi presentation profile is invalid");
}

/** What a codemode profile adds to the prompt: only that profile has these helpers. */
const READ_COMPOSITION_RULES = [
  "When the Codemode tool is available, use it only to compose read-only observations through tools.<name>. Every mutation and control operation remains a direct tool call. Tool calls inside Codemode return structured domain objects, not JSON strings or MCP transport envelopes. Use text(summary) to emit the observations needed for the next decision.",
  "For independent reads use Promise.allSettled. Inspect every status: preserve rejected reasons, then inspect each fulfilled value's domain outcome and diagnostics. A fulfilled call can contain a refusal; a completed script does not prove its reads succeeded. Run dependent reads only after their prerequisite succeeds.",
  "Compare the accepted and draft identities returned by reads before combining observations. Concurrent reads are not an atomic snapshot: report or re-read mismatches. Scratch values retain their original observation identity; resume does not make them current.",
].join("\n");

// Explicit classification of verified owner tools, never MCP hints or name prefixes. A codemode
// script reaches only these: Pi lets scripts call every `deferred` tool, so the bridge filters the
// script's callable tools to this set rather than relying on exposure.
const PI_SCRIPT_READ_TOOLS = new Set([
  "source_list",
  "source_read",
  "source_search",
  "resolve_target",
  "application_read",
  "get_guidance",
  "explain_diagnostic",
  "read_history",
  "read_programs",
  "template_instance_list",
  "template_instance_read",
  "assembly_list",
  "assembly_read",
  "template_search",
  "template_read",
]);
/**
 * The tools a call the MCP client threw on may be resent as is (`callThrewDetail`): every served
 * read, the script reads and the data reads among them. Any other call may have applied.
 */
const PI_RESENDABLE_READ_TOOLS: ReadonlySet<string> = new Set([
  ...PI_SCRIPT_READ_TOOLS,
  ...Object.keys(DATA_READ_TOOLS_V1),
  "data_schema",
  "read_server_failures",
  "read_page_context",
  "view_revision",
]);
const PI_TOOL_NAMESPACE = Object.freeze({
  name: "karst",
  description: "Inspect and author the attached Karst project through its verified tools.",
});

/**
 * `context` with only the script read tools callable. A codemode script lists and calls exactly
 * `context.tools`, which Pi fills with every `deferred` tool, loaded or not, writes included.
 */
function piScriptContext(context: unknown): unknown {
  if (context === null || typeof context !== "object") return context;
  const owner = context as { readonly tools: readonly { readonly name: string }[] };
  return Object.defineProperties(
    {},
    {
      ...Object.getOwnPropertyDescriptors(context),
      tools: {
        enumerable: true,
        get: () => owner.tools.filter(({ name }) => PI_SCRIPT_READ_TOOLS.has(name)),
      },
    },
  );
}

/**
 * `load_tools`, run in the bridge: it declares the granted members of the named groups by adding
 * them to Pi's active tools. A group outside `groups` refuses KST_TOOL_GROUP_NOT_GRANTED before Pi validates the
 * arguments, so a name outside the enum gets the coded refusal, not Pi's uncoded text.
 */
function piLoadToolsTool(
  pi: PiExtensionApi,
  spec: Readonly<{ name: string; description: string; inputSchema: object }>,
  groups: readonly Readonly<{ id: string; tools: readonly string[] }>[],
  active: () => boolean,
): PiRegisteredTool {
  const granted = groups.map(({ id }) => id);
  const parameters = modelToolParametersV1(spec.inputSchema);
  return Object.freeze({
    name: spec.name,
    label: spec.name,
    description: spec.description,
    parameters,
    exposure: "model-only" as const,
    namespace: PI_TOOL_NAMESPACE,
    prepareArguments(args: unknown) {
      const asked = (args as { readonly groups?: unknown } | null)?.groups;
      const refused = (typeof asked === "string" ? [asked] : Array.isArray(asked) ? asked : [])
        .filter((group): group is string => typeof group === "string")
        .filter((group) => !granted.includes(group));
      if (refused.length > 0)
        throw argumentRefusal(spec.name, {
          revision: 1,
          outcome: "refused",
          diagnostics: [
            serveRegisteredDiagnosticV1({
              code: "KST_TOOL_GROUP_NOT_GRANTED",
              fault: "user",
              message: `load_tools cannot load ${refused.join(", ")}: this conversation is granted ${granted.join(", ")}`,
              repair: { id: "load-granted-tool-group", params: { groups: refused, granted } },
            }),
          ],
        });
      return piToolArguments(spec.name, spec.inputSchema, args);
    },
    async execute(_toolCallId: string, params: Record<string, unknown>) {
      if (!active())
        throw refusal("tool-call-failed", `${spec.name} was called outside an active MCP session`);
      const asked = new Set(params.groups as readonly string[]);
      const members = groups.filter(({ id }) => asked.has(id)).flatMap(({ tools }) => tools);
      const current = pi.getActiveTools();
      const asking = members.filter((name) => !current.includes(name));
      if (asking.length > 0) pi.setActiveTools([...current, ...asking]);
      // Report what Pi activated: it ignores a name it has not registered.
      const after = pi.getActiveTools();
      const inactive = asking.filter((name) => !after.includes(name));
      if (inactive.length > 0)
        throw refusal("tool-call-failed", `${spec.name} could not activate ${inactive.join(", ")}`);
      const loaded = asking;
      const value = Object.freeze({
        revision: 1,
        outcome: loaded.length === 0 ? "unchanged" : "loaded",
        loaded,
        alreadyLoaded: members.filter((name) => current.includes(name)),
      });
      return Object.freeze({
        content: Object.freeze([Object.freeze({ type: "text", text: JSON.stringify(value) })]),
        details: value,
      });
    },
  });
}

/**
 * `update_plan`, run in the bridge: it has no effect but its result, whose `details` is the plan
 * Helm shows (`ownPlanDetailsV1`). As for an MCP tool, the model reads the smaller schema and Pi's
 * validator checks the full one first, so a list outside its bounds refuses KST_SOURCE_REQUEST_INVALID naming the
 * field; more than one step `in_progress`, which a schema cannot state, is refused at execution.
 */
function piUpdatePlanTool(active: () => boolean): PiRegisteredTool {
  const spec = updatePlanSpecV1();
  return Object.freeze({
    name: spec.name,
    label: spec.name,
    description: spec.description,
    parameters: modelToolParametersV1(spec.inputSchema),
    prepareArguments: (args: unknown) => piToolArguments(spec.name, spec.inputSchema, args),
    exposure: "model-only" as const,
    namespace: PI_TOOL_NAMESPACE,
    async execute(_toolCallId: string, params: Record<string, unknown>) {
      if (!active())
        throw refusal("tool-call-failed", `${spec.name} was called outside an active MCP session`);
      const details = planDetailsOfV1(params);
      if ("refused" in details) throw new Error(details.refused);
      return Object.freeze({
        content: Object.freeze([Object.freeze({ type: "text", text: planResultTextV1(details) })]),
        details,
      });
    },
  });
}

export interface PiMcpExtensionPorts {
  readonly presentationProfile?: () => PiPresentationProfile;
  readonly configPath?: () => string | undefined;
  /** The session's working directory; absent is `process.cwd()` (a Pi process of its own). */
  readonly cwd?: () => string;
  readonly providerSessionControl?: (
    request: ProjectControlProviderSessionRequest,
  ) => Promise<{ readonly reservationToken?: string }>;
  readonly loadConfig?: (identity: PiMcpBridgeIdentity) => Promise<unknown>;
  readonly connect?: (
    config: PiMcpBridgeConfig,
    identity: PiMcpBridgeIdentity,
  ) => Promise<PiMcpBridgeClient>;
  readonly ownerEpoch?: string;
  /** The IANA zone each turn's time is written in (`piTurnTimeLine`); absent is the host's. */
  readonly timeZone?: string;
  /**
   * Private `_meta` a call carries beside Karst's own, by Pi's tool call id, read as the call is
   * sent: a replay's recorded row ids for a `data_create` (`replay-tools.ts`, project service).
   */
  readonly callMeta?: (toolCallId: string) => Readonly<Record<string, unknown>> | undefined;
}

function resultDetails(
  toolName: string,
  result: PiMcpBridgeCallResult,
): Readonly<{ readonly mcpTool: string; readonly result: PiMcpBridgeCallResult }> {
  const preserved = Object.freeze({
    ...result,
    content: Object.freeze([...result.content]),
  });
  return Object.freeze({
    mcpTool: toolName,
    result: preserved,
    ...(toolName === "await_program" && !result.isError
      ? {
          decodedResult: decodeAwaitProgramResult({
            _meta: result._meta,
            structuredContent: result.structuredContent,
          }),
        }
      : {}),
  });
}

/** An error result's coded JSON body (`{reason, fault, repair, message, diagnosticGuide?}`), if any. */
function codedErrorOf(result: PiMcpBridgeCallResult): unknown {
  const [block] = result.content;
  if (result.content.length !== 1 || block?.type !== "text" || typeof block.text !== "string")
    return undefined;
  try {
    return JSON.parse(block.text) as unknown;
  } catch {
    return undefined;
  }
}

function errorText(result: PiMcpBridgeCallResult): string {
  return result.content
    .map((block) => {
      if (block.type === "text" && typeof block.text === "string") return block.text;
      try {
        return canonical(block);
      } catch {
        return "[non-JSON MCP error detail]";
      }
    })
    .join("\n");
}

/**
 * A call the MCP client threw on (a lost transport, a JSON-RPC error, or a result that does not
 * match the tool's output schema) as a coded system fault, so the model reads why and what next.
 * Only a read is resent as is: a write with a recovery record is recovered, and any other call
 * (a `data_create`, a program create, an `await_program` form) may have applied, so a blind resend
 * could apply it twice.
 */
function callThrewDetail(tool: string, error: unknown, recoverable: boolean): string {
  const cause = error instanceof Error ? error.message : String(error);
  const next = recoverable
    ? "Call recover_write to learn whether it saved before you write again."
    : tool === "recover_write"
      ? "Call recover_write again; other writes wait for it."
      : PI_RESENDABLE_READ_TOOLS.has(tool)
        ? "Send it again once; if it fails again, continue without it."
        : "It may have applied: read what it changes (rows, programs, history, dependencies) before you send it again.";
  return `${tool} call failed: ${JSON.stringify({
    reason: "KST_INTERNAL_FAULT",
    fault: "system",
    repair: { id: "report-system-fault", params: { reason: "tool-call-threw" } },
    message: `${tool} failed inside Karst, not because of your request (${cause}). ${next}`,
  })}`;
}

/**
 * A call its run stopped (a person's Stop, Helm's own stop): what happened and the next step by
 * tool, as `callThrewDetail` gives it for a call that threw.
 */
function stoppedCallDetail(tool: string, recoverable: boolean): string {
  if (recoverable)
    return `${tool} was stopped before it finished, so its write may or may not have saved. Next: call recover_write with no arguments. If it answers \`recovered\`, the write saved and its result is in that answer. If it answers \`unknown-invocation\`, nothing saved: send the write again.`;
  if (tool === "recover_write")
    return "recover_write was stopped before it finished. Next: call recover_write again with no arguments; writes wait until it answers.";
  if (PI_RESENDABLE_READ_TOOLS.has(tool))
    return `${tool} was stopped before it finished; it changed nothing. Send it again if you still need its answer.`;
  return `${tool} was stopped before it finished and may have applied. Next: read what it changes (rows, programs, history or dependencies), then send it again only for the part that is missing.`;
}

function coded(
  error: unknown,
  reason: PiMcpBridgeFailureReason,
  detail: string,
): PiMcpBridgeRefusal {
  return error instanceof PiMcpBridgeRefusal && error.reason === reason
    ? error
    : refusal(reason, detail, { cause: error });
}

type PiRunMutationStop = "stop-for-review" | "invalid-diagnostic-explanation";

/** One cached factory shares its MCP socket across fresh Pi runners for conversation replacement. */
export function createPiMcpExtension(
  identityValue: PiMcpBridgeIdentity,
  ports: PiMcpExtensionPorts = {},
): (pi: PiExtensionApi) => void {
  const identity = ownIdentity(identityValue);
  let parkedClient: Readonly<{ client: PiMcpBridgeClient; configIdentity: string }> | undefined;
  let initialReservationToken: string | undefined;
  let initialReservationTokenLoaded = false;
  let pendingTransitionToken: string | undefined;
  return (pi) => {
    registerTreeNavigationCommand(pi);
    registerClassifierRecordCommand(pi);
    registerPageRecordCommand(pi);
    registerContinuationCommand(pi);
    const ownerEpoch = ownAgentToolOwnerEpoch(ports.ownerEpoch ?? mintAgentToolOwnerEpoch());
    let state: "idle" | "starting" | "active" | "closed" = "idle";
    let client: PiMcpBridgeClient | undefined;
    let closeFlight: Promise<void> | undefined;
    let startFlight: Promise<void> | undefined;
    let sourceMutex: Promise<void> = Promise.resolve();
    let recoveryRecordRootPath: string | undefined;
    let recoveryRecordPath: string | undefined;
    let targetRecovery: SourceTargetRecoveryV1 | undefined;
    let providerClaim: PiMcpProviderClaimConfig | undefined;
    let providerClaimFailure: string | undefined;
    let runMutationStop: PiRunMutationStop | undefined;
    /**
     * Codes this run's results named only in render evidence (`diagnosticGuideCodesV1` maps them to
     * `false`), and those a result named otherwise: explaining a page-only code does not fence.
     * Both reset with `runMutationStop`.
     */
    const pageOnlyCodes = new Set<string>();
    const ownCodes = new Set<string>();
    const noteCodes = (value: unknown, reason?: unknown): void => {
      for (const [code, stops] of diagnosticGuideCodesV1(
        value,
        registeredDiagnosticGuide,
        reason,
      )) {
        if (stops) {
          ownCodes.add(code);
          pageOnlyCodes.delete(code);
        } else if (!ownCodes.has(code)) pageOnlyCodes.add(code);
      }
    };
    let explainDiagnosticUnservedCodes: readonly string[] | undefined;
    /** The current conversation key, rebound on every `session_start`. */
    let attachmentKey: string | undefined;
    let configIdentity: string | undefined;
    /** The roster's tools whose streamed arguments drive executing previews. */
    const sourcePreviewTools = new Set<string>();
    /** The roster is a source-target surface: recover_write beside a source grammar or bash. */
    let sourceTargetSurface = false;
    const jsonSourceTools = new Set<string>();
    /** Tools whose input is a raw grammar (Lark), not JSON: the repetition guard reads it raw. */
    const rawInputTools = new Set<string>();
    /**
     * One streaming call's argument guards: every call reads repetition, a JSON source tool's
     * call whitespace too.
     */
    type JsonStream = {
      readonly callId: string;
      readonly toolName: string;
      readonly whitespace: PiJsonWhitespaceStall | undefined;
      readonly repetition: PiArgumentRepetition;
      rawCursor?: number;
    };
    const jsonStreams = new Map<number, JsonStream>();
    /**
     * The running codemode calls. Pi ids a script's tool call `<codemode call id>/<n>`; the model
     * reads only the script's summary, so such a call says so in `_meta` and gets no guide.
     */
    const scriptCalls = new Set<string>();
    const isScriptCall = (toolCallId: string): boolean =>
      [...scriptCalls].some((id) => toolCallId.startsWith(`${id}/`));
    // Pi emits each sequential tool result before preparing the next call in the reply.
    let batchWriters: readonly string[] = [];
    let batchStopped = false;
    let dryRunCall: string | undefined;
    let completedWrite: string | undefined;
    const stoppedGenerations = new Map<string, PiGenerationStop>();
    let generationDiagnostic:
      | {
          readonly diagnostic: PiGenerationStop;
          readonly key: string | undefined;
          readonly connected: PiMcpBridgeClient | undefined;
        }
      | undefined;
    const previewCalls = new Map<number, string>();
    const activePreviewCalls = new Set<string>();
    let previewFlight: Promise<void> = Promise.resolve();
    const sendPreview = (
      callId: string,
      event: Readonly<Record<string, unknown>>,
    ): Promise<void> => {
      const connected = client;
      if (connected?.notifySourcePreview === undefined || attachmentKey === undefined)
        return Promise.resolve();
      // The tool call id names the call's row, where Helm shows the preview's question. The host
      // refuses an empty id or one over 256 characters; such a call previews and asks nothing.
      const meta = Object.freeze({
        ...privateMetadata(derivePiToolInvocationId(ownerEpoch, callId)),
        ...(callId.length > 0 && callId.length <= 256 ? { "io.karst/tool-call-id": callId } : {}),
      });
      previewFlight = previewFlight
        .then(() => connected.notifySourcePreview!({ event, _meta: meta }))
        .catch(() => undefined);
      return previewFlight;
    };
    const inspectJsonDelta = (
      stream: JsonStream,
      delta: string,
      context?: PiExtensionContext,
    ): boolean => {
      if (context?.abort === undefined || context.signal?.aborted === true) return false;
      // Both guards read every delta: each keeps its own state.
      const blank = stream.whitespace?.push(delta) === true;
      const token = stream.repetition.push(delta);
      const diagnostic = blank
        ? piJsonWhitespaceStallDiagnostic(stream.toolName)
        : token !== undefined
          ? piArgumentRepetitionDiagnostic(stream.toolName, token)
          : undefined;
      if (diagnostic === undefined) return false;
      stoppedGenerations.set(stream.callId, diagnostic);
      generationDiagnostic = { diagnostic, key: attachmentKey, connected: client };
      // Abort before an async preview or a repaired completion can submit this call.
      context.abort();
      if (activePreviewCalls.delete(stream.callId))
        void sendPreview(stream.callId, { phase: "cancel" });
      try {
        context.ui?.notify(diagnostic.message, "warning");
      } catch {
        /* The call fence is authoritative. */
      }
      return true;
    };
    pi.on("message_start", (event) => {
      if (event.message.role === "assistant") jsonStreams.clear();
    });
    pi.on("message_update", (event, context) => {
      const update = event.assistantMessageEvent;
      const index = update.contentIndex;
      if (index === undefined || state !== "active") return;
      if (update.type === "toolcall_start") {
        const block = update.partial?.content[index];
        if (block?.type !== "toolCall" || block.id === undefined) return;
        const toolName = block.name ?? "";
        const stream: JsonStream = {
          callId: block.id,
          toolName,
          whitespace: jsonSourceTools.has(toolName) ? new PiJsonWhitespaceStall() : undefined,
          repetition: new PiArgumentRepetition({ json: !rawInputTools.has(toolName) }),
        };
        jsonStreams.set(index, stream);
        // Pi's partial content is mutable: it can already include queued deltas
        // when this event arrives. Scan each raw character once, including any
        // initial arguments supplied before the first delta.
        if (typeof block.partialJson === "string") {
          stream.rawCursor = block.partialJson.length;
          if (inspectJsonDelta(stream, block.partialJson, context)) return;
        }
        if (!sourcePreviewTools.has(block.name ?? "")) return;
        previewCalls.set(index, block.id);
        activePreviewCalls.add(block.id);
        return sendPreview(block.id, { phase: "start", toolName: block.name });
      }
      const stream = jsonStreams.get(index);
      if (stream !== undefined && stoppedGenerations.has(stream.callId)) return;
      if (
        stream !== undefined &&
        update.type === "toolcall_delta" &&
        typeof update.delta === "string"
      ) {
        let delta = update.delta;
        if (stream.rawCursor !== undefined) {
          const raw = update.partial?.content[index]?.partialJson;
          // The provider deletes partialJson on completion. Previously observed
          // raw bytes may cover these queued deltas, so never scan them twice.
          delta = typeof raw === "string" ? raw.slice(stream.rawCursor) : "";
          if (typeof raw === "string") stream.rawCursor = raw.length;
        }
        if (inspectJsonDelta(stream, delta, context)) {
          previewCalls.delete(index);
          return;
        }
      }
      if (update.type === "toolcall_end") jsonStreams.delete(index);
      const call = previewCalls.get(index);
      if (call === undefined) return;
      if (update.type === "toolcall_delta" && typeof update.delta === "string")
        return sendPreview(call, { phase: "delta", delta: update.delta });
      if (update.type === "toolcall_end") {
        previewCalls.delete(index);
        return sendPreview(call, { phase: "arguments-end" });
      }
    });
    const registeredTools = new Map<string, PiRegisteredTool>();
    const registerTool = (tool: PiRegisteredTool): void => {
      registeredTools.set(tool.name, tool);
      pi.registerTool(tool);
    };
    const withdrawTools = (): void => {
      if (registeredTools.size === 0) return;
      for (const tool of registeredTools.values()) {
        pi.registerTool({ ...tool, exposure: "hidden" });
      }
      pi.setActiveTools([]);
    };

    /**
     * Private request metadata: the invocation id, plus who is attaching.
     *
     * The attachment declaration is sent only to a source-target surface; any
     * other host drops it, so sending it there would publish the conversation
     * identity for nothing.
     */
    const privateMetadata = (
      invocationId: ReturnType<typeof derivePiToolInvocationId>,
    ): Readonly<Record<string, unknown>> =>
      Object.freeze({
        ...toolInvocationMetadataV1(invocationId),
        ...(sourceTargetSurface ? toolAttachmentMetadataV1("pi", attachmentKey) : {}),
      });

    // The code, wording and repair are the registry-backed ones the host uses,
    // not a second spelling: the bridge only adds who could not supply the key.
    const keylessDraftRefusal = (): PiMcpBridgeRefusal => {
      const diagnostic = missingAttachmentKeyDiagnosticPayloadV3("pi");
      return refusal(
        "configuration-invalid",
        `${diagnostic.code}: ${diagnostic.message} Pi supplied no session id, so the bridge has ` +
          "no trusted conversation key to bind a draft to",
        { details: diagnostic },
      );
    };

    /** Serializes conversation-key transitions and the recovery identity each one loads. */
    const withSourceMutex = async <T>(operation: () => Promise<T>): Promise<T> => {
      const previous = sourceMutex;
      let release!: () => void;
      sourceMutex = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    };

    const closeOnce = async (): Promise<void> => {
      state = "closed";
      withdrawTools();
      if (closeFlight !== undefined) return closeFlight;
      const connected = client;
      if (connected === undefined) return;
      client = undefined;
      closeFlight = connected.close();
      return closeFlight;
    };

    // Each granted grouped tool's group, set when load_tools is registered.
    let groupOfGranted: ReadonlyMap<string, string> = new Map();
    const turnTime = piTurnTimeLine(ports.timeZone);

    // Provider web search (`agent.network: "full"`, `pi-web-search.ts`). The launch's network,
    // read with the config; the record of a response sent with the search tool, while it
    // streams; the run's records by reply timestamp, appended at the settle; and the assistant
    // messages the request about to be built carries, which `before_provider_request` aligns
    // with the payload's.
    let agentNetwork: PiAgentNetwork | undefined;
    let webSearchResponse: PiWebSearchResponse | undefined;
    const webSearchRecords = new Map<number, PiWebSearchRecord>();
    let sentReplies: readonly PiSentReply[] = [];
    // The re-run's lowered output cap, after a `karst` refusal for an unaffordable one.
    const karstOutputCap = new PiKarstOutputCap();

    pi.on("context_with_system", (event) => {
      sentReplies = piSentReplies(event.messages);
      karstOutputCap.context(event.messages);
      return modelTranscript(event.messages, groupOfGranted, turnTime);
    });

    // Pi's cache warming re-sends an idle chat's request to keep the provider cache warm. Those
    // requests cost money with no shown benefit, so every warm-up stops (HUMAN 2026-11-21).
    pi.on("cache_warming_decision", () => ({ action: "stop" as const }));

    // Pi awaits this handler (`emitBeforeProviderRequest`).
    pi.on("before_provider_request", async (event, context) => {
      const model = context?.model;
      let payload =
        model?.api === "anthropic-messages"
          ? anthropicToolInputStreaming(
              event.payload,
              process.env.KARST_PI_BUFFER_ANTHROPIC_TOOL_INPUT === "1",
            )
          : event.payload;
      const signedIn =
        model?.provider === "anthropic" &&
        agentNetwork === "full" &&
        (await piAnthropicSignedIn(context?.modelRegistry, model));
      const tool = piWebSearchTool(agentNetwork, model, signedIn);
      // A new request (a retry included) starts a new response; only one sent with the tool can
      // have searched.
      webSearchResponse =
        tool === undefined ? undefined : new PiWebSearchResponse(model?.provider === "anthropic");
      // Stored blocks go back only beside the declared search tool: a server tool's blocks in a
      // request without that tool may be refused. The sources note is plain text and always
      // goes back.
      const route =
        model?.provider === "anthropic"
          ? tool === undefined
            ? undefined
            : ("anthropic" as const)
          : model?.provider === "karst" || model?.provider === "openrouter"
            ? ("sources-note" as const)
            : undefined;
      if (route !== undefined) {
        // This run's records are not on the branch yet; earlier ones are read from the current
        // branch at request time, so a resume, Fork or Rewind needs no reload.
        let onBranch: Map<number, PiWebSearchRecord> | undefined;
        const lookup = (reply: number): PiWebSearchRecord | undefined => {
          const held = webSearchRecords.get(reply);
          if (held !== undefined) return held;
          if (onBranch === undefined) {
            let entries: readonly unknown[] = [];
            try {
              entries = context?.sessionManager?.getBranch?.() ?? [];
            } catch {
              entries = [];
            }
            onBranch = piWebSearchRecordsOnBranch(entries);
          }
          return onBranch.get(reply);
        };
        payload = withWebSearchReplay(payload, route, model?.id, sentReplies, lookup) ?? payload;
      }
      if (tool !== undefined) payload = withWebSearchTool(payload, tool);
      payload = karstOutputCap.apply(payload, model);
      return payload === event.payload ? undefined : payload;
    });

    pi.on("provider_stream_event", (event) => {
      webSearchResponse?.push(event.api, event.data);
    });

    pi.on("tool_call", (event) => {
      const stopped = stoppedGenerations.get(event.toolCallId);
      if (stopped !== undefined)
        return Object.freeze({ block: true, reason: stopped.message, terminate: true });
      if (batchStopped) return { block: true, reason: BATCH_WRITE_STOPPED };
      if (isSourceDryRunV1(event.toolName, event.input)) dryRunCall = event.toolCallId;
      return undefined;
    });

    pi.on("before_agent_start", (event) => {
      // A stop lasts until the person's next message: an automatic continuation keeps it.
      if (event.messageType === "user") {
        runMutationStop = undefined;
        pageOnlyCodes.clear();
        ownCodes.clear();
      }
      const profile = piPresentationProfile(
        ports.presentationProfile?.() ?? process.env.KARST_PI_PRESENTATION_PROFILE,
      );
      return profile === "direct"
        ? undefined
        : Object.freeze({ systemPrompt: `${event.systemPrompt}\n${READ_COMPOSITION_RULES}` });
    });

    pi.on("agent_end", async () => {
      await Promise.all([...activePreviewCalls].map((id) => sendPreview(id, { phase: "cancel" })));
      activePreviewCalls.clear();
      previewCalls.clear();
      jsonStreams.clear();
    });

    // The run Pi is in: when it started, and when each reply that did not stop for tool calls
    // ended, keyed by the reply's `timestamp`. Such a reply can end its turn inside the run (Pi
    // then takes a queued follow-up or steer as a new turn), so the settle record carries every
    // one. Nothing is appended before the settle: a custom message after a reply would stop Pi's
    // `continue()` from draining a follow-up queued after its last poll, and would be a
    // compaction cut point.
    let runStartedAt: number | undefined;
    let replyEnds: { readonly reply: number; readonly endedAt: number }[] = [];
    pi.on("agent_start", () => {
      // A retry or a queued follow-up starts another agent loop within the same run.
      runStartedAt ??= Date.now();
    });
    pi.on("message_end", async (event) => {
      const message = event.message;
      karstOutputCap.observe(message);
      if (
        sourceTargetSurface &&
        message.role === "toolResult" &&
        message.toolCallId !== undefined
      ) {
        const id = message.toolCallId;
        // An invalid call can finish during Pi argument preparation, before tool_call or execute.
        if (activePreviewCalls.delete(id)) await sendPreview(id, { phase: "settled" });
        if (batchStopped) {
          return {
            message: {
              ...message,
              isError: true,
              content: [{ type: "text", text: BATCH_WRITE_STOPPED }],
              details: {},
            },
          };
        }
        if (
          message.toolName !== undefined &&
          batchWriters.includes(message.toolName) &&
          id !== dryRunCall
        ) {
          batchStopped = id !== completedWrite || message.isError === true;
        }
      }
      if (message.role === "assistant") {
        // load_tools can change the active roster while this reply runs. Pi dispatches
        // against the roster it started with, including for tool-not-found results.
        if (sourceTargetSurface)
          batchWriters = pi
            .getActiveTools()
            .filter((name) => registeredTools.has(name) && isSourceTargetMutationV1(name, {}));
        batchStopped = false;
        dryRunCall = undefined;
        completedWrite = undefined;
        const record = webSearchResponse?.record();
        webSearchResponse = undefined;
        // Pi resends no errored or aborted reply, so neither keeps a record.
        if (
          record !== undefined &&
          typeof message.timestamp === "number" &&
          message.stopReason !== "error" &&
          message.stopReason !== "aborted"
        )
          webSearchRecords.set(message.timestamp, record);
      }
      if (
        message.role !== "assistant" ||
        message.stopReason === "toolUse" ||
        typeof message.timestamp !== "number"
      )
        return;
      replyEnds.push({ reply: message.timestamp, endedAt: Date.now() });
      // The latest replies end the latest turns; an older one dropped leaves its turn without one.
      if (replyEnds.length > PI_TURN_END_REPLIES_MAX) replyEnds.shift();
    });

    pi.on("agent_settled", async (_event, context) => {
      // First, and before Pi reports the settle: Pi holds a prompt that arrives while it emits
      // `agent_settled` until every handler returned, so the record precedes the next turn.
      // Print mode (`karst agent` with stdin not a TTY) writes the transcript's last message only
      // when it is the reply, so a record there would leave the answer unprinted; the run's turn
      // then has no duration.
      const endedAt = Date.now();
      // The run's search records, before the settle record and for the same reason. They are
      // session entries, not messages, so print mode's last message stays the reply.
      for (const [reply, record] of webSearchRecords) {
        try {
          pi.appendEntry?.(PI_WEB_SEARCH_CUSTOM_TYPE, { v: 1, reply, ...record });
        } catch {
          // A lost record replays its answer as text only.
        }
      }
      webSearchRecords.clear();
      if (context?.mode !== "print") {
        pi.sendMessage?.(
          {
            customType: PI_TURN_END_CUSTOM_TYPE,
            content: [],
            display: false,
            details: { v: 2, runStartedAt: runStartedAt ?? endedAt, ends: replyEnds },
          },
          { triggerTurn: false },
        );
      }
      runStartedAt = undefined;
      replyEnds = [];
      jsonStreams.clear();
      await Promise.all([...activePreviewCalls].map((id) => sendPreview(id, { phase: "cancel" })));
      activePreviewCalls.clear();
      previewCalls.clear();
      const pending = generationDiagnostic;
      generationDiagnostic = undefined;
      if (
        pending === undefined ||
        state !== "active" ||
        pending.connected !== client ||
        pending.key !== attachmentKey ||
        piAttachmentKeyFromContext(context) !== attachmentKey
      )
        return;
      // Pi cannot distinguish a second human cancellation from our abort, so this triggers no turn.
      // Helm, which sees the person's commands, continues once from this record (`plan-continuation.ts`).
      pi.sendMessage?.(
        {
          customType: "karst-source-generation-diagnostic",
          content: pending.diagnostic.message,
          display: true,
          details: pending.diagnostic,
        },
        { triggerTurn: false },
      );
    });

    const sendProviderClaimRequest = async (
      request: ProjectControlProviderSessionRequest,
    ): Promise<{ readonly reservationToken?: string }> => {
      if (ports.providerSessionControl !== undefined) return ports.providerSessionControl(request);
      const socketPath = providerClaim?.controlSocketPath;
      if (socketPath === undefined)
        throw refusal("configuration-invalid", "Pi provider claim is not configured");
      const cwd = ports.cwd?.() ?? process.cwd();
      const project = Object.freeze({
        root: cwd,
        configurationPath: resolve(cwd, "karst.config.json"),
        karstDirectory: resolve(cwd, ".karst"),
        socketsDirectory: dirname(socketPath),
        controlSocketPath: socketPath,
      }) satisfies LocatedProjectRoot;
      return providerSessionControl(project, nodeDuplexChannel, request);
    };

    const claimCurrentPiSession = async (sessionId: string): Promise<void> => {
      if (providerClaim === undefined) return;
      const token = pendingTransitionToken ?? initialReservationToken;
      const common = {
        attachmentId: providerClaim.attachmentId,
        credential: providerClaim.credential,
      };
      if (token !== undefined) {
        await sendProviderClaimRequest({
          action: "finish-transition",
          ...common,
          token,
          sessionId,
          childPid: process.pid,
        });
        if (pendingTransitionToken === token) pendingTransitionToken = undefined;
        else if (initialReservationToken === token) initialReservationToken = undefined;
      } else {
        await sendProviderClaimRequest({
          action: "claim",
          ...common,
          provider: "pi",
          sessionId,
        });
        await sendProviderClaimRequest({
          action: "bind-child",
          ...common,
          provider: "pi",
          sessionId,
          childPid: process.pid,
        });
      }
    };

    const reservePiTransition = async (): Promise<void> => {
      if (providerClaim === undefined) return;
      const result = await sendProviderClaimRequest({
        action: "reserve-transition",
        attachmentId: providerClaim.attachmentId,
        credential: providerClaim.credential,
        provider: "pi",
      });
      if (typeof result.reservationToken !== "string") {
        throw refusal("configuration-invalid", "Pi transition reservation was not returned");
      }
      pendingTransitionToken = result.reservationToken;
    };

    const startSession = async (context?: PiExtensionContext): Promise<void> => {
      if (state !== "idle") {
        throw refusal("configuration-invalid", "Pi MCP session was started more than once");
      }
      state = "starting";
      let config: PiMcpBridgeConfig;
      try {
        // Validated once: `loadPiMcpBridgeConfig` returns the owned config.
        config =
          ports.loadConfig === undefined
            ? await loadPiMcpBridgeConfig(
                ports.configPath?.() ?? process.env.KARST_PI_MCP_CONFIG ?? "",
                identity.schema,
              )
            : ownPiMcpBridgeConfig(await ports.loadConfig(identity), identity.schema);
        providerClaim = config.providerClaim;
        agentNetwork = config.agentNetwork;
        if (!initialReservationTokenLoaded) {
          initialReservationToken = providerClaim?.reservationToken;
          initialReservationTokenLoaded = true;
        }
        if (providerClaim !== undefined) {
          if (attachmentKey === undefined) {
            throw refusal(
              "configuration-invalid",
              "Pi provider claim requires its trusted session id",
            );
          }
          await claimCurrentPiSession(attachmentKey);
        }
        configIdentity = JSON.stringify(config);
        if (config.sourceRecoveryRecordPath !== undefined) {
          if (attachmentKey === undefined) {
            throw refusal(
              "configuration-invalid",
              "Pi source recovery requires its trusted session id; no project-wide fallback is safe",
            );
          }
          recoveryRecordRootPath = config.sourceRecoveryRecordPath;
          recoveryRecordPath = piSourceRecoverySessionRecordPath(
            recoveryRecordRootPath,
            attachmentKey,
          );
        }
        if (state !== "starting") {
          throw refusal(
            "configuration-invalid",
            "Pi MCP startup was cancelled during configuration",
          );
        }
      } catch (error) {
        state = "closed";
        const parked = parkedClient;
        parkedClient = undefined;
        if (parked !== undefined) await parked.client.close();
        throw coded(error, "configuration-invalid", "Pi MCP configuration was refused");
      }

      try {
        const parked = parkedClient;
        parkedClient = undefined;
        if (parked !== undefined && parked.configIdentity !== configIdentity) {
          await parked.client.close();
          throw refusal(
            "configuration-invalid",
            "Pi MCP configuration changed across session replacement",
          );
        }
        const connected =
          parked?.client ??
          (ports.connect === undefined
            ? await connectBridge(config, identity)
            : await ports.connect(config, identity));
        client = connected;
        if (state !== "starting") {
          throw refusal("configuration-invalid", "Pi MCP startup was cancelled during connection");
        }
      } catch (error) {
        state = "closed";
        try {
          await closeOnce();
        } catch (closeError) {
          throw refusal(
            "configuration-invalid",
            "connection refusal also failed to close the client",
            {
              cause: error,
              details: Object.freeze({ closeError }),
            },
          );
        }
        throw coded(error, "configuration-invalid", "Pi MCP client connection failed");
      }
      const connected = client;

      let verified: readonly { readonly spec: PiMcpBridgeToolSpec; readonly parameters: object }[];
      try {
        const listed = await connected.listTools();
        if (state !== "starting" || client !== connected) {
          throw refusal(
            "tool-catalog-drift",
            "Pi MCP startup was cancelled during catalog discovery",
          );
        }
        verified = assertPiMcpBridgeToolParity(config.expectedTools, listed.tools).map((spec) => ({
          spec,
          parameters: assertPiEmittableToolSchema(spec.inputSchema, spec.name),
        }));
        const explainSpec = verified.find(({ spec }) => spec.name === "explain_diagnostic")?.spec;
        explainDiagnosticUnservedCodes =
          explainSpec === undefined
            ? undefined
            : ownExplainDiagnosticUnservedCodesV1(
                explainSpec.privateBridgeMetadata?.[EXPLAIN_DIAGNOSTIC_UNSERVED_CODES_META_KEY],
              );
      } catch (error) {
        state = "closed";
        try {
          await closeOnce();
        } catch (closeError) {
          throw refusal("tool-catalog-drift", "catalog refusal also failed to close the client", {
            cause: error,
            details: Object.freeze({ closeError }),
          });
        }
        throw coded(error, "tool-catalog-drift", "live tool catalog could not be verified");
      }

      try {
        jsonSourceTools.clear();
        rawInputTools.clear();
        for (const { spec } of verified) {
          if (spec.privateBridgeMetadata?.[TOOL_INPUT_LARK_META_KEY] !== undefined)
            rawInputTools.add(spec.name);
          if (
            ["apply_patch", "source_edit"].includes(spec.name) &&
            spec.privateBridgeMetadata?.[TOOL_INPUT_LARK_META_KEY] === undefined
          )
            jsonSourceTools.add(spec.name);
        }
        sourcePreviewTools.clear();
        const recoverable = verified.some(({ spec }) => spec.name === "recover_write");
        if (recoverable) {
          for (const { spec } of verified)
            if (SOURCE_PREVIEW_TOOL_NAMES_V1.has(spec.name)) sourcePreviewTools.add(spec.name);
        }
        sourceTargetSurface =
          recoverable &&
          verified.some(({ spec }) => ["apply_patch", "source_edit", "bash"].includes(spec.name));
        if (sourceTargetSurface && attachmentKey === undefined) throw keylessDraftRefusal();
        targetRecovery =
          recoveryRecordPath === undefined
            ? undefined
            : await loadSourceTargetRecoveryV1(recoveryRecordPath);
        const profile = piPresentationProfile(
          ports.presentationProfile?.() ?? process.env.KARST_PI_PRESENTATION_PROFILE,
        );
        if (
          verified.some(
            ({ spec }) =>
              spec.name === LOAD_TOOLS_TOOL_NAME ||
              spec.name === UPDATE_PLAN_TOOL_NAME ||
              (profile !== "direct" && spec.name === "codemode"),
          )
        ) {
          throw refusal(
            "configuration-invalid",
            "the verified MCP roster conflicts with a Pi orchestration helper",
          );
        }
        // A grouped tool is declared only once `load_tools` loads its group.
        const grouped = new Set<string>();
        for (const { spec } of verified) {
          const group = spec.privateBridgeMetadata?.[TOOL_GROUP_META_KEY];
          if (group === undefined) continue;
          if (group !== toolGroupOfV1(spec.name))
            throw refusal(
              "configuration-invalid",
              `${spec.name} carries a tool group its own group list does not give it`,
            );
          grouped.add(spec.name);
        }
        for (const { spec, parameters } of verified) {
          const lark = spec.privateBridgeMetadata?.[TOOL_INPUT_LARK_META_KEY];
          const generation =
            lark === undefined
              ? {}
              : {
                  constrainedSampling: Object.freeze({
                    type: "grammar" as const,
                    variants: Object.freeze({
                      openai_lark: ownText(lark, `${spec.name} input grammar`),
                    }),
                  }),
                };
          const sourceRenderers = sourcePreviewTools.has(spec.name)
            ? {
                renderCall(
                  args: Record<string, unknown>,
                  _theme: unknown,
                  context: Readonly<{
                    readonly expanded: boolean;
                    readonly argsComplete?: boolean;
                    readonly executionStarted?: boolean;
                  }>,
                ): PiTextComponent {
                  // An unfinished stream is still generation, before any submitted MCP invocation.
                  if (context.argsComplete === false) {
                    return new PiStaticTextComponent(
                      context.executionStarted === true
                        ? spec.name
                        : `${spec.name}: generating arguments (not submitted)`,
                    );
                  }
                  // Keep the ordinary Pi call's complete JSON presentation; ownership
                  // and any refusal remain with the host when execute submits it.
                  return new PiStaticTextComponent(
                    `${spec.name}\n\n${JSON.stringify(args, null, 2)}`,
                  );
                },
              }
            : {};
          registerTool(
            Object.freeze({
              name: spec.name,
              label: spec.name,
              description: spec.description,
              parameters: modelToolParametersV1(parameters),
              prepareArguments: (args: unknown) => {
                if (batchStopped) throw new Error(BATCH_WRITE_STOPPED);
                return piToolArguments(spec.name, parameters, args);
              },
              ...(spec.outputSchema === undefined ? {} : { outputSchema: spec.outputSchema }),
              // `deferred`: callable from scripts, but declared to the model only once `load_tools` activates it.
              exposure: grouped.has(spec.name)
                ? ("deferred" as const)
                : PI_SCRIPT_READ_TOOLS.has(spec.name)
                  ? ("direct" as const)
                  : ("model-only" as const),
              namespace: PI_TOOL_NAMESPACE,
              // Pi orders the whole reply when any registered tool in it requests sequential execution.
              ...((sourceTargetSurface && isSourceTargetMutationV1(spec.name, {})) ||
              spec.name === "bash"
                ? { executionMode: "sequential" as const }
                : {}),
              ...generation,
              ...sourceRenderers,
              async execute(
                toolCallId: string,
                params: Record<string, unknown>,
                signal: AbortSignal | undefined,
              ) {
                const stopped = stoppedGenerations.get(toolCallId);
                if (stopped !== undefined) throw Object.assign(new Error(stopped.message), stopped);
                if (state !== "active" || client !== connected) {
                  throw refusal(
                    "tool-call-failed",
                    `${spec.name} was called outside an active MCP session`,
                  );
                }
                await previewFlight;
                let result: PiMcpBridgeCallResult;
                const targetMutation =
                  sourceTargetSurface && isSourceTargetMutationV1(spec.name, params);
                // await_program's template shape creates a form program: it stops with source
                // mutations but, holding its call open, keeps no recovery record.
                const templateForm = spec.name === "await_program" && params.template !== undefined;
                // A call refused before it is sent never reaches the host, so its streamed preview
                // settles here: what it painted reverts now, not when the run ends.
                const refusedUnsent = async (message: string) => {
                  if (activePreviewCalls.delete(toolCallId))
                    await sendPreview(toolCallId, { phase: "settled" });
                  return refusal("tool-call-failed", message);
                };
                if ((targetMutation || templateForm) && providerClaimFailure !== undefined)
                  throw await refusedUnsent(providerClaimFailure);
                // Answered, not thrown: Pi keeps a returned result's `details`, which mark the
                // call unsent for Helm, and drops a thrown error's.
                if ((targetMutation || templateForm) && runMutationStop !== undefined) {
                  const stopped = await refusedUnsent(MUTATION_STOPPED_TEXT);
                  return Object.freeze({
                    content: [{ type: "text" as const, text: stopped.message }],
                    details: Object.freeze({ notSent: SOURCE_MUTATION_STOPPED_V1 }),
                    isError: true,
                  });
                }
                if (targetMutation && targetRecovery !== undefined)
                  throw await refusedUnsent(PENDING_SOURCE_RECOVERY_REFUSAL);
                let invocationId = derivePiToolInvocationId(ownerEpoch, toolCallId);
                let argumentsOfCall: Readonly<Record<string, unknown>> = params;
                if (spec.name === "recover_write" && targetRecovery !== undefined) {
                  invocationId = targetRecovery.invocationId;
                  argumentsOfCall = recoverWriteArgumentsV1(targetRecovery);
                }
                const retained = targetMutation
                  ? sourceTargetRecoveryForV1(invocationId, params)
                  : undefined;
                if (retained !== undefined) {
                  targetRecovery = retained;
                  if (recoveryRecordPath !== undefined)
                    await persistSourceTargetRecoveryV1(recoveryRecordPath, targetRecovery);
                }
                const propsCodec =
                  spec.name === "await_program" && argumentsOfCall.props !== undefined
                    ? encodeAwaitProgramProps(argumentsOfCall.props)
                    : undefined;
                try {
                  result = await connected.callTool(
                    {
                      name: spec.name,
                      arguments:
                        propsCodec === undefined
                          ? argumentsOfCall
                          : { ...argumentsOfCall, props: propsCodec.modelValue },
                      _meta: {
                        ...ports.callMeta?.(toolCallId),
                        ...privateMetadata(invocationId),
                        ...(HELD_CALL_TOOL_NAMES_V1.has(spec.name)
                          ? { "io.karst/tool-call-id": toolCallId }
                          : {}),
                        ...(isScriptCall(toolCallId)
                          ? { [TOOL_SCRIPT_CALL_METADATA_KEY_V1]: true }
                          : {}),
                        ...(propsCodec === undefined
                          ? {}
                          : { [AWAIT_PROGRAM_PROPS_CODEC_META]: propsCodec.encoded }),
                      },
                    },
                    {
                      ...(signal === undefined ? {} : { signal }),
                      timeout: HELD_CALL_TOOL_NAMES_V1.has(spec.name)
                        ? -1
                        : AGENT_PI_MCP_TOOL_CALL_TIMEOUT_MS,
                    },
                  );
                } catch (error) {
                  // A script's call is aborted also when its script ends or times out: "stopped"
                  // and its next step are true only of a call the run itself stopped.
                  if (signal?.aborted === true && !isScriptCall(toolCallId))
                    throw refusal(
                      "tool-call-failed",
                      stoppedCallDetail(spec.name, retained !== undefined),
                      { cause: error },
                    );
                  if (signal?.aborted === true || error instanceof PiMcpBridgeRefusal)
                    throw coded(error, "tool-call-failed", `${spec.name} call failed`);
                  throw refusal(
                    "tool-call-failed",
                    callThrewDetail(spec.name, error, retained !== undefined),
                    { cause: error },
                  );
                } finally {
                  if (activePreviewCalls.delete(toolCallId))
                    await sendPreview(toolCallId, { phase: "settled" });
                }
                if (!Array.isArray(result.content)) {
                  throw refusal("tool-call-failed", `${spec.name} returned invalid content`);
                }
                const details = resultDetails(spec.name, result);
                if (result.isError === true) {
                  const coded = codedErrorOf(result);
                  noteCodes(coded, (coded as { readonly reason?: unknown } | undefined)?.reason);
                  if (diagnosticGuideStopsV1(coded)) runMutationStop = "stop-for-review";
                  throw refusal("tool-call-failed", errorText(result), { details });
                }
                try {
                  assertResultCorrespondence(result);
                } catch (error) {
                  if (spec.name === "explain_diagnostic")
                    runMutationStop = "invalid-diagnostic-explanation";
                  throw coded(
                    error,
                    "tool-call-failed",
                    `${spec.name} returned inconsistent result projections`,
                  );
                }
                // A result whose guide says a code stops fences mutation as its explanation would; a
                // code only render evidence names has no stop in the guide (BUGS #6606).
                if (spec.name !== "explain_diagnostic") noteCodes(result.structuredContent);
                if (diagnosticGuideStopsV1(result.structuredContent))
                  runMutationStop = "stop-for-review";
                if (targetMutation || spec.name === "recover_write") {
                  const settlement = sourceTargetSettlementV1({
                    toolName: spec.name,
                    targetMutation,
                    pending: targetRecovery,
                    result,
                  });
                  if (settlement === "settled" || settlement === "continue") {
                    if (recoveryRecordPath !== undefined)
                      await clearSourceTargetRecoveryV1(recoveryRecordPath);
                    targetRecovery = undefined;
                    if (settlement === "continue" && runMutationStop === undefined)
                      completedWrite = toolCallId;
                  } else if (settlement === "unsettled") {
                    throw refusal(
                      "tool-call-failed",
                      "Standard source result did not establish a settled authoring outcome; recover the retained invocation",
                    );
                  }
                }
                if (spec.name === "explain_diagnostic") {
                  let explanation;
                  try {
                    explanation = decodeExplainDiagnosticMcpResultV1(
                      params.code,
                      { content: result.content },
                      // `spec` came from the digest-verified attachment; its public
                      // fields also passed live catalogue parity. This private roster
                      // never enters Pi's model-visible tool parameters.
                      explainDiagnosticUnservedCodes,
                    );
                  } catch (error) {
                    runMutationStop = "invalid-diagnostic-explanation";
                    throw coded(
                      error,
                      "tool-call-failed",
                      "explain_diagnostic returned an invalid result",
                    );
                  }
                  // The decoded action is checked against the authoritative fault
                  // and retry mark before it may fence mutation. A code this run saw only in
                  // render evidence does not fence: its page's failure never does.
                  if (
                    explanation.outcome === "served" &&
                    explanation.value.agentAction === "stop-for-review" &&
                    !pageOnlyCodes.has(params.code as string)
                  ) {
                    runMutationStop = "stop-for-review";
                  }
                }
                return Object.freeze({
                  content: details.result.content,
                  details,
                  ...(result.structuredContent === undefined
                    ? {}
                    : {
                        structuredContent: result.structuredContent,
                      }),
                });
              },
            }),
          );
        }
        if (state !== "starting" || client !== connected) {
          throw refusal(
            "configuration-invalid",
            "Pi MCP startup was cancelled during registration",
          );
        }
        const loader = loadToolsSpecV1(grouped);
        const granted = grantedToolGroupsV1(grouped);
        groupOfGranted = new Map(
          granted.flatMap(({ id, tools }) => tools.map((tool) => [tool, id])),
        );
        if (loader !== undefined)
          registerTool(piLoadToolsTool(pi, loader, granted, () => state === "active"));
        if (config.planTool === true) registerTool(piUpdatePlanTool(() => state === "active"));
        // Pi restores transcript tools before these asynchronous registrations. Use its own
        // projection again, keeping only the grouped tools of the verified roster: the loads.
        const messages = context?.sessionManager?.buildSessionContext?.().messages;
        const loaded =
          messages === undefined
            ? []
            : (
                getCurrentSystemMessage(messages as Parameters<typeof getCurrentSystemMessage>[0])
                  ?.toolsAdded ?? []
              )
                .map((tool) => tool.name)
                .filter((name) => grouped.has(name));
        const helpers: string[] = [];
        if (profile !== "direct") {
          // Resolve the factories from the selected installed Pi rather than duplicating its runtime.
          const { createCodemodeExtension } = await importPiLibrary();
          const adapter = {
            ...pi,
            registerTool(tool: PiRegisteredTool) {
              if (tool.name !== "codemode") {
                registerTool(tool);
                helpers.push(tool.name);
                return;
              }
              const prepareLoadout = tool.prepareLoadout;
              registerTool({
                ...tool,
                // Only script read tools say how a script calls them: a loaded write is model-only.
                ...(prepareLoadout === undefined
                  ? {}
                  : {
                      prepareLoadout: (loadout: PiToolLoadout) =>
                        prepareLoadout({
                          ...loadout,
                          callable: loadout.callable.filter(({ name }) =>
                            PI_SCRIPT_READ_TOOLS.has(name),
                          ),
                        }),
                    }),
                async execute(toolCallId, params, signal, onUpdate, context) {
                  if (state !== "active") {
                    throw refusal(
                      "tool-call-failed",
                      "codemode was called outside an active MCP session",
                    );
                  }
                  try {
                    const parsed = parseCodemodeSource(params.code as string);
                    if ((parsed.options.maxOutputTokens ?? 10_000) > 10_000) {
                      throw refusal("tool-call-failed", "codemode max_output_tokens exceeds 10000");
                    }
                    const deadline = AbortSignal.timeout(AGENT_PI_MCP_TOOL_CALL_TIMEOUT_MS);
                    const boundedSignal = AbortSignal.any(
                      signal === undefined ? [deadline] : [signal, deadline],
                    );
                    scriptCalls.add(toolCallId);
                    return await tool.execute(
                      toolCallId,
                      params,
                      boundedSignal,
                      onUpdate,
                      piScriptContext(context),
                    );
                  } catch (error) {
                    throw coded(error, "tool-call-failed", "codemode call failed");
                  } finally {
                    scriptCalls.delete(toolCallId);
                  }
                },
              });
              helpers.push(tool.name);
            },
          };
          type ReleasedPiApi = Parameters<ReturnType<typeof createCodemodeExtension>>[0];
          await createCodemodeExtension({ models: false, mode: "on" })(
            adapter as unknown as ReleasedPiApi,
          );
        }
        if (state !== "starting" || client !== connected) {
          throw refusal(
            "configuration-invalid",
            "Pi MCP startup was cancelled during helper registration",
          );
        }
        state = "active";
        pi.setActiveTools([
          ...verified.filter(({ spec }) => !grouped.has(spec.name)).map(({ spec }) => spec.name),
          ...(loader === undefined ? [] : [LOAD_TOOLS_TOOL_NAME]),
          ...(config.planTool === true ? [UPDATE_PLAN_TOOL_NAME] : []),
          ...loaded,
          ...helpers,
        ]);
        // Pi drops a name its `--tools` allowlist does not admit: the launch and the config disagree.
        if (config.planTool === true && !pi.getActiveTools().includes(UPDATE_PLAN_TOOL_NAME))
          throw refusal(
            "configuration-invalid",
            `${UPDATE_PLAN_TOOL_NAME} is not admitted by the launch's tool allowlist`,
          );
      } catch (error) {
        state = "closed";
        try {
          await closeOnce();
        } catch (closeError) {
          throw refusal(
            "configuration-invalid",
            "host registration refusal also failed to close the client",
            {
              cause: error,
              details: Object.freeze({ closeError }),
            },
          );
        }
        throw coded(error, "configuration-invalid", "Pi host tool registration failed");
      }
    };

    /**
     * `session_start` is both the bring-up signal and the rebinding signal.
     *
     * One bridge process outlives a conversation: `/new`, `/resume` and a fork
     * each fire `session_start` again with a different session id while the
     * MCP session stays up. The key is therefore re-read on every occurrence,
     * and the MCP session is started only the first time. Treating the second
     * occurrence as a duplicate start would either crash the bridge or, worse,
     * keep sending the previous conversation's key and let one conversation
     * edit another's working draft.
     */
    pi.on("session_start", async (_event?: PiSessionStartEvent, context?: PiExtensionContext) => {
      const nextKey = piAttachmentKeyFromContext(context);
      const previousKey = attachmentKey;
      if (providerClaim !== undefined) {
        if (nextKey === undefined) {
          attachmentKey = undefined;
          providerClaimFailure = "Pi provider session id is missing; its claim cannot be finished";
          throw refusal("configuration-invalid", providerClaimFailure);
        }
        try {
          await claimCurrentPiSession(nextKey);
          providerClaimFailure = undefined;
        } catch (error) {
          providerClaimFailure =
            "Pi provider session claim could not be verified; source tools are disabled";
          throw error;
        }
      }
      if (state === "idle") {
        attachmentKey = nextKey;
        const started = startSession(context);
        startFlight = started;
        return started;
      }
      if (nextKey === previousKey) return undefined;
      generationDiagnostic = undefined;
      webSearchResponse = undefined;
      webSearchRecords.clear();
      jsonStreams.clear();
      await Promise.all([...activePreviewCalls].map((id) => sendPreview(id, { phase: "cancel" })));
      activePreviewCalls.clear();
      previewCalls.clear();

      // Wait for initial catalog verification before selecting a per-session record.
      // A changed key drops only in-memory state; the prior durable file remains owned by
      // its original key and is never cleared as part of this transition.
      await startFlight;
      return withSourceMutex(async () => {
        attachmentKey = nextKey;
        recoveryRecordPath =
          recoveryRecordRootPath !== undefined && nextKey !== undefined
            ? piSourceRecoverySessionRecordPath(recoveryRecordRootPath, nextKey)
            : undefined;
        targetRecovery =
          recoveryRecordPath === undefined
            ? undefined
            : await loadSourceTargetRecoveryV1(recoveryRecordPath);
      });
    });

    pi.on("session_before_switch", async (event, context) => {
      if (providerClaim === undefined) return undefined;
      try {
        if (event.reason === "new") {
          await reservePiTransition();
          return undefined;
        }
        if (event.targetSessionFile === undefined || !isAbsolute(event.targetSessionFile)) {
          throw refusal(
            "configuration-invalid",
            "Pi resume target is unavailable before session switch",
          );
        }
        const sessionId = piSessionIdFromFileText(
          await readFile(event.targetSessionFile, "utf8"),
          ports.cwd?.() ?? process.cwd(),
        );
        await sendProviderClaimRequest({
          action: "claim",
          attachmentId: providerClaim.attachmentId,
          credential: providerClaim.credential,
          provider: "pi",
          sessionId,
        });
        await sendProviderClaimRequest({
          action: "bind-child",
          attachmentId: providerClaim.attachmentId,
          credential: providerClaim.credential,
          provider: "pi",
          sessionId,
          childPid: process.pid,
        });
        return undefined;
      } catch (error) {
        context?.ui?.notify(
          `Pi session switch refused before opening the target: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
        return Object.freeze({ cancel: true });
      }
    });

    pi.on("session_before_fork", async (_event, context) => {
      if (providerClaim === undefined) return undefined;
      try {
        await reservePiTransition();
        return undefined;
      } catch (error) {
        context?.ui?.notify(
          `Pi fork refused before creating the target: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
        return Object.freeze({ cancel: true });
      }
    });

    pi.on("session_shutdown", async (event) => {
      generationDiagnostic = undefined;
      jsonStreams.clear();
      await Promise.all([...activePreviewCalls].map((id) => sendPreview(id, { phase: "cancel" })));
      activePreviewCalls.clear();
      previewCalls.clear();
      const replacement =
        state === "active" &&
        (event?.reason === "new" || event?.reason === "resume" || event?.reason === "fork");
      state = "closed";
      withdrawTools();
      try {
        await startFlight;
      } catch {
        // Startup owns its stage-coded refusal; shutdown still owns final close completion.
      }
      if (replacement && client !== undefined && configIdentity !== undefined) {
        if (parkedClient !== undefined) {
          await closeOnce();
          throw refusal(
            "configuration-invalid",
            "Pi MCP replacement already has a retained client",
          );
        }
        parkedClient = Object.freeze({ client, configIdentity });
        client = undefined;
        return;
      }
      await closeOnce();
    });
  };
}

export function createAgentPiMcpExtension(
  ports: PiMcpExtensionPorts = {},
): (pi: PiExtensionApi) => void {
  return createPiMcpExtension(AGENT_PI_MCP_BRIDGE_IDENTITY, ports);
}

const cliExtension = createAgentPiMcpExtension();

/**
 * The extension Pi's own CLI loads (`karst agent`): Karst's bridge, and the `karst` provider (Karst
 * keys on OpenRouter) from Pi's static `openrouter` catalog, which Pi applies before it resolves
 * `--model`. The Pi Worker calls {@link createAgentPiMcpExtension} instead and registers `karst` on
 * each conversation's model runtime itself (`pi-worker.ts`).
 */
export default async function karstAgentPiExtension(pi: PiExtensionApi): Promise<void> {
  cliExtension(pi);
  const { ModelRuntime } = await importPiLibrary();
  pi.registerProvider?.(KARST_PROVIDER_ID, await staticKarstProviderConfig(ModelRuntime));
}

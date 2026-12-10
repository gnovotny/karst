/**
 * Narrow MCP SDK server over a prebuilt ToolSurface.
 *
 * This module owns only SDK registration, the single list/call dispatch, structural
 * result framing, the single coded error mapper, and each result's diagnostic guide
 * (`diagnosticGuide`, `diagnostic-guide.ts`). The surface owns the roster; this file never
 * lists the seven tools itself and never calls Session.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import type { ToolSurface } from "./final-authoring-surface.js";
import { AuthoringResultBoundError, jsonDomainMcpResultV1 } from "./authoring-results-v2.js";
import {
  DIAGNOSTIC_GUIDE_KEY_V1,
  diagnosticGuideCodesV1,
  diagnosticGuideV1,
  withDiagnosticGuideOutputSchemaV1,
  type DiagnosticGuideTierV1,
} from "./diagnostic-guide.js";
import { registeredDiagnosticGuide } from "./serving.js";
import {
  encodeAwaitProgramResult,
  decodeAwaitProgramProps,
  AWAIT_PROGRAM_RESULT_CODEC_META,
} from "./agent-protocol-core.js";
import {
  MissingAttachmentKeyError,
  TOOL_SCRIPT_CALL_METADATA_KEY_V1,
  ToolInvocationContextError,
  extractMcpToolInvocationContextV1,
  type ToolInvocationContextV1,
} from "./tool-invocation-context-v1";

export type { ToolSurface };

const GUIDE_TIERS: readonly DiagnosticGuideTierV1[] = ["fix", "stop"];

/**
 * A method this surface does not serve — distinct from a tool that ran and
 * failed. The JSON-RPC leg used to answer `-32601` ("method not found") for
 * BOTH, so a host fault reached the agent looking like a typo in its own tool
 * name. Two different facts must not share one code.
 */
export class UnknownToolError extends Error {
  constructor(readonly toolName: string) {
    super(`unknown tool "${toolName}"`);
    this.name = "UnknownToolError";
  }
}

/**
 * Optional transport-only decoration applied after a successful tool call and
 * before the MCP content frame is written. Cannot replace dispatch or the
 * single error mapper.
 */
export type McpToolResultDecorator = (toolName: string, result: unknown) => unknown;

/** A coded transport refusal: the same `{reason, fault, repair}` shape the error mapper writes. */
export interface McpCodedToolRefusal {
  readonly reason: string;
  readonly fault: "user" | "system";
  readonly repair: { readonly id: string; readonly params?: Readonly<Record<string, unknown>> };
}

export interface McpSurfaceServerOptions {
  readonly decorateToolResult?: McpToolResultDecorator;
  /**
   * The coded refusal for a name this surface does not serve. Absent: the uncoded
   * `unknown-tool` miss. A restricted grant (a program conversation)
   * refuses every other tool name with its own code.
   */
  readonly refuseUnknownTool?: (toolName: string) => McpCodedToolRefusal | undefined;
}

/** Route one call through a surface. An unadvertised name is a tool-name miss, not a
 *  tool that ran and failed — the surface itself decides which names it serves. */
export function callSurface(
  surface: ToolSurface,
  name: string,
  args: Record<string, unknown>,
  context: ToolInvocationContextV1,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!surface.has(name)) throw new UnknownToolError(name);
  return surface.call(name, args, context, signal);
}

/**
 * A supplier's framed result: its `structuredContent` is the domain object, or, for a frame of one
 * text block without it, that block's JSON.
 */
function framedDomain(value: unknown): { readonly domain: unknown } | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { content, structuredContent } = value as {
    readonly content?: unknown;
    readonly structuredContent?: unknown;
  };
  if (
    !Array.isArray(content) ||
    content.length === 0 ||
    !content.every((block) => block?.type === "text" && typeof block?.text === "string")
  )
    return undefined;
  if (structuredContent !== null && typeof structuredContent === "object")
    return { domain: structuredContent };
  return content.length === 1
    ? { domain: JSON.parse((content[0] as { text: string }).text) as unknown }
    : undefined;
}

/**
 * `ViewStateError` is a project service class. Importing it here would load the project service
 * root. The class stamps `name`, `code`, and `fault` in its constructor; that
 * shape is the cross-instance discriminator used by this transport boundary.
 */
function viewStateCoded(
  error: unknown,
): { readonly reason: string; readonly fault: "user" | "system" } | undefined {
  if (!(error instanceof Error) || error.name !== "ViewStateError") return undefined;
  const code = (error as { readonly code?: unknown }).code;
  const fault = (error as { readonly fault?: unknown }).fault;
  if (typeof code !== "string" || (fault !== "user" && fault !== "system")) return undefined;
  return { reason: code, fault };
}

/** HistoryStateError is service-owned; retain its typed repair across the MCP boundary. */
function historyStateCoded(error: unknown):
  | {
      readonly reason: "KST_HISTORY_STATE_CONFLICT";
      readonly fault: "user";
      readonly repair: {
        readonly id: "resolve-history-state";
        readonly params: { readonly reason: string };
      };
    }
  | undefined {
  if (!(error instanceof Error) || error.name !== "HistoryStateError") return undefined;
  const row = error as Error & {
    readonly code?: unknown;
    readonly fault?: unknown;
    readonly repair?: unknown;
  };
  if (
    row.code !== "KST_HISTORY_STATE_CONFLICT" ||
    row.fault !== "user" ||
    row.repair === null ||
    typeof row.repair !== "object"
  )
    return undefined;
  const repair = row.repair as { readonly id?: unknown; readonly params?: unknown };
  if (
    repair.id !== "resolve-history-state" ||
    repair.params === null ||
    typeof repair.params !== "object" ||
    typeof (repair.params as { readonly reason?: unknown }).reason !== "string"
  )
    return undefined;
  return {
    reason: "KST_HISTORY_STATE_CONFLICT",
    fault: "user",
    repair: repair as {
      readonly id: "resolve-history-state";
      readonly params: { readonly reason: string };
    },
  };
}

/**
 * A browser runtime storage-backed folder refused a durable write or read:
 * KST_BROWSER_STORAGE_QUOTA_EXCEEDED (quota) or KST_STORAGE_FOLDER_UNAVAILABLE. The project service throws it as a ProjectDiagnosticError; retain
 * its typed repair so the agent knows the write was not kept and why.
 */
function storageFolderCoded(error: unknown):
  | {
      readonly reason: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" | "KST_STORAGE_FOLDER_UNAVAILABLE";
      readonly fault: "user";
      readonly repair: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
    }
  | undefined {
  if (!(error instanceof Error) || error.name !== "ProjectDiagnosticError") return undefined;
  const row = error as Error & {
    readonly code?: unknown;
    readonly fault?: unknown;
    readonly repair?: unknown;
  };
  if (row.fault !== "user" || row.repair === null || typeof row.repair !== "object")
    return undefined;
  const repair = row.repair as { readonly id?: unknown; readonly params?: unknown };
  const params = repair.params as Readonly<Record<string, unknown>> | null | undefined;
  if (params === null || typeof params !== "object" || params.component !== "storage-folder")
    return undefined;
  if (row.code === "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" && repair.id === "free-browser-storage") {
    return {
      reason: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      repair: { id: repair.id, params },
    };
  }
  if (row.code === "KST_STORAGE_FOLDER_UNAVAILABLE" && repair.id === "restore-storage-folder") {
    return {
      reason: "KST_STORAGE_FOLDER_UNAVAILABLE",
      fault: "user",
      repair: { id: repair.id, params },
    };
  }
  return undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Expose a prebuilt {@link ToolSurface} over an MCP `McpServer`.
 *
 * Each Unix-socket connection gets its own SDK server over one
 * shared decorated surface. This factory owns only SDK registration, the single
 * list/call dispatch, and the single error mapper — never a second roster.
 */
export function createMcpServerForSurface(
  surface: ToolSurface,
  options?: McpSurfaceServerOptions,
): McpServer {
  const server = new McpServer({ name: "karst-agent-surface", version: "0.1.0" });
  server.server.registerCapabilities({ tools: {} });

  // Advertised through the SAME projection the tools answer from, so the roster
  // an agent reads and the roster `get_guidance` will serve are one set. Every
  // output schema admits the result's `diagnosticGuide`.
  const listed = surface.specs.map((s) => ({
    name: s.name,
    description: s.description,
    inputSchema: s.inputSchema,
    ...(s.outputSchema === undefined
      ? {}
      : { outputSchema: withDiagnosticGuideOutputSchemaV1(s.outputSchema) }),
  }));
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: listed }));

  const decorate = options?.decorateToolResult;
  /**
   * Frame `value` with its `diagnosticGuide` when `guided`; `reason` is a host error's. A result
   * over its bound frames again with the map's smaller tier (only the codes that stop), then
   * without it.
   */
  const framedWithGuide = <T>(
    guided: boolean,
    value: unknown,
    frame: (value: unknown) => T,
    reason?: unknown,
  ): T => {
    if (!guided || !isRecord(value)) return frame(value);
    const codes = diagnosticGuideCodesV1(value, registeredDiagnosticGuide, reason);
    if (codes.size === 0) return frame(value);
    for (const tier of GUIDE_TIERS) {
      const guide = diagnosticGuideV1(codes, registeredDiagnosticGuide, tier);
      if (guide === undefined) continue;
      try {
        return frame({ ...value, [DIAGNOSTIC_GUIDE_KEY_V1]: guide });
      } catch (error) {
        if (!(error instanceof AuthoringResultBoundError)) throw error;
      }
    }
    return frame(value);
  };

  server.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    // A script's call and an explanation get no map.
    const guided =
      request.params._meta?.[TOOL_SCRIPT_CALL_METADATA_KEY_V1] !== true &&
      name !== "explain_diagnostic";
    try {
      if (!surface.has(name)) throw new UnknownToolError(name);
      const context = extractMcpToolInvocationContextV1(request.params._meta);
      let supplied = args;
      if (name === "await_program") {
        try {
          supplied = {
            ...args,
            ...(args.props === undefined
              ? {}
              : { props: decodeAwaitProgramProps(args.props, request.params._meta) }),
          };
        } catch (error) {
          throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), {
            name: "ProgramQuestionError",
            code: "KST_QUESTION_REQUEST_INVALID",
            repair: { id: "fix-question-request", params: { reason: "props-codec" } },
          });
        }
      }
      const result = await callSurface(surface, name, supplied, context, extra.signal);
      // Source suppliers already frame their bounded domain object. Take that
      // object before decorating, then derive both projections from the same value.
      const frame = framedDomain(result);
      const sourceFrame = frame !== undefined;
      const domain = sourceFrame ? frame.domain : result;
      const payload = decorate === undefined ? domain : decorate(name, domain);
      if (name === "await_program") {
        // The codec carries the domain value; the guide is in the model's JSON only.
        const encoded = encodeAwaitProgramResult(payload);
        const framed = framedWithGuide(guided, encoded.modelValue, (value) =>
          jsonDomainMcpResultV1(value, false),
        );
        return {
          content: framed.content.map((block) => ({ ...block })),
          structuredContent: framed.structuredContent,
          _meta: { [AWAIT_PROGRAM_RESULT_CODEC_META]: encoded.encoded },
        };
      }
      // Only the source/preview codecs select the 64/128 KiB contract.
      // Objects, history and other served domains retain their owning limits.
      const protocolRevision =
        domain !== null && typeof domain === "object"
          ? (domain as { readonly protocolRevision?: unknown }).protocolRevision
          : undefined;
      const bounded = sourceFrame || protocolRevision === 2 || protocolRevision === 3;
      const framed = framedWithGuide(guided, payload, (value) =>
        jsonDomainMcpResultV1(value, bounded),
      );
      return {
        content: framed.content.map((block) => ({ ...block })),
        structuredContent: framed.structuredContent,
      };
    } catch (error) {
      if (extra.signal.aborted || (error instanceof Error && error.name === "AbortError"))
        throw error;
      // A host fault must be distinguishable from a gate rejection by more than
      // its prose: a rejected patch comes back as a SUCCESSFUL tool result whose
      // payload carries a coded diagnostic, so an error here is always "the host
      // could not do this", and the agent needs its stable reason to know
      // whether repairing is even possible.
      //
      // ONE error mapper — decoration never runs on this path.
      const message = error instanceof Error ? error.message : String(error);
      const coded =
        error instanceof UnknownToolError
          ? (options?.refuseUnknownTool?.(error.toolName) ?? { reason: "unknown-tool" })
          : error instanceof ToolInvocationContextError ||
              // A keyless working-draft attachment. Same channel as KST_TOOL_INVOCATION_CONTEXT_INVALID and
              // for the same reason: the host cannot do this at all, and no
              // mutation-result arm can say so without asserting a draft that
              // was never bound or inviting a replay that cannot change.
              error instanceof MissingAttachmentKeyError
            ? {
                reason: error.code,
                fault: error.fault,
                repair: error.repair,
              }
            : error instanceof Error && error.name === "ProgramQuestionError"
              ? {
                  reason: (error as Error & { code: string }).code,
                  fault: (error as Error & { fault?: "user" | "system" }).fault ?? "user",
                  repair: (
                    error as Error & {
                      repair: { id: string; params?: Readonly<Record<string, unknown>> };
                    }
                  ).repair,
                }
              : (historyStateCoded(error) ?? viewStateCoded(error) ?? storageFolderCoded(error));
      const body = coded === undefined ? undefined : { ...coded, message };
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text:
              body === undefined
                ? message
                : framedWithGuide(guided, body, (value) => JSON.stringify(value), body.reason),
          },
        ],
      };
    }
  });

  return server;
}

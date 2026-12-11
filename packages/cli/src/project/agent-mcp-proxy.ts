import { readFileSync } from "node:fs";
import { lstat, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { PassThrough, type Duplex, type Readable, type Writable } from "node:stream";

import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { JSONRPCMessageSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { DuplexChannel } from "@karst/os";
import { nodeDuplexChannel } from "@karst/os/node";
import { readValidatedBrowserRuntimeProfile } from "@karst/os/browser-profile";
import {
  HELD_QUESTION_TOOL_NAMES_V1,
  TOOL_ATTACHMENT_METADATA_KEY_V1,
  TOOL_INVOCATION_METADATA_KEY_V1,
  TOOL_REPLAY_ROW_IDS_METADATA_KEY_V1,
  TOOL_REPLAY_STEP_OUTCOMES_METADATA_KEY_V1,
  ownToolInvocationMetadataV1,
  toolAttachmentMetadataV1,
  toolInvocationMetadataV1,
  type ToolInvocationIdV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import {
  PROJECT_CONTROL_MAX_FRAME_BYTES,
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
} from "@karst/project-service/control-protocol";
import {
  ownAgentMcpClientConfigV1,
  piSourceRecoverySessionRecordPath,
  type AgentMcpClientConfigV1,
} from "@karst/project-service/agent-provider";
import {
  PROJECT_MCP_MAX_FRAME_BYTES,
  ProjectMcpFrameDecoder,
  ProjectMcpProtocolError,
  canonicalJson,
  encodeProjectMcpSocketFrame,
  type ProjectMcpSocketEnvelopeV1,
} from "@karst/project-service/mcp-framing";
import {
  deriveStdioToolInvocationId,
  mintAgentToolOwnerEpoch,
  ownAgentToolOwnerEpoch,
} from "./agent-tool-invocation.js";
import { providerSessionControlAtSocket } from "./control-client.js";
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

export interface RunAgentMcpProxyOptions {
  readonly configPath: string;
  readonly stdin: Readable;
  readonly stdout: Writable;
  readonly stderr?: Writable;
  /** Defaults to the Node Unix-socket channel. */
  readonly channel?: DuplexChannel;
  readonly ownerEpoch?: string;
}

export class AgentMcpProxyError extends Error {
  readonly code?: "KST_TOOL_INVOCATION_CONTEXT_INVALID" | "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN";
  readonly repair?: Readonly<Record<string, unknown>>;

  constructor(
    message: string,
    options?: {
      readonly cause?: unknown;
      readonly code?: "KST_TOOL_INVOCATION_CONTEXT_INVALID" | "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN";
      readonly repair?: Readonly<Record<string, unknown>>;
    },
  ) {
    super(`agent MCP proxy: ${message}`, options);
    this.name = "AgentMcpProxyError";
    this.code = options?.code;
    this.repair = options?.repair;
  }
}

/**
 * A proxy-owned call the session's pending source-recovery record governs: a target mutation
 * retains one before it is sent, and `recover_write` carries the pending one's invocation and target.
 */
interface ProxyRecoveryCall {
  readonly path: string;
  readonly toolName: string;
  readonly targetMutation: boolean;
  readonly invocationId: ToolInvocationIdV1;
  readonly args: Readonly<Record<string, unknown>>;
  /** The record this call retained or recovers; set before it is sent. */
  record?: SourceTargetRecoveryV1;
}

interface OutstandingProxyRequest {
  readonly canonicalMethodParams: string;
  readonly mutation: boolean;
  readonly recovery?: ProxyRecoveryCall;
  forwarded: boolean;
}

interface ResponseRetirement {
  readonly requestId: string;
  readonly request: OutstandingProxyRequest;
}

function invocationContextRefusal(
  reason: "missing" | "malformed" | "tampered" | "duplicate",
  detail: string,
): AgentMcpProxyError {
  return new AgentMcpProxyError(`KST_TOOL_INVOCATION_CONTEXT_INVALID: ${detail}`, {
    code: "KST_TOOL_INVOCATION_CONTEXT_INVALID",
    repair: Object.freeze({
      id: "restore-tool-invocation-context",
      params: Object.freeze({ reason, transport: "mcp" }),
    }),
  });
}

function sessionAttachment(keyPath: string | undefined) {
  try {
    const key = currentSessionKey(keyPath);
    return { key, metadata: toolAttachmentMetadataV1("stdio-proxy", key) };
  } catch (error) {
    throw invocationContextRefusal(
      "malformed",
      `published session key is unusable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function invocationOutcomeUnknown(detail: string): AgentMcpProxyError {
  return new AgentMcpProxyError(`KST_TOOL_INVOCATION_OUTCOME_UNKNOWN: ${detail}`, {
    code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
    repair: Object.freeze({
      id: "reconcile-tool-invocation",
      params: Object.freeze({ reason: "outcome-unknown" }),
    }),
  });
}

/**
 * The recovery role of a proxy-owned call, or undefined when no record governs it: no record root,
 * no published session key (the host refuses a keyless call, KST_CONVERSATION_KEY_MISSING), or a tool that neither
 * mutates a source target nor recovers one.
 */
function proxyRecoveryCall(
  root: string | undefined,
  sessionKey: string | undefined,
  toolName: unknown,
  args: unknown,
  invocationId: ToolInvocationIdV1,
): ProxyRecoveryCall | undefined {
  if (root === undefined || sessionKey === undefined || typeof toolName !== "string")
    return undefined;
  const callArgs =
    args !== null && typeof args === "object" && !Array.isArray(args)
      ? (args as Readonly<Record<string, unknown>>)
      : {};
  const targetMutation = isSourceTargetMutationV1(toolName, callArgs);
  if (!targetMutation && toolName !== "recover_write") return undefined;
  return {
    path: piSourceRecoverySessionRecordPath(root, sessionKey),
    toolName,
    targetMutation,
    invocationId,
    args: callArgs,
  };
}

const STILL_RUNNING_REFUSAL =
  "A source mutation is still running; wait for its result before retrying";

/**
 * Before a governed call is sent: a target mutation is refused while a record is pending, else
 * retains its own; `recover_write` carries the pending record's invocation id and target. While the
 * pending invocation is still in flight from this process (`running`), both are refused: a recovery
 * that reached the host before the mutation recorded itself would report it absent and release it.
 */
async function prepareProxyRecoveryCall(
  call: ProxyRecoveryCall,
  message: JSONRPCMessage,
  running: Set<string>,
): Promise<{ readonly send: JSONRPCMessage } | { readonly refusal: string }> {
  const pending = await loadSourceTargetRecoveryV1(call.path);
  if (pending !== undefined && running.has(pending.invocationId))
    return { refusal: STILL_RUNNING_REFUSAL };
  if (call.targetMutation) {
    if (pending !== undefined) return { refusal: PENDING_SOURCE_RECOVERY_REFUSAL };
    let record: SourceTargetRecoveryV1 | undefined;
    try {
      record = sourceTargetRecoveryForV1(call.invocationId, call.args);
    } catch (error) {
      return { refusal: error instanceof Error ? error.message : String(error) };
    }
    if (record !== undefined) {
      await persistSourceTargetRecoveryV1(call.path, record);
      call.record = record;
      running.add(record.invocationId);
    }
    return { send: message };
  }
  if (pending === undefined) return { send: message };
  call.record = pending;
  const params = (message as { params: Record<string, unknown> }).params;
  return {
    send: Object.freeze({
      ...message,
      params: Object.freeze({
        ...params,
        arguments: recoverWriteArgumentsV1(pending),
        _meta: Object.freeze({
          ...(params._meta as Record<string, unknown>),
          ...toolInvocationMetadataV1(pending.invocationId),
        }),
      }),
    }) as JSONRPCMessage,
  };
}

/** Clear the record a governed call retained or recovered once its response settles it. */
async function settleProxyRecoveryCall(
  call: ProxyRecoveryCall,
  message: JSONRPCMessage,
): Promise<void> {
  const record = call.record;
  if (record === undefined || !("result" in message)) return;
  const result = message.result as { isError?: unknown; content?: unknown };
  if (result.isError === true || !Array.isArray(result.content)) return;
  let settlement;
  try {
    settlement = sourceTargetSettlementV1({
      toolName: call.toolName,
      targetMutation: call.targetMutation,
      pending: record,
      result: result as { content: unknown[]; structuredContent?: unknown },
    });
  } catch {
    // An unreadable result settles nothing; the record stays for recover_write.
    return;
  }
  if (settlement !== "settled" && settlement !== "continue") return;
  // Two recoveries of one record may settle; the later must not clear a newer mutation's record.
  if ((await loadSourceTargetRecoveryV1(call.path))?.invocationId === record.invocationId)
    await clearSourceTargetRecoveryV1(call.path);
}

function proxyToolRefusal(id: string | number, detail: string): JSONRPCMessage {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text: `agent MCP proxy: tool-call-failed: ${detail}` }],
      isError: true,
    },
  };
}

/**
 * Publish the conversation id a client session hook reports on stdin.
 *
 * Claude Code runs this on every `SessionStart` (startup, `/clear`, resume), so
 * the file always names the conversation the next tool call belongs to. It
 * prints nothing: a session hook's stdout becomes model context. A failure
 * removes the file, which leaves the proxy keyless and refused by name rather
 * than bound to the previous conversation's draft.
 */
export async function recordAgentSessionKey(input: {
  readonly keyPath: string;
  readonly stdin: Readable;
  readonly providerClaim?: {
    readonly clientConfigPath: string;
    readonly attachmentId: string;
    readonly controlSocketPath: string;
  };
}): Promise<void> {
  const { keyPath } = input;
  if (!isAbsolute(keyPath) || resolve(keyPath) !== keyPath) {
    throw new AgentMcpProxyError("session key path must be normalized and absolute");
  }
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of input.stdin) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      size += bytes.byteLength;
      if (size > 64 * 1024) throw new AgentMcpProxyError("session hook input exceeds 64 KiB");
      chunks.push(bytes);
    }
    const event: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const sessionId =
      event !== null && typeof event === "object"
        ? (event as Record<string, unknown>).session_id
        : undefined;
    if (typeof sessionId !== "string") {
      throw new AgentMcpProxyError("session hook input carries no session_id");
    }
    toolAttachmentMetadataV1("stdio-proxy", sessionId);
    if (input.providerClaim !== undefined) {
      const client = await readAgentMcpClientConfigV1(input.providerClaim.clientConfigPath);
      await providerSessionControlAtSocket(input.providerClaim.controlSocketPath, {
        action: "claim",
        attachmentId: input.providerClaim.attachmentId,
        credential: client.credential,
        provider: "claude",
        sessionId,
      });
    }
    const staged = `${keyPath}.${process.pid}.tmp`;
    await writeFile(staged, sessionId, { mode: 0o600, flag: "wx" });
    await rename(staged, keyPath);
  } catch (error) {
    await rm(keyPath, { force: true });
    throw error;
  }
}

function currentSessionKey(keyPath: string | undefined): string | undefined {
  if (keyPath === undefined) return undefined;
  try {
    return readFileSync(keyPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function readAgentMcpClientConfigV1(path: string): Promise<AgentMcpClientConfigV1> {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new AgentMcpProxyError("mcp-client descriptor path must be normalized and absolute");
  }
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || (await realpath(path)) !== path) {
    throw new AgentMcpProxyError("mcp-client descriptor must be one canonical regular file");
  }
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) {
    throw new AgentMcpProxyError("mcp-client descriptor has an unexpected owner");
  }
  const permissions = info.mode & 0o777;
  // Edge reports zero permission bits even after an owner-only 0600 write and chmod.
  // Only the verified browser image may use that representation; Node still requires 0600.
  if (
    process.platform !== "win32" &&
    permissions !== 0o600 &&
    !(permissions === 0 && readValidatedBrowserRuntimeProfile() !== undefined)
  ) {
    throw new AgentMcpProxyError("mcp-client descriptor must have mode 0600 and be owner-only");
  }
  if (info.size === 0 || info.size > 64 * 1024) {
    throw new AgentMcpProxyError("mcp-client descriptor size is invalid");
  }
  const source = await readFile(path, "utf8");
  let decoded: unknown;
  try {
    decoded = JSON.parse(source);
  } catch (error) {
    throw new AgentMcpProxyError("mcp-client descriptor is not JSON", { cause: error });
  }
  const config = ownAgentMcpClientConfigV1(decoded);
  if (source !== canonicalJson(config) && source !== `${canonicalJson(config)}\n`) {
    throw new AgentMcpProxyError("mcp-client descriptor must use canonical JSON");
  }
  return config;
}

class ProxySocketWriter {
  #tail: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(private readonly socket: Duplex) {}

  send(envelope: ProjectMcpSocketEnvelopeV1): Promise<void> {
    if (this.#closed || this.socket.destroyed) {
      return Promise.reject(new ProjectMcpProtocolError("agent socket is closed"));
    }
    const bytes = encodeProjectMcpSocketFrame(envelope);
    const write = this.#tail.then(
      () =>
        new Promise<void>((accept, reject) => {
          if (this.#closed || this.socket.destroyed) {
            reject(new ProjectMcpProtocolError("agent socket is closed"));
            return;
          }
          this.socket.write(bytes, (error) => (error ? reject(error) : accept()));
        }),
    );
    this.#tail = write.catch(() => undefined);
    return write;
  }

  async end(): Promise<void> {
    await this.#tail;
    if (!this.#closed && !this.socket.destroyed) this.socket.end();
  }

  close(): void {
    this.#closed = true;
  }
}

function writeComplete(output: Writable, bytes: string): Promise<void> {
  return new Promise((accept, reject) => {
    output.write(bytes, (error) => (error ? reject(error) : accept()));
  });
}

/**
 * Bridge newline MCP stdio to agent.sock. The one-use credential handshake stays
 * off stdout; JSON-RPC frames follow only after the grant is consumed.
 */
export async function runAgentMcpProxy(options: RunAgentMcpProxyOptions): Promise<void> {
  let pendingStdinError: Error | undefined;
  let forwardStdinError: ((error: Error) => void) | undefined;
  const captureStdinError = (error: Error): void => {
    if (forwardStdinError === undefined) pendingStdinError = error;
    else forwardStdinError(error);
  };
  options.stdin.on("error", captureStdinError);
  // An output destroyed while the descriptor is read or the socket connects (the in-process
  // transport's forced close) stops the proxy before the handshake consumes the grant. Its error
  // event comes later; until `fail` listens, it is only kept from being unhandled.
  const ignoreStartupError = (): void => undefined;
  options.stdout.on("error", ignoreStartupError);
  const stoppedDuringStartup = (): Error | undefined =>
    options.stdout.errored ??
    (options.stdout.destroyed
      ? new AgentMcpProxyError("stdout closed before the handshake")
      : undefined);
  const start = async () => {
    const config = await readAgentMcpClientConfigV1(options.configPath);
    const ownerEpoch =
      config.invocationOwner === "proxy-owned"
        ? ownAgentToolOwnerEpoch(options.ownerEpoch ?? mintAgentToolOwnerEpoch())
        : undefined;
    const beforeConnect = stoppedDuringStartup();
    if (beforeConnect !== undefined) throw beforeConnect;
    const socket = await (options.channel ?? nodeDuplexChannel).connect(config.socketPath);
    const afterConnect = stoppedDuringStartup();
    if (afterConnect !== undefined) {
      socket.destroy();
      throw afterConnect;
    }
    return { config, ownerEpoch, socket };
  };
  let started: Awaited<ReturnType<typeof start>>;
  try {
    started = await start();
  } catch (error) {
    // A failed start leaves no listener of the proxy's on the caller's streams.
    options.stdin.off("error", captureStdinError);
    throw error;
  } finally {
    options.stdout.off("error", ignoreStartupError);
  }
  const { config, ownerEpoch, socket } = started;
  const decoder = new ProjectMcpFrameDecoder();
  const writer = new ProxySocketWriter(socket);
  let accepted = false;
  let settled = false;
  let stdinTerminal = false;
  let stdinEnded = false;
  let handshakeBuffer: Buffer = Buffer.alloc(0);
  let lineBuffer: Buffer = Buffer.alloc(0);
  let inbound = Promise.resolve();
  let outbound = Promise.resolve();
  const outstandingRequests = new Map<string, OutstandingProxyRequest>();
  /** Invocation ids of retained target mutations forwarded and not yet answered. */
  const runningRecoveries = new Set<string>();
  let nextOccurrence = 0n;
  let queuedStdinBytes = 0;

  const hasForwardedMutation = (): boolean =>
    [...outstandingRequests.values()].some((request) => request.mutation && request.forwarded);

  let acceptHandshake!: () => void;
  let rejectHandshake!: (error: Error) => void;
  const handshake = new Promise<void>((accept, reject) => {
    acceptHandshake = accept;
    rejectHandshake = reject;
  });
  let acceptDone!: () => void;
  let rejectDone!: (error: Error) => void;
  const done = new Promise<void>((accept, reject) => {
    acceptDone = accept;
    rejectDone = reject;
  });

  const fail = (error: unknown): void => {
    if (settled) return;
    settled = true;
    const rawFailure = error instanceof Error ? error : new Error(String(error));
    const failure =
      accepted &&
      hasForwardedMutation() &&
      !(
        rawFailure instanceof AgentMcpProxyError &&
        rawFailure.code === "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN"
      )
        ? invocationOutcomeUnknown(
            `transport failed with an outstanding tool invocation: ${rawFailure.message}`,
          )
        : rawFailure;
    rejectHandshake(failure);
    if (accepted) rejectDone(failure);
    else acceptDone();
    writer.close();
    socket.destroy();
  };
  options.stdout.on("error", fail);

  const handleInbound = async (
    envelope: ProjectMcpSocketEnvelopeV1,
    retirement: ResponseRetirement | undefined,
  ): Promise<void> => {
    if (!accepted) {
      throw new AgentMcpProxyError("MCP frames arrived before handshake succeeded");
    }
    // Settled before the model can see the result, as the Pi bridge does.
    const recovery = retirement?.request.recovery;
    if (recovery !== undefined) {
      await settleProxyRecoveryCall(recovery, envelope.message);
      if (recovery.targetMutation && recovery.record !== undefined)
        runningRecoveries.delete(recovery.record.invocationId);
    }
    const line = `${JSON.stringify(envelope.message)}\n`;
    await writeComplete(options.stdout, line);
    if (
      retirement !== undefined &&
      retirement.request.forwarded &&
      outstandingRequests.get(retirement.requestId) === retirement.request
    ) {
      outstandingRequests.delete(retirement.requestId);
      if (stdinEnded && outstandingRequests.size === 0) await writer.end();
    }
  };

  const completeHandshake = (bytes: Buffer): Buffer => {
    const newline = bytes.indexOf(0x0a);
    if (newline < 0) {
      if (bytes.byteLength > PROJECT_CONTROL_MAX_FRAME_BYTES) {
        throw new AgentMcpProxyError("handshake reply exceeds 64 KiB");
      }
      return Buffer.from(bytes);
    }
    const reply = decodeProjectAgentHandshakeReply(bytes.subarray(0, newline + 1));
    if (!reply.ok) {
      const reason = reply.error.reason;
      throw new AgentMcpProxyError(`agent handshake refused (${reply.error.code}:${reason})`);
    }
    accepted = true;
    acceptHandshake();
    return Buffer.from(bytes.subarray(newline + 1));
  };

  socket.on("data", (chunk: Buffer) => {
    if (!accepted) {
      handshakeBuffer = Buffer.from(Buffer.concat([handshakeBuffer, chunk]));
      try {
        handshakeBuffer = completeHandshake(handshakeBuffer);
      } catch (error) {
        fail(error);
        return;
      }
      if (!accepted || handshakeBuffer.byteLength === 0) return;
      chunk = handshakeBuffer;
      handshakeBuffer = Buffer.alloc(0);
    }
    let frames: ProjectMcpSocketEnvelopeV1[];
    try {
      frames = decoder.push(chunk);
    } catch (error) {
      fail(error);
      return;
    }
    for (const frame of frames) {
      let retirement: ResponseRetirement | undefined;
      if ("id" in frame.message && !("method" in frame.message)) {
        const requestId = JSON.stringify(frame.message.id);
        const request = outstandingRequests.get(requestId);
        if (request?.forwarded === true) retirement = Object.freeze({ requestId, request });
      }
      inbound = inbound.then(() => handleInbound(frame, retirement));
    }
    inbound.catch(fail);
  });
  socket.on("end", () => {
    inbound = inbound.then(() => {
      if (!accepted) completeHandshake(handshakeBuffer);
      decoder.finish();
    });
    inbound.catch(fail);
  });
  socket.on("error", fail);
  socket.on("close", () => {
    writer.close();
    inbound
      .then(() => {
        if (settled) return;
        settled = true;
        if (!accepted) {
          const error = new AgentMcpProxyError("agent socket closed before handshake");
          rejectHandshake(error);
          acceptDone();
        } else {
          if (hasForwardedMutation()) {
            rejectDone(
              invocationOutcomeUnknown(
                "agent connection closed with an outstanding tool invocation; automatic retry is forbidden",
              ),
            );
          } else {
            acceptDone();
          }
        }
      })
      .catch(fail);
  });

  socket.write(Buffer.from(encodeProjectAgentHandshake(config.credential)));
  await handshake;

  const finishInput = (error?: Error): void => {
    if (stdinTerminal) return;
    stdinTerminal = true;
    if (error !== undefined) {
      fail(error);
      return;
    }
    if (lineBuffer.length !== 0) {
      fail(new AgentMcpProxyError("incomplete MCP JSON line at stdin end"));
      return;
    }
    stdinEnded = true;
    outbound
      .then(async () => {
        if (outstandingRequests.size === 0) await writer.end();
      })
      .catch(fail);
  };

  const consumeLine = (line: Buffer): void => {
    if (line.length === 0) return;
    let value: unknown;
    try {
      value = JSON.parse(line.toString("utf8"));
    } catch (error) {
      throw new AgentMcpProxyError("stdin line is not JSON", { cause: error });
    }
    const parsed = JSONRPCMessageSchema.safeParse(value);
    if (!parsed.success) {
      throw new AgentMcpProxyError("stdin line is not an MCP JSON-RPC message", {
        cause: parsed.error,
      });
    }
    let message: JSONRPCMessage = parsed.data;
    let outstandingRequest: OutstandingProxyRequest | undefined;
    let requestKey: string | undefined;
    let recovery: ProxyRecoveryCall | undefined;
    if ("method" in message && "id" in message) {
      const requestId = JSON.stringify(message.id);
      const canonicalMethodParams = canonicalJson({
        method: message.method,
        ...(message.params === undefined ? {} : { params: message.params }),
      });
      const outstanding = outstandingRequests.get(requestId);
      if (outstanding !== undefined) {
        if (outstanding.canonicalMethodParams === canonicalMethodParams) return;
        if (outstanding.mutation && outstanding.forwarded) {
          throw invocationOutcomeUnknown(
            "an outstanding mutation's JSON-RPC id was reused with changed method or params",
          );
        }
        throw invocationContextRefusal(
          "duplicate",
          "an outstanding JSON-RPC id was reused with changed method or params",
        );
      }
      let mutation = false;
      if (message.method === "tools/call") {
        const params = message.params;
        if (params === null || typeof params !== "object" || Array.isArray(params)) {
          throw invocationContextRefusal("malformed", "tools/call params are invalid");
        }
        // A held question keeps no recovery identity: a template form's create is unnamed, and a
        // cancelled one ends the form it made. Cancelling it suppresses the SDK response, so the
        // proxy may retire its receipt without losing authoring evidence.
        const toolName = (params as Record<string, unknown>).name;
        mutation = typeof toolName !== "string" || !HELD_QUESTION_TOOL_NAMES_V1.has(toolName);
        const metadata = (params as Record<string, unknown>)._meta;
        const metadataRecord =
          metadata === undefined
            ? undefined
            : metadata !== null && typeof metadata === "object" && !Array.isArray(metadata)
              ? (metadata as Record<string, unknown>)
              : undefined;
        const hasInvocation =
          metadataRecord !== undefined &&
          Object.hasOwn(metadataRecord, TOOL_INVOCATION_METADATA_KEY_V1);
        if (config.invocationOwner === "forwarded") {
          if (!hasInvocation) {
            throw invocationContextRefusal(
              metadata === undefined ? "missing" : "malformed",
              "forwarded mode requires one valid Karst invocation metadata value",
            );
          }
          try {
            ownToolInvocationMetadataV1(metadataRecord![TOOL_INVOCATION_METADATA_KEY_V1]);
          } catch (error) {
            throw invocationContextRefusal(
              "malformed",
              error instanceof Error ? error.message : "forwarded invocation metadata is invalid",
            );
          }
        } else {
          if (metadata !== undefined && metadataRecord === undefined) {
            throw invocationContextRefusal("malformed", "MCP request metadata is invalid");
          }
          if (hasInvocation) {
            throw invocationContextRefusal(
              "tampered",
              "proxy-owned mode refuses upstream Karst invocation metadata",
            );
          }
          if (
            metadataRecord !== undefined &&
            Object.hasOwn(metadataRecord, TOOL_ATTACHMENT_METADATA_KEY_V1)
          ) {
            throw invocationContextRefusal(
              "tampered",
              "proxy-owned mode refuses upstream Karst attachment metadata",
            );
          }
          // Row ids and step outcomes are a replay's, which only Karst's own Pi sends (forwarded
          // mode): a client here would choose the ids of the rows it creates, or which steps of
          // its act the page answers without running.
          if (
            metadataRecord !== undefined &&
            (Object.hasOwn(metadataRecord, TOOL_REPLAY_ROW_IDS_METADATA_KEY_V1) ||
              Object.hasOwn(metadataRecord, TOOL_REPLAY_STEP_OUTCOMES_METADATA_KEY_V1))
          ) {
            throw invocationContextRefusal(
              "tampered",
              "proxy-owned mode refuses upstream replay metadata",
            );
          }
          if (nextOccurrence > (1n << 64n) - 1n) {
            throw invocationContextRefusal(
              "malformed",
              "proxy-owned request occurrence overflowed uint64",
            );
          }
          const occurrence = nextOccurrence;
          nextOccurrence += 1n;
          const invocationId = deriveStdioToolInvocationId(ownerEpoch!, occurrence);
          // This transport carries no conversation identity of its own:
          // the key is whatever the client's session hook last published,
          // read per request because `/clear` and resume change the
          // conversation inside one proxy process. With no published key
          // the declaration stays keyless, so a draft-bearing host
          // refuses it by name (KST_CONVERSATION_KEY_MISSING) instead of guessing.
          const attachment = sessionAttachment(config.sessionKeyPath);
          recovery = proxyRecoveryCall(
            config.sourceRecoveryRecordPath,
            attachment.key,
            toolName,
            (params as Record<string, unknown>).arguments,
            invocationId,
          );
          message = Object.freeze({
            ...message,
            params: Object.freeze({
              ...params,
              _meta: Object.freeze({
                ...metadataRecord,
                ...toolInvocationMetadataV1(invocationId),
                ...attachment.metadata,
              }),
            }),
          }) as JSONRPCMessage;
        }
      }
      outstandingRequest = {
        canonicalMethodParams,
        mutation,
        ...(recovery === undefined ? {} : { recovery }),
        forwarded: false,
      };
      outstandingRequests.set(requestId, outstandingRequest);
      requestKey = requestId;
    }
    if ("method" in message && message.method === "notifications/cancelled") {
      const id = message.params?.requestId;
      if (typeof id === "string" || typeof id === "number") {
        const key = JSON.stringify(id);
        const pending = outstandingRequests.get(key);
        // Cancellation promises no response. Authored mutations stay outstanding until their
        // response arrives, preserving the existing outcome-unknown diagnostic on disconnect.
        if (pending !== undefined && !pending.mutation) outstandingRequests.delete(key);
      }
    }
    queuedStdinBytes += line.length;
    if (queuedStdinBytes > PROJECT_MCP_MAX_FRAME_BYTES) {
      throw new AgentMcpProxyError("queued stdin MCP messages exceed frame limit");
    }
    outbound = outbound.then(async () => {
      if (outstandingRequest?.recovery !== undefined) {
        const prepared = await prepareProxyRecoveryCall(
          outstandingRequest.recovery,
          message,
          runningRecoveries,
        );
        if ("refusal" in prepared) {
          // Refused before it reached the host: nothing ran, so the request retires here.
          outstandingRequests.delete(requestKey!);
          queuedStdinBytes -= line.length;
          await writeComplete(
            options.stdout,
            `${JSON.stringify(proxyToolRefusal((message as { id: string | number }).id, prepared.refusal))}\n`,
          );
          if (stdinEnded && outstandingRequests.size === 0) await writer.end();
          return;
        }
        message = prepared.send;
      }
      if (outstandingRequest !== undefined) outstandingRequest.forwarded = true;
      await writer.send({ revision: 1, kind: "jsonrpc", message });
      queuedStdinBytes -= line.length;
    });
    outbound.catch(fail);
  };

  options.stdin.on("data", (chunk: Buffer | string) => {
    if (stdinTerminal) return;
    lineBuffer = Buffer.concat([lineBuffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    if (lineBuffer.length > PROJECT_MCP_MAX_FRAME_BYTES) {
      fail(new AgentMcpProxyError("stdin MCP line exceeds frame limit"));
      return;
    }
    for (;;) {
      const newline = lineBuffer.indexOf(0x0a);
      if (newline < 0) break;
      const line = lineBuffer.subarray(0, newline);
      lineBuffer = lineBuffer.subarray(newline + 1);
      try {
        consumeLine(line);
      } catch (error) {
        fail(error);
        return;
      }
    }
  });
  options.stdin.once("end", () => finishInput());
  options.stdin.once("close", () => finishInput());
  forwardStdinError = (error) => finishInput(error);
  if (pendingStdinError !== undefined) finishInput(pendingStdinError);
  else if (options.stdin.readableEnded || options.stdin.destroyed) finishInput();

  return done;
}

/** How long `close` waits for the proxy to finish, as the SDK's stdio transport waits for its exit. */
const IN_PROCESS_PROXY_CLOSE_GRACE_MS = 2_000;

/**
 * The agent MCP proxy in the client's own process: an MCP client transport whose stdin and stdout
 * are in-memory streams into `runAgentMcpProxy`, so a client reaches agent.sock under every proxy
 * rule (descriptor checks, handshake, framing, invocation-context and outcome-unknown refusals)
 * without a proxy process. It behaves as `StdioClientTransport` over the proxy process did:
 * the proxy's end closes the transport, and its failure goes to this process's stderr, as the
 * proxy process wrote it to its own. `close` ends the proxy's input; a proxy still waiting on
 * answers after the grace period loses its connection, as the stdio transport kills it.
 */
export class InProcessAgentMcpProxyTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  readonly #configPath: string;
  readonly #input = new PassThrough();
  readonly #output = new PassThrough();
  readonly #buffer = new ReadBuffer();
  #done: Promise<void> | undefined;
  #forced = false;

  constructor(configPath: string) {
    this.#configPath = configPath;
    // The proxy's own listener reports a forced close's error; this one keeps it from being
    // unhandled once the proxy has ended.
    this.#output.on("error", () => undefined);
  }

  start(): Promise<void> {
    if (this.#done !== undefined) throw new Error("agent MCP proxy transport already started");
    this.#output.on("data", (chunk: Buffer) => {
      this.#buffer.append(chunk);
      for (;;) {
        try {
          const message = this.#buffer.readMessage();
          if (message === null) break;
          this.onmessage?.(message);
        } catch (error) {
          this.onerror?.(error as Error);
        }
      }
    });
    this.#done = runAgentMcpProxy({
      configPath: this.#configPath,
      stdin: this.#input,
      stdout: this.#output,
    })
      .catch((error: unknown) => {
        if (this.#forced) return;
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      })
      .finally(() => {
        this.#buffer.clear();
        this.onclose?.();
      });
    return Promise.resolve();
  }

  send(message: JSONRPCMessage): Promise<void> {
    if (this.#done === undefined || this.#input.writableEnded) {
      return Promise.reject(new Error("Not connected"));
    }
    return new Promise((accept) => {
      if (this.#input.write(serializeMessage(message))) accept();
      else this.#input.once("drain", accept);
    });
  }

  async close(): Promise<void> {
    const done = this.#done;
    if (done === undefined || this.#input.writableEnded) return;
    this.#input.end();
    let timer: NodeJS.Timeout | undefined;
    const finished = await Promise.race([
      done.then(() => true),
      new Promise<false>((accept) => {
        timer = setTimeout(() => accept(false), IN_PROCESS_PROXY_CLOSE_GRACE_MS);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
    if (finished) return;
    this.#forced = true;
    this.#output.destroy(new AgentMcpProxyError("transport closed"));
  }
}

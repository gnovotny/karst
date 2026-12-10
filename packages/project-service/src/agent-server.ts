import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type { ProtocolHost } from "@karst/authoring-surface/final-protocol-host";
import type { McpCodedToolRefusal } from "@karst/authoring-surface/mcp-server-for-surface";
import type { ConversationPresetId } from "./conversation-policy.js";
import { type ToolSurface } from "@karst/authoring-surface/final-authoring-surface";
import {
  extractMcpToolInvocationContextV1,
  type ToolInvocationContextV1,
} from "@karst/authoring-surface/tool-invocation-context-v1";
import { unavailableSourceTargetToolHostV1 } from "./source-target-tool-host.js";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";
import {
  SOURCE_TARGET_PREVIEW_NOTIFICATION_V1,
  type SourceTargetPreviewEventV1,
} from "./source-target-previews.js";
import { SOURCE_PREVIEW_TOOL_NAMES_V1 } from "./source-preview-tools.js";
import {
  PROJECT_CONTROL_MAX_FRAME_BYTES,
  decodeProjectAgentHandshake,
  encodeProjectAgentHandshakeReply,
  errorProjectAgentHandshake,
  protocolErrorProjectAgentHandshake,
  successProjectAgentHandshake,
  type ProjectAgentHandshakeReply,
} from "./control-protocol.js";
import {
  isProjectServiceDiagnosticError,
  type AgentAttachmentRefusalReason,
  type ProjectServiceDiagnosticError,
  type ControlProtocolFailureReason,
} from "./diagnostics.js";
import type { AgentAttachmentRegistry, BoundAgentAttachment } from "./attachment.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import { startPublishedProjectChannel, type RunningProjectChannel } from "./published-channel.js";
import {
  PROJECT_MCP_MAX_FRAME_BYTES,
  ProjectMcpFrameDecoder,
  ProjectMcpProtocolError,
  type ProjectMcpSocketEnvelopeV1,
} from "./mcp-framing.js";
import { loadMcpServerModule } from "./mcp-server-module.js";
import { SocketFrameWriter, SocketMcpTransport, type ProjectMcpFrameWriter } from "./mcp-socket.js";
import { type ControlServerDependencies } from "./unix-socket.js";
import type { FinalProjectAuthoringRuntime } from "./session-composition.js";
import type { ReprintRequestV1, ReprintResultV1 } from "@karst/authoring-surface/reprint-contract";

/** One attachment's reprint, bound to that attachment's invocation-engine identity. */
export type ProjectReprintPortV1 = (request: ReprintRequestV1) => Promise<ReprintResultV1>;

export type ProjectAgentAttachmentPortsV1 = Readonly<{
  reprint: ProjectReprintPortV1 | undefined;
}>;

export type RunningAgentServer = RunningProjectChannel;

function attachmentReason(error: ProjectServiceDiagnosticError): AgentAttachmentRefusalReason {
  if (
    error.code === "KST_AGENT_ATTACHMENT_REFUSED" &&
    error.repair.id === "release-or-wait-for-agent-attachment"
  ) {
    return error.repair.params.reason;
  }
  return "invalid-credential";
}

function protocolReason(
  error: ProjectServiceDiagnosticError,
): ControlProtocolFailureReason | undefined {
  if (
    error.code !== "KST_CONTROL_PROTOCOL_INVALID" ||
    error.repair.id !== "report-system-fault" ||
    !("reason" in error.repair.params)
  )
    return undefined;
  return error.repair.params.reason as ControlProtocolFailureReason;
}

/** KST_TOOL_OUTSIDE_CONVERSATION_GRANT: a tool outside the conversation's grant, whatever its preset. */
function conversationToolNotGranted(
  toolName: string,
  preset: ConversationPresetId,
): McpCodedToolRefusal {
  return Object.freeze({
    reason: "KST_TOOL_OUTSIDE_CONVERSATION_GRANT",
    fault: "user",
    repair: Object.freeze({
      id: "use-conversation-tools",
      params: Object.freeze({ tool: toolName.slice(0, 128), preset }),
    }),
  });
}

function missingFinalHost(): never {
  throw new Error(
    "KST_AGENT_ATTACHMENT_REFUSED: operation requires an accepted final project host",
  );
}

const liveReprintPort = new AsyncLocalStorage<ProjectReprintPortV1 | undefined>();

/**
 * Final ProtocolHost. Inspection uses the retained host/history facts and each
 * mutation is bound to its attached invocation-engine identity.
 */
export function createProjectServiceProtocolHost(input: {
  readonly history?: ProtocolHost["history"];
  readonly runtime: FinalProjectAuthoringRuntime | undefined;
  readonly sourceTargetHost?: SourceTargetToolHostV1;
  readonly acceptedSource: ProtocolHost["acceptedSource"];
  /** Browser attachment ports are captured by this host, including absent ports. */
  readonly attachmentPorts?: ProjectAgentAttachmentPortsV1;
  readonly cleanupDatabase?: ProtocolHost["cleanupDatabase"];
  /** The data tools, against the active saved revision's collections. */
  readonly dataRead?: ProtocolHost["dataRead"];
  readonly dataSchema?: ProtocolHost["dataSchema"];
  readonly dataCreate?: ProtocolHost["dataCreate"];
  /** data_remove, on the database cleanup hold. */
  readonly dataRemove?: ProtocolHost["dataRemove"];
  /** data_update, on the database cleanup hold. */
  readonly dataUpdate?: ProtocolHost["dataUpdate"];
  readonly dependencyChange?: ProtocolHost["dependencyChange"];
  /** Program ingress; composition-level, each request carries its attachment. */
  readonly programs?: ProtocolHost["programs"];
  /** `attach_program`; composition-level. */
  readonly attachedPrograms?: ProtocolHost["attachedPrograms"];
  /** `bash`'s `curl` in the browser runtime; absent natively. */
  readonly agentFetch?: ProtocolHost["agentFetch"];
  /** `photo_search` and `photo_use`; present when the composition has photo search. */
  readonly photoTools?: ProtocolHost["photoTools"];
}): ProtocolHost {
  const runtime = input.runtime;
  const selectedReprintPort = () =>
    input.attachmentPorts === undefined
      ? liveReprintPort.getStore()
      : input.attachmentPorts.reprint;
  return Object.freeze({
    ...(input.sourceTargetHost === undefined && runtime !== undefined
      ? {}
      : {
          sourceTargetHost: input.sourceTargetHost ?? unavailableSourceTargetToolHostV1(),
        }),
    ...(input.history === undefined ? {} : { history: input.history }),
    ...(input.acceptedSource === undefined ? {} : { acceptedSource: input.acceptedSource }),
    ...(input.cleanupDatabase === undefined ? {} : { cleanupDatabase: input.cleanupDatabase }),
    ...(input.dataRead === undefined ? {} : { dataRead: input.dataRead }),
    ...(input.dataSchema === undefined ? {} : { dataSchema: input.dataSchema }),
    ...(input.dataCreate === undefined ? {} : { dataCreate: input.dataCreate }),
    ...(input.dataRemove === undefined ? {} : { dataRemove: input.dataRemove }),
    ...(input.dataUpdate === undefined ? {} : { dataUpdate: input.dataUpdate }),
    ...(input.dependencyChange === undefined ? {} : { dependencyChange: input.dependencyChange }),
    ...(input.programs === undefined ? {} : { programs: input.programs }),
    ...(input.attachedPrograms === undefined ? {} : { attachedPrograms: input.attachedPrograms }),
    ...(input.agentFetch === undefined ? {} : { agentFetch: input.agentFetch }),
    ...(input.photoTools === undefined ? {} : { photoTools: input.photoTools }),
    reprint(request: ReprintRequestV1): Promise<ReprintResultV1> {
      const selected = selectedReprintPort();
      if (selected === undefined) return missingFinalHost();
      return selected(request);
    },
  });
}

function createFencedSurface(
  inner: ToolSurface,
  fence: { readonly begin: () => boolean; readonly end: () => void },
  ports: ProjectAgentAttachmentPortsV1,
  browserBound: boolean,
): ToolSurface {
  return Object.freeze({
    specs: inner.specs,
    has: inner.has,
    async call(
      name: string,
      args: Record<string, unknown>,
      context: ToolInvocationContextV1,
      signal?: AbortSignal,
    ): Promise<unknown> {
      if (!fence.begin())
        throw new Error("KST_AGENT_ATTACHMENT_REFUSED: no live mutable-agent attachment");
      try {
        // The attachment fence spans the call. Exact host/coordinator operations
        // own their FIFO independently, so a held call retains no mutation lock
        // while it waits for later control authority.
        if (browserBound) return await inner.call(name, args, context, signal);
        return await liveReprintPort.run(ports.reprint, () =>
          inner.call(name, args, context, signal),
        );
      } finally {
        fence.end();
      }
    },
  });
}

type StartAgentServerInput = {
  readonly project: ValidatedProjectRoot;
  readonly dependencies: ControlServerDependencies;
  readonly browserProfile?: BrowserRuntimeProfile;
  readonly attachment: AgentAttachmentRegistry;
  /** Called with the released binding only when a disconnect actually released a live attachment. */
  readonly onDisconnect: (bound: BoundAgentAttachment) => void | Promise<void>;
  /** Startup-retained surface; the transport never composes a tool roster. */
  readonly surface: ToolSurface;
  /**
   * Every attachment's surface: the grant of the conversation binding it was granted under, bound
   * server-side with the attachment's mutation ports whatever the provider was told.
   * Absent, a development attachment outside the browser profile gets
   * `surface`; any other attachment is refused.
   */
  /** The preset of the conversation an attachment was granted under; KST_TOOL_OUTSIDE_CONVERSATION_GRANT names it. Absent: development. */
  readonly conversationPreset?: (
    attachment: BoundAgentAttachment,
  ) => ConversationPresetId | undefined;
  readonly createAttachmentSurface?: (
    attachment: BoundAgentAttachment,
    ports: ProjectAgentAttachmentPortsV1,
  ) => ToolSurface;
  readonly createReprintPort?: (
    attachment: BoundAgentAttachment,
  ) => ProjectReprintPortV1 | undefined;
  readonly sourcePreview?: (
    bound: BoundAgentAttachment,
    context: ToolInvocationContextV1,
    event: SourceTargetPreviewEventV1,
  ) => Promise<void>;
  readonly createFrameWriter?: (socket: Duplex) => ProjectMcpFrameWriter;
};

export async function startAgentServer(input: StartAgentServerInput): Promise<RunningAgentServer> {
  const socketPath = join(input.project.socketsDirectory, "agent.sock");
  let stopping = false;
  const live = new Set<{ disconnect(): Promise<void>; closeSdk(): Promise<void> }>();
  const releaseTasks = new Set<Promise<void>>();
  const releaseFailures: unknown[] = [];
  const trackRelease = (release: Promise<void>): Promise<void> => {
    let tracked: Promise<void>;
    tracked = release
      .catch((error) => {
        releaseFailures.push(error);
        throw error;
      })
      .finally(() => {
        releaseTasks.delete(tracked);
      });
    releaseTasks.add(tracked);
    return tracked;
  };
  const retainedSurface = input.surface;

  const handle = (socket: Duplex): void => {
    if (stopping) {
      socket.destroy();
      return;
    }
    const chunks: Buffer[] = [];
    const queued: Buffer[] = [];
    let bytes = 0;
    let queuedBytes = 0;
    let handshakeDone = false;
    let handshakeSettled = false;
    let bound: BoundAgentAttachment | undefined;
    let releasePromise: Promise<void> | undefined;
    let connection: { disconnect(): Promise<void>; closeSdk(): Promise<void> } | undefined;
    let transport: SocketMcpTransport | undefined;
    let inbound = Promise.resolve();
    const decoder = new ProjectMcpFrameDecoder();

    const dieOnce = (): Promise<void> => {
      if (releasePromise !== undefined) return releasePromise;
      if (bound === undefined) return Promise.resolve();
      const incarnation = bound.incarnation;
      const releasedBound = bound;
      releasePromise = trackRelease(
        (async () => {
          if (await input.attachment.release(incarnation)) await input.onDisconnect(releasedBound);
        })(),
      );
      return releasePromise;
    };

    let handshakeReplied = false;
    const failHandshake = (reply: ProjectAgentHandshakeReply): void => {
      if (handshakeReplied || handshakeDone) return;
      handshakeReplied = true;
      handshakeSettled = true;
      if (stopping || socket.destroyed) {
        socket.destroy();
        return;
      }
      socket.end(encodeProjectAgentHandshakeReply(reply));
    };

    const fail = (error: unknown): void => {
      transport?.report(error);
      if (!socket.destroyed) socket.destroy();
    };

    const handleEnvelope = async (envelope: ProjectMcpSocketEnvelopeV1): Promise<void> => {
      if (transport === undefined) {
        throw new ProjectMcpProtocolError("MCP frames are invalid before handshake");
      }
      const message = envelope.message;
      if (
        "method" in message &&
        message.method === SOURCE_TARGET_PREVIEW_NOTIFICATION_V1 &&
        !("id" in message)
      ) {
        if (
          bound === undefined ||
          !input.attachment.isLive(bound) ||
          input.sourcePreview === undefined
        )
          return;
        const params = message.params as { event?: unknown; _meta?: unknown } | undefined;
        if (params === undefined || params.event === null || typeof params.event !== "object")
          return;
        const event = params.event as Record<string, unknown>;
        const phase = event.phase;
        if (phase === "start" && !SOURCE_PREVIEW_TOOL_NAMES_V1.has(String(event.toolName))) return;
        if (
          phase === "delta" &&
          (typeof event.delta !== "string" ||
            new TextEncoder().encode(event.delta).byteLength > 2 * 1024 * 1024)
        )
          return;
        if (!["start", "delta", "arguments-end", "settled", "cancel"].includes(String(phase)))
          return;
        const context = extractMcpToolInvocationContextV1(params._meta);
        await input.sourcePreview(bound, context, event as unknown as SourceTargetPreviewEventV1);
        return;
      }
      transport.receive(envelope.message);
    };

    const pushBytes = (chunk: Uint8Array): void => {
      let frames: ProjectMcpSocketEnvelopeV1[];
      try {
        frames = decoder.push(chunk);
      } catch (error) {
        fail(error);
        return;
      }
      for (const frame of frames) inbound = inbound.then(() => handleEnvelope(frame));
      inbound.catch(fail);
    };

    const completeHandshake = (): void => {
      if (stopping || handshakeSettled || handshakeDone || bytes === 0) return;
      handshakeSettled = true;
      const combined = Buffer.concat(chunks, bytes);
      const newline = combined.indexOf(0x0a);
      if (newline < 0) {
        failHandshake(errorProjectAgentHandshake("invalid-credential"));
        return;
      }
      queuedBytes = combined.byteLength - newline - 1;
      void (async () => {
        try {
          // The MCP SDK server (and its JSON Schema validator) loads on the first attachment, not at start.
          const { createMcpServerForSurface } = await loadMcpServerModule();
          const request = decodeProjectAgentHandshake(combined.subarray(0, newline + 1));
          const consumed = input.attachment.consume(request.credential);
          bound = Object.freeze({
            attachmentId: consumed.attachmentId,
            credential: consumed.credential,
            incarnation: consumed.incarnation,
          });
          const writer = input.createFrameWriter?.(socket) ?? new SocketFrameWriter(socket);
          const attachmentFence = {
            begin: () => bound !== undefined && input.attachment.beginWork(bound),
            end: () => {
              if (bound !== undefined) input.attachment.endWork(bound);
            },
          };
          const nextTransport = new SocketMcpTransport(
            socket,
            writer,
            () => {
              if (connection !== undefined) live.delete(connection);
            },
            attachmentFence,
          );
          const ports: ProjectAgentAttachmentPortsV1 = Object.freeze({
            reprint: input.createReprintPort?.(bound),
          });
          const browserBound = input.browserProfile !== undefined;
          if (input.createAttachmentSurface === undefined && browserBound) {
            throw new TypeError("agent attachment has no bound tool surface");
          }
          const surface = input.createAttachmentSurface?.(bound, ports) ?? retainedSurface;
          const preset = input.conversationPreset?.(bound) ?? "standard";
          const sdkServer = createMcpServerForSurface(
            createFencedSurface(surface, attachmentFence, ports, browserBound),
            {
              refuseUnknownTool: (name) => conversationToolNotGranted(name, preset),
            },
          );
          const nextConnection = {
            disconnect: async () => {
              if (!socket.destroyed) socket.destroy();
              nextTransport.disconnected();
              await dieOnce();
            },
            closeSdk: async () => {
              await sdkServer.close().catch(() => undefined);
            },
          };
          input.attachment.bindSocket(bound, () => {
            if (!socket.destroyed) socket.destroy();
          });
          await sdkServer.connect(nextTransport);
          if (stopping || socket.destroyed) {
            await nextConnection.disconnect();
            await nextConnection.closeSdk();
            return;
          }
          transport = nextTransport;
          connection = nextConnection;
          live.add(nextConnection);
          handshakeDone = true;
          handshakeReplied = true;
          socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
          const leftover = combined.subarray(newline + 1);
          if (leftover.byteLength > 0) pushBytes(leftover);
          for (const extra of queued.splice(0)) pushBytes(extra);
          queuedBytes = 0;
        } catch (error) {
          if (bound !== undefined) {
            await dieOnce().catch(() => undefined);
            bound = undefined;
          }
          if (isProjectServiceDiagnosticError(error)) {
            const protocol = protocolReason(error);
            if (protocol !== undefined) {
              failHandshake(protocolErrorProjectAgentHandshake(protocol));
              return;
            }
            failHandshake(errorProjectAgentHandshake(attachmentReason(error)));
            return;
          }
          failHandshake(errorProjectAgentHandshake("invalid-credential"));
        }
      })();
    };

    socket.on("data", (chunk: Buffer) => {
      if (stopping) return;
      if (!handshakeDone) {
        if (handshakeSettled) {
          queuedBytes += chunk.byteLength;
          if (queuedBytes > PROJECT_MCP_MAX_FRAME_BYTES + 4) {
            fail(new ProjectMcpProtocolError("queued transition bytes exceed the MCP frame limit"));
            return;
          }
          queued.push(chunk);
          return;
        }
        bytes += chunk.byteLength;
        if (bytes > PROJECT_CONTROL_MAX_FRAME_BYTES) {
          failHandshake(errorProjectAgentHandshake("invalid-credential"));
          return;
        }
        chunks.push(chunk);
        if (Buffer.concat(chunks, bytes).includes(0x0a)) completeHandshake();
        return;
      }
      pushBytes(chunk);
    });
    socket.on("end", () => {
      if (!handshakeDone) completeHandshake();
      inbound = inbound.then(() => {
        decoder.finish();
        if (transport === undefined) {
          if (!socket.destroyed) socket.end();
          return;
        }
        transport.markReadEnded();
      });
      inbound.catch(fail);
      void dieOnce().catch(fail);
    });
    socket.on("close", () => {
      transport?.disconnected();
      void dieOnce().catch(fail);
    });
    socket.on("error", (error) => {
      transport?.report(error);
      void dieOnce().catch((releaseError) => {
        transport?.report(
          new AggregateError([error, releaseError], "agent socket and writer handoff both failed"),
        );
      });
      socket.destroy();
    });
  };

  const running = await startPublishedProjectChannel({
    socketsDirectory: input.project.socketsDirectory,
    socketPath,
    privatePrefix: "a",
    dependencies: input.dependencies,
    browserProfile: input.browserProfile,
    onConnection: handle,
  });
  return Object.freeze({
    socketPath: running.socketPath,
    publicationIdentity: running.publicationIdentity,
    async close() {
      stopping = true;
      input.attachment.stop();
      const connections = [...live];
      await Promise.allSettled(connections.map((connection) => connection.disconnect()));
      await input.attachment.drainAndClear();
      for (const connection of connections) await connection.closeSdk();
      await running.close();
      await Promise.allSettled([...releaseTasks]);
      if (releaseFailures.length === 1) throw releaseFailures[0];
      if (releaseFailures.length > 1) {
        throw new AggregateError(releaseFailures, "agent writer handoff failed");
      }
    },
  });
}

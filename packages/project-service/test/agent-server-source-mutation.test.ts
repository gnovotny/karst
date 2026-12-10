import { createConnection } from "node:net";
import type { Duplex } from "node:stream";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { ToolSurface } from "@karst/authoring-surface/final-authoring-surface";
import { startAgentServer } from "../src/agent-server.js";
import { createAgentAttachmentRegistry } from "../src/attachment.js";
import { SOURCE_PREVIEW_TOOL_NAMES_V1 } from "../src/source-preview-tools.js";
import {
  SOURCE_TARGET_PREVIEW_NOTIFICATION_V1,
  type SourceTargetPreviewEventV1,
} from "../src/source-target-previews.js";
import {
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
  nodeControlFileSystem,
  nodeProjectEntropy,
  nodeProjectRootFileSystem,
  validateProjectRoot,
} from "../src/index.js";
import {
  encodeProjectMcpSocketFrame,
  ProjectMcpFrameDecoder,
  type ProjectMcpSocketEnvelopeV1,
} from "../src/mcp-framing.js";
import { nodeDuplexChannel } from "@karst/os/node";

const INVOCATION = `ati1_b3:${"1".repeat(32)}` as const;
const ACCEPTED_HEAD = Object.freeze({
  sessionId: "session",
  walEpoch: "epoch",
  seq: 0,
  projectId: `npr2_b3:${"0".repeat(32)}` as const,
});
const TOOL = "edit_fixture";

const roots: string[] = [];
const agents: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const agent of agents.splice(0).reverse()) {
    await agent.close().catch(() => undefined);
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempProject() {
  const root = await mkdtemp(join(tmpdir(), "karst-agent-source-"));
  roots.push(root);
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
    })}\n`,
  );
  return validateProjectRoot(root, nodeProjectRootFileSystem);
}

function readHandshakeReply(socket: Duplex, timeoutMs = 5_000) {
  return new Promise<ReturnType<typeof decodeProjectAgentHandshakeReply>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("agent handshake timed out"));
    }, timeoutMs);
    const onData = (chunk: Buffer): void => {
      chunks.push(chunk);
      const combined = Buffer.concat(chunks);
      const newline = combined.indexOf(0x0a);
      if (newline < 0 || settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off("data", onData);
      try {
        resolve(decodeProjectAgentHandshakeReply(combined.subarray(0, newline + 1)));
      } catch (error) {
        reject(error);
      }
    };
    socket.on("data", onData);
    socket.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function openAgent(path: string, credential: string) {
  const socket = createConnection(path);
  socket.setNoDelay(true);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  socket.write(encodeProjectAgentHandshake(credential));
  return { socket, reply: await readHandshakeReply(socket) };
}

function mcpSession(socket: Duplex) {
  const decoder = new ProjectMcpFrameDecoder();
  const frames: ProjectMcpSocketEnvelopeV1[] = [];
  const waiters: Array<(frame: ProjectMcpSocketEnvelopeV1) => void> = [];
  socket.on("data", (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) {
      const waiter = waiters.shift();
      if (waiter === undefined) frames.push(frame);
      else waiter(frame);
    }
  });
  return {
    send(message: JSONRPCMessage) {
      socket.write(encodeProjectMcpSocketFrame({ revision: 1, kind: "jsonrpc", message }));
    },
    receive(): Promise<ProjectMcpSocketEnvelopeV1> {
      const frame = frames.shift();
      if (frame !== undefined) return Promise.resolve(frame);
      return new Promise((accept, reject) => {
        let settled = false;
        const onFrame = (next: ProjectMcpSocketEnvelopeV1): void => {
          if (settled) return;
          settled = true;
          accept(next);
        };
        waiters.push(onFrame);
        socket.once("close", () => {
          if (settled) return;
          settled = true;
          const index = waiters.indexOf(onFrame);
          if (index >= 0) waiters.splice(index, 1);
          reject(new Error("socket closed before a frame arrived"));
        });
      });
    },
  };
}

async function initializeMcp(session: ReturnType<typeof mcpSession>) {
  const pending = session.receive();
  session.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "project-service-test", version: "0.0.0" },
    },
  });
  await pending;
  session.send({ jsonrpc: "2.0", method: "notifications/initialized" });
}

describe("agent server conversation grants", () => {
  it("refuses a tool the grant omits KST_TOOL_OUTSIDE_CONVERSATION_GRANT with the conversation's preset: await_program on a terminal attachment and in a program chat", async () => {
    const found = await tempProject();
    const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
    const presets = new Map<string, "standard" | "program">();
    const surface: ToolSurface = {
      specs: [{ name: TOOL, description: "fixture", inputSchema: { type: "object" } }],
      has: (name) => name === TOOL,
      call: async () => ({ fixture: true }),
    };
    const agent = await startAgentServer({
      project: found,
      dependencies: {
        fs: nodeControlFileSystem,
        channel: nodeDuplexChannel,
        randomToken: nodeProjectEntropy.randomToken,
      },
      attachment: registry,
      surface,
      onDisconnect: () => undefined,
      createAttachmentSurface: () => surface,
      conversationPreset: (bound) => presets.get(bound.attachmentId)!,
    });
    agents.push(agent);
    for (const preset of ["standard", "program"] as const) {
      const grant = registry.attach(ACCEPTED_HEAD);
      presets.set(grant.attachmentId, preset);
      const opened = await openAgent(agent.socketPath, grant.credential);
      expect(opened.reply.ok).toBe(true);
      const session = mcpSession(opened.socket);
      await initializeMcp(session);
      const listed = session.receive();
      session.send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      expect((await listed).message).toMatchObject({ result: { tools: [{ name: TOOL }] } });
      const pending = session.receive();
      session.send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "await_program",
          arguments: { programId: "report", result: "number" },
          _meta: { "io.karst/invocation": { revision: 1, id: INVOCATION } },
        },
      });
      const reply = await pending;
      if (!("result" in reply.message)) throw new Error("expected coded tool refusal");
      const result = reply.message.result as { isError: boolean; content: { text: string }[] };
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({
        reason: "KST_TOOL_OUTSIDE_CONVERSATION_GRANT",
        repair: { id: "use-conversation-tools", params: { tool: "await_program", preset } },
      });
      opened.socket.destroy();
    }
  });

  it("hands the coordinator each preview tool's stream and no start of another tool", async () => {
    const found = await tempProject();
    const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
    const surface: ToolSurface = {
      specs: [{ name: TOOL, description: "fixture", inputSchema: { type: "object" } }],
      has: (name) => name === TOOL,
      call: async () => ({ fixture: true }),
    };
    const received: Array<{ invocation: string; event: SourceTargetPreviewEventV1 }> = [];
    const agent = await startAgentServer({
      project: found,
      dependencies: {
        fs: nodeControlFileSystem,
        channel: nodeDuplexChannel,
        randomToken: nodeProjectEntropy.randomToken,
      },
      attachment: registry,
      surface,
      onDisconnect: () => undefined,
      createAttachmentSurface: () => surface,
      conversationPreset: () => "standard",
      sourcePreview: async (_bound, context, event) => {
        received.push({ invocation: context.invocationId, event });
      },
    });
    agents.push(agent);
    const opened = await openAgent(agent.socketPath, registry.attach(ACCEPTED_HEAD).credential);
    expect(opened.reply.ok).toBe(true);
    const session = mcpSession(opened.socket);
    await initializeMcp(session);
    const tools = [...SOURCE_PREVIEW_TOOL_NAMES_V1, "bash"];
    expect(tools.slice(0, -1).sort()).toEqual(["application_write", "apply_patch", "source_edit"]);
    const invocation = (name: string) =>
      `ati1_b3:${(tools.indexOf(name) + 2).toString().repeat(32)}`;
    const notify = (name: string, event: Record<string, unknown>) =>
      session.send({
        jsonrpc: "2.0",
        method: SOURCE_TARGET_PREVIEW_NOTIFICATION_V1,
        params: {
          event,
          _meta: { "io.karst/invocation": { revision: 1, id: invocation(name) } },
        },
      });
    for (const name of tools) {
      notify(name, { phase: "start", toolName: name });
      notify(name, { phase: "delta", delta: '{"operations":[' });
      notify(name, { phase: "arguments-end" });
      notify(name, { phase: name === "application_write" ? "cancel" : "settled" });
    }
    // Frames are handled in order, so the reply follows every notification before it.
    const listed = session.receive();
    session.send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    await listed;
    for (const name of SOURCE_PREVIEW_TOOL_NAMES_V1)
      expect(received.filter((row) => row.invocation === invocation(name))).toEqual(
        [
          { phase: "start", toolName: name },
          { phase: "delta", delta: '{"operations":[' },
          { phase: "arguments-end" },
          { phase: name === "application_write" ? "cancel" : "settled" },
        ].map((event) => ({ invocation: invocation(name), event })),
      );
    // Only `start` names the tool: the coordinator holds no call for the later events and drops them.
    expect(
      received.filter((row) => row.invocation === invocation("bash")).map((row) => row.event.phase),
    ).toEqual(["delta", "arguments-end", "settled"]);
    opened.socket.destroy();
  });

  it("attaches without loading the MCP server module again after warm-up", async () => {
    // Fresh module instances, so this case's load counter starts at zero.
    vi.resetModules();
    const loaded: number[] = [];
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    sink.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "project-service.mcp-server-module.loaded") loaded.push(amount);
      },
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const { startAgentServer: start } = await import("../src/agent-server.js");
      const { loadMcpServerModule } = await import("../src/mcp-server-module.js");
      const found = await tempProject();
      const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
      const surface: ToolSurface = {
        specs: [{ name: TOOL, description: "fixture", inputSchema: { type: "object" } }],
        has: (name) => name === TOOL,
        call: async () => ({ fixture: true }),
      };
      const agent = await start({
        project: found,
        dependencies: {
          fs: nodeControlFileSystem,
          channel: nodeDuplexChannel,
          randomToken: nodeProjectEntropy.randomToken,
        },
        attachment: registry,
        surface,
        onDisconnect: () => undefined,
        createAttachmentSurface: () => surface,
        conversationPreset: () => "standard",
      });
      agents.push(agent);
      expect(loaded).toEqual([]);
      await loadMcpServerModule();
      expect(loaded).toEqual([1]);
      for (let attachment = 0; attachment < 2; attachment += 1) {
        const opened = await openAgent(agent.socketPath, registry.attach(ACCEPTED_HEAD).credential);
        expect(opened.reply.ok).toBe(true);
        opened.socket.destroy();
      }
      expect(loaded).toEqual([1]);
    } finally {
      delete sink.__karstWorkSinkV1;
    }
  });
});

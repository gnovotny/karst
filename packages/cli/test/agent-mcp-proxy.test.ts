import { once } from "node:events";
import { appendFileSync, existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PROJECT_AGENT_PROTOCOL,
  PROJECT_AGENT_REVISION,
  encodeProjectAgentHandshakeReply,
  successProjectAgentHandshake,
} from "@karst/project-service";
import { errorProjectAgentHandshake } from "@karst/project-service/control-protocol";
import {
  ProjectMcpFrameDecoder,
  canonicalJson,
  encodeProjectMcpSocketFrame,
  type ProjectMcpSocketEnvelopeV1,
} from "@karst/project-service/mcp-framing";
import { piSourceRecoverySessionRecordPath } from "@karst/project-service/agent-provider";
import { jsonDomainMcpResultV1 } from "@karst/authoring-surface/authoring-results-v2";

import {
  InProcessAgentMcpProxyTransport,
  readAgentMcpClientConfigV1,
  recordAgentSessionKey,
  runAgentMcpProxy,
} from "../src/project/agent-mcp-proxy.js";
import { deriveStdioToolInvocationId } from "../src/project/agent-tool-invocation.js";

const OWNER_EPOCH = "00112233445566778899aabbccddeeff";
const INVOCATION_ID = "ati1_b3:0123456789abcdef0123456789abcdef";

function toolCall(id: number, patch: string, invocationId?: string): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name: "apply_patch",
      arguments: { patch },
      ...(invocationId === undefined
        ? {}
        : {
            _meta: {
              "io.karst/invocation": { revision: 1, id: invocationId },
            },
          }),
    },
  };
}

function listTools(id: number): Record<string, unknown> {
  return { jsonrpc: "2.0", id, method: "tools/list" };
}

const servers: Server[] = [];
const serverSockets = new Set<Socket>();
afterEach(async () => {
  for (const socket of serverSockets) socket.destroy();
  serverSockets.clear();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((accept) => {
          server.close(() => accept());
        }),
    ),
  );
});

const config = Object.freeze({
  socketPath: "/tmp/project/.karst/sockets/agent.sock",
  credential: "one-use-credential",
  invocationOwner: "forwarded" as const,
});

async function fixtureConfig(value: unknown = config, mode = 0o600): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-agent-mcp-proxy-"));
  await chmod(root, 0o700);
  const agent = join(root, "agent");
  await mkdir(agent, { mode: 0o700 });
  const path = join(agent, "mcp-client.json");
  await writeFile(path, `${canonicalJson(value)}\n`, { mode });
  await chmod(path, mode);
  return path;
}

async function socketServer(onConnect: (socket: Socket) => void): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "karst-agent-mcp-proxy-sock-"));
  const path = join(root, "agent.sock");
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    serverSockets.add(socket);
    socket.once("close", () => serverSockets.delete(socket));
    onConnect(socket);
  });
  servers.push(server);
  server.listen(path);
  await once(server, "listening");
  return path;
}

/**
 * A fake agent socket with the host's recovery contract: each invocation id runs once and records
 * its edit; `recover_write` answers from that record by the call's invocation id. A `bash` reply can
 * be dropped (the socket closes) or held until released.
 */
async function recoveryHost() {
  const root = await mkdtemp(join(tmpdir(), "karst-agent-mcp-proxy-recovery-"));
  const counter = join(root, "counter");
  await writeFile(counter, "");
  const target = { kind: "project" };
  const sourceRecoveryRecordPath = join(root, "source-mutation-recovery.json");
  const recordPath = `${piSourceRecoverySessionRecordPath(sourceRecoveryRecordPath, "conversation-a")}.source-target`;
  const edits = new Map<string, Record<string, unknown>>();
  const hostCalls: Array<{ name: string; invocationId: string; args: unknown }> = [];
  /** Whether the session's record was on disk when each `bash` frame arrived. */
  const recordAtBash: boolean[] = [];
  const control: { nextBash: "reply" | "drop" | "hold"; release?: () => void } = {
    nextBash: "reply",
  };
  let arrived: (() => void) | undefined;
  const socketPath = await socketServer((socket) => {
    const decoder = new ProjectMcpFrameDecoder();
    let handshake = Buffer.alloc(0);
    let accepted = false;
    socket.on("data", (chunk) => {
      if (!accepted) {
        handshake = Buffer.concat([handshake, chunk]);
        const newline = handshake.indexOf(0x0a);
        if (newline < 0) return;
        accepted = true;
        socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
        chunk = handshake.subarray(newline + 1);
      }
      for (const frame of decoder.push(chunk)) {
        const message = frame.message as unknown as {
          id: number;
          params: { name: string; arguments: unknown; _meta: Record<string, unknown> };
        };
        const { name, arguments: args, _meta } = message.params;
        const invocationId = (_meta["io.karst/invocation"] as { id: string }).id;
        hostCalls.push({ name, invocationId, args });
        const reply = (value: Record<string, unknown>) =>
          socket.write(
            encodeProjectMcpSocketFrame({
              revision: 1,
              kind: "jsonrpc",
              message: {
                jsonrpc: "2.0",
                id: message.id,
                result: { ...jsonDomainMcpResultV1(value) },
              },
            }),
          );
        if (name === "bash") {
          recordAtBash.push(existsSync(recordPath));
          appendFileSync(counter, "x\n");
          const edit = { status: "saved", target };
          edits.set(invocationId, edit);
          const mode = control.nextBash;
          control.nextBash = "reply";
          const value = { revision: 1, target, outcome: "ran", rows: [{ edit }] };
          if (mode === "drop") socket.destroy();
          else if (mode === "hold") control.release = () => reply(value);
          else reply(value);
        } else {
          const edit = edits.get(invocationId);
          reply({
            revision: 1,
            target,
            outcome: edit === undefined ? "unknown-invocation" : "recovered",
            result: edit ?? null,
          });
        }
        arrived?.();
      }
    });
    socket.on("end", () => socket.end());
  });
  // Each `karst agent` launch has its own directory, credential and session key file; the
  // record root is shared, so `--resume` into the same conversation finds the record.
  const launch = async (name: string, ownerEpoch: string) => {
    const directory = join(root, name);
    await mkdir(directory, { mode: 0o700 });
    const keyPath = join(directory, "claude-session-key");
    const configPath = join(directory, "mcp-client.json");
    await writeFile(
      configPath,
      `${canonicalJson({
        ...config,
        credential: `credential-${name}`,
        socketPath,
        invocationOwner: "proxy-owned",
        sessionKeyPath: keyPath,
        sourceRecoveryRecordPath,
      })}\n`,
      { mode: 0o600 },
    );
    await recordAgentSessionKey({
      keyPath,
      stdin: Readable.from([
        JSON.stringify({ session_id: "conversation-a", hook_event_name: "SessionStart" }),
      ]),
    });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const running = runAgentMcpProxy({ configPath, stdin, stdout, ownerEpoch });
    const waiters = new Map<number, (result: Record<string, unknown>) => void>();
    let buffered = "";
    stdout.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      for (let newline = buffered.indexOf("\n"); newline >= 0;) {
        const reply = JSON.parse(buffered.slice(0, newline)) as {
          id: number;
          result: Record<string, unknown>;
        };
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf("\n");
        waiters.get(reply.id)?.(reply.result);
      }
    });
    const call = (id: number, name: string, args: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((accept, reject) => {
        waiters.set(id, accept);
        running.catch(reject);
        stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })}\n`,
        );
      });
    return { running, stdin, call };
  };
  const hostReceived = async (count: number) => {
    while (hostCalls.length < count)
      await new Promise<void>((accept) => {
        arrived = accept;
      });
  };
  return {
    counter,
    target,
    recordPath,
    hostCalls,
    recordAtBash,
    control,
    launch,
    hostReceived,
    script: { script: `echo x >> ${counter}` },
  };
}

describe("agent MCP stdio proxy", () => {
  it("reads only an owner-only regular descriptor", async () => {
    expect(await readAgentMcpClientConfigV1(await fixtureConfig())).toEqual(config);
    await expect(readAgentMcpClientConfigV1(await fixtureConfig(config, 0o644))).rejects.toThrow(
      /0600|owner-only/i,
    );
    await expect(readAgentMcpClientConfigV1(await fixtureConfig(config, 0o000))).rejects.toThrow(
      /0600|owner-only/i,
    );
  });

  it.each(["await_program", "ask_questions", "apply_patch"])(
    "closes a cancelled %s without losing mutation outcome tracking",
    async (toolName) => {
      const seen: ProjectMcpSocketEnvelopeV1[] = [];
      let entered!: () => void;
      const asked = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const socketPath = await socketServer((socket) => {
        const decoder = new ProjectMcpFrameDecoder();
        let handshake = Buffer.alloc(0);
        let accepted = false;
        socket.on("data", (chunk) => {
          if (!accepted) {
            handshake = Buffer.concat([handshake, chunk]);
            const newline = handshake.indexOf(0x0a);
            if (newline < 0) return;
            accepted = true;
            socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
            chunk = handshake.subarray(newline + 1);
          }
          for (const frame of decoder.push(chunk)) {
            seen.push(frame);
            if ("method" in frame.message && frame.message.method === "tools/call") entered();
            if (
              toolName === "apply_patch" &&
              "method" in frame.message &&
              frame.message.method === "notifications/cancelled"
            )
              socket.end();
          }
        });
        socket.on("end", () => socket.end());
      });
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      stdout.resume();
      const running = runAgentMcpProxy({
        configPath: await fixtureConfig({ ...config, socketPath }),
        stdin,
        stdout,
      });
      stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: toolName, arguments: toolName === "await_program" ? { programId: "form", result: "number" } : toolName === "ask_questions" ? { questions: [{ question: "Q?" }] } : { patch: "one" }, _meta: { "io.karst/invocation": { revision: 1, id: INVOCATION_ID } } } })}\n`,
      );
      await asked;
      stdin.end(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } })}\n`,
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const completion =
          toolName !== "apply_patch"
            ? running
            : expect(running).rejects.toMatchObject({
                code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
              });
        await Promise.race([
          completion,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error("cancelled question prevented proxy close")),
              1000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      expect(
        seen.map((frame) => ("method" in frame.message ? frame.message.method : undefined)),
      ).toEqual(["tools/call", "notifications/cancelled"]);
    },
  );

  it("handshakes first and consumes the grant without writing control to stdout", async () => {
    const seen: Buffer[] = [];
    const socketPath = await socketServer((socket) => {
      socket.on("data", (chunk) => seen.push(chunk));
      socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
      socket.end();
    });
    const stdin = new PassThrough();
    stdin.end();
    const stdout = new PassThrough();
    let output = "";
    stdout.on("data", (chunk) => {
      output += chunk;
    });
    await runAgentMcpProxy({
      configPath: await fixtureConfig({ ...config, socketPath }),
      stdin,
      stdout,
    });
    expect(Buffer.concat(seen).toString("utf8")).toContain('"credential":"one-use-credential"');
    expect(output).toBe("");
  });

  it("wraps split newline-delimited MCP stdin JSON as ordered jsonrpc frames", async () => {
    const seen: ProjectMcpSocketEnvelopeV1[] = [];
    const socketPath = await socketServer((socket) => {
      const decoder = new ProjectMcpFrameDecoder();
      let handshake = Buffer.alloc(0);
      let accepted = false;
      socket.on("data", (chunk) => {
        if (!accepted) {
          handshake = Buffer.concat([handshake, chunk]);
          const newline = handshake.indexOf(0x0a);
          if (newline < 0) return;
          accepted = true;
          socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
          chunk = handshake.subarray(newline + 1);
          if (chunk.byteLength === 0) return;
        }
        for (const frame of decoder.push(chunk)) seen.push(frame);
        if (seen.length === 2) socket.end();
      });
    });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdout.resume();
    const running = runAgentMcpProxy({
      configPath: await fixtureConfig({ ...config, socketPath }),
      stdin,
      stdout,
    });
    stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n{"jsonrpc"');
    stdin.end(':"2.0","id":2,"method":"tools/list"}\n');
    await running;
    expect(seen.map((entry) => entry.message)).toEqual([
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]);
  });

  it("preserves Pi-owned invocation metadata unchanged in forwarded mode", async () => {
    const seen: ProjectMcpSocketEnvelopeV1[] = [];
    const socketPath = await socketServer((socket) => {
      const decoder = new ProjectMcpFrameDecoder();
      let handshake = Buffer.alloc(0);
      let accepted = false;
      socket.on("data", (chunk) => {
        if (!accepted) {
          handshake = Buffer.concat([handshake, chunk]);
          const newline = handshake.indexOf(0x0a);
          if (newline < 0) return;
          accepted = true;
          socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
          chunk = handshake.subarray(newline + 1);
        }
        for (const frame of decoder.push(chunk)) {
          seen.push(frame);
          const message = frame.message;
          if ("id" in message && "method" in message) {
            socket.write(
              encodeProjectMcpSocketFrame({
                revision: 1,
                kind: "jsonrpc",
                message: { jsonrpc: "2.0", id: message.id, result: { ok: true } },
              }),
            );
          }
        }
      });
      socket.on("end", () => socket.end());
    });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdout.resume();
    const running = runAgentMcpProxy({
      configPath: await fixtureConfig({ ...config, socketPath }),
      stdin,
      stdout,
    });
    const request = toolCall(1, "*** Begin Patch\n*** End Patch", INVOCATION_ID);
    stdin.end(`${JSON.stringify(request)}\n`);
    await running;
    expect(seen).toHaveLength(1);
    expect(seen[0]!.message).toEqual(request);
  });

  it("proxy-owned mode mints occurrences, suppresses an exact duplicate, and remints sequential id reuse", async () => {
    const seen: ProjectMcpSocketEnvelopeV1[] = [];
    let firstResponse!: () => void;
    const firstDelivered = new Promise<void>((accept) => {
      firstResponse = accept;
    });
    const socketPath = await socketServer((socket) => {
      const decoder = new ProjectMcpFrameDecoder();
      let handshake = Buffer.alloc(0);
      let accepted = false;
      socket.on("data", (chunk) => {
        if (!accepted) {
          handshake = Buffer.concat([handshake, chunk]);
          const newline = handshake.indexOf(0x0a);
          if (newline < 0) return;
          accepted = true;
          socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
          chunk = handshake.subarray(newline + 1);
        }
        for (const frame of decoder.push(chunk)) {
          seen.push(frame);
          const message = frame.message;
          if ("id" in message && "method" in message) {
            socket.write(
              encodeProjectMcpSocketFrame({
                revision: 1,
                kind: "jsonrpc",
                message: { jsonrpc: "2.0", id: message.id, result: { at: seen.length } },
              }),
            );
          }
        }
      });
      socket.on("end", () => socket.end());
    });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let responseLines = 0;
    stdout.on("data", () => {
      responseLines += 1;
      if (responseLines === 1) firstResponse();
    });
    const proxyOwned = { ...config, socketPath, invocationOwner: "proxy-owned" as const };
    const running = runAgentMcpProxy({
      configPath: await fixtureConfig(proxyOwned),
      stdin,
      stdout,
      ownerEpoch: OWNER_EPOCH,
    });
    const first = `${JSON.stringify(toolCall(1, "one"))}\n`;
    stdin.write(first);
    stdin.write(first);
    await firstDelivered;
    await new Promise<void>((accept) => setImmediate(accept));
    stdin.end(`${JSON.stringify(toolCall(1, "two"))}\n`);
    await running;
    expect(seen).toHaveLength(2);
    const ids = seen.map(
      (frame) =>
        (frame.message as { params: { _meta: Record<string, { id: string }> } }).params._meta[
          "io.karst/invocation"
        ]!.id,
    );
    expect(ids).toEqual([
      deriveStdioToolInvocationId(OWNER_EPOCH, 0n),
      deriveStdioToolInvocationId(OWNER_EPOCH, 1n),
    ]);
    // This transport has no conversation identity, so it declares itself
    // keyless. A draft-bearing host then refuses it by name (KST_CONVERSATION_KEY_MISSING) instead
    // of binding a draft to an id that dies with the process.
    expect(
      seen.map(
        (frame) =>
          (frame.message as { params: { _meta: Record<string, unknown> } }).params._meta[
            "io.karst/attachment"
          ],
      ),
    ).toEqual([
      { revision: 1, client: "stdio-proxy" },
      { revision: 1, client: "stdio-proxy" },
    ]);
  });

  it("declares the conversation its session hook last published, per request", async () => {
    const seen: ProjectMcpSocketEnvelopeV1[] = [];
    const socketPath = await socketServer((socket) => {
      const decoder = new ProjectMcpFrameDecoder();
      let handshake = Buffer.alloc(0);
      let accepted = false;
      socket.on("data", (chunk) => {
        if (!accepted) {
          handshake = Buffer.concat([handshake, chunk]);
          const newline = handshake.indexOf(0x0a);
          if (newline < 0) return;
          accepted = true;
          socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
          chunk = handshake.subarray(newline + 1);
        }
        for (const frame of decoder.push(chunk)) {
          seen.push(frame);
          const message = frame.message;
          if ("id" in message && "method" in message) {
            socket.write(
              encodeProjectMcpSocketFrame({
                revision: 1,
                kind: "jsonrpc",
                message: { jsonrpc: "2.0", id: message.id, result: {} },
              }),
            );
          }
        }
      });
      socket.on("end", () => socket.end());
    });
    const configPath = await fixtureConfig({
      ...config,
      socketPath,
      invocationOwner: "proxy-owned",
      sessionKeyPath: join(tmpdir(), "placeholder"),
    });
    const keyPath = join(dirname(configPath), "claude-session-key");
    await writeFile(
      configPath,
      `${canonicalJson({
        ...config,
        socketPath,
        invocationOwner: "proxy-owned",
        sessionKeyPath: keyPath,
      })}\n`,
      { mode: 0o600 },
    );
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let responses = 0;
    let wake: (() => void) | undefined;
    stdout.on("data", (chunk: Buffer) => {
      responses += chunk.toString("utf8").split("\n").length - 1;
      wake?.();
    });
    const call = async (id: number): Promise<void> => {
      stdin.write(`${JSON.stringify(toolCall(id, `edit ${id}`))}\n`);
      while (responses < id)
        await new Promise<void>((accept) => {
          wake = accept;
        });
    };
    const hook = (event: unknown) =>
      recordAgentSessionKey({ keyPath, stdin: Readable.from([JSON.stringify(event)]) });
    const running = runAgentMcpProxy({ configPath, stdin, stdout, ownerEpoch: OWNER_EPOCH });

    // Before any hook ran the proxy is keyless, so a draft host refuses it by name.
    await call(1);
    await hook({
      session_id: "conversation-a",
      hook_event_name: "SessionStart",
      source: "startup",
    });
    await call(2);
    // `/clear` starts another conversation inside the same proxy process.
    await hook({ session_id: "conversation-b", hook_event_name: "SessionStart", source: "clear" });
    await call(3);
    await hook({ session_id: "conversation-a", hook_event_name: "SessionStart", source: "resume" });
    await call(4);
    // A hook that cannot name the conversation leaves no key behind.
    await expect(hook({ hook_event_name: "SessionStart" })).rejects.toThrow(/session_id/);
    await call(5);
    stdin.end();
    await running;

    expect(
      seen.map(
        (frame) =>
          (frame.message as { params: { _meta: Record<string, unknown> } }).params._meta[
            "io.karst/attachment"
          ],
      ),
    ).toEqual([
      { revision: 1, client: "stdio-proxy" },
      { revision: 1, client: "stdio-proxy", key: "conversation-a" },
      { revision: 1, client: "stdio-proxy", key: "conversation-b" },
      { revision: 1, client: "stdio-proxy", key: "conversation-a" },
      { revision: 1, client: "stdio-proxy" },
    ]);
    expect(await readdir(dirname(configPath))).toEqual(["mcp-client.json"]);
  });

  it("refuses changed duplicate frames and upstream metadata in proxy-owned mode", async () => {
    const socketPath = await socketServer((socket) => {
      socket.once("data", () => {
        socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
      });
    });
    const forgedAttachment = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "apply_patch",
        arguments: { patch: "one" },
        _meta: { "io.karst/attachment": { revision: 1, client: "pi", key: "borrowed" } },
      },
    };
    const forgedRowIds = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "data_create",
        arguments: { collection: "notes", data: [{ title: "a" }] },
        _meta: { "io.karst/replay-row-ids": ["713c0d3d-7516-8f92-9839-4f02682160e5"] },
      },
    };
    const forgedStepOutcomes = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "app_act",
        arguments: { intent: "Open", snapshotId: "page_1", steps: [{ kind: "click", t: 1 }] },
        _meta: {
          "io.karst/replay-step-outcomes": [{ kind: "click", outcome: "target-covered" }],
        },
      },
    };
    for (const lines of [
      [toolCall(1, "one"), toolCall(1, "changed")],
      [toolCall(1, "one", INVOCATION_ID)],
      // A client cannot name its own attachment through this proxy: it would
      // let one conversation address another's working draft.
      [forgedAttachment],
      // Nor choose the ids of the rows it creates: only a replay's Pi sends them.
      [forgedRowIds],
      // Nor have the page skip a step as a replay does.
      [forgedStepOutcomes],
    ]) {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      stdout.resume();
      const running = runAgentMcpProxy({
        configPath: await fixtureConfig({
          ...config,
          socketPath,
          invocationOwner: "proxy-owned",
        }),
        stdin,
        stdout,
        ownerEpoch: OWNER_EPOCH,
      });
      stdin.end(`${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
      await expect(running).rejects.toMatchObject({ code: "KST_TOOL_INVOCATION_CONTEXT_INVALID" });
    }
  });

  it("owns a pending JSON-RPC id across methods and preserves mutation uncertainty", async () => {
    const seen: ProjectMcpSocketEnvelopeV1[] = [];
    let acceptFirst!: () => void;
    const firstForwarded = new Promise<void>((accept) => {
      acceptFirst = accept;
    });
    const socketPath = await socketServer((socket) => {
      const decoder = new ProjectMcpFrameDecoder();
      let handshake = Buffer.alloc(0);
      let accepted = false;
      socket.on("data", (chunk) => {
        if (!accepted) {
          handshake = Buffer.concat([handshake, chunk]);
          const newline = handshake.indexOf(0x0a);
          if (newline < 0) return;
          accepted = true;
          socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
          chunk = handshake.subarray(newline + 1);
        }
        for (const frame of decoder.push(chunk)) {
          seen.push(frame);
          acceptFirst();
        }
      });
    });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdout.resume();
    const running = runAgentMcpProxy({
      configPath: await fixtureConfig({
        ...config,
        socketPath,
        invocationOwner: "proxy-owned",
      }),
      stdin,
      stdout,
      ownerEpoch: OWNER_EPOCH,
    });
    stdin.write(`${JSON.stringify(toolCall(1, "one"))}\n`);
    await firstForwarded;
    stdin.end(`${JSON.stringify(listTools(1))}\n`);
    await expect(running).rejects.toMatchObject({ code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.message).toMatchObject({ method: "tools/call" });
  });

  it("reports uncertainty when a forwarded mutation receives a changed duplicate", async () => {
    let acceptFirst!: () => void;
    const firstForwarded = new Promise<void>((accept) => {
      acceptFirst = accept;
    });
    let forwarded = 0;
    const socketPath = await socketServer((socket) => {
      const decoder = new ProjectMcpFrameDecoder();
      let handshake = Buffer.alloc(0);
      let accepted = false;
      socket.on("data", (chunk) => {
        if (!accepted) {
          handshake = Buffer.concat([handshake, chunk]);
          const newline = handshake.indexOf(0x0a);
          if (newline < 0) return;
          accepted = true;
          socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
          chunk = handshake.subarray(newline + 1);
        }
        for (const _frame of decoder.push(chunk)) {
          forwarded += 1;
          acceptFirst();
        }
      });
    });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdout.resume();
    const running = runAgentMcpProxy({
      configPath: await fixtureConfig({
        ...config,
        socketPath,
        invocationOwner: "proxy-owned",
      }),
      stdin,
      stdout,
      ownerEpoch: OWNER_EPOCH,
    });
    stdin.write(`${JSON.stringify(toolCall(1, "one"))}\n`);
    await firstForwarded;
    stdin.end(`${JSON.stringify(toolCall(1, "changed"))}\n`);
    await expect(running).rejects.toMatchObject({ code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN" });
    expect(forwarded).toBe(1);
  });

  it.each(["early-same-id", "unrelated-id"] as const)(
    "does not retire a mutation for a %s response",
    async (responseKind) => {
      let acceptFirst!: () => void;
      const firstForwarded = new Promise<void>((accept) => {
        acceptFirst = accept;
      });
      const socketPath = await socketServer((socket) => {
        const decoder = new ProjectMcpFrameDecoder();
        let handshake = Buffer.alloc(0);
        let accepted = false;
        socket.on("data", (chunk) => {
          if (!accepted) {
            handshake = Buffer.concat([handshake, chunk]);
            const newline = handshake.indexOf(0x0a);
            if (newline < 0) return;
            accepted = true;
            socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
            if (responseKind === "early-same-id") {
              socket.write(
                encodeProjectMcpSocketFrame({
                  revision: 1,
                  kind: "jsonrpc",
                  message: { jsonrpc: "2.0", id: 1, result: { forged: true } },
                }),
              );
            }
            chunk = handshake.subarray(newline + 1);
          }
          for (const _frame of decoder.push(chunk)) {
            if (responseKind === "unrelated-id") {
              socket.write(
                encodeProjectMcpSocketFrame({
                  revision: 1,
                  kind: "jsonrpc",
                  message: { jsonrpc: "2.0", id: 2, result: { unrelated: true } },
                }),
              );
            }
            acceptFirst();
            setImmediate(() => socket.end());
          }
        });
      });
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      stdout.resume();
      const running = runAgentMcpProxy({
        configPath: await fixtureConfig({
          ...config,
          socketPath,
          invocationOwner: "proxy-owned",
        }),
        stdin,
        stdout,
        ownerEpoch: OWNER_EPOCH,
      });
      stdin.end(`${JSON.stringify(toolCall(1, "one"))}\n`);
      await firstForwarded;
      await expect(running).rejects.toMatchObject({ code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN" });
    },
  );

  it("refuses proxy restart re-entry after an outstanding mutation consumed the credential", async () => {
    let connections = 0;
    let forwardedMutations = 0;
    const socketPath = await socketServer((socket) => {
      connections += 1;
      const connection = connections;
      const decoder = new ProjectMcpFrameDecoder();
      let handshake = Buffer.alloc(0);
      let accepted = false;
      socket.on("data", (chunk) => {
        if (!accepted) {
          handshake = Buffer.concat([handshake, chunk]);
          const newline = handshake.indexOf(0x0a);
          if (newline < 0) return;
          accepted = true;
          if (connection > 1) {
            socket.end(
              encodeProjectAgentHandshakeReply({
                protocol: PROJECT_AGENT_PROTOCOL,
                revision: PROJECT_AGENT_REVISION,
                ok: false,
                error: { code: "KST_AGENT_ATTACHMENT_REFUSED", reason: "invalid-credential" },
              }),
            );
            return;
          }
          socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
          chunk = handshake.subarray(newline + 1);
        }
        for (const _frame of decoder.push(chunk)) {
          forwardedMutations += 1;
          socket.end();
        }
      });
    });
    const configPath = await fixtureConfig({
      ...config,
      socketPath,
      invocationOwner: "proxy-owned",
    });
    const run = () => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      stdout.resume();
      const running = runAgentMcpProxy({
        configPath,
        stdin,
        stdout,
        ownerEpoch: OWNER_EPOCH,
      });
      stdin.end(`${JSON.stringify(toolCall(1, "one"))}\n`);
      return running;
    };
    await expect(run()).rejects.toMatchObject({ code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN" });
    await expect(run()).rejects.toThrow(/handshake refused.*invalid-credential/i);
    expect(connections).toBe(2);
    expect(forwardedMutations).toBe(1);
  });

  it("refuses missing forwarded metadata before sending a tool call", async () => {
    const seen: Buffer[] = [];
    const socketPath = await socketServer((socket) => {
      socket.on("data", (chunk) => seen.push(chunk));
      socket.once("data", () => {
        socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
      });
    });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdout.resume();
    const running = runAgentMcpProxy({
      configPath: await fixtureConfig({ ...config, socketPath }),
      stdin,
      stdout,
    });
    stdin.end(`${JSON.stringify(toolCall(1, "one"))}\n`);
    await expect(running).rejects.toMatchObject({ code: "KST_TOOL_INVOCATION_CONTEXT_INVALID" });
    expect(Buffer.concat(seen).toString("utf8")).not.toContain("tools/call");
  });

  it("reports outcome uncertainty when response delivery fails or the owner epoch closes outstanding", async () => {
    for (const failure of ["stdout", "socket"] as const) {
      const socketPath = await socketServer((socket) => {
        const decoder = new ProjectMcpFrameDecoder();
        let handshake = Buffer.alloc(0);
        let accepted = false;
        socket.on("data", (chunk) => {
          if (!accepted) {
            handshake = Buffer.concat([handshake, chunk]);
            const newline = handshake.indexOf(0x0a);
            if (newline < 0) return;
            accepted = true;
            socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
            chunk = handshake.subarray(newline + 1);
          }
          for (const frame of decoder.push(chunk)) {
            const message = frame.message;
            if ("id" in message && "method" in message) {
              if (failure === "socket") socket.end();
              else
                socket.write(
                  encodeProjectMcpSocketFrame({
                    revision: 1,
                    kind: "jsonrpc",
                    message: { jsonrpc: "2.0", id: message.id, result: { accepted: true } },
                  }),
                );
            }
          }
        });
      });
      const stdin = new PassThrough();
      const stdout =
        failure === "stdout"
          ? new Writable({
              write(_chunk, _encoding, done) {
                done(new Error("stdout lost"));
              },
            })
          : new PassThrough();
      if (stdout instanceof PassThrough) stdout.resume();
      const running = runAgentMcpProxy({
        configPath: await fixtureConfig({
          ...config,
          socketPath,
          invocationOwner: "proxy-owned",
        }),
        stdin,
        stdout,
        ownerEpoch: OWNER_EPOCH,
      });
      stdin.end(`${JSON.stringify(toolCall(1, "one"))}\n`);
      await expect(running).rejects.toMatchObject({ code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN" });
    }
  });

  it("unwraps only JSON-RPC frames to newline stdout", async () => {
    const socketPath = await socketServer((socket) => {
      socket.once("data", () => {
        socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
        socket.write(
          encodeProjectMcpSocketFrame({
            revision: 1,
            kind: "jsonrpc",
            message: { jsonrpc: "2.0", id: 1, result: { tools: [] } },
          }),
        );
        socket.end();
      });
    });
    const stdin = new PassThrough();
    stdin.end();
    const stdout = new PassThrough();
    let output = "";
    stdout.on("data", (chunk) => {
      output += chunk;
    });
    await runAgentMcpProxy({
      configPath: await fixtureConfig({ ...config, socketPath }),
      stdin,
      stdout,
    });
    expect(output).toBe('{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\n');
  });

  it("refuses a malformed stdin JSON-RPC line", async () => {
    const socketPath = await socketServer((socket) => {
      socket.once("data", () => {
        socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
      });
    });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    stdout.resume();
    const running = runAgentMcpProxy({
      configPath: await fixtureConfig({ ...config, socketPath }),
      stdin,
      stdout,
    });
    stdin.end("not-json\n");
    await expect(running).rejects.toThrow(/not JSON/i);
  });

  it("recovers a dropped bash reply in a later launch of the same conversation without rerunning it", async () => {
    const host = await recoveryHost();
    const { counter, target, recordPath, hostCalls, script } = host;

    host.control.nextBash = "drop";
    const first = await host.launch("first", OWNER_EPOCH);
    const lost = first.call(1, "bash", script);
    await expect(first.running).rejects.toMatchObject({
      code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN",
    });
    await expect(lost).rejects.toMatchObject({ code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN" });
    first.stdin.end();
    const lostId = deriveStdioToolInvocationId(OWNER_EPOCH, 0n);
    expect(JSON.parse(await readFile(recordPath, "utf8"))).toEqual({
      revision: 1,
      invocationId: lostId,
    });

    const second = await host.launch("second", "ffeeddccbbaa99887766554433221100");
    const refused = await second.call(1, "bash", script);
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toMatch(
      /This write was not sent.*An earlier write is unsettled.*recover_write/,
    );
    expect(hostCalls.map(({ name }) => name)).toEqual(["bash"]);

    const recovered = await second.call(2, "recover_write", {});
    expect(recovered.structuredContent).toEqual({
      revision: 1,
      target,
      outcome: "recovered",
      result: { status: "saved", target },
    });
    expect(hostCalls[1]).toEqual({ name: "recover_write", invocationId: lostId, args: {} });
    expect(await readFile(counter, "utf8")).toBe("x\n");
    await expect(readFile(recordPath)).rejects.toMatchObject({ code: "ENOENT" });

    // With nothing pending the next mutation runs, and its settled result clears its record.
    const ran = await second.call(3, "bash", script);
    expect(ran.structuredContent).toMatchObject({ outcome: "ran" });
    expect(await readFile(counter, "utf8")).toBe("x\nx\n");
    await expect(readFile(recordPath)).rejects.toMatchObject({ code: "ENOENT" });
    // Each mutation's record was durable before its frame reached the host.
    expect(host.recordAtBash).toEqual([true, true]);
    second.stdin.end();
    await second.running;
  });

  it("refuses a mutation and recover_write while the pending mutation is still in flight", async () => {
    const host = await recoveryHost();
    const { recordPath, hostCalls, script } = host;
    host.control.nextBash = "hold";
    const proxy = await host.launch("only", OWNER_EPOCH);
    const first = proxy.call(1, "bash", script);
    await host.hostReceived(1);
    const firstId = deriveStdioToolInvocationId(OWNER_EPOCH, 0n);

    // Recovering now could reach the host before the mutation records itself, answer
    // unknown-invocation and release a live record; neither call reaches the host.
    for (const [id, name] of [
      [2, "bash"],
      [3, "recover_write"],
    ] as const) {
      const refused = await proxy.call(id, name, name === "bash" ? script : {});
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toMatch(/still running; wait for its result/);
      expect(JSON.stringify(refused.content)).not.toMatch(/recover_write/);
    }
    expect(hostCalls.map(({ name }) => name)).toEqual(["bash"]);
    expect(JSON.parse(await readFile(recordPath, "utf8"))).toEqual({
      revision: 1,
      invocationId: firstId,
    });

    host.control.release!();
    expect(await first).toMatchObject({ structuredContent: { outcome: "ran" } });
    await expect(readFile(recordPath)).rejects.toMatchObject({ code: "ENOENT" });
    proxy.stdin.end();
    await proxy.running;
  });

  it("never imports Session or an MCP surface constructor", async () => {
    const source = await readFile(
      new URL("../src/project/agent-mcp-proxy.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /from\s+["']@karst\/authoring["'/]|createMcpServer|authoringToolSurface|ProjectService\.start/,
    );
  });
});

describe("agent MCP proxy in process", () => {
  /** A fake agent socket: accepts the handshake and answers each request with its own id. */
  async function answeringSocket(seen: Buffer[], answer = true): Promise<string> {
    return socketServer((socket) => {
      const decoder = new ProjectMcpFrameDecoder();
      let handshake = Buffer.alloc(0);
      let accepted = false;
      socket.on("data", (chunk) => {
        seen.push(chunk);
        if (!accepted) {
          handshake = Buffer.concat([handshake, chunk]);
          const newline = handshake.indexOf(0x0a);
          if (newline < 0) return;
          accepted = true;
          socket.write(encodeProjectAgentHandshakeReply(successProjectAgentHandshake()));
          chunk = handshake.subarray(newline + 1);
        }
        for (const frame of decoder.push(chunk)) {
          const id = (frame.message as { id?: number }).id;
          if (answer && id !== undefined)
            socket.write(
              encodeProjectMcpSocketFrame({
                revision: 1,
                kind: "jsonrpc",
                message: { jsonrpc: "2.0", id, result: { tools: [] } },
              }),
            );
        }
      });
      socket.on("end", () => socket.end());
    });
  }

  it("carries a client's messages through the proxy's handshake and framing, and closes with it", async () => {
    const seen: Buffer[] = [];
    const socketPath = await answeringSocket(seen);
    const transport = new InProcessAgentMcpProxyTransport(
      await fixtureConfig({ ...config, socketPath }),
    );
    const replies: unknown[] = [];
    let closed = 0;
    transport.onmessage = (message) => replies.push(message);
    transport.onclose = () => closed++;
    await transport.start();
    await transport.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    await vi.waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).toEqual({ jsonrpc: "2.0", id: 1, result: { tools: [] } });
    expect(Buffer.concat(seen).toString("utf8")).toContain('"credential":"one-use-credential"');
    await transport.close();
    await vi.waitFor(() => expect(closed).toBe(1));
    await expect(transport.send({ jsonrpc: "2.0", id: 2, method: "tools/list" })).rejects.toThrow(
      "Not connected",
    );
  });

  it("closes on a refused handshake and reports it on stderr, as the proxy process did", async () => {
    const socketPath = await socketServer((socket) => {
      socket.end(
        encodeProjectAgentHandshakeReply(errorProjectAgentHandshake("invalid-credential")),
      );
    });
    const written: string[] = [];
    const write = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    try {
      const transport = new InProcessAgentMcpProxyTransport(
        await fixtureConfig({ ...config, socketPath }),
      );
      const closed = new Promise<void>((accept) => {
        transport.onclose = accept;
      });
      await transport.start();
      await transport.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      await closed;
    } finally {
      write.mockRestore();
    }
    expect(written.join("")).toContain(
      "agent handshake refused (KST_AGENT_ATTACHMENT_REFUSED:invalid-credential)",
    );
  });

  it("stops before the handshake when its output is destroyed while it starts", async () => {
    // The transport's forced close destroys the proxy's output; it lands while the descriptor is
    // read, or while the agent socket is still connecting. Either way nothing reaches the socket,
    // and the proxy leaves no listener on the caller's streams.
    const forced = new Error("transport closed");
    const streams = () => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      stdout.on("error", () => undefined);
      return { stdin, stdout };
    };
    const detached = ({ stdin, stdout }: ReturnType<typeof streams>) => {
      expect(stdin.listenerCount("error")).toBe(0);
      expect(stdout.listenerCount("error")).toBe(1);
    };

    // While the descriptor is read: the socket is never connected.
    const reading = streams();
    let connects = 0;
    const whileReading = runAgentMcpProxy({
      configPath: await fixtureConfig(),
      ...reading,
      channel: {
        connect: () => {
          connects += 1;
          return Promise.resolve(new PassThrough());
        },
      } as unknown as NonNullable<Parameters<typeof runAgentMcpProxy>[0]["channel"]>,
    });
    reading.stdout.destroy(forced);
    await expect(whileReading).rejects.toBe(forced);
    expect(connects).toBe(0);
    detached(reading);

    // While the socket connects: the connected socket is destroyed unwritten.
    let connected!: (socket: PassThrough) => void;
    const connecting = new Promise<PassThrough>((accept) => {
      connected = accept;
    });
    let connectCalled!: () => void;
    const connectStarted = new Promise<void>((accept) => {
      connectCalled = accept;
    });
    const linking = streams();
    const whileConnecting = runAgentMcpProxy({
      configPath: await fixtureConfig(),
      ...linking,
      channel: {
        connect: () => {
          connectCalled();
          return connecting;
        },
      } as unknown as NonNullable<Parameters<typeof runAgentMcpProxy>[0]["channel"]>,
    });
    await connectStarted;
    linking.stdout.destroy(forced);
    const socket = new PassThrough();
    const written: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => written.push(chunk));
    connected(socket);
    await expect(whileConnecting).rejects.toBe(forced);
    expect(written).toEqual([]);
    expect(socket.destroyed).toBe(true);
    detached(linking);
  });

  it("ends the proxy's connection when an answer is still outstanding after the close grace", async () => {
    const seen: Buffer[] = [];
    const socketPath = await answeringSocket(seen, false);
    const write = vi.spyOn(process.stderr, "write");
    try {
      const transport = new InProcessAgentMcpProxyTransport(
        await fixtureConfig({ ...config, socketPath }),
      );
      const closed = new Promise<void>((accept) => {
        transport.onclose = accept;
      });
      await transport.start();
      await transport.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      await vi.waitFor(() => expect(Buffer.concat(seen).toString("utf8")).toContain("tools/list"));
      const started = Date.now();
      await transport.close();
      await closed;
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_900);
      // A forced close is the stdio transport's kill: the proxy reports nothing.
      expect(write).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });
});

/**
 * Pi's side of the agent socket for tests whose Pi is `fake-pi-rpc.mjs` with `PI_FAKE_TOOL_URL`: an
 * MCP client that connects with one launch's credential (its `mcp-client.json`) and calls tools as
 * Pi's Karst extension and the MCP proxy do, with Pi's attachment key.
 */
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

import {
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
} from "../../src/control-protocol.js";
import { encodeProjectMcpSocketFrame, ProjectMcpFrameDecoder } from "../../src/mcp-framing.js";

// oxlint-disable-next-line typescript/no-explicit-any -- tool results are read as loose JSON
type Json = Record<string, any>;

export interface PiCall {
  readonly name: string;
  readonly arguments: Json;
}
/** One tool result as the agent server answered it: `isError` with its coded refusal, or the domain value. */
export interface CallResult {
  readonly name: string;
  readonly isError: boolean;
  readonly value: Json;
  /** The whole structured result, where the text omits its envelope (source reads). */
  readonly structured?: Json;
}

let invocations = 0;
/** An MCP client of the agent socket with one launch's credential; calls carry Pi's attachment key. */
export async function agentClient(clientConfigPath: string, key: string) {
  const config = JSON.parse(await readFile(clientConfigPath, "utf8")) as {
    socketPath: string;
    credential: string;
  };
  const socket: Socket = createConnection(config.socketPath);
  await once(socket, "connect");
  socket.write(encodeProjectAgentHandshake(config.credential));
  const [reply] = (await once(socket, "data")) as [Buffer];
  if (!decodeProjectAgentHandshakeReply(reply).ok) throw new Error("app chat attachment refused");
  const decoder = new ProjectMcpFrameDecoder();
  const waiters = new Map<number, (message: JSONRPCMessage) => void>();
  socket.on("data", (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) {
      const id = "id" in frame.message ? frame.message.id : undefined;
      if (typeof id === "number") {
        waiters.get(id)?.(frame.message);
        waiters.delete(id);
      }
    }
  });
  let next = 0;
  const frame = (message: JSONRPCMessage) =>
    socket.write(encodeProjectMcpSocketFrame({ revision: 1, kind: "jsonrpc", message }));
  /** A request; its abort cancels it as Pi's MCP client does (`notifications/cancelled`), and rejects. */
  const request = (method: string, params: Json, signal?: AbortSignal): Promise<JSONRPCMessage> => {
    // An abort before the call is sent never reaches the service.
    if (signal?.aborted === true) return Promise.reject(signal.reason);
    const id = ++next;
    const answer = new Promise<JSONRPCMessage>((resolve, reject) => {
      waiters.set(id, resolve);
      signal?.addEventListener(
        "abort",
        () => {
          if (!waiters.delete(id)) return;
          frame({
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId: id },
          } as JSONRPCMessage);
          reject(signal.reason);
        },
        { once: true },
      );
    });
    frame({ jsonrpc: "2.0", id, method, params } as JSONRPCMessage);
    return answer;
  };
  await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "app-chat-runtime", version: "0" },
  });
  frame({ jsonrpc: "2.0", method: "notifications/initialized" } as JSONRPCMessage);
  return {
    async call(name: string, args: Json, signal?: AbortSignal): Promise<CallResult> {
      // Unique across clients, as Pi's are: an ephemeral create is keyed by its invocation.
      const invocation = ++invocations;
      const message = await request(
        "tools/call",
        {
          name,
          arguments: args,
          _meta: {
            "io.karst/invocation": {
              revision: 1,
              id: `ati1_b3:${invocation.toString(16).padStart(32, "0")}`,
            },
            "io.karst/attachment": { revision: 1, client: "pi", key },
            ...(name === "await_program"
              ? { "io.karst/tool-call-id": `call-${String(invocation)}` }
              : {}),
          },
        },
        signal,
      );
      const result = ("result" in message ? message.result : undefined) as
        | { isError?: boolean; content?: { text?: string }[]; structuredContent?: Json }
        | undefined;
      const text = result?.content?.[0]?.text;
      if (typeof text !== "string") throw new Error(`${name}: ${JSON.stringify(message)}`);
      let value: Json;
      try {
        value = JSON.parse(text) as Json;
      } catch {
        value = { text };
      }
      return {
        name,
        isError: result?.isError === true,
        value,
        ...(result?.structuredContent === undefined
          ? {}
          : { structured: result.structuredContent }),
      };
    },
    close: () => socket.destroy(),
  };
}

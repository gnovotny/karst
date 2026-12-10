// The MCP and PGlite framers over the in-memory `DuplexChannel`: no socket, no descriptor. Each
// case proves in-order frame delivery (including one frame larger than a stream buffer, so writes
// block on the reader) and that the half-closed request side and the reply's `end` arrive as
// distinct events before `close`.
import type { Duplex } from "node:stream";

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { createMemoryDuplexChannel } from "@karst/os/testing";
import { describe, expect, it } from "vitest";

import { ProjectMcpFrameDecoder, type ProjectMcpSocketEnvelopeV1 } from "../src/mcp-framing.js";
import { SocketFrameWriter, SocketMcpTransport } from "../src/mcp-socket.js";
import {
  PGliteTransportFrameDecoder,
  PGliteTransportFrameWriter,
  ownPGliteTransportRequest,
  type PGliteTransportReplyV1,
} from "../src/pglite-protocol.js";
import { connectBorrowedPGlite, type PGliteWorkerBindingV1 } from "../src/pglite-transport.js";

function streamEvents(connection: Duplex): string[] {
  const events: string[] = [];
  connection.once("end", () => events.push("end"));
  connection.once("close", () => events.push("close"));
  return events;
}

function closed(connection: Duplex): Promise<void> {
  return connection.closed
    ? Promise.resolve()
    : new Promise((resolve) => connection.once("close", resolve));
}

describe("framers over the in-memory channel", () => {
  it("serves MCP requests after the client half-closes and replies in order", async () => {
    const channel = createMemoryDuplexChannel();
    const serverEvents: string[] = [];
    const server = await channel.listen("agent", { allowHalfOpen: true }, (connection) => {
      const decoder = new ProjectMcpFrameDecoder();
      const transport = new SocketMcpTransport(
        connection,
        new SocketFrameWriter(connection),
        () => undefined,
      );
      transport.onmessage = (message) => {
        if (!("method" in message) || !("id" in message)) return;
        void transport.send({ jsonrpc: "2.0", id: message.id, result: { echo: message.params } });
      };
      void transport.start();
      connection.on("data", (chunk: Buffer) => {
        for (const envelope of decoder.push(chunk)) transport.receive(envelope.message);
      });
      connection.once("end", () => {
        serverEvents.push("end");
        decoder.finish();
        transport.markReadEnded();
      });
    });

    const client = await channel.connect("agent");
    const clientEvents = streamEvents(client);
    const received: JSONRPCMessage[] = [];
    const decoder = new ProjectMcpFrameDecoder();
    client.on("data", (chunk: Buffer) => {
      for (const envelope of decoder.push(chunk)) received.push(envelope.message);
    });
    const large = "x".repeat(256 * 1024);
    const requests: ProjectMcpSocketEnvelopeV1[] = [1, 2, 3].map((id) => ({
      revision: 1,
      kind: "jsonrpc",
      message: {
        jsonrpc: "2.0",
        id,
        method: "tools/list",
        params: { n: id, ...(id === 2 ? { large } : {}) },
      },
    }));
    const writer = new SocketFrameWriter(client);
    for (const request of requests) await writer.send(request);
    client.end();
    await closed(client);
    await server.close();

    decoder.finish();
    expect(serverEvents).toEqual(["end"]);
    expect(received.map((message) => ("id" in message ? message.id : undefined))).toEqual([
      1, 2, 3,
    ]);
    expect(received[1]).toEqual({ jsonrpc: "2.0", id: 2, result: { echo: { n: 2, large } } });
    expect(clientEvents).toEqual(["end", "close"]);
  });

  // The SDK sends no reply for a cancelled call, so a mutation's fence must not wait for one: a
  // kept fence held attachment retire, and so the service's close, after Pi ended mid-edit.
  it.each(["ask_questions", "source_edit"])(
    "releases a cancelled %s call's response fence and closes after EOF",
    async (toolName) => {
      const channel = createMemoryDuplexChannel();
      let responseFences = 0;
      let entered!: () => void;
      const asked = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let aborted!: () => void;
      const cancellationObserved = new Promise<void>((resolve) => {
        aborted = resolve;
      });
      const sdk = new Server(
        { name: "held-question", version: "1" },
        { capabilities: { tools: {} } },
      );
      sdk.setRequestHandler(CallToolRequestSchema, async (_request, extra) => {
        entered();
        await new Promise<void>((resolve) =>
          extra.signal.addEventListener(
            "abort",
            () => {
              aborted();
              resolve();
            },
            { once: true },
          ),
        );
        return { content: [] };
      });
      const server = await channel.listen("question", { allowHalfOpen: true }, (connection) => {
        const decoder = new ProjectMcpFrameDecoder();
        const transport = new SocketMcpTransport(
          connection,
          new SocketFrameWriter(connection),
          () => undefined,
          {
            begin: () => {
              responseFences++;
              return true;
            },
            end: () => {
              responseFences--;
            },
          },
        );
        void sdk.connect(transport);
        connection.on("data", (chunk: Buffer) => {
          for (const frame of decoder.push(chunk)) transport.receive(frame.message);
        });
        connection.once("end", () => {
          decoder.finish();
          transport.markReadEnded();
        });
      });
      const client = await channel.connect("question");
      client.resume();
      const writer = new SocketFrameWriter(client);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await writer.send({
          revision: 1,
          kind: "jsonrpc",
          message: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: toolName, arguments: {} },
          },
        });
        await asked;
        expect(responseFences).toBe(1);
        await writer.send({
          revision: 1,
          kind: "jsonrpc",
          message: { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
        });
        client.end();
        await cancellationObserved;
        await Promise.race([
          closed(client),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(new Error("cancelled call kept server response fence open")),
              1000,
            );
          }),
        ]);
        expect(responseFences).toBe(0);
      } finally {
        clearTimeout(timer);
        await sdk.close();
        client.destroy();
        await server.close();
      }
    },
  );

  it("carries a borrowed PGlite transaction over the channel in request order", async () => {
    const channel = createMemoryDuplexChannel();
    const token = "0123456789abcdef0123456789abcdef";
    const binding: PGliteWorkerBindingV1 = Object.freeze({
      revision: 1,
      projectInstanceId: `local-app:${token}`,
      incarnation: `worker:${token}`,
      token,
      manifestDigest: `b3:${token}`,
    });
    const large = "y".repeat(256 * 1024);
    const kinds: string[] = [];
    const server = await channel.listen("pglite", { allowHalfOpen: true }, (connection) => {
      const decoder = new PGliteTransportFrameDecoder();
      const writer = new PGliteTransportFrameWriter(connection);
      const reply = (requestId: number, value?: unknown): Promise<void> =>
        writer.send({
          revision: 1,
          kind: "reply",
          requestId,
          ok: true,
          ...(value === undefined ? {} : { value }),
        } satisfies PGliteTransportReplyV1);
      connection.on("data", (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          const request = ownPGliteTransportRequest(frame);
          kinds.push(request.kind);
          if (request.kind === "bind") void reply(request.requestId, { protocolRevision: 1 });
          else if (request.kind === "connect")
            void reply(request.requestId, { connectionId: "c1" });
          else if (request.kind === "begin") void reply(request.requestId, { leaseId: "l1" });
          else if (request.kind === "query") {
            void reply(request.requestId, {
              rows: [{ sql: request.sql, params: request.params }],
              affectedRows: 1,
            });
          } else void reply(request.requestId);
        }
      });
      connection.once("end", () => {
        decoder.finish();
        connection.end();
      });
    });

    const borrowed = await connectBorrowedPGlite({ socketPath: "pglite", binding, channel });
    const rows = await borrowed.source.transaction(async (session) => {
      const first = await session.query("select $1", [large]);
      const second = await session.query("select 2");
      return [first.rows, second.rows];
    });
    await borrowed.close();
    await server.close();

    expect(rows).toEqual([[{ sql: "select $1", params: [large] }], [{ sql: "select 2" }]]);
    expect(kinds).toEqual(["bind", "connect", "begin", "query", "query", "commit", "release"]);
  });
});

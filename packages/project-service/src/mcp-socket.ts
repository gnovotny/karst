import type { Duplex } from "node:stream";
import type {
  Transport,
  TransportSendOptions,
} from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import {
  ProjectMcpProtocolError,
  encodeProjectMcpSocketFrame,
  type ProjectMcpSocketEnvelopeV1,
} from "./mcp-framing.js";

/**
 * Serialize outbound frames onto one socket so two frames never interleave.
 *
 * Deliberately no flush-on-close accessor. Every producer awaits its own `send`,
 * so the tail is settled whenever an orderly close runs. Destroying the socket
 * under backpressure rejects `send` with `ECANCELED`.
 */
export class SocketFrameWriter {
  #tail: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(private readonly socket: Duplex) {}

  send(envelope: ProjectMcpSocketEnvelopeV1): Promise<void> {
    if (this.#closed || this.socket.destroyed) {
      return Promise.reject(new ProjectMcpProtocolError("socket is closed"));
    }
    const bytes = encodeProjectMcpSocketFrame(envelope);
    const write = this.#tail.then(
      () =>
        new Promise<void>((accept, reject) => {
          if (this.#closed || this.socket.destroyed) {
            reject(new ProjectMcpProtocolError("socket is closed"));
            return;
          }
          this.socket.write(bytes, (error) => (error ? reject(error) : accept()));
        }),
    );
    this.#tail = write.catch(() => undefined);
    return write;
  }

  close(): void {
    this.#closed = true;
  }
}

export type ProjectMcpFrameWriter = Pick<SocketFrameWriter, "send" | "close">;

function jsonRpcId(message: JSONRPCMessage): string | undefined {
  if (!("id" in message)) return undefined;
  return JSON.stringify(message.id);
}

function isToolCallRequest(message: JSONRPCMessage): boolean {
  return "method" in message && "id" in message && message.method === "tools/call";
}

function isJsonRpcResponse(message: JSONRPCMessage): boolean {
  return "id" in message && !("method" in message);
}

/** Keeps an orderly connection alive through its response after operation settlement. */
export interface ProjectMcpResponseFence {
  begin(): boolean;
  end(): void;
}

export class SocketMcpTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: <T extends JSONRPCMessage>(message: T) => void;

  #started = false;
  #closed = false;
  #readEnded = false;
  readonly #pending = new Set<string>();
  readonly #toolResponses = new Set<string>();

  constructor(
    private readonly socket: Duplex,
    private readonly writer: ProjectMcpFrameWriter,
    private readonly onTransportClose: () => void,
    private readonly responseFence?: ProjectMcpResponseFence,
  ) {}

  async start(): Promise<void> {
    if (this.#started) throw new Error("project MCP socket transport already started");
    this.#started = true;
  }

  receive(message: JSONRPCMessage): void {
    if (this.#closed) return;
    if ("method" in message && "id" in message) {
      const id = jsonRpcId(message);
      if (id !== undefined && this.#pending.has(id)) {
        this.report(new ProjectMcpProtocolError(`duplicate outstanding JSON-RPC id ${id}`));
        this.socket.destroy();
        return;
      }
      if (id !== undefined) this.#pending.add(id);
    }
    if (isToolCallRequest(message)) {
      const id = jsonRpcId(message);
      if (id !== undefined && this.responseFence !== undefined) {
        if (!this.responseFence.begin()) {
          this.#pending.delete(id);
          this.report(new ProjectMcpProtocolError("no live mutable-agent attachment"));
          this.socket.destroy();
          return;
        }
        this.#toolResponses.add(id);
      }
    }
    if ("method" in message && message.method === "notifications/cancelled") {
      const cancelled = message.params?.requestId;
      if (typeof cancelled === "string" || typeof cancelled === "number") {
        const id = JSON.stringify(cancelled);
        // The SDK sends no reply for a request cancelled while it runs, so nothing is owed: a
        // kept id would hold the attachment's retire and keep the socket open after the peer's
        // EOF. Only the response fence ends; the operation's own fence spans its settlement.
        this.#pending.delete(id);
        if (this.#toolResponses.delete(id)) this.responseFence?.end();
      }
    }
    this.onmessage?.(message);
    this.#endAfterPending();
  }

  async send(message: JSONRPCMessage, _options?: TransportSendOptions): Promise<void> {
    if (this.#closed) throw new ProjectMcpProtocolError("transport is closed");
    try {
      await this.writer.send({ revision: 1, kind: "jsonrpc", message });
    } finally {
      this.#finishToolResponse(message);
    }
    if ("id" in message && !("method" in message)) this.#pending.delete(JSON.stringify(message.id));
    this.#endAfterPending();
  }

  markReadEnded(): void {
    this.#readEnded = true;
    this.#endAfterPending();
  }

  report(error: unknown): void {
    this.onerror?.(error instanceof Error ? error : new Error(String(error)));
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#pending.clear();
    this.#abortToolResponses();
    this.writer.close();
    if (!this.socket.destroyed) this.socket.end();
    this.onTransportClose();
    this.onclose?.();
  }

  disconnected(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#pending.clear();
    this.#abortToolResponses();
    this.writer.close();
    this.onTransportClose();
    this.onclose?.();
  }

  #finishToolResponse(message: JSONRPCMessage): void {
    if (!isJsonRpcResponse(message)) return;
    const id = jsonRpcId(message);
    if (id === undefined) return;
    if (!this.#toolResponses.delete(id)) return;
    this.responseFence?.end();
  }

  #abortToolResponses(): void {
    const remaining = this.#toolResponses.size;
    this.#toolResponses.clear();
    for (let index = 0; index < remaining; index += 1) this.responseFence?.end();
  }

  #endAfterPending(): void {
    if (this.#readEnded && this.#pending.size === 0 && !this.#closed) void this.close();
  }
}

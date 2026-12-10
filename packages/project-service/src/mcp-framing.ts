import { Buffer } from "node:buffer";
import { JSONRPCMessageSchema, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

/** Canonical four-byte big-endian length-prefixed MCP frame limit (64 MiB). */
export const PROJECT_MCP_MAX_FRAME_BYTES = 64 * 1024 * 1024;

export type ProjectMcpSocketEnvelopeV1 = {
  readonly revision: 1;
  readonly kind: "jsonrpc";
  readonly message: JSONRPCMessage;
};

export class ProjectMcpProtocolError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(`project MCP protocol: ${message}`, options);
    this.name = "ProjectMcpProtocolError";
  }
}

function canonical(value: unknown, seen: Set<object>): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonical JSON numbers must be finite");
    return JSON.stringify(value);
  }
  if (typeof value !== "object") throw new TypeError("canonical JSON accepts only JSON values");
  if (seen.has(value)) throw new TypeError("canonical JSON must not be cyclic");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((entry) => canonical(entry, seen)).join(",")}]`;
    }
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => {
        const entry = record[key];
        if (entry === undefined) throw new TypeError(`canonical JSON key ${key} is undefined`);
        return `${JSON.stringify(key)}:${canonical(entry, seen)}`;
      })
      .join(",")}}`;
  } finally {
    seen.delete(value);
  }
}

export function canonicalJson(value: unknown): string {
  return canonical(value, new Set());
}

function exactRecord(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ProjectMcpProtocolError(`${at} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new ProjectMcpProtocolError(`${at} keys are invalid`);
  }
  return record;
}

/** Validate and copy the exact envelope namespace before it reaches either MCP peer. */
export function ownProjectMcpSocketEnvelopeV1(value: unknown): ProjectMcpSocketEnvelopeV1 {
  const envelope = exactRecord(value, ["revision", "kind", "message"], "socket envelope");
  if (envelope.revision !== 1)
    throw new ProjectMcpProtocolError("socket envelope revision is invalid");
  if (envelope.kind !== "jsonrpc") {
    throw new ProjectMcpProtocolError("socket envelope kind is invalid");
  }
  const parsed = JSONRPCMessageSchema.safeParse(envelope.message);
  if (!parsed.success)
    throw new ProjectMcpProtocolError("JSON-RPC message is invalid", { cause: parsed.error });
  return Object.freeze({ revision: 1, kind: "jsonrpc", message: Object.freeze(parsed.data) });
}

/** Four-byte unsigned big-endian length followed by UTF-8 canonical JSON. */
export function encodeProjectMcpSocketFrame(
  value: ProjectMcpSocketEnvelopeV1,
  options: { readonly maxFrameBytes?: number } = {},
): Buffer {
  const envelope = ownProjectMcpSocketEnvelopeV1(value);
  const body = Buffer.from(canonicalJson(envelope), "utf8");
  const maximum = options.maxFrameBytes ?? PROJECT_MCP_MAX_FRAME_BYTES;
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 0xffff_ffff) {
    throw new TypeError("project MCP maximum frame size is invalid");
  }
  if (body.length === 0 || body.length > maximum) {
    throw new ProjectMcpProtocolError(`frame length ${body.length} exceeds maximum ${maximum}`);
  }
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

export class ProjectMcpFrameDecoder {
  readonly #maximum: number;
  #buffer = Buffer.alloc(0);

  constructor(options: { readonly maxFrameBytes?: number } = {}) {
    this.#maximum = options.maxFrameBytes ?? PROJECT_MCP_MAX_FRAME_BYTES;
    if (!Number.isInteger(this.#maximum) || this.#maximum < 1 || this.#maximum > 0xffff_ffff) {
      throw new TypeError("project MCP maximum frame size is invalid");
    }
  }

  push(chunk: Uint8Array): ProjectMcpSocketEnvelopeV1[] {
    if (!(chunk instanceof Uint8Array))
      throw new TypeError("project MCP frame chunk must be bytes");
    if (chunk.byteLength !== 0) this.#buffer = Buffer.concat([this.#buffer, Buffer.from(chunk)]);
    const frames: ProjectMcpSocketEnvelopeV1[] = [];
    while (this.#buffer.length >= 4) {
      const length = this.#buffer.readUInt32BE(0);
      if (length === 0) throw new ProjectMcpProtocolError("zero-length frame is invalid");
      if (length > this.#maximum) {
        throw new ProjectMcpProtocolError(
          `frame length ${length} exceeds maximum ${this.#maximum}`,
        );
      }
      if (this.#buffer.length < length + 4) break;
      const body = this.#buffer.subarray(4, length + 4);
      this.#buffer = this.#buffer.subarray(length + 4);
      let decoded: unknown;
      try {
        decoded = JSON.parse(body.toString("utf8"));
      } catch (error) {
        throw new ProjectMcpProtocolError("frame body is not JSON", { cause: error });
      }
      let canonicalBody: string;
      try {
        canonicalBody = canonicalJson(decoded);
      } catch (error) {
        throw new ProjectMcpProtocolError("frame body is not canonical JSON", { cause: error });
      }
      if (!body.equals(Buffer.from(canonicalBody, "utf8"))) {
        throw new ProjectMcpProtocolError("frame body must use canonical JSON bytes");
      }
      frames.push(ownProjectMcpSocketEnvelopeV1(decoded));
    }
    return frames;
  }

  finish(): void {
    if (this.#buffer.length !== 0)
      throw new ProjectMcpProtocolError("incomplete frame at end of stream");
  }
}

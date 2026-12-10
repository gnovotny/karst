import { hashCanonicalId, uvarint } from "@karst/crypto";
import type { ToolInvocationIdV1 } from "@karst/authoring-surface/tool-invocation-context-v1";

const DOMAIN = "agent-tool-invocation-v1";
const OWNER_EPOCH = /^[0-9a-f]{32}$/;
const MAX_UINT64 = (1n << 64n) - 1n;
const ENCODER = new TextEncoder();

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}

function lp(value: string): Uint8Array {
  const bytes = ENCODER.encode(value);
  return concat([uvarint(bytes.byteLength), bytes]);
}

function uvarint64(value: bigint): Uint8Array {
  if (value < 0n || value > MAX_UINT64) throw new RangeError("request occurrence is not uint64");
  const result: number[] = [];
  let remaining = value;
  do {
    let byte = Number(remaining & 0x7fn);
    remaining >>= 7n;
    if (remaining !== 0n) byte |= 0x80;
    result.push(byte);
  } while (remaining !== 0n);
  return Uint8Array.from(result);
}

export function ownAgentToolOwnerEpoch(value: unknown): string {
  if (typeof value !== "string" || !OWNER_EPOCH.test(value)) {
    throw new TypeError("agent tool owner epoch must be 16 lowercase-hex bytes");
  }
  return value;
}

export function mintAgentToolOwnerEpoch(
  entropy: (size: number) => Uint8Array = (size) =>
    globalThis.crypto.getRandomValues(new Uint8Array(size)),
): string {
  const bytes = entropy(16);
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 16) {
    throw new TypeError("agent tool owner entropy must return exactly 16 bytes");
  }
  return Buffer.from(bytes).toString("hex");
}

export function derivePiToolInvocationId(
  ownerEpochValue: unknown,
  providerToolCallId: unknown,
): ToolInvocationIdV1 {
  const ownerEpoch = ownAgentToolOwnerEpoch(ownerEpochValue);
  if (typeof providerToolCallId !== "string" || providerToolCallId.length === 0) {
    throw new TypeError("Pi provider tool call id must be non-empty text");
  }
  return hashCanonicalId(
    "ati1_b3:",
    concat([lp(DOMAIN), lp("pi"), lp(ownerEpoch), lp(providerToolCallId)]),
  ) as ToolInvocationIdV1;
}

export function deriveStdioToolInvocationId(
  ownerEpochValue: unknown,
  requestOccurrence: bigint,
): ToolInvocationIdV1 {
  const ownerEpoch = ownAgentToolOwnerEpoch(ownerEpochValue);
  return hashCanonicalId(
    "ati1_b3:",
    concat([lp(DOMAIN), lp("stdio"), lp(ownerEpoch), uvarint64(requestOccurrence)]),
  ) as ToolInvocationIdV1;
}

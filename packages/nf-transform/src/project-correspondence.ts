import { hashCanonicalId, lengthPrefixedBytes, utf8Bytes } from "@karst/crypto";

const SOURCE_CONTENT_DOMAIN = "saved-source-v1";

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function lengthPrefixed(value: string): Uint8Array {
  return lengthPrefixedBytes(utf8Bytes(value));
}

function domainPayload(domain: string, parts: readonly Uint8Array[]): Uint8Array {
  return concatBytes([lengthPrefixed(domain), ...parts]);
}

export function sourceContentHashSync(bytes: Uint8Array): `b3:${string}` {
  return hashCanonicalId("b3:", domainPayload(SOURCE_CONTENT_DOMAIN, [bytes])) as `b3:${string}`;
}

export async function sourceContentHash(bytes: Uint8Array): Promise<`b3:${string}`> {
  return sourceContentHashSync(bytes);
}

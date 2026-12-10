/** Byte-only MIME authority shared by admission and accepted-history recovery. */
import { binaryAssetMimeFromBytes } from "@karst/nf-transform/project-asset-roster";

const utf8Lenient = new TextDecoder("utf-8", { fatal: false });

function skipBomAndWs(bytes: Uint8Array): number {
  let index = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) index = 3;
  while (index < bytes.byteLength) {
    const byte = bytes[index]!;
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d || byte === 0x0c) {
      index += 1;
      continue;
    }
    break;
  }
  return index;
}

function textPrefix(bytes: Uint8Array): string | undefined {
  const start = skipBomAndWs(bytes);
  if (start >= bytes.byteLength) return undefined;
  const head = utf8Lenient
    .decode(bytes.subarray(start, Math.min(bytes.byteLength, start + 128)))
    .toLowerCase();
  if (head.startsWith("<")) return head;
  return undefined;
}

/** Canonical MIME from signatures/container headers at byte 0. Never from paths. */
export function assetMimeFromBytes(bytes: Uint8Array): string {
  const binary = binaryAssetMimeFromBytes(bytes);
  if (binary !== undefined) return binary;
  const head = textPrefix(bytes);
  if (head !== undefined) {
    if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) {
      return "image/svg+xml";
    }
    if (
      head.startsWith("<!doctype html") ||
      head.startsWith("<html") ||
      head.startsWith("<head") ||
      head.startsWith("<body") ||
      head.startsWith("<script")
    ) {
      return "text/html";
    }
    if (head.startsWith("<?xml") || head.startsWith("<")) return "application/xml";
  }
  return "application/octet-stream";
}

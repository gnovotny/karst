import { bytesToHex, sha256 } from "@karst/crypto";

/**
 * Deterministic row-id mint. A UUIDv8 derived from
 * sha256(`${mutationId}\x00${counter}`): content-free of row data and never
 * wall-clock ordered, so the same `(mutationId, counter)` pair mints the same
 * id on client and server (optimism identity). The version nibble is forced to
 * 8 and the two high bits of octet 8 to the RFC variant.
 */
export function mintRowId(mutationId: string, counter: number): string {
  const h = sha256(`${mutationId}\x00${counter}`).subarray(0, 16);
  h[6] = (h[6] & 0x0f) | 0x80; // UUIDv8: deterministic, content-free of row data, never wall-clock ordered
  h[8] = (h[8] & 0x3f) | 0x80; // RFC variant
  const x = bytesToHex(h);
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

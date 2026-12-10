import { bytesToHex, sha256 } from "@karst/crypto";
import type { SlotId } from "./site-table";

const SUFFIX = "#<module-scope>";
const ENCODER = new TextEncoder();

/** The slot of one module's scope record: `path#<module-scope>`. */
export function moduleScopeSlot(path: string): SlotId {
  return `${path}${SUFFIX}` as SlotId;
}

export function isModuleScopeSlot(slot: SlotId): boolean {
  return slot.endsWith(SUFFIX);
}

/**
 * The emitted spelling of one module-scope or wrap-moved binding: its key in
 * its file's module-scope record. Deterministic in the declaring file and the
 * declared name, so the compiler and the runtime (program client binding, the
 * interpreter installer) compute the same key without a shared table.
 */
export function moduleScopeBindingName(path: string, name: string): string {
  const tag = bytesToHex(sha256(ENCODER.encode(`${path}#${name}`))).slice(0, 32);
  return `${name}$${tag}`;
}

// packages/solid-kernel/signals/src/wiring/slot.ts — Karst-authored. Late-bound hook slot.
// A leaf module on purpose: core files import it and wiring/journal.ts or wiring/settling-cap.ts
// writes it, so installing either never enters the core's import cycle (journal → scheduler →
// core → scheduler was a TDZ error when a consumer imported the journal before the barrel). Null
// unless the journal or the settling cap is claimed; a bundle that never claims one carries only
// the guard sites in the core. A competing active claim is refused — the slot holds at most one
// owner.
import type { Wiring } from "./types.js";

export let wiring: Wiring | null = null;
let claim: object | null = null;

export function claimWiring(next: Wiring, token: object): void {
  if (claim !== null && claim !== token) {
    throw new Error("wiring: competing installation");
  }
  wiring = next;
  claim = token;
}

export function releaseWiring(token: object): void {
  if (claim !== token) {
    throw new Error("wiring: foreign dispose");
  }
  wiring = null;
  claim = null;
}

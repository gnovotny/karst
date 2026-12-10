// packages/solid-kernel/signals/src/wiring/breach-sites.ts — Karst-authored. Settling-cap breach sites.
// The bounded still-dirty site set a KST_SETTLING_ROUND_LIMIT_EXCEEDED breach reports. Shared by the journal and the
// journal-free settling cap, so both name the same sites the same way.

import type { ReactiveIdentity } from "../core/instrument.js";
import type { WiringHeap, WiringNode } from "./types.js";

export const TERMINAL_BREACH_SITE_LIMITS = Object.freeze({
  count: 256,
  utf8Bytes: 16 * 1024
});

export function utf8Bytes(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x80) bytes++;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

function collectTerminalHeapSites(
  heap: WiringHeap,
  identityFor: (n: WiringNode) => ReactiveIdentity | undefined,
  sites: ReactiveIdentity[],
  seen: Set<ReactiveIdentity>,
  state: { utf8Bytes: number; complete: boolean }
): void {
  for (let h = 0; h <= heap._max; h++) {
    for (let el = heap._heap[h]; el; el = el._nextHeap as typeof el) {
      const identity = identityFor(el);
      if (identity === undefined) {
        state.complete = false;
        continue;
      }
      if (seen.has(identity)) continue;
      const bytes = utf8Bytes(identity);
      if (
        sites.length >= TERMINAL_BREACH_SITE_LIMITS.count ||
        state.utf8Bytes + bytes > TERMINAL_BREACH_SITE_LIMITS.utf8Bytes
      ) {
        state.complete = false;
        continue;
      }
      seen.add(identity);
      sites.push(identity);
      state.utf8Bytes += bytes;
    }
  }
}

export function collectTerminalBreachSites(
  dirtyHeap: WiringHeap,
  identityFor: (n: WiringNode) => ReactiveIdentity | undefined
): Readonly<{ sites: readonly ReactiveIdentity[]; sitesComplete: boolean }> {
  const sites: ReactiveIdentity[] = [];
  const seen = new Set<ReactiveIdentity>();
  const state = { utf8Bytes: 0, complete: true };
  collectTerminalHeapSites(dirtyHeap, identityFor, sites, seen, state);
  sites.sort();
  return Object.freeze({
    sites: Object.freeze(sites),
    sitesComplete: state.complete
  });
}

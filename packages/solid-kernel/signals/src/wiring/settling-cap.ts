// packages/solid-kernel/signals/src/wiring/settling-cap.ts — Karst-authored. Settling cap without the journal.
// The scheduler asks the claimed wiring whether a public drain has run its settling rounds and,
// at a breach, halts the document. The journal answers per transaction while it records. A
// document that does not record the journal claims this instead, so a write cycle still halts
// with KST_SETTLING_ROUND_LIMIT_EXCEEDED. Every recording hook is a no-op; only the drain and round hooks do work.

import { identityOf } from "../core/instrument.js";
import { collectTerminalBreachSites } from "./breach-sites.js";
import { claimWiring, releaseWiring } from "./slot.js";
import type { JournalSettlingCapDiagnostic, Wiring } from "./types.js";

const MAX_INT32 = 0x7fffffff;

export interface SettlingCapConfig {
  /** Rounds one public drain may run before it breaches (default: 100). */
  readonly settlingRounds: number;
  readonly emit: (diagnostic: JournalSettlingCapDiagnostic) => void;
}

export interface SettlingCapSession {
  dispose(): void;
}

/** Claims the wiring slot for the settling cap alone. `dispose` releases it for the journal. */
export function installSettlingCap(config: SettlingCapConfig): SettlingCapSession {
  const limit = config.settlingRounds;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_INT32) {
    throw new RangeError("settling cap: settlingRounds must be an integer in [1, 2^31 - 1]");
  }
  const emit = config.emit;
  // Without transactions, KST_SETTLING_ROUND_LIMIT_EXCEEDED names the breached drain by its ordinal in the document.
  let drains = 0;
  let rounds = 0;
  const none = (): void => {};
  const cap: Wiring = {
    _certOn: false,
    _recomputeEnter: () => 0,
    _recomputeExit: none,
    _edge: none,
    _read: none,
    _commit: none,
    _signal: none,
    _disposeEnter: none,
    _disposeExit: none,
    _executorRetire: none,
    _round() {
      rounds++;
    },
    _overCap() {
      return rounds >= limit;
    },
    _breach(dirtyHeap) {
      const collected = collectTerminalBreachSites(dirtyHeap, identityOf);
      const diagnostic: JournalSettlingCapDiagnostic = Object.freeze({
        code: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
        fault: "user",
        repairId: "break-write-cycle",
        params: Object.freeze({
          transaction: String(drains),
          rounds,
          limit,
          sites: collected.sites,
          sitesComplete: collected.sitesComplete
        })
      });
      try {
        emit(diagnostic);
      } catch {
        // The scheduler halts after this returns. Observability failure cannot revive the drain.
      }
    },
    _drainOpen() {
      drains++;
      rounds = 0;
    },
    _drainClose: none,
    _transition: none,
    _asyncResume: none,
    _asyncTrimmed: none
  };
  const token = Object.create(null) as object;
  claimWiring(cap, token);
  let alive = true;
  return {
    dispose() {
      if (!alive) return;
      alive = false;
      releaseWiring(token);
    }
  };
}

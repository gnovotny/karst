// packages/solid-kernel/test/settling-cap.test.ts — Karst-authored. Journal-free settling cap.
// The breach case is last: it permanently halts this file's scheduler by design.
import { describe, expect, it } from "vitest";
import {
  clock,
  createEffect,
  createLoadingBoundary,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  createTrackedEffect,
  flush,
  getOwner,
  onSettled
} from "@solidjs/signals";
import { dirtyQueue } from "../signals/src/core/scheduler.js";
import { identityOf } from "../signals/src/core/instrument.js";
import { installJournal } from "../signals/src/wiring/journal.js";
import { installSettlingCap } from "../signals/src/wiring/settling-cap.js";
import { wiring } from "../signals/src/wiring/slot.js";
import { walk } from "../signals/src/wiring/walker.js";
import type { JournalSettlingCapDiagnostic } from "../signals/src/wiring/types.js";

/** Rounds (`GlobalQueue.flush` calls) `fn` drives. */
function rounds(fn: () => void): number {
  const start = clock;
  fn();
  return clock - start;
}

/** A chain of `links` effects, each copying its source into the next signal. */
function chain(links: number) {
  const values: Array<() => number> = [];
  const setters: Array<(value: number) => number> = [];
  const seen: number[] = [];
  const owner = createRoot(() => {
    for (let i = 0; i <= links; i++) {
      const [value, setValue] = createSignal(0, { ownedWrite: i !== 0 });
      values.push(value);
      setters.push(setValue);
    }
    for (let i = 0; i < links; i++) {
      createEffect(() => values[i]!(), v => { setters[i + 1]!(v); });
    }
    createEffect(() => values[links]!(), v => { seen.push(v); });
    return getOwner();
  });
  flush();
  return { owner, values, start: setters[0]!, seen };
}

describe("journal-free settling cap", () => {
  it("releases the wiring slot on dispose so the journal can claim it", () => {
    const cap = installSettlingCap({ settlingRounds: 100, emit: () => undefined });
    expect(wiring).not.toBeNull();
    expect(() => installJournal({
      limits: { closedTransactions: 10, retainedBytes: 1024 * 1024, activeTransactionBytes: 1024 },
      emit: () => undefined,
      canonicalInspection: { ownKeys: v => Reflect.ownKeys(v), bigintToString: v => String(v) }
    })).toThrow("wiring: competing installation");
    cap.dispose();
    expect(wiring).toBeNull();
    const journal = installJournal({
      limits: { closedTransactions: 10, retainedBytes: 1024 * 1024, activeTransactionBytes: 1024 },
      emit: () => undefined,
      canonicalInspection: { ownKeys: v => Reflect.ownKeys(v), bigintToString: v => String(v) }
    });
    journal.dispose();
  });

  it("refuses a settling limit outside [1, 2^31 - 1]", () => {
    for (const settlingRounds of [0, 1.5, 2 ** 31]) {
      expect(() => installSettlingCap({ settlingRounds, emit: () => undefined })).toThrow(RangeError);
    }
    expect(wiring).toBeNull();
  });

  // A settled runner's first run used to stage its own initialization; the next runner took that
  // staging for pending work and deferred, so a page mounting 80 Kobalte `Collapsible.Content`s
  // ran one onSettled per round into the cap (BUGS #1612).
  it("runs independent onSettled callbacks queued in one round in that round", () => {
    const ran: number[] = [];
    let dispose!: () => void;
    const used = rounds(() => {
      createRoot(d => {
        dispose = d;
        for (let i = 0; i < 80; i++) onSettled(() => void ran.push(i));
      });
      flush();
    });
    expect(ran).toHaveLength(80);
    expect(used).toBe(1);
    dispose();
  });

  it("does not hold an onSettled behind a tracked effect's first run", () => {
    const log: string[] = [];
    let dispose!: () => void;
    const used = rounds(() => {
      createRoot(d => {
        dispose = d;
        createTrackedEffect(() => void log.push("tracked"));
        onSettled(() => void log.push("settled"));
      });
      flush();
    });
    expect(log).toEqual(["tracked", "settled"]);
    expect(used).toBe(1);
    dispose();
  });

  it("settles as many nested onSettled callbacks as the cap has rounds under one boundary, each after its ref", () => {
    const diagnostics: JournalSettlingCapDiagnostic[] = [];
    const cap = installSettlingCap({ settlingRounds: 100, emit: d => diagnostics.push(d) });
    const seen: (string | undefined)[] = [];
    const LEVELS = 100;
    let dispose: (() => void) | undefined;
    try {
      // Kobalte's Collapsible.Content: a ref the render phase writes, an onSettled, and the next
      // level nested inside it.
      const level = (depth: number): string => {
        const [ref, setRef] = createSignal<string | undefined>(undefined, { ownedWrite: true });
        onSettled(() => {
          seen[depth] = ref();
        });
        createRenderEffect(() => `row ${depth}`, value => { setRef(value); }, { schedule: true });
        if (depth === LEVELS - 1) return "leaf";
        const inner = createMemo(() => level(depth + 1));
        return inner();
      };
      const used = rounds(() => {
        createRoot(d => {
          dispose = d;
          createRenderEffect(createLoadingBoundary(() => level(0), () => "fallback"), () => {});
        });
        flush();
      });
      expect(diagnostics).toEqual([]);
      expect(seen).toEqual(Array.from({ length: LEVELS }, (_, i) => `row ${i}`));
      expect(used).toBeLessThanOrEqual(3);
    } finally {
      dispose?.();
      cap.dispose();
    }
  });

  // A sibling's write used to hold every later settled callback of the same user queue, so 100
  // `onSettled(() => setMounted(true))` rows ran one per round into the cap (BUGS #6456).
  it("settles 100 onSettled callbacks that each write a signal within the cap, each after its ref", () => {
    const diagnostics: JournalSettlingCapDiagnostic[] = [];
    const cap = installSettlingCap({ settlingRounds: 100, emit: d => diagnostics.push(d) });
    const ROWS = 100;
    const seen: (string | undefined)[] = [];
    const shown: boolean[] = [];
    let dispose: (() => void) | undefined;
    try {
      const used = rounds(() => {
        createRoot(d => {
          dispose = d;
          for (let i = 0; i < ROWS; i++) {
            createMemo(() => {
              const [ref, setRef] = createSignal<string | undefined>(undefined, { ownedWrite: true });
              const [mounted, setMounted] = createSignal(false, { ownedWrite: true });
              onSettled(() => {
                seen[i] = ref();
                setMounted(true);
              });
              createRenderEffect(() => `row ${i}`, value => { setRef(value); }, { schedule: true });
              createRenderEffect(mounted, value => { shown[i] = value; });
            });
          }
        });
        flush();
      });
      expect(diagnostics).toEqual([]);
      expect(seen).toEqual(Array.from({ length: ROWS }, (_, i) => `row ${i}`));
      expect(shown).toEqual(Array.from({ length: ROWS }, () => true));
      expect(used).toBeLessThanOrEqual(3);
    } finally {
      dispose?.();
      cap.dispose();
    }
  });

  it("settles 100 unowned onSettled callbacks that each write a signal within two rounds", () => {
    const ROWS = 100;
    const shown: boolean[] = [];
    const setters: Array<(value: boolean) => boolean> = [];
    const dispose = createRoot(d => {
      for (let i = 0; i < ROWS; i++) {
        const [mounted, setMounted] = createSignal(false);
        setters.push(setMounted);
        createRenderEffect(mounted, value => { shown[i] = value; });
      }
      return d;
    });
    flush();
    const used = rounds(() => {
      for (let i = 0; i < ROWS; i++) onSettled(() => void setters[i]!(true));
      flush();
    });
    expect(shown).toEqual(Array.from({ length: ROWS }, () => true));
    expect(used).toBeLessThanOrEqual(2);
    dispose();
  });

  it("holds an onSettled behind a write staged before the user queue drains", () => {
    const log: string[] = [];
    let dispose!: () => void;
    const used = rounds(() => {
      createRoot(d => {
        dispose = d;
        const [x, setX] = createSignal(0, { ownedWrite: true });
        const doubled = createMemo(() => x() * 2);
        createRenderEffect(doubled, value => void log.push(`render ${value}`));
        // Its effect half writes in the render phase, before the user queue starts.
        createRenderEffect(() => true, () => { setX(1); }, { schedule: true });
        onSettled(() => void log.push(`settled ${doubled()}`));
      });
      flush();
    });
    expect(log).toEqual(["render 0", "render 2", "settled 2"]);
    expect(used).toBe(2);
    dispose();
  });

  it("halts a write cycle at the cap with KST_SETTLING_ROUND_LIMIT_EXCEEDED naming the still-dirty sites", async () => {
    const diagnostics: JournalSettlingCapDiagnostic[] = [];
    installSettlingCap({ settlingRounds: 100, emit: diagnostic => diagnostics.push(diagnostic) });
    // Each drain restarts the count: 99 links settle in one drain without a breach.
    const short = chain(99);
    short.start(3);
    flush();
    expect(short.seen).toEqual([0, 3]);
    expect(diagnostics).toEqual([]);

    const long = chain(100);
    const finalIdentity = identityOf(long.values[100]);
    const finalEffect = walk([long.owner]).edges
      .filter(edge => edge.producer === finalIdentity)
      .map(edge => edge.consumer)
      .at(-1);
    long.start(5);
    // The fire-and-forget microtask drain consumes the terminal halt after emission.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(long.seen).toEqual([0]);
    expect(long.values[99]!()).toBe(5);
    expect(long.values[100]!()).toBe(0);
    expect(diagnostics).toHaveLength(1);
    const [breach] = diagnostics;
    expect(breach).toMatchObject({
      code: "KST_SETTLING_ROUND_LIMIT_EXCEEDED",
      fault: "user",
      repairId: "break-write-cycle",
      params: { rounds: 100, limit: 100, sitesComplete: true }
    });
    expect(Number(breach!.params.transaction)).toBeGreaterThan(0);
    expect(typeof finalEffect).toBe("string");
    expect(breach!.params.sites).toContain(finalEffect);
    expect(breach!.params.sites).toEqual([...breach!.params.sites].sort());
    expect(dirtyQueue._max).toBeGreaterThanOrEqual(dirtyQueue._min);
  });
});

// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/solid/test/hydration-root-snapshot-scope-3504.spec.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check

/**
 * @vitest-environment jsdom
 *
 * #3504: a user-tier effect (onSettled / createEffect) fires during the
 * hydration pass and writes a signal read by a control-flow memo created on
 * the core `createMemo` (the way <Show> builds its condition). Nothing
 * hydration-aware ran under the root before that memo, so the lazily marked
 * snapshot scope did not cover it and the write cascaded live, mid-claim.
 * A root created while hydrating now marks the scope itself: the write is
 * held until hydration ends, then replays.
 */
import { describe, expect, test, afterEach } from "vitest";
import { flush, getOwner, onSettled, peekNextChildId, runWithOwner, createMemo as coreMemo } from "@solidjs/signals";
import { Loading } from "../src/client/flow.js";
import {
  enableHydration,
  sharedConfig,
  createRoot,
  createRenderEffect,
  createSignal,
  createEffect
} from "../src/client/hydration.js";

enableHydration();

function startHydration() {
  sharedConfig.hydrating = true;
  (sharedConfig as any).has = () => false;
  (sharedConfig as any).load = () => undefined;
  (sharedConfig as any).gather = () => {};
}

function stopHydration() {
  sharedConfig.hydrating = false;
  (sharedConfig as any).has = undefined;
  (sharedConfig as any).load = undefined;
  (sharedConfig as any).gather = undefined;
}

// A hydrating root whose only derived node is a core memo (no hydration-aware
// primitive marks the scope), with `write` fired from the user tier.
function mount(write: (set: () => void) => void) {
  const seen: number[] = [];
  createRoot(
    () => {
      const [toasts, setToasts] = createSignal<string[]>([]);
      const cond = coreMemo(() => toasts().length);
      createRenderEffect(
        () => cond(),
        v => {
          seen.push(v);
        }
      );
      write(() => setToasts(p => ["t", ...p]));
    },
    { id: "t" }
  );
  return seen;
}

describe("#3504 hydrating root marks the snapshot scope before its first child", () => {
  afterEach(() => stopHydration());

  test("onSettled write during the hydration pass is held until release", () => {
    startHydration();
    const seen = mount(set => {
      onSettled(() => {
        set();
      });
    });
    flush();
    // Held: the claim pass sees the server-rendered state only.
    expect(seen).toEqual([0]);
    stopHydration();
    flush();
    // Replayed once the pass is over.
    expect(seen).toEqual([0, 1]);
  });

  test("createEffect write during the hydration pass is held until release", () => {
    startHydration();
    const seen = mount(set => {
      createEffect(
        () => 1,
        () => {
          set();
        }
      );
    });
    flush();
    expect(seen).toEqual([0]);
    stopHydration();
    flush();
    expect(seen).toEqual([0, 1]);
  });

  test("outside hydration the root is a plain root: the write applies in the same flush", () => {
    const seen = mount(set => {
      onSettled(() => {
        set();
      });
    });
    flush();
    expect(seen).toEqual([0, 1]);
  });
});

describe("retained roots join their native hydration snapshot window", () => {
  afterEach(() => stopHydration());

  function detached(seen: number[], nested?: () => void) {
    const claimant = getOwner()!;
    return runWithOwner(null, () => createRoot(dispose => {
      const root = getOwner()!;
      root._idParent = claimant;
      const nextId = peekNextChildId(root);
      const unregister = sharedConfig.registerSnapshotScope?.(root);
      expect(unregister).toBeTypeOf("function");
      expect(peekNextChildId(root)).toBe(nextId);
      expect(root._parent).toBeNull();
      const [value, setValue] = createSignal(0, { ownedWrite: true });
      const cond = coreMemo(() => value());
      createRenderEffect(() => cond(), value => { seen.push(value); });
      createEffect(() => 1, () => { setValue(1); });
      nested?.();
      return { dispose, root, unregister };
    }, { id: claimant.id, transparent: true }))!;
  }

  test("nested detached roots hold writes and release without changing lifetime ancestry", () => {
    startHydration();
    const outerSeen: number[] = [], innerSeen: number[] = [];
    const retained: ReturnType<typeof detached>[] = [];
    const dispose = createRoot(dispose => {
      retained.push(detached(outerSeen, () => { retained.push(detached(innerSeen)); }));
      return dispose;
    }, { id: "retained" });
    try {
      flush();
      expect([outerSeen, innerSeen]).toEqual([[0], [0]]);
      stopHydration();
      flush();
      expect([outerSeen, innerSeen]).toEqual([[0, 1], [0, 1]]);
      expect(retained.every(({ root }) => root._parent === null && !root._snapshotScope)).toBe(true);
    } finally {
      for (const entry of retained) entry.dispose();
      dispose();
    }
  });

  test("disposal unregisters before claim release and later unregister is inert", () => {
    startHydration();
    const seen: number[] = [];
    let retained: ReturnType<typeof detached> | undefined;
    const dispose = createRoot(dispose => {
      retained = detached(seen);
      return dispose;
    }, { id: "disposed-retained" });
    try {
      expect(retained!.root._snapshotScope).toBe(true);
      expect(runWithOwner(retained!.root, () =>
        sharedConfig.registerSnapshotScope?.(retained!.root))).toBe(retained!.unregister);
      retained!.dispose();
      expect(retained!.root._snapshotScope).toBe(false);
      retained!.unregister?.();
      stopHydration();
      flush();
      expect(seen).toEqual([0]);
      expect(sharedConfig.registerSnapshotScope?.(retained!.root)).toBeUndefined();
    } finally {
      retained?.dispose();
      dispose();
    }
  });

  test("root and resumed boundary release their retained roots while another boundary stays pending", async () => {
    let resolveFirst!: () => void, resolveSecond!: () => void;
    const records: Record<string, unknown> = {
      isolation0: new Promise<void>(resolve => { resolveFirst = resolve; }),
      isolation1: new Promise<void>(resolve => { resolveSecond = resolve; }),
    };
    startHydration();
    sharedConfig.has = id => id in records;
    sharedConfig.load = id => records[id];
    const shell: number[] = [], first: number[] = [], second: number[] = [];
    const retained: ReturnType<typeof detached>[] = [];
    const dispose = createRoot(dispose => {
      for (const seen of [first, second]) {
        Loading({ fallback: "loading", get children() {
          retained.push(detached(seen));
          return "content";
        } });
      }
      retained.push(detached(shell));
      return dispose;
    }, { id: "isolation" });
    try {
      flush();
      expect(shell).toEqual([0]);
      // Native hydrate ends this pass but retains the page's record readers
      // while streamed boundaries are still pending.
      sharedConfig.hydrating = false;
      flush();
      expect(shell).toEqual([0, 1]);
      expect([first, second]).toEqual([[], []]);
      expect(sharedConfig.done).toBe(false);

      resolveFirst();
      await Promise.resolve();
      await Promise.resolve();
      flush();
      expect(first).toEqual([0, 1]);
      expect(second).toEqual([]);
      expect(sharedConfig.done).toBe(false);

      resolveSecond();
      await Promise.resolve();
      await Promise.resolve();
      flush();
      expect(second).toEqual([0, 1]);
      expect(first).toEqual([0, 1]);
      expect(sharedConfig.done).toBe(true);
    } finally {
      for (const entry of retained) entry.dispose();
      dispose();
    }
  });
});

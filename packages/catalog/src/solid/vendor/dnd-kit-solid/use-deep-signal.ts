// Solid 2 port of @dnd-kit/solid@0.5.3 (MIT, see LICENSE): hooks/useDeepSignal.ts.
//
// dnd-kit keeps its state in @preact/signals-core signals. This bridges the properties a Solid
// read touches: a preact effect watches them and bumps a Solid signal when one changes.
// Port notes: the single-argument effect becomes compute (`tracker`) + apply (returns the
// cleanup); the bump signal is `ownedWrite`, since dnd-kit can change state from inside a Solid
// effect's apply (a sortable's index assignment) and the preact effect then writes synchronously.
import { effect, signal, untracked } from "@dnd-kit/state";
import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";

/** Re-run Solid readers when a signal property they read on `target` changes. */
export function useDeepSignal<T extends object | null | undefined>(
  target: Accessor<T>,
): Accessor<T> {
  const [dirty, setDirty] = createSignal(0, { ownedWrite: true });
  const tracker = createMemo(() => ({
    target: target(),
    tracked: new Map<string | symbol, unknown>(),
    propertyCount: signal(0),
    active: false,
    queued: false,
  }));

  createEffect(tracker, (current) => {
    const { target, tracked, propertyCount } = current;
    if (!target) return;
    current.active = true;
    const dispose = effect(() =>
      untrack(() => {
        void propertyCount.value;
        let stale = false;
        for (const [key, value] of tracked) {
          const latest = (target as Record<string | symbol, unknown>)[key];
          if (!Object.is(value, latest)) {
            stale = true;
            tracked.set(key, latest);
          }
        }
        if (stale) untracked(() => setDirty((value) => value + 1));
      }),
    );
    return () => {
      current.active = false;
      dispose();
    };
  });

  return () => {
    const current = tracker();
    const { target, tracked } = current;
    void dirty();
    return target
      ? new Proxy(target, {
          get(target, key) {
            const value = (target as Record<string | symbol, unknown>)[key];
            // Later reads must not overwrite the observer's baseline.
            if (!tracked.has(key)) {
              tracked.set(key, value);
              if (current.active && !current.queued) {
                current.queued = true;
                // Refresh the preact effect's dependencies after the current render.
                queueMicrotask(() => {
                  current.queued = false;
                  if (current.active) current.propertyCount.value = tracked.size;
                });
              }
            }
            return value;
          },
        })
      : target;
  };
}

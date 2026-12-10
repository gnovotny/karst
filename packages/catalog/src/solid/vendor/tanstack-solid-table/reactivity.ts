import { batch, createAtom } from "@tanstack/store";
import type { Atom, ReadonlyAtom, Subscription } from "@tanstack/store";
import { createSignal, untrack } from "solid-js";
import type { TableAtomOptions, TableReactivityBindings } from "@tanstack/table-core/reactivity";

// Solid 2 port. The 1.x adapter backed table atoms with Solid signals and memos. Solid 2 defers a
// signal write until the next flush (`setX(v); x()` still returns the old value), while table-core
// writes an atom and reads it back in the same call stack. Atoms are therefore TanStack Store atoms,
// which update synchronously, and each carries a Solid version signal that its `get` reads, so Solid
// computations that read table state re-run when it changes.
function tracked<A extends ReadonlyAtom<unknown>>(atom: A, subscriptions: Set<Subscription>): A {
  // Store notifications can arrive inside an owned scope (createTable runs in a component body),
  // so this internal signal opts into owned writes.
  const [version, setVersion] = createSignal(0, { ownedWrite: true });
  subscriptions.add(atom.subscribe(() => setVersion((value) => value + 1)));
  const read = atom.get;
  atom.get = () => {
    version();
    return read();
  };
  return atom;
}

/**
 * Creates the table-core reactivity bindings used by the Solid adapter.
 *
 * Table atoms are TanStack Store atoms bridged into Solid tracking (see above). The options store
 * stays an atom too, because row-model APIs read `table.options` directly during render.
 */
export function solidReactivity(): TableReactivityBindings {
  const subscriptions = new Set<Subscription>();

  return {
    createOptionsStore: true,
    wrapExternalAtoms: false,
    addSubscription: (subscription) => {
      subscriptions.add(subscription);
    },
    unmount: () => {
      subscriptions.forEach((s) => s.unsubscribe());
      subscriptions.clear();
    },
    schedule: (fn) => queueMicrotask(() => fn()),
    createReadonlyAtom: <T>(fn: () => T, options?: TableAtomOptions<T>): ReadonlyAtom<T> =>
      tracked(
        createAtom(() => fn(), { compare: options?.compare }),
        subscriptions,
      ),
    createWritableAtom: <T>(value: T, options?: TableAtomOptions<T>): Atom<T> =>
      tracked(createAtom(value, { compare: options?.compare }), subscriptions),
    untrack,
    batch,
  };
}

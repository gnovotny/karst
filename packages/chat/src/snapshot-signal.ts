// A signal for a large immutable snapshot, such as a conversation's reducer state.
//
// The page's reactive journal hashes the value of every signal commit that holds an object, within
// a 4 MiB scratch budget (`solid-kernel` `wiring/journal.ts` `_commit`). A reducer state carries
// every message and tool result, so a long conversation exceeds that budget on each change and the
// browser reports KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED for every update. The snapshot therefore lives outside the signal; the
// signal carries only a change counter, which the journal records as a number.

import { createSignal, type Accessor } from "solid-js";

/**
 * Returns a reader that tracks like a signal and a writer that publishes `next` when it is a
 * different object. Unlike a signal, the reader returns the latest written snapshot at once, also
 * before the next flush.
 */
export function createSnapshotSignal<T>(initial: T): readonly [Accessor<T>, (next: T) => void] {
  let current = initial;
  let changes = 0;
  const [version, setVersion] = createSignal(changes);
  const read = (): T => {
    version();
    return current;
  };
  const write = (next: T): void => {
    if (next === current) return;
    current = next;
    changes += 1;
    setVersion(changes);
  };
  return [read, write];
}

/**
 * A snapshot read field by field (BUGS #6621): returns an object whose every field in `keys` reads
 * that field of the latest written snapshot, and a writer. Each field tracks like a snapshot signal
 * of its own: the writer bumps the counter of each field that holds another value (`Object.is`), so
 * a computation that reads `connection` re-runs when it changes, not on every streamed delta (a new
 * `messages`). One object for the writer's life: read its fields or pass it to a function that
 * reads them, but never keep it or key a cache with it as a snapshot.
 */
export function createSnapshotFields<T extends object>(
  initial: T,
  keys: readonly (keyof T)[],
): readonly [T, (next: T) => void] {
  let current = initial;
  const fields = {} as T;
  const bumps = keys.map((key) => {
    let changes = 0;
    const [version, setVersion] = createSignal(changes);
    Object.defineProperty(fields, key, {
      enumerable: true,
      get: () => {
        version();
        return current[key];
      },
    });
    return (previous: T): void => {
      if (Object.is(previous[key], current[key])) return;
      changes += 1;
      setVersion(changes);
    };
  });
  Object.freeze(fields);
  const write = (next: T): void => {
    if (next === current) return;
    const previous = current;
    current = next;
    for (const bump of bumps) bump(previous);
  };
  return [fields, write];
}

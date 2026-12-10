// Field-by-field reads of a state written whole (BUGS #6621): a computation re-runs for a field it
// read that changed, never misses one, and an imperative read is current before the next flush.
import { createEffect, createRoot, flush } from "solid-js";
import { expect, test } from "vitest";

import { createSnapshotFields, createSnapshotSignal } from "../src/snapshot-signal";
import { HELM_STATE_KEYS, helmStateFields } from "../src/state-fields";
import { initialHelmState, type HelmState } from "../src/state";

const withMessage = (state: HelmState, key: string): HelmState => ({
  ...state,
  messages: [...state.messages, { role: "user", key, parts: [], timestamp: 0 } as never],
});

interface Fields {
  readonly fields: HelmState;
  readonly write: (next: HelmState) => void;
}

const sources: readonly (readonly [string, () => Fields])[] = [
  [
    // Helm's binding: the writer bumps each changed field.
    "createSnapshotFields",
    () => {
      const [fields, write] = createSnapshotFields(initialHelmState, HELM_STATE_KEYS);
      return { fields, write };
    },
  ],
  [
    // `ChatProvider` without a binding's fields: a memo per field over the state's snapshot signal.
    "helmStateFields",
    () => {
      const [state, write] = createSnapshotSignal(initialHelmState);
      return { fields: helmStateFields(state), write };
    },
  ],
];

for (const [name, make] of sources)
  test(`${name}: a write re-runs only the readers of a changed field; none is lost`, () => {
    const runs = { connection: 0, messages: 0 };
    const seen = { connection: [] as string[], messages: [] as number[] };
    const { fields, write, dispose } = createRoot((dispose) => {
      const made = make();
      // Counted in the compute half: a re-run there is the work a field read saves.
      createEffect(
        () => {
          runs.connection += 1;
          return made.fields.connection;
        },
        (connection) => {
          seen.connection.push(connection);
        },
      );
      createEffect(
        () => {
          runs.messages += 1;
          return made.fields.messages.length;
        },
        (count) => {
          seen.messages.push(count);
        },
      );
      return { ...made, dispose };
    });
    let state = initialHelmState;
    const apply = (next: HelmState): void => {
      state = next;
      write(next);
      // Imperative reads are current before the flush.
      expect(fields.connection).toBe(next.connection);
      expect(fields.messages).toBe(next.messages);
      flush();
    };
    flush();
    // Two deltas: new messages, the same connection.
    apply(withMessage(state, "a"));
    apply(withMessage(state, "b"));
    expect(runs).toEqual({ connection: 1, messages: 3 });
    // A connection change with the same messages.
    apply({ ...state, connection: "running" });
    expect(runs).toEqual({ connection: 2, messages: 3 });
    // Both in one write, then the same state again: nothing changes.
    apply(withMessage({ ...state, connection: "idle" }, "c"));
    apply(state);
    dispose();
    expect(seen).toEqual({ connection: ["idle", "running", "idle"], messages: [0, 1, 2, 3] });
  });

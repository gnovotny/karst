// Field-by-field reads of a snapshot accessor (BUGS #6621). A conversation's reducer state is one
// object, replaced on every streamed delta: a computation that reads `state().connection` re-runs
// on every delta, though only `messages` changed. `fieldsOf` gives each field its own memo, so
// that computation re-runs only when `connection` is another value.
//
// Example: `const fields = helmStateFields(controller.state)`; a computation that reads
// `fields.connection`, or calls `nextStepsShown(fields, …)`, re-runs for a field it read, not for a
// text delta (a new `messages`, the same `connection`).

import { createMemo, getObserver, type Accessor } from "solid-js";

import { initialHelmState, type HelmState } from "./state";

/**
 * An object whose every field in `keys` reads that field of `source`'s object, made under the
 * caller's owner. Read in a computation, a field is a memo: the computation re-runs only when the
 * field holds another value (`Object.is`). The memo computes on its first read and drops its
 * dependency while nothing reads it (`lazy`), so a field no computation reads costs nothing per
 * change of `source`. Read outside a computation (a send handler), a field reads `source` itself,
 * so it is current also before the next flush. One object for the owner's life: read its fields,
 * pass it to a function that reads them, but never keep it or key a cache with it as a snapshot.
 */
export function fieldsOf<T extends object>(source: Accessor<T>, keys: readonly (keyof T)[]): T {
  const fields = {} as T;
  for (const key of keys) {
    const memo = createMemo(() => source()[key], { lazy: true });
    Object.defineProperty(fields, key, {
      enumerable: true,
      get: () => (getObserver() === null ? source()[key] : memo()),
    });
  }
  return Object.freeze(fields);
}

/** Every field of a conversation's reducer state. */
export const HELM_STATE_KEYS = Object.freeze(Object.keys(initialHelmState) as (keyof HelmState)[]);

/** `fieldsOf` over a conversation's reducer state. */
export function helmStateFields(state: Accessor<HelmState>): HelmState {
  return fieldsOf(state, HELM_STATE_KEYS);
}

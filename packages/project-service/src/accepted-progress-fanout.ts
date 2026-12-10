/**
 * Late-bound accepted-history progress listeners.
 *
 * Accepted history takes one `observeProgress` callback when it is created,
 * before the runtime composes owners such as program reconciliation.
 * The session passes `emit` as that callback and exposes `subscribe`, so an
 * owner created later still sees every later `acceptance` and `delivered` event.
 *
 * A listener must only schedule work. `emit` isolates each listener: a throw
 * never reaches accepted history and never skips the remaining listeners.
 */
import type { AcceptedProjectProgressEventV1 } from "@karst/authoring/project-session";

export type AcceptedProgressListener = (event: AcceptedProjectProgressEventV1) => void;

export interface AcceptedProgressFanout {
  emit(event: AcceptedProjectProgressEventV1): void;
  /** Returns the unsubscribe function. */
  subscribe(listener: AcceptedProgressListener): () => void;
}

export function createAcceptedProgressFanout(): AcceptedProgressFanout {
  const listeners = new Set<AcceptedProgressListener>();
  return Object.freeze({
    emit(event: AcceptedProjectProgressEventV1): void {
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch {
          // Observation cannot change accepted-history ownership.
        }
      }
    },
    subscribe(listener: AcceptedProgressListener): () => void {
      // A wrapper keeps two subscriptions of one function independent.
      const entry: AcceptedProgressListener = (event) => listener(event);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
  });
}

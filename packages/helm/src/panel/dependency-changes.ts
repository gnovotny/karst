// The chat's view of held dependency changes (`DependencyChangesContext`): how each ended, read
// from the dependency status's `ended`, and Review, which opens the Packages section's dialog. A
// status is read only while a mounted step waits on an ending not yet known, and again on each
// activity notice until every such ending is known.
import type { DependencyChanges } from "@karst/chat/dependency-changes";
import type { DependencyEnding, DependencyEndings } from "@karst/chat/activity-model";
import { createSignal } from "solid-js";
import type { DependencyChannel } from "./dependency-channel";
import { requestDependencyReview } from "./dependency-review";

export function createDependencyChanges(
  channel: DependencyChannel,
  document: Document,
): DependencyChanges & { dispose(): void } {
  const [endings, setEndings] = createSignal<DependencyEndings>(new Map());
  // The same map, current at once: a signal write reads its old value until the next flush.
  let known: DependencyEndings = new Map();
  // How many mounted steps wait on each change.
  const watched = new Map<string, number>();
  let unsubscribe: (() => void) | undefined;
  let reading = false;
  let again = false;
  let disposed = false;

  const waiting = (): boolean => {
    for (const changeId of watched.keys()) if (!known.has(changeId)) return true;
    return false;
  };
  const read = async (): Promise<void> => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    const reply = await channel.status();
    reading = false;
    if (disposed) return;
    if (reply.kind === "served") {
      const { ended, waiting } = reply.value;
      const fresh = new Map<string, DependencyEnding>();
      for (const result of ended)
        if (!known.has(result.changeId)) fresh.set(result.changeId, result);
      // A watched change neither waiting nor ended is one the service no longer knows.
      for (const changeId of watched.keys())
        if (!known.has(changeId) && !fresh.has(changeId) && !waiting.includes(changeId))
          fresh.set(changeId, "lost");
      if (fresh.size > 0) {
        known = new Map([...known, ...fresh]);
        setEndings(known);
      }
    }
    if (again) {
      again = false;
      void read();
      return;
    }
    sync();
  };
  /** Listens while a watched ending is unknown; stops once none is. */
  const sync = (): void => {
    if (disposed) return;
    if (!waiting()) {
      unsubscribe?.();
      unsubscribe = undefined;
      return;
    }
    if (unsubscribe !== undefined) return;
    // The subscription's replay is not a notice: the read below covers it.
    let replaying = true;
    unsubscribe = channel.subscribe(() => {
      if (!replaying) void read();
    });
    replaying = false;
    void read();
  };
  return {
    endings,
    watch(changeId) {
      watched.set(changeId, (watched.get(changeId) ?? 0) + 1);
      queueMicrotask(sync);
      return () => {
        const count = (watched.get(changeId) ?? 1) - 1;
        if (count === 0) watched.delete(changeId);
        else watched.set(changeId, count);
        queueMicrotask(sync);
      };
    },
    review(changeId) {
      requestDependencyReview(document, changeId);
    },
    dispose() {
      disposed = true;
      unsubscribe?.();
      unsubscribe = undefined;
    },
  };
}

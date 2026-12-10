import type { ReloadStateCapsule, ReloadStateIntegrityReason, ReloadStatePort } from "@karst/atlas";

/**
 * An in-memory reload-state port over one slot. It outlives a simulated document death, as the
 * host's storage record does, and clears only the exact capsule object it holds, as
 * `browser-shell/src/project-exact-reload.ts` does.
 */
export interface ReloadSlot extends ReloadStatePort {
  put(capsule: ReloadStateCapsule): void;
  held(): ReloadStateCapsule | undefined;
}

export function reloadSlot(
  projectId: string,
  options: { readonly fault?: ReloadStateIntegrityReason } = {},
): ReloadSlot {
  let capsule: ReloadStateCapsule | undefined;
  return {
    projectId,
    put(next) {
      capsule = next;
    },
    held: () => capsule,
    inspect() {
      if (options.fault !== undefined) return { outcome: "integrity-fault", reason: options.fault };
      return capsule === undefined ? { outcome: "empty" } : { outcome: "capsule", capsule };
    },
    clear(expected) {
      if (capsule === undefined) return { outcome: "empty" };
      if (expected !== capsule) return { outcome: "refused", reason: "stale-clear" };
      capsule = undefined;
      return { outcome: "cleared" };
    },
  };
}

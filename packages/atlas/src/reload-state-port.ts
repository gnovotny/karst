/**
 * The reload-state port the client lane imports a capsule through.
 *
 * `@karst/client-compiler` cannot import `@karst/browser-shell`, so the
 * contract lives here, on the package both sides depend on. The one
 * implementation is `browser-shell/src/project-exact-reload.ts`, which reads the
 * capsule from the host-verified exact-reload record.
 *
 * A CAPSULE CARRIES NO AUTHORITY. It names a reload scope, a predecessor image
 * and a continuity policy. It carries no activation decision, no primitive
 * values, and no claim that a revision is certified; certified activation
 * remains the only authority, and the importer treats a capsule as data it may
 * refuse, never as permission to run.
 */

/**
 * Explicit hybrid lineage for a document that is not fully described by one
 * image: last fully installed revision, a partial successor with its failed
 * slots, and the last image this document observed.
 *
 * Classification is an exact state transition, not match-any. Lineage without
 * partial failure admits only `expected === installedImageId`. Lineage with
 * `failedSuccessorId` and nonempty `failedSlots` admits only
 * `expected === failedSuccessorId` whose write set (`deltas.slot ∪ removed`)
 * covers every failed slot. `lastObservedImageId` is recorded and is never an
 * admission identity. `failedSuccessorId` xor nonempty `failedSlots` is
 * structurally inconsistent and is refused at admission.
 * `capsule.predecessorImageId` must equal `failedSuccessorId` when partial,
 * otherwise `installedImageId`; a disagreement is structurally malformed
 * (KST_RELOAD_STATE_REFUSED) and retains the capsule. Lineage is required; absence is malformed,
 * not an older capsule.
 */
export interface ReloadLineage {
  readonly installedImageId: string;
  readonly failedSuccessorId: string | null;
  readonly failedSlots: readonly string[];
  readonly lastObservedImageId: string;
}

/**
 * The bounded active capsule. Binds the reload scope, the predecessor image
 * and the continuity policy so the activated successor can decide for itself
 * whether this exact-reload handoff is admissible.
 *
 * `projectId` is the reload-state fence — the durable application reload scope
 * (`ReloadScopeId`) the port speaks for.
 * It is not `RevisionManifest.projectId`, which is a styled session-head hash
 * and moves on every accept. Native Solid pairs are not Karst-carried.
 */
export interface ReloadStateCapsule {
  readonly projectId: string;
  readonly predecessorImageId: string;
  readonly continuityPolicyId: string;
  readonly lineage: ReloadLineage;
}

/** Why a capsule is refused. Every reason retains the record and stops the boot. */
export type ReloadStateIntegrityReason =
  | "malformed"
  | "cross-project"
  | "non-crossable"
  | "predecessor-mismatch"
  | "failed-installation";

/**
 * A coded note the importer raises. Field-for-field the shape
 * `ClientRevisionBootDiagnostic` already requires: a code, a message, string
 * params, an explicit fault class and a typed repair id.
 */
export interface ReloadStateNote {
  readonly code: string;
  readonly message: string;
  readonly params: Readonly<Record<string, string>>;
  readonly fault: "user" | "system";
  readonly repairId: string;
}

/**
 * What `clear` did.
 *
 * It used to be `void`, so the importer's `commit()` could not tell a freed slot
 * from a medium that refused to free it. The refusal was reported and the boot
 * marked the revision live and successful anyway, leaving a CONSUMED capsule in
 * the active slot for the next boot to install over whatever the author typed
 * since. `outcome: "empty"` and `"not-mine"` are not failures.
 */
export type ReloadStateClearResult =
  | { readonly outcome: "cleared" }
  | { readonly outcome: "empty" }
  | { readonly outcome: "not-mine" }
  | { readonly outcome: "refused"; readonly reason: ReloadStateIntegrityReason | "stale-clear" };

/**
 * What the active boot slot holds.
 *
 * The importer needs all three arms and not `read()`'s two: "the slot was empty"
 * and "the slot holds something we refuse" are different boots. The first boots
 * clean, the second retains and stops, and collapsing them would turn a refusal
 * into a silent cold start.
 */
export type ReloadStateInspection =
  | { readonly outcome: "empty" }
  | { readonly outcome: "capsule"; readonly capsule: ReloadStateCapsule }
  | { readonly outcome: "integrity-fault"; readonly reason: ReloadStateIntegrityReason };

/**
 * The reload-state port, as the lane's importer calls it.
 *
 * The port holds no in-memory state of its own; the capsule survives the
 * document replacement in the host's storage medium.
 */
export interface ReloadStatePort {
  /** The reload scope this port speaks for. A capsule for any other scope is refused. */
  readonly projectId: string;
  /** The boot's single read of the record, with a refusal kept distinct from an empty slot. */
  inspect(): ReloadStateInspection;
  /**
   * Clear the capsule. The importer calls this only after a successful boot.
   *
   * `expected` is the compare-and-clear fence: the exact admitted capsule. A
   * bare `clear()` would delete whatever the slot holds *now*, which is not
   * provably the capsule the caller imported. The port refuses with
   * `reason: "stale-clear"` when `expected` does not match the occupant.
   */
  clear(expected: ReloadStateCapsule): ReloadStateClearResult;
}

/** KST_RELOAD_STATE_REFUSED: a refused reload capsule. The record is retained and the boot stops. */
export function reloadStateIntegrityNote(
  reason: ReloadStateIntegrityReason,
  params: Readonly<Record<string, string>> = {},
): ReloadStateNote {
  return Object.freeze({
    code: "KST_RELOAD_STATE_REFUSED",
    message: `reload state refused: ${reason}`,
    params: Object.freeze({ reason, ...params }),
    fault: "system" as const,
    repairId: "report-system-fault",
  });
}

/**
 * The values a host hands the lane for the reload identity handoff, as one
 * member on {@link ClientRevisionBootPorts}. A host without a pending exact
 * reload omits it; the lane then reads no capsule.
 */
export interface ClientReloadStateCarry {
  readonly port: ReloadStatePort;
}

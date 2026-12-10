// The reload carry TRANSACTION.
//
// WHAT THIS IS. A successor whose library hash differs from the copy this document already
// evaluated cannot be loaded into it, so the client reports KST_CLIENT_REVISION_DELIVERY_REFUSED `reload-required` and
// replaces the document only through `ClientExactReloadPort`. The page then dies.
// Everything in memory dies with it — the client store and the live Solid graph. The exact-reload
// record (`browser-shell/src/project-exact-reload.ts`) is the only thing that crosses: bytes in a
// browser storage medium. This module is the two ends of that crossing —
// {@link buildReloadCapsule} before replacement, {@link beginReloadImport} inside the next certified
// activation — and nothing else.
//
// WHY IT IS ITS OWN MODULE. `runtime/{boot,install,chain,patch-transaction}.ts` are the install
// chokepoint. So this module ships the decision and the installation as pure or injected entry
// points and gives that chokepoint a call site, the same shape `site-migration.ts` uses. It
// installs nothing on import, registers no global, and is on no barrel.
//
// WHERE IT IS WIRED — both ends live in `runtime/boot.ts` and the port arrives on
// `ClientRevisionBootPorts.reloadState`, which the shell glue forwards:
//
//   1 · `deliberateReload` — boot's door to `ClientExactReloadPort`. `bootOnce`'s own
//       `reload-required` branch calls it, and so does the patch loader through the same
//       prepare/replace sequence. That makes one write site for the exact-replacement paths
//       rather than three that can drift. The capsule is stamped with the image the document
//       is actually running (the loader's installed image after any patch, not the cold one).
//
//   2 · `beginReloadCarry` — called in `bootOnce` AFTER `installClientExecution()` and only after
//       `validateRevisionManifest`, because certified activation is the authority and a capsule is
//       never a substitute for it. `"stop"` returns without importing the library; every other exit
//       before the mount goes through `abortBoot`; `commit()` runs after `render()` returns and a
//       refused compare-and-clear is a failed activation, not a void success.
//
// WHAT A CAPSULE IS NOT. It carries no activation decision and no claim that a revision is
// certified. This module reads project, predecessor image, continuity policy, and lineage,
// and treats every one as a claim it may refuse. Nothing in a capsule can make a
// revision run, and nothing here consults one before the manifest has been admitted.
//
// THE PACKAGE EDGE. `@karst/client-runtime` cannot import `@karst/browser-shell`. The port's
// contract and its KST_RELOAD_STATE_REFUSED note live on `@karst/atlas` (`atlas/src/reload-state-port.ts`).
import {
  reloadStateIntegrityNote,
  type ReloadLineage,
  type ReloadStateCapsule,
  type ReloadStateIntegrityReason,
  type ReloadStateNote,
  type ReloadStatePort,
} from "@karst/atlas";

import type { LoaderDiagnostic } from "./patch-loader";

/**
 * The identity of the CARRY RULES this client build speaks, written into every capsule and checked by
 * the successor. A mismatch is `non-crossable`.
 *
 * WHY IT IS NOT THE LIBRARY HASH, which is the tempting answer. A library-hash change is precisely
 * what CAUSES exact replacement, so a policy id derived from it would never match across the
 * crossing it exists to guard. The capsule is identity-only — project, predecessor, policy, and
 * lineage — and native Solid pairs are not Karst-carried. What must be stable across the
 * replacement is the meaning of that identity record, not the build that wrote it.
 *
 * BUMP THIS when a capsule written by the previous build would be MISREAD by this one: the
 * predecessor and lineage tokens, or the exact predecessor and write-set admission they imply.
 * Do not bump it for an unrelated client change — that throws away every live identity record on
 * the next reload for nothing.
 */
export const RELOAD_CONTINUITY_POLICY_ID = "client-executor.reload-carry.v2-native";

// ─── Export: building the capsule before the reload ──────────────────────────

export interface ReloadCapsuleInput {
  /**
   * Reload-state fence, not `RevisionManifest.projectId`. The client stamps the
   * composed port's `projectId` (durable author-application scope).
   */
  readonly projectId: string;
  /** The image whose document is being replaced. The successor checks its own predecessor against it. */
  readonly predecessorImageId: string;
  /** Hybrid lineage for failed-slot history. Required; absence is not an older capsule. */
  readonly lineage: ReloadLineage;
  /** Defaults to {@link RELOAD_CONTINUITY_POLICY_ID}; a parameter only so a test can force a mismatch. */
  readonly continuityPolicyId?: string;
}

export type ReloadCapsuleBuild =
  | Readonly<{ ok: true; capsule: ReloadStateCapsule }>
  | Readonly<{ ok: false; diagnostic: LoaderDiagnostic }>;

/**
 * Build the exact-successor reload capsule. Native Solid pairs are not
 * Karst-carried; the payload is project, predecessor, policy, and lineage.
 */
export function buildReloadCapsule(input: ReloadCapsuleInput): ReloadCapsuleBuild {
  return Object.freeze({
    ok: true as const,
    capsule: Object.freeze({
      projectId: input.projectId,
      predecessorImageId: input.predecessorImageId,
      continuityPolicyId: input.continuityPolicyId ?? RELOAD_CONTINUITY_POLICY_ID,
      lineage: input.lineage,
    }),
  });
}

// ─── Import: the transaction inside certified activation ─────────────────────

export interface ReloadImportInput {
  /**
   * The restated client-facing port. Its `clear` takes the COMPARE-AND-CLEAR argument the concrete
   * port implements: `commit()` clears the slot at the end of a boot that read it at the start, so
   * a bare `clear()` would delete whatever the slot holds NOW rather than provably the capsule that
   * was imported. The local widening that used to stand here is gone — the restatement carries the
   * fence itself. Note the limit TypeScript imposes either way: a no-argument `clear` is assignable
   * to this signature, so the type documents the requirement but cannot enforce it. The one port
   * that exists fences.
   */
  readonly port: ReloadStatePort;
  /**
   * Reload-state fence the composed port speaks for. Compared to
   * `capsule.projectId`; a mismatch is KST_RELOAD_STATE_REFUSED `cross-project`.
   */
  readonly projectId: string;
  /**
   * The image the activated successor declares as its predecessor
   * (`PatchManifest.predecessorImageId`). A cold activation authorizes no carry and passes `""`,
   * which no capsule can match: the boot stops with `predecessor-mismatch`.
   */
  readonly predecessorImageId: string;
  /**
   * The activated successor's write set: `PatchManifest.deltas[].slot ∪ removed`.
   *
   * Partial-failure lineage admits only when this set covers every `failedSlots` entry. Absent on a
   * cold activation, which covers nothing.
   */
  readonly writeSlots?: readonly string[];
  readonly continuityPolicyId?: string;
  readonly report: (note: ReloadStateNote) => void;
}

type ReloadImportOutcome =
  /** Nothing to install: the slot was empty. Boot proceeds. */
  | "clean"
  /** Exact predecessor and write-set admission matched. `commit()` after the boot succeeds; `abort()` if it does not. */
  | "imported"
  /** Integrity fault. The capsule is retained, the note is raised, and the boot must not proceed. */
  | "stop";

/**
 * What {@link ReloadImportSession.commit} did.
 *
 * Compare-and-clear used to report a refusal and return `void`, so certified
 * activation marked the successor live over a slot that still held the imported
 * identity record (or a later occupant). `empty` and `not-mine` from the port
 * are not failures: the slot is already free, or holds another project's
 * capsule this boot must not delete.
 */
export type ReloadImportCommitResult =
  | { readonly outcome: "committed" }
  | {
      readonly outcome: "refused";
      readonly reason: ReloadStateIntegrityReason | "stale-clear";
    };

export interface ReloadImportSession {
  readonly outcome: ReloadImportOutcome;
  /** Set when {@link outcome} is `"stop"`. */
  readonly reason?: ReloadStateIntegrityReason;
  /**
   * Clear the active capsule after a successful mount. Idempotent. A no-op
   * `{ outcome: "committed" }` for every import outcome but `"imported"` — an
   * unimported capsule is not this boot's to delete. A refused compare-and-clear
   * is a failed settlement: the caller must not report a successful activation
   * or retire a predecessor.
   */
  commit(): ReloadImportCommitResult;
  /**
   * The boot failed after exact predecessor and write-set admission: retain the identity
   * capsule and raise `failed-installation`. Native pairs are not Karst-carried; abort
   * leaves the record in the active slot so the next attempt can consume it whole.
   */
  abort(detail?: string): void;
}

const COMMITTED: ReloadImportCommitResult = Object.freeze({ outcome: "committed" as const });

function inertSession(
  outcome: "clean" | "stop",
  reason?: ReloadStateIntegrityReason,
): ReloadImportSession {
  return Object.freeze({
    outcome,
    reason,
    commit(): ReloadImportCommitResult {
      /* nothing was imported, so nothing is this boot's to clear */
      return COMMITTED;
    },
    abort(): void {
      /* nothing was installed, so there is nothing to undo and nothing new to report */
    },
  });
}

/**
 * Exact predecessor proof. `lastObservedImageId` is never an admission identity — it may name a
 * refused image that never landed. `capsule.predecessorImageId` cannot bypass lineage: a hybrid
 * capsule is judged by the lineage token, and that token must agree with the stamped predecessor.
 *
 *  · lineage without partial failure — `expected === installedImageId`
 *  · lineage with `failedSuccessorId` and nonempty `failedSlots` — `expected === failedSuccessorId`
 *    AND `writeSlots` covers every failed slot
 *  · `failedSuccessorId` xor nonempty `failedSlots` — structurally inconsistent (`malformed`)
 *  · `predecessorImageId` ≠ (`failedSuccessorId` when partial, else `installedImageId`) —
 *    structurally inconsistent (`malformed`)
 */
function proveReloadPredecessor(
  capsule: ReloadStateCapsule,
  expected: string,
  writeSlots: readonly string[] | undefined,
): { readonly ok: true } | { readonly ok: false; readonly stop: "mismatch" | "malformed" } {
  const lineage = capsule.lineage;
  const failedId = lineage.failedSuccessorId;
  const hasFailedId = typeof failedId === "string" && failedId.length > 0;
  const hasFailedSlots = lineage.failedSlots.length > 0;
  if (hasFailedId !== hasFailedSlots) return { ok: false, stop: "malformed" };
  const base = hasFailedId ? failedId : lineage.installedImageId;
  if (capsule.predecessorImageId !== base) return { ok: false, stop: "malformed" };
  if (!hasFailedId) {
    return lineage.installedImageId === expected ? { ok: true } : { ok: false, stop: "mismatch" };
  }
  if (expected !== failedId) return { ok: false, stop: "mismatch" };
  const covered = new Set(writeSlots ?? []);
  return lineage.failedSlots.every((slot) => covered.has(slot))
    ? { ok: true }
    : { ok: false, stop: "mismatch" };
}

/**
 * Read the active slot once and decide. Native primitives are not Karst-carried;
 * a matching identity capsule is consumed without installing values.
 *
 * THE THREE OUTCOMES:
 *
 *  · EMPTY slot — boot clean, report nothing. An absent draft is not a fault.
 *  · INTEGRITY fault (malformed, cross-project, non-crossable, predecessor mismatch, failed
 *    installation) — retain the capsule, raise KST_RELOAD_STATE_REFUSED and stop.
 *  · IMPORT — consume the exact-successor identity capsule, then clear only after the boot
 *    succeeds.
 */
export function beginReloadImport(input: ReloadImportInput): ReloadImportSession {
  const { port, report } = input;

  function stop(
    reason: ReloadStateIntegrityReason,
    params: Record<string, string>,
  ): ReloadImportSession {
    report(reloadStateIntegrityNote(reason, params));
    return inertSession("stop", reason);
  }

  // ONE read of the active slot per boot. `inspect` rather than `read` because a refusal is not an
  // empty slot: the first must stop, the second must boot.
  const state = port.inspect();
  if (state.outcome === "empty") return inertSession("clean");
  if (state.outcome === "integrity-fault") {
    // RAISED ON THE CLIENT'S OWN CHANNEL, not left to the port's.
    //
    // This used to return silently, reasoning that the port had already reported. It had — but into
    // a DIFFERENT sink. `product-boot.ts` fails an activation by inspecting `clientRefusals`, which is
    // fed only by `ports.report`; the port's notes go to the composed diagnostics service. So a
    // malformed, oversized, cross-project or unreadable slot stopped the boot, mounted nothing, and
    // `activate()` still answered `{ ok: true, phase: "active" }` over an empty mount. That is the
    // silent wrong success this seam exists to prevent.
    //
    // It is not a doubled diagnostic either: the port's note says the SLOT is bad (`at: "inspect"`),
    // and this one says THIS ACTIVATION STOPPED because of it. The `at` distinguishes them.
    return stop(state.reason, { at: "activation-stopped" });
  }

  const capsule = state.capsule;
  const policy = input.continuityPolicyId ?? RELOAD_CONTINUITY_POLICY_ID;

  // The classification, in its fixed order: project, continuity policy, then exact predecessor.
  if (capsule.projectId !== input.projectId) {
    return stop("cross-project", { at: "reload-import" });
  }
  if (capsule.continuityPolicyId !== policy) {
    return stop("non-crossable", {
      at: "reload-import",
      expected: policy,
      found: capsule.continuityPolicyId,
    });
  }
  const predecessor = proveReloadPredecessor(capsule, input.predecessorImageId, input.writeSlots);
  if (!predecessor.ok) {
    if (predecessor.stop === "malformed") {
      return stop("malformed", { at: "reload-import", field: "lineage" });
    }
    return stop("predecessor-mismatch", { at: "reload-import" });
  }

  let settled = false;
  let commitResult: ReloadImportCommitResult | undefined;
  return Object.freeze({
    outcome: "imported" as const,
    commit(): ReloadImportCommitResult {
      if (commitResult !== undefined) return commitResult;
      if (settled) return COMMITTED;
      settled = true;
      const cleared = port.clear(capsule);
      if (cleared.outcome === "refused") {
        report(
          reloadStateIntegrityNote(
            cleared.reason === "stale-clear" ? "failed-installation" : cleared.reason,
            { at: "commit-clear", detail: cleared.reason },
          ),
        );
        commitResult = Object.freeze({
          outcome: "refused" as const,
          reason: cleared.reason,
        });
        return commitResult;
      }
      commitResult = COMMITTED;
      return commitResult;
    },
    abort(detail?: string): void {
      if (settled) return;
      settled = true;
      report(
        reloadStateIntegrityNote("failed-installation", {
          at: "activation",
          ...(detail === undefined ? {} : { detail }),
        }),
      );
    },
  });
}

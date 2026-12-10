// The client installation adapter.
//
// It is ONE function over the landed loader: prepare, commit, and translate the outcome into the
// frozen `ClientInstallationResultV1`. It owns no registry, no matcher, no store, and it never
// commits twice — everything it reports was decided by `PatchLoader` and the one
// `ClientPatchHandle.commit()`.
//
// The caller owns its queue position, exactly like `applyReservedPatch`.

import { isPermanentReactiveHalt } from "solid-js/instrument";

import type {
  ClientInstallationRequestV1,
  ClientPatchHandle,
  ClientRevealParticipant,
  ClientInstallationResultV1,
  ManagedRecoveryReport,
  ReleaseImageId,
  PreparedClientInstallationV1,
  SlotId,
} from "@karst/atlas";

import type { InterpretedSlotSuccessor } from "../interpreted-slot-successor";

import { ClientCommitSettlementError, ClientExecutionError, uncodedDetail } from "./faults";
import { KST_ACTIVATION_TRANSACTION_FAILED } from "./patch-codes";
import { applyReservedPatch, type LoaderDiagnostic, type PatchLoader } from "./patch-loader";

function haltDiagnostic(error: unknown): LoaderDiagnostic {
  if (error instanceof ClientExecutionError) {
    return {
      code: error.code,
      fault: error.fault,
      repairId: error.repairId,
      params: error.params,
    };
  }
  // A reveal that threw something uncoded still leaves the transaction's own KST_ACTIVATION_TRANSACTION_FAILED as the
  // halt; naming it here keeps `haltCode` a real registry code rather than an invented one.
  // `detail` names the uncoded exception, bounded, so the halt reports its cause.
  return {
    code: KST_ACTIVATION_TRANSACTION_FAILED,
    fault: "system",
    repairId: "report-system-fault",
    params: Object.freeze({
      component: "patch-transaction",
      phase: "apply",
      detail: uncodedDetail(error),
    }),
  };
}

/**
 * Every genuine reveal failure reports the same thing, and it is the honest thing:
 * the managed runtime was NOT restored and nothing is claimed about remaining effects. Native
 * rollback capture restores capturable predecessor signal and store values on its own and
 * reports each cell it could not restore as KST_ROLLBACK_STATE_REINITIALIZED; that is not managed restoration. `restored`,
 * `restoration-failed` and a non-empty `remaining` belong to the follow-up plan and are never
 * produced here.
 */
function haltedRecovery(
  sourceImageId: ReleaseImageId,
  failedTargetImageId: ReleaseImageId,
  haltCode: string,
): ManagedRecoveryReport {
  return Object.freeze({
    revision: 1,
    sourceImageId,
    failedTargetImageId,
    outcome: Object.freeze({
      kind: "halted" as const,
      reason: "restoration-not-built" as const,
      haltCode,
    }),
    remaining: Object.freeze({
      entries: Object.freeze([]),
      totalKnown: 0,
      totalPossible: 0,
      truncated: false,
    }),
  });
}

/**
 * Install one admitted patch and report which of the three frozen arms happened.
 *
 * `refused` — preparation refused (manifest shape, delivery, plan validation, an exact-reload
 * request, or an inapplicable manifest). Nothing executed and the predecessor is untouched.
 * `failed` — the reveal was attempted and threw. `installed` — the one reveal succeeded, and
 * `continuity` is the report built from the decisions it made.
 */
export async function prepareClientPatchInstallation(
  loader: PatchLoader,
  request: ClientInstallationRequestV1,
  /** The release's interpreted successor, when its manifest names one. */
  interpreted?: InterpretedSlotSuccessor,
): Promise<PreparedClientInstallationV1<LoaderDiagnostic>> {
  const manifest = request.manifest;
  const handle = await applyReservedPatch(loader, manifest, interpreted);
  return prepareClientPatchHandle(
    handle,
    loader.installedImageId ?? manifest.predecessorImageId ?? manifest.imageId,
  );
}

/** The served boot and the direct installer settle the same prepared loader handle. */
export function prepareClientPatchHandle(
  handle: ClientPatchHandle,
  sourceImageId: ReleaseImageId,
): PreparedClientInstallationV1<LoaderDiagnostic> {
  let result: ClientInstallationResultV1<LoaderDiagnostic> | undefined;
  let aborted = false;
  let terminalFailure: unknown;
  let terminalFailed = false;
  return Object.freeze({
    abort() {
      if (result !== undefined || aborted) return;
      aborted = true;
      handle.abort();
    },
    commit(participant?: ClientRevealParticipant) {
      if (result !== undefined) return result;
      if (terminalFailed) throw terminalFailure;
      if (aborted || handle.refused || handle.replacementRequested) {
        if (!aborted) handle.abort();
        return (result = Object.freeze({
          kind: "refused" as const,
          diagnostics: Object.freeze([...handle.failed]),
        }));
      }
      if (typeof handle.continuity !== "function") {
        handle.abort();
        return (result = Object.freeze({
          kind: "refused" as const,
          diagnostics: Object.freeze([
            ...handle.failed,
            Object.freeze({
              code: "KST_SIGNAL_INSTALLATION_INCONSISTENT",
              fault: "system" as const,
              repairId: "report-system-fault",
              params: Object.freeze({ kind: "preparation" }),
            }),
          ]),
        }));
      }
      try {
        handle.commit(participant);
        const continuity = handle.continuity?.();
        if (continuity === undefined) {
          throw new ClientExecutionError(
            "KST_SIGNAL_INSTALLATION_INCONSISTENT",
            "installed patch omitted its continuity report",
            "system",
            { kind: "managed-installation" },
          );
        }
        return (result = Object.freeze({
          kind: "installed" as const,
          imageId: handle.imageId,
          landed: Object.freeze([...handle.landed] as readonly SlotId[]),
          continuity,
        }));
      } catch (error) {
        if (isPermanentReactiveHalt(error) || error instanceof ClientCommitSettlementError) {
          terminalFailure = error;
          terminalFailed = true;
          throw error;
        }
        const halt = haltDiagnostic(error);
        const already = handle.failed.some(
          (row) =>
            row.code === halt.code &&
            row.params?.component === halt.params?.component &&
            row.params?.phase === halt.params?.phase,
        );
        return (result = Object.freeze({
          kind: "failed" as const,
          diagnostics: Object.freeze(already ? [...handle.failed] : [...handle.failed, halt]),
          recovery: haltedRecovery(sourceImageId, handle.imageId, halt.code),
        }));
      }
    },
  });
}

export async function installClientPatch(
  loader: PatchLoader,
  request: ClientInstallationRequestV1,
  interpreted?: InterpretedSlotSuccessor,
): Promise<ClientInstallationResultV1<LoaderDiagnostic>> {
  return (await prepareClientPatchInstallation(loader, request, interpreted)).commit();
}

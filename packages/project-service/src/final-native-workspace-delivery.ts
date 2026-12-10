import type { AcceptedProjectHistory } from "@karst/authoring/project-session";

import type {
  NativeWorkspaceAcceptedInstallationAttemptV2,
  NativeWorkspaceBindingV2,
  NativeWorkspaceContentInstallerV2,
} from "@karst/authoring/project-workspace";
import type { AcceptedProjectRevisionV3 } from "@karst/authoring/project-session";
import type { FinalAuthoringDeliveryV1 } from "./project-authoring-invocation.js";
import { acceptedNativeInstallationMaterialOfV1 } from "@karst/authoring/project-workspace";
import type { CatalogRecordsFileWriteBackV1 } from "./catalog-records-write-back.js";

export type FinalNativeWorkspaceLoadedAcceptedRevisionV1 = Extract<
  Awaited<ReturnType<AcceptedProjectHistory["loadAcceptedRevision"]>>,
  { readonly kind: "loaded" }
>;

export interface FinalNativeWorkspaceDeliveryPortV1 {
  /**
   * `completed`: the revision's delivery completed before and this call re-settles it (a restart).
   * The records file is checked only when the installer wrote to the folder: a completed record
   * whose install a crash cut short, or any rollback, which passes `completed = false`.
   */
  deliver(
    accepted: AcceptedProjectRevisionV3,
    loaded: FinalNativeWorkspaceLoadedAcceptedRevisionV1,
    signal: AbortSignal,
    observeWork: (work: Readonly<Record<string, number>>) => void,
    completed?: boolean,
  ): Promise<FinalAuthoringDeliveryV1>;
}

const sameHead = (
  left: AcceptedProjectRevisionV3["head"],
  right: AcceptedProjectRevisionV3["head"],
): boolean =>
  left.sessionId === right.sessionId &&
  left.walEpoch === right.walEpoch &&
  left.seq === right.seq &&
  left.projectId === right.projectId;

const exactAccepted = (
  left: AcceptedProjectRevisionV3,
  right: AcceptedProjectRevisionV3,
): boolean =>
  left.acceptedRevisionId === right.acceptedRevisionId &&
  left.acceptedRecordId === right.acceptedRecordId &&
  sameHead(left.head, right.head);

function attemptWork(
  attempt: NativeWorkspaceAcceptedInstallationAttemptV2,
): Readonly<Record<string, number>> {
  const capture = attempt.status.work.capture;
  const acknowledgement = attempt.status.work.acknowledgement;
  const installation = attempt.installation;
  return Object.freeze({
    ...attempt.installerWork,
    captureAttempts: capture.reduce((sum, row) => sum + row.filesystem.attemptsStarted, 0),
    captureFilesRead: capture.reduce(
      (sum, row) => sum + row.filesystem.sourceFilesRead + row.filesystem.assetFilesRead,
      0,
    ),
    captureBytesRead: capture.reduce(
      (sum, row) => sum + row.filesystem.sourceBytesRead + row.filesystem.assetBytesRead,
      0,
    ),
    acknowledgementLoadsStarted: acknowledgement.reduce((sum, row) => sum + row.loadsStarted, 0),
    acknowledgementLoadsCompleted: acknowledgement.reduce(
      (sum, row) => sum + row.loadsCompleted,
      0,
    ),
    acknowledgementAdvancesStarted: acknowledgement.reduce(
      (sum, row) => sum + row.advancesStarted,
      0,
    ),
    acknowledgementAdvancesCompleted: acknowledgement.reduce(
      (sum, row) => sum + row.advancesCompleted,
      0,
    ),
    installationAttempts: installation === null ? 0 : 1,
    installationReceipts:
      installation !== null && "receipts" in installation ? installation.receipts.length : 0,
  });
}

function holdReason(
  attempt: NativeWorkspaceAcceptedInstallationAttemptV2,
):
  | "adapter-unavailable"
  | "unsupported-operation"
  | "basis-stale"
  | "external-writer-observed"
  | "continuity-lost"
  | "partial"
  | "indeterminate"
  | "post-install-not-acknowledged"
  | "new-plan-required" {
  const installation = attempt.installation;
  if (installation === null) return "new-plan-required";
  if (installation.kind === "installed") return "post-install-not-acknowledged";
  if (installation.kind === "partial") return "partial";
  if (installation.kind === "stale") return "basis-stale";
  if (installation.kind === "indeterminate") return "indeterminate";
  if (installation.reason === "adapter-unavailable") return "adapter-unavailable";
  if (installation.reason === "unsupported-operation") return "unsupported-operation";
  if (installation.reason === "external-writer-observed") return "external-writer-observed";
  return "continuity-lost";
}

const heldDiagnostic = (path: string, reason: ReturnType<typeof holdReason>) =>
  Object.freeze({
    code: "KST_SOURCE_INSTALL_HELD" as const,
    fault: "user" as const,
    message: "accepted source and asset installation did not reach an exact acknowledgement",
    repair: Object.freeze({
      id: "apply-source-plan-manually" as const,
      params: Object.freeze({
        component: "project-source-installation" as const,
        path,
        reason,
      }),
    }),
  });

const unavailableMaterialDiagnostic = (path: string) =>
  Object.freeze({
    code: "KST_SOURCE_INSTALL_CONTRACT_FAILED" as const,
    fault: "system" as const,
    message: "accepted installation material does not match its retained delivery intent",
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({
        component: "project-source-installation" as const,
        path,
        reason: "plan-invalid" as const,
      }),
    }),
  });

/** Compose exact accepted history material with the binding-owned installer. */
export function createFinalNativeWorkspaceDeliveryV1(input: {
  readonly binding: Pick<NativeWorkspaceBindingV2, "installAccepted">;
  readonly installer: NativeWorkspaceContentInstallerV2;
  /** Writes `karst.records.json` once the folder holds a revision; the installer cannot. */
  readonly records: Pick<CatalogRecordsFileWriteBackV1, "delivered">;
}): FinalNativeWorkspaceDeliveryPortV1 {
  return Object.freeze({
    async deliver(
      accepted: AcceptedProjectRevisionV3,
      loaded: FinalNativeWorkspaceLoadedAcceptedRevisionV1,
      signal: AbortSignal,
      observeWork: (work: Readonly<Record<string, number>>) => void,
      completed = false,
    ): Promise<FinalAuthoringDeliveryV1> {
      const path =
        loaded.material.source.files[0]?.path ?? loaded.material.assets.assets[0]?.path ?? ".";
      if (
        !exactAccepted(loaded.value, accepted) ||
        loaded.material.deliveryIntent === undefined ||
        loaded.material.nativeInstallation === undefined
      ) {
        return Object.freeze({
          sourceSynchronization: Object.freeze({
            kind: "held" as const,
            acceptedHead: accepted.head,
            diagnostics: Object.freeze([unavailableMaterialDiagnostic(path)] as const),
          }),
          application: Object.freeze({ kind: "none" as const }),
          servedPromotion: Object.freeze({ kind: "none" as const }),
        });
      }
      const attempt = await input.binding.installAccepted(
        {
          material: loaded.material.nativeInstallation,
          installer: input.installer,
        },
        signal,
      );
      observeWork(Object.freeze({ ...attempt.targetWork }));
      observeWork(attemptWork(attempt));
      const statusAccepted = attempt.status.accepted;
      const synchronized =
        attempt.verifiedSynchronization &&
        statusAccepted?.acceptedRevisionId === accepted.acceptedRevisionId &&
        statusAccepted?.acceptedRecordId === accepted.acceptedRecordId &&
        attempt.status.acknowledgement !== null &&
        sameHead(attempt.status.acknowledgement.head, accepted.head);
      // A re-settle whose installer wrote nothing leaves the folder, and so the records file, as
      // the completed delivery left it.
      const installerWrote =
        attempt.installerWork.mutationsStarted > 0 || attempt.installerWork.deletesCompleted > 0;
      if (synchronized && (!completed || installerWrote))
        await input.records.delivered(
          acceptedNativeInstallationMaterialOfV1(loaded.material.nativeInstallation),
        );
      return Object.freeze({
        sourceSynchronization: synchronized
          ? Object.freeze({ kind: "synchronized" as const, acceptedHead: accepted.head })
          : // The folder holds a save newer than this acknowledged revision. Native authoring
            // observes that save; nothing here needs a manual plan.
            attempt.workspaceAdvanced
            ? Object.freeze({ kind: "pending" as const, acceptedHead: accepted.head })
            : Object.freeze({
                kind: "held" as const,
                acceptedHead: accepted.head,
                diagnostics: Object.freeze([heldDiagnostic(path, holdReason(attempt))] as const),
              }),
        application: Object.freeze({ kind: "none" as const }),
        servedPromotion: Object.freeze({ kind: "none" as const }),
      });
    },
  });
}

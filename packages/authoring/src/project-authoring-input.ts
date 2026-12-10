import { type AcceptedWorkspaceAuthorityV3, type CandidateKey } from "@karst/atlas";

import type { GateDiagnostic } from "./diagnostics";
import type { BoundProjectChange } from "./project-authoring-contracts.js";
import type {
  ProjectContentAcknowledgementV2,
  SavedProjectAssetV1,
  SavedProjectSourceV2,
  SavedWorkspaceRevisionV2,
  WorkspaceRevisionRefV2,
} from "./project-preparation-foundation.js";
import type {
  AcceptedProjectRevisionV3,
  ProjectOpeningRequestV1,
  ProjectSnapshotV3,
  ResolvedDerivationContextV1,
} from "./project-revision-values.js";
import type { SourceObservationAttestation } from "./rederive-contracts.js";

/* -------------------------------------------------------------------------- */
/* Final preparation inputs                                                   */
/* -------------------------------------------------------------------------- */

export type GuidanceContextId = `b3:${string}`;

export interface GuidanceContextRef {
  readonly guidanceContextId: GuidanceContextId;
}

export interface NativeReconciliationRequest {
  readonly kind: "native-reconciliation";
  readonly workspaceRevision: SavedWorkspaceRevisionV2;
  readonly acceptedRevision: AcceptedProjectRevisionV3;
  readonly candidateKey: CandidateKey;
  readonly contentAcknowledgement: ProjectContentAcknowledgementV2;
  readonly acknowledgedSources: readonly SavedProjectSourceV2[];
  readonly acknowledgedAssets: readonly SavedProjectAssetV1[];
  readonly acceptedAuthority: AcceptedWorkspaceAuthorityV3;
  readonly sourceObservation:
    | SourceObservationAttestation
    | {
        readonly kind: "observation-gap";
        readonly workspace: WorkspaceRevisionRefV2;
        readonly acknowledgementRevision: WorkspaceRevisionRefV2;
        readonly proof: import("@karst/nf-core").DurableObservationProof;
      };
  readonly derivationContext: ResolvedDerivationContextV1;
}

/**
 * A library swap's successor: the accepted source, unchanged,
 * under the accepted derivation context, linked by the session's current ecosystem builder.
 * The client owners are emitted again; facts, the checker, style and server parts stay warm.
 * A context that differs from the accepted one is refused; such a swap is a `project-upgrade`.
 */
export interface ProjectRelinkRequestV1 {
  readonly kind: "project-relink";
  readonly snapshot: ProjectSnapshotV3;
  readonly derivationContext: ResolvedDerivationContextV1;
}

export type PreparationRequest =
  | ProjectOpeningRequestV1
  | {
      readonly kind: "project-source";
      readonly change: BoundProjectChange;
      readonly derivationContext: ResolvedDerivationContextV1;
    }
  | NativeReconciliationRequest
  | ProjectRelinkRequestV1;

export type RecoveryBasis =
  | {
      readonly kind: "accepted-revision";
      readonly acceptedRevision: AcceptedProjectRevisionV3;
      readonly derivationContext: ResolvedDerivationContextV1;
    }
  | {
      readonly kind: "native-reconciliation";
      readonly request: NativeReconciliationRequest;
    };

export type FinalPreparationRequest =
  | PreparationRequest
  | import("./project-release-upgrade.js").ProjectReleaseUpgradeRequest;

/* -------------------------------------------------------------------------- */
/* Coded diagnostics                                                          */
/* -------------------------------------------------------------------------- */

/** KST_INTERNAL_FAULT — an authoring invariant this package owns failed. Never agent-repairable. */
export function authoringSystemFaultDiagnostic(reason: string): GateDiagnostic {
  return Object.freeze({
    code: "KST_INTERNAL_FAULT",
    fault: "system",
    message: `project authoring invariant failed: ${reason}`,
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ reason }),
    }),
  });
}

/** KST_PROJECT_CHANGE_INVALID — malformed final Project Change input. */
export function fixProjectChangeDiagnostic(params: {
  readonly reason: string;
  readonly path: string;
  readonly editIndex?: number;
  readonly observed?: readonly string[];
}): GateDiagnostic {
  return Object.freeze({
    code: "KST_PROJECT_CHANGE_INVALID",
    fault: "user",
    message: `project change cannot be prepared: ${params.reason}`,
    repair: Object.freeze({
      id: "fix-project-change",
      params: Object.freeze({
        reason: params.reason,
        path: params.path,
        ...(params.editIndex === undefined ? {} : { editIndex: params.editIndex }),
        ...(params.observed === undefined ? {} : { observed: Object.freeze([...params.observed]) }),
      }),
    }),
  });
}

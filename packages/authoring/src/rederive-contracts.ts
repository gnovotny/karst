import type { WorkspaceRevisionRefV2 } from "./project-preparation-foundation.js";

export type SourceObservationAttestation = {
  readonly kind: "unchanged-since-acknowledgement" | "newer-saved-revision";
  readonly workspace: WorkspaceRevisionRefV2;
  readonly acknowledgementRevision: WorkspaceRevisionRefV2;
  readonly proof: import("@karst/nf-core").DurableObservationProof;
};

export interface CandidateTypings {
  readonly publicNamespaceFingerprint: string;
  readonly bytes: Uint8Array;
}

/** An accepted project revision record for the attachment tests; `rosterId` is the roster its sites were issued against. */
import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionIdV2,
  acceptedProjectRevisionV3,
  type AcceptedProjectRevisionV3,
} from "@karst/authoring";

import { hex } from "../../atlas/test/attachment-selection-fixtures";

export const id = <P extends string>(prefix: P, digit: string) =>
  `${prefix}${hex(digit)}` as `${P}${string}`;

export function acceptedWithHooks(
  attachmentHooks: boolean,
  rosterId: `b3:${string}` = id("b3:", "3"),
): AcceptedProjectRevisionV3 {
  const occurrence = {
    head: { sessionId: "session", walEpoch: "epoch", seq: 0, projectId: id("npr2_b3:", "7") },
    sourceManifestId: id("sm1_b3:", "8"),
    projectAssetManifestId: id("pam1_b3:", "9"),
    normalizedProjectRevisionId: id("npr2_b3:", "7"),
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2(occurrence);
  return acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: {
      defaultExecutor: { client: "esm", server: "esm" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "tailwind-scanner",
      ...(attachmentHooks ? { attachmentHooks: true } : {}),
    },
    acceptedRevisionId,
    ...occurrence,
    derivedManifestId: id("dm2_b3:", "a"),
    derivationAuthority: { kind: "derivation-context", derivationContextId: id("dc1_b3:", "b") },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", "c"),
      assessment: { kind: "admission-assessment", admissionAssessmentId: id("aa2_b3:", "d") },
    }),
    authoredSites: { rosterId, lineageWitnessIds: [] },
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
  });
}

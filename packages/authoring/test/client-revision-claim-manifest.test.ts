import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
} from "@karst/atlas";
import { describe, expect, it } from "vitest";

import {
  clientRevisionClaimManifestV1,
  clientRevisionClaimManifestV2,
  decodeClientRevisionClaimManifestV2,
} from "../src/project-session";

const hex = (byte: string) => byte.repeat(32);

function target(seq = 0) {
  return certifiedSourceTargetV1({
    revision: 1,
    head: {
      sessionId: "session",
      walEpoch: "epoch",
      seq,
      projectId: `npr2_b3:${hex("1")}`,
    },
    acceptedRevisionId: `apr2_b3:${hex(seq === 0 ? "2" : "6")}`,
    acceptedTransitionId: `apt3_b3:${hex(seq === 0 ? "3" : "7")}`,
    rosterId: `b3:${hex(seq === 0 ? "4" : "8")}`,
    ...(seq === 0 ? {} : { correspondenceId: `pci1_b3:${hex("9")}` as const }),
  });
}

function preaccept() {
  return clientRevisionClaimManifestV1({
    artifactAuthorityId: `b3:${hex("b")}`,
    entry: "src/App.tsx#App",
    entryPath: "src/App.tsx",
    metadataRoot: `b3:${hex("c")}`,
  });
}

describe("client revision claim manifest V2", () => {
  it("round-trips the exact accepted target and application plan", () => {
    const sourceTarget = target();
    const applicationPlan = currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId: asReleaseImageId(`b3:${hex("5")}`),
      predecessorImageId: null,
      bindings: [],
      renames: [],
      disposals: [],
    });
    const claim = clientRevisionClaimManifestV2({
      preaccept: preaccept(),
      sourceTarget,
      applicationPlan,
    });

    expect(decodeClientRevisionClaimManifestV2(claim.bytes)).toEqual(claim);
    expect(claim.revision).toBe(2);
    expect(claim.compilerExecutionId).toBe(preaccept().artifactAuthorityId);
  });

  it("refuses an application plan for a different certified target", () => {
    const sourceTarget = target();
    const differentTarget = target(1);
    const applicationPlan = currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget: differentTarget,
      imageId: asReleaseImageId(`b3:${hex("5")}`),
      predecessorImageId: asReleaseImageId(`b3:${hex("a")}`),
      bindings: [],
      renames: [],
      disposals: [],
    });

    expect(() =>
      clientRevisionClaimManifestV2({
        preaccept: preaccept(),
        sourceTarget,
        applicationPlan,
      }),
    ).toThrow(/different source target/);
  });

  it("refuses a changed canonical claim byte", () => {
    const sourceTarget = target();
    const applicationPlan = currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId: asReleaseImageId(`b3:${hex("5")}`),
      predecessorImageId: null,
      bindings: [],
      renames: [],
      disposals: [],
    });
    const claim = clientRevisionClaimManifestV2({
      preaccept: preaccept(),
      sourceTarget,
      applicationPlan,
    });
    const changed = claim.bytes;
    changed[changed.length - 1] ^= 1;

    expect(() => decodeClientRevisionClaimManifestV2(changed)).toThrow();
  });
});

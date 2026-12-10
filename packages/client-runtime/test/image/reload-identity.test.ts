import { describe, expect, it } from "vitest";

import { buildReloadCapsule } from "../../src/image/reload-carry";

describe("exact-reload identity capsule", () => {
  it("stamps project, predecessor, policy, and lineage without cell payload", () => {
    const built = buildReloadCapsule({
      projectId: "scope",
      predecessorImageId: "img_1",
      lineage: {
        installedImageId: "img_1",
        failedSuccessorId: null,
        failedSlots: [],
        lastObservedImageId: "img_1",
      },
    });

    expect(built.ok).toBe(true);
    if (!built.ok) throw new Error("expected a capsule");
    expect(built.capsule).toEqual({
      projectId: "scope",
      predecessorImageId: "img_1",
      continuityPolicyId: "client-executor.reload-carry.v2-native",
      lineage: {
        installedImageId: "img_1",
        failedSuccessorId: null,
        failedSlots: [],
        lastObservedImageId: "img_1",
      },
    });
    expect("cells" in built.capsule).toBe(false);
    expect("cellRoster" in built.capsule).toBe(false);
  });
});

import { describe, expect, it } from "vitest";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

import {
  asReleaseImageId,
  encodeExactReloadRecord,
  type ExactReloadPreparationId,
  type ExactReloadRecordV1,
  type ReloadScopeId,
} from "../src";

const IMAGE = asReleaseImageId(`b3:${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`);

describe("exact-reload identity capsule", () => {
  it("encodes project, predecessor, successor, and policy without cell payload", () => {
    const record: ExactReloadRecordV1 = {
      version: 1,
      preparationId: "prep" as ExactReloadPreparationId,
      intent: {
        reloadScopeId: "scope" as ReloadScopeId,
        predecessorImageId: IMAGE,
        successorImageId: IMAGE,
      },
      capsule: {
        projectId: "scope",
        predecessorImageId: IMAGE,
        continuityPolicyId: "client-executor.reload-carry.v2-native",
        lineage: {
          installedImageId: IMAGE,
          failedSuccessorId: null,
          failedSlots: [],
          lastObservedImageId: IMAGE,
        },
      },
    };

    const encoded = encodeExactReloadRecord(record);
    expect(encoded).not.toContain("cellRoster");
    expect(encoded).not.toContain('"cells"');
    expect(encoded).toContain('"predecessorImageId"');
    expect(encoded).toContain('"successorImageId"');
    expect(encoded).toContain('"projectId":"scope"');
  });
});

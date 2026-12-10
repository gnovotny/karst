import { describe, expect, it } from "vitest";

import { decodeFinalAcceptedHistoryWalEntryV3 } from "../src/accepted-project-history/codec.js";
import type { GateAssessmentBasisV1 } from "../src/project-admission-gate.js";
import { attemptMatchesAcceptedRecordV1 } from "../src/project-authoring.js";
import { acceptedProjectRevisionV3 } from "../src/project-revision-codecs.js";
import type { AcceptedProjectRevisionV3 } from "../src/project-revision-values.js";
import {
  createDeterministicEmptyAcceptedHistoryCommit,
  suppliedHistoryObjects,
} from "./accepted-project-history-fixture.js";

/** The fixture's opening record and another record of the same accepted revision. */
async function records(): Promise<{
  readonly current: AcceptedProjectRevisionV3;
  readonly other: AcceptedProjectRevisionV3;
}> {
  const commit = await createDeterministicEmptyAcceptedHistoryCommit();
  const current = decodeFinalAcceptedHistoryWalEntryV3(
    commit.entry.entryBytes,
    suppliedHistoryObjects(commit),
  ).acceptedRevision;
  const { acceptedRecordId: _recordId, ...recordInput } = current;
  const other = acceptedProjectRevisionV3({
    ...recordInput,
    clientArtifactAuthorityId: `b3:${"cd".repeat(16)}`,
  });
  return { current, other };
}

/** An attempt prepared against `expected`, as an upgrade request names its accepted revision. */
function attempt(expected: AcceptedProjectRevisionV3, gateBasis: GateAssessmentBasisV1) {
  return {
    request: {
      kind: "project-upgrade",
      acceptedRevision: expected,
      derivationContext: {
        id: expected.derivationAuthority.derivationContextId,
        admissionConfiguration: expected.admissionConfiguration,
      },
    } as never,
    gateBasis,
  };
}

function basisOf(record: AcceptedProjectRevisionV3): GateAssessmentBasisV1 {
  return { kind: "accepted", acceptedRevisionId: record.acceptedRevisionId };
}

describe("coordinator staleness check", () => {
  it("compares only the accepted revision, record, head and context", async () => {
    const { current, other } = await records();
    expect(current.acceptedRecordId).not.toBe(other.acceptedRecordId);
    expect(attemptMatchesAcceptedRecordV1(attempt(current, basisOf(current)), current)).toBe(true);
    // Another record is current: the record id carries the difference.
    expect(attemptMatchesAcceptedRecordV1(attempt(current, basisOf(current)), other)).toBe(false);
    expect(attemptMatchesAcceptedRecordV1(attempt(other, basisOf(other)), current)).toBe(false);
    expect(attemptMatchesAcceptedRecordV1(attempt(current, basisOf(current)), null)).toBe(false);
    // The basis must name the current record's revision.
    expect(
      attemptMatchesAcceptedRecordV1(
        attempt(current, {
          kind: "accepted",
          acceptedRevisionId: `apr2_b3:${"ef".repeat(16)}`,
        }),
        current,
      ),
    ).toBe(false);
    // An opening basis never matches an accepted predecessor.
    expect(attemptMatchesAcceptedRecordV1(attempt(current, { kind: "opening" }), current)).toBe(
      false,
    );
    // Another head or derivation context under the same record is stale too.
    expect(
      attemptMatchesAcceptedRecordV1(attempt(current, basisOf(current)), {
        ...current,
        head: { ...current.head, seq: current.head.seq + 1 },
      }),
    ).toBe(false);
    expect(
      attemptMatchesAcceptedRecordV1(attempt(current, basisOf(current)), {
        ...current,
        derivationAuthority: {
          kind: "derivation-context",
          derivationContextId: `dc1_b3:${"ab".repeat(16)}`,
        },
      }),
    ).toBe(false);
  });

  it("matches an opening only while nothing is accepted", async () => {
    const { current } = await records();
    const opening = {
      request: { kind: "project-opening" } as never,
      gateBasis: { kind: "opening" },
    };
    expect(attemptMatchesAcceptedRecordV1(opening as never, null)).toBe(true);
    expect(attemptMatchesAcceptedRecordV1(opening as never, current)).toBe(false);
  });
});

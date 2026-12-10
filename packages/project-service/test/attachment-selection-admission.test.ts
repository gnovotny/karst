import { describe, expect, it } from "vitest";

import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionIdV2,
  acceptedProjectRevisionV3,
  type AcceptedProjectRevisionV3,
} from "@karst/authoring";
import type {
  AttachmentCompositionWitnessV1,
  AttachmentEntryV1,
  AttachmentSelectionBaseV1,
} from "@karst/atlas";

import {
  AdmittedAttachmentSelectionV1,
  admitAttachmentExecutionSelectionV1,
  attachmentHookAbiForAcceptedRevisionV1,
  attachmentSelectionBaseForAcceptedRevisionV1,
  type AttachmentSelectionHostFactsV1,
} from "../src/attachment-selection-admission.js";
import {
  PROGRAM_STORE_FORMAT,
  programCompatibilityId,
  type ProgramCompatibilityRecord,
} from "../src/program-records.js";
import { parseProjectInstanceId } from "../src/project-lifecycle.js";
import {
  composition,
  deleteButton,
  hex,
  refusal,
  rowBadge,
  selectionAt,
  successorOf,
} from "../../atlas/test/attachment-selection-fixtures";

const id = <P extends string>(prefix: P, digit: string) =>
  `${prefix}${hex(digit)}` as `${P}${string}`;

function accepted(attachmentHooks = true, rosterDigit = "3"): AcceptedProjectRevisionV3 {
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
    authoredSites: { rosterId: id("b3:", rosterDigit), lineageWitnessIds: [] },
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
  });
}

const PROJECT = (() => {
  const parsed = parseProjectInstanceId("local-app:orders");
  if (!parsed.ok) throw new Error("fixture project id");
  return parsed.value;
})();
const ACCEPTED = accepted();
const BASE: AttachmentSelectionBaseV1 = attachmentSelectionBaseForAcceptedRevisionV1(ACCEPTED);

function compatibility(
  entry: Pick<AttachmentEntryV1, "programId" | "revisionId">,
  overrides: Partial<ProgramCompatibilityRecord> = {},
): ProgramCompatibilityRecord {
  const selector = overrides.selector ?? {
    acceptedRevisionId: BASE.acceptedRevisionId,
    acceptedRecordId: BASE.acceptedRecordId,
  };
  const suspended = overrides.verdict === "suspended";
  return {
    format: PROGRAM_STORE_FORMAT,
    recordKind: "program-compatibility",
    compatibilityId: programCompatibilityId(entry.revisionId, selector),
    programId: entry.programId,
    projectId: PROJECT,
    revisionId: entry.revisionId,
    selector,
    verdict: "qualified",
    diagnostics: suspended
      ? [
          {
            code: "KST_PROGRAM_ACTIVATION_NOT_READY",
            fault: "user",
            message: "anchor lost",
            repair: { id: "repair-program" },
          },
        ]
      : [],
    ...overrides,
  };
}

/** An entry whose compatibility id names its qualified record at BASE. */
function qualified(entry: AttachmentEntryV1): {
  entry: AttachmentEntryV1;
  record: ProgramCompatibilityRecord;
} {
  const record = compatibility(entry);
  return { entry: { ...entry, compatibilityId: record.compatibilityId }, record };
}

const DELETE = qualified(deleteButton());
const BADGE = qualified(rowBadge());
const HOST: AttachmentSelectionHostFactsV1 = {
  projectInstanceId: PROJECT,
  hostIncarnation: "host-1",
  accepted: ACCEPTED,
  compatibility: [DELETE.record, BADGE.record],
};

const witness = (
  entries = [DELETE.entry, BADGE.entry],
  hooks = true,
): AttachmentCompositionWitnessV1 => composition(entries, hooks, BASE);
const opening = (value = witness()) => selectionAt(value);

describe("host admission of an attachment selection", () => {
  it("derives the base and hook ABI from the accepted record", () => {
    expect(BASE).toEqual({
      acceptedRevisionId: ACCEPTED.acceptedRevisionId,
      acceptedRecordId: ACCEPTED.acceptedRecordId,
      rosterId: id("b3:", "3"),
    });
    expect(attachmentHookAbiForAcceptedRevisionV1(ACCEPTED)).toEqual({
      version: 1,
      attachmentHooks: true,
    });
    expect(attachmentHookAbiForAcceptedRevisionV1(accepted(false))).toEqual({
      version: 1,
      attachmentHooks: false,
    });
    const forged = {
      ...ACCEPTED,
      authoredSites: { ...ACCEPTED.authoredSites, rosterId: id("b3:", "f") },
    };
    expect(refusal(() => attachmentSelectionBaseForAcceptedRevisionV1(forged)).params).toEqual({
      reason: "identity",
      field: "accepted.acceptedRecordId",
    });
  });

  it("admits an opening and only its exact successor", () => {
    const first = admitAttachmentExecutionSelectionV1(opening(), HOST, null);
    expect(AdmittedAttachmentSelectionV1.is(first)).toBe(true);
    const next = successorOf(first.selection, witness([BADGE.entry]));
    const second = admitAttachmentExecutionSelectionV1(next, HOST, first);
    expect(second.selection.scope.epoch).toBe(1);

    expect(
      refusal(() => admitAttachmentExecutionSelectionV1(next, HOST, second)).params,
    ).toMatchObject({ reason: "predecessor", expected: second.selection.selectionId });
    expect(
      refusal(() => admitAttachmentExecutionSelectionV1(opening(), HOST, first)).params,
    ).toMatchObject({ reason: "predecessor", actual: "none" });
    const skipped = successorOf(first.selection, witness([BADGE.entry]), 2);
    const epoch = refusal(() => admitAttachmentExecutionSelectionV1(skipped, HOST, first));
    expect(epoch.code).toBe("KST_ATTACHMENT_SELECTION_PREDECESSOR_MISMATCH");
    expect(epoch.repair).toEqual({
      id: "refresh-attachment-selection",
      params: { reason: "epoch", expected: "1", actual: "2" },
    });
  });

  it("refuses stale and foreign selections", () => {
    const otherRevision = composition([], true, {
      ...BASE,
      acceptedRevisionId: id("apr2_b3:", "9"),
    });
    expect(
      refusal(() => admitAttachmentExecutionSelectionV1(opening(otherRevision), HOST, null)).params,
    ).toEqual({
      reason: "stale-base",
      expected: BASE.acceptedRevisionId,
      actual: id("apr2_b3:", "9"),
    });
    const otherRoster = { ...HOST, accepted: accepted(true, "f") };
    const foreign = refusal(() =>
      admitAttachmentExecutionSelectionV1(opening(witness([])), otherRoster, null),
    );
    expect(foreign.code).toBe("KST_ATTACHMENT_SELECTION_STALE");
    // Another roster yields another accepted record: the first differing bound field is reported.
    expect(foreign.params).toEqual({
      reason: "foreign-base",
      expected: otherRoster.accepted.acceptedRecordId,
      actual: BASE.acceptedRecordId,
    });
    const foreignProject = selectionAt(witness(), { projectInstanceId: "local-app:other" });
    expect(
      refusal(() => admitAttachmentExecutionSelectionV1(foreignProject, HOST, null)).params,
    ).toEqual({ reason: "foreign-project", expected: PROJECT, actual: "local-app:other" });
  });

  it("refuses the wrong host incarnation, profile and hook ABI", () => {
    const host = refusal(() =>
      admitAttachmentExecutionSelectionV1(opening(), { ...HOST, hostIncarnation: "host-2" }, null),
    );
    expect(host.code).toBe("KST_ATTACHMENT_SELECTION_HOST_MISMATCH");
    expect(host.params).toEqual({
      reason: "host-incarnation",
      expected: "host-2",
      actual: "host-1",
    });
    for (const profile of [
      { interpreter: "relaxed", hostProfileId: "relaxed/v7" },
      { interpreter: "strict", hostProfileId: "relaxed/v10" },
    ] as const) {
      const entry = qualified(rowBadge({ profile }));
      const error = refusal(() =>
        admitAttachmentExecutionSelectionV1(
          opening(witness([entry.entry])),
          { ...HOST, compatibility: [entry.record] },
          null,
        ),
      );
      expect(error.params).toMatchObject({
        reason: "profile",
        actual: `${profile.interpreter}:${profile.hostProfileId}`,
      });
    }
    const abi = refusal(() =>
      admitAttachmentExecutionSelectionV1(opening(witness([], false)), HOST, null),
    );
    expect(abi.params).toEqual({ reason: "hook-abi", expected: "v1:on", actual: "v1:off" });
  });

  it("requires qualified program compatibility at the base for every entry", () => {
    const admit = (records: readonly unknown[], entries = [DELETE.entry]) =>
      refusal(() =>
        admitAttachmentExecutionSelectionV1(
          opening(witness(entries)),
          { ...HOST, compatibility: records },
          null,
        ),
      );
    const reason = (error: ReturnType<typeof admit>) => (error.params as { reason: string }).reason;

    const missing = admit([]);
    expect(missing.code).toBe("KST_ATTACHED_PROGRAM_UNQUALIFIED");
    expect(missing.repair).toEqual({
      id: "requalify-attached-program",
      params: {
        reason: "missing",
        programId: "row-delete",
        compatibilityId: DELETE.entry.compatibilityId,
      },
    });
    expect(reason(admit([{ ...DELETE.record, revisionId: id("mpr1_b3:", "f") }]))).toBe("identity");
    expect(
      reason(
        admit([
          {
            ...DELETE.record,
            verdict: "suspended",
            diagnostics: compatibility(DELETE.entry, { verdict: "suspended" }).diagnostics,
          },
        ]),
      ),
    ).toBe("suspended");
    expect(reason(admit([{ ...DELETE.record, projectId: "local-app:other" }]))).toBe("project");
    expect(reason(admit([{ ...DELETE.record, programId: "other-program" }]))).toBe("program");

    const elsewhere = compatibility(DELETE.entry, {
      selector: {
        acceptedRevisionId: id("apr2_b3:", "9"),
        acceptedRecordId: BASE.acceptedRecordId,
      },
    });
    expect(
      reason(admit([elsewhere], [{ ...DELETE.entry, compatibilityId: elsewhere.compatibilityId }])),
    ).toBe("selector");
  });

  it("cannot be fabricated from decoded ids", () => {
    const selection = opening();
    expect(() => Reflect.construct(AdmittedAttachmentSelectionV1, [selection])).toThrow(TypeError);
    const forged = Object.create(
      AdmittedAttachmentSelectionV1.prototype,
    ) as AdmittedAttachmentSelectionV1;
    expect(AdmittedAttachmentSelectionV1.is(forged)).toBe(false);
    expect(
      refusal(() => admitAttachmentExecutionSelectionV1(successorOf(selection), HOST, forged))
        .params,
    ).toEqual({ reason: "shape", field: "current" });
  });
});

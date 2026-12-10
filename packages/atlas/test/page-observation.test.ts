import { describe, expect, it } from "vitest";

import {
  observationResolutionDiagnosticV1,
  writeBasisLinksV1,
  type ObservationSourceBasisV1,
  type SourceOccurrenceKindV1,
  type SourceOccurrenceV1,
} from "../src/page-observation";

const PROJECT: ObservationSourceBasisV1 = {
  kind: "project",
  versionId: `b3:${"1".repeat(32)}`,
  clientImageId: `b3:${"9".repeat(32)}`,
};
const A: ObservationSourceBasisV1 = {
  kind: "program",
  programId: "a",
  revisionId: `mpr1_b3:${"a".repeat(32)}`,
  sourceId: `b3:${"e".repeat(32)}`,
};
const B: ObservationSourceBasisV1 = {
  kind: "program",
  programId: "b",
  revisionId: `mpr1_b3:${"c".repeat(32)}`,
  sourceId: `b3:${"f".repeat(32)}`,
};

function link(
  kind: SourceOccurrenceKindV1,
  basis: ObservationSourceBasisV1,
  modulePath: string,
  siteId: string,
): SourceOccurrenceV1<ObservationSourceBasisV1> {
  return {
    kind,
    basis,
    site: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath, localName: "Main" },
      },
      siteId,
    },
  };
}

describe("write basis of a pick", () => {
  // A project <h3> rendered by program a's <InfoCard> use, mounted from the project's page.
  const h3 = link("intrinsic", PROJECT, "src/InfoCard.tsx", "s3");
  const cardUse = link("component-use", A, "karst-programs/a/Main.tsx", "s4");
  const mountUse = link("component-use", PROJECT, "src/App.tsx", "s9");

  const pick = { occurrence: h3, uses: { links: [cardUse, mountUse], end: null } };

  it("offers only the chain links in the chat's write basis, with their roles, elements first", () => {
    expect(writeBasisLinksV1({ kind: "program", programId: "a" }, pick)).toEqual({
      kind: "candidates",
      links: [{ role: "use", use: 0, occurrence: cardUse }],
    });
    expect(writeBasisLinksV1({ kind: "project" }, pick)).toEqual({
      kind: "candidates",
      links: [
        { role: "element", occurrence: h3 },
        { role: "use", use: 1, occurrence: mountUse },
      ],
    });
  });

  it("names the owner of the innermost link when no link is in the write basis; nothing is a candidate", () => {
    const other = link("intrinsic", B, "karst-programs/b/Main.tsx", "s2");
    const otherUse = link("component-use", PROJECT, "src/App.tsx", "s12");
    expect(
      writeBasisLinksV1(
        { kind: "program", programId: "a" },
        { occurrence: other, uses: { links: [otherUse], end: null } },
      ),
    ).toMatchObject({
      kind: "other-owner",
      diagnostic: {
        code: "KST_PAGE_SELECTION_OUTSIDE_CHAT",
        fault: "user",
        params: { owner: "program", programId: "b" },
        repair: { id: "open-program-chat", params: { owner: "program", programId: "b" } },
      },
    });
    expect(
      writeBasisLinksV1(
        { kind: "program", programId: "b" },
        { occurrence: h3, uses: { links: [mountUse], end: null } },
      ),
    ).toMatchObject({
      kind: "other-owner",
      diagnostic: { code: "KST_PAGE_SELECTION_OUTSIDE_CHAT", params: { owner: "project" } },
    });
    // A program's revision or source change does not move ownership: the program id decides.
    expect(
      writeBasisLinksV1(
        { kind: "program", programId: "a" },
        {
          occurrence: { ...cardUse, basis: { ...A, sourceId: `b3:${"0".repeat(32)}` } },
          uses: { links: [], end: null },
        },
      ),
    ).toMatchObject({ kind: "candidates" });
  });
});

describe("resolution diagnostics", () => {
  it("codes an unavailable resolution and leaves an exact one uncoded", () => {
    expect(
      observationResolutionDiagnosticV1({ kind: "unavailable", reason: "unregistered-node" }),
    ).toMatchObject({
      code: "KST_SOURCE_OCCURRENCE_UNAVAILABLE",
      fault: "system",
      params: { reason: "unregistered-node" },
      repair: { id: "choose-source-target" },
    });
    const occurrence = link("intrinsic", PROJECT, "src/App.tsx", "s1");
    const uses = { links: [], end: null };
    expect(
      observationResolutionDiagnosticV1({ kind: "exact", occurrence, instance: null, uses }),
    ).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { normalizeProjectModulesSync } from "@karst/nf-transform";
import { applyNfOperationsV1, type NfOperationsOutcomeV1 } from "@karst/nf-transform/nf-operations";
import {
  issueCatalogSourceEvidenceV1,
  catalogSourceEvidenceForCandidateV1,
  bindCatalogSourceEvidenceV1,
} from "../src/catalog-source-evidence.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const previous = [{ path: "src/main.ts", source: "export const value = 1;\n" }];
const norm = normalizeProjectModulesSync(previous, { catalogRecords: NO_CATALOG_RECORDS_V1 });
const site = { modulePath: "src/main.ts", occurrence: [0, 0], kind: "createSignal" as const };
const correspondence = {
  catalogPairs: [{ previous: site, next: site }],
  catalogResets: { previous: [], next: [] },
};
function applied(): Extract<NfOperationsOutcomeV1, { kind: "applied" }> {
  const outcome = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: norm.files,
    operations: [
      {
        kind: "declaration.create",
        owner: { kind: "module", path: "src/main.ts" },
        placement: { kind: "start" },
        source: "export const extra = 2;",
      },
    ],
  });
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome.diagnostic));
  return outcome;
}

describe("host catalog source evidence", () => {
  it("binds unqualified executor output to exact authored predecessor and successor bytes", () => {
    const outcome = applied();
    expect(outcome.verification).toBe("direct");
    const claim = issueCatalogSourceEvidenceV1({ previous, outcome, correspondence });
    const next = [{ path: previous[0]!.path, source: outcome.changed[0]!.text }];
    const relation = bindCatalogSourceEvidenceV1({
      claim,
      previous,
      next,
      previousSourceId: `b3:${"a".repeat(32)}`,
      nextSourceId: `b3:${"b".repeat(32)}`,
    });
    expect(relation).toEqual({
      ...correspondence,
      previousSourceId: `b3:${"a".repeat(32)}`,
      nextSourceId: `b3:${"b".repeat(32)}`,
    });
    expect(Object.isFrozen(relation.catalogPairs[0]!.previous.occurrence)).toBe(true);
    for (const changed of [
      { previous: [{ ...previous[0]!, source: previous[0]!.source + "// altered\n" }], next },
      { previous, next: [{ ...next[0]!, source: next[0]!.source + "// altered\n" }] },
    ])
      expect(() => catalogSourceEvidenceForCandidateV1({ claim, ...changed })).toThrow(
        "exact predecessor and candidate",
      );
  });

  it("rejects copied outcomes and copied claims instead of granting catalog correspondence", () => {
    const outcome = applied();
    expect(() =>
      issueCatalogSourceEvidenceV1({ previous, outcome: { ...outcome }, correspondence }),
    ).toThrow("exact issued");
    const claim = issueCatalogSourceEvidenceV1({ previous, outcome, correspondence });
    const next = [{ path: previous[0]!.path, source: outcome.changed[0]!.text }];
    expect(() =>
      catalogSourceEvidenceForCandidateV1({ claim: { ...claim }, previous, next }),
    ).toThrow("not issued by the host");
  });

  it("retains explicit resets for an unchanged candidate and owns mutable input once", () => {
    const outcome = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: norm.files,
      operations: [],
    });
    if (outcome.kind !== "applied") throw new Error("empty batch refused");
    const resets = { catalogPairs: [], catalogResets: { previous: [site], next: [site] } };
    const claim = issueCatalogSourceEvidenceV1({ previous, outcome, correspondence: resets });
    resets.catalogResets.previous.length = 0;
    expect(
      catalogSourceEvidenceForCandidateV1({ claim, previous, next: previous }).catalogResets
        .previous,
    ).toEqual([site]);
  });
});

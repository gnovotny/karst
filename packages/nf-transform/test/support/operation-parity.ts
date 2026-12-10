/**
 * Cold parity of an applied NF operation outcome: every changed module's text parses without a
 * syntax error (normalization recovers from some, so equal NF does not show it), and its NF,
 * import manifests and issued sidecar equal cold normalization of the project with the outcome's
 * texts. The comparison is `nfOutcomeParityV1` (`src/nf-operations/parity.ts`); this fails the test
 * at its first difference.
 */
import { expect } from "vitest";

import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import {
  nfOutcomeParityV1,
  nfOutcomeWrittenSourcesV1,
  type NfOperationsOutcomeV1,
} from "../../src/nf-operations";
import type { normalizeProjectModulesSync, ProjectSource } from "../../src/project";

type ColdOptions = Parameters<typeof normalizeProjectModulesSync>[1];

export function expectOutcomeColdParity(
  outcome: Extract<NfOperationsOutcomeV1, { kind: "applied" }>,
  sources: ProjectSource,
  options?: Partial<ColdOptions>,
): void {
  const result = nfOutcomeParityV1(outcome, nfOutcomeWrittenSourcesV1(outcome, sources), {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...options,
  } as ColdOptions);
  if (result.kind === "cold-refused") throw result.error;
  if (result.kind === "mismatch") {
    const where = `${result.path} ${result.field}${result.at === undefined ? "" : ` at [${result.at.join(",")}]`}`;
    expect(result.actual, where).toEqual(result.expected);
    // `nf.id` differs only in ids, which toEqual compares; fail regardless.
    expect.fail(where);
  }
}

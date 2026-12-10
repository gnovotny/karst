/** Persisted catalog correspondence is bound to one actual program predecessor. */
import type { CatalogSourceEvidenceClaimV1 } from "@karst/authoring/program-admission";
import type { ProjectSource } from "@karst/nf-transform";
import { ownCatalogSourceRelationV1, type CatalogSourceRelationV1 } from "@karst/atlas";
import { exactOwnRecord } from "./atomic-store.js";
import { ownProgramRevisionId, type ProgramRevisionId } from "./program-records.js";

export interface ProgramCatalogInputV1 {
  readonly claim: CatalogSourceEvidenceClaimV1;
  readonly previousRevisionId: ProgramRevisionId;
  /** Read from the named predecessor by the submission service, never from a tool request. */
  readonly previousFiles: ProjectSource;
}
export interface ProgramCatalogEvidenceV1 {
  readonly version: 1;
  readonly previousRevisionId: ProgramRevisionId;
  readonly relation: CatalogSourceRelationV1;
}

export function ownProgramCatalogEvidenceV1(value: unknown): ProgramCatalogEvidenceV1 {
  const row = exactOwnRecord(
    value,
    ["version", "previousRevisionId", "relation"],
    [],
    "Program catalog evidence",
  );
  if (row.version !== 1) throw new TypeError("Program catalog evidence version is invalid");
  return Object.freeze({
    version: 1,
    previousRevisionId: ownProgramRevisionId(row.previousRevisionId),
    relation: ownCatalogSourceRelationV1(row.relation),
  });
}

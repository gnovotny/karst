/** Host catalog plans authenticate exact executor output; source owners bind their real ids. */
import { canonicalBytewiseCompare } from "@karst/crypto";
import type { ProjectSource } from "@karst/nf-transform";
import { isIssuedNfOutcomeV1, type NfOperationsOutcomeV1 } from "@karst/nf-transform/nf-operations";
import { isCanonicalProjectModulePath } from "@karst/nf-core";
import {
  ownCatalogSourceCorrespondenceV1,
  ownCatalogSourceRelationV1,
  type CatalogSourceCorrespondenceV1,
  type CatalogSourceRelationV1,
} from "@karst/atlas";

declare const CLAIM: unique symbol;
export interface CatalogSourceEvidenceClaimV1 {
  readonly [CLAIM]: true;
}
interface Issued {
  readonly previous: ProjectSource;
  readonly next: ProjectSource;
  readonly correspondence: CatalogSourceCorrespondenceV1;
}
const ISSUED = new WeakMap<CatalogSourceEvidenceClaimV1, Issued>();

function ownSources(files: ProjectSource): ProjectSource {
  const modules = files
    .filter((file) => isCanonicalProjectModulePath(file.path))
    .map(({ path, source }) => Object.freeze({ path, source }))
    .sort((left, right) => canonicalBytewiseCompare(left.path, right.path));
  if (new Set(modules.map((file) => file.path)).size !== modules.length)
    throw new TypeError("catalog source basis repeats a module");
  return Object.freeze(modules);
}
function sameSources(left: ProjectSource, right: ProjectSource): boolean {
  return (
    left.length === right.length &&
    left.every(
      (file, index) => file.path === right[index]!.path && file.source === right[index]!.source,
    )
  );
}

/** @internal The installed catalog adapter supplies correspondence, never a tool payload. */
export function issueCatalogSourceEvidenceV1(input: {
  readonly previous: ProjectSource;
  readonly outcome: Extract<NfOperationsOutcomeV1, { kind: "applied" }>;
  readonly correspondence: CatalogSourceCorrespondenceV1;
}): CatalogSourceEvidenceClaimV1 {
  if (!isIssuedNfOutcomeV1(input.outcome))
    throw new TypeError("catalog evidence requires an exact issued NF operation result");
  const previous = ownSources(input.previous);
  const sources = new Map(previous.map((file) => [file.path, file.source]));
  for (const changed of input.outcome.changed) sources.set(changed.path, changed.text);
  const paths = new Set(input.outcome.files.map((file) => file.path));
  const next = ownSources(
    [...sources].filter(([path]) => paths.has(path)).map(([path, source]) => ({ path, source })),
  );
  if (next.length !== paths.size)
    throw new TypeError("catalog evidence lost a candidate source module");
  const claim = Object.freeze({}) as CatalogSourceEvidenceClaimV1;
  ISSUED.set(claim, {
    previous,
    next,
    correspondence: ownCatalogSourceCorrespondenceV1(input.correspondence),
  });
  return claim;
}

export function catalogSourceEvidenceForCandidateV1(input: {
  readonly claim: CatalogSourceEvidenceClaimV1;
  readonly previous: ProjectSource;
  readonly next: ProjectSource;
}): CatalogSourceCorrespondenceV1 {
  const issued = ISSUED.get(input.claim);
  if (issued === undefined) throw new TypeError("catalog evidence was not issued by the host");
  if (
    !sameSources(issued.previous, ownSources(input.previous)) ||
    !sameSources(issued.next, ownSources(input.next))
  ) {
    throw new TypeError(
      "catalog evidence does not name the exact predecessor and candidate authored sources",
    );
  }
  return issued.correspondence;
}

export function bindCatalogSourceEvidenceV1(input: {
  readonly claim: CatalogSourceEvidenceClaimV1;
  readonly previous: ProjectSource;
  readonly next: ProjectSource;
  readonly previousSourceId: string;
  readonly nextSourceId: string;
}): CatalogSourceRelationV1 {
  return ownCatalogSourceRelationV1({
    previousSourceId: input.previousSourceId,
    nextSourceId: input.nextSourceId,
    ...catalogSourceEvidenceForCandidateV1(input),
  });
}

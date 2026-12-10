/**
 * The project's record resolver for a parse (catalog records design 3.4). The project store reads
 * synchronously from its in-memory cache, so a parse resolves each marker it meets on demand: a
 * parse of text without markers, and any open or restart that parses nothing, reads nothing.
 */
import type { CatalogRecordResolverV1, CatalogRecordV1 } from "@karst/nf-core";

/** A synchronous batched read of a record store (`AcceptedProjectHistory.readCatalogRecords`). */
export interface CatalogRecordReadsV1 {
  readCatalogRecords(digests: readonly string[]): ReadonlyMap<string, CatalogRecordV1>;
}

/** The resolver of a parse of project text: the history's record for each digest a marker names. */
export function catalogRecordResolverOfHistoryV1(
  history: CatalogRecordReadsV1,
): CatalogRecordResolverV1 {
  return (digest) => history.readCatalogRecords([digest]).get(digest);
}

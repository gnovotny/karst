/** Record resolvers for tests that normalize source naming catalog records. */
import {
  catalogRecordDigestV1,
  NO_CATALOG_RECORDS_V1,
  type CatalogRecordResolverV1,
  type CatalogRecordV1,
} from "@karst/nf-core";

/** Source that names no record. */
export const EMPTY_CATALOG_RECORDS: CatalogRecordResolverV1 = NO_CATALOG_RECORDS_V1;

/** A resolver over `records`, keyed by their digests (or the keys of a digest map). */
export function inMemoryCatalogRecordResolverV1(
  records: Iterable<CatalogRecordV1> | ReadonlyMap<string, CatalogRecordV1>,
): CatalogRecordResolverV1 {
  const byDigest =
    records instanceof Map
      ? (records as ReadonlyMap<string, CatalogRecordV1>)
      : new Map(
          [...(records as Iterable<CatalogRecordV1>)].map((r) => [catalogRecordDigestV1(r), r]),
        );
  return (digest) => byDigest.get(digest);
}

const FIXTURE_RECORDS = new Map<string, CatalogRecordV1>();

/** Resolves every record a fixture marker helper (`instanceMarker`, `assemblyMarker`) has built. */
export const FIXTURE_CATALOG_RECORDS: CatalogRecordResolverV1 = (digest) =>
  FIXTURE_RECORDS.get(digest);

/** Make `record` resolvable through `FIXTURE_CATALOG_RECORDS`; returns its digest. */
export function registerFixtureRecord(record: CatalogRecordV1): string {
  const digest = catalogRecordDigestV1(record);
  FIXTURE_RECORDS.set(digest, record);
  return digest;
}

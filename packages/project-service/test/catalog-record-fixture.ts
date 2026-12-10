/** Catalog-record fixtures for tests that hand-write source naming records by marker. */
import {
  assemblyMarkerBodyV1,
  catalogRecordRowV1,
  type CatalogRecordRowV1,
  catalogRecordDigestV1,
  instanceMarkerBodyV1,
  type AssemblyRecordV1,
  type CatalogRecordResolverV1,
  type CatalogRecordV1,
  type InstanceRecordV1,
  type NormNode,
} from "@karst/nf-core";
import { catalogRecordsOfModulesV1 } from "@karst/nf-transform";

const RECORDS = new Map<string, CatalogRecordV1>();

/** Resolves every record a marker helper below has built. */
export const FIXTURE_CATALOG_RECORDS: CatalogRecordResolverV1 = (digest) => RECORDS.get(digest);

/** Make `record` resolvable through `FIXTURE_CATALOG_RECORDS`; returns its digest. */
export function registerFixtureRecord(record: unknown): string {
  const digest = catalogRecordDigestV1(record as CatalogRecordV1);
  RECORDS.set(digest, record as CatalogRecordV1);
  return digest;
}

/** The one-line instance marker comment for `record` (without trailing newline). */
export const instanceMarker = (record: InstanceRecordV1): string =>
  `/** ${instanceMarkerBodyV1(record.id, registerFixtureRecord(record))} */`;

/** The one-line assembly marker comment for `record` (without trailing newline). */
export const assemblyMarker = (record: AssemblyRecordV1): string =>
  `/** ${assemblyMarkerBodyV1(record.id, registerFixtureRecord(record))} */`;

/** A history port's `readCatalogRecords` over the fixture records. */
export const readFixtureCatalogRecords = (
  digests: readonly string[],
): ReadonlyMap<string, CatalogRecordV1> =>
  new Map(digests.flatMap((d) => (RECORDS.has(d) ? [[d, RECORDS.get(d)!] as const] : [])));

/** Store rows for every fixture record built so far. */
export const fixtureCatalogRecordRows = (): CatalogRecordRowV1[] =>
  [...RECORDS.values()].map((record) => catalogRecordRowV1(record));

/**
 * `filler` with each method's result records registered as fixture records. A host stores the
 * records a fill's printed modules name before parsing them; a test's parse of a result resolves
 * them through `FIXTURE_CATALOG_RECORDS` or `readFixtureCatalogRecords`.
 */
export function registeringFillRecords<Filler extends object>(filler: Filler): Filler {
  return Object.fromEntries(
    Object.entries(filler).map(([key, member]) => [
      key,
      typeof member !== "function"
        ? member
        : async (...args: unknown[]) => {
            const result: unknown = await (
              member as (...args: unknown[]) => Promise<unknown>
            ).apply(filler, args);
            const files = (
              result as { executed?: { outcome?: { files?: readonly { nf: NormNode }[] } } }
            )?.executed?.outcome?.files;
            if (files !== undefined)
              for (const record of catalogRecordsOfModulesV1(files.map((file) => file.nf)).values())
                registerFixtureRecord(record);
            return result;
          },
    ]),
  ) as Filler;
}

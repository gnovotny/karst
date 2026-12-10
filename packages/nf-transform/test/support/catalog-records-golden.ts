/**
 * The shape of `test/fixtures/catalog-records-golden.json`: the NF id and record seals of every
 * module the NF tests normalized with an inline catalog record, captured on the inline-record
 * normalizer (commit 30f88a18b on main) so the marker form can be checked against it. The
 * generator only ran on that commit and is gone; the file is not regenerated.
 */

/** The normalize options every golden module is normalized with. */
export const CATALOG_RECORDS_GOLDEN_OPTIONS = { admitsVehicleSpecifier: () => true } as const;

export interface CatalogRecordsGoldenModule {
  readonly name: string;
  readonly path: string;
  /** The module text in the inline-record form of 30f88a18b. */
  readonly text: string;
  /** Other project files the module needs to normalize; absent when it normalizes alone. */
  readonly siblings?: readonly { readonly path: string; readonly text: string }[];
  readonly nfId: string;
  /** Instance and assembly id to the seal its NF node holds. */
  readonly seals: Readonly<Record<string, string>>;
}

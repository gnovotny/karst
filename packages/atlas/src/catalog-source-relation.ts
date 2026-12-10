/** Catalog refill evidence. Source admission binds these addresses to its exact two images. */
import { isCanonicalId } from "@karst/crypto";
import { exactKeys, ownArray, ownRecord, stringValue } from "./own-walk";

export interface CatalogSourceSiteV1 {
  readonly modulePath: string;
  /** Full module-relative NF occurrence, after printing and source correlation. */
  readonly occurrence: readonly number[];
  readonly kind: "createSignal" | "createStore" | "component";
}
export interface CatalogSourcePairV1 {
  readonly previous: CatalogSourceSiteV1;
  readonly next: CatalogSourceSiteV1;
}
export interface CatalogSourceCorrespondenceV1 {
  readonly catalogPairs: readonly CatalogSourcePairV1[];
  /** Explicit exclusions also prevent ordinary unchanged-source carry during an upgrade. */
  readonly catalogResets: Readonly<{
    previous: readonly CatalogSourceSiteV1[];
    next: readonly CatalogSourceSiteV1[];
  }>;
}
export interface CatalogSourceRelationV1 extends CatalogSourceCorrespondenceV1 {
  readonly previousSourceId: `b3:${string}`;
  readonly nextSourceId: `b3:${string}`;
}

function ownSite(value: unknown): CatalogSourceSiteV1 {
  const row = ownRecord(value, "catalog site");
  exactKeys(row, ["modulePath", "occurrence", "kind"], [], "catalog site");
  if (row.kind !== "createSignal" && row.kind !== "createStore" && row.kind !== "component") {
    throw new TypeError("catalog site kind is invalid");
  }
  const occurrence = ownArray(row.occurrence, "catalog occurrence", (value) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      throw new TypeError("catalog occurrence index is invalid");
    }
    return value;
  });
  return Object.freeze({
    modulePath: stringValue(row.modulePath, "catalog module path", false),
    occurrence: Object.freeze(occurrence),
    kind: row.kind,
  });
}

/** Copies transport data once at its owning admission boundary; it does not grant authority. */
export function ownCatalogSourceCorrespondenceV1(value: unknown): CatalogSourceCorrespondenceV1 {
  const row = ownRecord(value, "catalog correspondence");
  exactKeys(row, ["catalogPairs", "catalogResets"], [], "catalog correspondence");
  const catalogPairs = ownArray(row.catalogPairs, "catalog pairs", (value) => {
    const pair = ownRecord(value, "catalog pair");
    exactKeys(pair, ["previous", "next"], [], "catalog pair");
    return Object.freeze({ previous: ownSite(pair.previous), next: ownSite(pair.next) });
  });
  const reset = ownRecord(row.catalogResets, "catalog resets");
  exactKeys(reset, ["previous", "next"], [], "catalog resets");
  return Object.freeze({
    catalogPairs: Object.freeze(catalogPairs),
    catalogResets: Object.freeze({
      previous: Object.freeze(ownArray(reset.previous, "previous catalog resets", ownSite)),
      next: Object.freeze(ownArray(reset.next, "next catalog resets", ownSite)),
    }),
  });
}

export function ownCatalogSourceRelationV1(value: unknown): CatalogSourceRelationV1 {
  const row = ownRecord(value, "catalog source relation");
  exactKeys(
    row,
    ["previousSourceId", "nextSourceId", "catalogPairs", "catalogResets"],
    [],
    "catalog source relation",
  );
  if (!isCanonicalId("b3:", row.previousSourceId) || !isCanonicalId("b3:", row.nextSourceId)) {
    throw new TypeError("catalog relation source identities are not canonical");
  }
  return Object.freeze({
    previousSourceId: row.previousSourceId,
    nextSourceId: row.nextSourceId,
    ...ownCatalogSourceCorrespondenceV1({
      catalogPairs: row.catalogPairs,
      catalogResets: row.catalogResets,
    }),
  });
}

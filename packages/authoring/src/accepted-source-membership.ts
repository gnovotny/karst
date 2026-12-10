/**
 * The `karst/` export membership accepted-source preparation normalizes
 * with. A leaf so narrow admission paths reuse it without the preparer.
 */
import { SolidCatalogSurface } from "./solid-catalog-surface.js";

export const COLD_SOLID_CATALOG = SolidCatalogSurface.open();
export const COLD_SOLID_CATALOG_MEMBERS: ReadonlySet<string> = new Set([
  ...COLD_SOLID_CATALOG.componentNames,
  ...COLD_SOLID_CATALOG.utilityNames,
]);

/** Other normalizations of accepted source reuse this so they admit the same imports. */
export function acceptedSourceAuthorImportableMembership(): ReadonlyMap<
  string,
  ReadonlySet<string>
> {
  return new Map([[COLD_SOLID_CATALOG.packageSpecifier, COLD_SOLID_CATALOG_MEMBERS]]);
}

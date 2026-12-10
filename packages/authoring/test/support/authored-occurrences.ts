import {
  authenticatedAuthoredSourceOccurrencesOf,
  normalizeProjectModules,
} from "@karst/nf-transform";
import type { AuthoredStatementOccurrence } from "../../src/module";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

/**
 * Normalization's authored occurrences for one source, for direct `deriveModuleFromNorm` calls on
 * its NF or on a forgery with the same top-level statements.
 */
export async function authoredOccurrencesOf(
  source: string,
  path = "app/main.tsx",
): Promise<readonly AuthoredStatementOccurrence[]> {
  const project = await normalizeProjectModules([{ path, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const occurrences = authenticatedAuthoredSourceOccurrencesOf(project.files[0]!);
  if (occurrences === null)
    throw new TypeError("normalized test source has no authored occurrences");
  return occurrences;
}

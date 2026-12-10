import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import {
  normalizeProjectModules,
  placeFilledTemplate,
  type TemplateFillResult,
} from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import { acceptedSourceAuthorImportableMembership } from "../../../authoring/src/accepted-source-membership.js";

/**
 * The module text a fill placed as a new module writes, after project normalization admits it
 * with the accepted-source `karst/catalog` membership.
 */
export async function filledModuleText(
  result: TemplateFillResult,
  path = "src/instance.tsx",
): Promise<string> {
  if (result.kind !== "filled") throw new Error(JSON.stringify(result));
  const outcome = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: [],
    operations: placeFilledTemplate(result, { kind: "module", path, export: "named" }),
  });
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
  const text = outcome.changed.find((row) => row.path === path)!.text;
  await normalizeProjectModules([{ path, source: text }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
  });
  return text;
}

/** Result type resolution over fixture modules, as the current head's NF serves it. */
import type { NormNode } from "@karst/nf-core";

import type { ResultTypeResolutionOptions } from "../../src/inline-result-type";
import { normalizeProjectModulesSync } from "../../src/project";
import { EMPTY_CATALOG_RECORDS } from "./catalog-records";

/** `moduleAt` over the NF of `sources` (path → text), normalized as one project. */
export function resultTypeModules(
  sources: Readonly<Record<string, string>>,
): ResultTypeResolutionOptions {
  const files = normalizeProjectModulesSync(
    Object.entries(sources).map(([path, source]) => ({ path, source })),
    { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
  ).files;
  const modules = new Map<string, NormNode>(files.map((file) => [file.path, file.nf]));
  return { moduleAt: (path) => modules.get(path) };
}

/** Exercise guidance examples through the production module normalizer. */
import {
  NormalizeError,
  normalizeProjectModules,
  splitFileEnvelope,
  type NormalizeProjectOptions,
} from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

export async function normalizeGuidanceModule(source: string, options?: NormalizeProjectOptions) {
  try {
    const project = await normalizeProjectModules(splitFileEnvelope(source), {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...options,
    });
    return {
      ok: true as const,
      classDegrades: project.classDegrades.map((row) => row.diagnostic),
    };
  } catch (error) {
    if (!(error instanceof NormalizeError)) throw error;
    return {
      ok: false as const,
      diagnostic: { code: error.code, message: error.detail },
    };
  }
}

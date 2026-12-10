/** The NF of a project's `src/app-config.ts`, as its accepted NF holds it, for the app settings read. */
import {
  acceptedSourceAuthorImportableMembership,
  normalizeOptionsForDerive,
} from "@karst/authoring/program-admission";
import { APP_CONFIG_PATH_V1 } from "@karst/authoring-surface/app-settings";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModulesSync, type NormProject } from "@karst/nf-transform";

/** `src/app-config.ts` of `files` normalized alone; no file when `files` has none. */
export function appConfigNorm(
  files: readonly { readonly path: string; readonly source: string }[],
): Pick<NormProject, "files"> {
  const config = files.filter((file) => file.path === APP_CONFIG_PATH_V1);
  if (config.length === 0) return { files: [] };
  return normalizeProjectModulesSync(config, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...normalizeOptionsForDerive({
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    }),
  });
}

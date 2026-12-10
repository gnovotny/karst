/**
 * Where Karst writes the modules it generates for a project, and the page paths it derives for
 * collections. These are conventions (design `upstream-project-layout` R3), not requirements: a
 * collection or component module elsewhere stays admitted.
 */
import { freeModuleStemV1 } from "@karst/nf-transform/template/module-stem";

/** A new collection module's directory. */
export const COLLECTION_MODULE_DIRECTORY_V1 = "src/server";
/** A new shared component module's directory, a fill's instance module among them. */
export const COMPONENT_MODULE_DIRECTORY_V1 = "src/components";

/**
 * `<directory>/<kebab(label)>.<extension>`, numbered past `taken` (which gains it), as the
 * classifier's fills name modules: "myNotes CollectionPage" in `src` →
 * `src/my-notes-collection-page.tsx`, then `src/my-notes-collection-page-2.tsx`. A path whose
 * `.ts` or `.tsx` twin is taken is taken too: both would make extensionless imports of their stem
 * ambiguous.
 */
export function generatedModulePathV1(
  directory: string,
  label: string,
  extension: "ts" | "tsx",
  taken: Set<string>,
): string {
  const path = `${freeModuleStemV1(directory, label, [".ts", ".tsx"], taken)}.${extension}`;
  taken.add(path);
  return path;
}

/** A new collection preset's key: camelCase, such as `myNotes` or `task2`. */
export const COLLECTION_KEY_V1 = /^[a-z][A-Za-z0-9]*$/u;

/**
 * A collection's derived list page path: `/my-notes` for `myNotes`. A camelCase key splits before
 * uppercase letters and lowercases (`task2` → `/task2`); any other key is unchanged (`/Task`,
 * `/stock_adjustments`), so no existing path moves.
 */
export function collectionRoutePathV1(key: string): string {
  return COLLECTION_KEY_V1.test(key)
    ? `/${key.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`
    : `/${key}`;
}

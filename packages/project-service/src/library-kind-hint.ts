/**
 * The next write for a library name sent as the wrong kind: `CRUD` named as a recipe is a
 * blueprint, so a not-found refusal (KST_RECIPE_NOT_FOUND, KST_BLUEPRINT_NOT_FOUND,
 * KST_TEMPLATE_NOT_FOUND) prints the form that names it as what it is.
 */
import type { JsonValue } from "@karst/nf-core";
import { LIBRARY_RECIPE_RECORDS } from "@karst/authoring-surface/recipes";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { LIBRARY_BLUEPRINT_RECORDS } from "./blueprints.gen.js";

export type LibraryKindV1 = "recipe" | "blueprint" | "template";

/**
 * The kind other than `sent` the library holds `name` as, if any: a recipe (only where `recipes`:
 * a program takes none), then a blueprint, then a template.
 */
function libraryKindOf(
  name: string,
  sent: LibraryKindV1,
  recipes: boolean,
): LibraryKindV1 | undefined {
  if (recipes && sent !== "recipe" && LIBRARY_RECIPE_RECORDS.some((row) => row.name === name))
    return "recipe";
  if (sent !== "blueprint" && LIBRARY_BLUEPRINT_RECORDS.some((row) => row.name === name))
    return "blueprint";
  if (sent !== "template" && libraryTemplateRecords().some((row) => row.export === name))
    return "template";
  return undefined;
}

/**
 * What a refusal of `name` sent as `sent` says after "has no …": the kind the library holds it
 * as, and the form to send in its place, with `params` as sent; `read` for `template_read`,
 * `write` for an `application_write` entry, `either` where the caller is not known; `recipes`
 * false on a program, which takes no recipe. Undefined when the library holds it as no other kind.
 */
export function libraryKindHintV1(
  name: string,
  sent: LibraryKindV1,
  context: "read" | "write" | "either",
  params?: JsonValue,
  recipes = true,
): string | undefined {
  const kind = libraryKindOf(name, sent, recipes);
  if (kind === undefined) return undefined;
  const ref = { [kind === "template" ? "library" : kind]: name };
  const withParams = kind !== "template" && params !== undefined ? { params } : {};
  const read = `template_read with ${JSON.stringify({ template: ref, ...withParams })}`;
  const entry = kind === "blueprint" ? "assembly.create" : "recipe.expand";
  const write =
    kind === "template"
      ? `an instance.create with template ${JSON.stringify(ref)}; template_read with ${JSON.stringify({ template: ref })} lists its fills`
      : params === undefined
        ? `an ${entry} with ${kind} ${JSON.stringify(name)} and its params`
        : JSON.stringify({ kind: entry, [kind]: name, params });
  const next =
    context === "read"
      ? `send ${read}`
      : context === "write"
        ? `send this entry as ${write}`
        : `in template_read name it ${JSON.stringify(ref)}; in application_write send ${write}`;
  return `${name} is a ${kind}: ${next}`;
}

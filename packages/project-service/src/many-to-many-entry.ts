/**
 * The `ManyToMany` `recipe.expand` entry a refusal prints for a many-to-many link: a link
 * collection `collection` with one relationship to `left` and one to `right`, and its own
 * `fields`, the first of them its title. A relationship's name is given only where it is not the
 * side's singular, which the recipe takes by default (`singularKey`); a link of a collection to
 * itself names its second side.
 */
import type { JsonValue } from "@karst/nf-core";
import { singularKey } from "@karst/catalog/readable-label";

export interface ManyToManyLinkV1 {
  readonly collection: string;
  readonly left: string;
  readonly right: string;
  readonly leftField: string;
  readonly rightField: string;
  readonly fields: readonly Readonly<Record<string, JsonValue>>[];
  readonly titleField: string;
}

export function manyToManyEntryV1(link: ManyToManyLinkV1): JsonValue {
  return {
    kind: "recipe.expand",
    recipe: "ManyToMany",
    params: {
      collection: link.collection,
      left: link.left,
      right: link.right,
      ...(link.leftField === singularKey(link.left) ? {} : { leftField: link.leftField }),
      ...(link.rightField === singularKey(link.right) && link.left !== link.right
        ? {}
        : { rightField: link.rightField }),
      fields: link.fields,
      titleField: link.titleField,
    },
  };
}

/** The check a printed entry ends with: its save lists the links on both sides' record pages. */
export function manyToManyCheckV1(link: ManyToManyLinkV1): string {
  return `Check: the status is "saved", and the entry's expanded.crud.related has an instance for field ${JSON.stringify(link.leftField)} and for field ${JSON.stringify(link.rightField)}.`;
}

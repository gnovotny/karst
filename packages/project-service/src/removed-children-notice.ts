/**
 * KST_TEMPLATE_CHILDREN_REMOVED: a saved `instance.update` sent a child list that left out
 * recorded children of the slot, so it removed them, since a sent list replaces the slot's
 * children. One notice per such slot names the removed children and prints the append that adds
 * them back with their recorded fills, after the slot's current children.
 *
 * Pure over the entry outcomes the write already holds (`removedChildren`, from `updatedFillsV1`).
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import { catalogItemTemplateV1, type JsonValue } from "@karst/nf-core";
import type { ApplicationBatchEntryOutcomeV1 } from "./application-write.js";
import { sentFillsV1 } from "./unrendered-notice.js";

const nameOf = (item: string): string =>
  item.startsWith("library:")
    ? item.slice("library:".length)
    : item.slice(item.lastIndexOf("#") + 1);

const englishList = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** One notice per slot whose sent child list a saved entry of `entries` removed children from. */
export function removedChildrenNoticesV1(
  entries: readonly ApplicationBatchEntryOutcomeV1[],
): readonly GateDiagnostic[] {
  return entries.flatMap((entry) =>
    (entry.removedChildren ?? []).map((row): GateDiagnostic => {
      const node = row.address.slice(0, row.address.lastIndexOf("/"));
      const slot = row.address.slice(node.length + 1);
      const of = node === "root" ? "" : ` of its ${nameOf(row.template)} (key ${node})`;
      const operation: JsonValue = {
        kind: "instance.update",
        id: row.id,
        changes: {
          append: {
            template: catalogItemTemplateV1(row.template) as unknown as JsonValue,
            slot,
            children: row.children.map((child) => ({
              template: catalogItemTemplateV1(child.item) as unknown as JsonValue,
              fills: sentFillsV1(child.fills),
            })),
          },
        },
      };
      return {
        code: "KST_TEMPLATE_CHILDREN_REMOVED",
        fault: "user",
        message: [
          `Saved. This instance.update of ${row.id} sent ${slot}${of} as a list without ${englishList(row.children.map((child) => `${child.key} (${nameOf(child.item)})`))}, so it removed them: a list you send replaces the slot's children.`,
          "If the user asked to remove them, the save stands. Otherwise send this append: it adds them back after the slot's current children. To also add a new child, put it in children after them.",
          JSON.stringify(operation),
          "Check: app_observe shows the removed children again.",
        ].join("\n"),
        repair: {
          id: "revise-append",
          params: {
            id: row.id,
            address: row.address,
            removed: row.children.map((child) => child.key),
            operation,
          },
        },
      };
    }),
  );
}

import { catalogEntries } from "./catalog-entries.gen";
import {
  catalogComponentGuidance,
  catalogFamilyExamples,
  type CatalogEntry,
} from "./catalog-entry";
import { solidCatalogUtilityEntries } from "./guidance-utilities";
import { formischGuidance } from "./formisch-guidance";
import type { SolidCatalogEntry, SolidCatalogGuidanceSource } from "./types";

/** Join module sidecars without importing their runtime components. */
export function composeSolidCatalogGuidance(
  declarations: readonly CatalogEntry[],
): SolidCatalogGuidanceSource {
  const composed = catalogComponentGuidance(declarations);
  const dialogExample: SolidCatalogEntry = {
    id: "example/dialog-minimal",
    kind: "example",
    title: "Minimal Dialog",
    description: "Dialog with a trigger, titled content, and description.",
    apiExports: [
      "Button",
      "Dialog",
      "DialogContent",
      "DialogTrigger",
      "DialogTitle",
      "DialogDescription",
    ],
    relatedEntries: ["family/dialog"],
    guidance: "Copy this exact composition and replace the trigger label and panel body.",
    examples: [catalogFamilyExamples(declarations)["family/dialog"]!],
  };
  return Object.freeze({
    components: Object.freeze(composed.components),
    utilities: Object.freeze(
      solidCatalogUtilityEntries.map((entry) => ({ exportName: entry.title, entry: entry.id })),
    ),
    entries: Object.freeze([
      ...composed.entries.map((entry) =>
        entry.id === "family/dialog"
          ? { ...entry, relatedEntries: [...entry.relatedEntries, dialogExample.id] }
          : entry.id === "family/formisch"
            ? {
                ...entry,
                relatedEntries: [...entry.relatedEntries, ...formischGuidance.map(({ id }) => id)],
              }
            : entry,
      ),
      ...solidCatalogUtilityEntries,
      ...formischGuidance,
      dialogExample,
    ]),
  });
}

/** Authored descriptions, stable ids, relationships, behavior notes and examples. */
export const solidCatalogGuidance = composeSolidCatalogGuidance(catalogEntries);

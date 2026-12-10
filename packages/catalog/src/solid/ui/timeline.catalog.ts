import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Timeline: {
      description: "Ordered status timeline rendered from item data.",
      guidance:
        "The active-item index controls active bullets and connecting lines, which turn the primary color; -1 leaves the whole timeline inactive. Titles are small medium text, descriptions smaller muted text.",
      section: "Data display",
      directoryOrder: 7,
    },
  },
});

import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    BadgeDelta: {
      description: "Badge that pairs a directional delta icon with status coloring.",
      guidance:
        "Use for increase, decrease, or unchanged status; the direction determines the arrow and the Badge status variant: success for an increase, warning for unchanged, error for a decrease.",
      relatedExports: ["Badge"],
      section: "Data display",
      directoryOrder: 9,
      directoryNote: "numeric change",
    },
  },
});

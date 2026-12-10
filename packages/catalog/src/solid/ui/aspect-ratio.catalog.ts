import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    AspectRatio: {
      description: "Container that preserves a fixed width-to-height ratio.",
      guidance:
        "Render media or other fill content as its child; the container defaults to a square ratio.",
      section: "Layout and navigation",
      directoryOrder: 4,
    },
  },
});

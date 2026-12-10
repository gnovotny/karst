import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Steps: {
      description:
        "Numbered list of step titles with optional content and an optional current step.",
      guidance:
        'Pass steps as [{ title, content? }]; content renders under its title. current is the zero-based active index: earlier steps show completed, later steps upcoming, and steps.length or more marks every step completed. Without current it is a static guide with no progress state. orientation is horizontal (the default) or vertical. The active step carries aria-current="step" and each stated step has screen-reader text for completed, current or upcoming.',
      section: "Layout and navigation",
    },
  },
});

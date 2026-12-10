import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    ProgressCircle: {
      description: "Circular progress indicator with optional centered child content.",
      guidance:
        "A progressbar from 0 to 100: name it with aria-label. Values outside 0-100 are clamped; omitted values render at zero, and the arc eases to a new value unless showAnimation is false.",
      section: "Data display",
      directoryOrder: 6,
    },
  },
});

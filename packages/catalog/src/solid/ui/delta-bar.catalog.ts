import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    DeltaBar: {
      description: "Centered horizontal indicator for positive or negative percentage change.",
      guidance:
        "Positive values extend right and negative values left; semantic color depends on whether increase is considered positive.",
      section: "Data display",
      directoryOrder: 10,
      directoryNote: "signed change",
    },
  },
});

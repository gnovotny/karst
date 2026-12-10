import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    BarList: {
      description: "Ranked horizontal bars with names and formatted numeric values.",
      guidance:
        "Rows sort their supplied data in place, descending by default. Link rows open a new browsing context unless a target is supplied.",
      section: "Data display",
      directoryOrder: 8,
      directoryNote: "ranked bars",
    },
  },
});

import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Spinner: {
      description: "Spinning indicator for work of unknown duration.",
      guidance:
        'Size it with a size-* class; it takes the text color. It announces "Loading" unless aria-label is given.',
      section: "Overlays and feedback",
      directoryOrder: 13,
    },
  },
});

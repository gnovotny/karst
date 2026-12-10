import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    ShimmerText: {
      description: "Live text with a light sweeping across it, for work in progress.",
      guidance:
        'Pass the text as a string child, such as "Generating summary…"; a trailing ellipsis becomes animated dots. Use it for a status line while work runs, and plain text once it is done. Truncate with a class such as truncate.',
      section: "Overlays and feedback",
      directoryOrder: 14,
    },
  },
});

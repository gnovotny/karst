import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Skeleton: {
      description: "Animated placeholder surface for loading layouts.",
      guidance:
        "Use standalone with explicit dimensions, such as h-4 w-1/2 for a line or size-12 rounded-full for an avatar; it has no size of its own. The fill pulses unless animate is false; with reduced motion it holds still.",
      section: "Data display",
      directoryOrder: 5,
    },
  },
});

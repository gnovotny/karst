import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Badge: {
      description: "Compact status or category label.",
      guidance:
        "Use as a standalone inline label; its visual choices are documented by the generated TypeScript declaration. `color` takes one of the tag palette hues (blue, green, amber, purple, teal, orange, pink, red, gray) and overrides `variant`; each hue is a pair of theme tokens, `--tag-<hue>` and `--tag-<hue>-foreground`, with dark-theme values.",
      relatedExports: ["BadgeDelta"],
      section: "Data display",
      directoryOrder: 2,
    },
  },
});

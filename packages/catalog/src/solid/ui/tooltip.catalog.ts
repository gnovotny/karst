import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Tooltip: {
      description: "Root for brief supplementary text associated with a trigger.",
      guidance:
        "Compose TooltipTrigger and TooltipContent beneath this root; the root owns disclosure timing and positioning.",
    },
    TooltipContent: {
      description: "Portalled positioned surface for tooltip text.",
      guidance: "Place inside Tooltip; it creates its own portal.",
    },
    TooltipTrigger: {
      description: "Reference control that reveals tooltip content.",
      guidance: "Place inside Tooltip around the interactive target.",
    },
  },
  family: {
    id: "family/tooltip",
    title: "Tooltip",
    root: "Tooltip",
    members: [
      {
        exportName: "Tooltip",
      },
      {
        exportName: "TooltipTrigger",
        ancestors: ["Tooltip"],
      },
      {
        exportName: "TooltipContent",
        ancestors: ["Tooltip"],
      },
    ],
    description: "Brief supplementary popup composed from a root, trigger, and portalled content.",
    guidance:
      "Tooltip owns disclosure timing and positioning: it opens 260 ms after hover or keyboard focus (not on a focus a script moves), closes 80 ms after, and sits on top with an arrow, flipping when there is no room (`placement` picks another side). TooltipTrigger is the reference and TooltipContent is the short text. A tooltip adds to a control that is already named; an icon-only button is IconButton, whose label is its tooltip.",
    section: "Overlays and feedback",
    directoryOrder: 8,
  },
  example: `import { Tooltip, TooltipTrigger, TooltipContent } from "karst/catalog";

export function TooltipExample() {
  return (
    <Tooltip>
      <TooltipTrigger>Help</TooltipTrigger><TooltipContent>Additional information.</TooltipContent>
    </Tooltip>
  );
}
`,
  probe: {
    text: "Help",
  },
});

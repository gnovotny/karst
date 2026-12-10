import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Popover: {
      description: "Root for interactive content anchored to an explicit trigger.",
      guidance:
        "Compose PopoverTrigger and PopoverContent under this root; the root owns open and positioning state.",
    },
    PopoverContent: {
      description: "Portalled positioned surface for popover content.",
      guidance:
        "Place inside Popover; it creates its own portal. Its accessible name is its PopoverTitle, else its trigger's text; pass aria-label when neither names it. When it closes, focus returns to the element that opened it, also when a click on blank space closed it.",
    },
    PopoverDescription: {
      description: "Accessible supporting text for a popover.",
      guidance: "Place inside PopoverContent, after PopoverTitle.",
    },
    PopoverTitle: {
      description: "Accessible heading for a popover; it names the content.",
      guidance: "Place first inside PopoverContent when the content has a heading.",
    },
    PopoverTrigger: {
      description: "Control that opens its popover.",
      guidance: "Place inside Popover around the visible trigger content.",
    },
  },
  family: {
    id: "family/popover",
    title: "Popover",
    root: "Popover",
    members: [
      {
        exportName: "Popover",
      },
      {
        exportName: "PopoverTrigger",
        ancestors: ["Popover"],
      },
      {
        exportName: "PopoverContent",
        ancestors: ["Popover"],
      },
      {
        exportName: "PopoverTitle",
        ancestors: ["Popover", "PopoverContent"],
      },
      {
        exportName: "PopoverDescription",
        ancestors: ["Popover", "PopoverContent"],
      },
    ],
    description:
      "Interactive anchored popup composed from a root, trigger, portalled content, and optional title and description.",
    guidance:
      "Popover owns open and positioning state; PopoverTrigger is the reference and PopoverContent is the positioned surface. A PopoverTitle names the content.",
    section: "Overlays and feedback",
    directoryOrder: 7,
  },
  example: `import { Popover, PopoverTrigger, PopoverContent, PopoverTitle, PopoverDescription } from "karst/catalog";

export function PopoverExample() {
  return (
    <Popover>
      <PopoverTrigger>Details</PopoverTrigger>
      <PopoverContent>
        <PopoverTitle>Details</PopoverTitle>
        <PopoverDescription>Additional information.</PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}
`,
  probe: {
    text: "Details",
  },
});

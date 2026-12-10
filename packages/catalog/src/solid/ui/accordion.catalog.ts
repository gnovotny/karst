import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Accordion: {
      description: "Root for a vertically stacked set of expandable sections.",
      guidance: "Place AccordionItem children inside this root; the root owns expanded-item state.",
    },
    AccordionContent: {
      description: "Animated content region for one accordion item.",
      guidance:
        "Place after the matching trigger inside AccordionItem; its height grows open and shrinks closed over 200 ms.",
    },
    AccordionItem: {
      description: "One independently addressable section in an accordion.",
      guidance:
        "Place inside Accordion and give it the item identity required by the TypeScript API.",
    },
    AccordionTrigger: {
      description: "Header control that expands or collapses its accordion item.",
      guidance: "Place inside AccordionItem; it supplies the header wrapper and disclosure icon.",
    },
  },
  family: {
    id: "family/accordion",
    title: "Accordion",
    root: "Accordion",
    members: [
      {
        exportName: "Accordion",
      },
      {
        exportName: "AccordionItem",
        ancestors: ["Accordion"],
      },
      {
        exportName: "AccordionTrigger",
        ancestors: ["Accordion", "AccordionItem"],
      },
      {
        exportName: "AccordionContent",
        ancestors: ["Accordion", "AccordionItem"],
      },
    ],
    description: "Expandable sections composed from a root, items, triggers, and content regions.",
    guidance:
      "Accordion is the root. Each AccordionItem contains its own AccordionTrigger and AccordionContent.",
    section: "Layout and navigation",
    directoryOrder: 6,
  },
  example: `import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "karst/catalog";

export function AccordionExample() {
  return (
    <Accordion multiple={false} collapsible>
      <AccordionItem value="details">
        <AccordionTrigger>Details</AccordionTrigger>
        <AccordionContent>Additional information.</AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
`,
  probe: {
    text: "Details",
  },
});

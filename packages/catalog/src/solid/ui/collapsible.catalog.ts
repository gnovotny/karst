import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Collapsible: {
      description: "Root for a disclosure whose content can expand and collapse.",
      guidance: "Compose CollapsibleTrigger and CollapsibleContent under this root.",
    },
    CollapsibleContent: {
      description: "Content region controlled by a collapsible root.",
      guidance:
        "Place inside Collapsible after its trigger. It is unstyled and opens and closes instantly. `exitDuration` keeps it mounted that many milliseconds after closing so a `data-[closed]` animation can play; default 0.",
    },
    CollapsiblePanel: {
      description:
        "Collapsible content that animates its height and opacity as it opens and closes.",
      guidance:
        "Use in place of CollapsibleContent inside Collapsible. It opens and closes over 200 ms and ends at the content's natural height, so content that grows while open is not clipped. Reduced motion makes both near instant. Under a Collapsible with `forceMount`, closed content stays mounted at zero height. Its exit length is fixed and takes no `exitDuration`.",
    },
    CollapsibleTrigger: {
      description: "Control that toggles collapsible content.",
      guidance: "Place inside Collapsible.",
    },
  },
  family: {
    id: "family/collapsible",
    title: "Collapsible",
    root: "Collapsible",
    members: [
      {
        exportName: "Collapsible",
      },
      {
        exportName: "CollapsibleTrigger",
        ancestors: ["Collapsible"],
      },
      {
        exportName: "CollapsibleContent",
        ancestors: ["Collapsible"],
      },
      {
        exportName: "CollapsiblePanel",
        ancestors: ["Collapsible"],
      },
    ],
    description: "Disclosure composed from a state root, trigger, and content.",
    guidance:
      "Collapsible owns open state; place CollapsibleTrigger and CollapsibleContent, or the animated CollapsiblePanel, beneath it.",
    section: "Layout and navigation",
    directoryOrder: 7,
  },
  example: `import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "karst/catalog";

export function CollapsibleExample() {
  return (
    <Collapsible>
      <CollapsibleTrigger>Show details</CollapsibleTrigger>
      <CollapsibleContent>Additional information.</CollapsibleContent>
    </Collapsible>
  );
}
`,
  probe: {
    text: "Show details",
  },
});

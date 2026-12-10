import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    ToggleGroup: {
      description: "Root for a related set of single- or multiple-selection toggle items.",
      guidance:
        "Place ToggleGroupItem children inside; group styling choices flow through context to its items.",
    },
    ToggleGroupItem: {
      description: "One selectable control in a toggle group.",
      guidance:
        "Place inside ToggleGroup; group-level styling is inherited unless the item supplies its own supported choice.",
    },
  },
  family: {
    id: "family/toggle-group",
    title: "Toggle Group",
    root: "ToggleGroup",
    members: [
      {
        exportName: "ToggleGroup",
      },
      {
        exportName: "ToggleGroupItem",
        ancestors: ["ToggleGroup"],
      },
    ],
    description:
      "Related single- or multiple-selection toggle controls with shared styling context.",
    guidance:
      "ToggleGroup owns selection and provides styling choices; place ToggleGroupItem children directly inside it.",
    section: "Controls and forms",
    directoryOrder: 11,
  },
  example: `import { ToggleGroup, ToggleGroupItem } from "karst/catalog";

export function ToggleGroupExample() {
  return (
    <ToggleGroup multiple={false} defaultValue="left" aria-label="Alignment">
      <ToggleGroupItem value="left">Left</ToggleGroupItem><ToggleGroupItem value="right">Right</ToggleGroupItem>
    </ToggleGroup>
  );
}
`,
  probe: {
    text: "Left",
  },
});

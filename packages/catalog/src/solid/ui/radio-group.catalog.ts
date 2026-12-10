import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    RadioGroup: {
      description: "Root for a single-selection set of radio items.",
      guidance:
        "Place RadioGroupItem children beneath this root; the root owns selection and keyboard behavior.",
    },
    RadioGroupItem: {
      description: "Complete radio option with input, control, indicator, and child content.",
      guidance:
        "Place inside RadioGroup and nest RadioGroupItemLabel as its child when a visible label is needed.",
    },
    RadioGroupItemLabel: {
      description: "Accessible label for one radio-group item.",
      guidance: "Place inside RadioGroupItem.",
    },
  },
  family: {
    id: "family/radio-group",
    title: "Radio Group",
    root: "RadioGroup",
    members: [
      {
        exportName: "RadioGroup",
      },
      {
        exportName: "RadioGroupItem",
        ancestors: ["RadioGroup"],
      },
      {
        exportName: "RadioGroupItemLabel",
        ancestors: ["RadioGroup", "RadioGroupItem"],
      },
    ],
    description: "Single-selection group composed from complete radio items and their labels.",
    guidance:
      "RadioGroup owns selection. Each RadioGroupItem includes its input, control, and indicator and may contain RadioGroupItemLabel.",
    section: "Controls and forms",
    directoryOrder: 4,
  },
  example: `import { RadioGroup, RadioGroupItem, RadioGroupItemLabel } from "karst/catalog";

export function RadioGroupExample() {
  return (
    <RadioGroup defaultValue="apple" aria-label="Fruit">
      <RadioGroupItem value="apple"><RadioGroupItemLabel>Apple</RadioGroupItemLabel></RadioGroupItem>
      <RadioGroupItem value="banana"><RadioGroupItemLabel>Banana</RadioGroupItemLabel></RadioGroupItem>
    </RadioGroup>
  );
}
`,
  probe: {
    text: "Apple",
  },
});

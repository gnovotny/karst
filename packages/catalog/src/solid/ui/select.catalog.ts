import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Select: {
      description: "Root for choosing one or more values from a popup listbox.",
      guidance:
        "Compose label and validation text with a trigger/value, hidden select, and content/items under this root.",
    },
    SelectContent: {
      description: "Portalled select popup containing the primitive listbox.",
      guidance: "Place inside Select; it creates its portal and listbox internally.",
    },
    SelectDescription: {
      description: "Accessible supporting text for a select.",
      guidance: "Place inside Select.",
    },
    SelectErrorMessage: {
      description: "Validation error message for a select.",
      guidance: "Place inside Select; visibility follows the primitive validation state.",
    },
    SelectHiddenSelect: {
      description: "Native hidden select that mirrors selection for forms.",
      guidance: "Place inside Select when native form participation is required.",
    },
    SelectItem: {
      description: "Selectable option with built-in label and selected indicator.",
      guidance: "Place within SelectContent; its children become the option label.",
    },
    SelectLabel: {
      description: "Accessible label for a select.",
      guidance: "Place inside Select.",
    },
    SelectTrigger: {
      description: "Control that opens a select popup.",
      guidance:
        "Place inside Select and nest SelectValue as the visible value; the disclosure icon is supplied automatically.",
    },
    SelectValue: {
      description: "Visible selected-value renderer for a select trigger.",
      guidance: "Place inside SelectTrigger.",
    },
  },
  family: {
    id: "family/select",
    title: "Select",
    root: "Select",
    members: [
      {
        exportName: "Select",
      },
      {
        exportName: "SelectLabel",
        ancestors: ["Select"],
      },
      {
        exportName: "SelectTrigger",
        ancestors: ["Select"],
      },
      {
        exportName: "SelectValue",
        ancestors: ["Select", "SelectTrigger"],
      },
      {
        exportName: "SelectHiddenSelect",
        ancestors: ["Select"],
      },
      {
        exportName: "SelectContent",
        ancestors: ["Select"],
      },
      {
        exportName: "SelectItem",
        ancestors: ["Select", "SelectContent"],
      },
      {
        exportName: "SelectDescription",
        ancestors: ["Select"],
      },
      {
        exportName: "SelectErrorMessage",
        ancestors: ["Select"],
      },
    ],
    description:
      "Form select composed from labels and validation text, a trigger/value, native form mirror, and popup options.",
    guidance:
      "Select owns selection. SelectTrigger contains SelectValue; SelectContent supplies its listbox and SelectItem children; SelectHiddenSelect mirrors form state.",
    section: "Controls and forms",
    directoryOrder: 5,
  },
  example: `import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "karst/catalog";

export function SelectExample() {
  return (
    <Select options={["Apple", "Banana"]} placeholder="Choose a fruit"
      itemComponent={props => <SelectItem item={props.item}>{props.item.rawValue}</SelectItem>}
    >
      <SelectTrigger aria-label="Fruit"><SelectValue<string>>{state => state.selectedOption()}</SelectValue></SelectTrigger>
      <SelectContent />
    </Select>
  );
}
`,
  probe: {
    selector: '[aria-label="Fruit"]',
  },
});

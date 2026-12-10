import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Combobox: {
      description: "Root for an editable selection control with a filtered listbox.",
      guidance:
        "Compose control/input/trigger, hidden select, and content/item parts under this root.",
    },
    ComboboxContent: {
      description: "Portalled combobox popup containing the primitive listbox.",
      guidance: "Place inside Combobox; it creates the portal and listbox internally.",
    },
    ComboboxControl: {
      description: "Layout container for the combobox input and trigger.",
      guidance: "Place inside Combobox and nest ComboboxInput with ComboboxTrigger.",
    },
    ComboboxHiddenSelect: {
      description: "Native hidden select that mirrors combobox selection for forms.",
      guidance: "Place inside Combobox when native form participation is required.",
    },
    ComboboxInput: {
      description: "Editable text input for a combobox.",
      guidance: "Place inside ComboboxControl.",
    },
    ComboboxItem: {
      description: "Selectable option in combobox content.",
      guidance:
        "Render in the ComboboxContent listbox; nest label and indicator parts when needed.",
    },
    ComboboxItemIndicator: {
      description: "Selected-state indicator for a combobox item.",
      guidance: "Place inside ComboboxItem; a check mark is rendered when no child is supplied.",
    },
    ComboboxItemLabel: {
      description: "Label part for a combobox item.",
      guidance: "Place inside ComboboxItem.",
    },
    ComboboxSection: {
      description: "Grouped section inside a combobox listbox.",
      guidance: "Place within ComboboxContent to organize related items.",
    },
    ComboboxTrigger: {
      description: "Control that opens the combobox popup.",
      guidance:
        "Place inside ComboboxControl; it renders a sort-chevron icon when no child is supplied.",
    },
  },
  family: {
    id: "family/combobox",
    title: "Combobox",
    root: "Combobox",
    members: [
      {
        exportName: "Combobox",
      },
      {
        exportName: "ComboboxControl",
        ancestors: ["Combobox"],
      },
      {
        exportName: "ComboboxInput",
        ancestors: ["Combobox", "ComboboxControl"],
      },
      {
        exportName: "ComboboxTrigger",
        ancestors: ["Combobox", "ComboboxControl"],
      },
      {
        exportName: "ComboboxHiddenSelect",
        ancestors: ["Combobox"],
      },
      {
        exportName: "ComboboxContent",
        ancestors: ["Combobox"],
      },
      {
        exportName: "ComboboxSection",
        ancestors: ["Combobox", "ComboboxContent"],
      },
      {
        exportName: "ComboboxItem",
        ancestors: ["Combobox", "ComboboxContent"],
      },
      {
        exportName: "ComboboxItemLabel",
        ancestors: ["Combobox", "ComboboxContent", "ComboboxItem"],
      },
      {
        exportName: "ComboboxItemIndicator",
        ancestors: ["Combobox", "ComboboxContent", "ComboboxItem"],
      },
    ],
    description:
      "Editable selection control composed from input controls, popup content, and option parts.",
    guidance:
      "Combobox owns selection and filtering. ComboboxControl groups input and trigger; ComboboxContent supplies the listbox for sections and items.",
    section: "Controls and forms",
    directoryOrder: 6,
  },
  example: `import { Combobox, ComboboxControl, ComboboxInput, ComboboxTrigger, ComboboxContent, ComboboxItem, ComboboxItemLabel } from "karst/catalog";

export function ComboboxExample() {
  return (
    <Combobox
      options={["Apple", "Banana"]}
      itemComponent={props => <ComboboxItem item={props.item}><ComboboxItemLabel>{props.item.rawValue}</ComboboxItemLabel></ComboboxItem>}
    >
      <ComboboxControl aria-label="Fruit"><ComboboxInput /><ComboboxTrigger /></ComboboxControl>
      <ComboboxContent />
    </Combobox>
  );
}
`,
  probe: {
    selector: '[aria-label="Fruit"]',
  },
});

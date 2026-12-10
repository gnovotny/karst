import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    NumberField: {
      description: "Root for numeric input with validation and step controls.",
      guidance:
        "Compose label, group/input/step triggers, description, and error message beneath this root.",
    },
    NumberFieldDecrementTrigger: {
      description: "Control that decreases a number field by its configured step.",
      guidance:
        "Place inside NumberFieldGroup; it supplies a down chevron when no child is provided.",
    },
    NumberFieldDescription: {
      description: "Accessible supporting text for a number field.",
      guidance: "Place inside NumberField.",
    },
    NumberFieldErrorMessage: {
      description: "Validation error message for a number field.",
      guidance:
        "Place inside NumberField; visibility follows the underlying field validation state.",
    },
    NumberFieldGroup: {
      description: "Positioning and focus-ring wrapper for a number-field input and step controls.",
      guidance:
        "Place inside NumberField and nest the input with increment and decrement triggers.",
    },
    NumberFieldIncrementTrigger: {
      description: "Control that increases a number field by its configured step.",
      guidance:
        "Place inside NumberFieldGroup; it supplies an up chevron when no child is provided.",
    },
    NumberFieldInput: {
      description: "Editable input for a number field.",
      guidance: "Place inside NumberFieldGroup.",
    },
    NumberFieldLabel: {
      description: "Accessible label for a number field.",
      guidance: "Place inside NumberField.",
    },
  },
  family: {
    id: "family/number-field",
    title: "Number Field",
    root: "NumberField",
    members: [
      {
        exportName: "NumberField",
      },
      {
        exportName: "NumberFieldLabel",
        ancestors: ["NumberField"],
      },
      {
        exportName: "NumberFieldGroup",
        ancestors: ["NumberField"],
      },
      {
        exportName: "NumberFieldInput",
        ancestors: ["NumberField", "NumberFieldGroup"],
      },
      {
        exportName: "NumberFieldIncrementTrigger",
        ancestors: ["NumberField", "NumberFieldGroup"],
      },
      {
        exportName: "NumberFieldDecrementTrigger",
        ancestors: ["NumberField", "NumberFieldGroup"],
      },
      {
        exportName: "NumberFieldDescription",
        ancestors: ["NumberField"],
      },
      {
        exportName: "NumberFieldErrorMessage",
        ancestors: ["NumberField"],
      },
    ],
    description:
      "Numeric form field with label, grouped input and step controls, description, and validation message.",
    guidance:
      "NumberField owns value and validation. NumberFieldGroup contains input plus increment and decrement triggers; label and messages remain direct field parts.",
    section: "Controls and forms",
    directoryOrder: 13,
  },
  example: `import { NumberField, NumberFieldGroup, NumberFieldInput, NumberFieldIncrementTrigger, NumberFieldDecrementTrigger } from "karst/catalog";

export function NumberFieldExample() {
  return (
    <NumberField defaultValue={1} minValue={0}>
      <NumberFieldGroup><NumberFieldInput aria-label="Quantity" /><NumberFieldIncrementTrigger /><NumberFieldDecrementTrigger /></NumberFieldGroup>
    </NumberField>
  );
}
`,
  probe: {
    selector: '[aria-label="Quantity"]',
  },
});

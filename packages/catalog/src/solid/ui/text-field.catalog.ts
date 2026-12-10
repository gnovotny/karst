import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    TextField: {
      description: "Root for a text input or textarea with label and validation messaging.",
      guidance:
        "Compose one input or textarea with optional label, description, and error message under this root.",
    },
    TextFieldDescription: {
      description: "Accessible supporting text for a text field.",
      guidance: "Place inside TextField.",
    },
    TextFieldErrorMessage: {
      description: "Validation error message for a text field.",
      guidance: "Place inside TextField; visibility follows primitive validation state.",
    },
    TextFieldInput: {
      description: "Single-line input for a text field.",
      guidance: "Place inside TextField; its native input type defaults to text.",
    },
    TextFieldLabel: {
      description: "Accessible label for a text field.",
      guidance: "Place inside TextField.",
    },
    TextFieldTextArea: {
      description: "Multiline input for a text field.",
      guidance:
        "Place inside TextField instead of TextFieldInput when multiline entry is required.",
    },
  },
  family: {
    id: "family/text-field",
    title: "Text Field",
    root: "TextField",
    members: [
      {
        exportName: "TextField",
      },
      {
        exportName: "TextFieldLabel",
        ancestors: ["TextField"],
      },
      {
        exportName: "TextFieldInput",
        ancestors: ["TextField"],
      },
      {
        exportName: "TextFieldTextArea",
        ancestors: ["TextField"],
      },
      {
        exportName: "TextFieldDescription",
        ancestors: ["TextField"],
      },
      {
        exportName: "TextFieldErrorMessage",
        ancestors: ["TextField"],
      },
    ],
    description:
      "Text-entry form field with label, single- or multiline input, description, and validation message.",
    guidance:
      "TextField owns value and validation state. Use either TextFieldInput or TextFieldTextArea, with optional label, description, and error message.",
    section: "Controls and forms",
    directoryOrder: 1,
  },
  example: `import { TextField, TextFieldLabel, TextFieldInput } from "karst/catalog";

export function TextFieldExample() {
  return (
    <TextField>
      <TextFieldLabel>Name</TextFieldLabel><TextFieldInput placeholder="Enter a name" />
    </TextField>
  );
}
`,
  probe: {
    text: "Name",
  },
});

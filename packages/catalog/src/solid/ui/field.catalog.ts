import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Field: {
      description: "Layout group for one form field.",
      guidance:
        '`data-invalid="true"` gives the text inputs, Select, Combobox, DatePicker, Checkbox, RadioGroup and Switch inside a destructive border; FieldError carries the message. Choose vertical, horizontal or responsive orientation.',
    },
    FieldLabel: {
      description: "Accessible label for a field control.",
      guidance: "Point for at the input id.",
    },
    FieldDescription: {
      description: "Supporting text for a field.",
      guidance: "Connect its id to the control aria-describedby.",
    },
    FieldError: {
      description: "Deduplicated field errors rendered as an alert.",
      guidance: "Pass errors with message properties or explicit children.",
    },
    FieldGroup: {
      description: "Container for related fields.",
      guidance: "Group Field and nested FieldSet components.",
    },
    FieldLegend: {
      description: "Legend for a field set.",
      guidance: "Use inside FieldSet; variant is legend or label.",
    },
    FieldSeparator: {
      description: "Separator with optional inline text.",
      guidance: "Place between field groups.",
    },
    FieldSet: {
      description: "Semantic grouping of related inputs.",
      guidance: "Compose FieldLegend and FieldGroup inside it.",
    },
    FieldContent: {
      description: "Text content beside a horizontal field control.",
      guidance: "Group label and description inside a Field.",
    },
    FieldTitle: {
      description: "Non-label field heading.",
      guidance: "Use when a native label would be inappropriate.",
    },
  },
  family: {
    id: "family/field",
    title: "Field",
    root: "FieldSet",
    members: [
      {
        exportName: "Field",
        ancestors: ["FieldGroup"],
      },
      {
        exportName: "FieldLabel",
        ancestors: ["Field"],
      },
      {
        exportName: "FieldDescription",
        ancestors: ["Field"],
      },
      {
        exportName: "FieldError",
        ancestors: ["Field"],
      },
      {
        exportName: "FieldGroup",
        ancestors: ["FieldSet"],
      },
      {
        exportName: "FieldLegend",
        ancestors: ["FieldSet"],
      },
      {
        exportName: "FieldSeparator",
        ancestors: ["FieldGroup"],
      },
      {
        exportName: "FieldSet",
      },
      {
        exportName: "FieldContent",
        ancestors: ["Field"],
      },
      {
        exportName: "FieldTitle",
        ancestors: ["Field"],
      },
    ],
    description: "Accessible field layouts, labels, descriptions and validation errors.",
    guidance:
      "Use FieldSet, FieldLegend and FieldGroup to compose fields. Formisch state lives in FormischField; Field owns layout.",
    section: "Controls and forms",
  },
  example:
    'import { FieldSet, FieldLegend, FieldGroup, Field, FieldLabel, FieldDescription } from "karst/catalog";\n\nexport function FieldExample() {\n  return <FieldSet><FieldLegend>Account</FieldLegend><FieldGroup><Field><FieldLabel for="field-example">Name</FieldLabel><input id="field-example" aria-describedby="field-help" /><FieldDescription id="field-help">Your full name</FieldDescription></Field></FieldGroup></FieldSet>;\n}\n',
  probe: {
    text: "Your full name",
  },
});

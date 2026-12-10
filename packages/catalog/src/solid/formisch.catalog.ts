import { catalogEntry } from "../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Form: {
      description: "Formisch form that validates before submitting schema output.",
      guidance:
        "Create the store with createForm and a Valibot object schema. Pass of and onSubmit, include a submit button and Cancel.",
    },
    FormischField: {
      description: "Reactive field store exposed through a render callback.",
      guidance:
        "Pass of and path, then render a pre-wired Form input with the callback field. Use Field for layout.",
    },
    FieldArray: {
      description: "Reactive array field for repeatable form inputs.",
      guidance: "Render array.items with For and use insert/remove to update the store.",
    },
  },
  family: {
    id: "family/formisch",
    title: "Formisch",
    root: "Form",
    members: [
      {
        exportName: "Form",
      },
      {
        exportName: "FormischField",
        ancestors: ["Form"],
      },
      {
        exportName: "FieldArray",
        ancestors: ["Form"],
      },
    ],
    description: "Schema-first forms with typed values, validation and field arrays.",
    guidance:
      "Use createForm with v.object and v.nonEmpty for required strings. Render each FormischField with a pre-wired input from family/form-inputs (FormTextField, FormTextArea, FormSelect and the other Form* inputs); a custom non-string control writes through typed field.onInput. Offer Cancel. Native or relaxed interpretation only.",
    section: "Controls and forms",
    directoryOrder: 0,
  },
  example:
    'import { Button, createForm, FieldGroup, Form, FormischField, FormTextArea, FormTextField, reset, v } from "karst/catalog";\n\nconst Schema = v.object({\n  name: v.pipe(v.string(), v.nonEmpty("Name is required")),\n  email: v.pipe(v.string(), v.nonEmpty("Email is required"), v.email("Enter a valid email")),\n  message: v.pipe(v.string(), v.nonEmpty("Message is required")),\n});\n\nexport function FormischExample() {\n  const form = createForm({ schema: Schema });\n  return <Form of={form} onSubmit={value => console.log(value)}>\n    <FieldGroup>\n      <FormischField of={form} path={["name"]}>{field => <FormTextField field={field} label="Name" autocomplete="name" />}</FormischField>\n      <FormischField of={form} path={["email"]}>{field => <FormTextField field={field} label="Email" type="email" autocomplete="email" />}</FormischField>\n      <FormischField of={form} path={["message"]}>{field => <FormTextArea field={field} label="Message" rows={5} />}</FormischField>\n    </FieldGroup>\n    <Button type="submit">Send</Button>\n    <Button type="button" variant="secondary" onClick={() => reset(form)}>Cancel</Button>\n  </Form>;\n}\n',
  probe: {
    text: "Message",
  },
});

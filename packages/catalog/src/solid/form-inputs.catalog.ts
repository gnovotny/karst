import { catalogEntry } from "../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    FormTextField: {
      section: "Controls and forms",
      description: "Formisch text input with label and validation feedback.",
      guidance:
        "Pass the live field store from FormischField; use type for email, password, tel or url.",
    },
    FormTextArea: {
      section: "Controls and forms",
      description: "Formisch multiline text input with validation feedback.",
      guidance: "Pass field, label and optional description, placeholder and rows.",
    },
    FormNumberField: {
      section: "Controls and forms",
      description: "Formisch number input that stores numbers rather than strings.",
      guidance:
        "Pass field and label; clearing the input stores undefined. min, max and step constrain the control.",
    },
    FormSelect: {
      section: "Controls and forms",
      description: "Formisch single selection with typed string options and validation feedback.",
      guidance:
        'Pass field, label and options as plain values with labels beside them, never {label, value} objects: options={["open", "paid"]} optionLabels={{ open: "Open", paid: "Paid" }}. Optional optionLabels maps values to display text; optional optionColors, [{ value, color }] with palette hues (blue, green, amber, purple, teal, orange, pink, red or gray), shows those options as colored Badges. Empty selection stores undefined; Formisch focus targets the hidden native select.',
    },
    FormCombobox: {
      section: "Controls and forms",
      description: "Formisch searchable single selection with typed string options.",
      guidance:
        "Pass field, label and options. Optional optionLabels and optionColors label and color options as in FormSelect. Typing searches; selecting an option sets the field value. Empty selection stores undefined.",
    },
    FormMultiCombobox: {
      section: "Controls and forms",
      description:
        "Formisch searchable multiple selection storing an array of typed string options, each pick a removable chip.",
      guidance:
        'Pass an array field, label and options; optional optionLabels and optionColors label and color options as in FormSelect, and a chip takes its option\'s hue. For more than 6 options; FormCheckboxGroup suits 6 or fewer. Picks store in the order of options, whatever order they were picked in; no pick stores [], so a required field is v.pipe(v.array(v.picklist([...]), "Pick one"), v.minLength(1, "Pick one")). A chip\'s x button or Backspace in the empty input removes a pick.',
    },
    FormCheckboxGroup: {
      section: "Controls and forms",
      description: "Formisch checkbox per option storing an array of typed string options.",
      guidance:
        "Pass an array field, label and options; optional optionLabels and optionColors label and color options as in FormSelect. For 6 options or fewer; past that use FormMultiCombobox. Picks store in the order of options; none checked stores []. The field's error shows once, under the boxes.",
    },
    FormCheckbox: {
      section: "Controls and forms",
      description: "Formisch checkbox storing a boolean with registered native focus.",
      guidance:
        "Pass a boolean field and label; the hidden native input carries Formisch lifecycle handlers.",
    },
    FormRadioGroup: {
      section: "Controls and forms",
      description: "Formisch radio group storing one typed string option.",
      guidance:
        "Pass field, label and options; optional optionLabels and optionColors label and color options as in FormSelect. Every native radio registers with Formisch; only the first receives autofocus.",
    },
    FormRating: {
      section: "Controls and forms",
      description: "Formisch star rating storing a number.",
      guidance:
        "Pass a number field, label and optional max (default 5) and allowHalf. Clicking a star stores its number; with allowHalf the left half of a star stores x.5, and arrow keys step by 0.5 instead of 1. No stars selected stores undefined. The first star is the registered focus target, since the radio-group root cannot take focus.",
    },
    FormSwitch: {
      section: "Controls and forms",
      description: "Formisch switch storing a boolean with registered native focus.",
      guidance:
        "Pass a boolean field and label. Values flow through field.onInput, never the native string event handler.",
    },
    FormSlider: {
      section: "Controls and forms",
      description: "Formisch single-thumb numeric slider with validation feedback.",
      guidance:
        "Pass a number field, label and optional min, max and step. Following R-KOBALTE, its aria-hidden input is not registered and submit-time error focus skips this field.",
    },
    FormDatePicker: {
      section: "Controls and forms",
      description: "Formisch date picker storing UTC midnight or a local day/time instant.",
      guidance:
        "Pass a Date field and label. The day is typed as month, day and year segments (en-US order, whatever the browser language) or picked from a popover calendar. Date-only selection stores midnight UTC of that day. withTime adds a native time input and stores a Date in the browser time zone only when both day and time are entered. A partly typed day, or under withTime a day or time alone, stores an invalid Date that fails v.date even in optional or nullable schemas. Empty selection stores undefined; clearing and reset follow the form store.",
    },
    FormOtpField: {
      section: "Controls and forms",
      description: "Formisch one-time-code input storing a string.",
      guidance:
        "Pass a string field, label and optional length and pattern. The real OTP input is registered for focus and validation.",
    },
  },
  family: {
    id: "family/form-inputs",
    title: "Text form input",
    root: "FormTextField",
    members: [{ exportName: "FormTextField" }],
    description:
      "Pre-wired Formisch controls composed with Field layout, labels, descriptions and validation errors.",
    guidance:
      "Create a Valibot schema with createForm, render Form, and pass each FormischField live store to one pre-wired input. Use required strings with v.nonEmpty. Supply page-unique id values when overriding generated ids. Form state is changed by imported functions, not methods on the form: createForm({schema, initialInput}), reset(form), setInput(form, {path, input}) and getInput(form), all in family/formisch.",
    section: "Controls and forms",
  },
  example:
    'import { createForm, Form, FormischField, FormTextField, FieldGroup, v } from "karst/catalog";\n\nexport function FormInputsExample() {\n  const form = createForm({ schema: v.object({ name: v.pipe(v.string(), v.nonEmpty("Enter your name")) }) });\n  return <Form of={form} onSubmit={(output) => console.log(output)}><FieldGroup><FormischField of={form} path={["name"]}>{(field) => <FormTextField field={field} label="Name" description="Your full name" />}</FormischField></FieldGroup><button type="submit">Save</button></Form>;\n}\n',
  probe: { text: "Your full name" },
});

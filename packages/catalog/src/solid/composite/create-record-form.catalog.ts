import { catalogEntry } from "../../solid-roster/catalog-entry";

const FIELDS_GUIDANCE =
  "Describe each field with its name, label, input kind and required flag; enum fields list options and may add colors as [{ value, color }] with palette hues, shown as colored Badges; an enum field with multiple: true (a multiple enum, holding several values) shows a checkbox per option, or past six options a searchable list of chips, and submits the picks as an array in options order (a stored value options no longer lists shows after them, kept until unpicked), none as null in an edit form and left out in a create form, required needing one pick or more; relationship fields load row options when the field mounts, with their own loadOptions or else the form's loadOptions called with the field's name (the select stays disabled and reads Loading... until they arrive), and fixed fields submit a literal without an input. A file field (input file) takes one file for a blob field: fileAccept gives its accept list by field name, and a file of another type, or over maxFileBytes when given, is refused in the input (left out, the host refuses an oversized file at upload, on the field); submitting calls grantUpload with the field's name, uploads the file, then calls run with { ref, name } as its value, and a refused upload shows on the field and calls no run. In an edit form a file field shows the stored file with Remove, which saves null. pickerField with picker renders that relationship field with the picker component, which receives label, required, value (the picked row id or undefined), onChange and loadOptions. multiline names text fields shown as a multi-line text area. Provide loadInitialValues for an edit form whose dialog loads the current record on each open; loading failures block saving. Provide steps, ordered { label, fields } groups that name each input field exactly once, to show one step at a time under a Steps header, in the order each step lists its fields: Next checks only that step's required fields, Back keeps entered values, and the last step submits every value; an invalid partition renders an alert instead of the form. Submitting calls run once with entered and fixed values, then onDone; while it runs the submit button is disabled, and a failure shows its message and keeps the entered values. Cancel makes no call.";

export default catalogEntry({
  facts: {
    CreateRecordForm: {
      description:
        "Create or edit form that renders one catalog input per field, validates required fields, and calls run with the submitted values.",
      guidance: `${FIELDS_GUIDANCE} With loadInitialValues it is an edit form: a small secondary button, label (default Edit), opens a dialog titled label whose submit reads Save. Otherwise dialog shows a create form behind a primary button with a plus icon, label (default New), in a dialog titled label (default New record) whose submit reads submitLabel (default Create), such as Book; without dialog the form is inline and label is its submit text (default Create). Inside an ActionMenu the button of an edit or dialog form is one of the menu's items; menuItem false keeps it a button there. unavailable disables the button of an edit or dialog form and shows its text in place of label, such as Full. confirmation titles a dialog, with a Done button, shown after each save. A failed run shows its message in a destructive Alert above the buttons and keeps the entered values; in a dialog the buttons are its footer, after a Cancel button. To restyle its buttons, or relabel Cancel or an edit form's Save, compose RecordForm and its parts instead.`,
      relatedExports: ["ConfirmedAction", "RecordForm"],
      section: "Controls and forms",
      directoryOrder: 16,
      directoryNote: "create or edit a record",
    },
    RecordForm: {
      description:
        "Create or edit form state whose parts render its form, buttons and dialog; the composable form of CreateRecordForm.",
      guidance: `${FIELDS_GUIDANCE} Children are the parts: RecordFormBody holding a RecordFormActions row of RecordFormBack and RecordFormSubmit, and, to show the form in a dialog (always for an edit form), RecordFormButton beside a RecordFormDialog that holds the RecordFormBody.`,
      relatedExports: ["CreateRecordForm"],
    },
    RecordFormBody: {
      description:
        "The form element of a RecordForm: Steps header and step heading, alerts and one input per shown field, then its children.",
      guidance:
        "Place inside RecordForm, inline or inside RecordFormDialog (always for an edit form); put the buttons in its children. Inside RecordFormDialog its children become the dialog's footer, after a Cancel button that closes it.",
    },
    RecordFormActions: {
      description: "The row that holds a RecordForm's buttons.",
      guidance:
        "Place inside RecordFormBody and put RecordFormBack and RecordFormSubmit in it. align sets where the buttons sit: start (the default), center or end; class adds classes after its own.",
    },
    RecordFormSubmit: {
      description:
        "The submit button of a RecordForm: its children on the last step, Next before it.",
      guidance:
        "Place inside RecordFormActions. Children are the button text; variant, size and class style it like Button. Disabled while the record loads; shows loading while a submit runs.",
    },
    RecordFormBack: {
      description:
        "Returns a stepped RecordForm to its previous step; shown only after the first step.",
      guidance:
        "Place inside RecordFormActions before RecordFormSubmit. Children default to Back; variant defaults to secondary.",
    },
    RecordFormButton: {
      description:
        "Opens a RecordForm's dialog: an edit form loads the current record on each open, a create form keeps its draft.",
      guidance:
        "Place inside a RecordForm, beside RecordFormDialog. Children are the button text; variant (default secondary), size (default sm) and class style it like Button. Inside an ActionMenu it is one of the menu's items instead of a button.",
    },
    RecordFormDialog: {
      description: "The dialog of a RecordForm, shown after RecordFormButton opens it.",
      guidance:
        "Place inside a RecordForm and put RecordFormBody in its children. title heads the dialog; an edit form whose loaded record carries its own title as _label (a read with labels: true) appends it, as in Edit Alex Rivera; description defaults to Change the fields and save. for an edit form and Fill in the fields. for a create form. Closing it stops a load; a running save keeps it open; a save closes it.",
    },
  },
  family: {
    id: "family/record-form",
    title: "Record Form",
    root: "RecordForm",
    members: [
      { exportName: "RecordForm" },
      { exportName: "RecordFormBody", ancestors: ["RecordForm"] },
      { exportName: "RecordFormActions", ancestors: ["RecordForm", "RecordFormBody"] },
      {
        exportName: "RecordFormSubmit",
        ancestors: ["RecordForm", "RecordFormBody", "RecordFormActions"],
      },
      {
        exportName: "RecordFormBack",
        ancestors: ["RecordForm", "RecordFormBody", "RecordFormActions"],
      },
      { exportName: "RecordFormButton", ancestors: ["RecordForm"] },
      { exportName: "RecordFormDialog", ancestors: ["RecordForm"] },
    ],
    description:
      "A create or edit form composed from parts, so its buttons and layout are authored at the use.",
    guidance:
      "RecordForm holds the fields, steps, loading and submit state. A create form is RecordFormBody with a RecordFormActions row of RecordFormBack and RecordFormSubmit; to show it in a dialog, or for an edit form, add RecordFormButton and put the body in RecordFormDialog. Parts outside RecordForm throw.",
    section: "Controls and forms",
    directoryOrder: 16,
  },
  example: `import {
  RecordForm,
  RecordFormActions,
  RecordFormBack,
  RecordFormBody,
  RecordFormSubmit,
} from "karst/catalog";

export function RecordFormExample() {
  return (
    <RecordForm
      fields={[{ name: "title", label: "Title", input: "text", required: true }]}
      run={async () => {}}
    >
      <RecordFormBody>
        <RecordFormActions align="end">
          <RecordFormBack />
          <RecordFormSubmit variant="secondary">Add note</RecordFormSubmit>
        </RecordFormActions>
      </RecordFormBody>
    </RecordForm>
  );
}
`,
  probe: { text: "Add note" },
});

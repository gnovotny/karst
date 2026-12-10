import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    InlineField: {
      description: "Edits one scalar field in place and saves it.",
      guidance:
        "Pass id, record and a scalar field descriptor with name, label, input and required; enum fields also provide options, and a multiple enum multiple: true, saved as an array of the picks or null for none. It shows as a bordered row with the label, the value and a pencil button that opens the field, Save and Cancel in the row. Save (or Enter) calls run once with the captured record id and the entered value; Escape and Cancel make no call. Refusals show their message in a destructive Alert and retain the draft; onDone refreshes the record after success. Changing id discards the draft.",
      relatedExports: ["CreateRecordForm", "DetailList"],
      section: "Controls and forms",
      directoryOrder: 17,
      directoryNote: "edit one field in place",
    },
  },
});

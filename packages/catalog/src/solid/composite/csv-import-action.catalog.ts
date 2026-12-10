import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    CsvImportAction: {
      description:
        "CSV file action that parses and converts rows in the browser, previews the first rows, and imports only after confirmation.",
      guidance:
        "Supply the collection name and its create-fields table (scalar or enum inputs and fixed values; no multiple enum). The button opens a dialog that takes one CSV file by click or drop and previews its first five rows in a table with the row count. CSV headers match field names or labels; dates use YYYY-MM-DD and booleans true/false. Files over 500 data rows refuse with KST_CSV_IMPORT_REFUSED in the dialog before invoking run, and Remove picks another file. Cancel makes no call; Confirm calls run once with all converted rows and calls onDone only after success.",
      relatedExports: ["ConfirmedAction", "CreateRecordForm", "Button"],
      section: "Controls and forms",
      directoryOrder: 3,
      directoryNote: "confirm up to 500 CSV rows",
    },
  },
});

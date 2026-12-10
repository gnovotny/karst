import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    CsvDownloadAction: {
      description:
        "CSV download of complete rows, at once or after a confirmation, with RFC 4180 quoting and spreadsheet formula neutralization.",
      guidance:
        "Supply rows as an async loader, columns as stored key/header pairs and filename including .csv. Without confirmation the button downloads at once, showing loading while the rows load and a refusal such as the KST_CSV_EXPORT_TOO_LARGE row cap inline under it. With confirmation the dialog precedes loading; cancel loads nothing, and a refusal keeps the dialog open. Nothing downloads on a refusal, and successful downloads revoke their object URL. The ExportCsvAction template downloads at once with a bounded complete loader and schema-validated columns.",
      relatedExports: ["ConfirmedAction", "CsvImportAction", "Button"],
      section: "Controls and forms",
      directoryOrder: 3,
      directoryNote: "CSV download",
    },
  },
});

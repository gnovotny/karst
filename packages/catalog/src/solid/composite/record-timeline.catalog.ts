import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    RecordTimeline: {
      description: "Rows as a dated vertical timeline under day headings, newest or oldest first.",
      guidance:
        "Pass data, getRowId, dateKey, titleKey, optional descriptionKey, order (newest, the default, or oldest) and emptyText. Rows sort by the date value, ties by id; rows without a date come last in both orders, under a No date heading. Consecutive rows of one day sit under a day heading: Today, Yesterday, or a short date (with the year when it is not this year). A value at exactly UTC midnight is that calendar day (how CreateRecordForm stores a picked day) and shows no time; any other date falls on the viewer's local day and shows its local time, with the full date as a tooltip. A non-Date value shows as plain text without a heading. Title and description show values as RecordCards does. Without rows it shows an EmptyState whose title is emptyText (default No entries.). Use Timeline for a fixed status stepper.",
      relatedExports: ["Timeline", "RecordCards"],
      section: "Data display",
    },
  },
});

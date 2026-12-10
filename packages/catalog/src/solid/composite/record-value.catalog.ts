import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    RecordValue: {
      description:
        "Displays one record field value the way DataTable and RecordCards display cells.",
      guidance:
        "Pass value, one field's value from a record. Null and undefined render nothing; dates render as short dates (Nov 16, 2026), with the local time unless the value is a date-only day; numbers group their digits from five up (12,000, but 2026); booleans render as Yes or No; blob values render through FileView; an array of text, such as a multiple enum's values or a json field's list, renders a Badge per item, wrapping, and an empty array renders nothing; with colors, [{ value, color }] entries such as a multiple enum's in declared order, each Badge takes its item's hue and the items that order, unlisted items last in their own order; other objects render as JSON; other values render as text. For a relationship value read with labels: true, take entry = row._labels.ownerId (absent for a null relationship or a row without labels) and pass label={entry?.label} to show the related record's title and href={entry && recordHref(entry.collection, { [entry.field ?? \"id\"]: entry.label, id: row.ownerId })} to link it by id or title; an undefined href renders plain text. Set color to a palette hue (blue, green, amber, purple, teal, orange, pink, red, gray), such as an enum value's color, to show a present value as a Badge in that hue.",
      relatedExports: ["DataTable", "RecordCards", "FileView"],
      section: "Data display",
    },
  },
});

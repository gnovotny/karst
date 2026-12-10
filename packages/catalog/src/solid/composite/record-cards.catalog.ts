import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    RecordCards: {
      description:
        "Record cards with a title, optional description and field lines, optional row content and an empty state.",
      guidance:
        "Pass data, getRowId and titleKey; set titleHref to a row function returning the title's link, such as (row) => recordHref(\"people\", row), or undefined for plain text; add descriptionKey for a description line, or omit it for none. Set fields to [{ key, header }] for a line per field under the description, its header then its value; a field the card already shows (titleKey, descriptionKey, a badge's field, a non-date groupBy key) or an empty value gets no line. Set badges to [{ field, label }] to show each label as a small Badge beside the title while the row's boolean field is true. Rows read with labels: true show a relationship title or description as the related record's title. A relationship description links to the related record's page; a relationship title links there only when titleHref is omitted, and with titleHref it is the row's link or, when titleHref returns undefined, plain text. Blob values in title and description render through FileView; other values render as text, null and undefined are empty, booleans read Yes or No, dates read as short dates (a date-only value as its day, other instants with the local time) and other objects use JSON, as in DataTable. Set content to a row render function for content at the card's top end, beside the title, such as an ActionMenu, initialSort to { key, descending? } for initial ordering, and emptyText to customize the empty state, or empty for an element shown instead, such as an EmptyState with a Clear filters Button. Set groupBy to { key, bucket?, order? } for counted sections; enum labels use order or alphabetical order, booleans true (headed Yes) then false (No), local date buckets ascend and null is last. Set tones to [{ key, value, tone }] to badge matching title or description text; booleans match true or false. Set colors to [{ key, value, color }] with a palette hue (blue, green, amber, purple, teal, orange, pink, red or gray), such as an enum's value colors, to show a matching title or description value as a Badge in its hue; a matching tone wins.",
      relatedExports: ["Card", "DataTable"],
      section: "Data display",
      directoryOrder: 2,
    },
  },
});

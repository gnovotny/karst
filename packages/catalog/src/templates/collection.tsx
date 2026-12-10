import { collection, type CollectionField, type CollectionName } from "karst/db";
import { hole } from "karst/templates";

/** Creates a new collection with the requested name and fields. */
export const Collection = collection(
  hole<string>("name", {
    doc: "The new collection's key: a camelCase identifier such as myNotes. Its page path is /my-notes.",
  }) as CollectionName,
  hole<Readonly<Record<string, CollectionField>>>("fields", {
    from: "collection-fields",
    doc: 'Fields as in collection(): { title: { type: "text", required: true }, ... }. Types as collection() takes them: text, number, boolean, date, json, blob, enum (with values), relationship and join (existing collection). decimals: a number\'s digits after the decimal point, 0 to 10; price with decimals: 2 shows 5.2 as 5.20. A date may add stampWhen, which writes set, so it takes no required or default and no form asks for it: createdAt: { type: "date", stampWhen: "create" } holds when the record was created, and no update changes it; resolvedAt: { type: "date", stampWhen: { status: "Resolved" } } names one enum, boolean or text field and a value: while status is Resolved it holds when status got there, else it is empty.',
  }),
  {
    title: hole<string>("title", {
      required: false,
      doc: "The field that titles each record, as collection()'s title option: a text, number, boolean, date or enum field of fields. Relationship labels and record list titles show it. Omit for no title.",
    }),
  },
);

import { collection, type CollectionName } from "karst/db";
import { hole, optionalMember } from "karst/templates";

/** Creates a note collection with fixed title and body fields, plus selected optional groups. */
export const Notes = collection(
  (hole<string>("name", {
    required: false,
    doc: "The collection's key: a camelCase identifier, default note. An existing collection of that name is reused when its fields fit.",
  }) ?? "note") as CollectionName,
  {
    title: { type: "text", required: true },
    body: { type: "text", required: true },
    pinned: optionalMember(
      hole<boolean>("pinned", { required: false, doc: "Include a pinned flag." }),
      { type: "boolean", default: false },
    ),
    createdAt: optionalMember(
      hole<boolean>("createdAt", { required: false, doc: "Include a creation date." }),
      { type: "date" },
    ),
    author: optionalMember(
      hole<boolean>("author", { required: false, doc: "Include an author relationship." }),
      {
        type: "relationship",
        collection: hole<CollectionName>("authorCollection", {
          doc: "The existing collection containing authors.",
        }),
      },
    ),
  },
  { title: "title" },
);

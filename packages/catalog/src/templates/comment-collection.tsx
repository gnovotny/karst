import { collection, type CollectionName } from "karst/db";
import { hole } from "karst/templates";

/**
 * Creates a comment collection linked to one parent collection: body, author, author name and
 * creation time. Anyone, signed out included, reads comments; a signed-in user adds one, stamped as
 * its author; only the author edits or removes it, and nobody changes its author name.
 */
export const CommentCollection = collection(
  (hole<string>("name", {
    required: false,
    doc: "The collection's key: a camelCase identifier, default comment. An existing collection of that name is reused when its fields fit, including its parent's target; it keeps its own access rule, or none.",
  }) ?? "comment") as CollectionName,
  {
    body: { type: "text", required: true },
    author: { type: "text" },
    authorName: { type: "text" },
    createdAt: { type: "date" },
    parent: {
      type: "relationship",
      required: true,
      collection: hole<CollectionName>("parentCollection", {
        doc: "The existing collection whose records get comments.",
      }),
    },
  },
  {
    access: {
      read: "public",
      create: "authenticated",
      write: "owner",
      ownerField: "author",
      fields: { authorName: { update: "none" } },
    },
  },
);

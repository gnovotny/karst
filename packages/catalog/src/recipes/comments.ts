import { append, instance, param, path, recipe, ref, scope, template } from "./define";

export default recipe({
  name: "Comments",
  description:
    "Comments on an existing collection's records: a comment collection in that collection's area, readable by anyone and added by signed-in users, and a comment thread with an add box on its record detail.",
  roles: ["collection"],
  params: {
    host: param.collection({
      fromArea: true,
      doc: "The existing collection whose records get comments.",
    }),
    hostDetail: param.instance({
      holds: "RecordDetail",
      of: "host",
      doc: "The instance showing the host's records; the comments are shown there.",
    }),
    collection: param.collection({
      default: "comment",
      doc: "The comment collection's key, a camelCase identifier. An existing collection of that name is reused when its fields fit, including its parent's target, and keeps its own access rule, or none; otherwise the expansion refuses naming the fields that differ.",
    }),
  },
  area: { of: "host" },
  entries: {
    comments: instance(
      "CommentCollection",
      { name: param("collection"), parentCollection: param("host") },
      {
        placement: { kind: "new-module", path: path("src/server/", param("host"), "-comments.ts") },
      },
    ),
    section: append(param("hostDetail"), { template: "RecordDetail", slot: "sections" }, [
      template("RecordComments", {
        id: scope("id"),
        relatedCollection: ref("comments"),
        parentField: "parentId",
        bodyField: "body",
        ownerField: "author",
        authorNameField: "authorName",
        createdAtField: "createdAt",
      }),
    ]),
  },
});

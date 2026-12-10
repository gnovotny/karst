import { blueprint, param, scope, template, when } from "./define";

export default blueprint({
  name: "MasterDetail",
  description:
    "A record list with create, open, edit and remove actions beside the selected record's detail.",
  params: {
    collection: param.collection({ doc: "The collection listed and shown." }),
    titleField: param.field({ of: "collection", doc: "The field shown as each record's title." }),
    detailField: param.field({ of: "collection", doc: "The field shown as each record's detail." }),
    presentation: param.enum({
      values: ["table", "cards"],
      default: "table",
      doc: "Show the records as a table or as cards.",
    }),
    withRemove: param.toggle({ default: true, doc: "Include the Remove row action." }),
  },
  parts: {
    main: template("Selection", {
      collection: param("collection"),
      list: template("RecordList", {
        titleField: param("titleField"),
        detailField: param("detailField"),
        sortDescending: false,
        titleLinks: false,
        newHint: true,
        presentation: param("presentation"),
        toolbarActions: [template("CreateRecordAction", {})],
        rowActions: [
          template("OpenRecordAction", { select: scope("select"), rowId: scope("rowId") }),
          template("EditRecordAction", { rowId: scope("rowId") }),
          when("withRemove", template("RemoveRecordAction", { rowId: scope("rowId") })),
        ],
      }),
      detail: template("RecordDetail", { id: scope("selectedId") }),
    }),
  },
});

import { blueprint, falseUnless, param, scope, template, when } from "./define";

export default blueprint({
  name: "RecordPages",
  description: "A list page for an existing collection and a page per record with an Edit action.",
  params: {
    collection: param.collection({ doc: "The existing collection the pages show." }),
    titleField: param.field({ of: "collection", doc: "The field shown as each record's title." }),
    detailField: param.field({ of: "collection", doc: "The field shown as each record's detail." }),
    presentation: param.enum({
      values: ["table", "cards"],
      default: "table",
      doc: "Show the records as a table or as cards.",
    }),
    withRecordPage: param.toggle({ default: true, doc: "Include the record page." }),
  },
  parts: {
    main: template("CollectionPage", {
      collection: param("collection"),
      list: template("RecordList", {
        pathname: scope("pathname"),
        titleField: param("titleField"),
        detailField: param("detailField"),
        // Without a record page the titles are plain text.
        titleLinks: falseUnless("withRecordPage"),
        sortDescending: false,
        presentation: param("presentation"),
      }),
    }),
    record: when(
      "withRecordPage",
      template("RecordPage", {
        collection: param("collection"),
        detail: template("RecordDetail", {
          id: scope("id"),
          listPath: scope("listPath"),
          actions: [template("EditRecordAction", { rowId: scope("rowId") })],
        }),
      }),
    ),
  },
});

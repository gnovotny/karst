import {
  append,
  assembly,
  columnsOf,
  param,
  present,
  recipe,
  scope,
  storedKey,
  template,
  when,
  withField,
} from "./define";

export default recipe({
  name: "LinkedRecords",
  description:
    "One-to-many: each record links to one record of another collection, such as a customer's orders. For many-to-many, such as recipes and ingredients, use ManyToMany. It creates a new area with the collection, its list and record pages, and the linked records listed on the other collection's record detail.",
  roles: ["collection", "create form", "edit form", "list", "record page"],
  params: {
    area: param.area({ doc: "The new area's slug, such as deals." }),
    collection: param.collection({
      doc: "The linked records' collection, such as orders. A new name creates it. An existing name reuses that collection unchanged: it must already have each of fields and the relation link to target, with the same types, or the write refuses KST_BLUEPRINT_COLLECTION_MISMATCH.",
    }),
    fields: param.fields({
      doc: "The collection's own fields in display order, without the link: [{ name, type, ... }], each with the members collection() takes for it.",
    }),
    titleField: param.field({
      of: "collection",
      kinds: ["text", "number", "date", "enum", "boolean"],
      doc: "The field shown as each record's title, in the first column.",
    }),
    target: param.collection({
      fromArea: true,
      doc: "The collection each record links to: an existing one, or one an earlier entry of the same application_write creates, by name or as {ref: n}.",
    }),
    relation: param.text({
      doc: "The link field's name, such as customer. It is stored under its stored key, such as customerId.",
    }),
    targetDetail: param.instance({
      holds: "RecordDetail",
      of: "target",
      optional: true,
      doc: "The record page that lists the linked records: the id (i:…) of an instance showing the target's records, or {ref: n} when entry n of the same application_write is a CRUD assembly.create of the target. Left out, it is the target's one record page, saved or created by an earlier entry of the write; with several, the write refuses and names them; with none, no page lists the records.",
    }),
    picker: param.component({
      optional: true,
      doc: "A component that picks a target record in the create and edit forms.",
    }),
    relationRequired: param.toggle({
      default: false,
      doc: "True makes the link required: every record links to a target record, and the create and edit forms require it.",
    }),
    relationUnique: param.toggle({
      default: false,
      doc: "True makes the link unique: each target record has at most one linked record, and a create or edit that links a second refuses, such as one loan per tool. Every kept record counts, a returned loan too: delete the loan when the tool comes back, or leave this off to keep a loan history.",
    }),
    relatedTitle: param.text({
      optional: true,
      doc: "The heading over the linked records on targetDetail's page. Defaults to the collection's plural label, such as Orders.",
    }),
    createLabel: param.text({
      optional: true,
      doc: "The create buttons' text and dialog title, on the list page and targetDetail's page, such as Add order. Defaults to New, its dialog to New record.",
    }),
  },
  area: { create: param("area") },
  entries: {
    crud: assembly(
      "CRUD",
      {
        collection: param("collection"),
        fields: withField("fields", {
          name: param("relation"),
          type: "relationship",
          collection: param("target"),
          required: when("relationRequired", true),
          unique: when("relationUnique", true),
        }),
        titleField: param("titleField"),
        createLabel: param("createLabel"),
        picker: param("picker"),
        pickerField: when(present("picker"), storedKey("relation")),
      },
      // The link to target is listed below; another relationship in fields is listed on its target's page.
      { relatedLists: { except: "relation" } },
    ),
    listed: when(
      present("targetDetail"),
      append(param("targetDetail"), { template: "RecordDetail", slot: "sections" }, [
        template("RelatedRecordList", {
          id: scope("id"),
          relatedCollection: param("collection"),
          parentField: storedKey("relation"),
          columns: columnsOf("fields", "titleField"),
          title: param("relatedTitle"),
          withCreate: true,
          createLabel: param("createLabel"),
        }),
      ]),
    ),
  },
});

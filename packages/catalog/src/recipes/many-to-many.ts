import { assembly, param, recipe, withField } from "./define";

export default recipe({
  name: "ManyToMany",
  description:
    'Many-to-many between two collections through a link collection, one record per pair with its own fields, such as recipes and ingredients with a quantity. Create both sides first, earlier in the same application_write or before it. Each side\'s record page lists its links, with New. Check: the entry\'s expanded.crud.related has an instance for both sides. To count links on one side\'s page, such as "Recipe count" on each ingredient\'s, send in a later application_write, with id that side\'s instance from expanded.crud.related: {"kind":"instance.update","id":"<instance>","changes":{"append":{"template":{"library":"RecordDetail"},"slot":"aggregateFields","items":[{"key":"recipeCount","header":"Recipe count","relatedCollection":"recipeIngredients","parentField":"ingredientId","aggregate":"count"}]}}}.',
  roles: ["collection", "create form", "edit form", "list", "record page"],
  params: {
    collection: param.collection({
      doc: "The link collection's new name, such as recipeIngredients.",
    }),
    left: param.collection({
      fromArea: true,
      doc: "One side, such as recipes: an existing collection, or one an earlier entry of the same application_write creates, by name or as {ref: n}.",
    }),
    right: param.collection({
      fromArea: true,
      doc: "The other side, such as ingredients, given as left is.",
    }),
    fields: param.fields({
      doc: 'The link\'s own fields in display order, without the two relationships: [{ name, type, ... }], such as [{ name: "quantity", type: "text", required: true }]. With none of its own, give [{ name: "note", type: "text" }].',
    }),
    titleField: param.field({
      of: "collection",
      kinds: ["text", "number", "date", "enum", "boolean"],
      doc: "The own field shown as each link's title, such as quantity.",
    }),
    leftField: param.text({
      singularOf: "left",
      doc: "Left out: the singular of left, such as recipe for recipes (stored as recipeId).",
    }),
    rightField: param.text({
      singularOf: "right",
      doc: "As leftField, for right. For a link of a collection to itself, give the second side's role, such as friend.",
    }),
  },
  area: { of: "left", optional: true },
  entries: {
    crud: assembly(
      "CRUD",
      {
        collection: param("collection"),
        fields: withField(
          "fields",
          {
            name: param("leftField"),
            type: "relationship",
            collection: param("left"),
            required: true,
          },
          {
            name: param("rightField"),
            type: "relationship",
            collection: param("right"),
            required: true,
          },
        ),
        titleField: param("titleField"),
      },
      { relatedLists: { headings: "other" } },
    ),
  },
});

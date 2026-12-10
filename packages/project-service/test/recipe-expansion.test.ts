/**
 * Recipe expansion: parameter values checked against projection
 * facts (KST_RECIPE_PARAM_INVALID), `$recipe` holes filled, the area written or joined, and references to recipe
 * keys turned into indexes of the expanded entries. Fixture records shaped like the first recipes
 * pin each hole; the library's own records expand too. `recipeFactsV1` reads a real projection.
 */
import { describe, expect, test } from "vitest";
import { authoredSiteRoster } from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  deriveAuthenticatedAuthoredSiteRows,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { createSourceFactsV1 } from "@karst/authoring-surface/source-facts";
import { declarationLocalNames, moduleStatements, type DeclNode } from "@karst/nf-core";
import { FIXTURE_CATALOG_RECORDS, instanceMarker } from "./catalog-record-fixture.js";
import { fileRoutePagesOf } from "./file-route-project-fixture.js";
import { deriveApplicationProjectionV1 } from "../src/application-projection.js";
import {
  applicationProjectionCollectionsV1,
  type ApplicationProjectionCatalogV1,
} from "../src/application-projection-inputs.js";
import {
  expandApplicationRecipesV1,
  expandRecipeV1,
  hasComponentParamCandidateV1,
  libraryRecipeV1,
  libraryTemplateTableV1,
  readRecipeV1,
  crudDraftRelatedListsV1,
  recipeFactsV1,
  recipeInstanceFactsV1,
  recipeParamDiagnosticV1,
  recipeSummaryV1,
  type RecipeFactsV1,
} from "../src/recipe-expansion.js";
import {
  LIBRARY_RECIPE_RECORDS,
  type LibraryRecipeRecordV1,
  type LibraryRecipeValueV1,
} from "@karst/authoring-surface/recipes";
import type { ApplicationOperationV1 } from "@karst/authoring-surface/application-projection-contract";

const P = (
  param: string,
  fill?: "literal" | "field-path" | "external-reference",
): LibraryRecipeValueV1 => ({ $recipe: "param", param, ...(fill === undefined ? {} : { fill }) });
const id = { kind: "scope-binding", name: "id" } as const;

/** Linked records: a created area, a CRUD assembly with the link field and the picker pair, and while targetDetail is present an append. */
const LINKED: LibraryRecipeRecordV1 = {
  name: "Linked",
  description: "A fixture.",
  roles: ["list"],
  params: {
    area: { kind: "area" },
    collection: { kind: "collection" },
    fields: { kind: "fields" },
    titleField: { kind: "field", of: "collection", kinds: ["text"] },
    target: { kind: "collection", fromArea: true },
    relation: { kind: "text" },
    targetDetail: { kind: "instance", holds: "RecordDetail", of: "target", optional: true },
    picker: { kind: "component", optional: true },
  },
  area: { create: "area" },
  entries: [
    {
      key: "crud",
      entry: {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: P("collection"),
          fields: {
            $recipe: "with-field",
            fields: "fields",
            added: [{ name: P("relation"), type: "relationship", collection: P("target") }],
          },
          titleField: P("titleField"),
          picker: P("picker"),
          pickerField: {
            $recipe: "when",
            condition: { present: "picker" },
            value: { $recipe: "stored-key", param: "relation", type: "relationship" },
          },
        },
      },
    },
    {
      key: "listed",
      condition: { present: "targetDetail" },
      entry: {
        kind: "instance.update",
        id: P("targetDetail"),
        changes: {
          append: {
            template: { library: "RecordDetail" },
            slot: "sections",
            children: [
              {
                template: { library: "RelatedRecordList" },
                fills: {
                  id,
                  relatedCollection: P("collection", "literal"),
                  parentField: {
                    $recipe: "stored-key",
                    param: "relation",
                    type: "relationship",
                    fill: "field-path",
                  },
                  columns: {
                    $recipe: "columns-of",
                    fields: "fields",
                    title: "titleField",
                    fill: "literal",
                  },
                },
              },
            ],
          },
        },
      },
    },
  ],
};

/** Comments: the area of an existing collection, and an append whose child reads the earlier create's collection by reference. */
const COMMENTS: LibraryRecipeRecordV1 = {
  name: "Notes",
  description: "A fixture.",
  roles: ["list"],
  params: {
    host: { kind: "collection", fromArea: true },
    hostDetail: { kind: "instance", holds: "RecordDetail", of: "host" },
  },
  area: { of: "host" },
  entries: [
    {
      key: "comments",
      entry: {
        kind: "instance.create",
        template: { library: "CommentCollection" },
        fills: { parentCollection: P("host", "literal") },
        placement: {
          kind: "new-module",
          path: { $recipe: "path", parts: ["src/", P("host"), "-comments.ts"] },
        },
      },
    },
    {
      key: "section",
      entry: {
        kind: "instance.update",
        id: P("hostDetail"),
        changes: {
          append: {
            template: { library: "RecordDetail" },
            slot: "sections",
            children: [
              {
                template: { library: "RecordComments" },
                fills: { id, relatedCollection: { $recipe: "ref", key: "comments" } },
              },
            ],
          },
        },
      },
    },
  ],
};

/** Tasks: a defaulted area, a toggle and an optional collection in fills, paths in placements, and references to the collection create. */
const TASKS: LibraryRecipeRecordV1 = {
  name: "Chores",
  description: "A fixture.",
  roles: ["list"],
  params: {
    area: { kind: "area", default: "tasks" },
    assignees: { kind: "collection", fromArea: true, optional: true },
    withDueDate: { kind: "toggle", default: false },
  },
  area: { create: "area" },
  entries: [
    {
      key: "tasks",
      entry: {
        kind: "instance.create",
        template: { library: "Tasks" },
        fills: {
          priority: { kind: "literal", value: true },
          dueDate: {
            $recipe: "when",
            condition: { toggle: "withDueDate" },
            value: { kind: "literal", value: true },
          },
          assignee: { $recipe: "present", param: "assignees", fill: "literal" },
          assigneeCollection: {
            $recipe: "when",
            condition: { present: "assignees" },
            value: P("assignees", "literal"),
          },
        },
        placement: {
          kind: "new-module",
          path: { $recipe: "path", parts: ["src/", P("area"), "/tasks.ts"] },
        },
      },
    },
    {
      key: "record",
      entry: {
        kind: "instance.create",
        template: { library: "RecordPage" },
        fills: {
          collection: { $recipe: "ref", key: "tasks" },
          detail: { kind: "child-template", template: { library: "RecordDetail" }, fills: { id } },
        },
        placement: {
          kind: "route",
          path: { $recipe: "path", parts: ["src/", P("area"), "/record.tsx"] },
          routePath: { $recipe: "path", parts: ["/", P("area"), "/:id"] },
        },
      },
    },
  ],
};

/** An area parameter the recipe does not create names an existing area. */
const SECTION: LibraryRecipeRecordV1 = {
  name: "Section",
  description: "A fixture.",
  roles: ["list"],
  params: { host: { kind: "collection", fromArea: true }, shelf: { kind: "area" } },
  area: { of: "host" },
  entries: [
    {
      key: "page",
      entry: {
        kind: "instance.create",
        template: { library: "CollectionPage" },
        fills: { collection: P("host", "literal") },
        placement: {
          kind: "new-module",
          path: { $recipe: "path", parts: ["src/", P("shelf"), "/page.tsx"] },
        },
      },
    },
  ],
};

const PICKER = "decl:customers/picker#CustomerPicker";
const FACTS: RecipeFactsV1 = {
  collections: {
    customers: {
      area: "crm",
      fields: [
        { key: "name", kind: "text" },
        { key: "ownerId", kind: "relationship" },
      ],
    },
    people: { area: "crm", fields: [{ key: "name", kind: "text" }] },
    notes: { fields: [{ key: "text", kind: "text" }] },
  },
  areas: ["billing", "crm"],
  instances: {
    "i:custpage": [
      { template: "library:RecordPage", collection: "customers" },
      { template: "library:RecordDetail", collection: "customers" },
    ],
    "i:twodetails": [
      { template: "library:RecordDetail", collection: "customers" },
      { template: "library:RecordDetail", collection: "customers" },
    ],
    "i:notesdetail": [{ template: "library:RecordDetail", collection: "notes" }],
  },
  components: {
    [PICKER]: { module: "src/customers/picker.tsx", export: "CustomerPicker" },
    "decl:customers/picker#Inner": { module: "src/customers/picker.tsx" },
  },
};
/** FACTS without the customers record page, so a left-out targetDetail stays absent. */
const UNPAGED: RecipeFactsV1 = {
  ...FACTS,
  instances: { "i:notesdetail": FACTS.instances["i:notesdetail"]! },
};
const FIELDS = [
  { name: "title", type: "text", required: true },
  { name: "value", type: "number" },
];
const LINKED_PARAMS = {
  area: "deals",
  collection: "deals",
  fields: FIELDS,
  titleField: "title",
  target: "customers",
  relation: "customer",
};

const expanded = (record: LibraryRecipeRecordV1, params: object, facts = FACTS) => {
  const result = expandRecipeV1(record, params as never, facts);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostic));
  return result;
};
const problems = (record: LibraryRecipeRecordV1, params: object, facts = FACTS) => {
  const result = expandRecipeV1(record, params as never, facts);
  if (result.ok) throw new Error("expanded");
  expect(result.diagnostic).toMatchObject({
    code: "KST_RECIPE_PARAM_INVALID",
    fault: "user",
    repair: { id: "fix-recipe-params", params: { recipe: record.name } },
  });
  return (result.diagnostic.repair!.params as { problems: unknown[] }).problems;
};

describe("expandRecipeV1", () => {
  test("linked records: the area first, the assembly with the link field and picker pair in it, the append with stored keys and columns", () => {
    const { entries, keys } = expanded(LINKED, {
      ...LINKED_PARAMS,
      targetDetail: "i:custpage",
      picker: PICKER,
    });
    expect(entries).toEqual([
      { kind: "area.create", slug: "deals" },
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        area: { ref: 0 },
        params: {
          collection: "deals",
          fields: [...FIELDS, { name: "customer", type: "relationship", collection: "customers" }],
          titleField: "title",
          picker: { module: "src/customers/picker.tsx", export: "CustomerPicker" },
          pickerField: "customerId",
        },
      },
      {
        kind: "instance.update",
        id: "i:custpage",
        changes: {
          append: {
            template: { library: "RecordDetail" },
            slot: "sections",
            children: [
              {
                template: { library: "RelatedRecordList" },
                fills: {
                  id,
                  relatedCollection: { kind: "literal", value: "deals" },
                  parentField: { kind: "field-path", path: ["customerId"] },
                  columns: {
                    kind: "literal",
                    value: [
                      { key: "title", header: "Title" },
                      { key: "value", header: "Value" },
                    ],
                  },
                },
              },
            ],
          },
        },
      },
    ]);
    expect(keys).toEqual({ 0: "area", 1: "crud", 2: "listed" });
    expect(Object.isFrozen(entries)).toBe(true);
  });

  test("a recipe holding a detach or a repair refuses KST_SOURCE_REQUEST_INVALID at expansion, so no planner meets it", () => {
    for (const entry of [
      { kind: "instance.detach", id: "i:k1" },
      { kind: "assembly.detach", id: "a:k1" },
      {
        kind: "instance.update",
        id: "i:k1",
        changes: { repair: { kind: "rebind", item: "project:src/A.tsx#A" } },
      },
    ]) {
      const result = expandRecipeV1(
        { ...SECTION, entries: [{ key: "page", entry: entry as never }] },
        { host: "customers", shelf: "billing" } as never,
        FACTS,
      );
      expect(result, entry.kind).toMatchObject({
        ok: false,
        diagnostic: {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { component: "application_write" } },
        },
      });
    }
  });

  test("absent optional parameters drop their when(present) entry and their when values", () => {
    const { entries, keys } = expanded(LINKED, LINKED_PARAMS, UNPAGED);
    expect(entries).toHaveLength(2);
    expect((entries[1] as { params: object }).params).toEqual({
      collection: "deals",
      fields: [...FIELDS, { name: "customer", type: "relationship", collection: "customers" }],
      titleField: "title",
    });
    expect(keys).toEqual({ 0: "area", 1: "crud" });
  });

  test("null or an empty string for a parameter that is optional or has a default is not given; a required one still refuses", () => {
    for (const blank of [null, ""]) {
      expect(expanded(LINKED, { ...LINKED_PARAMS, targetDetail: blank, picker: blank })).toEqual(
        expanded(LINKED, LINKED_PARAMS),
      );
      expect(expanded(TASKS, { area: blank, assignees: blank, withDueDate: blank })).toEqual(
        expanded(TASKS, {}),
      );
      expect(problems(LINKED, { ...LINKED_PARAMS, target: blank })).toEqual([
        { param: "target", reason: "kind" },
      ]);
    }
  });

  test("comments: every create joins the host collection's area, and a reference to a key is that entry's index", () => {
    const { entries, keys } = expanded(COMMENTS, { host: "customers", hostDetail: "i:custpage" });
    expect(entries).toEqual([
      {
        kind: "instance.create",
        template: { library: "CommentCollection" },
        fills: { parentCollection: { kind: "literal", value: "customers" } },
        placement: { kind: "new-module", path: "src/customers-comments.ts" },
        area: "crm",
      },
      {
        kind: "instance.update",
        id: "i:custpage",
        changes: {
          append: {
            template: { library: "RecordDetail" },
            slot: "sections",
            children: [
              {
                template: { library: "RecordComments" },
                fills: { id, relatedCollection: { ref: 0 } },
              },
            ],
          },
        },
      },
    ]);
    expect(keys).toEqual({ 0: "comments", 1: "section" });
  });

  test("tasks: defaults, toggles and presence fill or leave slots; paths join; refs count the leading area.create", () => {
    const plain = expanded(TASKS, {});
    expect(plain.entries[0]).toEqual({ kind: "area.create", slug: "tasks" });
    expect(plain.entries[1]).toEqual({
      kind: "instance.create",
      template: { library: "Tasks" },
      area: { ref: 0 },
      fills: {
        priority: { kind: "literal", value: true },
        assignee: { kind: "literal", value: false },
      },
      placement: { kind: "new-module", path: "src/tasks/tasks.ts" },
    });
    expect(plain.entries[2]).toMatchObject({
      fills: { collection: { ref: 1 } },
      placement: { kind: "route", path: "src/tasks/record.tsx", routePath: "/tasks/:id" },
      area: { ref: 0 },
    });
    expect(plain.keys).toEqual({ 0: "area", 1: "tasks", 2: "record" });
    const full = expanded(TASKS, { area: "chores", assignees: "people", withDueDate: true });
    expect((full.entries[1] as { fills: object }).fills).toEqual({
      priority: { kind: "literal", value: true },
      dueDate: { kind: "literal", value: true },
      assignee: { kind: "literal", value: true },
      assigneeCollection: { kind: "literal", value: "people" },
    });
    expect(full.entries[2]).toMatchObject({ placement: { routePath: "/chores/:id" } });
  });
});

describe("KST_RECIPE_PARAM_INVALID recipe-param", () => {
  test("each reason, with the candidates the facts offer", () => {
    expect(problems(LINKED, { ...LINKED_PARAMS, bogus: 1 })).toEqual([
      { param: "bogus", reason: "unknown" },
    ]);
    const { collection: _collection, ...missing } = LINKED_PARAMS;
    expect(problems(LINKED, missing)).toEqual([{ param: "collection", reason: "missing" }]);
    expect(problems(LINKED, { ...LINKED_PARAMS, area: "Deals" })).toEqual([
      { param: "area", reason: "kind" },
    ]);
    expect(problems(LINKED, { ...LINKED_PARAMS, fields: { title: { type: "text" } } })).toEqual([
      { param: "fields", reason: "kind" },
    ]);
    // The link in fields, under relation's name and to target, is the link's own spec: the recipe
    // expands as without it (the customers-orders remeasure, 2026-11-26).
    const linkInFields = {
      ...LINKED_PARAMS,
      fields: [...FIELDS, { name: "customer", type: "relationship", collection: "customers" }],
    };
    expect(expanded(LINKED, linkInFields).entries).toEqual(expanded(LINKED, LINKED_PARAMS).entries);
    // One carrying a member the recipe's link does not take, or of another type, is refused, naming both.
    for (const field of [
      { name: "customer", type: "relationship", collection: "customers", label: "Buyer" },
      { name: "customer", type: "text" },
    ]) {
      const listed = { ...LINKED_PARAMS, fields: [...FIELDS, field] };
      expect(problems(LINKED, listed)).toEqual([{ param: "fields", reason: "kind" }]);
      expect(
        (expandRecipeV1(LINKED, listed as never, FACTS) as { diagnostic: { message: string } })
          .diagnostic.message,
      ).toBe(
        "Recipe Linked cannot expand with these parameters: fields: lists customer, the field the recipe adds from relation; leave customer out of fields",
      );
    }
    // relation naming the new collection or its area, beside one link to the target in fields, reads
    // relation as the reverse side's name: the field is the link, and the expansion says so
    // (KST_RECIPE_LINK_FROM_FIELDS, the customers-orders trials, 2026-11-26).
    const message = (params: object) =>
      (expandRecipeV1(LINKED, params as never, FACTS) as { diagnostic: { message: string } })
        .diagnostic.message;
    for (const [relation, area] of [
      ["deals", "deals"],
      ["Deals", "deals"],
      ["Sales", "sales"],
    ] as const) {
      const reversed = expandRecipeV1(LINKED, { ...linkInFields, area, relation } as never, FACTS);
      const plain = expandRecipeV1(LINKED, { ...LINKED_PARAMS, area } as never, FACTS);
      if (!reversed.ok || !plain.ok) throw new Error(JSON.stringify([reversed, plain]));
      expect(reversed.entries).toEqual(plain.entries);
      expect(reversed.link).toEqual({
        key: "crud",
        fields: "fields",
        field: "customer",
        param: "relation",
        value: relation,
      });
      expect(plain.link).toBeUndefined();
    }
    // Under the reverse side's name, a link with a member the recipe's link does not take refuses.
    expect(
      problems(LINKED, {
        ...LINKED_PARAMS,
        fields: [
          ...FIELDS,
          { name: "customer", type: "relationship", collection: "customers", label: "Buyer" },
        ],
        relation: "deals",
      }),
    ).toEqual([{ param: "fields", reason: "kind" }]);
    // A link named like its stored key is no link name: the refusal suggests one.
    const keyed = {
      ...LINKED_PARAMS,
      fields: [...FIELDS, { name: "customerId", type: "relationship", collection: "customers" }],
      relation: "deals",
    };
    expect(message(keyed)).toBe(
      'Recipe Linked cannot expand with these parameters: fields: customerId is a relationship to customers, and relation "deals" would add a second one. ' +
        'The recipe adds the link itself, under the name relation gives: resend with customerId left out of fields and relation "customer" (stored as customerId).',
    );
    // Several links to the target: none is named.
    const several = {
      ...linkInFields,
      fields: [
        ...linkInFields.fields,
        { name: "buyer", type: "relationship", collection: "customers" },
      ],
      relation: "deals",
    };
    expect(problems(LINKED, several)).toEqual([{ param: "fields", reason: "kind" }]);
    expect(message(several)).toBe(
      'Recipe Linked cannot expand with these parameters: fields: holds 2 relationships to customers, and relation "deals" would add another one. ' +
        "The recipe adds the link itself, under the name relation gives: resend with those fields left out of fields and relation set to the link's name.",
    );
    // Any other relation is a link of its own beside the field: two links, as given.
    const reviewer = { name: "reviewer", type: "relationship", collection: "customers" };
    expect(
      expanded(LINKED, { ...LINKED_PARAMS, fields: [...FIELDS, reviewer], relation: "customer" })
        .entries[1],
    ).toMatchObject({
      params: {
        fields: [
          ...FIELDS,
          reviewer,
          { name: "customer", type: "relationship", collection: "customers" },
        ],
      },
    });
    // relation naming the collection, with no link to the target in fields, is the link's name.
    expect(expanded(LINKED, { ...LINKED_PARAMS, relation: "deals" }, UNPAGED).entries).toHaveLength(
      2,
    );
    // A relationship to another collection is the record's own field.
    expect(
      expanded(
        LINKED,
        {
          ...LINKED_PARAMS,
          relation: "deals",
          fields: [...FIELDS, { name: "owner", type: "relationship", collection: "people" }],
        },
        UNPAGED,
      ).entries,
    ).toHaveLength(2);
    expect(problems(LINKED, { ...LINKED_PARAMS, target: "nope" })).toEqual([
      {
        param: "target",
        reason: "unknown-collection",
        candidates: ["customers", "notes", "people"],
      },
    ]);
    expect(problems(LINKED, { ...LINKED_PARAMS, targetDetail: "i:none" })).toEqual([
      { param: "targetDetail", reason: "unknown-instance", candidates: ["i:custpage"] },
    ]);
    expect(problems(LINKED, { ...LINKED_PARAMS, targetDetail: "i:notesdetail" })).toEqual([
      { param: "targetDetail", reason: "holds", candidates: ["i:custpage"] },
    ]);
    expect(problems(LINKED, { ...LINKED_PARAMS, targetDetail: "i:twodetails" })).toEqual([
      { param: "targetDetail", reason: "holds", candidates: ["i:custpage"] },
    ]);
    expect(problems(LINKED, { ...LINKED_PARAMS, picker: "decl:x#Y" })).toEqual([
      { param: "picker", reason: "unknown-component", candidates: [PICKER] },
    ]);
    expect(problems(LINKED, { ...LINKED_PARAMS, picker: "decl:customers/picker#Inner" })).toEqual([
      { param: "picker", reason: "not-exported", candidates: [PICKER] },
    ]);
    expect(problems(LINKED, { ...LINKED_PARAMS, area: "crm" })).toEqual([
      { param: "area", reason: "area-exists" },
    ]);
    expect(problems(SECTION, { host: "customers", shelf: "attic" })).toEqual([
      { param: "shelf", reason: "unknown-area", candidates: ["billing", "crm"] },
    ]);
    expect(problems(COMMENTS, { host: "notes", hostDetail: "i:notesdetail" })).toEqual([
      { param: "host", reason: "no-area", candidates: ["customers", "people"] },
    ]);
    expect(expanded(SECTION, { host: "customers", shelf: "billing" }).entries[0]).toMatchObject({
      placement: { path: "src/billing/page.tsx" },
      area: "crm",
    });
  });

  test("LinkedRecords with relation the collection's name and the link in fields: the trial's call expands over that link, required as it says, and reports it (the customers-orders trials, 2026-11-26)", () => {
    const linked = libraryRecipeV1("LinkedRecords")!;
    const params = {
      area: "orders",
      collection: "orders",
      fields: [{ name: "total", type: "number", required: true }],
      titleField: "total",
      target: "customers",
    };
    const result = expandRecipeV1(
      linked,
      {
        ...params,
        fields: [
          ...params.fields,
          { name: "customer", type: "relationship", collection: "customers", required: true },
        ],
        relation: "orders",
      } as never,
      FACTS,
    );
    const intended = expandRecipeV1(
      linked,
      { ...params, relation: "customer", relationRequired: true } as never,
      FACTS,
    );
    if (!result.ok || !intended.ok) throw new Error(JSON.stringify([result, intended]));
    expect(result.entries).toEqual(intended.entries);
    expect(result.link).toEqual({
      key: "crud",
      fields: "fields",
      field: "customer",
      param: "relation",
      value: "orders",
    });
  });

  test("LinkedRecords with the link named like its stored key suggests the name without Id, as the Id refusal does (run 20261125T210454397Z-298358)", () => {
    const linked = libraryRecipeV1("LinkedRecords")!;
    const message = (link: string, others: readonly object[] = []) => {
      const result = expandRecipeV1(
        linked,
        {
          area: "orders",
          collection: "orders",
          fields: [
            { name: "total", type: "number", required: true },
            ...others,
            { name: link, type: "relationship", collection: "customers", required: true },
          ],
          titleField: "total",
          target: "customers",
          relation: "orders",
        } as never,
        FACTS,
      );
      if (result.ok) throw new Error("expanded");
      return result.diagnostic.message;
    };
    const head = (link: string) =>
      `Recipe LinkedRecords cannot expand with these parameters: fields: ${link} is a relationship to customers, and relation "orders" would add a second one. ` +
      `The recipe adds the link itself, under the name relation gives: resend with ${link} left out of fields and relation `;
    // The run's call: relation "customerId" would be refused as ending in Id.
    expect(message("customerId")).toBe(`${head("customerId")}"customer" (stored as customerId).`);
    // No name without Id fits: empty, ending in Id again, or another field's.
    const none = "set to a name for the link that does not end in Id and no other field has.";
    expect(message("Id")).toBe(`${head("Id")}${none}`);
    expect(message("buyerIdId")).toBe(`${head("buyerIdId")}${none}`);
    expect(message("customerId", [{ name: "customer", type: "text" }])).toBe(
      `${head("customerId")}${none}`,
    );
  });

  test("every bad parameter is listed at once, undeclared names first, then in declaration order", () => {
    const listed = problems(LINKED, {
      area: "crm",
      fields: FIELDS,
      titleField: "title",
      target: "nope",
      relation: 3,
      targetDetail: "i:custpage",
      extra: true,
    });
    expect(
      listed.map((row) => [(row as { param: string }).param, (row as { reason: string }).reason]),
    ).toEqual([
      ["extra", "unknown"],
      ["area", "area-exists"],
      ["collection", "missing"],
      ["target", "unknown-collection"],
      ["relation", "kind"],
    ]);
    // An instance whose collection parameter is bad is not checked against it.
    expect(listed).toHaveLength(5);
  });
});

describe("KST_RECIPE_PARAM_INVALID: a target no record page shows yet", () => {
  const linked = libraryRecipeV1("LinkedRecords")!;
  const message = (params: object, facts = FACTS) => {
    const result = expandRecipeV1(linked, params as never, facts);
    if (result.ok) throw new Error("expanded");
    expect(result.diagnostic.message).not.toMatch(/\.\.|\.;/u);
    return result.diagnostic.message;
  };
  /** No component a picker parameter could name. */
  const NO_COMPONENTS = { ...FACTS, components: {} };
  const order = (collection: string, { creates = false, picker = false } = {}) =>
    `No record page shows ${collection} yet. Put an assembly.create with blueprint CRUD and params.collection ${collection} ` +
    `before this entry in the same application_write${creates ? `; it also creates ${collection}` : ""}. ` +
    `Then set targetDetail to {ref: <that entry's index>}${picker ? ", leave picker out" : ""}, and send the write again.`;
  const head = "Recipe LinkedRecords cannot expand with these parameters: ";

  test("a missing target, or one no instance shows, names the CRUD to put before the recipe in the same write", () => {
    // The trial's call: an unknown target, a made-up picker no component could be, and the target's name as targetDetail.
    expect(
      message(
        { ...LINKED_PARAMS, target: "clients", targetDetail: "clients", picker: "ClientPicker" },
        NO_COMPONENTS,
      ),
    ).toBe(
      `${head}target: no collection clients; picker: ClientPicker is no component node; targetDetail: no template instance clients. ${order("clients", { creates: true, picker: true })}`,
    );
    expect(message({ ...LINKED_PARAMS, target: "clients" })).toBe(
      `${head}target: no collection clients. ${order("clients", { creates: true })}`,
    );
    // people exists, and no instance holds its RecordDetail; a picker with candidates is a fix of its own.
    expect(
      message({ ...LINKED_PARAMS, target: "people", targetDetail: "PeopleDetail", picker: "X" }),
    ).toBe(
      `${head}picker: X is no component node; targetDetail: no template instance PeopleDetail. ${order("people")}`,
    );
    // A target a saved record page shows: the message names it, as the repair's candidates do.
    expect(message({ ...LINKED_PARAMS, targetDetail: "i:none" })).toBe(
      `${head}targetDetail: no template instance i:none. Set targetDetail to "i:custpage", the saved record page of customers, and send the write again. Check: the result's status is "saved".`,
    );
    const twoPages = {
      ...FACTS,
      instances: { ...FACTS.instances, "i:custpage2": FACTS.instances["i:custpage"]! },
    };
    expect(message({ ...LINKED_PARAMS, targetDetail: "i:none" }, twoPages)).toBe(
      `${head}targetDetail: no template instance i:none. Set targetDetail to one of the saved record pages of customers, "i:custpage" or "i:custpage2", and send the write again. Check: the result's status is "saved".`,
    );
  });
});

describe("expandApplicationRecipesV1: a target an earlier CRUD create of the write makes", () => {
  const crud = (collection: string, params: object = {}, fields: readonly object[] = []) => ({
    kind: "assembly.create",
    blueprint: "CRUD",
    params: {
      collection,
      fields: [{ name: "name", type: "text" }, ...fields],
      titleField: "name",
      ...params,
    },
  });
  const recipe = (params: object) => ({
    kind: "recipe.expand",
    recipe: "LinkedRecords",
    params: { ...LINKED_PARAMS, target: "clients", ...params },
  });
  const batch = (operations: readonly object[]) =>
    expandApplicationRecipesV1(operations as readonly ApplicationOperationV1[], FACTS);
  const refusal = (operations: readonly object[]) => {
    const result = batch(operations);
    if (result.kind !== "refused") throw new Error("expanded");
    expect(result.diagnostics[0]!.message).not.toMatch(/\.\.|\.;/u);
    return result.diagnostics[0]!;
  };
  const head = "Recipe LinkedRecords cannot expand with these parameters: ";

  test("targetDetail {ref: n}, with or without part record, appends to that create's record part (the customers-orders sweep, 2026-11-26)", () => {
    for (const targetDetail of [{ ref: 0 }, { ref: 0, part: "record" }]) {
      const result = batch([crud("clients"), recipe({ targetDetail })]);
      if (result.kind !== "expanded") throw new Error(JSON.stringify(result));
      expect(result.origins).toEqual([
        { index: 0 },
        { index: 1, key: "area" },
        { index: 1, key: "crud" },
        { index: 1, key: "listed" },
      ]);
      expect(result.entries[2]).toMatchObject({
        kind: "assembly.create",
        params: {
          collection: "deals",
          fields: [...FIELDS, { name: "customer", type: "relationship", collection: "clients" }],
        },
      });
      expect(result.entries[3]).toMatchObject({
        kind: "instance.update",
        id: { ref: 0, part: "record" },
        changes: {
          append: {
            template: { library: "RecordDetail" },
            slot: "sections",
            children: [
              {
                template: { library: "RelatedRecordList" },
                fills: {
                  relatedCollection: { kind: "literal", value: "deals" },
                  parentField: { kind: "field-path", path: ["customerId"] },
                  withCreate: { kind: "literal", value: true },
                },
              },
            ],
          },
        },
      });
    }
    // The reference names the request entry; the append names its planned index, here after a related list's update.
    const shifted = batch([
      crud("vendors", {}, [{ name: "customer", type: "relationship", collection: "customers" }]),
      crud("clients"),
      recipe({ targetDetail: { ref: 1 } }),
    ]);
    expect(shifted.kind === "expanded" && shifted.entries.at(-1)).toMatchObject({
      id: { ref: 2, part: "record" },
    });
  });

  test("a link fields holds under the reverse side's name marks the recipe's crud origin", () => {
    const result = batch([
      crud("clients"),
      recipe({
        relation: "Deals",
        fields: [...FIELDS, { name: "client", type: "relationship", collection: "clients" }],
      }),
    ]);
    if (result.kind !== "expanded") throw new Error(JSON.stringify(result));
    expect(result.origins).toEqual([
      { index: 0 },
      { index: 1, key: "area" },
      {
        index: 1,
        key: "crud",
        link: { fields: "fields", field: "client", param: "relation", value: "Deals" },
      },
      { index: 1, key: "listed" },
    ]);
    expect(result.entries[2]).toMatchObject({
      params: {
        fields: [...FIELDS, { name: "client", type: "relationship", collection: "clients" }],
      },
    });
  });

  test("target {ref: n} names the collection entry n creates; a reference to an entry that creates none, or to a later one, refuses (the customers-orders remeasure, 2026-11-26)", () => {
    expect(batch([crud("clients"), recipe({ target: { ref: 0 } })])).toEqual(
      batch([crud("clients"), recipe({})]),
    );
    const store = {
      kind: "collection.create",
      name: "clients",
      fields: [{ name: "name", type: "text" }],
    };
    expect(batch([store, recipe({ target: { ref: 0 } })])).toEqual(batch([store, recipe({})]));
    const none = refusal([{ kind: "area.create", slug: "sales" }, recipe({ target: { ref: 0 } })]);
    expect(none.message).toMatch(
      new RegExp(
        `^${head.replaceAll(/[()]/gu, "\\$&")}target: \\{ref: 0\\} names entry 0, which creates no collection`,
        "u",
      ),
    );
    expect(none.repair!.params).toMatchObject({
      problems: [{ param: "target", reason: "unknown-collection" }],
    });
    // Only a collection({fromArea}) parameter takes one: the collection the recipe creates is a name.
    expect(
      refusal([crud("clients"), recipe({ collection: { ref: 0 } })]).repair!.params,
    ).toMatchObject({ problems: [{ param: "collection", reason: "kind" }] });
    const later = refusal([recipe({ target: { ref: 1 } }), crud("clients")]);
    expect(later.message).toMatch(
      /target: \{ref: 1\} names entry 1, which does not come before this entry \(entry 0\)/u,
    );
  });

  test("without targetDetail the recipe lists the records on the one record page of the target: an earlier create's, or the basis's; several refuse naming each; none lists nothing", () => {
    const keys = (result: ReturnType<typeof batch>) => {
      if (result.kind !== "expanded") throw new Error(JSON.stringify(result));
      return result.origins.map((row) => ("key" in row ? row.key : undefined));
    };
    // The earlier create's record page, as {ref: 0} names it.
    const made = batch([crud("clients"), recipe({})]);
    expect(keys(made)).toEqual([undefined, "area", "crud", "listed"]);
    expect(made).toEqual(batch([crud("clients"), recipe({ targetDetail: { ref: 0 } })]));
    // The basis's one customers record page, as its id names it.
    expect(batch([recipe({ target: "customers" })])).toEqual(
      batch([recipe({ target: "customers", targetDetail: "i:custpage" })]),
    );
    // No record page of the target: nothing lists the records.
    expect(keys(batch([crud("clients", { withRecordPage: false }), recipe({})]))).toEqual([
      undefined,
      "area",
      "crud",
    ]);
    // The basis's page and an earlier create's page of customers: both are named.
    const several = refusal([
      crud("customers", { withRecordPage: true }),
      recipe({ target: "customers" }),
    ]);
    expect(several.message).toBe(
      `${head}targetDetail: left out, and 2 record pages show customers (i:custpage, {ref: 0}); set targetDetail to the one that lists the records`,
    );
    expect(several.repair!.params).toMatchObject({
      problems: [
        { param: "targetDetail", reason: "missing", candidates: ["i:custpage", "{ref: 0}"] },
      ],
    });
  });

  test("a reference to no earlier record page refuses unknown-instance, and one to another collection's page holds; the order names the page an earlier entry makes", () => {
    const problem = (operations: readonly object[]) => {
      const refused = refusal(operations);
      return [
        refused.message,
        (refused.repair!.params as { problems: readonly object[] }).problems,
      ] as const;
    };
    const offer =
      ". Entry 1 of this write creates the record page of clients: set targetDetail to {ref: 1}, and send the write again.";
    expect(
      problem([crud("notes2"), crud("clients"), recipe({ targetDetail: { ref: 0 } })]),
    ).toEqual([
      `${head}targetDetail: {ref: 0} is the record page of notes2, not target clients${offer}`,
      [{ param: "targetDetail", reason: "holds", candidates: [] }],
    ]);
    expect(
      problem([
        crud("clients", { withRecordPage: false }),
        { kind: "collection.create", name: "x", fields: [] },
        recipe({ targetDetail: { ref: 1 } }),
      ])[0],
    ).toBe(
      `${head}targetDetail: {ref: 1} names no record page an earlier entry of this write creates. ` +
        "No record page shows clients yet. Put an assembly.create with blueprint CRUD and params.collection clients before this entry in the same application_write. " +
        "Then set targetDetail to {ref: <that entry's index>}, and send the write again.",
    );
    expect(problem([crud("clients"), recipe({ targetDetail: { ref: 0, part: "main" } })])[0]).toBe(
      `${head}targetDetail: {ref: 0, part: "main"} names no record page an earlier entry of this write creates. Entry 0 of this write creates the record page of clients: set targetDetail to {ref: 0}, and send the write again.`,
    );
    expect(problem([crud("clients"), recipe({ targetDetail: { ref: 1 } })])[0]).toBe(
      `${head}targetDetail: {ref: 1} names entry 1, which does not come before this entry (entry 1). Entry 0 of this write creates the record page of clients: set targetDetail to {ref: 0}, and send the write again.`,
    );
    // An instance id no instance has, while an earlier entry makes the record page: the order names its reference.
    expect(problem([crud("clients"), recipe({ targetDetail: "i:clients" })])[0]).toBe(
      `${head}targetDetail: no template instance i:clients. Entry 0 of this write creates the record page of clients: set targetDetail to {ref: 0}, and send the write again.`,
    );
  });

  // templates-first.recipe-box.1 (luna, run 20261127T202104610Z-6cf4c5, frame 776): the recipe
  // page was saved by an earlier write, and {ref: 0} named the recipe's own entry; the repair
  // listed the saved page, the message did not, and the model gave up.
  test("a reference or id naming no record page, while a saved one shows the target, names that page's id", () => {
    const set =
      '. Set targetDetail to "i:custpage", the saved record page of customers, and send the write again. Check: the result\'s status is "saved".';
    expect(refusal([recipe({ target: "customers", targetDetail: { ref: 0 } })]).message).toBe(
      `${head}targetDetail: {ref: 0} names entry 0, which does not come before this entry (entry 0)${set}`,
    );
    expect(
      refusal([
        { kind: "area.create", slug: "sales" },
        recipe({ target: "customers", targetDetail: { ref: 0 } }),
      ]).message,
    ).toBe(
      `${head}targetDetail: {ref: 0} names no record page an earlier entry of this write creates${set}`,
    );
    expect(refusal([recipe({ target: "customers", targetDetail: "i:none" })]).message).toBe(
      `${head}targetDetail: no template instance i:none${set}`,
    );
  });

  test("a target a later entry creates refuses, saying to move that create before the recipe", () => {
    expect(refusal([recipe({ targetDetail: { ref: 1 } }), crud("clients")]).message).toBe(
      `${head}target: no collection clients; targetDetail: {ref: 1} names entry 1, which does not come before this entry (entry 0). ` +
        "Move the assembly.create of clients before this entry, set targetDetail to {ref: <its new index>}, and send the write again.",
    );
    expect(
      refusal([recipe({}), { kind: "collection.create", name: "clients", fields: [] }]).message,
    ).toBe(
      `${head}target: no collection clients. Move the collection.create of clients before this entry and send the write again.`,
    );
    expect(refusal([recipe({}), recipe({ area: "c2", collection: "clients" })]).message).toBe(
      `${head}target: no collection clients. Move the recipe.expand of clients before this entry and send the write again.`,
    );
  });

  test("a CRUD a recipe writes is a page by its recipe key: {ref: n, key}, and a reference without the key names it", () => {
    const deals = recipe({ target: "customers" });
    const invoices = (targetDetail: object) =>
      recipe({ area: "invoices", collection: "invoices", target: "deals", targetDetail });
    const result = batch([deals, invoices({ ref: 0, key: "crud" })]);
    if (result.kind !== "expanded") throw new Error(JSON.stringify(result));
    expect(result.entries.at(-1)).toMatchObject({
      kind: "instance.update",
      id: { ref: 1, part: "record" },
    });
    expect(refusal([deals, invoices({ ref: 0 })]).message).toBe(
      `${head}targetDetail: {ref: 0} names no record page an earlier entry of this write creates. ` +
        'Entry 0 of this write creates the record page of deals: set targetDetail to {ref: 0, key: "crud"}, and send the write again.',
    );
  });

  test("Comments' hostDetail, whose thread reads the comment collection the recipe creates, takes no reference: its order stays two writes", () => {
    const comments = (hostDetail: unknown) => ({
      kind: "recipe.expand",
      recipe: "Comments",
      params: { host: "people", hostDetail },
    });
    const head = "Recipe Comments cannot expand with these parameters: hostDetail: ";
    const twoWrites =
      "No record page shows people yet. In order: 1. An application_write holding only an assembly.create with blueprint CRUD and params.collection people. " +
      "2. Comments again, with hostDetail set to step 1's record part id (its result's entries[0].assembly.parts.record.id, an `i:` id).";
    expect(refusal([crud("people"), comments({ ref: 0 })]).message).toBe(
      `${head}takes a saved instance's id (i:…); a reference to an entry of this write is not one. ${twoWrites}`,
    );
    expect(refusal([comments("i:x")]).message).toBe(
      `${head}no template instance i:x. ${twoWrites}`,
    );
  });
});

describe("KST_RECIPE_PARAM_INVALID: an optional component parameter no component can fill", () => {
  const linked = libraryRecipeV1("LinkedRecords")!;
  const message = (params: object, facts: RecipeFactsV1) => {
    const result = expandRecipeV1(linked, { ...LINKED_PARAMS, ...params } as never, facts);
    if (result.ok) throw new Error("expanded");
    // Joined parts never double their punctuation.
    expect(result.diagnostic.message).not.toMatch(/\.\.|\.;/u);
    return result.diagnostic.message;
  };
  const head = "Recipe LinkedRecords cannot expand with these parameters: picker: ";
  const leaveOut =
    "; no component in this project can be picker, and it is optional, so leave picker out";
  const APP = "decl:app#App";
  const NO_COMPONENTS = { ...FACTS, components: {} };
  const routedOnly = {
    ...FACTS,
    components: { [APP]: { module: "src/app.tsx", export: "App", routed: "entry" as const } },
  };

  test("says to leave it out, whatever the refused value (the customers-orders trials, 2026-11-25)", () => {
    // The trials' call: a made-up picker in a plain CRUD build, which creates no component.
    expect(message({ picker: "CustomerPicker" }, NO_COMPONENTS)).toBe(
      `${head}CustomerPicker is no component node${leaveOut}`,
    );
    // A routed component's text drops "choose another component": there is none to choose.
    expect(message({ picker: APP }, routedOnly)).toBe(
      `${head}component ${APP} is the client entry, which another component must not render${leaveOut}`,
    );
    expect(message({ picker: 3 }, NO_COMPONENTS)).toBe(
      `${head}must be a component's node id as application_read gives it (decl:<module stem>#<name>)${leaveOut}`,
    );
    // A component that could be the picker is a fix of its own.
    expect(message({ picker: "X" }, FACTS)).toBe(`${head}X is no component node`);
  });

  test("joins a following problem and the target order without doubled punctuation", () => {
    // The order names the saved record page and leaves the picker out itself.
    expect(message({ picker: "CustomerPicker", targetDetail: "i:none" }, NO_COMPONENTS)).toBe(
      `${head}CustomerPicker is no component node; targetDetail: no template instance i:none. ` +
        'Set targetDetail to "i:custpage", the saved record page of customers, leave picker out, and send the write again. Check: the result\'s status is "saved".',
    );
    // The order resends the recipe without an unknown picker itself; a routed one keeps the tail.
    expect(
      message({ target: "people", targetDetail: "PeopleDetail", picker: APP }, routedOnly),
    ).toBe(
      `${head}component ${APP} is the client entry, which another component must not render${leaveOut}; ` +
        "targetDetail: no template instance PeopleDetail. No record page shows people yet. " +
        "Put an assembly.create with blueprint CRUD and params.collection people before this entry in the same application_write. " +
        "Then set targetDetail to {ref: <that entry's index>}, and send the write again.",
    );
  });
});

describe("expandApplicationRecipesV1: collections the batch creates", () => {
  const batch = (operations: readonly object[], records?: readonly LibraryRecipeRecordV1[]) =>
    expandApplicationRecipesV1(operations as readonly ApplicationOperationV1[], FACTS, records);
  const employees = (area?: unknown) => ({
    kind: "collection.create",
    name: "employees",
    fields: [{ name: "name", type: "text" }],
    ...(area === undefined ? {} : { area }),
  });
  const taskArea = {
    kind: "recipe.expand",
    recipe: "TaskArea",
    params: { assignees: "employees" },
  };
  const assignees = (result: ReturnType<typeof batch>, at: number) =>
    result.kind === "expanded"
      ? (result.entries[at] as { fills: { assigneeCollection?: unknown } }).fills.assigneeCollection
      : result;

  test("a recipe sees a collection an earlier entry creates, its area a string or a ref to an area.create", () => {
    expect(assignees(batch([employees("crm"), taskArea]), 2)).toEqual({
      kind: "literal",
      value: "employees",
    });
    expect(
      assignees(
        batch([{ kind: "area.create", slug: "staff" }, employees({ ref: 0 }), taskArea]),
        3,
      ),
    ).toEqual({ kind: "literal", value: "employees" });
  });

  test("a recipe that adds to its collection's area copies the batch collection's area as a slug, never a ref", () => {
    const section = {
      kind: "recipe.expand",
      recipe: "Section",
      params: { host: "employees", shelf: "billing" },
    };
    const written = batch(
      [{ kind: "area.create", slug: "staff" }, employees({ ref: 0 }), section],
      [SECTION],
    );
    expect(written.kind === "expanded" && written.entries[2]).toMatchObject({
      kind: "instance.create",
      area: "staff",
    });
    // A written collection.create whose area is the one a recipe creates, named by a ref with its key.
    const chores = { kind: "recipe.expand", recipe: "Chores", params: { area: "chores" } };
    const made = batch([chores, employees({ ref: 0, key: "area" }), section], [TASKS, SECTION]);
    expect(made.kind === "expanded" && made.entries[4]).toMatchObject({
      kind: "instance.create",
      area: "chores",
    });
  });

  test("a CRUD create of a collection an earlier collection.create makes keeps that create's area", () => {
    const written = batch(
      [
        { kind: "area.create", slug: "staff" },
        employees({ ref: 0 }),
        {
          kind: "assembly.create",
          blueprint: "CRUD",
          params: {
            collection: "employees",
            fields: [{ name: "name", type: "text" }],
            titleField: "name",
          },
        },
        {
          kind: "recipe.expand",
          recipe: "Section",
          params: { host: "employees", shelf: "billing" },
        },
      ],
      [SECTION],
    );
    expect(written.kind === "expanded" && written.entries.at(-1)).toMatchObject({
      kind: "instance.create",
      area: "staff",
    });
  });

  test("a create after the recipe is not seen, and a batch collection in no area is no-area", () => {
    expect(batch([taskArea, employees("crm")])).toMatchObject({
      kind: "refused",
      index: 0,
      diagnostics: [
        {
          code: "KST_RECIPE_PARAM_INVALID",
          repair: {
            params: { index: 0, problems: [{ param: "assignees", reason: "unknown-collection" }] },
          },
        },
      ],
    });
    expect(
      batch(
        [
          employees(),
          {
            kind: "recipe.expand",
            recipe: "Section",
            params: { host: "employees", shelf: "billing" },
          },
        ],
        [SECTION],
      ),
    ).toMatchObject({
      kind: "refused",
      index: 1,
      diagnostics: [
        {
          code: "KST_RECIPE_PARAM_INVALID",
          repair: { params: { problems: [{ param: "host", reason: "no-area" }] } },
        },
      ],
    });
  });
});

describe("expandApplicationRecipesV1: a CRUD create's related lists", () => {
  const crud = (fields: readonly object[]) => ({
    kind: "assembly.create",
    blueprint: "CRUD",
    area: "crm",
    params: { collection: "deals", fields: [...FIELDS, ...fields], titleField: "title" },
  });
  const link = (name: string, collection: string) => ({
    name,
    type: "relationship",
    collection,
  });
  const batch = (operations: readonly object[], facts = FACTS) => {
    const result = expandApplicationRecipesV1(
      operations as readonly ApplicationOperationV1[],
      facts,
    );
    if (result.kind !== "expanded") throw new Error(JSON.stringify(result));
    return result;
  };

  test("each relationship target with one record detail gets a titled RelatedRecordList; the others are reported skipped", () => {
    const { entries, origins } = batch([
      { kind: "collection.create", name: "vendors", area: "crm", fields: [] },
      crud([
        link("customer", "customers"),
        link("vendor", "vendors"),
        link("parent", "deals"),
        link("person", "people"),
      ]),
    ]);
    expect(origins).toEqual([
      { index: 0 },
      {
        index: 1,
        related: [
          { field: "customer", collection: "customers", instance: "i:custpage" },
          { field: "vendor", collection: "vendors", skipped: "no-record-detail" },
          { field: "parent", collection: "deals", skipped: "self" },
          { field: "person", collection: "people", skipped: "no-record-detail" },
        ],
      },
      { index: 1, appended: "customer" },
    ]);
    // An ordinary append to the target's instance, with LinkedRecords' fills; the link to the parent is no column.
    expect(entries[2]).toEqual({
      kind: "instance.update",
      id: "i:custpage",
      changes: {
        append: {
          template: { library: "RecordDetail" },
          slot: "sections",
          children: [
            {
              template: { library: "RelatedRecordList" },
              fills: {
                id: { kind: "scope-binding", name: "id" },
                relatedCollection: { kind: "literal", value: "deals" },
                parentField: { kind: "field-path", path: ["customerId"] },
                columns: {
                  kind: "literal",
                  value: [
                    { key: "title", header: "Title" },
                    { key: "value", header: "Value" },
                    { key: "vendorId", header: "Vendor" },
                    { key: "parentId", header: "Parent" },
                    { key: "personId", header: "Person" },
                  ],
                },
                withCreate: { kind: "literal", value: true },
              },
            },
          ],
        },
      },
    });
  });

  test("a CRUD create's createLabel labels its related lists' New too", () => {
    const { entries } = batch([
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection: "deals",
          fields: [...FIELDS, link("customer", "customers")],
          titleField: "title",
          createLabel: "Add deal",
        },
      },
    ]);
    expect(entries[1]).toMatchObject({
      id: "i:custpage",
      changes: {
        append: {
          children: [{ fills: { createLabel: { kind: "literal", value: "Add deal" } } }],
        },
      },
    });
  });

  test("a target an earlier CRUD create of the batch makes with its record page gets the list on that page's part; without one it is no-record-detail", () => {
    const vendors = (params: object = {}) => ({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: { collection: "vendors", fields: FIELDS, titleField: "title", ...params },
    });
    const { entries, origins } = batch([
      vendors(),
      crud([link("vendor", "vendors"), link("customer", "customers")]),
    ]);
    // The list's instance is named once the batch planned that page (`applicationWriteResultV1`).
    expect(origins).toEqual([
      { index: 0 },
      {
        index: 1,
        related: [
          { field: "vendor", collection: "vendors" },
          { field: "customer", collection: "customers", instance: "i:custpage" },
        ],
      },
      { index: 1, appended: "vendor" },
      { index: 1, appended: "customer" },
    ]);
    expect(entries[2]).toMatchObject({
      kind: "instance.update",
      id: { ref: 0, part: "record" },
      changes: {
        append: {
          template: { library: "RecordDetail" },
          slot: "sections",
          children: [
            {
              template: { library: "RelatedRecordList" },
              fills: {
                relatedCollection: { kind: "literal", value: "deals" },
                parentField: { kind: "field-path", path: ["vendorId"] },
                withCreate: { kind: "literal", value: true },
              },
            },
          ],
        },
      },
    });
    // The planned index names the CRUD entry wherever earlier entries put it.
    const shifted = batch(
      [
        {
          kind: "recipe.expand",
          recipe: "LinkedRecords",
          params: { ...LINKED_PARAMS, area: "bids", collection: "bids" },
        },
        vendors(),
        crud([link("vendor", "vendors")]),
      ],
      UNPAGED,
    );
    expect(shifted.entries[4]).toMatchObject({ id: { ref: 2, part: "record" } });
    expect(
      batch([vendors({ withRecordPage: false }), crud([link("vendor", "vendors")])]).origins[1],
    ).toEqual({
      index: 1,
      related: [{ field: "vendor", collection: "vendors", skipped: "no-record-detail" }],
    });
  });

  test("a target whose record page a later CRUD create of the write makes gets the list on that page, planned after the write's entries; a field whose page is earlier keeps its place", () => {
    // luna physio: appointments' CRUD came before the patients and practitioners CRUDs, and both
    // links were reported no-record-detail with no diagnostic.
    const vendors = (params: object = {}) => ({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: { collection: "vendors", fields: FIELDS, titleField: "title", ...params },
    });
    const later = batch([
      crud([link("vendor", "vendors"), link("customer", "customers")]),
      { kind: "area.create", slug: "ops", name: "Ops" },
      vendors(),
    ]);
    expect(later.origins).toEqual([
      {
        index: 0,
        related: [
          { field: "vendor", collection: "vendors" },
          { field: "customer", collection: "customers", instance: "i:custpage" },
        ],
      },
      { index: 0, appended: "customer" },
      { index: 1 },
      { index: 2 },
      { index: 0, appended: "vendor" },
    ]);
    expect(later.entries[1]).toMatchObject({ kind: "instance.update", id: "i:custpage" });
    expect(later.entries[4]).toMatchObject({
      kind: "instance.update",
      id: { ref: 3, part: "record" },
      changes: {
        append: {
          children: [
            {
              template: { library: "RelatedRecordList" },
              fills: { parentField: { kind: "field-path", path: ["vendorId"] } },
            },
          ],
        },
      },
    });
    // A later CRUD without its record page makes none: still no-record-detail.
    expect(
      batch([crud([link("vendor", "vendors")]), vendors({ withRecordPage: false })]).origins[0],
    ).toEqual({
      index: 0,
      related: [{ field: "vendor", collection: "vendors", skipped: "no-record-detail" }],
    });
  });

  test("a target's record details count the basis's holders with the earlier creates' record pages: one gets the list, several are ambiguous", () => {
    // The basis's customers record page (`i:custpage`), and a CRUD create borrowing customers.
    const customers = (params: object = {}) => ({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: { collection: "customers", fields: FIELDS, titleField: "title", ...params },
    });
    const borrowed = batch([
      customers({ withRecordPage: false }),
      crud([link("customer", "customers")]),
    ]);
    expect(borrowed.origins[1]).toEqual({
      index: 1,
      related: [{ field: "customer", collection: "customers", instance: "i:custpage" }],
    });
    expect(borrowed.entries[2]).toMatchObject({ kind: "instance.update", id: "i:custpage" });
    expect(batch([customers(), crud([link("customer", "customers")])]).origins[1]).toEqual({
      index: 1,
      related: [{ field: "customer", collection: "customers", skipped: "ambiguous" }],
    });
  });

  test("two instances holding a target's record detail are ambiguous; a CRUD create a recipe writes appends nothing itself", () => {
    const twice = {
      ...FACTS,
      instances: {
        ...FACTS.instances,
        "i:other": [{ template: "library:RecordDetail", collection: "customers" }],
      },
    };
    const ambiguous = batch([crud([link("customer", "customers")])], twice);
    expect(ambiguous.entries).toHaveLength(1);
    expect(ambiguous.origins).toEqual([
      {
        index: 0,
        related: [{ field: "customer", collection: "customers", skipped: "ambiguous" }],
      },
    ]);
    // A CRUD create without a relationship keeps its plain origin.
    expect(batch([crud([])]).origins).toEqual([{ index: 0 }]);
    // LinkedRecords decides its own list (targetDetail): its CRUD entry adds none.
    const linked = batch(
      [{ kind: "recipe.expand", recipe: "LinkedRecords", params: LINKED_PARAMS }],
      UNPAGED,
    );
    expect(linked.entries.map((entry) => entry.kind)).toEqual(["area.create", "assembly.create"]);
  });

  test("a record detail already listing the created collection by that link is listed; a later create of the target counts no record detail", () => {
    // The basis's record page, read from its recorded tree: it lists deals by customerId already.
    const listing = recipeInstanceFactsV1({
      details: {
        page: {
          generatedBy: {
            instance: "i:custpage",
            item: "library:RecordPage",
            fills: {
              collection: { kind: "literal", value: "customers" },
              detail: {
                kind: "child-template",
                item: "library:RecordDetail",
                fills: {
                  sections: {
                    kind: "child-list",
                    items: [
                      {
                        item: "library:RelatedRecordList",
                        fills: {
                          relatedCollection: { kind: "literal", value: "deals" },
                          parentField: { kind: "field-path", path: ["customerId"] },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      },
    } as never);
    expect(listing.instances["i:custpage"]).toEqual([
      { template: "library:RecordPage", collection: "customers" },
      { template: "library:RecordDetail", collection: "customers" },
      {
        template: "library:RelatedRecordList",
        collection: "customers",
        listed: { collection: "deals", parentField: "customerId" },
      },
    ]);
    const facts = { ...FACTS, instances: listing.instances };
    const listed = batch(
      [
        crud([link("customer", "customers"), link("vendor", "vendors")]),
        { kind: "collection.create", name: "vendors", area: "crm", fields: [] },
      ],
      facts,
    );
    expect(listed.entries).toHaveLength(2);
    expect(listed.origins[0]).toEqual({
      index: 0,
      related: [
        { field: "customer", collection: "customers", skipped: "listed" },
        { field: "vendor", collection: "vendors", skipped: "no-record-detail" },
      ],
    });
    // Another link to the same target is another list.
    expect(batch([crud([link("owner", "customers")])], facts).origins).toEqual([
      {
        index: 0,
        related: [{ field: "owner", collection: "customers", instance: "i:custpage" }],
      },
      { index: 0, appended: "owner" },
    ]);
  });

  test("a CRUD create routed to the draft reports each relationship field skipped draft", () => {
    expect(
      crudDraftRelatedListsV1(
        crud([link("customer", "customers"), link("parent", "deals")]) as ApplicationOperationV1,
      ),
    ).toEqual([
      { field: "customer", collection: "customers", skipped: "draft" },
      { field: "parent", collection: "deals", skipped: "draft" },
    ]);
    expect(crudDraftRelatedListsV1(crud([]) as ApplicationOperationV1)).toBeUndefined();
  });
});

describe("expandApplicationRecipesV1: ManyToMany and LinkedRecords list their links on each side", () => {
  const side = (collection: string, params: object = {}) => ({
    kind: "assembly.create",
    blueprint: "CRUD",
    params: {
      collection,
      fields: [{ name: "name", type: "text", required: true }],
      titleField: "name",
      ...params,
    },
  });
  const QUANTITY = [{ name: "quantity", type: "text", required: true }];
  const m2m = (params: object = {}) => ({
    kind: "recipe.expand",
    recipe: "ManyToMany",
    params: {
      collection: "recipeIngredients",
      left: "recipes",
      right: "ingredients",
      fields: QUANTITY,
      titleField: "quantity",
      ...params,
    },
  });
  const batch = (operations: readonly object[], facts: RecipeFactsV1 = FACTS) =>
    expandApplicationRecipesV1(operations as readonly ApplicationOperationV1[], facts);
  const expandedBatch = (operations: readonly object[], facts: RecipeFactsV1 = FACTS) => {
    const result = batch(operations, facts);
    if (result.kind !== "expanded") throw new Error(JSON.stringify(result));
    return result;
  };
  const list = (parentField: string, title: string, columns: readonly object[]) => ({
    kind: "instance.update",
    changes: {
      append: {
        template: { library: "RecordDetail" },
        slot: "sections",
        children: [
          {
            template: { library: "RelatedRecordList" },
            fills: {
              id: { kind: "scope-binding", name: "id" },
              relatedCollection: { kind: "literal", value: "recipeIngredients" },
              parentField: { kind: "field-path", path: [parentField] },
              columns: { kind: "literal", value: columns },
              withCreate: { kind: "literal", value: true },
              title: { kind: "literal", value: title },
            },
          },
        ],
      },
    },
  });

  test("sides an earlier entry creates: the link CRUD with a required relationship to each side, named by each side's singular, and a list on both record parts headed by the other side (the recipe-box trials, 2026-11-27)", () => {
    const { entries, origins } = expandedBatch([side("recipes"), side("ingredients"), m2m()]);
    expect(entries[2]).toEqual({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection: "recipeIngredients",
        fields: [
          ...QUANTITY,
          { name: "recipe", type: "relationship", collection: "recipes", required: true },
          { name: "ingredient", type: "relationship", collection: "ingredients", required: true },
        ],
        titleField: "quantity",
      },
    });
    expect(entries[3]).toMatchObject({
      ...list("recipeId", "Ingredients", [
        { key: "quantity", header: "Quantity" },
        { key: "ingredientId", header: "Ingredient" },
      ]),
      id: { ref: 0, part: "record" },
    });
    expect(entries[4]).toMatchObject({
      ...list("ingredientId", "Recipes", [
        { key: "quantity", header: "Quantity" },
        { key: "recipeId", header: "Recipe" },
      ]),
      id: { ref: 1, part: "record" },
    });
    expect(origins).toEqual([
      { index: 0 },
      { index: 1 },
      {
        index: 2,
        key: "crud",
        related: [
          { field: "recipe", collection: "recipes" },
          { field: "ingredient", collection: "ingredients" },
        ],
      },
      { index: 2, appended: "recipe" },
      { index: 2, appended: "ingredient" },
    ]);
  });

  test("sides already saved: each list goes on that side's one record page; a side with several is ambiguous, one with none no-record-detail, one already listing by that link listed", () => {
    const saved: RecipeFactsV1 = {
      ...FACTS,
      collections: {
        ...FACTS.collections,
        recipes: { area: "kitchen", fields: [{ key: "name", kind: "text" }] },
        ingredients: { fields: [{ key: "name", kind: "text" }] },
      },
      instances: {
        "i:recipepage": [{ template: "library:RecordDetail", collection: "recipes" }],
        "i:ingredientpage": [{ template: "library:RecordDetail", collection: "ingredients" }],
      },
    };
    const { entries, origins } = expandedBatch([m2m()], saved);
    // The link joins left's area.
    expect(entries[0]).toMatchObject({ kind: "assembly.create", area: "kitchen" });
    expect(entries.slice(1).map((entry) => (entry as { id: unknown }).id)).toEqual([
      "i:recipepage",
      "i:ingredientpage",
    ]);
    expect(origins[0]).toMatchObject({
      related: [
        { field: "recipe", collection: "recipes", instance: "i:recipepage" },
        { field: "ingredient", collection: "ingredients", instance: "i:ingredientpage" },
      ],
    });
    const other = {
      ...saved,
      instances: {
        "i:recipepage": saved.instances["i:recipepage"]!,
        "i:recipepage2": saved.instances["i:recipepage"]!,
        "i:ingredientpage": [
          { template: "library:RecordDetail", collection: "ingredients" },
          {
            template: "library:RelatedRecordList",
            collection: "ingredients",
            listed: { collection: "recipeIngredients", parentField: "ingredientId" },
          },
        ],
      },
    };
    expect(expandedBatch([m2m()], other).origins).toEqual([
      {
        index: 0,
        key: "crud",
        related: [
          { field: "recipe", collection: "recipes", skipped: "ambiguous" },
          { field: "ingredient", collection: "ingredients", skipped: "listed" },
        ],
      },
    ]);
    expect(expandedBatch([m2m()], { ...saved, instances: {} }).origins[0]).toMatchObject({
      related: [
        { field: "recipe", skipped: "no-record-detail" },
        { field: "ingredient", skipped: "no-record-detail" },
      ],
    });
    // A left in no area adds the link to none.
    expect(
      expandedBatch([m2m({ left: "ingredients", right: "recipes" })], saved).entries[0],
    ).not.toHaveProperty("area");
  });

  test("a saved side with no page: a CRUD over its declared fields before the link, titled by its one title or name field; several candidates or none refuse no-record-page", () => {
    const declared =
      (rows: Readonly<Record<string, object>>) =>
      (collection: string): never =>
        (collection === "ingredients" ? rows : { name: { type: "text", required: true } }) as never;
    const plain = (rows: Readonly<Record<string, object>>): RecipeFactsV1 => ({
      ...FACTS,
      collections: {
        ...FACTS.collections,
        recipes: { fields: [{ key: "name", kind: "text" }] },
        ingredients: { area: "pantry", fields: [{ key: "label", kind: "text" }] },
      },
      instances: {
        "i:recipepage": [{ template: "library:RecordDetail", collection: "recipes" }],
        "i:ingredientschema": [{ template: "library:Collection", collection: "ingredients" }],
      },
      declared: declared(rows),
    });
    const { entries, origins } = expandedBatch(
      [m2m()],
      plain({ name: { type: "text", required: true }, kcal: { type: "number" } }),
    );
    expect(entries[0]).toEqual({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection: "ingredients",
        fields: [
          { name: "name", type: "text", required: true },
          { name: "kcal", type: "number" },
        ],
        titleField: "name",
      },
      area: "pantry",
    });
    // Without a title or name field, its one field of a title kind.
    expect(
      expandedBatch(
        [m2m()],
        plain({ label: { type: "text" }, recipe: { type: "relationship", collection: "recipes" } }),
      ).entries[0],
    ).toMatchObject({ params: { titleField: "label" } });
    // A date the CRUD stamps (stampWhen) titles no record: the one other field of a title kind does.
    expect(
      expandedBatch(
        [m2m()],
        plain({
          label: { type: "text" },
          addedAt: { type: "date", stampWhen: "create" },
        }),
      ).entries[0],
    ).toMatchObject({ params: { titleField: "label" } });
    // template_read previews the same side CRUD before the recipe's entries, keyed by its side.
    const read = readRecipeV1(
      LIBRARY_RECIPE_RECORDS.find((row) => row.name === "ManyToMany")!,
      m2m().params,
      plain({ name: { type: "text", required: true }, kcal: { type: "number" } }),
    ) as unknown as { entries: object[]; keys: Record<string, string>; diagnostics: [] };
    expect(read.diagnostics).toEqual([]);
    expect(read.entries[0]).toEqual(entries[0]);
    expect(read.keys["0"]).toBe("right");
    // The read's entries are the write's, without the related-list updates the write appends.
    expect(read.entries).toEqual(entries.slice(0, read.entries.length));
    expect(origins[0]).toEqual({ index: 0, key: "right" });
    expect(origins[1]).toMatchObject({
      key: "crud",
      related: [
        { field: "recipe", collection: "recipes", instance: "i:recipepage" },
        { field: "ingredient", collection: "ingredients" },
      ],
    });
    expect(entries.at(-1)).toMatchObject({ id: { ref: 0, part: "record" } });
    expect(
      batch(
        [m2m()],
        plain({ label: { type: "text" }, note: { type: "text" }, done: { type: "boolean" } }),
      ),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_RECIPE_PARAM_INVALID",
          message: expect.stringContaining(
            "right: ingredients has no page, and ManyToMany lists its links on its record page. Put this entry before this recipe.expand in the same application_write, with titleField the field each ingredients record is shown by",
          ),
          repair: { params: { problems: [{ param: "right", reason: "no-record-page" }] } },
        },
      ],
    });
    expect(
      batch([m2m()], plain({ recipe: { type: "relationship", collection: "recipes" } })),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          message: expect.stringContaining(
            "right: ingredients has no record page, where ManyToMany lists its links, and no text, number, date, enum or boolean field to title one",
          ),
        },
      ],
    });
  });

  test("a side a later entry creates refuses, saying to move that create before the recipe", () => {
    expect(batch([side("recipes"), m2m(), side("ingredients")])).toMatchObject({
      kind: "refused",
      index: 1,
      diagnostics: [
        {
          code: "KST_RECIPE_PARAM_INVALID",
          message: expect.stringContaining(
            "Move the assembly.create of ingredients before this entry",
          ),
        },
      ],
    });
  });

  test("sides no collection names: the refusal prints a CRUD create of each to put first, or names the saved collection of the same singular (ask-first.recipe-box @310, 2026-11-28)", () => {
    const empty: RecipeFactsV1 = { collections: {}, areas: [], instances: {}, components: {} };
    const crud = (collection: string) =>
      JSON.stringify({
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {
          collection,
          fields: [{ name: "name", type: "text", required: true }],
          titleField: "name",
        },
      });
    const sent = m2m({
      collection: "recipeIngredient",
      left: "recipe",
      right: "ingredient",
      titleField: "title",
    });
    const refused = batch([sent], empty);
    expect(refused).toMatchObject({ kind: "refused" });
    expect(
      (refused as unknown as { diagnostics: { message: string }[] }).diagnostics[0]!.message,
    ).toBe(
      "Recipe ManyToMany cannot expand with these parameters: left: no collection recipe; right: no collection ingredient. " +
        `Put these entries before this recipe.expand in the same application_write, and send the write again: ${crud("recipe")} ${crud("ingredient")}; ` +
        "in each, replace the name field with the collection's fields. " +
        'Check: the status is "saved".',
    );
    const named = batch([m2m({ left: "recipe" })], {
      ...FACTS,
      collections: { ...FACTS.collections, recipes: { fields: [] }, ingredients: { fields: [] } },
    });
    expect(
      (named as unknown as { diagnostics: { message: string }[] }).diagnostics[0]!.message,
    ).toBe(
      "Recipe ManyToMany cannot expand with these parameters: left: no collection recipe. " +
        'Set left to "recipes", the saved collection, and send the write again.',
    );
  });

  test("a link of a collection to itself needs rightField: left out, it refuses missing; given, both lists go on the one record page", () => {
    const self = m2m({
      collection: "friendships",
      left: "people",
      right: "people",
      fields: [{ name: "since", type: "date" }],
      titleField: "since",
    });
    const refused = batch([side("people"), self]);
    expect(refused).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_RECIPE_PARAM_INVALID",
          repair: { params: { problems: [{ param: "rightField", reason: "missing" }] } },
        },
      ],
    });
    expect(
      (refused as unknown as { diagnostics: { message: string }[] }).diagnostics[0]!.message,
    ).toContain(
      "rightField: left out, it is person, the singular of right people, which leftField is too; give rightField the name of the second side's role, such as mentor or friend",
    );
    const { entries } = expandedBatch([
      side("people"),
      { ...self, params: { ...self.params, rightField: "friend" } },
    ]);
    expect(entries.slice(2)).toMatchObject([
      {
        id: { ref: 0, part: "record" },
        changes: {
          append: {
            children: [
              { fills: { parentField: { path: ["personId"] }, title: { value: "Friends" } } },
            ],
          },
        },
      },
      {
        id: { ref: 0, part: "record" },
        changes: {
          append: {
            children: [
              { fills: { parentField: { path: ["friendId"] }, title: { value: "People" } } },
            ],
          },
        },
      },
    ]);
  });

  test("relationship names given in fields are taken as the link's: a fields entry equal to an added relationship leaves the list", () => {
    const { entries } = expandedBatch([
      side("recipes"),
      side("ingredients"),
      m2m({
        fields: [
          { name: "recipe", type: "relationship", collection: "recipes", required: true },
          ...QUANTITY,
        ],
      }),
    ]);
    expect(
      (entries[2] as unknown as { params: { fields: { name: string }[] } }).params.fields.map(
        (field) => field.name,
      ),
    ).toEqual(["quantity", "recipe", "ingredient"]);
  });

  test("a titleField naming a relationship the recipe adds refuses kind, naming an own field", () => {
    expect(
      batch([side("recipes"), side("ingredients"), m2m({ titleField: "recipe" })]),
    ).toMatchObject({
      kind: "refused",
      diagnostics: [
        {
          code: "KST_RECIPE_PARAM_INVALID",
          message: expect.stringContaining("titleField: takes an own field, such as quantity"),
          repair: { params: { problems: [{ param: "titleField", reason: "kind" }] } },
        },
      ],
    });
    // With no own field of a kind it takes, it says to add one.
    expect(
      batch([
        side("recipes"),
        side("ingredients"),
        m2m({ fields: [{ name: "photo", type: "blob" }], titleField: "recipe" }),
      ]),
    ).toMatchObject({
      diagnostics: [
        {
          message: expect.stringContaining(
            'titleField: takes an own field: add an own field to fields, such as {"name":"note","type":"text"}, and name it here',
          ),
        },
      ],
    });
  });

  test("a relationship to a side in fields under another name than that side's link refuses kind: the recipe adds each side's relationship itself", () => {
    const refusal = (fields: readonly object[]) => {
      const result = batch([side("recipes"), side("ingredients"), m2m({ fields })]);
      if (result.kind !== "refused") throw new Error(JSON.stringify(result));
      return result.diagnostics.map((row) => row.message);
    };
    expect(
      refusal([
        { name: "recipes", type: "relationship", collection: "recipes" },
        { name: "ingredients", type: "relationship", collection: "ingredients" },
        { name: "quantity", type: "text" },
      ]).join("\n"),
    ).toContain(
      'fields: lists recipes, a relationship to recipes; ManyToMany adds each side\'s relationship itself: leave recipes out of fields, or set leftField to "recipes"',
    );
    expect(
      refusal([
        { name: "quantity", type: "text" },
        { name: "ingredientId", type: "relationship", collection: "ingredients" },
      ]).join("\n"),
    ).toContain(
      "fields: lists ingredientId, a relationship to ingredients; ManyToMany adds each side's relationship itself, ingredient stored as ingredientId: leave ingredientId out of fields",
    );
    // A self-link's second side, listed under rightField's name, is that side's link.
    expect(
      batch([
        side("people"),
        m2m({
          collection: "friendships",
          left: "people",
          right: "people",
          rightField: "friend",
          fields: [
            { name: "friend", type: "relationship", collection: "people" },
            { name: "since", type: "date" },
          ],
          titleField: "since",
        }),
      ]).kind,
    ).toBe("expanded");
  });

  test("LinkedRecords over a link collection with a second relationship lists the records on that relationship's target too (4 of 13 recipe-box trials, 2026-11-27)", () => {
    const { entries, origins } = expandedBatch([
      side("ingredients"),
      {
        kind: "recipe.expand",
        recipe: "LinkedRecords",
        params: {
          ...LINKED_PARAMS,
          area: "recipe-items",
          collection: "recipeItems",
          fields: [
            ...QUANTITY,
            { name: "ingredient", type: "relationship", collection: "ingredients", required: true },
          ],
          titleField: "quantity",
          targetDetail: "i:custpage",
        },
      },
    ]);
    expect(entries.map((entry) => [entry.kind, (entry as { id?: unknown }).id])).toEqual([
      ["assembly.create", undefined],
      ["area.create", undefined],
      ["assembly.create", undefined],
      ["instance.update", "i:custpage"],
      ["instance.update", { ref: 0, part: "record" }],
    ]);
    // The link to target is the recipe's own list; only the second relationship is reported.
    expect(origins[2]).toEqual({
      index: 1,
      key: "crud",
      related: [{ field: "ingredient", collection: "ingredients" }],
    });
    expect(entries[4]).toMatchObject({
      changes: {
        append: {
          children: [
            {
              fills: {
                relatedCollection: { value: "recipeItems" },
                parentField: { path: ["ingredientId"] },
              },
            },
          ],
        },
      },
    });
    expect(
      (entries[4] as unknown as { changes: { append: { children: { fills: object }[] } } }).changes
        .append.children[0]!.fills,
    ).not.toHaveProperty("title");
  });
});

describe("readRecipeV1 (template_read {recipe})", () => {
  test("without params: each parameter's kind, default or optional, candidates, and what an instance waits for", () => {
    const read = readRecipeV1(LINKED, undefined, FACTS);
    expect(read).toMatchObject({
      recipe: "Linked",
      description: "A fixture.",
      area: { create: "area" },
      diagnostics: [],
    });
    expect(read.entries).toBeUndefined();
    const views = Object.fromEntries(read.params.map((view) => [view.name, view]));
    // A required parameter shows neither `default` nor `optional`, as template_search's rows.
    expect(views.area).toEqual({ name: "area", kind: "area" });
    expect(views.target).toEqual({
      name: "target",
      kind: "collection",
      fromArea: true,
      candidates: [{ value: "customers" }, { value: "notes" }, { value: "people" }],
    });
    expect(views.targetDetail).toEqual({
      name: "targetDetail",
      kind: "instance",
      optional: true,
      holds: "RecordDetail",
      of: "target",
      waitingFor: ["target"],
    });
    expect(views.picker).toEqual({
      name: "picker",
      kind: "component",
      optional: true,
      candidates: [{ value: PICKER }],
    });
    expect(views.titleField).toEqual({
      name: "titleField",
      kind: "field",
      of: "collection",
      kinds: ["text"],
    });
    const tasks = Object.fromEntries(
      readRecipeV1(TASKS, undefined, FACTS).params.map((view) => [view.name, view]),
    );
    expect(tasks.area).toEqual({ name: "area", kind: "area", default: "tasks" });
    // The collection whose area a recipe joins lists only collections in an area.
    expect(readRecipeV1(COMMENTS, undefined, FACTS).params[0]!.candidates).toEqual([
      { value: "customers" },
      { value: "people" },
    ]);
  });

  test("with params: candidates under the values given, and the entries with their keys, or KST_RECIPE_PARAM_INVALID", () => {
    const partial = readRecipeV1(LINKED, { target: "customers" }, FACTS);
    expect(partial.params.find((view) => view.name === "targetDetail")!.candidates).toEqual([
      { value: "i:custpage" },
    ]);
    expect(partial.entries).toBeUndefined();
    expect(partial.diagnostics).toMatchObject([
      {
        code: "KST_RECIPE_PARAM_INVALID",
        repair: {
          params: {
            problems: [
              { param: "area", reason: "missing" },
              { param: "collection", reason: "missing" },
              { param: "fields", reason: "missing" },
              { param: "titleField", reason: "missing" },
              { param: "relation", reason: "missing" },
            ],
          },
        },
      },
    ]);
    const full = readRecipeV1(LINKED, LINKED_PARAMS as never, FACTS);
    expect(full.diagnostics).toEqual([]);
    expect(full.entries).toEqual(expanded(LINKED, LINKED_PARAMS).entries);
    // targetDetail left out takes the one record page of customers.
    expect(full.keys).toEqual({ 0: "area", 1: "crud", 2: "listed" });
  });

  test("template_search's row: name, description, parameters with kinds, defaults and optional", () => {
    expect(recipeSummaryV1(TASKS)).toEqual({
      recipe: "Chores",
      description: "A fixture.",
      params: [
        { name: "area", kind: "area", default: "tasks" },
        { name: "assignees", kind: "collection", optional: true },
        { name: "withDueDate", kind: "toggle", default: false },
      ],
    });
  });
});

describe("the library's recipes expand", () => {
  const record = (name: string) =>
    libraryRecipeV1(name) ??
    (() => {
      throw new Error(`no recipe ${name}`);
    })();

  test("LinkedRecords: an area, a CRUD assembly over the new collection and its link, and the related list on the target's detail", () => {
    const { entries, keys } = expanded(record("LinkedRecords"), {
      ...LINKED_PARAMS,
      targetDetail: "i:custpage",
      picker: PICKER,
    });
    expect(Object.values(keys)).toEqual(["area", "crud", "listed"]);
    expect(entries[0]).toEqual({ kind: "area.create", slug: "deals" });
    expect(entries[1]).toMatchObject({
      kind: "assembly.create",
      blueprint: "CRUD",
      area: { ref: 0 },
      params: {
        collection: "deals",
        pickerField: "customerId",
        picker: { module: "src/customers/picker.tsx", export: "CustomerPicker" },
      },
    });
    expect(entries[2]).toMatchObject({
      kind: "instance.update",
      id: "i:custpage",
      changes: {
        append: {
          slot: "sections",
          children: [
            {
              template: { library: "RelatedRecordList" },
              fills: {
                relatedCollection: { kind: "literal", value: "deals" },
                parentField: { kind: "field-path", path: ["customerId"] },
                columns: {
                  kind: "literal",
                  value: [
                    { key: "title", header: "Title" },
                    { key: "value", header: "Value" },
                  ],
                },
                withCreate: { kind: "literal", value: true },
              },
            },
          ],
        },
      },
    });
  });

  test("LinkedRecords' relationRequired, relatedTitle and createLabel: a required link, the list's heading and both New labels; left out, no entry carries them (the sol customers-orders trials, 2026-11-26)", () => {
    const linked = record("LinkedRecords");
    const given = expanded(linked, {
      ...LINKED_PARAMS,
      relationRequired: true,
      relatedTitle: "Open deals",
      createLabel: "Add deal",
    }).entries;
    expect(given[1]).toMatchObject({
      params: {
        fields: [
          ...FIELDS,
          { name: "customer", type: "relationship", collection: "customers", required: true },
        ],
        createLabel: "Add deal",
      },
    });
    const section = (entry: unknown) =>
      (entry as { changes: { append: { children: { fills: Record<string, unknown> }[] } } }).changes
        .append.children[0]!.fills;
    expect(section(given[2])).toMatchObject({
      title: { kind: "literal", value: "Open deals" },
      createLabel: { kind: "literal", value: "Add deal" },
    });
    const plain = expanded(linked, LINKED_PARAMS).entries;
    expect((plain[1] as { params: object }).params).toEqual({
      collection: "deals",
      fields: [...FIELDS, { name: "customer", type: "relationship", collection: "customers" }],
      titleField: "title",
    });
    expect(Object.keys(section(plain[2])).sort()).toEqual(
      ["columns", "id", "parentField", "relatedCollection", "withCreate"].sort(),
    );
  });

  test("LinkedRecords' link listed in fields takes its required as relationRequired; the two disagreeing refuse (the customers-orders remeasure, 2026-11-26)", () => {
    const linked = record("LinkedRecords");
    const link = (required?: boolean) => ({
      name: "customer",
      type: "relationship",
      collection: "customers",
      ...(required === undefined ? {} : { required }),
    });
    const withLink = (required: boolean | undefined, params: object = {}) => ({
      ...LINKED_PARAMS,
      fields: [...FIELDS, link(required)],
      ...params,
    });
    expect(expanded(linked, withLink(true)).entries).toEqual(
      expanded(linked, { ...LINKED_PARAMS, relationRequired: true }).entries,
    );
    expect(expanded(linked, withLink(true, { relationRequired: true })).entries).toEqual(
      expanded(linked, { ...LINKED_PARAMS, relationRequired: true }).entries,
    );
    expect(expanded(linked, withLink(false)).entries).toEqual(
      expanded(linked, LINKED_PARAMS).entries,
    );
    expect(expanded(linked, withLink(undefined, { relationRequired: true })).entries).toEqual(
      expanded(linked, { ...LINKED_PARAMS, relationRequired: true }).entries,
    );
    for (const [required, relationRequired] of [
      [true, false],
      [false, true],
    ] as const) {
      const params = withLink(required, { relationRequired });
      expect(problems(linked, params)).toEqual([{ param: "fields", reason: "kind" }]);
      expect(
        (expandRecipeV1(linked, params as never, FACTS) as { diagnostic: { message: string } })
          .diagnostic.message,
      ).toBe(
        `Recipe LinkedRecords cannot expand with these parameters: fields: customer, the link the recipe adds from relation, has required: ${String(required)}, and relationRequired is ${String(relationRequired)}; give required in one of them, or the same value in both`,
      );
    }
  });

  test("LinkedRecords' relationUnique makes the link unique, also when the link listed in fields says unique; the two disagreeing refuse (the tool-library trials, 2026-11-27)", () => {
    const linked = record("LinkedRecords");
    const link = (members: object = {}) => ({
      name: "customer",
      type: "relationship",
      collection: "customers",
      ...members,
    });
    const crudFields = (params: object) =>
      (expanded(linked, { ...LINKED_PARAMS, ...params }).entries[1] as { params: object }).params;
    expect(crudFields({ relationUnique: true })).toMatchObject({
      fields: [...FIELDS, link({ unique: true })],
    });
    expect(crudFields({ relationUnique: true, relationRequired: true })).toMatchObject({
      fields: [...FIELDS, link({ required: true, unique: true })],
    });
    expect(crudFields({})).toMatchObject({ fields: [...FIELDS, link()] });
    // The link listed in fields with unique sets relationUnique, as required sets relationRequired.
    const listed = (members: object, params: object = {}) => ({
      ...LINKED_PARAMS,
      fields: [...FIELDS, link(members)],
      ...params,
    });
    expect(expanded(linked, listed({ unique: true })).entries).toEqual(
      expanded(linked, { ...LINKED_PARAMS, relationUnique: true }).entries,
    );
    expect(expanded(linked, listed({ unique: true, required: true })).entries).toEqual(
      expanded(linked, { ...LINKED_PARAMS, relationUnique: true, relationRequired: true }).entries,
    );
    expect(expanded(linked, listed({ unique: false })).entries).toEqual(
      expanded(linked, LINKED_PARAMS).entries,
    );
    const params = listed({ unique: false }, { relationUnique: true });
    expect(problems(linked, params)).toEqual([{ param: "fields", reason: "kind" }]);
    expect(
      (expandRecipeV1(linked, params as never, FACTS) as { diagnostic: { message: string } })
        .diagnostic.message,
    ).toBe(
      "Recipe LinkedRecords cannot expand with these parameters: fields: customer, the link the recipe adds from relation, has unique: false, and relationUnique is true; give unique in one of them, or the same value in both",
    );
  });

  test("LinkedRecords without targetDetail and no record page of the target: the area and the CRUD assembly, no append", () => {
    const { entries, keys } = expanded(record("LinkedRecords"), LINKED_PARAMS, UNPAGED);
    expect(Object.values(keys)).toEqual(["area", "crud"]);
    expect(entries.map((entry) => entry.kind)).toEqual(["area.create", "assembly.create"]);
  });

  test("Comments: a comment collection in the host's area and the thread on its detail, by reference", () => {
    const { entries, keys } = expanded(record("Comments"), {
      host: "customers",
      hostDetail: "i:custpage",
    });
    expect(Object.values(keys)).toEqual(["comments", "section"]);
    expect(entries[0]).toMatchObject({
      kind: "instance.create",
      template: { library: "CommentCollection" },
      area: "crm",
      placement: { kind: "new-module", path: "src/server/customers-comments.ts" },
    });
    expect(entries[1]).toMatchObject({
      kind: "instance.update",
      id: "i:custpage",
      changes: { append: { children: [{ fills: { relatedCollection: { ref: 0 } } }] } },
    });
  });

  test("TaskArea: an area, the tasks collection, its list and record pages by reference to it; the list at /<area> or listPath, the record at /<area>/:id", () => {
    const { entries, keys } = expanded(record("TaskArea"), { assignees: "people" });
    expect(entries[0]).toEqual({ kind: "area.create", slug: "tasks" });
    expect(keys).toEqual({ 0: "area", 1: "tasks", 2: "list", 3: "record" });
    expect(entries[1]).toMatchObject({
      kind: "instance.create",
      template: { library: "Tasks" },
      area: { ref: 0 },
      placement: { path: "src/server/tasks/tasks.ts" },
      fills: {
        dueDate: { kind: "literal", value: true },
        assigneeCollection: { kind: "literal", value: "people" },
      },
    });
    expect((entries[1] as { fills: object }).fills).not.toHaveProperty("notes");
    for (const entry of entries.slice(2))
      expect(entry).toMatchObject({
        kind: "instance.create",
        area: { ref: 0 },
        fills: { collection: { ref: 1 } },
      });
    // The list's first row action marks a task done in one select, with no confirmation.
    expect((entries[2] as { fills: object }).fills).toMatchObject({
      list: {
        fills: {
          rowActions: {
            kind: "child-list",
            items: [
              {
                template: { library: "SetFieldAction" },
                fills: {
                  field: { kind: "field-path", path: ["status"] },
                  value: { kind: "literal", value: "done" },
                  label: { kind: "literal", value: "Mark done" },
                },
              },
              { template: { library: "EditRecordAction" } },
              { template: { library: "RemoveRecordAction" } },
            ],
          },
        },
      },
    });
    const placements = (params: object) =>
      expanded(record("TaskArea"), params)
        .entries.slice(2)
        .map((entry) => (entry as { placement: object }).placement);
    // Without file pages each page is the recipe's module.
    expect(placements({})).toEqual([
      { kind: "route", path: "src/tasks/list.tsx", routePath: "/tasks" },
      { kind: "route", path: "src/tasks/record.tsx", routePath: "/tasks/:id" },
    ]);
    // listPath moves the list alone: the record page stays under the area, whatever the list path.
    for (const listPath of ["/", "/work", "/my_tasks/open"])
      expect(placements({ area: "chores", listPath })).toEqual([
        { kind: "route", path: "src/chores/list.tsx", routePath: listPath },
        { kind: "route", path: "src/chores/record.tsx", routePath: "/chores/:id" },
      ]);
  });

  test("TaskArea's title, description, createLabel, width, headingSize, eyebrow and footer fill the list page's heading, its lines, its width and New's label; left out, the page carries none (the sol todo trials, 2026-11-26)", () => {
    const list = (params: object) =>
      (
        expanded(record("TaskArea"), params).entries.find(
          (entry) =>
            (entry as { template?: { library?: string } }).template?.library === "CollectionPage",
        ) as { fills: Record<string, unknown> }
      ).fills;
    const given = list({
      title: "My todos",
      description: "What is left.",
      createLabel: "Add todo",
      width: "narrow",
      headingSize: "display",
      eyebrow: "One thing at a time",
      footer: "Your list is saved automatically.",
    });
    expect(given).toMatchObject({
      title: { kind: "literal", value: "My todos" },
      description: { kind: "literal", value: "What is left." },
      width: { kind: "literal", value: "narrow" },
      headingSize: { kind: "literal", value: "display" },
      eyebrow: { kind: "literal", value: "One thing at a time" },
      footer: { kind: "literal", value: "Your list is saved automatically." },
      actions: {
        kind: "child-list",
        items: [
          {
            template: { library: "CreateRecordAction" },
            fills: { label: { kind: "literal", value: "Add todo" } },
          },
        ],
      },
    });
    const plain = list({});
    expect(Object.keys(plain).sort()).toEqual(["actions", "collection", "list"]);
    // A closed set refuses another value, naming the set.
    expect(
      (
        expandRecipeV1(record("TaskArea"), { width: "huge" } as never, FACTS) as {
          diagnostic: { message: string };
        }
      ).diagnostic.message,
    ).toContain("width: must be one of narrow, normal, wide, full");
    expect((plain.actions as { items: { fills: object }[] }).items[0]!.fills).not.toHaveProperty(
      "label",
    );
  });

  test("TaskArea's withPriority, withEdit, createTitleOnly, inlineCreate and labels shape the collection, the list's columns, hint and row actions, the create form and the record page; by default priority and Edit are on and New opens every field in a dialog (the sol todo trials, 2026-11-26)", () => {
    type Node = { template?: { library?: string }; fills: Record<string, unknown> };
    const parts = (params: object) => {
      const [, tasks, list, page] = expanded(record("TaskArea"), params).entries as readonly Node[];
      const inner = list!.fills.list as Node;
      return {
        tasks: tasks!.fills,
        page: list!.fills,
        list: inner.fills,
        columns: (inner.fills.columns as { value: unknown }).value,
        rowActions: (inner.fills.rowActions as { items: Node[] }).items.map(
          (item) => item.template!.library,
        ),
        create: (list!.fills.actions as { items: Node[] }).items[0]!.fills,
        record: page?.fills,
        detail: page === undefined ? undefined : (page.fills.detail as Node).fills,
      };
    };
    const on = parts({});
    expect(on.tasks).toMatchObject({ priority: { kind: "literal", value: true } });
    expect(on.columns).toEqual([
      { key: "title", header: "Title" },
      { key: "status", header: "Status" },
      { key: "priority", header: "Priority" },
    ]);
    expect(on.rowActions).toEqual(["SetFieldAction", "EditRecordAction", "RemoveRecordAction"]);
    // Left out, CreateRecordAction's own defaults hold: every field, behind New in a dialog,
    // and the empty list's hint names New.
    expect(on.page).not.toHaveProperty("askFields");
    expect(on.create).not.toHaveProperty("dialog");
    expect(on.list.newHint).toEqual({ kind: "literal", value: true });
    expect(on.list).not.toHaveProperty("createLabel");
    expect(on.page).not.toHaveProperty("labels");
    expect(on.record).not.toHaveProperty("labels");
    expect(on.detail).toMatchObject({
      actions: { kind: "child-list", items: [{ template: { library: "EditRecordAction" } }] },
    });
    const off = parts({
      withPriority: false,
      withEdit: false,
      createTitleOnly: true,
      inlineCreate: true,
      createLabel: "Add",
      labels: { title: "What needs doing?" },
    });
    expect(off.tasks).not.toHaveProperty("priority");
    expect(off.columns).toEqual([
      { key: "title", header: "Title" },
      { key: "status", header: "Status" },
    ]);
    expect(off.rowActions).toEqual(["SetFieldAction", "RemoveRecordAction"]);
    expect(off.create).toMatchObject({ dialog: { kind: "literal", value: false } });
    // The page narrows its create form to the title.
    expect(off.page.askFields).toEqual({ kind: "literal", value: ["title"] });
    // The inline form is on the page: no hint pointing at a button.
    expect(off.list).not.toHaveProperty("newHint");
    expect(off.list.createLabel).toEqual({ kind: "literal", value: "Add" });
    // The fill writes the labels into both pages' field lists.
    for (const fills of [off.page, off.record])
      expect(fills!.labels).toEqual({ kind: "literal", value: { title: "What needs doing?" } });
    expect(off.detail).not.toHaveProperty("actions");
    // Each setting alone.
    expect(parts({ createTitleOnly: true }).page).toMatchObject({
      askFields: { kind: "literal", value: ["title"] },
    });
    expect(parts({ createTitleOnly: true }).create).not.toHaveProperty("dialog");
    expect(parts({ inlineCreate: true }).page).not.toHaveProperty("askFields");
    expect(parts({ createLabel: "Add todo" }).list).toMatchObject({
      newHint: { kind: "literal", value: true },
      createLabel: { kind: "literal", value: "Add todo" },
    });
  });

  test("TaskArea refuses labels naming no task field with KST_RECIPE_PARAM_INVALID, naming them and the fields", () => {
    const given = { labels: { title: "Todo", due: "Due", owner: "Owner" } };
    expect(problems(record("TaskArea"), given)).toEqual([{ param: "labels", reason: "kind" }]);
    const refused = expandRecipeV1(record("TaskArea"), given as never, FACTS);
    if (refused.ok) throw new Error("expected a refusal");
    expect(refused.diagnostic.message).toContain(
      "that names only title, status, priority, dueDate, notes, assignee, not due, owner",
    );
    expect(problems(record("TaskArea"), { labels: { title: " " } })).toEqual([
      { param: "labels", reason: "kind" },
    ]);
  });

  test("TaskArea with withRecordPage false: no record entry and no /<area>/:id route; on by default", () => {
    const routes = (params: object) =>
      expanded(record("TaskArea"), params).entries.flatMap((entry) =>
        entry.kind === "instance.create"
          ? [(entry as { placement: { routePath?: string } }).placement.routePath]
          : [],
      );
    const off = expanded(record("TaskArea"), { withRecordPage: false });
    expect(off.keys).toEqual({ 0: "area", 1: "tasks", 2: "list" });
    expect(routes({ withRecordPage: false })).toEqual([undefined, "/tasks"]);
    expect(routes({})).toEqual([undefined, "/tasks", "/tasks/:id"]);
    expect(routes({ withRecordPage: true })).toEqual(routes({}));
  });

  test("TaskArea: a listPath that is not a static path refuses KST_RECIPE_PARAM_INVALID naming the parameter", () => {
    for (const listPath of ["tasks", "/tasks/", "/tasks/:id", "/a//b", "/*rest", "/tasks?x=1", 5])
      expect(problems(record("TaskArea"), { listPath }), String(listPath)).toEqual([
        { param: "listPath", reason: "kind" },
      ]);
  });

  test("TaskArea under file pages: each page is the route file of its URL; a layout keeps its path", () => {
    const routing = { directory: "src/routes", pages: "files" } as const;
    const filePages = { routing, files: [], tableOf: libraryTemplateTableV1 };
    const { entries } = expanded(record("TaskArea"), {}, { ...FACTS, filePages });
    expect(entries.slice(2).map((entry) => (entry as { placement: object }).placement)).toEqual([
      { kind: "route", path: "src/routes/tasks/index.tsx", routePath: "/tasks" },
      { kind: "route", path: "src/routes/tasks/[id].tsx", routePath: "/tasks/:id" },
    ]);
    // A layout is no page file, as the fill decides: its placement is the recipe's.
    const laidOut = expanded(
      record("TaskArea"),
      {},
      {
        ...FACTS,
        filePages: {
          ...filePages,
          tableOf: (name) =>
            name === "CollectionPage"
              ? { nf: { kind: "ComponentDecl" }, page: { kind: "layout" } }
              : libraryTemplateTableV1(name),
        },
      },
    );
    expect((laidOut.entries[2] as { placement: object }).placement).toEqual({
      kind: "route",
      path: "src/tasks/list.tsx",
      routePath: "/tasks",
    });
  });

  test("TaskArea with listPath / under file pages takes the home page's file, untouched or not: the fill replaces a starter placeholder and refuses any other page", async () => {
    for (const body of ["BLANK", "Reading list"]) {
      const facts = await factsOf(
        [
          {
            path: "src/router.ts",
            source:
              'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
              'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
          },
          {
            path: "src/routes/index.tsx",
            source: `export default function Home() {\n  return <main>${body}</main>;\n}\n`,
          },
        ],
        { filePages: true },
      );
      const { entries } = expanded(record("TaskArea"), { listPath: "/" }, facts);
      expect(entries.slice(2).map((entry) => (entry as { placement: object }).placement)).toEqual([
        { kind: "route", path: "src/routes/index.tsx", routePath: "/" },
        { kind: "route", path: "src/routes/tasks/[id].tsx", routePath: "/tasks/:id" },
      ]);
    }
  });
});

describe("recipeParamDiagnosticV1: a refusal of a recipe's entry names the parameters computing the refused value", () => {
  const LINKED_GIVEN = {
    recipe: "LinkedRecords",
    params: { ...LINKED_PARAMS, fields: [{ name: "title", type: "text" }], relation: "client" },
  };
  const unlisted = (slot: string, message = `Template fill ${slot} is not listed`) =>
    ({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      fault: "user",
      message,
      repair: { id: "fix-template-fill", params: { slot, upstream: {} } },
    }) as const;
  const taken = (field: string, path: string) =>
    ({
      code: "KST_SOURCE_REQUEST_INVALID",
      fault: "user",
      message: `A collection is placed in a new module, and ${path} already exists; give ${field} a free module path, such as ${path.replace(/\.ts$/u, "-2.ts")}`,
      repair: {
        id: "fix-source-request",
        params: {
          component: "application_write",
          reason: "invalid-path",
          field,
          expected: path.replace(/\.ts$/u, "-2.ts"),
        },
      },
    }) as const;

  test("a member of a withField list: the appended field by name or index is its name's parameter, any other the fields parameter's", () => {
    const slotOf = (slot: string) =>
      recipeParamDiagnosticV1(
        LINKED_GIVEN,
        "crud",
        1,
        unlisted(slot, `Blueprint parameter fields: Template fill ${slot} is not listed`),
      );
    for (const slot of ["fields.client", "fields[1]"])
      expect(slotOf(slot)).toMatchObject({
        message: `Recipe parameter relation: Template fill ${slot} is not listed`,
        repair: { params: { slot: "relation" } },
      });
    // The appended field's own member is the parameter computing that member.
    expect(slotOf("fields.client.collection").repair!.params).toMatchObject({ slot: "target" });
    for (const slot of ["fields.title", "fields[0]", "fields.title.type"])
      expect(slotOf(slot)).toMatchObject({
        message: `Recipe parameter fields: Template fill ${slot} is not listed`,
        repair: { params: { slot } },
      });
    // A link name holding `.`, `[` or `/` is matched whole.
    for (const relation of ["a.b", "a[0]", "a/b"])
      expect(
        recipeParamDiagnosticV1(
          { ...LINKED_GIVEN, params: { ...LINKED_GIVEN.params, relation } },
          "crud",
          1,
          unlisted(
            `fields.${relation}`,
            `Blueprint parameter fields: Template fill fields.${relation} is not listed`,
          ),
        ).repair!.params,
      ).toMatchObject({ slot: "relation" });
    // A slot the blueprint does not name, or a slot no parameter feeds, is unchanged.
    const bare = unlisted("fields.title");
    expect(recipeParamDiagnosticV1(LINKED_GIVEN, "crud", 1, bare)).toBe(bare);
    const constant = unlisted("priority");
    expect(recipeParamDiagnosticV1({ recipe: "TaskArea", params: {} }, "tasks", 1, constant)).toBe(
      constant,
    );
  });

  test("a member of a slot a parameter fills is that parameter's member: TaskArea's labels.priority, which the fill refuses while withPriority is off, is labels'; the status column's header is none", () => {
    const given = {
      recipe: "TaskArea",
      params: { labels: { priority: "Urgency" }, withPriority: false },
    };
    expect(recipeParamDiagnosticV1(given, "list", 2, unlisted("labels.priority"))).toMatchObject({
      message: "Recipe parameter labels: Template fill labels.priority is not listed",
      repair: { params: { slot: "labels.priority" } },
    });
    const status = unlisted("list/columns[1].header");
    expect(recipeParamDiagnosticV1(given, "list", 2, status)).toBe(status);
  });

  test("a blueprint parameter's KST_BLUEPRINT_PARAM_INVALID names the recipe parameter feeding it in `param` and the message", () => {
    expect(
      recipeParamDiagnosticV1(LINKED_GIVEN, "crud", 1, {
        code: "KST_BLUEPRINT_PARAM_INVALID",
        fault: "user",
        message: "Blueprint CRUD parameter titleField names clientId, which is not a field",
        repair: {
          id: "supply-blueprint-param",
          params: { blueprint: "CRUD", param: "titleField", reason: "kind" },
        },
      }),
    ).toEqual({
      code: "KST_BLUEPRINT_PARAM_INVALID",
      fault: "user",
      message: "Recipe parameter titleField names clientId, which is not a field",
      repair: {
        id: "supply-blueprint-param",
        params: { blueprint: "CRUD", param: "titleField", reason: "kind" },
      },
    });
  });

  test("a field only the area the recipe creates computes names that area, dropping the path the request cannot set; any other field is unchanged", () => {
    const given = { recipe: "TaskArea", params: { area: "taken" } };
    expect(
      recipeParamDiagnosticV1(
        given,
        "tasks",
        1,
        taken("operations[1].placement.path", "src/server/taken/tasks.ts"),
      ),
    ).toEqual({
      code: "KST_SOURCE_REQUEST_INVALID",
      fault: "user",
      message:
        "Recipe parameter area: A collection is placed in a new module, and src/server/taken/tasks.ts already exists; give area another value",
      repair: {
        id: "fix-source-request",
        params: {
          component: "application_write",
          reason: "invalid-path",
          field: "operations[1].params.area",
        },
      },
    });
    // Comments' host is an existing collection, and the list's routePath is listPath's or the area's.
    const unchanged = [
      [
        { recipe: "Comments", params: { host: "clients", hostDetail: "i:c" } },
        "comments",
        taken("operations[0].placement.path", "src/server/clients-comments.ts"),
      ],
      [given, "list", taken("operations[0].placement.routePath", "/")],
      // Another entry's field is not this entry's.
      [given, "tasks", taken("operations[2].placement.path", "src/server/taken/tasks.ts")],
    ] as const;
    for (const [written, key, row] of unchanged)
      expect(recipeParamDiagnosticV1(written, key, 0, row)).toBe(row);
  });
});

/** The routing and NF of `sources`, under file pages with `filePages`. */
async function normOf(
  sources: readonly { readonly path: string; readonly source: string }[],
  filePages?: true,
) {
  const routing =
    filePages === true ? { directory: "src/routes", pages: "files" as const } : undefined;
  const norm = await normalizeProjectSourcesForDerive(sources, {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
    ...(routing === undefined ? {} : { routing }),
  });
  return { routing, norm };
}

/** The recipe facts of `sources` over their real application projection. */
async function factsOf(
  sources: readonly { readonly path: string; readonly source: string }[],
  options: {
    readonly catalog?: (
      norm: Awaited<ReturnType<typeof normalizeProjectSourcesForDerive>>,
    ) => ApplicationProjectionCatalogV1;
    readonly filePages?: true;
    readonly entryModule?: string;
  } = {},
): Promise<RecipeFactsV1> {
  const { routing, norm } = await normOf(sources, options.filePages);
  const head = {
    sessionId: "recipes",
    walEpoch: "epoch",
    seq: 0,
    projectId: `npr2_b3:${"c".repeat(32)}`,
  } as const;
  const filePages = routing === undefined ? undefined : await fileRoutePagesOf(sources);
  const facts = createSourceFactsV1({
    roster: authoredSiteRoster({
      revision: 1,
      head,
      rows: deriveAuthenticatedAuthoredSiteRows(norm),
    }),
    sourceComments: norm.files.flatMap((file) =>
      file.sourceComments === undefined ? [] : [file.sourceComments],
    ),
    ...(filePages === undefined ? {} : { filePages }),
    norm,
  });
  const projection = deriveApplicationProjectionV1({
    facts,
    norm,
    collections: applicationProjectionCollectionsV1(norm),
    ...(options.catalog === undefined ? {} : { catalog: options.catalog(norm) }),
    ...(routing === undefined ? {} : { routing }),
  });
  return recipeFactsV1(projection, norm, routing, options.entryModule ?? "src/app.tsx");
}

describe("recipeFactsV1", () => {
  test("reads collections with their areas and stored keys, areas, instance trees with inherited collections, and exported components", async () => {
    const v = `v:${"a".repeat(32)}`;
    const seal = `b3:${"b".repeat(32)}`;
    const detail = {
      kind: "child-template",
      key: "c:detail",
      item: "library:RecordDetail",
      version: v,
      fills: { id: { kind: "scope-binding", name: "id" } },
    };
    const sources = [
      {
        path: "src/schema.ts",
        source:
          'import { collection } from "karst/db";\n/** @area crm */\n' +
          'export const Customers = collection("customers", { name: { type: "text" }, owner: { type: "relationship", collection: "notes" } });\n' +
          'export const Notes = collection("notes", { text: { type: "text" } });\n',
      },
      {
        path: "src/page.tsx",
        source:
          instanceMarker({
            id: "i:page",
            item: "library:RecordPage",
            version: v,
            seal,
            fills: { collection: { kind: "literal", value: "customers" }, detail },
          }) +
          "\n" +
          "export function CustomerPage() { return <main />; }\n",
      },
      {
        path: "src/picker.tsx",
        source:
          "export function Picker() { return <select />; }\nfunction Inner() { return <option />; }\nexport function Uses() { return <Inner />; }\n",
      },
    ];
    const read = await factsOf(sources, {
      catalog: (norm) => {
        const index = moduleStatements(
          norm.files.find((file) => file.path === "src/page.tsx")!.nf,
        ).findIndex((statement) =>
          declarationLocalNames(statement as DeclNode).includes("CustomerPage"),
        );
        return {
          owned: [{ instance: "i:page", path: "src/page.tsx", name: "CustomerPage", index }],
          instances: [
            {
              id: "i:page",
              item: "library:RecordPage",
              path: "src/page.tsx",
              name: "CustomerPage",
              status: { integrity: "clean", item: "resolved", upgrade: "none" },
            },
          ],
          assemblies: [],
        };
      },
    });
    expect(read.collections).toEqual({
      customers: {
        area: "crm",
        fields: [
          { key: "name", kind: "text" },
          { key: "ownerId", kind: "relationship" },
        ],
      },
      notes: { fields: [{ key: "text", kind: "text" }] },
    });
    expect(read.areas).toEqual(["crm"]);
    expect(read.instances).toEqual({
      "i:page": [
        { template: "library:RecordPage", collection: "customers" },
        { template: "library:RecordDetail", collection: "customers" },
      ],
    });
    expect(read.components).toMatchObject({
      "decl:picker#Picker": { module: "src/picker.tsx", export: "Picker" },
      "decl:picker#Inner": { module: "src/picker.tsx" },
    });
    expect(read.components["decl:picker#Inner"]!.export).toBeUndefined();
    expect(
      expanded(COMMENTS, { host: "customers", hostDetail: "i:page" }, read).entries[0],
    ).toMatchObject({ area: "crm" });
  });

  test("the client entry's component and route components are routed: a component parameter neither lists nor takes them (#1422)", async () => {
    const PICKER_SOURCE = {
      path: "src/picker.tsx",
      source: "export function Picker() { return <select />; }\n",
    };
    /** The picker's candidates and the problem naming `picker`, under `components`. */
    const picker = (components: RecipeFactsV1["components"], value: string) => {
      const facts = { ...FACTS, components };
      return {
        candidates: readRecipeV1(LINKED, undefined, facts).params.find(
          (view) => view.name === "picker",
        )!.candidates,
        problems: problems(LINKED, { ...LINKED_PARAMS, picker: value }, facts),
      };
    };
    const routed = [{ param: "picker", reason: "routed", candidates: ["decl:picker#Picker"] }];

    // A createRouter table: the entry renders the Router, whose row names Home.
    const table = await factsOf([
      PICKER_SOURCE,
      { path: "src/home.tsx", source: "export function Home() { return <main />; }\n" },
      {
        path: "src/router.ts",
        source:
          'import { createRouter } from "@solidjs/router";\nimport { Home } from "./home";\n' +
          'export const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n',
      },
      {
        path: "src/app.tsx",
        source:
          'import { Router } from "./router";\nexport default function App() { return <Router />; }\n',
      },
    ]);
    expect(table.components).toMatchObject({
      "decl:app#App": { routed: "entry" },
      "decl:home#Home": { routed: "route" },
    });
    expect(table.components["decl:picker#Picker"]).toEqual({
      module: "src/picker.tsx",
      export: "Picker",
    });
    for (const value of ["decl:app#App", "decl:home#Home"])
      expect(picker(table.components, value), value).toEqual({
        candidates: [{ value: "decl:picker#Picker" }],
        problems: routed,
      });

    // File pages: a page file's default export, a layout's too, and the entry outside the route directory.
    const files = await factsOf(
      [
        PICKER_SOURCE,
        {
          path: "src/router.ts",
          source:
            'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
            'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
        },
        {
          path: "src/main.tsx",
          source:
            'import { Router } from "./router";\nexport default function Main() { return <Router>{(props) => props.children}</Router>; }\n',
        },
        {
          path: "src/routes/index.tsx",
          source: "export default function Home() { return <main />; }\n",
        },
      ],
      { filePages: true, entryModule: "src/main.tsx" },
    );
    expect(files.components).toMatchObject({
      "decl:main#Main": { routed: "entry" },
      "decl:routes/index#Home": { routed: "route" },
    });
    for (const value of ["decl:main#Main", "decl:routes/index#Home"])
      expect(picker(files.components, value), value).toEqual({
        candidates: [{ value: "decl:picker#Picker" }],
        problems: routed,
      });
  });

  test("a table row's component is routed through an inline lazy call and a lazy const, which the projection's renders edges miss", async () => {
    const page = (name: string, exported: string) => ({
      path: `src/${name.toLowerCase()}.tsx`,
      source: `export ${exported} function ${name}() { return <main />; }\n`,
    });
    const facts = await factsOf([
      page("Help", "default"),
      page("Faq", "default"),
      page("Spare", ""),
      {
        path: "src/router.ts",
        source:
          'import { lazy } from "solid-js";\nimport { createRouter } from "@solidjs/router";\n' +
          'const Faq = lazy(() => import("./faq"));\n' +
          "export const Router = createRouter({ routes: [\n" +
          '  { path: "/help", component: lazy(() => import("./help")) },\n' +
          '  { path: "/faq", component: Faq },\n' +
          "] });\n",
      },
      {
        path: "src/app.tsx",
        source:
          'import { Router } from "./router";\nexport default function App() { return <Router />; }\n',
      },
    ]);
    expect(facts.components).toMatchObject({
      "decl:help#Help": { routed: "route" },
      "decl:faq#Faq": { routed: "route" },
    });
    expect(facts.components["decl:spare#Spare"]).toEqual({
      module: "src/spare.tsx",
      export: "Spare",
    });
  });
});

describe("hasComponentParamCandidateV1 (a blueprint's optional component parameter)", () => {
  /** What the NF of `sources` says, beside whether the recipe facts of the same sources list a picker candidate. */
  const both = async (
    sources: readonly { readonly path: string; readonly source: string }[],
    options: { readonly filePages?: true; readonly entryModule?: string } = {},
  ) => {
    const { routing, norm } = await normOf(sources, options.filePages);
    const facts = await factsOf(sources, options);
    const listed = readRecipeV1(LINKED, undefined, facts).params.find(
      (view) => view.name === "picker",
    )!.candidates!;
    return [
      hasComponentParamCandidateV1(norm.files, routing, options.entryModule ?? "src/app.tsx"),
      listed.length > 0,
    ];
  };
  const picker = {
    path: "src/picker.tsx",
    source: "export function Picker() { return <select />; }\n",
  };
  const page = (name: string, exported: string) => ({
    path: `src/${name.toLowerCase()}.tsx`,
    source: `export ${exported} function ${name}() { return <main />; }\n`,
  });

  test("agrees with the recipe's candidates: the entry, a route row's component, a lazy row's and an unexported one are none", async () => {
    const routed = [
      {
        path: "src/app.tsx",
        source:
          'import { Router } from "./router";\nexport default function App() { return <Router />; }\n',
      },
      {
        path: "src/router.ts",
        source:
          'import { lazy } from "solid-js";\nimport { createRouter } from "@solidjs/router";\nimport { Home } from "./home";\n' +
          "export const Router = createRouter({ routes: [\n" +
          '  { path: "/", component: Home },\n' +
          '  { path: "/help", component: lazy(() => import("./help")) },\n' +
          "] });\n",
      },
      page("Home", ""),
      page("Help", "default"),
      { path: "src/inner.tsx", source: "function Inner() { return <i />; }\n" },
    ];
    expect(await both(routed)).toEqual([false, false]);
    expect(await both([...routed, picker])).toEqual([true, true]);
  });

  test("under file pages a page file's default export is none, and so is the entry outside the route directory", async () => {
    const sources = [
      {
        path: "src/router.ts",
        source:
          'import { createRouter } from "@solidjs/router";\nimport { fileRoutes } from "@solidjs/router/fs";\n' +
          'import { pageRoutes } from "virtual:file-routes";\nexport const Router = createRouter({ routes: fileRoutes(pageRoutes) });\n',
      },
      {
        path: "src/main.tsx",
        source:
          'import { Router } from "./router";\nexport default function Main() { return <Router>{(props) => props.children}</Router>; }\n',
      },
      {
        path: "src/routes/index.tsx",
        source: "export default function Home() { return <main />; }\n",
      },
    ];
    const options = { filePages: true, entryModule: "src/main.tsx" } as const;
    expect(await both(sources, options)).toEqual([false, false]);
    expect(await both([...sources, picker], options)).toEqual([true, true]);
  });
});

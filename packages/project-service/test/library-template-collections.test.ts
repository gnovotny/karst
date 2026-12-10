import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  fillTemplate,
  normalizeProjectModulesSync,
  prepareTemplate,
  printModule,
  templateCollectionTitleSlotV1,
  type FilledTemplate,
  type TemplateFillValue,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import { assignIdsSync } from "../../nf-transform/src/hash";
import { collectionStatementFromNode } from "../../nf-transform/src/collection-declaration";
import {
  libraryTemplateSourceV1,
  normalizeLibraryTemplateModuleV1,
  templateCollectionPresetV1,
} from "../src/library-templates";
import {
  lookupTemplateSlotV1,
  specializeTemplateV1,
  type TemplateSchemaFactsV1,
} from "@karst/nf-transform/template/specialization";
import { buildClassifierConstructionPool } from "@karst/classifier/construction-pool";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const schema: TemplateSchemaFactsV1 = {
  generation: "collections",
  collections: {
    people: { key: "people", descriptors: { name: { type: "text", required: true } } },
  },
};
/** The authored `import { collection } from "karst/db"` a module printing a collection declaration holds. */
const COLLECTION_MARKER_IMPORT = {
  kind: "ImportDecl" as const,
  atoms: ["package", "karst/db", "value", "collection", "collection"],
  children: [],
};
const literal = (value: string | boolean): TemplateFillValue => ({ kind: "literal", value });

function table(module: string, name: string): TemplateSlotTable {
  const source = readFileSync(`packages/catalog/src/templates/${module}.tsx`, "utf8");
  const prepared = prepareTemplate(
    normalizeLibraryTemplateModuleV1(`templates/${module}.tsx`, source),
    name,
    { templateOrigin: "library" },
  );
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  return prepared.table;
}

function fill(
  table: TemplateSlotTable,
  fills: Readonly<Record<string, TemplateFillValue>>,
  collectionName?: string,
) {
  const specialized = specializeTemplateV1(table, schema, "collections");
  const result = fillTemplate(table, fills, {
    program: null,
    instanceKey: "preset",
    derivedName: "NewCollection",
    collectionName,
    specialization: ({ slot, fills }) => {
      const found = lookupTemplateSlotV1(specialized, slot, fills);
      if (found === undefined || !found.ok) return found;
      if (found.entry.kind === "expression")
        return { ok: true, fact: { kind: "expression", type: found.entry.type } };
      const candidates =
        found.entry.kind === "field"
          ? found.entry.candidates.map((row) => row.name)
          : found.entry.candidates;
      return { ok: true, fact: { kind: "candidates", candidates, type: found.entry.type } };
    },
  });
  return result;
}

test.each([
  ["tasks", "Tasks", "task", ["priority", "dueDate", "notes", "assignee"], "assigneeCollection"],
  ["notes", "Notes", "note", ["pinned", "createdAt", "author"], "authorCollection"],
] as const)(
  "%s optional groups print ordinary collection declarations in every combination",
  (module, name, collection, groups, relationship) => {
    const prepared = table(module, name);
    expect(templateCollectionPresetV1(prepared)).toEqual({ nameSlot: "name", default: collection });
    expect(
      prepared.imports
        .filter((row) => row.mode === "value")
        .map((row) => `${row.target.target}#${row.imported}`),
    ).toEqual(["karst/db#collection"]);
    const target = prepared.slots.find((slot) => slot.id === relationship)!;
    expect(target.source).toBe("schema-collections");
    const specialized = specializeTemplateV1(prepared, schema, "collections");
    expect(lookupTemplateSlotV1(specialized, relationship, {})).toMatchObject({
      ok: true,
      entry: { candidates: ["people"] },
    });
    // The relationship group is the last one.
    const link = groups.length - 1;
    for (let combination = 0; combination < 1 << groups.length; combination += 1) {
      const fills: Record<string, TemplateFillValue> = {};
      groups.forEach((group, index) => {
        fills[group] = literal((combination & (1 << index)) !== 0);
      });
      if ((combination & (1 << link)) !== 0) fills[relationship] = literal("people");
      const result = fill(prepared, fills);
      expect(result.kind).toBe("filled");
      const filled = result as FilledTemplate;
      expect(filled.covered).toBe(true);
      const source = printModule(
        assignIdsSync({
          kind: "Module",
          atoms: [],
          children: [COLLECTION_MARKER_IMPORT, filled.declaration],
        }),
        { specifiers: { modulePath: "src/Collection.ts", knownPaths: new Set() } },
      );
      expect(source).not.toMatch(/hole|optionalMember|\.\.\.|\?/u);
      const reparsed = normalizeProjectModulesSync([{ path: "src/Collection.ts", source }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
        authorImportableMembership: new Map([["karst/db", new Set(["collection"])]]),
      }).files[0]!.nf.children.find((row) => row.kind === "VarDecl")!;
      expect(reparsed).toEqual(filled.declaration);
      const statement = collectionStatementFromNode(reparsed)!;
      expect(statement.name).toBe(collection);
      // The preset titles its records by its fixed title field.
      expect(statement.title).toBe("title");
      groups.forEach((group, index) => {
        expect(
          Object.hasOwn(index === link ? (statement.relations ?? {}) : statement.fields, group),
        ).toBe((combination & (1 << index)) !== 0);
      });
    }
  },
);

test("omitted groups disappear; enabling a relationship holds until its accepted collection is supplied", () => {
  const prepared = table("tasks", "Tasks");
  expect(fill(prepared, {})).toMatchObject({ kind: "filled", covered: true });
  expect(fill(prepared, { assignee: literal(true) })).toEqual({
    kind: "held",
    code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
    missing: ["assigneeCollection"],
  });
  expect(
    fill(prepared, { assignee: literal(true), assigneeCollection: literal("missing") }),
  ).toMatchObject({
    kind: "refused",
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "assigneeCollection",
  });
  expect(fill(prepared, { dueDate: literal("true") })).toMatchObject({
    kind: "refused",
    code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
    slot: "dueDate",
  });
});

test("the Tasks priority group declares a required low | normal | high enum defaulting to normal", () => {
  const prepared = table("tasks", "Tasks");
  const declared = (fills: Readonly<Record<string, TemplateFillValue>>) =>
    collectionStatementFromNode((fill(prepared, fills) as FilledTemplate).declaration)!.fields;
  expect(declared({ priority: literal(true) }).priority).toEqual({
    type: { kind: "enum", values: ["low", "normal", "high"] },
    default: "normal",
  });
  expect(Object.keys(declared({}))).toEqual(["title", "status"]);
});

test("CommentCollection fills with a body, author, author name, time and required parent link once its target is supplied, under decision 7's rule", () => {
  const prepared = table("comment-collection", "CommentCollection");
  expect(templateCollectionPresetV1(prepared)).toEqual({ nameSlot: "name", default: "comment" });
  expect(
    lookupTemplateSlotV1(
      specializeTemplateV1(prepared, schema, "collections"),
      "parentCollection",
      {},
    ),
  ).toMatchObject({ ok: true, entry: { candidates: ["people"] } });
  expect(fill(prepared, {})).toEqual({
    kind: "held",
    code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
    missing: ["parentCollection"],
  });
  expect(fill(prepared, { parentCollection: literal("missing") })).toMatchObject({
    kind: "refused",
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "parentCollection",
  });
  const result = fill(prepared, { parentCollection: literal("people") });
  expect(result).toMatchObject({ kind: "filled", covered: true });
  const statement = collectionStatementFromNode((result as FilledTemplate).declaration)!;
  expect(statement.name).toBe("comment");
  expect(Object.keys(statement.fields)).toEqual([
    "body",
    "author",
    "authorName",
    "createdAt",
    "parentId",
  ]);
  expect(statement.relations).toMatchObject({
    parent: { kind: "relationship", target: "people", sourceField: "parentId", required: true },
  });
  expect(statement.access).toEqual({
    read: "public",
    create: "authenticated",
    write: "owner",
    ownerField: "author",
    fields: { authorName: { update: "none" } },
  });
});

test("a Tasks fill names its collection by its name slot, else the slot's default", () => {
  const prepared = table("tasks", "Tasks");
  expect(templateCollectionPresetV1(prepared)).toEqual({ nameSlot: "name", default: "task" });
  const named = (fills: Readonly<Record<string, TemplateFillValue>>) =>
    collectionStatementFromNode((fill(prepared, fills) as FilledTemplate).declaration)?.name;
  expect(named({})).toBe("task");
  expect(named({ name: literal("chore") })).toBe("chore");
  expect(templateCollectionPresetV1(table("notes", "Notes"))).toEqual({
    nameSlot: "name",
    default: "note",
  });
});

test("the generic Collection is one classifier construction without slot questions, its fields slot naming the link targets", async () => {
  const views = [
    {
      id: "name",
      kind: "literal",
      required: true,
      type: "string",
      literal: { kind: "string" as const },
      dependsOn: [],
    },
    {
      id: "fields",
      kind: "literal",
      required: true,
      type: "Readonly<Record<string, CollectionField>>",
      dependsOn: [],
      from: "collection-fields",
      candidates: [{ value: "people" }, { value: "projects" }],
    },
  ];
  const pool = await buildClassifierConstructionPool({
    list: async () => [
      {
        template: { library: "Collection" },
        description: "Creates a new collection with the requested name and fields.",
        slots: views.map(({ id, kind, required }) => ({ id, kind, required })),
        collection: { nameSlot: "name" },
      },
    ],
    read: async () => views,
    expressionSlot: async () => undefined,
  });
  expect(pool).toMatchObject({
    skipped: [],
    constructions: [
      {
        id: "c0",
        template: { library: "Collection" },
        collection: { nameSlot: "name" },
        fixed: {},
        slots: [],
        newCollection: { nameSlot: "name", fieldsSlot: "fields", targets: ["people", "projects"] },
      },
    ],
  });
  // A preset whose name slot has a default keeps its source-owned collection designation and its slot questions.
  const fixed = await buildClassifierConstructionPool({
    list: async () => [
      {
        template: { library: "Tasks" },
        description: null,
        slots: [],
        collection: { nameSlot: "name", default: "task" },
      },
    ],
    read: async () => [],
    expressionSlot: async () => undefined,
  });
  expect(fixed).toMatchObject({
    constructions: [{ collection: { nameSlot: "name", default: "task" } }],
  });
  expect(
    (fixed as { constructions: readonly { newCollection?: unknown }[] }).constructions[0]!
      .newCollection,
  ).toBeUndefined();
});

test("The classifier asks for a relationship target only under the enabled optional group", async () => {
  const group = {
    id: "assignee",
    kind: "literal",
    required: false,
    type: "boolean",
    literal: { kind: "boolean" as const },
    dependsOn: [],
    optionalMember: true as const,
  };
  const pool = await buildClassifierConstructionPool({
    list: async () => [
      {
        template: { library: "Tasks" },
        description: null,
        slots: [group],
        collection: { nameSlot: "name", default: "task" },
      },
    ],
    read: async (_template, fills) => [
      group,
      ...(fills.assignee?.kind === "literal" && fills.assignee.value === true
        ? [
            {
              id: "assigneeCollection",
              kind: "literal",
              required: true,
              type: "string",
              dependsOn: [],
              candidates: [{ value: "people" }],
            },
          ]
        : []),
    ],
    expressionSlot: async () => undefined,
  });
  if (!("constructions" in pool)) throw new Error(JSON.stringify(pool));
  const slot = pool.constructions[0]!.slots[0]!;
  expect(slot.kind).toBe("choice");
  if (slot.kind !== "choice") throw new Error("expected boolean choice");
  const selected = slot.options.find(
    (option) => option.fill?.kind === "literal" && option.fill.value === true,
  )!;
  expect(selected.dependents).toMatchObject([
    { slot: "assigneeCollection", required: true, kind: "choice" },
  ]);
  expect(
    slot.options
      .filter((option) => option !== selected)
      .every((option) => option.dependents === undefined),
  ).toBe(true);
});

test("a preset's options child prepares and fills; an emptied options object prints as no argument", () => {
  const module = normalizeLibraryTemplateModuleV1(
    "templates/people.tsx",
    `import { collection } from "karst/db";
import { hole, optionalMember } from "karst/templates";
export const People = collection("person", { name: { type: "text", required: true } },
  { title: optionalMember(hole<boolean>("titled", { required: false }), "name") });`,
  );
  const prepared = prepareTemplate(module, "People", { templateOrigin: "library" });
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  const print = (filled: FilledTemplate) =>
    printModule(
      assignIdsSync({
        kind: "Module",
        atoms: [],
        children: [COLLECTION_MARKER_IMPORT, filled.declaration],
      }),
      { specifiers: { modulePath: "src/Collection.ts", knownPaths: new Set() } },
    );
  const reparse = (source: string) =>
    normalizeProjectModulesSync([{ path: "src/Collection.ts", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
      authorImportableMembership: new Map([["karst/db", new Set(["collection"])]]),
    }).files[0]!.nf.children.find((row) => row.kind === "VarDecl")!;
  for (const titled of [true, false]) {
    const result = fill(prepared.table, { titled: literal(titled) });
    expect(result).toMatchObject({ kind: "filled", covered: true });
    const filled = result as FilledTemplate;
    const source = print(filled);
    expect(source).not.toMatch(/hole|optionalMember|\{\}/u);
    expect(source.includes('}, { title: "name" });')).toBe(titled);
    expect(reparse(source)).toEqual(filled.declaration);
    expect(collectionStatementFromNode(filled.declaration)?.title).toBe(
      titled ? "name" : undefined,
    );
  }
});

test.each([
  `export function Invalid() { return optionalMember(hole<boolean>("flag"), {}); }`,
  `export function Invalid() { return { value: optionalMember(hole<string>("flag"), {}) }; }`,
  `export function Invalid() { return { value: optionalMember(true, {}) }; }`,
])("refuses optional markers without an object-member boolean-hole position", (body) => {
  const module = normalizeLibraryTemplateModuleV1(
    "templates/invalid.tsx",
    `import { hole, optionalMember } from "karst/templates";\n${body}`,
  );
  expect(prepareTemplate(module, "Invalid", { templateOrigin: "library" })).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_PREPARATION_FAILED",
    reason: "invalid-hole",
  });
});

describe("the generic Collection preset", () => {
  const notes = {
    title: { type: "text", required: true },
    status: { type: "enum", values: ["open", "done"], default: "open" },
    owner: { type: "relationship", collection: "people" },
  } as const;

  test("a fill gives collection(name, fields) from its name and fields fills", () => {
    const prepared = table("collection", "Collection");
    expect(templateCollectionPresetV1(prepared)).toEqual({ nameSlot: "name" });
    const result = fill(prepared, {
      name: literal("myNotes"),
      fields: { kind: "literal", value: notes },
    });
    expect(result.kind, JSON.stringify(result)).toBe("filled");
    const filled = result as FilledTemplate;
    const source = printModule(
      assignIdsSync({
        kind: "Module",
        atoms: [],
        children: [COLLECTION_MARKER_IMPORT, filled.declaration],
      }),
      { specifiers: { modulePath: "src/Collection.ts", knownPaths: new Set() } },
    );
    expect(source).toContain('collection("myNotes", {');
    expect(source).not.toMatch(/hole|as CollectionName/u);
    const statement = collectionStatementFromNode(filled.declaration)!;
    expect(statement.name).toBe("myNotes");
    expect(Object.keys(statement.fields)).toEqual(["title", "status", "ownerId"]);
    expect(statement.relations).toMatchObject({
      owner: { kind: "relationship", target: "people" },
    });
    // The host's final name wins over the fill; it passes the fill itself for a name fill.
    expect(
      collectionStatementFromNode(
        (
          fill(
            prepared,
            { name: literal("myNotes"), fields: { kind: "literal", value: notes } },
            "other",
          ) as FilledTemplate
        ).declaration,
      )?.name,
    ).toBe("other");
  });

  test("an optional title slot writes the options argument; unfilled, the declaration has two arguments", () => {
    const prepared = table("collection", "Collection");
    expect(templateCollectionTitleSlotV1(prepared)).toBe("title");
    expect(templateCollectionTitleSlotV1(table("tasks", "Tasks"))).toBeUndefined();
    expect(prepared.slots.find((row) => row.id === "title")).toMatchObject({
      kind: "literal",
      required: false,
      type: { kind: "string" },
    });
    const print = (filled: FilledTemplate) =>
      printModule(
        assignIdsSync({
          kind: "Module",
          atoms: [],
          children: [COLLECTION_MARKER_IMPORT, filled.declaration],
        }),
        { specifiers: { modulePath: "src/Collection.ts", knownPaths: new Set() } },
      );
    const reparse = (source: string) =>
      normalizeProjectModulesSync([{ path: "src/Collection.ts", source }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
        authorImportableMembership: new Map([["karst/db", new Set(["collection"])]]),
      }).files[0]!.nf.children.find((row) => row.kind === "VarDecl")!;
    for (const title of ["title", "status", undefined]) {
      const result = fill(prepared, {
        name: literal("myNotes"),
        fields: { kind: "literal", value: notes },
        ...(title === undefined ? {} : { title: literal(title) }),
      });
      expect(result.kind).toBe("filled");
      // The title is a covered literal; this harness leaves only the fields object to the host (`collection-fields`).
      expect((result as FilledTemplate).uncovered.map((row) => row.slot)).toEqual(["fields"]);
      const filled = result as FilledTemplate;
      const source = print(filled);
      expect(source).not.toMatch(/hole|undefined|\{\}\)/u);
      expect(source.includes(`}, { title: "${title}" });`)).toBe(title !== undefined);
      expect(reparse(source)).toEqual(filled.declaration);
      expect(collectionStatementFromNode(filled.declaration)?.title).toBe(title);
    }
  });

  test.each([
    ["owner", "non-scalar-title"],
    ["ownerId", "unknown-title-field"],
    ["missing", "unknown-title-field"],
  ])(
    "a title %s refuses KST_COLLECTION_DECLARATIONS_INVALID %s at the title slot, keeping the typed repair",
    (title, reason) => {
      const result = fill(table("collection", "Collection"), {
        name: literal("myNotes"),
        fields: { kind: "literal", value: notes },
        title: literal(title),
      });
      expect(result).toMatchObject({
        kind: "refused",
        code: "KST_COLLECTION_DECLARATIONS_INVALID",
        slot: "title",
        repair: {
          id: "fix-collection-decl",
          params: { reason, collection: "myNotes", field: title },
        },
      });
    },
  );

  test("an invalid access rule refuses KST_COLLECTION_ACCESS_INVALID at the fields slot, keeping the typed repair", () => {
    const prepared = prepareTemplate(
      normalizeLibraryTemplateModuleV1(
        "templates/owned.tsx",
        `import { collection, type CollectionField, type CollectionName } from "karst/db";
import { hole } from "karst/templates";

/** A collection whose rows belong to their owner. */
export const Owned = collection(
  hole<string>("name", { doc: "Its key." }) as CollectionName,
  hole<Readonly<Record<string, CollectionField>>>("fields", {
    from: "collection-fields",
    doc: "Its fields.",
  }),
  { access: { ownerField: "ownerId", read: "owner" } },
);`,
      ),
      "Owned",
      { templateOrigin: "library" },
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const fillFields = (value: Readonly<Record<string, unknown>>) =>
      fill(prepared.table, {
        name: literal("myNotes"),
        fields: { kind: "literal", value } as TemplateFillValue,
      });
    expect(fillFields({ ownerId: { type: "text", required: true } })).toMatchObject({
      kind: "refused",
      code: "KST_COLLECTION_ACCESS_INVALID",
      slot: "fields",
      repair: {
        id: "fix-collection-access",
        params: { reason: "owner-field-invalid", collection: "myNotes", path: "ownerField" },
      },
    });
    expect(fillFields({ ownerId: { type: "text", default: "bob" } })).toMatchObject({
      kind: "refused",
      code: "KST_COLLECTION_ACCESS_INVALID",
      repair: { params: { reason: "owner-field-invalid", path: "ownerField" } },
    });
    const filled = fillFields({ ownerId: { type: "text" } });
    expect(filled).not.toMatchObject({ kind: "refused" });
  });

  test("a generated-field collision refuses KST_COLLECTION_DECLARATIONS_INVALID at the fields slot", () => {
    const result = fill(table("collection", "Collection"), {
      name: literal("myNotes"),
      fields: {
        kind: "literal",
        value: { owner: { type: "relationship", collection: "people" }, ownerId: { type: "text" } },
      },
    });
    expect(result).toMatchObject({
      kind: "refused",
      code: "KST_COLLECTION_DECLARATIONS_INVALID",
      slot: "fields",
      repair: {
        id: "fix-collection-decl",
        params: { reason: "generated-field-collision", collection: "myNotes", field: "owner" },
      },
    });
  });

  test("a missing name or fields waits", () => {
    const prepared = table("collection", "Collection");
    expect(fill(prepared, { fields: { kind: "literal", value: notes } })).toEqual({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["name"],
    });
    expect(fill(prepared, { name: literal("myNotes") })).toEqual({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["fields"],
    });
    const slot = prepared.slots.find((row) => row.id === "fields")!;
    expect(libraryTemplateSourceV1(prepared, slot, {}, { ...schema, routeLinks: [] })).toEqual({
      ok: true,
    });
  });

  test.each([
    [[], "fields"],
    [{}, "fields"],
    ["title", "fields"],
    [{ "due date": { type: "date" } }, "fields.due date"],
    [{ id: { type: "text" } }, "fields.id"],
    [{ _rev: { type: "number" } }, "fields._rev"],
    [{ ownerId: { type: "relationship", collection: "people" } }, "fields.ownerId"],
    [
      { owner: { type: "relationship", collection: "people" }, ownerId: { type: "text" } },
      "fields.owner",
    ],
    [{ title: { type: "text", label: "Title" } }, "fields.title"],
    [{ title: "text" }, "fields.title"],
    [{ data: { type: "json", required: true, default: null } }, "fields.data.default"],
    [{ notes: { type: "join", collection: "missing", on: "owner" } }, "fields.notes.collection"],
    [{ title: { type: "text", multiline: true } }, "fields.title"],
    [{ status: { type: "enum", values: [] } }, "fields.status.values"],
    [{ status: { type: "enum", values: ["open", "open"] } }, "fields.status.values"],
    [
      { status: { type: "enum", values: ["open"], colors: { done: "blue" } } },
      "fields.status.colors",
    ],
    [
      { status: { type: "enum", values: ["open"], colors: { open: "cyan" } } },
      "fields.status.colors",
    ],
    [{ owner: { type: "relationship", collection: "missing" } }, "fields.owner.collection"],
    [{ count: { type: "number", default: "1" } }, "fields.count.default"],
    [{ status: { type: "enum", values: ["open"], default: "done" } }, "fields.status.default"],
  ] as const)(
    "collection-fields %j refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at %s",
    (value, at) => {
      const prepared = table("collection", "Collection");
      const slot = prepared.slots.find((row) => row.id === "fields")!;
      expect(
        libraryTemplateSourceV1(
          prepared,
          slot,
          { fields: { kind: "literal", value: value as never } },
          { ...schema, routeLinks: [] },
        ),
      ).toEqual({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: at,
        upstream: {},
        ...(at === "fields" ? {} : { reason: expect.any(String) }),
        repair: {
          id: "fix-template-fill",
          // A relationship named like its stored key names the name to give it.
          params: {
            slot: at,
            upstream: {},
            ...(at === "fields.ownerId" ? { expected: "owner" } : {}),
          },
        },
      });
    },
  );

  test("a collection-fields refusal carries the field rule's message", () => {
    const prepared = table("collection", "Collection");
    const slot = prepared.slots.find((row) => row.id === "fields")!;
    expect(
      libraryTemplateSourceV1(
        prepared,
        slot,
        { fields: { kind: "literal", value: { title: { type: "text", multiline: true } } } },
        { ...schema, routeLinks: [] },
      ),
    ).toMatchObject({
      ok: false,
      slot: "fields.title",
      reason:
        'field "title" has unsupported option "multiline"; remove "multiline": a text field takes only name, type, required, unique and default',
    });
  });

  test("collection-fields admits the decoder's descriptors over accepted targets", () => {
    const prepared = table("collection", "Collection");
    const slot = prepared.slots.find((row) => row.id === "fields")!;
    const fields = { kind: "literal" as const, value: notes };
    expect(
      libraryTemplateSourceV1(prepared, slot, { fields }, { ...schema, routeLinks: [] }),
    ).toEqual({ ok: true, fill: fields });
    // Every kind collection() declares; a join's back reference and a blob's capability are the save's checks.
    const kinds = {
      kind: "literal" as const,
      value: {
        meta: { type: "json", required: true, default: { a: [1, null] } },
        file: { type: "blob" },
        notes: { type: "join", collection: "people", on: "owner", hasMany: false },
      },
    };
    expect(
      libraryTemplateSourceV1(prepared, slot, { fields: kinds }, { ...schema, routeLinks: [] }),
    ).toEqual({ ok: true, fill: kinds });
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  fillTemplate,
  prepareTemplate,
  printTopLevelDecl,
  SINGLE_SOURCE_PRINT_SPECIFIERS,
  type TemplateFillValue,
  type TemplateSlotTable,
  type TemplateSpecializationLookup,
} from "@karst/nf-transform";
import {
  libraryTemplateFillsV1,
  normalizeLibraryTemplateModuleV1,
  type LibraryTemplateIdentityV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates";
import {
  checkTemplateSlotFillV1,
  lookupTemplateSlotV1,
  specializeTemplateV1,
} from "@karst/nf-transform/template/specialization";
import type { JsonValue } from "@karst/nf-core";
import { filledModuleText } from "./helpers/filled-module";

const schema: LibraryTemplateSourceFactsV1 = {
  generation: "sections",
  routeLinks: [],
  collections: {
    projects: {
      key: "projects",
      descriptors: {
        title: { type: "text", required: true },
        score: { type: "number", required: false },
        public: { type: "boolean", required: false },
        due: { type: "date", required: false },
        status: { type: "enum", required: true, values: ["open", "closed"] },
        data: { type: "json", required: false },
        file: { type: "blob", required: false },
        owner: { type: "relationship", collection: "users", required: false },
      },
    },
    tasks: {
      key: "tasks",
      descriptors: {
        project: { type: "relationship", collection: "projects", required: true },
        reviewerProject: { type: "relationship", collection: "projects", required: false },
        owner: { type: "relationship", collection: "users", required: false },
        title: { type: "text", required: true },
      },
    },
    users: { key: "users", descriptors: { name: { type: "text", required: true } } },
    comments: {
      key: "comments",
      descriptors: {
        project: { type: "relationship", collection: "projects", required: true },
        body: { type: "text", required: true },
        author: { type: "text", required: false },
        createdAt: { type: "date", required: false },
        score: { type: "number", required: false },
      },
    },
    files: {
      key: "files",
      descriptors: {
        data: { type: "json", required: true },
        file: { type: "blob", required: true },
        owner: { type: "relationship", collection: "users", required: true },
      },
    },
  },
};
const names = [
  ["RecordDetail", "record-detail"],
  ["RelatedRecordList", "related-record-list"],
  ["InlineEditField", "inline-edit-field"],
  ["RecordComments", "record-comments"],
];
const sources = names.map(([name, module]) => ({
  name: name!,
  source: normalizeLibraryTemplateModuleV1(
    `templates/${module}.tsx`,
    readFileSync(resolve(`packages/catalog/src/templates/${module}.tsx`), "utf8"),
  ),
}));
sources.push({
  name: "DetailHost",
  source: normalizeLibraryTemplateModuleV1(
    "templates/detail-host.tsx",
    `import { hole } from "karst/templates";
  export function DetailHost() {
    const selectedId: () => string | undefined = () => "first";
    return <div>{hole<JSX.Element>("detail")}</div>;
  }`,
  ),
});
const tables = new Map(
  sources.map(({ name, source }) => {
    const result = prepareTemplate(source, name, { templateOrigin: "library" });
    if (!result.ok) throw new Error(JSON.stringify(result));
    return [name, result.table] as const;
  }),
);
const identify = Object.assign(
  (table: TemplateSlotTable) => [...tables].find(([, row]) => row === table)?.[0],
  { familyParts: new Set<string>() },
) satisfies LibraryTemplateIdentityV1;
const literal = (value: string): TemplateFillValue => ({ kind: "literal", value });
const field = (value: string): TemplateFillValue => ({ kind: "field-path", path: [value] });
const scope = (name: string): TemplateFillValue => ({ kind: "scope-binding", name });
const specs = new Map(
  [...tables].map(([name, table]) => [name, specializeTemplateV1(table, schema, "sections")]),
);
const lookup: TemplateSpecializationLookup = ({ template, slot, fills }) => {
  const found = lookupTemplateSlotV1(specs.get(template.export)!, slot, fills);
  if (found === undefined) return undefined;
  if (!found.ok) return { ok: false };
  const row = found.entry;
  if (row.kind === "expression") return { ok: true, fact: { kind: "expression", type: row.type } };
  const candidates = row.kind === "field" ? row.candidates.map((row) => row.name) : row.candidates;
  return {
    ok: true,
    fact: {
      kind: "candidates",
      type: row.type,
      ...(candidates === undefined ? {} : { candidates }),
    },
  };
};
function sections(name: string, fills: Readonly<Record<string, TemplateFillValue>>) {
  return libraryTemplateFillsV1(
    tables.get("RecordDetail")!,
    {
      collection: literal("projects"),
      id: scope("selectedId"),
      sections: { kind: "child-list", items: [{ table: tables.get(name)!, fills }] },
    },
    schema,
    identify,
  );
}

test("related collections are unique and relationship-to offers only fields targeting the parent", () => {
  const spec = specs.get("RelatedRecordList")!;
  expect(lookupTemplateSlotV1(spec, "relatedCollection", { collection: "projects" })).toMatchObject(
    { ok: true, entry: { kind: "collection", candidates: ["comments", "tasks"] } },
  );
  expect(
    lookupTemplateSlotV1(spec, "parentField", {
      collection: "projects",
      relatedCollection: "tasks",
    }),
  ).toMatchObject({
    ok: true,
    entry: { candidates: [{ name: "projectId" }, { name: "reviewerProjectId" }] },
  });
  expect(
    checkTemplateSlotFillV1(spec, "parentField", "ownerId", {
      collection: "projects",
      relatedCollection: "tasks",
    }),
  ).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "parentField",
  });
  expect(lookupTemplateSlotV1(spec, "relatedCollection", { collection: "tasks" })).toMatchObject({
    ok: true,
    entry: { candidates: [] },
  });
  expect(
    libraryTemplateFillsV1(
      tables.get("RelatedRecordList")!,
      { collection: literal("tasks") },
      schema,
      identify,
    ),
  ).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "relatedCollection",
  });
});

test("RecordComments offers related collections, the parent relationship, text body, owner and author name, and date-only createdAt", () => {
  const spec = specs.get("RecordComments")!;
  const upstream = { collection: "projects", relatedCollection: "comments" };
  const names = (slot: string, fills: Readonly<Record<string, string>>) => {
    const found = lookupTemplateSlotV1(spec, slot, fills);
    if (found?.ok !== true) throw new Error(JSON.stringify(found));
    const entry = found.entry;
    return entry.kind === "field"
      ? entry.candidates.map((row) => row.name)
      : entry.kind === "collection"
        ? entry.candidates
        : undefined;
  };
  expect(names("relatedCollection", { collection: "projects" })).toEqual(["comments", "tasks"]);
  expect(names("parentField", upstream)).toEqual(["projectId"]);
  expect(names("parentField", { collection: "projects", relatedCollection: "tasks" })).toEqual([
    "projectId",
    "reviewerProjectId",
  ]);
  expect(names("bodyField", upstream)).toEqual(["author", "body"]);
  expect(names("ownerField", upstream)).toEqual(["author", "body"]);
  expect(names("authorNameField", upstream)).toEqual(["author", "body"]);
  expect(names("createdAtField", upstream)).toEqual(["createdAt"]);
  expect(checkTemplateSlotFillV1(spec, "bodyField", "score", upstream)).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "bodyField",
  });
  expect(checkTemplateSlotFillV1(spec, "createdAtField", "body", upstream)).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "createdAtField",
  });
  const fills = {
    id: scope("id"),
    relatedCollection: literal("comments"),
    parentField: field("projectId"),
    bodyField: field("body"),
  };
  expect(sections("RecordComments", { ...fills, ownerField: field("author") })).toMatchObject({
    ok: true,
  });
  expect(sections("RecordComments", { ...fills, ownerField: field("body") })).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot: "sections[0]/ownerField",
    upstream: { relatedCollection: "comments", bodyField: "body" },
  });
  // A stamp into the body overwrites the typed comment; two stamps into one field lose one.
  for (const authorNameField of ["body", "author"])
    expect(
      sections("RecordComments", {
        ...fills,
        ownerField: field("author"),
        authorNameField: field(authorNameField),
      }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "sections[0]/authorNameField",
      reason: `authorNameField names the same field as ${authorNameField === "body" ? "bodyField" : "ownerField"}; choose another field`,
    });
});

test("related list columns use the related collection's stored keys", () => {
  const related = {
    relatedCollection: literal("tasks"),
    parentField: field("projectId"),
    id: scope("id"),
  };
  const explicit = sections("RelatedRecordList", {
    ...related,
    columns: { kind: "literal", value: [{ key: "projectId", header: "Project" }] },
  });
  expect(explicit).toMatchObject({ ok: true });
  const defaults = sections("RelatedRecordList", related);
  if (!defaults.ok || defaults.fills.sections?.kind !== "child-list")
    throw new Error(JSON.stringify(defaults));
  expect(defaults.fills.sections.items[0]?.fills.columns).toMatchObject({
    kind: "literal",
    value: [
      { key: "id", header: "id" },
      { key: "projectId", header: "projectId" },
      { key: "reviewerProjectId", header: "reviewerProjectId" },
      { key: "ownerId", header: "ownerId" },
      { key: "title", header: "title" },
    ],
  });
});

test.each([
  [
    "RelatedRecordList",
    { id: scope("id"), relatedCollection: literal("tasks"), parentField: field("projectId") },
  ],
  ["InlineEditField", { id: scope("id"), record: scope("record"), field: field("status") }],
  [
    "RecordComments",
    {
      id: scope("id"),
      relatedCollection: literal("comments"),
      parentField: field("projectId"),
      bodyField: field("body"),
      ownerField: field("author"),
      createdAtField: field("createdAt"),
    },
  ],
] as const)(
  "RecordDetail provides collection and scope for a covered %s section",
  (name, fills) => {
    const completed = sections(name, fills);
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const result = fillTemplate(
      tables.get("DetailHost")!,
      {
        detail: {
          kind: "child-template",
          table: tables.get("RecordDetail")!,
          fills: completed.fills,
        },
      },
      {
        program: null,
        instanceKey: "sections",
        specialization: lookup,
        installedChecker: () => ({ ok: true }),
        modules: sources.map(({ source }) => source),
      },
    );
    expect(
      result,
      JSON.stringify(result.kind === "filled" ? result.uncovered : result),
    ).toMatchObject({ kind: "filled", covered: true });
    if (result.kind !== "filled") throw new Error(JSON.stringify(result));
    const printed = [result.declaration, ...result.declarations.map((row) => row.declaration)]
      .map((node) => printTopLevelDecl(node, SINGLE_SOURCE_PRINT_SPECIFIERS))
      .join("\n");
    expect(printed).toContain('collection: "projects"');
    // The section is filled inside the one RecordDetailView's sections attribute.
    expect(printed.match(/<RecordDetailView\b/gu)).toHaveLength(1);
    expect(printed.slice(printed.indexOf("<RecordDetailView"))).toMatch(/ sections=\{\s*<>\s*<\w/u);
    if (name === "RelatedRecordList") {
      expect(printed).toContain('collection: "tasks"');
      expect(printed).toContain('["projectId"]: { equals: id }');
      expect(printed).toContain("limit: null");
    } else if (name === "RecordComments") {
      expect(printed).toContain('collection: "comments"');
      expect(printed).toContain('["projectId"]: { equals: parent }');
      expect(printed).toContain('["body"]: body');
    } else {
      expect(printed).toContain('name: "status"');
      expect(printed).toContain('options: ["open", "closed"]');
      expect(printed).toContain('data: { ["status"]: value }');
    }
    expect(sections(name, { ...fills, collection: literal("users") })).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "sections[0]/collection",
    });
  },
);

// `colors` and `tones` are DataTable attributes, contextually typed, so their literals print bare.
test("a filled RelatedRecordList prints its colors and tones without an assertion", async () => {
  const tasks = schema.collections.tasks!;
  const staged = {
    ...schema,
    collections: {
      ...schema.collections,
      tasks: {
        ...tasks,
        descriptors: {
          ...tasks.descriptors,
          stage: { type: "enum", values: ["new", "done"], required: false },
          urgent: { type: "boolean", required: false },
        },
      },
    },
  } satisfies LibraryTemplateSourceFactsV1;
  const tones = [{ key: "urgent", value: "true", tone: "warning" }];
  const completed = libraryTemplateFillsV1(
    tables.get("RecordDetail")!,
    {
      collection: literal("projects"),
      id: scope("selectedId"),
      sections: {
        kind: "child-list",
        items: [
          {
            table: tables.get("RelatedRecordList")!,
            fills: {
              id: scope("id"),
              relatedCollection: literal("tasks"),
              parentField: field("projectId"),
              tones: { kind: "literal", value: tones },
            },
          },
        ],
      },
    },
    staged,
    identify,
  );
  if (!completed.ok) throw new Error(JSON.stringify(completed));
  const text = await filledModuleText(
    fillTemplate(
      tables.get("DetailHost")!,
      {
        detail: {
          kind: "child-template",
          table: tables.get("RecordDetail")!,
          fills: completed.fills,
        },
      },
      { program: null, instanceKey: "sections", modules: sources.map(({ source }) => source) },
    ),
  );
  expect(text).not.toContain(" as readonly");
  expect(text).toContain('colors={[{ key: "stage", value: "new", color: "blue" }');
  expect(text).toContain('tones={[{ key: "urgent", value: "true", tone: "warning" }]}');
});

describe("RelatedRecordList withCreate", () => {
  // tasks with a second required link (owner) and a second, optional link to the parent collection.
  const tasks = schema.collections.tasks!;
  const linked = {
    ...schema,
    collections: {
      ...schema.collections,
      tasks: {
        ...tasks,
        descriptors: {
          ...tasks.descriptors,
          owner: { type: "relationship", collection: "users", required: true },
        },
      },
      attachments: {
        key: "attachments",
        descriptors: {
          project: { type: "relationship", collection: "projects", required: true },
          data: { type: "json", required: true },
        },
      },
    },
  } satisfies LibraryTemplateSourceFactsV1;
  const related = {
    id: scope("id"),
    relatedCollection: literal("tasks"),
    parentField: field("projectId"),
  };
  const completed = (fills: Readonly<Record<string, TemplateFillValue>>) =>
    libraryTemplateFillsV1(
      tables.get("RecordDetail")!,
      {
        collection: literal("projects"),
        id: scope("selectedId"),
        sections: {
          kind: "child-list",
          items: [{ table: tables.get("RelatedRecordList")!, fills }],
        },
      },
      linked,
      identify,
    );
  const section = (result: ReturnType<typeof completed>) => {
    if (!result.ok || result.fills.sections?.kind !== "child-list")
      throw new Error(JSON.stringify(result));
    return result.fills.sections.items[0]!.fills;
  };
  const filled = (result: ReturnType<typeof completed>) => {
    if (!result.ok) throw new Error(JSON.stringify(result));
    return fillTemplate(
      tables.get("DetailHost")!,
      {
        detail: { kind: "child-template", table: tables.get("RecordDetail")!, fills: result.fills },
      },
      { program: null, instanceKey: "sections", modules: sources.map(({ source }) => source) },
    );
  };
  const on = { kind: "literal", value: true } as const;

  test("the default form leaves out the parent link, keeps the other links' selects and their loadOptions, and writes the link last", async () => {
    const result = completed({ ...related, withCreate: on });
    expect(section(result).createFields).toEqual({
      kind: "literal",
      value: [
        {
          name: "reviewerProjectId",
          label: "Reviewer project",
          input: "relationship",
          required: false,
          collection: "projects",
        },
        {
          name: "ownerId",
          label: "Owner",
          input: "relationship",
          required: true,
          collection: "users",
        },
        { name: "title", label: "Title", input: "text", required: true },
      ],
    });
    expect(section(result).relationshipInputs).toEqual({ kind: "literal", value: true });
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(
      fillTemplate(
        tables.get("DetailHost")!,
        {
          detail: {
            kind: "child-template",
            table: tables.get("RecordDetail")!,
            fills: result.fills,
          },
        },
        {
          program: null,
          instanceKey: "sections",
          specialization: lookup,
          installedChecker: () => ({ ok: true }),
          modules: sources.map(({ source }) => source),
        },
      ),
    ).toMatchObject({ kind: "filled", covered: true });
    const text = await filledModuleText(filled(result));
    expect(text).toContain("<CreateRecordForm");
    expect(text).not.toContain('name: "projectId"');
    expect(text).toContain("loadOptions={");
    expect(text).toContain('relationshipOptions({ collection: "tasks", field: name as never })');
    // The page's parent id is written after the form data, so a submitted projectId is replaced.
    expect(text).toMatch(/data: \{ \.\.\.data, \["projectId"\]: parent \}/u);
  });

  // The class-booking trials of 2026-11-27: a model that names the relationship `project` gives
  // parentField that name; the fill takes it as its stored key projectId.
  test("parentField takes the relationship's name as well as its stored key, with the same fills and code", async () => {
    const byKey = completed({ ...related, withCreate: on });
    const byName = completed({ ...related, parentField: field("project"), withCreate: on });
    expect(byName).toEqual(byKey);
    expect(section(byName).parentField).toEqual(field("projectId"));
    expect(await filledModuleText(filled(byName))).toBe(await filledModuleText(filled(byKey)));
  });

  test("a supplied form may leave out the required parent link but may not name it", () => {
    const fields: JsonValue[] = [
      {
        name: "ownerId",
        label: "Owner",
        input: "relationship",
        required: true,
        collection: "users",
      },
      { name: "title", label: "Title", input: "text", required: true },
    ];
    expect(
      completed({ ...related, withCreate: on, createFields: { kind: "literal", value: fields } }),
    ).toMatchObject({ ok: true });
    expect(
      completed({
        ...related,
        withCreate: on,
        createFields: {
          kind: "literal",
          value: [
            ...fields,
            {
              name: "projectId",
              label: "Project",
              input: "relationship",
              required: true,
              collection: "projects",
            },
          ],
        },
      }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "sections[0]/createFields.projectId",
    });
  });

  test("a form with no link input prints no loadOptions", async () => {
    const result = completed({
      ...related,
      withCreate: on,
      createFields: {
        kind: "literal",
        value: [
          { name: "ownerId", label: "Owner", fixed: "u1" },
          { name: "title", label: "Title", input: "text", required: true },
        ],
      },
    });
    expect(section(result).relationshipInputs).toEqual({ kind: "literal", value: false });
    const text = await filledModuleText(filled(result));
    expect(text).toContain("<CreateRecordForm");
    expect(text).not.toContain("loadOptions");
    expect(text).not.toContain("relationshipOptions");
  });

  test("without withCreate the list has no form, also over a collection no form can create", async () => {
    const result = completed(related);
    expect(section(result).createFields).toBeUndefined();
    const text = await filledModuleText(filled(result));
    expect(text).not.toContain("CreateRecordForm");
    expect(text).not.toMatch(/\bcreate\(/u);
    const attachments = { ...related, relatedCollection: literal("attachments") };
    expect(completed(attachments)).toMatchObject({ ok: true });
    expect(completed({ ...attachments, withCreate: on })).toMatchObject({
      ok: false,
      code: "KST_CREATE_ACTION_FIELD_UNFILLED",
      fields: ["data"],
    });
  });

  test("createFields refuses under an explicit withCreate false; with withCreate left out it is admitted and renders nothing", async () => {
    const createFields = {
      kind: "literal",
      value: [
        { name: "ownerId", label: "Owner", fixed: "u1" },
        { name: "title", label: "Title", input: "text", required: true },
      ],
    } as const;
    expect(
      filled(
        completed({
          ...related,
          withCreate: { kind: "literal", value: false },
          createFields,
        }),
      ),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "detail/sections[0]/createFields",
    });
    const text = await filledModuleText(filled(completed({ ...related, createFields })));
    expect(text).not.toContain("CreateRecordForm");
  });
});

test("editable-scalar excludes relationship, JSON and blobs, and refuses collections without a supported field", () => {
  const spec = specs.get("InlineEditField")!;
  expect(lookupTemplateSlotV1(spec, "field", { collection: "projects" })).toMatchObject({
    ok: true,
    entry: {
      candidates: [
        { name: "due" },
        { name: "public" },
        { name: "score" },
        { name: "status" },
        { name: "title" },
      ],
    },
  });
  expect(lookupTemplateSlotV1(spec, "field", { collection: "files" })).toMatchObject({
    ok: true,
    entry: { candidates: [] },
  });
  expect(checkTemplateSlotFillV1(spec, "field", "file", { collection: "files" })).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
  });
  expect(
    libraryTemplateFillsV1(
      tables.get("InlineEditField")!,
      { collection: literal("files") },
      schema,
      identify,
    ),
  ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED", slot: "field" });
});

test.each(["title", "score", "public", "due", "status"])(
  "inline input derives %s from the edit field mapping",
  (name) => {
    const completed = sections("InlineEditField", {
      field: field(name),
      id: scope("id"),
      record: scope("record"),
    });
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const list = completed.fills.sections;
    if (list?.kind !== "child-list") throw new Error("expected sections");
    expect(list.items[0]!.fills.input).toMatchObject({
      kind: "literal",
      value: {
        name,
        label: name[0]!.toUpperCase() + name.slice(1),
        required:
          schema.collections.projects!.descriptors[name]!.type === "enum" || name === "title",
      },
    });
  },
);

test.each([
  ["blob", ["file"]],
  ["enum-or-boolean", ["public", "status"]],
] as const)("%s filter uses exact stored field types", (filter, candidates) => {
  const source = normalizeLibraryTemplateModuleV1(
    "templates/filtered.tsx",
    `import { hole } from "karst/templates"; import { type CollectionName } from "karst/db";
    export function Filtered() { const collection = hole<CollectionName>("collection"); return <p>{hole<string>("field", { kind: "field-path", of: "collection", filter: "${filter}" })}</p>; }`,
  );
  const result = prepareTemplate(source, "Filtered", { templateOrigin: "library" });
  if (!result.ok) throw new Error(JSON.stringify(result));
  const spec = specializeTemplateV1(result.table, schema, "filters");
  const found = lookupTemplateSlotV1(spec, "field", { collection: "projects" });
  if (found?.ok !== true || found.entry.kind !== "field") throw new Error("expected fields");
  expect(found.entry.candidates.map((row) => row.name)).toEqual(candidates);
  if (filter === "blob") {
    expect(lookupTemplateSlotV1(spec, "field", { collection: "users" })).toMatchObject({
      ok: true,
      entry: { candidates: [] },
    });
    expect(checkTemplateSlotFillV1(spec, "field", "name", { collection: "users" })).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "field",
    });
  }
});

test("relationship-to requires a related-collections source that identifies the parent target", () => {
  const source = normalizeLibraryTemplateModuleV1(
    "templates/invalid-related.tsx",
    `import { hole } from "karst/templates"; import { type CollectionName } from "karst/db";
    export function InvalidRelated() { const collection = hole<CollectionName>("collection"); return <p>{hole<string>("field", { kind: "field-path", of: "collection", filter: "relationship-to" })}</p>; }`,
  );
  expect(prepareTemplate(source, "InvalidRelated", { templateOrigin: "library" })).toMatchObject({
    ok: false,
    code: "KST_TEMPLATE_PREPARATION_FAILED",
    slot: "field",
    reason: "invalid-hole",
  });
});

/**
 * Schema specialization of dependent template slots.
 * Schema facts come from real collection source through the accepted-schema typings generator;
 * slot tables come from the real normalizer and `prepareTemplate`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  emitProjectDialectDts,
  normalizeProjectModules,
  normalizeSource,
  prepareTemplate,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import { printTypeFact, type TypeFact, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { installedCheckerProjectDialectV1 } from "@karst/ts-checker";
import { generateProjectCollectionTypings } from "../../authoring/src/project-collection-typings.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import {
  createTemplateExpressionCheckerV1,
  type TemplateExpressionCheckerV1,
  type TemplateExpressionFillV1,
} from "../src/template-expression-check.js";
import {
  checkTemplateSlotFillV1,
  createCandidatesV1,
  lookupTemplateSlotV1,
  rowTypeFactV1,
  specializationCacheV1,
  specializeTemplateV1,
  templateWhereTypeTextV1,
  type TemplateSchemaFactsV1,
  type TemplateSpecializedEntryV1,
} from "@karst/nf-transform/template/specialization";
import {
  installTestDependencies,
  installTestReleasePackages,
  testProjectDependencies,
} from "./project-dependencies-fixture.js";

const SCHEMA = `import { collection } from "karst/db";
export const Users = collection("users", { name: { type: "text", required: true } });
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  priority: { type: "number" },
  owner: { type: "relationship", collection: "users" },
  meta: { type: "json" },
  tasks: { type: "join", collection: "tasks", on: "project" },
});
export const Tasks = collection("tasks", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
  due: { type: "date" },
  project: { type: "relationship", collection: "projects", required: true },
  attachment: { type: "blob", required: true },
});
export const Events = collection("events", {
  payload: { type: "json", required: true },
  at: { type: "date", required: true },
  label: { type: "text", required: true, default: "event" },
  rank: { type: "number", required: true, default: 0 },
});
`;

const SERVING = createProjectCatalogServing().servingProjection;

async function schemaOf(source: string) {
  const typings = generateProjectCollectionTypings(
    {
      files: [
        {
          path: "src/schema.tsx",
          nf: await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
          imports: [],
        },
      ],
    },
    SERVING,
  );
  return {
    facts: typings.projection.collectionFacts satisfies TemplateSchemaFactsV1,
    declarations: typings.declarations,
  };
}

const OPTIONS = {
  admitsVehicleSpecifier: () => true,
  authorImportableMembership: new Map<string, ReadonlySet<string>>([
    ["karst/db", new Set(["CollectionName", "Where", "find", "update"])],
    ["karst/catalog", new Set(["Table", "Button"])],
  ]),
};

const SET_FIELD = `import { hole } from "karst/templates";
import { type CollectionName, update } from "karst/db";
import { Button } from "karst/catalog";

export function SetField(props: { id: string; label: string }) {
  const save = async (id: string) => {
    "use server";
    await update({
      collection: hole<CollectionName>("collection"),
      id,
      data: {
        [hole<string>("field", { kind: "field-path", of: "collection", filter: "writable" })]: hole("value", { of: "field" }),
      },
    });
  };
  return <Button onClick={() => save(props.id)}>{props.label}</Button>;
}
`;

const RECORD_LIST = `import { hole } from "karst/templates";
import { type CollectionName, find } from "karst/db";
import { Table } from "karst/catalog";

export function RecordList() {
  const load = async () => {
    "use server";
    return find({ collection: hole<CollectionName>("collection") });
  };
  const keep = hole<(row: unknown, query: string) => boolean>("filter", { of: "collection" });
  return (
    <Table
      load={load}
      keep={keep}
      columns={[hole<string>("column", { kind: "field-path", of: "collection" })]}
      relation={hole<string>("relation", { kind: "field-path", of: "collection", filter: "relationship" })}
      label={hole<string>("label", { kind: "field-path", of: "relation" })}
      heading={hole<string>("heading")}
    />
  );
}
`;

const SCOPED_READ = `import { hole } from "karst/templates";
import { type CollectionName, type Where, find } from "karst/db";
export function ScopedRead() {
  const load = async () => {
    "use server";
    return find({ collection: hole<CollectionName>("collection"),
      where: hole<Where<CollectionName>>("where", { of: "collection", from: "where" }) ?? {} });
  };
  return <div>{load()}</div>;
}
`;

async function tableOf(source: string, name: string): Promise<TemplateSlotTable> {
  const project = await normalizeProjectModules([{ path: "app/template.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...OPTIONS,
  });
  const result = prepareTemplate(project.files[0]!, name, { templateOrigin: "library" });
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.table;
}

const string = { kind: "string" } as const;
const number = { kind: "number" } as const;
const nullable = (inner: TypeFact): TypeFact => ({ kind: "nullable", inner });

function entry(found: ReturnType<typeof lookupTemplateSlotV1>): TemplateSpecializedEntryV1 {
  if (found === undefined || !found.ok)
    throw new Error(`expected an entry, got ${JSON.stringify(found)}`);
  return found.entry;
}

let schema: Awaited<ReturnType<typeof schemaOf>>;
let setField: TemplateSlotTable;
let recordList: TemplateSlotTable;
let scopedRead: TemplateSlotTable;

beforeAll(async () => {
  schema = await schemaOf(SCHEMA);
  setField = await tableOf(SET_FIELD, "SetField");
  recordList = await tableOf(RECORD_LIST, "RecordList");
  scopedRead = await tableOf(SCOPED_READ, "ScopedRead");
});

describe("row and value facts", () => {
  test("a row is StoredResult: id, nullable application columns, relationship ids, no joins", () => {
    expect(rowTypeFactV1(schema.facts.collections.projects!)).toEqual({
      kind: "object",
      members: {
        id: string,
        meta: { kind: "opaque", text: 'import("karst/db").StoredResult<"projects">["meta"]' },
        ownerId: nullable(string),
        priority: nullable(number),
        status: nullable({ kind: "literal-union", values: ["active", "archived"] }),
        title: nullable(string),
      },
    });
    expect(rowTypeFactV1(schema.facts.collections.tasks!).members).toEqual({
      id: string,
      attachment: {
        kind: "opaque",
        text: 'import("karst/db").StoredResult<"tasks">["attachment"]',
      },
      done: nullable({ kind: "boolean" }),
      due: nullable({ kind: "date" }),
      projectId: nullable(string),
      title: nullable(string),
    });
  });
});

describe("specialization", () => {
  test("the collection slot lists the accepted schema's collections, sorted", () => {
    const specialization = specializeTemplateV1(setField, schema.facts, "basis-1");
    expect(entry(lookupTemplateSlotV1(specialization, "collection", {}))).toEqual({
      kind: "collection",
      candidates: ["events", "projects", "tasks", "users"],
      type: { kind: "literal-union", values: ["events", "projects", "tasks", "users"] },
    });
    expect(checkTemplateSlotFillV1(specialization, "collection", "nope", {})).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "collection",
      upstream: {},
    });
  });

  test("projects offers only its writable fields; a value slot's field excludes blob", () => {
    const specialization = specializeTemplateV1(setField, schema.facts, "basis-1");
    const projects = entry(
      lookupTemplateSlotV1(specialization, "field", { collection: "projects" }),
    );
    expect(projects).toMatchObject({
      kind: "field",
      collection: "projects",
      type: { kind: "literal-union", values: ["meta", "ownerId", "priority", "status", "title"] },
    });
    expect(
      projects.kind === "field" && projects.candidates.find((row) => row.name === "ownerId"),
    ).toEqual({
      name: "ownerId",
      type: nullable(string),
      target: "users",
    });
    const tasks = entry(lookupTemplateSlotV1(specialization, "field", { collection: "tasks" }));
    expect(tasks.type).toEqual({
      kind: "literal-union",
      values: ["done", "due", "projectId", "title"],
    });
  });

  test.each([
    ["text", "projects", ["title"]],
    ["number", "projects", ["priority"]],
    ["boolean", "tasks", ["done"]],
    ["date", "tasks", ["due"]],
    ["enum", "projects", ["status"]],
  ] as const)(
    "%s filter offers only authored fields of that descriptor type",
    async (filter, collection, candidates) => {
      const source = SET_FIELD.replace('filter: "writable"', `filter: "${filter}"`);
      const table = await tableOf(source, "SetField");
      expect(table.slots.find((slot) => slot.id === "field")?.filter).toBe(filter);
      const specialization = specializeTemplateV1(table, schema.facts, "basis-1");
      const field = entry(lookupTemplateSlotV1(specialization, "field", { collection }));
      expect(field.kind === "field" && field.candidates.map((row) => row.name)).toEqual(candidates);
      // System keys and relationship ids retain their row types but have no matching descriptor.
      for (const excluded of ["id", "ownerId", "projectId"]) {
        expect(
          checkTemplateSlotFillV1(specialization, "field", excluded, { collection }),
        ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" });
      }
      const empty = entry(lookupTemplateSlotV1(specialization, "field", { collection: "users" }));
      if (filter !== "text")
        expect(empty).toMatchObject({ candidates: [], type: { kind: "opaque", text: "never" } });
    },
  );

  test("status offers only its enum values; value facts follow PatchData", () => {
    const specialization = specializeTemplateV1(setField, schema.facts, "basis-1");
    const value = (collection: string, field: string) =>
      entry(lookupTemplateSlotV1(specialization, "value", { collection, field }));
    expect(value("projects", "status")).toEqual({
      kind: "value",
      collection: "projects",
      field: "status",
      candidates: ["active", "archived"],
      type: { kind: "literal-union", values: ["active", "archived"] },
    });
    expect(
      checkTemplateSlotFillV1(specialization, "value", "deleted", {
        collection: "projects",
        field: "status",
      }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "value",
      upstream: { collection: "projects", field: "status" },
    });
    expect(value("projects", "title").type).toEqual(string);
    expect(value("projects", "priority").type).toEqual(nullable(number));
    expect(value("projects", "ownerId").type).toEqual(nullable(string));
    expect(value("projects", "meta").type).toEqual({
      kind: "opaque",
      text: 'Exclude<import("karst/db").PatchData<"projects">["meta"], undefined>',
    });
    expect(value("tasks", "done").type).toEqual(nullable({ kind: "boolean" }));
    expect(value("tasks", "due").type).toEqual(nullable({ kind: "date" }));
    expect(value("tasks", "projectId").type).toEqual(string);
  });

  test("tasks + status refuses with the combination code naming slot and upstream", () => {
    const specialization = specializeTemplateV1(setField, schema.facts, "basis-1");
    const refused = checkTemplateSlotFillV1(specialization, "field", "status", {
      collection: "tasks",
    });
    expect(refused).toEqual({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "field",
      upstream: { collection: "tasks" },
      repair: {
        id: "fix-template-fill",
        params: { slot: "field", upstream: { collection: "tasks" } },
      },
    });
    expect(
      lookupTemplateSlotV1(specialization, "value", { collection: "tasks", field: "status" }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "value",
      upstream: { collection: "tasks", field: "status" },
    });
    expect(
      lookupTemplateSlotV1(specialization, "value", { collection: "tasks", field: "attachment" }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    });
  });

  test("record list: any-filter columns, relationship fields with targets, labels of the target, row-typed filter", () => {
    const specialization = specializeTemplateV1(recordList, schema.facts, "basis-1");
    expect([...specialization.slots.keys()]).toEqual([
      "collection",
      "filter",
      "column",
      "relation",
      "label",
    ]);
    expect(lookupTemplateSlotV1(specialization, "heading", {})).toBeUndefined();
    expect(
      entry(lookupTemplateSlotV1(specialization, "column", { collection: "tasks" })).type,
    ).toEqual({
      kind: "literal-union",
      values: ["attachment", "done", "due", "id", "projectId", "title"],
    });
    const relation = entry(
      lookupTemplateSlotV1(specialization, "relation", { collection: "tasks" }),
    );
    expect(relation.kind === "field" && relation.candidates).toEqual([
      { name: "projectId", type: nullable(string), target: "projects" },
    ]);
    expect(
      entry(
        lookupTemplateSlotV1(specialization, "label", {
          collection: "tasks",
          relation: "projectId",
        }),
      ),
    ).toMatchObject({ kind: "field", collection: "projects" });
    expect(lookupTemplateSlotV1(specialization, "relation", { collection: "users" })).toMatchObject(
      {
        ok: true,
        entry: { candidates: [], type: { kind: "opaque", text: "never" } },
      },
    );
    expect(
      entry(lookupTemplateSlotV1(specialization, "filter", { collection: "projects" })),
    ).toEqual({
      kind: "expression",
      collection: "projects",
      type: {
        params: [
          { name: "row", type: rowTypeFactV1(schema.facts.collections.projects!) },
          { name: "query", type: string },
        ],
        result: { kind: "boolean" },
      },
    });
  });

  test("a sourced where literal specializes to the selected collection's Where type", () => {
    const specialization = specializeTemplateV1(scopedRead, schema.facts, "basis-1");
    expect([...specialization.slots.keys()]).toEqual(["collection", "where"]);
    expect(specialization.slots.get("where")?.upstream).toEqual(["collection"]);
    expect(
      entry(lookupTemplateSlotV1(specialization, "where", { collection: "projects" })),
    ).toEqual({
      kind: "literal",
      collection: "projects",
      type: { kind: "opaque", text: 'import("karst/db").Where<"projects">' },
    });
    expect(lookupTemplateSlotV1(specialization, "where", { collection: "missing" })).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "where",
      upstream: { collection: "missing" },
    });
  });

  test("where discovery prints the checked JSON subset with schema fields and recursive groups", () => {
    const projects = templateWhereTypeTextV1(schema.facts.collections.projects!);
    expect(projects).toContain("type Where = { and?: readonly Where[]; or?: readonly Where[]");
    expect(projects).toContain('"status"?: { equals?: "active" | "archived" | null');
    expect(projects).toContain("greater_than_equal?: number");
    expect(projects).toContain("contains?: string");
    expect(projects).toContain("equals?: string | null");
    // A field with an earlier field's operators names that field; each shape prints once.
    expect(projects).toMatch(/"ownerId"\?: (\{ equals\?: string \| null|Where\["\w+"\])/u);
    expect(projects.match(/contains\?: string/gu)).toHaveLength(1);
    expect(projects).not.toContain('"tasks"');
    const tasks = templateWhereTypeTextV1(schema.facts.collections.tasks!);
    expect(tasks.match(/\{ exists\?: boolean \}/gu)).toHaveLength(1);
    expect(tasks).toContain('"attachment"?: { exists?: boolean }');
    // A date also takes a window of whole days from today or calendar months from this one.
    expect(tasks).toContain(
      '"due"?: { exists?: boolean; days?: { from?: number; to?: number }; months?: { from?: number; to?: number } }',
    );
  });

  test("the cache computes lazily once per table, generation and basis, and recomputes on a schema change", async () => {
    const cache = specializationCacheV1();
    const first = cache.get(setField, schema.facts, "basis-1");
    expect(cache.get(setField, schema.facts, "basis-1")).toBe(first);
    expect(cache.get(setField, schema.facts, "basis-2")).not.toBe(first);

    const changed = await schemaOf(
      SCHEMA.replace('due: { type: "date" },', 'due: { type: "date" }, notes: { type: "text" },'),
    );
    expect(changed.facts.generation).not.toBe(schema.facts.generation);
    const recomputed = cache.get(setField, changed.facts, "basis-2");
    expect(recomputed.generation).toBe(changed.facts.generation);
    expect(entry(lookupTemplateSlotV1(recomputed, "field", { collection: "tasks" })).type).toEqual({
      kind: "literal-union",
      values: ["done", "due", "notes", "projectId", "title"],
    });
    expect(cache.get(setField, changed.facts, "basis-2")).toBe(recomputed);
  });
});

describe("create availability", () => {
  test("projects: required fields with inputs, optional fields with inputs, optional json omitted, in declaration order", () => {
    expect(createCandidatesV1(schema.facts.collections.projects!)).toEqual({
      collection: "projects",
      fields: [
        { field: "title", required: true, input: { kind: "text" }, value: string },
        // No declared colors: the values take palette hues by position.
        {
          field: "status",
          required: true,
          input: {
            kind: "enum",
            values: ["active", "archived"],
            colors: [
              { value: "active", color: "blue" },
              { value: "archived", color: "green" },
            ],
          },
          value: { kind: "literal-union", values: ["active", "archived"] },
        },
        { field: "priority", required: false, input: { kind: "number" }, value: nullable(number) },
        {
          field: "ownerId",
          required: false,
          input: { kind: "relationship", target: "users" },
          value: nullable(string),
        },
      ],
    });
  });

  test("a date with stampWhen is never asked for: every write sets it", () => {
    const tickets = createCandidatesV1({
      key: "tickets",
      descriptors: {
        status: { type: "enum", values: ["Open", "Resolved"], required: true },
        dueAt: { type: "date", required: false },
        resolvedAt: { type: "date", required: false, stampWhen: { status: "Resolved" } },
        createdAt: { type: "date", required: false, stampWhen: "create" },
      },
    } as Parameters<typeof createCandidatesV1>[0]);
    expect(tickets.fields.map((row) => row.field)).toEqual(["status", "dueAt"]);
  });

  test("a blob field is a candidate with its file input, required when the field is", () => {
    expect(
      createCandidatesV1(schema.facts.collections.tasks!).fields.find(
        (row) => row.field === "attachment",
      ),
    ).toEqual({
      field: "attachment",
      required: true,
      input: { kind: "file" },
      value: {
        kind: "opaque",
        text: 'Exclude<import("karst/db").CreateData<"tasks">["attachment"], undefined>',
      },
    });
  });

  test("required json takes a fill-time literal; defaulted fields with inputs are optional", () => {
    const events = createCandidatesV1(schema.facts.collections.events!);
    expect(events.fields.map((row) => [row.field, row.required, row.input.kind])).toEqual([
      ["payload", true, "literal"],
      ["at", true, "date"],
      ["label", false, "text"],
      ["rank", false, "number"],
    ]);
    const tasksWithoutBlob = createCandidatesV1({
      key: "tasks",
      descriptors: Object.fromEntries(
        Object.entries(schema.facts.collections.tasks!.descriptors).filter(
          ([key]) => key !== "attachment",
        ),
      ),
    });
    expect(tasksWithoutBlob.fields).toEqual([
      { field: "title", required: true, input: { kind: "text" }, value: string },
      {
        field: "done",
        required: false,
        input: { kind: "boolean" },
        value: nullable({ kind: "boolean" }),
      },
      { field: "due", required: false, input: { kind: "date" }, value: nullable({ kind: "date" }) },
      {
        field: "projectId",
        required: true,
        input: { kind: "relationship", target: "projects" },
        value: string,
      },
    ]);
  });
});

/**
 * The grammar checker trusts these facts, so each must equal what TypeScript infers for the
 * `karst/db` type it mirrors. Equality is checked as mutual assignability through the installed checker,
 * with the project's generated collection registry as the snippet prelude.
 */
describe("facts agree with karst/db through the checker", () => {
  let root: string;
  let checker: TemplateExpressionCheckerV1;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-template-specialization-"));
    await installTestReleasePackages(root);
    await installTestDependencies(root);
    const dialect = installedCheckerProjectDialectV1(emitProjectDialectDts(SERVING));
    const launch = installedTypeCheckerAuthority(
      await testProjectDependencies(root),
      false,
      dialect,
      "tsrs",
    );
    checker = createTemplateExpressionCheckerV1(launch, { checker: "tsrs" });
  }, 60_000);

  afterAll(async () => {
    await checker?.close();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  /**
   * The global registry part of the generated declarations (module augmentations stay out). The
   * snippet is a module, so the registry merges through `declare global`, as `karst/db` declares it.
   */
  const prelude = (): string =>
    `export {};\ndeclare global {\n${schema.declarations.slice(0, schema.declarations.indexOf("declare module"))}}\n`;
  const opaque = (text: string): TypeFact => ({ kind: "opaque", text });
  /** `from` assigned to `to`: binding `v: from`, slot result `to`, fill `v`. */
  const assign = (label: string, from: TypeFact, to: TypeFact): TemplateExpressionFillV1 => ({
    slot: label,
    source: "v",
    scope: [{ name: "v", type: from }],
    slotType: { params: [], result: to },
  });
  const both = (label: string, fact: TypeFact, text: string): TemplateExpressionFillV1[] => [
    assign(`${label} fact<-ts`, opaque(text), fact),
    assign(`${label} ts<-fact`, fact, opaque(text)),
  ];

  test("row facts, value facts and create facts are mutually assignable with StoredResult, PatchData and CreateData", async () => {
    const fills: TemplateExpressionFillV1[] = [];
    const setFieldSpec = specializeTemplateV1(setField, schema.facts, "basis-1");
    for (const name of ["projects", "tasks", "events", "users"]) {
      const collection = schema.facts.collections[name]!;
      fills.push(
        ...both(
          `row ${name}`,
          rowTypeFactV1(collection),
          `import("karst/db").StoredResult<"${name}">`,
        ),
      );
      const fields = entry(lookupTemplateSlotV1(setFieldSpec, "field", { collection: name }));
      for (const field of fields.kind === "field" ? fields.candidates : []) {
        const value = entry(
          lookupTemplateSlotV1(setFieldSpec, "value", { collection: name, field: field.name }),
        );
        fills.push(
          ...both(
            `patch ${name}.${field.name}`,
            value.type as TypeFact,
            `Exclude<import("karst/db").PatchData<"${name}">["${field.name}"], undefined>`,
          ),
        );
      }
      const create = createCandidatesV1(collection);
      for (const field of create.fields) {
        fills.push(
          ...both(
            `create ${name}.${field.field}`,
            field.value,
            `Exclude<import("karst/db").CreateData<"${name}">["${field.field}"], undefined>`,
          ),
        );
      }
    }
    // The method detects a wrong fact: a non-null optional column is not a StoredResult member.
    const wrong = rowTypeFactV1(schema.facts.collections.projects!);
    const wrongRow: TypeFact = { kind: "object", members: { ...wrong.members, priority: number } };
    fills.push(
      assign("wrong row", opaque('import("karst/db").StoredResult<"projects">'), wrongRow),
    );

    const outcome = await checker.check({ prelude: prelude(), fills });
    expect(outcome.kind, JSON.stringify(outcome)).toBe("checked");
    if (outcome.kind !== "checked") return;
    const failed = outcome.results.flatMap((result, index) =>
      result.ok
        ? []
        : [
            {
              slot: fills[index]!.slot,
              to: printTypeFact(fills[index]!.slotType.result),
              diagnostics: result.diagnostics.map((row) => row.message),
            },
          ],
    );
    expect(
      failed.map((row) => row.slot),
      JSON.stringify(failed, null, 2),
    ).toEqual(["wrong row"]);
    expect(fills.length).toBeGreaterThan(40);
  }, 120_000);
  test("specialized where literals receive checker verdicts for the chosen schema", async () => {
    const specialization = specializeTemplateV1(scopedRead, schema.facts, "basis-1");
    const cases = [
      [
        "projects",
        '{ status: { in: ["active", "archived"] }, priority: { greater_than_equal: 3 }, ownerId: { exists: true } }',
        true,
      ],
      ["tasks", "{ and: [{ done: { equals: false } }, { due: { exists: true } }] }", true],
      ["projects", '{ status: { equals: "deleted" } }', false],
      ["tasks", '{ status: { equals: "active" } }', false],
      ["projects", '{ priority: { equals: "high" } }', false],
    ] as const;
    const fills = cases.map(([collection, source], index): TemplateExpressionFillV1 => ({
      slot: `where ${index}`,
      source,
      scope: [],
      slotType: {
        params: [],
        result: entry(lookupTemplateSlotV1(specialization, "where", { collection }))
          .type as TypeFact,
      },
    }));
    const outcome = await checker.check({ prelude: prelude(), fills });
    expect(outcome.kind, JSON.stringify(outcome)).toBe("checked");
    if (outcome.kind !== "checked") return;
    expect(
      outcome.results.map((result) => result.ok),
      JSON.stringify(outcome),
    ).toEqual(cases.map((row) => row[2]));
  }, 120_000);
});

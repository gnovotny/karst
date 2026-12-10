/**
 * `karst/templates` library templates on the host: basis-checked loading of the build-prepared tables, filling them without normalizing the
 * template, schema specialization of each template, create plans from `createCandidatesV1`, and
 * source-authored action text. The generator's own freshness check is
 * `scripts/gen-template-tables.test.mjs`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  fillTemplate,
  normalizeSource,
  prepareTemplate,
  printTopLevelDecl,
  type FilledTemplate,
  type TemplateFillResult,
  type TemplateCheckerQuery,
  type TemplateFillValue,
  type TemplateSlotTable,
  type TemplateSpecializationLookup,
} from "@karst/nf-transform";
import type { JsonValue } from "@karst/nf-core";
import { observeSourceParsing } from "../../nf-transform/src/source-parse-observer.js";
import { generateProjectCollectionTypings } from "../../authoring/src/project-collection-typings.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import {
  LIBRARY_TEMPLATE_FORMAT_V1,
  LIBRARY_TEMPLATE_NORMALIZATION_V1,
  libraryCreateFieldsV1,
  libraryEditFieldsV1,
  libraryTemplateFillsV1,
  libraryTemplateTableJsonV1,
  libraryTemplateIdentityV1,
  loadLibraryTemplatesV1,
  normalizeLibraryTemplateModuleV1,
  templateSlotParentScopeV1,
  type LibraryTemplateRecordV1,
  type LibraryTemplateSourceFactsV1,
  type LibraryTemplatesV1,
} from "../src/library-templates.js";
import {
  lookupTemplateSlotV1,
  specializeTemplateV1,
  type TemplateSpecializationV1,
  type TemplateSpecializedEntryV1,
} from "@karst/nf-transform/template/specialization";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { filledModuleText } from "./helpers/filled-module.js";
import { acceptedSourceAuthorImportableMembership } from "../../authoring/src/accepted-source-membership.js";
import { deriveProject } from "../../authoring/src/project-derive.js";

/** Every module-level normalization outside `project.ts` itself, with the paths it normalized. */
const normalized = vi.hoisted(() => ({ paths: [] as string[][] }));
vi.mock("../../nf-transform/src/project.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../nf-transform/src/project.ts")>();
  type Files = Parameters<typeof actual.normalizeProjectModulesSync>[0];
  return {
    ...actual,
    normalizeProjectModulesSync: (files: Files, ...rest: unknown[]) => {
      normalized.paths.push(files.map((file) => file.path));
      return (actual.normalizeProjectModulesSync as (...args: unknown[]) => unknown)(
        files,
        ...rest,
      );
    },
    normalizeProjectModules: (files: Files, ...rest: unknown[]) => {
      normalized.paths.push(files.map((file) => file.path));
      return (actual.normalizeProjectModules as (...args: unknown[]) => unknown)(files, ...rest);
    },
  };
});

const SCHEMA = `import { collection } from "karst/db";
export const Users = collection("users", { name: { type: "text", required: true } });
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  priority: { type: "number" },
  owner: { type: "relationship", collection: "users" },
  meta: { type: "json" },
  tasks: { type: "join", collection: "tasks", on: "project" },
}, { title: "title" });
export const Tasks = collection("tasks", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
  due: { type: "date" },
  project: { type: "relationship", collection: "projects", required: true },
  attachment: { type: "blob" },
});
export const Events = collection("events", {
  payload: { type: "json", required: true },
  at: { type: "date", required: true },
  label: { type: "text", required: true, default: "event" },
});
`;

const SHIPPED = libraryTemplateRecords() as readonly LibraryTemplateRecordV1[];

let schema: LibraryTemplateSourceFactsV1;
let loaded: LibraryTemplatesV1;
let loadParses = 0;

beforeAll(async () => {
  const typings = generateProjectCollectionTypings(
    {
      files: [
        {
          path: "src/schema.tsx",
          nf: await normalizeSource(SCHEMA, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
          imports: [],
        },
      ],
    },
    createProjectCatalogServing().servingProjection,
  );
  schema = { ...typings.projection.collectionFacts, routeLinks: [] };
  normalized.paths.length = 0;
  loaded = observeSourceParsing(
    () => {
      loadParses += 1;
    },
    () => loadLibraryTemplatesV1(SHIPPED),
  );
});

afterEach(() => {
  normalized.paths.length = 0;
});

const table = (name: string): TemplateSlotTable => loaded.templates.get(name)!.table;

function entry(
  spec: TemplateSpecializationV1,
  slot: string,
  fills: Record<string, string>,
): TemplateSpecializedEntryV1 {
  const found = lookupTemplateSlotV1(spec, slot, fills);
  if (found === undefined || !found.ok)
    throw new Error(`expected an entry for ${slot}, got ${JSON.stringify(found)}`);
  return found.entry;
}

/** The fill lookup over per-template specializations (the program service owns the real adapter). */
function specializationLookup(): TemplateSpecializationLookup {
  const specs = new Map<string, TemplateSpecializationV1>();
  return ({ template, slot, fills }) => {
    let spec = specs.get(template.export);
    if (spec === undefined) {
      spec = specializeTemplateV1(table(template.export), schema, "basis-1");
      specs.set(template.export, spec);
    }
    const found = lookupTemplateSlotV1(spec, slot, fills);
    if (found === undefined) return undefined;
    if (!found.ok) return { ok: false };
    const row = found.entry;
    if (row.kind === "expression")
      return { ok: true, fact: { kind: "expression", type: row.type } };
    const candidates =
      row.kind === "collection"
        ? row.candidates
        : row.kind === "field"
          ? row.candidates.map((candidate) => candidate.name)
          : row.candidates;
    return {
      ok: true,
      fact: {
        kind: "candidates",
        ...(candidates === undefined ? {} : { candidates }),
        type: row.type,
      },
    };
  };
}

const literal = (value: JsonValue): TemplateFillValue => ({ kind: "literal", value });
const field = (name: string): TemplateFillValue => ({ kind: "field-path", path: [name] });
const scope = (name: string): TemplateFillValue => ({ kind: "scope-binding", name });

/** CreateRecordAction fills from generic schema facts; `links` adds the picker entries the form takes. */
function createPlan(
  collection: Parameters<typeof libraryCreateFieldsV1>[0],
  options: { literals?: Readonly<Record<string, JsonValue>>; links?: boolean } = {},
) {
  const plan = libraryCreateFieldsV1(collection, options);
  if (!plan.ok) return plan;
  const fills: Record<string, TemplateFillValue> = {
    collection: literal(collection.key),
    fields: literal(plan.fields),
  };
  return { ok: true as const, template: "CreateRecordAction", fills };
}

const withoutBlob = (): Parameters<typeof createPlan>[0] => ({
  key: "tasks",
  descriptors: Object.fromEntries(
    Object.entries(schema.collections.tasks!.descriptors).filter(([key]) => key !== "attachment"),
  ),
});

/** Caller fills of a record list over `collection`. */
function listFills(
  collection: string,
  children: Record<string, TemplateFillValue>,
): Record<string, TemplateFillValue> {
  return {
    collection: literal(collection),
    titleField: field("title"),
    detailField: field(collection === "projects" ? "status" : "done"),
    sortField: field("title"),
    sortDescending: literal(false),
    presentation: literal("table"),
    ...children,
  };
}

const child = (
  name: string,
  fills: Record<string, TemplateFillValue>,
  tableOf = table,
): TemplateFillValue => ({
  kind: "child-list",
  items: [{ table: tableOf(name), fills: { rowId: scope("rowId"), ...fills } }],
});
const toolbar = (name: string, fills: Record<string, TemplateFillValue>): TemplateFillValue => ({
  kind: "child-list",
  items: [{ table: table(name), fills }],
});

/** Host composition, then the fill. */
function composed(
  collection: string,
  children: Record<string, TemplateFillValue>,
  instanceKey = "a",
) {
  const fills = libraryTemplateFillsV1(
    table("RecordList"),
    listFills(collection, children),
    schema,
    libraryTemplateIdentityV1(loaded),
  );
  if (!fills.ok) throw new Error(`expected composed fills, got ${JSON.stringify(fills)}`);
  return {
    fills: fills.fills,
    result: fillTemplate(table("RecordList"), fills.fills, {
      program: null,
      instanceKey,
      specialization: specializationLookup(),
    }),
  };
}

function filled(result: TemplateFillResult): FilledTemplate {
  if (result.kind !== "filled") throw new Error(`expected a fill, got ${JSON.stringify(result)}`);
  return result;
}

const childFills = (
  fills: Readonly<Record<string, TemplateFillValue>>,
  slot: string,
): Readonly<Record<string, TemplateFillValue>> =>
  (fills[slot] as Extract<TemplateFillValue, { kind: "child-list" }>).items[0]!.fills;

/** The table JSON's definition, as first written: entries filtered, sorted and joined. */
function referenceTableJson(value: unknown, at = "table"): string {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0))
      throw new Error(`${at}: number is not canonical JSON`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value))
    return `[${value.map((item, index) => referenceTableJson(item, `${at}[${index}]`)).join(",")}]`;
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, member]) => member !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, member]) => `${JSON.stringify(key)}:${referenceTableJson(member, `${at}.${key}`)}`).join(",")}}`;
  }
  throw new Error(`${at}: ${typeof value} is not JSON`);
}

describe("library template table JSON", () => {
  test("writes the reference text for every shipped table and refuses at the same location", () => {
    for (const record of SHIPPED)
      expect(libraryTemplateTableJsonV1(record.table)).toBe(referenceTableJson(record.table));
    const odd = {
      b: [1, { z: null, a: undefined, "": "e" }],
      A: true,
      "10": 2,
      "9": "x",
      'a"b': 1,
      "\u00e9": 2,
      ...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`k${19 - index}`, index])),
    };
    expect(libraryTemplateTableJsonV1(odd)).toBe(referenceTableJson(odd));
    // A hole is no JSON (the first spelling wrote `[1,,3]`).
    // eslint-disable-next-line no-sparse-arrays
    expect(() => libraryTemplateTableJsonV1([1, , 3])).toThrow(
      new Error("table[1]: undefined is not JSON"),
    );
    for (const bad of [
      { a: [1, { b: Number.NaN }] },
      { a: [{ c: -0 }] },
      { list: [0, [1, () => 1]] },
      { at: new Date(0) },
    ])
      expect(() => libraryTemplateTableJsonV1(bad)).toThrow(
        (() => {
          try {
            referenceTableJson(bad);
          } catch (error) {
            return new Error((error as Error).message);
          }
          throw new Error("the reference accepted a value");
        })(),
      );
  });
});

describe("loading the shipped tables", () => {
  test("the shipped records parse on the first read only, and the read is counted", async () => {
    vi.resetModules();
    const parsed: number[] = [];
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    sink.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "catalog.template-records.parsed") parsed.push(amount);
      },
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const fresh = await import("@karst/catalog/template-tables");
      expect(parsed).toEqual([]);
      const first = fresh.libraryTemplateRecords();
      expect(parsed).toEqual([1]);
      expect(fresh.libraryTemplateRecords()).toBe(first);
      expect(parsed).toEqual([1]);
    } finally {
      delete sink.__karstWorkSinkV1;
    }
  });

  test("every template loads with the host basis and no normalization or parsing", () => {
    expect([...loaded.templates.keys()].sort()).toEqual(
      SHIPPED.map((record) => record.export).sort(),
    );
    expect(loaded.diagnostics).toEqual([]);
    expect(loadParses).toBe(0);
    for (const record of SHIPPED) {
      expect(record.basis).toMatchObject({
        format: LIBRARY_TEMPLATE_FORMAT_V1,
        normalization: LIBRARY_TEMPLATE_NORMALIZATION_V1,
      });
      const admitted = loaded.templates.get(record.export)!.table;
      expect(admitted.template).toMatchObject({ module: record.module, export: record.export });
      // The shipped table itself: the service holds one copy of each.
      expect(admitted).toBe(record.table);
      expect(Object.isFrozen(admitted.nf)).toBe(true);
    }
  });

  test("a basis or table mismatch excludes only that template with KST_TEMPLATE_BASIS_MISMATCH", () => {
    const [first, second, third, fourth, fifth, sixth] = SHIPPED;
    const result = loadLibraryTemplatesV1([
      {
        ...first!,
        basis: { ...first!.basis, normalization: "library-template-normalization/0" },
      },
      { ...second!, basis: { ...second!.basis, format: "library-template-table/0" } },
      { ...third!, table: { ...(third!.table as object), slots: [] } },
      // A record whose (genuine) table names another template.
      { ...fourth!, table: fifth!.table, basis: fifth!.basis },
      fifth!,
      // A second record for an export already loaded.
      { ...fifth! },
      // A stub flag outside the hash, on a template module.
      { ...sixth!, stub: true },
    ]);
    expect([...result.templates.keys()]).toEqual([fifth!.export]);
    const reasons = (path: string, reason: string) => [
      "KST_TEMPLATE_BASIS_MISMATCH",
      "system",
      { id: "report-system-fault", params: { stage: "basis", path, reason } },
    ];
    expect(result.diagnostics.map((row) => [row.code, row.fault, row.repair])).toEqual([
      reasons(first!.module, "normalization-mismatch"),
      reasons(second!.module, "format-mismatch"),
      reasons(third!.module, "table-hash-mismatch"),
      reasons(fourth!.module, "table-hash-mismatch"),
      reasons(fifth!.module, "duplicate-export"),
      reasons(sixth!.module, "table-hash-mismatch"),
    ]);
  });

  test("idle pre-admission admits each record once; a later load of any served subset equals a cold load", async () => {
    const admissions: number[] = [];
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    sink.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "project-service.library-template-admissions") admissions.push(amount);
      },
      span: () => undefined,
      mark: () => undefined,
    };
    // A posture's served records are a fresh filtered array on every read.
    const subset = SHIPPED.filter((_, index) => index % 2 === 0);
    const summary = (result: LibraryTemplatesV1) => ({
      templates: [...result.templates].map(([name, template]) => [
        name,
        template.module,
        template.version,
        libraryTemplateTableJsonV1(template.table),
      ]),
      diagnostics: result.diagnostics,
    });
    try {
      vi.resetModules();
      const warm = await import("../src/library-templates.js");
      // `pace` runs before each record; a rejection (the session closing) stops the pre-admission.
      let paces = 0;
      const stop = new Error("closing");
      await expect(
        warm.preadmitLibraryTemplatesV1(SHIPPED, async () => {
          if (++paces === 3) throw stop;
        }),
      ).rejects.toBe(stop);
      expect(admissions.length).toBe(2);
      await warm.preadmitLibraryTemplatesV1(SHIPPED, async () => {});
      expect(admissions.length).toBe(SHIPPED.length);
      const warmSubset = warm.loadLibraryTemplatesV1(subset);
      const warmAll = warm.loadLibraryTemplatesV1(SHIPPED);
      expect(admissions.length).toBe(SHIPPED.length);
      // Both loads share each record's one admitted table.
      for (const [name, template] of warmSubset.templates)
        expect(warmAll.templates.get(name)!.table).toBe(template.table);

      vi.resetModules();
      const cold = await import("../src/library-templates.js");
      const coldSubset = cold.loadLibraryTemplatesV1(subset);
      expect(admissions.length).toBe(SHIPPED.length + subset.length);
      expect(summary(warmSubset)).toEqual(summary(coldSubset));
      expect(summary(warmAll)).toEqual(summary(cold.loadLibraryTemplatesV1(SHIPPED)));
    } finally {
      delete sink.__karstWorkSinkV1;
    }
  });
});

describe("filling loaded tables through host composition", () => {
  test("a record list with a remove action fills without normalizing a template; source owns text and the parent provides collection", () => {
    const { fills, result } = composed("projects", { rowActions: child("RemoveRecordAction", {}) });
    expect(childFills(fills, "rowActions")).toMatchObject({
      collection: literal("projects"),
    });
    const done = filled(result);
    expect(normalized.paths.length).toBe(0);
    expect(normalized.paths.flat().filter((path) => path.startsWith("templates/"))).toEqual([]);
    expect(done.combination).toBe("checked");
    // Admitted tables are registered: no slot needs the checker.
    expect(done.uncovered.map((row) => row.slot)).toEqual([]);
    expect(
      done.imports.map(
        (row) =>
          `${row.source.kind === "package" ? row.source.specifier : row.source.path}#${row.imported}`,
      ),
    ).toEqual(
      expect.arrayContaining(["karst/db#find", "karst/db#remove", "karst/catalog#ConfirmedAction"]),
    );
    expect(JSON.stringify(done.declaration)).not.toContain("karst/templates");
  });

  test("set-field: text is derived from the same fill, with quoted values", () => {
    const set = (value: JsonValue, fieldName = "status") =>
      composed(
        "projects",
        {
          rowActions: child("SetFieldAction", { field: field(fieldName), value: literal(value) }),
        },
        "s",
      );
    const archived = set("archived");
    const source = printTopLevelDecl(
      filled(archived.result).declaration,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    // The fold builds the text from the literal fills.
    expect(source).toContain('label="Set status to &quot;archived&quot;"');
    expect(source).toContain("on this record in projects");
    expect(childFills(archived.fills, "rowActions")).not.toHaveProperty("label");
    // A primitive value folds into the text; an object stays a JSON.stringify call.
    for (const [value, name, text] of [
      [null, "priority", 'label="Set priority to null"'],
      ["", "title", 'label="Set title to &quot;&quot;"'],
      [{ a: [1] }, "meta", "JSON.stringify("],
    ] as const) {
      expect(
        printTopLevelDecl(
          filled(set(value, name).result).declaration,
          SINGLE_SOURCE_PRINT_SPECIFIERS,
        ),
      ).toContain(text);
    }
    // A value outside the field's candidates still refuses at fill time.
    expect(set("deleted").result).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "rowActions[0]/value",
    });
  });

  test("change-field: an enum field only, its values filled from the schema, the row bound; the server update takes the row id and the pick", async () => {
    const spec = specializeTemplateV1(table("ChangeFieldAction"), schema, "basis-1");
    expect(entry(spec, "field", { collection: "projects" }).type).toEqual({
      kind: "literal-union",
      values: ["status"],
    });
    const changed = composed("projects", {
      rowActions: child("ChangeFieldAction", { field: field("status") }),
    });
    expect(childFills(changed.fills, "rowActions")).toMatchObject({
      row: scope("row"),
      rowId: scope("rowId"),
      values: literal(["active", "archived"]),
    });
    const source = await filledModuleText(changed.result);
    expect(source).toContain("<ChoiceAction");
    expect(source).toContain('const field = "status";');
    expect(source).toContain('options={["active", "archived"].map(');
    // The checked value is read in the prop, from the row binding.
    expect(source).toContain("value={row[field] as string | null | undefined}");
    expect(source).toContain(
      'await update({ collection: "projects", id: id, data: { ["status"]: picked } as never });',
    );
    expect(source).toContain("})(props.rowId, picked)}");
    // A field that is not an enum refuses at the field slot.
    expect(
      composed("projects", {
        rowActions: child("ChangeFieldAction", { field: field("title") }),
      }).result,
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "rowActions[0]/field",
    });
  });

  test("plain create: the plan's fields fill as the toolbar action", () => {
    const plan = createPlan(schema.collections.projects!);
    if (!plan.ok) throw new Error(JSON.stringify(plan));
    expect(plan.template).toBe("CreateRecordAction");
    const { fills, result } = composed(
      "projects",
      {
        rowActions: child("RemoveRecordAction", {}),
        toolbarActions: toolbar(plan.template, plan.fills),
      },
      "p",
    );
    expect(childFills(fills, "toolbarActions")).not.toHaveProperty("label");
    // Create writes on submit: no confirmation text is derived.
    expect(
      printTopLevelDecl(filled(result).declaration, SINGLE_SOURCE_PRINT_SPECIFIERS),
    ).not.toContain("confirmationPrefix");
    expect(
      filled(result)
        .uncovered.map((row) => row.slot)
        .sort(),
    ).toEqual(["toolbarActions[0]/fields"]);
  });

  test("create with a link and a file: the omitted list holds both entries and the server loads its options by name", () => {
    const children = {
      rowActions: child("RemoveRecordAction", {}),
      toolbarActions: toolbar("CreateRecordAction", {}),
    };
    const { fills, result } = composed("tasks", children, "c");
    const project = {
      name: "projectId",
      label: "Project",
      input: "relationship",
      required: true,
      collection: "projects",
    };
    expect(childFills(fills, "toolbarActions").fields).toEqual(
      literal([
        { name: "title", label: "Title", input: "text", required: true },
        { name: "done", label: "Done", input: "boolean", required: false },
        { name: "due", label: "Due", input: "date", required: false },
        project,
        { name: "attachment", label: "Attachment", input: "file", required: false },
      ]),
    );
    expect(filled(result).combination).toBe("checked");
    const source = printTopLevelDecl(filled(result).declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
    // One form element: the entry list is its attribute, printed bare, and the option loader is
    // its loadOptions attribute.
    expect(source.match(/<CreateRecordForm\b/gu)).toHaveLength(1);
    expect(source).toContain("<CreateRecordForm dialog fields={[{");
    expect(source).toMatch(/required: false \}\]\} loadOptions=\{\(field: string\) =>/u);
    expect(source).not.toContain(".map((field)");
    expect(source).not.toContain("<RecordForm");
    // One entry list in the form; the option loader names the form's collection and the entry.
    expect(source.match(/collection: "projects"/gu)).toHaveLength(1);
    // One option loader, the form's, naming the field by its argument: a list without
    // relationship filters ships none.
    expect(source.match(/relationshipOptions\(/gu)).toHaveLength(1);
    expect(
      source.match(/relationshipOptions\(\{ collection: "tasks", field: name as never \}\)/gu),
    ).toHaveLength(1);
  });

  test.each(["CreateRecordAction", "EditRecordAction"] as const)(
    "%s: a file entry gets the field's accept list and one grant server function naming it",
    (template) => {
      const IMAGES = "image/png,image/jpeg,image/gif,image/webp,image/svg+xml";
      const DOCUMENTS =
        "application/pdf,text/plain,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation";
      const slot = template === "CreateRecordAction" ? "toolbarActions" : "rowActions";
      const complete = (own: Record<string, TemplateFillValue>) =>
        libraryTemplateFillsV1(
          table("RecordList"),
          listFills("tasks", {
            [slot]: slot === "toolbarActions" ? toolbar(template, own) : child(template, own),
          }),
          schema,
          libraryTemplateIdentityV1(loaded),
        );
      const title = { name: "title", label: "Title", input: "text", required: true };
      const project = {
        name: "projectId",
        label: "Project",
        input: "relationship",
        required: true,
        collection: "projects",
      };
      const attachment = { name: "attachment", label: "Receipt", input: "file", required: false };
      // A keyword fills its list; left out, a file entry takes images. A recorded list is kept.
      for (const [given, expected] of [
        [undefined, IMAGES],
        [{ attachment: "documents" }, DOCUMENTS],
        [{ attachment: "images" }, IMAGES],
        [{ attachment: DOCUMENTS }, DOCUMENTS],
      ] as const) {
        const completed = complete({
          fields: literal([title, project, attachment]),
          ...(given === undefined ? {} : { fileAccept: literal(given) }),
        });
        if (!completed.ok) throw new Error(JSON.stringify(completed));
        expect(childFills(completed.fills, slot)).toMatchObject({
          fileInputs: literal(true),
          fileAccept: literal({ attachment: expected }),
        });
        const done = filled(
          fillTemplate(table("RecordList"), completed.fills, {
            program: null,
            instanceKey: "u",
            specialization: specializationLookup(),
          }),
        );
        expect(done.combination).toBe("checked");
        const source = printTopLevelDecl(done.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
        expect(source).toContain(`fileAccept={{ attachment: "${expected}" }}`);
        // One grant, the form's, naming the entry by its argument; the accept list is the fill's.
        expect(source.match(/Storage\.grantUpload\(/gu)).toHaveLength(1);
        expect(source).toContain("grantUpload={(field: string) =>");
        expect(source).toMatch(
          new RegExp(
            `const accept = \\{ attachment: "${expected.replace(/[+.]/gu, "\\$&")}" \\}\\[name\\];`,
            "u",
          ),
        );
        // The host's per-file limit applies: the grant names no maxBytes.
        expect(source).toContain("Storage.grantUpload({ accept: accept })");
        expect(done.imports.map((row) => row.local)).toContain("Storage");
      }
      // A form without a file entry has neither the grant, its accept lists nor the import.
      const plain = complete({ fields: literal([title, project]), fileAccept: literal({}) });
      if (!plain.ok) throw new Error(JSON.stringify(plain));
      expect(childFills(plain.fills, slot).fileInputs).toEqual(literal(false));
      expect(childFills(plain.fills, slot)).not.toHaveProperty("fileAccept");
      const done = filled(
        fillTemplate(table("RecordList"), plain.fills, {
          program: null,
          instanceKey: "u",
          specialization: specializationLookup(),
        }),
      );
      const source = printTopLevelDecl(done.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
      expect(source).not.toContain("grantUpload");
      expect(source).not.toContain("fileAccept");
      expect(done.imports.map((row) => row.local)).not.toContain("Storage");
      // A choice for a field that is no blob, or a list of neither kind, refuses at its key.
      for (const [given, reason] of [
        [{ title: "images" }, "title is not a blob field of tasks"],
        [{ attachment: "image/png" }, 'give "images" or "documents"'],
        [{ attachment: "photos" }, 'give "images" or "documents"'],
      ] as const)
        expect(
          complete({ fields: literal([title, project, attachment]), fileAccept: literal(given) }),
        ).toMatchObject({
          ok: false,
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          slot: `${slot}[0]/fileAccept.${Object.keys(given)[0]}`,
          reason: expect.stringContaining(reason),
        });
    },
  );

  test("the forms without a file input still refuse a required blob with KST_CREATE_ACTION_FIELD_UNFILLED", () => {
    const identify = libraryTemplateIdentityV1(loaded);
    const tasks = schema.collections.tasks!;
    const required: LibraryTemplateSourceFactsV1 = {
      ...schema,
      collections: {
        ...schema.collections,
        tasks: {
          ...tasks,
          descriptors: {
            ...tasks.descriptors,
            attachment: { type: "blob", required: true },
          },
        },
      },
    };
    const unfilled = {
      ok: false,
      code: "KST_CREATE_ACTION_FIELD_UNFILLED",
      collection: "tasks",
      fields: expect.arrayContaining(["attachment"]),
    };
    // A CSV row has no file.
    expect(
      libraryTemplateFillsV1(
        table("ImportCsvAction"),
        { collection: literal("tasks") },
        required,
        identify,
      ),
    ).toMatchObject(unfilled);
    // A row's linked create and a related list's New.
    expect(
      libraryTemplateFillsV1(
        table("RecordList"),
        listFills("projects", {
          rowActions: child("CreateLinkedRecordAction", {
            relatedCollection: literal("tasks"),
            parentField: field("projectId"),
          }),
        }),
        required,
        identify,
      ),
    ).toMatchObject(unfilled);
    expect(
      libraryTemplateFillsV1(
        table("RelatedRecordList"),
        {
          collection: literal("projects"),
          relatedCollection: literal("tasks"),
          parentField: field("projectId"),
          id: scope("id"),
          withCreate: literal(true),
        },
        required,
        identify,
      ),
    ).toMatchObject(unfilled);
  });

  test.each([
    ["CreateRecordAction", "users", undefined, false],
    ["EditRecordAction", "users", undefined, false],
    ["CreateRecordAction", "tasks", undefined, true],
    ["EditRecordAction", "tasks", undefined, true],
    ["CreateRecordAction", "tasks", "fixed", false],
    ["EditRecordAction", "tasks", "title", false],
    ["CreateRecordAction", "tasks", "link", true],
    ["EditRecordAction", "tasks", "link", true],
  ] as const)(
    "%s over %s with fields %s prints the options loader and its import: %s",
    (template, collection, given, relates) => {
      const title = { name: "title", label: "Title", input: "text", required: true };
      const link = { name: "projectId", label: "Project", input: "relationship", required: true };
      const fields = {
        fixed: [title, { name: "projectId", label: "Project", fixed: "p-1" }],
        title: [title],
        link: [title, { ...link, collection: "projects" }],
      };
      const own: Record<string, TemplateFillValue> =
        given === undefined ? {} : { fields: literal(fields[given]) };
      const slot = template === "CreateRecordAction" ? "toolbarActions" : "rowActions";
      const named = collection === "users" ? "name" : "title";
      const completed = libraryTemplateFillsV1(
        table("RecordList"),
        {
          ...listFills(collection, {
            [slot]: slot === "toolbarActions" ? toolbar(template, own) : child(template, own),
          }),
          titleField: field(named),
          detailField: field(named),
          sortField: field(named),
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      );
      if (!completed.ok) throw new Error(JSON.stringify(completed));
      // The derived condition follows the completed fields, defaulted or given.
      expect(childFills(completed.fills, slot).relationshipInputs).toEqual(literal(relates));
      const done = filled(
        fillTemplate(table("RecordList"), completed.fills, {
          program: null,
          instanceKey: "f",
          specialization: specializationLookup(),
        }),
      );
      const source = printTopLevelDecl(done.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
      const start = source.indexOf("<CreateRecordForm");
      const form = source.slice(start, source.indexOf("/>", start));
      const imports = done.imports.map((row) => row.local);
      if (relates) {
        expect(form).toMatch(/\}\]\} loadOptions=\{\(field: string\) =>/u);
        expect(form).toContain(
          `relationshipOptions({ collection: "${collection}", field: name as never })`,
        );
        expect(imports).toContain("relationshipOptions");
      } else {
        // No attribute and no stray braces; the import goes with the only code that read it.
        expect(form).not.toContain("loadOptions");
        expect(form).toMatch(/\}\]\} (?:loadInitialValues|run)=\{/u);
        expect(source).not.toContain("relationshipOptions");
        expect(imports).not.toContain("relationshipOptions");
      }
    },
  );

  test("a child action on another collection refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED", () => {
    expect(
      libraryTemplateFillsV1(
        table("RecordList"),
        listFills("projects", {
          rowActions: child("RemoveRecordAction", { collection: literal("tasks") }),
        }),
        schema,
        libraryTemplateIdentityV1(loaded),
      ),
    ).toEqual({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "rowActions[0]/collection",
      upstream: { collection: "projects" },
      repair: {
        id: "fix-template-fill",
        params: { slot: "rowActions[0]/collection", upstream: { collection: "projects" } },
      },
    });
  });

  test("an unadmitted copy of a shipped table fills but covers nothing", () => {
    const copies = new Map(
      SHIPPED.map((record) => [
        record.export,
        JSON.parse(JSON.stringify(record.table)) as TemplateSlotTable,
      ]),
    );
    const copy = (name: string): TemplateSlotTable => copies.get(name)!;
    // Identity over the copies: they complete like library tables but are not admitted.
    const copiesIdentity = (table: TemplateSlotTable) =>
      [...copies].find(([, row]) => row === table)?.[0] as never;
    const fills = libraryTemplateFillsV1(
      copy("RecordList"),
      listFills("projects", { rowActions: child("RemoveRecordAction", {}, copy) }),
      schema,
      copiesIdentity,
    );
    if (!fills.ok) throw new Error(JSON.stringify(fills));
    const result = filled(
      fillTemplate(copy("RecordList"), fills.fills, {
        program: null,
        instanceKey: "b",
        specialization: specializationLookup(),
      }),
    );
    expect(result.covered).toBe(false);
    expect(result.uncovered.length).toBeGreaterThan(5);
  });
});

describe("specialization of each library template", () => {
  test("record list: collections, any-field columns, schema-typed where", () => {
    const spec = specializeTemplateV1(table("RecordList"), schema, "basis-1");
    expect([...spec.slots.keys()]).toEqual([
      "collection",
      "ownerField",
      "searchField",
      "sortField",
      "titleField",
      "where",
      "detailField",
      "columns",
      "groupField",
      "bucket",
      "groupOrder",
      "tones",
      "decimals",
      "colors",
    ]);
    expect(entry(spec, "collection", {})).toMatchObject({
      candidates: ["events", "projects", "tasks", "users"],
    });
    expect(entry(spec, "titleField", { collection: "tasks" }).type).toEqual({
      kind: "literal-union",
      values: ["attachment", "done", "due", "id", "projectId", "title"],
    });
    expect(entry(spec, "where", { collection: "projects" })).toEqual({
      kind: "literal",
      collection: "projects",
      type: { kind: "opaque", text: 'import("karst/db").Where<"projects">' },
    });
  });

  test("optional array row keys keep omission and validate supplied columns against the collection", () => {
    const template = table("RecordList");
    expect(template.slots.find((slot) => slot.id === "columns")).toMatchObject({
      from: "row-keys",
      required: false,
    });
    const complete = (columns?: JsonValue) =>
      libraryTemplateFillsV1(
        template,
        listFills("projects", columns === undefined ? {} : { columns: literal(columns) }),
        schema,
        libraryTemplateIdentityV1(loaded),
      );
    const omitted = complete();
    expect(omitted).toMatchObject({ ok: true });
    if (omitted.ok) expect(omitted.fills).not.toHaveProperty("columns");
    const supplied = [
      { key: "title", header: "Project" },
      { key: "status", header: "State" },
    ];
    expect(complete(supplied)).toMatchObject({ ok: true, fills: { columns: literal(supplied) } });
    expect(complete([{ key: "missing", header: "Missing" }])).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "columns.0.key",
    });
    // A column names a stored field: a join is no key (a count of linked records is an aggregate column).
    expect(complete([{ key: "tasks", header: "Tasks" }])).toMatchObject({
      ok: false,
      slot: "columns.0.key",
    });
    expect(
      entry(specializeTemplateV1(template, schema, "basis-1"), "columns", {
        collection: "projects",
      }).type,
    ).toEqual({
      kind: "opaque",
      text: 'readonly ({ key: "id" | "title" | "status" | "priority" | "ownerId" | "meta"; header: string })[]',
    });
  });

  test("a RecordList collection that cannot name a collection refuses KST_TEMPLATE_FILL_TYPE_MISMATCH before the slots that depend on it", () => {
    // Trial: an external-reference collection refused `columns` as "not listed", and the model
    // replaced its table with cards to get past a refusal about the wrong slot.
    const identity = libraryTemplateIdentityV1(loaded);
    const columns = literal([{ key: "title", header: "Title" }]);
    const reference: TemplateFillValue = {
      kind: "external-reference",
      module: "src/books.ts",
      export: "Books",
    };
    const reason = (given: string) =>
      `the slot takes a literal collection name, such as { kind: "literal", value: "books" }, not ${given}`;
    const extras: readonly Record<string, TemplateFillValue>[] = [
      { columns },
      { presentation: literal("cards") },
      {},
    ];
    for (const extra of extras) {
      for (const [collection, given] of [
        [literal({ ref: 0 }), '{"ref":0}'],
        [reference, "external-reference"],
      ] as const) {
        expect(
          libraryTemplateFillsV1(
            table("RecordList"),
            { ...listFills("projects", {}), collection, ...extra },
            schema,
            identity,
          ),
        ).toEqual({
          ok: false,
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          slot: "collection",
          reason: reason(given),
        });
      }
    }
    // The form's fields default from the collection, so a bad name is not reported as unfilled fields.
    expect(
      libraryTemplateFillsV1(
        table("RecordList"),
        {
          ...listFills("projects", {}),
          collection: reference,
          toolbarActions: toolbar("CreateRecordAction", {}),
        },
        schema,
        identity,
      ),
    ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_TYPE_MISMATCH", slot: "collection" });
    // An unknown name and a missing collection refuse at collection too.
    const fill = (fills: Record<string, TemplateFillValue>) => {
      const completed = libraryTemplateFillsV1(table("RecordList"), fills, schema, identity);
      if (!completed.ok)
        throw new Error(`expected completed fills, got ${JSON.stringify(completed)}`);
      return fillTemplate(table("RecordList"), completed.fills, {
        program: null,
        instanceKey: "a",
        specialization: specializationLookup(),
      });
    };
    expect(
      fill({ ...listFills("projects", {}), collection: literal("books"), columns }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "collection",
    });
    const { collection: _collection, ...uncollected } = listFills("projects", {});
    expect(fill({ ...uncollected, columns })).toMatchObject({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: expect.arrayContaining(["collection"]),
    });
    // A known name still checks its columns.
    expect(
      libraryTemplateFillsV1(
        table("RecordList"),
        listFills("projects", { columns: literal([{ key: "missing", header: "Missing" }]) }),
        schema,
        identity,
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "columns.0.key",
    });
  });

  test("a row action directly in a slot that binds rowId gets that binding; any other place stays unfilled", () => {
    const identity = libraryTemplateIdentityV1(loaded);
    const complete = (children: Record<string, TemplateFillValue>) => {
      const completed = libraryTemplateFillsV1(
        table("RecordList"),
        listFills("projects", children),
        schema,
        identity,
      );
      if (!completed.ok)
        throw new Error(`expected completed fills, got ${JSON.stringify(completed)}`);
      return completed.fills;
    };
    const firstChildFills = (fills: Readonly<Record<string, TemplateFillValue>>, slot: string) => {
      const list = fills[slot];
      if (list?.kind !== "child-list") throw new Error(`expected a child list at ${slot}`);
      return list.items[0]!.fills;
    };
    const omitted = (slot: string, name: string): Record<string, TemplateFillValue> => ({
      [slot]: toolbar(name, {}),
    });
    expect(
      firstChildFills(complete(omitted("rowActions", "RemoveRecordAction")), "rowActions"),
    ).toMatchObject({ rowId: scope("rowId") });
    // A value the caller gave stands; the fill's scope check decides whether it is valid.
    expect(
      firstChildFills(
        complete({ rowActions: toolbar("RemoveRecordAction", { rowId: scope("titleField") }) }),
        "rowActions",
      ),
    ).toMatchObject({ rowId: scope("titleField") });
    // The toolbar does not bind rowId, so an action there is not given one.
    expect(
      firstChildFills(complete(omitted("toolbarActions", "RemoveRecordAction")), "toolbarActions"),
    ).not.toHaveProperty("rowId");
  });

  test("set-field: writable fields without blob, enum values, relationship ids", () => {
    const spec = specializeTemplateV1(table("SetFieldAction"), schema, "basis-1");
    expect([...spec.slots.keys()]).toEqual(["collection", "field", "value"]);
    expect(entry(spec, "field", { collection: "tasks" }).type).toEqual({
      kind: "literal-union",
      values: ["done", "due", "projectId", "title"],
    });
    expect(entry(spec, "value", { collection: "projects", field: "status" })).toMatchObject({
      candidates: ["active", "archived"],
      type: { kind: "literal-union", values: ["active", "archived"] },
    });
    expect(entry(spec, "value", { collection: "tasks", field: "projectId" }).type).toEqual({
      kind: "string",
    });
    expect(entry(spec, "value", { collection: "projects", field: "meta" }).type).toMatchObject({
      kind: "opaque",
    });
  });

  test("remove selects its collection; create also offers a relationship picker field and the text owner field", () => {
    for (const name of ["RemoveRecordAction", "CreateRecordAction"]) {
      const spec = specializeTemplateV1(table(name), schema, "basis-1");
      expect([...spec.slots.keys()]).toEqual(
        name === "CreateRecordAction"
          ? ["collection", "decimals", "pickerField", "ownerField"]
          : ["collection"],
      );
    }
  });

  test("RecordList titleField defaults to the declared title at fill time; without a title it stays required", () => {
    const { titleField: _omitted, ...withoutTitle } = listFills("projects", {});
    const identity = libraryTemplateIdentityV1(loaded);
    const titled = libraryTemplateFillsV1(table("RecordList"), withoutTitle, schema, identity);
    expect(titled).toMatchObject({ ok: true, fills: { titleField: field("title") } });
    expect(
      libraryTemplateFillsV1(
        table("RecordList"),
        { ...withoutTitle, titleField: field("status") },
        schema,
        identity,
      ),
    ).toMatchObject({ ok: true, fills: { titleField: field("status") } });
    const untitled = libraryTemplateFillsV1(
      table("RecordList"),
      { ...withoutTitle, collection: literal("tasks"), detailField: field("done") },
      schema,
      identity,
    );
    if (!untitled.ok) throw new Error(JSON.stringify(untitled));
    expect(untitled.fills).not.toHaveProperty("titleField");
    expect(
      fillTemplate(table("RecordList"), untitled.fills, {
        program: null,
        instanceKey: "t",
        specialization: specializationLookup(),
      }),
    ).toEqual({
      kind: "held",
      code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
      missing: ["titleField"],
    });
    expect(table("RecordList").slots.find((slot) => slot.id === "titleField")).toMatchObject({
      from: "collection-title",
      required: true,
    });
  });

  test("RecordList sortDescending is optional and an omitted one sorts ascending", () => {
    const { sortDescending: _omitted, ...fills } = listFills("projects", {});
    const composedFills = libraryTemplateFillsV1(
      table("RecordList"),
      fills,
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!composedFills.ok) throw new Error(JSON.stringify(composedFills));
    const result = filled(
      fillTemplate(table("RecordList"), composedFills.fills, {
        program: null,
        instanceKey: "a",
        specialization: specializationLookup(),
      }),
    );
    expect(result.declaration).not.toContain("sortDescending");
    expect(table("RecordList").slots.find((slot) => slot.id === "sortDescending")).toMatchObject({
      required: false,
    });
  });

  test("RowsTimeline: dateField offers only date fields, titleField any field", () => {
    const spec = specializeTemplateV1(table("RowsTimeline"), schema, "basis-1");
    expect([...spec.slots.keys()]).toEqual([
      "collection",
      "dateField",
      "titleField",
      "descriptionField",
    ]);
    expect(entry(spec, "dateField", { collection: "tasks" }).type).toEqual({
      kind: "literal-union",
      values: ["due"],
    });
    expect(entry(spec, "dateField", { collection: "events" }).type).toEqual({
      kind: "literal-union",
      values: ["at"],
    });
    expect(entry(spec, "titleField", { collection: "tasks" }).type).toEqual({
      kind: "literal-union",
      values: ["attachment", "done", "due", "id", "projectId", "title"],
    });
    const fill = (dateField: string) => {
      const completed = libraryTemplateFillsV1(
        table("DataSource"),
        {
          collection: literal("tasks"),
          views: {
            kind: "child-list",
            items: [
              {
                table: table("RowsTimeline"),
                fills: {
                  rows: scope("rows"),
                  dateField: field(dateField),
                  titleField: field("title"),
                },
              },
            ],
          },
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      );
      if (!completed.ok) throw new Error(JSON.stringify(completed));
      return fillTemplate(table("DataSource"), completed.fills, {
        program: null,
        instanceKey: `timeline${dateField}`,
        specialization: specializationLookup(),
      });
    };
    expect(fill("due")).toMatchObject({ kind: "filled" });
    expect(fill("title")).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "views[0]/dateField",
    });
  });

  test("StateBoolean's content scope lists its five typed bindings, by name", () => {
    const content = table("StateBoolean").slots.find((slot) => slot.id === "content")!;
    expect(
      content.scope.map((binding) => [
        binding.name,
        binding.type.kind === "opaque"
          ? { kind: binding.type.kind, text: binding.type.text }
          : binding.type,
      ]),
    ).toEqual([
      ["hide", { kind: "opaque", text: "() => void" }],
      ["setValue", { kind: "opaque", text: "(next: boolean) => void" }],
      ["show", { kind: "opaque", text: "() => void" }],
      ["toggle", { kind: "opaque", text: "() => void" }],
      ["value", { kind: "opaque", text: "() => boolean" }],
    ]);
  });
});

describe("master-detail selection composition", () => {
  const selectionFills = (): Record<string, TemplateFillValue> => ({
    collection: literal("projects"),
    list: {
      kind: "child-template",
      table: table("RecordList"),
      fills: {
        ...listFills("projects", {}),
        rowActions: {
          kind: "child-list",
          items: [
            {
              table: table("OpenRecordAction"),
              fills: { rowId: scope("rowId"), select: scope("select") },
            },
            { table: table("EditRecordAction"), fills: { rowId: scope("rowId") } },
          ],
        },
      },
    },
    detail: {
      kind: "child-template",
      table: table("RecordDetail"),
      fills: { id: scope("selectedId") },
    },
  });

  test("open offers beside, sheet and dialog; omission selects beside and the literal slots are covered", () => {
    expect(table("Selection").slots.find((slot) => slot.id === "open")).toMatchObject({
      kind: "literal",
      required: false,
      type: { kind: "literal-union", values: ["beside", "sheet", "dialog"] },
    });
    const fill = (open?: string) => {
      const completed = libraryTemplateFillsV1(
        table("Selection"),
        {
          ...selectionFills(),
          ...(open === undefined ? {} : { open: literal(open), title: literal("Project detail") }),
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      );
      if (!completed.ok) throw new Error(JSON.stringify(completed));
      return fillTemplate(table("Selection"), completed.fills, {
        program: null,
        instanceKey: "selection",
        specialization: specializationLookup(),
      });
    };
    const omitted = filled(fill());
    const source = printTopLevelDecl(omitted.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(source).toMatch(/return views\d*\["beside"\]\(\)/u);
    expect(source).toContain('class="grid gap-4 md:grid-cols-2 md:items-start"');
    expect(omitted.uncovered.filter((row) => ["open", "title"].includes(row.slot))).toEqual([]);
    for (const open of ["beside", "sheet", "dialog"]) {
      const result = filled(fill(open));
      expect(result.uncovered.filter((row) => ["open", "title"].includes(row.slot))).toEqual([]);
      expect(printTopLevelDecl(result.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS)).toContain(
        '"Project detail"',
      );
    }
    expect(fill("drawer")).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "open",
    });
  });

  test("provides one collection to both children and forwards selection through the declared list", () => {
    const fills = selectionFills();
    const list = fills.list as Extract<TemplateFillValue, { kind: "child-template" }>;
    const { collection: _collection, ...withoutCollection } = list.fills;
    fills.list = { ...list, fills: withoutCollection };
    const completed = libraryTemplateFillsV1(
      table("Selection"),
      fills,
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    expect((completed.fills.list as typeof list).fills.collection).toEqual(literal("projects"));
    expect((completed.fills.detail as typeof list).fills.collection).toEqual(literal("projects"));
    const result = filled(
      fillTemplate(table("Selection"), completed.fills, {
        program: null,
        instanceKey: "selection",
        name: "ProjectsPanel",
        specialization: specializationLookup(),
      }),
    );
    const members = result.declarations.map(({ slot, key, use, name }) => ({
      slot,
      key,
      use,
      name,
    }));
    expect(members.map(({ slot, use }) => ({ slot, use }))).toEqual([
      { slot: "list", use: 0 },
      { slot: "detail", use: 0 },
    ]);
    const namePrefixes: Readonly<Record<string, string>> = {
      list: "ProjectsPanelList",
      detail: "ProjectsPanelDetail",
    };
    for (const member of members) {
      expect(member.key).toMatch(/^c:[a-z0-9]+$/u);
      expect(member.name).toBe(namePrefixes[member.slot]);
    }
    const source = [result.declaration, ...result.declarations.map((row) => row.declaration)]
      .map((node) => printTopLevelDecl(node, SINGLE_SOURCE_PRINT_SPECIFIERS))
      .join("\n");
    for (const { name } of members) {
      expect(source).toContain(`function ${name}(`);
      expect(source).toContain(`<${name}`);
    }
    expect(source).toContain("createSignal<string | undefined>(undefined)");
    expect(source).toMatch(/\.select\(rowId\d*\)/u);
    expect(source).toMatch(/findById\(\{ collection: "projects", id: id\d*, labels: true \}\)/u);
    expect(source).toMatch(
      /if \(current\d* === undefined\) \{\s*return undefined;\s*\}\s*return await load\d*\(current\d*\)/u,
    );
    expect(result.uncovered.map((row) => row.slot)).toEqual(
      expect.arrayContaining(["list/rowActions[0]/select", "detail/id"]),
    );
  });

  test("the detail member returns one RecordDetailView: fills as attributes, actions from once-called arrows", () => {
    const fills = selectionFills();
    const detail = fills.detail as Extract<TemplateFillValue, { kind: "child-template" }>;
    fills.detail = {
      ...detail,
      fills: {
        ...detail.fills,
        actions: child("EditRecordAction", {}),
        menuActions: child("RemoveRecordAction", {}),
      },
    };
    const completed = libraryTemplateFillsV1(
      table("Selection"),
      fills,
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const result = filled(
      fillTemplate(table("Selection"), completed.fills, {
        program: null,
        instanceKey: "selection",
        name: "ProjectsPanel",
        specialization: specializationLookup(),
      }),
    );
    const member = printTopLevelDecl(
      result.declarations.find((row) => row.slot === "detail")!.declaration,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    expect(member.match(/<RecordDetailView\b/gu)).toHaveLength(1);
    expect(member).not.toMatch(/<(DetailList|RecordValue|ActionMenu|Show|Loading)\b/u);
    const element = member.slice(member.indexOf("<RecordDetailView"));
    // colors is a bare literal; unfilled fields and an unbound listPath print no attribute.
    expect(element).toMatch(
      /^<RecordDetailView collection="projects" id=\{id\d*\} record=\{record\d*\} colors=\{\[\{ key: "status"/u,
    );
    expect(element).not.toContain(" as ");
    expect(element).not.toMatch(/ (fields|listPath)=/u);
    expect(member).not.toMatch(/const (colors|fields|listPath|parentHref)\d* =/u);
    // Each action slot is a const arrow called once, in its attribute.
    for (const slot of ["actions", "menuActions"]) {
      const name = new RegExp(`const (${slot}\\d*) = \\(rowId\\d*: string\\)`, "u").exec(
        member,
      )?.[1];
      expect(name, slot).toBeDefined();
      expect(member.match(new RegExp(`\\b${name}\\(`, "gu"))).toHaveLength(1);
      expect(element).toMatch(new RegExp(` ${slot}=\\{${name}\\(id\\d*\\(\\)!\\)\\}`, "u"));
    }
    expect(member).toMatch(/<CreateRecordForm\b/u);
    expect(member).toMatch(/<ConfirmedAction\b/u);
    // No aggregate fields: the read takes no rollups.
    expect(member).not.toContain("rollups");
  });

  test("a detail's aggregateFields print as findById's rollups and the view's attribute", () => {
    const fills = selectionFills();
    const detail = fills.detail as Extract<TemplateFillValue, { kind: "child-template" }>;
    const left = {
      key: "openLeft",
      header: "Open slots",
      relatedCollection: "tasks",
      parentField: "projectId",
      aggregate: "remaining",
      totalField: "priority",
    };
    fills.detail = { ...detail, fills: { ...detail.fills, aggregateFields: literal([left]) } };
    const completed = libraryTemplateFillsV1(
      table("Selection"),
      fills,
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const result = filled(
      fillTemplate(table("Selection"), completed.fills, {
        program: null,
        instanceKey: "selection",
        name: "ProjectsPanel",
        specialization: specializationLookup(),
      }),
    );
    const member = printTopLevelDecl(
      result.declarations.find((row) => row.slot === "detail")!.declaration,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    expect(member.replace(/\s+/gu, " ")).toContain(
      'rollups: { openLeft: { from: "tasks", on: "projectId", count: "all" } }',
    );
    expect(member).toMatch(/aggregateFields=\{\[\{ key: "openLeft"/u);
  });

  test("refuses a mismatched detail collection and the superseded literal id", () => {
    const fills = selectionFills();
    const detail = fills.detail as Extract<TemplateFillValue, { kind: "child-template" }>;
    expect(
      libraryTemplateFillsV1(
        table("Selection"),
        {
          ...fills,
          detail: { ...detail, fills: { ...detail.fills, collection: literal("tasks") } },
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "detail/collection",
    });
    expect(
      fillTemplate(
        table("RecordDetail"),
        { collection: literal("projects"), id: literal("project-1") },
        {
          program: null,
          instanceKey: "literalDetail",
          specialization: specializationLookup(),
        },
      ),
    ).toMatchObject({ kind: "refused", code: "KST_TEMPLATE_FILL_TYPE_MISMATCH", slot: "id" });
  });
});

describe("RouteParam names a param of its placement's routes", () => {
  const fills = (name: string): Record<string, TemplateFillValue> => ({
    name: literal(name),
    content: {
      kind: "child-list",
      items: [
        {
          table: table("RecordDetail"),
          fills: { collection: literal("projects"), id: scope("id") },
        },
      ],
    },
  });
  const at = (routeParams: readonly string[] | undefined) =>
    routeParams === undefined ? schema : { ...schema, routeParams };

  test("a listed name fills and gives children the id accessor", () => {
    expect(table("RouteParam").slots.find((slot) => slot.id === "name")).toMatchObject({
      kind: "literal",
      from: "route-params",
      required: true,
    });
    expect(
      table("RouteParam")
        .slots.find((slot) => slot.id === "content")
        ?.scope.map((binding) => binding.name),
    ).toContain("id");
    const completed = libraryTemplateFillsV1(
      table("RouteParam"),
      fills("projectId"),
      at(["projectId", "id"]),
      libraryTemplateIdentityV1(loaded),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const result = filled(
      fillTemplate(table("RouteParam"), completed.fills, {
        program: null,
        instanceKey: "param",
        name: "ProjectParam",
        specialization: specializationLookup(),
      }),
    );
    const source = [result.declaration, ...result.declarations.map((row) => row.declaration)]
      .map((node) => printTopLevelDecl(node, SINGLE_SOURCE_PRINT_SPECIFIERS))
      .join("\n");
    expect(source).toMatch(
      /const (name\d*) = "projectId" as string;[\s\S]*\(\) => params\d*\?\.\[\1\]/u,
    );
    expect(source).toContain("KST_ROUTE_PARAM_MISSING");
    // Without a placement (a catalog read) the name is not checked.
    expect(
      libraryTemplateFillsV1(
        table("RouteParam"),
        fills("anything"),
        at(undefined),
        libraryTemplateIdentityV1(loaded),
      ),
    ).toMatchObject({ ok: true });
  });

  test("a child's own `const id = hole(\"id\")` leaves the parent's id visible to that slot", () => {
    const parent = table("RouteParam").slots.find((slot) => slot.id === "content")!.scope;
    const detail = table("RecordDetail");
    const visible = (slotId: string) =>
      templateSlotParentScopeV1(
        detail,
        detail.slots.find((slot) => slot.id === slotId)!,
        parent,
      ).map((binding) => binding.name);
    // The fill engine reads the parent's id there and renames the child's local apart.
    expect(visible("id")).toContain("id");
    // Past that declaration the child's own id is bound, so the parent's is shadowed.
    expect(visible("actions")).not.toContain("id");
  });

  test("a misspelled name refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED", () => {
    expect(
      libraryTemplateFillsV1(
        table("RouteParam"),
        fills("projectid"),
        at(["projectId"]),
        libraryTemplateIdentityV1(loaded),
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "name",
      repair: { id: "fix-template-fill", params: { slot: "name", upstream: {} } },
    });
  });

  test("a target outside any param route refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED, filled or not", () => {
    for (const value of [fills("id"), { content: fills("id").content! }]) {
      expect(
        libraryTemplateFillsV1(
          table("RouteParam"),
          value,
          at([]),
          libraryTemplateIdentityV1(loaded),
        ),
      ).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: "name",
        reason: "no route with params renders this target",
      });
    }
  });
});

describe("FieldCondition", () => {
  /** Selection over `collection` whose RecordDetail has one FieldCondition section around a CountCard. */
  const selection = (
    collection: string,
    condition: Record<string, TemplateFillValue>,
  ): Record<string, TemplateFillValue> => ({
    collection: literal(collection),
    list: { kind: "child-template", table: table("RecordList"), fills: listFills(collection, {}) },
    detail: {
      kind: "child-template",
      table: table("RecordDetail"),
      fills: {
        id: scope("selectedId"),
        sections: {
          kind: "child-list",
          items: [
            {
              table: table("FieldCondition"),
              fills: {
                record: scope("record"),
                content: {
                  kind: "child-template",
                  table: table("CountCard"),
                  fills: { label: literal("Shown") },
                },
                ...condition,
              },
            },
          ],
        },
      },
    },
  });
  const complete = (collection: string, condition: Record<string, TemplateFillValue>) =>
    libraryTemplateFillsV1(
      table("Selection"),
      selection(collection, condition),
      schema,
      libraryTemplateIdentityV1(loaded),
    );
  const fillCondition = (
    collection: string,
    condition: Record<string, TemplateFillValue>,
  ): TemplateFillResult => {
    const completed = complete(collection, condition);
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    return fillTemplate(table("Selection"), completed.fills, {
      program: null,
      instanceKey: "cond",
      specialization: specializationLookup(),
      profile: "relaxed",
    });
  };
  const at = "detail/sections[0]/";

  test("comparable offers stored text, number, boolean, enum and date fields", () => {
    const spec = specializeTemplateV1(table("FieldCondition"), schema, "basis-1");
    const names = (collection: string) => {
      const found = entry(spec, "field", { collection });
      return found.kind === "field" ? found.candidates.map((candidate) => candidate.name) : [];
    };
    expect(names("tasks")).toEqual(["done", "due", "title"]);
    expect(names("projects")).toEqual(["priority", "status", "title"]);
    expect(names("events")).toEqual(["at", "label"]);
  });

  test("operators follow the field kind and list no enum values; the value is the field's type without null", () => {
    const spec = specializeTemplateV1(table("FieldCondition"), schema, "basis-1");
    const operators = (collection: string, field: string) =>
      entry(spec, "operator", { collection, field });
    expect(operators("projects", "status")).toEqual({
      kind: "literal",
      collection: "projects",
      candidates: ["equals", "not-equals"],
      type: { kind: "literal-union", values: ["equals", "not-equals"] },
    });
    expect(operators("tasks", "done")).toMatchObject({ candidates: ["equals", "not-equals"] });
    expect(operators("tasks", "title")).toMatchObject({ candidates: ["equals", "not-equals"] });
    expect(operators("projects", "priority")).toMatchObject({
      candidates: ["equals", "not-equals", "greater-than", "less-than"],
    });
    expect(operators("tasks", "due")).toMatchObject({
      candidates: ["before", "after", "before-now", "after-now"],
    });
    expect(
      lookupTemplateSlotV1(spec, "operator", { collection: "tasks", field: "projectId" }),
    ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" });
    // Optional fields compare without null; SetField keeps null for the same field.
    expect(entry(spec, "value", { collection: "projects", field: "priority" }).type).toEqual({
      kind: "number",
    });
    expect(entry(spec, "value", { collection: "tasks", field: "due" }).type).toEqual({
      kind: "date",
    });
    expect(entry(spec, "value", { collection: "projects", field: "status" })).toMatchObject({
      candidates: ["active", "archived"],
      type: { kind: "literal-union", values: ["active", "archived"] },
    });
    expect(
      entry(specializeTemplateV1(table("SetFieldAction"), schema, "basis-1"), "value", {
        collection: "projects",
        field: "priority",
      }).type,
    ).toEqual({ kind: "nullable", inner: { kind: "number" } });
  });

  test("the operator source checks the operator and the value's presence (KST_TEMPLATE_FILL_COMBINATION_UNLISTED)", () => {
    const refusal = (
      collection: string,
      condition: Record<string, TemplateFillValue>,
      slot: string,
    ) =>
      expect(complete(collection, condition)).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: `${at}${slot}`,
      });
    refusal(
      "tasks",
      { field: field("due"), operator: literal("before-now"), value: literal("2026-03-01") },
      "value",
    );
    refusal("projects", { field: field("status"), operator: literal("equals") }, "value");
    refusal(
      "projects",
      { field: field("status"), operator: literal("greater-than"), value: literal("active") },
      "operator",
    );
    refusal(
      "projects",
      { field: field("status"), operator: literal("active"), value: literal("active") },
      "operator",
    );
    expect(
      complete("tasks", { field: field("due"), operator: literal("before-now") }),
    ).toMatchObject({ ok: true });
  });

  test("a null value refuses KST_TEMPLATE_FILL_TYPE_MISMATCH; operator, field and value fills are covered, a date as local midnight", () => {
    expect(
      fillCondition("projects", {
        field: field("priority"),
        operator: literal("equals"),
        value: literal(null),
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: `${at}value`,
    });
    const conditionSlots = new Set(
      ["field", "operator", "value", "collection"].map((slot) => `${at}${slot}`),
    );
    for (const [collection, condition] of [
      [
        "projects",
        { field: field("status"), operator: literal("equals"), value: literal("archived") },
      ],
      [
        "projects",
        { field: field("priority"), operator: literal("greater-than"), value: literal(2) },
      ],
      ["tasks", { field: field("due"), operator: literal("before-now") }],
      ["tasks", { field: field("due"), operator: literal("after"), value: literal("2026-03-01") }],
    ] as const satisfies readonly (readonly [string, Record<string, TemplateFillValue>])[]) {
      const result = filled(fillCondition(collection, condition));
      expect(result.uncovered.filter((row) => conditionSlots.has(row.slot))).toEqual([]);
    }
    const dated = filled(
      fillCondition("tasks", {
        field: field("due"),
        operator: literal("after"),
        value: literal("2026-03-01"),
      }),
    );
    const source = [dated.declaration, ...dated.declarations.map((row) => row.declaration)]
      .map((node) => printTopLevelDecl(node, SINGLE_SOURCE_PRINT_SPECIFIERS))
      .join("\n");
    expect(source).toContain('"after", new Date("2026-03-01T00:00:00")');
    expect(source).toContain('data-collection="tasks"');
    expect(
      fillCondition("tasks", {
        field: field("due"),
        operator: literal("after"),
        value: literal("March 7, 2026"),
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: `${at}value`,
    });
  });

  test("SetField with a date value fills covered; its server site needs Z or an offset", () => {
    const set = (value: string) =>
      composed(
        "tasks",
        { rowActions: child("SetFieldAction", { field: field("due"), value: literal(value) }) },
        "d",
      );
    const done = filled(set("2026-03-01T00:00:00Z").result);
    expect(done.uncovered.map((row) => row.slot)).toEqual([]);
    expect(printTopLevelDecl(done.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS)).toContain(
      '["due"]: new Date("2026-03-01T00:00:00Z")',
    );
    expect(set("2026-03-01").result).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "rowActions[0]/value",
    });
  });
});

describe("ValueCondition", () => {
  /** A fixed paragraph as the condition's content. */
  const shown = (() => {
    const prepared = prepareTemplate(
      normalizeLibraryTemplateModuleV1(
        "templates/shown.tsx",
        "export function Shown() { return <p>Shown</p>; }\n",
      ),
      "Shown",
      { templateOrigin: "library" },
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    return {
      kind: "child-template",
      table: prepared.table,
      fills: {},
    } as const satisfies TemplateFillValue;
  })();
  /** A state template holding one ValueCondition, and the subject values its operator lookups read. */
  const fillState = (state: string, condition: Record<string, TemplateFillValue>) => {
    const queries: string[] = [];
    const inner = specializationLookup();
    const result = fillTemplate(
      table(state),
      {
        content: {
          kind: "child-list",
          items: [{ table: table("ValueCondition"), fills: { content: shown, ...condition } }],
        },
      },
      {
        program: null,
        instanceKey: "value",
        specialization: (query) => {
          if (query.slot === "operator") queries.push(query.fills["subject"]!);
          return inner(query);
        },
      },
    );
    return { result, queries };
  };
  const at = "content[0]/";

  test("StateNumber's value gives number operators, StateText's text operators; the value is the result type", () => {
    const number = fillState("StateNumber", {
      subject: scope("value"),
      operator: literal("greater-than"),
      value: literal(2),
    });
    expect(number.queries).toEqual(["number"]);
    expect(
      filled(number.result).uncovered.filter(
        (row) => row.slot === `${at}operator` || row.slot === `${at}value`,
      ),
    ).toEqual([]);
    const spec = specializeTemplateV1(table("ValueCondition"), schema, "basis-1");
    expect(entry(spec, "operator", { subject: "number" })).toEqual({
      kind: "literal",
      candidates: ["equals", "not-equals", "greater-than", "less-than"],
      type: {
        kind: "literal-union",
        values: ["equals", "not-equals", "greater-than", "less-than"],
      },
    });
    expect(entry(spec, "value", { subject: "number" })).toEqual({
      kind: "literal",
      type: { kind: "number" },
    });
    const text = fillState("StateText", {
      subject: scope("value"),
      operator: literal("equals"),
      value: literal("draft"),
    });
    expect(text.queries).toEqual(["string"]);
    expect(entry(spec, "operator", { subject: "string" })).toMatchObject({
      candidates: ["equals", "not-equals"],
    });
    expect(
      fillState("StateText", {
        subject: scope("value"),
        operator: literal("greater-than"),
        value: literal("draft"),
      }).result,
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: `${at}operator`,
    });
    // Nullability is removed; literal-union members are candidates; dates take date operators.
    expect(entry(spec, "value", { subject: '"draft" | "done" | undefined' })).toEqual({
      kind: "literal",
      candidates: ["draft", "done"],
      type: { kind: "literal-union", values: ["draft", "done"] },
    });
    expect(entry(spec, "operator", { subject: "Date | null" })).toMatchObject({
      candidates: ["before", "after", "before-now", "after-now"],
    });
    expect(entry(spec, "value", { subject: "boolean | null | undefined" }).type).toEqual({
      kind: "boolean",
    });
    for (const subject of ["void", "string | number", "number | number", "() => number", '"a" |']) {
      expect(lookupTemplateSlotV1(spec, "operator", { subject })).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      });
    }
  });

  test("a string for a number subject, a null value or an action subject refuses KST_TEMPLATE_FILL_TYPE_MISMATCH; presence follows the operator", () => {
    expect(
      fillState("StateNumber", {
        subject: scope("value"),
        operator: literal("greater-than"),
        value: literal("2"),
      }).result,
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: `${at}value`,
    });
    expect(
      fillState("StateNumber", {
        subject: scope("value"),
        operator: literal("equals"),
        value: literal(null),
      }).result,
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: `${at}value`,
    });
    expect(
      fillState("StateNumber", {
        subject: scope("setValue"),
        operator: literal("equals"),
        value: literal(2),
      }).result,
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: `${at}subject`,
    });
    const complete = (condition: Record<string, TemplateFillValue>) =>
      libraryTemplateFillsV1(
        table("StateNumber"),
        {
          content: {
            kind: "child-list",
            items: [
              {
                table: table("ValueCondition"),
                fills: { subject: scope("value"), content: shown, ...condition },
              },
            ],
          },
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      );
    expect(complete({ operator: literal("equals") })).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: `${at}value`,
    });
    expect(complete({ operator: literal("before-now"), value: literal(2) })).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: `${at}value`,
    });
    expect(complete({ operator: literal("equals"), value: literal(2) })).toMatchObject({
      ok: true,
    });
  });

  test("a Date subject takes date operators and an ISO value lowered to new Date, covered", () => {
    const prepared = prepareTemplate(
      normalizeLibraryTemplateModuleV1(
        "templates/dated.tsx",
        `import type { JSX } from "@solidjs/web";
import { hole } from "karst/templates";
export function Dated() {
  const due: () => Date | undefined = () => undefined;
  return <div>{hole<JSX.Element>("content")}</div>;
}
`,
      ),
      "Dated",
      { templateOrigin: "library" },
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const fillDated = (condition: Record<string, TemplateFillValue>) =>
      fillTemplate(
        prepared.table,
        {
          content: {
            kind: "child-template",
            table: table("ValueCondition"),
            fills: { subject: scope("due"), content: shown, ...condition },
          },
        },
        {
          program: null,
          instanceKey: "dated",
          specialization: specializationLookup(),
          profile: "relaxed",
        },
      );
    const result = filled(fillDated({ operator: literal("before"), value: literal("2026-03-01") }));
    expect(
      result.uncovered.filter(
        (row) => row.slot === "content/operator" || row.slot === "content/value",
      ),
    ).toEqual([]);
    const source = [result.declaration, ...result.declarations.map((row) => row.declaration)]
      .map((node) => printTopLevelDecl(node, SINGLE_SOURCE_PRINT_SPECIFIERS))
      .join("\n");
    expect(source).toContain('"before", new Date("2026-03-01T00:00:00")');
    expect(
      fillDated({ operator: literal("greater-than"), value: literal("2026-03-01") }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "content/operator",
    });
    expect(
      fillDated({ operator: literal("after"), value: literal("March 7, 2026") }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "content/value",
    });
  });
});

describe("FieldSwitch, FieldCase and ValueCase", () => {
  const card = (label: string): TemplateFillValue => ({
    kind: "child-template",
    table: table("CountCard"),
    fills: { label: literal(label) },
  });
  const fieldCase = (condition: Record<string, TemplateFillValue>, label: string) => ({
    table: table("FieldCase"),
    fills: { record: scope("record"), content: card(label), ...condition },
  });
  /** A RecordDetail of projects whose one section is `section`. */
  const detail = (section: {
    table: TemplateSlotTable;
    fills: Record<string, TemplateFillValue>;
  }): Record<string, TemplateFillValue> => ({
    collection: literal("projects"),
    list: { kind: "child-template", table: table("RecordList"), fills: listFills("projects", {}) },
    detail: {
      kind: "child-template",
      table: table("RecordDetail"),
      fills: { id: scope("selectedId"), sections: { kind: "child-list", items: [section] } },
    },
  });
  const complete = (fills: Record<string, TemplateFillValue>) =>
    libraryTemplateFillsV1(table("Selection"), fills, schema, libraryTemplateIdentityV1(loaded));

  test("FieldCases receive RecordDetail's collection through FieldSwitch and render Match children of one Switch, covered", () => {
    const completed = complete(
      detail({
        table: table("FieldSwitch"),
        fills: {
          fallback: card("Other"),
          cases: {
            kind: "child-list",
            items: [
              fieldCase(
                { field: field("status"), operator: literal("equals"), value: literal("archived") },
                "Archived",
              ),
              fieldCase(
                { field: field("priority"), operator: literal("greater-than"), value: literal(2) },
                "Urgent",
              ),
            ],
          },
        },
      }),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const result = filled(
      fillTemplate(table("Selection"), completed.fills, {
        program: null,
        instanceKey: "switch",
        specialization: specializationLookup(),
        profile: "relaxed",
      }),
    );

    const caseSlots = new Set(
      ["field", "operator", "value", "collection"].flatMap((slot) =>
        [0, 1].map((index) => `detail/sections[0]/cases[${index}]/${slot}`),
      ),
    );
    expect(result.uncovered.filter((row) => caseSlots.has(row.slot))).toEqual([]);
    const source = [result.declaration, ...result.declarations.map((row) => row.declaration)]
      .map((node) => printTopLevelDecl(node, SINGLE_SOURCE_PRINT_SPECIFIERS))
      .join("\n");
    expect(source).toContain("<SolidSwitch");
    expect(source.match(/<Match\b/gu)).toHaveLength(2);
    expect(source.match(/data-collection="projects"/gu)).toHaveLength(2);
  });

  test("a case outside FieldSwitch refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at its slot, under Conditional or as a RecordDetail section", () => {
    const valueCase = {
      table: table("ValueCase"),
      fills: {
        subject: scope("value"),
        operator: literal("equals"),
        value: literal(1),
        content: card("One"),
      },
    };
    expect(
      complete(
        detail({
          table: table("Conditional"),
          fills: {
            when: scope("record"),
            content: {
              kind: "child-template",
              ...fieldCase(
                { field: field("status"), operator: literal("equals"), value: literal("archived") },
                "Archived",
              ),
            },
          },
        }),
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "detail/sections[0]/content",
    });
    expect(
      complete(
        detail(
          fieldCase(
            { field: field("status"), operator: literal("equals"), value: literal("archived") },
            "Archived",
          ),
        ),
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "detail/sections[0]",
    });
    expect(
      libraryTemplateFillsV1(
        table("StateNumber"),
        { content: { kind: "child-list", items: [valueCase] } },
        schema,
        libraryTemplateIdentityV1(loaded),
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "content[0]",
    });
    expect(
      libraryTemplateFillsV1(
        table("StateNumber"),
        {
          content: {
            kind: "child-list",
            items: [
              {
                table: table("FieldSwitch"),
                fills: { cases: { kind: "child-list", items: [valueCase] } },
              },
            ],
          },
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      ),
    ).toMatchObject({ ok: true });
    // A case is never a child of the other family.
    expect(
      libraryTemplateFillsV1(
        table("TabbedPanelsElement"),
        { children: { kind: "child-list", items: [valueCase] } },
        schema,
        libraryTemplateIdentityV1(loaded),
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "children[0]",
    });
  });
});

describe("shared DataSource views", () => {
  test("provides collection to table and count, exposes canonical rows, and keeps the server read in one loader", () => {
    const fills: Record<string, TemplateFillValue> = {
      collection: literal("projects"),
      where: literal({ status: { equals: "active" } }),
      sortField: field("priority"),
      sortDescending: literal(true),
      searchField: field("title"),
      limit: literal(5),
      views: {
        kind: "child-list",
        items: [
          {
            table: table("RowsTable"),
            fills: {
              rows: scope("rows"),
              titleField: field("title"),
              detailField: field("status"),
            },
          },
          {
            table: table("RowCount"),
            fills: { rows: scope("rows"), label: literal("Active projects") },
          },
        ],
      },
    };
    const completed = libraryTemplateFillsV1(
      table("DataSource"),
      fills,
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const views = completed.fills.views as Extract<TemplateFillValue, { kind: "child-list" }>;
    expect(views.items.map((view) => view.fills.collection)).toEqual([
      literal("projects"),
      literal("projects"),
    ]);
    const result = filled(
      fillTemplate(table("DataSource"), completed.fills, {
        program: null,
        instanceKey: "sharedRows",
        specialization: specializationLookup(),
      }),
    );
    expect(result.declarations.map((row) => row.slot)).toEqual(["views[0]"]);
    const source = [result.declaration, ...result.declarations.map((row) => row.declaration)]
      .map((declaration) => printTopLevelDecl(declaration, SINGLE_SOURCE_PRINT_SPECIFIERS))
      .join("\n");
    expect(source.match(/find\(/gu)).toHaveLength(1);
    expect(source).toContain('search === "" ? {} : { [searchField]: { contains: search } }');
    expect(source).toContain("limit: 5");
    expect(source).toMatch(/rows\d*\.length/u);
    expect(source).toContain("maximumFractionDigits: 20");
    const rows = table("DataSource")
      .slots.find((slot) => slot.id === "views")!
      .scope.find((binding) => binding.name === "rows")!;
    expect(rows.type).toMatchObject({
      kind: "opaque",
      text: "() => readonly Readonly<Record<string, unknown>>[] | undefined",
    });
    expect(
      table("DataSource")
        .slots.find((slot) => slot.id === "views")!
        .scope.map((binding) => binding.name),
    ).toEqual(expect.arrayContaining(["rows", "loading"]));
  });

  test("search fields must be text, and view fields belong to the provided collection", () => {
    const complete = (fills: Record<string, TemplateFillValue>) =>
      libraryTemplateFillsV1(
        table("DataSource"),
        {
          collection: literal("projects"),
          views: {
            kind: "child-list",
            items: [
              {
                table: table("RowsTable"),
                fills: {
                  rows: scope("rows"),
                  titleField: field("title"),
                  detailField: field("done"),
                },
              },
            ],
          },
          ...fills,
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      );
    const wrongSearch = complete({ searchField: field("priority") });
    if (!wrongSearch.ok) throw new Error(JSON.stringify(wrongSearch));
    expect(
      fillTemplate(table("DataSource"), wrongSearch.fills, {
        program: null,
        instanceKey: "wrongSearch",
        specialization: specializationLookup(),
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "searchField",
    });
    const completed = complete({});
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    expect(
      fillTemplate(table("DataSource"), completed.fills, {
        program: null,
        instanceKey: "wrongField",
        specialization: specializationLookup(),
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "views[0]/detailField",
    });
  });
});

describe("RowsEach per-row content", () => {
  test("RowsEach's content scope lists record, id and rowId with the existing templates' type texts", () => {
    const content = table("RowsEach").slots.find((slot) => slot.id === "content")!;
    expect(content).toMatchObject({ kind: "child-list", provides: "collection" });
    expect(
      content.scope.map((binding) => [
        binding.name,
        binding.type.kind === "opaque"
          ? { kind: binding.type.kind, text: binding.type.text }
          : binding.type,
      ]),
    ).toEqual([
      ["id", { kind: "opaque", text: "() => string | undefined" }],
      [
        "record",
        { kind: "opaque", text: "() => Readonly<Record<string, unknown>> | null | undefined" },
      ],
      ["rowId", { kind: "string" }],
    ]);
    expect(table("RowsEach").slots.find((slot) => slot.id === "rows")).toMatchObject({
      kind: "scope-binding",
      source: "schema-rows",
    });
  });

  const eachFills = (fieldValue: string): Record<string, TemplateFillValue> => ({
    collection: literal("projects"),
    views: {
      kind: "child-list",
      items: [
        {
          table: table("RowsEach"),
          fills: {
            rows: scope("rows"),
            layout: literal("grid"),
            emptyText: literal("No projects"),
            content: {
              kind: "child-list",
              items: [
                {
                  table: table("FieldValue"),
                  fills: {
                    record: scope("record"),
                    field: field(fieldValue),
                    label: literal("Title"),
                  },
                },
                {
                  table: table("InlineEditField"),
                  fills: { id: scope("id"), record: scope("record"), field: field("status") },
                },
                {
                  table: table("SetFieldAction"),
                  fills: {
                    rowId: scope("rowId"),
                    field: field("status"),
                    value: literal("archived"),
                  },
                },
                { table: table("RemoveRecordAction"), fills: { rowId: scope("rowId") } },
              ],
            },
          },
        },
      ],
    },
  });

  test("DataSource provides the collection through RowsEach; per-row bindings fill by exact type text", () => {
    const completed = libraryTemplateFillsV1(
      table("DataSource"),
      eachFills("title"),
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const each = (completed.fills.views as Extract<TemplateFillValue, { kind: "child-list" }>)
      .items[0]!;
    expect(each.fills).toMatchObject({
      collection: literal("projects"),
      rows: { kind: "scope-binding", name: "rows", collection: "projects" },
    });
    const items = (each.fills.content as Extract<TemplateFillValue, { kind: "child-list" }>).items;
    expect(items.map((item) => item.fills.collection)).toEqual(Array(4).fill(literal("projects")));
    expect(items[1]!.fills.input).toMatchObject({
      kind: "literal",
      value: { name: "status", input: "enum", options: ["active", "archived"] },
    });
    const queries: TemplateCheckerQuery[] = [];
    const result = filled(
      fillTemplate(table("DataSource"), completed.fills, {
        program: null,
        instanceKey: "rowsEach",
        specialization: specializationLookup(),
        installedChecker: (query) => {
          queries.push(query);
          return { ok: true };
        },
      }),
    );
    expect(result.uncovered).toEqual([]);
    expect(result.covered).toBe(true);
    // Accessor facts are opaque, so the grammar defers even an exact type match to the checker, as for
    // RecordDetail sections. Each accessor binding's type text equals its slot's; rowId is a string
    // the grammar checks itself.
    const bindings = queries.filter((query) => query.fill.kind === "Ident");
    expect([...new Set(bindings.map((query) => query.slot))].sort()).toEqual([
      "id",
      "record",
      "rows",
    ]);
    for (const query of bindings) {
      const bound = query.scope.find((binding) => binding.name === query.fill.atoms[0]);
      expect(bound?.type, query.slot).toMatchObject({
        kind: "opaque",
        text: (query.type.result as { readonly text: string }).text,
      });
    }
    expect(queries.map((query) => query.slot)).not.toContain("rowId");
    expect(result.declarations).toEqual([]);
    const source = printTopLevelDecl(result.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(source).toMatch(/keyed=\{\(?row\d*\)? => row\d*\.id\}/u);
    expect(source).toContain('["title"]');
    expect(source).toMatch(/data: \{ \["status"\]: value\d*\b/u);
    expect(source.match(/find\(/gu)).toHaveLength(1);
  });

  test("a row field outside the provided collection refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED at its RowsEach address", () => {
    const completed = libraryTemplateFillsV1(
      table("DataSource"),
      eachFills("done"),
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    expect(
      fillTemplate(table("DataSource"), completed.fills, {
        program: null,
        instanceKey: "rowsEachWrong",
        specialization: specializationLookup(),
      }),
    ).toMatchObject({
      kind: "refused",
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "views[0]/content[0]/field",
    });
  });
});

describe("pass-through glue forwards the provided collection and rows", () => {
  type Item = {
    readonly table: TemplateSlotTable;
    readonly fills: Readonly<Record<string, TemplateFillValue>>;
  };
  const one = (item: Item): TemplateFillValue => ({ kind: "child-template", ...item });
  const list = (item: Item): TemplateFillValue => ({ kind: "child-list", items: [item] });
  // Each wrapper holds the view; `path` is the view's fill address under DataSource's views.
  const wrappers: readonly (readonly [string, (view: Item) => Item, string])[] = [
    [
      "Conditional",
      (view) => ({
        table: table("Conditional"),
        fills: { when: scope("loading"), negate: literal(true), content: one(view) },
      }),
      "views[0]/content/",
    ],
    [
      "Boundary",
      (view) => ({ table: table("Boundary"), fills: { content: one(view) } }),
      "views[0]/content/",
    ],
    [
      "StateBoolean",
      (view) => ({ table: table("StateBoolean"), fills: { content: list(view) } }),
      "views[0]/content[0]/",
    ],
    [
      "CardElement",
      (view) => ({
        table: table("CardElement"),
        fills: {
          children: list({ table: table("CardContentElement"), fills: { children: one(view) } }),
        },
      }),
      "views[0]/children[0]/children/",
    ],
  ];
  const views: readonly (readonly [string, (wrong: boolean) => Item, string])[] = [
    [
      "RowsChart",
      (wrong) => ({
        table: table("RowsChart"),
        fills: {
          rows: scope("rows"),
          groupField: field(wrong ? "title" : "status"),
          label: literal("Projects"),
          kind: literal("bar"),
        },
      }),
      "groupField",
    ],
    [
      "RowsTable",
      (wrong) => ({
        table: table("RowsTable"),
        fills: {
          rows: scope("rows"),
          titleField: field("title"),
          detailField: field(wrong ? "done" : "status"),
        },
      }),
      "detailField",
    ],
    [
      "RowsEach",
      (wrong) => ({
        table: table("RowsEach"),
        fills: {
          rows: scope("rows"),
          layout: literal("stack"),
          emptyText: literal("None"),
          content: list({
            table: table("FieldValue"),
            fills: { record: scope("record"), field: field(wrong ? "done" : "title") },
          }),
        },
      }),
      "content[0]/field",
    ],
  ];
  const viewFills = (
    fills: Readonly<Record<string, TemplateFillValue>>,
    path: string,
  ): Readonly<Record<string, TemplateFillValue>> =>
    path
      .split("/")
      .filter((step) => step !== "")
      .reduce((current, step) => {
        const [, id, index] = /^([^[]+)(?:\[(\d+)\])?$/u.exec(step)!;
        const value = current[id!]!;
        return value.kind === "child-list"
          ? value.items[Number(index)]!.fills
          : (value as Extract<TemplateFillValue, { kind: "child-template" }>).fills;
      }, fills);
  for (const [wrapperName, wrap, path] of wrappers) {
    for (const [viewName, view, fieldSlot] of views) {
      test(`${viewName} under ${wrapperName} inside DataSource gets the rows collection; its field slots specialize`, () => {
        const complete = (wrong: boolean) =>
          libraryTemplateFillsV1(
            table("DataSource"),
            { collection: literal("projects"), views: list(wrap(view(wrong))) },
            schema,
            libraryTemplateIdentityV1(loaded),
          );
        const completed = complete(false);
        if (!completed.ok) throw new Error(JSON.stringify(completed));
        expect(viewFills(completed.fills, path)).toMatchObject({
          collection: literal("projects"),
          rows: { kind: "scope-binding", name: "rows", collection: "projects" },
        });
        expect(
          fillTemplate(table("DataSource"), completed.fills, {
            program: null,
            instanceKey: `pass${wrapperName}${viewName}`,
            specialization: specializationLookup(),
          }),
        ).toMatchObject({ kind: "filled" });
        const wrong = complete(true);
        if (!wrong.ok) throw new Error(JSON.stringify(wrong));
        expect(
          fillTemplate(table("DataSource"), wrong.fills, {
            program: null,
            instanceKey: `wrong${wrapperName}${viewName}`,
            specialization: specializationLookup(),
          }),
        ).toMatchObject({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          slot: `${path}${fieldSlot}`,
        });
      });
    }
  }

  test("a RecordList over another collection under Conditional inside Selection refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED", () => {
    const selection = (collection: string) =>
      libraryTemplateFillsV1(
        table("Selection"),
        {
          collection: literal("projects"),
          list: one({
            table: table("Conditional"),
            fills: {
              when: scope("selectedId"),
              negate: literal(true),
              content: one({ table: table("RecordList"), fills: listFills(collection, {}) }),
            },
          }),
          detail: one({ table: table("RecordDetail"), fills: { id: scope("selectedId") } }),
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      );
    expect(selection("tasks")).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "list/content/collection",
      upstream: { collection: "projects" },
    });
    expect(selection("projects")).toMatchObject({ ok: true });
  });

  test("a wrapper that binds its own rows local forwards neither the rows source nor the collection", () => {
    const module = normalizeLibraryTemplateModuleV1(
      "templates/shadow-rows.tsx",
      `
      import type { JSX } from "@solidjs/web";
      import { hole } from "karst/templates";
      export function ShadowRows() {
        const rows = () => [];
        return <div>{rows().length}{hole<JSX.Element>("content", { doc: "Content." })}</div>;
      }
    `,
    );
    const prepared = prepareTemplate(module, "ShadowRows", { templateOrigin: "library" });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const shadow = prepared.table;
    const identity = libraryTemplateIdentityV1(loaded);
    const result = libraryTemplateFillsV1(
      table("DataSource"),
      {
        collection: literal("projects"),
        views: list({
          table: shadow,
          fills: {
            content: one({
              table: table("RowsTable"),
              fills: {
                rows: scope("rows"),
                titleField: field("title"),
                detailField: field("status"),
              },
            }),
          },
        }),
      },
      schema,
      (candidate) => (candidate === shadow ? "ShadowRows" : identity(candidate)),
    );
    expect(JSON.stringify(result)).not.toContain('"collection":"projects","kind":"scope-binding"');
    if (result.ok)
      expect(viewFills(result.fills, "views[0]/content/")).not.toMatchObject({
        collection: literal("projects"),
      });
  });
});

describe("schema-checked server where", () => {
  // Prepared from source, so the named-source proof does not depend on regenerated tables.
  let whereTable: TemplateSlotTable;
  beforeAll(() => {
    const module = normalizeLibraryTemplateModuleV1(
      "templates/where-test.tsx",
      `
      import { type CollectionName, type Where, count } from "karst/db";
      import { hole } from "karst/templates";
      export function WhereTest() {
        const load = async () => {
          "use server";
          return count({ collection: hole<CollectionName>("collection"),
            where: hole<Where<CollectionName>>("where", { of: "collection", from: "where" }) ?? {} });
        };
        return <div>{load()}</div>;
      }
    `,
    );
    const prepared = prepareTemplate(module, "WhereTest", { templateOrigin: "library" });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    whereTable = prepared.table;
  });
  const complete = (collection: string, value?: JsonValue) => {
    const result = libraryTemplateFillsV1(
      whereTable,
      {
        collection: literal(collection),
        ...(value === undefined ? {} : { where: literal(value) }),
      },
      schema,
      (table) => (table === whereTable ? "WhereTest" : undefined),
    );
    return result;
  };

  test("accepts scalar operators, stored relationship ids and nested boolean groups; omission stays optional", () => {
    expect(complete("projects")).toMatchObject({ ok: true });
    expect(complete("projects")).not.toHaveProperty("fills.where");
    const accepted: readonly JsonValue[] = [
      {},
      {
        status: { equals: "active", not_equals: null },
        priority: { greater_than_equal: 3, less_than: 10 },
      },
      {
        title: { contains: "invoice", like: "inv%", not_like: "%paid" },
        ownerId: { in: ["user-1"], exists: true },
      },
      {
        and: [
          { status: { in: ["active", "archived"] } },
          { or: [{ priority: { equals: null } }, { id: { not_in: [] } }] },
        ],
      },
      { meta: { equals: { label: "invoice", tags: [1, true] } } },
      // A bare value is `equals`, as Where and the db take it.
      { ownerId: "user-1", status: "active", priority: null, or: [{ priority: 3 }] },
    ];
    for (const value of accepted)
      expect(complete("projects", value)).toMatchObject({
        ok: true,
        fills: { where: literal(value) },
      });
    expect(
      complete("tasks", {
        done: { equals: false },
        due: { exists: true },
        attachment: { exists: false },
      }),
    ).toMatchObject({ ok: true });
    // A date takes a window of whole days from today, as the db reads it.
    const windows: readonly JsonValue[] = [
      { from: -6 },
      { to: -1 },
      { from: 0, to: 6 },
      { from: -36_500 },
    ];
    for (const days of windows)
      expect(complete("tasks", { due: { days } }), JSON.stringify(days)).toMatchObject({
        ok: true,
        fills: { where: literal({ due: { days } }) },
      });
    // Or of whole calendar months from this one.
    const months: readonly JsonValue[] = [
      { from: 0, to: 0 },
      { from: -1, to: -1 },
      { to: -1 },
      { from: -1_200 },
    ];
    for (const window of months)
      expect(complete("tasks", { due: { months: window } }), JSON.stringify(window)).toMatchObject({
        ok: true,
        fills: { where: literal({ due: { months: window } }) },
      });
  });

  test.each([
    ["projects", null, "where"],
    ["projects", [], "where"],
    ["projects", { unknown: { equals: "active" } }, "where.unknown"],
    ["projects", { owner: { name: { equals: "Alice" } } }, "where.owner"],
    ["projects", { tasks: { some: {} } }, "where.tasks"],
    ["projects", { status: {} }, "where.status"],
    ["projects", { status: { in: ["active", "deleted"] } }, "where.status.in.1"],
    ["projects", { status: { contains: "active" } }, "where.status.contains"],
    ["projects", { priority: { equals: "3" } }, "where.priority.equals"],
    ["projects", { priority: { equals: Infinity } }, "where.priority.equals"],
    ["projects", { priority: { greater_than: null } }, "where.priority.greater_than"],
    ["projects", { title: { in: [null] } }, "where.title.in.0"],
    ["projects", { ownerId: { contains: "user" } }, "where.ownerId.contains"],
    ["projects", { id: { contains: "record" } }, "where.id.contains"],
    ["projects", { or: {} }, "where.or"],
    [
      "projects",
      { and: [{ or: [{ priority: { exists: "true" } }] }] },
      "where.and.0.or.0.priority.exists",
    ],
    ["tasks", { due: { equals: "2026-10-04" } }, "where.due.equals"],
    ["tasks", { due: { days: {} } }, "where.due.days"],
    ["tasks", { due: { days: { from: 1.5 } } }, "where.due.days"],
    ["tasks", { due: { days: { from: 2, to: 1 } } }, "where.due.days"],
    ["tasks", { due: { days: { from: -36_501 } } }, "where.due.days"],
    ["tasks", { due: { days: { since: -7 } } }, "where.due.days"],
    ["tasks", { title: { days: { from: -7 } } }, "where.title.days"],
    ["tasks", { due: { months: {} } }, "where.due.months"],
    ["tasks", { due: { months: { from: 0.5 } } }, "where.due.months"],
    ["tasks", { due: { months: { from: 0, to: -1 } } }, "where.due.months"],
    ["tasks", { due: { months: { from: -1_201 } } }, "where.due.months"],
    ["tasks", { due: { months: { from: 0 }, days: { from: 0 } } }, "where.due.months"],
    ["tasks", { title: { months: { from: 0 } } }, "where.title.months"],
    ["tasks", { done: { equals: 1 } }, "where.done.equals"],
    ["tasks", { attachment: { equals: "blob" } }, "where.attachment.equals"],
    // A bare value refuses at its field: one that does not fit, or on a field without `equals`
    // (json data, blob, date), or under a relation's name rather than its stored key.
    ["projects", { status: "deleted" }, "where.status"],
    ["projects", { status: ["active"] }, "where.status"],
    ["projects", { meta: "x" }, "where.meta"],
    ["projects", { owner: "user-1" }, "where.owner"],
    ["tasks", { attachment: "blob" }, "where.attachment"],
    ["tasks", { due: "2026-10-04" }, "where.due"],
  ] satisfies readonly [string, JsonValue, string][])(
    "refuses %s %j with the exact repair path %s",
    (collection, value, path) => {
      expect(complete(collection, value)).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: path,
        upstream: { collection },
        repair: { id: "fix-template-fill", params: { slot: path, upstream: { collection } } },
      });
    },
  );

  test("RecordList prints one RecordListView with render props; loadFilterOptions only with a relationship filter; no titleHref while titleLinks is false", () => {
    const print = (filterFields?: JsonValue, more: Record<string, unknown> = {}) => {
      const completed = libraryTemplateFillsV1(
        table("RecordList"),
        {
          ...listFills("tasks", { rowActions: child("RemoveRecordAction", {}) }),
          ...(filterFields === undefined ? {} : { filterFields: literal(filterFields) }),
          ...(more as Record<string, never>),
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      );
      if (!completed.ok) throw new Error(JSON.stringify(completed));
      const done = filled(
        fillTemplate(table("RecordList"), completed.fills, {
          program: null,
          instanceKey: "view",
          specialization: specializationLookup(),
        }),
      );
      return printTopLevelDecl(done.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
    };
    const plain = print();
    expect(plain.match(/<RecordListView\b/gu)).toHaveLength(1);
    expect(plain).not.toMatch(/<(?:DataTable|RecordCards|FilterBar)\b/u);
    // The read's result is passed as it is: no cast of the page and no annotated field parameter.
    expect(plain).not.toContain("(field: {");
    expect(plain).toContain(
      "page={(filters: Readonly<Record<string, unknown>>, search: string) => load(search, filters)}",
    );
    // The list keeps its filters and search in the URL's query; urlFilters prints only when filled.
    expect(plain).toContain("const [searchParams, setSearchParams] = useSearchParams();");
    expect(plain).toContain("searchParams={searchParams}");
    expect(plain).toContain("onSearchParamsChange={setSearchParams}");
    expect(plain).not.toContain("urlFilters");
    expect(print(undefined, { urlFilters: literal(false) })).toContain("urlFilters={false}");
    // No search: RecordListView gets neither a query nor a searchKey, and the read searches nothing.
    expect(plain).not.toMatch(/\b(?:query|searchKey|searchPlaceholder)=/u);
    expect(plain).not.toContain("contains: search");
    // searchField alone: RecordListView searches by its own box, and the read by that field.
    const searched = print(undefined, { searchField: field("title") });
    expect(searched).toContain('const searchField = "title";');
    expect(searched).toContain("{ [searchField]: { contains: search } }");
    expect(searched).toContain('searchKey="title"');
    expect(searched).not.toMatch(/\b(?:query|searchPlaceholder)=/u);
    // A bound query, such as a Filter's, is the search text.
    const filter = libraryTemplateFillsV1(
      table("Filter"),
      {
        collection: literal("tasks"),
        content: {
          kind: "child-template",
          table: table("RecordList"),
          fills: {
            ...listFills("tasks", { rowActions: child("RemoveRecordAction", {}) }),
            searchField: field("title"),
            query: scope("query"),
          },
        },
      },
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!filter.ok) throw new Error(JSON.stringify(filter));
    const bound = filled(
      fillTemplate(table("Filter"), filter.fills, {
        program: null,
        instanceKey: "view",
        specialization: specializationLookup(),
      }),
    );
    const boundSource = [bound.declaration, ...bound.declarations.map((row) => row.declaration)]
      .map((declaration) => printTopLevelDecl(declaration, SINGLE_SOURCE_PRINT_SPECIFIERS))
      .join("\n");
    expect(boundSource).toContain("{ [searchField]: { contains: search } }");
    expect(boundSource).toMatch(/\bquery=\{/u);
    expect(boundSource).toContain('searchKey="title"');
    expect(plain).toContain(
      "rowActions={(rowId: string, row: Readonly<Record<string, unknown>>) =>",
    );
    expect(plain).toContain("bulkActions={(selectedIds: () => readonly string[]) =>");
    expect(plain).toContain(
      'titleHref={(row: Readonly<Record<string, unknown>> & { readonly id: string }) => recordHref("tasks", row, currentPath())}',
    );
    expect(plain).not.toContain("loadFilterOptions");
    const related = print([{ name: "projectId", label: "Project", kind: "relationship" }]);
    expect(related).toContain("loadFilterOptions={(field: string) =>");
    expect(related).toContain('relationshipOptions({ collection: "tasks", field: name as never })');
    // titleLinks false leaves titleHref out, and a supplied titleLinked is replaced by the derived one.
    const plainTitles = print(undefined, {
      titleLinks: literal(false),
      titleLinked: literal(true),
    });
    expect(plainTitles).toContain("titleLinks={false}");
    expect(plainTitles).not.toContain("titleHref");
    expect(plainTitles).not.toContain("recordHref");
    expect(print(undefined, { titleLinks: literal(true) })).toContain(
      'titleHref={(row: Readonly<Record<string, unknown>> & { readonly id: string }) => recordHref("tasks", row, currentPath())}',
    );
  });

  test("RecordList filters and sorts on the server before limiting; CountCard uses the same where", () => {
    const where = { status: { equals: "active" } };
    const fills = {
      ...listFills("projects", {}),
      where: literal(where),
      sortField: field("priority"),
      sortDescending: literal(true),
      limit: literal(10),
    };
    const completed = libraryTemplateFillsV1(
      table("RecordList"),
      fills,
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const result = filled(
      fillTemplate(table("RecordList"), completed.fills, {
        program: null,
        instanceKey: "serverRead",
        specialization: specializationLookup(),
      }),
    );
    const source = printTopLevelDecl(result.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(source).toContain('const scoped = [{ status: { equals: "active" } }];');
    // The bar's filters pass the catalog's shape check before they reach find (helpers S2).
    expect(source).toContain("const barWhere = filterBarWhere(filters);");
    expect(source).toContain("where: { and: [...scoped, barWhere] }");
    expect(source).not.toContain("KST_COLLECTION_OPERATION_INVALID");
    expect(result.imports).toContainEqual(
      expect.objectContaining({
        local: "filterBarWhere",
        imported: "filterBarWhere",
        source: { kind: "package", specifier: "karst/catalog/logic" },
      }),
    );
    expect(source).toContain('const direction: "asc" | "desc" = "desc";');
    expect(source).toContain("limit: 10");
    // No rows are filtered on the client.
    expect(source).not.toContain(".filter(");
    expect(result.uncovered.map((row) => row.slot)).toEqual(["where"]);

    const count = filled(
      fillTemplate(
        table("CountCard"),
        {
          collection: literal("projects"),
          label: literal("Active projects"),
          where: literal(where),
        },
        {
          program: null,
          instanceKey: "serverCount",
          specialization: specializationLookup(),
        },
      ),
    );
    expect(printTopLevelDecl(count.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS)).toContain(
      'where: { and: [{ status: { equals: "active" } }] }',
    );
    expect(count.uncovered.map((row) => row.slot)).toEqual(["where"]);
  });
});

describe("create plans from createCandidatesV1", () => {
  test("CSV import reuses create-fields and emits one transactional createMany call", () => {
    const completed = libraryTemplateFillsV1(
      table("ImportCsvAction"),
      { collection: literal("projects") },
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const plan = createPlan(schema.collections.projects!);
    if (!plan.ok) throw new Error(JSON.stringify(plan));
    expect(completed.fills.fields).toEqual(plan.fills.fields);
    const result = filled(
      fillTemplate(table("ImportCsvAction"), completed.fills, {
        program: null,
        instanceKey: "csvImport",
        specialization: specializationLookup(),
      }),
    );
    const source = printTopLevelDecl(result.declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
    expect(source.match(/createMany\(/gu)).toHaveLength(1);
    expect(source).not.toContain("for (");
    expect(source).toContain('collection: "projects"');
  });

  test("projects: inputs for required and optional fields, optional relationship omitted", () => {
    expect(createPlan(schema.collections.projects!)).toEqual({
      ok: true,
      template: "CreateRecordAction",
      fills: {
        collection: literal("projects"),
        // Declaration order, readable labels.
        fields: literal([
          { name: "title", label: "Title", input: "text", required: true },
          {
            name: "status",
            label: "Status",
            input: "enum",
            required: true,
            options: ["active", "archived"],
            colors: [
              { value: "active", color: "blue" },
              { value: "archived", color: "green" },
            ],
          },
          { name: "priority", label: "Priority", input: "number", required: false },
        ]),
      },
    });
  });

  test("a form that takes links gets a picker entry per relationship; without links a required one has no input", () => {
    expect(createPlan(withoutBlob(), { links: true })).toEqual({
      ok: true,
      template: "CreateRecordAction",
      fills: {
        collection: literal("tasks"),
        fields: literal([
          { name: "title", label: "Title", input: "text", required: true },
          { name: "done", label: "Done", input: "boolean", required: false },
          { name: "due", label: "Due", input: "date", required: false },
          {
            name: "projectId",
            label: "Project",
            input: "relationship",
            required: true,
            collection: "projects",
          },
        ]),
      },
    });
    // An optional link is an entry too.
    const projects = createPlan(schema.collections.projects!, { links: true });
    expect(
      projects.ok && (projects.fills.fields as unknown as { value: JsonValue[] }).value.at(-1),
    ).toEqual({
      name: "ownerId",
      label: "Owner",
      input: "relationship",
      required: false,
      collection: "users",
    });
    expect(createPlan(withoutBlob())).toMatchObject({
      ok: false,
      code: "KST_CREATE_ACTION_FIELD_UNFILLED",
      collection: "tasks",
      fields: ["projectId"],
    });
  });

  test("literals become fixed fields: a relationship row id, core values and JSON", () => {
    const plan = createPlan(withoutBlob(), {
      literals: { projectId: "p-1", title: "Seed", done: true },
    });
    expect(plan).toMatchObject({ ok: true, template: "CreateRecordAction" });
    expect(plan.ok && plan.fills.fields).toEqual(
      literal([
        { name: "title", label: "Title", fixed: "Seed" },
        { name: "done", label: "Done", fixed: true },
        { name: "due", label: "Due", input: "date", required: false },
        { name: "projectId", label: "Project", fixed: "p-1" },
      ]),
    );
    const events = createPlan(schema.collections.events!, {
      literals: { payload: { kind: "seed" } },
    });
    expect(events.ok && events.fills.fields).toEqual(
      literal([
        { name: "payload", label: "Payload", fixed: { kind: "seed" } },
        { name: "at", label: "At", input: "date", required: true },
        { name: "label", label: "Label", input: "text", required: false },
      ]),
    );
    expect(
      createPlan(schema.collections.projects!, { literals: { status: "archived" } }),
    ).toMatchObject({ ok: true });
  });

  test("a literal for blob, unknown, date or mistyped fields refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED naming the field", () => {
    const refusal = (literals: Record<string, JsonValue>, key: string) =>
      expect(createPlan(schema.collections.tasks!, { literals })).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: `fields.${key}`,
        upstream: { collection: "tasks" },
      });
    refusal({ attachment: "blob" }, "attachment");
    refusal({ nope: 1 }, "nope");
    refusal({ due: "2026-10-03" }, "due");
    refusal({ title: 3 }, "title");
    expect(
      createPlan(schema.collections.projects!, { literals: { status: "deleted" } }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "fields.status",
    });
  });

  test("KST_CREATE_ACTION_FIELD_UNFILLED names every required field without an input or literal", () => {
    expect(createPlan(schema.collections.events!)).toEqual({
      ok: false,
      code: "KST_CREATE_ACTION_FIELD_UNFILLED",
      collection: "events",
      fields: ["payload"],
      repair: { id: "supply-create-fields", params: { collection: "events", fields: ["payload"] } },
    });
    // A required blob and a required JSON field are both reported; so is each required
    // relationship of a form that takes no links.
    const crowded = {
      key: "links",
      descriptors: {
        file: { type: "blob", required: true },
        data: { type: "json", required: true },
        from: { type: "relationship", collection: "projects", required: true },
        to: { type: "relationship", collection: "users", required: true },
      },
    } as const;
    expect(createPlan(crowded)).toMatchObject({
      ok: false,
      code: "KST_CREATE_ACTION_FIELD_UNFILLED",
      fields: ["data", "file", "fromId", "toId"],
    });
    expect(createPlan(crowded, { links: true })).toMatchObject({
      ok: false,
      code: "KST_CREATE_ACTION_FIELD_UNFILLED",
      fields: ["data", "file"],
    });
    const two = {
      key: "links",
      descriptors: { from: crowded.descriptors.from, to: crowded.descriptors.to },
    };
    expect(createPlan(two, { links: true, literals: { toId: "u-1" } })).toEqual({
      ok: true,
      template: "CreateRecordAction",
      fills: {
        collection: literal("links"),
        fields: literal([
          {
            name: "fromId",
            label: "From",
            input: "relationship",
            required: true,
            collection: "projects",
          },
          { name: "toId", label: "To", fixed: "u-1" },
        ]),
      },
    });
  });

  /** CreateRecordAction over projects with its sources completed. */
  const completeCreate = (fills: Record<string, TemplateFillValue>) =>
    libraryTemplateFillsV1(
      table("CreateRecordAction"),
      { collection: literal("projects"), ...fills },
      schema,
      libraryTemplateIdentityV1(loaded),
    );
  const step = (label: string, ...fields: JsonValue[]) => ({ label, fields });

  test("omitted steps print the current source; a valid partition reaches the form", () => {
    const authored = readFileSync(
      resolve(process.cwd(), "packages/catalog/src/templates/create.tsx"),
      "utf8",
    );
    // The attribute spans several lines; remove it up to the next attribute.
    const withoutSteps = authored.replace(/\n {6}steps=\{hole<[\s\S]*?(?=\n {6}run=)/u, "");
    expect(withoutSteps).not.toBe(authored);
    const before = prepareTemplate(
      normalizeLibraryTemplateModuleV1("templates/create.tsx", withoutSteps),
      "CreateRecordAction",
      { templateOrigin: "library" },
    );
    if (!before.ok) throw new Error(JSON.stringify(before));
    const print = (
      template: TemplateSlotTable,
      fills: Readonly<Record<string, TemplateFillValue>>,
    ) =>
      printTopLevelDecl(
        filled(fillTemplate(template, fills, { program: null, instanceKey: "create" })).declaration,
        SINGLE_SOURCE_PRINT_SPECIFIERS,
      );
    const omitted = completeCreate({});
    if (!omitted.ok) throw new Error(JSON.stringify(omitted));
    expect(omitted.fills).not.toHaveProperty("steps");
    expect(print(table("CreateRecordAction"), omitted.fills)).toBe(
      print(before.table, omitted.fills),
    );
    // The default list holds the optional owner link, so a step names it.
    const steps = literal([
      step("Basics", "title", "status"),
      step("Details", "priority", "ownerId"),
    ]);
    const partitioned = completeCreate({ steps });
    if (!partitioned.ok) throw new Error(JSON.stringify(partitioned));
    expect(partitioned.fills.steps).toEqual(steps);
    expect(print(table("CreateRecordAction"), partitioned.fills)).toMatch(
      /steps=\{\[\{[^]*"Basics"[^]*"priority"[^]*\}\]\}/u,
    );
  });

  test("steps refuse KST_TEMPLATE_FILL_COMBINATION_UNLISTED at the list, a step, a step's name or an uncovered input", () => {
    expect(
      completeCreate({ steps: literal([step("All", "title", "status", "priority")]) }),
    ).toEqual({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "steps",
      upstream: { collection: "projects" },
      repair: {
        id: "fix-template-fill",
        params: { slot: "steps", upstream: { collection: "projects" } },
      },
    });
    for (const [steps, slot] of [
      [[], "steps"],
      ["Basics", "steps"],
      [[step("", "title"), step("Rest", "status", "priority")], "steps.0"],
      [[step(" ", "title"), step("Rest", "status", "priority")], "steps.0"],
      [[step("Title"), step("Rest", "title", "status", "priority")], "steps.0"],
      [[step("Title", "title"), null], "steps.1"],
      [[step("Title", "title"), step("Rest", "status", 3)], "steps.1"],
      [[step("Title", "title"), step("Rest", "status", "nope")], "steps.1.nope"],
      [[step("Title", "title", "id"), step("Rest", "status", "priority")], "steps.0.id"],
      [[step("Title", "title", "status"), step("Rest", "priority", "title")], "steps.1.title"],
      [[step("Title", "title", "title"), step("Rest", "status", "priority")], "steps.0.title"],
      [[{ label: 3, fields: ["title"] }, step("Rest", "status", "priority")], "steps.0"],
      [[step("Title", "title"), step("Status", "status")], "steps.priority"],
      [[step("Title", "title"), step("Priority", "priority")], "steps.status"],
    ] as const) {
      expect(
        completeCreate({ steps: literal(steps as JsonValue) }),
        JSON.stringify(steps),
      ).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot,
        upstream: { collection: "projects" },
      });
    }
    expect(completeCreate({ steps: field("title") })).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "steps",
    });
    // A fixed entry is never asked, so no step names it.
    const fields = literal([
      { name: "title", label: "Title", input: "text", required: true },
      { name: "status", label: "Status", fixed: "active" },
      { name: "priority", label: "Priority", input: "number", required: false },
    ]);
    expect(
      completeCreate({
        fields,
        steps: literal([step("Title", "title"), step("Rest", "priority", "status")]),
      }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "steps.1.status",
    });
    expect(
      completeCreate({
        fields,
        steps: literal([step("Title", "title"), step("Rest", "priority")]),
      }),
    ).toMatchObject({ ok: true });
    // Inside a list toolbar the path carries the child's address.
    expect(
      libraryTemplateFillsV1(
        table("RecordList"),
        listFills("projects", {
          toolbarActions: toolbar("CreateRecordAction", {
            steps: literal([step("Title", "title"), step("Status", "status")]),
          }),
        }),
        schema,
        libraryTemplateIdentityV1(loaded),
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "toolbarActions[0]/steps.priority",
      upstream: { collection: "projects" },
    });
  });

  test("steps partition the inputs left by an owner field or a caller subset of fields", () => {
    // The owner is stamped on the server and has no input, with default or caller fields.
    const owned = { ownerField: field("title") };
    const status = {
      name: "status",
      label: "Status",
      input: "enum",
      required: true,
      options: ["active", "archived"],
      colors: [
        { value: "active", color: "blue" },
        { value: "archived", color: "green" },
      ],
    };
    const priority = { name: "priority", label: "Priority", input: "number", required: false };
    // The default list also holds the owner link; the caller subset does not.
    for (const [fields, rest] of [
      [{}, ["priority", "ownerId"]],
      [{ fields: literal([status, priority]) }, ["priority"]],
    ] as [Record<string, TemplateFillValue>, string[]][]) {
      expect(
        completeCreate({
          ...owned,
          ...fields,
          steps: literal([step("Status", "status"), step("Priority", ...rest)]),
        }),
      ).toMatchObject({ ok: true });
      expect(
        completeCreate({
          ...owned,
          ...fields,
          steps: literal([step("Status", "status", "title"), step("Priority", ...rest)]),
        }),
      ).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: "steps.0.title",
      });
    }
    // A caller subset without the optional priority: steps cover exactly the subset.
    const subset = {
      fields: literal([status, { name: "title", label: "Title", input: "text", required: true }]),
    };
    expect(
      completeCreate({
        ...subset,
        steps: literal([step("Title", "title"), step("Status", "status")]),
      }),
    ).toMatchObject({ ok: true });
    expect(
      completeCreate({
        ...subset,
        steps: literal([step("Title", "title"), step("Status", "status", "priority")]),
      }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "steps.1.priority",
    });
  });
});

describe("edit fields and source-authored update action", () => {
  test("offers scalar inputs with edit required flags and omits fields without inputs", () => {
    expect(libraryEditFieldsV1(schema.collections.projects!)).toEqual([
      { name: "title", label: "Title", input: "text", required: true },
      {
        name: "status",
        label: "Status",
        input: "enum",
        required: true,
        options: ["active", "archived"],
        colors: [
          { value: "active", color: "blue" },
          { value: "archived", color: "green" },
        ],
      },
      { name: "priority", label: "Priority", input: "number", required: false },
    ]);
    expect(libraryEditFieldsV1(schema.collections.tasks!)).toEqual([
      { name: "title", label: "Title", input: "text", required: true },
      { name: "done", label: "Done", input: "boolean", required: false },
      { name: "due", label: "Due", input: "date", required: false },
    ]);
    // Unlike create, update must not clear a required field just because it has a default.
    expect(libraryEditFieldsV1(schema.collections.events!)).toEqual([
      { name: "at", label: "At", input: "date", required: true },
      { name: "label", label: "Label", input: "text", required: true },
    ]);
  });

  test("offers no stamped date: its writes set it", () => {
    expect(
      libraryEditFieldsV1({
        key: "tickets",
        descriptors: {
          title: { type: "text", required: true },
          status: { type: "enum", values: ["open", "resolved"], required: true },
          createdAt: { type: "date", required: false, stampWhen: "create" },
          resolvedAt: { type: "date", required: false, stampWhen: { status: "resolved" } },
        },
      }).map((field) => field.name),
    ).toEqual(["title", "status"]);
  });

  test("a form that takes links gets each relationship under its stored key, in declaration order", () => {
    expect(libraryEditFieldsV1(schema.collections.projects!, { links: true })).toEqual([
      { name: "title", label: "Title", input: "text", required: true },
      {
        name: "status",
        label: "Status",
        input: "enum",
        required: true,
        options: ["active", "archived"],
        colors: [
          { value: "active", color: "blue" },
          { value: "archived", color: "green" },
        ],
      },
      { name: "priority", label: "Priority", input: "number", required: false },
      {
        name: "ownerId",
        label: "Owner",
        input: "relationship",
        required: false,
        collection: "users",
      },
    ]);
    expect(libraryEditFieldsV1(schema.collections.tasks!, { links: true }).at(-1)).toEqual({
      name: "projectId",
      label: "Project",
      input: "relationship",
      required: true,
      collection: "projects",
    });
  });

  test("completes edit-fields and derives both server calls from one collection, without a confirmation", () => {
    const { fills, result } = composed("projects", { rowActions: child("EditRecordAction", {}) });
    expect(childFills(fills, "rowActions")).toMatchObject({
      collection: literal("projects"),
      fields: literal(libraryEditFieldsV1(schema.collections.projects!, { links: true })),
    });
    const source = printTopLevelDecl(filled(result).declaration, SINGLE_SOURCE_PRINT_SPECIFIERS);
    // One edit form element; the label default lives in the composite, so no label prints.
    expect(source.match(/<CreateRecordForm\b/gu)).toHaveLength(1);
    expect(source).toMatch(
      /<CreateRecordForm fields=\{\[\{[^]*\}\]\} loadOptions=\{\(field: string\) =>/u,
    );
    const form = source.slice(source.indexOf("<CreateRecordForm"));
    expect(form.slice(0, form.indexOf("/>"))).not.toMatch(/\blabel=/u);
    expect(form.slice(0, form.indexOf(" loadOptions="))).not.toContain(" as ");
    expect(source).not.toContain(".map((field)");
    // The owner link's picker loads the options of the form collection's link by name.
    expect(source.match(/collection: "users"/gu)).toHaveLength(1);
    expect(source).toContain(
      'relationshipOptions({ collection: "projects", field: name as never })',
    );
    expect(source).not.toContain("confirmationPrefix");
    expect(source).toContain("loadInitialValues=");
    expect(source).toContain("findById(");
    expect(source).toContain("update(");
    expect(source).toContain("The record no longer exists.");
    expect(childFills(fills, "rowActions")).not.toHaveProperty("confirmationPrefix");
    // A filled label is one attribute: the button text and the dialog title.
    const labelled = composed("projects", {
      rowActions: child("EditRecordAction", { label: literal("Rename") }),
    });
    const relabelled = printTopLevelDecl(
      filled(labelled.result).declaration,
      SINGLE_SOURCE_PRINT_SPECIFIERS,
    );
    expect(relabelled.match(/label="Rename"/gu)).toHaveLength(1);
  });

  test("accepts a subset and custom labels; refuses mismatched, duplicate or non-input fields", () => {
    const complete = (fields: JsonValue) =>
      libraryTemplateFillsV1(
        table("EditRecordAction"),
        {
          collection: literal("projects"),
          fields: literal(fields),
          rowId: scope("rowId"),
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      );
    const title = { name: "title", label: "Project title", input: "text", required: true };
    const owner = {
      name: "ownerId",
      label: "Lead",
      input: "relationship",
      required: false,
      collection: "users",
    };
    expect(complete([title])).toMatchObject({ ok: true, fills: { fields: literal([title]) } });
    expect(complete([])).toMatchObject({ ok: true, fills: { fields: literal([]) } });
    expect(complete([owner, title])).toMatchObject({
      ok: true,
      fills: { fields: literal([owner, title]) },
    });
    expect(complete([{ ...owner, collection: "projects" }])).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "fields.ownerId.collection",
      repair: { params: { actual: "projects", expected: "users" } },
    });
    for (const fields of [
      [{ ...title, input: "number" }],
      [{ ...title, required: false }],
      [{ ...title, fixed: "Seed" }],
      [title, title],
      [{ name: "ownerId", label: "Owner", input: "relationship", required: false }],
      [{ ...owner, name: "owner" }],
      [{ ...owner, input: "text" }],
      [{ name: "meta", label: "Metadata", input: "text", required: false }],
      [{ name: "id", label: "Id", input: "text", required: true }],
      [{ name: "status", label: "Status", input: "enum", required: true, options: ["deleted"] }],
      [{ name: "status", label: "Status", input: "enum", required: true }],
      [null],
    ]) {
      expect(complete(fields)).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        upstream: { collection: "projects" },
      });
    }
    expect(
      libraryTemplateFillsV1(
        table("EditRecordAction"),
        {
          collection: literal("tasks"),
          fields: literal([
            { name: "attachment", label: "Attachment", input: "text", required: false },
          ]),
        },
        schema,
        libraryTemplateIdentityV1(loaded),
      ),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "fields.attachment.input",
      repair: { params: { actual: "text", expected: "file" } },
    });
  });
});

describe("schema grouping", () => {
  const complete = (
    name: string,
    collection: string,
    extra: Record<string, TemplateFillValue> = {},
  ) =>
    libraryTemplateFillsV1(
      table(name),
      { collection: literal(collection), ...extra },
      schema,
      libraryTemplateIdentityV1(loaded),
    );

  test("group fields offer enum, boolean and date; only dates offer buckets", () => {
    for (const name of ["RecordList", "RowsTable", "CollectionChart", "RowsChart"]) {
      const spec = specializeTemplateV1(table(name), schema, "grouping");
      expect(entry(spec, "groupField", { collection: "projects" })).toMatchObject({
        candidates: [{ name: "status" }],
      });
      expect(entry(spec, "groupField", { collection: "tasks" })).toMatchObject({
        candidates: [{ name: "done" }, { name: "due" }],
      });
      expect(
        lookupTemplateSlotV1(spec, "bucket", { collection: "tasks", groupField: "due" }),
      ).toMatchObject({
        ok: true,
        entry: {
          type: { kind: "literal-union", values: ["day", "week", "month"] },
        },
      });
      expect(
        lookupTemplateSlotV1(spec, "bucket", { collection: "projects", groupField: "status" }),
      ).toMatchObject({ ok: false, code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" });
    }
  });

  test("enum order is copied from the schema and incompatible order or bucket refuses", () => {
    for (const name of ["RecordList", "RowsTable", "CollectionChart", "RowsChart"]) {
      expect(complete(name, "projects", { groupField: field("status") })).toMatchObject({
        ok: true,
        fills: { groupOrder: literal(["active", "archived"]) },
      });
      expect(
        complete(name, "projects", {
          groupField: field("status"),
          groupOrder: literal(["archived", "active"]),
        }),
      ).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: "groupOrder",
      });
      expect(
        complete(name, "projects", { groupField: field("status"), bucket: literal("week") }),
      ).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: "bucket",
      });
      for (const groupField of [undefined, "done", "due"]) {
        const result = complete(
          name,
          "tasks",
          groupField === undefined ? {} : { groupField: field(groupField) },
        );
        expect(result).toMatchObject({ ok: true });
        if (result.ok) expect(result.fills).not.toHaveProperty("groupOrder");
      }
    }
  });

  // A colour or tone literal sits in a DataTable attribute or a `RecordColors`-annotated const.
  test("filled tables and charts print colour and tone literals without an assertion", async () => {
    const identify = libraryTemplateIdentityV1(loaded);
    const fill = async (name: string, fills: Record<string, TemplateFillValue>) => {
      const completed = libraryTemplateFillsV1(table(name), fills, schema, identify);
      if (!completed.ok) throw new Error(JSON.stringify(completed));
      return filledModuleText(
        fillTemplate(table(name), completed.fills, {
          program: null,
          instanceKey: name,
          specialization: specializationLookup(),
        }),
      );
    };
    const colors = '[{ key: "status", value: "active", color: "blue" }';
    const view = (item: Extract<TemplateFillValue, { kind: "child-list" }>["items"][number]) =>
      fill("DataSource", {
        collection: literal("projects"),
        views: { kind: "child-list", items: [item] },
      });
    const rowsTable = await view({
      table: table("RowsTable"),
      fills: {
        rows: scope("rows"),
        titleField: field("title"),
        detailField: field("status"),
        tones: literal([{ key: "status", value: "archived", tone: "secondary" }]),
      },
    });
    expect(rowsTable).toContain(`colors={${colors}`);
    expect(rowsTable).toContain(
      'tones={[{ key: "status", value: "archived", tone: "secondary" }]}',
    );
    expect(rowsTable).not.toContain(" as readonly");
    const rowsChart = await view({
      table: table("RowsChart"),
      fills: {
        rows: scope("rows"),
        groupField: field("status"),
        label: literal("Projects"),
        kind: literal("bar"),
      },
    });
    const chart = await fill("CollectionChart", {
      collection: literal("projects"),
      groupField: field("status"),
      label: literal("Projects"),
      kind: literal("donut"),
    });
    // A chart keeps its authored `groupOrder` cast (`as readonly string[] | undefined`); no
    // structural type is printed.
    for (const text of [rowsChart, chart]) {
      expect(text).toContain(`const fieldColors: RecordColors | undefined = ${colors}`);
      expect(text).not.toContain(" as readonly {");
      expect(text).toMatch(/import \{[^}]*\btype RecordColors\b[^}]*\} from "karst\/catalog";/u);
    }
  });

  // The label code is the `karst/catalog/logic` helper's, in the server loader and in the browser.
  test("date-grouped charts label through dateBucketKeys, imported beside the catalog names", async () => {
    const identify = libraryTemplateIdentityV1(loaded);
    const fill = async (name: string, fills: Record<string, TemplateFillValue>) => {
      const completed = libraryTemplateFillsV1(table(name), fills, schema, identify);
      if (!completed.ok) throw new Error(JSON.stringify(completed));
      return filledModuleText(
        fillTemplate(table(name), completed.fills, {
          program: null,
          instanceKey: name,
          specialization: specializationLookup(),
        }),
      );
    };
    const chart = await fill("CollectionChart", {
      collection: literal("tasks"),
      groupField: field("due"),
      bucket: literal("week"),
      label: literal("Tasks"),
      kind: literal("bar"),
    });
    const rowsChart = await fill("DataSource", {
      collection: literal("tasks"),
      views: {
        kind: "child-list",
        items: [
          {
            table: table("RowsChart"),
            fills: {
              rows: scope("rows"),
              groupField: field("due"),
              bucket: literal("week"),
              label: literal("Tasks"),
              kind: literal("bar"),
            },
          },
        ],
      },
    });
    for (const text of [chart, rowsChart]) {
      // The DataSource module that holds the RowsChart also imports the filter bar's check.
      expect(text).toMatch(
        /^import \{ dateBucketKeys(?:, filterBarWhere)? \} from "karst\/catalog\/logic";$/mu,
      );
      expect(text).toMatch(/import \{[^}]*\bBarChart\b[^}]*\} from "karst\/catalog";/u);
      expect(text).toMatch(/\bdateBucketKeys\(/u);
      expect(text).not.toContain("formatToParts");
    }
    // The server loader refuses an unknown zone before it reads; the browser passes the viewer's.
    const refusal = /if \(!keys\.ok\) \{\s*return keys;/u.exec(chart);
    expect(refusal).not.toBeNull();
    expect(refusal!.index).toBeLessThan(chart.indexOf("await find("));
    expect(rowsChart).toContain(
      "dateBucketKeys(Intl.DateTimeFormat().resolvedOptions().timeZone, bucket)",
    );
  });

  // The capability check: the loader keeps its capability imports and its reads; the helper adds
  // only its foreign reach and the tier grant. The rows it labels reach foreign code as data.
  test("a date-grouped CollectionChart's loader gains only the helper's call and the tier grant", async () => {
    const completed = libraryTemplateFillsV1(
      table("CollectionChart"),
      {
        collection: literal("tasks"),
        groupField: field("due"),
        bucket: literal("week"),
        ownerField: field("title"),
        label: literal("Tasks"),
        kind: literal("bar"),
      },
      schema,
      libraryTemplateIdentityV1(loaded),
    );
    if (!completed.ok) throw new Error(JSON.stringify(completed));
    const text = await filledModuleText(
      fillTemplate(table("CollectionChart"), completed.fills, {
        program: null,
        instanceKey: "chart",
        specialization: specializationLookup(),
      }),
      "src/chart.tsx",
    );
    expect(text.match(/^import .* from "karst\/(?:auth|db|storage)(?:\/.*)?";$/gmu)).toEqual([
      'import { currentUser } from "karst/auth";',
      'import { find } from "karst/db";',
    ]);
    const project = await deriveProject(
      [
        { path: "src/schema.tsx", source: SCHEMA },
        { path: "src/chart.tsx", source: text },
      ],
      {
        routing: undefined,
        artifactPins: { programId: "program:chart", activationId: "activation:chart" },
        authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      },
    );
    // Before the helper the loader held `calls me` and the three reads, and nothing else.
    expect(
      project.serverOperations!.map((row) => [row.contract.meaning, row.contract.effects]),
    ).toEqual([
      [
        "CollectionChart#0",
        {
          direct: [
            "calls foreign:karst/catalog/logic#dateBucketKeys (envelope)",
            "calls grant:* (envelope)",
            "calls me (exact)",
            "reads projects (exact)",
            "reads tasks (exact)",
            "reads users (exact)",
          ],
          transitive: [],
        },
      ],
    ]);
  });

  test("related lists group on the child collection", () => {
    const spec = specializeTemplateV1(table("RelatedRecordList"), schema, "related-grouping");
    expect(
      entry(spec, "groupField", { collection: "projects", relatedCollection: "tasks" }),
    ).toMatchObject({ collection: "tasks", candidates: [{ name: "done" }, { name: "due" }] });
  });

  test("AssignToMeAction offers only text fields", () => {
    const spec = specializeTemplateV1(table("AssignToMeAction"), schema, "assign-to-me");
    expect(entry(spec, "field", { collection: "projects" })).toMatchObject({
      candidates: [{ name: "title" }],
    });
    expect(entry(spec, "field", { collection: "tasks" })).toMatchObject({
      candidates: [{ name: "title" }],
    });
  });
});

describe("relationship filters", () => {
  test("the relationship field offers the collection's stored relationships", () => {
    const spec = specializeTemplateV1(table("FieldFilter"), schema, "relationship-filter");
    expect(entry(spec, "relationshipField", { collection: "tasks" })).toMatchObject({
      candidates: [{ name: "projectId" }],
    });
  });

  test("a schema-valid enabled relationship permits empty scalar fields; missing relationships refuse", () => {
    const relationshipOnly = {
      ...schema,
      collections: {
        ...schema.collections,
        links: {
          key: "links",
          descriptors: {
            project: { type: "relationship" as const, collection: "projects", required: true },
          },
        },
      },
    };
    const complete = (extra: Record<string, TemplateFillValue>) =>
      libraryTemplateFillsV1(
        table("FieldFilter"),
        { collection: literal("links"), ...extra },
        relationshipOnly,
        libraryTemplateIdentityV1(loaded),
      );
    for (const scalar of [{}, { fields: literal([]) }] as Record<string, TemplateFillValue>[]) {
      expect(
        complete({ ...scalar, relationship: literal(true), relationshipField: field("projectId") }),
      ).toMatchObject({ ok: true, fills: { fields: literal([]) } });
    }
    for (const extra of [
      {},
      { relationship: literal(true) },
      { relationship: literal(true), relationshipField: field("missingId") },
      { relationship: literal(false), relationshipField: field("projectId"), fields: literal([]) },
    ] as Record<string, TemplateFillValue>[]) {
      expect(complete(extra)).toMatchObject({
        ok: false,
        code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        slot: "fields",
      });
    }
  });
});

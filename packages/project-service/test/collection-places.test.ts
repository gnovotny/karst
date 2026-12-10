/**
 * The collections read: every owner row and every place
 * class, over sources the real fills produce and read through the catalog session. And the read of
 * what each place does with new fields, each verdict checked against the real save.
 */
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  normalizeProjectSourcesForDerive,
  acceptedSourceAuthorImportableMembership,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import {
  catalogRecordsOfModulesV1,
  normalizeProjectModulesSync,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import {
  assemblyRecordSealV1,
  declarationLocalNames,
  isCanonicalProjectModulePath,
  catalogRecordDigestsInTextV1,
  moduleStatements,
} from "@karst/nf-core";
import {
  FIXTURE_CATALOG_RECORDS,
  readFixtureCatalogRecords,
  registerFixtureRecord,
} from "./catalog-record-fixture.js";
import { instanceSlotWritesV1 } from "@karst/authoring-surface/instance-slots";
import { changedModulesV1 } from "../src/catalog-record-writes.js";
import { createCatalogInstancesV1 } from "../src/catalog-instance.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import {
  collectionFieldPlacesV1,
  collectionPlacesV1,
  handWrittenUsesV1,
  OMITTED_ROW_KEYS_V1,
  type CollectionPlaceV1,
  type CollectionSlotPlaceV1,
  type CollectionV1,
} from "../src/collection-places.js";
import { libraryTemplateSlotFillCompletedV1 } from "../src/library-templates.js";
import {
  collectionFieldAddListV1,
  type CollectionNewFieldV1,
} from "@karst/classifier/collection-questions";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";

const accepted = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}` as const,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}` as const,
};
const snapshot = {
  revision: 3,
  accepted,
  head: { seq: 1, digest: `b3:${"a".repeat(32)}` },
  derivationContextId: `dc1_b3:${"a".repeat(32)}`,
} as unknown as ProjectSnapshotV3;
type Sources = readonly { readonly path: string; readonly source: string }[];
/** Two collections declared in ordinary source, and one module that uses them by hand. */
const base: Sources = [
  // Home is the page at `/` of App's Router table, which route placements join.
  {
    path: "src/app.tsx",
    source:
      'import { createRouter } from "@solidjs/router";\n' +
      "function Home() { return <main><h1>Home</h1></main>; }\n" +
      'const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n' +
      "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
  },
  {
    path: "src/notes.ts",
    source:
      'import { collection } from "karst/db";\nexport const Notes = collection("notes", {\n  body: { type: "text", required: true },\n  pinned: { type: "boolean" },\n}, { title: "body" });\n' +
      'export const Tags = collection("tags", { label: { type: "text" }, note: { type: "relationship", collection: "notes" } });\n',
  },
  {
    path: "src/note-operations.tsx",
    source:
      'import { drizzle, find } from "karst/db";\nimport { notes } from "karst/db/schema";\nconst SHELF = "tags";\n' +
      'export async function listNotes() {\n  "use server";\n  return find({ collection: "notes", select: { id: true, body: true }, limit: null });\n}\n' +
      'export async function countNotes() {\n  "use server";\n  return drizzle().select().from(notes);\n}\n' +
      'export async function listTags() {\n  "use server";\n  return find({ collection: SHELF, select: { id: true } });\n}\n' +
      'async function rows(name: "recipes") {\n  "use server";\n  return find({ collection: name, select: { id: true } });\n}\n' +
      'export async function listRecipes() {\n  "use server";\n  return rows("recipes");\n}\n',
  },
];
/** Each distinct project is normalized once: the cases open many hosts over the same sources. */
const normalized = new Map<string, ReturnType<typeof normalizeProjectSourcesForDerive>>();
const normalize = (source: Sources) => {
  const modules = source.filter((file) => isCanonicalProjectModulePath(file.path));
  const key = JSON.stringify(modules.map((file) => [file.path, file.source]));
  const known =
    normalized.get(key) ??
    normalizeProjectSourcesForDerive(modules, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    });
  normalized.set(key, known);
  return known;
};
/** One filler per distinct project, closed after the file: the cases read and save the same sources many times. */
const hosts = new Map<string, ReturnType<typeof createProjectTemplateFillerV1>>();
afterAll(async () => {
  for (const filler of hosts.values()) await filler.close();
});
function host(authored: Sources) {
  const key = JSON.stringify(authored.map((file) => [file.path, file.source]));
  const known = hosts.get(key);
  if (known !== undefined) return known;
  const acceptedNorm = normalize(authored);
  const filler = createProjectTemplateFillerV1({
    templates: {
      library: libraryTemplateRecords(),
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
    currentSnapshot: () => snapshot,
    normalize,
    acceptedNormProject: async () => ({ kind: "available", project: await acceptedNorm }),
    history: {
      readCatalogRecords: readFixtureCatalogRecords,
      readHistoryPage: () => Promise.reject(new Error("no accepted history")),
      loadAcceptedRevision: async () =>
        ({
          kind: "loaded",
          material: {
            source: {
              files: authored.map((file) => ({
                path: file.path,
                bytes: new TextEncoder().encode(file.source),
              })),
            },
          },
        }) as never,
    },
  });
  hosts.set(key, filler);
  return filler;
}
/** Holds the records an applied result's modules name, as the project history would store them. */
function held<R extends { readonly kind: string }>(result: R): R {
  const executed = (
    result as { executed?: { outcome: Parameters<typeof changedModulesV1>[0] & { kind: string } } }
  ).executed;
  if (result.kind === "applied" && executed?.outcome.kind === "applied")
    for (const record of catalogRecordsOfModulesV1(changedModulesV1(executed.outcome)).values())
      registerFixtureRecord(record);
  return result;
}
async function applied(authored: Sources, fills: readonly unknown[]): Promise<Sources> {
  const result = held(
    await host(authored).applySet({
      kind: "project",
      snapshot,
      fills: fills as never,
    }),
  );
  if (result.kind !== "applied") throw new Error(JSON.stringify(result));
  return result.files;
}
/** One catalog update on `authored`, saved. */
async function updated(authored: Sources, query: unknown): Promise<Sources> {
  const result = held(
    await host(authored).applyInstanceUpdate({
      kind: "project",
      snapshot,
      query: query as never,
    }),
  );
  if (result.kind !== "applied") throw new Error(JSON.stringify(result));
  return result.files;
}
/** A host batch on `authored`: the save of a collection write with its places. */
async function set(authored: Sources, entries: readonly unknown[]) {
  return held(
    await host(authored).applyBatch({
      kind: "project",
      snapshot,
      batch: { entries: entries as never },
    }),
  );
}
type Recorded = Readonly<Record<string, any>>;
type Session = Exclude<
  Awaited<ReturnType<ReturnType<typeof host>["catalog"]>>,
  { readonly kind: string }
>;
/** A catalog session over `authored`, or over the unsaved `draft` on it. */
async function session<T>(
  authored: Sources,
  draft: Sources | undefined,
  use: (catalog: Session) => T,
): Promise<T> {
  const catalog = await host(authored).catalog({
    kind: "project",
    snapshot,
    ...(draft === undefined ? {} : { source: draft }),
  });
  if ("kind" in catalog) throw new Error(JSON.stringify(catalog));
  return use(catalog);
}
/** The read, with the instance and assembly rows it is checked against. */
const reading = (authored: Sources, draft?: Sources) =>
  session(authored, draft, (catalog) => {
    const result = catalog.collections(),
      listed = catalog.instances({ kind: "list" }),
      grouped = catalog.instances({ kind: "assembly-list" });
    if (result.kind !== "collections" || listed.kind !== "listed" || grouped.kind !== "assemblies")
      throw new Error(JSON.stringify(result));
    const records = new Map(
      listed.instances.map((row) => {
        const read = catalog.instances({ kind: "read", id: row.id });
        if (read.kind !== "read") throw new Error(JSON.stringify(read));
        return [
          row.id,
          read.instance.record as unknown as {
            readonly fills: Recorded;
            readonly overrides?: Recorded;
          },
        ];
      }),
    );
    return {
      result,
      instances: listed.instances,
      assemblies: grouped.assemblies,
      records,
      collection: (name: string): CollectionV1 =>
        result.collections.find((row) => row.name === name)!,
      instance: (path: string) => listed.instances.find((row) => row.path === path)!,
    };
  });
/** One line per place, by module: what a review names and the class it gets. */
const lines = (places: readonly CollectionPlaceV1[]): readonly string[] =>
  places
    .map((place) =>
      place.class === "hand-written"
        ? `${place.module} ${place.class} ${place.uses.join("+")}`
        : `${place.module} ${place.address} ${place.source} ${place.class}`,
    )
    .sort();
const slots = (collection: CollectionV1) =>
  collection.places.filter(
    (place): place is CollectionSlotPlaceV1 => place.class !== "hand-written",
  );
const literal = (value: unknown) => ({ kind: "literal", value });
const scope = (name: string) => ({ kind: "scope-binding", name });
const child = (library: string, fills: Record<string, unknown>) => ({
  template: { library },
  fills,
});
const page = (path: string, list: Record<string, unknown>, edit: Record<string, unknown>) => ({
  template: { library: "CollectionPage" },
  fills: {
    collection: literal("contacts"),
    list: {
      kind: "child-template",
      ...child("RecordList", {
        sortDescending: literal(false),
        presentation: literal("table"),
        ...list,
        toolbarActions: { kind: "child-list", items: [child("CreateRecordAction", {})] },
        rowActions: {
          kind: "child-list",
          items: [child("EditRecordAction", { rowId: scope("rowId"), ...edit })],
        },
      }),
    },
  },
  placement: { kind: "route", path, export: "named" },
});
const record = (path: string, detail: Record<string, unknown>) => ({
  template: { library: "RecordPage" },
  fills: {
    collection: literal("contacts"),
    detail: { kind: "child-template", ...child("RecordDetail", { id: scope("id"), ...detail }) },
  },
  placement: { kind: "route", path, export: "named" },
});
/** Recorded fills in the update request form: a child names its template and keeps its key. */
const request = (fills: Recorded): Recorded =>
  Object.fromEntries(
    Object.entries(fills).map(([slot, fill]: [string, Recorded]) => {
      const row = (value: Recorded) => ({
        key: value.key,
        template: { library: String(value.item).slice("library:".length) },
        fills: request(value.fills),
      });
      return [
        slot,
        fill.kind === "child-template"
          ? { kind: fill.kind, ...row(fill) }
          : fill.kind === "child-list"
            ? { kind: fill.kind, items: fill.items.map(row) }
            : fill,
      ];
    }),
  );
const edited = (sources: Sources, path: string, before: string, after: string): Sources =>
  sources.map((file) => {
    if (file.path !== path) return file;
    if (!file.source.includes(before)) throw new Error(`${path} does not hold ${before}`);
    return { path, source: file.source.replace(before, after) };
  });

const recipeFields = [
  { name: "name", type: "text", required: true },
  { name: "notes", type: "text", multiline: true },
  { name: "servedOn", type: "date" },
];
const pageClass = 'class="mx-auto grid w-full max-w-5xl grid-cols-1 gap-6 px-4 py-8 sm:px-6"';
let saved: Sources;
/** The read of `saved`, which several cases check. */
let first: Awaited<ReturnType<typeof reading>>;
beforeAll(async () => {
  // An assembly that owns `recipes`; a standalone `contacts` collection instance, declared out of
  // key order, with catalog pages built both ways; the preset `task`; two assemblies that borrow.
  saved = await applied(base, [
    {
      blueprint: "CRUD",
      params: { collection: "recipes", titleField: "name", fields: recipeFields },
    },
  ]);
  saved = await applied(saved, [
    {
      template: { library: "Collection" },
      fills: {
        name: literal("contacts"),
        fields: literal({
          name: { type: "text", required: true },
          email: { type: "text" },
          age: { type: "number" },
          vip: { type: "boolean" },
        }),
        title: literal("name"),
      },
      placement: { kind: "module", path: "src/contacts.ts", export: "named" },
    },
  ]);
  saved = await applied(saved, [
    {
      template: { library: "Tasks" },
      fills: {},
      placement: { kind: "module", path: "src/tasks.ts", export: "named" },
    },
  ]);
  saved = await applied(saved, [
    page(
      "src/Contacts.tsx",
      {},
      { fields: literal([{ name: "email", label: "Email", input: "text", required: false }]) },
    ),
  ]);
  saved = await applied(saved, [record("src/Contact.tsx", {})]);
  saved = await applied(saved, [
    page("src/ContactTable.tsx", { columns: literal([{ key: "email", header: "Email" }]) }, {}),
  ]);
  saved = await applied(saved, [
    record("src/ContactCard.tsx", {
      fields: literal([
        { key: "name", header: "Name" },
        { key: "age", header: "Age" },
      ]),
    }),
  ]);
  saved = await applied(saved, [
    {
      blueprint: "MasterDetail",
      params: { collection: "notes", titleField: "body", detailField: "body" },
      placements: { main: { kind: "module", path: "src/NoteBrowser.tsx", export: "named" } },
    },
  ]);
  saved = await applied(saved, [
    {
      blueprint: "CRUD",
      params: {
        collection: "tags",
        titleField: "label",
        fields: [{ name: "label", type: "text" }],
      },
    },
  ]);
  first = await reading(saved);
}, 240_000);

describe("collections of a project", () => {
  it("lists each collection with its declaration, its fields in declaration order and its owner", () => {
    const read = first;
    expect(read.result.collections.map((row) => row.name)).toEqual([
      "contacts",
      "notes",
      "recipes",
      "tags",
      "task",
    ]);

    // A Collection instance fed by no parameter: the instance, with its fields slot. The record
    // sorts the recorded fields; the listed order is the declaration's.
    const contacts = read.collection("contacts");
    expect(contacts.declaration).toEqual({ path: "src/contacts.ts", index: 1, name: "Contacts" });
    expect(contacts.fields).toMatchObject([
      { name: "name", descriptor: { type: "text", required: true } },
      { name: "email", descriptor: { type: "text", required: false } },
      { name: "age", descriptor: { type: "number" } },
      { name: "vip", descriptor: { type: "boolean" } },
    ]);
    expect(contacts.fields).toHaveLength(4);
    expect(contacts.owner).toEqual({
      kind: "instance",
      instance: read.instance("src/contacts.ts").id,
      slot: "fields",
      recorded: {
        age: { type: "number" },
        email: { type: "text" },
        name: { type: "text", required: true },
        vip: { type: "boolean" },
      },
    });
    expect(Object.keys((contacts.owner as { readonly recorded: object }).recorded)).toEqual([
      "age",
      "email",
      "name",
      "vip",
    ]);

    // A part of the assembly that owns it: the assembly, its fields parameter and the recorded list.
    const recipes = read.collection("recipes");
    const owning = read.assemblies.find((row) => row.params.collection === "recipes")!;
    expect(recipes.declaration).toEqual({
      path: "src/server/recipes.ts",
      index: 1,
      name: "Recipes",
    });
    expect(
      (recipes.fields as readonly { readonly name: string }[]).map((field) => field.name),
    ).toEqual(["name", "notes", "servedOn"]);
    // The fields parameter and its recorded list, which a field add extends, the part that declares the collection
    // with its fields slot, and the part's recorded fields by name.
    expect(recipes.owner).toEqual({
      kind: "assembly",
      assembly: owning.id,
      param: "fields",
      instance: expect.stringMatching(/^i:/),
      slot: "fields",
      recorded: recipeFields,
      fields: Object.fromEntries(
        (recipes.fields as readonly { readonly name: string }[]).map((field) => [
          field.name,
          expect.any(Object),
        ]),
      ),
    });

    // Declared in ordinary source. An assembly that borrows it does not become its owner.
    expect(read.collection("notes")).toMatchObject({
      declaration: { path: "src/notes.ts", index: 1, name: "Notes" },
      owner: { kind: "source" },
      fields: [
        { name: "body", descriptor: { type: "text", required: true } },
        { name: "pinned", descriptor: { type: "boolean" } },
      ],
    });
    expect(read.collection("tags")).toMatchObject({
      declaration: { path: "src/notes.ts", index: 2, name: "Tags" },
      owner: { kind: "source" },
      fields: [
        { name: "label", descriptor: { type: "text" } },
        { name: "note", descriptor: { type: "relationship", collection: "notes" } },
      ],
    });
    expect(read.assemblies.find((row) => row.params.collection === "tags")).toMatchObject({
      blueprint: { name: "CRUD" },
      borrowed: { collection: expect.anything() },
    });

    // Declared inside another template instance: no owner here, and no place.
    expect(read.collection("task")).toMatchObject({
      declaration: { path: "src/tasks.ts" },
      places: [],
      owner: {
        kind: "none",
        reason: "template-instance",
        instance: read.instance("src/tasks.ts").id,
      },
      fields: [
        { name: "title", descriptor: { type: "text" } },
        { name: "status", descriptor: { type: "enum", values: ["todo", "doing", "done"] } },
      ],
    });
  });

  it("classes every field-list slot of the instances that show a collection", () => {
    const read = first;
    // Pages outside assemblies: a form list is stored whether given or left out; a list or a detail
    // is stored when given, and left out it is the default list or shows every field.
    const contacts = read.collection("contacts");
    expect(lines(contacts.places)).toEqual([
      "src/Contact.tsx detail/fields row-keys shows",
      "src/ContactCard.tsx detail/fields row-keys stored",
      "src/ContactTable.tsx list/columns row-keys stored",
      "src/ContactTable.tsx list/rowActions[0]/fields edit-fields stored",
      "src/ContactTable.tsx list/toolbarActions[0]/fields create-fields stored",
      "src/Contacts.tsx list/columns row-keys default-list",
      "src/Contacts.tsx list/rowActions[0]/fields edit-fields stored",
      "src/Contacts.tsx list/toolbarActions[0]/fields create-fields stored",
    ]);
    const listPage = read.instance("src/Contacts.tsx");
    const list = read.records.get(listPage.id)!.fills.list;
    expect(slots(contacts).filter((place) => place.instance === listPage.id)).toEqual([
      {
        class: "default-list",
        instance: listPage.id,
        address: "list/columns",
        node: list.key,
        slot: "columns",
        source: "row-keys",
        template: "library:RecordList",
        shown: ["name"],
        module: "src/Contacts.tsx",
        name: "ContactsCollectionPage",
        route: "/contacts",
      },
      {
        class: "stored",
        instance: listPage.id,
        address: "list/rowActions[0]/fields",
        node: list.fills.rowActions.items[0].key,
        slot: "fields",
        source: "edit-fields",
        template: "library:EditRecordAction",
        entries: [{ input: "text", label: "Email", name: "email", required: false }],
        module: "src/Contacts.tsx",
        name: "ContactsCollectionPage",
        route: "/contacts",
      },
      {
        class: "stored",
        instance: listPage.id,
        address: "list/toolbarActions[0]/fields",
        node: list.fills.toolbarActions.items[0].key,
        slot: "fields",
        source: "create-fields",
        template: "library:CreateRecordAction",
        entries: [
          { input: "text", label: "Name", name: "name", required: true },
          { input: "text", label: "Email", name: "email", required: false },
          { input: "number", label: "Age", name: "age", required: false },
          { input: "boolean", label: "Vip", name: "vip", required: false },
        ],
        module: "src/Contacts.tsx",
        name: "ContactsCollectionPage",
        route: "/contacts",
      },
    ]);
    expect(slots(contacts).find((place) => place.module === "src/Contact.tsx")).toEqual({
      class: "shows",
      instance: read.instance("src/Contact.tsx").id,
      address: "detail/fields",
      node: read.records.get(read.instance("src/Contact.tsx").id)!.fills.detail.key,
      slot: "fields",
      source: "row-keys",
      template: "library:RecordDetail",
      module: "src/Contact.tsx",
      name: "ContactsRecordPage",
      route: "/contacts/:id",
    });
    expect(slots(contacts).find((place) => place.module === "src/ContactCard.tsx")).toMatchObject({
      class: "stored",
      entries: [
        { header: "Name", key: "name" },
        { header: "Age", key: "age" },
      ],
    });

    // The owning assembly's parts: every list follows the fields parameter.
    const recipes = read.collection("recipes");
    const owning = read.assemblies.find((row) => row.params.collection === "recipes")!;
    expect(lines(recipes.places)).toEqual([
      "src/recipes-collection-page.tsx actions[0]/fields create-fields assembly",
      "src/recipes-collection-page.tsx list/columns row-keys assembly",
      "src/recipes-collection-page.tsx list/rowActions[0]/fields edit-fields assembly",
      "src/recipes-record-page.tsx detail/actions[0]/fields edit-fields assembly",
      "src/recipes-record-page.tsx detail/fields row-keys assembly",
    ]);
    expect(slots(recipes).map((place) => place.assembly)).toEqual([
      { id: owning.id, part: "record" },
      { id: owning.id, part: "record" },
      { id: owning.id, part: "main" },
      { id: owning.id, part: "main" },
      { id: owning.id, part: "main" },
    ]);
    expect(slots(recipes).find((place) => place.address === "detail/fields")).toMatchObject({
      route: "/recipes/:id",
      entries: [
        { header: "Name", key: "name" },
        { header: "Notes", key: "notes" },
        { header: "Served on", key: "servedOn" },
      ],
    });

    // Assemblies that borrow: MasterDetail over `notes`, and a CRUD over the existing `tags`,
    // whose own fields parameter feeds nothing. A list the blueprint leaves to the fill is derived
    // from the schema at every plan of its part; one the blueprint sets (CRUD's columns, from its
    // fields parameter) or leaves out is borrowed. A detail left out shows every field wherever it is.
    expect(lines(read.collection("notes").places)).toEqual([
      "src/NoteBrowser.tsx detail/fields row-keys shows",
      "src/NoteBrowser.tsx list/columns row-keys borrowed",
      "src/NoteBrowser.tsx list/rowActions[1]/fields edit-fields derived",
      "src/NoteBrowser.tsx list/toolbarActions[0]/fields create-fields derived",
      "src/note-operations.tsx hand-written operation+table",
    ]);
    expect(
      slots(read.collection("notes")).every(
        (place) => place.route === undefined && place.assembly?.part === "main",
      ),
    ).toBe(true);
    expect(lines(read.collection("tags").places)).toEqual([
      "src/note-operations.tsx hand-written operation",
      "src/tags-collection-page.tsx actions[0]/fields create-fields derived",
      "src/tags-collection-page.tsx list/columns row-keys borrowed",
      "src/tags-collection-page.tsx list/rowActions[0]/fields edit-fields derived",
      "src/tags-record-page.tsx detail/actions[0]/fields edit-fields derived",
      "src/tags-record-page.tsx detail/fields row-keys borrowed",
    ]);
  });

  it("classes an overridden list of an owning part as stored, and an assembly update keeps exactly the stored lists", async () => {
    const before = first;
    const main = before.instance("src/recipes-collection-page.tsx");
    const list = request(before.records.get(main.id)!.fills).list;
    const short = [{ name: "name", label: "Name", input: "text", required: true }];
    const overriding = {
      kind: "child-template",
      ...list,
      fills: {
        ...list.fills,
        rowActions: {
          kind: "child-list",
          items: list.fills.rowActions.items.map((row: Recorded, index: number) =>
            index === 0 ? { ...row, fills: { ...row.fills, fields: literal(short) } } : row,
          ),
        },
      },
    };
    const overridden = await updated(saved, {
      kind: "update",
      id: main.id,
      fills: { list: overriding },
      override: true,
    });
    const read = await reading(overridden);
    const recipes = read.collection("recipes");
    expect(recipes.owner).toEqual(before.collection("recipes").owner);
    expect(lines(recipes.places)).toEqual([
      "src/recipes-collection-page.tsx actions[0]/fields create-fields assembly",
      "src/recipes-collection-page.tsx list/columns row-keys assembly",
      "src/recipes-collection-page.tsx list/rowActions[0]/fields edit-fields stored",
      "src/recipes-record-page.tsx detail/actions[0]/fields edit-fields assembly",
      "src/recipes-record-page.tsx detail/fields row-keys assembly",
    ]);
    // `<node>/<slot>` is the override address.
    const stored = slots(recipes).find((place) => place.class === "stored")!;
    expect(stored.entries).toEqual(short);
    expect(Object.keys(read.records.get(main.id)!.overrides ?? {})).toEqual([
      `${stored.node}/${stored.slot}`,
    ]);

    // The classes say what a fields update does: it writes every `assembly` list again and leaves the `stored` one.
    const owner = recipes.owner as Extract<CollectionV1["owner"], { readonly kind: "assembly" }>;
    const grown = await updated(overridden, {
      kind: "assembly-update",
      id: owner.assembly,
      params: {
        [owner.param]: [
          ...(owner.recorded as readonly unknown[]),
          { name: "rating", type: "number" },
        ],
      },
    });
    const after = (await reading(grown)).collection("recipes");
    expect(
      (after.fields as readonly { readonly name: string }[]).map((field) => field.name),
    ).toEqual(["name", "notes", "servedOn", "rating"]);
    expect(lines(after.places)).toEqual(lines(recipes.places));
    const holds = (place: CollectionSlotPlaceV1) =>
      (place.entries as readonly Recorded[]).some(
        (entry) => (entry.name ?? entry.key) === "rating",
      );
    expect(slots(after).map((place) => [place.class, holds(place)])).toEqual(
      slots(after).map((place) => [place.class, place.class === "assembly"]),
    );
  });

  it("classes the places of instances with hand edits as any other, and keeps their collection's owner: an update merges with the edits", async () => {
    // Hand edits to a page outside assemblies, to the standalone collection instance, and to a part of the owning assembly.
    let diverged = edited(saved, "src/Contact.tsx", pageClass, 'class="mx-auto"');
    diverged = edited(
      diverged,
      "src/contacts.ts",
      'age: { type: "number" }',
      'age: { type: "number", required: true }',
    );
    diverged = edited(diverged, "src/recipes-record-page.tsx", pageClass, 'class="mx-auto"');
    const read = await reading(diverged);
    expect(
      read.instances
        .filter((row) => row.status.integrity !== "clean")
        .map((row) => row.path)
        .sort(),
    ).toEqual(["src/Contact.tsx", "src/contacts.ts", "src/recipes-record-page.tsx"]);

    const contacts = read.collection("contacts");
    // The owner's recorded fields are the update's base; the declaration holds the hand edit.
    expect(contacts.owner).toMatchObject({
      kind: "instance",
      instance: read.instance("src/contacts.ts").id,
      recorded: { age: { type: "number" } },
    });
    expect(contacts.fields).toMatchObject([
      { name: "name" },
      { name: "email" },
      { name: "age", descriptor: { type: "number", required: true } },
      { name: "vip" },
    ]);
    expect(lines(contacts.places)).toEqual([
      "src/Contact.tsx detail/fields row-keys shows",
      "src/ContactCard.tsx detail/fields row-keys stored",
      "src/ContactTable.tsx list/columns row-keys stored",
      "src/ContactTable.tsx list/rowActions[0]/fields edit-fields stored",
      "src/ContactTable.tsx list/toolbarActions[0]/fields create-fields stored",
      "src/Contacts.tsx list/columns row-keys default-list",
      "src/Contacts.tsx list/rowActions[0]/fields edit-fields stored",
      "src/Contacts.tsx list/toolbarActions[0]/fields create-fields stored",
    ]);

    const recipes = read.collection("recipes");
    expect(recipes.owner).toMatchObject({ kind: "assembly", param: "fields" });
    expect(lines(recipes.places)).toEqual([
      "src/recipes-collection-page.tsx actions[0]/fields create-fields assembly",
      "src/recipes-collection-page.tsx list/columns row-keys assembly",
      "src/recipes-collection-page.tsx list/rowActions[0]/fields edit-fields assembly",
      "src/recipes-record-page.tsx detail/actions[0]/fields edit-fields assembly",
      "src/recipes-record-page.tsx detail/fields row-keys assembly",
    ]);
  });

  it("names the catalog's repair of an owning assembly whose blueprint version the library no longer holds", async () => {
    const owning = first.assemblies.find((row) => row.params.collection === "recipes")!;
    const module = saved.find((file) => file.path === owning.path)!.source;
    const [digest] = catalogRecordDigestsInTextV1(module);
    const recorded = FIXTURE_CATALOG_RECORDS(digest!) as Recorded;

    // A record that pins a version an earlier release had: an upgrade takes the library's.
    const older = `v:${"0".repeat(32)}`;
    const { seal: _seal, ...fields } = recorded;
    const pinned = { ...fields, blueprint: { ...fields.blueprint, version: older } };
    const record = { ...pinned, seal: assemblyRecordSealV1(pinned as never) };
    const pinnedOlder = edited(saved, owning.path, digest!, registerFixtureRecord(record));
    const read = await reading(pinnedOlder);
    expect(read.assemblies.find((row) => row.id === owning.id)).toMatchObject({
      integrity: "clean",
      upgrade: "available",
      blueprint: { version: older },
    });
    const recipes = read.collection("recipes");
    expect(recipes.owner).toEqual({
      kind: "none",
      reason: "needs-repair",
      assembly: owning.id,
      repair: {
        code: "KST_TEMPLATE_VERSION_UNAVAILABLE",
        cause: expect.any(String),
        id: "upgrade-assembly",
        params: { id: owning.id, versions: "current" },
      },
    });
    const cause = (recipes.owner as { readonly repair: { readonly cause: string } }).repair.cause;
    expect(cause).toContain(
      `pins blueprint CRUD version ${older}, which the library no longer holds (it holds ${owning.blueprint.version})`,
    );
    expect(cause).toContain(
      `application_write operation {kind:"assembly.update",id:"${owning.id}",changes:{repair:{kind:"upgrade",versions:"current"}}}`,
    );
  });

  it("reads an unsaved draft against the schema the draft declares", async () => {
    const draft = edited(
      saved,
      "src/notes.ts",
      '  pinned: { type: "boolean" },\n',
      '  pinned: { type: "boolean" },\n  archivedOn: { type: "date" },\n',
    );
    expect((await reading(saved, draft)).collection("notes").fields).toMatchObject([
      { name: "body" },
      { name: "pinned" },
      { name: "archivedOn", descriptor: { type: "date" } },
    ]);
  });

  it("refuses when the catalog markers do not verify", async () => {
    // The same instance marker in two modules.
    const copied = [
      ...saved,
      {
        path: "src/ContactCopy.tsx",
        source: saved.find((file) => file.path === "src/Contact.tsx")!.source,
      },
    ];
    const refused = await session(copied, undefined, (catalog) => ({
      read: catalog.collections(),
      list: catalog.instances({ kind: "list" }),
    }));
    expect(refused.read.kind).toBe("refused");
    expect(refused.read).toEqual(refused.list);
  });
});

describe("what each place does with new fields", () => {
  type Read = {
    readonly collection: CollectionV1;
    readonly places: Extract<
      ReturnType<typeof collectionFieldPlacesV1>,
      { readonly kind: "places" }
    >["places"];
    /** The places read's `derived`; absent on a read a case builds itself. */
    readonly derived?: Extract<
      ReturnType<typeof collectionFieldPlacesV1>,
      { readonly kind: "places" }
    >["derived"];
  };
  type Judged = Read["places"][number];
  type Taken = Extract<Judged, { readonly verdict: "takes" }> & {
    readonly place: CollectionSlotPlaceV1;
  };
  /**
   * One new field per kind of the add-fields form, with the entry each source completes for it:
   * `form` in a create form, `edit` in an edit form where it differs, `filter` in a filter that
   * can hold it, and the stored `key` as the key and the header of a list column.
   */
  type Kind = {
    readonly kind: string;
    readonly row: CollectionNewFieldV1;
    readonly key: string;
    readonly form: Recorded;
    readonly edit?: Recorded;
    readonly filter?: Recorded;
  };
  const kinds: readonly Kind[] = [
    {
      kind: "text",
      row: { name: "nick", kind: "text" },
      key: "nick",
      form: { name: "nick", label: "Nick", input: "text", required: false },
    },
    {
      kind: "number",
      row: { name: "score", kind: "number" },
      key: "score",
      form: { name: "score", label: "Score", input: "number", required: false },
      filter: { name: "score", label: "Score", kind: "number" },
    },
    {
      kind: "boolean",
      row: { name: "active", kind: "boolean" },
      key: "active",
      form: { name: "active", label: "Active", input: "boolean", required: false },
      filter: { name: "active", label: "Active", kind: "boolean" },
    },
    {
      kind: "date",
      row: { name: "seenOn", kind: "date" },
      key: "seenOn",
      form: { name: "seenOn", label: "Seen on", input: "date", required: false },
      filter: { name: "seenOn", label: "Seen on", kind: "date" },
    },
    {
      kind: "list of values",
      row: { name: "tier", kind: "enum", values: ["gold", "silver"] },
      key: "tier",
      form: {
        name: "tier",
        label: "Tier",
        input: "enum",
        required: false,
        options: ["gold", "silver"],
        colors: [
          { value: "gold", color: "blue" },
          { value: "silver", color: "green" },
        ],
      },
      filter: {
        name: "tier",
        label: "Tier",
        kind: "enum",
        options: ["gold", "silver"],
        colors: [
          { value: "gold", color: "blue" },
          { value: "silver", color: "green" },
        ],
      },
    },
    {
      kind: "link",
      row: { name: "source", kind: "link:notes" },
      key: "sourceId",
      form: {
        name: "sourceId",
        label: "Source",
        input: "relationship",
        required: false,
        collection: "notes",
      },
    },
    // A create form asks for a field only when it is required and has no default; an edit form states `required` as declared.
    {
      kind: "required number with a default",
      row: { name: "rank", kind: "number", required: true, default: 3 },
      key: "rank",
      form: { name: "rank", label: "Rank", input: "number", required: false },
      edit: { name: "rank", label: "Rank", input: "number", required: true },
      filter: { name: "rank", label: "Rank", kind: "number" },
    },
  ];
  const kindOf = (name: string) => kinds.find((row) => row.kind === name)!;

  /** The read on one catalog session over `authored`: `judge` answers for the new `rows` of a collection, as the add-fields form gives them. */
  const judging = <T>(
    authored: Sources,
    use: (judge: (name: string, rows: readonly CollectionNewFieldV1[]) => Read) => T,
  ) =>
    session(authored, undefined, (catalog) => {
      const read = catalog.collections();
      if (read.kind !== "collections") throw new Error(JSON.stringify(read));
      return use((name, rows) => {
        const collection = read.collections.find((row) => row.name === name)!;
        const result = catalog.collectionFieldPlaces(collection, collectionFieldAddListV1(rows));
        if (result.kind !== "places") throw new Error(JSON.stringify(result));
        return { collection, places: result.places, derived: result.derived };
      });
    });
  /** One line per place: its verdict, its reason and the fields the reason names. */
  const verdicts = (read: Read): readonly string[] =>
    read.places
      .map(
        (row) =>
          `${row.place.class === "hand-written" ? row.place.module : `${row.place.module} ${row.place.address}`} ` +
          `${row.verdict}${"reason" in row ? ` ${row.reason}` : ""}${"fields" in row ? ` ${row.fields.join("+")}` : ""}`,
      )
      .sort();
  const at = (read: Read, module: string, address: string) =>
    read.places.find(
      (row) =>
        row.place.class !== "hand-written" &&
        row.place.module === module &&
        row.place.address === address,
    )! as Judged & { readonly place: CollectionSlotPlaceV1 };
  /** `fills`, in the request form, with the list `value` at `address`. */
  const filledAt = (fills: Recorded, address: string, value: unknown): Recorded => {
    const [head, ...rest] = address.split("/");
    if (rest.length === 0) return { ...fills, [head!]: literal(value) };
    const [, slot, index] = /^(.+?)(?:\[(\d+)\])?$/u.exec(head!)!;
    const inner = (row: Recorded) => ({
      ...row,
      fills: filledAt(row.fills, rest.join("/"), value),
    });
    const fill = fills[slot!];
    return {
      ...fills,
      [slot!]:
        index === undefined
          ? inner(fill)
          : {
              ...fill,
              items: fill.items.map((row: Recorded, position: number) =>
                position === Number(index) ? inner(row) : row,
              ),
            },
    };
  };
  /**
   * The change set that adds `rows` to the collection of `read` and writes the value of each of its
   * `takes` places: the owner's write first, which for an assembly carries the values of its own
   * parts by address; then one update per other instance, its values written into its recorded fills.
   */
  const saving = (
    read: Read,
    rows: readonly CollectionNewFieldV1[],
    records: ReadonlyMap<string, { readonly fills: Recorded }>,
  ): readonly unknown[] => {
    const { name, owner, declaration } = read.collection;
    const fields = collectionFieldAddListV1(rows);
    const taken = read.places.filter((row): row is Taken => row.verdict === "takes");
    const parts: Record<string, { at: Record<string, unknown> }> = {};
    const updates = new Map<string, { fills: Recorded; slots: Set<string> }>();
    for (const row of taken) {
      if (owner.kind === "assembly" && row.place.assembly?.id === owner.assembly) {
        (parts[row.place.assembly.part] ??= { at: {} }).at[`${row.place.node}/${row.place.slot}`] =
          literal(row.value);
        continue;
      }
      const update = updates.get(row.place.instance) ?? {
        fills: request(records.get(row.place.instance)!.fills),
        slots: new Set<string>(),
      };
      updates.set(row.place.instance, {
        fills: filledAt(update.fills, row.place.address, row.value),
        slots: update.slots.add(row.place.address.split(/[[/]/u)[0]!),
      });
    }
    if (owner.kind === "none") throw new Error(`${name} has no owner`);
    const write =
      owner.kind === "assembly"
        ? {
            kind: "assembly.update",
            id: owner.assembly,
            changes: {
              params: { [owner.param]: [...(owner.recorded as readonly unknown[]), ...fields] },
              ...(Object.keys(parts).length === 0 ? {} : { partFills: parts }),
            },
          }
        : owner.kind === "instance"
          ? {
              kind: "instance.update",
              id: owner.instance,
              changes: {
                fills: {
                  [owner.slot]: literal(
                    Object.fromEntries([
                      ...(read.collection.fields as readonly { readonly name: string }[]).map(
                        (field) => [field.name, owner.recorded[field.name]],
                      ),
                      ...fields.map(({ name: field, ...descriptor }) => [field, descriptor]),
                    ]),
                  ),
                },
              },
            }
          : {
              kind: "nf-edit",
              nfEdit: {
                operations: [
                  {
                    kind: "collection.field.add",
                    module: { kind: "module", path: declaration.path },
                    collection: name,
                    fields,
                  },
                ],
              },
            };
    return [
      write,
      ...[...updates].map(([id, update]) => ({
        kind: "instance.update",
        id,
        changes: {
          fills: Object.fromEntries([...update.slots].map((slot) => [slot, update.fills[slot]])),
        },
      })),
    ];
  };
  /** `read` with `value` forced on the one `place`, and no other place written. */
  const forced = (read: Read, place: CollectionSlotPlaceV1, value: readonly unknown[]): Read => ({
    collection: read.collection,
    places: [{ place, verdict: "takes", value: value as never }],
  });
  /**
   * Checks the value of each place of `read` that takes the fields of `rows`: the place's entries, or
   * the columns a default list shows now, then the entry its source completes for each field. Returns their count.
   */
  const values = (read: Read, rows: readonly Kind[]): number => {
    const taken = read.places.filter((row): row is Taken => row.verdict === "takes");
    for (const { place, value } of taken) {
      expect(value, `${place.module} ${place.address}`).toEqual([
        ...((place.entries as readonly unknown[] | undefined) ??
          place.shown!.map((key) => ({ key, header: key === "name" ? "Name" : key }))),
        ...rows.map(
          (row) =>
            ({
              "create-fields": row.form,
              "edit-fields": row.edit ?? row.form,
              "filter-fields": row.filter,
              "row-keys": { key: row.key, header: row.form.label },
            })[place.source],
        ),
      ]);
    }
    return taken.length;
  };
  /**
   * Checks the places of `name` in `after`, a save that added `rows`, against their verdicts in
   * `read`. A place that takes, when the save `wrote` its value, stores exactly that. Every other
   * place keeps its class: one that follows holds every field, and so does one that derives when
   * the save `wrote` the places; an assembly's derived list that cannot hold some holds the others
   * (a borrowing assembly's only when the save wrote it); any other place holds none. A list left
   * out stays left out.
   */
  const settled = (
    after: Awaited<ReturnType<typeof reading>>,
    name: string,
    read: Read,
    rows: readonly Kind[],
    wrote: boolean,
  ): void => {
    expect(
      (after.collection(name).fields as readonly { readonly name: string }[])
        .slice(-rows.length)
        .map((field) => field.name),
    ).toEqual(rows.map((row) => row.row.name));
    for (const place of read.places) {
      const slot = place.place;
      if (slot.class === "hand-written") continue;
      const now = slots(after.collection(name)).find(
        (row) => row.instance === slot.instance && row.address === slot.address,
      )!;
      const label = `${slot.module} ${slot.address}`;
      if (place.verdict === "takes" && wrote) {
        expect([now.class, now.entries], label).toEqual(["stored", place.value]);
        continue;
      }
      const held = rows.map((row) =>
        (now.entries as readonly Recorded[] | undefined)?.some(
          (entry) => (entry.name ?? entry.key) === row.key,
        ),
      );
      expect([now.class, ...held], label).toEqual([
        slot.class,
        ...rows.map((row) =>
          now.entries === undefined
            ? undefined
            : place.verdict === "follows" ||
              (place.verdict === "derives" && wrote) ||
              (place.verdict === "cannot" &&
                place.reason === "kind" &&
                (slot.class === "assembly" || (slot.class === "derived" && wrote)) &&
                !place.fields.includes(row.row.name)),
        ),
      ]);
    }
  };

  let placed: Sources;
  let before: Awaited<ReturnType<typeof reading>>;
  /** The read of `placed` for each kind's field alone, by kind and collection. */
  let judged: ReadonlyMap<string, Readonly<Record<"contacts" | "recipes", Read>>>;
  beforeAll(async () => {
    // Outside assemblies, over `contacts`: a filter around a DataSource, a list with explicit columns,
    // both forms, a CSV import and a CSV export; and a page of cards whose create form has steps.
    const steps = [
      { label: "Who", fields: ["name", "email"] },
      { label: "More", fields: ["age", "vip"] },
    ];
    // A FieldFilter's content binds its filters: a DataSource, whose filters the host binds.
    // A new child of an update, and each child below it, under a new key.
    let minted = 0;
    const keyed = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(keyed)
        : typeof value === "object" && value !== null
          ? {
              ...("template" in value && !("key" in value) ? { key: `c:new${++minted}` } : {}),
              ...Object.fromEntries(
                Object.entries(value).map(([name, inner]) => [name, keyed(inner)]),
              ),
            }
          : value;
    const filtered = (detail: string) => ({
      kind: "child-template",
      ...child("DataSource", {
        views: {
          kind: "child-list",
          items: [
            child("RowsTable", {
              rows: scope("rows"),
              titleField: { kind: "field-path", path: ["name"] },
              detailField: { kind: "field-path", path: [detail] },
            }),
          ],
        },
      }),
    });
    placed = await applied(saved, [
      {
        template: { library: "FieldFilter" },
        fills: { collection: literal("contacts"), content: filtered("email") },
        placement: { kind: "module", path: "src/ContactFilter.tsx", export: "named" },
      },
      {
        template: { library: "RecordList" },
        fills: {
          collection: literal("contacts"),
          sortDescending: literal(false),
          presentation: literal("table"),
          columns: literal([{ key: "name", header: "Name" }]),
          toolbarActions: {
            kind: "child-list",
            items: [
              child("CreateRecordAction", {}),
              child("ImportCsvAction", {}),
              child("ExportCsvAction", {}),
            ],
          },
          rowActions: {
            kind: "child-list",
            items: [child("EditRecordAction", { rowId: scope("rowId") })],
          },
        },
        placement: { kind: "module", path: "src/ContactList.tsx", export: "named" },
      },
      {
        template: { library: "CollectionPage" },
        fills: {
          collection: literal("contacts"),
          list: {
            kind: "child-template",
            ...child("RecordList", {
              sortDescending: literal(false),
              presentation: literal("cards"),
              toolbarActions: {
                kind: "child-list",
                items: [child("CreateRecordAction", { steps: literal(steps) })],
              },
            }),
          },
        },
        placement: { kind: "route", path: "src/ContactCards.tsx", export: "named" },
      },
    ]);
    // On parts of the assembly that owns `recipes`: the list page's edit form is overridden. The record
    // page gains four sections: a filter with its own fields, a list with its own columns and create
    // form, a filter that sets none, and a list on its default columns.
    const main = first.instance("src/recipes-collection-page.tsx"),
      record = first.instance("src/recipes-record-page.tsx");
    const name = { name: "name", label: "Name", input: "text", required: true };
    const list = request(first.records.get(main.id)!.fills).list;
    placed = await updated(placed, {
      kind: "update",
      id: main.id,
      override: true,
      fills: {
        list: {
          ...list,
          fills: {
            ...list.fills,
            rowActions: {
              kind: "child-list",
              items: list.fills.rowActions.items.map((row: Recorded, index: number) =>
                index === 0 ? { ...row, fills: { ...row.fills, fields: literal([name]) } } : row,
              ),
            },
          },
        },
      },
    });
    const detail = request(first.records.get(record.id)!.fills).detail;
    const table = { sortDescending: literal(false), presentation: literal("table") };
    placed = await updated(placed, {
      kind: "update",
      id: record.id,
      override: true,
      fills: {
        detail: {
          ...detail,
          fills: {
            ...detail.fills,
            sections: {
              kind: "child-list",
              items: [
                child("FieldFilter", {
                  fields: literal([{ name: "servedOn", label: "Served", kind: "date" }]),
                  content: filtered("notes"),
                }),
                child("RecordList", {
                  ...table,
                  columns: literal([{ key: "name", header: "Name" }]),
                  toolbarActions: {
                    kind: "child-list",
                    items: [child("CreateRecordAction", { fields: literal([name]) })],
                  },
                }),
                child("FieldFilter", { content: filtered("notes") }),
                child("RecordList", table),
              ].map(keyed),
            },
          },
        },
      },
    });
    before = await reading(placed);
    judged = await judging(
      placed,
      (judge) =>
        new Map(
          kinds.map(({ kind, row }) => [
            kind,
            { contacts: judge("contacts", [row]), recipes: judge("recipes", [row]) },
          ]),
        ),
    );
  }, 240_000);

  it("classes the places the verdicts are read for", () => {
    expect(lines(before.collection("contacts").places)).toEqual([
      "src/Contact.tsx detail/fields row-keys shows",
      "src/ContactCard.tsx detail/fields row-keys stored",
      "src/ContactCards.tsx list/columns row-keys default-list",
      "src/ContactCards.tsx list/toolbarActions[0]/fields create-fields stored",
      "src/ContactFilter.tsx fields filter-fields stored",
      "src/ContactList.tsx columns row-keys stored",
      "src/ContactList.tsx rowActions[0]/fields edit-fields stored",
      "src/ContactList.tsx toolbarActions[0]/fields create-fields stored",
      "src/ContactList.tsx toolbarActions[1]/fields create-fields stored",
      "src/ContactList.tsx toolbarActions[2]/columns row-keys stored",
      "src/ContactTable.tsx list/columns row-keys stored",
      "src/ContactTable.tsx list/rowActions[0]/fields edit-fields stored",
      "src/ContactTable.tsx list/toolbarActions[0]/fields create-fields stored",
      "src/Contacts.tsx list/columns row-keys default-list",
      "src/Contacts.tsx list/rowActions[0]/fields edit-fields stored",
      "src/Contacts.tsx list/toolbarActions[0]/fields create-fields stored",
    ]);
    // A list an overriding section does not set is derived again by each fields update, like a list the blueprint does not set.
    expect(lines(before.collection("recipes").places)).toEqual([
      "src/recipes-collection-page.tsx actions[0]/fields create-fields assembly",
      "src/recipes-collection-page.tsx list/columns row-keys assembly",
      "src/recipes-collection-page.tsx list/rowActions[0]/fields edit-fields stored",
      "src/recipes-record-page.tsx detail/actions[0]/fields edit-fields assembly",
      "src/recipes-record-page.tsx detail/fields row-keys assembly",
      "src/recipes-record-page.tsx detail/sections[0]/fields filter-fields stored",
      "src/recipes-record-page.tsx detail/sections[1]/columns row-keys stored",
      "src/recipes-record-page.tsx detail/sections[1]/toolbarActions[0]/fields create-fields stored",
      "src/recipes-record-page.tsx detail/sections[2]/fields filter-fields assembly",
      "src/recipes-record-page.tsx detail/sections[3]/columns row-keys default-list",
    ]);
  });

  it.each(kinds)(
    "$kind: gives each place its verdict, and each place that takes its entries then the entry its source completes",
    ({ kind, row }) => {
      const { contacts, recipes } = judged.get(kind)!;
      // A filter holds number, date, boolean and enum fields; a CSV import holds no link. Every other source holds every kind.
      const filtered = (verdict: string) =>
        kindOf(kind).filter === undefined ? `cannot kind ${row.name}` : verdict;
      const imported = row.kind.startsWith("link:") ? `cannot kind ${row.name}` : "takes";
      expect(verdicts(contacts)).toEqual(
        [
          "src/Contact.tsx detail/fields follows",
          "src/ContactCard.tsx detail/fields takes",
          "src/ContactCards.tsx list/columns takes",
          "src/ContactCards.tsx list/toolbarActions[0]/fields cannot steps",
          `src/ContactFilter.tsx fields ${filtered("takes")}`,
          "src/ContactList.tsx columns takes",
          "src/ContactList.tsx rowActions[0]/fields takes",
          "src/ContactList.tsx toolbarActions[0]/fields takes",
          `src/ContactList.tsx toolbarActions[1]/fields ${imported}`,
          "src/ContactList.tsx toolbarActions[2]/columns takes",
          "src/ContactTable.tsx list/columns takes",
          "src/ContactTable.tsx list/rowActions[0]/fields takes",
          "src/ContactTable.tsx list/toolbarActions[0]/fields takes",
          "src/Contacts.tsx list/columns takes",
          "src/Contacts.tsx list/rowActions[0]/fields takes",
          "src/Contacts.tsx list/toolbarActions[0]/fields takes",
        ].sort(),
      );
      expect(verdicts(recipes)).toEqual(
        [
          "src/recipes-collection-page.tsx actions[0]/fields follows",
          "src/recipes-collection-page.tsx list/columns follows",
          "src/recipes-collection-page.tsx list/rowActions[0]/fields takes",
          "src/recipes-record-page.tsx detail/actions[0]/fields follows",
          "src/recipes-record-page.tsx detail/fields follows",
          `src/recipes-record-page.tsx detail/sections[0]/fields ${filtered("takes")}`,
          "src/recipes-record-page.tsx detail/sections[1]/columns takes",
          "src/recipes-record-page.tsx detail/sections[1]/toolbarActions[0]/fields takes",
          `src/recipes-record-page.tsx detail/sections[2]/fields ${filtered("follows")}`,
          "src/recipes-record-page.tsx detail/sections[3]/columns takes",
        ].sort(),
      );
      values(contacts, [kindOf(kind)]);
      values(recipes, [kindOf(kind)]);
      // A default list, outside assemblies and on a part: the column it shows now, then the new one.
      const column = { key: kindOf(kind).key, header: kindOf(kind).form.label };
      expect(at(contacts, "src/Contacts.tsx", "list/columns")).toMatchObject({
        place: { class: "default-list", shown: ["name"] },
        value: [{ key: "name", header: "Name" }, column],
      });
      expect(
        at(recipes, "src/recipes-record-page.tsx", "detail/sections[3]/columns"),
      ).toMatchObject({
        place: { class: "default-list", shown: ["name"], assembly: { part: "record" } },
        value: [{ key: "name", header: "Name" }, column],
      });
    },
  );

  // Three saves give each collection every kind: the kinds a filter holds, text (which a CSV import holds) and a link.
  const held = ["number", "boolean", "date", "list of values", "required number with a default"];
  it.each([
    { contacts: held, recipes: ["text", "link"] },
    { contacts: ["text"], recipes: held },
    { contacts: ["link"], recipes: [] },
  ])(
    "saves and stores every value that takes, with its collection's write: contacts gains $contacts, recipes gains $recipes",
    async (gains) => {
      const groups = Object.entries(gains)
        .filter(([, group]) => group.length > 0)
        .map(([name, group]) => ({ name, rows: group.map(kindOf) }));
      const reads = await judging(placed, (judge) =>
        groups.map((group) =>
          judge(
            group.name,
            group.rows.map((row) => row.row),
          ),
        ),
      );
      for (const [index, group] of groups.entries())
        expect(values(reads[index]!, group.rows), group.name).toBeGreaterThan(0);
      // Each collection's write with its values: on the owning assembly's parts by address, elsewhere in an update of the instance.
      const result = await set(
        placed,
        groups.flatMap((group, index) =>
          saving(
            reads[index]!,
            group.rows.map((row) => row.row),
            before.records,
          ),
        ),
      );
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      const after = await reading(result.files);
      expect(after.instances.map((instance) => instance.status.integrity)).toEqual(
        after.instances.map(() => "clean"),
      );
      for (const [index, group] of groups.entries())
        settled(after, group.name, reads[index]!, group.rows, true);
    },
    120_000,
  );

  it("a board's card fields take the new fields, stored or left out (title-only cards show none), and the save stores both", async () => {
    let boards = await applied(placed, [
      {
        template: { library: "Collection" },
        fills: {
          name: literal("jobs"),
          fields: literal({
            name: { type: "text", required: true },
            owner: { type: "text" },
            stage: { type: "enum", values: ["open", "done"] },
          }),
          title: literal("name"),
        },
        placement: { kind: "module", path: "src/jobs.ts", export: "named" },
      },
    ]);
    const board = (path: string, cardFields: Record<string, unknown>) => ({
      template: { library: "RecordKanban" },
      fills: {
        collection: literal("jobs"),
        statusField: { kind: "field-path", path: ["stage"] },
        ...cardFields,
      },
      placement: { kind: "module", path, export: "named" },
    });
    boards = await applied(boards, [
      board("src/JobBoard.tsx", { cardFields: literal([{ key: "owner", header: "Owner" }]) }),
      board("src/JobCards.tsx", {}),
    ]);
    const rows = [kindOf("text"), kindOf("list of values")];
    const [read] = await judging(boards, (judge) => [
      judge(
        "jobs",
        rows.map((row) => row.row),
      ),
    ]);
    expect(verdicts(read!)).toEqual([
      "src/JobBoard.tsx cardFields takes",
      "src/JobCards.tsx cardFields takes",
    ]);
    const added = rows.map((row) => ({ key: row.key, header: row.form.label }));
    expect(at(read!, "src/JobBoard.tsx", "cardFields")).toMatchObject({
      place: { class: "stored", template: "library:RecordKanban" },
      value: [{ key: "owner", header: "Owner" }, ...added],
    });
    expect(at(read!, "src/JobCards.tsx", "cardFields")).toMatchObject({
      place: { class: "default-list", shown: [] },
      value: added,
    });
    expect(values(read!, rows)).toBe(2);
    const result = await set(
      boards,
      saving(
        read!,
        rows.map((row) => row.row),
        (await reading(boards)).records,
      ),
    );
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    settled(await reading(result.files), "jobs", read!, rows, true);
  }, 120_000);

  it("leaves a place without the fields when the collection is written alone, unless it follows", async () => {
    // Every kind at once, to a collection of each owner: an assembly, a Collection instance and a declaration in source.
    const rows = kinds.map((row) => row.row);
    const reads = await judging(placed, (judge) => ({
      recipes: judge("recipes", rows),
      contacts: judge("contacts", rows),
      notes: judge("notes", rows),
    }));
    // No partial fit: a filter that holds five of the seven fields cannot take them.
    expect(verdicts(reads.recipes)).toEqual([
      "src/recipes-collection-page.tsx actions[0]/fields follows",
      "src/recipes-collection-page.tsx list/columns follows",
      "src/recipes-collection-page.tsx list/rowActions[0]/fields takes",
      "src/recipes-record-page.tsx detail/actions[0]/fields follows",
      "src/recipes-record-page.tsx detail/fields follows",
      "src/recipes-record-page.tsx detail/sections[0]/fields cannot kind nick+source",
      "src/recipes-record-page.tsx detail/sections[1]/columns takes",
      "src/recipes-record-page.tsx detail/sections[1]/toolbarActions[0]/fields takes",
      "src/recipes-record-page.tsx detail/sections[2]/fields cannot kind nick+source",
      "src/recipes-record-page.tsx detail/sections[3]/columns takes",
    ]);
    // A borrowing assembly's forms derive the fields once their part's update runs, which a write
    // alone leaves out; its list left out and a hand-written module are named and not changed; a
    // detail left out shows every field.
    expect(verdicts(reads.notes)).toEqual([
      "src/NoteBrowser.tsx detail/fields follows",
      "src/NoteBrowser.tsx list/columns cannot borrowed",
      "src/NoteBrowser.tsx list/rowActions[1]/fields derives",
      "src/NoteBrowser.tsx list/toolbarActions[0]/fields derives",
      "src/note-operations.tsx cannot hand-written",
    ]);
    const result = await set(
      placed,
      Object.values(reads).map(
        (read) => saving({ collection: read.collection, places: [] }, rows, before.records)[0],
      ),
    );
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    const after = await reading(result.files);
    for (const [name, read] of Object.entries(reads)) settled(after, name, read, kinds, false);
    // The derived filter gained the five fields it holds.
    expect(
      (
        slots(after.collection("recipes")).find(
          (place) => place.address === "detail/sections[2]/fields",
        )!.entries as readonly Recorded[]
      ).map((entry) => entry.name),
    ).toEqual(["active", "rank", "score", "seenOn", "servedOn", "tier"]);
    expect(result.files.find((file) => file.path === "src/note-operations.tsx")).toEqual(
      placed.find((file) => file.path === "src/note-operations.tsx"),
    );
  }, 120_000);

  it("leaves a stamped date out of a borrowing assembly's forms, which never offer it", async () => {
    // The sweep's Dashboard: its notice asked for a stampWhen date in the create and edit forms.
    const read = await session(placed, undefined, (catalog) => {
      const collections = catalog.collections();
      if (collections.kind !== "collections") throw new Error(JSON.stringify(collections));
      const collection = collections.collections.find((row) => row.name === "notes")!;
      const result = catalog.collectionFieldPlaces(collection, [
        { name: "pinnedAt", type: "date", stampWhen: { pinned: true } },
      ]);
      if (result.kind !== "places") throw new Error(JSON.stringify(result));
      return { collection, places: result.places };
    });
    expect(verdicts(read)).toEqual([
      "src/NoteBrowser.tsx detail/fields follows",
      "src/NoteBrowser.tsx list/columns cannot borrowed",
      "src/NoteBrowser.tsx list/rowActions[1]/fields follows",
      "src/NoteBrowser.tsx list/toolbarActions[0]/fields follows",
      "src/note-operations.tsx cannot hand-written",
    ]);
  }, 120_000);

  it("refuses the forced entry of a kind the place cannot hold", async () => {
    const text = kindOf("text"),
      link = kindOf("link");
    // A text field in a filter, and a link in a CSV import.
    const filter = at(judged.get("text")!.contacts, "src/ContactFilter.tsx", "fields"),
      csv = at(judged.get("link")!.contacts, "src/ContactList.tsx", "toolbarActions[1]/fields");
    expect(filter).toMatchObject({
      verdict: "cannot",
      reason: "kind",
      fields: ["nick"],
      place: { class: "stored", source: "filter-fields" },
    });
    expect(csv).toMatchObject({
      verdict: "cannot",
      reason: "kind",
      fields: ["source"],
      place: { class: "stored", source: "create-fields", template: "library:ImportCsvAction" },
    });
    expect(
      await set(
        placed,
        saving(
          forced(judged.get("text")!.contacts, filter.place, [
            ...(filter.place.entries as readonly unknown[]),
            { name: "nick", label: "Nick", kind: "text" },
          ]),
          [text.row],
          before.records,
        ),
      ),
    ).toMatchObject({
      kind: "refused",
      entries: [1],
      diagnostics: [
        {
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          repair: { params: { slot: "fields.2" } },
        },
      ],
    });
    // The entry the create form beside it takes.
    expect(
      await set(
        placed,
        saving(
          forced(judged.get("link")!.contacts, csv.place, [
            ...(csv.place.entries as readonly unknown[]),
            link.form,
          ]),
          [link.row],
          before.records,
        ),
      ),
    ).toMatchObject({
      kind: "refused",
      entries: [1],
      diagnostics: [
        {
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          repair: { params: { slot: "toolbarActions[1]/fields.sourceId" } },
        },
      ],
    });
  }, 120_000);

  it("refuses the forced entry in a create form with steps", async () => {
    const { row, form } = kindOf("text");
    const { contacts } = judged.get("text")!;
    const steps = at(contacts, "src/ContactCards.tsx", "list/toolbarActions[0]/fields");
    expect(steps).toMatchObject({ verdict: "cannot", reason: "steps", place: { class: "stored" } });
    // The new input is in no step.
    expect(
      await set(
        placed,
        saving(
          forced(contacts, steps.place, [...(steps.place.entries as readonly unknown[]), form]),
          [row],
          before.records,
        ),
      ),
    ).toMatchObject({
      kind: "refused",
      entries: [1],
      diagnostics: [
        {
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          repair: { params: { slot: "list/toolbarActions[0]/steps.nick" } },
        },
      ],
    });
  }, 120_000);

  it("takes the field on an instance with a hand edit it does not touch, and the update merges", async () => {
    const { row } = kindOf("text");
    const taken = at(judged.get("text")!.contacts, "src/ContactCard.tsx", "detail/fields") as Taken;
    expect(taken.verdict).toBe("takes");
    const diverged = edited(placed, "src/ContactCard.tsx", pageClass, 'class="mx-auto"');
    const contacts = await judging(diverged, (judge) => judge("contacts", [row]));
    const place = at(contacts, "src/ContactCard.tsx", "detail/fields") as Taken;
    expect(place).toMatchObject({ verdict: "takes", place: { class: "stored" } });
    expect(place.value).toEqual(taken.value);
    const merged = await set(
      diverged,
      saving(forced(contacts, place.place, place.value), [row], before.records),
    );
    if (merged.kind !== "applied") throw new Error(JSON.stringify(merged));
    expect(merged.files.find((file) => file.path === "src/ContactCard.tsx")!.source).toContain(
      'class="mx-auto"',
    );
  }, 120_000);

  /** A field add's `places`, one line each, sorted: the module, the address, the outcome and its reason. */
  const outcomes = (read: Read, places: readonly unknown[] | undefined): readonly string[] =>
    (places as readonly Readonly<Record<string, string>>[])
      .map((place) => {
        if (place.module !== undefined) return `${place.module} ${place.outcome} ${place.reason}`;
        const module = read.places.find(
          (row) => row.place.class !== "hand-written" && row.place.instance === place.instance,
        )!.place.module;
        return `${module} ${place.address} ${place.outcome}${place.reason === undefined ? "" : ` ${place.reason}`}`;
      })
      .sort();
  /** `read` as a field add saves it: a place that takes the fields but is skipped keeps its list. */
  const asWritten = (read: Read): Read => ({
    collection: read.collection,
    places: read.places.map((row) =>
      row.verdict === "takes" &&
      (row.place.class === "default-list" ||
        (row.place as Taken["place"]).source === "filter-fields" ||
        (row.place as Taken["place"]).assembly !== undefined)
        ? ({ place: row.place, verdict: "cannot", reason: "kind", fields: [] } as unknown as Judged)
        : row,
    ),
  });
  const fieldAdd = (collection: string, rows: readonly CollectionNewFieldV1[]) => ({
    kind: "collection.field.add",
    collection,
    fields: collectionFieldAddListV1(rows),
  });

  it.each(kinds)(
    "$kind: a field add saves its collection with every list outside assemblies that takes it, and reports each place",
    async ({ kind, row }) => {
      const { contacts } = judged.get(kind)!;
      const filtered = kindOf(kind).filter === undefined ? "skipped kind" : "skipped filter";
      const imported = row.kind.startsWith("link:") ? "skipped kind" : "written";
      const result = await set(placed, [fieldAdd("contacts", [row])]);
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      expect(result.entries).toHaveLength(1);
      expect(result.entries[0]!.changed).toBe(true);
      expect(outcomes(contacts, result.entries[0]!.places)).toEqual(
        [
          "src/Contact.tsx detail/fields follows",
          "src/ContactCard.tsx detail/fields written",
          "src/ContactCards.tsx list/columns skipped default-list",
          "src/ContactCards.tsx list/toolbarActions[0]/fields skipped steps",
          `src/ContactFilter.tsx fields ${filtered}`,
          "src/ContactList.tsx columns written",
          "src/ContactList.tsx rowActions[0]/fields written",
          "src/ContactList.tsx toolbarActions[0]/fields written",
          `src/ContactList.tsx toolbarActions[1]/fields ${imported}`,
          "src/ContactList.tsx toolbarActions[2]/columns written",
          "src/ContactTable.tsx list/columns written",
          "src/ContactTable.tsx list/rowActions[0]/fields written",
          "src/ContactTable.tsx list/toolbarActions[0]/fields written",
          "src/Contacts.tsx list/columns skipped default-list",
          "src/Contacts.tsx list/rowActions[0]/fields written",
          "src/Contacts.tsx list/toolbarActions[0]/fields written",
          // A new enum field joins every instance's value colors, which each update computes.
          ...(row.kind === "enum"
            ? [
                "src/Contact.tsx detail/colors written",
                "src/ContactCard.tsx detail/colors written",
                "src/ContactCards.tsx list/colors written",
                "src/ContactFilter.tsx content/views[0]/colors written",
                "src/ContactList.tsx colors written",
                "src/ContactTable.tsx list/colors written",
                "src/Contacts.tsx list/colors written",
              ]
            : []),
        ].sort(),
      );
      const after = await reading(result.files);
      expect(after.instances.map((instance) => instance.status.integrity)).toEqual(
        after.instances.map(() => "clean"),
      );
      settled(after, "contacts", asWritten(contacts), [kindOf(kind)], true);
    },
    120_000,
  );

  it("a field add on an assembly's collection: the parts follow, and a list an override holds is skipped with the part's update, which writes it in a later save", async () => {
    const { row } = kindOf("text");
    const { recipes } = judged.get("text")!;
    const result = await set(placed, [fieldAdd("recipes", [row])]);
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    const places = result.entries[0]!.places!;
    expect(outcomes(recipes, places)).toEqual([
      "src/recipes-collection-page.tsx actions[0]/fields follows",
      "src/recipes-collection-page.tsx list/columns follows",
      "src/recipes-collection-page.tsx list/rowActions[0]/fields skipped override",
      "src/recipes-record-page.tsx detail/actions[0]/fields follows",
      "src/recipes-record-page.tsx detail/fields follows",
      "src/recipes-record-page.tsx detail/sections[0]/fields skipped kind",
      "src/recipes-record-page.tsx detail/sections[1]/columns skipped override",
      "src/recipes-record-page.tsx detail/sections[1]/toolbarActions[0]/fields skipped override",
      "src/recipes-record-page.tsx detail/sections[2]/fields skipped kind",
      "src/recipes-record-page.tsx detail/sections[3]/columns skipped default-list",
    ]);
    const after = await reading(result.files);
    expect(after.instances.map((instance) => instance.status.integrity)).toEqual(
      after.instances.map(() => "clean"),
    );
    settled(after, "recipes", asWritten(recipes), [kindOf("text")], true);
    // The edit form the override holds: its update, sent alone, writes the field there.
    const main = before.instance("src/recipes-collection-page.tsx");
    const held = places.find(
      (place) =>
        (place as { address?: string }).address === "list/rowActions[0]/fields" &&
        (place as { instance?: string }).instance === main.id,
    ) as { readonly update?: Recorded };
    expect(held.update).toMatchObject({
      kind: "instance.update",
      id: main.id,
      changes: { override: true },
    });
    const repaired = await set(result.files, [held.update]);
    if (repaired.kind !== "applied") throw new Error(JSON.stringify(repaired));
    const edit = slots((await reading(repaired.files)).collection("recipes")).find(
      (place) => place.instance === main.id && place.address === "list/rowActions[0]/fields",
    )!;
    expect(edit.entries).toEqual(
      (at(recipes, "src/recipes-collection-page.tsx", "list/rowActions[0]/fields") as Taken).value,
    );
    // It writes only that slot: the lists the parameter derives keep the field, the part records
    // no other override, and a later field add saves as the first did.
    const now = await reading(repaired.files);
    expect(Object.keys(now.records.get(main.id)!.overrides ?? {})).toEqual(
      Object.keys((await reading(result.files)).records.get(main.id)!.overrides ?? {}),
    );
    for (const address of ["actions[0]/fields", "list/columns"]) {
      const place = slots(now.collection("recipes")).find(
        (row) => row.instance === main.id && row.address === address,
      )!;
      expect(place.class, address).toBe("assembly");
      expect(
        (place.entries as readonly Recorded[]).some(
          (entry) => (entry.name ?? entry.key) === "nick",
        ),
        address,
      ).toBe(true);
    }
    expect(await set(repaired.files, [fieldAdd("recipes", [kindOf("number").row])])).toMatchObject({
      kind: "applied",
    });
  }, 120_000);

  it("a field add on an assembly's collection merges one update of that assembly's other parameters, which may use the new field", async () => {
    const vegan = { name: "vegan", kind: "boolean" } as CollectionNewFieldV1;
    const assembly = before.instance("src/recipes-collection-page.tsx").assembly!.id;
    const update = (changes: Recorded) => ({ kind: "assembly.update", id: assembly, changes });
    const badges = update({ params: { badges: [{ field: "vegan", label: "Plant-based" }] } });
    // The field add, then the update, in two writes.
    const added = await set(placed, [fieldAdd("recipes", [vegan])]);
    if (added.kind !== "applied") throw new Error(JSON.stringify(added));
    const apart = await set(added.files, [badges]);
    if (apart.kind !== "applied") throw new Error(JSON.stringify(apart));
    const sources = (files: Sources) => files.map((file) => [file.path, file.source]);
    expect(sources(apart.files).join()).toContain('label: "Plant-based"');
    // In one write, in either order: the same sources, each entry changed.
    for (const entries of [
      [fieldAdd("recipes", [vegan]), badges],
      [badges, fieldAdd("recipes", [vegan])],
    ]) {
      const both = await set(placed, entries);
      if (both.kind !== "applied") throw new Error(JSON.stringify(both));
      expect(both.entries).toMatchObject([{ changed: true }, { changed: true }]);
      expect(sources(both.files)).toEqual(sources(apart.files));
    }
    // The merged update's own refusal names both entries.
    const wrong = update({ params: { badges: [{ field: "name", label: "Named" }] } });
    expect(await set(placed, [fieldAdd("recipes", [vegan]), wrong])).toMatchObject({
      kind: "refused",
      entries: [0, 1],
    });
    // An update the field add cannot merge refuses, naming what collides and the entry to send later.
    const refusal = (message: string) => ({
      kind: "refused",
      entries: [0, 1],
      diagnostics: [
        {
          code: "KST_BATCH_CONFLICT",
          message,
          repair: { params: { reason: "same-assembly", entries: [0, 1], id: assembly } },
        },
      ],
    });
    // An update that sets fields alone has nothing left to merge.
    const withVegan = [...recipeFields, { name: "vegan", type: "boolean" }];
    for (const [params, fix] of [
      [{ fields: withVegan }, "Leave entry 1 out of this write"],
      [
        { title: "Dishes", fields: withVegan },
        "Leave fields out of entry 1's params; its other params merge with entry 0",
      ],
    ] as const)
      expect(await set(placed, [fieldAdd("recipes", [vegan]), update({ params })])).toMatchObject(
        refusal(
          `Entries 0 and 1 both set parameter fields of assembly ${assembly}: entry 0, a collection.field.add, adds the new fields to it. ${fix}`,
        ),
      );
    expect(
      await set(placed, [
        fieldAdd("recipes", [vegan]),
        update({
          append: { template: { library: "RecordList" }, slot: "rowActions", children: [] },
        }),
      ]),
    ).toMatchObject(
      refusal(
        `Entries 0 and 1 both update assembly ${assembly}: entry 0, a collection.field.add, sets its fields parameter, and entry 1 changes its append, which a field add does not merge. Send entry 1 in a later write`,
      ),
    );
    // Two updates: which to give in one, or which to send later.
    const titled = update({ params: { title: "Dishes" } });
    const fielded = update({
      params: { title: "Dishes", fields: [...recipeFields, { name: "vegan", type: "boolean" }] },
    });
    const appended = update({
      append: { template: { library: "RecordList" }, slot: "rowActions", children: [] },
    });
    for (const [entries, fix] of [
      [
        [badges, fieldAdd("recipes", [vegan]), titled],
        "Give both updates' changes in one assembly.update; it merges with the field add",
      ],
      [
        [badges, fieldAdd("recipes", [vegan]), appended],
        "Entry 2 changes its append, which a field add does not merge: send entry 2 in a later write. Keep entry 0 in this write; it merges with the field add",
      ],
      [
        [fielded, fieldAdd("recipes", [vegan]), titled],
        "Give both updates' changes, without fields, in one assembly.update; it merges with the field add",
      ],
      [
        [fielded, fieldAdd("recipes", [vegan]), appended],
        "Entry 2 changes its append, which a field add does not merge: send entry 2 in a later write. Keep entry 0 in this write; it merges with the field add once fields is left out of its params",
      ],
      [
        [update({ params: { fields: withVegan } }), fieldAdd("recipes", [vegan]), appended],
        "Entry 2 changes its append, which a field add does not merge: send entry 2 in a later write. Leave entry 0 out: entry 1 already adds the new fields to fields",
      ],
      [
        [appended, fieldAdd("recipes", [vegan]), appended],
        "Neither merges with a field add (entry 0 changes its append, entry 2 its append): send entry 0 in a later write and entry 2 in the write after it",
      ],
    ] as const)
      expect(await set(placed, entries)).toMatchObject({
        kind: "refused",
        entries: [0, 2],
        diagnostics: [
          {
            code: "KST_BATCH_CONFLICT",
            message: `Entries 0 and 2 both update assembly ${assembly}, and entry 1, a collection.field.add, also sets its fields parameter. ${fix}`,
            repair: { params: { reason: "same-assembly", entries: [0, 2], id: assembly } },
          },
        ],
      });
  }, 120_000);

  it("a field add on a hand-written collection: its declaration, then the lists that take it and a borrowing assembly's derived forms; a list left out and hand-written use are named, not changed", async () => {
    const { row } = kindOf("text");
    const listed = await applied(placed, [
      {
        template: { library: "RecordList" },
        fills: {
          collection: literal("notes"),
          sortDescending: literal(false),
          presentation: literal("table"),
          columns: literal([{ key: "body", header: "Body" }]),
          toolbarActions: { kind: "child-list", items: [child("CreateRecordAction", {})] },
        },
        placement: { kind: "module", path: "src/NoteList.tsx", export: "named" },
      },
    ]);
    const notes = await judging(listed, (judge) => judge("notes", [row]));
    const result = await set(listed, [fieldAdd("notes", [row])]);
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    expect(outcomes(notes, result.entries[0]!.places)).toEqual([
      "src/NoteBrowser.tsx detail/fields follows",
      "src/NoteBrowser.tsx list/columns skipped borrowed",
      "src/NoteBrowser.tsx list/rowActions[1]/fields written",
      "src/NoteBrowser.tsx list/toolbarActions[0]/fields written",
      "src/NoteList.tsx columns written",
      "src/NoteList.tsx toolbarActions[0]/fields written",
      "src/note-operations.tsx skipped hand-written",
    ]);
    const after = await reading(result.files);
    settled(after, "notes", asWritten(notes), [kindOf("text")], true);
    // The borrowing part still derives its forms: the field add recorded no override there.
    const browser = after.instance("src/NoteBrowser.tsx");
    expect(after.records.get(browser.id)!.overrides).toBeUndefined();
    expect(browser.status.integrity).toBe("clean");
    expect(result.files.find((file) => file.path === "src/note-operations.tsx")).toEqual(
      listed.find((file) => file.path === "src/note-operations.tsx"),
    );
  }, 120_000);

  it("a field add writes a borrowing CRUD's forms over the collection it reuses, so a later update of the assembly changes only what it asks", async () => {
    const { row } = kindOf("text");
    const tags = await judging(placed, (judge) => judge("tags", [row]));
    const assembly = before.instance("src/tags-collection-page.tsx").assembly!.id;
    const rename = {
      kind: "assembly.update",
      id: assembly,
      changes: { params: { title: "Labels" } },
    };
    // An update before the field add would plan the parts without the new field.
    expect(await set(placed, [rename, fieldAdd("tags", [row])])).toMatchObject({
      kind: "refused",
      entries: [0, 1],
      diagnostics: [
        {
          code: "KST_BATCH_CONFLICT",
          message: expect.stringMatching(
            new RegExp(
              `both change assembly ${assembly}: entry 1, a collection\\.field\\.add, writes .+ and entry 0 updates the assembly before it, so that update plans the part without the new fields; move entry 1 before entry 0$`,
              "u",
            ),
          ),
          repair: { params: { reason: "same-instance", entries: [0, 1] } },
        },
      ],
    });
    const result = await set(placed, [fieldAdd("tags", [row])]);
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    expect(
      outcomes(tags, result.entries[0]!.places).filter((line) => line.startsWith("src/tags-")),
    ).toEqual([
      "src/tags-collection-page.tsx actions[0]/fields written",
      "src/tags-collection-page.tsx list/columns skipped borrowed",
      "src/tags-collection-page.tsx list/rowActions[0]/fields written",
      "src/tags-record-page.tsx detail/actions[0]/fields written",
      "src/tags-record-page.tsx detail/fields skipped borrowed",
    ]);
    const grown = await reading(result.files);
    settled(grown, "tags", asWritten(tags), [kindOf("text")], true);
    const parts = ["src/tags-collection-page.tsx", "src/tags-record-page.tsx"].map(
      (path) => grown.instance(path).id,
    );
    for (const id of parts) expect(grown.records.get(id)!.overrides, id).toBeUndefined();
    // An update of the CRUD that only renames its list page plans its parts again: the forms keep
    // the field, and nothing but the title changes.
    const renamed = await set(result.files, [rename]);
    if (renamed.kind !== "applied") throw new Error(JSON.stringify(renamed));
    const after = await reading(renamed.files);
    for (const id of parts) {
      const { title, ...rest } = after.records.get(id)!.fills;
      const { title: before, ...held } = grown.records.get(id)!.fills;
      expect(rest, id).toEqual(held);
      if (before !== undefined || title !== undefined) expect(title, id).toEqual(literal("Labels"));
    }
    // The field add, then the rename, in one write: the update plans every part the field add
    // writes again, the record page too, whose own input the rename leaves as it is, so the write
    // leaves what the two writes leave.
    const both = await set(placed, [fieldAdd("tags", [row]), rename]);
    if (both.kind !== "applied") throw new Error(JSON.stringify(both));
    expect(both.entries).toMatchObject([{ changed: true }, { changed: true }]);
    expect(
      outcomes(tags, both.entries[0]!.places).filter((line) => line.startsWith("src/tags-")),
    ).toEqual(
      outcomes(tags, result.entries[0]!.places).filter((line) => line.startsWith("src/tags-")),
    );
    const joined = await reading(both.files);
    for (const id of parts) {
      expect(joined.records.get(id)!.fills, id).toEqual(after.records.get(id)!.fills);
      expect(joined.records.get(id)!.overrides, id).toBeUndefined();
    }
    // A host's save (the classifier's) writes the collection itself, then names the parts the
    // assembly's update plans again: the same result.
    const hosted = await set(placed, [
      {
        kind: "nf-edit",
        nfEdit: {
          operations: [
            {
              kind: "collection.field.add",
              module: { kind: "module", path: "src/notes.ts" },
              collection: "tags",
              fields: collectionFieldAddListV1([row]),
            },
          ],
        },
      },
      {
        ...rename,
        changes: {
          params: { title: "Labels" },
          replan: ["src/tags-collection-page.tsx", "src/tags-record-page.tsx"].map(
            (path) => grown.instance(path).assembly!.part,
          ),
        },
      },
    ]);
    if (hosted.kind !== "applied") throw new Error(JSON.stringify(hosted));
    const viaHost = await reading(hosted.files);
    for (const id of parts)
      expect(viaHost.records.get(id)!.fills, id).toEqual(joined.records.get(id)!.fills);
    // An update that turns the record page off removes it: its form reads `skipped` `removed`.
    const off = await set(placed, [
      fieldAdd("tags", [row]),
      { ...rename, changes: { params: { withRecordPage: false } } },
    ]);
    if (off.kind !== "applied") throw new Error(JSON.stringify(off));
    expect(
      outcomes(tags, off.entries[0]!.places).filter((line) => line.startsWith("src/tags-")),
    ).toEqual([
      "src/tags-collection-page.tsx actions[0]/fields written",
      "src/tags-collection-page.tsx list/columns skipped borrowed",
      "src/tags-collection-page.tsx list/rowActions[0]/fields written",
      "src/tags-record-page.tsx detail/actions[0]/fields skipped removed",
      "src/tags-record-page.tsx detail/fields skipped borrowed",
    ]);
    // An update with an `append` takes no other change, so the field add's write still waits.
    expect(
      await set(placed, [
        fieldAdd("tags", [row]),
        {
          kind: "assembly.update",
          id: assembly,
          changes: {
            append: { template: { library: "RecordList" }, slot: "rowActions", children: [] },
          },
        },
      ]),
    ).toMatchObject({
      kind: "refused",
      entries: [0, 1],
      diagnostics: [
        {
          code: "KST_BATCH_CONFLICT",
          message: expect.stringMatching(
            /and entry 1 updates the assembly; send entry 1 in a later write$/u,
          ),
        },
      ],
    });
    // A later update that only renames the list page again changes nothing else.
    const again = await set(both.files, [{ ...rename, changes: { params: { title: "Topics" } } }]);
    if (again.kind !== "applied") throw new Error(JSON.stringify(again));
    const last = await reading(again.files);
    for (const id of parts) {
      const { title, ...rest } = last.records.get(id)!.fills;
      const { title: before, ...held } = joined.records.get(id)!.fills;
      expect(rest, id).toEqual(held);
      if (before !== undefined || title !== undefined) expect(title, id).toEqual(literal("Topics"));
    }
  }, 120_000);

  it("a borrowing Dashboard's list a parameter feeds is skipped with that parameter's assembly.update, which writes it", async () => {
    const { row } = kindOf("text");
    for (const listColumns of [[{ key: "label", header: "Label" }], undefined]) {
      const dashboard = await applied(placed, [
        {
          blueprint: "Dashboard",
          params: {
            collection: "tags",
            titleField: "label",
            ...(listColumns === undefined ? {} : { listColumns }),
          },
          placements: { main: { kind: "route", path: "src/TagBoard.tsx", export: "named" } },
        },
      ]);
      const main = (await reading(dashboard)).instance("src/TagBoard.tsx");
      const result = await set(dashboard, [fieldAdd("tags", [row])]);
      if (result.kind !== "applied") throw new Error(JSON.stringify(result));
      const place = result.entries[0]!.places!.find(
        (at) => (at as { instance?: string }).instance === main.id && "update" in at,
      ) as Recorded;
      // Left on its default columns, the list shows the title column, which the update keeps first.
      const columns = [
        { key: "label", header: "Label" },
        { key: "nick", header: "Nick" },
      ];
      const update = {
        kind: "assembly.update",
        id: main.assembly!.id,
        changes: { params: { listColumns: columns } },
      };
      expect(place, listColumns === undefined ? "default columns" : "listColumns").toEqual({
        instance: main.id,
        address: "list/columns",
        template: "library:RecordList",
        outcome: "skipped",
        reason: "borrowed",
        update,
      });
      const sent = await set(result.files, [update]);
      if (sent.kind !== "applied") throw new Error(JSON.stringify(sent));
      const list = (await reading(sent.files)).records.get(main.id)!.fills.list as Recorded;
      expect(list.fills.columns).toEqual(literal(columns));
    }
  }, 120_000);

  it("a field add leaves a borrowing CRUD's part whose hand edits its derived form conflicts with, alone or beside an update of the assembly, and merges edits it keeps", async () => {
    const { row } = kindOf("text");
    const RECORD = "src/tags-record-page.tsx";
    // A hand edit that deletes the record page's edit form, whose list the field add derives again.
    const page = placed.find((file) => file.path === RECORD)!.source;
    const diverged = edited(
      placed,
      RECORD,
      /<CreateRecordForm fields[\s\S]*?\}\)\(rowId, values\)\} \/>/u.exec(page)![0],
      "",
    );
    const tags = await judging(diverged, (judge) => judge("tags", [row]));
    const record = before.instance(RECORD).id;
    const form = at(tags, RECORD, "detail/actions[0]/fields").place;
    expect(form).toMatchObject({ class: "derived", instance: record });
    // Alone, the field add's update of the part skips it: the form reads `skipped` `blocked`
    // with that refusal, and the collection and the other part are written.
    const alone = await set(diverged, [fieldAdd("tags", [row])]);
    if (alone.kind !== "applied") throw new Error(JSON.stringify(alone));
    expect(
      outcomes(tags, alone.entries[0]!.places).filter((line) => line.startsWith("src/tags-")),
    ).toEqual([
      "src/tags-collection-page.tsx actions[0]/fields written",
      "src/tags-collection-page.tsx list/columns skipped borrowed",
      "src/tags-collection-page.tsx list/rowActions[0]/fields written",
      "src/tags-record-page.tsx detail/actions[0]/fields skipped blocked",
      "src/tags-record-page.tsx detail/fields skipped borrowed",
    ]);
    expect(
      alone.entries[0]!.places!.find(
        (place) =>
          (place as Recorded).instance === record &&
          (place as Recorded).address === "detail/actions[0]/fields",
      ),
    ).toMatchObject({ repair: { code: "KST_TEMPLATE_INSTANCE_DIVERGED" } });
    expect(alone.files.find((file) => file.path === RECORD)).toEqual(
      diverged.find((file) => file.path === RECORD),
    );
    // Beside an update of the assembly the same: the update plans the part again (`replan`) and
    // leaves it as it is where that plan cannot keep its hand edits; the rest of the write saves.
    const assembly = before.instance(RECORD).assembly!.id;
    const part = before.instance(RECORD).assembly!.part;
    const rename = {
      kind: "assembly.update",
      id: assembly,
      changes: { params: { title: "Labels" } },
    };
    const both = await set(diverged, [fieldAdd("tags", [row]), rename]);
    if (both.kind !== "applied") throw new Error(JSON.stringify(both));
    expect(both.entries).toMatchObject([{ changed: true }, { changed: true }]);
    expect(
      outcomes(tags, both.entries[0]!.places).filter((line) => line.startsWith("src/tags-")),
    ).toEqual(
      outcomes(tags, alone.entries[0]!.places).filter((line) => line.startsWith("src/tags-")),
    );
    expect(
      both.entries[0]!.places!.find(
        (place) =>
          (place as Recorded).instance === record &&
          (place as Recorded).address === "detail/actions[0]/fields",
      ),
    ).toMatchObject({
      repair: { code: "KST_TEMPLATE_INSTANCE_DIVERGED" },
      update: {
        kind: "instance.update",
        id: record,
        changes: { repair: { kind: "replace", discardEdits: true } },
      },
    });
    expect(both.files.find((file) => file.path === RECORD)).toEqual(
      diverged.find((file) => file.path === RECORD),
    );
    expect(both.entries[1]!.replanned).toBeUndefined();
    // A host's save names the part in `replan` itself: its entry reports the part `blocked`.
    const hostAdd = {
      kind: "nf-edit",
      nfEdit: {
        operations: [
          {
            kind: "collection.field.add",
            module: { kind: "module", path: "src/notes.ts" },
            collection: "tags",
            fields: collectionFieldAddListV1([row]),
          },
        ],
      },
    };
    const hosted = await set(diverged, [
      hostAdd,
      { ...rename, changes: { ...rename.changes, replan: [part] } },
    ]);
    if (hosted.kind !== "applied") throw new Error(JSON.stringify(hosted));
    expect(hosted.entries[1]!.replanned).toEqual([
      {
        part,
        instance: record,
        outcome: "blocked",
        repair: { code: "KST_TEMPLATE_INSTANCE_DIVERGED", message: expect.any(String) },
      },
    ]);
    expect(hosted.files.find((file) => file.path === RECORD)).toEqual(
      diverged.find((file) => file.path === RECORD),
    );
    // A host's save without an update of the assembly clears the form in the part's own update,
    // sent with `conflicts: "skip"` as the field add alone sends it: the part is left as it is and
    // its entry reports the refusal (`blocked`); the rest of the write saves.
    const cleared = instanceSlotWritesV1(before.records.get(record)!.fills as never, [
      { address: "detail/actions[0]/fields", value: null as never },
    ]);
    if ("missing" in cleared) throw new Error(cleared.missing);
    const clear = { kind: "instance.update", id: record, changes: { fills: cleared.fills } };
    const skipping = await set(diverged, [
      hostAdd,
      { ...clear, changes: { ...clear.changes, conflicts: "skip" } },
    ]);
    if (skipping.kind !== "applied") throw new Error(JSON.stringify(skipping));
    expect(skipping.entries).toEqual([
      expect.objectContaining({ changed: true }),
      {
        changed: false,
        blocked: { code: "KST_TEMPLATE_INSTANCE_DIVERGED", message: expect.any(String) },
      },
    ]);
    expect(skipping.files.find((file) => file.path === RECORD)).toEqual(
      diverged.find((file) => file.path === RECORD),
    );
    expect(skipping.files.find((file) => file.path === "src/notes.ts")).not.toEqual(
      diverged.find((file) => file.path === "src/notes.ts"),
    );
    // Without it the part's update refuses the whole save.
    expect(await set(diverged, [hostAdd, clear])).toMatchObject({
      kind: "refused",
      diagnostics: [{ code: "KST_TEMPLATE_INSTANCE_DIVERGED" }],
    });
    // An update that changes nothing, beside a field add that writes other instances, still
    // reports the part: its plan holds no new field, so the hand edit stays and nothing conflicts.
    const idle = await set(diverged, [
      fieldAdd("notes", [row]),
      { kind: "assembly.update", id: assembly, changes: { replan: [part] } },
    ]);
    if (idle.kind !== "applied") throw new Error(JSON.stringify(idle));
    expect(idle.entries[1]).toEqual({
      changed: false,
      replanned: [{ part, instance: record, outcome: "written" }],
    });
    // On a clean project the host's entry reports the part `written`, or `removed` where the
    // update turns it off.
    const clean = await set(placed, [
      hostAdd,
      { ...rename, changes: { params: { withRecordPage: false }, replan: [part] } },
    ]);
    if (clean.kind !== "applied") throw new Error(JSON.stringify(clean));
    expect(clean.entries[1]!.replanned).toEqual([{ part, instance: record, outcome: "removed" }]);
    const planned = await set(placed, [
      hostAdd,
      { ...rename, changes: { ...rename.changes, replan: [part] } },
    ]);
    if (planned.kind !== "applied") throw new Error(JSON.stringify(planned));
    expect(planned.entries[1]!.replanned).toEqual([{ part, instance: record, outcome: "written" }]);
    // A hand edit the new plan keeps merges: the form is written into the edited part.
    const merging = edited(placed, RECORD, pageClass, 'class="mx-auto"');
    const merged = await set(merging, [fieldAdd("tags", [row]), rename]);
    if (merged.kind !== "applied") throw new Error(JSON.stringify(merged));
    expect(
      merged.entries[0]!.places!.find(
        (place) =>
          (place as Recorded).instance === record &&
          (place as Recorded).address === "detail/actions[0]/fields",
      ),
    ).toEqual({
      instance: record,
      address: "detail/actions[0]/fields",
      template: "library:EditRecordAction",
      outcome: "written",
      merged: true,
    });
    const source = merged.files.find((file) => file.path === RECORD)!.source;
    expect(source).toContain('class="mx-auto"');
    expect(source).toContain(`name: "${row.name}"`);
  }, 120_000);

  it("a field add of enum values writes a borrowing CRUD's derived places with them, so a later update of the assembly changes only what it asks", async () => {
    const tier = kindOf("list of values").row;
    const first = await set(placed, [fieldAdd("tags", [tier])]);
    if (first.kind !== "applied") throw new Error(JSON.stringify(first));
    // A new enum field joins the colors the borrowing part derives from the schema at once.
    const added = await reading(first.files);
    const part = added.instance("src/tags-collection-page.tsx");
    const retitled = await set(first.files, [
      { kind: "assembly.update", id: part.assembly!.id, changes: { params: { title: "Labels" } } },
    ]);
    if (retitled.kind !== "applied") throw new Error(JSON.stringify(retitled));
    const { title: _retitled, ...kept } = (await reading(retitled.files)).records.get(
      part.id,
    )!.fills;
    const { title: _added, ...before } = added.records.get(part.id)!.fills;
    expect(kept).toEqual(before);
    const widened = await set(first.files, [
      {
        kind: "collection.field.add",
        collection: "tags",
        fields: [{ name: "tier", type: "enum", values: ["gold", "silver", "bronze"] }],
      },
    ]);
    if (widened.kind !== "applied") throw new Error(JSON.stringify(widened));
    const grown = await reading(widened.files);
    const main = grown.instance("src/tags-collection-page.tsx");
    const places = widened.entries[0]!.places as readonly Recorded[];
    // Every place of the borrowing part that holds the values is written, none skipped.
    expect(places.filter((place) => place.instance === main.id).length).toBeGreaterThan(0);
    expect(
      places.filter((place) => place.instance === main.id && place.outcome !== "written"),
    ).toEqual([]);
    const form = slots(grown.collection("tags")).find(
      (place) => place.instance === main.id && place.address === "actions[0]/fields",
    )!;
    expect(form.class).toBe("derived");
    expect(
      (form.entries as readonly Recorded[]).find((entry) => entry.name === "tier")!.options,
    ).toEqual(["gold", "silver", "bronze"]);
    expect(grown.records.get(main.id)!.overrides).toBeUndefined();
    const renamed = await set(widened.files, [
      { kind: "assembly.update", id: main.assembly!.id, changes: { params: { title: "Labels" } } },
    ]);
    if (renamed.kind !== "applied") throw new Error(JSON.stringify(renamed));
    const { title: _after, ...rest } = (await reading(renamed.files)).records.get(main.id)!.fills;
    const { title: _before, ...held } = grown.records.get(main.id)!.fills;
    expect(rest).toEqual(held);
  }, 120_000);

  it("a new enum field joins a borrowing CRUD's value colors at once, though its lists are overridden, so a later update of the assembly changes only what it asks", async () => {
    const main = before.instance("src/tags-collection-page.tsx");
    const fills = request(before.records.get(main.id)!.fills);
    // Each form the part derives, overridden with its fields in reverse order.
    const reversed = (address: string) =>
      literal(
        [
          ...(slots(before.collection("tags")).find(
            (place) => place.instance === main.id && place.address === address,
          )!.entries as readonly Recorded[]),
        ].reverse(),
      );
    const withFields = (row: Recorded, address: string) => ({
      ...row,
      fills: { ...row.fills, fields: reversed(address) },
    });
    const pinned = await updated(placed, {
      kind: "update",
      id: main.id,
      override: true,
      fills: {
        actions: {
          kind: "child-list",
          items: [withFields(fills.actions.items[0], "actions[0]/fields")],
        },
        list: {
          ...fills.list,
          fills: {
            ...fills.list.fills,
            rowActions: {
              kind: "child-list",
              items: [
                withFields(fills.list.fills.rowActions.items[0], "list/rowActions[0]/fields"),
              ],
            },
          },
        },
      },
    });
    // No list of the part follows the schema any more, so no list write updates it.
    expect(
      slots((await reading(pinned)).collection("tags")).filter(
        (place) => place.instance === main.id && place.class === "derived",
      ),
    ).toEqual([]);
    const result = await set(pinned, [fieldAdd("tags", [kindOf("list of values").row])]);
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    expect(result.entries[0]!.places).toContainEqual({
      instance: main.id,
      address: "list/colors",
      template: "library:RecordList",
      outcome: "written",
    });
    const added = await reading(result.files);
    const retitled = await set(result.files, [
      { kind: "assembly.update", id: main.assembly!.id, changes: { params: { title: "Labels" } } },
    ]);
    if (retitled.kind !== "applied") throw new Error(JSON.stringify(retitled));
    const { title: _retitled, ...kept } = (await reading(retitled.files)).records.get(
      main.id,
    )!.fills;
    const { title: _added, ...held } = added.records.get(main.id)!.fills;
    expect(kept).toEqual(held);
  }, 120_000);

  it("a new number field with decimals joins the decimals of an instance outside assemblies whose lists do not take it, so a later update of it changes nothing", async () => {
    const CARDS = "src/ContactCards.tsx";
    const cards = before.instance(CARDS).id;
    const again = { kind: "instance.update", id: cards, changes: { fills: {} } };
    const result = await set(placed, [
      {
        kind: "collection.field.add",
        collection: "contacts",
        fields: [{ name: "balance", type: "number", decimals: 2 }],
      },
    ]);
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    // Its lists are on default columns and split into steps: neither takes the field.
    expect(
      (result.entries[0]!.places as readonly Recorded[]).filter(
        (place) => place.instance === cards,
      ),
    ).toEqual([
      expect.objectContaining({ address: "list/columns", outcome: "skipped" }),
      expect.objectContaining({ address: "list/toolbarActions[0]/fields", outcome: "skipped" }),
      {
        instance: cards,
        address: "list/decimals",
        template: "library:RecordList",
        outcome: "written",
      },
      {
        instance: cards,
        address: "list/toolbarActions[0]/decimals",
        template: "library:CreateRecordAction",
        outcome: "written",
      },
    ]);
    expect(result.files.find((file) => file.path === CARDS)!.source).toContain(
      "decimals={{ balance: 2 }}",
    );
    expect(await set(result.files, [again])).toEqual({ kind: "unchanged" });

    // A field add of the declared field with only other decimals sets them: the owner's
    // declaration and every decimals slot over the collection; without decimals it removes them.
    const add = (field: Recorded) => [
      { kind: "collection.field.add", collection: "contacts", fields: [field] },
    ];
    const set3 = await set(result.files, add({ name: "balance", type: "number", decimals: 3 }));
    if (set3.kind !== "applied") throw new Error(JSON.stringify(set3));
    expect(set3.entries[0]!.places).toContainEqual({
      instance: cards,
      address: "list/decimals",
      template: "library:RecordList",
      outcome: "written",
    });
    expect(set3.files.find((file) => file.path === CARDS)!.source).toContain(
      "decimals={{ balance: 3 }}",
    );
    expect(
      ((await reading(set3.files)).collection("contacts").fields as readonly Recorded[]).find(
        (field) => field.name === "balance",
      )?.descriptor,
    ).toMatchObject({ type: "number", decimals: 3 });
    expect(await set(set3.files, [again])).toEqual({ kind: "unchanged" });
    const removed = await set(set3.files, add({ name: "balance", type: "number" }));
    if (removed.kind !== "applied") throw new Error(JSON.stringify(removed));
    expect(removed.files.find((file) => file.path === CARDS)!.source).not.toContain("decimals=");

    // Another member changed beside them refuses name-taken with the decimals form to send.
    const taken = await set(
      set3.files,
      add({ name: "balance", type: "number", required: true, decimals: 2 }),
    );
    expect(taken.kind).toBe("refused");
    expect(JSON.stringify(taken)).toContain(
      `To set its decimals (the digits shown after the decimal point, 0 to 10), send this operation alone with 2 replaced by the digits you want, its other members as declared: {\\"kind\\":\\"collection.field.add\\",\\"collection\\":\\"contacts\\",\\"fields\\":[{\\"name\\":\\"balance\\",\\"type\\":\\"number\\",\\"decimals\\":2}]}`,
    );
  });

  it("a field add sets the decimals of an assembly's number field: its parameter and its parts' decimals", async () => {
    const add = (field: Recorded) => [
      { kind: "collection.field.add", collection: "recipes", fields: [field] },
    ];
    const added = await set(placed, add({ name: "servings", type: "number", decimals: 1 }));
    if (added.kind !== "applied") throw new Error(JSON.stringify(added));
    const shown = (files: Sources) =>
      files.flatMap((file) => file.source.match(/decimals=\{\{ servings: \d+ \}\}/g) ?? []);
    expect(shown(added.files).length).toBeGreaterThan(0);
    expect(new Set(shown(added.files))).toEqual(new Set(["decimals={{ servings: 1 }}"]));
    const result = await set(added.files, add({ name: "servings", type: "number", decimals: 2 }));
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    expect(shown(result.files).length).toBe(shown(added.files).length);
    expect(new Set(shown(result.files))).toEqual(new Set(["decimals={{ servings: 2 }}"]));
  });

  it("a field add sets the decimals of a number field declared in ordinary source by writing only its decimals member", async () => {
    const add = (field: Recorded) => [
      { kind: "collection.field.add", collection: "notes", fields: [field] },
    ];
    const weight = { name: "weight", type: "number", required: true, default: 0 };
    const added = await set(base, add(weight));
    if (added.kind !== "applied") throw new Error(JSON.stringify(added));
    // The descriptor's own layout and comments, as a person might write them.
    const notes = (files: Sources) => files.find((file) => file.path === "src/notes.ts")!.source;
    const edited = (files: Sources, from: string, to: string) =>
      files.map((file) =>
        file.path === "src/notes.ts" ? { ...file, source: file.source.replace(from, to) } : file,
      );
    const authored = 'weight: { type: "number", required: true, default: 0 }';
    expect(notes(added.files)).toContain(authored);
    // Members in an order of the author's own, one with a comment.
    const laid =
      'weight: {\n    default: 0, // grams\n    required: true,\n    type: "number",\n  }';
    const result = await set(edited(added.files, authored, laid), add({ ...weight, decimals: 2 }));
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    const two = laid.replace('type: "number",', 'type: "number",\n    decimals: 2,');
    expect(notes(result.files)).toContain(two);
    // Another value replaces only that member's value; none removes the member.
    const three = await set(result.files, add({ ...weight, decimals: 3 }));
    if (three.kind !== "applied") throw new Error(JSON.stringify(three));
    expect(notes(three.files)).toContain(two.replace("decimals: 2", "decimals: 3"));
    const none = await set(three.files, add(weight));
    if (none.kind !== "applied") throw new Error(JSON.stringify(none));
    expect(notes(none.files)).toContain(laid);
    expect(
      ((await reading(result.files)).collection("notes").fields as readonly Recorded[]).find(
        (field) => field.name === "weight",
      )?.descriptor,
    ).toMatchObject({ type: "number", required: true, default: 0, decimals: 2 });
  });

  it("a new enum field and its new values join the value colors of an instance outside assemblies whose lists do not take it, so a later update of it changes nothing", async () => {
    const CARDS = "src/ContactCards.tsx";
    const cards = before.instance(CARDS).id;
    /** An update of the cards page that asks for nothing: it computes its schema slots again, so it changes nothing only when they are current. */
    const again = { kind: "instance.update", id: cards, changes: { fills: {} } };
    const result = await set(placed, [fieldAdd("contacts", [kindOf("list of values").row])]);
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    // Its lists are on default columns and split into steps: neither takes the field.
    expect(
      (result.entries[0]!.places as readonly Recorded[]).filter(
        (place) => place.instance === cards,
      ),
    ).toEqual([
      expect.objectContaining({ address: "list/columns", outcome: "skipped" }),
      expect.objectContaining({ address: "list/toolbarActions[0]/fields", outcome: "skipped" }),
      {
        instance: cards,
        address: "list/colors",
        template: "library:RecordList",
        outcome: "written",
      },
    ]);
    expect(await set(result.files, [again])).toEqual({ kind: "unchanged" });
    // The places read lists the colors the field add writes (`colors`), so a host's save (the
    // classifier's) that writes the collection itself clears them in each instance's own update.
    const tier = kindOf("list of values").row;
    const contacts = await judging(placed, (judge) => judge("contacts", [tier]));
    const key = (row: Recorded) => `${row.instance} ${row.address} ${row.template}`;
    expect(contacts.derived!.map(key).sort()).toEqual(
      (result.entries[0]!.places as readonly Recorded[])
        .filter((place) => place.outcome === "written" && /(^|\/)colors$/u.test(place.address))
        .map(key)
        .sort(),
    );
    expect(contacts.derived).toContainEqual({
      instance: cards,
      address: "list/colors",
      template: "library:RecordList",
    });
    const { owner } = contacts.collection;
    if (owner.kind !== "instance") throw new Error(JSON.stringify(owner));
    const [{ name, ...descriptor }] = collectionFieldAddListV1([tier]);
    const write = {
      kind: "instance.update",
      id: owner.instance,
      changes: { fills: { [owner.slot]: literal({ ...owner.recorded, [name]: descriptor }) } },
    };
    const clears = contacts.derived!.map(({ instance, address }) => {
      const written = instanceSlotWritesV1(before.records.get(instance)!.fills as never, [
        { address, value: null as never },
      ]);
      if ("missing" in written) throw new Error(written.missing);
      return {
        kind: "instance.update",
        id: instance,
        changes: { fills: written.fills, conflicts: "skip" },
      };
    });
    const hosted = await set(placed, [write, ...clears]);
    if (hosted.kind !== "applied") throw new Error(JSON.stringify(hosted));
    expect(await set(hosted.files, [again])).toEqual({ kind: "unchanged" });
    // Without them the cards page keeps stale colors, which its next update rewrites.
    const stale = await set(placed, [write]);
    if (stale.kind !== "applied") throw new Error(JSON.stringify(stale));
    expect(await set(stale.files, [again])).toMatchObject({ kind: "applied" });
    // New values, with a color, reach those colors at once too.
    const widened = await set(result.files, [
      {
        kind: "collection.field.add",
        collection: "contacts",
        fields: [
          {
            name: "tier",
            type: "enum",
            values: ["gold", "silver", "bronze"],
            colors: { bronze: "orange" },
          },
        ],
      },
    ]);
    if (widened.kind !== "applied") throw new Error(JSON.stringify(widened));
    expect(widened.entries[0]!.places).toContainEqual({
      instance: cards,
      address: "list/colors",
      template: "library:RecordList",
      outcome: "written",
    });
    expect(await set(widened.files, [again])).toEqual({ kind: "unchanged" });
  }, 120_000);

  it("a row's linked create form is a place of the linked collection, not the row's: a field add of tags writes it, one of notes leaves it", async () => {
    const { row } = kindOf("text");
    const listed = await applied(placed, [
      {
        template: { library: "RecordList" },
        fills: {
          collection: literal("notes"),
          sortDescending: literal(false),
          presentation: literal("table"),
          columns: literal([{ key: "body", header: "Body" }]),
          rowActions: {
            kind: "child-list",
            items: [
              child("CreateLinkedRecordAction", {
                rowId: scope("rowId"),
                relatedCollection: literal("tags"),
                parentField: { kind: "field-path", path: ["noteId"] },
                fields: literal([
                  { name: "label", label: "Label", input: "text", required: false },
                ]),
              }),
            ],
          },
        },
        placement: { kind: "module", path: "src/NoteList.tsx", export: "named" },
      },
    ]);
    const tags = await judging(listed, (judge) => judge("tags", [row]));
    // The linked form never offers a stamped date, as no create form does.
    const stamped = await session(listed, undefined, (catalog) => {
      const collections = catalog.collections();
      if (collections.kind !== "collections") throw new Error(JSON.stringify(collections));
      const collection = collections.collections.find((each) => each.name === "tags")!;
      const result = catalog.collectionFieldPlaces(collection, [
        { name: "taggedAt", type: "date", stampWhen: "create" },
      ]);
      if (result.kind !== "places") throw new Error(JSON.stringify(result));
      return { collection, places: result.places };
    });
    expect(verdicts(stamped)).toContain("src/NoteList.tsx rowActions[0]/fields follows");
    const result = await set(listed, [fieldAdd("tags", [row])]);
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    expect(outcomes(tags, result.entries[0]!.places)).toContain(
      "src/NoteList.tsx rowActions[0]/fields written",
    );
    const after = await reading(result.files);
    settled(after, "tags", asWritten(tags), [kindOf("text")], true);
    const form = slots(after.collection("tags")).find(
      (place) => place.address === "rowActions[0]/fields",
    )!;
    expect((form.entries as readonly Recorded[]).map((entry) => entry.name)).toEqual([
      "label",
      row.name,
    ]);
    // The row's own collection holds the list's columns, not the linked form.
    expect(
      slots((await reading(listed)).collection("notes"))
        .filter((place) => place.module === "src/NoteList.tsx")
        .map((place) => place.address),
    ).toEqual(["columns"]);
  }, 120_000);

  it("a field add writes a place on an instance with a hand edit it does not touch, merged, and keeps the edit", async () => {
    const { row } = kindOf("text");
    const diverged = edited(placed, "src/ContactCard.tsx", pageClass, 'class="mx-auto"');
    const contacts = await judging(diverged, (judge) => judge("contacts", [row]));
    const result = await set(diverged, [fieldAdd("contacts", [row])]);
    if (result.kind !== "applied") throw new Error(JSON.stringify(result));
    expect(outcomes(contacts, result.entries[0]!.places)).toContain(
      "src/ContactCard.tsx detail/fields written",
    );
    expect(result.entries[0]!.places).toContainEqual({
      instance: at(contacts, "src/ContactCard.tsx", "detail/fields").place.instance,
      address: "detail/fields",
      template: "library:RecordDetail",
      outcome: "written",
      merged: true,
    });
    const card = result.files.find((file) => file.path === "src/ContactCard.tsx")!.source;
    expect(card).toContain('class="mx-auto"');
    expect(card).toContain(`key: "${row.name}"`);
  }, 120_000);

  it("refuses the collection's write on a derived create form whose steps are overridden", async () => {
    const { row } = kindOf("text");
    const main = before.instance("src/recipes-collection-page.tsx");
    const fills = request(before.records.get(main.id)!.fills);
    const stepped = await updated(placed, {
      kind: "update",
      id: main.id,
      override: true,
      fills: {
        actions: {
          kind: "child-list",
          items: [
            {
              ...fills.actions.items[0],
              fills: {
                ...fills.actions.items[0].fills,
                steps: literal([
                  { label: "Dish", fields: ["name"] },
                  { label: "More", fields: ["notes", "servedOn"] },
                ]),
              },
            },
          ],
        },
      },
    });
    const recipes = await judging(stepped, (judge) => judge("recipes", [row]));
    expect(at(recipes, "src/recipes-collection-page.tsx", "actions[0]/fields")).toMatchObject({
      verdict: "refuses",
      reason: "steps",
      place: { class: "assembly", source: "create-fields" },
    });
    // Every other place is judged as without the steps.
    expect(verdicts(recipes).filter((line) => !line.includes(" actions[0]/fields "))).toEqual(
      verdicts(judged.get("text")!.recipes).filter((line) => !line.includes(" actions[0]/fields ")),
    );
    // The write alone: the derived form gains the input, which no step names.
    expect(
      await set(
        stepped,
        saving({ collection: recipes.collection, places: [] }, [row], before.records),
      ),
    ).toMatchObject({
      kind: "refused",
      entries: [0],
      diagnostics: [
        {
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          repair: { params: { slot: "actions[0]/steps.nick" } },
        },
      ],
    });
  }, 120_000);

  it("refuses new fields the collection's write would refuse, and a collection it cannot read", () => {
    // `tags` declares `label` and the link `note`, stored as `noteId`.
    const tags = first.collection("tags");
    const read = (
      collection: CollectionV1,
      ...fields: readonly { readonly name: string; readonly [member: string]: any }[]
    ) =>
      collectionFieldPlacesV1({
        collection,
        fields,
        schema: {
          generation: "test",
          collections: {
            notes: { key: "notes", descriptors: {} },
            tags: { key: "tags", descriptors: {} },
          },
        },
        instances: {
          list: () => {
            throw new Error("no instance is listed");
          },
          read: () => {
            throw new Error("no place is read");
          },
        },
        resolveItem: () => undefined,
      });
    const text = { type: "text" };
    for (const name of ["label", "note", "noteId", "id"])
      expect(read(tags, { name, ...text }), name).toEqual({
        kind: "refused",
        reason: "name-taken",
        field: name,
        message: expect.any(String),
      });
    expect(read(tags, { name: "color", ...text }, { name: "color", ...text })).toEqual({
      kind: "refused",
      reason: "name-taken",
      field: "color",
      message: expect.any(String),
    });
    expect(read(tags, { name: "owner", type: "relationship", collection: "people" })).toEqual({
      kind: "refused",
      reason: "missing-target",
      field: "owner",
      message: expect.any(String),
    });
    expect(read(tags, { name: "weight", type: "number", required: true })).toEqual({
      kind: "refused",
      reason: "required-without-default",
      field: "weight",
      message: expect.any(String),
    });
    expect(read(tags, { name: "weight", type: "number", default: "three" })).toEqual({
      kind: "refused",
      reason: "invalid-field",
      field: "weight",
      message: expect.any(String),
      rule: "invalid-default",
    });
    // A to-many option on a relationship names the link collection a many-to-many link takes.
    expect(
      read(tags, { name: "notes", type: "relationship", collection: "notes", hasMany: true }),
    ).toEqual({
      kind: "refused",
      reason: "invalid-field",
      field: "notes",
      rule: "invalid-descriptor",
      message: expect.stringContaining(
        'remove the whole field "notes" and use the ManyToMany recipe: each tagsNotes record links one tags record to one notes record, and each tags and notes record page lists its links (when each collection has one record page). Add this entry to operations, after every entry that creates tags or notes: {"kind":"recipe.expand","recipe":"ManyToMany","params":{"collection":"tagsNotes","left":"tags","right":"notes","fields":[{"name":"detail","type":"text"}],"titleField":"detail"}}. It saves as written, with "detail" as each link\'s own text. When each link carries its own value, such as a quantity, replace "detail" with that field\'s name and type in fields, and its name in titleField.',
      ),
    });
    // The hint names the member that says many, not another unknown one before it.
    expect(
      read(tags, {
        name: "notes",
        type: "relationship",
        collection: "notes",
        label: "Notes",
        hasMany: true,
      }),
    ).toMatchObject({
      message: expect.stringContaining('Removing "hasMany" leaves a field'),
    });
    // A link of the collection to itself names its second side by the field.
    expect(
      read(tags, { name: "related", type: "relationship", collection: "tags", many: true }),
    ).toMatchObject({
      message: expect.stringContaining(
        'For many-to-many (many tags records per tags record), remove the whole field "related" and use the ManyToMany recipe: each tagsRelated record links two tags records, and each tags record page lists its links both ways (when tags has one record page). Add this entry to operations, after every entry that creates tags: ' +
          '{"kind":"recipe.expand","recipe":"ManyToMany","params":{"collection":"tagsRelated","left":"tags","right":"tags","rightField":"related","fields":[{"name":"note","type":"text"}],"titleField":"note"}}. ' +
          'It saves as written, with "note" as each link\'s own text. When each link carries its own value, such as a quantity, replace "note" with that field\'s name and type in fields, and its name in titleField. ' +
          'Check: the status is "saved", and the entry\'s expanded.crud.related has an instance for field "tag" and for field "related".',
      ),
    });
    // A member that does not say many gets no hint.
    expect(
      (
        read(tags, {
          name: "owner2",
          type: "relationship",
          collection: "notes",
          multiline: true,
        }) as {
          message: string;
        }
      ).message,
    ).not.toContain("many-to-many");
    expect(read({ ...tags, fields: "unreadable" }, { name: "color", ...text })).toEqual({
      kind: "refused",
      reason: "unreadable",
    });
    // A hand-written place reads no instance.
    const written = {
      ...tags,
      places: tags.places.filter((place) => place.class === "hand-written"),
    };
    expect(read(written, { name: "color", ...text })).toEqual({
      kind: "places",
      places: written.places.map((place) => ({ place, verdict: "cannot", reason: "hand-written" })),
      derived: [],
    });
  });
});

describe("collection declarations the host cannot read", () => {
  const normalized = (sources: Sources) =>
    normalizeProjectModulesSync(sources, {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    }).files;
  it("lists a collection whose fields argument is not an object literal as unreadable, and skips a declaration without a literal name", () => {
    const files = normalized([
      {
        path: "src/store.ts",
        source:
          'import { collection } from "karst/db";\nimport { hole } from "karst/templates";\n' +
          'export const Drafts = collection("drafts", hole<Readonly<Record<string, { type: "text" | "number" }>>>("fields"));\n' +
          'export const Named = collection(hole<string>("name"), { title: { type: "text" } });\n' +
          'export const Plain = collection("plain", { title: { type: "text" } });\n',
      },
    ]);
    const read = (
      collections: Readonly<
        Record<
          string,
          {
            readonly key: string;
            readonly descriptors: Readonly<
              Record<string, { readonly type: "text"; readonly required: boolean }>
            >;
          }
        >
      >,
    ) =>
      collectionPlacesV1({
        files,
        schema: { generation: "test", collections },
        instances: createCatalogInstancesV1({
          program: null,
          files,
          resolveItem: () => undefined,
        }),
        resolveItem: () => undefined,
        resolveBlueprint: () => undefined,
      });
    expect(
      read({ plain: { key: "plain", descriptors: { title: { type: "text", required: false } } } }),
    ).toEqual({
      kind: "collections",
      collections: [
        {
          name: "drafts",
          declaration: { path: "src/store.ts", index: 2, name: "Drafts" },
          fields: "unreadable",
          owner: { kind: "source" },
          places: [],
        },
        {
          name: "plain",
          declaration: { path: "src/store.ts", index: 4, name: "Plain" },
          fields: [{ name: "title", descriptor: { type: "text", required: false } }],
          owner: { kind: "source" },
          places: [],
        },
      ],
    });
    // Schema facts of another basis do not describe the declaration.
    expect(read({})).toMatchObject({
      collections: [
        { name: "drafts", fields: "unreadable" },
        { name: "plain", fields: "unreadable" },
      ],
    });
    expect(
      read({ plain: { key: "plain", descriptors: { other: { type: "text", required: false } } } }),
    ).toMatchObject({ collections: [{}, { name: "plain", fields: "unreadable" }] });
  });
});

describe("hand-written uses", () => {
  const sources: Sources = [
    {
      path: "src/schema.ts",
      source:
        'import { collection } from "karst/db";\nexport const Notes = collection("notes", { body: { type: "text" } });\n' +
        'export const Tags = collection("tags", { label: { type: "text" }, note: { type: "relationship", collection: "notes" } });\n',
    },
    {
      path: "src/uses.tsx",
      source:
        'import { find } from "karst/db";\nimport { notes as noteTable, tags } from "karst/db/schema";\nconst NAME = "tags";\n' +
        'export const options = { collection: "notes" };\n' +
        'export async function byConstant() { "use server"; return find({ collection: NAME, select: { id: true } }); }\n' +
        'export async function table() { "use server"; return noteTable; }\n' +
        'export async function passed(name: "recipes") { "use server"; return find({ collection: name, select: { id: true } }); }\n' +
        'export async function call() { "use server"; return passed("recipes"); }\n' +
        "function List(props: { collection: string }) { return <p>{props.collection}</p>; }\n" +
        'export function View() { return <List collection="contacts" />; }\n',
    },
  ];
  const files = normalizeProjectModulesSync(sources, {
    catalogRecords: FIXTURE_CATALOG_RECORDS,
    admitsVehicleSpecifier: () => true,
  }).files;

  it("finds a literal or same-module constant collection member and a used schema table, and nothing else", () => {
    // Not found: the relationship in a declaration, the unused `tags` table import, a name passed
    // as an argument (`recipes`), and a JSX attribute (`contacts`).
    expect(handWrittenUsesV1(files, new Map())).toEqual([
      { module: "src/uses.tsx", collection: "notes", uses: ["operation", "table"] },
      { module: "src/uses.tsx", collection: "tags", uses: ["operation"] },
    ]);
  });

  it("skips the statements a template instance owns", () => {
    const statements = moduleStatements(files.find((file) => file.path === "src/uses.tsx")!.nf);
    const index = (name: string) =>
      statements.findIndex((node) => declarationLocalNames(node)[0] === name);
    expect(
      handWrittenUsesV1(
        files,
        new Map([["src/uses.tsx", new Set([index("options"), index("byConstant")])]]),
      ),
    ).toEqual([{ module: "src/uses.tsx", collection: "notes", uses: ["table"] }]);
  });
});

describe("library field lists", () => {
  it("names every library template slot a field add can write, each of which a save case fills", () => {
    // A list slot of a field source that its template does not complete by itself is a place
    // (InlineEditField's one input is completed, so it is none). The field add saves above write
    // each one but a filter bar's (skipped `filter`) and DataTableElement's, which no case places;
    // RelatedRecordList's are written in project-template-fill.test.ts ("two field adds that write
    // different addresses").
    const slots = libraryTemplateRecords().flatMap((row) => {
      const table = row.table as TemplateSlotTable;
      return table.slots.flatMap((slot) =>
        slot.from !== undefined &&
        ["create-fields", "edit-fields", "row-keys", "filter-fields"].includes(slot.from) &&
        !libraryTemplateSlotFillCompletedV1(table, slot) &&
        (slot.rowKeys === undefined || slot.rowKeys.kind === "array")
          ? [`${row.export}/${slot.id} ${slot.from}`]
          : [],
      );
    });
    expect(slots.sort()).toEqual([
      "CreateLinkedRecordAction/fields create-fields",
      "CreateRecordAction/fields create-fields",
      "DataTableElement/columns row-keys",
      "EditRecordAction/fields edit-fields",
      "ExportCsvAction/columns row-keys",
      "FieldFilter/fields filter-fields",
      "ImportCsvAction/fields create-fields",
      "RecordDetail/fields row-keys",
      "RecordKanban/cardFields row-keys",
      "RecordList/columns row-keys",
      "RecordList/filterFields filter-fields",
      "RelatedRecordList/columns row-keys",
      "RelatedRecordList/createFields create-fields",
    ]);
  });
});

describe("row-keys lists left out", () => {
  it("names what every library template shows when its optional row-keys list is left out", () => {
    const tables = new Map(
      libraryTemplateRecords().map((row) => [
        `library:${row.export}`,
        row.table as TemplateSlotTable,
      ]),
    );
    const optional = [...tables].flatMap(([item, table]) =>
      table.slots.flatMap((slot) =>
        slot.from === "row-keys" && slot.rowKeys?.kind === "array" && !slot.required
          ? [`${item}/${slot.id}`]
          : [],
      ),
    );
    expect(optional.sort()).toEqual(
      Object.entries(OMITTED_ROW_KEYS_V1)
        .flatMap(([item, rows]) => Object.keys(rows).map((slot) => `${item}/${slot}`))
        .sort(),
    );
    // The default list's columns are field slots of the same template.
    for (const [item, rows] of Object.entries(OMITTED_ROW_KEYS_V1))
      for (const row of Object.values(rows)) {
        for (const id of row.class === "default-list" ? row.columns : [])
          expect(tables.get(item)!.slots.find((slot) => slot.id === id)?.kind).toBe("field-path");
      }
  });
});

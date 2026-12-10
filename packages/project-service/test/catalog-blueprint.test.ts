import { describe, expect, it } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { normalizeProjectModulesSync, type TemplateSlotTable } from "@karst/nf-transform";
import {
  blueprintBorrowRefusalV1,
  blueprintCollectionOfV1,
  blueprintCollectionParamsV1,
  blueprintFieldParamValuesV1,
  blueprintBorrowedCollectionV1,
  blueprintDeclaredCollectionV1,
  blueprintDeclaredParamsV1,
  blueprintFieldKindRefusalV1,
  blueprintOptionalComponentDiagnosticV1,
  blueprintParamDiagnosticV1,
  blueprintRequestFillsV1,
  expandBlueprintV1,
  readBlueprintV1,
  type BlueprintRawChildV1,
} from "../src/catalog-blueprint.js";
import { LIBRARY_BLUEPRINT_RECORDS, type LibraryBlueprintRecordV1 } from "../src/blueprints.gen.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const tables = new Map(
  libraryTemplateRecords().map((record) => [record.export, record.table as TemplateSlotTable]),
);
const tableOf = (name: string) => tables.get(name);
const blueprint = (name: string) =>
  LIBRARY_BLUEPRINT_RECORDS.find((record) => record.name === name)!;
const MASTER = { collection: "tasks", titleField: "title", detailField: "ownerId" };
const PAGES = { collection: "tasks", titleField: "title", detailField: "title" };

function expanded(
  record: LibraryBlueprintRecordV1,
  params: Record<string, string | boolean | number>,
) {
  const result = expandBlueprintV1(record, params, tableOf, []);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostic));
  return result;
}
/** A `param.fields` value from a field object, in its key order. */
const fieldList = (fields: Readonly<Record<string, object>>) =>
  Object.entries(fields).map(([name, declaration]) => ({ name, ...declaration }));
const keys = (value: unknown): string[] =>
  JSON.stringify(value).match(/"key":"c:[a-z0-9]+"/gu) ?? [];

describe("blueprint expansion", () => {
  it("substitutes parameters at any depth and applies defaults", () => {
    const result = expanded(blueprint("MasterDetail"), MASTER);
    expect(result.params).toEqual({ ...MASTER, presentation: "table", withRemove: true });
    expect(
      result.parts.map(({ part, template, placement }) => [part, template, placement]),
    ).toEqual([["main", "Selection", "component"]]);
    const main = result.parts[0]!.fills;
    expect(main.collection).toEqual({ kind: "literal", value: "tasks" });
    const list = main.list;
    if (list?.kind !== "child-template") throw new Error("no list child");
    expect(list).toMatchObject({ key: "c:2zjt6m", template: "RecordList" });
    // A field parameter is the stored key a field-path slot takes.
    expect(list.fills.titleField).toEqual({ kind: "field-path", path: ["title"] });
    expect(list.fills.detailField).toEqual({ kind: "field-path", path: ["ownerId"] });
    expect(list.fills.presentation).toEqual({ kind: "literal", value: "table" });
    expect(list.fills.sortDescending).toEqual({ kind: "literal", value: false });
    expect(JSON.stringify(result)).not.toContain('"param"');
    expect(
      expanded(blueprint("MasterDetail"), { ...MASTER, presentation: "cards" }).parts[0]!.fills
        .list,
    ).toMatchObject({ fills: { presentation: { kind: "literal", value: "cards" } } });
  });

  it("drops a child and a whole part whose toggle is off", () => {
    const actions = (params: Record<string, string | boolean>) => {
      const list = expanded(blueprint("MasterDetail"), params).parts[0]!.fills.list;
      if (list?.kind !== "child-template" || list.fills.rowActions?.kind !== "child-list")
        throw new Error("no row actions");
      return list.fills.rowActions.items.map((item: BlueprintRawChildV1) => item.template);
    };
    expect(actions(MASTER)).toEqual(["OpenRecordAction", "EditRecordAction", "RemoveRecordAction"]);
    expect(actions({ ...MASTER, withRemove: false })).toEqual([
      "OpenRecordAction",
      "EditRecordAction",
    ]);
    const pages = expanded(blueprint("RecordPages"), PAGES);
    expect(pages.parts.map(({ part, template, placement }) => [part, template, placement])).toEqual(
      [
        ["main", "CollectionPage", "route"],
        ["record", "RecordPage", "route"],
      ],
    );
    expect(
      expanded(blueprint("RecordPages"), { ...PAGES, withRecordPage: false }).parts.map(
        ({ part }) => part,
      ),
    ).toEqual(["main"]);
  });

  it("gives RecordPages' list no row actions, its titles linking, and binds the record head's list path", () => {
    const parts = expanded(blueprint("RecordPages"), PAGES).parts;
    const list = parts.find((part) => part.part === "main")!.fills.list;
    if (list?.kind !== "child-template") throw new Error("no list");
    expect(list.fills.rowActions).toBeUndefined();
    const detail = parts.find((part) => part.part === "record")!.fills.detail;
    if (detail?.kind !== "child-template") throw new Error("no detail");
    expect(detail.fills.listPath).toEqual({ kind: "scope-binding", name: "listPath" });
    expect(
      expanded(blueprint("RecordPages"), { ...PAGES, withRecordPage: false }).parts.map(
        (part) => part.part,
      ),
    ).toEqual(["main"]);
  });

  it("gives identical keys for identical parameters and keeps the generated keys", () => {
    const first = expanded(blueprint("MasterDetail"), MASTER);
    expect(expanded(blueprint("MasterDetail"), { ...MASTER })).toEqual(first);
    expect(keys(first).sort()).toEqual(keys(blueprint("MasterDetail").parts).sort());
    // Keys of the remaining nodes do not move when a sibling is dropped.
    const without = expanded(blueprint("MasterDetail"), { ...MASTER, withRemove: false });
    expect(keys(without).sort()).toEqual(
      keys(first)
        .filter((key) => key !== '"key":"c:wrstkj"')
        .sort(),
    );
  });

  it("returns raw fills without pins and request fills naming library templates", () => {
    const { fills } = expanded(blueprint("MasterDetail"), MASTER).parts[0]!;
    expect(JSON.stringify(fills)).not.toMatch(/"(?:version|item|table)":/u);
    const request = blueprintRequestFillsV1(fills);
    expect(request.list).toMatchObject({
      kind: "child-template",
      key: "c:2zjt6m",
      template: { library: "RecordList" },
    });
    expect(request.detail).toEqual({
      kind: "child-template",
      key: "c:rxfhub",
      template: { library: "RecordDetail" },
      fills: { id: { kind: "scope-binding", name: "selectedId" } },
    });
    expect(JSON.stringify(request)).not.toMatch(/"(?:version|item|table)":/u);
  });

  it("places collection parts first", () => {
    const record: LibraryBlueprintRecordV1 = {
      name: "Starter",
      description: "",
      targets: ["project"],
      version: `v:${"0".repeat(32)}`,
      params: { collection: { kind: "collection", default: "notes" } },
      parts: {
        main: {
          template: "CollectionPage",
          fills: { collection: { kind: "literal", param: "collection" } },
        },
        store: {
          template: "Collection",
          fills: { name: { kind: "literal", param: "collection" } },
        },
      },
    };
    expect(expanded(record, {}).parts.map(({ part, placement }) => [part, placement])).toEqual([
      ["store", "module"],
      ["main", "route"],
    ]);
  });

  it("refuses unknown, wrongly typed and missing parameters with KST_BLUEPRINT_PARAM_INVALID", () => {
    const refusal = (record: LibraryBlueprintRecordV1, params: Record<string, unknown>) => {
      const result = expandBlueprintV1(record, params as never, tableOf, []);
      if (result.ok) throw new Error("expected a refusal");
      expect(result.diagnostic).toMatchObject({
        code: "KST_BLUEPRINT_PARAM_INVALID",
        fault: "user",
        repair: { id: "supply-blueprint-param" },
      });
      return result.diagnostic.repair.params;
    };
    expect(refusal(blueprint("MasterDetail"), { ...MASTER, colour: "red" })).toEqual({
      blueprint: "MasterDetail",
      param: "colour",
      reason: "unknown",
      unknown: ["colour"],
    });
    // Every unknown name in one diagnostic; tool arguments given inside params are named as such (the
    // transcript's CRUD call nested placements and metadata in params).
    const nested = expandBlueprintV1(
      blueprint("CRUD"),
      {
        collection: "recipe",
        fields: { name: { type: "text" } },
        titleField: "name",
        placements: { record: { kind: "route", path: "src/Recipe.tsx" } },
        metadata: { title: "Recipes" },
      } as never,
      tableOf,
      [],
    );
    if (nested.ok) throw new Error("expected a refusal");
    expect(nested.diagnostic.repair.params).toEqual({
      blueprint: "CRUD",
      param: "placements",
      reason: "unknown",
      unknown: ["placements", "metadata"],
      topLevel: ["placements", "metadata"],
    });
    expect(
      refusal(blueprint("MasterDetail"), { collection: "tasks", titleField: "title" }),
    ).toEqual({ blueprint: "MasterDetail", param: "detailField", reason: "missing" });
    for (const [param, value] of [
      ["presentation", "grid"],
      ["withRemove", "no"],
      ["titleField", ""],
      ["collection", 3],
    ] as const) {
      expect(refusal(blueprint("MasterDetail"), { ...MASTER, [param]: value })).toEqual({
        blueprint: "MasterDetail",
        param,
        reason: "kind",
      });
    }
    const counted: LibraryBlueprintRecordV1 = {
      ...blueprint("RecordPages"),
      params: { ...blueprint("RecordPages").params, limit: { kind: "number", min: 1, max: 50 } },
    };
    expect(refusal(counted, { ...PAGES, limit: 51 })).toEqual({
      blueprint: "RecordPages",
      param: "limit",
      reason: "kind",
    });
    // A fields value is an ordered list of named fields, each with a type and a unique name;
    // multiline marks only a text field. A field object carries no order and is refused.
    for (const fields of [
      ["title"],
      { title: { type: "text" } },
      [{ name: "title" }],
      [{ type: "text" }],
      [
        { name: "a", type: "text" },
        { name: "a", type: "number" },
      ],
      [{ name: "n", type: "number", multiline: true }],
      [{ name: "t", type: "text", multiline: false }],
    ]) {
      expect(refusal(STARTER, { fields } as never)).toEqual({
        blueprint: "Starter",
        param: "fields",
        reason: "kind",
      });
    }
    // A repeated name is named.
    const repeated = expandBlueprintV1(
      STARTER,
      {
        fields: [
          { name: "customer", type: "relationship", collection: "customers" },
          { name: "customer", type: "relationship", collection: "customers" },
        ],
      },
      tableOf,
      [],
    );
    if (repeated.ok) throw new Error("expected a refusal");
    expect(repeated.diagnostic.message).toMatch(/, not a list that names customer twice$/u);
    // A field object is shown as the list it would be, for the author to order.
    const object = expandBlueprintV1(
      STARTER,
      { fields: { title: { type: "text", required: true }, read: { type: "boolean" } } } as never,
      tableOf,
      [],
    );
    if (object.ok) throw new Error("expected a refusal");
    expect(object.diagnostic.message).toContain(
      'not an object of fields: as a list, in the order the fields should appear, [{"name":"title","type":"text","required":true},{"name":"read","type":"boolean"}]',
    );
    expect(
      expandBlueprintV1(
        STARTER,
        { fields: [{ name: "title", type: "text", multiline: true }] },
        tableOf,
        [],
      ).ok,
    ).toBe(true);
  });
});

describe("optional and component parameters", () => {
  const record: LibraryBlueprintRecordV1 = {
    name: "Picking",
    description: "",
    targets: ["project"],
    version: `v:${"0".repeat(32)}`,
    params: {
      collection: { kind: "collection", default: "notes" },
      picker: { kind: "component", optional: true },
      empty: { kind: "text", optional: true },
      shape: { kind: "fields", optional: true },
    },
    parts: {
      main: {
        template: "CollectionPage",
        fills: {
          collection: { kind: "literal", param: "collection" },
          picker: { kind: "external-reference", param: "picker" },
          emptyText: { kind: "literal", param: "empty" },
          multiline: { kind: "literal", compute: "multiline-of", params: ["shape"] },
        },
      },
    },
  };
  const picker = { module: "src/Pick.tsx", export: "Pick" };

  it("leaves the slots of an absent optional parameter unfilled and fills a component as an external reference", () => {
    const without = expanded(record, {});
    expect(without.params).toEqual({ collection: "notes" });
    expect(without.parts[0]!.fills).toEqual({ collection: { kind: "literal", value: "notes" } });
    const given = expanded(record, {
      picker,
      empty: "None",
      shape: [{ name: "body", type: "text", multiline: true }],
    } as never);
    expect(given.params).toMatchObject({ picker, empty: "None" });
    expect(given.parts[0]!.fills).toEqual({
      collection: { kind: "literal", value: "notes" },
      picker: { kind: "external-reference", ...picker },
      emptyText: { kind: "literal", value: "None" },
      multiline: { kind: "literal", value: ["body"] },
    });
    const read = readBlueprintV1(record, { picker }, []);
    if (!read.ok) throw new Error(JSON.stringify(read.diagnostic));
    expect(read.parts[0]!.fills.picker).toEqual({ kind: "external-reference", ...picker });
  });

  it("refuses a component value that is not { module, export } with KST_BLUEPRINT_PARAM_INVALID kind, and a missing required component, null as missing", () => {
    for (const value of [
      "src/Pick.tsx#Pick",
      { module: "src/Pick.tsx" },
      { module: "src/Pick.tsx", export: "" },
      { ...picker, extra: 1 },
    ]) {
      const result = expandBlueprintV1(record, { picker: value } as never, tableOf, []);
      expect(result).toMatchObject({
        ok: false,
        diagnostic: {
          code: "KST_BLUEPRINT_PARAM_INVALID",
          repair: { params: { blueprint: "Picking", param: "picker", reason: "kind" } },
        },
      });
    }
    const required: LibraryBlueprintRecordV1 = {
      ...record,
      params: { ...record.params, picker: { kind: "component" } },
    };
    for (const params of [{}, { picker: null }])
      expect(expandBlueprintV1(required, params as never, tableOf, [])).toMatchObject({
        ok: false,
        diagnostic: {
          code: "KST_BLUEPRINT_PARAM_INVALID",
          repair: { params: { param: "picker", reason: "missing" } },
        },
      });
  });
});

const STARTER: LibraryBlueprintRecordV1 = {
  name: "Starter",
  description: "",
  targets: ["project"],
  version: `v:${"0".repeat(32)}`,
  params: { collection: { kind: "collection", default: "notes" }, fields: { kind: "fields" } },
  parts: {
    main: {
      template: "CollectionPage",
      fills: { collection: { kind: "literal", param: "collection" } },
    },
    store: {
      template: "Collection",
      fills: {
        name: { kind: "literal", param: "collection" },
        fields: { kind: "literal", param: "fields" },
      },
    },
  },
};

/** STARTER with a field parameter, as CRUD's `titleField`. */
const STARTER_TITLED: LibraryBlueprintRecordV1 = {
  ...STARTER,
  params: { ...STARTER.params, title: { kind: "field", of: "collection" } as never },
};

describe("blueprint collection parts", () => {
  it("reads a collection part's name and fields", () => {
    const fields = {
      title: { type: "text", required: true },
      owner: { type: "relationship", collection: "people" },
    };
    const store = expanded(STARTER, { fields: fieldList(fields) } as never).parts.find(
      (part) => part.part === "store",
    )!;
    expect(blueprintCollectionOfV1(tableOf("Collection")!, store.fills)).toEqual({
      name: "notes",
      nameSlot: "name",
      fieldsSlot: "fields",
      fields,
    });
    expect(blueprintCollectionOfV1(tableOf("CollectionPage")!, store.fills)).toBeUndefined();
  });

  it("leaves recorded entries of a field the declaration no longer holds out of the parameters the update does not give, unless a given fields parameter adds it again", () => {
    const files = normalizeProjectModulesSync(
      [
        {
          path: "src/server/plants.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Plants = collection("plants", { name: { type: "text", required: true }, price: { type: "number" } });\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    ).files;
    const potSize = { name: "potSize", type: "text", required: true };
    const recorded = {
      collection: "plants",
      titleField: "name",
      fields: [
        { name: "name", type: "text", required: true },
        potSize,
        { name: "price", type: "number" },
      ],
      createFields: ["name", "potSize", "price"],
      labels: { potSize: "Pot size", price: "Price" },
    };
    const crud = blueprint("CRUD");
    const pruned = blueprintDeclaredParamsV1(crud, recorded, {}, tableOf, files);
    expect(pruned.params).toEqual({
      ...recorded,
      fields: [
        { name: "name", type: "text", required: true },
        { name: "price", type: "number" },
      ],
      createFields: ["name", "price"],
      labels: { price: "Price" },
    });
    // In the blueprint's parameter order, each row carries the entries as recorded, the label
    // included, for a rename to restore.
    expect(pruned.stale).toEqual([
      { param: "fields", collection: "plants", fields: ["potSize"], entries: [potSize] },
      {
        param: "labels",
        collection: "plants",
        fields: ["potSize"],
        entries: { potSize: "Pot size" },
      },
      { param: "createFields", collection: "plants", fields: ["potSize"], entries: ["potSize"] },
    ]);
    // A given fields parameter that lists potSize adds it again: the recorded names stay.
    const readded = blueprintDeclaredParamsV1(
      crud,
      recorded,
      { fields: recorded.fields },
      tableOf,
      files,
    );
    // It is put back in the declaration; a new field it lists is no field put back.
    expect(readded).toEqual({
      params: recorded,
      stale: [],
      restored: new Map([["plants", new Set(["potSize"])]]),
    });
    expect(pruned.restored).toEqual(new Map());
    const added = blueprintDeclaredParamsV1(
      crud,
      recorded,
      { fields: [...recorded.fields, { name: "colour", type: "text" }] },
      tableOf,
      files,
    );
    expect(added.restored).toEqual(new Map([["plants", new Set(["potSize"])]]));
  });

  it("borrows an existing collection only when every declared field fits it as the source declares it", () => {
    const files = normalizeProjectModulesSync(
      [
        {
          path: "src/people.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Teams = collection("teams", { name: { type: "text" }, members: { type: "join", collection: "people", on: "team" } });\n' +
            'export const People = collection("people", { name: { type: "text", required: true }, status: { type: "enum", values: ["new", "active", "gone"] },\n' +
            '  team: { type: "relationship", collection: "teams" } });\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    ).files;
    const people = blueprintDeclaredCollectionV1(files, "people")!;
    const teams = blueprintDeclaredCollectionV1(files, "teams")!;
    // A relationship reads as its authored field, not its stored key; a required field says so.
    expect(people).toEqual({
      name: { type: "text", required: true },
      status: { type: "enum", values: ["new", "active", "gone"] },
      team: { type: "relationship", collection: "teams" },
    });
    expect(teams.members).toEqual({ type: "join", collection: "people", on: "team" });
    expect(blueprintDeclaredCollectionV1(files, "nobody")).toBeUndefined();
    // Required-ness, extra enum values and undeclared fields are ignored.
    expect(
      blueprintBorrowRefusalV1("Starter", "store", "people", people, {
        name: { type: "text", required: false },
        status: { type: "enum", values: ["new", "active"] },
        team: { type: "relationship", collection: "teams" },
      }),
    ).toBeUndefined();
    expect(
      blueprintBorrowRefusalV1("Starter", "store", "teams", teams, {
        members: { type: "join", collection: "people", on: "team" },
      }),
    ).toBeUndefined();
    // The part's collection and fields parameters, which the refusal names.
    const named = blueprintCollectionParamsV1(STARTER, "store", tableOf);
    expect(named).toEqual({ collection: "collection", fields: "fields" });
    const refused = blueprintBorrowRefusalV1(
      "Starter",
      "store",
      "people",
      people,
      {
        name: { type: "number" },
        status: { type: "enum", values: ["new", "archived"] },
        team: { type: "relationship", collection: "people" },
        body: { type: "text" },
      },
      named,
    );
    expect(refused).toMatchObject({
      code: "KST_BLUEPRINT_COLLECTION_MISMATCH",
      fault: "user",
      repair: {
        id: "fix-blueprint-collection",
        params: {
          blueprint: "Starter",
          part: "store",
          collection: "people",
          fields: ["name", "status", "team", "body"],
          reasons: [
            { field: "name", reason: "kind", has: "text", declared: "number" },
            { field: "status", reason: "values", lacks: ["archived"] },
            { field: "team", reason: "target", has: "teams", declared: "people" },
            { field: "body", reason: "missing" },
          ],
        },
      },
    });
    // A field list's field of another scalar kind, target or values takes the collection's.
    expect(refused!.message).toBe(
      "Blueprint Starter part store cannot use the existing collection people. " +
        "fields declares the field body, and the collection people has no field body. " +
        "In people, name is text (declared number); status lacks the values archived; team links to teams (declared people). " +
        "To use people as it is, without body: 1. in fields, set the type of name to text; " +
        "2. in fields, remove the values archived from status; 3. in fields, set the collection of team to teams; " +
        "4. remove body from fields; 5. send the request again. " +
        "To create a new collection instead, set collection to a name no collection has; people then stays unused.",
    );
    // A join on another field has no such fix.
    expect(
      blueprintBorrowRefusalV1(
        "Starter",
        "store",
        "teams",
        teams,
        { members: { type: "join", collection: "people", on: "owner" } },
        named,
      )!.message,
    ).toBe(
      "Blueprint Starter part store cannot use the existing collection teams. " +
        "In teams, members joins on team (declared owner). " +
        "To create a new collection: 1. set collection to a name no collection has; 2. send the request again; teams then stays unused. " +
        "To use teams instead, first change its fields by hand so they fit.",
    );
    // A field declared unique fits only a unique one; an undeclared unique is ignored.
    expect(
      blueprintBorrowRefusalV1(
        "Starter",
        "store",
        "people",
        people,
        {
          name: { type: "text", unique: true },
          team: { type: "relationship", collection: "teams", unique: true },
        },
        named,
      ),
    ).toMatchObject({
      repair: {
        params: {
          reasons: [
            { field: "name", reason: "unique" },
            { field: "team", reason: "unique" },
          ],
        },
      },
      message:
        "Blueprint Starter part store cannot use the existing collection people. " +
        "In people, name is not unique (declared unique); team is not unique (declared unique). " +
        "To keep them unique, add unique: true to name and team in the people declaration by source_edit, then send the request again. " +
        "To use people as it is: 1. in fields, remove unique from name; 2. in fields, remove unique from team; 3. send the request again. " +
        "To create a new collection instead, set collection to a name no collection has; people then stays unused.",
    });
    const unique = normalizeProjectModulesSync(
      [
        {
          path: "src/loans.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Loans = collection("loans", { code: { type: "text", unique: true }, tool: { type: "relationship", collection: "tools", unique: true } });\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    ).files;
    const loans = blueprintDeclaredCollectionV1(unique, "loans")!;
    expect(loans).toEqual({
      code: { type: "text", unique: true },
      tool: { type: "relationship", collection: "tools", unique: true },
    });
    for (const declared of [true, undefined])
      expect(
        blueprintBorrowRefusalV1("Starter", "store", "loans", loans, {
          code: { type: "text", ...(declared ? { unique: true } : {}) },
          tool: {
            type: "relationship",
            collection: "tools",
            ...(declared ? { unique: true } : {}),
          },
        }),
      ).toBeUndefined();
  });

  it("a borrowed number field fits declared decimals only when it shows the same, naming the field add that sets them", () => {
    const files = normalizeProjectModulesSync(
      [
        {
          path: "src/menu.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Menu = collection("menu", { name: { type: "text" }, price: { type: "number", required: true }, weight: { type: "number", decimals: 3 } });\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    ).files;
    expect(blueprintDeclaredCollectionV1(files, "menu")!.weight).toEqual({
      type: "number",
      decimals: 3,
    });
    const menu = blueprintBorrowedCollectionV1(files, "menu")!;
    expect(menu.weight).toEqual({ type: "number", decimals: 3, descriptor: { type: "number" } });
    const named = blueprintCollectionParamsV1(STARTER, "store", tableOf);
    // Left out or the same, decimals fit.
    expect(
      blueprintBorrowRefusalV1("Starter", "store", "menu", menu, {
        price: { type: "number" },
        weight: { type: "number", decimals: 3 },
      }),
    ).toBeUndefined();
    expect(
      blueprintBorrowRefusalV1(
        "Starter",
        "store",
        "menu",
        menu,
        { price: { type: "number", decimals: 2 }, weight: { type: "number", decimals: 3 } },
        named,
      ),
    ).toMatchObject({
      repair: {
        params: {
          reasons: [
            {
              field: "price",
              reason: "decimals",
              declared: 2,
              descriptor: { type: "number", required: true },
            },
          ],
        },
      },
      message:
        "Blueprint Starter part store cannot use the existing collection menu. " +
        "In menu, price shows no fixed decimals (declared 2). " +
        'To show price with 2 decimals in menu, send {"kind":"collection.field.add","collection":"menu","fields":[{"name":"price","type":"number","required":true,"decimals":2}]} in the same application_write before this entry. ' +
        "To use menu as it is: 1. in fields, remove decimals from price; 2. send the request again. " +
        "To create a new collection instead, set collection to a name no collection has; menu then stays unused.",
    });
  });

  it("a declared field the existing collection lacks names the field that already links to the same target, and how to use the collection as it is", () => {
    const files = normalizeProjectModulesSync(
      [
        {
          path: "src/orders.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Customers = collection("customers", { name: { type: "text" } });\n' +
            'export const Orders = collection("orders", { customer: { type: "relationship", collection: "customers", required: true },\n' +
            '  total: { type: "number" } });\n' +
            'export const Notes = collection("notes", { title: { type: "text" } });\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    ).files;
    const orders = blueprintDeclaredCollectionV1(files, "orders")!;
    const notes = blueprintDeclaredCollectionV1(files, "notes")!;
    const named = blueprintCollectionParamsV1(STARTER, "store", tableOf);
    const message = (
      name: string,
      existing: typeof orders,
      fields: object,
      params: Parameters<typeof blueprintBorrowRefusalV1>[5] = named,
    ) => blueprintBorrowRefusalV1("Starter", "store", name, existing, fields as never, params)!;
    // The link declared under its stored key: orders links to customers through customer.
    const stored = message("orders", orders, {
      customerId: { type: "relationship", collection: "customers" },
      total: { type: "number" },
    });
    expect(stored.repair!.params).toMatchObject({
      fields: ["customerId"],
      reasons: [
        { field: "customerId", reason: "missing", collection: "customers", links: ["customer"] },
      ],
    });
    expect(stored.message).toBe(
      "Blueprint Starter part store cannot use the existing collection orders. " +
        "fields declares the field customerId, and the collection orders has no field customerId. " +
        "orders already links to customers through its field customer (customerId is the stored key of customer). " +
        "To use orders as it is: 1. in fields, rename the field customerId to customer; 2. send the request again. " +
        "To create a new collection instead, set collection to a name no collection has; orders then stays unused.",
    );
    // No field links to the declared target, and a plain field is missing: each is left out of fields.
    expect(
      message("notes", notes, {
        title: { type: "text" },
        body: { type: "text" },
        owner: { type: "relationship", collection: "customers" },
      }).message,
    ).toBe(
      "Blueprint Starter part store cannot use the existing collection notes. " +
        "fields declares the field body, and the collection notes has no field body. " +
        "fields declares the field owner, and the collection notes has no field owner. No field of notes links to customers. " +
        "To use notes as it is, without body and owner: 1. remove body from fields; 2. remove owner from fields; 3. send the request again. " +
        "To create a new collection instead, set collection to a name no collection has; notes then stays unused.",
    );
    // Without the parameters' names (fields the blueprint fixes), the collection is changed by hand.
    expect(
      message("orders", orders, { buyer: { type: "relationship", collection: "customers" } }, {})
        .message,
    ).toBe(
      "Blueprint Starter part store cannot use the existing collection orders. " +
        "The part declares the field buyer, and the collection orders has no field buyer. " +
        "orders already links to customers through its field customer. " +
        "To create a new collection: 1. give the part's collection a name no collection has; 2. send the request again; orders then stays unused. " +
        "To use orders instead, first change its fields by hand so they fit.",
    );
    // A missing field another parameter names (titleField) stays in fields: it has no fix there.
    const used = message(
      "notes",
      notes,
      { body: { type: "text" } },
      { ...named, used: blueprintFieldParamValuesV1(STARTER_TITLED, { title: "body" }) },
    );
    expect(used.repair!.params).toMatchObject({
      reasons: [{ field: "body", reason: "missing", usedBy: "title" }],
    });
    expect(used.message).toBe(
      "Blueprint Starter part store cannot use the existing collection notes. " +
        "fields declares the field body, and the collection notes has no field body. " +
        "To create a new collection: 1. set collection to a name no collection has; 2. send the request again; notes then stays unused. " +
        "To use notes instead, first change its fields by hand so they fit.",
    );
  });
});

describe("CRUD", () => {
  const fields = { name: { type: "text", required: true }, email: { type: "text" } };
  const CRM = { collection: "contacts", fields: fieldList(fields), titleField: "name" } as never;
  it("creates its collection and two pages from collection, fields and titleField, project only", () => {
    const record = blueprint("CRUD");
    expect(record.targets).toEqual(["project"]);
    expect(
      Object.fromEntries(Object.entries(record.params).map(([name, param]) => [name, param.kind])),
    ).toEqual({
      collection: "collection",
      fields: "fields",
      titleField: "field",
      withRemove: "toggle",
      withRecordPage: "toggle",
      slugField: "field",
      pickerField: "field",
      picker: "component",
      title: "text",
      description: "text",
      createLabel: "text",
      labels: "labels",
      createFields: "fieldNames",
      fileAccept: "json",
      inlineCreate: "toggle",
      width: "enum",
      headingSize: "enum",
      eyebrow: "text",
      footer: "text",
      groupField: "field",
      badges: "json",
      where: "json",
      sortField: "field",
      sortDescending: "toggle",
      searchField: "field",
      withReadOnlyPage: "toggle",
      readOnlyTitleLinks: "toggle",
      readOnlyTitle: "text",
      readOnlyDescription: "text",
      readOnlyPresentation: "enum",
      rowCreateCollection: "collection",
      rowCreateField: "field",
      rowCreateLabel: "text",
      rowCreateConfirmation: "text",
      capacityField: "field",
      boardField: "field",
      boardTitle: "text",
      withListPage: "toggle",
    });
    const result = expanded(record, CRM);
    expect(result.params).toEqual({
      collection: "contacts",
      fields: fieldList(fields),
      titleField: "name",
      withRemove: true,
      withRecordPage: true,
      inlineCreate: false,
      sortDescending: false,
      withReadOnlyPage: false,
      readOnlyTitleLinks: false,
      readOnlyPresentation: "table",
      withListPage: true,
      slugField: "id",
    });
    expect(
      result.parts.map(({ part, template, placement }) => [part, template, placement]),
    ).toEqual([
      ["collection", "Collection", "module"],
      ["main", "CollectionPage", "route"],
      ["record", "RecordPage", "route"],
    ]);
    const [store, main, page] = result.parts;
    expect(blueprintCollectionOfV1(tableOf("Collection")!, store!.fills)).toEqual({
      name: "contacts",
      nameSlot: "name",
      fieldsSlot: "fields",
      fields,
    });
    // The title field titles the collection.
    expect(store!.fills.title).toEqual({ kind: "literal", value: "name" });
    expect(main!.fills.collection).toEqual({ kind: "literal", value: "contacts" });
    expect(page!.fills.collection).toEqual({ kind: "literal", value: "contacts" });
    const list = main!.fills.list;
    if (
      list?.kind !== "child-template" ||
      main!.fills.actions?.kind !== "child-list" ||
      list.fills.rowActions?.kind !== "child-list"
    )
      throw new Error("no list actions");
    // The title field heads one column per field; no detail field.
    expect(list.fills.titleField).toEqual({ kind: "field-path", path: ["name"] });
    expect(list.fills).not.toHaveProperty("detailField");
    expect(list.fills.columns).toEqual({
      kind: "literal",
      value: [
        { key: "name", header: "Name" },
        { key: "email", header: "Email" },
      ],
    });
    // New is the page's action; the rows' menus hold Edit and Remove, titles open the record page.
    expect(main!.fills.actions.items.map((item: BlueprintRawChildV1) => item.template)).toEqual([
      "CreateRecordAction",
    ]);
    expect(list.fills).not.toHaveProperty("toolbarActions");
    expect(list.fills.rowActions.items.map((item: BlueprintRawChildV1) => item.template)).toEqual([
      "EditRecordAction",
      "RemoveRecordAction",
    ]);
    // The record page shows the list's columns as its fields, its head a path, with Edit and a
    // menu whose Delete returns to the list.
    const detail = page!.fills.detail;
    if (
      detail?.kind !== "child-template" ||
      detail.fills.actions?.kind !== "child-list" ||
      detail.fills.menuActions?.kind !== "child-list"
    )
      throw new Error("no record detail actions");
    expect(detail.fills.fields).toEqual(list.fills.columns);
    expect(detail.fills.listPath).toEqual({ kind: "scope-binding", name: "listPath" });
    expect(detail.fills.actions.items.map((item: BlueprintRawChildV1) => item.template)).toEqual([
      "EditRecordAction",
    ]);
    expect(
      detail.fills.menuActions.items.map((item: BlueprintRawChildV1) => item.template),
    ).toEqual(["RemoveRecordAction"]);
    expect(detail.fills.menuActions.items[0]!.fills.after).toEqual({
      kind: "scope-binding",
      name: "toList",
    });
  });

  it("title, description, width, headingSize, eyebrow and footer fill the list page's slots, width to footer the read-only page's too, and createLabel New's label and the empty list's hint; left out, the slots stay unfilled (the sol customers-orders and todo trials, 2026-11-26; the read-only page, HUMAN 2026-11-27)", () => {
    const record = blueprint("CRUD");
    const labels = {
      title: "Customers",
      description: "People we make for.",
      createLabel: "Add customer",
      width: "narrow",
      headingSize: "display",
      eyebrow: "One thing at a time",
      footer: "Your list is saved automatically.",
    };
    const main = (params: object) => {
      const part = expanded(record, { ...(CRM as object), ...params } as never).parts.find(
        (row) => row.part === "main",
      )!;
      if (part.fills.actions?.kind !== "child-list" || part.fills.list?.kind !== "child-template")
        throw new Error("no page actions");
      return {
        page: part.fills,
        create: part.fills.actions.items[0]!.fills,
        list: part.fills.list.fills,
      };
    };
    const given = main(labels);
    expect(given.page.title).toEqual({ kind: "literal", value: "Customers" });
    expect(given.page.description).toEqual({ kind: "literal", value: "People we make for." });
    expect(given.create.label).toEqual({ kind: "literal", value: "Add customer" });
    // The empty list's hint names the button: "Use Add customer to add one."
    expect(given.list.newHint).toEqual({ kind: "literal", value: true });
    expect(given.list.createLabel).toEqual({ kind: "literal", value: "Add customer" });
    expect(given.page).toMatchObject({
      width: { kind: "literal", value: "narrow" },
      headingSize: { kind: "literal", value: "display" },
      eyebrow: { kind: "literal", value: "One thing at a time" },
      footer: { kind: "literal", value: "Your list is saved automatically." },
    });
    const plain = main({});
    for (const slot of ["title", "description", "width", "headingSize", "eyebrow", "footer"])
      expect(plain.page).not.toHaveProperty(slot);
    // The read-only page, such as a public menu, takes the same look; its heading and line are
    // readOnlyTitle's and readOnlyDescription's.
    const readOnlyOf = (params: object) =>
      expanded(record, {
        ...(CRM as object),
        withReadOnlyPage: true,
        ...params,
      } as never).parts.find((row) => row.part === "readOnly")!.fills;
    const readOnly = readOnlyOf(labels);
    expect(readOnly).toMatchObject({
      width: { kind: "literal", value: "narrow" },
      headingSize: { kind: "literal", value: "display" },
      eyebrow: { kind: "literal", value: "One thing at a time" },
      footer: { kind: "literal", value: "Your list is saved automatically." },
    });
    expect(readOnly).not.toHaveProperty("title");
    expect(readOnly).not.toHaveProperty("description");
    for (const slot of ["width", "headingSize", "eyebrow", "footer"])
      expect(readOnlyOf({})).not.toHaveProperty(slot);
    // A closed set refuses another value, naming the set.
    const huge = expandBlueprintV1(
      record,
      { ...(CRM as object), width: "huge" } as never,
      tableOf,
      [],
    );
    if (huge.ok) throw new Error("expected a refusal");
    expect(huge.diagnostic).toMatchObject({ code: "KST_BLUEPRINT_PARAM_INVALID" });
    expect(huge.diagnostic.message).toContain("one of narrow, normal, wide, full");
    expect(plain.create).not.toHaveProperty("label");
    expect(plain.list.newHint).toEqual({ kind: "literal", value: true });
    expect(plain.list).not.toHaveProperty("createLabel");
  });

  it("withReadOnlyPage adds a readOnly list page of the same records with no actions and plain titles, readOnlyTitle and readOnlyDescription its heading; groupField groups both lists (the cafe-menu trials, 2026-11-26)", () => {
    const menu = {
      collection: "menuItem",
      fields: [
        { name: "name", type: "text", required: true },
        { name: "category", type: "enum", values: ["coffee", "tea", "pastries", "lunch"] },
        { name: "price", type: "number" },
      ],
      titleField: "name",
      labels: { price: "Price (EUR)" },
    };
    const result = expanded(blueprint("CRUD"), {
      ...menu,
      withReadOnlyPage: true,
      groupField: "category",
      readOnlyTitle: "Our menu",
      readOnlyDescription: "Served all day.",
    } as never);
    expect(
      result.parts.map(({ part, template, placement }) => [part, template, placement]),
    ).toEqual([
      ["collection", "Collection", "module"],
      ["main", "CollectionPage", "route"],
      ["readOnly", "CollectionPage", "route"],
      ["record", "RecordPage", "route"],
    ]);
    const part = (name: string) => result.parts.find((row) => row.part === name)!.fills;
    const readOnly = part("readOnly");
    expect(readOnly.collection).toEqual({ kind: "literal", value: "menuItem" });
    expect(readOnly.title).toEqual({ kind: "literal", value: "Our menu" });
    expect(readOnly.description).toEqual({ kind: "literal", value: "Served all day." });
    expect(readOnly.labels).toEqual({ kind: "literal", value: { price: "Price (EUR)" } });
    // No New, and nothing that writes: no row, toolbar or bulk actions; titles are plain text.
    expect(readOnly).not.toHaveProperty("actions");
    expect(readOnly).not.toHaveProperty("askFields");
    const list = readOnly.list;
    const mainList = part("main").list;
    if (list?.kind !== "child-template" || mainList?.kind !== "child-template")
      throw new Error("no list");
    expect(list.template).toBe("RecordList");
    for (const slot of ["toolbarActions", "bulkAction", "newHint", "createLabel"])
      expect(list.fills).not.toHaveProperty(slot);
    // Without rowCreateField its row actions are none.
    expect(list.fills.rowActions).toEqual({ kind: "child-list", items: [] });
    expect(list.fills.titleLinks).toEqual({ kind: "literal", value: false });
    // readOnlyTitleLinks leaves titleLinks at its default: each title links to the record page.
    const linked = expanded(blueprint("CRUD"), {
      ...menu,
      withReadOnlyPage: true,
      readOnlyTitleLinks: true,
    } as never).parts.find((row) => row.part === "readOnly")!.fills.list;
    if (linked?.kind !== "child-template") throw new Error("no list");
    expect(linked.fills).not.toHaveProperty("titleLinks");
    expect(list.fills.columns).toEqual(mainList.fills.columns);
    expect(list.fills.presentation).toEqual({ kind: "literal", value: "table" });
    expect(list.fills.pageSize).toEqual({ kind: "literal", value: 100 });
    // readOnlyPresentation "cards" shows the read-only page as cards with the same columns and
    // groups; the staff list stays a table.
    const cards = expanded(blueprint("CRUD"), {
      ...menu,
      withReadOnlyPage: true,
      groupField: "category",
      readOnlyPresentation: "cards",
    } as never);
    const cardsPart = cards.parts.find((row) => row.part === "readOnly")!.fills.list;
    const cardsMain = cards.parts.find((row) => row.part === "main")!.fills.list;
    if (cardsPart?.kind !== "child-template" || cardsMain?.kind !== "child-template")
      throw new Error("no list");
    expect(cardsPart.fills.presentation).toEqual({ kind: "literal", value: "cards" });
    expect(cardsPart.fills.columns).toEqual(list.fills.columns);
    expect(cardsPart.fills.groupField).toEqual(list.fills.groupField);
    expect(cardsMain.fills.presentation).toEqual({ kind: "literal", value: "table" });
    expect(list.fills.groupField).toEqual({ kind: "field-path", path: ["category"] });
    expect(mainList.fills.groupField).toEqual({ kind: "field-path", path: ["category"] });
    // The staff page keeps its own heading and actions.
    expect(part("main")).not.toHaveProperty("title");
    expect(part("main").actions).toMatchObject({ kind: "child-list" });
    // Off (the default) or left out, no part and no group.
    const plain = expanded(blueprint("CRUD"), menu as never);
    expect(plain.parts.map(({ part }) => part)).toEqual(["collection", "main", "record"]);
    const plainList = plain.parts.find((row) => row.part === "main")!.fills.list;
    if (plainList?.kind !== "child-template") throw new Error("no list");
    expect(plainList.fills).not.toHaveProperty("groupField");
    // The added part leaves every other node's key where it was.
    expect(keys(plain).every((key) => keys(result).includes(key))).toBe(true);
    // groupField takes an enum, boolean or date field.
    const text = blueprintFieldKindRefusalV1(
      blueprint("CRUD"),
      { ...menu, withReadOnlyPage: true, groupField: "name" } as never,
      tableOf,
      [],
    );
    expect(text).toMatchObject({
      code: "KST_BLUEPRINT_PARAM_INVALID",
      repair: { params: { blueprint: "CRUD", param: "groupField", reason: "kind" } },
    });
  });

  it("rowCreateField gives the readOnly list one row action, a CreateLinkedRecordAction over rowCreateCollection with rowCreateLabel, rowCreateConfirmation and capacityField as its label, confirmation and totalField; main keeps its own (the class-booking sweep, 2026-11-26)", () => {
    const classes = {
      collection: "yogaClass",
      fields: [
        { name: "name", type: "text", required: true },
        { name: "capacity", type: "number" },
      ],
      titleField: "name",
      withReadOnlyPage: true,
    };
    const listOf = (params: object, name: string) => {
      const list = expanded(blueprint("CRUD"), params as never).parts.find(
        (row) => row.part === name,
      )!.fills.list;
      if (list?.kind !== "child-template") throw new Error("no list");
      return list.fills;
    };
    const booking = {
      ...classes,
      rowCreateCollection: "booking",
      rowCreateField: "classId",
      rowCreateLabel: "Book",
      rowCreateConfirmation: "You're booked.",
      capacityField: "capacity",
    };
    const rowActions = listOf(booking, "readOnly").rowActions;
    if (rowActions?.kind !== "child-list") throw new Error("no row actions");
    expect(rowActions.items).toHaveLength(1);
    expect(rowActions.items[0]!.template).toBe("CreateLinkedRecordAction");
    expect(rowActions.items[0]!.fills).toMatchObject({
      rowId: { kind: "scope-binding", name: "rowId" },
      relatedCollection: { kind: "literal", value: "booking" },
      parentField: { kind: "field-path", path: ["classId"] },
      label: { kind: "literal", value: "Book" },
      confirmation: { kind: "literal", value: "You're booked." },
      totalField: { kind: "field-path", path: ["capacity"] },
    });
    expect(listOf(booking, "main").rowActions).toEqual(listOf(classes, "main").rowActions);
    // With readOnlyTitleLinks the titles link and the row keeps its button.
    const linked = listOf({ ...booking, readOnlyTitleLinks: true }, "readOnly");
    expect(linked).not.toHaveProperty("titleLinks");
    expect(linked.rowActions).toEqual(rowActions);
    // Without rowCreateField, or without capacityField, the action or its limit is left out.
    expect(listOf(classes, "readOnly").rowActions).toEqual({ kind: "child-list", items: [] });
    const unlimited = listOf({ ...booking, capacityField: null }, "readOnly").rowActions;
    if (unlimited?.kind !== "child-list") throw new Error("no row actions");
    expect(unlimited.items[0]!.fills).not.toHaveProperty("totalField");
  });

  // BUGS #6450: the record page's Back went to the public read-only page that listHref picked.
  it("a page part whose list links to no record page under the parameter defaults is unlisted, so the record page returns to a list that links to it: only CRUD's readOnly", () => {
    const menu = {
      collection: "menuItem",
      fields: [
        { name: "name", type: "text", required: true },
        { name: "category", type: "enum", values: ["coffee", "tea"], default: "coffee" },
      ],
      titleField: "name",
      withReadOnlyPage: true,
    };
    const unlisted = (record: LibraryBlueprintRecordV1, params: object) =>
      expanded(record, params as never)
        .parts.filter((part) => part.unlisted === true)
        .map(({ part }) => part);
    expect(unlisted(blueprint("CRUD"), menu)).toEqual(["readOnly"]);
    // Its titles link only by choice: the record page still returns to the staff list.
    expect(unlisted(blueprint("CRUD"), { ...menu, readOnlyTitleLinks: true })).toEqual([
      "readOnly",
    ]);
    // main's titles link once withRecordPage is turned on, so it stays listed while it is off.
    expect(unlisted(blueprint("CRUD"), { ...menu, withRecordPage: false })).toEqual(["readOnly"]);
    // The board's cards open the record page; it is the list page without main.
    expect(
      unlisted(blueprint("CRUD"), { ...menu, withListPage: false, boardField: "category" }),
    ).toEqual(["readOnly"]);
    expect(
      unlisted(blueprint("Dashboard"), { collection: "menuItem", titleField: "name" }),
    ).toEqual([]);
    // A list with constant plain titles that is no page.
    expect(unlisted(blueprint("MasterDetail"), MASTER)).toEqual([]);
  });

  it("boardField adds a board page: a RecordKanban under the list page's head with a column per value of that field, cards with the other fields and the row actions; withListPage false leaves out main (the kanban trials, 2026-11-26)", () => {
    const cards = {
      collection: "card",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "assignee", type: "text" },
        {
          name: "status",
          type: "enum",
          values: ["To do", "In progress", "Done"],
          default: "To do",
          required: true,
        },
      ],
      titleField: "title",
      createLabel: "Add card",
      labels: { assignee: "Owner" },
    };
    const result = expanded(blueprint("CRUD"), {
      ...cards,
      boardField: "status",
      boardTitle: "Marketing board",
    } as never);
    expect(
      result.parts.map(({ part, template, placement }) => [part, template, placement]),
    ).toEqual([
      ["collection", "Collection", "module"],
      ["main", "CollectionPage", "route"],
      ["board", "CollectionPage", "route"],
      ["record", "RecordPage", "route"],
    ]);
    const part = (name: string) => result.parts.find((row) => row.part === name)!.fills;
    const board = part("board");
    expect(board.collection).toEqual({ kind: "literal", value: "card" });
    expect(board.title).toEqual({ kind: "literal", value: "Marketing board" });
    expect(board.labels).toEqual({ kind: "literal", value: { assignee: "Owner" } });
    // New in the head, as on the list page.
    if (board.actions?.kind !== "child-list") throw new Error("no actions");
    expect(board.actions.items.map((item: BlueprintRawChildV1) => item.template)).toEqual([
      "CreateRecordAction",
    ]);
    expect(board.actions.items[0]!.fills.label).toEqual({ kind: "literal", value: "Add card" });
    const list = board.list;
    if (list?.kind !== "child-template" || list.fills.cardActions?.kind !== "child-list")
      throw new Error("no board");
    expect(list.template).toBe("RecordKanban");
    expect(list.fills.statusField).toEqual({ kind: "field-path", path: ["status"] });
    expect(list.fills.titleField).toEqual({ kind: "field-path", path: ["title"] });
    // The cards carry the list's columns; the board leaves out the title and status itself.
    expect(list.fills.cardFields).toEqual({
      kind: "literal",
      value: [
        { key: "title", header: "Title" },
        { key: "assignee", header: "Assignee" },
        { key: "status", header: "Status" },
      ],
    });
    expect(list.fills.cardActions.items.map((item: BlueprintRawChildV1) => item.template)).toEqual([
      "OpenRecordPageAction",
      "EditRecordAction",
      "RemoveRecordAction",
    ]);
    // Each list row's menu offers the card's move: a ChangeFieldAction of the same field.
    const rowActions = (fills: typeof board) => {
      const main = fills.list;
      if (main?.kind !== "child-template" || main.fills.rowActions?.kind !== "child-list")
        throw new Error("no list");
      return main.fills.rowActions.items;
    };
    const rows = rowActions(part("main"));
    expect(rows.map((item: BlueprintRawChildV1) => item.template)).toEqual([
      "ChangeFieldAction",
      "EditRecordAction",
      "RemoveRecordAction",
    ]);
    expect(rows[0]!.fills).toEqual({
      rowId: { kind: "scope-binding", name: "rowId" },
      row: { kind: "scope-binding", name: "row" },
      field: { kind: "field-path", path: ["status"] },
    });
    // withListPage false leaves the board as the only list page; the toggles prune the card menu.
    const only = expanded(blueprint("CRUD"), {
      ...cards,
      boardField: "status",
      withListPage: false,
      withRecordPage: false,
      withRemove: false,
    } as never);
    expect(only.parts.map(({ part }) => part)).toEqual(["collection", "board"]);
    expect(only.off.map(({ part }) => part)).toEqual(["main", "readOnly", "record"]);
    const onlyList = only.parts.find((row) => row.part === "board")!.fills.list;
    if (onlyList?.kind !== "child-template" || onlyList.fills.cardActions?.kind !== "child-list")
      throw new Error("no board");
    expect(
      onlyList.fills.cardActions.items.map((item: BlueprintRawChildV1) => item.template),
    ).toEqual(["EditRecordAction"]);
    // Without boardField the part is off, and the other parts keep their keys.
    const plain = expanded(blueprint("CRUD"), cards as never);
    expect(plain.parts.map(({ part }) => part)).toEqual(["collection", "main", "record"]);
    expect(plain.off.map(({ part }) => part)).toContain("board");
    // Without it the list rows get no ChangeFieldAction.
    expect(
      rowActions(plain.parts.find((row) => row.part === "main")!.fills).map(
        (item: BlueprintRawChildV1) => item.template,
      ),
    ).toEqual(["EditRecordAction", "RemoveRecordAction"]);
    expect(keys(plain).every((key) => keys(result).includes(key))).toBe(true);
    // template_read lists the part under its parameter.
    const read = readBlueprintV1(blueprint("CRUD"), {}, []);
    if (!read.ok) throw new Error(JSON.stringify(read));
    expect(read.templates.has("RecordKanban")).toBe(true);
    // boardField takes an enum field.
    expect(
      blueprintFieldKindRefusalV1(
        blueprint("CRUD"),
        { ...cards, boardField: "assignee" } as never,
        tableOf,
        [],
      ),
    ).toMatchObject({
      code: "KST_BLUEPRINT_PARAM_INVALID",
      repair: { params: { blueprint: "CRUD", param: "boardField", reason: "kind" } },
    });
  });

  it("a multiple enum in fields gets a filter and a column; a field parameter of one value refuses it by kind, naming it as a multiple enum", () => {
    const expenses = {
      collection: "expenses",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "status", type: "enum", values: ["open", "settled"] },
        { name: "tags", type: "enum", values: ["food", "rent"], multiple: true },
      ],
      titleField: "title",
    };
    const result = expanded(blueprint("CRUD"), expenses as never);
    const main = result.parts.find((row) => row.part === "main")!.fills.list;
    if (main?.kind !== "child-template") throw new Error("no list");
    // The fill adds options, colors and multiple from the schema.
    expect(main.fills.filterFields).toEqual({
      kind: "literal",
      value: [
        { name: "status", label: "Status", kind: "enum" },
        { name: "tags", label: "Tags", kind: "enum" },
      ],
    });
    expect(main.fills.columns).toMatchObject({
      value: expect.arrayContaining([{ key: "tags", header: "Tags" }]),
    });
    for (const param of ["boardField", "groupField", "sortField"])
      expect(
        blueprintFieldKindRefusalV1(
          blueprint("CRUD"),
          { ...expenses, [param]: "tags" } as never,
          tableOf,
          [],
        ),
      ).toMatchObject({
        code: "KST_BLUEPRINT_PARAM_INVALID",
        message: expect.stringMatching(
          /names tags, which is not a field of the expenses collection of kind .*; fields of those kinds: .*status.*\. tags is a multiple enum, which holds several values, and this parameter takes a field of one value$/u,
        ),
        repair: { params: { blueprint: "CRUD", param, reason: "kind" } },
      });
    // A declared collection's multiple enum, as Dashboard's chartField reads it.
    const files = normalizeProjectModulesSync(
      [
        {
          path: "src/expenses.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Expenses = collection("expenses", { title: { type: "text", required: true }, status: { type: "enum", values: ["open", "settled"] },\n' +
            '  tags: { type: "enum", values: ["food", "rent"], multiple: true } });\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    ).files;
    expect(blueprintDeclaredCollectionV1(files, "expenses")!.tags).toEqual({
      type: "enum",
      values: ["food", "rent"],
      multiple: true,
    });
    expect(
      blueprintFieldKindRefusalV1(
        blueprint("Dashboard"),
        { collection: "expenses", titleField: "title", chartField: "tags" },
        tableOf,
        files,
      )?.message,
    ).toBe(
      "Blueprint Dashboard parameter chartField names tags, which is not a field of the expenses collection of kind enum, boolean, date; fields of those kinds: status. tags is a multiple enum, which holds several values, and this parameter takes a field of one value",
    );
    // Borrowing it: an enum of one value and a multiple enum are different kinds.
    const refused = blueprintBorrowRefusalV1(
      "CRUD",
      "collection",
      "expenses",
      blueprintDeclaredCollectionV1(files, "expenses")!,
      {
        status: { type: "enum", values: ["open"], multiple: true },
        tags: { type: "enum", values: ["food"] },
      },
      { collection: "collection", fields: "fields" },
    );
    expect(refused?.repair.params).toMatchObject({
      reasons: [
        { field: "status", reason: "kind", has: "enum", declared: "multiple enum" },
        { field: "tags", reason: "kind", has: "multiple enum", declared: "enum" },
      ],
    });
    expect(refused?.message).toContain(
      "1. in fields, remove multiple from status; 2. in fields, add multiple: true to tags;",
    );
    expect(
      blueprintBorrowRefusalV1(
        "CRUD",
        "collection",
        "expenses",
        blueprintDeclaredCollectionV1(files, "expenses")!,
        { tags: { type: "enum", values: ["food"], multiple: true } },
      ),
    ).toBeUndefined();
  });

  it("slugField fills the record page's slugField, the title or a dedicated field, and binds each board card's row; it takes only a text field declared required and unique, naming the exact fields entry (the readable record URLs sweep, 2026-11-28)", () => {
    const recipes = {
      collection: "recipes",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "slug", type: "text", required: true, unique: true },
        { name: "course", type: "enum", values: ["main", "dessert"] },
      ],
      titleField: "title",
      slugField: "slug",
      boardField: "course",
    };
    const result = expanded(blueprint("CRUD"), recipes as never);
    const record = result.parts.find((row) => row.part === "record")!;
    expect(record.fills.slugField).toEqual({ kind: "field-path", path: ["slug"] });
    const board = result.parts.find((row) => row.part === "board")!.fills.list;
    if (board?.kind !== "child-template" || board.fills.cardActions?.kind !== "child-list")
      throw new Error("no board");
    const open = board.fills.cardActions.items.find(
      (item: BlueprintRawChildV1) => item.template === "OpenRecordPageAction",
    )!;
    expect(open.fills.row).toEqual({ kind: "scope-binding", name: "row" });
    // Left out with a title that is not unique, the record page reads the id, recorded as "id".
    const { slugField: _slug, ...byId } = recipes;
    const plain = expanded(blueprint("CRUD"), byId as never);
    expect(plain.parts.find((row) => row.part === "record")!.fills).not.toHaveProperty("slugField");
    expect(plain.params.slugField).toBe("id");
    // Left out with a required, unique text title, it defaults to the title.
    const uniqueTitle = [
      { name: "title", type: "text", required: true, unique: true },
      recipes.fields[2]!,
    ];
    const defaulted = expanded(blueprint("CRUD"), { ...byId, fields: uniqueTitle } as never);
    expect(defaulted.params.slugField).toBe("title");
    expect(defaulted.parts.find((row) => row.part === "record")!.fills.slugField).toEqual({
      kind: "field-path",
      path: ["title"],
    });
    // A title of another kind, or unique without required, gives "id".
    for (const title of [
      { name: "title", type: "number", required: true, unique: true },
      { name: "title", type: "text", unique: true },
    ])
      expect(
        expanded(blueprint("CRUD"), { ...byId, fields: [title] } as never).params.slugField,
      ).toBe("id");
    // template_read reads the default as a create takes it.
    const read = readBlueprintV1(
      blueprint("CRUD"),
      { ...byId, fields: uniqueTitle } as never,
      [],
      tableOf,
    );
    if (!read.ok) throw new Error(JSON.stringify(read));
    expect(read.params.slugField).toBe("title");
    expect(read.parts.find((row) => row.part === "record")!.fills.slugField).toEqual({
      kind: "field-path",
      path: ["title"],
    });
    // "id" keeps the id there; a recorded "id" stays when the title becomes unique later.
    const byIdAnyway = expanded(blueprint("CRUD"), {
      ...byId,
      fields: uniqueTitle,
      slugField: "id",
    } as never);
    expect(byIdAnyway.params.slugField).toBe("id");
    expect(byIdAnyway.parts.find((row) => row.part === "record")!.fills).not.toHaveProperty(
      "slugField",
    );
    expect(
      blueprintFieldKindRefusalV1(blueprint("CRUD"), byIdAnyway.params as never, tableOf, []),
    ).toBeUndefined();
    // A unique title the borrowed collection's declaration holds defaults the same way.
    const declaredUnique = normalizeProjectModulesSync(
      [
        {
          path: "src/recipes.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Recipes = collection("recipes", { title: { type: "text", required: true, unique: true } });\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    ).files;
    const borrowed = expandBlueprintV1(
      blueprint("CRUD"),
      { collection: "recipes", fields: [], titleField: "title" },
      tableOf,
      declaredUnique,
    );
    expect(borrowed.ok && borrowed.params.slugField).toBe("title");
    // The title as the slug field: the URL follows the title, which must be unique.
    const titled = {
      ...byId,
      fields: [{ name: "title", type: "text", required: true, unique: true }],
      slugField: "title",
    };
    expect(
      expanded(blueprint("CRUD"), titled as never).parts.find((row) => row.part === "record")!.fills
        .slugField,
    ).toEqual({ kind: "field-path", path: ["title"] });
    expect(
      blueprintFieldKindRefusalV1(
        blueprint("CRUD"),
        { ...titled, fields: [{ name: "title", type: "text", required: true }] } as never,
        tableOf,
        [],
      )!.message,
    ).toBe(
      "Blueprint CRUD parameter slugField names title, which needs required: true and unique: true, so each record has one value and no two share it; " +
        'give it in fields as {"name":"title","type":"text","required":true,"unique":true}, or "id"',
    );
    const refused = (
      fields: readonly object[],
      files: Parameters<typeof expandBlueprintV1>[3] = [],
    ) =>
      blueprintFieldKindRefusalV1(
        blueprint("CRUD"),
        { ...recipes, fields } as never,
        tableOf,
        files,
      );
    const kind = {
      code: "KST_BLUEPRINT_PARAM_INVALID",
      repair: { params: { blueprint: "CRUD", param: "slugField", reason: "kind" } },
    };
    expect(refused(recipes.fields)).toBeUndefined();
    const notUnique = refused([recipes.fields[0]!, { name: "slug", type: "text", required: true }]);
    expect(notUnique).toMatchObject(kind);
    expect(notUnique!.message).toBe(
      "Blueprint CRUD parameter slugField names slug, which needs required: true and unique: true, so each record has one value and no two share it; " +
        'give it in fields as {"name":"slug","type":"text","required":true,"unique":true}, or "id"',
    );
    expect(
      refused([recipes.fields[0]!, { name: "slug", type: "text", unique: true }]),
    ).toMatchObject(kind);
    expect(
      refused([
        { name: "title", type: "text" },
        { name: "slug", type: "number" },
      ]),
    ).toMatchObject(kind);
    // A declared collection's field without unique: true has no catalog route to it: source_edit.
    const files = normalizeProjectModulesSync(
      [
        {
          path: "src/recipes.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Recipes = collection("recipes", { title: { type: "text", required: true }, slug: { type: "text", required: true } });\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    ).files;
    expect(refused([recipes.fields[0]!], files)!.message).toBe(
      "Blueprint CRUD parameter slugField names slug, which the recipes collection declares without required: true and unique: true; " +
        "no collection.field.add or assembly.update changes an existing field, so add both to its declaration with source_edit " +
        '(the save refuses while two records share a value or one has none), or name another field, or "id"',
    );
  });

  it("where and sortField filter and sort every list page, sortDescending the table and read-only lists; left out, the lists keep every record by title, ascending (the volunteer-rota trials, 2026-11-27)", () => {
    const shifts = {
      collection: "shifts",
      fields: [
        { name: "date", type: "date", required: true },
        { name: "startTime", type: "text" },
        { name: "role", type: "enum", values: ["driver", "packer", "front desk"] },
        { name: "volunteer", type: "relationship", collection: "volunteers" },
      ],
      titleField: "date",
      withReadOnlyPage: true,
      boardField: "role",
    };
    const upcoming = { date: { days: { from: 0 } } };
    const lists = (params: object) => {
      const result = expanded(blueprint("CRUD"), { ...shifts, ...params } as never);
      return Object.fromEntries(
        ["main", "readOnly", "board"].map((name) => {
          const list = result.parts.find((row) => row.part === name)!.fills.list;
          if (list?.kind !== "child-template") throw new Error(`no ${name} list`);
          return [name, list.fills];
        }),
      );
    };
    const sorted = lists({ where: upcoming, sortField: "date", sortDescending: true });
    for (const name of ["main", "readOnly", "board"]) {
      expect(sorted[name]!.where, name).toEqual({ kind: "literal", value: upcoming });
      expect(sorted[name]!.sortField, name).toEqual({ kind: "field-path", path: ["date"] });
    }
    expect(sorted.main!.sortDescending).toEqual({ kind: "literal", value: true });
    expect(sorted.readOnly!.sortDescending).toEqual({ kind: "literal", value: true });
    // The board has no sort direction: its cards sort up within each column, also when the board
    // is the only list page.
    expect(sorted.board!.sortDescending).toBeUndefined();
    const boardOnly = expanded(blueprint("CRUD"), {
      ...shifts,
      withReadOnlyPage: false,
      withListPage: false,
      sortField: "date",
      sortDescending: true,
    } as never);
    expect(boardOnly.parts.map(({ part }) => part)).toEqual(["collection", "board", "record"]);
    const onlyBoard = boardOnly.parts.find((row) => row.part === "board")!.fills.list;
    expect(onlyBoard).toMatchObject({
      fills: { sortField: { kind: "field-path", path: ["date"] } },
    });
    expect((onlyBoard as BlueprintRawChildV1).fills.sortDescending).toBeUndefined();
    const plain = lists({});
    for (const name of ["main", "readOnly", "board"]) {
      expect(plain[name]!.where, name).toBeUndefined();
      expect(plain[name]!.sortField, name).toBeUndefined();
    }
    expect(plain.main!.sortDescending).toEqual({ kind: "literal", value: false });
    expect(plain.readOnly!.sortDescending).toEqual({ kind: "literal", value: false });
    // sortField takes a stored field the title could be: a relationship's stored key or a join refuses.
    for (const sortField of ["volunteerId", "id"])
      expect(
        blueprintFieldKindRefusalV1(
          blueprint("CRUD"),
          { ...shifts, sortField } as never,
          tableOf,
          [],
        ),
        sortField,
      ).toMatchObject({
        code: "KST_BLUEPRINT_PARAM_INVALID",
        repair: { params: { blueprint: "CRUD", param: "sortField", reason: "kind" } },
      });
    // where is a JSON object; its slot checks the fields and operators at fill time.
    expect(
      expandBlueprintV1(blueprint("CRUD"), { ...shifts, where: "upcoming" } as never, tableOf, []),
    ).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_BLUEPRINT_PARAM_INVALID",
        repair: { params: { param: "where", reason: "kind" } },
      },
    });
  });

  it("searchField searches the table list on one text field; it takes only a text field, naming those that fit (the sweep16 trials, which each hand-wrote search)", () => {
    const contacts = {
      collection: "contacts",
      fields: fieldList({
        name: { type: "text", required: true },
        email: { type: "text" },
        status: { type: "enum", values: ["lead", "customer"] },
      }),
      titleField: "name",
      withReadOnlyPage: true,
    };
    const lists = (params: object) => {
      const result = expanded(blueprint("CRUD"), { ...contacts, ...params } as never);
      return ["main", "readOnly"].map((name) => {
        const list = result.parts.find((row) => row.part === name)!.fills.list;
        if (list?.kind !== "child-template") throw new Error(`no ${name} list`);
        return list.fills;
      });
    };
    // The staff list only: the read-only page, often cards, keeps no search box.
    const [main, readOnly] = lists({ searchField: "email" });
    expect(main!.searchField).toEqual({ kind: "field-path", path: ["email"] });
    expect(readOnly!.searchField).toBeUndefined();
    for (const fills of lists({})) expect(fills.searchField).toBeUndefined();
    const refused = blueprintFieldKindRefusalV1(
      blueprint("CRUD"),
      { ...contacts, searchField: "status" } as never,
      tableOf,
      [],
    );
    expect(refused).toMatchObject({
      code: "KST_BLUEPRINT_PARAM_INVALID",
      repair: { params: { blueprint: "CRUD", param: "searchField", reason: "kind" } },
    });
    expect(refused!.message).toBe(
      "Blueprint CRUD parameter searchField names status, which is not a field of the contacts collection of kind text; fields of those kinds: name, email",
    );
  });

  it("withRecordPage false turns the list's title links off (falseUnless); on, titleLinks stays unfilled, so titles link", () => {
    const list = (name: string, params: object) => {
      const part = expanded(blueprint(name), params as never).parts.find(
        (row) => row.part === "main",
      )!;
      if (part.fills.list?.kind !== "child-template") throw new Error("no list");
      return part.fills.list.fills;
    };
    for (const [name, params] of [
      ["CRUD", CRM as object],
      ["RecordPages", PAGES],
    ] as const) {
      expect(list(name, { ...params, withRecordPage: false }).titleLinks).toEqual({
        kind: "literal",
        value: false,
      });
      expect(list(name, params)).not.toHaveProperty("titleLinks");
      expect(list(name, { ...params, withRecordPage: true })).not.toHaveProperty("titleLinks");
    }
  });

  it("labels fill both pages' labels slots, createFields the list page's askFields, and inlineCreate turns the dialog and the empty list's hint off; unknown or left-out fields refuse with KST_BLUEPRINT_PARAM_INVALID naming them", () => {
    const record = blueprint("CRUD");
    const parts = (params: object) => {
      const result = expanded(record, { ...(CRM as object), ...params } as never);
      const main = result.parts.find((row) => row.part === "main")!;
      const page = result.parts.find((row) => row.part === "record")!;
      if (main.fills.actions?.kind !== "child-list" || main.fills.list?.kind !== "child-template")
        throw new Error("no page actions");
      return {
        main: main.fills,
        record: page.fills,
        create: main.fills.actions.items[0]!.fills,
        list: main.fills.list.fills,
      };
    };
    const given = parts({
      labels: { name: "Customer name" },
      createFields: ["name"],
      inlineCreate: true,
    });
    expect(given.main.labels).toEqual({ kind: "literal", value: { name: "Customer name" } });
    expect(given.record.labels).toEqual({ kind: "literal", value: { name: "Customer name" } });
    expect(given.main.askFields).toEqual({ kind: "literal", value: ["name"] });
    expect(given.create.dialog).toEqual({ kind: "literal", value: false });
    expect(given.list.newHint).toEqual({ kind: "literal", value: false });
    const plain = parts({});
    expect(plain.main).not.toHaveProperty("labels");
    expect(plain.record).not.toHaveProperty("labels");
    expect(plain.main).not.toHaveProperty("askFields");
    expect(plain.create.dialog).toEqual({ kind: "literal", value: true });
    expect(plain.list.newHint).toEqual({ kind: "literal", value: true });
    const refusal = (params: object) => {
      const result = expandBlueprintV1(
        record,
        { ...(CRM as object), ...params } as never,
        tableOf,
        [],
      );
      if (result.ok) throw new Error("expected a refusal");
      return result.diagnostic;
    };
    expect(refusal({ labels: { nmae: "Name", phone: "Phone" } })).toMatchObject({
      code: "KST_BLUEPRINT_PARAM_INVALID",
      message: expect.stringContaining(
        "parameter labels names nmae, phone, which the fields parameter does not declare; use only name, email",
      ),
      repair: { params: { param: "labels", reason: "kind" } },
    });
    expect(refusal({ labels: { name: "" } }).message).toContain(
      "the label for name is blank or not text",
    );
    expect(refusal({ createFields: ["name", "phone"] })).toMatchObject({
      code: "KST_BLUEPRINT_PARAM_INVALID",
      message: expect.stringContaining(
        "parameter createFields names phone, which the fields parameter does not declare",
      ),
      repair: { params: { param: "createFields" } },
    });
    // name is required with no default: a form without it could not create a record.
    expect(refusal({ createFields: ["email"] })).toMatchObject({
      code: "KST_BLUEPRINT_PARAM_INVALID",
      message: expect.stringContaining(
        "parameter createFields leaves out name, which is required and has no default: add name to createFields, or give it a default in fields",
      ),
      repair: { params: { param: "createFields" } },
    });
    expect(refusal({ createFields: ["name", "name"] }).message).toContain("each once");
  });

  it("accepts a relationship in labels and createFields by its field name or stored key", () => {
    const linked = {
      collection: "orders",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "customer", type: "relationship", collection: "customers", required: true },
      ],
      titleField: "title",
    };
    for (const key of ["customer", "customerId"]) {
      const result = expandBlueprintV1(
        blueprint("CRUD"),
        { ...linked, labels: { [key]: "Buyer" }, createFields: ["title", key] } as never,
        tableOf,
        [],
      );
      expect(result.ok ? true : result.diagnostic).toBe(true);
    }
  });

  it("keeps the authored field order in the collection and columns, and lists multiline text fields for the forms", () => {
    const fields = [
      { name: "name", type: "text", required: true },
      { name: "instructions", type: "text", multiline: true },
      { name: "prepMinutes", type: "number" },
      { name: "description", type: "text", multiline: true },
    ];
    const result = expanded(blueprint("CRUD"), {
      collection: "recipe",
      fields,
      titleField: "name",
    } as never);
    // The recorded parameter is the list as written, form hints included: an update can append to it.
    expect(result.params.fields).toEqual(fields);
    const store = result.parts.find((part) => part.part === "collection")!;
    const declared = store.fills.fields;
    // The Collection fill is the field object in list order, without names or form hints.
    expect(declared?.kind === "literal" && Object.keys(declared.value as object)).toEqual([
      "name",
      "instructions",
      "prepMinutes",
      "description",
    ]);
    expect(declared).toEqual({
      kind: "literal",
      value: {
        name: { type: "text", required: true },
        instructions: { type: "text" },
        prepMinutes: { type: "number" },
        description: { type: "text" },
      },
    });
    const mainFills = result.parts.find((part) => part.part === "main")!.fills;
    const listFills = mainFills.list;
    if (
      listFills?.kind !== "child-template" ||
      mainFills.actions?.kind !== "child-list" ||
      listFills.fills.rowActions?.kind !== "child-list"
    )
      throw new Error("no list");
    expect(listFills.fills.columns).toEqual({
      kind: "literal",
      value: [
        { key: "name", header: "Name" },
        { key: "instructions", header: "Instructions" },
        { key: "prepMinutes", header: "Prep minutes" },
        { key: "description", header: "Description" },
      ],
    });
    const multiline = { kind: "literal", value: ["instructions", "description"] };
    expect(mainFills.actions.items[0]!.fills.multiline).toEqual(multiline);
    expect(
      listFills.fills.rowActions.items.find(
        (item: BlueprintRawChildV1) => item.template === "EditRecordAction",
      )!.fills.multiline,
    ).toEqual(multiline);
    // No enum or relationship field: the list has no filters.
    expect(listFills.fills.filterFields).toBeUndefined();
  });

  it("names the parameters feeding a refused slot; a member of a slot one parameter fills directly is that parameter's member, a computed one's is not", () => {
    const parts = expanded(blueprint("CRUD"), CRM).parts;
    const part = (name: string) => parts.find((row) => row.part === name)!;
    const refused = (slot: string) => ({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      fault: "user" as const,
      message: `Template fill ${slot} is not listed`,
      repair: { id: "fix-template-fill", params: { slot, upstream: {} } },
    });
    const named = (name: string, slot: string) =>
      blueprintParamDiagnosticV1(refused(slot), part(name));
    // The collection part's fields slot is the fields parameter, so its member is that parameter's.
    expect(named("collection", "fields.Bad Name")).toMatchObject({
      message: "Blueprint parameter fields: Template fill fields.Bad Name is not listed",
      repair: { params: { slot: "fields.Bad Name" } },
    });
    // The list's filterFields is computed from fields: the slot names it, a member of it is not fields'.
    expect(named("main", "list/filterFields").repair.params).toMatchObject({ slot: "fields" });
    const member = refused("list/filterFields[0]");
    expect(blueprintParamDiagnosticV1(member, part("main"))).toBe(member);
    // A computed slot several parameters feed names each, attributed to the last.
    expect(named("main", "list/columns")).toMatchObject({
      message: "Blueprint parameters fields, titleField: Template fill list/columns is not listed",
      repair: { params: { slot: "titleField" } },
    });
    // A read's parts name a member the same way, so template_read and a create print one text.
    const read = readBlueprintV1(blueprint("CRUD"), CRM, []);
    if (!read.ok) throw new Error(JSON.stringify(read.diagnostic));
    const collection = read.parts.find((row) => row.part === "collection")!;
    expect(blueprintParamDiagnosticV1(refused("fields.Bad Name"), collection)).toMatchObject({
      message: "Blueprint parameter fields: Template fill fields.Bad Name is not listed",
      repair: { params: { slot: "fields.Bad Name" } },
    });
  });

  describe("an optional picker no component in the project can be", () => {
    const record = blueprint("CRUD");
    const leave =
      "; no component in this project can be picker, and picker and pickerField are optional, so leave both out";
    const none = () => true;
    const some = () => false;
    const tail = (row: Parameters<typeof blueprintOptionalComponentDiagnosticV1>[1]) => {
      const tailed = blueprintOptionalComponentDiagnosticV1(record, row, none);
      // Joined parts never double their punctuation.
      expect(tailed.message).not.toMatch(/\.\.|\.;/u);
      return tailed;
    };
    const named = (slot: string, message: string) => ({
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      fault: "user" as const,
      message,
      repair: { id: "fix-template-fill", params: { slot, upstream: {} } },
    });

    it("ends a refusal of picker or pickerField with leaving both out (the customers-orders trials, 2026-11-25)", () => {
      // The trials' template_read: picker "??", refused before any fill.
      const read = readBlueprintV1(record, { ...(CRM as object), picker: "??" }, []);
      if (read.ok) throw new Error("read");
      expect(tail(read.diagnostic)).toEqual({
        ...read.diagnostic,
        message: `Blueprint CRUD parameter picker must be an exported component as { module, export }${leave}`,
      });
      // The trials' create: pickerField without picker, a fill refusal named for picker.
      const pair = named(
        "picker",
        'Blueprint parameter picker: Template fill actions[0]/picker is not listed for {"pickerField":"customerId"}: pickerField is given without picker; give both or neither',
      );
      // Leaving both out replaces "give both or neither".
      expect(tail(pair)).toEqual({
        ...pair,
        message:
          'Blueprint parameter picker: Template fill actions[0]/picker is not listed for {"pickerField":"customerId"}: pickerField is given without picker; no component in this project can be picker, and picker and pickerField are optional, so leave both out',
      });
      // A refusal of pickerField's own value, and one ending in a period.
      const field = named("pickerField", "Blueprint parameter pickerField: Template fill x.");
      expect(tail(field).message).toBe(`Blueprint parameter pickerField: Template fill x${leave}`);
    });

    it("keeps the text when a component can be picker, and for any other parameter", () => {
      const pair = named("picker", "Blueprint parameter picker: Template fill actions[0]/picker");
      expect(blueprintOptionalComponentDiagnosticV1(record, pair, some)).toBe(pair);
      const title = named("titleField", "Blueprint parameter titleField: Template fill list");
      expect(blueprintOptionalComponentDiagnosticV1(record, title, none)).toBe(title);
      // A fill refusal no parameter named keeps its slot address.
      const unnamed = named("picker", "Template fill picker is not listed");
      expect(blueprintOptionalComponentDiagnosticV1(record, unnamed, none)).toBe(unnamed);
    });

    it("says it is optional for a component parameter with no paired one", () => {
      const { pickerField: _paired, ...params } = record.params;
      const single: LibraryBlueprintRecordV1 = { ...record, name: "Single", params };
      const row = named("picker", "Blueprint parameter picker: refused");
      expect(blueprintOptionalComponentDiagnosticV1(single, row, none).message).toBe(
        "Blueprint parameter picker: refused; no component in this project can be picker, and it is optional, so leave picker out",
      );
    });
  });

  it("filters the list by its enum and relationship fields in field order, a relationship by its stored key", () => {
    const result = expanded(blueprint("CRUD"), {
      collection: "tasks",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "project", type: "relationship", collection: "projects" },
        { name: "due", type: "date" },
        { name: "status", type: "enum", values: ["open", "done"] },
      ],
      titleField: "title",
    } as never);
    const list = result.parts.find((part) => part.part === "main")!.fills.list;
    if (list?.kind !== "child-template") throw new Error("no list");
    // The fill adds the enum's options and colors from the schema.
    expect(list.fills.filterFields).toEqual({
      kind: "literal",
      value: [
        { name: "projectId", label: "Project", kind: "relationship" },
        { name: "status", label: "Status", kind: "enum" },
      ],
    });
  });

  it("drops the Remove action with withRemove and the record page with withRecordPage, keeping the other keys", () => {
    const full = expanded(blueprint("CRUD"), CRM);
    const noRemove = expanded(blueprint("CRUD"), {
      ...(CRM as object),
      withRemove: false,
    } as never);
    const rows = noRemove.parts.find((part) => part.part === "main")!.fills.list;
    if (rows?.kind !== "child-template" || rows.fills.rowActions?.kind !== "child-list")
      throw new Error("no row actions");
    expect(rows.fills.rowActions.items.map((item: BlueprintRawChildV1) => item.template)).toEqual([
      "EditRecordAction",
    ]);
    expect(keys(noRemove).every((key) => keys(full).includes(key))).toBe(true);
    // The row's Remove and the record page's Remove.
    expect(keys(full).length - keys(noRemove).length).toBe(2);
    // Without the record page the list keeps its row actions.
    const noPage = expanded(blueprint("CRUD"), {
      ...(CRM as object),
      withRecordPage: false,
    } as never);
    expect(noPage.parts.map(({ part }) => part)).toEqual(["collection", "main"]);
    const bare = noPage.parts.find((part) => part.part === "main")!.fills.list;
    if (bare?.kind !== "child-template" || bare.fills.rowActions?.kind !== "child-list")
      throw new Error("no row actions");
    expect(bare.fills.rowActions.items.map((item: BlueprintRawChildV1) => item.template)).toEqual([
      "EditRecordAction",
      "RemoveRecordAction",
    ]);
  });

  it("computes columns: the title first, then declaration order, stored keys, readable headers, relationships by stored key, no id or join", () => {
    const columns = (fields: Record<string, unknown>, titleField: string) => {
      const list = expanded(blueprint("CRUD"), {
        collection: "tasks",
        fields: fieldList(fields as Record<string, object>),
        titleField,
      } as never).parts.find((part) => part.part === "main")!.fills.list;
      if (list?.kind !== "child-template") throw new Error("no list child");
      return list.fills.columns;
    };
    const fields = {
      notes: { type: "text" },
      owner: { type: "relationship", collection: "people" },
      dueDate: { type: "date" },
      title: { type: "text", required: true },
      done: { type: "boolean" },
      tags: { type: "join", collection: "tags", on: "task" },
    };
    // A relationship column is keyed by its stored key and headed by its field name.
    expect(columns(fields, "title")).toEqual({
      kind: "literal",
      value: [
        { key: "title", header: "Title" },
        { key: "notes", header: "Notes" },
        { key: "ownerId", header: "Owner" },
        { key: "dueDate", header: "Due date" },
        { key: "done", header: "Done" },
      ],
    });
    expect(columns(fields, "dueDate")).toEqual({
      kind: "literal",
      value: [
        { key: "dueDate", header: "Due date" },
        { key: "notes", header: "Notes" },
        { key: "ownerId", header: "Owner" },
        { key: "title", header: "Title" },
        { key: "done", header: "Done" },
      ],
    });
  });

  it("orders columns by a borrowed collection's declaration, then fields only the value names", () => {
    const files = normalizeProjectModulesSync(
      [
        {
          path: "src/tasks.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Tasks = collection("tasks", { title: { type: "text" }, zeta: { type: "text" }, owner: { type: "relationship", collection: "tasks" }, alpha: { type: "number" } });\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    ).files;
    // Another order than the declaration's, plus a field the declaration does not have yet.
    const fields = {
      alpha: { type: "number" },
      mid: { type: "date" },
      owner: { type: "relationship", collection: "tasks" },
      title: { type: "text" },
      zeta: { type: "text" },
    };
    const result = expandBlueprintV1(
      blueprint("CRUD"),
      { collection: "tasks", fields: fieldList(fields), titleField: "title" } as never,
      tableOf,
      files,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostic));
    const list = result.parts.find((part) => part.part === "main")!.fills.list;
    if (list?.kind !== "child-template") throw new Error("no list child");
    expect(list.fills.columns).toEqual({
      kind: "literal",
      value: [
        { key: "title", header: "Title" },
        { key: "zeta", header: "Zeta" },
        { key: "ownerId", header: "Owner" },
        { key: "alpha", header: "Alpha" },
        { key: "mid", header: "Mid" },
      ],
    });
    // The declaration keeps its authored order, a relationship at its own position.
    expect(Object.keys(blueprintDeclaredCollectionV1(files, "tasks")!)).toEqual([
      "title",
      "zeta",
      "owner",
      "alpha",
    ]);
  });

  it("refuses a titleField outside its kinds with KST_BLUEPRINT_PARAM_INVALID, reading the fields value first, then the declared collection", () => {
    const fields = {
      name: { type: "text" },
      owner: { type: "relationship", collection: "people" },
      meta: { type: "json" },
    };
    const refused = (
      titleField: string,
      files: Parameters<typeof expandBlueprintV1>[3] = [],
      given: Record<string, object> = fields,
    ) =>
      blueprintFieldKindRefusalV1(
        blueprint("CRUD"),
        { collection: "contacts", fields: fieldList(given), titleField } as never,
        tableOf,
        files,
      );
    const kind = {
      code: "KST_BLUEPRINT_PARAM_INVALID",
      fault: "user",
      repair: {
        id: "supply-blueprint-param",
        params: { blueprint: "CRUD", param: "titleField", reason: "kind" },
      },
    };
    for (const titleField of ["ownerId", "meta", "id"])
      expect(refused(titleField)).toMatchObject(kind);
    expect(refused("ownerId")!.message).toBe(
      "Blueprint CRUD parameter titleField names ownerId, which is not a field of the contacts collection of kind " +
        "text, number, date, enum, boolean; fields of those kinds: name",
    );
    expect(refused("name")).toBeUndefined();
    // A field nothing declares is left to the slot it fills, which reads the candidate schema: an
    // earlier entry of the write may add it (KST_TEMPLATE_FILL_COMBINATION_UNLISTED at fill time,
    // its candidates narrowed by blueprintFieldCandidatesDiagnosticV1).
    expect(refused("missing")).toBeUndefined();
    // The row key id has no kind, and refuses.
    expect(refused("id")!.message).toMatch(/; fields of those kinds: name$/u);
    // So is a field whose type is no field type: the fill refuses the field, not the title naming it.
    expect(refused("name", [], { name: { type: "txt" } })).toBeUndefined();
    // A borrowed collection: a field the given fields leave out has its declared kind.
    const files = normalizeProjectModulesSync(
      [
        {
          path: "src/contacts.ts",
          source:
            'import { collection } from "karst/db";\n' +
            'export const Contacts = collection("contacts", { name: { type: "text" }, nickname: { type: "text" }, manager: { type: "relationship", collection: "contacts" } });\n',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    ).files;
    expect(refused("nickname", files)).toBeUndefined();
    expect(refused("managerId", files)).toMatchObject(kind);
    // The fields that fit come from the fields value, then the declaration's others.
    expect(refused("managerId", files)!.message).toMatch(
      /; fields of those kinds: name, nickname$/u,
    );
    // An assembly update that adds a field and makes it the title: the fields value names it before the declaration does.
    expect(
      refused("priority", files, { name: { type: "text" }, priority: { type: "text" } }),
    ).toBeUndefined();
    // Only values the request gives are checked; recorded ones are not checked again.
    expect(
      blueprintFieldKindRefusalV1(
        blueprint("CRUD"),
        { collection: "contacts", fields: fieldList(fields), titleField: "ownerId" } as never,
        tableOf,
        [],
        new Set(["withRemove"]),
      ),
    ).toBeUndefined();
    expect(
      blueprintFieldKindRefusalV1(
        blueprint("CRUD"),
        { collection: "contacts", fields: fieldList(fields), titleField: "ownerId" } as never,
        tableOf,
        [],
        new Set(["fields"]),
      ),
    ).toMatchObject(kind);
    // Expansion itself does not check kinds; without kinds a field parameter takes any field.
    expect(
      expandBlueprintV1(
        blueprint("CRUD"),
        { collection: "contacts", fields: fieldList(fields), titleField: "ownerId" } as never,
        tableOf,
        [],
      ).ok,
    ).toBe(true);
    expect(
      blueprintFieldKindRefusalV1(
        blueprint("MasterDetail"),
        { ...MASTER, titleField: "ownerId", presentation: "table", withRemove: true },
        tableOf,
        [],
      ),
    ).toBeUndefined();
  });

  it("refuses a create without fields or titleField with KST_BLUEPRINT_PARAM_INVALID", () => {
    for (const missing of ["fields", "titleField"]) {
      const params = Object.fromEntries(
        Object.entries(CRM as object).filter(([name]) => name !== missing),
      );
      const result = expandBlueprintV1(blueprint("CRUD"), params as never, tableOf, []);
      expect(result.ok ? undefined : result.diagnostic).toMatchObject({
        code: "KST_BLUEPRINT_PARAM_INVALID",
        repair: { params: { param: missing, reason: "missing" } },
      });
    }
  });
});

describe("blueprint reads", () => {
  it("addresses each parameter's first slot as template_read does and leaves slots of unvalued parameters unfilled", () => {
    const read = readBlueprintV1(blueprint("RecordPages"), { collection: "tasks" }, []);
    if (!read.ok) throw new Error(JSON.stringify(read.diagnostic));
    expect(read.params).toEqual({
      collection: "tasks",
      presentation: "table",
      withRecordPage: true,
    });
    // Part order, then depth first; a toggle that keeps a whole part feeds no slot.
    expect(Object.fromEntries(read.first)).toEqual({
      collection: { part: "main", address: "collection" },
      titleField: { part: "main", address: "list/titleField" },
      detailField: { part: "main", address: "list/detailField" },
      presentation: { part: "main", address: "list/presentation" },
    });
    expect(read.parts.map(({ part, template }) => [part, template])).toEqual([
      ["main", "CollectionPage"],
      ["record", "RecordPage"],
    ]);
    const list = read.parts[0]!.fills.list;
    if (list?.kind !== "child-template") throw new Error("no list child");
    expect(list.fills).not.toHaveProperty("titleField");
    expect(list.fills.presentation).toEqual({ kind: "literal", value: "table" });
    expect(read.parts[1]!.fed.get("collection")).toEqual(["collection"]);
    // A child-list item is addressed by its index; a `when` child is kept for the read.
    const master = readBlueprintV1(blueprint("MasterDetail"), { withRemove: false }, []);
    if (!master.ok) throw new Error(JSON.stringify(master.diagnostic));
    const rows = master.parts[0]!.fills.list;
    if (rows?.kind !== "child-template" || rows.fills.rowActions?.kind !== "child-list")
      throw new Error("no row actions");
    expect(rows.fills.rowActions.items.map((item) => item.template)).toEqual([
      "OpenRecordAction",
      "EditRecordAction",
      "RemoveRecordAction",
    ]);
    expect(master.parts[0]!.fills).not.toHaveProperty("collection");
    // Every template the parts name at any depth, an off `when` node included (the classifier's preference).
    expect([...master.templates].sort()).toEqual([
      "CreateRecordAction",
      "EditRecordAction",
      "OpenRecordAction",
      "RecordDetail",
      "RecordList",
      "RemoveRecordAction",
      "Selection",
    ]);
    expect(readBlueprintV1(blueprint("MasterDetail"), { presentation: "grid" }, [])).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_BLUEPRINT_PARAM_INVALID",
        repair: { params: { param: "presentation", reason: "kind" } },
      },
    });
  });

  it("leaves computed columns unfilled until fields and titleField have values and keeps fields' first slot at the Collection part", () => {
    const fields = fieldList({ name: { type: "text" }, email: { type: "text" } });
    const columnsOf = (params: Record<string, unknown>) => {
      const read = readBlueprintV1(blueprint("CRUD"), params as never, []);
      if (!read.ok) throw new Error(JSON.stringify(read.diagnostic));
      const list = read.parts.find((part) => part.part === "main")!.fills.list;
      if (list?.kind !== "child-template") throw new Error("no list child");
      return { read, columns: list.fills.columns };
    };
    for (const params of [
      { collection: "contacts" },
      { collection: "contacts", fields },
      { collection: "contacts", titleField: "name" },
    ]) {
      expect(columnsOf(params).columns).toBeUndefined();
    }
    const { read, columns } = columnsOf({ collection: "contacts", fields, titleField: "name" });
    expect(columns).toEqual({
      kind: "literal",
      value: [
        { key: "name", header: "Name" },
        { key: "email", header: "Email" },
      ],
    });
    expect(read.first.get("fields")).toEqual({ part: "collection", address: "fields" });
    expect(read.first.get("titleField")).toEqual({ part: "main", address: "list/titleField" });
    expect(read.parts.find((part) => part.part === "main")!.fed.get("list/columns")).toEqual([
      "fields",
      "titleField",
    ]);
  });

  it("does not count a collection title fill as titleField's first slot, whatever the part order", () => {
    const record = blueprint("CRUD");
    const { collection, ...others } = record.parts;
    for (const parts of [record.parts, { collection: collection!, ...others }]) {
      const read = readBlueprintV1(
        { ...record, parts },
        { collection: "contacts", fields: [{ name: "name", type: "text" }], titleField: "name" },
        [],
      );
      if (!read.ok) throw new Error(JSON.stringify(read.diagnostic));
      expect(Object.keys(parts)[0]).toBe(parts === record.parts ? "main" : "collection");
      expect(read.first.get("titleField")).toEqual({ part: "main", address: "list/titleField" });
      expect(read.parts.find((part) => part.part === "collection")!.fed.get("title")).toEqual([
        "titleField",
      ]);
    }
  });
});

describe("Dashboard", () => {
  const BASE = { collection: "tickets", titleField: "title" };
  const COUNTS = [
    { label: "Open", where: { status: { equals: "open" } } },
    { label: "All tickets" },
  ];
  const page = (params: Record<string, unknown>) => {
    const result = expandBlueprintV1(blueprint("Dashboard"), params as never, tableOf, []);
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostic));
    expect(
      result.parts.map(({ part, template, placement }) => [part, template, placement]),
    ).toEqual([["main", "DashboardPage", "route"]]);
    return result.parts[0]!.fills;
  };
  const child = (fill: unknown) => {
    if ((fill as { kind?: string } | undefined)?.kind !== "child-template")
      throw new Error("no child");
    return fill as BlueprintRawChildV1;
  };
  const templates = (fill: unknown) =>
    (fill as { items: readonly BlueprintRawChildV1[] }).items.map((item) => item.template);

  it("defaults to New in the head and ten records by title, A to Z, with Edit, and no cards or chart", () => {
    const fills = page(BASE);
    expect(fills.counts).toBeUndefined();
    expect(fills.chart).toBeUndefined();
    expect(fills.chartField).toBeUndefined();
    expect(templates(fills.actions)).toEqual(["CreateRecordAction"]);
    const list = child(fills.list);
    expect(list.template).toBe("RecordList");
    expect(list.fills).toMatchObject({
      titleField: { kind: "field-path", path: ["title"] },
      limit: { kind: "literal", value: 10 },
      presentation: { kind: "literal", value: "table" },
      pathname: { kind: "scope-binding", name: "pathname" },
    });
    // Without listSortField, listDescending's default does not reverse the titles.
    expect(list.fills.sortField).toBeUndefined();
    expect(list.fills.sortDescending).toBeUndefined();
    expect(templates(list.fills.rowActions)).toEqual(["EditRecordAction"]);
  });

  it("keeps the chart while chartField has a value and passes counts, filters and columns as literals", () => {
    const columns = [
      { key: "title", header: "Title" },
      { key: "status", header: "Status" },
    ];
    const fills = page({
      ...BASE,
      counts: COUNTS,
      chartField: "priority",
      chartWhere: { status: { equals: "open" } },
      chartTitle: "Open tickets by priority",
      listSortField: "createdAt",
      listColumns: columns,
      listTitle: "Latest tickets",
      chartValueLabels: true,
    });
    expect(fills.counts).toEqual({ kind: "literal", value: COUNTS });
    expect(fills.chartField).toEqual({ kind: "field-path", path: ["priority"] });
    expect(fills.chartTitle).toEqual({ kind: "literal", value: "Open tickets by priority" });
    const chart = child(fills.chart);
    expect(chart.template).toBe("CollectionChart");
    expect(chart.fills).toEqual({
      groupField: { kind: "field-path", path: ["priority"] },
      kind: { kind: "literal", value: "bar" },
      where: { kind: "literal", value: { status: { equals: "open" } } },
      valueLabels: { kind: "literal", value: true },
      label: { kind: "literal", value: "Count" },
    });
    // Off by default.
    expect(child(page({ ...BASE, chartField: "priority" }).chart).fills.valueLabels).toEqual({
      kind: "literal",
      value: false,
    });
    const list = child(fills.list);
    expect(list.fills.sortField).toEqual({ kind: "field-path", path: ["createdAt"] });
    expect(list.fills.sortDescending).toEqual({ kind: "literal", value: true });
    expect(list.fills.columns).toEqual({ kind: "literal", value: columns });
    const ascending = child(
      page({ ...BASE, listSortField: "createdAt", listDescending: false }).list,
    );
    expect(ascending.fills.sortDescending).toEqual({ kind: "literal", value: false });
    expect(fills.listTitle).toEqual({ kind: "literal", value: "Latest tickets" });
  });

  it("leaves out New, Edit and the list while their toggles are off", () => {
    const fills = page({ ...BASE, withCreate: false, withEdit: false });
    expect(templates(fills.actions)).toEqual([]);
    expect(templates(child(fills.list).fills.rowActions)).toEqual([]);
    expect(page({ ...BASE, withList: false }).list).toBeUndefined();
  });

  it("takes null as not given: an optional parameter unset, a defaulted one at its default", () => {
    const fills = page({ ...BASE, chartField: null, counts: null, listLimit: null });
    expect(fills.chart).toBeUndefined();
    expect(fills.counts).toBeUndefined();
    expect(child(fills.list).fills.limit).toEqual({ kind: "literal", value: 10 });
  });

  it("refuses a json parameter that is not an object or a list", () => {
    const result = expandBlueprintV1(
      blueprint("Dashboard"),
      { ...BASE, counts: "open tickets" },
      tableOf,
      [],
    );
    expect(result).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_BLUEPRINT_PARAM_INVALID",
        repair: { params: { blueprint: "Dashboard", param: "counts", reason: "kind" } },
      },
    });
    expect(result.ok === false && result.diagnostic.message).toContain("a JSON object or list");
  });
});

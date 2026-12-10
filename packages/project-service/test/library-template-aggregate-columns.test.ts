import { describe, expect, test } from "vitest";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import type { TemplateFillValue, TemplateSlotTable } from "@karst/nf-transform";
import type { JsonValue } from "@karst/nf-core";
import {
  libraryTemplateFillsV1,
  libraryTemplateIdentityV1,
  libraryTemplateSourceV1,
  loadLibraryTemplatesV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates.js";

const loaded = loadLibraryTemplatesV1(libraryTemplateRecords());
const literal = (value: JsonValue): TemplateFillValue => ({ kind: "literal", value });
const schema: LibraryTemplateSourceFactsV1 = {
  generation: "aggregate-columns",
  routeLinks: [],
  collections: {
    customers: {
      key: "customers",
      descriptors: {
        name: { type: "text", required: true },
        email: { type: "text", required: false },
        account: { type: "relationship", collection: "accounts", required: false },
        notes: { type: "join", collection: "notes", hasMany: true },
      },
    },
    accounts: { key: "accounts", descriptors: { name: { type: "text", required: true } } },
    orders: {
      key: "orders",
      descriptors: {
        description: { type: "text", required: true },
        total: { type: "number", required: true },
        placedAt: { type: "date", required: false },
        paid: { type: "boolean", required: false },
        status: { type: "enum", values: ["open", "paid", "shipped"], required: true },
        customer: { type: "relationship", collection: "customers", required: true },
        referrer: { type: "relationship", collection: "customers", required: false },
      },
    },
    notes: {
      key: "notes",
      descriptors: {
        body: { type: "text", required: true },
        customer: { type: "relationship", collection: "customers", required: true },
      },
    },
  },
} as LibraryTemplateSourceFactsV1;

const table = loaded.templates.get("RecordList")!.table as TemplateSlotTable;
const slotOf = (id: string) => table.slots.find((row) => row.id === id)!;
const fills = (columns?: JsonValue): Record<string, TemplateFillValue> => ({
  collection: literal("customers"),
  ...(columns === undefined ? {} : { aggregateColumns: literal(columns) }),
});
const source = (id: string, columns?: JsonValue) =>
  libraryTemplateSourceV1(table, slotOf(id), fills(columns), schema);
const PAID: { readonly [key: string]: JsonValue } = {
  key: "paidToDate",
  header: "Paid to date",
  relatedCollection: "orders",
  parentField: "customerId",
  aggregate: "sum",
  valueField: "total",
  where: { status: { equals: "paid" } },
};
/** The brief's column with `changes` applied. */
const paid = (changes: { readonly [key: string]: JsonValue | undefined }): JsonValue => [
  Object.fromEntries(
    Object.entries({ ...PAID, ...changes }).filter(([, value]) => value !== undefined),
  ) as JsonValue,
];

describe("RecordList aggregateColumns slot", () => {
  test("is an optional slot over the collection, for table and cards; the loader's rollups derive from it", () => {
    expect(slotOf("aggregateColumns")).toMatchObject({
      kind: "literal",
      from: "aggregate-columns",
      dependsOn: ["collection"],
      required: false,
    });
    expect(slotOf("aggregateColumns")).not.toHaveProperty("when");
    for (const id of ["aggregated", "rollups"])
      expect(slotOf(id)).toMatchObject({
        kind: "literal",
        dependsOn: ["collection"],
        required: false,
      });
    expect(source("aggregateColumns")).toEqual({ ok: true });
    expect(source("aggregateColumns", [PAID])).toEqual({ ok: true, fill: literal([PAID]) });
    // No columns: no rollups member in the loader.
    expect(source("aggregated")).toEqual({ ok: true, fill: literal(false) });
    expect(source("aggregated", [])).toEqual({ ok: true, fill: literal(false) });
    expect(source("rollups")).toEqual({ ok: true });
    expect(source("aggregated", [PAID])).toEqual({ ok: true, fill: literal(true) });
    expect(source("rollups", [PAID])).toEqual({
      ok: true,
      fill: literal({
        paidToDate: {
          from: "orders",
          on: "customerId",
          sum: "total",
          where: { status: { equals: "paid" } },
        },
      }),
    });
  });

  test("derives each aggregate's measure, count with no field", () => {
    const columns = [
      {
        key: "orderCount",
        header: "Orders",
        relatedCollection: "orders",
        parentField: "customerId",
        aggregate: "count",
      },
      { ...PAID, key: "average", aggregate: "average", where: undefined },
      { ...PAID, key: "firstOrder", aggregate: "min", valueField: "placedAt", where: undefined },
      { ...PAID, key: "referred", parentField: "referrerId", aggregate: "max", where: undefined },
      {
        key: "noteCount",
        header: "Notes",
        relatedCollection: "notes",
        parentField: "customerId",
        aggregate: "count",
      },
    ].map((column) =>
      Object.fromEntries(Object.entries(column).filter(([, value]) => value !== undefined)),
    ) as JsonValue[];
    expect(source("aggregateColumns", columns)).toEqual({ ok: true, fill: literal(columns) });
    expect(source("rollups", columns)).toEqual({
      ok: true,
      fill: literal({
        orderCount: { from: "orders", on: "customerId", count: true },
        average: { from: "orders", on: "customerId", average: "total" },
        firstOrder: { from: "orders", on: "customerId", min: "placedAt" },
        referred: { from: "orders", on: "referrerId", max: "total" },
        noteCount: { from: "notes", on: "customerId", count: true },
      }),
    });
  });

  test("latest and earliest show a field of one linked record, picked by a number or date orderField", () => {
    const columns: JsonValue[] = [
      {
        key: "lastStatus",
        header: "Last order",
        relatedCollection: "orders",
        parentField: "customerId",
        aggregate: "latest",
        valueField: "status",
        orderField: "placedAt",
        where: { paid: { equals: false } },
      },
      {
        key: "firstOrder",
        header: "First order",
        relatedCollection: "orders",
        parentField: "customerId",
        aggregate: "earliest",
        valueField: "description",
        orderField: "total",
      },
    ];
    expect(source("aggregateColumns", columns)).toEqual({ ok: true, fill: literal(columns) });
    // emptyText, the text an empty value shows (the tool-library trials, 2026-11-27), is the
    // view's: the rollup reads the same measure without it.
    const available = columns.map((column) => ({ ...(column as object), emptyText: "Available" }));
    expect(source("aggregateColumns", available)).toEqual({ ok: true, fill: literal(available) });
    expect(source("rollups", available)).toEqual(source("rollups", columns));
    expect(source("rollups", columns)).toEqual({
      ok: true,
      fill: literal({
        lastStatus: {
          from: "orders",
          on: "customerId",
          latest: "status",
          by: "placedAt",
          where: { paid: { equals: false } },
        },
        firstOrder: { from: "orders", on: "customerId", earliest: "description", by: "total" },
      }),
    });
  });

  test.each([
    ["not a list", PAID, "aggregateColumns", "a list of columns"],
    ["an unknown member", paid({ label: "x" }), ".0", "{ key, header"],
    ["an empty key", paid({ key: "" }), ".0.key", "a new name"],
    ["a stored field's key", paid({ key: "name" }), ".0.key", "accountId, email, id, name, notes"],
    ["a relationship's stored key", paid({ key: "accountId" }), ".0.key", "a new name"],
    ["a relationship's name", paid({ key: "account" }), ".0.key", "a new name"],
    ["a join's name", paid({ key: "notes" }), ".0.key", "a new name"],
    ["the id", paid({ key: "id" }), ".0.key", "a new name"],
    ["a leading underscore", paid({ key: "_rollups" }), ".0.key", "no leading _"],
    ["__proto__", paid({ key: "__proto__" }), ".0.key", "no leading _"],
    ["an empty header", paid({ header: " " }), ".0.header", "non-empty"],
    [
      "an unrelated collection",
      paid({ relatedCollection: "accounts" }),
      ".0.relatedCollection",
      "candidates: notes, orders",
    ],
    [
      "an unknown collection",
      paid({ relatedCollection: "order" }),
      ".0.relatedCollection",
      "candidates: notes, orders",
    ],
    [
      "a non-link parent field",
      paid({ parentField: "description" }),
      ".0.parentField",
      "candidates: customerId, referrerId",
    ],
    [
      "a relationship's name as parent field",
      paid({ parentField: "customer" }),
      ".0.parentField",
      "candidates: customerId, referrerId",
    ],
    ["an unknown aggregate", paid({ aggregate: "total" }), ".0.aggregate", "count, sum"],
    [
      "a missing value field",
      paid({ valueField: undefined }),
      ".0.valueField",
      "candidates: total",
    ],
    [
      "a text value field",
      paid({ valueField: "description" }),
      ".0.valueField",
      "candidates: total",
    ],
    ["a date sum", paid({ valueField: "placedAt" }), ".0.valueField", "number field"],
    [
      "a boolean min",
      paid({ aggregate: "min", valueField: "paid" }),
      ".0.valueField",
      "candidates: placedAt, total",
    ],
    [
      "a count with a value field",
      paid({ aggregate: "count" }),
      ".0.valueField",
      "count takes no valueField",
    ],
    [
      "a latest over a relationship value field",
      paid({ aggregate: "latest", valueField: "customerId", orderField: "placedAt" }),
      ".0.valueField",
      "latest takes valueField, a text, number, boolean, date or enum field of orders; candidates: description, paid, placedAt, status, total",
    ],
    [
      "a latest without an order field",
      paid({ aggregate: "latest", valueField: "status" }),
      ".0.orderField",
      "latest takes orderField, a number or date field of orders: the column shows valueField of the linked record with the greatest orderField; candidates: placedAt, total",
    ],
    [
      "an earliest ordered by a text field",
      paid({ aggregate: "earliest", valueField: "status", orderField: "description" }),
      ".0.orderField",
      "with the least orderField; candidates: placedAt, total",
    ],
    [
      "a sum with an order field",
      paid({ orderField: "placedAt" }),
      ".0.orderField",
      "only latest and earliest take orderField",
    ],
    [
      "a where on an unknown field",
      paid({ where: { state: { equals: "paid" } } }),
      ".0.where.state",
      "stored fields of orders",
    ],
    [
      "a where value outside the enum",
      paid({ where: { status: { equals: "done" } } }),
      ".0.where.status.equals",
      "status",
    ],
    // A relation path, to-one by its name, is not a stored field.
    [
      "a where across a relation",
      paid({ where: { customer: { name: { equals: "a" } } } }),
      ".0.where.customer",
      "customerId",
    ],
    [
      "a date comparison in where",
      paid({ where: { placedAt: { greater_than: 1 } } }),
      ".0.where.placedAt.greater_than",
      "placedAt",
    ],
    // Live-brief runs 20261127T181832856Z-08d49a and 20261127T202104610Z-6cf4c5,
    // default.volunteer-rota.1 frames 2044 and 3513: a date written out was refused with a list of
    // fields that included the date field, and the model dropped the where.
    [
      "a date written out in where",
      paid({ where: { placedAt: { greater_than_equal: "2026-11-27" } } }),
      ".0.where.placedAt.greater_than_equal",
      "placedAt takes { days: { from?, to? } } counted from today, such as { days: { from: 0 } } for today or later, or { months: { from?, to? } } counted from this month, such as { months: { from: 0, to: 0 } } for this month, one window per field",
    ],
    ["a blank emptyText", paid({ emptyText: " " }), ".0.emptyText", "emptyText is non-empty text"],
    ["a number emptyText", paid({ emptyText: 0 }), ".0.emptyText", "emptyText is non-empty text"],
  ])("refuses %s at its path, saying what fits", (_name, columns, path, reason) => {
    expect(source("aggregateColumns", columns)).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: path.startsWith(".") ? `aggregateColumns${path}` : path,
      reason: expect.stringContaining(reason),
      repair: { params: { upstream: { collection: "customers" } } },
    });
    // A refused list derives nothing: its own slot reports the refusal once.
    expect(source("aggregated", columns)).toEqual({ ok: true, fill: literal(false) });
  });

  // Live-brief run 20261127T131321246Z-ee94d6, templates-first.recipe-box.1 frames 1129 and 1227:
  // both entries were refused with the same shape text, which named neither the unknown member nor
  // the missing ones, and the model resent `field` in place of `key`.
  test("an entry with unknown members names them and the required members it lacks", () => {
    const detail = loaded.templates.get("RecordDetail")!.table as TemplateSlotTable;
    const refusal = (entry: JsonValue) =>
      libraryTemplateSourceV1(
        detail,
        detail.slots.find((row) => row.id === "aggregateFields")!,
        { collection: literal("customers"), aggregateFields: literal([entry]) },
        schema,
      );
    const shape =
      "An entry is { key, header, relatedCollection, parentField, aggregate, valueField?, orderField?, totalField?, where?, emptyText? }";
    expect(
      refusal({
        field: "recipeId",
        label: "Used in",
        aggregate: "count",
        relatedCollection: "orders",
      }),
    ).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: "aggregateFields.0",
      reason: `entry 0: remove field, label (not members of an entry); add key, header, parentField. ${shape}; members marked ? are optional. Check: the write saves.`,
    });
    expect(
      refusal({
        field: "recipeId",
        header: "Used in",
        relatedCollection: "orders",
        parentField: "customerId",
        aggregate: "count",
      }),
    ).toMatchObject({
      ok: false,
      slot: "aggregateFields.0",
      reason: `entry 0: remove field (not a member of an entry); add key. ${shape}; members marked ? are optional. Check: the write saves.`,
    });
    expect(refusal({ ...PAID, label: "x" })).toMatchObject({
      ok: false,
      slot: "aggregateFields.0",
      reason: `entry 0: remove label (not a member of an entry). ${shape}; members marked ? are optional. Check: the write saves.`,
    });
  });

  test("a related collection whose link is a plain field: the refusal names the field and the collection.field.add that adds a relationship", () => {
    const plain = (descriptors: object, others: object = {}) =>
      ({
        ...schema,
        collections: {
          customers: { key: "customers", descriptors: { name: { type: "text", required: true } } },
          orders: {
            key: "orders",
            descriptors: { total: { type: "number", required: true }, ...descriptors },
          },
          ...others,
        },
      }) as LibraryTemplateSourceFactsV1;
    const reason = (facts: LibraryTemplateSourceFactsV1, changes = {}) => {
      const refused = libraryTemplateSourceV1(
        table,
        slotOf("aggregateColumns"),
        fills(paid({ where: undefined, ...changes })),
        facts,
      );
      expect(refused).toMatchObject({ ok: false, slot: "aggregateColumns.0.relatedCollection" });
      return (refused as { reason: string }).reason;
    };
    const fix = (field: string, kind: string) =>
      `orders.${field} is ${kind} field, not a relationship, and cannot change type. In order: ` +
      '1. application_write the operation {"kind":"collection.field.add","collection":"orders","fields":[{"name":"customerLink","type":"relationship","collection":"customers"}]}. ' +
      `2. The orders rows already saved have no customerLinkId: for each customer they name, data_update orders where ${field} equals that customer's id or name, with data {"customerLinkId":"<that customer's id>"}. ` +
      '3. Resend this instance.update with parentField "customerLinkId".';
    // parentField names the plain field.
    expect(reason(plain({ customerId: { type: "text", required: true } }))).toBe(
      `no collection has a relationship to customers. ${fix("customerId", "a text")}`,
    );
    // Without a parentField that names one, a field named after the list's collection.
    expect(
      reason(plain({ customer: { type: "enum", values: ["a"], required: false } }), {
        parentField: "x",
      }),
    ).toBe(`no collection has a relationship to customers. ${fix("customer", "an enum")}`);
    // Another collection links to customers: the candidates, then the field to fix.
    const notes = {
      notes: {
        key: "notes",
        descriptors: { customer: { type: "relationship", collection: "customers" } },
      },
    };
    expect(reason(plain({ customerId: { type: "text", required: true } }, notes))).toBe(
      `candidates: notes. ${fix("customerId", "a text")}`,
    );
    // Nothing names a field to fix: today's text.
    expect(reason(plain({ owner: { type: "text", required: true } }))).toBe(
      "no collection has a relationship to customers",
    );
    expect(
      reason(plain({ customerId: { type: "text", required: true } }), {
        relatedCollection: "order",
      }),
    ).toBe("no collection has a relationship to customers");
    // A relationship to another collection is no plain field.
    expect(
      reason(plain({ customer: { type: "relationship", collection: "accounts" } }), {
        parentField: "customerId",
      }),
    ).toBe("no collection has a relationship to customers");
  });

  test("refuses a second column with the same key", () => {
    expect(source("aggregateColumns", [PAID, { ...PAID, header: "Again" }])).toMatchObject({
      ok: false,
      slot: "aggregateColumns.1.key",
    });
  });

  test("refuses a fill that is not a literal list", () => {
    const fill = { ...fills(), aggregateColumns: { kind: "field-path", path: ["name"] } };
    expect(
      libraryTemplateSourceV1(table, slotOf("aggregateColumns"), fill as never, schema),
    ).toMatchObject({
      ok: false,
      slot: "aggregateColumns",
      reason: expect.stringContaining("literal"),
    });
  });

  test("cards show aggregate columns as a table does, so the loader reads the rollups", () => {
    for (const presentation of ["cards", "table"]) {
      const filled = { ...fills([PAID]), presentation: literal(presentation) };
      expect(libraryTemplateSourceV1(table, slotOf("aggregated"), filled, schema)).toEqual({
        ok: true,
        fill: literal(true),
      });
    }
  });

  test("the whole fill completes the loader's rollups and replaces a supplied flag", () => {
    const identify = libraryTemplateIdentityV1(loaded);
    const filled = libraryTemplateFillsV1(
      table,
      {
        ...fills([PAID]),
        presentation: literal("table"),
        titleField: { kind: "field-path", path: ["name"] },
      },
      schema,
      identify,
    );
    expect(filled).toMatchObject({
      ok: true,
      fills: {
        aggregated: literal(true),
        rollups: literal({
          paidToDate: {
            from: "orders",
            on: "customerId",
            sum: "total",
            where: { status: { equals: "paid" } },
          },
        }),
      },
    });
    // A supplied value is replaced by the derived one.
    const supplied = libraryTemplateFillsV1(
      table,
      { ...fills(), aggregated: literal(true), presentation: literal("table") },
      schema,
      identify,
    );
    expect(supplied).toMatchObject({ ok: true, fills: { aggregated: literal(false) } });
  });

  test("a column key that is no stored field gives a latest entry over a linking collection under that key, unless an aggregate column cannot take the key", () => {
    const reason = (key: string) => {
      const refused = libraryTemplateSourceV1(
        table,
        slotOf("columns"),
        { collection: literal("customers"), columns: literal([{ key, header: "Last order" }]) },
        schema,
      );
      expect(refused).toMatchObject({ ok: false, slot: "columns.0.key" });
      return (refused as { reason: string }).reason;
    };
    expect(reason("lastOrder")).toContain(
      'such as {"key":"lastOrder","header":"Last order","relatedCollection":"orders","parentField":"customerId","aggregate":"latest","valueField":"description","orderField":"placedAt"}: it shows description of the orders record with the latest placedAt; set valueField to placedAt to show the placedAt itself.',
    );
    // A relationship's name is no stored field, and no aggregate column's key either.
    expect(reason("account")).not.toContain("such as");
    expect(reason("account")).toContain("add one to this template's aggregateColumns");
  });

  test("a column key that is no stored field gives a count entry when no linking collection has a date or number field", () => {
    const { orders: _orders, ...unordered } = schema.collections;
    const refused = libraryTemplateSourceV1(
      table,
      slotOf("columns"),
      {
        collection: literal("customers"),
        columns: literal([{ key: "noteCount", header: "Notes" }]),
      },
      { ...schema, collections: unordered },
    );
    expect(refused).toMatchObject({ ok: false, slot: "columns.0.key" });
    expect((refused as { reason: string }).reason).toContain(
      `such as {"key":"noteCount","header":"Notes","relatedCollection":"notes","parentField":"customerId","aggregate":"count"}: it counts each row's linked notes.`,
    );
  });
});

describe("an aggregate entry sent to a row-keys slot", () => {
  /** The reason a list of `collection` with `entry` in `slot` of `template` refuses with. */
  const reasonOf = (entry: JsonValue, collection = "customers", template = "RecordList") => {
    const of = loaded.templates.get(template)!.table as TemplateSlotTable;
    const slot = template === "RecordList" ? "columns" : "cardFields";
    const refused = libraryTemplateSourceV1(
      of,
      of.slots.find((row) => row.id === slot)!,
      { collection: literal(collection), [slot]: literal([entry]) },
      schema,
    );
    expect(refused).toMatchObject({ ok: false });
    return (refused as { reason: string }).reason;
  };
  // The sweep7 entry, members in the order the trial's refusal read them.
  const SENT = {
    aggregate: "sum",
    field: "total",
    header: "Paid to date",
    key: "paidToDate",
    kind: "aggregate",
    parentField: "customerId",
    relatedCollection: "orders",
  };

  test("with aggregate it says it is an aggregate column and prints the entry aggregateColumns takes", () => {
    expect(reasonOf(SENT)).toBe(
      'aggregate is not a property of an entry: an entry is { key, header }. This entry has aggregate, so it is an aggregate column, which goes in this template\'s aggregateColumns. Leave it out of columns and add it to aggregateColumns instead: {"key":"paidToDate","header":"Paid to date","relatedCollection":"orders","parentField":"customerId","aggregate":"sum","valueField":"total"}',
    );
  });

  test("members no reading fixes are named, not presented as ready to send", () => {
    // Two links from orders to customers: no one parentField; format is no member of a column.
    const { parentField: _parentField, ...unlinked } = SENT;
    expect(reasonOf({ ...unlinked, format: "money" })).toBe(
      'aggregate is not a property of an entry: an entry is { key, header }. This entry has aggregate, so it is an aggregate column, which goes in this template\'s aggregateColumns. Leave it out of columns and add it to aggregateColumns, an entry of { key, header, relatedCollection, parentField, aggregate, valueField?, orderField?, totalField?, where?, emptyText? }. From this entry, remove format, which no aggregate column has; add parentField: {"key":"paidToDate","header":"Paid to date","relatedCollection":"orders","aggregate":"sum","valueField":"total","format":"money"}',
    );
  });

  test("a lookup of a linked record's field, without aggregate, keeps the column-key reason", () => {
    const reason = reasonOf(
      { key: "customer", header: "Customer", relatedCollection: "customers", valueField: "name" },
      "orders",
    );
    expect(reason).not.toContain("aggregate column");
    expect(reason).toMatch(/^customer is not a stored field of orders; a column's key is one of /u);
  });

  test("a template without an aggregate-columns slot keeps the unknown-member reason", () => {
    expect(reasonOf(SENT, "customers", "RecordKanban")).toBe(
      "aggregate is not a property of an entry: an entry is { key, header }",
    );
  });
});

describe("remaining aggregate", () => {
  // A class's spots left: its capacity less the bookings that link to it.
  const classes = {
    generation: "remaining",
    routeLinks: [],
    collections: {
      classes: {
        key: "classes",
        descriptors: {
          name: { type: "text", required: true },
          capacity: { type: "number", required: false },
          startsAt: { type: "date", required: false },
        },
      },
      bookings: {
        key: "bookings",
        descriptors: {
          guest: { type: "text", required: true },
          seats: { type: "number", required: false },
          bookedAt: { type: "date", required: false },
          status: { type: "enum", values: ["held", "cancelled"], required: true },
          class: { type: "relationship", collection: "classes", required: true },
        },
      },
    },
  } as LibraryTemplateSourceFactsV1;
  const LEFT: { readonly [key: string]: JsonValue } = {
    key: "spotsLeft",
    header: "Spots left",
    relatedCollection: "bookings",
    parentField: "classId",
    aggregate: "remaining",
    totalField: "capacity",
  };
  const left = (changes: { readonly [key: string]: JsonValue | undefined }): JsonValue => [
    Object.fromEntries(
      Object.entries({ ...LEFT, ...changes }).filter(([, value]) => value !== undefined),
    ) as JsonValue,
  ];
  const at = (template: string, id: string, columns: JsonValue, slot = "aggregateColumns") => {
    const record = loaded.templates.get(template)!.table as TemplateSlotTable;
    return libraryTemplateSourceV1(
      record,
      record.slots.find((row) => row.id === id)!,
      { collection: literal("classes"), [slot]: literal(columns) },
      classes,
    );
  };

  // Every linked booking counts, also those a viewer's read rule hides: spots left is a capacity.
  test("reads the count of every linked record under its key", () => {
    expect(at("RecordList", "aggregateColumns", [LEFT])).toEqual({
      ok: true,
      fill: literal([LEFT]),
    });
    expect(at("RecordList", "rollups", [LEFT])).toEqual({
      ok: true,
      fill: literal({ spotsLeft: { from: "bookings", on: "classId", count: "all" } }),
    });
    const held = left({ where: { status: { equals: "held" } } });
    expect(at("RecordList", "rollups", held)).toEqual({
      ok: true,
      fill: literal({
        spotsLeft: {
          from: "bookings",
          on: "classId",
          count: "all",
          where: { status: { equals: "held" } },
        },
      }),
    });
  });

  test.each([
    ["no totalField", left({ totalField: undefined }), ".0.totalField", "candidates: capacity"],
    ["a text totalField", left({ totalField: "name" }), ".0.totalField", "candidates: capacity"],
    ["a date totalField", left({ totalField: "startsAt" }), ".0.totalField", "number field"],
    [
      "a totalField on a count",
      left({ aggregate: "count" }),
      ".0.totalField",
      "only remaining takes totalField",
    ],
    [
      "a valueField",
      left({ valueField: "seats" }),
      ".0.valueField",
      "remaining takes no valueField",
    ],
  ])("refuses %s at its path, saying what fits", (_name, columns, path, reason) => {
    expect(at("RecordList", "aggregateColumns", columns)).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
      slot: `aggregateColumns${path}`,
      reason: expect.stringContaining(reason),
    });
  });

  test("a record page shows the same entries as aggregateFields, read by its findById", () => {
    const detail = loaded.templates.get("RecordDetail")!.table as TemplateSlotTable;
    expect(detail.slots.find((row) => row.id === "aggregateFields")).toMatchObject({
      kind: "literal",
      from: "aggregate-columns",
      dependsOn: ["collection"],
      required: false,
    });
    expect(at("RecordDetail", "aggregateFields", [LEFT], "aggregateFields")).toEqual({
      ok: true,
      fill: literal([LEFT]),
    });
    expect(at("RecordDetail", "aggregated", [LEFT], "aggregateFields")).toEqual({
      ok: true,
      fill: literal(true),
    });
    expect(at("RecordDetail", "rollups", [LEFT], "aggregateFields")).toEqual({
      ok: true,
      fill: literal({ spotsLeft: { from: "bookings", on: "classId", count: "all" } }),
    });
    expect(
      at("RecordDetail", "aggregateFields", left({ totalField: "name" }), "aggregateFields"),
    ).toMatchObject({ ok: false, slot: "aggregateFields.0.totalField" });
  });
});

describe("a related link collection without the relationship the count needs", () => {
  const recipes = {
    ...schema,
    collections: {
      recipes: { key: "recipes", descriptors: { title: { type: "text", required: true } } },
      ingredients: { key: "ingredients", descriptors: { name: { type: "text", required: true } } },
      recipeIngredients: {
        key: "recipeIngredients",
        descriptors: {
          quantity: { type: "text", required: true },
          recipe: { type: "relationship", collection: "recipes", required: true },
        },
      },
    },
  } as LibraryTemplateSourceFactsV1;
  const detail = loaded.templates.get("RecordDetail")!.table as TemplateSlotTable;
  const reason = (
    collection: string,
    changes: { readonly [key: string]: JsonValue },
    facts = recipes,
  ) => {
    const refused = libraryTemplateSourceV1(
      detail,
      detail.slots.find((row) => row.id === "aggregateFields")!,
      {
        collection: literal(collection),
        aggregateFields: literal([
          { key: "recipeCount", header: "Recipe count", aggregate: "count", ...changes },
        ]),
      },
      facts,
    );
    expect(refused).toMatchObject({ ok: false, slot: "aggregateFields.0.relatedCollection" });
    return (refused as { reason: string }).reason;
  };

  // Live-brief run 20261127T181832856Z-08d49a, templates-first.recipe-box.1 frame 1297: the link
  // collection recipeIngredients linked only to recipes, and the count of its rows per ingredient
  // was refused with "no collection has a relationship to recipeIngredients" and no next write.
  test("a related link collection without the relationship the count needs: the refusal prints the collection.field.add that adds it", () => {
    const add =
      '{"kind":"collection.field.add","collection":"recipeIngredients","fields":[{"name":"ingredient","type":"relationship","collection":"ingredients"}]}';
    const rows =
      "2. For each saved recipeIngredients row whose ingredient you know (from the person's request or the row's own fields), data_update recipeIngredients where id equals that row's id, with data {\"ingredientId\":\"<that ingredient's id from data_find ingredients>\"}; leave the other rows empty. ";
    const check = 'Check: the instance.update\'s status is "saved".';
    // The trial's entry, on the link collection's own record page.
    expect(
      reason("recipeIngredients", {
        relatedCollection: "recipeIngredients",
        parentField: "ingredient",
      }),
    ).toBe(
      "no collection has a relationship to recipeIngredients. " +
        "This entry is on the recipeIngredients record page, but it counts recipeIngredients records per ingredients record: it belongs on the ingredients record page, and recipeIngredients needs a relationship to ingredients. In order: " +
        `1. application_write the operation ${add}. ${rows}` +
        '3. Send this entry with parentField "ingredientId" in an instance.update of the RecordDetail on the ingredients record page; when ingredients has no record page, create one first (template_read {"template":{"blueprint":"RecordPages"}}). ' +
        check,
    );
    // The same count on the ingredients record page.
    expect(
      reason("ingredients", { relatedCollection: "recipeIngredients", parentField: "recipeId" }),
    ).toBe(
      "no collection has a relationship to ingredients. " +
        "recipeIngredients has no relationship to ingredients. In order: " +
        `1. application_write the operation ${add}. ${rows}` +
        '3. Resend this instance.update with parentField "ingredientId". ' +
        check,
    );
    // A collection with no relationship at all is no link collection: today's text.
    expect(reason("ingredients", { relatedCollection: "recipes", parentField: "recipe" })).toBe(
      "no collection has a relationship to ingredients",
    );
    // The link collection already links to ingredients: the count goes on that page, not this one.
    const linked = {
      ...recipes,
      collections: {
        ...recipes.collections,
        recipeIngredients: {
          key: "recipeIngredients",
          descriptors: {
            ...recipes.collections.recipeIngredients!.descriptors,
            ingredient: { type: "relationship", collection: "ingredients", required: true },
          },
        },
      },
    } as LibraryTemplateSourceFactsV1;
    // templates-first.recipe-box (20261128T091517438Z-ef10bb) @2373 and @2528: the count of the
    // link rows per ingredient, sent on the link collection's own record page, was refused with
    // "no collection has a relationship to recipeIngredients" and no next write.
    // The lead "no collection has a relationship to …" is left out: the entry belongs elsewhere.
    const elsewhere =
      "This entry is on the recipeIngredients record page, but it counts recipeIngredients records per ingredients record: it belongs on the ingredients record page, since recipeIngredients links to ingredients by ingredientId. " +
      'Send this entry, with parentField "ingredientId", in aggregateFields of the RecordDetail on the ingredients record page, after the entries it has; when ingredients has no record page, create one first (template_read {"template":{"blueprint":"RecordPages"}}). ' +
      check;
    for (const parentField of ["ingredientId", "ingredient"])
      expect(
        reason(
          "recipeIngredients",
          { relatedCollection: "recipeIngredients", parentField },
          linked,
        ),
      ).toBe(elsewhere);
    // The refusal's params name the page the entry belongs on, for a project write to name its instance.
    const refused = libraryTemplateSourceV1(
      detail,
      detail.slots.find((row) => row.id === "aggregateFields")!,
      {
        collection: literal("recipeIngredients"),
        aggregateFields: literal([
          {
            key: "recipeCount",
            header: "Recipe count",
            aggregate: "count",
            relatedCollection: "recipeIngredients",
            parentField: "ingredient",
          },
        ]),
      },
      linked,
    ) as { repair: { params: Record<string, unknown> } };
    expect(refused.repair.params).toEqual({
      slot: "aggregateFields.0.relatedCollection",
      upstream: { collection: "recipeIngredients" },
      belongsOn: { collection: "ingredients", parentField: "ingredientId" },
    });
    // A parentField naming no relationship of the link collection keeps today's text.
    expect(
      reason(
        "recipeIngredients",
        { relatedCollection: "recipeIngredients", parentField: "quantity" },
        linked,
      ),
    ).toBe("no collection has a relationship to recipeIngredients");
  });

  test("the other cases: a plain field on the link collection's own page, a parentField naming the other side, and a list", () => {
    const facts = (descriptors: object) =>
      ({
        ...recipes,
        collections: {
          ...recipes.collections,
          recipeIngredients: { key: "recipeIngredients", descriptors },
        },
      }) as LibraryTemplateSourceFactsV1;
    const field = (text: string) =>
      JSON.parse(text.slice(text.indexOf('{"kind"'), text.indexOf("}]}") + 3)).fields[0];
    // A text ingredientId on the link collection's own page: the link is ingredientLink to
    // ingredients, never one back to the link collection.
    const plain = reason(
      "recipeIngredients",
      { relatedCollection: "recipeIngredients", parentField: "ingredientId" },
      facts({
        recipe: { type: "relationship", collection: "recipes", required: true },
        ingredientId: { type: "text", required: true },
      }),
    );
    expect(field(plain)).toEqual({
      name: "ingredientLink",
      type: "relationship",
      collection: "ingredients",
    });
    expect(plain).toContain('3. Send this entry with parentField "ingredientLinkId"');
    // On the ingredients page, recipeId names the other side: the link is named after ingredients.
    expect(
      field(
        reason(
          "ingredients",
          { relatedCollection: "recipeIngredients", parentField: "recipeId" },
          facts({ recipeLink: { type: "relationship", collection: "recipes", required: true } }),
        ),
      ),
    ).toEqual({ name: "ingredient", type: "relationship", collection: "ingredients" });
    // A free parentField that names no collection names the link.
    expect(
      field(
        reason("ingredients", {
          relatedCollection: "recipeIngredients",
          parentField: "usedIngredientId",
        }),
      ),
    ).toEqual({ name: "usedIngredient", type: "relationship", collection: "ingredients" });
    // A RecordList's entry names a list.
    const list = loaded.templates.get("RecordList")!.table as TemplateSlotTable;
    const listed = libraryTemplateSourceV1(
      list,
      list.slots.find((row) => row.id === "aggregateColumns")!,
      {
        collection: literal("recipeIngredients"),
        aggregateColumns: literal([
          {
            key: "recipeCount",
            header: "Recipe count",
            aggregate: "count",
            relatedCollection: "recipeIngredients",
            parentField: "ingredient",
          },
        ]),
      },
      recipes,
    ) as { reason: string };
    expect(listed.reason).toContain(
      "This entry is on the recipeIngredients list, but it counts recipeIngredients records per ingredients record: it belongs on the ingredients list,",
    );
    expect(listed.reason).toContain(
      "in an instance.update of the RecordList on the ingredients list; when ingredients has no list, create one first",
    );
  });
});

// Live-brief runs 20261127T181832856Z-08d49a and 20261127T202104610Z-6cf4c5: entries named header
// `label` and parentField `relationField`, or left the key out or gave a field's name, and each was
// refused once before the model resent the members it meant (KST_APPLICATION_WRITE_REWRITTEN).
describe("an aggregate entry's one reading", () => {
  const rewrite = (columns: JsonValue) => {
    const refused = source("aggregateColumns", columns) as {
      readonly repair?: { readonly params?: { readonly rewrite?: unknown } };
    };
    return refused.repair?.params?.rewrite as
      | {
          readonly sent: JsonValue;
          readonly applied: JsonValue;
          readonly rule: string;
          readonly text: string;
        }
      | undefined;
  };
  const count = { aggregate: "count", relatedCollection: "notes" };

  test("other names of members, a left-out parentField with one link and a left-out key read as the entry", () => {
    // 6cf4c5 ask-first.volunteer-rota.1 frame 1838, on this schema.
    const sent = [{ ...count, relationField: "customerId", label: "Notes count" }];
    const read = { ...count, parentField: "customerId", header: "Notes count", key: "notesCount" };
    expect(rewrite(sent)).toEqual({
      rule: "aggregate-entry",
      sent: literal(sent),
      applied: literal([read]),
      text: "aggregateColumns entry 0: label renamed to header, relationField renamed to parentField, key set to notesCount, from the header",
    });
    expect(source("aggregateColumns", [read])).toEqual({ ok: true, fill: literal([read]) });
    // 08d49a templates-first.volunteer-rota.1 frame 2133: no key; collection names relatedCollection.
    expect(rewrite([{ collection: "notes", aggregate: "count", header: "Notes" }])).toMatchObject({
      applied: literal([
        {
          relatedCollection: "notes",
          aggregate: "count",
          header: "Notes",
          parentField: "customerId",
          key: "notes2",
        },
      ]),
      // customers' join field notes holds the header's key.
      text: "aggregateColumns entry 0: collection renamed to relatedCollection, parentField set to customerId (the one link from notes to customers), key set to notes2, from the header",
    });
  });

  // Sweep6 20261128T131436991Z-3d32ef ask-first.customers-orders.1 frames 1585 and 1701, and sweep5
  // 20261128T091517438Z-ef10bb templates-first.customers-orders.1 frames 1362 and 1515: each
  // misnamed member was refused one write at a time.
  test("field as valueField, total as sum, and relationField read in one write", () => {
    const sent = [
      {
        header: "Paid to date",
        aggregate: "total",
        relatedCollection: "orders",
        relationField: "customerId",
        field: "total",
        where: { status: { equals: "paid" } },
      },
    ];
    expect(rewrite(sent)).toEqual({
      rule: "aggregate-entry",
      sent: literal(sent),
      applied: literal([PAID]),
      text: 'aggregateColumns entry 0: relationField renamed to parentField, field renamed to valueField, aggregate "total" set to sum, key set to paidToDate, from the header',
    });
    expect(source("aggregateColumns", [PAID])).toEqual({ ok: true, fill: literal([PAID]) });
    // A total with no valueField may be a count: it refuses as sent.
    expect(rewrite(paid({ aggregate: "total", valueField: undefined }))).toBeUndefined();
    // field names no field of the linked records: no reading.
    expect(rewrite(paid({ valueField: undefined, field: "amount" }))).toBeUndefined();
    // field beside a valueField: two values for one member.
    expect(rewrite(paid({ field: "total" }))).toBeUndefined();
  });

  // Sweep5 20261128T091517438Z-ef10bb default.tool-library.1 frames 1726 and 2823: `field` named the
  // linked collection, and latest had no orderField where one date field fits.
  test("field naming the linked collection and latest's one orderField read as the entry", () => {
    const dated = {
      ...schema,
      collections: {
        ...schema.collections,
        notes: {
          key: "notes",
          descriptors: {
            ...schema.collections.notes!.descriptors,
            writtenAt: { type: "date", required: false },
          },
        },
      },
    } as LibraryTemplateSourceFactsV1;
    const sent = [{ field: "notes", label: "Last note", aggregate: "latest", valueField: "body" }];
    const refused = libraryTemplateSourceV1(
      table,
      slotOf("aggregateColumns"),
      fills(sent),
      dated,
    ) as { readonly repair?: { readonly params?: { readonly rewrite?: unknown } } };
    const read = {
      relatedCollection: "notes",
      header: "Last note",
      aggregate: "latest",
      valueField: "body",
      parentField: "customerId",
      orderField: "writtenAt",
      key: "lastNote",
    };
    expect(refused.repair?.params?.rewrite).toEqual({
      rule: "aggregate-entry",
      sent: literal(sent),
      applied: literal([read]),
      text: "aggregateColumns entry 0: label renamed to header, field renamed to relatedCollection, orderField set to writtenAt (the one date field of notes), parentField set to customerId (the one link from notes to customers), key set to lastNote, from the header",
    });
    expect(
      libraryTemplateSourceV1(table, slotOf("aggregateColumns"), fills([read]), dated),
    ).toEqual({ ok: true, fill: literal([read]) });
    // orders has a number and a date field (total, placedAt): a number can be a time order too
    // (a sequence, a year), so orderField stays left out.
    expect(
      rewrite(paid({ key: "last", aggregate: "latest", valueField: "status", where: undefined })),
    ).toBeUndefined();
    // A lone stamped createdAt is the order.
    const stamped = {
      ...schema,
      collections: {
        ...schema.collections,
        notes: {
          key: "notes",
          descriptors: {
            ...schema.collections.notes!.descriptors,
            createdAt: { type: "date", required: false, stampWhen: "create" },
          },
        },
      },
    } as LibraryTemplateSourceFactsV1;
    expect(
      JSON.stringify(
        (
          libraryTemplateSourceV1(table, slotOf("aggregateColumns"), fills(sent), stamped) as {
            readonly repair?: { readonly params?: { readonly rewrite?: unknown } };
          }
        ).repair?.params?.rewrite,
      ),
    ).toContain("orderField set to createdAt (the one date field of notes)");
    // A lone number field is no order: latest by a total is not the latest note.
    const scored = {
      ...schema,
      collections: {
        ...schema.collections,
        notes: {
          key: "notes",
          descriptors: {
            ...schema.collections.notes!.descriptors,
            score: { type: "number", required: false },
          },
        },
      },
    } as LibraryTemplateSourceFactsV1;
    const unordered = libraryTemplateSourceV1(
      table,
      slotOf("aggregateColumns"),
      fills(sent),
      scored,
    ) as {
      readonly ok?: boolean;
      readonly repair?: { readonly params?: { readonly rewrite?: unknown } };
    };
    expect(unordered.ok).not.toBe(true);
    expect(JSON.stringify(unordered.repair?.params?.rewrite ?? null)).not.toContain("orderField");
  });

  test("a taken key reads as its header, numbered past a field and another entry's key", () => {
    // 6cf4c5 ask-first.volunteer-rota.1 frame 1953: key "id".
    const entry = { ...count, parentField: "customerId", header: "Name" };
    expect(
      rewrite([
        { ...entry, key: "id" },
        { ...entry, header: "Other", key: "name2" },
      ]),
    ).toMatchObject({
      applied: literal([
        { ...entry, key: "name3" },
        { ...entry, header: "Other", key: "name2" },
      ]),
      text: 'aggregateColumns entry 0: key "id" is taken; key set to name3, from the header',
    });
    // Two different entries with one key: the second takes its header's.
    expect(
      rewrite([
        { ...entry, key: "count", header: "Count" },
        { ...entry, key: "count", header: "Note count" },
      ]),
    ).toMatchObject({
      applied: literal([
        { ...entry, key: "count", header: "Count" },
        { ...entry, key: "noteCount", header: "Note count" },
      ]),
    });
    // The same entry twice is a repeat, not a second column: it refuses as sent.
    expect(
      rewrite([
        { ...entry, key: "count", header: "Count" },
        { ...entry, header: "Count", key: "count" },
      ]),
    ).toBeUndefined();
    // Whatever the key, or none: two entries alike apart from it repeat one column.
    expect(
      rewrite([
        { ...entry, key: "id" },
        { ...entry, key: "id" },
      ]),
    ).toBeUndefined();
    expect(
      rewrite([
        { ...count, header: "Notes" },
        { ...count, header: "Notes" },
      ]),
    ).toBeUndefined();
    expect(rewrite([{ ...entry, key: "_x", header: "Name" }])).toMatchObject({
      text: 'aggregateColumns entry 0: key "_x" is not a valid key (no leading _, not empty); key set to name2, from the header',
    });
  });

  test("two readings, another member, or a header without a letter keep the refusal as sent", () => {
    // Both names of parentField, or both header and label: no single reading.
    expect(
      rewrite([
        {
          ...count,
          key: "n",
          header: "N",
          relationField: "customerId",
          relationshipField: "customerId",
        },
      ]),
    ).toBeUndefined();
    expect(
      rewrite([{ ...count, key: "n", header: "N", label: "M", parentField: "customerId" }]),
    ).toBeUndefined();
    // orders links to customers twice: parentField stays left out.
    expect(
      rewrite([{ key: "o", header: "O", aggregate: "count", relatedCollection: "orders" }]),
    ).toBeUndefined();
    // 6cf4c5 templates-first.volunteer-rota.1 frame 3116: `name` is no member, so only label reads.
    expect(rewrite([{ name: "notes", aggregate: "count", label: "Notes" }])).toEqual({
      rule: "aggregate-entry",
      sent: literal([{ name: "notes", aggregate: "count", label: "Notes" }]),
      applied: literal([{ name: "notes", aggregate: "count", header: "Notes" }]),
      text: "aggregateColumns entry 0: label renamed to header",
    });
    expect(rewrite([{ ...count, parentField: "customerId", header: "42" }])).toBeUndefined();
    // `collection` naming the list's own collection may mean the list.
    expect(
      rewrite([{ key: "c", header: "C", aggregate: "count", collection: "customers" }]),
    ).toBeUndefined();
    // Entry 0 refuses for a member no reading changes: entry 1's reading does not count.
    expect(
      rewrite([
        { ...count, key: "a", header: "A", parentField: "customerId", aggregate: "median" },
        { ...count, key: "b", label: "B", parentField: "customerId" },
      ]),
    ).toBeUndefined();
  });
});

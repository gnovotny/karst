/**
 * A data tool's relationship named by its relation name (`customer`) where its stored key
 * (`customerId`) belongs: taken as the stored key only where that is the one reading, else left
 * for the operation, whose refusal names the stored key.
 */
import { captureCollectionOperation } from "../../db/src/collection-runtime.js";
import type { EntityStatement } from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import { projectRowsBinding } from "../../app-host/src/project-rows.js";
import { createRowsByStoredKey, updateByStoredKey } from "../src/data-relation-keys.js";

const S = { type: { kind: "string" } } as const;
const relationship = (target: string, sourceField: string, required = true) =>
  ({
    kind: "relationship",
    target,
    sourceField,
    targetField: "id",
    required,
    unique: false,
  }) as const;

const CUSTOMERS: EntityStatement = {
  stmt: "entity",
  name: "customers",
  // `equals` is a field here, so `{equals: v}` under `customer` reads as a filter on it.
  fields: { name: S, equals: { ...S, optional: true } },
  relations: {
    orders: {
      kind: "join",
      target: "orders",
      on: "customer",
      sourceField: "id",
      targetField: "customerId",
      hasMany: true,
    },
    // A to-one join stores nothing on this side either.
    profile: {
      kind: "join",
      target: "profiles",
      on: "customer",
      sourceField: "id",
      targetField: "customerId",
      hasMany: false,
    },
  },
};
const PROFILES: EntityStatement = {
  stmt: "entity",
  name: "profiles",
  fields: {
    customerId: { type: { kind: "reference", entity: "customers" }, unique: true },
    bio: S,
  },
  relations: { customer: { ...relationship("customers", "customerId"), unique: true } },
};
const ORDERS: EntityStatement = {
  stmt: "entity",
  name: "orders",
  fields: {
    customerId: { type: { kind: "reference", entity: "customers" } },
    toolId: { type: { kind: "reference", entity: "tools" }, optional: true },
    description: S,
  },
  relations: {
    customer: relationship("customers", "customerId"),
    tool: relationship("tools", "toolId", false),
  },
};
const TOOLS: EntityStatement = { stmt: "entity", name: "tools", fields: { name: S } };
const binding = projectRowsBinding([CUSTOMERS, ORDERS, TOOLS, PROFILES], undefined);
const PRIYA = "00000000-0000-4000-8000-000000000001";
const ELLIOT = "00000000-0000-4000-8000-000000000002";

describe("a relation name sent for its stored key", () => {
  it("is taken as the stored key in data_create rows, in place, once per name", () => {
    // The trial's input (customers-orders): `customer` for `customerId`.
    const rows = [
      { customer: PRIYA, description: "Stoneware dinner set", tool: null },
      { customer: ELLIOT, description: "Tea set" },
    ];
    const taken = createRowsByStoredKey(binding, "orders", rows);
    expect(taken.rows).toEqual([
      { customerId: PRIYA, description: "Stoneware dinner set", toolId: null },
      { customerId: ELLIOT, description: "Tea set" },
    ]);
    expect(Object.keys(taken.rows[0]!)).toEqual(["customerId", "description", "toolId"]);
    expect(taken.keys).toEqual([
      { from: "customer", to: "customerId", at: ["data"] },
      { from: "tool", to: "toolId", at: ["data"] },
    ]);
  });

  it("leaves rows by stored key, and collections with no relationship, untouched", () => {
    const rows = [{ customerId: PRIYA, description: "Mug" }];
    expect(createRowsByStoredKey(binding, "orders", rows)).toEqual({ rows, keys: [] });
    expect(createRowsByStoredKey(binding, "orders", rows).rows).toBe(rows);
    const tools = [{ name: "Drill" }];
    expect(createRowsByStoredKey(binding, "tools", tools).rows).toBe(tools);
  });

  it("is left when the row names the stored key too, or the name is a to-many relation", () => {
    // Two values for one field: no one reading. (A relation name is never also a stored key: the
    // roster refuses a field named like a relationship.)
    const both = [{ customer: PRIYA, customerId: ELLIOT, description: "Mug" }];
    expect(createRowsByStoredKey(binding, "orders", both)).toEqual({ rows: both, keys: [] });
    // A to-many relation stores nothing on this side.
    const many = [{ name: "Priya", orders: [ELLIOT] }];
    expect(createRowsByStoredKey(binding, "customers", many).rows).toBe(many);
    const joined = [{ name: "Priya", profile: ELLIOT }];
    expect(createRowsByStoredKey(binding, "customers", joined)).toEqual({ rows: joined, keys: [] });
  });

  it("is left for a value no stored key holds: only null or a row id is one", () => {
    // A stored reference holds a uuid only: a name or a nested row is no reading of customerId.
    for (const customer of ["Priya", { name: "New" }, 7, ""]) {
      const rows = [{ customer, description: "Mug" }];
      const taken = createRowsByStoredKey(binding, "orders", rows);
      expect(taken.rows, JSON.stringify(customer)).toBe(rows);
      expect(taken.keys).toEqual([]);
      const options = {
        collection: "orders",
        where: { id: { equals: PRIYA } },
        data: { customer },
      };
      expect(updateByStoredKey(binding, "orders", options).options).toBe(options);
    }
    // The second row alone is read: the first is passed on as it is.
    const rows = [{ customer: "Priya" }, { customer: PRIYA }];
    const taken = createRowsByStoredKey(binding, "orders", rows);
    expect(taken.rows[0]).toBe(rows[0]);
    expect(taken.rows[1]).toEqual({ customerId: PRIYA });
  });

  it("names the stored key when the operation refuses the relation name", () => {
    let thrown: unknown;
    try {
      captureCollectionOperation(binding.schema, "create", {
        collection: "orders",
        data: { customer: PRIYA, customerId: ELLIOT, description: "Mug" },
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: {
        params: { reason: "unknown-field", path: "options.data.customer", storedKey: "customerId" },
      },
    });
  });

  it("is taken in data_update's data and in where for an id, null or reference operators", () => {
    const taken = updateByStoredKey(binding, "orders", {
      collection: "orders",
      where: {
        or: [{ customer: PRIYA }, { customer: { in: [ELLIOT] } }],
        tool: null,
      },
      data: { customer: ELLIOT },
    });
    expect(taken.options).toEqual({
      collection: "orders",
      where: { or: [{ customerId: PRIYA }, { customerId: { in: [ELLIOT] } }], toolId: null },
      data: { customerId: ELLIOT },
    });
    expect(taken.keys).toEqual([
      { from: "customer", to: "customerId", at: ["data", "where"] },
      { from: "tool", to: "toolId", at: ["where"] },
    ]);
  });

  it("names only the part it was read in when where filters the related collection", () => {
    const taken = updateByStoredKey(binding, "orders", {
      collection: "orders",
      where: { customer: { name: { equals: "Priya" } } },
      data: { customer: ELLIOT },
    });
    expect(taken.options.where).toEqual({ customer: { name: { equals: "Priya" } } });
    expect(taken.keys).toEqual([{ from: "customer", to: "customerId", at: ["data"] }]);
  });

  it("leaves a where that filters the related collection, or names the stored key too", () => {
    for (const where of [
      { customer: { name: { equals: "Priya" } } },
      // `equals` is a field of customers: a filter on it is a reading too.
      { customer: { equals: "Priya" } },
      { customer: { exists: true, name: { equals: "Priya" } } },
      { customer: PRIYA, customerId: { equals: ELLIOT } },
      { customer: {} },
      // No stored reference holds a name: these filter nothing as customerId, so none is read
      // (not_equals "Priya" would select every row).
      { customer: { not_equals: "Priya" } },
      { customer: "Priya" },
      { customer: { in: ["Priya"] } },
      { customer: { in: [PRIYA, "Priya"] } },
      { customer: { not_in: [] } },
      { customer: { exists: "yes" } },
      { and: [{ customer: { not_equals: "Priya" } }] },
    ]) {
      const options = { collection: "orders", where, data: { description: "x" } };
      const taken = updateByStoredKey(binding, "orders", options);
      expect(taken, JSON.stringify(where)).toEqual({ options, keys: [] });
      expect(taken.options).toBe(options);
    }
  });
});

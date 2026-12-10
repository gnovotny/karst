/**
 * The data tools through the real project service: an attached development agent calls them on
 * the agent socket, and they read and write the SQLite database the active runtime serves. One
 * service runs the whole file; its cases run in order, each building on the rows and revisions the
 * one before left.
 *
 * Revisions: r0 opens with its delivery held (no application), r1 serves customers, orders and
 * notes, r2 removes notes and `customers.legacy` (both retained), and r3's delivery is held again,
 * so r2 stays active under an accepted r3.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nodeDuplexChannel } from "@karst/os/node";

import { confirmProjectControl } from "../../cli/src/project/control-client.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  submitSource,
  waitForServed,
  type Lane,
} from "./helpers/program-lifecycle.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";

type Json = Record<string, any>;

const SCHEMA = (removed: boolean, marker: string) =>
  'import { collection } from "karst/db";\n' +
  `// ${marker}\n` +
  'export const Customers = collection("customers", {\n' +
  '  name: { type: "text", required: true },\n' +
  (removed ? "" : '  legacy: { type: "text" },\n') +
  '}, { title: "name", access: { read: "none", create: "none" } });\n' +
  'export const Orders = collection("orders", {\n' +
  '  customer: { type: "relationship", collection: "customers", required: true },\n' +
  '  description: { type: "text", required: true },\n' +
  '  total: { type: "number", required: true },\n' +
  '  status: { type: "enum", values: ["open", "paid"], required: true, default: "open" },\n' +
  // 2025-11-04T00:00:00.000Z
  '  createdAt: { type: "date", required: true, default: 1762214400000 },\n' +
  '  paidAt: { type: "date", stampWhen: { status: "paid" } },\n' +
  '  placedAt: { type: "date", stampWhen: "create" },\n' +
  '  tags: { type: "enum", values: ["gift", "fragile"], multiple: true },\n' +
  "});\n" +
  (removed ? "" : 'export const Notes = collection("notes", { body: { type: "text" } });\n');

let holdDelivery = true;
let lane: Lane;
let selectedProject: Parameters<typeof openAgent>[0];
/** A data_update hold left unanswered, to show it blocks no save. */
let unanswered: string;
let agent: Awaited<ReturnType<typeof openAgent>>;
let invocation = 0;
const call = (name: string, args: Json) => agent.call(name, args, ++invocation);

/** The one diagnostic of a `refused` result. */
function refusal(result: Json) {
  expect(result, JSON.stringify(result)).toMatchObject({ revision: 1, outcome: "refused" });
  expect(result.diagnostics).toHaveLength(1);
  return result.diagnostics[0] as Json;
}

beforeAll(async () => {
  const selected = await lifecycleFixture({
    "src/app.tsx": "export default function App() { return <main>Rows</main>; }\n",
    "src/schema.ts": SCHEMA(false, "r0"),
  });
  lane = await startRuntime(selected, {
    deliveryFaults: {
      async afterPublicationActivation() {
        if (holdDelivery) throw new Error("injected delivery hold");
      },
    },
  });
  agent = await openAgent(selected.project);
  selectedProject = selected.project;
}, 180_000);

afterAll(async () => {
  agent?.close();
  await cleanupLifecycle();
});

describe("data tools on the active saved revision", () => {
  it("refuse KST_DATA_TOOL_APP_UNAVAILABLE no-application while no runtime serves an accepted revision", async () => {
    await expect
      .poll(async () => (await lane.runtime.status()).delivery, { timeout: 60_000 })
      .toMatchObject({ kind: "held" });
    for (const [name, args] of [
      ["data_count", { collection: "customers" }],
      ["data_schema", {}],
      ["data_create", { collection: "customers", data: [{ name: "Nobody" }] }],
    ] as const) {
      expect(refusal(await call(name, args)), name).toMatchObject({
        code: "KST_DATA_TOOL_APP_UNAVAILABLE",
        repair: { id: "retry-after", params: { reason: "no-application" } },
      });
    }
  });

  it("create rows ignoring access rules, then read them back", async () => {
    holdDelivery = false;
    await submitSource(lane, "r1", { "src/schema.ts": SCHEMA(false, "r1") });
    await waitForServed(lane, 1);

    expect(await call("data_count", { collection: "customers" })).toEqual({
      revision: 1,
      outcome: "fetched",
      collection: "customers",
      count: 0,
    });
    // `create: "none"` and `read: "none"` do not apply to the tools.
    const created = await call("data_create", {
      collection: "customers",
      data: [{ name: "Priya Natarajan", legacy: "kept in a retained column" }, { name: "Elliot" }],
    });
    expect(created, JSON.stringify(created)).toMatchObject({
      revision: 1,
      outcome: "created",
      collection: "customers",
    });
    expect(created.ids).toHaveLength(2);
    expect(
      await call("data_create", { collection: "notes", data: [{ body: "a retained note" }] }),
    ).toMatchObject({ outcome: "created" });
    const found = await call("data_find", { collection: "customers", sort: [{ name: "desc" }] });
    expect(found).toEqual({
      revision: 1,
      outcome: "fetched",
      collection: "customers",
      rowCount: 2,
      rows: [
        { id: created.ids[0], name: "Priya Natarajan", legacy: "kept in a retained column" },
        { id: created.ids[1], name: "Elliot", legacy: null },
      ],
      nextOffset: null,
      omittedFields: [],
      cutCells: [],
    });
    // A repeat adds rows with new ids.
    const repeat = await call("data_create", {
      collection: "customers",
      data: [{ name: "Elliot" }],
    });
    expect(repeat.ids[0]).not.toBe(created.ids[1]);
    expect(await call("data_count", { collection: "customers" })).toMatchObject({ count: 3 });
  });

  it("describe and act on the saved shape only, never a retained table or column", async () => {
    await submitSource(lane, "r2", { "src/schema.ts": SCHEMA(true, "r2") });
    await waitForServed(lane, 2);

    expect(await call("data_schema", {})).toEqual({
      revision: 1,
      outcome: "described",
      collections: [
        { name: "customers", title: "name", fieldCount: 2 },
        { name: "orders", fieldCount: 9 },
      ],
    });
    const customers = await call("data_schema", { collection: "customers" });
    expect(customers.fields.map((field: Json) => field.key)).toEqual(["id", "name"]);
    const orders = await call("data_schema", { collection: "orders" });
    expect(orders, JSON.stringify(orders)).toMatchObject({ outcome: "described" });
    expect(orders.fields).toEqual(
      expect.arrayContaining([
        {
          key: "customerId",
          type: "relationship",
          required: true,
          unique: false,
          target: "customers",
          relation: "customer",
        },
        {
          key: "createdAt",
          type: "date",
          required: true,
          unique: false,
          default: "2025-11-04T00:00:00.000Z",
        },
        {
          key: "status",
          type: "enum",
          required: true,
          unique: false,
          default: "open",
          enumValues: ["open", "paid"],
        },
        {
          key: "tags",
          type: "enum",
          required: false,
          unique: false,
          enumValues: ["gift", "fragile"],
          multiple: true,
        },
        // Its stamp rule, so a caller knows the writes set it.
        {
          key: "paidAt",
          type: "date",
          required: false,
          unique: false,
          stampWhen: { status: "paid" },
        },
        {
          key: "placedAt",
          type: "date",
          required: false,
          unique: false,
          stampWhen: "create",
        },
      ]),
    );
    for (const text of [JSON.stringify(customers), JSON.stringify(orders)])
      expect(text).not.toMatch(/physicalName|physicalTable|access|legacy/u);

    // The retained table, Karst's own tables and account tables are not collections.
    for (const collection of ["notes", "karst_shape_registry", "user", "account"]) {
      expect(refusal(await call("data_find", { collection })), collection).toMatchObject({
        code: "KST_COLLECTION_OPERATION_INVALID",
        message: expect.stringContaining("Saved collections: customers, orders."),
        repair: { params: { reason: "unknown-collection", collection, path: "collection" } },
      });
    }
    // The retained column is out of every row and every request.
    const rows = await call("data_find", { collection: "customers" });
    expect(rows.rows.every((row: Json) => !Object.hasOwn(row, "legacy"))).toBe(true);
    expect(
      refusal(await call("data_find", { collection: "customers", select: { legacy: true } })),
    ).toMatchObject({ code: "KST_COLLECTION_OPERATION_INVALID" });
    expect(
      refusal(
        await call("data_count", {
          collection: "customers",
          where: { legacy: { equals: "kept in a retained column" } },
        }),
      ),
    ).toMatchObject({ code: "KST_COLLECTION_OPERATION_INVALID" });
  });

  it("insert by stored key and read with relation filters, dates and operations", async () => {
    const people = await call("data_find", {
      collection: "customers",
      select: { id: true, name: true },
    });
    const priya = people.rows.find((row: Json) => row.name === "Priya Natarajan").id as string;
    const elliot = people.rows.find((row: Json) => row.name === "Elliot").id as string;
    const orders = await call("data_create", {
      collection: "orders",
      data: [
        {
          customerId: priya,
          description: "Stoneware dinner set",
          total: 0,
          status: "open",
          createdAt: "2026-11-04",
        },
        {
          customerId: elliot,
          description: "Teapot",
          total: 40,
          status: "paid",
          tags: ["fragile", "gift", "fragile"],
        },
      ],
    });
    expect(orders, JSON.stringify(orders)).toMatchObject({ outcome: "created" });
    // A multiple enum holds each value once, in values order, and filters by what it includes.
    expect(
      await call("data_find", {
        collection: "orders",
        where: { tags: { includes_any: ["gift"] } },
        select: { description: true, tags: true },
      }),
    ).toMatchObject({ rowCount: 1, rows: [{ description: "Teapot", tags: ["gift", "fragile"] }] });
    expect(
      refusal(await call("data_distinct", { collection: "orders", field: "tags" })),
    ).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      message: expect.stringContaining('"tags" of orders is a multiple enum'),
    });

    expect(
      await call("data_find", {
        collection: "orders",
        where: { customer: { name: { equals: "Priya Natarajan" } } },
      }),
    ).toMatchObject({
      rowCount: 1,
      rows: [
        {
          id: orders.ids[0],
          customerId: priya,
          description: "Stoneware dinner set",
          createdAt: "2026-11-04T00:00:00.000Z",
        },
      ],
    });
    expect(
      await call("data_count", {
        collection: "orders",
        where: { createdAt: { greater_than_equal: "2026-01-01" } },
      }),
    ).toMatchObject({ count: 1 });
    const statuses = await call("data_distinct", { collection: "orders", field: "status" });
    expect([...statuses.values].sort()).toEqual(["open", "paid"]);
    expect(
      await call("data_aggregate", {
        collection: "orders",
        measures: { n: { count: true }, latest: { max: "createdAt" } },
      }),
    ).toMatchObject({ rows: [{ n: 2, latest: "2026-11-04T00:00:00.000Z" }] });

    for (const option of ["labels", "rollups"]) {
      expect(
        refusal(await call("data_find", { collection: "orders", [option]: true })),
        option,
      ).toMatchObject({ code: "KST_PROJECT_CHANGE_INVALID" });
    }
    // A bad reference refuses the whole batch with nothing written.
    expect(
      refusal(
        await call("data_create", {
          collection: "orders",
          data: [
            { customerId: priya, description: "Mug", total: 9 },
            { customerId: randomUUID(), description: "Ghost", total: 1 },
          ],
        }),
      ),
    ).toMatchObject({ code: "KST_REFERENCE_CONSTRAINT_VIOLATED" });
    expect(await call("data_count", { collection: "orders" })).toMatchObject({ count: 2 });
  });

  it("ignore a dirty draft: its collections are unknown, and the saved shape decides", async () => {
    await call("source_read", { selections: [{ path: "src/schema.ts" }] });
    const drafted = await call("apply_patch", {
      patch: [
        "*** Begin Patch",
        "*** Update File: src/schema.ts",
        "@@",
        '   total: { type: "number", required: true },',
        '+  priority: { type: "number", required: true },',
        "*** Add File: src/drafted.ts",
        '+import { collection } from "karst/db";',
        '+export const Drafted = collection("drafted", { body: { type: "text" } });',
        "+export const broken: string = 1;",
        "*** End Patch",
      ].join("\n"),
    });
    expect(drafted, JSON.stringify(drafted)).toMatchObject({
      status: "drafted",
      draft: { dirty: true },
    });

    expect(refusal(await call("data_count", { collection: "drafted" }))).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      message: expect.stringContaining("save it first"),
      repair: { params: { reason: "unknown-collection" } },
    });
    const orders = await call("data_schema", { collection: "orders" });
    expect(orders.fields.map((field: Json) => field.key)).not.toContain("priority");
    const people = await call("data_find", { collection: "customers", limit: 1 });
    // The saved shape has no required priority, so a row without one inserts.
    expect(
      await call("data_create", {
        collection: "orders",
        data: [{ customerId: people.rows[0].id, description: "Saucer", total: 3 }],
      }),
    ).toMatchObject({ outcome: "created" });
  });

  it("hold a data_remove for the person, and remove exactly its rows once they confirm", async () => {
    const teapot = { collection: "orders", where: { description: { equals: "Teapot" } } };
    const held = await call("data_remove", teapot);
    expect(held, JSON.stringify(held)).toMatchObject({
      revision: 1,
      outcome: "confirmation-required",
      preview: {
        plan: {
          scope: "row-remove",
          collection: "orders",
          rows: [{ cells: { description: "Teapot", total: 40, status: "paid" }, cut: [] }],
        },
        dataLossWarning: "Permanently deletes these rows. Undo and restore do not bring them back.",
      },
      diagnostics: [],
    });
    expect(held.operationId).toMatch(/^dbc1_b3:/u);
    // The tool alone removes nothing, and only the person's confirmation removes the row.
    expect(await call("data_count", { collection: "orders" })).toMatchObject({ count: 3 });
    expect(
      refusal(await call("data_remove", { ...teapot, id: held.preview.plan.rows[0].id })),
    ).toMatchObject({ code: "KST_PROJECT_CHANGE_INVALID" });
    const confirmed = await confirmProjectControl(
      selectedProject,
      nodeDuplexChannel,
      held.operationId,
    );
    expect(confirmed.outcome, JSON.stringify(confirmed)).toMatchObject({
      kind: "database-cleanup",
      result: { outcome: "completed", operationId: held.operationId },
    });
    expect(await call("data_count", { collection: "orders", where: teapot.where })).toMatchObject({
      count: 0,
    });
    expect(await call("data_count", { collection: "orders" })).toMatchObject({ count: 2 });
    // Removing it again matches nothing: completed, nothing deleted, and the result says so.
    expect(await call("data_remove", teapot)).toMatchObject({
      revision: 1,
      outcome: "completed",
      operationId: null,
      preview: null,
      diagnostics: [],
      matched: 0,
      notices: [
        expect.objectContaining({
          code: "KST_DATA_CHANGE_NO_MATCH",
          message: `No row of orders matched where ${JSON.stringify(teapot.where)}; nothing was deleted. Check the where values with data_find.`,
        }),
      ],
    });
    const saucer = await call("data_remove", {
      collection: "orders",
      where: { description: { equals: "Saucer" } },
    });
    expect(saucer).toMatchObject({ outcome: "confirmation-required" });
  });

  it("hold a data_update for the person, and change exactly its fields once they confirm", async () => {
    const dinner = {
      collection: "orders",
      where: { description: { equals: "Stoneware dinner set" } },
    };
    const paid = { collection: "orders", where: { status: { equals: "paid" } } };
    // The unanswered data_remove hold does not block this request, which replaces it.
    const held = await call("data_update", {
      ...dinner,
      data: { status: "paid", createdAt: "2026-11-05", tags: ["fragile", "gift"] },
    });
    expect(held, JSON.stringify(held)).toMatchObject({
      revision: 1,
      outcome: "confirmation-required",
      preview: {
        plan: {
          scope: "row-update",
          collection: "orders",
          after: {
            status: "paid",
            createdAt: "2026-11-05T00:00:00.000Z",
            tags: ["gift", "fragile"],
          },
          rows: [
            {
              label: "Stoneware dinner set",
              before: { status: "open", createdAt: "2026-11-04T00:00:00.000Z" },
              cut: [],
            },
          ],
        },
        dataLossWarning:
          "Permanently overwrites these values. Undo and restore do not bring them back.",
      },
      diagnostics: [],
    });
    // The tool alone changes nothing, and only the person's confirmation writes the values.
    expect(await call("data_count", paid)).toMatchObject({ count: 0 });
    expect(
      refusal(await call("data_update", { ...dinner, data: [{ status: "paid" }] })),
    ).toMatchObject({
      code: "KST_PROJECT_CHANGE_INVALID",
      message: expect.stringContaining("separate calls"),
    });
    const confirmed = await confirmProjectControl(
      selectedProject,
      nodeDuplexChannel,
      held.operationId,
    );
    expect(confirmed.outcome, JSON.stringify(confirmed)).toMatchObject({
      kind: "database-cleanup",
      result: { outcome: "completed", operationId: held.operationId },
    });
    expect(await call("data_find", paid)).toMatchObject({
      rowCount: 1,
      rows: [
        {
          description: "Stoneware dinner set",
          total: 0,
          status: "paid",
          createdAt: "2026-11-05T00:00:00.000Z",
        },
      ],
    });
    expect(
      refusal(await call("data_update", { ...dinner, data: { status: "paid" } })),
    ).toMatchObject({
      code: "KST_DATA_CHANGE_REFUSED",
      message: expect.stringContaining("already holds"),
    });
    const saucer = await call("data_update", {
      collection: "orders",
      where: { description: { equals: "Saucer" } },
      data: { total: 4 },
    });
    expect(saucer).toMatchObject({ outcome: "confirmation-required" });
    unanswered = saucer.operationId;
  });

  it("take a relationship's relation name as its stored key where that is the one reading, and say so", async () => {
    const people = await call("data_find", { collection: "customers" });
    const idOf = (name: string) => people.rows.find((row: Json) => row.name === name).id as string;
    const [elliot, priya] = [idOf("Elliot"), idOf("Priya Natarajan")];
    // A trial's input (customers-orders): `customer` where data_schema lists `customerId`.
    const created = await call("data_create", {
      collection: "orders",
      data: [
        { customer: priya, description: "Tea set", total: 185, status: "paid" },
        { customer: elliot, description: "Bowl", total: 12 },
      ],
    });
    expect(created, JSON.stringify(created)).toMatchObject({
      outcome: "created",
      notices: [
        {
          code: "KST_RELATION_NAME_AS_STORED_KEY",
          fault: "user",
          message:
            "data_create on orders read customer as customerId; this result is for that reading. Next time send customerId, as data_schema lists.",
          params: {
            tool: "data_create",
            collection: "orders",
            keys: [{ from: "customer", to: "customerId", at: ["data"] }],
          },
        },
      ],
    });
    expect(
      await call("data_find", {
        collection: "orders",
        where: { id: { in: created.ids } },
        select: { customerId: true, description: true },
        sort: [{ description: "asc" }],
      }),
    ).toMatchObject({
      rows: [
        { customerId: elliot, description: "Bowl" },
        { customerId: priya, description: "Tea set" },
      ],
    });
    // The taken value is still checked as the stored key's: an id of no customer refuses.
    expect(
      refusal(
        await call("data_create", {
          collection: "orders",
          data: [{ customer: randomUUID(), description: "Ghost", total: 1 }],
        }),
      ),
    ).toMatchObject({ code: "KST_REFERENCE_CONSTRAINT_VIOLATED" });
    // Both names in one row is two values for one field: it refuses, naming the stored key.
    const both = refusal(
      await call("data_create", {
        collection: "orders",
        data: [{ customer: priya, customerId: elliot, description: "Cup", total: 2 }],
      }),
    );
    expect(both.code).toBe("KST_BULK_CREATE_ROWS_INVALID");
    expect(both.repair.params.errors[0].diagnostic).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { path: "options.data.customer", storedKey: "customerId" } },
    });

    // data_update takes it in `data` and in `where`; the hold pins the stored key's rows.
    const moved = await call("data_update", {
      collection: "orders",
      where: { customer: elliot, description: { equals: "Bowl" } },
      data: { customer: priya },
    });
    expect(moved, JSON.stringify(moved)).toMatchObject({
      outcome: "confirmation-required",
      preview: {
        plan: { after: { customerId: priya }, rows: [{ before: { customerId: elliot } }] },
      },
      diagnostics: [],
      notices: [
        {
          code: "KST_RELATION_NAME_AS_STORED_KEY",
          message:
            "data_update on orders read customer as customerId in data and where; this result is for that reading. Next time send customerId, as data_schema lists.",
          params: {
            tool: "data_update",
            keys: [{ from: "customer", to: "customerId", at: ["data", "where"] }],
          },
        },
      ],
    });
    // A refusal of the request as read carries the reading too: it names the stored key.
    const refused = await call("data_update", {
      collection: "orders",
      where: { customer: elliot },
      data: { customer: priya, colour: "red" },
    });
    expect(refused, JSON.stringify(refused)).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_DATA_CHANGE_REFUSED" }],
      notices: [{ params: { keys: [{ from: "customer", at: ["data", "where"] }] } }],
    });
    // A data_remove takes no reading: `where` names the relation, which refuses, and nothing goes.
    const before = await call("data_count", { collection: "orders" });
    const removed = await call("data_remove", { collection: "orders", where: { customer: priya } });
    expect(removed, JSON.stringify(removed)).toMatchObject({ outcome: "refused" });
    expect(removed.notices).toBeUndefined();
    expect(await call("data_count", { collection: "orders" })).toMatchObject({
      count: before.count,
    });
    // A data_create refused as read carries its reading: the refusal names customerId.
    const ghost = await call("data_create", {
      collection: "orders",
      data: [{ customer: randomUUID(), description: "Ghost", total: 1 }],
    });
    expect(ghost, JSON.stringify(ghost)).toMatchObject({
      outcome: "refused",
      notices: [
        {
          code: "KST_RELATION_NAME_AS_STORED_KEY",
          message:
            "data_create on orders read customer as customerId; this result is for that reading. Next time send customerId, as data_schema lists.",
          params: { tool: "data_create" },
        },
      ],
    });
    // A name where a row id belongs is no reading of customerId: it refuses, naming the stored key.
    const named = await call("data_create", {
      collection: "orders",
      data: [{ customer: "Priya Natarajan", description: "Cup", total: 2 }],
    });
    expect(refusal(named).repair.params.errors[0].diagnostic).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { path: "options.data.customer", storedKey: "customerId" } },
    });
    expect(named.notices).toBeUndefined();
    // A relation filter on the related collection's fields stays a relation filter.
    expect(
      await call("data_count", {
        collection: "orders",
        where: { customer: { name: { equals: "Priya Natarajan" } } },
      }),
    ).toMatchObject({ outcome: "fetched" });
    unanswered = moved.operationId;
  });

  it("complete a data_update whose where matches no row with nothing changed, and say so", async () => {
    // A trial's input (volunteer-rota): renaming a value no row holds.
    const where = { description: { equals: "front desk" } };
    const renamed = await call("data_update", {
      collection: "orders",
      where,
      data: { description: "Reception" },
    });
    expect(renamed, JSON.stringify(renamed)).toMatchObject({
      revision: 1,
      outcome: "completed",
      operationId: null,
      preview: null,
      diagnostics: [],
      matched: 0,
      notices: [
        {
          code: "KST_DATA_CHANGE_NO_MATCH",
          fault: "user",
          message:
            'No row of orders matched where {"description":{"equals":"front desk"}}; nothing was changed. Check the where values with data_find.',
          params: { tool: "data_update", collection: "orders" },
        },
      ],
    });
    expect(await call("data_count", { collection: "orders", where })).toMatchObject({ count: 0 });
    // A relation name read as its stored key keeps its notice beside the no-match one.
    const nobody = await call("data_update", {
      collection: "orders",
      where: { customer: randomUUID() },
      data: { total: 1 },
    });
    expect(nobody, JSON.stringify(nobody)).toMatchObject({
      outcome: "completed",
      matched: 0,
      notices: [
        { code: "KST_RELATION_NAME_AS_STORED_KEY", params: { keys: [{ at: ["where"] }] } },
        { code: "KST_DATA_CHANGE_NO_MATCH" },
      ],
    });
    // Neither replaced the unanswered hold: the next test confirms it and finds it still held.
  });

  it("refuse KST_DATA_TOOL_APP_UNAVAILABLE revision-not-active while an accepted revision waits for delivery", async () => {
    holdDelivery = true;
    // The unanswered data_update hold does not block this save.
    await submitSource(lane, "r3", { "src/schema.ts": SCHEMA(true, "r3") });
    await expect
      .poll(async () => (await lane.runtime.status()).delivery, { timeout: 60_000 })
      .toMatchObject({ kind: "held", acceptedHead: { seq: 3 } });
    for (const [name, args] of [
      ["data_find", { collection: "orders" }],
      ["data_schema", { collection: "orders" }],
      ["data_create", { collection: "customers", data: [{ name: "Late" }] }],
    ] as const) {
      expect(refusal(await call(name, args)), name).toMatchObject({
        code: "KST_DATA_TOOL_APP_UNAVAILABLE",
        repair: { params: { reason: "revision-not-active" } },
      });
    }
    // Its rows stay held, and confirming it changes nothing while the saved revision waits.
    const late = await confirmProjectControl(selectedProject, nodeDuplexChannel, unanswered);
    expect(late.outcome, JSON.stringify(late)).toMatchObject({
      kind: "database-cleanup",
      result: { outcome: "not-eligible" },
    });
  });
});

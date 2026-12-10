/**
 * The data tools' row operations (`project-rows.ts`) on SQLite and PGlite: reads through the snapshot
 * facet's `readCollection`, the request walk and its limits, result shaping and bounds, and inserts.
 */
import {
  captureCollectionOperation,
  executeCollectionOperation,
  prepareCollectionDatabase,
} from "@karst/db/collection-runtime";
import { collectionDialect as pgCollectionDialect } from "@karst/db/collection-dialect-pg";
import {
  createStandaloneCollectionPort,
  type StandaloneCollectionSchema,
} from "@karst/db/standalone-postgres";
import type { EntityStatement } from "@karst/nf-core";
import { drizzle as pgliteDrizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApplicationTransactionRunner } from "../src/application-transaction.js";
import { createApplicationWriteStage } from "../src/application-write-stage.js";
import { createPGliteDatabasePort, type DatabasePort } from "../src/database-port.js";
import { pgPhysicalEngine } from "../src/physical-database-pg.js";
import type { SnapshotCollectionRead } from "../src/physical-database.js";
import {
  decodeIsoDate,
  insertProjectServiceRows,
  ProjectRowsCommitUnproved,
  projectRowsBinding,
  projectRowsRefusal,
  readProjectServiceRows,
  readProjectServiceRowsById,
  prepareRequest,
  selectProjectServiceRows,
  stampedProjectRowUpdate,
  updateProjectServiceRows,
  type ProjectServiceRowsBinding,
} from "../src/project-rows.js";
import { STORAGE_DDL } from "../src/storage/index.js";
import {
  contentId,
  createProject,
  ID,
  openPGlite,
  openSqlite,
  type TestDatabase,
} from "./fixtures/shape-undo-project.js";
import { openFreshPGlite } from "./fixtures/fresh-pglite.js";

const S = { type: { kind: "string" } } as const;
const OPTIONAL_S = { type: { kind: "string" }, optional: true } as const;
const relationship = (target: string, sourceField: string, required = true) =>
  ({
    kind: "relationship",
    target,
    sourceField,
    targetField: "id",
    required,
    unique: false,
  }) as const;
const join = (target: string, on: string, targetField: string) =>
  ({ kind: "join", target, on, sourceField: "id", targetField, hasMany: true }) as const;

const CUSTOMERS: EntityStatement = {
  stmt: "entity",
  name: "customers",
  fields: {
    name: S,
    notes: OPTIONAL_S,
    avatar: { type: { kind: "blob" }, optional: true },
  },
  relations: { orders: join("orders", "customer", "customerId") },
  title: "name",
};
const ORDERS: EntityStatement = {
  stmt: "entity",
  name: "orders",
  fields: {
    customerId: { type: { kind: "reference", entity: "customers" } },
    description: S,
    total: { type: { kind: "number" } },
    status: { type: { kind: "enum", values: ["open", "paid"] }, default: "open" },
    createdAt: { type: { kind: "date" }, optional: true },
    meta: { type: { kind: "json" }, optional: true },
    receipt: { type: { kind: "blob" }, optional: true },
    code: { type: { kind: "string" }, optional: true, unique: true },
  },
  relations: { customer: relationship("customers", "customerId") },
};
const SECRETS: EntityStatement = {
  stmt: "entity",
  name: "secrets",
  fields: { secret: S },
  access: { read: "none", write: "none" },
};
const BOOKS: EntityStatement = {
  stmt: "entity",
  name: "books",
  fields: { title: S },
  relations: { pages: join("pages", "book", "bookId") },
};
const PAGES: EntityStatement = {
  stmt: "entity",
  name: "pages",
  fields: {
    bookId: { type: { kind: "reference", entity: "books" } },
    body: S,
    doc: { type: { kind: "json" }, optional: true },
  },
  relations: { book: relationship("books", "bookId") },
};
const ENTITIES = [CUSTOMERS, ORDERS, SECRETS, BOOKS, PAGES];
const shapesOf = (entities: readonly EntityStatement[]) =>
  new Map(entities.map((entity) => [entity.name, contentId(entity)]));

const PRIYA = ID(1);
const ELLIOT = ID(2);
const O1 = ID(11);
const O2 = ID(12);
const O3 = ID(13);
const BOOK = ID(21);
const PAGE = (n: number) => ID(100 + n);
const DAY = (text: string) => new Date(`${text}T00:00:00.000Z`);
const LONG = "x".repeat(2_000);
const PAGE_BODY = (n: number) => String(n).padEnd(1_300, "p");

/** Fixed rows, written by the application writer with their ids, so engines compare row for row. */
const SEED: readonly (readonly [
  string,
  readonly (readonly [string, Record<string, unknown>])[],
])[] = [
  [
    "customers",
    [
      [PRIYA, { name: "Priya Natarajan", notes: LONG }],
      [ELLIOT, { name: "Elliot Reyes" }],
    ],
  ],
  [
    "orders",
    [
      [
        O1,
        {
          customerId: PRIYA,
          description: "Stoneware dinner set",
          total: 120,
          status: "open",
          createdAt: DAY("2026-11-04"),
          meta: { tag: "gift" },
        },
      ],
      [
        O2,
        {
          customerId: PRIYA,
          description: "Linen napkins",
          total: 30,
          status: "paid",
          createdAt: DAY("2026-10-02"),
          meta: { note: LONG },
        },
      ],
      [
        O3,
        {
          customerId: ELLIOT,
          description: LONG,
          total: 45,
          status: "open",
          createdAt: DAY("2026-11-02"),
        },
      ],
    ],
  ],
  ["secrets", [[ID(31), { secret: "hidden" }]]],
  ["books", [[BOOK, { title: "Long book" }]]],
  [
    "pages",
    Array.from({ length: 70 }, (_, index) => [
      PAGE(index),
      { bookId: BOOK, body: PAGE_BODY(index) },
    ]),
  ],
];

async function seed(port: DatabasePort, binding: ProjectServiceRowsBinding): Promise<void> {
  const stage = createApplicationWriteStage(port, binding.image);
  await createApplicationTransactionRunner(port, binding.image.binder).transaction(
    async (transaction) => {
      for (const [entity, rows] of SEED)
        await stage.writeRowsIn(
          transaction,
          rows.map(([id, values]) => ({ entity, op: "insert", targetId: id, values })),
        );
    },
  );
}

/** A PGlite whose raw client the standalone path's Drizzle driver can use. */
async function openReference() {
  const client = await openFreshPGlite();
  await client.exec(STORAGE_DDL);
  const port = createPGliteDatabasePort({
    query: (sql, params, options) => client.query(sql, params, options),
    transaction: (callback) =>
      client.transaction((tx) =>
        callback({ query: (sql, params, options) => tx.query(sql, params, options) }),
      ),
  });
  const database: TestDatabase = {
    vehicle: "PGlite",
    query: async (sql, params) =>
      (await client.query(sql, params === undefined ? undefined : [...params])).rows as never,
    exec: (sql) => client.exec(sql),
    port: () => port,
    restart: () => Promise.resolve(),
    close: () => client.close(),
  };
  await createProject(database).step(ENTITIES);
  const binding = projectRowsBinding(ENTITIES, shapesOf(ENTITIES));
  await seed(port, binding);
  const tables = pgPhysicalEngine.entityTables(binding.image.projection);
  const standalone = createStandaloneCollectionPort(pgliteDrizzle({ client }), {
    collectionSchema: binding.schema,
    entities: ENTITIES,
    tables,
  } as unknown as StandaloneCollectionSchema);
  const collections = prepareCollectionDatabase(binding.schema, tables, pgCollectionDialect);
  return {
    /** What the operation returns through `standalone.ts`'s port. */
    read: (method: SnapshotCollectionRead, options: Readonly<Record<string, unknown>>) =>
      executeCollectionOperation(
        collections,
        captureCollectionOperation(binding.schema, method, options),
        standalone,
      ),
    close: () => client.close(),
  };
}

type Opened = Awaited<ReturnType<typeof openSqlite>> | TestDatabase;

async function openEngine(engine: "SQLite" | "PGlite"): Promise<Opened> {
  const database = engine === "SQLite" ? await openSqlite() : await openPGlite();
  await database.exec(STORAGE_DDL);
  return database;
}

/** The coded refusal a promise rejects with, as the project service reads it. */
async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (error === undefined) throw new Error("expected a refusal");
  const read = projectRowsRefusal(error);
  if (read === undefined) throw error;
  return read;
}

describe("ISO dates from JSON", () => {
  it("decodes a date as UTC midnight and a date-time with a zone, and nothing else", () => {
    expect(decodeIsoDate("2026-11-04")?.toISOString()).toBe("2026-11-04T00:00:00.000Z");
    expect(decodeIsoDate("2026-11-04T10:30:00Z")?.toISOString()).toBe("2026-11-04T10:30:00.000Z");
    expect(decodeIsoDate("2026-11-04T10:30:00.123456+02:00")?.toISOString()).toBe(
      "2026-11-04T08:30:00.123Z",
    );
    expect(decodeIsoDate("2026-11-04T10:30-01:30")?.toISOString()).toBe("2026-11-04T12:00:00.000Z");
    expect(decodeIsoDate("0099-01-01")?.getUTCFullYear()).toBe(99);
    for (const text of [
      "2026-02-31",
      "2026-13-01",
      "2026-11-04T10:30:00",
      "2026-11-04T24:00:00Z",
      "2026-11-04 10:30:00Z",
      "Nov 4 2026",
      "20261104",
    ])
      expect(decodeIsoDate(text), text).toBeUndefined();
  });
});

describe.each(["SQLite", "PGlite"] as const)("project rows on %s", (engine) => {
  let database: Opened;
  let port: DatabasePort;
  let binding: ProjectServiceRowsBinding;
  let reference: Awaited<ReturnType<typeof openReference>>;

  beforeAll(async () => {
    database = await openEngine(engine);
    port = database.port();
    await createProject(database).step(ENTITIES);
    binding = projectRowsBinding(ENTITIES, shapesOf(ENTITIES));
    await seed(port, binding);
    reference = await openReference();
  }, 60_000);

  afterAll(async () => {
    await database?.close();
    await reference?.close();
  });

  const read = <K extends SnapshotCollectionRead>(
    operation: K,
    request: Readonly<Record<string, unknown>>,
  ) => readProjectServiceRows(port, binding, operation, request);

  it("reads what the standalone path returns, in one claimed snapshot session", async () => {
    const requests: readonly (readonly [SnapshotCollectionRead, Record<string, unknown>])[] = [
      ["find", { collection: "orders", where: { customerId: { equals: PRIYA } } }],
      [
        "find",
        {
          collection: "orders",
          where: { customer: { name: { equals: "Priya Natarajan" } } },
          select: { description: true, customer: { select: { name: true } } },
        },
      ],
      ["find", { collection: "orders", where: { meta: { equals: { tag: "gift" } } } }],
      ["find", { collection: "orders", where: { createdAt: { greater_than: "2026-11-01" } } }],
      [
        "find",
        {
          collection: "customers",
          select: { name: true, orders: { select: { total: true }, sort: [{ total: "desc" }] } },
        },
      ],
      ["count", { collection: "orders", where: { createdAt: { less_than: "2026-11-03" } } }],
      ["distinct", { collection: "orders", field: "createdAt", sort: "desc" }],
      [
        "aggregate",
        {
          collection: "orders",
          groupBy: ["status"],
          measures: { n: { count: true }, sum: { sum: "total" }, latest: { max: "createdAt" } },
          where: { customer: { name: { like: "Priya" } } },
        },
      ],
      ["find", { collection: "secrets" }],
    ];
    for (const [method, request] of requests) {
      const { options } = prepareRequest(binding.schema, method, request);
      const claims: string[] = [];
      const answered = await port.readSnapshot(async (session) => {
        const snapshot = await binding.image.snapshotBinder.bind(session);
        // The session is claimed once: a second bind of it refuses.
        await binding.image.snapshotBinder.bind(session).catch(() => claims.push("refused"));
        return {
          value: await snapshot.readCollection(method, options),
          count: await snapshot.readCollection("count", { collection: options.collection }),
        };
      });
      expect(claims).toEqual(["refused"]);
      expect(answered.value, JSON.stringify(request)).toEqual(
        await reference.read(method, options),
      );
      expect(answered.count).toBe(
        await reference.read("count", { collection: options.collection }),
      );
    }
    // `read: "none"` still answers: access rules are off, as inside `asSystem`.
    await expect(read("find", { collection: "secrets" })).resolves.toMatchObject({
      rows: [{ secret: "hidden" }],
    });
  });

  it("reads a bare where value as equals, and decodes a bare date's ISO text", async () => {
    const pairs = [
      [{ customerId: PRIYA }, { customerId: { equals: PRIYA } }],
      [{ createdAt: "2026-11-04" }, { createdAt: { equals: "2026-11-04" } }],
    ] as const;
    for (const [bare, operator] of pairs) {
      const rows = await read("find", { collection: "orders", where: bare, select: { id: true } });
      expect(rows.rows).not.toEqual([]);
      expect(rows).toEqual(
        await read("find", { collection: "orders", where: operator, select: { id: true } }),
      );
    }
  });

  it("matches nothing for an id that is not a uuid, and refuses a bad option with its path", async () => {
    await expect(
      read("find", { collection: "orders", where: { id: { equals: "not-a-uuid" } } }),
    ).resolves.toMatchObject({ rows: [], rowCount: 0, nextOffset: null });
    await expect(
      read("find", {
        collection: "orders",
        where: { id: { in: ["c", O2] } },
        select: { id: true },
      }),
    ).resolves.toMatchObject({ rows: [{ id: O2 }], rowCount: 1 });
    await expect(
      read("count", { collection: "orders", where: { customerId: { equals: "7" } } }),
    ).resolves.toEqual({ collection: "orders", count: 0 });
    await expect(
      refusal(read("find", { collection: "orders", where: { nope: { equals: 1 } } })),
    ).resolves.toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { reason: "unknown-field", path: "options.where.nope" } },
    });
    await expect(
      refusal(
        read("find", { collection: "orders", where: { createdAt: { equals: "2026-02-31" } } }),
      ),
    ).resolves.toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { reason: "invalid-value", path: "options.where.createdAt.equals" } },
    });
    await expect(refusal(read("count", { collection: "drafts" }))).resolves.toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { reason: "unknown-collection" } },
    });
  });

  it("drops blobs at any depth, cuts long cells, and returns dates as ISO strings", async () => {
    const found = await read("find", {
      collection: "orders",
      where: { id: { in: [O1, O2, O3] } },
      select: {
        description: true,
        meta: true,
        receipt: true,
        createdAt: true,
        customer: { select: { name: true, notes: true, avatar: true } },
      },
    });
    expect(found.omittedFields).toEqual(["receipt", "customer.avatar"]);
    expect(found.rows[0]).toEqual({
      description: "Stoneware dinner set",
      meta: { tag: "gift" },
      createdAt: "2026-11-04T00:00:00.000Z",
      customer: { name: "Priya Natarajan", notes: "x".repeat(1_024) },
    });
    expect(found.rows[1]!.meta).toBe(JSON.stringify({ note: LONG }).slice(0, 1_024));
    expect(found.rows[2]!.description).toBe("x".repeat(1_024));
    expect(found.cutCells).toEqual([
      { path: "rows.0.customer", field: "notes", bytes: 2_000 },
      { path: "rows.1", field: "meta", bytes: JSON.stringify({ note: LONG }).length },
      { path: "rows.1.customer", field: "notes", bytes: 2_000 },
      { path: "rows.2", field: "description", bytes: 2_000 },
    ]);
    // A whole read lifts the cell cap.
    const whole = await read("find", {
      collection: "orders",
      where: { id: { in: [O3] } },
      select: { description: true },
      wholeCells: true,
    });
    expect(whole).toMatchObject({ rows: [{ description: LONG }], cutCells: [] });
    await expect(
      read("aggregate", { collection: "orders", measures: { latest: { max: "createdAt" } } }),
    ).resolves.toEqual({
      collection: "orders",
      rows: [{ latest: "2026-11-04T00:00:00.000Z" }],
    });
    await expect(
      read("distinct", { collection: "orders", field: "createdAt", sort: "asc" }),
    ).resolves.toEqual({
      collection: "orders",
      values: ["2026-10-02T00:00:00.000Z", "2026-11-02T00:00:00.000Z", "2026-11-04T00:00:00.000Z"],
    });
  });

  it("stops a page at the byte bound, and refuses what no page or whole read fits", async () => {
    const page = await read("find", { collection: "pages", select: { id: true, body: true } });
    expect(page.rowCount).toBe(70);
    expect(page.rows.length).toBeGreaterThan(40);
    expect(page.rows.length).toBeLessThan(70);
    expect(page.nextOffset).toBe(page.rows.length);
    expect(JSON.stringify({ revision: 1, outcome: "fetched", ...page }).length).toBeLessThanOrEqual(
      60_000,
    );
    const rest = await read("find", {
      collection: "pages",
      select: { id: true, body: true },
      offset: page.nextOffset,
    });
    expect(rest.nextOffset).toBeNull();
    expect(page.rows.length + rest.rows.length).toBe(70);

    // Without `id`, more rows fit, and the page still measures what it returns.
    const bodies = await read("find", { collection: "pages", select: { body: true } });
    expect(bodies.rows.length).toBeGreaterThanOrEqual(page.rows.length);
    expect(bodies.rows.every((row) => !Object.hasOwn(row, "id"))).toBe(true);
    expect(
      JSON.stringify({ revision: 1, outcome: "fetched", ...bodies }).length,
    ).toBeLessThanOrEqual(60_000);

    // One book whose 70 pages alone pass the page; its id is named though `select` leaves it out.
    await expect(
      refusal(read("find", { collection: "books", select: { title: true, pages: true } })),
    ).resolves.toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { reason: "row-too-large", path: "rows.0", id: BOOK } },
    });
    await expect(
      refusal(
        read("find", {
          collection: "pages",
          where: {},
          select: { id: true, body: true },
          wholeCells: true,
        }),
      ),
    ).resolves.toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { reason: "rows-too-large", path: "rows", rows: 50 } },
    });
    // The whole row is too large, but each of its cells fits: fewer relation rows would read.
    const wholeBook = await refusal(
      read("find", {
        collection: "books",
        where: { id: { equals: BOOK } },
        select: { pages: { select: { body: true }, limit: 70 } },
        wholeCells: true,
      }),
    );
    expect(wholeBook).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { reason: "row-too-large", path: "rows.0", id: BOOK } },
    });
    expect(wholeBook.message).toContain("lower a nested limit");
    await expect(
      read("find", {
        collection: "books",
        where: { id: { equals: BOOK } },
        select: { pages: { select: { body: true }, limit: 40 } },
        wholeCells: true,
      }),
    ).resolves.toMatchObject({ rows: [{ pages: expect.any(Array) }], cutCells: [] });
    await expect(
      refusal(read("distinct", { collection: "pages", field: "body" })),
    ).resolves.toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { reason: "result-too-large", operation: "distinct", path: "values" } },
    });
    await expect(
      refusal(
        read("aggregate", {
          collection: "pages",
          groupBy: ["body"],
          measures: { n: { count: true } },
        }),
      ),
    ).resolves.toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { reason: "result-too-large", operation: "aggregate", path: "rows" } },
    });
  });

  it("refuses cell-too-large only for a cell that passes the bound by itself", async () => {
    const huge = "h".repeat(61_000);
    const [id] = await insertProjectServiceRows(port, binding, {
      collection: "customers",
      data: [{ name: "Huge notes", notes: huge }],
    });
    await expect(
      refusal(
        read("find", {
          collection: "customers",
          where: { id: { equals: id } },
          select: { notes: true },
          wholeCells: true,
        }),
      ),
    ).resolves.toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: {
        params: { reason: "cell-too-large", path: "rows.0", id, field: "notes", bytes: 61_000 },
      },
    });
    // The same cell nested under a relation is named by its path.
    await expect(
      refusal(
        insertProjectServiceRows(port, binding, {
          collection: "orders",
          data: [{ customerId: id, description: "for the huge customer", total: 1 }],
        }).then(([order]) =>
          read("find", {
            collection: "orders",
            where: { id: { equals: order } },
            select: { customer: { select: { name: true, notes: true } } },
            wholeCells: true,
          }),
        ),
      ),
    ).resolves.toMatchObject({
      repair: { params: { reason: "cell-too-large", field: "customer.notes", bytes: 61_000 } },
    });
  });

  describe("Request cost", () => {
    // Each `customer.orders.some` pair is two hops: orders -> customers -> orders.
    const chain = (hops: number): Record<string, unknown> => {
      let where: Record<string, unknown> =
        hops % 2 === 1 ? { name: { equals: "none" } } : { total: { greater_than: 0 } };
      for (let at = hops; at > 0; at -= 1)
        where = at % 2 === 1 ? { customer: where } : { orders: { some: where } };
      return where;
    };
    const ops = [
      ["find", {}],
      ["count", {}],
      ["distinct", { field: "status" }],
      ["aggregate", { measures: { n: { count: true } } }],
    ] as const;
    const refused = async (promise: Promise<unknown>, path: string) =>
      expect(refusal(promise)).resolves.toMatchObject({
        code: "KST_PROJECT_CHANGE_INVALID",
        repair: { id: "fix-project-change", params: { path } },
      });

    it("passes 3 hops on a path and refuses 4, through where, a nested where and or", async () => {
      for (const [operation, extra] of ops) {
        const request = { collection: "orders", ...extra };
        await expect(read(operation, { ...request, where: chain(3) })).resolves.toBeDefined();
        await refused(
          read(operation, { ...request, where: chain(4) }),
          "options.where.customer.orders.some.customer.orders.some",
        );
        await expect(
          read(operation, { ...request, where: { or: [{ total: { equals: 1 } }, chain(3)] } }),
        ).resolves.toBeDefined();
        await refused(
          read(operation, { ...request, where: { or: [{ total: { equals: 1 } }, chain(4)] } }),
          "options.where.or.1.customer.orders.some.customer.orders.some",
        );
      }
      // A select hop counts with the where hops below it.
      await expect(
        read("find", {
          collection: "customers",
          select: {
            orders: { where: { customer: { orders: { some: { total: { greater_than: 0 } } } } } },
          },
        }),
      ).resolves.toBeDefined();
      await refused(
        read("find", {
          collection: "customers",
          select: {
            orders: {
              where: { customer: { orders: { some: { customer: { name: { equals: "x" } } } } } },
            },
          },
        }),
        "options.select.orders.where.customer.orders.some.customer",
      );
    });

    it("passes 8 hops in a request and refuses 9", async () => {
      for (const [operation, extra] of ops) {
        const request = { collection: "orders", ...extra };
        await expect(
          read(operation, { ...request, where: { or: [chain(3), chain(3), chain(2)] } }),
        ).resolves.toBeDefined();
        await refused(
          read(operation, { ...request, where: { or: [chain(3), chain(3), chain(3)] } }),
          "options.where.or.2.customer.orders.some.customer",
        );
      }
    });

    it("bounds limits and their product along a select path", async () => {
      const nested = (limit: unknown) => ({
        collection: "customers",
        select: { orders: { select: { total: true }, limit } },
      });
      await expect(read("find", { ...nested(100), limit: 100 })).resolves.toBeDefined();
      await refused(read("find", { ...nested(100), limit: 101 }), "options.select.orders.limit");
      await expect(read("find", { ...nested(200), limit: 50 })).resolves.toBeDefined();
      await refused(read("find", nested(201)), "options.select.orders.limit");
      await refused(read("find", nested(null)), "options.select.orders.limit");
      // An unstated nested limit is 100; to-one hops multiply by one.
      await expect(
        read("find", {
          collection: "orders",
          limit: 100,
          select: { customer: { select: { orders: { select: { total: true } } } } },
        }),
      ).resolves.toBeDefined();
      await refused(
        read("find", {
          collection: "orders",
          limit: 101,
          select: { customer: { select: { orders: true } } },
        }),
        "options.select.customer.select.orders.limit",
      );
      for (const operation of ["find", "distinct"] as const) {
        const request =
          operation === "find"
            ? { collection: "orders" }
            : { collection: "orders", field: "status" };
        await expect(read(operation, { ...request, limit: 200 })).resolves.toBeDefined();
        await refused(read(operation, { ...request, limit: 201 }), "options.limit");
        await refused(read(operation, { ...request, limit: null }), "options.limit");
      }
      const grouped = {
        collection: "orders",
        groupBy: ["status"],
        measures: { n: { count: true } },
      };
      await expect(read("aggregate", { ...grouped, limit: 200 })).resolves.toBeDefined();
      await refused(read("aggregate", { ...grouped, limit: 201 }), "options.limit");
      await expect(
        read("find", { collection: "orders", where: {}, wholeCells: true, limit: 50 }),
      ).resolves.toBeDefined();
      await refused(
        read("find", { collection: "orders", where: {}, wholeCells: true, limit: 51 }),
        "options.limit",
      );
      await refused(read("find", { collection: "orders", labels: true }), "options.labels");
      await refused(
        read("find", {
          collection: "customers",
          rollups: { n: { from: "orders", on: "customerId", count: true } },
        }),
        "options.rollups",
      );
    });
  });

  describe("inserts", () => {
    const create = (collection: string, data: readonly unknown[]) =>
      insertProjectServiceRows(port, binding, { collection, data });
    const count = async (collection: string) => (await read("count", { collection })).count;

    it("returns ids in input order, and a repeat adds rows with new ids", async () => {
      const data = [{ name: "Ada" }, { name: "Grace" }];
      const ids = await create("customers", data);
      const again = await create("customers", data);
      expect(ids).toHaveLength(2);
      expect(new Set([...ids, ...again]).size).toBe(4);
      const rows = await read("find", {
        collection: "customers",
        where: { id: { in: [...ids, ...again] } },
        select: { id: true, name: true },
      });
      const names = new Map(rows.rows.map((row) => [row.id, row.name]));
      expect([...ids, ...again].map((id) => names.get(id))).toEqual([
        "Ada",
        "Grace",
        "Ada",
        "Grace",
      ]);
    });

    it("writes a replay's recorded ids in place of new ones, and refuses a count that differs", async () => {
      const recorded = [ID(601), ID(602)];
      const ids = await insertProjectServiceRows(
        port,
        binding,
        { collection: "customers", data: [{ name: "Lin" }, { name: "Mo" }] },
        recorded,
      );
      expect(ids).toEqual(recorded);
      const rows = await read("find", {
        collection: "customers",
        where: { id: { in: recorded } },
        select: { id: true, name: true },
      });
      expect(rows.rows.map((row) => [row.id, row.name]).sort()).toEqual([
        [ID(601), "Lin"],
        [ID(602), "Mo"],
      ]);
      // One id for two rows: refused before anything is written, never minted.
      const before = await count("customers");
      await expect(
        insertProjectServiceRows(
          port,
          binding,
          { collection: "customers", data: [{ name: "a" }, { name: "b" }] },
          [ID(603)],
        ),
      ).rejects.toThrow(/1 recorded row id for 2 rows/u);
      expect(await count("customers")).toBe(before);
      // An id twice in the list, or one a row already holds (a turn replayed again): the
      // database refuses the whole write.
      for (const again of [
        [ID(604), ID(604)],
        [ID(605), ID(601)],
      ]) {
        const thrown = await insertProjectServiceRows(
          port,
          binding,
          { collection: "customers", data: [{ name: "a" }, { name: "b" }] },
          again,
        ).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(thrown).toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
        expect(await count("customers")).toBe(before);
      }
    });

    it("writes nothing when the last row breaks a unique or reference rule", async () => {
      const before = await count("orders");
      const order = (code: string, customerId = PRIYA) => ({
        customerId,
        description: "d",
        total: 1,
        code,
      });
      await expect(refusal(create("orders", [order("u1"), order("u1")]))).resolves.toMatchObject({
        code: "KST_UNIQUE_FIELD_CONFLICT",
      });
      await expect(
        refusal(create("orders", [order("r1"), order("r2", ID(999))])),
      ).resolves.toMatchObject({ code: "KST_REFERENCE_CONSTRAINT_VIOLATED" });
      expect(await count("orders")).toBe(before);
    });

    it("names every invalid row under KST_BULK_CREATE_ROWS_INVALID, and refuses an id", async () => {
      const before = await count("orders");
      const rows = [
        { customerId: PRIYA, description: "ok", total: 1 },
        { customerId: PRIYA, description: "no total" },
        { customerId: PRIYA, description: "ok", total: 2 },
        { customerId: PRIYA, description: "bad", total: "three" },
        { id: ID(500), customerId: PRIYA, description: "with id", total: 4 },
        { customerId: PRIYA, description: "bad date", total: 5, createdAt: "2026-02-31" },
      ];
      const refused = await refusal(create("orders", rows));
      expect(refused).toMatchObject({ code: "KST_BULK_CREATE_ROWS_INVALID" });
      const errors = refused.repair!.params!.errors as readonly {
        index: number;
        diagnostic: { code: string; repair?: { params: { path?: string } } };
      }[];
      expect(errors.map(({ index }) => index)).toEqual([1, 3, 4, 5]);
      expect(errors[2]!.diagnostic).toMatchObject({
        code: "KST_COLLECTION_OPERATION_INVALID",
        repair: { params: { path: "options.data.id" } },
      });
      expect(await count("orders")).toBe(before);
    });

    it("keeps what fits KST_BULK_CREATE_ROWS_INVALID's params bound and says how many it left out", async () => {
      const refused = await refusal(
        create(
          "customers",
          Array.from({ length: 300 }, () => ({ name: 7 })),
        ),
      );
      const params = refused.repair!.params as { errors: unknown[]; omitted: number };
      expect(params.errors.length + params.omitted).toBe(300);
      expect(params.omitted).toBeGreaterThan(0);
      expect(JSON.stringify(params).length).toBeLessThanOrEqual(4_096);
    });

    it("decodes dates by declared kind", async () => {
      const ids = await create("orders", [
        { customerId: ELLIOT, description: "2026-11-04", total: 1, createdAt: "2026-11-04" },
        { customerId: ELLIOT, description: "z", total: 2, createdAt: "2026-11-04T10:30:00Z" },
        { customerId: ELLIOT, description: "o", total: 3, createdAt: "2026-11-04T10:30:00+02:00" },
      ]);
      const found = await read("find", {
        collection: "orders",
        where: { id: { in: [...ids] } },
        select: { description: true, createdAt: true },
        sort: [{ total: "asc" }],
      });
      expect(found.rows).toEqual([
        { description: "2026-11-04", createdAt: "2026-11-04T00:00:00.000Z" },
        { description: "z", createdAt: "2026-11-04T10:30:00.000Z" },
        { description: "o", createdAt: "2026-11-04T08:30:00.000Z" },
      ]);
      const refused = await refusal(
        create("orders", [
          { customerId: ELLIOT, description: "no zone", total: 1, createdAt: "2026-11-04T10:30" },
        ]),
      );
      expect(refused).toMatchObject({ code: "KST_BULK_CREATE_ROWS_INVALID" });
    });

    it("inserts rows read back unchanged", async () => {
      const found = await read("find", {
        collection: "orders",
        where: { id: { in: [O1, O2] } },
        select: {
          customerId: true,
          description: true,
          total: true,
          status: true,
          createdAt: true,
          meta: true,
        },
        wholeCells: true,
      });
      const ids = await create("orders", found.rows);
      const copied = await read("find", {
        collection: "orders",
        where: { id: { in: [...ids] } },
        select: {
          customerId: true,
          description: true,
          total: true,
          status: true,
          createdAt: true,
          meta: true,
        },
        wholeCells: true,
      });
      expect(new Set(copied.rows.map((row) => JSON.stringify(row)))).toEqual(
        new Set(found.rows.map((row) => JSON.stringify(row))),
      );
    });

    it("refuses KST_SHAPE_CHANGED_DURING_WRITE once the collection's shape is superseded", async () => {
      const own = await openEngine(engine);
      try {
        const project = createProject(own);
        await project.step(ENTITIES);
        const stale = projectRowsBinding(ENTITIES, shapesOf(ENTITIES));
        const changed = { ...ORDERS, fields: { ...ORDERS.fields, note: OPTIONAL_S } };
        await project.step([CUSTOMERS, changed, SECRETS, BOOKS, PAGES]);
        const customer = await insertProjectServiceRows(own.port(), stale, {
          collection: "customers",
          data: [{ name: "Ada" }],
        });
        await expect(
          refusal(
            insertProjectServiceRows(own.port(), stale, {
              collection: "orders",
              data: [{ customerId: customer[0], description: "d", total: 1 }],
            }),
          ),
        ).resolves.toMatchObject({ code: "KST_SHAPE_CHANGED_DURING_WRITE" });
      } finally {
        await own.close();
      }
    });
  });

  it("refuses a read KST_SHAPE_CHANGED_DURING_WRITE once a shape it reaches is superseded, not only on a failed statement", async () => {
    const NOTES: EntityStatement = {
      stmt: "entity",
      name: "notes",
      fields: { body: S, extra: OPTIONAL_S },
    };
    const TAGS: EntityStatement = { stmt: "entity", name: "tags", fields: { label: S } };
    const later: readonly (readonly [string, EntityStatement, Record<string, unknown>])[] = [
      // Activation retains the dropped column, so a select of it still answers.
      ["drop a field", { ...NOTES, fields: { body: S } }, { body: "a", extra: "x" }],
      // Every column the image names is still there, so only the registry tells.
      ["add a field", { ...NOTES, fields: { ...NOTES.fields, more: OPTIONAL_S } }, { body: "a" }],
    ];
    for (const [label, next, row] of later) {
      const own = await openEngine(engine);
      try {
        const project = createProject(own);
        await project.step([NOTES, TAGS]);
        const stale = projectRowsBinding([NOTES, TAGS], shapesOf([NOTES, TAGS]));
        await insertProjectServiceRows(own.port(), stale, {
          collection: "notes",
          data: [row],
        });
        await insertProjectServiceRows(own.port(), stale, {
          collection: "tags",
          data: [{ label: "t" }],
        });
        await expect(
          readProjectServiceRows(own.port(), stale, "find", { collection: "notes" }),
        ).resolves.toMatchObject({ rows: [row] });
        await project.step([next, TAGS]);
        const reads: readonly (readonly [SnapshotCollectionRead, Record<string, unknown>])[] = [
          ["find", { collection: "notes" }],
          ["find", { collection: "notes", select: { body: true } }],
          ["count", { collection: "notes" }],
          ["distinct", { collection: "notes", field: "body" }],
          ["aggregate", { collection: "notes", measures: { n: { count: true } } }],
        ];
        for (const [operation, request] of reads)
          await expect(
            refusal(readProjectServiceRows(own.port(), stale, operation, request)),
            `${label}: ${operation}`,
          ).resolves.toMatchObject({
            code: "KST_SHAPE_CHANGED_DURING_WRITE",
            repair: { params: { reason: "shape-superseded", entity: "notes" } },
          });
        // An entity whose shape is still the image's reads as before.
        await expect(
          readProjectServiceRows(own.port(), stale, "find", { collection: "tags" }),
        ).resolves.toMatchObject({ rows: [{ label: "t" }] });
      } finally {
        await own.close();
      }
    }
  });

  it("keeps a date's stamp rule on inserts and confirmed updates, and counts a days window", async () => {
    const TICKETS: EntityStatement = {
      stmt: "entity",
      name: "tickets",
      fields: {
        title: S,
        status: { type: { kind: "enum", values: ["Open", "Resolved"] }, default: "Open" },
        resolvedAt: {
          type: { kind: "date" },
          optional: true,
          stampWhen: { field: "status", value: "Resolved" },
        },
        openedAt: { type: { kind: "date" }, optional: true, stampWhen: "create" },
      },
    };
    const own = await openEngine(engine);
    try {
      await createProject(own).step([TICKETS]);
      const tickets = projectRowsBinding([TICKETS], shapesOf([TICKETS]));
      const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
      const before = Date.now();
      const [open, resolved, stale] = await insertProjectServiceRows(own.port(), tickets, {
        collection: "tickets",
        data: [
          { title: "open", resolvedAt: old },
          { title: "resolved", status: "Resolved" },
          { title: "stale", status: "Resolved", resolvedAt: old, openedAt: old },
        ],
      });
      const dates = async () =>
        Object.fromEntries(
          (
            await readProjectServiceRows(own.port(), tickets, "find", {
              collection: "tickets",
              select: { title: true, resolvedAt: true },
            })
          ).rows.map((row) => [row.title, row.resolvedAt]),
        );
      const recent = (value: unknown) =>
        typeof value === "string" && Date.parse(value) >= before && Date.parse(value) <= Date.now();
      const created = await dates();
      expect(created.open).toBeNull();
      expect(recent(created.resolved)).toBe(true);
      expect(created.stale).toBe(old);
      // Each insert takes its creation time unless it gives one.
      const opened = async () =>
        Object.fromEntries(
          (
            await readProjectServiceRows(own.port(), tickets, "find", {
              collection: "tickets",
              select: { title: true, openedAt: true },
            })
          ).rows.map((row) => [row.title, row.openedAt]),
        );
      const first = await opened();
      expect(recent(first.open) && recent(first.resolved)).toBe(true);
      expect(first.stale).toBe(old);
      // A confirmed update writes what its preview decided for each row: `after` with the dates
      // the stamp rules store (`stampedProjectRowUpdate`).
      const confirmed = async (
        ids: readonly string[],
        after: Readonly<Record<string, unknown>>,
      ) => {
        const now = new Date();
        const rows = await readProjectServiceRowsById(own.port(), tickets, "tickets", ids);
        await updateProjectServiceRows(
          own.port(),
          tickets,
          "tickets",
          rows.map((row) => ({
            id: row.id as string,
            after: { ...after, ...stampedProjectRowUpdate(tickets, "tickets", after, row, now) },
          })),
          () => true,
        );
      };
      // A confirmed change of status to Resolved stamps a row without a date and keeps a date.
      await confirmed([open!, resolved!, stale!], { status: "Resolved", openedAt: null });
      // A confirmed update leaves the creation time, whatever it gives for it.
      expect(await opened()).toEqual(first);
      // A data tool's update that names it refuses before its preview, which would show a change
      // the write does not make.
      await expect(
        refusal(
          selectProjectServiceRows(
            own.port(),
            tickets,
            "updateMany",
            { collection: "tickets", where: {}, data: { openedAt: old } },
            10,
          ),
        ),
      ).resolves.toMatchObject({
        code: "KST_COLLECTION_OPERATION_INVALID",
        message: expect.stringContaining('field "openedAt" has stampWhen "create"'),
        repair: { params: { reason: "invalid-value", path: "options.data.openedAt" } },
      });
      const updated = await dates();
      expect(recent(updated.open)).toBe(true);
      expect(updated.resolved).toBe(created.resolved);
      expect(updated.stale).toBe(old);
      const counted = async (where: Readonly<Record<string, unknown>>) =>
        (
          await readProjectServiceRows(own.port(), tickets, "count", {
            collection: "tickets",
            where,
          })
        ).count;
      expect(await counted({ resolvedAt: { days: { from: -6 } } })).toBe(2);
      await confirmed([open!], { status: "Open" });
      expect((await dates()).open).toBeNull();
      expect(await counted({ resolvedAt: { days: { from: -6 } } })).toBe(1);
    } finally {
      await own.close();
    }
  });

  it("names a commit it could not prove apart from a refusal", async () => {
    const own = await openEngine(engine);
    try {
      await createProject(own).step(ENTITIES);
      const real = own.port();
      // A port whose commit succeeds but whose answer is lost, as a dropped connection would.
      const lost: DatabasePort = {
        ...(real.provider === undefined ? {} : { provider: real.provider }),
        async transaction(callback, options) {
          await real.transaction(callback, options);
          throw new Error("connection lost after commit");
        },
        readSnapshot: (callback, signal) => real.readSnapshot(callback, signal),
        previewSnapshot: (preview, callback, signal) =>
          real.previewSnapshot(preview, callback, signal),
        readStatement: (statement) => real.readStatement(statement),
      };
      const count = async (collection: string) =>
        (await readProjectServiceRows(real, binding, "count", { collection })).count;
      const thrown = await insertProjectServiceRows(lost, binding, {
        collection: "customers",
        data: [{ name: "Ada" }, { name: "Grace" }],
      }).catch((error: unknown) => error);
      expect(thrown).toBeInstanceOf(ProjectRowsCommitUnproved);
      expect(projectRowsRefusal(thrown)).toBeUndefined();
      expect(await count("customers")).toBe(2);
      // A unique violation inside the transaction rolls it back before the port could lose anything.
      const [customer] = (
        await readProjectServiceRows(real, binding, "find", {
          collection: "customers",
          select: { id: true },
        })
      ).rows;
      const order = { customerId: customer!.id, description: "d", total: 1, code: "same" };
      await expect(
        refusal(
          insertProjectServiceRows(lost, binding, { collection: "orders", data: [order, order] }),
        ),
      ).resolves.toMatchObject({ code: "KST_UNIQUE_FIELD_CONFLICT" });
      expect(await count("orders")).toBe(0);
    } finally {
      await own.close();
    }
  });
});

/**
 * A refusal's message says what is wrong and what to send next, on live trials' inputs. A read is
 * captured as the snapshot read captures it; an insert refuses before any statement. No database is
 * opened.
 */
describe("a refused request's message names the problem and the next write", () => {
  const NUMBER = { type: { kind: "number" } } as const;
  const PLANT: EntityStatement = {
    stmt: "entity",
    name: "plant",
    fields: {
      name: S,
      potLitres: { ...NUMBER, optional: true },
      price: NUMBER,
      stock: NUMBER,
    },
    title: "name",
  };
  const TICKET: EntityStatement = {
    stmt: "entity",
    name: "ticket",
    fields: {
      title: S,
      requester: S,
      priority: { type: { kind: "enum", values: ["low", "normal", "urgent"] } },
      status: { type: { kind: "enum", values: ["open", "in progress", "resolved"] } },
      createdAt: { type: { kind: "date" }, optional: true },
    },
  };
  const RECIPE: EntityStatement = {
    stmt: "entity",
    name: "recipe",
    fields: { title: S, steps: S, ingredientDetails: { type: { kind: "json" }, optional: true } },
    title: "title",
  };
  const entities = [PLANT, TICKET, RECIPE, CUSTOMERS, ORDERS];
  const binding = projectRowsBinding(entities, shapesOf(entities));
  /** No statement runs before these refusals. */
  const port = undefined as unknown as DatabasePort;

  it("an unknown selected field names the field and lists the collection's fields", async () => {
    // hand-written.plant-stock: data_find select names `potSize`, which plant does not have.
    const refused = await refusal(
      Promise.resolve().then(() =>
        captureCollectionOperation(binding.schema, "find", {
          collection: "plant",
          select: { id: true, name: true, potSize: true, potLitres: true },
        }),
      ),
    );
    expect(refused).toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
      repair: { params: { reason: "unknown-field", path: "options.select.potSize" } },
    });
    expect(refused.message).toBe(
      '"potSize" is not a field of plant (at select.potSize). Its fields: id, name, potLitres, price, stock. Use one of these.',
    );
  });

  it("an unknown key in select or where also lists the relationships, which both take", async () => {
    const fields = "code, createdAt, customerId, description, id, meta, receipt, status, total";
    for (const [part, options] of [
      ["select", { select: { description: true, client: true } }],
      ["where", { where: { client: PRIYA } }],
    ] as const) {
      const refused = await refusal(
        Promise.resolve().then(() =>
          captureCollectionOperation(binding.schema, "find", { collection: "orders", ...options }),
        ),
      );
      expect(refused.repair).toMatchObject({
        params: { reason: "unknown-field", path: `options.${part}.client` },
      });
      expect(refused.message, part).toBe(
        `"client" is not a field of orders (at ${part}.client). Its fields: ${fields}. Its relationships: customer. Use one of these.`,
      );
    }
  });

  it("an unknown data key in a created row names the row, the key and the collection's fields", async () => {
    // default.recipe-box: rows name `ingredients`, which recipe does not have.
    const refused = await refusal(
      insertProjectServiceRows(port, binding, {
        collection: "recipe",
        data: [
          {
            title: "Banana bread",
            steps: "Mix ingredients and bake until golden.",
            ingredients: [
              "f2bb963d-880f-88fa-a82a-454aeddc0a16",
              "5ed1a441-7b07-809f-a3db-d94cde6a5a26",
              "7dd5df72-b03c-8407-b119-5ba110bb36dc",
            ],
          },
          {
            title: "Pancakes",
            steps: "Whisk ingredients and cook on a hot pan.",
            ingredients: [
              "f2bb963d-880f-88fa-a82a-454aeddc0a16",
              "8e0dd945-3e99-87c4-a42c-c945dc67455f",
              "9fe72329-c36e-8924-843e-bac6e9208edc",
            ],
          },
        ],
      }),
    );
    expect(refused.code).toBe("KST_BULK_CREATE_ROWS_INVALID");
    const fieldMessage =
      '"ingredients" is not a field of recipe (at data.ingredients). Its fields: id, ingredientDetails, steps, title. Use one of these.';
    expect(refused.message).toBe(
      `2 of 2 rows for recipe are invalid, so no row was written. data[0]: ${fieldMessage} 1 more row is invalid too. Correct every invalid row and send all 2 rows again in one call.`,
    );
    const errors = refused.repair!.params!.errors as readonly {
      index: number;
      diagnostic: { message: string };
    }[];
    expect(errors.map(({ diagnostic }) => diagnostic.message)).toEqual([
      fieldMessage,
      fieldMessage,
    ]);
  });

  it("a created row's invalid value names the row, the field and what is wrong", async () => {
    // templates-first.support-dashboard: the third row's priority is not one of the enum's values.
    const refused = await refusal(
      insertProjectServiceRows(port, binding, {
        collection: "ticket",
        data: [
          {
            title: "Printer offline in Room 4",
            requester: "Alex Morgan",
            priority: "urgent",
            status: "open",
          },
          {
            title: "Email access issue",
            requester: "Jamie Lee",
            priority: "normal",
            status: "in progress",
          },
          {
            title: "VPN connection drops",
            requester: "Sam Patel",
            priority: "high",
            status: "resolved",
          },
          { title: "New laptop setup", requester: "Taylor Chen", priority: "low", status: "open" },
        ],
      }),
    );
    expect(refused.code).toBe("KST_BULK_CREATE_ROWS_INVALID");
    expect(refused.message).toBe(
      '1 of 4 rows for ticket is invalid, so no row was written. data[2]: field "priority" is not a member of {low, normal, urgent}. Correct every invalid row and send all 4 rows again in one call.',
    );
  });

  it("a to-one relationship's name in a created row says to send its stored key", async () => {
    const refused = await refusal(
      insertProjectServiceRows(port, binding, {
        collection: "orders",
        data: [{ customer: PRIYA, description: "Tea set", total: 185 }],
      }),
    );
    expect(refused.repair!.params!.errors).toMatchObject([
      { index: 0, diagnostic: { repair: { params: { storedKey: "customerId" } } } },
    ]);
    expect(refused.message).toBe(
      '1 of 1 row for orders is invalid, so no row was written. data[0]: "customer" is a relationship of orders, not a field: send the related row\'s id as "customerId". Correct it and send it again.',
    );
  });

  it("a long message keeps within the diagnostic message bound", async () => {
    const wide: EntityStatement = {
      stmt: "entity",
      name: "wide",
      fields: Object.fromEntries(
        Array.from({ length: 80 }, (_, index) => [`field${String(index).padStart(3, "0")}`, S]),
      ),
    };
    const wideBinding = projectRowsBinding([wide], shapesOf([wide]));
    const read = await refusal(
      Promise.resolve().then(() =>
        captureCollectionOperation(wideBinding.schema, "find", {
          collection: "wide",
          select: { ["x".repeat(400)]: true },
        }),
      ),
    );
    expect(new TextEncoder().encode(read.message).byteLength).toBeLessThanOrEqual(512);
    expect(read.message).toMatch(/, and \d+ more\. Use one of these\.$/);
    const created = await refusal(
      insertProjectServiceRows(port, wideBinding, {
        collection: "wide",
        data: [{ ["y".repeat(400)]: "v" }, { ["z".repeat(400)]: "v" }],
      }),
    );
    expect(new TextEncoder().encode(created.message).byteLength).toBeLessThanOrEqual(512);
    expect(created.message).toMatch(/send all 2 rows again in one call\.$/);
    // A cut never splits a surrogate pair: four-byte characters fill the name and the row's message.
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
    const wideRead = await refusal(
      Promise.resolve().then(() =>
        captureCollectionOperation(wideBinding.schema, "find", {
          collection: "wide",
          select: { ["\u{1F600}".repeat(400)]: true },
        }),
      ),
    );
    expect(wideRead.message.startsWith(`"${"\u{1F600}".repeat(64)}" is not a field`)).toBe(true);
    const wideCreated = await refusal(
      insertProjectServiceRows(port, wideBinding, {
        collection: "wide",
        data: [{ ["\u{1F600}".repeat(400)]: "v" }, { ["z".repeat(400)]: "v" }],
      }),
    );
    for (const message of [wideRead.message, wideCreated.message]) {
      expect(new TextEncoder().encode(message).byteLength).toBeLessThanOrEqual(512);
      expect(message).not.toMatch(lone);
    }
    expect(wideCreated.message).toMatch(/\.\.\. 1 more row is invalid too\./);
  });

  it("a batch trimmed to its params bound keeps the message that counts every invalid row", async () => {
    const refused = await refusal(
      insertProjectServiceRows(port, binding, {
        collection: "plant",
        data: Array.from({ length: 300 }, () => ({ name: "Thyme", price: "cheap", stock: 3 })),
      }),
    );
    const params = refused.repair!.params as {
      errors: { diagnostic: { message: string } }[];
      omitted: number;
    };
    expect(params.omitted).toBeGreaterThan(0);
    expect(params.errors.length + params.omitted).toBe(300);
    expect(refused.message).toBe(
      `300 of 300 rows for plant are invalid, so no row was written. data[0]: ${params.errors[0]!.diagnostic.message.replace(/\.?$/u, ".")} 299 more rows are invalid too. Correct every invalid row and send all 300 rows again in one call.`,
    );
  });
});

/**
 * The worst read the Request cost limits allow, on SQLite, which runs statements on the service
 * thread: 20,000 orders, each customer with 10. Opt-in: it records a measurement.
 */
describe.runIf(process.env.KARST_RECORD_MEASUREMENTS === "1")(
  "worst allowed read on SQLite",
  () => {
    it("is timed with the event loop's longest block", { timeout: 600_000 }, async () => {
      const database = await openEngine("SQLite");
      try {
        await createProject(database).step(ENTITIES);
        const binding = projectRowsBinding(ENTITIES, shapesOf(ENTITIES));
        const port = database.port();
        const customers = 2_000;
        for (let start = 0; start < customers; start += 500)
          await insertProjectServiceRows(port, binding, {
            collection: "customers",
            data: Array.from({ length: 500 }, (_, index) => ({ name: `c${start + index}` })),
          });
        const rows = (await port.readSnapshot(async (session) =>
          (await binding.image.snapshotBinder.bind(session)).readCollection("find", {
            collection: "customers",
            select: { id: true },
            limit: null,
          }),
        )) as readonly { readonly id: string }[];
        const ids = rows.map((row) => row.id);
        for (let start = 0; start < 20_000; start += 500)
          await insertProjectServiceRows(port, binding, {
            collection: "orders",
            data: Array.from({ length: 500 }, (_, index) => ({
              customerId: ids[Math.floor((start + index) / 10)]!,
              description: `order ${start + index}`,
              total: start + index,
            })),
          });
        // A three-hop branch that matches nothing, so no subquery stops early.
        const branch = {
          customer: { orders: { some: { customer: { name: { equals: "none" } } } } },
        };
        const twoHops = { customer: { orders: { some: { total: { less_than: 0 } } } } };
        const worst: readonly (readonly [
          string,
          SnapshotCollectionRead,
          Record<string, unknown>,
        ])[] = [
          [
            "count, or of 3+3+2 hops",
            "count",
            { collection: "orders", where: { or: [branch, branch, twoHops] } },
          ],
          [
            "find with its count, limit 200, or of 3+3+2 hops",
            "find",
            { collection: "orders", limit: 200, where: { or: [branch, branch, twoHops] } },
          ],
          [
            "find of 100 x 100, 3 hops in each nested where",
            "find",
            {
              collection: "customers",
              limit: 100,
              where: {
                orders: { some: { customer: { orders: { some: { total: { less_than: 0 } } } } } },
              },
              select: {
                name: true,
                orders: {
                  limit: 100,
                  select: { total: true },
                  where: { customer: { orders: { some: { total: { less_than: 0 } } } } },
                },
              },
            },
          ],
        ];
        for (const [label, operation, request] of worst) {
          // The longest gap between ticks of a 1 ms interval is the longest the loop was blocked.
          let last = performance.now();
          let longest = 0;
          const tick = setInterval(() => {
            const now = performance.now();
            longest = Math.max(longest, now - last);
            last = now;
          }, 1);
          const started = performance.now();
          await readProjectServiceRows(port, binding, operation, request);
          const wall = performance.now() - started;
          clearInterval(tick);
          longest = Math.max(longest, performance.now() - last);
          console.log(
            `[project-rows] ${label}: wall ${wall.toFixed(0)} ms, longest event-loop block ${longest.toFixed(0)} ms`,
          );
        }
      } finally {
        await database.close();
      }
    });
  },
);

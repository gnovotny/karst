import { AsyncResource } from "node:async_hooks";
import { PGlite } from "@electric-sql/pglite";
import type { EntityStatement } from "@karst/nf-core";
import { sql } from "drizzle-orm";
import pg from "pg";
import { openSharedTestPostgresDatabase } from "../../../scripts/test-postgres-database";
import { drizzle as pgliteDrizzle } from "drizzle-orm/pglite";
import {
  boolean,
  doublePrecision,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  captureCollectionOperation,
  executeCollectionOperation,
  prepareCollectionDatabase,
  runInstalledCollectionOperation,
  type CollectionOperationPort,
} from "../src/collection-runtime";
import { collectionDialect } from "../src/collection-dialect-pg";
import { transaction } from "../src/collection-authoring";
import {
  commitModeOf,
  connect,
  createStandaloneCollectionPort,
  declareCommitMode,
  installStandaloneCollectionDatabase,
  runInRequestScope,
  wrapServerFunctionInvocation,
  type StandaloneCollectionSchema,
  type StandaloneDatabase,
} from "../src/standalone-postgres";

const users = pgTable("users", { id: uuid().primaryKey(), name: text().notNull(), team: text() });
const tasks = pgTable("tasks", {
  id: uuid().primaryKey(),
  title: text("$1").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }),
  ownerId: uuid("owner_id"),
  status: text().default("open"),
  stock: doublePrecision(),
  attachment: jsonb(),
  points: doublePrecision(),
});
const kinds = pgTable("kinds", {
  id: uuid().primaryKey(),
  label: text(),
  amount: doublePrecision(),
  flag: boolean(),
  at: timestamp({ withTimezone: true }),
  state: text(),
  ownerId: uuid("owner_id"),
  doc: jsonb(),
  file: jsonb(),
});
const usersEntity: EntityStatement = {
  stmt: "entity",
  name: "users",
  fields: {
    name: { type: { kind: "string" } },
    team: { type: { kind: "string" }, optional: true },
  },
};
const tasksEntity: EntityStatement = {
  stmt: "entity",
  name: "tasks",
  fields: {
    title: { type: { kind: "string" } },
    createdAt: { type: { kind: "date" }, optional: true },
    ownerId: { type: { kind: "reference", entity: "users" }, optional: true },
    status: { type: { kind: "enum", values: ["open", "done"] }, default: "open" },
    stock: { type: { kind: "number" }, optional: true },
    attachment: { type: { kind: "blob" }, optional: true },
    points: { type: { kind: "number" }, optional: true },
  },
};
const kindsEntity: EntityStatement = {
  stmt: "entity",
  name: "kinds",
  fields: {
    label: { type: { kind: "string" }, optional: true },
    amount: { type: { kind: "number" }, optional: true },
    flag: { type: { kind: "boolean" }, optional: true },
    at: { type: { kind: "date" }, optional: true },
    state: { type: { kind: "enum", values: ["open", "done"] }, optional: true },
    ownerId: { type: { kind: "reference", entity: "users" }, optional: true },
    doc: { type: { kind: "json" }, optional: true },
    file: { type: { kind: "blob" }, optional: true },
  },
};
const input: StandaloneCollectionSchema = {
  entities: [usersEntity, tasksEntity, kindsEntity],
  tables: { users, tasks, kinds },
  collectionSchema: {
    generation: "standalone-test",
    collections: {
      users: {
        key: "users",
        entity: "users",
        physicalTable: "public.users",
        title: "name",
        relations: {
          tasks: {
            target: "tasks",
            sourceField: "id",
            targetField: "ownerId",
            cardinality: "many",
          },
        },
        fields: {
          id: { kind: "uuid", physicalName: "id" },
          name: { kind: "text", physicalName: "name", required: true },
          team: { kind: "text", physicalName: "team" },
        },
      },
      kinds: {
        key: "kinds",
        entity: "kinds",
        physicalTable: "public.kinds",
        relations: {
          owner: { target: "users", sourceField: "ownerId", targetField: "id", cardinality: "one" },
        },
        fields: {
          id: { kind: "uuid", physicalName: "id" },
          label: { kind: "text", physicalName: "label" },
          amount: { kind: "number", physicalName: "amount" },
          flag: { kind: "boolean", physicalName: "flag" },
          at: { kind: "date", physicalName: "at" },
          state: { kind: "enum", physicalName: "state", enumValues: ["open", "done"] },
          ownerId: { kind: "reference", physicalName: "owner_id" },
          doc: { kind: "json", physicalName: "doc" },
          file: { kind: "blob", physicalName: "file" },
        },
      },
      tasks: {
        key: "tasks",
        entity: "tasks",
        physicalTable: "public.tasks",
        relations: {
          owner: { target: "users", sourceField: "ownerId", targetField: "id", cardinality: "one" },
        },
        fields: {
          id: { kind: "uuid", physicalName: "id" },
          title: { kind: "text", physicalName: "$1", required: true },
          createdAt: { kind: "date", physicalName: "created_at" },
          ownerId: { kind: "reference", physicalName: "owner_id" },
          status: {
            kind: "enum",
            physicalName: "status",
            default: "open",
            enumValues: ["open", "done"],
          },
          stock: { kind: "number", physicalName: "stock" },
          attachment: { kind: "blob", physicalName: "attachment" },
          points: { kind: "number", physicalName: "points" },
        },
      },
    },
  },
};
const run = (method: Parameters<typeof runInstalledCollectionOperation>[0], options: unknown) =>
  runInstalledCollectionOperation<Record<string, unknown>>(method, options);
const blob = { ref: `sha256-${"a".repeat(64)}` };
let client: PGlite;
let database: ReturnType<typeof pgliteDrizzle>;
const tableDdl = `
    create table users (id uuid primary key default gen_random_uuid(), name text not null, team text);
    create table tasks (id uuid primary key default gen_random_uuid(), "$1" text not null, created_at timestamptz,
      owner_id uuid references users(id), status text default 'open', stock double precision, attachment jsonb, points double precision,
      constraint karst_blob_unavailable_tasks_attachment check (attachment is null));
    alter table users add constraint users_team_unique unique (team);
    create table user_links (id uuid primary key references users(id), team text references users(team));
    create table kinds (id uuid primary key, label text, amount double precision, flag boolean, at timestamptz, state text,
      owner_id uuid references users(id), doc jsonb, file jsonb,
      constraint karst_blob_unavailable_kinds_file check (file is null));
  `;
beforeAll(async () => {
  client = new PGlite();
  await client.exec(tableDdl);
  database = pgliteDrizzle({ client });
  installStandaloneCollectionDatabase(database, input);
});
afterAll(async () => {
  await client?.close();
});

/** The same reads on both standalone drivers: `pg` leaves a date a string here, and PGlite too. */
async function expectGroupedReads(): Promise<void> {
  const first = new Date("2026-05-01T00:00:00.000Z");
  const last = new Date("2026-06-01T00:00:00.000Z");
  const owner = await run("create", { collection: "users", data: { name: "Grouped" } });
  const where = { owner: { name: { equals: "Grouped" } } };
  await run("createMany", {
    collection: "tasks",
    data: [
      { title: "Group A", ownerId: owner.id, status: "open", points: 1.5, createdAt: first },
      { title: "Group B", ownerId: owner.id, status: "open", points: 2.25, createdAt: last },
      { title: "Group C", ownerId: owner.id, status: "done", points: 8 },
    ],
  });
  expect(
    await run("aggregate", {
      collection: "tasks",
      where,
      groupBy: ["status"],
      measures: {
        tasks: { count: true },
        total: { sum: "points" },
        mean: { average: "points" },
        first: { min: "createdAt" },
        last: { max: "createdAt" },
      },
      sort: [{ total: "desc" }],
    }),
  ).toStrictEqual([
    { status: "done", tasks: 1, total: 8, mean: 8, first: null, last: null },
    { status: "open", tasks: 2, total: 3.75, mean: 1.875, first, last },
  ]);
  expect(
    await run("aggregate", {
      collection: "tasks",
      where,
      measures: { tasks: { count: true }, total: { sum: "points" } },
    }),
  ).toStrictEqual([{ tasks: 3, total: 11.75 }]);
  expect(await run("distinct", { collection: "tasks", field: "status", where })).toStrictEqual([
    "done",
    "open",
  ]);
  expect(await run("distinct", { collection: "tasks", field: "createdAt", where })).toStrictEqual([
    first,
    last,
    null,
  ]);
  expect(
    await run("distinct", {
      collection: "tasks",
      field: "createdAt",
      where: { and: [where, { createdAt: { exists: true } }] },
      sort: "desc",
      limit: 1,
    }),
  ).toStrictEqual([last]);
  await run("removeMany", { collection: "tasks", where });
  await run("remove", { collection: "users", id: owner.id });
}

/** A write's result against a `findById`, on either standalone driver, with the port's reads counted. */
async function expectWriteRows(driver: StandaloneDatabase): Promise<void> {
  const prepared = prepareCollectionDatabase(
    input.collectionSchema,
    input.tables,
    collectionDialect,
  );
  const bound = createStandaloneCollectionPort(driver, input);
  let reads = 0;
  const port: CollectionOperationPort = {
    ...bound,
    query: (statement) => {
      reads += 1;
      return bound.query(statement);
    },
  };
  const execute = (method: Parameters<typeof captureCollectionOperation>[1], options: unknown) =>
    executeCollectionOperation(
      prepared,
      captureCollectionOperation(input.collectionSchema, method, options),
      port,
    ) as Promise<Record<string, unknown>>;
  const read = (id: unknown) => run("findById", { collection: "kinds", id });
  const owner = await run("create", { collection: "users", data: { name: "Kinds" } });
  const created = await execute("create", {
    collection: "kinds",
    data: {
      label: "text",
      amount: 1.5,
      flag: true,
      at: new Date(86400000),
      state: "open",
      ownerId: owner.id,
      doc: { b: [1, null], a: "" },
    },
  });
  expect(created.at).toBeInstanceOf(Date);
  expect(created).toStrictEqual(await read(created.id));
  const id = created.id;
  const incremented = await execute("update", {
    collection: "kinds",
    id,
    data: { amount: { $inc: 1 }, flag: false },
  });
  expect(incremented).toMatchObject({ amount: 2.5, flag: false });
  expect(incremented).toStrictEqual(await read(id));
  const nulled = await execute("update", {
    collection: "kinds",
    id,
    data: {
      label: null,
      amount: null,
      flag: null,
      at: null,
      state: null,
      ownerId: null,
      doc: null,
      file: null,
    },
  });
  expect(nulled).toStrictEqual(await read(id));
  const updated = await execute("update", {
    collection: "kinds",
    id,
    data: { label: "x", amount: 2, at: new Date(1), ownerId: owner.id },
    select: { amount: true, at: true },
  });
  expect(updated).toStrictEqual({ amount: 2, at: new Date(1) });
  const beforeRemove = await read(id);
  expect(reads).toBe(0);
  await expect(
    execute("create", { collection: "kinds", data: { file: blob } }),
  ).rejects.toMatchObject({ code: "KST_STANDALONE_BLOB_WRITE" });
  // A guard is the delete's own condition: a hidden row stays, and a miss is no row.
  const guarded = (guard: Readonly<Record<string, unknown>>) =>
    port.remove(
      input.collectionSchema.collections.kinds!,
      id as string,
      captureCollectionOperation(input.collectionSchema, "remove", { collection: "kinds", id }),
      ["label"],
      guard,
    );
  await expect(guarded({ owner: { name: { equals: "Hidden" } } })).resolves.toBeUndefined();
  expect(await read(id)).toStrictEqual(beforeRemove);
  await expect(guarded({ owner: { name: { equals: "Kinds" } } })).resolves.toStrictEqual({
    id,
    label: "x",
  });
  expect(await read(id)).toBeNull();
  const removable = await execute("create", { collection: "kinds", data: { label: "gone" } });
  const whole = await read(removable.id);
  expect(await execute("remove", { collection: "kinds", id: removable.id })).toStrictEqual(whole);
  expect(reads).toBe(0);
  // A relation reads, around the write.
  const related = await execute("create", {
    collection: "kinds",
    data: { label: "related", ownerId: owner.id },
    select: { label: true, owner: { select: { name: true } } },
  });
  expect(related).toStrictEqual({ label: "related", owner: { name: "Kinds" } });
  expect(reads).toBe(1);
  await run("removeMany", { collection: "kinds", where: { label: { equals: "related" } } });
  await run("remove", { collection: "users", id: owner.id });
}

describe("standalone collection database", () => {
  it("returns a write's row from its own statement", async () => {
    await expectWriteRows(database as unknown as StandaloneDatabase);
  });

  it("runs aggregate and distinct through the exported port", async () => {
    await expectGroupedReads();
  });

  it("creates prepared rows, selects a relation, and updates matching rows", async () => {
    const owner = await run("create", { collection: "users", data: { name: "Ada" } });
    const task = await run("create", {
      collection: "tasks",
      data: { title: "Write", ownerId: owner.id, createdAt: new Date("2026-10-07T12:00:00.000Z") },
    });
    expect(task).toMatchObject({
      title: "Write",
      status: "open",
      createdAt: new Date("2026-10-07T12:00:00.000Z"),
    });
    expect(typeof task.id).toBe("string");
    expect(
      await run("findById", {
        collection: "tasks",
        id: task.id,
        select: { title: true, owner: { select: { name: true } } },
      }),
    ).toEqual({ title: "Write", owner: { name: "Ada" } });
    expect(
      await run("find", {
        collection: "tasks",
        where: { id: { equals: task.id } },
        labels: true,
        select: { title: true, ownerId: true },
      }),
    ).toEqual([
      {
        title: "Write",
        ownerId: owner.id,
        _label: task.id,
        _labels: { ownerId: { label: "Ada", collection: "users", field: "name" } },
      },
    ]);
    // The driver returns timestamp text; the collection reader decodes it at the root and inside relations.
    expect(
      await run("findById", {
        collection: "users",
        id: owner.id,
        select: { name: true, tasks: { select: { title: true, createdAt: true } } },
      }),
    ).toStrictEqual({
      name: "Ada",
      tasks: [{ title: "Write", createdAt: new Date("2026-10-07T12:00:00.000Z") }],
    });
    expect(
      await run("updateMany", {
        collection: "tasks",
        where: { title: { equals: "Write" } },
        data: { status: "done" },
      }),
    ).toEqual({ count: 1 });
  });

  it("writes under update's where as one statement, with relation filters", async () => {
    const owner = await run("create", { collection: "users", data: { name: "Guard owner" } });
    const task = await run("create", {
      collection: "tasks",
      data: { title: "Guarded", ownerId: owner.id, createdAt: new Date(1000) },
    });
    const pay = (where: unknown, data: unknown = { status: "done" }) =>
      run("update", { collection: "tasks", id: task.id, where, data });
    const missed = { code: "KST_WRITE_TARGET_STALE", repair: { id: "refresh-row-and-retry" } };
    await expect(pay({ status: { equals: "done" } })).rejects.toMatchObject(missed);
    await expect(pay({ owner: { name: { equals: "Someone else" } } })).rejects.toMatchObject(
      missed,
    );
    await expect(pay({ createdAt: { greater_than: new Date(2000) } })).rejects.toMatchObject(
      missed,
    );
    await expect(pay({ status: { equals: "done" } }, {})).rejects.toMatchObject(missed);
    expect(await run("findById", { collection: "tasks", id: task.id })).toMatchObject({
      status: "open",
    });
    // A renamed physical column binds through the same statement.
    await expect(
      pay({ owner: { name: { equals: "Guard owner" } }, createdAt: { equals: new Date(1000) } }),
    ).resolves.toMatchObject({ id: task.id, status: "done" });
    // The guard's field changed, so the return read cannot apply it: this row no longer matches it.
    await expect(
      run("update", {
        collection: "tasks",
        id: task.id,
        where: { status: { equals: "done" } },
        data: { status: "open", title: "Reopened" },
        select: { title: true, status: true },
      }),
    ).resolves.toEqual({ title: "Reopened", status: "open" });
    await expect(pay({ status: { equals: "open" } }, {})).resolves.toMatchObject({
      status: "open",
    });
    await run("remove", { collection: "tasks", id: task.id });
    await run("remove", { collection: "users", id: owner.id });
  });

  it("increments in the one write statement, counting a null as zero", async () => {
    const task = await run("create", { collection: "tasks", data: { title: "Counted" } });
    const increment = (data: unknown, where?: unknown) =>
      run("update", {
        collection: "tasks",
        id: task.id,
        ...(where === undefined ? {} : { where }),
        data,
        select: { stock: true, status: true },
      });
    await expect(increment({ stock: { $inc: 2 } })).resolves.toEqual({ stock: 2, status: "open" });
    await expect(increment({ stock: { $inc: -1 }, status: "done" })).resolves.toEqual({
      stock: 1,
      status: "done",
    });
    await expect(
      increment({ stock: { $inc: -1 } }, { stock: { greater_than: 0 } }),
    ).resolves.toEqual({ stock: 0, status: "done" });
    await expect(
      increment({ stock: { $inc: -1 } }, { stock: { greater_than: 0 } }),
    ).rejects.toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
    await expect(
      run("updateMany", {
        collection: "tasks",
        where: { id: { equals: task.id } },
        data: { stock: { $inc: 5 } },
      }),
    ).resolves.toEqual({ count: 1 });
    expect(await run("findById", { collection: "tasks", id: task.id })).toMatchObject({ stock: 5 });
    await expect(increment({ title: { $inc: 1 } })).rejects.toMatchObject({
      code: "KST_COLLECTION_OPERATION_INVALID",
    });
    await expect(
      run("create", { collection: "tasks", data: { title: "No", stock: { $inc: 1 } } }),
    ).rejects.toMatchObject({ code: "KST_COLLECTION_OPERATION_INVALID" });
    await expect(
      run("update", {
        collection: "tasks",
        id: globalThis.crypto.randomUUID(),
        data: { stock: { $inc: 1 } },
      }),
    ).rejects.toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
    await run("update", { collection: "tasks", id: task.id, data: { stock: 1e308 } });
    await expect(increment({ stock: { $inc: 1e308 } })).rejects.toMatchObject({
      cause: { code: "22003" },
    });
    expect(await run("findById", { collection: "tasks", id: task.id })).toMatchObject({
      stock: 1e308,
    });
    await run("remove", { collection: "tasks", id: task.id });
  });

  it("keeps an earlier write in the request when a caught guard misses", async () => {
    const task = await run("create", { collection: "tasks", data: { title: "Caught guard" } });
    await expect(
      database.transaction(async (tx) => {
        const scoped = createStandaloneCollectionPort(tx, input);
        const update = (options: unknown) =>
          scoped.transaction((port) =>
            executeCollectionOperation(
              prepareCollectionDatabase(input.collectionSchema, input.tables, collectionDialect),
              captureCollectionOperation(input.collectionSchema, "update", options),
              port,
            ),
          );
        await update({ collection: "tasks", id: task.id, data: { title: "Kept" } });
        await expect(
          update({
            collection: "tasks",
            id: task.id,
            where: { status: { equals: "done" } },
            data: { title: "Lost" },
          }),
        ).rejects.toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
      }),
    ).resolves.toBeUndefined();
    expect(await run("findById", { collection: "tasks", id: task.id })).toMatchObject({
      title: "Kept",
    });
    await run("remove", { collection: "tasks", id: task.id });
  });

  it("refuses invalid logical writes and guards required fields in ordinary Drizzle writes", async () => {
    await expect(run("create", { collection: "tasks", data: {} })).rejects.toMatchObject({
      code: "KST_REQUIRED_FIELD_MISSING",
    });
    // @ts-expect-error Deliberately bypass required-field typing to verify the database constraint.
    await expect(database.insert(tasks).values({ id: crypto.randomUUID() })).rejects.toMatchObject({
      cause: { code: "23502" },
    });
    const row = await run("create", { collection: "tasks", data: { title: "Validate" } });
    await expect(
      run("update", { collection: "tasks", id: row.id, data: { status: "invalid" } }),
    ).rejects.toMatchObject({ code: "KST_ENUM_VALUE_INVALID" });
    expect(await run("findById", { collection: "tasks", id: row.id })).toMatchObject({
      status: "open",
    });
  });

  it("rolls back earlier bulk deletes and updates when a later row violates a foreign key", async () => {
    const first = "00000000-0000-4000-8000-000000000001";
    const later = "00000000-0000-4000-8000-000000000002";
    await database.insert(users).values([
      { id: first, name: "bulk-first", team: "bulk-first" },
      { id: later, name: "bulk-later", team: "bulk-later" },
    ]);
    await client.query("insert into user_links values ($1,$2)", [later, "bulk-later"]);
    await expect(
      run("removeMany", { collection: "users", where: { name: { contains: "bulk-" } } }),
    ).rejects.toMatchObject({
      code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
      repair: { params: { reason: "restrict-delete", targetEntity: "users", targetId: later } },
    });
    expect(
      await run("count", { collection: "users", where: { name: { contains: "bulk-" } } }),
    ).toBe(2);
    await expect(
      run("updateMany", {
        collection: "users",
        where: { name: { contains: "bulk-" } },
        data: { team: null },
      }),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
    expect(
      await run("count", { collection: "users", where: { name: { contains: "bulk-" } } }),
    ).toBe(2);
    expect(await database.select({ team: users.team }).from(users).orderBy(users.id)).toEqual([
      { team: "bulk-first" },
      { team: "bulk-later" },
      { team: null },
    ]);
  });

  it("refuses blobs through logical operations, plain builders and raw execute", async () => {
    await expect(
      run("create", { collection: "tasks", data: { title: "Blob", attachment: blob } }),
    ).rejects.toMatchObject({ code: "KST_STANDALONE_BLOB_WRITE" });
    await expect(
      database.insert(tasks).values({ id: crypto.randomUUID(), title: "Blob", attachment: blob }),
    ).rejects.toMatchObject({ code: "KST_STANDALONE_BLOB_WRITE" });
    const row = await run("create", { collection: "tasks", data: { title: "No blob" } });
    await expect(database.update(tasks).set({ attachment: blob })).rejects.toMatchObject({
      code: "KST_STANDALONE_BLOB_WRITE",
    });
    await expect(
      database.execute(
        sql`update tasks set attachment = ${JSON.stringify(blob)}::jsonb where id = ${row.id}`,
      ),
    ).rejects.toMatchObject({ code: "KST_STANDALONE_BLOB_WRITE" });
  });

  it("leaves startup lazy and refuses every data path without DATABASE_URL", async () => {
    const db = connect(input, { connectionString: "" });
    await expect(run("find", { collection: "tasks" })).rejects.toMatchObject({
      code: "KST_STANDALONE_DATABASE_UNAVAILABLE",
    });
    await expect(
      run("create", { collection: "tasks", data: { title: "Offline" } }),
    ).rejects.toMatchObject({ code: "KST_STANDALONE_DATABASE_UNAVAILABLE" });
    await expect(db.select().from(tasks)).rejects.toMatchObject({
      code: "KST_STANDALONE_DATABASE_UNAVAILABLE",
    });
    await expect(db.execute(sql`select 1`)).rejects.toMatchObject({
      code: "KST_STANDALONE_DATABASE_UNAVAILABLE",
    });
    await db.$client.end();
  });
});

it("connects configured PostgreSQL for logical calls, native builders and raw blob refusals", async () => {
  const fixture = await openSharedTestPostgresDatabase(pg.Client);
  const connectionString = `postgresql://${fixture.config.user}@${fixture.config.host}:${fixture.config.port}/${fixture.config.database}`;
  const db = connect(input, { connectionString });
  try {
    await db.execute(sql.raw(tableDdl));
    const createdAt = new Date("2026-10-07T12:00:00.000Z");
    const owner = await run("create", { collection: "users", data: { name: "Ada" } });
    const row = await run("create", {
      collection: "tasks",
      data: { title: "PostgreSQL", createdAt, ownerId: owner.id },
    });
    expect(row).toMatchObject({ title: "PostgreSQL", createdAt });
    expect(await db.select({ title: tasks.title }).from(tasks)).toEqual([{ title: "PostgreSQL" }]);
    expect(await run("findById", { collection: "tasks", id: row.id })).toMatchObject({ createdAt });
    expect(
      await run("findById", {
        collection: "users",
        id: owner.id,
        select: { tasks: { select: { createdAt: true } } },
      }),
    ).toStrictEqual({ tasks: [{ createdAt }] });
    expect(
      await run("findById", {
        collection: "tasks",
        id: row.id,
        labels: true,
        select: { createdAt: true, ownerId: true },
      }),
    ).toStrictEqual({
      createdAt,
      ownerId: owner.id,
      _label: row.id,
      _labels: { ownerId: { label: "Ada", collection: "users", field: "name" } },
    });
    await expectGroupedReads();
    await expectWriteRows(db as unknown as StandaloneDatabase);
    await expect(
      db.insert(tasks).values({ id: crypto.randomUUID(), title: "Blob", attachment: blob }),
    ).rejects.toMatchObject({ code: "KST_STANDALONE_BLOB_WRITE" });
    await expect(db.update(tasks).set({ attachment: blob })).rejects.toMatchObject({
      code: "KST_STANDALONE_BLOB_WRITE",
    });
    await expect(
      db.execute(sql`update tasks set attachment = ${JSON.stringify(blob)}::jsonb`),
    ).rejects.toMatchObject({ code: "KST_STANDALONE_BLOB_WRITE" });
  } finally {
    await db.$client.end();
    await fixture.close();
  }
}, 20_000);

// One exported request's collection operations and `drizzle` share a
// transaction that begins on the first statement and settles when the handler returns.
describe("standalone request scope", () => {
  let fixture: Awaited<ReturnType<typeof openSharedTestPostgresDatabase>>;
  let db: ReturnType<typeof connect>;
  let connects = 0;
  const http = {
    kind: "http",
    method: "POST",
    path: "/api/users",
    file: "src/routes/api/users.ts",
    export: "POST",
  } as const;
  const names = async () =>
    (await db.select({ name: users.name }).from(users).orderBy(users.name)).map((row) => row.name);
  beforeAll(async () => {
    fixture = await openSharedTestPostgresDatabase(pg.Client);
    db = connect(input, {
      connectionString: `postgresql://${fixture.config.user}@${fixture.config.host}:${fixture.config.port}/${fixture.config.database}`,
    });
    await db.execute(sql.raw(tableDdl));
    const pool = (db.$client as unknown as { pool: pg.Pool }).pool;
    const checkout = pool.connect.bind(pool);
    pool.connect = ((...args: Parameters<typeof checkout>) => {
      connects += 1;
      return checkout(...args);
    }) as typeof pool.connect;
  });
  afterAll(async () => {
    await db?.$client.end();
    await fixture?.close();
  });

  it("rolls back every write of a throwing handler and commits a returning one", async () => {
    await expect(
      runInRequestScope(http, async () => {
        await run("create", { collection: "users", data: { name: "scope-a" } });
        await db.insert(users).values({ id: crypto.randomUUID(), name: "scope-b" });
        throw new Error("handler failed");
      }),
    ).rejects.toThrow("handler failed");
    expect(await names()).not.toContain("scope-a");
    expect(
      await runInRequestScope(http, async () => {
        await run("create", { collection: "users", data: { name: "scope-c" } });
        await db.insert(users).values({ id: crypto.randomUUID(), name: "scope-d" });
        return "ok";
      }),
    ).toBe("ok");
    expect(await names()).toEqual(expect.arrayContaining(["scope-c", "scope-d"]));
    expect((await names()).filter((name) => name === "scope-b")).toEqual([]);
  });

  it("opens no transaction for a request without database work", async () => {
    const before = connects;
    expect(await runInRequestScope(http, () => "no database")).toBe("no database");
    expect(await runInRequestScope({ kind: "server-function" }, () => 1)).toBe(1);
    expect(connects).toBe(before);
  });

  it("isolates a failed collection operation under its savepoint, and refuses a commit after a failed raw statement", async () => {
    await run("create", {
      collection: "users",
      data: { name: "unique-owner", team: "unique-team" },
    });
    // The caught duplicate leaves the transaction usable: the other write commits.
    expect(
      await runInRequestScope(http, async () => {
        await run("create", { collection: "users", data: { name: "kept" } });
        await expect(
          run("create", { collection: "users", data: { name: "duplicate", team: "unique-team" } }),
        ).rejects.toMatchObject({
          code: "KST_UNIQUE_FIELD_CONFLICT",
          repair: {
            id: "deduplicate-values-and-retry",
            params: { entity: "users", field: "team" },
          },
        });
        await expect(
          run("create", {
            collection: "tasks",
            data: { title: "orphan", ownerId: "00000000-0000-4000-8000-0000000000aa" },
          }),
        ).rejects.toMatchObject({
          code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
          repair: {
            params: {
              reason: "missing-target",
              sourceEntity: "tasks",
              field: "ownerId",
              targetEntity: "users",
              targetId: "00000000-0000-4000-8000-0000000000aa",
            },
          },
        });
        return 409;
      }),
    ).toBe(409);
    expect(await names()).toContain("kept");
    // A caught raw failure outside any savepoint aborts the transaction: the commit refuses coded.
    await expect(
      runInRequestScope(http, async () => {
        await run("create", { collection: "users", data: { name: "discarded" } });
        await db
          .execute(
            sql`insert into users (id, name, team) values (${crypto.randomUUID()}, 'raw', 'unique-team')`,
          )
          .catch(() => undefined);
        return 200;
      }),
    ).rejects.toMatchObject({
      code: "KST_REQUEST_TRANSACTION_ABORTED",
      repair: { id: "isolate-failed-statement", params: { method: "POST", path: "/api/users" } },
    });
    expect(await names()).not.toContain("discarded");
  });

  it("refuses use after settlement with the scope's lifetime code and a nested drizzle transaction", async () => {
    await expect(
      runInRequestScope(
        http,
        () => undefined,
        () => run("count", { collection: "users" }),
      ),
    ).rejects.toMatchObject({
      code: "KST_CAPABILITY_USED_AFTER_RETURN",
      repair: {
        id: "http-capability-lifetime",
        params: {
          method: "POST",
          path: "/api/users",
          file: "src/routes/api/users.ts",
          export: "POST",
        },
      },
    });
    await expect(
      runInRequestScope(
        http,
        () => undefined,
        () => db.select().from(users),
      ),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
    await expect(
      runInRequestScope(
        { kind: "server-function" },
        () => undefined,
        () => run("count", { collection: "users" }),
      ),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST" });
    await expect(
      runInRequestScope(http, () =>
        (db as unknown as { transaction(run: () => Promise<void>): Promise<void> }).transaction(
          async () => undefined,
        ),
      ),
    ).rejects.toMatchObject({ code: "KST_DRIZZLE_TRANSACTION_UNAVAILABLE" });
    // Outside any scope each operation still runs in its own transaction.
    expect(await run("count", { collection: "users", where: { name: { equals: "kept" } } })).toBe(
      1,
    );
  });

  it("joins a nested server-function call to its caller's scope and gives a call after settlement its own", async () => {
    const inner = () =>
      wrapServerFunctionInvocation(() =>
        run("create", { collection: "users", data: { name: "nested-inner" } }),
      );
    await expect(
      wrapServerFunctionInvocation(async () => {
        await run("create", { collection: "users", data: { name: "nested-outer" } });
        await inner();
        throw new Response(null, { status: 302, headers: { location: "/done" } });
      }),
    ).rejects.toBeInstanceOf(Response);
    expect(await names()).not.toEqual(expect.arrayContaining(["nested-inner"]));
    expect(await names()).not.toContain("nested-outer");
    // After an HTTP handler's scope settled, a direct call (a fall-through page render) runs alone.
    await runInRequestScope(
      http,
      () => undefined,
      () => inner(),
    );
    expect(await names()).toContain("nested-inner");
  });

  it("queues a raw statement behind a concurrent collection operation, so a failed operation's rollback keeps it", async () => {
    const id = crypto.randomUUID();
    await run("create", {
      collection: "users",
      data: { name: "concurrent-owner", team: "concurrent-team" },
    });
    const settled = await runInRequestScope(http, () =>
      Promise.allSettled([
        run("create", {
          collection: "users",
          data: { name: "concurrent-duplicate", team: "concurrent-team" },
        }),
        db.insert(users).values({ id, name: "concurrent-raw" }),
      ]),
    );
    expect(settled.map((row) => row.status)).toEqual(["rejected", "fulfilled"]);
    expect(await names()).toContain("concurrent-raw");
  });

  it("refuses database use while the server reads a streamed body after the scope settled", async () => {
    async function* chunks() {
      yield new TextEncoder().encode("first;");
      await db.insert(users).values({ id: crypto.randomUUID(), name: "streamed-late" });
      yield new TextEncoder().encode("second");
    }
    const pulled = (): ReadableStream<Uint8Array> => {
      let step = 0;
      return new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            step += 1;
            if (step === 1) {
              controller.enqueue(new TextEncoder().encode("first;"));
              return;
            }
            await run("create", { collection: "users", data: { name: "pulled-late" } });
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
    };
    for (const body of [() => ReadableStream.from(chunks()), pulled]) {
      const response = await runInRequestScope(
        http,
        () => new Response(body(), { status: 201, headers: { "x-kept": "1" } }),
      );
      expect([response.status, response.headers.get("x-kept")]).toEqual([201, "1"]);
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("first;");
      await expect(reader.read()).rejects.toMatchObject({
        code: "KST_CAPABILITY_USED_AFTER_RETURN",
      });
    }
    expect(await names()).not.toContain("streamed-late");
    expect(await names()).not.toContain("pulled-late");
  });
});

// `"use autocommit"` in an exported app: each operation commits alone, while the flagged scope still
// ends the handler's capabilities. `transaction` groups writes in both modes.
describe("standalone commit modes", () => {
  let fixture: Awaited<ReturnType<typeof openSharedTestPostgresDatabase>>;
  let url: string;
  let db: ReturnType<typeof connect>;
  const http = {
    kind: "http",
    method: "POST",
    path: "/api/users",
    file: "src/routes/api/users.ts",
    export: "POST",
  } as const;
  const immediately = <T>(handler: () => T | Promise<T>) =>
    runInRequestScope(http, handler, undefined, "autocommit");
  const whole = <T>(handler: () => T | Promise<T>) =>
    runInRequestScope(http, handler, undefined, "transaction");
  const create = (name: string, team?: string) =>
    run("create", { collection: "users", data: { name, ...(team ? { team } : {}) } });
  const names = async () =>
    (await db.select({ name: users.name }).from(users).orderBy(users.name)).map((row) => row.name);
  const failing = () => {
    throw new Error("callback failed");
  };
  beforeAll(async () => {
    fixture = await openSharedTestPostgresDatabase(pg.Client);
    url = `postgresql://${fixture.config.user}@${fixture.config.host}:${fixture.config.port}/${fixture.config.database}`;
    db = connect(input, { connectionString: url });
    await db.execute(sql.raw(tableDdl));
    await create("unique-owner", "unique-team");
  });
  afterAll(async () => {
    await db?.$client.end();
    await fixture?.close();
  });

  it("keeps both writes of an immediate handler that throws after them", async () => {
    await expect(
      immediately(async () => {
        await create("kept-1");
        await create("kept-2");
        throw new Error("after two writes");
      }),
    ).rejects.toThrow("after two writes");
    expect(await names()).toEqual(expect.arrayContaining(["kept-1", "kept-2"]));
  });

  it("holds no client between an immediate handler's operations", async () => {
    await immediately(async () => {
      await create("visible-early");
      expect(await names()).toContain("visible-early");
    });
  });

  it("commits an immediate handler's native statement alone", async () => {
    await expect(
      immediately(async () => {
        await db.insert(users).values({ id: crypto.randomUUID(), name: "native-kept" });
        throw new Error("after the statement");
      }),
    ).rejects.toThrow("after the statement");
    expect(await names()).toContain("native-kept");
  });

  it("refuses a streamed body's write and a page render's write after an immediate handler", async () => {
    const response = await immediately(
      () =>
        new Response(
          ReadableStream.from(
            (async function* () {
              yield new TextEncoder().encode("first;");
              await create("streamed-late");
            })(),
          ),
        ),
    );
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("first;");
    await expect(reader.read()).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
    await expect(
      runInRequestScope(
        http,
        () => undefined,
        () => db.insert(users).values({ id: crypto.randomUUID(), name: "after-late" }),
        "autocommit",
      ),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
    await expect(
      runInRequestScope(
        http,
        () => undefined,
        () => transaction(async () => create("group-late")),
        "autocommit",
      ),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
    const saved = await names();
    for (const name of ["streamed-late", "after-late", "group-late"]) {
      expect(saved).not.toContain(name);
    }
  });

  it("answers KST_CAPABILITY_USED_AFTER_RETURN for an immediate handler that returns with an operation running, and saves it", async () => {
    await expect(
      immediately(() => {
        void create("unawaited").catch(() => undefined);
      }),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
    expect(await names()).toContain("unawaited");
  });

  it("still refuses a checked-out client inside either scope and inside transaction", async () => {
    const native = db as unknown as { transaction(run: () => Promise<void>): Promise<void> };
    for (const scope of [immediately, whole]) {
      await expect(scope(() => native.transaction(async () => undefined))).rejects.toMatchObject({
        code: "KST_DRIZZLE_TRANSACTION_UNAVAILABLE",
      });
      await expect(
        scope(() => transaction(() => native.transaction(async () => undefined))),
      ).rejects.toMatchObject({ code: "KST_DRIZZLE_TRANSACTION_UNAVAILABLE" });
    }
  });

  describe.each([
    ["immediate", immediately],
    ["whole-handler", whole],
  ] as const)("transaction on a %s handler", (mode, scope) => {
    it("commits on return, resolving to the callback's value, without hanging its operations", async () => {
      const value = await scope(() =>
        transaction(async () => {
          await create(`${mode}-group-1`);
          await db.insert(users).values({ id: crypto.randomUUID(), name: `${mode}-group-2` });
          return (await run("findOne", {
            collection: "users",
            where: { name: { equals: `${mode}-group-1` } },
          })) as { name: string };
        }),
      );
      expect(value.name).toBe(`${mode}-group-1`);
      expect(await names()).toEqual(expect.arrayContaining([`${mode}-group-1`, `${mode}-group-2`]));
    });

    it("rolls back on a throw, and a caught rejection goes on with other writes", async () => {
      await scope(async () => {
        await create(`${mode}-before`);
        await expect(
          transaction(async () => {
            await create(`${mode}-discarded`);
            failing();
          }),
        ).rejects.toThrow("callback failed");
        await create(`${mode}-after`);
      });
      const saved = await names();
      expect(saved).toEqual(expect.arrayContaining([`${mode}-before`, `${mode}-after`]));
      expect(saved).not.toContain(`${mode}-discarded`);
    });

    it("keeps earlier writes after a caught failed operation, and nests a savepoint", async () => {
      await scope(() =>
        transaction(async () => {
          await create(`${mode}-early`);
          await expect(create("duplicate", "unique-team")).rejects.toBeDefined();
          await transaction(async () => {
            await create(`${mode}-nested`);
            failing();
          }).catch(() => undefined);
          await create(`${mode}-late`);
        }),
      );
      const saved = await names();
      expect(saved).toEqual(expect.arrayContaining([`${mode}-early`, `${mode}-late`]));
      expect(saved).not.toContain(`${mode}-nested`);
    });

    it("refuses the group with KST_REQUEST_TRANSACTION_ABORTED after a caught failed native statement", async () => {
      await scope(async () => {
        await expect(
          transaction(async () => {
            await create(`${mode}-aborted`);
            await db
              .execute(
                sql`insert into users (id, name, team) values (${crypto.randomUUID()}, 'raw', 'unique-team')`,
              )
              .catch(() => undefined);
          }),
        ).rejects.toMatchObject({ code: "KST_REQUEST_TRANSACTION_ABORTED" });
        await create(`${mode}-recovered`);
      });
      const saved = await names();
      expect(saved).toContain(`${mode}-recovered`);
      expect(saved).not.toContain(`${mode}-aborted`);
    });

    it("refuses work that outlives the callback, and rolls back one that left it running", async () => {
      let retained: (() => Promise<unknown>) | undefined;
      await scope(() =>
        transaction(async () => {
          retained = AsyncResource.bind(() => create(`${mode}-retained`));
        }),
      );
      await expect(retained!()).rejects.toMatchObject({
        code: "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK",
        repair: { id: "keep-work-inside-transaction", params: { reason: "used-after-callback" } },
      });
      await scope(async () => {
        await expect(
          transaction(async () => {
            void create(`${mode}-running`).catch(() => undefined);
          }),
        ).rejects.toMatchObject({
          code: "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK",
          repair: { params: { reason: "operation-still-running" } },
        });
      });
      const saved = await names();
      expect(saved).not.toContain(`${mode}-retained`);
      expect(saved).not.toContain(`${mode}-running`);
    });

    it("answers KST_CAPABILITY_USED_AFTER_RETURN for an unawaited transaction, which finishes first", async () => {
      await expect(
        scope(() => {
          void transaction(() => create(`${mode}-open`));
        }),
      ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
      // Its own commit stands on an immediate handler; a request's transaction rolls it back.
      if (mode === "immediate") expect(await names()).toContain(`${mode}-open`);
      else expect(await names()).not.toContain(`${mode}-open`);
    });
  });

  // Nobody saw these results, so the request cannot claim them: the second write must never drop
  // behind a success answer.
  describe("work still queued when the handler returns", () => {
    it("finishes, answers KST_CAPABILITY_USED_AFTER_RETURN and rolls a whole-handler transaction back, awaited writes too", async () => {
      await expect(
        whole(async () => {
          await create("queued-before");
          void create("queued-a");
          void create("queued-b");
        }),
      ).rejects.toMatchObject({
        code: "KST_CAPABILITY_USED_AFTER_RETURN",
        repair: {
          id: "http-capability-lifetime",
          params: { method: "POST", path: "/api/users" },
        },
      });
      const saved = await names();
      for (const name of ["queued-before", "queued-a", "queued-b"]) {
        expect(saved).not.toContain(name);
      }
    });

    it("counts a queued read: its transaction rolls back too", async () => {
      await expect(
        whole(async () => {
          await create("read-before");
          void run("count", { collection: "users" });
        }),
      ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
      expect(await names()).not.toContain("read-before");
    });

    it("answers a server function with KST_CAPABILITY_USED_AFTER_RETURN and empty params", async () => {
      await expect(
        wrapServerFunctionInvocation(
          () => {
            void create("queued-function");
          },
          { id: "queued-whole-function" },
        ),
      ).rejects.toMatchObject({
        code: "KST_CAPABILITY_USED_AFTER_RETURN",
        repair: { id: "http-capability-lifetime", params: {} },
      });
      expect(await names()).not.toContain("queued-function");
    });

    it("keeps every commit of an immediate handler, and still answers KST_CAPABILITY_USED_AFTER_RETURN", async () => {
      await expect(
        immediately(async () => {
          await create("immediate-before");
          void create("immediate-a");
          void create("immediate-b");
        }),
      ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
      expect(await names()).toEqual(
        expect.arrayContaining(["immediate-before", "immediate-a", "immediate-b"]),
      );
    });

    it("refuses a queued native statement's silent success the same way", async () => {
      await expect(
        whole(() => {
          void db
            .insert(users)
            .values({ id: crypto.randomUUID(), name: "queued-native" })
            .execute();
        }),
      ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
      expect(await names()).not.toContain("queued-native");
    });
  });

  it("makes transaction part of the request on a whole-handler scope, so a later throw discards it", async () => {
    await expect(
      whole(async () => {
        await transaction(() => create("whole-group"));
        failing();
      }),
    ).rejects.toThrow("callback failed");
    expect(await names()).not.toContain("whole-group");
  });

  it("gives transaction outside any request its own scope", async () => {
    await transaction(() => create("outside-kept"));
    await expect(
      transaction(async () => {
        await create("outside-discarded");
        failing();
      }),
    ).rejects.toThrow("callback failed");
    const saved = await names();
    expect(saved).toContain("outside-kept");
    expect(saved).not.toContain("outside-discarded");
  });

  describe("mixed modes", () => {
    const AUTOCOMMIT = { id: "immediate-callee" };
    const TRANSACTION = { id: "transaction-callee" };
    const call = (name: string, info: { readonly id: string }, fail = false) =>
      wrapServerFunctionInvocation(async () => {
        await create(name);
        if (fail) failing();
        return name;
      }, info);
    beforeAll(() => {
      declareCommitMode(AUTOCOMMIT.id, "autocommit");
      declareCommitMode(TRANSACTION.id, "transaction");
    });

    it("runs a server function immediately by its directive, alone and from an immediate caller", async () => {
      await expect(call("function-kept", AUTOCOMMIT, true)).rejects.toThrow("callback failed");
      expect(await names()).toContain("function-kept");
      await expect(
        immediately(async () => {
          await call("callee-kept", AUTOCOMMIT, true);
        }),
      ).rejects.toThrow("callback failed");
      expect(await names()).toContain("callee-kept");
    });

    it("runs a whole-handler callee of an immediate caller as an implicit transaction", async () => {
      await expect(
        immediately(async () => {
          await create("caller-kept");
          await expect(call("implicit-discarded", TRANSACTION, true)).rejects.toThrow(
            "callback failed",
          );
          await call("implicit-kept", TRANSACTION);
          failing();
        }),
      ).rejects.toThrow("callback failed");
      const saved = await names();
      expect(saved).toEqual(expect.arrayContaining(["caller-kept", "implicit-kept"]));
      expect(saved).not.toContain("implicit-discarded");
    });

    it("refuses an immediate callee's write inside a whole-handler scope or a transaction", async () => {
      await expect(whole(() => call("refused-a", AUTOCOMMIT))).rejects.toMatchObject({
        code: "KST_COMMIT_MODE_CONFLICT",
        repair: { id: "fix-commit-directive", params: { reason: "immediate-inside-transaction" } },
      });
      await expect(
        wrapServerFunctionInvocation(() => call("refused-b", AUTOCOMMIT), TRANSACTION),
      ).rejects.toMatchObject({ code: "KST_COMMIT_MODE_CONFLICT" });
      await expect(
        immediately(() => transaction(() => call("refused-c", AUTOCOMMIT) as Promise<string>)),
      ).rejects.toMatchObject({ code: "KST_COMMIT_MODE_CONFLICT" });
      const saved = await names();
      for (const name of ["refused-a", "refused-b", "refused-c"]) {
        expect(saved).not.toContain(name);
      }
    });

    it("runs an immediate callee inside a transaction until its first write", async () => {
      const reader = (statement?: Parameters<typeof db.execute>[0]) =>
        wrapServerFunctionInvocation(async () => {
          const seen = await names();
          if (statement !== undefined) await db.execute(statement);
          return seen;
        }, AUTOCOMMIT);
      const refused = { code: "KST_COMMIT_MODE_CONFLICT" };
      await expect(
        whole(async () => {
          await create("read-by-callee");
          // It reads the caller's uncommitted row, and a raw select is a read.
          expect(await reader(sql`select 1`)).toContain("read-by-callee");
          await expect(
            reader(sql`update users set name = 'renamed' where name = 'read-by-callee'`),
          ).rejects.toMatchObject(refused);
          await expect(
            wrapServerFunctionInvocation(async () => {
              await db.insert(users).values({ id: crypto.randomUUID(), name: "native-refused" });
            }, AUTOCOMMIT),
          ).rejects.toMatchObject(refused);
          // A whole-handler callee of the immediate callee writes in the caller's transaction.
          await wrapServerFunctionInvocation(
            () => wrapServerFunctionInvocation(() => create("nested-joined"), TRANSACTION),
            AUTOCOMMIT,
          );
        }),
      ).resolves.toBeUndefined();
      const saved = await names();
      expect(saved).toEqual(expect.arrayContaining(["read-by-callee", "nested-joined"]));
      expect(saved).not.toContain("native-refused");
      expect(saved).not.toContain("renamed");
    });

    it("joins a whole-handler callee to a whole-handler caller", async () => {
      await expect(
        whole(async () => {
          await call("joined", TRANSACTION);
          failing();
        }),
      ).rejects.toThrow("callback failed");
      expect(await names()).not.toContain("joined");
    });

    it("replaces a server function's row when its module is evaluated again", async () => {
      declareCommitMode("re-evaluated", "autocommit");
      declareCommitMode("re-evaluated");
      await expect(call("re-evaluated-row", { id: "re-evaluated" }, true)).rejects.toThrow(
        "callback failed",
      );
      expect(await names()).not.toContain("re-evaluated-row");
    });
  });

  it("reads a handler's directive by function, undefined without one", () => {
    const POST = async () => undefined;
    declareCommitMode(POST, "autocommit");
    expect(commitModeOf(POST)).toBe("autocommit");
    expect(commitModeOf(async () => undefined)).toBeUndefined();
    expect(commitModeOf(undefined)).toBeUndefined();
  });

  it("takes the project default from connect, and a directive overrides it", async () => {
    const immediateDb = connect(input, { connectionString: url, commit: "autocommit" });
    try {
      await expect(
        runInRequestScope(http, async () => {
          await create("default-kept");
          failing();
        }),
      ).rejects.toThrow("callback failed");
      await expect(
        wrapServerFunctionInvocation(async () => {
          await create("default-function-kept");
          failing();
        }),
      ).rejects.toThrow("callback failed");
      await expect(
        runInRequestScope(
          http,
          async () => {
            await create("default-overridden");
            failing();
          },
          undefined,
          "transaction",
        ),
      ).rejects.toThrow("callback failed");
      declareCommitMode("default-transaction-callee", "transaction");
      await expect(
        wrapServerFunctionInvocation(
          async () => {
            await create("default-function-overridden");
            failing();
          },
          { id: "default-transaction-callee" },
        ),
      ).rejects.toThrow("callback failed");
      const saved = await names();
      expect(saved).toEqual(expect.arrayContaining(["default-kept", "default-function-kept"]));
      expect(saved).not.toContain("default-overridden");
      expect(saved).not.toContain("default-function-overridden");
    } finally {
      await immediateDb.$client.end();
    }
  });
});

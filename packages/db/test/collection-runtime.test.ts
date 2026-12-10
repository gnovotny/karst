import { PGlite } from "@electric-sql/pglite";
import {
  boolean,
  doublePrecision,
  jsonb,
  PgDialect,
  pgTable,
  type PgColumn,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { openSharedTestPostgresDatabase } from "../../../scripts/test-postgres-database";
import { find, relationshipOptions, transaction } from "../src/collection-authoring";

import {
  captureCollectionOperation,
  collectionGuardReads,
  COLLECTION_RECORD_NOT_FOUND,
  collectionIncrementSet,
  executeCollectionOperation,
  INVALID_COLLECTION_OPERATION,
  installCollectionDatabase,
  prepareCollectionDatabase,
  renderCollectionGuard,
  runInstalledCollectionOperation,
  type CollectionDefinition,
  type CollectionOperationPort,
  type CollectionSchema,
  type CollectionStatement,
} from "../src/collection-runtime";
import { collectionDialect } from "../src/collection-dialect-pg";

const schema: CollectionSchema = {
  generation: "accepted-1",
  collections: {
    users: {
      key: "users",
      entity: "users",
      physicalTable: "public.users",
      fields: {
        id: { physicalName: "id", kind: "text" },
        name: { physicalName: "name", kind: "text" },
      },
      relations: {
        tasks: { target: "tasks", sourceField: "id", targetField: "ownerId", cardinality: "many" },
        // A to-one join onto a non-unique field.
        firstTask: {
          target: "tasks",
          sourceField: "id",
          targetField: "ownerId",
          cardinality: "one",
        },
      },
    },
    tasks: {
      key: "tasks",
      entity: "tasks",
      physicalTable: "public.tasks",
      fields: {
        id: { physicalName: "id", kind: "text" },
        title: { physicalName: "title", kind: "text" },
        ownerId: { physicalName: "owner_id", kind: "reference" },
        reviewerId: { physicalName: "reviewer_id", kind: "reference" },
        parentId: { physicalName: "parent_id", kind: "reference" },
        due: { physicalName: "due", kind: "date" },
        meta: { physicalName: "meta", kind: "json" },
        estimate: { physicalName: "estimate", kind: "number" },
        done: { physicalName: "done", kind: "boolean" },
        status: { physicalName: "status", kind: "enum", enumValues: ["open", "closed"] },
      },
      relations: {
        owner: { target: "users", sourceField: "ownerId", targetField: "id", cardinality: "one" },
        reviewer: {
          target: "users",
          sourceField: "reviewerId",
          targetField: "id",
          cardinality: "one",
        },
        parent: { target: "tasks", sourceField: "parentId", targetField: "id", cardinality: "one" },
        children: {
          target: "tasks",
          sourceField: "id",
          targetField: "parentId",
          cardinality: "many",
        },
        comments: {
          target: "comments",
          sourceField: "id",
          targetField: "taskId",
          cardinality: "many",
        },
      },
    },
    comments: {
      key: "comments",
      entity: "comments",
      physicalTable: "public.comments",
      fields: {
        id: { physicalName: "id", kind: "text" },
        taskId: { physicalName: "task_id", kind: "reference" },
        body: { physicalName: "body", kind: "text" },
      },
      relations: {},
    },
  },
};

// Generated-style tables (`packages/db/src/shape/collection-schema-source.ts:66-79`) with text ids.
const tables = {
  users: pgTable("users", { id: text("id").notNull(), name: text("name") }),
  tasks: pgTable("tasks", {
    id: text("id").notNull(),
    title: text("title"),
    ownerId: text("owner_id"),
    reviewerId: text("reviewer_id"),
    parentId: text("parent_id"),
    due: timestamp("due", { withTimezone: true }),
    meta: jsonb("meta"),
    estimate: doublePrecision("estimate"),
    done: boolean("done"),
    status: text("status", { enum: ["open", "closed"] }),
  }),
  comments: pgTable("comments", {
    id: text("id").notNull(),
    taskId: text("task_id"),
    body: text("body"),
  }),
};
const prepared = prepareCollectionDatabase(schema, tables, collectionDialect);

let database: PGlite | undefined;
afterEach(async () => {
  await database?.close();
  database = undefined;
});

async function fixture() {
  const db = new PGlite();
  database = db;
  await db.exec(`
    create table users (id text primary key, name text);
    create table tasks (id text primary key, title text, owner_id text references users(id), reviewer_id text references users(id),
      parent_id text references tasks(id), due timestamptz, meta jsonb, estimate double precision, done boolean, status text);
    create table comments (id text primary key, task_id text references tasks(id), body text);
    insert into users values ('u1', 'Ada'), ('u2', 'Grace');
    insert into tasks values ('t1', 'A', 'u1', 'u2', null), ('t2', 'B', 'u1', null, 't1'), ('t3', 'C', null, null, 't1'), ('t4', 'D', 'u2', 'u1', null);
    insert into comments values ('c1', 't1', 'review'), ('c2', 't2', null), ('c3', 't3', 'review'), ('c4', 't3', null), ('c5', 't4', 'review');
  `);
  const queries: string[] = [];
  /** The row a write's statement returns; only `query` counts as a read-back. */
  const writtenRow = async (
    collection: CollectionDefinition,
    id: string,
    returning: readonly string[],
  ) => {
    const fields = ["id", ...returning];
    const columns = fields.map((field) => `"${collection.fields[field]!.physicalName}"`).join(",");
    const { rows } = await db.query<unknown[]>(
      `select ${columns} from ${collection.physicalTable} where id = $1`,
      [id],
      { rowMode: "array" },
    );
    return rows[0] && Object.fromEntries(fields.map((field, at) => [field, rows[0]![at]]));
  };
  const port: CollectionOperationPort = {
    async transaction(run) {
      return run(port);
    },
    async query(statement) {
      expect(statement.generation).toBe(schema.generation);
      expect(statement.operation).toEqual({ kind: "select", metadataKind: "select" });
      expect(statement.reach.writes).toEqual([]);
      // Collection reads are relational queries or select builders, both positional.
      expect(statement.method).toBe("all");
      queries.push(statement.sql);
      return (await db.query(statement.sql, [...statement.params], { rowMode: "array" })).rows;
    },
    async insert(collection, data, _operation, returning) {
      expect(collection.key).toBe("tasks");
      const id = "t5";
      await db.query("insert into tasks(id,title,owner_id) values ($1,$2,$3)", [
        id,
        data.title,
        data.ownerId ?? null,
      ]);
      return (await writtenRow(collection, id, returning))!;
    },
    async insertMany(collection, data) {
      expect(collection.key).toBe("tasks");
      const tuples = data.map(
        (_, index) => `($${index * 3 + 1},$${index * 3 + 2},$${index * 3 + 3})`,
      );
      const statement = `insert into tasks(id,title,owner_id) values ${tuples.join(",")}`;
      queries.push(statement);
      await db.query(
        statement,
        data.flatMap((row, index) => [`bulk-${index}`, row.title, row.ownerId ?? null]),
      );
      return data.map((_, index) => ({ id: `bulk-${index}` }));
    },
    async update(collection, id, data, _operation, returning) {
      expect(collection.key).toBe("tasks");
      await db.query("update tasks set title = $1 where id = $2", [data.title, id]);
      return writtenRow(collection, id, returning);
    },
    async remove(collection, id, _operation, returning) {
      expect(collection.key).toBe("tasks");
      const row = await writtenRow(collection, id, returning);
      await db.query("delete from tasks where id = $1", [id]);
      return row;
    },
  };
  return { db, port, queries, writtenRow };
}

async function run(
  method: Parameters<typeof captureCollectionOperation>[1],
  input: unknown,
  port: CollectionOperationPort,
) {
  const captured = captureCollectionOperation(schema, method, input);
  return executeCollectionOperation(prepared, captured, port);
}

describe("a write returns its row", () => {
  /** Records each write's `returning`, in call order beside the reads. */
  async function recording() {
    const { port, queries, db } = await fixture();
    const returned: Record<string, readonly string[]> = {};
    const order: string[] = [];
    const recorded: CollectionOperationPort = {
      ...port,
      async query(statement) {
        order.push("query");
        return port.query(statement);
      },
      async insert(collection, data, operation, returning) {
        order.push("insert");
        returned.insert = returning;
        return port.insert(collection, data, operation, returning);
      },
      async insertMany(collection, data, operation, returning) {
        returned.insertMany = returning;
        return port.insertMany(collection, data, operation, returning);
      },
      async update(collection, id, data, operation, returning, guard, increments) {
        order.push("update");
        returned.update = returning;
        return port.update(collection, id, data, operation, returning, guard, increments);
      },
      async remove(collection, id, operation, returning, guard) {
        order.push("remove");
        returned.remove = returning;
        return port.remove(collection, id, operation, returning, guard);
      },
    };
    return { port: recorded, queries, returned, order, db };
  }
  const allFields = Object.keys(schema.collections.tasks!.fields);

  it("names the selected fields and reads nothing back", async () => {
    const { port, queries, returned } = await recording();
    const select = { title: true, ownerId: true };
    await expect(
      run("create", { collection: "tasks", data: { title: "N", ownerId: "u2" }, select }, port),
    ).resolves.toEqual({ title: "N", ownerId: "u2" });
    await expect(
      run("update", { collection: "tasks", id: "t5", data: { title: "M" }, select }, port),
    ).resolves.toEqual({ title: "M", ownerId: "u2" });
    await expect(run("remove", { collection: "tasks", id: "t5", select }, port)).resolves.toEqual({
      title: "M",
      ownerId: "u2",
    });
    expect(returned).toEqual({
      insert: ["title", "ownerId"],
      update: ["title", "ownerId"],
      remove: ["title", "ownerId"],
    });
    expect(queries).toEqual([]);
  });

  it("returns the whole row with no select", async () => {
    const { port, queries, returned } = await recording();
    const created = (await run(
      "create",
      { collection: "tasks", data: { title: "N" } },
      port,
    )) as Record<string, unknown>;
    expect(Object.keys(created).sort()).toEqual([...allFields].sort());
    await run("update", { collection: "tasks", id: "t5", data: { title: "M" } }, port);
    const removed = await run("remove", { collection: "tasks", id: "t5" }, port);
    expect(removed).toEqual({ ...created, title: "M" });
    expect(returned).toEqual({ insert: allFields, update: allFields, remove: allFields });
    expect(queries).toEqual([]);
  });

  it("shapes by select, so a field the write returned beyond it stays out", async () => {
    const { port } = await recording();
    const wide: CollectionOperationPort = {
      ...port,
      insert: async (collection, data, operation, returning) => ({
        ...(await port.insert(collection, data, operation, returning)),
        ownerId: "not selected",
      }),
    };
    await expect(
      run("create", { collection: "tasks", data: { title: "N" }, select: { title: true } }, wide),
    ).resolves.toEqual({ title: "N" });
  });

  it("reads a relation select after create and update, and before remove", async () => {
    const select = { title: true, owner: { select: { name: true } } };
    const { port, queries, returned, order } = await recording();
    await expect(
      run("create", { collection: "tasks", data: { title: "N", ownerId: "u1" }, select }, port),
    ).resolves.toEqual({ title: "N", owner: { name: "Ada" } });
    await expect(
      run("update", { collection: "tasks", id: "t5", data: { title: "M" }, select }, port),
    ).resolves.toEqual({ title: "M", owner: { name: "Ada" } });
    await expect(run("remove", { collection: "tasks", id: "t5", select }, port)).resolves.toEqual({
      title: "M",
      owner: { name: "Ada" },
    });
    expect(order).toEqual(["insert", "query", "update", "query", "query", "remove"]);
    expect(queries).toHaveLength(3);
    expect(returned).toEqual({ insert: [], update: [], remove: [] });
  });

  it("refuses KST_WRITE_TARGET_STALE when remove affects nothing, and a missed relation read deletes nothing", async () => {
    const { port, order } = await recording();
    const missing = {
      collection: "tasks",
      id: "absent",
      select: { title: true, owner: { select: { name: true } } },
    };
    await expect(run("remove", missing, port)).rejects.toMatchObject({
      code: COLLECTION_RECORD_NOT_FOUND,
    });
    expect(order).toEqual(["query"]);
    await expect(run("remove", { collection: "tasks", id: "absent" }, port)).rejects.toMatchObject({
      code: COLLECTION_RECORD_NOT_FOUND,
    });
    expect(order).toEqual(["query", "remove"]);
  });

  it("keeps reading on an update with no changes", async () => {
    const { port, order } = await recording();
    await expect(
      run("update", { collection: "tasks", id: "t1", data: {}, select: { title: true } }, port),
    ).resolves.toEqual({ title: "A" });
    expect(order).toEqual(["query"]);
  });

  it("asks a bulk write for ids alone", async () => {
    const { port, returned } = await recording();
    await run("createMany", { collection: "tasks", data: [{ title: "x" }, { title: "y" }] }, port);
    await run(
      "updateMany",
      { collection: "tasks", where: { title: { equals: "x" } }, data: { title: "z" } },
      port,
    );
    await run("removeMany", { collection: "tasks", where: { title: { equals: "z" } } }, port);
    expect(returned).toEqual({ insertMany: [], update: [], remove: [] });
  });
});

describe("update's where guard", () => {
  /** A port whose update writes `title` under the guard in one statement, as the writers do. */
  async function guarded() {
    const { db, port, queries, writtenRow } = await fixture();
    const guards: unknown[] = [];
    let updates = 0;
    const guardedPort: CollectionOperationPort = {
      ...port,
      async update(collection, id, data, _operation, returning, guard) {
        updates += 1;
        guards.push(guard);
        const matched =
          guard === undefined
            ? true
            : (
                await db.query<{ id: string }>(
                  "select id from tasks where id = $1 and title = $2",
                  [id, (guard as { title: { equals: string } }).title.equals],
                )
              ).rows.length === 1;
        if (!matched) return undefined;
        await db.query("update tasks set title = $1 where id = $2", [data.title, id]);
        return writtenRow(collection, id, returning);
      },
    };
    return { port: guardedPort, guards, queries, updates: () => updates };
  }

  it("sends the where as a guard and returns the row it wrote, with no read", async () => {
    const { port, guards, queries } = await guarded();
    const where = { title: { equals: "A" } };
    await expect(
      run(
        "update",
        { collection: "tasks", id: "t1", where, data: { title: "Paid" }, select: { title: true } },
        port,
      ),
    ).resolves.toEqual({ title: "Paid" });
    expect(guards).toEqual([where]);
    expect(queries).toEqual([]);
  });

  it("sends a bare where value to the port as its equals guard", async () => {
    const { port, guards } = await guarded();
    const update = (title: string) =>
      run(
        "update",
        {
          collection: "tasks",
          id: "t1",
          where: { title: "A" },
          data: { title },
          select: { title: true },
        },
        port,
      );
    await expect(update("Paid")).resolves.toEqual({ title: "Paid" });
    await expect(update("Again")).rejects.toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
    expect(guards).toEqual([{ title: { equals: "A" } }, { title: { equals: "A" } }]);
  });

  it("reads a relation select by id alone, since the write changed what the guard tested", async () => {
    const { port, guards, queries } = await guarded();
    const where = { title: { equals: "A" } };
    await expect(
      run(
        "update",
        {
          collection: "tasks",
          id: "t1",
          where,
          data: { title: "Paid" },
          select: { title: true, owner: { select: { name: true } } },
        },
        port,
      ),
    ).resolves.toEqual({ title: "Paid", owner: { name: "Ada" } });
    expect(guards).toEqual([where]);
    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toContain("coalesce");
  });

  it("refuses KST_WRITE_TARGET_STALE on no match, with the same params and no second read", async () => {
    const { port, queries } = await guarded();
    await expect(
      run(
        "update",
        {
          collection: "tasks",
          id: "t1",
          where: { title: { equals: "stale" } },
          data: { title: "X" },
        },
        port,
      ),
    ).rejects.toMatchObject({
      code: COLLECTION_RECORD_NOT_FOUND,
      repair: { id: "refresh-row-and-retry", params: { op: "update", entity: "tasks", id: "t1" } },
    });
    expect(queries).toEqual([]);
  });

  it("with no changes reads by id and where, so that read is the guard", async () => {
    const { port, updates, queries } = await guarded();
    await expect(
      run(
        "update",
        {
          collection: "tasks",
          id: "t1",
          where: { title: { equals: "A" } },
          data: {},
          select: { title: true },
        },
        port,
      ),
    ).resolves.toEqual({ title: "A" });
    for (const data of [{}, { title: undefined }]) {
      await expect(
        run(
          "update",
          { collection: "tasks", id: "t1", where: { title: { equals: "stale" } }, data },
          port,
        ),
      ).rejects.toMatchObject({ code: COLLECTION_RECORD_NOT_FOUND });
    }
    expect(updates()).toBe(0);
    expect(queries).toHaveLength(3);
  });

  it("keeps an unguarded update unguarded, and updateMany's where only selects its ids", async () => {
    const { port, guards } = await guarded();
    await run("update", { collection: "tasks", id: "t1", data: { title: "X" } }, port);
    await run(
      "updateMany",
      { collection: "tasks", where: { title: { equals: "B" } }, data: { title: "Y" } },
      port,
    );
    expect(guards).toEqual([undefined, undefined]);
  });

  it("validates where as find does, and adds its relation targets to the reads", () => {
    const capture = (where: unknown) =>
      captureCollectionOperation(schema, "update", {
        collection: "tasks",
        id: "t1",
        where,
        data: { title: "X" },
      });
    expect(capture({ owner: { name: { equals: "Ada" } } }).reach.reads).toEqual(["tasks", "users"]);
    expect(capture({ comments: { some: { body: { exists: true } } } }).reach.reads).toEqual([
      "comments",
      "tasks",
    ]);
    for (const [where, path] of [
      [{ nope: { equals: 1 } }, "options.where.nope"],
      [{ title: { greater_than: "A" } }, "options.where.title.greater_than"],
      [{ estimate: { equals: "x" } }, "options.where.estimate.equals"],
    ] as const) {
      expect(() => capture(where)).toThrowError(
        expect.objectContaining({
          code: INVALID_COLLECTION_OPERATION,
          repair: expect.objectContaining({ params: expect.objectContaining({ path }) }),
        }),
      );
    }
    expect(() =>
      captureCollectionOperation(schema, "update", {
        collection: "tasks",
        where: { title: { equals: "A" } },
        data: { title: "X" },
      }),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
  });

  it("renders the guard to the same conditions find's where gets and names what it reads", () => {
    const rendered = renderCollectionGuard(prepared, "tasks", {
      title: { equals: "A" },
      owner: { name: { equals: "Ada" } },
    });
    expect(rendered.reads).toEqual(["tasks", "users"]);
    const { sql, params } = new PgDialect().sqlToQuery(rendered.condition);
    expect(sql).toContain('exists (select 1 from "users" as "karst_e0"');
    expect(params).toEqual(["A", "Ada"]);
    expect(() => renderCollectionGuard(prepared, "tasks", { nope: { equals: 1 } })).toThrowError(
      expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }),
    );
    expect(() => renderCollectionGuard(prepared, "missing", {})).toThrowError(
      expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }),
    );
  });

  it("refuses a bare value in a compiled guard, which the compile always writes in operator form", () => {
    // A guard packet's where was rewritten at capture; a bare value here is not compiler output.
    for (const guard of [
      { done: false },
      { title: "A" },
      { and: [{ estimate: 3 }] },
      { owner: { name: "Ada" } },
      { comments: { some: { body: null } } },
    ]) {
      expect(() => renderCollectionGuard(prepared, "tasks", guard)).toThrowError(
        expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }),
      );
      expect(() => collectionGuardReads(schema, "tasks", guard)).toThrowError(
        expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }),
      );
    }
  });
});

describe("update's $inc", () => {
  const update = (data: unknown, method: "update" | "updateMany" = "update") =>
    captureCollectionOperation(schema, method, {
      collection: "tasks",
      ...(method === "update" ? { id: "t1" } : { where: {} }),
      data,
    });
  /** Records what each port write received; `written` decides whether a row matched. */
  async function recorded(written = true) {
    const { db, port, queries, writtenRow } = await fixture();
    const updates: unknown[][] = [];
    const recording: CollectionOperationPort = {
      ...port,
      async update(collection, id, data, _operation, returning, guard, increments) {
        updates.push([id, { ...data }, guard, increments]);
        return written ? writtenRow(collection, id, returning) : undefined;
      },
    };
    return { db, port: recording, queries, updates };
  }

  it("accepts exactly { $inc: finite } on a number field for update and updateMany", () => {
    for (const method of ["update", "updateMany"] as const) {
      for (const n of [1, -1, 0, 0.5]) {
        expect(() => update({ estimate: { $inc: n } }, method)).not.toThrow();
      }
    }
    expect(() => update({ estimate: { $inc: 1 }, title: "x" })).not.toThrow();
  });

  it.each([
    ["undefined n", { $inc: undefined }],
    ["NaN", { $inc: Number.NaN }],
    ["Infinity", { $inc: Number.POSITIVE_INFINITY }],
    ["a bigint", { $inc: 1n }],
    ["a string", { $inc: "1" }],
    ["null", { $inc: null }],
    ["a nested value", { $inc: { $inc: 1 } }],
    ["an extra key", { $inc: 1, x: 2 }],
    ["a plain object", { add: 1 }],
    ["an empty object", {}],
    ["an array", [1]],
    ["a date", new Date(0)],
  ])("refuses %s on a number field", (_label, value) => {
    for (const method of ["update", "updateMany"] as const) {
      expect(() => update({ estimate: value }, method)).toThrowError(
        expect.objectContaining({
          code: INVALID_COLLECTION_OPERATION,
          repair: expect.objectContaining({
            params: expect.objectContaining({
              path: expect.stringContaining("options.data.estimate"),
            }),
          }),
        }),
      );
    }
  });

  it("refuses $inc on any other field, and leaves a json field's object as data", () => {
    for (const data of [
      { title: { $inc: 1 } },
      { done: { $inc: 1 } },
      { due: { $inc: 1 } },
      { ownerId: { $inc: 1 } },
      { status: { $inc: 1 } },
    ]) {
      expect(() => update(data)).toThrowError(
        expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }),
      );
    }
    expect(() => update({ meta: { $inc: 1 } })).not.toThrow();
  });

  it("refuses $inc on create, and on createMany as KST_BULK_CREATE_ROWS_INVALID wrapping KST_COLLECTION_OPERATION_INVALID", () => {
    const data = { title: "x", estimate: { $inc: 1 } };
    expect(() =>
      captureCollectionOperation(schema, "create", { collection: "tasks", data }),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
    expect(() =>
      captureCollectionOperation(schema, "createMany", { collection: "tasks", data: [data] }),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_BULK_CREATE_ROWS_INVALID",
        repair: expect.objectContaining({
          params: expect.objectContaining({
            errors: [
              expect.objectContaining({
                index: 0,
                diagnostic: expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }),
              }),
            ],
          }),
        }),
      }),
    );
  });

  it("sends increments apart from values, and an increment alone still writes", async () => {
    const { port, updates, queries } = await recorded();
    await run("update", { collection: "tasks", id: "t1", data: { estimate: { $inc: -1 } } }, port);
    await run(
      "update",
      {
        collection: "tasks",
        id: "t1",
        data: { estimate: { $inc: 2 }, meta: { $inc: 3 }, title: "x" },
      },
      port,
    );
    expect(updates).toEqual([
      ["t1", {}, undefined, { estimate: -1 }],
      ["t1", { meta: { $inc: 3 }, title: "x" }, undefined, { estimate: 2 }],
    ]);
    expect(queries).toEqual([]);
  });

  it("omits an undefined field beside an increment, and sends no increments for a plain patch", async () => {
    const { port, updates } = await recorded();
    await run(
      "update",
      { collection: "tasks", id: "t1", data: { title: undefined, estimate: { $inc: 1 } } },
      port,
    );
    await run("update", { collection: "tasks", id: "t1", data: { title: "x" } }, port);
    expect(updates).toEqual([
      ["t1", {}, undefined, { estimate: 1 }],
      ["t1", { title: "x" }, undefined, undefined],
    ]);
  });

  it("returns the row by id alone under where, since an increment is a change", async () => {
    const { db, port, updates } = await recorded();
    const where = { estimate: { greater_than: 0 } };
    await db.exec("update tasks set estimate = 0 where id = 't1'");
    await expect(
      run(
        "update",
        {
          collection: "tasks",
          id: "t1",
          where,
          data: { estimate: { $inc: -1 } },
          select: { id: true },
        },
        port,
      ),
    ).resolves.toEqual({ id: "t1" });
    expect(updates).toEqual([["t1", {}, where, { estimate: -1 }]]);
  });

  it("gives updateMany's per-row writes the increments, no guard, and each row's KST_WRITE_TARGET_STALE", async () => {
    const data = { estimate: { $inc: 1 }, title: "x" };
    const where = { title: { in: ["A", "B"] } };
    const hit = await recorded();
    await expect(
      run("updateMany", { collection: "tasks", where, data }, hit.port),
    ).resolves.toEqual({
      count: 2,
    });
    expect(hit.updates).toEqual([
      ["t1", { title: "x" }, undefined, { estimate: 1 }],
      ["t2", { title: "x" }, undefined, { estimate: 1 }],
    ]);
    const miss = await recorded(false);
    await expect(
      run("updateMany", { collection: "tasks", where, data }, miss.port),
    ).rejects.toMatchObject({
      code: COLLECTION_RECORD_NOT_FOUND,
      repair: { params: { op: "updateMany", entity: "tasks", id: "t1" } },
    });
  });

  it("refuses no match with KST_WRITE_TARGET_STALE, and renders coalesce with n as a parameter", async () => {
    const { port } = await recorded(false);
    await expect(
      run("update", { collection: "tasks", id: "t1", data: { estimate: { $inc: 1 } } }, port),
    ).rejects.toMatchObject({ code: COLLECTION_RECORD_NOT_FOUND });
    const { sql, params } = new PgDialect().sqlToQuery(
      collectionIncrementSet(tables.tasks as unknown as Record<string, PgColumn>, {
        estimate: -2,
      }).estimate!,
    );
    expect(sql).toBe('coalesce("tasks"."estimate", 0) + $1');
    expect(params).toEqual([-2]);
  });
});

describe("ordinary collection SQL and operation contract", () => {
  it("runs authored transaction through the port's group, and refuses KST_DRIZZLE_TRANSACTION_UNAVAILABLE on a port with none", async () => {
    const plain = { transaction: async () => undefined } as unknown as CollectionOperationPort;
    const binding = { schema, entities: [], tables, dialect: collectionDialect };
    installCollectionDatabase({ ...binding, port: plain });
    await expect(transaction(async () => "ran")).rejects.toMatchObject({
      code: "KST_DRIZZLE_TRANSACTION_UNAVAILABLE",
      repair: { id: "remove-request-transaction" },
    });
    const group: CollectionOperationPort["group"] = (callback) => callback();
    installCollectionDatabase({ ...binding, port: { ...plain, group } });
    await expect(transaction(async () => "ran")).resolves.toBe("ran");
  });

  it("runs writes and their return selection through one installed port transaction", async () => {
    const { port } = await fixture();
    let transactions = 0;
    let insideTransaction = false;
    const scopedPort: CollectionOperationPort = {
      ...port,
      async query(statement) {
        expect(insideTransaction).toBe(true);
        return port.query(statement);
      },
      async insert(...args) {
        expect(insideTransaction).toBe(true);
        return port.insert(...args);
      },
      async transaction(run) {
        transactions++;
        insideTransaction = true;
        try {
          return await run(scopedPort);
        } finally {
          insideTransaction = false;
        }
      },
    };
    installCollectionDatabase({
      schema,
      entities: [],
      tables,
      port: scopedPort,
      dialect: collectionDialect,
    });
    expect(
      await runInstalledCollectionOperation("create", {
        collection: "tasks",
        data: { title: "Library" },
        select: { title: true },
      }),
    ).toEqual({ title: "Library" });
    expect(transactions).toBe(1);
    expect(
      await find({
        collection: "tasks",
        where: { title: { equals: "Library" } },
        select: { title: true },
      } as never),
    ).toEqual([{ title: "Library" }]);
    expect(transactions).toBe(2);
  });
  it("owns caller data before the port waits for its transaction", async () => {
    const { port } = await fixture();
    const queuedPort: CollectionOperationPort = {
      ...port,
      async transaction(run) {
        await Promise.resolve();
        return run(port);
      },
    };
    installCollectionDatabase({
      schema,
      entities: [],
      tables,
      port: queuedPort,
      dialect: collectionDialect,
    });
    const data = { title: "Captured before connection" };
    const result = runInstalledCollectionOperation("create", {
      collection: "tasks",
      data,
      select: { title: true },
    });
    data.title = "Changed while connection waits";
    expect(await result).toEqual({ title: "Captured before connection" });
  });

  it("creates one captured batch, returns its count, and skips empty batches", async () => {
    const { db, port, queries } = await fixture();
    const data = [
      { title: "Bulk A", ownerId: undefined },
      { title: "Bulk B", ownerId: "u1" },
    ];
    const operation = captureCollectionOperation(schema, "createMany", {
      collection: "tasks",
      data,
    });
    data[0]!.title = "changed";
    expect(await executeCollectionOperation(prepared, operation, port)).toEqual({ count: 2 });
    expect(queries).toHaveLength(1);
    expect(
      (await db.query("select title from tasks where id like 'bulk-%' order by id")).rows,
    ).toEqual([{ title: "Bulk A" }, { title: "Bulk B" }]);
    expect(await run("createMany", { collection: "tasks", data: [] }, port)).toEqual({ count: 0 });
    expect(queries).toHaveLength(1);
  });

  it.each([[{ typo: 1 }], [{ title: undefined, typo: 1 }, { id: "forbidden" }, null]])(
    "reports every invalid create row before dispatch: %j",
    async (...invalidRows) => {
      const { db, port, queries } = await fixture();
      const data = [{ title: "valid" }, ...invalidRows];
      const expected = invalidRows.map((row, index) => {
        try {
          captureCollectionOperation(schema, "create", { collection: "tasks", data: row });
        } catch (error) {
          const failure = error as Error & { code: string; fault: string; repair: unknown };
          return {
            index: index + 1,
            diagnostic: {
              code: failure.code,
              fault: failure.fault,
              message: failure.message,
              repair: failure.repair,
            },
          };
        }
        throw new Error("control row unexpectedly valid");
      });
      await expect(run("createMany", { collection: "tasks", data }, port)).rejects.toMatchObject({
        code: "KST_BULK_CREATE_ROWS_INVALID",
        repair: { id: "correct-create-rows", params: { collection: "tasks", errors: expected } },
      });
      expect(queries).toEqual([]);
      expect((await db.query("select count(*)::int as n from tasks")).rows).toEqual([{ n: 4 }]);
    },
  );

  it("keeps the batch inside its caller's larger transaction", async () => {
    const { db, port } = await fixture();
    await db.exec("begin");
    await run("create", { collection: "tasks", data: { title: "Before" } }, port);
    await run("createMany", { collection: "tasks", data: [{ title: "Batch" }] }, port);
    expect(await run("count", { collection: "tasks" }, port)).toBe(6);
    await db.exec("rollback");
    expect(await run("count", { collection: "tasks" }, port)).toBe(4);
  });

  it("validates create fields against the actual selected collection in a name union", () => {
    const resources: CollectionSchema = {
      generation: schema.generation,
      collections: Object.fromEntries(
        ["room", "equipment"].map((key) => [
          key,
          {
            key,
            entity: key,
            physicalTable: `public.${key}`,
            relations: {},
            fields: {
              id: { physicalName: "id", kind: "text" },
              name: { physicalName: "name", kind: "text", required: true },
              locationId: { physicalName: "locationId", kind: "text", required: true },
              [key === "room" ? "capacity" : "available"]: {
                physicalName: key === "room" ? "capacity" : "available",
                kind: "number",
                required: true,
                default: 1,
              },
            },
          },
        ]),
      ),
    };
    for (const kind of ["room", "equipment"]) {
      const collection = kind === "room" ? "room" : "equipment";
      const data =
        kind === "room"
          ? { name: "Resource", locationId: "id", capacity: 2 }
          : { name: "Resource", locationId: "id", available: 2 };
      expect(
        captureCollectionOperation(resources, "create", { collection, data }).options.data,
      ).toEqual(data);
      const otherCollection = kind === "room" ? "equipment" : "room";
      expect(() =>
        captureCollectionOperation(resources, "create", { collection: otherCollection, data }),
      ).toThrowError(
        expect.objectContaining({
          code: INVALID_COLLECTION_OPERATION,
          repair: {
            id: "correct-collection-operation",
            params: {
              operation: "create",
              collection: otherCollection,
              reason: "unknown-field",
              path: `options.data.${kind === "room" ? "capacity" : "available"}`,
            },
          },
        }),
      );
    }
  });

  it("omits undefined create fields only when generated create inputs make them optional", () => {
    const bookings: CollectionSchema = {
      generation: schema.generation,
      collections: {
        bookings: {
          key: "bookings",
          entity: "bookings",
          physicalTable: "public.bookings",
          relations: {},
          fields: {
            id: { physicalName: "id", kind: "text" },
            title: { physicalName: "title", kind: "text", required: true },
            seriesId: { physicalName: "seriesId", kind: "text" },
            occurrenceKey: { physicalName: "occurrenceKey", kind: "text" },
            recurrenceEnd: { physicalName: "recurrenceEnd", kind: "date" },
            timezone: { physicalName: "timezone", kind: "text", required: true, default: "UTC" },
            done: { physicalName: "done", kind: "boolean", default: false },
            metadata: { physicalName: "metadata", kind: "json" },
          },
        },
      },
    };
    const data = {
      title: "Booking",
      seriesId: undefined,
      occurrenceKey: undefined,
      recurrenceEnd: undefined,
      timezone: undefined,
      done: undefined,
      metadata: { note: "snapshot" },
    };
    const captured = captureCollectionOperation(bookings, "create", {
      collection: "bookings",
      data,
    });
    data.title = "Changed";
    data.metadata.note = "Changed";
    expect(captured.options.data).toEqual({ title: "Booking", metadata: { note: "snapshot" } });
    expect(Object.keys(captured.options.data as object)).toEqual(["title", "metadata"]);
    expect(captured.reach).toEqual({ reads: ["bookings"], writes: ["bookings"] });
    expect(
      captureCollectionOperation(bookings, "create", {
        collection: "bookings",
        data: {
          title: "",
          seriesId: "",
          occurrenceKey: null,
          recurrenceEnd: null,
          timezone: "",
          done: false,
        },
      }).options.data,
    ).toEqual({
      title: "",
      seriesId: "",
      occurrenceKey: null,
      recurrenceEnd: null,
      timezone: "",
      done: false,
    });
    for (const [invalidData, path] of [
      [{ title: undefined }, "options.data.title"],
      [{ title: "Booking", typo: undefined }, "options.data.typo"],
      [{ title: "Booking", id: undefined }, "options.data.id"],
      [{ title: "Booking", metadata: { nested: undefined } }, "options.data.metadata.nested"],
      [{ title: "Booking", metadata: [undefined] }, "options.data.metadata.0"],
    ] as const) {
      expect(() =>
        captureCollectionOperation(bookings, "create", {
          collection: "bookings",
          data: invalidData,
        }),
      ).toThrowError(
        expect.objectContaining({
          code: INVALID_COLLECTION_OPERATION,
          repair: {
            id: "correct-collection-operation",
            params: {
              operation: "create",
              collection: "bookings",
              reason: "invalid-value",
              path,
            },
          },
        }),
      );
    }
    expect(() =>
      captureCollectionOperation(bookings, "find", {
        collection: "bookings",
        where: { seriesId: { equals: undefined } },
      }),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
  });

  it("captures null-prototype data, as server-function arguments decode, into ordinary objects", () => {
    const bookings: CollectionSchema = {
      generation: schema.generation,
      collections: {
        bookings: {
          key: "bookings",
          entity: "bookings",
          physicalTable: "public.bookings",
          relations: {},
          fields: {
            id: { physicalName: "id", kind: "text" },
            title: { physicalName: "title", kind: "text", required: true },
            metadata: { physicalName: "metadata", kind: "json" },
          },
        },
      },
    };
    const decoded = <T extends object>(value: T): T =>
      Object.freeze(Object.assign(Object.create(null) as T, value));
    const data = decoded({ title: "Booking", metadata: decoded({ tags: Object.freeze(["a"]) }) });
    const captured = captureCollectionOperation(bookings, "create", {
      collection: "bookings",
      data,
    });
    expect(captured.options.data).toEqual({ title: "Booking", metadata: { tags: ["a"] } });
    expect(Object.getPrototypeOf(captured.options.data)).toBe(Object.prototype);
    expect(Object.getPrototypeOf((captured.options.data as { metadata: object }).metadata)).toBe(
      Object.prototype,
    );
    class Booking {
      title = "Booking";
    }
    expect(() =>
      captureCollectionOperation(bookings, "create", {
        collection: "bookings",
        data: new Booking(),
      }),
    ).toThrowError(
      expect.objectContaining({
        code: INVALID_COLLECTION_OPERATION,
        repair: {
          id: "correct-collection-operation",
          params: {
            operation: "create",
            collection: "bookings",
            reason: "invalid-value",
            path: "options.data",
          },
        },
      }),
    );
  });

  it("uses two-valued scalar and relation matching for reads, counts, and bulk membership", async () => {
    const { db, port } = await fixture();
    const where = { comments: { every: { body: { equals: "review" } } } };
    expect(await run("find", { collection: "tasks", where, select: { id: true } }, port)).toEqual([
      { id: "t1" },
      { id: "t4" },
    ]);
    expect(await run("count", { collection: "tasks", where }, port)).toBe(2);
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          where: { comments: { some: { body: { equals: "review" } } } },
          select: { id: true },
        },
        port,
      ),
    ).toEqual([{ id: "t1" }, { id: "t3" }, { id: "t4" }]);
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          where: { comments: { none: { body: { equals: "review" } } } },
          select: { id: true },
        },
        port,
      ),
    ).toEqual([{ id: "t2" }]);
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          where: {
            comments: {
              some: { body: { equals: "review" } },
              none: { body: { equals: null } },
            },
          },
          select: { id: true },
        },
        port,
      ),
    ).toEqual([{ id: "t1" }, { id: "t4" }]);
    expect(
      await run(
        "find",
        { collection: "tasks", where: { owner: { name: { equals: null } } }, select: { id: true } },
        port,
      ),
    ).toEqual([]);
    expect(
      await run(
        "find",
        { collection: "tasks", where: { ownerId: { equals: null } }, select: { id: true } },
        port,
      ),
    ).toEqual([{ id: "t3" }]);
    expect(
      await run(
        "find",
        { collection: "comments", where: { body: { not_equals: "review" } }, select: { id: true } },
        port,
      ),
    ).toEqual([{ id: "c2" }, { id: "c4" }]);
    expect(
      await run(
        "find",
        {
          collection: "comments",
          where: { body: { not_in: ["review", null] } },
          select: { id: true },
        },
        port,
      ),
    ).toEqual([]);
    expect(
      await run(
        "find",
        { collection: "comments", where: { body: { not_like: "%review%" } }, select: { id: true } },
        port,
      ),
    ).toEqual([{ id: "c2" }, { id: "c4" }]);
    expect(await run("count", { collection: "comments", where: { body: { in: [] } } }, port)).toBe(
      0,
    );
    expect(
      await run("count", { collection: "comments", where: { body: { not_in: [] } } }, port),
    ).toBe(5);
    expect(
      await run("count", { collection: "comments", where: { body: { contains: "_" } } }, port),
    ).toBe(0);
    expect(await run("count", { collection: "tasks", where: { or: [] } }, port)).toBe(0);
    expect(await run("count", { collection: "tasks", where: { and: [] } }, port)).toBe(4);
    expect(
      await run("updateMany", { collection: "tasks", where, data: { title: "Done" } }, port),
    ).toEqual({ count: 2 });
    expect(
      await run("count", { collection: "tasks", where: { title: { equals: "Done" } } }, port),
    ).toBe(2);
    await db.exec("insert into tasks values ('t0','Empty',null)");
    expect(await run("find", { collection: "tasks", where, select: { id: true } }, port)).toEqual([
      { id: "t0" },
      { id: "t1" },
      { id: "t4" },
    ]);
    expect(
      await run("updateMany", { collection: "tasks", where: {}, data: { title: "All" } }, port),
    ).toEqual({ count: 5 });
  });

  it("reads a bare where value as equals, in the same statement, wherever a where goes", async () => {
    const { db, port, queries } = await fixture();
    await db.exec(
      "update tasks set estimate = 3, done = true, status = 'open', due = '2026-03-02T00:00:00Z' where id = 't1'",
    );
    const due = new Date("2026-03-02T00:00:00Z");
    const pairs: readonly (readonly [Record<string, unknown>, Record<string, unknown>])[] = [
      // A reference compares only with a uuid, which these text ids are not.
      [{ ownerId: "u1" }, { ownerId: { equals: "u1" } }],
      [{ title: "A" }, { title: { equals: "A" } }],
      [
        { id: "t2", title: "B" },
        { id: { equals: "t2" }, title: { equals: "B" } },
      ],
      [
        { estimate: 3, done: true, status: "open", due },
        {
          estimate: { equals: 3 },
          done: { equals: true },
          status: { equals: "open" },
          due: { equals: due },
        },
      ],
      [{ reviewerId: null }, { reviewerId: { equals: null } }],
      [
        { or: [{ title: "A" }, { and: [{ title: "D" }] }] },
        { or: [{ title: { equals: "A" } }, { and: [{ title: { equals: "D" } }] }] },
      ],
      [{ owner: { name: "Ada" } }, { owner: { name: { equals: "Ada" } } }],
      [
        { comments: { some: { body: "review" }, none: { body: null } } },
        { comments: { some: { body: { equals: "review" } }, none: { body: { equals: null } } } },
      ],
    ];
    for (const [bare, operator] of pairs) {
      queries.length = 0;
      const rows = await run(
        "find",
        { collection: "tasks", where: bare, select: { id: true } },
        port,
      );
      const statements = queries.splice(0);
      if (!("ownerId" in bare)) expect(rows).not.toEqual([]);
      expect(rows).toEqual(
        await run("find", { collection: "tasks", where: operator, select: { id: true } }, port),
      );
      expect(queries).toEqual(statements);
    }
    const where = { title: "A" };
    expect(await run("count", { collection: "tasks", where }, port)).toBe(1);
    expect(where).toEqual({ title: "A" });
    expect(
      await run(
        "find",
        {
          collection: "users",
          where: { id: "u1" },
          select: { tasks: { where: { title: "B" }, select: { id: true } } },
        },
        port,
      ),
    ).toEqual([{ tasks: [{ id: "t2" }] }]);
    expect(
      await run(
        "find",
        {
          collection: "users",
          where: { name: "Ada" },
          select: { id: true },
          rollups: { done: { from: "tasks", on: "ownerId", count: true, where: { done: true } } },
        },
        port,
      ),
    ).toEqual([{ id: "u1", _rollups: { done: 1 } }]);
    // update's guard: "sends a bare where value to the port as its equals guard" above.
    expect(
      await run(
        "updateMany",
        { collection: "tasks", where: { title: "D" }, data: { title: "Y" } },
        port,
      ),
    ).toEqual({ count: 1 });
  });

  it("keeps a json field and a bare array to the operator form, and checks a bare value as equals", () => {
    const refused = (where: unknown) => {
      try {
        captureCollectionOperation(schema, "find", { collection: "tasks", where });
      } catch (error) {
        return (error as { repair: { params: { path: string; reason: string } } }).repair.params;
      }
      throw new Error("captured");
    };
    // A json field's object is data, so a bare one would read as operators.
    expect(refused({ meta: { a: 1 } })).toMatchObject({
      path: "options.where.meta.a",
      reason: "invalid-filter",
    });
    for (const meta of ["x", 1, null])
      expect(refused({ meta })).toMatchObject({
        path: "options.where.meta",
        reason: "invalid-option",
      });
    expect(refused({ title: ["A"] })).toMatchObject({
      path: "options.where.title",
      reason: "invalid-option",
    });
    expect(refused({ estimate: "3" })).toMatchObject({
      path: "options.where.estimate",
      reason: "invalid-value",
    });
    expect(refused({ status: "pending" })).toMatchObject({
      path: "options.where.status",
      reason: "invalid-value",
    });
  });

  it("returns exact selected keys and applies nested pagination independently for each parent", async () => {
    const { db, port, queries } = await fixture();
    await db.exec("insert into comments values ('c6','t1','more'),('c7','t3','more')");
    const result = await run(
      "find",
      {
        collection: "tasks",
        select: {
          title: true,
          owner: { select: { name: true } },
          comments: {
            where: { body: { exists: true } },
            sort: [{ body: "desc" }],
            limit: 1,
            select: { body: true },
          },
        },
      },
      port,
    );
    expect(result).toEqual([
      { title: "A", owner: { name: "Ada" }, comments: [{ body: "review" }] },
      { title: "B", owner: { name: "Ada" }, comments: [] },
      { title: "C", owner: null, comments: [{ body: "review" }] },
      { title: "D", owner: { name: "Grace" }, comments: [{ body: "review" }] },
    ]);
    // One relational statement pages the comments of every task.
    expect(queries).toHaveLength(1);
    // Nested offset applies per parent.
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          where: { title: { in: ["A", "C"] } },
          select: {
            title: true,
            comments: { sort: [{ body: "asc" }], limit: 1, offset: 1, select: { body: true } },
          },
        },
        port,
      ),
    ).toEqual([
      { title: "A", comments: [{ body: "review" }] },
      { title: "C", comments: [{ body: "review" }] },
    ]);
    // A where on a to-one selection yields null and keeps the parent.
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          select: {
            title: true,
            owner: { where: { name: { equals: "Grace" } }, select: { name: true } },
          },
        },
        port,
      ),
    ).toEqual([
      { title: "A", owner: null },
      { title: "B", owner: null },
      { title: "C", owner: null },
      { title: "D", owner: { name: "Grace" } },
    ]);
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          limit: 1,
          offset: 1,
          select: { title: true },
          sort: [{ title: "asc" }],
        },
        port,
      ),
    ).toEqual([{ title: "B" }]);
    expect(
      await run(
        "findOne",
        { collection: "tasks", where: { title: { equals: "absent" } }, select: {} },
        port,
      ),
    ).toBeNull();
  });

  it("delegates writes per record, returns pre-delete selection, and fails missing singles", async () => {
    const { port } = await fixture();
    expect(
      await run(
        "create",
        { collection: "tasks", data: { title: "E" }, select: { id: true, title: true } },
        port,
      ),
    ).toEqual({ id: "t5", title: "E" });
    expect(
      await run(
        "update",
        { collection: "tasks", id: "t5", data: { title: "Changed" }, select: { title: true } },
        port,
      ),
    ).toEqual({ title: "Changed" });
    expect(
      await run("remove", { collection: "tasks", id: "t5", select: { title: true } }, port),
    ).toEqual({ title: "Changed" });
    await expect(run("remove", { collection: "tasks", id: "t5" }, port)).rejects.toMatchObject({
      code: COLLECTION_RECORD_NOT_FOUND,
      [Symbol.for("solid.SafeError")]: true,
      repair: { id: "refresh-row-and-retry" },
    });
    await expect(
      run("update", { collection: "tasks", id: "t5", data: { title: "X" } }, port),
    ).rejects.toMatchObject({ code: COLLECTION_RECORD_NOT_FOUND });
    expect(
      await run(
        "removeMany",
        { collection: "tasks", where: { title: { equals: "missing" } } },
        port,
      ),
    ).toEqual({ count: 0 });
  });

  it("loads stored related fields with true exactly as with empty nested options", async () => {
    const { port } = await fixture();
    const input = { collection: "tasks", select: { title: true, owner: true, comments: true } };
    const captured = captureCollectionOperation(schema, "find", input);
    expect(captured.reach).toEqual({ reads: ["comments", "tasks", "users"], writes: [] });
    const result = await executeCollectionOperation(prepared, captured, port);
    expect(result).toEqual(
      await run(
        "find",
        {
          collection: "tasks",
          select: { title: true, owner: {}, comments: {} },
        },
        port,
      ),
    );
    expect(result).toEqual([
      {
        title: "A",
        owner: { id: "u1", name: "Ada" },
        comments: [{ id: "c1", taskId: "t1", body: "review" }],
      },
      {
        title: "B",
        owner: { id: "u1", name: "Ada" },
        comments: [{ id: "c2", taskId: "t2", body: null }],
      },
      {
        title: "C",
        owner: null,
        comments: [
          { id: "c3", taskId: "t3", body: "review" },
          { id: "c4", taskId: "t3", body: null },
        ],
      },
      {
        title: "D",
        owner: { id: "u2", name: "Grace" },
        comments: [{ id: "c5", taskId: "t4", body: "review" }],
      },
    ]);
    expect(
      await run(
        "update",
        { collection: "tasks", id: "t1", data: { title: "Updated" }, select: { owner: true } },
        port,
      ),
    ).toEqual({ owner: { id: "u1", name: "Ada" } });
    expect(() =>
      captureCollectionOperation(schema, "find", { collection: "tasks", select: { owner: false } }),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
  });

  it("joins an unselected link field and pages every level in one statement", async () => {
    const { db, port, queries } = await fixture();
    expect(
      await run(
        "find",
        { collection: "tasks", select: { owner: { select: { name: true } } } },
        port,
      ),
    ).toStrictEqual([
      { owner: { name: "Ada" } },
      { owner: { name: "Ada" } },
      { owner: null },
      { owner: { name: "Grace" } },
    ]);
    expect(queries).toHaveLength(1);
    // 100 rows per parent by default, at the root and inside a to-many; `limit: null` reads all.
    await db.exec(
      "insert into comments select 'x' || n, 't1', 'bulk' from generate_series(1, 120) as n",
    );
    expect(await run("find", { collection: "comments", select: { id: true } }, port)).toHaveLength(
      100,
    );
    const [nested] = (await run(
      "find",
      {
        collection: "tasks",
        where: { title: { equals: "A" } },
        select: { comments: { select: { id: true } } },
      },
      port,
    )) as { comments: unknown[] }[];
    expect(nested!.comments).toHaveLength(100);
    const [all] = (await run(
      "find",
      {
        collection: "tasks",
        where: { title: { equals: "A" } },
        select: { comments: { select: { id: true }, limit: null } },
      },
      port,
    )) as { comments: unknown[] }[];
    expect(all!.comments).toHaveLength(121);
  });

  it("reads two relations to one target, a self-relation and a relation filter inside a nested where", async () => {
    const { port, queries } = await fixture();
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          select: {
            owner: { select: { name: true } },
            reviewer: { select: { name: true } },
            parent: { select: { title: true } },
            children: { select: { title: true }, sort: [{ title: "desc" }] },
          },
        },
        port,
      ),
    ).toStrictEqual([
      {
        owner: { name: "Ada" },
        reviewer: { name: "Grace" },
        parent: null,
        children: [{ title: "C" }, { title: "B" }],
      },
      { owner: { name: "Ada" }, reviewer: null, parent: { title: "A" }, children: [] },
      { owner: null, reviewer: null, parent: { title: "A" }, children: [] },
      { owner: { name: "Grace" }, reviewer: { name: "Ada" }, parent: null, children: [] },
    ]);
    expect(queries).toHaveLength(1);
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          where: { parent: { title: { equals: "A" } } },
          select: { id: true },
        },
        port,
      ),
    ).toEqual([{ id: "t2" }, { id: "t3" }]);
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          where: { children: { some: { ownerId: { equals: null } } } },
          select: { id: true },
        },
        port,
      ),
    ).toEqual([{ id: "t1" }]);
    // The root and the nested filter each open relation subqueries; their aliases never collide.
    expect(
      await run(
        "find",
        {
          collection: "users",
          where: { tasks: { some: { title: { equals: "A" } } } },
          select: {
            name: true,
            tasks: {
              where: { comments: { some: { body: { equals: "review" } } } },
              select: { title: true },
            },
          },
        },
        port,
      ),
    ).toStrictEqual([{ name: "Ada", tasks: [{ title: "A" }] }]);
  });

  it("decodes date and JSON fields identically at the root and inside relations, and binds them in filters", async () => {
    const { db, port } = await fixture();
    const due = new Date("2026-10-07T12:34:56.789Z");
    const metas = [
      { nested: { list: [1, "two", null] } },
      ["a", 1],
      "plain",
      '{"looks":"like json"}',
    ];
    // A non-UTC session zone with a fractional offset checks timestamp text decoding inside JSON.
    await db.exec("set time zone 'Asia/Kolkata'");
    const estimates = [0.1 + 0.2, -1e-7, null, 2.5];
    for (const [index, id] of ["t1", "t2", "t3", "t4"].entries()) {
      await db.query(
        "update tasks set due = $1, meta = $2::jsonb, estimate = $3, done = $4, status = $5 where id = $6",
        [
          index === 2 ? null : due.toISOString(),
          JSON.stringify(metas[index]),
          estimates[index],
          index % 2 === 0,
          index === 3 ? "closed" : "open",
          id,
        ],
      );
    }
    const fields = {
      title: true,
      due: true,
      meta: true,
      estimate: true,
      done: true,
      status: true,
    } as const;
    const root = (await run("find", { collection: "tasks", select: fields }, port)) as Record<
      string,
      unknown
    >[];
    expect(root).toStrictEqual([
      { title: "A", due, meta: metas[0], estimate: 0.1 + 0.2, done: true, status: "open" },
      { title: "B", due, meta: metas[1], estimate: -1e-7, done: false, status: "open" },
      { title: "C", due: null, meta: metas[2], estimate: null, done: true, status: "open" },
      { title: "D", due, meta: metas[3], estimate: 2.5, done: false, status: "closed" },
    ]);
    const users = (await run(
      "find",
      { collection: "users", select: { tasks: { select: fields } } },
      port,
    )) as { tasks: unknown[] }[];
    expect(users.flatMap((user) => user.tasks)).toStrictEqual([root[0], root[1], root[3]]);
    const children = await run(
      "find",
      {
        collection: "tasks",
        where: { parentId: { exists: true } },
        select: { parent: { select: fields } },
      },
      port,
    );
    expect(children).toStrictEqual([{ parent: root[0] }, { parent: root[0] }]);
    const ids = async (where: unknown) =>
      run("find", { collection: "tasks", where, select: { id: true } }, port);
    expect(await ids({ due: { equals: due } })).toEqual([{ id: "t1" }, { id: "t2" }, { id: "t4" }]);
    expect(await ids({ due: { less_than: due } })).toEqual([]);
    expect(await ids({ meta: { equals: metas[3] } })).toEqual([{ id: "t4" }]);
    expect(await ids({ meta: { in: [metas[0], metas[1]] } })).toEqual([{ id: "t1" }, { id: "t2" }]);
    expect(await ids({ meta: { not_in: [metas[2], null] } })).toEqual([
      { id: "t1" },
      { id: "t2" },
      { id: "t4" },
    ]);
    expect(
      await run(
        "find",
        {
          collection: "users",
          select: { tasks: { where: { due: { equals: due } }, select: { title: true } } },
        },
        port,
      ),
    ).toStrictEqual([{ tasks: [{ title: "A" }, { title: "B" }] }, { tasks: [{ title: "D" }] }]);
  });

  it("reads the lowest id through a to-one join onto a non-unique field", async () => {
    const { db, port } = await fixture();
    await db.exec(
      "insert into users values ('u3', 'Linus'); insert into tasks (id, title, owner_id) values ('t9', 'Later', 'u3'); insert into tasks (id, title, owner_id) values ('t8', 'Earlier', 'u3');",
    );
    expect(
      await run(
        "findById",
        { collection: "users", id: "u3", select: { firstTask: { select: { id: true } } } },
        port,
      ),
    ).toStrictEqual({ firstTask: { id: "t8" } });
  });

  it("counts each row's linked records in the read statement (#1192)", async () => {
    const { db, port, queries } = await fixture();
    const linked = { subtasks: { from: "tasks", on: "parentId", count: true } };
    expect(
      await run("find", { collection: "tasks", select: { id: true }, rollups: linked }, port),
    ).toStrictEqual([
      { id: "t1", _rollups: { subtasks: 2 } },
      { id: "t2", _rollups: { subtasks: 0 } },
      { id: "t3", _rollups: { subtasks: 0 } },
      { id: "t4", _rollups: { subtasks: 0 } },
    ]);
    // One statement for every row's counts.
    expect(queries).toHaveLength(1);
    // findById takes the same rollups, for a record page; a record with no links counts 0.
    for (const [id, subtasks] of [
      ["t1", 2],
      ["t2", 0],
    ] as const)
      expect(
        await run(
          "findById",
          { collection: "tasks", id, select: { id: true }, labels: true, rollups: linked },
          port,
        ),
      ).toStrictEqual({ id, _labels: {}, _label: id, _rollups: { subtasks } });
    expect(queries).toHaveLength(3);
    const users = () =>
      run(
        "find",
        {
          collection: "users",
          rollups: { owned: { from: "tasks", on: "ownerId", count: true } },
          labels: true,
          where: { name: { exists: true } },
          limit: 5,
        },
        port,
      );
    expect(await users()).toStrictEqual([
      { id: "u1", name: "Ada", _labels: {}, _label: "u1", _rollups: { owned: 2 } },
      { id: "u2", name: "Grace", _labels: {}, _label: "u2", _rollups: { owned: 1 } },
    ]);
    // A task added for Grace counts on the next read.
    await db.exec("insert into tasks (id, title, owner_id) values ('t5', 'E', 'u2')");
    expect(((await users()) as { _rollups: unknown }[]).map((row) => row._rollups)).toEqual([
      { owned: 2 },
      { owned: 2 },
    ]);
  });

  it("totals each row's linked records in the read statement and reaches their collection", async () => {
    const { db, port, queries } = await fixture();
    await db.exec(`
      update tasks set estimate = 3, status = 'open', due = '2026-03-02T00:00:00Z' where id = 't1';
      update tasks set estimate = 5, status = 'closed', due = '2026-01-05T00:00:00Z' where id = 't2';
      update tasks set estimate = 7, status = 'open' where id = 't3';
      update tasks set estimate = 2, status = 'closed' where id = 't4';
    `);
    const rollups = {
      openEstimate: {
        from: "tasks",
        on: "ownerId",
        sum: "estimate",
        where: { status: { equals: "open" } },
      },
      taskCount: { from: "tasks", on: "ownerId", count: true },
      mean: {
        from: "tasks",
        on: "ownerId",
        average: "estimate",
        where: { status: { equals: "open" } },
      },
      firstDue: { from: "tasks", on: "ownerId", min: "due" },
      reviewing: { from: "tasks", on: "reviewerId", max: "estimate" },
    };
    const rows = await run("find", { collection: "users", select: { name: true }, rollups }, port);
    expect(rows).toStrictEqual([
      {
        name: "Ada",
        _rollups: {
          openEstimate: 3,
          taskCount: 2,
          mean: 3,
          firstDue: new Date("2026-01-05T00:00:00Z"),
          reviewing: 2,
        },
      },
      // No open task: the sum is 0, the average null; t4's due is null, so the min is null too.
      {
        name: "Grace",
        _rollups: { openEstimate: 0, taskCount: 1, mean: null, firstDue: null, reviewing: 3 },
      },
    ]);
    // One statement for every row's totals, beside labels.
    expect(queries).toHaveLength(1);
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          select: { title: true },
          where: { parentId: { exists: false } },
          labels: true,
          rollups: { childEstimate: { from: "tasks", on: "parentId", sum: "estimate" } },
        },
        port,
      ),
    ).toStrictEqual([
      { title: "A", _labels: {}, _label: "t1", _rollups: { childEstimate: 12 } },
      { title: "D", _labels: {}, _label: "t4", _rollups: { childEstimate: 0 } },
    ]);
    expect(
      captureCollectionOperation(schema, "find", {
        collection: "users",
        select: { id: true },
        rollups: { reviews: { from: "tasks", on: "reviewerId", count: true } },
      }).reach.reads,
    ).toEqual(["tasks", "users"]);
    expect(
      await run("find", { collection: "users", select: { id: true }, rollups: {} }, port),
    ).toStrictEqual([
      { id: "u1", _rollups: {} },
      { id: "u2", _rollups: {} },
    ]);
  });

  it("picks one field of the latest or earliest linked record by a number or date field, in the read statement", async () => {
    const { db, port, queries } = await fixture();
    await db.exec(`
      update tasks set estimate = 3, status = 'open', due = '2026-03-02T00:00:00Z' where id = 't1';
      update tasks set estimate = 5, status = 'closed', due = '2026-01-05T00:00:00Z' where id = 't2';
      update tasks set estimate = 2, status = 'closed' where id = 't4';
    `);
    const rollups = {
      lastTitle: { from: "tasks", on: "ownerId", latest: "title", by: "due" },
      firstTitle: { from: "tasks", on: "ownerId", earliest: "title", by: "due" },
      openDue: {
        from: "tasks",
        on: "ownerId",
        latest: "due",
        by: "estimate",
        where: { status: { equals: "open" } },
      },
      biggest: { from: "tasks", on: "ownerId", latest: "status", by: "estimate" },
    };
    const rows = await run("find", { collection: "users", select: { name: true }, rollups }, port);
    expect(rows).toStrictEqual([
      {
        name: "Ada",
        _rollups: {
          lastTitle: "A",
          firstTitle: "B",
          openDue: new Date("2026-03-02T00:00:00Z"),
          biggest: "closed",
        },
      },
      // t4 has no due, so no record orders by it; no open task picks nothing.
      {
        name: "Grace",
        _rollups: { lastTitle: null, firstTitle: null, openDue: null, biggest: "closed" },
      },
    ]);
    expect(queries).toHaveLength(1);
    // Equal `by` values: the latest is the greater id, the earliest the lesser.
    await db.exec(`update tasks set due = '2026-03-02T00:00:00Z' where id = 't2'`);
    const tied = await run(
      "find",
      {
        collection: "users",
        select: { id: true },
        where: { id: { equals: "u1" } },
        rollups: { lastTitle: rollups.lastTitle, firstTitle: rollups.firstTitle },
      },
      port,
    );
    expect(tied).toStrictEqual([{ id: "u1", _rollups: { lastTitle: "B", firstTitle: "A" } }]);
  });

  it("refuses each invalid rollup at its path before dispatch", () => {
    const valid = { from: "tasks", on: "ownerId", sum: "estimate" };
    for (const [rollups, path] of [
      ["tasks", "options.rollups"],
      [{ name: valid }, "options.rollups.name"],
      [{ tasks: valid }, "options.rollups.tasks"],
      [{ id: valid }, "options.rollups.id"],
      [
        JSON.parse('{"__proto__": {"from": "tasks", "on": "ownerId", "count": true}}'),
        "options.rollups.__proto__",
      ],
      [{ total: { ...valid, from: "missing" } }, "options.rollups.total.from"],
      // `on` must be a stored relationship of `from` that targets the listed collection.
      [{ total: { ...valid, on: "parentId" } }, "options.rollups.total.on"],
      [{ total: { ...valid, on: "title" } }, "options.rollups.total.on"],
      [{ total: { ...valid, on: "owner" } }, "options.rollups.total.on"],
      [{ total: { from: "comments", on: "taskId", count: true } }, "options.rollups.total.on"],
      [{ total: { from: "tasks", on: "ownerId" } }, "options.rollups.total"],
      [{ total: { ...valid, count: true } }, "options.rollups.total"],
      [{ total: { from: "tasks", on: "ownerId", sum: "title" } }, "options.rollups.total.sum"],
      [{ total: { from: "tasks", on: "ownerId", min: "done" } }, "options.rollups.total.min"],
      [{ total: { from: "tasks", on: "ownerId", count: false } }, "options.rollups.total.count"],
      [
        { total: { ...valid, where: { title: { greater_than: 1 } } } },
        "options.rollups.total.where.title.greater_than",
      ],
      [{ total: { ...valid, where: { nope: { equals: 1 } } } }, "options.rollups.total.where.nope"],
      // A relation path in `where`, to-one or to-many, is not taken.
      [
        { total: { ...valid, where: { owner: { name: { equals: "Ada" } } } } },
        "options.rollups.total.where.owner",
      ],
      [
        {
          total: { ...valid, where: { or: [{ comments: { some: { body: { exists: true } } } }] } },
        },
        "options.rollups.total.where.or.0.comments",
      ],
      [{ total: { ...valid, extra: 1 } }, "options.rollups.total"],
      // A pick takes one field that is no json or blob field, and `by`, a number or date field.
      [{ total: { from: "tasks", on: "ownerId", latest: "title" } }, "options.rollups.total.by"],
      [
        { total: { from: "tasks", on: "ownerId", latest: "title", by: "status" } },
        "options.rollups.total.by",
      ],
      [
        { total: { from: "tasks", on: "ownerId", latest: "meta", by: "due" } },
        "options.rollups.total.latest",
      ],
      [
        { total: { from: "tasks", on: "ownerId", earliest: "nope", by: "due" } },
        "options.rollups.total.earliest",
      ],
      [
        { total: { from: "tasks", on: "ownerId", latest: "title", earliest: "title", by: "due" } },
        "options.rollups.total",
      ],
      [{ total: { ...valid, by: "due" } }, "options.rollups.total"],
    ] as const) {
      expect(() =>
        captureCollectionOperation(schema, "find", { collection: "users", rollups }),
      ).toThrowError(
        expect.objectContaining({
          code: INVALID_COLLECTION_OPERATION,
          repair: expect.objectContaining({ params: expect.objectContaining({ path }) }),
        }),
      );
    }
    // Only `find` takes rollups.
    expect(() =>
      captureCollectionOperation(schema, "findOne", {
        collection: "users",
        rollups: { total: valid },
      }),
    ).toThrowError(
      expect.objectContaining({
        repair: expect.objectContaining({
          params: expect.objectContaining({ path: "options.rollups" }),
        }),
      }),
    );
  });

  it("refuses a port that returns object rows", async () => {
    const { db, port } = await fixture();
    const objects: CollectionOperationPort = {
      ...port,
      query: async (statement) => (await db.query(statement.sql, [...statement.params])).rows,
    };
    // Drizzle wraps the reader's refusal as the query failure's cause.
    const refusal = {
      cause: expect.objectContaining({
        message: "collection query port returned non-positional rows",
      }),
    };
    await expect(
      run("find", { collection: "tasks", select: { title: true } }, objects),
    ).rejects.toMatchObject(refusal);
    await expect(run("count", { collection: "tasks" }, objects)).rejects.toMatchObject(refusal);
  });

  it("refuses tables that disagree with the physical table and column names", () => {
    expect(() =>
      prepareCollectionDatabase(
        {
          ...schema,
          collections: {
            ...schema.collections,
            users: { ...schema.collections.users!, physicalTable: "other.users" },
          },
        },
        tables,
        collectionDialect,
      ),
    ).toThrow("collection users table is not other.users");
    expect(() =>
      prepareCollectionDatabase(
        schema,
        { ...tables, users: pgTable("people", { id: text("id"), name: text("name") }) },
        collectionDialect,
      ),
    ).toThrow("collection users table is not public.users");
    expect(() =>
      prepareCollectionDatabase(
        schema,
        { ...tables, users: pgTable("users", { id: text("id"), name: text("full_name") }) },
        collectionDialect,
      ),
    ).toThrow("collection users table has no column name for name");
    expect(() =>
      prepareCollectionDatabase(schema, { ...tables, users: {} }, collectionDialect),
    ).toThrow("collection users has no generated Drizzle table");
  });

  it("returns an empty object for an empty selection at the root and inside a relation", async () => {
    const { port } = await fixture();
    expect(
      await run(
        "find",
        { collection: "tasks", where: { title: { equals: "A" } }, select: {} },
        port,
      ),
    ).toStrictEqual([{}]);
    expect(
      await run(
        "findOne",
        { collection: "tasks", where: { title: { equals: "A" } }, select: {} },
        port,
      ),
    ).toStrictEqual({});
    expect(
      await run(
        "find",
        {
          collection: "tasks",
          where: { title: { in: ["C", "D"] } },
          select: { owner: { select: {} }, comments: { select: {}, limit: 1 } },
        },
        port,
      ),
    ).toStrictEqual([
      { owner: null, comments: [{}] },
      { owner: {}, comments: [{}] },
    ]);
  });

  // FieldFilter's server check admits FilterBar's shape for any key; find refuses relation keys.
  it.each([
    ["owner", { in: ["u1"] }, "unknown-field", "options.where.and.0.owner.in"],
    ["owner", { equals: true }, "unknown-field", "options.where.and.0.owner.equals"],
    [
      "owner",
      { greater_than_equal: new Date("2026-10-01T00:00:00Z") },
      "unknown-field",
      "options.where.and.0.owner.greater_than_equal",
    ],
    ["comments", { in: ["c1"] }, "invalid-filter", "options.where.and.0.comments.in"],
  ])(
    "refuses relation key %s in FilterBar's shape %j with KST_COLLECTION_OPERATION_INVALID before dispatch",
    (key, operators, reason, path) => {
      expect(() =>
        captureCollectionOperation(schema, "find", {
          collection: "tasks",
          where: { and: [{ [key]: operators }] },
        }),
      ).toThrowError(
        expect.objectContaining({
          code: INVALID_COLLECTION_OPERATION,
          repair: {
            id: "correct-collection-operation",
            params: { operation: "find", collection: "tasks", reason, path },
          },
        }),
      );
    },
  );

  it("captures data-only options and refuses unknown, omitted, invalid, and stale inputs", async () => {
    const { port } = await fixture();
    const input = {
      collection: "tasks",
      where: { title: { equals: "A" } },
      select: { title: true },
    };
    const captured = captureCollectionOperation(schema, "find", input);
    input.where.title.equals = "B";
    expect(await executeCollectionOperation(prepared, captured, port)).toEqual([{ title: "A" }]);
    expect(() =>
      captureCollectionOperation(schema, "find", {
        collection: "tasks",
        where: { typo: { equals: "A" } },
      }),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
    expect(() =>
      captureCollectionOperation(schema, "find", { collection: "constructor" }),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
    expect(() =>
      captureCollectionOperation(schema, "find", {
        collection: "tasks",
        where: { toString: { equals: "A" } },
      }),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
    expect(() =>
      captureCollectionOperation(schema, "find", {
        collection: "tasks",
        where: { title: { greater_than: "A" } },
      }),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
    expect(() =>
      captureCollectionOperation(schema, "removeMany", { collection: "tasks" }),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
    expect(() =>
      captureCollectionOperation(schema, "find", { collection: "tasks", select: { title: false } }),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
    expect(() =>
      captureCollectionOperation(
        schema,
        "removeMany",
        JSON.parse('{"collection":"tasks","where":{"__proto__":1}}'),
      ),
    ).toThrowError(expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }));
    const accessor = Object.defineProperty({ collection: "tasks" }, "where", {
      get() {
        throw new Error("executed accessor");
      },
      enumerable: true,
    });
    expect(() => captureCollectionOperation(schema, "find", accessor)).toThrowError(
      expect.objectContaining({ code: INVALID_COLLECTION_OPERATION }),
    );
    await expect(
      executeCollectionOperation(
        prepareCollectionDatabase(
          { ...schema, generation: "accepted-2" },
          tables,
          collectionDialect,
        ),
        captured,
        port,
      ),
    ).rejects.toMatchObject({
      code: INVALID_COLLECTION_OPERATION,
      repair: {
        id: "correct-collection-operation",
        params: {
          operation: "find",
          collection: "tasks",
          path: "generation",
          reason: "stale-generation",
        },
      },
    });
    await expect(executeCollectionOperation(prepared, { ...captured }, port)).rejects.toMatchObject(
      {
        code: INVALID_COLLECTION_OPERATION,
        repair: {
          params: {
            operation: "find",
            collection: "tasks",
            path: "operation",
            reason: "invalid-option",
          },
        },
      },
    );
    const date = new Date("2026-09-22T00:00:00.000Z");
    const dated = captureCollectionOperation(schema, "find", {
      collection: "tasks",
      where: { due: { equals: date } },
    });
    date.setFullYear(2000);
    (dated.options.where as { due: { equals: Date } }).due.equals.setFullYear(2001);
    const statements: unknown[][] = [];
    await executeCollectionOperation(prepared, dated, {
      ...port,
      query: async (statement) => {
        statements.push([...statement.params]);
        return [];
      },
    });
    expect(statements[0]![0]).toBe("2026-09-22T00:00:00.000Z");
  });
});

// Labels: one label relation per titled relationship target, inside the read statement.
const LONG = "responsiblePersonForTheQuarterlyPlanningReviewMeeting";
const labelSchema: CollectionSchema = {
  generation: "labels-1",
  collections: {
    people: {
      key: "people",
      entity: "people",
      physicalTable: "public.people",
      title: "name",
      fields: {
        id: { physicalName: "id", kind: "text" },
        name: { physicalName: "name", kind: "text" },
      },
      relations: {},
    },
    teams: {
      key: "teams",
      entity: "teams",
      physicalTable: "public.teams",
      fields: {
        id: { physicalName: "id", kind: "text" },
        code: { physicalName: "code", kind: "text" },
      },
      relations: {},
    },
    milestones: {
      key: "milestones",
      entity: "milestones",
      physicalTable: "public.milestones",
      title: "due",
      fields: {
        id: { physicalName: "id", kind: "text" },
        due: { physicalName: "due", kind: "date" },
      },
      relations: {},
    },
    tasks: {
      key: "tasks",
      entity: "tasks",
      physicalTable: "public.tasks",
      title: "title",
      fields: {
        id: { physicalName: "id", kind: "text" },
        title: { physicalName: "title", kind: "text" },
        ownerId: { physicalName: "owner_id", kind: "reference" },
        reviewerId: { physicalName: "reviewer_id", kind: "reference" },
        parentId: { physicalName: "parent_id", kind: "reference" },
        teamId: { physicalName: "team_id", kind: "reference" },
        milestoneId: { physicalName: "milestone_id", kind: "reference" },
      },
      relations: {
        owner: { target: "people", sourceField: "ownerId", targetField: "id", cardinality: "one" },
        reviewer: {
          target: "people",
          sourceField: "reviewerId",
          targetField: "id",
          cardinality: "one",
        },
        parent: { target: "tasks", sourceField: "parentId", targetField: "id", cardinality: "one" },
        team: { target: "teams", sourceField: "teamId", targetField: "id", cardinality: "one" },
        milestone: {
          target: "milestones",
          sourceField: "milestoneId",
          targetField: "id",
          cardinality: "one",
        },
        children: {
          target: "tasks",
          sourceField: "id",
          targetField: "parentId",
          cardinality: "many",
        },
      },
    },
    // Relationship names longer than PostgreSQL's 63-byte identifiers once prefixed, sharing 53 chars.
    reviews: {
      key: "reviews",
      entity: "reviews",
      physicalTable: "public.reviews",
      fields: {
        id: { physicalName: "id", kind: "text" },
        [`${LONG}FirstId`]: { physicalName: "first_id", kind: "reference" },
        [`${LONG}SecondId`]: { physicalName: "second_id", kind: "reference" },
      },
      relations: {
        [`${LONG}First`]: {
          target: "people",
          sourceField: `${LONG}FirstId`,
          targetField: "id",
          cardinality: "one",
        },
        [`${LONG}Second`]: {
          target: "people",
          sourceField: `${LONG}SecondId`,
          targetField: "id",
          cardinality: "one",
        },
      },
    },
  },
};
const labelTables = {
  people: pgTable("people", { id: text("id").notNull(), name: text("name") }),
  teams: pgTable("teams", { id: text("id").notNull(), code: text("code") }),
  milestones: pgTable("milestones", {
    id: text("id").notNull(),
    due: timestamp("due", { withTimezone: true }),
  }),
  tasks: pgTable("tasks", {
    id: text("id").notNull(),
    title: text("title"),
    ownerId: text("owner_id"),
    reviewerId: text("reviewer_id"),
    parentId: text("parent_id"),
    teamId: text("team_id"),
    milestoneId: text("milestone_id"),
  }),
  reviews: pgTable("reviews", {
    id: text("id").notNull(),
    [`${LONG}FirstId`]: text("first_id"),
    [`${LONG}SecondId`]: text("second_id"),
  }),
};
const labelDatabase = prepareCollectionDatabase(labelSchema, labelTables, collectionDialect);
const labelDdl = `
  create table people (id text primary key, name text);
  create table teams (id text primary key, code text);
  create table milestones (id text primary key, due timestamptz);
  create table tasks (id text primary key, title text, owner_id text references people(id), reviewer_id text references people(id),
    parent_id text references tasks(id), team_id text references teams(id), milestone_id text references milestones(id));
  insert into people values ('p1', 'Ada'), ('p2', null), ('p3', '');
  insert into teams values ('g1', 'core');
  insert into milestones values ('m1', '2026-10-10T00:00:00.000Z');
  insert into tasks values ('t1', 'Root', 'p1', 'p2', null, 'g1', 'm1');
  insert into tasks values ('t2', null, 'p1', 'p1', 't1', null, null);
  insert into tasks values ('t3', 'Leaf', null, null, 't2', 'g1', null);
  insert into tasks values ('t4', '', 'p3', null, null, null, null);
  create table reviews (id text primary key, first_id text references people(id), second_id text references people(id));
  insert into reviews values ('r1', 'p1', 'p2');
`;
// Both engines return positional rows, as the host and standalone ports do.
type LabelEngine = {
  query(sql: string, params: unknown[]): Promise<readonly unknown[]>;
  close(): Promise<void>;
};
const postgresEngineFor = (ddl: string) => async (): Promise<LabelEngine> => {
  const fixture = await openSharedTestPostgresDatabase(pg.Client);
  const client = new pg.Client(fixture.config);
  await client.connect();
  await client.query(ddl);
  return {
    query: async (text, values) => (await client.query({ text, values, rowMode: "array" })).rows,
    close: async () => {
      await client.end();
      await fixture.close();
    },
  };
};
const openLabelEngine = postgresEngineFor(labelDdl);

describe("label reads on PostgreSQL", () => {
  let engine: LabelEngine;
  const statements: CollectionStatement[] = [];
  beforeAll(async () => {
    engine = await openLabelEngine();
  }, 30_000);
  afterAll(async () => {
    await engine?.close();
  });
  const port: CollectionOperationPort = {
    async transaction(runInside) {
      return runInside(port);
    },
    async query(statement) {
      statements.push(statement);
      return engine.query(statement.sql, [...statement.params]);
    },
    insert: () => {
      throw new Error("read-only");
    },
    insertMany: () => {
      throw new Error("read-only");
    },
    update: () => {
      throw new Error("read-only");
    },
    remove: () => {
      throw new Error("read-only");
    },
  };
  async function read(method: "find" | "findOne" | "findById", input: Record<string, unknown>) {
    statements.length = 0;
    return executeCollectionOperation(
      labelDatabase,
      captureCollectionOperation(labelSchema, method, input),
      port,
    );
  }
  const strip = (rows: unknown) =>
    (rows as Record<string, unknown>[]).map(({ _labels, _label, ...row }) => row);
  const due = new Date("2026-10-10T00:00:00.000Z");

  it("labels every relationship in one statement with one label relation per titled target", async () => {
    const rows = await read("find", { collection: "tasks", labels: true });
    expect(statements).toHaveLength(1);
    const text = statements[0]!.sql;
    // Each titled target joins once under its own relation, reading only its title column; the
    // titleless team is not joined.
    expect(
      [
        ...text.matchAll(
          /left join lateral\(select row_to_json\("t"\.\*\) "r" from \(select "d1"\."(\w+)" as "\1" from "(\w+)" as "d1" where "d0"\."(\w+)" = "d1"\."id" limit \$(\d+)\) as "t"\) as "(\w+)" on true/g,
        ),
      ]
        // Each lateral reads at most one target row.
        .map(([, column, table, link, param, name]) => [
          column,
          table,
          link,
          statements[0]!.params[Number(param) - 1],
          name,
        ]),
    ).toEqual([
      ["name", "people", "owner_id", 1, "__karst_label_0"],
      ["name", "people", "reviewer_id", 1, "__karst_label_1"],
      ["title", "tasks", "parent_id", 1, "__karst_label_2"],
      ["due", "milestones", "milestone_id", 1, "__karst_label_4"],
    ]);
    expect(text.match(/ join /g)).toHaveLength(4);
    // Joined tables join the statement's reach; a titleless target is not joined.
    expect(statements[0]!.reach).toEqual({ reads: ["milestones", "people", "tasks"], writes: [] });
    expect(rows).toEqual([
      {
        id: "t1",
        title: "Root",
        ownerId: "p1",
        reviewerId: "p2",
        parentId: null,
        teamId: "g1",
        milestoneId: "m1",
        _label: "Root",
        _labels: {
          ownerId: { label: "Ada", collection: "people", field: "name" },
          // A null title value falls back to the id.
          reviewerId: { label: "p2", collection: "people" },
          // A target without a title falls back to the id.
          teamId: { label: "g1", collection: "teams" },
          // Labels keep the title field's type.
          milestoneId: { label: due, collection: "milestones", field: "due" },
        },
      },
      // A null relationship has no entry; the row's own null title falls back to its id.
      {
        id: "t2",
        title: null,
        ownerId: "p1",
        reviewerId: "p1",
        parentId: "t1",
        teamId: null,
        milestoneId: null,
        _label: "t2",
        _labels: {
          ownerId: { label: "Ada", collection: "people", field: "name" },
          reviewerId: { label: "Ada", collection: "people", field: "name" },
          parentId: { label: "Root", collection: "tasks", field: "title" },
        },
      },
      {
        id: "t3",
        title: "Leaf",
        ownerId: null,
        reviewerId: null,
        parentId: "t2",
        teamId: "g1",
        milestoneId: null,
        _label: "Leaf",
        _labels: {
          parentId: { label: "t2", collection: "tasks" },
          teamId: { label: "g1", collection: "teams" },
        },
      },
      // An empty title value falls back to the id like null, for the row and for its relationship.
      {
        id: "t4",
        title: "",
        ownerId: "p3",
        reviewerId: null,
        parentId: null,
        teamId: null,
        milestoneId: null,
        _label: "t4",
        _labels: {
          ownerId: { label: "p3", collection: "people" },
        },
      },
    ]);
  });

  it("returns the same rows with and without labels", async () => {
    const shapes: Record<string, unknown>[] = [
      { collection: "tasks" },
      {
        collection: "tasks",
        where: { owner: { name: { equals: "Ada" } } },
        sort: [{ title: "desc" }],
        limit: 1,
        offset: 1,
      },
      {
        collection: "tasks",
        where: {
          or: [
            { parentId: { exists: false } },
            { children: { some: { title: { equals: "Leaf" } } } },
          ],
        },
      },
      { collection: "tasks", where: { reviewer: { name: { exists: false } } }, limit: null },
    ];
    for (const shape of shapes) {
      const plain = await read("find", shape);
      expect(strip(await read("find", { ...shape, labels: true }))).toEqual(plain);
      expect(await read("find", { ...shape, labels: false })).toEqual(plain);
    }
  });

  it("covers only selected stored keys and leaves nested selection unlabelled", async () => {
    const input = {
      collection: "tasks",
      labels: true,
      select: { title: true, parentId: true, parent: { select: { title: true } } },
    };
    expect(captureCollectionOperation(labelSchema, "find", input).reach.reads).toEqual(["tasks"]);
    expect(await read("find", input)).toEqual([
      { title: "Root", parentId: null, parent: null, _label: "Root", _labels: {} },
      {
        title: null,
        parentId: "t1",
        parent: { title: "Root" },
        _label: "t2",
        _labels: { parentId: { label: "Root", collection: "tasks", field: "title" } },
      },
      {
        title: "Leaf",
        parentId: "t2",
        parent: { title: null },
        _label: "Leaf",
        _labels: { parentId: { label: "t2", collection: "tasks" } },
      },
      { title: "", parentId: null, parent: null, _label: "t4", _labels: {} },
    ]);
    // The selected relation and the label of the same relationship share one statement.
    expect(statements).toHaveLength(1);
    // A where on the selected relation does not hide the label.
    expect(
      await read("findById", {
        collection: "tasks",
        id: "t2",
        labels: true,
        select: {
          parentId: true,
          parent: { where: { title: { equals: "absent" } }, select: { title: true } },
        },
      }),
    ).toEqual({
      parentId: "t1",
      parent: null,
      _label: "t2",
      _labels: { parentId: { label: "Root", collection: "tasks", field: "title" } },
    });
    expect(statements).toHaveLength(1);
    expect(
      captureCollectionOperation(labelSchema, "find", {
        collection: "tasks",
        labels: true,
        select: { title: true },
      }).reach.reads,
    ).toEqual(["tasks"]);
    // An id-only selection (relationship pickers) keeps `_label` and joins no relationship label.
    expect(
      await read("findById", { collection: "tasks", id: "t1", labels: true, select: { id: true } }),
    ).toEqual({ id: "t1", _label: "Root", _labels: {} });
    expect(statements).toHaveLength(1);
    expect(statements[0]!.sql).not.toContain("lateral");
    expect(
      captureCollectionOperation(labelSchema, "find", {
        collection: "tasks",
        labels: true,
        select: { id: true },
      }).reach.reads,
    ).toEqual(["tasks"]);
  });

  it("labels findOne and findById rows", async () => {
    expect(
      await read("findById", {
        collection: "tasks",
        id: "t2",
        labels: true,
        select: { ownerId: true },
      }),
    ).toEqual({
      ownerId: "p1",
      _label: "t2",
      _labels: { ownerId: { label: "Ada", collection: "people", field: "name" } },
    });
    expect(statements).toHaveLength(1);
    expect(
      await read("findOne", {
        collection: "people",
        where: { name: { exists: false } },
        labels: true,
      }),
    ).toEqual({ id: "p2", name: null, _label: "p2", _labels: {} });
    expect(await read("findById", { collection: "tasks", id: "missing", labels: true })).toBeNull();
    // A collection without a title labels each row with its id.
    expect(await read("findById", { collection: "teams", id: "g1", labels: true })).toEqual({
      id: "g1",
      code: "core",
      _label: "g1",
      _labels: {},
    });
  });

  // #1076: a labelled read sorted by a relationship's stored key orders by the label, before `limit`.
  it("sorts a labelled read by a relationship's label", async () => {
    // Ids order p0 < p1 < p2; labels order "Ada" (p1) < "p2" (null title) < "zed" (p0) in C and ICU collations.
    await engine.query("insert into people values ('p0', 'zed')", []);
    await engine.query("insert into reviews values ('r2', 'p0', null), ('r3', 'p2', null)", []);
    try {
      const key = `${LONG}FirstId`;
      const ids = async (input: Record<string, unknown>) =>
        (
          (await read("find", {
            collection: "reviews",
            select: { id: true, [key]: true },
            ...input,
          })) as { id: string }[]
        ).map((row) => row.id);
      expect(await ids({ labels: true, sort: [{ [key]: "asc" }] })).toEqual(["r1", "r3", "r2"]);
      expect(await ids({ labels: true, sort: [{ [key]: "desc" }] })).toEqual(["r2", "r3", "r1"]);
      expect(await ids({ labels: true, sort: [{ [key]: "asc" }], limit: 2 })).toEqual(["r1", "r3"]);
      expect(statements).toHaveLength(1);
      // Without labels the stored key orders the rows.
      expect(await ids({ sort: [{ [key]: "asc" }] })).toEqual(["r2", "r1", "r3"]);
      // A non-text title has no text fallback; the read still executes and a null relationship sorts last.
      expect(
        (
          (await read("find", {
            collection: "tasks",
            labels: true,
            select: { id: true, milestoneId: true },
            sort: [{ milestoneId: "asc" }],
            limit: 1,
          })) as { id: string }[]
        ).map((row) => row.id),
      ).toEqual(["t1"]);
    } finally {
      await engine.query("delete from reviews where id in ('r2', 'r3')", []);
      await engine.query("delete from people where id = 'p0'", []);
    }
  });

  it("labels relationships whose names exceed PostgreSQL's identifier length", async () => {
    expect(await read("find", { collection: "reviews", labels: true })).toEqual([
      {
        id: "r1",
        [`${LONG}FirstId`]: "p1",
        [`${LONG}SecondId`]: "p2",
        _label: "r1",
        _labels: {
          [`${LONG}FirstId`]: { label: "Ada", collection: "people", field: "name" },
          [`${LONG}SecondId`]: { label: "p2", collection: "people" },
        },
      },
    ]);
    expect(statements).toHaveLength(1);
  });
});

it("accepts labels only as a boolean on find, findOne and findById", () => {
  for (const method of ["find", "findOne"] as const) {
    expect(
      captureCollectionOperation(labelSchema, method, { collection: "tasks", labels: true })
        .options,
    ).toMatchObject({ labels: true });
  }
  expect(() =>
    captureCollectionOperation(labelSchema, "find", { collection: "tasks", labels: "yes" }),
  ).toThrowError(
    expect.objectContaining({
      code: INVALID_COLLECTION_OPERATION,
      repair: expect.objectContaining({
        params: expect.objectContaining({ reason: "invalid-option", path: "options.labels" }),
      }),
    }),
  );
  for (const [method, input] of [
    ["count", {}],
    ["create", { data: {} }],
    ["update", { id: "t1", data: {} }],
    ["remove", { id: "t1" }],
  ] as const) {
    expect(() =>
      captureCollectionOperation(labelSchema, method, {
        collection: "tasks",
        ...input,
        labels: true,
      }),
    ).toThrowError(
      expect.objectContaining({
        code: INVALID_COLLECTION_OPERATION,
        repair: expect.objectContaining({
          params: expect.objectContaining({ path: "options.labels" }),
        }),
      }),
    );
  }
});

describe("relationshipOptions", () => {
  const entity = (
    key: string,
    title: string | undefined,
    fields: CollectionSchema["collections"][string]["fields"],
    relations: CollectionSchema["collections"][string]["relations"] = {},
  ) => ({
    key,
    entity: key,
    physicalTable: `public.${key}`,
    ...(title === undefined ? {} : { title }),
    fields,
    relations,
  });
  const uuid = { physicalName: "id", kind: "uuid" } as const;
  const optionSchema: CollectionSchema = {
    generation: "options-1",
    collections: {
      people: entity("people", "name", { id: uuid, name: { physicalName: "name", kind: "text" } }),
      scores: entity("scores", "points", {
        id: uuid,
        points: { physicalName: "points", kind: "number" },
      }),
      milestones: entity("milestones", "due", {
        id: uuid,
        due: { physicalName: "due", kind: "date" },
      }),
      teams: entity("teams", undefined, { id: uuid, code: { physicalName: "code", kind: "text" } }),
      crowd: entity("crowd", undefined, { id: uuid }),
      bugs: entity(
        "bugs",
        undefined,
        {
          id: uuid,
          note: { physicalName: "note", kind: "text" },
          ownerId: { physicalName: "owner_id", kind: "reference" },
          scoreId: { physicalName: "score_id", kind: "reference" },
          milestoneId: { physicalName: "milestone_id", kind: "reference" },
          teamId: { physicalName: "team_id", kind: "reference" },
          crowdId: { physicalName: "crowd_id", kind: "reference" },
        },
        {
          owner: {
            target: "people",
            sourceField: "ownerId",
            targetField: "id",
            cardinality: "one",
          },
          score: {
            target: "scores",
            sourceField: "scoreId",
            targetField: "id",
            cardinality: "one",
          },
          milestone: {
            target: "milestones",
            sourceField: "milestoneId",
            targetField: "id",
            cardinality: "one",
          },
          team: { target: "teams", sourceField: "teamId", targetField: "id", cardinality: "one" },
          crowd: { target: "crowd", sourceField: "crowdId", targetField: "id", cardinality: "one" },
          // A to-many join stores nothing on the bug.
          mates: { target: "bugs", sourceField: "id", targetField: "ownerId", cardinality: "many" },
          // A to-one join (`hasMany: false`) is `one` over the bug's own id, not a stored reference.
          profile: { target: "people", sourceField: "id", targetField: "id", cardinality: "one" },
        },
      ),
    },
  };
  const optionTables = {
    people: pgTable("people", { id: text("id").notNull(), name: text("name") }),
    scores: pgTable("scores", { id: text("id").notNull(), points: doublePrecision("points") }),
    milestones: pgTable("milestones", {
      id: text("id").notNull(),
      due: timestamp("due", { withTimezone: true }),
    }),
    teams: pgTable("teams", { id: text("id").notNull(), code: text("code") }),
    crowd: pgTable("crowd", { id: text("id").notNull() }),
    bugs: pgTable("bugs", {
      id: text("id").notNull(),
      note: text("note"),
      ownerId: text("owner_id"),
      scoreId: text("score_id"),
      milestoneId: text("milestone_id"),
      teamId: text("team_id"),
      crowdId: text("crowd_id"),
    }),
  };
  let engine: PGlite;
  const reads: string[][] = [];
  let transactions = 0;
  const port: CollectionOperationPort = {
    async transaction(run) {
      transactions++;
      return run(port);
    },
    async query(statement) {
      reads.push([...statement.reach.reads]);
      return (await engine.query(statement.sql, [...statement.params], { rowMode: "array" })).rows;
    },
    insert: () => {
      throw new Error("read-only");
    },
    insertMany: () => {
      throw new Error("read-only");
    },
    update: () => {
      throw new Error("read-only");
    },
    remove: () => {
      throw new Error("read-only");
    },
  };
  beforeAll(async () => {
    engine = new PGlite();
    await engine.exec(`
      create table people (id text primary key, name text);
      create table scores (id text primary key, points double precision);
      create table milestones (id text primary key, due timestamptz);
      create table teams (id text primary key, code text);
      create table crowd (id text primary key);
      create table bugs (id text primary key, note text, owner_id text, score_id text, milestone_id text, team_id text, crowd_id text);
      insert into people values ('p1', 'Zed'), ('p2', 'Ada'), ('p3', null), ('p4', '');
      insert into scores values ('s1', 100), ('s2', 9), ('s3', 10);
      insert into milestones values ('m1', '2026-12-01T00:00:00.000Z'), ('m2', '2026-10-10T00:00:00.000Z');
      insert into teams values ('g2', 'b'), ('g1', 'a');
      insert into crowd select 'c' || i from generate_series(1, 501) as i;
      insert into bugs values ('b1', 'never read', 'p1', 's1', 'm1', 'g1', 'c1');
    `);
    installCollectionDatabase({
      schema: optionSchema,
      entities: [],
      tables: optionTables,
      port,
      dialect: collectionDialect,
    });
  }, 30_000);
  afterAll(async () => {
    await engine?.close();
  });
  const options = (input: Record<string, unknown>) => relationshipOptions(input as never);

  it("returns the target's ids and labels sorted by label, in one transaction that reads only the target", async () => {
    reads.length = 0;
    transactions = 0;
    // Text titles sort by code unit ("Zed" before "p3"); a null or empty title falls back to the id.
    expect(await options({ collection: "bugs", field: "ownerId" })).toEqual([
      { value: "p2", label: "Ada" },
      { value: "p1", label: "Zed" },
      { value: "p3", label: "p3" },
      { value: "p4", label: "p4" },
    ]);
    expect(transactions).toBe(1);
    expect(reads).toEqual([["people"]]);
  });

  it("sorts numeric labels by value and date labels as ISO text; a titleless target lists its ids", async () => {
    expect(await options({ collection: "bugs", field: "scoreId" })).toEqual([
      { value: "s2", label: "9" },
      { value: "s3", label: "10" },
      { value: "s1", label: "100" },
    ]);
    expect(await options({ collection: "bugs", field: "milestoneId" })).toEqual([
      { value: "m2", label: "2026-10-10T00:00:00.000Z" },
      { value: "m1", label: "2026-12-01T00:00:00.000Z" },
    ]);
    expect(await options({ collection: "bugs", field: "teamId" })).toEqual([
      { value: "g1", label: "g1" },
      { value: "g2", label: "g2" },
    ]);
  });

  it("refuses more than 500 targets with KST_RELATIONSHIP_OPTIONS_TOO_MANY and the narrowing repair", async () => {
    const error = await options({ collection: "bugs", field: "crowdId" }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY",
      fault: "user",
      message:
        "KST_RELATIONSHIP_OPTIONS_TOO_MANY: More than 500 relationship options; narrow the list or use another filter.",
      repair: { id: "narrow-relationship-options", params: { collection: "crowd", limit: 500 } },
    });
    expect((error as Record<symbol, unknown>)[Symbol.for("solid.SafeError")]).toBe(true);
    // Exactly 500 is allowed.
    await engine.exec("delete from crowd where id = 'c501'");
    expect(await options({ collection: "bugs", field: "crowdId" })).toHaveLength(500);
    await engine.exec("insert into crowd values ('c501')");
  });

  it.each([
    ["a scalar field", { collection: "bugs", field: "note" }, "invalid-option", "options.field"],
    [
      "the relationship's name",
      { collection: "bugs", field: "owner" },
      "invalid-option",
      "options.field",
    ],
    [
      "a field of the target",
      { collection: "bugs", field: "name" },
      "invalid-option",
      "options.field",
    ],
    // `id` is the source field of the to-many `mates` and of the `one` join `profile`: only the
    // reference-kind rule refuses the latter.
    [
      "the source field of a to-one join",
      { collection: "bugs", field: "id" },
      "invalid-option",
      "options.field",
    ],
    ["a missing field", { collection: "bugs" }, "invalid-option", "options.field"],
    [
      "an unknown collection",
      { collection: "ghosts", field: "ownerId" },
      "unknown-collection",
      "collection",
    ],
    ["a missing collection", { field: "ownerId" }, "unknown-collection", "collection"],
    [
      "an inherited collection name",
      { collection: "toString", field: "ownerId" },
      "unknown-collection",
      "collection",
    ],
    [
      "an unknown option",
      { collection: "bugs", field: "ownerId", limit: 1 },
      "invalid-option",
      "options.limit",
    ],
  ])("refuses %s with KST_COLLECTION_OPERATION_INVALID", async (_name, input, reason, path) => {
    const { collection } = input as { collection?: string };
    const candidate = collection === undefined ? {} : { collection };
    await expect(options(input)).rejects.toMatchObject({
      code: INVALID_COLLECTION_OPERATION,
      repair: {
        id: "correct-collection-operation",
        params: { reason, operation: "relationshipOptions", ...candidate, path },
      },
    });
  });

  it("refuses outside an installed database with KST_CAPABILITY_USED_OUTSIDE_REQUEST", async () => {
    vi.resetModules();
    const fresh = await import("../src/collection-authoring");
    expect(() =>
      fresh.relationshipOptions({ collection: "bugs", field: "ownerId" } as never),
    ).toThrow(/^KST_CAPABILITY_USED_OUTSIDE_REQUEST/u);
    vi.resetModules();
  });
});

const groupSchema: CollectionSchema = {
  generation: "groups-1",
  collections: {
    agents: {
      key: "agents",
      entity: "agents",
      physicalTable: "public.agents",
      fields: {
        id: { physicalName: "id", kind: "text" },
        name: { physicalName: "name", kind: "text" },
      },
      relations: {},
    },
    deals: {
      key: "deals",
      entity: "deals",
      physicalTable: "public.deals",
      fields: {
        id: { physicalName: "id", kind: "text" },
        title: { physicalName: "title", kind: "text" },
        ownerId: { physicalName: "owner_id", kind: "reference" },
        stage: { physicalName: "stage", kind: "enum", enumValues: ["open", "won"] },
        amount: { physicalName: "amount", kind: "number" },
        closed: { physicalName: "closed", kind: "date" },
        won: { physicalName: "won", kind: "boolean" },
        meta: { physicalName: "meta", kind: "json" },
        attachment: { physicalName: "attachment", kind: "blob" },
      },
      relations: {
        owner: { target: "agents", sourceField: "ownerId", targetField: "id", cardinality: "one" },
      },
    },
  },
};
const groupDatabase = prepareCollectionDatabase(
  groupSchema,
  {
    agents: pgTable("agents", { id: text("id").notNull(), name: text("name") }),
    deals: pgTable("deals", {
      id: text("id").notNull(),
      title: text("title"),
      ownerId: text("owner_id"),
      stage: text("stage", { enum: ["open", "won"] }),
      amount: doublePrecision("amount"),
      closed: timestamp("closed", { withTimezone: true }),
      won: boolean("won"),
      meta: jsonb("meta"),
      attachment: jsonb("attachment"),
    }),
  },
  collectionDialect,
);
const openGroupEngine = postgresEngineFor(`
  create table agents (id text primary key, name text);
  create table deals (id text primary key, title text, owner_id text references agents(id), stage text,
    amount double precision, closed timestamptz, won boolean, meta jsonb, attachment jsonb);
  insert into agents values ('a1', 'Ada'), ('a2', 'Grace'), ('a3', 'Linus');
  insert into deals values ('d1', 'One', 'a1', 'open', 1.5, '2026-01-01T00:00:00.000Z', true);
  insert into deals values ('d2', 'Two', 'a1', 'open', 2.25, '2026-03-01T00:00:00.000Z', false);
  insert into deals values ('d3', 'Three', 'a2', 'won', 10, '2026-02-01T00:00:00.000Z', true);
  insert into deals values ('d4', 'Four', null, 'open', null, null, null);
  insert into deals values ('d5', 'Five', 'a2', null, 4, null, true);
`);

describe("aggregate and distinct on PostgreSQL", () => {
  let engine: LabelEngine;
  const statements: CollectionStatement[] = [];
  beforeAll(async () => {
    engine = await openGroupEngine();
  }, 30_000);
  afterAll(async () => {
    await engine?.close();
  });
  const refused = () => {
    throw new Error("read-only");
  };
  const port: CollectionOperationPort = {
    async transaction(runInside) {
      return runInside(port);
    },
    async query(statement) {
      statements.push(statement);
      return engine.query(statement.sql, [...statement.params]);
    },
    insert: refused,
    insertMany: refused,
    update: refused,
    remove: refused,
  };
  async function read(method: "aggregate" | "distinct", input: Record<string, unknown>) {
    statements.length = 0;
    return executeCollectionOperation(
      groupDatabase,
      captureCollectionOperation(groupSchema, method, input),
      port,
    );
  }
  const january = new Date("2026-01-01T00:00:00.000Z");
  const february = new Date("2026-02-01T00:00:00.000Z");
  const march = new Date("2026-03-01T00:00:00.000Z");

  it("returns one row per group in one statement, sorted with the group fields last", async () => {
    expect(
      await read("aggregate", {
        collection: "deals",
        groupBy: ["ownerId"],
        measures: {
          deals: { count: true },
          total: { sum: "amount" },
          mean: { average: "amount" },
        },
        sort: [{ deals: "desc" }],
      }),
    ).toStrictEqual([
      { ownerId: "a1", deals: 2, total: 3.75, mean: 1.875 },
      { ownerId: "a2", deals: 2, total: 14, mean: 7 },
      { ownerId: null, deals: 1, total: null, mean: null },
    ]);
    expect(statements).toHaveLength(1);
    expect(statements[0]!.reach).toEqual({ reads: ["deals"], writes: [] });
    expect(statements[0]!.sql).toContain('group by "deals"."owner_id"');
    expect(statements[0]!.params).toEqual([100]);
  });

  it("sorts by a group field in either direction and by several group fields", async () => {
    const measures = { deals: { count: true } };
    expect(
      await read("aggregate", {
        collection: "deals",
        groupBy: ["stage", "won"],
        measures,
        sort: [{ won: "desc" }, { deals: "asc" }],
      }),
    ).toStrictEqual([
      { stage: "open", won: null, deals: 1 },
      { stage: "open", won: true, deals: 1 },
      { stage: "won", won: true, deals: 1 },
      { stage: null, won: true, deals: 1 },
      { stage: "open", won: false, deals: 1 },
    ]);
  });

  it("applies a relation filter in where and reads its target", async () => {
    expect(
      await read("aggregate", {
        collection: "deals",
        where: { owner: { name: { equals: "Ada" } } },
        groupBy: ["ownerId"],
        measures: { deals: { count: true } },
      }),
    ).toStrictEqual([{ ownerId: "a1", deals: 2 }]);
    expect(statements[0]!.reach.reads).toEqual(["agents", "deals"]);
    expect(
      await read("distinct", {
        collection: "deals",
        field: "stage",
        where: { owner: { name: { equals: "Grace" } } },
      }),
    ).toStrictEqual(["won", null]);
    expect(statements[0]!.reach.reads).toEqual(["agents", "deals"]);
  });

  it("returns one row with no group fields, null for each value over no records", async () => {
    const measures = {
      deals: { count: true },
      total: { sum: "amount" },
      mean: { average: "amount" },
      first: { min: "closed" },
      last: { max: "closed" },
      low: { min: "amount" },
      high: { max: "amount" },
    };
    expect(await read("aggregate", { collection: "deals", measures })).toStrictEqual([
      {
        deals: 5,
        total: 17.75,
        mean: 17.75 / 4,
        first: january,
        last: march,
        low: 1.5,
        high: 10,
      },
    ]);
    expect(statements[0]!.params).toEqual([]);
    expect(
      await read("aggregate", {
        collection: "deals",
        groupBy: [],
        where: { title: { equals: "No such deal" } },
        measures,
      }),
    ).toStrictEqual([
      { deals: 0, total: null, mean: null, first: null, last: null, low: null, high: null },
    ]);
    expect(
      await read("aggregate", {
        collection: "deals",
        where: { title: { equals: "No such deal" } },
        groupBy: ["stage"],
        measures,
      }),
    ).toStrictEqual([]);
  });

  it("groups by each admitted field kind and decodes a grouped date", async () => {
    const measures = { deals: { count: true } };
    expect(
      await read("aggregate", {
        collection: "deals",
        where: { closed: { exists: true } },
        groupBy: ["closed"],
        measures,
      }),
    ).toStrictEqual([
      { closed: january, deals: 1 },
      { closed: february, deals: 1 },
      { closed: march, deals: 1 },
    ]);
    expect(
      await read("aggregate", {
        collection: "deals",
        groupBy: ["amount"],
        measures,
        sort: [{ amount: "desc" }],
        limit: 1,
      }),
    ).toStrictEqual([{ amount: null, deals: 1 }]);
    expect(
      await read("aggregate", { collection: "deals", groupBy: ["id"], measures, limit: 1 }),
    ).toStrictEqual([{ id: "d1", deals: 1 }]);
  });

  it("orders by a measure's expression, so two long measure names stay apart", async () => {
    const first = `${"m".repeat(70)}first`;
    const second = `${"m".repeat(70)}second`;
    const rows = await read("aggregate", {
      collection: "deals",
      groupBy: ["ownerId"],
      where: { ownerId: { exists: true } },
      measures: { [first]: { sum: "amount" }, [second]: { count: true } },
      sort: [{ [first]: "desc" }],
    });
    expect(rows).toStrictEqual([
      { ownerId: "a2", [first]: 14, [second]: 2 },
      { ownerId: "a1", [first]: 3.75, [second]: 2 },
    ]);
    expect(statements[0]!.sql).not.toMatch(/ as "/u);
  });

  it("treats limit as find does: 100 by default, null for all, 0 for none", async () => {
    const options = {
      collection: "deals",
      groupBy: ["ownerId"],
      measures: { deals: { count: true } },
    };
    expect(await read("aggregate", { ...options, limit: null })).toHaveLength(3);
    expect(statements[0]!.sql).not.toContain("limit");
    expect(await read("aggregate", { ...options, limit: 0 })).toStrictEqual([]);
    expect(await read("aggregate", { ...options, limit: 1 })).toStrictEqual([
      { ownerId: "a1", deals: 2 },
    ]);
  });

  it("distinct returns each value once, a null included, ordered by the value", async () => {
    expect(await read("distinct", { collection: "deals", field: "stage" })).toStrictEqual([
      "open",
      "won",
      null,
    ]);
    expect(statements).toHaveLength(1);
    expect(statements[0]!.params).toEqual([100]);
    expect(
      await read("distinct", { collection: "deals", field: "stage", sort: "desc" }),
    ).toStrictEqual([null, "won", "open"]);
    expect(
      await read("distinct", {
        collection: "deals",
        field: "stage",
        where: { amount: { greater_than: 2 } },
      }),
    ).toStrictEqual(["open", "won", null]);
    expect(
      await read("distinct", { collection: "deals", field: "ownerId", limit: 2 }),
    ).toStrictEqual(["a1", "a2"]);
    expect(await read("distinct", { collection: "deals", field: "stage", limit: 0 })).toStrictEqual(
      [],
    );
    expect(
      await read("distinct", { collection: "deals", field: "stage", limit: null }),
    ).toHaveLength(3);
    expect(statements[0]!.sql).not.toContain("limit");
    expect(
      await read("distinct", {
        collection: "deals",
        field: "closed",
        where: { closed: { exists: true } },
      }),
    ).toStrictEqual([january, february, march]);
    expect(await read("distinct", { collection: "deals", field: "won" })).toStrictEqual([
      false,
      true,
      null,
    ]);
    expect(
      await read("distinct", { collection: "deals", field: "amount", limit: 2 }),
    ).toStrictEqual([1.5, 2.25]);
  });
});

describe("aggregate and distinct refusals", () => {
  const count = { count: true };
  const base = { collection: "deals" };
  const grouped = { ...base, groupBy: ["stage"], measures: { deals: count } };
  it.each<[string, Record<string, unknown>, string, string]>([
    ["no measures", base, "invalid-option", "options.measures"],
    [
      "a null groupBy",
      { ...base, groupBy: null, measures: { x: count } },
      "invalid-option",
      "options.groupBy",
    ],
    ["empty measures", { ...base, measures: {} }, "invalid-option", "options.measures"],
    ["a measures array", { ...base, measures: [] }, "invalid-option", "options.measures"],
    [
      "two operations",
      { ...base, measures: { x: { count: true, sum: "amount" } } },
      "invalid-option",
      "options.measures.x",
    ],
    ["no operation", { ...base, measures: { x: {} } }, "invalid-option", "options.measures.x"],
    [
      "an unknown operation",
      { ...base, measures: { x: { median: "amount" } } },
      "invalid-option",
      "options.measures.x.median",
    ],
    [
      "count without true",
      { ...base, measures: { x: { count: "amount" } } },
      "invalid-option",
      "options.measures.x.count",
    ],
    [
      "a measure named __proto__",
      { ...base, measures: JSON.parse('{"__proto__":{"count":true}}') as unknown },
      "invalid-option",
      "options.measures.__proto__",
    ],
    [
      "a measure named as a group field",
      { ...base, groupBy: ["stage"], measures: { stage: count } },
      "invalid-option",
      "options.measures.stage",
    ],
    [
      "sum of text",
      { ...base, measures: { x: { sum: "title" } } },
      "invalid-option",
      "options.measures.x.sum",
    ],
    [
      "average of a date",
      { ...base, measures: { x: { average: "closed" } } },
      "invalid-option",
      "options.measures.x.average",
    ],
    [
      "min of text",
      { ...base, measures: { x: { min: "title" } } },
      "invalid-option",
      "options.measures.x.min",
    ],
    [
      "max of a boolean",
      { ...base, measures: { x: { max: "won" } } },
      "invalid-option",
      "options.measures.x.max",
    ],
    [
      "sum of an unknown field",
      { ...base, measures: { x: { sum: "nope" } } },
      "unknown-field",
      "options.measures.x.sum",
    ],
    [
      "sum naming no field",
      { ...base, measures: { x: { sum: true } } },
      "invalid-option",
      "options.measures.x.sum",
    ],
    [
      "a groupBy that is no array",
      { ...grouped, groupBy: "stage" },
      "invalid-option",
      "options.groupBy",
    ],
    [
      "a groupBy naming no field",
      { ...grouped, groupBy: [1] },
      "invalid-option",
      "options.groupBy.0",
    ],
    ["a json group", { ...grouped, groupBy: ["meta"] }, "invalid-option", "options.groupBy.0"],
    [
      "a blob group",
      { ...grouped, groupBy: ["attachment"] },
      "invalid-option",
      "options.groupBy.0",
    ],
    ["a relation group", { ...grouped, groupBy: ["owner"] }, "unknown-field", "options.groupBy.0"],
    [
      "a repeated group",
      { ...grouped, groupBy: ["stage", "stage"] },
      "invalid-option",
      "options.groupBy.1",
    ],
    [
      "sort with no group fields",
      { ...base, measures: { deals: count }, sort: [{ deals: "asc" }] },
      "invalid-sort",
      "options.sort",
    ],
    [
      "limit with an empty groupBy",
      { ...base, groupBy: [], measures: { deals: count }, limit: 0 },
      "invalid-pagination",
      "options.limit",
    ],
    [
      "a null limit with no group fields",
      { ...base, measures: { deals: count }, limit: null },
      "invalid-pagination",
      "options.limit",
    ],
    ["a sort that is no array", { ...grouped, sort: "asc" }, "invalid-sort", "options.sort"],
    [
      "a sort on an ungrouped field",
      { ...grouped, sort: [{ amount: "asc" }] },
      "invalid-sort",
      "options.sort.0.amount",
    ],
    [
      "a sort on an unknown name",
      { ...grouped, sort: [{ nope: "asc" }] },
      "invalid-sort",
      "options.sort.0.nope",
    ],
    [
      "a sort direction",
      { ...grouped, sort: [{ deals: "up" }] },
      "invalid-sort",
      "options.sort.0.deals",
    ],
    [
      "a sort entry of two names",
      { ...grouped, sort: [{ deals: "asc", stage: "asc" }] },
      "invalid-sort",
      "options.sort.0",
    ],
    ["a negative limit", { ...grouped, limit: -1 }, "invalid-pagination", "options.limit"],
    ["a fractional limit", { ...grouped, limit: 1.5 }, "invalid-pagination", "options.limit"],
    ["an offset", { ...grouped, offset: 1 }, "invalid-option", "options.offset"],
    ["a selection", { ...grouped, select: { id: true } }, "invalid-option", "options.select"],
    ["labels", { ...grouped, labels: true }, "invalid-option", "options.labels"],
    [
      "an unknown where field",
      { ...grouped, where: { nope: { equals: 1 } } },
      "unknown-field",
      "options.where.nope",
    ],
  ])("aggregate refuses %s with KST_COLLECTION_OPERATION_INVALID", (_name, input, reason, path) => {
    expect(() => captureCollectionOperation(groupSchema, "aggregate", input)).toThrow(
      expect.objectContaining({
        code: INVALID_COLLECTION_OPERATION,
        repair: {
          id: "correct-collection-operation",
          params: { reason, operation: "aggregate", collection: "deals", path },
        },
      }),
    );
  });

  it.each(["meta", "attachment"])(
    "find refuses a sort on %s, which each engine orders by its storage",
    (field) => {
      expect(() =>
        captureCollectionOperation(groupSchema, "find", { ...base, sort: [{ [field]: "asc" }] }),
      ).toThrow(
        expect.objectContaining({
          code: INVALID_COLLECTION_OPERATION,
          repair: {
            id: "correct-collection-operation",
            params: {
              reason: "invalid-sort",
              operation: "find",
              collection: "deals",
              path: `options.sort.0.${field}`,
            },
          },
        }),
      );
    },
  );

  it.each<[string, Record<string, unknown>, string, string]>([
    ["no field", base, "invalid-option", "options.field"],
    ["a field that is no name", { ...base, field: 1 }, "invalid-option", "options.field"],
    ["an unknown field", { ...base, field: "nope" }, "unknown-field", "options.field"],
    ["a json field", { ...base, field: "meta" }, "invalid-option", "options.field"],
    ["a blob field", { ...base, field: "attachment" }, "invalid-option", "options.field"],
    ["a relation", { ...base, field: "owner" }, "unknown-field", "options.field"],
    [
      "a sort list",
      { ...base, field: "stage", sort: [{ stage: "asc" }] },
      "invalid-sort",
      "options.sort",
    ],
    ["a sort direction", { ...base, field: "stage", sort: "up" }, "invalid-sort", "options.sort"],
    [
      "a negative limit",
      { ...base, field: "stage", limit: -1 },
      "invalid-pagination",
      "options.limit",
    ],
    ["an offset", { ...base, field: "stage", offset: 1 }, "invalid-option", "options.offset"],
    [
      "measures",
      { ...base, field: "stage", measures: { deals: count } },
      "invalid-option",
      "options.measures",
    ],
    ["a groupBy", { ...base, field: "stage", groupBy: [] }, "invalid-option", "options.groupBy"],
  ])("distinct refuses %s with KST_COLLECTION_OPERATION_INVALID", (_name, input, reason, path) => {
    expect(() => captureCollectionOperation(groupSchema, "distinct", input)).toThrow(
      expect.objectContaining({
        code: INVALID_COLLECTION_OPERATION,
        repair: {
          id: "correct-collection-operation",
          params: { reason, operation: "distinct", collection: "deals", path },
        },
      }),
    );
  });

  it("throws a host fault when an adapter returns an undecoded sum or count", async () => {
    const port = {
      async transaction(run: (inner: CollectionOperationPort) => Promise<unknown>) {
        return run(port as unknown as CollectionOperationPort);
      },
      query: async () => [["12.5"]],
    } as unknown as CollectionOperationPort;
    for (const measure of [{ sum: "amount" }, { average: "amount" }, { count: true }]) {
      await expect(
        executeCollectionOperation(
          groupDatabase,
          captureCollectionOperation(groupSchema, "aggregate", {
            collection: "deals",
            measures: { value: measure },
          }),
          port,
        ),
      ).rejects.toThrow("collection aggregate adapter returned an invalid value");
    }
  });
});

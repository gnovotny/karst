import { DatabaseSync } from "node:sqlite";

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { expect, test } from "vitest";
import {
  captureCollectionOperation,
  executeCollectionOperation,
  prepareCollectionDatabase,
  type CollectionOperationPort,
  type CollectionSchema,
} from "../src/collection-runtime";
import { collectionDialect } from "../src/collection-dialect-sqlite";

const schema: CollectionSchema = {
  generation: "update-omission",
  collections: {
    task: {
      key: "task",
      entity: "task",
      physicalTable: "public.task",
      relations: {},
      fields: {
        id: { physicalName: "id", kind: "uuid" },
        title: { physicalName: "title", kind: "text", required: true },
        notes: { physicalName: "notes", kind: "text" },
        priority: { physicalName: "priority", kind: "enum", enumValues: ["low", "medium", "high"] },
        dueDate: { physicalName: "due_date", kind: "text" },
        done: { physicalName: "done", kind: "boolean", required: true, default: false },
      },
    },
  },
};
function openTasks(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`create table task(id text primary key, title text not null, notes text,
    priority text, due_date text, done integer not null);
    insert into task values('00000000-0000-8000-8000-000000000001','Original','Keep','medium','2026-10-01',1);`);
  return db;
}

function read(db: DatabaseSync, sql: string, params: readonly unknown[], arrays: boolean) {
  const statement = db.prepare(sql);
  statement.setReturnArrays(arrays);
  return statement.all(...(params as never[]));
}

const database = prepareCollectionDatabase(
  schema,
  {
    task: sqliteTable("task", {
      id: text("id").notNull(),
      title: text("title").notNull(),
      notes: text("notes"),
      priority: text("priority", { enum: ["low", "medium", "high"] }),
      dueDate: text("due_date"),
      done: integer("done", { mode: "boolean" }).notNull(),
    }),
  },
  collectionDialect,
);

test("the tracker edit patch omits an undefined done field while retaining supplied fields", () => {
  const input: {
    title?: string;
    notes?: string;
    priority?: string;
    dueDate?: string;
    done?: boolean;
  } = {
    title: "Replay edited",
    notes: "Durable replay needles",
    priority: "high",
    dueDate: "2026-10-24",
  };
  const operation = captureCollectionOperation(schema, "update", {
    collection: "task",
    id: "00000000-0000-8000-8000-000000000001",
    data: {
      title: input.title === undefined ? undefined : input.title.trim(),
      notes: input.notes,
      priority: input.priority,
      dueDate: input.dueDate,
      done: input.done,
    },
  });
  expect(operation.options.data).toEqual(input);
});

test("partial edits and status changes preserve stored fields through single and bulk execution", async () => {
  const db = openTasks();
  try {
    const writes: Record<string, unknown>[] = [];
    const port: CollectionOperationPort = {
      async transaction(run) {
        return run(port);
      },
      query: async (statement) =>
        read(db, statement.sql, statement.params, statement.method === "all"),
      async update(collection, id, data, _operation, returning) {
        writes.push({ ...data });
        const names = Object.keys(data);
        const assignments = names.map((name) => `"${collection.fields[name]!.physicalName}"=?`);
        const fields = ["id", ...returning];
        const columns = fields.map((field) => `"${collection.fields[field]!.physicalName}"`);
        const row = read(
          db,
          `update task set ${assignments.join(",")} where id=? returning ${columns.join(",")}`,
          [
            ...names.map((name) =>
              typeof data[name] === "boolean" ? Number(data[name]) : data[name],
            ),
            id,
          ],
          true,
        )[0] as unknown as unknown[];
        return Object.fromEntries(
          fields.map((field, at) => [field, field === "done" ? row[at] === 1 : row[at]]),
        );
      },
      async insertMany() {
        throw new Error("unexpected bulk insert");
      },
      async insert() {
        throw new Error("unexpected insert");
      },
      async remove() {
        throw new Error("unexpected removal");
      },
    };
    const data = { title: "Edited", notes: "", priority: "high", dueDate: null, done: undefined };
    const edited = captureCollectionOperation(schema, "update", {
      collection: "task",
      id: "00000000-0000-8000-8000-000000000001",
      data,
    });
    data.title = "Mutation after capture";
    await expect(executeCollectionOperation(database, edited, port)).resolves.toEqual({
      id: "00000000-0000-8000-8000-000000000001",
      title: "Edited",
      notes: "",
      priority: "high",
      dueDate: null,
      done: true,
    });
    const completed = captureCollectionOperation(schema, "updateMany", {
      collection: "task",
      where: {},
      data: { title: undefined, notes: undefined, done: false },
    });
    await expect(executeCollectionOperation(database, completed, port)).resolves.toEqual({
      count: 1,
    });
    expect(writes).toEqual([
      { title: "Edited", notes: "", priority: "high", dueDate: null },
      { done: false },
    ]);
    expect(read(db, "select title,notes,due_date,done from task", [], false)).toEqual([
      { title: "Edited", notes: "", due_date: null, done: 0 },
    ]);
    const noop = captureCollectionOperation(schema, "update", {
      collection: "task",
      id: "00000000-0000-8000-8000-000000000001",
      data: { title: undefined, done: undefined },
      select: { title: true, done: true },
    });
    await expect(executeCollectionOperation(database, noop, port)).resolves.toEqual({
      title: "Edited",
      done: false,
    });
    const bulkNoop = captureCollectionOperation(schema, "updateMany", {
      collection: "task",
      where: {},
      data: { title: undefined, done: undefined },
    });
    await expect(executeCollectionOperation(database, bulkNoop, port)).resolves.toEqual({
      count: 1,
    });
    expect(writes).toHaveLength(2);
    await expect(
      executeCollectionOperation(
        database,
        captureCollectionOperation(schema, "update", {
          collection: "task",
          id: "00000000-0000-8000-8000-00000000ffff",
          data: { done: undefined },
        }),
        port,
      ),
    ).rejects.toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
  } finally {
    db.close();
  }
});

test("a patch that omits every field writes nothing and its where still refuses", async () => {
  const db = openTasks();
  try {
    const port: CollectionOperationPort = {
      async transaction(run) {
        return run(port);
      },
      query: async (statement) => read(db, statement.sql, statement.params, true),
      async update() {
        throw new Error("an empty patch has no write");
      },
      async insertMany() {
        throw new Error("unexpected bulk insert");
      },
      async insert() {
        throw new Error("unexpected insert");
      },
      async remove() {
        throw new Error("unexpected removal");
      },
    };
    const patch = (where: unknown) =>
      executeCollectionOperation(
        database,
        captureCollectionOperation(schema, "update", {
          collection: "task",
          id: "00000000-0000-8000-8000-000000000001",
          where,
          data: { title: undefined, done: undefined },
          select: { title: true },
        }),
        port,
      );
    await expect(patch({ done: { equals: true } })).resolves.toEqual({ title: "Original" });
    await expect(patch({ done: { equals: false } })).rejects.toMatchObject({
      code: "KST_WRITE_TARGET_STALE",
    });
  } finally {
    db.close();
  }
});

test("undefined omission stays confined to known patch fields and never evaluates accessors", () => {
  for (const input of [
    {
      collection: "task",
      id: "00000000-0000-8000-8000-000000000001",
      data: { unknown: undefined },
    },
    { collection: "task", id: "00000000-0000-8000-8000-000000000001", data: { id: undefined } },
    {
      collection: "task",
      id: "00000000-0000-8000-8000-000000000001",
      data: { notes: { nested: undefined } },
    },
    {
      collection: "task",
      id: "00000000-0000-8000-8000-000000000001",
      data: { notes: [undefined] },
    },
    {
      collection: "task",
      id: "00000000-0000-8000-8000-000000000001",
      data: { notes: "ok" },
      where: undefined,
    },
  ])
    expect(() => captureCollectionOperation(schema, "update", input)).toThrowError(
      expect.objectContaining({ code: "KST_COLLECTION_OPERATION_INVALID" }),
    );
  expect(() =>
    captureCollectionOperation(schema, "create", {
      collection: "task",
      data: { title: undefined },
    }),
  ).toThrowError(expect.objectContaining({ code: "KST_COLLECTION_OPERATION_INVALID" }));
  const data = Object.defineProperty({}, "done", {
    enumerable: true,
    get() {
      throw new Error("executed getter");
    },
  });
  expect(() =>
    captureCollectionOperation(schema, "update", {
      collection: "task",
      id: "00000000-0000-8000-8000-000000000001",
      data,
    }),
  ).toThrowError(expect.objectContaining({ code: "KST_COLLECTION_OPERATION_INVALID" }));
});

import { DatabaseSync } from "node:sqlite";
import type { EntityStatement } from "@karst/nf-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { transaction } from "../src/collection-authoring";
import { sqliteTablesOf } from "../src/collection-dialect-sqlite";
import { runInstalledCollectionOperation } from "../src/collection-runtime";
import type { AccessCaller } from "../src/collection-access";
import { standaloneSchemaProjection } from "../src/shape/standalone-files";
import { generateStandaloneSqliteCollectionMigration } from "../src/shape/standalone-migration";
import { connectSaveAtEnd, type SaveAtEndStore } from "../src/standalone-save-at-end";
import { runInRequestScope } from "../src/standalone-scope";
import type { StandaloneCollectionSchema } from "../src/standalone-schema";

const statements: EntityStatement[] = [
  {
    stmt: "entity",
    name: "users",
    fields: {
      name: { type: { kind: "string" } },
      team: { type: { kind: "string" }, optional: true, unique: true },
    },
  },
  {
    stmt: "entity",
    name: "tasks",
    fields: {
      title: { type: { kind: "string" } },
      ownerId: { type: { kind: "reference", entity: "users" }, optional: true },
      done: { type: { kind: "boolean" }, default: false },
      points: { type: { kind: "number" }, optional: true },
      doc: { type: { kind: "json" }, optional: true },
      at: { type: { kind: "date" }, optional: true },
    },
    relations: {
      owner: {
        kind: "relationship",
        target: "users",
        sourceField: "ownerId",
        targetField: "id",
        required: false,
        unique: false,
      },
    },
  },
  // Rules: one the written row decides, one only the database decides (through a relation).
  {
    stmt: "entity",
    name: "projects",
    fields: {
      memberId: { type: { kind: "string" } },
      status: { type: { kind: "string" } },
    },
    access: {
      read: "public",
      create: { field: "status", equals: "open" },
      update: "public",
      remove: { field: "status", equals: "open" },
    },
  },
  {
    stmt: "entity",
    name: "notes",
    fields: {
      title: { type: { kind: "string" } },
      projectId: { type: { kind: "reference", entity: "projects" } },
    },
    relations: {
      project: {
        kind: "relationship",
        target: "projects",
        sourceField: "projectId",
        targetField: "id",
        required: true,
        unique: false,
      },
    },
    access: {
      read: "public",
      create: { path: "project.memberId", contains: "$userId" },
      write: "public",
    },
  },
  {
    stmt: "entity",
    name: "tickets",
    fields: {
      status: { type: { kind: "string" } },
      closedAt: {
        type: { kind: "date" },
        optional: true,
        stampWhen: { field: "status", value: "closed" },
      },
    },
  },
];
const projection = standaloneSchemaProjection(statements);
type Facts = { collections: Record<string, { fields: Record<string, { kind: string }> }> };
/** The field kinds the export's schema module gives the runtime (`runtimeSchema`). */
const RUNTIME_KIND: Record<string, string> = { id: "uuid", "relationship-id": "reference" };
const facts = projection.collectionFacts as unknown as Facts;
const input: StandaloneCollectionSchema = {
  entities: Object.values(projection.validators),
  tables: sqliteTablesOf(projection),
  collectionSchema: {
    ...facts,
    collections: Object.fromEntries(
      Object.entries(facts.collections).map(([key, collection]) => [
        key,
        {
          ...collection,
          fields: Object.fromEntries(
            Object.entries(collection.fields).map(([name, field]) => [
              name,
              { ...field, kind: RUNTIME_KIND[field.kind] ?? field.kind },
            ]),
          ),
        },
      ]),
    ),
  } as unknown as StandaloneCollectionSchema["collectionSchema"],
};

const http = {
  kind: "http",
  method: "POST",
  path: "/api/users",
  file: "src/routes/api/users.ts",
  export: "POST",
} as const;
type Row = Record<string, unknown>;
const run = (method: Parameters<typeof runInstalledCollectionOperation>[0], options: unknown) =>
  runInstalledCollectionOperation<Row>(method, options);
const create = (name: string, team?: string) =>
  run("create", { collection: "users", data: { name, ...(team ? { team } : {}) } });
const whole = <T>(handler: () => T | Promise<T>) =>
  runInRequestScope(http, handler, undefined, "transaction");
const immediately = <T>(handler: () => T | Promise<T>) =>
  runInRequestScope(http, handler, undefined, "autocommit");

/** The test store: one `node:sqlite` connection; a commit is `BEGIN IMMEDIATE … COMMIT`. */
const sqlite = new DatabaseSync(":memory:");
const counts = { reads: 0, commits: 0 };
const store: SaveAtEndStore = {
  async read(text, params) {
    counts.reads += 1;
    const prepared = sqlite.prepare(text);
    prepared.setReturnArrays(true);
    return prepared.all(...(params as never[])) as unknown as unknown[][];
  },
  async commit(list) {
    counts.commits += 1;
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      for (const statement of list)
        sqlite.prepare(statement.sql).run(...(statement.params as never[]));
      sqlite.exec("COMMIT");
    } catch (error) {
      if (sqlite.isTransaction) sqlite.exec("ROLLBACK");
      throw error;
    }
  },
};
const names = () =>
  (sqlite.prepare("select name from users order by name").all() as { name: string }[]).map(
    (row) => row.name,
  );
const saved = (table: string, id: unknown) =>
  sqlite.prepare(`select * from ${table} where id = ?`).get(id as string);

/** The signed-in user the access rules see. */
let caller: AccessCaller | null = { id: "member-1", roles: [] };

beforeAll(async () => {
  sqlite.exec("PRAGMA foreign_keys = ON");
  // The schema an export migrates to, guard table included.
  const migration = await generateStandaloneSqliteCollectionMigration(projection);
  for (const [path, text] of migration)
    if (path.endsWith("migration.sql"))
      for (const statement of text.split("--> statement-breakpoint\n")) sqlite.exec(statement);
  connectSaveAtEnd(input, { store, currentUser: () => caller });
});
afterAll(() => sqlite.close());

describe("save-at-end writes", () => {
  it("returns a created row without a read and saves it at the end", async () => {
    const before = { ...counts };
    const at = new Date("2026-11-23T10:00:00.000Z");
    const { user, task } = await whole(async () => {
      const user = await create("built");
      const task = await run("create", {
        collection: "tasks",
        data: { title: "write", points: 0.1 + 0.2, doc: { b: 1, a: [true] }, at },
      });
      return { user, task };
    });
    expect(counts.reads - before.reads).toBe(0);
    expect(counts.commits - before.commits).toBe(1);
    expect(user).toEqual({ id: user.id, name: "built", team: null });
    expect(task).toEqual(await run("findById", { collection: "tasks", id: task.id }));
    expect(task).toMatchObject({ done: false, ownerId: null, at, doc: { a: [true], b: 1 } });
  });

  it("finds, updates and removes a row by id before it is saved", async () => {
    const outcome = await whole(async () => {
      const user = await create("draft");
      const found = await run("findById", { collection: "users", id: user.id });
      const updated = await run("update", {
        collection: "users",
        id: user.id,
        data: { name: "renamed" },
      });
      const after = await run("findById", { collection: "users", id: user.id });
      const kept = await create("kept-by-id");
      const removed = await run("remove", { collection: "users", id: kept.id });
      const gone = await run("findById", { collection: "users", id: kept.id });
      return { user, found, updated, after, kept, removed, gone };
    });
    expect(outcome.found).toEqual(outcome.user);
    expect(outcome.updated).toEqual({ ...outcome.user, name: "renamed" });
    expect(outcome.after).toEqual(outcome.updated);
    expect(outcome.removed).toEqual(outcome.kept);
    expect(outcome.gone).toBeNull();
    expect(saved("users", outcome.user.id)).toMatchObject({ name: "renamed" });
    expect(saved("users", outcome.kept.id)).toBeUndefined();
  });

  it("reads a saved row by id in a collection the request wrote", async () => {
    const other = await create("saved-other");
    expect(
      await whole(async () => {
        await create("unsaved");
        return run("findById", { collection: "users", id: other.id });
      }),
    ).toEqual(other);
  });

  it("refuses another read of a collection the request wrote, and a relation read across it", async () => {
    const owner = await create("relation-owner");
    const task = await run("create", {
      collection: "tasks",
      data: { title: "related", ownerId: owner.id },
    });
    await expect(
      whole(async () => {
        await create("unsaved-find");
        // An unwritten collection reads as usual.
        expect(await run("count", { collection: "tasks" })).toBeGreaterThan(0);
        await expect(
          run("findById", { collection: "tasks", id: task.id, select: { owner: true } }),
        ).rejects.toMatchObject({
          code: "KST_READ_AFTER_UNSAVED_WRITE",
          repair: { id: "read-before-writing", params: { entity: "users" } },
        });
        return run("find", { collection: "users" });
      }),
    ).rejects.toMatchObject({ code: "KST_READ_AFTER_UNSAVED_WRITE" });
    expect(names()).not.toContain("unsaved-find");
  });

  it("saves nothing for a handler that throws", async () => {
    await expect(
      whole(async () => {
        await create("thrown");
        throw new Error("handler failed");
      }),
    ).rejects.toThrow("handler failed");
    expect(names()).not.toContain("thrown");
  });

  it("checks unique and reference fields at the operation, so a caught failure keeps earlier writes", async () => {
    await create("team-owner", "saved-team");
    const status = await whole(async () => {
      await create("kept", "kept-team");
      await expect(create("duplicate", "saved-team")).rejects.toMatchObject({
        code: "KST_UNIQUE_FIELD_CONFLICT",
        repair: {
          id: "deduplicate-values-and-retry",
          params: { entity: "users", field: "team" },
        },
      });
      await expect(create("duplicate-unsaved", "kept-team")).rejects.toMatchObject({
        code: "KST_UNIQUE_FIELD_CONFLICT",
      });
      const missing = "00000000-0000-4000-8000-0000000000aa";
      await expect(
        run("create", { collection: "tasks", data: { title: "orphan", ownerId: missing } }),
      ).rejects.toMatchObject({
        code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
        repair: {
          params: {
            reason: "missing-target",
            sourceEntity: "tasks",
            field: "ownerId",
            targetEntity: "users",
            targetId: missing,
          },
        },
      });
      const owner = await create("unsaved-owner");
      const task = await run("create", {
        collection: "tasks",
        data: { title: "owned", ownerId: owner.id },
      });
      await expect(run("remove", { collection: "users", id: owner.id })).rejects.toMatchObject({
        code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
        repair: { params: { reason: "restrict-delete", sourceEntity: "tasks", field: "ownerId" } },
      });
      expect(saved("tasks", task.id)).toBeUndefined();
      return 409;
    });
    expect(status).toBe(409);
    expect(names()).toEqual(expect.arrayContaining(["kept", "unsaved-owner"]));
    expect(names()).not.toContain("duplicate");
    expect(names()).not.toContain("duplicate-unsaved");
  });

  it("drops a failed transaction's writes inside a request and saves the rest", async () => {
    await whole(async () => {
      await create("before-group");
      await expect(
        transaction(async () => {
          await create("in-group");
          throw new Error("group failed");
        }),
      ).rejects.toThrow("group failed");
      await create("after-group");
    });
    expect(names()).toEqual(expect.arrayContaining(["before-group", "after-group"]));
    expect(names()).not.toContain("in-group");
  });

  it("saves an immediate handler's operations one by one, and a transaction as one list", async () => {
    const before = counts.commits;
    await expect(
      immediately(async () => {
        await create("immediate-1");
        await transaction(async () => {
          await create("grouped-1");
          await create("grouped-2");
        });
        throw new Error("after the writes");
      }),
    ).rejects.toThrow("after the writes");
    expect(counts.commits - before).toBe(2);
    expect(names()).toEqual(expect.arrayContaining(["immediate-1", "grouped-1", "grouped-2"]));
  });

  it("tests an update's where on the unsaved row, or on the saved row read now", async () => {
    const savedUser = await create("where-saved");
    await whole(async () => {
      const user = await create("where-unsaved");
      const stale = { code: "KST_WRITE_TARGET_STALE" };
      await expect(
        run("update", {
          collection: "users",
          id: user.id,
          where: { name: { equals: "other" } },
          data: { team: "x" },
        }),
      ).rejects.toMatchObject(stale);
      expect(
        await run("update", {
          collection: "users",
          id: user.id,
          where: { name: { equals: "where-unsaved" } },
          data: { team: "where-team" },
        }),
      ).toMatchObject({ team: "where-team" });
      // An operator the row alone cannot decide would need the database, which has not seen it.
      await expect(
        run("update", {
          collection: "users",
          id: user.id,
          where: { name: { contains: "where" } },
          data: { team: null },
        }),
      ).rejects.toMatchObject({ code: "KST_READ_AFTER_UNSAVED_WRITE" });
      await expect(
        run("update", {
          collection: "users",
          id: savedUser.id,
          where: { name: { equals: "other" } },
          data: { team: "y" },
        }),
      ).rejects.toMatchObject(stale);
    });
    expect(saved("users", savedUser.id)).toMatchObject({ team: null });
  });

  it("keeps an increment an increment when another commit lands first", async () => {
    const task = await run("create", { collection: "tasks", data: { title: "count", points: 1 } });
    const updated = await whole(async () => {
      await run("update", { collection: "tasks", id: task.id, data: { points: { $inc: 1 } } });
      const second = await run("update", {
        collection: "tasks",
        id: task.id,
        data: { points: { $inc: 1 } },
      });
      sqlite.prepare("update tasks set points = 10 where id = ?").run(task.id as string);
      return second;
    });
    expect(updated).toMatchObject({ points: 3 });
    expect(saved("tasks", task.id)).toMatchObject({ points: 12 });
  });

  it("reads a findById's rollups from saved rows, and refuses them over an unsaved write", async () => {
    const owner = await create("rolled-owner");
    await run("create", { collection: "tasks", data: { title: "one", ownerId: owner.id } });
    const rollups = { owned: { from: "tasks", on: "ownerId", count: true } };
    expect(
      await whole(() => run("findById", { collection: "users", id: owner.id, rollups })),
    ).toEqual({ ...owner, _rollups: { owned: 1 } });
    // A pending task would be left out of the count, so the read refuses instead.
    await whole(async () => {
      await run("create", { collection: "tasks", data: { title: "two", ownerId: owner.id } });
      await expect(
        run("findById", { collection: "users", id: owner.id, rollups }),
      ).rejects.toMatchObject({ code: "KST_READ_AFTER_UNSAVED_WRITE" });
    });
  });

  it("keeps a date's stamp rule on unsaved and saved rows", async () => {
    const stampOf = (row: Row) => (row.closedAt as Date | null)?.getTime() ?? null;
    const before = Date.now();
    const first = await whole(async () => {
      const ticket = await run("create", { collection: "tickets", data: { status: "open" } });
      const closed = await run("update", {
        collection: "tickets",
        id: ticket.id,
        data: { status: "closed" },
      });
      // Sent again on the unsaved row, the stamp stays.
      const again = await run("update", {
        collection: "tickets",
        id: ticket.id,
        data: { status: "closed", closedAt: null },
      });
      return { ticket, closed: stampOf(closed), again: stampOf(again) };
    });
    expect(stampOf(first.ticket)).toBeNull();
    expect(first.closed).toBeGreaterThanOrEqual(before);
    expect(first.again).toBe(first.closed);
    expect(saved("tickets", first.ticket.id)).toMatchObject({ closedAt: first.closed });
    // On the saved row, a resent status keeps the stamp and another status empties it.
    const resent = await whole(() =>
      run("update", { collection: "tickets", id: first.ticket.id, data: { status: "closed" } }),
    );
    expect(stampOf(resent)).toBe(first.closed);
    expect(saved("tickets", first.ticket.id)).toMatchObject({ closedAt: first.closed });
    await whole(() =>
      run("update", { collection: "tickets", id: first.ticket.id, data: { status: "open" } }),
    );
    expect(saved("tickets", first.ticket.id)).toMatchObject({ closedAt: null });
  });
});

describe("save-at-end commit", () => {
  it("fails the request when an update's guard stopped matching before the commit", async () => {
    const user = await create("guarded");
    await expect(
      whole(async () => {
        await create("lost-with-guard");
        await run("update", {
          collection: "users",
          id: user.id,
          where: { name: { equals: "guarded" } },
          data: { team: "guard-team" },
        });
        sqlite.prepare("update users set name = 'changed' where id = ?").run(user.id as string);
      }),
    ).rejects.toMatchObject({
      code: "KST_WRITE_TARGET_STALE",
      repair: {
        id: "refresh-row-and-retry",
        params: { op: "update", entity: "users", id: user.id },
      },
    });
    expect(names()).not.toContain("lost-with-guard");
    expect(saved("users", user.id)).toMatchObject({ name: "changed", team: null });
  });

  it("fails the request when the row it updates was removed before the commit", async () => {
    const user = await create("removed-meanwhile");
    await expect(
      whole(async () => {
        await run("update", { collection: "users", id: user.id, data: { name: "late" } });
        sqlite.prepare("delete from users where id = ?").run(user.id as string);
      }),
    ).rejects.toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
  });

  it("holds the rollups it read from a row it updated, and fails the request when they changed", async () => {
    const owner = await create("held-owner");
    const at = new Date("2026-11-27T10:00:00.000Z");
    await run("create", {
      collection: "tasks",
      data: { title: "held-one", ownerId: owner.id, at },
    });
    const read = () =>
      run("findById", {
        collection: "users",
        id: owner.id,
        select: { name: true },
        rollups: {
          owned: { from: "tasks", on: "ownerId", count: "all" },
          points: { from: "tasks", on: "ownerId", sum: "points" },
          least: { from: "tasks", on: "ownerId", min: "points" },
          latest: { from: "tasks", on: "ownerId", max: "at" },
          lastTitle: { from: "tasks", on: "ownerId", latest: "title", by: "at" },
          lastAt: { from: "tasks", on: "ownerId", latest: "at", by: "at" },
        },
      });
    // The row is the unsaved one; the rollups are the saved rows', unchanged at the save: a
    // null, a date and a pick compare equal to what they read.
    expect(
      await whole(async () => {
        await run("update", { collection: "users", id: owner.id, data: { name: "held-renamed" } });
        return read();
      }),
    ).toEqual({
      name: "held-renamed",
      _rollups: {
        owned: 1,
        points: 0,
        least: null,
        latest: at,
        lastTitle: "held-one",
        lastAt: at,
      },
    });
    await expect(
      whole(async () => {
        await run("update", { collection: "users", id: owner.id, data: { name: "held-lost" } });
        await read();
        sqlite
          .prepare("insert into tasks (id, title, ownerId, done) values (?, 'held-two', ?, 0)")
          .run(crypto.randomUUID(), owner.id as string);
      }),
    ).rejects.toMatchObject({
      code: "KST_WRITE_TARGET_STALE",
      repair: { params: { op: "update", entity: "users", id: owner.id } },
    });
    expect(saved("users", owner.id)).toMatchObject({ name: "held-renamed" });
  });

  it("refuses rollups over a collection the request wrote, and of a row it created", async () => {
    const owner = await create("unheld-owner");
    const rollups = { owned: { from: "tasks", on: "ownerId", count: "all" } };
    await whole(async () => {
      await run("update", { collection: "users", id: owner.id, data: { name: "unheld-renamed" } });
      await run("create", { collection: "tasks", data: { title: "unheld", ownerId: owner.id } });
      await expect(
        run("findById", { collection: "users", id: owner.id, rollups }),
      ).rejects.toMatchObject({
        code: "KST_READ_AFTER_UNSAVED_WRITE",
        repair: { params: { entity: "tasks" } },
      });
    });
    await whole(async () => {
      const created = await create("unheld-created");
      await expect(
        run("findById", { collection: "users", id: created.id, rollups }),
      ).rejects.toMatchObject({
        code: "KST_READ_AFTER_UNSAVED_WRITE",
        repair: { params: { entity: "users" } },
      });
    });
  });

  it("fails the request on a unique collision another commit made first", async () => {
    await expect(
      whole(async () => {
        await create("raced", "raced-team");
        sqlite
          .prepare("insert into users (id, name, team) values (?, 'winner', 'raced-team')")
          .run(crypto.randomUUID());
      }),
    ).rejects.toMatchObject({
      code: "KST_UNIQUE_FIELD_CONFLICT",
      repair: { params: { entity: "users", field: "team" } },
    });
    expect(names()).toContain("winner");
    expect(names()).not.toContain("raced");
  });
});

describe("save-at-end guards", () => {
  it("rechecks an update's where on a row the request already wrote", async () => {
    const user = await create("a");
    await expect(
      whole(async () => {
        await run("update", { collection: "users", id: user.id, data: { team: "d-1" } });
        await run("update", {
          collection: "users",
          id: user.id,
          where: { name: { equals: "a" } },
          data: { team: "d-2" },
        });
        sqlite.prepare("update users set name = 'renamed-a' where id = ?").run(user.id as string);
      }),
    ).rejects.toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
    expect(saved("users", user.id)).toMatchObject({ name: "renamed-a", team: null });
  });

  it("tests a where after an earlier increment of the same row, as the commit applies it", async () => {
    const task = await run("create", { collection: "tasks", data: { title: "stock", points: 2 } });
    await expect(
      whole(async () => {
        await run("update", { collection: "tasks", id: task.id, data: { points: { $inc: -1 } } });
        await run("update", {
          collection: "tasks",
          id: task.id,
          where: { points: { equals: 1 } },
          data: { title: "sold-at-1" },
        });
        sqlite.prepare("update tasks set points = 0 where id = ?").run(task.id as string);
      }),
    ).rejects.toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
    expect(saved("tasks", task.id)).toMatchObject({ points: 0, title: "stock" });
  });

  it("fails the request when a removed row stopped matching its rule", async () => {
    // `remove`'s guard is its access rule: only an open project may be removed.
    const project = await run("create", {
      collection: "projects",
      data: { memberId: "remove-guarded", status: "open" },
    });
    await expect(
      whole(async () => {
        await run("remove", { collection: "projects", id: project.id });
        sqlite
          .prepare("update projects set status = 'closed' where id = ?")
          .run(project.id as string);
      }),
    ).rejects.toMatchObject({
      code: "KST_WRITE_TARGET_STALE",
      repair: { params: { op: "remove", entity: "projects", id: project.id } },
    });
    expect(saved("projects", project.id)).toMatchObject({ status: "closed" });
  });

  it("names no row when one of several guards fails", async () => {
    const first = await create("several-1");
    const second = await create("several-2");
    const failure = await whole(async () => {
      await run("update", { collection: "users", id: first.id, data: { team: "s-1" } });
      await run("update", { collection: "users", id: second.id, data: { team: "s-2" } });
      sqlite.prepare("delete from users where id = ?").run(second.id as string);
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "KST_WRITE_TARGET_STALE", repair: { params: {} } });
    expect(saved("users", first.id)).toMatchObject({ team: null });
  });

  it("filters an update through a relation when the request wrote other rows of the collection", async () => {
    const owner = await create("relation-where-owner");
    const task = await run("create", {
      collection: "tasks",
      data: { title: "relation-a", ownerId: owner.id },
    });
    await whole(async () => {
      await run("create", { collection: "tasks", data: { title: "relation-b" } });
      await run("update", {
        collection: "tasks",
        id: task.id,
        where: { owner: { name: { equals: "relation-where-owner" } } },
        data: { title: "relation-a-done" },
      });
    });
    expect(saved("tasks", task.id)).toMatchObject({ title: "relation-a-done" });
  });

  it("fails the request on a foreign key another commit broke first", async () => {
    const owner = await create("deleted-owner");
    await expect(
      whole(async () => {
        await run("create", {
          collection: "tasks",
          data: { title: "orphaned", ownerId: owner.id },
        });
        sqlite.prepare("delete from users where id = ?").run(owner.id as string);
      }),
    ).rejects.toMatchObject({ code: "KST_REFERENCE_CONSTRAINT_VIOLATED" });
  });
});

describe("save-at-end values and refusals", () => {
  it("holds uuids lowercased, as the column stores them", async () => {
    const owner = await create("upper-owner");
    const upper = (owner.id as string).toUpperCase();
    const { task, found, updated } = await whole(async () => {
      const task = await run("create", {
        collection: "tasks",
        data: { title: "upper", ownerId: upper },
      });
      const found = await run("findById", { collection: "tasks", id: task.id });
      const updated = await run("update", {
        collection: "tasks",
        id: task.id,
        data: { ownerId: upper },
      });
      return { task, found, updated };
    });
    expect([task.ownerId, found.ownerId, updated.ownerId]).toEqual([owner.id, owner.id, owner.id]);
    expect(await run("findById", { collection: "tasks", id: task.id })).toEqual(updated);
  });

  it("refuses every other read of a written collection", async () => {
    const reads: [Parameters<typeof run>[0], Row][] = [
      ["count", {}],
      ["aggregate", { measures: { n: { count: true } } }],
      ["distinct", { field: "name" }],
      ["updateMany", { where: { name: { equals: "x" } }, data: { team: null } }],
      ["removeMany", { where: { name: { equals: "x" } } }],
      ["findOne", {}],
    ];
    await whole(async () => {
      const user = await create("refused-reads");
      for (const [method, options] of reads)
        await expect(run(method, { collection: "users", ...options })).rejects.toMatchObject({
          code: "KST_READ_AFTER_UNSAVED_WRITE",
        });
      await expect(
        run("findById", { collection: "users", id: user.id, labels: true }),
      ).rejects.toMatchObject({ code: "KST_READ_AFTER_UNSAVED_WRITE" });
    });
  });

  it("saves nothing when work is still running at the handler's return", async () => {
    await expect(
      whole(() => {
        void create("unawaited").catch(() => undefined);
        return "returned";
      }),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
    expect(names()).not.toContain("unawaited");
  });

  it("drops every row of a createMany that fails part-way and keeps earlier writes", async () => {
    await create("many-taken", "many-team");
    await whole(async () => {
      await create("before-many");
      await expect(
        run("createMany", {
          collection: "users",
          data: [{ name: "many-1" }, { name: "many-2", team: "many-team" }],
        }),
      ).rejects.toMatchObject({ code: "KST_UNIQUE_FIELD_CONFLICT" });
    });
    expect(names()).toContain("before-many");
    expect(names()).not.toContain("many-1");
  });
});

describe("save-at-end access rules", () => {
  const project = (memberId: string, status = "open") =>
    run("create", { collection: "projects", data: { memberId, status } });
  const note = (title: string, projectId: unknown) =>
    run("create", { collection: "notes", data: { title, projectId } });
  const titles = () =>
    (sqlite.prepare("select title from notes").all() as { title: string }[]).map(
      (row) => row.title,
    );

  it("decides a rule on the written row at the operation", async () => {
    await whole(async () => {
      await expect(project("member-1", "closed")).rejects.toMatchObject({
        code: "KST_ACCESS_RULE_DENIED",
        repair: { id: "satisfy-access-rule" },
      });
      await project("member-1");
    });
    expect(sqlite.prepare("select status from projects where memberId = 'member-1'").all()).toEqual(
      [{ status: "open" }],
    );
  });

  it("checks a rule through a relation when the writes are saved", async () => {
    const mine = await project("member-1");
    const theirs = await project("member-2");
    await whole(async () => {
      await note("mine", mine.id);
      const unsaved = await project("member-1");
      await note("mine-unsaved-project", unsaved.id);
    });
    expect(titles()).toEqual(expect.arrayContaining(["mine", "mine-unsaved-project"]));
    await expect(
      whole(async () => {
        await note("before-theirs", mine.id);
        await note("theirs", theirs.id);
      }),
    ).rejects.toMatchObject({
      code: "KST_ACCESS_RULE_DENIED",
      repair: { params: { collection: "notes", operation: "create" } },
    });
    expect(titles()).not.toContain("before-theirs");
    expect(titles()).not.toContain("theirs");
    caller = { id: "member-2", roles: [] };
    try {
      await note("theirs-as-member", theirs.id);
    } finally {
      caller = { id: "member-1", roles: [] };
    }
    expect(titles()).toContain("theirs-as-member");
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { connect, d1Store, type D1Binding, type D1Statement } from "../src/standalone-d1";
import type { SaveAtEndValue } from "../src/standalone-save-at-end";
import {
  barrier,
  book,
  bundledMigrations,
  create,
  input,
  run,
  whole,
} from "./fixtures/save-at-end-schema";

/**
 * A D1 binding over `node:sqlite` with D1's semantics: `raw()` returns positional rows, `batch()`
 * runs its statements as one transaction, and a failure reads `D1_ERROR: <SQLite message>`.
 */
function fakeD1(database: DatabaseSync) {
  const batches = { ok: 0, failed: 0 };
  /** Batches left to never settle, as the I/O of a request the runtime cancelled. */
  const stall = { batches: 0 };
  const statement = (sql: string, values: readonly SaveAtEndValue[]) => {
    const prepared = () => database.prepare(sql);
    const self = {
      sql,
      bind: (...next: SaveAtEndValue[]): D1Statement => statement(sql, next),
      raw: async () => {
        const query = prepared();
        query.setReturnArrays(true);
        return query.all(...(values as never[])) as unknown as unknown[][];
      },
      results: () => {
        const query = prepared();
        return query.columns().length === 0
          ? (query.run(...(values as never[])), [])
          : query.all(...(values as never[]));
      },
    };
    return self;
  };
  const binding: D1Binding = {
    prepare: (sql) => statement(sql, []),
    async batch(statements) {
      if (stall.batches > 0) {
        stall.batches -= 1;
        return new Promise(() => {});
      }
      database.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((entry) => ({
          results: (entry as ReturnType<typeof statement>).results(),
        }));
        database.exec("COMMIT");
        batches.ok += 1;
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        batches.failed += 1;
        throw new Error(`D1_ERROR: ${(error as Error).message}: SQLITE_CONSTRAINT`, {
          cause: error,
        });
      }
    },
  };
  return { binding, batches, stall };
}

/** The Worker's bindings, as `cloudflare:workers` exports them. */
const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({ env }));

const database = new DatabaseSync(":memory:");
const d1 = fakeD1(database);
env.DB = d1.binding;
let migrations: Record<string, string>;
const names = () =>
  (database.prepare("select name from users order by name").all() as { name: string }[]).map(
    (row) => row.name,
  );
const recorded = (db: DatabaseSync) =>
  db.prepare('select hash, created_at, name from "__drizzle_migrations" order by id').all();

beforeAll(async () => {
  database.exec("PRAGMA foreign_keys = ON");
  migrations = await bundledMigrations();
  // A Worker connects at module load, where workerd refuses to generate a random value.
  const draws = vi.spyOn(globalThis.crypto, "randomUUID");
  connect(input, { binding: "DB", migrations });
  expect(draws).not.toHaveBeenCalled();
  draws.mockRestore();
  // The first data call migrates.
  await run("count", { collection: "users" });
});
afterAll(() => database.close());

describe("D1 migrations", () => {
  it("applies the bundled migrations once when two first calls race", async () => {
    const shared = fakeD1(new DatabaseSync(":memory:"));
    const [left, right] = [
      d1Store(async () => shared.binding, migrations),
      d1Store(async () => shared.binding, migrations),
    ];
    const reads = await Promise.all([
      left.read("select count(*) from users", []),
      right.read("select count(*) from users", []),
    ]);
    expect(reads).toEqual([[[0]], [[0]]]);
    // Both read an empty record and sent the migration batch; the later one failed and reread.
    expect(shared.batches.failed).toBe(1);
  });

  it("applies a migration that reruns cleanly once when two first calls race", async () => {
    const shared = fakeD1(new DatabaseSync(":memory:"));
    await d1Store(async () => shared.binding, migrations).read("select 1", []);
    const seeded = {
      ...migrations,
      "20000102000000_seed":
        "INSERT INTO `users` (`id`, `name`) SELECT lower(hex(randomblob(16))), 'seeded';",
    };
    const [left, right] = [
      d1Store(async () => shared.binding, seeded),
      d1Store(async () => shared.binding, seeded),
    ];
    await Promise.all([left.read("select 1", []), right.read("select 1", [])]);
    // The later batch failed at its record of the migration, before the migration ran.
    expect(shared.batches.failed).toBe(1);
    const count = (sql: string) => shared.binding.prepare(sql).raw();
    expect(await count("select count(*) from users where name = 'seeded'")).toEqual([[1]]);
    expect(await count(`select count(*) from "__drizzle_migrations"`)).toEqual([[2]]);
  });

  it("migrates on a later call when a first call never settles", async () => {
    const shared = fakeD1(new DatabaseSync(":memory:"));
    const store = d1Store(async () => shared.binding, migrations);
    shared.stall.batches = 1;
    void store.read("select 1", []);
    const later = store.read("select count(*) from users", []);
    const stalled = new Promise((done) => setTimeout(() => done("stalled"), 2_000));
    expect(await Promise.race([later, stalled])).toEqual([[0]]);
  });

  it("records them as Drizzle's migrator does, so a later start or drizzle-kit applies nothing", async () => {
    const shared = fakeD1(new DatabaseSync(":memory:"));
    await d1Store(async () => shared.binding, migrations).read("select 1", []);
    const before = { ...shared.batches };
    await d1Store(async () => shared.binding, migrations).read("select 1", []);
    // The second start's one batch reads the record; it sends no migration.
    expect(shared.batches).toEqual({ ok: before.ok + 1, failed: 0 });

    const folder = mkdtempSync(join(tmpdir(), "karst-d1-migrations-"));
    try {
      for (const [name, text] of Object.entries(migrations)) {
        mkdirSync(join(folder, name));
        writeFileSync(join(folder, name, "migration.sql"), text);
      }
      const node = new DatabaseSync(":memory:");
      migrate(drizzle({ client: node }), { migrationsFolder: folder });
      const ours = new DatabaseSync(":memory:");
      await d1Store(async () => fakeD1(ours).binding, migrations).read("select 1", []);
      expect(recorded(ours)).toEqual(recorded(node));
      // Drizzle's own migrator over the database the binding migrated applies nothing.
      migrate(drizzle({ client: ours }), { migrationsFolder: folder });
      expect(recorded(ours)).toHaveLength(Object.keys(migrations).length);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("D1 save-at-end", () => {
  it("saves a request's writes in one batch", async () => {
    const before = d1.batches.ok;
    await whole(async () => {
      const owner = await create("d1-owner");
      await run("create", { collection: "tasks", data: { title: "d1-task", ownerId: owner.id } });
    });
    expect(d1.batches.ok - before).toBe(1);
    expect(names()).toContain("d1-owner");
  });

  it("rolls the batch back when a guard fails at the commit", async () => {
    const user = await create("d1-guarded");
    await expect(
      whole(async () => {
        await create("d1-lost-with-guard");
        await run("update", {
          collection: "users",
          id: user.id,
          where: { name: { equals: "d1-guarded" } },
          data: { team: "d1-guard-team" },
        });
        database
          .prepare("update users set name = 'd1-changed' where id = ?")
          .run(user.id as string);
      }),
    ).rejects.toMatchObject({
      code: "KST_WRITE_TARGET_STALE",
      repair: { params: { op: "update", entity: "users", id: user.id } },
    });
    expect(names()).not.toContain("d1-lost-with-guard");
  });

  it("codes a unique collision found only at the commit", async () => {
    await expect(
      whole(async () => {
        await create("d1-raced", "d1-raced-team");
        database
          .prepare("insert into users (id, name, team) values (?, 'd1-winner', 'd1-raced-team')")
          .run(crypto.randomUUID());
      }),
    ).rejects.toMatchObject({
      code: "KST_UNIQUE_FIELD_CONFLICT",
      repair: { params: { entity: "users", field: "team" } },
    });
    expect(names()).not.toContain("d1-raced");
  });

  it("codes a reference broken before the commit", async () => {
    const owner = await create("d1-deleted-owner");
    await expect(
      whole(async () => {
        await run("create", {
          collection: "tasks",
          data: { title: "d1-orphan", ownerId: owner.id },
        });
        database.prepare("delete from users where id = ?").run(owner.id as string);
      }),
    ).rejects.toMatchObject({ code: "KST_REFERENCE_CONSTRAINT_VIOLATED" });
  });
});

describe("D1 capacity booking", () => {
  const linked = (id: unknown) =>
    (
      database.prepare("select count(*) as n from tasks where ownerId = ?").get(id as string) as {
        n: number;
      }
    ).n;

  it("books up to a row's seats and refuses past them", async () => {
    const user = await run("create", { collection: "users", data: { name: "d1-class", seats: 2 } });
    expect(await book(user.id as string)).toBe(true);
    expect(await book(user.id as string)).toBe(true);
    const saves = d1.batches.ok;
    expect(await book(user.id as string)).toBe(false);
    // A full row answers before the lock, so the request saves nothing.
    expect(d1.batches.ok).toBe(saves);
    expect(linked(user.id)).toBe(2);
  });

  it("saves one of two creates racing for the last seat, and the other saves nothing", async () => {
    const user = await run("create", {
      collection: "users",
      data: { name: "d1-last-seat", seats: 1 },
    });
    // Both count 0 and create before either saves.
    const saving = barrier(2);
    const outcomes = await Promise.allSettled([
      book(user.id as string, saving),
      book(user.id as string, saving),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toEqual([
      { status: "fulfilled", value: true },
    ]);
    expect(outcomes.find((outcome) => outcome.status === "rejected")).toMatchObject({
      reason: {
        code: "KST_WRITE_TARGET_STALE",
        repair: { params: { op: "update", entity: "users", id: user.id } },
      },
    });
    expect(linked(user.id)).toBe(1);
    // The refused request's retry counts the saved create.
    expect(await book(user.id as string)).toBe(false);
  });
});

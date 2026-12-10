import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { KarstDataStub } from "../src/standalone-durable-object";
import {
  barrier,
  book,
  bundledMigrations,
  create,
  input,
  run,
  whole,
} from "./fixtures/save-at-end-schema";

/** The Worker's bindings, as `cloudflare:workers` exports them. */
const env = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("cloudflare:workers", () => ({
  env,
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));
const { KarstData, connect, transactionSync } = await import("../src/standalone-durable-object");
type State = ConstructorParameters<typeof KarstData>[0];

/**
 * A SQLite Durable Object's state over `node:sqlite`: `sql.exec` returns a cursor, and
 * `transactionSync` rolls back every statement when its callback throws.
 */
function objectState(database: DatabaseSync) {
  const exec = (sql: string, ...bindings: unknown[]) => {
    const query = database.prepare(sql);
    query.setReturnArrays(true);
    const columns = query.columns().map((column) => column.name);
    const arrays =
      columns.length === 0
        ? (query.run(...(bindings as never[])), [])
        : (query.all(...(bindings as never[])) as unknown as unknown[][]);
    const cursor = <T>(list: T[]) => ({
      toArray: () => list,
      next: () => ({ value: list[0], done: list.length === 0 }),
      [Symbol.iterator]: () => list[Symbol.iterator](),
    });
    const objects = arrays.map((row) =>
      Object.fromEntries(columns.map((name, at) => [name, row[at]])),
    );
    return Object.assign(cursor(objects), { raw: () => cursor(arrays) });
  };
  let depth = 0;
  const state: State = {
    storage: {
      sql: { exec },
      transactionSync<T>(closure: () => T): T {
        const savepoint = `tx${String((depth += 1))}`;
        database.exec(`SAVEPOINT ${savepoint}`);
        try {
          const result = closure();
          database.exec(`RELEASE ${savepoint}`);
          return result;
        } catch (error) {
          database.exec(`ROLLBACK TO ${savepoint}`);
          database.exec(`RELEASE ${savepoint}`);
          throw error;
        } finally {
          depth -= 1;
        }
      },
    },
  };
  return state;
}

/** A stub's call: only an error's message crosses RPC. */
async function rpc<T>(call: () => T): Promise<Awaited<T>> {
  try {
    return structuredClone(await call());
  } catch (error) {
    throw new Error((error as Error).message);
  }
}

const database = new DatabaseSync(":memory:");
const state = objectState(database);
let object: InstanceType<typeof KarstData> | undefined;
let migrations: Record<string, string>;
const names = () =>
  (database.prepare("select name from users order by name").all() as { name: string }[]).map(
    (row) => row.name,
  );
const recorded = () => database.prepare('select name from "__drizzle_migrations"').all();

beforeAll(async () => {
  // A SQLite Durable Object enforces foreign keys.
  database.exec("PRAGMA foreign_keys = ON");
  migrations = await bundledMigrations();
  env.DATA = {
    idFromName: (name: string) => name,
    get: (): KarstDataStub => {
      const instance = (object ??= new KarstData(state, {}));
      return {
        read: (sql, params) => rpc(() => instance.read(sql, params)),
        commit: (statements) => rpc(() => instance.commit(statements)),
      };
    },
  };
  connect(input, {
    binding: "DATA",
    migrations,
  });
});
afterAll(() => database.close());

describe("KarstData", () => {
  it("migrates when it starts, and a second start applies nothing", async () => {
    await run("count", { collection: "users" });
    expect(recorded()).toEqual(Object.keys(migrations).map((name) => ({ name })));
    const second = new KarstData(state, {});
    expect(recorded()).toHaveLength(Object.keys(migrations).length);
    expect(second.read("select count(*) from users", [])).toEqual([[0]]);
  });

  it("rolls back a transaction whose callback is async", () => {
    const id = crypto.randomUUID();
    expect(() =>
      // An async callback typed away, as plain JavaScript or a cast can pass one.
      transactionSync(state.storage, (async () => {
        state.storage.sql.exec("insert into users (id, name) values (?, 'async-write')", id);
      }) as () => void),
    ).toThrow("a Durable Object transaction takes a synchronous callback");
    expect(names()).not.toContain("async-write");
  });
});

describe("Durable Object save-at-end", () => {
  it("rolls the commit back when a guard fails", async () => {
    const user = await create("do-guarded");
    await expect(
      whole(async () => {
        await create("do-lost-with-guard");
        await run("update", {
          collection: "users",
          id: user.id,
          where: { name: { equals: "do-guarded" } },
          data: { team: "do-guard-team" },
        });
        database
          .prepare("update users set name = 'do-changed' where id = ?")
          .run(user.id as string);
      }),
    ).rejects.toMatchObject({
      code: "KST_WRITE_TARGET_STALE",
      repair: { params: { op: "update", entity: "users", id: user.id } },
    });
    expect(names()).not.toContain("do-lost-with-guard");
  });

  it("codes a unique collision found only at the commit", async () => {
    await expect(
      whole(async () => {
        await create("do-raced", "do-raced-team");
        database
          .prepare("insert into users (id, name, team) values (?, 'do-winner', 'do-raced-team')")
          .run(crypto.randomUUID());
      }),
    ).rejects.toMatchObject({
      code: "KST_UNIQUE_FIELD_CONFLICT",
      repair: { params: { entity: "users", field: "team" } },
    });
    expect(names()).not.toContain("do-raced");
  });

  it("codes a reference broken before the commit", async () => {
    const owner = await create("do-deleted-owner");
    await expect(
      whole(async () => {
        await run("create", {
          collection: "tasks",
          data: { title: "do-orphan", ownerId: owner.id },
        });
        database.prepare("delete from users where id = ?").run(owner.id as string);
      }),
    ).rejects.toMatchObject({ code: "KST_REFERENCE_CONSTRAINT_VIOLATED" });
  });
});

describe("Durable Object capacity booking", () => {
  const linked = (id: unknown) =>
    (
      database.prepare("select count(*) as n from tasks where ownerId = ?").get(id as string) as {
        n: number;
      }
    ).n;

  it("books up to a row's seats and refuses past them", async () => {
    const user = await run("create", { collection: "users", data: { name: "do-class", seats: 2 } });
    expect(await book(user.id as string)).toBe(true);
    expect(await book(user.id as string)).toBe(true);
    expect(await book(user.id as string)).toBe(false);
    expect(linked(user.id)).toBe(2);
  });

  it("saves one of two creates racing for the last seat, and the other saves nothing", async () => {
    const user = await run("create", {
      collection: "users",
      data: { name: "do-last-seat", seats: 1 },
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

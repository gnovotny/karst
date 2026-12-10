import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EntityStatement } from "@karst/nf-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { transaction } from "../src/collection-authoring";
import { sqliteTablesOf } from "../src/collection-dialect-sqlite";
import { runInstalledCollectionOperation } from "../src/collection-runtime";
import { runtimeSchema } from "../src/shape/collection-schema-source";
import { standaloneSchemaProjection } from "../src/shape/standalone-files";
import { connect, runInRequestScope, wrapServerFunctionInvocation } from "../src/standalone-sqlite";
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
      file: { type: { kind: "blob" }, optional: true },
      at: { type: { kind: "date" }, optional: true },
    },
  },
];
const projection = standaloneSchemaProjection(statements);
const input: StandaloneCollectionSchema = {
  entities: Object.values(projection.validators),
  tables: sqliteTablesOf(projection),
  collectionSchema: runtimeSchema(
    projection.collectionFacts,
  ) as unknown as StandaloneCollectionSchema["collectionSchema"],
};

const http = {
  kind: "http",
  method: "POST",
  path: "/api/users",
  file: "src/routes/api/users.ts",
  export: "POST",
} as const;
const run = (method: Parameters<typeof runInstalledCollectionOperation>[0], options: unknown) =>
  runInstalledCollectionOperation<Record<string, unknown>>(method, options);
const create = (name: string, team?: string) =>
  run("create", { collection: "users", data: { name, ...(team ? { team } : {}) } });
const whole = <T>(handler: () => T | Promise<T>) =>
  runInRequestScope(http, handler, undefined, "transaction");
const immediately = <T>(handler: () => T | Promise<T>) =>
  runInRequestScope(http, handler, undefined, "autocommit");

let directory: string;
let file: string;
/** A second connection: it sees only what the export's connection committed. */
let observer: DatabaseSync;
const names = () =>
  (observer.prepare("select name from users order by name").all() as { name: string }[]).map(
    (row) => row.name,
  );

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "karst-standalone-sqlite-"));
  file = join(directory, "data", "app.sqlite");
  // The migrations folder drizzle-kit writes: one folder per migration, applied in name order.
  const migration = join(directory, "drizzle", "20000101000000_initial");
  mkdirSync(migration, { recursive: true });
  writeFileSync(
    join(migration, "migration.sql"),
    [
      "CREATE TABLE users (id text PRIMARY KEY NOT NULL, name text NOT NULL, team text);",
      "CREATE UNIQUE INDEX users_team_key ON users (team);",
      "CREATE TABLE tasks (id text PRIMARY KEY NOT NULL, title text NOT NULL, ownerId text REFERENCES users(id) ON DELETE restrict, done integer NOT NULL, points real, doc text, file text, at integer);",
    ].join("\n--> statement-breakpoint\n"),
  );
  connect(input, { file, migrations: join(directory, "drizzle") });
});
afterAll(() => {
  observer?.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("standalone SQLite binding", () => {
  it("creates the file and applies the migrations at the first operation, then round-trips each kind", async () => {
    const owner = await create("first");
    observer = new DatabaseSync(file);
    expect(names()).toEqual(["first"]);
    const at = new Date("2026-11-23T10:00:00.000Z");
    const task = await run("create", {
      collection: "tasks",
      data: { title: "write", ownerId: owner.id, points: 0.1 + 0.2, doc: { b: 1, a: [true] }, at },
    });
    expect(await run("findById", { collection: "tasks", id: task.id })).toMatchObject({
      title: "write",
      ownerId: owner.id,
      done: false,
      points: 0.1 + 0.2,
      doc: { a: [true], b: 1 },
      at,
    });
    // Recorded where `drizzle-kit migrate` looks, so neither applies it again.
    expect(observer.prepare("select count(*) as n from __drizzle_migrations").get()).toEqual({
      n: 1,
    });
  });

  it("refuses a blob value before writing", async () => {
    await expect(
      run("create", {
        collection: "tasks",
        data: { title: "blob", file: { ref: `sha256-${"a".repeat(64)}` } },
      }),
    ).rejects.toMatchObject({ code: "KST_STANDALONE_BLOB_WRITE" });
  });
});

describe("standalone SQLite request scope", () => {
  it("rolls back every write of a throwing handler and commits a returning one", async () => {
    await expect(
      whole(async () => {
        await create("scope-a");
        throw new Error("handler failed");
      }),
    ).rejects.toThrow("handler failed");
    expect(names()).not.toContain("scope-a");
    expect(
      await whole(async () => {
        await create("scope-c");
        return "ok";
      }),
    ).toBe("ok");
    expect(names()).toContain("scope-c");
  });

  it("isolates a failed collection operation under its savepoint", async () => {
    await create("unique-owner", "unique-team");
    expect(
      await whole(async () => {
        await create("kept");
        await expect(create("duplicate", "unique-team")).rejects.toMatchObject({
          code: "KST_UNIQUE_FIELD_CONFLICT",
          repair: {
            id: "deduplicate-values-and-retry",
            params: { entity: "users", field: "team" },
          },
        });
        return 409;
      }),
    ).toBe(409);
    expect(names()).toContain("kept");
    expect(names()).not.toContain("duplicate");
  });

  it("codes a missing reference target and a delete of a referenced row", async () => {
    const missing = "00000000-0000-4000-8000-0000000000aa";
    await expect(
      run("create", { collection: "tasks", data: { title: "orphan", ownerId: missing } }),
    ).rejects.toMatchObject({
      code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
      repair: {
        id: "resolve-reference-constraint",
        params: {
          reason: "missing-target",
          sourceEntity: "tasks",
          field: "ownerId",
          targetEntity: "users",
          targetId: missing,
        },
      },
    });
    const owner = await create("referenced");
    await run("create", { collection: "tasks", data: { title: "owned", ownerId: owner.id } });
    await expect(run("remove", { collection: "users", id: owner.id })).rejects.toMatchObject({
      code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
      repair: { params: { reason: "restrict-delete", targetEntity: "users", targetId: owner.id } },
    });
  });

  it("refuses every later statement once SQLite rolled the transaction back itself", async () => {
    // `RAISE(ROLLBACK)` ends the whole transaction, savepoints included, as a full disk can.
    observer.exec(
      "CREATE TRIGGER abort_users BEFORE INSERT ON users WHEN NEW.name = 'abort' BEGIN SELECT RAISE(ROLLBACK, 'forced'); END",
    );
    try {
      await expect(
        whole(async () => {
          await create("before-abort");
          await expect(create("abort")).rejects.toBeDefined();
          await create("after-abort");
        }),
      ).rejects.toMatchObject({ code: "KST_REQUEST_TRANSACTION_ABORTED" });
      expect(names()).not.toContain("before-abort");
      expect(names()).not.toContain("after-abort");
    } finally {
      observer.exec("DROP TRIGGER abort_users");
    }
    await create("after-abort-request");
    expect(names()).toContain("after-abort-request");
  });

  it("keeps another request out of an open transaction until it settles", async () => {
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    const first = whole(async () => {
      await create("held-write");
      await held;
      return "first";
    });
    // The second request's read waits for the first transaction, so it never sees its write uncommitted.
    let secondSaw: unknown;
    const second = whole(async () => {
      secondSaw = await run("count", {
        collection: "users",
        where: { name: { equals: "held-write" } },
      });
    });
    await new Promise((done) => setTimeout(done, 20));
    expect(secondSaw).toBeUndefined();
    expect(names()).not.toContain("held-write");
    release();
    expect(await first).toBe("first");
    await second;
    expect(secondSaw).toBe(1);
  });

  it("refuses use after settlement with the scope's lifetime code", async () => {
    await expect(
      runInRequestScope(
        http,
        () => undefined,
        () => run("count", { collection: "users" }),
      ),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
  });

  it("joins a nested server-function call to its caller's transaction", async () => {
    await expect(
      whole(async () => {
        await wrapServerFunctionInvocation(() => create("nested"));
        throw new Error("caller failed");
      }),
    ).rejects.toThrow("caller failed");
    expect(names()).not.toContain("nested");
  });
});

describe("standalone SQLite commit modes", () => {
  it("keeps both writes of an immediate handler that throws after them", async () => {
    await expect(
      immediately(async () => {
        await create("kept-1");
        await create("kept-2");
        throw new Error("after two writes");
      }),
    ).rejects.toThrow("after two writes");
    expect(names()).toEqual(expect.arrayContaining(["kept-1", "kept-2"]));
  });

  it("makes an authored transaction all-or-nothing inside an immediate handler", async () => {
    await expect(
      immediately(async () => {
        await create("before-group");
        await transaction(async () => {
          await create("in-group");
          throw new Error("group failed");
        });
      }),
    ).rejects.toThrow("group failed");
    expect(names()).toContain("before-group");
    expect(names()).not.toContain("in-group");
  });

  it("refuses an immediate callee's write inside a transaction", async () => {
    const { declareCommitMode } = await import("../src/standalone-sqlite");
    declareCommitMode("immediate-callee", "autocommit");
    await expect(
      whole(async () => {
        await wrapServerFunctionInvocation(() => create("callee"), { id: "immediate-callee" });
      }),
    ).rejects.toMatchObject({ code: "KST_COMMIT_MODE_CONFLICT" });
    expect(names()).not.toContain("callee");
  });

  it("gives an operation outside any request its own transaction", async () => {
    await transaction(async () => {
      await create("outside-1");
      await create("outside-2");
    });
    expect(names()).toEqual(expect.arrayContaining(["outside-1", "outside-2"]));
  });
});

describe("standalone SQLite bare where values", () => {
  const ids = async (where: unknown) =>
    (
      (await runInstalledCollectionOperation("find", {
        collection: "tasks",
        where,
        select: { id: true },
      })) as { id: string }[]
    )
      .map((row) => row.id)
      .sort();

  it("reads a bare value as equals for each scalar kind, null, and inside and/or", async () => {
    const owner = await create("bare-owner");
    const at = new Date("2026-11-24T00:00:00.000Z");
    const a = await run("create", {
      collection: "tasks",
      data: { title: "bare-a", ownerId: owner.id, done: true, points: 2, at },
    });
    const b = await run("create", {
      collection: "tasks",
      data: { title: "bare-b", ownerId: owner.id },
    });
    const both = [a.id, b.id].sort();
    expect(await ids({ ownerId: owner.id })).toEqual(both);
    expect(await ids({ ownerId: owner.id, title: "bare-a", done: true, points: 2, at })).toEqual([
      a.id,
    ]);
    expect(await ids({ ownerId: owner.id, points: null, done: false })).toEqual([b.id]);
    expect(await ids({ id: b.id })).toEqual([b.id]);
    expect(await ids({ or: [{ title: "bare-a" }, { and: [{ title: "bare-b" }] }] })).toEqual(both);
    expect(
      await runInstalledCollectionOperation("count", {
        collection: "tasks",
        where: { ownerId: owner.id, done: true },
      }),
    ).toBe(1);
    await expect(
      run("update", { collection: "tasks", id: a.id, where: { done: false }, data: { points: 3 } }),
    ).rejects.toMatchObject({ code: "KST_WRITE_TARGET_STALE" });
    expect(
      await run("update", {
        collection: "tasks",
        id: a.id,
        where: { done: true },
        data: { points: 3 },
      }),
    ).toMatchObject({ points: 3 });
    expect(
      await run("updateMany", {
        collection: "tasks",
        where: { ownerId: owner.id, done: false },
        data: { points: 5 },
      }),
    ).toEqual({ count: 1 });
    expect(await run("removeMany", { collection: "tasks", where: { ownerId: owner.id } })).toEqual({
      count: 2,
    });
  });

  it("keeps json and blob fields to the operator form", async () => {
    for (const [field, value] of [
      ["doc", "x"],
      ["doc", null],
      ["file", null],
    ] as const)
      await expect(
        (async () =>
          runInstalledCollectionOperation("find", {
            collection: "tasks",
            where: { [field]: value },
          }))(),
      ).rejects.toMatchObject({
        code: "KST_COLLECTION_OPERATION_INVALID",
        repair: { params: { path: `options.where.${field}`, reason: "invalid-option" } },
      });
  });
});

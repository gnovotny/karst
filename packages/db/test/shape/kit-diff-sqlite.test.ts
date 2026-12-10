/**
 * The SQLite planner, through Kit's undocumented `drizzle-kit/payload/sqlite`. These pin what Karst
 * relies on: rename hints that say "public", renames that stay `ALTER`, and the rewrites of what Kit
 * writes. `packages/app-host/test/shape-sqlite.test.ts` runs the plans.
 */
import { DatabaseSync } from "node:sqlite";

import type { EntityStatement } from "@karst/nf-core";
import { describe, expect, it, vi } from "vitest";

import { renderApprovedSqliteDiff } from "../../src/shape/kit-diff-sqlite";
import type { ApprovedKitPhysicalHint } from "../../src/shape/kit-plan";
import { projectShape } from "../../src/shape/projection";

const S = { type: { kind: "string" } } as const;
const entity = (name: string, fields: EntityStatement["fields"]): EntityStatement => ({
  stmt: "entity",
  name,
  fields,
});
const reference = (target: string) =>
  ({ type: { kind: "reference", entity: target }, optional: true }) as const;
const plan = (
  before: readonly EntityStatement[],
  after: readonly EntityStatement[],
  hints: readonly ApprovedKitPhysicalHint[] = [],
) => renderApprovedSqliteDiff({ before: projectShape(before), after: projectShape(after), hints });

const RENAME_COLUMN = {
  kind: "rename-column",
  schema: "public",
  table: "task",
  from: "title",
  to: "name",
} as const;
const OWNER = entity("Owner", { name: S });

describe("a SQLite plan", () => {
  it("is empty between two tables that are the same", async () => {
    await expect(
      plan([entity("Task", { title: S })], [entity("Task", { title: S })]),
    ).resolves.toBe("");
  });

  it("creates a table STRICT, quoted with double quotes, with no PRAGMA", async () => {
    const ddl = await plan([], [entity("Order", { title: S })]);
    expect(ddl).toMatch(/^CREATE TABLE "order" \(/u);
    expect(ddl).toMatch(/\) STRICT;$/u);
    expect(ddl).not.toContain("`");
    expect(ddl).not.toMatch(/PRAGMA/iu);
    const database = new DatabaseSync(":memory:");
    database.exec(ddl);
    expect(database.prepare(`select "strict" from pragma_table_list('order')`).get()).toEqual({
      strict: 1,
    });
    database.close();
  });

  it("renames a column as an ALTER, because no constraint name holds it", async () => {
    const ddl = await plan(
      [entity("Task", { title: S })],
      [entity("Task", { name: S })],
      [RENAME_COLUMN],
    );
    expect(ddl).toBe('ALTER TABLE "task" RENAME COLUMN "title" TO "name";');
  });

  it("renames a table as an ALTER with its references kept, and renames both in one plan", async () => {
    const ddl = await plan(
      [OWNER, entity("Task", { title: S, owner: reference("Owner") })],
      [OWNER, entity("Job", { name: S, owner: reference("Owner") })],
      [
        { kind: "rename-table", schema: "public", from: "task", to: "job" },
        { ...RENAME_COLUMN, table: "job" },
      ],
    );
    expect(ddl).toContain('ALTER TABLE "task" RENAME TO "job";');
    expect(ddl).toContain('ALTER TABLE "job" RENAME COLUMN "title" TO "name";');
    expect(ddl).not.toContain("__new_");
    expect(ddl).not.toContain("CREATE TABLE");
  });

  it("refuses a rename no hint names, and asks for nothing Karst did not approve", async () => {
    await expect(
      plan([entity("Task", { title: S })], [entity("Task", { name: S })]),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
  });

  it("adds a reference to a reserved name with an ALTER that SQLite accepts", async () => {
    const order = entity("Order", { title: S });
    const before = entity("Task", { title: S });
    const ddl = await plan(
      [order, before],
      [order, entity("Task", { ...before.fields, order: reference("Order") })],
    );
    expect(ddl).toContain('REFERENCES "order"("id")');
    expect(ddl).not.toContain("__new_");
    const database = new DatabaseSync(":memory:");
    database.exec(`${await plan([], [order, before])}\n${ddl}`);
    expect(
      database.prepare(`select "table", "from" from pragma_foreign_key_list('task')`).all(),
    ).toEqual([{ table: "order", from: "order" }]);
    database.close();
  });

  it("rebuilds a table to drop a reference, leaving it STRICT and with no PRAGMA", async () => {
    const order = entity("Order", { title: S });
    const before = entity("Task", { title: S, order: reference("Order") });
    const ddl = await plan(
      [order, before],
      [order, entity("Task", { title: S })],
      [{ kind: "drop-column", schema: "public", table: "task", column: "order" }],
    );
    expect(ddl).toMatch(/CREATE TABLE "__new_task" \([^]*\) STRICT;/u);
    expect(ddl).toContain('ALTER TABLE "__new_task" RENAME TO "task";');
    expect(ddl).not.toMatch(/PRAGMA/iu);
    const database = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    database.exec(`${await plan([], [order, before])}\n${ddl}`);
    expect(database.prepare(`select "strict" from pragma_table_list('task')`).get()).toEqual({
      strict: 1,
    });
    database.close();
  });

  it("does not load Kit when nothing changed, and does when something did", async () => {
    vi.resetModules();
    vi.doMock("drizzle-kit/payload/sqlite", () => {
      throw new Error("Kit loaded");
    });
    try {
      const { renderApprovedSqliteDiff: render } = await import("../../src/shape/kit-diff-sqlite");
      const { projectShape: project } = await import("../../src/shape/projection");
      const task = entity("Task", { title: S });
      await expect(
        render({ before: project([task]), after: project([task]), hints: [] }),
      ).resolves.toBe("");
      await expect(
        render({ before: project([]), after: project([task]), hints: [] }),
      ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    } finally {
      vi.doUnmock("drizzle-kit/payload/sqlite");
      vi.resetModules();
    }
  });
});

describe("a name in a SQLite plan", () => {
  const KEEP = entity("Keep", { value: S });
  /** Every statement of a first plan and a later `ADD` of a reference to `name`, run in order. */
  const addsReferenceTo = async (name: string, field = "owner") => {
    const before = [KEEP, entity(name, { title: S }), entity("Task", { title: S })];
    const first = await plan([], before);
    const added = await plan(before, [
      KEEP,
      entity(name, { title: S }),
      entity("Task", { title: S, [field]: reference(name) }),
    ]);
    const database = new DatabaseSync(":memory:");
    database.exec(first);
    database.exec(`insert into "keep" (id, value) values ('a', 'kept')`);
    database.exec(added);
    const seen = {
      added,
      keep: database.prepare(`select count(*) as n from "keep"`).get(),
      references: database.prepare(`select "table" from pragma_foreign_key_list('task')`).all(),
    };
    database.close();
    return seen;
  };

  it("holding a hyphen is quoted as the target of an added reference", async () => {
    const { added, references } = await addsReferenceTo("task-items");
    expect(added).toContain('REFERENCES "task-items"("id")');
    expect(references).toEqual([{ table: "task-items" }]);
  });

  it("holding a statement stays a name, and the plan holds no second statement", async () => {
    const name = "x;delete from keep;--";
    const { added, keep, references } = await addsReferenceTo(name);
    expect(added).toContain(`REFERENCES "${name}"("id")`);
    expect(added.split("\n").filter((line) => line.startsWith("ALTER"))).toHaveLength(1);
    expect(keep).toEqual({ n: 1 });
    expect(references).toEqual([{ table: name }]);
  });

  it("holding the words of the clause is still the target", async () => {
    const name = "a references b(id) on delete restrict";
    const { references } = await addsReferenceTo(name);
    expect(references).toEqual([{ table: name }]);
  });

  it.each([`it's`, `a"b`])(
    "holding the quote in %s is quoted, as a table and a column",
    async (name) => {
      const { references } = await addsReferenceTo(name, name);
      expect(references).toEqual([{ table: name.toLowerCase() }]);
    },
  );

  it.each([
    ["a table's backtick", [entity("a`b", { title: S })], "a`b"],
    ["a column's backtick", [entity("Task", { "a`b": S })], "a`b"],
    ["a name's NUL", [entity("Task", { "a\u0000b": S })], "a\u0000b"],
    ["a field beside it by case", [entity("Task", { name: S, Name: S })], "Name"],
    ["a field ID beside id", [entity("Task", { ID: S })], "ID"],
    ["SQLite's prefix", [entity("sqlite_x", { title: S })], "sqlite_x"],
    [
      "SQLite's prefix on an index",
      [entity("sqlite", { r: reference("sqlite") })],
      "sqlite_r_reference_idx",
    ],
    ["the host's prefix", [entity("Karst_x", { title: S })], "karst_x"],
    ["a rebuild's prefix", [entity("__NEW_task", { title: S })], "__new_task"],
  ])("refuses %s as a declaration to fix", async (_label, after, finalName) => {
    await expect(plan([], after)).rejects.toMatchObject({
      code: "KST_DATABASE_IDENTIFIER_INVALID",
      fault: "user",
      repair: { id: "fix-entity-decl", params: { reason: "physical-identifier", finalName } },
    });
  });

  it("is not refused for a case SQLite keeps apart or a key name it does not hold", async () => {
    await expect(plan([], [entity("Task", { ñ: S, Ñ: S })])).resolves.toContain('"Ñ"');
    await expect(plan([], [entity("sqlite", { title: S })])).resolves.toContain('"sqlite"');
  });

  it("beside another by case stays allowed on Postgres, where they are two names", () => {
    expect(() => projectShape([entity("Task", { name: S, Name: S })])).not.toThrow();
  });
});

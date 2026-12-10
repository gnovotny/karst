/**
 * Which live query bindings a committed shape transition fences: it records one `shape` fact per
 * journal table it changes, and a binding's scan fences only on a fact naming a table it read,
 * or on any shape fact when its read dependency is unknown. Each case activates real transitions
 * on SQLite and scans the facts they committed.
 */
import type { EntityStatement } from "@karst/nf-core";
import { projectShape } from "@karst/db/shape";
import type {
  ChangeFactGroup,
  ChangeRead,
  IncrementalChangeRead,
} from "@karst/server-operation/query";
import { afterEach, describe, expect, it } from "vitest";

import {
  journalTableNamesOf,
  PROJECT_CHANGE_JOURNAL_INCARNATION,
} from "../src/physical-database.js";
import {
  createQueryRefreshBindingRegistry,
  type QueryReadDependency,
} from "../src/query-refresh-binding.js";
import { createShapeDatabaseCleanupBinding } from "../src/shape-database.js";
import { STORAGE_DDL } from "../src/storage/index.js";
import {
  createProject,
  entity,
  ID,
  openVehicle,
  S,
  write,
  type TestDatabase,
} from "./fixtures/shape-undo-project.js";
import { recoveryIdentity } from "./query-refresh-recovery-support.js";

const O = { ...S, optional: true } as const;
const TODO = entity("Todo", { title: S });
const NOTE = entity("Note", { body: S });

const open = new Set<TestDatabase>();
afterEach(async () => {
  await Promise.all([...open].map((database) => database.close()));
  open.clear();
});

const opened = async () => {
  const database = await openVehicle("SQLite");
  open.add(database);
  return database;
};

const cursor = (position: number) =>
  Object.freeze({ streamId: PROJECT_CHANGE_JOURNAL_INCARNATION, position: String(position) });

/** The journal's head position. */
const head = async (database: TestDatabase): Promise<number> =>
  Number((await database.query(`select head from karst.change_stream_heads`))[0]?.head ?? 0);

/** The groups committed after `after`, as an incremental scan reads them. */
const scan = async (database: TestDatabase, after: number): Promise<IncrementalChangeRead> => {
  const rows = await database.query(
    `select position, kind, scope from karst.change_facts order by position, ordinal`,
  );
  const groups = new Map<number, ChangeFactGroup["facts"][number][]>();
  for (const row of rows) {
    const position = Number(row.position);
    if (position <= after) continue;
    const facts = groups.get(position) ?? [];
    facts.push(
      row.kind === "row"
        ? { kind: "row", table: String(row.scope) }
        : { kind: "shape", scope: String(row.scope) },
    );
    groups.set(position, facts);
  }
  const through = await head(database);
  return Object.freeze({
    type: "incremental",
    head: cursor(through),
    floor: cursor(0),
    groups: [...groups].map(([position, facts]) => ({ cursor: cursor(position), facts })),
  });
};

/** The scan outcome of a binding minted at `after` over `dependency`. */
const outcome = (read: ChangeRead, after: number, dependency: QueryReadDependency) => {
  const registry = createQueryRefreshBindingRegistry();
  const binding = registry.mint(recoveryIdentity(), cursor(after), dependency);
  return registry.applyScan(binding.handle, read)?.outcome;
};

/**
 * The dependency of a query that read the collections `names` under `entities`, through the
 * entity-to-journal-table map a binding's read dependency is derived with (`readDependencyOf`).
 */
const reads = (entities: readonly EntityStatement[], ...names: string[]): QueryReadDependency => {
  const tables = journalTableNamesOf(projectShape(entities));
  return Object.freeze({
    kind: "tables",
    tables: new Set(names.map((name) => tables.get(name)!)),
  });
};
const UNKNOWN: QueryReadDependency = Object.freeze({ kind: "unknown" });

/** The shape scopes committed after `after`. */
const shapeScopes = async (database: TestDatabase, after: number) =>
  (await scan(database, after)).groups
    .flatMap((group) => group.facts)
    .map((fact) => (fact.kind === "shape" ? fact.scope : fact.kind));

describe("shape facts per table", () => {
  it("a new collection leaves bindings on other tables live, and fences an unknown dependency", async () => {
    const database = await opened();
    const project = createProject(database);
    await project.step([TODO]);
    const before = await head(database);
    await project.step([TODO, NOTE]);
    await expect(shapeScopes(database, before)).resolves.toEqual(["table:note"]);
    const read = await scan(database, before);
    expect(outcome(read, before, reads([TODO], "Todo"))).toBe("current");
    expect(outcome(read, before, UNKNOWN)).toBe("fenced");
  }, 30_000);

  it("a field rename fences the bindings that read its table only", async () => {
    const database = await opened();
    const project = createProject(database);
    await project.step([TODO, NOTE]);
    const before = await head(database);
    await project.step([entity("Todo", { name: S }), NOTE], undefined, undefined, undefined, [
      { kind: "field", entity: "Todo", from: "title", to: "name" },
    ]);
    await expect(shapeScopes(database, before)).resolves.toEqual(["table:todo"]);
    const read = await scan(database, before);
    expect(outcome(read, before, reads([TODO, NOTE], "Todo"))).toBe("fenced");
    expect(outcome(read, before, reads([TODO, NOTE], "Note"))).toBe("current");
  }, 30_000);

  it("a row rule fences the bindings that read its table only", async () => {
    const database = await opened();
    const project = createProject(database);
    const optional = entity("Todo", { title: S, note: O });
    await project.step([optional, NOTE]);
    await write(
      database,
      [optional, NOTE],
      [{ kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } }],
    );
    const before = await head(database);
    await project.step([entity("Todo", { title: S, note: S }), NOTE], undefined, undefined, [
      { misfit: "not-null/Todo/note", action: "set-value", value: "none" },
    ]);
    await expect(shapeScopes(database, before)).resolves.toEqual(["table:todo"]);
    const read = await scan(database, before);
    expect(outcome(read, before, reads([optional, NOTE], "Todo"))).toBe("fenced");
    expect(outcome(read, before, reads([optional, NOTE], "Note"))).toBe("current");
  }, 30_000);

  // Neither changes a physical table, but what a read of the table answers, or may answer, can.
  it.each([
    ["an access rule", { ...TODO, access: { read: "authenticated" } } as EntityStatement],
    [
      "a relation",
      {
        ...TODO,
        relations: {
          notes: {
            kind: "join",
            target: "Note",
            on: "todo",
            sourceField: "id",
            targetField: "todoId",
            hasMany: true,
          },
        },
      } as EntityStatement,
    ],
  ])(
    "%s alone fences the bindings that read its table only",
    async (_change, changed) => {
      const database = await opened();
      const project = createProject(database);
      const note: EntityStatement = {
        ...entity("Note", { body: S, todoId: { type: { kind: "reference", entity: "Todo" } } }),
        relations: {
          todo: {
            kind: "relationship",
            target: "Todo",
            sourceField: "todoId",
            targetField: "id",
            required: true,
            unique: false,
          },
        },
      };
      const other = entity("Other", { name: S });
      await project.step([TODO, note, other]);
      const before = await head(database);
      await project.step([changed, note, other]);
      await expect(shapeScopes(database, before)).resolves.toEqual(["table:todo"]);
      const read = await scan(database, before);
      expect(outcome(read, before, reads([TODO, note, other], "Todo"))).toBe("fenced");
      expect(outcome(read, before, reads([TODO, note, other], "Other"))).toBe("current");
    },
    30_000,
  );

  it("an entity rename names no table both images share, so it fences every binding", async () => {
    const database = await opened();
    const project = createProject(database);
    await project.step([TODO, NOTE]);
    const before = await head(database);
    await project.step([entity("Task", { title: S }), NOTE], undefined, undefined, undefined, [
      { kind: "entity", from: "Todo", to: "Task" },
    ]);
    await expect(shapeScopes(database, before)).resolves.toEqual(["project"]);
    expect(outcome(await scan(database, before), before, reads([TODO, NOTE], "Note"))).toBe(
      "fenced",
    );
  }, 30_000);

  it("a collection moving into retained storage and back names its table only", async () => {
    const database = await opened();
    const project = createProject(database);
    await project.step([TODO, NOTE]);
    await write(
      database,
      [TODO, NOTE],
      [{ kind: "insert", entity: "Note", rowId: ID(1), values: { body: "kept" } }],
    );
    const retained = await head(database);
    await project.step([TODO]);
    await expect(shapeScopes(database, retained)).resolves.toEqual(["table:note"]);
    const into = await scan(database, retained);
    expect(outcome(into, retained, reads([TODO, NOTE], "Note"))).toBe("fenced");
    expect(outcome(into, retained, reads([TODO, NOTE], "Todo"))).toBe("current");

    const declared = await head(database);
    await project.restore(0);
    await expect(shapeScopes(database, declared)).resolves.toEqual(["table:note"]);
    const back = await scan(database, declared);
    expect(outcome(back, declared, reads([TODO, NOTE], "Note"))).toBe("fenced");
    expect(outcome(back, declared, reads([TODO, NOTE], "Todo"))).toBe("current");
  }, 30_000);

  it("a cleanup of retained columns names its table; of a retained collection, the project", async () => {
    const database = await opened();
    await database.exec(STORAGE_DDL);
    const project = createProject(database);
    const noted = entity("Todo", { title: S, note: O });
    await project.step([noted, NOTE]);
    await write(
      database,
      [noted, NOTE],
      [
        { kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "a", note: "n" } },
        { kind: "insert", entity: "Note", rowId: ID(2), values: { body: "b" } },
      ],
    );
    await project.step([TODO]);
    const cleanup = createShapeDatabaseCleanupBinding(database.port(), projectShape([TODO]));
    const plans = await cleanup.list();

    const columns = await head(database);
    await expect(cleanup.cleanup(plans.find((plan) => plan.scope === "columns")!)).resolves.toBe(
      "completed",
    );
    await expect(shapeScopes(database, columns)).resolves.toEqual(["table:todo"]);

    const table = await head(database);
    await expect(cleanup.cleanup(plans.find((plan) => plan.scope === "entity")!)).resolves.toBe(
      "completed",
    );
    await expect(shapeScopes(database, table)).resolves.toEqual(["project"]);
    expect(outcome(await scan(database, table), table, reads([TODO], "Todo"))).toBe("fenced");
  }, 30_000);

  it("a transition over the fact limit records one project fact", async () => {
    const database = await opened();
    const project = createProject(database);
    await project.step([TODO]);
    const before = await head(database);
    const many = Array.from({ length: 129 }, (_, index) => entity(`Bulk${index}`, { value: S }));
    await project.step([TODO, ...many]);
    await expect(shapeScopes(database, before)).resolves.toEqual(["project"]);
    expect(outcome(await scan(database, before), before, reads([TODO], "Todo"))).toBe("fenced");
  }, 60_000);

  it("a new module that changes no table records no fact", async () => {
    const database = await opened();
    const project = createProject(database);
    await project.step([TODO]);
    const before = await head(database);
    await project.step([TODO]);
    await expect(head(database)).resolves.toBe(before);
  }, 30_000);
});

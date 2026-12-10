/**
 * Row rules over shape-transition misfits: assessment counts
 * the rows each misfit names over a read-only snapshot, and activation applies
 * the confirmed rules in its transaction before the row checks. Every case
 * runs on PostgreSQL, PGlite and SQLite through `runProductionProjectShapeLifecycle`.
 */
import { createHash } from "node:crypto";

import type { EntityStatement, FieldSpec } from "@karst/nf-core";
import type { ShapeRowRule } from "@karst/db/shape";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import {
  assessProjectShapeMisfits,
  assessProjectShapeTransition,
  ownShapeRowRules,
} from "../src/shape-activation.js";
import { STORAGE_DDL } from "../src/storage/index.js";
import {
  createProject,
  entity,
  ID,
  openVehicle,
  S,
  snapshot,
  write,
  type TestDatabase,
  type Vehicle,
} from "./fixtures/shape-undo-project.js";

const states = (...values: string[]): FieldSpec => ({ type: { kind: "enum", values } });
const rules = (...value: unknown[]): readonly ShapeRowRule[] => ownShapeRowRules(value);
type Project = ReturnType<typeof createProject>;

/** The kept-rows digest `keep-one` lists for a misfit that keeps the rows `ids`. */
const keeps = (...ids: string[]) =>
  `kr1_${createHash("sha256").update(JSON.stringify(ids.sort())).digest("hex")}`;

/** SQLite hands JSON back as its text, and Postgres as the value. */
const readJson = (cell: unknown): unknown => (typeof cell === "string" ? JSON.parse(cell) : cell);

const VEHICLES = ["PostgreSQL", "PGlite", "SQLite"] as const;

describe.each(VEHICLES)("%s shape row rules", (vehicle: Vehicle) => {
  const open = new Set<TestDatabase>();
  afterEach(async () => {
    await Promise.all([...open].map((database) => database.close()));
    open.clear();
  });
  afterAll(async () => {
    await Promise.all([...open].map((database) => database.close()));
  });
  const openDatabase = async () => {
    const database = await openVehicle(vehicle);
    open.add(database);
    return database;
  };
  const assess = (database: TestDatabase, project: Project, target: readonly EntityStatement[]) =>
    assessProjectShapeMisfits({
      port: database.port(),
      tenantId: "tenant-undo",
      readVersionEntities: project.readVersionEntities,
      target,
    });
  const selections = async (
    database: TestDatabase,
    project: Project,
    target: readonly EntityStatement[],
  ) =>
    (
      await assessProjectShapeTransition({
        port: database.port(),
        tenantId: "tenant-undo",
        readVersionEntities: project.readVersionEntities,
        target,
      })
    ).selections;
  const stampedOf = async (
    database: TestDatabase,
    project: Project,
    target: readonly EntityStatement[],
  ) =>
    (
      await assessProjectShapeTransition({
        port: database.port(),
        tenantId: "tenant-undo",
        readVersionEntities: project.readVersionEntities,
        target,
      })
    ).stamped;
  const applications = async (database: TestDatabase) =>
    (
      await database.query(
        `select "acceptedRecordId", changes from karst.row_rule_applications order by "acceptedRecordId"`,
      )
    ).map((row) => ({ ...row, changes: readJson(row.changes) }));

  it("maps archived todos to done, including a row archived after assessment, once across restart and replay", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    const todo = (status: FieldSpec) => entity("Todo", { title: S, status });
    const archiving = todo(states("open", "done", "archived"));
    const target = todo(states("open", "done"));
    await expect(assess(database, project, [target])).resolves.toEqual([]);
    await project.step([archiving]);
    await database.query(`insert into public.todo (id,title,status) values ($1,'a','open')`, [
      ID(1),
    ]);
    await expect(assess(database, project, [target])).resolves.toEqual([]);
    await database.query(
      `insert into public.todo (id,title,status) values ($1,'b','archived'),($2,'c','archived'),($3,'d','archived')`,
      [ID(2), ID(3), ID(4)],
    );

    await expect(assess(database, project, [target])).resolves.toEqual([
      {
        id: "enum/Todo/status/archived",
        kind: "enum",
        entity: "Todo",
        field: "status",
        value: "archived",
        options: [
          { action: "map-value", to: "open", rows: 3 },
          { action: "map-value", to: "done", rows: 3 },
          { action: "delete-rows", rows: 3 },
        ],
        rows: 3,
      },
    ]);
    // Archived after the person confirmed: the rule names the misfit, not rows.
    await database.query(`insert into public.todo (id,title,status) values ($1,'e','archived')`, [
      ID(5),
    ]);
    const confirmed = rules({
      misfit: "enum/Todo/status/archived",
      action: "map-value",
      to: "done",
    });
    await project.step([target], undefined, undefined, confirmed);
    await expect(database.query(`select id,status from public.todo order by id`)).resolves.toEqual([
      { id: ID(1), status: "open" },
      { id: ID(2), status: "done" },
      { id: ID(3), status: "done" },
      { id: ID(4), status: "done" },
      { id: ID(5), status: "done" },
    ]);
    const logged = [
      {
        acceptedRecordId: project.last().acceptedSelector.acceptedRecordId,
        changes: [
          {
            misfit: "enum/Todo/status/archived",
            action: "map-value",
            ids: [ID(2), ID(3), ID(4), ID(5)],
          },
        ],
      },
    ];
    await expect(applications(database)).resolves.toEqual(logged);
    const [activation] = await database.query(
      `select "rowRules" from karst.version_activations where "moduleId"=$1`,
      [project.last().moduleId],
    );
    expect(readJson(activation!.rowRules)).toEqual(confirmed);
    await write(
      database,
      [target],
      [{ kind: "insert", entity: "Todo", rowId: ID(6), values: { title: "f", status: "done" } }],
    );
    await expect(assess(database, project, [target])).resolves.toEqual([]);

    // A cold restart replays the occurrence exactly: nothing is applied again.
    await database.restart();
    await database.query(`update public.todo set status='open' where id=$1`, [ID(2)]);
    const before = await snapshot(database, ["todo"]);
    await project.replay();
    await expect(snapshot(database, ["todo"])).resolves.toEqual(before);
    await expect(applications(database)).resolves.toEqual(logged);
    // The same occurrence with other rules is no retry.
    await expect(
      project.replay((input) => ({
        ...input,
        rowRules: rules({ misfit: "enum/Todo/status/archived", action: "delete-rows" }),
      })),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
      repair: { params: { reason: "conflicting-version-activation-row-rules" } },
    });
    await expect(
      project.replay(({ rowRules: _rowRules, ...input }) => input),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "conflicting-version-activation-row-rules" } },
    });
    await expect(snapshot(database, ["todo"])).resolves.toEqual(before);
  }, 90_000);

  it("resolves a revert that makes a retained field required again by setting a value or deleting the rows", async () => {
    const original = entity("Task", { title: S, priority: { type: { kind: "number" } } });
    const removed = entity("Task", { title: S });
    const misfit = {
      id: "not-null/Task/priority",
      kind: "not-null",
      entity: "Task",
      field: "priority",
      options: [
        { action: "set-value", input: "number", rows: 1 },
        { action: "delete-rows", rows: 1 },
      ],
      rows: 1,
    };
    const revert = async (rule: ShapeRowRule) => {
      const database = await openDatabase();
      const project = createProject(database);
      await project.step([original]);
      await database.query(`insert into public.task (id,title,priority) values ($1,'one',3)`, [
        ID(1),
      ]);
      await project.step([removed]);
      await database.query(`insert into public.task (id,title) values ($1,'two')`, [ID(2)]);
      await expect(assess(database, project, [original])).resolves.toEqual([misfit]);
      await project.step([original], undefined, undefined, [rule]);
      return database;
    };

    const set = await revert({ misfit: "not-null/Task/priority", action: "set-value", value: 5 });
    await expect(set.query(`select id,priority from public.task order by id`)).resolves.toEqual([
      { id: ID(1), priority: 3 },
      { id: ID(2), priority: 5 },
    ]);
    await expect(applications(set)).resolves.toMatchObject([
      { changes: [{ misfit: "not-null/Task/priority", action: "set-value", ids: [ID(2)] }] },
    ]);
    const deleted = await revert({ misfit: "not-null/Task/priority", action: "delete-rows" });
    await expect(deleted.query(`select id,priority from public.task order by id`)).resolves.toEqual(
      [{ id: ID(1), priority: 3 }],
    );
    await expect(applications(deleted)).resolves.toMatchObject([
      { changes: [{ misfit: "not-null/Task/priority", action: "delete-rows", ids: [ID(2)] }] },
    ]);
  }, 90_000);

  it("sets a value into a new required column after its DDL, where a default would go", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    await project.step([entity("Task", { title: S })]);
    await database.query(`insert into public.task (id,title) values ($1,'one'),($2,'two')`, [
      ID(1),
      ID(2),
    ]);
    const target = entity("Task", { title: S, level: states("low", "high") });
    await expect(assess(database, project, [target])).resolves.toMatchObject([
      {
        id: "not-null/Task/level",
        options: [
          { action: "set-value", value: "low", rows: 2 },
          { action: "set-value", value: "high", rows: 2 },
          { action: "delete-rows", rows: 2 },
        ],
        rows: 2,
      },
    ]);
    await project.step(
      [target],
      undefined,
      undefined,
      rules({ misfit: "not-null/Task/level", action: "set-value", value: "high" }),
    );
    await expect(database.query(`select id,level from public.task order by id`)).resolves.toEqual([
      { id: ID(1), level: "high" },
      { id: ID(2), level: "high" },
    ]);
    await expect(applications(database)).resolves.toMatchObject([
      { changes: [{ misfit: "not-null/Task/level", action: "set-value", ids: [ID(1), ID(2)] }] },
    ]);
  }, 60_000);

  it("keeps the lowest id of each duplicate value when uniqueness is re-added", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    const unique = entity("Task", { title: S, code: { ...S, optional: true, unique: true } });
    const plain = entity("Task", { title: S, code: { ...S, optional: true } });
    await project.step([unique]);
    await project.step([plain]);
    await database.query(
      `insert into public.task (id,title,code) values
         ($1,'a','x'),($2,'b','x'),($3,'c','y'),($4,'d','x'),($5,'e',null),($6,'f',null)`,
      [ID(1), ID(2), ID(3), ID(4), ID(5), ID(6)],
    );
    await expect(assess(database, project, [unique])).resolves.toEqual([
      {
        id: "unique/Task/code",
        kind: "unique",
        entity: "Task",
        field: "code",
        options: [{ action: "keep-one", keep: "lowest-id", rows: 2 }],
        rows: 3,
      },
    ]);
    await project.step(
      [unique],
      undefined,
      undefined,
      rules({ misfit: "unique/Task/code", action: "keep-one" }),
    );
    await expect(database.query(`select id,code from public.task order by id`)).resolves.toEqual([
      { id: ID(1), code: "x" },
      { id: ID(3), code: "y" },
      { id: ID(5), code: null },
      { id: ID(6), code: null },
    ]);
    await expect(applications(database)).resolves.toMatchObject([
      { changes: [{ misfit: "unique/Task/code", action: "keep-one", ids: [ID(2), ID(4)] }] },
    ]);
  }, 60_000);

  it("lists beside keep-one a digest of the rows it keeps, which only a row joining below a kept one changes", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    const unique = entity("Task", { title: S, code: { ...S, optional: true, unique: true } });
    const plain = entity("Task", { title: S, code: { ...S, optional: true } });
    await project.step([unique]);
    await project.step([plain]);
    await database.query(
      `insert into public.task (id,title,code) values ($1,'a','x'),($2,'b','x'),($3,'c','y'),($4,'d','x')`,
      [ID(2), ID(3), ID(4), ID(5)],
    );
    const kept = async () =>
      (
        await assessProjectShapeTransition({
          port: database.port(),
          tenantId: "tenant-undo",
          readVersionEntities: project.readVersionEntities,
          target: [unique],
        })
      ).selections?.["unique/Task/code"];
    const first = await kept();
    expect(first).toMatch(/^kr1_[0-9a-f]{64}$/u);
    // A later id joins a group: the same rows are kept.
    await database.query(`insert into public.task (id,title,code) values ($1,'e','x')`, [ID(6)]);
    await expect(kept()).resolves.toBe(first);
    // A lower id joins it: that group would keep another row.
    await database.query(`insert into public.task (id,title,code) values ($1,'f','x')`, [ID(1)]);
    const moved = await kept();
    expect(moved).toMatch(/^kr1_/u);
    expect(moved).not.toBe(first);
  }, 60_000);

  it("lists beside each delete what it selects: the rows keep-one keeps, NULLs and defaults included, and the rows delete-rows takes", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    await project.step([entity("Task", { title: S, code: { ...S, optional: true } })]);
    await database.query(
      `insert into public.task (id,title,code) values ($1,'a','x'),($2,'b',null),($3,'c','x'),($4,'d',null)`,
      [ID(3), ID(4), ID(5), ID(6)],
    );
    // An existing column without a default: NULLs form no group.
    const unique = entity("Task", { title: S, code: { ...S, optional: true, unique: true } });
    await expect(selections(database, project, [unique])).resolves.toEqual({
      "unique/Task/code": keeps(ID(3)),
    });
    await database.query(`insert into public.task (id,title,code) values ($1,'e',null)`, [ID(2)]);
    await expect(selections(database, project, [unique])).resolves.toEqual({
      "unique/Task/code": keeps(ID(3)),
    });
    // An existing column with a default: NULLs join the default's group.
    const defaulted = entity("Task", { title: S, code: { ...S, unique: true, default: "x" } });
    await expect(selections(database, project, [defaulted])).resolves.toMatchObject({
      "unique/Task/code": keeps(ID(2)),
    });
    // A new column with a default: every row holds it, so one group keeps the lowest id.
    const fresh = entity("Task", {
      title: S,
      code: { ...S, optional: true },
      tag: { ...S, unique: true, default: "t" },
    });
    await expect(selections(database, project, [fresh])).resolves.toEqual({
      "unique/Task/tag": keeps(ID(2)),
    });
    // A required field deletes its NULL rows while it exists, and every row while it is new.
    await expect(
      selections(database, project, [entity("Task", { title: S, code: S })]),
    ).resolves.toEqual({ "not-null/Task/code": "where:null" });
    await expect(
      selections(database, project, [
        entity("Task", { title: S, code: { ...S, optional: true }, level: S }),
      ]),
    ).resolves.toEqual({ "not-null/Task/level": "where:all" });
  }, 60_000);

  it("does not offer a delete that declared or retained references block, and refuses one with KST_SHAPE_ROW_RULE_INVALID", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    const company = (status: FieldSpec) => entity("Company", { name: S, status });
    const linked = entity("Task", {
      title: S,
      company: { type: { kind: "reference", entity: "Company" }, optional: true },
    });
    const unlinked = entity("Task", { title: S });
    const target = company(states("a"));
    await project.step([company(states("a", "b")), linked]);
    await database.query(
      `insert into public.company (id,name,status) values ($1,'acme','b'),($2,'free','b')`,
      [ID(1), ID(2)],
    );
    await database.query(`insert into public.task (id,title,company) values ($1,'t',$2)`, [
      ID(3),
      ID(1),
    ]);

    const blocked = {
      id: "enum/Company/status/b",
      kind: "enum",
      entity: "Company",
      field: "status",
      value: "b",
      options: [{ action: "map-value", to: "a", rows: 2 }],
      rows: 2,
      blockedBy: [{ entity: "Task", field: "company", rows: 1 }],
    };
    await expect(assess(database, project, [target, linked])).resolves.toEqual([blocked]);
    const remove = rules({ misfit: "enum/Company/status/b", action: "delete-rows" });
    const refusal = {
      code: "KST_SHAPE_ROW_RULE_INVALID",
      fault: "user",
      repair: {
        id: "resolve-shape-row-rule",
        params: {
          reason: "delete-blocked",
          misfit: "enum/Company/status/b",
          blockedBy: blocked.blockedBy,
        },
      },
    };
    const before = await snapshot(database, ["company", "task"]);
    await expect(
      project.step([target, linked], undefined, undefined, remove),
    ).rejects.toMatchObject(refusal);
    await expect(snapshot(database, ["company", "task"])).resolves.toEqual(before);

    // The reference field removed is retained, and still names the row.
    await project.step([company(states("a", "b")), unlinked]);
    await expect(assess(database, project, [target, unlinked])).resolves.toEqual([blocked]);
    const retained = await snapshot(database, ["company", "task"]);
    await expect(
      project.step([target, unlinked], undefined, undefined, remove),
    ).rejects.toMatchObject(refusal);
    await expect(snapshot(database, ["company", "task"])).resolves.toEqual(retained);
  }, 90_000);

  it("drops a colliding retained column on a confirmed rule and adds the redeclared field empty", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    const withText = entity("Task", { title: S, due: { ...S, optional: true } });
    const without = entity("Task", { title: S });
    const withDate = entity("Task", {
      title: S,
      due: { type: { kind: "date" }, optional: true },
    });
    await project.step([withText]);
    await database.query(
      `insert into public.task (id,title,due) values ($1,'one','soon'),($2,'two',null)`,
      [ID(1), ID(2)],
    );
    await project.step([without]);
    await expect(assess(database, project, [withDate])).resolves.toEqual([
      {
        id: "retained-collision/Task/due",
        kind: "retained-collision",
        entity: "Task",
        field: "due",
        retainedType: "string",
        declaredType: "date",
        options: [{ action: "delete-retained-column", rows: 1 }],
        rows: 1,
      },
    ]);
    const drop = rules({
      misfit: "retained-collision/Task/due",
      action: "delete-retained-column",
    });
    const before = await snapshot(database, ["task"]);
    await expect(project.step([withDate])).rejects.toMatchObject({
      code: "KST_RETAINED_FIELD_COLLISION",
    });
    await expect(snapshot(database, ["task"])).resolves.toEqual(before);
    // A later refusal rolls the drop back: column, values and retained registry stay.
    await expect(
      project.step(
        [
          entity("Task", {
            title: S,
            due: { type: { kind: "date" }, optional: true },
            rank: { type: { kind: "number" } },
          }),
        ],
        undefined,
        undefined,
        drop,
      ),
    ).rejects.toMatchObject({
      code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
      repair: { params: { field: "rank", constraint: "not-null" } },
    });
    await expect(snapshot(database, ["task"])).resolves.toEqual(before);
    await expect(applications(database)).resolves.toEqual([]);

    await project.step([withDate], undefined, undefined, drop);
    await expect(database.query(`select id,due from public.task order by id`)).resolves.toEqual([
      { id: ID(1), due: null },
      { id: ID(2), due: null },
    ]);
    await expect(database.query(`select field from karst.retained_storage`)).resolves.toEqual([]);
    await expect(applications(database)).resolves.toMatchObject([
      {
        changes: [
          {
            misfit: "retained-collision/Task/due",
            action: "delete-retained-column",
            ids: [ID(1)],
          },
        ],
      },
    ]);
    await write(
      database,
      [withDate],
      [
        {
          kind: "insert",
          entity: "Task",
          rowId: ID(3),
          values: { title: "three", due: new Date(0) },
        },
      ],
    );
    await expect(
      database.query(`select count(*)::int as n from public.task where due is not null`),
    ).resolves.toEqual([{ n: 1 }]);
    await expect(
      vehicle === "SQLite"
        ? database.query(
            `select type as data_type from pragma_table_xinfo('task') where name='due'`,
          )
        : database.query(`select data_type from information_schema.columns
      where table_schema='public' and table_name='task' and column_name='due'`),
    ).resolves.toEqual([
      { data_type: vehicle === "SQLite" ? "INTEGER" : "timestamp with time zone" },
    ]);
  }, 60_000);

  it("refuses rules that leave rows invalid or name no option, changing nothing", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    await project.step([
      entity("Todo", { title: S, status: states("open", "done", "archived", "void") }),
    ]);
    await database.query(
      `insert into public.todo (id,title,status) values ($1,'a','archived'),($2,'b','void')`,
      [ID(1), ID(2)],
    );
    const target = entity("Todo", { title: S, status: states("open", "done") });
    const before = await snapshot(database, ["todo"]);
    // The void row stays a misfit no rule resolves.
    await expect(
      project.step(
        [target],
        undefined,
        undefined,
        rules({
          misfit: "enum/Todo/status/archived",
          action: "map-value",
          to: "done",
        }),
      ),
    ).rejects.toMatchObject({
      code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
      repair: {
        params: {
          entity: "Todo",
          field: "status",
          constraint: "enum",
          rows: "1",
          values: ["archived", "void"],
        },
      },
    });
    await expect(snapshot(database, ["todo"])).resolves.toEqual(before);
    await expect(
      project.step(
        [target],
        undefined,
        undefined,
        rules({
          misfit: "enum/Todo/status/archived",
          action: "map-value",
          to: "void",
        }),
      ),
    ).rejects.toMatchObject({
      code: "KST_SHAPE_ROW_RULE_INVALID",
      repair: { params: { reason: "invalid-option", misfit: "enum/Todo/status/archived" } },
    });
    await expect(snapshot(database, ["todo"])).resolves.toEqual(before);
    await expect(applications(database)).resolves.toEqual([]);
  }, 60_000);

  it("releases the blob refs of rows a rule deletes", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    const hash = `sha256-${"d".repeat(64)}`;
    const task = (status: FieldSpec) =>
      entity("Task", { title: S, status, cover: { type: { kind: "blob" }, optional: true } });
    await project.step([task(states("a", "b"))]);
    await database.exec(STORAGE_DDL);
    await database.query(
      `insert into karst.storage_object
      (hash,"sizeBytes","contentType","uploaderPrincipal",state,"createdAt")
      values ($1,1,'application/octet-stream','owner','pending','2026-01-01T00:00:00.000Z')`,
      [hash],
    );
    await database.query(
      `insert into karst.storage_pending (principal,"pendingBytes") values ('owner',1)`,
    );
    await write(
      database,
      [task(states("a", "b"))],
      [
        {
          kind: "insert",
          entity: "Task",
          rowId: ID(1),
          values: { title: "one", status: "b", cover: { ref: hash } },
        },
        { kind: "insert", entity: "Task", rowId: ID(2), values: { title: "two", status: "b" } },
        { kind: "insert", entity: "Task", rowId: ID(3), values: { title: "three", status: "a" } },
      ],
    );
    await project.step(
      [task(states("a"))],
      undefined,
      undefined,
      rules({ misfit: "enum/Task/status/b", action: "delete-rows" }),
    );
    await expect(database.query(`select id from public.task order by id`)).resolves.toEqual([
      { id: ID(3) },
    ]);
    await expect(database.query(`select hash from karst.storage_ref`)).resolves.toEqual([]);
    await expect(
      database.query(`select state from karst.storage_object where hash=$1`, [hash]),
    ).resolves.toEqual([{ state: "orphaned" }]);
    await expect(applications(database)).resolves.toMatchObject([
      { changes: [{ misfit: "enum/Task/status/b", action: "delete-rows", ids: [ID(1), ID(2)] }] },
    ]);
  }, 60_000);
  it("replays a JSON object set value exactly after a cold restart, whatever key order the store keeps", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    await project.step([entity("Task", { title: S })]);
    await database.query(`insert into public.task (id,title) values ($1,'one')`, [ID(1)]);
    const target = entity("Task", { title: S, meta: { type: { kind: "json" } } });
    // jsonb keeps shorter keys first ("b" before "aa"); the canonical order is "aa", "b".
    const value = { b: 1, aa: { d: 2, c: [{ z: 1, y: 2 }] } };
    const confirmed = rules({ misfit: "not-null/Task/meta", action: "set-value", value });
    expect(JSON.stringify(confirmed[0])).toBe(
      JSON.stringify({
        misfit: "not-null/Task/meta",
        action: "set-value",
        value: { aa: { c: [{ y: 2, z: 1 }], d: 2 }, b: 1 },
      }),
    );
    await project.step([target], undefined, undefined, confirmed);
    const [row] = await database.query(`select meta from public.task`);
    expect(readJson(row!.meta)).toEqual(value);
    const logged = await applications(database);
    await database.restart();
    await project.replay();
    // Supplied in another key order, the rules are the same rules.
    await project.replay((input) => ({
      ...input,
      rowRules: [
        {
          misfit: "not-null/Task/meta",
          action: "set-value",
          value: { aa: { d: 2, c: [{ y: 2, z: 1 }] }, b: 1 },
        },
      ],
    }));
    await expect(applications(database)).resolves.toEqual(logged);
  }, 60_000);

  it("refuses a value rule that would duplicate a value of an already-unique field with KST_SHAPE_ROW_RULE_INVALID", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    const optional = entity("Task", {
      code: { ...S, optional: true, unique: true },
      state: { type: { kind: "enum", values: ["a", "b", "c"] }, optional: true, unique: true },
    });
    const target = entity("Task", {
      code: { ...S, unique: true },
      state: { type: { kind: "enum", values: ["a", "b"] }, optional: true, unique: true },
    });
    await project.step([optional]);
    await database.query(
      `insert into public.task (id,code,state) values ($1,'x','a'),($2,null,'c')`,
      [ID(1), ID(2)],
    );
    // Mapping c to a would duplicate a: that option is not offered, and is listed as duplicating.
    await expect(assess(database, project, [target])).resolves.toEqual([
      {
        id: "enum/Task/state/c",
        kind: "enum",
        entity: "Task",
        field: "state",
        value: "c",
        options: [
          { action: "map-value", to: "b", rows: 1 },
          { action: "delete-rows", rows: 1 },
        ],
        rows: 1,
        duplicating: [{ action: "map-value", to: "a" }],
      },
      {
        id: "not-null/Task/code",
        kind: "not-null",
        entity: "Task",
        field: "code",
        options: [
          { action: "set-value", input: "string", rows: 1 },
          { action: "delete-rows", rows: 1 },
        ],
        rows: 1,
      },
    ]);
    const before = await snapshot(database, ["task"]);
    for (const [misfit, rule] of [
      ["not-null/Task/code", { misfit: "not-null/Task/code", action: "set-value", value: "x" }],
      ["enum/Task/state/c", { misfit: "enum/Task/state/c", action: "map-value", to: "a" }],
    ] as const) {
      const others =
        misfit === "enum/Task/state/c"
          ? [{ misfit: "not-null/Task/code", action: "set-value", value: "y" }]
          : [{ misfit: "enum/Task/state/c", action: "map-value", to: "b" }];
      const confirmed = [rule, ...others].sort((left, right) =>
        left.misfit < right.misfit ? -1 : 1,
      );
      await expect(
        project.step([target], undefined, undefined, rules(...confirmed)),
      ).rejects.toMatchObject({
        code: "KST_SHAPE_ROW_RULE_INVALID",
        candidateDisposition: "transient",
        repair: { params: { reason: "creates-duplicates", misfit } },
      });
      await expect(snapshot(database, ["task"])).resolves.toEqual(before);
    }
    await project.step(
      [target],
      undefined,
      undefined,
      rules(
        { misfit: "enum/Task/state/c", action: "map-value", to: "b" },
        { misfit: "not-null/Task/code", action: "set-value", value: "y" },
      ),
    );
    await expect(
      database.query(`select id,code,state from public.task order by id`),
    ).resolves.toEqual([
      { id: ID(1), code: "x", state: "a" },
      { id: ID(2), code: "y", state: "b" },
    ]);
  }, 60_000);

  it("groups NULLs with a date default under a new unique and keeps the lowest id", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    const day = Date.UTC(2026, 0, 2);
    await project.step([
      entity("Task", { title: S, due: { type: { kind: "date" }, optional: true } }),
    ]);
    await database.query(
      `insert into public.task (id,title,due) values ($1,'one',$4),($2,'two',null),($3,'three',$5)`,
      [
        ID(1),
        ID(2),
        ID(3),
        vehicle === "SQLite" ? day : new Date(day),
        vehicle === "SQLite" ? day + 1 : new Date(day + 1),
      ],
    );
    const target = entity("Task", {
      title: S,
      due: { type: { kind: "date" }, unique: true, default: day },
    });
    await expect(assess(database, project, [target])).resolves.toEqual([
      {
        id: "unique/Task/due",
        kind: "unique",
        entity: "Task",
        field: "due",
        options: [{ action: "keep-one", keep: "lowest-id", rows: 1 }],
        rows: 2,
      },
    ]);
    const before = await snapshot(database, ["task"]);
    await expect(project.step([target])).rejects.toMatchObject({
      code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
      repair: { params: { field: "due", constraint: "unique", rows: "2" } },
    });
    await expect(snapshot(database, ["task"])).resolves.toEqual(before);
    await project.step(
      [target],
      undefined,
      undefined,
      rules({ misfit: "unique/Task/due", action: "keep-one" }),
    );
    await expect(database.query(`select id from public.task order by id`)).resolves.toEqual([
      { id: ID(1) },
      { id: ID(3) },
    ]);
    await expect(applications(database)).resolves.toMatchObject([
      { changes: [{ misfit: "unique/Task/due", action: "keep-one", ids: [ID(2)] }] },
    ]);
  }, 60_000);

  // Sweep17 terra bike: a create-stamped date added to a collection with a record saved silently,
  // and the record stayed out of every date window. A stamp rule fills no existing record, so the
  // assessment counts the records each rule the transition adds leaves without a date.
  it("counts the records each stamp rule a transition adds leaves without a date", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    const day = Date.UTC(2026, 0, 2);
    const date = { type: { kind: "date" }, optional: true } as const;
    const status = states("open", "done");
    const flag = { type: { kind: "boolean" }, optional: true } as const;
    const base = { title: S, status, flag, closedAt: date };
    const used = entity("Todo", { ...base, usedAt: { ...date, stampWhen: "create" } });
    await project.step([entity("Todo", base)]);
    // No record, nothing to count.
    await expect(stampedOf(database, project, [used])).resolves.toBeUndefined();
    const yes = vehicle === "SQLite" ? 1 : true;
    await database.query(
      `insert into public.todo (id,title,status,flag,"closedAt") values ($1,'a','open',$4,null),($2,'b','done',null,null),($3,'c','done',null,$5)`,
      [ID(1), ID(2), ID(3), yes, vehicle === "SQLite" ? day : new Date(day)],
    );
    const target = entity("Todo", {
      ...base,
      // An existing date gains a rule: the records at its value without a date stay without one.
      closedAt: { ...date, stampWhen: { field: "status", value: "done" } },
      // New dates: every existing record, or those already at the rule's value.
      usedAt: { ...date, stampWhen: "create" },
      doneAt: { ...date, stampWhen: { field: "status", value: "done" } },
      flaggedAt: { ...date, stampWhen: { field: "flag", value: true } },
      // Over a field the collection did not hold, a rule matches no record.
      pinnedAt: { ...date, stampWhen: { field: "pinned", value: true } },
      pinned: flag,
    });
    await expect(stampedOf(database, project, [target])).resolves.toEqual([
      {
        entity: "Todo",
        field: "closedAt",
        when: { field: "status", value: "done" },
        existing: true,
        rows: 1,
      },
      {
        entity: "Todo",
        field: "doneAt",
        when: { field: "status", value: "done" },
        existing: false,
        rows: 2,
      },
      {
        entity: "Todo",
        field: "flaggedAt",
        when: { field: "flag", value: true },
        existing: false,
        rows: 1,
      },
      { entity: "Todo", field: "usedAt", when: "create", existing: false, rows: 3 },
    ]);
    // A rule the prior declarations already hold counts nothing.
    await project.step([target]);
    await expect(stampedOf(database, project, [target])).resolves.toBeUndefined();
  }, 60_000);

  it("deletes every row for a new required column without a value", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    await project.step([entity("Task", { title: S })]);
    await database.query(`insert into public.task (id,title) values ($1,'one'),($2,'two')`, [
      ID(1),
      ID(2),
    ]);
    const target = entity("Task", { title: S, rank: { type: { kind: "number" } } });
    await project.step(
      [target],
      undefined,
      undefined,
      rules({ misfit: "not-null/Task/rank", action: "delete-rows" }),
    );
    await expect(database.query(`select count(*)::int as n from public.task`)).resolves.toEqual([
      { n: 0 },
    ]);
    await expect(applications(database)).resolves.toMatchObject([
      { changes: [{ misfit: "not-null/Task/rank", action: "delete-rows", ids: [ID(1), ID(2)] }] },
    ]);
    await write(
      database,
      [target],
      [{ kind: "insert", entity: "Task", rowId: ID(3), values: { title: "three", rank: 1 } }],
    );
  }, 60_000);

  it("does not offer a delete a reference of a retained entity blocks", async () => {
    const database = await openDatabase();
    const project = createProject(database);
    const company = (status: FieldSpec) => entity("Company", { name: S, status });
    const note = entity("Note", { company: { type: { kind: "reference", entity: "Company" } } });
    await project.step([company(states("a", "b")), note]);
    await database.query(`insert into public.company (id,name,status) values ($1,'acme','b')`, [
      ID(1),
    ]);
    await database.query(`insert into public.note (id,company) values ($1,$2)`, [ID(2), ID(1)]);
    // Note is removed and retained with its rows and reference.
    await project.step([company(states("a", "b"))]);
    await expect(assess(database, project, [company(states("a"))])).resolves.toEqual([
      {
        id: "enum/Company/status/b",
        kind: "enum",
        entity: "Company",
        field: "status",
        value: "b",
        options: [{ action: "map-value", to: "a", rows: 1 }],
        rows: 1,
        blockedBy: [{ entity: "Note", field: "company", rows: 1 }],
      },
    ]);
    const before = await snapshot(database, ["company", "note"]);
    await expect(
      project.step(
        [company(states("a"))],
        undefined,
        undefined,
        rules({
          misfit: "enum/Company/status/b",
          action: "delete-rows",
        }),
      ),
    ).rejects.toMatchObject({
      code: "KST_SHAPE_ROW_RULE_INVALID",
      repair: {
        params: {
          reason: "delete-blocked",
          blockedBy: [{ entity: "Note", field: "company", rows: 1 }],
        },
      },
    });
    await expect(snapshot(database, ["company", "note"])).resolves.toEqual(before);
  }, 60_000);

  describe("a multiple enum", () => {
    const shares = (values: readonly string[], required = false): FieldSpec => ({
      type: { kind: "enum-set", values },
      ...(required ? {} : { optional: true }),
    });
    const task = (field: string, spec: FieldSpec) => entity("Task", { title: S, [field]: spec });
    /** Each row's set as stored, by id. */
    const sets = async (database: TestDatabase, field: string) =>
      (await database.query(`select id, "${field}" as v from public.task order by id`)).map(
        (row) => [row.id, readJson(row.v)],
      );
    const seed = async (
      database: TestDatabase,
      project: Project,
      declared: EntityStatement,
      rows: readonly (readonly string[] | null)[],
    ) => {
      await project.step([declared]);
      await write(
        database,
        [declared],
        rows.map((set, at) => ({
          kind: "insert" as const,
          entity: "Task",
          rowId: ID(at + 1),
          values: { title: `t${at + 1}`, shares: set },
        })),
      );
    };

    it("maps, drops or deletes a removed value its sets hold, in the target order, an emptied set NULL", async () => {
      const declared = task("shares", shares(["ana", "ben", "cy", "dev"]));
      const ROWS = [["ana", "ben"], ["ben"], ["ben", "dev"], ["dev"], null, ["cy"]];
      const run = async (field: string, chosen: readonly ShapeRowRule[]) => {
        const database = await openDatabase();
        const project = createProject(database);
        await seed(database, project, declared, ROWS);
        const target = task(field, shares(["dev", "ana"]));
        const renames =
          field === "shares"
            ? undefined
            : [{ kind: "field" as const, entity: "Task", from: "shares", to: field }];
        await expect(
          assessProjectShapeMisfits({
            port: database.port(),
            tenantId: "tenant-undo",
            readVersionEntities: project.readVersionEntities,
            target: [target],
            ...(renames === undefined ? {} : { renames }),
          }),
        ).resolves.toEqual([
          {
            id: `enum/Task/${field}/ben`,
            kind: "enum",
            entity: "Task",
            field,
            value: "ben",
            options: [
              { action: "map-value", to: "dev", rows: 3 },
              { action: "map-value", to: "ana", rows: 3 },
              { action: "remove-value", rows: 3 },
              { action: "delete-rows", rows: 3 },
            ],
            rows: 3,
          },
          {
            id: `enum/Task/${field}/cy`,
            kind: "enum",
            entity: "Task",
            field,
            value: "cy",
            options: [
              { action: "map-value", to: "dev", rows: 1 },
              { action: "map-value", to: "ana", rows: 1 },
              { action: "remove-value", rows: 1 },
              { action: "delete-rows", rows: 1 },
            ],
            rows: 1,
          },
        ]);
        await project.step([target], undefined, undefined, chosen, renames);
        return { database, project, target };
      };

      const mapped = await run(
        "shares",
        rules(
          { misfit: "enum/Task/shares/ben", action: "map-value", to: "dev" },
          { misfit: "enum/Task/shares/cy", action: "remove-value" },
        ),
      );
      await expect(sets(mapped.database, "shares")).resolves.toEqual([
        [ID(1), ["dev", "ana"]],
        [ID(2), ["dev"]],
        [ID(3), ["dev"]],
        [ID(4), ["dev"]],
        [ID(5), null],
        [ID(6), null],
      ]);
      await expect(applications(mapped.database)).resolves.toMatchObject([
        {
          changes: [
            { misfit: "enum/Task/shares/ben", action: "map-value", ids: [ID(1), ID(2), ID(3)] },
            { misfit: "enum/Task/shares/cy", action: "remove-value", ids: [ID(6)] },
          ],
        },
      ]);
      await expect(assess(mapped.database, mapped.project, [mapped.target])).resolves.toEqual([]);

      // Under a field rename, the misfits name the new field and the rules read the renamed column.
      const dropped = await run(
        "sharedBy",
        rules(
          { misfit: "enum/Task/sharedBy/ben", action: "remove-value" },
          { misfit: "enum/Task/sharedBy/cy", action: "delete-rows" },
        ),
      );
      await expect(sets(dropped.database, "sharedBy")).resolves.toEqual([
        [ID(1), ["ana"]],
        [ID(2), null],
        [ID(3), ["dev"]],
        [ID(4), ["dev"]],
        [ID(5), null],
      ]);
      await expect(applications(dropped.database)).resolves.toMatchObject([
        {
          changes: [
            {
              misfit: "enum/Task/sharedBy/ben",
              action: "remove-value",
              ids: [ID(1), ID(2), ID(3)],
            },
            { misfit: "enum/Task/sharedBy/cy", action: "delete-rows", ids: [ID(6)] },
          ],
        },
      ]);
    }, 90_000);

    it("omits remove-value from a required set it would empty, and refuses a save that empties one", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      await seed(database, project, task("shares", shares(["ana", "ben"], true)), [
        ["ana", "ben"],
        ["ben"],
      ]);
      const target = task("shares", shares(["ana"], true));
      await expect(assess(database, project, [target])).resolves.toEqual([
        {
          id: "enum/Task/shares/ben",
          kind: "enum",
          entity: "Task",
          field: "shares",
          value: "ben",
          options: [
            { action: "map-value", to: "ana", rows: 2 },
            { action: "delete-rows", rows: 2 },
          ],
          rows: 2,
          emptying: 1,
        },
      ]);
      const before = await snapshot(database, ["task"]);
      await expect(
        project.step(
          [target],
          undefined,
          undefined,
          rules({ misfit: "enum/Task/shares/ben", action: "remove-value" }),
        ),
      ).rejects.toMatchObject({ code: "KST_EXISTING_ROWS_VIOLATE_SHAPE" });
      await expect(snapshot(database, ["task"])).resolves.toEqual(before);
      await project.step(
        [target],
        undefined,
        undefined,
        rules({ misfit: "enum/Task/shares/ben", action: "map-value", to: "ana" }),
      );
      await expect(sets(database, "shares")).resolves.toEqual([
        [ID(1), ["ana"]],
        [ID(2), ["ana"]],
      ]);
    }, 60_000);

    it("sets a typed set, in value order, into the NULLs of one made required", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      await seed(database, project, task("shares", shares(["ana", "ben"])), [["ben"], null]);
      const target = task("shares", shares(["ana", "ben"], true));
      await expect(assess(database, project, [target])).resolves.toEqual([
        {
          id: "not-null/Task/shares",
          kind: "not-null",
          entity: "Task",
          field: "shares",
          options: [
            { action: "set-value", input: "values", values: ["ana", "ben"], rows: 1 },
            { action: "delete-rows", rows: 1 },
          ],
          rows: 1,
        },
      ]);
      await project.step(
        [target],
        undefined,
        undefined,
        rules({ misfit: "not-null/Task/shares", action: "set-value", value: ["ben", "ana"] }),
      );
      await expect(sets(database, "shares")).resolves.toEqual([
        [ID(1), ["ben"]],
        [ID(2), ["ana", "ben"]],
      ]);
    }, 60_000);
  });
});

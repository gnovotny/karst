/**
 * Declared renames of shape transitions: activation renames
 * tables and columns with their values before anything else, carries the
 * registry history and storage refs to the new names, and stores the renames
 * with the occurrence. Every case runs on PostgreSQL, PGlite and SQLite through
 * `runProductionProjectShapeLifecycle`, then restarts and replays exactly.
 */
import type { EntityStatement, FieldSpec } from "@karst/nf-core";
import { blobGuardFunctionName, projectShape, type ShapeRename } from "@karst/db/shape";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { assessProjectShapeMisfits, ownShapeRowRules } from "../src/shape-activation.js";
import { createShapeDatabaseCleanupBinding } from "../src/shape-database.js";
import { STORAGE_DDL } from "../src/storage/index.js";
import {
  createProject,
  entity,
  ID,
  imageBinder,
  openVehicle,
  S,
  snapshot,
  write,
  type TestDatabase,
  type Vehicle,
} from "./fixtures/shape-undo-project.js";

type Project = ReturnType<typeof createProject>;
const field = (entityName: string, from: string, to: string): ShapeRename => ({
  kind: "field",
  entity: entityName,
  from,
  to,
});
const ref = (target: string): FieldSpec => ({ type: { kind: "reference", entity: target } });

describe.each(["PostgreSQL", "PGlite", "SQLite"] as const)(
  "%s shape renames",
  (vehicle: Vehicle) => {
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
    /** A cold restart replays the last occurrence exactly and changes nothing. */
    const restartAndReplay = async (
      database: TestDatabase,
      project: Project,
      tables: readonly string[],
    ) => {
      await database.restart();
      const before = await snapshot(database, tables);
      await project.replay();
      await expect(snapshot(database, tables)).resolves.toEqual(before);
    };
    const blob: FieldSpec = { type: { kind: "blob" }, optional: true };
    const STORED = `sha256-${"f".repeat(64)}`;
    /** The storage ledger with one pending object `STORED` an insert can attach. */
    const storage = async (database: TestDatabase) => {
      await database.exec(STORAGE_DDL);
      await database.query(
        `insert into karst.storage_object
      (hash,"sizeBytes","contentType","uploaderPrincipal",state,"createdAt")
      values ($1,1,'application/octet-stream','owner','pending','2026-01-01T00:00:00.000Z')`,
        [STORED],
      );
      await database.query(
        `insert into karst.storage_pending (principal,"pendingBytes") values ('owner',1)`,
      );
    };
    /** SQLite has no blob guards. */
    const guards = async (database: TestDatabase) =>
      vehicle === "SQLite"
        ? []
        : (
            await database.query(
              `select proname from pg_proc where proname like '__karst_blob_guard_%' order by proname`,
            )
          ).map((row) => row.proname);
    const guardOf = (name: string) => (vehicle === "SQLite" ? [] : [blobGuardFunctionName(name)]);
    /** A read through the image of `entities`, as an old image still serving does. */
    const imageRead = (
      database: TestDatabase,
      entities: readonly EntityStatement[],
      name: string,
      id: string,
    ) =>
      database
        .port()
        .transaction(async (session) =>
          (await imageBinder(entities).bind(session)).selectEntityById(name, id),
        );
    const columns = async (database: TestDatabase, table: string) =>
      (
        await database.query(
          vehicle === "SQLite"
            ? `select name as column_name from pragma_table_xinfo($1) order by name`
            : `select column_name from information_schema.columns where table_schema='public' and table_name=$1 order by column_name`,
          [table],
        )
      ).map((row) => row.column_name);

    it("renames a field, undoes the rename back and redoes it with the values", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const titled = entity("Todo", { title: S });
      const named = entity("Todo", { name: S });
      await project.step([titled]);
      await write(
        database,
        [titled],
        [{ kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } }],
      );
      await project.step([named], undefined, undefined, undefined, [
        field("Todo", "title", "name"),
      ]);
      await expect(columns(database, "todo")).resolves.toEqual(["id", "name"]);
      await write(
        database,
        [named],
        [{ kind: "insert", entity: "Todo", rowId: ID(2), values: { name: "two" } }],
      );
      await expect(
        database.query(`select "renames" from karst.version_activations where "moduleId"=$1`, [
          project.last().moduleId,
        ]),
      ).resolves.toEqual([
        {
          // SQLite stores JSON as text.
          renames:
            vehicle === "SQLite"
              ? JSON.stringify([field("Todo", "title", "name")])
              : [field("Todo", "title", "name")],
        },
      ]);
      await restartAndReplay(database, project, ["todo"]);
      // The same occurrence under other renames is no retry.
      await expect(
        project.replay(({ renames: _renames, ...input }) => input),
      ).rejects.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { reason: "conflicting-version-activation-renames" } },
      });

      await project.restore(0, undefined, [field("Todo", "name", "title")]);
      await expect(
        database.query(`select id, title from public.todo order by id`),
      ).resolves.toEqual([
        { id: ID(1), title: "one" },
        { id: ID(2), title: "two" },
      ]);
      await expect(
        database.query(`select entity, field from karst.retained_storage`),
      ).resolves.toEqual([]);
      await restartAndReplay(database, project, ["todo"]);

      await project.restore(1, undefined, [field("Todo", "title", "name")]);
      await expect(database.query(`select id, name from public.todo order by id`)).resolves.toEqual(
        [
          { id: ID(1), name: "one" },
          { id: ID(2), name: "two" },
        ],
      );
      await restartAndReplay(database, project, ["todo"]);
    }, 120_000);

    it("undoes a chain a to b to c in one step with the composed rename c to a", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const todo = (name: string) => entity("Todo", { [name]: S });
      await project.step([todo("a")]);
      await write(
        database,
        [todo("a")],
        [{ kind: "insert", entity: "Todo", rowId: ID(1), values: { a: "kept" } }],
      );
      await project.step([todo("b")], undefined, undefined, undefined, [field("Todo", "a", "b")]);
      await project.step([todo("c")], undefined, undefined, undefined, [field("Todo", "b", "c")]);
      await project.restore(0, undefined, [field("Todo", "c", "a")]);
      await expect(database.query(`select id, a from public.todo`)).resolves.toEqual([
        { id: ID(1), a: "kept" },
      ]);
      await expect(columns(database, "todo")).resolves.toEqual(["a", "id"]);
      await restartAndReplay(database, project, ["todo"]);
    }, 120_000);

    it("renames a retained field onto a new name and rebinds its values", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const full = entity("Task", {
        title: S,
        done: { type: { kind: "boolean" }, optional: true },
      });
      const removed = entity("Task", { done: { type: { kind: "boolean" }, optional: true } });
      const target = entity("Task", {
        done: { type: { kind: "boolean" }, optional: true },
        heading: S,
      });
      await project.step([full]);
      await write(
        database,
        [full],
        [{ kind: "insert", entity: "Task", rowId: ID(1), values: { title: "one" } }],
      );
      await project.step([removed]);
      await expect(
        database.query(`select entity, field from karst.retained_storage`),
      ).resolves.toEqual([{ entity: "Task", field: "title" }]);
      await project.step([target], undefined, undefined, undefined, [
        field("Task", "title", "heading"),
      ]);
      await expect(database.query(`select id, heading from public.task`)).resolves.toEqual([
        { id: ID(1), heading: "one" },
      ]);
      await expect(
        database.query(`select entity, field from karst.retained_storage`),
      ).resolves.toEqual([]);
      await restartAndReplay(database, project, ["task"]);
    }, 120_000);

    it("renames an entity that another references, with its rows, references and blob refs, then undoes and redoes it", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const hash = `sha256-${"e".repeat(64)}`;
      const declarations = (name: string, blob: string): EntityStatement[] => [
        entity(name, { title: S, [blob]: { type: { kind: "blob" }, optional: true } }),
        entity("Comment", { body: S, todo: ref(name) }),
      ];
      const todo = declarations("Todo", "cover");
      const task = declarations("Task", "image");
      await project.step(todo);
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
      await write(database, todo, [
        {
          kind: "insert",
          entity: "Todo",
          rowId: ID(1),
          values: { title: "one", cover: { ref: hash } },
        },
        { kind: "insert", entity: "Comment", rowId: ID(2), values: { body: "hi", todo: ID(1) } },
      ]);
      const forward = [
        { kind: "entity", from: "Todo", to: "Task" },
        field("Task", "cover", "image"),
      ] as const;
      await project.step(task, undefined, undefined, undefined, forward);
      await expect(
        database.query(`select id, title, image->>'ref' as ref from public.task`),
      ).resolves.toEqual([{ id: ID(1), title: "one", ref: hash }]);
      await expect(
        database.query(`select to_regclass('public.todo') as relation`),
      ).resolves.toEqual([{ relation: null }]);
      // PostgreSQL 18 names a NOT NULL constraint after its table and column; it follows the rename.
      // PostgreSQL 16 records none.
      if (vehicle !== "SQLite") {
        const notNull = await database.query(
          `select conname from pg_constraint where conrelid = 'public.task'::regclass and contype = 'n' order by conname`,
        );
        expect(notNull.map((row) => row.conname)).toEqual(
          vehicle === "PGlite" || notNull.length > 0 ? ["task_id_not_null"] : [],
        );
      }
      await expect(database.query(`select entity, field from karst.storage_ref`)).resolves.toEqual([
        { entity: "Task", field: "image" },
      ]);
      // The blob guard is installed again under the new names: a raw write of the column refuses.
      if (vehicle !== "SQLite") {
        await expect(
          database.query(`update public.task set image = null where id = $1`, [ID(1)]),
        ).rejects.toThrow();
      }
      await expect(
        database.query(`select distinct entity from karst.shape_registry order by entity`),
      ).resolves.toEqual([{ entity: "Comment" }, { entity: "Task" }]);
      // The reference still holds, under the new table.
      await expect(
        write(database, task, [
          { kind: "insert", entity: "Comment", rowId: ID(3), values: { body: "x", todo: ID(9) } },
        ]),
      ).rejects.toMatchObject({ code: "KST_REFERENCE_CONSTRAINT_VIOLATED" });
      await write(database, task, [
        { kind: "insert", entity: "Task", rowId: ID(4), values: { title: "two" } },
        { kind: "insert", entity: "Comment", rowId: ID(5), values: { body: "yo", todo: ID(4) } },
      ]);
      await restartAndReplay(database, project, ["task", "comment"]);

      await project.restore(0, undefined, [
        { kind: "entity", from: "Task", to: "Todo" },
        field("Todo", "image", "cover"),
      ]);
      await expect(
        database.query(`select id, title, cover->>'ref' as ref from public.todo order by id`),
      ).resolves.toEqual([
        { id: ID(1), title: "one", ref: hash },
        { id: ID(4), title: "two", ref: null },
      ]);
      await expect(
        database.query(`select id, todo from public.comment order by id`),
      ).resolves.toEqual([
        { id: ID(2), todo: ID(1) },
        { id: ID(5), todo: ID(4) },
      ]);
      await expect(database.query(`select entity, field from karst.storage_ref`)).resolves.toEqual([
        { entity: "Todo", field: "cover" },
      ]);
      await restartAndReplay(database, project, ["todo", "comment"]);

      await project.restore(1, undefined, forward);
      await expect(database.query(`select count(*)::int as n from public.task`)).resolves.toEqual([
        { n: 2 },
      ]);
      // The blob guard is the renamed entity's: deleting the row releases its ref.
      await write(database, task, [
        { kind: "delete", entity: "Comment", rowId: ID(2), values: {} },
        { kind: "delete", entity: "Task", rowId: ID(1), values: {} },
      ]);
      await expect(database.query(`select hash from karst.storage_ref`)).resolves.toEqual([]);
      await restartAndReplay(database, project, ["task", "comment"]);
    }, 180_000);

    it("refuses a write from an image that still names the renamed entity with KST_SHAPE_CHANGED_DURING_WRITE", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const todo = [entity("Todo", { title: S })];
      await project.step(todo);
      await project.step([entity("Task", { title: S })], undefined, undefined, undefined, [
        { kind: "entity", from: "Todo", to: "Task" },
      ]);
      await expect(
        write(database, todo, [
          { kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "stale" } },
        ]),
      ).rejects.toMatchObject({
        code: "KST_SHAPE_CHANGED_DURING_WRITE",
        repair: { params: { entity: "Todo" } },
      });
      await expect(database.query(`select count(*)::int as n from public.task`)).resolves.toEqual([
        { n: 0 },
      ]);
    }, 120_000);

    it("treats a remove plus add without a rename as unrelated fields", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const titled = entity("Todo", { title: S });
      await project.step([titled]);
      await write(
        database,
        [titled],
        [{ kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } }],
      );
      await project.step([entity("Todo", { name: { ...S, optional: true } })]);
      await expect(database.query(`select id, title, name from public.todo`)).resolves.toEqual([
        { id: ID(1), title: "one", name: null },
      ]);
      await expect(
        database.query(`select entity, field from karst.retained_storage`),
      ).resolves.toEqual([{ entity: "Todo", field: "title" }]);
    }, 120_000);

    it("assesses misfits under renames in the renamed columns, then applies the rule to them", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const optional = entity("Todo", { title: { ...S, optional: true } });
      const target = entity("Task", { name: S });
      const renames = [
        { kind: "entity", from: "Todo", to: "Task" },
        field("Task", "title", "name"),
      ] as const;
      await project.step([optional]);
      await write(
        database,
        [optional],
        [
          { kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } },
          { kind: "insert", entity: "Todo", rowId: ID(2), values: {} },
        ],
      );
      await expect(
        assessProjectShapeMisfits({
          port: database.port(),
          tenantId: "tenant-undo",
          readVersionEntities: project.readVersionEntities,
          target: [target],
          renames,
        }),
      ).resolves.toEqual([
        {
          id: "not-null/Task/name",
          kind: "not-null",
          entity: "Task",
          field: "name",
          options: [
            { action: "set-value", input: "string", rows: 1 },
            { action: "delete-rows", rows: 1 },
          ],
          rows: 1,
        },
      ]);
      await expect(
        project.step([target], undefined, undefined, undefined, renames),
      ).rejects.toMatchObject({ code: "KST_EXISTING_ROWS_VIOLATE_SHAPE" });
      await project.step(
        [target],
        undefined,
        undefined,
        [{ misfit: "not-null/Task/name", action: "set-value", value: "untitled" }],
        renames,
      );
      await expect(database.query(`select id, name from public.task order by id`)).resolves.toEqual(
        [
          { id: ID(1), name: "one" },
          { id: ID(2), name: "untitled" },
        ],
      );
      await restartAndReplay(database, project, ["task"]);
    }, 120_000);

    it("refuses malformed or ill-fitting renames with KST_SHAPE_RENAMES_INVALID and changes nothing", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const titled = entity("Todo", { title: S });
      await project.step([titled]);
      await write(
        database,
        [titled],
        [{ kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } }],
      );
      const before = await snapshot(database, ["todo"]);
      await expect(
        project.step([entity("Todo", { name: S })], undefined, undefined, undefined, [
          { kind: "field", entity: "Todo", from: "title" } as unknown as ShapeRename,
        ]),
      ).rejects.toMatchObject({
        code: "KST_SHAPE_RENAMES_INVALID",
        repair: { params: { reason: "malformed" } },
      });
      await expect(
        project.step([entity("Todo", { name: S })], undefined, undefined, undefined, [
          field("Todo", "title", "label"),
        ]),
      ).rejects.toMatchObject({
        code: "KST_SHAPE_RENAMES_INVALID",
        repair: { params: { reason: "missing-to" } },
      });
      await expect(snapshot(database, ["todo"])).resolves.toEqual(before);
    }, 120_000);

    it("redoes a rename after an undo gained a successor, with the composed rename", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const titled = entity("Todo", { title: S });
      await project.step([titled]);
      await write(
        database,
        [titled],
        [{ kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } }],
      );
      await project.step([entity("Todo", { name: S })], undefined, undefined, undefined, [
        field("Todo", "title", "name"),
      ]);
      await project.restore(0, undefined, [field("Todo", "name", "title")]);
      const noted = entity("Todo", { title: S, note: { ...S, optional: true } });
      await project.step([noted]);
      await write(
        database,
        [noted],
        [{ kind: "insert", entity: "Todo", rowId: ID(2), values: { title: "two", note: "n" } }],
      );
      // Redo r2's shape: its rename composes over the successor, which keeps note retained.
      await project.restore(1, undefined, [field("Todo", "title", "name")]);
      await expect(
        database.query(`select id, name, note from public.todo order by id`),
      ).resolves.toEqual([
        { id: ID(1), name: "one", note: null },
        { id: ID(2), name: "two", note: "n" },
      ]);
      await expect(
        database.query(`select entity, field from karst.retained_storage`),
      ).resolves.toEqual([{ entity: "Todo", field: "note" }]);
      await restartAndReplay(database, project, ["todo"]);
    }, 120_000);

    it("renames an entity with its retained fields, which rebind under the new name", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const full = entity("Todo", { title: S, note: { ...S, optional: true } });
      await project.step([full]);
      await write(
        database,
        [full],
        [{ kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one", note: "kept" } }],
      );
      await project.step([entity("Todo", { title: S })]);
      await project.step([entity("Task", { title: S })], undefined, undefined, undefined, [
        { kind: "entity", from: "Todo", to: "Task" },
      ]);
      await expect(
        database.query(`select entity, field from karst.retained_storage`),
      ).resolves.toEqual([{ entity: "Task", field: "note" }]);
      await restartAndReplay(database, project, ["task"]);
      await project.step([entity("Task", { title: S, note: { ...S, optional: true } })]);
      await expect(database.query(`select id, title, note from public.task`)).resolves.toEqual([
        { id: ID(1), title: "one", note: "kept" },
      ]);
      await expect(
        database.query(`select entity, field from karst.retained_storage`),
      ).resolves.toEqual([]);
    }, 120_000);

    it("renames an entity in letter case only: its registry history and blob guard follow the name", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const lower = [entity("Todo", { title: S, cover: blob })];
      const upper = [entity("TODO", { title: S, cover: blob })];
      await project.step(lower);
      await storage(database);
      await write(database, lower, [
        {
          kind: "insert",
          entity: "Todo",
          rowId: ID(1),
          values: { title: "one", cover: { ref: STORED } },
        },
      ]);
      await expect(guards(database)).resolves.toEqual(guardOf("Todo"));
      await project.step(upper, undefined, undefined, undefined, [
        { kind: "entity", from: "Todo", to: "TODO" },
      ]);
      await expect(
        database.query(`select distinct entity from karst.shape_registry`),
      ).resolves.toEqual([{ entity: "TODO" }]);
      await expect(database.query(`select entity, field from karst.storage_ref`)).resolves.toEqual([
        { entity: "TODO", field: "cover" },
      ]);
      await expect(guards(database)).resolves.toEqual(guardOf("TODO"));
      if (vehicle !== "SQLite") {
        await expect(
          database.query(`update public.todo set cover = null where id = $1`, [ID(1)]),
        ).rejects.toThrow();
      }
      await expect(
        write(database, lower, [
          { kind: "update", entity: "Todo", rowId: ID(1), values: { title: "stale" } },
        ]),
      ).rejects.toMatchObject({ code: "KST_SHAPE_CHANGED_DURING_WRITE" });
      await write(database, upper, [
        { kind: "update", entity: "TODO", rowId: ID(1), values: { title: "uno" } },
      ]);
      await restartAndReplay(database, project, ["todo"]);
    }, 120_000);

    it("leaves tables, registry, storage refs and guards unchanged when a row check refuses after the table renames", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const todo = [entity("Todo", { title: { ...S, optional: true }, cover: blob })];
      await project.step(todo);
      await storage(database);
      await write(database, todo, [
        { kind: "insert", entity: "Todo", rowId: ID(1), values: { cover: { ref: STORED } } },
      ]);
      const before = await snapshot(database, ["todo", "task"]);
      const refs = await database.query(
        `select entity, "rowId", field, hash from karst.storage_ref`,
      );
      const guarded = await guards(database);
      await expect(
        project.step([entity("Task", { name: S, image: blob })], undefined, undefined, undefined, [
          { kind: "entity", from: "Todo", to: "Task" },
          field("Task", "cover", "image"),
          field("Task", "title", "name"),
        ]),
      ).rejects.toMatchObject({ code: "KST_EXISTING_ROWS_VIOLATE_SHAPE" });
      await expect(snapshot(database, ["todo", "task"])).resolves.toEqual(before);
      await expect(
        database.query(`select entity, "rowId", field, hash from karst.storage_ref`),
      ).resolves.toEqual(refs);
      await expect(guards(database)).resolves.toEqual(guarded);
    }, 120_000);

    it("refuses an old image's read of a renamed table or column with KST_SHAPE_CHANGED_DURING_WRITE", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const todo = [entity("Todo", { title: S })];
      await project.step(todo);
      await write(database, todo, [
        { kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } },
      ]);
      await expect(imageRead(database, todo, "Todo", ID(1))).resolves.toMatchObject({
        title: "one",
      });
      const named = [entity("Todo", { name: S })];
      await project.step(named, undefined, undefined, undefined, [field("Todo", "title", "name")]);
      await expect(imageRead(database, todo, "Todo", ID(1))).rejects.toMatchObject({
        code: "KST_SHAPE_CHANGED_DURING_WRITE",
        repair: { id: "retry-after", params: { reason: "shape-superseded", entity: "Todo" } },
      });
      await project.step([entity("Task", { name: S })], undefined, undefined, undefined, [
        { kind: "entity", from: "Todo", to: "Task" },
      ]);
      await expect(imageRead(database, named, "Todo", ID(1))).rejects.toMatchObject({
        code: "KST_SHAPE_CHANGED_DURING_WRITE",
      });
      await expect(
        imageRead(database, [entity("Task", { name: S })], "Task", ID(1)),
      ).resolves.toMatchObject({ name: "one" });
    }, 120_000);

    it("refuses a guarded update whose guard reads a superseded related table with KST_SHAPE_CHANGED_DURING_WRITE", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const withOwner = (owner: EntityStatement): readonly EntityStatement[] => [
        owner,
        {
          ...entity("Todo", { title: S, ownerId: { ...ref("Owner"), optional: true } }),
          relations: {
            owner: {
              kind: "relationship",
              target: "Owner",
              sourceField: "ownerId",
              targetField: "id",
              required: false,
              unique: false,
            },
          },
        },
      ];
      const old = withOwner(entity("Owner", { name: S }));
      await project.step(old);
      await write(database, old, [
        { kind: "insert", entity: "Owner", rowId: ID(1), values: { name: "Ada" } },
        { kind: "insert", entity: "Todo", rowId: ID(2), values: { title: "one", ownerId: ID(1) } },
      ]);
      const guarded = {
        kind: "update",
        entity: "Todo",
        rowId: ID(2),
        values: { title: "two" },
        guard: { owner: { name: { equals: "Ada" } } },
      } as const;
      await write(database, old, [guarded]);
      await project.step(
        withOwner(entity("Owner", { label: S })),
        undefined,
        undefined,
        undefined,
        [field("Owner", "name", "label")],
      );
      // Only the related table moved: the written table's own shape is current in this image's roster.
      await expect(write(database, old, [guarded])).rejects.toMatchObject({
        code: "KST_SHAPE_CHANGED_DURING_WRITE",
        repair: { id: "retry-after", params: { reason: "shape-superseded", entity: "Owner" } },
      });
      await expect(database.query(`select title from public.todo`)).resolves.toEqual([
        { title: "two" },
      ]);
    }, 120_000);

    it("reads an undefined column in a guarded update as a superseded image, as a select does", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const entities = [entity("Todo", { title: S, note: { ...S, optional: true } })];
      await project.step(entities);
      await write(database, entities, [
        { kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } },
      ]);
      await database.exec(`alter table public.todo rename column note to memo`);
      await expect(
        write(database, entities, [
          {
            kind: "update",
            entity: "Todo",
            rowId: ID(1),
            values: { title: "two" },
            guard: { note: { exists: false } },
          },
        ]),
      ).rejects.toMatchObject(
        // SQLite's errcode 1 says nothing more, so it reads the registry, which no activation moved.
        vehicle === "SQLite"
          ? { code: "KST_DATABASE_EXECUTION_FAILED" }
          : {
              code: "KST_SHAPE_CHANGED_DURING_WRITE",
              repair: { params: { reason: "shape-superseded" } },
            },
      );
    }, 120_000);

    it("refuses an old image's increment of a renamed column with KST_SHAPE_CHANGED_DURING_WRITE", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const stock = { type: { kind: "number" }, optional: true } as const;
      const old = [entity("Counter", { stock })];
      await project.step(old);
      await write(database, old, [
        { kind: "insert", entity: "Counter", rowId: ID(1), values: { stock: 1 } },
      ]);
      const increment = {
        kind: "update",
        entity: "Counter",
        rowId: ID(1),
        values: {},
        increments: { stock: 1 },
      } as const;
      await write(database, old, [increment]);
      await project.step([entity("Counter", { units: stock })], undefined, undefined, undefined, [
        field("Counter", "stock", "units"),
      ]);
      await expect(write(database, old, [increment])).rejects.toMatchObject({
        code: "KST_SHAPE_CHANGED_DURING_WRITE",
      });
      await expect(database.query(`select units from public.counter`)).resolves.toEqual([
        { units: 2 },
      ]);
    }, 120_000);

    it("moves a pending delete-removed mark with its retained field through an entity rename; a rebinding rename clears it", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const optional = { ...S, optional: true } as const;
      const full = entity("Todo", { title: S, note: optional, memo: optional });
      await project.step([full]);
      await write(
        database,
        [full],
        [
          {
            kind: "insert",
            entity: "Todo",
            rowId: ID(1),
            values: { title: "one", note: "gone", memo: "kept" },
          },
        ],
      );
      // The person confirmed deleting both removed columns; the drops wait for the drain.
      await project.step(
        [entity("Todo", { title: S })],
        undefined,
        undefined,
        ownShapeRowRules([
          { misfit: "removed-data/Todo/memo", action: "delete-removed" },
          { misfit: "removed-data/Todo/note", action: "delete-removed" },
        ]),
      );
      const renamed = [entity("Task", { title: S })];
      const renames = [{ kind: "entity", from: "Todo", to: "Task" }] as const;
      // The retained fields move with the entity: nothing is newly removed, so nothing is asked.
      await expect(
        assessProjectShapeMisfits({
          port: database.port(),
          tenantId: "tenant-undo",
          readVersionEntities: project.readVersionEntities,
          target: renamed,
          renames,
          removedData: "delete",
        }),
      ).resolves.toEqual([]);
      await project.step(renamed, undefined, undefined, undefined, renames);
      const marks = () =>
        database.query(`select entity, field, "drop" from karst.retained_storage order by field`);
      await expect(marks()).resolves.toEqual([
        { entity: "Task", field: "memo", drop: "after-drain" },
        { entity: "Task", field: "note", drop: "after-drain" },
      ]);
      await restartAndReplay(database, project, ["task"]);
      // Renaming the retained memo onto a declared field rebinds it: its row and mark go, its values stay.
      const rebound = entity("Task", { title: S, text: optional });
      await project.step([rebound], undefined, undefined, undefined, [
        field("Task", "memo", "text"),
      ]);
      await expect(marks()).resolves.toEqual([
        { entity: "Task", field: "note", drop: "after-drain" },
      ]);
      const cleanup = createShapeDatabaseCleanupBinding(database.port(), projectShape([rebound]));
      await expect(cleanup.dropRemoved("retain")).resolves.toEqual({
        entities: [],
        columns: [{ entity: "Task", field: "note" }],
        kept: [],
      });
      await expect(columns(database, "task")).resolves.toEqual(["id", "text", "title"]);
      await expect(database.query(`select id, title, text from public.task`)).resolves.toEqual([
        { id: ID(1), title: "one", text: "kept" },
      ]);
    }, 120_000);

    it("names a renamed entity's retained reference as the blocker of deleting a removed entity", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const company = entity("Company", { name: S });
      const linked = entity("Todo", { title: S, company: { ...ref("Company"), optional: true } });
      await project.step([company, linked]);
      await write(
        database,
        [company, linked],
        [
          { kind: "insert", entity: "Company", rowId: ID(1), values: { name: "acme" } },
          {
            kind: "insert",
            entity: "Todo",
            rowId: ID(2),
            values: { title: "one", company: ID(1) },
          },
        ],
      );
      await project.step([company, entity("Todo", { title: S })]);
      // Todo.company stays retained under the new name Task and still names the company row.
      await expect(
        assessProjectShapeMisfits({
          port: database.port(),
          tenantId: "tenant-undo",
          readVersionEntities: project.readVersionEntities,
          target: [entity("Task", { title: S })],
          renames: [{ kind: "entity", from: "Todo", to: "Task" }],
          removedData: "delete",
        }),
      ).resolves.toEqual([
        {
          id: "removed-data/Company/",
          kind: "removed-data",
          entity: "Company",
          field: "",
          rows: 1,
          options: [],
          blockedBy: [{ entity: "Task", field: "company", rows: 1 }],
        },
      ]);
    }, 120_000);
  },
);

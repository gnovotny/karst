/**
 * Synchronous shape transitions on the production lifecycle:
 * row checks, retained fields across undo and redo, atomic multi-entity
 * transitions, column cleanup, retained blob columns, and the after-drain drop
 * of removed data. Every case runs on
 * PostgreSQL, PGlite and SQLite through `runProductionProjectShapeLifecycle`.
 */
import type { EntityStatement } from "@karst/nf-core";
import { projectShape } from "@karst/db/shape";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import type { DatabaseSession } from "../src/database-port.js";
import { createApplicationPhysicalDatabaseBinder } from "../src/physical-database.js";
import { assessProjectShapeMisfits, ownShapeRowRules } from "../src/shape-activation.js";
import { createShapeDatabaseCleanupBinding } from "../src/shape-database.js";
import { LEDGER_SQL, STORAGE_DDL } from "../src/storage/index.js";
import {
  createProject,
  entity,
  ID,
  imageWriter,
  openVehicle,
  S,
  snapshot,
  write,
  type TestDatabase,
  type Vehicle,
} from "./fixtures/shape-undo-project.js";
import { openPostgresTestDatabase } from "./fixtures/postgres-test-database.js";
import type { ReleaseImageId } from "@karst/atlas";
import { createPreviewDatabaseBinding } from "../src/preview-database-binding.js";
import { PROJECT_CHANGE_JOURNAL_ID } from "../src/query-snapshot-producer.js";
describe.each(["PostgreSQL", "PGlite", "SQLite"] as const)(
  "%s synchronous shape transitions",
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

    it("makes a field required when no row is NULL and refuses with KST_EXISTING_ROWS_VIOLATE_SHAPE when one is", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const optional = entity("Task", { title: { ...S, optional: true } });
      const required = entity("Task", { title: S });
      await project.step([optional]);
      await database.exec(STORAGE_DDL);
      await write(
        database,
        [optional],
        [{ kind: "insert", entity: "Task", rowId: ID(1), values: { title: "one" } }],
      );
      await project.step([required]);
      await write(
        database,
        [required],
        [{ kind: "insert", entity: "Task", rowId: ID(2), values: { title: "two" } }],
      );
      await expect(database.query(`select title from public.task order by id`)).resolves.toEqual([
        { title: "one" },
        { title: "two" },
      ]);

      const looser = entity("Task", {
        title: { ...S, optional: true },
        note: { ...S, optional: true },
      });
      await project.step([looser]);
      await database.query(`insert into public.task (id) values ($1)`, [ID(3)]);
      const before = await snapshot(database, ["task"]);
      await expect(
        project.step([entity("Task", { title: S, note: { ...S, optional: true } })]),
      ).rejects.toMatchObject({
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        fault: "user",
        repair: {
          id: "resolve-shape-row-violations",
          params: { entity: "Task", field: "title", constraint: "not-null", rows: "1" },
        },
      });
      await expect(snapshot(database, ["task"])).resolves.toEqual(before);
    }, 60_000);

    it("refuses a write from an image whose entity shape activation tightened, and serializes with it", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const optional = entity("Task", { title: S, note: { ...S, optional: true } });
      const required = entity("Task", { title: S, note: S });
      await project.step([optional]);
      await database.exec(STORAGE_DDL);
      const predecessor = imageWriter([optional]);
      await predecessor(database, [
        { kind: "insert", entity: "Task", rowId: ID(1), values: { title: "one", note: "n" } },
      ]);

      // An old-image write that holds its shape lock delays activation; activation
      // then sees its NULL and refuses instead of serving it as required.
      let release!: () => void;
      const held = predecessor(
        database,
        [{ kind: "insert", entity: "Task", rowId: ID(2), values: { title: "two" } }],
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      const tightening = project.step([required]);
      const settled = await Promise.race([
        tightening.then(
          () => "settled",
          () => "settled",
        ),
        new Promise((resolve) => setTimeout(() => resolve("waiting"), 300)),
      ]);
      expect(settled).toBe("waiting");
      release();
      await held;
      await expect(tightening).rejects.toMatchObject({ code: "KST_EXISTING_ROWS_VIOLATE_SHAPE" });

      await database.query(`delete from public.task where id = $1`, [ID(2)]);
      await project.step([required]);
      const before = await snapshot(database, ["task"]);
      // After activation commits, the still-serving predecessor cannot store NULL.
      await expect(
        predecessor(database, [
          { kind: "insert", entity: "Task", rowId: ID(3), values: { title: "three" } },
        ]),
      ).rejects.toMatchObject({
        code: "KST_SHAPE_CHANGED_DURING_WRITE",
        fault: "system",
        repair: { id: "retry-after", params: { reason: "shape-superseded", entity: "Task" } },
      });
      await expect(snapshot(database, ["task"])).resolves.toEqual(before);
      await write(
        database,
        [required],
        [{ kind: "insert", entity: "Task", rowId: ID(3), values: { title: "three", note: "m" } }],
      );
      await expect(database.query(`select id, note from public.task order by id`)).resolves.toEqual(
        [
          { id: ID(1), note: "n" },
          { id: ID(3), note: "m" },
        ],
      );
    }, 60_000);

    it("applies destructive changes on two entities and a new entity in one transaction", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const author = entity("Author", { name: S, note: { ...S, optional: true } });
      const book = entity("Book", {
        label: S,
        state: { type: { kind: "enum", values: ["open", "done", "void"] }, optional: true },
      });
      await project.step([author, book]);
      await database.query(`insert into public.author (id,name,note) values ($1,'ann','kept')`, [
        ID(1),
      ]);
      await database.query(`insert into public.book (id,label,state) values ($1,'b','open')`, [
        ID(2),
      ]);
      const target = [
        entity("Author", { name: S }),
        entity("Book", {
          label: S,
          state: { type: { kind: "enum", values: ["open", "done"] }, optional: true },
        }),
        entity("Shelf", { title: S }),
      ];
      const before = await snapshot(database, ["author", "book", "shelf"]);
      // Fail the last write of the transaction, after its DDL and retained-registry
      // write: the registry insert of the new shapes.
      if (vehicle === "SQLite") {
        await database.exec(`create trigger injected before insert on karst_shape_registry
          begin select raise(abort, 'injected activation failure'); end`);
        await expect(project.step(target)).rejects.toThrow();
        await database.exec(`drop trigger injected`);
      } else {
        const seen: string[] = [];
        await expect(
          project.step(target, undefined, (sql) => {
            seen.push(sql);
            if (/insert into "karst"\."shape_registry"/iu.test(sql))
              throw new Error("injected activation failure");
          }),
        ).rejects.toThrow();
        expect(seen.some((sql) => /^create table "shelf"/iu.test(sql))).toBe(true);
        expect(seen.some((sql) => /^insert into "karst"\."retained_storage"/iu.test(sql))).toBe(
          true,
        );
      }
      await expect(snapshot(database, ["author", "book", "shelf"])).resolves.toEqual(before);

      await project.step(target);
      const after = await snapshot(database, ["author", "book", "shelf"]);
      expect(after.retained).toEqual([{ entity: "Author", field: "note" }]);
      expect(after.rows).toEqual({
        author: [{ id: ID(1), name: "ann", note: "kept" }],
        book: [{ id: ID(2), label: "b", state: "open" }],
        shelf: [],
      });
    }, 60_000);

    it("refuses renaming an entity in letter case only with KST_ENTITY_NAME_CASE_CHANGE", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      await project.step([entity("Todo", { title: S, note: { ...S, optional: true } })]);
      await project.step([entity("Todo", { title: S })]);
      await database.query(`insert into public.todo (id,title,note) values ($1,'t',null)`, [ID(1)]);
      const before = await snapshot(database, ["todo"]);
      await expect(project.step([entity("todo", { title: S, note: S })])).rejects.toMatchObject({
        code: "KST_ENTITY_NAME_CASE_CHANGE",
        fault: "user",
        repair: { id: "restore-entity-name", params: { entity: "Todo", declaredName: "todo" } },
      });
      await expect(snapshot(database, ["todo"])).resolves.toEqual(before);
    }, 60_000);

    it("rolls back a default fill when a later row check refuses", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      await project.step([
        entity("Author", { name: S, note: { ...S, optional: true } }),
        entity("Book", {
          label: { ...S, optional: true },
          code: { ...S, optional: true, unique: true },
        }),
      ]);
      await database.query(`insert into public.author (id,name) values ($1,'ann')`, [ID(1)]);
      await database.query(`insert into public.book (id) values ($1), ($2)`, [ID(2), ID(3)]);
      const before = await snapshot(database, ["author", "book"]);
      await expect(
        project.step([
          entity("Author", { name: S, note: { ...S, default: "none" } }),
          entity("Book", { label: S, code: { ...S, optional: true, unique: true } }),
        ]),
      ).rejects.toMatchObject({
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        repair: { params: { entity: "Book", field: "label", constraint: "not-null", rows: "2" } },
      });
      await expect(snapshot(database, ["author", "book"])).resolves.toEqual(before);

      // Filling one default into two NULLs of a unique field refuses before the fill.
      await expect(
        project.step([
          entity("Author", { name: S, note: { ...S, optional: true } }),
          entity("Book", {
            label: { ...S, optional: true },
            code: { ...S, unique: true, default: "x" },
          }),
        ]),
      ).rejects.toMatchObject({
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        repair: { params: { entity: "Book", field: "code", constraint: "unique", rows: "2" } },
      });
      await expect(snapshot(database, ["author", "book"])).resolves.toEqual(before);
    }, 60_000);

    it("keeps retained values across remove, write, undo, redo, cold restart and exact replay", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const withNote = entity("Task", { title: S, note: { ...S, optional: true } });
      const withoutNote = entity("Task", { title: S });
      await project.step([withNote]);
      await database.exec(STORAGE_DDL);
      await write(
        database,
        [withNote],
        [
          {
            kind: "insert",
            entity: "Task",
            rowId: ID(1),
            values: { title: "one", note: "kept" },
          },
        ],
      );

      await project.step([withoutNote]);
      await write(
        database,
        [withoutNote],
        [
          { kind: "insert", entity: "Task", rowId: ID(2), values: { title: "two" } },
          { kind: "update", entity: "Task", rowId: ID(1), values: { title: "one-edited" } },
        ],
      );
      await project.step([withNote]);
      await expect(
        database.query(`select id,title,note from public.task order by id`),
      ).resolves.toEqual([
        { id: ID(1), title: "one-edited", note: "kept" },
        { id: ID(2), title: "two", note: null },
      ]);
      await expect(database.query(`select field from karst.retained_storage`)).resolves.toEqual([]);

      await project.step([withoutNote]);
      await database.restart();
      await expect(project.replay()).resolves.toBeUndefined();
      await expect(
        database.query(`select entity,field from karst.retained_storage`),
      ).resolves.toEqual([{ entity: "Task", field: "note" }]);
      await project.step([withNote]);
      await expect(database.query(`select id,note from public.task order by id`)).resolves.toEqual([
        { id: ID(1), note: "kept" },
        { id: ID(2), note: null },
      ]);
    }, 60_000);

    it("refuses an exact revert that would serve NULL as required and fills a declared default", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const original = entity("Task", { title: S, priority: { type: { kind: "number" } } });
      const removed = entity("Task", { title: S });
      await project.step([original]);
      await database.query(`insert into public.task (id,title,priority) values ($1,'one',3)`, [
        ID(1),
      ]);
      await project.step([removed]);
      await database.query(`insert into public.task (id,title) values ($1,'two')`, [ID(2)]);

      const before = await snapshot(database, ["task"]);
      await expect(project.step([original])).rejects.toMatchObject({
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        repair: {
          params: { entity: "Task", field: "priority", constraint: "not-null", rows: "1" },
        },
      });
      await expect(snapshot(database, ["task"])).resolves.toEqual(before);

      await project.step([
        entity("Task", { title: S, priority: { type: { kind: "number" }, default: 0 } }),
      ]);
      await expect(
        database.query(`select id,priority from public.task order by id`),
      ).resolves.toEqual([
        { id: ID(1), priority: 3 },
        { id: ID(2), priority: 0 },
      ]);
    }, 60_000);

    it("checks narrowed and re-added enums and new uniqueness against existing rows", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const states = (...values: string[]) => ({
        type: { kind: "enum" as const, values },
        optional: true as const,
      });
      await project.step([
        entity("Task", { title: S, state: states("a", "b", "c"), code: { ...S, optional: true } }),
      ]);
      await database.query(
        `insert into public.task (id,title,state,code) values ($1,'one','b','x'),($2,'two','c','x')`,
        [ID(1), ID(2)],
      );
      await expect(
        project.step([
          entity("Task", { title: S, state: states("a", "b"), code: { ...S, optional: true } }),
        ]),
      ).rejects.toMatchObject({
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        repair: { params: { field: "state", constraint: "enum", rows: "1", values: ["c"] } },
      });

      await project.step([entity("Task", { title: S, code: { ...S, optional: true } })]);
      await expect(
        project.step([
          entity("Task", { title: S, state: states("a", "b"), code: { ...S, optional: true } }),
        ]),
      ).rejects.toMatchObject({
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        repair: { params: { field: "state", values: ["c"] } },
      });
      await database.query(`update public.task set state='a' where id=$1`, [ID(2)]);
      await project.step([
        entity("Task", { title: S, state: states("a", "b"), code: { ...S, optional: true } }),
      ]);
      await expect(database.query(`select state from public.task order by id`)).resolves.toEqual([
        { state: "b" },
        { state: "a" },
      ]);

      const unique = entity("Task", {
        title: S,
        state: states("a", "b"),
        code: { ...S, optional: true, unique: true },
      });
      await expect(project.step([unique])).rejects.toMatchObject({
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        repair: { params: { field: "code", constraint: "unique", rows: "2" } },
      });
      await database.query(`update public.task set code='y' where id=$1`, [ID(2)]);
      await project.step([unique]);
      await expect(
        database.query(`update public.task set code='x' where id=$1`, [ID(2)]),
      ).rejects.toMatchObject(vehicle === "SQLite" ? { errcode: 2067 } : { code: "23505" });
    }, 60_000);

    it("refuses deleting a row a retained reference names with KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE until cleanup drops the column", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const company = entity("Company", { name: S });
      const linked = entity("Task", {
        title: S,
        company: { type: { kind: "reference", entity: "Company" }, optional: true },
      });
      const unlinked = entity("Task", { title: S });
      await project.step([company, linked]);
      await database.exec(STORAGE_DDL);
      await write(
        database,
        [company, linked],
        [
          { kind: "insert", entity: "Company", rowId: ID(1), values: { name: "acme" } },
          { kind: "insert", entity: "Company", rowId: ID(2), values: { name: "free" } },
          { kind: "insert", entity: "Task", rowId: ID(3), values: { title: "t", company: ID(1) } },
        ],
      );
      await project.step([company, unlinked]);
      await write(
        database,
        [company, unlinked],
        [{ kind: "delete", entity: "Company", rowId: ID(2), values: {} }],
      );
      await expect(
        write(
          database,
          [company, unlinked],
          [{ kind: "delete", entity: "Company", rowId: ID(1), values: {} }],
        ),
      ).rejects.toMatchObject({
        code: "KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE",
        fault: "user",
        repair: {
          id: "resolve-retained-reference",
          params: { entity: "Task", field: "company", targetEntity: "Company", targetId: ID(1) },
        },
      });
      await expect(database.query(`select id from public.company order by id`)).resolves.toEqual([
        { id: ID(1) },
      ]);

      const cleanup = createShapeDatabaseCleanupBinding(
        database.port(),
        projectShape([company, unlinked]),
      );
      const [plan] = await cleanup.list();
      await expect(cleanup.cleanup(plan!)).resolves.toBe("completed");
      await write(
        database,
        [company, unlinked],
        [{ kind: "delete", entity: "Company", rowId: ID(1), values: {} }],
      );
      await expect(
        database.query(`select count(*)::int as n from public.company`),
      ).resolves.toEqual([{ n: 0 }]);
    }, 60_000);

    it("updates rows with a retained blob value, releases it on row delete, and cleanup releases the rest", async () => {
      const database = await openDatabase();
      const detached: unknown[] = [];
      const project = createProject(database);
      const kept = `sha256-${"b".repeat(64)}`;
      const deleted = `sha256-${"c".repeat(64)}`;
      const withCover = entity("Task", {
        title: S,
        cover: { type: { kind: "blob" }, optional: true },
      });
      const withoutCover = entity("Task", { title: S });
      await project.step([withCover]);
      await database.exec(STORAGE_DDL);
      for (const hash of [kept, deleted]) {
        await database.query(
          `insert into karst.storage_object
        (hash,"sizeBytes","contentType","uploaderPrincipal",state,"createdAt")
        values ($1,1,'application/octet-stream','owner','pending','2026-01-01T00:00:00.000Z')`,
          [hash],
        );
      }
      await database.query(
        `insert into karst.storage_pending (principal,"pendingBytes") values ('owner',2)`,
      );
      await write(
        database,
        [withCover],
        [
          {
            kind: "insert",
            entity: "Task",
            rowId: ID(1),
            values: { title: "one", cover: { ref: kept } },
          },
          { kind: "insert", entity: "Task", rowId: ID(2), values: { title: "two" } },
          {
            kind: "insert",
            entity: "Task",
            rowId: ID(3),
            values: { title: "three", cover: { ref: deleted } },
          },
        ],
      );

      await project.step([withoutCover]);
      await write(
        database,
        [withoutCover],
        [
          { kind: "update", entity: "Task", rowId: ID(1), values: { title: "one-edited" } },
          { kind: "delete", entity: "Task", rowId: ID(2), values: {} },
          { kind: "delete", entity: "Task", rowId: ID(3), values: {} },
        ],
      );
      await expect(
        database.query(`select id,title,cover from public.task order by id`),
      ).resolves.toEqual([
        {
          id: ID(1),
          title: "one-edited",
          // SQLite stores JSON as its canonical text.
          cover: vehicle === "SQLite" ? JSON.stringify({ ref: kept }) : { ref: kept },
        },
      ]);
      await expect(database.query(`select field,hash from karst.storage_ref`)).resolves.toEqual([
        { field: "cover", hash: kept },
      ]);
      await expect(
        database.query(`select hash,state from karst.storage_object order by hash`),
      ).resolves.toEqual([
        { hash: kept, state: "attached" },
        { hash: deleted, state: "orphaned" },
      ]);

      const port = database.port((sql, params) => {
        if (sql === LEDGER_SQL.detachRefsForRemovedField) detached.push(params[1]);
      });
      const cleanup = createShapeDatabaseCleanupBinding(port, projectShape([withoutCover]));
      const [plan] = await cleanup.list();
      await expect(cleanup.cleanup(plan!)).resolves.toBe("completed");
      if (vehicle !== "SQLite") expect(detached).toEqual(["cover"]);
      await expect(database.query(`select field,hash from karst.storage_ref`)).resolves.toEqual([]);
      await expect(
        database.query(`select state from karst.storage_object where hash=$1`, [kept]),
      ).resolves.toEqual([{ state: "orphaned" }]);
    }, 60_000);

    it("retains a removed collection on undo and rebinds its rows on redo, across restart and exact replay", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const task = entity("Task", { title: S });
      const todo = entity("Todo", {
        title: S,
        done: { type: { kind: "boolean" }, optional: true },
      });
      await project.step([task]);
      await database.exec(STORAGE_DDL);
      // "Make todos durable": the next revision declares Todo and rows are written.
      await project.step([task, todo]);
      await write(
        database,
        [task, todo],
        [
          { kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } },
          { kind: "insert", entity: "Todo", rowId: ID(2), values: { title: "two", done: true } },
        ],
      );
      const todos = await database.query(`select id,title,done from public.todo order by id`);
      // The table's identity: a DROP and CREATE would give it another oid.
      const relation = () =>
        database.query(
          vehicle === "SQLite"
            ? `select rootpage as oid from sqlite_schema where type = 'table' and name = 'todo'`
            : `select oid::text as oid from pg_class where oid = 'public.todo'::regclass`,
        );
      const table = await relation();

      // Undo reselects the first revision's module; Todo is retained, not dropped.
      await project.restore(0);
      const undone = await snapshot(database, ["task", "todo"]);
      expect(undone.retained).toEqual([{ entity: "Todo", field: "" }]);
      expect(undone.rows.todo).toEqual(todos);
      await write(
        database,
        [task],
        [{ kind: "insert", entity: "Task", rowId: ID(3), values: { title: "t" } }],
      );
      // A cold restart re-checks the declared roster, which excludes Todo.
      await database.restart();
      await expect(project.replay()).resolves.toBeUndefined();

      await expect(relation()).resolves.toEqual(table);

      // Redo rebinds the table: the same table and rows, the original ordinal.
      await project.restore(1);
      await expect(relation()).resolves.toEqual(table);
      const redone = await snapshot(database, ["task", "todo"]);
      expect(redone.retained).toEqual([]);
      expect(redone.rows.todo).toEqual(todos);
      expect(
        redone.registry.filter((row) => row.entity === "Todo").map((row) => row.ordinal),
      ).toEqual([0]);
      await write(
        database,
        [task, todo],
        [{ kind: "insert", entity: "Todo", rowId: ID(4), values: { title: "four" } }],
      );
      await database.restart();
      await expect(project.replay()).resolves.toBeUndefined();
      await expect(database.query(`select id from public.todo order by id`)).resolves.toEqual([
        { id: ID(1) },
        { id: ID(2) },
        { id: ID(4) },
      ]);
    }, 60_000);

    it("rebinds a retained collection under a changed declaration: row checks refuse, defaults fill, new fields add columns", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const task = entity("Task", { title: S });
      const todo = entity("Todo", {
        title: S,
        done: { type: { kind: "boolean" }, optional: true },
      });
      await project.step([task]);
      await database.exec(STORAGE_DDL);
      await project.step([task, todo]);
      await write(
        database,
        [task, todo],
        [
          { kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } },
          { kind: "insert", entity: "Todo", rowId: ID(2), values: { title: "two", done: true } },
        ],
      );
      await project.restore(0);

      // A required field over a NULL row refuses; nothing changes.
      const retained = await snapshot(database, ["task", "todo"]);
      expect(retained.retained).toEqual([{ entity: "Todo", field: "" }]);
      await expect(
        project.step([task, entity("Todo", { title: S, done: { type: { kind: "boolean" } } })]),
      ).rejects.toMatchObject({
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        fault: "user",
        repair: {
          id: "resolve-shape-row-violations",
          params: { entity: "Todo", field: "done", constraint: "not-null", rows: "1" },
        },
      });
      await expect(snapshot(database, ["task", "todo"])).resolves.toEqual(retained);

      // A declared default fills the NULL row as the table rebinds.
      const defaulted = entity("Todo", {
        title: S,
        done: { type: { kind: "boolean" }, default: false },
      });
      await project.step([task, defaulted]);
      await expect(
        database.query(`select id,title,done from public.todo order by id`),
      ).resolves.toEqual([
        // SQLite stores a boolean as an integer.
        { id: ID(1), title: "one", done: vehicle === "SQLite" ? 0 : false },
        { id: ID(2), title: "two", done: vehicle === "SQLite" ? 1 : true },
      ]);
      await expect(snapshot(database, ["todo"])).resolves.toMatchObject({ retained: [] });

      // Retained again, then rebound with a new field: its column is added empty.
      await project.restore(0);
      const noted = entity("Todo", { ...defaulted.fields, note: { ...S, optional: true } });
      await project.step([task, noted]);
      await expect(
        database.query(`select id,title,done,note from public.todo order by id`),
      ).resolves.toEqual([
        { id: ID(1), title: "one", done: vehicle === "SQLite" ? 0 : false, note: null },
        { id: ID(2), title: "two", done: vehicle === "SQLite" ? 1 : true, note: null },
      ]);
      await write(
        database,
        [task, noted],
        [
          {
            kind: "insert",
            entity: "Todo",
            rowId: ID(3),
            values: { title: "three", done: false, note: "n" },
          },
        ],
      );
      await expect(snapshot(database, ["todo"])).resolves.toMatchObject({ retained: [] });
      await database.restart();
      await expect(project.replay()).resolves.toBeUndefined();
    }, 60_000);

    it("refuses an old image's writes to a collection activation retained with KST_SHAPE_CHANGED_DURING_WRITE, and serves them after an exact rebind", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const todo = entity("Todo", { title: S });
      // The first revision keeps todos in memory: it declares no entity, so the
      // removal's only shape lock is the one on the entity it retains.
      await project.step([]);
      await database.exec(STORAGE_DDL);
      await project.step([todo]);
      // The predecessor image, as a still-serving client or a program
      // server activation pinned to it writes through.
      const predecessor = imageWriter([todo]);
      await predecessor(database, [
        { kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "one" } },
      ]);

      // A write holding the Todo shape lock delays the removal until it commits.
      let release!: () => void;
      const held = predecessor(
        database,
        [{ kind: "insert", entity: "Todo", rowId: ID(2), values: { title: "two" } }],
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      const undo = project.restore(0);
      const settled = await Promise.race([
        undo.then(
          () => "settled",
          () => "settled",
        ),
        new Promise((resolve) => setTimeout(() => resolve("waiting"), 300)),
      ]);
      expect(settled).toBe("waiting");
      release();
      await held;
      await undo;

      const before = await snapshot(database, ["todo"]);
      expect(before.rows.todo).toEqual([
        { id: ID(1), title: "one" },
        { id: ID(2), title: "two" },
      ]);
      for (const refused of [
        { kind: "insert" as const, entity: "Todo", rowId: ID(3), values: { title: "three" } },
        { kind: "update" as const, entity: "Todo", rowId: ID(1), values: { title: "edited" } },
        { kind: "delete" as const, entity: "Todo", rowId: ID(2), values: {} },
      ]) {
        await expect(predecessor(database, [refused])).rejects.toMatchObject({
          code: "KST_SHAPE_CHANGED_DURING_WRITE",
          fault: "system",
          repair: { id: "retry-after", params: { reason: "shape-superseded", entity: "Todo" } },
        });
      }
      await expect(snapshot(database, ["todo"])).resolves.toEqual(before);

      // Redo declares Todo with the same content: the pinned image is current again.
      await project.restore(1);
      await predecessor(database, [
        { kind: "insert", entity: "Todo", rowId: ID(3), values: { title: "three" } },
      ]);
      await expect(database.query(`select id from public.todo order by id`)).resolves.toEqual([
        { id: ID(1) },
        { id: ID(2) },
        { id: ID(3) },
      ]);
    }, 60_000);

    it("keeps references of retained entities: a live parent refuses KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE, parent and child retain and rebind together", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const company = entity("Company", { name: S });
      const task = entity("Task", {
        title: S,
        company: { type: { kind: "reference", entity: "Company" }, optional: true },
      });
      const note = entity("Note", { text: S });
      await project.step([company, task]);
      await database.exec(STORAGE_DDL);
      await write(
        database,
        [company, task],
        [
          { kind: "insert", entity: "Company", rowId: ID(1), values: { name: "acme" } },
          { kind: "insert", entity: "Company", rowId: ID(2), values: { name: "free" } },
          { kind: "insert", entity: "Task", rowId: ID(3), values: { title: "t", company: ID(1) } },
        ],
      );
      const original = await snapshot(database, ["company", "task"]);

      // The child is retained; its rows keep naming the live parent.
      await project.step([company]);
      const refusal = {
        code: "KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE",
        fault: "user",
        repair: {
          id: "resolve-retained-reference",
          params: {
            entity: "Task",
            field: "company",
            targetEntity: "Company",
            targetId: ID(1),
            retained: "entity",
          },
        },
      };
      await write(
        database,
        [company],
        [{ kind: "delete", entity: "Company", rowId: ID(2), values: {} }],
      );
      await expect(
        write(
          database,
          [company],
          [{ kind: "delete", entity: "Company", rowId: ID(1), values: {} }],
        ),
      ).rejects.toMatchObject(refusal);
      await database.restart();
      await expect(project.replay()).resolves.toBeUndefined();
      await expect(
        write(
          database,
          [company],
          [{ kind: "delete", entity: "Company", rowId: ID(1), values: {} }],
        ),
      ).rejects.toMatchObject(refusal);

      // The parent is retained while the child is declared again without its
      // reference, which becomes a retained field naming the retained table.
      await project.step([entity("Task", { title: S })]);
      await expect(snapshot(database, ["company", "task"])).resolves.toMatchObject({
        retained: [
          { entity: "Company", field: "" },
          { entity: "Task", field: "company" },
        ],
      });
      await write(
        database,
        [entity("Task", { title: S })],
        [{ kind: "insert", entity: "Task", rowId: ID(4), values: { title: "u" } }],
      );
      await database.restart();
      await expect(project.replay()).resolves.toBeUndefined();

      // Parent and child are both retained.
      await project.step([note]);
      await expect(snapshot(database, ["company", "task"])).resolves.toMatchObject({
        retained: [
          { entity: "Company", field: "" },
          { entity: "Task", field: "" },
          { entity: "Task", field: "company" },
        ],
      });
      await database.restart();
      await expect(project.replay()).resolves.toBeUndefined();

      // Both rebind with their rows and the reference values; Note is retained.
      await project.restore(0);
      const rebound = await snapshot(database, ["company", "task"]);
      expect(rebound.retained).toEqual([{ entity: "Note", field: "" }]);
      expect(rebound.columns).toEqual(expect.arrayContaining([...original.columns]));
      expect(rebound.rows).toEqual({
        company: [{ id: ID(1), name: "acme" }],
        task: [
          { id: ID(3), title: "t", company: ID(1) },
          { id: ID(4), title: "u", company: null },
        ],
      });
      await database.restart();
      await expect(project.replay()).resolves.toBeUndefined();
    }, 60_000);

    it("refuses a delete a retained field of a retained entity names with KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE, through a guarded or an unguarded binder", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const company = entity("Company", { name: S });
      const linked = entity("Task", {
        title: S,
        company: { type: { kind: "reference", entity: "Company" }, optional: true },
      });
      await project.step([company, linked]);
      await database.exec(STORAGE_DDL);
      await write(
        database,
        [company, linked],
        [
          { kind: "insert", entity: "Company", rowId: ID(1), values: { name: "acme" } },
          { kind: "insert", entity: "Task", rowId: ID(2), values: { title: "t", company: ID(1) } },
        ],
      );
      // The reference is retained first, then its entity.
      await project.step([company, entity("Task", { title: S })]);
      await project.step([company]);
      await expect(snapshot(database, ["task"])).resolves.toMatchObject({
        retained: [
          { entity: "Task", field: "" },
          { entity: "Task", field: "company" },
        ],
      });
      const refusal = {
        code: "KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE",
        fault: "user",
        repair: {
          id: "resolve-retained-reference",
          params: {
            entity: "Task",
            field: "company",
            targetEntity: "Company",
            targetId: ID(1),
            retained: "entity-and-field",
          },
        },
      };
      const remove = [
        {
          kind: "delete" as const,
          entity: "Company",
          rowId: ID(1),
          values: {},
          physicalBlobFields: [],
        },
      ];
      await expect(write(database, [company], remove)).rejects.toMatchObject(refusal);
      // A binder without image shapes reads the retained registry before its delete.
      const unguarded = createApplicationPhysicalDatabaseBinder(projectShape([company]));
      await expect(
        database.port().transaction(async (session) => {
          await (await unguarded.bind(session)).executeStorageWriteBatch(remove);
        }),
      ).rejects.toMatchObject(refusal);
      await expect(database.query(`select id from public.company`)).resolves.toEqual([
        { id: ID(1) },
      ]);
    }, 60_000);

    const assess = (
      database: TestDatabase,
      project: ReturnType<typeof createProject>,
      target: readonly EntityStatement[],
    ) =>
      assessProjectShapeMisfits({
        port: database.port(),
        tenantId: "tenant-undo",
        readVersionEntities: project.readVersionEntities,
        target,
        removedData: "delete",
      });
    const tablePresent = async (database: TestDatabase, table: string) =>
      vehicle === "SQLite"
        ? (
            await database.query(`select 1 from sqlite_schema where type = 'table' and name = $1`, [
              table,
            ])
          ).length === 1
        : (
            await database.query(`select to_regclass($1) is not null as present`, [
              `public.${table}`,
            ])
          )[0]?.present;

    it("drops a confirmed removed collection only after the drain, completes it after a restart, and redo starts empty", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const task = entity("Task", { title: S });
      const todo = entity("Todo", { title: S, cover: { type: { kind: "blob" }, optional: true } });
      await project.step([task]);
      await database.exec(STORAGE_DDL);
      // "Make todos durable": the next revision declares Todo and rows are written.
      await project.step([task, todo]);
      const hash = `sha256-${"d".repeat(64)}`;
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
        [task, todo],
        [
          {
            kind: "insert",
            entity: "Todo",
            rowId: ID(1),
            values: { title: "one", cover: { ref: hash } },
          },
          { kind: "insert", entity: "Todo", rowId: ID(2), values: { title: "two" } },
        ],
      );

      // Undo asks to delete the removed table and names its rows.
      await expect(assess(database, project, [task])).resolves.toEqual([
        {
          id: "removed-data/Todo/",
          kind: "removed-data",
          entity: "Todo",
          field: "",
          rows: 2,
          options: [{ action: "delete-removed", rows: 2 }],
        },
      ]);
      await project.restore(
        0,
        ownShapeRowRules([{ misfit: "removed-data/Todo/", action: "delete-removed" }]),
      );
      // Activation only marks it: the predecessor may still read the table.
      await expect(
        database.query(`select entity, field, "drop" from karst.retained_storage`),
      ).resolves.toEqual([{ entity: "Todo", field: "", drop: "after-drain" }]);
      await expect(database.query(`select count(*)::int as n from public.todo`)).resolves.toEqual([
        { n: 2 },
      ]);

      // A restart between the removal and its drop completes the drop.
      await database.restart();
      await expect(project.replay()).resolves.toBeUndefined();
      const cleanup = createShapeDatabaseCleanupBinding(database.port(), projectShape([task]));
      await expect(cleanup.dropRemoved("retain")).resolves.toEqual({
        entities: ["Todo"],
        columns: [],
        kept: [],
      });
      await expect(tablePresent(database, "todo")).resolves.toBe(false);
      await expect(database.query(`select entity from karst.retained_storage`)).resolves.toEqual(
        [],
      );
      await expect(
        database.query(`select entity from karst.shape_registry where entity = 'Todo'`),
      ).resolves.toEqual([]);
      await expect(database.query(`select hash from karst.storage_ref`)).resolves.toEqual([]);
      await expect(
        database.query(`select state from karst.storage_object where hash=$1`, [hash]),
      ).resolves.toEqual([{ state: "orphaned" }]);
      await expect(cleanup.dropRemoved("retain")).resolves.toEqual({
        entities: [],
        columns: [],
        kept: [],
      });

      // Redo declares Todo again: an empty table under fresh shape history.
      await project.restore(1);
      await expect(database.query(`select count(*)::int as n from public.todo`)).resolves.toEqual([
        { n: 0 },
      ]);
      await expect(
        database.query(`select ordinal from karst.shape_registry where entity = 'Todo'`),
      ).resolves.toEqual([{ ordinal: 0 }]);
      await write(
        database,
        [task, todo],
        [{ kind: "insert", entity: "Todo", rowId: ID(3), values: { title: "three" } }],
      );
      await database.restart();
      await expect(project.replay()).resolves.toBeUndefined();
    }, 60_000);

    it("asks for a removed field with values, not for an all-NULL one, and drops both after the drain under delete", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const full = entity("Task", {
        title: S,
        note: { ...S, optional: true },
        memo: { ...S, optional: true },
      });
      const bare = entity("Task", { title: S });
      await project.step([full]);
      await database.query(
        `insert into public.task (id,title,note) values ($1,'one','gone'),($2,'two',null)`,
        [ID(1), ID(2)],
      );
      await expect(assess(database, project, [bare])).resolves.toEqual([
        {
          id: "removed-data/Task/note",
          kind: "removed-data",
          entity: "Task",
          field: "note",
          rows: 1,
          options: [{ action: "delete-removed", rows: 1 }],
        },
      ]);
      await project.step(
        [bare],
        undefined,
        undefined,
        ownShapeRowRules([{ misfit: "removed-data/Task/note", action: "delete-removed" }]),
      );
      await expect(
        database.query(`select field, "drop" from karst.retained_storage order by field`),
      ).resolves.toEqual([
        { field: "memo", drop: null },
        { field: "note", drop: "after-drain" },
      ]);
      const cleanup = createShapeDatabaseCleanupBinding(database.port(), projectShape([bare]));
      // Retained, only the confirmed column goes; under delete, the empty one goes too.
      await expect(cleanup.dropRemoved("retain")).resolves.toEqual({
        entities: [],
        columns: [{ entity: "Task", field: "note" }],
        kept: [],
      });
      await expect(cleanup.dropRemoved("delete")).resolves.toEqual({
        entities: [],
        columns: [{ entity: "Task", field: "memo" }],
        kept: [],
      });
      await expect(database.query(`select field from karst.retained_storage`)).resolves.toEqual([]);
      await expect(database.query(`select id,title from public.task order by id`)).resolves.toEqual(
        [
          { id: ID(1), title: "one" },
          { id: ID(2), title: "two" },
        ],
      );
      await project.step([full]);
      await expect(
        database.query(`select note, memo from public.task order by id`),
      ).resolves.toEqual([
        { note: null, memo: null },
        { note: null, memo: null },
      ]);
    }, 60_000);

    it("lists a retained collection for cleanup, drops it on confirmation, and redo starts empty", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const task = entity("Task", { title: S });
      const todo = entity("Todo", { title: S });
      await project.step([task]);
      await database.exec(STORAGE_DDL);
      await project.step([task, todo]);
      await write(
        database,
        [task, todo],
        [
          { kind: "insert", entity: "Todo", rowId: ID(1), values: { title: "a" } },
          { kind: "insert", entity: "Todo", rowId: ID(2), values: { title: "b" } },
        ],
      );
      await project.restore(0);

      const cleanup = createShapeDatabaseCleanupBinding(database.port(), projectShape([task]));
      // Retained with rows under "retain" and not confirmed: switching to "delete" later drops
      // only storage without values, so these rows stay.
      await expect(cleanup.dropRemoved("delete")).resolves.toEqual({
        entities: [],
        columns: [],
        kept: [],
      });
      const [plan] = await cleanup.list();
      expect(plan).toEqual({
        revision: 1,
        cleanupId: expect.stringMatching(/^rc1_[0-9a-f]{64}$/u),
        entity: "Todo",
        scope: "entity",
        columns: [{ field: "title", physical: "title" }],
      });
      await expect(cleanup.completed(plan!)).resolves.toBe(false);
      await expect(cleanup.cleanup(plan!)).resolves.toBe("completed");
      await expect(cleanup.completed(plan!)).resolves.toBe(true);
      await expect(cleanup.list()).resolves.toEqual([]);
      await expect(tablePresent(database, "todo")).resolves.toBe(false);

      await project.restore(1);
      await expect(database.query(`select count(*)::int as n from public.todo`)).resolves.toEqual([
        { n: 0 },
      ]);
    }, 60_000);

    it("reports a confirmed collection another table references as kept, and refuses its cleanup as not eligible", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const company = entity("Company", { name: S });
      const task = entity("Task", {
        title: S,
        company: { type: { kind: "reference", entity: "Company" }, optional: true },
      });
      await project.step([company, task]);
      await database.query(`insert into public.company (id,name) values ($1,'acme')`, [ID(1)]);
      await database.query(`insert into public.task (id,title,company) values ($1,'t',$2)`, [
        ID(2),
        ID(1),
      ]);
      // Activation alone, without admission: the confirmed table's reference column is not confirmed.
      await project.step(
        [entity("Task", { title: S })],
        undefined,
        undefined,
        ownShapeRowRules([{ misfit: "removed-data/Company/", action: "delete-removed" }]),
      );
      await expect(snapshot(database, ["company"])).resolves.toMatchObject({
        retained: [
          { entity: "Company", field: "" },
          { entity: "Task", field: "company" },
        ],
      });
      const cleanup = createShapeDatabaseCleanupBinding(
        database.port(),
        projectShape([entity("Task", { title: S })]),
      );
      // The retained reference column still names Company: the table stays, reported as kept.
      await expect(cleanup.dropRemoved("retain")).resolves.toEqual({
        entities: [],
        columns: [],
        kept: [{ entity: "Company", referencedBy: ["task"] }],
      });
      await expect(cleanup.pendingRemoved()).resolves.toEqual([{ entity: "Company", field: "" }]);
      const plans = await cleanup.list();
      const companyPlan = plans.find((plan) => plan.entity === "Company")!;
      await expect(cleanup.cleanup(companyPlan)).rejects.toMatchObject({
        code: "KST_DATA_CHANGE_REFUSED",
        fault: "user",
        repair: { params: { reason: "not-eligible" } },
      });
      await expect(tablePresent(database, "company")).resolves.toBe(true);
      // Once the referencing column is cleaned up, the marked table goes after the drain.
      await expect(cleanup.cleanup(plans.find((plan) => plan.entity === "Task")!)).resolves.toBe(
        "completed",
      );
      await expect(cleanup.dropRemoved("retain")).resolves.toEqual({
        entities: ["Company"],
        columns: [],
        kept: [],
      });
      await expect(tablePresent(database, "company")).resolves.toBe(false);
      await expect(cleanup.pendingRemoved()).resolves.toEqual([]);
    }, 60_000);

    it("drops a collection and the reference column naming it in one run, locking only what they touch", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const company = entity("Company", { name: S });
      const task = entity("Task", {
        title: S,
        company: { type: { kind: "reference", entity: "Company" }, optional: true },
      });
      const shelf = entity("Shelf", { label: S });
      await project.step([company, task, shelf]);
      await database.query(`insert into public.company (id,name) values ($1,'acme')`, [ID(1)]);
      await database.query(`insert into public.task (id,title,company) values ($1,'t',$2)`, [
        ID(2),
        ID(1),
      ]);
      const target = [entity("Task", { title: S }), shelf];
      // Removed together, neither blocks the other's deletion.
      const assessed = await assess(database, project, target);
      expect(
        assessed.map((misfit) => [misfit.id, misfit.rows, misfit.options, misfit.blockedBy]),
      ).toEqual([
        ["removed-data/Company/", 1, [{ action: "delete-removed", rows: 1 }], undefined],
        ["removed-data/Task/company", 1, [{ action: "delete-removed", rows: 1 }], undefined],
      ]);
      await project.step(
        target,
        undefined,
        undefined,
        ownShapeRowRules([
          { misfit: "removed-data/Company/", action: "delete-removed" },
          { misfit: "removed-data/Task/company", action: "delete-removed" },
        ]),
      );
      const locks: unknown[] = [];
      const cleanup = createShapeDatabaseCleanupBinding(
        database.port((sql, params) => {
          if (sql.includes("pg_advisory_xact_lock")) locks.push(params[0]);
        }),
        projectShape(target),
      );
      await expect(cleanup.dropRemoved("retain")).resolves.toEqual({
        entities: ["Company"],
        columns: [{ entity: "Task", field: "company" }],
        kept: [],
      });
      // SQLite takes no entity locks: its write lock excludes every other writer. The others
      // take theirs in one statement of `[entity, seed]` keys.
      if (vehicle !== "SQLite") {
        expect(locks).toEqual([
          JSON.stringify([
            ["Company", 0],
            ["Task", 0],
          ]),
        ]);
      }
      await expect(tablePresent(database, "company")).resolves.toBe(false);
      await expect(database.query(`select id,title from public.task`)).resolves.toEqual([
        { id: ID(2), title: "t" },
      ]);
      // Nothing left: the next run returns before taking any lock.
      locks.length = 0;
      await expect(cleanup.dropRemoved("delete")).resolves.toEqual({
        entities: [],
        columns: [],
        kept: [],
      });
      expect(locks).toEqual([]);
    }, 60_000);

    it("does not offer deleting a removed collection that retained values outside the transition reference", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const company = entity("Company", { name: S });
      const linked = entity("Task", {
        title: S,
        company: { type: { kind: "reference", entity: "Company" }, optional: true },
      });
      const plain = entity("Task", { title: S });
      await project.step([company, linked]);
      await database.query(`insert into public.company (id,name) values ($1,'acme'),($2,'free')`, [
        ID(1),
        ID(3),
      ]);
      await database.query(`insert into public.task (id,title,company) values ($1,'t',$2)`, [
        ID(2),
        ID(1),
      ]);
      // The reference is retained first, under "retain"; removing Company later cannot drop its table.
      await project.step([company, plain]);
      await expect(assess(database, project, [plain])).resolves.toEqual([
        {
          id: "removed-data/Company/",
          kind: "removed-data",
          entity: "Company",
          field: "",
          rows: 2,
          options: [],
          blockedBy: [{ entity: "Task", field: "company", rows: 1 }],
        },
      ]);
      // Without values in the retained reference, the deletion is offered: "delete" drops the
      // empty column before the table in the same run.
      await database.query(`update public.task set company = null`);
      await expect(assess(database, project, [plain])).resolves.toEqual([
        {
          id: "removed-data/Company/",
          kind: "removed-data",
          entity: "Company",
          field: "",
          rows: 2,
          options: [{ action: "delete-removed", rows: 2 }],
        },
      ]);
      await project.step(
        [plain],
        undefined,
        undefined,
        ownShapeRowRules([{ misfit: "removed-data/Company/", action: "delete-removed" }]),
      );
      const cleanup = createShapeDatabaseCleanupBinding(database.port(), projectShape([plain]));
      await expect(cleanup.dropRemoved("delete")).resolves.toEqual({
        entities: ["Company"],
        columns: [{ entity: "Task", field: "company" }],
        kept: [],
      });
    }, 60_000);

    it("clears a mark when undo or redo rebinds the storage before the drop, and drops nothing", async () => {
      const database = await openDatabase();
      const project = createProject(database);
      const task = entity("Task", { title: S });
      const todo = entity("Todo", { title: S });
      await project.step([task]);
      await project.step([task, todo]);
      await database.query(`insert into public.todo (id,title) values ($1,'one')`, [ID(1)]);
      await project.restore(
        0,
        ownShapeRowRules([{ misfit: "removed-data/Todo/", action: "delete-removed" }]),
      );
      await expect(database.query(`select "drop" from karst.retained_storage`)).resolves.toEqual([
        { drop: "after-drain" },
      ]);
      // Redo before the predecessor drained rebinds the table: the mark goes with the retained row.
      await project.restore(1);
      await expect(database.query(`select entity from karst.retained_storage`)).resolves.toEqual(
        [],
      );
      const cleanup = createShapeDatabaseCleanupBinding(
        database.port(),
        projectShape([task, todo]),
      );
      await expect(cleanup.dropRemoved("retain")).resolves.toEqual({
        entities: [],
        columns: [],
        kept: [],
      });
      await expect(database.query(`select id,title from public.todo`)).resolves.toEqual([
        { id: ID(1), title: "one" },
      ]);
      // Removed again without asking, the table is retained unmarked and stays.
      await project.restore(0);
      await expect(database.query(`select "drop" from karst.retained_storage`)).resolves.toEqual([
        { drop: null },
      ]);
      await expect(cleanup.dropRemoved("retain")).resolves.toEqual({
        entities: [],
        columns: [],
        kept: [],
      });
      await expect(tablePresent(database, "todo")).resolves.toBe(true);
    }, 60_000);
  },
);

describe.each(["PostgreSQL", "PGlite", "SQLite"] as const)(
  "%s preview transaction beside a save",
  (vehicle: Vehicle) => {
    const open = new Set<TestDatabase>();
    afterEach(async () => {
      await Promise.all([...open].map((database) => database.close()));
      open.clear();
    });
    const rows = (sql: string) => ({ sql, params: [], result: "rows" }) as const;
    /** Every temporary object; SQLite's are its connection's, so the port's own connection asks. */
    const temporaryObjects = async (database: TestDatabase) =>
      vehicle === "SQLite"
        ? (await database.port().readStatement(rows("select name from temp.sqlite_master"))).rows
        : await database.query(
            `select relname from pg_catalog.pg_class where relpersistence = 't'`,
          );

    it("holds a save that starts between its shape locks and its views until it ends, then the save and a later one succeed", async () => {
      const database = await openVehicle(vehicle);
      open.add(database);
      const project = createProject(database);
      const saved = [entity("Task", { title: S })];
      await project.step(saved);
      await write(database, saved, [
        { kind: "insert", entity: "Task", rowId: ID(1), values: { title: "one" } },
      ]);
      const table = vehicle === "SQLite" ? "main.task" : "public.task";
      let reachedCheck!: () => void;
      const checking = new Promise<void>((resolve) => {
        reachedCheck = resolve;
      });
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const preview = database.port().previewSnapshot(
        {
          shapeLocks: ["Task"],
          // Holds the open transaction past the locks and before the views, under the 1 s idle limit.
          check: async (session) => {
            await session.execute(rows(`select count(*) as n from ${table}`));
            reachedCheck();
            await released;
          },
          temporary: [
            `create temp view task as select id, title, 'normal' as priority from ${table}`,
          ],
        },
        async (session) => (await session.execute(rows("select title, priority from task"))).rows,
      );
      await checking;
      let saveSettled = false;
      const added = [
        entity("Task", { title: S, priority: { type: { kind: "string" }, optional: true } }),
      ];
      const save = project.step(added).finally(() => {
        saveSettled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(saveSettled).toBe(false);
      release();
      await expect(preview).resolves.toEqual([{ title: "one", priority: "normal" }]);
      await save;
      expect(await temporaryObjects(database)).toEqual([]);
      await expect(database.query(`select id, title, priority from public.task`)).resolves.toEqual([
        { id: ID(1), title: "one", priority: null },
      ]);
      // A view left behind would shadow `task` and fail this save's DDL.
      await project.step([...added, entity("Note", { body: S })]);
      await write(database, project.current(), [
        {
          kind: "insert",
          entity: "Task",
          rowId: ID(2),
          values: { title: "two", priority: "high" },
        },
      ]);
      expect(await temporaryObjects(database)).toEqual([]);
    }, 60_000);
  },
);

describe("PostgreSQL preview binding beside a save", () => {
  const open = new Set<TestDatabase>();
  afterEach(async () => {
    await Promise.all([...open].map((database) => database.close()));
    open.clear();
  });
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const waiting = async (database: TestDatabase) =>
    (
      await database.query(
        `select mode from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database()) and not granted order by mode`,
      )
    ).map((row) => row.mode);
  const until = async (check: () => Promise<boolean>) => {
    for (let tries = 0; tries < 200; tries += 1) {
      if (await check()) return;
      await sleep(5);
    }
    throw new Error("condition not reached");
  };
  /** A history whose saved shape is Task, a candidate adding Alpha (it sorts first) and renaming title. */
  const fixture = async () => {
    const database = await openVehicle("PostgreSQL");
    open.add(database);
    const project = createProject(database);
    const saved = [entity("Task", { title: S })];
    await project.step(saved);
    await write(database, saved, [
      { kind: "insert", entity: "Task", rowId: ID(1), values: { title: "one" } },
    ]);
    const renames = [{ kind: "field", entity: "Task", from: "title", to: "name" }] as const;
    const candidate = [entity("Alpha", { body: S }), entity("Task", { name: S })];
    const bindOn = async (port: ReturnType<TestDatabase["port"]>) => {
      const result = await createPreviewDatabaseBinding({
        port,
        tenantId: "tenant-undo",
        saved: {
          entities: project.current(),
          acceptedRecordId: project.last().acceptedSelector.acceptedRecordId,
        },
        candidate: {
          releaseImageId: "candidate" as ReleaseImageId,
          entities: candidate,
          serverTableEntities: undefined,
        },
        renames,
      });
      if (!result.ok) throw result.refusal;
      await result.binding.queryAssembly.producer.initialize();
      return result.binding;
    };
    /** A preview that stays busy (under the idle limit) until `release`. */
    const holding = (binding: Awaited<ReturnType<typeof bindOn>>) => {
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reached!: () => void;
      const open = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let done = false;
      void released.then(() => {
        done = true;
      });
      const preview = binding.queryRunner.snapshot(async (snapshot) => {
        reached();
        while (!done) {
          await snapshot.journal.readChangeJournalHead(PROJECT_CHANGE_JOURNAL_ID);
          await sleep(50);
        }
        return "read";
      });
      return { preview, open, release };
    };
    const save = () => project.step(candidate, undefined, undefined, undefined, [...renames]);
    return { database, project, bindOn, holding, save };
  };

  it("locks the saved set: a save waits for an open preview and succeeds, and a preview after it queues behind it", async () => {
    const { database, bindOn, holding, save } = await fixture();
    const binding = await bindOn(database.port());
    expect(binding.inputs().shapeLocks).toEqual(["Task"]);
    const first = holding(binding);
    await first.open;
    let saved = false;
    const saving = save().then(() => {
      saved = true;
    });
    await until(async () => (await waiting(database)).includes("ExclusiveLock"));
    let secondSettled = false;
    const second = binding.queryRunner
      .snapshot(() => "second")
      .finally(() => {
        secondSettled = true;
      });
    second.catch(() => undefined);
    // PostgreSQL queues the new shared request behind the waiting exclusive one.
    await until(async () => (await waiting(database)).includes("ShareLock"));
    expect(saved).toBe(false);
    expect(secondSettled).toBe(false);
    first.release();
    await expect(first.preview).resolves.toBe("read");
    await saving;
    await expect(second).rejects.toMatchObject({ code: "KST_SHAPE_CHANGED_DURING_WRITE" });
    await expect(
      database.query(
        `select count(*)::int as n from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())`,
      ),
    ).resolves.toEqual([{ n: 0 }]);
    await expect(
      database.query(`select relname from pg_catalog.pg_class where relpersistence = 't'`),
    ).resolves.toEqual([]);
  }, 60_000);

  it("completes a save with more waiting previews than pool clients", async () => {
    const { database, bindOn, holding, save } = await fixture();
    // Every port from here on shares one pool of two clients; the test's own queries do not.
    await database.restart();
    const binding = await bindOn(database.port());
    const first = holding(binding);
    await first.open;
    const saving = save();
    await until(async () => (await waiting(database)).includes("ExclusiveLock"));
    const queued = Array.from({ length: 4 }, () => binding.queryRunner.snapshot(() => "queued"));
    for (const preview of queued) preview.catch(() => undefined);
    await sleep(50);
    first.release();
    await expect(first.preview).resolves.toBe("read");
    await saving;
    const settled = await Promise.allSettled(queued);
    expect(
      settled.map((result) =>
        result.status === "rejected" ? (result.reason as { code?: unknown }).code : result.value,
      ),
    ).toEqual([
      "KST_SHAPE_CHANGED_DURING_WRITE",
      "KST_SHAPE_CHANGED_DURING_WRITE",
      "KST_SHAPE_CHANGED_DURING_WRITE",
      "KST_SHAPE_CHANGED_DURING_WRITE",
    ]);
  }, 60_000);
});

describe("PostgreSQL preview snapshot: cancel and idle", () => {
  // pg_locks lists the whole shared server's locks: count only this test database's own.
  const advisoryLocks = async (database: Awaited<ReturnType<typeof openPostgresTestDatabase>>) =>
    Number(
      (
        await database.query<{ n: string }>(
          "select count(*) as n from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())",
        )
      ).rows[0]!.n,
    );
  const read = { sql: "select id from task", params: [], result: "rows" } as const;
  const view = "create temp view task as select id from public.task";

  it("rejects a cancel during the shape lock wait at once, leaves no lock, and the pool serves on", async () => {
    const database = await openPostgresTestDatabase();
    try {
      await database.exec("create table public.task (id text primary key)");
      const port = database.port();
      const abort = new AbortController();
      let cancelledAt = 0;
      let committedAt = 0;
      await database.session(async (save) => {
        await save.query("begin");
        await save.query("select pg_advisory_xact_lock(hashtextextended('Task', 0))");
        const preview = port.previewSnapshot(
          { shapeLocks: ["Task"], temporary: [view] },
          () => "unreached",
          abort.signal,
        );
        await expect
          .poll(async () =>
            Number(
              (
                await database.query<{ n: string }>(
                  "select count(*) as n from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database()) and not granted",
                )
              ).rows[0]!.n,
            ),
          )
          .toBe(1);
        abort.abort();
        await expect(preview).rejects.toMatchObject({ kind: "snapshot-cancelled" });
        cancelledAt = performance.now();
        await new Promise((resolve) => setTimeout(resolve, 200));
        await save.query("commit");
        committedAt = performance.now();
      });
      expect(cancelledAt).toBeLessThan(committedAt);
      // The closed connection's backend leaves once its wait ends, and its locks go with it.
      await expect.poll(() => advisoryLocks(database)).toBe(0);
      await expect(
        port.previewSnapshot(
          { shapeLocks: ["Task"], temporary: [view] },
          async (session) => (await session.execute(read)).rows,
        ),
      ).resolves.toEqual([]);
      await expect(advisoryLocks(database)).resolves.toBe(0);
    } finally {
      await database.close();
    }
  }, 60_000);

  it("rejects a cancel while waiting for a pool connection, and returns that connection untouched", async () => {
    const database = await openPostgresTestDatabase({ max: 1 });
    try {
      await database.exec("create table public.task (id text primary key)");
      const port = database.port();
      const abort = new AbortController();
      let called = false;
      let held = 0;
      let preview!: Promise<unknown>;
      await database.session(async (client) => {
        held = (await client.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!.pid;
        preview = port.previewSnapshot(
          { shapeLocks: ["Task"], temporary: [view] },
          () => {
            called = true;
          },
          abort.signal,
        );
        preview.catch(() => undefined);
        await expect.poll(() => database.pool.waitingCount).toBe(1);
        abort.abort();
      });
      await expect(preview).rejects.toMatchObject({ kind: "snapshot-cancelled" });
      expect(called).toBe(false);
      await expect(advisoryLocks(database)).resolves.toBe(0);
      // The one pool connection served on: nothing was sent on it, so it was not destroyed.
      await expect(
        database.query<{ pid: number }>("select pg_backend_pid() as pid"),
      ).resolves.toMatchObject({ rows: [{ pid: held }] });
      await expect(port.readStatement(read)).resolves.toMatchObject({ rows: [] });
    } finally {
      await database.close();
    }
  }, 60_000);

  it.each(["check", "callback"] as const)(
    "ends a preview whose %s awaits past the limit before its first statement",
    async (where) => {
      const database = await openPostgresTestDatabase({ max: 1 });
      try {
        await database.exec("create table public.task (id text primary key)");
        const before = (await database.query<{ pid: number }>("select pg_backend_pid() as pid"))
          .rows[0]!.pid;
        const late = async (session: DatabaseSession) => {
          await new Promise((resolve) => setTimeout(resolve, 1_500));
          return await session.execute(read);
        };
        await expect(
          database
            .port()
            .previewSnapshot(
              where === "check"
                ? { shapeLocks: ["Task"], temporary: [view], check: late }
                : { shapeLocks: ["Task"], temporary: [view] },
              where === "check" ? (): unknown => "unreached" : late,
            ),
        ).rejects.toMatchObject({ kind: "snapshot-idle-timeout" });
        await expect(advisoryLocks(database)).resolves.toBe(0);
        // The client was destroyed: the pool's one connection is a new backend.
        const after = (await database.query<{ pid: number }>("select pg_backend_pid() as pid"))
          .rows[0]!.pid;
        expect(after).not.toBe(before);
      } finally {
        await database.close();
      }
    },
    60_000,
  );

  it("ends a preview idle past the limit: rolled back, unlocked, and a save of its entity proceeds", async () => {
    const database = await openPostgresTestDatabase();
    try {
      await database.exec("create table public.task (id text primary key)");
      let lateRead: unknown;
      const preview = database
        .port()
        .previewSnapshot({ shapeLocks: ["Task"], temporary: [view] }, async (session) => {
          await session.execute(read);
          await new Promise((resolve) => setTimeout(resolve, 1_500));
          lateRead = await session.execute(read).catch((error: unknown) => error);
          return "stale";
        });
      await expect(preview).rejects.toMatchObject({ kind: "snapshot-idle-timeout" });
      await expect(advisoryLocks(database)).resolves.toBe(0);
      await expect(
        database.query("select relname from pg_class where relpersistence = 't'"),
      ).resolves.toMatchObject({ rows: [] });
      await database.transaction(async (save) => {
        await save.query("select pg_advisory_xact_lock(hashtextextended('Task', 0))");
      });
      await expect
        .poll(() => lateRead, { timeout: 3_000 })
        .toMatchObject({
          kind: "snapshot-idle-timeout",
        });
    } finally {
      await database.close();
    }
  }, 60_000);
});

describe("PostgreSQL preview snapshot after a save that rewrote a table", () => {
  it("reads the table empty with the shape lock taken inside the transaction, and whole with the session lock", async () => {
    const database = await openPostgresTestDatabase();
    try {
      await database.exec("create table public.task (id text primary key, title text)");
      await database.exec("insert into public.task values ('1', 'one'), ('2', 'two')");
      const view = "create temp view task as select id, title from public.task";
      const read = "select id, title from task order by id";
      const waitingLocks = async () =>
        Number(
          (
            await database.query<{ n: string }>(
              "select count(*) as n from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database()) and not granted",
            )
          ).rows[0]!.n,
        );
      /**
       * A save as activation runs one: the entity's shape lock held exclusively while it rewrites
       * the table. `preview` starts while it holds the lock, and the save commits once the preview
       * waits on it.
       */
      const afterRewrite = (preview: () => Promise<readonly unknown[]>) =>
        database.session(async (save) => {
          await save.query("begin");
          await save.query("select pg_advisory_xact_lock(hashtextextended('Task', 0))");
          await save.query(
            "alter table public.task alter column title type text using title || ''",
          );
          const reading = preview();
          await expect.poll(waitingLocks).toBe(1);
          await save.query("commit");
          return reading;
        });

      // The negative control: the lock inside a REPEATABLE READ transaction. Its first statement
      // fixes the snapshot before the lock is granted, the view binds to the rewritten table, and
      // the rows the snapshot sees there are none: a silent wrong read.
      const inside = await afterRewrite(() =>
        database.session(async (client) => {
          await client.query("begin isolation level repeatable read");
          try {
            await client.query("select pg_advisory_xact_lock_shared(hashtextextended('Task', 0))");
            await client.query(view);
            return (await client.query(read)).rows;
          } finally {
            await client.query("rollback");
          }
        }),
      );
      expect(inside).toEqual([]);

      // The port's preview takes the lock at session level before BEGIN.
      const port = database.port();
      const session = await afterRewrite(() =>
        port.previewSnapshot(
          { shapeLocks: ["Task"], temporary: [view] },
          async (preview) =>
            (await preview.execute({ sql: read, params: [], result: "rows" })).rows,
        ),
      );
      expect(session).toEqual([
        { id: "1", title: "one" },
        { id: "2", title: "two" },
      ]);
      await expect(waitingLocks()).resolves.toBe(0);
      await expect(
        database.query(
          "select count(*)::int as n from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())",
        ),
      ).resolves.toMatchObject({ rows: [{ n: 0 }] });
    } finally {
      await database.close();
    }
  }, 60_000);
});

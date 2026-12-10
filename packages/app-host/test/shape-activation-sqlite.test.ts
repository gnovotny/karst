/**
 * The accepted-activation lifecycle on SQLite, with no Docker. `physical-change-journal.test.ts` holds
 * the Postgres side in the slow lane, with what only Postgres has: `pg_catalog` introspection, the
 * schema-state comment and a superseded index to converge. This file holds the rules of the lifecycle,
 * which are the same on both engines.
 */
import type { EntityStatement } from "@karst/nf-core";
import {
  identityCompatibleTransition,
  projectShape,
  type ActivationInput,
  type ShapeProjection,
} from "@karst/db/shape";
import { emitShapeTransition } from "@karst/db/shape/generation";
import { runChangeStreamReaderContract } from "@karst/server-operation/query/testing/change-stream-contract-suite";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import type { DatabasePort } from "../src/database-port.js";
import {
  createPhysicalDatabaseBinder,
  createShapePhysicalDatabaseBinder,
  PROJECT_CHANGE_JOURNAL_ID,
  type PhysicalDatabase,
} from "../src/physical-database.js";
import {
  preflightProductionProjectShapeActivation,
  runProductionProjectShapeLifecycle,
} from "../src/shape-activation.js";
import {
  createShapeDatabaseCleanupBinding,
  createShapeDatabaseTransactionBinding,
  startProductionProjectShape,
} from "../src/shape-database.js";
import { runShapePhysicalDatabaseContract } from "./fixtures/shape-physical-database-contract.js";
import { entity, openSqlite, S, type TestDatabase } from "./fixtures/shape-undo-project.js";

type ChangeReader = PhysicalDatabase;

const ROW_ID = "00000000-0000-8000-8000-000000000001";
const O = { ...S, optional: true } as const;
const TENANT = "tenant-1";
const selector = (seq: number) => {
  const hex = seq.toString(16).padStart(32, "0");
  return Object.freeze({
    head: Object.freeze({
      sessionId: "session-1",
      walEpoch: "epoch-1",
      seq,
      projectId: "npr2_b3:00000000000000000000000000000001",
    }),
    acceptedRevisionId: `apr2_b3:${hex}` as const,
    acceptedRecordId: `aprr3_b3:${hex}` as const,
  });
};
const FIRST = selector(1);
const SECOND = selector(2);
const THIRD = selector(3);

const TASK = entity("Task", { title: S });
const TASK_TAGGED = entity("Task", { title: S, tag: O });
const PROJECT = entity("Project", { name: S });
const TASK_V1 = { entity: "Task", ordinal: 0, contentId: "task-v1" };
const FAULT = { code: "KST_DATABASE_EXECUTION_FAILED" };
const reason = (value: string) => ({
  code: "KST_DATABASE_EXECUTION_FAILED",
  repair: { params: { reason: value } },
});
const SQLITE_COMMITTED = { transaction: { kind: "sqlite-seq" } };

const first = (moduleId: string, shapes = [TASK_V1]): ActivationInput => ({
  tenantId: TENANT,
  moduleId,
  acceptedSelector: FIRST,
  shapes,
});

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const opened = async () => {
  const database = await openSqlite();
  cleanups.push(() => database.close());
  return database;
};

/** A port that counts the transactions opened on it. */
function counting(port: DatabasePort) {
  const counted = {
    opened: 0,
    port: Object.freeze({
      ...port,
      transaction: ((callback: never, options: never) => {
        counted.opened += 1;
        return port.transaction(callback, options);
      }) as DatabasePort["transaction"],
    }),
  };
  return counted;
}

/** One lifecycle run: `versions` answers an accepted prior version, one entity list answers all. */
const lifecycle = (
  port: DatabasePort,
  entities: readonly EntityStatement[],
  activeVersion: string,
  activationInput?: ActivationInput,
  options: {
    readonly versions?:
      | Readonly<Record<string, readonly EntityStatement[]>>
      | readonly EntityStatement[];
    readonly priorEntities?: readonly EntityStatement[];
    readonly unreadable?: true;
  } = {},
) =>
  runProductionProjectShapeLifecycle({
    port,
    projection: projectShape(entities),
    tenantId: TENANT,
    activeVersion,
    readVersionEntities: async (version) => {
      if (options.unreadable) return undefined;
      const known = options.versions ?? entities;
      return Array.isArray(known)
        ? (known as readonly EntityStatement[])
        : (known as Readonly<Record<string, readonly EntityStatement[]>>)[version];
    },
    ...(options.priorEntities === undefined ? {} : { priorEntities: options.priorEntities }),
    ...(activationInput === undefined ? {} : { activationInput }),
  });

const binding = (port: DatabasePort, entities: readonly EntityStatement[]) =>
  createShapeDatabaseTransactionBinding(port, projectShape(entities));

const composed = async (
  prior: readonly EntityStatement[],
  projection: ShapeProjection,
  input: ActivationInput,
) => ({
  input,
  transition: {
    kind: "compatible" as const,
    packet: (await emitShapeTransition(prior, [], [], projection, [], [], "sqlite")).packet,
  },
});

const columns = async (database: TestDatabase, table: string) =>
  (await database.query(`select name from pragma_table_xinfo('${table}')`)).map(({ name }) => name);
const hasTable = async (database: TestDatabase, table: string) =>
  (await database.query(`select 1 from sqlite_schema where type = 'table' and name = $1`, [table]))
    .length === 1;
const activations = (database: TestDatabase) =>
  database.query(
    `select "moduleId", "acceptedRevisionId" from karst.version_activations order by "activatedSeq"`,
  );
const shapes = (database: TestDatabase) =>
  database.query(
    `select "entity", "ordinal", "contentId" from karst.shape_registry order by "contentId"`,
  );
const facts = (database: TestDatabase) => database.query(`select * from karst.change_facts`);

describe("bootstrap on sqlite", () => {
  it("realizes the project's tables without a change fact", async () => {
    const database = await opened();
    await binding(database.port(), [TASK]).bootstrap();
    await expect(hasTable(database, "task")).resolves.toBe(true);
    await expect(facts(database)).resolves.toEqual([]);
    await expect(database.query(`select * from karst.change_stream_heads`)).resolves.toEqual([]);
  }, 30_000);

  it("refuses a database missing a Karst table without filling the gap", async () => {
    const database = await opened();
    await database.exec(`create table karst.version_activations ("tenantId" text not null) strict`);
    await expect(binding(database.port(), [TASK]).bootstrap()).rejects.toMatchObject(FAULT);
    await expect(hasTable(database, "task")).resolves.toBe(false);
  }, 30_000);

  it("refuses an existing table whose physical contract drifted", async () => {
    const database = await opened();
    const task = binding(database.port(), [TASK]);
    await task.bootstrap();
    await database.exec(`alter table task rename column title to old`);
    await database.exec(`alter table task add column title real`);
    await expect(task.bootstrap()).rejects.toMatchObject(FAULT);
  }, 30_000);

  it("treats an existing project table as realized without an activation", async () => {
    const database = await opened();
    await database.exec(`create table task (id text primary key, title text not null) strict`);
    const successor = binding(database.port(), [TASK, PROJECT]);
    await expect(successor.canonicalDatabaseKind()).resolves.toBe("realized");
    await expect(successor.bootstrap()).rejects.toMatchObject(
      reason("canonical-database-realized"),
    );
    await expect(hasTable(database, "project")).resolves.toBe(false);
  }, 30_000);

  it("refuses a successor projection once the catalog is realized", async () => {
    const database = await opened();
    await startProductionProjectShape(database.port(), projectShape([TASK]));
    await expect(binding(database.port(), [TASK, PROJECT]).bootstrap()).rejects.toMatchObject(
      reason("canonical-database-realized"),
    );
    await expect(hasTable(database, "project")).resolves.toBe(false);
  }, 30_000);
});

describe("the catalog on sqlite", () => {
  it("refuses use after settlement", async () => {
    const database = await opened();
    const port = database.port();
    const projection = projectShape([TASK]);
    await createShapeDatabaseTransactionBinding(port, projection).bootstrap();
    let escaped!: Awaited<ReturnType<ReturnType<typeof createShapePhysicalDatabaseBinder>["bind"]>>;
    await port.transaction(async (session) => {
      escaped = await createShapePhysicalDatabaseBinder(projection, async () => {}).bind(session);
    });
    await expect(escaped.catalog.readEntityRegistry("Task")).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { phase: "session-scope", reason: "session-refusal" } },
    });
  }, 30_000);
});

describe("an activation on sqlite", () => {
  it("emits a changed table's shape fact and wakes only after commit", async () => {
    const database = await opened();
    const seen: Array<{ position: string; visible: number }> = [];
    let waking = Promise.resolve();
    const wakes = (cursor: { readonly position: string }) => {
      // A second connection sees only what committed.
      waking = facts(database).then((rows) => {
        seen.push({ position: cursor.position, visible: rows.length });
      });
    };
    const task = binding(database.port(), [TASK]);
    await task.bootstrap();
    await task.activate(first("module-first"), {
      kind: "compatible" as const,
      packet: identityCompatibleTransition(projectShape([TASK])),
    });
    const successor: ActivationInput = {
      tenantId: TENANT,
      moduleId: "module-tagged",
      acceptedSelector: SECOND,
      expectedPriorActivation: { moduleId: "module-first", acceptedSelector: FIRST },
      shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v2" }],
    };
    const { transition } = await composed([TASK], projectShape([TASK_TAGGED]), successor);
    await createShapeDatabaseTransactionBinding(
      database.port(),
      projectShape([TASK_TAGGED]),
      wakes,
    ).activate(successor, transition);
    await waking;
    expect(seen).toEqual([{ position: "1", visible: 1 }]);
    await expect(
      database.query(`select ordinal, kind, scope from karst.change_facts where "streamId"=$1`, [
        PROJECT_CHANGE_JOURNAL_ID,
      ]),
    ).resolves.toEqual([{ ordinal: 0, kind: "shape", scope: "table:task" }]);
  }, 30_000);

  it("emits no fact and no wake for a successor that changes no table", async () => {
    const database = await opened();
    const projection = projectShape([TASK]);
    const wakes = vi.fn();
    const task = createShapeDatabaseTransactionBinding(database.port(), projection, wakes);
    await task.bootstrap();
    const identity = {
      kind: "compatible" as const,
      packet: identityCompatibleTransition(projection),
    };
    await task.activate(first("module-first"), identity);
    await task.activate(
      {
        tenantId: TENANT,
        moduleId: "module-successor",
        acceptedSelector: SECOND,
        expectedPriorActivation: { moduleId: "module-first", acceptedSelector: FIRST },
        shapes: [TASK_V1],
      },
      identity,
    );
    expect(wakes).not.toHaveBeenCalled();
    await expect(facts(database)).resolves.toEqual([]);
    // Another declaration with the same physical table (an access rule, a relation): its table.
    await task.activate(
      {
        tenantId: TENANT,
        moduleId: "module-declared",
        acceptedSelector: THIRD,
        expectedPriorActivation: { moduleId: "module-successor", acceptedSelector: SECOND },
        shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v1-declared" }],
      },
      identity,
    );
    expect(wakes).toHaveBeenCalledTimes(1);
    await expect(
      database.query(`select kind, scope from karst.change_facts where "streamId"=$1`, [
        PROJECT_CHANGE_JOURNAL_ID,
      ]),
    ).resolves.toEqual([{ kind: "shape", scope: "table:task" }]);
  }, 30_000);

  it("applies a Kit-issued packet with its activation rows", async () => {
    const database = await opened();
    await binding(database.port(), [TASK]).bootstrap();
    const { transition } = await composed([TASK], projectShape([TASK_TAGGED]), first("module-2"));
    await expect(
      binding(database.port(), [TASK_TAGGED]).activate(
        first("module-2", [{ entity: "Task", ordinal: 0, contentId: "task-v2" }]),
        transition,
      ),
    ).resolves.toMatchObject(SQLITE_COMMITTED);
    await expect(activations(database)).resolves.toMatchObject([{ moduleId: "module-2" }]);
    await expect(shapes(database)).resolves.toMatchObject([
      { entity: "Task", contentId: "task-v2" },
    ]);
    await expect(columns(database, "task")).resolves.toContain("tag");
  }, 30_000);

  it("refuses a packet bound to another projection and rolls back", async () => {
    const database = await opened();
    await binding(database.port(), [TASK]).bootstrap();
    const { transition } = await composed([TASK], projectShape([TASK_TAGGED]), first("module-2"));
    const other = entity("Task", {
      title: S,
      priority: { type: { kind: "number" }, optional: true },
    });
    await expect(
      binding(database.port(), [other]).activate(first("module-refused"), transition),
    ).rejects.toMatchObject(FAULT);
    await expect(activations(database)).resolves.toEqual([]);
    await expect(shapes(database)).resolves.toEqual([]);
    await expect(columns(database, "task")).resolves.not.toContain("tag");
  }, 30_000);

  it("refuses an unadmitted transition before writing", async () => {
    const database = await opened();
    const task = binding(database.port(), [TASK]);
    await task.bootstrap();
    await expect(
      task.activate(first("module-refused"), { kind: "none" } as never),
    ).rejects.toMatchObject(reason("unadmitted-transition"));
    await expect(activations(database)).resolves.toEqual([]);
    await expect(shapes(database)).resolves.toEqual([]);
  }, 30_000);

  it("creates a successor table from an additive packet, with no change fact", async () => {
    const database = await opened();
    const port = database.port();
    await startProductionProjectShape(port, projectShape([TASK]));
    const successor = projectShape([TASK, PROJECT]);
    const activation = await composed(
      [TASK],
      successor,
      first("module-add-entity", [
        TASK_V1,
        { entity: "Project", ordinal: 0, contentId: "project-v1" },
      ]),
    );
    await expect(startProductionProjectShape(port, successor, activation)).resolves.toMatchObject(
      SQLITE_COMMITTED,
    );
    await expect(hasTable(database, "project")).resolves.toBe(true);
    await expect(facts(database)).resolves.toEqual([]);
  }, 30_000);

  it("rolls a failed successor back before any record", async () => {
    const database = await opened();
    const port = database.port();
    await startProductionProjectShape(port, projectShape([TASK]));
    const next = projectShape([TASK_TAGGED]);
    const activation = await composed(
      [TASK],
      next,
      first("module-failed", [{ entity: "Task", ordinal: 0, contentId: "task-v2" }]),
    );
    await database.exec(`alter table task add column extra text`);
    await expect(startProductionProjectShape(port, next, activation)).rejects.toMatchObject(FAULT);
    await expect(activations(database)).resolves.toEqual([]);
    await expect(columns(database, "task")).resolves.not.toContain("tag");
  }, 30_000);

  it("refuses an injected tenant or module mismatch before any transaction", async () => {
    const database = await opened();
    const observed = counting(database.port());
    await expect(
      lifecycle(observed.port, [TASK], "module-v1", {
        ...first("module-v1"),
        tenantId: "other-tenant",
      }),
    ).rejects.toMatchObject(reason("activation-tenant-mismatch"));
    await expect(
      lifecycle(observed.port, [TASK], "module-v1", first("module-other")),
    ).rejects.toMatchObject(reason("activation-module-mismatch"));
    expect(observed.opened).toBe(0);
  }, 30_000);

  it("refuses a first boot with no accepted selector, and writes nothing", async () => {
    const database = await opened();
    await expect(lifecycle(database.port(), [TASK], "module-first")).rejects.toMatchObject(
      reason("missing-successor-activation-input"),
    );
    await expect(hasTable(database, "task")).resolves.toBe(false);
    await expect(hasTable(database, "karst_version_activations")).resolves.toBe(false);
  }, 30_000);

  it("completes first activation on a realized catalog with no activations", async () => {
    const database = await opened();
    await binding(database.port(), [TASK]).bootstrap();
    await expect(activations(database)).resolves.toEqual([]);
    await expect(
      lifecycle(database.port(), [TASK], "module-first", first("module-first")),
    ).resolves.toMatchObject(SQLITE_COMMITTED);
    await expect(activations(database)).resolves.toMatchObject([{ moduleId: "module-first" }]);
    await expect(facts(database)).resolves.toEqual([]);
  }, 30_000);

  it("refuses a realized catalog with no activations when no selector came", async () => {
    const database = await opened();
    await binding(database.port(), [TASK]).bootstrap();
    await expect(lifecycle(database.port(), [TASK], "module-first")).rejects.toMatchObject(
      reason("missing-successor-activation-input"),
    );
    await expect(activations(database)).resolves.toEqual([]);
  }, 30_000);
});

describe("a successor on sqlite", () => {
  const prior = async (
    entities: readonly EntityStatement[] = [TASK],
    moduleId = "module-prior",
  ) => {
    const database = await opened();
    await lifecycle(database.port(), entities, moduleId, first(moduleId));
    return database;
  };
  const after = (moduleId: string, contentId: string, ordinal = 1): ActivationInput => ({
    tenantId: TENANT,
    moduleId,
    acceptedSelector: SECOND,
    expectedPriorActivation: { moduleId: "module-prior", acceptedSelector: FIRST },
    shapes: [{ entity: "Task", ordinal, contentId }],
  });

  it("refuses when accepted activation input is missing", async () => {
    const database = await prior();
    await expect(
      lifecycle(database.port(), [TASK_TAGGED], "module-successor", undefined, {
        versions: { "module-prior": [TASK] },
      }),
    ).rejects.toMatchObject(reason("missing-successor-activation-input"));
    await expect(
      binding(database.port(), [TASK]).latestAcceptedActivation(TENANT),
    ).resolves.toMatchObject({ moduleId: "module-prior" });
    await expect(columns(database, "task")).resolves.not.toContain("tag");
  }, 30_000);

  it("records a unique activation and shape for an identical schema", async () => {
    const database = await prior();
    await expect(
      lifecycle(
        database.port(),
        [TASK],
        "module-successor",
        after("module-successor", "task-v1-successor"),
        {
          versions: { "module-prior": [TASK], "module-successor": [TASK] },
        },
      ),
    ).resolves.toMatchObject(SQLITE_COMMITTED);
    await expect(activations(database)).resolves.toMatchObject([
      { moduleId: "module-prior" },
      { moduleId: "module-successor" },
    ]);
    await expect(shapes(database)).resolves.toMatchObject([
      { entity: "Task", contentId: "task-v1" },
      { entity: "Task", contentId: "task-v1-successor" },
    ]);
  }, 30_000);

  it("writes a live unchanged successor's row and fact after its reply, in order", async () => {
    const database = await prior();
    const deferred = async (input: ActivationInput) => {
      let write: (() => Promise<unknown>) | undefined;
      await expect(
        runProductionProjectShapeLifecycle({
          port: database.port(),
          projection: projectShape([TASK]),
          tenantId: TENANT,
          activeVersion: input.moduleId,
          readVersionEntities: async () => [TASK],
          priorEntities: [TASK],
          activationInput: input,
          deferUnchangedActivation: (row) => {
            write = row;
          },
        }),
      ).resolves.toBeUndefined();
      return write!;
    };
    const successor = (moduleId: string, acceptedSelector: typeof FIRST, prior: string) => ({
      tenantId: TENANT,
      moduleId,
      acceptedSelector,
      expectedPriorActivation: {
        moduleId: prior,
        acceptedSelector: prior === "module-prior" ? FIRST : SECOND,
        shapes: [TASK_V1],
      },
      shapes: [TASK_V1],
    });
    // Both read the same predecessor before either row is written.
    const second = await deferred(successor("module-second", SECOND, "module-prior"));
    const stale = await deferred(successor("module-stale", selector(4), "module-prior"));
    await expect(second()).resolves.toMatchObject(SQLITE_COMMITTED);
    await expect(stale()).rejects.toMatchObject(reason("conflicting-version-activation-selector"));
    await expect(second()).resolves.toMatchObject(SQLITE_COMMITTED);
    await (
      await deferred(successor("module-third", THIRD, "module-second"))
    )();
    await expect(activations(database)).resolves.toMatchObject([
      { moduleId: "module-prior" },
      { moduleId: "module-second" },
      { moduleId: "module-third" },
    ]);
    // An unchanged successor changes no table: no shape fact; the registry keeps its one row.
    await expect(facts(database)).resolves.toEqual([]);
    await expect(shapes(database)).resolves.toHaveLength(1);
  }, 30_000);

  it("refuses an identical schema without a selector, and writes nothing", async () => {
    const database = await prior();
    const before = [await activations(database), await shapes(database)];
    await expect(
      lifecycle(database.port(), [TASK], "module-successor", undefined, {
        versions: { "module-prior": [TASK] },
      }),
    ).rejects.toMatchObject(reason("missing-successor-activation-input"));
    expect([await activations(database), await shapes(database)]).toEqual(before);
  }, 30_000);

  it("no-ops a sticky empty-to-target packet on a realized restart", async () => {
    const database = await opened();
    const projection = projectShape([TASK]);
    const input = first("module-sticky");
    const { transition } = await composed([], projection, input);
    const run = () =>
      runProductionProjectShapeLifecycle({
        port: database.port(),
        projection,
        tenantId: TENANT,
        activeVersion: input.moduleId,
        readVersionEntities: async () => [TASK],
        activationInput: input,
        activation: { transition },
      });
    await run();
    await expect(run()).resolves.toBeUndefined();
    await expect(activations(database)).resolves.toMatchObject([{ moduleId: "module-sticky" }]);
    await expect(hasTable(database, "task")).resolves.toBe(true);
  }, 30_000);

  it("retries an identity packet for the same version without a duplicate row", async () => {
    const database = await prior([TASK], "module-identity");
    await expect(
      binding(database.port(), [TASK]).activate(first("module-identity"), {
        kind: "compatible",
        packet: identityCompatibleTransition(projectShape([TASK])),
      }),
    ).resolves.toMatchObject(SQLITE_COMMITTED);
    await expect(activations(database)).resolves.toMatchObject([{ moduleId: "module-identity" }]);
    await expect(shapes(database)).resolves.toMatchObject([{ entity: "Task" }]);
  }, 30_000);

  it("records a same-module occurrence and refuses a stale predecessor", async () => {
    const database = await prior([TASK], "module-conflict");
    const occurrence = (acceptedSelector: ReturnType<typeof selector>): ActivationInput => ({
      tenantId: TENANT,
      moduleId: "module-conflict",
      acceptedSelector,
      expectedPriorActivation: {
        moduleId: "module-conflict",
        acceptedSelector: FIRST,
        shapes: [TASK_V1],
      },
      shapes: [TASK_V1],
    });
    const run = (input: ActivationInput) =>
      lifecycle(database.port(), [TASK], "module-conflict", input, { priorEntities: [TASK] });
    await expect(run(occurrence(SECOND))).resolves.toMatchObject(SQLITE_COMMITTED);
    await expect(shapes(database)).resolves.toHaveLength(1);
    await expect(facts(database)).resolves.toEqual([]);
    await expect(run(occurrence(THIRD))).rejects.toMatchObject(
      reason("conflicting-version-activation-selector"),
    );
    await expect(activations(database)).resolves.toMatchObject([
      { acceptedRevisionId: FIRST.acceptedRevisionId },
      { acceptedRevisionId: SECOND.acceptedRevisionId },
    ]);
  }, 30_000);

  it("keeps recaptured records sharing one head and revision, replaying no schema or data", async () => {
    const original = first("module-recaptured");
    const database = await prior([TASK], original.moduleId);
    const port = database.port();
    await database.query(`insert into task (id, title) values ($1, 'keep')`, [ROW_ID]);
    const before = [await shapes(database), await facts(database)];
    const recaptured: ActivationInput = {
      ...original,
      acceptedSelector: { ...FIRST, acceptedRecordId: SECOND.acceptedRecordId },
      expectedPriorActivation: {
        moduleId: original.moduleId,
        acceptedSelector: original.acceptedSelector,
        shapes: original.shapes,
      },
    };
    const task = binding(port, [TASK]);
    const transition = {
      kind: "compatible" as const,
      packet: identityCompatibleTransition(projectShape([TASK])),
    };
    const run = (input: ActivationInput) =>
      lifecycle(port, [TASK], input.moduleId, input, { priorEntities: [TASK] });
    await expect(
      preflightProductionProjectShapeActivation({
        port,
        tenantId: TENANT,
        activeVersion: original.moduleId,
        entities: [TASK],
        activationInput: recaptured,
      }),
    ).resolves.toBeUndefined();
    const count = await activations(database);
    await expect(
      task.activate(
        {
          ...recaptured,
          expectedPriorActivation: {
            ...recaptured.expectedPriorActivation!,
            acceptedSelector: THIRD,
          },
        },
        transition,
      ),
    ).rejects.toMatchObject(reason("conflicting-version-activation-selector"));
    await expect(activations(database)).resolves.toEqual(count);
    await expect(run(recaptured)).resolves.toMatchObject(SQLITE_COMMITTED);
    // An exact record retry ignores its now-stale predecessor at both entry points.
    await expect(task.activate(recaptured, transition)).resolves.toMatchObject(SQLITE_COMMITTED);
    await expect(run(recaptured)).resolves.toBeUndefined();
    await expect(run({ ...original, viewMode: "historical" })).resolves.toBeUndefined();
    for (const input of [original, recaptured]) {
      await expect(
        task.exactAcceptedActivation(input.tenantId, input.acceptedSelector.acceptedRecordId),
      ).resolves.toEqual({ moduleId: input.moduleId, acceptedSelector: input.acceptedSelector });
    }
    await expect(task.latestAcceptedActivation(TENANT)).resolves.toEqual({
      moduleId: recaptured.moduleId,
      acceptedSelector: recaptured.acceptedSelector,
    });
    expect([await shapes(database), await facts(database)]).toEqual(before);
    await expect(database.query(`select title from task`)).resolves.toEqual([{ title: "keep" }]);
  }, 30_000);

  it("does not take a candidate entity subset as a retry or a metadata-only reuse", async () => {
    const task = entity("Task", { title: S, legacy: O });
    const shapesOfBoth = [{ entity: "Project", ordinal: 0, contentId: "project-v1" }, TASK_V1];
    const database = await opened();
    const port = database.port();
    const input = first("module-subset", shapesOfBoth);
    await lifecycle(port, [task, PROJECT], "module-subset", input);
    await expect(binding(port, [task, PROJECT]).readCurrentShapeRoster()).resolves.toMatchObject(
      shapesOfBoth,
    );
    await expect(
      preflightProductionProjectShapeActivation({
        port,
        tenantId: TENANT,
        activeVersion: "module-subset",
        entities: [task],
        activationInput: first("module-subset"),
      }),
    ).rejects.toMatchObject(reason("conflicting-version-activation-projection"));
    const subset = projectShape([task]);
    await expect(
      binding(port, [task]).activate(first("module-subset"), {
        kind: "compatible",
        packet: identityCompatibleTransition(subset),
      }),
    ).rejects.toMatchObject(reason("conflicting-version-activation-projection"));
    await expect(
      lifecycle(
        port,
        [TASK, PROJECT],
        "module-subset",
        {
          tenantId: TENANT,
          moduleId: "module-subset",
          acceptedSelector: SECOND,
          expectedPriorActivation: {
            moduleId: "module-subset",
            acceptedSelector: FIRST,
            shapes: shapesOfBoth,
          },
          shapes: [shapesOfBoth[0]!, { entity: "Task", ordinal: 1, contentId: "task-v2" }],
        },
        { priorEntities: [task] },
      ),
    ).rejects.toMatchObject(reason("authoritative-prior-version-unreadable"));
    await expect(database.query(`select * from karst.retained_storage`)).resolves.toEqual([]);
    await expect(columns(database, "task")).resolves.toContain("legacy");
    await expect(activations(database)).resolves.toMatchObject([
      { acceptedRevisionId: FIRST.acceptedRevisionId },
    ]);
    await expect(hasTable(database, "project")).resolves.toBe(true);
  }, 30_000);

  it("refuses reuse of an accepted record with a different selector or module", async () => {
    const original = first("module-first");
    const database = await prior([TASK], original.moduleId);
    const port = database.port();
    const before = await database.query(`select * from karst.version_activations`);
    const conflicting: ActivationInput[] = [
      { ...original, moduleId: "module-other" },
      {
        ...original,
        acceptedSelector: { ...FIRST, acceptedRevisionId: SECOND.acceptedRevisionId },
      },
      ...Object.entries({
        sessionId: "other-session",
        walEpoch: "other-epoch",
        seq: 2,
        projectId: SECOND.acceptedRevisionId.replace("apr2_", "npr2_"),
      }).map(([key, value]) => ({
        ...original,
        acceptedSelector: { ...FIRST, head: { ...FIRST.head, [key]: value } },
      })),
    ] as ActivationInput[];
    const fault = reason("conflicting-version-activation-selector");
    for (const input of conflicting) {
      await expect(
        preflightProductionProjectShapeActivation({
          port,
          tenantId: TENANT,
          activeVersion: input.moduleId,
          entities: [TASK],
          activationInput: input,
        }),
      ).rejects.toMatchObject(fault);
      await expect(lifecycle(port, [TASK], input.moduleId, input)).rejects.toMatchObject(fault);
      await expect(
        binding(port, [TASK]).activate(input, {
          kind: "compatible",
          packet: identityCompatibleTransition(projectShape([TASK])),
        }),
      ).rejects.toMatchObject(fault);
    }
    await expect(database.query(`select * from karst.version_activations`)).resolves.toEqual(
      before,
    );
  }, 30_000);

  it("applies an additive occurrence of a reused module, and restarts on it", async () => {
    const database = await prior([TASK], "module-same");
    const port = database.port();
    await startProductionProjectShape(port, projectShape([TASK_TAGGED]));
    const successor: ActivationInput = {
      tenantId: TENANT,
      moduleId: "module-same",
      acceptedSelector: SECOND,
      expectedPriorActivation: {
        moduleId: "module-same",
        acceptedSelector: FIRST,
        shapes: [TASK_V1],
      },
      shapes: [{ entity: "Task", ordinal: 1, contentId: "task-v2" }],
    };
    const preflight = (activationInput: ActivationInput) =>
      preflightProductionProjectShapeActivation({
        port,
        tenantId: TENANT,
        activeVersion: "module-same",
        entities: [TASK_TAGGED],
        activationInput,
      });
    await expect(
      preflight({ ...first("module-same"), shapes: successor.shapes }),
    ).rejects.toMatchObject(reason("conflicting-version-activation-projection"));
    await expect(preflight(successor)).resolves.toBeUndefined();
    await expect(
      lifecycle(port, [TASK_TAGGED], "module-same", successor, { versions: [TASK] }),
    ).rejects.toMatchObject(reason("authoritative-prior-version-unreadable"));
    await expect(activations(database)).resolves.toMatchObject([
      { acceptedRevisionId: FIRST.acceptedRevisionId },
    ]);
    await expect(columns(database, "task")).resolves.not.toContain("tag");

    await expect(
      lifecycle(port, [TASK_TAGGED], "module-same", successor, {
        versions: [TASK],
        priorEntities: [TASK],
      }),
    ).resolves.toMatchObject(SQLITE_COMMITTED);
    await expect(activations(database)).resolves.toMatchObject([
      { acceptedRevisionId: FIRST.acceptedRevisionId },
      { acceptedRevisionId: SECOND.acceptedRevisionId },
    ]);
    await expect(shapes(database)).resolves.toMatchObject([
      { ordinal: 0, contentId: "task-v1" },
      { ordinal: 1, contentId: "task-v2" },
    ]);
    await expect(columns(database, "task")).resolves.toContain("tag");
    await expect(
      binding(port, [TASK_TAGGED]).latestAcceptedActivation(TENANT),
    ).resolves.toMatchObject({ moduleId: "module-same", acceptedSelector: SECOND });
    const beforeRestart = await facts(database);
    expect(beforeRestart).toMatchObject([{ kind: "shape", scope: "table:task" }]);
    await startProductionProjectShape(port, projectShape([TASK_TAGGED]));
    await expect(facts(database)).resolves.toEqual(beforeRestart);
  }, 30_000);

  it("retains a removed field for an occurrence reusing the module, and keeps its row", async () => {
    const initial = entity("Todo", { title: S });
    const additive = entity("Todo", { title: S, note: O });
    const V1 = { entity: "Todo", ordinal: 0, contentId: "todo-v1" };
    const V2 = { entity: "Todo", ordinal: 1, contentId: "todo-v2" };
    const database = await opened();
    const port = database.port();
    await lifecycle(port, [initial], "module-removal", first("module-removal", [V1]));
    const occurrence = (
      acceptedSelector: ReturnType<typeof selector>,
      priorSelector: ReturnType<typeof selector>,
      priorShape: typeof V1,
      shape: typeof V1,
    ): ActivationInput => ({
      tenantId: TENANT,
      moduleId: "module-removal",
      acceptedSelector,
      expectedPriorActivation: {
        moduleId: "module-removal",
        acceptedSelector: priorSelector,
        shapes: [priorShape],
      },
      shapes: [shape],
    });
    await lifecycle(port, [additive], "module-removal", occurrence(SECOND, FIRST, V1, V2), {
      versions: [initial],
      priorEntities: [initial],
    });
    await database.query(`insert into todo (id, title, note) values ($1, 'one', 'keep')`, [ROW_ID]);
    await expect(
      lifecycle(port, [initial], "module-removal", occurrence(THIRD, SECOND, V2, V1), {
        versions: [additive],
        priorEntities: [additive],
      }),
    ).resolves.toMatchObject(SQLITE_COMMITTED);
    await expect(activations(database)).resolves.toMatchObject([
      { acceptedRevisionId: FIRST.acceptedRevisionId },
      { acceptedRevisionId: SECOND.acceptedRevisionId },
      { acceptedRevisionId: THIRD.acceptedRevisionId },
    ]);
    await expect(database.query(`select note from todo where id=$1`, [ROW_ID])).resolves.toEqual([
      { note: "keep" },
    ]);
    await expect(
      createShapeDatabaseCleanupBinding(port, projectShape([initial])).list(),
    ).resolves.toMatchObject([{ entity: "Todo", columns: [{ field: "note", physical: "note" }] }]);
  }, 30_000);

  it("composes the accepted successor and refuses prior entities that disagree with it", async () => {
    const candidate = entity("Task", { title: S, email: O });
    const versions = { "module-prior": [TASK], "module-successor": [TASK_TAGGED] };
    const database = await prior();
    const port = database.port();
    await expect(
      lifecycle(port, [TASK_TAGGED], "module-successor", after("module-successor", "task-v2"), {
        versions,
      }),
    ).resolves.toMatchObject(SQLITE_COMMITTED);
    await expect(columns(database, "task")).resolves.toContain("tag");
    const before = [await activations(database), await shapes(database)];
    await expect(
      lifecycle(
        port,
        [candidate],
        "module-prior",
        {
          tenantId: TENANT,
          moduleId: "module-prior",
          acceptedSelector: THIRD,
          expectedPriorActivation: { moduleId: "module-successor", acceptedSelector: SECOND },
          shapes: [{ entity: "Task", ordinal: 2, contentId: "task-v3" }],
        },
        { versions, priorEntities: [TASK] },
      ),
    ).rejects.toMatchObject(reason("vehicle-failure"));
    expect([await activations(database), await shapes(database)]).toEqual(before);
    const names = await columns(database, "task");
    expect(names).toContain("tag");
    expect(names).not.toContain("email");
    const latest = binding(port, [TASK_TAGGED]);
    await expect(latest.latestAcceptedActivation(TENANT)).resolves.toMatchObject({
      moduleId: "module-successor",
    });
    await expect(latest.latestAcceptedActivation(TENANT, "module-prior")).resolves.toMatchObject({
      moduleId: "module-prior",
    });
  }, 30_000);

  it("retains a removed field and its cleanup plan across a restart", async () => {
    const task = entity("Task", { title: S, legacy: O });
    const database = await prior([task]);
    const port = database.port();
    await expect(
      lifecycle(port, [TASK], "module-open", after("module-open", "task-v2"), {
        versions: { "module-prior": [task], "module-open": [TASK] },
      }),
    ).resolves.toMatchObject(SQLITE_COMMITTED);
    const cleanup = createShapeDatabaseCleanupBinding(port, projectShape([TASK]));
    const stored = await cleanup.list();
    expect(stored).toMatchObject([{ entity: "Task", columns: [{ field: "legacy" }] }]);
    expect(stored[0]!.cleanupId).toEqual(expect.stringMatching(/^rc1_/));
    await startProductionProjectShape(port, projectShape([TASK]));
    await expect(cleanup.list()).resolves.toEqual(stored);
    await expect(columns(database, "task")).resolves.toContain("legacy");
    await expect(binding(port, [TASK]).bootstrap()).rejects.toMatchObject(FAULT);
  }, 30_000);

  it("refuses an unreadable accepted prior version", async () => {
    const database = await prior();
    await expect(
      lifecycle(
        database.port(),
        [TASK_TAGGED],
        "module-successor",
        after("module-successor", "task-v2"),
        {
          unreadable: true,
        },
      ),
    ).rejects.toMatchObject(reason("authoritative-prior-version-unreadable"));
  }, 30_000);

  it("refuses an activation after an out-of-band index drop instead of duplicating rows", async () => {
    const original = first("module-first");
    const database = await prior([TASK], original.moduleId);
    const port = database.port();
    const [unique] = await database.query(
      `select name from sqlite_schema
        where type = 'index' and tbl_name = 'karst_version_activations' and sql like '%UNIQUE%'`,
    );
    await database.exec(`drop index "${String(unique!.name)}"`);
    const before = await database.query(`select * from karst.version_activations`);
    await expect(
      lifecycle(port, [TASK], "module-successor", after("module-successor", "task-v1"), {
        versions: [TASK],
        priorEntities: [TASK],
      }),
    ).rejects.toMatchObject(FAULT);
    await expect(database.query(`select * from karst.version_activations`)).resolves.toEqual(
      before,
    );
    await expect(lifecycle(port, [TASK], original.moduleId, original)).resolves.toBeUndefined();
  }, 30_000);
});

/** One file for the contract suites; each fixture takes its own journal or shape entity. */
let contractDatabase: ReturnType<typeof openSqlite> | undefined;
const contractFixture = () =>
  (contractDatabase ??= (async () => {
    const database = await openSqlite();
    await binding(database.port(), []).bootstrap();
    return database;
  })());
afterAll(async () => {
  await (await contractDatabase)?.close();
});

runChangeStreamReaderContract("SQLite physical journal", {
  make: async () => {
    const database = await contractFixture();
    const port = database.port();
    const suffix = globalThis.crypto.randomUUID();
    const journalId = `contract-journal-${suffix}`;
    const streamId = `contract-incarnation-${suffix}`;
    const binder = createPhysicalDatabaseBinder(projectShape([]));
    await port.transaction(async (session) => {
      await (await binder.bind(session)).initializeChangeJournal(journalId, streamId);
    });
    const group = (position: string) => [journalId, streamId, position];
    const WHERE = `"streamId"=$1 and incarnation=$2 and position=$3`;
    return {
      streamId,
      reader: Object.freeze({
        read: (after?: Parameters<ChangeReader["scanChangeFacts"]>[1]) =>
          port.readSnapshot(async (session) =>
            (await binder.bind(session)).scanChangeFacts(journalId, after),
          ),
      }),
      append: (facts) =>
        port.transaction(async (session) =>
          (await binder.bind(session)).appendChangeFacts(journalId, facts),
        ),
      async duplicate(cursor) {
        await database.query(
          `insert or ignore into karst_change_facts select * from karst_change_facts where ${WHERE}`,
          group(cursor.position),
        );
      },
      async conflictingDuplicate(cursor) {
        await database.query(
          `insert into karst_change_facts ("streamId", incarnation, position, ordinal, kind, scope)
           values ($1, $2, $3, 1, 'row', 'conflicting-table')`,
          group(cursor.position),
        );
      },
      async corruptFact(cursor) {
        await database.query(
          `update karst_change_facts set kind='corrupt' where ${WHERE}`,
          group(cursor.position),
        );
      },
      async remove(cursor) {
        await database.query(
          `delete from karst_change_facts where ${WHERE}`,
          group(cursor.position),
        );
      },
      compactThrough: (cursor) =>
        port.transaction(async (session) => {
          await (await binder.bind(session)).compactChangeFactsThrough(journalId, cursor);
        }),
    };
  },
});

runShapePhysicalDatabaseContract("SQLite physical shape binder", async () => {
  const database = await contractFixture();
  return {
    port: database.port(),
    binder: createShapePhysicalDatabaseBinder(projectShape([]), async () => {}),
    entity: `SqliteShape${globalThis.crypto.randomUUID().replaceAll("-", "")}`,
    transactionKind: "sqlite-seq",
    readRegistry: (name) =>
      database.query(`select "entity", "contentId" from karst.shape_registry where "entity"=$1`, [
        name,
      ]),
  };
});

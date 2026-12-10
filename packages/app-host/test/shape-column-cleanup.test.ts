import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EntityStatement } from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";
import { projectShape, type ActivationInput } from "@karst/db/shape";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RouteEntry } from "../src/artifact.js";
import { createApplicationDatabaseBindingCache } from "../src/application-database-binding.js";
import { createApplicationTransactionRunner } from "../src/application-transaction.js";
import {
  createPGliteDatabasePort,
  type DatabasePort,
  type PGliteDatabaseSource,
} from "../src/database-port.js";
import { moduleDatabaseCapabilityCall } from "../src/module-database.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { runProductionProjectShapeLifecycle } from "../src/shape-activation.js";
import { createShapeDatabaseCleanupBinding } from "../src/shape-database.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";
import { protectedSchemaModule } from "./fixtures/nf.js";
import { openSqlite } from "./fixtures/shape-undo-project.js";
import { openFreshPGlite } from "./fixtures/fresh-pglite.js";

const opened = new Set<() => Promise<void>>();
const vehicles = ["PostgreSQL", "SQLite"] as const;

async function openVehicle(vehicle: (typeof vehicles)[number] = "PostgreSQL"): Promise<{
  readonly database: Pick<PostgresTestDatabase, "query">;
  readonly port: DatabasePort;
}> {
  if (vehicle === "SQLite") {
    const database = await openSqlite();
    opened.add(() => database.close());
    return {
      database: {
        query: (async (sql: string, params?: readonly unknown[]) => ({
          rows: await database.query(sql, params),
        })) as never,
      },
      port: database.port(),
    };
  }
  const database = await openPostgresTestDatabase();
  opened.add(() => database.close());
  return {
    database,
    port: database.port(),
  };
}

function activation(
  moduleId: string,
  ordinal: number,
  contentId: string,
  seq: number,
  prior?: ActivationInput,
): ActivationInput {
  const hex = seq.toString(16).padStart(32, "0");
  return {
    tenantId: "tenant-1",
    moduleId,
    acceptedSelector: {
      head: {
        sessionId: `session-${seq}`,
        walEpoch: "epoch-1",
        seq,
        projectId: "npr2_b3:00000000000000000000000000000001",
      },
      acceptedRevisionId: `apr2_b3:${hex}`,
      acceptedRecordId: `aprr3_b3:${hex}`,
    },
    ...(prior === undefined
      ? {}
      : {
          expectedPriorActivation: {
            moduleId: prior.moduleId,
            acceptedSelector: prior.acceptedSelector,
          },
        }),
    shapes: [{ entity: "Task", ordinal, contentId }],
  };
}

function createShapeLifecycleRunner(
  port: DatabasePort,
  versions: Readonly<Record<string, readonly EntityStatement[]>>,
) {
  let prior: ActivationInput | undefined;
  return async (
    moduleId: string,
    entity: EntityStatement,
    ordinal: number,
    contentId: string,
    seq: number,
  ) => {
    const current = activation(moduleId, ordinal, contentId, seq, prior);
    const result = await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([entity]),
      tenantId: "tenant-1",
      activeVersion: moduleId,
      readVersionEntities: async (version) => versions[version],
      activationInput: current,
    });
    prior = current;
    return result;
  };
}

const source: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: {
    title: { type: { kind: "string" } },
    note: { type: { kind: "string" }, optional: true },
  },
};
const removed: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: { title: { type: { kind: "string" } } },
};
const later: EntityStatement = {
  stmt: "entity",
  name: "Task",
  fields: {
    title: { type: { kind: "string" } },
    tag: { type: { kind: "string" }, optional: true },
  },
};

afterEach(async () => {
  await Promise.all([...opened].map((close) => close()));
  opened.clear();
});

describe("deferred physical column cleanup", () => {
  it.each(vehicles)(
    "%s views an older compatible activation without changing schema or data",
    async (vehicle) => {
      const { database, port } = await openVehicle(vehicle);
      const first = activation("module-a", 0, "task-a", 1);
      const second = activation("module-b", 0, "task-a", 2, first);
      const run = (input: ActivationInput) =>
        runProductionProjectShapeLifecycle({
          port,
          projection: projectShape([source]),
          tenantId: "tenant-1",
          activeVersion: input.moduleId,
          readVersionEntities: async () => [source],
          activationInput: input,
        });
      await run(first);
      await database.query(`insert into public.task (id,title,note) values ($1,$2,$3)`, [
        "00000000-0000-8000-8000-000000000001",
        "one",
        "keep-me",
      ]);
      await run(second);
      const before = await database.query(
        `select count(*)::int as count from karst.version_activations`,
      );
      await expect(run({ ...first, viewMode: "historical" })).resolves.toBeUndefined();
      await expect(
        database.query(`select count(*)::int as count from karst.version_activations`),
      ).resolves.toMatchObject({ rows: before.rows });
      await expect(database.query(`select title,note from public.task`)).resolves.toMatchObject({
        rows: [{ title: "one", note: "keep-me" }],
      });
      await expect(
        run({
          ...first,
          viewMode: "historical",
          shapes: [{ entity: "Task", ordinal: 0, contentId: "wrong" }],
        }),
      ).rejects.toThrow(/shape roster conflicts/u);
      await expect(
        database.query(`select count(*)::int as count from karst.version_activations`),
      ).resolves.toMatchObject({ rows: before.rows });
    },
    30_000,
  );
  it.each(vehicles)(
    "%s treats an exact committed activation as a retry before consulting a predecessor",
    async (vehicle) => {
      const { database, port } = await openVehicle(vehicle);
      const readVersionEntities = vi.fn(async () => [source] as const);
      const lifecycle = {
        port,
        projection: projectShape([source]),
        tenantId: "tenant-1",
        activeVersion: "module-a",
        readVersionEntities,
        activationInput: activation("module-a", 0, "task-a", 1),
      };
      await runProductionProjectShapeLifecycle(lifecycle);
      readVersionEntities.mockClear();

      await expect(runProductionProjectShapeLifecycle(lifecycle)).resolves.toBeUndefined();
      expect(readVersionEntities).not.toHaveBeenCalled();
      await expect(
        database.query(`select count(*)::int as count from karst.version_activations`),
      ).resolves.toMatchObject({ rows: [{ count: 1 }] });
    },
    30_000,
  );

  it.each(vehicles)(
    "%s retains exact values across removal, reversion, later revision, and confirmed cleanup",
    async (vehicle) => {
      const { database, port } = await openVehicle(vehicle);
      const transaction = { kind: vehicle === "SQLite" ? "sqlite-seq" : "pg-lsn" };
      const versions: Record<string, readonly EntityStatement[]> = {
        "module-a": [source],
        "module-b": [removed],
        "module-r": [source],
        "module-b2": [removed],
        "module-c": [later],
      };
      const run = createShapeLifecycleRunner(port, versions);

      await run("module-a", source, 0, "task-a", 1);
      await database.query(`insert into public.task (id,title,note) values ($1,$2,$3)`, [
        "00000000-0000-8000-8000-000000000001",
        "one",
        "keep-me",
      ]);

      await expect(run("module-b", removed, 1, "task-b", 2)).resolves.toMatchObject({
        transaction,
      });
      const cleanupB = createShapeDatabaseCleanupBinding(port, projectShape([removed]));
      const [pending] = await cleanupB.list();
      expect(pending).toEqual({
        revision: 1,
        cleanupId: expect.stringMatching(/^rc1_[0-9a-f]{64}$/u),
        entity: "Task",
        scope: "columns",
        columns: [{ field: "note", physical: "note" }],
      });
      await expect(database.query(`select note from public.task`)).resolves.toMatchObject({
        rows: [{ note: "keep-me" }],
      });

      await expect(run("module-r", source, 0, "task-a", 3)).resolves.toMatchObject({
        transaction,
      });
      await expect(cleanupB.inspect(pending!.cleanupId)).resolves.toBeNull();
      await expect(cleanupB.completed(pending!)).resolves.toBe(false);
      await expect(cleanupB.cleanup(pending!)).rejects.toMatchObject({
        code: "KST_DATA_CHANGE_REFUSED",
        fault: "user",
        repair: {
          id: "review-database-cleanup",
          params: { reason: "stale", cleanupId: pending!.cleanupId },
        },
      });
      await expect(database.query(`select note from public.task`)).resolves.toMatchObject({
        rows: [{ note: "keep-me" }],
      });

      await expect(run("module-b2", removed, 1, "task-b", 4)).resolves.toMatchObject({
        transaction,
      });
      await run("module-c", later, 2, "task-c", 5);
      const cleanupC = createShapeDatabaseCleanupBinding(port, projectShape([later]));
      const [refreshed] = await cleanupC.list();
      // Retaining the column again is a new plan; the reverted one stays dead.
      expect(refreshed).toMatchObject({ entity: "Task", columns: pending!.columns });
      expect(refreshed!.cleanupId).not.toBe(pending!.cleanupId);
      await expect(database.query(`select note from public.task`)).resolves.toMatchObject({
        rows: [{ note: "keep-me" }],
      });

      await expect(
        cleanupC.cleanup(refreshed!, () => {
          throw Object.assign(
            new Error("KST_DATA_CHANGE_OUTCOME_UNKNOWN: workspace basis changed"),
            {
              code: "KST_DATA_CHANGE_OUTCOME_UNKNOWN",
              fault: "system",
            },
          );
        }),
      ).rejects.toMatchObject({ code: "KST_DATA_CHANGE_OUTCOME_UNKNOWN" });
      await expect(cleanupC.inspect(refreshed!.cleanupId)).resolves.toEqual(refreshed);
      await expect(database.query(`select note from public.task`)).resolves.toMatchObject({
        rows: [{ note: "keep-me" }],
      });

      let completion;
      if (vehicle === "PostgreSQL") {
        for (const changedWhileWaiting of [true, false]) {
          let release!: () => void;
          let acquired!: () => void;
          const held = new Promise<void>((resolve) => {
            release = resolve;
          });
          const ready = new Promise<void>((resolve) => {
            acquired = resolve;
          });
          const blocker = port.transaction(async (session) => {
            await session.execute({
              sql: "lock table public.task in row exclusive mode",
              params: [],
              result: "rows",
            });
            acquired();
            await held;
          });
          await ready;
          let workspaceChanged = false;
          const stale = Object.assign(new Error("Saved files changed while cleanup waited."), {
            code: "KST_DATA_CHANGE_REFUSED",
            fault: "user",
            outcome: "stale",
            repair: {
              id: "review-database-cleanup",
              params: {
                component: "project-database-cleanup",
                reason: "stale",
                cleanupId: "",
                operationId: "",
              },
            },
          });
          const queued = cleanupC
            .cleanup(refreshed!, () => {
              if (workspaceChanged) throw stale;
            })
            .then(
              (value) => ({ value }),
              (error) => ({ error }),
            );
          // Observe a real PostgreSQL lock wait, not an arbitrary sleep or mocked queue.
          try {
            await expect
              .poll(
                async () => {
                  const observed = await database.query(`select exists (
            select 1 from pg_stat_activity where datname=current_database()
              and wait_event_type='Lock' and lower(query) like 'lock table %access exclusive mode'
          ) as waiting`);
                  return observed.rows[0]?.waiting;
                },
                { timeout: 5_000, interval: 20 },
              )
              .toBe(true);
            workspaceChanged = changedWhileWaiting;
          } finally {
            release();
            await blocker;
          }
          const outcome = await queued;
          if (changedWhileWaiting) {
            expect(outcome).toHaveProperty("error", stale);
            if ("error" in outcome) expect(outcome.error).toBe(stale);
            await expect(cleanupC.inspect(refreshed!.cleanupId)).resolves.toEqual(refreshed);
            await expect(database.query("select note from public.task")).resolves.toMatchObject({
              rows: [{ note: "keep-me" }],
            });
          } else {
            if ("error" in outcome) throw outcome.error;
            completion = outcome.value;
          }
        }
      } else completion = await cleanupC.cleanup(refreshed!);
      expect(completion).toBe("completed");
      await expect(cleanupC.inspect(refreshed!.cleanupId)).resolves.toBeNull();
      await expect(cleanupC.completed(refreshed!)).resolves.toBe(true);
      await expect(
        database.query(
          vehicle === "SQLite"
            ? `select name as attname from pragma_table_xinfo('task') order by name`
            : `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped
        order by attname`,
        ),
      ).resolves.toMatchObject({
        rows: [{ attname: "id" }, { attname: "tag" }, { attname: "title" }],
      });

      // After cleanup the old declaration is an ordinary new optional field.
      const restored: EntityStatement = {
        ...later,
        fields: { ...later.fields, note: source.fields.note! },
      };
      versions["module-d"] = [restored];
      await expect(run("module-d", restored, 3, "task-d", 6)).resolves.toMatchObject({
        transaction,
      });
      await expect(database.query(`select title,note from public.task`)).resolves.toMatchObject({
        rows: [{ title: "one", note: null }],
      });
    },
    60_000,
  );

  it("recovers a committed PGlite deletion after its reply is lost without repeating DDL", async () => {
    const database = await openFreshPGlite();
    opened.add(() => database.close());
    let loseCleanupReply = false;
    let dropStatements = 0;
    type Session = Parameters<Parameters<PGliteDatabaseSource["transaction"]>[0]>[0];
    const port = createPGliteDatabasePort({
      query: (sql, params, options) => database.query(sql, params, options),
      async transaction<T>(callback: (session: Session) => Promise<T>): Promise<T> {
        let cleanupCommitted = false;
        const value = await database.transaction((transaction) =>
          callback({
            query(sql, params, options) {
              if (/\bdrop\s+column\b[\s\S]*\bnote\b/i.test(sql)) {
                cleanupCommitted = true;
                dropStatements += 1;
              }
              return transaction.query(sql, params, options);
            },
          }),
        );
        if (cleanupCommitted && loseCleanupReply) {
          loseCleanupReply = false;
          throw new Error("cleanup commit reply lost");
        }
        return value;
      },
    });
    const versions: Record<string, readonly EntityStatement[]> = {
      "module-a": [source],
      "module-b": [removed],
    };
    const run = createShapeLifecycleRunner(port, versions);

    await run("module-a", source, 0, "task-a", 1);
    await database.query(`insert into public.task (id,title,note) values ($1,$2,$3)`, [
      "00000000-0000-8000-8000-000000000001",
      "keep-title",
      "delete-note",
    ]);
    await run("module-b", removed, 1, "task-b", 2);

    const cleanup = createShapeDatabaseCleanupBinding(port, projectShape([removed]));
    const [pending] = await cleanup.list();
    expect(pending).toMatchObject({ columns: [{ field: "note" }] });
    loseCleanupReply = true;
    await expect(cleanup.cleanup(pending!)).rejects.toThrow();
    expect(dropStatements).toBe(1);
    await expect(cleanup.inspect(pending!.cleanupId)).resolves.toBeNull();
    await expect(cleanup.completed(pending!)).resolves.toBe(true);
    await expect(database.query(`select title from public.task`)).resolves.toMatchObject({
      rows: [{ title: "keep-title" }],
    });
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
        where attrelid='public.task'::regclass and attnum > 0 and not attisdropped`,
      ),
    ).resolves.toMatchObject({ rows: expect.not.arrayContaining([{ attname: "note" }]) });

    await expect(cleanup.cleanup(pending!)).resolves.toBe("already-completed");
    expect(dropStatements).toBe(1);
  }, 30_000);

  it("queues behind an admitted current-app write without replacing or disrupting that app", async () => {
    const { database, port } = await openVehicle();
    const versions: Record<string, readonly EntityStatement[]> = {
      "module-a": [source],
      "module-b": [removed],
      "module-c": [later],
    };
    const run = createShapeLifecycleRunner(port, versions);

    await run("module-a", source, 0, "task-a", 1);
    const taskId = "00000000-0000-8000-8000-000000000001";
    await database.query(`insert into public.task (id,title,note) values ($1,$2,$3)`, [
      taskId,
      "opening",
      "delete-me",
    ]);
    await run("module-b", removed, 1, "task-b", 2);
    await run("module-c", later, 2, "task-c", 3);

    const cleanup = createShapeDatabaseCleanupBinding(port, projectShape([later]));
    const [pending] = await cleanup.list();
    expect(pending).toMatchObject({ columns: [{ field: "note" }] });

    const root = await mkdtemp(join(tmpdir(), "karst-cleanup-current-app-"));
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-1",
      deadlineMs: 15_000,
    });
    opened.add(async () => {
      await executor.disposeAll();
      await rm(root, { recursive: true, force: true });
    });
    const route: RouteEntry = {
      path: "renameTask",
      handler: {
        kind: "module",
        module: "app/main.js",
        export: "renameTask",
        id: "nf:decl:renameTask@module-c",
      },
      envelope: {
        name: "renameTask",
        effects: [{ kind: "writes", subject: "Task", tier: "entity" }],
      },
    };
    const projection = projectShape([later]);
    await executor.loadVersion(
      "module-c",
      {
        "__karst/capabilities/db.js": `
          import { createDatabase } from "../runtime.js";
          export const drizzle = createDatabase(["db"]);
        `,
        "__karst/db-schema.js": protectedSchemaModule(projection),
        "app/main.js": `
          import { eq } from "drizzle-orm";
          import { drizzle } from "../__karst/capabilities/db.js";
          import { Task } from "../__karst/db-schema.js";
          let calls = 0;
          export async function renameTask(id, title) {
            calls += 1;
            await drizzle.update(Task).set({ title }).where(eq(Task.id, id));
            return calls;
          }
        `,
      },
      [route],
      ["drizzle-orm"],
    );

    const serverTableEntities = Object.freeze({ "public.task": "Task" });
    const binding = createApplicationDatabaseBindingCache().getOrCreate({
      releaseImageId: `b3:${"1".repeat(64)}` as ReleaseImageId,
      entities: [later],
      serverTableEntities,
    });
    const runner = createApplicationTransactionRunner(port, binding.binder);
    const insertPreparation = {
      mutationId: "cleanup-live-write",
      contexts: Object.freeze({
        "public.task": Object.freeze({ entity: later }),
      }),
    };
    const invoke = (title: string, hold?: Promise<void>, locked?: () => void) =>
      executor.invoke("module-c", "nf:decl:renameTask@module-c", [taskId, title], {
        event: {
          url: "http://karst.test/_server",
          method: "POST",
          headers: [] as const,
        },
        insertPreparation,
        capabilityCall: moduleDatabaseCapabilityCall({
          version: "module-c",
          route,
          serverTableEntities,
          moduleAuthority: binding.modulePackets!.moduleAuthority,
          insertPreparation,
          query: (packet) =>
            runner.transaction(async (transaction) => {
              const rows = await transaction.project.executeAuthorized!(packet);
              locked?.();
              await hold;
              return rows;
            }),
        }),
      });

    await expect(invoke("before-cleanup")).resolves.toBe(1);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired!: () => void;
    const lockAcquired = new Promise<void>((resolve) => {
      acquired = resolve;
    });
    const admittedRequest = invoke("during-cleanup", held, acquired);
    await lockAcquired;

    let cleanupSettled = false;
    const completion = cleanup.cleanup(pending!).finally(() => {
      cleanupSettled = true;
    });
    try {
      await expect
        .poll(
          async () => {
            const observed = await database.query(`select exists (
            select 1 from pg_stat_activity where datname=current_database()
              and wait_event_type='Lock' and lower(query) like 'lock table %access exclusive mode'
          ) as waiting`);
            return observed.rows[0]?.waiting;
          },
          { timeout: 5_000, interval: 20 },
        )
        .toBe(true);
      expect(cleanupSettled).toBe(false);
    } finally {
      release();
    }

    await expect(admittedRequest).resolves.toBe(2);
    await expect(completion).resolves.toBe("completed");
    await expect(invoke("after-cleanup")).resolves.toBe(3);
    await expect(
      database.query(`select title from public.task where id=$1`, [taskId]),
    ).resolves.toMatchObject({ rows: [{ title: "after-cleanup" }] });
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
          where attrelid='public.task'::regclass and attnum > 0 and not attisdropped`,
      ),
    ).resolves.toMatchObject({ rows: expect.not.arrayContaining([{ attname: "note" }]) });
  }, 60_000);
});

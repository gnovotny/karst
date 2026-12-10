import type { EntityStatement } from "@karst/nf-core";
import { identityCompatibleTransition, projectShape, type ActivationInput } from "@karst/db/shape";
import { afterEach, describe, expect, it } from "vitest";

import { runProductionProjectShapeLifecycle } from "../src/shape-activation.js";
import {
  createShapeDatabaseTransactionBinding,
  resolveProjectServiceShapeActivationRefs,
} from "../src/shape-database.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

const opened = new Set<PostgresTestDatabase>();

function portFor(database: PostgresTestDatabase, statements?: string[]) {
  return database.port((sql) => statements?.push(sql));
}

function activation(
  moduleId: string,
  seq: number,
  shapes: ActivationInput["shapes"],
  priorModuleId?: string,
): ActivationInput {
  const hex = seq.toString(16).padStart(32, "0");
  const acceptedSelector: ActivationInput["acceptedSelector"] = {
    head: {
      sessionId: `session-${seq}`,
      walEpoch: "epoch-review",
      seq,
      projectId: "npr2_b3:00000000000000000000000000000002",
    },
    acceptedRevisionId: `apr2_b3:${hex}`,
    acceptedRecordId: `aprr3_b3:${hex}`,
  };
  const priorHex = (seq - 1).toString(16).padStart(32, "0");
  return {
    tenantId: "tenant-review",
    moduleId,
    acceptedSelector,
    ...(priorModuleId === undefined
      ? {}
      : {
          expectedPriorActivation: {
            moduleId: priorModuleId,
            acceptedSelector: {
              head: { ...acceptedSelector.head, sessionId: `session-${seq - 1}`, seq: seq - 1 },
              acceptedRevisionId: `apr2_b3:${priorHex}`,
              acceptedRecordId: `aprr3_b3:${priorHex}`,
            },
          },
        }),
    shapes,
  };
}

afterEach(async () => {
  await Promise.all([...opened].map((database) => database.close()));
  opened.clear();
});

describe("durable shape ordinals", () => {
  it("allocates durable ordinals across additive and destructive production shapes", async () => {
    const database = await openPostgresTestDatabase();
    opened.add(database);
    const port = portFor(database);
    const base: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const additive: EntityStatement = {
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
    const versions: Record<string, readonly EntityStatement[]> = {
      base: [base],
      additive: [additive],
      removed: [removed],
    };
    const resolved = async (entity: EntityStatement, contentId: string) =>
      resolveProjectServiceShapeActivationRefs(port, [entity], [{ entity: "Task", contentId }]);
    let priorModuleId: string | undefined;
    const run = async (
      moduleId: string,
      seq: number,
      entity: EntityStatement,
      contentId: string,
    ) => {
      const result = await runProductionProjectShapeLifecycle({
        port,
        projection: projectShape([entity]),
        tenantId: "tenant-review",
        activeVersion: moduleId,
        readVersionEntities: async (version) => versions[version],
        activationInput: activation(
          moduleId,
          seq,
          await resolved(entity, contentId),
          priorModuleId,
        ),
      });
      priorModuleId = moduleId;
      return result;
    };

    await run("base", 1, base, "task-base");
    await run("additive", 2, additive, "task-additive");
    await database.query(`insert into public.task (id,title,note) values ($1,'seeded','kept')`, [
      "00000000-0000-8000-8000-000000000031",
    ]);
    await expect(run("removed", 3, removed, "task-removed")).resolves.toMatchObject({
      transaction: { kind: "pg-lsn" },
    });

    await expect(
      database.query(
        `select "contentId",ordinal from karst.shape_registry
        where entity='Task' order by ordinal`,
      ),
    ).resolves.toMatchObject({
      rows: [
        { contentId: "task-base", ordinal: 0 },
        { contentId: "task-additive", ordinal: 1 },
        { contentId: "task-removed", ordinal: 2 },
      ],
    });
    await expect(
      database.query(
        `select entity,field,declaration from karst.retained_storage order by entity,field`,
      ),
    ).resolves.toMatchObject({
      rows: [
        {
          entity: "Task",
          field: "note",
          declaration: { type: { kind: "string" }, optional: true },
        },
      ],
    });
    await expect(database.query(`select title,note from public.task`)).resolves.toMatchObject({
      rows: [{ title: "seeded", note: "kept" }],
    });
  }, 60_000);

  it("resolves every entity's ordinal from one registry read, a renamed entity from its source's rows", async () => {
    const database = await openPostgresTestDatabase();
    opened.add(database);
    const statements: string[] = [];
    const port = portFor(database, statements);
    const entity = (name: string, field: string): EntityStatement => ({
      stmt: "entity",
      name,
      fields: { [field]: { type: { kind: "string" } } },
    });
    const prior = [entity("Task", "title"), entity("Memo", "body")];
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape(prior),
      tenantId: "tenant-review",
      activeVersion: "base",
      readVersionEntities: async () => prior,
      activationInput: activation("base", 1, [
        { entity: "Memo", ordinal: 0, contentId: "memo-base" },
        { entity: "Task", ordinal: 0, contentId: "task-base" },
      ]),
    });
    statements.length = 0;
    const resolved = await resolveProjectServiceShapeActivationRefs(
      port,
      [entity("Task", "title"), entity("Note", "body"), entity("Tag", "label")],
      [
        { entity: "Task", contentId: "task-base" },
        { entity: "Note", contentId: "note-renamed" },
        { entity: "Tag", contentId: "tag-new" },
      ],
      [{ kind: "entity", from: "Memo", to: "Note" }],
    );
    // Task keeps its exact ordinal, Note continues Memo's, Tag starts at 0.
    expect(resolved).toEqual([
      { entity: "Note", contentId: "note-renamed", ordinal: 1 },
      { entity: "Tag", contentId: "tag-new", ordinal: 0 },
      { entity: "Task", contentId: "task-base", ordinal: 0 },
    ]);
    expect(statements.filter((sql) => sql.includes("shape_registry"))).toHaveLength(1);
  }, 30_000);

  it("rejects a stale next ordinal inside activation before DDL", async () => {
    const database = await openPostgresTestDatabase();
    opened.add(database);
    const statements: string[] = [];
    const port = portFor(database, statements);
    const base: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const first: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        first: { type: { kind: "string" }, optional: true },
      },
    };
    const raced: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: {
        title: { type: { kind: "string" } },
        raced: { type: { kind: "string" }, optional: true },
      },
    };
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([base]),
      tenantId: "tenant-review",
      activeVersion: "base",
      readVersionEntities: async () => [base],
      activationInput: activation("base", 1, [
        { entity: "Task", ordinal: 0, contentId: "task-base" },
      ]),
    });
    const stale = await resolveProjectServiceShapeActivationRefs(
      port,
      [first],
      [{ entity: "Task", contentId: "task-first" }],
    );
    await runProductionProjectShapeLifecycle({
      port,
      projection: projectShape([raced]),
      tenantId: "tenant-review",
      activeVersion: "raced",
      readVersionEntities: async (version) => (version === "base" ? [base] : [raced]),
      activationInput: activation(
        "raced",
        2,
        [{ entity: "Task", ordinal: 1, contentId: "task-raced" }],
        "base",
      ),
    });
    statements.length = 0;
    await expect(
      createShapeDatabaseTransactionBinding(port, projectShape([first])).activate(
        activation("first", 3, stale, "raced"),
        { kind: "compatible", packet: identityCompatibleTransition(projectShape([first])) },
      ),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    expect(statements.some((sql) => /^\s*(alter|create|drop)\b/iu.test(sql))).toBe(false);

    await database.query(
      `update karst.shape_registry set ordinal=32767 where "contentId"='task-raced'`,
    );
    await expect(
      resolveProjectServiceShapeActivationRefs(
        port,
        [first],
        [{ entity: "Task", contentId: "task-after-exhaustion" }],
      ),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      message: expect.stringContaining("exhausted shape ordinals"),
      repair: { params: { reason: "shape-ordinal-unresolvable" } },
    });
  }, 30_000);
});

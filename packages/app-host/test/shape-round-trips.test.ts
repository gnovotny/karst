import type { EntityStatement } from "@karst/nf-core";
import { projectShape, type ActivationInput } from "@karst/db/shape";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabasePort } from "../src/database-port.js";
import { createShapePhysicalDatabaseBinder } from "../src/physical-database.js";
import {
  runProductionProjectShapeLifecycle,
  startShapeSuccessorContext,
} from "../src/shape-activation.js";
import {
  createShapeDatabaseCleanupBinding,
  type ShapeActivationResult,
} from "../src/shape-database.js";
import { detachAndOrphanRemovedFieldRefs } from "../src/storage/ledger.js";
import { readProjectServiceAcceptedActivation } from "../src/project-database.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";
import { openTestEngineDatabase, TEST_ENGINES, type TestEngine } from "./fixtures/test-engine.js";

const opened = new Set<{ close(): Promise<void> }>();

afterEach(async () => {
  await Promise.all([...opened].map((database) => database.close()));
  opened.clear();
});

function activation(
  moduleId: string,
  seq: number,
  shapes: ActivationInput["shapes"],
  priorModuleId?: string,
  /** The prior occurrence's shapes, which a publisher sends with its predecessor. */
  priorShapes?: ActivationInput["shapes"],
): ActivationInput {
  const hex = seq.toString(16).padStart(32, "0");
  const acceptedSelector: ActivationInput["acceptedSelector"] = {
    head: {
      sessionId: `session-${seq}`,
      walEpoch: "epoch-round-trips",
      seq,
      projectId: "npr2_b3:00000000000000000000000000000003",
    },
    acceptedRevisionId: `apr2_b3:${hex}`,
    acceptedRecordId: `aprr3_b3:${hex}`,
  };
  const priorHex = (seq - 1).toString(16).padStart(32, "0");
  return {
    tenantId: "tenant-round-trips",
    moduleId,
    acceptedSelector,
    ...(priorModuleId === undefined
      ? {}
      : {
          expectedPriorActivation: {
            moduleId: priorModuleId,
            ...(priorShapes === undefined ? {} : { shapes: priorShapes }),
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

const entity = (name: string, fields: EntityStatement["fields"]): EntityStatement => ({
  stmt: "entity",
  name,
  fields,
});
const base = [
  entity("Task", {
    title: { type: { kind: "string" } },
    done: { type: { kind: "boolean" }, default: false },
  }),
  entity("Memo", { body: { type: { kind: "string" } } }),
  entity("Tag", {
    label: { type: { kind: "string" } },
    task: { type: { kind: "reference", entity: "Task" } },
  }),
];
/** The assembly: one new collection beside three unchanged ones. */
const assembled = [...base, entity("Note", { text: { type: { kind: "string" } } })];
const shapesOf = (entities: readonly EntityStatement[], ordinal = 0) =>
  entities
    .map((statement) => ({
      entity: statement.name,
      ordinal,
      contentId: `${statement.name.toLowerCase()}-${Object.keys(statement.fields).join("-")}`,
    }))
    .sort((left, right) => left.entity.localeCompare(right.entity));

interface Statement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

async function openRecorded() {
  const database = await openPostgresTestDatabase();
  opened.add(database);
  const statements: Statement[] = [];
  const port = database.port((sql, params) => statements.push({ sql, params }));
  return { database, statements, port };
}

/** Run one accepted version's shape activation, as the host does. */
function activate(
  port: ReturnType<PostgresTestDatabase["port"]>,
  versions: Readonly<Record<string, readonly EntityStatement[]>>,
  version: string,
  input: ActivationInput,
) {
  return runProductionProjectShapeLifecycle({
    port,
    projection: projectShape(versions[version]!),
    tenantId: input.tenantId,
    activeVersion: version,
    readVersionEntities: async (name) => versions[name],
    activationInput: input,
  });
}

/** The one lock statement: its parameter is the `[name, seed]` keys in the order it takes them. */
const LOCKS = /pg_advisory_xact_lock\(hashtextextended\(lock\.key/u;
const lockKeys = (statement: Statement): [name: string, seed: number][] =>
  JSON.parse(statement.params[0] as string);
const ENTITY_SEED = 0;
/** One statement per verified table: its column introspection. */
const VERIFY = /pg_catalog\.format_type\(a\.atttypid/u;
const reads = (statements: readonly Statement[], table: string) =>
  statements.filter(({ sql }) => /^\s*select\b/iu.test(sql) && sql.includes(`"${table}"`)).length;

describe("shape transaction round trips", () => {
  it("takes each lock once, reads the catalog once under the locks and verifies only the new table on an assembly", async () => {
    const { port, statements } = await openRecorded();
    const versions = { base, assembled };
    await activate(port, versions, "base", activation("base", 1, shapesOf(base)));
    statements.length = 0;
    await activate(
      port,
      versions,
      "assembled",
      activation("assembled", 2, shapesOf(assembled), "base"),
    );
    const sql = statements.map((statement) => statement.sql);
    // One statement: the roster's entity locks in sorted order, then the activation lock.
    expect(statements.filter(({ sql }) => LOCKS.test(sql)).map(lockKeys)).toEqual([
      [
        ["Memo", 0],
        ["Note", 0],
        ["Tag", 0],
        ["Task", 0],
        ["tenant-round-trips", 1],
      ],
    ]);
    // Kit's DDL creates only `note`; the three unchanged tables are not introspected.
    expect(sql.filter((text) => VERIFY.test(text))).toHaveLength(1);
    // Before the locks: the roster's registered entities. Under them: one copy, and one read
    // after the registry insert.
    expect(reads(statements, "shape_registry")).toBe(3);
    expect(reads(statements, "retained_storage")).toBe(1);
    // One before the transaction, for the prior declarations this caller does not pass. In it,
    // the latest row and this occurrence's row, once each: the roster differs from the target,
    // so the module's row is not read.
    expect(reads(statements, "version_activations")).toBe(3);
    // 83 statements before the transaction kept its locks and reads; up to 53 before it took its
    // locks in one statement ahead of its first catalog read. 23 of these are the transaction;
    // the rest read the schema marker and the prior declarations before it.
    expect(statements.length).toBeLessThanOrEqual(38);
  }, 60_000);

  it("an activation whose COMMIT waits for a history write rolls back when it is abandoned and commits once when it lands", async () => {
    // A live successor sent before its history COMMIT (`commitAfter`): every statement runs, and
    // only the transaction's COMMIT waits for the service's `durable` or `abandon` line.
    const { port } = await openRecorded();
    const versions = { base, assembled };
    await activate(port, versions, "base", activation("base", 1, shapesOf(base)));
    const latest = async () =>
      (await readProjectServiceAcceptedActivation(port, "tenant-round-trips"))?.moduleId;
    const gated = (commitAfter: Promise<unknown>) =>
      runProductionProjectShapeLifecycle({
        port,
        projection: projectShape(assembled),
        tenantId: "tenant-round-trips",
        activeVersion: "assembled",
        readVersionEntities: async (name) => versions[name as keyof typeof versions],
        activationInput: activation("assembled", 2, shapesOf(assembled), "base"),
        commitAfter,
      });
    const abandoned = new Error("the service abandoned this successor before its history commit");
    // Rejected before the activation awaits it, as the host's gate may be.
    const abandon = Promise.reject(abandoned);
    abandon.catch(() => undefined);
    await expect(gated(abandon)).rejects.toBe(abandoned);
    expect(await latest()).toBe("base");

    let land!: () => void;
    const landing = gated(
      new Promise<void>((resolve) => {
        land = resolve;
      }),
    );
    let settled = false;
    void landing.then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(settled).toBe(false);
    land();
    await landing;
    expect(await latest()).toBe("assembled");
  }, 60_000);

  it("still refuses a drifted table the transition's DDL changes", async () => {
    const { database, port } = await openRecorded();
    const changed = [
      entity("Task", {
        ...base[0]!.fields,
        note: { type: { kind: "string" }, optional: true },
      }),
      ...base.slice(1),
    ];
    const versions = { base, changed };
    await activate(port, versions, "base", activation("base", 1, shapesOf(base)));
    await database.query(`alter table public.task add column drifted text`);
    await expect(
      activate(
        port,
        versions,
        "changed",
        activation(
          "changed",
          2,
          shapesOf(changed).map((shape) =>
            shape.entity === "Task" ? { ...shape, ordinal: 1 } : shape,
          ),
          "base",
        ),
      ),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
    // The refusal rolled the transition back.
    await expect(
      database.query(
        `select attname from pg_catalog.pg_attribute
          where attrelid='public.task'::regclass and attname='note'`,
      ),
    ).resolves.toMatchObject({ rows: [] });
  }, 60_000);

  it("does not report drift on a table the transition leaves unchanged", async () => {
    const { database, port } = await openRecorded();
    const versions = { base, assembled };
    await activate(port, versions, "base", activation("base", 1, shapesOf(base)));
    await database.query(`alter table public.memo add column drifted text`);
    await activate(
      port,
      versions,
      "assembled",
      activation("assembled", 2, shapesOf(assembled), "base"),
    );
    await expect(
      database.query(`select count(*)::int as "count" from public.note`),
    ).resolves.toMatchObject({ rows: [{ count: 0 }] });
  }, 60_000);

  it("reads the registry once under the locks, and the next read after its write sees the row", async () => {
    const { port, statements } = await openRecorded();
    const versions = { base, assembled };
    await activate(port, versions, "base", activation("base", 1, shapesOf(base)));
    const binder = createShapePhysicalDatabaseBinder(
      projectShape(assembled),
      detachAndOrphanRemovedFieldRefs,
    );
    const input = activation("assembled", 2, shapesOf(assembled), "base");
    const rolledBack = new Error("roll back");
    await expect(
      port.transaction(async (session) => {
        const physical = await binder.bind(session);
        // The roster's entity locks, then the activation lock.
        await physical.activation.validateShapeOrdinals(input.shapes);
        await physical.activation.recordVersionActivation(input);
        await expect(physical.catalog.readEntityRegistry("Task")).resolves.toMatchObject([
          { entity: "Task", ordinal: 0 },
        ]);
        const read = reads(statements, "shape_registry");
        await physical.catalog.readEntityRegistry("Task");
        await physical.catalog.readCurrentShapeRoster();
        expect(reads(statements, "shape_registry")).toBe(read);
        await physical.activation.recordShapeRegistry({
          entity: "Task",
          ordinal: 1,
          contentId: "task-next",
        });
        const rows = await physical.catalog.readEntityRegistry("Task");
        expect(rows.map((row) => row.contentId).sort()).toEqual(["task-next", "task-title-done"]);
        expect(reads(statements, "shape_registry")).toBe(read + 1);
        throw rolledBack;
      }),
    ).rejects.toBe(rolledBack);
  }, 60_000);

  it("every writer of the registry, retained storage and activation rows holds the activation lock or its entities' locks", async () => {
    const { database, port, statements } = await openRecorded();
    const removed = [entity("Task", { title: base[0]!.fields.title! }), base[2]!];
    const renamed = [
      removed[0]!,
      entity("Label", {
        label: { type: { kind: "string" } },
        task: { type: { kind: "reference", entity: "Task" } },
      }),
    ];
    const versions = { base, assembled, removed, renamed };
    await activate(port, versions, "base", activation("base", 1, shapesOf(base)));
    await activate(
      port,
      versions,
      "assembled",
      activation("assembled", 2, shapesOf(assembled), "base"),
    );
    await database.query(
      `insert into public.task (id, title, done) values ('00000000-0000-8000-8000-000000000001', 't', false)`,
    );
    // Retains the column Task.done and the entities Memo and Note.
    await activate(
      port,
      versions,
      "removed",
      activation(
        "removed",
        3,
        [
          { entity: "Tag", ordinal: 0, contentId: "tag-label-task" },
          { entity: "Task", ordinal: 1, contentId: "task-title" },
        ],
        "assembled",
      ),
    );
    // Renames Tag to Label: its registry rows move with it.
    await activate(port, versions, "renamed", {
      ...activation(
        "renamed",
        4,
        [
          { entity: "Label", ordinal: 1, contentId: "label-label-task" },
          { entity: "Task", ordinal: 1, contentId: "task-title" },
        ],
        "removed",
      ),
      renames: [{ kind: "entity", from: "Tag", to: "Label" }],
    });
    const cleanup = createShapeDatabaseCleanupBinding(port, projectShape(renamed));
    // A person's cleanup of the retained column, then the empty retained entities.
    const [column] = (await cleanup.list()).filter((plan) => plan.scope === "columns");
    await cleanup.cleanup(column!);
    await expect(cleanup.dropRemoved("delete")).resolves.toMatchObject({
      entities: ["Memo", "Note"],
    });

    const names = new Set(["Task", "Memo", "Tag", "Note", "Label"]);
    const written = new Set<string>();
    let cleanupWrites = 0;
    let activationLocked = false;
    const locked = new Set<string>();
    for (const { sql, params } of statements) {
      if (/^\s*(begin|commit|rollback)\b/iu.test(sql)) {
        activationLocked = false;
        locked.clear();
        continue;
      }
      if (LOCKS.test(sql)) {
        for (const [name, seed] of lockKeys({ sql, params })) {
          if (seed === ENTITY_SEED) locked.add(name);
          else activationLocked = true;
        }
      }
      const write =
        /^\s*(?:insert\s+into|update|delete\s+from)\s+"karst"\."(shape_registry|retained_storage|version_activations)"/iu.exec(
          sql,
        );
      if (write === null) continue;
      const table = write[1]!;
      written.add(table);
      if (activationLocked) continue;
      // Without the activation lock only a cleanup writes, holding the lock of each entity its
      // write names.
      expect(table, sql).not.toBe("version_activations");
      const named = params.filter(
        (value): value is string => typeof value === "string" && names.has(value),
      );
      expect(named.length, sql).toBeGreaterThan(0);
      for (const name of named) expect(locked.has(name), `${name}: ${sql}`).toBe(true);
      cleanupWrites += 1;
    }
    expect([...written].sort()).toEqual([
      "retained_storage",
      "shape_registry",
      "version_activations",
    ]);
    expect(cleanupWrites).toBeGreaterThan(0);
  }, 120_000);

  it("takes its locks in the statement's order: a blocked one holds those before it and has asked for none after it", async () => {
    const { database, port } = await openRecorded();
    const versions = { base, assembled };
    await activate(port, versions, "base", activation("base", 1, shapesOf(base)));
    const keys = [
      ["Memo", 0],
      ["Note", 0],
      ["Tag", 0],
      ["Task", 0],
      ["tenant-round-trips", 1],
    ] as const;
    /** The keys another backend holds or waits for, with whether it holds them. */
    const others = async (own: number) =>
      (
        await database.query<{ name: string; granted: boolean }>(
          `select key.name, held.granted
             from jsonb_array_elements($1::jsonb) with ordinality as key_row(value, position)
             cross join lateral (select key_row.value ->> 0 as name,
                                        (key_row.value ->> 1)::bigint as seed) key
             join pg_catalog.pg_locks held
               on held.locktype = 'advisory' and held.pid <> $2
              and held.database = (select oid from pg_database where datname = current_database())
              and ((held.classid::bigint << 32) | held.objid::bigint) = hashtextextended(key.name, key.seed)
            order by key_row.position`,
          [JSON.stringify(keys), own],
        )
      ).rows;
    const blocker = await database.pool.connect();
    try {
      await blocker.query("begin");
      // An application write holds one entity's lock shared: the second of the roster.
      await blocker.query("select pg_advisory_xact_lock_shared(hashtextextended('Note', 0))");
      const own = (await blocker.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!
        .pid;
      const activating = activate(
        port,
        versions,
        "assembled",
        activation("assembled", 2, shapesOf(assembled), "base"),
      );
      void activating.catch(() => undefined);
      await expect
        .poll(() => others(own), { timeout: 20_000, interval: 50 })
        .toEqual([
          { name: "Memo", granted: true },
          { name: "Note", granted: false },
        ]);
      await blocker.query("commit");
      await activating;
    } finally {
      await blocker.query("rollback").catch(() => undefined);
      blocker.release();
    }
  }, 60_000);
});

/** A statement recorder beneath any engine's port. Transaction control is not recorded. */
async function openRecordedEngine(engine: TestEngine) {
  const statements: string[] = [];
  const control = /^\s*(begin|commit|rollback)\b/iu;
  if (engine === "pg") {
    const database = await openPostgresTestDatabase();
    opened.add(database);
    const port = database.port((sql) => {
      if (!control.test(sql)) statements.push(sql);
    });
    return { statements, port };
  }
  const database = await openTestEngineDatabase(engine, {
    hostTables: engine === "sqlite",
    seam: {
      beforeStatement: (sql) => {
        if (!control.test(sql)) statements.push(sql);
      },
      frame: (open) => open(() => undefined),
    },
  });
  opened.add(database);
  return { statements, port: database.port };
}

const collection = (n: number) => entity(`crud${n}`, { title: { type: { kind: "string" } } });
const collections = (count: number) =>
  Array.from({ length: count }, (_, index) => collection(index + 1));

/**
 * A live successor's shape commit as the host child runs it: its leading read started early, the
 * active artifact's declarations as the prior, and an unchanged shape's row write deferred.
 */
async function commitSuccessor(
  port: DatabasePort,
  versions: Readonly<Record<string, readonly EntityStatement[]>>,
  version: string,
  input: ActivationInput,
  prior: string,
) {
  let deferred: (() => Promise<ShapeActivationResult>) | undefined;
  await runProductionProjectShapeLifecycle({
    port,
    projection: projectShape(versions[version]!),
    tenantId: input.tenantId,
    activeVersion: version,
    readVersionEntities: async (name) => versions[name],
    priorEntities: versions[prior]!,
    activationInput: input,
    deferUnchangedActivation: (write) => {
      deferred = write;
    },
    successorContext: startShapeSuccessorContext(
      port,
      projectShape(versions[prior]!),
      input.tenantId,
      input.acceptedSelector.acceptedRecordId,
    ),
  });
  return deferred;
}

/** Realize `count` collections, save a text edit, then an assembly of one more collection. */
async function editsOver(engine: TestEngine, count: number) {
  const { statements, port } = await openRecordedEngine(engine);
  const before = collections(count);
  const after = collections(count + 1);
  const versions = { before, text: before, after };
  await activate(port, versions, "before", activation("before", 1, shapesOf(before)));
  statements.length = 0;
  const deferred = await commitSuccessor(
    port,
    versions,
    "text",
    activation("text", 2, shapesOf(before), "before", shapesOf(before)),
    "before",
  );
  const textBeforeReply = statements.length;
  await deferred!();
  statements.length = 0;
  const assembly = await commitSuccessor(
    port,
    versions,
    "after",
    activation("after", 3, shapesOf(after), "text", shapesOf(before)),
    "text",
  );
  return { textBeforeReply, assemblyDeferred: assembly !== undefined, assembly: [...statements] };
}

describe.each(TEST_ENGINES)("shape commit round trips on %s", (engine) => {
  it("a text edit runs one read before its reply, and an assembly's statements do not grow with the collections", async () => {
    const few = await editsOver(engine, 2);
    const many = await editsOver(engine, 9);
    // An unchanged shape: the successor's one leading read, and no transaction, before the reply.
    expect(few.textBeforeReply).toBe(1);
    expect(many.textBeforeReply).toBe(1);
    expect(few.assemblyDeferred).toBe(false);
    // The leading read, then one transaction: no statement per collection. Before the locks were
    // one statement and each catalog read ran once under them: 33 and one per collection on
    // PostgreSQL and PGlite, 32 on SQLite, which takes no lock.
    expect(many.assembly.length).toBe(few.assembly.length);
    expect(few.assembly.length).toBeLessThanOrEqual(22);
    if (engine !== "sqlite") {
      expect(many.assembly.filter((sql) => LOCKS.test(sql))).toHaveLength(1);
    }
  }, 120_000);

  it("a binding told the Karst schema is established answers as one that looks for its tables", async () => {
    const { statements, port } = await openRecordedEngine(engine);
    const declared = collections(2);
    const input = activation("declared", 1, shapesOf(declared));
    await activate(port, { declared }, "declared", input);
    const binder = createShapePhysicalDatabaseBinder(
      projectShape(declared),
      detachAndOrphanRemovedFieldRefs,
    );
    const read = async (established: boolean) => {
      statements.length = 0;
      const answers = await port.transaction(async (session) => {
        const physical = await binder.bind(session, established);
        await physical.activation.lockTransition(input.tenantId);
        return {
          kind: await physical.maintenance.canonicalDatabaseKind(),
          latest: await physical.activation.latestAcceptedActivation(input.tenantId),
          exact: await physical.activation.exactAcceptedActivation(
            input.tenantId,
            input.acceptedSelector.acceptedRecordId,
          ),
          roster: await physical.catalog.readCurrentShapeRoster(),
          retained: await physical.catalog.readRetainedFields(),
        };
      });
      return { answers, statements: statements.length };
    };
    const cold = await read(false);
    const warm = await read(true);
    expect(warm.answers).toEqual(cold.answers);
    expect(cold.answers).toMatchObject({
      kind: "realized",
      latest: { moduleId: "declared" },
      exact: { moduleId: "declared" },
      roster: [{ entity: "crud1" }, { entity: "crud2" }],
    });
    // The cold binding looks for the registry table, the activation table and the database kind.
    expect(cold.statements - warm.statements).toBe(3);
  }, 60_000);

  it("an activation row the transaction inserts is seen by its next read of that row", async () => {
    const { port } = await openRecordedEngine(engine);
    const declared = collections(2);
    const first = activation("declared", 1, shapesOf(declared));
    await activate(port, { declared }, "declared", first);
    const binder = createShapePhysicalDatabaseBinder(
      projectShape(declared),
      detachAndOrphanRemovedFieldRefs,
    );
    const next = activation("next", 2, shapesOf(declared), "declared");
    const nextRecord = next.acceptedSelector.acceptedRecordId;
    const rolledBack = new Error("roll back");
    await expect(
      port.transaction(async (session) => {
        const physical = await binder.bind(session, true);
        await physical.activation.lockTransition(next.tenantId);
        // Read under the lock, so these answers are held as the transaction's copies.
        await expect(
          physical.activation.exactAcceptedActivation(next.tenantId, nextRecord),
        ).resolves.toBeNull();
        await expect(
          physical.activation.latestAcceptedActivation(next.tenantId),
        ).resolves.toMatchObject({ moduleId: "declared" });
        await physical.activation.recordVersionActivation(next);
        await expect(
          physical.activation.exactAcceptedActivation(next.tenantId, nextRecord),
        ).resolves.toMatchObject({ moduleId: "next" });
        await expect(
          physical.activation.latestAcceptedActivation(next.tenantId),
        ).resolves.toMatchObject({ moduleId: "next" });
        throw rolledBack;
      }),
    ).rejects.toBe(rolledBack);
  }, 60_000);

  it("an established binding refuses, coded, on a database that has no Karst table", async () => {
    const { port } = await openRecordedEngine(engine);
    const binder = createShapePhysicalDatabaseBinder(
      projectShape(collections(1)),
      detachAndOrphanRemovedFieldRefs,
    );
    await expect(
      port.transaction(async (session) =>
        (await binder.bind(session, true)).activation.latestAcceptedActivation(
          "tenant-round-trips",
        ),
      ),
    ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED" });
  }, 60_000);
});

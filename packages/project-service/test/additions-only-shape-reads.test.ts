/**
 * A source write that only adds collections to the declarations of the activation the service last
 * saw acknowledged reads no shape state from the project database, as an unchanged one does
 * (`unchanged-shape-reads.test.ts`): no rename or misfit read at admission, no predecessor or prior
 * shape-ordinal read at activation. On SQLite and on PGlite, each through one runtime's own
 * project source target and accepted delivery:
 *
 * - warm = cold: the skipped read answers what the read answers for the same transition (read in
 *   the same database state), and the schema the activation commits equals a cold opening's;
 * - a write that also changes a declared collection reads;
 * - an added collection whose table a database holds outside the recorded shape is refused by the
 *   activation, which keeps that table and its rows;
 * - on a database whose latest activation changed outside the service, the activation refuses the
 *   addition and creates nothing.
 *
 * Also: an added collection whose table retained storage may hold reads, one outside it does not,
 * and the first addition after a restart reads, which makes the retained storage known again
 * unless an activation attempt began after the read started.
 */
import { rm } from "node:fs/promises";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { DatabasePort } from "@karst/app-host/project-database";
import { NO_SHAPE_TRANSITION_READ } from "@karst/app-host/shape-activation";
import { PATCH_SOURCE_ADAPTER_V3 } from "@karst/authoring-surface/source-format-adapters";
import * as localProcess from "../src/local-process-lifecycle.js";
import * as pgliteInfrastructure from "../src/pglite-infrastructure.js";
import * as projectSourceTargets from "../src/project-source-target.js";
import type { ProjectShapeTransitionAssessmentV1 } from "../src/project-shape-misfits.js";
import type { ProjectRuntimeState } from "../src/runtime.js";
import * as sqliteInfrastructure from "../src/sqlite-infrastructure.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../src/source-target-authoring.js";
import {
  historySourcedFixture,
  startHistorySourcedRuntime,
  waitForServed,
  type HistorySourcedFixture,
} from "./history-sourced-fixture.js";

type AdapterInput = Parameters<typeof projectSourceTargets.createProjectSourceTargetAdapterV1>[0];
type Engine = "sqlite" | "pglite";

// Every shape read the runtime issues is counted by kind (`project-service.shape-read.*`).
const READS = ["admission", "predecessor", "prior-shapes"] as const;
const NONE = { admission: 0, predecessor: 0, "prior-shapes": 0 };
const ADMISSION = "project-service.shape-read.admission";
const counts = new Map<string, number>();
const sink = globalThis as { __karstWorkSinkV1?: unknown };
sink.__karstWorkSinkV1 = {
  count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
  span: () => {},
  mark: () => {},
};
async function reads(run: () => Promise<unknown>) {
  counts.clear();
  await run();
  return Object.fromEntries(
    READS.map((kind) => [kind, counts.get(`project-service.shape-read.${kind}`) ?? 0]),
  );
}

// The runtime's source target input, its process lifecycle and its database lifecycle (the port).
const adapterInputs: AdapterInput[] = [];
const createAdapter = projectSourceTargets.createProjectSourceTargetAdapterV1;
const adapterSpy = vi
  .spyOn(projectSourceTargets, "createProjectSourceTargetAdapterV1")
  .mockImplementation((input) => {
    adapterInputs.push(input);
    return createAdapter(input);
  });
const lifecycles: localProcess.ProjectLocalProcessLifecycle[] = [];
const createLifecycle = localProcess.createProjectLocalProcessLifecycle;
const lifecycleSpy = vi
  .spyOn(localProcess, "createProjectLocalProcessLifecycle")
  .mockImplementation((options) => {
    const lifecycle = createLifecycle(options);
    lifecycles.push(lifecycle);
    return lifecycle;
  });
type PortOwner = { withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T> };
const ports: PortOwner[] = [];
const createSqlite = sqliteInfrastructure.createProjectSqliteLifecycle;
const sqliteSpy = vi
  .spyOn(sqliteInfrastructure, "createProjectSqliteLifecycle")
  .mockImplementation((options) => {
    const lifecycle = createSqlite(options);
    ports.push(lifecycle);
    return lifecycle;
  });
const createPglite = pgliteInfrastructure.createProjectPgliteLifecycle;
const pgliteSpy = vi
  .spyOn(pgliteInfrastructure, "createProjectPgliteLifecycle")
  .mockImplementation((options) => {
    const lifecycle = createPglite(options);
    ports.push(lifecycle);
    return lifecycle;
  });

afterAll(() => {
  adapterSpy.mockRestore();
  lifecycleSpy.mockRestore();
  sqliteSpy.mockRestore();
  pgliteSpy.mockRestore();
  delete sink.__karstWorkSinkV1;
});

/** What one runtime composed: its source target input, process lifecycle and database port. */
interface Composed {
  input: AdapterInput;
  lifecycle: localProcess.ProjectLocalProcessLifecycle;
  port: PortOwner;
}
/** The runtime the cases below address. */
let current: Composed;
const acknowledged = () => current.lifecycle.acknowledgedShapeActivation?.();
async function rows(sql: string): Promise<readonly Record<string, unknown>[]> {
  return current.port.withDatabasePort((port) =>
    port.transaction(async (session) => {
      const result = await session.execute({ sql, params: [], result: "rows" });
      return result.rows as readonly Record<string, unknown>[];
    }),
  );
}
async function exec(sql: string): Promise<void> {
  await current.port.withDatabasePort((port) =>
    port.transaction(async (session) => {
      await session.execute({ sql, params: [], result: "affected-rows" });
    }),
  );
}

/** The application tables' physical schema and the shape registry: what an activation commits. */
async function committedSchema(engine: Engine) {
  if (engine === "sqlite") {
    return {
      objects: await rows(
        `select type, name, tbl_name, sql from sqlite_master
          where name not like 'karst\\_%' escape '\\' and name not like 'sqlite\\_%' escape '\\'
          order by type, name`,
      ),
      registry: await rows(
        `select entity, ordinal, "contentId" from karst_shape_registry order by entity, ordinal`,
      ),
    };
  }
  return {
    columns: await rows(
      `select table_name, column_name, data_type, is_nullable, column_default, ordinal_position
         from information_schema.columns where table_schema = 'public'
        order by table_name, ordinal_position`,
    ),
    indexes: await rows(
      `select tablename, indexname, indexdef from pg_indexes where schemaname = 'public'
        order by indexname`,
    ),
    constraints: await rows(
      `select conrelid::regclass::text as tbl, conname, pg_get_constraintdef(oid) as def
         from pg_constraint where connamespace = 'public'::regnamespace order by conname`,
    ),
    registry: await rows(
      `select entity, ordinal, "contentId" from karst.shape_registry order by entity, ordinal`,
    ),
  };
}

const tableNames = async (engine: Engine) =>
  (
    await rows(
      engine === "sqlite"
        ? `select name from sqlite_master where type = 'table' order by name`
        : `select table_name as name from information_schema.tables
            where table_schema = 'public' order by table_name`,
    )
  ).map((row) => row.name);

/** The accepted record the database's latest activation names. */
const latestRecord = async (engine: Engine) =>
  (
    await rows(
      `select "acceptedRecordId" from ${
        engine === "sqlite" ? "karst_version_activations" : "karst.version_activations"
      } order by "activatedSeq" desc limit 1`,
    )
  )[0]!.acceptedRecordId as string;

const COLLECTION = (name: string, fields = `label: { type: "text" }`) =>
  `export const ${name[0]!.toUpperCase()}${name.slice(1)} = collection("${name}", { ${fields} });`;
const HOME = "export default function Home() {";

/** One runtime over a fresh history-sourced project on `engine`, and its agent's patch writes. */
function project(engine: Engine) {
  let fixture: HistorySourcedFixture | undefined;
  let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>> | undefined;
  let composed: Composed | undefined;
  const open = async () => {
    started = await startHistorySourcedRuntime(fixture!);
    composed = { input: adapterInputs.at(-1)!, lifecycle: lifecycles.at(-1)!, port: ports.at(-1)! };
    current = composed;
  };
  let invocations = 0;
  const running = (): ProjectRuntimeState => {
    if (started === undefined) throw new Error("No project runtime");
    return started.runtime;
  };
  const seqOf = () => {
    const session = running().session;
    if (session.kind !== "ready") throw new Error("No project session");
    return session.acceptedSnapshot().head.seq;
  };
  /**
   * The runtime's shape assessment; with `plans`, each save's assessment first reads the same
   * transition (a choice forces the read), then assesses it as the save does.
   */
  const assessment = (
    input: AdapterInput,
    plans?: { cold: unknown; warm: unknown; warmAdmissionReads: number }[],
  ): AdapterInput => {
    const assess: ProjectShapeTransitionAssessmentV1 | undefined = input.shapeTransition;
    if (plans === undefined || assess === undefined) return input;
    return {
      ...input,
      shapeTransition: async (target, given, signal) => {
        if (given.choices !== undefined || given.preview === true)
          return assess(target, given, signal);
        const cold = await assess(target, { ...given, choices: {} }, signal);
        const before = counts.get(ADMISSION) ?? 0;
        const warm = await assess(target, given, signal);
        plans.push({
          cold,
          warm: warm ?? NO_SHAPE_TRANSITION_READ,
          warmAdmissionReads: (counts.get(ADMISSION) ?? 0) - before,
        });
        return warm;
      },
    };
  };
  const patch = (lines: string, plans?: Parameters<typeof assessment>[1]) =>
    createSourceTargetAuthoringCoordinatorV1({
      target: { kind: "project" },
      adapter: createAdapter(assessment(composed!.input, plans)),
      backing: createMemorySourceTargetAuthoringBackingV1(),
    }).mutate({
      adapter: PATCH_SOURCE_ADAPTER_V3,
      request: {
        patch: `*** Begin Patch\n*** Update File: src/routes/index.tsx\n@@\n${lines}\n*** End Patch\n`,
      },
      invocationId: `ati1_b3:${(++invocations).toString(16).padStart(32, "0")}`,
      attachmentKey: "additions-only",
    } as never);
  const saved = async (lines: string, plans?: Parameters<typeof assessment>[1]) => {
    const result = await patch(lines, plans);
    expect(result.status, JSON.stringify(result)).toBe("saved");
    await waitForServed(running(), seqOf());
  };
  /** A save whose history entry is accepted and whose delivery is held: the held diagnostic. */
  const held = async (lines: string) => {
    const head = seqOf();
    await patch(lines);
    expect(seqOf()).toBe(head + 1);
    await expect
      .poll(async () => (await running().status()).delivery, { timeout: 60_000, interval: 100 })
      .toMatchObject({ kind: "held", acceptedHead: { seq: head + 1 } });
    return ((await running().status()).delivery as { readonly diagnostic?: unknown }).diagnostic;
  };
  return {
    running,
    seqOf,
    patch,
    saved,
    held,
    /** Address this runtime's lifecycle and database. */
    use() {
      current = composed!;
    },
    async start() {
      fixture = await historySourcedFixture({ opening: true, databaseKind: engine });
      await open();
      await waitForServed(running(), 0);
    },
    async restart() {
      await started!.service.close();
      started = undefined;
      await open();
      await waitForServed(running(), seqOf());
    },
    async close() {
      await started?.service.close();
      started = undefined;
      if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
    },
  };
}

describe.each(["sqlite", "pglite"] as const)("additions only on %s", (engine) => {
  const warm = project(engine);
  let warmSchema: unknown;
  afterAll(() => warm.close());

  // The cases share the runtime, in order.
  it("adds a collection with no shape read; the plan is the read's and the schema a cold opening's", async () => {
    await warm.start();
    // The first collection creates the database: nothing is acknowledged on it yet. Its
    // activation has no predecessor, so the database retains nothing.
    expect(
      await reads(() =>
        warm.saved(
          `-${HOME}\n+import { collection } from "karst/db";\n+${COLLECTION("todo", `title: { type: "text" }`)}\n+${HOME}`,
        ),
      ),
    ).toMatchObject({ admission: 1, predecessor: 1 });
    expect((await acknowledged())?.retainedEntities).toEqual(new Set());

    const plans: { cold: unknown; warm: unknown; warmAdmissionReads: number }[] = [];
    const added = await reads(() =>
      warm.saved(`-${HOME}\n+${COLLECTION("widget")}\n+${HOME}`, plans),
    );
    // One admission read: the forced one beside the save's, which reads nothing.
    expect(added).toEqual({ ...NONE, admission: 1 });
    expect(plans).toEqual([
      { cold: NO_SHAPE_TRANSITION_READ, warm: NO_SHAPE_TRANSITION_READ, warmAdmissionReads: 0 },
    ]);
    expect(await tableNames(engine)).toEqual(expect.arrayContaining(["todo", "widget"]));
    warmSchema = await committedSchema(engine);

    // Cold: a new project whose one write declares both collections, on an empty database.
    const cold = project(engine);
    try {
      await cold.start();
      await cold.saved(
        `-${HOME}\n+import { collection } from "karst/db";\n+${COLLECTION("todo", `title: { type: "text" }`)}\n+${COLLECTION("widget")}\n+${HOME}`,
      );
      expect(await committedSchema(engine)).toEqual(warmSchema);

      // On a database whose latest activation changed outside the service, an addition still
      // reads nothing at admission; the activation refuses the stale predecessor and creates
      // nothing.
      await exec(
        `update ${engine === "sqlite" ? "karst_version_activations" : "karst.version_activations"}
            set "moduleId" = 'drifted'
          where "activatedSeq" = (select max("activatedSeq") from ${
            engine === "sqlite" ? "karst_version_activations" : "karst.version_activations"
          })`,
      );
      // The read refuses it before acceptance: the drifted row names no accepted version.
      await expect(
        current.input.shapeTransition!(
          (await acknowledged())!.entities,
          { choices: {} },
          new AbortController().signal,
        ),
      ).rejects.toThrow(/KST_DATABASE_EXECUTION_FAILED/);
      let refused: unknown;
      expect(
        await reads(async () => {
          refused = await cold.held(`-${HOME}\n+${COLLECTION("crate")}\n+${HOME}`);
        }),
      ).toMatchObject({ admission: 0 });
      expect(refused).toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { reason: "conflicting-version-activation-selector" } },
      });
      expect(await tableNames(engine)).not.toContain("crate");
    } finally {
      await cold.close();
      warm.use();
    }
  }, 600_000);

  it("reads for a write that also changes a declared collection", async () => {
    expect(
      await reads(() =>
        warm.saved(
          `-${COLLECTION("todo", `title: { type: "text" }`)}\n+${COLLECTION("todo", `title: { type: "text" }, done: { type: "boolean" }`)}\n+${COLLECTION("tag")}`,
        ),
      ),
    ).toEqual({ ...NONE, admission: 1 });
    // An addition after it chains on that activation.
    const plans: { cold: unknown; warm: unknown; warmAdmissionReads: number }[] = [];
    expect(
      await reads(() => warm.saved(`-${HOME}\n+${COLLECTION("note")}\n+${HOME}`, plans)),
    ).toEqual({ ...NONE, admission: 1 });
    expect(plans).toEqual([
      { cold: NO_SHAPE_TRANSITION_READ, warm: NO_SHAPE_TRANSITION_READ, warmAdmissionReads: 0 },
    ]);
  }, 300_000);

  it("reads for an added collection whose table retained storage may hold, and once after a restart", async () => {
    // Removing `note` retains its table.
    expect(await reads(() => warm.saved(`-${COLLECTION("note")}`))).toEqual({
      ...NONE,
      admission: 1,
    });
    expect((await acknowledged())?.retainedEntities).toEqual(new Set(["note"]));
    // An addition outside the retained storage reads nothing.
    const plans: { cold: unknown; warm: unknown; warmAdmissionReads: number }[] = [];
    expect(
      await reads(() => warm.saved(`-${HOME}\n+${COLLECTION("lid")}\n+${HOME}`, plans)),
    ).toEqual({ ...NONE, admission: 1 });
    expect(plans).toEqual([
      { cold: NO_SHAPE_TRANSITION_READ, warm: NO_SHAPE_TRANSITION_READ, warmAdmissionReads: 0 },
    ]);
    expect((await acknowledged())?.retainedEntities).toEqual(new Set(["note"]));
    // Declaring `note` again rebinds its retained table, which reads.
    expect(await reads(() => warm.saved(`-${HOME}\n+${COLLECTION("note")}\n+${HOME}`))).toEqual({
      ...NONE,
      admission: 1,
    });

    // A restart knows nothing retained.
    await warm.restart();
    const restartedRecord = await latestRecord(engine);
    expect((await acknowledged())?.retainedEntities).toBeUndefined();
    // A read's note names the record it read against: another record's writes nothing.
    await current.lifecycle.shapeStorageRead!()({
      acceptedRecordId: "another-record",
      retainedEntities: [],
    });
    expect((await acknowledged())?.retainedEntities).toBeUndefined();
    // A read that started before an activation attempt writes nothing once it settles, even
    // naming the record that attempt acknowledged.
    const stale = current.lifecycle.shapeStorageRead!();
    expect(await reads(() => warm.saved(`-${HOME}\n+// unchanged shape\n+${HOME}`))).toEqual(NONE);
    const chainedRecord = await latestRecord(engine);
    expect(chainedRecord).not.toBe(restartedRecord);
    expect((await acknowledged())?.retainedEntities).toBeUndefined();
    await stale({ acceptedRecordId: chainedRecord, retainedEntities: [] });
    expect((await acknowledged())?.retainedEntities).toBeUndefined();

    // The first addition reads, and its read makes the retained storage known.
    expect(await reads(() => warm.saved(`-${HOME}\n+${COLLECTION("box")}\n+${HOME}`))).toEqual({
      ...NONE,
      admission: 1,
    });
    expect((await acknowledged())?.retainedEntities).toEqual(new Set());
    plans.length = 0;
    expect(
      await reads(() => warm.saved(`-${HOME}\n+${COLLECTION("bag")}\n+${HOME}`, plans)),
    ).toEqual({ ...NONE, admission: 1 });
    expect(plans).toEqual([
      { cold: NO_SHAPE_TRANSITION_READ, warm: NO_SHAPE_TRANSITION_READ, warmAdmissionReads: 0 },
    ]);
  }, 300_000);

  it("refuses an added collection whose table the database holds outside the recorded shape, keeping its rows", async () => {
    await exec(
      engine === "sqlite"
        ? `create table "bin" ("id" text primary key, "kept" text)`
        : `create table public.bin (id uuid primary key, kept text)`,
    );
    await exec(
      engine === "sqlite"
        ? `insert into "bin" values ('00000000-0000-4000-8000-000000000001', 'row')`
        : `insert into public.bin values ('00000000-0000-4000-8000-000000000001', 'row')`,
    );
    let refused: unknown;
    expect(
      await reads(async () => {
        refused = await warm.held(`-${HOME}\n+${COLLECTION("bin")}\n+${HOME}`);
      }),
    ).toMatchObject({ admission: 0 });
    // The activation's DDL creates the table and fails on the one already there.
    expect(refused).toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { phase: "execute", reason: "vehicle-failure" } },
    });
    expect(await rows(`select * from ${engine === "sqlite" ? '"bin"' : "public.bin"}`)).toEqual([
      { id: "00000000-0000-4000-8000-000000000001", kept: "row" },
    ]);
    expect(
      await rows(
        `select entity from ${engine === "sqlite" ? "karst_shape_registry" : "karst.shape_registry"} where entity = 'bin'`,
      ),
    ).toEqual([]);
  }, 300_000);
});

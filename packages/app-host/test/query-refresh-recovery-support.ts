import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import type { EntityStatement } from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";
import { queryVersionId, type ChangeCursor, type ChangeRead } from "@karst/server-operation/query";
import {
  createApplicationDatabaseBindingCache,
  type ApplicationDatabaseImageBinding,
} from "../src/application-database-binding.js";
import { createApplicationTransactionRunner } from "../src/application-transaction.js";
import {
  createPGliteDatabasePort,
  createPgDatabasePort,
  type DatabasePort,
  type PGliteDatabaseSource,
} from "../src/database-port.js";
import {
  createPhysicalDatabaseBinder,
  PROJECT_CHANGE_JOURNAL_ID,
  PROJECT_CHANGE_JOURNAL_INCARNATION,
} from "../src/physical-database.js";
import { mintQueryScope } from "../src/query-scope.js";
import { createQuerySnapshotRunner } from "../src/query-snapshot.js";
import {
  createQuerySnapshotAssembly,
  type QuerySnapshotAssembly,
} from "../src/query-snapshot-producer.js";
import { startProductionProjectShape } from "../src/shape-database.js";
import { CHANGE_JOURNAL_TEST_DDL } from "./fixtures/physical-change-journal.js";
import {
  openPostgresTestDatabaseLease,
  type PostgresTestDatabaseLease,
} from "./fixtures/postgres-test-database.js";
import {
  admitWorkerDatabasePacketArgs,
  moduleDatabaseCapabilityCall,
  type AuthorizedModulePacket,
  type ModuleDatabaseQuery,
} from "../src/module-database.js";

const JOURNAL_ID = PROJECT_CHANGE_JOURNAL_ID;
export const CURSOR_STREAM_ID = PROJECT_CHANGE_JOURNAL_INCARNATION;
export const TASK_ID = "00000000-0000-8000-8000-000000000001";
export const TASK_ID_TWO = "00000000-0000-8000-8000-000000000002";
export const TASK_ENTITY: EntityStatement = Object.freeze({
  stmt: "entity" as const,
  name: "Task",
  fields: Object.freeze({
    title: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
  }),
});
/** A second collection no task query reads: its writes must not refresh task bindings. */
export const NOTE_ENTITY: EntityStatement = Object.freeze({
  stmt: "entity" as const,
  name: "Note",
  fields: Object.freeze({
    title: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
  }),
});
const SERVER_TABLE_ENTITIES = Object.freeze({
  "public.task": "Task",
  "public.note": "Note",
});
const TASK_DDL = `
  create table public.task (
    id uuid constraint task_pkey primary key,
    title text
  );
  create table public.note (
    id uuid constraint note_pkey primary key,
    title text
  );
`;

/** Query callables whose runs read task only and note only. */
export const TASK_QUERY = "app/query.ts#listTasks";
export const NOTE_QUERY = "app/query.ts#listNotes";

export interface RecoveryHarness {
  readonly dataDir?: string;
  readonly databaseName?: string;
  readonly port: DatabasePort;
  readonly binding: ApplicationDatabaseImageBinding;
  readonly assembly: QuerySnapshotAssembly;
  readonly runner: ReturnType<typeof createApplicationTransactionRunner>;
  readonly close: () => Promise<void>;
}

let imageOrdinal = 0;

function nextImageId(): ReleaseImageId {
  imageOrdinal += 1;
  return `b3:${imageOrdinal.toString(16).padStart(64, "0")}` as ReleaseImageId;
}

export function recoveryIdentity(
  overrides: {
    readonly sessionId?: string;
    readonly releaseImageId?: ReleaseImageId;
    readonly generation?: number;
    readonly versionId?: string;
    readonly encodedArguments?: string;
    readonly activationId?: string;
  } = {},
) {
  const sessionId = overrides.sessionId ?? "session-one";
  const minted = mintQueryScope(
    Object.freeze({
      tenantId: "tenant-query-refresh-recovery",
      me: null,
      requestId: `req:${sessionId}`,
    }),
    Object.freeze({
      programId: "program-query-refresh-recovery",
      activationId: overrides.activationId ?? "activation-one",
    }),
    Object.freeze({ sessionId, incarnation: 1 }),
  );
  if (!minted.ok) throw new Error("query scope mint failed");
  return Object.freeze({
    sessionId,
    sessionIncarnation: 1,
    userId: null,
    userSessionId: null,
    callerRoles: null,
    releaseImageId: overrides.releaseImageId ?? nextImageId(),
    activationId: overrides.activationId ?? "activation-one",
    query: Object.freeze({
      versionId: queryVersionId(overrides.versionId ?? "tasks.v1"),
      encodedArguments: overrides.encodedArguments ?? "[]",
      scope: minted.scope,
    }),
    generation: overrides.generation ?? 1,
  });
}

export async function authorizedSelect(
  binding: ApplicationDatabaseImageBinding,
  table: "task" | "note" = "task",
): Promise<AuthorizedModulePacket> {
  return authorizedPacket(
    binding,
    Object.freeze({
      sql: `select "id", "title" from "${table}" order by "id"`,
      params: Object.freeze([] as string[]),
      method: "execute" as const,
      reach: Object.freeze({
        reads: Object.freeze([`public.${table}`]),
        writes: Object.freeze([] as string[]),
      }),
      operation: Object.freeze({ kind: "select" as const, metadataKind: "select" as const }),
    }),
  );
}

export async function authorizedRawTaskUpdate(
  binding: ApplicationDatabaseImageBinding,
  title: string,
): Promise<AuthorizedModulePacket> {
  return authorizedPacket(
    binding,
    Object.freeze({
      sql: `update "task" set "title" = $1 where "id" = $2 returning "id", "title"`,
      params: Object.freeze([title, TASK_ID]),
      method: "execute" as const,
      reach: Object.freeze({
        reads: Object.freeze(["db.*"]),
        writes: Object.freeze(["db.*"]),
      }),
      operation: Object.freeze({ kind: "raw" as const, metadataKind: "update" as const }),
    }),
  );
}

async function authorizedPacket(
  binding: ApplicationDatabaseImageBinding,
  query: ModuleDatabaseQuery,
): Promise<AuthorizedModulePacket> {
  const authority = binding.modulePackets;
  if (authority === undefined) throw new Error("packet authority missing");
  let captured: AuthorizedModulePacket | undefined;
  const call = moduleDatabaseCapabilityCall({
    version: "v-query-refresh-recovery",
    route: {
      envelope: {
        name: "databasePacket",
        effects: [
          ...(query.reach.reads.length === 0
            ? []
            : [{ kind: "reads" as const, subject: "db.*", tier: "envelope" as const }]),
          ...(query.reach.writes.length === 0
            ? []
            : [{ kind: "writes" as const, subject: "db.*", tier: "envelope" as const }]),
        ],
      },
    },
    serverTableEntities: authority.serverTableEntities,
    moduleAuthority: authority.moduleAuthority,
    query: (packet) => {
      captured = packet;
      return [];
    },
  });
  await call(["db", "query"], admitWorkerDatabasePacketArgs(["db", "query"], [query], true));
  return captured!;
}

async function seedJournalAndTask(port: DatabasePort, binding: ApplicationDatabaseImageBinding) {
  const physicalBinder = createPhysicalDatabaseBinder(binding.projection);
  await port.transaction(async (session) => {
    const physical = await physicalBinder.bind(session);
    await physical.initializeChangeJournal(JOURNAL_ID, CURSOR_STREAM_ID);
    await physical.insertEntity("Task", {
      id: TASK_ID,
      title: "alpha",
    });
  });
}

function harnessFrom(
  port: DatabasePort,
  binding: ApplicationDatabaseImageBinding,
  close: () => Promise<void>,
  extra: { readonly dataDir?: string; readonly databaseName?: string } = {},
): RecoveryHarness {
  const assembly = createQuerySnapshotAssembly(
    createQuerySnapshotRunner(port, binding.snapshotBinder),
    binding,
  );
  const runner = createApplicationTransactionRunner(port, binding.binder, assembly.recovery.wake);
  return {
    ...extra,
    port,
    binding,
    assembly,
    runner,
    async close() {
      assembly.recovery.dispose();
      assembly.producer.disposeAll();
      await close();
    },
  };
}

function pglitePort(database: PGlite): DatabasePort {
  type Session = Parameters<Parameters<PGliteDatabaseSource["transaction"]>[0]>[0];
  const source: PGliteDatabaseSource = {
    query: (sql, params, options) => database.query(sql, params, options),
    transaction<T>(callback: (session: Session) => Promise<T>): Promise<T> {
      return database.transaction((transaction) =>
        callback({
          query: (sql, params, options) => transaction.query(sql, params, options),
        }),
      );
    },
  };
  return createPGliteDatabasePort(source);
}

function taskBinding(): ApplicationDatabaseImageBinding {
  return createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId: nextImageId(),
    entities: [TASK_ENTITY, NOTE_ENTITY],
    serverTableEntities: SERVER_TABLE_ENTITIES,
  });
}

export async function openPersistentPgliteRecovery(): Promise<RecoveryHarness> {
  const dataDir = await mkdtemp(join(tmpdir(), "karst-query-refresh-recovery-"));
  const database = new PGlite(dataDir);
  await database.exec(CHANGE_JOURNAL_TEST_DDL);
  await database.exec(TASK_DDL);
  const port = pglitePort(database);
  const binding = taskBinding();
  await seedJournalAndTask(port, binding);
  return harnessFrom(
    port,
    binding,
    async () => {
      await database.close();
    },
    { dataDir },
  );
}

export async function removeRecoveryDataDir(dataDir: string): Promise<void> {
  await rm(dataDir, { recursive: true, force: true });
}

export async function reopenPersistentPgliteRecovery(dataDir: string): Promise<RecoveryHarness> {
  const database = new PGlite(dataDir);
  const port = pglitePort(database);
  const binding = taskBinding();
  return harnessFrom(
    port,
    binding,
    async () => {
      await database.close();
    },
    { dataDir },
  );
}

const persistentPostgresLeases = new Map<string, PostgresTestDatabaseLease>();

export async function openPersistentPostgresRecovery(): Promise<RecoveryHarness> {
  const { Pool } = await import("pg");
  const lease = await openPostgresTestDatabaseLease();
  const databaseName = lease.config.database;
  const pool = new Pool({ ...lease.config, max: 2 });
  const port = createPgDatabasePort(pool);
  const binding = taskBinding();
  try {
    await startProductionProjectShape(port, binding.projection);
    await seedJournalAndTask(port, binding);
  } catch (error) {
    const failures: unknown[] = [error];
    await pool.end().catch((cleanupError: unknown) => failures.push(cleanupError));
    await lease.close().catch((cleanupError: unknown) => failures.push(cleanupError));
    if (failures.length === 1) throw error;
    throw new AggregateError(failures, "PostgreSQL recovery setup cleanup failed");
  }
  persistentPostgresLeases.set(databaseName, lease);
  return harnessFrom(
    port,
    binding,
    async () => {
      await pool.end();
    },
    { databaseName },
  );
}

export async function reopenPersistentPostgresRecovery(
  databaseName: string,
): Promise<RecoveryHarness> {
  const { Pool } = await import("pg");
  const lease = persistentPostgresLeases.get(databaseName);
  if (lease === undefined)
    throw new Error(`PostgreSQL recovery database is not owned: ${databaseName}`);
  const pool = new Pool({ ...lease.config, max: 2 });
  const port = createPgDatabasePort(pool);
  const binding = taskBinding();
  return harnessFrom(
    port,
    binding,
    async () => {
      await pool.end();
    },
    { databaseName },
  );
}

export async function dropPersistentPostgresRecovery(databaseName: string): Promise<void> {
  const lease = persistentPostgresLeases.get(databaseName);
  if (lease === undefined) return;
  await lease.close();
  persistentPostgresLeases.delete(databaseName);
}

export async function commitTaskWrite(
  harness: RecoveryHarness,
  title: string,
  id = TASK_ID_TWO,
): Promise<void> {
  await harness.runner.transaction(async (transaction) => {
    await transaction.project.insert("Task", {
      id,
      title,
    });
  });
}

export async function commitNoteWrite(
  harness: RecoveryHarness,
  title: string,
  id: string = globalThis.crypto.randomUUID(),
): Promise<void> {
  await harness.runner.transaction(async (transaction) => {
    await transaction.project.insert("Note", { id, title });
  });
}

/** The committed journal groups after `after`, read outside any binding. */
export async function journalAfter(
  harness: RecoveryHarness,
  after: ChangeCursor,
): Promise<ChangeRead> {
  const physicalBinder = createPhysicalDatabaseBinder(harness.binding.projection);
  return harness.port.transaction(async (session) =>
    (await physicalBinder.bind(session)).scanChangeFacts(JOURNAL_ID, after),
  );
}

export async function commitProjectShapeFact(harness: RecoveryHarness): Promise<void> {
  const physicalBinder = createPhysicalDatabaseBinder(harness.binding.projection);
  await harness.port.transaction(async (session) => {
    const physical = await physicalBinder.bind(session);
    await physical.appendChangeFacts(JOURNAL_ID, [{ kind: "shape", scope: "project" }]);
  });
}

export async function compactThrough(harness: RecoveryHarness, position: string): Promise<void> {
  const physicalBinder = createPhysicalDatabaseBinder(harness.binding.projection);
  await harness.port.transaction(async (session) => {
    const physical = await physicalBinder.bind(session);
    await physical.compactChangeFactsThrough(JOURNAL_ID, {
      streamId: CURSOR_STREAM_ID,
      position,
    });
  });
}

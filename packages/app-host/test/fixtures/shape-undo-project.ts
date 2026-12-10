/**
 * Shared fixtures for the shape transition tests on the production lifecycle:
 * PostgreSQL, PGlite and SQLite databases that restart like a cold process, an
 * accepted history driven through `runProductionProjectShapeLifecycle`, image
 * writers and table snapshots.
 */
import { PGlite } from "@electric-sql/pglite";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Pool } from "pg";
import type { EntityStatement } from "@karst/nf-core";
import { projectShape, type ActivationInput, type ShapeRename, type ShapeRowRule } from "@karst/db/shape";

import {
  createPgDatabasePort,
  createPGliteDatabasePort,
  type DatabasePort,
} from "../../src/database-port.js";
import {
  createApplicationPhysicalDatabaseBinder,
  type ExactApplicationWrite,
} from "../../src/physical-database.js";
import { runProductionProjectShapeLifecycle } from "../../src/shape-activation.js";
import { resolveProjectServiceShapeActivationRefs } from "../../src/shape-database.js";
import { SQLITE_BOOT_DDL } from "../../src/sqlite-boot-ddl.js";
import { openSqliteDatabaseSource } from "../../src/sqlite-database.js";
import { STORAGE_DDL } from "../../src/storage/index.js";
import { openPostgresTestDatabase } from "./postgres-test-database.js";
import { openFreshPGlite } from "./fresh-pglite.js";

export type Vehicle = "PostgreSQL" | "PGlite" | "SQLite";
export type Rows = readonly Record<string, unknown>[];

export interface TestDatabase {
  readonly vehicle: Vehicle;
  query(sql: string, params?: readonly unknown[]): Promise<Rows>;
  exec(sql: string): Promise<unknown>;
  port(observe?: (sql: string, params: readonly unknown[]) => void): DatabasePort;
  /** Drop every connection and reopen the same data as a cold process would. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

export async function openPGlite(): Promise<TestDatabase> {
  const dataDir = await mkdtemp(join(tmpdir(), "karst-shape-undo-"));
  let database = await openFreshPGlite(dataDir);
  return {
    vehicle: "PGlite",
    query: async (sql, params) =>
      (await database.query(sql, params === undefined ? undefined : [...params])).rows as Rows,
    exec: (sql) => database.exec(sql),
    port: (observe) => createPGliteDatabasePort({
      query: (sql, params, options) => database.query(sql, params, options),
      transaction: (callback) => database.transaction((tx) => callback({
        query: (sql, params, options) => {
          observe?.(sql, params ?? []);
          return tx.query(sql, params, options);
        },
      })),
    }),
    async restart() {
      await database.close();
      database = new PGlite(dataDir);
    },
    async close() {
      await database.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

export async function openPostgres(): Promise<TestDatabase> {
  const database = await openPostgresTestDatabase();
  const pools: Pool[] = [];
  let pool: Pool | undefined;
  return {
    vehicle: "PostgreSQL",
    query: async (sql, params) => (await database.query(sql, params)).rows,
    exec: (sql) => database.exec(sql),
    port: (observe) => pool === undefined
      ? database.port(observe === undefined ? undefined : (sql, params) => observe(sql, params ?? []))
      : createPgDatabasePort(pool),
    async restart() {
      pool = new Pool({ ...database.config, max: 2 });
      pools.push(pool);
    },
    async close() {
      await Promise.all(pools.map((open) => open.end()));
      await database.close();
    },
  };
}

/** The tests' Postgres spellings of a table, and of a count's cast, as SQLite names them. */
export function sqliteTestSql(sql: string): string {
  return sql
    .replace(/\bpublic\./g, "")
    .replace(/\bkarst\.([a-z_]+)/g, "karst_$1")
    .replace(/::(?:int|integer|text|jsonb|uuid)\b/g, "");
}

/** With `lazy`, the source opens lazily and the tests' own connection opens at its first use. */
export async function openSqlite(
  options: { readonly lazy?: boolean } = {},
): Promise<TestDatabase & { readonly path: string }> {
  const root = await mkdtemp(join(tmpdir(), "karst-shape-undo-"));
  const path = join(root, "database.sqlite");
  const openSource = () =>
    openSqliteDatabaseSource({
      projectInstanceId: "test-project",
      path,
      bootDdl: SQLITE_BOOT_DDL,
      ...(options.lazy === true ? { lazy: true } : {}),
    });
  let source = await openSource();
  // A second connection, as the host's is busy with its own transaction during a test's hold.
  const connect = () => {
    const connection = new DatabaseSync(path, { timeout: 5_000 });
    // Tests ask for a relation as Postgres does.
    connection.function("to_regclass", (name) =>
      connection
        .prepare(`select name from sqlite_schema where type = 'table' and name = ?`)
        .get(String(name).replace(/^public\./, ""))
        ? name
        : null,
    );
    return connection;
  };
  // Lazy: opened at first use, and refused while the file is absent, since opening would create it.
  const lazyDirect = (): DatabaseSync | undefined => (options.lazy === true ? undefined : connect());
  let direct = lazyDirect();
  const directConnection = (): DatabaseSync => {
    if (direct === undefined && !existsSync(path)) {
      throw new Error("the lazy fixture's database file does not exist yet");
    }
    return (direct ??= connect());
  };
  return {
    vehicle: "SQLite",
    path,
    query: async (sql, params = []) => {
      const named = Object.fromEntries(
        params.map((value, index) => [
          `$${index + 1}`,
          typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : value,
        ]),
      );
      return directConnection()
        .prepare(sqliteTestSql(sql))
        .all(named as Record<string, SQLInputValue>)
        .map((row) => ({ ...row }));
    },
    exec: async (sql) => {
      // The boot DDL holds these tables on SQLite.
      if (sql !== STORAGE_DDL) directConnection().exec(sqliteTestSql(sql));
    },
    port: () => source.port,
    async restart() {
      source.close();
      direct?.close();
      source = await openSource();
      direct = lazyDirect();
    },
    async close() {
      source.close();
      direct?.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

export const openVehicle = (vehicle: Vehicle): Promise<TestDatabase> =>
  vehicle === "PostgreSQL" ? openPostgres() : vehicle === "PGlite" ? openPGlite() : openSqlite();

const ACTIVATION_PROJECT = "npr2_b3:00000000000000000000000000000007";
/** The registry content id of one declaration, as the serving host derives it. */
export const contentId = (entity: EntityStatement) => `content:${JSON.stringify(entity)}`;

/** One accepted history: each step is a new accepted occurrence of the next declarations. */
export function createProject(database: TestDatabase) {
  let seq = 0;
  let prior: ActivationInput | undefined;
  const versions = new Map<string, readonly EntityStatement[]>();
  const inputFor = async (
    moduleId: string,
    entities: readonly EntityStatement[],
    rowRules?: readonly ShapeRowRule[],
    renames?: readonly ShapeRename[],
  ) => {
    seq += 1;
    const hex = seq.toString(16).padStart(32, "0");
    const shapes = await resolveProjectServiceShapeActivationRefs(
      database.port(),
      entities,
      entities.map((entity) => ({ entity: entity.name, contentId: contentId(entity) })),
      renames,
    );
    const input: ActivationInput = {
      tenantId: "tenant-undo",
      moduleId,
      acceptedSelector: {
        head: { sessionId: "undo", walEpoch: "epoch", seq, projectId: ACTIVATION_PROJECT },
        acceptedRevisionId: `apr2_b3:${hex}`,
        acceptedRecordId: `aprr3_b3:${hex}`,
      },
      ...(prior === undefined ? {} : {
        expectedPriorActivation: { moduleId: prior.moduleId, acceptedSelector: prior.acceptedSelector },
      }),
      shapes,
      ...(rowRules === undefined ? {} : { rowRules }),
      ...(renames === undefined ? {} : { renames }),
    };
    return input;
  };
  const run = (
    input: ActivationInput,
    checkpoint?: () => Promise<void>,
    observe?: (sql: string, params: readonly unknown[]) => void,
  ) => runProductionProjectShapeLifecycle({
    port: database.port(observe),
    projection: projectShape(versions.get(input.moduleId)!),
    tenantId: input.tenantId,
    activeVersion: input.moduleId,
    readVersionEntities: async (version) => versions.get(version),
    activationInput: input,
    ...(checkpoint === undefined ? {} : { activationWriteCheckpoint: checkpoint }),
  });
  let last: ActivationInput | undefined;
  const steps: string[] = [];
  return {
    /** Accept and activate the next declarations; a refusal leaves the history unchanged. */
    async step(
      entities: readonly EntityStatement[],
      checkpoint?: () => Promise<void>,
      observe?: (sql: string, params: readonly unknown[]) => void,
      rowRules?: readonly ShapeRowRule[],
      renames?: readonly ShapeRename[],
    ) {
      const moduleId = `module-${seq + 1}`;
      versions.set(moduleId, entities);
      const input = await inputFor(moduleId, entities, rowRules, renames);
      try {
        const result = await run(input, checkpoint, observe);
        prior = input;
        last = input;
        steps.push(moduleId);
        return result;
      } catch (error) {
        seq -= 1;
        versions.delete(moduleId);
        throw error;
      }
    },
    /**
     * Undo, redo or restore to the declarations of an earlier step: a new
     * accepted occurrence of that step's module, as content-addressed module
     * ids make it.
     */
    async restore(step: number, rowRules?: readonly ShapeRowRule[], renames?: readonly ShapeRename[]) {
      const moduleId = steps[step]!;
      const input = await inputFor(moduleId, versions.get(moduleId)!, rowRules, renames);
      try {
        const result = await run(input);
        prior = input;
        last = input;
        steps.push(moduleId);
        return result;
      } catch (error) {
        seq -= 1;
        throw error;
      }
    },
    /**
     * Replay the last committed activation exactly, as a restarted process
     * does; `change` alters the replayed input, as a faulty retry would.
     */
    replay: (change: (input: ActivationInput) => ActivationInput = (input) => input) => run(change(last!)),
    /** The declarations the last committed activation serves. */
    current: (): readonly EntityStatement[] => versions.get(last!.moduleId)!,
    /** The declarations of an earlier step. */
    declarations: (step: number): readonly EntityStatement[] => versions.get(steps[step]!)!,
    /** The last committed activation input. */
    last: (): ActivationInput => last!,
    /** The declarations of an accepted module, as the serving host reads them. */
    readVersionEntities: async (version: string) => versions.get(version),
  };
}

/**
 * The production physical binder of an image bound to one declaration roster.
 * A program's server activation writes project collections through
 * the binder of the project image it is pinned to, so this is its seam too.
 */
export function imageBinder(entities: readonly EntityStatement[]) {
  const projection = projectShape(entities);
  return createApplicationPhysicalDatabaseBinder(
    projection,
    Object.freeze(Object.fromEntries(projection.physicalToEntity.map((row) => [row.physical, row.entity]))),
    new Map(entities.map((entity) => [entity.name, contentId(entity)])),
  );
}

/** The production physical writer of an image bound to one declaration roster. */
export function imageWriter(entities: readonly EntityStatement[]) {
  const binder = imageBinder(entities);
  const blobFields = (name: string) => Object.entries(entities.find((entity) => entity.name === name)!.fields)
    .filter(([, spec]) => spec.type.kind === "blob")
    .map(([field]) => field);
  return (
    database: TestDatabase,
    writes: readonly Omit<ExactApplicationWrite, "physicalBlobFields">[],
    hold?: Promise<void>,
  ) => database.port().transaction(async (session) => {
    const physical = await binder.bind(session);
    await physical.executeStorageWriteBatch(writes.map((entry) => ({
      ...entry,
      physicalBlobFields: blobFields(entry.entity),
    })));
    await hold;
  });
}

export async function write(
  database: TestDatabase,
  entities: readonly EntityStatement[],
  writes: readonly Omit<ExactApplicationWrite, "physicalBlobFields">[],
): Promise<void> {
  await imageWriter(entities)(database, writes);
}

/** Everything a refused transition must leave unchanged. */
export async function snapshot(database: TestDatabase, tables: readonly string[]) {
  const sqlite = database.vehicle === "SQLite";
  const rows: Record<string, Rows> = {};
  for (const table of tables) {
    const exists = await database.query(`select to_regclass($1) as relation`, [`public.${table}`]);
    rows[table] = exists[0]?.relation === null
      ? []
      : await database.query(`select * from public."${table}" order by id`);
  }
  return {
    columns: sqlite
      ? await database.query(
          `select source.name as table_name, info.name as column_name
             from sqlite_schema source, pragma_table_xinfo(source.name) info
            where source.type = 'table' and source.name not like 'karst\\_%' escape '\\'
            order by 1, 2`,
        )
      : await database.query(
          `select table_name, column_name from information_schema.columns
            where table_schema='public' order by table_name, column_name`,
        ),
    indexes: sqlite
      ? await database.query(
          `select name as indexname from sqlite_schema
            where type = 'index' and sql is not null and tbl_name not like 'karst\\_%' escape '\\'
            order by name`,
        )
      : await database.query(
          `select indexname from pg_indexes where schemaname='public' order by indexname`,
        ),
    activations: await database.query(`select "moduleId" from karst.version_activations order by "moduleId"`),
    registry: await database.query(
      `select entity, ordinal, "contentId" from karst.shape_registry order by entity, ordinal, "contentId"`,
    ),
    retained: await database.query(`select entity, field from karst.retained_storage order by entity, field`),
    rows,
  };
}

export const ID = (n: number) => `00000000-0000-8000-8000-${n.toString().padStart(12, "0")}`;
export const S = { type: { kind: "string" } } as const;
export const entity = (name: string, fields: EntityStatement["fields"]): EntityStatement =>
  ({ stmt: "entity", name, fields });

/**
 * An exported app's initial migration: Kit's SQL and snapshot for its schema module over an
 * empty database, in the folder `drizzle-kit generate` writes, so the app's own later `generate`
 * diffs against it. Kit runs only on export, so each engine's Kit loads on first use.
 *
 * `drizzle-kit/api-postgres` and `drizzle-kit/payload/sqlite` are not covered by Drizzle's
 * documentation. This relies on the pinned 1.0.0-rc.5 surface: `generateDrizzleJson`,
 * `generateMigration`, and each snapshot's `ddl` entity list.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import ts from "@typescript/typescript6";

import { sha256Hex } from "@karst/crypto";

import {
  emitCollectionSchemaModule,
  emitSqliteCollectionSchemaModule,
  sqliteStorageComment,
  type RequiredColumns,
} from "./collection-schema-source";
import { drizzleOrmModuleUrl, type SharedDrizzleOrmEntry } from "./drizzle-module";
import { kitCall, refusal, refusingUnexpected } from "./kit-plan";
import type { ShapeProjection } from "./projection";

/** Kit's statement delimiter for a migration file generated with breakpoints. */
const KIT_BREAKPOINT = "--> statement-breakpoint\n";

const INITIAL_FOLDER = "drizzle/20000101000000_initial";

interface KitSnapshot {
  readonly dialect: string;
  readonly prevIds: readonly string[];
  readonly ddl: readonly unknown[];
}

interface StandaloneKit {
  readonly generateDrizzleJson: (imports: Record<string, unknown>) => Promise<KitSnapshot>;
  readonly generateMigration: (previous: never, current: never) => Promise<unknown>;
}

interface StandaloneEngine {
  readonly emit: (projection: ShapeProjection, requiredColumns: RequiredColumns) => string;
  /** What the initial migration starts with, before Kit's SQL. */
  readonly preamble: (projection: ShapeProjection) => string;
  /** The import lines the emitter writes, each with the drizzle-orm entry Karst itself loads. */
  readonly imports: readonly (readonly [line: string, entry: SharedDrizzleOrmEntry])[];
  readonly kit: () => Promise<StandaloneKit>;
  /** The snapshot file in the field order of Kit's own generate output for the dialect. */
  readonly snapshotFile: (snapshot: KitSnapshot, id: string) => object;
}

const POSTGRES: StandaloneEngine = {
  emit: (projection, requiredColumns) =>
    emitCollectionSchemaModule(projection, { profile: "standalone", requiredColumns }),
  preamble: () => "",
  imports: [
    ['import * as __karstPg from "drizzle-orm/pg-core";', "pg-core"],
    ['import { sql as __karstSql } from "drizzle-orm";', "index"],
  ],
  kit: () => import("drizzle-kit/api-postgres") as unknown as Promise<StandaloneKit>,
  snapshotFile: (snapshot, id) => ({
    type: "base",
    version: "9",
    dialect: snapshot.dialect,
    id,
    prevIds: snapshot.prevIds,
    footprints: [],
    ddl: snapshot.ddl,
  }),
};

/**
 * Kit's SQLite `generate` writes plain `CREATE TABLE`s. Karst's own engine appends `STRICT`, which
 * neither drizzle-orm's `sqliteTable` nor Kit can declare, so an exported app's tables are not
 * strict: its initial migration and its later diffs agree.
 */
const SQLITE: StandaloneEngine = {
  emit: emitSqliteCollectionSchemaModule,
  preamble: sqliteStorageComment,
  imports: [
    ['import * as __karstSqlite from "drizzle-orm/sqlite-core";', "sqlite-core"],
    ['import { sql as __karstSql } from "drizzle-orm";', "index"],
  ],
  kit: () => import("drizzle-kit/payload/sqlite") as unknown as Promise<StandaloneKit>,
  snapshotFile: (snapshot, id) => ({
    version: "7",
    dialect: snapshot.dialect,
    id,
    prevIds: snapshot.prevIds,
    ddl: snapshot.ddl,
    renames: [],
  }),
};

/**
 * Point the emitted import lines at Karst's own drizzle instance. Only those whole lines
 * change: an authored value such as a default of "drizzle-orm" stays as written. The
 * transpiler drops an import the module does not use, so each line appears at most once.
 */
function withSharedDrizzleImports(executable: string, engine: StandaloneEngine): string {
  const lines = executable.split("\n");
  for (const [line, entry] of engine.imports) {
    const at = lines.indexOf(line);
    if (at < 0) continue;
    if (lines.indexOf(line, at + 1) >= 0) throw refusal("kit-result");
    lines[at] = line.replace(/"[^"]+";$/u, `${JSON.stringify(drizzleOrmModuleUrl(entry))};`);
  }
  if (lines.some((line) => /^import\b.*\bfrom "drizzle-orm[/"]/u.test(line))) {
    throw refusal("kit-result");
  }
  return lines.join("\n");
}

/**
 * Evaluate the emitted schema as a file module. The browser runtime loads a module written at
 * runtime only from a `file:` URL, through node-worker's loader, which hands the release's own
 * drizzle files to their single lowered instance; its layer refuses a
 * `data:` import. A fresh directory per call keeps each evaluation a new module.
 */
async function importSchemaModule(executable: string): Promise<Record<string, unknown>> {
  const directory = await mkdtemp(join(tmpdir(), "standalone-schema-"));
  try {
    const path = join(directory, "schema.mjs");
    await writeFile(path, executable, { encoding: "utf8", flag: "wx" });
    return (await import(pathToFileURL(path).href)) as Record<string, unknown>;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function initialMigration(
  projection: ShapeProjection,
  engine: StandaloneEngine,
  requiredColumns: RequiredColumns,
): Promise<ReadonlyMap<string, string>> {
  const source = engine.emit(projection, requiredColumns);
  return refusingUnexpected(async () => {
    const executable = withSharedDrizzleImports(
      ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText,
      engine,
    );
    // Kit reads the exported schema module itself, so the baseline is what Kit derives from
    // the shipped schema source. Its table, column, index, and key names are the
    // projection's collision-checked identifiers, each blob check is named after its own
    // column, and every index is named, so Kit's exiting schema-error path is unreachable.
    const schema = await importSchemaModule(executable);
    const { generateDrizzleJson, generateMigration } = await engine.kit();
    const empty = await kitCall(() => generateDrizzleJson({}));
    const snapshot = await kitCall(() => generateDrizzleJson(schema));
    if (!Array.isArray(snapshot.ddl)) throw refusal("kit-result");
    const statements: unknown = await kitCall(() =>
      generateMigration(empty as never, snapshot as never),
    );
    if (!Array.isArray(statements) || statements.some((statement) => typeof statement !== "string"))
      throw refusal("kit-result");
    if (statements.length === 0) {
      if (projection.generatedTables.length === 0) return new Map();
      throw refusal("kit-result");
    }
    // Kit mints a random id. Pin this empty-database baseline to the exported schema so
    // repeated exports have identical bytes; later Kit diffs use this id.
    const hash = sha256Hex(source);
    const id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    // The delimiter is that of Kit's own generate output with breakpoints.
    return new Map([
      [
        `${INITIAL_FOLDER}/migration.sql`,
        engine.preamble(projection) + (statements as string[]).join(KIT_BREAKPOINT),
      ],
      [
        `${INITIAL_FOLDER}/snapshot.json`,
        `${JSON.stringify(engine.snapshotFile(snapshot, id), null, 2)}\n`,
      ],
    ]);
  });
}

/** Retain Kit's initial SQL and snapshot so the exported Postgres app can generate later diffs. */
export function generateStandaloneCollectionMigration(
  projection: ShapeProjection,
  requiredColumns: RequiredColumns = "not-null",
): Promise<ReadonlyMap<string, string>> {
  return initialMigration(projection, POSTGRES, requiredColumns);
}

/** The same for an exported SQLite app, over the schema of `emitSqliteCollectionSchemaModule`. */
export function generateStandaloneSqliteCollectionMigration(
  projection: ShapeProjection,
  requiredColumns: RequiredColumns = "not-null",
): Promise<ReadonlyMap<string, string>> {
  return initialMigration(projection, SQLITE, requiredColumns);
}

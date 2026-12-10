/**
 * An exported SQLite app's `db/schema.ts` and initial migration. The emitted tables are Karst's
 * own SQLite tables (`sqliteTablesOf`) in source, the migration builds them in an empty file, the
 * app's own `drizzle-kit generate` finds nothing to change, and rows the app writes through them
 * read back through Karst's SQLite reader.
 */
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { canonicalJsonText } from "@karst/crypto/canonical-json";
import type { EntityStatement } from "@karst/nf-core";
import ts from "@typescript/typescript6";
import { generate } from "drizzle-kit/cli";
import { generateDrizzleJson } from "drizzle-kit/payload/sqlite";
import { nodeSQLiteCodecs } from "drizzle-orm/node-sqlite/codecs";
import { getTableConfig, type AnySQLiteTable } from "drizzle-orm/sqlite-core";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { collectionDialect, sqliteTablesOf } from "../../src/collection-dialect-sqlite";
import {
  captureCollectionOperation,
  executeCollectionOperation,
  prepareCollectionDatabase,
  type CollectionOperationPort,
  type CollectionSchema,
} from "../../src/collection-runtime";
import { emitStandaloneSchemaFiles } from "../../src/schema-emit";
import {
  collectionSchemaBindingExportName,
  emitCollectionSchemaModule,
  emitSqliteCollectionSchemaModule,
} from "../../src/shape/collection-schema-source";
import {
  generateStandaloneSqliteCollectionMigration,
  generateStandaloneCollectionMigration,
} from "../../src/shape/generation";
import { projectShape } from "../../src/shape/projection";
import {
  standaloneSchemaProjection,
  standaloneSqliteSchemaFiles,
} from "../../src/shape/standalone-files";

const owner: EntityStatement = {
  stmt: "entity",
  name: "owner",
  fields: {
    name: { type: { kind: "string" } },
    rating: { type: { kind: "number" }, optional: true },
    meta: { type: { kind: "json" }, optional: true },
    since: { type: { kind: "date" }, optional: true },
    active: { type: { kind: "boolean" }, optional: true },
  },
};
/** Every field kind, required and optional, unique, defaults, and each kind of reference. */
const entry: EntityStatement = {
  stmt: "entity",
  name: "entry",
  fields: {
    title: { type: { kind: "string" }, default: "new", unique: true },
    score: { type: { kind: "number" }, default: 0 },
    done: { type: { kind: "boolean" }, default: false },
    dueAt: { type: { kind: "date" }, default: 1_725_000_000_000 },
    state: { type: { kind: "enum", values: ["open", "done"] }, default: "open" },
    lines: { type: { kind: "json" }, default: [{ sku: "A", active: false }] },
    cover: { type: { kind: "blob" }, optional: true },
    ownerId: { type: { kind: "reference", entity: "owner" } },
    buddyId: { type: { kind: "reference", entity: "owner" }, optional: true, unique: true },
    parentId: { type: { kind: "reference", entity: "entry" }, optional: true },
    note: { type: { kind: "string" }, optional: true },
    shares: { type: { kind: "enum-set", values: ["ana", "ben"] }, optional: true },
  },
  relations: {
    owner: {
      kind: "relationship",
      target: "owner",
      sourceField: "ownerId",
      targetField: "id",
      required: true,
      unique: false,
    },
  },
};
const projection = standaloneSchemaProjection([owner, entry]);

function compiledSource(source: string): string {
  return ts
    .transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    })
    .outputText.replaceAll(
      '"drizzle-orm/sqlite-core"',
      JSON.stringify(import.meta.resolve("drizzle-orm/sqlite-core")),
    )
    .replaceAll('"drizzle-orm/pg-core"', JSON.stringify(import.meta.resolve("drizzle-orm/pg-core")))
    .replaceAll('"drizzle-orm"', JSON.stringify(import.meta.resolve("drizzle-orm")));
}

interface Binding {
  readonly tables: Readonly<Record<string, AnySQLiteTable>>;
  readonly entities: readonly EntityStatement[];
  readonly collectionSchema: CollectionSchema;
}

async function load(source: string, names = ["owner", "entry"]) {
  const namespace = (await import(
    `data:text/javascript;base64,${Buffer.from(compiledSource(source)).toString("base64")}`
  )) as Record<string, unknown>;
  return {
    tables: namespace as Readonly<Record<string, AnySQLiteTable>>,
    binding: namespace[collectionSchemaBindingExportName(names)] as Binding,
  };
}

/** What a table declares, by name rather than object identity. */
function tableShape(table: AnySQLiteTable) {
  const config = getTableConfig(table);
  return {
    name: config.name,
    columns: config.columns.map((column) => ({
      name: column.name,
      type: column.getSQLType(),
      notNull: column.notNull,
      primary: column.primary,
      default: column.default,
      hasDefault: column.hasDefault,
    })),
    primaryKeys: config.primaryKeys.map((key) => ({
      name: key.getName(),
      columns: key.columns.map((column) => column.name),
    })),
    foreignKeys: config.foreignKeys.map((key) => {
      const reference = key.reference();
      return {
        name: key.getName(),
        columns: reference.columns.map((column) => column.name),
        table: getTableConfig(reference.foreignTable).name,
        foreignColumns: reference.foreignColumns.map((column) => column.name),
        onDelete: key.onDelete,
        onUpdate: key.onUpdate,
      };
    }),
    indexes: config.indexes.map((index) => ({
      name: index.config.name,
      unique: index.config.unique,
      columns: index.config.columns.map((column) => (column as { name: string }).name),
    })),
    checks: config.checks.map((check) => check.name),
  };
}

async function writeFiles(root: string, files: ReadonlyMap<string, string>): Promise<void> {
  for (const [path, content] of files) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }
}

/** Kit's migration file split into statements, as drizzle's migrator runs them. */
const statementsOf = (sql: string) => sql.split("--> statement-breakpoint\n");

describe("an exported SQLite app's schema module", () => {
  it("declares Karst's SQLite tables: names, types, nullability, keys, references and indexes", async () => {
    // A `--karst-compatible` export: required columns stay nullable, as in Karst's own tables.
    const { tables, binding } = await load(
      emitSqliteCollectionSchemaModule(projection, "nullable"),
    );
    const karst = sqliteTablesOf(projection);
    for (const view of projection.entities) {
      expect(tableShape(tables[view.entity]!)).toEqual(tableShape(karst[view.entity]!));
      expect(binding.tables[view.entity]).toBe(tables[view.entity]);
    }
    // A standard export declares each required column NOT NULL and changes nothing else.
    const standard = await load(emitSqliteCollectionSchemaModule(projection));
    for (const view of projection.entities) {
      const own = tableShape(karst[view.entity]!);
      const required = (name: string) =>
        !view.columns.find((column) => column.name === name)!.logicalOptional;
      expect(tableShape(standard.tables[view.entity]!)).toEqual({
        ...own,
        columns: own.columns.map((column) => ({
          ...column,
          notNull: column.notNull || required(column.name),
        })),
      });
    }
    expect(
      tableShape(karst.entry!).columns.find((column) => column.name === "title"),
    ).toMatchObject({ notNull: false });
    expect(
      tableShape(standard.tables.entry!).columns.find((column) => column.name === "title"),
    ).toMatchObject({ notNull: true });
    const shape = tableShape(tables.entry!);
    expect(shape.foreignKeys.map(({ columns, table }) => [columns[0], table])).toEqual([
      ["ownerId", "owner"],
      ["buddyId", "owner"],
      ["parentId", "entry"],
    ]);
    expect(shape.foreignKeys.every(({ onDelete }) => onDelete === "restrict")).toBe(true);
    expect(shape.indexes.map(({ name, unique }) => [name, unique])).toEqual([
      ["entry_title_unique", true],
      ["entry_ownerId_reference_idx", false],
      ["entry_buddyId_unique", true],
      ["entry_parentId_reference_idx", false],
    ]);
    expect(shape.checks).toEqual([]);
    // Save-at-end's guard table: two nullable integers, each under a named check that fails.
    const guard = tables.karst_write_guard!;
    expect(tableShape(guard)).toMatchObject({
      name: "karst_write_guard",
      columns: [
        { name: "stale", type: "integer", notNull: false },
        { name: "denied", type: "integer", notNull: false },
      ],
      checks: ["karst_write_target_stale", "karst_access_rule_denied"],
    });
    // Kit sees the same database in both, besides the guard table.
    const { karst_write_guard: _guard, ...entities } = tables;
    const emitted = await generateDrizzleJson({ ...entities });
    const own = await generateDrizzleJson({ ...karst });
    expect(emitted.ddl).toEqual(own.ddl);
  });

  it("carries the Postgres module's binding metadata, which Karst's SQLite reader binds", async () => {
    const sqlite = await load(emitSqliteCollectionSchemaModule(projection));
    const pg = await load(emitCollectionSchemaModule(projection, { profile: "standalone" }));
    expect(sqlite.binding.collectionSchema).toEqual(pg.binding.collectionSchema);
    expect(sqlite.binding.entities).toEqual(pg.binding.entities);
    expect(sqlite.binding.collectionSchema.collections.entry!.physicalTable).toBe("public.entry");
    expect(() =>
      prepareCollectionDatabase(
        sqlite.binding.collectionSchema,
        sqlite.binding.tables,
        collectionDialect,
      ),
    ).not.toThrow();
  });

  it("imports only drizzle-orm and drizzle-orm/sqlite-core and declares only the types it uses", () => {
    const source = emitSqliteCollectionSchemaModule(projection);
    expect(source.match(/^import .*$/gmu)).toEqual([
      'import * as __karstSqlite from "drizzle-orm/sqlite-core";',
      'import { sql as __karstSql } from "drizzle-orm";',
    ]);
    const texts = emitSqliteCollectionSchemaModule(
      projectShape([
        { stmt: "entity", name: "note", fields: { body: { type: { kind: "string" } } } },
      ]),
    );
    expect(texts).toContain("__karstUuid");
    expect(texts).not.toContain("__karstJson");
    expect(texts).not.toContain("__karstNumber");
    // A multiple enum's json column holds an array of its values for the app's own Drizzle reads.
    expect(source).toContain('["shares"]: __karstJson("shares").$type<string[]>(),');
  });

  it("refuses a projection whose names Postgres keeps apart and SQLite folds together", () => {
    const folded = projectShape([
      {
        stmt: "entity",
        name: "task",
        fields: { name: { type: { kind: "string" } }, Name: { type: { kind: "string" } } },
      },
    ]);
    expect(() => emitSqliteCollectionSchemaModule(folded)).toThrow(/KST_/u);
    expect(() => standaloneSqliteSchemaFiles(folded)).toThrow(/KST_/u);
  });

  it("is selected by emitStandaloneSchemaFiles' engine, and the Postgres files stay the default", () => {
    const declarations = [
      { name: "users", fields: { name: { type: "text", required: true } } },
      { name: "visits", fields: { user: { type: "relationship", collection: "users" } } },
    ];
    const sqlite = emitStandaloneSchemaFiles(declarations, "sqlite");
    const postgres = emitStandaloneSchemaFiles(declarations);
    expect(postgres).toEqual(emitStandaloneSchemaFiles(declarations, "postgres"));
    expect(sqlite["db/schema.ts"]).toContain('__karstSqlite.sqliteTable("users"');
    expect(postgres["db/schema.ts"]).toContain('__karstPg.pgTable("users"');
    expect(sqlite["karst-env.d.ts"]).toBe(postgres["karst-env.d.ts"]);
  });
});

describe("an exported SQLite app's initial migration", () => {
  let root: string;
  let files: ReadonlyMap<string, string>;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-export-sqlite-"));
    files = await generateStandaloneSqliteCollectionMigration(projection);
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("is deterministic, Kit's plain CREATE TABLEs with no STRICT, and builds an empty database", async () => {
    expect([...(await generateStandaloneSqliteCollectionMigration(projection))]).toEqual([
      ...files,
    ]);
    expect([...files.keys()]).toEqual([
      "drizzle/20000101000000_initial/migration.sql",
      "drizzle/20000101000000_initial/snapshot.json",
    ]);
    const sql = files.get("drizzle/20000101000000_initial/migration.sql")!;
    expect(sql).not.toMatch(/\bSTRICT\b|PRAGMA/u);
    const snapshot = JSON.parse(files.get("drizzle/20000101000000_initial/snapshot.json")!);
    expect(Object.keys(snapshot)).toEqual([
      "version",
      "dialect",
      "id",
      "prevIds",
      "ddl",
      "renames",
    ]);
    expect(snapshot).toMatchObject({ version: "7", dialect: "sqlite" });

    const database = new DatabaseSync(":memory:");
    try {
      database.exec("PRAGMA foreign_keys = ON");
      for (const statement of statementsOf(sql)) database.exec(statement);
      const tables = database
        .prepare(`select name, strict from pragma_table_list where schema = 'main' order by name`)
        .all();
      expect(tables.filter(({ name }) => !String(name).startsWith("sqlite_"))).toEqual([
        { name: "entry", strict: 0 },
        { name: "karst_write_guard", strict: 0 },
        { name: "owner", strict: 0 },
      ]);
      expect(
        database.prepare(`select "table", "on_delete" from pragma_foreign_key_list('entry')`).all(),
      ).toHaveLength(3);
    } finally {
      database.close();
    }
  });

  it("changes its bytes with a column's storage, which the SQL types alone do not show, and not with an enum's values", async () => {
    const sqlOf = async (type: object) =>
      (
        await generateStandaloneSqliteCollectionMigration(
          standaloneSchemaProjection([
            { stmt: "entity", name: "note", fields: { f: { type } } } as never,
          ]),
        )
      ).get("drizzle/20000101000000_initial/migration.sql");
    const [text, json, blob, boolean, date, one, two, set] = await Promise.all(
      [
        { kind: "string" },
        { kind: "json" },
        { kind: "blob" },
        { kind: "boolean" },
        { kind: "date" },
        { kind: "enum", values: ["a"] },
        { kind: "enum", values: ["b"] },
        { kind: "enum-set", values: ["a"] },
      ].map(sqlOf),
    );
    expect(new Set([text, json, blob, boolean, date]).size).toBe(5);
    expect([one, two]).toEqual([text, text]);
    // A multiple enum is stored as JSON: making an enum multiple changes the bytes.
    expect(set).toBe(json);
  });

  it("is what drizzle-kit generate writes, and the app's next generate has no changes", async () => {
    const schema = join(root, "schema.mjs");
    await writeFile(schema, compiledSource(emitSqliteCollectionSchemaModule(projection)));
    // Kit's own first generate writes the same SQL, after Karst's storage comment.
    const fresh = join(root, "fresh");
    await expect(
      generate({ dialect: "sqlite", schema, out: fresh, name: "initial", breakpoints: true }),
    ).resolves.toMatchObject({ status: "ok" });
    const [folder] = await readdir(fresh);
    const [comment, ...kit] = files
      .get("drizzle/20000101000000_initial/migration.sql")!
      .split("\n");
    expect(comment).toMatch(/^-- Karst column storage: \[/u);
    expect(await readFile(join(fresh, folder!, "migration.sql"), "utf8")).toBe(kit.join("\n"));
    await writeFiles(root, files);
    await expect(
      generate({
        dialect: "sqlite",
        schema,
        out: join(root, "drizzle"),
        name: "next",
        breakpoints: true,
      }),
    ).resolves.toMatchObject({ status: "no_changes" });
  });

  it("leaves the Postgres migration as it was", async () => {
    const pg = await generateStandaloneCollectionMigration(projection);
    expect(pg.get("drizzle/20000101000000_initial/migration.sql")).toContain(
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid()',
    );
  });
});

describe("rows an exported SQLite app writes", () => {
  it("read back through Karst's SQLite reader with every value kind intact", async () => {
    const { tables, binding } = await load(emitSqliteCollectionSchemaModule(projection));
    const database = new DatabaseSync(":memory:");
    try {
      database.exec("PRAGMA foreign_keys = ON");
      const migration = (await generateStandaloneSqliteCollectionMigration(projection)).get(
        "drizzle/20000101000000_initial/migration.sql",
      )!;
      for (const statement of statementsOf(migration)) database.exec(statement);
      const all = async (sql: string, params: unknown[], rowMode?: "array" | "object") => {
        const statement = database.prepare(sql);
        statement.setReturnArrays(rowMode !== "object");
        return statement.all(...(params as never[])) as never[];
      };
      const app = drizzle(
        {
          all,
          get: async (sql, params, rowMode) => (await all(sql, params, rowMode))[0],
          run: async (sql, params) => database.prepare(sql).run(...(params as never[])),
        },
        { codecs: nodeSQLiteCodecs },
      );
      const OWNER = "0F0F0F0F-0000-4000-8000-00000000000A";
      const ENTRY = "0f0f0f0f-0000-4000-8000-00000000000b";
      const CHILD = "0f0f0f0f-0000-4000-8000-00000000000c";
      const meta = { b: 1, a: [1, { d: true, c: null }], "": "x", "😀": "y" };
      const since = new Date(1_700_000_000_123);
      await app.insert(tables.owner!).values({
        id: OWNER,
        name: "Ada",
        rating: 0.1 + 0.2,
        meta,
        since,
        active: true,
      } as never);
      const written = {
        id: ENTRY,
        title: "First",
        score: 1 / 3,
        done: false,
        dueAt: new Date(1_725_000_000_000),
        state: "done",
        lines: [{ sku: "B", qty: 2.5 }],
        cover: null,
        ownerId: OWNER,
        buddyId: OWNER,
        parentId: null,
        note: null,
        shares: ["ana", "ben"],
      };
      await app.insert(tables.entry!).values(written as never);
      await app.insert(tables.entry!).values({
        ...written,
        id: CHILD,
        title: "Second",
        buddyId: null,
        parentId: ENTRY,
      } as never);

      // Stored as Karst stores them: lowercased uuid text, canonical JSON text.
      expect(
        database.prepare(`select "id", "meta" from "owner"`).get() as Record<string, unknown>,
      ).toEqual({ id: OWNER.toLowerCase(), meta: canonicalJsonText(meta) });

      const read = async (tablesFor: Readonly<Record<string, unknown>>) => {
        const schema = binding.collectionSchema;
        const write = () => {
          throw new Error("a read writes nothing");
        };
        const port: CollectionOperationPort = {
          transaction: (run) => run(port),
          async query(statement) {
            const prepared = database.prepare(statement.sql);
            prepared.setReturnArrays(true);
            return prepared.all(...(statement.params as never[]));
          },
          insert: write,
          insertMany: write,
          update: write,
          remove: write,
        };
        return executeCollectionOperation(
          prepareCollectionDatabase(schema, tablesFor, collectionDialect),
          captureCollectionOperation(schema, "findById", {
            collection: "entry",
            id: ENTRY,
            select: {
              ...Object.fromEntries(Object.keys(written).map((field) => [field, true])),
              owner: {
                select: {
                  id: true,
                  name: true,
                  rating: true,
                  meta: true,
                  since: true,
                  active: true,
                },
              },
            },
          }),
          port,
        );
      };
      const expected = {
        ...written,
        owner: {
          id: OWNER.toLowerCase(),
          name: "Ada",
          rating: 0.1 + 0.2,
          meta,
          since,
          active: true,
        },
        buddyId: OWNER.toLowerCase(),
        ownerId: OWNER.toLowerCase(),
      };
      // Karst's own SQLite tables, and the app's tables under the same reader.
      expect(await read(collectionDialect.tablesOf!(binding.collectionSchema))).toEqual(expected);
      expect(await read(binding.tables)).toEqual(expected);
    } finally {
      database.close();
    }
  });
});

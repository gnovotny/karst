import { describe, expect, test } from "vitest";
import { normalizeProjectModules, type NormalizeProjectOptions } from "../src/project";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** What a SQLite project's admission refuses, and that it refuses nothing on Postgres. */
describe("SQLite project admission", () => {
  const sqlite: NormalizeProjectOptions = {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsServerTierSpecifier: () => true,
    admitsVehicleSpecifier: () => true,
    nodeBuiltinImports: "refused",
    databaseEngine: "sqlite",
  };
  const { databaseEngine: _sqlite, ...postgres } = sqlite;
  const server = (imports: string, body = "return 1;") =>
    `"use server";\n${imports}\nexport async function run() { ${body} }\n`;

  const SOURCES = [
    [
      "drizzle from karst/db",
      server('import { drizzle } from "karst/db";', "return drizzle;"),
      "karst/db",
    ],
    [
      "a schema table",
      server('import { task } from "karst/db/schema";', "return task;"),
      "karst/db/schema",
    ],
    [
      "sql from drizzle-orm",
      server('import { sql } from "drizzle-orm";', "return sql;"),
      "drizzle-orm",
    ],
    [
      "an operator from drizzle-orm",
      server('import { eq } from "drizzle-orm";', "return eq;"),
      "drizzle-orm",
    ],
    [
      "pg-core",
      server('import { pgTable } from "drizzle-orm/pg-core";', "return pgTable;"),
      "drizzle-orm/pg-core",
    ],
    [
      "a dynamic drizzle-orm",
      server("", 'return (await import("drizzle-orm")).sql;'),
      "drizzle-orm",
    ],
    [
      "a dynamic schema",
      server("", 'return (await import("karst/db/schema")).task;'),
      "karst/db/schema",
    ],
    [
      "a dynamic pg-core",
      server("", 'return (await import("drizzle-orm/pg-core")).pgTable;'),
      "drizzle-orm/pg-core",
    ],
  ] as const;

  test.each(SOURCES)(
    "refuses %s with KST_SQL_ON_SQLITE_PROJECT and its repair",
    async (_label, source, specifier) => {
      await expect(
        normalizeProjectModules([{ path: "src/server.ts", source }], sqlite),
      ).rejects.toMatchObject({
        code: "KST_SQL_ON_SQLITE_PROJECT",
        fault: "user",
        repair: {
          id: "rewrite-sql-to-collections",
          params: {
            specifier,
            setting: "data.database.kind",
            candidateFile: "src/server.ts",
            candidateLine: expect.any(Number),
          },
        },
      });
    },
  );

  test.each(SOURCES)("admits %s on Postgres", async (_label, source) => {
    await expect(
      normalizeProjectModules([{ path: "src/server.ts", source }], postgres),
    ).resolves.toBeDefined();
  });

  test.each([
    ["a namespace import", server('import * as db from "karst/db";', "return db.find;")],
    ["a dynamic karst/db", server("", 'return (await import("karst/db")).find;')],
    [
      "collection operations",
      server('import { find, transaction } from "karst/db";', "return [find, transaction];"),
    ],
  ])("admits %s: drizzle through a namespace refuses at run time", async (_label, source) => {
    await expect(
      normalizeProjectModules([{ path: "src/server.ts", source }], sqlite),
    ).resolves.toBeDefined();
  });

  const collection = (name: string) =>
    `import { collection } from "karst/db";\nexport const Row = collection(${JSON.stringify(name)}, { title: { type: "text" } });\n`;

  test.each([
    ["karst_storage_ref", "karst_"],
    ["Karst_Storage_Ref", "karst_"],
    ["KARST_invocation_attempts_one_open", "karst_"],
    ["sqlite_sequence", "sqlite_"],
    ["SQLite_Thing", "sqlite_"],
  ])("refuses the collection %s with KST_COLLECTION_NAME_RESERVED", async (name, prefix) => {
    await expect(
      normalizeProjectModules([{ path: "src/schema.ts", source: collection(name) }], sqlite),
    ).rejects.toMatchObject({
      code: "KST_COLLECTION_NAME_RESERVED",
      fault: "user",
      repair: {
        id: "rename-reserved-collection",
        params: { collection: name, prefix, candidateFile: "src/schema.ts" },
      },
    });
  });

  test.each(["karst_thing", "sqlite_thing"])(
    "admits the collection %s on Postgres",
    async (name) => {
      await expect(
        normalizeProjectModules([{ path: "src/schema.ts", source: collection(name) }], postgres),
      ).resolves.toBeDefined();
    },
  );

  test("admits an ordinary collection name, and one merely containing a prefix", async () => {
    await expect(
      normalizeProjectModules(
        [
          { path: "src/a.ts", source: collection("task") },
          { path: "src/b.ts", source: collection("my_karst_notes") },
        ],
        sqlite,
      ),
    ).resolves.toBeDefined();
  });
});

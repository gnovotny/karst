/**
 * What opening a host's SQLite database creates. Karst's tables share the file with the project's,
 * so the `karst_` prefix is reserved in place of the `karst` schema.
 */
import { KARST_CONTROL_TABLE_DDL } from "@karst/os/sqlite-connection";

import type { DatabasePort } from "./database-port.js";
import { SQLITE_INVOCATION_JOURNAL_DDL } from "./invocation-journal-ddl.js";
import { SQLITE_STORAGE_DDL } from "./storage/sqlite.js";

/** The `karst_control` row whose value orders registry and history rows. */
export const SQLITE_POSITION_KEY = "position";

/** The `karst_control` row naming the Karst catalog tables' version (`physical-database-sqlite.ts`). */
export const SQLITE_KARST_SCHEMA_KEY = "karst-schema";

export const SQLITE_BOOT_DDL = `${KARST_CONTROL_TABLE_DDL};
insert into karst_control (key, value) values ('${SQLITE_POSITION_KEY}', 0)
  on conflict (key) do nothing;
${SQLITE_INVOCATION_JOURNAL_DDL}
${SQLITE_STORAGE_DDL}`;

/** The tables {@link SQLITE_BOOT_DDL} creates, lower case. */
const BOOT_TABLES: ReadonlySet<string> = new Set(
  [...SQLITE_BOOT_DDL.matchAll(/create table if not exists (\w+)/giu)].map((match) =>
    match[1]!.toLowerCase(),
  ),
);

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/**
 * Empties a SQLite app database in place, in one transaction, for karstbox's in-place replay
 * reset (`docs/specs/data.md`, Emptying in place): drops every table but the boot tables (the
 * project's tables and Karst's catalog, change journal included), deletes the boot tables' rows,
 * resets the storage quota's singleton to 0/0 (the boot DDL inserts it only when its `boot-ddl`
 * marker changes, so a deleted row would refuse every later upload) and deletes `karst_control`'s
 * catalog key, keeping `boot-ddl`, `project-instance` and `position` (the change position only
 * grows). The next activation then finds no catalog and realizes its shape as on a new database.
 * Its host must be stopped first: a host keeps the dropped catalog's activation acknowledged.
 * Foreign keys are checked at commit, so tables that reference each other drop in any order.
 */
export async function emptySqliteDatabase(port: DatabasePort): Promise<void> {
  await port.transaction(
    async (session) => {
      const run = (sql: string) => session.execute({ sql, params: [], result: "affected-rows" });
      const listed = await session.execute({
        sql: `select name from sqlite_schema where type = 'table' and name not like 'sqlite\\_%' escape '\\'`,
        params: [],
        result: "rows",
      });
      for (const { name } of listed.rows as readonly { readonly name: string }[]) {
        const table = name.toLowerCase();
        if (!BOOT_TABLES.has(table)) await run(`drop table ${quoted(name)}`);
        else if (table === "karst_storage_quota")
          await run(`update karst_storage_quota set "totalBytes" = 0, "objectCount" = 0`);
        else if (table !== "karst_control") await run(`delete from ${quoted(name)}`);
      }
      await session.execute({
        sql: `delete from karst_control where key = $1`,
        params: [SQLITE_KARST_SCHEMA_KEY],
        result: "affected-rows",
      });
    },
    { foreignKeys: "checked-at-commit" },
  );
}

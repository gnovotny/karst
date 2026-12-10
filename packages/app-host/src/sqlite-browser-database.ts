/**
 * What a browser host needs of SQLite, with no `node:sqlite`: the store's connection lives in its
 * Worker (`@karst/browser-runtime`'s `sqlite-worker.ts`) and every host and parent is a client of it,
 * so this process holds only the engine's SQL and the DDL that travels in the Worker's start message.
 */
import { installSqlitePhysicalEngine } from "./physical-engine.js";

export {
  SqliteDatabaseFileRefusal,
  type SqliteDatabaseFileRefusalReason,
} from "@karst/os/sqlite-connection";
export { emptySqliteDatabase, SQLITE_BOOT_DDL } from "./sqlite-boot-ddl.js";

/** Loaded on demand, as `openSqliteDatabaseSource` does: only a SQLite project pays for the engine. */
export async function installBrowserSqlitePhysicalEngine(): Promise<void> {
  const { sqlitePhysicalEngine } = await import("./physical-database-sqlite.js");
  installSqlitePhysicalEngine(sqlitePhysicalEngine);
}

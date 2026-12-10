/**
 * What a start reports when the configured database kind has no database yet and another kind's
 * remains in the project. Changing kind copies nothing, so the app comes up empty; the old data is
 * still there, and this is the only place that says so.
 */
import type { ProjectInspectDiagnostic } from "./control-protocol.js";
import type { DatabaseKindRetention, LocalDatabaseKind } from "./database-retention.js";
/** KST_DATABASE_KIND_CHANGED. Run before anything opens the configured database, because opening creates it. */
export async function inspectDatabaseKindChange(
  retention: DatabaseKindRetention,
  configured: LocalDatabaseKind,
): Promise<ProjectInspectDiagnostic | undefined> {
  if (await retention(configured)) return undefined;
  const retained: LocalDatabaseKind[] = [];
  for (const kind of ["pglite", "postgres-managed", "sqlite"] as const) {
    if (kind !== configured && (await retention(kind))) retained.push(kind);
  }
  if (retained.length === 0) return undefined;
  return Object.freeze({
    code: "KST_DATABASE_KIND_CHANGED",
    fault: "user",
    message:
      `data.database.kind "${configured}" starts with an empty database; changing kind copies no data. ` +
      `This project still holds a ${retained.join(" and a ")} database, unchanged. ` +
      "Set data.database.kind back to read it",
    repair: Object.freeze({
      id: "restore-database-kind",
      params: Object.freeze({ configured, retained: Object.freeze(retained) }),
    }),
  });
}

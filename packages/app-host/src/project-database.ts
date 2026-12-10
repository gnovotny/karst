/** Internal database composition for the project-owned worker; no host boot side effects. */
import { projectShape } from "@karst/db/shape";
import { createPgDatabasePort, type DatabasePort } from "./database-port.js";
import { createShapeDatabaseTransactionBinding } from "./shape-database.js";

/** The shape every stored id and reference holds; another string matches no stored row. */
export { UUID_RE } from "@karst/db/shape/validate";
export { createPGliteDatabasePort } from "./database-port.js";
export type { DatabasePort, PGliteDatabaseSource } from "./database-port.js";
export { INVOCATION_JOURNAL_DDL } from "./invocation-journal-pg.js";
export {
  createProjectServiceShapeDatabaseCleanupBinding,
  resolveProjectServiceShapeActivationRefs,
} from "./shape-database.js";
export {
  createProjectServiceRowsBinding,
  insertProjectServiceRows,
  labelProjectRows,
  previewProjectRow,
  previewProjectRowUpdate,
  ProjectRowsChanged,
  ProjectRowsCommitUnproved,
  projectRowsRefusal,
  readProjectServiceRows,
  readProjectServiceRowsById,
  removeProjectServiceRows,
  selectProjectServiceRows,
  stampedProjectRowUpdate,
  updateProjectServiceRows,
} from "./project-rows.js";
export type {
  ProjectRowLabels,
  ProjectRowPreview,
  ProjectRowUpdatePreview,
  ProjectRowsAggregated,
  ProjectRowsCounted,
  ProjectRowsCutCell,
  ProjectRowsDiagnostic,
  ProjectRowsDistinct,
  ProjectRowsFound,
  ProjectRowsSelection,
  ProjectRowsWrite,
  ProjectServiceRowsBinding,
} from "./project-rows.js";
export type { SnapshotCollectionRead } from "./physical-database.js";
export type {
  ResolvedShapeActivationRef,
  ShapeActivationIdentityRef,
  ShapeColumnCleanupV1,
  ShapeDatabaseCleanupBinding,
} from "./shape-database.js";

/** Read committed schema authority independently of application readiness. */
export function readProjectServiceAcceptedActivation(port: DatabasePort, tenantId: string) {
  return createShapeDatabaseTransactionBinding(port, projectShape([])).latestAcceptedActivation(
    tenantId,
  );
}

/** Project-service-only lease for one managed-Postgres physical operation. */
export async function withProjectServiceManagedDatabasePort<T>(
  database: Readonly<{
    readonly host: "127.0.0.1";
    readonly port: number;
    readonly user: "karst";
    readonly password: string;
    readonly database: "karst";
  }>,
  callback: (port: DatabasePort) => Promise<T>,
): Promise<T> {
  // pg loads only for a managed-Postgres operation; a PGlite project's start never reaches it.
  const { Pool } = await import("pg");
  const pool = new Pool({ ...database, max: 1 });
  try {
    return await callback(createPgDatabasePort(pool));
  } finally {
    await pool.end();
  }
}

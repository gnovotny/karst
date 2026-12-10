import { rowUpdateAfter } from "@karst/authoring-surface/database-cleanup-contract";
import type { DatabaseCleanupResultV1 } from "@karst/project-service";
import { locateProjectRoot } from "@karst/project-service/project-root";
import { inspectDatabaseCleanupControl, requestDatabaseCleanupControl } from "./control-client.js";
import {
  nodeProjectCommandDependencies,
  reportProjectError,
  type ProjectCommandDependencies,
} from "./command-common.js";

const DATABASE_CLEANUP_USAGE = "usage: karst db cleanup [<plan-id>]";

export function renderDatabaseCleanup(result: DatabaseCleanupResultV1): readonly string[] {
  const lines = [`database-cleanup: ${result.outcome}`];
  if (result.operationId !== null) lines.push(`operation: ${result.operationId}`);
  const preview = result.preview;
  if (preview !== null) {
    lines.push(
      `project: ${preview.projectRoot}`,
      `database: ${preview.database.kind} identity=${preview.database.identity}`,
      `accepted: ${preview.acceptedRevisionId} record=${preview.acceptedRecordId}`,
      `active: ${preview.activeVersionId} manifest=${preview.activeManifestDigest}`,
      `saved: ${preview.workspaceRevision}`,
      `plan: ${preview.plan.cleanupId} entity=${preview.plan.entity} scope=${preview.plan.scope}`,
    );
    const plan = preview.plan;
    if (plan.scope === "entity") lines.push(`delete: table ${plan.entity} and every row`);
    for (const column of plan.columns)
      lines.push(`delete: ${column.field} physical=${column.physical}`);
    if (plan.scope === "row-remove") {
      lines.push(`collection: ${plan.collection} rows=${plan.rows.length}`);
      for (const row of plan.rows) {
        lines.push(`delete: row ${row.id} ${JSON.stringify(row.cells)}`);
        for (const cell of row.cut)
          lines.push(`  shortened: ${cell.field} shows its head; ${cell.bytes} bytes whole`);
      }
    }
    if (plan.scope === "row-update") {
      lines.push(`collection: ${plan.collection} rows=${plan.rows.length}`);
      for (const row of plan.rows) {
        lines.push(`change: row ${row.id} ${JSON.stringify(row.label)}`);
        for (const [field, after] of Object.entries(rowUpdateAfter(plan, row)))
          lines.push(
            `  ${field}: ${JSON.stringify(row.before[field])} -> ${JSON.stringify(after)}`,
          );
        for (const cell of row.cut)
          lines.push(`  shortened: ${cell.field} before shows its head; ${cell.bytes} bytes whole`);
      }
    }
    lines.push(
      `blocking-revisions: ${preview.blockingRevisions.join(",") || "none"}`,
      preview.dataLossWarning,
    );
  }
  for (const diagnostic of result.diagnostics)
    lines.push(`diagnostic: ${diagnostic.code} ${diagnostic.message}`);
  if (result.outcome === "confirmation-required")
    lines.push(`To confirm: karst confirm ${result.operationId}`);
  return Object.freeze(lines);
}

export async function runDatabaseCleanupCli(
  args: readonly string[],
  dependencies: ProjectCommandDependencies = nodeProjectCommandDependencies(),
): Promise<number> {
  if (
    args[0] !== "cleanup" ||
    args.length > 2 ||
    (args.length === 2 && (args[1] === "" || args[1]!.includes("\0") || args[1]!.startsWith("--")))
  ) {
    dependencies.io.error(DATABASE_CLEANUP_USAGE);
    return 2;
  }
  try {
    const project = await locateProjectRoot(dependencies.cwd, dependencies.projectFs);
    if (args[1] === undefined) {
      const status = await inspectDatabaseCleanupControl(project, dependencies.controlChannel);
      if (status.plans === null) dependencies.io.out("database-cleanup-plans: not inspected");
      for (const plan of status.plans ?? []) {
        dependencies.io.out(
          `plan: ${plan.cleanupId} entity=${plan.entity} scope=${plan.scope} columns=${plan.columns.map((column) => column.field).join(",")}`,
        );
      }
      if (status.operation !== null) {
        for (const line of renderDatabaseCleanup(status.operation)) dependencies.io.out(line);
      }
      return 0;
    }
    const result = await requestDatabaseCleanupControl(
      project,
      dependencies.controlChannel,
      args[1],
    );
    for (const line of renderDatabaseCleanup(result)) dependencies.io.out(line);
    return ["confirmation-required", "waiting", "completed"].includes(result.outcome) ? 0 : 1;
  } catch (error) {
    return reportProjectError(error, dependencies, "connection");
  }
}

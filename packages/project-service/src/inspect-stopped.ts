import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  canonicalProjectContentAcknowledgement,
  type AcceptedProjectRevisionV3,
  type ProjectContentAcknowledgementV2,
} from "@karst/authoring/project-session";
import { openProjectAcceptedHistoryReadOnly } from "./accepted-history-read-only.js";
import { PROJECT_SOURCE_ATTACHMENT_ID } from "./bootstrap.js";
import {
  PROJECT_CONTROL_STATUS_REVISION,
  projectInspectDiagnosticFrom,
  type ProjectAcceptedHeadStatus,
  type ProjectControlStatus,
  type ProjectInspectDiagnostic,
} from "./control-protocol.js";
import { acknowledgementStatus } from "./status.js";
import { errnoCode, errorDetail } from "@karst/authoring-surface/project-diagnostic";
import { projectHostFailed } from "./diagnostics.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import {
  FsProjectLifecycleStore,
  proveManifestBoundPgliteResource,
  proveManifestBoundProcessState,
} from "./local-process-lifecycle.js";
import { ownLocalProcessManifest } from "./local-process-manifest.js";
import { canonicalDigest } from "./atomic-store.js";
import { createFsProjectDatabaseCleanupHoldStore } from "./project-database-cleanup.js";
import { inspectPgliteInfrastructureReadOnly } from "./pglite-infrastructure.js";
import { inspectSqliteDatabaseFile, sqliteDatabaseFileLost } from "./sqlite-infrastructure.js";

function diagnosticFrom(
  error: unknown,
  fallback: ProjectInspectDiagnostic,
): ProjectInspectDiagnostic {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    typeof error.code !== "string" ||
    !("fault" in error) ||
    (error.fault !== "user" && error.fault !== "system")
  )
    return fallback;
  const repair =
    "repair" in error
      ? error.repair
      : "repairId" in error &&
          typeof error.repairId === "string" &&
          "params" in error &&
          Array.isArray(error.params) &&
          error.params.every(
            (row) =>
              typeof row === "object" &&
              row !== null &&
              "key" in row &&
              typeof row.key === "string" &&
              "value" in row &&
              typeof row.value === "string",
          )
        ? {
            id: error.repairId,
            params: Object.fromEntries(error.params.map((row) => [row.key, row.value])),
          }
        : undefined;
  return projectInspectDiagnosticFrom({
    code: error.code,
    fault: error.fault,
    message:
      "message" in error && typeof error.message === "string" ? error.message : fallback.message,
    ...(repair === undefined ? {} : { repair }),
  });
}

async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return undefined;
    throw projectHostFailed(path, "session-state-failed", errorDetail(error), error);
  }
}

async function readProjectContentAcknowledgement(
  project: ValidatedProjectRoot,
): Promise<ProjectContentAcknowledgementV2 | null> {
  const path = join(
    project.karstDirectory,
    "state/source/project-content-acknowledgements",
    `${encodeURIComponent(PROJECT_SOURCE_ATTACHMENT_ID)}.json`,
  );
  const source = await readIfPresent(path);
  if (source === undefined) return null;
  const acknowledgement = canonicalProjectContentAcknowledgement(JSON.parse(source) as unknown);
  if (acknowledgement.attachmentId !== PROJECT_SOURCE_ATTACHMENT_ID) {
    throw new TypeError("project-content acknowledgement attachment does not match its filename");
  }
  return acknowledgement;
}

export function stoppedAcceptedDeliveryStatus(
  accepted: Readonly<
    Pick<
      AcceptedProjectRevisionV3,
      "acceptedRevisionId" | "acceptedRecordId" | "head" | "deliveryIntentId"
    >
  > | null,
  acknowledged = false,
  /** Recorded history sourcing has no folder step. */
  historySourced = false,
): ProjectControlStatus["delivery"] {
  if (accepted === null || accepted.deliveryIntentId === undefined) {
    return Object.freeze({ kind: "none" });
  }
  if (acknowledged) {
    return Object.freeze({
      kind: "served",
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      acceptedHead: Object.freeze({
        ...accepted.head,
        projectId: String(accepted.head.projectId),
      }),
    });
  }
  return Object.freeze({
    kind: "pending",
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
    acceptedHead: Object.freeze({ ...accepted.head, projectId: String(accepted.head.projectId) }),
    stage: historySourced ? "publication-pending" : "source-synchronizing",
  });
}

export async function inspectStoppedProject(
  project: ValidatedProjectRoot,
): Promise<ProjectControlStatus> {
  const diagnostics: ProjectInspectDiagnostic[] = [];
  let cleanup: ProjectControlStatus["data"]["cleanup"] = Object.freeze({
    plans: null,
    operation: null,
  });
  try {
    const hold = await createFsProjectDatabaseCleanupHoldStore(project.karstDirectory).read();
    // A stopped observer cannot resolve an interrupted database transaction.
    cleanup = Object.freeze({
      plans: null,
      operation:
        hold?.result.outcome === "waiting"
          ? Object.freeze({
              ...hold.result,
              outcome: "unknown" as const,
              diagnostics: Object.freeze([
                {
                  code: "KST_DATA_CHANGE_OUTCOME_UNKNOWN",
                  fault: "system" as const,
                  message:
                    "Cleanup was interrupted; start the project service and inspect its exact database outcome.",
                  repair: {
                    id: "report-system-fault",
                    params: {
                      component: "project-database-cleanup",
                      reason: "unknown",
                      cleanupId: hold.result.preview?.plan.cleanupId ?? "",
                      operationId: hold.result.operationId ?? "",
                    },
                  },
                },
              ]),
            })
          : (hold?.result ?? null),
    });
  } catch (error) {
    diagnostics.push(
      diagnosticFrom(error, {
        code: "KST_PROMOTION_STATE_FAILED",
        fault: "system",
        message: "stopped inspect found malformed database cleanup confirmation",
      }),
    );
  }
  let acceptedHead: ProjectAcceptedHeadStatus | undefined;
  let acceptedRevision: AcceptedProjectRevisionV3 | null = null;
  let deliveryAcknowledged = false;
  let historySourced = false;
  const acceptedHistoryRoot = join(project.karstDirectory, "state", "accepted-history");
  let acceptedHistoryPresent = false;
  try {
    acceptedHistoryPresent =
      existsSync(acceptedHistoryRoot) && readdirSync(acceptedHistoryRoot).length > 0;
  } catch (error) {
    diagnostics.push(
      diagnosticFrom(error, {
        code: "KST_PROMOTION_STATE_FAILED",
        fault: "system",
        message: "stopped inspect could not classify accepted project history",
      }),
    );
  }
  if (acceptedHistoryPresent) {
    try {
      const history = await openProjectAcceptedHistoryReadOnly(project);
      try {
        const current = history.currentSelector();
        acceptedRevision = current === null ? null : await history.loadAcceptedRevision(current);
        deliveryAcknowledged = history.deliveryStatus().kind === "complete";
        historySourced = !history.nativeFilesystem;
      } finally {
        await history.close();
      }
    } catch (error) {
      diagnostics.push(
        diagnosticFrom(error, {
          code: "KST_PROMOTION_STATE_FAILED",
          fault: "system",
          message: "stopped inspect found malformed accepted project history",
        }),
      );
    }
  }
  if (acceptedRevision !== null) {
    const historyHead = Object.freeze({ ...acceptedRevision.head });
    acceptedHead = Object.freeze({
      sessionId: historyHead.sessionId,
      walEpoch: historyHead.walEpoch,
      seq: historyHead.seq,
      projectId: String(historyHead.projectId),
    });
  }
  let acknowledgement: ProjectContentAcknowledgementV2 | null = null;
  try {
    acknowledgement = await readProjectContentAcknowledgement(project);
  } catch (error) {
    diagnostics.push(
      diagnosticFrom(error, {
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        fault: "system",
        message: "stopped inspect found a malformed project-content acknowledgement",
      }),
    );
  }
  let lifecycleGeneration = 0;
  let lifecycleRecord: Awaited<ReturnType<FsProjectLifecycleStore["read"]>> = null;
  let lifecycleReadable = true;
  try {
    lifecycleRecord = await new FsProjectLifecycleStore(
      join(project.karstDirectory, "state", "lifecycle", "local-process.json"),
    ).read();
    lifecycleGeneration = lifecycleRecord?.generation ?? 0;
  } catch (error) {
    lifecycleReadable = false;
    diagnostics.push(
      diagnosticFrom(error, {
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        fault: "system",
        message: "stopped inspect found malformed durable lifecycle state",
      }),
    );
  }
  // Promotion records live in the running service only.
  const promotion: ProjectControlStatus["promotion"] = Object.freeze({
    kind: "unavailable",
    reason: "not-composed",
  });
  const sourceSynchronization: ProjectControlStatus["sourceSynchronization"] =
    acceptedHead === undefined
      ? Object.freeze({ kind: "none" })
      : historySourced
        ? Object.freeze({ kind: "not-applicable" })
        : Object.freeze({ kind: "held", acceptedHead });
  const delivery = stoppedAcceptedDeliveryStatus(
    acceptedRevision,
    deliveryAcknowledged,
    historySourced,
  );
  let databaseState: "configured-not-started" | "stopped" = "configured-not-started";
  let databaseAuthorityFailed = !lifecycleReadable;
  if (lifecycleReadable) {
    try {
      const phase = lifecycleRecord?.phase;
      const processAuthorities =
        phase === undefined
          ? []
          : phase.kind === "active"
            ? [
                { manifest: phase.active.manifest, requireProcessRecord: true },
                ...(phase.retiring === undefined
                  ? []
                  : [{ manifest: phase.retiring.manifest, requireProcessRecord: true }]),
              ]
            : phase.kind === "activating"
              ? [
                  { manifest: phase.candidate, requireProcessRecord: false },
                  ...(phase.previousActive === undefined
                    ? []
                    : [{ manifest: phase.previousActive.manifest, requireProcessRecord: true }]),
                ]
              : phase.kind === "bootstrapping"
                ? phase.previousActive === undefined
                  ? (phase.retainedManifests ?? []).map((manifest) => ({
                      manifest,
                      requireProcessRecord: true,
                    }))
                  : [{ manifest: phase.previousActive.manifest, requireProcessRecord: true }]
                : (phase.retainedManifests ?? []).map((manifest) => ({
                    manifest,
                    requireProcessRecord: true,
                  }));
      const manifests = processAuthorities.map(({ manifest }) => manifest);
      const authority = await proveManifestBoundPgliteResource(project.root, manifests);
      for (const processAuthority of processAuthorities) {
        const processState = await proveManifestBoundProcessState(processAuthority.manifest, {
          requireProcessRecord: processAuthority.requireProcessRecord,
          projectRoot: project.root,
        });
        if (processState.kind === "live") {
          throw new TypeError(
            `manifest-bound application process ${processState.processId} is still live`,
          );
        }
      }
      if (project.configuration.data.database.kind === "sqlite") {
        const file = await inspectSqliteDatabaseFile(project.root);
        if (
          file === "absent" &&
          manifests.some(
            (manifest) =>
              ownLocalProcessManifest(manifest).resources.database.kind === "borrowed-sqlite",
          )
        ) {
          const refusal = await sqliteDatabaseFileLost(project.root);
          databaseAuthorityFailed = true;
          diagnostics.push({
            code: refusal.code,
            fault: refusal.fault,
            message: refusal.message,
            repair: refusal.repair,
          });
        }
        if (file === "present") databaseState = "stopped";
      }
      if (project.configuration.data.database.kind === "pglite") {
        const infrastructure = await inspectPgliteInfrastructureReadOnly(project);
        if (infrastructure.status === "running") {
          throw new TypeError(`PGlite infrastructure remains ${infrastructure.status}`);
        }
        if (
          authority.kind === "borrowed-pglite" &&
          (infrastructure.projectInstanceId !== authority.projectInstanceId ||
            infrastructure.resourceManifestDigest !== authority.resourceManifestDigest)
        ) {
          throw new TypeError(
            "retained application manifest differs from PGlite infrastructure ownership",
          );
        }
        if (infrastructure.status === "absent" && authority.kind === "borrowed-pglite") {
          throw new TypeError("retained application manifest names absent PGlite infrastructure");
        }
        if (infrastructure.status === "stopped") databaseState = "stopped";
      }
    } catch (error) {
      databaseAuthorityFailed = true;
      diagnostics.push({
        code: "KST_PROMOTION_STATE_FAILED",
        fault: "system",
        message: `stopped inspect could not prove the manifest-bound database resource: ${errorDetail(error)}`,
      });
    }
  }
  return Object.freeze({
    statusRevision: PROJECT_CONTROL_STATUS_REVISION,
    project: "ready",
    data: Object.freeze({
      cleanup,
      database: Object.freeze({
        kind: project.configuration.data.database.kind,
        state:
          project.configuration.data.database.kind === "postgres-managed"
            ? "configured-not-started"
            : databaseState,
      }),
    }),
    configuration: Object.freeze({
      state: "current" as const,
      activeDigest: canonicalDigest(project.configuration),
    }),
    session:
      acceptedHead === undefined
        ? Object.freeze({ kind: "none" as const })
        : Object.freeze({ kind: "accepted" as const, head: acceptedHead }),
    saved: Object.freeze({ kind: "unavailable" as const, reason: "service-stopped" as const }),
    acknowledgement: acknowledgementStatus(acknowledgement),
    sourceSynchronization,
    correspondence: "unattached",
    bindingMode: "unattached",
    bindingPhase: "detached",
    confirmation:
      cleanup.operation?.outcome === "confirmation-required" &&
      cleanup.operation.operationId !== null
        ? Object.freeze({ kind: "database-cleanup", operationId: cleanup.operation.operationId })
        : Object.freeze({ kind: "none" }),
    delivery,
    baselineCost: null,
    application: databaseAuthorityFailed
      ? Object.freeze({ kind: "unavailable" as const, reason: "authority-failed" as const })
      : Object.freeze({
          kind: "inactive" as const,
          lifecycleState: "service-stopped" as const,
          lifecycleGeneration,
        }),
    promotion,
    agent: Object.freeze({ kind: "none" as const }),
    diagnostics: Object.freeze(diagnostics),
  });
}

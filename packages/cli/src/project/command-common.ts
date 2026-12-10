import {
  errorDetail,
  isProjectBoundaryDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import type {
  ProjectControlStatus,
  ProjectRootFileSystem,
  ValidatedProjectRoot,
} from "@karst/project-service";
import { controlConnectionFailed, projectHostFailed } from "@karst/project-service/diagnostics";
import { nodeProjectRootFileSystem } from "@karst/project-service/node-adapters";
import type {
  RunningNodeProjectService,
  StartNodeProjectServiceInput,
} from "@karst/project-service/node-project-service";
import type { DuplexChannel } from "@karst/os";
import { nodeDuplexChannel } from "@karst/os/node";
import {
  readValidatedBrowserRuntimeProfile,
  type BrowserRuntimeProfile,
} from "@karst/os/browser-profile";
import type { ActivityOutputEnvironment } from "./dev-output.js";
import { nodeWaitForShutdown, type ShutdownWait } from "./shutdown-wait.js";

export type { ShutdownWait } from "./shutdown-wait.js";

export interface ProjectCommandIo {
  out(message: string): void;
  error(message: string): void;
}

export interface ProjectCommandDependencies {
  readonly cwd: string;
  readonly projectFs: ProjectRootFileSystem;
  readonly controlChannel: DuplexChannel;
  readonly browserProfile?: BrowserRuntimeProfile;
  readonly waitForShutdown: () => ShutdownWait;
  readonly startProjectService: (
    project: ValidatedProjectRoot,
    input: StartNodeProjectServiceInput,
  ) => Promise<RunningNodeProjectService>;
  readonly io: ProjectCommandIo;
  /** Clock, timers, colour and log append for `karst start` output; production uses the real ones. */
  readonly activityOutput?: ActivityOutputEnvironment;
  /** Ends the process of a `karst start` that failed; absent, the command only returns its code. */
  readonly exitFailedStart?: (code: number) => void;
  /** The host platform `karst start` admits a project path for; absent, `process.platform`. */
  readonly platform?: NodeJS.Platform;
}

/**
 * `export` and Helm's local Export run the command's own eject projection under the running
 * release's policy (a source checkout has none and refuses with KST_INSTALLED_PACKAGE_MISSING): the URL of the module
 * that holds that port (`release-export.ts`; the release bundles it as `karst-export.js`), which the
 * service loads on first use on the thread that holds history.
 */
export function releaseExportModule(): string {
  return new URL(
    import.meta.url.endsWith(".ts") ? "./release-export.ts" : "./karst-export.js",
    import.meta.url,
  ).href;
}

export function nodeProjectCommandDependencies(): ProjectCommandDependencies {
  const browserProfile = readValidatedBrowserRuntimeProfile();
  return {
    cwd: process.cwd(),
    projectFs: nodeProjectRootFileSystem,
    controlChannel: nodeDuplexChannel,
    browserProfile,
    waitForShutdown: nodeWaitForShutdown,
    // Loaded on first use: the commands that only talk to a running service never start one.
    startProjectService: async (project, input) =>
      (await import("@karst/project-service/node-project-service")).startNodeProjectService(
        project,
        input,
        {
          // Dependency changes run as transactions: tool operations and observed file changes.
          observeDependencyChanges: true,
          exporterModule: releaseExportModule(),
        },
      ),
    io: {
      out: (message) => console.log(message),
      error: (message) => console.error(message),
    },
    exitFailedStart: (code) => process.exit(code),
  };
}

function renderHead(head: {
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly seq: number;
  readonly projectId: string;
}): string {
  return `sessionId=${head.sessionId} epoch=${head.walEpoch} seq=${head.seq} projectId=${head.projectId}`;
}

function renderSession(status: ProjectControlStatus["session"]): string {
  if (status.kind === "accepted") {
    return `accepted ${renderHead(status.head)}`;
  }
  return status.kind;
}

function renderSaved(status: ProjectControlStatus["saved"]): string {
  if (status.kind === "captured") {
    return (
      `captured attachmentId=${status.revision.attachmentId} ` +
      `bindingIncarnation=${status.revision.bindingIncarnation} ` +
      `generation=${status.revision.generation} contentId=${status.revision.contentId}`
    );
  }
  if (status.kind === "unavailable") return `unavailable (${status.reason})`;
  return status.kind;
}

function renderAcknowledgement(status: ProjectControlStatus["acknowledgement"]): string {
  if (status.kind === "present") {
    return `present generation=${status.acknowledgement.generation} sources=${status.acknowledgement.sourceCount}`;
  }
  return status.kind;
}

function renderSource(status: ProjectControlStatus["sourceSynchronization"]): string {
  if (status.kind === "synchronized") {
    return (
      `synchronized accepted={${renderHead(status.acceptedHead)}} ` +
      `generation=${status.generation} contentId=${status.contentId} sources=${status.sourceCount}`
    );
  }
  if (status.kind === "held") return `held accepted={${renderHead(status.acceptedHead)}}`;
  if (status.kind === "not-applicable") return "no source folder";
  return "none";
}

function renderApplication(status: ProjectControlStatus["application"]): string {
  if (status.kind === "unavailable") return `unavailable (${status.reason})`;
  if (status.kind === "inactive") {
    return `inactive state=${status.lifecycleState} generation=${status.lifecycleGeneration}`;
  }
  if (status.kind === "active") {
    return (
      `active accepted={${renderHead(status.acceptedHead)}} publication=${status.publicationRef} ` +
      `version=${status.versionId} generation=${status.lifecycleGeneration} manifest=${status.manifestDigest} ` +
      `endpoint=http://${status.endpoint.host}:${status.endpoint.port}`
    );
  }
  return status.kind;
}

function renderPromotion(status: ProjectControlStatus["promotion"]): string {
  if (status.kind === "unavailable") return `unavailable (${status.reason})`;
  if (status.kind === "served") {
    const availability =
      status.availability === "active" ? "active" : "durable-prior (not currently admitted)";
    return (
      `served availability=${availability} accepted={${renderHead(status.acceptedHead)}} ` +
      `cursor=${status.promotionCursor.epoch}:${status.promotionCursor.seq} ` +
      `publication=${status.publicationRef} version=${status.versionId}`
    );
  }
  return status.kind;
}

function renderAgent(status: ProjectControlStatus["agent"]): string {
  if (status.kind === "attached") {
    const presets = Object.entries(status.presets)
      .map(([preset, count]) => `${preset}=${String(count)}`)
      .join(" ");
    return `attached count=${status.count} ${presets} ids=${status.attachmentIds.join(",")}`;
  }
  return status.kind;
}

function renderCandidateKey(key: {
  readonly workspace: {
    readonly attachmentId: string;
    readonly bindingIncarnation: number;
    readonly generation: number;
    readonly contentId: string;
  };
  readonly head: {
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly seq: number;
    readonly projectId: string;
  };
  readonly derivationFingerprint: string;
}): string {
  return (
    `workspace={attachmentId=${key.workspace.attachmentId} ` +
    `bindingIncarnation=${key.workspace.bindingIncarnation} generation=${key.workspace.generation} ` +
    `contentId=${key.workspace.contentId}} head={${renderHead(key.head)}} ` +
    `derivationFingerprint=${key.derivationFingerprint}`
  );
}

function renderBindingPhase(status: ProjectControlStatus["bindingPhase"]): string {
  return status;
}

function renderConfirmation(status: ProjectControlStatus["confirmation"]): string {
  if (status.kind === "required") {
    return `required patchId=${status.patchId} candidate={${renderCandidateKey(status.candidateKey)}}`;
  }
  if (status.kind === "agent-working-draft") {
    return `agent-working-draft ${status.operations
      .map(
        (operation) =>
          `operationId=${operation.operationId} basis={${renderHead(operation.basis)}} ` +
          `classification={reasons=[${operation.classification.reasons.join(",")}]` +
          `${operation.classification.renameQuestions === undefined ? "" : ` renameQuestions=[${operation.classification.renameQuestions.map((question) => question.id).join(",")}]`}` +
          `${operation.classification.misfits === undefined ? "" : ` misfits=[${operation.classification.misfits.map((misfit) => misfit.id).join(",")}]`}}`,
      )
      .join(" | ")}`;
  }
  if (status.kind === "database-cleanup")
    return `database-cleanup operationId=${status.operationId}`;
  if (status.kind === "dependency-change")
    return `dependency-change operationId=${status.operationId}`;
  return status.kind;
}

function renderDelivery(status: ProjectControlStatus["delivery"]): string {
  if (status.kind === "none") return status.kind;
  if (status.kind === "served") {
    return `served accepted={${renderHead(status.acceptedHead)}}`;
  }
  if (status.kind === "pending") {
    return `pending stage=${status.stage} accepted={${renderHead(status.acceptedHead)}}`;
  }
  return (
    `held stage=${status.stage} accepted={${renderHead(status.acceptedHead)}} ` +
    `diagnostic=${status.diagnostic.code} ${status.diagnostic.message}`
  );
}

function renderBaselineCost(status: ProjectControlStatus["baselineCost"]): readonly string[] {
  if (status === null) return ["none"];
  const lines: string[] = [];
  if (status.capture !== null) {
    const capture = status.capture;
    lines.push(
      `capture fullCapture=${String(capture.fullCapture)} operation=${capture.operation} ` +
        `filesEnumerated=${capture.filesEnumerated} bytesEnumerated=${capture.bytesEnumerated} ` +
        `filesRead=${capture.filesRead} bytesRead=${capture.bytesRead} ` +
        `filesHashed=${capture.filesHashed} bytesHashed=${capture.bytesHashed} ` +
        `durationMs=${capture.durationMs} outcome=${capture.outcome}`,
    );
  }
  if (status.derivation !== null) {
    const derivation = status.derivation;
    lines.push(
      `derivation fullDerivation=${String(derivation.fullDerivation)} ` +
        `filesParsed=${derivation.filesParsed} filesNormalized=${derivation.filesNormalized} ` +
        `filesReconciled=${derivation.filesReconciled} durationMs=${derivation.durationMs} ` +
        `outcome=${derivation.outcome}`,
    );
  }
  return lines.length === 0 ? ["none"] : lines;
}

function renderData(status: ProjectControlStatus["data"]): string {
  return `database kind=${status.database.kind} state=${status.database.state}`;
}

function renderConfiguration(status: ProjectControlStatus["configuration"]): string {
  if (status.state === "restart-required") {
    return `restart-required activeDigest=${status.activeDigest} observedDigest=${status.observedDigest}`;
  }
  return `${status.state} activeDigest=${status.activeDigest}`;
}

export function renderProjectStatus(status: ProjectControlStatus): readonly string[] {
  const lines = [
    `project: ${status.project}`,
    `data: ${renderData(status.data)}`,
    `configuration: ${renderConfiguration(status.configuration)}`,
    `session: ${renderSession(status.session)}`,
    `saved: ${renderSaved(status.saved)}`,
    `acknowledgement: ${renderAcknowledgement(status.acknowledgement)}`,
    `source-synchronization: ${renderSource(status.sourceSynchronization)}`,
    `correspondence: ${status.correspondence}`,
    `binding-phase: ${renderBindingPhase(status.bindingPhase)}`,
    `bindingMode: ${status.bindingMode}`,
    `confirmation: ${renderConfirmation(status.confirmation)}`,
    `delivery: ${renderDelivery(status.delivery)}`,
    `application: ${renderApplication(status.application)}`,
    `promotion: ${renderPromotion(status.promotion)}`,
    ...(status.viewing === undefined
      ? []
      : [
          `viewing: ${status.viewing.selection.mode} generation=${status.viewing.selection.generation}` +
            (status.viewing.selection.mode === "historical"
              ? ` target=${status.viewing.selection.target.acceptedRevisionId}/${status.viewing.selection.target.acceptedRecordId}`
              : "") +
            (status.viewing.activation === null
              ? " activation=none"
              : status.viewing.activation.kind === "active"
                ? " activation=active"
                : ` activation=held reason=${status.viewing.activation.reason} detail=${status.viewing.activation.detail}`),
        ]),
    `agent: ${renderAgent(status.agent)}`,
  ];
  if (status.data.cleanup.plans === null) lines.push("database-cleanup-plans: not inspected");
  for (const plan of status.data.cleanup.plans ?? []) {
    lines.push(
      `database-cleanup-plan: ${plan.cleanupId} entity=${plan.entity} scope=${plan.scope} columns=${plan.columns.map((column) => column.field).join(",")}`,
    );
  }
  const cleanup = status.data.cleanup.operation;
  if (cleanup !== null)
    lines.push(`database-cleanup: ${cleanup.outcome} operationId=${cleanup.operationId}`);
  for (const cost of renderBaselineCost(status.baselineCost)) lines.push(`baseline-cost: ${cost}`);
  for (const diagnostic of status.diagnostics) {
    lines.push(
      `diagnostic: ${diagnostic.code} ${diagnostic.message}${
        diagnostic.repair === undefined
          ? ""
          : ` repair=${diagnostic.repair.id} params=${JSON.stringify(diagnostic.repair.params)}`
      }`,
    );
  }
  return Object.freeze(lines);
}

export function reportProjectError(
  error: unknown,
  dependencies: ProjectCommandDependencies,
  fallback: "host" | "connection",
): number {
  const diagnostic = isProjectBoundaryDiagnosticError(error)
    ? error
    : fallback === "host"
      ? projectHostFailed(dependencies.cwd, "uncoded-failure", errorDetail(error), error)
      : controlConnectionFailed(dependencies.cwd, "uncoded-failure", errorDetail(error), error);
  dependencies.io.error(
    `${diagnostic.message} [fault=${diagnostic.fault} repair=${diagnostic.repair.id} ` +
      `params=${JSON.stringify(diagnostic.repair.params)}]`,
  );
  return 1;
}

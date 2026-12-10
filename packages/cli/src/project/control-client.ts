import { sha256Hex } from "@karst/crypto";
import { dirname, join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import type { DuplexChannel } from "@karst/os";
import { nodeDuplexChannel } from "@karst/os/node";
import {
  parseProjectHistoryRequestV1,
  type HistoryShapeMisfitChoiceV1,
  type HistoryShapeRenameAnswerV1,
  type ProjectHistoryRequestV1,
  type ProjectHistoryResultV1,
} from "@karst/authoring-surface/project-history-contract";
import {
  PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES,
  PROJECT_CONTROL_MAX_FRAME_BYTES,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  decodeProjectControlReply,
  encodeProjectControlRequest,
} from "@karst/project-service/control-protocol";
import {
  ExportStreamError,
  parseExportArchive,
  splitControlReply,
} from "@karst/project-service/control-stream";
import {
  ProjectDiagnosticError,
  errnoCode,
  errorDetail,
} from "@karst/authoring-surface/project-diagnostic";
import {
  agentAttachmentRefused,
  authoringOutcomeUnknown,
  authoringUnavailable,
  providerSessionInUse,
  providerSessionSelectionRefused,
  controlConnectionFailed,
  controlProtocolFailed,
  invalidAgentProtocolComposition,
  projectHostFailed,
  projectRootMissing,
  projectServiceRequired,
  karstConfigurationInvalid,
  unknownAgentConfigurationIdentity,
} from "@karst/project-service/diagnostics";
import type {
  ProjectAgentAttachmentGrant,
  ProjectControlReply,
  ProjectControlRequest,
  ProjectControlStatus,
  ProjectControlConfirmationOutcome,
  ProjectControlProviderSessionRequest,
  ProjectControlProviderSessionResult,
  ProjectProviderSessionClaimReason,
  ProjectProviderSessionSelectionReason,
  ProjectProviderSessionKind,
  LocatedProjectRoot,
  DatabaseCleanupResultV1,
  DatabaseCleanupStatusV1,
  ReprintBatchResultV1,
  ProjectExportRequestV1,
  ProjectExportResultV1,
} from "@karst/project-service";

export type ControlInspectionResult =
  | { readonly service: "stopped" }
  /** The service process published its control channel and its service has not started yet. */
  | { readonly service: "starting" }
  | { readonly service: "running"; readonly status: ProjectControlStatus };

export interface ControlConfirmationResult {
  readonly outcome: ProjectControlConfirmationOutcome;
  readonly status: ProjectControlStatus;
}

function replyBound(request: ProjectControlRequest): number {
  return request.method === "attach-agent"
    ? PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES
    : PROJECT_CONTROL_MAX_FRAME_BYTES;
}

/** Idle reply bounds of the bounded control requests. Tests pass shorter ones instead of waiting. */
export interface ControlReplyTimeouts {
  /** A live service may still be loading modules after restart. */
  readonly inspectMs: number;
  /** Attach, detach and confirm may wait for an in-flight delivery or cold application restart. */
  readonly transactionMs: number;
}

export const CONTROL_REPLY_TIMEOUTS: ControlReplyTimeouts = Object.freeze({
  inspectMs: 10_000,
  transactionMs: 60_000,
});

function replyTimeoutMs(request: ProjectControlRequest, timeouts: ControlReplyTimeouts): number {
  // Cleanup queues for ordinary database locks; elapsed time is not a refusal.
  if (
    request.method === "confirm" &&
    ("cleanupOperationId" in request || "dependencyChangeId" in request)
  )
    return 0;
  // Reprint is an ordinary accepted change queued behind other writers.
  if (request.method === "reprint") return 0;
  // Export waits for the service process to recover history, then projects the whole tree before its reply.
  if (request.method === "export") return 0;
  if (request.method === "history" && request.request.kind !== "read_history") return 0;
  if (request.method === "inspect-database-cleanup") return 2_000;
  return request.method === "inspect" ? timeouts.inspectMs : timeouts.transactionMs;
}

async function exchangeControl(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  request: ProjectControlRequest,
  options: { readonly absent: "stopped" | "required"; readonly timeouts?: ControlReplyTimeouts },
): Promise<ControlInspectionResult | ProjectControlReply> {
  const reply = await exchangeControlBytes(project, channel, request, {
    ...options,
    maxBytes: replyBound(request),
  });
  if ("service" in reply) return reply;
  return decodeReply(reply);
}

/** Decodes a reply frame; any non-coded failure is the coded `invalid-shape` refusal. */
function decodeReply(bytes: Uint8Array): ProjectControlReply {
  try {
    return Object.freeze(decodeProjectControlReply(bytes));
  } catch (error) {
    throw error instanceof ProjectDiagnosticError
      ? error
      : controlProtocolFailed("invalid-shape", errorDetail(error), error);
  }
}

/** One request; resolves with every reply byte once the service process ended its half, or "stopped". */
async function exchangeControlBytes(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  request: ProjectControlRequest,
  options: {
    readonly absent: "stopped" | "required";
    readonly maxBytes: number;
    readonly timeouts?: ControlReplyTimeouts;
  },
): Promise<ControlInspectionResult | Uint8Array> {
  const maxBytes = options.maxBytes;
  // Inspect is observational and bounded. Attach, detach, and confirm
  // coordinate writer ownership and may wait for an in-flight accepted-head
  // delivery or cold application restart before they can reply. The bound is an
  // idle bound: it covers the connect and restarts on every received chunk.
  const timeoutMs = replyTimeoutMs(request, options.timeouts ?? CONTROL_REPLY_TIMEOUTS);
  let socket: Duplex;
  try {
    socket = await channel.connect(project.controlSocketPath, timeoutMs === 0 ? {} : { timeoutMs });
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT" || code === "ECONNREFUSED") {
      if (options.absent === "stopped") return Object.freeze({ service: "stopped" });
      throw projectServiceRequired(project.root);
    }
    if (code === "ETIMEDOUT") {
      throw controlConnectionFailed(
        project.controlSocketPath,
        "read-failed",
        "timed out waiting for reply",
      );
    }
    throw controlConnectionFailed(
      project.controlSocketPath,
      "connect-failed",
      error instanceof Error ? error.message : String(error),
      error,
    );
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const settle = (): void => {
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      socket.destroy();
    };
    const finish = (result: Uint8Array): void => {
      if (settled) return;
      settle();
      resolve(result);
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      settle();
      reject(error);
    };
    // Matches the old socket.setTimeout: a request is one frame capped at PROJECT_CONTROL_MAX_FRAME_BYTES (64 KiB), which fits the Unix socket send buffer in one write, so there is no long write phase to cover.
    const restartIdleTimer = (): void => {
      if (timeoutMs === 0 || settled) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        fail(
          controlConnectionFailed(
            project.controlSocketPath,
            "read-failed",
            "timed out waiting for reply",
          ),
        );
      }, timeoutMs);
      timer.unref();
    };

    socket.on("data", (chunk: Buffer) => {
      if (settled) return;
      restartIdleTimer();
      bytes += chunk.byteLength;
      if (bytes > maxBytes) {
        fail(controlProtocolFailed("oversized-frame", `reply exceeds ${maxBytes} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    socket.once("end", () => {
      if (settled) return;
      if (bytes === 0) {
        fail(controlProtocolFailed("empty-frame", "live control connection returned no reply"));
        return;
      }
      finish(Buffer.concat(chunks, bytes));
    });
    socket.once("close", () => {
      if (!settled) {
        fail(
          controlConnectionFailed(
            project.controlSocketPath,
            "read-failed",
            "control connection closed before a complete reply",
          ),
        );
      }
    });
    socket.once("error", (error) => {
      fail(
        controlConnectionFailed(project.controlSocketPath, "write-failed", error.message, error),
      );
    });
    restartIdleTimer();
    socket.end(Buffer.from(encodeProjectControlRequest(request)));
  });
}

export async function inspectControlServer(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  timeouts: ControlReplyTimeouts = CONTROL_REPLY_TIMEOUTS,
): Promise<ControlInspectionResult> {
  const result = await exchangeControl(
    project,
    channel,
    {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "inspect",
    },
    { absent: "stopped", timeouts },
  );
  if ("service" in result) return result;
  if (!result.ok) refuseReply(project, result);
  if (result.result.kind === "starting") return Object.freeze({ service: "starting" });
  if (result.result.kind !== "inspect") {
    throw controlProtocolFailed("invalid-shape", "inspect reply returned the wrong result arm");
  }
  return Object.freeze({ service: "running", status: result.result.status });
}

export async function providerSessionControl(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  input: ProjectControlProviderSessionRequest,
): Promise<ProjectControlProviderSessionResult> {
  const reply = asReply(
    await exchangeControl(
      project,
      channel,
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "provider-session",
        ...input,
      },
      { absent: "required" },
    ),
  );
  if (!reply.ok) refuseReply(project, reply);
  if (reply.result.kind !== "provider-session") {
    throw controlProtocolFailed(
      "invalid-shape",
      "provider-session reply returned the wrong result arm",
    );
  }
  const result = reply.result;
  if (
    input.action === "status"
      ? typeof result.inUse !== "boolean" || result.reservationToken !== undefined
      : input.action === "reserve-transition"
        ? typeof result.reservationToken !== "string" || result.inUse !== undefined
        : result.inUse !== undefined || result.reservationToken !== undefined
  ) {
    throw controlProtocolFailed(
      "invalid-shape",
      "provider-session reply does not match its action",
    );
  }
  return result;
}

/** Private in-process caller for hooks that own the control socket path, but not a project object. */
export function providerSessionControlAtSocket(
  socketPath: string,
  input: ProjectControlProviderSessionRequest,
): Promise<ProjectControlProviderSessionResult> {
  const socketsDirectory = dirname(socketPath);
  const root = resolve(socketsDirectory, "../..");
  const project: LocatedProjectRoot = Object.freeze({
    root,
    configurationPath: join(root, "karst.config.json"),
    karstDirectory: join(root, ".karst"),
    socketsDirectory,
    controlSocketPath: socketPath,
  });
  return providerSessionControl(project, nodeDuplexChannel, input);
}

function asReply(value: ControlInspectionResult | ProjectControlReply): ProjectControlReply {
  if ("service" in value) {
    throw controlProtocolFailed("invalid-shape", "control client expected a protocol reply");
  }
  return value;
}

function refuseReply(project: LocatedProjectRoot, reply: ProjectControlReply): never {
  if (reply.ok) {
    throw controlProtocolFailed("invalid-shape", "control client expected a refusal");
  }
  const error = reply.error;
  if (error.code === "KST_AGENT_ATTACHMENT_REFUSED") {
    throw agentAttachmentRefused(
      project.controlSocketPath,
      error.reason,
      "project service refused the agent attachment",
    );
  }
  if (error.code === "KST_PROVIDER_SESSION_IN_USE") {
    throw providerSessionInUse(
      error.provider as ProjectProviderSessionKind,
      error.sessionId,
      error.reason as ProjectProviderSessionClaimReason,
    );
  }
  if (error.code === "KST_PROVIDER_SESSION_UNSELECTABLE") {
    throw providerSessionSelectionRefused(
      error.provider as ProjectProviderSessionKind,
      error.reason as ProjectProviderSessionSelectionReason,
    );
  }
  if (error.code === "KST_PROJECT_ROOT_MISSING") {
    throw projectRootMissing(project.root);
  }
  if (error.code === "KST_CONFIGURATION_INVALID") {
    throw karstConfigurationInvalid(
      project.configurationPath,
      error.reason,
      "project service refused the agent request",
    );
  }
  if (error.code === "KST_PROJECT_HOST_OPERATION_FAILED") {
    throw projectHostFailed(
      project.root,
      error.reason,
      "project service refused the agent request",
    );
  }
  if (error.code === "KST_UNKNOWN_AGENT_CONFIGURATION") {
    throw unknownAgentConfigurationIdentity(error.path, error.registry, error.identity);
  }
  if (error.code === "KST_DUPLICATE_AGENT_TOOL_NAME") {
    throw invalidAgentProtocolComposition(
      error.path,
      error.reason,
      error.toolName,
      error.protocolIds,
    );
  }
  if (
    error.code === "KST_AUTHORING_STOPPED" ||
    error.code === "KST_AUTHORING_STOPPED_NOT_RESTARTED"
  )
    throw authoringUnavailable(error.reason, "project service refused");
  if (error.code === "KST_AUTHORING_OUTCOME_UNKNOWN") throw authoringOutcomeUnknown(error.request);
  throw controlProtocolFailed(error.reason, "project service refused the agent request");
}

export async function attachAgentControl(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  timeouts: ControlReplyTimeouts = CONTROL_REPLY_TIMEOUTS,
  /** The terminal client, when it is not Pi: its prompt then omits Pi's `update_plan`. */
  harness?: "claude",
): Promise<{
  readonly status: ProjectControlStatus;
  readonly attachment: ProjectAgentAttachmentGrant;
}> {
  const reply = asReply(
    await exchangeControl(
      project,
      channel,
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "attach-agent",
        ...(harness === undefined ? {} : { harness }),
      },
      { absent: "required", timeouts },
    ),
  );
  if (!reply.ok) refuseReply(project, reply);
  if (reply.result.kind !== "attachment") {
    throw controlProtocolFailed(
      "invalid-shape",
      "attach-agent reply returned the wrong result arm",
    );
  }
  return Object.freeze({ status: reply.result.status, attachment: reply.result.attachment });
}

export async function detachAgentControl(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  grant: { readonly attachmentId: string; readonly credential: string },
  timeouts: ControlReplyTimeouts = CONTROL_REPLY_TIMEOUTS,
): Promise<ProjectControlStatus> {
  const reply = asReply(
    await exchangeControl(
      project,
      channel,
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "detach-agent",
        attachmentId: grant.attachmentId,
        credential: grant.credential,
      },
      { absent: "required", timeouts },
    ),
  );
  if (!reply.ok) refuseReply(project, reply);
  if (reply.result.kind !== "detach") {
    throw controlProtocolFailed(
      "invalid-shape",
      "detach-agent reply returned the wrong result arm",
    );
  }
  return reply.result.status;
}

/**
 * Confirm the exact candidate currently displayed by inspection. The client
 * deliberately performs inspection immediately before constructing the
 * request, so an identifier cannot be paired with a newer candidate or hold.
 * Workspace confirmations retain the patch id/candidate-key arm; agent
 * mutation confirmations use only the retained operation id.
 */
export async function confirmProjectControl(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  operationId: string,
  /** The person's answer to each misfit a working-draft operation lists. */
  choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>,
  /** The answer to each rename question a working-draft operation lists. */
  renames?: Readonly<Record<string, HistoryShapeRenameAnswerV1>>,
): Promise<ControlConfirmationResult> {
  if (operationId.length === 0) {
    throw controlProtocolFailed("invalid-shape", "confirmation operation id is empty");
  }
  if (renames !== undefined && /^(dep1|dbc1)_b3:/u.test(operationId)) {
    throw controlProtocolFailed(
      "invalid-shape",
      "only an agent working-draft confirmation takes rename answers",
    );
  }
  if (choices !== undefined && /^(dep1|dbc1)_b3:/u.test(operationId)) {
    throw controlProtocolFailed(
      "invalid-shape",
      "only an agent working-draft confirmation takes misfit choices",
    );
  }
  if (/^dep1_b3:[0-9a-f]{32}$/u.test(operationId)) {
    // The install and activation run inside this request; elapsed time is not a refusal.
    const reply = asReply(
      await exchangeControl(
        project,
        channel,
        {
          protocol: PROJECT_CONTROL_PROTOCOL,
          revision: PROJECT_CONTROL_REVISION,
          method: "confirm",
          dependencyChangeId: operationId,
        },
        { absent: "required" },
      ),
    );
    if (!reply.ok) refuseReply(project, reply);
    if (reply.result.kind !== "confirmation" || reply.result.outcome.kind !== "dependency-change") {
      throw controlProtocolFailed(
        "invalid-shape",
        "dependency change confirmation returned the wrong result arm",
      );
    }
    return Object.freeze({ outcome: reply.result.outcome, status: reply.result.status });
  }
  if (/^dbc1_b3:[0-9a-f]{32}$/u.test(operationId)) {
    const status = await inspectDatabaseCleanupControl(project, channel);
    if (status.operation?.operationId !== operationId) {
      throw controlProtocolFailed(
        "invalid-shape",
        "cleanup identifier does not match the retained preview",
      );
    }
    const reply = asReply(
      await exchangeControl(
        project,
        channel,
        {
          protocol: PROJECT_CONTROL_PROTOCOL,
          revision: PROJECT_CONTROL_REVISION,
          method: "confirm",
          cleanupOperationId: operationId,
        },
        { absent: "required" },
      ),
    );
    if (!reply.ok) refuseReply(project, reply);
    if (reply.result.kind !== "confirmation" || reply.result.outcome.kind !== "database-cleanup") {
      throw controlProtocolFailed(
        "invalid-shape",
        "cleanup confirmation returned the wrong result arm",
      );
    }
    return Object.freeze({ outcome: reply.result.outcome, status: reply.result.status });
  }
  const inspection = await inspectControlServer(project, channel);
  if (inspection.service !== "running") throw projectServiceRequired(project.root);
  const confirmation = inspection.status.confirmation;
  if (
    (choices !== undefined || renames !== undefined) &&
    confirmation.kind !== "agent-working-draft"
  ) {
    throw controlProtocolFailed(
      "invalid-shape",
      "only an agent working-draft confirmation takes misfit choices or rename answers",
    );
  }
  let request: ProjectControlRequest;
  if (confirmation.kind === "required") {
    if (inspection.status.bindingPhase !== "awaiting-confirmation") {
      throw controlProtocolFailed(
        "invalid-shape",
        "project service has no held confirmation candidate",
      );
    }
    if (confirmation.patchId !== operationId) {
      throw controlProtocolFailed(
        "invalid-shape",
        "confirmation identifier does not match the held candidate",
      );
    }
    request = {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "confirm",
      patchId: operationId,
      candidateKey: confirmation.candidateKey,
    };
  } else if (confirmation.kind === "agent-working-draft") {
    // Nothing is parked, so there is no phase to gate on; what makes an
    // operation confirmable is that the project still lists it. One process
    // serves several conversations, so the requested id is matched against
    // every listed operation rather than only the first.
    const selected = confirmation.operations.find(
      (operation) => operation.operationId === operationId,
    );
    if (selected === undefined) {
      throw controlProtocolFailed(
        "invalid-shape",
        "confirmation identifier does not match a pending working-draft acceptance",
      );
    }
    request = {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "confirm",
      operationId: selected.operationId,
      ...(choices === undefined ? {} : { choices }),
      ...(renames === undefined ? {} : { renames }),
    };
  } else {
    throw controlProtocolFailed(
      "invalid-shape",
      "project service has no held confirmation candidate",
    );
  }
  const reply = asReply(await exchangeControl(project, channel, request, { absent: "required" }));
  if (!reply.ok) refuseReply(project, reply);
  if (reply.result.kind !== "confirmation") {
    throw controlProtocolFailed("invalid-shape", "confirm reply returned the wrong result arm");
  }
  return Object.freeze({ outcome: reply.result.outcome, status: reply.result.status });
}

export async function requestDatabaseCleanupControl(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  cleanupId: string,
): Promise<DatabaseCleanupResultV1> {
  const reply = asReply(
    await exchangeControl(
      project,
      channel,
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "database-cleanup",
        cleanupId,
      },
      { absent: "required" },
    ),
  );
  if (!reply.ok) refuseReply(project, reply);
  if (reply.result.kind !== "database-cleanup") {
    throw controlProtocolFailed("invalid-shape", "cleanup request returned the wrong result arm");
  }
  return reply.result.result;
}

export async function inspectDatabaseCleanupControl(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
): Promise<DatabaseCleanupStatusV1> {
  const reply = asReply(
    await exchangeControl(
      project,
      channel,
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "inspect-database-cleanup",
      },
      { absent: "required" },
    ),
  );
  if (!reply.ok) refuseReply(project, reply);
  if (reply.result.kind !== "database-cleanup-status") {
    throw controlProtocolFailed(
      "invalid-shape",
      "cleanup inspection returned the wrong result arm",
    );
  }
  return reply.result.status;
}

/**
 * Reprint `paths` (every module file when absent) through the running service,
 * which submits the changed files in accepted chunks of at most 64.
 */
export async function reprintControl(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  paths: readonly [string, ...string[]] | undefined,
): Promise<ReprintBatchResultV1> {
  const reply = asReply(
    await exchangeControl(
      project,
      channel,
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "reprint",
        ...(paths === undefined ? {} : { paths }),
      },
      { absent: "required" },
    ),
  );
  if (!reply.ok) refuseReply(project, reply);
  if (reply.result.kind !== "reprint") {
    throw controlProtocolFailed("invalid-shape", "reprint returned the wrong result arm");
  }
  return reply.result.result;
}

export async function historyControl(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  request: ProjectHistoryRequestV1,
): Promise<ProjectHistoryResultV1> {
  const reply = asReply(
    await exchangeControl(
      project,
      channel,
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "history",
        request: parseProjectHistoryRequestV1(request),
      },
      { absent: "required" },
    ),
  );
  if (!reply.ok) refuseReply(project, reply);
  if (reply.result.kind !== "history") {
    throw controlProtocolFailed("invalid-shape", "history returned the wrong result arm");
  }
  return reply.result.result;
}

export type ExportControlResult =
  | Extract<ProjectExportResultV1, { readonly outcome: "refused" }>
  | (Extract<ProjectExportResultV1, { readonly outcome: "exported" }> & {
      /** Every file of the streamed archive, by its path in the tree. */
      readonly files: ReadonlyMap<string, Uint8Array>;
    });

/**
 * Ask a live service process for `karst eject --native` of its accepted history, streamed over the control
 * channel; "stopped" when none answers. The archive is accepted only when it ended with its
 * terminal line and its file count, byte count and SHA-256 match; anything else is KST_CONTROL_PROTOCOL_INVALID
 * `incomplete-stream`, and an error line is rethrown as the coded failure the service process sent.
 */
export async function exportControl(
  project: LocatedProjectRoot,
  channel: DuplexChannel,
  request: ProjectExportRequestV1,
): Promise<ExportControlResult | "stopped"> {
  const bytes = await exchangeControlBytes(
    project,
    channel,
    {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "export",
      ...request,
    },
    { absent: "stopped", maxBytes: Number.POSITIVE_INFINITY },
  );
  if (!(bytes instanceof Uint8Array)) return "stopped";
  const incomplete = (detail: string, cause?: unknown) =>
    controlProtocolFailed("incomplete-stream", `export archive: ${detail}`, cause);
  let split: ReturnType<typeof splitControlReply>;
  try {
    split = splitControlReply(bytes);
  } catch (error) {
    throw incomplete(errorDetail(error), error);
  }
  const reply = decodeReply(split.head);
  if (!reply.ok) {
    if (split.rest.byteLength !== 0) throw incomplete("an error reply is followed by bytes");
    refuseReply(project, reply);
  }
  if (reply.result.kind !== "export") {
    throw controlProtocolFailed("invalid-shape", "export returned the wrong result arm");
  }
  const result = reply.result.result;
  if (result.outcome === "refused") {
    if (split.rest.byteLength !== 0) throw incomplete("a refusal is followed by bytes");
    return result;
  }
  let archive: ReturnType<typeof parseExportArchive>;
  try {
    archive = parseExportArchive(split.rest);
  } catch (error) {
    if (error instanceof ExportStreamError) throw incomplete(error.message, error);
    throw error;
  }
  if (archive.kind === "error") {
    // The same validation as any error reply, then the same coded refusal.
    refuseReply(
      project,
      decodeReply(
        new TextEncoder().encode(
          `${JSON.stringify({
            protocol: PROJECT_CONTROL_PROTOCOL,
            revision: PROJECT_CONTROL_REVISION,
            ok: false,
            error: archive.error,
          })}\n`,
        ),
      ),
    );
  }
  if (sha256Hex(archive.digested) !== archive.end.sha256) {
    throw incomplete("its SHA-256 differs from its end line");
  }
  return Object.freeze({
    ...result,
    files: new Map(archive.files.map((file) => [file.path, file.bytes])),
  });
}

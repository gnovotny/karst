import { createSha256Stream } from "@karst/crypto";
import type { Duplex } from "node:stream";
import {
  PROJECT_CONTROL_MAX_FRAME_BYTES,
  PROJECT_FOUNDATION_STATUS,
  attachmentErrorProjectControlReply,
  decodeProjectControlRequest,
  confirmationProjectControlReply,
  databaseCleanupProjectControlReply,
  databaseCleanupStatusProjectControlReply,
  detachProjectControlReply,
  encodeProjectControlAttachmentReply,
  encodeProjectControlReply,
  errorProjectControlReply,
  invalidAgentProtocolCompositionErrorProjectControlReply,
  inspectProjectControlReply,
  startingProjectControlReply,
  historyProjectControlReply,
  projectHostErrorProjectControlReply,
  reprintProjectControlReply,
  exportProjectControlReply,
  projectRootErrorProjectControlReply,
  providerSessionErrorProjectControlReply,
  providerSessionProjectControlReply,
  providerSessionSelectionErrorProjectControlReply,
  authoringStoppedErrorProjectControlReply,
  karstConfigurationErrorProjectControlReply,
  unknownAgentConfigurationErrorProjectControlReply,
  type ProjectAgentAttachmentGrant,
  type ProjectControlProviderSessionRequest,
  type ProjectControlProviderSessionResult,
  type ProjectProviderSessionClaimReason,
  type ProjectProviderSessionKind,
  type ProjectProviderSessionSelectionReason,
  type ProjectControlReply,
  type ProjectControlRequest,
  type ProjectControlStatus,
  type ProjectControlConfirmation,
  type ProjectControlConfirmationOutcome,
  type DatabaseCleanupResultV1,
  type DatabaseCleanupStatusV1,
  type ReprintBatchResultV1,
  type ProjectExportRequestV1,
} from "./control-protocol.js";
import { exportEndLine, exportErrorLine, exportFileLine } from "./control-stream.js";
import type { ProjectExportOutcomeV1 } from "./source-export.js";
import type { ProjectHistoryPortV1 } from "@karst/authoring-surface/project-history-contract";
import { ProjectDiagnosticError, errorDetail } from "@karst/authoring-surface/project-diagnostic";
import {
  isProjectServiceDiagnosticError,
  projectHostFailed,
  type ProjectServiceDiagnosticError,
  type AgentAttachmentRefusalReason,
  type AuthoringUnavailableReason,
  type ControlProtocolFailureReason,
  type ProjectHostFailureReason,
} from "./diagnostics.js";
import type { ValidatedProjectRoot } from "./project-root.js";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import { startPublishedProjectChannel, type RunningProjectChannel } from "./published-channel.js";
import {
  PROJECT_UNIX_SOCKET_PATH_MAX,
  type ControlFileSystem,
  type ControlServerDependencies,
} from "./unix-socket.js";

export { PROJECT_UNIX_SOCKET_PATH_MAX, type ControlFileSystem, type ControlServerDependencies };

export type RunningControlServer = RunningProjectChannel;

export interface ControlProtocolHandler {
  history?: ProjectHistoryPortV1;
  /** Reprint the named module files, or every module file when `paths` is absent, in chunks of at most 64. */
  reprint?(paths: readonly [string, ...string[]] | undefined): Promise<ReprintBatchResultV1>;
  /** `karst eject --native` of accepted history, streamed to the caller after the reply frame. */
  exportProject?(request: ProjectExportRequestV1): Promise<ProjectExportOutcomeV1>;
  requestDatabaseCleanup?(cleanupId: string): Promise<DatabaseCleanupResultV1>;
  inspectDatabaseCleanup?(): Promise<DatabaseCleanupStatusV1> | DatabaseCleanupStatusV1;
  status(): ProjectControlStatus | Promise<ProjectControlStatus>;
  /** `harness`: the terminal client, when it is not Pi (the attach-agent request's). */
  attachAgent?(harness?: "claude"): Promise<ProjectAgentAttachmentGrant>;
  /** Exact, synchronous rollback for an attach grant that was never delivered. */
  rollbackAgent?(input: {
    readonly attachmentId: string;
    readonly credential: string;
  }): void | Promise<void>;
  detachAgent?(input: {
    readonly attachmentId: string;
    readonly credential: string;
  }): Promise<void>;
  /** The runtime validates this request's attachment grant before registry access. */
  providerSession?(
    request: ProjectControlProviderSessionRequest,
  ): Promise<ProjectControlProviderSessionResult>;
  confirm?(input: ProjectControlConfirmation): Promise<ProjectControlConfirmationOutcome>;
}

function protocolReason(error: ProjectServiceDiagnosticError): ControlProtocolFailureReason {
  if (
    error.code !== "KST_CONTROL_PROTOCOL_INVALID" ||
    error.repair.id !== "report-system-fault" ||
    !("reason" in error.repair.params)
  )
    return "invalid-shape";
  return error.repair.params.reason as ControlProtocolFailureReason;
}

function attachmentReason(
  error: ProjectServiceDiagnosticError,
): AgentAttachmentRefusalReason | undefined {
  if (
    error.code !== "KST_AGENT_ATTACHMENT_REFUSED" ||
    error.repair.id !== "release-or-wait-for-agent-attachment"
  ) {
    return undefined;
  }
  return error.repair.params.reason;
}

function providerSessionClaim(error: ProjectServiceDiagnosticError):
  | {
      readonly provider: ProjectProviderSessionKind;
      readonly sessionId: string;
      readonly reason: ProjectProviderSessionClaimReason;
    }
  | undefined {
  if (
    error.code !== "KST_PROVIDER_SESSION_IN_USE" ||
    error.repair.id !== "choose-idle-provider-session"
  )
    return undefined;
  const params = error.repair.params as {
    provider?: unknown;
    sessionId?: unknown;
    reason?: unknown;
  };
  if (
    (params.provider !== "pi" && params.provider !== "claude") ||
    typeof params.sessionId !== "string" ||
    (params.reason !== "session-in-use" &&
      params.reason !== "transition-in-use" &&
      params.reason !== "claim-invalid")
  )
    return undefined;
  return { provider: params.provider, sessionId: params.sessionId, reason: params.reason };
}

function providerSessionSelection(error: ProjectServiceDiagnosticError):
  | {
      readonly provider: ProjectProviderSessionKind;
      readonly reason: ProjectProviderSessionSelectionReason;
    }
  | undefined {
  if (
    error.code !== "KST_PROVIDER_SESSION_UNSELECTABLE" ||
    error.repair.id !== "choose-or-start-provider-session"
  )
    return undefined;
  const params = error.repair.params as { provider?: unknown; reason?: unknown };
  if (
    (params.provider !== "pi" && params.provider !== "claude") ||
    (params.reason !== "no-session" &&
      params.reason !== "ambiguous" &&
      params.reason !== "unsafe-transition" &&
      params.reason !== "selection-unavailable" &&
      params.reason !== "not-development-conversation")
  )
    return undefined;
  return { provider: params.provider, reason: params.reason };
}

function encodeCaught(error: unknown): Uint8Array {
  return encodeProjectControlReply(caughtReply(error));
}

function caughtReply(error: unknown): ProjectControlReply {
  if (isProjectServiceDiagnosticError(error)) {
    if (error.code === "KST_PROJECT_ROOT_MISSING") {
      return projectRootErrorProjectControlReply();
    }
    if (
      error.code === "KST_CONFIGURATION_INVALID" &&
      error.repair.id === "fix-karst-configuration"
    ) {
      return karstConfigurationErrorProjectControlReply(error.repair.params.reason);
    }
    if (
      error.code === "KST_UNKNOWN_AGENT_CONFIGURATION" &&
      error.repair.id === "select-registered-agent-configuration"
    ) {
      return unknownAgentConfigurationErrorProjectControlReply({
        path: error.repair.params.path,
        registry: error.repair.params.registry,
        identity: error.repair.params.identity,
      });
    }
    if (
      error.code === "KST_DUPLICATE_AGENT_TOOL_NAME" &&
      error.repair.id === "select-compatible-agent-protocols"
    ) {
      return invalidAgentProtocolCompositionErrorProjectControlReply({
        path: error.repair.params.path,
        reason: error.repair.params.reason,
        toolName: error.repair.params.toolName,
        protocolIds: error.repair.params.protocols,
      });
    }
    if (
      error.code === "KST_PROJECT_HOST_OPERATION_FAILED" &&
      error.repair.id === "report-system-fault" &&
      "reason" in error.repair.params
    ) {
      return projectHostErrorProjectControlReply(
        error.repair.params.reason as ProjectHostFailureReason,
      );
    }
    const attachment = attachmentReason(error);
    if (attachment !== undefined) {
      return attachmentErrorProjectControlReply(attachment);
    }
    const claim = providerSessionClaim(error);
    if (claim !== undefined) {
      return providerSessionErrorProjectControlReply(claim);
    }
    const selection = providerSessionSelection(error);
    if (selection !== undefined) {
      return providerSessionSelectionErrorProjectControlReply(selection);
    }
    if (
      (error.code === "KST_AUTHORING_STOPPED" ||
        error.code === "KST_AUTHORING_STOPPED_NOT_RESTARTED") &&
      (error.repair.id === "retry-after" || error.repair.id === "restart-service")
    )
      return authoringStoppedErrorProjectControlReply({
        code: error.code,
        reason: error.repair.params.reason as AuthoringUnavailableReason,
      });
    if (
      error.code === "KST_AUTHORING_OUTCOME_UNKNOWN" &&
      error.repair.id === "retry-with-same-request-id"
    )
      return authoringStoppedErrorProjectControlReply({
        code: "KST_AUTHORING_OUTCOME_UNKNOWN",
        request: error.repair.params.request,
      });
    return errorProjectControlReply(protocolReason(error));
  }
  return errorProjectControlReply("invalid-shape");
}

async function dispatch(
  request: ProjectControlRequest,
  handler: ControlProtocolHandler,
): Promise<ProjectControlReply> {
  if (request.method === "history") {
    if (handler.history === undefined) return errorProjectControlReply("unknown-method");
    return historyProjectControlReply(await handler.history(request.request));
  }
  if (request.method === "reprint") {
    if (handler.reprint === undefined) return errorProjectControlReply("unknown-method");
    return reprintProjectControlReply(await handler.reprint(request.paths));
  }
  if (request.method === "export") throw new TypeError("export is streamed, not dispatched");
  if (request.method === "database-cleanup") {
    if (handler.requestDatabaseCleanup === undefined)
      return errorProjectControlReply("unknown-method");
    return databaseCleanupProjectControlReply(
      await handler.requestDatabaseCleanup(request.cleanupId),
    );
  }
  if (request.method === "inspect-database-cleanup") {
    if (handler.inspectDatabaseCleanup === undefined)
      return errorProjectControlReply("unknown-method");
    return databaseCleanupStatusProjectControlReply(await handler.inspectDatabaseCleanup());
  }
  if (request.method === "inspect") {
    return inspectProjectControlReply(await handler.status());
  }
  if (request.method === "attach-agent") {
    return errorProjectControlReply("unknown-method");
  }
  if (request.method === "provider-session") {
    if (handler.providerSession === undefined) return errorProjectControlReply("unknown-method");
    const result = await handler.providerSession(request);
    if (
      result.kind !== "provider-session" ||
      (request.action === "status"
        ? typeof result.inUse !== "boolean" || result.reservationToken !== undefined
        : request.action === "reserve-transition"
          ? typeof result.reservationToken !== "string" || result.inUse !== undefined
          : result.inUse !== undefined || result.reservationToken !== undefined)
    ) {
      throw new Error("provider-session handler returned a mismatched result");
    }
    return providerSessionProjectControlReply(result);
  }
  if (request.method === "confirm") {
    if (handler.confirm === undefined) return errorProjectControlReply("unknown-method");
    const confirmation: ProjectControlConfirmation =
      "cleanupOperationId" in request
        ? Object.freeze({ kind: "database-cleanup", operationId: request.cleanupOperationId })
        : "dependencyChangeId" in request
          ? Object.freeze({ kind: "dependency-change", operationId: request.dependencyChangeId })
          : "operationId" in request
            ? Object.freeze({
                kind: "agent",
                operationId: request.operationId,
                ...(request.choices === undefined ? {} : { choices: request.choices }),
                ...(request.renames === undefined ? {} : { renames: request.renames }),
              })
            : Object.freeze({
                kind: "workspace",
                patchId: request.patchId,
                candidateKey: request.candidateKey,
              });
    const outcome = await handler.confirm(confirmation);
    return confirmationProjectControlReply(outcome, await handler.status());
  }
  if (handler.detachAgent === undefined) {
    return errorProjectControlReply("unknown-method");
  }
  await handler.detachAgent({
    attachmentId: request.attachmentId,
    credential: request.credential,
  });
  return detachProjectControlReply(await handler.status());
}

/** Where a connection finds its handler; see `DeferredControlProtocolHandler`. */
interface ControlHandlerSource {
  /** The project root, named by a coded failure of an export that broke off mid-stream. */
  readonly root: string;
  /** The channel was published early and the service has not started (or failed) yet. */
  starting(): boolean;
  handler(): Promise<ControlProtocolHandler>;
  exporter(): Promise<ControlProtocolHandler["exportProject"]>;
}

/** Writes `chunk`, waiting for `drain` when the socket buffers; rejects once the socket closed. */
async function writeChunk(socket: Duplex, chunk: Uint8Array): Promise<void> {
  if (socket.destroyed || !socket.writable) throw new Error("control connection closed");
  if (socket.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const done = (error?: Error): void => {
      socket.off("drain", onDrain);
      socket.off("close", onClose);
      socket.off("error", onError);
      if (error === undefined) resolve();
      else reject(error);
    };
    const onDrain = (): void => done();
    const onClose = (): void => done(new Error("control connection closed"));
    const onError = (error: Error): void => done(error);
    socket.on("drain", onDrain);
    socket.on("close", onClose);
    socket.on("error", onError);
  });
}

function handleConnection(
  socket: Duplex,
  source: ControlHandlerSource,
  isStopping: () => boolean,
  trackRollback: (rollback: Promise<void>) => void,
  trackTransaction: (transaction: Promise<void>) => void,
): void {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let replied = false;
  let handler: ControlProtocolHandler | undefined;
  let granted: ProjectAgentAttachmentGrant | undefined;
  let delivered = false;
  let rollbackPromise: Promise<void> | undefined;

  const dead = (): boolean =>
    isStopping() || socket.destroyed || socket.errored !== null || !socket.writable;

  const rollbackGrant = (): Promise<void> => {
    if (rollbackPromise !== undefined) return rollbackPromise;
    const attachment = granted;
    if (attachment === undefined) return Promise.resolve();
    granted = undefined;
    rollbackPromise = (async () => {
      if (handler?.rollbackAgent === undefined) {
        throw new Error("attach-agent handler has no exact undelivered-grant rollback");
      }
      await handler.rollbackAgent({
        attachmentId: attachment.attachmentId,
        credential: attachment.credential,
      });
    })();
    return rollbackPromise;
  };

  const rollbackAfterTransportFailure = (): void => {
    trackRollback(rollbackGrant());
  };

  const reply = (payload: Uint8Array): void => {
    if (replied) return;
    replied = true;
    if (dead()) {
      rollbackAfterTransportFailure();
      if (!socket.destroyed) socket.destroy();
      return;
    }
    socket.once("finish", () => {
      if (!socket.destroyed && socket.errored === null) delivered = true;
    });
    try {
      socket.end(payload);
    } catch {
      rollbackAfterTransportFailure();
    }
  };

  /**
   * `export`: one reply frame; after an `exported` frame the archive (`control-stream.js`): each
   * file, then an `end` line with the file count, byte count and SHA-256 of the archive, or an
   * `error` line when producing a file failed. A connection that closes mid-way is left cut, which
   * the client refuses.
   */
  const streamExport = async (
    request: Extract<ProjectControlRequest, { readonly method: "export" }>,
  ): Promise<void> => {
    const exportProject = await source.exporter();
    if (exportProject === undefined) {
      reply(encodeProjectControlReply(errorProjectControlReply("unknown-method")));
      return;
    }
    const { protocol: _protocol, revision: _revision, method: _method, ...exported } = request;
    const outcome = await exportProject(exported);
    if (outcome.outcome === "refused") {
      reply(encodeProjectControlReply(exportProjectControlReply(outcome)));
      return;
    }
    // Every path that does not read the files to their end closes them, so their source (across
    // the boundary, the callee's) does not stay open.
    const closeFiles = () => outcome.files.cancel().catch(() => undefined);
    let header: Uint8Array;
    try {
      header = encodeProjectControlReply(
        exportProjectControlReply({
          outcome: "exported",
          acceptedRevisionId: outcome.acceptedRevisionId,
          acceptedRecordId: outcome.acceptedRecordId,
          ...(outcome.excludedAttachments === undefined
            ? {}
            : { excludedAttachments: outcome.excludedAttachments }),
        }),
      );
    } catch (error) {
      // An oversized frame refuses before any file is read.
      void closeFiles();
      throw error;
    }
    if (replied) {
      void closeFiles();
      return;
    }
    replied = true;
    if (dead()) {
      void closeFiles();
      if (!socket.destroyed) socket.destroy();
      return;
    }
    let tail: Uint8Array;
    try {
      await writeChunk(socket, header);
      const hash = createSha256Stream();
      hash.init();
      let files = 0;
      let length = 0;
      try {
        for await (const file of outcome.files) {
          const line = exportFileLine(file.path, file.bytes.byteLength);
          hash.update(line);
          hash.update(file.bytes);
          files += 1;
          length += line.byteLength + file.bytes.byteLength;
          await writeChunk(socket, line);
          await writeChunk(socket, file.bytes);
        }
        tail = exportEndLine({ files, bytes: length, sha256: hash.digest() });
      } catch (error) {
        if (dead()) throw error;
        const caught = caughtReply(
          error instanceof ProjectDiagnosticError
            ? error
            : projectHostFailed(
                source.root,
                "session-state-failed",
                `export failed: ${errorDetail(error)}`,
                error,
              ),
        );
        if (caught.ok) throw new TypeError("a caught export failure produced a success reply");
        tail = exportErrorLine(caught.error);
      }
    } catch {
      // The connection died mid-way: the client sees a cut archive and refuses it. A failed
      // header write leaves the files unread.
      void closeFiles();
      if (!socket.destroyed) socket.destroy();
      return;
    }
    socket.once("finish", () => {
      if (!socket.destroyed && socket.errored === null) delivered = true;
    });
    socket.end(tail);
  };

  socket.on("data", (chunk: Buffer) => {
    if (replied) return;
    bytes += chunk.byteLength;
    if (bytes > PROJECT_CONTROL_MAX_FRAME_BYTES) {
      reply(encodeProjectControlReply(errorProjectControlReply("oversized-frame")));
      return;
    }
    chunks.push(chunk);
  });
  socket.on("end", () => {
    if (replied) return;
    const transaction = (async () => {
      try {
        if (dead()) {
          await rollbackGrant();
          return;
        }
        const request = decodeProjectControlRequest(Buffer.concat(chunks, bytes));
        if (request.method === "export") {
          await streamExport(request);
          return;
        }
        // `inspect` answers at once while the service starts; every other request waits for it.
        if (request.method === "inspect" && source.starting()) {
          reply(encodeProjectControlReply(startingProjectControlReply()));
          return;
        }
        handler = await source.handler();
        if (dead()) return;
        if (request.method === "attach-agent") {
          if (handler.attachAgent === undefined || handler.rollbackAgent === undefined) {
            reply(encodeProjectControlReply(errorProjectControlReply("unknown-method")));
            return;
          }
          granted = await handler.attachAgent(request.harness);
          if (dead()) {
            replied = true;
            await rollbackGrant();
            return;
          }
          let status: ProjectControlStatus;
          try {
            status = await handler.status();
          } catch (error) {
            await rollbackGrant();
            if (dead()) return;
            throw error;
          }
          if (dead() || granted === undefined) {
            replied = true;
            await rollbackGrant();
            return;
          }
          const encoded = encodeProjectControlAttachmentReply(status, granted);
          if (!encoded.ok) {
            // The grant is not authority until its complete bounded reply can be
            // written. Complete rollback before emitting any bytes.
            await rollbackGrant();
            reply(encodeProjectControlReply(errorProjectControlReply(encoded.reason)));
            return;
          }
          reply(encoded.bytes);
          return;
        }
        reply(encodeProjectControlReply(await dispatch(request, handler)));
      } catch (error) {
        if (granted !== undefined) {
          try {
            await rollbackGrant();
          } catch (rollbackError) {
            trackRollback(
              Promise.reject(
                new AggregateError(
                  [error, rollbackError],
                  "control attach transaction and rollback both failed",
                ),
              ),
            );
            if (!dead()) reply(encodeCaught(rollbackError));
            return;
          }
        }
        if (dead()) return;
        reply(encodeCaught(error));
      }
    })();
    trackTransaction(transaction);
  });
  socket.on("close", () => {
    if (!delivered) rollbackAfterTransportFailure();
  });
  socket.on("error", () => {
    if (!delivered) rollbackAfterTransportFailure();
    socket.destroy();
  });
}

const foundationHandler: ControlProtocolHandler = {
  status: () => PROJECT_FOUNDATION_STATUS,
};

/**
 * A control server published before its project service is ready: the service process
 * answers `export` as soon as accepted history is recovered, through `exportProject`; every other
 * request waits for `ready`, and gets its rejection as the coded reply when the service did not
 * start. Without `exportProject`, `export` waits for `ready` too.
 */
export interface DeferredControlProtocolHandler {
  readonly exportProject?: ControlProtocolHandler["exportProject"];
  readonly ready: Promise<ControlProtocolHandler>;
}

export async function startControlServer(
  project: ValidatedProjectRoot,
  dependencies: ControlServerDependencies,
  handler: ControlProtocolHandler | DeferredControlProtocolHandler = foundationHandler,
  browserProfile?: BrowserRuntimeProfile,
): Promise<RunningControlServer> {
  let stopping = false;
  // A request still waiting for `ready` when the server closes is refused, so close never waits on it.
  let refuseWaiting!: () => void;
  const closed = new Promise<never>((_, reject) => {
    refuseWaiting = () =>
      reject(
        projectHostFailed(
          project.root,
          "session-state-failed",
          "the project service closed before it was ready",
        ),
      );
  });
  closed.catch(() => undefined);
  let starting = "ready" in handler;
  if ("ready" in handler)
    handler.ready.then(
      () => {
        starting = false;
      },
      () => {
        starting = false;
      },
    );
  const source: ControlHandlerSource =
    "ready" in handler
      ? {
          root: project.root,
          starting: () => starting && !stopping,
          handler: () => Promise.race([handler.ready, closed]),
          exporter: async () =>
            handler.exportProject ?? (await Promise.race([handler.ready, closed])).exportProject,
        }
      : {
          root: project.root,
          starting: () => false,
          handler: async () => handler,
          exporter: async () => handler.exportProject,
        };
  const rollbackFailures: unknown[] = [];
  const rollbackTasks = new Set<Promise<void>>();
  const transactionTasks = new Set<Promise<void>>();
  const trackRollback = (rollback: Promise<void>): void => {
    let tracked: Promise<void>;
    tracked = rollback
      .catch((error) => {
        rollbackFailures.push(error);
      })
      .finally(() => {
        rollbackTasks.delete(tracked);
      });
    rollbackTasks.add(tracked);
  };
  const trackTransaction = (transaction: Promise<void>): void => {
    let tracked: Promise<void>;
    tracked = transaction.finally(() => {
      transactionTasks.delete(tracked);
    });
    transactionTasks.add(tracked);
  };
  const running = await startPublishedProjectChannel({
    socketsDirectory: project.socketsDirectory,
    socketPath: project.controlSocketPath,
    privatePrefix: "c",
    dependencies,
    browserProfile,
    onConnection: (socket) => {
      if (stopping) {
        socket.destroy();
        return;
      }
      handleConnection(socket, source, () => stopping, trackRollback, trackTransaction);
    },
  });
  return Object.freeze({
    socketPath: running.socketPath,
    publicationIdentity: running.publicationIdentity,
    async close() {
      stopping = true;
      refuseWaiting();
      await running.close();
      await Promise.all([...transactionTasks]);
      await Promise.all([...rollbackTasks]);
      if (rollbackFailures.length === 1) throw rollbackFailures[0];
      if (rollbackFailures.length > 1) {
        throw new AggregateError(rollbackFailures, "control attach rollback failed");
      }
    },
  });
}

/**
 * The author routes and control commands, answered on the authoring side: history, dependencies,
 * configuration, secrets, restart and reset, export, the application projection, and the program
 * routes that author (generation, names, save and release, the Helm workspace, questions). Serving
 * forwards them through one port ({@link AuthorRequestsV1}); program activations stay serving's.
 */
import {
  CONFIGURATION_COMMAND_MAX_BYTES,
  CONFIGURATION_COMMANDS_PATH,
  type ConfigurationCommandV1,
  parseConfigurationCommandV1,
} from "@karst/helm/configuration-protocol";
import type { ProjectConfigurationCommandsV1 } from "./configuration-commands.js";
import {
  parseSecretsCommandV1,
  SECRETS_COMMAND_MAX_BYTES,
  SECRETS_COMMANDS_PATH,
  type SecretsCommandV1,
} from "@karst/helm/secrets-protocol";
import type { ProjectSecretsCommandsV1 } from "./project-secrets.js";
import { PROJECT_RESET_PATH, PROJECT_RESTART_PATH } from "@karst/helm/project-protocol";
import { isApplicationProjectionPathV1 } from "@karst/helm/projection-protocol";
import { isAppStylesheetPathV1 } from "@karst/helm/app-stylesheet-protocol";
import {
  type ApplicationProjectionPortV1,
  handleApplicationProjectionRoute,
} from "./application-projection-routes.js";
import {
  handleProjectExport,
  PROJECT_EXPORT_PATH,
  type ProjectExportRouteV1,
} from "./project-export-route.js";
import type { ProjectLifecycleRoutes } from "./project-lifecycle-routes.js";
import { PROJECT_DEPLOY_PATH } from "@karst/helm/project-deploy-protocol";
import type { ProjectDeployRouteV1 } from "./cloudflare/deploy-route.js";
import {
  type DependencyChangeResultV2,
  type DependencyChangeStatusV2,
  ownDependencyOperationV1,
} from "@karst/authoring-surface/dependency-change-contract";
import { parseProjectHistoryRequestV1 } from "@karst/authoring-surface/project-history-contract";
import {
  type BrowserHistoryRequestV1,
  type BrowserHistoryResultV1,
  narrowBrowserHistoryRequestV1,
  projectBrowserHistoryResultV1,
} from "@karst/authoring-surface/project-history-browser";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import type { AuthoredSiteRef } from "@karst/atlas";
import type { ProjectBrowserClientIdV1 } from "@karst/browser-shell/project-browser-protocol";
import {
  isProgramGenerationPathV1,
  ownProgramGenerationCancelRequestV1,
  ownProgramGenerationCancelResponseV1,
  ownProgramGenerationGenerateRequestV1,
  ownProgramGenerationHelmRepairRequestV1,
  ownProgramGenerationNameRequestV1,
  ownProgramGenerationProgramRequestV1,
  ownProgramGenerationReleaseResponseV1,
  ownProgramGenerationRepairRequestV1,
  ownProgramGenerationResetRequestV1,
  ownProgramGenerationResetResponseV1,
  ownProgramGenerationResolveResponseV1,
  ownProgramGenerationRetryRequestV1,
  ownProgramGenerationRunV1,
  ownProgramGenerationSaveRequestV1,
  ownProgramGenerationSaveResponseV1,
  ownProgramGenerationStartResponseV1,
  ownProgramGenerationStatusResponseV1,
  ownProgramWireDiagnosticV1,
  PROGRAM_GENERATION_PATHS_V1,
  PROGRAM_REQUEST_MAX_BYTES,
  type ProgramGenerationPathV1,
  type ProgramGenerationRunV1,
} from "@karst/browser-shell/program-protocol";
import {
  isProgramWorkspacePathV1,
  ownProgramWorkspaceDiscardRequestV1,
  ownProgramWorkspaceHistoryRequestV1,
  ownProgramWorkspaceProgramsRequestV1,
  ownProgramWorkspaceRestoreRequestV1,
  ownProgramWorkspaceViewRequestV1,
  ownProgramWorkspaceSourceRequestV1,
  PROGRAM_WORKSPACE_PATHS_V1,
  type ProgramWorkspacePathV1,
} from "@karst/helm/workspace-protocol";
import type { ControlProtocolHandler } from "./control-server.js";
import { HistoryRequestError } from "./project-history-diagnostics.js";
import { errorDetail } from "@karst/authoring-surface/project-diagnostic";
import { projectRuntimeFailed } from "./diagnostics.js";
import { closedProgramQuestion, type ProgramQuestions } from "./program-questions.js";
import { programGenerationRefusalDiagnostic } from "./program-ingress.js";
import {
  absentProgramDiagnostic,
  ANONYMOUS_PROGRAM_CALLER,
  type ProgramCaller,
  programTier,
  readsProgram,
  writesProgram,
} from "./program-reach.js";
import type {
  ProgramGenerationRefusal,
  ProgramGenerationStartResult,
} from "./program-generation.js";
import type { ProgramRun } from "./program-generation-store.js";
import type { ProgramWorkspacePort } from "./program-workspace.js";
import { ownProgramId, type ProgramId } from "@karst/authoring-surface/program-id";
import { ownProgramRevisionId } from "./program-records.js";
import type { ProgramIds } from "./program-ids.js";
import type { ProgramMountContextV1 } from "./program-mount-context.js";
import {
  createProgramRequests,
  type ProgramRequestPortsV1,
  type ProgramRequestsV1,
} from "./program-requests.js";
import { encoder, type GatewayRequestIdentity, json, text } from "./gateway/shared.js";
import type {
  ProjectBrowserDependencyPortV1,
  ProjectBrowserHistoryPort,
  ProjectProgramGenerationPort,
  ProjectProgramLifetimePort,
} from "./project-browser-service.js";

/**
 * History commands have their own route. History status rides on Helm events stream as
 * id-less `event: history` frames, so history opens no stream of its own: a tab holds one
 * long-lived request, its stream mux carrier.
 */
export const HISTORY_PATHS = Object.freeze({ commands: "/__karst/history/commands" });

const HISTORY_COMMAND_MAX_BYTES = 16 * 1024;

export const HISTORY_REPLY_MAX_BYTES = 64 * 1024;

/**
 * A history request as the browser takes it: a served status also says whether an agent is editing,
 * which starter the project still is and whether its content is still the opening's. Status frames read through here too (`historyStatus`).
 */
export async function browserHistory(
  port: ProjectBrowserHistoryPort,
  request: BrowserHistoryRequestV1,
): Promise<BrowserHistoryResultV1> {
  const raw = (await port.history(request)) as unknown;
  if (
    request.kind !== "read_history" ||
    request.query.kind !== "status" ||
    raw === null ||
    typeof raw !== "object" ||
    (raw as { outcome?: unknown }).outcome !== "served"
  )
    return projectBrowserHistoryResultV1(request, raw);
  const served = raw as { readonly value: Readonly<Record<string, unknown>> };
  return projectBrowserHistoryResultV1(request, {
    ...served,
    value: {
      ...served.value,
      agentEditing: port.agentEditing?.() ?? false,
      untouchedStarter: port.untouchedStarter?.() ?? null,
      starterContent: port.starterContent?.() ?? false,
    },
  });
}

/**
 * Dependency commands: `add`/`remove`/`update` run an operation (a package install can take
 * minutes, so no request timeout applies), `confirm`/`decline` resolve the held change, `status`
 * reads it. Held-change notices reach the page as history status frames (see `startHistoryFeed`).
 */
export const DEPENDENCY_COMMANDS_PATH = "/__karst/dependencies/commands";

const DEPENDENCY_COMMAND_MAX_BYTES = 8 * 1024;

function dependencyRefusal(
  code: string,
  fault: string,
  message: string,
  repair: unknown,
  status: number,
): Response {
  return json(
    { revision: 1, outcome: "refused", diagnostics: [{ code, fault, message, repair }] },
    status,
  );
}

async function handleDependencyCommands(
  bytes: Uint8Array | null,
  port: ProjectBrowserDependencyPortV1,
): Promise<Response> {
  const shape = (message: string, status: number): Response => {
    const error = new HistoryRequestError("request-shape", message);
    return dependencyRefusal(error.code, error.fault, error.message, error.repair, status);
  };
  if (bytes === null) {
    return shape("Dependency commands require POST JSON.", 415);
  }
  let action: () => Promise<DependencyChangeResultV2 | DependencyChangeStatusV2>;
  try {
    if (bytes.byteLength > DEPENDENCY_COMMAND_MAX_BYTES) {
      const error = new HistoryRequestError("bound", "Dependency command is too large.");
      return dependencyRefusal(error.code, error.fault, error.message, error.repair, 413);
    }
    const body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    if (body === null || typeof body !== "object" || Array.isArray(body))
      throw new TypeError("not an object");
    const { kind, ...rest } = body as Record<string, unknown>;
    if (kind === "add" || kind === "remove" || kind === "update") {
      const operation = ownDependencyOperationV1(kind, rest);
      action = () => port.run(operation);
    } else if (kind === "confirm" || kind === "decline") {
      const keys = Object.keys(rest);
      if (
        keys.length !== 1 ||
        keys[0] !== "changeId" ||
        typeof rest.changeId !== "string" ||
        rest.changeId.length === 0
      ) {
        throw new TypeError("confirm and decline take exactly a changeId");
      }
      const changeId = rest.changeId;
      action = () => port.confirm(changeId, kind === "confirm");
    } else if (kind === "status" && Object.keys(rest).length === 0) {
      action = async () => {
        const direct = await port.direct();
        return { ...port.status(), direct };
      };
    } else throw new TypeError("unknown dependency command");
  } catch {
    return shape("Dependency command has an invalid shape.", 400);
  }
  try {
    return json(await action());
  } catch (error) {
    const coded = error as {
      code?: unknown;
      fault?: unknown;
      message?: unknown;
      repair?: unknown;
    } | null;
    if (
      typeof coded?.code === "string" &&
      typeof coded.fault === "string" &&
      typeof coded.message === "string"
    ) {
      return dependencyRefusal(coded.code, coded.fault, coded.message, coded.repair, 409);
    }
    const diagnostic = projectRuntimeFailed("dependency-transaction", errorDetail(error));
    return dependencyRefusal(
      diagnostic.code,
      diagnostic.fault,
      diagnostic.message,
      diagnostic.repair,
      500,
    );
  }
}

/**
 * Configuration commands: `status` reads `karst.config.json`
 * with its drift and setting rows; `set` and `replace` edit it. Nothing applies before a restart.
 * Refusals use the dependency route's envelope: 400 shape, 413 bound, 403 KST_ROLE_REQUIRED, 409 coded, 500
 * otherwise. `authLocked`: with auth enabled, the caller is below owner.
 */
async function handleConfigurationCommands(
  bytes: Uint8Array | null,
  port: ProjectConfigurationCommandsV1,
  authLocked: boolean,
): Promise<Response> {
  const shape = (message: string, status: number): Response => {
    const error = new HistoryRequestError("request-shape", message);
    return dependencyRefusal(error.code, error.fault, error.message, error.repair, status);
  };
  if (bytes === null) {
    return shape("Configuration commands require POST JSON.", 415);
  }
  let command: ConfigurationCommandV1;
  try {
    if (bytes.byteLength > CONFIGURATION_COMMAND_MAX_BYTES) {
      const error = new HistoryRequestError("bound", "Configuration command is too large.");
      return dependencyRefusal(error.code, error.fault, error.message, error.repair, 413);
    }
    command = parseConfigurationCommandV1(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
    );
  } catch {
    return shape("Configuration command has an invalid shape.", 400);
  }
  try {
    return json(await port.run(command, authLocked));
  } catch (error) {
    const coded = error as {
      code?: unknown;
      fault?: unknown;
      message?: unknown;
      repair?: unknown;
    } | null;
    if (
      typeof coded?.code === "string" &&
      typeof coded.fault === "string" &&
      typeof coded.message === "string"
    ) {
      const status = coded.code === "KST_ROLE_REQUIRED" ? 403 : 409;
      return dependencyRefusal(coded.code, coded.fault, coded.message, coded.repair, status);
    }
    const diagnostic = projectRuntimeFailed("configuration-commands", errorDetail(error));
    return dependencyRefusal(
      diagnostic.code,
      diagnostic.fault,
      diagnostic.message,
      diagnostic.repair,
      500,
    );
  }
}

/**
 * Secrets commands: `status` lists the `.env` names and the
 * names the active release's code reads that `.env` lacks; `set` edits `.env`. Replies carry
 * names, and values of `PUBLIC_` names only. Refusals use the configuration route's envelope and statuses. The 500 detail is the
 * error's message: the port's own errors are file system errors and never hold a value.
 */
async function handleSecretsCommands(
  bytes: Uint8Array | null,
  port: ProjectSecretsCommandsV1,
  referenced: () => readonly string[],
): Promise<Response> {
  const shape = (message: string, status: number): Response => {
    const error = new HistoryRequestError("request-shape", message);
    return dependencyRefusal(error.code, error.fault, error.message, error.repair, status);
  };
  if (bytes === null) {
    return shape("Secrets commands require POST JSON.", 415);
  }
  let command: SecretsCommandV1;
  try {
    if (bytes.byteLength > SECRETS_COMMAND_MAX_BYTES) {
      const error = new HistoryRequestError("bound", "Secrets command is too large.");
      return dependencyRefusal(error.code, error.fault, error.message, error.repair, 413);
    }
    command = parseSecretsCommandV1(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
    );
  } catch {
    return shape("Secrets command has an invalid shape.", 400);
  }
  try {
    return json(await port.run(command, referenced()));
  } catch (error) {
    const coded = error as {
      code?: unknown;
      fault?: unknown;
      message?: unknown;
      repair?: unknown;
    } | null;
    if (
      typeof coded?.code === "string" &&
      typeof coded.fault === "string" &&
      typeof coded.message === "string"
    ) {
      return dependencyRefusal(coded.code, coded.fault, coded.message, coded.repair, 409);
    }
    const diagnostic = projectRuntimeFailed("secrets-commands", errorDetail(error));
    return dependencyRefusal(
      diagnostic.code,
      diagnostic.fault,
      diagnostic.message,
      diagnostic.repair,
      500,
    );
  }
}

function historyRefusal(
  reason: "request-shape" | "bound",
  message: string,
  status: number,
): Response {
  const error = new HistoryRequestError(reason, message);
  return json(
    {
      revision: 2,
      outcome: "refused",
      diagnostics: [
        { code: error.code, fault: error.fault, message: error.message, repair: error.repair },
      ],
    },
    status,
  );
}

async function handleHistoryCommands(
  bytes: Uint8Array | null,
  port: ProjectBrowserHistoryPort,
): Promise<Response> {
  if (bytes === null) {
    return historyRefusal("request-shape", "History commands require POST JSON.", 415);
  }
  let historyRequest;
  try {
    if (bytes.byteLength > HISTORY_COMMAND_MAX_BYTES)
      return historyRefusal("bound", "History command is too large.", 413);
    historyRequest = narrowBrowserHistoryRequestV1(
      parseProjectHistoryRequestV1(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown,
      ),
    );
  } catch {
    return historyRefusal(
      "request-shape",
      "History command has an invalid shape or is unavailable in the browser.",
      400,
    );
  }
  try {
    const projected = await browserHistory(port, historyRequest);
    if (encoder.encode(JSON.stringify(projected)).byteLength > HISTORY_REPLY_MAX_BYTES) {
      // The operation may already have committed. A post-dispatch failure must remain outcome-unknown.
      throw new TypeError("history reply exceeds the browser bound");
    }
    return json(projected);
  } catch (error) {
    const diagnostic = projectRuntimeFailed("history-browser", errorDetail(error));
    return json(
      {
        revision: 2,
        outcome: "refused",
        diagnostics: [
          {
            code: diagnostic.code,
            fault: diagnostic.fault,
            message: diagnostic.message,
            repair: diagnostic.repair,
          },
        ],
      },
      500,
    );
  }
}

/**
 * Whose programs and names a caller's requests act on: a no-role account's own, and the project's
 * (null) for an author, a signed-out caller and auth disabled.
 */
const callerOwner = (caller: ProgramCaller | null): string | null =>
  caller?.tier === "authenticated" ? caller.userId : null;

const startedByCaller = (caller: ProgramCaller | null) =>
  caller?.userId == null ? {} : { startedByUserId: caller.userId };

/**
 * The provider's `save` and `release`. A page may save or release any ephemeral
 * program its caller writes. A save refusal carries the service's
 * first diagnostic; `release` answers once the program ended, without waiting for its teardown,
 * whose failures the runtime reports on status (KST_RUNTIME_OPERATION_FAILED).
 */
async function handleProgramLifetime(
  bytes: Uint8Array,
  pathname: typeof PROGRAM_GENERATION_PATHS_V1.save | typeof PROGRAM_GENERATION_PATHS_V1.release,
  port: ProjectProgramLifetimePort,
  reach: AuthorReach,
): Promise<Response> {
  let body: unknown;
  try {
    body = programBody(bytes);
  } catch (error) {
    return error instanceof RangeError
      ? text("project-program-too-large", 413)
      : text("project-program-invalid", 400);
  }
  try {
    if (pathname === PROGRAM_GENERATION_PATHS_V1.save) {
      let asked;
      try {
        asked = ownProgramGenerationSaveRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const programId = ownProgramId(asked.programId);
      const expectedHead = ownProgramRevisionId(asked.expectedHead);
      const reached = await reach.write(programId);
      if (reached instanceof Response) return reached;
      if (!reached) {
        return json(
          ownProgramGenerationSaveResponseV1({
            revision: 1,
            kind: "refused",
            programId,
            diagnostic: absentProgramDiagnostic(programId),
            run: null,
          }),
          409,
        );
      }
      const result = await port.save({ programId, expectedHead });
      if (result.kind === "saved") {
        return json(
          ownProgramGenerationSaveResponseV1({
            revision: 1,
            kind: "saved",
            programId,
            savedHead: result.head,
          }),
          200,
        );
      }
      const diagnostic = result.kind === "unsettled" ? result.diagnostic : result.diagnostics[0];
      return json(
        ownProgramGenerationSaveResponseV1({
          revision: 1,
          kind: "refused",
          programId,
          diagnostic,
          run: null,
        }),
        409,
      );
    }
    let asked;
    try {
      asked = ownProgramGenerationProgramRequestV1(body);
    } catch {
      return text("project-program-invalid", 400);
    }
    const programId = ownProgramId(asked.programId);
    const reached = await reach.write(programId);
    if (reached instanceof Response) return reached;
    const result = reached
      ? await port.end(programId, "released")
      : { ok: false as const, diagnostic: absentProgramDiagnostic(programId) };
    if (!result.ok) {
      return json(
        ownProgramGenerationReleaseResponseV1({
          revision: 1,
          kind: "refused",
          programId,
          diagnostic: result.diagnostic,
          run: null,
        }),
        409,
      );
    }
    return json(
      ownProgramGenerationReleaseResponseV1({
        revision: 1,
        kind: "released",
        programId,
        persistence: result.persistence,
      }),
      200,
    );
  } catch {
    // Refusals are results; a throw or a malformed answer is no answer.
    return text("project-program-unavailable", 503);
  }
}

function wireRun(run: ProgramRun | null): ProgramGenerationRunV1 | null {
  if (run === null) return null;
  return ownProgramGenerationRunV1({
    runId: run.runId,
    origin: run.origin,
    status: run.status,
    submissions: run.submissions,
    expectedHead: run.expectedHead,
    startedAt: run.startedAt,
    settledAt: run.settledAt,
    settledRevisionId: run.settledRevisionId,
    diagnostics: run.diagnostics,
  });
}

function generationRefused(result: ProgramGenerationRefusal): Response {
  return json(
    ownProgramGenerationStartResponseV1({
      revision: 1,
      kind: "refused",
      programId: result.programId,
      diagnostic: result.diagnostic,
      run: wireRun(result.run),
    }),
    409,
  );
}

function generationStarted(result: ProgramGenerationStartResult): Response {
  if (!result.ok) return generationRefused(result);
  return json(
    ownProgramGenerationStartResponseV1({
      revision: 1,
      kind: "started",
      programId: result.programId,
      runId: result.runId,
      ...(result.joined === true ? { joined: true } : {}),
    }),
    200,
  );
}

async function handleProgramName(
  bytes: Uint8Array,
  reset: boolean,
  port: Pick<ProgramIds, "resolveMount" | "resetName" | "ownerOf">,
  caller: ProgramCaller | null,
  questions?: Omit<ProgramQuestions, "subscribe">,
  head?: (programId: string) => Promise<string | null>,
): Promise<Response> {
  let asked;
  try {
    const body = programBody(bytes);
    asked = reset
      ? ownProgramGenerationResetRequestV1(body)
      : ownProgramGenerationNameRequestV1(body);
  } catch (error) {
    return error instanceof RangeError
      ? text("project-program-too-large", 413)
      : text("project-program-invalid", 400);
  }
  if (asked.name === undefined) {
    return json(
      ownProgramGenerationResetResponseV1({
        revision: 1,
        kind: "refused",
        programId: asked.programId,
        diagnostic: {
          code: "KST_RESET_ON_ID_MOUNT",
          fault: "user",
          message: "Reset requires a named mount; an ID mount has no name to free",
          repair: { id: "reset-named-mount", params: { programId: asked.programId } },
        },
        run: null,
      }),
      409,
    );
  }
  try {
    const owner = callerOwner(caller);
    if (!reset) {
      const programId = port.resolveMount(owner, asked.name);
      // A question holds its form's props, so it goes only to whoever can answer it.
      const question =
        caller === null || writesProgram(owner, caller)
          ? questions?.named(owner, asked.name)
          : undefined;
      return json(
        ownProgramGenerationResolveResponseV1({
          revision: 1,
          kind: "resolved",
          programId,
          ...(head === undefined
            ? {}
            : { settledHead: programId === null ? null : await head(programId) }),
          ...(question === undefined ? {} : { question }),
          ...(caller !== null &&
          programId !== null &&
          !writesProgram(port.ownerOf(programId), caller)
            ? { writable: false as const }
            : {}),
        }),
      );
    }
    // A no-role account frees only its own: a name the project holds answers them as an unbound one.
    const result = await port.resetName(owner, asked.name);
    return json(
      ownProgramGenerationResetResponseV1(
        result.ok
          ? { revision: 1, kind: "reset", programId: result.programId }
          : {
              revision: 1,
              kind: "refused",
              programId: result.programId,
              diagnostic: result.diagnostic,
              run: null,
            },
      ),
      result.ok ? 200 : 409,
    );
  } catch {
    return text("project-program-unavailable", 503);
  }
}

async function handleProgramGeneration(
  bytes: Uint8Array,
  pathname: ProgramGenerationPathV1,
  port: ProjectProgramGenerationPort,
  browserClientId: ProjectBrowserClientIdV1,
  resolveSite: (site: {
    readonly address: AuthoredSiteRef;
    readonly releaseImageId: string;
  }) => Promise<
    | { readonly ok: true; readonly context: ProgramMountContextV1 }
    | { readonly ok: false; readonly diagnostic: ProgramGenerationRefusal["diagnostic"] }
  >,
  /** Null with auth disabled. */
  caller: ProgramCaller | null,
  reach: AuthorReach,
): Promise<Response> {
  let body: unknown;
  try {
    body = programBody(bytes);
  } catch (error) {
    return error instanceof RangeError
      ? text("project-program-too-large", 413)
      : text("project-program-invalid", 400);
  }
  /** The refusal of a caller who does not write this program: `absent` is the port's for no program. */
  const unwritable = async (
    programId: string,
    absent: (owned: ProgramId) => ProgramGenerationRefusal["diagnostic"],
  ): Promise<Response | undefined> => {
    const reached = await reach.write(programId);
    if (reached === true) return undefined;
    if (reached !== false) return reached;
    const owned = ownProgramId(programId);
    return generationRefused({ ok: false, programId: owned, diagnostic: absent(owned), run: null });
  };
  try {
    if (pathname === PROGRAM_GENERATION_PATHS_V1.generate) {
      let asked;
      try {
        asked = ownProgramGenerationGenerateRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const resolved = asked.site === undefined ? undefined : await resolveSite(asked.site);
      if (resolved !== undefined && !resolved.ok)
        return generationRefused({
          ok: false,
          programId: null,
          diagnostic: resolved.diagnostic,
          run: null,
        });
      const owner = callerOwner(caller);
      if (asked.programId !== undefined) {
        // A no-role account names only its own: an ID nobody owns reads as the project's, which it does
        // not write, so no user can claim an ID an author's failed generate left behind.
        const refused = await unwritable(asked.programId, absentProgramDiagnostic);
        if (refused !== undefined) return refused;
      }
      return generationStarted(
        await port.generate({
          prompt: asked.prompt,
          origin: "application",
          requestingBrowserClientId: browserClientId,
          ...startedByCaller(caller),
          // An author's program is the shared app's; a no-role account's is their own. Only a create mints.
          ...(owner === null || asked.programId !== undefined ? {} : { ownerUserId: owner }),
          ...(asked.programId === undefined ? {} : { programId: asked.programId }),
          ...(asked.expectedHead === undefined ? {} : { expectedHead: asked.expectedHead }),
          ...(asked.persistence === undefined ? {} : { persistence: asked.persistence }),
          ...(asked.name === undefined ? {} : { name: asked.name }),
          ...(asked.interactive === undefined ? {} : { interactive: asked.interactive }),
          ...(resolved === undefined ? {} : { mountContext: resolved.context }),
        }),
      );
    }
    if (pathname === PROGRAM_GENERATION_PATHS_V1.repair) {
      let asked;
      try {
        asked = ownProgramGenerationRepairRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const refused = await unwritable(asked.programId, absentProgramDiagnostic);
      if (refused !== undefined) return refused;
      return generationStarted(
        await port.repair({
          programId: asked.programId,
          origin: "application",
          requestingBrowserClientId: browserClientId,
          ...startedByCaller(caller),
          ...(asked.problem === undefined ? {} : { problem: asked.problem }),
          ...(asked.expectedHead === undefined ? {} : { expectedHead: asked.expectedHead }),
        }),
      );
    }
    if (pathname === PROGRAM_GENERATION_PATHS_V1.helmRepair) {
      let asked;
      try {
        asked = ownProgramGenerationHelmRepairRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const refused = await unwritable(asked.programId, absentProgramDiagnostic);
      if (refused !== undefined) return refused;
      return generationStarted(
        await port.repair({
          programId: asked.programId,
          origin: "helm-repair",
          requestingBrowserClientId: browserClientId,
          ...startedByCaller(caller),
          expectedHead: asked.expectedHead,
          ...(asked.problem === undefined ? {} : { problem: asked.problem }),
        }),
      );
    }
    if (pathname === PROGRAM_GENERATION_PATHS_V1.retry) {
      let asked;
      try {
        asked = ownProgramGenerationRetryRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const refused = await unwritable(asked.programId, (programId) =>
        // An expected head is checked first, and no program has it.
        asked.expectedHead == null
          ? programGenerationRefusalDiagnostic("not-retryable", programId, null)
          : absentProgramDiagnostic(programId),
      );
      if (refused !== undefined) return refused;
      return generationStarted(
        await port.retry({
          programId: asked.programId,
          requestingBrowserClientId: browserClientId,
          ...startedByCaller(caller),
          ...(asked.expectedHead === undefined ? {} : { expectedHead: asked.expectedHead }),
        }),
      );
    }
    if (pathname === PROGRAM_GENERATION_PATHS_V1.cancel) {
      let asked;
      try {
        asked = ownProgramGenerationCancelRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const refused = await unwritable(asked.programId, (programId) =>
        programGenerationRefusalDiagnostic("run-not-running", programId, null),
      );
      if (refused !== undefined) return refused;
      const result = await port.cancel({
        programId: asked.programId,
        ...(asked.runId === undefined ? {} : { runId: asked.runId }),
      });
      if (!result.ok) return generationRefused(result);
      return json(
        ownProgramGenerationCancelResponseV1({
          revision: 1,
          kind: "cancelled",
          programId: result.programId,
          runId: result.runId,
          run: wireRun(result.run),
        }),
        200,
      );
    }
    let asked;
    try {
      asked = ownProgramGenerationProgramRequestV1(body);
    } catch {
      return text("project-program-invalid", 400);
    }
    const reached = await reach.read(asked.programId);
    if (reached instanceof Response) return reached;
    const status = reached
      ? await port.status({ programId: asked.programId })
      : {
          programId: asked.programId,
          head: null,
          persistence: "durable" as const,
          settledHead: null,
          savedHead: null,
          reservation: null,
          run: null,
          asking: false,
        };
    return json(
      ownProgramGenerationStatusResponseV1({
        revision: 1,
        kind: "generation",
        programId: status.programId,
        head: status.head,
        persistence: status.persistence,
        settledHead: status.settledHead,
        savedHead: status.savedHead,
        reservation: status.reservation,
        run: wireRun(status.run),
        asking: status.asking,
        ...("generationUnavailable" in status && status.generationUnavailable !== undefined
          ? { generationUnavailable: status.generationUnavailable }
          : {}),
      }),
      200,
    );
  } catch {
    // The runner answers refusals as results; a throw or a malformed answer is no answer.
    return text("project-program-unavailable", 503);
  }
}

// ---------------------------------------------------------------------------------------------
// Helm workspace's reads and restore. They name no release;
// the caller is the verified issued client. Answers are the attached-agent ingress's own (saved,
// refused or unsettled restores and refused history reads are answers, 409), re-owned by the port.
// ---------------------------------------------------------------------------------------------

async function handleProgramWorkspace(
  bytes: Uint8Array,
  pathname: ProgramWorkspacePathV1,
  port: ProgramWorkspacePort,
  browserClientId: ProjectBrowserClientIdV1,
): Promise<Response> {
  let body: unknown;
  try {
    body = programBody(bytes);
  } catch (error) {
    return error instanceof RangeError
      ? text("project-program-too-large", 413)
      : text("project-program-invalid", 400);
  }
  try {
    if (pathname === PROGRAM_WORKSPACE_PATHS_V1.programs) {
      try {
        ownProgramWorkspaceProgramsRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      return json(await port.programs(), 200);
    }
    if (pathname === PROGRAM_WORKSPACE_PATHS_V1.history) {
      let asked;
      try {
        asked = ownProgramWorkspaceHistoryRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const answer = await port.history(asked.programId);
      return json(answer, answer.kind === "refused" ? 409 : 200);
    }
    if (pathname === PROGRAM_WORKSPACE_PATHS_V1.source) {
      let asked;
      try {
        asked = ownProgramWorkspaceSourceRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const answer = await port.source(asked.programId);
      return json(answer, answer.kind === "refused" ? 409 : 200);
    }
    if (pathname === PROGRAM_WORKSPACE_PATHS_V1.discard) {
      let asked;
      try {
        asked = ownProgramWorkspaceDiscardRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const answer = await port.discard(asked.programId);
      return json(answer, answer.kind === "refused" ? 409 : 200);
    }
    if (pathname === PROGRAM_WORKSPACE_PATHS_V1.view) {
      let asked;
      try {
        asked = ownProgramWorkspaceViewRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      return json(port.view(browserClientId, asked.programId, asked.open), 200);
    }
    let asked;
    try {
      asked = ownProgramWorkspaceRestoreRequestV1(body);
    } catch {
      return text("project-program-invalid", 400);
    }
    const answer = await port.restore({
      programId: asked.programId,
      revisionId: asked.revisionId,
      expectedHead: asked.expectedHead,
    });
    return json(answer, answer.kind === "saved" ? 200 : 409);
  } catch {
    // The ingress answers refusals as results; a throw or a malformed answer is no answer.
    return text("project-program-unavailable", 503);
  }
}

// ---------------------------------------------------------------------------------------------
// The author request port. Serving keeps the perimeter (Host, Origin, the route gate, the page's
// issued client) and forwards each author route's request as data; the control channel forwards
// each command. Authoring answers both here, with its own ports.
// ---------------------------------------------------------------------------------------------

/** Who an author request is, read by serving from the session once: null with auth disabled. */
export type AuthorIdentityV1 =
  | null
  | { readonly kind: "anonymous" }
  | Extract<GatewayRequestIdentity, { readonly kind: "user" }>;

/** A release the page may name by its client image, as a program mount site names it. */
export interface AuthorReleaseV1 {
  readonly clientImageId: string;
  readonly acceptedRevisionId: AcceptedProjectRevisionSelectorV2["acceptedRevisionId"];
  readonly acceptedRecordId: AcceptedProjectRevisionSelectorV2["acceptedRecordId"];
}

export interface AuthorRouteRequestV1 {
  /** The pathname; {@link isAuthorRoute} holds for it. */
  readonly route: string;
  readonly identity: AuthorIdentityV1;
  /** The page's issued client. */
  readonly clientId: ProjectBrowserClientIdV1;
  /** The request's bytes; null unless it is a POST with a JSON content type. */
  readonly body: Uint8Array | null;
  /** On generate only: the releases the page may still select, most preferred first. */
  readonly releases?: readonly AuthorReleaseV1[];
}

type ControlMember = keyof ControlProtocolHandler;
type ControlCall<K extends ControlMember> = Extract<
  NonNullable<ControlProtocolHandler[K]>,
  (...args: never[]) => unknown
>;

type ProgramMember = keyof ProgramRequestsV1;

/**
 * One port from serving to authoring: an author route's request, a control command, or a program
 * request ({@link ProgramRequestsV1}).
 */
export interface AuthorRequestsV1 {
  route(request: AuthorRouteRequestV1): Promise<Response>;
  control<K extends ControlMember>(
    member: K,
    ...args: Parameters<ControlCall<K>>
  ): Promise<Awaited<ReturnType<ControlCall<K>>>>;
  program<K extends ProgramMember>(
    member: K,
    ...args: Parameters<ProgramRequestsV1[K]>
  ): ReturnType<ProgramRequestsV1[K]>;
}

/** The program question routes: `<prefix><questionId>/{submit,cancel,fail,skip}`. */
export const QUESTIONS_PREFIX = "/__karst/program/questions/";

const AUTHOR_PATHS: ReadonlySet<string> = new Set([
  HISTORY_PATHS.commands,
  DEPENDENCY_COMMANDS_PATH,
  CONFIGURATION_COMMANDS_PATH,
  SECRETS_COMMANDS_PATH,
  PROJECT_RESTART_PATH,
  PROJECT_RESET_PATH,
  PROJECT_EXPORT_PATH,
  PROJECT_DEPLOY_PATH,
]);

/**
 * The routes serving forwards to {@link AuthorRequestsV1.route}. The program activation routes keep
 * their perimeter on serving and reach authoring through {@link AuthorRequestsV1.program}.
 */
export const isAuthorRoute = (pathname: string): boolean =>
  AUTHOR_PATHS.has(pathname) ||
  isApplicationProjectionPathV1(pathname) ||
  isAppStylesheetPathV1(pathname) ||
  isProgramGenerationPathV1(pathname) ||
  isProgramWorkspacePathV1(pathname) ||
  pathname.startsWith(QUESTIONS_PREFIX);

/**
 * The authoring ports behind the author routes and the control channel. The route ports are late
 * bound: while one is unbound before `portsWired` settled, its route waits for it; unbound after, it
 * answers 404.
 */
export interface AuthorRequestsOptionsV1 extends ProgramRequestPortsV1 {
  readonly history?: () => ProjectBrowserHistoryPort | undefined;
  /** The dependency transaction behind `/__karst/dependencies/commands`. */
  readonly dependencies?: () => ProjectBrowserDependencyPortV1 | undefined;
  /** The `karst.config.json` editor behind `/__karst/configuration/commands`. */
  readonly configuration?: () => ProjectConfigurationCommandsV1 | undefined;
  /** The project environment file editor behind `/__karst/secrets/commands`. */
  readonly secrets?: () => ProjectSecretsCommandsV1 | undefined;
  /** The names the served release's code reads in every profile; none while nothing is served. */
  readonly servedEnvironmentNames?: () => readonly string[];
  /** Restart and Reset behind `/__karst/project/{restart,reset}` (no supervisor: absent). */
  readonly projectLifecycle?: () => ProjectLifecycleRoutes | undefined;
  /** Helm's local Export behind `/__karst/project/export`; absent with no exporter and in karstbox. */
  readonly projectExport?: ProjectExportRouteV1;
  /** Helm's Deploy behind `/__karst/project/deploy`; absent with no exporter. */
  readonly projectDeploy?: ProjectDeployRouteV1;
  /** Helm's projection read, graph and write behind `/__karst/application/{read,graph,write}`. */
  readonly projection?: () => ApplicationProjectionPortV1 | undefined;
  /**
   * The generation runner behind `/__karst/program/{generate,generation,cancel,repair,retry}`; its
   * `cancelStartedBy` and `releaseClient` are program requests.
   */
  readonly programGeneration?: () => ProjectProgramGenerationPort | undefined;
  /** The saver and lifetime records behind `/__karst/program/{save,release}`. */
  readonly programLifetimes?: () => ProjectProgramLifetimePort | undefined;
  /** Also the owner index the reach rule reads with auth enabled; unbound, nothing is reached. */
  readonly programNames?: () =>
    | Pick<ProgramIds, "resolveMount" | "resetName" | "ownerOf" | "ownersKnown">
    | undefined;
  readonly programQuestions?: () => Omit<ProgramQuestions, "subscribe"> | undefined;
  readonly programNameHead?: (programId: string) => Promise<string | null>;
  readonly programMountContext?: (
    selector: AcceptedProjectRevisionSelectorV2,
    address: AuthoredSiteRef,
  ) => Promise<ProgramMountContextV1 | null>;
  /** Helm workspace's reads and restore behind `/__karst/program/{programs,history,restore}`. */
  readonly programWorkspace?: () => ProgramWorkspacePort | undefined;
  readonly portsWired?: Promise<unknown>;
  /**
   * The control commands: `ready` settles with the full handler once the service opened, or with the
   * open's failure. `exportProject`, once accepted history is recovered, answers export before that.
   */
  readonly control?: {
    readonly ready: Promise<ControlProtocolHandler>;
    readonly exportProject?: () => ControlProtocolHandler["exportProject"];
  };
}

/** The members a control handler answers: the names serving's channel offers. */
export const controlMembers = (handler: ControlProtocolHandler): readonly string[] =>
  Object.entries(handler).flatMap(([member, call]) => (typeof call === "function" ? [member] : []));

/** The control handler serving's channel calls: each of `members` crosses the port. */
export function controlThrough(
  port: AuthorRequestsV1,
  members: readonly string[],
): ControlProtocolHandler {
  return Object.freeze(
    Object.fromEntries(
      members.map((member) => [
        member,
        (...args: unknown[]) => port.control(member as ControlMember, ...(args as never)),
      ]),
    ),
  ) as unknown as ControlProtocolHandler;
}

function programBody(bytes: Uint8Array): unknown {
  if (bytes.byteLength > PROGRAM_REQUEST_MAX_BYTES)
    throw new RangeError("program request exceeds its bound");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
}

/** Whether a caller reaches a program, or the answer its request ends with. */
type ProgramReached = boolean | Response;

interface AuthorReach {
  read(programId: string): Promise<ProgramReached>;
  write(programId: string): Promise<ProgramReached>;
}

/** The reach rule (`program-reach.ts`) for one author request's caller; null is auth disabled. */
function authorReach(
  caller: ProgramCaller | null,
  names: () => Promise<Pick<ProgramIds, "ownerOf" | "ownersKnown"> | undefined>,
): AuthorReach {
  /**
   * Owners not rebuilt (a failed startup recovery, while source serving continues) leave a user's
   * program reading as a project one. Absent would tell every page its project programs are gone,
   * so program routes answer their own "no answer" instead.
   */
  const reach = async (
    programId: string,
    rule: (owner: string | null, caller: ProgramCaller) => boolean,
  ): Promise<ProgramReached> => {
    if (caller === null) return true;
    const owners = await names();
    if (owners?.ownersKnown() !== true) return text("project-program-unavailable", 503);
    return rule(owners.ownerOf(programId as ProgramId), caller);
  };
  return {
    read: (programId) => reach(programId, readsProgram),
    write: (programId) => reach(programId, writesProgram),
  };
}

/**
 * `/__karst/program/questions/<id>/<action>`. A program question's program decides who answers, and a
 * `choices` or row-hold question's conversation owner, recorded when it was asked, so a caller it
 * is not for finds it closed.
 */
async function handleQuestion(
  route: string,
  bytes: Uint8Array,
  questions: Omit<ProgramQuestions, "subscribe">,
  caller: ProgramCaller | null,
  reach: AuthorReach,
): Promise<Response> {
  const match = /^\/__karst\/program\/questions\/([^/]+)\/(submit|cancel|fail|skip)$/.exec(route);
  if (match === null) return text("project-program-invalid", 400);
  let questionId: string;
  let body: Record<string, unknown>;
  try {
    questionId = decodeURIComponent(match[1]!);
    const value = programBody(bytes);
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw new TypeError("question body");
    body = value as Record<string, unknown>;
    const expected =
      match[2] === "submit"
        ? ["mountId", "encodedValue"]
        : match[2] === "fail"
          ? ["mountId", "diagnostic"]
          : ["mountId"];
    if (
      Object.keys(body).length !== expected.length ||
      expected.some((key) => !Object.hasOwn(body, key)) ||
      typeof body.mountId !== "string" ||
      body.mountId.length === 0
    )
      throw new TypeError("question mount");
  } catch (error) {
    return error instanceof RangeError
      ? text("project-program-too-large", 413)
      : text("project-program-invalid", 400);
  }
  if (match[2] === "submit" && typeof body.encodedValue !== "string")
    return text("project-program-invalid", 400);
  let failure: ReturnType<typeof ownProgramWireDiagnosticV1> | undefined;
  if (match[2] === "fail") {
    try {
      failure = ownProgramWireDiagnosticV1(body.diagnostic);
    } catch {
      return text("project-program-invalid", 400);
    }
  }
  const asking = questions.questionOf(questionId);
  if (asking !== undefined) {
    const reached =
      asking.kind === "program"
        ? await reach.write(asking.programId)
        : caller === null ||
          writesProgram(questions.conversationOwnerOf(questionId) ?? null, caller);
    if (reached instanceof Response) return reached;
    if (!reached) return json(closedProgramQuestion());
  }
  if (match[2] === "submit") return json(questions.submit(questionId, body.encodedValue as string));
  if (match[2] === "cancel") return json(questions.cancel(questionId));
  if (match[2] === "skip") return json(questions.skip(questionId));
  return json(questions.fail(questionId, failure!));
}

/** KST_PROGRAM_MOUNT_SITE_UNRESOLVED/KST_PROGRAM_MOUNT_IMAGE_UNAVAILABLE: a generate's mount site whose release or accepted source no longer resolves. */
function mountRefusal(
  site: { readonly address: AuthoredSiteRef; readonly releaseImageId: string },
  released: boolean,
): ProgramGenerationRefusal["diagnostic"] {
  return {
    code: released ? "KST_PROGRAM_MOUNT_SITE_UNRESOLVED" : "KST_PROGRAM_MOUNT_IMAGE_UNAVAILABLE",
    fault: "user",
    message: released
      ? "The program mount site does not resolve in its accepted source; reload the application"
      : "The program mount's release image is no longer available; reload the application",
    repair: {
      id: "reload-program-mount",
      params: { releaseImageId: site.releaseImageId, address: site.address },
    },
  };
}

/** Authoring's half of the author request port. */
export function createAuthorRequests(options: AuthorRequestsOptionsV1): AuthorRequestsV1 {
  let wired = options.portsWired === undefined;
  void options.portsWired
    ?.catch(() => undefined)
    .then(() => {
      wired = true;
    });
  /** A late-bound port; while unbound before the open bound its ports, read again once it has. */
  const boundPort = async <T>(read: (() => T | undefined) | undefined): Promise<T | undefined> => {
    const port = read?.();
    if (port !== undefined || wired) return port;
    await options.portsWired!.catch(() => undefined);
    return read?.();
  };
  const programRoute = async (
    { route, identity, clientId, body, releases }: AuthorRouteRequestV1,
    caller: ProgramCaller | null,
  ): Promise<Response> => {
    const reach = authorReach(caller, () => boundPort(options.programNames));
    if (route.startsWith(QUESTIONS_PREFIX)) {
      const questions = await boundPort(options.programQuestions);
      if (questions === undefined) return text("project-program-unavailable", 404);
      if (body === null) return text("project-program-refused", 415);
      return handleQuestion(route, body, questions, caller, reach);
    }
    if (isProgramWorkspacePathV1(route)) {
      const workspace = await boundPort(options.programWorkspace);
      if (workspace === undefined) return text("project-program-unavailable", 404);
      if (body === null) return text("project-program-refused", 415);
      return handleProgramWorkspace(body, route, workspace, clientId);
    }
    if (
      route === PROGRAM_GENERATION_PATHS_V1.save ||
      route === PROGRAM_GENERATION_PATHS_V1.release
    ) {
      const lifetimes = await boundPort(options.programLifetimes);
      if (lifetimes === undefined) return text("project-program-unavailable", 404);
      if (body === null) return text("project-program-refused", 415);
      return handleProgramLifetime(body, route, lifetimes, reach);
    }
    if (
      route === PROGRAM_GENERATION_PATHS_V1.resolveName ||
      route === PROGRAM_GENERATION_PATHS_V1.reset
    ) {
      const names = await boundPort(options.programNames);
      if (names === undefined) return text("project-program-unavailable", 404);
      if (body === null) return text("project-program-refused", 415);
      // With owners not rebuilt, neither a mount's answer nor a reset's set can be trusted.
      if (identity !== null && !names.ownersKnown())
        return text("project-program-unavailable", 503);
      return handleProgramName(
        body,
        route === PROGRAM_GENERATION_PATHS_V1.reset,
        names,
        caller,
        options.programQuestions?.(),
        options.programNameHead,
      );
    }
    const generation = await boundPort(options.programGeneration);
    if (generation === undefined) return text("project-program-unavailable", 404);
    if (body === null) return text("project-program-refused", 415);
    return handleProgramGeneration(
      body,
      route as ProgramGenerationPathV1,
      generation,
      clientId,
      async (site) => {
        // Source-only edits can share executable bytes: the page's preference order picks the occurrence.
        const selected = releases?.find((release) => release.clientImageId === site.releaseImageId);
        const context =
          selected === undefined || options.programMountContext === undefined
            ? null
            : await options.programMountContext(
                {
                  acceptedRevisionId: selected.acceptedRevisionId,
                  acceptedRecordId: selected.acceptedRecordId,
                },
                site.address,
              );
        return context === null
          ? { ok: false, diagnostic: mountRefusal(site, selected !== undefined) }
          : { ok: true, context };
      },
      caller,
      reach,
    );
  };
  const programs = createProgramRequests(options, boundPort);
  return Object.freeze({
    async route(request: AuthorRouteRequestV1): Promise<Response> {
      const { route, identity, body } = request;
      if (route === HISTORY_PATHS.commands) {
        const history = await boundPort(options.history);
        if (history === undefined) return text("project-history-unavailable", 404);
        return handleHistoryCommands(body, history);
      }
      if (route === DEPENDENCY_COMMANDS_PATH) {
        const dependencies = await boundPort(options.dependencies);
        if (dependencies === undefined) return text("project-dependencies-unavailable", 404);
        return handleDependencyCommands(body, dependencies);
      }
      if (route === CONFIGURATION_COMMANDS_PATH) {
        const configuration = await boundPort(options.configuration);
        if (configuration === undefined) return text("project-configuration-unavailable", 404);
        return handleConfigurationCommands(
          body,
          configuration,
          identity !== null && (identity.kind !== "user" || identity.platformRole !== "admin"),
        );
      }
      if (route === SECRETS_COMMANDS_PATH) {
        const secrets = await boundPort(options.secrets);
        if (secrets === undefined) return text("project-secrets-unavailable", 404);
        return handleSecretsCommands(body, secrets, options.servedEnvironmentNames ?? (() => []));
      }
      if (route === PROJECT_RESTART_PATH || route === PROJECT_RESET_PATH) {
        const lifecycle = await boundPort(options.projectLifecycle);
        if (lifecycle === undefined) return text("project-lifecycle-unavailable", 404);
        return lifecycle.handle(body, route === PROJECT_RESTART_PATH ? "restart" : "reset");
      }
      if (route === PROJECT_EXPORT_PATH) {
        if (options.projectExport === undefined) return text("project-export-unavailable", 404);
        return handleProjectExport(body, options.projectExport);
      }
      if (route === PROJECT_DEPLOY_PATH) {
        if (options.projectDeploy === undefined) return text("project-deploy-unavailable", 404);
        return options.projectDeploy.handle(body);
      }
      if (isApplicationProjectionPathV1(route) || isAppStylesheetPathV1(route)) {
        const projection = await boundPort(options.projection);
        if (projection === undefined) return text("project-projection-unavailable", 404);
        return handleApplicationProjectionRoute(body, route, projection);
      }
      return programRoute(
        request,
        identity === null
          ? null
          : identity.kind === "anonymous"
            ? ANONYMOUS_PROGRAM_CALLER
            : { userId: identity.userId, tier: programTier(identity.platformRole) },
      );
    },
    async control<K extends ControlMember>(
      member: K,
      ...args: Parameters<ControlCall<K>>
    ): Promise<Awaited<ReturnType<ControlCall<K>>>> {
      const early = member === "exportProject" ? options.control?.exportProject?.() : undefined;
      const call =
        early ??
        (options.control === undefined ? undefined : (await options.control.ready)[member]);
      if (typeof call !== "function") throw new TypeError(`the control channel has no ${member}`);
      return (await (call as (...called: unknown[]) => unknown)(...args)) as Awaited<
        ReturnType<ControlCall<K>>
      >;
    },
    program<K extends ProgramMember>(member: K, ...args: Parameters<ProgramRequestsV1[K]>) {
      return (programs[member] as (...called: unknown[]) => ReturnType<ProgramRequestsV1[K]>)(
        ...args,
      );
    },
  });
}

// Helm workspace's transport: the gateway's program list,
// history, source, restore and discard routes, and the generation status read, cancel, retry, Helm
// repair and save.
// Every answer is decoded to a closed value; a transport failure or an undecodable answer is a
// result with a message, never a throw. A runner refusal (409) is an answer.

import {
  PROGRAM_WORKSPACE_GENERATION_PATHS_V1,
  PROGRAM_WORKSPACE_PATHS_V1,
  PROGRAM_WORKSPACE_RESPONSE_MAX_CHARS,
  ownProgramWorkspaceCancelV1,
  ownProgramWorkspaceDiscardV1,
  ownProgramWorkspaceGenerationV1,
  ownProgramWorkspaceHistoryV1,
  ownProgramWorkspaceProgramsV1,
  ownProgramWorkspaceRestoreV1,
  ownProgramWorkspaceSourceV1,
  ownProgramWorkspaceSaveV1,
  ownProgramWorkspaceStartV1,
  ownProgramWorkspaceViewV1,
  type ProgramWorkspaceCancelV1,
  type ProgramWorkspaceDiscardV1,
  type ProgramWorkspaceGenerationV1,
  type ProgramWorkspaceHistoryV1,
  type ProgramWorkspaceProgramsV1,
  type ProgramWorkspaceRestoreV1,
  type ProgramWorkspaceSaveV1,
  type ProgramWorkspaceSourceV1,
  type ProgramWorkspaceStartV1,
  type ProgramWorkspaceViewV1,
} from "../workspace-protocol";
import { HELM_CLIENT_HEADER, readHelmClientId } from "@karst/chat/binding";

export type WorkspaceResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

export interface WorkspaceChannel {
  programs(): Promise<WorkspaceResult<ProgramWorkspaceProgramsV1>>;
  history(programId: string): Promise<WorkspaceResult<ProgramWorkspaceHistoryV1>>;
  /** The program's head source: how an author reads a member's program. */
  source(programId: string): Promise<WorkspaceResult<ProgramWorkspaceSourceV1>>;
  /** Restore `revisionId` against the head the caller displayed. */
  restore(request: {
    readonly programId: string;
    readonly revisionId: string;
    readonly expectedHead: string;
  }): Promise<WorkspaceResult<ProgramWorkspaceRestoreV1>>;
  /** Discard (end) a listed unsaved program. */
  discard(programId: string): Promise<WorkspaceResult<ProgramWorkspaceDiscardV1>>;
  /**
   * Helm opened or closed the program's view; while open, it keeps an unsaved program alive. Sent
   * one after another, so a close and a quick reopen arrive in order; a post with no answer within
   * `WORKSPACE_VIEW_TIMEOUT_MS` fails, so the next one goes.
   */
  view(programId: string, open: boolean): Promise<WorkspaceResult<ProgramWorkspaceViewV1>>;
  /** Save an unsaved program against the settled head the panel displayed. */
  save(request: {
    readonly programId: string;
    readonly expectedHead: string;
  }): Promise<WorkspaceResult<ProgramWorkspaceSaveV1>>;
  /** The settled head, the program's persistence and the current or latest generation run. */
  generation(programId: string): Promise<WorkspaceResult<ProgramWorkspaceGenerationV1>>;
  /** Cancel exactly the displayed run; another run refuses KST_PROGRAM_GENERATION_REFUSED `run-not-running`. */
  cancel(request: {
    readonly programId: string;
    readonly runId: string;
  }): Promise<WorkspaceResult<ProgramWorkspaceCancelV1>>;
  /** Retry the displayed unsaved run against the displayed head (null: no head yet). */
  retry(request: {
    readonly programId: string;
    readonly expectedHead: string | null;
  }): Promise<WorkspaceResult<ProgramWorkspaceStartV1>>;
  /** An `helm-repair` run against the displayed head. */
  repair(request: {
    readonly programId: string;
    readonly expectedHead: string;
    readonly problem?: string;
  }): Promise<WorkspaceResult<ProgramWorkspaceStartV1>>;
}

/** How long a view post waits for its answer before the next one on the chain goes. */
export const WORKSPACE_VIEW_TIMEOUT_MS = 5_000;

export interface WorkspaceChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createWorkspaceChannel(options: WorkspaceChannelOptions): WorkspaceChannel {
  /** The latest view post; the next one waits for it. */
  let lastView: Promise<unknown> = Promise.resolve();
  async function post<T>(
    path: string,
    body: object,
    decode: (value: unknown) => T,
    timeoutMs?: number,
  ): Promise<WorkspaceResult<T>> {
    const clientId = options.clientId();
    if (clientId === null)
      return { ok: false, message: "This page has no project client identity." };
    const abort = timeoutMs === undefined ? undefined : new AbortController();
    const timer =
      abort === undefined
        ? undefined
        : setTimeout(
            () => abort.abort(new Error(`no answer within ${String(timeoutMs)} ms`)),
            timeoutMs,
          );
    try {
      const response = await options.fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
        body: JSON.stringify(body),
        cache: "no-store",
        ...(abort === undefined ? {} : { signal: abort.signal }),
      });
      if (response.status === 404)
        return { ok: false, message: "Programs are not available in this project yet." };
      // A refusal (409) is an answer with its own diagnostics; anything else non-200 is not.
      if (response.status !== 200 && response.status !== 409) {
        return {
          ok: false,
          message: `The project service answered HTTP ${String(response.status)}.`,
        };
      }
      const text = await response.text();
      if (text.length > PROGRAM_WORKSPACE_RESPONSE_MAX_CHARS)
        throw new TypeError("the answer is too large");
      return { ok: true, value: decode(JSON.parse(text) as unknown) };
    } catch (error) {
      return { ok: false, message: `The program request failed: ${message(error)}` };
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    programs: () =>
      post(PROGRAM_WORKSPACE_PATHS_V1.programs, { revision: 1 }, ownProgramWorkspaceProgramsV1),
    history: (programId) =>
      post(PROGRAM_WORKSPACE_PATHS_V1.history, { revision: 1, programId }, (value) =>
        ownProgramWorkspaceHistoryV1(programId, value),
      ),
    source: (programId) =>
      post(PROGRAM_WORKSPACE_PATHS_V1.source, { revision: 1, programId }, (value) =>
        ownProgramWorkspaceSourceV1(programId, value),
      ),
    restore: (request) =>
      post(PROGRAM_WORKSPACE_PATHS_V1.restore, { revision: 1, ...request }, (value) =>
        ownProgramWorkspaceRestoreV1(request.programId, value),
      ),
    discard: (programId) =>
      post(PROGRAM_WORKSPACE_PATHS_V1.discard, { revision: 1, programId }, (value) =>
        ownProgramWorkspaceDiscardV1(programId, value),
      ),
    view: (programId, open) => {
      const sent = lastView.then(() =>
        post(
          PROGRAM_WORKSPACE_PATHS_V1.view,
          { revision: 1, programId, open },
          (value) => ownProgramWorkspaceViewV1(programId, value),
          WORKSPACE_VIEW_TIMEOUT_MS,
        ),
      );
      lastView = sent;
      return sent;
    },
    save: (request) =>
      post(
        PROGRAM_WORKSPACE_GENERATION_PATHS_V1.save,
        { revision: 1, programId: request.programId, expectedHead: request.expectedHead },
        (value) => ownProgramWorkspaceSaveV1(request.programId, value),
      ),
    generation: (programId) =>
      post(PROGRAM_WORKSPACE_GENERATION_PATHS_V1.generation, { revision: 1, programId }, (value) =>
        ownProgramWorkspaceGenerationV1(programId, value),
      ),
    cancel: (request) =>
      post(
        PROGRAM_WORKSPACE_GENERATION_PATHS_V1.cancel,
        { revision: 1, programId: request.programId, runId: request.runId },
        (value) => ownProgramWorkspaceCancelV1(request.programId, value),
      ),
    retry: (request) =>
      post(
        PROGRAM_WORKSPACE_GENERATION_PATHS_V1.retry,
        { revision: 1, programId: request.programId, expectedHead: request.expectedHead },
        (value) => ownProgramWorkspaceStartV1(request.programId, value),
      ),
    repair: (request) =>
      post(
        PROGRAM_WORKSPACE_GENERATION_PATHS_V1.repair,
        {
          revision: 1,
          programId: request.programId,
          expectedHead: request.expectedHead,
          ...(request.problem === undefined ? {} : { problem: request.problem }),
        },
        (value) => ownProgramWorkspaceStartV1(request.programId, value),
      ),
  };
}

export function workspacePageChannel(): WorkspaceChannel {
  return createWorkspaceChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
  });
}

// The generation status read a run follow settles on: the gateway's
// `POST /__karst/program/generation` route, which Helm workspace's channel also reads
// (`helm/src/workspace-protocol.ts` `PROGRAM_WORKSPACE_GENERATION_PATHS_V1.generation`). Chat reads
// only the run id and status, so an application chat follows `generate` runs without a Helm root on
// the page.

import { HELM_CLIENT_HEADER, readHelmClientId } from "./binding";

/**
 * A program's current or latest run as the generation status read reports it: null when no run of
 * it can run (none yet, or the program ended); undefined when the read failed.
 */
export type RunStatusRead = (
  programId: string,
) => Promise<{ readonly runId: string; readonly status: string } | null | undefined>;

export const GENERATION_STATUS_PATH = "/__karst/program/generation";

/** The gateway's run statuses (`ProgramWorkspaceRunV1.status`). */
const RUN_STATUSES: ReadonlySet<unknown> = new Set([
  "running",
  "settled",
  "exhausted",
  "cancelled",
  "interrupted",
  "failed",
]);

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

/**
 * The run of one `generation` answer, or undefined when the answer is not one for `programId`. An
 * ended program (Discard, release or a restart of an ephemeral one) reads KST_PROGRAM_ENDED and runs
 * nothing more, whatever its last run record says; a program without a run record reads null.
 */
export function generationRun(
  programId: string,
  value: unknown,
): { readonly runId: string; readonly status: string } | null | undefined {
  const row = record(value);
  if (
    row === undefined ||
    row.revision !== 1 ||
    row.kind !== "generation" ||
    row.programId !== programId
  )
    return undefined;
  const unavailable =
    row.generationUnavailable === undefined ? undefined : record(row.generationUnavailable);
  if (row.generationUnavailable !== undefined && typeof unavailable?.code !== "string")
    return undefined;
  if (row.run === null) return null;
  const run = record(row.run);
  if (
    run === undefined ||
    typeof run.runId !== "string" ||
    run.runId.length === 0 ||
    !RUN_STATUSES.has(run.status)
  )
    return undefined;
  if (unavailable?.code === "KST_PROGRAM_ENDED") return null;
  return { runId: run.runId, status: run.status as string };
}

export interface GenerationStatusOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
}

/** The status read over `options`' transport; any transport failure or other answer reads undefined. */
export function generationRunStatus(options: GenerationStatusOptions): RunStatusRead {
  return async (programId) => {
    const clientId = options.clientId();
    if (clientId === null) return undefined;
    try {
      const response = await options.fetch(GENERATION_STATUS_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
        body: JSON.stringify({ revision: 1, programId }),
        cache: "no-store",
      });
      if (response.status !== 200) return undefined;
      return generationRun(programId, (await response.json()) as unknown);
    } catch {
      return undefined;
    }
  };
}

/** The page's status read: the page's fetch and project client identity. */
export function pageRunStatus(): RunStatusRead {
  return generationRunStatus({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
  });
}

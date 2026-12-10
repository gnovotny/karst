/**
 * The wire form of the page's attachment status: the
 * activation controller's snapshot reduced to what the host aggregates per program, with failure
 * codes, phases and causes limited to the protocol's closed vocabularies.
 */
import type { AttachmentActivationStatusV1 } from "./attachment-activation-controller";
import {
  PROJECT_BROWSER_ATTACHMENT_FAILURE_CODES,
  PROJECT_BROWSER_ATTACHMENT_FAILURE_PHASES,
  PROJECT_BROWSER_ATTACHMENT_STATUS_MAX_BYTES,
  isProjectBrowserAttachmentFailureCause,
  type ProjectBrowserAttachmentFailureV1,
  type ProjectBrowserAttachmentStatusV1,
} from "./project-browser-protocol";

const FAILURE_CODES: readonly string[] = PROJECT_BROWSER_ATTACHMENT_FAILURE_CODES;
const FAILURE_PHASES: readonly string[] = PROJECT_BROWSER_ATTACHMENT_FAILURE_PHASES;

const encodedBytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

/**
 * The wire form of the controller's status (`PROJECT_BROWSER_ATTACHMENT_STATUS_PATH`), within its
 * byte bound: failure rows per program shrink first (16, 8, 4, 2, 1, 0), then trailing programs go.
 */
export function projectBrowserAttachmentStatusV1(
  status: AttachmentActivationStatusV1,
): ProjectBrowserAttachmentStatusV1 {
  const draining = new Map<string, number>();
  for (const row of status.draining)
    if (row.programId !== "")
      draining.set(row.programId, (draining.get(row.programId) ?? 0) + row.calls);
  const programs = status.programs.slice(0, 64).map((program) => ({
    programId: program.programId,
    revisionId: program.revisionId,
    phase: program.phase,
    environments: program.environments,
    failures: program.failures.slice(0, 16).map(({ diagnostic, owners }) => {
      const params = diagnostic.params as Readonly<Record<string, unknown>>;
      const cause = params.cause ?? params.reason ?? "none";
      return Object.freeze({
        code: (FAILURE_CODES.includes(diagnostic.code)
          ? diagnostic.code
          : "KST_ATTACHED_PROGRAM_OWNER_FAILED") as ProjectBrowserAttachmentFailureV1["code"],
        phase: (FAILURE_PHASES.includes(params.phase as string)
          ? params.phase
          : "page") as ProjectBrowserAttachmentFailureV1["phase"],
        cause: isProjectBrowserAttachmentFailureCause(cause) ? cause : "unknown",
        owners,
      });
    }),
  }));
  const report = (failures: number, count: number): ProjectBrowserAttachmentStatusV1 =>
    Object.freeze({
      revision: 1,
      runningSelectionId: status.runningSelectionId,
      installedSelectionId: status.installedSelectionId,
      programs: Object.freeze(
        programs.slice(0, count).map((program) =>
          Object.freeze({
            ...program,
            failures: Object.freeze(program.failures.slice(0, failures)),
          }),
        ),
      ),
      draining: Object.freeze(
        [...draining].slice(0, 64).map(([programId, calls]) => Object.freeze({ programId, calls })),
      ),
    });
  for (const failures of [16, 8, 4, 2, 1, 0]) {
    const candidate = report(failures, programs.length);
    if (encodedBytes(candidate) <= PROJECT_BROWSER_ATTACHMENT_STATUS_MAX_BYTES) return candidate;
  }
  let count = programs.length;
  while (count > 0 && encodedBytes(report(0, count)) > PROJECT_BROWSER_ATTACHMENT_STATUS_MAX_BYTES)
    count -= 1;
  return report(0, count);
}

/**
 * Post the controller's status after each change: changes within `delayMs` coalesce into one
 * post of the latest status, and a failed post is retried once after `retryMs`; a second failure
 * waits for the next change.
 */
export function startAttachmentStatusReportsV1(input: {
  readonly subscribe: (listener: () => void) => unknown;
  readonly status: () => AttachmentActivationStatusV1;
  readonly post: (status: ProjectBrowserAttachmentStatusV1) => Promise<void>;
  readonly schedule?: (run: () => void, ms: number) => unknown;
  readonly delayMs?: number;
  readonly retryMs?: number;
}): void {
  const schedule = input.schedule ?? ((run, ms) => setTimeout(run, ms));
  let pending = false;
  const send = (retry: boolean): void => {
    void input.post(projectBrowserAttachmentStatusV1(input.status())).catch(() => {
      if (retry) schedule(() => send(false), input.retryMs ?? 1_000);
    });
  };
  input.subscribe(() => {
    if (pending) return;
    pending = true;
    schedule(() => {
      pending = false;
      send(true);
    }, input.delayMs ?? 100);
  });
}

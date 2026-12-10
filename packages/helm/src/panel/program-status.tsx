// The status of one open program tool.
//
// A pure presenter: it reads two independent sources and never decides anything.
//
// - The service's generation status read (the gateway's `generation` route): the settled head, the
//   program's persistence and the current or latest run (generating, exhausted, failed, cancelled,
//   interrupted, settled).
// - The mount's status (`onStatus`): the revision this instance runs, "streaming,
//   unsaved", startup and runtime errors, a reverted update's error while it still runs, and the
//   signals the last update reset.
//
// The settled head and the running revision are always two fields. The head field says whether
// the head is saved: an ephemeral program's settled head reads "Unsaved revision",
// and a head known only from the mount reads "Settled revision". A settlement never claims
// that anything renders it, and while the mount streams its running field reads "streaming,
// unsaved", never a settled revision. A control's coded refusal (KST_PROGRAM_HEAD_CONFLICT with the current head,
// KST_PROGRAM_GENERATION_REFUSED with the run that holds the program) is shown as given.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";

import type { ProgramDiagnosticV1 } from "@karst/authoring-surface/program-contract";
import type { ProgramWorkspaceGenerationV1, ProgramWorkspaceRunV1 } from "../workspace-protocol";

/** A mount status, restated from the served runtime's `ProgramMountStatus`. */
export interface ProgramMountStatus {
  readonly phase: "starting" | "running" | "stopped";
  readonly settledHead: string | null;
  readonly compatibility: "eligible" | "pending" | "suspended" | "missing" | null;
  readonly runningRevision: string | null;
  readonly streaming: boolean;
  readonly error: readonly ProgramStatusDiagnostic[] | null;
  readonly resetSignals: readonly string[];
}

interface ProgramStatusDiagnostic {
  readonly code: string;
  readonly message?: string;
  readonly repair?: { readonly id: string; readonly params?: Readonly<Record<string, unknown>> };
}

const PHASES: ReadonlySet<string> = new Set(["starting", "running", "stopped"]);
const COMPATIBILITY: ReadonlySet<unknown> = new Set([
  "eligible",
  "pending",
  "suspended",
  "missing",
  null,
]);

/** The `onStatus` value as a closed status, or null when it is not one (the provider's type is `any`). */
export function ownProgramMountStatus(value: unknown): ProgramMountStatus | null {
  if (value === null || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (
    !PHASES.has(row.phase as string) ||
    !COMPATIBILITY.has(row.compatibility) ||
    typeof row.streaming !== "boolean" ||
    (row.settledHead !== null && typeof row.settledHead !== "string") ||
    (row.runningRevision !== null && typeof row.runningRevision !== "string") ||
    !Array.isArray(row.resetSignals) ||
    row.resetSignals.some((name) => typeof name !== "string") ||
    (row.error !== null && !Array.isArray(row.error))
  ) {
    return null;
  }
  const error =
    row.error === null
      ? null
      : (row.error as unknown[]).flatMap((entry) => {
          const item = entry as Record<string, unknown> | null;
          if (item === null || typeof item !== "object" || typeof item.code !== "string") return [];
          const repair = item.repair as Record<string, unknown> | undefined;
          return [
            Object.freeze({
              code: item.code,
              ...(typeof item.message === "string" ? { message: item.message } : {}),
              ...(repair !== null && typeof repair === "object" && typeof repair.id === "string"
                ? {
                    repair: {
                      id: repair.id,
                      ...(repair.params !== null && typeof repair.params === "object"
                        ? { params: repair.params as Readonly<Record<string, unknown>> }
                        : {}),
                    },
                  }
                : {}),
            }),
          ];
        });
  return Object.freeze({
    phase: row.phase as ProgramMountStatus["phase"],
    settledHead: row.settledHead as string | null,
    compatibility: row.compatibility as ProgramMountStatus["compatibility"],
    runningRevision: row.runningRevision as string | null,
    streaming: row.streaming,
    error: error === null ? null : Object.freeze(error),
    resetSignals: Object.freeze([...(row.resetSignals as string[])]),
  });
}

/** The service side as the workspace last read it. */
export type ProgramGenerationView =
  | { readonly kind: "unread" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "read"; readonly status: ProgramWorkspaceGenerationV1 };

/** A control's coded refusal. */
export interface ProgramRefusal {
  /** Every diagnostic of the refusal; the first names the state. */
  readonly diagnostics: readonly [ProgramDiagnosticV1, ...ProgramDiagnosticV1[]];
  /** The program's current or latest run (a `busy` refusal carries the one that holds it). */
  readonly run: ProgramWorkspaceRunV1 | null;
  /** The head a restore refusal reported, when the diagnostic does not carry one. */
  readonly currentHead?: string | null;
}

export interface ProgramStatusInput {
  readonly generation: ProgramGenerationView;
  /** Null while the tool is not mounted in this panel (the standalone panel, or not yet reported). */
  readonly mount: ProgramMountStatus | null;
  readonly refusal: ProgramRefusal | null;
}

type ProgramStatusField =
  | "generation"
  | "head"
  | "running"
  | "error"
  | "compatibility"
  | "reset"
  | "refusal";

export interface ProgramStatusLine {
  readonly field: ProgramStatusField;
  /** A stable state name for the field (`running`, `streaming`, `exhausted`, ...). */
  readonly state: string;
  readonly tone: "plain" | "progress" | "error";
  readonly text: string;
}

const MAX_SUBMISSIONS = 3;

function diagnosticText(row: ProgramStatusDiagnostic): string {
  if (row.message === undefined) return row.code;
  return row.message.startsWith(`${row.code}`) ? row.message : `${row.code}: ${row.message}`;
}

function runCodes(run: ProgramWorkspaceRunV1): string {
  const codes = run.diagnostics.map((row) =>
    row.reason === undefined ? row.code : `${row.code} ${row.reason}`,
  );
  return codes.length === 0 ? "" : ` (${codes.join(", ")})`;
}

function originText(run: ProgramWorkspaceRunV1): string {
  return run.origin === "helm-repair" ? "Studio repair" : "application";
}

function generationLine(view: ProgramGenerationView): ProgramStatusLine | null {
  const unsaved = view.kind === "read" && view.status.persistence === "ephemeral";
  if (view.kind === "unread")
    return {
      field: "generation",
      state: "unread",
      tone: "plain",
      text: "Reading generation status…",
    };
  if (view.kind === "failed") {
    return {
      field: "generation",
      state: "unavailable",
      tone: "error",
      text: `Generation status unavailable: ${view.message}`,
    };
  }
  const { status } = view;
  if (status.generationUnavailable !== undefined) {
    return {
      field: "generation",
      state: "unavailable",
      tone: "error",
      text: diagnosticText(status.generationUnavailable),
    };
  }
  const run = status.run;
  if (run === null) return null;
  switch (run.status) {
    case "running":
      return {
        field: "generation",
        state: "running",
        tone: "progress",
        text: `Generating (${originText(run)} run): submission ${String(run.submissions)} of ${String(MAX_SUBMISSIONS)}`,
      };
    case "settled":
      return {
        field: "generation",
        state: "settled",
        tone: "plain",
        text: `Last generation run ${unsaved ? "settled unsaved" : "saved"} revision ${run.settledRevisionId ?? "(unknown)"}`,
      };
    case "exhausted":
      return {
        field: "generation",
        state: "exhausted",
        tone: "error",
        text: `Last generation run used all ${String(MAX_SUBMISSIONS)} submissions without settling a revision${runCodes(run)}`,
      };
    case "failed":
      return {
        field: "generation",
        state: "failed",
        tone: "error",
        text: `Last generation run failed${runCodes(run)}`,
      };
    case "cancelled":
      return {
        field: "generation",
        state: "cancelled",
        tone: "plain",
        text: `Last generation run was cancelled without settling a revision${runCodes(run)}`,
      };
    case "interrupted":
      return {
        field: "generation",
        state: "interrupted",
        tone: "error",
        text: `Last generation run was interrupted without settling a revision${runCodes(run)}`,
      };
  }
}

/** The settled head and whether it is saved; the mount's head alone does not say, so it reads "settled". */
function headLine(input: ProgramStatusInput): ProgramStatusLine | null {
  const read =
    input.generation.kind === "read" && input.generation.status.generationUnavailable === undefined
      ? input.generation.status
      : null;
  if (read !== null) {
    if (read.head === null) {
      return {
        field: "head",
        state: "none",
        tone: "plain",
        text:
          read.reservation === "pending"
            ? "Revision: none yet (the first generation run has not settled one)"
            : "Revision: none",
      };
    }
    return read.persistence === "durable"
      ? { field: "head", state: "saved", tone: "plain", text: `Saved revision: ${read.head}` }
      : {
          field: "head",
          state: "unsaved",
          tone: "plain",
          text: `Unsaved revision: ${read.head} (Save keeps it; Discard, a restart or 10 minutes with no page open ends it)`,
        };
  }
  const head = input.mount?.settledHead ?? null;
  return head === null
    ? null
    : { field: "head", state: "settled", tone: "plain", text: `Settled revision: ${head}` };
}

function runningLine(mount: ProgramMountStatus | null): ProgramStatusLine {
  if (mount === null)
    return {
      field: "running",
      state: "not-mounted",
      tone: "plain",
      text: "Running: not mounted in this panel",
    };
  if (mount.phase === "starting")
    return { field: "running", state: "starting", tone: "progress", text: "Running: starting" };
  if (mount.phase === "stopped")
    return { field: "running", state: "stopped", tone: "error", text: "Running: stopped" };
  // A streamed candidate is unsaved: never present it as a settled revision.
  if (mount.streaming)
    return {
      field: "running",
      state: "streaming",
      tone: "progress",
      text: "Running: streaming, unsaved",
    };
  // A failed or refused update is not retried for that (running, settled) pair, so the instance is
  // not updating: the error field says why it still runs this revision.
  const behind =
    mount.runningRevision !== null &&
    mount.settledHead !== null &&
    mount.settledHead !== mount.runningRevision &&
    mount.compatibility === "eligible" &&
    (mount.error === null || mount.error.length === 0);
  return {
    field: "running",
    state: behind ? "behind" : "running",
    tone: "plain",
    text: `Running revision: ${mount.runningRevision ?? "(unknown)"}${behind ? " (updating to the settled revision)" : ""}`,
  };
}

function errorLine(mount: ProgramMountStatus | null): ProgramStatusLine | null {
  if (mount === null || mount.error === null || mount.error.length === 0) return null;
  const text = mount.error.map(diagnosticText).join("; ");
  switch (mount.phase) {
    case "starting":
      return { field: "error", state: "waiting", tone: "plain", text: `Waiting: ${text}` };
    case "stopped":
      return { field: "error", state: "stopped", tone: "error", text: `Stopped: ${text}` };
    case "running":
      // A refused or failed in-place update: the instance still runs its previous revision.
      return {
        field: "error",
        state: "update-failed",
        tone: "error",
        text: `Update not applied; still running ${mount.runningRevision ?? "the previous revision"}: ${text}`,
      };
  }
}

function compatibilityLine(mount: ProgramMountStatus | null): ProgramStatusLine | null {
  if (mount?.compatibility === "suspended") {
    return {
      field: "compatibility",
      state: "suspended",
      tone: "error",
      text: "The settled revision is suspended against the current source",
    };
  }
  if (mount?.compatibility === "pending") {
    return {
      field: "compatibility",
      state: "pending",
      tone: "plain",
      text: "Compatibility with the current source is settling",
    };
  }
  return null;
}

function resetLine(mount: ProgramMountStatus | null): ProgramStatusLine | null {
  if (mount === null || mount.resetSignals.length === 0) return null;
  return {
    field: "reset",
    state: "reset",
    tone: "plain",
    text: `The last update reset: ${mount.resetSignals.join(", ")}`,
  };
}

/** The refusal as shown: its code and message, the current head of a head conflict, the run that holds the program. */
function refusalText(refusal: ProgramRefusal): string {
  return refusal.diagnostics
    .map((diagnostic) => {
      const params = diagnostic.repair.params ?? {};
      const currentHead =
        typeof params.currentHead === "string" || params.currentHead === null
          ? params.currentHead
          : refusal.currentHead;
      const parts = [diagnosticText(diagnostic)];
      if (diagnostic.code === "KST_PROGRAM_HEAD_CONFLICT" && currentHead !== undefined)
        parts.push(`Current head: ${currentHead ?? "none"}`);
      if (diagnostic.code === "KST_PROGRAM_GENERATION_REFUSED" && refusal.run !== null)
        parts.push(`Run ${refusal.run.runId} is ${refusal.run.status}`);
      return parts.join(". ");
    })
    .join("; ");
}

function refusalLine(refusal: ProgramRefusal | null): ProgramStatusLine | null {
  if (refusal === null) return null;
  const first = refusal.diagnostics[0];
  const reason = first.repair.params?.reason;
  return {
    field: "refusal",
    state: typeof reason === "string" ? `${first.code}:${reason}` : first.code,
    tone: "error",
    text: refusalText(refusal),
  };
}

/** Every line the status shows, in order. The settled head and the running revision are separate fields. */
export function programStatusLines(input: ProgramStatusInput): readonly ProgramStatusLine[] {
  return [
    generationLine(input.generation),
    headLine(input),
    runningLine(input.mount),
    errorLine(input.mount),
    compatibilityLine(input.mount),
    resetLine(input.mount),
    refusalLine(input.refusal),
  ].filter((line): line is ProgramStatusLine => line !== null);
}

/**
 * The status split for the Programs tab: `alerts` (progress and errors, plus the generation line
 * while Retry is offered, so its button has a reason beside it) show above the program's views;
 * `details` (the plain record: revisions, mount, compatibility) show under History.
 */
export function splitStatusLines(
  lines: readonly ProgramStatusLine[],
  retryOffered: boolean,
): {
  readonly alerts: readonly ProgramStatusLine[];
  readonly details: readonly ProgramStatusLine[];
} {
  const alert = (line: ProgramStatusLine): boolean =>
    line.tone !== "plain" || (retryOffered && line.field === "generation");
  return { alerts: lines.filter(alert), details: lines.filter((line) => !alert(line)) };
}

/** A program's state as the list and the program's header name it; null for a saved, settled one. */
export interface ProgramBadge {
  readonly state: "generating" | "unbuilt" | "unsaved" | "failed";
  readonly label: string;
}

/**
 * The one badge a program shows, most pressing first: a run in progress, no revision yet, unsaved,
 * then a last run that settled nothing. A saved program whose last run settled shows none.
 */
export function programBadge(program: {
  readonly head: string | null;
  readonly persistence: "ephemeral" | "durable";
  readonly runStatus: ProgramWorkspaceRunV1["status"] | null;
}): ProgramBadge | null {
  if (program.runStatus === "running") return { state: "generating", label: "Generating" };
  if (program.head === null) return { state: "unbuilt", label: "Not built yet" };
  if (program.persistence === "ephemeral") return { state: "unsaved", label: "Unsaved" };
  if (
    program.runStatus === "failed" ||
    program.runStatus === "exhausted" ||
    program.runStatus === "interrupted"
  )
    return { state: "failed", label: "Last run failed" };
  return null;
}

/** One status line, its field and state on the element (`data-program-status-field`, `data-state`). */
export function ProgramStatusText(props: {
  readonly line: ProgramStatusLine;
  readonly class?: string;
}): JSX.Element {
  return (
    <p
      role={props.line.tone === "error" ? "alert" : undefined}
      data-program-status-field={props.line.field}
      data-state={props.line.state}
      class={props.class}
    >
      {props.line.text}
    </p>
  );
}

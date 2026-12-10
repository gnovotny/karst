/**
 * Helm workspace's program routes.
 * Same origin, issued browser client, POST JSON, no release (a saved program does not
 * depend on the page's installed release):
 *
 * - `programs`: the project's saved, live unsaved and reserved programs. Each row is the
 *   attached-agent read contract's list row (`read_programs` `{kind: "list"}`: head,
 *   persistence, generation reservation and run) plus the conversations the panel can select: the Pi conversation that created the program
 *   and the program's own conversation.
 * - `history`: the attached-agent history read (`{kind: "history"}`, or a coded refusal).
 * - `source`: the attached-agent source read of the head (`{kind: "source"}`, or a coded refusal):
 *   how an author sees a member's program, whose client code they never open.
 * - `restore`: `restore_program` through the attached-agent ingress, against the head the
 *   caller displayed (`expectedHead`); its answer is the submit result (saved, refused, unsettled).
 * - `discard`: Discard of a listed unsaved program: it ends (`discarded`),
 *   its mounts stop and every later reference reports KST_PROGRAM_ENDED. A saved program is unchanged.
 *
 * The gateway re-owns every answer with the authoring-surface contract owners (one codec family);
 * the page reads them with the structural decoders below, which never load the diagnostic registry.
 *
 * The workspace's controls use the gateway's generation routes
 * ({@link PROGRAM_WORKSPACE_GENERATION_PATHS_V1}): the status read, `cancel` of the displayed run,
 * `retry` and Helm's own `helm-repair`, each against the head the panel displayed,
 * and Save of an unsaved program against its displayed settled head (the provider's `save`).
 */
import type {
  ProgramDiagnosticV1,
  ProgramGenerationV1,
  ProgramReadResultV1,
  ProgramSubmitResultV1,
  ProgramSummaryV1,
} from "@karst/authoring-surface/program-contract";

export const PROGRAM_WORKSPACE_PATHS_V1 = Object.freeze({
  programs: "/__karst/program/programs",
  history: "/__karst/program/history",
  source: "/__karst/program/source",
  restore: "/__karst/program/restore",
  discard: "/__karst/program/discard",
  view: "/__karst/program/view",
} as const);

/**
 * The generation routes the workspace's controls post to: the browser shell's
 * `PROGRAM_GENERATION_PATHS_V1` `generation`, `cancel`, `retry` and `helmRepair`, restated
 * (this package does not import the shell; a project-service test asserts they correspond). The
 * gateway runs `helm-repair` as the `helm-repair` origin and its `repair` route, which
 * the workspace never uses, as `application`.
 */
export const PROGRAM_WORKSPACE_GENERATION_PATHS_V1 = Object.freeze({
  generation: "/__karst/program/generation",
  cancel: "/__karst/program/cancel",
  retry: "/__karst/program/retry",
  repair: "/__karst/program/helm-repair",
  save: "/__karst/program/save",
} as const);

export type ProgramWorkspacePathV1 =
  (typeof PROGRAM_WORKSPACE_PATHS_V1)[keyof typeof PROGRAM_WORKSPACE_PATHS_V1];

export function isProgramWorkspacePathV1(pathname: string): pathname is ProgramWorkspacePathV1 {
  return Object.values(PROGRAM_WORKSPACE_PATHS_V1).includes(pathname as ProgramWorkspacePathV1);
}

/** A Pi conversation; the panel selects its id client-side and subscribes it on the conversations stream. */
export interface ProgramWorkspaceConversationV1 {
  readonly sessionId: string;
}

export interface ProgramWorkspaceProgramV1 extends ProgramSummaryV1 {
  /** The Pi conversation whose attached agent created the program; null when none was recorded. */
  readonly creatingConversation: ProgramWorkspaceConversationV1 | null;
  /** The program's own conversation (its generation runs); null until one is linked. */
  readonly conversation: ProgramWorkspaceConversationV1 | null;
}

export interface ProgramWorkspaceProgramsV1 {
  readonly revision: 1;
  readonly kind: "programs";
  readonly programs: readonly ProgramWorkspaceProgramV1[];
  /** Generation record files that name no program (KST_PROGRAM_GENERATION_RECORD_UNREADABLE); every listed row stays readable. */
  readonly unreadable: readonly ProgramDiagnosticV1[];
}

export type ProgramWorkspaceHistoryV1 = Extract<
  ProgramReadResultV1,
  { readonly kind: "history" | "refused" }
>;
export type ProgramWorkspaceSourceV1 = Extract<
  ProgramReadResultV1,
  { readonly kind: "source" | "refused" }
>;
export type ProgramWorkspaceRestoreV1 = ProgramSubmitResultV1;
/**
 * `discarded` with `persistence: "ephemeral"` ended the program; `"durable"` changed nothing
 * because it is saved. Refused: KST_PROGRAM_ENDED (already ended), KST_PROGRAM_HEAD_CONFLICT `missing`, a program store fault.
 */
export type ProgramWorkspaceDiscardV1 =
  | {
      readonly kind: "discarded";
      readonly programId: string;
      readonly persistence: "ephemeral" | "durable";
    }
  | {
      readonly kind: "refused";
      readonly programId: string;
      readonly diagnostics: readonly [ProgramDiagnosticV1];
    };

export interface ProgramWorkspaceProgramsRequestV1 {
  readonly revision: 1;
}
export interface ProgramWorkspaceHistoryRequestV1 {
  readonly revision: 1;
  readonly programId: string;
}
export interface ProgramWorkspaceSourceRequestV1 {
  readonly revision: 1;
  readonly programId: string;
}
export interface ProgramWorkspaceDiscardRequestV1 {
  readonly revision: 1;
  readonly programId: string;
}
/**
 * Helm opened (`open: true`) or closed a program's view. While open, Helm's client keeps an
 * application-created unsaved program alive.
 */
export interface ProgramWorkspaceViewRequestV1 {
  readonly revision: 1;
  readonly programId: string;
  readonly open: boolean;
}
/** The view request as the service recorded it. */
export interface ProgramWorkspaceViewV1 {
  readonly kind: "view";
  readonly programId: string;
  readonly open: boolean;
}
export interface ProgramWorkspaceRestoreRequestV1 {
  readonly revision: 1;
  readonly programId: string;
  readonly revisionId: `mpr1_b3:${string}`;
  /** The head the caller displayed; another head refuses (KST_PROGRAM_HEAD_CONFLICT) and nothing is saved. */
  readonly expectedHead: `mpr1_b3:${string}`;
}

/** A generation run as the gateway reports it (never the requesting browser client). */
export interface ProgramWorkspaceRunV1 {
  readonly runId: string;
  readonly origin: "application" | "helm-repair";
  readonly status: "running" | "settled" | "exhausted" | "cancelled" | "interrupted" | "failed";
  readonly submissions: number;
  readonly expectedHead: `mpr1_b3:${string}` | null;
  readonly startedAt: string;
  readonly settledAt: string | null;
  readonly settledRevisionId: `mpr1_b3:${string}` | null;
  readonly diagnostics: readonly {
    readonly code: string;
    readonly reason?: string;
    readonly detail?: string;
  }[];
}

/** The generation status read: the settled head and the current or latest run, reported apart. */
export interface ProgramWorkspaceGenerationV1 {
  readonly kind: "generation";
  readonly programId: string;
  /** The settled head: saved, or in memory for a live ephemeral program. */
  readonly head: `mpr1_b3:${string}` | null;
  readonly persistence: "ephemeral" | "durable";
  /** Equal to `head`. */
  readonly settledHead: `mpr1_b3:${string}` | null;
  /** `head` for a durable program; null while ephemeral. */
  readonly savedHead: `mpr1_b3:${string}` | null;
  readonly reservation: "pending" | "fulfilled" | "unfulfilled" | null;
  readonly run: ProgramWorkspaceRunV1 | null;
  /** The running run has an open question. */
  readonly asking: boolean;
  /** KST_PROGRAM_GENERATION_RECORD_UNREADABLE, or the program store's code when the head could not be read. */
  readonly generationUnavailable?: ProgramDiagnosticV1;
}

/** A runner refusal (KST_PROGRAM_HEAD_CONFLICT stale head, KST_PROGRAM_GENERATION_REFUSED busy, capped or not retryable, ...). */
export interface ProgramWorkspaceRefusedV1 {
  readonly kind: "refused";
  readonly programId: string | null;
  readonly diagnostic: ProgramDiagnosticV1;
  /** The program's current or latest run, when one exists. */
  readonly run: ProgramWorkspaceRunV1 | null;
}

export type ProgramWorkspaceStartV1 =
  | { readonly kind: "started"; readonly programId: string; readonly runId: string }
  | ProgramWorkspaceRefusedV1;

/** Save: the unchanged head, now durable, or the save's coded refusal (its `run` is null). */
export type ProgramWorkspaceSaveV1 =
  | { readonly kind: "saved"; readonly programId: string; readonly savedHead: `mpr1_b3:${string}` }
  | ProgramWorkspaceRefusedV1;

export type ProgramWorkspaceCancelV1 =
  | {
      readonly kind: "cancelled";
      readonly programId: string;
      readonly runId: string;
      readonly run: ProgramWorkspaceRunV1 | null;
    }
  | ProgramWorkspaceRefusedV1;

/** The answers' bound; a history or list answer is far smaller. */
export const PROGRAM_WORKSPACE_RESPONSE_MAX_CHARS = 1024 * 1024;

const PROGRAM_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const PROGRAM_ID_MAX = 64;
const REVISION_ID = /^mpr1_b3:[0-9a-f]{32}$/u;
const CODE = /^KST_[A-Z0-9_]+$/u;
const RUN_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "settled",
  "exhausted",
  "cancelled",
  "interrupted",
  "failed",
]);

function exact(
  value: unknown,
  required: readonly string[],
  at: string,
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const row = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(row))
    if (!allowed.has(key)) throw new TypeError(`${at}.${key} is not allowed`);
  for (const key of required)
    if (!Object.hasOwn(row, key)) throw new TypeError(`${at}.${key} is required`);
  return row;
}

export function ownProgramWorkspaceProgramIdV1(value: unknown, at = "programId"): string {
  if (typeof value !== "string" || value.length > PROGRAM_ID_MAX || !PROGRAM_ID.test(value)) {
    throw new TypeError(`${at} is not a Program ID`);
  }
  return value;
}

export function ownProgramWorkspaceRevisionIdV1(
  value: unknown,
  at = "revisionId",
): `mpr1_b3:${string}` {
  if (typeof value !== "string" || !REVISION_ID.test(value))
    throw new TypeError(`${at} is not a revision identity`);
  return value as `mpr1_b3:${string}`;
}

// Field bounds are the authoring-surface contract owners' (the gateway re-owns every answer with
// them), so a row the gateway serves always decodes; the answer as a whole is bounded by
// PROGRAM_WORKSPACE_RESPONSE_MAX_CHARS.
function text(value: unknown, at: string): string {
  if (typeof value !== "string") throw new TypeError(`${at} must be text`);
  return value;
}

function sessionId(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${at} is not a conversation id`);
  return value;
}

function nullable<T>(value: unknown, own: (value: unknown) => T): T | null {
  return value === null ? null : own(value);
}

function array(value: unknown, at: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  return value;
}

function diagnostic(value: unknown, at: string): ProgramDiagnosticV1 {
  const row = exact(value, ["code", "fault", "message", "repair"], at);
  if (typeof row.code !== "string" || !CODE.test(row.code))
    throw new TypeError(`${at}.code is not a diagnostic code`);
  if (row.fault !== "user" && row.fault !== "system") throw new TypeError(`${at}.fault is invalid`);
  const repair = exact(row.repair, ["id"], `${at}.repair`, ["params"]);
  if (
    repair.params !== undefined &&
    (repair.params === null || typeof repair.params !== "object" || Array.isArray(repair.params))
  ) {
    throw new TypeError(`${at}.repair.params must be an object`);
  }
  return Object.freeze({
    code: row.code,
    fault: row.fault,
    message: text(row.message, `${at}.message`),
    repair: Object.freeze({
      id: text(repair.id, `${at}.repair.id`),
      ...(repair.params === undefined
        ? {}
        : { params: repair.params as Readonly<Record<string, unknown>> }),
    }),
  });
}

function diagnostics(value: unknown, at: string): readonly ProgramDiagnosticV1[] {
  return Object.freeze(array(value, at).map((row, index) => diagnostic(row, `${at}[${index}]`)));
}

function nonempty(
  value: unknown,
  at: string,
): readonly [ProgramDiagnosticV1, ...ProgramDiagnosticV1[]] {
  const owned = diagnostics(value, at);
  if (owned.length === 0) throw new TypeError(`${at} must name a diagnostic`);
  return owned as readonly [ProgramDiagnosticV1, ...ProgramDiagnosticV1[]];
}

function generation(value: unknown, at: string): ProgramGenerationV1 {
  const row = exact(value, ["reservation", "run"], at);
  if (
    row.reservation !== null &&
    row.reservation !== "pending" &&
    row.reservation !== "fulfilled" &&
    row.reservation !== "unfulfilled"
  ) {
    throw new TypeError(`${at}.reservation is invalid`);
  }
  const run = nullable(row.run, (entry) => {
    const owned = exact(
      entry,
      [
        "origin",
        "status",
        "submissions",
        "startedAt",
        "settledAt",
        "settledRevisionId",
        "diagnostics",
      ],
      `${at}.run`,
    );
    if (
      (owned.origin !== "application" && owned.origin !== "helm-repair") ||
      !RUN_STATUSES.has(owned.status as string) ||
      !Number.isSafeInteger(owned.submissions) ||
      (owned.submissions as number) < 0
    ) {
      throw new TypeError(`${at}.run is invalid`);
    }
    return Object.freeze({
      origin: owned.origin,
      status: owned.status as NonNullable<ProgramGenerationV1["run"]>["status"],
      submissions: owned.submissions as number,
      startedAt: text(owned.startedAt, `${at}.run.startedAt`),
      settledAt: nullable(owned.settledAt, (entry) => text(entry, `${at}.run.settledAt`)),
      settledRevisionId: nullable(owned.settledRevisionId, (entry) =>
        ownProgramWorkspaceRevisionIdV1(entry, `${at}.run.settledRevisionId`),
      ),
      diagnostics: Object.freeze(
        array(owned.diagnostics, `${at}.run.diagnostics`).map((entry, index) => {
          const item = exact(entry, ["code"], `${at}.run.diagnostics[${index}]`, ["reason"]);
          if (typeof item.code !== "string" || !CODE.test(item.code))
            throw new TypeError(`${at}.run.diagnostics[${index}] is invalid`);
          return Object.freeze({
            code: item.code,
            ...(item.reason === undefined
              ? {}
              : { reason: text(item.reason, `${at}.run.diagnostics[${index}].reason`) }),
          });
        }),
      ),
    });
  });
  return Object.freeze({ reservation: row.reservation, run });
}

function conversation(value: unknown, at: string): ProgramWorkspaceConversationV1 | null {
  return nullable(value, (entry) =>
    Object.freeze({
      sessionId: sessionId(exact(entry, ["sessionId"], at).sessionId, `${at}.sessionId`),
    }),
  );
}

function program(value: unknown, at: string): ProgramWorkspaceProgramV1 {
  const row = exact(
    value,
    ["programId", "head", "persistence", "generation", "creatingConversation", "conversation"],
    at,
    ["generationUnavailable"],
  );
  if (row.persistence !== "ephemeral" && row.persistence !== "durable")
    throw new TypeError(`${at}.persistence is invalid`);
  const owned = nullable(row.generation, (entry) => generation(entry, `${at}.generation`));
  const unavailable =
    row.generationUnavailable === undefined
      ? undefined
      : diagnostic(row.generationUnavailable, `${at}.generationUnavailable`);
  if (owned !== null && unavailable !== undefined)
    throw new TypeError(`${at} has generation and generationUnavailable`);
  return Object.freeze({
    programId: ownProgramWorkspaceProgramIdV1(row.programId, `${at}.programId`),
    head: nullable(row.head, (entry) => ownProgramWorkspaceRevisionIdV1(entry, `${at}.head`)),
    persistence: row.persistence,
    generation: owned,
    ...(unavailable === undefined ? {} : { generationUnavailable: unavailable }),
    creatingConversation: conversation(row.creatingConversation, `${at}.creatingConversation`),
    conversation: conversation(row.conversation, `${at}.conversation`),
  });
}

export function ownProgramWorkspaceProgramsV1(value: unknown): ProgramWorkspaceProgramsV1 {
  const at = "program workspace programs";
  const row = exact(value, ["revision", "kind", "programs", "unreadable"], at);
  if (row.revision !== 1 || row.kind !== "programs")
    throw new TypeError(`${at} identity is invalid`);
  const programs = array(row.programs, `${at}.programs`).map((entry, index) =>
    program(entry, `${at}.programs[${index}]`),
  );
  if (new Set(programs.map((entry) => entry.programId)).size !== programs.length)
    throw new TypeError(`${at} repeats a program`);
  return Object.freeze({
    revision: 1,
    kind: "programs",
    programs: Object.freeze(programs),
    unreadable: diagnostics(row.unreadable, `${at}.unreadable`),
  });
}

function ownRefusal(
  programId: string,
  value: unknown,
  at: string,
): Extract<ProgramReadResultV1, { readonly kind: "refused" }> {
  const row = exact(value, ["kind", "programId", "diagnostics"], at);
  if (row.programId !== programId) throw new TypeError(`${at} answers another program`);
  return Object.freeze({
    kind: "refused",
    programId,
    diagnostics: nonempty(row.diagnostics, `${at}.diagnostics`),
  });
}

export function ownProgramWorkspaceHistoryV1(
  programId: string,
  value: unknown,
): ProgramWorkspaceHistoryV1 {
  const at = "program workspace history";
  if ((value as { kind?: unknown } | null)?.kind === "refused")
    return ownRefusal(programId, value, at);
  const row = exact(value, ["kind", "programId", "head", "revisions"], at);
  if (row.kind !== "history" || row.programId !== programId)
    throw new TypeError(`${at} answers another query`);
  const head = ownProgramWorkspaceRevisionIdV1(row.head, `${at}.head`);
  const revisions = array(row.revisions, `${at}.revisions`).map((entry, index) => {
    const revision = exact(
      entry,
      ["revisionId", "baseRevisionId", "paths"],
      `${at}.revisions[${index}]`,
    );
    const paths = array(revision.paths, `${at}.revisions[${index}].paths`);
    if (paths.some((path) => typeof path !== "string" || path.length === 0))
      throw new TypeError(`${at}.revisions[${index}].paths is invalid`);
    return Object.freeze({
      revisionId: ownProgramWorkspaceRevisionIdV1(
        revision.revisionId,
        `${at}.revisions[${index}].revisionId`,
      ),
      baseRevisionId: nullable(revision.baseRevisionId, (base) =>
        ownProgramWorkspaceRevisionIdV1(base, `${at}.revisions[${index}].baseRevisionId`),
      ),
      paths: Object.freeze([...paths] as string[]),
    });
  });
  if (revisions[0]?.revisionId !== head) throw new TypeError(`${at} must start at the head`);
  return Object.freeze({ kind: "history", programId, head, revisions: Object.freeze(revisions) });
}

export function ownProgramWorkspaceSourceV1(
  programId: string,
  value: unknown,
): ProgramWorkspaceSourceV1 {
  const at = "program workspace source";
  if ((value as { kind?: unknown } | null)?.kind === "refused")
    return ownRefusal(programId, value, at);
  const row = exact(value, ["kind", "programId", "revisionId", "isHead", "files"], at);
  if (row.kind !== "source" || row.programId !== programId)
    throw new TypeError(`${at} answers another query`);
  if (typeof row.isHead !== "boolean") throw new TypeError(`${at}.isHead must be a boolean`);
  const files = array(row.files, `${at}.files`).map((entry, index) => {
    const file = exact(entry, ["path", "source"], `${at}.files[${index}]`);
    if (typeof file.path !== "string" || file.path.length === 0)
      throw new TypeError(`${at}.files[${index}].path is invalid`);
    return Object.freeze({
      path: file.path,
      source: text(file.source, `${at}.files[${index}].source`),
    });
  });
  return Object.freeze({
    kind: "source",
    programId,
    revisionId: ownProgramWorkspaceRevisionIdV1(row.revisionId, `${at}.revisionId`),
    isHead: row.isHead,
    files: Object.freeze(files),
  });
}

export function ownProgramWorkspaceRestoreV1(
  programId: string,
  value: unknown,
): ProgramWorkspaceRestoreV1 {
  const at = "program workspace restore";
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === "saved") {
    const row = exact(
      value,
      [
        "kind",
        "programId",
        "revisionId",
        "baseRevisionId",
        "head",
        "isHead",
        "resumed",
        "paths",
        "compatibility",
      ],
      at,
    );
    if (row.programId !== programId) throw new TypeError(`${at} answers another program`);
    const compatibility = exact(
      row.compatibility,
      ["verdict", "diagnostics"],
      `${at}.compatibility`,
    );
    if (compatibility.verdict !== "qualified" && compatibility.verdict !== "suspended") {
      throw new TypeError(`${at}.compatibility.verdict is invalid`);
    }
    const paths = array(row.paths, `${at}.paths`);
    if (
      paths.some((path) => typeof path !== "string" || path.length === 0) ||
      typeof row.isHead !== "boolean" ||
      typeof row.resumed !== "boolean"
    ) {
      throw new TypeError(`${at} is invalid`);
    }
    return Object.freeze({
      kind: "saved",
      programId,
      revisionId: ownProgramWorkspaceRevisionIdV1(row.revisionId, `${at}.revisionId`),
      baseRevisionId: nullable(row.baseRevisionId, (entry) =>
        ownProgramWorkspaceRevisionIdV1(entry, `${at}.baseRevisionId`),
      ),
      head: ownProgramWorkspaceRevisionIdV1(row.head, `${at}.head`),
      isHead: row.isHead,
      resumed: row.resumed,
      paths: Object.freeze([...paths] as string[]),
      compatibility: Object.freeze({
        verdict: compatibility.verdict,
        diagnostics: diagnostics(compatibility.diagnostics, `${at}.compatibility.diagnostics`),
      }),
    });
  }
  if (kind === "refused") {
    const row = exact(value, ["kind", "programId", "diagnostics"], at, ["currentHead"]);
    if (row.programId !== programId) throw new TypeError(`${at} answers another program`);
    return Object.freeze({
      kind: "refused",
      programId,
      ...(row.currentHead === undefined
        ? {}
        : {
            currentHead: nullable(row.currentHead, (entry) =>
              ownProgramWorkspaceRevisionIdV1(entry, `${at}.currentHead`),
            ),
          }),
      diagnostics: nonempty(row.diagnostics, `${at}.diagnostics`),
    });
  }
  if (kind === "unsettled") {
    const row = exact(value, ["kind", "programId", "diagnostics"], at);
    if (row.programId !== programId) throw new TypeError(`${at} answers another program`);
    const owned = nonempty(row.diagnostics, `${at}.diagnostics`);
    if (owned.length !== 1 || owned[0].code !== "KST_PROGRAM_SAVE_UNSETTLED")
      throw new TypeError(`${at} must carry exactly one KST_PROGRAM_SAVE_UNSETTLED`);
    return Object.freeze({
      kind: "unsettled",
      programId,
      diagnostics: owned as readonly [ProgramDiagnosticV1],
    });
  }
  throw new TypeError(`${at}.kind is invalid`);
}

export function ownProgramWorkspaceDiscardV1(
  programId: string,
  value: unknown,
): ProgramWorkspaceDiscardV1 {
  const at = "program workspace discard";
  if ((value as { kind?: unknown } | null)?.kind === "refused") {
    const row = exact(value, ["kind", "programId", "diagnostics"], at);
    if (row.programId !== programId) throw new TypeError(`${at} answers another program`);
    const owned = nonempty(row.diagnostics, `${at}.diagnostics`);
    if (owned.length !== 1) throw new TypeError(`${at} must carry exactly one diagnostic`);
    return Object.freeze({
      kind: "refused",
      programId,
      diagnostics: owned as readonly [ProgramDiagnosticV1],
    });
  }
  const row = exact(value, ["kind", "programId", "persistence"], at);
  if (
    row.kind !== "discarded" ||
    row.programId !== programId ||
    (row.persistence !== "ephemeral" && row.persistence !== "durable")
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({ kind: "discarded", programId, persistence: row.persistence });
}

// ── Generation control answers ───────────────────────────────────────────────────────────────

const RUN_ID_MAX = 128;

function runId(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > RUN_ID_MAX)
    throw new TypeError(`${at} is not a run id`);
  return value;
}

function workspaceRun(value: unknown, at: string): ProgramWorkspaceRunV1 {
  const row = exact(
    value,
    [
      "runId",
      "origin",
      "status",
      "submissions",
      "expectedHead",
      "startedAt",
      "settledAt",
      "settledRevisionId",
      "diagnostics",
    ],
    at,
  );
  if (
    (row.origin !== "application" && row.origin !== "helm-repair") ||
    !RUN_STATUSES.has(row.status as string) ||
    !Number.isSafeInteger(row.submissions) ||
    (row.submissions as number) < 0
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  return Object.freeze({
    runId: runId(row.runId, `${at}.runId`),
    origin: row.origin,
    status: row.status as ProgramWorkspaceRunV1["status"],
    submissions: row.submissions as number,
    expectedHead: nullable(row.expectedHead, (entry) =>
      ownProgramWorkspaceRevisionIdV1(entry, `${at}.expectedHead`),
    ),
    startedAt: text(row.startedAt, `${at}.startedAt`),
    settledAt: nullable(row.settledAt, (entry) => text(entry, `${at}.settledAt`)),
    settledRevisionId: nullable(row.settledRevisionId, (entry) =>
      ownProgramWorkspaceRevisionIdV1(entry, `${at}.settledRevisionId`),
    ),
    diagnostics: Object.freeze(
      array(row.diagnostics, `${at}.diagnostics`).map((entry, index) => {
        const item = exact(entry, ["code"], `${at}.diagnostics[${index}]`, ["reason", "detail"]);
        if (typeof item.code !== "string" || !CODE.test(item.code))
          throw new TypeError(`${at}.diagnostics[${index}] is invalid`);
        return Object.freeze({
          code: item.code,
          ...(item.reason === undefined
            ? {}
            : { reason: text(item.reason, `${at}.diagnostics[${index}].reason`) }),
          ...(item.detail === undefined
            ? {}
            : { detail: text(item.detail, `${at}.diagnostics[${index}].detail`) }),
        });
      }),
    ),
  });
}

function revisionOne(row: Record<string, unknown>, at: string): void {
  if (row.revision !== 1) throw new TypeError(`${at}.revision is invalid`);
}

function answersProgram(value: unknown, programId: string, at: string): string {
  if (value !== programId) throw new TypeError(`${at} answers another program`);
  return programId;
}

function refusedAnswer(value: unknown, programId: string, at: string): ProgramWorkspaceRefusedV1 {
  const row = exact(value, ["revision", "kind", "programId", "diagnostic", "run"], at);
  revisionOne(row, at);
  return Object.freeze({
    kind: "refused",
    programId:
      row.programId === null ? null : answersProgram(row.programId, programId, `${at}.programId`),
    diagnostic: diagnostic(row.diagnostic, `${at}.diagnostic`),
    run: nullable(row.run, (entry) => workspaceRun(entry, `${at}.run`)),
  });
}

export function ownProgramWorkspaceGenerationV1(
  programId: string,
  value: unknown,
): ProgramWorkspaceGenerationV1 {
  const at = "program workspace generation";
  const row = exact(
    value,
    [
      "revision",
      "kind",
      "programId",
      "head",
      "persistence",
      "settledHead",
      "savedHead",
      "reservation",
      "run",
      "asking",
    ],
    at,
    ["generationUnavailable"],
  );
  revisionOne(row, at);
  if (
    row.kind !== "generation" ||
    (row.reservation !== null &&
      row.reservation !== "pending" &&
      row.reservation !== "fulfilled" &&
      row.reservation !== "unfulfilled") ||
    typeof row.asking !== "boolean" ||
    (row.persistence !== "ephemeral" && row.persistence !== "durable")
  ) {
    throw new TypeError(`${at} is invalid`);
  }
  const head = nullable(row.head, (entry) => ownProgramWorkspaceRevisionIdV1(entry, `${at}.head`));
  if (row.settledHead !== head || row.savedHead !== (row.persistence === "durable" ? head : null)) {
    throw new TypeError(`${at} heads disagree with its persistence`);
  }
  return Object.freeze({
    kind: "generation",
    programId: answersProgram(row.programId, programId, `${at}.programId`),
    head,
    persistence: row.persistence,
    settledHead: head,
    savedHead: row.persistence === "durable" ? head : null,
    reservation: row.reservation,
    run: nullable(row.run, (entry) => workspaceRun(entry, `${at}.run`)),
    asking: row.asking,
    ...(row.generationUnavailable === undefined
      ? {}
      : {
          generationUnavailable: diagnostic(
            row.generationUnavailable,
            `${at}.generationUnavailable`,
          ),
        }),
  });
}

/** A `retry` or `helm-repair` answer. */
export function ownProgramWorkspaceStartV1(
  programId: string,
  value: unknown,
): ProgramWorkspaceStartV1 {
  const at = "program workspace generation start";
  if ((value as { kind?: unknown } | null)?.kind === "refused")
    return refusedAnswer(value, programId, at);
  const row = exact(value, ["revision", "kind", "programId", "runId"], at);
  revisionOne(row, at);
  if (row.kind !== "started") throw new TypeError(`${at}.kind is invalid`);
  return Object.freeze({
    kind: "started",
    programId: answersProgram(row.programId, programId, `${at}.programId`),
    runId: runId(row.runId, `${at}.runId`),
  });
}

/** A `save` answer. */
export function ownProgramWorkspaceSaveV1(
  programId: string,
  value: unknown,
): ProgramWorkspaceSaveV1 {
  const at = "program workspace save";
  if ((value as { kind?: unknown } | null)?.kind === "refused")
    return refusedAnswer(value, programId, at);
  const row = exact(value, ["revision", "kind", "programId", "savedHead"], at);
  revisionOne(row, at);
  if (row.kind !== "saved") throw new TypeError(`${at}.kind is invalid`);
  return Object.freeze({
    kind: "saved",
    programId: answersProgram(row.programId, programId, `${at}.programId`),
    savedHead: ownProgramWorkspaceRevisionIdV1(row.savedHead, `${at}.savedHead`),
  });
}

export function ownProgramWorkspaceCancelV1(
  programId: string,
  value: unknown,
): ProgramWorkspaceCancelV1 {
  const at = "program workspace generation cancel";
  if ((value as { kind?: unknown } | null)?.kind === "refused")
    return refusedAnswer(value, programId, at);
  const row = exact(value, ["revision", "kind", "programId", "runId", "run"], at);
  revisionOne(row, at);
  if (row.kind !== "cancelled") throw new TypeError(`${at}.kind is invalid`);
  return Object.freeze({
    kind: "cancelled",
    programId: answersProgram(row.programId, programId, `${at}.programId`),
    runId: runId(row.runId, `${at}.runId`),
    run: nullable(row.run, (entry) => workspaceRun(entry, `${at}.run`)),
  });
}

export function ownProgramWorkspaceProgramsRequestV1(
  value: unknown,
): ProgramWorkspaceProgramsRequestV1 {
  const row = exact(value, ["revision"], "program workspace programs request");
  if (row.revision !== 1)
    throw new TypeError("program workspace programs request.revision is invalid");
  return Object.freeze({ revision: 1 });
}

export function ownProgramWorkspaceSourceRequestV1(
  value: unknown,
): ProgramWorkspaceSourceRequestV1 {
  const at = "program workspace source request";
  const row = exact(value, ["revision", "programId"], at);
  if (row.revision !== 1) throw new TypeError(`${at}.revision is invalid`);
  return Object.freeze({
    revision: 1,
    programId: ownProgramWorkspaceProgramIdV1(row.programId, `${at}.programId`),
  });
}

export function ownProgramWorkspaceHistoryRequestV1(
  value: unknown,
): ProgramWorkspaceHistoryRequestV1 {
  const at = "program workspace history request";
  const row = exact(value, ["revision", "programId"], at);
  if (row.revision !== 1) throw new TypeError(`${at}.revision is invalid`);
  return Object.freeze({
    revision: 1,
    programId: ownProgramWorkspaceProgramIdV1(row.programId, `${at}.programId`),
  });
}

export function ownProgramWorkspaceDiscardRequestV1(
  value: unknown,
): ProgramWorkspaceDiscardRequestV1 {
  const at = "program workspace discard request";
  const row = exact(value, ["revision", "programId"], at);
  if (row.revision !== 1) throw new TypeError(`${at}.revision is invalid`);
  return Object.freeze({
    revision: 1,
    programId: ownProgramWorkspaceProgramIdV1(row.programId, `${at}.programId`),
  });
}

export function ownProgramWorkspaceViewRequestV1(value: unknown): ProgramWorkspaceViewRequestV1 {
  const at = "program workspace view request";
  const row = exact(value, ["revision", "programId", "open"], at);
  if (row.revision !== 1) throw new TypeError(`${at}.revision is invalid`);
  if (typeof row.open !== "boolean") throw new TypeError(`${at}.open is invalid`);
  return Object.freeze({
    revision: 1,
    programId: ownProgramWorkspaceProgramIdV1(row.programId, `${at}.programId`),
    open: row.open,
  });
}

export function ownProgramWorkspaceViewV1(
  programId: string,
  value: unknown,
): ProgramWorkspaceViewV1 {
  const at = "program workspace view";
  const row = exact(value, ["kind", "programId", "open"], at);
  if (row.kind !== "view" || row.programId !== programId || typeof row.open !== "boolean")
    throw new TypeError(`${at} is invalid`);
  return Object.freeze({ kind: "view", programId, open: row.open });
}

export function ownProgramWorkspaceRestoreRequestV1(
  value: unknown,
): ProgramWorkspaceRestoreRequestV1 {
  const at = "program workspace restore request";
  const row = exact(value, ["revision", "programId", "revisionId", "expectedHead"], at);
  if (row.revision !== 1) throw new TypeError(`${at}.revision is invalid`);
  return Object.freeze({
    revision: 1,
    programId: ownProgramWorkspaceProgramIdV1(row.programId, `${at}.programId`),
    revisionId: ownProgramWorkspaceRevisionIdV1(row.revisionId, `${at}.revisionId`),
    expectedHead: ownProgramWorkspaceRevisionIdV1(row.expectedHead, `${at}.expectedHead`),
  });
}

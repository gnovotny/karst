/**
 * Program attached-agent tools.
 *
 * One request grammar and result shape for `read_programs`,
 * `restore_program` and `save_program`. Source edits use the standard source target tools. The project-service
 * ingress owns every decision; this module only decodes model requests exactly
 * and re-owns what the host answers. Refusals are data: a coded diagnostic
 * list with nothing saved, never a thrown transport error.
 */
import { registeredDiagnosticContract } from "./serving.js";
import type { ToolAttachmentMetadataV1 } from "./tool-invocation-context-v1.js";
import { fieldText } from "./prompt-fragment.js";
import {
  ownProgramId,
  PROGRAM_ID_MAX,
  PROGRAM_ID_PATTERN,
  type ProgramId,
  type ProgramSourceFile,
} from "./program-id.js";

export const PROGRAM_TOOL_NAMES_V1 = Object.freeze([
  "read_programs",
  "restore_program",
  "save_program",
] as const);

export const PROGRAM_SOURCE_ROOT_V1 = "karst-programs" as const;
/** One submission carries at most this many module files. */
export const PROGRAM_MAX_FILES_V1 = 64;
/** UTF-8 bytes of all submitted sources together; the store bounds admitted material at 4 MiB. */
export const PROGRAM_MAX_SOURCE_BYTES_V1 = 4 * 1024 * 1024;

export const PROGRAM_REVISION_ID_PATTERN_V1 = "^mpr1_b3:[0-9a-f]{32}$" as const;
const REVISION_ID = new RegExp(PROGRAM_REVISION_ID_PATTERN_V1, "u");
const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/u;
const UTF8 = new TextEncoder();

export type ProgramRevisionIdV1 = `mpr1_b3:${string}`;

export type ProgramQueryV1 =
  | { readonly kind: "list" }
  | { readonly kind: "program"; readonly programId: ProgramId }
  | { readonly kind: "history"; readonly programId: ProgramId }
  /** Absent `revisionId` reads the current head. */
  | {
      readonly kind: "source";
      readonly programId: ProgramId;
      readonly revisionId?: ProgramRevisionIdV1;
    };

export type ProgramToolRequestV1 =
  | { readonly kind: "read"; readonly query: ProgramQueryV1 }
  | {
      readonly kind: "create";
      readonly programId: ProgramId;
      readonly files: readonly ProgramSourceFile[];
    }
  | {
      readonly kind: "update";
      readonly programId: ProgramId;
      readonly expectedHead: ProgramRevisionIdV1;
      readonly files: readonly ProgramSourceFile[];
    }
  | {
      readonly kind: "restore";
      readonly programId: ProgramId;
      readonly revisionId: ProgramRevisionIdV1;
      readonly expectedHead: ProgramRevisionIdV1;
    }
  | ProgramSaveRequestV1;

/**
 * `save_program`: keep an ephemeral program durably under the same
 * Program ID. `expectedHead` is its settled head. The answer is a `ProgramSubmitResultV1`:
 * `saved` names that head (`resumed` when durable state already held it, as for a retry), or a
 * refusal with KST_PROGRAM_HEAD_CONFLICT (stale head, with `currentHead`), KST_PROGRAM_ENDED (ended) or KST_PROGRAM_SAVE_REFUSED, or KST_PROGRAM_SAVE_UNSETTLED
 * `unsettled`.
 */
export interface ProgramSaveRequestV1 {
  readonly kind: "save";
  readonly programId: ProgramId;
  readonly expectedHead: ProgramRevisionIdV1;
}

export const PROGRAM_SAVE_TOOL_NAME_V1 = "save_program" as const;
export const PROGRAM_SAVE_INPUT_SCHEMA_V1 = Object.freeze({
  type: "object",
  properties: Object.freeze({
    programId: Object.freeze({
      type: "string",
      pattern: PROGRAM_ID_PATTERN,
      maxLength: PROGRAM_ID_MAX,
      description: fieldText("save-program-id"),
    }),
    expectedHead: Object.freeze({
      type: "string",
      pattern: PROGRAM_REVISION_ID_PATTERN_V1,
      description: fieldText("save-program-head"),
    }),
  }),
  required: Object.freeze(["programId", "expectedHead"]),
  additionalProperties: false,
});

/**
 * One host request. `attachment` is the caller's private conversation
 * declaration: it binds a creating conversation and never enters a tool
 * result. Its key (the Pi session id) is served only by project-service's
 * Helm workspace list, as `creatingConversation.sessionId`, to browser
 * pages of the project, which already see session ids.
 */
export interface ProgramHostRequestV1 {
  readonly request: ProgramToolRequestV1;
  readonly attachment?: ToolAttachmentMetadataV1;
}

/** A coded program diagnostic, carried exactly as its producer raised it. */
export interface ProgramDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: { readonly id: string; readonly params?: Readonly<Record<string, unknown>> };
}

export interface ProgramCompatibilityV1 {
  readonly verdict: "qualified" | "suspended";
  readonly diagnostics: readonly ProgramDiagnosticV1[];
}

export type ProgramSubmitResultV1 =
  | {
      /** Durably saved. Says nothing about activation in any browser. */
      readonly kind: "saved";
      readonly programId: ProgramId;
      readonly revisionId: ProgramRevisionIdV1;
      readonly baseRevisionId: ProgramRevisionIdV1 | null;
      /** The program's durable head after this save. */
      readonly head: ProgramRevisionIdV1;
      /** False only for a resumed retry whose revision was later superseded. */
      readonly isHead: boolean;
      /** True when durable state already held this exact save. */
      readonly resumed: boolean;
      /** Sorted stored module paths; stored source is canonical print. */
      readonly paths: readonly string[];
      readonly compatibility: ProgramCompatibilityV1;
    }
  | {
      /** Nothing was saved. `currentHead` is present when the head check refused. */
      readonly kind: "refused";
      readonly programId: ProgramId;
      readonly currentHead?: ProgramRevisionIdV1 | null;
      readonly diagnostics: readonly [ProgramDiagnosticV1, ...ProgramDiagnosticV1[]];
    }
  | {
      /** KST_PROGRAM_SAVE_UNSETTLED: the write may or may not have committed; read the program before any retry. */
      readonly kind: "unsettled";
      readonly programId: ProgramId;
      readonly diagnostics: readonly [ProgramDiagnosticV1];
    };

export type ProgramReservationV1 = "pending" | "fulfilled" | "unfulfilled";

export interface ProgramGenerationV1 {
  readonly reservation: ProgramReservationV1 | null;
  readonly run: {
    readonly origin: "application" | "helm-repair";
    readonly status: "running" | "settled" | "exhausted" | "cancelled" | "interrupted" | "failed";
    readonly submissions: number;
    readonly startedAt: string;
    readonly settledAt: string | null;
    readonly settledRevisionId: ProgramRevisionIdV1 | null;
    readonly diagnostics: readonly { readonly code: string; readonly reason?: string }[];
  } | null;
}

export interface ProgramStatusV1 {
  readonly eligibility: "eligible" | "pending" | "suspended";
  /** The settled verdict of the head at the current accepted source, or null while none is recorded. */
  readonly compatibility: ProgramCompatibilityV1 | null;
  readonly suspension: {
    readonly revisionId: ProgramRevisionIdV1;
    readonly diagnostics: readonly ProgramDiagnosticV1[];
  } | null;
  /** Why the program is not eligible to run; empty when eligible. */
  readonly diagnostics: readonly ProgramDiagnosticV1[];
}

export interface ProgramSummaryV1 {
  readonly programId: ProgramId;
  /** The settled head; null for an id reserved by a generation that has settled nothing yet. */
  readonly head: ProgramRevisionIdV1 | null;
  /**
   * `ephemeral`: a live unsaved program, listed project-wide; its head is
   * held in memory until `save_program`, and it ends on Discard, `release` or a restart, or, when
   * the application generated it, 10 minutes after no page had it open (`closed`).
   * `durable`: saved.
   */
  readonly persistence: "ephemeral" | "durable";
  readonly generation: ProgramGenerationV1 | null;
  /** Present when the generation record cannot be read (KST_PROGRAM_GENERATION_RECORD_UNREADABLE); `generation` is then null. */
  readonly generationUnavailable?: ProgramDiagnosticV1;
}

/** Literal-name mounts in accepted application source; computed names are omitted. */
export interface ProgramMountTargetV1 {
  readonly name: string;
  readonly modulePath: string;
  readonly propsExpression: string | null;
  readonly programId: ProgramId | null;
}

/** An accepted base selector. */
export interface ProgramAcceptedSelectorV1 {
  readonly acceptedRevisionId: string;
  readonly acceptedRecordId: string;
}

/**
 * What one program's attachment is: declared (the saved
 * head's operations), attached (its entry in the project's attachment selection: running, pending
 * or suspended with a repair offer) and what open pages report (failing owners or refusing elements
 * per cause, draining).
 */
export interface ProgramAttachmentViewV1 {
  /** The project's current attachment selection; pass it as attach_program expectedSelectionId. */
  readonly selectionId: string | null;
  /** Desired: the operations the saved head declares, with their derived contract; null when none. */
  readonly declared: {
    readonly revisionId: ProgramRevisionIdV1;
    readonly contract: Readonly<Record<string, unknown>>;
  } | null;
  /** Null when the program is not attached. */
  readonly attached: {
    readonly revisionId: ProgramRevisionIdV1;
    /** Whether the attached revision is the saved head; otherwise attach_program update moves it. */
    readonly isHead: boolean;
    /**
     * `running`: in the current selection, executing on open pages. `pending`: attached, but its
     * qualification could not be computed now (KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE); retried. `suspended`: nonexecuting until
     * an explicit repair.
     */
    readonly state: "running" | "pending" | "suspended";
    /** ISO-8601 expiry, or null. */
    readonly expiresAt: string | null;
    /** The accepted base it last qualified at; null while suspended. */
    readonly qualifiedAt: ProgramAcceptedSelectorV1 | null;
    /** Why it is pending or suspended; empty while running. */
    readonly diagnostics: readonly ProgramDiagnosticV1[];
    /** For a suspended program: what attach_program repair may do now. */
    readonly offer: {
      readonly expectedSelectionId: string;
      readonly expectedRevisionId: ProgramRevisionIdV1;
      /** `requalify`: repair as is. `revise`: save a revision that re-declares its operations, then repair with its revisionId. */
      readonly remedy: "requalify" | "revise";
      /** The saved head a repair may move to, when it is another attachment revision. */
      readonly headRevisionId: ProgramRevisionIdV1 | null;
      /** The base a repair qualifies at; re-declared anchors come from its roster. */
      readonly base: ProgramAcceptedSelectorV1 & { readonly rosterId: string };
      /** Exact failing anchors and bindings (KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST reasons). */
      readonly changes: readonly Readonly<Record<string, unknown>>[];
    } | null;
  } | null;
  /**
   * What open pages report for the running revision. `unknown` until pages report: saved and
   * running are not proof that a page executed it.
   */
  readonly pages:
    | { readonly status: "unknown" }
    | {
        readonly status: "reported";
        /** Open pages running this selection. */
        readonly clients: number;
        /** Of those, pages where the program runs in at least one owner. */
        readonly running: number;
        /**
         * Per (code, phase, cause), summed over pages: owners whose environment failed and was
         * disposed (KST_ATTACHED_PROGRAM_OWNER_FAILED, KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS), or for KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE on an interpreted base the live elements refusing an
         * operation. The interpreted continuity reports (KST_ATTACHED_PROGRAM_CONTINUITY_LOST) are page
         * diagnostics, not counted here.
         */
        readonly failing: readonly {
          readonly phase: string;
          readonly cause: string;
          readonly owners: number;
          readonly code: string;
        }[];
        /** Calls still in flight on predecessor activations of the program, over open pages (0: none). */
        readonly draining: number;
      };
}

/** The project's attachment state, served with the program list. */
export interface ProgramAttachmentSummaryV1 {
  readonly selectionId: string | null;
  readonly hooks: {
    /** `execution.attachmentHooks` of the running build. */
    readonly running: boolean;
    /** The value in `karst.config.json` now; null when the file cannot be read. */
    readonly configured: boolean | null;
    /** The configured value differs from the running one: the user must restart Karst and reload pages. */
    readonly restartRequired: boolean;
  };
  /** After the setting was turned back on: one attach_program repair-all request covers these programs. */
  readonly bulkRepair: {
    readonly expectedSelectionId: string;
    readonly programIds: readonly ProgramId[];
  } | null;
  /** Coded faults of the attachment sequence outside a request. */
  readonly diagnostics: readonly ProgramDiagnosticV1[];
}

export type ProgramReadResultV1 =
  | {
      readonly kind: "list";
      readonly programs: readonly ProgramSummaryV1[];
      /** Generation record files that name no program (KST_PROGRAM_GENERATION_RECORD_UNREADABLE); each listed program row stays readable. */
      readonly unreadable: readonly ProgramDiagnosticV1[];
      /** Present when the project serves attached programs. */
      readonly attachments?: ProgramAttachmentSummaryV1;
      readonly mounts?: readonly ProgramMountTargetV1[];
    }
  | ({
      readonly kind: "program";
      /** Null when no status authority is running, or the program has no settled head. */
      readonly status: ProgramStatusV1 | null;
      /**
       * The distinct revisions open browser mounts of the program run now, as their activations
       * last reported; empty when none is mounted. Not proof of rendering.
       */
      readonly runningRevisions: readonly ProgramRevisionIdV1[];
      /** Present when the project serves attached programs. */
      readonly attachment?: ProgramAttachmentViewV1;
    } & ProgramSummaryV1)
  | {
      readonly kind: "history";
      readonly programId: ProgramId;
      readonly head: ProgramRevisionIdV1;
      /** Newest first, from the head back through each base revision. */
      readonly revisions: readonly {
        readonly revisionId: ProgramRevisionIdV1;
        readonly baseRevisionId: ProgramRevisionIdV1 | null;
        readonly paths: readonly string[];
      }[];
    }
  | {
      readonly kind: "source";
      readonly programId: ProgramId;
      readonly revisionId: ProgramRevisionIdV1;
      readonly isHead: boolean;
      readonly files: readonly ProgramSourceFile[];
    }
  | {
      readonly kind: "refused";
      readonly programId: ProgramId;
      readonly diagnostics: readonly [ProgramDiagnosticV1, ...ProgramDiagnosticV1[]];
    };

export type ProgramHostResultV1 = ProgramReadResultV1 | ProgramSubmitResultV1;

/** The host capability behind the read and restore tools; implemented by project-service's ingress. */
export type ProgramPortV1 = (request: ProgramHostRequestV1) => Promise<ProgramHostResultV1>;

// ── Request decoding ─────────────────────────────────────────────────────────

function record(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  at: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const row = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  const unknown = Reflect.ownKeys(row).find((key) => typeof key !== "string" || !allowed.has(key));
  if (unknown !== undefined) throw new TypeError(`${at} has unknown field ${String(unknown)}`);
  const missing = required.find((key) => !Object.hasOwn(row, key));
  if (missing !== undefined) throw new TypeError(`${at} is missing ${missing}`);
  return row;
}

export function ownProgramRevisionIdV1(value: unknown, at = "revisionId"): ProgramRevisionIdV1 {
  if (typeof value !== "string" || !REVISION_ID.test(value)) {
    throw new TypeError(
      `${at} must be an exact revision id (mpr1_b3: and 32 hex digits) from read_programs`,
    );
  }
  return value as ProgramRevisionIdV1;
}

/** `read_programs` arguments. */
export function parseProgramReadV1(args: unknown): ProgramToolRequestV1 {
  const query = record(
    record(args, ["query"], [], "read_programs request").query,
    ["kind"],
    ["programId", "revisionId"],
    "query",
  );
  switch (query.kind) {
    case "list":
      record(query, ["kind"], [], "list query");
      return Object.freeze({ kind: "read", query: Object.freeze({ kind: "list" }) });
    case "program":
    case "history":
      record(query, ["kind", "programId"], [], `${query.kind} query`);
      return Object.freeze({
        kind: "read",
        query: Object.freeze({
          kind: query.kind,
          programId: ownProgramId(query.programId),
        }),
      });
    case "source":
      record(query, ["kind", "programId"], ["revisionId"], "source query");
      return Object.freeze({
        kind: "read",
        query: Object.freeze({
          kind: "source",
          programId: ownProgramId(query.programId),
          ...(query.revisionId === undefined
            ? {}
            : { revisionId: ownProgramRevisionIdV1(query.revisionId) }),
        }),
      });
    default:
      throw new TypeError("query.kind must be list, program, history or source");
  }
}

/** `restore_program` arguments. */
export function parseProgramRestoreV1(args: unknown): ProgramToolRequestV1 {
  const row = record(
    args,
    ["programId", "revisionId", "expectedHead"],
    [],
    "restore_program request",
  );
  return Object.freeze({
    kind: "restore",
    programId: ownProgramId(row.programId),
    revisionId: ownProgramRevisionIdV1(row.revisionId),
    expectedHead: ownProgramRevisionIdV1(row.expectedHead, "expectedHead"),
  });
}

/** `save_program` arguments. */
export function parseProgramSaveV1(args: unknown): ProgramSaveRequestV1 {
  const row = record(args, ["programId", "expectedHead"], [], "save_program request");
  return Object.freeze({
    kind: "save",
    programId: ownProgramId(row.programId),
    expectedHead: ownProgramRevisionIdV1(row.expectedHead, "expectedHead"),
  });
}

// ── Result ownership ─────────────────────────────────────────────────────────

function text(value: unknown, at: string): string {
  if (typeof value !== "string") throw new TypeError(`${at} must be text`);
  return value;
}

function nullable<T>(value: unknown, own: (value: unknown) => T): T | null {
  return value === null ? null : own(value);
}

function bool(value: unknown, at: string): boolean {
  if (typeof value !== "boolean") throw new TypeError(`${at} must be a boolean`);
  return value;
}

/** A JSON value copied exactly; anything JSON would drop or change refuses. */
function jsonValue(value: unknown, at: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${at} must be a finite number`);
    return value;
  }
  if (Array.isArray(value)) {
    if (Reflect.ownKeys(value).length !== value.length + 1)
      throw new TypeError(`${at} must be a plain array`);
    return Object.freeze(Array.from(value, (entry, index) => jsonValue(entry, `${at}[${index}]`)));
  }
  if (
    typeof value === "object" &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).every((key) => typeof key === "string")
  ) {
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [key, jsonValue(entry, `${at}.${key}`)]),
      ),
    );
  }
  throw new TypeError(`${at} must be JSON`);
}

function jsonRecord(value: unknown, at: string): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  return jsonValue(value, at) as Readonly<Record<string, unknown>>;
}

/**
 * Own one diagnostic exactly. The code must be registered; its fault and repair
 * are the producer's, carried as sent.
 */
export function ownProgramDiagnosticV1(value: unknown, at = "diagnostic"): ProgramDiagnosticV1 {
  const row = record(value, ["code", "fault", "message", "repair"], [], at);
  const code = text(row.code, `${at}.code`);
  if (!DIAGNOSTIC_CODE.test(code) || registeredDiagnosticContract(code) === undefined) {
    throw new TypeError(`${at}.code ${code} is not a registered diagnostic`);
  }
  if (row.fault !== "user" && row.fault !== "system") throw new TypeError(`${at}.fault is invalid`);
  const repair = record(row.repair, ["id"], ["params"], `${at}.repair`);
  return Object.freeze({
    code,
    fault: row.fault,
    message: text(row.message, `${at}.message`),
    repair: Object.freeze({
      id: text(repair.id, `${at}.repair.id`),
      ...(repair.params === undefined
        ? {}
        : { params: jsonRecord(repair.params, `${at}.repair.params`) }),
    }),
  });
}

function diagnostics(value: unknown, at: string): readonly ProgramDiagnosticV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  return Object.freeze(
    value.map((entry, index) => ownProgramDiagnosticV1(entry, `${at}[${index}]`)),
  );
}

function nonempty(
  value: unknown,
  at: string,
): readonly [ProgramDiagnosticV1, ...ProgramDiagnosticV1[]] {
  const owned = diagnostics(value, at);
  if (owned.length === 0) throw new TypeError(`${at} must name at least one diagnostic`);
  return owned as readonly [ProgramDiagnosticV1, ...ProgramDiagnosticV1[]];
}

function paths(value: unknown, at: string): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== "string" || entry.length === 0)
  ) {
    throw new TypeError(`${at} must list module paths`);
  }
  return Object.freeze([...value] as string[]);
}

function compatibility(value: unknown, at: string): ProgramCompatibilityV1 {
  const row = record(value, ["verdict", "diagnostics"], [], at);
  if (row.verdict !== "qualified" && row.verdict !== "suspended")
    throw new TypeError(`${at}.verdict is invalid`);
  const owned = diagnostics(row.diagnostics, `${at}.diagnostics`);
  if ((row.verdict === "qualified") !== (owned.length === 0)) {
    throw new TypeError(`${at} has diagnostics exactly when suspended`);
  }
  return Object.freeze({ verdict: row.verdict, diagnostics: owned });
}

function generation(value: unknown, at: string): ProgramGenerationV1 {
  const row = record(value, ["reservation", "run"], [], at);
  const reservation = nullable(row.reservation, (entry) => {
    if (entry !== "pending" && entry !== "fulfilled" && entry !== "unfulfilled")
      throw new TypeError(`${at}.reservation is invalid`);
    return entry;
  });
  const run = nullable(row.run, (entry) => {
    const owned = record(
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
      [],
      `${at}.run`,
    );
    if (owned.origin !== "application" && owned.origin !== "helm-repair")
      throw new TypeError(`${at}.run.origin is invalid`);
    if (
      !["running", "settled", "exhausted", "cancelled", "interrupted", "failed"].includes(
        owned.status as string,
      )
    ) {
      throw new TypeError(`${at}.run.status is invalid`);
    }
    if (!Number.isSafeInteger(owned.submissions) || (owned.submissions as number) < 0)
      throw new TypeError(`${at}.run.submissions is invalid`);
    if (!Array.isArray(owned.diagnostics))
      throw new TypeError(`${at}.run.diagnostics must be an array`);
    return Object.freeze({
      origin: owned.origin,
      status: owned.status as NonNullable<ProgramGenerationV1["run"]>["status"],
      submissions: owned.submissions as number,
      startedAt: text(owned.startedAt, `${at}.run.startedAt`),
      settledAt: nullable(owned.settledAt, (entry) => text(entry, `${at}.run.settledAt`)),
      settledRevisionId: nullable(owned.settledRevisionId, (entry) =>
        ownProgramRevisionIdV1(entry, `${at}.run.settledRevisionId`),
      ),
      diagnostics: Object.freeze(
        (owned.diagnostics as unknown[]).map((entry, index) => {
          const diagnostic = record(entry, ["code"], ["reason"], `${at}.run.diagnostics[${index}]`);
          const code = text(diagnostic.code, `${at}.run.diagnostics[${index}].code`);
          if (!DIAGNOSTIC_CODE.test(code) || registeredDiagnosticContract(code) === undefined) {
            throw new TypeError(
              `${at}.run.diagnostics[${index}].code ${code} is not a registered diagnostic`,
            );
          }
          return Object.freeze({
            code,
            ...(diagnostic.reason === undefined
              ? {}
              : { reason: text(diagnostic.reason, `${at}.run.diagnostics[${index}].reason`) }),
          });
        }),
      ),
    });
  });
  return Object.freeze({ reservation, run });
}

const SUMMARY_FIELDS = Object.freeze(["programId", "head", "persistence", "generation"]);

function persistenceOf(value: unknown, at: string): "ephemeral" | "durable" {
  if (value !== "ephemeral" && value !== "durable")
    throw new TypeError(`${at} must be ephemeral or durable`);
  return value;
}

function summary(row: Record<string, unknown>, at: string): ProgramSummaryV1 {
  const unavailable =
    row.generationUnavailable === undefined
      ? undefined
      : ownProgramDiagnosticV1(row.generationUnavailable, `${at}.generationUnavailable`);
  const owned = nullable(row.generation, (entry) => generation(entry, `${at}.generation`));
  if (unavailable !== undefined && owned !== null)
    throw new TypeError(`${at} has generation and generationUnavailable`);
  return Object.freeze({
    programId: ownProgramId(row.programId, `${at}.programId`),
    head: nullable(row.head, (entry) => ownProgramRevisionIdV1(entry, `${at}.head`)),
    persistence: persistenceOf(row.persistence, `${at}.persistence`),
    generation: owned,
    ...(unavailable === undefined ? {} : { generationUnavailable: unavailable }),
  });
}

function status(value: unknown, at: string): ProgramStatusV1 {
  const row = record(value, ["eligibility", "compatibility", "suspension", "diagnostics"], [], at);
  if (
    row.eligibility !== "eligible" &&
    row.eligibility !== "pending" &&
    row.eligibility !== "suspended"
  ) {
    throw new TypeError(`${at}.eligibility is invalid`);
  }
  return Object.freeze({
    eligibility: row.eligibility,
    compatibility: nullable(row.compatibility, (entry) =>
      compatibility(entry, `${at}.compatibility`),
    ),
    suspension: nullable(row.suspension, (entry) => {
      const suspension = record(entry, ["revisionId", "diagnostics"], [], `${at}.suspension`);
      return Object.freeze({
        revisionId: ownProgramRevisionIdV1(suspension.revisionId, `${at}.suspension.revisionId`),
        diagnostics: diagnostics(suspension.diagnostics, `${at}.suspension.diagnostics`),
      });
    }),
    diagnostics: diagnostics(row.diagnostics, `${at}.diagnostics`),
  });
}

function attachmentSummary(value: unknown, at: string): ProgramAttachmentSummaryV1 {
  const row = record(value, ["selectionId", "hooks", "bulkRepair", "diagnostics"], [], at);
  const hooks = record(row.hooks, ["running", "configured", "restartRequired"], [], `${at}.hooks`);
  return Object.freeze({
    selectionId: nullable(row.selectionId, (entry) => text(entry, `${at}.selectionId`)),
    hooks: Object.freeze({
      running: bool(hooks.running, `${at}.hooks.running`),
      configured: nullable(hooks.configured, (entry) => bool(entry, `${at}.hooks.configured`)),
      restartRequired: bool(hooks.restartRequired, `${at}.hooks.restartRequired`),
    }),
    bulkRepair: nullable(row.bulkRepair, (entry) => {
      const bulk = record(entry, ["expectedSelectionId", "programIds"], [], `${at}.bulkRepair`);
      if (!Array.isArray(bulk.programIds))
        throw new TypeError(`${at}.bulkRepair.programIds must be an array`);
      return Object.freeze({
        expectedSelectionId: text(bulk.expectedSelectionId, `${at}.bulkRepair.expectedSelectionId`),
        programIds: Object.freeze(
          bulk.programIds.map((id, index) =>
            ownProgramId(id, `${at}.bulkRepair.programIds[${index}]`),
          ),
        ),
      });
    }),
    diagnostics: diagnostics(row.diagnostics, `${at}.diagnostics`),
  });
}

function attachmentView(value: unknown, at: string): ProgramAttachmentViewV1 {
  const row = record(value, ["selectionId", "declared", "attached", "pages"], [], at);
  return Object.freeze({
    selectionId: nullable(row.selectionId, (entry) => text(entry, `${at}.selectionId`)),
    declared: nullable(row.declared, (entry) => {
      const declared = record(entry, ["revisionId", "contract"], [], `${at}.declared`);
      return Object.freeze({
        revisionId: ownProgramRevisionIdV1(declared.revisionId, `${at}.declared.revisionId`),
        contract: jsonRecord(declared.contract, `${at}.declared.contract`),
      });
    }),
    attached: nullable(row.attached, (entry) => {
      const attached = record(
        entry,
        ["revisionId", "isHead", "state", "expiresAt", "qualifiedAt", "diagnostics", "offer"],
        [],
        `${at}.attached`,
      );
      if (
        attached.state !== "running" &&
        attached.state !== "pending" &&
        attached.state !== "suspended"
      )
        throw new TypeError(`${at}.attached.state is invalid`);
      return Object.freeze({
        revisionId: ownProgramRevisionIdV1(attached.revisionId, `${at}.attached.revisionId`),
        isHead: bool(attached.isHead, `${at}.attached.isHead`),
        state: attached.state,
        expiresAt: nullable(attached.expiresAt, (time) => text(time, `${at}.attached.expiresAt`)),
        qualifiedAt: nullable(
          attached.qualifiedAt,
          (selector) =>
            jsonRecord(
              selector,
              `${at}.attached.qualifiedAt`,
            ) as unknown as ProgramAcceptedSelectorV1,
        ),
        diagnostics: diagnostics(attached.diagnostics, `${at}.attached.diagnostics`),
        offer: nullable(attached.offer, (offer) => {
          const owned = record(
            offer,
            [
              "expectedSelectionId",
              "expectedRevisionId",
              "remedy",
              "headRevisionId",
              "base",
              "changes",
            ],
            [],
            `${at}.attached.offer`,
          );
          if (owned.remedy !== "requalify" && owned.remedy !== "revise")
            throw new TypeError(`${at}.attached.offer.remedy is invalid`);
          if (!Array.isArray(owned.changes))
            throw new TypeError(`${at}.attached.offer.changes must be an array`);
          return Object.freeze({
            expectedSelectionId: text(
              owned.expectedSelectionId,
              `${at}.attached.offer.expectedSelectionId`,
            ),
            expectedRevisionId: ownProgramRevisionIdV1(
              owned.expectedRevisionId,
              `${at}.attached.offer.expectedRevisionId`,
            ),
            remedy: owned.remedy,
            headRevisionId: nullable(owned.headRevisionId, (id) =>
              ownProgramRevisionIdV1(id, `${at}.attached.offer.headRevisionId`),
            ),
            base: jsonRecord(
              owned.base,
              `${at}.attached.offer.base`,
            ) as unknown as ProgramAcceptedSelectorV1 & { readonly rosterId: string },
            changes: Object.freeze(
              owned.changes.map((change, index) =>
                jsonRecord(change, `${at}.attached.offer.changes[${index}]`),
              ),
            ),
          });
        }),
      });
    }),
    pages: (() => {
      const pages = row.pages as { readonly status?: unknown } | null;
      if (pages?.status === "unknown") {
        record(pages, ["status"], [], `${at}.pages`);
        return Object.freeze({ status: "unknown" as const });
      }
      const owned = record(
        pages,
        ["status", "clients", "running", "failing", "draining"],
        [],
        `${at}.pages`,
      );
      const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
      if (
        owned.status !== "reported" ||
        !count(owned.clients) ||
        !count(owned.running) ||
        !count(owned.draining) ||
        !Array.isArray(owned.failing)
      )
        throw new TypeError(`${at}.pages is invalid`);
      return Object.freeze({
        status: "reported" as const,
        clients: owned.clients as number,
        running: owned.running as number,
        failing: Object.freeze(
          owned.failing.map((entry, index) => {
            const failing = record(
              entry,
              ["phase", "cause", "owners", "code"],
              [],
              `${at}.pages.failing[${index}]`,
            );
            if (!Number.isSafeInteger(failing.owners))
              throw new TypeError(`${at}.pages.failing[${index}].owners is invalid`);
            return Object.freeze({
              phase: text(failing.phase, "phase"),
              cause: text(failing.cause, "cause"),
              owners: failing.owners as number,
              code: text(failing.code, "code"),
            });
          }),
        ),
        draining: owned.draining as number,
      });
    })(),
  });
}

function refused(
  value: unknown,
  at: string,
  currentHead: boolean,
): Extract<ProgramHostResultV1, { kind: "refused" }> {
  const hasHead =
    currentHead &&
    value !== null &&
    typeof value === "object" &&
    Object.hasOwn(value, "currentHead");
  const row = record(
    value,
    ["kind", "programId", "diagnostics"],
    hasHead ? ["currentHead"] : [],
    at,
  );
  return Object.freeze({
    kind: "refused" as const,
    programId: ownProgramId(row.programId, `${at}.programId`),
    ...(hasHead
      ? {
          currentHead: nullable(row.currentHead, (entry) =>
            ownProgramRevisionIdV1(entry, `${at}.currentHead`),
          ),
        }
      : {}),
    diagnostics: nonempty(row.diagnostics, `${at}.diagnostics`),
  });
}

/** Own a host save or restore answer. Standard source authoring owns model source edits. */
export function ownProgramSubmitResultV1(value: unknown): ProgramSubmitResultV1 {
  const kind =
    value !== null && typeof value === "object" ? (value as { kind?: unknown }).kind : undefined;
  const at = "program submit result";
  if (kind === "saved") {
    const row = record(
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
      [],
      at,
    );
    return Object.freeze({
      kind,
      programId: ownProgramId(row.programId, `${at}.programId`),
      revisionId: ownProgramRevisionIdV1(row.revisionId, `${at}.revisionId`),
      baseRevisionId: nullable(row.baseRevisionId, (entry) =>
        ownProgramRevisionIdV1(entry, `${at}.baseRevisionId`),
      ),
      head: ownProgramRevisionIdV1(row.head, `${at}.head`),
      isHead: bool(row.isHead, `${at}.isHead`),
      resumed: bool(row.resumed, `${at}.resumed`),
      paths: paths(row.paths, `${at}.paths`),
      compatibility: compatibility(row.compatibility, `${at}.compatibility`),
    });
  }
  if (kind === "refused") return refused(value, at, true);
  if (kind === "unsettled") {
    const row = record(value, ["kind", "programId", "diagnostics"], [], at);
    const owned = nonempty(row.diagnostics, `${at}.diagnostics`);
    if (owned.length !== 1 || owned[0].code !== "KST_PROGRAM_SAVE_UNSETTLED")
      throw new TypeError(`${at} must carry exactly one KST_PROGRAM_SAVE_UNSETTLED`);
    return Object.freeze({
      kind,
      programId: ownProgramId(row.programId, `${at}.programId`),
      diagnostics: owned as readonly [ProgramDiagnosticV1],
    });
  }
  throw new TypeError(`${at}.kind is invalid`);
}

function mountTargets(value: unknown): readonly ProgramMountTargetV1[] {
  if (!Array.isArray(value)) throw new TypeError("mounts must be an array");
  return Object.freeze(
    value.map((entry, index) => {
      const at = `mounts[${index}]`;
      const row = record(entry, ["name", "modulePath", "propsExpression", "programId"], [], at);
      const name = text(row.name, `${at}.name`);
      if (name.length === 0 || UTF8.encode(name).byteLength > 128)
        throw new TypeError(`${at}.name is invalid`);
      return Object.freeze({
        name,
        modulePath: text(row.modulePath, `${at}.modulePath`),
        propsExpression: nullable(row.propsExpression, (entry) =>
          text(entry, `${at}.propsExpression`),
        ),
        programId: nullable(row.programId, ownProgramId),
      });
    }),
  );
}

/** Own a host answer to `read_programs` for `query`. */
export function ownProgramReadResultV1(query: ProgramQueryV1, value: unknown): ProgramReadResultV1 {
  const kind =
    value !== null && typeof value === "object" ? (value as { kind?: unknown }).kind : undefined;
  const at = "program read result";
  if (kind === "refused" && query.kind !== "list") return refused(value, at, false);
  if (kind !== query.kind) throw new TypeError(`${at}.kind does not answer query ${query.kind}`);
  switch (query.kind) {
    case "list": {
      const row = record(value, ["kind", "programs", "unreadable"], ["attachments", "mounts"], at);
      if (!Array.isArray(row.programs)) throw new TypeError(`${at}.programs must be an array`);
      return Object.freeze({
        kind: "list",
        programs: Object.freeze(
          row.programs.map((entry, index) =>
            summary(
              record(entry, SUMMARY_FIELDS, ["generationUnavailable"], `${at}.programs[${index}]`),
              `${at}.programs[${index}]`,
            ),
          ),
        ),
        unreadable: diagnostics(row.unreadable, `${at}.unreadable`),
        ...(row.attachments === undefined
          ? {}
          : { attachments: attachmentSummary(row.attachments, `${at}.attachments`) }),
        ...(row.mounts === undefined ? {} : { mounts: mountTargets(row.mounts) }),
      });
    }
    case "program": {
      const row = record(
        value,
        ["kind", ...SUMMARY_FIELDS, "status", "runningRevisions"],
        ["generationUnavailable", "attachment"],
        at,
      );
      const owned = summary(row, at);
      if (owned.programId !== query.programId) throw new TypeError(`${at} answers another program`);
      if (!Array.isArray(row.runningRevisions))
        throw new TypeError(`${at}.runningRevisions must be an array`);
      const running = row.runningRevisions.map((entry, index) =>
        ownProgramRevisionIdV1(entry, `${at}.runningRevisions[${index}]`),
      );
      if (new Set(running).size !== running.length)
        throw new TypeError(`${at}.runningRevisions repeats a revision`);
      return Object.freeze({
        kind: "program",
        ...owned,
        status: nullable(row.status, (entry) => status(entry, `${at}.status`)),
        runningRevisions: Object.freeze(running),
        ...(row.attachment === undefined
          ? {}
          : { attachment: attachmentView(row.attachment, `${at}.attachment`) }),
      });
    }
    case "history": {
      const row = record(value, ["kind", "programId", "head", "revisions"], [], at);
      if (row.programId !== query.programId) throw new TypeError(`${at} answers another program`);
      if (!Array.isArray(row.revisions) || row.revisions.length === 0)
        throw new TypeError(`${at}.revisions must be nonempty`);
      const revisions = Object.freeze(
        row.revisions.map((entry, index) => {
          const revision = record(
            entry,
            ["revisionId", "baseRevisionId", "paths"],
            [],
            `${at}.revisions[${index}]`,
          );
          return Object.freeze({
            revisionId: ownProgramRevisionIdV1(
              revision.revisionId,
              `${at}.revisions[${index}].revisionId`,
            ),
            baseRevisionId: nullable(revision.baseRevisionId, (base) =>
              ownProgramRevisionIdV1(base, `${at}.revisions[${index}].baseRevisionId`),
            ),
            paths: paths(revision.paths, `${at}.revisions[${index}].paths`),
          });
        }),
      );
      const head = ownProgramRevisionIdV1(row.head, `${at}.head`);
      if (revisions[0]!.revisionId !== head) throw new TypeError(`${at} must start at the head`);
      return Object.freeze({ kind: "history", programId: query.programId, head, revisions });
    }
    case "source": {
      const row = record(value, ["kind", "programId", "revisionId", "isHead", "files"], [], at);
      if (row.programId !== query.programId) throw new TypeError(`${at} answers another program`);
      const revisionId = ownProgramRevisionIdV1(row.revisionId, `${at}.revisionId`);
      if (query.revisionId !== undefined && revisionId !== query.revisionId)
        throw new TypeError(`${at} answers another revision`);
      if (!Array.isArray(row.files) || row.files.length === 0)
        throw new TypeError(`${at}.files must be nonempty`);
      const files = Object.freeze(
        row.files.map((entry: unknown, index) => {
          const file = record(entry, ["path", "source"], [], `${at}.files[${index}]`);
          return Object.freeze({
            path: text(file.path, `${at}.files[${index}].path`),
            source: text(file.source, `${at}.files[${index}].source`),
          });
        }),
      );
      return Object.freeze({
        kind: "source",
        programId: query.programId,
        revisionId,
        isHead: bool(row.isHead, `${at}.isHead`),
        files,
      });
    }
  }
}

export {
  PROGRAM_READ_RESPONSE_SCHEMA_V1,
  PROGRAM_SUBMIT_RESPONSE_SCHEMA_V1,
} from "./program-contract.schemas.js";

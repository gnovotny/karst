/**
 * `attach_program`: place, update, detach and repair attached programs.
 *
 * The project-service port owns every decision through the one attachment succession sequence;
 * this module decodes the model request exactly and re-owns the answer. Refusals are data: a coded
 * diagnostic list with nothing changed, never a thrown transport error.
 */
import { ownProgramId, type ProgramId } from "./program-id.js";
import {
  ownProgramDiagnosticV1,
  ownProgramRevisionIdV1,
  type ProgramDiagnosticV1,
  type ProgramRevisionIdV1,
} from "./program-contract.js";
import { fieldText } from "./prompt-fragment.js";

export const ATTACHED_PROGRAM_TOOL_NAME_V1 = "attach_program" as const;
export const ATTACHED_PROGRAM_ACTIONS_V1 = Object.freeze([
  "attach",
  "update",
  "detach",
  "repair",
  "repair-all",
] as const);
export type AttachedProgramActionV1 = (typeof ATTACHED_PROGRAM_ACTIONS_V1)[number];
export const ATTACHMENT_SELECTION_ID_PATTERN_V1 = "^aes1_b3:[0-9a-f]{32}$" as const;
const SELECTION_ID = new RegExp(ATTACHMENT_SELECTION_ID_PATTERN_V1, "u");

export type AttachmentSelectionIdV1 = `aes1_b3:${string}`;

export type AttachedProgramRequestV1 =
  | {
      readonly action: "attach" | "update";
      readonly programId: ProgramId;
      readonly expectedSelectionId: AttachmentSelectionIdV1;
      /** The head the caller read; omitted takes the current head. */
      readonly expectedRevisionId?: ProgramRevisionIdV1;
      /** Absolute host-clock expiry in epoch milliseconds; null clears it, omitted keeps it. */
      readonly expiresAt?: number | null;
    }
  | {
      readonly action: "detach";
      readonly programId: ProgramId;
      readonly expectedSelectionId: AttachmentSelectionIdV1;
    }
  | {
      readonly action: "repair";
      readonly programId: ProgramId;
      readonly expectedSelectionId: AttachmentSelectionIdV1;
      /** The suspended revision its repair offer names. */
      readonly expectedRevisionId: ProgramRevisionIdV1;
      /** Resume with the program's saved head instead of the suspended revision. */
      readonly revisionId?: ProgramRevisionIdV1;
    }
  | { readonly action: "repair-all"; readonly expectedSelectionId: AttachmentSelectionIdV1 };

export interface AttachedProgramOutcomeRowV1 {
  readonly programId: ProgramId;
  readonly diagnostics: readonly ProgramDiagnosticV1[];
}

export interface AttachedProgramResultV1 {
  readonly action: AttachedProgramActionV1;
  readonly programId: ProgramId | null;
  /**
   * `admitted`: a successor selection now runs. `unchanged`: nothing to do (detaching a program that
   * is not attached). `suspended`: formed before a source edit that breaks it; recorded suspended.
   * `refused`: nothing changed.
   */
  readonly outcome: "admitted" | "unchanged" | "suspended" | "refused";
  /** The host's current selection after the request; null before the opening or with hooks off. */
  readonly selectionId: AttachmentSelectionIdV1 | null;
  readonly diagnostics: readonly ProgramDiagnosticV1[];
  /** `repair-all` only: the programs that resumed, stayed suspended (with their cause) or could not be computed. */
  readonly resumed?: readonly ProgramId[];
  readonly suspended?: readonly AttachedProgramOutcomeRowV1[];
  readonly unavailable?: readonly AttachedProgramOutcomeRowV1[];
}

/** The host capability behind `attach_program`; implemented by project-service. */
export type AttachedProgramPortV1 = (
  request: AttachedProgramRequestV1,
) => Promise<AttachedProgramResultV1>;

const PROGRAM_ID = {
  type: "string",
  pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
  maxLength: 64,
} as const;
const REVISION_ID = { type: "string", pattern: "^mpr1_b3:[0-9a-f]{32}$" } as const;

export const ATTACHED_PROGRAM_INPUT_SCHEMA_V1 = Object.freeze({
  type: "object",
  properties: Object.freeze({
    action: Object.freeze({ enum: [...ATTACHED_PROGRAM_ACTIONS_V1] }),
    programId: Object.freeze({
      ...PROGRAM_ID,
      description: fieldText("attach-program-id"),
    }),
    expectedSelectionId: Object.freeze({
      type: "string",
      pattern: ATTACHMENT_SELECTION_ID_PATTERN_V1,
      description: fieldText("attach-expected-selection"),
    }),
    expectedRevisionId: Object.freeze({
      ...REVISION_ID,
      description: fieldText("attach-expected-revision"),
    }),
    revisionId: Object.freeze({
      ...REVISION_ID,
      description: fieldText("attach-repair-revision"),
    }),
    expiresAt: Object.freeze({
      type: ["string", "null"],
      description: fieldText("attach-expires-at"),
    }),
  }),
  required: Object.freeze(["action", "expectedSelectionId"]),
  additionalProperties: false,
});

function record(
  value: unknown,
  allowed: readonly string[],
  required: readonly string[],
  at: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  const row = value as Record<string, unknown>;
  const unknown = Reflect.ownKeys(row).find(
    (key) => typeof key !== "string" || !allowed.includes(key),
  );
  if (unknown !== undefined) throw new TypeError(`${at} does not take ${String(unknown)}`);
  const missing = required.find((key) => !Object.hasOwn(row, key));
  if (missing !== undefined) throw new TypeError(`${at} requires ${missing}`);
  return row;
}

function selectionId(value: unknown): AttachmentSelectionIdV1 {
  if (typeof value !== "string" || !SELECTION_ID.test(value)) {
    throw new TypeError(
      "expectedSelectionId must be an exact selection id (aes1_b3: and 32 hex digits) from read_programs",
    );
  }
  return value as AttachmentSelectionIdV1;
}

/** An ISO-8601 instant as epoch milliseconds; an unparsable one stays NaN so the host refuses it as `invalid-expiry`. */
function expiry(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new TypeError("expiresAt must be an ISO-8601 time or null");
  return Date.parse(value);
}

/** `attach_program` arguments, exactly per action. */
export function parseAttachedProgramRequestV1(args: unknown): AttachedProgramRequestV1 {
  const action = (args as { readonly action?: unknown } | null)?.action;
  const at = "attach_program request";
  switch (action) {
    case "attach":
    case "update": {
      const row = record(
        args,
        ["action", "programId", "expectedSelectionId", "expectedRevisionId", "expiresAt"],
        ["programId", "expectedSelectionId"],
        at,
      );
      return Object.freeze({
        action,
        programId: ownProgramId(row.programId),
        expectedSelectionId: selectionId(row.expectedSelectionId),
        ...(row.expectedRevisionId === undefined
          ? {}
          : {
              expectedRevisionId: ownProgramRevisionIdV1(
                row.expectedRevisionId,
                "expectedRevisionId",
              ),
            }),
        ...(Object.hasOwn(row, "expiresAt") ? { expiresAt: expiry(row.expiresAt) } : {}),
      });
    }
    case "detach": {
      const row = record(
        args,
        ["action", "programId", "expectedSelectionId"],
        ["programId", "expectedSelectionId"],
        at,
      );
      return Object.freeze({
        action,
        programId: ownProgramId(row.programId),
        expectedSelectionId: selectionId(row.expectedSelectionId),
      });
    }
    case "repair": {
      const row = record(
        args,
        ["action", "programId", "expectedSelectionId", "expectedRevisionId", "revisionId"],
        ["programId", "expectedSelectionId", "expectedRevisionId"],
        at,
      );
      return Object.freeze({
        action,
        programId: ownProgramId(row.programId),
        expectedSelectionId: selectionId(row.expectedSelectionId),
        expectedRevisionId: ownProgramRevisionIdV1(row.expectedRevisionId, "expectedRevisionId"),
        ...(row.revisionId === undefined
          ? {}
          : { revisionId: ownProgramRevisionIdV1(row.revisionId) }),
      });
    }
    case "repair-all": {
      const row = record(args, ["action", "expectedSelectionId"], ["expectedSelectionId"], at);
      return Object.freeze({ action, expectedSelectionId: selectionId(row.expectedSelectionId) });
    }
    default:
      throw new TypeError(
        "attach_program.action must be attach, update, detach, repair or repair-all",
      );
  }
}

function diagnostics(value: unknown, at: string): readonly ProgramDiagnosticV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  return Object.freeze(
    value.map((entry, index) => ownProgramDiagnosticV1(entry, `${at}[${index}]`)),
  );
}

function rows(value: unknown, at: string): readonly AttachedProgramOutcomeRowV1[] {
  if (!Array.isArray(value)) throw new TypeError(`${at} must be an array`);
  return Object.freeze(
    value.map((entry, index) => {
      const row = record(
        entry,
        ["programId", "diagnostics"],
        ["programId", "diagnostics"],
        `${at}[${index}]`,
      );
      return Object.freeze({
        programId: ownProgramId(row.programId),
        diagnostics: diagnostics(row.diagnostics, `${at}[${index}].diagnostics`),
      });
    }),
  );
}

/** Own a host answer to `request`. */
export function ownAttachedProgramResultV1(
  request: AttachedProgramRequestV1,
  value: unknown,
): AttachedProgramResultV1 {
  const at = "attach_program result";
  const bulk = request.action === "repair-all";
  const row = record(
    value,
    [
      "action",
      "programId",
      "outcome",
      "selectionId",
      "diagnostics",
      ...(bulk ? ["resumed", "suspended", "unavailable"] : []),
    ],
    ["action", "programId", "outcome", "selectionId", "diagnostics"],
    at,
  );
  if (row.action !== request.action) throw new TypeError(`${at} answers another action`);
  const programId = "programId" in request ? request.programId : null;
  if (row.programId !== programId) throw new TypeError(`${at} answers another program`);
  if (!["admitted", "unchanged", "suspended", "refused"].includes(row.outcome as string))
    throw new TypeError(`${at}.outcome is invalid`);
  if (row.selectionId !== null) selectionId(row.selectionId);
  const owned = diagnostics(row.diagnostics, `${at}.diagnostics`);
  if (row.outcome === "refused" && owned.length === 0)
    throw new TypeError(`${at} refused without a diagnostic`);
  return Object.freeze({
    action: request.action,
    programId,
    outcome: row.outcome as AttachedProgramResultV1["outcome"],
    selectionId: row.selectionId as AttachmentSelectionIdV1 | null,
    diagnostics: owned,
    ...(row.resumed === undefined
      ? {}
      : {
          resumed: Object.freeze((row.resumed as unknown[]).map((id) => ownProgramId(id))),
        }),
    ...(row.suspended === undefined ? {} : { suspended: rows(row.suspended, `${at}.suspended`) }),
    ...(row.unavailable === undefined
      ? {}
      : { unavailable: rows(row.unavailable, `${at}.unavailable`) }),
  });
}

const DIAGNOSTIC = Object.freeze({
  type: "object",
  properties: Object.freeze({
    code: Object.freeze({ type: "string", pattern: "^KST_[A-Z0-9_]+$" }),
    fault: Object.freeze({ enum: ["user", "system"] }),
    message: Object.freeze({ type: "string" }),
    repair: Object.freeze({
      type: "object",
      properties: Object.freeze({
        id: Object.freeze({ type: "string", minLength: 1 }),
        params: Object.freeze({ type: "object", additionalProperties: true }),
      }),
      required: Object.freeze(["id"]),
      additionalProperties: false,
    }),
  }),
  required: Object.freeze(["code", "fault", "message", "repair"]),
  additionalProperties: false,
});
const OUTCOME_ROWS = Object.freeze({
  type: "array",
  items: Object.freeze({
    type: "object",
    properties: Object.freeze({
      programId: PROGRAM_ID,
      diagnostics: Object.freeze({ type: "array", items: DIAGNOSTIC }),
    }),
    required: Object.freeze(["programId", "diagnostics"]),
    additionalProperties: false,
  }),
});
const GATE_DIAGNOSTIC = Object.freeze({
  type: "object",
  properties: Object.freeze({
    code: Object.freeze({ type: "string", pattern: "^KST_[A-Z0-9_]+$" }),
    fault: Object.freeze({ enum: ["user", "system"] }),
    message: Object.freeze({ type: "string" }),
  }),
  required: Object.freeze(["code", "fault", "message"]),
});

export const ATTACHED_PROGRAM_RESPONSE_SCHEMA_V1 = Object.freeze({
  type: "object",
  anyOf: Object.freeze([
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        revision: Object.freeze({ const: 1 }),
        outcome: Object.freeze({ const: "refused" }),
        diagnostics: Object.freeze({ type: "array", items: GATE_DIAGNOSTIC, minItems: 1 }),
      }),
      required: Object.freeze(["revision", "outcome", "diagnostics"]),
      additionalProperties: false,
    }),
    Object.freeze({
      type: "object",
      properties: Object.freeze({
        revision: Object.freeze({ const: 1 }),
        outcome: Object.freeze({ const: "served" }),
        value: Object.freeze({
          type: "object",
          properties: Object.freeze({
            action: Object.freeze({ enum: [...ATTACHED_PROGRAM_ACTIONS_V1] }),
            programId: Object.freeze({ anyOf: [Object.freeze({ type: "null" }), PROGRAM_ID] }),
            outcome: Object.freeze({ enum: ["admitted", "unchanged", "suspended", "refused"] }),
            selectionId: Object.freeze({
              anyOf: [
                Object.freeze({ type: "null" }),
                Object.freeze({ type: "string", pattern: ATTACHMENT_SELECTION_ID_PATTERN_V1 }),
              ],
            }),
            diagnostics: Object.freeze({ type: "array", items: DIAGNOSTIC }),
            resumed: Object.freeze({ type: "array", items: PROGRAM_ID }),
            suspended: OUTCOME_ROWS,
            unavailable: OUTCOME_ROWS,
          }),
          required: Object.freeze(["action", "programId", "outcome", "selectionId", "diagnostics"]),
          additionalProperties: false,
        }),
      }),
      required: Object.freeze(["revision", "outcome", "value"]),
      additionalProperties: false,
    }),
  ]),
});

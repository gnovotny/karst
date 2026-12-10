import { operationTransportPathOf } from "./program-server-diagnostics.js";
export { operationTransportPathOf } from "./program-server-diagnostics.js";
import { decodeTransportTuple, encodeTransportValue } from "@karst/server-operation";
import { isCanonicalId } from "@karst/crypto";
/**
 * Bearer-only project-service ↔ host control for program server activations.
 * Project-service reaches
 * the host on its loopback port with the local-process manifest's bearer
 * token, as it does for the UI bootstrap and delivery routes. The browser
 * gateway never forwards these paths: it forwards `/_server` operation paths,
 * `/storage` paths and HTTP-entry paths, and never a `/__karst/` path.
 *
 * Every route is `POST`. A route that ran answers 200 with `{ ok: true, … }`
 * or `{ ok: false, error }`. An `error` with `origin: "refusal"` carries the
 * executor's coded refusal (KST_EXECUTION_UNIT_UNDECODABLE, KST_SERVER_SUCCESSOR_BASIS_MISMATCH, KST_PROGRAM_SERVER_BINDING_REFUSED, KST_PROGRAM_ACTIVATION_NOT_STARTED–KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED, KST_PROGRAM_CALL_VALUE_NOT_JSON, KST_SERVER_DEADLINE_EXCEEDED, …);
 * one with `origin: "authored"` is a value authored or application code
 * threw and carries only its `name` and `message`, never code fields, so
 * program code cannot forge a refusal. Transport refusals answer non-200
 * with a closed `reason` token and run nothing.
 *
 * - `activate`: body is a server successor message
 *   (`nf-successor/6`, projection `server`, `binding.server.program`): the record
 *   and the units its `basis` lacks, where `basis` is null or a record the host holds (the one it
 *   activated last, or one a live activation runs); answers `{ ok: true, activation }`. A basis the
 *   host does not hold refuses KST_SERVER_SUCCESSOR_BASIS_MISMATCH `program`, naming the record the host staged last.
 * - `invoke`: body `{ activationId, entryId, encodedArgs }` or
 *   `{ activationId, querySourceId, encodedArgs }`, the ordinary tuple codec, with optional
 *   `userToken` and `userScope`;
 *   answers `{ ok: true, encodedResult }`, the ordinary result codec including unit.
 * - `retire`: body `{ activationId }`; answers `{ ok: true }` once the
 *   activation drained, was disposed and released its source-image hold.
 * - `update`: body is the server successor message of a target revision for
 *   the same activation id and source image,
 *   computed against the record the activation runs (else KST_SERVER_SUCCESSOR_BASIS_MISMATCH `program`,
 *   naming it); answers `{ ok: true, activation }` once the live activation
 *   runs the target in place, with the same activation and instance ids and
 *   the target's `programRevisionId`, `recordId`, `entryIds` and
 *   `querySourceIds`. A refusal (KST_PROGRAM_DISPATCH_REFUSED, KST_PROGRAM_SERVER_UPDATE_REFUSED, KST_PROGRAM_SERVER_INIT_FAILED, KST_SERVER_SUCCESSOR_BASIS_MISMATCH,
 *   admission codes) leaves it running its revision.
 *
 * Arguments and results use the ordinary server-operation codec. The Worker checks
 * arguments before the entry runs and the result the program returned before
 * it is copied; a value JSON cannot represent exactly refuses KST_PROGRAM_CALL_VALUE_NOT_JSON
 * (`argument-not-json` / `result-not-json`) instead of being coerced. A
 * refused result's effects stand.
 */

export const PROGRAM_SERVER_HOST_PREFIX = "/__karst/program-server/";

export const PROGRAM_SERVER_HOST_PATHS_V1 = Object.freeze({
  activate: "/__karst/program-server/activate",
  invoke: "/__karst/program-server/invoke",
  retire: "/__karst/program-server/retire",
  update: "/__karst/program-server/update",
});

/** Every path under the prefix, known or not, is host control. */
export function isProgramServerHostPathname(pathname: string): boolean {
  return pathname.startsWith(PROGRAM_SERVER_HOST_PREFIX);
}

export type ProgramServerJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly ProgramServerJsonValue[]
  | { readonly [key: string]: ProgramServerJsonValue };

export interface ProgramServerHostActivationV1 {
  readonly activationId: string;
  readonly programRevisionId: string;
  readonly programInstanceId: string;
  readonly sourceReleaseImageId: string;
  readonly pinnedReleaseImageId: string;
  readonly binding: "exact" | "unchanged-execution-alias";
  /** The NF record the activation runs. */
  readonly recordId: string;
  readonly entryIds: readonly string[];
  readonly querySourceIds: readonly string[];
}

export type ProgramServerHostInvokeV1 = {
  readonly activationId: string;
  readonly args: readonly unknown[];
  /** Signed end-user token, verified by the host; never a caller-supplied user id. */
  readonly userToken?: string;
  /** The program is `user`-scope. The project service knows its owner; the host does not. */
  readonly userScope?: true;
} & (
  | { readonly entryId: string; readonly querySourceId?: never }
  | { readonly querySourceId: string; readonly entryId?: never }
);

export interface ProgramServerHostRetireV1 {
  readonly activationId: string;
}

/** A refusal or authored throw, as the route answers it. */
export interface ProgramServerHostErrorV1 {
  /** `refusal` only for a failure the host raised; code fields are present only then. */
  readonly origin: "refusal" | "authored";
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly fault?: "user" | "system";
  readonly reason?: string;
  readonly field?: string;
  readonly repair?: {
    readonly id: string;
    readonly params?: { readonly [key: string]: ProgramServerJsonValue };
  };
}

export type ProgramServerHostRefusalV1 = {
  readonly ok: false;
  readonly error: ProgramServerHostErrorV1;
};
export type ProgramServerHostActivateResultV1 =
  | { readonly ok: true; readonly activation: ProgramServerHostActivationV1 }
  | ProgramServerHostRefusalV1;
/** `update` answers the updated activation: same ids, the target's revision and entries. */
export type ProgramServerHostUpdateResultV1 = ProgramServerHostActivateResultV1;
export type ProgramServerHostInvokeResultV1 =
  | { readonly ok: true; readonly value?: unknown }
  | ProgramServerHostRefusalV1;
export type ProgramServerHostRetireResultV1 = { readonly ok: true } | ProgramServerHostRefusalV1;

/** Closed transport refusal tokens (non-200 answers). */
export type ProgramServerHostTransportReason =
  | "program-server-unauthorized"
  | "program-server-route-unknown"
  | "program-server-method-not-allowed"
  | "program-server-request-malformed"
  | "program-server-request-too-large";

/** Diagnostic fields use the same ordinary value codec as operation results. */
function unsupportedTransportPathOf(value: unknown): string | undefined {
  const encoded = encodeTransportValue(value);
  return encoded.ok ? undefined : operationTransportPathOf(encoded.failure.path);
}

function exactKeys(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const own = Object.keys(value).sort();
  const want = [...keys].sort();
  return own.length === want.length && own.every((key, index) => key === want[index])
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** The invoke request, or undefined when it is malformed. */
export function ownProgramServerHostInvokeV1(
  value: unknown,
): ProgramServerHostInvokeV1 | undefined {
  const optional =
    typeof value === "object" && value !== null
      ? ["userToken", "userScope"].filter((key) => Object.hasOwn(value, key))
      : [];
  const row =
    exactKeys(value, ["activationId", "entryId", "encodedArgs", ...optional]) ??
    exactKeys(value, ["activationId", "querySourceId", "encodedArgs", ...optional]);
  if (
    row === undefined ||
    !nonEmpty(row.activationId) ||
    !(nonEmpty(row.entryId) || nonEmpty(row.querySourceId))
  )
    return undefined;
  if (row.querySourceId !== undefined && !isCanonicalId("b3:", row.querySourceId)) return undefined;
  if (
    typeof row.encodedArgs !== "string" ||
    (Object.hasOwn(row, "userToken") && !nonEmpty(row.userToken)) ||
    (Object.hasOwn(row, "userScope") && row.userScope !== true)
  )
    return undefined;
  const decoded = decodeTransportTuple(row.encodedArgs);
  if (!decoded.ok || !Array.isArray(decoded.value)) return undefined;
  return Object.freeze({
    activationId: row.activationId,
    ...(nonEmpty(row.querySourceId)
      ? { querySourceId: row.querySourceId }
      : { entryId: row.entryId as string }),
    args: decoded.value as readonly unknown[],
    ...(row.userToken === undefined ? {} : { userToken: row.userToken as string }),
    ...(row.userScope === undefined ? {} : { userScope: true as const }),
  });
}

/** The retire request, or undefined when it is malformed. */
export function ownProgramServerHostRetireV1(
  value: unknown,
): ProgramServerHostRetireV1 | undefined {
  const row = exactKeys(value, ["activationId"]);
  return row === undefined || !nonEmpty(row.activationId)
    ? undefined
    : Object.freeze({ activationId: row.activationId });
}

/**
 * The answer body for a failure. `refusal` must come from the executor's own
 * classification (`isModuleExecutorRefusal`); for anything else only `name`
 * and `message` cross, and only JSON-exact own coded fields cross for a refusal.
 */
export function programServerHostErrorOf(
  error: unknown,
  refusal: boolean,
): ProgramServerHostErrorV1 {
  if (typeof error !== "object" || error === null) {
    return Object.freeze({ origin: "authored" as const, name: "Error", message: String(error) });
  }
  const source = error as Record<string, unknown>;
  const text = (key: string): string | undefined =>
    typeof source[key] === "string" ? source[key] : undefined;
  if (!refusal) {
    return Object.freeze({
      origin: "authored" as const,
      name: text("name") ?? "Error",
      message: text("message") ?? "",
    });
  }
  const repair = source.repair;
  const repairRow = exactKeys(repair, ["id", "params"]) ?? exactKeys(repair, ["id"]);
  const repairOk =
    repairRow !== undefined &&
    typeof repairRow.id === "string" &&
    (repairRow.params === undefined ||
      (typeof repairRow.params === "object" &&
        repairRow.params !== null &&
        !Array.isArray(repairRow.params))) &&
    unsupportedTransportPathOf(repair) === undefined;
  const fault = source.fault === "user" || source.fault === "system" ? source.fault : undefined;
  return Object.freeze({
    origin: "refusal" as const,
    name: text("name") ?? "Error",
    message: text("message") ?? "",
    ...(text("code") === undefined ? {} : { code: text("code") }),
    ...(fault === undefined ? {} : { fault }),
    ...(text("reason") === undefined ? {} : { reason: text("reason") }),
    ...(text("field") === undefined ? {} : { field: text("field") }),
    ...(repairOk ? { repair: repair as ProgramServerHostErrorV1["repair"] } : {}),
  });
}

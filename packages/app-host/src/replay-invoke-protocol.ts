/**
 * The host control route a replay sends the person's recorded writes through (design
 * replay-fidelity 4.6): the service's replay route posts one journal row's call, and the host runs
 * it with the recorded invocation id, so the rows it writes get their recorded ids. Bearer-only,
 * like the other host control routes: the gateway refuses it to browsers and never forwards the
 * host's bearer, and no tool of the product agent holds it.
 */
export const REPLAY_INVOKE_PATH_V1 = "/__karst/replay/invoke";

/** The most a request body may hold: a recorded call's encoded arguments included. */
export const REPLAY_INVOKE_REQUEST_BYTES_V1 = 1024 * 1024;

/** One recorded journal row's call. */
export interface ReplayInvokeRequestV1 {
  readonly invocationId: string;
  readonly callableId: string;
  readonly version: string;
  /** The row's canonical tuple bytes, unchanged. */
  readonly encodedArgs: string;
}

/**
 * The host's answer (the `value` of its `{ok: true, value}` body): the call's terminal kind as the journal records it (`succeeded`, `rejected`,
 * `failed`, ...) with its diagnostic code when it did not succeed, or `refused` with the code of a
 * refusal before acceptance (nothing ran). No result value crosses.
 */
export type ReplayInvokeResultV1 =
  | { readonly terminalKind: string; readonly code?: string }
  | { readonly refused: string };

const text = (value: unknown): value is string => typeof value === "string" && value !== "";

/** `value` as a request: exactly the four text fields. Throws otherwise. */
export function ownReplayInvokeRequestV1(value: unknown): ReplayInvokeRequestV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("replay invoke request is not an object");
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(",");
  if (
    keys !== "callableId,encodedArgs,invocationId,version" ||
    !text(record.invocationId) ||
    !text(record.callableId) ||
    !text(record.version) ||
    !text(record.encodedArgs)
  )
    throw new TypeError("replay invoke request is invalid");
  return Object.freeze({
    invocationId: record.invocationId,
    callableId: record.callableId,
    version: record.version,
    encodedArgs: record.encodedArgs,
  });
}

/** `value` as an answer, or undefined. */
export function ownReplayInvokeResultV1(value: unknown): ReplayInvokeResultV1 | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(",");
  if (keys === "refused" && text(record.refused)) return { refused: record.refused };
  if (
    (keys === "terminalKind" || keys === "code,terminalKind") &&
    text(record.terminalKind) &&
    (record.code === undefined || text(record.code))
  )
    return record.code === undefined
      ? { terminalKind: record.terminalKind }
      : { terminalKind: record.terminalKind, code: record.code as string };
  return undefined;
}

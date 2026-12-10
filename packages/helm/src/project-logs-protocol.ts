/**
 * `GET /__karst/project/logs[?after=<cursor>]` (`docs/specs/helm.md#browser-routes`): the tail of
 * `.karst/logs/activity.log`, for the Logs tab. Both the service and the Helm channel parse with
 * this module.
 *
 * With no `after` a read answers the last {@link PROJECT_LOGS_MAX_BYTES} bytes of the log; with one,
 * the whole lines after it, bounded the same way. `cursor` is a byte offset into the file and is
 * only ever handed back. `truncated` says the read skipped bytes, so the lines do not join what
 * came before them.
 *
 * A refusal is the gate's flat coded body, with auth enabled: 401 KST_SIGN_IN_REQUIRED signed out,
 * 403 KST_ROLE_REQUIRED below author, 503 KST_ACCOUNT_STORE_UNAVAILABLE on a session store fault, 500 KST_PROJECT_HOST_OPERATION_FAILED when the file
 * cannot be read. The path answers 404 where the service keeps no log (karstbox).
 */
export const PROJECT_LOGS_PATH = "/__karst/project/logs";
export const PROJECT_LOGS_AFTER_PARAM = "after";
export const PROJECT_LOGS_MAX_BYTES = 256 * 1024;

export interface ProjectLogsReadV1 {
  readonly revision: 1;
  readonly lines: readonly string[];
  /** Hand back as `after` to read what follows these lines. */
  readonly cursor: number;
  readonly truncated: boolean;
}

export interface ProjectLogsRefusalV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
}

export function isProjectLogsCursor(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Throws on anything but a read reply. */
export function parseProjectLogsReadV1(value: unknown): ProjectLogsReadV1 {
  const reply = value as Partial<ProjectLogsReadV1> | null;
  if (
    reply === null ||
    typeof reply !== "object" ||
    reply.revision !== 1 ||
    !Array.isArray(reply.lines) ||
    !reply.lines.every((line) => typeof line === "string") ||
    !isProjectLogsCursor(reply.cursor) ||
    typeof reply.truncated !== "boolean"
  )
    throw new TypeError("Invalid project logs reply");
  return { revision: 1, lines: reply.lines, cursor: reply.cursor, truncated: reply.truncated };
}

/** Throws on anything but a coded refusal. */
export function parseProjectLogsRefusalV1(value: unknown): ProjectLogsRefusalV1 {
  const refusal = value as Partial<ProjectLogsRefusalV1> | null;
  if (
    refusal === null ||
    typeof refusal !== "object" ||
    typeof refusal.code !== "string" ||
    !/^KST_[A-Z0-9_]+$/u.test(refusal.code) ||
    (refusal.fault !== "user" && refusal.fault !== "system") ||
    typeof refusal.message !== "string"
  )
    throw new TypeError("Invalid project logs refusal");
  return { code: refusal.code, fault: refusal.fault, message: refusal.message };
}

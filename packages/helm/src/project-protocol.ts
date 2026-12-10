/**
 * `POST /__karst/project/restart` and `POST /__karst/project/reset`
 * (`docs/specs/helm.md#browser-routes`): Helm's Project section asks `karst start` to restart
 * the service, or to reset the project to its starter and start it again, on the same port.
 * Both the service and the Helm channel parse with this module.
 *
 * Request: `{ endRuns }`. While a Pi conversation is starting or mid-turn, a request without
 * `endRuns: true` is refused with KST_AGENT_RUNS_ACTIVE; with it, the service aborts every turn first (D3).
 *
 * Replies: 202 with a `ProjectLifecycleAcceptedV1` once the request is taken; the service closes
 * after the reply is sent, and the page reloads when the restarted service refuses its old client.
 * A request that arrives while another is taken joins it: its reply names the taken `action`.
 * A refusal is a `ProjectLifecycleRefusalV1` with 400 (shape), 413 (bound), 409 (coded: KST_RESTART_CONFIGURATION_INVALID
 * invalid configuration, followed by the configuration's own diagnostic; KST_AGENT_RUNS_ACTIVE runs active;
 * KST_STARTER_RECORD_UNUSABLE no starter record) or 500 (KST_RUNTIME_OPERATION_FAILED). Both paths answer 404 where the service runs
 * without a supervisor that can restart it (karstbox restarts through its page bridge).
 */
export const PROJECT_RESTART_PATH = "/__karst/project/restart";
export const PROJECT_RESET_PATH = "/__karst/project/reset";
export const PROJECT_LIFECYCLE_REQUEST_MAX_BYTES = 1024;

export type ProjectLifecycleActionV1 = "restart" | "reset";

export interface ProjectLifecycleRequestV1 {
  /** End running Pi turns instead of refusing. */
  readonly endRuns: boolean;
}

export interface ProjectLifecycleDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}

export interface ProjectLifecycleAcceptedV1 {
  readonly revision: 1;
  readonly outcome: "accepted";
  /** What the service does next; a request that joined an earlier one names that one's action. */
  readonly action: ProjectLifecycleActionV1;
}

export interface ProjectLifecycleRefusalV1 {
  readonly revision: 1;
  readonly outcome: "refused";
  readonly diagnostics: readonly ProjectLifecycleDiagnosticV1[];
}

export type ProjectLifecycleReplyV1 = ProjectLifecycleAcceptedV1 | ProjectLifecycleRefusalV1;

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Invalid project ${what}`);
  return value as Record<string, unknown>;
}
function exact(
  v: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(v);
  return (
    required.every((key) => Object.hasOwn(v, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}
function string(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function diagnostic(value: unknown): boolean {
  const d = record(value, "diagnostic");
  if (
    !exact(d, ["code", "fault", "message"], ["repair"]) ||
    !string(d.code, 48) ||
    !/^KST_[A-Z0-9_]+$/u.test(d.code) ||
    (d.fault !== "user" && d.fault !== "system") ||
    !string(d.message, 8192)
  )
    return false;
  if (d.repair === undefined) return true;
  const repair = record(d.repair, "repair");
  return (
    exact(repair, ["id", "params"]) &&
    string(repair.id, 128) &&
    repair.params !== null &&
    typeof repair.params === "object" &&
    !Array.isArray(repair.params)
  );
}

/** Owns a request body: exactly `{ endRuns: boolean }`. */
export function parseProjectLifecycleRequestV1(value: unknown): ProjectLifecycleRequestV1 {
  const v = record(value, "lifecycle request");
  if (!exact(v, ["endRuns"]) || typeof v.endRuns !== "boolean")
    throw new TypeError("Invalid project lifecycle request");
  return Object.freeze({ endRuns: v.endRuns });
}

/** Owns a reply: accepted with its action, or a coded refusal. */
export function parseProjectLifecycleReplyV1(value: unknown): ProjectLifecycleReplyV1 {
  const v = record(value, "lifecycle reply");
  if (
    v.revision === 1 &&
    v.outcome === "accepted" &&
    exact(v, ["revision", "outcome", "action"]) &&
    (v.action === "restart" || v.action === "reset")
  ) {
    return Object.freeze({ revision: 1, outcome: "accepted", action: v.action });
  }
  if (
    v.revision === 1 &&
    v.outcome === "refused" &&
    exact(v, ["revision", "outcome", "diagnostics"]) &&
    Array.isArray(v.diagnostics) &&
    v.diagnostics.length > 0 &&
    v.diagnostics.length <= 16 &&
    v.diagnostics.every(diagnostic)
  ) {
    return value as ProjectLifecycleRefusalV1;
  }
  throw new TypeError("Invalid project lifecycle reply");
}

/**
 * `GET /__karst/project/status` (`docs/specs/helm.md#browser-routes`): what a replacement of the
 * project would lose beyond its history, read only when Helm asks (karstbox's replay load, D15).
 * `appDatabase`: an app database of any kind exists (a start creates none until the app has
 * collections or server code); `envKeys`: the entries of the project's environment file;
 * `conversations`: what the stored conversations hold (`ProjectConversationsV1`); `starter`: the
 * title of the starter the project records (its name when the starter has no title), null with none.
 * Replies 200 with a `ProjectStatusV1`; 405 for another method.
 */
export const PROJECT_STATUS_PATH = "/__karst/project/status";

/**
 * The project's conversations: `none` (no session file), `replay` (every one is the served
 * replay's: its prompts and its output only) or `other` (anything the visitor added, a program or
 * application chat, or any session file while no replay is served).
 */
export type ProjectConversationsV1 = "none" | "replay" | "other";

export interface ProjectStatusV1 {
  readonly revision: 3;
  readonly appDatabase: boolean;
  readonly envKeys: number;
  readonly conversations: ProjectConversationsV1;
  readonly starter: string | null;
}

/** Owns a status reply: exactly `{ revision: 3, appDatabase, envKeys, conversations, starter }`. */
export function parseProjectStatusV1(value: unknown): ProjectStatusV1 {
  const v = record(value, "status");
  if (
    !exact(v, ["revision", "appDatabase", "envKeys", "conversations", "starter"]) ||
    v.revision !== 3 ||
    (v.starter !== null && (typeof v.starter !== "string" || v.starter === "")) ||
    typeof v.appDatabase !== "boolean" ||
    !Number.isSafeInteger(v.envKeys) ||
    (v.envKeys as number) < 0 ||
    (v.conversations !== "none" && v.conversations !== "replay" && v.conversations !== "other")
  )
    throw new TypeError("Invalid project status");
  return Object.freeze({
    revision: 3,
    appDatabase: v.appDatabase,
    envKeys: v.envKeys as number,
    conversations: v.conversations,
    starter: v.starter as string | null,
  });
}

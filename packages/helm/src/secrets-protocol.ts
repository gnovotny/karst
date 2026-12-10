/**
 * `POST /__karst/secrets/commands` (`docs/specs/helm.md#browser-routes`): Helm's Secrets section
 * lists the names of the project's environment file (`.env`; on karstbox, a file in browser
 * storage), sets, replaces and deletes values, and lists the names the served server code reads
 * that the file lacks. A status carries the values of `PUBLIC_` names, which client code reads and
 * the app serves in public pages; every other value travels only from the browser to the service.
 * No reply carries such a value or the text of a malformed line. Both the service and the Helm
 * channel parse with this module.
 *
 * A `set` reply says how the save reached the running app (`applied`, {@link SecretsAppliedV1}):
 * the service applies a change to the live app as an edit that changes a `const` is applied. Helm
 * restarts through the Project section's Restart only when `applied` says a restart is required.
 *
 * Replies: 200 with a `SecretsStatusV1` for every accepted command; a refusal is a
 * `SecretsRefusalV1` with 415 (not a POST with a JSON content type), 400 (malformed body,
 * KST_HISTORY_REQUEST_INVALID), 413 (bound), 409 (coded: stale basis KST_ENV_FILE_CHANGED_ON_DISK; a change refused KST_SECRET_CHANGE_INVALID; a malformed
 * line KST_ENV_FILE_LINE_INVALID) or 500 (KST_RUNTIME_OPERATION_FAILED, the read or write failed). The route answers 404 where the
 * service has no Secrets.
 */
export const SECRETS_COMMANDS_PATH = "/__karst/secrets/commands";
/** The longest value, in UTF-16 code units. */
export const SECRET_VALUE_MAX_LENGTH = 8192;
/** At most this many changes in one `set`. */
export const SECRETS_CHANGES_MAX = 32;
/** The largest command body. */
export const SECRETS_COMMAND_MAX_BYTES = 1024 * 1024;
/** At most this many names in a status list. */
export const SECRETS_NAMES_MAX = 4096;
/** A name with this prefix is public: client code reads it, and Helm shows and edits its value. */
export const SECRET_PUBLIC_PREFIX = "PUBLIC_";

/** Whether `name` is public ({@link SECRET_PUBLIC_PREFIX}), so its value may appear in a status. */
export function isPublicSecretName(name: string): boolean {
  return name.startsWith(SECRET_PUBLIC_PREFIX);
}

/** Why a `.env` line is not `NAME=value`, a comment or blank (KST_ENV_FILE_LINE_INVALID). */
export const SECRETS_MALFORMED_REASONS = Object.freeze([
  "no-equals",
  "invalid-name",
  "reserved-name",
  "unterminated-quote",
  "nul-character",
  "invalid-utf8",
  "duplicate-name",
] as const);
export type SecretsMalformedReasonV1 = (typeof SECRETS_MALFORMED_REASONS)[number];

export interface SecretsDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}

export interface SecretsStatusV1 {
  readonly revision: 1;
  readonly outcome: "status";
  /** SHA-256 of the `.env` bytes, lowercase hex (of no bytes when the file is absent): the next `set`'s `basis`. */
  readonly digest: string;
  /** The entry names, in file order. */
  readonly names: readonly string[];
  /** The value of every public name in `names` and of no other, in file order. */
  readonly values: readonly { readonly name: string; readonly value: string }[];
  /** Names the served server code reads as `process.env.NAME` that `names` lacks, sorted. */
  readonly missing: readonly string[];
  /** Lines that are not `NAME=value`, a comment or blank; a restart refuses them, and `set` refuses until they are fixed. */
  readonly malformed: readonly {
    readonly line: number;
    readonly reason: SecretsMalformedReasonV1;
  }[];
  /** On the reply to a `set`: how the save reached the running app. A `status` reply has none. */
  readonly applied?: SecretsAppliedV1;
}

/** The outcomes of {@link SecretsAppliedV1}. */
export const SECRETS_APPLIED_OUTCOMES = Object.freeze([
  "in-place",
  "generation",
  "no-server-code",
  "not-running",
  "restart-required",
  "failed",
] as const);

/**
 * How a saved `set` reached the running app. The file is saved in every case.
 *
 * - `in-place`: the running server code was updated and kept its state.
 * - `generation`: the server code was started afresh in the same app process; server module state
 *   was reset.
 * - `no-server-code`: the app runs no server code; its process has the values for code added later.
 * - `not-running`: no app process runs; the next start reads the file.
 * - `restart-required`: a changed name is read only when a process starts, or is an auth
 *   credential; nothing was applied, and a restart applies it.
 * - `failed`: the apply failed and the app may run on the old values; a restart applies the file.
 *   `code` is the diagnostic code and `reason` its reason token. Neither holds a value or an
 *   error's message, and the outcome has no free-text member.
 */
export type SecretsAppliedV1 =
  | {
      readonly outcome:
        | "in-place"
        | "generation"
        | "no-server-code"
        | "not-running"
        | "restart-required";
    }
  | { readonly outcome: "failed"; readonly code: string; readonly reason: string };

export interface SecretsRefusalV1 {
  readonly revision: 1;
  readonly outcome: "refused";
  readonly diagnostics: readonly SecretsDiagnosticV1[];
}

export type SecretsReplyV1 = SecretsStatusV1 | SecretsRefusalV1;

/** `value` sets or replaces the entry; `remove` deletes its line. */
export type SecretChangeV1 =
  | { readonly name: string; readonly value: string }
  | { readonly name: string; readonly remove: true };

export type SecretsCommandV1 =
  | { readonly kind: "status" }
  | { readonly kind: "set"; readonly basis: string; readonly changes: readonly SecretChangeV1[] };

const DIGEST = /^[0-9a-f]{64}$/u;
/**
 * The `.env` name grammar, with {@link SECRET_NAME_MAX_LENGTH}. The owner is `isProjectEnvName` in
 * `@karst/project-service` (`project-env.ts`), which also refuses reserved names; keep these two
 * the same as its grammar and length, never stricter, or a status reply fails to parse. A name the
 * service refuses is KST_SECRET_CHANGE_INVALID, not a shape error.
 */
export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
export const SECRET_NAME_MAX_LENGTH = 256;

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Invalid secrets ${what}`);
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

/** Owns a command body: exact keys, bounded, a valid basis digest. Names and values are checked by the service. */
export function parseSecretsCommandV1(value: unknown): SecretsCommandV1 {
  const v = record(value, "command");
  if (v.kind === "status" && exact(v, ["kind"])) return Object.freeze({ kind: "status" });
  if (
    v.kind === "set" &&
    exact(v, ["kind", "basis", "changes"]) &&
    string(v.basis, 64) &&
    DIGEST.test(v.basis) &&
    Array.isArray(v.changes) &&
    v.changes.length > 0 &&
    v.changes.length <= SECRETS_CHANGES_MAX
  ) {
    const changes = v.changes.map((member: unknown): SecretChangeV1 => {
      const change = record(member, "change");
      if (!string(change.name, SECRET_NAME_MAX_LENGTH)) throw new TypeError("Invalid secret name");
      if (exact(change, ["name", "remove"]) && change.remove === true)
        return Object.freeze({ name: change.name, remove: true });
      if (
        exact(change, ["name", "value"]) &&
        typeof change.value === "string" &&
        change.value.length <= SECRET_VALUE_MAX_LENGTH
      ) {
        return Object.freeze({ name: change.name, value: change.value });
      }
      throw new TypeError("Invalid secret change");
    });
    return Object.freeze({ kind: "set", basis: v.basis, changes: Object.freeze(changes) });
  }
  throw new TypeError("Invalid secrets command");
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
const names = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length <= SECRETS_NAMES_MAX &&
  value.every((name) => string(name, SECRET_NAME_MAX_LENGTH) && SECRET_NAME.test(name));

/**
 * The status's `values` hold exactly the public names of `names` (each once, in file order), so a
 * value for any other name is refused rather than shown.
 */
function publicValues(value: unknown, entryNames: readonly string[]): boolean {
  if (!Array.isArray(value)) return false;
  const expected = entryNames.filter(isPublicSecretName);
  return (
    value.length === expected.length &&
    value.every((member: unknown, index) => {
      const entry = record(member, "value");
      return (
        exact(entry, ["name", "value"]) &&
        entry.name === expected[index] &&
        typeof entry.value === "string"
      );
    })
  );
}

/** A reason token: lowercase words joined by hyphens, so it cannot carry a message or a value. */
const APPLIED_REASON = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/** Owns {@link SecretsAppliedV1}: exact keys, a known outcome, a coded and bounded failure. */
function applied(value: unknown): boolean {
  const a = record(value, "applied outcome");
  if (a.outcome !== "failed")
    return (
      exact(a, ["outcome"]) && (SECRETS_APPLIED_OUTCOMES as readonly unknown[]).includes(a.outcome)
    );
  return (
    exact(a, ["outcome", "code", "reason"]) &&
    string(a.code, 48) &&
    /^KST_[A-Z0-9_]+$/u.test(a.code) &&
    string(a.reason, 128) &&
    APPLIED_REASON.test(a.reason)
  );
}

/** Owns a reply: a status of names and public values, or a coded refusal. */
export function parseSecretsReplyV1(value: unknown): SecretsReplyV1 {
  const v = record(value, "reply");
  if (
    v.revision === 1 &&
    v.outcome === "refused" &&
    exact(v, ["revision", "outcome", "diagnostics"]) &&
    Array.isArray(v.diagnostics) &&
    v.diagnostics.length > 0 &&
    v.diagnostics.length <= 16 &&
    v.diagnostics.every(diagnostic)
  ) {
    return value as SecretsRefusalV1;
  }
  if (
    v.revision === 1 &&
    v.outcome === "status" &&
    exact(
      v,
      ["revision", "outcome", "digest", "names", "values", "missing", "malformed"],
      ["applied"],
    ) &&
    (v.applied === undefined || applied(v.applied)) &&
    string(v.digest, 64) &&
    DIGEST.test(v.digest) &&
    names(v.names) &&
    publicValues(v.values, v.names as string[]) &&
    names(v.missing) &&
    Array.isArray(v.malformed) &&
    v.malformed.length <= SECRETS_NAMES_MAX &&
    v.malformed.every((member: unknown) => {
      const line = record(member, "malformed line");
      return (
        exact(line, ["line", "reason"]) &&
        Number.isSafeInteger(line.line) &&
        (line.line as number) > 0 &&
        (SECRETS_MALFORMED_REASONS as readonly unknown[]).includes(line.reason)
      );
    })
  ) {
    return value as SecretsStatusV1;
  }
  throw new TypeError("Invalid secrets reply");
}

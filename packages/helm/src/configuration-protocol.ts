/**
 * `POST /__karst/configuration/commands` (`docs/specs/helm.md#browser-routes`): read and edit
 * `karst.config.json`. Every key is startup-bound, so nothing here changes the running service;
 * a row whose file value differs from its running value waits for a restart.
 *
 * The service owns the settings list: rows carry their own options, defaults and labels, and
 * Helm holds no copy of the schema. Both the service and the Helm channel parse with this module.
 *
 * Replies: 200 with a `ConfigurationStatusV1` for every accepted command; a refusal is a
 * `ConfigurationRefusalV1` with 415 (not a POST with a JSON content type), 400 (malformed body,
 * KST_HISTORY_REQUEST_INVALID), 413 (bound), 403 (KST_ROLE_REQUIRED: with auth enabled, a `replace` from a caller below owner that
 * changes the `auth` block), 409 (coded refusal: stale basis KST_CONFIGURATION_CHANGED_ON_DISK; any coded configuration
 * validation or resolution refusal of the result, such as KST_CONFIGURATION_INVALID or KST_UNKNOWN_AGENT_CONFIGURATION; a `set`
 * path that is not an editable row, or a confirmations sub-key while confirmations are off,
 * KST_HISTORY_REQUEST_INVALID; any `set` or `replace` on the browser runtime, KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY) or 500 (KST_RUNTIME_OPERATION_FAILED, the write failed).
 */
export const CONFIGURATION_COMMANDS_PATH = "/__karst/configuration/commands";
/** The largest `karst.config.json` the route reads or writes, in UTF-8 bytes. */
export const CONFIGURATION_TEXT_MAX_BYTES = 64 * 1024;
/** The largest command body: a `replace` carries the whole file, JSON-escaped. */
export const CONFIGURATION_COMMAND_MAX_BYTES = 2 * CONFIGURATION_TEXT_MAX_BYTES + 1024;
/** At most this many changes in one `set`. */
export const CONFIGURATION_CHANGES_MAX = 32;
/**
 * At most this many options in a `choice` or `options` row (and groups in an `options` row), each
 * `description` at most this many UTF-16 code units: the instruction option registry's bounds
 * (`SETTINGS_INSTRUCTION_OPTIONS_MAX`, `@karst/chat/settings-protocol`), since
 * `agent.instructionSet` offers every registered option.
 */
export const CONFIGURATION_OPTIONS_MAX = 32;
export const CONFIGURATION_OPTION_DESCRIPTION_MAX = 1024;

export type ConfigurationJsonValueV1 =
  | null
  | boolean
  | number
  | string
  | readonly ConfigurationJsonValueV1[]
  | { readonly [key: string]: ConfigurationJsonValueV1 };

/** Groups in display order; the locked keys share "Data and source". */
export const CONFIGURATION_SETTING_GROUPS = Object.freeze([
  "Execution",
  "Delivery",
  "Admission",
  "Style",
  "Packages",
  "Authoring",
  "Agent",
  "Data and source",
] as const);
export type ConfigurationSettingGroupV1 = (typeof CONFIGURATION_SETTING_GROUPS)[number];

export interface ConfigurationSettingOptionV1 {
  readonly value: ConfigurationJsonValueV1;
  readonly label: string;
  /** A sentence under the label in the open list (an instruction option's description). */
  readonly description?: string;
  /** An `options` row's option: the id of the pick-one group it belongs to. */
  readonly group?: string;
}

/** A pick-one group of an `options` row: its label, and its empty choice's label and description. */
export interface ConfigurationOptionGroupV1 {
  readonly id: string;
  readonly label: string;
  readonly none: { readonly label: string; readonly description: string };
}

/**
 * One configuration key.
 *
 * - `path`: the dotted key path, also the `set` path. `admission.confirmations` is a toggle with
 *   two sub-toggles, `admission.confirmations.removals` and `admission.confirmations.blastRadius`.
 * - `kind`: `boolean` (Default | On | Off), `choice` (Default | `options`), `list` (an ordered list
 *   of strings the row adds to, edits and removes from; `default` and `running` are arrays of strings,
 *   `written` is the file's value as is, and an emptied list is sent as a `remove`), `options` (a
 *   selection of `options`' string values: each ungrouped one on or off, and per entry of `groups`
 *   one of its options or its empty choice; `default` and `running` are sorted arrays, `written` the
 *   file's array sorted, and an empty selection is sent as a `remove`), or `value` for a locked row
 *   (`editable: false`) that only shows its value; it changes only in the raw editor.
 * - `default`: the key's value when absent, for the running profile; `null` where an absent key has
 *   no value (a required key, or `routing` meaning "no route directory").
 * - `written`: the file's value at the key, or `"absent"`. No valid value of any row is the string
 *   `"absent"`. When the file is not JSON every row is `"absent"` (and `drift` is `invalid`).
 *   Normalised so it compares with `running`: `execution.defaultExecutor` is always the
 *   `{ client, server }` pair (the file may say `"esm"` or `"interpreter"`), and
 *   `admission.confirmations` is its `enabled` boolean (the file may hold the object form).
 * - `running`: the value the running service started with, its default when it started without it.
 * - `common`: present (`true`) on a row Helm shows open; every other row is under Advanced.
 * - `unavailable`: why the key cannot change now on a native host: the profile ignores or refuses
 *   it, or (the confirmations sub-toggles) the file's confirmations are off. Helm disables the row.
 *   The browser runtime sends none: its whole file is read only.
 */
export interface ConfigurationSettingV1 {
  readonly path: string;
  readonly group: ConfigurationSettingGroupV1;
  readonly label: string;
  readonly help: string;
  readonly kind: "boolean" | "choice" | "list" | "options" | "value";
  readonly options?: readonly ConfigurationSettingOptionV1[];
  /** An `options` row's pick-one groups; each option's `group` names one. */
  readonly groups?: readonly ConfigurationOptionGroupV1[];
  readonly default: ConfigurationJsonValueV1;
  readonly written: ConfigurationJsonValueV1;
  readonly running: ConfigurationJsonValueV1;
  readonly editable: boolean;
  readonly common?: true;
  readonly unavailable?: string;
}

export interface ConfigurationDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}

/**
 * `drift` compares the file with the running service's composition (`karst inspect`):
 * `current`, `restart-required`, or `invalid` with the diagnostic a restart would refuse with.
 */
export type ConfigurationDriftV1 =
  | { readonly state: "current" | "restart-required" }
  | { readonly state: "invalid"; readonly diagnostic: ConfigurationDiagnosticV1 };

export interface ConfigurationStatusV1 {
  readonly revision: 1;
  readonly outcome: "status";
  /** SHA-256 of the file bytes, lowercase hex: the `basis` of the next `set` or `replace`. */
  readonly digest: string;
  /** The file as read, byte for byte. */
  readonly text: string;
  readonly drift: ConfigurationDriftV1;
  readonly settings: readonly ConfigurationSettingV1[];
}

export interface ConfigurationRefusalV1 {
  readonly revision: 1;
  readonly outcome: "refused";
  readonly diagnostics: readonly ConfigurationDiagnosticV1[];
}

export type ConfigurationReplyV1 = ConfigurationStatusV1 | ConfigurationRefusalV1;

/** `remove` deletes the key (the "Default" choice), pruning parent objects it leaves empty. */
export type ConfigurationChangeV1 =
  | { readonly path: string; readonly value: ConfigurationJsonValueV1 }
  | { readonly path: string; readonly remove: true };

/**
 * `set` applies control changes to the parsed file; `replace` writes `text` byte for byte (the raw
 * editor). Both refuse when the file's digest is not `basis` (KST_CONFIGURATION_CHANGED_ON_DISK) and write nothing unless
 * the result is a valid configuration for the running profile.
 */
export type ConfigurationCommandV1 =
  | { readonly kind: "status" }
  | {
      readonly kind: "set";
      readonly basis: string;
      readonly changes: readonly ConfigurationChangeV1[];
    }
  | { readonly kind: "replace"; readonly basis: string; readonly text: string };

/**
 * Whether a row waits for a restart: its file value (or default) differs from its running value.
 * Object key order does not matter.
 */
export function configurationSettingRestartPending(setting: ConfigurationSettingV1): boolean {
  return !configurationValuesEqual(
    setting.written === "absent" ? setting.default : setting.written,
    setting.running,
  );
}

export function configurationValuesEqual(
  left: ConfigurationJsonValueV1,
  right: ConfigurationJsonValueV1,
): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((member, index) =>
      configurationValuesEqual(member, right[index] as ConfigurationJsonValueV1),
    );
  }
  const l = left as Readonly<Record<string, ConfigurationJsonValueV1>>;
  const r = right as Readonly<Record<string, ConfigurationJsonValueV1>>;
  const keys = Object.keys(l);
  return (
    keys.length === Object.keys(r).length &&
    keys.every((key) => Object.hasOwn(r, key) && configurationValuesEqual(l[key]!, r[key]!))
  );
}

const PATH = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*){0,3}$/u;
const DIGEST = /^[0-9a-f]{64}$/u;
const encoder = new TextEncoder();

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Invalid configuration ${what}`);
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
function string(value: unknown, max = 2048): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}
function jsonValue(value: unknown, depth = 0): value is ConfigurationJsonValueV1 {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (depth > 8 || typeof value !== "object") return false;
  if (Array.isArray(value))
    return value.length <= 256 && value.every((member) => jsonValue(member, depth + 1));
  const v = value as Record<string, unknown>;
  return (
    Object.keys(v).length <= 64 && Object.values(v).every((member) => jsonValue(member, depth + 1))
  );
}
function textWithinBound(value: unknown): value is string {
  return (
    typeof value === "string" && encoder.encode(value).byteLength <= CONFIGURATION_TEXT_MAX_BYTES
  );
}

/** Owns a command body: exact keys, bounded, a valid basis digest and dotted paths. */
export function parseConfigurationCommandV1(value: unknown): ConfigurationCommandV1 {
  const v = record(value, "command");
  if (v.kind === "status" && exact(v, ["kind"])) return Object.freeze({ kind: "status" });
  if (
    v.kind === "replace" &&
    exact(v, ["kind", "basis", "text"]) &&
    string(v.basis) &&
    DIGEST.test(v.basis) &&
    textWithinBound(v.text)
  ) {
    return Object.freeze({ kind: "replace", basis: v.basis, text: v.text });
  }
  if (
    v.kind === "set" &&
    exact(v, ["kind", "basis", "changes"]) &&
    string(v.basis) &&
    DIGEST.test(v.basis) &&
    Array.isArray(v.changes) &&
    v.changes.length > 0 &&
    v.changes.length <= CONFIGURATION_CHANGES_MAX
  ) {
    const changes = v.changes.map((member: unknown): ConfigurationChangeV1 => {
      const change = record(member, "change");
      if (!string(change.path, 128) || !PATH.test(change.path))
        throw new TypeError("Invalid configuration change path");
      if (exact(change, ["path", "remove"]) && change.remove === true)
        return Object.freeze({ path: change.path, remove: true });
      if (exact(change, ["path", "value"]) && jsonValue(change.value))
        return Object.freeze({ path: change.path, value: change.value });
      throw new TypeError("Invalid configuration change");
    });
    return Object.freeze({ kind: "set", basis: v.basis, changes: Object.freeze(changes) });
  }
  throw new TypeError("Invalid configuration command");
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
    jsonValue(repair.params) &&
    repair.params !== null &&
    typeof repair.params === "object" &&
    !Array.isArray(repair.params)
  );
}

function stringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((member) => typeof member === "string");
}
function setting(value: unknown): boolean {
  const s = record(value, "setting");
  if (
    !exact(
      s,
      ["path", "group", "label", "help", "kind", "default", "written", "running", "editable"],
      ["options", "groups", "common", "unavailable"],
    ) ||
    !string(s.path, 128) ||
    !PATH.test(s.path) ||
    !(CONFIGURATION_SETTING_GROUPS as readonly unknown[]).includes(s.group) ||
    !string(s.label, 256) ||
    !string(s.help, 1024) ||
    (s.kind !== "boolean" &&
      s.kind !== "choice" &&
      s.kind !== "list" &&
      s.kind !== "options" &&
      s.kind !== "value") ||
    !jsonValue(s.default) ||
    !jsonValue(s.written) ||
    !jsonValue(s.running) ||
    typeof s.editable !== "boolean" ||
    (s.common !== undefined && s.common !== true) ||
    (s.unavailable !== undefined && !string(s.unavailable, 512))
  )
    return false;
  const described = (value: unknown): boolean =>
    value === undefined || string(value, CONFIGURATION_OPTION_DESCRIPTION_MAX);
  if (s.kind === "choice") {
    return (
      s.groups === undefined &&
      Array.isArray(s.options) &&
      s.options.length > 0 &&
      s.options.length <= CONFIGURATION_OPTIONS_MAX &&
      s.options.every((member: unknown) => {
        const option = record(member, "option");
        return (
          exact(option, ["value", "label"], ["description"]) &&
          jsonValue(option.value) &&
          string(option.label, 256) &&
          described(option.description)
        );
      })
    );
  }
  if (s.kind === "options") {
    if (
      !Array.isArray(s.groups) ||
      s.groups.length > CONFIGURATION_OPTIONS_MAX ||
      !Array.isArray(s.options) ||
      s.options.length > CONFIGURATION_OPTIONS_MAX ||
      !stringList(s.default) ||
      !stringList(s.running)
    )
      return false;
    const groups = s.groups.map((member: unknown) => {
      const group = record(member, "option group");
      const none = record(group.none, "option group");
      return exact(group, ["id", "label", "none"]) &&
        string(group.id, 128) &&
        string(group.label, 256) &&
        exact(none, ["label", "description"]) &&
        string(none.label, 256) &&
        described(none.description)
        ? group.id
        : null;
    });
    return (
      groups.every((id) => id !== null) &&
      s.options.every((member: unknown) => {
        const option = record(member, "option");
        return (
          exact(option, ["value", "label"], ["description", "group"]) &&
          string(option.value, 128) &&
          string(option.label, 256) &&
          described(option.description) &&
          (option.group === undefined || groups.includes(option.group as string))
        );
      })
    );
  }
  if (s.kind === "list" && !(stringList(s.default) && stringList(s.running))) return false;
  return s.options === undefined && s.groups === undefined;
}

/** Owns a reply: a status with its rows, or a coded refusal. */
export function parseConfigurationReplyV1(value: unknown): ConfigurationReplyV1 {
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
    return value as ConfigurationRefusalV1;
  }
  if (
    v.revision === 1 &&
    v.outcome === "status" &&
    exact(v, ["revision", "outcome", "digest", "text", "drift", "settings"]) &&
    string(v.digest) &&
    DIGEST.test(v.digest) &&
    typeof v.text === "string" &&
    Array.isArray(v.settings) &&
    v.settings.length <= 128 &&
    v.settings.every(setting)
  ) {
    const drift = record(v.drift, "drift");
    if (
      (drift.state === "current" || drift.state === "restart-required") &&
      exact(drift, ["state"])
    )
      return value as ConfigurationStatusV1;
    if (
      drift.state === "invalid" &&
      exact(drift, ["state", "diagnostic"]) &&
      diagnostic(drift.diagnostic)
    ) {
      return value as ConfigurationStatusV1;
    }
  }
  throw new TypeError("Invalid configuration reply");
}

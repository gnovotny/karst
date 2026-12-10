import {
  parseHostExecutorsV1,
  uniformHostExecutorsV1,
  type HostExecutorsV1,
  type ModuleExecutor,
} from "@karst/nf-core";
import type {
  ConfigurationChangeV1,
  ConfigurationJsonValueV1,
  ConfigurationOptionGroupV1,
  ConfigurationSettingGroupV1,
  ConfigurationSettingOptionV1,
  ConfigurationSettingV1,
} from "@karst/helm/configuration-protocol";
import type { InstructionSetRegistry } from "@karst/authoring-surface/agent-protocol-registry";
import { instructionSetTitle, type SettingsInstructionSetsV1 } from "@karst/chat/settings-protocol";
import {
  DEFAULT_KARST_ADMISSION_CONFIRMATIONS,
  DEFAULT_KARST_AGENT_NETWORK,
  DEFAULT_KARST_ENTRY_MODULE,
  DEFAULT_KARST_EXECUTOR,
  DEFAULT_KARST_INTERPRETER_PROFILE,
  DEFAULT_KARST_PARTIAL_COMPONENT_PREVIEWS,
  DEFAULT_KARST_PREVIEWS,
  DEFAULT_KARST_COMMIT,
  DEFAULT_KARST_REMOVED_DATA,
  DEFAULT_KARST_WARM_UP,
  defaultTypeCheckerForRuntime,
  KARST_CONFIGURATION_FILENAME,
  type KarstAdmissionRuntime,
  type KarstConfiguration,
} from "./definition.js";
import { karstConfigurationInvalid, type KarstConfigurationFailureReason } from "./diagnostics.js";
import { HistoryRequestError } from "./project-history-diagnostics.js";

function refuse(path: string, reason: KarstConfigurationFailureReason, detail: string): never {
  throw karstConfigurationInvalid(path, reason, detail);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isModuleExecutor(value: unknown): value is ModuleExecutor {
  return value === "esm" || value === "interpreter";
}

// ---------------------------------------------------------------------------------------------
// Setting rows: one row per configuration key, built from the
// validators in definition.ts so Helm holds no copy of the schema, options or defaults. They live
// outside definition.ts to keep that foundation module's imports and identifiers unchanged.
// ---------------------------------------------------------------------------------------------

type SettingValue = ConfigurationJsonValueV1;

interface SettingRowSpec {
  readonly path: string;
  readonly group: ConfigurationSettingGroupV1;
  readonly label: string;
  readonly help: string;
  readonly kind: "boolean" | "choice" | "list" | "options" | "value";
  readonly options?: (context: SettingRowContext) => readonly ConfigurationSettingOptionV1[];
  /** An `options` row's pick-one groups. */
  readonly groups?: (context: SettingRowContext) => readonly ConfigurationOptionGroupV1[];
  readonly editable: boolean;
  /** Shown open in Helm; every other row is under Advanced. */
  readonly common?: true;
  /** The key's value when absent, for a configuration (the file's, or the startup one) and profile. */
  readonly default: (context: SettingRowContext) => SettingValue;
  /** The validated configuration's own value at the key, not derived behaviour; `undefined` when absent. */
  readonly running: (configuration: KarstConfiguration) => SettingValue | undefined;
  /** The file value normalised to compare with `running`; `undefined` when absent. Default: the raw value. */
  readonly written?: (raw: Readonly<Record<string, unknown>>) => SettingValue | undefined;
  /** Why the row cannot change now on a native host: a profile denial, or a parent the file turns off. */
  readonly unavailable?: (raw: Readonly<Record<string, unknown>>) => string | undefined;
}

type RowExtra = Partial<Pick<SettingRowSpec, "common" | "unavailable" | "written">>;

const COMMON = { common: true } as const;

interface SettingRowContext {
  readonly runtime: KarstAdmissionRuntime;
  /** The registered instruction options: `agent.instructionSet`'s choices. */
  readonly instructionSets: InstructionSetRegistry;
}

function option(
  value: SettingValue,
  label: string,
  description?: string,
): ConfigurationSettingOptionV1 {
  return Object.freeze(
    description === undefined ? { value, label } : { value, label, description },
  );
}

/**
 * Helm's view of the registered instruction options, in registry order, for a project on the
 * selection `projectDefault`: the launch reply's `instructionSets` and the new chat's picker.
 */
export function helmInstructionSets(
  projectDefault: readonly string[],
  registry: InstructionSetRegistry,
): SettingsInstructionSetsV1 {
  return Object.freeze({
    projectDefault: Object.freeze([...projectDefault]),
    options: registry.options,
    groups: registry.groups,
  });
}

function rawAt(raw: Readonly<Record<string, unknown>>, path: string): SettingValue | undefined {
  let value: unknown = raw;
  for (const segment of path.split(".")) {
    if (!isRecord(value) || !Object.hasOwn(value, segment)) return undefined;
    value = value[segment];
  }
  return value as SettingValue;
}

function booleanRow(
  path: string,
  group: ConfigurationSettingGroupV1,
  label: string,
  help: string,
  fallback: boolean,
  running: (configuration: KarstConfiguration) => boolean | undefined,
  extra: RowExtra = {},
): SettingRowSpec {
  return Object.freeze({
    path,
    group,
    label,
    help,
    kind: "boolean",
    editable: true,
    default: () => fallback,
    running,
    ...extra,
  });
}

/** `options` is the fixed list, or derived from the context (the registered instruction sets). */
function choiceRow(
  path: string,
  group: ConfigurationSettingGroupV1,
  label: string,
  help: string,
  options: readonly ConfigurationSettingOptionV1[] | NonNullable<SettingRowSpec["options"]>,
  fallback: SettingRowSpec["default"],
  running: SettingRowSpec["running"],
  extra: RowExtra = {},
): SettingRowSpec {
  let optionsFor: NonNullable<SettingRowSpec["options"]>;
  if (typeof options === "function") optionsFor = options;
  else {
    const fixed = Object.freeze(options);
    optionsFor = () => fixed;
  }
  return Object.freeze({
    path,
    group,
    label,
    help,
    kind: "choice",
    options: optionsFor,
    editable: true,
    default: fallback,
    running,
    ...extra,
  });
}

/**
 * A selection of options, any subset with at most one of each group: `default` is `[]`, and the
 * file's list compares sorted, as the resolved configuration holds it.
 */
function optionsRow(
  path: string,
  group: ConfigurationSettingGroupV1,
  label: string,
  help: string,
  options: NonNullable<SettingRowSpec["options"]>,
  groups: NonNullable<SettingRowSpec["groups"]>,
  running: (configuration: KarstConfiguration) => readonly string[] | undefined,
  extra: RowExtra = {},
): SettingRowSpec {
  return Object.freeze({
    path,
    group,
    label,
    help,
    kind: "options",
    options,
    groups,
    editable: true,
    default: () => [],
    running,
    written: (raw: Readonly<Record<string, unknown>>) => {
      const value = rawAt(raw, path);
      return Array.isArray(value) && value.every((member) => typeof member === "string")
        ? [...(value as string[])].sort()
        : value;
    },
    ...extra,
  });
}

/** An editable ordered list of strings; the whole list is validated by `parseKarstConfiguration` on `set`. */
function listRow(
  path: string,
  group: ConfigurationSettingGroupV1,
  label: string,
  help: string,
  running: (configuration: KarstConfiguration) => readonly string[] | undefined,
  extra: RowExtra = {},
): SettingRowSpec {
  return Object.freeze({
    path,
    group,
    label,
    help,
    kind: "list",
    editable: true,
    default: () => [],
    running,
    ...extra,
  });
}

function lockedRow(
  path: string,
  label: string,
  help: string,
  fallback: SettingValue,
  running: SettingRowSpec["running"],
): SettingRowSpec {
  return Object.freeze({
    path,
    group: "Data and source",
    label,
    help,
    kind: "value",
    editable: false,
    default: () => fallback,
    running,
  });
}

function executorValue(executors: HostExecutorsV1): SettingValue {
  return { client: executors.client, server: executors.server };
}

/** The file's executor as the pair it parses to, so a scalar compares with the validated pair. */
function writtenExecutor(raw: Readonly<Record<string, unknown>>): SettingValue | undefined {
  const value = rawAt(raw, "execution.defaultExecutor");
  if (isModuleExecutor(value)) return executorValue(uniformHostExecutorsV1(value));
  const pair = parseHostExecutorsV1(value);
  return pair === undefined ? value : executorValue(pair);
}

/** `admission.confirmations` as its `enabled` boolean: the object form is always enabled. */
function writtenConfirmations(raw: Readonly<Record<string, unknown>>): SettingValue | undefined {
  const value = rawAt(raw, "admission.confirmations");
  return isRecord(value) && value.enabled === true ? true : value;
}

function confirmationsEnabled(configuration: KarstConfiguration): boolean | undefined {
  const value = configuration.admission?.confirmations;
  return value === undefined ? undefined : value !== false;
}

const CONFIRMATIONS_OFF = "Turn on confirmations first.";

/**
 * A sub-toggle is a key of the object form, which is always enabled: while the file's
 * confirmations are off it is unavailable, so a control never turns confirmations on by itself.
 */
function confirmationSubRow(
  key: "removals" | "blastRadius",
  label: string,
  help: string,
): SettingRowSpec {
  return booleanRow(
    `admission.confirmations.${key}`,
    "Admission",
    label,
    help,
    false,
    (configuration) => {
      const value = configuration.admission?.confirmations;
      return typeof value === "object" ? value[key] : undefined;
    },
    {
      ...COMMON,
      unavailable: (raw) => (writtenConfirmations(raw) === true ? undefined : CONFIRMATIONS_OFF),
    },
  );
}

const NATIVE_NETWORK_RELAY = "Only in the browser.";

const SETTING_ROWS: readonly SettingRowSpec[] = Object.freeze([
  choiceRow(
    "execution.defaultExecutor",
    "Execution",
    "Default executor",
    "How code runs in the browser and on the server.",
    [
      option({ client: "interpreter", server: "interpreter" }, "Interpreter"),
      option({ client: "interpreter", server: "esm" }, "Interpreted client, ES module server"),
      option({ client: "esm", server: "esm" }, "ES modules"),
    ],
    () => executorValue(DEFAULT_KARST_EXECUTOR),
    (configuration) =>
      configuration.execution?.defaultExecutor === undefined
        ? undefined
        : executorValue(configuration.execution.defaultExecutor),
    { written: writtenExecutor },
  ),
  choiceRow(
    "execution.interpreterProfile",
    "Execution",
    "Interpreter profile",
    "Strict allows only injected capabilities.",
    [option("relaxed", "Relaxed"), option("strict", "Strict")],
    () => DEFAULT_KARST_INTERPRETER_PROFILE,
    (configuration) => configuration.execution?.interpreterProfile,
  ),
  booleanRow(
    "execution.previews",
    "Execution",
    "Previews",
    "Show changes in the app before they are saved.",
    DEFAULT_KARST_PREVIEWS,
    (configuration) => configuration.execution?.previews,
    COMMON,
  ),
  booleanRow(
    "execution.partialComponentPreviews",
    "Execution",
    "Partial component previews",
    "Preview components as they are written; needs Previews.",
    DEFAULT_KARST_PARTIAL_COMPONENT_PREVIEWS,
    (configuration) => configuration.execution?.partialComponentPreviews,
  ),
  booleanRow(
    "execution.partialPreviewFence",
    "Execution",
    "Partial preview fence",
    "Block app input during a partial preview.",
    false,
    (configuration) => configuration.execution?.partialPreviewFence,
  ),
  booleanRow(
    "execution.nodeBuiltinImports",
    "Execution",
    "Node built-in imports",
    "Allow node: imports on a native project.",
    false,
    (configuration) => configuration.execution?.nodeBuiltinImports,
  ),
  booleanRow(
    "execution.attachmentHooks",
    "Execution",
    "Attachment hooks",
    "Lets programs attach to the app.",
    false,
    (configuration) => configuration.execution?.attachmentHooks,
  ),
  booleanRow(
    "execution.runtimeTracking",
    "Execution",
    "Runtime tracking",
    "Link rendered elements to their source.",
    true,
    (configuration) => configuration.execution?.runtimeTracking,
  ),
  booleanRow(
    "execution.reactiveJournal",
    "Execution",
    "Reactive journal",
    "Record the in-browser reactive journal.",
    false,
    (configuration) => configuration.execution?.reactiveJournal,
  ),
  booleanRow(
    "delivery.ssr",
    "Delivery",
    "Server rendering",
    "Render pages on the server.",
    false,
    (configuration) => configuration.delivery?.ssr,
    COMMON,
  ),
  booleanRow(
    "delivery.authoredSourceMaps",
    "Delivery",
    "Authored source maps",
    "Map browser code to the authored TypeScript.",
    false,
    (configuration) => configuration.delivery?.authoredSourceMaps,
  ),
  booleanRow(
    "admission.confirmations",
    "Admission",
    "Confirmations",
    "Ask before accepting risky changes.",
    DEFAULT_KARST_ADMISSION_CONFIRMATIONS,
    confirmationsEnabled,
    { ...COMMON, written: writtenConfirmations },
  ),
  confirmationSubRow("removals", "Confirm removals", "Changes that remove authored objects."),
  confirmationSubRow(
    "blastRadius",
    "Confirm large changes",
    "Changes that touch many authored objects.",
  ),
  choiceRow(
    "admission.typeChecker",
    "Admission",
    "Type checker",
    "The checker that gates changes.",
    [option("tsrs", "tsrs"), option("strada", "Strada")],
    ({ runtime }) => defaultTypeCheckerForRuntime(runtime),
    (configuration) => configuration.admission?.typeChecker,
  ),
  booleanRow(
    "admission.effectsAnalysis",
    "Admission",
    "Effects analysis",
    "Off gives every route every capability.",
    true,
    (configuration) => configuration.admission?.effectsAnalysis,
  ),
  booleanRow(
    "style.nfCandidateDiscovery",
    "Style",
    "Karst class discovery",
    "Find Tailwind classes with Karst's scanner.",
    false,
    (configuration) => configuration.style.nfCandidateDiscovery,
  ),
  choiceRow(
    "style.catalogCss",
    "Style",
    "Catalog CSS",
    "Compiled follows project customizations.",
    [option("prebuilt", "Prebuilt"), option("compiled", "Compiled")],
    () => "prebuilt",
    (configuration) => configuration.style.catalogCss,
  ),
  choiceRow(
    "packages.approval",
    "Packages",
    "Package approval",
    "Ask before a change adds a new package.",
    [option("none", "Off"), option("explicit", "Ask")],
    () => "none",
    (configuration) => configuration.packages?.approval,
    COMMON,
  ),
  booleanRow(
    "authoring.autoRepair",
    "Authoring",
    "Auto-repair",
    "Apply safe repairs automatically.",
    false,
    (configuration) => configuration.authoring?.autoRepair,
  ),
  booleanRow(
    "authoring.autoReprint",
    "Authoring",
    "Auto-reprint",
    "Rewrite files in canonical form; implies auto-repair.",
    false,
    (configuration) => configuration.authoring?.autoReprint,
  ),
  booleanRow(
    "authoring.previewImpact",
    "Authoring",
    "Dry-run impact",
    "Compute a dry run's project impact.",
    false,
    (configuration) => configuration.authoring?.previewImpact,
  ),
  choiceRow(
    "authoring.warmUp",
    "Authoring",
    "Warm-up",
    "Run one-time work at open, or on first use.",
    [option("background", "Background"), option("first-use", "First use")],
    () => DEFAULT_KARST_WARM_UP,
    (configuration) => configuration.authoring?.warmUp,
  ),
  optionsRow(
    "agent.instructionSet",
    "Agent",
    "Instructions",
    "What new chats start with.",
    ({ instructionSets }) =>
      instructionSets.options.map(({ id, description, group }) =>
        Object.freeze({
          value: id,
          label: instructionSetTitle(id),
          description,
          ...(group === undefined ? {} : { group }),
        }),
      ),
    ({ instructionSets }) =>
      instructionSets.groups.map(({ id, title, none }) =>
        Object.freeze({
          id,
          label: title,
          none: Object.freeze({ label: none.title, description: none.description }),
        }),
      ),
    (configuration) =>
      configuration.agent.instructionSet === undefined
        ? undefined
        : [...configuration.agent.instructionSet].sort(),
    COMMON,
  ),
  booleanRow(
    "agent.programChatProjectSource",
    "Agent",
    "Program chat source access",
    "Program chats may read and edit project source.",
    true,
    (configuration) => configuration.agent.programChatProjectSource,
  ),
  choiceRow(
    "agent.network",
    "Agent",
    "Agent network",
    "What the agent's tools may reach.",
    [
      option("full", "Full", "Any URL."),
      option("allowlist", "Allowlist", "GET and HEAD to the prefixes below; no web tools."),
    ],
    () => DEFAULT_KARST_AGENT_NETWORK,
    (configuration) => configuration.agent.network,
    COMMON,
  ),
  listRow(
    "agent.networkAllow",
    "Agent",
    "Allowed URL prefixes",
    "For Allowlist; empty allows nothing.",
    (configuration) => configuration.agent.networkAllow,
    COMMON,
  ),
  booleanRow(
    "agent.networkRelay",
    "Agent",
    "Use the network relay",
    "Send the agent's curl through the relay.",
    false,
    (configuration) => configuration.agent.networkRelay,
    { unavailable: () => NATIVE_NETWORK_RELAY },
  ),
  lockedRow(
    "data.database.kind",
    "Database",
    "Changing it moves no data.",
    null,
    (configuration) => configuration.data.database.kind,
  ),
  choiceRow(
    "data.database.removedData",
    "Data and source",
    "Removed data",
    "A removed field or collection's data.",
    [option("retain", "Keep for undo"), option("delete", "Delete after asking")],
    () => DEFAULT_KARST_REMOVED_DATA,
    (configuration) => configuration.data.database.removedData,
    COMMON,
  ),
  choiceRow(
    "data.database.commit",
    "Data and source",
    "Server saves",
    "How a handler's writes save; a directive overrides.",
    [
      option("transaction", "One transaction", "A failure undoes the handler's writes."),
      option("autocommit", "Immediate", "Each write saves as it finishes."),
    ],
    () => DEFAULT_KARST_COMMIT,
    (configuration) => configuration.data.database.commit,
    COMMON,
  ),
  lockedRow(
    "authoring.nativeFilesystem",
    "Folder-sourced project",
    "Changing it moves no source.",
    false,
    (configuration) => configuration.authoring?.nativeFilesystem,
  ),
  lockedRow(
    "agent.protocols",
    "Agent protocols",
    "How the agent edits source.",
    null,
    (configuration) => [...configuration.agent.protocols],
  ),
  lockedRow(
    "entry",
    "Entry module",
    "Its default export is the client entry.",
    DEFAULT_KARST_ENTRY_MODULE,
    (configuration) => configuration.entry,
  ),
  lockedRow("routing", "Routing", "Route directory and page-tree owner.", null, (configuration) =>
    configuration.routing === undefined
      ? undefined
      : { directory: configuration.routing.directory, pages: configuration.routing.pages },
  ),
]);

/** The paths a `set` may change: the editable rows; every other path is locked. */
export const KARST_CONFIGURATION_EDITABLE_PATHS: ReadonlySet<string> = new Set(
  SETTING_ROWS.filter((row) => row.editable).map((row) => row.path),
);

/**
 * One row per configuration key. `raw` is the parsed file, `undefined` when it is not JSON (every
 * row then reads `"absent"`); it need not validate. `running` is the startup configuration.
 * Comparing `written` (or `default` when absent) with `running` finds the rows a restart applies,
 * without knowing the schema: both sides are the validated field, never derived behaviour (such as
 * `previews` gating partial previews, or auto-reprint implying auto-repair).
 */
export function karstConfigurationSettings(input: {
  readonly raw: unknown;
  readonly running: KarstConfiguration;
  readonly runtime: KarstAdmissionRuntime;
  readonly instructionSets: InstructionSetRegistry;
}): readonly ConfigurationSettingV1[] {
  const raw = isRecord(input.raw) ? input.raw : {};
  const context: SettingRowContext = {
    runtime: input.runtime,
    instructionSets: input.instructionSets,
  };
  return Object.freeze(
    SETTING_ROWS.map((row): ConfigurationSettingV1 => {
      const fallback = row.default(context);
      const written = (row.written ?? ((value) => rawAt(value, row.path)))(raw);
      // The browser runtime's whole file is read only (KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY), so no row has its own reason.
      const unavailable = input.runtime === "browser-runtime" ? undefined : row.unavailable?.(raw);
      return Object.freeze({
        path: row.path,
        group: row.group,
        label: row.label,
        help: row.help,
        kind: row.kind,
        ...(row.options === undefined ? {} : { options: row.options(context) }),
        ...(row.groups === undefined ? {} : { groups: row.groups(context) }),
        default: fallback,
        written: written === undefined ? "absent" : written,
        running: row.running(input.running) ?? row.default(context),
        editable: row.editable,
        ...(row.common === true ? { common: true } : {}),
        ...(unavailable === undefined ? {} : { unavailable }),
      });
    }),
  );
}

/**
 * Applies control changes to a copy of the parsed file, keeping its key order; a new key is
 * appended under parents created as needed. `remove` deletes the key and prunes the parent objects
 * it leaves empty (`packages: {}` would not validate). `admission.confirmations.<key>` writes a key
 * of the object form, which is always enabled, so it is refused (KST_HISTORY_REQUEST_INVALID) unless confirmations are
 * on at that point: `true` becomes `{ "enabled": true, <key>: value }`. Setting `confirmations` to
 * `true` keeps an existing object.
 * The caller restricts paths to `KARST_CONFIGURATION_EDITABLE_PATHS` and validates the result.
 */
export function applyKarstConfigurationChanges(
  raw: Readonly<Record<string, unknown>>,
  changes: readonly ConfigurationChangeV1[],
  path = KARST_CONFIGURATION_FILENAME,
): Record<string, unknown> {
  const next = structuredClone(raw) as Record<string, unknown>;
  for (const change of changes) {
    const segments = change.path.split(".");
    const key = segments.pop()!;
    const confirmationKey = change.path.startsWith("admission.confirmations.");
    if ("remove" in change) {
      const chain: Record<string, unknown>[] = [next];
      for (const segment of segments) {
        const child = chain.at(-1)![segment];
        if (!isRecord(child)) break;
        chain.push(child);
      }
      if (chain.length !== segments.length + 1) continue;
      delete chain.at(-1)![key];
      for (
        let index = segments.length;
        index > 0 && Object.keys(chain[index]!).length === 0;
        index -= 1
      ) {
        delete chain[index - 1]![segments[index - 1]!];
      }
      continue;
    }
    if (confirmationKey && writtenConfirmations(next) !== true) {
      throw new HistoryRequestError(
        "request-shape",
        `${change.path} needs admission.confirmations on; turn confirmations on first.`,
        "path",
      );
    }
    let parent = next;
    for (const [index, segment] of segments.entries()) {
      const child = parent[segment];
      if (confirmationKey && index === segments.length - 1 && child === true) {
        parent[segment] = { enabled: true };
      } else if (child === undefined) {
        parent[segment] = {};
      } else if (!isRecord(child)) {
        refuse(
          path,
          "not-object",
          `expected ${segments.slice(0, index + 1).join(".")} to be an object`,
        );
      }
      parent = parent[segment] as Record<string, unknown>;
    }
    if (
      change.path === "admission.confirmations" &&
      change.value === true &&
      isRecord(parent[key]) &&
      (parent[key] as Record<string, unknown>).enabled === true
    ) {
      continue;
    }
    parent[key] = structuredClone(change.value);
  }
  return next;
}

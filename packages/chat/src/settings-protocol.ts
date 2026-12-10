/**
 * Closed settings wire values, none secret but a login answer's value and `add-karst-key`'s key.
 * Settings are project-wide; only `apply` names a conversation, and
 * `GET SETTINGS_PATH?conversationId=<id>` reports that conversation's live child in `running`.
 * Login events are private to the initiating client.
 */
export const SETTINGS_PATH = "/__karst/settings";
/** The launch selection and whether a login is required: one read of Pi's configuration, no snapshot. */
export const SETTINGS_LAUNCH_PATH = "/__karst/settings/launch";
export const SETTINGS_COMMANDS_PATH = "/__karst/settings/commands";
export const SETTINGS_LOGIN_PATH = "/__karst/settings/login";
export const SETTINGS_LOGIN_ANSWER_PATH = "/__karst/settings/login/answer";
/** The largest settings reply, in UTF-8 bytes. The snapshot carries Pi's full model catalogue with per-model thinking levels. */
export const SETTINGS_REPLY_MAX_BYTES = 512 * 1024;
export const SETTINGS_ROUTES = Object.freeze([
  "agent",
  "classifier-then-agent",
  "classifier-only",
] as const);
export type SettingsRouteV1 = (typeof SETTINGS_ROUTES)[number];
const ROUTES: readonly string[] = SETTINGS_ROUTES;
/** The Pi providers that serve the classifier; the credential is the provider's Pi login. */
export const SETTINGS_CLASSIFIER_PROVIDERS = Object.freeze([
  "typesafe",
  "openrouter",
  "vercel-ai-gateway",
  "opencode",
  "cloudflare-workers-ai",
  "karst",
] as const);
export type SettingsClassifierProviderV1 = (typeof SETTINGS_CLASSIFIER_PROVIDERS)[number];
const CLASSIFIER_PROVIDERS: readonly string[] = SETTINGS_CLASSIFIER_PROVIDERS;
/** What auth covers, present on a snapshot only with auth enabled. */
export interface SettingsAuthStatusV1 {
  /** Fixed statements naming no collection: what auth gates and what access rules bind. */
  readonly lines: readonly string[];
  /**
   * The accepted project's collections: the names of those with no `access`, capped, and how many declare it;
   * null when they could not be read. Read from the accepted state when the snapshot is asked for.
   */
  readonly collections: {
    readonly open: readonly string[];
    readonly ruled: number;
  } | null;
  /** How many names `collections.open` leaves out; absent when none. */
  readonly omitted?: number;
}
export interface SettingsSnapshotV1 {
  readonly revision: 1;
  readonly generation: string;
  /** `kinds`: what the provider's models serve: `agent` (Pi's chat models) and `classifier` (a model classifier runs on). */
  readonly providers: readonly {
    readonly id: string;
    readonly label: string;
    readonly methods: readonly ("oauth" | "api-key")[];
    readonly credential: "saved" | "ambient" | "none" | "unknown";
    readonly kinds: readonly ("agent" | "classifier")[];
  }[];
  readonly models: readonly {
    readonly provider: string;
    readonly id: string;
    readonly name: string;
    readonly thinkingLevels: readonly string[];
  }[];
  readonly defaults: {
    readonly provider?: string;
    readonly modelId?: string;
    readonly thinkingLevel?: string;
  };
  readonly effectiveDefaults: {
    readonly provider?: string;
    readonly modelId?: string;
    readonly thinkingLevel?: string;
  };
  /** The resolved Karst launch choice, including its fallback when no project choice is saved. */
  readonly launchSelection: { readonly model: string; readonly reasoning: string };
  readonly projectSelection: { readonly model: string; readonly reasoning: string } | null;
  readonly running: {
    readonly status: "stopped" | "running" | "pending-apply" | "applying" | "repair-required";
    readonly sessionId?: string;
    readonly provider?: string;
    readonly modelId?: string;
    readonly thinkingLevel?: string;
  };
  readonly overrides: {
    readonly defaultModel: boolean;
    readonly thinking: boolean;
  };
  /**
   * The project route. `requested` null is unset, which runs `agent`. A malformed `route.json`
   * reports `unreadable` with `code` KST_CLASSIFIER_SETTINGS_UNREADABLE (the route then shows `agent` and cannot be saved).
   */
  readonly route: {
    readonly settings: "ok" | "unreadable";
    readonly requested: SettingsRouteV1 | null;
    readonly code?: "KST_CLASSIFIER_SETTINGS_UNREADABLE";
  };
  /**
   * The classifier settings and whether Pi has a credential for the provider; never the credential.
   * `model` is the saved model's catalog id; `models` are the supported classifier models Pi's catalog
   * lists, as it names them. A malformed `classifier.json` reports `unreadable` with `code` KST_CLASSIFIER_SETTINGS_UNREADABLE (settings
   * then show the defaults and cannot be saved); `credential` is `unknown` when Pi's credentials
   * cannot be read.
   */
  readonly classifier: {
    readonly settings: "ok" | "unreadable";
    readonly provider: SettingsClassifierProviderV1;
    readonly model: string;
    readonly models: readonly {
      readonly provider: SettingsClassifierProviderV1;
      readonly id: string;
      readonly name: string;
    }[];
    readonly helpers: boolean;
    readonly spellCheck: boolean;
    /** Whether a saved Helm turn asks the answering provider for next-step ideas; saved with no classifier credential. */
    readonly nextSteps: boolean;
    /** Whether a new Helm chat's first message gets a short title from a cheap model. */
    readonly chatTitles: boolean;
    readonly credential: "configured" | "none" | "unknown";
    readonly code?: "KST_CLASSIFIER_SETTINGS_UNREADABLE";
  };
  readonly auth?: SettingsAuthStatusV1;
}

/**
 * The instruction option registry's bounds, which its generator enforces
 * (`scripts/gen-prompt-fragments.mjs`) and Settings' configuration row shares: at most this many
 * options, each description at most this many UTF-16 code units.
 */
export const SETTINGS_INSTRUCTION_OPTIONS_MAX = 32;
export const SETTINGS_INSTRUCTION_SET_DESCRIPTION_MAX = 1024;

/** An instruction option's display name, from its kebab-case id: `probing` is "Probing". */
export function instructionSetTitle(id: string): string {
  const words = id.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One instruction option, as the pickers offer it; `group` names its pick-one group. */
export interface SettingsInstructionOptionV1 {
  readonly id: string;
  readonly description: string;
  readonly group?: string;
}

/** A pick-one group of options: its title and its empty choice's title and description. */
export interface SettingsInstructionGroupV1 {
  readonly id: string;
  readonly title: string;
  readonly none: { readonly title: string; readonly description: string };
}

/** The instruction options a Helm chat can select. */
export interface SettingsInstructionSetsV1 {
  /** The project's selection (`agent.instructionSet`), sorted: a new chat's unless its create names another. */
  readonly projectDefault: readonly string[];
  /** Every option, in registry order (by id). */
  readonly options: readonly SettingsInstructionOptionV1[];
  /** Every group an option names. */
  readonly groups: readonly SettingsInstructionGroupV1[];
}

/**
 * `selection` sorted, as the registry stores and compares it; a string naming why it is not one
 * the registry composes instead: an unknown or repeated option, or two options of one group.
 */
export function canonicalInstructionSelection(
  sets: Pick<SettingsInstructionSetsV1, "options">,
  selection: readonly string[],
): readonly string[] | string {
  const groups = new Map<string, string>();
  for (const [index, id] of selection.entries()) {
    const option = sets.options.find((entry) => entry.id === id);
    if (option === undefined) return `instruction option ${JSON.stringify(id)} is not registered`;
    if (selection.indexOf(id) !== index)
      return `instruction option ${JSON.stringify(id)} is selected twice`;
    if (option.group === undefined) continue;
    const other = groups.get(option.group);
    if (other !== undefined)
      return `instruction options ${JSON.stringify(other)} and ${JSON.stringify(id)} are both in group ${JSON.stringify(option.group)}; select one`;
    groups.set(option.group, id);
  }
  return Object.freeze([...selection].sort());
}

/** Whether two selections hold the same options, in any order. */
export function sameInstructionSelection(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return left.length === right.length && left.every((id) => right.includes(id));
}

/**
 * What a selection reads as: each group's choice (its empty choice's title when none of its
 * options is selected), then each selected ungrouped option, then each selected id `sets` does not
 * list, joined with " · ". `Default` when that is nothing (no group, no option).
 */
export function instructionSelectionTitle(
  sets: Pick<SettingsInstructionSetsV1, "options" | "groups">,
  selection: readonly string[],
): string {
  const parts = [
    ...sets.groups.map((group) => {
      const chosen = selection.find(
        (id) => sets.options.find((option) => option.id === id)?.group === group.id,
      );
      return chosen === undefined ? group.none.title : instructionSetTitle(chosen);
    }),
    ...sets.options
      .filter((option) => option.group === undefined && selection.includes(option.id))
      .map((option) => instructionSetTitle(option.id)),
    // An option the list does not name (withdrawn since it was chosen) shows by its id.
    ...selection
      .filter((id) => !sets.options.some((option) => option.id === id))
      .map(instructionSetTitle),
  ];
  return parts.length === 0 ? "Default" : parts.join(" · ");
}

/** `selection` with option `id` added, or removed when it holds it; sorted. */
export function withOptionToggled(selection: readonly string[], id: string): readonly string[] {
  return (
    selection.includes(id) ? selection.filter((entry) => entry !== id) : [...selection, id]
  ).sort();
}

/** `selection` with group `group`'s choice set to option `id`, or to its empty choice with null; sorted. */
export function withGroupChoice(
  sets: Pick<SettingsInstructionSetsV1, "options">,
  selection: readonly string[],
  group: string,
  id: string | null,
): readonly string[] {
  const kept = selection.filter(
    (entry) => sets.options.find((option) => option.id === entry)?.group !== group,
  );
  return (id === null ? kept : [...kept, id]).sort();
}

export interface SettingsLaunchV1 {
  readonly revision: 1;
  readonly launchSelection: SettingsSnapshotV1["launchSelection"];
  /** Present when no provider has a credential and a model: Helm shows its login step. */
  readonly loginRequired?: true;
  /** The project route, an unset one as its default; null when `route.json` cannot be read. */
  readonly route: SettingsRouteV1 | null;
  /**
   * The saved classifier model (`classifier.json`), as `save-classifier` names it; null while no
   * classifier provider has a credential, or when `classifier.json` cannot be read.
   */
  readonly classifier: {
    readonly provider: SettingsClassifierProviderV1;
    readonly model: string;
  } | null;
  readonly instructionSets: SettingsInstructionSetsV1;
}

/**
 * One saved Karst key as Settings shows it: never the key. `id` names it in `remove-karst-key`;
 * `label` is OpenRouter's; `remaining` is the dollar balance as last read (OpenRouter's
 * `limit_remaining`, possibly stale), null when it could not be read; `refused` when OpenRouter
 * refused the key (401 or 403); `active` marks the key that is the `karst` provider's credential.
 */
export interface SettingsKarstKeyV1 {
  readonly id: string;
  readonly label: string;
  readonly remaining: number | null;
  readonly refused?: true;
  readonly active: boolean;
}
/** The longest Karst key a command carries, in UTF-16 code units. */
export const SETTINGS_KARST_KEY_MAX = 512;
/** The most Karst keys a list holds. */
export const SETTINGS_KARST_KEYS_MAX = 64;

interface CommandBase {
  readonly revision: 1;
  readonly id: string;
  readonly expectedGeneration?: string;
}
export type SettingsCommandV1 = CommandBase &
  /** Applies saved settings to this conversation's live child; other ops update no child. */
  (
    | { readonly op: "apply"; readonly conversationId: string }
    | {
        readonly op: "save-defaults";
        readonly provider?: string;
        readonly modelId?: string;
        readonly thinkingLevel?: string;
      }
    | { readonly op: "logout"; readonly provider: string }
    | {
        readonly op: "start-login";
        readonly provider: string;
        readonly loginType: "oauth" | "api-key";
      }
    | { readonly op: "cancel-login"; readonly attemptId: string }
    /** `route` null clears the project route back to its default. */
    | { readonly op: "save-route"; readonly route: SettingsRouteV1 | null }
    | {
        readonly op: "save-classifier";
        readonly provider: SettingsClassifierProviderV1;
        readonly model: string;
        readonly helpers: boolean;
        readonly spellCheck: boolean;
        readonly nextSteps: boolean;
        readonly chatTitles: boolean;
      }
    /** The saved Karst keys with their balances read now; the result carries them. */
    | { readonly op: "karst-keys" }
    /** Checks the key with OpenRouter and saves it; the result carries the list. Secret: never logged. */
    | { readonly op: "add-karst-key"; readonly key: string }
    | { readonly op: "remove-karst-key"; readonly keyId: string }
  );
export interface SettingsCommandResultV1 {
  readonly revision: 1;
  readonly id: string;
  readonly ok: boolean;
  readonly status:
    | "saved"
    | "applied"
    | "pending-apply"
    | "pending-login"
    | "cancelled"
    | "refused"
    | "unknown";
  readonly generation?: string;
  readonly attemptId?: string;
  /** The Karst key list, after a `karst-keys`, `add-karst-key` or `remove-karst-key` that succeeded. */
  readonly karstKeys?: readonly SettingsKarstKeyV1[];
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly repair?: {
      readonly id: string;
      readonly params?: Readonly<Record<string, string | number | boolean | null>>;
    };
  };
}
/** One choice of a select login prompt: Pi's option id and label. */
export interface SettingsLoginOptionV2 {
  readonly id: string;
  readonly label: string;
}
export type SettingsLoginEventV2 =
  | { readonly revision: 2; readonly attemptId: string; readonly kind: "waiting" }
  | {
      readonly revision: 2;
      readonly attemptId: string;
      readonly kind: "prompt";
      readonly promptId: string;
      readonly promptType: "text" | "secret" | "select" | "manual-code";
      readonly message: string;
      /** A select prompt's choices: the id answers it, the label is Pi's. */
      readonly options?: readonly SettingsLoginOptionV2[];
    }
  | {
      readonly revision: 2;
      readonly attemptId: string;
      readonly kind: "notify";
      readonly message: string;
      readonly url?: string;
      readonly code?: string;
    }
  | {
      readonly revision: 2;
      readonly attemptId: string;
      readonly kind: "done";
      readonly outcome: "saved" | "cancelled" | "failed" | "unknown";
      readonly message?: string;
    };
export interface SettingsLoginAnswerV1 {
  readonly revision: 1;
  readonly attemptId: string;
  readonly promptId: string;
  readonly value?: string;
  readonly cancelled?: true;
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid settings response");
  return value as Record<string, unknown>;
}
function string(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 2048;
}
function text(value: unknown): value is string {
  return typeof value === "string" && value.length <= 4096;
}
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 512 && value.every((member) => string(member));
}
function optionalString(value: unknown): boolean {
  return value === undefined || string(value);
}
function rows(value: unknown, check: (row: Record<string, unknown>) => boolean): boolean {
  return (
    Array.isArray(value) &&
    value.every((member) => {
      try {
        return check(record(member));
      } catch {
        return false;
      }
    })
  );
}
function openCollections(value: unknown): boolean {
  const v = record(value);
  return (
    exact(v, ["open", "ruled"]) &&
    strings(v.open) &&
    typeof v.ruled === "number" &&
    Number.isSafeInteger(v.ruled) &&
    v.ruled >= 0
  );
}
function authStatus(value: unknown): boolean {
  const v = record(value);
  return (
    exact(v, ["lines", "collections", "omitted"]) &&
    (v.omitted === undefined ||
      (typeof v.omitted === "number" && Number.isSafeInteger(v.omitted) && v.omitted > 0)) &&
    Array.isArray(v.lines) &&
    v.lines.length <= 8 &&
    v.lines.every((line) => string(line)) &&
    (v.collections === null || openCollections(v.collections))
  );
}
function instructionText(value: unknown, max: number): value is string {
  return string(value) && value.length <= max;
}
function instructionSets(value: unknown): boolean {
  const v = record(value);
  const { options, groups, projectDefault } = v;
  if (
    !exact(v, ["projectDefault", "options", "groups"]) ||
    !Array.isArray(groups) ||
    groups.length > SETTINGS_INSTRUCTION_OPTIONS_MAX ||
    !rows(groups, (row) => {
      const none = record(row.none);
      return (
        exact(row, ["id", "title", "none"]) &&
        instructionText(row.id, 128) &&
        instructionText(row.title, 256) &&
        exact(none, ["title", "description"]) &&
        instructionText(none.title, 256) &&
        instructionText(none.description, SETTINGS_INSTRUCTION_SET_DESCRIPTION_MAX)
      );
    }) ||
    !Array.isArray(options) ||
    options.length > SETTINGS_INSTRUCTION_OPTIONS_MAX ||
    !rows(
      options,
      (row) =>
        Object.keys(row).every((key) => ["id", "description", "group"].includes(key)) &&
        instructionText(row.id, 128) &&
        instructionText(row.description, SETTINGS_INSTRUCTION_SET_DESCRIPTION_MAX) &&
        (row.group === undefined ||
          groups.some((group) => (group as SettingsInstructionGroupV1).id === row.group)),
    ) ||
    !Array.isArray(projectDefault) ||
    !projectDefault.every((id) => typeof id === "string")
  )
    return false;
  const ids = options.map((row) => (row as SettingsInstructionOptionV1).id);
  const canonical = canonicalInstructionSelection(
    { options: options as SettingsInstructionOptionV1[] },
    projectDefault as string[],
  );
  return (
    new Set(ids).size === ids.length &&
    new Set(groups.map((group) => (group as SettingsInstructionGroupV1).id)).size ===
      groups.length &&
    typeof canonical !== "string" &&
    canonical.every((id, index) => id === projectDefault[index])
  );
}
function only(v: Record<string, unknown>, names: readonly string[]): boolean {
  return Object.keys(v).every((name) => names.includes(name));
}
function exact(v: Record<string, unknown>, names: readonly string[]): boolean {
  return only(v, names);
}
function safeParams(value: unknown): boolean {
  if (value === undefined) return true;
  const v = record(value);
  return (
    Object.keys(v).length <= 16 &&
    Object.keys(v).every(
      (k) =>
        string(k) &&
        (v[k] === null ||
          typeof v[k] === "boolean" ||
          (typeof v[k] === "number" && Number.isFinite(v[k])) ||
          string(v[k])),
    )
  );
}

export function parseSettingsCommandV1(value: unknown): SettingsCommandV1 {
  const v = record(value);
  if (v.revision !== 1 || !string(v.id) || !optionalString(v.expectedGeneration))
    throw new TypeError("Invalid settings command");
  const base = ["revision", "id", "expectedGeneration", "op"];
  switch (v.op) {
    case "apply":
      if (
        only(v, [...base, "conversationId"]) &&
        string(v.conversationId) &&
        v.conversationId.length <= 256
      )
        return value as SettingsCommandV1;
      break;
    case "save-defaults":
      if (
        only(v, [...base, "provider", "modelId", "thinkingLevel"]) &&
        string(v.provider) &&
        string(v.modelId) &&
        optionalString(v.thinkingLevel)
      )
        return value as SettingsCommandV1;
      break;
    case "logout":
      if (only(v, [...base, "provider"]) && string(v.provider)) return value as SettingsCommandV1;
      break;
    case "start-login":
      if (
        only(v, [...base, "provider", "loginType"]) &&
        string(v.provider) &&
        (v.loginType === "oauth" || v.loginType === "api-key")
      )
        return value as SettingsCommandV1;
      break;
    case "cancel-login":
      if (only(v, [...base, "attemptId"]) && string(v.attemptId)) return value as SettingsCommandV1;
      break;
    case "save-route":
      if (
        only(v, [...base, "route"]) &&
        (v.route === null || (typeof v.route === "string" && ROUTES.includes(v.route)))
      )
        return value as SettingsCommandV1;
      break;
    case "save-classifier":
      if (
        only(v, [
          ...base,
          "provider",
          "model",
          "helpers",
          "spellCheck",
          "nextSteps",
          "chatTitles",
        ]) &&
        typeof v.provider === "string" &&
        CLASSIFIER_PROVIDERS.includes(v.provider) &&
        string(v.model) &&
        typeof v.helpers === "boolean" &&
        typeof v.spellCheck === "boolean" &&
        typeof v.nextSteps === "boolean" &&
        typeof v.chatTitles === "boolean"
      )
        return value as SettingsCommandV1;
      break;
    case "karst-keys":
      if (only(v, base)) return value as SettingsCommandV1;
      break;
    case "add-karst-key":
      if (
        only(v, [...base, "key"]) &&
        typeof v.key === "string" &&
        v.key.length > 0 &&
        v.key.length <= SETTINGS_KARST_KEY_MAX
      )
        return value as SettingsCommandV1;
      break;
    case "remove-karst-key":
      if (only(v, [...base, "keyId"]) && string(v.keyId) && v.keyId.length <= 64)
        return value as SettingsCommandV1;
      break;
  }
  throw new TypeError("Invalid settings command");
}

export function parseSettingsLoginAnswerV1(value: unknown): SettingsLoginAnswerV1 {
  const v = record(value);
  if (
    v.revision !== 1 ||
    !string(v.attemptId) ||
    !string(v.promptId) ||
    !only(v, ["revision", "attemptId", "promptId", "value", "cancelled"]) ||
    (v.cancelled === true
      ? v.value !== undefined
      : typeof v.value !== "string" || v.value.length > 16384 || v.cancelled !== undefined)
  ) {
    throw new TypeError("Invalid login answer");
  }
  return value as SettingsLoginAnswerV1;
}

export function parseSettingsSnapshotV1(value: unknown): SettingsSnapshotV1 {
  const v = record(value),
    defaults = record(v.defaults),
    effectiveDefaults = record(v.effectiveDefaults),
    running = record(v.running),
    overrides = record(v.overrides);
  const route = record(v.route),
    classifier = record(v.classifier);
  const launch = record(v.launchSelection);
  const selection = v.projectSelection === null ? null : record(v.projectSelection);
  if (
    !exact(v, [
      "revision",
      "generation",
      "providers",
      "models",
      "defaults",
      "effectiveDefaults",
      "launchSelection",
      "projectSelection",
      "running",
      "overrides",
      "route",
      "classifier",
      "auth",
    ]) ||
    (v.auth !== undefined && !authStatus(v.auth)) ||
    v.revision !== 1 ||
    !string(v.generation) ||
    !rows(
      v.providers,
      (p) =>
        exact(p, ["id", "label", "methods", "credential", "kinds"]) &&
        string(p.id) &&
        string(p.label) &&
        Array.isArray(p.methods) &&
        p.methods.length <= 2 &&
        p.methods.every((m) => m === "oauth" || m === "api-key") &&
        ["saved", "ambient", "none", "unknown"].includes(String(p.credential)) &&
        Array.isArray(p.kinds) &&
        p.kinds.every((kind) => kind === "agent" || kind === "classifier") &&
        new Set(p.kinds).size === p.kinds.length,
    ) ||
    (v.providers as unknown[]).length > 128 ||
    !rows(
      v.models,
      (m) =>
        exact(m, ["provider", "id", "name", "thinkingLevels"]) &&
        string(m.provider) &&
        string(m.id) &&
        text(m.name) &&
        strings(m.thinkingLevels) &&
        m.thinkingLevels.length > 0 &&
        m.thinkingLevels.length <= 7 &&
        m.thinkingLevels.every((level) =>
          ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(level),
        ),
    ) ||
    (v.models as unknown[]).length > 4096 ||
    !exact(defaults, ["provider", "modelId", "thinkingLevel"]) ||
    !optionalString(defaults.provider) ||
    !optionalString(defaults.modelId) ||
    !optionalString(defaults.thinkingLevel) ||
    !exact(effectiveDefaults, ["provider", "modelId", "thinkingLevel"]) ||
    !optionalString(effectiveDefaults.provider) ||
    !optionalString(effectiveDefaults.modelId) ||
    !optionalString(effectiveDefaults.thinkingLevel) ||
    !exact(launch, ["model", "reasoning"]) ||
    !string(launch.model) ||
    !string(launch.reasoning) ||
    (selection !== null &&
      (!exact(selection, ["model", "reasoning"]) ||
        !string(selection.model) ||
        !string(selection.reasoning))) ||
    !exact(running, ["status", "sessionId", "provider", "modelId", "thinkingLevel"]) ||
    !["stopped", "running", "pending-apply", "applying", "repair-required"].includes(
      String(running.status),
    ) ||
    !optionalString(running.sessionId) ||
    !optionalString(running.provider) ||
    !optionalString(running.modelId) ||
    !optionalString(running.thinkingLevel) ||
    !exact(overrides, ["defaultModel", "thinking"]) ||
    typeof overrides.defaultModel !== "boolean" ||
    typeof overrides.thinking !== "boolean" ||
    !exact(route, ["settings", "requested", "code"]) ||
    (route.settings !== "ok" && route.settings !== "unreadable") ||
    (route.code !== undefined && route.code !== "KST_CLASSIFIER_SETTINGS_UNREADABLE") ||
    (route.settings === "unreadable") !== (route.code !== undefined) ||
    !(
      route.requested === null ||
      (typeof route.requested === "string" && ROUTES.includes(route.requested))
    ) ||
    !exact(classifier, [
      "settings",
      "provider",
      "model",
      "models",
      "helpers",
      "spellCheck",
      "nextSteps",
      "chatTitles",
      "credential",
      "code",
    ]) ||
    !string(classifier.model) ||
    !rows(
      classifier.models,
      (m) =>
        exact(m, ["provider", "id", "name"]) &&
        typeof m.provider === "string" &&
        CLASSIFIER_PROVIDERS.includes(m.provider) &&
        string(m.id) &&
        text(m.name),
    ) ||
    (classifier.models as unknown[]).length > 64 ||
    (classifier.settings !== "ok" && classifier.settings !== "unreadable") ||
    (classifier.code !== undefined && classifier.code !== "KST_CLASSIFIER_SETTINGS_UNREADABLE") ||
    (classifier.settings === "unreadable") !== (classifier.code !== undefined) ||
    typeof classifier.provider !== "string" ||
    !CLASSIFIER_PROVIDERS.includes(classifier.provider) ||
    typeof classifier.helpers !== "boolean" ||
    typeof classifier.spellCheck !== "boolean" ||
    typeof classifier.nextSteps !== "boolean" ||
    typeof classifier.chatTitles !== "boolean" ||
    (classifier.credential !== "configured" &&
      classifier.credential !== "none" &&
      classifier.credential !== "unknown")
  ) {
    throw new TypeError("Invalid settings snapshot");
  }
  return value as SettingsSnapshotV1;
}

export function parseSettingsLaunchV1(value: unknown): SettingsLaunchV1 {
  const v = record(value),
    launch = record(v.launchSelection),
    classifier = v.classifier === null ? null : record(v.classifier);
  if (
    !exact(v, [
      "revision",
      "launchSelection",
      "loginRequired",
      "route",
      "classifier",
      "instructionSets",
    ]) ||
    v.revision !== 1 ||
    !(v.loginRequired === undefined || v.loginRequired === true) ||
    !exact(launch, ["model", "reasoning"]) ||
    !string(launch.model) ||
    !string(launch.reasoning) ||
    !(v.route === null || (typeof v.route === "string" && ROUTES.includes(v.route))) ||
    !(
      classifier === null ||
      (exact(classifier, ["provider", "model"]) &&
        typeof classifier.provider === "string" &&
        CLASSIFIER_PROVIDERS.includes(classifier.provider) &&
        string(classifier.model))
    ) ||
    !instructionSets(v.instructionSets)
  ) {
    throw new TypeError("Invalid settings launch selection");
  }
  return value as SettingsLaunchV1;
}

function karstKeys(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= SETTINGS_KARST_KEYS_MAX &&
    rows(
      value,
      (row) =>
        exact(row, ["id", "label", "remaining", "refused", "active"]) &&
        (row.refused === undefined || row.refused === true) &&
        string(row.id) &&
        row.id.length <= 64 &&
        text(row.label) &&
        (row.remaining === null ||
          (typeof row.remaining === "number" && Number.isFinite(row.remaining))) &&
        typeof row.active === "boolean",
    )
  );
}

export function parseSettingsCommandResultV1(value: unknown, id: string): SettingsCommandResultV1 {
  const v = record(value);
  if (
    !exact(v, [
      "revision",
      "id",
      "ok",
      "status",
      "generation",
      "attemptId",
      "karstKeys",
      "error",
    ]) ||
    (v.karstKeys !== undefined && !karstKeys(v.karstKeys)) ||
    v.revision !== 1 ||
    v.id !== id ||
    typeof v.ok !== "boolean" ||
    ![
      "saved",
      "applied",
      "pending-apply",
      "pending-login",
      "cancelled",
      "refused",
      "unknown",
    ].includes(String(v.status)) ||
    (v.ok && (v.status === "refused" || v.status === "unknown" || v.error !== undefined)) ||
    (!v.ok && ((v.status !== "refused" && v.status !== "unknown") || v.error === undefined)) ||
    !optionalString(v.generation) ||
    !optionalString(v.attemptId) ||
    (v.error !== undefined &&
      (() => {
        const e = record(v.error);
        if (!exact(e, ["code", "message", "repair"]) || !string(e.code) || !text(e.message))
          return true;
        if (e.repair === undefined) return false;
        const repair = record(e.repair);
        return !exact(repair, ["id", "params"]) || !string(repair.id) || !safeParams(repair.params);
      })())
  ) {
    throw new TypeError("Invalid settings command result");
  }
  return value as SettingsCommandResultV1;
}

function loginOptions(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= 64 &&
    value.every((member) => {
      const option = record(member);
      return exact(option, ["id", "label"]) && string(option.id) && text(option.label);
    })
  );
}

export function parseSettingsLoginEventV2(value: unknown, attemptId: string): SettingsLoginEventV2 {
  const v = record(value);
  if (v.revision !== 2 || v.attemptId !== attemptId) throw new TypeError("Invalid login event");
  if (v.kind === "waiting" && exact(v, ["revision", "attemptId", "kind"]))
    return value as SettingsLoginEventV2;
  if (
    v.kind === "prompt" &&
    exact(v, ["revision", "attemptId", "kind", "promptId", "promptType", "message", "options"]) &&
    string(v.promptId) &&
    ["text", "secret", "select", "manual-code"].includes(String(v.promptType)) &&
    text(v.message) &&
    (v.promptType === "select" ? loginOptions(v.options) : v.options === undefined)
  )
    return value as SettingsLoginEventV2;
  if (
    v.kind === "notify" &&
    exact(v, ["revision", "attemptId", "kind", "message", "url", "code"]) &&
    text(v.message) &&
    optionalString(v.url) &&
    optionalString(v.code)
  )
    return value as SettingsLoginEventV2;
  if (
    v.kind === "done" &&
    exact(v, ["revision", "attemptId", "kind", "outcome", "message"]) &&
    ["saved", "cancelled", "failed", "unknown"].includes(String(v.outcome)) &&
    (v.message === undefined || text(v.message))
  )
    return value as SettingsLoginEventV2;
  throw new TypeError("Invalid login event");
}

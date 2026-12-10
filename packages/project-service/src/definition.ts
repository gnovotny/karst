import {
  admittedHostExecutorsV1,
  isCanonicalProjectDirectoryPath,
  isCanonicalProjectModulePath,
  PLATFORM_ROLE_NAMES_V1,
  uniformHostExecutorsV1,
  type AdmissionConfigurationV1,
  type HostExecutorsV1,
  type InterpreterProfile,
  type ModuleExecutor,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import { karstConfigurationInvalid, type KarstConfigurationFailureReason } from "./diagnostics.js";

export const KARST_CONFIGURATION_FILENAME = "karst.config.json";
/** The entry module when `karst.config.json` names none. */
export const DEFAULT_KARST_ENTRY_MODULE = "src/app.tsx";

/** What a shape transition does with the storage of a removed field or entity. */
const KARST_REMOVED_DATA_MODES = Object.freeze(["retain", "delete"] as const);
export type KarstRemovedDataMode = (typeof KARST_REMOVED_DATA_MODES)[number];
export const DEFAULT_KARST_REMOVED_DATA: KarstRemovedDataMode = "retain";
export const DEFAULT_KARST_EXECUTOR: HostExecutorsV1 = admittedHostExecutorsV1(
  "interpreter",
  "interpreter",
)!;
export const DEFAULT_KARST_INTERPRETER_PROFILE: InterpreterProfile = "relaxed";
export const DEFAULT_KARST_PREVIEWS = true;
export const DEFAULT_KARST_PARTIAL_COMPONENT_PREVIEWS = true;

export const DEFAULT_KARST_ADMISSION_CONFIRMATIONS = false;
/** The installed type checker whose verdict gates admission. */
export const KARST_TYPE_CHECKERS = Object.freeze(["strada", "tsrs"] as const);
export type KarstTypeChecker = (typeof KARST_TYPE_CHECKERS)[number];
export type KarstAdmissionConfirmations =
  | boolean
  | Readonly<{
      readonly enabled: true;
      readonly removals?: boolean;
      readonly blastRadius?: boolean;
    }>;

export interface KarstConfiguration {
  readonly execution?: {
    /**
     * The executor of each host. The file accepts `"esm"`, `"interpreter"` (both hosts) or an
     * exact `{ client, server }`; parsing normalizes to the pair.
     */
    readonly defaultExecutor?: HostExecutorsV1;
    readonly interpreterProfile?: InterpreterProfile;
    readonly previews?: boolean;
    /** Startup-bound unfinished-component previews; `previews` remains the master switch. */
    readonly partialComponentPreviews?: boolean;
    /**
     * Admit authored `node:` imports on a native project; default
     * false. The browser-runtime profile denies them whatever this says.
     */
    readonly nodeBuiltinImports?: boolean;
    /**
     * Compile dormant attachment hooks; default false. Startup-bound: a
     * change takes effect through startup successor admission.
     */
    readonly attachmentHooks?: boolean;
    /**
     * Observe rendered authored occurrences (runtime tracking); default true. Startup-bound,
     * like `attachmentHooks`, and independent of it.
     */
    readonly runtimeTracking?: boolean;
    /**
     * Record the in-browser reactive journal; default false. Startup-bound, like
     * `attachmentHooks`.
     */
    readonly reactiveJournal?: boolean;
    /**
     * Make the application inert while a partial component preview is shown, Helm and shell
     * controls excepted; default false. The page's writes are refused during a partial preview
     * either way. Startup-bound: each served document's bootstrap carries it.
     */
    readonly partialPreviewFence?: boolean;
  };
  readonly data: {
    readonly database: {
      readonly kind: "pglite" | "postgres-managed" | "sqlite";
      /**
       * `"retain"` (default) keeps a removed field's or entity's storage so undo
       * restores it; `"delete"` asks the person once, then drops it after the predecessor
       * drains. Startup-bound; a change applies to later transitions only.
       */
      readonly removedData?: KarstRemovedDataMode;
      /**
       * `"transaction"` (default) runs an HTTP handler in one transaction; `"autocommit"` commits
       * each of its collection operations alone. A directive in the handler overrides it. Recorded
       * in the admission configuration only when not the default; startup-bound.
       */
      readonly commit?: KarstCommitMode;
    };
  };
  readonly style: {
    readonly nfCandidateDiscovery: boolean;
    /** Reuse ordered catalog CSS by default; compile to follow project customizations. */
    readonly catalogCss?: "prebuilt" | "compiled";
  };
  readonly delivery?: {
    /** Opt into admitted server rendering; defaults to CSR. */
    readonly ssr?: boolean;
    /** Publish browser maps to exact authored TS/TSX snapshots; default false. */
    readonly authoredSourceMaps?: boolean;
  };
  readonly admission?: {
    readonly confirmations: KarstAdmissionConfirmations;
    /**
     * Absent selects the profile default (`typeCheckerForConfiguration`). Carried by the
     * checker authority only, never by `AdmissionConfigurationV1`.
     */
    readonly typeChecker?: KarstTypeChecker;
    /**
     * Run effects analysis; default true. Startup-bound: a change takes effect through startup
     * successor admission.
     */
    readonly effectsAnalysis?: boolean;
  };
  /**
   * A route directory supplying HTTP method exports, and the page-tree owner
   * (`files` or the authored `defineRoutes` declaration). Absent: no route directory.
   */
  readonly routing?: RoutingConfigurationV1;
  /**
   * The entry module, a canonical project module path. Its default export marks the client
   * entry. Absent means `src/app.tsx`. Startup-bound.
   */
  readonly entry?: string;
  /** Authoring repairs and reprint are opt-in, off by default. */
  readonly authoring?: {
    readonly autoRepair?: boolean;
    readonly autoReprint?: boolean;
    /**
     * `true` selects a folder-sourced project, `false` a
     * history-sourced one. Kept as written so an absent key stays distinct.
     */
    readonly nativeFilesystem?: boolean;
    /**
     * When one-time warm work runs. Default `background`, after authoring-ready; `first-use` leaves
     * each item to its first trigger. It changes no artifact, so it stays out of the admission
     * configuration. Startup-bound.
     */
    readonly warmUp?: KarstWarmUpMode;
    /**
     * Compute a dry run's project impact (the authored impact model of both sides); default
     * false. It changes no artifact, so it stays out of the admission configuration.
     * Startup-bound.
     */
    readonly previewImpact?: boolean;
  };
  /**
   * `approval: "explicit"` holds each dependency change that adds a package
   * name new to the lockfile for confirmation. Absent means `"none"`.
   */
  readonly packages?: {
    readonly approval: KarstPackageApproval;
  };
  /**
   * End-user sign-in for the served application. Startup-bound; it changes no artifact, so it
   * stays out of the admission configuration. Secrets come from `.env`, never from this block.
   */
  readonly auth?: {
    /** Mount sign-in; default false. The browser-runtime profile signs in by password only. */
    readonly enabled?: boolean;
    /** Who may create an account; default `"invite"`. */
    readonly signup?: KarstAuthSignup;
    /**
     * OIDC providers; the client secret is `KARST_AUTH_OIDC_<ID>_CLIENT_SECRET` in `.env`. Refused
     * with auth enabled on the browser-runtime profile (KST_BROWSER_RUNTIME_OIDC_UNSUPPORTED).
     */
    readonly oidc?: readonly KarstAuthOidcProvider[];
    /**
     * Where email codes go; SMTP credentials are `KARST_AUTH_SMTP_USER` and `_PASSWORD` in `.env`.
     * SMTP is refused with auth enabled on the browser-runtime profile (KST_BROWSER_RUNTIME_SMTP_UNSUPPORTED).
     */
    readonly mail?: KarstAuthMail;
    /**
     * The app roles an admin can give an account and an access rule can name. Read with auth enabled
     * or disabled, because admission refuses a rule naming any other, so it enters the digest either way.
     */
    readonly roles?: readonly string[];
  };
  readonly agent: {
    readonly protocols: readonly string[];
    /**
     * The instruction options the project's prompt composes, as written; absent means none, the
     * default prompt. Read through {@link instructionSelectionForConfiguration}.
     */
    readonly instructionSet?: readonly string[];
    /**
     * Program chats may read and edit project source. Absent
     * means `true`; startup-bound like the rest of `agent`.
     */
    readonly programChatProjectSource?: boolean;
    /**
     * Network reach of the agent's own tools (`curl` in `bash`, Claude's web tools). Kept as
     * written so an absent key stays distinct; read through {@link agentNetworkForConfiguration}.
     */
    readonly network?: KarstAgentNetworkMode;
    /** Origin-and-path URL prefixes `"allowlist"` permits; kept under `"full"`. */
    readonly networkAllow?: readonly string[];
    /** Browser runtime only: route the agent's `curl` over the configured relay. Absent means `false`. */
    readonly networkRelay?: boolean;
  };
}

const KARST_AGENT_NETWORK_MODES = Object.freeze(["full", "allowlist"] as const);
export type KarstAgentNetworkMode = (typeof KARST_AGENT_NETWORK_MODES)[number];
export const DEFAULT_KARST_AGENT_NETWORK: KarstAgentNetworkMode = "full";

const KARST_AUTH_SIGNUP_MODES = Object.freeze(["invite", "open"] as const);
export type KarstAuthSignup = (typeof KARST_AUTH_SIGNUP_MODES)[number];
const DEFAULT_KARST_AUTH_SIGNUP: KarstAuthSignup = "invite";
export interface KarstAuthOidcProvider {
  readonly id: string;
  readonly discoveryUrl: string;
  readonly clientId: string;
}
interface KarstAuthSmtp {
  readonly host: string;
  readonly port: number;
  readonly from: string;
}
export type KarstAuthMail = "console" | KarstAuthSmtp;

export type KarstWarmUpMode = "background" | "first-use";
export const DEFAULT_KARST_WARM_UP: KarstWarmUpMode = "background";

export type KarstPackageApproval = "none" | "explicit";

const KARST_COMMIT_MODES = Object.freeze(["transaction", "autocommit"] as const);
export type KarstCommitMode = (typeof KARST_COMMIT_MODES)[number];
export const DEFAULT_KARST_COMMIT: KarstCommitMode = "transaction";

/** Dependency changes need no approval unless the project asks. */
/** The client entry resolver's preferred module. */
export function entryModuleForConfiguration(configuration: KarstConfiguration): string {
  return configuration.entry ?? DEFAULT_KARST_ENTRY_MODULE;
}

export function packageApprovalForConfiguration(
  configuration: KarstConfiguration,
): KarstPackageApproval {
  return configuration.packages?.approval ?? "none";
}

export function defaultExecutorForConfiguration(
  configuration: KarstConfiguration,
): HostExecutorsV1 {
  return configuration.execution?.defaultExecutor ?? DEFAULT_KARST_EXECUTOR;
}

export function interpreterProfileForConfiguration(
  configuration: KarstConfiguration,
): InterpreterProfile {
  return configuration.execution?.interpreterProfile ?? DEFAULT_KARST_INTERPRETER_PROFILE;
}

/** Whether program chats are granted the project target; default true. */
export function programChatProjectSourceForConfiguration(
  configuration: KarstConfiguration,
): boolean {
  return configuration.agent.programChatProjectSource !== false;
}

export function agentNetworkForConfiguration(
  configuration: KarstConfiguration,
): KarstAgentNetworkMode {
  return configuration.agent.network ?? DEFAULT_KARST_AGENT_NETWORK;
}

export function agentNetworkAllowForConfiguration(
  configuration: KarstConfiguration,
): readonly string[] {
  return configuration.agent.networkAllow ?? [];
}

export function agentNetworkRelayForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.agent.networkRelay === true;
}

export function previewsForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.execution?.previews ?? DEFAULT_KARST_PREVIEWS;
}

export function partialComponentPreviewsForConfiguration(
  configuration: KarstConfiguration,
): boolean {
  return (
    previewsForConfiguration(configuration) &&
    (configuration.execution?.partialComponentPreviews ?? DEFAULT_KARST_PARTIAL_COMPONENT_PREVIEWS)
  );
}

/** The runtime profile whose admission policy applies. */
export type KarstAdmissionRuntime = "native" | "browser-runtime";

/**
 * Effective authored `node:` import policy: admitted only when a native project
 * enables `execution.nodeBuiltinImports`. The browser runtime always denies.
 */
export function nodeBuiltinImportsForConfiguration(
  configuration: KarstConfiguration,
  runtime: KarstAdmissionRuntime,
): boolean {
  return runtime === "native" && configuration.execution?.nodeBuiltinImports === true;
}

/** Only inputs consumed by admitted execution and artifact producers enter this value. */
export function admissionConfigurationForConfiguration(
  configuration: KarstConfiguration,
  runtime: KarstAdmissionRuntime,
): AdmissionConfigurationV1 {
  return Object.freeze({
    defaultExecutor: defaultExecutorForConfiguration(configuration),
    interpreterProfile: interpreterProfileForConfiguration(configuration),
    ssr: ssrForConfiguration(configuration),
    ...(authoredSourceMapsForConfiguration(configuration) ? { authoredSourceMaps: true } : {}),
    ...(nodeBuiltinImportsForConfiguration(configuration, runtime)
      ? { nodeBuiltinImports: true }
      : {}),
    ...(attachmentHooksForConfiguration(configuration) ? { attachmentHooks: true } : {}),
    ...(runtimeTrackingForConfiguration(configuration) ? {} : { runtimeTracking: false as const }),
    ...(effectsAnalysisForConfiguration(configuration) ? {} : { effectsAnalysis: false as const }),
    ...(reactiveJournalForConfiguration(configuration) ? { reactiveJournal: true } : {}),
    candidateDiscoveryMode: candidateDiscoveryModeForConfiguration(configuration),
    ...(configuration.style.catalogCss === "compiled" ? { catalogCss: "compiled" as const } : {}),
    ...(configuration.routing === undefined ? {} : { routing: configuration.routing }),
    ...(commitForConfiguration(configuration) === "autocommit"
      ? { commit: "autocommit" as const }
      : {}),
    ...(configuration.data.database.kind === "sqlite" ? { databaseEngine: "sqlite" as const } : {}),
  });
}

export function commitForConfiguration(configuration: KarstConfiguration): KarstCommitMode {
  return configuration.data.database.commit ?? DEFAULT_KARST_COMMIT;
}

export function candidateDiscoveryModeForConfiguration(
  configuration: KarstConfiguration,
): "nf" | "tailwind-scanner" {
  return configuration.style.nfCandidateDiscovery ? "nf" : "tailwind-scanner";
}

export function removedDataForConfiguration(
  configuration: KarstConfiguration,
): KarstRemovedDataMode {
  return configuration.data.database.removedData ?? DEFAULT_KARST_REMOVED_DATA;
}

export function ssrForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.delivery?.ssr === true;
}

export function authoredSourceMapsForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.delivery?.authoredSourceMaps === true;
}

/** Dormant attachment hooks are compiled only when explicitly enabled. */
export function attachmentHooksForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.execution?.attachmentHooks === true;
}

/** Runtime tracking is on unless the project sets `execution.runtimeTracking: false`. */
export function runtimeTrackingForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.execution?.runtimeTracking !== false;
}

/** Effects analysis is on unless the project sets `admission.effectsAnalysis: false`. */
export function effectsAnalysisForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.admission?.effectsAnalysis !== false;
}

export function warmUpForConfiguration(configuration: KarstConfiguration): KarstWarmUpMode {
  return configuration.authoring?.warmUp ?? DEFAULT_KARST_WARM_UP;
}

/** Sign-in is off unless the project sets `auth.enabled: true`. */
export function authEnabledForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.auth?.enabled === true;
}

export function authSignupForConfiguration(configuration: KarstConfiguration): KarstAuthSignup {
  return configuration.auth?.signup ?? DEFAULT_KARST_AUTH_SIGNUP;
}

export function authOidcForConfiguration(
  configuration: KarstConfiguration,
): readonly KarstAuthOidcProvider[] {
  return configuration.auth?.oidc ?? [];
}

/** Absent means no email codes. */
export function authMailForConfiguration(
  configuration: KarstConfiguration,
): KarstAuthMail | undefined {
  return configuration.auth?.mail;
}

/** The project's app roles, `auth.roles`; none when absent. */
export function authRolesForConfiguration(configuration: KarstConfiguration): readonly string[] {
  return configuration.auth?.roles ?? [];
}

/** The page records the reactive journal only when explicitly enabled. */
export function reactiveJournalForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.execution?.reactiveJournal === true;
}

export function partialPreviewFenceForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.execution?.partialPreviewFence === true;
}

/** Project-wide admission confirmation setting, default off. */
export function admissionConfirmationsForConfiguration(
  configuration: KarstConfiguration,
): KarstAdmissionConfirmations {
  return configuration.admission?.confirmations ?? DEFAULT_KARST_ADMISSION_CONFIRMATIONS;
}

/**
 * The explicit `admission.typeChecker`, else the profile default: Strada in the browser
 * the browser runtime, tsrs on every other profile. Configuration resolution refuses any other
 * explicit browser-runtime selection (`resolveKarstConfiguration`); paths that skip resolution
 * use `admittedTypeCheckerForConfiguration`.
 */
export function typeCheckerForConfiguration(
  configuration: KarstConfiguration,
  runtime: KarstAdmissionRuntime,
): KarstTypeChecker {
  return configuration.admission?.typeChecker ?? defaultTypeCheckerForRuntime(runtime);
}

/** The browser-runtime profile checks with Strada only. */
export function typeCheckerSupportedOnRuntime(
  checker: KarstTypeChecker,
  runtime: KarstAdmissionRuntime,
): boolean {
  return runtime !== "browser-runtime" || checker === "strada";
}

/**
 * `typeCheckerForConfiguration` for paths that do not resolve the configuration (starter producer,
 * upgrade): an unsupported selection refuses with KST_CONFIGURATION_INVALID as resolution does.
 */
export function admittedTypeCheckerForConfiguration(
  configuration: KarstConfiguration,
  runtime: KarstAdmissionRuntime,
  path: string,
): KarstTypeChecker {
  const checker = typeCheckerForConfiguration(configuration, runtime);
  if (!typeCheckerSupportedOnRuntime(checker, runtime)) {
    refuse(
      path,
      "unsupported-type-checker",
      `admission.typeChecker ${JSON.stringify(checker)} is not supported on the ${runtime} profile; ` +
        'it checks with "strada" only',
    );
  }
  return checker;
}

export function defaultTypeCheckerForRuntime(runtime: KarstAdmissionRuntime): KarstTypeChecker {
  return runtime === "browser-runtime" ? "strada" : "tsrs";
}

/** Auto-reprint is off unless explicitly enabled. */
export function autoReprintForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.authoring?.autoReprint === true;
}

/** A dry run's project impact is off unless explicitly enabled. */
export function previewImpactForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.authoring?.previewImpact === true;
}

/** Auto-repair is off unless explicitly enabled, or implied by auto-reprint. */
export function autoRepairForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.authoring?.autoRepair === true || autoReprintForConfiguration(configuration);
}

/**
 * Whether sources live in the project folder. Only an
 * explicit `true` selects folder sourcing; an absent key or `false` selects
 * history sourcing.
 */
export function nativeFilesystemForConfiguration(configuration: KarstConfiguration): boolean {
  return configuration.authoring?.nativeFilesystem === true;
}

const ROOT_KEYS = Object.freeze([
  "admission",
  "agent",
  "auth",
  "authoring",
  "data",
  "delivery",
  "entry",
  "execution",
  "packages",
  "routing",
  "style",
] as const);
const PACKAGES_KEYS = Object.freeze(["approval"] as const);
const REQUIRED_ROOT_KEYS = Object.freeze(["agent", "data"] as const);
const DATA_KEYS = Object.freeze(["database"] as const);
const DATABASE_KEYS = Object.freeze(["commit", "kind", "removedData"] as const);
const STYLE_KEYS = Object.freeze(["nfCandidateDiscovery", "catalogCss"] as const);
const DELIVERY_KEYS = Object.freeze(["ssr", "authoredSourceMaps"] as const);
const EXECUTION_KEYS = Object.freeze([
  "attachmentHooks",
  "defaultExecutor",
  "interpreterProfile",
  "nodeBuiltinImports",
  "partialComponentPreviews",
  "partialPreviewFence",
  "previews",
  "reactiveJournal",
  "runtimeTracking",
] as const);
const ADMISSION_KEYS = Object.freeze(["confirmations", "effectsAnalysis", "typeChecker"] as const);
const ROUTING_KEYS = Object.freeze(["directory", "pages"] as const);
const AUTHORING_KEYS = Object.freeze([
  "autoRepair",
  "autoReprint",
  "nativeFilesystem",
  "previewImpact",
  "warmUp",
] as const);
const AUTH_KEYS = Object.freeze(["enabled", "signup", "oidc", "mail", "roles"] as const);
const AUTH_OIDC_KEYS = Object.freeze(["id", "discoveryUrl", "clientId"] as const);
const AUTH_SMTP_KEYS = Object.freeze(["host", "port", "from"] as const);
const AGENT_KEYS = Object.freeze([
  "instructionSet",
  "network",
  "networkAllow",
  "networkRelay",
  "programChatProjectSource",
  "protocols",
] as const);
const REQUIRED_AGENT_KEYS = Object.freeze(["protocols"] as const);
const AUTH_OIDC_ID = /^[a-z][a-z0-9-]*$/u;
const AUTH_ROLE_NAME = /^[a-z][a-z0-9-]*$/u;
/** Every role an account holds crosses each request in a signed header, so the list is bounded. */
const AUTH_ROLES_MAX = 64;
const AUTH_ROLE_NAME_MAX = 64;
const CONFIGURATION_IDENTITY = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

function refuse(path: string, reason: KarstConfigurationFailureReason, detail: string): never {
  throw karstConfigurationInvalid(path, reason, detail);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function expectObject(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    return refuse(path, "not-object", "expected an object");
  }
  return value;
}

function expectExactKeys(
  row: Record<string, unknown>,
  expected: readonly string[],
  path: string,
): void {
  const allowed = new Set<string>(expected);
  const keys = Object.keys(row).sort();
  for (const key of keys) {
    if (!allowed.has(key)) {
      refuse(path, "unknown-key", `unknown key ${JSON.stringify(key)}`);
    }
  }
  for (const key of expected) {
    if (!Object.hasOwn(row, key)) {
      refuse(path, "missing-key", `missing key ${JSON.stringify(key)}`);
    }
  }
}

function expectRootKeys(row: Record<string, unknown>, path: string): void {
  const allowed = new Set<string>(ROOT_KEYS);
  for (const key of Object.keys(row).sort()) {
    if (!allowed.has(key)) {
      refuse(path, "unknown-key", `unknown key ${JSON.stringify(key)}`);
    }
  }
  for (const key of REQUIRED_ROOT_KEYS) {
    if (!Object.hasOwn(row, key)) {
      refuse(path, "missing-key", `missing key ${JSON.stringify(key)}`);
    }
  }
}

function expectStyle(value: unknown, path: string): KarstConfiguration["style"] {
  if (value === undefined) {
    return Object.freeze({ nfCandidateDiscovery: false });
  }
  const style = expectObject(value, path);
  for (const key of Object.keys(style)) {
    if (!(STYLE_KEYS as readonly string[]).includes(key)) {
      refuse(path, "unknown-key", `unknown style key ${JSON.stringify(key)}`);
    }
  }
  if (style.nfCandidateDiscovery !== undefined && typeof style.nfCandidateDiscovery !== "boolean") {
    return refuse(
      path,
      "not-object",
      `expected style.nfCandidateDiscovery to be a boolean, received ${JSON.stringify(style.nfCandidateDiscovery)}`,
    );
  }
  if (
    style.catalogCss !== undefined &&
    style.catalogCss !== "prebuilt" &&
    style.catalogCss !== "compiled"
  ) {
    return refuse(path, "not-object", 'expected style.catalogCss "prebuilt" or "compiled"');
  }
  return Object.freeze({
    nfCandidateDiscovery: style.nfCandidateDiscovery === true,
    ...(style.catalogCss === "compiled" ? { catalogCss: "compiled" as const } : {}),
  });
}

function expectExecution(
  value: unknown,
  path: string,
): NonNullable<KarstConfiguration["execution"]> {
  const execution = value === undefined ? {} : expectObject(value, path);
  for (const key of Object.keys(execution).sort()) {
    if (!(EXECUTION_KEYS as readonly string[]).includes(key)) {
      refuse(path, "unknown-key", `unknown execution key ${JSON.stringify(key)}`);
    }
  }
  const defaultExecutor = expectDefaultExecutor(execution.defaultExecutor, path);
  const interpreterProfile =
    execution.interpreterProfile === undefined
      ? DEFAULT_KARST_INTERPRETER_PROFILE
      : execution.interpreterProfile;
  if (interpreterProfile !== "relaxed" && interpreterProfile !== "strict") {
    return refuse(
      path,
      "not-object",
      'expected execution.interpreterProfile "relaxed" or "strict"',
    );
  }
  const previews = execution.previews === undefined ? DEFAULT_KARST_PREVIEWS : execution.previews;
  if (typeof previews !== "boolean") {
    return refuse(path, "not-object", "expected execution.previews to be a boolean");
  }
  const partialComponentPreviews =
    execution.partialComponentPreviews === undefined
      ? DEFAULT_KARST_PARTIAL_COMPONENT_PREVIEWS
      : execution.partialComponentPreviews;
  if (typeof partialComponentPreviews !== "boolean") {
    return refuse(
      path,
      "not-object",
      "expected execution.partialComponentPreviews to be a boolean",
    );
  }
  if (
    execution.nodeBuiltinImports !== undefined &&
    typeof execution.nodeBuiltinImports !== "boolean"
  ) {
    return refuse(path, "not-object", "expected execution.nodeBuiltinImports to be a boolean");
  }
  if (execution.attachmentHooks !== undefined && typeof execution.attachmentHooks !== "boolean") {
    return refuse(path, "not-object", "expected execution.attachmentHooks to be a boolean");
  }
  if (execution.runtimeTracking !== undefined && typeof execution.runtimeTracking !== "boolean") {
    return refuse(path, "not-object", "expected execution.runtimeTracking to be a boolean");
  }
  if (execution.reactiveJournal !== undefined && typeof execution.reactiveJournal !== "boolean") {
    return refuse(path, "not-object", "expected execution.reactiveJournal to be a boolean");
  }
  if (
    execution.partialPreviewFence !== undefined &&
    typeof execution.partialPreviewFence !== "boolean"
  ) {
    return refuse(path, "not-object", "expected execution.partialPreviewFence to be a boolean");
  }
  return Object.freeze({
    defaultExecutor,
    interpreterProfile,
    previews,
    partialComponentPreviews,
    ...(execution.nodeBuiltinImports === true ? { nodeBuiltinImports: true } : {}),
    ...(execution.attachmentHooks === true ? { attachmentHooks: true } : {}),
    ...(execution.runtimeTracking === false ? { runtimeTracking: false } : {}),
    ...(execution.reactiveJournal === true ? { reactiveJournal: true } : {}),
    ...(execution.partialPreviewFence === true ? { partialPreviewFence: true } : {}),
  });
}

const ADMITTED_EXECUTOR_PAIRS =
  '{ "client": "esm", "server": "esm" }, { "client": "interpreter", "server": "interpreter" } and ' +
  '{ "client": "interpreter", "server": "esm" }';

/**
 * `execution.defaultExecutor`: absent (the interpreter on both hosts), a scalar for both hosts, or an exact `{ client, server }`.
 * An ESM client over an interpreted server is refused.
 */
function expectDefaultExecutor(value: unknown, path: string): HostExecutorsV1 {
  if (value === undefined) return DEFAULT_KARST_EXECUTOR;
  if (isModuleExecutor(value)) return uniformHostExecutorsV1(value);
  const expected =
    'expected execution.defaultExecutor "esm", "interpreter" or an object with exactly ' +
    '"client" and "server", each "esm" or "interpreter"';
  if (!isRecord(value)) return refuse(path, "not-object", expected);
  const keys = Object.keys(value).sort();
  if (
    keys.length !== 2 ||
    keys[0] !== "client" ||
    keys[1] !== "server" ||
    !isModuleExecutor(value.client) ||
    !isModuleExecutor(value.server)
  ) {
    return refuse(path, "not-object", expected);
  }
  return (
    admittedHostExecutorsV1(value.client, value.server) ??
    refuse(
      path,
      "unsupported-executor-pair",
      `execution.defaultExecutor { "client": "esm", "server": "interpreter" } is not supported; ` +
        `use "esm", "interpreter", or one of ${ADMITTED_EXECUTOR_PAIRS}`,
    )
  );
}

function isModuleExecutor(value: unknown): value is ModuleExecutor {
  return value === "esm" || value === "interpreter";
}

function expectDelivery(value: unknown, path: string): KarstConfiguration["delivery"] {
  if (value === undefined) {
    return Object.freeze({});
  }
  const delivery = expectObject(value, path);
  for (const key of Object.keys(delivery)) {
    if (!(DELIVERY_KEYS as readonly string[]).includes(key)) {
      refuse(path, "unknown-key", `unknown key ${JSON.stringify(key)}`);
    }
  }
  if (delivery.ssr !== undefined && typeof delivery.ssr !== "boolean") {
    return refuse(path, "not-object", "expected delivery.ssr to be a boolean");
  }
  if (
    delivery.authoredSourceMaps !== undefined &&
    typeof delivery.authoredSourceMaps !== "boolean"
  ) {
    return refuse(path, "not-object", "expected delivery.authoredSourceMaps to be a boolean");
  }
  return Object.freeze({
    ...(delivery.ssr === true ? { ssr: true } : {}),
    ...(delivery.authoredSourceMaps === true ? { authoredSourceMaps: true } : {}),
  });
}

function expectAdmission(value: unknown, path: string): KarstConfiguration["admission"] {
  if (value === undefined) {
    return Object.freeze({ confirmations: DEFAULT_KARST_ADMISSION_CONFIRMATIONS });
  }
  const admission = expectObject(value, path);
  const allowed = new Set<string>(ADMISSION_KEYS);
  for (const key of Object.keys(admission).sort()) {
    if (!allowed.has(key)) {
      refuse(path, "unknown-key", `unknown key ${JSON.stringify(key)}`);
    }
  }
  if (
    admission.typeChecker !== undefined &&
    !(KARST_TYPE_CHECKERS as readonly unknown[]).includes(admission.typeChecker)
  ) {
    return refuse(
      path,
      "not-object",
      `expected admission.typeChecker "strada" or "tsrs", received ${JSON.stringify(admission.typeChecker)}`,
    );
  }
  if (admission.effectsAnalysis !== undefined && typeof admission.effectsAnalysis !== "boolean") {
    return refuse(
      path,
      "not-object",
      `expected admission.effectsAnalysis to be a boolean, received ${JSON.stringify(admission.effectsAnalysis)}`,
    );
  }
  const typeChecker =
    admission.typeChecker === undefined
      ? {}
      : { typeChecker: admission.typeChecker as KarstTypeChecker };
  return Object.freeze({
    confirmations: expectConfirmations(admission.confirmations, path),
    ...typeChecker,
    ...(typeof admission.effectsAnalysis === "boolean"
      ? { effectsAnalysis: admission.effectsAnalysis }
      : {}),
  });
}

function expectConfirmations(value: unknown, path: string): KarstAdmissionConfirmations {
  if (value === undefined) return DEFAULT_KARST_ADMISSION_CONFIRMATIONS;
  if (typeof value === "boolean") return value;
  if (!isRecord(value)) {
    return refuse(
      path,
      "not-object",
      `expected admission.confirmations to be a boolean or object, received ${JSON.stringify(value)}`,
    );
  }
  const confirmations = value;
  for (const key of Object.keys(confirmations).sort()) {
    if (key !== "enabled" && key !== "removals" && key !== "blastRadius") {
      refuse(path, "unknown-key", `unknown admission.confirmations key ${JSON.stringify(key)}`);
    }
  }
  if (confirmations.enabled !== true) {
    return refuse(path, "not-object", "expected admission.confirmations.enabled to be true");
  }
  for (const key of ["removals", "blastRadius"] as const) {
    if (confirmations[key] !== undefined && typeof confirmations[key] !== "boolean") {
      return refuse(path, "not-object", `expected admission.confirmations.${key} to be a boolean`);
    }
  }
  return Object.freeze({
    enabled: true as const,
    ...(confirmations.removals === undefined
      ? {}
      : { removals: confirmations.removals as boolean }),
    ...(confirmations.blastRadius === undefined
      ? {}
      : { blastRadius: confirmations.blastRadius as boolean }),
  });
}

function expectRouting(value: unknown, path: string): RoutingConfigurationV1 | undefined {
  if (value === undefined) return undefined;
  const routing = expectObject(value, path);
  expectExactKeys(routing, ROUTING_KEYS, path);
  if (!isCanonicalProjectDirectoryPath(routing.directory)) {
    return refuse(
      path,
      "not-object",
      `expected routing.directory to be a canonical project directory such as "src/routes", received ${JSON.stringify(routing.directory)}`,
    );
  }
  if (routing.pages !== "files" && routing.pages !== "explicit") {
    return refuse(
      path,
      "not-object",
      `expected routing.pages "files" or "explicit", received ${JSON.stringify(routing.pages)}`,
    );
  }
  return Object.freeze({ directory: routing.directory, pages: routing.pages });
}

/** A project source module (authoring writes only under `src/`), never a file page. */
function expectEntry(
  value: unknown,
  path: string,
  routing: RoutingConfigurationV1 | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  if (!isCanonicalProjectModulePath(value)) {
    return refuse(
      path,
      "unsupported-entry-module",
      `expected entry to be a canonical project module path such as "src/app.tsx", received ${JSON.stringify(value)}`,
    );
  }
  if (!value.startsWith("src/")) {
    return refuse(
      path,
      "entry-outside-source",
      `expected entry to be a module under src/, received ${JSON.stringify(value)}`,
    );
  }
  if (routing?.pages === "files" && value.startsWith(`${routing.directory}/`)) {
    return refuse(
      path,
      "entry-in-route-directory",
      `entry ${JSON.stringify(value)} is inside routing.directory ${JSON.stringify(routing.directory)}, where every module is a file page; name a module outside it`,
    );
  }
  return value;
}

function expectPackages(value: unknown, path: string): KarstConfiguration["packages"] {
  if (value === undefined) return undefined;
  const packages = expectObject(value, path);
  expectExactKeys(packages, PACKAGES_KEYS, path);
  if (packages.approval !== "none" && packages.approval !== "explicit") {
    return refuse(
      path,
      "not-object",
      `expected packages.approval "none" or "explicit", received ${JSON.stringify(packages.approval)}`,
    );
  }
  return Object.freeze({ approval: packages.approval });
}

function expectAuthoring(value: unknown, path: string): KarstConfiguration["authoring"] {
  if (value === undefined) return undefined;
  const authoring = expectObject(value, path);
  for (const key of Object.keys(authoring).sort()) {
    if (!(AUTHORING_KEYS as readonly string[]).includes(key)) {
      refuse(path, "unknown-key", `unknown key ${JSON.stringify(key)}`);
    }
  }
  if (authoring.autoRepair !== undefined && typeof authoring.autoRepair !== "boolean") {
    return refuse(
      path,
      "not-object",
      `expected authoring.autoRepair to be a boolean, received ${JSON.stringify(authoring.autoRepair)}`,
    );
  }
  if (authoring.autoReprint !== undefined && typeof authoring.autoReprint !== "boolean") {
    return refuse(
      path,
      "not-object",
      `expected authoring.autoReprint to be a boolean, received ${JSON.stringify(authoring.autoReprint)}`,
    );
  }
  if (authoring.nativeFilesystem !== undefined && typeof authoring.nativeFilesystem !== "boolean") {
    return refuse(
      path,
      "not-object",
      `expected authoring.nativeFilesystem to be a boolean, received ${JSON.stringify(authoring.nativeFilesystem)}`,
    );
  }
  if (authoring.previewImpact !== undefined && typeof authoring.previewImpact !== "boolean") {
    return refuse(
      path,
      "not-object",
      `expected authoring.previewImpact to be a boolean, received ${JSON.stringify(authoring.previewImpact)}`,
    );
  }
  if (
    authoring.warmUp !== undefined &&
    authoring.warmUp !== "background" &&
    authoring.warmUp !== "first-use"
  ) {
    return refuse(
      path,
      "not-object",
      `expected authoring.warmUp "background" or "first-use", received ${JSON.stringify(authoring.warmUp)}`,
    );
  }
  if (authoring.autoRepair === false && authoring.autoReprint === true) {
    return refuse(
      path,
      "conflicting-authoring-settings",
      "authoring.autoReprint requires authoring.autoRepair not to be explicitly false (reprint implies repair)",
    );
  }
  return Object.freeze({
    ...(authoring.autoRepair === true ? { autoRepair: true } : {}),
    ...(authoring.autoReprint === true ? { autoReprint: true } : {}),
    ...(typeof authoring.nativeFilesystem === "boolean"
      ? { nativeFilesystem: authoring.nativeFilesystem }
      : {}),
    ...(authoring.previewImpact === true ? { previewImpact: true } : {}),
    ...(authoring.warmUp === undefined ? {} : { warmUp: authoring.warmUp }),
  });
}

function expectNonEmptyString(value: unknown, path: string, label: string): string {
  if (typeof value !== "string" || value === "") {
    return refuse(
      path,
      "not-object",
      `expected ${label} to be a non-empty string, received ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function expectAuthOidc(value: unknown, path: string): readonly KarstAuthOidcProvider[] {
  if (!Array.isArray(value)) {
    return refuse(
      path,
      "not-object",
      `expected auth.oidc to be an array of providers, received ${JSON.stringify(value)}`,
    );
  }
  const ids = new Set<string>();
  const providers = value.map((entry: unknown, index): KarstAuthOidcProvider => {
    const at = `auth.oidc[${String(index)}]`;
    const row = expectObject(entry, path);
    for (const key of Object.keys(row).sort()) {
      if (!(AUTH_OIDC_KEYS as readonly string[]).includes(key)) {
        refuse(path, "unknown-key", `unknown key ${JSON.stringify(`${at}.${key}`)}`);
      }
    }
    for (const key of AUTH_OIDC_KEYS) {
      if (!Object.hasOwn(row, key)) {
        refuse(path, "missing-key", `missing key ${JSON.stringify(`${at}.${key}`)}`);
      }
    }
    const id = row.id;
    if (typeof id !== "string" || !AUTH_OIDC_ID.test(id)) {
      return refuse(
        path,
        "malformed-identity",
        `expected ${at}.id to be lowercase letters, digits and "-" starting with a letter, received ${JSON.stringify(id)}`,
      );
    }
    if (ids.has(id)) {
      refuse(path, "duplicate-oidc-provider", `auth.oidc lists id ${JSON.stringify(id)} twice`);
    }
    ids.add(id);
    return Object.freeze({
      id,
      discoveryUrl: expectDiscoveryUrl(row.discoveryUrl, path, `${at}.discoveryUrl`),
      clientId: expectNonEmptyString(row.clientId, path, `${at}.clientId`),
    });
  });
  return Object.freeze(providers);
}

/** An absolute `http:` or `https:` URL with a host and no credentials; kept as written. */
function expectDiscoveryUrl(value: unknown, path: string, label: string): string {
  let url: URL | undefined;
  try {
    url = typeof value === "string" ? new URL(value) : undefined;
  } catch {
    url = undefined;
  }
  if (
    url === undefined ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.hostname === "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return refuse(
      path,
      "not-object",
      `expected ${label} to be an absolute http: or https: URL without credentials, received ${JSON.stringify(value)}`,
    );
  }
  return value as string;
}

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function expectAuthMail(value: unknown, path: string): KarstAuthMail {
  if (value === "console") return value;
  if (!isRecord(value)) {
    return refuse(
      path,
      "not-object",
      `expected auth.mail "console" or an object with exactly "host", "port" and "from", received ${JSON.stringify(value)}`,
    );
  }
  expectExactKeys(value, AUTH_SMTP_KEYS, path);
  const host = expectNonEmptyString(value.host, path, "auth.mail.host");
  if (/\s/u.test(host)) {
    return refuse(path, "not-object", "expected auth.mail.host to contain no whitespace");
  }
  const port = value.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return refuse(
      path,
      "not-object",
      `expected auth.mail.port to be an integer from 1 to 65535, received ${JSON.stringify(port)}`,
    );
  }
  const from = expectNonEmptyString(value.from, path, "auth.mail.from");
  if (hasControlCharacter(from)) {
    return refuse(path, "not-object", "expected auth.mail.from to contain no control characters");
  }
  return Object.freeze({ host, port, from });
}

function expectAuthRoles(value: unknown, path: string): readonly string[] {
  if (!Array.isArray(value) || value.length > AUTH_ROLES_MAX) {
    return refuse(
      path,
      "not-object",
      `expected auth.roles to be a list of at most ${String(AUTH_ROLES_MAX)} role names`,
    );
  }
  const roles = new Set<string>();
  for (const [index, role] of (value as readonly unknown[]).entries()) {
    if (
      typeof role !== "string" ||
      role.length > AUTH_ROLE_NAME_MAX ||
      !AUTH_ROLE_NAME.test(role)
    ) {
      return refuse(
        path,
        "malformed-identity",
        `expected auth.roles[${String(index)}] to be lowercase letters, digits and "-" starting with a letter, at most ${String(AUTH_ROLE_NAME_MAX)} long, received ${JSON.stringify(role)}`,
      );
    }
    if (PLATFORM_ROLE_NAMES_V1.includes(role)) {
      return refuse(
        path,
        "reserved-role-name",
        `auth.roles cannot list ${JSON.stringify(role)}: it is a platform role, which an access rule can name without listing it`,
      );
    }
    if (roles.has(role)) {
      return refuse(path, "duplicate-role", `auth.roles lists ${JSON.stringify(role)} twice`);
    }
    roles.add(role);
  }
  return Object.freeze([...roles]);
}

function expectAuth(value: unknown, path: string): KarstConfiguration["auth"] {
  if (value === undefined) return undefined;
  const auth = expectObject(value, path);
  for (const key of Object.keys(auth).sort()) {
    if (!(AUTH_KEYS as readonly string[]).includes(key)) {
      refuse(path, "unknown-key", `unknown key ${JSON.stringify(key)}`);
    }
  }
  if (auth.enabled !== undefined && typeof auth.enabled !== "boolean") {
    return refuse(
      path,
      "not-object",
      `expected auth.enabled to be a boolean, received ${JSON.stringify(auth.enabled)}`,
    );
  }
  if (
    auth.signup !== undefined &&
    !(KARST_AUTH_SIGNUP_MODES as readonly unknown[]).includes(auth.signup)
  ) {
    return refuse(
      path,
      "not-object",
      `expected auth.signup "invite" or "open", received ${JSON.stringify(auth.signup)}`,
    );
  }
  const oidc = auth.oidc === undefined ? undefined : expectAuthOidc(auth.oidc, path);
  const mail = auth.mail === undefined ? undefined : expectAuthMail(auth.mail, path);
  const roles = auth.roles === undefined ? undefined : expectAuthRoles(auth.roles, path);
  return Object.freeze({
    ...(auth.enabled === undefined ? {} : { enabled: auth.enabled }),
    ...(auth.signup === undefined ? {} : { signup: auth.signup as KarstAuthSignup }),
    ...(oidc === undefined ? {} : { oidc }),
    ...(mail === undefined ? {} : { mail }),
    ...(roles === undefined ? {} : { roles }),
  });
}

function expectAgentBoolean(
  value: unknown,
  path: string,
  key: "programChatProjectSource",
): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    return refuse(
      path,
      "not-object",
      `expected agent.${key} to be a boolean, received ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function expectAgentNetwork(value: unknown, path: string): KarstAgentNetworkMode | undefined {
  if (value === undefined) return undefined;
  if (value !== "full" && value !== "allowlist") {
    return refuse(
      path,
      "unsupported-agent-network",
      `expected agent.network "full" or "allowlist", received ${JSON.stringify(value)}`,
    );
  }
  return value;
}

/**
 * A prefix is an absolute `http:` or `https:` URL with a host, without credentials, query or
 * fragment, written in its canonical form: `new URL(value).href` equals the entry, or the entry is a
 * bare origin (no trailing slash). Case, default ports, whitespace, dot segments and the like are
 * refused rather than normalised, because the entry is kept as written and matched by prefix.
 * Entries with `;`, `\` or a percent-encoded `/`, `.` or `\` are refused too: the matcher never
 * accepts them.
 */
function isNetworkPrefix(value: unknown): value is string {
  if (typeof value !== "string" || /[?#;\\]|%2[ef]|%5c/iu.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.hostname !== "" &&
    url.username === "" &&
    url.password === "" &&
    (url.href === value || url.origin === value)
  );
}

function expectAgentNetworkAllow(value: unknown, path: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    return refuse(
      path,
      "malformed-network-allow",
      `expected agent.networkAllow to be an array of URL prefixes, received ${JSON.stringify(value)}`,
    );
  }
  for (const [index, entry] of value.entries()) {
    if (!isNetworkPrefix(entry)) {
      return refuse(
        path,
        "malformed-network-prefix",
        `expected agent.networkAllow[${String(index)}] to be a canonical absolute http: or https: URL prefix without credentials, query or fragment, received ${JSON.stringify(entry)}`,
      );
    }
  }
  return Object.freeze([...(value as readonly string[])]);
}

function expectAgentNetworkRelay(value: unknown, path: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    return refuse(
      path,
      "malformed-network-relay",
      `expected agent.networkRelay to be a boolean, received ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function expectAgentKeys(row: Record<string, unknown>, path: string): void {
  const allowed = new Set<string>(AGENT_KEYS);
  for (const key of Object.keys(row).sort()) {
    if (!allowed.has(key)) {
      refuse(path, "unknown-key", `unknown key ${JSON.stringify(key)}`);
    }
  }
  for (const key of REQUIRED_AGENT_KEYS) {
    if (!Object.hasOwn(row, key)) {
      refuse(path, "missing-key", `missing key ${JSON.stringify(key)}`);
    }
  }
}

function expectIdentity(value: unknown, path: string, label: string): string {
  if (typeof value !== "string" || !CONFIGURATION_IDENTITY.test(value)) {
    return refuse(
      path,
      "malformed-identity",
      `expected ${label} to be a kebab-case identity, received ${JSON.stringify(value)}`,
    );
  }
  return value;
}

/**
 * `agent.instructionSet`: a list of option identities. Which options exist, a repeat and two of one
 * group are the registry's to refuse (KST_UNKNOWN_AGENT_CONFIGURATION).
 */
function expectInstructionSelection(value: unknown, path: string): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value))
    return refuse(
      path,
      "malformed-identity",
      `expected agent.instructionSet to be a list of instruction option identities, received ${JSON.stringify(value)}`,
    );
  return Object.freeze(
    value.map((entry, index) =>
      expectIdentity(entry, path, `agent.instructionSet[${String(index)}]`),
    ),
  );
}

/** The project's instruction options (`agent.instructionSet`), `[]` when absent. */
export function instructionSelectionForConfiguration(
  configuration: KarstConfiguration,
): readonly string[] {
  return configuration.agent.instructionSet ?? [];
}

function expectProtocols(value: unknown, path: string): readonly string[] {
  if (!Array.isArray(value)) {
    return refuse(path, "not-object", "expected agent.protocols to be an array");
  }
  if (value.length === 0) {
    return refuse(path, "empty-protocol-population", "agent.protocols must not be empty");
  }
  const protocols = value.map((entry, index) =>
    expectIdentity(entry, path, `agent.protocols[${String(index)}]`),
  );
  if (new Set(protocols).size !== protocols.length) {
    return refuse(path, "duplicate-protocol", "agent.protocols must not contain duplicates");
  }
  return Object.freeze([...protocols]);
}

export function validateKarstConfiguration(
  value: unknown,
  path = KARST_CONFIGURATION_FILENAME,
): KarstConfiguration {
  const row = expectObject(value, path);
  expectRootKeys(row, path);
  const data = expectObject(row.data, path);
  expectExactKeys(data, DATA_KEYS, path);
  const database = expectObject(data.database, path);
  for (const key of Object.keys(database)) {
    if (!(DATABASE_KEYS as readonly string[]).includes(key)) {
      refuse(path, "unknown-key", `unknown key ${JSON.stringify(key)}`);
    }
  }
  if (!Object.hasOwn(database, "kind")) refuse(path, "missing-key", `missing key "kind"`);
  if (
    database.removedData !== undefined &&
    database.removedData !== "retain" &&
    database.removedData !== "delete"
  ) {
    return refuse(
      path,
      "not-object",
      `expected data.database.removedData "retain" or "delete", received ${JSON.stringify(database.removedData)}`,
    );
  }
  if (
    database.commit !== undefined &&
    !(KARST_COMMIT_MODES as readonly unknown[]).includes(database.commit)
  ) {
    return refuse(
      path,
      "not-object",
      `expected data.database.commit "transaction" or "autocommit", received ${JSON.stringify(database.commit)}`,
    );
  }
  if (
    database.kind !== "pglite" &&
    database.kind !== "postgres-managed" &&
    database.kind !== "sqlite"
  ) {
    return refuse(
      path,
      "unsupported-data-kind",
      `expected data.database.kind "pglite", "postgres-managed" or "sqlite", received ${JSON.stringify(database.kind)}`,
    );
  }
  const agent = expectObject(row.agent, path);
  expectAgentKeys(agent, path);
  const programChatProjectSource = expectAgentBoolean(
    agent.programChatProjectSource,
    path,
    "programChatProjectSource",
  );
  const network = expectAgentNetwork(agent.network, path);
  const networkAllow = expectAgentNetworkAllow(agent.networkAllow, path);
  const networkRelay = expectAgentNetworkRelay(agent.networkRelay, path);
  const instructionSet = expectInstructionSelection(agent.instructionSet, path);
  const authoring = expectAuthoring(row.authoring, path);
  const admission = expectAdmission(row.admission, path);
  const routing = expectRouting(row.routing, path);
  const entry = expectEntry(row.entry, path, routing);
  const packages = expectPackages(row.packages, path);
  const auth = expectAuth(row.auth, path);
  return Object.freeze({
    data: Object.freeze({
      database: Object.freeze({
        kind: database.kind,
        ...(database.removedData === undefined ? {} : { removedData: database.removedData }),
        ...(database.commit === undefined ? {} : { commit: database.commit as KarstCommitMode }),
      }),
    }),
    style: expectStyle(row.style, path),
    execution: expectExecution(row.execution, path),
    delivery: expectDelivery(row.delivery, path),
    admission,
    ...(routing === undefined ? {} : { routing }),
    ...(entry === undefined ? {} : { entry }),
    ...(authoring === undefined ? {} : { authoring }),
    ...(packages === undefined ? {} : { packages }),
    ...(auth === undefined ? {} : { auth }),
    agent: Object.freeze({
      protocols: expectProtocols(agent.protocols, path),
      ...(instructionSet === undefined ? {} : { instructionSet }),
      ...(programChatProjectSource === undefined ? {} : { programChatProjectSource }),
      ...(network === undefined ? {} : { network }),
      ...(networkAllow === undefined ? {} : { networkAllow }),
      ...(networkRelay === undefined ? {} : { networkRelay }),
    }),
  });
}

/**
 * Validates an `auth` value alone, as `karst.config.json` holds it, so a reader that needs only the
 * block (Reset) does not depend on the rest of the file being valid. Undefined for an absent block.
 */
export function validateKarstAuth(
  value: unknown,
  path = KARST_CONFIGURATION_FILENAME,
): KarstConfiguration["auth"] {
  return expectAuth(value, path);
}

export function parseKarstConfiguration(
  source: string,
  path = KARST_CONFIGURATION_FILENAME,
): KarstConfiguration {
  let value: unknown;
  try {
    value = JSON.parse(source) as unknown;
  } catch (error) {
    throw karstConfigurationInvalid(path, "malformed-json", "expected valid JSON", error);
  }
  return validateKarstConfiguration(value, path);
}

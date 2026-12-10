import { isCanonicalProjectDirectoryPath } from "./project-path";

/**
 * Executor and interpreter-profile settings shared by project configuration,
 * source-directive scanning, and admission selection.
 */
export type ModuleExecutor = "esm" | "interpreter";

export type InterpreterProfile = "relaxed" | "strict";

export type AdmissionCandidateDiscoveryMode = "nf" | "tailwind-scanner";

/** Which source owns the page tree when a route directory is configured. */
export type RoutingPagesMode = "files" | "explicit";

/**
 * The configured route directory (a canonical project-relative directory)
 * and the page-tree owner. HTTP method exports are discovered in either page mode.
 */
export interface RoutingConfigurationV1 {
  readonly directory: string;
  readonly pages: RoutingPagesMode;
}

/**
 * The HTTP method export names of a route module, in upstream order. A
 * top-level function or `const` arrow with one of these exact names is an ordinary function in
 * every module, never a component, so a route file's handler normalizes as a callable.
 */
export const HTTP_METHOD_EXPORT_NAMES = Object.freeze([
  "HEAD",
  "GET",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
  "OPTIONS",
] as const);
export type HttpMethodExportNameV1 = (typeof HTTP_METHOD_EXPORT_NAMES)[number];
const HTTP_METHOD_EXPORT_NAME_SET: ReadonlySet<string> = new Set(HTTP_METHOD_EXPORT_NAMES);

/** Whether a top-level declaration named `name` is a component: capitalized and no HTTP method name. */
export function isComponentDeclarationNameV1(name: string): boolean {
  return /^[A-Z]/u.test(name) && !HTTP_METHOD_EXPORT_NAME_SET.has(name);
}

/** The executor that runs a module on each host. */
export interface HostExecutorsV1 {
  readonly client: ModuleExecutor;
  readonly server: ModuleExecutor;
}

const HOST_EXECUTORS_ESM: HostExecutorsV1 = Object.freeze({ client: "esm", server: "esm" });
const HOST_EXECUTORS_INTERPRETER: HostExecutorsV1 = Object.freeze({
  client: "interpreter",
  server: "interpreter",
});
const HOST_EXECUTORS_SPLIT: HostExecutorsV1 = Object.freeze({
  client: "interpreter",
  server: "esm",
});

/**
 * The admitted executor pair for `client` and `server`, frozen; `undefined` for the one refused pair,
 * `{ client: "esm", server: "interpreter" }`. Same-on-both-hosts and an interpreted client over an
 * ESM server are admitted.
 */
export function admittedHostExecutorsV1(
  client: ModuleExecutor,
  server: ModuleExecutor,
): HostExecutorsV1 | undefined {
  if (client === server) return client === "esm" ? HOST_EXECUTORS_ESM : HOST_EXECUTORS_INTERPRETER;
  return client === "interpreter" ? HOST_EXECUTORS_SPLIT : undefined;
}

/** The same executor on both hosts: a scalar default or an executor directive. */
export function uniformHostExecutorsV1(executor: ModuleExecutor): HostExecutorsV1 {
  return executor === "esm" ? HOST_EXECUTORS_ESM : HOST_EXECUTORS_INTERPRETER;
}

/**
 * Parse the closed `{ client, server }` value (exact keys, data properties) and return its frozen
 * admitted pair; any other shape and the refused pair return `undefined`.
 */
export function parseHostExecutorsV1(value: unknown): HostExecutorsV1 | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const keys = Reflect.ownKeys(value);
    if (keys.length !== 2 || !keys.includes("client") || !keys.includes("server")) return undefined;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const client = descriptors.client!;
    const server = descriptors.server!;
    if (!("value" in client) || !client.enumerable || !("value" in server) || !server.enumerable)
      return undefined;
    if (!isModuleExecutor(client.value) || !isModuleExecutor(server.value)) return undefined;
    return admittedHostExecutorsV1(client.value, server.value);
  } catch {
    return undefined;
  }
}

function isModuleExecutor(value: unknown): value is ModuleExecutor {
  return value === "esm" || value === "interpreter";
}

/** The project-level defaults used when a module does not override them. */
export interface InterpreterExecutionDefaults {
  readonly defaultExecutor: HostExecutorsV1;
  readonly interpreterProfile: InterpreterProfile;
}

/**
 * Execution facts inferred from a module's directive prologue. A contradictory
 * pair of executor directives is refused by the source scan before selection.
 */
export interface ModuleExecutionDirectives {
  readonly forceNf: boolean;
  readonly forceEsm: boolean;
  readonly interpreterProfile?: InterpreterProfile;
}

/** The executor per host and the one interpreter profile of a module. */
export interface ModuleExecutionSelection extends HostExecutorsV1 {
  readonly interpreterProfile: InterpreterProfile;
}

export type ModuleExecutionSelectionRefusalReason =
  | "conflicting-execution-directives"
  | "program-esm-directive";

export type ModuleExecutionSelectionResolution =
  | { readonly ok: true; readonly selection: ModuleExecutionSelection }
  | { readonly ok: false; readonly reason: ModuleExecutionSelectionRefusalReason };

export interface ResolveModuleExecutionSelectionInput {
  readonly directives: ModuleExecutionDirectives;
  readonly defaults: InterpreterExecutionDefaults;
  readonly programProfile?: InterpreterProfile;
  readonly sourceOwner: "project" | "program";
}

/**
 * Resolve source-local selection without consulting the importing module.
 * The source scanner owns the conflicting-directive refusal. Program ESM is
 * rejected here because that refusal depends on the source owner. An executor
 * directive selects both hosts; program source is interpreted on both hosts.
 */
export function resolveModuleExecutionSelection(
  input: ResolveModuleExecutionSelectionInput,
): ModuleExecutionSelectionResolution {
  const { directives, defaults } = input;
  if (directives.forceNf && directives.forceEsm) {
    return Object.freeze({ ok: false, reason: "conflicting-execution-directives" });
  }
  if (input.sourceOwner === "program" && directives.forceEsm) {
    return Object.freeze({ ok: false, reason: "program-esm-directive" });
  }

  const executors: HostExecutorsV1 =
    input.sourceOwner === "program" || directives.forceNf
      ? HOST_EXECUTORS_INTERPRETER
      : directives.forceEsm
        ? HOST_EXECUTORS_ESM
        : defaults.defaultExecutor;
  const inheritedProgramProfile =
    input.sourceOwner === "program" ? input.programProfile : undefined;
  const interpreterProfile =
    directives.interpreterProfile ?? inheritedProgramProfile ?? defaults.interpreterProfile;

  return Object.freeze({
    ok: true,
    selection: Object.freeze({
      client: executors.client,
      server: executors.server,
      interpreterProfile,
    }),
  });
}

/**
 * Normalized startup settings persisted with admission: the execution-affecting settings.
 * Authoring and preview preferences are intentionally absent from this value.
 */
export interface AdmissionConfigurationV1 {
  /** Always the object form; a scalar project setting normalizes to the same executor on both hosts. */
  readonly defaultExecutor: HostExecutorsV1;
  readonly interpreterProfile: InterpreterProfile;
  readonly ssr: boolean;
  readonly authoredSourceMaps?: boolean;
  /** Present only when a native project admits authored `node:` imports. */
  readonly nodeBuiltinImports?: boolean;
  /** Present only when the project compiles dormant attachment hooks. */
  readonly attachmentHooks?: boolean;
  /** Present only (as `false`) when the project turns runtime tracking off. */
  readonly runtimeTracking?: false;
  /**
   * Present only (as `false`) when the project turns effects analysis off. Read only through
   * `effectsAnalysisEnabledV1`.
   */
  readonly effectsAnalysis?: false;
  /** Present only when the page records the reactive journal. */
  readonly reactiveJournal?: true;
  readonly candidateDiscoveryMode: AdmissionCandidateDiscoveryMode;
  /** Default prebuilt is represented by omission in accepted configuration. */
  readonly catalogCss?: "prebuilt" | "compiled";
  /** Present only when the project configures a route directory. */
  readonly routing?: RoutingConfigurationV1;
  /**
   * Present only when HTTP handlers default to immediate saves. Absent is the whole-handler
   * transaction, so identity moves only for a project that sets it.
   */
  readonly commit?: "autocommit";
  /**
   * Present only on a SQLite project. Absent is Postgres, whether managed or PGlite, so those two
   * keep equal digests and identity moves only for a project that selects SQLite.
   */
  readonly databaseEngine?: "sqlite";
}

/** Optional admission-configuration flags, recorded only when `true`. */
const OPTIONAL_ADMISSION_CONFIGURATION_FLAGS = Object.freeze([
  "authoredSourceMaps",
  "nodeBuiltinImports",
  "attachmentHooks",
  "reactiveJournal",
] as const);

/** Optional admission-configuration flags whose default is on, recorded only when `false`. */
const DEFAULT_ON_ADMISSION_CONFIGURATION_FLAGS = Object.freeze([
  "runtimeTracking",
  "effectsAnalysis",
] as const);

/** Whether the admission runs effects analysis; the only reader of the flag. */
export function effectsAnalysisEnabledV1(configuration: AdmissionConfigurationV1): boolean {
  return configuration.effectsAnalysis !== false;
}

const ADMISSION_CONFIGURATION_KEYS = Object.freeze([
  "candidateDiscoveryMode",
  "defaultExecutor",
  "interpreterProfile",
  "ssr",
] as const);

/**
 * Parse the closed V1 admission-configuration value and return its frozen,
 * canonical field-order representation. Unknown or non-data fields refuse.
 */
export function parseAdmissionConfigurationV1(
  value: unknown,
): AdmissionConfigurationV1 | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;

  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const ownKeys = Reflect.ownKeys(value);
    if (
      ownKeys.length >
        ADMISSION_CONFIGURATION_KEYS.length +
          OPTIONAL_ADMISSION_CONFIGURATION_FLAGS.length +
          DEFAULT_ON_ADMISSION_CONFIGURATION_FLAGS.length +
          4 ||
      ownKeys.some(
        (key) =>
          typeof key !== "string" ||
          (key !== "catalogCss" &&
            key !== "commit" &&
            key !== "databaseEngine" &&
            key !== "routing" &&
            !DEFAULT_ON_ADMISSION_CONFIGURATION_FLAGS.includes(
              key as (typeof DEFAULT_ON_ADMISSION_CONFIGURATION_FLAGS)[number],
            ) &&
            !OPTIONAL_ADMISSION_CONFIGURATION_FLAGS.includes(
              key as (typeof OPTIONAL_ADMISSION_CONFIGURATION_FLAGS)[number],
            ) &&
            !ADMISSION_CONFIGURATION_KEYS.includes(
              key as (typeof ADMISSION_CONFIGURATION_KEYS)[number],
            )),
      )
    )
      return undefined;

    const descriptors = Object.getOwnPropertyDescriptors(value);
    for (const key of ADMISSION_CONFIGURATION_KEYS) {
      const descriptor = descriptors[key];
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
        return undefined;
      }
    }
    for (const key of OPTIONAL_ADMISSION_CONFIGURATION_FLAGS) {
      const flag = descriptors[key];
      if (
        flag !== undefined &&
        (!("value" in flag) || !flag.enumerable || typeof flag.value !== "boolean")
      )
        return undefined;
    }
    const tracking = descriptors.runtimeTracking;
    if (
      tracking !== undefined &&
      (!("value" in tracking) || !tracking.enumerable || tracking.value !== false)
    )
      return undefined;
    const effectsAnalysis = descriptors.effectsAnalysis;
    if (
      effectsAnalysis !== undefined &&
      (!("value" in effectsAnalysis) ||
        !effectsAnalysis.enumerable ||
        effectsAnalysis.value !== false)
    )
      return undefined;
    const maps = descriptors.authoredSourceMaps;
    const nodeBuiltins = descriptors.nodeBuiltinImports;
    const attachmentHooks = descriptors.attachmentHooks;
    const reactiveJournal = descriptors.reactiveJournal;
    const catalogCss = descriptors.catalogCss;
    if (
      catalogCss !== undefined &&
      (!("value" in catalogCss) ||
        !catalogCss.enumerable ||
        (catalogCss.value !== "prebuilt" && catalogCss.value !== "compiled"))
    )
      return undefined;
    const commit = descriptors.commit;
    if (
      commit !== undefined &&
      (!("value" in commit) || !commit.enumerable || commit.value !== "autocommit")
    )
      return undefined;
    const databaseEngine = descriptors.databaseEngine;
    if (
      databaseEngine !== undefined &&
      (!("value" in databaseEngine) ||
        !databaseEngine.enumerable ||
        databaseEngine.value !== "sqlite")
    )
      return undefined;
    let routing: RoutingConfigurationV1 | undefined;
    if (descriptors.routing !== undefined) {
      const descriptor = descriptors.routing;
      if (!("value" in descriptor) || !descriptor.enumerable) return undefined;
      routing = parseRoutingConfigurationV1(descriptor.value);
      if (routing === undefined) return undefined;
    }
    const record = value as Record<string, unknown>;
    const defaultExecutor = parseHostExecutorsV1(record.defaultExecutor);
    if (
      defaultExecutor === undefined ||
      (record.interpreterProfile !== "relaxed" && record.interpreterProfile !== "strict") ||
      typeof record.ssr !== "boolean" ||
      (record.candidateDiscoveryMode !== "nf" &&
        record.candidateDiscoveryMode !== "tailwind-scanner")
    )
      return undefined;

    return Object.freeze({
      defaultExecutor,
      interpreterProfile: record.interpreterProfile,
      ssr: record.ssr,
      candidateDiscoveryMode: record.candidateDiscoveryMode,
      ...(maps?.value === true ? { authoredSourceMaps: true } : {}),
      ...(nodeBuiltins?.value === true ? { nodeBuiltinImports: true } : {}),
      ...(attachmentHooks?.value === true ? { attachmentHooks: true } : {}),
      ...(tracking === undefined ? {} : { runtimeTracking: false as const }),
      ...(effectsAnalysis === undefined ? {} : { effectsAnalysis: false as const }),
      ...(reactiveJournal?.value === true ? { reactiveJournal: true } : {}),
      ...(catalogCss?.value === "compiled" ? { catalogCss: "compiled" as const } : {}),
      ...(routing === undefined ? {} : { routing }),
      ...(commit === undefined ? {} : { commit: "autocommit" as const }),
      ...(databaseEngine === undefined ? {} : { databaseEngine: "sqlite" as const }),
    });
  } catch {
    return undefined;
  }
}

/**
 * Parse the closed `{ directory, pages }` routing value. The directory must already be a
 * canonical project directory path (`isCanonicalProjectDirectoryPath`).
 */
export function parseRoutingConfigurationV1(value: unknown): RoutingConfigurationV1 | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || !keys.includes("directory") || !keys.includes("pages")) return undefined;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const directory = descriptors.directory!;
  const pages = descriptors.pages!;
  if (
    !("value" in directory) ||
    !directory.enumerable ||
    !("value" in pages) ||
    !pages.enumerable
  ) {
    return undefined;
  }
  if (!isCanonicalProjectDirectoryPath(directory.value)) return undefined;
  if (pages.value !== "files" && pages.value !== "explicit") return undefined;
  return Object.freeze({ directory: directory.value, pages: pages.value });
}

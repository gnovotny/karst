// Pi configuration for Helm. This module exposes metadata, never credentials or
// Pi's provider/model objects, and does not construct an AgentSession. Pi itself runs behind the
// service's Pi port (`pi-service.ts`): natively in the Pi Worker, in the browser runtime in process.
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { RuntimePaths } from "@karst/os";
import { nodeRuntimePaths } from "@karst/os/node";

import { PI_PROVIDER_ENVIRONMENT } from "./agent-provider-capabilities.js";
import { piService } from "./pi-service.js";
import type {
  ConfigurationOutcome,
  ConfigurationTarget,
  PiService,
  PiServiceCallOptions,
} from "./pi-service-operations.js";
import { PiWorkerEndedError } from "./pi-worker-host.js";
import { KARST_KEY_TEXT, type KarstKeyReason } from "@karst/helm/karst-keys";
import { KARST_REPLAY_PROVIDER_ID } from "@karst/chat/replay";

export type HelmConfigurationCode =
  | "invalid-input"
  | "unknown-provider"
  | "unsupported-login"
  | "store-unavailable"
  | "settings-overridden"
  | "settings-conflict"
  | "credential-conflict"
  | "credential-committed"
  | "operation-failed"
  | "guest-network-unavailable"
  | KarstKeyReason;

export class HelmConfigurationError extends Error {
  constructor(
    readonly code: HelmConfigurationCode,
    readonly committed = false,
    options?: ErrorOptions,
  ) {
    super(
      {
        "invalid-input": "The configuration selection is invalid.",
        "unknown-provider": "The provider is not in Pi's catalog.",
        "unsupported-login": "This provider does not support that login method.",
        "store-unavailable": "Pi configuration could not be read or saved.",
        "settings-overridden": "A project Pi setting overrides this global setting.",
        "settings-conflict":
          "Pi settings changed before this edit could be saved. Refresh and review the selection.",
        "credential-conflict":
          "The saved credential changed before this operation could finish. Refresh and review it.",
        "credential-committed": "The credential changed, but Pi could not refresh its local state.",
        "operation-failed": "Pi could not complete the configuration operation.",
        "guest-network-unavailable":
          "This runtime has no guest network relay, so this login or model cannot reach its " +
          "provider. Log in with an API key or choose another model.",
        ...KARST_KEY_TEXT,
      }[code],
      options,
    );
    this.name = "HelmConfigurationError";
  }
}

export interface HelmConfigurationPaths {
  readonly agentDir: string;
  readonly authPath: string;
  readonly modelsPath: string;
  readonly modelsStorePath: string;
}

export function helmConfigurationPaths(
  projectRoot: string,
  env: Readonly<Record<string, string | undefined>>,
  paths: RuntimePaths = nodeRuntimePaths,
): HelmConfigurationPaths {
  const root = resolve(projectRoot);
  const home = env.HOME || paths.homeDirectory();
  const configured = env.PI_CODING_AGENT_DIR;
  const agentDir = configured
    ? resolve(
        root,
        configured === "~"
          ? home
          : configured.startsWith("~/")
            ? join(home, configured.slice(2))
            : configured,
      )
    : join(home, ".pi", "agent");
  return {
    agentDir,
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    modelsStorePath: join(agentDir, "models-store.json"),
  };
}

/**
 * Pi under `env` has no credential source at all: no provider variable (`PI_PROVIDER_ENVIRONMENT`'s
 * names; its `PI_` prefix holds Pi's own settings, such as `PI_CODING_AGENT_DIR`) is set,
 * `auth.json` holds no entry and there is no `models.json`. Read without Pi, for the document's
 * first guess at the login step; `providerLoginRequired` over Pi's observation decides. A credential
 * Pi finds elsewhere (a cloud SDK's own files) is not seen here. An unreadable `auth.json` counts as
 * a source.
 */
export function noProviderCredentialSource(
  projectRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (PI_PROVIDER_ENVIRONMENT.names.some((name) => (env[name] ?? "") !== "")) return false;
  const { authPath, modelsPath } = helmConfigurationPaths(projectRoot, env);
  if (existsSync(modelsPath)) return false;
  let auth: string;
  try {
    auth = readFileSync(authPath, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
  try {
    return Object.keys(parseAuthStore(auth)).length === 0;
  } catch {
    return false;
  }
}

interface HelmProviderStatus {
  readonly id: string;
  readonly name: string;
  readonly login: readonly ("api_key" | "oauth")[];
  readonly savedCredential: "api_key" | "oauth" | null;
  /** Pi reports configured access, including environment and models.json keys. */
  readonly configured: boolean;
}
interface HelmModelStatus {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  readonly thinkingLevels: readonly string[];
}
interface HelmSettingStatus<T> {
  readonly global: T | null;
  readonly project: T | null;
  readonly effective: T | null;
  readonly source: "project" | "global" | "unset";
}
export interface HelmConfigurationObservation {
  readonly providers: readonly HelmProviderStatus[];
  readonly models: readonly HelmModelStatus[];
  readonly defaultModel: HelmSettingStatus<{ readonly provider: string; readonly modelId: string }>;
  readonly thinkingLevel: HelmSettingStatus<string>;
}

export interface HelmConfiguration {
  observe(): Promise<HelmConfigurationObservation>;
  login(
    provider: string,
    type: "api_key" | "oauth",
    interaction: Parameters<ModelRuntime["login"]>[2],
  ): Promise<HelmConfigurationObservation>;
  logout(provider: string, signal?: AbortSignal): Promise<HelmConfigurationObservation>;
  saveDefaults(
    input: {
      readonly provider: string;
      readonly modelId: string;
      readonly thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
    },
    expected?: {
      readonly model: { readonly provider: string; readonly modelId: string } | null;
      readonly thinking: string | null;
    },
  ): Promise<HelmConfigurationObservation>;
}

/**
 * A host restriction of Pi's catalog: the admitted (provider, login method) pairs and the admitted
 * models of those providers. Only karstbox supplies one; without it every
 * provider, method and model Pi knows is observed and usable, as before. Plain data, so it crosses
 * to wherever Pi runs.
 */
export interface HelmProviderPolicy {
  readonly logins: readonly (readonly [provider: string, method: "api_key" | "oauth"])[];
  /** Models of an admitted login's provider that are still refused: all of `provider`'s, or those on `api`. */
  readonly refusedModels: readonly { readonly provider: string; readonly api?: string }[];
  /**
   * Listed logins, providers whose models, and models (a provider's on `api`) that reach the
   * provider only over Node networking, when the runtime has none (the browser runtime, `[HUMAN]`
   * 2026-10-04). Each is refused with `guest-network-unavailable` rather than failing later as an
   * uncoded network error; a listed model is also not admitted.
   */
  readonly withoutNodeEgress?: Readonly<{
    logins: readonly (readonly [provider: string, method: "api_key" | "oauth"])[];
    providers: readonly string[];
    models?: readonly { readonly provider: string; readonly api: string }[];
  }>;
  /**
   * Login method choices the host makes: Pi's select prompt during a `provider` login that offers
   * `option` is answered with it and never shown.
   */
  readonly loginChoices?: readonly { readonly provider: string; readonly option: string }[];
}

/** Whether a policy admits a model: an admitted login's provider and no refusal of the model. */
export function policyAdmitsModel(
  policy: HelmProviderPolicy | undefined,
  model: { readonly provider: string; readonly id: string; readonly api: string },
): boolean {
  return (
    policy === undefined ||
    (policy.logins.some(([provider]) => provider === model.provider) &&
      !policy.refusedModels.some(
        (refused) =>
          refused.provider === model.provider &&
          (refused.api === undefined || refused.api === model.api),
      ) &&
      !modelNeedsMissingEgress(policy, model))
  );
}

/** `policy` without `karst-replay`'s login, so it admits no replay model (no replay is served). */
export function policyWithoutReplay(policy: HelmProviderPolicy): HelmProviderPolicy {
  return Object.freeze({
    ...policy,
    logins: Object.freeze(
      policy.logins.filter(([provider]) => provider !== KARST_REPLAY_PROVIDER_ID),
    ),
  });
}

/** Whether `policy.withoutNodeEgress` lists the model: it runs only over Node networking the runtime lacks. */
export function modelNeedsMissingEgress(
  policy: HelmProviderPolicy | undefined,
  model: { readonly provider: string; readonly api: string },
): boolean {
  return (
    policy?.withoutNodeEgress?.models?.some(
      (listed) => listed.provider === model.provider && listed.api === model.api,
    ) === true
  );
}

/**
 * Whether a model's turn needs Node networking the runtime lacks (`policy.withoutNodeEgress`): its
 * provider is subscription-only, or its saved credential is a listed subscription login (Pi would
 * also refresh that token directly with its provider). Reads only the credential's type from
 * `authPath`; a malformed store is an error.
 */
export async function modelNeedsNodeEgress(
  policy: HelmProviderPolicy | undefined,
  provider: string,
  authPath: string,
): Promise<boolean> {
  const without = policy?.withoutNodeEgress;
  if (without === undefined) return false;
  if (without.providers.includes(provider)) return true;
  const methods = without.logins
    .filter(([listed]) => listed === provider)
    .map(([, method]) => method);
  if (methods.length === 0) return false;
  let content: string | undefined;
  try {
    content = await readFile(authPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const saved = parseAuthStore(content)[provider] as
    | { readonly type: "api_key" | "oauth" }
    | undefined;
  return saved !== undefined && methods.includes(saved.type);
}

/** Pi's `auth.json` content as provider entries; a malformed store or credential throws. */
export function parseAuthStore(content: string | undefined): Record<string, unknown> {
  const parsed: unknown = content === undefined ? {} : JSON.parse(content.replace(/^\uFEFF/, ""));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("malformed auth store");
  for (const credential of Object.values(parsed)) {
    if (credential === null || typeof credential !== "object" || Array.isArray(credential))
      throw new Error("malformed credential");
    const item = credential as Record<string, unknown>;
    const valid =
      item.type === "api_key"
        ? (item.key === undefined || typeof item.key === "string") &&
          (item.env === undefined ||
            (item.env !== null &&
              typeof item.env === "object" &&
              !Array.isArray(item.env) &&
              Object.values(item.env).every((value) => typeof value === "string")))
        : item.type === "oauth" &&
          typeof item.access === "string" &&
          typeof item.refresh === "string" &&
          typeof item.expires === "number" &&
          Number.isFinite(item.expires);
    if (!valid) throw new Error("malformed credential");
  }
  return parsed as Record<string, unknown>;
}

/** Pi's automatic compaction settings for one model. */
export interface PiCompactionSettings {
  readonly enabled: boolean;
  readonly reserveTokens: number;
}

/**
 * Pi's compaction settings as a Pi session started in `projectRoot` under `env` resolves them: Pi's
 * own `SettingsManager` merge over the same files (`<agentDir>/settings.json`, then the project's
 * `.pi/settings.json`), per model through `compaction.modelOverrides`. The files are read once,
 * here, without Pi's lock (`settings.read`): Karst writes no compaction setting, and Pi's RPC
 * answers only `enabled` (`get_state`), not `reserveTokens`. Undefined when a settings file cannot
 * be read, is empty (Pi may be writing it) or does not parse; a model whose value is invalid
 * resolves undefined: Pi's own reading would fail or fall back, so the service does not guess.
 */
export async function readPiCompactionSettings(
  projectRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<
  | ((model: {
      readonly provider: string;
      readonly id: string;
    }) => Promise<PiCompactionSettings | undefined>)
  | undefined
> {
  const { agentDir } = helmConfigurationPaths(projectRoot, env);
  const files = await piService.call("settings.read", { agentDir, projectRoot });
  if (files === undefined) return undefined;
  return (model) =>
    piService
      .call("settings.compaction", { ...files, model: { provider: model.provider, id: model.id } })
      .catch(() => undefined);
}

/**
 * Pi's `images.blockImages` as a Pi session started in `projectRoot` under `env` resolves it, over
 * the same files {@link readPiCompactionSettings} reads: when on, Pi sends every model "Image
 * reading is disabled." in place of an image. Undefined when a settings file cannot be read.
 */
export async function readPiImagesBlocked(
  projectRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<boolean | undefined> {
  const { agentDir } = helmConfigurationPaths(projectRoot, env);
  const files = await piService.call("settings.read", { agentDir, projectRoot });
  if (files === undefined) return undefined;
  return piService.call("settings.blockImages", files).catch(() => undefined);
}

type ConfigurationOperation =
  | "configuration.observe"
  | "configuration.login"
  | "configuration.logout"
  | "configuration.saveDefaults";

/**
 * The error a configuration call throws when its request itself failed. A Pi Worker that ended
 * while it ran leaves a write unknown, so a write reports it as possibly committed; any other
 * request failure (Pi missing, the Worker not starting) ran nothing.
 */
function requestFailure(operation: ConfigurationOperation, error: unknown): HelmConfigurationError {
  const ended = error instanceof PiWorkerEndedError;
  switch (operation) {
    case "configuration.observe":
      return new HelmConfigurationError("store-unavailable");
    case "configuration.saveDefaults":
      return new HelmConfigurationError("store-unavailable", ended);
    case "configuration.login":
      return ended
        ? new HelmConfigurationError("credential-committed", true)
        : new HelmConfigurationError("operation-failed", false, { cause: error });
    case "configuration.logout":
      return ended
        ? new HelmConfigurationError("credential-committed", true)
        : new HelmConfigurationError("operation-failed");
  }
}

export function createHelmConfiguration(input: {
  readonly projectRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly runtimePaths?: RuntimePaths;
  readonly policy?: HelmProviderPolicy;
  /** The host's replay route (`createPiModelRuntime`). */
  readonly replayBaseUrl?: string;
  /** Whether a replay is served now; absent, always while `replayBaseUrl` is given. */
  readonly replayServed?: () => boolean;
  /** Where Pi runs; defaults to the platform's port (the Pi Worker natively). */
  readonly piService?: PiService;
}): HelmConfiguration {
  const pi = input.piService ?? piService;
  const root = resolve(input.projectRoot);
  const base = {
    root,
    paths: helmConfigurationPaths(root, input.env, input.runtimePaths),
    ...(input.policy === undefined ? {} : { policy: input.policy }),
  };
  const withReplay =
    input.replayBaseUrl === undefined ? base : { ...base, replayBaseUrl: input.replayBaseUrl };
  /** Each operation's target: with the replay route only while a replay is served. */
  const target = (): ConfigurationTarget => (input.replayServed?.() === false ? base : withReplay);
  const run = async (
    operation: ConfigurationOperation,
    request: ConfigurationTarget | (ConfigurationTarget & Record<string, unknown>),
    options?: PiServiceCallOptions,
  ): Promise<HelmConfigurationObservation> => {
    let outcome: ConfigurationOutcome;
    try {
      outcome = (await pi.call(operation, request as never, options)) as ConfigurationOutcome;
    } catch (error) {
      throw requestFailure(operation, error);
    }
    if (outcome.ok) return outcome.view;
    throw new HelmConfigurationError(
      outcome.code,
      outcome.committed,
      outcome.cause === undefined ? undefined : { cause: new Error(outcome.cause) },
    );
  };
  return {
    observe: () => run("configuration.observe", target()),
    login: (provider, type, interaction) =>
      run(
        "configuration.login",
        { ...target(), provider, type },
        {
          ...(interaction.signal === undefined ? {} : { signal: interaction.signal }),
          callbacks: {
            notify: (event: Parameters<typeof interaction.notify>[0]) => interaction.notify(event),
            prompt: (prompt: Parameters<typeof interaction.prompt>[0], signal: AbortSignal) =>
              interaction.prompt({ ...prompt, signal }),
          },
        },
      ),
    logout: (provider, signal) =>
      run(
        "configuration.logout",
        { ...target(), provider },
        signal === undefined ? undefined : { signal },
      ),
    saveDefaults: (selection, expected) =>
      run("configuration.saveDefaults", {
        ...target(),
        provider: selection.provider,
        modelId: selection.modelId,
        ...(selection.thinkingLevel === undefined
          ? {}
          : { thinkingLevel: selection.thinkingLevel }),
        ...(expected === undefined ? {} : { expected }),
      }),
  };
}

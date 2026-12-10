// The service's own Pi calls, as operations over cloneable inputs and results: Helm configuration
// (settings, models, auth status, login, logout, default writes), the models the classifier and next
// steps call, Pi's compaction settings, and the conversation store's list, replay and fork. They
// run where Pi is loaded, in the shared Pi Worker (`pi-worker.ts`, called through `pi-service.ts`).
//
// Each call re-reads Pi's files as the service did in process: a new `SettingsManager` and a new
// read-only `ModelRuntime` per operation, so a login or a `models.json` change applies to the next
// call. A caller's functions (login prompts, a test's fetch) are reached through the context.
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type {
  AgentSession,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

import {
  HelmConfigurationError,
  modelNeedsMissingEgress,
  parseAuthStore,
  policyAdmitsModel,
  type HelmConfigurationCode,
  type HelmConfigurationObservation,
  type HelmConfigurationPaths,
  type HelmProviderPolicy,
} from "./helm-configuration.js";
import { KARST_REPLAY_PROVIDER_ID } from "@karst/chat/replay";

import {
  registerKarstProvider,
  registerWithoutRefresh,
  staticOpenRouterCatalog,
} from "./karst-provider-config.js";
import { importPiLibrary, type PiLibrary } from "./pi-library.js";
import { shownMessages } from "./pi-rpc-mode.js";
import { replayProviderConfig } from "./replay-provider.js";

/** A revision record's Pi custom type (`/karst-page-record {token, revision}`). */
const REVISION_RECORD_CUSTOM_TYPE = "karst-revision";

type Model = NonNullable<ReturnType<ModelRuntime["getModel"]>>;
type ClassifierModel = Parameters<ModelRuntime["classify"]>[0];
type ClassifyResult = Awaited<ReturnType<ModelRuntime["classify"]>>;
type CompleteOptions = NonNullable<Parameters<ModelRuntime["completeSimple"]>[2]>;
type AuthInteraction = Parameters<ModelRuntime["login"]>[2];
type AuthPrompt = Parameters<AuthInteraction["prompt"]>[0];

/** What an operation can reach of its caller. */
export interface PiServiceContext {
  /** The caller's signal. */
  readonly signal: AbortSignal;
  /** Whether the caller passed the function `name`. */
  has(name: string): boolean;
  /** Calls the caller's function `name`; `signal` withdraws that one call. */
  callback(name: string, argument: unknown, signal?: AbortSignal): Promise<unknown>;
}

/** The caller's functions an operation may call by name; each takes one cloneable argument. */
export type PiServiceCallbacks = Readonly<
  Record<string, (argument: never, signal: AbortSignal) => unknown>
>;

export interface PiServiceCallOptions {
  readonly signal?: AbortSignal;
  readonly callbacks?: PiServiceCallbacks;
}

/**
 * The one HTTP exchange of a classify call. `requested` is whether Pi sent a request at all;
 * `sent` is its body when that was text.
 */
export interface ClassifierExchange {
  readonly requested: boolean;
  readonly sent: string | null;
  readonly status: number | null;
  readonly response: string | null;
}

/** Pi's models over one agent directory, as the classifier and next steps call them. */
export interface PiModels {
  getModel(provider: string, id: string): Promise<Model | undefined>;
  getModelOfType(
    type: "classifier",
    provider: string,
    id: string,
  ): Promise<ClassifierModel | undefined>;
  checkAuth(provider: string): Promise<Awaited<ReturnType<ModelRuntime["checkAuth"]>>>;
  /** Pi's `classify` with its HTTP exchange recorded; `fetch` replaces the transport (tests). */
  classify(
    model: ClassifierModel,
    context: Parameters<ModelRuntime["classify"]>[1],
    options: {
      readonly signal?: AbortSignal;
      readonly maxRetries?: number;
      readonly fetch?: typeof globalThis.fetch;
    },
  ): Promise<{ readonly result: ClassifyResult; readonly exchange: ClassifierExchange }>;
  completeSimple(
    model: Model,
    context: Parameters<ModelRuntime["completeSimple"]>[1],
    options?: CompleteOptions,
  ): ReturnType<ModelRuntime["completeSimple"]>;
}

/** The service's Pi calls: each operation by name, or Pi's models over one agent directory. */
export interface PiService {
  call<K extends PiServiceOperation>(
    operation: K,
    input: PiServiceInput<K>,
    options?: PiServiceCallOptions,
  ): Promise<PiServiceOutput<K>>;
  models(paths: HelmConfigurationPaths): Promise<PiModels>;
}

// ---------------------------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------------------------

/** Read-only credential port: Pi's public `readStoredCredential` parses auth.json without creating it. */
function readOnlyCredentials(path: string, { readStoredCredential }: PiLibrary) {
  let providerIds: readonly string[] = [];
  return {
    setProviderIds(ids: readonly string[]) {
      providerIds = ids;
    },
    async read(providerId: string) {
      return readStoredCredential(providerId, path);
    },
    async list() {
      return providerIds.flatMap((providerId) => {
        const credential = readStoredCredential(providerId, path);
        return credential === undefined ? [] : [{ providerId, type: credential.type }];
      });
    },
    async modify(): Promise<never> {
      throw new HelmConfigurationError("store-unavailable");
    },
    async delete(): Promise<never> {
      throw new HelmConfigurationError("store-unavailable");
    },
  };
}

/**
 * Pi's models over the user's `auth.json` and `models.json`, offline, with `karst` registered
 * (`karst-provider-config.ts`) from Pi's static `openrouter` catalog, and `karst-replay` at
 * `replayBaseUrl` when the host serves a replay (`replay-provider.ts`). A read-only runtime never
 * writes `auth.json`, so it cannot race Pi's own credential writes; it re-reads the file on each
 * lookup.
 */
export async function createPiModelRuntime(
  paths: HelmConfigurationPaths,
  write = false,
  replayBaseUrl?: string,
): Promise<ModelRuntime> {
  const pi = await importPiLibrary();
  const credentials = write ? undefined : readOnlyCredentials(paths.authPath, pi);
  const runtime = await pi.ModelRuntime.create({
    authPath: paths.authPath,
    modelsPath: paths.modelsPath,
    modelsStorePath: paths.modelsStorePath,
    ...(credentials === undefined ? {} : { credentials }),
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  registerKarstProvider(runtime, await staticOpenRouterCatalog(pi.ModelRuntime));
  if (replayBaseUrl !== undefined)
    registerWithoutRefresh(runtime, KARST_REPLAY_PROVIDER_ID, replayProviderConfig(replayBaseUrl));
  credentials?.setProviderIds(runtime.getProviders().map((provider) => provider.id));
  return runtime;
}

/** `runtime` as the service's models port; its classify records the one request Pi sends. */
export function piModelsOver(runtime: ModelRuntime): PiModels {
  return Object.freeze({
    getModel: async (provider: string, id: string) => runtime.getModel(provider, id),
    getModelOfType: async (type: "classifier", provider: string, id: string) =>
      runtime.getModelOfType(type, provider, id),
    checkAuth: (provider: string) => runtime.checkAuth(provider),
    async classify(model, context, options) {
      // Pi's one request, as sent and answered; headers carry the credential and are never kept.
      let requested = false;
      let sent: string | null = null;
      let status: number | null = null;
      let response: string | null = null;
      const transport = options.fetch ?? globalThis.fetch;
      const recordingFetch = async (
        url: string | URL | Request,
        init?: RequestInit,
      ): Promise<Response> => {
        requested = true;
        sent = typeof init?.body === "string" ? init.body : null;
        const answer = await transport(url, { ...init, cache: "no-store", redirect: "error" });
        status = answer.status;
        response = await answer.text();
        return new Response(response, {
          status: answer.status,
          statusText: answer.statusText,
          headers: answer.headers,
        });
      };
      const result = await runtime.classify(model, context, {
        fetch: recordingFetch as typeof globalThis.fetch,
        ...(options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      return { result, exchange: { requested, sent, status, response } };
    },
    completeSimple: (model, context, options) => runtime.completeSimple(model, context, options),
  } satisfies PiModels);
}

/** A cloneable form of a fetch request and its answer, for a fetch the caller supplies. */
export interface RelayedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: string | null;
  readonly cache?: RequestCache;
  readonly redirect?: RequestRedirect;
}
export interface RelayedResponse {
  readonly status: number;
  readonly statusText: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: string;
}

/** A fetch that sends each request to the caller's `fetch` callback. Text bodies only. */
function relayedFetch(context: PiServiceContext): typeof globalThis.fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const answer = (await context.callback(
      "fetch",
      {
        url: request.url,
        method: request.method,
        headers: [...request.headers],
        body: init?.body === undefined || init.body === null ? null : await request.text(),
        ...(init?.cache === undefined ? {} : { cache: init.cache }),
        ...(init?.redirect === undefined ? {} : { redirect: init.redirect }),
      } satisfies RelayedRequest,
      init?.signal ?? undefined,
    )) as RelayedResponse;
    return new Response(answer.body, {
      status: answer.status,
      statusText: answer.statusText,
      headers: [...answer.headers.map(([name, value]) => [name, value] as [string, string])],
    });
  };
}

async function modelsAt(paths: HelmConfigurationPaths): Promise<PiModels> {
  return piModelsOver(await createPiModelRuntime(paths));
}

// ---------------------------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------------------------

/** Where a configuration operation reads and writes: the project root and Pi's files. */
export interface ConfigurationTarget {
  readonly root: string;
  readonly paths: HelmConfigurationPaths;
  readonly policy?: HelmProviderPolicy;
  /** The host's replay route, when it serves one: `observe` lists `karst-replay`'s model. */
  readonly replayBaseUrl?: string;
}

/** A configuration operation's answer; a failure is the error the caller throws. */
export type ConfigurationOutcome =
  | { readonly ok: true; readonly view: HelmConfigurationObservation }
  | {
      readonly ok: false;
      readonly code: HelmConfigurationCode;
      readonly committed: boolean;
      /** Pi's own error message, the cause a failed login shows. */
      readonly cause?: string;
    };

type GlobalField = "defaultProvider" | "defaultModel" | "defaultThinkingLevel";
type PiSettingsStorage = {
  withLock(
    scope: "global" | "project",
    fn: (current: string | undefined) => string | undefined,
  ): void;
};
type PiAuthStorage = {
  withLock<T>(fn: (content: string | undefined) => { result: T; next?: string }): T;
  withLockAsync<T>(
    fn: (content: string | undefined) => Promise<{ result: T; next?: string }>,
    options?: { signal?: AbortSignal },
  ): Promise<T>;
};

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

// Pi 1.7.0's supported levels are defined by reasoning and thinkingLevelMap. Keep this
// metadata projection aligned with pi-ai/compat getSupportedThinkingLevels; no provider heuristics.
function thinkingLevels(model: Model): string[] {
  if (!model.reasoning) return ["off"];
  return THINKING_LEVELS.filter((level) => {
    const mapped =
      model.thinkingLevelMap?.[level as keyof NonNullable<typeof model.thinkingLevelMap>];
    return mapped !== null && ((level !== "xhigh" && level !== "max") || mapped !== undefined);
  });
}

function setting<T>(global: T | undefined, project: T | undefined) {
  return {
    global: global ?? null,
    project: project ?? null,
    effective: project ?? global ?? null,
    source:
      project !== undefined
        ? ("project" as const)
        : global !== undefined
          ? ("global" as const)
          : ("unset" as const),
  };
}

function validId(value: string): boolean {
  return value.length > 0 && value.length <= 1024 && !value.includes("\0");
}

function findConfigurationError(error: unknown): HelmConfigurationError | undefined {
  let current = error;
  for (let depth = 0; depth < 4; depth++) {
    if (current instanceof HelmConfigurationError) return current;
    if (!(current instanceof Error)) return undefined;
    current = current.cause;
  }
  return undefined;
}

/** Pi's AuthStorage owns both persistence and its file lock. Compare the observed target inside
 * that lock, before Pi's modify/delete callback can rewrite auth.json. */
function guardPiCredentialWrite(
  runtime: ModelRuntime,
  providerId: string,
  expected: string | undefined,
): { readonly writeStarted: boolean } {
  const privateRuntime = runtime as unknown as {
    credentials?: { store?: { storage?: PiAuthStorage } };
  };
  const store = privateRuntime.credentials?.store;
  const storage = store?.storage;
  if (storage?.withLock === undefined || storage.withLockAsync === undefined)
    throw new HelmConfigurationError("store-unavailable");
  let baseline = expected;
  try {
    storage.withLock((content) => {
      if (JSON.stringify(parseAuthStore(content)[providerId]) !== baseline)
        throw new HelmConfigurationError("credential-conflict");
      return { result: undefined };
    });
  } catch (error) {
    if (error instanceof HelmConfigurationError) throw error;
    throw new HelmConfigurationError("store-unavailable");
  }
  let writeStarted = false;
  store!.storage = {
    withLock: (fn) => storage.withLock(fn),
    withLockAsync: (fn, options) =>
      storage.withLockAsync(async (content) => {
        let current: Record<string, unknown>;
        try {
          current = parseAuthStore(content);
        } catch {
          throw new HelmConfigurationError("store-unavailable", writeStarted);
        }
        if (JSON.stringify(current[providerId]) !== baseline)
          throw new HelmConfigurationError("credential-conflict", writeStarted);
        const result = await fn(content);
        if (result.next !== undefined) {
          writeStarted = true;
          try {
            baseline = JSON.stringify(parseAuthStore(result.next)[providerId]);
          } catch {
            throw new HelmConfigurationError("store-unavailable", true);
          }
        }
        return result;
      }, options),
  };
  return {
    get writeStarted() {
      return writeStarted;
    },
  };
}

/** Pi 1.7.0's SettingsManager owns the file lock and field-scoped merge. Guard target fields
 * inside that lock so a separate process cannot replace an observed value before Pi writes it. */
export function guardPiSettingsWrite(
  manager: SettingsManager,
  baseline: Partial<Record<GlobalField, unknown>>,
): void {
  const privateManager = manager as unknown as { storage?: PiSettingsStorage };
  const storage = privateManager.storage;
  if (storage?.withLock === undefined) throw new HelmConfigurationError("store-unavailable");
  let writes = 0;
  let conflicted = false;
  privateManager.storage = {
    withLock(scope, fn) {
      storage.withLock(scope, (current) => {
        if (scope === "global") {
          if (conflicted) throw new HelmConfigurationError("settings-conflict", writes > 0);
          let fields: Record<string, unknown>;
          try {
            const parsed: unknown =
              current === undefined ? {} : JSON.parse(current.replace(/^\uFEFF/, ""));
            if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
              throw new Error("invalid settings");
            fields = parsed as Record<string, unknown>;
          } catch {
            throw new HelmConfigurationError("store-unavailable", writes > 0);
          }
          for (const field of Object.keys(baseline) as GlobalField[]) {
            const value = fields[field];
            const valid =
              value === undefined ||
              (field === "defaultThinkingLevel"
                ? typeof value === "string" && THINKING_LEVELS.includes(value)
                : typeof value === "string" && validId(value));
            if (!valid) throw new HelmConfigurationError("store-unavailable", writes > 0);
            if (JSON.stringify(fields[field] ?? null) !== JSON.stringify(baseline[field] ?? null)) {
              conflicted = true;
              throw new HelmConfigurationError("settings-conflict", writes > 0);
            }
          }
        }
        const next = fn(current);
        if (scope === "global" && next !== undefined) {
          writes++;
          const saved = JSON.parse(next) as Record<string, unknown>;
          for (const field of Object.keys(baseline) as GlobalField[])
            baseline[field] = saved[field];
        }
        return next;
      });
    },
  };
}

/** The policy's checks over one target; without a policy everything Pi knows is admitted. */
function admission(policy: HelmProviderPolicy | undefined) {
  return {
    login: (providerId: string, method: "api_key" | "oauth"): boolean =>
      policy === undefined ||
      policy.logins.some(([provider, admitted]) => provider === providerId && admitted === method),
    provider: (providerId: string): boolean =>
      policy === undefined || policy.logins.some(([provider]) => provider === providerId),
    model: (model: { readonly provider: string; readonly id: string; readonly api: string }) =>
      policyAdmitsModel(policy, model),
  };
}

async function settingsAt(pi: PiLibrary, target: ConfigurationTarget): Promise<SettingsManager> {
  const manager = pi.SettingsManager.create(target.root, target.paths.agentDir);
  if (manager.drainErrors().length > 0) throw new HelmConfigurationError("store-unavailable");
  return manager;
}

async function observe(
  target: ConfigurationTarget,
  onAuth?: (current: Record<string, unknown>) => void,
): Promise<HelmConfigurationObservation> {
  const admits = admission(target.policy);
  try {
    const manager = await settingsAt(await importPiLibrary(), target);
    // Pi's one-off reader intentionally converts malformed auth storage to "not configured".
    // Detect that case before projecting metadata so it cannot silently succeed wrong.
    let observedAuth: Record<string, unknown> = {};
    try {
      const content = await readFile(target.paths.authPath, "utf8");
      observedAuth = parseAuthStore(content);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    onAuth?.(observedAuth);
    const runtime = await createPiModelRuntime(target.paths, false, target.replayBaseUrl);
    const global = manager.getGlobalSettings();
    const project = manager.getProjectSettings();
    const stored = new Map(
      (await runtime.listCredentials({ signal: new AbortController().signal })).map((entry) => [
        entry.providerId,
        entry.type,
      ]),
    );
    const known = runtime.getModels();
    const modelSetting = (value: typeof global) => {
      const provider = value.defaultProvider,
        modelId = value.defaultModel;
      return provider && modelId ? { provider, modelId } : undefined;
    };
    return {
      providers: await Promise.all(
        runtime
          .getProviders()
          // `karst-replay` is no provider a person connects: no row, so it never counts as a
          // login (`providerLoginRequired`) or a default's credential; its model is listed.
          .filter(
            (provider) => provider.id !== KARST_REPLAY_PROVIDER_ID && admits.provider(provider.id),
          )
          .map(async (provider) => ({
            id: provider.id,
            name: provider.name,
            login: (
              [
                ...(provider.auth.oauth?.login ? ["oauth"] : []),
                ...(provider.auth.apiKey?.login ? ["api_key"] : []),
              ] as ("api_key" | "oauth")[]
            ).filter((method) => admits.login(provider.id, method)),
            savedCredential: stored.get(provider.id) ?? null,
            // Pi's availability check recognizes configured key commands without executing them;
            // it also checks ambient credentials without refreshing OAuth or model catalogs.
            configured:
              stored.has(provider.id) || (await runtime.checkAuth(provider.id)) !== undefined,
          })),
      ),
      models: known.filter(admits.model).map((model) => ({
        provider: model.provider,
        id: model.id,
        name: model.name,
        thinkingLevels: thinkingLevels(model),
      })),
      defaultModel: setting(modelSetting(global), modelSetting(project)),
      thinkingLevel: setting(global.defaultThinkingLevel, project.defaultThinkingLevel),
    };
  } catch (error) {
    if (error instanceof HelmConfigurationError) throw error;
    throw new HelmConfigurationError("store-unavailable");
  }
}

function providerOf(runtime: ModelRuntime, id: string) {
  if (!validId(id)) throw new HelmConfigurationError("invalid-input");
  const found = runtime.getProvider(id);
  if (found === undefined) throw new HelmConfigurationError("unknown-provider");
  return found;
}

function failed(error: HelmConfigurationError, cause?: unknown): ConfigurationOutcome {
  return {
    ok: false,
    code: error.code,
    committed: error.committed,
    ...(cause instanceof Error ? { cause: cause.message } : {}),
  };
}

async function observeOperation(target: ConfigurationTarget): Promise<ConfigurationOutcome> {
  try {
    return { ok: true, view: await observe(target) };
  } catch (error) {
    return failed(error as HelmConfigurationError);
  }
}

async function loginOperation(
  input: ConfigurationTarget & { readonly provider: string; readonly type: "api_key" | "oauth" },
  context: PiServiceContext,
): Promise<ConfigurationOutcome> {
  const { provider: providerId, type, policy } = input;
  if (type !== "api_key" && type !== "oauth")
    return failed(new HelmConfigurationError("invalid-input"));
  const admits = admission(policy);
  let changed = false;
  let credentialWrite: { readonly writeStarted: boolean } | undefined;
  let pi: PiLibrary | undefined;
  try {
    let expected: string | undefined;
    // A Pi that cannot load fails here, as an unreadable configuration.
    await observe(input, (current) => {
      expected = JSON.stringify(current[providerId]);
    });
    pi = await importPiLibrary();
    const manager = await settingsAt(pi, input);
    const runtime = await createPiModelRuntime(input.paths, true);
    const selected = providerOf(runtime, providerId);
    if (!admits.login(providerId, type)) throw new HelmConfigurationError("unsupported-login");
    if (
      policy?.withoutNodeEgress?.logins.some(
        ([provider, method]) => provider === providerId && method === type,
      )
    )
      throw new HelmConfigurationError("guest-network-unavailable");
    if (type === "api_key" ? !selected.auth.apiKey?.login : !selected.auth.oauth?.login)
      throw new HelmConfigurationError("unsupported-login");
    credentialWrite = guardPiCredentialWrite(runtime, providerId, expected);
    // Prompts and notices relay to the caller, which owns the visitor's login attempt.
    const interaction: AuthInteraction = {
      signal: context.signal,
      notify(event) {
        void context.callback("notify", event).catch(() => undefined);
      },
      prompt(prompt) {
        const { signal, ...shown } = prompt as AuthPrompt & { signal?: AbortSignal };
        const choice =
          shown.type === "select"
            ? policy?.loginChoices?.find(
                (listed) =>
                  listed.provider === providerId &&
                  shown.options.some((option) => option.id === listed.option),
              )
            : undefined;
        if (choice !== undefined) return Promise.resolve(choice.option);
        return context.callback("prompt", shown, signal) as Promise<string>;
      },
    };
    // Security FILE/COMMENT: no end-to-end test proves the entered key stays out of `karst start` stdout and the page.
    // Sign in with ChatGPT registers this installation by the device ID Pi's own login passes,
    // named Karst. Pi also sends the name as the Codex login's `originator`, which stays Pi's.
    await runtime.login(providerId, type, interaction, {
      getDeviceId: () => manager.getOrCreateDeviceId(),
      ...(providerId === "openai" ? { agentName: "Karst" } : {}),
    });
    changed = true;
    return { ok: true, view: await observe(input) };
  } catch (error) {
    if (pi !== undefined && error instanceof pi.CredentialSynchronizationError)
      return failed(new HelmConfigurationError("credential-committed", true));
    if (changed || credentialWrite?.writeStarted)
      return failed(new HelmConfigurationError("credential-committed", true));
    const known = findConfigurationError(error);
    if (known) return failed(known);
    // Pi's own error is the cause a failed login's `done` event shows (helm-management.ts).
    return failed(new HelmConfigurationError("operation-failed"), error);
  }
}

async function logoutOperation(
  input: ConfigurationTarget & { readonly provider: string },
  context: PiServiceContext,
): Promise<ConfigurationOutcome> {
  const providerId = input.provider;
  let changed = false;
  let credentialWrite: { readonly writeStarted: boolean } | undefined;
  let pi: PiLibrary | undefined;
  try {
    let expected: string | undefined;
    await observe(input, (current) => {
      expected = JSON.stringify(current[providerId]);
    });
    pi = await importPiLibrary();
    await settingsAt(pi, input);
    const runtime = await createPiModelRuntime(input.paths, true);
    providerOf(runtime, providerId);
    credentialWrite = guardPiCredentialWrite(runtime, providerId, expected);
    await runtime.logout(providerId, { signal: context.signal });
    changed = true;
    return { ok: true, view: await observe(input) };
  } catch (error) {
    if (pi !== undefined && error instanceof pi.CredentialSynchronizationError)
      return failed(new HelmConfigurationError("credential-committed", true));
    if (changed || credentialWrite?.writeStarted)
      return failed(new HelmConfigurationError("credential-committed", true));
    const known = findConfigurationError(error);
    if (known) return failed(known);
    return failed(new HelmConfigurationError("operation-failed"));
  }
}

async function saveDefaultsOperation(
  input: ConfigurationTarget & {
    readonly provider: string;
    readonly modelId: string;
    readonly thinkingLevel?: string;
    readonly expected?: {
      readonly model: { readonly provider: string; readonly modelId: string } | null;
      readonly thinking: string | null;
    };
  },
): Promise<ConfigurationOutcome> {
  const { provider: providerId, modelId, thinkingLevel, expected, policy } = input;
  if (
    !validId(providerId) ||
    !validId(modelId) ||
    (thinkingLevel !== undefined && !THINKING_LEVELS.includes(thinkingLevel)) ||
    // A replay's model lives only while its project holds the replay file: a saved default would
    // outlast it (karstbox keeps Pi's settings across Reset) and launch later chats on nothing.
    providerId === KARST_REPLAY_PROVIDER_ID
  )
    return failed(new HelmConfigurationError("invalid-input"));
  const admits = admission(policy);
  let writeStarted = false;
  try {
    await observe(input);
    const runtime = await createPiModelRuntime(input.paths);
    providerOf(runtime, providerId);
    const chosen = runtime.getModel(providerId, modelId);
    if (
      chosen !== undefined &&
      (policy?.withoutNodeEgress?.providers.includes(chosen.provider) === true ||
        modelNeedsMissingEgress(policy, chosen))
    )
      throw new HelmConfigurationError("guest-network-unavailable");
    if (
      chosen === undefined ||
      !admits.model(chosen) ||
      (thinkingLevel !== undefined && !thinkingLevels(chosen).includes(thinkingLevel))
    )
      throw new HelmConfigurationError("invalid-input");
    const manager = await settingsAt(await importPiLibrary(), input);
    const project = manager.getProjectSettings();
    if (
      project.defaultProvider !== undefined ||
      project.defaultModel !== undefined ||
      (thinkingLevel !== undefined && project.defaultThinkingLevel !== undefined)
    )
      throw new HelmConfigurationError("settings-overridden");
    const initial = manager.getGlobalSettings();
    const model = expected?.model ?? null;
    guardPiSettingsWrite(manager, {
      defaultProvider: expected === undefined ? initial.defaultProvider : model?.provider,
      defaultModel: expected === undefined ? initial.defaultModel : model?.modelId,
      ...(thinkingLevel === undefined
        ? {}
        : {
            defaultThinkingLevel:
              expected === undefined ? initial.defaultThinkingLevel : expected.thinking,
          }),
    });
    writeStarted = true;
    manager.setDefaultModelAndProvider(providerId, modelId);
    if (thinkingLevel !== undefined)
      manager.setDefaultThinkingLevel(
        thinkingLevel as Parameters<SettingsManager["setDefaultThinkingLevel"]>[0],
      );
    await manager.flush();
    const errors = manager.drainErrors();
    if (errors.length > 0) {
      const conflict = errors.find(
        ({ error }) =>
          error instanceof HelmConfigurationError && error.code === "settings-conflict",
      )?.error;
      if (conflict instanceof HelmConfigurationError) throw conflict;
      throw new HelmConfigurationError("store-unavailable", true);
    }
    const view = await observe(input);
    if (
      view.defaultModel.global?.provider !== providerId ||
      view.defaultModel.global.modelId !== modelId ||
      (thinkingLevel !== undefined && view.thinkingLevel.global !== thinkingLevel)
    )
      throw new HelmConfigurationError("store-unavailable", true);
    return { ok: true, view };
  } catch (error) {
    if (error instanceof HelmConfigurationError && error.code === "settings-conflict")
      return failed(error);
    if (writeStarted) return failed(new HelmConfigurationError("store-unavailable", true));
    if (error instanceof HelmConfigurationError) return failed(error);
    return failed(new HelmConfigurationError("store-unavailable"));
  }
}

// ---------------------------------------------------------------------------------------------
// Compaction settings
// ---------------------------------------------------------------------------------------------

/** The two settings files a Pi session merges: the agent directory's and the project's. */
export interface PiSettingsFiles {
  readonly global: string | undefined;
  readonly project: string | undefined;
}

/** Pi's settings over the two files' text, never written. */
async function settingsOver(files: PiSettingsFiles): Promise<SettingsManager> {
  const pi = await importPiLibrary();
  return pi.SettingsManager.fromStorage({
    withLock(scope, read) {
      if (read(scope === "global" ? files.global : files.project) !== undefined)
        throw new Error("Pi's settings are read only here");
    },
  });
}

/**
 * The files a session in `projectRoot` reads (`<agentDir>/settings.json`, the project's
 * `.pi/settings.json`), read without Pi's lock: `SettingsManager.create` takes a `proper-lockfile`
 * lock and spins synchronously while Pi holds it, and a read only needs the bytes. Undefined when a
 * file cannot be read, is empty (Pi empties it before writing it) or does not parse.
 */
async function readSettingsOperation(input: {
  readonly agentDir: string;
  readonly projectRoot: string;
}): Promise<PiSettingsFiles | undefined> {
  const pi = await importPiLibrary();
  const contents = async (path: string): Promise<string | undefined> => {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    if (text === "") throw new Error("Pi's settings file is empty");
    return text;
  };
  let files: PiSettingsFiles;
  try {
    const [global, project] = await Promise.all([
      contents(join(resolve(input.agentDir), "settings.json")),
      contents(join(resolve(input.projectRoot), pi.CONFIG_DIR_NAME, "settings.json")),
    ]);
    files = { global, project };
  } catch {
    return undefined;
  }
  return (await settingsOver(files)).drainErrors().length > 0 ? undefined : files;
}

/** Pi's compaction settings for one model over files {@link readSettingsOperation} read. */
async function compactionOperation(
  input: PiSettingsFiles & { readonly model: { readonly provider: string; readonly id: string } },
): Promise<{ readonly enabled: boolean; readonly reserveTokens: number } | undefined> {
  try {
    const settings = (await settingsOver(input)).getCompactionSettings(input.model);
    return { enabled: settings.enabled, reserveTokens: settings.reserveTokens };
  } catch {
    return undefined;
  }
}

/** Pi's `images.blockImages` over files {@link readSettingsOperation} read. */
async function blockImagesOperation(input: PiSettingsFiles): Promise<boolean | undefined> {
  try {
    return (await settingsOver(input)).getBlockImages();
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Conversation store
// ---------------------------------------------------------------------------------------------

/** Pi's session list of `directory` for `root`, without the sessions' whole text. */
async function listSessionsOperation(input: { readonly root: string; readonly directory: string }) {
  const { SessionManager } = await importPiLibrary();
  return (await SessionManager.list(input.root, input.directory)).map((session) => ({
    path: session.path,
    id: session.id,
    cwd: session.cwd,
    ...(session.name === undefined ? {} : { name: session.name }),
    ...(session.parentSessionPath === undefined
      ? {}
      : { parentSessionPath: session.parentSessionPath }),
    created: session.created,
    modified: session.modified,
    firstMessage: session.firstMessage,
  }));
}

/** Pi's branch writer creates the fork in the project store without touching the parent. */
async function branchSessionOperation(input: {
  readonly projectRoot: string;
  readonly directory: string;
  readonly parent: { readonly id: string; readonly path: string };
  readonly entryId: string;
}): Promise<{ readonly id: string; readonly path: string; readonly editorText: string }> {
  const { directory } = input;
  const { SessionManager } = await importPiLibrary();
  const parent = SessionManager.open(input.parent.path, directory, input.projectRoot);
  if (
    parent.getHeader()?.id !== input.parent.id ||
    resolve(parent.getHeader()?.cwd ?? "") !== resolve(input.projectRoot)
  ) {
    throw new Error("parent conversation identity changed before fork");
  }
  const selected = parent.getEntry(input.entryId);
  if (selected?.type !== "message" || selected.message.role !== "user") {
    throw new Error("fork entry is not a user message in the selected conversation");
  }
  const content = selected.message.content;
  const editorText =
    typeof content === "string"
      ? content
      : content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n");
  // The branch ends above the message's own revision record and the system message Pi may save
  // after it (a changed system prompt, as on the first prompt; Pi re-emits it on the fork's next
  // prompt): a fork's next message whose record fails then has none, rather than this message's.
  let at = selected.parentId;
  let above = at === null ? undefined : parent.getEntry(at);
  while (
    (above?.type === "custom" && above.customType === REVISION_RECORD_CUSTOM_TYPE) ||
    (above?.type === "message" && above.message.role === "system")
  ) {
    at = above.parentId;
    above = at === null ? undefined : parent.getEntry(at);
  }
  const branch =
    at === null
      ? SessionManager.create(input.projectRoot, directory, { parentSession: input.parent.path })
      : parent;
  const path = at === null ? branch.getSessionFile() : branch.createBranchedSession(at);
  if (path === undefined) throw new Error("Pi did not create a fork path");
  // Pi defers file creation when the branch has no assistant message. Exact child launch needs a
  // concrete header/path, so persist the SessionManager-produced entries before spawning.
  if (!existsSync(path)) {
    const header = branch.getHeader();
    if (header === null) throw new Error("Pi did not produce a fork header");
    await writeFile(
      path,
      `${[header, ...branch.getEntries()].map((entry) => JSON.stringify(entry)).join("\n")}\n`,
      { flag: "wx", mode: 0o600 },
    );
  }
  const verified = SessionManager.open(path, directory, input.projectRoot);
  if (verified.getSessionId() !== branch.getSessionId())
    throw new Error("fork file identity differs from Pi's branch");
  return { id: branch.getSessionId(), path, editorText };
}

/**
 * How long showing a stored conversation waits for Pi's saved catalog: its lock may be held, or the
 * Worker's thread busy importing Karst's extension.
 */
const STORED_CATALOG_DEADLINE_MS = 3000;

/**
 * Pi's `getContextUsage` for a session that is not running: Pi's own method over the stored branch
 * and its model, because Pi's package exports neither the estimate nor the rule that a count from
 * before a compaction is unknown. The method reads only the members given here. The model's provider
 * is refreshed offline first, as a conversation's runtime is: its catalog in `models-store.json`
 * adds models and changes windows (Pi creates that file when it is missing). Undefined when Pi
 * reports none or knows no such model, and when the catalog read passes its deadline or anything
 * fails: the conversation shows without it.
 */
async function storedContextUsage(
  manager: SessionManager,
  context: ReturnType<SessionManager["buildSessionContext"]>,
  paths: HelmConfigurationPaths,
  replayBaseUrl: string | undefined,
): Promise<ReturnType<AgentSession["getContextUsage"]>> {
  if (context.model === null) return undefined;
  try {
    const { AgentSession } = await importPiLibrary();
    const runtime = await createPiModelRuntime(paths, false, replayBaseUrl);
    const refreshed = await runtime.refresh({
      allowNetwork: false,
      providers: [context.model.provider],
      signal: AbortSignal.timeout(STORED_CATALOG_DEADLINE_MS),
    });
    if (refreshed.aborted) return undefined;
    const model = runtime.getModel(context.model.provider, context.model.modelId);
    const session = Object.assign(Object.create(AgentSession.prototype) as object, {
      sessionManager: manager,
      agent: { state: { model, messages: context.messages } },
      _modelRuntime: runtime,
    }) as unknown as AgentSession;
    return session.getContextUsage();
  } catch {
    return undefined;
  }
}

/**
 * A stored conversation read without starting Pi's agent: its context, name, tree and context
 * usage, whose model is looked up over Pi's files at `paths`. The file is parsed in memory by Pi's
 * in-memory SessionManager: a read never writes it (a persisting manager would write a header into
 * an empty file and rewrite an older session version). A file without its header throws.
 */
async function readSessionOperation(input: {
  readonly projectRoot: string;
  readonly path: string;
  readonly id: string;
  readonly paths: HelmConfigurationPaths;
  readonly replayBaseUrl?: string;
}) {
  const { SessionManager, parseSessionEntries } = await importPiLibrary();
  const entries = parseSessionEntries(await readFile(input.path, "utf8"));
  const header = entries[0];
  if (header?.type !== "session" || header.id !== input.id)
    throw new Error("stored conversation has no session header for its id");
  const manager = SessionManager.inMemory(input.projectRoot, undefined, entries);
  if (manager.getSessionId() !== input.id) throw new Error("stored conversation identity changed");
  const context = manager.buildSessionContext();
  return {
    model: context.model,
    thinkingLevel: context.thinkingLevel,
    // As a running conversation's `get_messages`: with the replies a retry took out of context.
    messages: shownMessages(manager.buildSessionProjection(), context.messages),
    name: manager.getSessionName(),
    tree: manager.getTree(),
    leafId: manager.getLeafId(),
    contextUsage: await storedContextUsage(manager, context, input.paths, input.replayBaseUrl),
  };
}

/** The `data` of every `custom` entry of type `customType` in a session file, in file order. */
async function customEntriesOperation(input: {
  readonly path: string;
  readonly customType: string;
}): Promise<unknown[]> {
  const { parseSessionEntries } = await importPiLibrary();
  const entries = parseSessionEntries(await readFile(input.path, "utf8")) as readonly {
    readonly type: string;
    readonly customType?: string;
    readonly data?: unknown;
  }[];
  return entries.flatMap((entry) =>
    entry.type === "custom" && entry.customType === input.customType ? [entry.data] : [],
  );
}

/**
 * A session file's message entry as `sessions.messages` reads it: its role, an assistant's
 * `provider` and `model`, and a user message's text (its text parts, joined by a newline).
 */
export interface SessionMessageEntry {
  readonly role: string;
  readonly provider?: string;
  readonly model?: string;
  readonly text?: string;
}

/**
 * Every `message` entry of a session file, on every branch, in file order: a Rewind leaves the
 * turns after its point on an abandoned branch, which `sessions.read` (the current branch) omits.
 */
async function messagesOperation(input: { readonly path: string }): Promise<SessionMessageEntry[]> {
  const { parseSessionEntries } = await importPiLibrary();
  const entries = parseSessionEntries(await readFile(input.path, "utf8")) as readonly {
    readonly type: string;
    readonly message?: {
      readonly role?: unknown;
      readonly provider?: unknown;
      readonly model?: unknown;
      readonly content?: unknown;
    };
  }[];
  return entries.flatMap((entry) => {
    if (entry.type !== "message" || entry.message === undefined) return [];
    const { role, provider, model, content } = entry.message;
    const parts = Array.isArray(content)
      ? (content as readonly { type?: unknown; text?: unknown }[])
      : [];
    return [
      {
        role: String(role),
        ...(typeof provider === "string" ? { provider } : {}),
        ...(typeof model === "string" ? { model } : {}),
        ...(role === "user"
          ? {
              text:
                typeof content === "string"
                  ? content
                  : parts
                      .flatMap((part) =>
                        part.type === "text" && typeof part.text === "string" ? [part.text] : [],
                      )
                      .join("\n"),
            }
          : {}),
      },
    ];
  });
}

// ---------------------------------------------------------------------------------------------
// The operation table
// ---------------------------------------------------------------------------------------------

type ModelsInput = { readonly paths: HelmConfigurationPaths };

const OPERATIONS = {
  "configuration.observe": observeOperation,
  "configuration.login": loginOperation,
  "configuration.logout": logoutOperation,
  "configuration.saveDefaults": saveDefaultsOperation,
  "models.getModel": async (
    input: ModelsInput & { readonly provider: string; readonly id: string },
  ) => (await modelsAt(input.paths)).getModel(input.provider, input.id),
  "models.getModelOfType": async (
    input: ModelsInput & {
      readonly type: "classifier";
      readonly provider: string;
      readonly id: string;
    },
  ) => (await modelsAt(input.paths)).getModelOfType(input.type, input.provider, input.id),
  "models.checkAuth": async (input: ModelsInput & { readonly provider: string }) =>
    (await modelsAt(input.paths)).checkAuth(input.provider),
  "models.classify": async (
    input: ModelsInput & {
      readonly model: ClassifierModel;
      readonly context: Parameters<ModelRuntime["classify"]>[1];
      readonly maxRetries?: number;
    },
    context: PiServiceContext,
  ) =>
    (await modelsAt(input.paths)).classify(input.model, input.context, {
      signal: context.signal,
      ...(input.maxRetries === undefined ? {} : { maxRetries: input.maxRetries }),
      ...(context.has("fetch") ? { fetch: relayedFetch(context) } : {}),
    }),
  "models.completeSimple": async (
    input: ModelsInput & {
      readonly model: Model;
      readonly context: Parameters<ModelRuntime["completeSimple"]>[1];
      readonly options: Omit<CompleteOptions, "signal">;
    },
    context: PiServiceContext,
  ) =>
    (await modelsAt(input.paths)).completeSimple(input.model, input.context, {
      ...input.options,
      signal: context.signal,
    }),
  "settings.read": readSettingsOperation,
  "settings.compaction": compactionOperation,
  "settings.blockImages": blockImagesOperation,
  "sessions.list": listSessionsOperation,
  "sessions.branch": branchSessionOperation,
  "sessions.read": readSessionOperation,
  "sessions.customEntries": customEntriesOperation,
  "sessions.messages": messagesOperation,
} satisfies Record<string, (input: never, context: PiServiceContext) => Promise<unknown>>;

type Operations = typeof OPERATIONS;
export type PiServiceOperation = keyof Operations;
export type PiServiceInput<K extends PiServiceOperation> = Parameters<Operations[K]>[0];
export type PiServiceOutput<K extends PiServiceOperation> = Awaited<ReturnType<Operations[K]>>;

/** Runs one operation; an unknown name throws. */
export function runPiServiceOperation(
  operation: string,
  input: unknown,
  context: PiServiceContext,
): Promise<unknown> {
  if (!Object.hasOwn(OPERATIONS, operation))
    return Promise.reject(new TypeError(`unknown Pi service operation ${operation}`));
  const run = OPERATIONS[operation as PiServiceOperation] as (
    input: unknown,
    context: PiServiceContext,
  ) => Promise<unknown>;
  return run(input, context);
}

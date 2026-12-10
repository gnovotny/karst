// The `karst` Pi provider: Karst keys on OpenRouter BYOK. Pi registers it at runtime from this one
// config: the Pi Worker on each conversation's model runtime (`pi-worker.ts`), the service's model
// runtime for the classifier and Settings (`createPiModelRuntime`), and Karst's Pi extension in a
// `karst agent` launch, which runs Pi's own CLI. No `models.json` names it. Its base URL is
// OpenRouter's everywhere: on karstbox the guest's `fetch` reaches OpenRouter itself (the page for
// chat completions and System One, the relay for `/api/v1/messages`), never the model bridge, so
// pi-ai recognizes it as OpenRouter by its base URL and sends OpenRouter's headers.
import type {
  CreateModelRuntimeOptions,
  ModelRuntime,
  ProviderConfig,
  ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import {
  KARST_MAX_OUTPUT_TOKENS,
  KARST_MODELS,
  KARST_OPENROUTER_BASE_URL,
  KARST_PROVIDER_ID,
} from "@karst/chat/karst-provider";

type CatalogModel = ReturnType<ModelRuntime["getAllModels"]>[number];
type Classify = NonNullable<NonNullable<ReturnType<ModelRuntime["getProvider"]>>["classify"]>;
type CredentialStore = NonNullable<CreateModelRuntimeOptions["credentials"]>;

/** Pi's `openrouter` catalog entries and its System One classifier, which `karst` reuses. */
export interface OpenRouterCatalog {
  readonly models: readonly CatalogModel[];
  readonly classify: Classify;
}

/** The `ModelRuntime` class of the Pi library in use (the Worker's, or the CLI's). */
export interface PiModelRuntimeClass {
  create(options: CreateModelRuntimeOptions): Promise<ModelRuntime>;
}

/** No credential, and no write: the static catalog's runtime never signs in. */
const NO_CREDENTIALS: CredentialStore = Object.freeze({
  read: async () => undefined,
  list: async () => [],
  modify: async () => {
    throw new Error("the static openrouter catalog stores no credential");
  },
  delete: async () => {
    throw new Error("the static openrouter catalog stores no credential");
  },
});

let staticCatalog: Promise<OpenRouterCatalog> | undefined;

/**
 * Pi's built-in `openrouter` catalog and classifier, from a runtime over no `models.json`, no
 * credential and no refresh, made once per process (the Pi Worker's lifetime). A user's
 * `models.json` overrides of `openrouter` and a key's personalized catalog never shape `karst`.
 */
export function staticOpenRouterCatalog(Runtime: PiModelRuntimeClass): Promise<OpenRouterCatalog> {
  staticCatalog ??= Runtime.create({
    modelsPath: null,
    credentials: NO_CREDENTIALS,
    refreshOnCreate: false,
    allowModelNetwork: false,
  }).then((runtime) => {
    const openrouter = runtime.getProvider("openrouter");
    if (openrouter?.classify === undefined)
      throw new Error("Pi has no openrouter provider with a classifier to build karst from");
    return Object.freeze({
      models: openrouter.getAllModels?.() ?? openrouter.getModels(),
      classify: openrouter.classify.bind(openrouter),
    });
  });
  staticCatalog.catch(() => {
    staticCatalog = undefined;
  });
  return staticCatalog;
}

/**
 * The `karst` provider over OpenRouter's `/api/v1`. Each model in `KARST_MODELS` is the `openrouter`
 * catalog entry with its id and api, so context window, cost, reasoning and compat follow Pi's
 * catalog; its output tokens do too, at most `KARST_MAX_OUTPUT_TOKENS`. Its name drops
 * OpenRouter's vendor prefix ("OpenAI: GPT-6.1 Terra" is "GPT-6.1 Terra"): the provider is Karst,
 * and the prefix crowds the model pill. An entry the catalog lacks is left
 * out: a turn on it fails as an unknown model. No API key is configured: the saved `karst`
 * credential is the only one, so `karst` is never signed in by an environment key or another
 * provider's login.
 */
export function karstProviderConfig(openrouter: OpenRouterCatalog): ProviderConfig {
  const models = KARST_MODELS.flatMap((entry) => {
    const type = entry.role === "classifier" ? "classifier" : "chat";
    const catalog = openrouter.models.find(
      (model) =>
        (model.type ?? "chat") === type && model.id === entry.id && model.api === entry.api,
    );
    if (catalog === undefined) return [];
    const { provider: _provider, headers: _headers, ...fields } = catalog;
    // Anthropic's SDK appends `/v1/messages` to its base URL, so its models take OpenRouter's
    // `/api` (Pi's catalog does the same); the others append their path to `/api/v1`.
    const baseUrl =
      entry.api === "anthropic-messages"
        ? KARST_OPENROUTER_BASE_URL.slice(0, -"/v1".length)
        : KARST_OPENROUTER_BASE_URL;
    const name = fields.name.replace(/^[^:]+: /u, "");
    const capped =
      "maxTokens" in fields
        ? { maxTokens: Math.min(fields.maxTokens, KARST_MAX_OUTPUT_TOKENS) }
        : {};
    return [{ ...fields, name, baseUrl, ...capped } as ProviderModelConfig];
  });
  return {
    name: "Karst",
    baseUrl: KARST_OPENROUTER_BASE_URL,
    models,
    classifiers: { "typesafe-system-one": { classify: openrouter.classify } },
  };
}

/** The `karst` provider over the static `openrouter` catalog of `Runtime`'s Pi library. */
export async function staticKarstProviderConfig(
  Runtime: PiModelRuntimeClass,
): Promise<ProviderConfig> {
  return karstProviderConfig(await staticOpenRouterCatalog(Runtime));
}

/**
 * Registers `karst` on `runtime`, created with `refreshOnCreate: false`, from `openrouter`. Pi's
 * `registerProvider` also starts a catalog refresh it does not await, which would write
 * `models-store.json` after this returns; the runtime was created not to refresh, so that refresh
 * is skipped and the runtime stays as created plus `karst`. A refreshing runtime (a conversation's)
 * takes `registerProvider` itself.
 */
export function registerKarstProvider(runtime: ModelRuntime, openrouter: OpenRouterCatalog): void {
  registerWithoutRefresh(runtime, KARST_PROVIDER_ID, karstProviderConfig(openrouter));
}

/** Registers provider `id` on `runtime` as {@link registerKarstProvider} does: no refresh runs. */
export function registerWithoutRefresh(
  runtime: ModelRuntime,
  id: string,
  config: ProviderConfig,
): void {
  const skipped: ModelRuntime["refresh"] = async () => ({ aborted: false, errors: new Map() });
  Object.defineProperty(runtime, "refresh", { value: skipped, configurable: true });
  try {
    runtime.registerProvider(id, config);
  } finally {
    delete (runtime as { refresh?: unknown }).refresh;
  }
}

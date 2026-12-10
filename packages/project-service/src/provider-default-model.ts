// The Pi model a launch uses when nothing names one: no `--model`, no saved launch preference.
// OpenAI, ChatGPT sign-in and OpenRouter run the newest Terra the catalogue lists, Anthropic the
// newest Sonnet, each at `medium`; any other provider runs Pi's own default for it. Newest is read
// from the catalogue each time, so a Pi upgrade that lists a newer Terra or Sonnet selects it. A
// Karst key runs `KARST_MODELS`' pinned default, and only when no provider of the user's own is
// signed in.

import { KARST_MODELS, KARST_PROVIDER_ID } from "@karst/chat/karst-provider";

import {
  createHelmConfiguration,
  type HelmConfigurationObservation,
} from "./helm-configuration.js";

export const PROVIDER_DEFAULT_REASONING = "medium";

const TERRA = /^(?:openai\/)?gpt-(\d+(?:\.\d+)*)-terra$/u;
// A dated snapshot id (`claude-sonnet-5-20260301`) ranks by its version, not its date.
const SONNET = /^(?:anthropic\/)?claude-sonnet-(\d+(?:[.-]\d{1,3})*)(?:-\d{8})?$/u;

/**
 * In order (`[HUMAN]` 2026-11-29): the OpenAI pair before Anthropic, a saved login before an
 * environment key within the pair and ChatGPT sign-in before the API key otherwise, then Anthropic,
 * then OpenRouter. With nothing signed in, the same order names the model. `karst` comes after
 * every provider of the user's own.
 */
const OPENAI_PAIR = Object.freeze(["openai-codex", "openai"]);
/** The Karst model list's default chat model: pinned, never the catalogue's newest. */
const KARST_DEFAULT = KARST_MODELS.find(
  (entry) => entry.role === "chat" && entry.default === true,
)!.id;
const FAMILY: Readonly<Record<string, RegExp>> = Object.freeze({
  "openai-codex": TERRA,
  openai: TERRA,
  anthropic: SONNET,
  openrouter: TERRA,
});

/**
 * Pi 1.7.0's `defaultModelPerProvider` (pi-coding-agent/dist/core/model-resolver.js), in Pi's
 * order, which Pi does not export. `test/provider-default-model.test.ts` asserts it equals Pi's.
 */
export const PI_PROVIDER_DEFAULTS: Readonly<Record<string, string>> = Object.freeze({
  "amazon-bedrock": "us.anthropic.claude-opus-5-5",
  "ant-ling": "Ling-3.1-flash",
  anthropic: "claude-opus-5-5",
  openai: "gpt-6.2-sol",
  azure: "gpt-6.2-sol",
  "openai-codex": "gpt-6.2-sol",
  radius: "balanced",
  nvidia: "nvidia/nemotron-3.5-super-vl-120b-a12b",
  deepseek: "deepseek-v4-pro",
  google: "gemini-4-argon",
  "google-vertex": "gemini-4-argon",
  "github-copilot": "gpt-6.1-sol",
  openrouter: "moonshotai/kimi-k2.7-code",
  "vercel-ai-gateway": "zai/glm-5.3",
  xai: "grok-4.7",
  groq: "openai/gpt-oss-120b",
  cerebras: "gpt-oss-120b",
  zai: "glm-5.3",
  "zai-coding-cn": "glm-5.3",
  mistral: "mistral-medium-latest",
  minimax: "MiniMax-M3",
  "minimax-cn": "MiniMax-M3",
  moonshotai: "kimi-k2.7-code",
  "moonshotai-cn": "kimi-k2.7-code",
  huggingface: "moonshotai/Kimi-K2.7-Code",
  fireworks: "accounts/fireworks/models/kimi-k3",
  together: "moonshotai/Kimi-K3",
  baseten: "zai-org/GLM-5.3",
  opencode: "kimi-k2.7-code",
  "opencode-go": "kimi-k3.1-pro",
  "kimi-coding": "kimi-for-coding",
  meta: "muse-spark-1.3",
  "cloudflare-workers-ai": "@cf/zai-org/glm-5.3",
  "cloudflare-ai-gateway": "workers-ai/@cf/zai-org/glm-5.3",
  "qwen-token-plan": "qwen3.8-max",
  "qwen-token-plan-cn": "qwen3.8-max",
  "qwen-token-plan-individual": "qwen3.8-max",
  "qwen-token-plan-individual-cn": "qwen3.8-max",
  xiaomi: "mimo-v2.6-pro",
  "xiaomi-token-plan-cn": "mimo-v2.6-pro",
  "xiaomi-token-plan-ams": "mimo-v2.6-pro",
  "xiaomi-token-plan-sgp": "mimo-v2.6-pro",
});

function versionParts(version: string): number[] {
  return version.split(/[.-]/u).map(Number);
}

function newer(left: readonly number[], right: readonly number[]): boolean {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/** The newest model id of `family` the catalogue lists for `provider`. */
export function latestFamilyModel(
  models: HelmConfigurationObservation["models"],
  provider: string,
  family: RegExp,
): string | undefined {
  let latest: { readonly id: string; readonly version: number[] } | undefined;
  for (const model of models) {
    if (model.provider !== provider) continue;
    const match = family.exec(model.id);
    if (match === null) continue;
    const version = versionParts(match[1]!);
    if (latest === undefined || newer(version, latest.version)) latest = { id: model.id, version };
  }
  return latest?.id;
}

type ProviderRow = HelmConfigurationObservation["providers"][number];

const credentialOf = (provider: ProviderRow | undefined): "saved" | "ambient" | null =>
  provider === undefined
    ? null
    : provider.savedCredential !== null
      ? "saved"
      : provider.configured
        ? "ambient"
        : null;

/**
 * The default launch model and reasoning for this observation's credentials: the first credentialed
 * Terra or Sonnet provider in the ruled order, else Pi's default of the first credentialed provider
 * (Pi's order), else Pi's first credentialed model, all of the user's own providers; then a saved
 * Karst key's pinned default (decision 15 of the Karst keys design). With no credential, the first
 * family model in the ruled order, so the launch still names one; Helm shows the login step meanwhile.
 */
export function defaultPiSelection(
  observation: Pick<HelmConfigurationObservation, "providers" | "models">,
): { readonly model: string; readonly reasoning: string } | undefined {
  const rows = new Map(observation.providers.map((provider) => [provider.id, provider]));
  const credential = (provider: string) => credentialOf(rows.get(provider));
  const selection = (provider: string, id: string) =>
    Object.freeze({ model: `${provider}/${id}`, reasoning: PROVIDER_DEFAULT_REASONING });
  const pair = [
    ...OPENAI_PAIR.filter((provider) => credential(provider) === "saved"),
    ...OPENAI_PAIR.filter((provider) => credential(provider) === "ambient"),
  ];
  for (const provider of [...pair, "anthropic", "openrouter"]) {
    if (credential(provider) === null) continue;
    const id = latestFamilyModel(observation.models, provider, FAMILY[provider]!);
    if (id !== undefined) return selection(provider, id);
  }
  for (const [provider, id] of Object.entries(PI_PROVIDER_DEFAULTS)) {
    if (
      credential(provider) !== null &&
      observation.models.some((model) => model.provider === provider && model.id === id)
    )
      return selection(provider, id);
  }
  const available = observation.models.find(
    (model) => model.provider !== KARST_PROVIDER_ID && credential(model.provider) !== null,
  );
  if (available !== undefined) return selection(available.provider, available.id);
  if (credential(KARST_PROVIDER_ID) !== null) {
    const karst = observation.models.filter((model) => model.provider === KARST_PROVIDER_ID);
    const chosen = karst.find((model) => model.id === KARST_DEFAULT) ?? karst[0];
    if (chosen !== undefined) return selection(KARST_PROVIDER_ID, chosen.id);
  }
  for (const provider of [...OPENAI_PAIR, "anthropic", "openrouter"]) {
    const id = latestFamilyModel(observation.models, provider, FAMILY[provider]!);
    if (id !== undefined) return selection(provider, id);
  }
  return undefined;
}

/**
 * No provider has a credential (saved or from the environment) and a model to run: a turn would
 * fail at the provider, so Helm shows its login step. A classifier-only login has no chat model.
 */
export function providerLoginRequired(
  observation: Pick<HelmConfigurationObservation, "providers" | "models">,
): boolean {
  return !observation.providers.some(
    (provider) =>
      credentialOf(provider) !== null &&
      observation.models.some((model) => model.provider === provider.id),
  );
}

/** `defaultPiSelection` over Pi's files for `projectRoot` under `env`, as Helm reads them. */
export async function observePiDefaults(
  projectRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly model: string; readonly reasoning: string } | undefined> {
  return defaultPiSelection(await createHelmConfiguration({ projectRoot, env }).observe());
}

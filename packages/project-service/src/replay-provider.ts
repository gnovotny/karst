// The `karst-replay` Pi provider: one model, `replay`, over the OpenAI Responses api at the host's
// replay route (`replay-route.ts`: the model bridge's `/p/replay` in karstbox, the service's own
// loopback listener natively). The Pi Worker registers it on each conversation's model runtime
// (`pi-worker.ts`) whenever the launch carries the route (natively, a start that found the replay
// file; karstbox, always), the service's model runtime for Settings (`createPiModelRuntime`) while
// a replay is served. Its key is fixed and secret-free: the route checks
// none, and it never leaves the machine.
import type { ExtensionFactory, ProviderConfig } from "@earendil-works/pi-coding-agent";
import { KARST_REPLAY_MODEL_ID, KARST_REPLAY_PROVIDER_ID } from "@karst/chat/replay";

/** The key Pi sends the replay route; a non-secret constant. */
export const REPLAY_API_KEY = "replay-loopback";

/**
 * The provider at `baseUrl` (Pi posts to `<baseUrl>/responses`). The compat block is the `helm`
 * replay driver's: the core answers every request the same way, so Pi sends no developer role,
 * grammar tool, `store` or strict schema.
 */
export function replayProviderConfig(baseUrl: string): ProviderConfig {
  return {
    name: "Replay",
    baseUrl,
    apiKey: REPLAY_API_KEY,
    api: "openai-responses",
    models: [
      {
        id: KARST_REPLAY_MODEL_ID,
        name: "Replay",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 16_384,
        compat: {
          supportsDeveloperRole: false,
          supportsReasoningEffort: true,
          supportsOpenAIGrammarTools: false,
          supportsStore: false,
          supportsStrictMode: false,
        },
      },
    ],
  };
}

/** `karst-replay` as an extension's provider, applied before Pi's first model lookup. */
export function replayProviderExtension(baseUrl: string): ExtensionFactory {
  const config = replayProviderConfig(baseUrl);
  return (api) => {
    api.registerProvider(KARST_REPLAY_PROVIDER_ID, config);
  };
}

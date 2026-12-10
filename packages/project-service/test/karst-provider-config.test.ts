// The `karst` provider config, the service model runtime that registers it, and where and with
// which headers its requests go. Its base URL is OpenRouter's on karstbox too; the guest fetch's
// routing of the same URLs (the page, or the relay for `/api/v1/messages`) is in browser-runtime's
// fetch.test.ts.
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  KARST_MAX_OUTPUT_TOKENS,
  KARST_MODELS,
  KARST_OPENROUTER_BASE_URL,
  KARST_PROVIDER_ID,
} from "@karst/chat/karst-provider";

import { piAgentDirectoryPaths } from "../src/classifier-stores.js";
import {
  karstProviderConfig,
  staticOpenRouterCatalog,
  type OpenRouterCatalog,
} from "../src/karst-provider-config.js";
import { importPiLibrary } from "../src/pi-library.js";
import { createPiModelRuntime, piModelsOver } from "../src/pi-service-operations.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function agentDirectory(auth: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "karst-provider-"));
  roots.push(root);
  const paths = piAgentDirectoryPaths(root);
  await writeFile(paths.authPath, `${JSON.stringify(auth)}\n`, { mode: 0o600 });
  return paths;
}

/** Pi's static openrouter catalog and classifier. */
async function openrouterCatalog(): Promise<OpenRouterCatalog> {
  return staticOpenRouterCatalog((await importPiLibrary()).ModelRuntime);
}

const hi = { messages: [{ role: "user" as const, content: "hi", timestamp: Date.now() }] };

/**
 * Records each request's URL, key, header names and output cap (`max_tokens` or
 * `max_completion_tokens`), and answers it with a provider error.
 */
function recordRequests() {
  const seen: { url: string; key: string | null; headers: string[]; maxTokens?: number }[] = [];
  const record = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const body = JSON.parse((await request.clone().text()) || "{}") as Record<string, unknown>;
    const maxTokens = body.max_tokens ?? body.max_completion_tokens;
    seen.push({
      url: request.url,
      key: request.headers.get("x-api-key") ?? request.headers.get("authorization"),
      headers: [...request.headers.keys()].sort(),
      ...(typeof maxTokens === "number" ? { maxTokens } : {}),
    });
    return new Response('{"error":{"message":"refused by the test"}}', {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(record);
  return { seen, record };
}

describe("karstProviderConfig", () => {
  it("lists every Karst model with its api and Pi's openrouter catalog fields", async () => {
    const catalog = await openrouterCatalog();
    const config = karstProviderConfig(catalog);
    expect(config.baseUrl).toBe(KARST_OPENROUTER_BASE_URL);
    expect(config).not.toHaveProperty("apiKey");
    expect(config.models!.map((model) => [model.id, model.api, model.type])).toEqual(
      KARST_MODELS.map((entry) => [entry.id, entry.api, entry.role]),
    );
    for (const model of config.models!) {
      const source = catalog.models.find(
        (entry) => entry.id === model.id && entry.api === model.api,
      ) as unknown as Record<string, unknown>;
      expect(model, model.id).toMatchObject({
        contextWindow: source.contextWindow,
        cost: source.cost,
        input: source.input,
        compat: source.compat,
      });
      if (model.type !== "classifier")
        expect(model, model.id).toMatchObject({
          reasoning: source.reasoning,
          thinkingLevelMap: source.thinkingLevelMap,
          maxTokens: Math.min(source.maxTokens as number, KARST_MAX_OUTPUT_TOKENS),
        });
      expect(model).not.toHaveProperty("provider");
      // Anthropic's SDK appends /v1/messages, so its models take the base without /v1.
      expect(model.baseUrl, model.id).toBe(
        model.api === "anthropic-messages"
          ? "https://openrouter.ai/api"
          : "https://openrouter.ai/api/v1",
      );
    }
    expect(config.classifiers).toEqual({ "typesafe-system-one": { classify: catalog.classify } });
  });

  it("names each model without OpenRouter's vendor prefix: one provider, Karst, serves them all", async () => {
    const catalog = await openrouterCatalog();
    const config = karstProviderConfig(catalog);
    const names = new Map(config.models!.map((model) => [model.id, model.name]));
    expect(names.get("openai/gpt-6.1-terra")).toBe("GPT-6.1 Terra");
    expect(names.get("anthropic/claude-sonnet-5.5")).toBe("Claude Sonnet 5.5");
    for (const [id, name] of names) expect(name, id).not.toMatch(/^[^:]+: /);
    // A name without a prefix stays as it is; a colon later in the name stays.
    const terra = catalog.models.find((model) => model.id === "openai/gpt-6.1-terra")!;
    const renamed = (name: string) =>
      karstProviderConfig({
        ...catalog,
        models: catalog.models.map((model) => (model === terra ? { ...model, name } : model)),
      }).models!.find((model) => model.id === terra.id)!.name;
    expect(renamed("GPT-6.1 Terra")).toBe("GPT-6.1 Terra");
    expect(renamed("OpenAI: GPT-6.1 Terra: Preview")).toBe("GPT-6.1 Terra: Preview");
  });

  it("caps each chat model's output tokens, so a key with less than a full-limit reply's cost left still runs it", async () => {
    // Pi sends a model's `maxTokens` as the request's output cap, and OpenRouter refuses a request
    // whose cap the key cannot afford (402) before it runs: Sonnet 5.5's own 128,000 at $10/M
    // output is $1.28, more than a $1 key holds. At the cap it is $0.32.
    expect(KARST_MAX_OUTPUT_TOKENS).toBe(32_000);
    const catalog = await openrouterCatalog();
    const config = karstProviderConfig(catalog);
    type Limits = {
      readonly id: string;
      readonly maxTokens?: number;
      readonly cost?: { output: number };
    };
    const chat = config.models!.filter((model) => model.type !== "classifier") as Limits[];
    expect(chat.length).toBeGreaterThan(0);
    for (const model of chat) expect(model.maxTokens, model.id).toBe(KARST_MAX_OUTPUT_TOKENS);
    const sonnet = chat.find((model) => model.id === "anthropic/claude-sonnet-5.5")!;
    expect((sonnet.maxTokens! * sonnet.cost!.output) / 1e6).toBeLessThanOrEqual(0.32);
    // A model whose own limit is under the cap keeps it.
    const nano = catalog.models.find((model) => model.id === "openai/gpt-5.4-nano")!;
    const lower = karstProviderConfig({
      ...catalog,
      models: catalog.models.map((model) =>
        model === nano ? { ...model, maxTokens: 8192 } : model,
      ),
    }).models!.find((model) => model.id === nano.id) as Limits;
    expect(lower.maxTokens).toBe(8192);
  });

  it("leaves out a model the catalog lacks", async () => {
    const catalog = await openrouterCatalog();
    const config = karstProviderConfig({
      ...catalog,
      models: catalog.models.filter((model) => model.id !== "openai/gpt-5.4-nano"),
    });
    expect(config.models!.map((model) => model.id)).not.toContain("openai/gpt-5.4-nano");
    expect(config.models).toHaveLength(KARST_MODELS.length - 1);
  });

  it("reads Pi's static openrouter catalog once per process", async () => {
    const { ModelRuntime } = await importPiLibrary();
    const first = await staticOpenRouterCatalog(ModelRuntime);
    const create = vi.spyOn(ModelRuntime, "create");
    expect(await staticOpenRouterCatalog(ModelRuntime)).toBe(first);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("the service model runtime", () => {
  it("registers karst's chat models and Jev, and writes nothing", async () => {
    const paths = await agentDirectory();
    const runtime = await createPiModelRuntime(paths);
    expect(
      runtime.getModelOfType("classifier", KARST_PROVIDER_ID, "typesafe/jev-1.13"),
    ).toMatchObject({
      provider: "karst",
      api: "typesafe-system-one",
      baseUrl: KARST_OPENROUTER_BASE_URL,
    });
    expect(runtime.getModel(KARST_PROVIDER_ID, "openai/gpt-6.1-terra")).toMatchObject({
      provider: "karst",
      api: "openai-completions",
    });
    expect(
      runtime
        .getModels(KARST_PROVIDER_ID)
        .map((model) => model.id)
        .sort(),
    ).toEqual(
      KARST_MODELS.filter((entry) => entry.role === "chat")
        .map((entry) => entry.id)
        .sort(),
    );
    // Pi's registration would start a catalog refresh that writes models-store.json; it is skipped.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await readdir(paths.agentDir)).toEqual(["auth.json"]);
  });

  it("is never shaped by the user's models.json overrides of openrouter", async () => {
    const paths = await agentDirectory();
    await writeFile(
      paths.modelsPath,
      `${JSON.stringify({
        providers: {
          openrouter: {
            baseUrl: "https://elsewhere.example/api/v1",
            modelOverrides: { "openai/gpt-6.1-terra": { contextWindow: 7 } },
          },
        },
      })}\n`,
    );
    const runtime = await createPiModelRuntime(paths);
    expect(runtime.getModel("openrouter", "openai/gpt-6.1-terra")).toMatchObject({
      baseUrl: "https://elsewhere.example/api/v1",
      contextWindow: 7,
    });
    const karst = runtime.getModel(KARST_PROVIDER_ID, "openai/gpt-6.1-terra")!;
    expect(karst.baseUrl).toBe(KARST_OPENROUTER_BASE_URL);
    expect(karst.contextWindow).toBeGreaterThan(7);
  });

  it("never signs karst in with OpenRouter's credential or environment key", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-environment");
    const runtime = await createPiModelRuntime(
      await agentDirectory({ openrouter: { type: "api_key", key: "sk-or-own" } }),
    );
    expect(await runtime.checkAuth("openrouter")).toBeDefined();
    expect(await runtime.checkAuth(KARST_PROVIDER_ID)).toBeUndefined();
    expect(await runtime.getAuth(KARST_PROVIDER_ID)).toBeUndefined();
    const fetch = vi.spyOn(globalThis, "fetch");
    const reply = await runtime.completeSimple(
      runtime.getModel(KARST_PROVIDER_ID, "openai/gpt-6.1-terra")!,
      hi,
      { maxRetries: 0 },
    );
    expect(reply.stopReason).toBe("error");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends each api's request to OpenRouter's /api/v1 with the karst key", async () => {
    const runtime = await createPiModelRuntime(
      await agentDirectory({
        karst: { type: "api_key", key: "sk-or-karst" },
        openrouter: { type: "api_key", key: "sk-or-own" },
      }),
    );
    const { seen, record } = recordRequests();
    for (const id of ["openai/gpt-6.1-terra", "anthropic/claude-sonnet-5.5"]) {
      await runtime.completeSimple(runtime.getModel(KARST_PROVIDER_ID, id)!, hi, {
        maxRetries: 0,
      });
    }
    const jev = runtime.getModelOfType("classifier", KARST_PROVIDER_ID, "typesafe/jev-1.13")!;
    const { exchange } = await piModelsOver(runtime).classify(
      jev,
      {
        state: { text: "hi" },
        questions: {
          yes: { type: "bool", instructions: "is it?", criteria: { true: "yes", false: "no" } },
        },
      },
      { maxRetries: 0, fetch: record as typeof globalThis.fetch },
    );
    expect(exchange.requested).toBe(true);
    expect(seen.map(({ url }) => url)).toEqual([
      "https://openrouter.ai/api/v1/chat/completions",
      "https://openrouter.ai/api/v1/messages?beta=true",
      "https://openrouter.ai/api/v1/systemone",
    ]);
    expect(seen.map(({ key }) => key)).toEqual([
      "Bearer sk-or-karst",
      "sk-or-karst",
      "Bearer sk-or-karst",
    ]);
    // Each chat request asks for at most the capped output; the classifier sends no output cap.
    expect(seen.map(({ maxTokens }) => maxTokens)).toEqual([
      KARST_MAX_OUTPUT_TOKENS,
      KARST_MAX_OUTPUT_TOKENS,
      undefined,
    ]);
  });

  it("is OpenRouter to pi-ai: with a session id it sends the headers Pi's own openrouter sends", async () => {
    // pi-ai treats a model as OpenRouter's when its provider is `openrouter` or its base URL is on
    // openrouter.ai; only then does it send OpenRouter's session header (`x-session-id`), flag an
    // empty stop and read OpenRouter's cost. Otherwise it sends `session_id`,
    // `x-client-request-id` and `x-session-affinity`, which OpenRouter's browser preflight does not
    // allow, so on karstbox the page's fetch would fail every turn. Pi passes a session id on every
    // agent request.
    const runtime = await createPiModelRuntime(
      await agentDirectory({
        karst: { type: "api_key", key: "sk-or-karst" },
        openrouter: { type: "api_key", key: "sk-or-own" },
      }),
    );
    for (const entry of KARST_MODELS.filter((item) => item.role === "chat"))
      expect(runtime.getModel(KARST_PROVIDER_ID, entry.id)!.baseUrl, entry.id).toContain(
        "openrouter.ai",
      );
    const { seen } = recordRequests();
    for (const id of ["openai/gpt-6.1-terra", "anthropic/claude-sonnet-5.5"]) {
      for (const provider of [KARST_PROVIDER_ID, "openrouter"]) {
        await runtime.completeSimple(runtime.getModel(provider, id)!, hi, {
          maxRetries: 0,
          sessionId: "session-1",
        });
      }
    }
    const [karstChat, ownChat, karstAnthropic, ownAnthropic] = seen.map((row) => row.headers);
    expect(karstChat).toEqual(ownChat);
    expect(karstAnthropic).toEqual(ownAnthropic);
    for (const headers of [karstChat!, karstAnthropic!]) {
      expect(headers).toContain("x-session-id");
      for (const refused of ["session_id", "x-client-request-id", "x-session-affinity"])
        expect(headers).not.toContain(refused);
    }
  });
});

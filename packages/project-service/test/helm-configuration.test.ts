import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { RuntimePaths } from "@karst/os";

import {
  HelmConfigurationError,
  helmConfigurationPaths,
  createHelmConfiguration,
  noProviderCredentialSource,
  readPiCompactionSettings,
} from "../src/helm-configuration.js";
import { defaultHelmLaunchDependencies } from "../src/helm-session.js";
import { NEXT_STEP_MODELS } from "../src/next-steps.js";
// Pi in this test's own isolate, where its spies and environment stubs reach it; cases marked
// `worker` go through the native port, the shared Pi Worker.
import { inProcessPiService as inProcess } from "./helpers/in-process-pi-service.js";
import { guardPiSettingsWrite } from "../src/pi-service-operations.js";
import { registerKarstProvider, staticOpenRouterCatalog } from "../src/karst-provider-config.js";
import {
  KARSTBOX_LOGINS,
  karstboxProviderPolicy,
  karstboxProviderPolicyWithoutNodeEgress,
} from "../src/browser-helm-launch.js";

const roots: string[] = [];
async function fixture(options: { readonly worker?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "karst-helm-config-"));
  roots.push(root);
  const projectRoot = join(root, "project");
  const home = join(root, "home");
  await mkdir(projectRoot, { recursive: true });
  const env = { HOME: home };
  const paths = helmConfigurationPaths(projectRoot, env);
  const config = createHelmConfiguration({
    projectRoot,
    env,
    ...(options.worker === true ? {} : { piService: inProcess }),
  });
  return { projectRoot, home, env, paths, config };
}
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("Helm Pi configuration", () => {
  it("sees no credential source only without a provider variable, an auth.json entry or a models.json", async () => {
    const { projectRoot, env, paths } = await fixture();
    expect(noProviderCredentialSource(projectRoot, env)).toBe(true);
    // Pi's own `PI_` settings, a variable no provider reads, or a provider variable set empty is
    // no source.
    expect(
      noProviderCredentialSource(projectRoot, {
        ...env,
        PI_CACHE_RETENTION: "long",
        KARST_PI_BUFFER_ANTHROPIC_TOOL_INPUT: "1",
        TZ: "UTC",
        OPENAI_API_KEY: "",
      }),
    ).toBe(true);
    expect(noProviderCredentialSource(projectRoot, { ...env, OPENAI_API_KEY: "sk-x" })).toBe(false);
    await mkdir(paths.agentDir, { recursive: true });
    await writeFile(paths.authPath, "{}");
    expect(noProviderCredentialSource(projectRoot, env)).toBe(true);
    await writeFile(paths.authPath, "not json");
    expect(noProviderCredentialSource(projectRoot, env)).toBe(false);
    await writeFile(paths.authPath, JSON.stringify({ openai: { type: "api_key", key: "sk-x" } }));
    expect(noProviderCredentialSource(projectRoot, env)).toBe(false);
    await writeFile(paths.authPath, "{}");
    await writeFile(paths.modelsPath, "{}");
    expect(noProviderCredentialSource(projectRoot, env)).toBe(false);
  });

  it("recognizes environment and models.json credentials without executing key commands", async () => {
    const { config, paths } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    const marker = join(paths.agentDir, "key-command-ran");
    const secret = "SENTINEL_CONFIGURED_KEY_1427";
    vi.stubEnv("OPENAI_API_KEY", secret);
    const model = {
      id: "fixture",
      name: "Fixture",
      input: ["text"],
      contextWindow: 4096,
      maxTokens: 1024,
    };
    const provider = { baseUrl: "http://localhost:1/v1", api: "openai-responses", models: [model] };
    await writeFile(
      paths.modelsPath,
      JSON.stringify({
        providers: {
          "fixture-key": { ...provider, apiKey: secret },
          "fixture-command": { ...provider, apiKey: `!touch '${marker}'` },
          "fixture-missing": provider,
        },
      }),
    );
    const view = await config.observe();
    for (const id of ["openai", "fixture-key", "fixture-command"])
      expect(view.providers.find((provider) => provider.id === id)).toMatchObject({
        configured: true,
        savedCredential: null,
      });
    expect(view.providers.find((provider) => provider.id === "fixture-missing")).toMatchObject({
      configured: false,
    });
    expect(JSON.stringify(view)).not.toContain(secret);
    await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(paths.authPath)).rejects.toMatchObject({ code: "ENOENT" });
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(
      (await config.observe()).providers.find((provider) => provider.id === "openai"),
    ).toMatchObject({ configured: false });
  });

  it("inspects provider and model metadata without creating auth storage or exposing model headers (worker)", async () => {
    const { config, paths } = await fixture({ worker: true });
    const view = await config.observe();
    expect(
      view.providers.some(
        (provider) => provider.id === "openai" && provider.login.includes("api_key"),
      ),
    ).toBe(true);
    expect(view.models.length).toBeGreaterThan(0);
    expect(
      view.models.find(
        (model) =>
          model.provider === "openai-codex" &&
          model.id === NEXT_STEP_MODELS.find((entry) => entry.provider === "openai-codex")!.model,
      )?.thinkingLevels,
    ).toContain("low");
    const plain = view.models.find(
      (model) => model.thinkingLevels.length === 1 && model.thinkingLevels[0] === "off",
    )!;
    expect(plain).toBeDefined();
    await expect(
      config.saveDefaults({ provider: plain.provider, modelId: plain.id, thinkingLevel: "high" }),
    ).rejects.toMatchObject({ code: "invalid-input" });
    const reasoning = view.models.find(
      (model) => model.thinkingLevels.includes("low") && !model.thinkingLevels.includes("max"),
    )!;
    await expect(
      config.saveDefaults({
        provider: reasoning.provider,
        modelId: reasoning.id,
        thinkingLevel: "max",
      }),
    ).rejects.toMatchObject({ code: "invalid-input" });
    expect(JSON.stringify(view)).not.toContain("headers");
    await expect(readFile(paths.authPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("projects saved credential type without its key and removes it through Pi (worker)", async () => {
    const { config, paths } = await fixture({ worker: true });
    await mkdir(paths.agentDir, { recursive: true });
    const secret = "SENTINEL_PRIVATE_KEY_1427";
    await writeFile(paths.authPath, JSON.stringify({ openai: { type: "api_key", key: secret } }));
    const before = await config.observe();
    expect(before.providers.find((provider) => provider.id === "openai")?.savedCredential).toBe(
      "api_key",
    );
    expect(JSON.stringify(before)).not.toContain(secret);
    const after = await config.logout("openai");
    expect(
      after.providers.find((provider) => provider.id === "openai")?.savedCredential,
    ).toBeNull();
    expect(await readFile(paths.authPath, "utf8")).not.toContain(secret);
  });

  it("relays a login's prompts from the Pi Worker and keeps Pi's error as a failed login's cause (worker)", async () => {
    const { config, paths } = await fixture({ worker: true });
    const asked: unknown[] = [];
    const view = await config.login("openai", "api_key", {
      signal: new AbortController().signal,
      notify: () => undefined,
      prompt: async (prompt) => {
        asked.push({ type: prompt.type, withdrawable: prompt.signal instanceof AbortSignal });
        return "sk-relayed-1427";
      },
    });
    expect(asked).toEqual([{ type: "secret", withdrawable: true }]);
    expect(view.providers.find((provider) => provider.id === "openai")?.savedCredential).toBe(
      "api_key",
    );
    expect(JSON.parse(await readFile(paths.authPath, "utf8"))).toMatchObject({
      openai: { type: "api_key", key: "sk-relayed-1427" },
    });
    await expect(
      config.login("xai", "api_key", {
        signal: new AbortController().signal,
        notify: () => undefined,
        prompt: async () => {
          throw new Error("login prompt cancelled");
        },
      }),
    ).rejects.toMatchObject({
      code: "operation-failed",
      committed: false,
      cause: expect.objectContaining({ message: "login prompt cancelled" }),
    });
  });

  it("writes only Pi global defaults while preserving unrelated fields (worker)", async () => {
    const { config, paths } = await fixture({ worker: true });
    await mkdir(paths.agentDir, { recursive: true });
    await writeFile(
      join(paths.agentDir, "settings.json"),
      JSON.stringify({ theme: "rose", unknownField: { kept: 1 } }),
    );
    const model = (await config.observe()).models[0]!;
    const afterDefault = await config.saveDefaults({
      provider: model.provider,
      modelId: model.id,
      thinkingLevel: "low",
    });
    expect(afterDefault.defaultModel.effective).toEqual({
      provider: model.provider,
      modelId: model.id,
    });
    const stored = JSON.parse(
      await readFile(join(paths.agentDir, "settings.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(stored).toMatchObject({
      theme: "rose",
      unknownField: { kept: 1 },
      defaultProvider: model.provider,
      defaultModel: model.id,
      defaultThinkingLevel: "low",
    });
  });

  it("refuses malformed auth and settings stores without replacing them", async () => {
    const { config, paths } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    await writeFile(paths.authPath, "{broken");
    await expect(config.observe()).rejects.toMatchObject({ code: "store-unavailable" });
    expect(await readFile(paths.authPath, "utf8")).toBe("{broken");
    await writeFile(paths.authPath, '{"openai":"old"}');
    await expect(config.logout("openai")).rejects.toMatchObject({ code: "store-unavailable" });
    expect(await readFile(paths.authPath, "utf8")).toBe('{"openai":"old"}');
    await rm(paths.authPath);
    const model = (await config.observe()).models[0]!;
    await writeFile(join(paths.agentDir, "settings.json"), "{broken");
    await expect(
      config.saveDefaults({ provider: model.provider, modelId: model.id }),
    ).rejects.toBeInstanceOf(HelmConfigurationError);
    expect(await readFile(join(paths.agentDir, "settings.json"), "utf8")).toBe("{broken");
  });

  it("refuses a same-field external Pi edit inside Pi's settings file lock", async () => {
    const { paths, projectRoot } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    const file = join(paths.agentDir, "settings.json");
    await writeFile(file, JSON.stringify({ defaultThinkingLevel: "low", theme: "rose" }));
    const manager = SettingsManager.create(projectRoot, paths.agentDir);
    guardPiSettingsWrite(manager, { defaultThinkingLevel: "low" });
    await writeFile(file, JSON.stringify({ defaultThinkingLevel: "medium", theme: "rose" }));
    manager.setDefaultThinkingLevel("high");
    await manager.flush();
    expect(manager.drainErrors().map(({ error }) => error)).toEqual([
      expect.objectContaining({ code: "settings-conflict", committed: false }),
    ]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      defaultThinkingLevel: "medium",
      theme: "rose",
    });
  });

  it("refuses parseable invalid settings fields before Pi can overwrite them", async () => {
    const { config, paths } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    const file = join(paths.agentDir, "settings.json");
    const model = (await config.observe()).models[0]!;
    await writeFile(file, JSON.stringify({ defaultModel: 42 }));
    await expect(
      config.saveDefaults({ provider: model.provider, modelId: model.id }),
    ).rejects.toMatchObject({ code: "store-unavailable" });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ defaultModel: 42 });
  });

  it("preserves a concurrently changed credential and unrelated valid credentials during logout", async () => {
    const { config, paths } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    await writeFile(
      paths.authPath,
      JSON.stringify({
        openai: { type: "api_key", key: "original" },
        anthropic: { type: "api_key", key: "other" },
      }),
    );
    const logout = ModelRuntime.prototype.logout;
    vi.spyOn(ModelRuntime.prototype, "logout").mockImplementation(async function (
      this: ModelRuntime,
      providerId,
      options,
    ) {
      await writeFile(
        paths.authPath,
        JSON.stringify({
          openai: { type: "api_key", key: "external" },
          anthropic: { type: "api_key", key: "other-updated" },
        }),
      );
      return logout.call(this, providerId, options);
    });
    await expect(config.logout("openai")).rejects.toMatchObject({
      code: "credential-conflict",
      committed: false,
    });
    expect(JSON.parse(await readFile(paths.authPath, "utf8"))).toEqual({
      openai: { type: "api_key", key: "external" },
      anthropic: { type: "api_key", key: "other-updated" },
    });
  });

  it("uses the initial observation when a credential changes before the guarded runtime is ready", async () => {
    const { config, paths } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    await writeFile(
      paths.authPath,
      JSON.stringify({ openai: { type: "api_key", key: "original" } }),
    );
    const create = ModelRuntime.create;
    let creations = 0;
    vi.spyOn(ModelRuntime, "create").mockImplementation(async (options) => {
      const runtime = await create.call(ModelRuntime, options);
      if (++creations === 2)
        await writeFile(
          paths.authPath,
          JSON.stringify({ openai: { type: "api_key", key: "external" } }),
        );
      return runtime;
    });
    await expect(config.logout("openai")).rejects.toMatchObject({
      code: "credential-conflict",
      committed: false,
    });
    expect(JSON.parse(await readFile(paths.authPath, "utf8"))).toEqual({
      openai: { type: "api_key", key: "external" },
    });
  });

  it("preserves a concurrently changed credential during login without calling a provider", async () => {
    const { config, paths } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    await writeFile(
      paths.authPath,
      JSON.stringify({ openai: { type: "api_key", key: "original" } }),
    );
    vi.spyOn(ModelRuntime.prototype, "login").mockImplementation(async function (
      this: ModelRuntime,
      providerId,
    ) {
      await writeFile(
        paths.authPath,
        JSON.stringify({ openai: { type: "api_key", key: "external" } }),
      );
      const credentials = (
        this as unknown as {
          credentials: {
            modify(
              id: string,
              fn: () => Promise<{ type: "api_key"; key: string }>,
            ): Promise<unknown>;
          };
        }
      ).credentials;
      await credentials.modify(providerId, async () => ({ type: "api_key", key: "replacement" }));
      return { type: "api_key", key: "replacement" };
    });
    await expect(
      config.login("openai", "api_key", {} as Parameters<ModelRuntime["login"]>[2]),
    ).rejects.toMatchObject({ code: "credential-conflict", committed: false });
    expect(JSON.parse(await readFile(paths.authPath, "utf8"))).toEqual({
      openai: { type: "api_key", key: "external" },
    });
  });

  it("gives Pi's login the installation's device ID, created once in Pi's global settings, and names Karst to OpenAI only", async () => {
    const { config, paths } = await fixture();
    const deviceIds: string[] = [];
    const agentNames: Record<string, string | undefined> = {};
    vi.spyOn(ModelRuntime.prototype, "login").mockImplementation(
      async (provider, _type, _interaction, options) => {
        deviceIds.push(options!.getDeviceId!());
        agentNames[provider] = options!.agentName;
        return { type: "api_key", key: "unused" };
      },
    );
    const interaction = {} as Parameters<ModelRuntime["login"]>[2];
    await config.login("openai", "oauth", interaction);
    await config.login("openai-codex", "oauth", interaction);
    expect(agentNames).toEqual({ openai: "Karst", "openai-codex": undefined });
    expect(deviceIds).toHaveLength(2);
    expect(deviceIds[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(deviceIds[1]).toBe(deviceIds[0]);
    expect(JSON.parse(await readFile(join(paths.agentDir, "settings.json"), "utf8")).deviceId).toBe(
      deviceIds[0],
    );
  });

  it("refuses newly malformed auth data before Pi's logout rewrites it", async () => {
    const { config, paths } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    await writeFile(
      paths.authPath,
      JSON.stringify({ openai: { type: "api_key", key: "original" } }),
    );
    const logout = ModelRuntime.prototype.logout;
    vi.spyOn(ModelRuntime.prototype, "logout").mockImplementation(async function (
      this: ModelRuntime,
      providerId,
      options,
    ) {
      await writeFile(
        paths.authPath,
        '{"openai":{"type":"api_key","key":"original"},"other":"malformed"}',
      );
      return logout.call(this, providerId, options);
    });
    await expect(config.logout("openai")).rejects.toMatchObject({
      code: "store-unavailable",
      committed: false,
    });
    expect(await readFile(paths.authPath, "utf8")).toBe(
      '{"openai":{"type":"api_key","key":"original"},"other":"malformed"}',
    );
  });

  it("reports a late abort after Pi commits logout as an unknown committed outcome", async () => {
    const { config, paths } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    await writeFile(
      paths.authPath,
      JSON.stringify({ openai: { type: "api_key", key: "original" } }),
    );
    const controller = new AbortController();
    const logout = ModelRuntime.prototype.logout;
    vi.spyOn(ModelRuntime.prototype, "logout").mockImplementation(async function (
      this: ModelRuntime,
      providerId,
      options,
    ) {
      await logout.call(this, providerId, options);
      controller.abort();
      controller.signal.throwIfAborted();
    });
    await expect(config.logout("openai", controller.signal)).rejects.toMatchObject({
      code: "credential-committed",
      committed: true,
    });
    expect(JSON.parse(await readFile(paths.authPath, "utf8"))).toEqual({});
  });

  it("shows project override scope and refuses a global write that cannot take effect", async () => {
    const { config, paths, projectRoot } = await fixture();
    await mkdir(join(projectRoot, ".pi"), { recursive: true });
    await mkdir(paths.agentDir, { recursive: true });
    await writeFile(
      join(paths.agentDir, "settings.json"),
      JSON.stringify({ defaultThinkingLevel: "low" }),
    );
    await writeFile(
      join(projectRoot, ".pi", "settings.json"),
      JSON.stringify({ defaultThinkingLevel: "high" }),
    );
    const view = await config.observe();
    expect(view.thinkingLevel).toEqual({
      global: "low",
      project: "high",
      effective: "high",
      source: "project",
    });
    const model = view.models.find((candidate) => candidate.thinkingLevels.includes("medium"))!;
    await expect(
      config.saveDefaults({ provider: model.provider, modelId: model.id, thinkingLevel: "medium" }),
    ).rejects.toMatchObject({ code: "settings-overridden" });
    expect(JSON.parse(await readFile(join(paths.agentDir, "settings.json"), "utf8"))).toEqual({
      defaultThinkingLevel: "low",
    });
  });

  it("resolves under an injected home without reading HOME", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-helm-config-injected-"));
    roots.push(root);
    const projectRoot = join(root, "project");
    const injectedHome = join(root, "injected-home");
    await mkdir(projectRoot, { recursive: true });
    await mkdir(injectedHome, { recursive: true });
    // No HOME in the launch environment: only the injected RuntimePaths supplies a home.
    const env: Readonly<Record<string, string | undefined>> = {};
    const runtimePaths: RuntimePaths = {
      homeDirectory: () => injectedHome,
      scratchDirectory: () => {
        throw new Error("not used by this test");
      },
    };
    const paths = helmConfigurationPaths(projectRoot, env, runtimePaths);
    expect(paths.agentDir).toBe(join(injectedHome, ".pi", "agent"));
    const config = createHelmConfiguration({
      projectRoot,
      env,
      runtimePaths,
      piService: inProcess,
    });
    const view = await config.observe();
    expect(view.providers.length).toBeGreaterThan(0);
    await expect(readFile(paths.authPath)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("Pi compaction settings", () => {
  it("resolves as Pi's own SettingsManager does, project over global, per model override", async () => {
    const { projectRoot, env, paths } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    await mkdir(join(projectRoot, ".pi"), { recursive: true });
    await writeFile(
      join(paths.agentDir, "settings.json"),
      JSON.stringify({
        compaction: {
          reserveTokens: 20_000,
          modelOverrides: { "fake/small": { reserveTokens: 4_000 }, "fake/off": {} },
        },
      }),
    );
    await writeFile(
      join(projectRoot, ".pi", "settings.json"),
      JSON.stringify({
        compaction: {
          enabled: false,
          modelOverrides: { "fake/project": { reserveTokens: 9_000 } },
        },
      }),
    );
    const models = ["small", "off", "project", "plain"].map((id) => ({ provider: "fake", id }));
    const pi = SettingsManager.create(projectRoot, paths.agentDir);
    const expected = models.map((model) => {
      const settings = pi.getCompactionSettings(model);
      return { enabled: settings.enabled, reserveTokens: settings.reserveTokens };
    });
    // The Pi Worker runs before the clock starts, so the bound below times only the read.
    await readPiCompactionSettings(projectRoot, env);
    // Pi's lock on the global file is held: the read does not wait for it.
    await mkdir(join(paths.agentDir, "settings.json.lock"));
    const started = Date.now();
    const resolve = (await readPiCompactionSettings(projectRoot, env))!;
    expect(Date.now() - started).toBeLessThan(150);
    expect(await Promise.all(models.map((model) => resolve(model)))).toStrictEqual(expected);
    expect(expected.map((settings) => settings.reserveTokens)).toStrictEqual([
      4_000, 20_000, 9_000, 20_000,
    ]);
    expect(expected.every((settings) => !settings.enabled)).toBe(true);
  });

  it("is undefined for an empty file, one that does not parse and a model whose override is invalid", async () => {
    const { projectRoot, env, paths } = await fixture();
    await mkdir(paths.agentDir, { recursive: true });
    await mkdir(join(projectRoot, ".pi"), { recursive: true });
    // Pi empties a settings file before it writes it, and would load "" as no settings: a read in
    // that gap is not taken for Pi's defaults, for either file.
    const global = join(paths.agentDir, "settings.json");
    const project = join(projectRoot, ".pi", "settings.json");
    await writeFile(global, "");
    expect(await readPiCompactionSettings(projectRoot, env)).toBeUndefined();
    await writeFile(global, "{}");
    await writeFile(project, "");
    expect(await readPiCompactionSettings(projectRoot, env)).toBeUndefined();
    await writeFile(project, "{}");
    expect(await readPiCompactionSettings(projectRoot, env)).toBeDefined();
    await writeFile(global, "{ not json");
    expect(await readPiCompactionSettings(projectRoot, env)).toBeUndefined();
    await writeFile(
      global,
      JSON.stringify({ compaction: { modelOverrides: { "fake/bad": { reserveTokens: -1 } } } }),
    );
    const resolve = (await readPiCompactionSettings(projectRoot, env))!;
    expect(await resolve({ provider: "fake", id: "bad" })).toBeUndefined();
    expect(await resolve({ provider: "fake", id: "good" })).toMatchObject({ enabled: true });
  });
});

describe("karstbox login allow-list", () => {
  const piCatalog = async (agentDir: string) => {
    const runtime = await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: join(agentDir, "models.json"),
      modelsStorePath: join(agentDir, "models-store.json"),
      refreshOnCreate: false,
      allowModelNetwork: false,
    });
    // Karst's model runtime registers karst beside Pi's catalog.
    registerKarstProvider(runtime, await staticOpenRouterCatalog(ModelRuntime));
    return { providers: runtime.getProviders(), models: runtime.getModels() };
  };
  const allowed = (provider: string) => KARSTBOX_LOGINS.filter(([id]) => id === provider);

  it("observes only the allow-listed (provider, method) pairs and their browser-usable models", async () => {
    const { projectRoot, env, paths } = await fixture();
    const view = await createHelmConfiguration({
      projectRoot,
      env,
      policy: karstboxProviderPolicy,
      piService: inProcess,
    }).observe();
    expect(
      Object.fromEntries(view.providers.map((provider) => [provider.id, provider.login])),
    ).toEqual({
      anthropic: ["oauth", "api_key"],
      "github-copilot": ["oauth"],
      google: ["api_key"],
      openai: ["oauth", "api_key"],
      "openai-codex": ["oauth"],
      openrouter: ["oauth", "api_key"],
      karst: ["api_key"],
      xai: ["oauth", "api_key"],
      "kimi-coding": ["oauth"],
      meta: ["oauth"],
      // Classifier-only logins: listed for sign-in, none of their chat models admitted.
      typesafe: ["api_key"],
      "vercel-ai-gateway": ["api_key"],
      opencode: ["api_key"],
      "cloudflare-workers-ai": ["api_key"],
    });
    const catalog = await piCatalog(paths.agentDir);
    const expected = catalog.models.filter((model) => allowed(model.provider).length > 0);
    expect(view.models.map((model) => `${model.provider}/${model.id}`)).toEqual(
      expected.map((model) => `${model.provider}/${model.id}`),
    );
    // With the relay, OpenRouter's and Karst's Anthropic-format models stay (they go over it).
    for (const provider of ["openrouter", "karst"]) {
      const anthropicFormat = catalog.models.filter(
        (model) => model.provider === provider && model.api === "anthropic-messages",
      );
      expect(anthropicFormat.length, provider).toBeGreaterThan(0);
      expect(view.models.filter((model) => model.provider === provider).length).toBe(
        catalog.models.filter((model) => model.provider === provider).length,
      );
    }
  });

  it("refuses a login outside the allow-list before Pi prompts or writes a credential", async () => {
    const { projectRoot, env, paths } = await fixture();
    const config = createHelmConfiguration({
      projectRoot,
      env,
      policy: karstboxProviderPolicy,
      piService: inProcess,
    });
    const login = vi.spyOn(ModelRuntime.prototype, "login");
    const prompt = vi.fn();
    const interaction = {
      signal: new AbortController().signal,
      notify: vi.fn(),
      prompt,
    } as unknown as Parameters<ModelRuntime["login"]>[2];
    for (const [provider, method] of [
      ["github-copilot", "api_key"],
      ["kimi-coding", "api_key"],
      ["meta", "api_key"],
      ["groq", "api_key"],
    ] as const) {
      await expect(config.login(provider, method, interaction)).rejects.toMatchObject({
        code: "unsupported-login",
        committed: false,
      });
    }
    expect(login).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    // Pi's writable store may create an empty auth.json; it holds no credential.
    expect(JSON.parse(await readFile(paths.authPath, "utf8").catch(() => "{}"))).toEqual({});
  });

  it("refuses a default model karstbox filters out", async () => {
    const { projectRoot, env, paths } = await fixture();
    const config = createHelmConfiguration({
      projectRoot,
      env,
      policy: karstboxProviderPolicy,
      piService: inProcess,
    });
    const groq = (await piCatalog(paths.agentDir)).models.find(
      (model) => model.provider === "groq",
    )!;
    await expect(config.saveDefaults({ provider: "groq", modelId: groq.id })).rejects.toMatchObject(
      { code: "invalid-input" },
    );
    await expect(readFile(join(paths.agentDir, "settings.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("refuses subscription logins and subscription-only models, coded, on a runtime without Node networking", async () => {
    const { projectRoot, env, paths } = await fixture();
    const config = createHelmConfiguration({
      projectRoot,
      env,
      policy: karstboxProviderPolicyWithoutNodeEgress,
      piService: inProcess,
    });
    const login = vi.spyOn(ModelRuntime.prototype, "login").mockResolvedValue(undefined as never);
    const prompt = vi.fn();
    const interaction = {
      signal: new AbortController().signal,
      notify: vi.fn(),
      prompt,
    } as unknown as Parameters<ModelRuntime["login"]>[2];
    for (const [provider, method] of [
      ["anthropic", "oauth"],
      ["openai-codex", "oauth"],
      ["github-copilot", "oauth"],
      ["openai", "oauth"],
      ["kimi-coding", "oauth"],
      ["meta", "oauth"],
      ["xai", "oauth"],
    ] as const) {
      await expect(config.login(provider, method, interaction)).rejects.toMatchObject({
        code: "guest-network-unavailable",
        committed: false,
        message: expect.stringContaining("no guest network relay"),
      });
    }
    expect(login).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    // An API key, and OpenRouter's OAuth key exchange, go through the browser's fetch.
    await config.login("openrouter", "oauth", interaction);
    // Pi's login gets the caller's signal; its prompts and notices go back to the caller.
    expect(login).toHaveBeenCalledWith(
      "openrouter",
      "oauth",
      expect.objectContaining({ signal: interaction.signal }),
      expect.anything(),
    );
    login.mockRestore();
    const catalog = await piCatalog(paths.agentDir);
    for (const provider of ["openai-codex", "github-copilot", "kimi-coding", "meta"]) {
      const model = catalog.models.find((item) => item.provider === provider)!;
      await expect(config.saveDefaults({ provider, modelId: model.id })).rejects.toMatchObject({
        code: "guest-network-unavailable",
      });
    }
    await expect(readFile(join(paths.agentDir, "settings.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    // OpenRouter's and Karst's Anthropic-format models go over the relay, so they are refused too.
    for (const provider of ["openrouter", "karst"]) {
      const model = catalog.models.find(
        (item) => item.provider === provider && item.api === "anthropic-messages",
      )!;
      await expect(config.saveDefaults({ provider, modelId: model.id })).rejects.toMatchObject({
        code: "guest-network-unavailable",
      });
    }
    const observed = await config.observe();
    expect(
      observed.models.some(
        (model) =>
          ["openrouter", "karst"].includes(model.provider) &&
          catalog.models.find((item) => item.provider === model.provider && item.id === model.id)
            ?.api === "anthropic-messages",
      ),
    ).toBe(false);
    await expect(readFile(join(paths.agentDir, "settings.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    // Anthropic's and xAI's models stay selectable: their API keys use the browser; so do
    // OpenRouter's and Karst's chat-completions models.
    for (const provider of ["anthropic", "xai", "karst"]) {
      const model = catalog.models.find((item) => item.provider === provider)!;
      expect(
        (await config.saveDefaults({ provider, modelId: model.id })).defaultModel.global,
      ).toEqual({ provider, modelId: model.id });
    }
  });

  it("signs in to Claude Pro/Max by copy code in karstbox; a local project keeps Pi's method choice", async () => {
    // Pi's browser login returns to a loopback callback no browser tab reaches; its copy-code
    // login returns to a platform.claude.com page that shows the code to paste.
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const signIn = async (policy?: typeof karstboxProviderPolicy) => {
      const { projectRoot, env } = await fixture();
      const shown: { type: string; options?: readonly string[] }[] = [];
      const links: string[] = [];
      await expect(
        createHelmConfiguration({
          projectRoot,
          env,
          ...(policy === undefined ? {} : { policy }),
          piService: inProcess,
        }).login("anthropic", "oauth", {
          signal: new AbortController().signal,
          notify: (event) => {
            if (event.type === "auth_url") links.push(event.url);
          },
          prompt: async (prompt) => {
            shown.push({
              type: prompt.type,
              ...(prompt.type === "select"
                ? { options: prompt.options.map((option) => option.id) }
                : {}),
            });
            throw new Error("login prompt cancelled");
          },
        }),
      ).rejects.toMatchObject({ code: "operation-failed", committed: false });
      return { shown, links };
    };
    const { shown, links } = await signIn(karstboxProviderPolicy);
    expect(shown).toEqual([{ type: "manual_code" }]);
    expect(links).toHaveLength(1);
    const link = new URL(links[0]!);
    expect(link.origin + link.pathname).toBe("https://claude.ai/oauth/authorize");
    expect(link.searchParams.get("redirect_uri")).toBe(
      "https://platform.claude.com/oauth/code/callback",
    );
    expect(await signIn()).toEqual({
      shown: [{ type: "select", options: ["browser", "copy_code"] }],
      links: [],
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps Pi's whole provider and model list for a local project, which has no policy", async () => {
    const { config, paths } = await fixture();
    const view = await config.observe();
    const catalog = await piCatalog(paths.agentDir);
    expect(view.providers.map((provider) => provider.id)).toEqual(
      catalog.providers.map((provider) => provider.id),
    );
    expect(view.models).toHaveLength(catalog.models.length);
    expect(view.providers.find((provider) => provider.id === "xai")?.login).toEqual([
      "oauth",
      "api_key",
    ]);
    expect(view.providers.find((provider) => provider.id === "github-copilot")?.login).toEqual([
      "oauth",
      "api_key",
    ]);
    expect(view.providers.some((provider) => provider.id === "groq")).toBe(true);
    expect(defaultHelmLaunchDependencies()).not.toHaveProperty("providerPolicy");
  });
});

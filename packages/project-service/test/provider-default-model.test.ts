import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { createHelmConfiguration } from "../src/helm-configuration.js";
import { KARSTBOX_LOGINS, karstboxProviderPolicy } from "../src/browser-helm-launch.js";
import {
  needsPiDefaults,
  rememberedProviderSelection,
  savedProviderSelection,
} from "../src/agent-provider-preferences.js";
import {
  defaultPiSelection,
  PI_PROVIDER_DEFAULTS,
  providerLoginRequired,
} from "../src/provider-default-model.js";

type Observation = Parameters<typeof defaultPiSelection>[0];

const provider = (id: string, credential: "saved" | "ambient" | "none") => ({
  id,
  name: id,
  login: [] as const,
  savedCredential: credential === "saved" ? ("api_key" as const) : null,
  configured: credential !== "none",
});
const model = (providerId: string, id: string) => ({
  provider: providerId,
  id,
  name: id,
  thinkingLevels: [],
});

const catalogue: Observation["models"] = [
  model("openai", "gpt-5.6-terra"),
  model("openai", "gpt-6.1-terra"),
  model("openai", "gpt-6.10-terra-pro"),
  model("openai", "gpt-6.2-sol"),
  model("openai-codex", "gpt-6.1-terra"),
  model("anthropic", "claude-sonnet-5"),
  model("anthropic", "claude-sonnet-5-5"),
  model("anthropic", "claude-opus-5-5"),
  model("openrouter", "openai/gpt-6.1-terra"),
  model("openrouter", "openai/gpt-6.1-terra:batch"),
  model("openrouter", "~openai/gpt-terra-latest"),
  model("google", "gemini-4-argon"),
  model("google", "gemini-4-lite"),
  model("ant-ling", "Ling-3.1-flash"),
  model("unlisted", "first"),
  model("karst", "openai/gpt-6-luna"),
  model("karst", "openai/gpt-6.1-terra"),
  model("karst", "openai/gpt-6.2-terra"),
  model("karst", "anthropic/claude-sonnet-5.5"),
];
const ids = catalogue
  .map((row) => row.provider)
  .filter((id, index, all) => all.indexOf(id) === index);
const signedIn = (credentials: Readonly<Record<string, "saved" | "ambient">>): Observation => ({
  providers: ids.map((id) => provider(id, credentials[id] ?? "none")),
  models: catalogue,
});
const only = (...saved: string[]): Observation =>
  signedIn(Object.fromEntries(saved.map((id) => [id, "saved" as const])));

describe("defaultPiSelection", () => {
  it("runs the newest Terra for OpenAI, ChatGPT sign-in and OpenRouter, the newest Sonnet for Anthropic", () => {
    expect(defaultPiSelection(only("openai"))).toEqual({
      model: "openai/gpt-6.1-terra",
      reasoning: "medium",
    });
    expect(defaultPiSelection(only("openai-codex"))?.model).toBe("openai-codex/gpt-6.1-terra");
    expect(defaultPiSelection(only("anthropic"))).toEqual({
      model: "anthropic/claude-sonnet-5-5",
      reasoning: "medium",
    });
    expect(defaultPiSelection(only("openrouter"))?.model).toBe("openrouter/openai/gpt-6.1-terra");
  });

  it("compares versions numerically, so a newer catalogue entry wins", () => {
    const newer = only("openai");
    expect(
      defaultPiSelection({ ...newer, models: [...newer.models, model("openai", "gpt-6.10-terra")] })
        ?.model,
    ).toBe("openai/gpt-6.10-terra");
  });

  it("prefers OpenAI over Anthropic, and Anthropic over OpenRouter", () => {
    expect(defaultPiSelection(only("anthropic", "openai"))?.model).toBe("openai/gpt-6.1-terra");
    expect(defaultPiSelection(signedIn({ anthropic: "saved", openai: "ambient" }))?.model).toBe(
      "openai/gpt-6.1-terra",
    );
    expect(defaultPiSelection(only("openrouter", "anthropic"))?.model).toBe(
      "anthropic/claude-sonnet-5-5",
    );
  });

  it("within the OpenAI pair, a saved login beats an environment key, then ChatGPT sign-in", () => {
    expect(
      defaultPiSelection(signedIn({ openai: "ambient", "openai-codex": "saved" }))?.model,
    ).toBe("openai-codex/gpt-6.1-terra");
    expect(
      defaultPiSelection(signedIn({ openai: "saved", "openai-codex": "ambient" }))?.model,
    ).toBe("openai/gpt-6.1-terra");
    expect(defaultPiSelection(only("openai", "openai-codex"))?.model).toBe(
      "openai-codex/gpt-6.1-terra",
    );
  });

  it("counts an environment key as a credential", () => {
    expect(defaultPiSelection(signedIn({ anthropic: "ambient" }))?.model).toBe(
      "anthropic/claude-sonnet-5-5",
    );
  });

  it("ranks a dated Sonnet snapshot by its version, not its date", () => {
    const dated = only("anthropic");
    expect(
      defaultPiSelection({
        ...dated,
        models: [...dated.models, model("anthropic", "claude-sonnet-5-20260301")],
      })?.model,
    ).toBe("anthropic/claude-sonnet-5-5");
    expect(
      defaultPiSelection({
        ...dated,
        models: [...dated.models, model("anthropic", "claude-sonnet-5-6-20260901")],
      })?.model,
    ).toBe("anthropic/claude-sonnet-5-6-20260901");
  });

  it("runs Pi's own default for any other provider, then Pi's first credentialed model", () => {
    expect(defaultPiSelection(only("google"))).toEqual({
      model: "google/gemini-4-argon",
      reasoning: "medium",
    });
    expect(defaultPiSelection(only("unlisted"))?.model).toBe("unlisted/first");
  });

  it("names the first family model when nothing is signed in, and nothing for an empty catalogue", () => {
    expect(defaultPiSelection(only())?.model).toBe("openai-codex/gpt-6.1-terra");
    expect(defaultPiSelection({ providers: [], models: [] })).toBeUndefined();
  });
});

describe("a saved Karst key", () => {
  it("runs Karst's pinned default alone, not the newest Terra it lists", () => {
    expect(defaultPiSelection(only("karst"))).toEqual({
      model: "karst/openai/gpt-6.1-terra",
      reasoning: "medium",
    });
  });

  it("comes after every provider of the user's own, OpenRouter's included", () => {
    expect(defaultPiSelection(only("karst", "openrouter"))?.model).toBe(
      "openrouter/openai/gpt-6.1-terra",
    );
    expect(defaultPiSelection(only("karst", "anthropic"))?.model).toBe(
      "anthropic/claude-sonnet-5-5",
    );
    expect(defaultPiSelection(only("karst", "google"))?.model).toBe("google/gemini-4-argon");
    expect(defaultPiSelection(only("karst", "unlisted"))?.model).toBe("unlisted/first");
    expect(defaultPiSelection(signedIn({ karst: "saved", openai: "ambient" }))?.model).toBe(
      "openai/gpt-6.1-terra",
    );
  });

  it("never names a Karst model while nothing is signed in, and counts as a login", () => {
    expect(defaultPiSelection(only())?.model).toBe("openai-codex/gpt-6.1-terra");
    expect(providerLoginRequired(only("karst"))).toBe(false);
  });
});

it("a login is required until a provider has a credential and a model", () => {
  expect(providerLoginRequired(only())).toBe(true);
  expect(providerLoginRequired(signedIn({ google: "ambient" }))).toBe(false);
  // A credential without a model to run (a classifier-only login) does not count.
  expect(
    providerLoginRequired({ providers: [provider("typesafe", "saved")], models: catalogue }),
  ).toBe(true);
});

it("needsPiDefaults is true exactly when rememberedProviderSelection would take the defaults", () => {
  const defaults = { model: "DEFAULT/model", reasoning: "medium" };
  const remembered = [
    null,
    { harness: "pi" as const, model: "a/b", reasoning: "low" },
    { harness: "pi" as const, reasoning: "high" },
    { harness: "claude" as const, model: "sonnet", reasoning: "low" },
  ];
  const inputs = [{}, { harness: "pi" }, { harness: "claude" }, { model: "x/y" }, { model: null }];
  for (const saved of remembered) {
    for (const input of inputs) {
      const used = rememberedProviderSelection(input, saved, defaults).model === defaults.model;
      expect(needsPiDefaults(input, saved), JSON.stringify({ input, saved })).toBe(used);
    }
  }
  expect(savedProviderSelection({ harness: "pi", model: "a/b", reasoning: "high" }, true)).toEqual({
    harness: "pi",
    reasoning: "high",
  });
});

it("PI_PROVIDER_DEFAULTS equals Pi's defaultModelPerProvider, in Pi's order", async () => {
  // Pi does not export the map; read it from its resolved file so an upgrade fails here.
  const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
  const resolver = join(dirname(entry), "core", "model-resolver.js");
  const pi = (await import(pathToFileURL(resolver).href)) as {
    defaultModelPerProvider: Record<string, string>;
  };
  expect(Object.entries(PI_PROVIDER_DEFAULTS)).toEqual(Object.entries(pi.defaultModelPerProvider));
});

it("every provider karstbox offers has a default model in its catalogue", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-provider-defaults-"));
  try {
    const view = await createHelmConfiguration({
      projectRoot: root,
      env: { HOME: root },
      policy: karstboxProviderPolicy,
    }).observe();
    for (const id of new Set(KARSTBOX_LOGINS.map(([login]) => login))) {
      const selection = defaultPiSelection({
        providers: view.providers.map((row) => ({
          ...row,
          savedCredential: null,
          configured: row.id === id,
        })),
        models: view.models,
      });
      expect(selection?.model.startsWith(`${id}/`), id).toBe(true);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

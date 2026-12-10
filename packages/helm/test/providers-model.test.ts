// The AI tab's saves: a default model or level pick is saved at once (a model at its starting
// level) and a project Pi override locks both; a classifier pick or an Assistance checkbox saves the
// classifier settings with only that change; the routing choice saves the route. Quick settings'
// Providers list the signed-in providers, then the preferred ones, then Add provider; a failed
// turn's Sign in starts a provider's one method; a reload's interrupted sign-in shows where it began.
// The Connect tab shows Sign in, API key and, in karstbox or while its flag holds, Karst; the
// dock's Connect tab puts Replays first and in front while karstbox offers replays, until the
// person picks another sub-tab. Its method tabs list their preferred providers, then the agent
// providers offering their method, and its notice names what a sign-in connected. The Karst key
// list keeps its order, and removing the active key moves the credential to the first key left
// with balance, or clears it.
import { describe, expect, test } from "vitest";
import {
  classifierChoice,
  classifierRows,
  classifierSettingsSave,
  signedInAgentModels,
} from "@karst/chat/held-model";
import type { SettingsLoginEventV2, SettingsSnapshotV1 } from "@karst/chat/settings-protocol";
import {
  connectedNotice,
  connectProviders,
  connectSubTab,
  connectSubTabs,
  connectTabChoice,
  connectTabs,
  defaultModelLevels,
  defaultModelSave,
  dockProviders,
  dockSignInMethod,
  followSettingsReads,
  genericProvider,
  interruptedLogin,
  launchModel,
  loginMethodOptions,
  providerRunsTurns,
  signInPageOpens,
  signInPhase,
  signInStep,
  markLoginInterrupted,
  modelName,
  routeSave,
} from "../src/panel/providers-model";
import {
  karstKeyRemoval,
  nextKarstKey,
  parseKarstKeyList,
  type KarstKeyEntry,
} from "../src/karst-keys";

const model = (provider: string, id: string, thinkingLevels: string[]) => ({
  provider,
  id,
  name: id.toUpperCase(),
  thinkingLevels,
});

const SNAPSHOT: SettingsSnapshotV1 = {
  revision: 1,
  generation: "g1",
  providers: [
    { id: "codex", label: "Codex", methods: ["oauth"], credential: "saved", kinds: ["agent"] },
    {
      id: "openrouter",
      label: "OpenRouter",
      methods: ["api-key"],
      credential: "ambient",
      kinds: ["agent", "classifier"],
    },
    {
      id: "typesafe",
      label: "TypeSafe",
      methods: ["api-key"],
      credential: "none",
      kinds: ["classifier"],
    },
    {
      id: "anthropic",
      label: "Anthropic",
      methods: ["oauth"],
      credential: "none",
      kinds: ["agent"],
    },
  ],
  models: [
    model("codex", "big", ["minimal", "low", "medium", "high"]),
    model("codex", "mini", ["low", "medium"]),
    model("openrouter", "kimi", ["off"]),
    model("openrouter", "deep", ["minimal", "high"]),
    model("anthropic", "opus", ["low", "high"]),
  ],
  defaults: {},
  effectiveDefaults: {},
  launchSelection: { model: "codex/big", reasoning: "medium" },
  projectSelection: null,
  running: { status: "stopped" },
  overrides: { defaultModel: false, thinking: false },
  route: { settings: "ok", requested: null },
  classifier: {
    settings: "ok",
    provider: "openrouter",
    model: "qwen",
    models: [
      { provider: "openrouter", id: "kimi", name: "Kimi" },
      { provider: "openrouter", id: "qwen", name: "Qwen" },
      { provider: "typesafe", id: "ts-small", name: "TypeSafe small" },
    ],
    helpers: true,
    spellCheck: false,
    nextSteps: true,
    chatTitles: true,
    credential: "configured",
  },
};

const row = (provider: string, id: string) =>
  signedInAgentModels(SNAPSHOT).find((entry) => entry.provider === provider && entry.id === id)!;

describe("the default model row", () => {
  test("lists the models of signed-in agent providers, named from the catalogue", () => {
    expect(signedInAgentModels(SNAPSHOT).map((entry) => `${entry.provider}/${entry.id}`)).toEqual([
      "codex/big",
      "codex/mini",
      "openrouter/kimi",
      "openrouter/deep",
    ]);
    const current = launchModel(SNAPSHOT)!;
    expect(current).toEqual({ provider: "codex", id: "big", thinking: "medium" });
    expect(modelName(SNAPSHOT, current)).toBe("BIG");
    expect(modelName(SNAPSHOT, { provider: "codex", id: "gone" })).toBe("gone");
    expect(defaultModelLevels(SNAPSHOT)).toEqual(["minimal", "low", "medium", "high"]);
  });

  test("a model pick saves it at once: at the current level when offered, else low, else its first", () => {
    expect(defaultModelSave(SNAPSHOT, { model: row("codex", "mini") })).toEqual({
      op: "save-defaults",
      provider: "codex",
      modelId: "mini",
      thinkingLevel: "medium",
    });
    const atHigh = { ...SNAPSHOT, launchSelection: { model: "codex/big", reasoning: "high" } };
    expect(defaultModelSave(atHigh, { model: row("codex", "mini") })?.thinkingLevel).toBe("low");
    expect(defaultModelSave(atHigh, { model: row("openrouter", "kimi") })?.thinkingLevel).toBe(
      "off",
    );
    expect(defaultModelSave(SNAPSHOT, { model: row("openrouter", "deep") })?.thinkingLevel).toBe(
      "minimal",
    );
  });

  test("a level pick saves the current default model at that level", () => {
    expect(defaultModelSave(SNAPSHOT, { level: "high" })).toEqual({
      op: "save-defaults",
      provider: "codex",
      modelId: "big",
      thinkingLevel: "high",
    });
    const unnamed = { ...SNAPSHOT, launchSelection: { model: "big", reasoning: "low" } };
    expect(defaultModelSave(unnamed, { level: "high" })).toBeNull();
  });

  test("a project Pi setting that overrides the default model or its thinking saves nothing", () => {
    for (const overrides of [
      { defaultModel: true, thinking: false },
      { defaultModel: false, thinking: true },
    ]) {
      const locked = { ...SNAPSHOT, overrides };
      expect(defaultModelSave(locked, { model: row("codex", "mini") })).toBeNull();
      expect(defaultModelSave(locked, { level: "high" })).toBeNull();
    }
  });
});

describe("the classifier model row", () => {
  test("lists the classifier models of signed-in providers", () => {
    expect(classifierRows(SNAPSHOT)).toEqual([
      { provider: "openrouter", id: "kimi", name: "Kimi" },
      { provider: "openrouter", id: "qwen", name: "Qwen" },
    ]);
  });

  test("shows the saved model while listed, else the saved provider's first", () => {
    expect(classifierChoice(SNAPSHOT)?.id).toBe("qwen");
    const savedGone = { ...SNAPSHOT, classifier: { ...SNAPSHOT.classifier, model: "retired" } };
    expect(classifierChoice(savedGone)?.id).toBe("kimi");
    const savedSignedOut = {
      ...SNAPSHOT,
      classifier: { ...SNAPSHOT.classifier, provider: "typesafe" as const, model: "ts-small" },
    };
    expect(classifierChoice(savedSignedOut)).toBeNull();
  });
});

describe("saving on change", () => {
  const saved = {
    op: "save-classifier",
    provider: "openrouter",
    model: "qwen",
    helpers: true,
    spellCheck: false,
    nextSteps: true,
    chatTitles: true,
  } as const;

  test("a classifier pick sends the model with the saved helpers, spell check and next steps", () => {
    expect(
      classifierSettingsSave(SNAPSHOT.classifier, { provider: "openrouter", model: "kimi" }),
    ).toEqual({ ...saved, model: "kimi" });
  });

  test("each checkbox changes only its own field from the saved settings", () => {
    expect(classifierSettingsSave(SNAPSHOT.classifier, { helpers: false })).toEqual({
      ...saved,
      helpers: false,
    });
    expect(classifierSettingsSave(SNAPSHOT.classifier, { spellCheck: true })).toEqual({
      ...saved,
      spellCheck: true,
    });
    expect(classifierSettingsSave(SNAPSHOT.classifier, { nextSteps: false })).toEqual({
      ...saved,
      nextSteps: false,
    });
    expect(classifierSettingsSave(SNAPSHOT.classifier, { chatTitles: false })).toEqual({
      ...saved,
      chatTitles: false,
    });
  });

  test("the routing choice sends the route; agent clears it; the route in effect sends nothing", () => {
    const route = { settings: "ok", requested: null } as const;
    expect(routeSave(route, "classifier-only")).toEqual({
      op: "save-route",
      route: "classifier-only",
    });
    expect(routeSave(route, "agent")).toBeNull();
    const chosen = { ...route, requested: "classifier-then-agent" } as const;
    expect(routeSave(chosen, "agent")).toEqual({ op: "save-route", route: null });
    expect(routeSave(chosen, "classifier-then-agent")).toBeNull();
  });
});

describe("Quick settings' providers", () => {
  const provider = (
    id: string,
    credential: SettingsSnapshotV1["providers"][number]["credential"],
  ) => ({ id, label: id, methods: ["oauth" as const], credential, kinds: ["agent" as const] });
  const listed = (providers: SettingsSnapshotV1["providers"]) =>
    dockProviders({ ...SNAPSHOT, providers }).map((entry) =>
      entry.kind === "provider"
        ? `${entry.provider.id}:${entry.provider.credential}`
        : `add:${entry.providers.map((rest) => rest.id).join(",")}`,
    );

  test("signed-in providers first, then the preferred ones not signed in, then Add provider with the rest", () => {
    expect(
      listed([
        provider("zeta", "none"),
        provider("openrouter", "none"),
        provider("google", "saved"),
        provider("anthropic", "none"),
        provider("openai", "ambient"),
        provider("typesafe", "unknown"),
        provider("bedrock", "saved"),
      ]),
    ).toEqual([
      "openai:ambient",
      "bedrock:saved",
      "google:saved",
      "anthropic:none",
      "openrouter:none",
      "typesafe:unknown",
      "add:zeta",
    ]);
  });

  test("a signed-in preferred provider is listed once, with the signed-in ones", () => {
    expect(listed([provider("openai-codex", "saved"), provider("anthropic", "saved")])).toEqual([
      "anthropic:saved",
      "openai-codex:saved",
    ]);
  });

  test("with no providers nothing is listed, not even Add provider", () => {
    expect(listed([])).toEqual([]);
  });

  test("a provider added from Add provider is listed and leaves its list", () => {
    const providers = [provider("zeta", "none"), provider("yak", "none")];
    const rows = (added: readonly string[]) =>
      dockProviders({ ...SNAPSHOT, providers }, null, added).map((entry) =>
        entry.kind === "provider"
          ? entry.provider.id
          : `add:${entry.providers.map((rest) => rest.id).join(",")}`,
      );
    expect(rows([])).toEqual(["add:yak,zeta"]);
    expect(rows(["zeta"])).toEqual(["zeta", "add:yak"]);
    expect(rows(["zeta", "yak"])).toEqual(["yak", "zeta"]);
  });

  test("the provider a failed turn asks to sign in is listed even with two methods", () => {
    const two = { ...provider("zeta", "none"), methods: ["oauth" as const, "api-key" as const] };
    const rows = dockProviders({ ...SNAPSHOT, providers: [two] }, "zeta").map((entry) =>
      entry.kind === "provider" ? entry.provider.id : "add",
    );
    expect(rows).toEqual(["zeta"]);
    expect(dockSignInMethod(two)).toBeNull();
  });

  test("the provider signing in is listed with the preferred ones, so its steps have a row", () => {
    const providers = [provider("zeta", "none"), provider("anthropic", "none")];
    const signingIn = dockProviders({ ...SNAPSHOT, providers }, "zeta").map((entry) =>
      entry.kind === "provider" ? entry.provider.id : "add",
    );
    expect(signingIn).toEqual(["anthropic", "zeta"]);
  });

  test("a failed turn's Sign in starts the provider's one method; with two the person picks", () => {
    const one = { ...provider("zeta", "saved"), methods: ["api-key" as const] };
    expect(dockSignInMethod(one)).toBe("api-key");
    expect(dockSignInMethod({ ...one, methods: ["oauth", "api-key"] })).toBeNull();
    expect(dockSignInMethod({ ...one, methods: [] })).toBeNull();
  });
});

describe("the Connect tab's providers", () => {
  type Provider = SettingsSnapshotV1["providers"][number];
  const provider = (
    id: string,
    methods: Provider["methods"],
    kinds: Provider["kinds"] = ["agent"],
  ) => ({ id, label: id, methods, credential: "none", kinds }) satisfies Provider;
  const PROVIDERS: Provider[] = [
    provider("zeta", ["oauth", "api-key"]),
    provider("openai", ["api-key"]),
    provider("github-copilot", ["oauth"]),
    provider("openrouter", ["oauth", "api-key"], ["agent", "classifier"]),
    provider("typesafe", ["api-key"], ["classifier"]),
    provider("ollama", []),
    provider("opencode", ["api-key"], ["classifier"]),
    provider("vercel-ai-gateway", ["api-key"]),
    provider("anthropic", ["oauth", "api-key"]),
    provider("openai-codex", ["oauth"]),
    provider("google", ["api-key"]),
    provider("xai", ["oauth", "api-key"]),
  ];
  const ids = (
    method: "oauth" | "api-key",
    signingIn: string | null = null,
    added: readonly string[] = [],
  ) => {
    const { listed, rest } = connectProviders(
      { ...SNAPSHOT, providers: PROVIDERS },
      method,
      signingIn,
      added,
    );
    return { listed: listed.map((entry) => entry.id), rest: rest.map((entry) => entry.id) };
  };

  test("each tab lists its preferred providers in order, the rest of its agent providers after", () => {
    expect(ids("oauth")).toEqual({
      listed: ["openrouter", "anthropic", "openai-codex", "github-copilot", "xai"],
      rest: ["zeta"],
    });
    // The preferred classifier-only TypeSafe is listed; the classifier-only OpenCode is not
    // offered, nor Ollama, which has no method.
    expect(ids("api-key")).toEqual({
      listed: ["anthropic", "openai", "openrouter", "vercel-ai-gateway", "typesafe"],
      rest: ["google", "xai", "zeta"],
    });
    expect(ids("api-key", null, ["opencode"]).listed).not.toContain("opencode");
  });

  test("each row offers only its tab's method", () => {
    const { listed, rest } = connectProviders({ ...SNAPSHOT, providers: PROVIDERS }, "oauth");
    for (const entry of [...listed, ...rest]) expect(entry.methods).toEqual(["oauth"]);
    expect(
      connectProviders({ ...SNAPSHOT, providers: PROVIDERS }, "api-key").listed.find(
        (entry) => entry.id === "anthropic",
      )?.methods,
    ).toEqual(["api-key"]);
  });

  test("a provider added or signing in joins the list after the preferred ones", () => {
    expect(ids("api-key", null, ["zeta", "google"])).toEqual({
      listed: [
        "anthropic",
        "openai",
        "openrouter",
        "vercel-ai-gateway",
        "typesafe",
        "zeta",
        "google",
      ],
      rest: ["xai"],
    });
    expect(ids("oauth", "zeta").listed.at(-1)).toBe("zeta");
    // One added for the other tab's method only is not offered here.
    expect(ids("oauth", null, ["google"]).listed).not.toContain("google");
  });

  test("the Karst tab follows Sign in and API key in karstbox, and elsewhere while the flag holds", () => {
    expect(connectTabs(true, false)).toEqual(["oauth", "api-key", "karst"]);
    expect(connectTabs(false, true)).toEqual(["oauth", "api-key", "karst"]);
    expect(connectTabs(false, false)).toEqual(["oauth", "api-key"]);
    // On for now: native Node projects show it too.
    expect(connectTabs(false)).toEqual(["oauth", "api-key", "karst"]);
  });

  test("a tab choice shows a listed tab other than the current one", () => {
    const all = connectTabs(true);
    expect(connectTabChoice(all, "oauth", "karst")).toBe("karst");
    expect(connectTabChoice(all, "karst", "api-key")).toBe("api-key");
    expect(connectTabChoice(all, "oauth", "oauth")).toBeNull();
    expect(connectTabChoice(all, "oauth", "device_code")).toBeNull();
    expect(connectTabChoice(connectTabs(false, false), "oauth", "karst")).toBeNull();
  });

  test("Connect's sub-tabs put Replays first while karstbox offers replays", () => {
    expect(connectSubTabs(connectTabs(true), true)).toEqual([
      "replays",
      "oauth",
      "api-key",
      "karst",
    ]);
    expect(connectSubTabs(connectTabs(true), false)).toEqual(["oauth", "api-key", "karst"]);
    expect(connectSubTabs(connectTabs(false, false), false)).toEqual(["oauth", "api-key"]);
  });

  test("the front sub-tab is the person's choice while listed, else the first", () => {
    const withReplays = connectSubTabs(connectTabs(true), true);
    const without = connectSubTabs(connectTabs(true), false);
    // Before a choice: Replays while offered, Sign in otherwise; replays that arrive after the load
    // bring Replays forward.
    expect(connectSubTab(without, null)).toBe("oauth");
    expect(connectSubTab(withReplays, null)).toBe("replays");
    // A choice holds when replays arrive.
    expect(connectSubTab(withReplays, "api-key")).toBe("api-key");
    // A chosen Replays whose replays are gone falls back to Sign in.
    expect(connectSubTab(without, "replays")).toBe("oauth");
    // A chosen Karst tab where none shows does too.
    expect(connectSubTab(connectSubTabs(connectTabs(false, false), false), "karst")).toBe("oauth");
    // A switch to Replays is a choice among the sub-tabs.
    expect(connectTabChoice(withReplays, "oauth", "replays")).toBe("replays");
    expect(connectTabChoice(without, "oauth", "replays")).toBeNull();
  });

  test("the connected notice waits for the provider signed in and names its launch model", () => {
    const signedOut = {
      ...SNAPSHOT,
      providers: [provider("anthropic", ["oauth"])],
      launchSelection: { model: "", reasoning: "medium" },
    };
    expect(connectedNotice(signedOut, "anthropic")).toBeNull();
    const signedIn = {
      ...signedOut,
      providers: [{ ...provider("anthropic", ["oauth"]), credential: "saved" as const }],
    };
    expect(connectedNotice(signedIn, "anthropic")).toBe("Connected to Anthropic.");
    expect(
      connectedNotice(
        { ...signedIn, launchSelection: { model: "anthropic/opus", reasoning: "high" } },
        "anthropic",
      ),
    ).toBe("Connected to Anthropic. New chats use OPUS.");
    // A launch model whose provider is not signed in runs no turn: it is not named.
    expect(
      connectedNotice(
        { ...signedIn, launchSelection: { model: "codex/big", reasoning: "medium" } },
        "anthropic",
      ),
    ).toBe("Connected to Anthropic.");
  });

  test("the notice names the launch model the snapshot has now", () => {
    const signedIn = {
      ...SNAPSHOT,
      providers: [{ ...provider("anthropic", ["oauth"]), credential: "saved" as const }],
      models: [model("anthropic", "opus", ["off"]), model("anthropic", "haiku", ["off"])],
    };
    const at = (model: string) =>
      connectedNotice({ ...signedIn, launchSelection: { model, reasoning: "off" } }, "anthropic");
    expect(at("anthropic/opus")).toBe("Connected to Anthropic. New chats use OPUS.");
    expect(at("anthropic/haiku")).toBe("Connected to Anthropic. New chats use HAIKU.");
    // Signed out again: no notice.
    expect(
      connectedNotice({ ...signedIn, providers: [provider("anthropic", ["oauth"])] }, "anthropic"),
    ).toBeNull();
  });
});

test("another mount's read is followed at once when idle, else once by the running work's end", () => {
  let rereads = 0;
  const follower = followSettingsReads(() => {
    rereads += 1;
  });
  follower.changed();
  expect(rereads).toBe(1);
  // A change during this mount's read: one read after it, not one per change.
  const read = follower.start(true);
  follower.changed();
  follower.changed();
  expect(rereads).toBe(1);
  read();
  expect(rereads).toBe(2);
  // A change during a command, before its own read starts: that read covers it.
  const save = follower.start(false);
  follower.changed();
  const saveRead = follower.start(true);
  saveRead();
  save();
  expect(rereads).toBe(2);
  // A change during the command's read: one read after the command ends.
  const save2 = follower.start(false);
  const save2Read = follower.start(true);
  follower.changed();
  save2Read();
  expect(rereads).toBe(2);
  save2();
  expect(rereads).toBe(3);
  // An end called twice counts once.
  const twice = follower.start(true);
  twice();
  twice();
  follower.changed();
  expect(rereads).toBe(4);
});

test("an interrupted sign-in's mark shows only where it began, which clears it", () => {
  const values = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
  markLoginInterrupted("dock", storage);
  // Studio's AI tab mounts first: the dock's mark is not its own and stays.
  expect(interruptedLogin("studio", storage)).toBe(false);
  expect(interruptedLogin("dock", storage)).toBe(true);
  expect(interruptedLogin("dock", storage)).toBe(false);
  markLoginInterrupted("studio", storage);
  expect(interruptedLogin("dock", storage)).toBe(false);
  expect(interruptedLogin("studio", storage)).toBe(true);
  // No storage (blocked, privacy mode): nothing was interrupted.
  const blocked = () => {
    throw new Error("blocked");
  };
  expect(interruptedLogin("dock", blocked)).toBe(false);
  expect(() => markLoginInterrupted("dock", blocked)).not.toThrow();
  // The Connect tab keeps its own mark: the AI tab and Quick settings leave it.
  markLoginInterrupted("setup", storage);
  expect(interruptedLogin("studio", storage)).toBe(false);
  expect(interruptedLogin("dock", storage)).toBe(false);
  expect(interruptedLogin("setup", storage)).toBe(true);
});

test("a sign-in method select names Pi's methods and puts a code method first", () => {
  // Pi's Anthropic login: the browser first, then the pasted code.
  expect(
    loginMethodOptions([
      { id: "browser", label: "Browser" },
      { id: "copy_code", label: "Copy code" },
    ]),
  ).toEqual([
    { id: "copy_code", label: "Paste a code" },
    { id: "browser", label: "Sign in in this browser" },
  ]);
  // OpenAI Codex: the device code first; an unknown method keeps Pi's label, before the browser.
  expect(
    loginMethodOptions([
      { id: "browser", label: "Browser" },
      { id: "magic_link", label: "Email me a link" },
      { id: "device_code", label: "Device code" },
    ]),
  ).toEqual([
    { id: "device_code", label: "Enter a code on another device" },
    { id: "magic_link", label: "Email me a link" },
    { id: "browser", label: "Sign in in this browser" },
  ]);
});

test("a sign-in opens its page once, at a link without a code, with the user's activation", () => {
  const event = (fields: object) =>
    ({ revision: 2, attemptId: "a", ...fields }) as SettingsLoginEventV2;
  const link = event({ kind: "notify", message: "Open", url: "https://example.test/oauth" });
  expect(signInPageOpens(link, "oauth", false, true)).toBe(true);
  // No activation (Safari, a slow start), a second link, an API key: the button is the way.
  expect(signInPageOpens(link, "oauth", false, false)).toBe(false);
  expect(signInPageOpens(link, "oauth", true, true)).toBe(false);
  expect(signInPageOpens(link, "api-key", false, true)).toBe(false);
  // A device code opens with Copy code and open; a question (Copilot's domain) or a notice opens nothing.
  const code = event({
    kind: "notify",
    message: "Open",
    url: "https://example.test/device",
    code: "AB-12",
  });
  expect(signInPageOpens(code, "oauth", false, true)).toBe(false);
  const domain = event({ kind: "prompt", promptId: "p", promptType: "text", message: "Domain" });
  expect(signInPageOpens(domain, "oauth", false, true)).toBe(false);
  expect(signInPageOpens(event({ kind: "notify", message: "Working" }), "oauth", false, true)).toBe(
    false,
  );
});

describe("a sign-in card's phase and step", () => {
  const event = (fields: object) =>
    ({ revision: 2, attemptId: "a", ...fields }) as SettingsLoginEventV2;
  const prompt = (promptType: string) =>
    event({ kind: "prompt", promptId: "p", promptType, message: "m", options: undefined });
  const idle = {
    confirming: false,
    failed: false,
    method: "oauth",
    event: null,
    link: null,
    running: false,
    answered: false,
    opened: false,
    loopback: false,
  } as const;
  const page = { url: "https://example.test/oauth" };

  test("each state of a running sign-in has its phase; a saved or cancelled one shows no card", () => {
    expect(signInPhase(idle)).toBe(null);
    expect(signInPhase({ ...idle, confirming: true })).toBe("warning");
    expect(signInPhase({ ...idle, running: true })).toBe("starting");
    expect(signInPhase({ ...idle, running: true, event: prompt("select") })).toBe("method");
    // A pasted code under the page; in karstbox's loopback, the page's address; with no page, a question.
    expect(signInPhase({ ...idle, running: true, event: prompt("manual-code"), link: page })).toBe(
      "paste",
    );
    expect(
      signInPhase({ ...idle, running: true, event: prompt("text"), link: page, loopback: true }),
    ).toBe("address");
    expect(signInPhase({ ...idle, running: true, event: prompt("text") })).toBe("prompt");
    expect(signInPhase({ ...idle, running: true, link: { ...page, code: "AB-12" } })).toBe(
      "device",
    );
    // A page that finishes by itself waits once it opened or the answer went.
    expect(signInPhase({ ...idle, running: true, link: page })).toBe("link");
    expect(signInPhase({ ...idle, running: true, link: page, opened: true })).toBe("waiting");
    expect(signInPhase({ ...idle, running: true, link: page, answered: true })).toBe("waiting");
    const done = (outcome: string) => event({ kind: "done", outcome });
    expect(signInPhase({ ...idle, event: done("saved") })).toBe(null);
    expect(signInPhase({ ...idle, event: done("cancelled") })).toBe(null);
    expect(signInPhase({ ...idle, event: done("failed") })).toBe("failed");
    expect(signInPhase({ ...idle, event: done("unknown") })).toBe("failed");
    expect(signInPhase({ ...idle, failed: true })).toBe("failed");
  });

  test("an API key asks, saves and, refused, asks again", () => {
    const key = { ...idle, method: "api-key" } as const;
    expect(signInPhase({ ...key, running: true })).toBe("starting");
    expect(signInPhase({ ...key, running: true, event: prompt("secret") })).toBe("key");
    expect(signInPhase({ ...key, running: true, answered: true })).toBe("saving");
    expect(signInPhase({ ...key, event: event({ kind: "done", outcome: "failed" }) })).toBe(
      "refused",
    );
    expect(signInPhase({ ...key, event: event({ kind: "done", outcome: "unknown" }) })).toBe(
      "failed",
    );
  });

  test("steps count the subscription warning, Pi's method select and the sign-in", () => {
    const step = (
      id: string,
      phase: Parameters<typeof signInStep>[0]["phase"],
      more: { karstbox?: boolean; askedMethod?: boolean; method?: "oauth" | "api-key" } = {},
    ) => {
      const { index, count } = signInStep({
        provider: { id, label: id },
        method: more.method ?? "oauth",
        phase,
        karstbox: more.karstbox ?? false,
        askedMethod: more.askedMethod ?? false,
      });
      return `${index + 1} of ${count}`;
    };
    // Claude Pro/Max: warning, method, sign-in; a start waits on the method until Pi asked it.
    expect(step("anthropic", "warning")).toBe("1 of 3");
    expect(step("anthropic", "starting")).toBe("2 of 3");
    expect(step("anthropic", "method", { askedMethod: true })).toBe("2 of 3");
    expect(step("anthropic", "starting", { askedMethod: true })).toBe("3 of 3");
    expect(step("anthropic", "paste", { askedMethod: true })).toBe("3 of 3");
    expect(step("anthropic", "failed")).toBe("3 of 3");
    // karstbox answers Anthropic's select itself; Codex still asks there.
    expect(step("anthropic", "paste", { karstbox: true })).toBe("2 of 2");
    expect(step("openai-codex", "device", { karstbox: true })).toBe("3 of 3");
    // xAI: warning and its device code. OpenRouter: one step. An API key: one step.
    expect(step("xai", "warning")).toBe("1 of 2");
    expect(step("xai", "device")).toBe("2 of 2");
    expect(step("openrouter", "link")).toBe("1 of 1");
    expect(step("anthropic", "key", { method: "api-key" })).toBe("1 of 1");
    // A select from a provider not known to ask one still counts.
    expect(step("radius", "method", { askedMethod: true })).toBe("1 of 2");
  });

  test("each step has its title and line, naming the provider or its company", () => {
    const text = (id: string, label: string, phase: Parameters<typeof signInStep>[0]["phase"]) => {
      const { title, line } = signInStep({
        provider: { id, label },
        method: phase === "key" || phase === "saving" || phase === "refused" ? "api-key" : "oauth",
        phase,
        karstbox: false,
        askedMethod: false,
      });
      return line === undefined ? title : `${title} / ${line}`;
    };
    expect(text("anthropic", "Anthropic", "warning")).toBe("Before you continue");
    expect(text("anthropic", "Anthropic", "method")).toBe("Choose how to sign in");
    expect(text("anthropic", "Anthropic", "paste")).toBe(
      "Sign in to Anthropic / Open the sign-in page, sign in, then paste the code it shows.",
    );
    expect(text("openai-codex", "OpenAI Codex", "device")).toBe(
      "Enter the code / Open OpenAI's page on any device and enter this code.",
    );
    expect(text("openrouter", "OpenRouter", "link")).toBe(
      "Sign in to OpenRouter / Sign in on OpenRouter's page. This finishes by itself once you have.",
    );
    expect(text("openrouter", "OpenRouter", "waiting")).toBe(
      "Finishing sign-in / Finish on OpenRouter's page. This updates by itself.",
    );
    expect(text("openai", "OpenAI", "refused")).toBe("Add an API key / Paste a key from OpenAI.");
    expect(text("anthropic", "Anthropic", "failed")).toBe("Sign-in did not finish");
    // A failure says whether the key or sign-in may have gone through (`unknown`: the service's
    // unknown outcome, lost login events, an unconfirmed answer) or did not (a refused start).
    const failed = (method: "oauth" | "api-key", unknown: boolean): string =>
      signInStep({
        provider: { id: "openai", label: "OpenAI" },
        method,
        phase: "failed",
        unknown,
        karstbox: false,
        askedMethod: false,
      }).title;
    expect(failed("api-key", false)).toBe("The key was not saved");
    expect(failed("api-key", true)).toBe("The key may have been saved");
    expect(failed("oauth", false)).toBe("Sign-in did not finish");
    expect(failed("oauth", true)).toBe("Sign-in may have finished");
  });
});

test("a sign-in clears the login only when its provider is signed in with a model", () => {
  const at = (credential: "saved" | "none", models: string[]) =>
    providerRunsTurns(
      {
        ...SNAPSHOT,
        providers: [
          { id: "anthropic", label: "Anthropic", methods: ["oauth"], kinds: ["agent"], credential },
        ],
        models: models.map((provider) => model(provider, "m", ["off"])),
      },
      "anthropic",
    );
  expect(at("saved", ["anthropic"])).toBe(true);
  expect(at("saved", ["codex"])).toBe(false);
  expect(at("none", ["anthropic"])).toBe(false);
});

describe("Karst keys", () => {
  const entry = (key: string): KarstKeyEntry => ({ key, label: `label-${key}`, addedAt: 1 });
  const keys = ["a", "b", "c"].map(entry);

  test("the list file keeps its order and refuses a malformed entry", () => {
    expect(parseKarstKeyList(JSON.stringify(keys)).map((item) => item.key)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(parseKarstKeyList(undefined)).toEqual([]);
    expect(() => parseKarstKeyList(JSON.stringify([{ key: "a" }]))).toThrow();
    expect(() => parseKarstKeyList("{}")).toThrow();
  });

  test("the next key is the first other one in list order with balance above zero", () => {
    const balances = new Map<string, number | null>([
      ["a", 3],
      ["b", 0],
      ["c", 2],
    ]);
    expect(nextKarstKey(keys, balances, "a")).toBe("c");
    expect(nextKarstKey(keys, balances, "c")).toBe("a");
    // An unread balance does not count.
    expect(nextKarstKey(keys, new Map([["b", null]]), "a")).toBeNull();
  });

  test("removing the active key moves the credential to the first key left with balance", () => {
    const balances = new Map<string, number | null>([
      ["b", 0],
      ["c", 1.5],
    ]);
    const removal = karstKeyRemoval(keys, "a", "a", balances);
    expect(removal.keys.map((item) => item.key)).toEqual(["b", "c"]);
    expect(removal.credential).toEqual({ key: "c" });
  });

  test("removing a key that is not active keeps the credential", () => {
    expect(karstKeyRemoval(keys, "b", "a", new Map()).credential).toBe("keep");
  });

  test("removing the last key, or the active one with no balance left, clears the credential", () => {
    expect(karstKeyRemoval([entry("a")], "a", "a", new Map())).toEqual({
      keys: [],
      credential: "clear",
    });
    expect(karstKeyRemoval(keys, "a", "a", new Map([["b", 0]])).credential).toBe("clear");
  });
});

describe("karst in generic provider lists", () => {
  const karst = (credential: "saved" | "none") => ({
    ...SNAPSHOT,
    providers: [
      ...SNAPSHOT.providers,
      {
        id: "karst",
        label: "Karst",
        methods: ["api-key" as const],
        credential,
        kinds: ["agent" as const, "classifier" as const],
      },
    ],
  });

  test("karst is in no generic list, signed in or not: its keys come only from the Karst keys block", () => {
    expect(genericProvider({ id: "karst" })).toBe(false);
    expect(genericProvider({ id: "openrouter" })).toBe(true);
    for (const credential of ["saved", "none"] as const) {
      const snapshot = karst(credential);
      const ids = dockProviders(snapshot).flatMap((entry) =>
        entry.kind === "provider" ? [entry.provider.id] : entry.providers.map((p) => p.id),
      );
      expect(ids).not.toContain("karst");
      expect(ids).toContain("openrouter");
      for (const method of ["api-key", "oauth"] as const) {
        const { listed, rest } = connectProviders(snapshot, method, "karst", ["karst"]);
        expect([...listed, ...rest].map((p) => p.id)).not.toContain("karst");
      }
    }
    // A saved Karst key still runs turns: the setup closes on it.
    expect(
      providerRunsTurns(
        { ...karst("saved"), models: [model("karst", "openai/gpt-6.1-terra", ["off"])] },
        "karst",
      ),
    ).toBe(true);
  });
});

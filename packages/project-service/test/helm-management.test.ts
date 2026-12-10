import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createClassifierStores, type ClassifierStores } from "../src/classifier-stores.js";
import { DEFAULT_CLASSIFIER_SETTINGS } from "@karst/classifier/settings-store";

import {
  createHelmManagement,
  LOGIN_ATTEMPT_MS,
  type HelmManagementSession,
} from "../src/helm-management.js";
import {
  createHelmConfiguration,
  HelmConfigurationError,
  type HelmConfiguration,
  type HelmConfigurationObservation,
} from "../src/helm-configuration.js";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { decodeBoundaryError, encodeBoundaryError } from "../src/boundary-channel.js";
import {
  HELM_SETTINGS_FAILURE_REASONS,
  helmSettingsFailed,
  type HelmSettingsFailureReason,
} from "../src/diagnostics.js";
import type { AgentProviderPreferencesStore } from "../src/agent-provider-preferences.js";
import type { LocatedProjectRoot } from "../src/project-root.js";
import { savePiApiKey } from "./helpers/classifier-test-stores.js";
import { inProcessPiService } from "./helpers/in-process-pi-service.js";
import { createKarstKeys } from "../src/karst-keys.js";
import { TWO_LAUNCH_INSTRUCTION_SETS } from "./fixtures/instruction-sets.js";
import { parseSettingsLaunchV1, type SettingsCommandV1 } from "@karst/chat/settings-protocol";
import { KARST_WORKSPACE_ID } from "@karst/chat/karst-provider";

const project: LocatedProjectRoot = {
  root: "/isolated/project",
  configurationPath: "/isolated/project/karst.config.json",
  karstDirectory: "/isolated/project/.karst",
  socketsDirectory: "/isolated/project/.karst/sockets",
  controlSocketPath: "/isolated/project/.karst/sockets/control.sock",
};

function fixture(
  input: {
    readonly loginCommittedFailure?: boolean;
    readonly loginFailure?: (answer: string) => Error;
    readonly replaceFails?: boolean;
    readonly classifier?: ClassifierStores;
  } = {},
) {
  let view: HelmConfigurationObservation = {
    providers: [
      {
        id: "fixture",
        name: "Fixture",
        login: ["api_key", "oauth"],
        savedCredential: null,
        configured: true,
      },
    ],
    models: [
      {
        provider: "fixture",
        id: "safe-model",
        name: "Safe model",
        thinkingLevels: ["off", "low", "high"],
      },
    ],
    defaultModel: { global: null, project: null, effective: null, source: "unset" },
    thinkingLevel: { global: null, project: null, effective: null, source: "unset" },
  };
  let selected: Awaited<ReturnType<AgentProviderPreferencesStore["read"]>> = null;
  let pending = false;
  let routesChanged = 0;
  let savedSecret: string | undefined;
  // Serializes like the session's configuration lock, so a held lock blocks the next mutation.
  let tail = Promise.resolve();
  const preferences: AgentProviderPreferencesStore = {
    async read() {
      return selected;
    },
    async replace(_project, value) {
      if (input.replaceFails) throw new Error("SENTINEL_PRIVATE_REPLACE_ERROR_9182");
      selected = value;
    },
  };
  // One live child, conversation "session-1"; any other conversation has none.
  const session: HelmManagementSession = {
    configurationState(conversationId) {
      return conversationId !== "session-1"
        ? { status: "stopped" as const }
        : {
            status: pending ? ("pending-apply" as const) : ("running" as const),
            sessionId: "session-1",
            model: { provider: "fixture", id: "safe-model" },
            thinkingLevel: "low",
          };
    },
    withConfigurationMutation(operation) {
      const run = tail.then(() => operation(new AbortController().signal));
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    markConfigurationPending() {
      pending = true;
    },
    anyPendingApply() {
      return pending;
    },
    routesChanged() {
      routesChanged += 1;
    },
    async applyConfiguration(conversationId, precondition) {
      await precondition?.();
      if (conversationId !== "session-1") return { status: "stopped" as const };
      pending = false;
      return this.configurationState(conversationId);
    },
  };
  const configuration: HelmConfiguration = {
    async observe() {
      return view;
    },
    async login(_provider, _type, interaction) {
      interaction.notify({
        type: "auth_url",
        url: "https://login.example.test/",
        instructions: "SENTINEL_PROVIDER_NOTICE_9182",
      });
      savedSecret = await interaction.prompt({ type: "secret", message: "Enter key" });
      view = {
        ...view,
        providers: [{ ...view.providers[0]!, savedCredential: "api_key", configured: true }],
      };
      if (input.loginCommittedFailure)
        throw new HelmConfigurationError("credential-committed", true);
      if (input.loginFailure) throw input.loginFailure(savedSecret!);
      return view;
    },
    async logout() {
      return view;
    },
    async saveDefaults(value) {
      view = {
        ...view,
        defaultModel: {
          global: { provider: value.provider, modelId: value.modelId },
          project: null,
          effective: { provider: value.provider, modelId: value.modelId },
          source: "global",
        },
      };
      return view;
    },
  };
  const management = createHelmManagement({
    session,
    project,
    env: { HOME: "/isolated/home" },
    preferences,
    configuration,
    instructionSets: TWO_LAUNCH_INSTRUCTION_SETS,
    ...(input.classifier === undefined ? {} : { classifier: input.classifier }),
  });
  return {
    management,
    configuration,
    routesChanged: () => routesChanged,
    setView(value: HelmConfigurationObservation) {
      view = value;
    },
    get selected() {
      return selected;
    },
    get savedSecret() {
      return savedSecret;
    },
  };
}

describe("Helm settings management", () => {
  it("distinguishes saved, externally configured and missing credentials and lists only credentialed models", async () => {
    const state = fixture();
    const view = await state.configuration.observe();
    state.setView({
      ...view,
      providers: [
        { ...view.providers[0]!, id: "saved", savedCredential: "api_key", configured: true },
        { ...view.providers[0]!, id: "external", configured: true },
        { ...view.providers[0]!, id: "missing", configured: false },
      ],
      models: ["saved", "external", "missing"].map((provider) => ({
        ...view.models[0]!,
        provider,
      })),
    });
    const snapshot = await state.management.settingsSnapshot("tab-a");
    expect(snapshot.providers).toEqual([
      expect.objectContaining({ id: "saved", credential: "saved" }),
      expect.objectContaining({ id: "external", credential: "ambient" }),
      expect.objectContaining({ id: "missing", credential: "none" }),
    ]);
    expect(snapshot.models.map((model) => model.provider)).toEqual(["saved", "external"]);
  });

  it("tags each provider with the kinds of model it serves: agent from Pi's chat catalog, classifier where classifier runs", async () => {
    const state = fixture();
    const view = await state.configuration.observe();
    state.setView({
      ...view,
      providers: [
        view.providers[0]!,
        ...["typesafe", "openrouter", "other"].map((id) => ({ ...view.providers[0]!, id })),
      ],
      models: ["fixture", "openrouter"].map((provider) => ({ ...view.models[0]!, provider })),
    });
    const snapshot = await state.management.settingsSnapshot("tab-a");
    expect(snapshot.providers.map(({ id, kinds }) => ({ id, kinds }))).toEqual([
      { id: "fixture", kinds: ["agent"] },
      { id: "typesafe", kinds: ["classifier"] },
      { id: "openrouter", kinds: ["agent", "classifier"] },
      { id: "other", kinds: [] },
    ]);
    // One classifier model per provider, the one classifier runs on, named from Pi's catalog.
    expect(snapshot.classifier.models).toContainEqual({
      provider: "typesafe",
      id: "jev-latest",
      name: "Jev",
    });
    expect(
      snapshot.classifier.models.filter((model) => model.provider === "openrouter"),
    ).toHaveLength(1);
  });

  it("registers closed settings failure reasons as typed KST_HELM_SETTINGS_FAILED or KST_HELM_SETTINGS_STORE_FAILED diagnostics", () => {
    expect(HELM_SETTINGS_FAILURE_REASONS).toEqual([
      "invalid-input",
      "unknown-provider",
      "unsupported-login",
      "store-unavailable",
      "settings-overridden",
      "settings-conflict",
      "credential-conflict",
      "credential-committed",
      "operation-failed",
      "guest-network-unavailable",
      "karst-key-refused",
      "karst-key-wrong-workspace",
      "karst-key-management",
      "karst-key-unchecked",
      "karst-key-list-full",
      "karst-key-login",
      "karst-balance-empty",
      "karst-retry-failed",
    ]);
    for (const reason of HELM_SETTINGS_FAILURE_REASONS) {
      const diagnostic = helmSettingsFailed(reason, "safe settings detail");
      expect(isProjectDiagnosticError(diagnostic)).toBe(true);
      // No settings choice repairs a failed store or configuration call.
      const store = reason === "store-unavailable" || reason === "operation-failed";
      expect(diagnostic).toMatchObject({
        code: store ? "KST_HELM_SETTINGS_STORE_FAILED" : "KST_HELM_SETTINGS_FAILED",
        fault: store ? "system" : "user",
        message: expect.stringContaining("safe settings detail"),
        repair: {
          id: store ? "report-system-fault" : "review-helm-settings",
          params: { component: "helm-settings", reason },
        },
      });
    }
    const unknownReason = helmSettingsFailed(
      "outside-registry" as HelmSettingsFailureReason,
      "safe settings detail",
    );
    // Its repair offers no such reason, so it is not rebuilt from Worker data.
    expect(isProjectDiagnosticError(decodeBoundaryError(encodeBoundaryError(unknownReason)))).toBe(
      false,
    );
  });

  it("saves an explicit model in Pi and the project launch owner, then refuses a stale edit", async () => {
    const state = fixture();
    const { management } = state;
    const before = await management.settingsSnapshot("tab-a");
    expect(before.models[0]).toEqual({
      provider: "fixture",
      id: "safe-model",
      name: "Safe model",
      thinkingLevels: ["off", "low", "high"],
    });
    // No saved preference: the only signed-in provider's first model (`defaultPiSelection`).
    expect(before.launchSelection).toEqual({ model: "fixture/safe-model", reasoning: "medium" });
    const saved = await management.settingsCommand("tab-a", {
      revision: 1,
      id: "save-1",
      op: "save-defaults",
      expectedGeneration: before.generation,
      provider: "fixture",
      modelId: "safe-model",
      thinkingLevel: "high",
    });
    expect(saved).toMatchObject({ ok: true, status: "pending-apply" });
    expect((await management.settingsSnapshot("tab-a")).projectSelection).toEqual({
      model: "fixture/safe-model",
      reasoning: "high",
    });
    expect((await management.settingsSnapshot("tab-a")).launchSelection).toEqual({
      model: "fixture/safe-model",
      reasoning: "high",
    });
    // The launch read observes Pi's configuration once, for the login check; a start under a
    // saved model observes nothing.
    const observe = vi.spyOn(state.configuration, "observe");
    // It also offers a new chat the registered instruction sets, as the wire decodes them.
    const launch = parseSettingsLaunchV1(await management.settingsLaunch("tab-a"));
    expect(launch).toMatchObject({
      revision: 1,
      launchSelection: { model: "fixture/safe-model", reasoning: "high" },
      instructionSets: TWO_LAUNCH_INSTRUCTION_SETS,
    });
    expect(launch).not.toHaveProperty("loginRequired");
    expect(observe).toHaveBeenCalledTimes(1);
    expect(await management.launchSelection()).toMatchObject({ model: "fixture/safe-model" });
    expect(observe).toHaveBeenCalledTimes(1);
    observe.mockRestore();
    expect(state.selected?.model).toBe("fixture/safe-model");
    const stale = await management.settingsCommand("tab-b", {
      revision: 1,
      id: "save-2",
      op: "save-defaults",
      expectedGeneration: before.generation,
      provider: "fixture",
      modelId: "safe-model",
    });
    expect(stale).toMatchObject({ ok: false, status: "refused" });
  });

  it("with nothing saved, launches the observed default and reports a required login", async () => {
    const state = fixture();
    const { management } = state;
    const signedOut = (await state.configuration.observe()) as HelmConfigurationObservation;
    state.setView({
      ...signedOut,
      providers: [{ ...signedOut.providers[0]!, configured: false }],
    });
    // No credential and no Terra or Sonnet in this catalogue: the fixed default.
    expect(parseSettingsLaunchV1(await management.settingsLaunch("tab-a"))).toMatchObject({
      launchSelection: { model: "openai-codex/gpt-6.1-terra", reasoning: "medium" },
      loginRequired: true,
    });
    state.setView(signedOut);
    expect(await management.launchSelection()).toEqual({
      harness: "pi",
      model: "fixture/safe-model",
      reasoning: "medium",
    });
    // An unreadable Pi configuration starts on the fixed default and shows no login step.
    const observe = vi
      .spyOn(state.configuration, "observe")
      .mockRejectedValue(new HelmConfigurationError("store-unavailable"));
    const failed = parseSettingsLaunchV1(await management.settingsLaunch("tab-a"));
    expect(failed.launchSelection).toEqual({
      model: "openai-codex/gpt-6.1-terra",
      reasoning: "medium",
    });
    expect(failed).not.toHaveProperty("loginRequired");
    expect((await management.launchSelection()).model).toBe("openai-codex/gpt-6.1-terra");
    observe.mockRestore();
    expect(state.selected).toBeNull();
  });

  it("projects effective defaults separately from global defaults", async () => {
    const state = fixture();
    state.setView({
      providers: [],
      models: [],
      defaultModel: {
        global: { provider: "global", modelId: "global-model" },
        project: { provider: "project", modelId: "project-model" },
        effective: { provider: "project", modelId: "project-model" },
        source: "project",
      },
      thinkingLevel: { global: "low", project: "high", effective: "high", source: "project" },
    });
    const snapshot = await state.management.settingsSnapshot("tab-a");
    expect(snapshot.defaults).toEqual({
      provider: "global",
      modelId: "global-model",
      thinkingLevel: "low",
    });
    expect(snapshot.effectiveDefaults).toEqual({
      provider: "project",
      modelId: "project-model",
      thinkingLevel: "high",
    });
  });

  it("reports a Pi defaults write followed by a failed project selection as unknown", async () => {
    const { management } = fixture({ replaceFails: true });
    const command = await management.settingsCommand("tab-a", {
      revision: 1,
      id: "partial-defaults",
      op: "save-defaults",
      provider: "fixture",
      modelId: "safe-model",
    });
    expect(command).toMatchObject({
      ok: false,
      status: "unknown",
      error: {
        code: "KST_HELM_SETTINGS_STORE_FAILED",
        message: expect.stringContaining("Pi defaults were saved"),
      },
    });
    expect(command.error?.message).toContain("project selection");
    expect(JSON.stringify(command)).not.toContain("SENTINEL_PRIVATE_REPLACE_ERROR_9182");
    expect(await management.settingsSnapshot("tab-a", "session-1")).toMatchObject({
      defaults: { provider: "fixture", modelId: "safe-model" },
      projectSelection: null,
      running: { status: "pending-apply" },
    });
  });

  it("reports the named conversation's child, refuses a stale Apply, and applies only the named conversation", async () => {
    const { management } = fixture();
    const old = await management.settingsSnapshot("tab-a");
    // Without a conversation, or for one without a child, `running` is stopped; the generation
    // covers project configuration only.
    expect(old.running).toEqual({ status: "stopped" });
    expect((await management.settingsSnapshot("tab-a", "session-1")).running).toMatchObject({
      status: "running",
      sessionId: "session-1",
    });
    expect((await management.settingsSnapshot("tab-a", "session-1")).generation).toBe(
      old.generation,
    );
    expect(
      await management.settingsCommand("tab-b", {
        revision: 1,
        id: "defaults-1",
        op: "save-defaults",
        expectedGeneration: old.generation,
        provider: "fixture",
        modelId: "safe-model",
      }),
    ).toMatchObject({ ok: true, status: "pending-apply" });
    expect(
      await management.settingsCommand("tab-a", {
        revision: 1,
        id: "apply-stale",
        op: "apply",
        conversationId: "session-1",
        expectedGeneration: old.generation,
      }),
    ).toMatchObject({ ok: false, status: "refused" });
    expect((await management.settingsSnapshot("tab-b", "session-1")).running.status).toBe(
      "pending-apply",
    );
    const current = await management.settingsSnapshot("tab-b");
    expect(
      await management.settingsCommand("tab-b", {
        revision: 1,
        id: "apply-other",
        op: "apply",
        conversationId: "session-2",
        expectedGeneration: current.generation,
      }),
    ).toMatchObject({ ok: true, status: "saved" });
    expect((await management.settingsSnapshot("tab-b", "session-1")).running.status).toBe(
      "pending-apply",
    );
    expect(
      await management.settingsCommand("tab-b", {
        revision: 1,
        id: "apply-current",
        op: "apply",
        conversationId: "session-1",
        expectedGeneration: current.generation,
      }),
    ).toMatchObject({ ok: true, status: "applied" });
    expect((await management.settingsSnapshot("tab-b", "session-1")).running.status).toBe(
      "running",
    );
  });

  it("keeps the secret on the initiating private callback and rejects foreign or duplicate answers", async () => {
    const state = fixture();
    const start = await state.management.settingsCommand("tab-a", {
      revision: 1,
      id: "login-1",
      op: "start-login",
      provider: "fixture",
      loginType: "api-key",
    });
    expect(start).toMatchObject({ ok: true, status: "pending-login" });
    const attemptId = start.attemptId!;
    const notice = await state.management.settingsLoginEvent(
      "tab-a",
      attemptId,
      new AbortController().signal,
    );
    expect(notice).toMatchObject({ kind: "notify", url: "https://login.example.test/" });
    expect(JSON.stringify(notice)).not.toContain("SENTINEL_PROVIDER_NOTICE_9182");
    const prompt = await state.management.settingsLoginEvent(
      "tab-a",
      attemptId,
      new AbortController().signal,
    );
    expect(prompt).toMatchObject({ kind: "prompt", promptType: "secret" });
    if (prompt.kind !== "prompt") throw new Error("expected private prompt");
    await expect(
      state.management.settingsLoginEvent("tab-b", attemptId, new AbortController().signal),
    ).rejects.toThrow();
    const secret = "SENTINEL_PRIVATE_KEY_9182";
    const foreign = await state.management.settingsLoginAnswer("tab-b", {
      revision: 1,
      attemptId,
      promptId: prompt.promptId,
      value: secret,
    });
    expect(foreign.ok).toBe(false);
    const answered = await state.management.settingsLoginAnswer("tab-a", {
      revision: 1,
      attemptId,
      promptId: prompt.promptId,
      value: secret,
    });
    expect(answered.ok).toBe(true);
    expect(
      (
        await state.management.settingsLoginAnswer("tab-a", {
          revision: 1,
          attemptId,
          promptId: prompt.promptId,
          value: secret,
        })
      ).ok,
    ).toBe(false);
    const done = await state.management.settingsLoginEvent(
      "tab-a",
      attemptId,
      new AbortController().signal,
    );
    expect(done).toMatchObject({ kind: "done", outcome: "saved" });
    expect(state.savedSecret).toBe(secret);
    expect(
      JSON.stringify([
        start,
        notice,
        prompt,
        answered,
        done,
        await state.management.settingsSnapshot("tab-b"),
      ]),
    ).not.toContain(secret);
  });

  it("relays a select prompt's ids and Pi's labels and takes only a listed id", async () => {
    const state = fixture();
    let chosen: string | undefined;
    state.configuration.login = async (_provider, _type, interaction) => {
      chosen = await interaction.prompt({
        type: "select",
        message: "Select Anthropic login method:",
        options: [
          { id: "browser", label: "Browser" },
          { id: "copy_code", label: "Copy code", description: "Paste it here" },
        ],
      });
      return state.configuration.observe();
    };
    const start = await state.management.settingsCommand("tab-a", {
      revision: 1,
      id: "login-select",
      op: "start-login",
      provider: "fixture",
      loginType: "oauth",
    });
    const attemptId = start.attemptId!;
    const prompt = await state.management.settingsLoginEvent(
      "tab-a",
      attemptId,
      new AbortController().signal,
    );
    expect(prompt).toMatchObject({
      revision: 2,
      kind: "prompt",
      promptType: "select",
      options: [
        { id: "browser", label: "Browser" },
        { id: "copy_code", label: "Copy code" },
      ],
    });
    if (prompt.kind !== "prompt") throw new Error("expected a select prompt");
    const answer = (value: string) =>
      state.management.settingsLoginAnswer("tab-a", {
        revision: 1,
        attemptId,
        promptId: prompt.promptId,
        value,
      });
    expect((await answer("Copy code")).ok).toBe(false);
    expect((await answer("copy_code")).ok).toBe(true);
    expect(
      await state.management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal),
    ).toMatchObject({ kind: "done", outcome: "saved" });
    expect(chosen).toBe("copy_code");
  });

  it.each([
    [
      "a pasted key",
      "SENTINEL_PRIVATE_KEY_9182",
      (answer: string) => new Error(`token request failed (401): invalid key ${answer}`),
      "token request failed (401): invalid key [redacted]",
    ],
    [
      "a pasted callback's code",
      " http://127.0.0.1:1455/auth/callback?code=SENTINEL_CODE_9182&state=s \n",
      () =>
        new Error(
          "OpenAI OAuth token request failed (400): code SENTINEL_CODE_9182 was already used",
        ),
      "OpenAI OAuth token request failed (400): code [redacted] was already used",
    ],
    [
      "Pi's error under the configuration layer's",
      "SENTINEL_PRIVATE_KEY_9182",
      () =>
        new HelmConfigurationError("operation-failed", false, {
          cause: new Error("OAuth state mismatch"),
        }),
      "OAuth state mismatch",
    ],
  ])("reports Pi's failure with %s redacted", async (_name, answer, failure, shown) => {
    const { management } = fixture({ loginFailure: failure });
    const start = await management.settingsCommand("tab-a", {
      revision: 1,
      id: "login-failed",
      op: "start-login",
      provider: "fixture",
      loginType: "api-key",
    });
    const attemptId = start.attemptId!;
    await management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal);
    const prompt = await management.settingsLoginEvent(
      "tab-a",
      attemptId,
      new AbortController().signal,
    );
    if (prompt.kind !== "prompt") throw new Error("expected private prompt");
    await management.settingsLoginAnswer("tab-a", {
      revision: 1,
      attemptId,
      promptId: prompt.promptId,
      value: answer,
    });
    const done = await management.settingsLoginEvent(
      "tab-a",
      attemptId,
      new AbortController().signal,
    );
    expect(done).toEqual({
      revision: 2,
      attemptId,
      kind: "done",
      outcome: "failed",
      message: shown,
    });
  });

  it("reports a committed credential synchronization failure as unknown and re-observable", async () => {
    const { management } = fixture({ loginCommittedFailure: true });
    const start = await management.settingsCommand("tab-a", {
      revision: 1,
      id: "login-unknown",
      op: "start-login",
      provider: "fixture",
      loginType: "api-key",
    });
    const attemptId = start.attemptId!;
    await management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal);
    const prompt = await management.settingsLoginEvent(
      "tab-a",
      attemptId,
      new AbortController().signal,
    );
    if (prompt.kind !== "prompt") throw new Error("expected private prompt");
    expect(
      (
        await management.settingsLoginAnswer("tab-a", {
          revision: 1,
          attemptId,
          promptId: prompt.promptId,
          value: "SENTINEL_PRIVATE_KEY_9182",
        })
      ).ok,
    ).toBe(true);
    expect(
      await management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal),
    ).toMatchObject({ kind: "done", outcome: "unknown" });
    expect(await management.settingsSnapshot("tab-a", "session-1")).toMatchObject({
      providers: [expect.objectContaining({ credential: "saved" })],
      running: { status: "pending-apply" },
    });
  });

  it("keeps a login open for a whole 15-minute device code and ends it at the attempt limit", async () => {
    vi.useFakeTimers();
    try {
      const { management } = fixture();
      const started = await management.settingsCommand("tab-a", {
        revision: 1,
        id: "login-device",
        op: "start-login",
        provider: "fixture",
        loginType: "api-key",
      });
      const attemptId = started.attemptId!;
      await management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal);
      expect(
        (await management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal))
          .kind,
      ).toBe("prompt");
      await vi.advanceTimersByTimeAsync(15 * 60_000 + 1_000);
      const reading = management.settingsLoginEvent(
        "tab-a",
        attemptId,
        new AbortController().signal,
      );
      // Still open after the device code's lifetime: the read only times out as `waiting`.
      await vi.advanceTimersByTimeAsync(25_000);
      expect(await reading).toMatchObject({ kind: "waiting" });
      await vi.advanceTimersByTimeAsync(LOGIN_ATTEMPT_MS - 15 * 60_000);
      expect(
        await management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal),
      ).toMatchObject({ kind: "done", outcome: "cancelled" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("replaces a pending login when any client starts another", async () => {
    const { management } = fixture();
    const first = (
      await management.settingsCommand("tab-a", {
        revision: 1,
        id: "login-first",
        op: "start-login",
        provider: "fixture",
        loginType: "api-key",
      })
    ).attemptId!;
    await management.settingsLoginEvent("tab-a", first, new AbortController().signal);
    expect(
      (await management.settingsLoginEvent("tab-a", first, new AbortController().signal)).kind,
    ).toBe("prompt");
    const waiting = management.settingsLoginEvent("tab-a", first, new AbortController().signal);
    const second = await management.settingsCommand("tab-b", {
      revision: 1,
      id: "login-second",
      op: "start-login",
      provider: "fixture",
      loginType: "oauth",
    });
    expect(second).toMatchObject({ ok: true, status: "pending-login" });
    expect(await waiting).toMatchObject({ attemptId: first, kind: "done", outcome: "cancelled" });
    await expect(
      management.settingsLoginEvent("tab-a", first, new AbortController().signal),
    ).rejects.toThrow();
    expect(
      await management.settingsLoginEvent("tab-b", second.attemptId!, new AbortController().signal),
    ).toMatchObject({ kind: "notify" });
  });

  it("saves a model while a login waits for the visitor", async () => {
    const { management } = fixture();
    const attemptId = (
      await management.settingsCommand("tab-a", {
        revision: 1,
        id: "login-held",
        op: "start-login",
        provider: "fixture",
        loginType: "api-key",
      })
    ).attemptId!;
    await management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal);
    expect(
      (await management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal)).kind,
    ).toBe("prompt");
    expect(
      await management.settingsCommand("tab-a", {
        revision: 1,
        id: "save-during-login",
        op: "save-defaults",
        provider: "fixture",
        modelId: "safe-model",
      }),
    ).toMatchObject({ ok: true });
  });

  it("aborts a private login when the initiating start request disconnects", async () => {
    const { management } = fixture();
    const request = new AbortController();
    const started = await management.settingsCommand(
      "tab-a",
      {
        revision: 1,
        id: "login-disconnect",
        op: "start-login",
        provider: "fixture",
        loginType: "api-key",
      },
      request.signal,
    );
    const attemptId = started.attemptId!;
    await management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal);
    const prompt = await management.settingsLoginEvent(
      "tab-a",
      attemptId,
      new AbortController().signal,
    );
    expect(prompt.kind).toBe("prompt");
    request.abort();
    expect(
      await management.settingsLoginEvent("tab-a", attemptId, new AbortController().signal),
    ).toMatchObject({ kind: "done", outcome: "cancelled" });
  });

  it("round-trips classifier settings and reports Pi's credential for the chosen provider", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-classifier-settings-"));
    try {
      const local: LocatedProjectRoot = {
        ...project,
        root,
        karstDirectory: join(root, ".karst"),
      };
      await mkdir(join(root, ".karst", "state"), { recursive: true });
      const stores = createClassifierStores(local, { PI_CODING_AGENT_DIR: join(root, "agent") });
      const { management } = fixture({ classifier: stores });
      const before = await management.settingsSnapshot("tab-a");
      expect(before.classifier).toMatchObject({
        settings: "ok",
        provider: "typesafe",
        helpers: false,
        spellCheck: true,
        nextSteps: true,
        chatTitles: true,
        credential: "none",
      });

      const saved = await management.settingsCommand("tab-a", {
        revision: 1,
        id: "j1",
        op: "save-classifier",
        expectedGeneration: before.generation,
        provider: "openrouter",
        model: "typesafe/jev-1.13",
        helpers: true,
        spellCheck: false,
        nextSteps: true,
        chatTitles: true,
      });
      expect(saved).toEqual({ revision: 1, id: "j1", ok: true, status: "saved" });
      expect(await stores.settings.read()).toEqual({
        provider: "openrouter",
        model: "typesafe/jev-1.13",
        helpers: true,
        spellCheck: false,
        nextSteps: true,
        chatTitles: true,
      });

      const stale = await management.settingsCommand("tab-a", {
        revision: 1,
        id: "j2",
        op: "save-classifier",
        expectedGeneration: before.generation,
        provider: "typesafe",
        model: "jev-latest",
        helpers: false,
        spellCheck: true,
        nextSteps: false,
        chatTitles: false,
      });
      expect(stale).toMatchObject({ ok: false, status: "refused" });
      // A model the provider does not serve in CLASSIFIER_MODELS is refused, and nothing is written.
      const generation = (await management.settingsSnapshot("tab-a")).generation;
      for (const model of ["jev-latest", "typesafe/jev-1.14"]) {
        expect(
          await management.settingsCommand("tab-a", {
            revision: 1,
            id: "j3",
            op: "save-classifier",
            expectedGeneration: generation,
            provider: "openrouter",
            model,
            helpers: false,
            spellCheck: true,
            nextSteps: false,
            chatTitles: false,
          }),
        ).toMatchObject({ ok: false, status: "refused" });
      }
      expect((await stores.settings.read()).helpers).toBe(true);

      // The credential is Pi's own entry for the provider; the snapshot reports presence only.
      await savePiApiKey(root, "sentinel-classifier-key-4471", "openrouter");
      const after = await management.settingsSnapshot("tab-a");
      expect(after.classifier).toMatchObject({
        settings: "ok",
        provider: "openrouter",
        helpers: true,
        spellCheck: false,
        nextSteps: true,
        chatTitles: true,
        credential: "configured",
      });
      expect(JSON.stringify(after)).not.toContain("sentinel-classifier-key");
      expect(
        await readFile(join(root, ".karst", "state", "classifier.json"), "utf8"),
      ).not.toContain("sentinel-classifier-key");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("saves nextSteps with no classifier credential, sending the snapshot's provider and model unchanged", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-next-steps-settings-"));
    try {
      const local: LocatedProjectRoot = {
        ...project,
        root,
        karstDirectory: join(root, ".karst"),
      };
      await mkdir(join(root, ".karst", "state"), { recursive: true });
      const stores = createClassifierStores(local, { PI_CODING_AGENT_DIR: join(root, "agent") });
      const { management } = fixture({ classifier: stores });
      const before = await management.settingsSnapshot("tab-a");
      expect(before.classifier).toMatchObject({ credential: "none", nextSteps: true });
      const { provider, model, helpers, spellCheck } = before.classifier;
      expect(
        await management.settingsCommand("tab-a", {
          revision: 1,
          id: "n1",
          op: "save-classifier",
          expectedGeneration: before.generation,
          provider,
          model,
          helpers,
          spellCheck,
          nextSteps: false,
          chatTitles: false,
        }),
      ).toEqual({ revision: 1, id: "n1", ok: true, status: "saved" });
      expect(await stores.settings.read()).toEqual({
        provider,
        model,
        helpers,
        spellCheck,
        nextSteps: false,
        chatTitles: false,
      });
      const after = await management.settingsSnapshot("tab-a");
      expect(after.classifier).toMatchObject({ credential: "none", nextSteps: false });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("saves the project route apart from classifier settings; an unset route is agent even with a classifier credential", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-route-settings-"));
    try {
      const local: LocatedProjectRoot = {
        ...project,
        root,
        karstDirectory: join(root, ".karst"),
      };
      await mkdir(join(root, ".karst", "state"), { recursive: true });
      const stores = createClassifierStores(local, { PI_CODING_AGENT_DIR: join(root, "agent") });
      const { management, routesChanged } = fixture({ classifier: stores });
      const before = await management.settingsSnapshot("tab-a");
      expect(before.route).toEqual({ settings: "ok", requested: null });
      // The launch read carries the project route, an unset one as agent.
      expect((await management.settingsLaunch("tab-a")).route).toBe("agent");

      // A classifier route without a credential is allowed; saving it keeps the session routes.
      await stores.routes.update((current) => ({
        ...current,
        sessionRoutes: { s1: "classifier-only" },
      }));
      const saved = await management.settingsCommand("tab-a", {
        revision: 1,
        id: "r1",
        op: "save-route",
        route: "classifier-only",
      });
      expect(saved).toEqual({ revision: 1, id: "r1", ok: true, status: "saved" });
      expect(await stores.routes.read()).toEqual({
        route: "classifier-only",
        sessionRoutes: { s1: "classifier-only" },
      });
      // Application chats that follow the project route show the new one.
      expect(routesChanged()).toBe(1);
      expect((await management.settingsLaunch("tab-a")).route).toBe("classifier-only");
      expect(await stores.settings.read()).toEqual(DEFAULT_CLASSIFIER_SETTINGS);
      expect((await management.settingsSnapshot("tab-a")).route).toEqual({
        settings: "ok",
        requested: "classifier-only",
      });

      // Clearing returns to agent, also while the classifier provider has a credential.
      await management.settingsCommand("tab-a", {
        revision: 1,
        id: "r2",
        op: "save-route",
        route: null,
      });
      await savePiApiKey(root, "sentinel-classifier-key-4472");
      expect((await management.settingsSnapshot("tab-a")).route).toEqual({
        settings: "ok",
        requested: null,
      });
      expect((await management.settingsLaunch("tab-a")).route).toBe("agent");
      expect((await stores.routes.read()).sessionRoutes).toEqual({ s1: "classifier-only" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("names the saved classifier model in the launch read while a classifier provider has a credential", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-launch-classifier-"));
    try {
      const local: LocatedProjectRoot = {
        ...project,
        root,
        karstDirectory: join(root, ".karst"),
      };
      await mkdir(join(root, ".karst", "state"), { recursive: true });
      const stores = createClassifierStores(local, { PI_CODING_AGENT_DIR: join(root, "agent") });
      const state = fixture({ classifier: stores });
      const agentOnly = (await state.configuration.observe()) as HelmConfigurationObservation;
      // Only the agent's provider has a credential: no classifier model.
      expect(
        parseSettingsLaunchV1(await state.management.settingsLaunch("tab-a")).classifier,
      ).toBeNull();
      const openRouter = {
        id: "openrouter",
        name: "OpenRouter",
        login: ["api_key" as const],
        savedCredential: "api_key" as const,
        configured: true,
      };
      state.setView({ ...agentOnly, providers: [...agentOnly.providers, openRouter] });
      await stores.settings.update((current) => ({
        ...current,
        provider: "openrouter",
        model: "typesafe/jev-1.13",
      }));
      expect(
        parseSettingsLaunchV1(await state.management.settingsLaunch("tab-a")).classifier,
      ).toEqual({
        provider: "openrouter",
        model: "typesafe/jev-1.13",
      });
      // A provider listed without a credential configures nothing.
      state.setView({
        ...agentOnly,
        providers: [
          ...agentOnly.providers,
          { ...openRouter, savedCredential: null, configured: false },
        ],
      });
      expect((await state.management.settingsLaunch("tab-a")).classifier).toBeNull();
      // An unreadable classifier.json names none.
      state.setView({ ...agentOnly, providers: [...agentOnly.providers, openRouter] });
      await writeFile(join(root, ".karst", "state", "classifier.json"), "not json\n");
      expect((await state.management.settingsLaunch("tab-a")).classifier).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports an unreadable classifier.json as KST_CLASSIFIER_SETTINGS_UNREADABLE inside the classifier block without breaking Settings", async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-classifier-unreadable-"));
    try {
      const { writeFile } = await import("node:fs/promises");
      const local: LocatedProjectRoot = {
        ...project,
        root,
        karstDirectory: join(root, ".karst"),
      };
      await mkdir(join(root, ".karst", "state"), { recursive: true });
      const stores = createClassifierStores(local, { PI_CODING_AGENT_DIR: join(root, "agent") });
      const settingsFile = join(root, ".karst", "state", "classifier.json");
      await writeFile(settingsFile, "not json\n");
      const { management } = fixture({ classifier: stores });
      const snapshot = await management.settingsSnapshot("tab-a");
      expect(snapshot.models).toHaveLength(1);
      expect(snapshot.classifier).toMatchObject({
        settings: "unreadable",
        provider: "typesafe",
        helpers: false,
        spellCheck: true,
        credential: "unknown",
        code: "KST_CLASSIFIER_SETTINGS_UNREADABLE",
      });
      expect(snapshot.route).toEqual({ settings: "ok", requested: null });

      // Saving settings is refused, and the file is not overwritten.
      const refused = await management.settingsCommand("tab-a", {
        revision: 1,
        id: "u1",
        op: "save-classifier",
        provider: "typesafe",
        model: "jev-latest",
        helpers: true,
        spellCheck: true,
        nextSteps: false,
        chatTitles: false,
      });
      expect(refused).toMatchObject({
        ok: false,
        status: "refused",
        error: {
          code: "KST_CLASSIFIER_SETTINGS_UNREADABLE",
          repair: { id: "repair-classifier-file", params: { file: "settings" } },
        },
      });
      expect(await readFile(settingsFile, "utf8")).toBe("not json\n");

      // An unreadable route.json is reported in the route block; saving the route is refused the same way.
      const routeFile = join(root, ".karst", "state", "route.json");
      await writeFile(routeFile, "not json\n");
      expect((await management.settingsSnapshot("tab-a")).route).toEqual({
        settings: "unreadable",
        requested: null,
        code: "KST_CLASSIFIER_SETTINGS_UNREADABLE",
      });
      expect(
        await management.settingsCommand("tab-a", {
          revision: 1,
          id: "u2",
          op: "save-route",
          route: "agent",
        }),
      ).toMatchObject({
        ok: false,
        status: "refused",
        error: {
          code: "KST_CLASSIFIER_SETTINGS_UNREADABLE",
          repair: { id: "repair-classifier-file", params: { file: "route" } },
        },
      });
      expect(await readFile(routeFile, "utf8")).toBe("not json\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("Karst keys", () => {
  /**
   * A Pi profile in a temporary home: the fake configuration's login and logout write and clear
   * the `karst` credential in its `auth.json`, and `GET /api/v1/key` answers from `keys` by key.
   */
  async function karstFixture(
    keys: Record<
      string,
      {
        status?: number;
        workspace?: string;
        management?: boolean;
        remaining?: number;
        unreachable?: boolean;
      }
    >,
    options: { readonly fresh?: boolean } = {},
  ) {
    const home = await mkdtemp(join(tmpdir(), "karst-keys-"));
    const agentDir = join(home, ".pi", "agent");
    // A fresh profile has no directory yet.
    if (options.fresh !== true) await mkdir(agentDir, { recursive: true });
    const authPath = join(agentDir, "auth.json");
    const logins: string[] = [];
    let logouts = 0;
    const fail = { login: false, logout: false };
    // Configuration mutations running, credential writes made outside one, and pending marks.
    let mutating = 0;
    let unserialized = 0;
    let pending = 0;
    const credential = async (key: string | null) => {
      await mkdir(agentDir, { recursive: true });
      await writeFile(
        authPath,
        JSON.stringify(key === null ? {} : { karst: { type: "api_key", key } }),
      );
    };
    const savedCredential = async (): Promise<string | null> => {
      try {
        const saved = JSON.parse(await readFile(authPath, "utf8")) as {
          karst?: { key: string };
        };
        return saved.karst?.key ?? null;
      } catch {
        return null;
      }
    };
    const view: HelmConfigurationObservation = {
      providers: [],
      models: [],
      defaultModel: { global: null, project: null, effective: null, source: "unset" },
      thinkingLevel: { global: null, project: null, effective: null, source: "unset" },
    };
    const configuration: HelmConfiguration = {
      observe: async () => view,
      async login(provider, type, interaction) {
        expect([provider, type]).toEqual(["karst", "api_key"]);
        const key = await interaction.prompt({ type: "secret", message: "Enter API key" });
        if (fail.login) throw new HelmConfigurationError("credential-conflict");
        if (mutating === 0) unserialized += 1;
        logins.push(key);
        await credential(key);
        return view;
      },
      async logout(provider) {
        expect(provider).toBe("karst");
        if (fail.logout) throw new HelmConfigurationError("credential-conflict");
        if (mutating === 0) unserialized += 1;
        logouts += 1;
        await credential(null);
        return view;
      },
      saveDefaults: async () => view,
    };
    const requested: string[] = [];
    const karstKeyFetch = (async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://openrouter.ai/api/v1/key");
      const key = new Headers(init?.headers).get("authorization")!.replace(/^Bearer /u, "");
      requested.push(key);
      const answer = keys[key];
      if (answer?.unreachable === true) throw new TypeError("fetch failed");
      if (answer === undefined || (answer.status ?? 200) !== 200)
        return Response.json(
          { error: { code: answer?.status ?? 401, message: "Refused." } },
          { status: answer?.status ?? 401 },
        );
      return Response.json({
        data: {
          label: `masked-${key.slice(3)}`,
          limit_remaining: answer.remaining ?? 5,
          workspace_id: answer.workspace ?? KARST_WORKSPACE_ID,
          is_management_key: answer.management ?? false,
        },
      });
    }) as typeof globalThis.fetch;
    const management = createHelmManagement({
      session: {
        configurationState: () => ({ status: "stopped" as const }),
        withConfigurationMutation: async (operation) => {
          mutating += 1;
          try {
            return await operation(new AbortController().signal);
          } finally {
            mutating -= 1;
          }
        },
        markConfigurationPending() {
          pending += 1;
        },
        anyPendingApply: () => false,
        routesChanged() {},
        applyConfiguration: async () => ({ status: "stopped" as const }),
      },
      project,
      env: { HOME: home },
      preferences: { read: async () => null, replace: async () => undefined },
      configuration,
      instructionSets: TWO_LAUNCH_INSTRUCTION_SETS,
      karstKeyFetch,
    });
    let commands = 0;
    const command = (op: Record<string, unknown>) =>
      management.settingsCommand("tab-a", {
        revision: 1,
        id: `c${String(++commands)}`,
        ...op,
      } as SettingsCommandV1);
    return {
      management,
      command,
      logins,
      requested,
      agentDir,
      fail,
      savedCredential,
      setBalance(key: string, remaining: number) {
        keys[key] = { ...keys[key], remaining };
      },
      setUnreachable(key: string, unreachable: boolean) {
        keys[key] = { ...keys[key], unreachable };
      },
      setStatus(key: string, status: number) {
        keys[key] = { ...keys[key], status };
      },
      logouts: () => logouts,
      unserialized: () => unserialized,
      pending: () => pending,
      clearCredential: () => credential(null),
      savedKeys: async () =>
        (
          JSON.parse(await readFile(join(agentDir, "karst-keys.json"), "utf8")) as { key: string }[]
        ).map((entry) => entry.key),
      cleanup: () => rm(home, { recursive: true, force: true }),
    };
  }

  it("refuses a key OpenRouter refuses, of another workspace or a management key, each with its reason, and saves none", async () => {
    const state = await karstFixture({
      "sk-other": { workspace: "another-workspace" },
      "sk-management": { management: true },
    });
    try {
      for (const [key, reason] of [
        ["sk-unknown", "karst-key-refused"],
        ["sk-other", "karst-key-wrong-workspace"],
        ["sk-management", "karst-key-management"],
      ] as const) {
        const result = await state.command({ op: "add-karst-key", key });
        expect(result).toMatchObject({
          ok: false,
          status: "refused",
          error: {
            code: "KST_HELM_SETTINGS_FAILED",
            repair: { id: "review-helm-settings", params: { component: "helm-settings", reason } },
          },
        });
        expect(JSON.stringify(result)).not.toContain(key);
      }
      expect(state.logins).toEqual([]);
      await expect(stat(join(state.agentDir, "karst-keys.json"))).rejects.toThrow();
    } finally {
      await state.cleanup();
    }
  });

  it("saves a good key as the credential when none is active, a second one behind it, and lists both with their balances", async () => {
    const state = await karstFixture({ "sk-a": { remaining: 4.2 }, "sk-b": { remaining: 1 } });
    try {
      const first = await state.command({ op: "add-karst-key", key: " sk-a " });
      expect(first).toMatchObject({ ok: true, status: "saved" });
      expect(first.karstKeys).toEqual([
        { id: expect.any(String), label: "masked-a", remaining: 4.2, active: true },
      ]);
      expect(state.logins).toEqual(["sk-a"]);
      const second = await state.command({ op: "add-karst-key", key: "sk-b" });
      expect(second.karstKeys?.map((row) => [row.label, row.active])).toEqual([
        ["masked-a", true],
        ["masked-b", false],
      ]);
      // The second key is saved behind the first; the credential stays.
      expect(state.logins).toEqual(["sk-a"]);
      expect(await state.savedKeys()).toEqual(["sk-a", "sk-b"]);
      expect((await stat(join(state.agentDir, "karst-keys.json"))).mode & 0o777).toBe(0o600);
      // A read checks each key again; no reply carries a key.
      const read = await state.command({ op: "karst-keys" });
      expect(read.karstKeys?.map((row) => row.remaining)).toEqual([4.2, 1]);
      expect(JSON.stringify([first, second, read])).not.toMatch(/sk-[ab]/u);
    } finally {
      await state.cleanup();
    }
  });

  it("removing the active key makes the first key left with balance active; removing the last clears the credential", async () => {
    const state = await karstFixture({ "sk-a": {}, "sk-b": { remaining: 0 }, "sk-c": {} });
    try {
      for (const key of ["sk-a", "sk-b", "sk-c"]) await state.command({ op: "add-karst-key", key });
      const listed = (await state.command({ op: "karst-keys" })).karstKeys!;
      const moved = await state.command({ op: "remove-karst-key", keyId: listed[0]!.id });
      expect(moved.karstKeys?.map((row) => [row.label, row.active])).toEqual([
        ["masked-b", false],
        ["masked-c", true],
      ]);
      expect(state.logins).toEqual(["sk-a", "sk-c"]);
      // A key that is not active goes without touching the credential.
      await state.command({ op: "remove-karst-key", keyId: listed[1]!.id });
      expect(state.logins).toEqual(["sk-a", "sk-c"]);
      const last = await state.command({ op: "remove-karst-key", keyId: listed[2]!.id });
      expect(last.karstKeys).toEqual([]);
      expect(state.logouts()).toBe(1);
      expect(await state.savedKeys()).toEqual([]);
    } finally {
      await state.cleanup();
    }
  });

  it("an exhausted key's switch saves the first other key with balance, and finds none when all ran out", async () => {
    const state = await karstFixture({ "sk-a": {}, "sk-b": { remaining: 0 }, "sk-c": {} });
    try {
      for (const key of ["sk-a", "sk-b", "sk-c"]) await state.command({ op: "add-karst-key", key });
      state.requested.length = 0;
      const since = state.management.karstKeys.switches();
      expect(await state.management.karstKeys.switchFromActive(since)).toBe(true);
      expect(state.logins.at(-1)).toBe("sk-c");
      // The balances are read again, the active key's aside.
      expect(state.requested.sort()).toEqual(["sk-b", "sk-c"]);
      // A second conversation that saw sk-a fail before the switch only retries.
      state.requested.length = 0;
      expect(await state.management.karstKeys.switchFromActive(since)).toBe(true);
      expect(state.requested).toEqual([]);
      expect(state.logins.at(-1)).toBe("sk-c");
      state.setBalance("sk-a", 0);
      expect(
        await state.management.karstKeys.switchFromActive(state.management.karstKeys.switches()),
      ).toBe(false);
      expect(state.logins.at(-1)).toBe("sk-c");
    } finally {
      await state.cleanup();
    }
  });

  const reasonOf = (result: {
    readonly error?: { readonly repair?: { readonly params?: unknown } };
  }) => (result.error?.repair?.params as { reason?: string } | undefined)?.reason;

  it("saves the first key of a fresh profile, whose directory does not exist yet", async () => {
    const state = await karstFixture({ "sk-a": {} }, { fresh: true });
    try {
      const result = await state.command({ op: "add-karst-key", key: "sk-a" });
      expect(result).toMatchObject({
        ok: true,
        karstKeys: [expect.objectContaining({ active: true })],
      });
      expect(await state.savedKeys()).toEqual(["sk-a"]);
      expect((await stat(state.agentDir)).mode & 0o777).toBe(0o700);
    } finally {
      await state.cleanup();
    }
  });

  it("an unchecked key (429, 5xx, no network) is karst-key-unchecked, not refused", async () => {
    const state = await karstFixture({
      "sk-busy": { status: 429 },
      "sk-down": { status: 503 },
      "sk-off": { unreachable: true },
      "sk-forbidden": { status: 403 },
    });
    try {
      for (const [key, reason] of [
        ["sk-busy", "karst-key-unchecked"],
        ["sk-down", "karst-key-unchecked"],
        ["sk-off", "karst-key-unchecked"],
        ["sk-forbidden", "karst-key-refused"],
      ] as const)
        expect(reasonOf(await state.command({ op: "add-karst-key", key }))).toBe(reason);
    } finally {
      await state.cleanup();
    }
  });

  it("refuses an add once the list holds the most keys", async () => {
    const state = await karstFixture({ "sk-new": {} });
    try {
      await writeFile(
        join(state.agentDir, "karst-keys.json"),
        JSON.stringify(
          Array.from({ length: 64 }, (_, index) => ({
            key: `sk-${String(index)}`,
            label: "",
            addedAt: 1,
          })),
        ),
      );
      const result = await state.command({ op: "add-karst-key", key: "sk-new" });
      expect(reasonOf(result)).toBe("karst-key-list-full");
      expect(state.requested).not.toContain("sk-new");
    } finally {
      await state.cleanup();
    }
  });

  it("a failed credential save keeps the added key listed, and the next answer makes it active", async () => {
    const state = await karstFixture({ "sk-a": {} });
    try {
      state.fail.login = true;
      const failed = await state.command({ op: "add-karst-key", key: "sk-a" });
      expect(failed).toMatchObject({ ok: false, error: { code: "KST_HELM_SETTINGS_FAILED" } });
      expect(await state.savedKeys()).toEqual(["sk-a"]);
      expect(await state.savedCredential()).toBeNull();
      state.fail.login = false;
      // Pasting it again, or any read, restores the invariant.
      const again = await state.command({ op: "add-karst-key", key: "sk-a" });
      expect(again.karstKeys).toEqual([expect.objectContaining({ active: true })]);
      expect(await state.savedCredential()).toBe("sk-a");
    } finally {
      await state.cleanup();
    }
  });

  it("a read with no credential saved makes the first listed key with balance active", async () => {
    const state = await karstFixture({ "sk-a": { remaining: 0 }, "sk-b": {} });
    try {
      await state.command({ op: "add-karst-key", key: "sk-a" });
      await state.command({ op: "add-karst-key", key: "sk-b" });
      // sk-a has no balance, so the first add saved nothing; the second saved sk-b.
      expect(await state.savedCredential()).toBe("sk-b");
      await writeFile(join(state.agentDir, "auth.json"), "{}");
      const read = await state.command({ op: "karst-keys" });
      expect(read.karstKeys?.map((row) => row.active)).toEqual([false, true]);
      expect(await state.savedCredential()).toBe("sk-b");
    } finally {
      await state.cleanup();
    }
  });

  it("a failed logout or credential save leaves a remove undone", async () => {
    const state = await karstFixture({ "sk-a": {}, "sk-b": {} });
    try {
      await state.command({ op: "add-karst-key", key: "sk-a" });
      const [row] = (await state.command({ op: "karst-keys" })).karstKeys!;
      state.fail.logout = true;
      expect((await state.command({ op: "remove-karst-key", keyId: row!.id })).ok).toBe(false);
      expect(await state.savedKeys()).toEqual(["sk-a"]);
      expect(await state.savedCredential()).toBe("sk-a");
      await state.command({ op: "add-karst-key", key: "sk-b" });
      state.fail.login = true;
      expect((await state.command({ op: "remove-karst-key", keyId: row!.id })).ok).toBe(false);
      expect(await state.savedKeys()).toEqual(["sk-a", "sk-b"]);
      expect(await state.savedCredential()).toBe("sk-a");
    } finally {
      await state.cleanup();
    }
  });

  it("removing the active key while other balances cannot be read is refused unchecked, unchanged", async () => {
    const state = await karstFixture({ "sk-a": {}, "sk-b": {} });
    try {
      await state.command({ op: "add-karst-key", key: "sk-a" });
      await state.command({ op: "add-karst-key", key: "sk-b" });
      const [row] = (await state.command({ op: "karst-keys" })).karstKeys!;
      state.setUnreachable("sk-b", true);
      const result = await state.command({ op: "remove-karst-key", keyId: row!.id });
      expect(reasonOf(result)).toBe("karst-key-unchecked");
      expect(await state.savedKeys()).toEqual(["sk-a", "sk-b"]);
      expect(await state.savedCredential()).toBe("sk-a");
      expect(state.logouts()).toBe(0);
    } finally {
      await state.cleanup();
    }
  });

  it("a list that cannot be written refuses the add or remove, and leaves the list as it was", async () => {
    const state = await karstFixture({ "sk-a": {}, "sk-b": {} });
    try {
      await state.command({ op: "add-karst-key", key: "sk-a" });
      await chmod(state.agentDir, 0o500);
      try {
        const added = await state.command({ op: "add-karst-key", key: "sk-b" });
        expect(added).toMatchObject({
          ok: false,
          status: "refused",
          error: { code: "KST_HELM_SETTINGS_STORE_FAILED" },
        });
        const [row] = (await state.command({ op: "karst-keys" })).karstKeys!;
        await state.command({ op: "add-karst-key", key: "sk-a" });
        expect(await state.savedKeys()).toEqual(["sk-a"]);
        // Removing the only, active key logs out first; the list write then fails, so the key
        // stays listed and the next read makes it active again.
        const removed = await state.command({ op: "remove-karst-key", keyId: row!.id });
        // The credential changed before the failure: the outcome is not certain.
        expect(removed).toMatchObject({
          ok: false,
          status: "unknown",
          error: { code: "KST_HELM_SETTINGS_STORE_FAILED" },
        });
        expect(await state.savedKeys()).toEqual(["sk-a"]);
      } finally {
        await chmod(state.agentDir, 0o700);
      }
      expect((await state.command({ op: "karst-keys" })).karstKeys).toEqual([
        expect.objectContaining({ active: true }),
      ]);
    } finally {
      await state.cleanup();
    }
  });

  it("refuses Pi's generic login for karst: a Karst key comes in only through add-karst-key", async () => {
    const state = await karstFixture({ "sk-a": {} });
    try {
      for (const loginType of ["api-key", "oauth"] as const) {
        const result = await state.command({ op: "start-login", provider: "karst", loginType });
        expect(result).toMatchObject({ ok: false, error: { code: "KST_HELM_SETTINGS_FAILED" } });
        expect(reasonOf(result)).toBe("karst-key-login");
      }
      expect(state.logins).toEqual([]);
    } finally {
      await state.cleanup();
    }
  });

  it("with the registered karst provider, a good key signs Pi in: no login required, Terra on karst by default", async () => {
    const home = await mkdtemp(join(tmpdir(), "karst-keys-real-"));
    try {
      const projectRoot = join(home, "project");
      await mkdir(projectRoot, { recursive: true });
      const env = { HOME: home };
      const located: LocatedProjectRoot = {
        root: projectRoot,
        configurationPath: join(projectRoot, "karst.config.json"),
        karstDirectory: join(projectRoot, ".karst"),
        socketsDirectory: join(projectRoot, ".karst", "sockets"),
        controlSocketPath: join(projectRoot, ".karst", "sockets", "control.sock"),
      };
      const management = createHelmManagement({
        session: {
          configurationState: () => ({ status: "stopped" as const }),
          withConfigurationMutation: (operation) => operation(new AbortController().signal),
          markConfigurationPending() {},
          anyPendingApply: () => false,
          routesChanged() {},
          applyConfiguration: async () => ({ status: "stopped" as const }),
        },
        project: located,
        env,
        preferences: { read: async () => null, replace: async () => undefined },
        configuration: createHelmConfiguration({ projectRoot, env, piService: inProcessPiService }),
        instructionSets: TWO_LAUNCH_INSTRUCTION_SETS,
        karstKeyFetch: (async () =>
          Response.json({
            data: {
              label: "sk-or-v1-abc...123",
              limit_remaining: 4.2,
              workspace_id: KARST_WORKSPACE_ID,
              is_management_key: false,
            },
          })) as unknown as typeof globalThis.fetch,
      });
      expect(await management.settingsLaunch("tab-a")).toMatchObject({ loginRequired: true });
      const added = await management.settingsCommand("tab-a", {
        revision: 1,
        id: "add",
        op: "add-karst-key",
        key: "sk-or-v1-fixture-key",
      });
      expect(added).toMatchObject({ ok: true, karstKeys: [{ active: true, remaining: 4.2 }] });
      const auth = JSON.parse(await readFile(join(home, ".pi", "agent", "auth.json"), "utf8")) as {
        karst?: { type: string; key: string };
      };
      expect(auth.karst).toEqual(
        expect.objectContaining({ type: "api_key", key: "sk-or-v1-fixture-key" }),
      );
      const launch = await management.settingsLaunch("tab-a");
      expect(launch.loginRequired).toBeUndefined();
      expect(launch.launchSelection.model).toBe("karst/openai/gpt-6.1-terra");
      const snapshot = await management.settingsSnapshot("tab-a");
      expect(snapshot.providers.find((provider) => provider.id === "karst")).toMatchObject({
        credential: "saved",
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("an exhausted key's switch that cannot read the other balances is unchecked, not empty", async () => {
    const state = await karstFixture({ "sk-a": {}, "sk-b": {} });
    try {
      await state.command({ op: "add-karst-key", key: "sk-a" });
      await state.command({ op: "add-karst-key", key: "sk-b" });
      state.setUnreachable("sk-b", true);
      const keys = state.management.karstKeys;
      await expect(keys.switchFromActive(keys.switches())).rejects.toMatchObject({
        code: "karst-key-unchecked",
      });
      expect(await state.savedCredential()).toBe("sk-a");
    } finally {
      await state.cleanup();
    }
  });

  it("every Karst credential write is a configuration mutation that marks no conversation for Apply", async () => {
    // Pi reads auth.json for each request, so a running conversation takes a new key unapplied.
    const state = await karstFixture({ "sk-a": {}, "sk-b": {} });
    try {
      await state.command({ op: "add-karst-key", key: "sk-a" });
      await state.command({ op: "add-karst-key", key: "sk-b" });
      // A read that restores the invariant saves a credential.
      await state.clearCredential();
      await state.command({ op: "karst-keys" });
      expect(await state.savedCredential()).toBe("sk-a");
      // So does a turn's switch, and a remove.
      state.setBalance("sk-a", 0);
      const keys = state.management.karstKeys;
      expect(await keys.switchFromActive(keys.switches())).toBe(true);
      expect(await state.savedCredential()).toBe("sk-b");
      const [, row] = (await state.command({ op: "karst-keys" })).karstKeys!;
      await state.command({ op: "remove-karst-key", keyId: row!.id });
      expect(state.logins).toEqual(["sk-a", "sk-a", "sk-b"]);
      expect(state.logouts()).toBe(1);
      expect(state.unserialized()).toBe(0);
      expect(state.pending()).toBe(0);
    } finally {
      await state.cleanup();
    }
  });

  it("a saved key OpenRouter now refuses reads as refused, not as an unknown balance", async () => {
    const state = await karstFixture({ "sk-a": {}, "sk-b": {} });
    try {
      await state.command({ op: "add-karst-key", key: "sk-a" });
      await state.command({ op: "add-karst-key", key: "sk-b" });
      state.setStatus("sk-b", 401);
      state.setUnreachable("sk-a", true);
      expect((await state.command({ op: "karst-keys" })).karstKeys).toEqual([
        expect.not.objectContaining({ refused: true }),
        expect.objectContaining({ remaining: null, refused: true }),
      ]);
    } finally {
      await state.cleanup();
    }
  });

  it("a balance read that does not answer in time, or whose body stalls, reads as unchecked", async () => {
    const home = await mkdtemp(join(tmpdir(), "karst-keys-"));
    try {
      const agentDir = join(home, "agent");
      await mkdir(agentDir, { recursive: true });
      await writeFile(
        join(agentDir, "karst-keys.json"),
        JSON.stringify([
          { key: "sk-silent", label: "silent", addedAt: 1 },
          { key: "sk-stalled", label: "stalled", addedAt: 2 },
        ]),
      );
      // Both wait for the read's signal: one never answers, one answers 200 and never ends its body.
      const waitForAbort = (signal: AbortSignal | null | undefined) =>
        new Promise<never>((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason)),
        );
      const fetch = (async (_url: string, init?: RequestInit) => {
        const key = new Headers(init?.headers).get("authorization")!.replace(/^Bearer /u, "");
        if (key === "sk-silent") return waitForAbort(init?.signal);
        return {
          status: 200,
          json: () => waitForAbort(init?.signal),
        } as unknown as Response;
      }) as typeof globalThis.fetch;
      const keys = createKarstKeys({
        agentDir,
        authPath: join(agentDir, "auth.json"),
        configuration: {
          login: async () => {
            throw new Error("no key has balance");
          },
          logout: async () => {
            throw new Error("not logged in");
          },
        },
        fetch,
        checkMs: 50,
      });
      expect(await keys.list()).toEqual([
        expect.objectContaining({ label: "silent", remaining: null, active: false }),
        expect.objectContaining({ label: "stalled", remaining: null, active: false }),
      ]);
      // The stalled body alone: unread, not empty, and not refused or of another workspace.
      await writeFile(
        join(agentDir, "karst-keys.json"),
        JSON.stringify([{ key: "sk-stalled", label: "stalled", addedAt: 2 }]),
      );
      await expect(keys.switchFromActive(keys.switches())).rejects.toMatchObject({
        code: "karst-key-unchecked",
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { SettingsChannel } from "@karst/chat/settings-channel";
import type { SettingsLoginEventV2, SettingsSnapshotV1 } from "@karst/chat/settings-protocol";
import type { AppStylesheetChannel } from "./app-stylesheet-channel";
import type { DeployChannel } from "./deploy-channel";
import type { DockSettingsSection } from "./dock-model";
import type { ProjectChannel } from "./project-channel";
import type { ProjectControlChannels } from "./project-controls";
import { QuickSettingsPanel } from "./quick-settings-panel";

const meta = { title: "Helm/Dock/Quick settings" } satisfies Meta;

export default meta;

const SNAPSHOT: SettingsSnapshotV1 = {
  revision: 1,
  generation: "g1",
  providers: [
    {
      id: "karst",
      label: "Karst",
      methods: ["api-key"],
      credential: "saved",
      kinds: ["agent", "classifier"],
    },
    {
      id: "openai-codex",
      label: "OpenAI Codex",
      methods: ["oauth"],
      credential: "saved",
      kinds: ["agent"],
    },
    { id: "openai", label: "OpenAI", methods: ["api-key"], credential: "none", kinds: ["agent"] },
    {
      id: "openrouter",
      label: "OpenRouter",
      methods: ["oauth", "api-key"],
      credential: "none",
      kinds: ["agent", "classifier"],
    },
    {
      id: "anthropic",
      label: "Anthropic",
      methods: ["oauth", "api-key"],
      credential: "none",
      kinds: ["agent"],
    },
    { id: "google", label: "Google", methods: ["api-key"], credential: "saved", kinds: ["agent"] },
    { id: "ollama", label: "Ollama", methods: [], credential: "none", kinds: ["agent"] },
  ],
  models: [
    {
      provider: "openai-codex",
      id: "gpt-5.1-codex",
      name: "GPT-5.1 Codex",
      thinkingLevels: ["minimal", "low", "medium", "high"],
    },
    {
      provider: "openai-codex",
      id: "gpt-5.1-codex-mini",
      name: "GPT-5.1 Codex Mini",
      thinkingLevels: ["low", "medium"],
    },
    { provider: "google", id: "gemini-3-pro", name: "Gemini 3 Pro", thinkingLevels: ["low"] },
  ],
  defaults: { provider: "openai-codex", modelId: "gpt-5.1-codex", thinkingLevel: "medium" },
  effectiveDefaults: {
    provider: "openai-codex",
    modelId: "gpt-5.1-codex",
    thinkingLevel: "medium",
  },
  launchSelection: { model: "openai-codex/gpt-5.1-codex", reasoning: "medium" },
  projectSelection: null,
  running: { status: "stopped" },
  overrides: { defaultModel: false, thinking: false },
  route: { settings: "ok", requested: null },
  classifier: {
    settings: "ok",
    provider: "openrouter",
    model: "moonshotai/kimi-k2",
    models: [],
    helpers: true,
    spellCheck: false,
    nextSteps: true,
    chatTitles: true,
    credential: "none",
  },
};

/**
 * A settings service in memory: a default model save or a sign-out shows in the next read, and a
 * login answers its events in order, then waits.
 */
function stubSettings(
  initial: SettingsSnapshotV1,
  login: readonly SettingsLoginEventV2[] = [],
): SettingsChannel {
  let snapshot = initial;
  let next = 0;
  return {
    conversation: () => "c1",
    read: () => Promise.resolve(snapshot),
    readLaunch: () =>
      Promise.resolve({
        revision: 1,
        launchSelection: snapshot.launchSelection,
        route: null,
        classifier: null,
        instructionSets: { projectDefault: [], options: [], groups: [] },
      }),
    command: async (command) => {
      // Long enough to see the saving control's progress.
      await new Promise((resolve) => setTimeout(resolve, 400));
      if (command.op === "save-defaults")
        snapshot = {
          ...snapshot,
          launchSelection: {
            model: `${command.provider}/${command.modelId}`,
            reasoning: command.thinkingLevel ?? snapshot.launchSelection.reasoning,
          },
        };
      if (command.op === "logout")
        snapshot = {
          ...snapshot,
          providers: snapshot.providers.map((provider) =>
            provider.id === command.provider
              ? { ...provider, credential: "none" as const }
              : provider,
          ),
        };
      return {
        revision: 1,
        id: command.id,
        ok: true,
        status: "saved",
        ...(command.op === "start-login" ? { attemptId: "a1" } : {}),
        ...(command.op === "karst-keys"
          ? { karstKeys: [{ id: "k1", label: "tester-01", remaining: 4.2, active: true }] }
          : {}),
      };
    },
    nextLogin: () =>
      next < login.length ? Promise.resolve(login[next++]!) : new Promise(() => {}),
    answer: () => Promise.resolve(),
  };
}

/** An app stylesheet in memory: a theme save shows in the next read. */
function stubStylesheet(): AppStylesheetChannel {
  let seq = 1;
  let text = `@import "tailwindcss";\n@import "karst/catalog/theme.css";\n`;
  const basis = () => ({ kind: "project", snapshot: { seq } }) as never;
  return {
    stylesheet: () =>
      Promise.resolve({
        kind: "served",
        value: { revision: 1, outcome: "stylesheet", basis: basis(), path: "src/app.css", text },
      }),
    writeStylesheet: async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      text = request.text;
      seq += 1;
      return {
        kind: "served",
        value: { revision: 1, outcome: "saved", basis: basis(), diagnostics: [] },
      };
    },
  };
}

/** A local project whose Download app and Deploy are available; Restart is accepted. */
function stubProject(): ProjectControlChannels {
  const project: ProjectChannel = {
    host: "local",
    restart: () => Promise.resolve({ kind: "accepted", action: "restart" }),
    reset: () => Promise.resolve({ kind: "accepted", action: "reset" }),
    export: () => Promise.resolve(),
    exportAvailability: () =>
      Promise.resolve({
        default: "sqlite",
        modes: { sqlite: { available: true }, postgres: { available: true } },
      }),
    onReport: () => () => {},
  };
  const idle = Promise.resolve({
    kind: "status" as const,
    status: {
      revision: 3 as const,
      outcome: "deploy-status" as const,
      availability: { available: true as const },
      deploy: { kind: "idle" as const },
      deploys: [],
    },
  });
  const deploy: DeployChannel = {
    status: () => idle,
    deploy: () => idle,
    update: () => idle,
    remove: () => idle,
    forget: () => idle,
  };
  return { project, deploy };
}

/** The panel at the dock card's collapsed width, scrolled by its frame as the dock's tab scroller does. */
function Panel(props: {
  readonly settings: SettingsChannel;
  readonly section?: DockSettingsSection;
}) {
  return (
    <div
      class="flex min-h-0 flex-col overflow-y-auto bg-card text-card-foreground font-sans"
      style={{ width: "560px", height: "100vh" }}
    >
      <QuickSettingsPanel
        channel={props.settings}
        stylesheet={stubStylesheet()}
        karstbox={false}
        project={stubProject}
        shown
        section={props.section ?? "ai"}
      />
    </div>
  );
}

/** The Settings sub-tab: App Appearance, Studio's Appearance row, Download app, Deploy and Restart. */
export const SettingsSection: StoryObj<typeof meta> = {
  render: () => <Panel settings={stubSettings(SNAPSHOT)} section="settings" />,
};

/** Two signed-in providers: the default model row, theme and mode, and the providers. */
export const Ready: StoryObj<typeof meta> = {
  render: () => <Panel settings={stubSettings(SNAPSHOT)} />,
};

/** Nothing signed in: the model row points at the providers below. */
export const NothingSignedIn: StoryObj<typeof meta> = {
  render: () => (
    <Panel
      settings={stubSettings({
        ...SNAPSHOT,
        providers: SNAPSHOT.providers.map((provider) => ({
          ...provider,
          credential: "none" as const,
        })),
      })}
    />
  ),
};

/** A sign-in that asks for a key in its sign-in card (press OpenAI's Add API key). */
export const SignInPrompt: StoryObj<typeof meta> = {
  render: () => (
    <Panel
      settings={stubSettings(SNAPSHOT, [
        {
          revision: 2,
          kind: "prompt",
          attemptId: "a1",
          promptId: "p1",
          promptType: "secret",
          message: "Paste your OpenAI API key.",
        },
      ])}
    />
  ),
};

/**
 * A subscription sign-in (press Anthropic's Use subscription): the warning, then on Continue the
 * method select, then the sign-in page and the paste field, each a step of the sign-in card.
 */
export const SubscriptionSignIn: StoryObj<typeof meta> = {
  render: () => (
    <Panel
      settings={stubSettings(SNAPSHOT, [
        {
          revision: 2,
          kind: "prompt",
          attemptId: "a1",
          promptId: "p0",
          promptType: "select",
          message: "Select Anthropic login method:",
          options: [
            { id: "browser", label: "Browser" },
            { id: "copy_code", label: "Copy code" },
          ],
        },
        {
          revision: 2,
          kind: "notify",
          attemptId: "a1",
          message: "Open the sign-in page.",
          url: "https://claude.ai/oauth/authorize?code=true",
        },
        {
          revision: 2,
          kind: "prompt",
          attemptId: "a1",
          promptId: "p1",
          promptType: "manual-code",
          message: "Paste the code Anthropic shows after you sign in:",
        },
      ])}
    />
  ),
};

import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { SettingsChannel } from "@karst/chat/settings-channel";
import type {
  SettingsKarstKeyV1,
  SettingsLoginEventV2,
  SettingsSnapshotV1,
} from "@karst/chat/settings-protocol";
import type { AccountsChannel } from "./accounts-channel";
import { mountProvidersPanel } from "./providers-panel";

const meta = { title: "Helm/Providers" } satisfies Meta;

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
      credential: "saved",
      kinds: ["agent", "classifier"],
    },
    {
      id: "typesafe",
      label: "TypeSafe",
      methods: ["api-key"],
      credential: "ambient",
      kinds: ["classifier"],
    },
    {
      id: "anthropic",
      label: "Anthropic",
      methods: ["oauth", "api-key"],
      credential: "none",
      kinds: ["agent"],
    },
    {
      id: "google",
      label: "Google",
      methods: ["api-key"],
      credential: "unknown",
      kinds: ["agent"],
    },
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
    {
      provider: "openrouter",
      id: "moonshotai/kimi-k2",
      name: "Kimi K2",
      thinkingLevels: ["off"],
    },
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
    models: [
      { provider: "openrouter", id: "moonshotai/kimi-k2", name: "Kimi K2" },
      { provider: "openrouter", id: "qwen/qwen3-coder", name: "Qwen3 Coder" },
      { provider: "typesafe", id: "ts-small", name: "TypeSafe small" },
    ],
    helpers: true,
    spellCheck: false,
    nextSteps: true,
    chatTitles: true,
    credential: "configured",
  },
};

/**
 * A settings service in memory: a default model, classifier or route save shows in the next read. A
 * login answers its events in order, then waits. The Karst keys start as one with balance and one
 * OpenRouter refused; an add appends a key with $5, a remove drops it.
 */
function fixtureChannel(
  initial: SettingsSnapshotV1,
  login: readonly SettingsLoginEventV2[] = [],
): SettingsChannel {
  let snapshot = initial;
  let next = 0;
  let karstKeys: readonly SettingsKarstKeyV1[] = [
    { id: "k1", label: "tester-01", remaining: 4.2, active: true },
    { id: "k2", label: "tester-02", remaining: 7, refused: true, active: false },
  ];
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
      if (command.op === "save-route")
        snapshot = { ...snapshot, route: { ...snapshot.route, requested: command.route } };
      if (command.op === "save-defaults")
        snapshot = {
          ...snapshot,
          launchSelection: {
            model: `${command.provider}/${command.modelId}`,
            reasoning: command.thinkingLevel ?? snapshot.launchSelection.reasoning,
          },
        };
      if (command.op === "save-classifier")
        snapshot = {
          ...snapshot,
          classifier: {
            ...snapshot.classifier,
            provider: command.provider,
            model: command.model,
            helpers: command.helpers,
            spellCheck: command.spellCheck,
            nextSteps: command.nextSteps,
            chatTitles: command.chatTitles,
          },
        };
      if (command.op === "add-karst-key")
        karstKeys = [
          ...karstKeys,
          { id: `k${karstKeys.length + 1}`, label: "pasted", remaining: 5, active: false },
        ];
      if (command.op === "remove-karst-key")
        karstKeys = karstKeys.filter((key) => key.id !== command.keyId);
      return {
        revision: 1,
        id: command.id,
        ok: true,
        status: "saved",
        ...(command.op === "start-login" ? { attemptId: "a1" } : {}),
        ...(command.op === "karst-keys" ||
        command.op === "add-karst-key" ||
        command.op === "remove-karst-key"
          ? { karstKeys }
          : {}),
      };
    },
    nextLogin: () =>
      next < login.length ? Promise.resolve(login[next++]!) : new Promise(() => {}),
    answer: () => Promise.resolve(),
  };
}

const NO_ACCOUNTS: AccountsChannel = {
  status: () => Promise.resolve({ kind: "unavailable" }),
  setRole: () => Promise.resolve({ kind: "unavailable" }),
  setAppRoles: () => Promise.resolve({ kind: "unavailable" }),
  createInvite: () => Promise.resolve({ kind: "unavailable" }),
  revokeInvite: () => Promise.resolve({ kind: "unavailable" }),
  revokeSessions: () => Promise.resolve({ kind: "unavailable" }),
};

/**
 * Mounts the tab as the shell does. The story's Helm shell is the decorator's aside: it is marked
 * open on the Providers tab, which is what makes the panel read its snapshot.
 */
function Tab(props: {
  readonly channel: SettingsChannel;
  /** Mounts as the browser runtime (karstbox) does, where subscription requests take the relay. */
  readonly karstbox?: boolean;
}) {
  // `render` may not run inside `onSettled`, so the mount waits a microtask past the ref.
  let mount: ReturnType<typeof mountProvidersPanel> | undefined;
  onCleanup(() => mount?.dispose());
  return (
    <div
      class="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
      style={{ width: "520px", height: "100vh" }}
      ref={(element: HTMLDivElement) => {
        queueMicrotask(() => {
          const shell = element.closest<HTMLElement>("[data-helm-shell]");
          if (shell) {
            shell.dataset.state = "open";
            shell.dataset.tab = "providers";
          }
          mount = mountProvidersPanel(element, {
            channel: props.channel,
            accounts: NO_ACCOUNTS,
            karstbox: props.karstbox === true ? { pageOrigin: null } : false,
          });
        });
      }}
    />
  );
}

/**
 * Signed-in providers: Agent, Classifier, Routing and the provider list. Every
 * control saves on change and shows its progress while the save runs.
 */
export const Ready: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(SNAPSHOT)} />,
};

/** Saved settings wait to be applied to the running conversation. */
export const PendingApply: StoryObj<typeof meta> = {
  render: () => (
    <Tab channel={fixtureChannel({ ...SNAPSHOT, running: { status: "pending-apply" } })} />
  ),
};

/** A project Pi setting overrides the default model: its row is locked and its description says why. */
export const ProjectOverride: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel({
        ...SNAPSHOT,
        effectiveDefaults: { provider: "openrouter", modelId: "moonshotai/kimi-k2" },
        overrides: { defaultModel: true, thinking: false },
      })}
    />
  ),
};

/** Unreadable classifier and route files: the errors show and their controls are off. */
export const Unreadable: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel({
        ...SNAPSHOT,
        route: {
          ...SNAPSHOT.route,
          settings: "unreadable",
          code: "KST_CLASSIFIER_SETTINGS_UNREADABLE",
        },
        classifier: {
          ...SNAPSHOT.classifier,
          settings: "unreadable",
          code: "KST_CLASSIFIER_SETTINGS_UNREADABLE",
        },
      })}
    />
  ),
};

/** A login that asks for a key in the provider's sign-in card (press OpenAI's Add API key). */
export const LoginPrompt: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel(SNAPSHOT, [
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
 * A subscription sign-in in the browser runtime (add Anthropic, press Use subscription): the
 * warning with its relay point first, then on Continue the sign-in page and the code to paste back.
 */
export const SubscriptionSignIn: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      karstbox
      channel={fixtureChannel(
        {
          ...SNAPSHOT,
          providers: SNAPSHOT.providers.map((provider) =>
            provider.id === "anthropic" ? { ...provider, credential: "none" as const } : provider,
          ),
        },
        [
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
        ],
      )}
    />
  ),
};

/** No provider is signed in yet: the routing row, next steps and the provider list show. */
export const NothingSignedIn: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel({
        ...SNAPSHOT,
        providers: SNAPSHOT.providers.map((provider) => ({
          ...provider,
          credential: "none" as const,
        })),
        classifier: { ...SNAPSHOT.classifier, credential: "none" },
      })}
    />
  ),
};

/** A finished sign-in (press OpenAI's Add API key): its row reads API key saved. */
export const SignedIn: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel(SNAPSHOT, [
        { revision: 2, kind: "done", attemptId: "a1", outcome: "saved" },
      ])}
    />
  ),
};

/**
 * A refused key (press OpenAI's Add API key, then Save): the field asks again under the refusal.
 * Its Save starts a fresh attempt, which this fixture leaves waiting.
 */
export const KeyRefused: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel(SNAPSHOT, [
        {
          revision: 2,
          kind: "prompt",
          attemptId: "a1",
          promptId: "p1",
          promptType: "secret",
          message: "Paste your OpenAI API key.",
        },
        {
          revision: 2,
          kind: "done",
          attemptId: "a1",
          outcome: "failed",
          message: "OpenAI refused the key: 401 Incorrect API key provided.",
        },
      ])}
    />
  ),
};

/** A sign-in the service could not start (press Anthropic's Add API key): the card says so. */
export const SignInError: StoryObj<typeof meta> = {
  render: () => {
    const channel = fixtureChannel(SNAPSHOT);
    return (
      <Tab
        channel={{
          ...channel,
          command: async (command) =>
            command.op === "start-login"
              ? {
                  revision: 1,
                  id: command.id,
                  ok: false,
                  status: "refused",
                  error: { code: "KST_HELM_SETTINGS_FAILED", message: "Sign-in is unavailable." },
                }
              : channel.command(command),
        }}
      />
    );
  },
};

// The dock's Connect tab (`connect-provider.tsx`) on a settings service in memory with nothing
// signed in: its sub-tabs over its panel in a dock-like frame. The provider signing in is a card
// the list splits around (`ProviderList`). Every sign-in state is a click away:
//
// - Anthropic, Use subscription: the warning (1 of 3), the method select (2 of 3), then the sign-in
//   page and the paste field (3 of 3); a paste waits 3 s for the browser, then signs in. Paste
//   "fail" and the answer is not confirmed: Sign-in may have finished.
// - OpenAI Codex: the warning, the select; "Enter a code on another device" shows the device code.
// - xAI: the warning (1 of 2), then a device code. GitHub Copilot asks its Enterprise domain first.
// - OpenRouter: one step, its page opens by itself, then the wait.
// - API key tab: the masked key field; Save saves for 1.5 s; a key containing "bad" is refused and
//   asks again, one containing "unknown" ends unknown (The key may have been saved). TypeSafe's key
//   serves only the classifier, so its row then reads API key saved.
//
// - Karst tab: paste a key and Add; a key containing "bad" is refused (OpenRouter refused this key),
//   any other is listed with its balance, the first one in use. Remove takes a row off.
//
// karstbox's replays arrive 0.6 s after the load (Replays then comes first and in front) and are
// absent in the other tab story; picking a replay loads it for 1.5 s. The collapsed summary shows
// with and without replays, on the screen's bottom edge and floating. The composer place's pointer shows in
// Studio, the open dock and the folded dock. In the end-to-end story a saved agent sign-in makes
// its first model the launch model, and the place returns to the composer under the connected
// notice.
import type { JSX } from "@solidjs/web";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { ChatCardComposer } from "@karst/chat/chat";
import { ChatProvider, type ChatController } from "@karst/chat/chat-controller";
import { createClassifierFormInput } from "@karst/chat/classifier-question-form";
import { QuestionsContext, type HelmQuestions } from "@karst/chat/questions";
import type { SettingsChannel } from "@karst/chat/settings-channel";
import { SETTINGS_CHANGED_EVENT } from "@karst/chat/settings-events";
import type {
  SettingsKarstKeyV1,
  SettingsLoginEventV2,
  SettingsSnapshotV1,
} from "@karst/chat/settings-protocol";
import {
  initialHelmState,
  type HelmAssistantMessage,
  type HelmMessage,
  type HelmUserMessage,
} from "@karst/chat/state";
import { Transcript } from "@karst/chat/transcript";
import type { KarstboxBridge, KarstboxPageState } from "@karst/client-runtime/karstbox-bridge";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";

import {
  ConnectComposerPlace,
  ConnectPanel,
  ConnectPointer,
  ConnectStripTabs,
  ConnectSummary,
  createConnection,
} from "./connect-provider";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import type { ProjectReport } from "./project-channel";
import { connectedNotice, providerSignedIn } from "./providers-model";
import { createReplayPicker } from "./replays-screen";

/** Studio's composer place or the dock card's. */
type ConnectPlace = "studio" | "dock";

const meta = {
  title: "Helm/Connect a model provider",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

type Story = StoryObj;

type Provider = SettingsSnapshotV1["providers"][number];

const provider = (
  id: string,
  label: string,
  methods: Provider["methods"],
  kinds: Provider["kinds"] = ["agent"],
): Provider => ({ id, label, methods, credential: "none", kinds });

const PROVIDERS: readonly Provider[] = [
  provider("anthropic", "Anthropic", ["oauth", "api-key"]),
  provider("openai-codex", "OpenAI Codex", ["oauth"]),
  provider("github-copilot", "GitHub Copilot", ["oauth"]),
  provider("openai", "OpenAI", ["api-key"]),
  provider("openrouter", "OpenRouter", ["oauth", "api-key"], ["agent", "classifier"]),
  provider("vercel-ai-gateway", "Vercel AI Gateway", ["api-key"]),
  provider("typesafe", "TypeSafe", ["api-key"], ["classifier"]),
  provider("google", "Google", ["api-key"]),
  provider("xai", "xAI", ["oauth", "api-key"]),
  provider("mistral", "Mistral", ["api-key"]),
  provider("ollama", "Ollama", []),
];

const model = (provider: string, id: string, name: string) => ({
  provider,
  id,
  name,
  thinkingLevels: ["off"],
});
const MODELS: SettingsSnapshotV1["models"] = [
  model("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5"),
  model("openai-codex", "gpt-5.1-codex", "GPT-5.1 Codex"),
  model("github-copilot", "gpt-5.1", "GPT-5.1"),
  model("openai", "gpt-5.1", "GPT-5.1"),
  model("openrouter", "moonshotai/kimi-k2", "Kimi K2"),
  model("vercel-ai-gateway", "anthropic/claude-sonnet-5-5", "Claude Sonnet 5.5"),
  model("google", "gemini-3-pro", "Gemini 3 Pro"),
  model("xai", "grok-5", "Grok 5"),
  model("mistral", "mistral-large", "Mistral Large"),
];

const EMPTY: SettingsSnapshotV1 = {
  revision: 1,
  generation: "g1",
  providers: PROVIDERS,
  models: MODELS,
  defaults: {},
  effectiveDefaults: {},
  launchSelection: { model: "", reasoning: "medium" },
  projectSelection: null,
  running: { status: "stopped" },
  overrides: { defaultModel: false, thinking: false },
  route: { settings: "ok", requested: null },
  classifier: {
    settings: "ok",
    provider: "typesafe",
    model: "jev-latest",
    models: [],
    helpers: false,
    spellCheck: false,
    nextSteps: false,
    chatTitles: false,
    credential: "none",
  },
};

const notify = (message: string, url: string, code?: string): SettingsLoginEventV2 => ({
  revision: 2,
  attemptId: "a1",
  kind: "notify",
  message,
  url,
  ...(code === undefined ? {} : { code }),
});
const prompt = (
  promptType: "text" | "secret" | "manual-code",
  message: string,
  promptId = "p1",
): SettingsLoginEventV2 => ({
  revision: 2,
  attemptId: "a1",
  kind: "prompt",
  promptId,
  promptType,
  message,
});

/** Pi's login-method select, with Pi's ids and labels. */
const choose = (message: string, ...options: [string, string][]): SettingsLoginEventV2 => ({
  revision: 2,
  attemptId: "a1",
  kind: "prompt",
  promptId: "p0",
  promptType: "select",
  message,
  options: options.map(([id, label]) => ({ id, label })),
});

/**
 * Pi's sign-in events for a provider and method; `null` stands for the browser finishing.
 * Anthropic and OpenAI Codex first ask for a method and GitHub Copilot for an Enterprise domain;
 * the answer picks the steps (`after`).
 */
function script(id: string, method: "oauth" | "api-key"): readonly (SettingsLoginEventV2 | null)[] {
  if (method === "api-key") return [prompt("secret", "API key", "k1")];
  if (id === "anthropic")
    return [
      choose("Select Anthropic login method:", ["browser", "Browser"], ["copy_code", "Copy code"]),
    ];
  if (id === "openai-codex")
    return [
      choose("Sign in to OpenAI Codex:", ["browser", "Browser"], ["device_code", "Device code"]),
    ];
  if (id === "github-copilot")
    return [prompt("text", "GitHub Enterprise URL/domain (blank for github.com)", "p0")];
  if (id === "xai")
    return [notify("Enter the code.", "https://xai.example/device", "X9PL-3RQ7"), null];
  return [notify("Open the sign-in page.", `https://${id}.example/oauth`), null];
}

/** The steps after a chosen method (or Copilot's domain). */
function after(id: string, method: string): readonly (SettingsLoginEventV2 | null)[] {
  if (id === "github-copilot")
    return [
      notify("Enter the code on GitHub.", "https://github.com/login/device", "B7KQ-4M2X"),
      null,
    ];
  if (method === "device_code")
    return [notify("Enter the code.", `https://${id}.example/device`, "Q4TR-82MZ"), null];
  if (method === "copy_code")
    return [
      notify("Open the sign-in page.", `https://${id}.example/oauth`),
      prompt("manual-code", "Paste the code Anthropic shows after you sign in:"),
    ];
  return [notify("Open the sign-in page.", `https://${id}.example/oauth`), null];
}

/** Whether no agent provider is signed in: the launch reply's `loginRequired`. */
const required = (snapshot: SettingsSnapshotV1): boolean =>
  !snapshot.providers.some((entry) => entry.kinds.includes("agent") && providerSignedIn(entry));

/** A settings service in memory with nothing signed in; a sign-in ends saved after its script. */
function fakeSettings(): SettingsChannel {
  let snapshot = EMPTY;
  let steps: readonly (SettingsLoginEventV2 | null)[] = [];
  let next = 0;
  let signingIn = "";
  let karstKeys: readonly SettingsKarstKeyV1[] = [];
  const wait = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      });
    });
  const saved = (): SettingsLoginEventV2 => {
    const model = MODELS.find((entry) => entry.provider === signingIn);
    snapshot = {
      ...snapshot,
      generation: `${snapshot.generation}+`,
      providers: snapshot.providers.map((entry) =>
        entry.id === signingIn ? { ...entry, credential: "saved" as const } : entry,
      ),
      launchSelection:
        model === undefined
          ? snapshot.launchSelection
          : { model: `${model.provider}/${model.id}`, reasoning: "medium" },
    };
    return { revision: 2, attemptId: "a1", kind: "done", outcome: "saved" };
  };
  return {
    conversation: () => null,
    read: async () => snapshot,
    readLaunch: async () => ({
      revision: 1,
      launchSelection: snapshot.launchSelection,
      ...(required(snapshot) ? { loginRequired: true as const } : {}),
      route: "agent",
      classifier: null,
      instructionSets: { projectDefault: [], options: [], groups: [] },
    }),
    command: async (command) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (command.op === "add-karst-key" && command.key.includes("bad"))
        return {
          revision: 1,
          id: command.id,
          ok: false,
          status: "refused",
          error: {
            code: "KST_HELM_SETTINGS_FAILED",
            message: "story",
            repair: {
              id: "review-helm-settings",
              params: { component: "helm-settings", reason: "karst-key-refused" },
            },
          },
        };
      if (command.op === "add-karst-key")
        karstKeys = [
          ...karstKeys,
          {
            id: `k${String(karstKeys.length + 1)}`,
            label: `sk-or-v1-${command.key.slice(-3)}`,
            remaining: karstKeys.length === 0 ? 4.2 : null,
            active: karstKeys.length === 0,
          },
        ];
      if (command.op === "remove-karst-key")
        karstKeys = karstKeys.filter((row) => row.id !== command.keyId);
      if (
        command.op === "karst-keys" ||
        command.op === "add-karst-key" ||
        command.op === "remove-karst-key"
      )
        return { revision: 1, id: command.id, ok: true, status: "saved", karstKeys };
      if (command.op === "start-login") {
        signingIn = command.provider;
        steps = script(command.provider, command.loginType);
        next = 0;
        return { revision: 1, id: command.id, ok: true, status: "saved", attemptId: "a1" };
      }
      return { revision: 1, id: command.id, ok: true, status: "saved" };
    },
    nextLogin: async (_attemptId, signal) => {
      const step = steps[next];
      next += 1;
      if (step === undefined || step === null) {
        await wait(step === null ? 3_000 : 1_500, signal);
        return saved();
      }
      if (step.kind === "done") await wait(1_500, signal);
      return step;
    },
    answer: async (answer) => {
      const value = answer.value ?? "";
      // A key: saved after 1.5 s, refused when it contains "bad", unknown with "unknown".
      if (answer.promptId === "k1") {
        steps = value.includes("unknown")
          ? [{ revision: 2, attemptId: "a1", kind: "done", outcome: "unknown" }]
          : value.includes("bad")
            ? [
                {
                  revision: 2,
                  attemptId: "a1",
                  kind: "done",
                  outcome: "failed",
                  message: `${EMPTY.providers.find((entry) => entry.id === signingIn)?.label} refused the key: 401 Incorrect API key provided.`,
                },
              ]
            : [];
        next = 0;
        return;
      }
      // A pasted code: "fail" is not confirmed; another waits for the browser.
      if (answer.promptId === "p1") {
        if (value.includes("fail")) throw new Error("not confirmed");
        steps = [null];
        next = 0;
        return;
      }
      steps = after(signingIn, value);
      next = 0;
    },
  };
}

const REPLAYS: NonNullable<KarstboxPageState["replays"]> = {
  offered: [
    {
      name: "todo",
      title: "Task list",
      description: "A to-do list you can sort and filter.",
      starter: "blank",
      turns: 6,
      model: "anthropic/claude-sonnet-5-5",
    },
    {
      name: "blog",
      title: "Blog with comments",
      description: "Posts with a comment form and moderation.",
      starter: "blank",
      turns: 9,
      model: "openai-codex/gpt-6.1-terra",
    },
  ],
  replay: null,
};

/**
 * karstbox's replays on a fake page: the list arrives 0.6 s after the load; a pick loads after
 * 1.5 s, in place.
 */
function storyReplays() {
  let page: KarstboxPageState = { persisted: null, telemetry: null, starters: null, replays: null };
  const bridge = {
    state: () => page,
    subscribe: (listener: (state: KarstboxPageState) => void) => {
      const timer = setTimeout(() => {
        page = { ...page, replays: REPLAYS };
        listener(page);
      }, 600);
      return () => clearTimeout(timer);
    },
  } as unknown as KarstboxBridge;
  const listeners = new Set<(report: ProjectReport) => void>();
  return createReplayPicker(bridge, {
    project: {
      onReport: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      replay: async (replay) => {
        setTimeout(() => {
          for (const listener of listeners)
            listener({ action: "replay-status", outcome: "loaded", replay });
        }, 1_500);
        return { kind: "accepted", action: "replay" };
      },
    },
    fresh: async () => true,
  });
}

/**
 * One place on a fake service, as the panel holds it: whether a login is required (re-read on each
 * settings change), the place's connection and its connected notice; with karstbox's replays when
 * `replays`.
 */
function createStoryPlace(place: ConnectPlace, replays = false) {
  const settings = fakeSettings();
  const [loginRequired, setLoginRequired] = createSignal(true);
  const [connected, setConnected] = createSignal<string | null>(null);
  const reread = (): void => {
    void settings.readLaunch().then((launch) => setLoginRequired(launch.loginRequired === true));
  };
  document.addEventListener(SETTINGS_CHANGED_EVENT, reread);
  onCleanup(() => document.removeEventListener(SETTINGS_CHANGED_EVENT, reread));
  const connection = createConnection({
    settings,
    karstbox: false,
    replays: replays ? storyReplays() : null,
    loginRequired,
    noticeShown: () => connected() !== null,
    onConnected: setConnected,
  });
  const notice = createMemo(() => {
    const provider = connected();
    const snapshot = connection.signIn.snapshot();
    return provider === null || snapshot === null ? null : connectedNotice(snapshot, provider);
  });
  return { place, settings, loginRequired, connection, notice, setConnected };
}

function storyController(): ChatController {
  const key = {};
  return {
    log: () => undefined,
    conversationId: () => "story",
    connected: () => true,
    unresolved: () => null,
    state: () => initialHelmState,
    queue: () => initialHelmState.queue,
    closed: () => false,
    draftKey: () => key,
    stoppable: () => false,
    submit: async () => ({ ok: true, queued: false }),
    stop: async () => ({ ok: true }),
    command: async (command) => ({
      ok: false,
      failure: { kind: "transport", requestId: null, command: command.type, message: "story" },
    }),
    classifierInput: createClassifierFormInput(),
    overlayMarks: HELM_OVERLAY_MARKS,
  };
}

let clock = Date.now() - 120_000;
const user = (key: string, text: string): HelmUserMessage => ({
  role: "user",
  key,
  timestamp: (clock += 1_000),
  parts: [{ kind: "text", key: `${key}:0`, text, final: true }],
});
const assistant = (key: string, text: string): HelmAssistantMessage => ({
  role: "assistant",
  key,
  timestamp: (clock += 1_000),
  parts: [{ kind: "text", key: `${key}:0`, text, final: true }],
  provider: "story",
  model: "story",
  stopReason: "stop",
});
/** A chat started before its provider signed out. */
const EARLIER: readonly HelmMessage[] = [
  user("u1", "make the task list sortable"),
  assistant("a1", "Click the Title column header to sort. Click it again to reverse the order."),
];
const NO_QUESTIONS: HelmQuestions = {
  open: () => [],
  applicationAccess: true,
  channel: {
    submit: async () => ({ ok: true }),
    cancel: async () => {},
    fail: async () => {},
    skip: async () => {},
  },
};

function History(): JSX.Element {
  return (
    <QuestionsContext value={NO_QUESTIONS}>
      <Transcript messages={EARLIER} running={false} />
    </QuestionsContext>
  );
}

/** The open dock's Connect tab: its sub-tabs in the strip over its panel. */
function ConnectTab(props: { readonly replays: boolean }): JSX.Element {
  const s = createStoryPlace("dock", props.replays);
  return (
    <div
      data-helm=""
      class="flex flex-col overflow-hidden rounded-t-[20px] border border-b-0 border-border bg-sidebar font-sans text-sidebar-foreground"
      style={{ width: "720px", height: "520px", margin: "16px auto 0" }}
    >
      <div class="flex items-center gap-3 px-3 py-2">
        <ConnectStripTabs connection={s.connection} />
        <span class="truncate text-xs text-muted-foreground">No model provider connected</span>
      </div>
      <div class="flex min-h-0 flex-1 flex-col border-t border-border">
        <ConnectPanel connection={s.connection} />
      </div>
    </div>
  );
}

/** The collapsed dock's row with Connect's summary. */
function Summary(props: { readonly replays: boolean; readonly bottomEdge: boolean }): JSX.Element {
  const s = createStoryPlace("dock", props.replays);
  return (
    <div
      data-helm=""
      class="flex min-h-[111px] items-end bg-sidebar font-sans text-sidebar-foreground"
      style={{ width: "640px", margin: "16px auto 0" }}
    >
      <ConnectSummary
        connection={s.connection}
        bottomEdge={props.bottomEdge}
        onOpen={() => undefined}
      />
    </div>
  );
}

/** The composer's place under a transcript while a login is required. */
function Pointer(props: {
  readonly place: ConnectPlace;
  readonly folded: boolean;
  readonly replays?: boolean;
}): JSX.Element {
  const s = createStoryPlace(props.place, props.replays === true);
  return (
    <div
      data-helm=""
      class="flex flex-col overflow-hidden bg-sidebar font-sans text-sidebar-foreground"
      style={{ width: props.place === "studio" ? "440px" : "640px", margin: "16px auto 0" }}
    >
      <Show when={!props.folded}>
        <div class="px-3 pt-2">
          <History />
        </div>
      </Show>
      <div class={props.folded ? "flex min-h-[111px] items-end" : "flex flex-col"}>
        <ConnectPointer
          connection={s.connection}
          folded={props.folded}
          bottomEdge={props.place === "dock"}
          onConnect={() => undefined}
        />
      </div>
    </div>
  );
}

/**
 * A sign-in end to end: the Connect tab beside the chat's composer place. While a login is required
 * the place shows the pointer; once a provider saves, it returns to the composer under the
 * connected notice.
 */
function SignInEndToEnd(): JSX.Element {
  const s = createStoryPlace("dock");
  return (
    <div
      data-helm=""
      class="flex flex-col gap-4 bg-background font-sans text-foreground"
      style={{ width: "720px", margin: "16px auto 0" }}
    >
      <div class="flex h-[460px] flex-col overflow-hidden rounded-xl border border-border bg-sidebar text-sidebar-foreground">
        <div class="flex items-center gap-3 px-3 py-2">
          <ConnectStripTabs connection={s.connection} />
        </div>
        <div class="flex min-h-0 flex-1 flex-col border-t border-border">
          <ConnectPanel connection={s.connection} />
        </div>
      </div>
      <div class="flex flex-col overflow-hidden rounded-xl bg-sidebar text-sidebar-foreground">
        <ConnectComposerPlace
          connection={s.connection}
          pointer={s.loginRequired()}
          notice={s.notice()}
          onDismiss={() => s.setConnected(null)}
          onConnect={() => undefined}
          folded={false}
          bottomEdge={false}
        >
          <ChatProvider controller={storyController()}>
            <ChatCardComposer
              label="Send a message"
              settings={s.settings}
              folded={false}
              bottomEdge={false}
              class="px-3 pt-2.5 pb-3"
              onSent={() => s.setConnected(null)}
            />
          </ChatProvider>
        </ConnectComposerPlace>
      </div>
    </div>
  );
}

export const ConnectTabWithReplays: Story = {
  name: "Connect tab, with replays",
  render: () => <ConnectTab replays />,
};

export const ConnectTabWithReplaysDark: Story = {
  name: "Connect tab, with replays, dark",
  globals: { scheme: "dark" },
  render: () => <ConnectTab replays />,
};

export const ConnectTabNoReplays: Story = {
  name: "Connect tab, no replays",
  render: () => <ConnectTab replays={false} />,
};

export const SummaryConnect: Story = {
  name: "Connect summary, bottom edge",
  render: () => <Summary replays={false} bottomEdge />,
};

export const SummaryConnectFloating: Story = {
  name: "Connect summary, floating",
  render: () => <Summary replays={false} bottomEdge={false} />,
};

export const SummaryReplays: Story = {
  name: "Connect summary, with replays, bottom edge",
  render: () => <Summary replays bottomEdge />,
};

export const SummaryReplaysFloatingDark: Story = {
  name: "Connect summary, with replays, floating, dark",
  globals: { scheme: "dark" },
  render: () => <Summary replays bottomEdge={false} />,
};

export const PointerStudio: Story = {
  name: "Pointer, Studio",
  render: () => <Pointer place="studio" folded={false} />,
};

export const PointerDock: Story = {
  name: "Pointer, open dock",
  render: () => <Pointer place="dock" folded={false} replays />,
};

export const PointerDockFoldedDark: Story = {
  name: "Pointer, folded dock, dark",
  globals: { scheme: "dark" },
  render: () => <Pointer place="dock" folded />,
};

export const SignInEndToEndStory: Story = {
  name: "Sign-in end to end, pointer then composer",
  render: () => <SignInEndToEnd />,
};

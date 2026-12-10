import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { HelmCommandResult } from "@karst/chat/binding";
import { ChatProvider, type ChatController } from "@karst/chat/chat-controller";
import { createClassifierFormInput } from "@karst/chat/classifier-question-form";
import { ChatModelPicker } from "@karst/chat/model-picker";
import { ChatRoutePicker } from "@karst/chat/route-picker";
import type { JsonValue } from "@karst/chat/protocol";
import type { SettingsChannel } from "@karst/chat/settings-channel";
import type { SettingsSnapshotV1 } from "@karst/chat/settings-protocol";
import { initialHelmState, type HelmState } from "@karst/chat/state";
import { HELM_OVERLAY_MARKS } from "./helm-theme";

const meta = { title: "Helm/Model picker" } satisfies Meta;

export default meta;

const MODELS = [
  {
    provider: "anthropic",
    id: "claude-opus",
    name: "Claude Opus",
    levels: ["low", "medium", "high"],
  },
  { provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet", levels: ["low", "high"] },
  { provider: "anthropic", id: "claude-haiku", name: "Claude Haiku", levels: ["low", "high"] },
  { provider: "google", id: "gemini-pro", name: "Gemini Pro", levels: ["low", "high"] },
  { provider: "google", id: "gemini-flash", name: "Gemini Flash", levels: ["low", "high"] },
  {
    provider: "google",
    id: "gemini-flash-lite",
    name: "Gemini Flash Lite",
    levels: ["low", "high"],
  },
  { provider: "mistral", id: "mistral-large", name: "Mistral Large", levels: ["low", "high"] },
  { provider: "mistral", id: "mistral-medium", name: "Mistral Medium", levels: ["low", "high"] },
  {
    provider: "deepseek",
    id: "deepseek-reasoner",
    name: "DeepSeek Reasoner",
    levels: ["low", "high"],
  },
  { provider: "deepseek", id: "deepseek-chat", name: "DeepSeek Chat", levels: ["low", "high"] },
  { provider: "openai", id: "gpt-sol", name: "GPT Sol", levels: ["low", "high"] },
  {
    provider: "openai",
    id: "gpt-luna",
    name: "GPT Luna",
    levels: ["minimal", "low", "medium", "high", "xhigh"],
  },
  { provider: "openai", id: "gpt-terra", name: "GPT Terra", levels: ["low", "medium", "high"] },
] as const;

const SNAPSHOT: SettingsSnapshotV1 = {
  revision: 1,
  generation: "g1",
  providers: [
    {
      id: "anthropic",
      label: "Anthropic",
      methods: ["api-key"],
      credential: "saved",
      kinds: ["agent"],
    },
    {
      id: "openai",
      label: "OpenAI",
      methods: ["api-key"],
      credential: "ambient",
      kinds: ["agent"],
    },
  ],
  models: MODELS.map((model) => ({
    provider: model.provider,
    id: model.id,
    name: model.name,
    thinkingLevels: [...model.levels],
  })),
  defaults: {},
  effectiveDefaults: {},
  projectSelection: null,
  launchSelection: { model: "anthropic/claude-sonnet", reasoning: "low" },
  running: { status: "stopped" },
  overrides: { defaultModel: false, thinking: false },
  route: { settings: "ok", requested: null },
  classifier: {
    settings: "ok",
    provider: "typesafe",
    model: "jev-latest",
    models: [],
    nextSteps: false,
    chatTitles: false,
    helpers: false,
    spellCheck: true,
    credential: "none",
  },
};

const SETTINGS: SettingsChannel = {
  conversation: () => null,
  read: async () => SNAPSHOT,
  readLaunch: async () => ({
    revision: 1,
    launchSelection: SNAPSHOT.launchSelection,
    route: "agent",
    classifier: null,
    instructionSets: { projectDefault: [], options: [], groups: [] },
  }),
  command: () => Promise.reject(new Error("Stories change no settings.")),
  nextLogin: () => Promise.reject(new Error("Stories sign in to nothing.")),
  answer: async () => undefined,
};

/** Signed in to two classifier providers, TypeSafe's Jev saved. */
const CLASSIFIER_SNAPSHOT: SettingsSnapshotV1 = {
  ...SNAPSHOT,
  providers: [
    ...SNAPSHOT.providers,
    {
      id: "typesafe",
      label: "TypeSafe",
      methods: ["api-key"],
      credential: "saved",
      kinds: ["classifier"],
    },
    {
      id: "openrouter",
      label: "OpenRouter",
      methods: ["api-key"],
      credential: "saved",
      kinds: ["agent", "classifier"],
    },
  ],
  classifier: {
    ...SNAPSHOT.classifier,
    models: [
      { provider: "typesafe", id: "jev-latest", name: "Jev" },
      { provider: "openrouter", id: "typesafe/jev-1.13", name: "Jev 1.13" },
    ],
    credential: "configured",
  },
};

const CLASSIFIER_SETTINGS: SettingsChannel = {
  ...SETTINGS,
  read: async () => CLASSIFIER_SNAPSHOT,
  readLaunch: async () => ({
    ...(await SETTINGS.readLaunch()),
    classifier: { provider: "typesafe", model: "jev-latest" },
  }),
};

/** Pi's answers: its model list and thinking levels, and a model change that succeeds. */
const command: ChatController["command"] = async (request) => {
  const data: JsonValue | undefined =
    request.type === "get_available_models"
      ? { models: MODELS.map(({ provider, id, name }) => ({ provider, id, name })) }
      : request.type === "get_available_thinking_levels"
        ? { levels: ["minimal", "low", "medium", "high", "xhigh"] }
        : undefined;
  const result: HelmCommandResult = {
    ok: true,
    response: { id: "r", ok: true, command: request.type, ...(data === undefined ? {} : { data }) },
  };
  return result;
};

function Frame(props: {
  readonly state: HelmState;
  readonly key: string;
  readonly settings?: SettingsChannel;
}) {
  const controller: ChatController = {
    log: () => undefined,
    conversationId: () => props.key,
    connected: () => true,
    unresolved: () => null,
    state: () => props.state,
    queue: () => props.state.queue,
    closed: () => false,
    draftKey: () => props.key,
    stoppable: () => false,
    submit: async () => ({ ok: true, queued: false }),
    stop: async () => ({ ok: true }),
    command,
    classifierInput: createClassifierFormInput(),
    overlayMarks: HELM_OVERLAY_MARKS,
  };
  return (
    <div
      class="flex flex-col justify-end bg-sidebar p-4 text-sidebar-foreground font-sans"
      style={{ width: "520px", "min-height": "100vh" }}
    >
      <ChatProvider controller={controller}>
        <div class="flex items-center gap-1.5">
          <ChatRoutePicker settings={props.settings ?? SETTINGS} />
          <ChatModelPicker settings={props.settings ?? SETTINGS} />
        </div>
      </ChatProvider>
    </div>
  );
}

/** A chat whose Pi has not started: the signed-in providers' models, held until the first message. */
export const NotStarted: StoryObj<typeof meta> = {
  render: () => <Frame state={initialHelmState} key="story-not-started" />,
};

/** Pi runs the chat: its own model list, and its thinking levels in the footer. */
export const Running: StoryObj<typeof meta> = {
  render: () => (
    <Frame
      key="story-running"
      state={{
        ...initialHelmState,
        attachment: "browser",
        model: { provider: "openai", id: "gpt-luna", thinking: "medium" },
      }}
    />
  ),
};

/** Classifier, then agent: the agent's models and thinking, then a Classifier section. */
export const ClassifierThenAgent: StoryObj<typeof meta> = {
  render: () => (
    <Frame
      key="story-classifier-then-agent"
      settings={CLASSIFIER_SETTINGS}
      state={{
        ...initialHelmState,
        route: { requested: "classifier-then-agent", effective: null },
      }}
    />
  ),
};

/** Classifier only: the pill names the classifier model, and the popover lists only classifiers. */
export const ClassifierOnly: StoryObj<typeof meta> = {
  render: () => (
    <Frame
      key="story-classifier-only"
      settings={CLASSIFIER_SETTINGS}
      state={{ ...initialHelmState, route: { requested: "classifier-only", effective: null } }}
    />
  ),
};

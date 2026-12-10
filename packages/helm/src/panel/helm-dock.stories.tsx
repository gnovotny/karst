// The dock prototype: `HelmDock` (tabbed dock T1-T24) on a mock task app, in every tab state,
// expanding into its card, outlined by the agent overlay's frame, and on a phone. `primary` picks
// the app's primary, which the frame colour takes (R18); in dark the zinc app's primary is its
// light one. The card's log is chat's `Transcript` and its composer chat's `ChatCardComposer`,
// compact on the collapsed Chat tab. The Quick settings panel is a static stub here.
import type { JSX } from "@solidjs/web";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { Button } from "@karst/catalog";
import type { HelmCommandResult } from "@karst/chat/binding";
import { ChatCardComposer, type ChatComposerHandle } from "@karst/chat/chat";
import { ChatProvider, type ChatController } from "@karst/chat/chat-controller";
import { ChatRetryContext, type ChatRetry } from "@karst/chat/chat-retry";
import { retryableReply } from "@karst/chat/retry-turn";
import type { ChatSentMessage } from "@karst/chat/composer-store";
import { createClassifierFormInput } from "@karst/chat/classifier-question-form";
import type { JsonValue } from "@karst/chat/protocol";
import type {
  HelmChoicesQuestion,
  HelmNextStepV1,
  HelmTreeEntryV1,
  HelmTreeV1,
} from "@karst/chat/protocol";
import { QuestionCard, QuestionsContext, type HelmQuestions } from "@karst/chat/questions";
import {
  initialHelmState,
  type HelmAssistantMessage,
  type HelmMessage,
  type HelmPart,
  type HelmToolPart,
  type HelmUserMessage,
} from "@karst/chat/state";
import type { SettingsChannel } from "@karst/chat/settings-channel";
import type { SettingsSnapshotV1 } from "@karst/chat/settings-protocol";
import { shownTurn, turnActivity, type ActivityTurn } from "@karst/chat/activity-model";
import { Transcript, TranscriptSources } from "@karst/chat/transcript";
import { UserMessageActionsContext } from "@karst/chat/user-message-actions";
import {
  TurnRevisionActionsContext,
  type TurnRevisionActions,
} from "@karst/chat/turn-revision-actions";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import {
  ConnectPanel,
  ConnectPointer,
  ConnectStripTabs,
  ConnectSummary,
  createConnection,
} from "./connect-provider";
import {
  DOCK_CHAT_TAB,
  DOCK_CONNECT_TAB,
  HelmDock,
  type DockCardPane,
  type DockComposerFold,
  type DockLine,
  type HelmDockTab,
} from "./helm-dock";
import { DockTurnCard } from "./dock-turn-card";
import { DockTurnColumns } from "./dock-turn-columns";
import { conversationControls } from "./conversation-controls";
import { createUserMessageActions } from "./conversation-versions-view";
import type { HistoryChannel } from "./history-channel";
import { ReplayComposer } from "./replay-composer";
import type { ReplayMode } from "./replay-mode";
import { createConversationPicker } from "./conversation-picker";
import { pickStarterIdeas } from "./starter-ideas";
import type { ConversationRows } from "./conversation-rows";
import { DOCK_CHATS_HORN_SIZE, DockChatsHorn } from "./dock-chats-horn";
import {
  dockComposerUnfolds,
  dockHold,
  dockLastTurn,
  dockLine,
  dockPaneRole,
  NO_DOCK_HOLD,
  type DockHold,
  type DockSettingsSection,
  type DockState as DockViewState,
} from "./dock-model";
import { QuickSettingsTabs } from "./quick-settings-panel";
import { HELM_OVERLAY_MARKS } from "./helm-theme";

/** The app primaries the frame colour is tried with: zinc, blue, violet. */
const PRIMARIES = ["#18181b", "#2563eb", "#7c3aed"] as const;
/** The step a running story's line shows: an edit. */
const EDITING = { kind: "tool", toolName: "source_edit" } as const;
type Primary = (typeof PRIMARIES)[number];
/** The zinc app's light primary, its dark theme's. */
const ZINC_DARK_PRIMARY = "#fafafa";

/**
 * The page's primary in a scheme, which the frame takes: the zinc app's dark theme swaps to a
 * light primary, as a shadcn app's does; blue and violet keep theirs.
 */
function framePrimary(primary: Primary, dark: boolean): string {
  return dark && primary === PRIMARIES[0] ? ZINC_DARK_PRIMARY : primary;
}

/** Whether a story renders in Helm's dark scheme. */
const isDark = (context: { readonly globals: Readonly<Record<string, unknown>> }): boolean =>
  context.globals.scheme === "dark";

interface DockArgs {
  readonly primary: Primary;
}

const meta = {
  title: "Helm/Dock",
  args: { primary: PRIMARIES[0] },
  argTypes: {
    primary: { control: "inline-radio", options: [...PRIMARIES] },
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<DockArgs>;

export default meta;

type Story = StoryObj<DockArgs>;

// ---------------------------------------------------------------------------------------------
// Mock conversation
// ---------------------------------------------------------------------------------------------

let clock = Date.now() - 120_000;
let calls = 0;

type PartSpec = (key: string, index: number) => HelmPart;

function user(key: string, text: string): HelmUserMessage {
  return {
    role: "user",
    key,
    timestamp: (clock += 1_000),
    parts: [{ kind: "text", key: `${key}:0`, text, final: true }],
  };
}

function assistant(
  key: string,
  parts: readonly PartSpec[],
  stopReason: HelmAssistantMessage["stopReason"] = "toolUse",
): HelmAssistantMessage {
  return {
    role: "assistant",
    key,
    timestamp: (clock += 1_000),
    parts: parts.map((spec, index) => spec(key, index)),
    provider: "story",
    model: "story",
    stopReason,
  };
}

function text(value: string): PartSpec {
  return (key, index) => ({ kind: "text", key: `${key}:${index}`, text: value, final: true });
}

function tool(toolName: string, fields: Partial<Omit<HelmToolPart, "kind" | "key">>): PartSpec {
  calls += 1;
  const call = {
    toolCallId: `call-${String(calls)}`,
    toolName,
    status: "completed" as const,
    argsText: fields.args === undefined ? "" : JSON.stringify(fields.args),
    ...fields,
  };
  return (key, index) => ({ kind: "tool", key: `${key}:${index}`, ...call });
}

const hex = "0".repeat(32);
const basis = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: { acceptedRevisionId: `apr2_b3:${hex}`, acceptedRecordId: `aprr3_b3:${hex}` },
    head: { sessionId: "session", walEpoch: "epoch", seq: 7, projectId: `npr2_b3:${hex}` },
    derivationContextId: `dc1_b3:${hex}`,
  },
};

function mcp(toolName: string, value: { readonly [key: string]: JsonValue }): JsonValue {
  const content = [{ type: "text", text: JSON.stringify(value) }];
  return { content, details: { mcpTool: toolName, result: { content, structuredContent: value } } };
}

/** A saved `source_edit`; `title` is the revision title the call gave (`metadata.title`). */
function edit(path: string, title?: string): PartSpec {
  return tool("source_edit", {
    args: title === undefined ? {} : { metadata: { title } },
    result: mcp("source_edit", {
      revision: 1,
      target: { kind: "project" },
      basis,
      status: "saved",
      draft: { generation: 1, dirty: false, invalidated: false },
      diagnostics: [],
      paths: [path],
      savedBasis: basis,
    }),
  });
}

function reading(path: string): PartSpec {
  return tool("source_read", { status: "running", args: { selections: [{ path }] } });
}

const FINISHED: readonly HelmMessage[] = [
  user("u1", "make the task list sortable"),
  assistant("a1", [edit("src/components/TaskList.tsx")]),
  assistant("a2", [edit("src/routes/tasks.tsx")]),
  assistant(
    "a3",
    [text("Click the Title column header to sort. Click it again to reverse the order.")],
    "stop",
  ),
];
const LIVE: readonly HelmMessage[] = [
  ...FINISHED,
  user("u2", "it sorts the wrong way"),
  assistant("a4", [reading("src/components/TaskList.tsx")]),
];

const QUESTION: HelmChoicesQuestion = {
  kind: "choices",
  questionId: "q1",
  toolCallId: "ask1",
  sessionId: "s1",
  questions: [
    {
      question: "Which column should sort first?",
      options: [
        { label: "Title", description: "A to Z.", recommended: true },
        { label: "Due date", description: "Soonest first." },
      ],
    },
  ],
  placement: "chat",
};

const questions = (open: () => boolean): HelmQuestions => ({
  open: () => (open() ? [QUESTION] : []),
  applicationAccess: true,
  channel: {
    submit: () => new Promise((resolve) => setTimeout(() => resolve({ ok: true }), 400)),
    cancel: async () => {},
    fail: async () => {},
    skip: () => new Promise((resolve) => setTimeout(resolve, 300)),
  },
});

/** The card's log: the transcript, then the open question where Helm shows it, after the last turn. */
function DockLogContent(props: {
  readonly running: boolean;
  readonly question: boolean;
}): JSX.Element {
  return (
    <QuestionsContext value={questions(() => props.question)}>
      <Transcript messages={props.running ? LIVE : FINISHED} running={props.running} />
      <Show when={props.question}>
        <QuestionCard toolCallId="ask1" />
      </Show>
    </QuestionsContext>
  );
}

// ---------------------------------------------------------------------------------------------
// The dock's tabs: Chat, Quick settings (a static stub), and History for the spacing check
// ---------------------------------------------------------------------------------------------

function SettingsHeading(props: { readonly children: string }): JSX.Element {
  return (
    <div
      style={{
        margin: "14px 0 4px",
        "font-size": "var(--text-xs)",
        "font-weight": "600",
        color: "var(--color-muted-foreground)",
      }}
    >
      {props.children}
    </div>
  );
}

function SettingsRow(props: {
  readonly label: string;
  readonly detail?: string;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <div
      style={{
        display: "flex",
        "align-items": "center",
        gap: "12px",
        "min-height": "44px",
        "border-bottom": "1px solid var(--color-border)",
        "font-size": "var(--text-sm)",
      }}
    >
      <span style={{ flex: "1", display: "grid" }}>
        <span>{props.label}</span>
        <Show when={props.detail}>
          {(detail) => (
            <span style={{ "font-size": "var(--text-xs)", color: "var(--color-muted-foreground)" }}>
              {detail()}
            </span>
          )}
        </Show>
      </span>
      {props.children}
    </div>
  );
}

/** Quick settings' rows as static stubs (T4, T22, T23); Stage 2 builds the real panel. */
function QuickSettingsStub(): JSX.Element {
  return (
    <div style={{ padding: "4px 16px 16px", display: "flex", "flex-direction": "column" }}>
      <SettingsHeading>Agent</SettingsHeading>
      <SettingsRow label="Model">
        <Button size="sm" variant="outline">
          Claude Sonnet 5.5
        </Button>
      </SettingsRow>
      <SettingsHeading>App Appearance</SettingsHeading>
      <SettingsRow label="Theme">
        <Button size="sm" variant="outline">
          Clean Slate
        </Button>
      </SettingsRow>
      <SettingsRow label="Mode">
        <Button size="sm" variant="outline">
          System
        </Button>
      </SettingsRow>
      <SettingsHeading>Providers</SettingsHeading>
      <SettingsRow label="Anthropic" detail="Signed in">
        <Button size="sm" variant="outline">
          Sign out
        </Button>
      </SettingsRow>
      <SettingsRow label="ChatGPT (Codex)" detail="Not signed in">
        <Button size="sm">Sign in</Button>
      </SettingsRow>
      <SettingsRow label="GitHub Copilot" detail="Not signed in">
        <Button size="sm">Sign in</Button>
      </SettingsRow>
      <div style={{ "margin-top": "12px" }}>
        <Button size="sm" variant="ghost">
          All settings
        </Button>
      </div>
    </div>
  );
}

/** A third tab's stub panel, for the three-tab spacing check only. */
function HistoryStub(): JSX.Element {
  return (
    <div style={{ padding: "4px 16px 16px", display: "flex", "flex-direction": "column" }}>
      <SettingsHeading>Recent changes</SettingsHeading>
      <SettingsRow label="Added a sort control" detail="2 min ago">
        <Button size="sm" variant="outline">
          Undo
        </Button>
      </SettingsRow>
      <SettingsRow label="Task list with due dates" detail="14 min ago">
        <Button size="sm" variant="outline">
          Restore
        </Button>
      </SettingsRow>
    </div>
  );
}

const CHAT_TAB: HelmDockTab = { id: DOCK_CHAT_TAB, label: "Chat", icon: "message-square" };
/** Quick settings' sub-tabs in the strip, as `dock-host.tsx` shows them, holding their own pick. */
function StripSubTabs(): JSX.Element {
  const [section, setSection] = createSignal<DockSettingsSection>("settings");
  return <QuickSettingsTabs section={section()} onSection={setSection} compact />;
}

const SETTINGS_TAB: HelmDockTab = {
  id: "settings",
  label: "Quick settings",
  icon: "sliders-horizontal",
  strip: () => <StripSubTabs />,
  panel: () => <QuickSettingsStub />,
};
const TWO_TABS: readonly HelmDockTab[] = [CHAT_TAB, SETTINGS_TAB];
const THREE_TABS: readonly HelmDockTab[] = [
  CHAT_TAB,
  { id: "history", label: "History", icon: "history", panel: () => <HistoryStub /> },
  SETTINGS_TAB,
];

/** The story's settings: one signed-in provider whose model the picker shows. */
const SETTINGS_SNAPSHOT: SettingsSnapshotV1 = {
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
  ],
  models: [{ provider: "anthropic", id: "claude-sonnet", name: "Sonnet 5.5", thinkingLevels: [] }],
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
  read: async () => SETTINGS_SNAPSHOT,
  readLaunch: async () => ({
    revision: 1,
    launchSelection: SETTINGS_SNAPSHOT.launchSelection,
    route: "agent",
    classifier: null,
    instructionSets: { projectDefault: [], options: [], groups: [] },
  }),
  command: () => Promise.reject(new Error("Stories change no settings.")),
  nextLogin: () => Promise.reject(new Error("Stories sign in to nothing.")),
  answer: async () => undefined,
};

const RUNNING_STATE = { ...initialHelmState, connection: "running" } as const;

/**
 * A chat with no conversation whose sends succeed: the composer's controller. While `run`
 * says a turn runs, a send steers and Stop shows, which calls its `stop`.
 */
function storyController(key: object, run?: StoryRun): ChatController {
  const running = (): boolean => run?.running() === true;
  return {
    log: () => undefined,
    conversationId: () => "story",
    connected: () => true,
    unresolved: () => null,
    state: () => (running() ? RUNNING_STATE : initialHelmState),
    queue: () => initialHelmState.queue,
    closed: () => false,
    draftKey: () => key,
    stoppable: running,
    submit: async () => ({ ok: true, queued: running() }),
    stop: async () => {
      run?.stop();
      return { ok: true };
    },
    command: async (command) => ({
      ok: false,
      failure: { kind: "transport", requestId: null, command: command.type, message: "story" },
    }),
    classifierInput: createClassifierFormInput(),
    overlayMarks: HELM_OVERLAY_MARKS,
  };
}

const storyRow = (id: string, name: string, preview: string, minutesAgo: number) => {
  const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  return {
    id,
    name,
    preview,
    created: at,
    modified: at,
    active: false,
    persisted: true,
    policy: { refusedCommands: [] },
  };
};

/** The chats horn's picker over fixture rows: a pick or New only changes the selection. */
function storyChats() {
  const [conversationId, select] = createSignal<string | null>("c1");
  const rows: ConversationRows = {
    sessions: () => [
      storyRow("c1", "Sortable task list", "make the task list sortable", 4),
      storyRow("c2", "Login redirect", "After sign-in the app lands on / instead", 52),
      storyRow("c3", "Due dates", "Tasks need a due date and a reminder", 60 * 26),
    ],
    loading: () => false,
    loaded: () => true,
    failure: () => null,
    setAside: () => null,
    refresh: () => Promise.resolve(),
  };
  return createConversationPicker(
    {
      state: () => initialHelmState,
      // A fixture's fields read the whole state: coarser tracking, the same values.
      get stateFields() {
        return initialHelmState;
      },
      get viewFields() {
        return this.view();
      },
      view: () => ({
        conversationId: conversationId(),
        state: initialHelmState,
        loading: false,
        refused: false,
        link: "open",
        linkFailure: null,
        conversationFailure: null,
        commandFailure: null,
      }),
      conversationId,
      select,
      command: async (command) => ({
        ok: false,
        failure: { kind: "transport", requestId: null, command: command.type, message: "story" },
      }),
    },
    rows,
  );
}

/** A story's turn: whether it runs, and the composer's Stop. */
interface StoryRun {
  readonly running: () => boolean;
  readonly stop: () => void;
}

/** What a card pane story reads of the composer: its text and a send. */
interface StoryDraft {
  readonly text: string;
  readonly sent?: boolean;
}

/**
 * The dock's composer: chat's `ChatCardComposer` as Helm's `Composer` mounts it, folded while the
 * dock is collapsed with Chat in front. Folded, a second line or a wrap asks for the card, so the
 * composer unfolds in place with its draft (`dockComposerUnfolds`).
 */
function StoryComposer(props: {
  readonly fold: DockComposerFold;
  readonly onSent: () => void;
  /** The card pane's stories: a turn that runs, and what the pane's role reads of the draft. */
  readonly run?: StoryRun;
  readonly onDraft?: (draft: StoryDraft) => void;
  /** Ideas the row offers in place of the starter ideas (the columns stories' Ideas toggle). */
  readonly ideas?: () => readonly HelmNextStepV1[] | undefined;
}): JSX.Element {
  const key = {};
  let handle: ChatComposerHandle | undefined;
  const chats = storyChats();
  // A chat with turns offers no starter ideas.
  const ideas = props.run === undefined ? pickStarterIdeas(() => 0) : undefined;
  return (
    <ChatProvider controller={storyController(key, props.run)}>
      <ChatCardComposer
        label="Send a message"
        placeholder="Send a message…"
        settings={SETTINGS}
        folded={props.fold.folded()}
        rest={props.fold.rest}
        bottomEdge
        ideas={props.ideas === undefined ? ideas : props.ideas()}
        class={
          props.fold.folded()
            ? "min-w-0 flex-1 px-2"
            : `${DOCK_CHATS_HORN_SIZE} pointer-events-none! px-3 pt-2.5 *:pointer-events-auto`
        }
        corner={
          <Show when={!props.fold.folded()}>
            <DockChatsHorn picker={chats} input={() => handle?.input} />
          </Show>
        }
        handle={(made) => {
          handle = made;
        }}
        onInput={(input) => {
          props.onDraft?.({ text: input.text });
          if (!input.focused || !props.fold.folded()) return;
          const field = handle?.input;
          const wraps = field !== undefined && field.scrollHeight > field.clientHeight + 1;
          if (dockComposerUnfolds({ text: input.text, wraps, listOpen: false }))
            props.fold.expand();
        }}
        onSent={(result) => {
          if (!result.ok) return;
          props.onDraft?.({ text: "", sent: true });
          props.onSent();
        }}
      />
    </ChatProvider>
  );
}

/** The dock's composer, folded while the dock is collapsed with Chat in front. */
const composer = (onSent: () => void, fold: DockComposerFold): JSX.Element => (
  <StoryComposer fold={fold} onSent={onSent} />
);

// ---------------------------------------------------------------------------------------------
// The tab's states (§4.1), first match wins
// ---------------------------------------------------------------------------------------------

interface DockState {
  readonly name: string;
  readonly line: DockLine;
  readonly framed?: boolean;
  readonly running?: boolean;
}

const STATES: readonly DockState[] = [
  {
    name: "Frame shown",
    framed: true,
    running: true,
    line: { mark: "live", text: "Checking the Title sort order", actions: ["stop"] },
  },
  {
    name: "Follow bar shown",
    framed: true,
    line: { mark: "follow", text: "Following the agent to /tasks", actions: ["stay"] },
  },
  {
    name: "Overlay panel shown",
    framed: true,
    line: {
      mark: "follow",
      text: "TaskRow · src/components/TaskRow.tsx · not on a page yet · sample props",
      actions: ["show-page", "stay"],
    },
  },
  {
    name: "Waits for the author",
    line: {
      mark: "question",
      text: "Needs your answer",
      detail: "Which column should sort first?",
    },
  },
  {
    name: "Running",
    running: true,
    line: {
      mark: "live",
      step: EDITING,
      live: true,
      text: "Editing TaskList.tsx…",
      actions: ["stop"],
    },
  },
  {
    name: "Running, two queued",
    running: true,
    line: {
      mark: "live",
      step: EDITING,
      live: true,
      text: "Editing TaskList.tsx…",
      actions: ["stop"],
      queued: 2,
    },
  },
  {
    name: "Last turn failed",
    line: {
      mark: "warning",
      text: "The model provider is overloaded. Try again in a moment.",
      actions: ["retry"],
    },
  },
  { name: "Last turn stopped", line: { mark: "stopped", text: "Stopped" } },
  { name: "Idle with turns", line: { mark: "done", text: "Added a sort control" } },
  { name: "No turns", line: { mark: "idle", text: "Idle" } },
  { name: "Loading", line: { mark: "loading", text: "Loading chat…" } },
];

// ---------------------------------------------------------------------------------------------
// The mock app
// ---------------------------------------------------------------------------------------------

const TASKS = [
  ["Archive old projects", "Jul 5"],
  ["Draft Q3 roadmap", "Jul 12"],
  ["Fix login redirect", "Jul 9"],
  ["Migrate invoices table", "Jul 18"],
  ["Prepare board deck", "Jul 22"],
  ["Review pricing page copy", "Jul 10"],
  ["Plan the offsite", "Aug 2"],
  ["Renew the SSL certificate", "Aug 4"],
] as const;

/**
 * A task app page with the dock at its bottom centre; `framed` draws the agent frame in the app's
 * primary: rounded at the screen's corners, the corners outside it filled, a glow inside. The
 * primary reaches the dock as `--helm-dock-frame` (R18).
 */
function Stage(props: {
  readonly primary: Primary;
  readonly dark: boolean;
  readonly framed: boolean;
  readonly width?: string;
  readonly height: string;
  readonly app?: boolean;
  /** The page in the mock app's place. */
  readonly page?: JSX.Element;
  readonly children: JSX.Element;
}): JSX.Element {
  const fill = (): string => framePrimary(props.primary, props.dark);
  return (
    <div
      data-helm=""
      style={{
        position: "relative",
        overflow: "hidden",
        width: props.width ?? "100%",
        height: props.height,
        background: "var(--color-background)",
        color: "var(--color-foreground)",
        "font-family": "var(--font-sans)",
        "--helm-dock-frame": fill(),
      }}
    >
      <Show when={props.app !== false && props.page === undefined} fallback={props.page}>
        <div style={{ padding: "24px 32px", display: "grid", gap: "4px" }}>
          <div style={{ "font-weight": "600", "font-size": "var(--text-xl)" }}>Tasks</div>
          <div style={{ color: "var(--color-muted-foreground)", "margin-bottom": "12px" }}>
            12 open · sorted by Title
          </div>
          <For each={TASKS}>
            {([title, due]) => (
              <div
                style={{
                  display: "flex",
                  "justify-content": "space-between",
                  padding: "10px 8px",
                  "border-bottom": "1px solid var(--color-border)",
                }}
              >
                <span>{title}</span>
                <span style={{ color: "var(--color-muted-foreground)" }}>{due}</span>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={props.framed}>
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: "0",
            border: `3px solid ${fill()}`,
            // Rounded at the screen's corners.
            "border-radius": "16px",
            // The screen's corners outside the rounded frame take its colour: a solid shadow follows
            // the rounding, and the stage clips the rest, which is off screen.
            // Inside, a soft glow in the frame colour.
            "box-shadow": `0 0 0 16px ${fill()}, inset 0 0 16px 0 color-mix(in srgb, ${fill()} 40%, transparent)`,
            "pointer-events": "none",
          }}
        />
      </Show>
      <div
        style={{
          position: "absolute",
          left: "0",
          right: "0",
          bottom: "0",
          display: "flex",
          "justify-content": "center",
        }}
      >
        {props.children}
      </div>
    </div>
  );
}

const noop = (): void => undefined;

function Label(props: { readonly children: string }): JSX.Element {
  return (
    <div
      style={{
        "font-size": "var(--text-xs)",
        "font-weight": "600",
        color: "var(--color-muted-foreground)",
        "text-transform": "uppercase",
        "letter-spacing": "0.04em",
      }}
    >
      {props.children}
    </div>
  );
}

/** One collapsed dock in a short stage. */
function StateCell(props: {
  readonly state: DockState;
  readonly primary: Primary;
  readonly dark: boolean;
}): JSX.Element {
  const [dockState, setDockState] = createSignal<DockViewState>("collapsed");
  const [tab, setTab] = createSignal(DOCK_CHAT_TAB);
  return (
    <Stage
      primary={props.primary}
      dark={props.dark}
      framed={props.state.framed === true}
      height="160px"
      width="700px"
      app={false}
    >
      <HelmDock
        tabs={TWO_TABS}
        selected={tab()}
        onSelect={setTab}
        line={props.state.line}
        framed={props.state.framed === true}
        state={dockState()}
        onStateChange={setDockState}
        onOpenStudio={noop}
        title="Sortable task list"
        log={<DockLogContent running={props.state.running === true} question={false} />}
        composer={composer}
      />
    </Stage>
  );
}

/** The dock's states: every row of the state table, collapsed (Chat is in front). */
function Gallery(props: { readonly primary: Primary; readonly dark: boolean }): JSX.Element {
  return (
    <div
      style={{
        display: "grid",
        "grid-template-columns": "700px",
        gap: "12px",
        padding: "24px",
        background: "var(--color-muted)",
      }}
    >
      <For each={STATES}>
        {(state) => (
          <>
            <div style={{ "font-size": "var(--text-sm)" }}>{state.name}</div>
            <StateCell state={state} primary={props.primary} dark={props.dark} />
          </>
        )}
      </For>
    </div>
  );
}

/** The dock in every state. */
export const StatesGallery: Story = {
  name: "States gallery",
  render: (args, context) => <Gallery primary={args.primary} dark={isDark(context)} />,
};

/** The gallery in Helm's dark theme. */
export const StatesGalleryDark: Story = {
  name: "States gallery, dark",
  globals: { scheme: "dark" },
  render: (args, context) => <Gallery primary={args.primary} dark={isDark(context)} />,
};

// ---------------------------------------------------------------------------------------------
// Interactive
// ---------------------------------------------------------------------------------------------

type Overlay = "none" | "frame" | "follow";

/** Slow motion's factor on every resize (T12). */
const SLOW_MOTION = 8;

function Toggle(props: {
  readonly pressed: boolean;
  readonly onClick: () => void;
  readonly children: string;
}): JSX.Element {
  return (
    <Button
      size="sm"
      variant={props.pressed ? "default" : "outline"}
      aria-pressed={props.pressed ? "true" : "false"}
      onClick={() => props.onClick()}
    >
      {props.children}
    </Button>
  );
}

/**
 * The dock you can drive: Expand and Collapse (and Escape), the overlay's frame or follow bar, a
 * running turn and a question, which expands the card once (R6). Next tab switches without
 * expanding; Slow motion stretches every resize.
 */
function Interactive(props: {
  readonly args: DockArgs;
  readonly dark: boolean;
  readonly narrow?: boolean;
  readonly startExpanded?: boolean;
  readonly tabs?: readonly HelmDockTab[];
  readonly startTab?: string;
}): JSX.Element {
  const [dockState, setDockState] = createSignal<DockViewState>(
    props.startExpanded === true ? "expanded" : "collapsed",
  );
  const [tab, setTab] = createSignal(props.startTab ?? DOCK_CHAT_TAB);
  const [slow, setSlow] = createSignal(false);
  const tabs = (): readonly HelmDockTab[] => props.tabs ?? TWO_TABS;
  const nextTab = (): void => {
    const at = tabs().findIndex((candidate) => candidate.id === tab());
    setTab(tabs()[(at + 1) % tabs().length]!.id);
  };
  const [overlay, setOverlay] = createSignal<Overlay>("none");
  const [working, setWorking] = createSignal(false);
  const [question, setQuestion] = createSignal(false);
  const [said, setSaid] = createSignal("");
  const running = (): boolean => working() || overlay() === "frame";
  const line = createMemo((): DockLine => {
    if (overlay() === "frame")
      return { mark: "live", text: "Checking the Title sort order", actions: ["stop"] };
    if (overlay() === "follow")
      return { mark: "follow", text: "Following the agent to /tasks", actions: ["stay"] };
    if (question())
      return {
        mark: "question",
        text: "Needs your answer",
        detail: "Which column should sort first?",
      };
    if (working())
      return {
        mark: "live",
        step: EDITING,
        live: true,
        text: "Editing TaskList.tsx…",
        actions: ["stop"],
      };
    return { mark: "done", text: "Added a sort control" };
  });
  return (
    <div style={{ display: "grid", gap: "12px", padding: "16px" }}>
      <div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px", "align-items": "center" }}>
        <Toggle
          pressed={dockState() === "expanded"}
          onClick={() => setDockState(dockState() === "expanded" ? "collapsed" : "expanded")}
        >
          Expanded
        </Toggle>
        <Toggle
          pressed={dockState() === "minimized"}
          onClick={() => setDockState(dockState() === "minimized" ? "collapsed" : "minimized")}
        >
          Minimized
        </Toggle>
        <Toggle
          pressed={overlay() === "frame"}
          onClick={() => setOverlay(overlay() === "frame" ? "none" : "frame")}
        >
          Agent frame
        </Toggle>
        <Toggle
          pressed={overlay() === "follow"}
          onClick={() => setOverlay(overlay() === "follow" ? "none" : "follow")}
        >
          Follow bar
        </Toggle>
        <Toggle pressed={working()} onClick={() => setWorking(!working())}>
          Running
        </Toggle>
        <Toggle
          pressed={question()}
          onClick={() => {
            const next = !question();
            setQuestion(next);
            // A question expands the card once, without moving focus (R6), on Chat (T11); a
            // minimized dock stays minimized.
            if (next && dockState() !== "minimized") {
              setDockState("expanded");
              setTab(DOCK_CHAT_TAB);
            }
          }}
        >
          Question
        </Toggle>
        <Button size="sm" variant="outline" onClick={nextTab}>
          Next tab
        </Button>
        <Toggle pressed={slow()} onClick={() => setSlow(!slow())}>
          {`Slow motion (${String(SLOW_MOTION)}x)`}
        </Toggle>
        <span style={{ "font-size": "var(--text-xs)", color: "var(--color-muted-foreground)" }}>
          {said()}
        </span>
      </div>
      <Stage
        primary={props.args.primary}
        dark={props.dark}
        framed={overlay() !== "none"}
        width={props.narrow === true ? "390px" : "100%"}
        height={props.narrow === true ? "760px" : "640px"}
      >
        <HelmDock
          tabs={tabs()}
          selected={tab()}
          onSelect={setTab}
          motionScale={slow() ? SLOW_MOTION : 1}
          narrow={props.narrow}
          line={line()}
          framed={overlay() !== "none"}
          state={dockState()}
          onStateChange={setDockState}
          onOpenStudio={() => setSaid("Open Studio pressed")}
          onAction={(action) => {
            setSaid(`${action} pressed`);
            if (action === "stop") {
              setWorking(false);
              if (overlay() === "frame") setOverlay("none");
            }
            if (action === "stay" || action === "show-page") setOverlay("none");
          }}
          title="Sortable task list"
          turnCount={running() ? 2 : 1}
          log={<DockLogContent running={running()} question={question()} />}
          composer={composer}
        />
      </Stage>
    </div>
  );
}

/**
 * The dock you can drive: a hill behind brings its sheet forward and expands, the front
 * hill toggles (T9), arrow keys move between the hills; a question brings Chat forward (T11).
 */
export const Playground: Story = {
  name: "Playground",
  render: (args, context) => <Interactive args={args} dark={isDark(context)} />,
};

/** The playground in Helm's dark theme. */
export const PlaygroundDark: Story = {
  name: "Playground, dark",
  globals: { scheme: "dark" },
  render: (args, context) => <Interactive args={args} dark={isDark(context)} />,
};

/** Three tabs: the spacing check (three overlapping hills beside the status hill). */
export const ThreeTabs: Story = {
  name: "Three tabs",
  render: (args, context) => <Interactive args={args} dark={isDark(context)} tabs={THREE_TABS} />,
};

/** The card on Chat: the log and the full composer under the strip. */
export const CardChat: Story = {
  name: "Card on Chat",
  render: (args, context) => <Interactive args={args} dark={isDark(context)} startExpanded />,
};

/** The card on Quick settings, with the stub panel. */
export const CardSettings: Story = {
  name: "Card on Quick settings",
  render: (args, context) => (
    <Interactive args={args} dark={isDark(context)} startExpanded startTab="settings" />
  ),
};

/** The card on Quick settings in Helm's dark theme. */
export const CardSettingsDark: Story = {
  name: "Card on Quick settings, dark",
  globals: { scheme: "dark" },
  render: (args, context) => (
    <Interactive args={args} dark={isDark(context)} startExpanded startTab="settings" />
  ),
};

/** Below 640 px: the walls are the screen's edges, no skirt, and the strip has its own row (T17). */
export const Phone: Story = {
  name: "Phone",
  render: (args, context) => <Interactive args={args} dark={isDark(context)} narrow />,
};

/** The phone in Helm's dark theme. */
export const PhoneDark: Story = {
  name: "Phone, dark",
  globals: { scheme: "dark" },
  render: (args, context) => <Interactive args={args} dark={isDark(context)} narrow />,
};

/** Three tabs on a phone: the spacing check. */
export const PhoneThreeTabs: Story = {
  name: "Phone, three tabs",
  render: (args, context) => (
    <Interactive args={args} dark={isDark(context)} narrow tabs={THREE_TABS} />
  ),
};

// ---------------------------------------------------------------------------------------------
// Connect (setup and replays tabs, R1-R10)
// ---------------------------------------------------------------------------------------------

/**
 * The dock while no provider runs turns: over an empty chat, Connect and Quick settings, Connect the
 * home tab with its summary as the collapsed form (R7); with `chat`, a replay's transcript keeps
 * Chat in front of both (R3), its composer place pointing to Connect (R4). Connect's content is
 * `connect-provider.tsx`'s over the stories' settings.
 */
function ConnectDock(props: {
  readonly args: DockArgs;
  readonly dark: boolean;
  readonly startExpanded?: boolean;
  readonly chat?: boolean;
}): JSX.Element {
  const [dockState, setDockState] = createSignal<DockViewState>(
    props.startExpanded === true ? "expanded" : "collapsed",
  );
  const [tab, setTab] = createSignal<string>(
    props.chat === true ? DOCK_CHAT_TAB : DOCK_CONNECT_TAB,
  );
  const connection = createConnection({
    settings: SETTINGS,
    karstbox: false,
    loginRequired: () => true,
    noticeShown: () => false,
    onConnected: () => undefined,
  });
  const showConnect = (): void => {
    setTab(DOCK_CONNECT_TAB);
    setDockState("expanded");
  };
  const connectTab: HelmDockTab = {
    id: DOCK_CONNECT_TAB,
    label: "Connect",
    icon: "plug",
    ownScroller: true,
    strip: () => <ConnectStripTabs connection={connection} />,
    panel: () => <ConnectPanel connection={connection} />,
    collapsed: () => <ConnectSummary connection={connection} bottomEdge onOpen={showConnect} />,
  };
  const tabs: readonly HelmDockTab[] =
    props.chat === true ? [CHAT_TAB, connectTab, SETTINGS_TAB] : [connectTab, SETTINGS_TAB];
  return (
    <Stage primary={props.args.primary} dark={props.dark} framed={false} height="640px">
      <HelmDock
        tabs={tabs}
        selected={tab()}
        onSelect={setTab}
        line={{ mark: "disconnected", text: "No model provider connected" }}
        framed={false}
        state={dockState()}
        onStateChange={setDockState}
        onOpenStudio={() => undefined}
        title="Sortable task list"
        loginRequired
        turnCount={1}
        log={<DockLogContent running={false} question={false} />}
        composer={(_onSent, fold) => (
          <ConnectPointer
            connection={connection}
            folded={fold.folded()}
            bottomEdge
            onConnect={showConnect}
          />
        )}
      />
    </Stage>
  );
}

/** A first visit with no provider, collapsed: Connect is home, its summary in the composer's place. */
export const ConnectCollapsed: Story = {
  name: "Connect, collapsed",
  render: (args, context) => <ConnectDock args={args} dark={isDark(context)} />,
};

/** A first visit with no provider, open on Connect: its sub-tabs in the strip over the setup. */
export const ConnectOpen: Story = {
  name: "Connect, open",
  render: (args, context) => <ConnectDock args={args} dark={isDark(context)} startExpanded />,
};

/** A replay's transcript with no provider: Chat, Connect and Quick settings, Chat home. */
export const ConnectWithChat: Story = {
  name: "Connect beside Chat",
  render: (args, context) => <ConnectDock args={args} dark={isDark(context)} chat />,
};

// ---------------------------------------------------------------------------------------------
// The collapsed pane as a turn's card
// ---------------------------------------------------------------------------------------------

const PLAN_TITLE = "Sortable task list";
const PLAN_TASKS = [
  ["Add a sort control to the list", "Adding a sort control to the list"],
  ["Sort by title and by due date", "Sorting by title and by due date"],
  ["Check the page in the browser", "Checking the page in the browser"],
] as const;
type PlanStatus = "pending" | "in_progress" | "completed";

/** A completed `update_plan` call that set `statuses`, as the extension returns it. */
function plan(...statuses: readonly PlanStatus[]): PartSpec {
  const tasks = statuses.map((status, index) => ({
    id: String(index),
    text: PLAN_TASKS[index]![0],
    activeText: PLAN_TASKS[index]![1],
    status,
  }));
  return tool("update_plan", {
    args: { title: PLAN_TITLE },
    result: {
      content: [{ type: "text", text: "Plan updated." }],
      details: { revision: 2, title: PLAN_TITLE, tasks },
    },
  });
}

/** A turn of a card pane story: its messages while it runs and once it ended. */
interface PaneScene {
  readonly name: string;
  readonly live: readonly HelmMessage[];
  readonly ended: readonly HelmMessage[];
  /** The scene shows the turn after its end. */
  readonly finished?: boolean;
  /** The person pressed Steer: the pane is the composer while the turn runs. */
  readonly steering?: boolean;
  /** A question waits for the person: the card's main button is Answer. */
  readonly waiting?: boolean;
  /** A replay plays the turn: its bar holds the composer's place. */
  readonly replay?: boolean;
  /** Deploy's status for the revision the finished turn saved. */
  readonly deploy?: string;
}

const SORT = user("p1", "make the task list sortable");
const SORT_ANSWER = assistant(
  "p9",
  [
    text(
      "**Sorting works.** Click the Title column header to sort, and again to reverse the order.\n\nWant the due date sortable too?",
    ),
  ],
  "stop",
);
const PLAIN_LIVE: readonly HelmMessage[] = [
  SORT,
  assistant("p2", [edit("src/components/TaskList.tsx")]),
  assistant("p3", [reading("src/routes/tasks.tsx")]),
];
const PLAIN_ENDED: readonly HelmMessage[] = [
  SORT,
  assistant("p2", [edit("src/components/TaskList.tsx")]),
  assistant("p4", [edit("src/routes/tasks.tsx")]),
  SORT_ANSWER,
];
const PLANNED_LIVE: readonly HelmMessage[] = [
  SORT,
  assistant("p5", [plan("in_progress", "pending", "pending")]),
  assistant("p6", [edit("src/components/TaskList.tsx")]),
  assistant("p7", [plan("completed", "in_progress", "pending")]),
  assistant("p3", [reading("src/routes/tasks.tsx")]),
];
const PLANNED_ENDED: readonly HelmMessage[] = [
  ...PLANNED_LIVE.slice(0, 4),
  assistant("p4", [edit("src/routes/tasks.tsx")]),
  assistant("p8", [plan("completed", "completed", "completed")]),
  SORT_ANSWER,
];
const OVERLOADED = '529 {"type":"error","error":{"type":"overloaded_error"}}';

const RUNNING_SCENE: PaneScene = { name: "Running", live: PLAIN_LIVE, ended: PLAIN_ENDED };
const PLANNED_SCENE: PaneScene = {
  name: "Running under a plan",
  live: PLANNED_LIVE,
  ended: PLANNED_ENDED,
};
const STEERING_SCENE: PaneScene = { ...RUNNING_SCENE, name: "Steering", steering: true };
const FINISHED_SCENE: PaneScene = { ...RUNNING_SCENE, name: "Finished", finished: true };
const PLAN_DONE_SCENE: PaneScene = {
  ...PLANNED_SCENE,
  name: "Finished under a plan",
  finished: true,
};
const FAILED_SCENE: PaneScene = {
  name: "Failed",
  live: PLAIN_LIVE,
  ended: [
    ...PLAIN_LIVE.slice(0, 2),
    { ...assistant("p10", [], "error"), errorMessage: OVERLOADED },
  ],
  finished: true,
};
const STOPPED_SCENE: PaneScene = {
  name: "Stopped",
  live: PLAIN_LIVE,
  ended: [...PLAIN_LIVE.slice(0, 2), assistant("p11", [], "aborted")],
  finished: true,
};
const WAITING_SCENE: PaneScene = { ...RUNNING_SCENE, name: "A question waits", waiting: true };
const REPLAY_SCENE: PaneScene = { ...RUNNING_SCENE, name: "Replayed turn", replay: true };
const DEPLOYING_SCENE: PaneScene = {
  ...FINISHED_SCENE,
  name: "Finished, deploying",
  deploy: "Building the release…",
};
const PANE_SCENES: readonly PaneScene[] = [
  RUNNING_SCENE,
  PLANNED_SCENE,
  STEERING_SCENE,
  WAITING_SCENE,
  REPLAY_SCENE,
  FINISHED_SCENE,
  PLAN_DONE_SCENE,
  DEPLOYING_SCENE,
  FAILED_SCENE,
  STOPPED_SCENE,
];

const NO_OVERLAY = { frame: null, follow: null } as const;

/**
 * The dock with the pane's role wired as the host will wire it (`dockPaneRole`, `dockHold`): the
 * turn's card while it runs, the composer after Steer or a typed key until the send or until
 * focus leaves it empty, and the finished card held until Reply, a typed key or Expand. A
 * `finished` scene ends its turn right after it mounts, so its card holds. `controls` adds a row
 * to run the turn again and end it.
 */
function CardPane(props: {
  readonly scene: PaneScene;
  readonly args: DockArgs;
  readonly dark: boolean;
  readonly controls?: boolean;
  readonly narrow?: boolean;
}): JSX.Element {
  const scene = props.scene;
  const [running, setRunning] = createSignal(true, { ownedWrite: true });
  if (scene.finished === true) {
    const timer = setTimeout(() => setRunning(false), 50);
    onCleanup(() => clearTimeout(timer));
  }
  const [dockState, setDockState] = createSignal<DockViewState>("collapsed");
  const [tab, setTab] = createSignal(DOCK_CHAT_TAB);
  const [slow, setSlow] = createSignal(false);
  const [said, setSaid] = createSignal("");
  const [draft, setDraft] = createSignal("");
  const [composing, setComposing] = createSignal(scene.steering === true);
  const messages = (): readonly HelmMessage[] => (running() ? scene.live : scene.ended);
  let turns: readonly ActivityTurn[] = [];
  const turn = createMemo(() => {
    turns = turnActivity(
      {
        messages: messages(),
        openQuestions: [],
        classifierWaiting: null,
        classifierTurn: null,
        running: running(),
      },
      turns,
    );
    return dockLastTurn(turns);
  });
  const hold = createMemo((previous: DockHold | undefined) =>
    dockHold(previous ?? NO_DOCK_HOLD, {
      turn: turn(),
      expanded: dockState() === "expanded",
      engaged: draft() !== "" || composing(),
    }),
  );
  const role = createMemo(() =>
    dockPaneRole({
      turn: turn(),
      held: scene.replay === true ? null : hold().held,
      drafting: scene.replay !== true && draft() !== "",
      composing: composing(),
      loginRequired: false,
    }),
  );
  const line = createMemo(() =>
    dockLine(turn(), running() ? RUNNING_STATE : initialHelmState, NO_OVERLAY, {
      loading: false,
      waiting: null,
      cardPane: role() === "card" && dockState() === "collapsed" && scene.replay !== true,
    }),
  );
  const run: StoryRun = { running, stop: () => setRunning(false) };
  const onDraft = (next: StoryDraft): void => {
    setDraft(next.text);
    if (next.sent === true) setComposing(false);
  };
  const [paused, setPaused] = createSignal(false);
  const replay = storyReplay(paused, setPaused);
  // Deploy's controls and line, as the panel's `TurnRevisionActionsContext` gives them.
  const deploy: TurnRevisionActions | null =
    scene.deploy === undefined
      ? null
      : {
          controls: () => (
            <Button size="sm" variant="outline" class="rounded-full">
              Deploy
            </Button>
          ),
          status: () => (
            <p
              role="status"
              data-turn-deploy-progress=""
              class="mt-1.5 text-end text-xs text-muted-foreground"
            >
              {scene.deploy}
            </p>
          ),
        };
  // The chat's Retry, offered on a finished turn's failed or stopped reply as `retryableReply`
  // would: Retry on a failed card, Continue on a stopped one.
  const retry: ChatRetry = {
    reply: () => {
      const shown = turn();
      if (shown === undefined || shown.live || !scene.finished) return null;
      const ended = shown.entries.filter(
        (entry) =>
          entry.kind === "stop" && (entry.note.kind === "failed" || entry.note.kind === "stopped"),
      );
      const last = ended.at(-1);
      return last?.kind === "stop" ? last.message.key : null;
    },
    pending: () => false,
    error: () => null,
    retry: async () => {
      setSaid("Retry or Continue pressed");
    },
  };
  const card = (pane: DockCardPane): JSX.Element => (
    <TurnRevisionActionsContext value={deploy}>
      <ChatRetryContext value={retry}>
        <Show when={turn()}>
          {(shown) => (
            <DockTurnCard
              turn={shown()}
              stoppable={running()}
              onStop={() => {
                setSaid("Stop pressed");
                setRunning(false);
              }}
              onCompose={pane.compose}
              onSteps={() => setSaid("Steps pressed")}
              onOpen={pane.expand}
              waiting={scene.waiting}
              replay={
                scene.replay === true
                  ? { paused: paused(), onPause: () => setPaused(!paused()) }
                  : undefined
              }
            />
          )}
        </Show>
      </ChatRetryContext>
    </TurnRevisionActionsContext>
  );
  return (
    <div style={{ display: "grid", gap: "12px" }}>
      <Show when={props.controls === true}>
        <div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px", "align-items": "center" }}>
          <Toggle pressed={running()} onClick={() => setRunning(!running())}>
            Running
          </Toggle>
          <Toggle
            pressed={dockState() === "expanded"}
            onClick={() => setDockState(dockState() === "expanded" ? "collapsed" : "expanded")}
          >
            Expanded
          </Toggle>
          <Toggle
            pressed={dockState() === "minimized"}
            onClick={() => setDockState(dockState() === "minimized" ? "collapsed" : "minimized")}
          >
            Minimized
          </Toggle>
          <Toggle pressed={slow()} onClick={() => setSlow(!slow())}>
            {`Slow motion (${String(SLOW_MOTION)}x)`}
          </Toggle>
          <span style={{ "font-size": "var(--text-xs)", color: "var(--color-muted-foreground)" }}>
            {`pane: ${role()}${said() === "" ? "" : ` · ${said()}`}`}
          </span>
        </div>
      </Show>
      <Stage
        primary={props.args.primary}
        dark={props.dark}
        framed={false}
        width={props.narrow === true ? "390px" : props.controls === true ? "100%" : "760px"}
        height={props.narrow === true ? "760px" : props.controls === true ? "640px" : "190px"}
        app={props.controls === true || props.narrow === true}
      >
        <HelmDock
          tabs={TWO_TABS}
          selected={tab()}
          onSelect={setTab}
          motionScale={slow() ? SLOW_MOTION : 1}
          narrow={props.narrow}
          line={line()}
          framed={false}
          state={dockState()}
          onStateChange={setDockState}
          onOpenStudio={noop}
          onAction={(action) => {
            setSaid(`${action} pressed`);
            if (action === "stop") setRunning(false);
          }}
          title={PLAN_TITLE}
          turnCount={1}
          log={<Transcript messages={messages()} running={running()} />}
          composer={(onSent, fold) =>
            scene.replay === true ? (
              <ReplayComposer replay={replay} fold={fold} onSent={onSent} />
            ) : (
              <StoryComposer fold={fold} onSent={onSent} run={run} onDraft={onDraft} />
            )
          }
          turnCard={role() === "card" ? card : undefined}
          onCompose={() => setComposing(true)}
          composing={composing()}
          onComposeEnd={() => setComposing(false)}
        />
      </Stage>
    </div>
  );
}

/**
 * The replay's bar as Helm mounts it, over a stand-in for the replay it reads: typed as the real
 * interface, so a member the bar starts reading fails the typecheck instead of the story.
 */
function storyReplay(paused: () => boolean, setPaused: (paused: boolean) => void): ReplayMode {
  // A signal, as the real one's: the dock reads it as one.
  const [settled] = createSignal(true);
  return {
    phase: () => ({ kind: "playing", prompt: null, turn: 1, turns: 3, left: 2 }),
    settled,
    ready: settled,
    recordedModel: () => "Sonnet 5.5",
    name: () => "Sourdough bakery",
    autoplay: () => true,
    setAutoplay: noop,
    paused,
    setPaused,
    speed: () => 1,
    setSpeed: noop,
    send: noop,
    play: noop,
    started: () => true,
    button: () => ({ kind: paused() ? "play" : "pause", enabled: true }),
    answersQuestion: () => false,
    recorded: () => null,
    held: () => [],
    canSend: () => false,
    notice: () => null,
    shown: (_conversationId, state) => state,
    notes: () => new Map(),
  };
}

/** Every card pane scene, collapsed. */
function CardPaneGallery(props: { readonly args: DockArgs; readonly dark: boolean }): JSX.Element {
  return (
    <div
      style={{
        display: "grid",
        "grid-template-columns": "760px",
        gap: "12px",
        padding: "24px",
        background: "var(--color-muted)",
      }}
    >
      <For each={PANE_SCENES}>
        {(scene) => (
          <>
            <div style={{ "font-size": "var(--text-sm)" }}>{scene.name}</div>
            <CardPane scene={scene} args={props.args} dark={props.dark} />
          </>
        )}
      </For>
    </div>
  );
}

/**
 * The collapsed pane as the turn's card, in every scene: running, under a plan, after Steer (the
 * composer, until the send or until the person leaves it), while a question waits (Answer), in a
 * replay (Pause, and Replay for its bar), and a finished, deploying, failed or stopped turn's
 * held card.
 */
export const CardPaneScenes: Story = {
  name: "Card pane, scenes",
  render: (args, context) => <CardPaneGallery args={args} dark={isDark(context)} />,
};

/** The scenes in Helm's dark theme. */
export const CardPaneScenesDark: Story = {
  name: "Card pane, scenes, dark",
  globals: { scheme: "dark" },
  render: (args, context) => <CardPaneGallery args={args} dark={isDark(context)} />,
};

/** A scene over a page, with the row that runs and ends its turn. */
const paneRender =
  (scene: PaneScene, narrow = false): NonNullable<Story["render"]> =>
  (args, context) => (
    <div style={{ padding: "16px" }}>
      <CardPane scene={scene} args={args} dark={isDark(context)} controls narrow={narrow} />
    </div>
  );

/** A running turn's card over a page: Running ends the turn, whose card then holds. */
export const CardPaneRunning: Story = {
  name: "Card pane, running",
  render: paneRender(RUNNING_SCENE),
};
/** A running turn under a plan: the plan's title over the task in progress and its place. */
export const CardPanePlanned: Story = {
  name: "Card pane, running under a plan",
  render: paneRender(PLANNED_SCENE),
};
/** After Steer: the composer, with Stop where the card's was. */
export const CardPaneSteering: Story = {
  name: "Card pane, steering",
  render: paneRender(STEERING_SCENE),
};
/** A finished turn's held card: the answer's first line, Reply, and no Stop. */
export const CardPaneFinished: Story = {
  name: "Card pane, finished",
  render: paneRender(FINISHED_SCENE),
};
/** A failed turn's held card; the strip keeps the stop note. */
export const CardPaneFailed: Story = {
  name: "Card pane, failed",
  render: paneRender(FAILED_SCENE),
};
/** A stopped turn's held card: Continue beside Reply goes on in the same turn. */
export const CardPaneStopped: Story = {
  name: "Card pane, stopped",
  render: paneRender(STOPPED_SCENE),
};
/** A question waits: the main button is Answer, which opens the card at the question. */
export const CardPaneWaiting: Story = {
  name: "Card pane, a question waits",
  render: paneRender(WAITING_SCENE),
};
/** A replayed turn: Pause where Stop is, and Replay brings the replay's bar back. */
export const CardPaneReplay: Story = {
  name: "Card pane, replay",
  render: paneRender(REPLAY_SCENE),
};
/** A finished turn whose revision deploys: Deploy's status in the answer line's place. */
export const CardPaneDeploying: Story = {
  name: "Card pane, deploying",
  render: paneRender(DEPLOYING_SCENE),
};
/** The card pane below 640 px, where the strip has its own row above it. */
export const CardPanePhone: Story = {
  name: "Card pane, phone",
  render: paneRender(PLANNED_SCENE, true),
};

// ---------------------------------------------------------------------------------------------
// App primaries
// ---------------------------------------------------------------------------------------------

function FramedCard(props: { readonly primary: Primary; readonly dark: boolean }): JSX.Element {
  const [dockState, setDockState] = createSignal<DockViewState>("expanded");
  const [tab, setTab] = createSignal(DOCK_CHAT_TAB);
  return (
    <Stage primary={props.primary} dark={props.dark} framed height="640px" width="860px">
      <HelmDock
        tabs={TWO_TABS}
        selected={tab()}
        onSelect={setTab}
        line={{ mark: "live", text: "Checking the Title sort order", actions: ["stop"] }}
        framed
        state={dockState()}
        onStateChange={setDockState}
        onOpenStudio={noop}
        title="Sortable task list"
        turnCount={2}
        log={<DockLogContent running question={false} />}
        composer={composer}
      />
    </Stage>
  );
}

function Primaries(props: { readonly dark: boolean }): JSX.Element {
  return (
    <div style={{ display: "grid", gap: "24px", padding: "24px" }}>
      <For each={PRIMARIES}>
        {(primary) => (
          <div style={{ display: "grid", gap: "8px" }}>
            <Label>{primary}</Label>
            <div style={{ display: "flex", "flex-wrap": "wrap", gap: "16px" }}>
              <StateCell state={STATES[0]!} primary={primary} dark={props.dark} />
            </div>
            <FramedCard primary={primary} dark={props.dark} />
          </div>
        )}
      </For>
    </div>
  );
}

/** The frame colour in three app primaries, outlining the dock (R18). */
export const AppPrimaries: Story = {
  name: "App primaries",
  render: (_args, context) => <Primaries dark={isDark(context)} />,
};

/** The primaries in Helm's dark theme. */
export const AppPrimariesDark: Story = {
  name: "App primaries, dark",
  globals: { scheme: "dark" },
  render: (_args, context) => <Primaries dark={isDark(context)} />,
};

// ---------------------------------------------------------------------------------------------
// Horizontal chat: the open Chat sheet as turn columns (Settings: Dock chat, Horizontal)
// ---------------------------------------------------------------------------------------------

const SORTING_NOTES = [
  "Two columns sort: **Title** and **Due**.",
  "",
  "- A click on a header sorts by that column, ascending.",
  "- A second click on the same header reverses the order.",
  "- Tasks without a due date always come last.",
  "",
  "| Column | First click | Second click |",
  "| --- | --- | --- |",
  "| Title | A to Z | Z to A |",
  "| Due | Soonest first | Latest first |",
  "",
  "The order is kept in the page's address, so a reload keeps it:",
  "",
  "```ts",
  'const order = searchParams.sort ?? "title";',
  "```",
].join("\n");

/** Five finished turns of a task app: plain, planned, a plain answer, a failed one and its retry. */
const COLUMNS_HISTORY: readonly HelmMessage[] = [
  user("h1", "make a task list with a due date for each task"),
  // One save with a revision title: the title names the turn.
  assistant("h3", [edit("src/routes/tasks.tsx", "Task list with due dates")]),
  assistant("h4", [text("The Tasks page lists every task with its due date.")], "stop"),
  // Longer than four lines: the full column cuts it and offers "Show more".
  user(
    "h5",
    "make the task list sortable\n\nSort by title and by due date. A click on a column header sorts by it, and a second click reverses the order. Tasks without a due date come last in both directions.\n\nKeep the order in the page's address so a reload keeps it, and show an arrow beside the header the list is sorted by.",
  ),
  assistant("h6", [plan("in_progress", "pending", "pending")]),
  assistant("h7", [edit("src/components/TaskList.tsx")]),
  assistant("h8", [plan("completed", "in_progress", "pending")]),
  assistant("h9", [edit("src/routes/tasks.tsx")]),
  assistant("h10", [plan("completed", "completed", "completed")]),
  assistant(
    "h11",
    [
      text(
        "**Sorting works.** Click the Title column header to sort, and again to reverse the order.",
      ),
    ],
    "stop",
  ),
  user("h12", "which columns can it sort by, and how does the order work?"),
  assistant("h13", [text(SORTING_NOTES)], "stop"),
  user("h14", "add a filter for overdue tasks"),
  assistant("h15", [edit("src/components/TaskFilters.tsx")]),
  { ...assistant("h16", [], "error"), errorMessage: OVERLOADED },
  user("h17", "try the overdue filter again"),
  assistant("h18", [edit("src/components/TaskFilters.tsx")]),
  // A steer: sent while the turn ran.
  user("h18s", "put the chip above the list, not beside it"),
  // Two saves: the turn reads "Saved 2 files", whatever their titles.
  assistant("h19", [edit("src/routes/tasks.tsx", "Overdue filter chip")]),
  assistant(
    "h20",
    [text("An **Overdue** chip above the list shows only tasks past their due date.")],
    "stop",
  ),
];

/** Forty short finished turns, for the row's overflow. */
const COLUMNS_LONG: readonly HelmMessage[] = Array.from({ length: 40 }, (_unused, index) => {
  const key = `m${String(index)}`;
  const file = `src/components/Part${String(index + 1)}.tsx`;
  return [
    user(
      `${key}u`,
      `change number ${String(index + 1)}: adjust part ${String(index + 1)} of the page`,
    ),
    assistant(`${key}a`, [edit(file, `Adjust part ${String(index + 1)}`)]),
    assistant(`${key}b`, [text(`Part ${String(index + 1)} is adjusted.`)], "stop"),
  ];
}).flat();

let storyTurns = 0;

/** A turn the story starts: its request and a step that runs. */
function startedTurn(request: string): readonly HelmMessage[] {
  storyTurns += 1;
  const key = `s${String(storyTurns)}`;
  return [user(`${key}u`, request), assistant(`${key}a`, [reading("src/components/TaskList.tsx")])];
}

/** A turn that waits on the story's question: its `ask_questions` call runs. */
function askingTurn(): readonly HelmMessage[] {
  storyTurns += 1;
  const key = `s${String(storyTurns)}`;
  return [
    user(`${key}u`, "sort by more than one column"),
    assistant(`${key}a`, [
      tool("ask_questions", {
        toolCallId: QUESTION.toolCallId,
        status: "running",
        args: { questions: QUESTION.questions } as unknown as JsonValue,
      }),
    ]),
  ];
}

/** Stories read no history: Rewind and Fork offer no project restore. */
const NO_HISTORY: HistoryChannel = {
  send: () => Promise.resolve({ kind: "unknown", message: "Stories send nothing." }),
  subscribe: () => () => {},
  close: () => {},
};

/**
 * The conversation tree of `messages`, one entry each, so each user message has its Rewind and
 * Fork; the reply `searched` carries a web search record, for its Sources row.
 */
function storyTree(messages: readonly HelmMessage[], searched: string): HelmTreeV1 {
  const entries: HelmTreeEntryV1[] = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    entries.push({
      id: message.key,
      parentId: entries.at(-1)?.id ?? null,
      type: "message",
      timestamp: "2026-12-06T00:00:00Z",
      role: message.role,
      messageTimestamp: message.timestamp,
    });
    if (message.key !== searched) continue;
    entries.push({
      id: `search-${message.key}`,
      parentId: message.key,
      type: "custom",
      timestamp: "2026-12-06T00:00:00Z",
      webSources: [
        { url: "https://docs.solidjs.com/solid-router", title: "Solid Router" },
        { url: "https://developer.mozilla.org/docs/Web/API/URLSearchParams" },
      ],
      webSourcesReply: message.timestamp,
    });
  }
  return { leafId: entries.at(-1)?.id ?? null, entries };
}

/** The same turn once it ended: its running step is replaced by an edit and an answer. */
function endedTurn(live: readonly HelmMessage[], stopped: boolean): readonly HelmMessage[] {
  const request = live[0]!;
  const key = request.key.slice(0, -1);
  return stopped
    ? [
        request,
        assistant(`${key}b`, [edit("src/components/TaskList.tsx")]),
        assistant(`${key}c`, [], "aborted"),
      ]
    : [
        request,
        assistant(`${key}b`, [edit("src/components/TaskList.tsx")]),
        assistant(`${key}c`, [text("Done. The list shows the change now.")], "stop"),
      ];
}

/**
 * The mock app at a revision: each one adds what its turn built, so View revision on an earlier turn
 * visibly goes back. `viewing` names the revision in a bar over the page.
 */
function TasksPage(props: {
  readonly revision: number;
  readonly viewing: string | null;
  readonly onLatest: () => void;
}): JSX.Element {
  const sorted = (): boolean => props.revision >= 2;
  const filtered = (): boolean => props.revision >= 3;
  const tasks = () =>
    sorted() ? [...TASKS].sort(([a], [b]) => a.localeCompare(b)) : [...TASKS].reverse();
  return (
    <div style={{ display: "grid" }}>
      <Show when={props.viewing}>
        {(revision) => (
          <div
            role="status"
            style={{
              display: "flex",
              "align-items": "center",
              gap: "12px",
              padding: "8px 32px",
              background: "var(--color-muted)",
              "border-bottom": "1px solid var(--color-border)",
              "font-size": "var(--text-sm)",
            }}
          >
            <span>{`Viewing ${revision()} · authoring paused`}</span>
            <Button size="sm" variant="outline" onClick={() => props.onLatest()}>
              Back to latest
            </Button>
          </div>
        )}
      </Show>
      <div style={{ padding: "24px 32px", display: "grid", gap: "4px" }}>
        <div style={{ "font-weight": "600", "font-size": "var(--text-xl)" }}>Tasks</div>
        <div style={{ color: "var(--color-muted-foreground)", "margin-bottom": "12px" }}>
          {sorted() ? "8 open · sorted by Title" : "8 open"}
        </div>
        <Show when={filtered()}>
          <div style={{ "margin-bottom": "8px" }}>
            <Button size="sm" variant="outline" class="rounded-full">
              Overdue
            </Button>
          </div>
        </Show>
        <div
          style={{
            display: "flex",
            "justify-content": "space-between",
            padding: "6px 8px",
            "font-size": "var(--text-xs)",
            "font-weight": "600",
            color: "var(--color-muted-foreground)",
          }}
        >
          <span>{sorted() ? "Title ↑" : "Title"}</span>
          <span>Due</span>
        </div>
        <For each={tasks()}>
          {([title, due]) => (
            <div
              style={{
                display: "flex",
                "justify-content": "space-between",
                padding: "10px 8px",
                "border-bottom": "1px solid var(--color-border)",
              }}
            >
              <span>{title}</span>
              <span style={{ color: "var(--color-muted-foreground)" }}>{due}</span>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}

/** The columns stories' ideas rows: short ideas, and three at the label limit (32 characters). */
const STORY_IDEAS = {
  none: undefined,
  short: [
    { label: "Add a computer opponent", prompt: "Add a computer opponent I can play against." },
    { label: "Add undo and redo", prompt: "Add undo and redo for moves." },
    { label: "Highlight the last move", prompt: "Highlight the squares of the last move." },
  ],
  long: [
    {
      label: "Add a computer opponent with lev",
      prompt: "Add a computer opponent with three difficulty levels.",
    },
    {
      label: "Show captured pieces beside boar",
      prompt: "Show the captured pieces beside the board, grouped by colour.",
    },
    {
      label: "Add a move history with notation",
      prompt: "Add a move history in algebraic notation beside the board.",
    },
  ],
} as const satisfies Record<string, readonly HelmNextStepV1[] | undefined>;

/**
 * The dock with its open Chat sheet as turn columns (`chatLayout="columns"`, `DockTurnColumns`)
 * over a chat you can drive: a send or Start turn adds a running turn, which takes the focus; End
 * turn finishes it. View revision on a turn that saved a revision puts the page at that revision.
 */
function ColumnsChat(props: {
  readonly args: DockArgs;
  readonly dark: boolean;
  readonly history: readonly HelmMessage[];
  readonly startRunning?: boolean;
}): JSX.Element {
  const [done, setDone] = createSignal<readonly HelmMessage[]>(props.history, {
    ownedWrite: true,
  });
  const [live, setLive] = createSignal<readonly HelmMessage[] | null>(
    props.startRunning === true ? startedTurn("it sorts the wrong way") : null,
    { ownedWrite: true },
  );
  const running = (): boolean => live() !== null;
  const messages = createMemo((): readonly HelmMessage[] => [...done(), ...(live() ?? [])]);
  // The chat's Retry on the last turn's failed or stopped reply (`retryableReply`); a press does
  // nothing here.
  const columnsRetry: ChatRetry = {
    reply: () =>
      retryableReply({
        ...initialHelmState,
        messages: messages(),
        connection: live() === null ? "idle" : "running",
      }),
    pending: () => false,
    error: () => null,
    retry: async () => undefined,
  };
  const start = (request: string): void => {
    end(false);
    setLive(startedTurn(request));
  };
  // A turn that asks: its question's form shows in its column until the turn ends.
  const [asking, setAsking] = createSignal(false, { ownedWrite: true });
  const ask = (): void => {
    end(false);
    setAsking(true);
    setLive(askingTurn());
  };
  const end = (stopped: boolean): void => {
    const turn = live();
    if (turn === null) return;
    setDone([...done(), ...endedTurn(turn, stopped)]);
    setLive(null);
    setAsking(false);
  };
  let all: readonly ActivityTurn[] = [];
  const turns = createMemo(() => {
    all = turnActivity(
      {
        messages: messages(),
        openQuestions: asking() ? [QUESTION] : [],
        classifierWaiting: null,
        classifierTurn: null,
        running: running(),
      },
      all,
    );
    return all.filter(shownTurn);
  });
  const tree = createMemo(() => storyTree(messages(), "h13"));
  // Rewind and Fork as Helm's log has them, over a chat that answers no command.
  const unanswered: HelmCommandResult = {
    ok: false,
    failure: {
      kind: "transport",
      requestId: null,
      command: "fork",
      message: "Stories send nothing.",
    },
  };
  const chatState = () => ({
    ...initialHelmState,
    attachment: "browser" as const,
    contextReady: true,
    connection: running() ? ("running" as const) : ("idle" as const),
    tree: tree(),
    messages: messages(),
  });
  const messageActions = createUserMessageActions(
    {
      state: chatState,
      // A fixture's fields read the whole state: coarser tracking, the same values.
      get stateFields() {
        return chatState();
      },
      command: () => Promise.resolve(unanswered),
      fork: () => Promise.resolve(unanswered),
    },
    () => conversationControls({ ...storyRow("c1", "Sortable task list", "", 4), active: true }),
    NO_HISTORY,
  );
  // History's names for the revisions the turns saved, in order: a stand-in for its numbering.
  const revisions = createMemo(() => {
    const names = new Map<string, number>();
    for (const turn of turns())
      if (!turn.live && turn.savedRevision !== null) names.set(turn.key, names.size + 1);
    return names;
  });
  const revisionOf = (turn: ActivityTurn): string | null => {
    const number = revisions().get(turn.key);
    return number === undefined ? null : `#${String(number)}`;
  };
  const [viewing, setViewing] = createSignal<string | null>(null);
  const viewed = (): number | undefined => {
    const key = viewing();
    return key === null ? undefined : revisions().get(key);
  };
  const [dockState, setDockState] = createSignal<DockViewState>("expanded");
  const [tab, setTab] = createSignal(DOCK_CHAT_TAB);
  const line = createMemo(() =>
    dockLine(dockLastTurn(turns()), running() ? RUNNING_STATE : initialHelmState, NO_OVERLAY, {
      loading: false,
      waiting: null,
      cardPane: false,
    }),
  );
  const run: StoryRun = { running, stop: () => end(true) };
  // Who holds the composer's place, each resting the same way: the composer, a replay's bar, or
  // the pointer to Connect.
  const [occupant, setOccupant] = createSignal<"composer" | "replay" | "connect">("composer", {
    ownedWrite: true,
  });
  // The composer's ideas row: none, short ideas, or three at the 32-character label limit.
  const [ideas, setIdeas] = createSignal<keyof typeof STORY_IDEAS>("none", { ownedWrite: true });
  const [paused, setPaused] = createSignal(false, { ownedWrite: true });
  const replay = storyReplay(paused, setPaused);
  const connection = createConnection({
    settings: SETTINGS,
    karstbox: false,
    loginRequired: () => true,
    noticeShown: () => false,
    onConnected: () => undefined,
  });
  // The input clears before the send reports, so the last text typed is the message.
  let typed = "";
  // A send shows at the end of the last column until the log holds it, here 800 ms later.
  const [outgoing, setOutgoing] = createSignal<readonly ChatSentMessage[]>([], {
    ownedWrite: true,
  });
  let sent = 0;
  const onDraft = (next: StoryDraft): void => {
    if (next.sent !== true) {
      if (next.text.trim() !== "") typed = next.text.trim();
      return;
    }
    // A send while an older revision shows goes back to the latest first.
    setViewing(null);
    const text = typed;
    typed = "";
    if (text === "") return;
    sent += 1;
    const message = { id: `sent-${String(sent)}`, text, after: messages().length };
    setOutgoing([...outgoing(), message]);
    setTimeout(() => {
      setOutgoing(outgoing().filter((shown) => shown !== message));
      start(text);
    }, 800);
  };
  return (
    <div style={{ display: "grid", gap: "12px", padding: "16px" }}>
      <div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px", "align-items": "center" }}>
        <Toggle
          pressed={running()}
          onClick={() => (running() ? end(false) : start("add a done checkbox to each row"))}
        >
          {running() ? "End turn" : "Start turn"}
        </Toggle>
        <Toggle pressed={asking()} onClick={() => (asking() ? end(false) : ask())}>
          Question
        </Toggle>
        <Toggle
          pressed={dockState() === "expanded"}
          onClick={() => setDockState(dockState() === "expanded" ? "collapsed" : "expanded")}
        >
          Expanded
        </Toggle>
        <Toggle
          pressed={occupant() !== "composer"}
          onClick={() =>
            setOccupant(
              occupant() === "composer"
                ? "replay"
                : occupant() === "replay"
                  ? "connect"
                  : "composer",
            )
          }
        >
          {`Place: ${occupant()}`}
        </Toggle>
        <Toggle
          pressed={ideas() !== "none"}
          onClick={() =>
            setIdeas(ideas() === "none" ? "short" : ideas() === "short" ? "long" : "none")
          }
        >
          {`Ideas: ${ideas()}`}
        </Toggle>
        <span style={{ "font-size": "var(--text-xs)", color: "var(--color-muted-foreground)" }}>
          {`${String(turns().length)} turns · Left and Right move the focus`}
        </span>
      </div>
      <Stage
        primary={props.args.primary}
        dark={props.dark}
        framed={false}
        height="760px"
        page={
          <TasksPage
            revision={viewed() ?? revisions().size}
            viewing={viewed() === undefined ? null : `#${String(viewed())}`}
            onLatest={() => setViewing(null)}
          />
        }
      >
        <HelmDock
          tabs={TWO_TABS}
          selected={tab()}
          onSelect={setTab}
          line={line()}
          framed={false}
          state={dockState()}
          onStateChange={setDockState}
          onOpenStudio={noop}
          onAction={(action) => {
            if (action === "stop") end(true);
          }}
          title="Sortable task list"
          turnCount={turns().length}
          chatLayout="columns"
          log={
            <UserMessageActionsContext value={messageActions.actions}>
              <QuestionsContext value={questions(asking)}>
                <TranscriptSources messages={messages()} tree={tree()}>
                  <ChatRetryContext value={columnsRetry}>
                    <DockTurnColumns
                      turns={turns()}
                      outgoing={outgoing()}
                      revisionOf={revisionOf}
                      viewing={viewing()}
                      back={viewing()}
                      onView={setViewing}
                    />
                  </ChatRetryContext>
                </TranscriptSources>
              </QuestionsContext>
            </UserMessageActionsContext>
          }
          composer={(onSent, fold) => (
            <Show
              when={occupant() === "replay"}
              fallback={
                <Show
                  when={occupant() === "connect"}
                  fallback={
                    <StoryComposer
                      fold={fold}
                      onSent={onSent}
                      run={run}
                      onDraft={onDraft}
                      ideas={() => STORY_IDEAS[ideas()]}
                    />
                  }
                >
                  <ConnectPointer
                    connection={connection}
                    folded={fold.folded()}
                    bottomEdge={fold.floating?.() !== true}
                    rest={fold.rest}
                    onConnect={noop}
                  />
                </Show>
              }
            >
              <ReplayComposer replay={replay} fold={fold} onSent={onSent} />
            </Show>
          )}
        />
      </Stage>
    </div>
  );
}

/**
 * The open Chat sheet as turn columns, on a chat of five finished turns: the last is full, the
 * one before it a card, the rest spines. A click or Left and Right move the focus; View revision on a
 * turn's revision puts the page at it.
 */
export const HorizontalChat: Story = {
  name: "Horizontal chat",
  render: (args, context) => (
    <ColumnsChat args={args} dark={isDark(context)} history={COLUMNS_HISTORY} />
  ),
};

/** The columns in Helm's dark theme. */
export const HorizontalChatDark: Story = {
  name: "Horizontal chat, dark",
  globals: { scheme: "dark" },
  render: (args, context) => (
    <ColumnsChat args={args} dark={isDark(context)} history={COLUMNS_HISTORY} />
  ),
};

/** A sixth turn runs: its column is full at the live edge, its steps open and followed. */
export const HorizontalChatRunning: Story = {
  name: "Horizontal chat, running",
  render: (args, context) => (
    <ColumnsChat args={args} dark={isDark(context)} history={COLUMNS_HISTORY} startRunning />
  ),
};

/** The last turn failed on a provider error: its full column ends in Retry. */
export const HorizontalChatFailed: Story = {
  name: "Horizontal chat, failed",
  render: (args, context) => (
    <ColumnsChat
      args={args}
      dark={isDark(context)}
      history={[
        ...COLUMNS_HISTORY,
        user("f1", "add a filter for overdue tasks"),
        { ...assistant("f2", [edit("src/components/TaskList.tsx")]) },
        { ...assistant("f3", [], "error"), errorMessage: OVERLOADED },
      ]}
    />
  ),
};

/** The last turn was stopped: its full column ends in Continue. */
export const HorizontalChatStopped: Story = {
  name: "Horizontal chat, stopped",
  render: (args, context) => (
    <ColumnsChat
      args={args}
      dark={isDark(context)}
      history={[
        ...COLUMNS_HISTORY,
        user("s1", "add a filter for overdue tasks"),
        assistant("s2", [edit("src/components/TaskList.tsx")]),
        assistant("s3", [], "aborted"),
      ]}
    />
  ),
};

/** Forty turns: the spines overflow and the row scrolls sideways to the focused turn. */
export const HorizontalChatManyTurns: Story = {
  name: "Horizontal chat, many turns",
  render: (args, context) => (
    <ColumnsChat args={args} dark={isDark(context)} history={COLUMNS_LONG} />
  ),
};

/** A chat's first turn: one full column at the middle, over the composer. */
export const HorizontalChatFirstTurn: Story = {
  name: "Horizontal chat, first turn",
  render: (args, context) => (
    <ColumnsChat args={args} dark={isDark(context)} history={COLUMNS_HISTORY.slice(0, 4)} />
  ),
};

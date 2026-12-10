// A conversation with two versions (docs/specs/helm.md#panel-and-composer): the Versions menu beside
// the picker, and Rewind and Fork under each user message (hover a message to show them).
import type { HelmCommandResult } from "@karst/chat/binding";
import type { HelmSessionRowV1, HelmTreeEntryV1, HelmTreeV1 } from "@karst/chat/protocol";
import {
  initialHelmState,
  type HelmAssistantMessage,
  type HelmMessage,
  type HelmState,
  type HelmUserMessage,
} from "@karst/chat/state";
import { Transcript } from "@karst/chat/transcript";
import { UserMessageActionsContext } from "@karst/chat/user-message-actions";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { conversationControls } from "./conversation-controls";
import { createUserMessageActions } from "./conversation-versions-view";
import type { ConversationRows } from "./conversation-rows";
import { createConversationPicker } from "./conversation-picker";
import type { HistoryChannel } from "./history-channel";
import { SessionControls, type SessionControlsBinding } from "./session-controls";

const meta = { title: "Helm/Versions" } satisfies Meta;

export default meta;

const START = 1_793_897_938_000;
const at = (minute: number): string => new Date(START + minute * 60_000).toISOString();

function user(key: string, minute: number, text: string): HelmUserMessage {
  return {
    role: "user",
    key,
    timestamp: START + minute * 60_000,
    parts: [{ kind: "text", key: `${key}:0`, text, final: true }],
  };
}

function reply(key: string, minute: number, text: string): HelmAssistantMessage {
  return {
    role: "assistant",
    key,
    timestamp: START + minute * 60_000,
    parts: [{ kind: "text", key: `${key}:0`, text, final: true }],
    provider: "story",
    model: "story",
    stopReason: "stop",
  };
}

function entry(
  id: string,
  parentId: string | null,
  role: "user" | "assistant",
  minute: number,
  preview: string,
): HelmTreeEntryV1 {
  return {
    id,
    parentId,
    type: "message",
    timestamp: at(minute),
    role,
    preview,
    messageTimestamp: START + minute * 60_000,
  };
}

const MESSAGES: readonly HelmMessage[] = [
  user("u1", 0, "Build a task tracker with a list of tasks."),
  reply("a1", 1, "Done: the Tasks page lists tasks with a title and a done checkbox."),
  user("u3", 5, "Add priorities: low, normal and high, with a filter."),
  reply("a3", 6, "Added a priority column and a filter above the list."),
];

// u1 → a1 → u2 → a2 is the earlier version; the conversation was rewound to a1 and continued.
const TREE: HelmTreeV1 = {
  leafId: "a3",
  entries: [
    entry("u1", null, "user", 0, "Build a task tracker with a list of tasks."),
    entry("a1", "u1", "assistant", 1, "Done: the Tasks page lists tasks."),
    entry("u2", "a1", "user", 2, "Add due dates and a reminder the day before."),
    entry("a2", "u2", "assistant", 3, "Added due dates."),
    entry("u3", "a1", "user", 5, "Add priorities: low, normal and high, with a filter."),
    entry("a3", "u3", "assistant", 6, "Added a priority column."),
  ],
};

const ROW: HelmSessionRowV1 = {
  id: "c1",
  name: "Task tracker",
  preview: "Build a task tracker with a list of tasks.",
  created: at(0),
  modified: at(6),
  active: true,
  persisted: true,
  policy: { refusedCommands: [] },
};

const UNANSWERED: HelmCommandResult = {
  ok: false,
  failure: {
    kind: "transport",
    requestId: null,
    command: "fork",
    message: "Stories send nothing.",
  },
};

/** Stories read no history: no record, so Rewind and Fork offer no restore. */
const HISTORY: HistoryChannel = {
  send: () => Promise.resolve({ kind: "unknown", message: "Stories send nothing." }),
  subscribe: () => () => {},
  close: () => {},
};

function VersionsFrame(props: { readonly busy: boolean }) {
  const [conversationId, select] = createSignal<string | null>("c1");
  const state = (): HelmState => ({
    ...initialHelmState,
    attachment: "browser",
    contextReady: true,
    connection: props.busy ? "running" : "idle",
    tree: TREE,
    messages: MESSAGES,
  });
  const binding: SessionControlsBinding = {
    state,
    // A fixture's fields read the whole state: coarser tracking, the same values.
    get stateFields() {
      return state();
    },
    get viewFields() {
      return this.view();
    },
    view: () => ({
      conversationId: conversationId(),
      state: state(),
      loading: false,
      refused: false,
      link: "open",
      linkFailure: null,
      conversationFailure: null,
      commandFailure: null,
    }),
    conversationId,
    select,
    command: () => Promise.resolve(UNANSWERED),
    fork: () => Promise.resolve(UNANSWERED),
  };
  const rows: ConversationRows = {
    sessions: () => [ROW],
    loading: () => false,
    loaded: () => true,
    failure: () => null,
    setAside: () => null,
    refresh: () => Promise.resolve(),
  };
  const actions = createUserMessageActions(binding, () => conversationControls(ROW), HISTORY);
  return (
    <div
      class="bg-sidebar text-sidebar-foreground font-sans"
      style={{ width: "520px", "min-height": "100vh" }}
    >
      <SessionControls
        binding={binding}
        rows={rows}
        picker={createConversationPicker(binding, rows)}
      />
      <div class="px-3 py-2">
        <UserMessageActionsContext value={actions.actions}>
          <Transcript messages={MESSAGES} running={false} />
        </UserMessageActionsContext>
      </div>
    </div>
  );
}

/** Idle: Versions lists both versions; Rewind asks first, Fork acts at once. */
export const Idle: StoryObj<typeof meta> = {
  render: () => <VersionsFrame busy={false} />,
};

/** While the agent works, the controls say why they are unavailable instead of acting. */
export const Busy: StoryObj<typeof meta> = {
  render: () => <VersionsFrame busy />,
};

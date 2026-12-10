import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { HelmCommandResult } from "@karst/chat/binding";
import type { HelmSessionRowV1 } from "@karst/chat/protocol";
import { initialHelmState } from "@karst/chat/state";
import type { ConversationRows } from "./conversation-rows";
import { createConversationPicker } from "./conversation-picker";
import { SessionControls, type SessionControlsBinding } from "./session-controls";

const meta = { title: "Helm/Chat picker" } satisfies Meta;

export default meta;

const row = (id: string, name: string, preview: string, minutesAgo: number): HelmSessionRowV1 => {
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

const ROWS: readonly HelmSessionRowV1[] = [
  row("c1", "Notes search", "Add a search field above the notes list", 4),
  row("c2", "Login redirect", "After sign-in the app lands on / instead of the page asked for", 52),
  row("c3", "Due dates", "Tasks need a due date and a reminder the day before", 60 * 26),
  row("c4", "Dark theme", "The settings page ignores the dark theme", 60 * 24 * 6),
  {
    ...row("c5", "Import CSV", "Import the old tasks from a CSV export", 60 * 24 * 9),
    inUse: true,
  },
];

const UNANSWERED: HelmCommandResult = {
  ok: false,
  failure: {
    kind: "transport",
    requestId: null,
    command: "fork",
    message: "Stories send nothing.",
  },
};

/** A fixture binding: selecting a row only changes the selection. */
function PickerFrame() {
  const [conversationId, select] = createSignal<string | null>("c1");
  const binding: SessionControlsBinding = {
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
    command: () => Promise.resolve(UNANSWERED),
    fork: () => Promise.resolve(UNANSWERED),
  };
  const rows: ConversationRows = {
    sessions: () => ROWS,
    loading: () => false,
    loaded: () => true,
    failure: () => null,
    setAside: () => null,
    refresh: () => Promise.resolve(),
  };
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
    </div>
  );
}

/**
 * Open the picker: typing searches, ArrowDown goes to the rows and the arrows move between them, a
 * letter typed on a row goes back to the search, and Enter with a query opens the first match.
 */
export const Picker: StoryObj<typeof meta> = {
  render: () => <PickerFrame />,
};

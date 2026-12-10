import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type { HelmCommandResult } from "@karst/chat/binding";
import type { PiExtensionDialogRequest } from "@karst/chat/protocol";
import { ExtensionDialogs } from "./extension-dialogs";

const meta = { title: "Helm/Extension dialogs" } satisfies Meta;

export default meta;

const CONFIRM: PiExtensionDialogRequest = {
  type: "extension_ui_request",
  id: "d1",
  method: "confirm",
  title: "Run the database migration?",
  message: "The migration adds a `due_at` column to `tasks` and backfills it from `created_at`.",
};
const LONG_CONFIRM: PiExtensionDialogRequest = {
  ...CONFIRM,
  id: "d2",
  title: "Apply the generated changes?",
  message: Array.from(
    { length: 24 },
    (_, line) =>
      `${String(line + 1)}. src/routes/notes/${String(line)}.tsx: rename the prop and update its callers.`,
  ).join("\n"),
};
const SELECT: PiExtensionDialogRequest = {
  type: "extension_ui_request",
  id: "d3",
  method: "select",
  title: "Which branch should the agent work on?",
  options: ["main", "feature/notes-search", "fix/login-redirect"],
};
const INPUT: PiExtensionDialogRequest = {
  type: "extension_ui_request",
  id: "d4",
  method: "input",
  title: "Name for the new collection",
  placeholder: "tasks",
};
const EDITOR: PiExtensionDialogRequest = {
  type: "extension_ui_request",
  id: "d5",
  method: "editor",
  title: "Edit the commit message",
  prefill: "feat(notes): search by title\n\nAdds a search field above the list.",
};

/** Answers after `delay` ms with `result`; a story with no delay never answers, to hold Sending. */
const respond = (result: HelmCommandResult, delay?: number) => (): Promise<HelmCommandResult> =>
  delay === undefined
    ? new Promise(() => {})
    : new Promise((resolve) => setTimeout(() => resolve(result), delay));

const REFUSED: HelmCommandResult = {
  ok: false,
  failure: {
    kind: "pi",
    requestId: null,
    command: "extension_ui_response",
    error: "The dialog already closed.",
  },
};

const frame = (requests: readonly PiExtensionDialogRequest[], answer = respond(REFUSED, 300)) => (
  <div
    class="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
    style={{ width: "520px", "min-height": "100vh" }}
  >
    <ExtensionDialogs requests={requests} respond={answer} />
  </div>
);

/** Each of Pi's four dialog kinds, pending. The first takes the focus. */
export const Pending: StoryObj<typeof meta> = {
  render: () => frame([CONFIRM, SELECT, INPUT, EDITOR]),
};

/** A long message is cut off with a fade and opens in place. */
export const LongMessage: StoryObj<typeof meta> = {
  render: () => frame([LONG_CONFIRM]),
};

/** Press Confirm: the answer is on its way, so the badge gives way to Sending and both buttons wait. */
export const Sending: StoryObj<typeof meta> = {
  render: () => frame([CONFIRM], respond(REFUSED)),
};

/** Press Confirm: Pi refuses the answer and the card shows why. */
export const Refused: StoryObj<typeof meta> = {
  render: () => frame([CONFIRM]),
};

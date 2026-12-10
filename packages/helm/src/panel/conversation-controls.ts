// Which per-conversation controls the panel offers. Each follows the commands the conversation's
// policy refuses; fork is also refused for a program-linked conversation.
//
// Example: a `reduced` application chat refuses fork, rename, branch navigation and operation
// confirmation, so none of those controls show for it; a default-policy application chat shows all
// four. A program chat's policy refuses none, but its program link allows one conversation, so it
// cannot fork (plan unified conversations U16).

import type {
  HelmConversationPolicyV1,
  HelmRefusableCommandV1,
  HelmSessionRowV1,
} from "@karst/chat/protocol";
import { isRestoredText, type HelmState } from "@karst/chat/state";

export interface ConversationControls {
  readonly fork: boolean;
  readonly rename: boolean;
  readonly navigateTree: boolean;
  readonly confirmOperation: boolean;
  /** Delete (`delete_conversation`): a Helm or application chat; a program's goes with its program. */
  readonly remove: boolean;
  /**
   * Images and text files in the composer: Helm's own chats only, the rows with no owner (and a
   * new chat). A program or application chat refuses them in the service as well.
   */
  readonly attach: boolean;
  /**
   * Rewind and Fork offer to restore the project too: the conversation's target is the project (a
   * Helm or application chat), not a program.
   */
  readonly restoreProject: boolean;
}

/** The selected conversation's row, or undefined for a new chat or a list not loaded yet. */
export function selectedRow(
  rows: readonly HelmSessionRowV1[],
  conversationId: string | null,
): HelmSessionRowV1 | undefined {
  return conversationId === null ? undefined : rows.find((row) => row.id === conversationId);
}

/** Whether `policy` refuses `command`; no policy (a new chat) refuses nothing. */
function policyRefuses(
  policy: HelmConversationPolicyV1 | undefined,
  command: HelmRefusableCommandV1,
): boolean {
  return policy?.refusedCommands.includes(command) === true;
}

/** The controls `row` allows. A row not listed yet allows all, and the service still refuses a refused command. */
export function conversationControls(row: HelmSessionRowV1 | undefined): ConversationControls {
  return {
    fork: !policyRefuses(row?.policy, "fork") && row?.owner?.kind !== "program",
    rename: !policyRefuses(row?.policy, "set_session_name"),
    navigateTree: !policyRefuses(row?.policy, "navigate_tree"),
    confirmOperation: !policyRefuses(row?.policy, "confirm_operation"),
    remove: row?.owner?.kind !== "program",
    attach: row?.owner === undefined,
    restoreProject: row?.owner?.kind !== "program",
  };
}

/** What a version change (rewind, fork, switching versions, rename) needs of the conversation. */
export type TransitionState = Pick<
  HelmState,
  "attachment" | "connection" | "contextReady" | "pendingUi" | "editorRequest" | "queue"
>;

/**
 * Why the conversation cannot change versions or be renamed now, or "" when it can. The service
 * refuses the same states (`transition-busy`); the panel says why before a click. A chat shown
 * without Pi (`attachment` "none") or whose Pi ended can: the command starts a new one, as a Send
 * does.
 */
export function transitionBlock(state: TransitionState): string {
  if (state.attachment === "terminal-held") return "A terminal is using this chat.";
  const ended = state.connection === "ended";
  if (!ended && !state.contextReady) return "The chat is unavailable. Reconnect first.";
  if (state.editorRequest !== null)
    return isRestoredText(state.editorRequest)
      ? "Insert or discard the restored text first."
      : "Insert or discard the requested editor text first.";
  if (state.pendingUi.length > 0) return "Answer the open question first.";
  if (state.queue.steering.length + state.queue.followUp.length > 0)
    return "Clear or finish queued messages first.";
  if (!ended && state.connection !== "idle") return "Unavailable while the agent is working.";
  return "";
}

/**
 * Why the chat cannot be deleted now, or "": only what the service refuses (`delete_conversation`).
 * A chat whose Pi ended, or with restored text or a question open, can go.
 */
export function deleteBlock(state: TransitionState): string {
  if (state.attachment === "terminal-held") return "A terminal is using this chat.";
  if (state.queue.steering.length + state.queue.followUp.length + state.queue.host.length > 0)
    return "Clear or finish queued messages first.";
  if (state.connection === "running" || state.connection === "starting")
    return "Unavailable while the agent is working.";
  return "";
}

// The held-start notice (design `held-start-repair.md` D8): while a start is held
// (KST_STARTUP_UPGRADE_HELD), Helm names the hold and its rows, and for a history-sourced hold
// offers one button that sends a prefilled repair message as the person's own message. Pure: the
// panel renders it, and the shell's boot hold (`readHeldStart`, `@karst/client-runtime/helm-document`)
// feeds it.
//
// Example: the rows `KST_STARTUP_UPGRADE_HELD {reason: "installed-dependencies", sourceMode:
// "history"}` then `KST_TYPE_ERROR` give the notice with both rows and the button; a press with
// the open chat empty sends `HELD_START_REPAIR_MESSAGE` there, else in a new chat.

import { NEW_CHAT_DRAFT, type ChatDraftKey } from "@karst/chat/composer-store";
import type { HeldStartRowDetail } from "@karst/client-runtime/helm-document";

/** One hold row as the boot hold carries it. */
export type HeldStartRow = HeldStartRowDetail;

/** The notice lists at most this many rows, as the agent's held block does. */
export const HELD_START_ROWS_MAX = 8;

export const HELD_START_NOTICE = "The app is held: nothing is served until its source is repaired.";
export const HELD_START_REPAIR_LABEL = "Repair with agent";
/** The person's turn the button sends to the product agent. */
export const HELD_START_REPAIR_MESSAGE =
  "The app does not start: its saved source fails under the changed dependencies, type checker or project settings. Repair it with the Held start diagnostics in your project facts until an edit answers saved.";

export interface HeldStartNotice {
  readonly text: string;
  readonly rows: readonly HeldStartRow[];
  /** A history-sourced hold: the agent repairs it, so the button shows. */
  readonly repair: boolean;
}

/** The notice for the boot hold's rows, or null when no start hold stands (none, lifted, another hold). */
export function heldStartNotice(rows: readonly HeldStartRow[] | null): HeldStartNotice | null {
  const first = rows?.[0];
  if (rows === null || first?.code !== "KST_STARTUP_UPGRADE_HELD") return null;
  return Object.freeze({
    text: HELD_START_NOTICE,
    rows: Object.freeze(rows.slice(0, HELD_START_ROWS_MAX)),
    repair: first.repair?.params.sourceMode === "history",
  });
}

/**
 * The chat the button sends in (`[HUMAN]` 2026-11-27): the open one while it has no messages, else
 * a new one; a new chat shown is the open one. `wait` while the open chat's messages are not known.
 */
export function heldRepairChat(selected: {
  readonly conversationId: string | null;
  readonly loading: boolean;
  readonly messageCount: number;
}): { readonly kind: "open"; readonly conversationId: string } | { readonly kind: "new" } | "wait" {
  if (selected.conversationId === null) return { kind: "new" };
  if (selected.loading) return "wait";
  return selected.messageCount === 0
    ? { kind: "open", conversationId: selected.conversationId }
    : { kind: "new" };
}

/**
 * Whether the latched chat still exists for a press: it is selected or listed, or the conversation
 * list has not loaded yet (a chat it does not hold is not known to be gone).
 */
export function heldRepairChatExists(
  conversationId: string,
  facts: {
    readonly selected: string | null;
    readonly loaded: boolean;
    readonly rowIds: readonly string[];
  },
): boolean {
  return (
    facts.selected === conversationId || !facts.loaded || facts.rowIds.includes(conversationId)
  );
}

/**
 * What this hold's presses used (page memory while the hold stands, `held-start-notice.tsx`): a
 * new chat being created, or the chat the repair message went to.
 */
export interface HeldRepairLatch {
  value:
    | { readonly kind: "creating" }
    | { readonly kind: "sent"; readonly conversationId: string }
    | undefined;
}

/**
 * The button's press. A first press shows the target chat and asks its composer to send the
 * repair message in that chat's draft (`send`, the composer's `requestComposerSend`; `landed`
 * names the created chat of a new one, null when its create failed or the request was not taken).
 * While that chat is being created a later press does nothing; then, while it exists and has a turn
 * running or a send pending (`busy`), a press only shows it. Once its turn ended, a press while the
 * hold stands is a fresh one. The open chat's pending and shown sent messages (`unsent`) count as
 * messages. Answers whether it sent or showed the chat.
 */
export function startHeldRepair(
  binding: {
    view(): {
      readonly conversationId: string | null;
      readonly loading: boolean;
      readonly state: { readonly messages: readonly unknown[] };
    };
    select(conversationId: string | null): void;
    /** Whether the chat still exists (`heldRepairChatExists`). */
    exists(conversationId: string): boolean;
    /** Whether the chat has a turn running or a send pending. */
    busy(conversationId: string): boolean;
    /** The pending sends and shown sent bubbles of the chat's draft. */
    unsent(conversationId: string): number;
  },
  send: (key: ChatDraftKey, text: string, landed: (conversationId: string | null) => void) => void,
  latch: HeldRepairLatch,
): boolean {
  const view = binding.view();
  const used = latch.value;
  if (used?.kind === "creating") return false;
  if (used?.kind === "sent") {
    if (binding.exists(used.conversationId) && binding.busy(used.conversationId)) {
      if (view.conversationId !== used.conversationId) binding.select(used.conversationId);
      return true;
    }
    latch.value = undefined;
  }
  const target = heldRepairChat({
    conversationId: view.conversationId,
    loading: view.loading,
    messageCount:
      view.state.messages.length +
      (view.conversationId === null ? 0 : binding.unsent(view.conversationId)),
  });
  if (target === "wait") return false;
  if (target.kind === "open") {
    latch.value = { kind: "sent", conversationId: target.conversationId };
    send(target.conversationId, HELD_START_REPAIR_MESSAGE, () => undefined);
    return true;
  }
  if (view.conversationId !== null) binding.select(null);
  latch.value = { kind: "creating" };
  send(NEW_CHAT_DRAFT, HELD_START_REPAIR_MESSAGE, (conversationId) => {
    latch.value = conversationId === null ? undefined : { kind: "sent", conversationId };
  });
  return true;
}

// The panel's selected conversation. Selection is browser state: one value per page,
// remembered per tab in sessionStorage so a reload restores it, and per browser as the last
// selected conversation, which a tab with none remembered opens (`fallbackOpening`). Selecting sends
// no command; the panel subscribes the selected conversation on the page channel.

import { ownConversationIdV1, type HelmSessionRowV1 } from "@karst/chat/protocol";
import { HELM_STORAGE_KEYS, readStored, writeBrowserStored, writeStored } from "./storage";

export interface ConversationSelection {
  current(): string | null;
  /** Remembers `conversationId` for this tab and notifies listeners when it changed. */
  select(conversationId: string | null): void;
  /** Runs after every change. Returns the unsubscribe. */
  subscribe(listener: (conversationId: string | null) => void): () => void;
}

function validId(value: string | null): string | null {
  if (value === null) return null;
  try {
    return ownConversationIdV1(value);
  } catch {
    return null;
  }
}

/** A selection starting from `initial`, by default this tab's remembered conversation. */
export function createConversationSelection(
  initial: string | null = readStored(HELM_STORAGE_KEYS.selectedSession),
): ConversationSelection {
  let current = validId(initial);
  const listeners = new Set<(conversationId: string | null) => void>();
  return Object.freeze({
    current: () => current,
    select(conversationId: string | null): void {
      const next = conversationId === null ? null : ownConversationIdV1(conversationId);
      writeStored(HELM_STORAGE_KEYS.selectedSession, next);
      if (next !== null) writeBrowserStored(HELM_STORAGE_KEYS.lastChat, next);
      if (next === current) return;
      current = next;
      for (const listener of [...listeners]) {
        try {
          listener(next);
        } catch {
          // One subscriber cannot stop delivery to the others.
        }
      }
    },
    subscribe(listener: (conversationId: string | null) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}

/**
 * The chat a page with none selected and no replay opens: the conversation last selected in this
 * browser while it is listed, else the Helm chat last modified (never an application's or a
 * program's), else none, which shows an empty new chat.
 *
 * Example: the person used chat `c2`, closed the tab and opens the project in a new one. The tab
 * has no selection of its own, so it opens `c2`; had `c2` been deleted, the newest Helm chat.
 */
export function fallbackOpening(
  lastChat: string | null,
  rows: readonly Pick<HelmSessionRowV1, "id" | "created" | "modified" | "owner">[],
): { readonly select: string } | null {
  if (lastChat !== null && rows.some((row) => row.id === lastChat)) return { select: lastChat };
  let newest: (typeof rows)[number] | undefined;
  const time = (row: (typeof rows)[number]): string => row.modified ?? row.created ?? "";
  for (const row of rows)
    if (row.owner === undefined && (newest === undefined || time(row) > time(newest))) newest = row;
  return newest === undefined ? null : { select: newest.id };
}

/**
 * What a chat handoff (a conversation the application stopped showing) does to the selection: it
 * selects the handed-off chat when none is selected or the selected one has no messages, waits
 * while the selected one loads (its messages are not known yet), and keeps it otherwise.
 */
export function handoffAction(selected: {
  readonly conversationId: string | null;
  readonly loading: boolean;
  readonly messageCount: number;
}): "select" | "wait" | "keep" {
  if (selected.conversationId === null) return "select";
  if (selected.loading) return "wait";
  return selected.messageCount === 0 ? "select" : "keep";
}

/** Shared across bundles like the page channel, so the embedded and standalone panels and Settings agree. */
const PAGE_SELECTION = Symbol.for("karst.helm.page-selection.v1");

type PageSelectionHolder = { [PAGE_SELECTION]?: ConversationSelection };

export function helmPageSelection(): ConversationSelection {
  const holder = globalThis as PageSelectionHolder;
  return (holder[PAGE_SELECTION] ??= createConversationSelection());
}

/** Installs `selection` as the page selection (tests). `undefined` re-reads storage on next use. */
export function setHelmPageSelection(selection: ConversationSelection | undefined): void {
  const holder = globalThis as PageSelectionHolder;
  if (selection === undefined) delete holder[PAGE_SELECTION];
  else holder[PAGE_SELECTION] = selection;
}

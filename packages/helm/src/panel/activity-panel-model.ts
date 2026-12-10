// The activity panel's rules, with no DOM: what "Steps" does to the side panel's slot,
// when an open panel closes on its own, and which Escape closes it. `activity-panel.ts` runs them.

import { keyTaken, type KeyTakenEvent } from "./key-taken";
import type { SidePanelView } from "./side-panel-model";

export const ACTIVITY_PANEL_TITLE = "Steps";

/** A Helm overlay that is open: its own Escape comes first. */
export const OPEN_HELM_OVERLAY = "[data-helm-overlay]:not([data-closed])";

/**
 * What "Steps" does (`App.tsx:1508-1514`): nothing while the panel is open on that turn,
 * restore while it holds that turn as a strip, else open it.
 */
export function activityPanelAction(
  slot: { readonly view: SidePanelView; readonly owner: string | null },
  own: { readonly owner: string; readonly turn: string | null },
  key: string,
): "open" | "restore" | "none" {
  if (slot.owner !== own.owner || own.turn !== key) return "open";
  switch (slot.view) {
    case "open":
      return "none";
    case "collapsed":
      return "restore";
    case "closed":
      return "open";
  }
}

/** The conversation a panel was opened in. Message keys repeat across conversations. */
export interface ActivityPanelBasis {
  readonly conversationId: string | null;
  readonly contextToken: string | null;
}

/**
 * Whether the panel stays: the same conversation and context, with the Chat tab showing. The chat
 * panel body outlives a conversation switch, so no cleanup of its own closes it.
 */
export function activityPanelStays(
  opened: ActivityPanelBasis,
  now: ActivityPanelBasis & { readonly chatVisible: boolean },
): boolean {
  return (
    now.chatVisible &&
    now.conversationId === opened.conversationId &&
    now.contextToken === opened.contextToken
  );
}

/**
 * Whether a key press closes the panel (`App.tsx:1563-1572`): Escape, unless something already
 * took it (`keyTaken`: the composer's suggestions prevent its default) or a Helm overlay is open.
 */
export function activityPanelEscape(
  event: KeyTakenEvent & { readonly key: string },
  overlayOpen: boolean,
): boolean {
  return event.key === "Escape" && !keyTaken(event) && !overlayOpen;
}

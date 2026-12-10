// Panel memory. Per tab: panel layout, the selected conversation and the workspace's open tools
// live in `sessionStorage`; unsent text is the chat composer store's. Access and the opener-copy
// rule are chat's (`@karst/chat/tab-storage`). Per browser: the last selected conversation, Helm's mode and palette, the
// application's last look and the dock switch live in `localStorage`. The panel renders the same without storage.

import { createTabStorage, TAB_ID_STORAGE_KEY } from "@karst/chat/tab-storage";
import { HELM_LAYOUT_STORAGE_KEYS } from "@karst/client-runtime/helm-document";
import { HELM_LOOK_KEYS } from "@karst/catalog/helm-look";

export const HELM_STORAGE_KEYS = Object.freeze({
  selectedSession: "karst.helm.selected-session.v1",
  /** The conversation last selected in this browser (`selection.ts`), a new tab's first look. */
  lastChat: "karst.helm.last-chat.v1",
  tabId: TAB_ID_STORAGE_KEY,
  ...HELM_LAYOUT_STORAGE_KEYS,
  /** The side panel's width (`side-panel.tsx`). */
  sideWidth: "karst.helm.side-width",
  /** The side panel's width while it shows the graph, which starts at the widest. */
  sideWideWidth: "karst.helm.side-wide-width",
  /** The side panel's width while it shows the dock's standalone content, from the viewport's edge. */
  sideStandaloneWidth: "karst.helm.side-standalone-width",
  /** The graph or file the Structure tab holds in the side panel (`projection-graph-placement.ts`). */
  projectionSide: "karst.helm.projection-side.v1",
  /** Helm's mode, palette and the application's last look (`@karst/catalog/helm-look`), per browser. */
  ...HELM_LOOK_KEYS,
  /** Settings' "Dock enabled" (`dock-model.ts`), per browser: "false" turns it off. */
  dock: "karst.helm.dock",
  /** Settings' "Dock centered when empty" (`readDockCentring`), per browser: "false" turns it off. */
  dockCentring: "karst.helm.dock.centring",
  /** Settings' "Dock chat" (`readDockHorizontal`), per browser: turns as columns unless "vertical" (Standard). */
  dockChatLayout: "karst.helm.dock.chat-layout",
  /** The page was empty at its last check (`readDockEmptyPage`), per browser: the next load's guess. */
  dockEmptyPage: "karst.helm.dock.empty-page",
  /** The dock's state (`readDockState`): expanded, collapsed or minimized, per tab. */
  dockState: "karst.helm.dock.state",
  /** The waiting question R6 last expanded the card for (`dockAutoExpand`), per tab. */
  dockSeen: "karst.helm.dock.seen",
  /** The dock's front tab (`readDockTab`), per tab. */
  dockTab: "karst.helm.dock.tab",
  /** Quick settings' sub-tab (`readDockSettingsSection`), per tab. */
  dockSettingsSection: "karst.helm.dock.settings-section",
  /** The workspace's open tools. */
  workspace: "karst.helm.workspace.v1",
  /** The Structure inspector's unsettled gesture (`structure-gesture.ts`). */
  structureGesture: "karst.helm.structure-gesture.v1",
} as const);

// This tab's own values: an opener-created tab does not inherit them. Layout may.
const storage = createTabStorage([
  HELM_STORAGE_KEYS.selectedSession,
  HELM_STORAGE_KEYS.workspace,
  HELM_STORAGE_KEYS.structureGesture,
  HELM_STORAGE_KEYS.projectionSide,
]);

export function readStored(key: string): string | null {
  return storage.read(key);
}

export function writeStored(key: string, value: string | null): void {
  storage.write(key, value);
}

/** A value this browser keeps for every tab (`localStorage`); null when storage is unavailable. */
export function readBrowserStored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Refused (quota, privacy mode, a blocked origin): the value lasts until the page reloads. */
export function writeBrowserStored(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // The panel renders the same without storage.
  }
}

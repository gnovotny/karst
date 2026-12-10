// The attributes a chat part puts on an overlay it portals to the body (`ChatController.overlayMarks`:
// Helm's `data-helm-overlay`, which scopes Helm's base styles and theme to the overlay). A context
// rather than `useChat`, since Helm's side panel renders rows outside the chat's provider: the
// transcript passes it on with the rest of a turn's context.

import { createContext } from "solid-js";

export type OverlayMarks = Readonly<Record<string, string>>;

/** Null: no marks (an application's chat, or a part outside any chat). */
export const OverlayMarksContext = createContext<OverlayMarks | null>(null);

// What a view offers on a finished turn's card for the project revision the turn saved. Where a
// view provides `TurnRevisionActionsContext` (Helm's Deploy), the card's footer shows its controls
// and the line under them; without it the card shows neither.

import type { JSX } from "@solidjs/web";
import { createContext, type Accessor } from "solid-js";

export interface TurnRevisionActions {
  /** The footer's controls for `revision`, before "Steps"; the view renders nothing to show none. */
  controls(revision: Accessor<string>): JSX.Element;
  /** A line under the footer for `revision`, such as a running action's stage. */
  status(revision: Accessor<string>): JSX.Element;
}

/** Read by a turn's card; null (the default) offers nothing. */
export const TurnRevisionActionsContext = createContext<TurnRevisionActions | null>(null);

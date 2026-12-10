// Actions under a user message in the transcript. Where a view provides `UserMessageActionsContext`
// (Helm: rewind and fork at that message), the bubble renders them; without it the bubble has none.
// They render right under the bubble's bottom edge, right-aligned, with no gap: the view lays them
// out, and they take no height unless the view gives them some.

import type { JSX } from "@solidjs/web";
import { createContext } from "solid-js";

import type { HelmUserMessage } from "./state";

/** A long message's fold, where its host cuts it short: all of it shows (`open`) or its first lines. */
export interface UserMessageFold {
  readonly open: boolean;
  readonly toggle: () => void;
}

/**
 * Renders the actions of one user message; the view decides which apply. `fold`, from a host that
 * cuts a long message short (Helm's dock columns), is the first of them while it returns one.
 */
export type UserMessageActions = (
  message: () => HelmUserMessage,
  fold?: () => UserMessageFold | null,
) => JSX.Element;

export const UserMessageActionsContext = createContext<UserMessageActions | null>(null);

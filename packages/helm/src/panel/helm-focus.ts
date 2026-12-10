// Focus that moves after a change renders: to a control that replaces the one that held it, or
// back to what opened something that went with the focus.

import { onCleanup } from "solid-js";

export type FocusTarget = () => HTMLElement | null | undefined;

/** Focus `next()` once the change under way has rendered. */
export const focusSoon = (next: FocusTarget): void => {
  setTimeout(() => next()?.focus(), 0);
};

/**
 * Call in a component that may hold the focus when it goes (a bar's Done, an alert's answer): once
 * it has gone and taken the focus with it, the focus moves to `next()`, after the change has rendered.
 */
export function returnFocus(next: FocusTarget): void {
  onCleanup(() =>
    focusSoon(() => {
      const now = document.activeElement;
      return now === null || now === document.body ? next() : null;
    }),
  );
}

/** The first element under `root` any of `selectors` finds, in their order; else `root` itself. */
export const focusTarget =
  (root: string, ...selectors: readonly string[]): FocusTarget =>
  () => {
    const scope = document.querySelector<HTMLElement>(root);
    for (const selector of selectors) {
      const found = scope?.querySelector<HTMLElement>(selector);
      if (found) return found;
    }
    return scope;
  };

/** Whether focus that arrives late may move: nothing holds it, or something under `root` does. */
export const focusIsIn = (root: string): boolean => {
  const now = document.activeElement;
  return now === null || now === document.body || now.closest(root) !== null;
};

import type { JSX } from "@solidjs/web";
import { onSettled } from "solid-js";

/** The entry class: `--animate-list-in` (theme.css), off under reduced motion. */
const LIST_ENTRY_CLASS = "animate-list-in motion-reduce:animate-none";
/** The entry for rows in a scrolling frame, where a rise would overflow it: the fade alone. */
const LIST_FADE_CLASS = "animate-list-fade motion-reduce:animate-none";

/**
 * List entry motion (ruling Q10): on a list's first render its items fade in and rise 4 px over
 * 160 ms, 30 ms apart in the order they are created, the delay capped at the sixth. Items that
 * mount later (a refetch, another page) appear at once, and a keyed sort moves nodes without
 * remounting them, so nothing replays. Call once per list, and the result once per item as it is
 * created: it gives the item's style, or undefined when the item does not enter.
 */
function createListEntry(): () => JSX.CSSProperties | undefined {
  let first = true;
  let created = 0;
  onSettled(() => {
    first = false;
  });
  return () => (first ? { "--list-index": String(Math.min(created++, 5)) } : undefined);
}

export { createListEntry, LIST_ENTRY_CLASS, LIST_FADE_CLASS };

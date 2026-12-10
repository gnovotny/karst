import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { cn } from "../lib/utils";

type EmptyStateProps = {
  /** The message, such as "No tasks yet." or "No matches." */
  readonly title: string;
  /** A muted line under the title. */
  readonly description?: string;
  /** A control under the text, such as a Create button or "Clear filters". */
  readonly action?: JSX.Element;
  readonly class?: string;
};

// Centred, padded, a medium title over a muted description of at most 320 px, then the action.
/** The centred message of an empty list, table, timeline or record view, with an optional action. */
const EmptyState = (props: EmptyStateProps): JSX.Element => (
  <div
    data-slot="empty-state"
    class={cn("flex flex-col items-center gap-2 px-4 py-8 text-center", props.class)}
  >
    <p class="text-sm font-medium">{props.title}</p>
    <Show when={props.description}>
      <p class="max-w-80 text-sm text-muted-foreground">{props.description}</p>
    </Show>
    <Show when={props.action}>
      <div class="mt-1 flex flex-wrap justify-center gap-2">{props.action}</div>
    </Show>
  </div>
);

export { EmptyState };
export type { EmptyStateProps };

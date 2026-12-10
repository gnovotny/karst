// A mode the view is in, as a bar over it: History's historical view, and the Structure inspector's
// agent lock, definition modes and Move to: an icon, the mode as a label, muted meta, a separator
// and a lock note, and the actions at the end. It sits in flow, not floating on a canvas, so it has
// no glass or blur; `inset` draws it as a card inside a pane instead of a bar across the tab.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { children, Show } from "solid-js";

import { type FocusTarget, returnFocus } from "./helm-focus";
import { HelmIcon, type HelmIconName } from "./helm-icons";
import { hasContent } from "./settings-layout";

export function ModeBar(props: {
  readonly label: string;
  readonly icon: HelmIconName;
  readonly title: JSX.Element;
  readonly meta?: JSX.Element;
  /** After a separator, with a lock: what the mode holds back. */
  readonly note?: string;
  readonly inset?: boolean;
  readonly role?: "status";
  readonly marks?: Readonly<Record<string, string>>;
  /** Where the focus goes when the bar ends with it (its Done or Cancel pressed). */
  readonly back?: FocusTarget;
  readonly children?: JSX.Element;
}): JSX.Element {
  const meta = children(() => props.meta);
  if (props.back !== undefined) returnFocus(props.back);
  return (
    <section
      aria-label={props.label}
      role={props.role}
      {...props.marks}
      class={[
        "flex shrink-0 flex-wrap items-center gap-1.5 text-sm tabular-nums",
        props.inset
          ? "min-h-10 rounded-lg border border-border bg-card px-3 py-1.5"
          : "min-h-12 border-b border-sidebar-border px-4 py-2",
      ]}
    >
      <HelmIcon name={props.icon} class="size-4 shrink-0 text-muted-foreground" />
      <span class="flex min-w-0 flex-[1_1_12rem] flex-wrap items-center gap-x-1.5">
        <span class="min-w-0 break-words font-medium">{props.title}</span>
        <Show when={hasContent(meta.toArray())}>
          <span class="min-w-0 break-words text-muted-foreground">{meta()}</span>
        </Show>
        <Show when={props.note}>
          {(note) => (
            <>
              <span aria-hidden="true" class="mx-1 h-4 w-px bg-border" />
              <span class="inline-flex items-center gap-1 text-muted-foreground">
                <HelmIcon name="lock" class="size-3.5" />
                {note()}
              </span>
            </>
          )}
        </Show>
      </span>
      <span class="ms-auto flex items-center gap-1.5">{props.children}</span>
    </section>
  );
}

// Settings' diagnostic text: the message first, then its
// code small, muted and selectable, so a person can paste it to the agent; and `NoteText`, a
// `SettingsNote` (`settings-note.ts`): its text, then its diagnostics; and `DisabledReason`, a
// disabled control's note in a hover card, each diagnostic's code first in a badge.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { Badge, HoverCard, HoverCardContent, HoverCardTrigger } from "@karst/catalog";
import { createSignal, For, Show } from "solid-js";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import type { DiagnosticLike, SettingsNote } from "./settings-note";

/** One diagnostic per line: message, then the muted code. */
export function DiagnosticText(props: {
  readonly diagnostics: readonly DiagnosticLike[];
}): JSX.Element {
  return (
    <For each={props.diagnostics}>
      {(item) => (
        <span class="block break-words" data-diagnostic-code={item.code}>
          {item.message}{" "}
          <code class="select-all font-mono text-[11px] text-muted-foreground">{item.code}</code>
        </span>
      )}
    </For>
  );
}

/** A `SettingsNote`: its text, then its diagnostics. */
export function NoteText(props: { readonly note: SettingsNote }): JSX.Element {
  return (
    <>
      <Show when={props.note.text !== ""}>
        <span class="block break-words">{props.note.text}</span>
      </Show>
      <DiagnosticText diagnostics={props.note.diagnostics} />
    </>
  );
}

/**
 * A control that cannot run, and why: while `note` is set the pointer shows not-allowed over it and
 * hovering it opens a card with the note's text, then each diagnostic's code in a badge (selectable,
 * so it can be pasted to the agent), then its message. A disabled button takes no pointer events,
 * so the wrapper is what the pointer meets. Screen readers get the note as hidden text.
 */
export function DisabledReason(props: {
  readonly note: SettingsNote | null;
  readonly children: JSX.Element;
  /** The wrapper's mark, for the row's own selectors. */
  readonly mark?: string;
}): JSX.Element {
  const [open, setOpen] = createSignal(false);
  return (
    <HoverCard
      open={open() && props.note !== null}
      onOpenChange={setOpen}
      openDelay={150}
      closeDelay={150}
      placement="bottom-end"
    >
      <HoverCardTrigger
        as="div"
        data-disabled-reason={props.mark}
        class={props.note === null ? "flex" : "flex cursor-not-allowed"}
      >
        {props.children}
        <Show when={props.note}>
          {(note) => (
            <span class="sr-only">
              <NoteText note={note()} />
            </span>
          )}
        </Show>
      </HoverCardTrigger>
      <HoverCardContent {...HELM_OVERLAY_MARKS} class="grid w-80 gap-2 p-3 text-xs">
        <Show when={props.note}>
          {(note) => (
            <>
              <Show when={note().text !== ""}>
                <p class="break-words">{note().text}</p>
              </Show>
              <For each={note().diagnostics}>
                {(item) => (
                  <p class="grid justify-items-start gap-1" data-diagnostic-code={item.code}>
                    <Badge color="amber" class="select-all font-mono text-[11px]">
                      {item.code}
                    </Badge>
                    <span class="min-w-0 break-words">{item.message}</span>
                  </p>
                )}
              </For>
            </>
          )}
        </Show>
      </HoverCardContent>
    </HoverCard>
  );
}

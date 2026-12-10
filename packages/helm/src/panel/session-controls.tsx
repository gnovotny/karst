import type { JSX } from "@solidjs/web";
import { PopoverTrigger } from "@karst/catalog";
import { For, Show } from "solid-js";

import { PICKER_TRIGGER_CLASS, PickerTriggerIcon } from "@karst/chat/model-picker";
import { ConversationPickerPopover, type ConversationPicker } from "./conversation-picker";
import { VersionsMenu } from "./conversation-versions-view";
import { HistorySteps } from "./history-steps";
import { studioStripPaths } from "./dock-outline";
import { SectionSheet } from "./section-sheet";
import { setAsideText, type ConversationRows } from "./conversation-rows";
import type { HelmBinding } from "./use-helm";

/** What the picker, rename and the Versions menu need of the binding. */
export type SessionControlsBinding = Pick<
  HelmBinding,
  "state" | "stateFields" | "view" | "viewFields" | "conversationId" | "select" | "command" | "fork"
>;

export function SessionControls(props: {
  readonly binding: SessionControlsBinding;
  readonly rows: ConversationRows;
  /** The panel's one picker model, which the dock's horn shares (`createConversationPicker`). */
  readonly picker: ConversationPicker;
}): JSX.Element {
  const picker = props.picker;
  const selected = props.binding.conversationId;

  return (
    <section
      data-helm-sessions=""
      // As tall as Structure's strip. Its sheet is behind the log, whose top edge ends in the
      // footer's top-right curve; it stacks over the log for the corner beside that curve.
      class="relative z-10 p-3 text-xs"
    >
      <SectionSheet paths={studioStripPaths} />
      <div class="flex items-center gap-2">
        <ConversationPickerPopover
          picker={picker}
          placement="bottom-start"
          newChat
          trigger={
            <PopoverTrigger
              type="button"
              class={`${PICKER_TRIGGER_CLASS} flex-1`}
              data-helm-action="sessions"
              data-helm-active-conversation={selected() ?? ""}
              disabled={!picker.canSelect()}
              aria-label={`${picker.title()}, change conversation`}
              title={picker.title()}
            >
              <span data-helm-selected-conversation="" class="min-w-0 truncate">
                {picker.title()}
              </span>
              <PickerTriggerIcon />
            </PopoverTrigger>
          }
        />
        <VersionsMenu binding={props.binding} controls={picker.controls} />
        <HistorySteps />
      </div>
      <Show when={props.rows.setAside()}>
        {(aside) => (
          <div data-helm-sessions-set-aside="" role="status" class="mt-1 text-muted-foreground">
            <For each={aside()}>
              {(row) => (
                <div data-helm-set-aside-row="">
                  <p class="break-words">{setAsideText(row)}</p>
                  <details>
                    <summary class="cursor-pointer">Details</summary>
                    <p class="break-words">{row.reason}</p>
                  </details>
                </div>
              )}
            </For>
          </div>
        )}
      </Show>
      <Show when={props.rows.failure()}>
        {(value) => (
          <p role="alert" data-helm-session-error="" class="mt-1 text-destructive">
            {value()}
          </p>
        )}
      </Show>
      <Show when={picker.pending()}>
        {(value) => (
          <p role="status" data-helm-session-pending="" class="mt-1">
            {value()} pending…
          </p>
        )}
      </Show>
    </section>
  );
}

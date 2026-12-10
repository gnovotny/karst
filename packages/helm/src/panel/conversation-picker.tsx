// The chat picker: a popover with a search field over the project's chats, each row selecting its
// chat in this tab's view, the selected row offering Rename and Delete in place. Studio's chat tab
// opens it from its title (`session-controls.tsx`), the dock's expanded composer from its horn,
// where the search row also holds New. Both share the panel's one binding, so a pick in either
// moves the other.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import type { JSX } from "@solidjs/web";
import {
  Button,
  IconButton,
  Popover,
  PopoverContent,
  TextField,
  TextFieldInput,
} from "@karst/catalog";
import { createEffect, createSignal, For, Match, Show, Switch, type Accessor } from "solid-js";

import { PICKER_SEARCH_CLASS } from "@karst/chat/model-picker";
import { launchStore } from "@karst/chat/launch-store";
import type { HelmSessionRowV1 } from "@karst/chat/protocol";
import type { HelmCommandFailure } from "@karst/chat/binding";
import { Plus } from "@karst/catalog/icons";
import {
  conversationControls,
  deleteBlock,
  selectedRow,
  transitionBlock,
  type ConversationControls,
} from "./conversation-controls";
import {
  failureText as failureMessage,
  rowDetail,
  rowLabel as label,
  selectedLabel,
  type ConversationRows,
} from "./conversation-rows";
import { HelmIcon } from "./helm-icons";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { createPickerKeys } from "./menu-search";
import type { HelmBinding } from "./use-helm";

function failureText(
  result: { readonly ok: true } | { readonly ok: false; readonly failure: HelmCommandFailure },
): string | null {
  return result.ok ? null : failureMessage(result.failure);
}

/** What the picker needs of the binding. */
export type ConversationPickerBinding = Pick<
  HelmBinding,
  "state" | "stateFields" | "view" | "viewFields" | "conversationId" | "select" | "command"
>;

/**
 * The panel's one picker model, which Studio's bar and the dock's horn share, so a rename or delete
 * started in either blocks a pick or New in both. Each popover keeps its own open state, search and
 * edit form, which end with it.
 */
export interface ConversationPicker {
  readonly binding: ConversationPickerBinding;
  readonly rows: ConversationRows;
  /** The rename or delete in flight, by name; null when none is. */
  readonly pending: Accessor<string | null>;
  /** Whether a chat may be picked or started now: no rename or delete is in flight. */
  readonly canSelect: () => boolean;
  /** The selected row's policy: Rename, Delete, Fork and branch navigation. */
  readonly controls: () => ConversationControls;
  /** The selected chat's title. */
  readonly title: () => string;
  /** Selects `conversationId`, or a new chat for null, when `canSelect`. */
  select(conversationId: string | null): void;
  /** Renames the selected chat: its failure, null when it was renamed, undefined when not sent. */
  rename(name: string): Promise<string | null | undefined>;
  /** Deletes the selected chat: its failure, null when it was deleted, undefined when not sent. */
  remove(): Promise<string | null | undefined>;
}

export function createConversationPicker(
  binding: ConversationPickerBinding,
  rows: ConversationRows,
): ConversationPicker {
  const [pending, setPending] = createSignal<string | null>(null);
  // Field by field: a streamed delta re-runs nothing here.
  const state = () => binding.stateFields;
  const selected = binding.conversationId;
  // Selecting another conversation only changes this tab's view. The old child may keep streaming
  // or waiting for an extension answer, so selection does not require its context to be idle.
  const canSelect = (): boolean => pending() === null;
  return {
    binding,
    rows,
    pending,
    canSelect,
    controls: () => conversationControls(selectedRow(rows.sessions(), selected())),
    title: () =>
      selectedLabel(
        selected(),
        rows.sessions(),
        state().session?.name,
        binding.viewFields.loading || rows.loading(),
      ),
    select: (conversationId) => {
      if (!canSelect()) return;
      binding.select(conversationId);
    },
    rename: async (name) => {
      const next = name.trim();
      if (next === "" || pending() !== null || transitionBlock(state()) !== "") return undefined;
      setPending("Rename conversation");
      const result = await binding.command({ type: "set_session_name", name: next });
      setPending(null);
      return failureText(result);
    },
    // The service tells every tab showing the chat it is gone, and each moves to a new chat.
    remove: async () => {
      if (pending() !== null || deleteBlock(state()) !== "") return undefined;
      setPending("Delete conversation");
      const result = await binding.command({ type: "delete_conversation" });
      setPending(null);
      if (result.ok) void rows.refresh();
      return failureText(result);
    },
  };
}

/**
 * The picker's popover around `trigger` (a `PopoverTrigger`). `newChat` puts New on the search row:
 * it starts a new chat and closes the popover. `onPicked` runs as a pick or New closes it, before
 * the content's `onCloseAutoFocus`, so a host can move the focus elsewhere than the trigger.
 */
export function ConversationPickerPopover(props: {
  readonly picker: ConversationPicker;
  readonly placement: "bottom-start" | "top-start";
  readonly trigger: JSX.Element;
  readonly newChat?: boolean;
  readonly onPicked?: () => void;
  readonly onCloseAutoFocus?: (event: Event) => void;
  /** After the popover opened or closed. */
  readonly onOpenChange?: (open: boolean) => void;
}): JSX.Element {
  const picker = props.picker;
  const { sessions, loading } = picker.rows;
  // Field by field: a streamed delta re-runs no trigger or tooltip here.
  const state = () => picker.binding.stateFields;
  const selected = picker.binding.conversationId;
  const [open, setOpenSignal] = createSignal(false);
  const [search, setSearch] = createSignal("");
  const [name, setName] = createSignal("");
  // Why this popover's last rename or delete failed; null when it did not.
  const [failure, setFailure] = createSignal<string | null>(null);
  // The selected row shows its rename form or its delete confirmation in place of itself.
  const [editing, setEditingSignal] = createSignal<"rename" | "delete" | null>(null);
  let previousSessionId: string | null | undefined;
  createEffect(
    () => selected(),
    (id) => {
      if (previousSessionId !== undefined && previousSessionId !== id) setName("");
      previousSessionId = id;
    },
  );
  const setEditing = (next: "rename" | "delete" | null): void => {
    setFailure(null);
    setEditingSignal(next);
  };
  const setOpen = (next: boolean): void => {
    setOpenSignal(next);
    setSearch("");
    setEditing(null);
    if (next) void picker.rows.refresh();
    props.onOpenChange?.(next);
  };
  const startEditing = (mode: "rename" | "delete", row: HelmSessionRowV1): void => {
    if ((mode === "rename" ? transitionBlock : deleteBlock)(state()) !== "") return;
    if (mode === "rename") setName(label(row));
    setEditing(mode);
  };
  const rename = async (): Promise<void> => {
    setFailure(null);
    const result = await picker.rename(name());
    if (result === undefined) return;
    setFailure(result);
    if (result === null) setEditingSignal(null);
  };
  const remove = async (): Promise<void> => {
    setFailure(null);
    const result = await picker.remove();
    if (result === undefined) return;
    setFailure(result);
    if (result === null) setEditingSignal(null);
  };
  // Typing always searches; ArrowDown goes to the rows, Enter with a query opens the first match.
  const menu = createPickerKeys({
    row: "[data-helm-session]:not(:disabled)",
    enter: () => search().trim() !== "",
  });
  // The launch reply this tab last read names the options as the composer's picker does.
  const instructionSets = () => launchStore().last()?.instructionSets;
  const matches = (): readonly HelmSessionRowV1[] => {
    const query = search().trim().toLowerCase();
    return query === ""
      ? sessions()
      : sessions().filter((row) =>
          `${label(row)} ${row.preview} ${rowDetail(row, null, instructionSets())}`
            .toLowerCase()
            .includes(query),
        );
  };
  // A conversation in the project index opens before its Pi first ran; only a terminal's claim blocks it.
  const unavailable = (row: HelmSessionRowV1): boolean => row.inUse === true && !row.active;
  const pick = (conversationId: string | null): void => {
    props.onPicked?.();
    setOpen(false);
    picker.select(conversationId);
  };

  return (
    <Popover placement={props.placement} open={open()} onOpenChange={setOpen}>
      {props.trigger}
      {/* As wide as the trigger, at least 20rem. */}
      <PopoverContent
        data-helm-overlay=""
        data-helm-conversation-picker=""
        aria-label="Conversations"
        class="w-[max(20rem,var(--kb-popper-anchor-width))] max-w-[calc(100vw-1rem)] overflow-hidden p-0 text-xs"
        onOpenAutoFocus={menu.onOpenAutoFocus}
        onCloseAutoFocus={props.onCloseAutoFocus}
        onFocusIn={menu.onFocusIn}
      >
        <div class="flex items-center gap-1.5 p-1.5 pb-1">
          <TextField value={search()} onChange={setSearch} class="min-w-0 flex-1">
            <TextFieldInput
              ref={menu.fieldRef}
              aria-label="Search conversations"
              placeholder="Search chats…"
              class={PICKER_SEARCH_CLASS}
              type="search"
              onKeyDown={menu.onFieldKeyDown}
            />
          </TextField>
          <Show when={props.newChat === true}>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              class="h-8 shrink-0 rounded-lg"
              data-helm-action="new-session"
              disabled={!picker.canSelect()}
              onClick={() => pick(null)}
            >
              <Plus class="size-4" />
              New
            </Button>
          </Show>
        </div>
        <Show when={loading()}>
          <p role="status" class="px-3 py-1 text-muted-foreground">
            Loading chats…
          </p>
        </Show>
        <div
          ref={menu.listRef}
          data-helm-conversations=""
          class="max-h-72 space-y-0.5 overflow-y-auto p-1.5"
        >
          <For each={matches()}>
            {(row) => (
              <Switch
                fallback={
                  <div class="relative">
                    <Button
                      type="button"
                      variant={selected() === row.id ? "secondary" : "ghost"}
                      size="sm"
                      class="h-auto w-full justify-start whitespace-normal rounded-lg px-2 py-1.5 text-left font-normal text-foreground data-[actions]:pr-15"
                      data-actions={
                        selected() === row.id &&
                        (picker.controls().rename || picker.controls().remove)
                          ? ""
                          : undefined
                      }
                      disabled={unavailable(row)}
                      data-helm-session={row.id}
                      aria-pressed={String(selected() === row.id) as "true" | "false"}
                      onClick={() => pick(row.id)}
                    >
                      <span class="min-w-0 break-words">
                        <span class="line-clamp-2 block">{label(row)}</span>
                        <Show when={rowDetail(row, selected(), instructionSets())}>
                          {(detail) => (
                            <span class="line-clamp-2 block text-xs font-normal text-muted-foreground">
                              {detail()}
                            </span>
                          )}
                        </Show>
                      </span>
                    </Button>
                    <Show when={selected() === row.id}>
                      <div class="absolute top-1.5 right-1.5 flex gap-0.5">
                        <Show when={picker.controls().rename}>
                          <IconButton
                            variant="ghost"
                            size="icon-xs"
                            label="Rename chat"
                            tooltip={transitionBlock(state()) || "Rename chat"}
                            tooltipMarks={HELM_OVERLAY_MARKS}
                            aria-disabled={transitionBlock(state()) === "" ? undefined : "true"}
                            class="text-muted-foreground aria-disabled:opacity-60"
                            data-helm-action="rename-session"
                            onClick={() => startEditing("rename", row)}
                          >
                            <HelmIcon name="pencil" class="size-3.5" />
                          </IconButton>
                        </Show>
                        <Show when={picker.controls().remove}>
                          <IconButton
                            variant="ghost"
                            size="icon-xs"
                            label="Delete chat"
                            tooltip={deleteBlock(state()) || "Delete chat"}
                            tooltipMarks={HELM_OVERLAY_MARKS}
                            aria-disabled={deleteBlock(state()) === "" ? undefined : "true"}
                            class="text-muted-foreground hover:text-destructive aria-disabled:opacity-60"
                            data-helm-action="delete-session"
                            onClick={() => startEditing("delete", row)}
                          >
                            <HelmIcon name="trash" class="size-3.5" />
                          </IconButton>
                        </Show>
                      </div>
                    </Show>
                  </div>
                }
              >
                <Match when={editing() === "delete" && selected() === row.id}>
                  <div
                    data-helm-delete-session={row.id}
                    class="space-y-1 rounded-lg bg-secondary px-2 py-1.5"
                  >
                    <div class="flex items-center gap-1.5">
                      <span class="min-w-0 flex-1 truncate">Delete "{label(row)}"?</span>
                      <Button
                        type="button"
                        size="xs"
                        variant="destructive"
                        loading={picker.pending() === "Delete conversation"}
                        data-helm-action="confirm-delete-session"
                        onClick={() => void remove()}
                      >
                        Delete
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={picker.pending() !== null}
                        onClick={() => setEditing(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                    <EditFailure failure={failure} />
                  </div>
                </Match>
                <Match when={editing() === "rename" && selected() === row.id}>
                  <form
                    class="space-y-1"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void rename();
                    }}
                  >
                    <div class="flex items-center gap-1.5">
                      <TextField value={name()} onChange={setName} class="min-w-0 flex-1">
                        <TextFieldInput
                          ref={(element: HTMLInputElement) =>
                            queueMicrotask(() => {
                              element.focus();
                              element.select();
                            })
                          }
                          aria-label="Chat name"
                          class="h-8"
                        />
                      </TextField>
                      <Button
                        type="submit"
                        size="sm"
                        loading={picker.pending() === "Rename conversation"}
                        disabled={name().trim() === "" || picker.pending() !== null}
                      >
                        Save
                      </Button>
                    </div>
                    <EditFailure failure={failure} />
                  </form>
                </Match>
              </Switch>
            )}
          </For>
          <Show when={!loading() && matches().length === 0}>
            <p class="px-1.5 py-2 text-muted-foreground">
              {search().trim() ? "No matching chats" : "No chats yet"}
            </p>
          </Show>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The last rename's or delete's failure, under its form. */
function EditFailure(props: { readonly failure: Accessor<string | null> }): JSX.Element {
  return (
    <Show when={props.failure()}>
      {(value) => (
        <p role="alert" data-helm-session-error="" class="text-destructive">
          {value()}
        </p>
      )}
    </Show>
  );
}

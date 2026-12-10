// The popover at a picked element (`picks-model.ts` `chosen`): Attach, or Comment, which turns it
// into a small composer whose text follows the element's chip on the draft's last line. For an
// element the draft already holds it offers Remove instead of both. Edit stands beside them where
// the chat can edit the page (`ChatController.editElement`, Helm's).
//
// It stands over the application, so the application must not react to it: an open dialog or menu
// there would close, or take the focus back, on a press or focus outside it. Its pointer and focus
// events therefore stop at the window, before any document listener. Buttons press on `click`,
// which passes. The focus stays where it was until Comment, and returns there afterwards, so a
// person typing in the composer keeps typing. Escape closes the popover before it stops selecting.
//
// Example: pick the page's heading, Comment, "make this shorter", Enter: the draft ends in a line
// `[1 heading] make this shorter`.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import { Portal, type JSX } from "@solidjs/web";
import { Button, TextField, TextFieldTextArea } from "@karst/catalog";
import { MessageSquare, Paperclip, Pencil, X } from "@karst/catalog/icons";
import { createEffect, createSignal, Show, untrack } from "solid-js";

import { useChat } from "./chat-controller";
import { draftTextOf, placeCaret, selectionOffsets } from "./composer-dom";
import { compositionEnter, forInputMethod } from "./composer-editor";
import { HELM_AREAS } from "./page-highlight";
import type { ChosenElement } from "./picks-model";

/** The gap between the element, the viewport's edge and the popover, in CSS pixels. */
const GAP = 6;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * Where a popover of `size` goes at `anchor`: below it, above it when it does not fit there or
 * would cover one of `avoid` (Helm's regions), always inside `view`.
 */
export function popoverPlace(
  anchor: Box,
  size: { readonly width: number; readonly height: number },
  view: { readonly width: number; readonly height: number },
  avoid: readonly Box[],
): { readonly left: number; readonly top: number } {
  const within = (value: number, most: number): number =>
    Math.max(GAP, Math.min(value, most - GAP));
  const left = within(anchor.left, view.width - size.width);
  const below = anchor.bottom + GAP;
  const above = anchor.top - GAP - size.height;
  const clear = (top: number): boolean =>
    top >= GAP &&
    top + size.height <= view.height - GAP &&
    !avoid.some(
      (area) =>
        area.left < left + size.width &&
        left < area.right &&
        area.top < top + size.height &&
        top < area.bottom,
    );
  return {
    left,
    top: within(clear(below) || !clear(above) ? below : above, view.height - size.height),
  };
}

/** Whether `at` is still a point of `node` inside `root`. */
const held = (root: Element, node: Node, at: number): boolean =>
  root.contains(node) && at <= (node.nodeValue ?? node.childNodes).length;

/** The popover of the chat's chosen element, portaled to the body; nothing while none is chosen. */
export function PickPopover(): JSX.Element {
  const { picks } = useChat("ChatPicks");
  return (
    <Show when={picks.chosen()} keyed>
      {(chosen) => (
        <Portal>
          <ChosenPopover chosen={chosen} />
        </Portal>
      )}
    </Show>
  );
}

function ChosenPopover(props: { readonly chosen: ChosenElement }): JSX.Element {
  const { controller, picks } = useChat("ChatPicks");
  const chosen = untrack(() => props.chosen);
  const [comment, setComment] = createSignal<string | null>(null, { ownedWrite: true });
  const [root, setRoot] = createSignal<HTMLDivElement | undefined>(undefined, {
    ownedWrite: true,
  });
  // What held the focus before the comment took it, and the selection there: focusing an editable
  // region alone puts its caret at the start.
  let before: Element | null = null;
  let range: readonly [Node, number, Node, number] | null = null;
  // The composer's caret as a text offset: its draft may be drawn anew meanwhile.
  let offset: number | undefined;

  /** Runs what closes the popover; `false` from it means it stays open. */
  const close = (act: () => boolean | void): void => {
    if (act() === false) return;
    if (!(before instanceof HTMLElement) || !before.isConnected) return;
    before.focus({ preventScroll: true });
    if (offset !== undefined) placeCaret(before, Math.min(offset, draftTextOf(before).length));
    else if (range !== null && held(before, range[0], range[1]) && held(before, range[2], range[3]))
      document.getSelection()?.setBaseAndExtent(...range);
  };
  const write = (text: string): void => {
    setComment(text);
    picks.holdChosen(text);
  };
  const startComment = (): void => {
    before = document.activeElement;
    if (before instanceof HTMLElement && before.hasAttribute("data-conversation-input"))
      offset = selectionOffsets(before)?.focus;
    const selection = document.getSelection();
    range =
      selection?.anchorNode && selection.focusNode
        ? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset]
        : null;
    write("");
  };
  // Attach ends a selection the Select element button started (`attachChosen`); the button gives
  // up the focus it took then, so a host that rests the composer (Helm's dock) may rest it.
  const attach = (): boolean => {
    const attached = picks.attachChosen();
    const active = document.activeElement;
    if (
      attached &&
      active instanceof HTMLElement &&
      active.matches("[data-conversation-action='select-element']")
    )
      active.blur();
    return attached;
  };
  const submit = (): void => {
    const text = untrack(comment)?.trim() ?? "";
    if (text !== "") close(() => picks.attachChosen(text));
  };

  createEffect(root, (element) => {
    if (element === undefined) return;
    const view = element.ownerDocument.defaultView!;
    const inside = (event: Event): boolean => event.composedPath().includes(element);
    const written = (): boolean => (untrack(comment) ?? "").trim() !== "";
    const guard = (event: Event): void => {
      if (inside(event)) event.stopImmediatePropagation();
      else if (event.type === "pointerdown" && !written()) picks.dismissChosen();
    };
    const key = (event: KeyboardEvent): void => {
      // Esc elsewhere means something else there (the composer's list), not the written comment.
      if (event.key !== "Escape" || (written() && !inside(event))) return;
      // The input method's own Escape ends its composition; the picker must not see it either.
      event.stopImmediatePropagation();
      if (forInputMethod(event)) return;
      event.preventDefault();
      close(picks.dismissChosen);
    };
    // The menu leaves the focus, and with it the composer's caret, where it was.
    const mouse = (event: Event): void => {
      event.stopPropagation();
      if (untrack(comment) === null) event.preventDefault();
    };
    // An application popover can close under the pick: the popover stays where the element last was.
    let anchor = chosen.element.getBoundingClientRect();
    const place = (): void => {
      if (chosen.element.isConnected) anchor = chosen.element.getBoundingClientRect();
      const { left, top } = popoverPlace(
        anchor,
        { width: element.offsetWidth, height: element.offsetHeight },
        { width: view.innerWidth, height: view.innerHeight },
        [...element.ownerDocument.querySelectorAll(HELM_AREAS)]
          .map((area) => area.getBoundingClientRect())
          .filter((area) => area.width > 0 && area.height > 0),
      );
      element.style.left = `${String(left)}px`;
      element.style.top = `${String(top)}px`;
    };
    place();
    const resize =
      typeof view.ResizeObserver === "function" ? new view.ResizeObserver(place) : undefined;
    resize?.observe(element);
    resize?.observe(chosen.element);
    const guarded = ["pointerdown", "focusin", "focusout"] as const;
    for (const type of guarded) view.addEventListener(type, guard, true);
    view.addEventListener("keydown", key, true);
    view.addEventListener("scroll", place, true);
    view.addEventListener("resize", place);
    element.addEventListener("mousedown", mouse);
    return () => {
      resize?.disconnect();
      for (const type of guarded) view.removeEventListener(type, guard, true);
      view.removeEventListener("keydown", key, true);
      view.removeEventListener("scroll", place, true);
      view.removeEventListener("resize", place);
      element.removeEventListener("mousedown", mouse);
    };
  });

  return (
    <div
      ref={setRoot}
      role="group"
      aria-label={`Selected ${chosen.pick.label}`}
      data-kb-top-layer=""
      data-helm-element-picker="popover"
      data-conversation-pick-popover=""
      {...controller.overlayMarks}
      class="pointer-events-auto fixed z-[2147483647] rounded-md bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-input"
    >
      <Show
        when={comment() !== null}
        fallback={
          <div class="flex gap-1">
            <Show
              when={chosen.attached === null}
              fallback={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-conversation-action="remove-element"
                  onClick={() => close(picks.removeChosen)}
                >
                  <X />
                  Remove
                </Button>
              }
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-conversation-action="attach-element"
                onClick={() => close(attach)}
              >
                <Paperclip />
                Attach
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-conversation-action="comment-element"
                onClick={startComment}
              >
                <MessageSquare />
                Comment
              </Button>
            </Show>
            <Show when={controller.editElement !== undefined}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-conversation-action="edit-element"
                onClick={() => close(picks.editChosen)}
              >
                <Pencil />
                Edit
              </Button>
            </Show>
          </div>
        }
      >
        <CommentField
          value={comment() ?? ""}
          error={picks.error()}
          write={write}
          submit={submit}
          cancel={() => close(picks.dismissChosen)}
        />
      </Show>
    </div>
  );
}

/** The comment being written: Enter adds it, Shift+Enter breaks the line. */
function CommentField(props: {
  readonly value: string;
  /** Why the last Add attached nothing. */
  readonly error: string | null;
  readonly write: (text: string) => void;
  readonly submit: () => void;
  readonly cancel: () => void;
}): JSX.Element {
  const commits = compositionEnter();
  const focus = (element: HTMLTextAreaElement): void => {
    queueMicrotask(() => element.focus({ preventScroll: true }));
  };
  return (
    <div class="flex w-72 flex-col gap-1">
      <TextField value={props.value} onChange={(text: string) => props.write(text)}>
        <TextFieldTextArea
          ref={focus}
          aria-label="Comment"
          placeholder="Comment"
          class="max-h-40 min-h-16 resize-none"
          onCompositionEnd={commits.ended}
          onKeyDown={(event: KeyboardEvent) => {
            if (forInputMethod(event)) return;
            const committing = commits.commits(event);
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            if (!committing) props.submit();
          }}
        />
      </TextField>
      <Show when={props.error}>
        <p class="px-1 text-xs text-destructive" role="alert">
          {props.error}
        </p>
      </Show>
      <div class="flex justify-end gap-1">
        <Button type="button" variant="ghost" size="sm" onClick={() => props.cancel()}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          data-conversation-action="add-comment"
          disabled={props.value.trim() === ""}
          onClick={() => props.submit()}
        >
          Add
        </Button>
      </div>
    </div>
  );
}

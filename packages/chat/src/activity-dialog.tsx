// The application chat's activity host: "Steps" on a turn's summary card opens the turn's
// activity in a modal dialog, the role Helm's side panel plays in Helm (`ActivityPanelContext`).
//
// Example: a turn that ran six tools shows its card; Steps opens the dialog on the six
// rows, following their growth while the turn runs. Escape or the close control closes it and
// focus returns to Steps. A turn that leaves the transcript closes its dialog.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { Dialog, DialogContent, DialogTitle } from "@karst/catalog";
import { createEffect, createSignal, Show, untrack } from "solid-js";

import { createBottomFollower } from "./follow-bottom";
import { ActivityPanelContext, type ActivityPanel } from "./transcript";

interface ShownTurn {
  readonly key: string;
  readonly content: () => JSX.Element;
  readonly restoreFocus: () => void;
  readonly live: () => boolean;
}

/** Provides the dialog as the activity panel of the transcript inside it. */
export function ActivityDialog(props: {
  /** Attributes on the dialog, which portals to the body (the chat controller's `overlayMarks`). */
  readonly overlayMarks?: Readonly<Record<string, string>> | undefined;
  readonly children?: JSX.Element;
}): JSX.Element {
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  // The last turn shown stays while the dialog closes, so its exit keeps its content.
  const [current, setCurrent] = createSignal<ShownTurn | null>(null, { ownedWrite: true });
  const panel: ActivityPanel = {
    sidebar: false,
    available: () => true,
    shown: () => (open() ? (current()?.key ?? null) : null),
    view(key, content, restoreFocus, live) {
      if (untrack(open) && untrack(current)?.key === key) return;
      setCurrent({ key, content, restoreFocus, live });
      setOpen(true);
    },
    release(key) {
      if (untrack(current)?.key === key) setOpen(false);
    },
  };
  return (
    <>
      <ActivityPanelContext value={panel}>{props.children}</ActivityPanelContext>
      <Dialog open={open()} onOpenChange={(next: boolean) => setOpen(next)}>
        <Show when={current()} keyed>
          {(turn: ShownTurn) => (
            <DialogContent
              {...props.overlayMarks}
              data-activity-dialog={turn.key}
              class="flex max-h-[85vh] max-w-2xl flex-col gap-0 overflow-hidden p-0"
              onCloseAutoFocus={(event: Event) => {
                event.preventDefault();
                turn.restoreFocus();
              }}
            >
              <DialogTitle class="border-b border-border px-5 py-3 text-sm">Steps</DialogTitle>
              <TurnScroller turn={turn} />
            </DialogContent>
          )}
        </Show>
      </Dialog>
    </>
  );
}

/** The turn's rows; a running turn is followed at the bottom, a finished one opens at the top. */
function TurnScroller(props: { readonly turn: ShownTurn }): JSX.Element {
  const turn = untrack(() => props.turn);
  const bottom = createBottomFollower({ following: untrack(turn.live) });
  createEffect(turn.live, bottom.working);
  return (
    <div ref={bottom.ref} class="chat-messages-scroll min-h-0 flex-1 overflow-y-auto">
      <div ref={bottom.content}>{turn.content()}</div>
    </div>
  );
}

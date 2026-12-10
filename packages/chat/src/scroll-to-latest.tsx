// The way back to the newest turn (docs/specs/helm.md#panel-and-composer): a
// round arrow while the reader is not following the log, a pill with the count of turns that
// arrived since they stopped, and a dismiss that drops the count without moving the view.
//
// The jump and the dismiss are two buttons side by side in one pill, the count is in the jump's
// name, and the pill is `aria-live="off"`. The jump scrolls smoothly, or at once under reduced
// motion. Its look: a 40 px round arrow and a 34 px pill; hover colours that change at once and
// only for a fine pointer; a short 130 ms press that slows as it ends; no motion under reduced
// motion. The pill sits over the scroller rather than inside it (the scroller's fade mask would
// fade it), it counts new turns, and a button that goes hands its focus on (the dismiss to the
// jump, the jump to the log).

import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, flush, Show, untrack, type Accessor } from "solid-js";

import { ArrowDown, X } from "@karst/catalog/icons";
import type { BottomFollower } from "./follow-bottom";

/** How long a smooth scroll may take before the follower takes over anyway. */
const SMOOTH_SCROLL_LIMIT_MS = 1_500;

function reducedMotion(view: Window): boolean {
  return view.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** "1 new turn", "3 new turns". */
export function newTurnsLabel(count: number): string {
  return `${String(count)} new ${count === 1 ? "turn" : "turns"}`;
}

/** Focus is on nothing: the body, or an element no longer in the document. */
const focusLost = (doc: Document): boolean =>
  doc.activeElement === null || doc.activeElement === doc.body || !doc.activeElement.isConnected;

/**
 * Scrolls the follower's scroller to its end and follows it again: smoothly, then the follower
 * holds the bottom; at once under reduced motion. `pinned` runs once it follows.
 */
export function returnToEnd(follower: BottomFollower, pinned?: () => void): void {
  const follow = (): void => {
    follower.pin();
    pinned?.();
  };
  const element = untrack(follower.element);
  const view = element?.ownerDocument.defaultView;
  if (element === undefined || view == null || reducedMotion(view)) {
    follow();
    return;
  }
  // The scroll's end, or the time limit, whichever comes first.
  let settled = false;
  const settle = (): void => {
    if (settled) return;
    settled = true;
    element.removeEventListener("scrollend", settle);
    view.clearTimeout(limit);
    follow();
  };
  const limit = view.setTimeout(settle, SMOOTH_SCROLL_LIMIT_MS);
  element.addEventListener("scrollend", settle);
  element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
}

/** The dismiss's cross, in its own round hover and focus ring. */
function DismissCross(): JSX.Element {
  return (
    <X class="rounded-full p-[3px] pointer-fine:group-hover:bg-primary-foreground/16 group-focus-visible:outline-2 group-focus-visible:outline-primary-foreground" />
  );
}

/**
 * The scroll-to-latest pill for a follower's scroller. Place it in a `relative` box around the
 * scroller. It shows while the reader does not follow and content is `below` the view (the
 * scroller's bottom fade). `turns` counts the conversation's turns; the pill counts those after
 * the reader stopped following.
 */
export function ScrollToLatest(props: {
  readonly follower: BottomFollower;
  readonly below: Accessor<boolean>;
  readonly turns: Accessor<number>;
}): JSX.Element {
  // The turns already there when the reader stopped following, or dismissed the count.
  const [seen, setSeen] = createSignal(untrack(props.turns), { ownedWrite: true });
  createEffect(
    () => props.follower.following(),
    (following) => {
      if (!following) setSeen(untrack(props.turns));
    },
  );
  const count = (): number => Math.max(0, props.turns() - seen());
  const counted = (): boolean => count() > 0;
  let jump: HTMLButtonElement | undefined;
  // A pressed button may leave with what it changed (the dismiss with the count, the jump with the
  // pill once the log follows). When it held the focus and nothing took it since, `next` gets it.
  const passFocus = (
    button: HTMLElement,
    change: (done: () => void) => void,
    next: () => void,
  ): void => {
    const doc = button.ownerDocument;
    const hadFocus = doc.activeElement === button;
    change(() => {
      flush();
      if (hadFocus && focusLost(doc)) next();
    });
  };
  const onDismiss = (event: MouseEvent & { currentTarget: HTMLButtonElement }): void =>
    passFocus(
      event.currentTarget,
      (done) => {
        setSeen(untrack(props.turns));
        done();
      },
      () => jump?.focus(),
    );
  const onJump = (event: MouseEvent & { currentTarget: HTMLButtonElement }): void =>
    passFocus(
      event.currentTarget,
      (done) => returnToEnd(props.follower, done),
      () => untrack(props.follower.element)?.focus({ preventScroll: true }),
    );
  return (
    <Show when={!props.follower.following() && props.below()}>
      <div
        data-scroll-to-latest=""
        data-new-turns={counted() ? "" : undefined}
        aria-live="off"
        class={
          counted()
            ? "absolute bottom-4 left-1/2 z-10 flex h-[34px] w-max -translate-x-1/2 items-center rounded-full border border-transparent bg-primary text-primary-foreground shadow-lg"
            : "absolute bottom-4 left-1/2 z-10 flex h-10 w-max -translate-x-1/2 items-center rounded-full border border-border bg-popover text-popover-foreground shadow-lg"
        }
      >
        <button
          ref={jump}
          type="button"
          data-scroll-to-latest-jump=""
          aria-label={counted() ? `Scroll to ${newTurnsLabel(count())}` : "Scroll to latest"}
          onClick={onJump}
          class={
            counted()
              ? "grid h-full grid-flow-col place-items-center gap-[7px] rounded-[inherit] pr-[9px] pl-[5px] transition-transform duration-[130ms] ease-[cubic-bezier(0.25,1,0.3,1)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-foreground active:scale-[0.95] motion-reduce:transition-none motion-reduce:active:scale-100"
              : "grid h-full w-10 place-items-center rounded-[inherit] transition-transform duration-[130ms] ease-[cubic-bezier(0.25,1,0.3,1)] pointer-fine:hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring active:scale-[0.95] motion-reduce:transition-none motion-reduce:active:scale-100"
          }
        >
          <ArrowDown />
          <Show when={counted()}>
            <span class="text-[13px] font-semibold whitespace-nowrap">
              {newTurnsLabel(count())}
            </span>
          </Show>
        </button>
        <Show when={counted()}>
          <button
            type="button"
            data-scroll-to-latest-dismiss=""
            aria-label="Dismiss new turns"
            onClick={onDismiss}
            class="group grid h-full place-items-center pr-[5px] transition-transform duration-[130ms] ease-[cubic-bezier(0.25,1,0.3,1)] focus-visible:outline-none active:scale-[0.95] motion-reduce:transition-none motion-reduce:active:scale-100"
          >
            <DismissCross />
          </button>
        </Show>
      </div>
    </Show>
  );
}

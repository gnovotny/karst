// Holding the pointer, Enter or Space raises a tint from the button's bottom edge to its top over
// one second; letting go early drains it in 200 ms. A press that ends before the hold counts as a
// press, like a tap; the hold and its stopping are announced. Under reduced motion the tint does
// not move: it covers the button and deepens over the same second.
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, omit, onCleanup } from "solid-js";

import { cn } from "../lib/utils";
import { Button, type ButtonProps } from "./button";

type HoldButtonProps = Omit<ButtonProps<"button">, "onClick" | "children" | "as"> & {
  /** Runs once the button has been held for one second (`HOLD_MS`). */
  onHold: () => void;
  /**
   * A press that was not a full hold: a tap, a short key press, or the click a screen reader or
   * switch sends. The owner asks for the action again in a second step.
   */
  onPress: () => void;
  children?: JSX.Element;
};

/** Keys that hold the button like a pointer does. */
const HOLD_KEYS = new Set(["Enter", " "]);

/**
 * How long a hold lasts; the tint's rising transition lasts the same time. One second is well past
 * a deliberate tap or click, and short enough to wait out without doubt that it is working.
 */
const HOLD_MS = 1000;
/** How long after a release its own click may still arrive, ms; a touch tap's comes late. */
const RELEASE_CLICK_MS = 500;

/**
 * `idle`: nothing under way. `holding`: a pointer or key is down and the timer runs. `held`: the
 * timer ran out and `onHold` ran; the release that ends this gesture is not a press.
 */
type HoldPhase = "idle" | "holding" | "held";

/**
 * The hold as a phase and DOM handlers. A gesture ends on the button's pointer or key release,
 * which decides: a release while holding is a press, a release after a full hold is nothing. The
 * browser's click for that same release is then ignored, so a bare click (a screen reader's or a
 * switch's) is the only click that counts as a press. `inactive` says whether the button is
 * disabled or loading.
 */
function createHold(options: {
  readonly inactive: () => boolean;
  readonly held: () => void;
  readonly pressed: () => void;
}) {
  const [phase, setPhase] = createSignal<HoldPhase>("idle");
  const [announcement, setAnnouncement] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The release just handled stands for the click the browser sends after it.
  let releaseHandled = false;
  let releaseExpiry: ReturnType<typeof setTimeout> | undefined;

  function stopTimer(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  function begin(): void {
    if (options.inactive() || phase() === "holding") return;
    setPhase("holding");
    setAnnouncement("Keep holding to confirm.");
    timer = setTimeout(() => {
      timer = undefined;
      // The button turned disabled or loading during the hold: nothing to act on.
      if (options.inactive()) {
        setPhase("idle");
        setAnnouncement("Hold stopped.");
        return;
      }
      setPhase("held");
      setAnnouncement("");
      options.held();
    }, HOLD_MS);
  }

  /** The hold stopped without a release on the button (pointer left, focus moved, cancel). */
  function interrupt(): void {
    if (phase() !== "holding") return;
    stopTimer();
    setPhase("idle");
    setAnnouncement("Hold stopped.");
  }

  function press(): void {
    setAnnouncement("");
    if (!options.inactive()) options.pressed();
  }

  /** A pointer or key release on the button ends the gesture. */
  function release(): void {
    const was = phase();
    if (was === "idle") return;
    stopTimer();
    setPhase("idle");
    // The click the browser sends for this release must not press again. A touch tap's click can
    // come a task or more later, so the next click, the next gesture or a short fallback clears it.
    releaseHandled = true;
    clearTimeout(releaseExpiry);
    releaseExpiry = setTimeout(() => {
      releaseHandled = false;
    }, RELEASE_CLICK_MS);
    if (was === "holding") press();
  }

  onCleanup(() => {
    stopTimer();
    clearTimeout(releaseExpiry);
  });
  // Turning disabled or loading ends a hold in progress.
  createEffect(options.inactive, (inactive) => {
    if (inactive) interrupt();
  });

  return {
    holding: () => phase() === "holding",
    announcement,
    interrupt,
    pointerDown(event: PointerEvent): void {
      if (event.button > 0) return;
      releaseHandled = false;
      begin();
    },
    release,
    // A long touch opens the context menu, which would cancel the pointer.
    contextMenu(event: MouseEvent): void {
      if (phase() === "holding") event.preventDefault();
    },
    keyDown(event: KeyboardEvent): void {
      if (!HOLD_KEYS.has(event.key)) return;
      // The key must not click at once; its release decides.
      event.preventDefault();
      if (event.repeat) return;
      releaseHandled = false;
      begin();
    },
    keyUp(event: KeyboardEvent): void {
      if (!HOLD_KEYS.has(event.key)) return;
      event.preventDefault();
      release();
    },
    click(): void {
      if (releaseHandled) {
        releaseHandled = false;
        return;
      }
      press();
    },
  };
}

/**
 * A button that acts only when held. Letting go early, leaving it or moving focus away starts the
 * hold over. A press that is not a full hold calls `onPress`, so a stray tap cannot confirm and a
 * person who cannot hold still has a path.
 */
const HoldButton = (props: HoldButtonProps): JSX.Element => {
  const others = omit(props, "onHold", "onPress", "children", "class");
  const hold = createHold({
    inactive: () => props.disabled === true || props.loading === true,
    held: () => props.onHold(),
    pressed: () => props.onPress(),
  });

  return (
    <>
      <Button
        type="button"
        {...others}
        class={cn(
          "relative touch-none overflow-hidden select-none [-webkit-touch-callout:none]",
          props.class,
        )}
        data-holding={hold.holding() ? "" : undefined}
        onPointerDown={(event: PointerEvent) => hold.pointerDown(event)}
        onPointerUp={() => hold.release()}
        onPointerLeave={() => hold.interrupt()}
        onPointerCancel={() => hold.interrupt()}
        onBlur={() => hold.interrupt()}
        onContextMenu={(event: MouseEvent) => hold.contextMenu(event)}
        onKeyDown={(event: KeyboardEvent) => hold.keyDown(event)}
        onKeyUp={(event: KeyboardEvent) => hold.keyUp(event)}
        onClick={() => hold.click()}
      >
        {/* Linear while rising, so its height is the share of the hold done. */}
        <span
          aria-hidden="true"
          data-hold-fill=""
          class="pointer-events-none absolute inset-0 origin-bottom scale-y-0 bg-current/25 transition-transform duration-200 ease-in in-data-[holding]:scale-y-100 in-data-[holding]:duration-1000 in-data-[holding]:ease-linear motion-reduce:scale-y-100 motion-reduce:opacity-0 motion-reduce:transition-opacity motion-reduce:in-data-[holding]:opacity-100"
        />
        <span class="relative inline-flex items-center gap-[5px]">{props.children}</span>
      </Button>
      {/* Rendered empty from the start, so a screen reader hears its first message. */}
      <span role="status" class="sr-only">
        {hold.announcement()}
      </span>
    </>
  );
};

export { HoldButton };
export type { HoldButtonProps };

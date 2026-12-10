// A Kobalte tooltip that opens above its trigger after 260 ms and closes 80 ms after the pointer
// leaves. Focus a script moved (no focus ring, no hover) does not open it. The content carries an
// arrow on the side that faces the trigger, after any flip.
import type { ValidComponent } from "@solidjs/web";
import type { Accessor, Component } from "solid-js";
import { createContext, createSignal, omit, untrack, useContext } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as TooltipPrimitive from "@kobalte/core/tooltip";

import { cn, TOP_LAYER } from "../lib/utils";

/**
 * True when `element` has focus that a script put there: focused, yet showing no focus ring and
 * not under the pointer. A dialog focusing its close button on open gives such focus, and it must
 * not open the button's tooltip.
 */
const holdsScriptedFocus = (element: HTMLElement | undefined): boolean =>
  element?.matches(":focus:not(:focus-visible):not(:hover)") ?? false;

/** The leading side word of a Floating UI placement: a side, alone or before an alignment. */
const LEADING_SIDE = /^(?:top|right|bottom|left)(?=-|$)/u;

type Placement = Parameters<
  NonNullable<TooltipPrimitive.TooltipRootProps["onCurrentPlacementChange"]>
>[0];

type TooltipSide = "top" | "right" | "bottom" | "left";

/** How a Tooltip's trigger and content reach the root's state. */
interface TooltipLink {
  /** Takes the trigger element; its focus state decides whether a focus may open the tip. */
  readonly bindTrigger: (element: HTMLElement) => void;
  /** The side the content sits on after placement and any flip; the arrow goes on its far edge. */
  readonly side: Accessor<TooltipSide>;
}

/** Outside a Tooltip the trigger has nothing to report and the content sits on top. */
const TooltipLinkContext = createContext<TooltipLink>({ bindTrigger: () => {}, side: () => "top" });

/** What the root's state reports back to the caller's handlers. */
interface TooltipReports {
  readonly opened: (open: boolean) => void;
  readonly placed: (placement: Placement) => void;
}

/**
 * The root's state: whether the tip shows, the trigger it guards and the side it landed on.
 * `decide` answers Kobalte's open and close requests, refusing an open while the trigger holds
 * scripted focus, and reports what was decided. `place` records each placement Kobalte reports
 * before passing it on.
 */
function createTooltipState(initiallyShown: boolean, report: TooltipReports) {
  let trigger: HTMLElement | undefined;
  const [shown, setShown] = createSignal(initiallyShown);
  const [placement, setPlacement] = createSignal<Placement>();
  // Before the first placement report the content is taken to sit on top, the default side.
  const side = (): TooltipSide =>
    (LEADING_SIDE.exec(placement() ?? "")?.[0] as TooltipSide | undefined) ?? "top";
  const decide = (wanted: boolean): void => {
    const verdict = wanted ? !holdsScriptedFocus(trigger) : false;
    setShown(verdict);
    report.opened(verdict);
  };
  const place = (reported: Placement): void => {
    setPlacement(() => reported);
    report.placed(reported);
  };
  const link: TooltipLink = {
    bindTrigger: (element) => {
      trigger = element;
    },
    side,
  };
  return { shown, decide, place, link };
}

const Tooltip: Component<TooltipPrimitive.TooltipRootProps> = (props) => {
  const state = createTooltipState(
    untrack(() => props.defaultOpen === true),
    {
      opened: (open) => props.onOpenChange?.(open),
      placed: (placement) => props.onCurrentPlacementChange?.(placement),
    },
  );
  const passed = omit(props, "open", "defaultOpen", "onOpenChange", "onCurrentPlacementChange");
  // Above the trigger, 7 px off, opening after 260 ms and closing 80 ms after the pointer leaves,
  // unless the caller's props say otherwise.
  return (
    <TooltipLinkContext value={state.link}>
      <TooltipPrimitive.Root
        placement="top"
        gutter={7}
        openDelay={260}
        closeDelay={80}
        {...passed}
        open={props.open ?? state.shown()}
        onOpenChange={state.decide}
        onCurrentPlacementChange={state.place}
      />
    </TooltipLinkContext>
  );
};

const TooltipTrigger = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, TooltipPrimitive.TooltipTriggerProps<T>>,
) => {
  const { bindTrigger } = useContext(TooltipLinkContext);
  const forwarded = omit(props as TooltipPrimitive.TooltipTriggerProps, "ref");
  return (
    <TooltipPrimitive.Trigger
      ref={[bindTrigger, (props as TooltipPrimitive.TooltipTriggerProps).ref]}
      {...forwarded}
    />
  );
};

type TooltipContentProps<T extends ValidComponent = "div"> =
  TooltipPrimitive.TooltipContentProps<T> & { class?: string | undefined };

const TooltipContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, TooltipContentProps<T>>,
) => {
  const { side } = useContext(TooltipLinkContext);
  const others = omit(props as TooltipContentProps, "class");
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-placement={side()}
        class={cn(
          // On the page surface with a hairline border and semibold text. The arrow is a square
          // turned 45 degrees on the edge nearest the trigger. Entry: 110 ms of tw-animate fade and
          // 95.5 % zoom, moving 3 px toward the trigger, on the theme's `ease-out`.
          "pointer-events-none relative z-50 rounded-[calc(var(--radius)-3px)] border border-foreground/12 bg-background px-[7px] py-[5px] text-xs font-semibold text-foreground animate-in fade-in-0 zoom-in-[0.955] duration-[110ms] ease-out dark:border-foreground/[5.5%] dark:shadow-[0_10px_30px_rgb(0_0_0/0.12)]",
          "after:absolute after:size-[7px] after:rotate-45 after:border-inherit after:bg-background after:content-['']",
          "data-[placement=top]:slide-in-from-bottom-[3px] data-[placement=top]:origin-bottom data-[placement=top]:after:-bottom-[4.5px] data-[placement=top]:after:left-1/2 data-[placement=top]:after:-translate-x-1/2 data-[placement=top]:after:border-r data-[placement=top]:after:border-b",
          "data-[placement=bottom]:slide-in-from-top-[3px] data-[placement=bottom]:origin-top data-[placement=bottom]:after:-top-[4.5px] data-[placement=bottom]:after:left-1/2 data-[placement=bottom]:after:-translate-x-1/2 data-[placement=bottom]:after:border-l data-[placement=bottom]:after:border-t",
          "data-[placement=left]:slide-in-from-right-[3px] data-[placement=left]:origin-right data-[placement=left]:after:-right-[4.5px] data-[placement=left]:after:top-1/2 data-[placement=left]:after:-translate-y-1/2 data-[placement=left]:after:border-t data-[placement=left]:after:border-r",
          "data-[placement=right]:slide-in-from-left-[3px] data-[placement=right]:origin-left data-[placement=right]:after:-left-[4.5px] data-[placement=right]:after:top-1/2 data-[placement=right]:after:-translate-y-1/2 data-[placement=right]:after:border-b data-[placement=right]:after:border-l",
          props.class,
        )}
        {...TOP_LAYER}
        {...others}
      />
    </TooltipPrimitive.Portal>
  );
};

export { Tooltip, TooltipTrigger, TooltipContent };
export type { TooltipSide };

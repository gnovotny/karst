// Tabs on a bar with a sliding pill. The list draws the pill itself; the pill appears in place
// and from then on slides and resizes over 230 ms. Triggers are 28 px high and change colour on the
// same curve; a panel fades in while rising 5 px over 170 ms. The bar is `--muted` (`--card` in
// dark) and the pill `--card` (`--input` in dark).
import type { JSX, ValidComponent } from "@solidjs/web";
import { isServer } from "@solidjs/web";
import { Show, omit, onCleanup } from "solid-js";

import { useLocale } from "@kobalte/core/i18n";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as TabsPrimitive from "@kobalte/core/tabs";

import { cn } from "../lib/utils";

const Tabs = TabsPrimitive.Root;

type TabsIndicatorProps<T extends ValidComponent = "div"> = TabsPrimitive.TabsIndicatorProps<T> & {
  class?: string | undefined;
};

/**
 * The sliding pill; TabsList renders one, so a call site need not. Kobalte measures an RTL
 * pill from the list's right edge (the locale's direction, from `navigator.language` without an
 * I18nProvider), so the pill is anchored on that edge there.
 */
const TabsIndicator = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, TabsIndicatorProps<T>>,
) => {
  const others = omit(props as TabsIndicatorProps, "class");
  const locale = useLocale();
  return (
    <TabsPrimitive.Indicator
      data-direction={locale.direction()}
      class={cn(
        "pointer-events-none absolute left-0 top-[4px] z-0 h-7 rounded-[calc(var(--radius)-1px)] bg-card transition-[transform,width,height] duration-230 ease-[cubic-bezier(0.2,1,0.34,1)] will-change-[transform,width] data-[direction=rtl]:left-auto data-[direction=rtl]:right-0 data-[initializing]:transition-none data-[resizing]:transition-none data-[orientation=vertical]:inset-x-[4px] data-[orientation=vertical]:top-0 dark:bg-input",
        props.class,
      )}
      {...others}
    />
  );
};

/**
 * Applies the pill's first position, which Kobalte set in a microtask, then lets later moves
 * animate: reading a layout value commits the position before `data-initializing` (no transition)
 * is removed.
 */
function settleFirstPlacement(indicator: HTMLElement): void {
  void indicator.offsetWidth;
  indicator.removeAttribute("data-initializing");
}

/** Puts the pill over the selected tab, measured the way Kobalte measures it. */
function moveToSelectedTab(indicator: HTMLElement, list: HTMLElement, direction: string): void {
  const selected = list.querySelector<HTMLElement>('[role="tab"][data-selected]');
  if (selected === null) return;
  if (indicator.dataset.orientation === "vertical") {
    indicator.style.transform = `translateY(${selected.offsetTop}px)`;
    indicator.style.height = `${selected.offsetHeight}px`;
    return;
  }
  // In RTL Kobalte anchors the pill on the list's right edge, so the offset counts from there.
  const fromStart =
    direction === "rtl"
      ? -(list.offsetWidth - selected.offsetWidth - selected.offsetLeft)
      : selected.offsetLeft;
  indicator.style.transform = `translateX(${fromStart}px)`;
  indicator.style.width = `${selected.offsetWidth}px`;
}

/**
 * Calls `changed` when the list or any tab changes size, and when tabs or their text change; the
 * set of observed tabs is renewed on each such change. Returns the stop.
 */
function observeTabList(list: HTMLElement, changed: () => void): () => void {
  const sizes = new ResizeObserver(changed);
  const observeSizes = (): void => {
    sizes.disconnect();
    sizes.observe(list);
    for (const tab of list.querySelectorAll('[role="tab"]')) sizes.observe(tab);
  };
  const content = new MutationObserver(() => {
    observeSizes();
    changed();
  });
  observeSizes();
  content.observe(list, { childList: true, subtree: true, characterData: true });
  return () => {
    sizes.disconnect();
    content.disconnect();
  };
}

/**
 * On the next frame, settles the pill's first position and then keeps it on the selected tab as
 * the list changes. Kobalte itself re-measures only when the selected tab resizes, so a tab
 * inserted before it, or an earlier label that grows, would leave the pill behind. Returns the
 * frame request; `watching` receives the stop once observation starts.
 */
function trackSelectedTab(
  indicator: HTMLElement,
  direction: () => string,
  watching: (stop: () => void) => void,
): number {
  return requestAnimationFrame(() => {
    settleFirstPlacement(indicator);
    const list = indicator.parentElement;
    if (list === null || typeof ResizeObserver === "undefined") return;
    watching(observeTabList(list, () => moveToSelectedTab(indicator, list, direction())));
  });
}

type TabsListProps<T extends ValidComponent = "div"> = TabsPrimitive.TabsListProps<T> & {
  class?: string | undefined;
  children?: JSX.Element;
};

const TabsList = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, TabsListProps<T>>,
) => {
  const others = omit(props as TabsListProps, "class", "children");
  const locale = useLocale();
  // Browser-only work starts in the pill's ref, which a server render never calls.
  let pendingFrame: number | undefined;
  let stopTracking: (() => void) | undefined;
  onCleanup(() => {
    if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame);
    stopTracking?.();
  });
  // Kobalte's indicator needs ResizeObserver; where there is none (jsdom) the list has no pill.
  const showPill = isServer || typeof ResizeObserver !== "undefined";
  return (
    <TabsPrimitive.List
      // An inset shadow draws the bar's outline; a border would shift the trigger offsets that
      // Kobalte places the pill by.
      class={cn(
        "relative inline-flex w-fit items-center gap-[2px] rounded-[calc(var(--radius)+2px)] bg-muted p-[4px] text-muted-foreground shadow-[inset_0_0_0_1px_var(--color-border)] data-[orientation=vertical]:flex-col data-[orientation=vertical]:items-stretch dark:bg-card",
        props.class,
      )}
      {...others}
    >
      <Show when={showPill}>
        <TabsIndicator
          ref={(element: HTMLElement) => {
            if (isServer) return;
            pendingFrame = trackSelectedTab(element, locale.direction, (stop) => {
              pendingFrame = undefined;
              stopTracking = stop;
            });
          }}
          data-initializing=""
        />
      </Show>
      {props.children}
    </TabsPrimitive.List>
  );
};

type TabsTriggerProps<T extends ValidComponent = "button"> = TabsPrimitive.TabsTriggerProps<T> & {
  class?: string | undefined;
};

const TabsTrigger = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, TabsTriggerProps<T>>,
) => {
  const others = omit(props as TabsTriggerProps, "class");
  return (
    <TabsPrimitive.Trigger
      class={cn(
        "relative z-10 inline-flex h-7 cursor-pointer items-center justify-center whitespace-nowrap rounded-[calc(var(--radius)-1px)] px-[11px] py-1 text-sm font-medium leading-[18px] text-muted-foreground transition-colors duration-230 ease-[cubic-bezier(0.2,1,0.34,1)] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-42 data-[selected]:text-foreground",
        props.class,
      )}
      {...others}
    />
  );
};

type TabsContentProps<T extends ValidComponent = "div"> = TabsPrimitive.TabsContentProps<T> & {
  class?: string | undefined;
};

/**
 * A panel. Kobalte keeps a deselected panel mounted while its enter animation runs, a frame or
 * two; hidden, it takes no room then, so switching tabs does not grow and re-centre a dialog.
 */
const TabsContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, TabsContentProps<T>>,
) => {
  const others = omit(props as TabsContentProps, "class");
  return (
    <TabsPrimitive.Content
      class={cn(
        "mt-2 [&:not([data-selected])]:hidden animate-in fade-in-0 slide-in-from-bottom-[5px] duration-170 ease-[ease-in-out] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        props.class,
      )}
      {...others}
    />
  );
};

export { Tabs, TabsList, TabsTrigger, TabsContent, TabsIndicator };

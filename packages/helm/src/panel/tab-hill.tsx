// Studio's tab hill (dock design R25), drawn inside a catalog `TabsList` in place of its pill.
//
// The hill is one path in two layers. Under the triggers it is filled `--primary`. Over them a
// light copy of every tab icon (`--primary-foreground`) is clipped to the same path, so each pixel
// of an icon over the hill is light and each pixel off it keeps the trigger's own colour, however
// far the hill's edge has crossed the icon. Each copy's 16 px box is filled `--primary` too, so the
// dark icon under it does not show at the light strokes' antialiased edges; nothing outside the
// icon boxes is painted, so focus rings stay visible. The copy takes no pointer events and is
// hidden from assistive technology, so tab semantics, keys, hover, focus rings and tooltips stay
// the triggers'.
import type { JSX } from "@solidjs/web";
import { createEffect, For, onSettled } from "solid-js";

import { slideStart } from "./motion";
import { hillPath, restingHill, slidingHill, TAB_HILL_MS, type Hill } from "./tab-hill-shape";

// Class strings stay static literals: the UI stylesheet generator scans this source text. The
// hill's feet reach the list's bottom corners, so its SVG takes the list's radius and clips there.

const reducedMotion = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A child of `TabsList`, whose pill the caller hides (`[&>[role=presentation]]:hidden`). `tabs`
 * are the list's tab values in trigger order and `icon` draws a tab's icon as its trigger does.
 */
export function TabHill<T extends string>(props: {
  readonly tabs: readonly T[];
  readonly selected: T;
  readonly icon: (value: T) => JSX.Element;
}): JSX.Element {
  let fill: SVGPathElement | undefined;
  let light: HTMLElement | undefined;
  /** Each tab's left edge and width in the list, and the list's height: the last measure. */
  let tabs: readonly { readonly left: number; readonly width: number }[] = [];
  let base = 0;
  let shown: Hill | null = null;
  let frame = 0;

  /** Measures the tabs and puts each light icon exactly over its trigger's icon. */
  const measure = (): void => {
    const list = light?.parentElement;
    if (light === undefined || list == null) return;
    const origin = list.getBoundingClientRect();
    base = origin.height;
    const triggers = list.querySelectorAll<HTMLElement>('[role="tab"]');
    const copies = light.children;
    tabs = Array.from(triggers, (trigger, index) => {
      const box = trigger.getBoundingClientRect();
      const icon = trigger.querySelector("svg")?.getBoundingClientRect();
      const copy = copies[index] as HTMLElement | undefined;
      if (icon !== undefined && copy !== undefined) {
        copy.style.left = `${icon.left - origin.left}px`;
        copy.style.top = `${icon.top - origin.top}px`;
        copy.style.width = `${icon.width}px`;
        copy.style.height = `${icon.height}px`;
      }
      return { left: box.left - origin.left, width: box.width };
    });
  };

  const restingOn = (value: T): Hill | null => {
    const tab = tabs[props.tabs.indexOf(value)];
    return tab === undefined ? null : restingHill(tab.left, tab.width, base);
  };

  const draw = (hill: Hill): void => {
    shown = hill;
    const d = hillPath(hill, base);
    fill?.setAttribute("d", d);
    if (light !== undefined) light.style.clipPath = `path("${d}")`;
  };

  const rest = (): void => {
    cancelAnimationFrame(frame);
    frame = 0;
    const hill = restingOn(props.selected);
    if (hill !== null) draw(hill);
  };

  const slideTo = (value: T): void => {
    const to = restingOn(value);
    if (to === null) return;
    const from = shown;
    cancelAnimationFrame(frame);
    frame = 0;
    if (from === null || reducedMotion()) {
      draw(to);
      return;
    }
    const asked = performance.now();
    let started: number | undefined;
    const step = (now: number): void => {
      started ??= slideStart(asked, now);
      const t = Math.min(1, (now - started) / TAB_HILL_MS);
      draw(slidingHill(from, to, t));
      frame = t < 1 ? requestAnimationFrame(step) : 0;
    };
    frame = requestAnimationFrame(step);
  };

  onSettled(() => {
    const list = light?.parentElement;
    // Where there is no ResizeObserver (jsdom) there is no layout either: no hill, as no pill.
    if (list == null || typeof ResizeObserver === "undefined") return;
    measure();
    rest();
    // A resized panel moves every tab: re-measure and stand the hill on the selected tab.
    const sizes = new ResizeObserver(() => {
      measure();
      rest();
    });
    sizes.observe(list);
    return () => {
      sizes.disconnect();
      cancelAnimationFrame(frame);
    };
  });

  createEffect(
    () => props.selected,
    (value) => slideTo(value),
  );

  return (
    <>
      <svg
        aria-hidden="true"
        class="pointer-events-none absolute inset-0 z-0 size-full overflow-hidden rounded-[inherit]"
      >
        <path
          ref={(element: SVGPathElement) => {
            fill = element;
          }}
          class="fill-primary"
        />
      </svg>
      <div
        ref={(element: HTMLDivElement) => {
          light = element;
        }}
        aria-hidden="true"
        class="pointer-events-none absolute inset-0 z-20 text-primary-foreground"
      >
        <For each={props.tabs}>
          {(value) => (
            <span class="absolute bg-primary [&>svg]:size-full">{props.icon(value)}</span>
          )}
        </For>
      </div>
    </>
  );
}

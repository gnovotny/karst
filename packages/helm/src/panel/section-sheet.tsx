// Studio's section sheets (`dock-outline.ts`, `studioHeaderPaths` and its siblings), drawn as the
// dock draws its sheets. Class strings stay static literals: the UI stylesheet generator scans
// this source text.
import type { JSX } from "@solidjs/web";
import { onSettled, Show } from "solid-js";

import type { StudioSheetPaths } from "./dock-outline";
import { observeSize } from "./floating-composer";

/**
 * A Studio section's sheet behind its content, drawn as the dock draws its sheets: its fill, its
 * `border` outline and the dock sheets' shadow, cast up as every Studio edge casts it, redrawn when
 * the section's box resizes. The footer's sheet is in front of the panel above it and casts the
 * shadow out; the header's and the strips' (`paths` with a `front`) are behind the layer under
 * them, whose shadow falls on them, clipped to the sheet. Its parent is a positioned box.
 */
export function SectionSheet(props: {
  readonly paths: (width: number, height: number) => StudioSheetPaths;
  /** `page`: the sheet takes the page's background instead of the panel's (the header's). */
  readonly surface?: "page";
}): JSX.Element {
  let host: HTMLSpanElement | undefined;
  let fill: SVGPathElement | undefined;
  let edge: SVGPathElement | undefined;
  let shade: SVGSVGElement | undefined;
  let front: SVGPathElement | undefined;
  onSettled(() => {
    const box = host?.parentElement ?? undefined;
    if (box === undefined) return;
    const draw = (element: HTMLElement): void => {
      const next = props.paths(element.clientWidth, element.clientHeight);
      fill?.setAttribute("d", next.fill);
      edge?.setAttribute("d", next.edge);
      if (next.front !== undefined && shade !== undefined && front !== undefined) {
        front.setAttribute("d", next.front);
        shade.style.clipPath = `path("${next.fill}")`;
      }
    };
    draw(box);
    return observeSize(box, draw);
  });
  const behind = props.paths(1, 1).front !== undefined;
  return (
    <span
      ref={(element: HTMLSpanElement) => {
        host = element;
      }}
      aria-hidden="true"
      class="pointer-events-none absolute inset-0 -z-10"
    >
      <svg
        class={
          behind
            ? "absolute inset-0 size-full overflow-visible"
            : "absolute inset-0 size-full overflow-visible drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)] dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]"
        }
      >
        <path
          ref={(element: SVGPathElement) => {
            fill = element;
          }}
          class={props.surface === "page" ? "fill-background" : "fill-sidebar"}
        />
      </svg>
      <Show when={behind}>
        <svg
          ref={(element: SVGSVGElement) => {
            shade = element;
          }}
          class="absolute inset-0 size-full overflow-visible drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)] dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]"
        >
          <path
            ref={(element: SVGPathElement) => {
              front = element;
            }}
            class="fill-sidebar"
          />
        </svg>
      </Show>
      <svg class="absolute inset-0 size-full overflow-visible">
        <path
          ref={(element: SVGPathElement) => {
            edge = element;
          }}
          fill="none"
          stroke-width="1"
          class="stroke-border"
        />
      </svg>
    </span>
  );
}

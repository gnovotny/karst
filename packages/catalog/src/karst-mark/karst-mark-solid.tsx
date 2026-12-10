// The Karst mark as a Solid component: the hills only, moving as `animateMark` moves them.
import type { JSX } from "@solidjs/web";
import { createEffect, onSettled, untrack } from "solid-js";

import {
  animateMark,
  createMarkClock,
  VIEW_BOX,
  type MarkClock,
  type MarkMotion,
} from "./karst-mark.js";

/**
 * The mark, sized by `class`. `busy` breathes faster; a change eases to the other rate. `clock`
 * continues another drawing's motion (`createMarkClock`); without one the mark rises in when it
 * first shows. Decorative: hidden from assistive technology.
 */
export function KarstMark(props: {
  readonly busy: boolean;
  readonly clock?: MarkClock;
  readonly class?: string;
}): JSX.Element {
  let svg!: SVGSVGElement;
  let motion: MarkMotion | undefined;
  onSettled(() => {
    const started = untrack(() =>
      animateMark(svg, props.clock ?? createMarkClock(performance.now(), props.busy), {
        busy: props.busy,
      }),
    );
    motion = started;
    return () => {
      motion = undefined;
      started.stop();
    };
  });
  createEffect(
    () => props.busy,
    (busy) => {
      motion?.setBusy(busy);
    },
  );
  // The view box is set before the drawing, so the element takes its size at once.
  return <svg ref={svg} viewBox={VIEW_BOX} class={props.class} aria-hidden="true" />;
}

import type { ComponentProps, JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, omit, Show } from "solid-js";

import { cn } from "../lib/utils";

const TRAILING_ELLIPSIS = /(?:…|\.{3})$/u;

/**
 * Three dots that brighten in turn, in place of a trailing ellipsis. Each delay is an inline style:
 * as a class it lost to `motion-safe:animate-shimmer-dot`, whose `animation` shorthand Tailwind emits
 * after it and which resets the delay, so the dots pulsed together.
 */
function Dots(): JSX.Element {
  return (
    <span aria-hidden="true" class="whitespace-nowrap">
      <span class="motion-safe:animate-shimmer-dot">.</span>
      <span class="motion-safe:animate-shimmer-dot" style={{ "animation-delay": "200ms" }}>
        .
      </span>
      <span class="motion-safe:animate-shimmer-dot" style={{ "animation-delay": "400ms" }}>
        .
      </span>
    </span>
  );
}

type ShimmerTextProps = Omit<ComponentProps<"span">, "children"> & {
  readonly children: string;
  /**
   * Whether the light sweeps (default true). Turned off, the light finishes the pass it is in and
   * then stops, so it never vanishes mid-text; mounted off, the text shows without it.
   */
  readonly active?: boolean;
};

/**
 * Live text under a sweeping light: the theme's `shimmer` utility (shadcn's) on the text. The dots
 * sit outside it: Chrome paints a `background-clip: text` gradient through every descendant glyph,
 * whatever its opacity, so dots inside it would never fade.
 */
const ShimmerText = (props: ShimmerTextProps) => {
  const others = omit(props, "class", "children", "active");
  // A pass ends with the light just past the text's end, where the text looks as it does unlit,
  // so dropping the light at a pass boundary shows no change.
  const [settled, setSettled] = createSignal(props.active === false);
  createEffect(
    () => props.active !== false,
    (active) => {
      if (active) setSettled(false);
    },
  );
  const parts = createMemo(() => {
    const match = TRAILING_ELLIPSIS.exec(props.children);
    return match === null
      ? { text: props.children, dots: false }
      : { text: props.children.slice(0, match.index), dots: true };
  });
  return (
    <span
      data-shine=""
      class={cn("inline-block max-w-full text-foreground", props.class)}
      {...others}
    >
      <span
        class={settled() ? undefined : "shimmer"}
        onAnimationIteration={() => {
          if (props.active === false) setSettled(true);
        }}
      >
        {parts().text}
      </span>
      <Show when={parts().dots}>
        <Dots />
        <span class="sr-only">…</span>
      </Show>
    </span>
  );
};

export { ShimmerText };

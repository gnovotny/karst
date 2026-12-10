/*
 * A 1.5 px ring in the strong border colour with its top quarter in the text colour, one turn every
 * 720 ms. Drawn as SVG, so it takes `svg` props and `size-*` sizing; the ring's stroke scales with
 * that size.
 */
import type { ComponentProps } from "@solidjs/web";
import { omit } from "solid-js";

import { cn } from "../lib/utils";

const Spinner = (props: ComponentProps<"svg">) => {
  const others = omit(props, "class");
  return (
    <svg
      role="status"
      aria-label="Loading"
      viewBox="0 0 16 16"
      fill="none"
      stroke-width="1.5"
      class={cn("size-4 shrink-0 animate-spin [animation-duration:720ms]", props.class)}
      {...others}
    >
      {/* The ring is the strong border: ink at 10 % in light, white at 4.5 % in dark. */}
      <circle cx="8" cy="8" r="7.25" class="stroke-foreground/10 dark:stroke-foreground/[4.5%]" />
      {/* The top quarter, from -135 to -45 degrees, as a border-top on a round box. */}
      <path d="M2.873 2.873A7.25 7.25 0 0 1 13.127 2.873" stroke="currentColor" />
    </svg>
  );
};

export { Spinner };

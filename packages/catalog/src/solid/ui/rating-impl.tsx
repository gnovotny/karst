// Internal (not in the barrels): the star row shared by Rating (read-only display) and FormRating.
import type { JSX } from "@solidjs/web";
import { For } from "solid-js";
import * as RatingPrimitive from "@kobalte/core/rating";

import { cn } from "../lib/utils";

const STAR_PATH =
  "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z";

function Star(props: { class: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linejoin="round"
      fill="currentColor"
      aria-hidden="true"
      class={props.class}
    >
      <path d={STAR_PATH} />
    </svg>
  );
}

export interface RatingStarsProps {
  max: number;
  /** The committed value; it picks the one star in the tab order. */
  value: number;
  disabled?: boolean;
  /** Ref for the first star; Formisch registers it as the field's focus target. */
  firstRef?: (element: HTMLElement) => void;
  autofocus?: boolean;
  onFocus?: JSX.EventHandlerUnion<HTMLElement, FocusEvent>;
  onBlur?: JSX.EventHandlerUnion<HTMLElement, FocusEvent>;
  class?: string;
}

/** Must render inside a Kobalte Rating root. */
export function RatingStars(props: RatingStarsProps) {
  // Read once in the render scope: Formisch's ref getter captures its owner when read, and a ref prop that is a
  // conditional expression is never called by the Solid compiler, so the callback always exists and gates itself.
  const firstRef = props.firstRef;
  // Kobalte tabs to the star equal to ceil(value), so an empty rating (value 0) has no tab stop; star 1 takes it.
  const tabStop = () => Math.min(Math.max(Math.ceil(props.value), 1), props.max);
  return (
    <RatingPrimitive.Control class={cn("inline-flex items-center gap-0.5", props.class)}>
      <For each={Array.from({ length: props.max }, (_, index) => index + 1)}>
        {(number) => (
          <RatingPrimitive.Item
            ref={(element: HTMLElement) => {
              if (number === 1) firstRef?.(element);
            }}
            tabindex={props.disabled ? undefined : number === tabStop() ? 0 : -1}
            autofocus={number === 1 ? props.autofocus : undefined}
            onFocus={props.onFocus}
            onBlur={props.onBlur}
            class="rounded-sm text-muted-foreground/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[disabled]:opacity-42"
          >
            <RatingPrimitive.ItemLabel>
              {number === 1 ? "1 star" : `${number} stars`}
            </RatingPrimitive.ItemLabel>
            <RatingPrimitive.ItemControl class="relative block size-5">
              {(state) => (
                <>
                  <Star class="size-5" />
                  <span
                    class={cn(
                      "absolute inset-y-0 start-0 block overflow-hidden text-warning-foreground",
                      state.highlighted() ? (state.half() ? "w-1/2" : "w-full") : "w-0",
                    )}
                  >
                    <Star class="size-5 max-w-none" />
                  </span>
                </>
              )}
            </RatingPrimitive.ItemControl>
          </RatingPrimitive.Item>
        )}
      </For>
    </RatingPrimitive.Control>
  );
}

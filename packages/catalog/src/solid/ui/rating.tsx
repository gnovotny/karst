import * as RatingPrimitive from "@kobalte/core/rating";

import { cn } from "../lib/utils";
import { RatingStars } from "./rating-impl";

export interface RatingProps {
  /** Shown value from 0 to max; rounded to the nearest half star. A non-finite value shows no stars. */
  value: number;
  /** Number of stars. Defaults to 5. */
  max?: number;
  /** Accessible name. Defaults to "<value> out of <max>". */
  "aria-label"?: string;
  class?: string;
}

const Rating = (props: RatingProps) => {
  const max = () => props.max ?? 5;
  const shown = () =>
    Number.isFinite(props.value)
      ? Math.round(Math.min(Math.max(props.value, 0), max()) * 2) / 2
      : 0;
  return (
    <RatingPrimitive.Root
      class={cn("inline-flex", props.class)}
      value={shown()}
      allowHalf
      readOnly
      aria-label={props["aria-label"] ?? `${shown()} out of ${max()}`}
    >
      <RatingStars max={max()} value={shown()} />
    </RatingPrimitive.Root>
  );
};

export { Rating };

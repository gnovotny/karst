import { createNumberFormatter } from "@kobalte/core/i18n";
import * as StatisticPrimitive from "@kobalte/core/statistic";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { cn } from "../lib/utils";

type StatisticProps = {
  /** The label identifying the displayed value. */
  readonly label: string;
  /** The data value to display.
   * @binding
   */
  readonly value: string | number;
  /** An optional explanation below the label. */
  readonly description?: string;
  /** The change since the previous period, shown with an arrow in the change's direction. A positive number is an increase, a negative one a decrease, zero no change. */
  readonly delta?: number;
  /** How `delta` is formatted: `percent` (the default) reads it as a fraction, so 0.124 shows 12.4%; `number` shows the plain number. */
  readonly deltaFormat?: "percent" | "number";
  /** Makes a decrease good and an increase bad, for costs, churn or error rates. The arrow still shows the real direction. */
  readonly invert?: boolean;
  /** Draws the statistic in a bordered card. Without it the statistic has no frame. */
  readonly card?: boolean;
  readonly class?: string;
};

// Percent shows one decimal of the percentage (three decimals of the fraction); number shows two.
const DELTA_FORMATS = {
  percent: { options: { style: "percent", maximumFractionDigits: 1 }, scale: 1000 },
  number: { options: { maximumFractionDigits: 2 }, scale: 100 },
} as const satisfies Record<
  NonNullable<StatisticProps["deltaFormat"]>,
  { options: Intl.NumberFormatOptions; scale: number }
>;

// Good and bad colors by `data-direction`. The strings are literal so the style scan finds them.
const TREND_COLORS = {
  upIsGood:
    "text-muted-foreground data-[direction=increase]:text-success-foreground data-[direction=decrease]:text-error-foreground",
  downIsGood:
    "text-muted-foreground data-[direction=increase]:text-error-foreground data-[direction=decrease]:text-success-foreground",
} as const;

const ARROWS = {
  increase: "M12 19V5M5 12l7-7 7 7",
  decrease: "M12 5v14M19 12l-7 7-7-7",
  noChange: "M5 12h14",
} as const;

const direction = (delta: number): keyof typeof ARROWS =>
  delta > 0 ? "increase" : delta < 0 ? "decrease" : "noChange";

/**
 * A labeled value with an optional explanation and change, bare by default or in a bordered card.
 * A 13 px muted label, the value at 24/30 semibold with tabular digits, a muted line under it.
 * The card is Card's surface (14 px radius, no shadow) at LoadingState's stat padding. The delta
 * is a small toned row. A digit roll on the Value part is ruled for a later stage.
 */
const Statistic = (props: StatisticProps): JSX.Element => {
  const format = () => DELTA_FORMATS[props.deltaFormat ?? "percent"];
  const formatter = createNumberFormatter(() => format().options);
  const hasDelta = () => props.delta !== undefined && Number.isFinite(props.delta);
  // Rounded to the displayed precision first, so a delta that displays as 0 reads as no change.
  const delta = () => Math.round(props.delta! * format().scale) / format().scale;
  return (
    <StatisticPrimitive.Root
      class={cn(
        "flex flex-col gap-1",
        props.card && "w-full rounded-xl border bg-card p-4 text-card-foreground shadow-none",
        props.class,
      )}
    >
      <StatisticPrimitive.Label class="text-xs font-medium text-muted-foreground">
        {props.label}
      </StatisticPrimitive.Label>
      <StatisticPrimitive.Value class="text-2xl/7.5 font-semibold tracking-tight tabular-nums">
        {props.value}
      </StatisticPrimitive.Value>
      <Show when={props.description !== undefined}>
        <StatisticPrimitive.Description class="text-sm text-muted-foreground">
          {props.description}
        </StatisticPrimitive.Description>
      </Show>
      <Show when={hasDelta()}>
        <StatisticPrimitive.Trend
          value={delta()}
          formatOptions={format().options}
          class={cn(
            // Kobalte wraps the arrow and the number in one hidden span; it lays them out in a row.
            "flex text-xs font-medium tabular-nums [&>span]:flex [&>span]:items-center [&>span]:gap-1",
            props.invert ? TREND_COLORS.downIsGood : TREND_COLORS.upIsGood,
          )}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-3.5"
          >
            <path d={ARROWS[direction(delta())]} />
          </svg>
          {formatter().format(Math.abs(delta()))}
        </StatisticPrimitive.Trend>
      </Show>
    </StatisticPrimitive.Root>
  );
};

export { Statistic };
export type { StatisticProps };

import type { JSX } from "@solidjs/web";
import { createMemo, For } from "solid-js";

import type { TagHue } from "../../tag-palette";
import { cn } from "../lib/utils";
import { categoryBarLayout, type CategoryBarSegment } from "./category-bar-layout";

type CategoryBarProps = {
  /** The categories, each { label, value, color? }. A segment's width is its value's share of the total. `color` is a tag palette hue; without it the segment takes the hue of its position. */
  readonly segments: readonly CategoryBarSegment[];
  readonly class?: string;
};

// Literal class strings so the style scan finds them. The keys are `TAG_HUES`.
const FILL: Record<TagHue, string> = {
  blue: "bg-tag-blue-foreground",
  green: "bg-tag-green-foreground",
  amber: "bg-tag-amber-foreground",
  purple: "bg-tag-purple-foreground",
  teal: "bg-tag-teal-foreground",
  orange: "bg-tag-orange-foreground",
  pink: "bg-tag-pink-foreground",
  red: "bg-tag-red-foreground",
  gray: "bg-tag-gray-foreground",
};

const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

// Segments grow by share with a 2 px surface gap between them and a 4 px minimum, so a small share
// stays visible beside its legend row; each legend row leads with an 8 px dot in its segment's
// colour. A share change eases the widths over 200 ms; a zero segment leaves the bar.
/** One bar split into segments sized by value, with a legend of each segment's label and percentage. */
const CategoryBar = (props: CategoryBarProps): JSX.Element => {
  const layout = createMemo(() => categoryBarLayout(props.segments));
  return (
    <div class={cn("flex w-full flex-col gap-2", props.class)}>
      <div
        aria-hidden="true"
        class={cn(
          "flex h-2 w-full gap-0.5 overflow-hidden rounded-full",
          layout().every((segment) => segment.share === 0) && "bg-muted",
        )}
      >
        {/* Keyed by position, so a new layout updates each segment's element and its width eases. */}
        <For each={layout()} keyed={false}>
          {(segment) => (
            <div
              class={cn(
                "h-full min-w-1 basis-0 rounded-xs transition-[flex-grow] duration-200 ease-out",
                segment().share === 0 && "hidden",
                FILL[segment().hue],
              )}
              style={{ "flex-grow": String(segment().share) }}
            />
          )}
        </For>
      </div>
      <ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <For each={layout()}>
          {(segment) => (
            <li class="flex items-center gap-1.5">
              <span aria-hidden="true" class={cn("size-2 rounded-full", FILL[segment.hue])} />
              <span>{segment.label}</span>
              <span class="sr-only">: </span>
              <span class="tabular-nums text-muted-foreground">
                {percent.format(segment.share)}
              </span>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
};

export { CategoryBar };
export type { CategoryBarProps };

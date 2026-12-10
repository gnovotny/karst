// Probably derived from tremor-raw (Apache-2.0) through solid-ui; modified by Karst. See ../NOTICE.md.
import { Dynamic, type ComponentProps, type JSX } from "@solidjs/web";
import { For, merge, Show, omit } from "solid-js";

import { cn } from "../lib/utils";

// Kept consistent with the Stage 2 controls: 32 px bars in the secondary fill at the md radius,
// 14 px text with tabular values, the 1 px focus ring on a linked name, and the normal duration
// (160 ms ease-out) when a bar's width changes.

type Bar<T> = T & {
  value: number;
  name: JSX.Element;
  icon?: (props: ComponentProps<"svg">) => JSX.Element;
  href?: string;
  target?: string;
};

type SortOrder = "ascending" | "descending" | "none";

type ValueFormatter = (value: number) => string;

const defaultValueFormatter: ValueFormatter = (value: number) => value.toString();

type BarListProps<T> = ComponentProps<"div"> & {
  data: Bar<T>[];
  valueFormatter?: ValueFormatter;
  sortOrder?: SortOrder;
};

const BarList = <T,>(rawProps: BarListProps<T>) => {
  const props = merge(
    {
      valueFormatter: defaultValueFormatter,
      sortOrder: "descending" as SortOrder,
    },
    rawProps,
  );
  const others = omit(props, "class", "data", "valueFormatter", "sortOrder");

  const sortedData = () => {
    if (props.sortOrder === "none") {
      return props.data;
    }
    return props.data.sort((a, b) =>
      props.sortOrder === "ascending" ? a.value - b.value : b.value - a.value,
    );
  };

  const widths = () => {
    const maxValue = Math.max(...sortedData().map((item) => item.value), 0);
    return sortedData().map((item) =>
      item.value === 0 ? 0 : Math.max((item.value / maxValue) * 100, 2),
    );
  };

  return (
    // No aria-sort: ARIA allows it only on a column or row header, and axe reports it here.
    <div class={cn("flex flex-col gap-1.5 text-sm", props.class)} {...others}>
      <For each={sortedData()}>
        {(bar, idx) => {
          return (
            <div class="flex w-full items-center justify-between gap-6">
              <div class="min-w-0 grow">
                <div
                  class="flex h-8 items-center rounded-md bg-secondary px-2 transition-[width] duration-160 ease-out"
                  style={{
                    width: `${widths()[idx()]}%`,
                  }}
                >
                  <Show when={bar.icon}>
                    {(icon) => <Dynamic component={icon()} class="me-2 size-4 flex-none" />}
                  </Show>
                  <Show when={bar.href} fallback={<p class="truncate">{bar.name}</p>}>
                    {(href) => (
                      <a
                        href={href()}
                        target={bar.target ?? "_blank"}
                        rel="noreferrer"
                        class="truncate rounded-xs underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      >
                        {bar.name}
                      </a>
                    )}
                  </Show>
                </div>
              </div>
              <div class="flex items-center tabular-nums">{props.valueFormatter(bar.value)}</div>
            </div>
          );
        }}
      </For>
    </div>
  );
};

export { BarList };

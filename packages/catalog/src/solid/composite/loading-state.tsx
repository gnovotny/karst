import type { JSX } from "@solidjs/web";
import { For, Match, Switch } from "solid-js";

import { cn } from "../lib/utils";
import { Skeleton } from "../ui/skeleton";

type LoadingStateProps = {
  /** The shape of what is loading: table or list rows, a card grid, one statistic card, a record's field rows, a board of columns or a month of days. */
  readonly shape: "rows" | "cards" | "stat" | "detail" | "board" | "month";
  /** The status name screen readers announce; default "Loading...". */
  readonly label?: string;
  readonly class?: string;
};

const ROWS = [0, 1, 2, 3, 4];
const CARDS = [0, 1, 2, 3, 4, 5];
const DETAIL = [0, 1, 2, 3];
const COLUMNS = [3, 2, 1];
const MONTH = Array.from({ length: 35 }, (_, day) => day);

// Shapes: skeleton rows in a `role=status` list and six skeleton cards. The placeholder fades in
// only after a 360 ms grace
// (`animate-loading-in`, `theme.css`), so a fast answer shows nothing. Reduced motion keeps the delay
// and drops the fade.
/** A shape-matched skeleton for content that is loading, shown after a 360 ms grace. */
const LoadingState = (props: LoadingStateProps): JSX.Element => (
  <div
    role="status"
    aria-busy="true"
    data-slot="loading-state"
    data-shape={props.shape}
    class={cn("animate-loading-in", props.class)}
  >
    <span class="sr-only">{props.label ?? "Loading..."}</span>
    <Switch>
      <Match when={props.shape === "rows"}>
        <div class="flex flex-col gap-0.5">
          <For each={ROWS}>{() => <Skeleton class="h-10 rounded-md" />}</For>
        </div>
      </Match>
      <Match when={props.shape === "cards"}>
        <div class="grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-3">
          <For each={CARDS}>{() => <Skeleton class="h-28 rounded-xl" />}</For>
        </div>
      </Match>
      <Match when={props.shape === "stat"}>
        <div class="flex flex-col gap-2 rounded-xl border bg-card p-4">
          <Skeleton class="h-4 w-24" />
          <Skeleton class="h-7 w-32" />
        </div>
      </Match>
      <Match when={props.shape === "detail"}>
        <div class="divide-y rounded-xl border bg-card">
          <For each={DETAIL}>
            {() => (
              <div class="flex items-center justify-between gap-4 px-4 py-3">
                <Skeleton class="h-4 w-24" />
                <Skeleton class="h-4 w-40" />
              </div>
            )}
          </For>
        </div>
      </Match>
      <Match when={props.shape === "board"}>
        <div class="flex gap-3 overflow-hidden">
          <For each={COLUMNS}>
            {(cards) => (
              <div class="flex min-w-56 flex-1 basis-0 flex-col gap-2 rounded-xl border bg-secondary/40 p-2">
                <Skeleton class="m-1 h-4 w-20" />
                <For each={Array.from({ length: cards })}>
                  {() => <Skeleton class="h-16 rounded-xl" />}
                </For>
              </div>
            )}
          </For>
        </div>
      </Match>
      <Match when={props.shape === "month"}>
        <div class="grid grid-cols-7 gap-1">
          <For each={MONTH}>{() => <Skeleton class="h-24 rounded-lg" />}</For>
        </div>
      </Match>
    </Switch>
  </div>
);

export { LoadingState };
export type { LoadingStateProps };

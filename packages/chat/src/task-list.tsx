// The tasks of a turn's plan, drawn inside the turn's card (`ActivityCard`, `activity-list.tsx`).
// The card's title carries the plan's progress; each row here is one task with a mark for its state
// and its text.
//
// Karst tasks report no progress of their own and never fail, so a row has neither a progress
// badge nor a failed mark. Only the two keyframes live in the UI stylesheet
// (`scripts/gen-ui-style.mts`); every class string below is a static literal because that
// generator reads this source text.

import type { JSX } from "@solidjs/web";
import { createSignal, For, onSettled } from "solid-js";

import type { PlanItem, PlanItemState, TurnPlan } from "./plan";

/** The mark's accessible name per state. */
const MARK_NAME = {
  pending: "Not started",
  active: "In progress",
  done: "Done",
} as const satisfies Record<PlanItemState, string>;

/**
 * Geometry of the mark, in a 20-unit square centred on (10, 10). A ring of radius 8.75 with a
 * 2-unit stroke reaches 9.75 from the centre, a quarter unit inside the edge for antialiasing.
 * Rings that set `pathLength` measure 40 units round: the pending dashes split that into 16 dots
 * and the active arc covers a fixed quarter.
 */
const RING_RADIUS = 8.75;
const RING_UNITS = 40;

/** The rings stacked under the disc: one shows per state, the others sit at zero opacity. */
const RINGS: readonly { readonly class: string; readonly units?: number }[] = [
  // Pending: dotted.
  {
    class:
      "stroke-muted-foreground stroke-2 opacity-0 transition-opacity duration-150 [stroke-dasharray:1.25_1.25] group-data-[task-mark=pending]/mark:opacity-100 motion-reduce:transition-none",
    units: RING_UNITS,
  },
  // Active: a faint full track...
  {
    class:
      "stroke-border stroke-2 opacity-0 transition-opacity duration-150 group-data-[task-mark=active]/mark:opacity-100 motion-reduce:transition-none",
  },
  // ...under a quarter arc that the svg turns.
  {
    class:
      "stroke-foreground stroke-2 opacity-0 transition-opacity duration-150 [stroke-dasharray:10_30] [stroke-linecap:round] group-data-[task-mark=active]/mark:opacity-100 motion-reduce:transition-none",
    units: RING_UNITS,
  },
];

/** A row's identity across plan updates: its task id. */
const taskKey = (item: PlanItem): string => item.id;

/**
 * A plan's tasks, always shown, inset under the activity card's header icon; `flush` drops the
 * inset where no header icon sits beside them (the dock's turn columns).
 */
export function TaskList(props: {
  readonly plan: TurnPlan;
  readonly flush?: boolean;
}): JSX.Element {
  const shown = createPageVisibility();
  // Marks turn and labels pulse only on a shown page (and never under reduced motion, which the
  // classes handle).
  const flag = (on: boolean): "" | undefined => (on ? "" : undefined);
  return (
    <div
      class="group/tasks"
      data-task-list=""
      data-carried={flag(props.plan.carried)}
      data-moving={flag(shown())}
    >
      {/* Rows keyed by task id, so a re-sent plan updates rows in place. */}
      <ol class={["m-0 grid list-none pt-[7px]", props.flush === true ? "" : "pl-6"]}>
        <For each={props.plan.items} keyed={taskKey}>
          {(item) => <TaskRow task={item()} />}
        </For>
      </ol>
    </div>
  );
}

/** One task: a mark for its state and its text. */
function TaskRow(props: { readonly task: PlanItem }): JSX.Element {
  return (
    <li
      class="group/item flex min-w-0 items-start gap-[11px] py-[3px]"
      data-task-state={props.task.state}
    >
      <span class="inline-flex h-5 w-3.5 shrink-0 items-center">
        <TaskMark state={props.task.state} />
      </span>
      <span class="relative min-w-0 flex-1 text-sm leading-5 text-foreground transition-colors duration-[170ms] ease-[cubic-bezier(0.25,1,0.3,1)] group-data-[task-state=done]/item:text-muted-foreground group-data-[task-state=pending]/item:text-muted-foreground motion-reduce:transition-none">
        {/* A done task's strike line draws out from where the text starts. It is a background
            line on the inline label: a wrapped label's lines lay out as one strip, so the line
            grows through each line of text in reading order. Half the box is above the middle of
            the lowercase letters, about 0.1em in the fonts measured, so the line sits that lower. */}
        <span class="bg-[linear-gradient(currentColor,currentColor)] bg-size-[0%_1px] bg-position-[0_calc(50%+0.1em)] bg-no-repeat transition-[background-size] duration-[190ms] ease-[cubic-bezier(0.25,1,0.3,1)] group-data-[task-state=active]/item:inline-block group-data-[task-state=done]/item:bg-size-[100%_1px] motion-safe:group-data-moving/tasks:group-data-[task-state=active]/item:animate-[task-list-pulse_2s_ease-in-out_infinite] rtl:bg-position-[100%_calc(50%+0.1em)] motion-reduce:transition-none">
          {props.task.label}
        </span>
      </span>
    </li>
  );
}

/**
 * The task's mark, named for its state. All states share one drawing, so a change of state
 * cross-fades in place: dotted ring (pending), a quarter arc turning over a faint track (active),
 * a filled disc whose check draws in (done).
 */
export function TaskMark(props: { readonly state: PlanItemState }): JSX.Element {
  return (
    <svg
      role="img"
      aria-label={MARK_NAME[props.state]}
      data-task-mark={props.state}
      class="group/mark size-3.5 overflow-visible motion-safe:group-data-moving/tasks:data-[task-mark=active]:animate-[task-list-turn_1.2s_linear_infinite]"
      viewBox="0 0 20 20"
      fill="none"
    >
      {RINGS.map((ring) => (
        <circle class={ring.class} cx="10" cy="10" r={RING_RADIUS} pathLength={ring.units} />
      ))}
      <circle
        class="origin-center scale-50 fill-muted-foreground opacity-0 transition-[opacity,scale] duration-150 ease-[cubic-bezier(0.25,1,0.3,1)] [transform-box:fill-box] group-data-[task-mark=done]/mark:scale-100 group-data-[task-mark=done]/mark:opacity-100 motion-reduce:transition-none"
        r="10"
        cx="10"
        cy="10"
      />
      {/* After the disc fills, the check strokes from its short arm down to the bottom point and
          on up its long arm. */}
      <path
        class="stroke-background stroke-2 transition-[stroke-dashoffset] duration-[220ms] ease-[cubic-bezier(0.25,1,0.3,1)] [stroke-dasharray:1] [stroke-dashoffset:1] [stroke-linecap:round] [stroke-linejoin:round] group-data-[task-mark=done]/mark:delay-[90ms] group-data-[task-mark=done]/mark:[stroke-dashoffset:0] motion-reduce:transition-none"
        pathLength="1"
        d="M5.75 10.25 8.75 13.25 14.25 7"
      />
    </svg>
  );
}

/**
 * Whether the page is shown: false while the document is hidden, true with no document at all (a
 * server render). The getter reads the document each time; the listener only tells readers when
 * to read again.
 */
export function createPageVisibility(): () => boolean {
  const [changes, noteChange] = createSignal(0);
  onSettled(() => {
    if (typeof document === "undefined") return;
    const stop = new AbortController();
    document.addEventListener("visibilitychange", () => noteChange((count) => count + 1), {
      signal: stop.signal,
    });
    return () => stop.abort();
  });
  return () => {
    changes();
    return typeof document === "undefined" ? true : document.hidden !== true;
  };
}

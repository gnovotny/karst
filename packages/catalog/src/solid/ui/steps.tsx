import type { JSX } from "@solidjs/web";
import { createUniqueId, For, Show } from "solid-js";
import * as StepsPrimitive from "@kobalte/core/steps";

import { cn } from "../lib/utils";

export interface StepsItemData {
  title: JSX.Element;
  /** Shown under the title. */
  content?: JSX.Element;
}

export interface StepsProps {
  steps: readonly StepsItemData[];
  /**
   * Zero-based index of the active step: earlier steps are completed, later ones upcoming, and a value of
   * `steps.length` or more marks every step completed. Omit it for a static guide with no progress state.
   */
  current?: number;
  /** Defaults to "horizontal". */
  orientation?: "horizontal" | "vertical";
  class?: string;
}

// A state change eases in rather than snapping: colours fade, and the number gives way to the check
// mark by a crossfade with a slight scale.
const easing = "duration-300 ease-out motion-reduce:transition-none";

const stateClasses = {
  indicator:
    "data-[complete]:border-primary data-[complete]:bg-primary data-[complete]:text-primary-foreground data-[current]:border-primary data-[current]:text-primary data-[incomplete]:text-muted-foreground",
  title:
    "data-[complete]:text-foreground data-[current]:text-foreground data-[incomplete]:text-muted-foreground",
  separator: "data-[complete]:bg-primary",
};

// The list is a plain <ol>, not Kobalte's List: that is Tabs.List, whose key handlers would cancel Tab, arrows,
// Home, End and Escape typed inside step content. Item, Indicator, Separator and Content need only the Steps context.
const Steps = (props: StepsProps) => {
  const id = createUniqueId();
  const vertical = () => props.orientation === "vertical";
  const stated = () => props.current !== undefined;
  const status = (index: number) => {
    const current = props.current;
    if (current === undefined) return undefined;
    return index < current ? "completed" : index === current ? "current" : "upcoming";
  };
  return (
    <StepsPrimitive.Root
      id={id}
      count={props.steps.length}
      // Kobalte's item states are relative to this value; -1 leaves every step "incomplete".
      value={props.current ?? -1}
      orientation={props.orientation ?? "horizontal"}
      class={cn("w-full", props.class)}
    >
      <ol role="list" class={cn("flex", vertical() ? "flex-col" : "flex-row gap-4")}>
        <For each={props.steps}>
          {(step, index) => (
            <StepsPrimitive.Item
              as="li"
              index={index()}
              aria-current={status(index()) === "current" ? "step" : undefined}
              class={cn(
                "group/step grid gap-x-3",
                vertical()
                  ? "grid-cols-[auto_1fr]"
                  : "min-w-0 flex-1 grid-cols-[auto_auto_1fr] items-center",
              )}
            >
              <StepsPrimitive.Indicator
                class={cn(
                  "grid size-7 shrink-0 place-items-center rounded-full border border-input text-xs font-medium transition-colors *:col-start-1 *:row-start-1",
                  easing,
                  stated() ? stateClasses.indicator : "border-primary text-primary",
                )}
              >
                <span
                  aria-hidden="true"
                  class={cn(
                    "transition-[opacity,scale] group-data-[complete]/step:scale-50 group-data-[complete]/step:opacity-0",
                    easing,
                  )}
                >
                  {index() + 1}
                </span>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  class={cn(
                    "size-3.5 scale-50 opacity-0 transition-[opacity,scale] group-data-[complete]/step:scale-100 group-data-[complete]/step:opacity-100",
                    easing,
                  )}
                >
                  <path d="M5 12l5 5l10-10" />
                </svg>
              </StepsPrimitive.Indicator>
              <span
                id={`${id}-title-${index()}`}
                // Centred on the indicator, which is taller than one line of the title.
                class={cn(
                  "text-sm font-medium transition-colors",
                  vertical() && "self-center",
                  easing,
                  stated() && stateClasses.title,
                )}
              >
                {step.title}
                <Show when={status(index())}>
                  {(label) => <span class="sr-only"> ({label()})</span>}
                </Show>
              </span>
              <StepsPrimitive.Separator
                class={cn(
                  "bg-input transition-colors group-last/step:hidden",
                  easing,
                  vertical() ? "col-start-1 row-start-2 mx-auto my-1 min-h-4 w-px" : "ms-1 h-px",
                  stated() && stateClasses.separator,
                )}
              />
              <Show when={step.content}>
                <StepsPrimitive.Content
                  index={index()}
                  forceMount
                  aria-labelledby={`${id}-title-${index()}`}
                  class={cn(
                    "text-sm text-muted-foreground",
                    vertical() ? "col-start-2 row-start-2 pb-6" : "col-span-3 mt-2",
                  )}
                >
                  {step.content}
                </StepsPrimitive.Content>
              </Show>
            </StepsPrimitive.Item>
          )}
        </For>
      </ol>
    </StepsPrimitive.Root>
  );
};

export { Steps };

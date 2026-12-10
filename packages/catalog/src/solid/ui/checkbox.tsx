import type { JSX, ValidComponent } from "@solidjs/web";
import { children, Match, omit, Show, Switch } from "solid-js";

import * as CheckboxPrimitive from "@kobalte/core/checkbox";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { cn } from "../lib/utils";

type CheckboxRootProps<T extends ValidComponent = "div"> =
  CheckboxPrimitive.CheckboxRootProps<T> & { class?: string | undefined };

const Checkbox = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, CheckboxRootProps<T>>,
) => {
  // A name given to the checkbox goes on its input, the element a screen reader announces.
  const others = omit(
    props as CheckboxRootProps & { "aria-label"?: string },
    "class",
    "aria-label",
    "children",
  );
  // Children are the checkbox's visible label: Kobalte's label names the input and a click on it
  // toggles once. A `<label>` wrapped around the checkbox would toggle it twice (the label's click
  // and the root's own), so a click on the box would change nothing.
  const label = children(() => (props as { children?: JSX.Element }).children);
  return (
    <CheckboxPrimitive.Root
      class={cn("items-top group relative flex space-x-2", props.class)}
      {...others}
    >
      <CheckboxPrimitive.Input
        class="peer"
        aria-label={(props as { "aria-label"?: string })["aria-label"]}
      />
      <CheckboxPrimitive.Control class="size-4 shrink-0 rounded-xs border border-input bg-card dark:border-muted-foreground/40 group-data-[invalid=true]/field:border-destructive data-[disabled]:cursor-not-allowed data-[disabled]:opacity-42 peer-focus-visible:outline-none peer-focus-visible:ring-1 peer-focus-visible:ring-ring data-[checked]:border-none data-[indeterminate]:border-none data-[checked]:bg-primary data-[indeterminate]:bg-primary data-[checked]:text-primary-foreground data-[indeterminate]:text-primary-foreground">
        <CheckboxPrimitive.Indicator>
          <Switch>
            <Match when={!others.indeterminate}>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="size-4"
              >
                <path d="M5 12l5 5l10 -10" />
              </svg>
            </Match>
            <Match when={others.indeterminate}>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="size-4"
              >
                <path d="M5 12l14 0" />
              </svg>
            </Match>
          </Switch>
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Control>
      <Show when={label.toArray().length > 0}>
        <CheckboxPrimitive.Label class="cursor-pointer select-none leading-4 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-42">
          {label()}
        </CheckboxPrimitive.Label>
      </Show>
    </CheckboxPrimitive.Root>
  );
};

export { Checkbox };

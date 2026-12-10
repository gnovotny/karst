// Probably derived from tremor-raw (Apache-2.0) through solid-ui; modified by Karst. See ../NOTICE.md.
import type { ComponentProps } from "@solidjs/web";
import { merge, Show, omit, type Component } from "solid-js";

import { cn } from "../lib/utils";

// Kept consistent with Progress: an 8 px pill track in the secondary fill; a value change moves the
// bar over 160 ms ease-out.

type DeltaBarProps = ComponentProps<"div"> & {
  value: number;
  isIncreasePositive?: boolean;
};

const DeltaBar: Component<DeltaBarProps> = (rawProps) => {
  const props = merge(
    {
      isIncreasePositive: true,
    },
    rawProps,
  );
  const others = omit(props, "value", "isIncreasePositive", "class");

  const barColor = () =>
    (props.value > 0 && props.isIncreasePositive) || (props.value < 0 && !props.isIncreasePositive)
      ? "bg-success-foreground"
      : "bg-error-foreground";

  return (
    <div
      class={cn("relative flex h-2 w-full items-center rounded-full bg-secondary", props.class)}
      {...others}
    >
      <div class="flex h-full w-1/2 justify-end">
        <Show when={props.value < 0}>
          <div
            class={cn("rounded-s-full transition-[width] duration-160 ease-out", barColor())}
            style={{ width: `${Math.abs(props.value)}%` }}
          />
        </Show>
      </div>
      <div class={cn("z-10 h-4 w-1 rounded-full ring-2 ring-background", barColor())} />
      <div class="flex h-full w-1/2 justify-start">
        <Show when={props.value > 0}>
          <div
            class={cn("rounded-e-full transition-[width] duration-160 ease-out", barColor())}
            style={{ width: `${Math.abs(props.value)}%` }}
          />
        </Show>
      </div>
    </div>
  );
};

export { DeltaBar };
export type { DeltaBarProps };

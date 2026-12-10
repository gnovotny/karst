import type { ValidComponent } from "@solidjs/web";
import { omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as ToggleButtonPrimitive from "@kobalte/core/toggle-button";
import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";

import { cn } from "../lib/utils";

// Muted text that turns foreground over a faint translucent fill on hover; pressed wears the Tabs
// pill (the card surface, foreground text and a 1 px inset outline), so it never reads as hovered.
// 0.965 scale while held, 42 % opacity when disabled, the control heights.
const toggleVariants = cva(
  "inline-flex cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring active:scale-[0.965] disabled:pointer-events-none disabled:opacity-42 data-[pressed]:bg-card data-[pressed]:text-foreground data-[pressed]:shadow-[inset_0_0_0_1px_var(--color-input)] dark:data-[pressed]:bg-input dark:data-[pressed]:shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-foreground)_10%,transparent)] [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border border-transparent bg-transparent",
        outline: "border border-border bg-transparent",
      },
      size: {
        default: "h-9 px-3",
        sm: "h-8 px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 px-3",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ToggleButtonRootProps<T extends ValidComponent = "button"> =
  ToggleButtonPrimitive.ToggleButtonRootProps<T> &
    VariantProps<typeof toggleVariants> & { class?: string | undefined };

const Toggle = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, ToggleButtonRootProps<T>>,
) => {
  const others = omit(props as ToggleButtonRootProps, "class", "variant", "size");
  return (
    <ToggleButtonPrimitive.Root
      class={cn(toggleVariants({ variant: props.variant, size: props.size }), props.class)}
      {...others}
    />
  );
};

export type { ToggleButtonRootProps as ToggleProps };
export { toggleVariants, Toggle };

import type { Component } from "solid-js";
import { omit } from "solid-js";

import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

// A badge 23 px high: 13 px medium text, no focus ring (a badge is never interactive). The text
// sits in a span that ends in an ellipsis when the badge is narrower than it.
const badgeVariants = cva(
  "inline-flex h-[23px] w-fit min-w-0 max-w-full items-center justify-center overflow-hidden whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium transition-colors duration-140 ease-out [&_svg]:pointer-events-none [&_svg]:inline [&_svg:not([class*='size-'])]:size-3 [&_svg]:align-middle",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        outline: "border-input text-foreground",
        success: "border-transparent bg-success text-success-foreground",
        warning: "border-transparent bg-warning text-warning-foreground",
        error: "border-transparent bg-error text-error-foreground",
      },
      // Listed after `variant` so its classes win the merge in `cn`. The keys are `TAG_HUES`.
      color: {
        blue: "border-transparent bg-tag-blue text-tag-blue-foreground",
        green: "border-transparent bg-tag-green text-tag-green-foreground",
        amber: "border-transparent bg-tag-amber text-tag-amber-foreground",
        purple: "border-transparent bg-tag-purple text-tag-purple-foreground",
        teal: "border-transparent bg-tag-teal text-tag-teal-foreground",
        orange: "border-transparent bg-tag-orange text-tag-orange-foreground",
        pink: "border-transparent bg-tag-pink text-tag-pink-foreground",
        red: "border-transparent bg-tag-red text-tag-red-foreground",
        gray: "border-transparent bg-tag-gray text-tag-gray-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

type BadgeProps = LayoutProps<"div"> &
  VariantProps<typeof badgeVariants> & {
    /** Use a fully rounded badge outline. */
    round?: boolean;
  };

const Badge: Component<BadgeProps> = (props) => {
  const others = omit(props, "class", "variant", "color", "round", "children");
  return (
    <div
      class={cn(
        badgeVariants({ variant: props.variant, color: props.color }),
        props.round && "rounded-full",
        props.class,
      )}
      {...others}
    >
      <span class="min-w-0 truncate">{props.children}</span>
    </div>
  );
};

export type { BadgeProps };
export { Badge, badgeVariants };

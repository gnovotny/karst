import type { ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit } from "solid-js";

import * as AlertPrimitive from "@kobalte/core/alert";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

// The alert surface, shared with Callout (ruling Q3): a 12px-round card with 12px by 16px of
// padding and muted text; `destructive` is the danger tone, a wash with a danger border and icon.
// The title stays in the foreground and the description in secondary text, in every tone. A leading
// `svg` child is the icon, centred at the start.
const alertVariants = cva(
  "relative grid w-full gap-0.5 rounded-lg border px-4 py-3 text-muted-foreground [&>svg]:absolute [&>svg]:left-4 [&>svg]:top-1/2 [&>svg:not([class*='size-'])]:size-4 [&>svg]:-translate-y-1/2 [&>svg~*]:pl-7",
  {
    variants: {
      variant: {
        default: "border-border bg-card",
        destructive: "border-error bg-error text-error-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

type AlertRootProps<T extends ValidComponent = "div"> = AlertPrimitive.AlertRootProps<T> &
  VariantProps<typeof alertVariants> & { class?: string | undefined };

const Alert = <T extends ValidComponent = "div">(props: PolymorphicProps<T, AlertRootProps<T>>) => {
  const others = omit(props as AlertRootProps, "class", "variant");
  return (
    <AlertPrimitive.Root
      class={cn(alertVariants({ variant: props.variant }), props.class)}
      {...others}
    />
  );
};

const AlertTitle: Component<LayoutProps<"h5">> = (props) => {
  const others = omit(props, "class");
  return (
    <h5 class={cn("text-sm font-medium leading-[19px] text-foreground", props.class)} {...others} />
  );
};

const AlertDescription: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return <div class={cn("text-xs text-foreground/78", props.class)} {...others} />;
};

export { Alert, AlertTitle, AlertDescription };

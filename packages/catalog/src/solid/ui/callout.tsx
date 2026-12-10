// Probably derived from tremor-raw (Apache-2.0) through solid-ui; modified by Karst. See ../NOTICE.md.
import type { Component } from "solid-js";
import { omit } from "solid-js";

import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

// The Alert surface (ruling Q3, one look for both): `default` is the neutral tone, a card with
// muted text; a status tone washes the card in its colour (success at 48 percent) and colours the
// icon. The title stays in the foreground
// and the content reads in secondary text, in every tone. A leading `svg` child is the icon,
// centred at the start.
const calloutVariants = cva(
  "relative grid w-full gap-0.5 rounded-lg border px-4 py-3 text-muted-foreground [&>svg]:absolute [&>svg]:left-4 [&>svg]:top-1/2 [&>svg:not([class*='size-'])]:size-4 [&>svg]:-translate-y-1/2 [&>svg~*]:pl-7",
  {
    variants: {
      variant: {
        default: "border-border bg-card",
        success: "border-success bg-success/48 text-success-foreground",
        warning: "border-warning bg-warning text-warning-foreground",
        error: "border-error bg-error text-error-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

type CalloutProps = LayoutProps<"div"> & VariantProps<typeof calloutVariants>;

const Callout: Component<CalloutProps> = (props) => {
  const others = omit(props, "class", "variant");
  return <div class={cn(calloutVariants({ variant: props.variant }), props.class)} {...others} />;
};

const CalloutTitle: Component<LayoutProps<"h3">> = (props) => {
  const others = omit(props, "class");
  return (
    <h3 class={cn("text-sm font-medium leading-[19px] text-foreground", props.class)} {...others} />
  );
};

const CalloutContent: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return <div class={cn("text-xs text-foreground/78", props.class)} {...others} />;
};

export { Callout, CalloutTitle, CalloutContent };

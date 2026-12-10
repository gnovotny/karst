import type { Component } from "solid-js";
import { omit } from "solid-js";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

const Card: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return (
    <div
      class={cn("rounded-xl border bg-card text-card-foreground shadow-none", props.class)}
      {...others}
    />
  );
};

const CardHeader: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return <div class={cn("flex flex-col space-y-1.5 p-6", props.class)} {...others} />;
};

const CardTitle: Component<LayoutProps<"h3">> = (props) => {
  const others = omit(props, "class");
  return (
    <h3 class={cn("text-lg font-semibold leading-none tracking-tight", props.class)} {...others} />
  );
};

const CardDescription: Component<LayoutProps<"p">> = (props) => {
  const others = omit(props, "class");
  return <p class={cn("text-sm text-muted-foreground", props.class)} {...others} />;
};

const CardContent: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return <div class={cn("p-6 pt-0", props.class)} {...others} />;
};

const CardFooter: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return <div class={cn("flex items-center p-6 pt-0", props.class)} {...others} />;
};

export { Card, CardHeader, CardFooter, CardTitle, CardDescription, CardContent };

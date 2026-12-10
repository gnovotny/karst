import type { ComponentProps, JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { Show, omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as BreadcrumbPrimitive from "@kobalte/core/breadcrumbs";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

const Breadcrumb = BreadcrumbPrimitive.Root;

const BreadcrumbList: Component<LayoutProps<"ol">> = (props) => {
  const others = omit(props, "class");
  return (
    <ol
      class={cn(
        "flex flex-wrap items-center gap-1.5 break-words text-sm text-muted-foreground sm:gap-2.5",
        props.class,
      )}
      {...others}
    />
  );
};

const BreadcrumbItem: Component<LayoutProps<"li">> = (props) => {
  const others = omit(props, "class");
  return <li class={cn("inline-flex items-center gap-1.5", props.class)} {...others} />;
};

type BreadcrumbLinkProps<T extends ValidComponent = "a"> =
  BreadcrumbPrimitive.BreadcrumbsLinkProps<T> & { class?: string | undefined };

const BreadcrumbLink = <T extends ValidComponent = "a">(
  props: PolymorphicProps<T, BreadcrumbLinkProps<T>>,
) => {
  const others = omit(props as BreadcrumbLinkProps, "class");
  return (
    <BreadcrumbPrimitive.Link
      class={cn(
        "hover:text-foreground data-[current]:font-normal data-[current]:text-foreground",
        props.class,
      )}
      {...others}
    />
  );
};

type BreadcrumbSeparatorProps<T extends ValidComponent = "span"> =
  BreadcrumbPrimitive.BreadcrumbsSeparatorProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const BreadcrumbSeparator = <T extends ValidComponent = "span">(
  props: PolymorphicProps<T, BreadcrumbSeparatorProps<T>>,
) => {
  const others = omit(props as BreadcrumbSeparatorProps, "class", "children");
  return (
    <BreadcrumbPrimitive.Separator
      class={cn("[&>svg:not([class*='size-'])]:size-3.5", props.class)}
      {...others}
    >
      <Show
        when={props.children}
        fallback={
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M9 6l6 6l-6 6" />
          </svg>
        }
      >
        {props.children}
      </Show>
    </BreadcrumbPrimitive.Separator>
  );
};

const BreadcrumbEllipsis: Component<ComponentProps<"span">> = (props) => {
  const others = omit(props, "class");
  return (
    <span class={cn("flex size-9 items-center justify-center", props.class)} {...others}>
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
        <path d="M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />
        <path d="M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />
        <path d="M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0" />
      </svg>
      <span class="sr-only">More</span>
    </span>
  );
};

export {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbSeparator,
  BreadcrumbEllipsis,
};

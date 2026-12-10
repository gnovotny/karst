import type { JSX, ValidComponent } from "@solidjs/web";
import { merge, omit } from "solid-js";

import * as AccordionPrimitive from "@kobalte/core/accordion";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { cn } from "../lib/utils";

const Accordion = AccordionPrimitive.Root;

type AccordionItemProps = AccordionPrimitive.AccordionItemProps & {
  class?: string | undefined;
};

const AccordionItem = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, AccordionItemProps>,
) => {
  const others = omit(props as AccordionItemProps, "class");
  return <AccordionPrimitive.Item class={cn("border-b", props.class)} {...others} />;
};

type AccordionTriggerProps<T extends ValidComponent = "button"> =
  AccordionPrimitive.AccordionTriggerProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const AccordionTrigger = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, AccordionTriggerProps<T>>,
) => {
  const others = omit(props as AccordionTriggerProps, "class", "children");
  return (
    <AccordionPrimitive.Header class="flex">
      <AccordionPrimitive.Trigger
        class={cn(
          "flex flex-1 cursor-pointer items-center justify-between rounded-sm py-4 text-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-42 disabled:hover:no-underline [&[data-expanded]>svg]:rotate-180",
          props.class,
        )}
        {...others}
      >
        {props.children}
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out"
        >
          <path d="M6 9l6 6l6 -6" />
        </svg>
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  );
};

/** How long closing content stays mounted; the `accordion-up` animation's length. */
const ACCORDION_CONTENT_EXIT_MS = 200;

type AccordionContentProps<T extends ValidComponent = "div"> =
  AccordionPrimitive.AccordionContentProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const AccordionContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, AccordionContentProps<T>>,
) => {
  const merged = merge({ exitDuration: ACCORDION_CONTENT_EXIT_MS }, props as AccordionContentProps);
  const others = omit(merged, "class", "children");
  // Height over 200 ms in both directions: closing content stays mounted for the length of its
  // animation, which Kobalte otherwise cuts by unmounting at once. Kobalte passes
  // `exitDuration` on to its collapsible content but leaves it out of the accordion's types.
  return (
    <AccordionPrimitive.Content
      class={cn(
        "overflow-hidden text-sm data-[closed]:h-0 data-[expanded]:animate-accordion-down data-[closed]:animate-accordion-up",
        props.class,
      )}
      {...others}
    >
      <div class="pb-4 pt-0">{props.children}</div>
    </AccordionPrimitive.Content>
  );
};

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent };

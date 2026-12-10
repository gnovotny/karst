import type { JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit, untrack } from "solid-js";

import { mergeRefs } from "@solid-primitives/refs";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as PopoverPrimitive from "@kobalte/core/popover";

import { createFocusReturn } from "../lib/focus-return";
import { cn, TOP_LAYER } from "../lib/utils";

const Popover: Component<PopoverPrimitive.PopoverRootProps> = (props) => {
  return <PopoverPrimitive.Root gutter={4} {...props} />;
};

type PopoverTriggerProps<T extends ValidComponent = "button"> =
  PopoverPrimitive.PopoverTriggerProps<T>;

/** Kobalte's trigger with an id, which names a content that has no PopoverTitle. */
const PopoverTrigger = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, PopoverTriggerProps<T>>,
) => {
  const context = PopoverPrimitive.usePopoverContext();
  return (
    <PopoverPrimitive.Trigger
      id={context.generateId("trigger")}
      {...(props as PopoverTriggerProps)}
    />
  );
};

type PopoverContentProps<T extends ValidComponent = "div"> =
  PopoverPrimitive.PopoverContentProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

// The surface and entry are Select's list's (see select.tsx). Kobalte unmounts a closed popover at
// once, so there is no exit animation. Under reduced motion the theme's global rule cuts the entry
// to 0.01 ms.
const PopoverContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, PopoverContentProps<T>>,
) => {
  const others = omit(props as PopoverContentProps, "class", "ref", "children", "onCloseAutoFocus");
  const context = PopoverPrimitive.usePopoverContext();
  const focus = createFocusReturn({
    trigger: context.triggerRef,
    onCloseAutoFocus: () => (props as PopoverContentProps).onCloseAutoFocus,
  });
  // Kobalte moves focus only for a modal popover. A non-modal one would leave focus on whatever held
  // it, and that element (a text field, a tab list) can handle Escape before the popover does, so
  // focus moves into the content on open.
  const opened = (element: HTMLElement) => {
    if (untrack(context.isModal)) return;
    queueMicrotask(() => {
      if (element.isConnected && !element.contains(element.ownerDocument.activeElement))
        element.focus({ preventScroll: true });
    });
  };
  // The content is a dialog and needs a name: its PopoverTitle, else its trigger's text.
  const named = props as { "aria-label"?: string; "aria-labelledby"?: string };
  const labelledBy = (): string | undefined =>
    named["aria-label"] === undefined
      ? (named["aria-labelledby"] ?? context.titleId() ?? (context.triggerRef()?.id || undefined))
      : named["aria-labelledby"];
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        class={cn(
          "z-50 w-72 origin-[var(--kb-popover-content-transform-origin)] rounded-[calc(var(--radius)-1px)] bg-popover p-[11px] text-popover-foreground ring-1 ring-input dark:shadow-md outline-none animate-in fade-in-0 zoom-in-[0.96] slide-in-from-top-[6px] duration-120 ease-out",
          props.class,
        )}
        {...TOP_LAYER}
        onCloseAutoFocus={focus.onCloseAutoFocus}
        {...others}
        aria-labelledby={labelledBy()}
        ref={mergeRefs(opened, (props as { ref?: (element: HTMLElement) => void }).ref)}
      >
        <focus.Marker />
        {props.children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
};

type PopoverTitleProps<T extends ValidComponent = "h3"> = PopoverPrimitive.PopoverTitleProps<T> & {
  class?: string | undefined;
};

/** The popover's heading; it names the content. */
const PopoverTitle = <T extends ValidComponent = "h3">(
  props: PolymorphicProps<T, PopoverTitleProps<T>>,
) => {
  const others = omit(props as PopoverTitleProps, "class");
  return (
    <PopoverPrimitive.Title
      as="h3"
      class={cn("text-sm font-medium leading-5", props.class)}
      {...others}
    />
  );
};

type PopoverDescriptionProps<T extends ValidComponent = "p"> =
  PopoverPrimitive.PopoverDescriptionProps<T> & { class?: string | undefined };

/** Supporting text; it describes the content. */
const PopoverDescription = <T extends ValidComponent = "p">(
  props: PolymorphicProps<T, PopoverDescriptionProps<T>>,
) => {
  const others = omit(props as PopoverDescriptionProps, "class");
  return (
    <PopoverPrimitive.Description
      class={cn("text-sm text-muted-foreground", props.class)}
      {...others}
    />
  );
};

export { Popover, PopoverTrigger, PopoverContent, PopoverTitle, PopoverDescription };

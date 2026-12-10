import type { JSX, ValidComponent } from "@solidjs/web";
import { omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as SelectPrimitive from "@kobalte/core/select";
import { cva } from "class-variance-authority";

import { cn, TOP_LAYER } from "../lib/utils";

// The list opens 5 px below the trigger. It is at
// least the trigger's width through SelectContent's min-width, not `sameWidth`: a fixed width under
// a narrower trigger would overhang its positioner, and flip and shift would not see the overhang.
const Select = <Option, OptGroup = never, T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SelectPrimitive.SelectRootProps<Option, OptGroup, T>>,
) => <SelectPrimitive.Root gutter={5} placement="bottom" {...props} />;
const SelectValue = SelectPrimitive.Value;
const SelectHiddenSelect = SelectPrimitive.HiddenSelect;

type SelectTriggerProps<T extends ValidComponent = "button"> =
  SelectPrimitive.SelectTriggerProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const SelectTrigger = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, SelectTriggerProps<T>>,
) => {
  const others = omit(props as SelectTriggerProps, "class", "children");
  return (
    <SelectPrimitive.Trigger
      class={cn(
        "flex h-9 w-full min-w-0 items-center justify-between gap-[5px] rounded-md border border-input bg-transparent py-2 pl-[11px] pr-2 text-left text-sm dark:shadow-xs enabled:hover:bg-accent data-[expanded]:bg-accent focus-visible:border-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-42 data-[invalid]:border-destructive data-[invalid]:focus-visible:ring-1 data-[invalid]:focus-visible:ring-ring group-data-[invalid=true]/field:border-destructive group-data-[invalid=true]/field:focus-visible:border-destructive group-data-[invalid=true]/field:focus-visible:ring-1 group-data-[invalid=true]/field:focus-visible:ring-ring [&>span]:min-w-0 [&>span]:truncate [&>[data-placeholder-shown]]:text-muted-foreground",
        props.class,
      )}
      {...others}
    >
      {props.children}
      <SelectPrimitive.Icon
        as="svg"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="size-4 shrink-0 text-muted-foreground"
      >
        <path d="M8 9l4 -4l4 4" />
        <path d="M16 15l-4 4l-4 -4" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
};

type SelectContentProps<T extends ValidComponent = "div"> =
  SelectPrimitive.SelectContentProps<T> & { class?: string | undefined };

// The list enters with a fade, a 96% scale and a 6 px drop over 120 ms. Kobalte unmounts a closed
// list at once, so there is no exit animation. Under reduced motion the theme's global rule cuts
// the entry to 0.01 ms.
const SelectContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SelectContentProps<T>>,
) => {
  const others = omit(props as SelectContentProps, "class");
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        class={cn(
          "relative z-50 min-w-[max(8rem,var(--kb-popper-anchor-width))] overflow-hidden rounded-[calc(var(--radius)-1px)] bg-popover text-popover-foreground ring-1 ring-input dark:shadow-md outline-none origin-[var(--kb-select-content-transform-origin)] animate-in fade-in-0 zoom-in-[0.96] slide-in-from-top-[6px] duration-120 ease-out",
          props.class,
        )}
        {...TOP_LAYER}
        {...others}
      >
        <SelectPrimitive.Listbox class="m-0 p-1" />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
};

type SelectItemProps<T extends ValidComponent = "li"> = SelectPrimitive.SelectItemProps<T> & {
  class?: string | undefined;
  children?: JSX.Element;
  /** A line under the label, the option's accessible description. */
  description?: JSX.Element;
};

const SelectItem = <T extends ValidComponent = "li">(
  props: PolymorphicProps<T, SelectItemProps<T>>,
) => {
  const others = omit(props as SelectItemProps, "class", "children", "description");
  return (
    <SelectPrimitive.Item
      class={cn(
        "relative mt-0 flex w-full cursor-default select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-xs outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-42",
        props.class,
      )}
      {...others}
    >
      <SelectPrimitive.ItemIndicator class="absolute right-2 flex size-3.5 items-center justify-center">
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
          <path stroke="none" d="M0 0h24v24H0z" fill="none" />
          <path d="M5 12l5 5l10 -10" />
        </svg>
      </SelectPrimitive.ItemIndicator>
      {props.description === undefined ? (
        <SelectPrimitive.ItemLabel>{props.children}</SelectPrimitive.ItemLabel>
      ) : (
        <span class="min-w-0 break-words">
          <SelectPrimitive.ItemLabel>{props.children}</SelectPrimitive.ItemLabel>
          <SelectPrimitive.ItemDescription class="text-muted-foreground">
            {props.description}
          </SelectPrimitive.ItemDescription>
        </span>
      )}
    </SelectPrimitive.Item>
  );
};

const labelVariants = cva(
  "text-xs font-medium peer-disabled:cursor-not-allowed peer-disabled:opacity-70",
  {
    variants: {
      variant: {
        label: "",
        description: "font-normal text-muted-foreground",
        error: "font-normal text-destructive",
      },
    },
    defaultVariants: {
      variant: "label",
    },
  },
);

type SelectLabelProps<T extends ValidComponent = "label"> = SelectPrimitive.SelectLabelProps<T> & {
  class?: string | undefined;
};

const SelectLabel = <T extends ValidComponent = "label">(
  props: PolymorphicProps<T, SelectLabelProps<T>>,
) => {
  const others = omit(props as SelectLabelProps, "class");
  return <SelectPrimitive.Label class={cn(labelVariants(), props.class)} {...others} />;
};

type SelectDescriptionProps = SelectPrimitive.SelectDescriptionProps & {
  class?: string | undefined;
};

const SelectDescription = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SelectDescriptionProps>,
) => {
  const others = omit(props as SelectDescriptionProps, "class");
  return (
    <SelectPrimitive.Description
      class={cn(labelVariants({ variant: "description" }), props.class)}
      {...others}
    />
  );
};

type SelectErrorMessageProps<T extends ValidComponent = "div"> =
  SelectPrimitive.SelectErrorMessageProps<T> & {
    class?: string | undefined;
  };

const SelectErrorMessage = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SelectErrorMessageProps<T>>,
) => {
  const others = omit(props as SelectErrorMessageProps, "class");
  return (
    <SelectPrimitive.ErrorMessage
      class={cn(labelVariants({ variant: "error" }), props.class)}
      {...others}
    />
  );
};

export {
  Select,
  SelectValue,
  SelectHiddenSelect,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectDescription,
  SelectErrorMessage,
};

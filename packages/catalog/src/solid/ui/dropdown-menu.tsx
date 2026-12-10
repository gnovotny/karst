import type { JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit } from "solid-js";

import * as DropdownMenuPrimitive from "@kobalte/core/dropdown-menu";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { createFocusReturn } from "../lib/focus-return";
import { cn, TOP_LAYER } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

// The panel, rows and entry are the context menu's. Kobalte unmounts a closed menu at once, so
// there is no exit animation; under reduced motion the theme's global rule cuts the entry to
// 0.01 ms.

const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
const DropdownMenuPortal = DropdownMenuPrimitive.Portal;
const DropdownMenuSub = DropdownMenuPrimitive.Sub;
const DropdownMenuGroup = DropdownMenuPrimitive.Group;
const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;

const DropdownMenu: Component<DropdownMenuPrimitive.DropdownMenuRootProps> = (props) => {
  return <DropdownMenuPrimitive.Root gutter={4} {...props} />;
};

type DropdownMenuContentProps<T extends ValidComponent = "div"> =
  DropdownMenuPrimitive.DropdownMenuContentProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const DropdownMenuContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DropdownMenuContentProps<T>>,
) => {
  const rest = omit(
    props as DropdownMenuContentProps,
    "class",
    "ref",
    "children",
    "onCloseAutoFocus",
  );
  let content: HTMLElement | undefined;
  const focus = createFocusReturn({
    // Kobalte labels the menu with its trigger's id.
    trigger: () => {
      const id = content?.getAttribute("aria-labelledby");
      return id == null ? null : document.getElementById(id);
    },
    onCloseAutoFocus: () => (props as DropdownMenuContentProps).onCloseAutoFocus,
  });
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        ref={[
          (element: HTMLElement) => {
            content = element;
          },
          (props as DropdownMenuContentProps).ref,
        ]}
        class={cn(
          "z-50 min-w-[188px] max-w-[min(284px,calc(100vw-1rem))] overflow-hidden rounded-[calc(var(--radius)+5px)] bg-popover p-[5px] text-popover-foreground outline-none ring-1 ring-foreground/12 dark:shadow-[0_4px_8px_-1px_rgb(0_0_0/0.42),0_2px_4px_-2px_rgb(0_0_0/0.42)] origin-[var(--kb-menu-content-transform-origin)] animate-in fade-in-0 zoom-in-[0.96] duration-160 ease-[cubic-bezier(0.18,1,0.32,1)]",
          props.class,
        )}
        onCloseAutoFocus={focus.onCloseAutoFocus}
        {...TOP_LAYER}
        {...rest}
      >
        <focus.Marker />
        {(props as DropdownMenuContentProps).children}
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
};

type DropdownMenuItemProps<T extends ValidComponent = "div"> =
  DropdownMenuPrimitive.DropdownMenuItemProps<T> & {
    class?: string | undefined;
  };

const DropdownMenuItem = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DropdownMenuItemProps<T>>,
) => {
  const rest = omit(props as DropdownMenuItemProps, "class");
  return (
    <DropdownMenuPrimitive.Item
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] px-[9px] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground",
        props.class,
      )}
      {...rest}
    />
  );
};

const DropdownMenuShortcut: Component<LayoutProps<"span">> = (props) => {
  const rest = omit(props, "class");
  return (
    <span class={cn("ml-auto pl-[14px] text-xs text-muted-foreground", props.class)} {...rest} />
  );
};

const DropdownMenuLabel: Component<
  LayoutProps<"div"> & {
    /** Indent the label to align with menu items containing an icon. */
    inset?: boolean;
  }
> = (props) => {
  const rest = omit(props, "class", "inset");
  return (
    <div
      class={cn(
        "px-[9px] py-[5px] text-xs text-muted-foreground",
        props.inset && "pl-8",
        props.class,
      )}
      {...rest}
    />
  );
};

type DropdownMenuSeparatorProps<T extends ValidComponent = "hr"> =
  DropdownMenuPrimitive.DropdownMenuSeparatorProps<T> & {
    class?: string | undefined;
  };

const DropdownMenuSeparator = <T extends ValidComponent = "hr">(
  props: PolymorphicProps<T, DropdownMenuSeparatorProps<T>>,
) => {
  const rest = omit(props as DropdownMenuSeparatorProps, "class");
  return (
    <DropdownMenuPrimitive.Separator
      class={cn("-mx-[5px] my-[5px] h-px border-0 bg-border", props.class)}
      {...rest}
    />
  );
};

type DropdownMenuSubTriggerProps<T extends ValidComponent = "div"> =
  DropdownMenuPrimitive.DropdownMenuSubTriggerProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const DropdownMenuSubTrigger = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DropdownMenuSubTriggerProps<T>>,
) => {
  const rest = omit(props as DropdownMenuSubTriggerProps, "class", "children");
  return (
    <DropdownMenuPrimitive.SubTrigger
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] px-[9px] text-base outline-none focus:bg-accent focus:text-accent-foreground aria-expanded:bg-accent data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground",
        props.class,
      )}
      {...rest}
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
        class="ml-auto size-4"
      >
        <path d="M9 6l6 6l-6 6" />
      </svg>
    </DropdownMenuPrimitive.SubTrigger>
  );
};

type DropdownMenuSubContentProps<T extends ValidComponent = "div"> =
  DropdownMenuPrimitive.DropdownMenuSubContentProps<T> & {
    class?: string | undefined;
  };

const DropdownMenuSubContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DropdownMenuSubContentProps<T>>,
) => {
  const rest = omit(props as DropdownMenuSubContentProps, "class");
  return (
    <DropdownMenuPrimitive.SubContent
      class={cn(
        "z-50 min-w-[188px] max-w-[min(284px,calc(100vw-1rem))] overflow-hidden rounded-[calc(var(--radius)+5px)] bg-popover p-[5px] text-popover-foreground outline-none ring-1 ring-foreground/12 dark:shadow-[0_4px_8px_-1px_rgb(0_0_0/0.42),0_2px_4px_-2px_rgb(0_0_0/0.42)] origin-[var(--kb-menu-content-transform-origin)] animate-in fade-in-0 zoom-in-[0.96] duration-180 ease-[cubic-bezier(0.3,0.74,0,1)]",
        props.class,
      )}
      {...rest}
    />
  );
};

type DropdownMenuCheckboxItemProps<T extends ValidComponent = "div"> =
  DropdownMenuPrimitive.DropdownMenuCheckboxItemProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const DropdownMenuCheckboxItem = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DropdownMenuCheckboxItemProps<T>>,
) => {
  const rest = omit(props as DropdownMenuCheckboxItemProps, "class", "children");
  return (
    <DropdownMenuPrimitive.CheckboxItem
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] pl-8 pr-[9px] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground",
        props.class,
      )}
      {...rest}
    >
      <span class="absolute left-[9px] flex size-4 items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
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
            <path d="M5 12l5 5l10 -10" />
          </svg>
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {props.children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
};

type DropdownMenuGroupLabelProps<T extends ValidComponent = "span"> =
  DropdownMenuPrimitive.DropdownMenuGroupLabelProps<T> & {
    class?: string | undefined;
  };

const DropdownMenuGroupLabel = <T extends ValidComponent = "span">(
  props: PolymorphicProps<T, DropdownMenuGroupLabelProps<T>>,
) => {
  const rest = omit(props as DropdownMenuGroupLabelProps, "class");
  return (
    <DropdownMenuPrimitive.GroupLabel
      class={cn("block px-[9px] py-[5px] text-xs text-muted-foreground", props.class)}
      {...rest}
    />
  );
};

type DropdownMenuRadioItemProps<T extends ValidComponent = "div"> =
  DropdownMenuPrimitive.DropdownMenuRadioItemProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const DropdownMenuRadioItem = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DropdownMenuRadioItemProps<T>>,
) => {
  const rest = omit(props as DropdownMenuRadioItemProps, "class", "children");
  return (
    <DropdownMenuPrimitive.RadioItem
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] pl-8 pr-[9px] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground",
        props.class,
      )}
      {...rest}
    >
      <span class="absolute left-[9px] flex size-4 items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-2 fill-current"
          >
            <path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0" />
          </svg>
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {props.children}
    </DropdownMenuPrimitive.RadioItem>
  );
};

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuPortal,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuGroupLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
};

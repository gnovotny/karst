import type { JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit } from "solid-js";

import * as MenubarPrimitive from "@kobalte/core/menubar";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { cn, TOP_LAYER } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

// The menubar's menus take the context menu's panel, rows and entry, so every catalog menu looks
// and moves the same; there is no exit animation, as Kobalte unmounts a closed menu.

const MenubarGroup = MenubarPrimitive.Group;
const MenubarPortal = MenubarPrimitive.Portal;
const MenubarSub = MenubarPrimitive.Sub;
const MenubarRadioGroup = MenubarPrimitive.RadioGroup;

type MenubarRootProps<T extends ValidComponent = "div"> = MenubarPrimitive.MenubarRootProps<T> & {
  class?: string | undefined;
};

const Menubar = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, MenubarRootProps<T>>,
) => {
  const others = omit(props as MenubarRootProps, "class");
  return (
    <MenubarPrimitive.Root
      class={cn("flex h-9 items-center space-x-1 rounded-md border bg-card p-1", props.class)}
      {...others}
    />
  );
};

const MenubarMenu: Component<MenubarPrimitive.MenubarMenuProps> = (props) => {
  return <MenubarPrimitive.Menu gutter={8} {...props} />;
};

type MenubarTriggerProps<T extends ValidComponent = "button"> =
  MenubarPrimitive.MenubarTriggerProps<T> & { class?: string | undefined };

const MenubarTrigger = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, MenubarTriggerProps<T>>,
) => {
  const others = omit(props as MenubarTriggerProps, "class");
  return (
    <MenubarPrimitive.Trigger
      class={cn(
        "flex cursor-default select-none items-center rounded-sm px-3 py-1.5 text-sm font-medium outline-none focus:bg-accent focus:text-accent-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground",
        props.class,
      )}
      {...others}
    />
  );
};

type MenubarContentProps<T extends ValidComponent = "div"> =
  MenubarPrimitive.MenubarContentProps<T> & { class?: string | undefined };

const MenubarContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, MenubarContentProps<T>>,
) => {
  const others = omit(props as MenubarContentProps, "class");
  return (
    <MenubarPrimitive.Portal>
      <MenubarPrimitive.Content
        class={cn(
          "z-50 min-w-[188px] max-w-[min(284px,calc(100vw-1rem))] overflow-hidden rounded-[calc(var(--radius)+5px)] bg-popover p-[5px] text-popover-foreground outline-none ring-1 ring-foreground/12 dark:shadow-[0_4px_8px_-1px_rgb(0_0_0/0.42),0_2px_4px_-2px_rgb(0_0_0/0.42)] origin-[var(--kb-menu-content-transform-origin)] animate-in fade-in-0 zoom-in-[0.96] duration-160 ease-[cubic-bezier(0.18,1,0.32,1)]",
          props.class,
        )}
        {...TOP_LAYER}
        {...others}
      />
    </MenubarPrimitive.Portal>
  );
};

type MenubarSubTriggerProps<T extends ValidComponent = "div"> =
  MenubarPrimitive.MenubarSubTriggerProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
    inset?: boolean;
  };

const MenubarSubTrigger = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, MenubarSubTriggerProps<T>>,
) => {
  const others = omit(props as MenubarSubTriggerProps, "class", "children", "inset");
  return (
    <MenubarPrimitive.SubTrigger
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground px-[9px] aria-expanded:bg-accent",
        props.inset && "pl-8",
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
        class="ml-auto size-4"
      >
        <path d="M9 6l6 6l-6 6" />
      </svg>
    </MenubarPrimitive.SubTrigger>
  );
};

type MenubarSubContentProps<T extends ValidComponent = "div"> =
  MenubarPrimitive.MenubarSubContentProps<T> & {
    class?: string | undefined;
  };

const MenubarSubContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, MenubarSubContentProps<T>>,
) => {
  const others = omit(props as MenubarSubContentProps, "class");
  return (
    <MenubarPrimitive.Portal>
      <MenubarPrimitive.SubContent
        class={cn(
          "z-50 min-w-[188px] max-w-[min(284px,calc(100vw-1rem))] overflow-hidden rounded-[calc(var(--radius)+5px)] bg-popover p-[5px] text-popover-foreground outline-none ring-1 ring-foreground/12 dark:shadow-[0_4px_8px_-1px_rgb(0_0_0/0.42),0_2px_4px_-2px_rgb(0_0_0/0.42)] origin-[var(--kb-menu-content-transform-origin)] animate-in fade-in-0 zoom-in-[0.96] duration-180 ease-[cubic-bezier(0.3,0.74,0,1)]",
          props.class,
        )}
        {...TOP_LAYER}
        {...others}
      />
    </MenubarPrimitive.Portal>
  );
};

type MenubarItemProps<T extends ValidComponent = "div"> = MenubarPrimitive.MenubarItemProps<T> & {
  class?: string | undefined;
  inset?: boolean;
};

const MenubarItem = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, MenubarItemProps<T>>,
) => {
  const others = omit(props as MenubarItemProps, "class", "inset");
  return (
    <MenubarPrimitive.Item
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground px-[9px]",
        props.inset && "pl-8",
        props.class,
      )}
      {...others}
    />
  );
};

type MenubarCheckboxItemProps<T extends ValidComponent = "div"> =
  MenubarPrimitive.MenubarCheckboxItemProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const MenubarCheckboxItem = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, MenubarCheckboxItemProps<T>>,
) => {
  const others = omit(props as MenubarCheckboxItemProps, "class", "children");
  return (
    <MenubarPrimitive.CheckboxItem
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground pl-8 pr-[9px]",
        props.class,
      )}
      {...others}
    >
      <span class="absolute left-[9px] flex size-4 items-center justify-center">
        <MenubarPrimitive.ItemIndicator>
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
        </MenubarPrimitive.ItemIndicator>
      </span>
      {props.children}
    </MenubarPrimitive.CheckboxItem>
  );
};

type MenubarRadioItemProps<T extends ValidComponent = "div"> =
  MenubarPrimitive.MenubarRadioItemProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const MenubarRadioItem = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, MenubarRadioItemProps<T>>,
) => {
  const others = omit(props as MenubarRadioItemProps, "class", "children");
  return (
    <MenubarPrimitive.RadioItem
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground pl-8 pr-[9px]",
        props.class,
      )}
      {...others}
    >
      <span class="absolute left-[9px] flex size-4 items-center justify-center">
        <MenubarPrimitive.ItemIndicator>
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
        </MenubarPrimitive.ItemIndicator>
      </span>
      {props.children}
    </MenubarPrimitive.RadioItem>
  );
};

type MenubarItemLabelProps<T extends ValidComponent = "div"> =
  MenubarPrimitive.MenubarItemLabelProps<T> & {
    class?: string | undefined;
    inset?: boolean;
  };

const MenubarItemLabel = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, MenubarItemLabelProps<T>>,
) => {
  const others = omit(props as MenubarItemLabelProps, "class", "inset");
  return (
    <MenubarPrimitive.ItemLabel
      class={cn(
        "block px-[9px] py-[5px] text-xs text-muted-foreground",
        props.inset && "pl-8",
        props.class,
      )}
      {...others}
    />
  );
};

type MenubarGroupLabelProps<T extends ValidComponent = "span"> =
  MenubarPrimitive.MenubarGroupLabelProps<T> & {
    class?: string | undefined;
    inset?: boolean;
  };

const MenubarGroupLabel = <T extends ValidComponent = "span">(
  props: PolymorphicProps<T, MenubarGroupLabelProps<T>>,
) => {
  const others = omit(props as MenubarGroupLabelProps, "class", "inset");
  return (
    <MenubarPrimitive.GroupLabel
      class={cn(
        "block px-[9px] py-[5px] text-xs text-muted-foreground",
        props.inset && "pl-8",
        props.class,
      )}
      {...others}
    />
  );
};

type MenubarSeparatorProps<T extends ValidComponent = "hr"> =
  MenubarPrimitive.MenubarSeparatorProps<T> & { class?: string | undefined };

const MenubarSeparator = <T extends ValidComponent = "hr">(
  props: PolymorphicProps<T, MenubarSeparatorProps<T>>,
) => {
  const others = omit(props as MenubarSeparatorProps, "class");
  return (
    <MenubarPrimitive.Separator
      class={cn("-mx-[5px] my-[5px] h-px border-0 bg-border", props.class)}
      {...others}
    />
  );
};

const MenubarShortcut: Component<LayoutProps<"span">> = (props) => {
  const others = omit(props, "class");
  return (
    <span class={cn("ml-auto pl-[14px] text-xs text-muted-foreground", props.class)} {...others} />
  );
};

export {
  Menubar,
  MenubarMenu,
  MenubarTrigger,
  MenubarContent,
  MenubarItem,
  MenubarSeparator,
  MenubarItemLabel,
  MenubarGroupLabel,
  MenubarCheckboxItem,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarPortal,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarGroup,
  MenubarSub,
  MenubarShortcut,
};

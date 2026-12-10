import type { JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { createContext, omit, useContext } from "solid-js";

import { mergeRefs } from "@solid-primitives/refs";

import * as ContextMenuPrimitive from "@kobalte/core/context-menu";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { createFocusReturn, setMenuReturnTarget } from "../lib/focus-return";
import { cn, TOP_LAYER } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

// The panel, rows and entry are the look every catalog menu shares. Kobalte unmounts a closed menu
// at once, so there is no exit animation. Under reduced motion the theme's global rule cuts the
// entry to 0.01 ms.

const ContextMenuPortal = ContextMenuPrimitive.Portal;
const ContextMenuSub = ContextMenuPrimitive.Sub;
const ContextMenuGroup = ContextMenuPrimitive.Group;
const ContextMenuRadioGroup = ContextMenuPrimitive.RadioGroup;

/**
 * The trigger is a region, not a control: a press on it moves focus to `<body>`. Its trigger records
 * the element focused before the press (`origin`). The content resolves where focus returns when
 * the menu closes (`target`) and records it for its own and its submenus' elements, so that a dialog
 * one of their items opens returns there too.
 */
interface PressOrigin {
  origin: Element | null;
  target: Element | null;
}

const PressOriginContext = createContext<PressOrigin>({ origin: null, target: null });

const ContextMenu: Component<ContextMenuPrimitive.ContextMenuRootProps> = (props) => {
  return (
    <PressOriginContext value={{ origin: null, target: null }}>
      <ContextMenuPrimitive.Root gutter={4} {...props} />
    </PressOriginContext>
  );
};

type ContextMenuTriggerProps<T extends ValidComponent = "div"> =
  ContextMenuPrimitive.ContextMenuTriggerProps<T>;

const ContextMenuTrigger = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ContextMenuTriggerProps<T>>,
) => {
  const press = useContext(PressOriginContext);
  const others = omit(props as ContextMenuTriggerProps, "ref");
  const listen = (element: HTMLElement) =>
    element.addEventListener("pointerdown", () => {
      press.origin = element.ownerDocument.activeElement;
    });
  return (
    <ContextMenuPrimitive.Trigger
      {...others}
      ref={mergeRefs(listen, (props as { ref?: (element: HTMLElement) => void }).ref)}
    />
  );
};

type ContextMenuContentProps<T extends ValidComponent = "div"> =
  ContextMenuPrimitive.ContextMenuContentProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const ContextMenuContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ContextMenuContentProps<T>>,
) => {
  const others = omit(
    props as ContextMenuContentProps,
    "class",
    "children",
    "onCloseAutoFocus",
    "ref",
  );
  const press = useContext(PressOriginContext);
  // Runs as the content is created, before it takes focus.
  const record = (element: HTMLElement) => {
    const active = element.ownerDocument.activeElement;
    press.target =
      active === null || active === element.ownerDocument.body || element.contains(active)
        ? press.origin
        : active;
    setMenuReturnTarget(element, press.target);
  };
  const focus = createFocusReturn({
    trigger: () => undefined,
    pressOrigin: () => press.origin,
    onCloseAutoFocus: () => (props as ContextMenuContentProps).onCloseAutoFocus,
  });
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        class={cn(
          "z-50 min-w-[188px] max-w-[min(284px,calc(100vw-1rem))] overflow-hidden rounded-[calc(var(--radius)+5px)] bg-popover p-[5px] text-popover-foreground outline-none ring-1 ring-foreground/12 dark:shadow-[0_4px_8px_-1px_rgb(0_0_0/0.42),0_2px_4px_-2px_rgb(0_0_0/0.42)] origin-[var(--kb-menu-content-transform-origin)] animate-in fade-in-0 zoom-in-[0.96] duration-160 ease-[cubic-bezier(0.18,1,0.32,1)]",
          props.class,
        )}
        {...TOP_LAYER}
        onCloseAutoFocus={focus.onCloseAutoFocus}
        {...others}
        ref={mergeRefs(record, (props as { ref?: (element: HTMLElement) => void }).ref)}
      >
        <focus.Marker />
        {props.children}
      </ContextMenuPrimitive.Content>
    </ContextMenuPrimitive.Portal>
  );
};

type ContextMenuItemProps<T extends ValidComponent = "div"> =
  ContextMenuPrimitive.ContextMenuItemProps<T> & {
    class?: string | undefined;
  };

const ContextMenuItem = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ContextMenuItemProps<T>>,
) => {
  const others = omit(props as ContextMenuItemProps, "class");
  return (
    <ContextMenuPrimitive.Item
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground px-[9px]",
        props.class,
      )}
      {...others}
    />
  );
};

const ContextMenuShortcut: Component<LayoutProps<"span">> = (props) => {
  const others = omit(props, "class");
  return (
    <span class={cn("ml-auto pl-[14px] text-xs text-muted-foreground", props.class)} {...others} />
  );
};

type ContextMenuSeparatorProps<T extends ValidComponent = "hr"> =
  ContextMenuPrimitive.ContextMenuSeparatorProps<T> & {
    class?: string | undefined;
  };

const ContextMenuSeparator = <T extends ValidComponent = "hr">(
  props: PolymorphicProps<T, ContextMenuSeparatorProps<T>>,
) => {
  const others = omit(props as ContextMenuSeparatorProps, "class");
  return (
    <ContextMenuPrimitive.Separator
      class={cn("-mx-[5px] my-[5px] h-px border-0 bg-border", props.class)}
      {...others}
    />
  );
};

type ContextMenuSubTriggerProps<T extends ValidComponent = "div"> =
  ContextMenuPrimitive.ContextMenuSubTriggerProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const ContextMenuSubTrigger = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ContextMenuSubTriggerProps<T>>,
) => {
  const others = omit(props as ContextMenuSubTriggerProps, "class", "children");
  return (
    <ContextMenuPrimitive.SubTrigger
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground px-[9px] aria-expanded:bg-accent",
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
    </ContextMenuPrimitive.SubTrigger>
  );
};

type ContextMenuSubContentProps<T extends ValidComponent = "div"> =
  ContextMenuPrimitive.ContextMenuSubContentProps<T> & {
    class?: string | undefined;
  };

const ContextMenuSubContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ContextMenuSubContentProps<T>>,
) => {
  const others = omit(props as ContextMenuSubContentProps, "class", "ref");
  const press = useContext(PressOriginContext);
  const record = (element: HTMLElement) => setMenuReturnTarget(element, press.target);
  return (
    <ContextMenuPrimitive.SubContent
      class={cn(
        "z-50 min-w-[188px] max-w-[min(284px,calc(100vw-1rem))] overflow-hidden rounded-[calc(var(--radius)+5px)] bg-popover p-[5px] text-popover-foreground outline-none ring-1 ring-foreground/12 dark:shadow-[0_4px_8px_-1px_rgb(0_0_0/0.42),0_2px_4px_-2px_rgb(0_0_0/0.42)] origin-[var(--kb-menu-content-transform-origin)] animate-in fade-in-0 zoom-in-[0.96] duration-180 ease-[cubic-bezier(0.3,0.74,0,1)]",
        props.class,
      )}
      {...others}
      ref={mergeRefs(record, (props as { ref?: (element: HTMLElement) => void }).ref)}
    />
  );
};

type ContextMenuCheckboxItemProps<T extends ValidComponent = "div"> =
  ContextMenuPrimitive.ContextMenuCheckboxItemProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const ContextMenuCheckboxItem = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ContextMenuCheckboxItemProps<T>>,
) => {
  const others = omit(props as ContextMenuCheckboxItemProps, "class", "children");
  return (
    <ContextMenuPrimitive.CheckboxItem
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground pl-8 pr-[9px]",
        props.class,
      )}
      {...others}
    >
      <span class="absolute left-[9px] flex size-4 items-center justify-center">
        <ContextMenuPrimitive.ItemIndicator>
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
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {props.children}
    </ContextMenuPrimitive.CheckboxItem>
  );
};

type ContextMenuGroupLabelProps<T extends ValidComponent = "span"> =
  ContextMenuPrimitive.ContextMenuGroupLabelProps<T> & {
    class?: string | undefined;
  };

const ContextMenuGroupLabel = <T extends ValidComponent = "span">(
  props: PolymorphicProps<T, ContextMenuGroupLabelProps<T>>,
) => {
  const others = omit(props as ContextMenuGroupLabelProps, "class");
  return (
    <ContextMenuPrimitive.GroupLabel
      class={cn("block px-[9px] py-[5px] text-xs text-muted-foreground", props.class)}
      {...others}
    />
  );
};

type ContextMenuRadioItemProps<T extends ValidComponent = "div"> =
  ContextMenuPrimitive.ContextMenuRadioItemProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const ContextMenuRadioItem = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ContextMenuRadioItemProps<T>>,
) => {
  const others = omit(props as ContextMenuRadioItemProps, "class", "children");
  return (
    <ContextMenuPrimitive.RadioItem
      class={cn(
        "relative flex h-[30px] cursor-default select-none items-center gap-[7px] rounded-[calc(var(--radius)+1px)] text-base outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground focus:[&>svg]:text-foreground pl-8 pr-[9px]",
        props.class,
      )}
      {...others}
    >
      <span class="absolute left-[9px] flex size-4 items-center justify-center">
        <ContextMenuPrimitive.ItemIndicator>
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
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {props.children}
    </ContextMenuPrimitive.RadioItem>
  );
};

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuPortal,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuShortcut,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
  ContextMenuCheckboxItem,
  ContextMenuGroup,
  ContextMenuGroupLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
};

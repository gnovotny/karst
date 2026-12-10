import type { JSX, ValidComponent } from "@solidjs/web";
import { omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as NavigationMenuPrimitive from "@kobalte/core/navigation-menu";

import { cn } from "../lib/utils";

// The navigation menu's parts take the catalog menus' look: the viewport is the menu panel and
// fades in as the catalog menus do (160 ms on `cubic-bezier(0.18, 1, 0.32, 1)`), and links are menu
// rows. The menu's entry scale is left out: Kobalte sizes the viewport once from the content's
// on-screen box as it opens, so a scaled entry leaves the panel a few percent too small and clips
// the content. Kobalte unmounts a closed viewport at once, so there is no exit animation. Moving
// between triggers swaps the content inside the open viewport: the old content fades out while the
// new fades in over 180 ms on `cubic-bezier(0.3, 0.74, 0, 1)`. The viewport's size follows on the
// entry's duration and curve, because one element's transition and animation share one duration.
// Under reduced motion the theme's global rule cuts all of it to 0.01 ms.

const NavigationMenuItem = NavigationMenuPrimitive.Menu;

type NavigationMenuProps<T extends ValidComponent = "ul"> =
  NavigationMenuPrimitive.NavigationMenuRootProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

const NavigationMenu = <T extends ValidComponent = "ul">(
  props: PolymorphicProps<T, NavigationMenuProps<T>>,
) => {
  const others = omit(props as NavigationMenuProps, "class", "children");
  return (
    <NavigationMenuPrimitive.Root
      gutter={6}
      class={cn(
        "group/menu flex w-max flex-1 list-none items-center justify-center data-[orientation=vertical]:flex-col [&>li]:w-full",
        props.class,
      )}
      {...others}
    >
      {props.children}
      <NavigationMenuViewport />
    </NavigationMenuPrimitive.Root>
  );
};

type NavigationMenuTriggerProps<T extends ValidComponent = "button"> =
  NavigationMenuPrimitive.NavigationMenuTriggerProps<T> & {
    class?: string | undefined;
  };

const NavigationMenuTrigger = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, NavigationMenuTriggerProps<T>>,
) => {
  const others = omit(props as NavigationMenuTriggerProps, "class");
  return (
    <NavigationMenuPrimitive.Trigger
      class={cn(
        "group/trigger inline-flex h-9 w-full items-center justify-center whitespace-nowrap rounded-md px-3 text-sm font-medium outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-42 data-[expanded]:bg-accent data-[expanded]:text-accent-foreground",
        props.class,
      )}
      {...others}
    />
  );
};
const NavigationMenuIcon = () => {
  return (
    <NavigationMenuPrimitive.Icon aria-hidden="true">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="relative top-px ml-1 size-3 transition-transform duration-120 ease-out group-data-[expanded]/trigger:rotate-180 group-data-[orientation=vertical]/menu:-rotate-90 group-data-[orientation=vertical]/menu:group-data-[expanded]/trigger:rotate-90"
      >
        <path d="M6 9l6 6l6 -6" />
      </svg>
    </NavigationMenuPrimitive.Icon>
  );
};

type NavigationMenuViewportProps<T extends ValidComponent = "li"> =
  NavigationMenuPrimitive.NavigationMenuViewportProps<T> & { class?: string | undefined };

const NavigationMenuViewport = <T extends ValidComponent = "li">(
  props: PolymorphicProps<T, NavigationMenuViewportProps<T>>,
) => {
  const others = omit(props as NavigationMenuViewportProps, "class");
  return (
    <NavigationMenuPrimitive.Viewport
      class={cn(
        "pointer-events-none z-[1000] flex h-[var(--kb-navigation-menu-viewport-height)] w-[var(--kb-navigation-menu-viewport-width)] origin-[var(--kb-menu-content-transform-origin)] items-center justify-center overflow-x-clip overflow-y-visible rounded-[calc(var(--radius)+5px)] bg-popover text-popover-foreground ring-1 ring-foreground/12 dark:shadow-[0_4px_8px_-1px_rgb(0_0_0/0.42),0_2px_4px_-2px_rgb(0_0_0/0.42)] data-[expanded]:pointer-events-auto data-[orientation=vertical]:overflow-y-clip data-[orientation=vertical]:overflow-x-visible animate-in fade-in-0 transition-[width,height] duration-160 ease-[cubic-bezier(0.18,1,0.32,1)]",
        props.class,
      )}
      {...others}
    />
  );
};

type NavigationMenuContentProps<T extends ValidComponent = "ul"> =
  NavigationMenuPrimitive.NavigationMenuContentProps<T> & {
    class?: string | undefined;
  };

const NavigationMenuContent = <T extends ValidComponent = "ul">(
  props: PolymorphicProps<T, NavigationMenuContentProps<T>>,
) => {
  const others = omit(props as NavigationMenuContentProps, "class");
  return (
    <NavigationMenuPrimitive.Portal>
      <NavigationMenuPrimitive.Content
        class={cn(
          "pointer-events-none absolute left-0 top-0 box-border p-[5px] focus:outline-none data-[expanded]:pointer-events-auto duration-180 ease-[cubic-bezier(0.3,0.74,0,1)] data-[motion^=from-]:animate-in data-[motion^=from-]:fade-in-0 data-[motion^=to-]:animate-out data-[motion^=to-]:fade-out",
          props.class,
        )}
        {...others}
      />
    </NavigationMenuPrimitive.Portal>
  );
};

type NavigationMenuLinkProps<T extends ValidComponent = "a"> =
  NavigationMenuPrimitive.NavigationMenuItemProps<T> & { class?: string | undefined };

const NavigationMenuLink = <T extends ValidComponent = "a">(
  props: PolymorphicProps<T, NavigationMenuLinkProps<T>>,
) => {
  const others = omit(props as NavigationMenuLinkProps, "class");
  return (
    <NavigationMenuPrimitive.Item
      class={cn(
        "block select-none space-y-0.5 rounded-[calc(var(--radius)+1px)] px-[9px] py-2 text-base no-underline outline-none hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-40",
        props.class,
      )}
      {...others}
    />
  );
};

type NavigationMenuLabelProps<T extends ValidComponent = "div"> =
  NavigationMenuPrimitive.NavigationMenuItemLabelProps<T> & { class?: string | undefined };

const NavigationMenuLabel = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, NavigationMenuLabelProps<T>>,
) => {
  const others = omit(props as NavigationMenuLabelProps, "class");
  return (
    <NavigationMenuPrimitive.ItemLabel class={cn("text-sm font-medium", props.class)} {...others} />
  );
};

type NavigationMenuDescriptionProps<T extends ValidComponent = "div"> =
  NavigationMenuPrimitive.NavigationMenuItemDescriptionProps<T> & { class?: string | undefined };

const NavigationMenuDescription = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, NavigationMenuDescriptionProps<T>>,
) => {
  const others = omit(props as NavigationMenuDescriptionProps, "class");
  return (
    <NavigationMenuPrimitive.ItemDescription
      class={cn("text-xs text-muted-foreground", props.class)}
      {...others}
    />
  );
};

export {
  NavigationMenu,
  NavigationMenuItem,
  NavigationMenuTrigger,
  NavigationMenuIcon,
  NavigationMenuViewport,
  NavigationMenuContent,
  NavigationMenuLink,
  NavigationMenuLabel,
  NavigationMenuDescription,
};

import type { ComponentProps, JSX, ValidComponent } from "@solidjs/web";
import type { Accessor, Component } from "solid-js";
import {
  createContext,
  createMemo,
  createSignal,
  Match,
  merge,
  omit,
  onSettled,
  Show,
  Switch,
  useContext,
} from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import { Polymorphic } from "@kobalte/core/polymorphic";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";
import type { ButtonProps } from "./button";
import { Button } from "./button";
import { Separator } from "./separator";
import { Sheet, SheetContent } from "./sheet";
import { Skeleton } from "./skeleton";
import { TextField, TextFieldInput } from "./text-field";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

const MOBILE_BREAKPOINT = 768;
const SIDEBAR_COOKIE_NAME = "sidebar:state";
const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 7;
const SIDEBAR_WIDTH = "16rem";
const SIDEBAR_WIDTH_MOBILE = "18rem";
const SIDEBAR_WIDTH_ICON = "3rem";
const SIDEBAR_KEYBOARD_SHORTCUT = "b";

type SidebarContext = {
  state: Accessor<"expanded" | "collapsed">;
  open: Accessor<boolean>;
  setOpen: (open: boolean) => void;
  openMobile: Accessor<boolean>;
  setOpenMobile: (open: boolean) => void;
  isMobile: Accessor<boolean>;
  toggleSidebar: () => void;
};

const SidebarContext = createContext<SidebarContext | null>(null);

function useSidebar() {
  const context = useContext(SidebarContext);
  if (!context) {
    throw new Error("useSidebar must be used within a Sidebar.");
  }

  return context;
}

export function useIsMobile(fallback = false) {
  const [isMobile, setIsMobile] = createSignal(fallback);

  onSettled(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = (e: MediaQueryListEvent | MediaQueryList) => {
      setIsMobile(e.matches);
    };
    mql.addEventListener("change", onChange);
    onChange(mql);
    return () => mql.removeEventListener("change", onChange);
  });

  return isMobile;
}

type SidebarProviderProps = Omit<ComponentProps<"div">, "style"> & {
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  style?: JSX.CSSProperties;
};

const SidebarProvider: Component<SidebarProviderProps> = (rawProps) => {
  const props = merge({ defaultOpen: true }, rawProps);
  const others = omit(props, "defaultOpen", "open", "onOpenChange", "class", "style", "children");

  const isMobile = useIsMobile();
  const [openMobile, setOpenMobile] = createSignal(false);

  // This is the internal state of the sidebar.
  // We use open and onOpenChange for control from outside the component.
  const [_open, _setOpen] = createSignal(props.defaultOpen);
  const open = () => props.open ?? _open();
  const setOpen = (value: boolean | ((value: boolean) => boolean)) => {
    if (props.onOpenChange) {
      return props.onOpenChange?.(typeof value === "function" ? value(open()) : value);
    }
    _setOpen(value);

    // This sets the cookie to keep the sidebar state.
    document.cookie = `${SIDEBAR_COOKIE_NAME}=${open()}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}`;
  };

  // Helper to toggle the sidebar.
  const toggleSidebar = () => {
    return isMobile() ? setOpenMobile((open) => !open) : setOpen((open) => !open);
  };

  // Adds a keyboard shortcut to toggle the sidebar.
  onSettled(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === SIDEBAR_KEYBOARD_SHORTCUT && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        toggleSidebar();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  // We add a state so that we can do data-state="expanded" or "collapsed".
  // This makes it easier to style the sidebar with Tailwind classes.
  const state = () => (open() ? "expanded" : "collapsed");

  const contextValue = {
    state,
    open,
    setOpen,
    isMobile,
    openMobile,
    setOpenMobile,
    toggleSidebar,
  };

  return (
    <SidebarContext value={contextValue}>
      <div
        style={{
          "--sidebar-width": SIDEBAR_WIDTH,
          "--sidebar-width-icon": SIDEBAR_WIDTH_ICON,
          ...props.style,
        }}
        class={cn(
          "group/sidebar-wrapper flex min-h-svh w-full text-sidebar-foreground",
          // The inset variant's sidebar colour runs to the bottom of the viewport, under Helm's
          // resting dock (`--host-helm-dock-rest`), while its content ends above it: the padding
          // and the gap's dock-shortened height add up to the full height.
          "has-[[data-variant=inset]]:bg-sidebar has-[[data-variant=inset]]:pb-[var(--host-helm-dock-rest,0px)]",
          props.class,
        )}
        {...others}
      >
        {props.children}
      </div>
    </SidebarContext>
  );
};

type SidebarProps = ComponentProps<"div"> & {
  side?: "left" | "right";
  variant?: "sidebar" | "floating" | "inset";
  collapsible?: "offcanvas" | "icon" | "none";
};

const Sidebar: Component<SidebarProps> = (rawProps) => {
  const props = merge(
    {
      side: "left" as const,
      variant: "sidebar" as const,
      collapsible: "offcanvas" as const,
    },
    rawProps,
  );
  const others = omit(props, "side", "variant", "collapsible", "class", "children");

  const { isMobile, state, openMobile, setOpenMobile } = useSidebar();

  return (
    <Switch>
      <Match when={props.collapsible === "none"}>
        <div
          class={cn(
            "w-(--sidebar-width) flex h-full flex-col bg-sidebar text-sidebar-foreground",
            props.class,
          )}
          {...others}
        >
          {props.children}
        </div>
      </Match>
      <Match when={isMobile()}>
        <Sheet open={openMobile()} onOpenChange={setOpenMobile} {...(others as object)}>
          <SheetContent
            data-sidebar="sidebar"
            data-mobile="true"
            class="w-(--sidebar-width) bg-sidebar p-0 text-sidebar-foreground [&>button]:hidden"
            style={{
              "--sidebar-width": SIDEBAR_WIDTH_MOBILE,
            }}
            position={props.side}
          >
            <div class="flex size-full flex-col">{props.children}</div>
          </SheetContent>
        </Sheet>
      </Match>
      <Match when={!isMobile()}>
        <div
          class="group peer hidden md:block"
          data-state={state()}
          data-collapsible={state() === "collapsed" ? props.collapsible : ""}
          data-variant={props.variant}
          data-side={props.side}
        >
          {/* This is what handles the sidebar gap on desktop. Its height is the theme's, which ends
              above Helm's resting dock, so the row it stands in does too. */}
          <div
            class={cn(
              "w-(--sidebar-width) relative h-svh bg-transparent transition-[width] duration-220 ease-[cubic-bezier(0.3,0.74,0,1)]",
              "group-data-[collapsible=offcanvas]:w-0",
              "group-data-[side=right]:rotate-180",
              props.variant === "floating" || props.variant === "inset"
                ? "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)_+_theme(spacing.4))]"
                : "group-data-[collapsible=icon]:w-(--sidebar-width-icon)",
            )}
          />
          <div
            class={cn(
              "w-(--sidebar-width) fixed inset-y-0 z-10 hidden transition-[left,right,width] duration-220 ease-[cubic-bezier(0.3,0.74,0,1)] md:flex",
              props.side === "left"
                ? "left-0 group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]"
                : "right-0 group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)]",
              // Adjust the padding for floating and inset variants.
              props.variant === "floating" || props.variant === "inset"
                ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)_+_theme(spacing.4)_+2px)]"
                : "group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l",
              props.class,
            )}
            {...others}
          >
            {/* The panel fills the viewport (`inset-y-0`), so its background runs under Helm's
                resting dock; the padding lifts the footer above it, and is 0 without a shown dock. */}
            <div
              data-sidebar="sidebar"
              class="flex size-full flex-col bg-sidebar pb-[var(--host-helm-dock-rest,0px)] group-data-[variant=floating]:rounded-[calc(var(--radius)+5px)] group-data-[variant=floating]:border group-data-[variant=floating]:border-sidebar-border"
            >
              {props.children}
            </div>
          </div>
        </div>
      </Match>
    </Switch>
  );
};

type SidebarTriggerProps<T extends ValidComponent = "button"> = ButtonProps<T> & {
  onClick?: (event: MouseEvent) => void;
};

const SidebarTrigger = <T extends ValidComponent = "button">(props: SidebarTriggerProps<T>) => {
  const others = omit(props as SidebarTriggerProps, "class", "onClick");
  const { toggleSidebar } = useSidebar();

  return (
    <Button
      data-sidebar="trigger"
      variant="ghost"
      size="icon"
      class={cn("size-7", props.class)}
      onClick={(event: MouseEvent) => {
        props.onClick?.(event);
        toggleSidebar();
      }}
      {...others}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="size-4"
      >
        <rect width="18" height="18" x="3" y="3" rx="2" />
        <path d="M9 3v18" />
      </svg>
      <span class="sr-only">Toggle Sidebar</span>
    </Button>
  );
};

const SidebarRail: Component<ComponentProps<"button">> = (props) => {
  const others = omit(props, "class");
  const { toggleSidebar } = useSidebar();

  return (
    <button
      data-sidebar="rail"
      aria-label="Toggle Sidebar"
      tabindex={-1}
      onClick={toggleSidebar}
      title="Toggle Sidebar"
      class={cn(
        "absolute inset-y-0 z-20 hidden w-4 -translate-x-1/2 transition-transform duration-220 ease-[cubic-bezier(0.3,0.74,0,1)] after:absolute after:inset-y-0 after:left-1/2 after:w-px hover:after:bg-muted-foreground/66 group-data-[side=left]:-right-4 group-data-[side=right]:left-0 sm:flex",
        "[[data-side=left]_&]:cursor-w-resize [[data-side=right]_&]:cursor-e-resize",
        "[[data-side=left][data-state=collapsed]_&]:cursor-e-resize [[data-side=right][data-state=collapsed]_&]:cursor-w-resize",
        "group-data-[collapsible=offcanvas]:translate-x-0 group-data-[collapsible=offcanvas]:after:left-full group-data-[collapsible=offcanvas]:hover:bg-sidebar",
        "[[data-side=left][data-collapsible=offcanvas]_&]:-right-2",
        "[[data-side=right][data-collapsible=offcanvas]_&]:-left-2",
        props.class,
      )}
      {...others}
    />
  );
};

const SidebarInset: Component<LayoutProps<"main">> = (props) => {
  const others = omit(props, "class");
  return (
    <main
      class={cn(
        "relative flex min-h-svh flex-1 flex-col bg-background",
        "peer-data-[variant=inset]:min-h-[calc(100svh-theme(spacing.4)-var(--host-helm-dock-rest,0px))] md:peer-data-[variant=inset]:m-2 md:peer-data-[state=collapsed]:peer-data-[variant=inset]:ml-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:bg-card md:peer-data-[variant=inset]:ring-1 md:peer-data-[variant=inset]:ring-sidebar-border",
        props.class,
      )}
      {...others}
    />
  );
};

type SidebarInputProps<T extends ValidComponent = "input"> = ComponentProps<
  typeof TextFieldInput<T>
>;

const SidebarInput = <T extends ValidComponent = "input">(props: SidebarInputProps<T>) => {
  const others = omit(props as SidebarInputProps, "class");
  return (
    <TextField>
      <TextFieldInput
        data-sidebar="input"
        class={cn("h-8 w-full bg-card shadow-none focus-visible:border-sidebar-ring", props.class)}
        {...others}
      />
    </TextField>
  );
};

const SidebarHeader: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return (
    <div data-sidebar="header" class={cn("flex flex-col gap-2 p-2", props.class)} {...others} />
  );
};

const SidebarFooter: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return (
    <div data-sidebar="footer" class={cn("flex flex-col gap-2 p-2", props.class)} {...others} />
  );
};

type SidebarSeparatorProps<T extends ValidComponent = "hr"> = ComponentProps<typeof Separator<T>>;

const SidebarSeparator = <T extends ValidComponent = "hr">(props: SidebarSeparatorProps<T>) => {
  const others = omit(props as SidebarSeparatorProps, "class");
  return (
    <Separator
      data-sidebar="separator"
      class={cn("mx-2 w-auto bg-sidebar-border", props.class)}
      {...others}
    />
  );
};

const SidebarContent: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return (
    <div
      data-sidebar="content"
      class={cn(
        "flex min-h-0 flex-1 flex-col gap-2 overflow-auto group-data-[collapsible=icon]:overflow-hidden",
        props.class,
      )}
      {...others}
    />
  );
};

const SidebarGroup: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return (
    <div
      data-sidebar="group"
      class={cn("relative flex w-full min-w-0 flex-col p-2", props.class)}
      {...others}
    />
  );
};

type SidebarGroupLabelProps<T extends ValidComponent = "div"> = ComponentProps<T>;

const SidebarGroupLabel = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SidebarGroupLabelProps<T>>,
) => {
  const others = omit(props as SidebarGroupLabelProps, "class");

  return (
    <Polymorphic<SidebarGroupLabelProps>
      as="div"
      data-sidebar="group-label"
      class={cn(
        "flex h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium text-muted-foreground outline-none ring-sidebar-ring transition-[margin,opacity] duration-220 ease-[cubic-bezier(0.3,0.74,0,1)] focus-visible:ring-1 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0",
        "group-data-[collapsible=icon]:-mt-8 group-data-[collapsible=icon]:opacity-0",
        props.class,
      )}
      {...others}
    />
  );
};

type SidebarGroupActionProps<T extends ValidComponent = "button"> = ComponentProps<T>;

const SidebarGroupAction = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, SidebarGroupActionProps<T>>,
) => {
  const others = omit(props as SidebarGroupActionProps, "class");
  return (
    <Polymorphic<SidebarGroupActionProps>
      as="button"
      data-sidebar="group-action"
      class={cn(
        "absolute right-3 top-3.5 flex aspect-square w-5 items-center justify-center rounded-md p-0 text-sidebar-foreground outline-none ring-sidebar-ring transition-transform hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0",
        // Increases the hit area of the button on mobile.
        "after:absolute after:-inset-2 after:md:hidden",
        "group-data-[collapsible=icon]:hidden",
        props.class,
      )}
      {...others}
    />
  );
};

const SidebarGroupContent: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return <div data-sidebar="group-content" class={cn("w-full text-sm", props.class)} {...others} />;
};

const SidebarMenu: Component<LayoutProps<"ul">> = (props) => {
  const others = omit(props, "class");
  return (
    <ul
      data-sidebar="menu"
      class={cn("flex w-full min-w-0 flex-col gap-1", props.class)}
      {...others}
    />
  );
};

const SidebarMenuItem: Component<LayoutProps<"li">> = (props) => {
  const others = omit(props, "class");
  return (
    <li data-sidebar="menu-item" class={cn("group/menu-item relative", props.class)} {...others} />
  );
};

// A row is 32 px with an 8 px radius, secondary text with a muted leading icon at rest; hover,
// keyboard focus and the current page take the primary text and icon. The current page sits in
// medium weight on the control fill (`bg-secondary`), which a hover or press leaves alone; other
// rows hover on the translucent fill (`bg-sidebar-accent`). A trigger whose popup is open (a menu)
// keeps the hover fill; an expanded collapsible does not, so it never reads as the current page.
// Hover is instant; the only motion is the collapse, 220 ms on Karst's panel curve
// (`cubic-bezier(0.3, 0.74, 0, 1)`).
const sidebarMenuButtonVariants = cva(
  "peer/menu-button flex w-full items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm text-sidebar-foreground/82 outline-none ring-sidebar-ring transition-[width,height,padding] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 focus-visible:text-sidebar-accent-foreground active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-42 has-[~[data-sidebar=menu-action]]:pr-8 aria-disabled:pointer-events-none aria-disabled:opacity-42 [&[aria-haspopup][aria-expanded=true]]:bg-sidebar-accent [&[aria-haspopup][aria-expanded=true]]:text-sidebar-accent-foreground data-[current=true]:bg-secondary data-[current=true]:hover:bg-secondary data-[current=true]:active:bg-secondary data-[current=true]:font-medium data-[current=true]:text-sidebar-accent-foreground group-data-[collapsible=icon]:!size-8 group-data-[collapsible=icon]:!p-2 [&>span:last-child]:truncate [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg:first-child]:text-muted-foreground hover:[&>svg:first-child]:text-sidebar-accent-foreground focus-visible:[&>svg:first-child]:text-sidebar-accent-foreground data-[current=true]:[&>svg:first-child]:text-sidebar-accent-foreground",
  {
    variants: {
      variant: {
        default: "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
        outline:
          "bg-card shadow-[0_0_0_1px_var(--color-sidebar-border)] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
      },
      size: {
        default: "h-8 text-sm",
        sm: "h-7 text-xs",
        lg: "h-12 text-sm group-data-[collapsible=icon]:!p-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type SidebarMenuButtonProps<T extends ValidComponent = "button"> = ComponentProps<T> &
  VariantProps<typeof sidebarMenuButtonVariants> & {
    isActive?: boolean;
    tooltip?: string;
  };

const SidebarMenuButton = <T extends ValidComponent = "button">(
  rawProps: PolymorphicProps<T, SidebarMenuButtonProps<T>>,
) => {
  const props = merge(
    { isActive: false, variant: "default" as const, size: "default" as const },
    rawProps,
  );
  const others = omit(
    props as SidebarMenuButtonProps,
    "isActive",
    "tooltip",
    "variant",
    "size",
    "class",
  );
  const { isMobile, state } = useSidebar();

  // With a tooltip the row is the tooltip's trigger, not wrapped in one, so it stays one tab stop
  // and stays the sibling the badge and action place themselves against. The caller's `as` stays
  // in `others` and replaces "button" in either branch.
  return (
    <Show
      when={props.tooltip}
      fallback={
        <Polymorphic
          as="button"
          data-sidebar="menu-button"
          data-size={props.size}
          // Not `data-active`: Solid Router owns that attribute on every link it manages (present
          // when the link matches, else removed) and writes over ours on a full page load.
          // Solid renders `true` as an empty attribute; the classes match "true".
          data-current={props.isActive ? "true" : "false"}
          class={cn(
            sidebarMenuButtonVariants({ variant: props.variant, size: props.size }),
            props.class,
          )}
          {...others}
        />
      }
    >
      <Tooltip placement="right">
        <TooltipTrigger
          as="button"
          data-sidebar="menu-button"
          data-size={props.size}
          data-current={props.isActive ? "true" : "false"}
          class={cn(
            sidebarMenuButtonVariants({ variant: props.variant, size: props.size }),
            props.class,
          )}
          {...others}
        />
        <TooltipContent hidden={state() !== "collapsed" || isMobile()}>
          {props.tooltip}
        </TooltipContent>
      </Tooltip>
    </Show>
  );
};

type SidebarMenuActionProps<T extends ValidComponent = "button"> = ComponentProps<T> & {
  showOnHover?: boolean;
};

const SidebarMenuAction = <T extends ValidComponent = "button">(
  rawProps: PolymorphicProps<T, SidebarMenuActionProps<T>>,
) => {
  const props = merge({ showOnHover: false }, rawProps);
  const others = omit(props as SidebarMenuActionProps, "class", "showOnHover");

  return (
    <Polymorphic<SidebarMenuActionProps>
      as="button"
      data-sidebar="menu-action"
      class={cn(
        "absolute right-1 top-1.5 flex aspect-square w-5 items-center justify-center rounded-md p-0 text-sidebar-foreground outline-none ring-sidebar-ring transition-transform hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 peer-hover/menu-button:text-sidebar-accent-foreground [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0",
        // Increases the hit area of the button on mobile.
        "after:absolute after:-inset-2 after:md:hidden",
        "peer-data-[size=sm]/menu-button:top-1",
        "peer-data-[size=default]/menu-button:top-1.5",
        "peer-data-[size=lg]/menu-button:top-2.5",
        "group-data-[collapsible=icon]:hidden",
        props.showOnHover &&
          "group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 aria-expanded:opacity-100 peer-data-[current=true]/menu-button:text-sidebar-accent-foreground md:opacity-0",
        props.class,
      )}
      {...others}
    />
  );
};

const SidebarMenuBadge: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return (
    <div
      data-sidebar="menu-badge"
      class={cn(
        "pointer-events-none absolute right-1 flex h-5 min-w-5 select-none items-center justify-center rounded-md px-1 text-xs font-medium tabular-nums text-sidebar-foreground",
        "peer-hover/menu-button:text-sidebar-accent-foreground peer-data-[current=true]/menu-button:text-sidebar-accent-foreground",
        "peer-data-[size=sm]/menu-button:top-1",
        "peer-data-[size=default]/menu-button:top-1.5",
        "peer-data-[size=lg]/menu-button:top-2.5",
        "group-data-[collapsible=icon]:hidden",
        props.class,
      )}
      {...others}
    />
  );
};

type SidebarMenuSkeletonProps = ComponentProps<"div"> & {
  showIcon?: boolean;
};

const SidebarMenuSkeleton: Component<SidebarMenuSkeletonProps> = (rawProps) => {
  const props = merge({ showIcon: false }, rawProps);
  const others = omit(props, "class", "showIcon");

  // Random width between 50 to 90%.
  const width = createMemo(() => `${Math.floor(Math.random() * 40) + 50}%`);

  return (
    <div
      data-sidebar="menu-skeleton"
      class={cn("flex h-8 items-center gap-2 rounded-md px-2", props.class)}
      {...others}
    >
      {props.showIcon && <Skeleton class="size-4 rounded-md" data-sidebar="menu-skeleton-icon" />}
      <Skeleton
        class="max-w-(--skeleton-width) h-4 flex-1"
        data-sidebar="menu-skeleton-text"
        style={{
          "--skeleton-width": width(),
        }}
      />
    </div>
  );
};

const SidebarMenuSub: Component<LayoutProps<"ul">> = (props) => {
  const others = omit(props, "class");
  return (
    <ul
      data-sidebar="menu-sub"
      class={cn(
        "mx-3.5 flex min-w-0 translate-x-px flex-col gap-1 border-l border-sidebar-border px-2.5 py-0.5",
        "group-data-[collapsible=icon]:hidden",
        props.class,
      )}
      {...others}
    />
  );
};

const SidebarMenuSubItem: Component<LayoutProps<"li">> = (props) => <li {...props} />;

type SidebarMenuSubButtonProps<T extends ValidComponent = "a"> = ComponentProps<T> & {
  size?: "sm" | "md";
  isActive?: boolean;
};

const SidebarMenuSubButton = <T extends ValidComponent = "a">(
  rawProps: PolymorphicProps<T, SidebarMenuSubButtonProps<T>>,
) => {
  const props = merge({ size: "md" as const }, rawProps);
  const others = omit(props as SidebarMenuSubButtonProps, "size", "isActive", "class");

  return (
    <Polymorphic<SidebarMenuSubButtonProps>
      as="a"
      data-sidebar="menu-sub-button"
      data-size={props.size}
      data-current={props.isActive ? "true" : "false"}
      class={cn(
        "flex h-7 min-w-0 -translate-x-px items-center gap-2 overflow-hidden rounded-md px-2 text-sidebar-foreground/82 outline-none ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-1 focus-visible:text-sidebar-accent-foreground active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-42 aria-disabled:pointer-events-none aria-disabled:opacity-42 [&>span:last-child]:truncate [&>svg:not([class*='size-'])]:size-4 [&>svg]:shrink-0 [&>svg:first-child]:text-muted-foreground hover:[&>svg:first-child]:text-sidebar-accent-foreground focus-visible:[&>svg:first-child]:text-sidebar-accent-foreground",
        "data-[current=true]:bg-secondary data-[current=true]:hover:bg-secondary data-[current=true]:active:bg-secondary data-[current=true]:font-medium data-[current=true]:text-sidebar-accent-foreground data-[current=true]:[&>svg:first-child]:text-sidebar-accent-foreground",
        props.size === "sm" && "text-xs",
        props.size === "md" && "text-sm",
        "group-data-[collapsible=icon]:hidden",
        props.class,
      )}
      {...others}
    />
  );
};

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
};

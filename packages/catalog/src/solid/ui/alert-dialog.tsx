import type { JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { Show, children, omit } from "solid-js";

import * as AlertDialogPrimitive from "@kobalte/core/alert-dialog";
import { useDialogContext } from "@kobalte/core/dialog";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import { cva, type VariantProps } from "class-variance-authority";

import { createFocusReturn, keepPlacedFocus } from "../lib/focus-return";
import {
  HELD_BACKDROP,
  HELD_STILL,
  type HeldStyleProps,
  PreviewHoldGuard,
  createPreviewHold,
  createPreviewHoldMode,
  heldDismiss,
  outsideHandler,
  heldStyle,
  usePreviewHold,
} from "../lib/preview-hold";
import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

// The confirmation layout: an optional icon beside the title, description and body, all aligned
// to the start; the actions on a footer below a divider; 452 px wide; enters with a small rise.
// Kobalte unmounts a closed dialog at once, so there is no exit animation. Under reduced motion the
// theme's global rule cuts the entry to 0.01 ms.

// Kobalte's root, which a preview of a streamed write can hold open (`preview-hold.tsx`).
// A held root mounts its content and stays closed, and one only the hold shows locks no scroll.
const AlertDialog = (props: AlertDialogPrimitive.AlertDialogRootProps) => {
  const hold = createPreviewHold();
  return (
    <AlertDialogPrimitive.Root
      {...props}
      forceMount={hold.held() || props.forceMount}
      preventScroll={hold.only() ? false : props.preventScroll}
    />
  );
};
const AlertDialogTrigger = AlertDialogPrimitive.Trigger;
const AlertDialogPortal = AlertDialogPrimitive.Portal;

type AlertDialogOverlayProps<T extends ValidComponent = "div"> =
  AlertDialogPrimitive.AlertDialogOverlayProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
  };

// While the page shows an agent run's frame, the overlay is clear and takes no pointer (`dialog.tsx`).
const AlertDialogOverlay = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, AlertDialogOverlayProps<T>>,
) => {
  const others = omit(props as AlertDialogOverlayProps, "class");
  return (
    <AlertDialogPrimitive.Overlay
      data-catalog-overlay=""
      class={cn(
        "fixed inset-0 z-50 grid place-items-center bg-black/12 p-[22px] backdrop-blur-[3px] animate-in fade-in-0 duration-220 ease-out max-[552px]:p-[10px] [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(>[data-helm-overlay]))]:bg-transparent [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(>[data-helm-overlay]))]:backdrop-filter-none [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(>[data-helm-overlay]))]:pointer-events-none!",
        props.class,
      )}
      {...others}
    />
  );
};

type AlertDialogContentProps<T extends ValidComponent = "div"> =
  AlertDialogPrimitive.AlertDialogContentProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
    /** Renders the corner close control; default true. */
    showCloseButton?: boolean | undefined;
  };

const ICON_SLOT = "alert-dialog-icon";
const FOOTER_SLOT = "alert-dialog-footer";

const inSlot = (node: unknown, slot: string): boolean =>
  node instanceof HTMLElement && node.dataset.slot === slot;

/** Places an AlertDialogIcon beside the other children and an AlertDialogFooter below them. */
const AlertDialogLayout: Component<{ children?: JSX.Element }> = (props) => {
  const resolved = children(() => props.children);
  const icon = () => resolved.toArray().filter((node) => inSlot(node, ICON_SLOT));
  const footer = () => resolved.toArray().filter((node) => inSlot(node, FOOTER_SLOT));
  const body = () =>
    resolved.toArray().filter((node) => !inSlot(node, ICON_SLOT) && !inSlot(node, FOOTER_SLOT));
  return (
    <>
      <div
        class={cn(
          "grid min-h-0 items-start gap-[14px] overflow-y-auto p-[22px] max-[552px]:p-[14px]",
          icon().length > 0 && "grid-cols-[auto_minmax(0,1fr)]",
        )}
      >
        {icon()}
        <div class={cn("flex min-w-0 flex-col gap-[7px]", icon().length > 0 && "pt-[7px]")}>
          {body()}
        </div>
      </div>
      {footer()}
    </>
  );
};

const AlertDialogContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, AlertDialogContentProps<T>>,
) => {
  const others = omit(
    props as AlertDialogContentProps,
    "class",
    "children",
    "showCloseButton",
    "onOpenAutoFocus",
    "onCloseAutoFocus",
  );
  const context = useDialogContext();
  const hold = usePreviewHold();
  const mode = createPreviewHoldMode(hold, context.isOpen);
  const focus = createFocusReturn({
    trigger: context.triggerRef,
    onCloseAutoFocus: () => (props as AlertDialogContentProps).onCloseAutoFocus,
    suspended: () => mode() !== "app",
  });
  return (
    <PreviewHoldGuard hold={hold} mode={mode()}>
      <AlertDialogPortal>
        <AlertDialogOverlay style={heldStyle(mode(), undefined, HELD_BACKDROP)}>
          <AlertDialogPrimitive.Content
            class={cn(
              "relative flex max-h-[calc(100dvh-44px)] w-full max-w-[452px] flex-col overflow-hidden rounded-[calc(var(--radius)+11px)] border border-foreground/12 bg-background text-foreground outline-none animate-in fade-in-0 zoom-in-[0.975] slide-in-from-bottom-[5px] duration-200 ease-out max-[552px]:max-h-[calc(100dvh-20px)]",
              props.class,
            )}
            onOpenAutoFocus={keepPlacedFocus(
              () => (props as AlertDialogContentProps).onOpenAutoFocus,
            )}
            onCloseAutoFocus={focus.onCloseAutoFocus}
            {...others}
            onEscapeKeyDown={outsideHandler(
              mode(),
              (props as AlertDialogContentProps).onEscapeKeyDown,
              context.contentRef,
            )}
            onPointerDownOutside={outsideHandler(
              mode(),
              (props as AlertDialogContentProps).onPointerDownOutside,
              context.contentRef,
            )}
            onFocusOutside={outsideHandler(
              mode(),
              (props as AlertDialogContentProps).onFocusOutside,
              context.contentRef,
            )}
            onInteractOutside={outsideHandler(
              mode(),
              (props as AlertDialogContentProps).onInteractOutside,
              context.contentRef,
            )}
            onDismiss={heldDismiss(mode(), context.close)}
            style={heldStyle(mode(), (props as HeldStyleProps).style, HELD_STILL)}
          >
            <focus.Marker />
            <AlertDialogLayout>{props.children}</AlertDialogLayout>
            <Show when={props.showCloseButton ?? true}>
              <AlertDialogPrimitive.CloseButton class="absolute right-4 top-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none">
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
                  <path d="M18 6l-12 12" />
                  <path d="M6 6l12 12" />
                </svg>
                <span class="sr-only">Close</span>
              </AlertDialogPrimitive.CloseButton>
            </Show>
          </AlertDialogPrimitive.Content>
        </AlertDialogOverlay>
      </AlertDialogPortal>
    </PreviewHoldGuard>
  );
};

const alertDialogIconVariants = cva("grid size-[38px] shrink-0 place-items-center rounded-full", {
  variants: {
    variant: {
      default:
        "bg-[color-mix(in_oklab,var(--color-secondary),var(--color-foreground)_4%)] text-foreground/78",
      destructive: "bg-destructive/14 text-destructive",
    },
  },
  defaultVariants: { variant: "default" },
});

/** A round icon beside the title; its child is an icon of about 20 px. */
const AlertDialogIcon: Component<
  LayoutProps<"span"> & VariantProps<typeof alertDialogIconVariants>
> = (props) => {
  const others = omit(props, "class", "variant");
  return (
    <span
      aria-hidden="true"
      class={cn(alertDialogIconVariants({ variant: props.variant }), props.class)}
      {...others}
      data-slot={ICON_SLOT}
    />
  );
};

/** The action row below a divider, aligned to the end. */
const AlertDialogFooter: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return (
    <div
      class={cn(
        "flex shrink-0 justify-end gap-2 border-t border-foreground/12 px-[22px] py-[14px] max-[552px]:px-[14px] max-[552px]:py-[10px]",
        props.class,
      )}
      {...others}
      data-slot={FOOTER_SLOT}
    />
  );
};

type AlertDialogTitleProps<T extends ValidComponent = "h2"> =
  AlertDialogPrimitive.AlertDialogTitleProps<T> & {
    class?: string | undefined;
  };

const AlertDialogTitle = <T extends ValidComponent = "h2">(
  props: PolymorphicProps<T, AlertDialogTitleProps<T>>,
) => {
  const others = omit(props as AlertDialogTitleProps, "class");
  return (
    <AlertDialogPrimitive.Title
      class={cn("text-base font-semibold leading-6 tracking-tight wrap-anywhere", props.class)}
      {...others}
    />
  );
};

type AlertDialogDescriptionProps<T extends ValidComponent = "p"> =
  AlertDialogPrimitive.AlertDialogDescriptionProps<T> & {
    class?: string | undefined;
  };

const AlertDialogDescription = <T extends ValidComponent = "p">(
  props: PolymorphicProps<T, AlertDialogDescriptionProps<T>>,
) => {
  const others = omit(props as AlertDialogDescriptionProps, "class");
  return (
    <AlertDialogPrimitive.Description
      class={cn("text-base text-muted-foreground", props.class)}
      {...others}
    />
  );
};

export {
  AlertDialog,
  AlertDialogPortal,
  AlertDialogOverlay,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogIcon,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
};

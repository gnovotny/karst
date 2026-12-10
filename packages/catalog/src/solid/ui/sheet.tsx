import type { JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit } from "solid-js";

import * as SheetPrimitive from "@kobalte/core/dialog";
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

// Kobalte's root, which a preview of a streamed write can hold open (`preview-hold.tsx`).
// A held root mounts its content and stays closed, and one only the hold shows locks no scroll.
const Sheet = (props: SheetPrimitive.DialogRootProps) => {
  const hold = createPreviewHold();
  return (
    <SheetPrimitive.Root
      {...props}
      forceMount={hold.held() || props.forceMount}
      preventScroll={hold.only() ? false : props.preventScroll}
    />
  );
};
const SheetTrigger = SheetPrimitive.Trigger;
const SheetClose = SheetPrimitive.CloseButton;

// While the page shows an agent run's frame, the layer and the overlay take no pointer and the
// overlay is clear (`dialog.tsx`).
const portalVariants = cva(
  "fixed inset-0 z-50 flex [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(>[data-helm-overlay]))]:pointer-events-none",
  {
    variants: {
      position: {
        top: "items-start",
        bottom: "items-end",
        left: "justify-start",
        right: "justify-end",
      },
    },
    defaultVariants: { position: "right" },
  },
);

type PortalProps = SheetPrimitive.DialogPortalProps &
  VariantProps<typeof portalVariants> & {
    /** Only a preview hold shows the sheet: its layer takes no pointer (`preview-hold.tsx`). */
    held?: boolean;
  };

const SheetPortal: Component<PortalProps> = (props) => {
  const others = omit(props, "position", "children", "held");
  return (
    <SheetPrimitive.Portal {...others}>
      <div
        class={portalVariants({ position: props.position })}
        style={props.held === true ? HELD_BACKDROP : undefined}
      >
        {props.children}
      </div>
    </SheetPrimitive.Portal>
  );
};

type DialogOverlayProps<T extends ValidComponent = "div"> = SheetPrimitive.DialogOverlayProps<T> & {
  class?: string | undefined;
};

const SheetOverlay = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DialogOverlayProps<T>>,
) => {
  const others = omit(props as DialogOverlayProps, "class");
  return (
    <SheetPrimitive.Overlay
      data-catalog-overlay=""
      class={cn(
        "fixed inset-0 z-50 bg-black/12 backdrop-blur-[3px] animate-in fade-in-0 duration-220 ease-out [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(+[data-helm-overlay]))]:bg-transparent [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(+[data-helm-overlay]))]:backdrop-filter-none [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(+[data-helm-overlay]))]:pointer-events-none!",
        props.class,
      )}
      {...others}
    />
  );
};

// The overlay is the dialog's overlay; the panel slides 22 px and fades over 380 ms on
// `cubic-bezier(0.2, 1, 0.34, 1)`. Kobalte unmounts a closed sheet at once, so a panel exit cannot
// play. Under reduced motion the theme's global rule cuts the slide to 0.01 ms.
const sheetVariants = cva(
  "fixed z-50 gap-4 bg-card p-6 text-card-foreground outline-none dark:shadow-[0_10px_30px_rgb(0_0_0/0.45)] animate-in fade-in-0 duration-380 ease-[cubic-bezier(0.2,1,0.34,1)]",
  {
    variants: {
      position: {
        top: "inset-x-0 top-0 border-b slide-in-from-top-[22px]",
        bottom: "inset-x-0 bottom-0 border-t slide-in-from-bottom-[22px]",
        left: "inset-y-0 left-0 h-full w-3/4 border-r slide-in-from-left-[22px] sm:max-w-sm",
        right: "inset-y-0 right-0 h-full w-3/4 border-l slide-in-from-right-[22px] sm:max-w-sm",
      },
    },
    defaultVariants: {
      position: "right",
    },
  },
);

type DialogContentProps<T extends ValidComponent = "div"> = SheetPrimitive.DialogContentProps<T> &
  VariantProps<typeof sheetVariants> & { class?: string | undefined; children?: JSX.Element };

const SheetContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DialogContentProps<T>>,
) => {
  const others = omit(
    props as DialogContentProps,
    "position",
    "class",
    "children",
    "onOpenAutoFocus",
    "onCloseAutoFocus",
  );
  const context = SheetPrimitive.useDialogContext();
  const hold = usePreviewHold();
  const mode = createPreviewHoldMode(hold, context.isOpen);
  const focus = createFocusReturn({
    trigger: context.triggerRef,
    onCloseAutoFocus: () => (props as DialogContentProps).onCloseAutoFocus,
    suspended: () => mode() !== "app",
  });
  return (
    <PreviewHoldGuard hold={hold} mode={mode()}>
      <SheetPortal position={props.position} held={mode() === "held"}>
        <SheetOverlay style={heldStyle(mode(), undefined, HELD_BACKDROP)} />
        <SheetPrimitive.Content
          class={cn(
            sheetVariants({ position: props.position }),
            props.class,
            "max-h-screen overflow-y-auto",
          )}
          onOpenAutoFocus={keepPlacedFocus(() => (props as DialogContentProps).onOpenAutoFocus)}
          onCloseAutoFocus={focus.onCloseAutoFocus}
          {...others}
          onEscapeKeyDown={outsideHandler(
            mode(),
            (props as DialogContentProps).onEscapeKeyDown,
            context.contentRef,
          )}
          onPointerDownOutside={outsideHandler(
            mode(),
            (props as DialogContentProps).onPointerDownOutside,
            context.contentRef,
          )}
          onFocusOutside={outsideHandler(
            mode(),
            (props as DialogContentProps).onFocusOutside,
            context.contentRef,
          )}
          onInteractOutside={outsideHandler(
            mode(),
            (props as DialogContentProps).onInteractOutside,
            context.contentRef,
          )}
          onDismiss={heldDismiss(mode(), context.close)}
          style={heldStyle(mode(), (props as HeldStyleProps).style, HELD_STILL)}
        >
          <focus.Marker />
          {props.children}
          <SheetPrimitive.CloseButton class="absolute right-4 top-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none">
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
          </SheetPrimitive.CloseButton>
        </SheetPrimitive.Content>
      </SheetPortal>
    </PreviewHoldGuard>
  );
};

const SheetHeader: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return (
    <div class={cn("flex flex-col space-y-2 text-center sm:text-left", props.class)} {...others} />
  );
};

const SheetFooter: Component<LayoutProps<"div">> = (props) => {
  const others = omit(props, "class");
  return (
    <div
      class={cn("flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2", props.class)}
      {...others}
    />
  );
};

type DialogTitleProps<T extends ValidComponent = "h2"> = SheetPrimitive.DialogTitleProps<T> & {
  class?: string | undefined;
};

const SheetTitle = <T extends ValidComponent = "h2">(
  props: PolymorphicProps<T, DialogTitleProps<T>>,
) => {
  const others = omit(props as DialogTitleProps, "class");
  return (
    <SheetPrimitive.Title
      class={cn("text-lg font-semibold text-foreground", props.class)}
      {...others}
    />
  );
};

type DialogDescriptionProps<T extends ValidComponent = "p"> =
  SheetPrimitive.DialogDescriptionProps<T> & { class?: string | undefined };

const SheetDescription = <T extends ValidComponent = "p">(
  props: PolymorphicProps<T, DialogDescriptionProps<T>>,
) => {
  const others = omit(props as DialogDescriptionProps, "class");
  return (
    <SheetPrimitive.Description
      class={cn("text-sm text-muted-foreground", props.class)}
      {...others}
    />
  );
};

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};

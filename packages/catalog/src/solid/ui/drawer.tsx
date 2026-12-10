import type { JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit } from "solid-js";

import { useDialogContext } from "@kobalte/core/dialog";
import * as DrawerPrimitive from "@kobalte/core/drawer";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { createFocusReturn, keepPlacedFocus } from "../lib/focus-return";
import {
  HELD_BACKDROP,
  HELD_STILL,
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

// Corvu Root props with no kobalte equivalent: initialOpen (use defaultOpen),
// role, closeOnEscapeKeyDown, closeOnOutsideFocus, closeOnOutsidePointer,
// closeOnOutsidePointerStrategy, noOutsidePointerEvents, hideScrollbar,
// preventScrollbarShift, preventScrollbarShiftMode, restoreScrollPosition,
// allowPinchZoom, trapFocus, restoreFocus, initialFocusEl, finalFocusEl,
// onInitialFocus, onFinalFocus, onContentPresentChange, onOverlayPresentChange,
// dialogId, labelId, descriptionId, contextId, forceMount (omitted from type;
// runtime may still reach DialogRoot), transitionResize, children-as-render-prop.
// useDialogContext(contextId?) is not on this module. data-open is data-expanded.
/** Kobalte's root with the `forceMount` it hands its dialog root, which its type omits. */
const DrawerRoot = DrawerPrimitive.Root as (
  props: DrawerPrimitive.DrawerRootProps & { forceMount?: boolean | undefined },
) => JSX.Element;

// A preview of a streamed write can hold the root open (`preview-hold.tsx`): a held root mounts
// its content and stays closed, and one only the hold shows locks no scroll.
const Drawer = (props: DrawerPrimitive.DrawerRootProps) => {
  const hold = createPreviewHold();
  return (
    <DrawerRoot
      {...props}
      forceMount={hold.held() || (props as { forceMount?: boolean }).forceMount}
      preventScroll={hold.only() ? false : props.preventScroll}
    />
  );
};

/** A held drawer's panel, still and in place: Kobalte's closed state translates it off screen. */
const HELD_IN_PLACE = `${HELD_STILL};transform:none`;

const DrawerTrigger = DrawerPrimitive.Trigger;

const DrawerPortal = DrawerPrimitive.Portal;

// corvu Close → kobalte CloseButton
const DrawerClose = DrawerPrimitive.CloseButton;

type DrawerOverlayProps<T extends ValidComponent = "div"> =
  DrawerPrimitive.DrawerOverlayProps<T> & {
    class?: string;
  };

// While the page shows an agent run's frame, the overlay is clear and takes no pointer (`dialog.tsx`).
const DrawerOverlay = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DrawerOverlayProps<T>>,
) => {
  const rest = omit(props as DrawerOverlayProps, "class");
  // The dialog overlay's fill and blur. Kobalte sets the overlay's opacity from how far the drawer
  // is open, so the fade follows a drag; it eases only while the drawer opens or snaps back, and a
  // close removes it at once.
  return (
    <DrawerPrimitive.Overlay
      data-catalog-overlay=""
      class={cn(
        "fixed inset-0 z-50 bg-black/12 backdrop-blur-[3px] ease-out [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(+[data-helm-overlay]))]:bg-transparent [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(+[data-helm-overlay]))]:backdrop-filter-none [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(+[data-helm-overlay]))]:pointer-events-none! data-[transitioning]:not-data-[closing]:transition-opacity data-[transitioning]:not-data-[closing]:duration-220",
        props.class,
      )}
      {...rest}
    />
  );
};

type DrawerContentProps<T extends ValidComponent = "div"> =
  DrawerPrimitive.DrawerContentProps<T> & {
    class?: string;
    children?: JSX.Element;
  };

const DrawerContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DrawerContentProps<T>>,
) => {
  const rest = omit(
    props as DrawerContentProps,
    "class",
    "children",
    "onOpenAutoFocus",
    "onCloseAutoFocus",
  );
  // Focus returns to the opener on close, as from SheetContent. Kobalte's drawer content drops
  // `onCloseAutoFocus`, so the marker's own return (which also calls the caller's handler) runs.
  // It forwards `onOpenAutoFocus` only through the repo's Kobalte patch.
  const context = useDialogContext();
  const hold = usePreviewHold();
  const mode = createPreviewHoldMode(hold, context.isOpen);
  const focus = createFocusReturn({
    trigger: context.triggerRef,
    onCloseAutoFocus: () => (props as DrawerContentProps).onCloseAutoFocus,
    suspended: () => mode() !== "app",
  });
  // The drawer takes the Sheet's surface (card, dialog shadow in dark) with the card
  // radius on its top corners, and the overlay family's rule that a close is immediate: the slide
  // runs while Kobalte opens the drawer or snaps it back after a drag (220 ms, the theme's
  // `ease-out`, the overlay duration) and a close, by Escape, outside press or a drag past
  // the threshold, has no transition, so Kobalte unmounts it at once.
  return (
    <PreviewHoldGuard hold={hold} mode={mode()}>
      <DrawerPortal>
        {/* A held drawer stays closed, where Kobalte keeps the overlay transparent. */}
        <DrawerOverlay style={heldStyle(mode(), undefined, HELD_BACKDROP)} />
        <DrawerPrimitive.Content
          class={cn(
            "fixed inset-x-0 bottom-0 z-50 mt-24 flex h-auto flex-col rounded-t-xl border bg-card text-card-foreground outline-none dark:shadow-[0_10px_30px_rgb(0_0_0/0.45)] after:absolute after:inset-x-0 after:top-full after:h-1/2 after:bg-inherit ease-out data-[opening]:transition-transform data-[opening]:duration-220 data-[snapping]:transition-transform data-[snapping]:duration-220 md:select-none",
            props.class,
          )}
          onOpenAutoFocus={keepPlacedFocus(() => (props as DrawerContentProps).onOpenAutoFocus)}
          onCloseAutoFocus={focus.onCloseAutoFocus}
          {...rest}
          // Kobalte keeps a closed drawer off screen; a held one stays closed, so it is placed here.
          onEscapeKeyDown={outsideHandler(
            mode(),
            (props as DrawerContentProps).onEscapeKeyDown,
            context.contentRef,
          )}
          onPointerDownOutside={outsideHandler(
            mode(),
            (props as DrawerContentProps).onPointerDownOutside,
            context.contentRef,
          )}
          onFocusOutside={outsideHandler(
            mode(),
            (props as DrawerContentProps).onFocusOutside,
            context.contentRef,
          )}
          onInteractOutside={outsideHandler(
            mode(),
            (props as DrawerContentProps).onInteractOutside,
            context.contentRef,
          )}
          onDismiss={heldDismiss(mode(), context.close)}
          style={heldStyle(mode(), (props as DrawerContentProps).style, HELD_IN_PLACE)}
        >
          <focus.Marker />
          {/* The handle: bg-muted is the card colour in dark, so it takes the menus' 12 % foreground. */}
          <div class="mx-auto mt-4 h-2 w-[100px] rounded-full bg-foreground/12" />
          {props.children}
        </DrawerPrimitive.Content>
      </DrawerPortal>
    </PreviewHoldGuard>
  );
};

const DrawerHeader: Component<LayoutProps<"div">> = (props) => {
  const rest = omit(props, "class");
  return <div class={cn("grid gap-1.5 p-4 text-center sm:text-left", props.class)} {...rest} />;
};

const DrawerFooter: Component<LayoutProps<"div">> = (props) => {
  const rest = omit(props, "class");
  return <div class={cn("mt-auto flex flex-col gap-2 p-4", props.class)} {...rest} />;
};

// corvu Label → kobalte Title
type DrawerTitleProps<T extends ValidComponent = "h2"> = DrawerPrimitive.DrawerTitleProps<T> & {
  class?: string;
};

const DrawerTitle = <T extends ValidComponent = "h2">(
  props: PolymorphicProps<T, DrawerTitleProps<T>>,
) => {
  const rest = omit(props as DrawerTitleProps, "class");
  return (
    <DrawerPrimitive.Title
      class={cn("text-lg font-semibold leading-none tracking-tight", props.class)}
      {...rest}
    />
  );
};

type DrawerDescriptionProps<T extends ValidComponent = "p"> =
  DrawerPrimitive.DrawerDescriptionProps<T> & { class?: string };

const DrawerDescription = <T extends ValidComponent = "p">(
  props: PolymorphicProps<T, DrawerDescriptionProps<T>>,
) => {
  const rest = omit(props as DrawerDescriptionProps, "class");
  return (
    <DrawerPrimitive.Description
      class={cn("text-sm text-muted-foreground", props.class)}
      {...rest}
    />
  );
};

export {
  Drawer,
  DrawerPortal,
  DrawerOverlay,
  DrawerTrigger,
  DrawerClose,
  DrawerContent,
  DrawerHeader,
  DrawerFooter,
  DrawerTitle,
  DrawerDescription,
};

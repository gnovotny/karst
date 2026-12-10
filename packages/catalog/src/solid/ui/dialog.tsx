import type { JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { Show, omit } from "solid-js";

import * as DialogPrimitive from "@kobalte/core/dialog";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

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

// Kobalte's root, which a preview of a streamed write can hold open (`preview-hold.tsx`): a held
// root mounts its content and stays closed, and one only the hold shows locks no scroll.
const Dialog = (props: DialogPrimitive.DialogRootProps) => {
  const hold = createPreviewHold();
  return (
    <DialogPrimitive.Root
      {...props}
      forceMount={hold.held() || props.forceMount}
      preventScroll={hold.only() ? false : props.preventScroll}
    />
  );
};
const DialogTrigger = DialogPrimitive.Trigger;

// The overlay holds and centres the content and fades in, and the content fades with it. Kobalte
// unmounts a closed dialog at once, so there is no exit animation. Under reduced motion the theme's
// global rule cuts the fade to 0.01 ms. While the page shows an agent run's frame (not leaving),
// the overlay has no dim, blur or pointer, unless it holds Helm's own content (`data-helm-overlay`).
type DialogOverlayProps<T extends ValidComponent = "div"> =
  DialogPrimitive.DialogOverlayProps<T> & { class?: string | undefined; children?: JSX.Element };

const DialogOverlay = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DialogOverlayProps<T>>,
) => {
  const rest = omit(props as DialogOverlayProps, "class");
  return (
    <DialogPrimitive.Overlay
      data-catalog-overlay=""
      class={cn(
        "fixed inset-0 z-50 grid place-items-center bg-black/12 p-[22px] backdrop-blur-[3px] animate-in fade-in-0 duration-220 ease-out [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(>[data-helm-overlay]))]:bg-transparent [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(>[data-helm-overlay]))]:backdrop-filter-none [body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(>[data-helm-overlay]))]:pointer-events-none!",
        props.class,
      )}
      {...rest}
    />
  );
};

type DialogContentProps<T extends ValidComponent = "div"> =
  DialogPrimitive.DialogContentProps<T> & {
    class?: string | undefined;
    children?: JSX.Element;
    /** Renders the corner close control; default true. */
    showCloseButton?: boolean | undefined;
  };

const DialogContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DialogContentProps<T>>,
) => {
  const rest = omit(
    props as DialogContentProps,
    "class",
    "children",
    "showCloseButton",
    "onOpenAutoFocus",
    "onCloseAutoFocus",
  );
  const context = DialogPrimitive.useDialogContext();
  const hold = usePreviewHold();
  const mode = createPreviewHoldMode(hold, context.isOpen);
  const focus = createFocusReturn({
    trigger: context.triggerRef,
    onCloseAutoFocus: () => (props as DialogContentProps).onCloseAutoFocus,
    suspended: () => mode() !== "app",
  });
  return (
    <PreviewHoldGuard hold={hold} mode={mode()}>
      <DialogPrimitive.Portal>
        <DialogOverlay style={heldStyle(mode(), undefined, HELD_BACKDROP)}>
          <DialogPrimitive.Content
            class={cn(
              "relative grid max-h-[calc(100dvh-44px)] w-full max-w-lg gap-4 overflow-y-auto rounded-[calc(var(--radius)+5px)] bg-card p-6 text-card-foreground outline-none ring-1 ring-foreground/12 dark:shadow-[0_10px_30px_rgb(0_0_0/0.45)]",
              props.class,
            )}
            onOpenAutoFocus={keepPlacedFocus(() => (props as DialogContentProps).onOpenAutoFocus)}
            onCloseAutoFocus={focus.onCloseAutoFocus}
            {...rest}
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
            <Show when={props.showCloseButton ?? true}>
              <DialogPrimitive.CloseButton class="absolute right-4 top-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none">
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
              </DialogPrimitive.CloseButton>
            </Show>
          </DialogPrimitive.Content>
        </DialogOverlay>
      </DialogPrimitive.Portal>
    </PreviewHoldGuard>
  );
};

const DialogHeader: Component<LayoutProps<"div">> = (props) => {
  const rest = omit(props, "class");
  return <div class={cn("flex flex-col gap-1.5 text-left", props.class)} {...rest} />;
};

const DialogFooter: Component<LayoutProps<"div">> = (props) => {
  const rest = omit(props, "class");
  return (
    <div
      class={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", props.class)}
      {...rest}
    />
  );
};

type DialogTitleProps<T extends ValidComponent = "h2"> = DialogPrimitive.DialogTitleProps<T> & {
  class?: string | undefined;
};

const DialogTitle = <T extends ValidComponent = "h2">(
  props: PolymorphicProps<T, DialogTitleProps<T>>,
) => {
  const rest = omit(props as DialogTitleProps, "class");
  return (
    <DialogPrimitive.Title
      class={cn("text-lg font-semibold leading-none tracking-tight", props.class)}
      {...rest}
    />
  );
};

type DialogDescriptionProps<T extends ValidComponent = "p"> =
  DialogPrimitive.DialogDescriptionProps<T> & {
    class?: string | undefined;
  };

const DialogDescription = <T extends ValidComponent = "p">(
  props: PolymorphicProps<T, DialogDescriptionProps<T>>,
) => {
  const rest = omit(props as DialogDescriptionProps, "class");
  return (
    <DialogPrimitive.Description
      class={cn("text-sm text-muted-foreground", props.class)}
      {...rest}
    />
  );
};

export {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};

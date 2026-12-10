/*
 * Toasts on Kobalte's toast and the catalog's toast API, stacked as sonner stacks them
 * (`solid-sonner/dist/styles.css`). A card on the raised surface with a 1px ring; the tone shows
 * only in its icon; the close control is a small round button on the top end corner, shown on hover
 * or focus. Toasts stack at the bottom end: the newest in front, the others behind it, 7px lower and
 * 5% smaller each, until the pointer or focus enters the stack, which then spreads it into a list.
 */
import type { JSX, ValidComponent } from "@solidjs/web";
import { Portal } from "@solidjs/web";
import { createEffect, createSignal, Match, omit, onCleanup, Show, Switch } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as ToastPrimitive from "@kobalte/core/toast";
import type { VariantProps } from "class-variance-authority";
import { cva } from "class-variance-authority";

import { cn } from "../lib/utils";
import { Spinner } from "./spinner";

// Enter 320 ms and exit 210 ms on the theme's ease-out; the stack moves on the same curve. A
// stacked toast hides its content, as sonner's does. A toast enters from below by its height, as the
// toaster sits at the bottom end; a closing toast leaves downward by its height, except one stacked
// behind the front toast, which sinks less as it fades on CSS `ease` (sonner's
// removed non-front toast heads for 40% over 500 ms and unmounts at 200 ms; 15% over the 210 ms
// exit follows its path within 2px). The last frame holds until unmount.
const toastVariants = cva(
  "group pointer-events-auto absolute right-0 top-0 w-full touch-none rounded-[calc(var(--radius)+5px)] bg-popover text-popover-foreground ring-1 ring-border transition-[translate,scale,opacity,height,box-shadow] duration-320 ease-out *:transition-opacity *:duration-320 focus-visible:outline-none focus-visible:ring-ring data-[stacked]:*:opacity-0 data-[opened]:animate-in data-[opened]:fade-in-0 data-[opened]:slide-in-from-bottom-full data-[closed]:animate-out data-[closed]:fade-out-0 data-[closed]:slide-out-to-bottom-full data-[closed]:duration-210 data-[closed]:[animation-fill-mode:forwards] data-[closed]:data-[stacked]:ease-[ease] data-[closed]:data-[stacked]:[--tw-exit-translate-y:15%] data-[swipe=move]:transition-none data-[swipe=end]:slide-out-to-right-full data-[swipe=end]:[--tw-exit-translate-y:0]",
  {
    variants: {
      variant: {
        default: "",
        destructive: "",
        success: "",
        warning: "",
        error: "",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);
type ToastVariant = NonNullable<VariantProps<typeof toastVariants>["variant"]>;

const iconProps = {
  xmlns: "http://www.w3.org/2000/svg",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  "stroke-width": "2",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
  "aria-hidden": "true",
} as const;

/** The tone mark of a variant (Lucide circle-check, triangle-alert, octagon-x). */
const ToneIcon = (props: { readonly variant: ToastVariant }) => (
  <Switch>
    <Match when={props.variant === "success"}>
      <svg {...iconProps} class="mt-0.5 size-4 shrink-0 text-success-foreground">
        <circle cx="12" cy="12" r="10" />
        <path d="m9 12 2 2 4-4" />
      </svg>
    </Match>
    <Match when={props.variant === "warning"}>
      <svg {...iconProps} class="mt-0.5 size-4 shrink-0 text-warning-foreground">
        <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
      </svg>
    </Match>
    <Match when={props.variant === "error" || props.variant === "destructive"}>
      <svg {...iconProps} class="mt-0.5 size-4 shrink-0 text-destructive">
        <path d="m15 9-6 6" />
        <path d="M2.586 16.726A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2h6.624a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586z" />
        <path d="m9 9 6 6" />
      </svg>
    </Match>
  </Switch>
);

type ToastListProps<T extends ValidComponent = "ol"> = ToastPrimitive.ToastListProps<T> & {
  class?: string | undefined;
};

/**
 * The mounted Toasters, in mount order. Every Toaster of a region shows every toast of that region
 * in Kobalte's one toast store, so only the region's first renders; when it unmounts, the next one
 * takes over. The host mounts one beside each program, and application source may mount its own,
 * all in the default region; Helm's toasts have a region of their own (`regionId`).
 */
const [mountedToasters, setMountedToasters] = createSignal<
  readonly { readonly region: string | undefined }[]
>([], { ownedWrite: true });

/**
 * Renders `children` only while it is the first mounted Toaster of its region. Client-only: a
 * Portal child.
 */
const FirstToaster = (props: { region: string | undefined; children: JSX.Element }) => {
  const self = { region: props.region };
  setMountedToasters((list) => [...list, self]);
  onCleanup(() => setMountedToasters((list) => list.filter((entry) => entry !== self)));
  return (
    <Show when={mountedToasters().find((entry) => entry.region === self.region) === self}>
      {props.children}
    </Show>
  );
};

/**
 * Set on `<html>` by the default region's rendering Toaster: the height its stack takes plus a
 * gap, or 0px with no toast open. Another toast list in the same corner (Helm's) adds it to its
 * bottom inset, so it stands above the application's toasts.
 */
const APP_TOASTS_OFFSET_PROPERTY = "--app-toasts-offset";

/** Space between toasts, and how far each stacked toast shows under the one in front. */
const STACK_GAP = 7;

/**
 * Places the open toasts of `list`, newest first. Collapsed, each toast behind the front one sits
 * `STACK_GAP` lower and 5% smaller with the front one's height; expanded, they form a list. A
 * closing toast keeps its place while it animates out. The swipe offset Kobalte writes is kept.
 */
function placeToasts(list: HTMLElement, expanded: boolean): number {
  const open = [...list.children]
    .filter(
      (item): item is HTMLElement =>
        item instanceof HTMLElement && !item.hasAttribute("data-closed"),
    )
    .reverse();
  const heights = open.map(
    (item) => (item.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0,
  );
  const front = heights[0] ?? 0;
  let offset = 0;
  open.forEach((item, index) => {
    const height = heights[index] ?? 0;
    item.style.zIndex = String(open.length - index);
    item.style.translate = `var(--kb-toast-swipe-move-x, var(--kb-toast-swipe-end-x, 0px)) ${expanded ? offset : index * STACK_GAP}px`;
    item.style.scale = expanded ? "1" : String(1 - index * 0.05);
    item.style.height = `${expanded || index === 0 ? height : front}px`;
    item.toggleAttribute("data-stacked", !expanded && index > 0);
    offset += height + STACK_GAP;
  });
  // The list covers the stack, so the pointer stays inside it between spread toasts.
  const height = expanded
    ? Math.max(0, offset - STACK_GAP)
    : front + Math.max(0, open.length - 1) * STACK_GAP;
  list.style.height = `${height}px`;
  return height;
}

/**
 * Keeps `list`'s toasts placed as they open, close, resize, and as the stack expands. With
 * `publish`, the stack's offset goes on `<html>` (`APP_TOASTS_OFFSET_PROPERTY`) until it stops.
 */
function stackToasts(list: HTMLElement, publish: boolean): () => void {
  let expanded = false;
  let pointerInside = false;
  let focusInside = false;
  const root = list.ownerDocument.documentElement;
  const place = () => {
    const height = placeToasts(list, expanded);
    if (publish)
      root.style.setProperty(
        APP_TOASTS_OFFSET_PROPERTY,
        `${height > 0 ? height + STACK_GAP : 0}px`,
      );
  };
  const update = () => {
    const next = pointerInside || focusInside;
    if (next !== expanded) {
      expanded = next;
      place();
    }
  };
  const resized = typeof ResizeObserver === "function" ? new ResizeObserver(place) : undefined;
  const mutated = new MutationObserver(() => {
    resized?.disconnect();
    for (const item of list.children)
      if (item.firstElementChild) resized?.observe(item.firstElementChild);
    if (!list.querySelector(":scope > li:not([data-closed])")) pointerInside = focusInside = false;
    update();
    place();
  });
  mutated.observe(list, { childList: true, subtree: true, attributeFilter: ["data-closed"] });
  const enter = () => {
    pointerInside = true;
    update();
  };
  const leave = () => {
    pointerInside = false;
    update();
  };
  const focusIn = () => {
    focusInside = true;
    update();
  };
  const focusOut = (event: FocusEvent) => {
    focusInside = list.contains(event.relatedTarget as Node | null);
    update();
  };
  list.addEventListener("pointerenter", enter);
  list.addEventListener("pointerleave", leave);
  list.addEventListener("focusin", focusIn);
  list.addEventListener("focusout", focusOut);
  place();
  return () => {
    mutated.disconnect();
    resized?.disconnect();
    list.removeEventListener("pointerenter", enter);
    list.removeEventListener("pointerleave", leave);
    list.removeEventListener("focusin", focusIn);
    list.removeEventListener("focusout", focusOut);
    if (publish) root.style.removeProperty(APP_TOASTS_OFFSET_PROPERTY);
  };
}

// The toaster sits at the bottom end, 22px from the edges, 352px wide; under 640px it spans the
// viewport less 14px each side, 14px above Helm's dock where one shows (`--host-helm-dock-height`,
// which Helm sets on `<html>`). Six toasts at once, each for 6 s. `regionId` keeps a region's
// toasts apart: `showToast` with the same `region` reaches only it.
const Toaster = <T extends ValidComponent = "ol">(
  props: PolymorphicProps<T, ToastListProps<T> & { regionId?: string }>,
) => {
  const others = omit(props as ToastListProps & { regionId?: string }, "class", "ref", "regionId");
  const region = (props as { regionId?: string }).regionId;
  const [list, setList] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
  createEffect(list, (element) =>
    element === undefined ? undefined : stackToasts(element, region === undefined),
  );
  return (
    <Portal>
      <FirstToaster region={region}>
        <ToastPrimitive.Region duration={6_000} limit={6} regionId={region}>
          <ToastPrimitive.List
            class={cn(
              "fixed bottom-[22px] right-[22px] z-[100] w-[352px] max-sm:bottom-[calc(14px+var(--host-helm-dock-height,0px))] max-sm:left-[14px] max-sm:right-[14px] max-sm:w-auto",
              props.class,
            )}
            {...others}
            ref={[(element: HTMLElement) => setList(element), (props as ToastListProps).ref]}
          />
        </ToastPrimitive.Region>
      </FirstToaster>
    </Portal>
  );
};

type ToastRootProps<T extends ValidComponent = "li"> = ToastPrimitive.ToastRootProps<T> &
  VariantProps<typeof toastVariants> & { class?: string | undefined; children?: JSX.Element };

/**
 * One toast: the card holds a row of the variant's icon and the children, inside sonner's 1px
 * transparent border. A closing toast stays mounted for its 210 ms exit, or not at all under
 * reduced motion, where the exit has no animation to wait for.
 */
const Toast = <T extends ValidComponent = "li">(props: PolymorphicProps<T, ToastRootProps<T>>) => {
  const others = omit(props as ToastRootProps, "class", "variant", "children");
  const reducedMotion =
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  return (
    <ToastPrimitive.Root
      class={cn(toastVariants({ variant: props.variant }), props.class)}
      exitDuration={reducedMotion ? 0 : 210}
      {...others}
    >
      <div class="flex min-h-[38px] items-start gap-[11px] border border-transparent px-[15px] py-[11px] text-sm">
        <ToneIcon variant={props.variant ?? "default"} />
        {props.children}
      </div>
    </ToastPrimitive.Root>
  );
};

type ToastCloseButtonProps<T extends ValidComponent = "button"> =
  ToastPrimitive.ToastCloseButtonProps<T> & { class?: string | undefined };

// An 18px round control 5px outside the top end corner, with a 40px hit area. Where the device can
// hover, it shows while the pointer is over the toast or focus is inside it (the hover gating is
// Tailwind's `(hover: hover)`, ruling T7).
const ToastClose = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, ToastCloseButtonProps<T>>,
) => {
  const others = omit(props as ToastCloseButtonProps, "class");
  return (
    <ToastPrimitive.CloseButton
      class={cn(
        "absolute -right-[5px] -top-[5px] flex size-[18px] items-center justify-center rounded-full bg-popover text-muted-foreground ring-1 ring-input transition-[background-color,color,opacity,scale] duration-150 ease-out after:absolute after:left-1/2 after:top-1/2 after:size-10 after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] hover:bg-[color-mix(in_oklab,var(--color-secondary),var(--color-foreground)_5%)] hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 active:scale-[0.955] [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100",
        props.class,
      )}
      {...others}
    >
      <svg {...iconProps} class="size-3">
        <path d="M18 6 6 18" />
        <path d="m6 6 12 12" />
      </svg>
    </ToastPrimitive.CloseButton>
  );
};

type ToastTitleProps<T extends ValidComponent = "div"> = ToastPrimitive.ToastTitleProps<T> & {
  class?: string | undefined;
};

const ToastTitle = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ToastTitleProps<T>>,
) => {
  const others = omit(props as ToastTitleProps, "class");
  return (
    <ToastPrimitive.Title
      class={cn("text-sm font-medium text-balance text-foreground", props.class)}
      {...others}
    />
  );
};

type ToastDescriptionProps<T extends ValidComponent = "div"> =
  ToastPrimitive.ToastDescriptionProps<T> & { class?: string | undefined };

const ToastDescription = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ToastDescriptionProps<T>>,
) => {
  const others = omit(props as ToastDescriptionProps, "class");
  return (
    <ToastPrimitive.Description
      class={cn("text-xs text-pretty text-foreground/78", props.class)}
      {...others}
    />
  );
};

function showToast(props: {
  title?: JSX.Element;
  description?: JSX.Element;
  variant?: ToastVariant;
  duration?: number;
  /** The Toaster region it shows in (`regionId`); the default region without one. */
  region?: string;
}) {
  ToastPrimitive.toaster.show(
    (data) => (
      <Toast toastId={data.toastId} variant={props.variant} duration={props.duration}>
        <div class="grid min-w-0 flex-1 gap-[3px] pe-1">
          {props.title && <ToastTitle>{props.title}</ToastTitle>}
          {props.description && <ToastDescription>{props.description}</ToastDescription>}
        </div>
        <ToastClose />
      </Toast>
    ),
    { region: props.region },
  );
}

/**
 * A toast that follows `promise`: pending, then fulfilled or rejected. The one toast changes in
 * place, so a toast closed while the promise runs stays closed when it settles (Kobalte's
 * `toaster.promise` replaces the store entry, which would remount a closing toast open).
 */
function showToastPromise<T, U>(
  promise: Promise<T> | (() => Promise<T>),
  options: {
    loading?: JSX.Element;
    success?: (data: T) => JSX.Element;
    error?: (error: U) => JSX.Element;
    duration?: number;
  },
) {
  const variant: { [key in ToastPrimitive.ToastPromiseState]: ToastVariant } = {
    pending: "default",
    fulfilled: "success",
    rejected: "error",
  };
  const [outcome, setOutcome] = createSignal<
    | { readonly state: "pending" }
    | { readonly state: "fulfilled"; readonly data: T }
    | { readonly state: "rejected"; readonly error: U }
  >({ state: "pending" });
  // A text message reads as the toast's title, as sonner's does.
  const message = (content: JSX.Element) =>
    typeof content === "string" ? <ToastTitle>{content}</ToastTitle> : content;
  const body = () => {
    const current = outcome();
    if (current.state === "fulfilled") return message(options.success?.(current.data));
    if (current.state === "rejected") return message(options.error?.(current.error));
    return message(options.loading);
  };
  const id = ToastPrimitive.toaster.show((props) => (
    <Toast toastId={props.toastId} variant={variant[outcome().state]} duration={options.duration}>
      <Show when={outcome().state === "pending"}>
        <Spinner aria-hidden="true" class="mt-0.5 shrink-0 text-muted-foreground" />
      </Show>
      <div class="grid min-w-0 flex-1 gap-[3px] pe-1">{body()}</div>
      <ToastClose />
    </Toast>
  ));
  (typeof promise === "function" ? promise() : promise).then(
    (data) => setOutcome({ state: "fulfilled", data }),
    (error: U) => setOutcome({ state: "rejected", error }),
  );
  return id;
}

export { Toaster, Toast, ToastClose, ToastTitle, ToastDescription, showToast, showToastPromise };

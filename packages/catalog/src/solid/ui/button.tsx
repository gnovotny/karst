// The catalog button. Its look is one class recipe keyed by `variant` and `size`; `loading` adds a
// busy state in which the button shows a spinner (and `loadingLabel`, when given), keeps focus and
// swallows every activation.
import type { JSX, ValidComponent } from "@solidjs/web";
import { Show, omit } from "solid-js";

import * as ButtonPrimitive from "@kobalte/core/button";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../lib/utils";
import { Spinner } from "./spinner";

// The recipe stays a literal `cva` table: the catalog's class reader takes base, variant and size
// classes from it. The base is written in groups: box and type, focus and invalid rings, the
// disabled look, the link's cleared box, icon sizing. A `link` clears its height and padding
// through `data-variant` rather than its variant value; a variant that also set a size would tie
// the classifier's size writes to the color variant. Every pressable variant shrinks to 96.5 %
// while pressed.
const buttonVariants = cva(
  [
    "inline-flex cursor-pointer select-none items-center justify-center gap-[5px] whitespace-nowrap text-base font-medium",
    "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-invalid:ring-3 aria-invalid:ring-destructive/40",
    "disabled:pointer-events-none disabled:opacity-42 data-[disabled]:pointer-events-none data-[disabled]:opacity-42",
    "data-[variant=link]:h-auto data-[variant=link]:px-0",
    // The icon size is a default for an icon without a `size-*` class of its own: a use sizes an
    // icon on the icon. A default the use overrides on the button instead holds only while the
    // override comes later in the cascade, which a second stylesheet on the page (an app's next
    // to Helm's) can reverse.
    "[&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0",
  ],
  {
    // An unset `variant` or `size` reads as `default`.
    defaultVariants: { variant: "default", size: "default" },
    variants: {
      variant: {
        default:
          "rounded-md border border-transparent bg-primary text-primary-foreground hover:bg-primary/85 active:scale-[0.965]",
        // In dark the text is the red tag's foreground: `text-destructive` on the dark tint measured
        // 4.35:1 at 13 px. A theme color, not a color-mix, so the classifier still reads the variant.
        destructive:
          "rounded-md border border-transparent bg-destructive/12 text-destructive hover:bg-destructive/21 focus-visible:border-destructive/42 active:scale-[0.965] dark:bg-destructive/17 dark:text-tag-red-foreground dark:hover:bg-destructive/27",
        outline:
          "rounded-md border border-border bg-card text-foreground hover:bg-secondary aria-expanded:bg-secondary active:scale-[0.965]",
        // The hover tint is a 5 % foreground overlay, not a second background color, so a background
        // color set at the use (the classifier's recolor) keeps a hover state.
        secondary:
          "rounded-md border border-transparent bg-secondary text-secondary-foreground hover:shadow-[inset_0_0_0_100px_color-mix(in_oklab,var(--color-foreground)_5%,transparent)] active:scale-[0.965]",
        // The fill is `accent`, a translucent foreground overlay, not a solid color: on a surface
        // that is itself `secondary` or `muted` (Helm's composer card in light) a solid fill vanished.
        ghost:
          "rounded-md border border-transparent text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground active:scale-[0.965]",
        link: "rounded-xs border border-transparent text-primary underline-offset-4 hover:underline",
        unstyled: "",
      },
      size: {
        xs: "h-6 px-[7px] text-xs [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-8 px-[11px] text-xs [&_svg:not([class*='size-'])]:size-3.5",
        default: "h-9 px-4",
        lg: "h-10 px-6",
        // A loading square shows the spinner in place of its icon; the children stay, so a text
        // name inside them still names the button.
        "icon-xs":
          "size-6 [&_svg:not([class*='size-'])]:size-3.5 aria-busy:[&>svg:not([role=status])]:hidden",
        "icon-sm": "size-8 aria-busy:[&>svg:not([role=status])]:hidden",
        icon: "size-9 aria-busy:[&>svg:not([role=status])]:hidden",
        "icon-lg": "size-10 aria-busy:[&>svg:not([role=status])]:hidden",
      },
    },
  },
);

/** The busy state a caller can put a button in. */
interface ButtonBusy {
  /** Work this button started is running: a spinner shows, activation is blocked, focus stays. */
  loading?: boolean | undefined;
  /** Text shown in place of the children while `loading`. */
  loadingLabel?: string | undefined;
}

type ButtonProps<T extends ValidComponent = "button"> = ButtonPrimitive.ButtonRootProps<T> &
  VariantProps<typeof buttonVariants> &
  ButtonBusy & { class?: string | undefined; children?: JSX.Element };

/**
 * Whether `event` would activate a focused button: any click, or a keydown of Enter or Space.
 * Swallowing the click also swallows a form submit, including the implicit one that Enter in a
 * field sends through the form's default button.
 */
const activates = (event: Event): boolean =>
  event.type === "click" ||
  (event instanceof KeyboardEvent && (event.key === "Enter" || event.key === " "));

/**
 * Installs one capture-phase guard for clicks and keydowns on `element`. A busy button stays
 * enabled so it keeps focus; the guard runs before any handler the caller attached and drops an
 * activating event while `busy()` holds. Other keys pass through.
 */
function guardWhileBusy(element: HTMLElement, busy: () => boolean): void {
  const guard = (event: Event): void => {
    if (busy() && activates(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  for (const type of ["click", "keydown"]) element.addEventListener(type, guard, true);
}

/**
 * The `aria-disabled` a button needs. A busy button announces it. A disabled one needs it only
 * when it renders as an element that ignores the native `disabled`: a host tag other than a
 * button or input. A component `as` is trusted to handle `disabled` itself.
 */
function ariaDisabledOf(busy: boolean, disabled: boolean, as: unknown): "true" | undefined {
  if (busy) return "true";
  const ignoresNative = typeof as === "string" && !["button", "input"].includes(as);
  return disabled && ignoresNative ? "true" : undefined;
}

const Button = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, ButtonProps<T>>,
) => {
  const rest = omit(
    props as ButtonProps,
    "variant",
    "size",
    "class",
    "children",
    "loading",
    "loadingLabel",
    "ref",
  );
  const busy = (): boolean => props.loading === true;
  // A busy button with a `loadingLabel` shows that text instead of its children; without one the
  // children stay beside the spinner.
  const busyText = (): string | undefined => (busy() ? props.loadingLabel : undefined);
  return (
    <ButtonPrimitive.Root
      ref={[(element: HTMLElement) => guardWhileBusy(element, busy), (props as ButtonProps).ref]}
      class={cn(buttonVariants({ variant: props.variant, size: props.size }), props.class)}
      aria-busy={busy() ? "true" : undefined}
      // Kobalte derives these two from `disabled` alone; a busy button takes the disabled
      // announcement and look too. A caller's own attribute, spread after, still wins.
      aria-disabled={ariaDisabledOf(busy(), Boolean(props.disabled), props.as)}
      data-disabled={busy() || props.disabled ? "" : undefined}
      data-variant={props.variant ?? "default"}
      {...rest}
    >
      {busy() && <Spinner aria-hidden="true" />}
      {busyText()}
      <Show when={busyText() === undefined}>{props.children}</Show>
    </ButtonPrimitive.Root>
  );
};

export { Button, buttonVariants };
export type { ButtonProps };

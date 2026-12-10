// Buttons joined in one row or column: inner corners square off and a joined edge loses its border.
// A split button is a ButtonGroup holding a Button and a DropdownMenuTrigger rendered as a Button,
// with a ButtonGroupSeparator between them when the variant has no border of its own.
//
// Ported from solid-ui (see NOTICE.md). The classes are shadcn new-york-v4's: solid-ui's current
// classes select children by `data-slot` and lean on `cn-*` style sheets, neither of which the
// catalog's components carry. Two Karst additions: the separator dims while any button in the group
// is disabled, so the line does not stay solid beside faded parts, and a pressed part keeps its size,
// because the catalog Button's press shrink would open a gap at the joined edge.
import { dynamic, type ComponentProps, type ValidComponent } from "@solidjs/web";
import { cva, type VariantProps } from "class-variance-authority";
import { isStatic, omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import type * as SeparatorPrimitive from "@kobalte/core/separator";

import { cn } from "../lib/utils";
import { Separator } from "./separator";

const buttonGroupVariants = cva(
  [
    "flex w-fit items-stretch has-[>[data-slot=button-group]]:gap-2 [&>*]:focus-visible:relative [&>*]:focus-visible:z-10 [&>[data-slot=select-trigger]:not([class*='w-'])]:w-fit [&>input]:flex-1",
    "[&:has(>:disabled)>[data-slot=button-group-separator]]:opacity-42 [&>*:active]:scale-100!",
  ],
  {
    variants: {
      orientation: {
        horizontal:
          "[&>*:not(:first-child)]:rounded-l-none [&>*:not(:first-child)]:border-l-0 [&>*:not(:last-child)]:rounded-r-none",
        vertical:
          "flex-col [&>*:not(:first-child)]:rounded-t-none [&>*:not(:first-child)]:border-t-0 [&>*:not(:last-child)]:rounded-b-none",
      },
    },
    defaultVariants: {
      orientation: "horizontal",
    },
  },
);

type ButtonGroupProps = ComponentProps<"div"> & VariantProps<typeof buttonGroupVariants>;

const ButtonGroup = (props: ButtonGroupProps) => {
  const others = omit(props, "class", "orientation");
  return (
    <div
      class={cn(buttonGroupVariants({ orientation: props.orientation }), props.class)}
      data-orientation={props.orientation}
      data-slot="button-group"
      role="group"
      {...others}
    />
  );
};

type ButtonGroupTextProps<T extends ValidComponent = "div"> = {
  as?: T;
  class?: string | undefined;
} & Omit<ComponentProps<T>, "as" | "class">;

const ButtonGroupText = <T extends ValidComponent = "div">(rawProps: ButtonGroupTextProps<T>) => {
  const props = rawProps as ButtonGroupTextProps;
  const others = omit(props, "as", "class");
  const Comp = dynamic(() => props.as ?? "div", {
    static: isStatic(props, "as"),
  });
  return (
    <Comp
      data-slot="button-group-text"
      class={cn(
        "flex items-center gap-2 rounded-md border bg-muted px-4 text-sm font-medium shadow-xs [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        props.class,
      )}
      {...others}
    />
  );
};

type ButtonGroupSeparatorProps<T extends ValidComponent = "hr"> =
  SeparatorPrimitive.SeparatorRootProps<T> & { class?: string | undefined };

const ButtonGroupSeparator = <T extends ValidComponent = "hr">(
  props: PolymorphicProps<T, ButtonGroupSeparatorProps<T>>,
) => {
  const others = omit(props as ButtonGroupSeparatorProps, "class", "orientation");
  return (
    <Separator
      class={cn(
        "relative m-0! self-stretch bg-input data-[orientation=vertical]:h-auto",
        props.class,
      )}
      data-slot="button-group-separator"
      orientation={props.orientation ?? "vertical"}
      {...others}
    />
  );
};

export { ButtonGroup, ButtonGroupSeparator, ButtonGroupText, buttonGroupVariants };

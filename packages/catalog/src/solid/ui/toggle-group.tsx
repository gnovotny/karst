import type { JSX, ValidComponent } from "@solidjs/web";
import { createContext, omit, useContext } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as ToggleGroupPrimitive from "@kobalte/core/toggle-group";
import type { VariantProps } from "class-variance-authority";

import { cn } from "../lib/utils";
import { toggleVariants } from "./toggle";

const ToggleGroupContext = createContext<VariantProps<typeof toggleVariants>>({
  size: "default",
  variant: "default",
});

type ToggleGroupRootProps<T extends ValidComponent = "div"> =
  ToggleGroupPrimitive.ToggleGroupRootProps<T> &
    VariantProps<typeof toggleVariants> & { class?: string | undefined; children?: JSX.Element };

const ToggleGroup = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ToggleGroupRootProps<T>>,
) => {
  const others = omit(props as ToggleGroupRootProps, "class", "children", "size", "variant");

  return (
    <ToggleGroupPrimitive.Root
      class={cn("flex items-center justify-center gap-1", props.class)}
      {...others}
    >
      <ToggleGroupContext
        value={{
          get size() {
            return props.size;
          },
          get variant() {
            return props.variant;
          },
        }}
      >
        {props.children}
      </ToggleGroupContext>
    </ToggleGroupPrimitive.Root>
  );
};

type ToggleGroupItemProps<T extends ValidComponent = "button"> =
  ToggleGroupPrimitive.ToggleGroupItemProps<T> &
    VariantProps<typeof toggleVariants> & { class?: string | undefined };

const ToggleGroupItem = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, ToggleGroupItemProps<T>>,
) => {
  const others = omit(props as ToggleGroupItemProps, "class", "size", "variant");
  const context = useContext(ToggleGroupContext);
  return (
    <ToggleGroupPrimitive.Item
      class={cn(
        toggleVariants({
          size: context.size || props.size,
          variant: context.variant || props.variant,
        }),
        props.class,
      )}
      {...others}
    />
  );
};

export { ToggleGroup, ToggleGroupItem };

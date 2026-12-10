import type { JSX, ValidComponent } from "@solidjs/web";
import { omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as SwitchPrimitive from "@kobalte/core/switch";

import { cn } from "../lib/utils";

const SwitchRoot = SwitchPrimitive.Root;
const SwitchDescription = SwitchPrimitive.Description;
const SwitchErrorMessage = SwitchPrimitive.ErrorMessage;

type SwitchControlProps = SwitchPrimitive.SwitchControlProps & {
  class?: string | undefined;
  children?: JSX.Element;
};

const SwitchControl = <T extends ValidComponent = "input">(
  props: PolymorphicProps<T, SwitchControlProps>,
) => {
  const others = omit(props as SwitchControlProps, "class", "children");
  return (
    <>
      <SwitchPrimitive.Input
        class={cn(
          "[&:focus-visible+div]:outline-none [&:focus-visible+div]:ring-1 [&:focus-visible+div]:ring-ring",
          props.class,
        )}
      />
      <SwitchPrimitive.Control
        class={cn(
          "inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-input bg-card p-px group-data-[invalid=true]/field:border-destructive data-[disabled]:cursor-not-allowed data-[checked]:bg-primary data-[disabled]:opacity-42",
          props.class,
        )}
        {...others}
      >
        {props.children}
      </SwitchPrimitive.Control>
    </>
  );
};

type SwitchThumbProps = SwitchPrimitive.SwitchThumbProps & { class?: string | undefined };

const SwitchThumb = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SwitchThumbProps>,
) => {
  const others = omit(props as SwitchThumbProps, "class");
  return (
    <SwitchPrimitive.Thumb
      class={cn(
        "pointer-events-none block size-4 translate-x-0 rounded-full bg-foreground shadow-xs transition-transform duration-160 ease-out data-[checked]:translate-x-4 data-[checked]:bg-primary-foreground",
        props.class,
      )}
      {...others}
    />
  );
};

type SwitchLabelProps = SwitchPrimitive.SwitchLabelProps & { class?: string | undefined };

const SwitchLabel = <T extends ValidComponent = "label">(
  props: PolymorphicProps<T, SwitchLabelProps>,
) => {
  const others = omit(props as SwitchLabelProps, "class");
  return (
    <SwitchPrimitive.Label
      class={cn(
        "text-sm font-medium leading-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-70",
        props.class,
      )}
      {...others}
    />
  );
};

export {
  SwitchRoot,
  SwitchControl,
  SwitchThumb,
  SwitchLabel,
  SwitchDescription,
  SwitchErrorMessage,
};

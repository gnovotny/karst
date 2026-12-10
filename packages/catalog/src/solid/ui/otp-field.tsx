import type { ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { Show, omit } from "solid-js";

import * as OTPFieldPrimitive from "@kobalte/core/otp-field";
import { useOTPFieldContext } from "@kobalte/core/otp-field";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

export const REGEXP_ONLY_DIGITS = "^\\d*$";
export const REGEXP_ONLY_CHARS = "^[a-zA-Z]*$";
export const REGEXP_ONLY_DIGITS_AND_CHARS = "^[a-zA-Z0-9]*$";

type OTPFieldProps<T extends ValidComponent = "div"> = OTPFieldPrimitive.OTPFieldRootProps<T> & {
  class?: string;
  /** corvu `onValueChange` — maps to kobalte `onChange`. */
  onValueChange?: (value: string) => void;
  /** corvu `contextId` — kobalte has no equivalent (no keyed nested OTP contexts). */
  contextId?: string;
};

const OTPField = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, OTPFieldProps<T>>,
) => {
  const rest = omit(props as OTPFieldProps, "class", "onChange", "onValueChange", "contextId");
  return (
    <OTPFieldPrimitive.Root
      class={cn(
        "flex items-center gap-2 disabled:cursor-not-allowed has-[:disabled]:opacity-42",
        props.class,
      )}
      onChange={props.onChange ?? props.onValueChange}
      {...rest}
    />
  );
};

// corvu Input accepted `contextId`; kobalte has no equivalent.
const OTPFieldInput = OTPFieldPrimitive.Input;

const OTPFieldGroup: Component<LayoutProps<"div">> = (props) => {
  const rest = omit(props, "class");
  return <div class={cn("flex items-center gap-1.5", props.class)} {...rest} />;
};

const OTPFieldSlot: Component<LayoutProps<"div"> & { index: number }> = (props) => {
  const rest = omit(props, "class", "index");
  const context = useOTPFieldContext();
  const char = () => context.value()[props.index];
  const showFakeCaret = () => context.value().length === props.index && context.isInserting();

  // Separate 34 x 50 px cells with the strong border, a mono 16 px character that rises 9 px into
  // place over 240 ms, and the focus edge (border plus a 1 px ring in `--ring`) on the active cell;
  // each cell draws its own.
  return (
    <div
      class={cn(
        "relative flex h-12.5 w-8.5 items-center justify-center rounded-md border border-input bg-card font-mono text-base font-semibold leading-none text-foreground",
        props.class,
      )}
      {...rest}
    >
      <div
        class={cn(
          "pointer-events-none absolute -inset-px z-10 rounded-[inherit]",
          context.activeSlots().includes(props.index) && "border border-ring ring-1 ring-ring",
        )}
      />
      <Show when={char()}>
        {(shown) => (
          <span class="animate-in fade-in-0 slide-in-from-bottom-[9px] duration-240 ease-out">
            {shown()}
          </span>
        )}
      </Show>
      <Show when={showFakeCaret()}>
        <div class="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div class="h-6 w-px animate-caret-blink bg-foreground" />
        </div>
      </Show>
    </div>
  );
};

const OTPFieldSeparator: Component<LayoutProps<"div">> = (props) => {
  return (
    <div {...props}>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        class="size-6"
      >
        <circle cx="12.1" cy="12.1" r="1" />
      </svg>
    </div>
  );
};

export { OTPField, OTPFieldInput, OTPFieldGroup, OTPFieldSlot, OTPFieldSeparator };

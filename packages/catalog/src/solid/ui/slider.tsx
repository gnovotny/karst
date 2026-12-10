/*
 * A 5 px pill track whose press area reaches 9 px above and below it, a 16 px thumb without a
 * border and with a small shadow, the label row above the track, the field at half opacity while
 * disabled. The slider keeps its compound parts and the thumb's native input.
 */
import type { JSX, ValidComponent } from "@solidjs/web";
import { omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as SliderPrimitive from "@kobalte/core/slider";

import { cn } from "../lib/utils";
import { Label } from "./label";

type SliderRootProps<T extends ValidComponent = "div"> = SliderPrimitive.SliderRootProps<T> & {
  class?: string | undefined;
};

const Slider = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SliderRootProps<T>>,
) => {
  const others = omit(props as SliderRootProps, "class");
  return (
    <SliderPrimitive.Root
      class={cn(
        "relative flex w-full touch-none select-none flex-col gap-[7px] data-[disabled]:opacity-50",
        props.class,
      )}
      {...others}
    />
  );
};

type SliderTrackProps<T extends ValidComponent = "div"> = SliderPrimitive.SliderTrackProps<T> & {
  class?: string | undefined;
};

const SliderTrack = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SliderTrackProps<T>>,
) => {
  const others = omit(props as SliderTrackProps, "class");
  return (
    <SliderPrimitive.Track
      class={cn(
        "relative my-2 h-[5px] w-full grow cursor-pointer rounded-full bg-input before:absolute before:-inset-y-[9px] before:inset-x-0 data-[disabled]:cursor-not-allowed",
        props.class,
      )}
      {...others}
    />
  );
};

type SliderFillProps<T extends ValidComponent = "div"> = SliderPrimitive.SliderFillProps<T> & {
  class?: string | undefined;
};

const SliderFill = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SliderFillProps<T>>,
) => {
  const others = omit(props as SliderFillProps, "class");
  return (
    <SliderPrimitive.Fill
      class={cn("absolute h-full rounded-[inherit] bg-primary", props.class)}
      {...others}
    />
  );
};

type SliderThumbProps<T extends ValidComponent = "span"> = SliderPrimitive.SliderThumbProps<T> & {
  class?: string | undefined;
  children?: JSX.Element;
};

const SliderThumb = <T extends ValidComponent = "span">(
  props: PolymorphicProps<T, SliderThumbProps<T>>,
) => {
  const others = omit(props as SliderThumbProps, "class", "children");
  return (
    <SliderPrimitive.Thumb
      class={cn(
        "top-[calc(50%-0.5rem)] block size-4 cursor-grab rounded-full bg-foreground shadow-sm outline-none focus-visible:ring-1 focus-visible:ring-ring data-[disabled]:cursor-not-allowed data-[dragging]:cursor-grabbing",
        props.class,
      )}
      {...others}
    >
      <SliderPrimitive.Input />
    </SliderPrimitive.Thumb>
  );
};

type SliderLabelProps<T extends ValidComponent = "label"> = SliderPrimitive.SliderLabelProps<T> & {
  class?: string | undefined;
};

const SliderLabel = <T extends ValidComponent = "label">(
  props: PolymorphicProps<T, SliderLabelProps<T>>,
) => {
  const others = omit(props as SliderLabelProps, "class");
  return (
    <SliderPrimitive.Label
      as={Label}
      class={cn("text-sm leading-5 text-foreground", props.class)}
      {...others}
    />
  );
};

type SliderValueLabelProps<T extends ValidComponent = "label"> =
  SliderPrimitive.SliderValueLabelProps<T> & { class?: string | undefined };

const SliderValueLabel = <T extends ValidComponent = "label">(
  props: PolymorphicProps<T, SliderValueLabelProps<T>>,
) => {
  const others = omit(props as SliderValueLabelProps, "class");
  return (
    <SliderPrimitive.ValueLabel
      as={Label}
      class={cn("font-normal tabular-nums text-muted-foreground", props.class)}
      {...others}
    />
  );
};

export { Slider, SliderTrack, SliderFill, SliderThumb, SliderLabel, SliderValueLabel };

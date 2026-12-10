/*
 * A 4 px pill track, a fill whose width eases over 180 ms, and an indeterminate fill that travels
 * the track every 1.42 s. The travel is tw-animate's enter keyframe: the fill rests at 286 % of its
 * width (the far end) and enters from 386 % behind that.
 */
import type { JSX, ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as ProgressPrimitive from "@kobalte/core/progress";

import { Label } from "./label";

type ProgressRootProps<T extends ValidComponent = "div"> =
  ProgressPrimitive.ProgressRootProps<T> & { children?: JSX.Element };

const Progress = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ProgressRootProps<T>>,
) => {
  const others = omit(props as ProgressRootProps, "children");
  return (
    <ProgressPrimitive.Root {...others}>
      {props.children}
      <ProgressPrimitive.Track class="relative h-1 w-full overflow-hidden rounded-full bg-input">
        <ProgressPrimitive.Fill class="h-full w-[var(--kb-progress-fill-width,0%)] rounded-[inherit] bg-primary transition-[width] duration-180 ease-out data-[indeterminate]:w-[35%] data-[indeterminate]:translate-x-[286%] data-[indeterminate]:animate-in data-[indeterminate]:slide-in-from-left-[386%] data-[indeterminate]:repeat-infinite data-[indeterminate]:duration-[1.42s] data-[indeterminate]:ease-in-out data-[indeterminate]:transition-none data-[indeterminate]:motion-reduce:translate-x-0 rtl:data-[indeterminate]:-translate-x-[286%] rtl:data-[indeterminate]:slide-in-from-right-[386%] rtl:data-[indeterminate]:motion-reduce:translate-x-0" />
      </ProgressPrimitive.Track>
    </ProgressPrimitive.Root>
  );
};

const ProgressLabel: Component<ProgressPrimitive.ProgressLabelProps> = (props) => {
  return <ProgressPrimitive.Label as={Label} {...props} />;
};

const ProgressValueLabel: Component<ProgressPrimitive.ProgressValueLabelProps> = (props) => {
  return <ProgressPrimitive.ValueLabel as={Label} {...props} />;
};

export { Progress, ProgressLabel, ProgressValueLabel };

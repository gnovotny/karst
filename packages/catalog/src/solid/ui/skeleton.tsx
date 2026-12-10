import type { JSX, ValidComponent } from "@solidjs/web";
import { omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as SkeletonPrimitive from "@kobalte/core/skeleton";

import { cn } from "../lib/utils";

// A 5 px round muted fill that pulses over 1.25 s, ease-in-out. It has no minimum height: the
// caller sizes a skeleton, and a minimum height would outgrow a caller's `h-4`. With reduced motion
// the theme's reduced-motion rule (`theme.css`), which cuts every animation to one near-instant
// run, stops the pulse, and a utility cannot override that rule.

type SkeletonRootProps<T extends ValidComponent = "div"> =
  SkeletonPrimitive.SkeletonRootProps<T> & { class?: string | undefined };

const Skeleton = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SkeletonRootProps<T>>,
) => {
  const others = omit(props as SkeletonRootProps, "class", "style");
  // Kobalte sizes the root inline (width 100%, height auto) when width or height is not given,
  // which beats a caller's `h-*` and `w-*`; the size the caller left out is cleared, and the
  // caller's own style object still applies; a style string passes through as given, sizes and all.
  // Its `data-animate` renders as a bare attribute, so the pulse matches on its presence.
  const style = () => (props as { style?: JSX.CSSProperties | string }).style;
  return (
    <SkeletonPrimitive.Root
      class={cn(
        "rounded-[calc(var(--radius)-3px)] bg-muted data-[animate]:animate-[pulse_1.25s_ease-in-out_infinite]",
        props.class,
      )}
      {...others}
      style={
        typeof style() === "string"
          ? style()
          : {
              ...(props.width === undefined && !props.circle ? { width: undefined } : {}),
              ...(props.height === undefined ? { height: undefined } : {}),
              ...(style() as JSX.CSSProperties | undefined),
            }
      }
    />
  );
};

export { Skeleton };

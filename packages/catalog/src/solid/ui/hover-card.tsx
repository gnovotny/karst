import type { ValidComponent } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit } from "solid-js";

import * as HoverCardPrimitive from "@kobalte/core/hover-card";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { cn, TOP_LAYER } from "../lib/utils";

const HoverCardTrigger = HoverCardPrimitive.Trigger;

const HoverCard: Component<HoverCardPrimitive.HoverCardRootProps> = (props) => {
  return <HoverCardPrimitive.Root gutter={4} {...props} />;
};

type HoverCardContentProps<T extends ValidComponent = "div"> =
  HoverCardPrimitive.HoverCardContentProps<T> & {
    class?: string | undefined;
  };

// The card enters as Popover does. Kobalte
// unmounts a closed card at once, so there is no exit animation.
const HoverCardContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, HoverCardContentProps<T>>,
) => {
  const others = omit(props as HoverCardContentProps, "class");
  return (
    <HoverCardPrimitive.Portal>
      <HoverCardPrimitive.Content
        class={cn(
          "z-50 w-64 origin-[var(--kb-hovercard-content-transform-origin)] rounded-[calc(var(--radius)-1px)] bg-popover p-4 text-popover-foreground ring-1 ring-input dark:shadow-md outline-none animate-in fade-in-0 zoom-in-[0.96] slide-in-from-top-[6px] duration-120 ease-out",
          props.class,
        )}
        {...TOP_LAYER}
        {...others}
      />
    </HoverCardPrimitive.Portal>
  );
};

export { HoverCard, HoverCardTrigger, HoverCardContent };

import type { ValidComponent } from "@solidjs/web";
import { Show, omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as ResizablePrimitive from "@kobalte/core/resizable";

import GripVertical from "@lucide/solid/icons/grip-vertical";

import { cn } from "../lib/utils";

// corvu `contextId` — kobalte has no keyed-context equivalent on Root/Panel/Handle.
type ResizableProps<T extends ValidComponent = "div"> = ResizablePrimitive.RootProps<T> & {
  class?: string;
};

const Resizable = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ResizableProps<T>>,
) => {
  const rest = omit(props as ResizableProps, "class");
  return (
    <ResizablePrimitive.Root
      class={cn("flex size-full data-[orientation=vertical]:flex-col", props.class)}
      {...rest}
    />
  );
};

// corvu `contextId` — kobalte Panel has no equivalent. Passthrough; leftover `contextId` is a no-op.
const ResizablePanel = ResizablePrimitive.Panel;

type ResizableHandleProps<T extends ValidComponent = "button"> =
  ResizablePrimitive.HandleProps<T> & {
    class?: string;
    withHandle?: boolean;
  };

const ResizableHandle = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, ResizableHandleProps<T>>,
) => {
  const rest = omit(props as ResizableHandleProps, "class", "withHandle");
  return (
    <ResizablePrimitive.Handle
      class={cn(
        "relative flex w-px shrink-0 items-center justify-center bg-border after:absolute after:inset-y-0 after:left-1/2 after:w-1 after:-translate-x-1/2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[orientation=vertical]:h-px data-[orientation=vertical]:w-full data-[orientation=vertical]:after:left-0 data-[orientation=vertical]:after:h-1 data-[orientation=vertical]:after:w-full data-[orientation=vertical]:after:-translate-y-1/2 data-[orientation=vertical]:after:translate-x-0 [&[data-orientation=vertical]>div]:rotate-90",
        props.class,
      )}
      {...rest}
    >
      <Show when={props.withHandle}>
        <div class="z-10 flex h-4 w-3 items-center justify-center rounded-sm border bg-border">
          <GripVertical class="size-2.5" />
        </div>
      </Show>
    </ResizablePrimitive.Handle>
  );
};

export { Resizable, ResizablePanel, ResizableHandle };

import type { JSX, ValidComponent } from "@solidjs/web";
import { createMemo, createSignal, omit, onCleanup } from "solid-js";

import * as CollapsiblePrimitive from "@kobalte/core/collapsible";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { cn } from "../lib/utils";

const Collapsible = CollapsiblePrimitive.Root;

const CollapsibleTrigger = CollapsiblePrimitive.Trigger;

const CollapsibleContent = CollapsiblePrimitive.Content;

/** How long `CollapsiblePanel` stays mounted after closing; the `kb-collapsible-up` animation's length. */
const COLLAPSIBLE_PANEL_EXIT_MS = 200;

/** Content props without `exitDuration`, which stays in step with the 0.2 s keyframes. */
type CollapsiblePanelProps<T extends ValidComponent | HTMLElement = HTMLElement> = Omit<
  CollapsiblePrimitive.CollapsibleContentProps<T>,
  "exitDuration"
> & {
  class?: string | undefined;
  children?: JSX.Element;
};

/**
 * Collapsible content that animates its height and opacity in both directions. The open animation
 * ends at natural height, so content that grows while open is not clipped. Reduced motion shortens
 * both to near zero; the closed content stays collapsed until it unmounts. Under a `forceMount` root,
 * closed content stays mounted at zero height, and a panel closed at mount plays no close animation
 * until it has been opened once (`data-opened`): it has no height to close from.
 *
 * Both animations run to `--kb-collapsible-content-height`. Kobalte measures it once, when the
 * content mounts, before content that renders in an effect (Markdown) has filled it in, and never
 * again under `forceMount`. The panel sets it from its content's observed height instead, so a
 * panel opens to, and closes from, the height it has now.
 */
const CollapsiblePanel = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, CollapsiblePanelProps<T>>,
) => {
  const others = omit(
    props as CollapsiblePanelProps & { exitDuration?: number },
    "class",
    "children",
    "exitDuration",
    "style",
  );
  const context = CollapsiblePrimitive.useCollapsibleContext();
  const opened = createMemo((was: boolean | undefined) => was === true || context.isOpen());
  const [height, setHeight] = createSignal<number | undefined>(undefined);
  let content: HTMLDivElement | undefined;
  const observer =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver((entries) => {
          const panel = content?.parentElement;
          const size = entries.at(-1)?.borderBoxSize[0]?.blockSize;
          if (panel == null || size === undefined) return;
          // The panel's own border and padding sit outside the observed content.
          const box = getComputedStyle(panel);
          const edges = [
            box.borderTopWidth,
            box.borderBottomWidth,
            box.paddingTop,
            box.paddingBottom,
          ];
          setHeight(edges.reduce((sum, edge) => sum + (parseFloat(edge) || 0), size));
        });
  onCleanup(() => observer?.disconnect());
  // The content element is new each time the panel mounts (`forceMount` aside).
  const observe = (node: HTMLDivElement): void => {
    if (content !== undefined) observer?.unobserve(content);
    content = node;
    observer?.observe(node);
  };
  const style = (): JSX.CSSProperties | undefined => {
    const own = typeof props.style === "object" ? (props.style as JSX.CSSProperties) : undefined;
    const measured = height();
    return measured === undefined
      ? own
      : { ...own, "--kb-collapsible-content-height": `${measured}px` };
  };
  return (
    <CollapsiblePrimitive.Content
      class={cn(
        "overflow-hidden data-[closed]:h-0 data-[expanded]:animate-kb-collapsible-down data-[closed]:data-[opened]:animate-kb-collapsible-up",
        props.class,
      )}
      {...others}
      style={style()}
      data-opened={opened() ? "" : undefined}
      exitDuration={COLLAPSIBLE_PANEL_EXIT_MS}
    >
      <div ref={observe} class="flow-root">
        {props.children}
      </div>
    </CollapsiblePrimitive.Content>
  );
};

export { Collapsible, CollapsibleTrigger, CollapsibleContent, CollapsiblePanel };
export type { CollapsiblePanelProps };

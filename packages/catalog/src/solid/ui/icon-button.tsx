// An icon-only Button: `label` is its accessible name and, by default, its tooltip's text.
import type { JSX } from "@solidjs/web";
import { createSignal, createUniqueId, omit } from "solid-js";

import type { PolymorphicProps } from "@kobalte/core/polymorphic";

import { Button, type ButtonProps } from "./button";
import { Tooltip, TooltipContent, TooltipTrigger, type TooltipSide } from "./tooltip";

type IconButtonSize = Extract<
  NonNullable<ButtonProps["size"]>,
  "icon-xs" | "icon-sm" | "icon" | "icon-lg"
>;

type IconButtonProps = Omit<
  PolymorphicProps<"button", ButtonProps<"button">>,
  "as" | "size" | "children" | "aria-label" | "loadingLabel"
> & {
  /** Names the button: its `aria-label` and, unless `tooltip` gives other text, the tooltip. */
  label: string;
  /** On by default with `label` as its text; a string replaces the text, `false` drops the tooltip. */
  tooltip?: boolean | string | undefined;
  /** The side the tooltip prefers; it flips when there is no room. Default `top`. */
  tooltipPlacement?: TooltipSide | undefined;
  /** 24, 32 (default), 36 or 40 px square. */
  size?: IconButtonSize | undefined;
  /** Attributes for the portalled tooltip element, such as a host's overlay marker. */
  tooltipMarks?: Readonly<Record<string, string>> | undefined;
  /** The icon. */
  children: JSX.Element;
};

/**
 * The tooltip's text and whether it may describe the button. The text is `tooltip` when that is a
 * string, else the label. A tip that only repeats the label would be announced twice, so it
 * describes the button only when its text differs.
 */
function tipOf(label: string, tooltip: IconButtonProps["tooltip"]) {
  const text = typeof tooltip === "string" ? tooltip : label;
  return { text, describes: text !== label };
}

/** A button that shows only an icon; `label` names it for assistive technology and in its tooltip. */
function IconButton(props: IconButtonProps): JSX.Element {
  const passed = omit(
    props,
    "as" as keyof IconButtonProps,
    "label",
    "tooltip",
    "tooltipPlacement",
    "tooltipMarks",
    "class",
    "variant",
    "size",
    "children",
    "aria-describedby",
  );
  const tipId = createUniqueId();
  const [tipOpen, setTipOpen] = createSignal(false);
  const tip = () => tipOf(props.label, props.tooltip);
  // While an open tip says more than the label, it describes the button; otherwise the caller's
  // own description stands.
  const description = () =>
    tipOpen() && tip().describes ? `${tipId}-content` : props["aria-describedby"];
  return (
    <Tooltip
      id={tipId}
      onOpenChange={setTipOpen}
      disabled={props.tooltip === false}
      placement={props.tooltipPlacement ?? "top"}
    >
      <TooltipTrigger
        {...passed}
        aria-label={props.label}
        aria-describedby={description()}
        as={Button}
        // Without a size the square is 32 px.
        size={props.size ?? "icon-sm"}
        variant={props.variant}
        class={props.class}
      >
        {props.children}
      </TooltipTrigger>
      <TooltipContent {...props.tooltipMarks}>{tip().text}</TooltipContent>
    </Tooltip>
  );
}

export { IconButton };
export type { IconButtonProps, IconButtonSize };

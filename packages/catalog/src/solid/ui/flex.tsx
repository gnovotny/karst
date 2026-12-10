import type { Component } from "solid-js";
import { merge, omit } from "solid-js";

import { cn } from "../lib/utils";
import type { LayoutProps } from "./layout-props";

type JustifyContent = "start" | "end" | "center" | "between" | "around" | "evenly";
type AlignItems = "start" | "end" | "center" | "baseline" | "stretch";
type FlexDirection = "row" | "col" | "row-reverse" | "col-reverse";

type FlexProps = LayoutProps<"div"> & {
  /** Direction of the child arrangement. Defaults to row. */
  flexDirection?: FlexDirection;
  /** Distribution along the main axis. Defaults to between. */
  justifyContent?: JustifyContent;
  /** Alignment across the main axis. Defaults to center. */
  alignItems?: AlignItems;
};

const Flex: Component<FlexProps> = (rawProps) => {
  const props = merge(
    {
      flexDirection: "row",
      justifyContent: "between",
      alignItems: "center",
    } satisfies FlexProps,
    rawProps,
  );
  const others = omit(props, "flexDirection", "justifyContent", "alignItems", "class");

  return (
    <div
      class={cn(
        "flex w-full",
        flexDirectionClassNames[props.flexDirection],
        justifyContentClassNames[props.justifyContent],
        alignItemsClassNames[props.alignItems],
        props.class,
      )}
      {...others}
    />
  );
};

export { Flex };

const justifyContentClassNames: { [key in JustifyContent]: string } = {
  start: "justify-start",
  end: "justify-end",
  center: "justify-center",
  between: "justify-between",
  around: "justify-around",
  evenly: "justify-evenly",
};

const alignItemsClassNames: { [key in AlignItems]: string } = {
  start: "items-start",
  end: "items-end",
  center: "items-center",
  baseline: "items-baseline",
  stretch: "items-stretch",
};

const flexDirectionClassNames: { [key in FlexDirection]: string } = {
  row: "flex-row",
  col: "flex-col",
  "row-reverse": "flex-row-reverse",
  "col-reverse": "flex-col-reverse",
};

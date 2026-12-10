import type { Component } from "solid-js";
import { merge, omit } from "solid-js";

import type { LayoutProps } from "./layout-props";

type AspectRatioProps = LayoutProps<"div"> & {
  /** Width divided by height. Defaults to one. */
  ratio?: number;
};

const AspectRatio: Component<AspectRatioProps> = (rawProps) => {
  const props = merge({ ratio: 1 / 1 }, rawProps);
  const others = omit(props, "ratio");
  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        "padding-bottom": `${100 / props.ratio}%`,
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
        }}
        {...others}
      />
    </div>
  );
};

export { AspectRatio };

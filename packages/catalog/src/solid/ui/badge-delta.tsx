// Probably derived from tremor-raw (Apache-2.0) through solid-ui; modified by Karst. See ../NOTICE.md.
import type { Component } from "solid-js";
import { omit } from "solid-js";

import type { BadgeProps } from "./badge";
import { Badge } from "./badge";

type DeltaType = "increase" | "moderateIncrease" | "unchanged" | "moderateDecrease" | "decrease";

// Each delta type's arrow (Tabler's arrow icons) and Badge status variant. The badge draws its
// icons at 12 px.
const DELTAS: {
  readonly [key in DeltaType]: {
    readonly paths: readonly string[];
    readonly variant: "success" | "warning" | "error";
  };
} = {
  increase: { paths: ["M12 5l0 14", "M18 11l-6 -6", "M6 11l6 -6"], variant: "success" },
  moderateIncrease: { paths: ["M17 7l-10 10", "M8 7l9 0l0 9"], variant: "success" },
  unchanged: { paths: ["M5 12l14 0", "M13 18l6 -6", "M13 6l6 6"], variant: "warning" },
  moderateDecrease: { paths: ["M7 7l10 10", "M17 8l0 9l-9 0"], variant: "error" },
  decrease: { paths: ["M12 5l0 14", "M18 13l-6 6", "M6 13l6 6"], variant: "error" },
};

type BadgeDeltaProps = Omit<BadgeProps, "variant"> & {
  deltaType: DeltaType;
};

const BadgeDelta: Component<BadgeDeltaProps> = (props) => {
  const others = omit(props, "children", "deltaType");
  return (
    <Badge variant={DELTAS[props.deltaType].variant} {...others}>
      <span class="inline-flex items-center gap-1">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          {DELTAS[props.deltaType].paths.map((d) => (
            <path d={d} />
          ))}
        </svg>
        {props.children}
      </span>
    </Badge>
  );
};

export { BadgeDelta };

// Probably derived from tremor-raw (Apache-2.0) through solid-ui; modified by Karst. See ../NOTICE.md.
//
// A `progressbar` ring: the track in the strong border colour (`stroke-input`), the arc in
// `--primary` (ruling T4) running anticlockwise from the top and easing over 160 ms. Sizes are the
// catalog's.
import type { ComponentProps } from "@solidjs/web";
import type { Component } from "solid-js";
import { omit } from "solid-js";

import { cn } from "../lib/utils";

type Size = "xs" | "sm" | "md" | "lg" | "xl";

/** Outer radius and stroke width, in px, of each preset size. */
const PRESETS: Readonly<Record<Size, readonly [outer: number, stroke: number]>> = {
  xs: [15, 3],
  sm: [19, 4],
  md: [32, 6],
  lg: [52, 8],
  xl: [80, 10],
};

type ProgressCircleProps = ComponentProps<"div"> & {
  value?: number;
  size?: Size;
  radius?: number;
  strokeWidth?: number;
  showAnimation?: boolean;
};

/** The value as a percentage: missing or non-finite reads as 0, and the rest pins to 0..100. */
function percentOf(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  return value >= 100 ? 100 : value;
}

/**
 * The filled arc's dash pattern, in path units where the full ring measures 100 (the circles set
 * `pathLength`). `capShare` is one stroke width in those units. A round cap reaches half a stroke
 * past each end of a dash, so an arc of at least one stroke is drawn a stroke shorter and starts
 * half a stroke late, and its caps make up the length; a shorter arc keeps flat ends.
 */
function arcPattern(percent: number, capShare: number) {
  if (percent < capShare)
    return { array: `${percent} ${100 - percent}`, offset: 0, cap: "butt" } as const;
  const drawn = percent - capShare;
  return { array: `${drawn} ${100 - drawn}`, offset: -capShare / 2, cap: "round" } as const;
}

/** The fixed half of the root's progressbar semantics; `aria-valuenow` follows the value. */
const PROGRESSBAR = { role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100 } as const;

/**
 * One circle of the ring, centred in the square box, measuring 100 path units round. The track and
 * the arc differ only in dash and class.
 */
const Ring = (
  props: ComponentProps<"circle"> & { center: number; radius: number; width: number },
) => {
  const rest = omit(props, "center", "radius", "width");
  return (
    <circle
      cx={props.center}
      cy={props.center}
      r={props.radius}
      pathLength={100}
      fill="transparent"
      stroke=""
      stroke-width={props.width}
      {...rest}
    />
  );
};

const ProgressCircle: Component<ProgressCircleProps> = (props) => {
  const rest = omit(
    props,
    "class",
    "children",
    "value",
    "size",
    "radius",
    "strokeWidth",
    "showAnimation",
  );
  const preset = () => PRESETS[props.size ?? "md"];
  const outer = () => props.radius ?? preset()[0];
  const stroke = () => props.strokeWidth ?? preset()[1];
  // The stroke is centred on the circle's path, so the path sits half a stroke inside the edge.
  const pathRadius = () => outer() - stroke() / 2;
  const percent = () => percentOf(props.value);
  const arc = () => arcPattern(percent(), (stroke() / (2 * Math.PI * pathRadius())) * 100);

  return (
    <div
      {...PROGRESSBAR}
      aria-valuenow={percent()}
      class={cn("relative flex flex-col items-center justify-center", props.class)}
      {...rest}
    >
      <svg
        aria-hidden="true"
        class="rotate-90 -scale-x-100"
        width={2 * outer()}
        height={2 * outer()}
        viewBox={`0 0 ${2 * outer()} ${2 * outer()}`}
      >
        <Ring center={outer()} radius={pathRadius()} width={stroke()} class="stroke-input" />
        <Ring
          center={outer()}
          radius={pathRadius()}
          width={stroke()}
          stroke-dasharray={arc().array}
          stroke-dashoffset={arc().offset}
          stroke-linecap={arc().cap}
          class={cn(
            "stroke-primary",
            props.showAnimation !== false &&
              "transition-[stroke-dasharray,stroke-dashoffset] duration-160 ease-out",
          )}
        />
      </svg>
      <div class="absolute flex">{props.children}</div>
    </div>
  );
};

export { ProgressCircle };

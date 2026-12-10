import type { Component } from "solid-js";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  merge,
  onCleanup,
  Show,
  snapshot,
} from "solid-js";

import { TAG_HUES, tagHueAt, type TagHue } from "../../tag-palette";
import { DATE_LOCALE } from "../lib/dates";
import { cn } from "../lib/utils";

import type { Ref } from "@solid-primitives/refs";
import { mergeRefs } from "@solid-primitives/refs";
import type {
  ChartComponent,
  ChartData,
  ChartItem,
  ChartOptions,
  Plugin as ChartPlugin,
  ChartType,
  ChartTypeRegistry,
  LayoutItem,
  TooltipModel,
} from "chart.js";
import {
  ArcElement,
  BarController,
  BarElement,
  BubbleController,
  CategoryScale,
  Chart,
  defaults,
  DoughnutController,
  Filler,
  layouts,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PieController,
  PointElement,
  PolarAreaController,
  RadarController,
  RadialLinearScale,
  ScatterController,
  Tooltip,
} from "chart.js";

type TypedChartProps = {
  data: ChartData;
  options?: ChartOptions;
  plugins?: ChartPlugin[];
  ref?: Ref<HTMLCanvasElement | null>;
  /**
   * Classes of the box the chart fills, `h-80` tall unless they set a height. A responsive chart
   * takes this box's size, so the box holds only the canvas: inside a box sized by its content,
   * each resize would grow the chart again.
   */
  class?: string;
  width?: number | undefined;
  height?: number | undefined;
};

/** For charts whose labels are categories: bar, pie, doughnut and polar area (`LABEL_COLOR_TYPES`). */
type ChartColorsProps = {
  /** One palette hue per label, such as an enum field's value colors for its groups. */
  colors?: readonly TagHue[];
};

/** For bar charts; other types ignore it. */
type ValueLabelsProps = {
  /**
   * Each bar's value as text in the page, at the bar's end: above a vertical bar, past a
   * horizontal one, on the other side for a negative value.
   */
  valueLabels?: boolean;
};

type ChartProps = TypedChartProps &
  ChartColorsProps &
  ValueLabelsProps & {
    type: ChartType;
  };

type ChartContext = {
  chart: Chart;
  tooltip: TooltipModel<keyof ChartTypeRegistry>;
};

/** Chart types whose labels are the segments of one dataset. */
const SEGMENT_TYPES: ReadonlySet<ChartType> = new Set(["pie", "doughnut", "polarArea"]);
/** Chart types that color by label with `colors`; a line, radar, scatter or bubble chart does not. */
const LABEL_COLOR_TYPES: ReadonlySet<ChartType> = new Set(["bar", ...SEGMENT_TYPES]);

type ColorHolder =
  | { readonly backgroundColor?: unknown; readonly borderColor?: unknown }
  | undefined;

const setsColor = (holder: ColorHolder): boolean =>
  Boolean(holder?.backgroundColor || holder?.borderColor);

/**
 * Whether the chart already defines colors, so the default palette stays off: as Chart.js's Colors
 * plugin decides, a dataset, the options, an `options.elements` entry or a changed global default
 * names a background or border color.
 */
function definesColors(data: ChartData, options: ChartOptions | undefined): boolean {
  const elements = (options as { elements?: Readonly<Record<string, ColorHolder>> } | undefined)
    ?.elements;
  return (
    data.datasets.some(setsColor) ||
    setsColor(options as ColorHolder) ||
    (elements !== undefined && Object.values(elements).some(setsColor)) ||
    defaults.borderColor !== "rgba(0,0,0,0.1)" ||
    defaults.backgroundColor !== "rgba(0,0,0,0.1)"
  );
}

/**
 * `data` with tag palette colors. `resolve` turns a hue into a CSS color.
 * - With `colors` on a `LABEL_COLOR_TYPES` chart, every dataset that sets no color of its own takes
 *   `colors[n]` for label n; the palette continues past the end of `colors`. Other types ignore it.
 * - Without, the default palette applies only when the chart defines no colors (`definesColors`):
 *   a pie, donut or polar-area chart colors its segments by position, other charts each dataset.
 * Hover colors are the same colors: theme tokens are `oklch(...)`, from which Chart.js cannot
 * derive a hover shade. Segment borders keep Chart.js's default.
 */
export function paletteChartData(
  data: ChartData,
  type: ChartType,
  colors: readonly TagHue[] | undefined,
  options: ChartOptions | undefined,
  resolve: (hue: TagHue) => string,
): ChartData {
  if (!LABEL_COLOR_TYPES.has(type)) colors = undefined;
  if (colors === undefined && definesColors(data, options)) return data;
  const segments = SEGMENT_TYPES.has(type);
  const perLabel = colors !== undefined || segments;
  return {
    ...data,
    datasets: data.datasets.map((dataset, index) => {
      if (setsColor(dataset)) return dataset;
      // One color per position: the longer of the labels and this dataset's data.
      const length = Math.max(data.labels?.length ?? 0, dataset.data.length);
      const color = perLabel
        ? Array.from({ length }, (_, position) => resolve(colors?.[position] ?? tagHueAt(position)))
        : resolve(tagHueAt(index));
      const fill = { backgroundColor: color, hoverBackgroundColor: color };
      return segments
        ? { ...dataset, ...fill }
        : { ...dataset, ...fill, borderColor: color, hoverBorderColor: color };
    }),
  };
}

/** A palette hue as `element` resolves its `--tag-<hue>-foreground` theme token. */
function tokenResolver(element: Element): (hue: TagHue) => string {
  const style = getComputedStyle(element);
  return (hue) => style.getPropertyValue(`--tag-${hue}-foreground`).trim();
}

/** The theme variables the default options name as `var(--x)`: grid lines, labels and font. */
const OPTION_TOKENS = ["--input", "--muted-foreground", "--font-sans"] as const;

/** The root's resolved palette and option tokens and color scheme: what a theme change changes. */
function themeSignature(): string {
  const style = getComputedStyle(document.documentElement);
  return [
    style.colorScheme,
    ...TAG_HUES.map((hue) => style.getPropertyValue(`--tag-${hue}-foreground`).trim()),
    ...OPTION_TOKENS.map((name) => style.getPropertyValue(name).trim()),
  ].join("|");
}

/**
 * `options` with every `var(--name)` string replaced by the variable's value on `element`, since a
 * canvas cannot read CSS variables. A variable without a value drops its key, so Chart.js's
 * default applies.
 */
function resolveOptionVariables<T>(
  options: T,
  style: { getPropertyValue(name: string): string },
): T {
  const resolve = (value: unknown): unknown => {
    if (typeof value === "string") {
      const name = /^var\((--[\w-]+)\)$/u.exec(value)?.[1];
      return name === undefined ? value : style.getPropertyValue(name).trim() || undefined;
    }
    if (Array.isArray(value)) return value.map(resolve);
    if (
      value === null ||
      typeof value !== "object" ||
      Object.getPrototypeOf(value) !== Object.prototype
    )
      return value;
    const entries = Object.entries(value).map(([key, item]) => [key, resolve(item)] as const);
    return Object.fromEntries(entries.filter(([, item]) => item !== undefined));
  };
  return resolve(options) as T;
}

/**
 * Counts theme changes, so token colors are read again: a change of the root's `class`,
 * `data-kb-theme` or `style` attribute counts only when the resolved tokens or color scheme
 * differ (Kobalte's scroll lock writes `style` on every dialog open and close).
 */
function createThemeVersion(): () => number {
  const [version, setVersion] = createSignal(0);
  // Server rendering draws no chart; the effect that reads the version runs in the browser only.
  if (typeof MutationObserver === "undefined") return version;
  let signature = themeSignature();
  const observer = new MutationObserver(() => {
    const next = themeSignature();
    if (next === signature) return;
    signature = next;
    setVersion((value) => value + 1);
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-kb-theme", "style"],
  });
  onCleanup(() => observer.disconnect());
  return version;
}

/** Where a value label sits over the canvas, in CSS pixels, as the drawn chart places its bar. */
type LabelPlace = { readonly left: number; readonly top: number; readonly transform: string };

/** A value label's text: the number grouped as the catalog shows numbers (en-US). */
const VALUE_FORMAT = new Intl.NumberFormat(DATE_LOCALE);

type ValueLabel = {
  readonly key: string;
  readonly text: string;
  /** For a screen reader: the bar's category, and its dataset's label beside another's. */
  readonly of: string;
};

/** One label per numeric data point, keyed `<dataset>:<index>`; a null or missing value has none. */
function valueLabelsOf(data: ChartData): ValueLabel[] {
  return data.datasets.flatMap((dataset, set) =>
    dataset.data.flatMap((value, index) => {
      if (typeof value !== "number") return [];
      const of = [data.labels?.[index], data.datasets.length > 1 ? dataset.label : undefined]
        .filter((part) => part !== undefined && part !== "")
        .join(", ");
      return [{ key: `${set}:${index}`, text: VALUE_FORMAT.format(value), of }];
    }),
  );
}

/** A label's text-xs line (16 px) and its 4 px gap from the bar's end. */
const LABEL_HEIGHT = 20;
/** At least a text-xs tabular label's width, 8 px a character, and its 4 px gap. */
const labelWidth = (text: string) => 4 + 8 * text.length;

/**
 * A layout box Chart.js places; `wrapBoxes` reads its `options`. `display: false` keeps it out of
 * the boxes that share the width a vertical box may take (`visibleVerticalBoxCount`).
 */
type RoomBox = LayoutItem & {
  readonly options: { readonly display: false };
  readonly place: () => void;
};

/**
 * Room for the labels past the bars' ends, as a layout box: past the value axis's end (`end`) or
 * its start, sized to the labels of the values that point that way (a label's height for vertical
 * bars, the widest label for horizontal ones) and none without such a value. The lowest weight puts
 * it between the chart area and the legend or the axis's labels on that side.
 */
function labelRoom(chart: Chart, end: boolean): RoomBox {
  const horizontal = () => chart.options.indexAxis === "y";
  const room = () => {
    const texts = chart.data.datasets.flatMap((dataset) =>
      dataset.data.flatMap((value) =>
        typeof value === "number" && value < 0 !== end ? [VALUE_FORMAT.format(value)] : [],
      ),
    );
    if (texts.length === 0) return 0;
    return horizontal() ? Math.max(...texts.map(labelWidth)) : LABEL_HEIGHT;
  };
  const box: RoomBox = {
    options: { display: false },
    position: "top",
    weight: -1,
    fullSize: false,
    width: 0,
    height: 0,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    place: () => {
      box.position = horizontal() ? (end ? "right" : "left") : end ? "top" : "bottom";
    },
    isHorizontal: () => !horizontal(),
    update: (width, height) => {
      box.width = horizontal() ? room() : width;
      box.height = horizontal() ? height : room();
    },
    draw: () => {},
  };
  return box;
}
const ROOMS = new WeakMap<Chart, readonly RoomBox[]>();

/**
 * Reports, after each draw, where each visible bar's label goes: the end of the bar as drawn once
 * its animation ends. An HTML label over the canvas, as the HTML tooltip is, so the value is page
 * text; Chart.js has no value labels, and chartjs-plugin-datalabels paints them on the canvas.
 */
function valueLabelPlugin(report: (places: ReadonlyMap<string, LabelPlace>) => void): ChartPlugin {
  return {
    id: "karstValueLabels",
    start(chart) {
      const rooms = [labelRoom(chart, true), labelRoom(chart, false)];
      for (const room of rooms) layouts.addBox(chart, room);
      ROOMS.set(chart, rooms);
    },
    // Before the boxes are sorted by side: the bars' direction can change with the options.
    beforeLayout(chart) {
      for (const room of ROOMS.get(chart) ?? []) room.place();
    },
    stop(chart) {
      for (const room of ROOMS.get(chart) ?? []) layouts.removeBox(chart, room);
      ROOMS.delete(chart);
    },
    afterDatasetsDraw(chart) {
      const places = new Map<string, LabelPlace>();
      chart.data.datasets.forEach((_, set) => {
        if (!chart.isDatasetVisible(set)) return;
        chart.getDatasetMeta(set).data.forEach((element, index) => {
          const { x, y, base, horizontal } = element.getProps(
            ["x", "y", "base", "horizontal"],
            true,
          ) as { x: number; y: number; base: number; horizontal: boolean };
          const transform = horizontal
            ? x < base
              ? "translate(calc(-100% - 4px), -50%)"
              : "translate(4px, -50%)"
            : y > base
              ? "translate(-50%, 4px)"
              : "translate(-50%, calc(-100% - 4px))";
          places.set(`${set}:${index}`, { left: x, top: y, transform });
        });
      });
      report(places);
    },
  };
}

const labelStyle = (place: LabelPlace | undefined) =>
  place === undefined
    ? { visibility: "hidden" as const }
    : { left: `${place.left}px`, top: `${place.top}px`, transform: place.transform };

/** A hover redraws without moving a bar; only a moved or hidden bar changes the labels. */
const samePlaces = (
  left: ReadonlyMap<string, LabelPlace>,
  right: ReadonlyMap<string, LabelPlace>,
): boolean =>
  left.size === right.size &&
  [...left].every(([key, place]) => {
    const other = right.get(key);
    return (
      other !== undefined &&
      other.left === place.left &&
      other.top === place.top &&
      other.transform === place.transform
    );
  });

/** A CSS color a swatch can show: a string that is not empty or fully transparent, else "". */
export function swatchColor(color: unknown): string {
  if (typeof color !== "string" || color === "" || color === "transparent") return "";
  if (/^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/i.test(color)) return "";
  // The alpha after a slash (`rgb(0 0 0 / 0)`), or the fourth argument of rgba() and hsla().
  const alpha =
    /\/\s*([\d.]+)%?\s*\)$/.exec(color)?.[1] ??
    (/^(?:rgba|hsla)\(/i.test(color) ? /,\s*([\d.]+)%?\s*\)$/.exec(color)?.[1] : undefined);
  return alpha !== undefined && Number(alpha) === 0 ? "" : color;
}

const BaseChart: Component<ChartProps> = (rawProps) => {
  const [canvasRef, setCanvasRef] = createSignal<HTMLCanvasElement | null>();
  const theme = createThemeVersion();
  let chart: Chart | undefined;
  let fontsWatched = false;
  let previous: (ChartProps & { readonly theme: number }) | undefined;
  // Value labels at the places the last draw reported; each is hidden until a draw places it.
  const [places, setPlaces] = createSignal<ReadonlyMap<string, LabelPlace>>(new Map());
  let placed: ReadonlyMap<string, LabelPlace> = new Map();
  const labelPlugin = valueLabelPlugin((next) => {
    if (samePlaces(placed, next)) return;
    placed = next;
    setPlaces(next);
  });

  const props = merge(
    {
      width: 512,
      height: 512,
      options: { responsive: true } as ChartOptions,
      plugins: [] as ChartPlugin[],
    },
    rawProps,
  );

  // Only a bar has an end to put its value at.
  const labelled = () => props.valueLabels === true && props.type === "bar";
  // The render reads the configuration (the Show below), so pending data reaches the enclosing
  // Loading and a failed read its Errored; an effect's compute alone would only log the failure.
  const settings = createMemo(() => {
    const data = snapshot(props.data);
    return {
      type: props.type,
      data,
      colors: snapshot(props.colors),
      options: snapshot(props.options),
      plugins: snapshot(props.plugins),
      valueLabels: labelled(),
      labels: labelled() ? valueLabelsOf(data) : [],
      width: props.width,
      height: props.height,
    };
  });
  createEffect(
    () => ({ canvas: canvasRef(), config: { ...settings(), theme: theme() } }),
    ({ canvas, config }) => {
      if (canvas == null) return;
      // Token colors are read at creation and again on a data, colors or theme change.
      const themed = () => resolveOptionVariables(config.options, getComputedStyle(canvas));
      const painted = () =>
        paletteChartData(
          config.data,
          config.type,
          config.colors,
          config.options,
          tokenResolver(canvas),
        );
      if (
        chart === undefined ||
        previous?.type !== config.type ||
        previous.valueLabels !== config.valueLabels
      ) {
        const dimensions = chart === undefined ? undefined : ([chart.width, chart.height] as const);
        chart?.destroy();
        chart = new Chart(canvas.getContext("2d") as ChartItem, {
          type: config.type,
          data: painted(),
          options: themed(),
          plugins: config.valueLabels ? [...config.plugins, labelPlugin] : config.plugins,
        });
        if (dimensions !== undefined) chart.resize(...dimensions);
        // Axis and legend text measured in a fallback font: lay it out again once the web font
        // has loaded (once per chart).
        if (!fontsWatched && document.fonts?.status === "loading") {
          fontsWatched = true;
          void document.fonts.ready.then(() => chart?.update());
        }
      } else {
        if (
          previous.data !== config.data ||
          previous.colors !== config.colors ||
          previous.theme !== config.theme ||
          previous.options !== config.options
        ) {
          chart.data = painted();
          chart.options = themed();
          chart.update();
        }
        if (previous.width !== config.width || previous.height !== config.height) {
          chart.resize(config.width, config.height);
        }
      }
      previous = config;
    },
  );

  onCleanup(() => {
    chart?.destroy();
    chart = undefined;
    mergeRefs(props.ref, null);
  });

  Chart.register(Filler, Legend, Tooltip);
  return (
    <div class={cn("relative h-75 w-full", props.class)}>
      <Show when={settings()}>
        <canvas
          ref={mergeRefs(props.ref, (el) => setCanvasRef(el))}
          height={props.height}
          width={props.width}
        />
        <Show when={settings().valueLabels}>
          <For each={settings().labels}>
            {(label) => (
              <span
                data-slot="chart-value"
                class="pointer-events-none absolute whitespace-nowrap text-xs font-medium tabular-nums text-foreground"
                style={labelStyle(places().get(label.key))}
              >
                <Show when={label.of}>
                  <span class="sr-only">{label.of}: </span>
                </Show>
                {label.text}
              </span>
            )}
          </For>
        </Show>
      </Show>
    </div>
  );
};

/**
 * The external tooltip: 12 px padding on the card surface behind a 1 px strong border, 8 px radius,
 * 13 px text with tabular digits; the label, then one row per series of mark, name and a value
 * aligned to the end. Text goes in as text: labels and values can be record data.
 */
function showTooltip(context: ChartContext) {
  let el = document.getElementById("chartjs-tooltip");
  if (!el) {
    el = document.createElement("div");
    el.id = "chartjs-tooltip";
    el.setAttribute("role", "tooltip");
    document.body.appendChild(el);
  }

  const model = context.tooltip;
  if (model.opacity === 0 || !model.body) {
    el.style.opacity = "0";
    return;
  }

  el.className =
    "ml-2.5 mt-2.5 rounded-md border border-input bg-card p-3 text-xs text-card-foreground tabular-nums";
  const rows: HTMLElement[] = [];
  for (const title of model.title) {
    const strong = document.createElement("strong");
    strong.className = "block font-semibold";
    strong.textContent = title;
    rows.push(strong);
  }
  model.body
    .flatMap((body) => body.lines)
    .forEach((line, i) => {
      const colors = model.labelColors[i];
      // A series with a transparent fill (a line) shows its border color; a gradient or pattern
      // has no CSS text, and its swatch stays unpainted.
      const background = swatchColor(colors?.backgroundColor) || swatchColor(colors?.borderColor);
      const split = line.lastIndexOf(": ");
      const row = document.createElement("div");
      row.className = "mt-2 grid grid-cols-[1rem_auto_1fr] items-center gap-2";
      const mark = document.createElement("span");
      mark.className = "flex items-center";
      const swatch = document.createElement("span");
      swatch.className = "size-2 rounded-full";
      swatch.style.background = background;
      mark.append(swatch);
      const name = document.createElement("span");
      name.textContent = split < 0 ? line : line.slice(0, split);
      const value = document.createElement("span");
      value.className = "text-end";
      value.textContent = split < 0 ? "" : line.slice(split + 2);
      row.append(mark, name, value);
      rows.push(row);
    });
  el.replaceChildren(...rows);

  const pos = context.chart.canvas.getBoundingClientRect();
  el.style.opacity = "1";
  el.style.position = "absolute";
  el.style.left = `${pos.left + window.scrollX + model.caretX}px`;
  el.style.top = `${pos.top + window.scrollY + model.caretY}px`;
  el.style.pointerEvents = "none";
}

/** Chart text: 13 px in the theme's sans font. */
const AXIS_FONT = { size: 13, family: "var(--font-sans)" };

function createTypedChart<Extra extends object = Record<never, never>>(
  type: ChartType,
  components: ChartComponent[],
): Component<TypedChartProps & Extra> {
  const chartsWithScales: ChartType[] = ["bar", "line", "scatter"];
  const chartsWithLegends: ChartType[] = ["bar", "line"];

  const options: ChartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    scales: chartsWithScales.includes(type)
      ? {
          x: {
            border: { display: false },
            grid: { display: false },
            ticks: { color: "var(--muted-foreground)", font: AXIS_FONT, padding: 12 },
          },
          y: {
            border: { display: false },
            grid: { color: "var(--input)" },
            ticks: { color: "var(--muted-foreground)", font: AXIS_FONT },
          },
        }
      : {},
    plugins: {
      legend: chartsWithLegends.includes(type)
        ? {
            display: true,
            align: "end",
            labels: {
              usePointStyle: true,
              boxWidth: 6,
              boxHeight: 6,
              color: "var(--muted-foreground)",
              font: AXIS_FONT,
            },
          }
        : { display: false },
      tooltip: {
        enabled: false,
        external: (context) => showTooltip(context),
      },
    },
  };

  Chart.register(...components);
  return (props) => <BaseChart type={type} options={options} {...props} />;
}

const BarChart = /* #__PURE__ */ createTypedChart<ChartColorsProps & ValueLabelsProps>("bar", [
  BarController,
  BarElement,
  CategoryScale,
  LinearScale,
]);
const BubbleChart = /* #__PURE__ */ createTypedChart("bubble", [
  BubbleController,
  PointElement,
  LinearScale,
]);
const DonutChart = /* #__PURE__ */ createTypedChart<ChartColorsProps>("doughnut", [
  DoughnutController,
  ArcElement,
]);
const LineChart = /* #__PURE__ */ createTypedChart("line", [
  LineController,
  LineElement,
  PointElement,
  CategoryScale,
  LinearScale,
]);
const PieChart = /* #__PURE__ */ createTypedChart<ChartColorsProps>("pie", [
  PieController,
  ArcElement,
]);
const PolarAreaChart = /* #__PURE__ */ createTypedChart<ChartColorsProps>("polarArea", [
  PolarAreaController,
  ArcElement,
  RadialLinearScale,
]);
const RadarChart = /* #__PURE__ */ createTypedChart("radar", [
  RadarController,
  LineElement,
  PointElement,
  RadialLinearScale,
]);
const ScatterChart = /* #__PURE__ */ createTypedChart("scatter", [
  ScatterController,
  PointElement,
  LinearScale,
]);

export {
  BaseChart as Chart,
  BarChart,
  BubbleChart,
  DonutChart,
  LineChart,
  PieChart,
  PolarAreaChart,
  RadarChart,
  ScatterChart,
};

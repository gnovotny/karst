// @vitest-environment jsdom
import { createMemo, createSignal, Errored, flush, Loading } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import type { ChartData, ChartOptions, LayoutItem, Plugin } from "chart.js";
import { layouts } from "chart.js";
import { BarChart, Chart } from "../src/solid/ui/charts";
import { paletteChartData, swatchColor } from "../src/solid/ui/charts-impl";
import { mount, tick, waitUntil } from "./solid-harness";
const charts = vi.hoisted(
  () =>
    [] as {
      data: ChartData;
      options: ChartOptions;
      plugins: Plugin[];
      width: number;
      height: number;
      update: ReturnType<typeof vi.fn>;
      resize: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
    }[],
);
vi.mock("chart.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("chart.js")>();
  return {
    ...actual,
    Chart: class {
      static register = vi.fn();
      data: ChartData;
      options: ChartOptions;
      plugins: Plugin[];
      width = 512;
      height = 512;
      update = vi.fn();
      resize = vi.fn();
      destroy = vi.fn();
      constructor(
        _context: unknown,
        config: { data: ChartData; options: ChartOptions; plugins: Plugin[] },
      ) {
        this.data = config.data;
        this.options = config.options;
        this.plugins = config.plugins;
        charts.push(this);
      }
    },
  };
});
const cleanups: (() => void)[] = [];
// Theme tokens in theme.css's oklch form, which Chart.js cannot derive hover shades from, with a dark blue.
const BLUE = "oklch(0.4 0.13 255)",
  GREEN = "oklch(0.45 0.12 150)",
  AMBER = "oklch(0.5 0.12 70)",
  DARK_BLUE = "oklch(0.87 0.064 255)",
  GRID = "oklch(0.922 0.004 264)",
  DARK_GRID = "oklch(0.282 0.004 264)";
const tokens = document.createElement("style");
tokens.textContent =
  `:root { --tag-blue-foreground: ${BLUE}; --tag-green-foreground: ${GREEN}; --tag-amber-foreground: ${AMBER}; --input: ${GRID} } ` +
  `.dark { --tag-blue-foreground: ${DARK_BLUE}; --input: ${DARK_GRID} }`;
/** A dataset's palette fill: background, border and both hover colors. */
const painted = (color: string | string[]) => ({
  backgroundColor: color,
  hoverBackgroundColor: color,
  borderColor: color,
  hoverBorderColor: color,
});
document.head.append(tokens);
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  charts.splice(0);
  vi.restoreAllMocks();
  document.documentElement.classList.remove("dark");
});
async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}
test("async chart data settles before construction and later updates the same chart without an uninitialized effect", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const failure: unknown[] = [];
  let resolve!: (rows: readonly { label: string; count: number }[]) => void;
  const rows = new Promise<readonly { label: string; count: number }[]>((done) => {
    resolve = done;
  });
  const [version, setVersion] = createSignal(0);
  const view = mount(() => {
    const groups = createMemo(async () => {
      const revision = version();
      return (await rows).map((row) => ({ ...row, count: row.count + revision }));
    });
    return (
      <Errored
        fallback={(error) => {
          failure.push(error());
          return <p>Error</p>;
        }}
      >
        <Loading fallback={<p>Loading</p>}>
          <BarChart
            data={{
              labels: groups().map((row) => row.label),
              datasets: [{ label: "Count", data: groups().map((row) => row.count) }],
            }}
          />
        </Loading>
      </Errored>
    );
  });
  cleanups.push(view.dispose);
  await settle();
  expect(charts).toHaveLength(0);
  resolve([{ label: "active", count: 55 }]);
  await settle();
  await waitUntil(() => {
    flush();
    return failure.length > 0 || charts.length === 1;
  });
  expect(failure).toEqual([]);
  expect(charts).toHaveLength(1);
  expect(charts[0]!.data).toEqual({
    labels: ["active"],
    datasets: [{ label: "Count", data: [55], ...painted(BLUE) }],
  });
  setVersion(1);
  await settle();
  expect(failure).toEqual([]);
  expect(charts).toHaveLength(1);
  expect(charts[0]!.update).toHaveBeenCalled();
  expect(charts[0]!.data.datasets[0]!.data).toEqual([56]);
  view.dispose();
  cleanups.pop();
  expect(charts[0]!.destroy).toHaveBeenCalledTimes(1);
});
test("a chart's async data shows the Loading fallback while pending and reaches the Errored when it fails", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const failure: unknown[] = [];
  let reject!: (error: Error) => void;
  const rows = new Promise<readonly { label: string; count: number }[]>((_, fail) => {
    reject = fail;
  });
  const view = mount(() => {
    const groups = createMemo(async () => await rows);
    return (
      <Errored
        fallback={(error) => {
          failure.push(error());
          return <p>Error</p>;
        }}
      >
        <Loading fallback={<p>Loading</p>}>
          <BarChart
            data={{
              labels: groups().map((row) => row.label),
              datasets: [{ label: "Count", data: groups().map((row) => row.count) }],
            }}
          />
        </Loading>
      </Errored>
    );
  });
  cleanups.push(view.dispose);
  await settle();
  expect(view.host.textContent).toBe("Loading");
  const error = new Error("read failed");
  reject(error);
  await waitUntil(() => {
    flush();
    return failure.length > 0;
  });
  expect(failure).toEqual([error]);
  expect(view.host.textContent).toBe("Error");
  expect(charts).toHaveLength(0);
});

test("one initialized chart owns data/options updates, resize, type replacement and disposal", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const initial: ChartData = { labels: ["First"], datasets: [{ data: [1] }] };
  const next: ChartData = { labels: ["Next"], datasets: [{ data: [2] }] };
  const [data, setData] = createSignal(initial);
  const [options, setOptions] = createSignal<ChartOptions>({ responsive: false });
  const [width, setWidth] = createSignal(512);
  const [type, setType] = createSignal<"bar" | "pie">("bar");
  const view = mount(() => (
    <Chart type={type()} data={data()} options={options()} width={width()} height={256} />
  ));
  cleanups.push(view.dispose);
  await settle();
  expect(charts).toHaveLength(1);
  const first = charts[0]!;
  setData(next);
  setOptions({ responsive: true });
  await settle();
  expect(first.data).toEqual({ ...next, datasets: [{ data: [2], ...painted(BLUE) }] });
  expect(first.options).toEqual({ responsive: true });
  expect(first.update).toHaveBeenCalledTimes(1);
  expect(first.resize).not.toHaveBeenCalled();
  setWidth(640);
  await settle();
  expect(first.resize).toHaveBeenCalledExactlyOnceWith(640, 256);
  expect(first.update).toHaveBeenCalledTimes(1);
  setType("pie");
  await settle();
  expect(charts).toHaveLength(2);
  expect(first.destroy).toHaveBeenCalledTimes(1);
  // A pie colors each label; its segment borders keep Chart.js's default.
  expect(charts[1]!.data).toEqual({
    ...next,
    datasets: [{ data: [2], backgroundColor: [BLUE], hoverBackgroundColor: [BLUE] }],
  });
  expect(charts[1]!.resize).toHaveBeenCalledExactlyOnceWith(512, 512);
  view.dispose();
  cleanups.pop();
  expect(first.destroy).toHaveBeenCalledTimes(1);
  expect(charts[1]!.destroy).toHaveBeenCalledTimes(1);
});
test("palette and axis colors follow a theme change, not other root attribute writes, and take per-label colors", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const data: ChartData = { labels: ["open", "done"], datasets: [{ data: [1, 2] }] };
  const view = mount(() => <BarChart data={data} colors={["green", "amber"]} />);
  cleanups.push(view.dispose);
  await settle();
  expect(charts[0]!.data.datasets[0]).toMatchObject(painted([GREEN, AMBER]));
  view.dispose();
  cleanups.pop();
  const themed = mount(() => <BarChart data={data} />);
  cleanups.push(themed.dispose);
  await settle();
  const chart = charts[1]!;
  expect(chart.data.datasets[0]).toMatchObject(painted(BLUE));
  // The default options' `var(--x)` strings resolve; one without a value (`--font-sans` here) drops its key.
  const yAxis = () => (chart.options.scales as { y: { grid: { color: string }; ticks: object } }).y;
  expect(yAxis().grid.color).toBe(GRID);
  expect(yAxis().ticks).toEqual({ font: { size: 13 } });
  // A scroll lock's style write changes no token: no repaint.
  document.documentElement.style.overflow = "hidden";
  await new Promise((done) => setTimeout(done, 0));
  await settle();
  expect(chart.update).not.toHaveBeenCalled();
  document.documentElement.style.overflow = "";
  document.documentElement.classList.add("dark");
  await waitUntil(() => {
    flush();
    return chart.update.mock.calls.length > 0;
  });
  expect(chart.data.datasets[0]).toMatchObject(painted(DARK_BLUE));
  expect(yAxis().grid.color).toBe(DARK_GRID);
});
test("a chart fills a positioned box of its own, h-75 unless the caller's class sets a height", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const data: ChartData = { labels: ["a"], datasets: [{ data: [1] }] };
  // A responsive chart takes its parent's height; a parent shared with other content grows on every resize.
  const view = mount(() => (
    <section>
      <h2>Deals</h2>
      <BarChart data={data} />
      <BarChart class="h-64" data={data} />
    </section>
  ));
  cleanups.push(view.dispose);
  await settle();
  const boxes = [...view.host.querySelectorAll("canvas")].map((canvas) => canvas.parentElement!);
  expect(boxes.map((box) => box.tagName)).toEqual(["DIV", "DIV"]);
  expect(boxes.map((box) => box.childElementCount)).toEqual([1, 1]);
  expect(boxes.map((box) => box.className)).toEqual([
    "relative h-75 w-full",
    "relative w-full h-64",
  ]);
});
// flat-expenses (sweep17): "each bar labelled with its total" painted nothing an audit could read.
test("valueLabels shows each bar's value as page text, hidden until a draw places it at the bar's end", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const data: ChartData = {
    labels: ["Rent", "Refund", "Food", "Other"],
    datasets: [{ label: "Total", data: [1200, -40, 85.5, null] }],
  };
  const view = mount(() => <BarChart data={data} valueLabels />);
  cleanups.push(view.dispose);
  await settle();
  const labels = () => [...view.host.querySelectorAll<HTMLElement>('[data-slot="chart-value"]')];
  // A null value has no label; the text is there before the canvas draws, each value after its
  // category for a screen reader.
  expect(labels().map((label) => label.textContent)).toEqual([
    "Rent: 1,200",
    "Refund: -40",
    "Food: 85.5",
  ]);
  expect(labels().map((label) => label.querySelector(".sr-only")?.textContent)).toEqual([
    "Rent: ",
    "Refund: ",
    "Food: ",
  ]);
  expect(labels().map((label) => label.style.visibility)).toEqual(["hidden", "hidden", "hidden"]);
  const chart = charts[0]!;
  // Chart.js lays the labels' room out between the chart area and a top-right legend or an
  // axis's labels: a label's height past each end a bar points to, inside what surrounds it.
  const plugin = chart.plugins.find((entry) => entry.id === "karstValueLabels")!;
  const legend = side("top", 24, 1000);
  const below = side("bottom", 18, 0);
  const left = side("left", 30, 0);
  const vertical = laidOut(plugin, {}, data, [legend, below, left]);
  const [top, bottom] = vertical.rooms;
  expect(top).toMatchObject({ position: "top", top: legend.bottom, height: 20 });
  expect(top!.bottom).toBe(vertical.area.top);
  expect(bottom).toMatchObject({ position: "bottom", top: vertical.area.bottom, height: 20 });
  expect(bottom!.bottom).toBe(below.top);
  expect(left.right).toBe(vertical.area.left);
  expect(vertical.stopped).toEqual([legend, below, left]);
  // A draw reports each bar's end, as Chart.js places it once its animation ends.
  const bars = [
    { x: 40, y: 20, base: 200, horizontal: false },
    { x: 120, y: 230, base: 200, horizontal: false },
    { x: 200, y: 190, base: 200, horizontal: false },
    { x: 280, y: 200, base: 200, horizontal: false },
  ];
  (plugin.afterDatasetsDraw as (drawn: unknown) => void)({
    data,
    isDatasetVisible: () => true,
    getDatasetMeta: () => ({ data: bars.map((props) => ({ getProps: () => props })) }),
  });
  await settle();
  expect(
    labels().map(({ style }) => [style.left, style.top, style.transform, style.visibility]),
  ).toEqual([
    ["40px", "20px", "translate(-50%, calc(-100% - 4px))", ""],
    // A negative bar's label sits below its end.
    ["120px", "230px", "translate(-50%, 4px)", ""],
    ["200px", "190px", "translate(-50%, calc(-100% - 4px))", ""],
  ]);
  // Horizontal bars of positive values: the widest label's room on the right, none on the left
  // between the axis and the bars; a second dataset names its bars' dataset too.
  const twoSets: ChartData = {
    labels: ["Rent", "Food"],
    datasets: [
      { label: "May", data: [1200, 85] },
      { label: "June", data: [900, 90] },
    ],
  };
  const sideways = mount(() => (
    <>
      <BarChart data={twoSets} options={{ indexAxis: "y" }} valueLabels />
    </>
  ));
  cleanups.push(sideways.dispose);
  await settle();
  const axis = side("left", 30, 0);
  const across = laidOut(plugin, { indexAxis: "y" }, twoSets, [axis]);
  expect(across.rooms.map(({ position, width }) => [position, width])).toEqual([
    ["right", 4 + 8 * 5],
    ["left", 0],
  ]);
  expect(across.rooms[0]!.right).toBe(400);
  expect(across.area.left).toBe(axis.right);
  // The rooms are no visible boxes: the category axis may still take half the width, not a
  // third of that half.
  expect(axis.limits.at(-1)).toBe(400 / 2);
  expect(
    [...sideways.host.querySelectorAll('[data-slot="chart-value"]')]
      .slice(0, 4)
      .map((label) => label.textContent),
  ).toEqual(["Rent, May: 1,200", "Food, May: 85", "Rent, June: 900", "Food, June: 90"]);
  // Without valueLabels, or on another chart type, the box holds the canvas alone and the options
  // stay as given.
  const plain = mount(() => (
    <>
      <BarChart data={data} />
      <Chart type="pie" data={data} valueLabels />
    </>
  ));
  cleanups.push(plain.dispose);
  await settle();
  expect(plain.host.querySelectorAll('[data-slot="chart-value"]')).toHaveLength(0);
  expect(charts.slice(2).map((entry) => entry.plugins)).toEqual([[], []]);
});
type Side = LayoutItem & { readonly options: object; readonly limits: number[] };
/**
 * A legend or an axis's labels: a box of `size` on `position`, `weight` away from the chart area;
 * `limits` the widths Chart.js lets it take, each update.
 */
function side(position: "top" | "bottom" | "left" | "right", size: number, weight: number): Side {
  const across = position === "top" || position === "bottom";
  const box: Side = {
    position,
    weight,
    fullSize: false,
    options: {},
    limits: [],
    width: 0,
    height: 0,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    isHorizontal: () => across,
    update: (width, height) => {
      box.limits.push(width);
      box.width = across ? width : size;
      box.height = across ? size : height;
    },
    draw: () => {},
  };
  return box;
}
/**
 * `plugin`'s label rooms laid out by Chart.js's own layout in a 400 x 300 chart beside `others`,
 * the chart area, and the boxes left once the plugin stops.
 */
function laidOut(plugin: Plugin, options: object, data: ChartData, others: readonly Side[]) {
  const chart = { options: { layout: { padding: 0 }, ...options }, data, boxes: [...others] };
  const hook = (name: "start" | "beforeLayout" | "stop") =>
    (plugin[name] as unknown as (chart: unknown) => void)(chart);
  hook("start");
  hook("beforeLayout");
  layouts.update(chart as never, 400, 300);
  const rooms = chart.boxes.filter((box) => !others.includes(box)).map((box) => ({ ...box }));
  const area = (chart as unknown as { chartArea: Record<string, number> }).chartArea;
  hook("stop");
  return { rooms, area, stopped: [...chart.boxes] };
}
test("paletteChartData colors segments by position, other charts by dataset, and leaves chart-defined colors", () => {
  const resolve = (hue: string) => `var(${hue})`;
  const data: ChartData = { labels: ["a", "b"], datasets: [{ data: [1, 2] }, { data: [5, 6] }] };
  expect(
    paletteChartData(data, "bar", undefined, undefined, resolve).datasets.map(
      (dataset) => dataset.backgroundColor,
    ),
  ).toEqual(["var(blue)", "var(green)"]);
  expect(paletteChartData(data, "doughnut", undefined, undefined, resolve).datasets[0]).toEqual({
    data: [1, 2],
    backgroundColor: ["var(blue)", "var(green)"],
    hoverBackgroundColor: ["var(blue)", "var(green)"],
  });
  // Without labels a segment chart counts its data.
  expect(
    paletteChartData({ datasets: [{ data: [1, 2, 3] }] }, "pie", undefined, undefined, resolve)
      .datasets[0]!.backgroundColor,
  ).toEqual(["var(blue)", "var(green)", "var(amber)"]);
  // A color on a dataset, the options or options.elements keeps the palette off, as Chart.js's Colors plugin does.
  const own: ChartData = {
    labels: ["a"],
    datasets: [{ data: [1], backgroundColor: "black" }, { data: [2] }],
  };
  expect(paletteChartData(own, "bar", undefined, undefined, resolve)).toBe(own);
  expect(
    paletteChartData(
      data,
      "bar",
      undefined,
      { elements: { bar: { backgroundColor: "#f00" } } },
      resolve,
    ),
  ).toBe(data);
  expect(
    paletteChartData(data, "bar", undefined, { borderColor: "#f00" } as ChartOptions, resolve),
  ).toBe(data);
  // Explicit colors go by label, past a dataset that sets its own, and continue with the palette.
  expect(paletteChartData(own, "bar", ["red"], undefined, resolve).datasets).toEqual([
    own.datasets[0],
    { data: [2], ...painted(["var(red)"]) },
  ]);
  expect(
    paletteChartData(
      { labels: ["a", "b"], datasets: [{ data: [1, 2] }] },
      "bar",
      ["red"],
      undefined,
      resolve,
    ).datasets[0]!.backgroundColor,
  ).toEqual(["var(red)", "var(green)"]);
  // A line chart colors by dataset whatever colors says.
  expect(
    paletteChartData(
      { labels: ["a", "b"], datasets: [{ data: [1, 2] }] },
      "line",
      ["red"],
      undefined,
      resolve,
    ).datasets[0]!.backgroundColor,
  ).toBe("var(blue)");
});

test("a tooltip swatch color is any color but an empty or fully transparent one", () => {
  for (const color of ["rgb(0, 0, 0)", "rgba(0, 0, 0, 0.5)", "oklch(0.6 0.1 250)", "#3b82f6"])
    expect(swatchColor(color)).toBe(color);
  for (const clear of [
    "",
    "transparent",
    "rgba(0,0,0,0)",
    "hsla(0, 0%, 0%, 0.0)",
    "rgb(1 2 3 / 0)",
    "#0000",
    "#00000000",
    {},
  ])
    expect(swatchColor(clear)).toBe("");
});

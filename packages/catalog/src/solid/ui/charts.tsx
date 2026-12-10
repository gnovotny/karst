// Probably derived from tremor-raw (Apache-2.0) through solid-ui; modified by Karst. See ../NOTICE.md.
import { lazyExport } from "../lib/lazy-export";

// Chart.js loads on first render. The implementation is charts-impl.tsx.
const module = { moduleUrl: "karst/catalog/charts", load: () => import("./charts-impl") };

export const Chart = lazyExport(module, "Chart");
export const BarChart = lazyExport(module, "BarChart");
export const BubbleChart = lazyExport(module, "BubbleChart");
export const DonutChart = lazyExport(module, "DonutChart");
export const LineChart = lazyExport(module, "LineChart");
export const PieChart = lazyExport(module, "PieChart");
export const PolarAreaChart = lazyExport(module, "PolarAreaChart");
export const RadarChart = lazyExport(module, "RadarChart");
export const ScatterChart = lazyExport(module, "ScatterChart");

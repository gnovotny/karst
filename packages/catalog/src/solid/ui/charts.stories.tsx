import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { BarChart, DonutChart, LineChart } from "./charts";

const meta = { title: "Catalog/Charts" } satisfies Meta;

export default meta;

const MONTHS = ["Jun", "Jul", "Aug", "Sep", "Oct", "Nov"];

/** Two series of monthly orders. Hover a point for the tooltip. */
export const Line: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-2xl p-6">
      <LineChart
        data={{
          labels: MONTHS,
          datasets: [
            { label: "Online", data: [120, 148, 162, 155, 190, 214] },
            { label: "In store", data: [88, 92, 85, 101, 97, 110] },
          ],
        }}
      />
    </div>
  ),
};

/** Revenue per region, one hue per bar from `colors`. */
export const Bar: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-2xl p-6">
      <BarChart
        colors={["blue", "green", "amber", "purple"]}
        data={{
          labels: ["North", "South", "East", "West"],
          datasets: [{ label: "Revenue ($k)", data: [42, 31, 27, 38] }],
        }}
      />
    </div>
  ),
};

/** Tickets by status. */
export const Donut: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-sm p-6">
      <DonutChart
        class="h-64"
        data={{
          labels: ["Open", "In progress", "Waiting", "Closed"],
          datasets: [{ label: "Tickets", data: [14, 9, 4, 31] }],
        }}
      />
    </div>
  ),
};

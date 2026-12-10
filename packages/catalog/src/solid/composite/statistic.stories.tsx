import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Statistic } from "./statistic";

const meta = { title: "Catalog/Composite/Statistic" } satisfies Meta;

export default meta;

/** Bare and in a card, with increase, decrease, inverted and unchanged deltas. */
export const Deltas: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-6 p-6">
      <div class="grid gap-6 sm:grid-cols-4">
        <Statistic label="Revenue" value="$48,210" delta={0.124} />
        <Statistic label="Orders" value="1,204" delta={-0.031} />
        <Statistic label="Refund rate" value="2.4%" delta={-0.006} invert />
        <Statistic label="Open tickets" value={18} delta={0} deltaFormat="number" />
      </div>
      <div class="grid gap-4 sm:grid-cols-2">
        <Statistic
          card
          label="Active projects"
          value="24"
          description="Across all teams"
          delta={0.124}
        />
        <Statistic
          card
          label="Churned seats"
          value="7"
          description="This month"
          delta={3}
          deltaFormat="number"
          invert
        />
      </div>
    </div>
  ),
};

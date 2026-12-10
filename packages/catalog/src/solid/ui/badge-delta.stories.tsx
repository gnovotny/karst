import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { BadgeDelta } from "./badge-delta";

const meta = { title: "Catalog/BadgeDelta" } satisfies Meta;

export default meta;

/** Every delta type, on the page and on a card. */
export const DeltaTypes: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-4 p-6">
      {(["page", "card"] as const).map((surface) => (
        <div
          class={
            surface === "card"
              ? "flex flex-wrap gap-2 rounded-xl border bg-card p-4"
              : "flex flex-wrap gap-2"
          }
        >
          <BadgeDelta deltaType="increase">+12.4%</BadgeDelta>
          <BadgeDelta deltaType="moderateIncrease">+3.1%</BadgeDelta>
          <BadgeDelta deltaType="unchanged">0.0%</BadgeDelta>
          <BadgeDelta deltaType="moderateDecrease">-2.7%</BadgeDelta>
          <BadgeDelta deltaType="decrease">-9.8%</BadgeDelta>
        </div>
      ))}
    </div>
  ),
};

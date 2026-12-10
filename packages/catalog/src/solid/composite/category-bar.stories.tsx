import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "../ui/button";
import { CategoryBar } from "./category-bar";

const meta = { title: "Catalog/CategoryBar" } satisfies Meta;

export default meta;

/** Segments sized by value, palette hues by position or by `color`, and a zero-value segment. */
export const Default: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-md p-8">
      <CategoryBar
        segments={[
          { label: "Shipped", value: 64 },
          { label: "Processing", value: 22 },
          { label: "Returned", value: 9, color: "red" },
          { label: "Lost", value: 0 },
        ]}
      />
    </div>
  ),
};

const SPLITS = [
  [64, 22, 9, 5],
  [30, 40, 20, 10],
  [10, 15, 0, 75],
];

/** Next split eases each segment's width over 200 ms; a zero segment leaves the bar. */
export const Changing: StoryObj<typeof meta> = {
  render: () => {
    const [split, setSplit] = createSignal(0);
    const values = () => SPLITS[split() % SPLITS.length]!;
    return (
      <div class="flex max-w-md flex-col items-start gap-4 p-8">
        <CategoryBar
          class="w-full"
          segments={["Shipped", "Processing", "Returned", "Lost"].map((label, index) => ({
            label,
            value: values()[index]!,
          }))}
        />
        <Button variant="secondary" size="sm" onClick={() => setSplit((value) => value + 1)}>
          Next split
        </Button>
      </div>
    );
  },
};

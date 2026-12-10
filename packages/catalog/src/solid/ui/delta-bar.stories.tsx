import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { DeltaBar } from "./delta-bar";

const meta = { title: "Catalog/DeltaBar" } satisfies Meta;

export default meta;

/** DeltaBar for gains and losses, with increase as good and as bad. */
export const DeltaBars: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex max-w-md flex-col gap-5 p-6 text-sm">
      {[42, 12, 0, -18, -64].map((value) => (
        <div class="flex flex-col gap-2">
          <span class="text-muted-foreground">Revenue {value}%</span>
          <DeltaBar value={value} />
        </div>
      ))}
      <div class="flex flex-col gap-2">
        <span class="text-muted-foreground">Support tickets +30% (increase is bad)</span>
        <DeltaBar value={30} isIncreasePositive={false} />
      </div>
    </div>
  ),
};

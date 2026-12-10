import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { ProgressCircle } from "./progress-circle";

const meta = { title: "Catalog/ProgressCircle" } satisfies Meta;

export default meta;

/** Every size; 0, 1, 40 and 100 percent; a centred label. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-6 p-6">
      <div class="flex flex-wrap items-center gap-6">
        {(["xs", "sm", "md", "lg", "xl"] as const).map((size) => (
          <ProgressCircle size={size} value={40} aria-label={`Storage ${size}`} />
        ))}
      </div>
      <div class="flex flex-wrap items-center gap-6">
        {[0, 1, 40, 100].map((value) => (
          <ProgressCircle value={value} aria-label={`${value} percent`}>
            <span class="text-sm font-medium">{value}%</span>
          </ProgressCircle>
        ))}
      </div>
    </div>
  ),
};

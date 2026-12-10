import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Progress, ProgressLabel, ProgressValueLabel } from "./progress";

const meta = { title: "Catalog/Progress" } satisfies Meta;

export default meta;

/** Empty, partial, complete and indeterminate bars, one with its labels. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-80 flex-col gap-6 p-6">
      <Progress value={0} aria-label="Not started" />
      <Progress value={35}>
        <div class="mb-2 flex justify-between">
          <ProgressLabel>Upload</ProgressLabel>
          <ProgressValueLabel />
        </div>
      </Progress>
      <Progress value={100} aria-label="Done" />
      <Progress indeterminate aria-label="Syncing" />
    </div>
  ),
};

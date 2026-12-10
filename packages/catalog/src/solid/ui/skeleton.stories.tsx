import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Skeleton } from "./skeleton";

const meta = { title: "Catalog/Skeleton" } satisfies Meta;

export default meta;

/** A card and a list loading, on the page and on a card; the last row does not animate. */
export const Loading: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex max-w-md flex-col gap-6 p-6">
      <div class="flex flex-col gap-3 rounded-xl border bg-card p-4">
        <div class="flex items-center gap-3">
          <Skeleton class="size-10 rounded-full" />
          <div class="flex flex-1 flex-col gap-2">
            <Skeleton class="h-4 w-1/2" />
            <Skeleton class="h-4 w-1/3" />
          </div>
        </div>
        <Skeleton class="h-20 w-full" />
      </div>
      <div class="flex flex-col gap-2">
        <Skeleton class="h-5 w-full" />
        <Skeleton class="h-5 w-4/5" />
        <Skeleton class="h-5 w-3/5" animate={false} />
      </div>
    </div>
  ),
};

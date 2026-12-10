import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Separator } from "./separator";

const meta = { title: "Catalog/Separator", component: Separator } satisfies Meta<typeof Separator>;

export default meta;

/** A 1 px line in the border colour, horizontal and vertical. */
export const Orientations: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid max-w-md gap-4 p-8 text-sm">
      <div class="grid gap-3">
        <span>Account</span>
        <Separator />
        <span>Billing</span>
      </div>
      <div class="flex h-5 items-center gap-3">
        <span>Docs</span>
        <Separator orientation="vertical" />
        <span>Source</span>
        <Separator orientation="vertical" />
        <span>Status</span>
      </div>
    </div>
  ),
};

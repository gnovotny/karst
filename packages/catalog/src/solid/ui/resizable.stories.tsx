import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Resizable, ResizableHandle, ResizablePanel } from "./resizable";

const meta = { title: "Catalog/Resizable" } satisfies Meta;

export default meta;

/** A horizontal pair with a plain handle, and a vertical pair with the grip handle. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-6 p-6">
      <Resizable orientation="horizontal" class="h-32 w-[28rem] rounded-xl border bg-card">
        <ResizablePanel class="p-3 text-sm">First panel</ResizablePanel>
        <ResizableHandle aria-label="Resize first panel" />
        <ResizablePanel class="p-3 text-sm">Second panel</ResizablePanel>
      </Resizable>
      <Resizable orientation="vertical" class="h-48 w-[28rem] rounded-xl border bg-card">
        <ResizablePanel class="p-3 text-sm">Top panel</ResizablePanel>
        <ResizableHandle withHandle aria-label="Resize top panel" />
        <ResizablePanel class="p-3 text-sm">Bottom panel</ResizablePanel>
      </Resizable>
    </div>
  ),
};

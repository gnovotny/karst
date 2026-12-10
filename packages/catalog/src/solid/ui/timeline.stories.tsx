import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Timeline } from "./timeline";

const meta = { title: "Catalog/Timeline" } satisfies Meta;

export default meta;

const ITEMS = [
  { title: "Order placed", description: "12 November, 09:41" },
  { title: "Payment received", description: "12 November, 09:42" },
  { title: "Shipped", description: "13 November, 16:05 from Leeds" },
  { title: "Delivered", description: "Expected 15 November" },
];

/** Two steps done, none done, and all done. */
export const Progress: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid gap-8 p-6 sm:grid-cols-3">
      <Timeline items={ITEMS} activeItem={2} />
      <Timeline items={ITEMS} activeItem={-1} />
      <Timeline items={ITEMS} activeItem={3} />
    </div>
  ),
};

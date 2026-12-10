import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { DetailList } from "./detail-list";

const meta = { title: "Catalog/Composite/DetailList" } satisfies Meta;

export default meta;

const CUSTOMER = {
  id: "c_81",
  name: "Priya Natarajan",
  email: "priya@example.com",
  plan: "team",
  seats: 12,
  active: true,
  joinedAt: new Date("2025-03-14T00:00:00Z"),
  notes: null,
};

/** Every field with readable labels and a colored enum value, as rows; then no record. */
export const Customer: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex max-w-2xl flex-col gap-6 p-6">
      <DetailList record={CUSTOMER} colors={[{ key: "plan", value: "team", color: "purple" }]} />
      <DetailList record={null} />
    </div>
  ),
};

/** Under 480 px the label stacks over the value. */
export const Narrow: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-sm p-6">
      <DetailList record={CUSTOMER} colors={[{ key: "plan", value: "team", color: "purple" }]} />
    </div>
  ),
};

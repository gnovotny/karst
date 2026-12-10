import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Steps } from "./steps";

const meta = { title: "Catalog/Steps" } satisfies Meta;

export default meta;

const steps = [
  { title: "Account", content: "Name and email" },
  { title: "Workspace", content: "Pick a plan" },
  { title: "Invite", content: "Add teammates" },
];

/** Horizontal with progress, all complete, a static guide, and vertical. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-[36rem] flex-col gap-10 p-6">
      <Steps steps={steps} current={1} />
      <Steps steps={steps} current={3} />
      <Steps steps={steps} />
      <Steps steps={steps} current={1} orientation="vertical" />
    </div>
  ),
};

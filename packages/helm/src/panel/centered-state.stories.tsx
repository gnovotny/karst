import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { CenteredFailure, CenteredLoading } from "./centered-state";

const meta = { title: "Helm/Centered state" } satisfies Meta;

export default meta;

/** The two states side by side, each in a container of a panel's height. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div style={{ display: "grid", "grid-template-columns": "1fr 1fr", height: "16rem" }}>
      <CenteredLoading label="Loading history" />
      <CenteredFailure>Could not load the history.</CenteredFailure>
    </div>
  ),
};

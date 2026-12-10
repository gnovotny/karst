// The light over live text (the catalog's `ShimmerText`): a trailing ellipsis becomes animated dots.
import type { JSX } from "@solidjs/web";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { ShimmerText } from "@karst/catalog";

const meta = { title: "Helm/Activity shine" } satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

function Frame(props: { readonly children: JSX.Element }): JSX.Element {
  return (
    <div
      style={{
        display: "grid",
        gap: "0.75rem",
        padding: "1.5rem",
        "max-width": "26rem",
        "font-size": "var(--text-xs)",
        background: "var(--color-background)",
      }}
    >
      {props.children}
    </div>
  );
}

/** The live labels Helm shows: a running row, the reasoning block and a live card title. */
export const LiveLabels: Story = {
  render: () => (
    <Frame>
      {/* Each in its own line box, sized to its text as a row label is. */}
      <div>
        <ShimmerText>Reading 1 file…</ShimmerText>
      </div>
      <div>
        <ShimmerText>Thinking</ShimmerText>
      </div>
      <div>
        <ShimmerText>Building the orders list page</ShimmerText>
      </div>
    </Frame>
  ),
};

/** A label longer than its row truncates, and the light's copy truncates with it. */
export const Truncated: Story = {
  render: () => (
    <Frame>
      <div style={{ display: "flex", "min-width": "0", width: "14rem" }}>
        <ShimmerText class="min-w-0 truncate text-[13px] leading-snug">
          Saving src/pages/orders/new-order-form.tsx and src/pages/orders/list.tsx…
        </ShimmerText>
      </div>
    </Frame>
  ),
};

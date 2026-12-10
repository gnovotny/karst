import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Callout, CalloutContent, CalloutTitle } from "./callout";

const VARIANTS = [
  { variant: "default", title: "Tip", body: "Choose a row to see its details." },
  { variant: "success", title: "Saved", body: "Your changes are live." },
  { variant: "warning", title: "Trial ends soon", body: "Add a payment method within 3 days." },
  { variant: "error", title: "Import failed", body: "Row 12 has no email address." },
] as const;

const meta = { title: "Catalog/Callout", component: Callout } satisfies Meta<typeof Callout>;

export default meta;

/** An info circle; the callout positions a leading `svg` child itself. */
const Icon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0" />
    <path d="M12 8v4" />
    <path d="M12 16h.01" />
  </svg>
);

/** Every variant with a title and content, then with a leading icon, then text alone. */
export const Variants: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid max-w-lg gap-4 p-6">
      {VARIANTS.map((item) => (
        <Callout variant={item.variant}>
          <CalloutTitle>{item.title}</CalloutTitle>
          <CalloutContent>{item.body}</CalloutContent>
        </Callout>
      ))}
      {VARIANTS.map((item) => (
        <Callout variant={item.variant}>
          <Icon />
          <CalloutTitle>{item.title}</CalloutTitle>
          <CalloutContent>{item.body}</CalloutContent>
        </Callout>
      ))}
      <Callout variant="warning">
        The editor is out of date; reload to see the latest source.
      </Callout>
    </div>
  ),
};

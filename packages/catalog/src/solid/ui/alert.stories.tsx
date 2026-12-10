import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Alert, AlertDescription, AlertTitle } from "./alert";

const meta = { title: "Catalog/Alert", component: Alert } satisfies Meta<typeof Alert>;

export default meta;

/** An info circle; the alert positions a leading `svg` child itself. */
const Icon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="size-4"
    aria-hidden="true"
  >
    <path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0" />
    <path d="M12 8v4" />
    <path d="M12 16h.01" />
  </svg>
);

/** Both variants, without and with a leading icon. */
export const Variants: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid max-w-lg gap-4 p-6">
      <Alert>
        <AlertTitle>Connection restored</AlertTitle>
        <AlertDescription>You can continue editing.</AlertDescription>
      </Alert>
      <Alert variant="destructive">
        <AlertTitle>Payment declined</AlertTitle>
        <AlertDescription>Check the card details and try again.</AlertDescription>
      </Alert>
      <Alert>
        <Icon />
        <AlertTitle>Connection restored</AlertTitle>
        <AlertDescription>You can continue editing.</AlertDescription>
      </Alert>
      <Alert variant="destructive">
        <Icon />
        <AlertTitle>Payment declined</AlertTitle>
        <AlertDescription>Check the card details and try again.</AlertDescription>
      </Alert>
    </div>
  ),
};

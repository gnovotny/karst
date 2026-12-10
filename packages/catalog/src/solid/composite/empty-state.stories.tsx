import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "../ui/button";
import { EmptyState } from "./empty-state";
import { LoadingState } from "./loading-state";

const meta = { title: "Catalog/Composite/EmptyState" } satisfies Meta;

export default meta;

/** Title only, with a description, and the no-match state with Clear filters. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid gap-6 p-6 sm:grid-cols-3">
      <EmptyState title="No invoices yet." />
      <EmptyState title="No invoices yet." description="Invoices you create appear here." />
      <EmptyState
        title="No matches."
        description="No invoice matches the search and filters."
        action={
          <Button variant="secondary" size="sm">
            Clear filters
          </Button>
        }
      />
    </div>
  ),
};

/** Each LoadingState shape. The placeholder appears after the 360 ms grace. */
export const Loading: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-8 p-6">
      <LoadingState shape="rows" />
      <LoadingState shape="cards" />
      <div class="grid gap-6 sm:grid-cols-2">
        <LoadingState shape="stat" />
        <LoadingState shape="detail" />
      </div>
    </div>
  ),
};

import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "./button";
import { Spinner } from "./spinner";

const meta = { title: "Catalog/Spinner" } satisfies Meta;

export default meta;

/** Small, default and large spinners, a muted one, and the spinner inside loading buttons. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-6 p-6">
      <div class="flex items-center gap-6">
        <Spinner class="size-3" aria-label="Loading small" />
        <Spinner />
        <Spinner class="size-5" aria-label="Loading large" />
        <Spinner class="text-muted-foreground" aria-label="Loading muted" />
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <Button loading>Saving</Button>
        <Button variant="secondary" loading>
          Saving
        </Button>
        <Button variant="outline" size="sm" loading>
          Saving
        </Button>
      </div>
    </div>
  ),
};

import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "../ui/button";
import { LoadingState } from "./loading-state";

// The Boundary template's markup (`src/templates/boundary.tsx`). Pages the templates make are
// seen in the browser lane's screenshots of the CRUD blueprint's real output, not here.
const meta = { title: "Catalog/Templates" } satisfies Meta;

export default meta;

/** Boundary while its content loads: skeleton rows after the 360 ms grace. */
export const BoundaryLoading: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <LoadingState shape="rows" />
    </div>
  ),
};

/** Boundary after its content failed: the icon, the message and Try again. */
export const BoundaryError: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-3xl p-6">
      <div role="alert" class="flex flex-col items-center gap-2 px-4 py-8 text-center">
        <svg
          class="size-5 text-destructive"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
        <p class="text-sm font-medium">Something went wrong.</p>
        <p class="max-w-80 text-sm text-muted-foreground">
          KST_PROGRAM_CLIENT_INSTANCE_STOPPED: The customers read failed.
        </p>
        <Button variant="secondary" size="sm" class="mt-1">
          Try again
        </Button>
      </div>
    </div>
  ),
};

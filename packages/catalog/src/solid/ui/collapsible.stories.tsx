import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "./button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "./collapsible";

const meta = { title: "Catalog/Collapsible" } satisfies Meta;

export default meta;

/** CollapsiblePanel closed and open (its height and opacity motion), and plain CollapsibleContent. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-96 flex-col gap-6 p-6">
      {[false, true].map((open) => (
        <Collapsible defaultOpen={open} class="rounded-xl border bg-card p-3">
          <CollapsibleTrigger as={Button} variant="secondary" size="sm">
            {open ? "Hide details" : "Show details"}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <p class="pt-3 text-sm text-muted-foreground">
              Details stay mounted while the panel closes, then unmount.
            </p>
          </CollapsiblePanel>
        </Collapsible>
      ))}
      <Collapsible>
        <CollapsibleTrigger as={Button} variant="ghost" size="sm">
          Plain content
        </CollapsibleTrigger>
        <CollapsibleContent class="pt-2 text-sm">Shown and hidden at once.</CollapsibleContent>
      </Collapsible>
    </div>
  ),
};

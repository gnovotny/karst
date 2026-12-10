import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "./button";
import { Tooltip, TooltipContent, TooltipTrigger, type TooltipSide } from "./tooltip";

const meta = { title: "Catalog/Tooltip", component: Tooltip } satisfies Meta<typeof Tooltip>;

export default meta;

type Story = StoryObj<typeof meta>;

const SIDES: readonly TooltipSide[] = ["top", "right", "bottom", "left"];

/** Open on every side: the arrow points from the side that faces the trigger. */
export const Placements: Story = {
  render: () => (
    <div class="flex flex-col items-center gap-20 p-24">
      {SIDES.map((side) => (
        <Tooltip defaultOpen placement={side}>
          <TooltipTrigger as={Button} variant="secondary" data-story-side={side}>
            {side}
          </TooltipTrigger>
          <TooltipContent>Opens to the {side}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  ),
};

/** Hover or tab to the trigger: it opens after 260 ms with a 110 ms rise, and closes 80 ms after. */
export const Default: Story = {
  render: () => (
    <div class="flex items-center gap-3 p-24">
      <Tooltip>
        <TooltipTrigger as={Button} variant="secondary">
          Rename
        </TooltipTrigger>
        <TooltipContent>Rename the file (F2)</TooltipContent>
      </Tooltip>
    </div>
  ),
};

/** Flipped: no room above, so a `top` tooltip opens below and its arrow turns. */
export const Flipped: Story = {
  render: () => (
    <div class="flex items-start gap-3 px-24 pt-1">
      <Tooltip defaultOpen>
        <TooltipTrigger as={Button} variant="secondary">
          At the top edge
        </TooltipTrigger>
        <TooltipContent>No room above</TooltipContent>
      </Tooltip>
    </div>
  ),
};

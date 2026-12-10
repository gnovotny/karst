import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { AspectRatio } from "./aspect-ratio";
import { Flex } from "./flex";
import { Col, Grid } from "./grid";

// AspectRatio, Flex and Grid draw nothing of their own; these stories show their layout on catalog
// surfaces.
const meta = { title: "Catalog/Layout" } satisfies Meta;

export default meta;

const Cell = (props: { readonly children: string }) => (
  <div class="rounded-md border bg-card p-3 text-sm">{props.children}</div>
);

/** AspectRatio holds 16:9 and 1:1 boxes at the container's width. */
export const AspectRatios: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid max-w-md grid-cols-2 gap-4 p-8">
      <AspectRatio ratio={16 / 9}>
        <div class="flex size-full items-center justify-center rounded-md bg-muted text-sm">
          16:9
        </div>
      </AspectRatio>
      <AspectRatio>
        <div class="flex size-full items-center justify-center rounded-md bg-muted text-sm">
          1:1
        </div>
      </AspectRatio>
    </div>
  ),
};

/** Flex with its defaults (row, between, center) and a column. */
export const Flexes: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid max-w-md gap-4 p-8">
      <Flex>
        <Cell>Revenue</Cell>
        <Cell>$12,400</Cell>
      </Flex>
      <Flex flexDirection="col" alignItems="start" class="gap-2">
        <Cell>First</Cell>
        <Cell>Second</Cell>
      </Flex>
    </div>
  ),
};

/** Grid with responsive columns and a spanning Col. */
export const Grids: StoryObj<typeof meta> = {
  render: () => (
    <Grid cols={1} colsSm={3} class="max-w-2xl gap-4 p-8">
      <Col spanSm={2}>
        <Cell>Spans two columns</Cell>
      </Col>
      <Cell>One</Cell>
      <Cell>Two</Cell>
      <Cell>Three</Cell>
      <Cell>Four</Cell>
    </Grid>
  ),
};

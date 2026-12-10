import { For } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "./button";
import { ButtonGroup, ButtonGroupSeparator, ButtonGroupText } from "./button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";

const meta = { title: "Catalog/ButtonGroup", component: ButtonGroup } satisfies Meta<
  typeof ButtonGroup
>;

export default meta;

const Chevron = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <path d="m6 9 6 6 6-6" />
  </svg>
);

const Split = (props: { main?: boolean; menu?: boolean; variant: "secondary" | "outline" }) => (
  <ButtonGroup aria-label="Download">
    <Button size="sm" variant={props.variant} disabled={props.main === false}>
      Download
    </Button>
    {props.variant === "secondary" ? <ButtonGroupSeparator /> : null}
    <DropdownMenu placement="bottom-end">
      <DropdownMenuTrigger
        as={Button}
        size="sm"
        variant={props.variant}
        class="px-2"
        aria-label="Download options"
        disabled={props.menu === false}
      >
        <Chevron />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Download as zip</DropdownMenuItem>
        <DropdownMenuItem>Download source only</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </ButtonGroup>
);

/** A split button: enabled, main part disabled, and both parts disabled; the separator dims. */
export const SplitButton: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid gap-4 p-8">
      <For each={["secondary", "outline"] as const}>
        {(variant) => (
          <div class="flex gap-4">
            <Split variant={variant} />
            <Split variant={variant} main={false} />
            <Split variant={variant} main={false} menu={false} />
          </div>
        )}
      </For>
    </div>
  ),
};

/** Joined buttons in a row and a column, with a text segment. */
export const Orientations: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex items-start gap-8 p-8">
      <ButtonGroup aria-label="Zoom">
        <Button size="sm" variant="outline">
          -
        </Button>
        <ButtonGroupText class="text-xs">100%</ButtonGroupText>
        <Button size="sm" variant="outline">
          +
        </Button>
      </ButtonGroup>
      <ButtonGroup orientation="vertical" aria-label="Order">
        <Button size="sm" variant="outline">
          Up
        </Button>
        <Button size="sm" variant="outline">
          Down
        </Button>
      </ButtonGroup>
    </div>
  ),
};

import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { HoverCard, HoverCardContent, HoverCardTrigger } from "./hover-card";

const meta = { title: "Catalog/Hover Card" } satisfies Meta;

export default meta;

/** Enters as Popover does. */
const Example = (props: { readonly defaultOpen?: boolean }) => (
  <div class="p-6">
    <HoverCard defaultOpen={props.defaultOpen}>
      <HoverCardTrigger href="#" class="text-sm font-medium underline underline-offset-4">
        @karst
      </HoverCardTrigger>
      <HoverCardContent>
        <p class="text-sm font-medium">Karst</p>
        <p class="text-sm text-muted-foreground">Apps built from a conversation.</p>
      </HoverCardContent>
    </HoverCard>
  </div>
);

export const Open: StoryObj<typeof meta> = { render: () => <Example defaultOpen /> };

export const Closed: StoryObj<typeof meta> = { render: () => <Example /> };

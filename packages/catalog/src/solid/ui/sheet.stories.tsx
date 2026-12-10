import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "./button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "./sheet";

const meta = { title: "Catalog/Sheet", component: Sheet } satisfies Meta<typeof Sheet>;

export default meta;

const Example = (props: { readonly defaultOpen: boolean }) => (
  <div class="p-6">
    <Sheet defaultOpen={props.defaultOpen}>
      <SheetTrigger as={Button} variant="outline">
        Order details
      </SheetTrigger>
      <SheetContent position="right">
        <SheetHeader>
          <SheetTitle>Order #1042</SheetTitle>
          <SheetDescription>Placed on 12 November by Sam Rivera.</SheetDescription>
        </SheetHeader>
        <p class="mt-4 text-sm">2 items, shipped to London. Delivery is expected on Friday.</p>
      </SheetContent>
    </Sheet>
  </div>
);

/** Open on load, at the right edge. */
export const Open: StoryObj<typeof meta> = { render: () => <Example defaultOpen /> };

/** Closed; open it from the trigger and press Escape to check that focus returns there. */
export const Closed: StoryObj<typeof meta> = { render: () => <Example defaultOpen={false} /> };

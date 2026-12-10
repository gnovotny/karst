import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "./button";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "./drawer";

const meta = { title: "Catalog/Drawer", component: Drawer } satisfies Meta<typeof Drawer>;

export default meta;

const Example = (props: { readonly defaultOpen: boolean }) => (
  <div class="p-6">
    <Drawer defaultOpen={props.defaultOpen}>
      <DrawerTrigger as={Button} variant="secondary">
        Filter orders
      </DrawerTrigger>
      <DrawerContent>
        <div class="mx-auto w-full max-w-sm">
          <DrawerHeader>
            <DrawerTitle>Filter orders</DrawerTitle>
            <DrawerDescription>Show only the orders that match.</DrawerDescription>
          </DrawerHeader>
          <p class="px-4 text-sm">Shipped, London, last 30 days.</p>
          <DrawerFooter>
            <Button>Apply</Button>
            <DrawerClose as={Button} variant="ghost">
              Cancel
            </DrawerClose>
          </DrawerFooter>
        </div>
      </DrawerContent>
    </Drawer>
  </div>
);

/** Open on load: the panel slides up over the dialog overlay. */
export const Open: StoryObj<typeof meta> = { render: () => <Example defaultOpen /> };

/** Closed; open it from the trigger, then press Escape: it closes at once, with no slide down. */
export const Closed: StoryObj<typeof meta> = { render: () => <Example defaultOpen={false} /> };

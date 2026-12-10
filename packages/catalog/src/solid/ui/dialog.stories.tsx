import { createSignal, untrack } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "./button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./dialog";

const meta = { title: "Catalog/Dialog", component: Dialog } satisfies Meta<typeof Dialog>;

export default meta;

const Example = (props: { readonly initialOpen: boolean; readonly modal?: boolean }) => {
  const [open, setOpen] = createSignal(untrack(() => props.initialOpen));
  return (
    <div class="p-6">
      <Dialog open={open()} onOpenChange={setOpen} modal={untrack(() => props.modal ?? true)}>
        <DialogTrigger as={Button}>Order details</DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Order #1042</DialogTitle>
            <DialogDescription>Placed on 12 November by Sam Rivera.</DialogDescription>
          </DialogHeader>
          <p class="text-sm">2 items, shipped to London. Delivery is expected on Friday.</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button onClick={() => setOpen(false)}>Track shipment</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

/** A dialog with no trigger: a separate button opens it, and its owner closes it after a save. */
const OwnedExample = () => {
  const [open, setOpen] = createSignal(false);
  return (
    <div class="p-6">
      <Button onClick={() => setOpen(true)}>Rename order</Button>
      <Dialog open={open()} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename order</DialogTitle>
            <DialogDescription>The new name shows in the order list.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setTimeout(() => setOpen(false), 300)}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

// Close-path stories: `play` opens the dialog from its control, closes it one way, and waits until
// focus is back on that control.
const until = async (ready: () => boolean, what: string): Promise<void> => {
  const deadline = Date.now() + 3000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
const buttonNamed = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>("button")].find(
    (element) => element.textContent?.trim() === name,
  );
  if (found === undefined) throw new Error(`no button ${name}`);
  return found;
};
const press = (control: HTMLElement): void => {
  control.focus();
  control.click();
};
const dialog = (): HTMLElement | null => document.querySelector('[role="dialog"]');
async function openFrom(name: string): Promise<HTMLElement> {
  const opener = buttonNamed(name);
  press(opener);
  await until(() => dialog() !== null, "the dialog");
  await new Promise((resolve) => setTimeout(resolve, 100));
  return opener;
}
async function closed(opener: HTMLElement): Promise<void> {
  await until(() => dialog() === null, "the dialog to close");
  await until(() => document.activeElement === opener, "focus on the opener");
}

/** Open on load, over its trigger. */
export const Open: StoryObj<typeof meta> = { render: () => <Example initialOpen /> };

/** Closed; open it from the trigger and close it to check that focus returns there. */
export const Closed: StoryObj<typeof meta> = { render: () => <Example initialOpen={false} /> };

/** Escape closes it; focus is back on the trigger. */
export const CloseWithEscape: StoryObj<typeof meta> = {
  render: () => <Example initialOpen={false} />,
  play: async () => {
    const trigger = await openFrom("Order details");
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await closed(trigger);
  },
};

/** The corner close control closes it; focus is back on the trigger. */
export const CloseWithCloseButton: StoryObj<typeof meta> = {
  render: () => <Example initialOpen={false} />,
  play: async () => {
    const trigger = await openFrom("Order details");
    // Kobalte names the corner control "Dismiss".
    press(dialog()!.querySelector<HTMLElement>('button[aria-label="Dismiss"]')!);
    await closed(trigger);
  },
};

/** An action in the footer closes it; focus is back on the trigger. */
export const CloseWithAction: StoryObj<typeof meta> = {
  render: () => <Example initialOpen={false} />,
  play: async () => {
    const trigger = await openFrom("Order details");
    press(buttonNamed("Track shipment"));
    await closed(trigger);
  },
};

/** A press on the overlay closes it; focus is back on the trigger. */
export const CloseWithOutsideClick: StoryObj<typeof meta> = {
  render: () => <Example initialOpen={false} />,
  play: async () => {
    const trigger = await openFrom("Order details");
    const overlay = dialog()!.parentElement!;
    overlay.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    overlay.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    overlay.click();
    await closed(trigger);
  },
};

/** No trigger: its owner closes it after Save; focus is back on the button that opened it. */
export const ClosedByOwner: StoryObj<typeof meta> = {
  render: () => <OwnedExample />,
  play: async () => {
    const opener = await openFrom("Rename order");
    press(buttonNamed("Save"));
    await closed(opener);
  },
};

/** Non-modal (`modal={false}`, no focus trap): Escape closes it; focus is back on the trigger. */
export const NonModalCloseWithEscape: StoryObj<typeof meta> = {
  render: () => <Example initialOpen={false} modal={false} />,
  play: async () => {
    const trigger = await openFrom("Order details");
    buttonNamed("Track shipment").focus();
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await closed(trigger);
  },
};

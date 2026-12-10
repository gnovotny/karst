import { createSignal, untrack } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "./button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "./popover";

const meta = { title: "Catalog/Popover", component: Popover } satisfies Meta<typeof Popover>;

export default meta;

const Example = (props: { readonly defaultOpen: boolean }) => {
  const [open, setOpen] = createSignal(untrack(() => props.defaultOpen));
  return (
    <div class="flex flex-col items-start gap-56 p-6">
      <Popover open={open()} onOpenChange={setOpen}>
        <PopoverTrigger as={Button} variant="outline">
          Shipping
        </PopoverTrigger>
        <PopoverContent>
          <div class="flex flex-col gap-1">
            <PopoverTitle>Standard shipping</PopoverTitle>
            <PopoverDescription>
              Free over $50. Orders placed before 2 pm ship the same day.
            </PopoverDescription>
          </div>
          <div class="mt-3 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Done
            </Button>
            <Button size="sm" onClick={() => setTimeout(() => setOpen(false), 300)}>
              Save
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <p class="text-sm text-muted-foreground">Page text outside the popover.</p>
    </div>
  );
};

/** No PopoverTitle: the content is named by its trigger. */
const UntitledExample = () => (
  <div class="p-6">
    <Popover defaultOpen>
      <PopoverTrigger as={Button} variant="outline">
        Delivery
      </PopoverTrigger>
      <PopoverContent>
        <p class="text-sm text-muted-foreground">Delivered Monday to Friday, 8 am to 6 pm.</p>
      </PopoverContent>
    </Popover>
  </div>
);

// Close-path stories: `play` opens the popover from its trigger, closes it one way, and waits until
// focus is back on the trigger.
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
const content = (): HTMLElement | null => document.querySelector('[role="dialog"]');
async function open(): Promise<HTMLElement> {
  const trigger = buttonNamed("Shipping");
  press(trigger);
  await until(() => content()?.contains(document.activeElement) === true, "focus in the popover");
  return trigger;
}
async function closed(trigger: HTMLElement): Promise<void> {
  await until(() => content() === null, "the popover to close");
  await until(() => document.activeElement === trigger, "focus on the trigger");
}

/** Open on load, below its trigger. */
export const Open: StoryObj<typeof meta> = { render: () => <Example defaultOpen /> };

/** Closed; open it from the trigger and press Escape to check that focus returns there. */
export const Closed: StoryObj<typeof meta> = { render: () => <Example defaultOpen={false} /> };

/** Without a PopoverTitle the trigger names the content. */
export const Untitled: StoryObj<typeof meta> = { render: () => <UntitledExample /> };

/** Escape closes it; focus is back on the trigger. */
export const CloseWithEscape: StoryObj<typeof meta> = {
  render: () => <Example defaultOpen={false} />,
  play: async () => {
    const trigger = await open();
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await closed(trigger);
  },
};

/** A button inside closes it; focus is back on the trigger. */
export const CloseFromInside: StoryObj<typeof meta> = {
  render: () => <Example defaultOpen={false} />,
  play: async () => {
    const trigger = await open();
    press(buttonNamed("Done"));
    await closed(trigger);
  },
};

/** A press on page text outside closes it; focus, dropped to the page, is back on the trigger. */
export const CloseWithOutsideClick: StoryObj<typeof meta> = {
  render: () => <Example defaultOpen={false} />,
  play: async ({ canvasElement }) => {
    const trigger = await open();
    const outside = canvasElement.querySelector("p")!;
    outside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    (document.activeElement as HTMLElement | null)?.blur();
    outside.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    outside.click();
    await closed(trigger);
  },
};

/** Its owner closes it after Save; focus is back on the trigger. */
export const ClosedByOwner: StoryObj<typeof meta> = {
  render: () => <Example defaultOpen={false} />,
  play: async () => {
    const trigger = await open();
    press(buttonNamed("Save"));
    await closed(trigger);
  },
};

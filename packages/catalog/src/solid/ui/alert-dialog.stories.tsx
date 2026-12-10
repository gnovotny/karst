import { createSignal, untrack } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogIcon,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "./alert-dialog";
import { Button } from "./button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";

const meta = {
  title: "Catalog/Alert Dialog",
  component: AlertDialog,
} satisfies Meta<typeof AlertDialog>;

export default meta;

const TrashIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="size-5"
  >
    <path d="M3 6h18" />
    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    <path d="M10 11v6" />
    <path d="M14 11v6" />
  </svg>
);

/** Composed as the catalog's confirm dialog composes it: icon, title, description, footer. */
const Example = (props: { readonly initialOpen: boolean }) => {
  const [open, setOpen] = createSignal(untrack(() => props.initialOpen));
  return (
    <div class="p-6">
      <AlertDialog open={open()} onOpenChange={setOpen}>
        <AlertDialogTrigger as={Button} variant="destructive">
          Delete project
        </AlertDialogTrigger>
        <AlertDialogContent showCloseButton={false}>
          <AlertDialogIcon variant="destructive">
            <TrashIcon />
          </AlertDialogIcon>
          <AlertDialogTitle>Delete this project?</AlertDialogTitle>
          <AlertDialogDescription>
            Its 14 pages and their history are removed. This cannot be undone.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => setOpen(false)}>
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

/** A row's action menu whose Delete item opens a confirmation with no trigger of its own. */
const FromMenuExample = () => {
  const [open, setOpen] = createSignal(false);
  return (
    <div class="p-6">
      <DropdownMenu>
        <DropdownMenuTrigger as={Button} variant="outline">
          Row actions
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={() => setOpen(true)}>Delete row</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={open()} onOpenChange={setOpen}>
        <AlertDialogContent showCloseButton={false}>
          <AlertDialogTitle>Delete this row?</AlertDialogTitle>
          <AlertDialogDescription>The row and its comments are removed.</AlertDialogDescription>
          <AlertDialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => setOpen(false)}>
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

// Close-path stories: `play` opens the dialog, closes it one way, and waits until focus is back on
// the control that opened it.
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
const alertDialog = (): HTMLElement | null => document.querySelector('[role="alertdialog"]');
async function openFrom(name: string): Promise<HTMLElement> {
  const opener = buttonNamed(name);
  press(opener);
  await until(() => alertDialog() !== null, "the dialog");
  await new Promise((resolve) => setTimeout(resolve, 100));
  return opener;
}
async function closed(opener: HTMLElement): Promise<void> {
  await until(() => alertDialog() === null, "the dialog to close");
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
    const trigger = await openFrom("Delete project");
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await closed(trigger);
  },
};

/** Cancel in the footer closes it; focus is back on the trigger. */
export const CloseWithCancel: StoryObj<typeof meta> = {
  render: () => <Example initialOpen={false} />,
  play: async () => {
    const trigger = await openFrom("Delete project");
    press(buttonNamed("Cancel"));
    await closed(trigger);
  },
};

/** Opened from a menu item, which closes with its menu; Cancel returns focus to the menu's trigger. */
export const OpenedFromMenu: StoryObj<typeof meta> = {
  render: () => <FromMenuExample />,
  play: async () => {
    const trigger = buttonNamed("Row actions");
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await until(() => document.querySelector('[role="menuitem"]') !== null, "the menu");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await until(
      () => alertDialog()?.contains(document.activeElement) === true,
      "focus in the dialog",
    );
    press(buttonNamed("Cancel"));
    await closed(trigger);
  },
};

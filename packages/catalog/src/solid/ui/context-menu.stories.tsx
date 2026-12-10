import { Show, createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "./alert-dialog";
import { Button } from "./button";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuGroupLabel,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./context-menu";

const meta = {
  title: "Catalog/Context Menu",
  component: ContextMenu,
} satisfies Meta<typeof ContextMenu>;

export default meta;

/** `field`: a text field before the region, to show where focus returns. */
const Example = (props: { readonly field?: boolean }) => (
  <div class="flex flex-col items-start gap-4 p-6">
    <Show when={props.field}>
      <input
        data-story-field=""
        aria-label="File name"
        value="report.pdf"
        class="h-8 rounded-md border px-2 text-sm"
      />
    </Show>
    <ContextMenu>
      <ContextMenuTrigger
        data-story-trigger=""
        class="flex h-40 w-72 items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground"
      >
        Right-click a file here
      </ContextMenuTrigger>
      <ContextMenuContent class="w-56">
        <ContextMenuItem>
          Open
          <ContextMenuShortcut>⌘O</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem>
          Rename
          <ContextMenuShortcut>F2</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem disabled>Restore version</ContextMenuItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger>Move to</ContextMenuSubTrigger>
          <ContextMenuPortal>
            <ContextMenuSubContent>
              <ContextMenuItem>Drafts</ContextMenuItem>
              <ContextMenuItem>Archive</ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuPortal>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuCheckboxItem defaultChecked>Show hidden files</ContextMenuCheckboxItem>
        <ContextMenuSeparator />
        <ContextMenuGroup>
          <ContextMenuGroupLabel>Sort by</ContextMenuGroupLabel>
          <ContextMenuRadioGroup defaultValue="name">
            <ContextMenuRadioItem value="name">Name</ContextMenuRadioItem>
            <ContextMenuRadioItem value="modified">Date modified</ContextMenuRadioItem>
          </ContextMenuRadioGroup>
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
  </div>
);

/**
 * Open on load. The root takes no `open` or `defaultOpen` (Kobalte anchors the menu at the
 * pointer), so the story right-clicks the middle of the trigger.
 */
export const Open: StoryObj<typeof meta> = {
  render: () => <Example />,
  play: ({ canvasElement }) => {
    const trigger = canvasElement.querySelector<HTMLElement>("[data-story-trigger]");
    if (trigger === null) throw new Error("context menu trigger not rendered");
    const box = trigger.getBoundingClientRect();
    trigger.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
      }),
    );
  },
};

/** Closed; focus the field, right-click the region, then press Escape: focus is back on the field. */
export const Closed: StoryObj<typeof meta> = { render: () => <Example field /> };

// Close-path stories. The region is not focusable, so a right-click drops focus from the field;
// `play` does what the browser does (the press, the blur, the contextmenu event), closes the menu
// one way and waits until focus is back on the field.
const until = async (ready: () => boolean, what: string): Promise<void> => {
  const deadline = Date.now() + 3000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
async function openFromField(canvas: HTMLElement): Promise<HTMLElement> {
  const field = canvas.querySelector<HTMLElement>("[data-story-field]")!;
  const region = canvas.querySelector<HTMLElement>("[data-story-trigger]")!;
  field.focus();
  const box = region.getBoundingClientRect();
  const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  region.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2, ...at }));
  field.blur();
  region.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, ...at }),
  );
  await until(() => document.querySelector('[role="menu"]') !== null, "the menu");
  await new Promise((resolve) => setTimeout(resolve, 100));
  return field;
}
async function closed(field: HTMLElement): Promise<void> {
  await until(() => document.querySelector('[role="menu"]') === null, "the menu to close");
  await until(() => document.activeElement === field, "focus on the field");
}
const firstItem = (): HTMLElement => document.querySelector<HTMLElement>('[role="menuitem"]')!;

/** Escape closes it; focus is back on the field focused before the right-click. */
export const CloseWithEscape: StoryObj<typeof meta> = {
  render: () => <Example field />,
  play: async ({ canvasElement }) => {
    const field = await openFromField(canvasElement);
    firstItem().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await closed(field);
  },
};

/** Choosing an item closes it; focus is back on the field. */
export const CloseWithItem: StoryObj<typeof meta> = {
  render: () => <Example field />,
  play: async ({ canvasElement }) => {
    const field = await openFromField(canvasElement);
    const item = firstItem();
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await closed(field);
  },
};

/** A press outside on the page closes it; focus is back on the field. */
export const CloseWithOutsideClick: StoryObj<typeof meta> = {
  render: () => <Example field />,
  play: async ({ canvasElement }) => {
    const field = await openFromField(canvasElement);
    const outside = canvasElement.firstElementChild as HTMLElement;
    outside.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    outside.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    outside.click();
    await closed(field);
  },
};

const DeleteFromRowExample = () => {
  const [confirming, setConfirming] = createSignal(false);
  return (
    <div class="flex flex-col items-start gap-4 p-6">
      <input
        data-story-field=""
        aria-label="File name"
        value="report.pdf"
        class="h-8 rounded-md border px-2 text-sm"
      />
      <ContextMenu>
        <ContextMenuTrigger
          data-story-trigger=""
          class="flex h-40 w-72 items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground"
        >
          Right-click a file here
        </ContextMenuTrigger>
        <ContextMenuContent class="w-56">
          <ContextMenuItem onSelect={() => setConfirming(true)}>Delete…</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <AlertDialog open={confirming()} onOpenChange={setConfirming}>
        <AlertDialogContent showCloseButton={false}>
          <AlertDialogTitle>Delete report.pdf?</AlertDialogTitle>
          <AlertDialogDescription>The file moves to the trash.</AlertDialogDescription>
          <AlertDialogFooter>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

/**
 * An item that opens a dialog closes with its menu; Cancel in the dialog returns focus to the
 * field focused before the right-click.
 */
export const CloseDialogOpenedFromItem: StoryObj<typeof meta> = {
  render: () => <DeleteFromRowExample />,
  play: async ({ canvasElement }) => {
    const field = await openFromField(canvasElement);
    const item = firstItem();
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await until(
      () => document.activeElement?.closest('[role="alertdialog"]') != null,
      "focus in the dialog",
    );
    const cancel = [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')].find(
      (button) => button.textContent === "Cancel",
    )!;
    cancel.focus();
    cancel.click();
    await until(
      () => document.querySelector('[role="alertdialog"]') === null,
      "the dialog closing",
    );
    await until(() => document.activeElement === field, "focus on the field");
  },
};

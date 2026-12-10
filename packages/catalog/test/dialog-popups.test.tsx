// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { Show, createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  Drawer,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../src/index";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

let restoreDom: (() => void) | undefined;
const mounted: Array<{ dispose(): void }> = [];
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
});
async function settle() {
  flush();
  await tick();
  flush();
}
async function inDialog(children: () => JSX.Element) {
  mounted.push(
    mount(() => (
      <Dialog open>
        <DialogContent>
          <DialogTitle>Question</DialogTitle>
          {children()}
        </DialogContent>
      </Dialog>
    )),
  );
  await settle();
  await settle();
}
const hiddenAncestors = (element: Element) => {
  const hidden: Element[] = [];
  for (let node: Element | null = element; node; node = node.parentElement)
    if (node.getAttribute("aria-hidden") === "true") hidden.push(node);
  return hidden;
};

// BUGS #1072: a modal Dialog hid popups portalled from inside it from assistive technology.
test("a Select opened inside a modal Dialog keeps its listbox visible to assistive technology", async () => {
  await inDialog(() => (
    <Select
      options={["basic", "pro", "team", "business", "enterprise"]}
      itemComponent={(item) => <SelectItem item={item.item}>{item.item.rawValue}</SelectItem>}
    >
      <SelectTrigger aria-label="Plan">
        <SelectValue<string>>{(state) => state.selectedOption()}</SelectValue>
      </SelectTrigger>
      <SelectContent />
    </Select>
  ));
  document
    .querySelector<HTMLElement>('button[aria-haspopup="listbox"]')!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  await waitUntil(() => document.querySelector('[role="option"]') !== null);
  await settle();
  const listbox = document.querySelector('[role="listbox"]')!;
  expect(listbox.closest('[role="dialog"]')).toBeNull();
  expect(hiddenAncestors(listbox)).toEqual([]);
});

test("a Popover opened inside a modal Dialog stays visible to assistive technology", async () => {
  await inDialog(() => (
    <Popover>
      <PopoverTrigger as={Button}>Details</PopoverTrigger>
      <PopoverContent>Popover body</PopoverContent>
    </Popover>
  ));
  [...document.querySelectorAll<HTMLElement>("button")]
    .find((button) => button.textContent === "Details")!
    .click();
  await waitUntil(() =>
    [...document.querySelectorAll("div")].some((element) => element.textContent === "Popover body"),
  );
  await settle();
  const content = [...document.querySelectorAll("div")].find(
    (element) => element.textContent === "Popover body",
  )!;
  expect(hiddenAncestors(content)).toEqual([]);
});

async function openMenu(
  onCloseAutoFocus?: (event: Event) => void,
  onSelect?: () => void,
  modal = false,
) {
  mounted.push(
    mount(() => (
      <>
        <input aria-label="Elsewhere" />
        <DropdownMenu modal={modal}>
          <DropdownMenuTrigger as={Button}>More</DropdownMenuTrigger>
          <DropdownMenuContent onCloseAutoFocus={onCloseAutoFocus}>
            <DropdownMenuItem onSelect={onSelect}>Send later</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    )),
  );
  await settle();
  const trigger = [...document.querySelectorAll<HTMLElement>("button")].find(
    (button) => button.textContent === "More",
  )!;
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitUntil(() => document.querySelector('[role="menuitem"]') !== null);
  await settle();
  const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
  item.focus();
  return { trigger, item };
}

// A non-modal menu has no focus trap, which is what returns focus in Kobalte's modal menu.
test("a non-modal menu closed with Escape returns focus to its trigger", async () => {
  const closeAutoFocus = vi.fn();
  const { trigger, item } = await openMenu(closeAutoFocus);
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitUntil(() => document.activeElement === trigger);
  expect(closeAutoFocus).toHaveBeenCalledTimes(1);
});

test("a modal menu keeps Kobalte's own return: one onCloseAutoFocus, focus on the trigger", async () => {
  const closeAutoFocus = vi.fn();
  const { trigger, item } = await openMenu(closeAutoFocus, undefined, true);
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitUntil(() => document.activeElement === trigger);
  // Past the frames both restores wait for: the trap's call is the only one.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(closeAutoFocus).toHaveBeenCalledTimes(1);
});

test("a non-modal menu's onCloseAutoFocus can place focus elsewhere after an item", async () => {
  const elsewhere = () => document.querySelector<HTMLInputElement>('[aria-label="Elsewhere"]')!;
  const { item } = await openMenu(
    () => queueMicrotask(() => elsewhere().focus()),
    () => {},
  );
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitUntil(() => document.activeElement === elsewhere());
  expect(document.activeElement).toBe(elsewhere());
});

test("a non-modal menu leaves focus where an outside interaction put it", async () => {
  const { trigger } = await openMenu();
  const elsewhere = document.querySelector<HTMLInputElement>('[aria-label="Elsewhere"]')!;
  elsewhere.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  elsewhere.focus();
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(document.querySelector('[role="menuitem"][data-highlighted]')).toBeNull();
  expect(document.activeElement).toBe(elsewhere);
  expect(document.activeElement).not.toBe(trigger);
});

// Focus return on close (lib/focus-return.ts). Each case opens an overlay from a focused control,
// closes it by one path, and expects focus back on that control.
const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (element) => element.textContent === name,
  )!;
const escape = (target: Element) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
async function press(control: HTMLElement) {
  control.focus();
  control.click();
  await settle();
}

test("a Dialog closed with Escape returns focus to its trigger", async () => {
  mounted.push(
    mount(() => (
      <Dialog>
        <DialogTrigger as={Button}>Order</DialogTrigger>
        <DialogContent>
          <DialogTitle>Order</DialogTitle>
        </DialogContent>
      </Dialog>
    )),
  );
  await settle();
  const trigger = button("Order");
  await press(trigger);
  await waitUntil(() => document.activeElement?.closest('[role="dialog"]') != null);
  escape(document.activeElement!);
  await waitUntil(() => document.activeElement === trigger);
});

// Kobalte's trap focuses the first control two frames after a dialog opens. On a loaded page
// those frames come late: a question dialog's test focused "Weekly", the trap then focused
// "Daily", and Space chose Daily.
async function openFocus(
  surface: (onOpenAutoFocus: (event: Event) => void) => JSX.Element,
): Promise<{ placed: Element | null; unplaced: Element | null; calls: number[] }> {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  const paint = () => {
    for (let frame = 0; frame < 2; frame++)
      for (const callback of frames.splice(0)) callback(performance.now());
  };
  const seen: { placed: Element | null; unplaced: Element | null; calls: number[] } = {
    placed: null,
    unplaced: null,
    calls: [],
  };
  try {
    for (const place of [true, false]) {
      const onOpenAutoFocus = vi.fn();
      mounted.push(mount(() => surface(onOpenAutoFocus)));
      await settle();
      expect(document.activeElement).toBe(document.body);
      if (place) button("Weekly").focus();
      paint();
      seen[place ? "placed" : "unplaced"] = document.activeElement;
      seen.calls.push(onOpenAutoFocus.mock.calls.length);
      mounted.pop()!.dispose();
    }
  } finally {
    vi.unstubAllGlobals();
  }
  return seen;
}

const cadence = () => (
  <>
    <Button>Daily</Button>
    <Button>Weekly</Button>
  </>
);

test("a Dialog's open focus keeps focus already placed in it, and takes the first control otherwise", async () => {
  const seen = await openFocus(() => (
    <Dialog open>
      <DialogContent>
        <DialogTitle>Cadence</DialogTitle>
        {cadence()}
      </DialogContent>
    </Dialog>
  ));
  expect(seen.placed?.textContent).toBe("Weekly");
  expect(seen.unplaced?.textContent).toBe("Daily");
});

test("an AlertDialog's onOpenAutoFocus runs only when focus is not already placed in it", async () => {
  const seen = await openFocus((onOpenAutoFocus) => (
    <AlertDialog open>
      <AlertDialogContent showCloseButton={false} onOpenAutoFocus={onOpenAutoFocus}>
        <AlertDialogTitle>Cadence</AlertDialogTitle>
        <AlertDialogFooter>{cadence()}</AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ));
  expect(seen.placed?.textContent).toBe("Weekly");
  expect(seen.unplaced?.textContent).toBe("Daily");
  expect(seen.calls).toEqual([0, 1]);
});

test("a Drawer's open focus keeps focus already placed in it, and takes the first control otherwise", async () => {
  const seen = await openFocus((onOpenAutoFocus) => (
    <Drawer open>
      <DrawerContent onOpenAutoFocus={onOpenAutoFocus}>
        <DrawerTitle>Cadence</DrawerTitle>
        {cadence()}
      </DrawerContent>
    </Drawer>
  ));
  expect(seen.placed?.textContent).toBe("Weekly");
  expect(seen.unplaced?.textContent).toBe("Daily");
  expect(seen.calls).toEqual([0, 1]);
});

test("a Dialog with no trigger, closed by its owner, returns focus to the control that opened it", async () => {
  const [open, setOpen] = createSignal(false);
  mounted.push(
    mount(() => (
      <>
        <Button onClick={() => setOpen(true)}>Edit</Button>
        <Dialog open={open()} onOpenChange={setOpen}>
          <DialogContent>
            <DialogTitle>Edit</DialogTitle>
          </DialogContent>
        </Dialog>
      </>
    )),
  );
  await settle();
  const opener = button("Edit");
  await press(opener);
  await waitUntil(() => document.activeElement?.closest('[role="dialog"]') != null);
  setOpen(false);
  await waitUntil(() => document.activeElement === opener);
});

test("a Dialog its owner unmounts to close returns focus; one disposed after it closed drops its return", async () => {
  const [open, setOpen] = createSignal(false);
  const [shown, setShown] = createSignal(true);
  mounted.push(
    mount(() => (
      <>
        <Button onClick={() => setOpen(true)}>Edit</Button>
        <Show when={shown()}>
          <Dialog open={open()} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Edit</DialogTitle>
            </DialogContent>
          </Dialog>
        </Show>
      </>
    )),
  );
  await settle();
  const opener = button("Edit");
  // Closed by unmounting it while open: the return scheduled by that disposal still runs.
  await press(opener);
  await waitUntil(() => document.activeElement?.closest('[role="dialog"]') != null);
  setShown(false);
  await waitUntil(() => document.activeElement === opener);
  setOpen(false);
  setShown(true);
  await settle();
  // Closed, then disposed before its return ran (a test ending, a page replaced): the return is
  // dropped, and the trap finishing after the disposal is ignored.
  await press(opener);
  await waitUntil(() => document.activeElement?.closest('[role="dialog"]') != null);
  setOpen(false);
  // The content unmounts within a task; the return it schedules then waits on two frames.
  await waitUntil(() => document.querySelector('[role="dialog"]') === null);
  await Promise.resolve();
  setShown(false);
  flush();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(document.activeElement).toBe(document.body);
});

test("a Drawer closed with Escape returns focus to its trigger", async () => {
  mounted.push(
    mount(() => (
      <Drawer>
        <DrawerTrigger as={Button}>Filter</DrawerTrigger>
        <DrawerContent>
          <DrawerTitle>Filter</DrawerTitle>
        </DrawerContent>
      </Drawer>
    )),
  );
  await settle();
  const trigger = button("Filter");
  await press(trigger);
  await waitUntil(() => document.activeElement?.closest('[role="dialog"]') != null);
  escape(document.activeElement!);
  await waitUntil(() => document.querySelector('[role="dialog"]') === null);
  await waitUntil(() => document.activeElement === trigger);
});

test("a Drawer with no trigger, closed by its owner, returns focus to the control that opened it", async () => {
  const [open, setOpen] = createSignal(false);
  mounted.push(
    mount(() => (
      <>
        <Button onClick={() => setOpen(true)}>Sort</Button>
        <Drawer open={open()} onOpenChange={setOpen}>
          <DrawerContent>
            <DrawerTitle>Sort</DrawerTitle>
          </DrawerContent>
        </Drawer>
      </>
    )),
  );
  await settle();
  const opener = button("Sort");
  await press(opener);
  await waitUntil(() => document.activeElement?.closest('[role="dialog"]') != null);
  setOpen(false);
  await waitUntil(() => document.activeElement === opener);
});

test("a non-modal Dialog closed from its close button returns focus to its trigger", async () => {
  mounted.push(
    mount(() => (
      <Dialog modal={false}>
        <DialogTrigger as={Button}>Notes</DialogTrigger>
        <DialogContent>
          <DialogTitle>Notes</DialogTitle>
        </DialogContent>
      </Dialog>
    )),
  );
  await settle();
  const trigger = button("Notes");
  await press(trigger);
  await waitUntil(() => document.querySelector('[role="dialog"]') !== null);
  const close = document.querySelector<HTMLElement>('[role="dialog"] button')!;
  await press(close);
  await waitUntil(() => document.querySelector('[role="dialog"]') === null);
  await waitUntil(() => document.activeElement === trigger);
});

test("an AlertDialog closed by an action in its footer returns focus to its trigger", async () => {
  const [open, setOpen] = createSignal(false);
  mounted.push(
    mount(() => (
      <AlertDialog open={open()} onOpenChange={setOpen}>
        <AlertDialogTrigger as={Button}>Delete</AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>Delete?</AlertDialogTitle>
          <AlertDialogFooter>
            <Button onClick={() => setOpen(false)}>Keep</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    )),
  );
  await settle();
  const trigger = button("Delete");
  await press(trigger);
  await waitUntil(() => document.querySelector('[role="alertdialog"]') !== null);
  await press(button("Keep"));
  await waitUntil(() => document.activeElement === trigger);
});

test("an AlertDialog opened from a menu item returns focus to the menu's trigger", async () => {
  const [open, setOpen] = createSignal(false);
  mounted.push(
    mount(() => (
      <>
        <DropdownMenu>
          <DropdownMenuTrigger as={Button}>Row actions</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onSelect={() => setOpen(true)}>Delete row</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <AlertDialog open={open()} onOpenChange={setOpen}>
          <AlertDialogContent>
            <AlertDialogTitle>Delete row?</AlertDialogTitle>
          </AlertDialogContent>
        </AlertDialog>
      </>
    )),
  );
  await settle();
  const trigger = button("Row actions");
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitUntil(() => document.querySelector('[role="menuitem"]') !== null);
  await settle();
  const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
  item.focus();
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  // The menu's own return to its trigger must not pull focus out of the dialog.
  await waitUntil(() => document.activeElement?.closest('[role="alertdialog"]') != null);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(document.activeElement?.closest('[role="alertdialog"]')).not.toBeNull();
  escape(document.activeElement!);
  await waitUntil(() => document.querySelector('[role="alertdialog"]') === null);
  await waitUntil(() => document.activeElement === trigger);
});

test("a Popover closed with Escape returns focus to its trigger, and closing warns nothing", async () => {
  const warn = vi.spyOn(console, "warn");
  try {
    mounted.push(
      mount(() => (
        <Popover>
          <PopoverTrigger as={Button}>Shipping</PopoverTrigger>
          <PopoverContent>Free over $50.</PopoverContent>
        </Popover>
      )),
    );
    await settle();
    const trigger = button("Shipping");
    await press(trigger);
    await waitUntil(() => document.activeElement?.getAttribute("role") === "dialog");
    escape(document.activeElement!);
    await waitUntil(() => document.activeElement === trigger);
    expect(warn.mock.calls.flat().join("\n")).not.toContain("STRICT_READ_UNTRACKED");
  } finally {
    warn.mockRestore();
  }
});

test("a Popover closed by its owner returns focus to its trigger", async () => {
  const [open, setOpen] = createSignal(false);
  mounted.push(
    mount(() => (
      <Popover open={open()} onOpenChange={setOpen}>
        <PopoverTrigger as={Button}>Filters</PopoverTrigger>
        <PopoverContent>Status</PopoverContent>
      </Popover>
    )),
  );
  await settle();
  const trigger = button("Filters");
  await press(trigger);
  await waitUntil(() => document.activeElement?.getAttribute("role") === "dialog");
  setOpen(false);
  await waitUntil(() => document.activeElement === trigger);
});

test("a Popover without a title is named by its trigger", async () => {
  mounted.push(
    mount(() => (
      <Popover defaultOpen>
        <PopoverTrigger as={Button}>Shipping</PopoverTrigger>
        <PopoverContent>Free over $50.</PopoverContent>
      </Popover>
    )),
  );
  await waitUntil(() => document.querySelector('[role="dialog"]') !== null);
  await settle();
  const content = document.querySelector('[role="dialog"]')!;
  const label = document.getElementById(content.getAttribute("aria-labelledby") ?? "");
  expect(label?.textContent).toBe("Shipping");
});

async function openContextMenu() {
  mounted.push(
    mount(() => (
      <>
        <input aria-label="Name" />
        <ContextMenu>
          <ContextMenuTrigger data-testid="region">Files</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>Rename</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </>
    )),
  );
  await settle();
  const field = document.querySelector<HTMLInputElement>('[aria-label="Name"]')!;
  field.focus();
  const region = document.querySelector<HTMLElement>('[data-testid="region"]')!;
  // A right-click: the press records the focused element, then the browser drops focus from the
  // field because the region is not focusable.
  region.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2 }));
  field.blur();
  region.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await waitUntil(() => document.querySelector('[role="menuitem"]') !== null);
  await settle();
  const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
  item.focus();
  return { field, item };
}

test("a ContextMenu closed with Escape returns focus to the element focused before it opened", async () => {
  const { field, item } = await openContextMenu();
  escape(item);
  await waitUntil(() => document.activeElement === field);
});

test("a ContextMenu closed by an item returns focus to the element focused before it opened", async () => {
  const { field, item } = await openContextMenu();
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitUntil(() => document.querySelector('[role="menuitem"]') === null);
  await waitUntil(() => document.activeElement === field);
});

test("right-click a row, Delete…, Cancel: focus returns to the element focused before the menu", async () => {
  const [open, setOpen] = createSignal(false);
  mounted.push(
    mount(() => (
      <>
        <input aria-label="Name" />
        <ContextMenu>
          <ContextMenuTrigger data-testid="row">Order 1042</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem onSelect={() => setOpen(true)}>Delete…</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <AlertDialog open={open()} onOpenChange={setOpen}>
          <AlertDialogContent showCloseButton={false}>
            <AlertDialogTitle>Delete order 1042?</AlertDialogTitle>
            <AlertDialogFooter>
              <Button onClick={() => setOpen(false)}>Cancel</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    )),
  );
  await settle();
  const field = document.querySelector<HTMLInputElement>('[aria-label="Name"]')!;
  field.focus();
  const row = document.querySelector<HTMLElement>('[data-testid="row"]')!;
  // A right-click on the row, which takes no focus (see openContextMenu).
  row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2 }));
  field.blur();
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  await waitUntil(() => document.querySelector('[role="menuitem"]') !== null);
  await settle();
  const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
  item.focus();
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  // In a browser the dialog holds focus before the menu's own return runs, so that return finds
  // focus placed and does nothing; only the dialog's return can bring it back to the field.
  flush();
  document.querySelector<HTMLElement>('[role="alertdialog"] button')!.focus();
  // Let the menu's return pass (its trap frames and a task), as a person reading the dialog would.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(document.activeElement?.closest('[role="alertdialog"]')).not.toBeNull();
  await press(button("Cancel"));
  await waitUntil(() => document.querySelector('[role="alertdialog"]') === null);
  await waitUntil(() => document.activeElement === field);
});

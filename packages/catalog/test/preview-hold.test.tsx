// @vitest-environment jsdom
// A preview hold on the catalog's dialog roots (`src/solid/lib/preview-hold.tsx`), against a
// stand-in for the realm record the page's shell installs: each root created asks for its use and
// gets the next token, a content is rendered in the root created last (a test mounts one dialog),
// and the test holds tokens.
import { Errored, createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  Drawer,
  DrawerContent,
  DrawerTitle,
  Sheet,
  SheetContent,
  SheetTitle,
} from "../src/index";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const RECORD = Symbol.for("karst.preview-hold.v1");
/** On an event an app dialog's layer default-prevented only to stay open (`outsideHandler`). */
const HOST_INPUT_KEPT = Symbol.for("karst.host-input-kept.v1");
const held = new Set<object>();
/** One token per component that asked, in creation order. */
const uses: object[] = [];
const failed: object[] = [];
/** The uses whose hold was asked, one entry per ask. */
const asked: object[] = [];
const listeners = new Set<() => void>();
const changed = (): void => {
  for (const listener of listeners) listener();
};
const hold = (...tokens: object[]): void => {
  held.clear();
  for (const token of tokens) held.add(token);
  changed();
};

let restoreDom: (() => void) | undefined;
const mounted: Array<{ dispose(): void }> = [];
beforeAll(() => {
  restoreDom = installCatalogDomShims();
  (globalThis as Record<symbol, unknown>)[RECORD] = {
    revision: 1,
    use: () => {
      const token = {};
      uses.push(token);
      return token;
    },
    enclosing: () => uses.at(-1),
    holds: (use: object) => {
      asked.push(use);
      return held.has(use);
    },
    failed: (use: object) => {
      if (!held.delete(use)) return;
      failed.push(use);
      queueMicrotask(changed);
    },
    listeners,
    host: (element: Element) => element.closest("[data-helm]") !== null,
  };
});
afterAll(() => {
  delete (globalThis as Record<symbol, unknown>)[RECORD];
  restoreDom?.();
});
afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
  for (const layer of document.querySelectorAll("[data-agent-frame]")) layer.remove();
  held.clear();
  uses.length = 0;
  failed.length = 0;
  asked.length = 0;
});
async function settle() {
  flush();
  await tick();
  flush();
  await tick();
  flush();
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
/** The held-only style of an overlay: no dim, no blur, no pointer, no entry animation. */
const backdrop = (overlay: HTMLElement) => ({
  background: overlay.style.backgroundColor || overlay.style.background,
  pointer: overlay.style.pointerEvents,
  animation: overlay.style.animation || overlay.style.animationName,
});
const CLEAR = { background: "transparent", pointer: "none", animation: "none" };
/** Escape pressed outside the app, in Helm: whether the page's dialog layer default-prevented it. */
const escapeInHelm = async (): Promise<boolean> => {
  const helm = document.createElement("button");
  document.body.append(helm);
  // The layer registers once its content has settled.
  await settle();
  const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  helm.dispatchEvent(key);
  await settle();
  helm.remove();
  return key.defaultPrevented;
};
const AUTHORED = { background: "", animation: "" };

/**
 * The start of the arbitrary variant the overlays carry while an agent run shows its frame; it
 * ends on how the element holds Helm's content: as a child (`>`) or as its next sibling (`+`).
 */
const RUN = "[body:has(>[data-agent-frame]>[data-agent-frame-box]:not([data-leaving]))_&:not(:has(";
/** The element's variant, from its first class under it. */
const runVariant = (element: Element): string | undefined => {
  const name = [...element.classList].find((at) => at.startsWith(RUN));
  return name?.slice(0, name.lastIndexOf("]:") + 1);
};
/** An overlay's utilities under the variant: no dim, no blur, no pointer. */
const RUN_UTILITIES = ["bg-transparent", "backdrop-filter-none", "pointer-events-none!"];
/**
 * Whether the variant's rules apply to `element`: it carries one and the page is in a run. The
 * selector Tailwind makes of it: `&` the element, `_` a space.
 */
const quiet = (element: Element): boolean => {
  const variant = runVariant(element);
  return (
    variant !== undefined &&
    element.matches(variant.slice(1, -1).replaceAll("_", " ").replace("&", "*"))
  );
};
/** The agent frame's layer as the shell draws it while a run shows (`project-page-port.ts`). */
const showFrame = (): { leave(): void; remove(): void } => {
  const layer = document.createElement("div");
  layer.setAttribute("data-agent-frame", "");
  const box = document.createElement("div");
  box.setAttribute("data-agent-frame-box", "");
  layer.append(box);
  document.body.append(layer);
  return {
    leave: () => box.setAttribute("data-leaving", ""),
    remove: () => box.remove(),
  };
};

test("a held Dialog shows its content closed, touches nothing of the page and leaves the app's open state alone", async () => {
  const [open, setOpen] = createSignal(false);
  const changes = vi.fn((next: boolean) => setOpen(next));
  const view = mount(() => (
    <div id="page">
      <Dialog open={open()} onOpenChange={changes}>
        <DialogTrigger id="opener">Edit</DialogTrigger>
        <DialogContent class="animate-in" style={{ color: "red" }}>
          <DialogTitle>Edit contact</DialogTitle>
        </DialogContent>
      </Dialog>
    </div>
  ));
  mounted.push(view);
  await settle();
  expect(dialog()).toBeNull();
  // The record is followed while a root exists.
  expect(listeners.size).toBe(1);
  const opener = document.querySelector<HTMLElement>("#opener")!;
  opener.focus();

  hold(uses[0]!);
  // Shown in the task that held it.
  expect(dialog()?.textContent).toContain("Edit contact");
  await settle();
  expect(dialog()?.hasAttribute("data-closed")).toBe(true);
  // Over the page, not in front of it: a clear overlay that takes no pointer, and content that
  // does not replay its entry at each paint and keeps the caller's style.
  expect(backdrop(dialog()!.parentElement!)).toEqual(CLEAR);
  expect(dialog()!.style.animation || dialog()!.style.animationName).toBe("none");
  expect(dialog()!.style.color).toBe("red");
  expect(opener.getAttribute("aria-expanded")).toBe("false");
  // No modal side effects: focus stays, nothing is hidden from assistive technology, the body
  // scrolls and takes pointer events.
  expect(document.activeElement).toBe(opener);
  expect(document.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0);
  expect(view.host.hasAttribute("inert")).toBe(false);
  expect(document.documentElement.style.overflow).toBe("");
  expect(document.body.style.pointerEvents).toBe("");
  expect(open()).toBe(false);
  expect(changes).not.toHaveBeenCalled();

  hold();
  // Gone in the task that released it, before the headless component unmounts it.
  expect(dialog()).toBeNull();
  await settle();
  expect(dialog()).toBeNull();
  expect(open()).toBe(false);
  expect(changes).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(opener);

  // The app opens it afterwards as if no hold had been.
  opener.click();
  await settle();
  expect(open()).toBe(true);
  expect(dialog()?.hasAttribute("data-expanded")).toBe(true);
  expect(backdrop(dialog()!.parentElement!)).toMatchObject(AUTHORED);
  expect(dialog()!.style.color).toBe("red");

  // The last root gone, the record is followed no more.
  mounted.pop()!.dispose();
  expect(listeners.size).toBe(0);
});

test("a hold on a dialog the person has open changes nothing, and its release leaves it open", async () => {
  const view = mount(() => (
    <Dialog>
      <DialogTrigger id="opener">Edit</DialogTrigger>
      <DialogContent>
        <DialogTitle>Edit contact</DialogTitle>
        <input id="name" />
      </DialogContent>
    </Dialog>
  ));
  mounted.push(view);
  await settle();
  document.querySelector<HTMLElement>("#opener")!.click();
  await settle();
  const shown = dialog();
  expect(shown).not.toBeNull();
  // The focus trap moves focus in two animation frames after opening: wait for it, or a slow run's
  // frames land between the snapshot and the comparison.
  await waitUntil(() => document.activeElement?.id === "name");
  // What the open modal did to the page: its scroll lock among it.
  const page = () => [
    document.body.getAttribute("style"),
    document.documentElement.getAttribute("style"),
    document.body.style.pointerEvents,
    document.activeElement?.id,
    backdrop(shown!.parentElement!),
  ];
  const opened = page();
  expect(document.documentElement.style.overflow).toBe("hidden");
  hold(uses[0]!);
  await settle();
  expect(dialog()).toBe(shown);
  expect(page()).toEqual(opened);
  hold();
  await settle();
  // The same element: the app's content was never re-created.
  expect(dialog()).toBe(shown);
  expect(shown!.hasAttribute("data-expanded")).toBe(true);
  expect(page()).toEqual(opened);
});

test("a dialog the person opened and closed is held afterwards like one never opened", async () => {
  const view = mount(() => (
    <Dialog>
      <DialogTrigger id="opener">Edit</DialogTrigger>
      <DialogContent>
        <DialogTitle>Edit contact</DialogTitle>
      </DialogContent>
    </Dialog>
  ));
  mounted.push(view);
  await settle();
  document.querySelector<HTMLElement>("#opener")!.click();
  await settle();
  expect(dialog()?.hasAttribute("data-expanded")).toBe(true);
  dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await settle();
  expect(dialog()).toBeNull();
  expect(document.documentElement.style.overflow).toBe("");

  hold(uses[0]!);
  await settle();
  expect(dialog()?.textContent).toContain("Edit contact");
  expect(dialog()!.hasAttribute("data-closed")).toBe(true);
  expect(backdrop(dialog()!.parentElement!)).toEqual(CLEAR);
  expect(document.documentElement.style.overflow).toBe("");
  hold();
  await settle();
  expect(dialog()).toBeNull();
});

test("a held dialog whose body throws ends its hold and shows nothing, and the page sees no error", async () => {
  const [selected] = createSignal<{ name: string } | null>(null);
  const escaped = vi.fn();
  const view = mount(() => (
    <Errored
      fallback={(error) => {
        escaped(error());
        return <p id="broken">broken</p>;
      }}
    >
      <p id="page">Contacts</p>
      <Dialog open={selected() !== null}>
        <DialogContent>
          <DialogTitle>{selected()!.name}</DialogTitle>
        </DialogContent>
      </Dialog>
    </Errored>
  ));
  mounted.push(view);
  await settle();
  hold(uses[0]!);
  await settle();
  expect(failed).toEqual([uses[0]]);
  expect(held.size).toBe(0);
  expect(dialog()).toBeNull();
  expect(escaped).not.toHaveBeenCalled();
  expect(document.querySelector("#page")?.textContent).toBe("Contacts");
  expect(document.querySelector("#broken")).toBeNull();
});

test("a root composed without the catalog's content is not held and asks for no hold", async () => {
  const [selected] = createSignal<{ name: string } | null>(null);
  const escaped = vi.fn();
  const view = mount(() => (
    <Errored
      fallback={(error) => {
        escaped(error());
        return <p id="broken">broken</p>;
      }}
    >
      <p id="page">Contacts</p>
      <AlertDialog open={selected() !== null}>
        <AlertDialogPortal>
          <AlertDialogOverlay id="own-overlay" />
          <div id="own">{selected()!.name}</div>
        </AlertDialogPortal>
      </AlertDialog>
    </Errored>
  ));
  mounted.push(view);
  await settle();
  hold(uses[0]!);
  await settle();
  // Nothing of it mounts unguarded: the page's own boundary sees no error.
  expect(escaped).not.toHaveBeenCalled();
  expect(document.querySelector("#page")?.textContent).toBe("Contacts");
  expect(document.querySelector("#own, #own-overlay, #broken")).toBeNull();
  // It takes no grant from an element of the site that can be held.
  expect(asked).toEqual([]);
  expect(failed).toEqual([]);
});

test("a held dialog calls no dismiss handler of the app and leaves Escape to the page", async () => {
  const handlers = {
    escape: vi.fn(),
    interact: vi.fn(),
    pointer: vi.fn(),
    focus: vi.fn(),
    change: vi.fn(),
  };
  const view = mount(() => (
    <Dialog onOpenChange={handlers.change}>
      <DialogTrigger id="opener">Edit</DialogTrigger>
      <DialogContent
        onEscapeKeyDown={handlers.escape}
        onInteractOutside={handlers.interact}
        onPointerDownOutside={handlers.pointer}
        onFocusOutside={handlers.focus}
      >
        <DialogTitle>Edit contact</DialogTitle>
      </DialogContent>
    </Dialog>
  ));
  mounted.push(view);
  // Helm: outside the app, and outside the dialog.
  const helm = document.createElement("button");
  document.body.append(helm);
  const press = async (): Promise<void> => {
    helm.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    await settle();
  };
  const escape = async (): Promise<KeyboardEvent> => {
    const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    helm.dispatchEvent(key);
    await settle();
    return key;
  };
  const open = async (): Promise<void> => {
    document.querySelector<HTMLElement>("#opener")!.click();
    await settle();
    // The outside listeners attach a task after the layer mounts.
    await settle();
  };
  try {
    await settle();
    hold(uses[0]!);
    await settle();
    await settle();
    expect(dialog()).not.toBeNull();
    await press();
    helm.focus();
    await settle();
    expect((await escape()).defaultPrevented).toBe(false);
    expect(Object.values(handlers).flatMap((handler) => handler.mock.calls)).toEqual([]);
    expect(dialog()).not.toBeNull();
    hold();
    await settle();

    // Open by the app, the same input reaches the app's handlers and closes it.
    await open();
    expect((await escape()).defaultPrevented).toBe(true);
    expect(handlers.escape).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    await open();
    await press();
    expect(handlers.pointer).toHaveBeenCalledTimes(1);
    expect(handlers.interact).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    expect(handlers.change.mock.calls).toEqual([[true], [false], [true], [false]]);
  } finally {
    helm.remove();
  }
});

test("a held Drawer shows its panel in place although it stays closed, over a clear overlay", async () => {
  const view = mount(() => (
    <Drawer>
      <DrawerContent>
        <DrawerTitle>Filters</DrawerTitle>
      </DrawerContent>
    </Drawer>
  ));
  mounted.push(view);
  await settle();
  hold(uses[0]!);
  await settle();
  const panel = dialog();
  expect(panel?.textContent).toContain("Filters");
  expect(panel!.style.transform).toBe("none");
  expect(panel!.style.animation || panel!.style.animationName).toBe("none");
  expect(panel!.hasAttribute("data-closed")).toBe(true);
  expect(backdrop(panel!.previousElementSibling as HTMLElement)).toEqual(CLEAR);
  expect(document.documentElement.style.overflow).toBe("");
  expect(await escapeInHelm()).toBe(false);
  expect(dialog()).toBe(panel);
  hold();
  await settle();
  expect(dialog()).toBeNull();
});

test("a held Sheet is still, over a clear overlay, and locks no scroll", async () => {
  const view = mount(() => (
    <Sheet>
      <SheetContent>
        <SheetTitle>Details</SheetTitle>
      </SheetContent>
    </Sheet>
  ));
  mounted.push(view);
  await settle();
  hold(uses[0]!);
  await settle();
  const sheet = dialog()!;
  expect(sheet.textContent).toContain("Details");
  expect(sheet.style.animation || sheet.style.animationName).toBe("none");
  expect(backdrop(sheet.previousElementSibling as HTMLElement)).toEqual(CLEAR);
  // The sheet's own full-page layer takes no pointer either.
  expect(sheet.parentElement!.style.pointerEvents).toBe("none");
  expect(document.documentElement.style.overflow).toBe("");
  expect(await escapeInHelm()).toBe(false);
  expect(dialog()).toBe(sheet);
  hold();
  await settle();
  expect(dialog()).toBeNull();
});

test("a held AlertDialog is still, over a clear overlay, and locks no scroll", async () => {
  const view = mount(() => (
    <AlertDialog>
      <AlertDialogContent>
        <AlertDialogTitle>Delete it?</AlertDialogTitle>
      </AlertDialogContent>
    </AlertDialog>
  ));
  mounted.push(view);
  await settle();
  hold(uses[0]!);
  await settle();
  const alert = dialog()!;
  expect(alert.getAttribute("role")).toBe("alertdialog");
  expect(alert.textContent).toContain("Delete it?");
  expect(alert.style.animation || alert.style.animationName).toBe("none");
  expect(backdrop(alert.parentElement!)).toEqual(CLEAR);
  expect(document.documentElement.style.overflow).toBe("");
  expect(await escapeInHelm()).toBe(false);
  expect(dialog()).toBe(alert);
  hold();
  await settle();
  expect(dialog()).toBeNull();
});

/** Props a test puts on a surface's content: a host mark, the outside handlers. */
type ContentProps = Record<string, unknown>;
const SURFACES = [
  {
    name: "Dialog",
    view: (content: ContentProps = {}) => (
      <Dialog defaultOpen>
        <DialogContent {...content}>
          <DialogTitle>Edit contact</DialogTitle>
        </DialogContent>
      </Dialog>
    ),
    overlays: (content: HTMLElement) => [content.parentElement!],
  },
  {
    name: "AlertDialog",
    view: (content: ContentProps = {}) => (
      <AlertDialog defaultOpen>
        <AlertDialogContent {...content}>
          <AlertDialogTitle>Delete it?</AlertDialogTitle>
        </AlertDialogContent>
      </AlertDialog>
    ),
    overlays: (content: HTMLElement) => [content.parentElement!],
  },
  {
    name: "Sheet",
    view: (content: ContentProps = {}) => (
      <Sheet defaultOpen>
        <SheetContent {...content}>
          <SheetTitle>Details</SheetTitle>
        </SheetContent>
      </Sheet>
    ),
    // Its full-page layer around overlay and panel takes no pointer either.
    overlays: (content: HTMLElement) => [
      content.previousElementSibling as HTMLElement,
      content.parentElement!,
    ],
  },
  {
    name: "Drawer",
    view: (content: ContentProps = {}) => (
      <Drawer defaultOpen>
        <DrawerContent {...content}>
          <DrawerTitle>Filters</DrawerTitle>
        </DrawerContent>
      </Drawer>
    ),
    overlays: (content: HTMLElement) => [content.previousElementSibling as HTMLElement],
  },
];

test.each(SURFACES)(
  "an open $name is quiet while the agent frame shows and modal again once it leaves",
  async ({ view, overlays }) => {
    mounted.push(mount(() => view()));
    await settle();
    const content = dialog()!;
    const variant = runVariant(overlays(content)[0]!);
    expect([...overlays(content)[0]!.classList]).toEqual(
      expect.arrayContaining(RUN_UTILITIES.map((utility) => `${variant}:${utility}`)),
    );
    // The mark the page driver judges cover by.
    expect(overlays(content)[0]!.hasAttribute("data-catalog-overlay")).toBe(true);
    const look = () => overlays(content).map(quiet);
    const modal = overlays(content).map(() => false);
    expect(look()).toEqual(modal);
    const frame = showFrame();
    expect(look()).toEqual(modal.map(() => true));
    // The frame fades out: the dim is back from its first frame on.
    frame.leave();
    expect(look()).toEqual(modal);
    frame.remove();
    expect(look()).toEqual(modal);
    // The page's modal state is the open dialog's throughout.
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(dialog()).toBe(content);
  },
);

test.each(SURFACES)(
  "Helm's own $name stays modal while the agent frame shows",
  async ({ view, overlays }) => {
    mounted.push(mount(() => view({ "data-helm-overlay": "" })));
    await settle();
    showFrame();
    expect(overlays(dialog()!).map(quiet)).toEqual(overlays(dialog()!).map(() => false));
  },
);

test.each(SURFACES)(
  "input in the host's UI neither dismisses an app's open $name nor reaches its handlers; in the host's own it does",
  async ({ view }) => {
    const handlers = {
      escape: vi.fn(),
      interact: vi.fn(),
      pointer: vi.fn(),
      focus: vi.fn(),
    };
    const [own, setOwn] = createSignal(false);
    mounted.push(
      mount(() =>
        view({
          get "data-helm"() {
            return own() ? "" : undefined;
          },
          onEscapeKeyDown: handlers.escape,
          onInteractOutside: handlers.interact,
          onPointerDownOutside: handlers.pointer,
          onFocusOutside: handlers.focus,
        }),
      ),
    );
    // Helm: its root, which the record names the host's.
    const helm = document.createElement("div");
    helm.setAttribute("data-helm", "");
    const composer = document.createElement("button");
    helm.append(composer);
    document.body.append(helm);
    try {
      await settle();
      // The outside listeners attach a task after the layer mounts.
      await settle();
      const shown = dialog();
      expect(shown).not.toBeNull();
      composer.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
      await settle();
      composer.focus();
      await settle();
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      composer.dispatchEvent(escape);
      await settle();
      expect(dialog()).toBe(shown);
      expect(Object.values(handlers).flatMap((handler) => handler.mock.calls)).toEqual([]);
      // Kept from the app's layer only: the host's own Escape handling still takes it.
      expect((escape as unknown as Record<symbol, unknown>)[HOST_INPUT_KEPT]).toBe(true);
      // An Escape a host control already took (the composer's suggestions) stays taken: no mark.
      composer.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
      const taken = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      composer.dispatchEvent(taken);
      await settle();
      expect(dialog()).toBe(shown);
      expect((taken as unknown as Record<symbol, unknown>)[HOST_INPUT_KEPT]).toBeUndefined();
      expect(Object.values(handlers).flatMap((handler) => handler.mock.calls)).toEqual([]);

      // The host's own dialog: a press in the host outside it dismisses it as before.
      setOwn(true);
      await settle();
      composer.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
      await settle();
      expect(handlers.pointer).toHaveBeenCalledTimes(1);
      // A Drawer leaves through its exit transition, which jsdom never ends.
      expect(dialog() === null || dialog()!.hasAttribute("data-closing")).toBe(true);
    } finally {
      helm.remove();
    }
  },
);

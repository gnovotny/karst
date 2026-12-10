// Where focus goes when one of the catalog's overlays closes (Dialog, AlertDialog, Sheet, Drawer,
// Popover, DropdownMenu, ContextMenu), and where a dialog's focus goes when it opens.
import type { JSX } from "@solidjs/web";
import { onCleanup, untrack } from "solid-js";

/**
 * Where focus returns from a menu whose trigger takes no focus (a context-menu region): the element
 * focused before the press that opened it. Written by the menu content, read when a dialog that one
 * of its items opened records its opener.
 */
const menuReturnTargets = new WeakMap<Element, Element>();

/** Records, or with `null` clears, the return target of an open menu's content element. */
export function setMenuReturnTarget(menu: Element, target: Element | null): void {
  if (target === null) menuReturnTargets.delete(menu);
  else menuReturnTargets.set(menu, target);
}

/**
 * For a modal content's `onOpenAutoFocus`, wrapping the caller's. Kobalte's focus trap moves focus
 * into the content two animation frames after it opens (`afterPaint`), to its first focusable
 * element. Focus placed inside the content before then, by the person or by the content's own
 * code, stays where it is, and the caller's handler does not run: on a loaded page those frames
 * come late, and a person who has already focused the second option of a radio group would
 * otherwise press Space on the first.
 */
export function keepPlacedFocus(
  handler: () => ((event: Event) => void) | undefined,
): (event: Event) => void {
  return (event) => {
    const content = event.currentTarget;
    if (content instanceof Element) {
      const root = content.getRootNode() as Document | ShadowRoot;
      const active = root.activeElement;
      if (active != null && active !== content && content.contains(active)) {
        event.preventDefault();
        return;
      }
    }
    handler()?.(event);
  };
}

/**
 * Kobalte returns focus only from the focus trap a modal surface has, and only to its trigger.
 * Three closes lose focus to `<body>` there:
 *
 * - a non-modal surface (no trap) closed with Escape, an item or a close button;
 * - a dialog with no trigger, opened by its owner (`open`) from another control;
 * - a context menu, whose trigger is a non-focusable region.
 *
 * `Marker` is rendered inside the overlay content, so it mounts when the content opens and is
 * disposed when the content closes, whatever closed it (user or owner). On mount it records where
 * focus should return: the element focused before the overlay opened (for a context menu, before
 * the press that opened it), the return target of a menu that element sat in, then the overlay's
 * trigger. After the close, and after the frames in which a modal trap restores focus, it acts only
 * if focus is lost (on `<body>` or a removed element): it calls `onCloseAutoFocus` when no trap did,
 * then focuses the first recorded target that takes focus, unless the handler prevented it. Focus
 * that an outside click or the handler placed elsewhere stays there.
 *
 * A click on blank space leaves focus on `<body>`, so it too returns focus to the opener: a
 * deliberate difference from Kobalte, which leaves focus where the click put it.
 */
export interface FocusReturn {
  /** Render as a child of the overlay content. Renders nothing. */
  readonly Marker: () => JSX.Element;
  /** Pass as the Kobalte content's `onCloseAutoFocus`. */
  readonly onCloseAutoFocus: (event: Event) => void;
}

/** Call in the overlay content component's body; its disposal drops a pending return. */
export function createFocusReturn(options: {
  /** The overlay's trigger; read after the content closes. */
  readonly trigger: () => Element | null | undefined;
  /**
   * For a trigger whose press moves focus to `<body>` (a context-menu region): the element focused
   * before the press that opened the content. Read when the content opens.
   */
  readonly pressOrigin?: (() => Element | null | undefined) | undefined;
  /** The caller's `onCloseAutoFocus`. */
  readonly onCloseAutoFocus: () => ((event: Event) => void) | undefined;
  /**
   * Read when the content opens: true for content a preview hold shows (`preview-hold.tsx`), which
   * the person did not open; its close returns no focus and calls no handler.
   */
  readonly suspended?: (() => boolean) | undefined;
}): FocusReturn {
  let openCount = 0;
  let trapReturned = false;
  let returnPrevented = false;
  // Once the overlay itself is disposed, a trap still finishing calls `onCloseAutoFocus` on a page
  // that may hold another overlay: it is ignored, and a return already waiting is dropped. A return
  // scheduled by the same disposal (an owner that unmounts the overlay to close it) still runs.
  let disposed = false;
  const pending = new Set<Pending>();
  onCleanup(() => {
    disposed = true;
    for (const entry of pending) {
      if (!entry.armed) continue;
      entry.cancel();
      pending.delete(entry);
    }
  });
  return {
    onCloseAutoFocus: (event) => {
      if (disposed) return;
      trapReturned = true;
      options.onCloseAutoFocus()?.(event);
      returnPrevented = event.defaultPrevented;
      // Focus that moved on while the trap waited, into a dialog that a menu item opened, stays.
      // Kobalte's dropdown menu, dialogs and modal popovers focus their trigger after this handler
      // whether or not it prevents that, so the moved focus is put back once they have. Only focus
      // in a dialog is kept this way; elsewhere Kobalte proceeds.
      const moved = document.activeElement;
      if (
        focusLost(document) ||
        !(moved instanceof HTMLElement) ||
        moved.closest('[role="dialog"], [role="alertdialog"]') === null
      )
        return;
      event.preventDefault();
      queueMicrotask(() => {
        if (moved.isConnected && document.activeElement !== moved)
          moved.focus({ preventScroll: true });
      });
    },
    Marker: () => {
      if (untrack(() => options.suspended?.() === true)) return null;
      const open = ++openCount;
      trapReturned = false;
      returnPrevented = false;
      const openers = returnCandidates(untrack(() => options.pressOrigin?.() ?? null));
      // The return runs on a timer: it reads the document it opened in, never the global one, which
      // a torn-down test environment has removed by then.
      const doc = document;
      onCleanup(() =>
        afterTrapRestore(pending, doc, () => {
          if (open !== openCount || !focusLost(doc)) return;
          if (trapReturned) {
            if (returnPrevented) return;
          } else {
            const event = new CustomEvent("focus.scope.autoFocusOnUnmount", { cancelable: true });
            options.onCloseAutoFocus()?.(event);
            if (event.defaultPrevented || !focusLost(doc)) return;
          }
          for (const target of [...openers, untrack(options.trigger)]) {
            if (!(target instanceof HTMLElement) || !target.isConnected) continue;
            target.focus({ preventScroll: true });
            if (target.ownerDocument.activeElement === target) return;
          }
        }),
      );
      return null;
    },
  };
}

/** The element focused when the content opened (else `pressOrigin`), and its menu's return target. */
function returnCandidates(pressOrigin: Element | null): readonly Element[] {
  const active = document.activeElement;
  const opener = active !== null && active !== document.body ? active : pressOrigin;
  if (opener === null || opener === document.body) return [];
  // A menu item that opened a dialog is removed with its menu; the menu's return target stands in:
  // the element a context menu recorded, else the trigger that labels the menu.
  const menu = opener.closest('[role="menu"]');
  if (menu === null) return [opener];
  const recorded = menuReturnTargets.get(menu);
  if (recorded !== undefined) return [opener, recorded];
  const menuId = menu.getAttribute("aria-labelledby");
  const menuTrigger = menuId === null ? null : document.getElementById(menuId);
  return menuTrigger === null ? [opener] : [opener, menuTrigger];
}

/** Focus is on nothing: the body, or an element no longer in the document. */
export function focusLost(doc: Document): boolean {
  const active = doc.activeElement;
  return active === null || active === doc.body || !active.isConnected;
}

/** A scheduled return. `armed` once the disposal that scheduled it has finished. */
interface Pending {
  armed: boolean;
  cancel: () => void;
}

/**
 * Runs `run` after a modal trap's restore: its two animation frames (`afterPaint`), then a task,
 * all on `doc`'s window. The entry stays in `pending` until `run` runs. A document whose window has
 * closed or lost its DOM classes (a torn-down test environment) runs nothing.
 */
function afterTrapRestore(pending: Set<Pending>, doc: Document, run: () => void): void {
  const entry: Pending = { armed: false, cancel: () => {} };
  const done = (): void => {
    pending.delete(entry);
    if (doc.defaultView !== null && "HTMLElement" in doc.defaultView) run();
  };
  const later = (): void => {
    // Under Vitest this is Node's timer and outlives a closed jsdom window; `done`'s
    // `"HTMLElement" in doc.defaultView` check is what stops it running then.
    const view = doc.defaultView;
    if (view === null) {
      pending.delete(entry);
      return;
    }
    const timer = view.setTimeout(done);
    entry.cancel = () => view.clearTimeout(timer);
  };
  pending.add(entry);
  queueMicrotask(() => {
    entry.armed = true;
  });
  const view = doc.defaultView;
  if (view === null || typeof view.requestAnimationFrame !== "function") {
    later();
    return;
  }
  const first = view.requestAnimationFrame(() => {
    const second = view.requestAnimationFrame(later);
    entry.cancel = () => view.cancelAnimationFrame(second);
  });
  entry.cancel = () => view.cancelAnimationFrame(first);
}

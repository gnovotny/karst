// The drag handle of the element chosen with Edit on the page (`structure-page-edit.ts`): a grip
// beside the selected rendering. Dragging it is the canvas drag without Pick
// (`structure-drag-binding.ts` `handlePress`), with its checks, indicator, drop and notices.
//
// - **Shown** while the selection Edit made lasts and the planner offers it a move: within its own
//   parent, or anywhere under a move's "Edit definitions" that names it. The last answer stands while
//   facts are read again. Otherwise nothing shows; the inspector's Move section says why. A blocked
//   inspector keeps it, and the drag's start says what blocks.
// - **Ends** with another selection, an Esc nothing else took, another Edit or the tab hidden. While
//   the selection's rendering is not on the page, a scroll container clips its first line, Helm
//   covers its place or the outline is back, it is hidden.
// - **Events.** Those on it stop at window capture, so the application and Pick get none; the press's
//   own listeners get them from there. It captures the pointer from the press to its release, also
//   after Esc, so the rest of the gesture goes to it and not to what lies under the pointer. Its root
//   stays in the document: capture is lost with the node.
//
// Example: Edit on the second of two paragraphs, drag the grip above the first: one `jsx.move`, and
// the grip stands beside the paragraph's new place.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import { Portal, type JSX } from "@solidjs/web";
import { watchPageLayout } from "@karst/chat/page-highlight";
import { GripVertical } from "@karst/catalog/icons";
import { inPageCaptureExcludedRoot } from "@karst/client-runtime/page-capture";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";

import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { keyTaken } from "./key-taken";
import type { ProjectionPageEnvironment } from "./projection-page-actions";
import type { ProjectionStructureActions } from "./projection-structure-actions";
import type { StructureDragBinding } from "./structure-drag-binding";
import type { StructurePressInputV1 } from "./structure-drag-press";
import { structureMoveModeSourceV1 } from "./structure-edit-plan";
import type { StructureInspectorSession } from "./structure-inspector-session";
import type { StructurePageEdit } from "./structure-page-edit";

/** The grip's side and its gap to the element, in CSS pixels (`size-5`). */
const SIZE = 20;
const GAP = 4;

interface Place {
  readonly left: number;
  readonly top: number;
}

/**
 * Where the handle can go at `box`, best first: left of its first line, right of it, else inside its
 * top right corner. None while the box is empty or out of `view`.
 */
export function structurePageHandlePlacesV1(
  box: Pick<DOMRect, "left" | "top" | "right" | "bottom">,
  view: { readonly width: number; readonly height: number },
): readonly Place[] {
  if (box.right <= box.left && box.bottom <= box.top) return [];
  if (box.right < 0 || box.bottom < 0 || box.left > view.width || box.top > view.height) return [];
  const line = Math.min(box.bottom - box.top, 28);
  const top = Math.max(0, Math.min(box.top + (line - SIZE) / 2, view.height - SIZE));
  const inside = Math.max(0, Math.min(box.right, view.width) - SIZE - GAP);
  return [box.left - SIZE - GAP, box.right + GAP, inside]
    .filter((left) => left >= 0 && left + SIZE <= view.width)
    .map((left) => ({ left, top }));
}

/**
 * Whether a container that clips its overflow (a scroll box, or `contain: paint`) has `element`'s first line wholly
 * outside it. Walks the containing blocks: an absolutely placed element skips static ancestors, a
 * fixed one stops. Only boxes: a transform, a `clip-path` or a covering element do not hide it.
 */
export function structurePageClippedV1(element: Element): boolean {
  const view = element.ownerDocument.defaultView!;
  const line = element.getClientRects()[0] ?? element.getBoundingClientRect();
  let position = view.getComputedStyle(element).position;
  for (let at = element.parentElement; at !== null && position !== "fixed"; at = at.parentElement) {
    const style = view.getComputedStyle(at);
    if (position === "absolute" && style.position === "static") continue;
    position = style.position;
    const paint = /\b(?:paint|strict|content)\b/u.test(style.contain);
    const x = paint || style.overflowX !== "visible";
    const y = paint || style.overflowY !== "visible";
    if (!x && !y) continue;
    const box = at.getBoundingClientRect();
    if (
      (x && (line.right < box.left || line.left > box.right)) ||
      (y && (line.bottom < box.top || line.top > box.bottom))
    )
      return true;
  }
  return false;
}

const OWN = [
  "pointerdown",
  "pointermove",
  "pointerup",
  "pointercancel",
  "pointerover",
  "pointerout",
  "gotpointercapture",
  "lostpointercapture",
  "mousedown",
  "mousemove",
  "mouseup",
  "mouseover",
  "mouseout",
  "touchstart",
  "touchmove",
  "touchend",
  "touchcancel",
  "click",
  "auxclick",
  "dblclick",
  "contextmenu",
] as const;

export function StructurePageHandle(props: {
  readonly page: ProjectionPageEnvironment;
  readonly actions: ProjectionStructureActions;
  readonly inspector: StructureInspectorSession;
  readonly drag: StructureDragBinding;
  readonly edit: StructurePageEdit;
}): JSX.Element {
  const { page, actions, inspector, drag, edit } = untrack(() => ({ ...props }));
  const { document } = page;
  const view = document.defaultView!;
  const [root, setRoot] = createSignal<HTMLDivElement | undefined>(undefined, {
    ownedWrite: true,
  });
  /** The Edit the handle is of and the selection it made; `serial` null once that ended. */
  const [held, setHeld] = createSignal<{
    readonly edit: object;
    readonly serial: number | null;
  } | null>(null, { ownedWrite: true });
  const [dragging, setDragging] = createSignal(false, { ownedWrite: true });

  createEffect(
    () => ({
      chosen: edit.chosen(),
      state: actions.selection(),
      serial: actions.target()?.serial ?? null,
      now: held(),
    }),
    ({ chosen, state, serial, now }) => {
      if (chosen === null) {
        if (now !== null) setHeld(null);
      } else if (now?.edit !== chosen) {
        // The reveal can wait for reads; until it ends the selection is the one before it.
        if (state.reveal === null && state.rebase === null) {
          // Only the selection Edit made: the person can select another row while it reveals.
          const own = state.selection?.rendered?.some((node) => node.contains(chosen.element));
          setHeld({ edit: chosen, serial: own === true ? state.selection!.serial : null });
        }
      } else if (now.serial !== null && now.serial !== serial)
        setHeld({ edit: chosen, serial: null });
    },
  );

  const offered = createMemo(
    (before: { readonly serial: number; readonly move: boolean } | null | undefined) => {
      const serial = held()?.serial ?? null;
      if (serial === null) return null;
      // Back to the outline: no tree to move in.
      if (!actions.shown()) return { serial, move: false };
      const last = before?.serial === serial ? before : { serial, move: false };
      const key = actions.selection().selection?.row.key;
      const rows = actions.structure()?.rows;
      if (key === undefined || rows === undefined) return last;
      const at = rows.get(key)?.parent ?? null;
      const parent = at === null ? undefined : rows.get(at);
      if (parent === undefined) return { serial, move: false };
      // Into its own parent asks only about the element itself.
      const plan = inspector.movePlan({ kind: "to", destination: parent, position: "first" });
      if (plan === null || plan.kind === "checking") return last;
      return {
        serial,
        move:
          plan.kind === "move" ||
          (plan.kind === "needs-mode" &&
            structureMoveModeSourceV1(inspector.moveMode(), plan.ends)),
      };
    },
  );
  /** The root of the selected rendering, as the canvas drag takes it. */
  const at = createMemo((): Element | null => {
    if (!page.visible() || offered()?.move !== true) return null;
    const { selection } = actions.selection();
    if (selection === null) return null;
    const join = actions.join()?.get(selection.row.key);
    const roots =
      selection.rendered ??
      (join?.kind === "occurrence" ? join.renderings.flatMap((match) => match.roots) : []);
    return roots.find((node): node is Element => node.nodeType === 1 && node.isConnected) ?? null;
  });

  const place = (): void => {
    const handle = untrack(root);
    if (handle === undefined) return;
    const element = untrack(at);
    const covered = ({ left, top }: Place): boolean => {
      const over = document
        .elementsFromPoint(left + SIZE / 2, top + SIZE / 2)
        .find((node) => !handle.contains(node));
      return over !== undefined && inPageCaptureExcludedRoot(over);
    };
    const spot =
      element?.isConnected === true && !structurePageClippedV1(element)
        ? structurePageHandlePlacesV1(element.getBoundingClientRect(), {
            width: view.innerWidth,
            height: view.innerHeight,
          }).find((candidate) => !covered(candidate))
        : undefined;
    const grip = handle.firstElementChild as HTMLElement;
    grip.hidden = spot === undefined;
    if (spot === undefined) return;
    grip.style.left = `${String(spot.left)}px`;
    grip.style.top = `${String(spot.top)}px`;
  };
  const layout = watchPageLayout(document, place);
  onCleanup(() => layout.dispose());
  createEffect(
    () => ({ handle: root(), element: at() }),
    ({ handle, element }) => {
      if (handle === undefined) return;
      layout.watch(element === null ? [] : [element]);
      place();
    },
  );

  /** The running press's stop. */
  let stop: (() => void) | undefined;
  onCleanup(() => stop?.());
  createEffect(page.visible, (visible) => {
    if (!visible) stop?.();
  });

  createEffect(root, (handle) => {
    if (handle === undefined) return;
    const heard = new Map<string, Set<(event: Event) => void>>();
    const own: StructurePressInputV1["document"] = {
      addEventListener: (type, listener) => {
        heard.set(type, (heard.get(type) ?? new Set()).add(listener));
      },
      removeEventListener: (type, listener) => {
        heard.get(type)?.delete(listener);
      },
    };
    const press = (event: PointerEvent): void => {
      edit.finish();
      stop?.();
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        /* no longer pressed: the drag's own capture says so */
      }
      const end = drag.handlePress(
        () => untrack(at),
        {
          window: view,
          document: own,
          element: {
            ...own,
            setPointerCapture: (id) => {
              handle.setPointerCapture(id);
              setDragging(true);
            },
            // Kept to the release: what lies under the pointer must not get the rest of the press.
            releasePointerCapture: () => undefined,
          },
        },
        event,
      );
      stop = () => {
        stop = undefined;
        setDragging(false);
        end();
      };
    };
    const guard = (event: Event): void => {
      if (!event.composedPath().includes(handle)) return;
      event.stopImmediatePropagation();
      // No focus, text selection, menu or click from the grip.
      if (!/^(?:pointer|touch)/u.test(event.type)) event.preventDefault();
      for (const listener of [...(heard.get(event.type) ?? [])]) listener(event);
      if (event.type === "pointerdown") press(event as PointerEvent);
      if (["pointerup", "pointercancel", "lostpointercapture"].includes(event.type))
        setDragging(false);
    };
    // In the bubble phase: an Esc that a menu, a field or the application takes is not the handle's
    // (`keyTaken`).
    const key = (event: KeyboardEvent): void => {
      const now = untrack(held);
      if (event.key === "Escape" && !event.isComposing && !keyTaken(event) && now !== null)
        setHeld({ ...now, serial: null });
    };
    for (const type of OWN) view.addEventListener(type, guard, true);
    view.addEventListener("keydown", key);
    return () => {
      for (const type of OWN) view.removeEventListener(type, guard, true);
      view.removeEventListener("keydown", key);
    };
  });

  return (
    <Portal>
      <div
        ref={setRoot}
        data-kb-top-layer=""
        data-helm-element-picker="handle"
        {...HELM_OVERLAY_MARKS}
        class="pointer-events-auto fixed left-0 top-0 z-[2147483647] size-0 cursor-grabbing"
      >
        <div
          hidden
          role="img"
          aria-label="Drag to move"
          title="Drag to move"
          data-projection-page-handle=""
          class={
            dragging()
              ? "pointer-events-none fixed flex size-5 items-center justify-center rounded-sm bg-popover text-popover-foreground shadow-md ring-1 ring-input [&[hidden]]:hidden"
              : "fixed flex size-5 cursor-grab touch-none select-none items-center justify-center rounded-sm bg-popover text-muted-foreground shadow-md ring-1 ring-input hover:text-foreground [&[hidden]]:hidden"
          }
        >
          <GripVertical class="size-3.5" />
        </div>
      </div>
    </Portal>
  );
}

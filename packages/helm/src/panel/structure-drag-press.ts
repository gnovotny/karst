/**
 * A press on the selected Structure tree row that may become a drag (§7.5): the pointer and key
 * listeners from `pointerdown` until the release, with the targets injected so the event rules run
 * on fakes.
 *
 * Problem: Pick runs while the person drags a tree row and presses Esc. The picker listens for
 * `keydown` at document capture, registered earlier: it would see Esc first, block it and stop
 * Pick, and the release would then drop the drag and save. So the press listens for Esc at window
 * capture, which runs before any document listener, cancels the drag there and blocks the key, so
 * Pick keeps running. The release's trailing `click` (and, after Esc, the one the release still
 * makes) is swallowed at document capture, so it neither selects nor names a "Move to…"
 * destination.
 */
import type { ElementPickerDragCancel } from "@karst/chat/element-picker";

import { structureDragPastThresholdV1 } from "./structure-drag";

/** An event target as the press uses it: a DOM `Window`, `Document` or element is one. */
export interface StructurePressTargetV1 {
  addEventListener(type: string, listener: (event: Event) => void, capture: boolean): void;
  removeEventListener(type: string, listener: (event: Event) => void, capture: boolean): void;
}

export interface StructurePressInputV1 {
  /** Esc at capture, before the picker's document listener. */
  readonly window: StructurePressTargetV1;
  /** The pointer's moves, release and cancel at capture; the trailing click. */
  readonly document: StructurePressTargetV1;
  /** The pressed row: it takes pointer capture past the threshold. */
  readonly element: StructurePressTargetV1 & {
    setPointerCapture(pointerId: number): void;
    releasePointerCapture(pointerId: number): void;
  };
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  /** The press moved past the threshold: start the drag; false leaves the press a click. */
  readonly begin: () => boolean;
  /** A move of the dragging pointer. */
  readonly move: (event: PointerEvent) => void;
  /** The drag ended: dropped on release, or cancelled. */
  readonly end: (how: "drop" | Exclude<ElementPickerDragCancel, "stopped">) => void;
  /** The press stopped listening, by itself or by its stop. */
  readonly done?: () => void;
}

const block = (event: Event): void => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

/** Swallow the next `click` in `document` at capture; the next press ends the wait if none comes. */
function swallowStructureClickV1(document: StructurePressTargetV1): void {
  const click = (event: Event): void => {
    block(event);
    done();
  };
  const done = (): void => {
    document.removeEventListener("click", click, true);
    document.removeEventListener("pointerdown", done, true);
  };
  document.addEventListener("click", click, true);
  document.addEventListener("pointerdown", done, true);
}

/** Listen to one press; returns its stop, which removes every listener and ends nothing. */
export function startStructurePressV1(input: StructurePressInputV1): () => void {
  const { window, document, element, pointerId } = input;
  let dragging = false;
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("keydown", key, true);
    element.removeEventListener("lostpointercapture", lost, false);
    input.done?.();
  };
  const ours = (event: Event): boolean => (event as PointerEvent).pointerId === pointerId;
  const move = (event: Event): void => {
    if (!ours(event)) return;
    const at = event as PointerEvent;
    if (!dragging) {
      if (!structureDragPastThresholdV1(at.clientX - input.x, at.clientY - input.y)) return;
      if (!input.begin()) {
        stop();
        return;
      }
      dragging = true;
      try {
        element.setPointerCapture(pointerId);
      } catch {
        stop();
        input.end("lost-capture");
        return;
      }
    }
    at.preventDefault();
    input.move(at);
  };
  const up = (event: Event): void => {
    if (!ours(event)) return;
    stop();
    if (!dragging) return;
    swallowStructureClickV1(document);
    input.end("drop");
  };
  const cancel = (event: Event): void => {
    if (!ours(event)) return;
    stop();
    if (dragging) input.end("pointercancel");
  };
  // After a release or Esc the listeners are gone, so the capture's own release ends nothing.
  const lost = (event: Event): void => {
    if (!ours(event) || !dragging) return;
    stop();
    input.end("lost-capture");
  };
  const key = (event: Event): void => {
    if ((event as KeyboardEvent).key !== "Escape" || !dragging) return;
    block(event);
    stop();
    try {
      element.releasePointerCapture(pointerId);
    } catch {
      /* the pointer is no longer active */
    }
    // The release still to come must not select or name a destination either.
    swallowStructureClickV1(document);
    input.end("escape");
  };
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", cancel, true);
  window.addEventListener("keydown", key, true);
  element.addEventListener("lostpointercapture", lost, false);
  return stop;
}

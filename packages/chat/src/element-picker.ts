// The picker's hover chrome and input interception.
// One picker runs per page at a time (`pick-owner.ts`). Helm, its tools, the other runtime roots
// and every chat root (`[data-chat]`), with what each portals to the body, are never picked.

import {
  ELEMENT_PICKER_HOVER_ROLE,
  PAGE_CAPTURE_EXCLUDED_ROOTS,
} from "@karst/client-runtime/helm-document";
import { inPageCaptureExcludedRoot } from "@karst/client-runtime/page-capture";

import { createPageHighlight } from "./page-highlight";

/** Page capture's excluded roots, every chat root among them. */
export const PICK_EXCLUDED_ROOTS = PAGE_CAPTURE_EXCLUDED_ROOTS;

/** How far a press moves before it is a drag, in CSS pixels. */
const DRAG_THRESHOLD = 4;

/** Why a drag ended without a drop; `stopped` is the picker's own stop during the drag. */
export type ElementPickerDragCancel = "escape" | "pointercancel" | "lost-capture" | "stopped";

/**
 * A pointer drag that starts from a pickable element. While it runs the picker takes pointer
 * capture on the caller's element, blocks the drag's `pointermove`, `pointerup`, `pointercancel`
 * and trailing `click` at document capture so the application sees none of them, hides the hover
 * box and selects nothing; the caller draws the indicator. A press released below the threshold
 * stays an ordinary pick.
 */
export interface ElementPickerDrag {
  /**
   * A primary press on pickable `element` moved past the threshold. Return the caller's element to
   * take pointer capture (its `gotpointercapture` and `lostpointercapture` fire there), or `null` to
   * leave the press an ordinary pick.
   */
  readonly start: (element: Element, event: PointerEvent) => Element | null;
  /** Each move of the dragging pointer, the threshold move first. */
  readonly move: (event: PointerEvent) => void;
  /** The release of the dragging pointer. */
  readonly drop: (event: PointerEvent) => void;
  /** The drag ended without a drop; no `drop` follows. */
  readonly cancel: (reason: ElementPickerDragCancel) => void;
}

export interface ElementPickerOptions {
  readonly select: (element: Element) => void;
  readonly cancel: () => void;
  /**
   * Whether an element outside Helm, the chat roots and the other runtime roots can be picked.
   * Default: inside the project application. Registered portal content outside it is the caller's to admit.
   */
  readonly selectable?: (element: Element) => boolean;
  /** The hover label, computed when the hovered element changes. Default: the element's tag. */
  readonly label?: (element: Element) => string;
  /**
   * Drag from pickable elements. With it the picker also blocks `dragstart` and `selectstart` on
   * pickable targets: a native drag of a link, an image or a text selection would end the pointer
   * drag with `pointercancel`.
   */
  readonly drag?: ElementPickerDrag;
}

/** The pointer pressed on a pickable element, while drag is on. */
type Press =
  | {
      readonly kind: "armed";
      readonly pointerId: number;
      readonly element: Element;
      readonly x: number;
      readonly y: number;
    }
  | { readonly kind: "dragging"; readonly pointerId: number; readonly capture: Element }
  // The drag was cancelled with the pointer still down: its events stay blocked until the release.
  | { readonly kind: "held"; readonly pointerId: number };

/**
 * Keeps the release of presses a stopped picker took, and the `click` it brings, from the
 * application: letting Ctrl go before the mouse button must not run what was pressed. `released`: a
 * release already came and its click has not. Ends with that click, or with the next press when
 * none comes. A keyboard or scripted click (`detail` 0) is the application's.
 */
function holdTakenPresses(
  document: Document,
  pointers: ReadonlySet<number>,
  released: boolean,
): void {
  const held = new Set(pointers);
  let clicks = released;
  if (held.size === 0 && !clicks) return;
  const block = (event: Event): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const settle = (): void => {
    if (held.size > 0 || clicks) return;
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", forget, true);
    document.removeEventListener("pointerdown", forget, true);
    document.removeEventListener("mousedown", next, true);
    document.removeEventListener("click", click, true);
  };
  const up = (event: PointerEvent): void => {
    if (!held.delete(event.pointerId)) return;
    block(event);
    // Only the primary button's release brings a click.
    if (event.button === 0) clicks = true;
    settle();
  };
  const forget = (event: PointerEvent): void => {
    held.delete(event.pointerId);
    if (event.type === "pointerdown") clicks = false;
    settle();
  };
  // A taken press has no `mousedown`, so one is a later press, whose `pointerdown` the picked
  // element's popover may have kept from the document.
  const next = (): void => {
    held.clear();
    clicks = false;
    settle();
  };
  const click = (event: MouseEvent): void => {
    if (!clicks || event.detail === 0) return;
    clicks = false;
    block(event);
    settle();
  };
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", forget, true);
  document.addEventListener("pointerdown", forget, true);
  document.addEventListener("mousedown", next, true);
  document.addEventListener("click", click, true);
}

/**
 * Hover chrome and input interception for one element selection. Returns its stop; a press taken
 * before the stop stays taken until its release (`holdTakenPresses`).
 */
export function startElementPicker(document: Document, options: ElementPickerOptions): () => void {
  const window = document.defaultView!;
  const project = document.querySelector("[data-project-application]");
  const selectable =
    options.selectable ?? ((element: Element) => project?.contains(element) === true);
  const describe = options.label ?? ((element: Element) => element.localName);
  const highlight = createPageHighlight(document, ELEMENT_PICKER_HOVER_ROLE);
  const drag = options.drag;

  let stopped = false;
  let hovered: Element | null = null;
  let point: { x: number; y: number } | undefined;
  let frame: number | undefined;
  let press: Press | undefined;
  // Pointers whose `pointerdown` was blocked. The application must not see their release either: a
  // catalog menu item runs its action on `pointerup`.
  const blocked = new Set<number>();
  // A released drag's `click` follows its `pointerup`; the next press clears a click that never came.
  let trailingClick = false;
  // Pointer moves repeat the same target: judge each target once until another one is under the pointer.
  let judged: { readonly target: EventTarget | null; readonly element: Element | null } | undefined;
  const pickable = (target: EventTarget | null): Element | null => {
    if (judged?.target !== target) {
      judged = {
        target,
        element:
          target instanceof window.Element &&
          !inPageCaptureExcludedRoot(target) &&
          selectable(target)
            ? target
            : null,
      };
    }
    return judged.element;
  };
  const draw = (): void => {
    highlight.show(
      hovered === null ? [] : [{ nodes: [hovered], label: describe(hovered), tone: "hover" }],
    );
  };
  const hover = (target: EventTarget | null): void => {
    // The caller draws the drag's chrome.
    const next = press === undefined || press.kind === "armed" ? pickable(target) : null;
    if (next === hovered) return;
    hovered = next;
    draw();
  };
  const refresh = (): void => {
    frame = undefined;
    if (point !== undefined && typeof document.elementFromPoint === "function")
      hover(document.elementFromPoint(point.x, point.y));
  };
  // Scrolling moves content under a still pointer: the element under it may change.
  const schedule = (): void => {
    if (frame === undefined) frame = window.requestAnimationFrame(refresh);
  };
  const over = (event: PointerEvent): void => {
    point = { x: event.clientX, y: event.clientY };
    hover(event.target);
  };
  const leave = (event: PointerEvent): void => {
    if (event.relatedTarget === null) {
      point = undefined;
      hover(null);
    }
  };
  const block = (event: Event): void => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const release = (capture: Element, pointerId: number): void => {
    try {
      capture.releasePointerCapture(pointerId);
    } catch {
      /* the pointer is no longer active: nothing holds capture */
    }
  };
  // Whether the threshold move started a drag; a refused start leaves the press an ordinary pick.
  const begin = (
    current: Extract<Press, { kind: "armed" }>,
    event: PointerEvent,
    drag: ElementPickerDrag,
  ): boolean => {
    const capture = drag.start(current.element, event);
    if (capture === null) {
      press = undefined;
      return false;
    }
    block(event);
    press = { kind: "dragging", pointerId: current.pointerId, capture };
    hover(null);
    try {
      capture.setPointerCapture(current.pointerId);
    } catch {
      press = { kind: "held", pointerId: current.pointerId };
      drag.cancel("lost-capture");
      return true;
    }
    drag.move(event);
    return true;
  };
  const pointerMove = (event: PointerEvent): void => {
    const current = press;
    if (drag !== undefined && current !== undefined && event.pointerId === current.pointerId) {
      if (current.kind !== "armed") {
        block(event);
        if (current.kind === "dragging") drag.move(event);
        return;
      }
      const dx = event.clientX - current.x;
      const dy = event.clientY - current.y;
      if (dx * dx + dy * dy > DRAG_THRESHOLD * DRAG_THRESHOLD && begin(current, event, drag))
        return;
    }
    over(event);
  };
  const down = (event: PointerEvent): void => {
    trailingClick = false;
    const target = pickable(event.target);
    if (target === null) {
      blocked.delete(event.pointerId);
      return;
    }
    block(event);
    blocked.add(event.pointerId);
    if (
      drag !== undefined &&
      (press === undefined || press.kind === "armed") &&
      event.button === 0 &&
      event.isPrimary
    )
      press = {
        kind: "armed",
        pointerId: event.pointerId,
        element: target,
        x: event.clientX,
        y: event.clientY,
      };
  };
  const up = (event: PointerEvent): void => {
    if (blocked.delete(event.pointerId)) block(event);
    if (press === undefined || event.pointerId !== press.pointerId) return;
    const current = press;
    press = undefined;
    // Below the threshold the press is a pick: its click selects.
    if (current.kind === "armed") return;
    trailingClick = true;
    if (current.kind === "dragging") drag!.drop(event);
  };
  const pointerCancel = (event: PointerEvent): void => {
    blocked.delete(event.pointerId);
    if (press === undefined || event.pointerId !== press.pointerId) return;
    const current = press;
    press = undefined;
    if (current.kind === "armed") return;
    block(event);
    if (current.kind === "dragging") drag!.cancel("pointercancel");
  };
  const lost = (event: PointerEvent): void => {
    if (
      press?.kind !== "dragging" ||
      event.pointerId !== press.pointerId ||
      event.target !== press.capture
    )
      return;
    press = { kind: "held", pointerId: press.pointerId };
    drag!.cancel("lost-capture");
  };
  // Links and images are natively draggable; a native drag would cancel the pointer drag.
  const native = (event: Event): void => {
    const node = event.target;
    const target = node instanceof window.Node && node.nodeType !== 1 ? node.parentElement : node;
    if (pickable(target) !== null) block(event);
  };
  const click = (event: MouseEvent): void => {
    if (trailingClick) {
      trailingClick = false;
      block(event);
      return;
    }
    const target = pickable(event.target);
    if (target === null) return;
    block(event);
    options.select(target);
    // Selecting goes on over the same element: its label may say something else now.
    if (!stopped && hovered !== null) draw();
  };
  const key = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    block(event);
    if (press?.kind === "dragging") {
      const { capture, pointerId } = press;
      press = { kind: "held", pointerId };
      release(capture, pointerId);
      drag!.cancel("escape");
      return;
    }
    options.cancel();
  };
  document.addEventListener("pointerover", over, true);
  document.addEventListener("pointermove", pointerMove, true);
  document.addEventListener("pointerout", leave, true);
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("click", click, true);
  document.addEventListener("keydown", key, true);
  document.addEventListener("scroll", schedule, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", pointerCancel, true);
  if (drag !== undefined) {
    document.addEventListener("lostpointercapture", lost, true);
    document.addEventListener("dragstart", native, true);
    document.addEventListener("selectstart", native, true);
  }
  return () => {
    stopped = true;
    document.removeEventListener("pointerover", over, true);
    document.removeEventListener("pointermove", pointerMove, true);
    document.removeEventListener("pointerout", leave, true);
    document.removeEventListener("pointerdown", down, true);
    document.removeEventListener("click", click, true);
    document.removeEventListener("keydown", key, true);
    document.removeEventListener("scroll", schedule, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", pointerCancel, true);
    document.removeEventListener("lostpointercapture", lost, true);
    document.removeEventListener("dragstart", native, true);
    document.removeEventListener("selectstart", native, true);
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    highlight.dispose();
    if (press?.kind === "dragging") {
      const { capture, pointerId } = press;
      press = undefined;
      release(capture, pointerId);
      drag!.cancel("stopped");
    }
    holdTakenPresses(document, blocked, trailingClick);
    blocked.clear();
  };
}

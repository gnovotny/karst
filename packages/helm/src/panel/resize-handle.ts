// What Helm's two pointer-driven resize handles share: which press owns a drag, what ends it, and
// the keys that set a width. The handles' pointer capture already keeps a drag over an iframe and
// out of text selection, so neither is guarded here.
//
// Example: a right-click on the handle opens the context menu and its release never reaches the
// handle. Starting a drag there would leave every later hover resizing the panel, so only the primary
// button starts one; a lost capture or a window blur ends it.
//
// Guards and key steps adapted from EmDash Build `src/client/components/ResizeHandle.tsx` at
// e072f0f92f35 (MIT, Copyright 2026 Cloudflare, Inc.).

/** The width step with Shift held. */
export const RESIZE_SHIFT_STEP = 40;

export interface ResizeRange {
  readonly min: number;
  readonly max: number;
  /** The width step of an arrow key. */
  readonly step: number;
}

/**
 * The width a key asks for, or null when it is not a resize key. `grow` is the arrow toward the
 * side the panel grows. The handle clamps the result.
 */
export function resizeKeyWidth(
  event: { readonly key: string; readonly shiftKey: boolean },
  width: number,
  range: ResizeRange,
  grow: "ArrowLeft" | "ArrowRight",
): number | null {
  const step = event.shiftKey ? RESIZE_SHIFT_STEP : range.step;
  switch (event.key) {
    case "ArrowLeft":
    case "ArrowRight":
      return event.key === grow ? width + step : width - step;
    case "Home":
      return range.min;
    case "End":
      return range.max;
    default:
      return null;
  }
}

export interface ResizeDragPress {
  readonly button: number;
  readonly pointerId: number;
  readonly currentTarget: EventTarget | null;
  preventDefault(): void;
}

export interface ResizeDrag {
  onPointerDown(event: ResizeDragPress): void;
  onPointerMove(event: { readonly pointerId: number; readonly clientX: number }): void;
  /** Also the handle's `pointercancel` and `lostpointercapture`: another pointer's end is ignored. */
  onPointerEnd(event: { readonly pointerId: number }): void;
  /** Ends a drag in progress, for the handle's cleanup. */
  dispose(): void;
}

/** One drag at a time, by one pointer. `end` runs once per drag, whichever way it ended. */
export function createResizeDrag(handlers: {
  readonly move: (clientX: number) => void;
  readonly end: () => void;
}): ResizeDrag {
  let pointer: number | null = null;
  let view: EventTarget | null = null;
  const finish = (): void => {
    if (pointer === null) return;
    pointer = null;
    view?.removeEventListener("blur", finish);
    view = null;
    handlers.end();
  };
  return {
    onPointerDown(event) {
      if (event.button !== 0 || pointer !== null) return;
      pointer = event.pointerId;
      const handle = event.currentTarget as HTMLElement;
      handle.setPointerCapture?.(event.pointerId);
      view = handle.ownerDocument?.defaultView ?? null;
      view?.addEventListener("blur", finish);
      event.preventDefault();
    },
    onPointerMove(event) {
      if (event.pointerId === pointer) handlers.move(event.clientX);
    },
    onPointerEnd(event) {
      if (event.pointerId === pointer) finish();
    },
    dispose: finish,
  };
}

/**
 * A panel that can snap to a compact form. A drag that goes `collapse` px under the minimum snaps
 * it compact; from there, a drag back to within `expand` px of the minimum opens it at the minimum.
 * The two distances differ so that a pointer resting near the edge does not flicker between forms.
 */
export interface ResizeSnap {
  readonly min: number;
  /** How far under `min` a drag snaps to the compact form. */
  readonly collapse: number;
  /** How far under `min` a drag from the compact form opens it again. */
  readonly expand: number;
}

export type ResizeTarget =
  | { readonly compact: true }
  | { readonly compact: false; readonly width: number };

/** Where a drag to `value` leaves a panel that is `compact` now. The caller clamps the width. */
export function snapResizeWidth(value: number, compact: boolean, snap: ResizeSnap): ResizeTarget {
  if (compact)
    return value < snap.min - snap.expand
      ? { compact: true }
      : { compact: false, width: Math.max(snap.min, value) };
  return value < snap.min - snap.collapse ? { compact: true } : { compact: false, width: value };
}

/**
 * A key on a snapping handle: Home, or the shrinking arrow at the minimum, goes compact; from
 * compact the growing arrow opens at the minimum, End at the maximum, and the shrinking arrow one
 * step under the kept `width` when that is above the minimum. Otherwise as {@link resizeKeyWidth}.
 * Null for a key that is not a resize key.
 */
export function snapResizeKey(
  event: { readonly key: string; readonly shiftKey: boolean },
  width: number,
  compact: boolean,
  range: ResizeRange,
  grow: "ArrowLeft" | "ArrowRight",
): ResizeTarget | null {
  const shrink = grow === "ArrowLeft" ? "ArrowRight" : "ArrowLeft";
  if (event.key === "Home") return { compact: true };
  if (compact) {
    if (event.key === grow) return { compact: false, width: range.min };
    if (event.key === "End") return { compact: false, width: range.max };
    if (event.key !== shrink) return null;
    if (width <= range.min) return { compact: true };
    const next = resizeKeyWidth(event, width, range, grow);
    return { compact: false, width: Math.max(range.min, next ?? range.min) };
  }
  if (event.key === shrink && width <= range.min) return { compact: true };
  const next = resizeKeyWidth(event, width, range, grow);
  return next === null ? null : { compact: false, width: next };
}

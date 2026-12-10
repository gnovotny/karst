// Internal: the ImageGallery viewer's zoom, pan, swipe and key rules, free of the DOM. Points are
// in CSS pixels from the stage's centre; an offset moves the image's centre from there.

/** How the viewer shows its image: a scale over the fitted size and an offset from the centre. */
export type ViewerZoom = { readonly x: number; readonly y: number; readonly scale: number };

/** The fitted, centred image. */
export const FITTED: ViewerZoom = { x: 0, y: 0, scale: 1 };

/** The largest scale over the fitted size. Past six times a fitted photo shows only its pixels. */
export const MAX_SCALE = 6;
/** One zoom-in or zoom-out (buttons and keys) multiplies or divides the scale by this. */
export const SCALE_STEP = 1.5;
/** A double-click on a fitted image shows it at twice its fitted size. */
export const DOUBLE_CLICK_SCALE = 2;
/**
 * The wheel doubles the scale every this many pixels of `deltaY`. A trackpad pinch arrives as
 * Ctrl with the wheel, in small deltas, and at this rate it stays close to the fingers.
 */
const WHEEL_PX_PER_DOUBLING = 80;
/** The most one wheel event counts, so a line- or page-mode delta cannot jump to the limit. */
const WHEEL_EVENT_MAX_PX = 100;
/** A finished touch drag steps when it runs at least this far across... */
const SWIPE_MIN_PX = 60;
/** ...and goes down at most this fraction of its run across (within about 27 degrees of level). */
const SWIPE_MAX_SLOPE = 0.5;
/** A scale this close above 1 counts as fitted, so float residue from steps cannot strand a zoom. */
const FITTED_EPSILON = 0.005;

/** `scale` held between the fitted size and `MAX_SCALE`. */
export function clampScale(scale: number): number {
  if (scale < 1 + FITTED_EPSILON) return 1;
  return Math.min(scale, MAX_SCALE);
}

/** The scale after a wheel event's `deltaY` (negative zooms in). */
export function wheelScale(scale: number, deltaY: number): number {
  const run = Math.max(-WHEEL_EVENT_MAX_PX, Math.min(WHEEL_EVENT_MAX_PX, deltaY));
  return scale * 2 ** (-run / WHEEL_PX_PER_DOUBLING);
}

/** The rendered image's box and the stage's inner box, in CSS pixels. */
export type ViewerFrame = {
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly stageWidth: number;
  readonly stageHeight: number;
};

/**
 * `view` kept on the stage: a zoomed image overflowing the stage on an axis may move until its
 * edge meets the stage's edge; on an axis where it fits, it stays centred.
 */
export function keepOnStage(view: ViewerZoom, frame: ViewerFrame): ViewerZoom {
  const scale = clampScale(view.scale);
  if (scale === 1) return FITTED;
  const confine = (offset: number, imageLength: number, stageLength: number): number => {
    const overflow = imageLength * scale - stageLength;
    if (overflow <= 0) return 0;
    return Math.sign(offset) * Math.min(Math.abs(offset), overflow / 2);
  };
  return {
    scale,
    x: confine(view.x, frame.imageWidth, frame.stageWidth),
    y: confine(view.y, frame.imageHeight, frame.stageHeight),
  };
}

/**
 * The view at `scale` (clamped) that keeps the image point under `anchor` where it is, so the
 * pointer stays over the same detail. Not yet kept on the stage.
 */
export function zoomAround(
  view: ViewerZoom,
  scale: number,
  anchor: { readonly x: number; readonly y: number } = { x: 0, y: 0 },
): ViewerZoom {
  const next = clampScale(scale);
  // The image point under the anchor, in fitted-image pixels from the image's centre.
  const imageX = (anchor.x - view.x) / view.scale;
  const imageY = (anchor.y - view.y) / view.scale;
  return { scale: next, x: anchor.x - imageX * next, y: anchor.y - imageY * next };
}

/** The image a finished touch drag moves to: 1 for the next, -1 for the previous, 0 for none. */
export function swipeDirection(across: number, down: number): -1 | 0 | 1 {
  const run = Math.abs(across);
  if (run < SWIPE_MIN_PX || Math.abs(down) > run * SWIPE_MAX_SLOPE) return 0;
  // Content follows the finger: a drag to the left brings in the image on the right.
  return across < 0 ? 1 : -1;
}

/** `index` moved into 0..count-1, wrapping past either end. */
export function wrapIndex(index: number, count: number): number {
  return ((index % count) + count) % count;
}

export type ViewerCommand = "previous" | "next" | "zoom-in" | "zoom-out" | "fit";

/** The viewer's command for a key press; a press with Ctrl, Meta or Alt is left to the browser. */
export function viewerCommand(event: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
}): ViewerCommand | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  switch (event.key) {
    case "ArrowLeft":
      return "previous";
    case "ArrowRight":
      return "next";
    // On US-style layouts "=" is the + key unshifted and "_" the - key shifted.
    case "+":
    case "=":
      return "zoom-in";
    case "-":
    case "_":
      return "zoom-out";
    case "0":
      return "fit";
    default:
      return undefined;
  }
}

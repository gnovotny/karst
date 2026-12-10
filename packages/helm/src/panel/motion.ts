// The timing Studio's slide, the dock's resize and the dock's move to a new place share, so the
// dock's edge and centre move with Studio's edge; and the clock the dock's and the tab hill's frame
// loops count with.

/** One resize or slide, in ms. */
export const RESIZE_MS = 200;

/** Ease-out cubic, for a frame loop. */
export const resizeEase = (at: number): number => 1 - (1 - at) ** 3;

/** `resizeEase` as a CSS timing function. */
export const RESIZE_EASE_CSS = "cubic-bezier(0.33, 1, 0.68, 1)";

/** Whether the person asked for reduced motion: every resize and slide is then instant. */
export const reducedMotion = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** One frame at 60 Hz. */
const FRAME_MS = 1000 / 60;

/**
 * The time a slide asked for at `asked` counts from, given its first frame's time `first`. The
 * click's own task (the new tab's panel shown, its style and layout) can hold the first frame back
 * by several frames; a clock counting from the click would spend the curve's fast part before
 * anything paints, so the first frame counts as at most one frame into the slide.
 */
export function slideStart(asked: number, first: number): number {
  return Math.max(asked, first - FRAME_MS);
}

/**
 * How far (0 to 1) a resize of `duration` ms counting from `started` is at a frame's time `now`. A
 * frame's time can precede the click handled in it: the resize is then at its start, not before it.
 */
export function resizeProgress(started: number, now: number, duration: number): number {
  return Math.min(1, Math.max(0, (now - started) / duration));
}

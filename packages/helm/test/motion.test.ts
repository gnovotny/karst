// The clock of the dock's resize and the tab hill's slide: where a click's slide counts from, and
// progress that never runs backwards.
import { describe, expect, test } from "vitest";

import { resizeEase, resizeProgress, slideStart } from "../src/panel/motion";

describe("the slide clock", () => {
  test("a first frame the click held back counts as one frame into the slide, not more", () => {
    // Painted within a frame of the click: the clock runs from the click.
    expect(slideStart(1000, 1010)).toBe(1000);
    // Held back 70 ms by the click's own task: the curve's first frame is not skipped.
    expect(slideStart(1000, 1070)).toBeCloseTo(1070 - 1000 / 60, 9);
    // A frame whose time precedes the click (its input ran in that frame) starts at the click.
    expect(slideStart(1000, 995)).toBe(1000);
  });

  test("a frame whose time precedes the start is at the start, so the box never moves the wrong way", () => {
    expect(resizeProgress(1000, 994, 200)).toBe(0);
    expect(resizeEase(resizeProgress(1000, 994, 200))).toBe(0);
    expect(resizeProgress(1000, 1050, 200)).toBe(0.25);
    expect(resizeProgress(1000, 1900, 200)).toBe(1);
    // A start of 0 is a jump: the box lands in the first frame.
    expect(resizeProgress(0, 1000, 200)).toBe(1);
  });
});

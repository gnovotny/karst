// Which press owns a resize drag, what ends it, and the keys that set a width.
import { describe, expect, test, vi } from "vitest";
import {
  createResizeDrag,
  RESIZE_SHIFT_STEP,
  resizeKeyWidth,
  snapResizeKey,
  snapResizeWidth,
  type ResizeDragPress,
} from "../src/panel/resize-handle";

const RANGE = { min: 280, max: 960, step: 16 };
const key = (name: string, shiftKey = false) => ({ key: name, shiftKey });

describe("resize keys", () => {
  test("arrows step toward the side the panel grows, further with Shift", () => {
    expect(resizeKeyWidth(key("ArrowLeft"), 500, RANGE, "ArrowLeft")).toBe(516);
    expect(resizeKeyWidth(key("ArrowRight"), 500, RANGE, "ArrowLeft")).toBe(484);
    expect(resizeKeyWidth(key("ArrowRight"), 500, RANGE, "ArrowRight")).toBe(516);
    expect(resizeKeyWidth(key("ArrowRight", true), 500, RANGE, "ArrowRight")).toBe(
      500 + RESIZE_SHIFT_STEP,
    );
  });

  test("Home and End go to the limits, and other keys are not resize keys", () => {
    expect(resizeKeyWidth(key("Home"), 500, RANGE, "ArrowLeft")).toBe(280);
    expect(resizeKeyWidth(key("End"), 500, RANGE, "ArrowLeft")).toBe(960);
    expect(resizeKeyWidth(key("Enter"), 500, RANGE, "ArrowLeft")).toBeNull();
  });
});

function harness() {
  const view = new EventTarget();
  const capture = vi.fn();
  const handle = Object.assign(new EventTarget(), {
    setPointerCapture: capture,
    ownerDocument: { defaultView: view },
  });
  const press = (pointerId: number, button = 0): ResizeDragPress => ({
    button,
    pointerId,
    currentTarget: handle,
    preventDefault: () => undefined,
  });
  const move = vi.fn();
  const end = vi.fn();
  return { view, capture, press, move, end, drag: createResizeDrag({ move, end }) };
}

describe("resize drag", () => {
  test("the primary button starts a drag that follows its pointer until release", () => {
    const { drag, press, move, end, capture } = harness();
    drag.onPointerMove({ pointerId: 1, clientX: 10 });
    expect(move).not.toHaveBeenCalled();
    drag.onPointerDown(press(1));
    expect(capture).toHaveBeenCalledWith(1);
    drag.onPointerMove({ pointerId: 1, clientX: 20 });
    expect(move).toHaveBeenCalledWith(20);
    drag.onPointerEnd({ pointerId: 1 });
    expect(end).toHaveBeenCalledOnce();
    drag.onPointerMove({ pointerId: 1, clientX: 30 });
    expect(move).toHaveBeenCalledOnce();
  });

  test("another button starts nothing, so a context menu cannot leave a drag behind", () => {
    const { drag, press, move, capture } = harness();
    drag.onPointerDown(press(1, 2));
    expect(capture).not.toHaveBeenCalled();
    drag.onPointerMove({ pointerId: 1, clientX: 20 });
    expect(move).not.toHaveBeenCalled();
  });

  test("a second pointer neither takes over nor ends the drag", () => {
    const { drag, press, move, end, capture } = harness();
    drag.onPointerDown(press(1));
    drag.onPointerDown(press(2));
    expect(capture).toHaveBeenCalledOnce();
    drag.onPointerMove({ pointerId: 2, clientX: 20 });
    expect(move).not.toHaveBeenCalled();
    drag.onPointerEnd({ pointerId: 2 });
    expect(end).not.toHaveBeenCalled();
  });

  test("a window blur ends the drag once; the capture lost after a release does not end it twice", () => {
    const { drag, press, move, end, view } = harness();
    drag.onPointerDown(press(1));
    view.dispatchEvent(new Event("blur"));
    expect(end).toHaveBeenCalledOnce();
    drag.onPointerMove({ pointerId: 1, clientX: 20 });
    expect(move).not.toHaveBeenCalled();

    drag.onPointerDown(press(1));
    drag.onPointerEnd({ pointerId: 1 });
    drag.onPointerEnd({ pointerId: 1 });
    view.dispatchEvent(new Event("blur"));
    expect(end).toHaveBeenCalledTimes(2);
  });

  test("dispose ends a drag in progress and does nothing otherwise", () => {
    const { drag, press, end } = harness();
    drag.dispose();
    expect(end).not.toHaveBeenCalled();
    drag.onPointerDown(press(1));
    drag.dispose();
    expect(end).toHaveBeenCalledOnce();
  });
});

describe("snap to compact", () => {
  const SNAP = { min: 560, collapse: 30, expand: 20 };

  test("a drag under the minimum holds until the collapse distance, then goes compact", () => {
    expect(snapResizeWidth(600, false, SNAP)).toEqual({ compact: false, width: 600 });
    expect(snapResizeWidth(531, false, SNAP)).toEqual({ compact: false, width: 531 });
    expect(snapResizeWidth(529, false, SNAP)).toEqual({ compact: true });
  });

  test("from compact, a drag opens at the minimum only past the expand distance", () => {
    expect(snapResizeWidth(535, true, SNAP)).toEqual({ compact: true });
    expect(snapResizeWidth(545, true, SNAP)).toEqual({ compact: false, width: 560 });
    expect(snapResizeWidth(700, true, SNAP)).toEqual({ compact: false, width: 700 });
  });

  test("Home and the shrinking arrow at the minimum go compact; the growing arrow opens", () => {
    const range = { min: 560, max: 900, step: 16 };
    const grow = "ArrowRight";
    expect(snapResizeKey(key("Home"), 700, false, range, grow)).toEqual({ compact: true });
    expect(snapResizeKey(key("ArrowLeft"), 560, false, range, grow)).toEqual({ compact: true });
    expect(snapResizeKey(key("ArrowLeft"), 700, false, range, grow)).toEqual({
      compact: false,
      width: 684,
    });
    expect(snapResizeKey(key("ArrowRight"), 560, true, range, grow)).toEqual({
      compact: false,
      width: 560,
    });
    expect(snapResizeKey(key("End"), 560, true, range, grow)).toEqual({
      compact: false,
      width: 900,
    });
    expect(snapResizeKey(key("Enter"), 560, true, range, grow)).toBeNull();
  });

  test("the shrinking arrow from compact stays compact at the minimum, else opens a step under", () => {
    const range = { min: 560, max: 900, step: 16 };
    const grow = "ArrowRight";
    expect(snapResizeKey(key("ArrowLeft"), 560, true, range, grow)).toEqual({ compact: true });
    expect(snapResizeKey(key("ArrowLeft"), 700, true, range, grow)).toEqual({
      compact: false,
      width: 684,
    });
    expect(snapResizeKey(key("ArrowLeft"), 570, true, range, grow)).toEqual({
      compact: false,
      width: 560,
    });
  });
});

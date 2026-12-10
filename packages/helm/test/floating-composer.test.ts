// The floating composer measures its row and log one frame after they resize, so its writes land
// outside the ResizeObserver's delivery (`observeSizeOnFrame`).
import { afterEach, expect, test, vi } from "vitest";

import { observeSizeOnFrame } from "../src/panel/floating-composer";

/** A stand-in `ResizeObserver` whose `resize()` delivers to every connected observer. */
class FakeResizeObserver {
  static live = new Set<FakeResizeObserver>();
  constructor(private readonly callback: () => void) {}
  observe(): void {
    FakeResizeObserver.live.add(this);
  }
  disconnect(): void {
    FakeResizeObserver.live.delete(this);
  }
  static resize(): void {
    for (const observer of FakeResizeObserver.live) observer.callback();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeResizeObserver.live.clear();
});

function setup() {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const frames = new Map<number, () => void>();
  let next = 0;
  const view = {
    requestAnimationFrame: vi.fn((run: () => void) => {
      next += 1;
      frames.set(next, run);
      return next;
    }),
    cancelAnimationFrame: vi.fn((id: number) => frames.delete(id)),
  };
  const element = { ownerDocument: { defaultView: view } } as unknown as HTMLElement;
  const runFrames = () => {
    const due = [...frames.values()];
    frames.clear();
    for (const run of due) run();
  };
  return { view, element, frames, runFrames };
}

test("resizes before a frame call back once, in that frame, never inside the observer's delivery", () => {
  const { view, element, runFrames } = setup();
  const changed = vi.fn();
  observeSizeOnFrame(element, changed);
  FakeResizeObserver.resize();
  FakeResizeObserver.resize();
  FakeResizeObserver.resize();
  expect(changed).not.toHaveBeenCalled();
  expect(view.requestAnimationFrame).toHaveBeenCalledTimes(1);
  runFrames();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledWith(element);
  // A later resize asks for a new frame.
  FakeResizeObserver.resize();
  runFrames();
  expect(changed).toHaveBeenCalledTimes(2);
});

test("stopping disconnects and cancels a pending frame", () => {
  const { view, element, frames, runFrames } = setup();
  const changed = vi.fn();
  const stop = observeSizeOnFrame(element, changed);
  FakeResizeObserver.resize();
  expect(frames.size).toBe(1);
  stop();
  expect(view.cancelAnimationFrame).toHaveBeenCalledTimes(1);
  expect(frames.size).toBe(0);
  expect(FakeResizeObserver.live.size).toBe(0);
  FakeResizeObserver.resize();
  runFrames();
  expect(changed).not.toHaveBeenCalled();
});

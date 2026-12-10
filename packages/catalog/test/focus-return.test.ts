// @vitest-environment jsdom
// @isolated-worker: it removes globals (`document`, then the DOM classes) until the return has
// settled; in the shared catalog worker another file's pending timer read them in that window.
// An overlay's focus return runs after its close, on a timer. A test environment torn down before
// that timer fires has lost its global `document` and then its DOM classes; the return then reads
// only the document it opened in, or does nothing, instead of throwing.
import { createRoot } from "solid-js";
import { expect, test } from "vitest";
import { createFocusReturn } from "../src/solid/lib/focus-return";

/** Closes an overlay whose return reads `trigger` last, then removes `globals` until it settles. */
async function closeWithout(globals: readonly string[]) {
  const errors: unknown[] = [];
  const view = window;
  const onError = (event: ErrorEvent) => errors.push(event.error);
  view.addEventListener("error", onError);
  let ran = false;
  const dispose = createRoot((done) => {
    createFocusReturn({
      trigger: () => {
        ran = true;
        return null;
      },
      onCloseAutoFocus: () => undefined,
    }).Marker();
    return done;
  });
  // The return waits two frames and a task; this marker is queued behind each of them.
  let settled = false;
  view.requestAnimationFrame(() =>
    view.requestAnimationFrame(() => view.setTimeout(() => (settled = true))),
  );
  dispose();
  const removed = globals.map((name) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)!;
    Reflect.deleteProperty(globalThis, name);
    return [name, descriptor] as const;
  });
  try {
    const deadline = Date.now() + 2_000;
    while (!settled && Date.now() < deadline) {
      await new Promise((resolve) => view.setTimeout(resolve, 10));
    }
  } finally {
    for (const [name, descriptor] of removed) Object.defineProperty(globalThis, name, descriptor);
    view.removeEventListener("error", onError);
  }
  expect(settled).toBe(true);
  return { ran, errors };
}

test("a return that fires after the global document is gone reads its own document", async () => {
  expect(await closeWithout(["document"])).toEqual({ ran: true, errors: [] });
});

test("a return that fires after the DOM classes are gone does nothing", async () => {
  expect(await closeWithout(["document", "HTMLElement", "CustomEvent"])).toEqual({
    ran: false,
    errors: [],
  });
});

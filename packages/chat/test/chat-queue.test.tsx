// @vitest-environment jsdom
// The queue list is a tab stop only while it scrolls; a resize that wraps its rows measures again.
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { ChatQueueView } from "../src/chat";
import type { HelmQueue } from "../src/state";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("a resize that makes the queue list scroll makes it a tab stop, and one that stops it does not", async () => {
  // jsdom has no layout or ResizeObserver: the test sets the list's heights and fires the observer.
  const observers: { callback: () => void; targets: Element[]; live: boolean }[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly entry: { callback: () => void; targets: Element[]; live: boolean };
      constructor(callback: () => void) {
        this.entry = { callback, targets: [], live: true };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.push(target);
      }
      disconnect() {
        this.entry.live = false;
      }
    },
  );
  const [queue, setQueue] = createSignal<HelmQueue>({
    steering: ["one", "two"],
    followUp: [],
    host: [],
  });
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(
    () => (
      <ChatQueueView
        queue={queue}
        command={async () => ({ ok: true }) as never}
        hostLabel={undefined}
        class={undefined}
        marks={undefined}
      />
    ),
    host,
  );
  flush();
  const list = () => host.querySelector<HTMLOListElement>("ol[aria-label='Queued messages']")!;
  let scrollHeight = 40;
  Object.defineProperty(list(), "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(list(), "clientHeight", { configurable: true, get: () => 40 });
  const resize = () => {
    for (const observer of observers)
      if (observer.live && observer.targets.includes(list())) observer.callback();
    flush();
  };
  try {
    await Promise.resolve();
    flush();
    expect(list().hasAttribute("tabindex")).toBe(false);
    // The panel narrows: the same rows wrap past the list's height.
    scrollHeight = 120;
    resize();
    expect(list().getAttribute("tabindex")).toBe("0");
    scrollHeight = 40;
    resize();
    expect(list().hasAttribute("tabindex")).toBe(false);
    // An emptied queue removes the list and disconnects its observer.
    setQueue({ steering: [], followUp: [], host: [] });
    flush();
    expect(observers.every((observer) => !observer.live)).toBe(true);
  } finally {
    dispose();
  }
});

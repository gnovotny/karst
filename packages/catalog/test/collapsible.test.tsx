// @vitest-environment jsdom
// Collapsible content's exit: how long it stays mounted after closing, and CollapsiblePanel's motion
// and the height it animates to.
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import { Collapsible, CollapsibleContent, CollapsiblePanel } from "../src/solid/ui/collapsible";

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  vi.useRealTimers();
});

function mountToggle(content: () => JSX.Element): {
  readonly host: HTMLDivElement;
  readonly setOpen: (open: boolean) => void;
} {
  const [open, setOpen] = createSignal(true);
  const host = document.createElement("div");
  disposers.push(render(() => <Collapsible open={open()}>{content()}</Collapsible>, host));
  flush();
  return {
    host,
    setOpen: (value) => {
      setOpen(value);
      flush();
    },
  };
}

describe("CollapsibleContent exitDuration", () => {
  test("without it, closed content unmounts on the next timer tick", () => {
    vi.useFakeTimers();
    const { host, setOpen } = mountToggle(() => <CollapsibleContent>Body</CollapsibleContent>);
    setOpen(false);
    expect(host.querySelector("[data-closed]")?.textContent).toBe("Body");
    vi.advanceTimersByTime(0);
    flush();
    expect(host.textContent).toBe("");
  });

  test("keeps closed content mounted for its duration, and never reaches the DOM", () => {
    vi.useFakeTimers();
    const { host, setOpen } = mountToggle(() => (
      <CollapsibleContent exitDuration={200}>Body</CollapsibleContent>
    ));
    expect(host.querySelector("[exitduration]")).toBeNull();
    setOpen(false);
    vi.advanceTimersByTime(199);
    flush();
    expect(host.querySelector("[data-closed]")?.textContent).toBe("Body");
    vi.advanceTimersByTime(1);
    flush();
    expect(host.textContent).toBe("");
  });

  test("reopening during the exit keeps the content", () => {
    vi.useFakeTimers();
    const { host, setOpen } = mountToggle(() => (
      <CollapsibleContent exitDuration={200}>Body</CollapsibleContent>
    ));
    setOpen(false);
    vi.advanceTimersByTime(100);
    setOpen(true);
    vi.advanceTimersByTime(500);
    flush();
    expect(host.querySelector("[data-expanded]")?.textContent).toBe("Body");
  });
});

describe("CollapsiblePanel", () => {
  test("a closed panel under forceMount stays mounted and collapses to zero height", () => {
    const host = document.createElement("div");
    disposers.push(
      render(
        () => (
          <Collapsible forceMount>
            <CollapsiblePanel>Body</CollapsiblePanel>
          </Collapsible>
        ),
        host,
      ),
    );
    flush();
    const panel = host.querySelector("[data-closed] > [data-closed]")!;
    expect(panel.textContent).toBe("Body");
    expect(panel.className.split(" ")).toContain("data-[closed]:h-0");
    expect(panel.className).not.toContain("invisible");
  });

  test("a panel closed at mount plays no close animation until it has been opened", () => {
    const [open, setOpen] = createSignal(false);
    const host = document.createElement("div");
    disposers.push(
      render(
        () => (
          <Collapsible forceMount open={open()}>
            <CollapsiblePanel>Body</CollapsiblePanel>
          </Collapsible>
        ),
        host,
      ),
    );
    flush();
    const panel = host.firstElementChild!.firstElementChild!;
    expect(panel.hasAttribute("data-closed")).toBe(true);
    expect(panel.hasAttribute("data-opened")).toBe(false);
    setOpen(true);
    flush();
    setOpen(false);
    flush();
    expect(panel.hasAttribute("data-closed")).toBe(true);
    expect(panel.hasAttribute("data-opened")).toBe(true);
  });

  test("animates with the kb-collapsible keyframes, holds 200 ms on close and wraps in flow-root", () => {
    vi.useFakeTimers();
    const { host, setOpen } = mountToggle(() => (
      <CollapsiblePanel class="extra">Body</CollapsiblePanel>
    ));
    const panel = host.firstElementChild!.firstElementChild!;
    expect(panel.className).toContain("data-[closed]:data-[opened]:animate-kb-collapsible-up");
    expect(panel.className).toContain("data-[expanded]:animate-kb-collapsible-down");
    expect(panel.className).toContain("extra");
    expect(panel.className).not.toContain("h-[var(");
    expect(panel.querySelector(":scope > .flow-root")?.textContent).toBe("Body");
    setOpen(false);
    vi.advanceTimersByTime(199);
    flush();
    expect(host.textContent).toBe("Body");
    vi.advanceTimersByTime(1);
    flush();
    expect(host.textContent).toBe("");
  });

  test("animates to its content's observed height, not the height Kobalte measured at mount", () => {
    const observed: Element[] = [];
    let report: ResizeObserverCallback = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          report = callback;
        }
        observe(target: Element) {
          observed.push(target);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const resize = (blockSize: number) =>
      report(
        [{ borderBoxSize: [{ blockSize, inlineSize: 100 }] } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    try {
      const [open, setOpen] = createSignal(true);
      const host = document.createElement("div");
      disposers.push(
        render(
          () => (
            <Collapsible forceMount open={open()}>
              <CollapsiblePanel style={{ "padding-top": "4px", "padding-bottom": "2px" }}>
                Body
              </CollapsiblePanel>
            </Collapsible>
          ),
          host,
        ),
      );
      flush();
      const panel = host.firstElementChild!.firstElementChild as HTMLElement;
      expect(observed).toEqual([panel.querySelector(":scope > .flow-root")]);
      // Content that fills in after mount (Markdown renders in an effect) grows the target.
      resize(120);
      flush();
      expect(panel.style.getPropertyValue("--kb-collapsible-content-height")).toBe("126px");
      expect(panel.style.paddingTop).toBe("4px");
      // Closed but mounted, the content keeps its height; a change there retargets the reopen.
      setOpen(false);
      flush();
      resize(80);
      setOpen(true);
      flush();
      expect(panel.style.getPropertyValue("--kb-collapsible-content-height")).toBe("86px");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

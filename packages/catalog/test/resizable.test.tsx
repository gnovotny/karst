// @vitest-environment jsdom
// Resizable evaluates its children once per render: Kobalte's Root and Panel read the `children`
// getter once more than they render (BUGS #1602), and each read of a Solid children getter runs the
// child components again.
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import { Resizable, ResizableHandle, ResizablePanel } from "../src/solid/ui/resizable";

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  vi.unstubAllGlobals();
});

function mount(content: () => unknown): HTMLDivElement {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  const host = document.createElement("div");
  document.body.append(host);
  disposers.push(render(content as never, host), () => host.remove());
  flush();
  return host;
}

describe("Resizable children", () => {
  test("a child of the root and a child of a panel each run once and render once", () => {
    const runs = { root: 0, panel: 0 };
    function Counter(props: { readonly at: "root" | "panel" }) {
      runs[props.at] += 1;
      return <i class={props.at}>x</i>;
    }
    const host = mount(() => (
      <Resizable>
        <Counter at="root" />
        <ResizablePanel>
          <Counter at="panel" />
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel>
          <b>other</b>
        </ResizablePanel>
      </Resizable>
    ));
    expect([
      host.querySelectorAll("i.root").length,
      host.querySelectorAll("i.panel").length,
    ]).toEqual([1, 1]);
    expect(runs).toEqual({ root: 1, panel: 1 });
  });

  test("function children receive the panel's and the root's state", () => {
    const host = mount(() => (
      <Resizable>
        {(root: { readonly orientation: string }) => (
          <ResizablePanel panelId="first">
            {(panel: { readonly panelId: string }) => (
              <span class="state">{`${root.orientation}:${panel.panelId}`}</span>
            )}
          </ResizablePanel>
        )}
      </Resizable>
    ));
    expect(host.querySelector("span.state")?.textContent).toBe("horizontal:first");
  });
});

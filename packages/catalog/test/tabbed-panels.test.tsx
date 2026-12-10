// @vitest-environment jsdom
import { createSignal, flush, For } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { TabbedPanels, TabPanel } from "../src/solid/composite/tabbed-panels";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../src/solid/ui/tabs";
import { installCatalogDomShims, mount, tick } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
let restore: () => void;
beforeEach(() => {
  restore = installCatalogDomShims();
});
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  restore();
});
const settle = async (): Promise<void> => {
  flush();
  await tick();
  flush();
  await tick();
};

function tabs(host: HTMLElement): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
}

function select(tab: HTMLButtonElement): void {
  tab.click();
}

describe("TabbedPanels", () => {
  test("creates ordered triggers from duplicate labels and shows the selected content", async () => {
    const m = mount(() => (
      <TabbedPanels>
        <TabPanel label="Details">
          <p>First content</p>
        </TabPanel>
        <TabPanel label="Details">
          <p>Second content</p>
        </TabPanel>
      </TabbedPanels>
    ));
    mounted.push(m);
    await settle();
    const buttons = tabs(m.host);
    expect(buttons.map((button) => button.textContent)).toEqual(["Details", "Details"]);
    expect(buttons[0]!.getAttribute("aria-selected")).toBe("true");
    expect(m.host.textContent).toContain("First content");
    expect(m.host.textContent).not.toContain("Second content");
    buttons[0]!.focus();
    buttons[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    await settle();
    expect(document.activeElement).toBe(buttons[1]);
    buttons[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await settle();
    expect(document.activeElement).toBe(buttons[0]);
    select(buttons[1]!);
    await settle();
    expect(buttons[1]!.getAttribute("aria-selected")).toBe("true");
    expect(m.host.textContent).toContain("Second content");
    expect(m.host.textContent).not.toContain("First content");
    expect(m.host.querySelector('[role="tabpanel"]')?.id).toBe(
      buttons[1]!.getAttribute("aria-controls"),
    );
  });

  test("gives independent roots distinct tab and content identities", async () => {
    const m = mount(() => (
      <>
        <TabbedPanels>
          <TabPanel label="One">
            <p>First root</p>
          </TabPanel>
        </TabbedPanels>
        <TabbedPanels>
          <TabPanel label="One">
            <p>Second root</p>
          </TabPanel>
        </TabbedPanels>
      </>
    ));
    mounted.push(m);
    await settle();
    const buttons = tabs(m.host);
    expect(new Set(buttons.map((button) => button.id)).size).toBe(2);
    const panels = m.host.querySelectorAll('[role="tabpanel"]');
    expect(panels).toHaveLength(2);
    for (let index = 0; index < buttons.length; index++) {
      expect(buttons[index]!.getAttribute("aria-controls")).toBe(panels[index]!.id);
      expect(panels[index]!.getAttribute("aria-labelledby")).toBe(buttons[index]!.id);
    }
  });

  test("follows child order and labels, retains selection through moves and repairs removal", async () => {
    const first = { id: "first", label: "First", content: "First content" };
    const second = { id: "second", label: "Second", content: "Second content" };
    const [items, setItems] = createSignal([first, second]);
    const [label, setLabel] = createSignal("First");
    const m = mount(() => (
      <TabbedPanels>
        <For each={items()}>
          {(item) => (
            <TabPanel label={item === first ? label() : item.label}>
              <p>{item.content}</p>
            </TabPanel>
          )}
        </For>
      </TabbedPanels>
    ));
    mounted.push(m);
    await settle();
    select(tabs(m.host)[1]!);
    await settle();
    setItems([second, first]);
    setLabel("Renamed");
    await settle();
    expect(tabs(m.host).map((button) => button.textContent)).toEqual(["Second", "Renamed"]);
    expect(tabs(m.host)[0]!.getAttribute("aria-selected")).toBe("true");
    expect(m.host.textContent).toContain("Second content");
    setItems([first]);
    await settle();
    expect(tabs(m.host).map((button) => button.textContent)).toEqual(["Renamed"]);
    expect(tabs(m.host)[0]!.getAttribute("aria-selected")).toBe("true");
    expect(m.host.textContent).toContain("First content");
  });
});

describe("Tabs without a ResizeObserver", () => {
  test("renders its triggers and no pill instead of throwing", async () => {
    const shimmed = globalThis.ResizeObserver;
    // @ts-expect-error jsdom without the harness shim has no ResizeObserver.
    delete globalThis.ResizeObserver;
    try {
      const m = mount(() => (
        <Tabs defaultValue="plan">
          <TabsList aria-label="Mode">
            <TabsTrigger value="plan">Plan</TabsTrigger>
            <TabsTrigger value="ask">Ask</TabsTrigger>
          </TabsList>
          <TabsContent value="plan">Plan mode</TabsContent>
        </Tabs>
      ));
      mounted.push(m);
      await settle();
      expect(tabs(m.host).map((button) => button.textContent)).toEqual(["Plan", "Ask"]);
      expect(m.host.querySelector('[role="presentation"]')).toBeNull();
      expect(m.host.textContent).toContain("Plan mode");
    } finally {
      globalThis.ResizeObserver = shimmed;
    }
  });
});

describe("Tabs panel focus stop (Kobalte patch)", () => {
  test("a burst of content changes walks a shown panel once, and a hidden panel only once selected", async () => {
    // jsdom lays nothing out: a panel renders a box only while selected, as the catalog's CSS has it.
    const rects = Element.prototype.getClientRects;
    Element.prototype.getClientRects = function (this: Element) {
      const panel = this.closest('[role="tabpanel"]');
      return (panel === null || panel.hasAttribute("data-selected")
        ? [new DOMRect(0, 0, 1, 1)]
        : []) as unknown as DOMRectList;
    };
    const walked = new Map<string, number>();
    const createTreeWalker = document.createTreeWalker;
    document.createTreeWalker = function (this: Document, root: Node, ...rest: never[]) {
      const id = (root as Element).id;
      walked.set(id, (walked.get(id) ?? 0) + 1);
      return createTreeWalker.call(this, root, ...rest);
    } as typeof document.createTreeWalker;
    try {
      const [lines, setLines] = createSignal<string[]>([]);
      const [button, setButton] = createSignal(false);
      const m = mount(() => (
        <Tabs defaultValue="log">
          <TabsList aria-label="Panels">
            <TabsTrigger value="log">Log</TabsTrigger>
            <TabsTrigger value="other">Other</TabsTrigger>
          </TabsList>
          <TabsContent value="log" id="log">
            <For each={lines()}>{(line) => <p>{line}</p>}</For>
            {button() ? <button type="button">Stop</button> : null}
          </TabsContent>
          <TabsContent value="other" id="other" forceMount>
            <For each={lines()}>{(line) => <p>{line}</p>}</For>
            <button type="button">Open</button>
          </TabsContent>
        </Tabs>
      ));
      mounted.push(m);
      await settle();
      const log = m.host.querySelector<HTMLElement>("#log")!;
      // No tabbable content: the panel itself is the focus stop.
      expect(log.getAttribute("tabindex")).toBe("0");
      walked.clear();
      // Only the patch's burst timer is faked: the walk runs exactly 100 ms after the first change.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      // A streamed log: twenty changes, each observed on its own.
      for (let index = 0; index < 20; index++) {
        setLines((rows) => [...rows, `line ${String(index)}`]);
        flush();
        await Promise.resolve();
      }
      setButton(true);
      flush();
      await Promise.resolve();
      vi.advanceTimersByTime(99);
      expect(walked.get("log")).toBeUndefined();
      vi.advanceTimersByTime(1);
      vi.useRealTimers();
      expect(walked.get("log")).toBe(1);
      expect(walked.get("other")).toBeUndefined();
      await settle();
      // The walk found the button: the panel is no longer a focus stop of its own.
      expect(log.hasAttribute("tabindex")).toBe(false);
      // Hidden, nothing in it is visible: it is its own focus stop, as the walk would find.
      const other = m.host.querySelector<HTMLElement>("#other")!;
      expect(other.getAttribute("tabindex")).toBe("0");
      select(tabs(m.host)[1]!);
      await settle();
      expect(walked.get("other")).toBe(1);
      expect(other.hasAttribute("tabindex")).toBe(false);
      // Hidden again: a focus stop again, without a walk (keeping the shown value would leave it none).
      select(tabs(m.host)[0]!);
      await settle();
      expect(other.getAttribute("tabindex")).toBe("0");
      expect(walked.get("other")).toBe(1);
    } finally {
      vi.useRealTimers();
      Element.prototype.getClientRects = rects;
      document.createTreeWalker = createTreeWalker;
    }
  });
});

// @vitest-environment jsdom
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";

import { Statistic } from "../src/solid/composite/statistic";
import { mount, tick } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});
const settle = async () => {
  flush();
  await tick();
};

describe("Statistic", () => {
  test("renders a label, formatted value and optional description", async () => {
    const m = mount(() => <Statistic label="Revenue" value="$1,240.50" description="This month" />);
    mounted.push(m);
    await settle();
    const root = m.host.firstElementChild!;
    const label = root.querySelector("[id$='-label']")!;
    expect(label.textContent).toBe("Revenue");
    expect(root.getAttribute("aria-labelledby")).toBe(label.id);
    expect(root.querySelector("[id$='-description']")?.textContent).toBe("This month");
    expect(m.host.textContent).toContain("$1,240.50");
  });

  test("renders zero without a description and follows reactive values", async () => {
    const [value, setValue] = createSignal(0);
    const [description, setDescription] = createSignal<string | undefined>(undefined);
    const m = mount(() => (
      <Statistic label="Records" value={value()} description={description()} />
    ));
    mounted.push(m);
    await settle();
    expect(m.host.textContent).toBe("Records0");
    expect(m.host.querySelector("[id$='-description']")).toBeNull();
    setValue(12);
    setDescription("Matching records");
    await settle();
    expect(m.host.textContent).toBe("Records12Matching records");
    setDescription(undefined);
    await settle();
    expect(m.host.querySelector("[id$='-description']")).toBeNull();
  });

  test("is bare by default and draws a bordered card under card, the label never a heading", async () => {
    const [card, setCard] = createSignal(false);
    const m = mount(() => <Statistic label="Records" value={3} card={card()} />);
    mounted.push(m);
    await settle();
    expect(m.host.firstElementChild!.classList.contains("border")).toBe(false);
    setCard(true);
    await settle();
    expect(m.host.firstElementChild!.classList.contains("border")).toBe(true);
    expect(m.host.firstElementChild!.classList.contains("bg-card")).toBe(true);
    expect(m.host.querySelector("h1, h2, h3, h4")).toBeNull();
    expect(m.host.querySelector("[id$='-label']")?.textContent).toBe("Records");
    setCard(false);
    await settle();
    expect(m.host.querySelector("h3")).toBeNull();
  });

  test("shows no change without a delta or with a non-finite one", async () => {
    const [delta, setDelta] = createSignal<number | undefined>(undefined);
    const m = mount(() => <Statistic label="Records" value={3} delta={delta()} />);
    mounted.push(m);
    await settle();
    expect(m.host.querySelector("[data-direction]")).toBeNull();
    setDelta(Number.NaN);
    await settle();
    expect(m.host.querySelector("[data-direction]")).toBeNull();
  });

  test("delta sets the direction, the shown magnitude and the screen-reader text", async () => {
    const [delta, setDelta] = createSignal(0.124);
    const [format, setFormat] = createSignal<"percent" | "number">("percent");
    const m = mount(() => (
      <Statistic label="Revenue" value={3} delta={delta()} deltaFormat={format()} />
    ));
    mounted.push(m);
    await settle();
    const trend = () => m.host.querySelector("[data-direction]")!;
    const shown = () => trend().querySelector("[aria-hidden]")!.textContent;
    const spoken = () => trend().lastElementChild!.textContent;
    expect(trend().getAttribute("data-direction")).toBe("increase");
    expect(shown()).toBe("12.4%");
    expect(spoken()).toBe("increased by 12.4%");
    setDelta(-0.05);
    await settle();
    expect(trend().getAttribute("data-direction")).toBe("decrease");
    expect(shown()).toBe("5%");
    expect(spoken()).toBe("decreased by 5%");
    setDelta(0);
    await settle();
    expect(trend().getAttribute("data-direction")).toBe("noChange");
    expect(spoken()).toBe("unchanged");
    setDelta(-3.5);
    setFormat("number");
    await settle();
    expect(shown()).toBe("3.5");
    expect(spoken()).toBe("decreased by 3.5");
  });

  test("invert swaps which direction is the good color and keeps the real direction", async () => {
    const [invert, setInvert] = createSignal(false);
    const m = mount(() => <Statistic label="Churn" value="2%" delta={-0.1} invert={invert()} />);
    mounted.push(m);
    await settle();
    const trend = () => m.host.querySelector("[data-direction]")!;
    expect(trend().getAttribute("data-direction")).toBe("decrease");
    expect(trend().className).toContain("data-[direction=decrease]:text-error-foreground");
    setInvert(true);
    await settle();
    expect(trend().getAttribute("data-direction")).toBe("decrease");
    expect(trend().className).toContain("data-[direction=decrease]:text-success-foreground");
    expect(trend().className).toContain("data-[direction=increase]:text-error-foreground");
  });

  test("the arrow follows the real direction, also under invert", async () => {
    const [delta, setDelta] = createSignal(0.2);
    const [invert, setInvert] = createSignal(false);
    const m = mount(() => <Statistic label="Churn" value="2%" delta={delta()} invert={invert()} />);
    mounted.push(m);
    await settle();
    const arrow = () => m.host.querySelector("[data-direction] path")!.getAttribute("d");
    const up = arrow();
    setDelta(-0.2);
    await settle();
    const down = arrow();
    setDelta(0);
    await settle();
    const flat = arrow();
    expect(new Set([up, down, flat]).size).toBe(3);
    setInvert(true);
    setDelta(0.2);
    await settle();
    expect(arrow()).toBe(up);
    setDelta(-0.2);
    await settle();
    expect(arrow()).toBe(down);
  });

  test("a delta that rounds to zero at the shown precision reads as no change", async () => {
    const [delta, setDelta] = createSignal(0.0004);
    const [format, setFormat] = createSignal<"percent" | "number">("percent");
    const m = mount(() => (
      <Statistic label="Revenue" value={3} delta={delta()} deltaFormat={format()} />
    ));
    mounted.push(m);
    await settle();
    const trend = () => m.host.querySelector("[data-direction]")!;
    for (const tiny of [0.0004, -0.0004, 1e-16]) {
      setDelta(tiny);
      await settle();
      expect(trend().getAttribute("data-direction"), String(tiny)).toBe("noChange");
      expect(trend().lastElementChild!.textContent).toBe("unchanged");
    }
    setDelta(0.0006);
    await settle();
    expect(trend().getAttribute("data-direction")).toBe("increase");
    expect(trend().lastElementChild!.textContent).toBe("increased by 0.1%");
    setFormat("number");
    setDelta(-0.004);
    await settle();
    expect(trend().getAttribute("data-direction")).toBe("noChange");
    setDelta(-0.006);
    await settle();
    expect(trend().lastElementChild!.textContent).toBe("decreased by 0.01");
  });
});

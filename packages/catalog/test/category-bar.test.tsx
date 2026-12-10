// @vitest-environment jsdom
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";

import { CategoryBar } from "../src/solid/composite/category-bar";
import { categoryBarLayout } from "../src/solid/composite/category-bar-layout";
import { TAG_HUES } from "../src/tag-palette";
import { mount, tick } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

describe("categoryBarLayout", () => {
  test("shares are values over the total and hues follow position unless given", () => {
    const layout = categoryBarLayout([
      { label: "a", value: 1 },
      { label: "b", value: 1, color: "red" },
      { label: "c", value: 2 },
    ]);
    expect(layout.map((segment) => segment.share)).toEqual([0.25, 0.25, 0.5]);
    expect(layout.map((segment) => segment.hue)).toEqual(["blue", "red", "amber"]);
  });

  test("an unknown color falls back to the hue of the segment's position", () => {
    const layout = categoryBarLayout([
      { label: "a", value: 1 },
      { label: "b", value: 1, color: "magenta" as never },
    ]);
    expect(layout[1]!.hue).toBe("green");
  });

  test("hues wrap past the palette and a zero segment keeps its position", () => {
    const segments = TAG_HUES.map((_, i) => ({ label: String(i), value: i === 1 ? 0 : 1 })).concat({
      label: "wrap",
      value: 1,
    });
    const layout = categoryBarLayout(segments);
    expect(layout[1]).toMatchObject({ hue: TAG_HUES[1], share: 0 });
    expect(layout[TAG_HUES.length]!.hue).toBe(TAG_HUES[0]);
  });

  test("a zero total, negative or non-finite values give zero shares and no NaN", () => {
    expect(
      categoryBarLayout([
        { label: "a", value: 0 },
        { label: "b", value: 0 },
      ]).map((segment) => segment.share),
    ).toEqual([0, 0]);
    expect(categoryBarLayout([]).length).toBe(0);
    const odd = categoryBarLayout([
      { label: "a", value: -5 },
      { label: "b", value: Number.NaN },
      { label: "c", value: Number.POSITIVE_INFINITY },
      { label: "d", value: 4 },
    ]);
    expect(odd.map((segment) => segment.share)).toEqual([0, 0, 0, 1]);
  });
});

describe("CategoryBar", () => {
  test("sizes segments by value and lists labels with percentages", async () => {
    const [segments, setSegments] = createSignal([
      { label: "Open", value: 1 },
      { label: "Closed", value: 3, color: "green" as const },
    ]);
    const m = mount(() => <CategoryBar segments={segments()} />);
    mounted.push(m);
    flush();
    await tick();
    const track = () => m.host.querySelector<HTMLElement>("[aria-hidden='true']")!;
    const bar = () => [...track().querySelectorAll<HTMLElement>(":scope > div")];
    const before = bar();
    expect(bar().map((segment) => segment.style.flexGrow)).toEqual(["0.25", "0.75"]);
    expect(track().classList.contains("bg-muted")).toBe(false);
    expect(bar()[0]!.className).toContain("bg-tag-blue-foreground");
    expect(bar()[1]!.className).toContain("bg-tag-green-foreground");
    expect([...m.host.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Open: 25%",
      "Closed: 75%",
    ]);
    setSegments([
      { label: "Open", value: 0 },
      { label: "Closed", value: 0 },
    ]);
    flush();
    await tick();
    // The same elements take the new shares, so the widths ease; zero segments leave the bar.
    expect(bar()).toEqual(before);
    expect(bar().map((segment) => segment.style.flexGrow)).toEqual(["0", "0"]);
    expect(bar().every((segment) => segment.classList.contains("hidden"))).toBe(true);
    expect(track().classList.contains("bg-muted")).toBe(true);
    expect([...m.host.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Open: 0%",
      "Closed: 0%",
    ]);
  });
});

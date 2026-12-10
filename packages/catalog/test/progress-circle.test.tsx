// @vitest-environment jsdom
// ProgressCircle: clamped progressbar semantics, preset geometry, and the arc's dash pattern in
// path units with its round-cap correction.
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";

import { ProgressCircle } from "../src/solid/ui/progress-circle";
import { mount } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

function render(value: () => number | undefined, extra: { showAnimation?: boolean } = {}) {
  const view = mount(() => (
    <ProgressCircle value={value()} aria-label="Upload" {...extra}>
      <span>label</span>
    </ProgressCircle>
  ));
  mounted.push(view);
  flush();
  const root = view.host.firstElementChild as HTMLElement;
  const [track, arc] = root.querySelectorAll("circle");
  return { root, svg: root.querySelector("svg")!, track: track!, arc: arc! };
}

describe("ProgressCircle", () => {
  test("is a 0-100 progressbar that clamps its value and reads a missing or NaN one as 0", () => {
    const [value, setValue] = createSignal<number | undefined>(150);
    const { root } = render(value);
    expect(root.getAttribute("role")).toBe("progressbar");
    expect(root.getAttribute("aria-valuemin")).toBe("0");
    expect(root.getAttribute("aria-valuemax")).toBe("100");
    expect(root.getAttribute("aria-valuenow")).toBe("100");
    for (const [given, shown] of [
      [-5, "0"],
      [Number.NaN, "0"],
      [undefined, "0"],
      [37.5, "37.5"],
    ] as const) {
      setValue(given);
      flush();
      expect(root.getAttribute("aria-valuenow")).toBe(shown);
    }
  });

  test("the md preset draws a 64 px box with a 6 px stroke centred 3 px inside its edge", () => {
    const { svg, track, arc } = render(() => 40);
    expect(svg.getAttribute("viewBox")).toBe("0 0 64 64");
    for (const circle of [track, arc]) {
      expect(circle.getAttribute("r")).toBe("29");
      expect(circle.getAttribute("cx")).toBe("32");
      expect(circle.getAttribute("stroke-width")).toBe("6");
      expect(circle.getAttribute("pathLength")).toBe("100");
    }
    expect(track.getAttribute("class")).toBe("stroke-input");
    expect(track.hasAttribute("stroke-dasharray")).toBe(false);
  });

  test("an arc of at least one stroke is shortened by a stroke and starts half a stroke late", () => {
    const [value, setValue] = createSignal(40);
    const { arc } = render(value);
    const cap = (6 / (2 * Math.PI * 29)) * 100;
    const [dash, gap] = arc.getAttribute("stroke-dasharray")!.split(" ").map(Number);
    expect(dash).toBeCloseTo(40 - cap, 6);
    expect(gap).toBeCloseTo(60 + cap, 6);
    expect(Number(arc.getAttribute("stroke-dashoffset"))).toBeCloseTo(-cap / 2, 6);
    expect(arc.getAttribute("stroke-linecap")).toBe("round");
    // A shorter arc keeps flat ends and its own length; the element is updated, not replaced, so
    // the dash transition can run.
    setValue(1);
    flush();
    expect(arc.isConnected).toBe(true);
    expect(arc.getAttribute("stroke-dasharray")).toBe("1 99");
    expect(arc.getAttribute("stroke-dashoffset")).toBe("0");
    expect(arc.getAttribute("stroke-linecap")).toBe("butt");
  });

  test("the arc eases between values unless showAnimation is false", () => {
    expect(render(() => 10).arc.getAttribute("class")).toContain("duration-160");
    expect(render(() => 10, { showAnimation: false }).arc.getAttribute("class")).toBe(
      "stroke-primary",
    );
  });
});

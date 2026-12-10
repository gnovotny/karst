// The tab hill's shape (dock design R25): a slide starts and ends on the resting hills, morphs in
// between toward the tab it goes to, and every frame has the same command list.
import { describe, expect, test } from "vitest";

import {
  cubicBezier,
  hillPath,
  restingHill,
  slidingHill,
  type Hill,
} from "../src/panel/tab-hill-shape";

const BASE = 36;
const FROM = restingHill(4, 48, BASE);
const TO = restingHill(160, 48, BASE);

/** The command letters and number count: what must not change between frames. */
const commands = (d: string): string => d.replace(/-?\d+(?:\.\d+)?/gu, "n");

/** The curve is solved by bisection, so a slide's ends match to a thousandth of a pixel. */
const expectHill = (hill: Hill, want: Hill): void => {
  for (const key of ["centre", "width", "height", "lean"] as const) {
    expect(hill[key]).toBeCloseTo(want[key], 3);
  }
};

describe("tab hill", () => {
  test("a resting hill is centred on its tab, a little wider, nearly the bar's height", () => {
    expect(FROM).toEqual({ centre: 28, width: 48 * 1.15, height: 33, lean: 0 });
  });

  test("a slide starts on the hill it leaves and ends on the resting hill it goes to", () => {
    expectHill(slidingHill(FROM, TO, 0), FROM);
    expectHill(slidingHill(FROM, TO, 1), TO);
  });

  test("in flight the hill spreads, sinks and leans toward where it goes", () => {
    const right = slidingHill(FROM, TO, 0.2);
    expect(right.width).toBeGreaterThan(FROM.width);
    expect(right.height).toBeLessThan(FROM.height);
    expect(right.lean).toBeGreaterThan(0);
    expect(slidingHill(TO, FROM, 0.2).lean).toBeLessThan(0);
  });

  test("every frame of a slide has the same commands, standing on the base", () => {
    const frames: Hill[] = [0, 0.1, 0.25, 0.5, 0.75, 1].map((t) => slidingHill(FROM, TO, t));
    const shapes = new Set(frames.map((hill) => commands(hillPath(hill, BASE))));
    expect([...shapes]).toEqual(["Mn,n Cn,n n,n n,n Cn,n n,n n,n Z"]);
    expect(hillPath(FROM, BASE)).toBe(
      "M0.40,36.00 C14.75,36.00 11.44,3.00 28.00,3.00 C44.56,3.00 41.25,36.00 55.60,36.00 Z",
    );
  });

  test("the cubic-bezier timing function runs from 0 to 1 and matches its linear case", () => {
    const linear = cubicBezier(0, 0, 1, 1);
    expect(linear(0)).toBeCloseTo(0, 5);
    expect(linear(0.3)).toBeCloseTo(0.3, 5);
    expect(linear(1)).toBeCloseTo(1, 5);
  });
});

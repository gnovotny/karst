// The breathing clock: a rate change eases the speed without jumping the wave's phase.
import { describe, expect, it } from "vitest";

import {
  advanceBreath,
  BREATH_SECONDS,
  BUSY_RATE,
  createMarkClock,
  RATE_EASE_MS,
  retargetBreath,
  type MarkClock,
} from "../src/karst-mark/karst-mark.js";

/** The phase distance from `a` to `b`, across the cycle's wrap. */
const turnGap = (a: number, b: number): number => {
  const gap = Math.abs(a - b) % 1;
  return Math.min(gap, 1 - gap);
};
/** `clock` advanced through `times` in order, as frames do. */
const frames = (clock: MarkClock, times: readonly number[]): MarkClock =>
  times.reduce(advanceBreath, clock);

describe("breathing clock", () => {
  it("advances at the resting pace, one cycle per BREATH_SECONDS", () => {
    const clock = createMarkClock(0);
    expect(turnGap(advanceBreath(clock, BREATH_SECONDS * 250).turn, 0.25)).toBeLessThan(1e-12);
    expect(createMarkClock(0, true).rate).toBe(BUSY_RATE);
  });

  it("keeps the phase continuous across a rate change and eases the rate to its target", () => {
    const resting = advanceBreath(createMarkClock(0), 3000);
    const busy = retargetBreath(resting, 3000, true);
    // The change itself moves neither the phase nor the rate.
    expect(busy.turn).toBe(resting.turn);
    expect(busy.rate).toBe(1);
    // A frame later the phase has moved by about one frame at the old rate, not jumped.
    const next = advanceBreath(busy, 3016);
    expect(turnGap(next.turn, busy.turn)).toBeCloseTo(16 / (BREATH_SECONDS * 1000), 4);
    expect(next.rate).toBeGreaterThan(1);
    expect(next.rate).toBeLessThan(1.05);
    // The rate rises monotonically and settles at the busy rate.
    const later = advanceBreath(busy, 3000 + RATE_EASE_MS);
    expect(later.rate).toBeGreaterThan(next.rate);
    expect(advanceBreath(busy, 3000 + 10 * RATE_EASE_MS).rate).toBeCloseTo(BUSY_RATE, 3);
    // Back to rest: the rate falls from where it was, again without a phase jump.
    const calm = retargetBreath(later, 3000 + RATE_EASE_MS, false);
    expect(calm.turn).toBe(later.turn);
    expect(calm.rate).toBe(later.rate);
    expect(advanceBreath(calm, 3000 + 12 * RATE_EASE_MS).rate).toBeCloseTo(1, 3);
  });

  it("gives the same phase however the interval is split into frames", () => {
    const busy = retargetBreath(createMarkClock(0), 0, true);
    const whole = advanceBreath(busy, 2500);
    const split = frames(busy, [16, 33, 50, 400, 401, 1200, 2500]);
    expect(turnGap(split.turn, whole.turn)).toBeLessThan(1e-9);
    expect(split.rate).toBeCloseTo(whole.rate, 9);
  });

  it("ignores a time before the clock's", () => {
    const clock = advanceBreath(createMarkClock(0), 1000);
    expect(advanceBreath(clock, 990)).toBe(clock);
  });
});

// @vitest-environment jsdom
// The dictation waveform's scroll: each new level glides the dots one pitch left over one driver
// step; the first level, a late one and reduced motion step instead.
import { afterEach, describe, expect, test, vi } from "vitest";

import { createWaveformScroll } from "../src/dictation-controls";
import { WAVEFORM_STEP_MS } from "../src/voice-levels";

/** A track of three dots 6 px apart, with `animate` recorded and reduced motion set by `reduce`. */
function track(reduce: boolean) {
  const element = document.createElement("span");
  for (const left of [0, 6, 12]) {
    const dot = document.createElement("span");
    Object.defineProperty(dot, "offsetLeft", { value: left });
    element.append(dot);
  }
  const glides: { readonly cancel: ReturnType<typeof vi.fn> }[] = [];
  const animate = vi.fn(() => {
    const glide = { cancel: vi.fn() };
    glides.push(glide);
    return glide as unknown as Animation;
  });
  Object.assign(element, { animate });
  // jsdom has no `matchMedia`.
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: reduce }) as MediaQueryList,
  });
  return { element, animate, glides };
}

describe("createWaveformScroll", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  test("glides one pitch over one step from the second level on", () => {
    const { element, animate } = track(false);
    const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
    const scroll = createWaveformScroll(element);
    scroll();
    expect(animate).not.toHaveBeenCalled();
    clock.mockReturnValue(1_000 + WAVEFORM_STEP_MS);
    scroll();
    // A bare duration keeps the default linear timing.
    expect(animate).toHaveBeenCalledWith(
      { transform: ["translateX(6px)", "none"] },
      WAVEFORM_STEP_MS,
    );
  });

  test("a level more than two steps late cancels the glide and steps", () => {
    const { element, animate, glides } = track(false);
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const scroll = createWaveformScroll(element);
    scroll();
    clock.mockReturnValue(WAVEFORM_STEP_MS);
    scroll();
    clock.mockReturnValue(WAVEFORM_STEP_MS * 4);
    scroll();
    expect(animate).toHaveBeenCalledTimes(1);
    expect(glides[0]!.cancel).toHaveBeenCalledTimes(1);
  });

  test("reduced motion steps", () => {
    const { element, animate } = track(true);
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const scroll = createWaveformScroll(element);
    scroll();
    clock.mockReturnValue(WAVEFORM_STEP_MS);
    scroll();
    expect(animate).not.toHaveBeenCalled();
  });
});

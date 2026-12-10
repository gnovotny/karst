// @vitest-environment jsdom
// ShimmerText: a trailing ellipsis becomes dots, assistive technology reads the text once, and the
// light paints the text itself, so no copy of it can move off the letters.
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";

import { ShimmerText } from "../src/solid/ui/shimmer-text";

const disposers: (() => void)[] = [];
afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
});

/** The text a person reads: `aria-hidden` subtrees removed. */
function spoken(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll("[aria-hidden='true']")) hidden.remove();
  return copy.textContent ?? "";
}

describe("ShimmerText", () => {
  test("a trailing ellipsis becomes three dots that brighten in turn, outside the light", () => {
    const [text, setText] = createSignal("Starting…");
    const host = document.createElement("div");
    disposers.push(render(() => <ShimmerText class="truncate">{text()}</ShimmerText>, host));
    flush();
    const label = host.querySelector("[data-shine]")!;
    expect(label.classList).toContain("truncate");
    // The light is the theme's `shimmer` utility on the text alone.
    const lit = label.querySelector(".shimmer")!;
    expect(lit.textContent).toBe("Starting");
    expect(spoken(label)).toBe("Starting…");
    expect(label.textContent).toBe("Starting...…");
    const dots = label.querySelectorAll(".motion-safe\\:animate-shimmer-dot");
    expect(dots).toHaveLength(3);
    // In turn, 200 ms apart: inline, so the animation shorthand of the class cannot reset them.
    expect([...dots].map((dot) => (dot as HTMLElement).style.animationDelay)).toEqual([
      "",
      "200ms",
      "400ms",
    ]);
    // Outside the lit text: Chrome paints its gradient through every descendant glyph, so dots
    // inside it would never fade.
    for (const dot of dots) expect(lit.contains(dot)).toBe(false);

    setText("Reconnecting...");
    flush();
    expect(spoken(label)).toBe("Reconnecting…");

    setText("Thinking");
    flush();
    expect(label.querySelectorAll(".motion-safe\\:animate-shimmer-dot")).toHaveLength(0);
    expect(spoken(label)).toBe("Thinking");
    expect(label.querySelector(".shimmer")!.textContent).toBe("Thinking");
  });

  test("turned off, the light finishes its pass before it stops; mounted off, it never shows", () => {
    const [active, setActive] = createSignal(true);
    const host = document.createElement("div");
    disposers.push(
      render(
        () => (
          <>
            <ShimmerText active={active()}>Loading</ShimmerText>
            <ShimmerText active={false}>Checked</ShimmerText>
          </>
        ),
        host,
      ),
    );
    flush();
    const [live, done] = [...host.querySelectorAll("[data-shine]")].map(
      (label) => label.firstElementChild!,
    );
    const lit = (text: Element) => text.classList.contains("shimmer");
    const passEnds = () => live!.dispatchEvent(new Event("animationiteration"));
    expect(lit(live!)).toBe(true);
    expect(lit(done!)).toBe(false);

    // A pass that ends while active starts the next one.
    passEnds();
    flush();
    expect(lit(live!)).toBe(true);

    // Off mid-pass: the light stays until the pass ends, where it leaves the text unchanged.
    setActive(false);
    flush();
    expect(lit(live!)).toBe(true);
    passEnds();
    flush();
    expect(lit(live!)).toBe(false);

    setActive(true);
    flush();
    expect(lit(live!)).toBe(true);
  });
});

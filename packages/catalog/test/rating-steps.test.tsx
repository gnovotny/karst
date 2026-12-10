// @vitest-environment jsdom
import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { Rating } from "../src/solid/ui/rating";
import { Steps } from "../src/solid/ui/steps";
import { installCatalogDomShims, mount, tick } from "./solid-harness";

let restoreDom: (() => void) | undefined;
const mounted: Array<{ dispose(): void }> = [];
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
});
async function render(fn: () => JSX.Element) {
  const view = mount(fn);
  mounted.push(view);
  flush();
  await tick();
  flush();
  return view.host;
}

describe("Rating", () => {
  test("shows the value rounded to a half star out of max, read-only", async () => {
    const host = await render(() => <Rating value={4.3} />);
    const group = host.querySelector<HTMLElement>('[role="radiogroup"]')!;
    expect(group.getAttribute("aria-label")).toBe("4.5 out of 5");
    expect(group.getAttribute("aria-readonly")).toBe("true");
    const stars = [...host.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(stars).toHaveLength(5);
    expect(stars.map((star) => star.hasAttribute("data-highlighted"))).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(stars.map((star) => star.hasAttribute("data-half"))).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
    stars[0]!.click();
    flush();
    expect(group.getAttribute("aria-label")).toBe("4.5 out of 5");
    expect(stars[0]!.getAttribute("aria-checked")).toBe("false");
  });

  test("max sets the star count and aria-label overrides the default name", async () => {
    const host = await render(() => <Rating value={7} max={10} aria-label="Quality" />);
    expect(host.querySelectorAll('[role="radio"]')).toHaveLength(10);
    expect(host.querySelector('[role="radiogroup"]')!.getAttribute("aria-label")).toBe("Quality");
    expect(host.querySelector('[aria-checked="true"]')).toBe(
      host.querySelectorAll('[role="radio"]')[6],
    );
  });

  test("a non-finite value shows no stars", async () => {
    const host = await render(() => <Rating value={Number.NaN} />);
    expect(host.querySelector('[role="radiogroup"]')!.getAttribute("aria-label")).toBe(
      "0 out of 5",
    );
    expect(host.querySelector("[data-highlighted]")).toBeNull();
  });

  test("values outside 0..max are clamped", async () => {
    const host = await render(() => (
      <>
        <Rating value={-2} />
        <Rating value={9} />
      </>
    ));
    const labels = [...host.querySelectorAll('[role="radiogroup"]')].map((group) =>
      group.getAttribute("aria-label"),
    );
    expect(labels).toEqual(["0 out of 5", "5 out of 5"]);
  });
});

describe("Steps", () => {
  const steps = [
    { title: "Plan", content: "Decide" },
    { title: "Build" },
    { title: "Ship", content: "Release" },
  ];
  const items = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>("ol > li")];

  test("current marks earlier steps completed, the index active and later steps upcoming", async () => {
    const host = await render(() => <Steps steps={steps} current={1} />);
    expect(host.querySelector("ol")!.getAttribute("role")).toBe("list");
    expect(host.querySelector("ol")!.hasAttribute("aria-orientation")).toBe(false);
    expect(
      items(host).map((item) =>
        ["data-complete", "data-current", "data-incomplete"].filter((name) =>
          item.hasAttribute(name),
        ),
      ),
    ).toEqual([["data-complete"], ["data-current"], ["data-incomplete"]]);
    expect(items(host).map((item) => item.getAttribute("aria-current"))).toEqual([
      null,
      "step",
      null,
    ]);
    expect(items(host).map((item) => item.textContent)).toEqual([
      "1Plan (completed)Decide",
      "2Build (current)",
      "3Ship (upcoming)Release",
    ]);
  });

  test("keys typed inside step content are not cancelled by the list", async () => {
    const host = await render(() => (
      <Steps
        steps={[
          {
            title: "A",
            content: (
              <>
                <button id="b1">b1</button>
                <input id="i1" />
              </>
            ),
          },
          { title: "B", content: <button>b2</button> },
        ]}
        current={0}
      />
    ));
    const field = host.querySelector<HTMLElement>("#i1")!;
    for (const key of ["Tab", "ArrowLeft", "ArrowRight", "Home", "End", "Escape"]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      field.dispatchEvent(event);
      expect(event.defaultPrevented, key).toBe(false);
    }
  });

  test("a current at or past the count completes every step", async () => {
    const host = await render(() => <Steps steps={steps} current={3} />);
    expect(items(host).every((item) => item.hasAttribute("data-complete"))).toBe(true);
    expect(host.querySelector("[aria-current]")).toBeNull();
  });

  test("without current it is a static guide that renders all content and no state text", async () => {
    const host = await render(() => <Steps steps={steps} orientation="vertical" />);
    expect(host.querySelector("[aria-current]")).toBeNull();
    expect(items(host).map((item) => item.textContent)).toEqual([
      "1PlanDecide",
      "2Build",
      "3ShipRelease",
    ]);
  });
});

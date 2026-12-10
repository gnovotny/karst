// @vitest-environment jsdom
import { flush } from "solid-js";
import { afterEach, expect, test } from "vitest";

import { EmptyState } from "../src/solid/composite/empty-state";
import { ErrorState } from "../src/solid/composite/error-state";
import { LoadingState } from "../src/solid/composite/loading-state";
import { Skeleton } from "../src/solid/ui/skeleton";
import { mount, tick } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

test("EmptyState shows its title, an optional description and an optional action", async () => {
  const m = mount(() => (
    <>
      <EmptyState title="No tasks yet." />
      <EmptyState
        title="No matches."
        description="Nothing matches the search."
        action={<button type="button">Clear filters</button>}
      />
    </>
  ));
  mounted.push(m);
  flush();
  await tick();
  const [bare, full] = [...m.host.querySelectorAll('[data-slot="empty-state"]')];
  expect(bare!.textContent).toBe("No tasks yet.");
  expect(bare!.querySelectorAll("p")).toHaveLength(1);
  expect(full!.textContent).toBe("No matches.Nothing matches the search.Clear filters");
  expect(full!.querySelector("button")?.textContent).toBe("Clear filters");
});

test("ErrorState shows a server function's answer or an unreached server under its title, and nothing else", async () => {
  const answer = Object.assign(new Error("A due date is required for tasks."), {
    code: "KST_UNCAUGHT_THROW",
    fault: "user",
  });
  const lost = Object.assign(
    new Error("KST_SERVER_OPERATION_OUTCOME_UNKNOWN: server-operation transport failed"),
    { code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN", fault: "system" },
  );
  const m = mount(() => (
    <>
      <ErrorState error={answer} />
      <ErrorState error={lost} />
      <ErrorState error={new TypeError("Cannot read properties of undefined (reading 'title')")} />
    </>
  ));
  mounted.push(m);
  flush();
  await tick();
  const states = [...m.host.querySelectorAll<HTMLElement>('[data-slot="error-state"]')];
  expect(states.map((state) => state.getAttribute("role"))).toEqual(["alert", "alert", "alert"]);
  expect(states.map((state) => state.textContent)).toEqual([
    "Something went wrong.A due date is required for tasks.",
    "Something went wrong.Could not reach the server.",
    "Something went wrong.",
  ]);
  // A danger icon, and no Try again without onRetry.
  for (const state of states) {
    expect(state.querySelector("svg")?.getAttribute("class")).toContain("text-destructive");
    expect(state.querySelector("button")).toBeNull();
  }
});

test("ErrorState's Try again calls onRetry", async () => {
  let retries = 0;
  const m = mount(() => <ErrorState error={undefined} onRetry={() => (retries += 1)} />);
  mounted.push(m);
  flush();
  await tick();
  const button = m.host.querySelector("button")!;
  expect(button.textContent).toBe("Try again");
  button.click();
  button.click();
  expect(retries).toBe(2);
});

test("LoadingState is a busy status region named by its label, shaped like its content", async () => {
  const m = mount(() => (
    <>
      <LoadingState shape="rows" />
      <LoadingState shape="cards" label="Loading invoices..." />
      <LoadingState shape="stat" />
      <LoadingState shape="detail" />
    </>
  ));
  mounted.push(m);
  flush();
  await tick();
  const regions = [...m.host.querySelectorAll<HTMLElement>('[role="status"]')];
  expect(regions.map((region) => region.dataset.shape)).toEqual([
    "rows",
    "cards",
    "stat",
    "detail",
  ]);
  for (const region of regions) {
    expect(region.getAttribute("aria-busy")).toBe("true");
    // The 360 ms grace and fade are one animation class (theme.css `--animate-loading-in`).
    expect(region.classList.contains("animate-loading-in")).toBe(true);
  }
  expect(regions.map((region) => region.textContent)).toEqual([
    "Loading...",
    "Loading invoices...",
    "Loading...",
    "Loading...",
  ]);
  // Five skeleton rows, six skeleton cards, one stat card, four detail rows.
  expect(regions.map((region) => region.lastElementChild!.children.length)).toEqual([5, 6, 2, 4]);
});

test("a skeleton takes its size from its classes, and an explicit width or height still applies", async () => {
  const m = mount(() => (
    <>
      <LoadingState shape="stat" />
      <Skeleton class="h-4" style={{ "--skeleton-width": "60%" }} />
      <Skeleton width={192} height={32} />
      <Skeleton id="string-style" style="--skeleton-width: 40%" />
    </>
  ));
  mounted.push(m);
  flush();
  await tick();
  // Kobalte's inline width 100% and height auto would beat `h-4 w-24`.
  const bar = m.host.querySelector<HTMLElement>('[data-shape="stat"] .h-4')!;
  expect(bar.style.height).toBe("");
  expect(bar.style.width).toBe("");
  expect(bar.hasAttribute("data-animate")).toBe(true);
  // The caller's style object still applies.
  const text = m.host.querySelector<HTMLElement>("#string-style")!;
  const sized = text.previousElementSibling as HTMLElement;
  const styled = sized.previousElementSibling as HTMLElement;
  expect(styled.style.getPropertyValue("--skeleton-width")).toBe("60%");
  expect(styled.style.height).toBe("");
  expect([sized.style.width, sized.style.height]).toEqual(["192px", "32px"]);
  // A style string passes through.
  expect(text.style.getPropertyValue("--skeleton-width")).toBe("40%");
});

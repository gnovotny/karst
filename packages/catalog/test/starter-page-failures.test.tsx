// @vitest-environment jsdom
/**
 * A starter's entry renders a native `Errored` inside the Router's render prop: a page whose read
 * fails shows `ErrorState` in the page's place, inside any layout around the render prop's body, so
 * the layout's nav stays; a later navigation renders the next page. The empty starter's router
 * module and the ui-demo starter's pages stand in for the app's pages.
 */
import type { JSX } from "@solidjs/web";
import { createRouter, memoryHistory } from "@solidjs/router";
import { createMemo, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

/** A page whose read rejects as a request that got no answer does inside Karst. */
function FailingPage() {
  const value = createMemo(async (): Promise<string> => {
    throw Object.assign(
      new Error("KST_SERVER_OPERATION_OUTCOME_UNKNOWN: The request got no answer."),
      { code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN" },
    );
  });
  return <main>{value()}</main>;
}
const pages = vi.hoisted(() => ({
  history: undefined as { set: (to: { value: string }) => void } | undefined,
}));

vi.mock("../starters/empty/src/router", async () => {
  const history = memoryHistory();
  pages.history = history;
  return {
    Router: createRouter({
      history,
      routes: [
        { path: "/", component: () => <FailingPage /> },
        { path: "/next", component: () => <main>Next page</main> },
      ],
    }),
  };
});
vi.mock("../starters/ui-demo/src/mail/index", () => ({ Mail: () => <FailingPage /> }));
vi.mock("../starters/ui-demo/src/dashboard/index", () => ({
  Dashboard: () => <main>Dashboard page</main>,
}));
vi.mock("../starters/ui-demo/src/cards/index", () => ({ Cards: () => <main>Cards</main> }));
vi.mock("../starters/ui-demo/src/tasks/index", () => ({ Tasks: () => <main>Tasks</main> }));
vi.mock("../starters/ui-demo/src/authentication/index", () => ({
  Authentication: () => <main>Authentication</main>,
}));

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

async function render(App: () => JSX.Element): Promise<HTMLElement> {
  const shown = mount(() => <App />);
  mounted.push(shown);
  for (let i = 0; i < 3; i += 1) {
    flush();
    await tick();
  }
  return shown.host;
}

/**
 * A starter's entry. The specifier is no literal: the test program would otherwise type-check the
 * starter, whose `app.css` and `virtual:file-routes` only its own program declares.
 */
const entry = async (starter: string): Promise<() => JSX.Element> =>
  ((await import(`../starters/${starter}/src/app.tsx`)) as { default: () => JSX.Element }).default;

const failed = (host: HTMLElement) => host.querySelector('[data-slot="error-state"]');

test("the empty starter shows a failed page's ErrorState in its place, and a later navigation renders", async () => {
  const App = await entry("empty");
  const host = await render(App);
  await waitUntil(() => failed(host) !== null);
  expect(failed(host)!.textContent).toBe(
    "Something went wrong.Could not reach the server.Try again",
  );
  expect(host.textContent).not.toContain("KST_");
  pages.history!.set({ value: "/next" });
  await waitUntil(() => host.textContent!.includes("Next page"));
  expect(failed(host)).toBeNull();
});

test("the ui-demo starter keeps its nav around a failed page's ErrorState, and a later navigation renders", async () => {
  window.history.replaceState(null, "", "/");
  const App = await entry("ui-demo");
  const host = await render(App);
  await waitUntil(() => failed(host) !== null);
  const links = () => [...host.querySelectorAll("a")].map((link) => link.textContent?.trim());
  expect(links()).toEqual(["UI Demo", "Mail", "Dashboard", "Cards", "Tasks", "Authentication"]);
  // The failure sits in the layout's content frame, beside (not around) its nav.
  const frame = failed(host)!.closest(".overflow-hidden.rounded-\\[0\\.5rem\\]");
  expect(frame).not.toBeNull();
  expect(frame!.querySelector("a")).toBeNull();
  [...host.querySelectorAll("a")].find((link) => link.textContent === "Dashboard")!.click();
  await waitUntil(() => host.textContent!.includes("Dashboard page"));
  expect(failed(host)).toBeNull();
  expect(links()).toContain("Mail");
});

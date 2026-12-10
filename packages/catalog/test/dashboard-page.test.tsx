// @vitest-environment jsdom
/**
 * DashboardPage renders its heading, one count card per entry of `counts` in order, each counting
 * the records its `where` matches through one live query and linking to its `href` when it has one, and the chart and list sections under
 * their headings; without counts it reads no count, and an unfilled chart or list leaves its section
 * empty. `hole`, `instanceKey` and `karst/db` stand in for the fill and the server.
 */
import type { JSX } from "@solidjs/web";
import { createRouter, memoryHistory, query } from "@solidjs/router";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { withLiveRefresh } from "karst/reactive-data";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const holes = vi.hoisted(() => ({ values: {} as Record<string, unknown>, keys: 0 }));
vi.mock("karst/templates", () => ({
  hole: (name: string) => holes.values[name],
  instanceKey: () => `Dashboard i:${holes.keys++};`,
  optionalMember: (enabled: boolean | undefined, value: unknown) => (enabled ? value : undefined),
}));
const db = vi.hoisted(() => ({
  counts: [] as { collection: unknown; where: unknown }[],
  byStatus: { open: 2, resolved: 1 } as Record<string, number>,
}));
vi.mock("karst/db", () => ({
  count: async (options: { collection: unknown; where: { status?: { equals: string } } }) => {
    db.counts.push(options);
    const status = options.where.status?.equals;
    return status === undefined
      ? Object.values(db.byStatus).reduce((sum, n) => sum + n, 0)
      : (db.byStatus[status] ?? 0);
  },
}));

const { DashboardPage } = await import("../src/templates/dashboard-page");

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  query.clear();
  db.counts = [];
});

const driver = { subscribe: () => () => {} };

async function render(view: () => JSX.Element): Promise<HTMLElement> {
  const Router = createRouter({
    history: memoryHistory(),
    routes: [
      {
        path: "/",
        component: () =>
          withLiveRefresh.Context({
            value: { revision: 1, refresh: driver },
            get children() {
              return view();
            },
          }),
      },
    ],
  });
  const shown = mount(() => <Router />);
  mounted.push(shown);
  for (let i = 0; i < 3; i += 1) {
    flush();
    await tick();
  }
  return shown.host;
}

const texts = (host: HTMLElement, selector: string) =>
  [...host.querySelectorAll(selector)].map((element) => element.textContent?.trim());

test("each card counts the records its where matches, in order, under the page heading", async () => {
  holes.values = {
    collection: "tickets",
    title: "Support dashboard",
    counts: [
      { label: "Open", where: { status: { equals: "open" } }, href: "/tickets?status=open" },
      { label: "Resolved", where: { status: { equals: "resolved" } }, description: "Closed out" },
      { label: "All tickets" },
    ],
    chartField: "priority",
    chart: <div data-testid="chart">chart</div>,
    listTitle: "Latest tickets",
    list: <div data-testid="list">list</div>,
    actions: [<button type="button">New</button>],
  };
  const host = await render(() => <DashboardPage />);
  await waitUntil(() => host.textContent!.includes("All tickets3"));
  expect(texts(host, "h1")).toEqual(["Support dashboard"]);
  expect(host.querySelector("header button")?.textContent).toBe("New");
  const cards = host.querySelector("main > section")!;
  expect([...cards.children].map((card) => card.textContent)).toEqual([
    "Open2",
    "Resolved1Closed out",
    "All tickets3",
  ]);
  // A card with an href is a link to it; the others are plain.
  expect([...cards.children].map((card) => card.getAttribute("href"))).toEqual([
    "/tickets?status=open",
    null,
    null,
  ]);
  expect(db.counts).toEqual([
    { collection: "tickets", where: { status: { equals: "open" } } },
    { collection: "tickets", where: { status: { equals: "resolved" } } },
    { collection: "tickets", where: {} },
  ]);
  // The chart heading defaults to the plural label by chartField; the list's heading is given.
  expect(texts(host, "h2")).toEqual(["Tickets by priority", "Latest tickets"]);
  expect(
    host.querySelector('[data-testid="chart"]')?.closest("section")?.querySelector("h2")
      ?.textContent,
  ).toBe("Tickets by priority");
});

test("without counts the page reads no count, and an unfilled chart or list leaves its section empty", async () => {
  holes.values = { collection: "tickets" };
  const host = await render(() => <DashboardPage />);
  await waitUntil(() => host.querySelector("h1") !== null);
  expect(texts(host, "h1")).toEqual(["Dashboard"]);
  expect(db.counts).toEqual([]);
  const sections = [...host.querySelectorAll("main > section")];
  // A fill removes the unfilled holes' markers too, so the filled section is :empty.
  expect(
    sections.map((section) => [
      section.className.includes("empty:hidden"),
      section.children.length,
      section.textContent,
    ]),
  ).toEqual([
    [true, 0, ""],
    [true, 0, ""],
  ]);
});

// Two trials hand-edited the fixed four-column grid for three cards (sweep 2026-11-26).
test("the cards share one row from lg, up to four a row, and two a row below", async () => {
  const columns: string[] = [];
  for (const n of [1, 2, 3, 4, 5]) {
    holes.values = {
      collection: "tickets",
      counts: Array.from({ length: n }, (_, index) => ({ label: `Count ${String(index)}` })),
    };
    const host = await render(() => <DashboardPage />);
    await waitUntil(() => host.querySelectorAll("main > section:first-of-type > *").length === n);
    columns.push(host.querySelector("main > section")!.className);
    while (mounted.length > 0) mounted.pop()!.dispose();
    query.clear();
  }
  expect(columns).toEqual([
    "grid gap-4 grid-cols-1",
    "grid gap-4 grid-cols-2",
    "grid gap-4 grid-cols-2 lg:grid-cols-3",
    "grid gap-4 grid-cols-2 lg:grid-cols-4",
    "grid gap-4 grid-cols-2 lg:grid-cols-4",
  ]);
});

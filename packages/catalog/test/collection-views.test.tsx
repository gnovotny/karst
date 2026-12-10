// @vitest-environment jsdom
/**
 * Catalog views load through live Router queries: each view
 * subscribes its own instance key to the live refresh driver, and a refresh of every subscription,
 * as one committed write sends, shows an edit in two RecordLists, a RecordDetail and a CountCard of
 * one collection with one load each. A RecordDetail without a selection neither loads nor
 * subscribes. `hole`, `instanceKey` and `karst/db` stand in for the fill and the server.
 */
import type { JSX } from "@solidjs/web";
import { createRouter, memoryHistory, query, revalidate } from "@solidjs/router";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { withLiveRefresh } from "karst/reactive-data";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const holes = vi.hoisted(() => ({ values: {} as Record<string, unknown>, keys: 0 }));
vi.mock("karst/templates", () => ({
  // RecordList's relationship filter reads its field before optionalMember drops the member.
  hole: (name: string) =>
    name === "relationshipField" ? (holes.values[name] ?? "") : holes.values[name],
  instanceKey: () => `View i:${holes.keys++};`,
  optionalMember: (enabled: boolean | undefined, value: unknown) => (enabled ? value : undefined),
}));
const db = vi.hoisted(() => ({
  rows: [] as { id: string; title: string; _label: string; _rollups?: Record<string, number> }[],
  reads: 0,
  finds: [] as Record<string, unknown>[],
}));
vi.mock("karst/db", () => ({
  find: async (options: Record<string, unknown>) => {
    db.reads += 1;
    db.finds.push(options);
    return db.rows.map((row) => ({ ...row }));
  },
  count: async () => {
    db.reads += 1;
    return db.rows.length;
  },
  findById: async ({ id }: { id: string }) => {
    db.reads += 1;
    const row = db.rows.find((entry) => entry.id === id);
    return row === undefined ? null : { ...row };
  },
}));
vi.mock("karst/auth", () => ({ currentUser: () => null }));

const { RecordList } = await import("../src/templates/record-list");
const { RecordDetail } = await import("../src/templates/record-detail");
const { CountCard } = await import("../src/templates/count-card");

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  query.clear();
});

/**
 * Live subscriptions the views hold: Router key, arguments and the cache key a refresh revalidates.
 * `karst/reactive-data` resolves another copy of `@solidjs/router` here, so the test revalidates
 * the cache key on this file's Router, as the subscription's refresh callback does.
 */
const subscriptions: Array<{
  key: string;
  args: readonly unknown[];
  cacheKey: string;
  stopped: boolean;
}> = [];
const driver = {
  subscribe(
    queryRef: { readonly key: string; readonly keyFor: (...args: unknown[]) => string },
    args: readonly unknown[],
  ) {
    const row = { key: queryRef.key, args, cacheKey: queryRef.keyFor(...args), stopped: false };
    subscriptions.push(row);
    return () => {
      row.stopped = true;
    };
  },
};

/** `views` under a Router and the live refresh driver, as the managed client provides them. */
async function render(views: () => JSX.Element): Promise<HTMLElement> {
  const Router = createRouter({
    history: memoryHistory(),
    routes: [
      {
        path: "/",
        component: () =>
          withLiveRefresh.Context({
            value: { revision: 1, refresh: driver },
            get children() {
              return views();
            },
          }),
      },
    ],
  });
  const view = mount(() => <Router />);
  mounted.push(view);
  for (let i = 0; i < 3; i += 1) {
    flush();
    await tick();
  }
  return view.host;
}

test("two lists, a detail and a count of one collection each reload once on a live refresh", async () => {
  db.rows = [
    { id: "i1", title: "Slow download", _label: "Slow download" },
    { id: "i2", title: "Login fails", _label: "Login fails" },
  ];
  holes.values = {
    collection: "issues",
    titleField: "title",
    presentation: "table",
    titleLinks: false,
    id: () => "i1",
    label: "Issues",
  };
  const host = await render(() => (
    <>
      <RecordList />
      <RecordList />
      <RecordDetail />
      <CountCard />
    </>
  ));
  const shows = (text: string) => (host.textContent?.split(text).length ?? 0) - 1;
  // Each list shows the title once; the detail shows it as its heading and its field.
  await waitUntil(() => shows("Slow download") === 4 && host.textContent!.includes("Issues2"));
  const live = subscriptions.filter((row) => !row.stopped);
  expect(new Set(live.map((row) => row.key)).size).toBe(4);
  expect(live.map((row) => row.args)).toEqual([["", {}], ["", {}], ["i1"], []]);

  db.rows = [{ id: "i1", title: "Edited in another tab", _label: "Edited in another tab" }];
  const reads = db.reads;
  for (const row of live) revalidate(row.cacheKey);
  await waitUntil(
    () =>
      shows("Edited in another tab") === 4 &&
      shows("Slow download") === 0 &&
      !host.textContent!.includes("Login fails") &&
      host.textContent!.includes("Issues1"),
  );
  expect(db.reads - reads).toBe(4);
});

test("a detail without a selection neither loads nor subscribes", async () => {
  holes.values = { collection: "issues", id: () => undefined };
  const reads = db.reads;
  const before = subscriptions.length;
  const host = await render(() => <RecordDetail />);
  expect(host.textContent).toContain("No record selected.");
  expect(db.reads).toBe(reads);
  expect(subscriptions.length).toBe(before);
});

test("a count column reads its rollup with the rows and shows the count a live refresh brings (#1192)", async () => {
  db.rows = [
    { id: "c1", title: "Acme", _label: "Acme", _rollups: { deals: 2 } },
    { id: "c2", title: "Globex", _label: "Globex", _rollups: { deals: 0 } },
  ];
  const rollups = { deals: { from: "deals", on: "customerId", count: true } };
  holes.values = {
    collection: "customers",
    titleField: "title",
    presentation: "table",
    titleLinks: false,
    columns: [{ key: "title", header: "Name" }],
    aggregateColumns: [
      {
        key: "deals",
        header: "Deals",
        relatedCollection: "deals",
        parentField: "customerId",
        aggregate: "count",
      },
    ],
    aggregated: true,
    rollups,
  };
  const finds = db.finds.length;
  const host = await render(() => <RecordList />);
  const cells = () =>
    [...host.querySelectorAll("tbody tr")].map((row) =>
      [...row.querySelectorAll("td")]
        .slice(0, 2)
        .map((cell) => cell.textContent?.trim())
        .join("|"),
    );
  await waitUntil(() => cells().join(",") === "Acme|2,Globex|0");
  expect(db.finds.slice(finds).map((options) => options.rollups)).toEqual([rollups]);
  expect(host.textContent).toContain("Deals");

  // A deal added for Globex: the next load counts it.
  db.rows = [{ ...db.rows[0]! }, { ...db.rows[1]!, _rollups: { deals: 1 } }];
  for (const row of subscriptions.filter((entry) => !entry.stopped)) revalidate(row.cacheKey);
  await waitUntil(() => cells().join(",") === "Acme|2,Globex|1");
});

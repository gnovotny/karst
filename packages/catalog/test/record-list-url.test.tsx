// @vitest-environment jsdom
/**
 * Lists keep their filters and search in the Router's URL query. A RecordList's filter bar picks,
 * pressed presets and table search: a URL opened with them reads them in the list's first load and
 * shows them in the bar, a pick pushes a history entry, and Back and Forward load and show each
 * entry's filters again. A value the list cannot take is ignored. FieldFilter's bar, Filter's
 * search box and a searchable RowsTable's box do the same. With `urlFilters` false each keeps its
 * own. `hole`, `instanceKey` and `karst/db` stand in for the fill and the server.
 */
import type { JSX } from "@solidjs/web";
import { createRouter, memoryHistory, query, useSearchParams } from "@solidjs/router";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { withLiveRefresh } from "karst/reactive-data";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

const holes = vi.hoisted(() => ({ values: {} as Record<string, unknown>, keys: 0 }));
vi.mock("karst/templates", () => ({
  hole: (name: string) => holes.values[name],
  instanceKey: () => `List i:${holes.keys++};`,
  optionalMember: (enabled: boolean | undefined, value: unknown) => (enabled ? value : undefined),
}));
// `hold`, awaited by each read, keeps a load pending.
const db = vi.hoisted(() => ({
  wheres: [] as unknown[],
  searches: [] as unknown[],
  hold: Promise.resolve(),
}));
const TICKETS = [
  { id: "t1", title: "Printer jams", status: "open", reporter: "ann@gmail.com", _labels: {} },
  { id: "t2", title: "Printer offline", status: "closed", reporter: "bob@work.org", _labels: {} },
  { id: "t3", title: "Login fails", status: "open", reporter: "cy@gmail.com", _labels: {} },
];
vi.mock("karst/db", () => ({
  // The bar's filters are the last member of the loader's `and` and the search its second; each
  // read records both and applies them, the search as `contains` ignoring case.
  find: async (options: { where: { and: unknown[] } }) => {
    await db.hold;
    const bar = options.where.and.at(-1) as { and?: { status?: { in: string[] } }[] };
    const search = options.where.and[1] as Record<string, { contains: string }>;
    db.wheres.push(bar);
    db.searches.push(search);
    const status = bar.and?.find((entry) => entry.status !== undefined)?.status?.in;
    const [[key, { contains }] = ["", { contains: "" }]] = Object.entries(search);
    return TICKETS.filter(
      (row) =>
        (status === undefined || status.includes(row.status)) &&
        (key === "" ||
          (row as unknown as Record<string, string>)
            [key]!.toLowerCase()
            .includes(contains.toLowerCase())),
    );
  },
  count: async () => TICKETS.length,
}));
vi.mock("karst/auth", () => ({ currentUser: () => null }));

const { RecordList } = await import("../src/templates/record-list");
const { FieldFilter } = await import("../src/templates/field-filter");
const { Filter } = await import("../src/templates/filter");
const { RowsTable } = await import("../src/templates/rows-table");

const mounted: Array<{ dispose: () => void }> = [];
let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
  query.clear();
  db.wheres = [];
  db.searches = [];
  db.hold = Promise.resolve();
});

const driver = { subscribe: () => () => {} };
const live = (view: () => JSX.Element) =>
  withLiveRefresh.Context({
    value: { revision: 1, refresh: driver },
    get children() {
      return view();
    },
  });

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    flush();
    await tick();
  }
}

/** The list (a RecordList, else `page`) at `/tickets` under a Router whose memory history starts at `url`. */
async function render(url: string, page: () => JSX.Element = () => <RecordList />) {
  const history = memoryHistory(url);
  const Router = createRouter({
    history,
    routes: [{ path: "/tickets", component: () => live(page) }],
  });
  const view = mount(() => <Router />);
  mounted.push(view);
  await settle();
  return { host: view.host, history };
}

const fills = (more: Record<string, unknown> = {}) => ({
  collection: "tickets",
  titleField: "title",
  presentation: "table",
  titleLinks: false,
  searchPlaceholder: "Search tickets",
  filterFields: [{ name: "status", label: "Status", kind: "enum", options: ["open", "closed"] }],
  filterPresets: [{ label: "Open only", conditions: [{ status: { in: ["open"] } }] }],
  ...more,
});
const titles = (host: HTMLElement) =>
  [...host.querySelectorAll("tbody tr")].map(
    (row) => row.querySelector("td")?.textContent?.trim() ?? "",
  );
const pressed = (host: HTMLElement) =>
  [...host.querySelectorAll("[data-pressed]")].map((element) => element.textContent);
const button = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === label,
  )!;
const searchBox = (host: HTMLElement) =>
  host.querySelector<HTMLInputElement>('input[type="search"]')!;

test("a URL with filters and a search loads and shows them; a value the list cannot take is ignored", async () => {
  holes.values = fills();
  const { host } = await render("/tickets?status=open&status=bogus&preset=Nope&q=printer");
  await waitUntil(() => titles(host).join() === "Printer jams");
  expect(db.wheres[0]).toEqual({ and: [{ status: { in: ["open"] } }] });
  expect(pressed(host)).toEqual(["open"]);
  expect(searchBox(host).value).toBe("printer");
});

test("a pick pushes a history entry; Back and Forward load and show each entry's filters", async () => {
  holes.values = fills();
  const { host, history } = await render("/tickets");
  await waitUntil(() => titles(host).length === 3);
  button(host, "closed").click();
  await waitUntil(() => history.get() === "/tickets?status=closed");
  await waitUntil(() => titles(host).join() === "Printer offline");
  button(host, "Open only").click();
  await waitUntil(() => history.get() === "/tickets?status=closed&preset=Open+only");
  // A new search adds an entry; typing more replaces it.
  for (const text of ["p", "pr"]) {
    searchBox(host).value = text;
    searchBox(host).dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
  }
  await waitUntil(() => history.get() === "/tickets?status=closed&preset=Open+only&q=pr");
  history.back();
  await waitUntil(() => history.get() === "/tickets?status=closed&preset=Open+only");
  await waitUntil(() => searchBox(host).value === "");
  expect(pressed(host)).toEqual(["closed", "Open only"]);
  history.back();
  await waitUntil(() => history.get() === "/tickets?status=closed");
  await waitUntil(() => pressed(host).join() === "closed");
  expect(titles(host)).toEqual(["Printer offline"]);
  history.back();
  await waitUntil(() => titles(host).length === 3);
  expect(pressed(host)).toEqual([]);
  history.forward();
  await waitUntil(() => titles(host).join() === "Printer offline");
  expect(pressed(host)).toEqual(["closed"]);
});

/** Opens a field's chip and types `text` into its Min or Max, as one keystroke reports it. */
async function typeBound(host: HTMLElement, name: string, bound: "Min" | "Max", text: string) {
  const panel = () => document.querySelector<HTMLElement>(`[data-filter-panel="${name}"]`);
  if (panel() === null) {
    host.querySelector<HTMLElement>(`[data-filter-field="${name}"]`)!.click();
    await waitUntil(() => panel() !== null);
  }
  const label = [...panel()!.querySelectorAll("label")].find((l) => l.textContent === bound)!;
  const input = document.getElementById(label.getAttribute("for")!) as HTMLInputElement;
  input.value = text;
  input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}

test.each([
  ["RecordList", () => <RecordList />],
  ["FieldFilter", () => <FieldFilter />],
] as const)("%s: typing 120 into a number bound is one history entry", async (_name, page) => {
  const points = { name: "points", label: "Points", kind: "number" };
  holes.values = {
    ...fills({ filterFields: [points] }),
    fields: [points],
    relationshipField: "ownerId",
    content: <p>rows</p>,
  };
  const { host, history } = await render("/tickets", page);
  for (const text of ["1", "12", "120"]) await typeBound(host, "points", "Min", text);
  await waitUntil(() => history.get() === "/tickets?points=120..");
  history.back();
  await waitUntil(() => history.get() === "/tickets");
});

test("a search between two edits of one number bound keeps its own history entry", async () => {
  const points = { name: "points", label: "Points", kind: "number" };
  holes.values = fills({ filterFields: [points], filterPresets: undefined });
  const { host, history } = await render("/tickets");
  await typeBound(host, "points", "Min", "3");
  await waitUntil(() => history.get() === "/tickets?points=3..");
  searchBox(host).value = "x";
  searchBox(host).dispatchEvent(new InputEvent("input", { bubbles: true }));
  await settle();
  const searched = history.get();
  expect(new URLSearchParams(searched.split("?")[1]).get("q")).toBe("x");
  await typeBound(host, "points", "Min", "35");
  await waitUntil(() => new URLSearchParams(history.get().split("?")[1]).get("points") === "35..");
  history.back();
  await waitUntil(() => history.get() === searched);
});

test("Clear filters in the list's empty state hands the focus to the rebuilt bar", async () => {
  // No ticket is blocked, so the list shows its empty state and Clear filters.
  const status = { name: "status", label: "Status", kind: "enum", options: ["open", "blocked"] };
  holes.values = fills({ filterFields: [status] });
  const { host, history } = await render("/tickets?status=blocked");
  await waitUntil(() => button(host, "Clear filters") !== undefined);
  const clear = button(host, "Clear filters");
  clear.focus();
  clear.click();
  await waitUntil(() => history.get() === "/tickets");
  await waitUntil(() => titles(host).length === 3);
  expect(clear.isConnected).toBe(false);
  await waitUntil(() => document.activeElement?.closest("[data-filter-field]") != null);
});

test("urlFilters false keeps the filters the bar's own", async () => {
  holes.values = fills({ urlFilters: false });
  const { host, history } = await render("/tickets?status=closed");
  await waitUntil(() => titles(host).length === 3);
  expect(pressed(host)).toEqual([]);
  button(host, "closed").click();
  await waitUntil(() => titles(host).join() === "Printer offline");
  expect(history.get()).toBe("/tickets?status=closed");
  button(host, "closed").click();
  await waitUntil(() => titles(host).length === 3);
  expect(history.get()).toBe("/tickets?status=closed");
});

test("FieldFilter's bar reads its picks from the URL and writes each pick there", async () => {
  const fields = [{ name: "status", label: "Status", kind: "enum", options: ["open", "closed"] }];
  // relationship is off; its field fill is still read.
  holes.values = {
    collection: "tickets",
    fields,
    relationshipField: "ownerId",
    content: <p>rows</p>,
  };
  const { host, history } = await render("/tickets?status=closed&status=bogus", () => (
    <FieldFilter />
  ));
  expect(pressed(host)).toEqual(["closed"]);
  button(host, "open").click();
  await waitUntil(() => history.get() === "/tickets?status=closed&status=open");
  history.back();
  await waitUntil(() => pressed(host).join() === "closed");
  holes.values = { ...holes.values, urlFilters: false };
  const own = await render("/tickets?status=closed", () => <FieldFilter />);
  expect(pressed(own.host)).toEqual([]);
  button(own.host, "open").click();
  await waitUntil(() => pressed(own.host).join() === "open");
  expect(own.history.get()).toBe("/tickets?status=closed");
});

test("Filter's search box reads q from the URL; a new search pushes, typing more replaces", async () => {
  holes.values = { collection: "tickets", content: <p>rows</p> };
  const { host, history } = await render("/tickets?q=printer", () => <Filter />);
  expect(searchBox(host).value).toBe("printer");
  const type = async (text: string) => {
    searchBox(host).value = text;
    searchBox(host).dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
  };
  await type("");
  await waitUntil(() => history.get() === "/tickets");
  await type("l");
  await type("lo");
  await waitUntil(() => history.get() === "/tickets?q=lo");
  history.back();
  await waitUntil(() => searchBox(host).value === "");
  holes.values = { ...holes.values, urlFilters: false };
  const own = await render("/tickets?q=printer", () => <Filter />);
  expect(searchBox(own.host).value).toBe("");
});

test("a searchable RowsTable filters by the URL's q; an unsearchable one ignores it", async () => {
  const rows = () => TICKETS;
  holes.values = { collection: "tickets", titleField: "title", detailField: "status", rows };
  const plain = await render("/tickets?q=printer", () => <RowsTable />);
  expect(titles(plain.host)).toHaveLength(3);
  // Without a search box it reads no URL, so it needs no Router.
  const unrouted = mount(() => <RowsTable />);
  mounted.push(unrouted);
  await settle();
  expect(titles(unrouted.host)).toHaveLength(3);
  holes.values = { ...holes.values, searchable: true };
  const { host, history } = await render("/tickets?q=printer", () => <RowsTable />);
  expect(searchBox(host).value).toBe("printer");
  expect(titles(host)).toEqual(["Printer jams", "Printer offline"]);
  searchBox(host).value = "login";
  searchBox(host).dispatchEvent(new InputEvent("input", { bubbles: true }));
  await waitUntil(() => history.get() === "/tickets?q=login");
  expect(titles(host)).toEqual(["Login fails"]);
});

test("Filter's box keeps up with typing while its list's load is pending", async () => {
  let release!: () => void;
  db.hold = new Promise<void>((resolve) => (release = resolve));
  // The RecordList reads the search through its query slot, bound to the URL's q as Filter's is.
  let search: () => string = () => "";
  holes.values = {
    ...fills({ searchPlaceholder: undefined, searchField: "title" }),
    get query() {
      return search;
    },
    get content() {
      return <RecordList />;
    },
  };
  const { host, history } = await render("/tickets", () => {
    const [params] = useSearchParams();
    search = () => (typeof params.q === "string" ? params.q : "");
    return <Filter />;
  });
  for (const text of ["p", "pr", "pri"]) {
    searchBox(host).value = text;
    searchBox(host).dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle();
    expect(searchBox(host).value).toBe(text);
    expect(history.get()).toBe(`/tickets?q=${text}`);
  }
  release();
  await waitUntil(() => titles(host).join() === "Printer jams,Printer offline");
  expect(searchBox(host).value).toBe("pri");
  await waitUntil(() => JSON.stringify(db.searches.at(-1)) === '{"title":{"contains":"pri"}}');
});

test("searchField without a query binding searches by the list's own box on the server: the URL's q, or off the URL the box's text", async () => {
  holes.values = fills({ searchPlaceholder: undefined, searchField: "title" });
  const { host, history } = await render("/tickets?q=printer");
  await waitUntil(() => titles(host).length > 0);
  // The box shows with its default placeholder and the URL's text, which the first load searches.
  expect(searchBox(host).placeholder).toBe("Search");
  expect(searchBox(host).value).toBe("printer");
  expect(db.searches[0]).toEqual({ title: { contains: "printer" } });
  searchBox(host).value = "login";
  searchBox(host).dispatchEvent(new InputEvent("input", { bubbles: true }));
  await waitUntil(() => history.get() === "/tickets?q=login");
  await waitUntil(() => JSON.stringify(db.searches.at(-1)) === '{"title":{"contains":"login"}}');
  // Off the URL the box's text searches, and the URL stays.
  holes.values = fills({ searchPlaceholder: undefined, searchField: "title", urlFilters: false });
  const own = await render("/tickets?q=printer");
  expect(searchBox(own.host).value).toBe("");
  searchBox(own.host).value = "jam";
  searchBox(own.host).dispatchEvent(new InputEvent("input", { bubbles: true }));
  await waitUntil(() => JSON.stringify(db.searches.at(-1)) === '{"title":{"contains":"jam"}}');
  expect(own.history.get()).toBe("/tickets?q=printer");
  // Without searchField the list shows no box and searches nothing.
  holes.values = fills({ searchPlaceholder: undefined });
  const plain = await render("/tickets?q=printer");
  await waitUntil(() => titles(plain.host).length === 3);
  expect(searchBox(plain.host)).toBeNull();
  expect(db.searches.at(-1)).toEqual({});
});

test("the list's own search narrows on the server only: rows matched by a field the table does not show stay, and the count reads the server's result", async () => {
  holes.values = fills({ searchPlaceholder: undefined, searchField: "reporter" });
  const { host } = await render("/tickets?q=gmail");
  await waitUntil(() => titles(host).length > 0);
  expect(db.searches.at(-1)).toEqual({ reporter: { contains: "gmail" } });
  // The table shows only title, so a browser-side search over its columns would drop both.
  expect(titles(host)).toEqual(["Login fails", "Printer jams"]);
  expect(host.textContent).toContain("2 of 2");
});

test("a cards list with searchField shows no box and ignores the URL's q", async () => {
  holes.values = fills({
    searchPlaceholder: undefined,
    searchField: "title",
    presentation: "cards",
  });
  const { host } = await render("/tickets?q=login");
  await waitUntil(() => host.textContent?.includes("Printer offline") === true);
  expect(searchBox(host)).toBeNull();
  expect(db.searches.at(-1)).toEqual({});
});

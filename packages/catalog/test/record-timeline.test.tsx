// @vitest-environment jsdom
// A fixed zone west of UTC: a picked day stored at UTC midnight is the previous evening locally.
// Restored after the file so a shared, non-isolated worker keeps its zone.
const previousTZ = process.env.TZ;
process.env.TZ = "America/New_York";

import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, expect, test } from "vitest";

import { RecordTimeline } from "../src/solid/composite/record-timeline";
import { mount, tick, waitUntil } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];

afterAll(() => {
  if (previousTZ === undefined) delete process.env.TZ;
  else process.env.TZ = previousTZ;
});
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

type Row = {
  readonly id: string;
  readonly title: string;
  readonly at: Date | null;
  readonly note?: string;
};

const rows: readonly Row[] = [
  { id: "c", title: "Gamma", at: new Date("2026-10-02T12:30:00Z") },
  { id: "n2", title: "Undated two", at: null },
  { id: "b", title: "Beta tie", at: new Date("2026-10-04T08:00:00Z") },
  { id: "a", title: "Alpha tie", at: new Date("2026-10-04T08:00:00Z") },
  { id: "n1", title: "Undated one", at: null },
  { id: "d", title: "Delta", at: new Date("2026-10-06T09:15:00Z") },
];

const ids = (host: HTMLElement) =>
  [...host.querySelectorAll("li")].map((item) => item.dataset.rowId);

test("orders newest and oldest first, with ties by id and undated rows last in both", async () => {
  const [order, setOrder] = createSignal<"newest" | "oldest" | undefined>(undefined);
  const m = mount(() => (
    <RecordTimeline
      data={rows}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      order={order()}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect(ids(m.host)).toEqual(["d", "a", "b", "c", "n1", "n2"]);
  setOrder("oldest");
  flush();
  await waitUntil(() => ids(m.host)[0] === "c");
  expect(ids(m.host)).toEqual(["c", "a", "b", "d", "n1", "n2"]);
  setOrder("newest");
  flush();
  await waitUntil(() => ids(m.host)[0] === "d");
  expect(ids(m.host)).toEqual(["d", "a", "b", "c", "n1", "n2"]);
  expect(m.host.querySelector("ol")).not.toBeNull();
});

test("groups rows under day headings; an instant shows its local time, even one at UTC midnight", async () => {
  // In a column of instants, UTC midnight is an instant: in this zone, the previous evening.
  const today = new Date();
  const midnight = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  expect(midnight.getDate()).not.toBe(today.getDate());
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  yesterday.setHours(12, 0, 0, 0);
  const old = new Date("2020-10-04T15:45:00Z");
  const m = mount(() => (
    <RecordTimeline
      data={[
        { id: "u", title: "Undated", at: null },
        { id: "o", title: "Old", at: old },
        { id: "y", title: "Timed", at: yesterday, note: "A moment" },
        { id: "p", title: "Midnight", at: midnight, note: "At UTC midnight" },
      ]}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      descriptionKey="note"
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const headings = [...m.host.querySelectorAll("h3")];
  const iso = (date: Date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  expect(headings.map((heading) => heading.textContent)).toEqual([
    "Yesterday",
    "Oct 4, 2020",
    "No date",
  ]);
  expect(
    headings.map((heading) => heading.querySelector("time")?.getAttribute("datetime")),
  ).toEqual([iso(yesterday), "2020-10-04", undefined]);
  // Each heading's list holds its own rows: yesterday holds the noon row and the midnight one.
  expect(
    headings.map((heading) => heading.nextElementSibling!.querySelectorAll("li").length),
  ).toEqual([2, 1, 1]);
  const item = (id: string) => m.host.querySelector<HTMLElement>(`li[data-row-id="${id}"]`)!;
  expect(item("p").querySelector("time")?.textContent).toBe(
    midnight.toLocaleTimeString("en-US", { timeStyle: "short" }),
  );
  expect(item("p").querySelector("p")?.textContent).toBe("At UTC midnight");
  const timed = item("y").querySelector("time")!;
  expect(timed.getAttribute("datetime")).toBe(yesterday.toISOString());
  expect(timed.textContent).toBe("12:00 PM");
  expect(timed.getAttribute("title")).toBe(
    yesterday.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }),
  );
  expect(item("o").querySelector("time")?.textContent).toBe("11:45 AM");
  expect(item("u").querySelector("time")).toBeNull();
  expect(item("u").textContent).toBe("Undated");
});

test("a column of picked days heads each by its own day and shows no time", async () => {
  // A picked day is UTC midnight of its day; west of UTC it is still that day.
  const today = new Date();
  const picked = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()));
  const earlier = new Date(Date.UTC(2020, 9, 4));
  const m = mount(() => (
    <RecordTimeline
      data={[
        { id: "p", title: "Picked", at: picked, note: "A day" },
        { id: "e", title: "Earlier", at: earlier },
      ]}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      descriptionKey="note"
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const headings = [...m.host.querySelectorAll("h3")];
  expect(headings.map((heading) => heading.textContent)).toEqual(["Today", "Oct 4, 2020"]);
  expect(headings[0]!.querySelector("time")?.getAttribute("datetime")).toBe(
    picked.toISOString().slice(0, 10),
  );
  const item = (id: string) => m.host.querySelector<HTMLElement>(`li[data-row-id="${id}"]`)!;
  expect(item("p").querySelector("time")).toBeNull();
  expect(item("p").querySelector("p")?.textContent).toBe("A day");
  expect(item("e").querySelector("time")).toBeNull();
});

test("rows of one day share a heading, and the rail joins only rows within it", async () => {
  const m = mount(() => (
    <RecordTimeline data={rows} getRowId={(row) => row.id} dateKey="at" titleKey="title" />
  ));
  mounted.push(m);
  flush();
  await tick();
  const groups = [...m.host.querySelectorAll("ol")].map((list) =>
    [...list.querySelectorAll("li")].map((item) => item.dataset.rowId),
  );
  expect(groups).toEqual([["d"], ["a", "b"], ["c"], ["n1", "n2"]]);
  // One rail segment per row that has a next row in its day: a and b, then n1 and n2.
  const rails = (id: string) =>
    m.host.querySelectorAll(`li[data-row-id="${id}"] > span[aria-hidden="true"]`).length;
  expect(["d", "a", "b", "c", "n1", "n2"].map(rails)).toEqual([1, 2, 1, 1, 2, 1]);
});

test("shows emptyText without rows and the default otherwise", async () => {
  const [data, setData] = createSignal<readonly Row[]>([]);
  const [emptyText, setEmptyText] = createSignal<string | undefined>("Nothing happened yet.");
  const m = mount(() => (
    <RecordTimeline
      data={data()}
      getRowId={(row) => row.id}
      dateKey="at"
      titleKey="title"
      emptyText={emptyText()}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect(m.host.textContent).toBe("Nothing happened yet.");
  expect(m.host.querySelector("ol")).toBeNull();
  setEmptyText(undefined);
  flush();
  await waitUntil(() => m.host.textContent === "No entries.");
  setData([rows[0]!]);
  flush();
  await waitUntil(() => ids(m.host).length === 1);
  expect(m.host.textContent).not.toContain("No entries.");
});

test("keys items by row id: a replaced row object keeps its element and shows the new values", async () => {
  const [data, setData] = createSignal<readonly Row[]>([
    { id: "a", title: "First", at: new Date("2026-10-02T09:00:00Z") },
    { id: "b", title: "Second", at: new Date("2026-10-02T10:00:00Z") },
  ]);
  const m = mount(() => (
    <RecordTimeline data={data()} getRowId={(row) => row.id} dateKey="at" titleKey="title" />
  ));
  mounted.push(m);
  flush();
  await tick();
  const before = m.host.querySelector('li[data-row-id="a"]');
  expect(ids(m.host)).toEqual(["b", "a"]);
  // A reload returns new objects; row a moves to the top of its day with a new title and time.
  setData([
    { id: "b", title: "Second", at: new Date("2026-10-02T10:00:00Z") },
    { id: "a", title: "First edited", at: new Date("2026-10-02T11:00:00Z") },
  ]);
  flush();
  await waitUntil(() => m.host.textContent?.includes("First edited") ?? false);
  expect(ids(m.host)).toEqual(["a", "b"]);
  expect(m.host.querySelector('li[data-row-id="a"]')).toBe(before);
  expect(before?.querySelector("time")?.getAttribute("datetime")).toBe("2026-10-02T11:00:00.000Z");
});

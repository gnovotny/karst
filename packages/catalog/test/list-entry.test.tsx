// @vitest-environment jsdom
import { createSignal, flush } from "solid-js";
import { afterEach, expect, test } from "vitest";

import { DataTable } from "../src/solid/composite/data-table";
import { RecordCards } from "../src/solid/composite/record-cards";
import { mount, tick, waitUntil } from "./solid-harness";

const mounted: Array<{ dispose: () => void }> = [];
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});

type Row = { readonly id: string; readonly name: string };
const rows = (count: number, from = 0): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `r${from + index}`,
    name: `Name ${from + index}`,
  }));
/** Each element's entry index, or null when it does not enter. */
const entries = (elements: Iterable<Element>) =>
  [...elements].map((element) =>
    element.classList.contains("animate-list-in") || element.classList.contains("animate-list-fade")
      ? (element as HTMLElement).style.getPropertyValue("--list-index")
      : null,
  );

test("DataTable rows fade in on first render only, 30 ms apart up to the sixth; later rows appear at once", async () => {
  const [data, setData] = createSignal<readonly Row[]>(rows(8));
  const m = mount(() => (
    <DataTable
      data={data()}
      getRowId={(row) => row.id}
      columns={[{ key: "name", header: "Name" }]}
      pageSize={10}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const bodyRows = () => m.host.querySelectorAll("tbody tr");
  expect(entries(bodyRows())).toEqual(["0", "1", "2", "3", "4", "5", "5", "5"]);
  // A fade without the rise, so the scrolling frame never overflows.
  expect(bodyRows()[0]!.classList.contains("animate-list-fade")).toBe(true);
  expect(bodyRows()[0]!.classList.contains("animate-list-in")).toBe(false);
  // A refetch that adds a row keeps the existing rows and shows the new one without motion.
  setData([...rows(8), ...rows(1, 8)]);
  flush();
  await waitUntil(() => bodyRows().length === 9);
  expect(entries(bodyRows()).at(-1)).toBeNull();
  expect(entries(bodyRows()).slice(0, 8)).toEqual(["0", "1", "2", "3", "4", "5", "5", "5"]);
});

test("RecordCards cards enter on first render; a card added later appears at once", async () => {
  const [data, setData] = createSignal<readonly Row[]>(rows(2));
  const m = mount(() => <RecordCards data={data()} getRowId={(row) => row.id} titleKey="name" />);
  mounted.push(m);
  flush();
  await tick();
  const cards = () => m.host.querySelectorAll("[data-row-id]");
  expect(entries(cards())).toEqual(["0", "1"]);
  setData(rows(3));
  flush();
  await waitUntil(() => cards().length === 3);
  expect(entries(cards())).toEqual(["0", "1", null]);
});

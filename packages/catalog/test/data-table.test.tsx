// @vitest-environment jsdom
/**
 * The Solid 2 port of TanStack's Solid Table adapter (`src/solid/vendor/tanstack-solid-table`).
 *
 * Solid 2 defers signal writes until a flush, while table-core writes atoms and reads them back in
 * the same call stack. These cases pin the two properties the port depends on: synchronous table
 * state, and Solid computations re-running when that state changes. The demo case exercises the
 * controlled-state path (signals + getters + `on*Change`); the DataTable case exercises the public
 * composite, including a `data` getter that changes after creation.
 */
import { createMemo, createRoot, createSignal, Errored, flush, Loading, Show } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { DataTable } from "../src/solid/composite/data-table";
import DataTableDemo from "./fixtures/data-table-demo";
import {
  columnFilteringFeature,
  createFilteredRowModel,
  createSortedRowModel,
  createTable,
  filterFns,
  rowSortingFeature,
  sortFns,
  tableFeatures,
} from "../src/solid/vendor/tanstack-solid-table";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

type Person = { name: string; age: number };

const features = tableFeatures({
  columnFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  filterFns,
  sortFns,
});

const people: Person[] = [
  { name: "Cleo", age: 31 },
  { name: "Ada", age: 36 },
  { name: "Bea", age: 22 },
];

let disposeDomShims: () => void;
const mounted: Array<{ dispose: () => void }> = [];

beforeAll(() => {
  disposeDomShims = installCatalogDomShims();
});
afterEach(() => {
  while (mounted.length > 0) mounted.pop()!.dispose();
});
afterAll(() => disposeDomShims());

describe("Solid 2 TanStack table adapter", () => {
  test("table state is readable right after a write and Solid memos follow it", () => {
    createRoot((dispose) => {
      const table = createTable({
        features,
        data: people,
        columns: [
          { accessorKey: "name", header: "Name" },
          { accessorKey: "age", header: "Age" },
        ],
      });
      const names = createMemo(() => table.getRowModel().rows.map((row) => row.original.name));
      expect(names()).toEqual(["Cleo", "Ada", "Bea"]);

      table.setSorting([{ id: "age", desc: false }]);
      // Read-after-write inside one call stack, as table-core does internally.
      expect(table.atoms.sorting.get()).toEqual([{ id: "age", desc: false }]);
      expect(table.getRowModel().rows.map((row) => row.original.name)).toEqual([
        "Bea",
        "Cleo",
        "Ada",
      ]);

      flush();
      expect(names()).toEqual(["Bea", "Cleo", "Ada"]);

      table.getColumn("name")!.setFilterValue("a");
      flush();
      expect(names()).toEqual(["Bea", "Ada"]);
      dispose();
    });
  });

  test("the data table demo sorts, filters and selects through controlled state", async () => {
    const m = mount(() => <DataTableDemo />);
    mounted.push(m);
    flush();
    await tick();
    const host = m.host;
    const emails = () =>
      [...host.querySelectorAll("tbody tr")].map(
        (row) => row.querySelector(".lowercase")?.textContent ?? "",
      );
    const status = () => host.textContent?.match(/(\d+) of (\d+) row\(s\) selected\./)?.slice(1);

    expect(emails()).toHaveLength(5);
    expect(status()).toEqual(["0", "5"]);
    const initial = emails();

    const sortButton = [...host.querySelectorAll<HTMLButtonElement>("thead button")].find((b) =>
      b.textContent?.includes("Email"),
    )!;
    sortButton.click();
    flush();
    await waitUntil(() => emails().join() !== initial.join());
    const ascending = emails();
    sortButton.click();
    flush();
    await waitUntil(() => emails().join() !== ascending.join());
    expect(emails()).toEqual([...ascending].reverse());

    const firstRowCheckbox = host.querySelector<HTMLElement>(
      'tbody tr [aria-label^="Select row"]',
    )!;
    const control = firstRowCheckbox.matches("input")
      ? firstRowCheckbox
      : firstRowCheckbox.querySelector("input")!;
    control.click();
    flush();
    await waitUntil(() => status()?.[0] === "1");
    expect(status()).toEqual(["1", "5"]);

    const filter = host.querySelector<HTMLInputElement>('input[placeholder="Filter emails..."]')!;
    filter.value = "ken";
    filter.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    await waitUntil(() => emails().length === 1);
    expect(emails()).toEqual(["ken99@yahoo.com"]);
  });

  test("DataTable displays objects as JSON, dates as short dates with the local time, numbers grouped from five digits and null as empty", async () => {
    const m = mount(() => (
      <DataTable
        data={[
          {
            payload: { owner: "Ada", tags: ["active"] },
            at: new Date("2026-10-04T12:00:00Z"),
            missing: null,
            year: 2026,
            total: 1250000.5,
          },
        ]}
        columns={[
          { key: "payload", header: "Payload" },
          { key: "at", header: "Date" },
          { key: "missing", header: "Missing" },
          { key: "year", header: "Year" },
          { key: "total", header: "Total" },
        ]}
        searchable
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    expect([...m.host.querySelectorAll("tbody td")].map((cell) => cell.textContent)).toEqual([
      '{"owner":"Ada","tags":["active"]}',
      new Date("2026-10-04T12:00:00Z").toLocaleString("en-US", {
        dateStyle: "medium",
        timeStyle: "short",
      }),
      "",
      "2026",
      "1,250,000.5",
    ]);
    // Search reads the plain digits.
    const search = m.host.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = "1250000";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    await tick();
    expect(m.host.querySelectorAll("tbody tr td")).toHaveLength(5);
  });

  test("DataTable shows a boolean as Yes or No, null as empty, and searches the shown text; a column cell keeps its own rendering", async () => {
    const m = mount(() => (
      <DataTable
        data={[
          { id: "a", title: "Dune", read: true },
          { id: "b", title: "Emma", read: false },
          { id: "c", title: "Ulysses", read: null },
        ]}
        getRowId={(row) => row.id}
        columns={[
          { key: "title", header: "Title" },
          { key: "read", header: "Read" },
          { key: "read", header: "Raw", cell: (row) => String(row.read) },
        ]}
        searchable
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    const rows = () =>
      [...m.host.querySelectorAll("tbody tr")].map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent),
      );
    expect(rows()).toEqual([
      ["Dune", "Yes", "true"],
      ["Emma", "No", "false"],
      ["Ulysses", "", "null"],
    ]);
    // The hover title reads as the cell does.
    expect(m.host.querySelector("tbody tr td:nth-child(2) span")?.getAttribute("title")).toBe(
      "Yes",
    );
    const search = m.host.querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = "yes";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    await waitUntil(() => rows().length === 1);
    expect(rows()).toEqual([["Dune", "Yes", "true"]]);
  });

  test("DataTable mounts while its rows are still loading and shows them once they arrive", async () => {
    // TanStack reads `data` once when it builds the table, outside any tracking scope; the adapter
    // builds without it so a pending async read is not refused there.
    let resolve!: (rows: readonly Person[]) => void;
    const loaded = new Promise<readonly Person[]>((done) => (resolve = done));
    const failures: unknown[] = [];
    const m = mount(() => {
      const rows = createMemo(async () => [...(await loaded)]);
      return (
        <Errored
          fallback={(error) => {
            failures.push(error());
            return <p>Error</p>;
          }}
        >
          <Loading fallback={<p id="loading">Loading</p>}>
            <DataTable data={rows()} columns={[{ key: "name", header: "Name" }]} />
          </Loading>
        </Errored>
      );
    });
    mounted.push(m);
    flush();
    await tick();
    expect(failures).toEqual([]);
    expect(m.host.querySelector("#loading")).not.toBeNull();
    resolve(people);
    await waitUntil(() => {
      flush();
      return failures.length > 0 || m.host.querySelectorAll("tbody tr").length === people.length;
    });
    expect(failures).toEqual([]);
    expect([...m.host.querySelectorAll("tbody td")].map((cell) => cell.textContent)).toEqual(
      people.map((person) => person.name),
    );
  });

  test("DataTable searchable enables a default search input and false overrides the placeholder", async () => {
    const [searchable, setSearchable] = createSignal(true);
    const m = mount(() => (
      <DataTable
        data={people}
        columns={[{ key: "name", header: "Name" }]}
        searchable={searchable()}
        searchPlaceholder={searchable() ? undefined : "Disabled search"}
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    const input = m.host.querySelector<HTMLInputElement>('input[placeholder="Search"]')!;
    expect(input).not.toBeNull();
    input.value = "Ada";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    await waitUntil(() => m.host.querySelectorAll("tbody tr").length === 1);
    expect(m.host.querySelector("tbody tr")?.textContent).toBe("Ada");
    setSearchable(false);
    flush();
    await waitUntil(() => m.host.querySelector("input") === null);
  });

  test("DataTable applies initial ordering before rendering and keeps duplicate property columns", async () => {
    const rows = [
      { id: "c", name: "Cleo", age: 31 },
      { id: "a", name: "Ada", age: 36 },
      { id: "b", name: "Bea", age: 22 },
    ];
    const m = mount(() => (
      <DataTable
        data={rows}
        initialSort={{ key: "name" }}
        columns={[
          { key: "name", header: "Name" },
          {
            key: "name",
            header: "Action",
            sortable: false,
            cell: (row) => <button>{row.id}</button>,
          },
        ]}
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    expect([...m.host.querySelectorAll("tbody tr")].map((row) => row.textContent)).toEqual([
      "Adaa",
      "Beab",
      "Cleoc",
    ]);
    expect(m.host.querySelector("thead th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(rows.map((row) => row.id)).toEqual(["c", "a", "b"]);
  });

  test("DataTable initial ordering works when the sort key only has a non-sortable action column", async () => {
    const m = mount(() => (
      <DataTable
        data={[
          { id: "b", name: "Bea" },
          { id: "a", name: "Ada" },
        ]}
        initialSort={{ key: "id" }}
        columns={[
          { key: "name", header: "Name" },
          {
            key: "id",
            header: "Action",
            sortable: false,
            cell: (row) => <button>{row.id}</button>,
          },
        ]}
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    expect([...m.host.querySelectorAll("tbody tr")].map((row) => row.textContent)).toEqual([
      "Adaa",
      "Beab",
    ]);
    expect(m.host.querySelectorAll("thead th")).toHaveLength(2);
  });

  test("DataTable sorts by a hidden field and preserves sorting when data changes", async () => {
    const [data, setData] = createSignal([
      { id: "a", name: "Ada", started: new Date("2025-01-01") },
      { id: "b", name: "Bea", started: new Date("2026-01-01") },
    ]);
    const m = mount(() => (
      <DataTable
        data={data()}
        initialSort={{ key: "started", descending: true }}
        columns={[{ key: "name", header: "Name" }]}
        getRowId={(row) => row.id}
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    const names = () => [...m.host.querySelectorAll("tbody tr")].map((row) => row.textContent);
    expect(names()).toEqual(["Bea", "Ada"]);
    expect(m.host.querySelectorAll("thead th")).toHaveLength(1);
    expect([...m.host.querySelectorAll("tbody tr")].every((row) => row.children.length === 1)).toBe(
      true,
    );
    setData([...data(), { id: "c", name: "Cleo", started: new Date("2027-01-01") }]);
    flush();
    await waitUntil(() => names().length === 3);
    expect(names()).toEqual(["Cleo", "Bea", "Ada"]);
    m.host.querySelector<HTMLButtonElement>("thead button")!.click();
    flush();
    await waitUntil(() => names()[0] === "Ada");
    expect(names()).toEqual(["Ada", "Bea", "Cleo"]);
  });

  test("DataTable keeps a picked sort on its field when the columns change", async () => {
    const rows = [
      { id: "a", name: "Ada", city: "Zurich", age: 36 },
      { id: "b", name: "Bea", city: "Athens", age: 40 },
      { id: "c", name: "Cleo", city: "Mumbai", age: 31 },
    ];
    const all = [
      { key: "name", header: "Name" },
      { key: "city", header: "City" },
      { key: "age", header: "Age" },
    ] as const;
    const [columns, setColumns] = createSignal<readonly (typeof all)[number][]>(all);
    const m = mount(() => <DataTable data={rows} columns={columns()} getRowId={(row) => row.id} />);
    mounted.push(m);
    flush();
    await tick();
    const names = () =>
      [...m.host.querySelectorAll("tbody tr")].map((row) => row.querySelector("td")!.textContent);
    // Sort by City, the second column.
    [...m.host.querySelectorAll<HTMLButtonElement>("thead button")][1]!.click();
    flush();
    await waitUntil(() => names()[0] === "Bea");
    expect(names()).toEqual(["Bea", "Cleo", "Ada"]);
    // Name goes: City is now the first column and still the sorted one; Age is not.
    setColumns([all[1], all[2]]);
    flush();
    await tick();
    expect(names()).toEqual(["Athens", "Mumbai", "Zurich"]);
    expect(m.host.querySelector("thead th[aria-sort]")?.textContent).toContain("City");
    // City goes too: the sort goes with it, rather than moving to Age.
    setColumns([all[2]]);
    flush();
    await tick();
    expect(names()).toEqual(["36", "40", "31"]);
  });

  test("DataTable sorts, searches, pages, selects and follows its data prop", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: `r${i}`,
      name: `Name ${String(i).padStart(2, "0")}`,
      score: i,
    }));
    const [data, setData] = createSignal(rows);
    const selected: string[][] = [];
    const m = mount(() => (
      <DataTable
        data={data()}
        getRowId={(row) => row.id}
        columns={[
          { key: "name", header: "Name" },
          { key: "score", header: "Score", cell: (row) => <b>{row.score * 10}</b> },
        ]}
        searchPlaceholder="Search people"
        pageSize={5}
        selectable
        onSelectionChange={(picked) => selected.push(picked.map((row) => row.id))}
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    const host = m.host;
    const names = () =>
      [...host.querySelectorAll("tbody tr")].map((row) => row.children[1]?.textContent ?? "");
    const settle = async (until: () => boolean) => {
      flush();
      await waitUntil(until);
    };

    expect(names()).toEqual(["Name 00", "Name 01", "Name 02", "Name 03", "Name 04"]);
    expect(host.querySelector("tbody b")?.textContent).toBe("0");
    const page = () => host.querySelector('[data-slot="data-table-page"]')?.textContent;
    expect(page()).toBe("1\u20135 of 12");

    const sortScore = [...host.querySelectorAll<HTMLButtonElement>("thead button")].find((b) =>
      b.textContent?.includes("Score"),
    )!;
    // TanStack sorts non-string columns descending first.
    sortScore.click();
    await settle(() => names()[0] === "Name 11");
    expect(sortScore.closest("th")?.getAttribute("aria-sort")).toBe("descending");

    host.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!.click();
    await settle(() => page() === "6\u201310 of 12");
    expect(names()).toEqual(["Name 06", "Name 05", "Name 04", "Name 03", "Name 02"]);

    const search = host.querySelector<HTMLInputElement>('input[placeholder="Search people"]')!;
    search.value = "Name 1";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle(() => names().length === 2);
    expect(names()).toEqual(["Name 11", "Name 10"]);
    expect(host.querySelector('[data-slot="data-table-toolbar"]')?.textContent).toContain(
      "2 of 12",
    );

    const firstCheckbox = host.querySelector<HTMLElement>('tbody tr [aria-label^="Select row"]')!;
    // The name lands on the input a screen reader announces, with the row's id.
    expect(firstCheckbox.tagName).toBe("INPUT");
    expect(firstCheckbox.getAttribute("aria-label")).toBe("Select row r11");
    expect(host.querySelector('thead input[aria-label="Select all rows"]')).not.toBeNull();
    (firstCheckbox.matches("input")
      ? firstCheckbox
      : firstCheckbox.querySelector("input")!
    ).click();
    await settle(() => selected.length > 0);
    expect(selected.at(-1)).toEqual(["r11"]);
    // A selection replaces the search with the count and Clear.
    const bar = () => host.querySelector('[data-slot="data-table-bulk-bar"]');
    await settle(() => bar() !== null);
    expect(bar()!.textContent).toBe("1 selectedClear");
    expect(host.querySelector('input[placeholder="Search people"]')).toBeNull();

    setData([...rows, { id: "r12", name: "Name 12", score: 12 }]);
    await settle(() => names().length === 3);
    expect(names()).toEqual(["Name 12", "Name 11", "Name 10"]);

    [...bar()!.querySelectorAll("button")].find((b) => b.textContent === "Clear")!.click();
    await settle(() => bar() === null);
    expect(selected.at(-1)).toEqual([]);
    const searchAgain = host.querySelector<HTMLInputElement>('input[placeholder="Search people"]')!;
    expect(searchAgain.value).toBe("Name 1");
    searchAgain.value = "nobody";
    searchAgain.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settle(() => host.textContent?.includes("No matches.") ?? false);
    // A search that matches nothing offers to clear it; the table's own emptyText is for no rows.
    [...host.querySelectorAll<HTMLButtonElement>("tbody button")]
      .find((b) => b.textContent === "Clear search")!
      .click();
    await settle(() => names().length === 5);
  });

  test("DataTable headerCell replaces the sort button and pageSizeOptions adds a page length choice", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: `r${i}`,
      name: `Name ${String(i).padStart(2, "0")}`,
    }));
    const m = mount(() => (
      <DataTable
        data={rows}
        getRowId={(row) => row.id}
        columns={[
          {
            key: "name",
            header: "Name",
            headerCell: (header) => (
              <div>
                <span data-sorted="">{header.sorted ?? "none"}</span>
                <button onClick={() => header.sort("descending")}>Descending</button>
                <button onClick={() => header.sort(null)}>Clear</button>
              </div>
            ),
          },
        ]}
        pageSizeOptions={[5, 10]}
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    const host = m.host;
    const names = () =>
      [...host.querySelectorAll("tbody tr")].map((row) => row.children[0]?.textContent ?? "");
    const button = (text: string) =>
      [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;
    const settle = async (until: () => boolean) => {
      flush();
      await waitUntil(until);
    };

    // The header shows only the authored content; the first option is the initial page length.
    expect(host.querySelector("thead")?.textContent).toBe("noneDescendingClear");
    expect(names()).toEqual(["Name 00", "Name 01", "Name 02", "Name 03", "Name 04"]);
    const page = () => host.querySelector('[data-slot="data-table-page"]')?.textContent;
    const step = (label: string) =>
      host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    expect(page()).toBe("1\u20135 of 12");
    expect(step("Previous page").disabled).toBe(true);

    button("Descending").click();
    await settle(() => names()[0] === "Name 11");
    expect(host.querySelector("[data-sorted]")?.textContent).toBe("descending");
    expect(host.querySelector("thead th")?.getAttribute("aria-sort")).toBe("descending");

    step("Next page").click();
    await settle(() => page() === "6\u201310 of 12");
    step("Next page").click();
    await settle(() => page() === "11\u201312 of 12");
    expect(names()).toEqual(["Name 01", "Name 00"]);
    expect(step("Next page").disabled).toBe(true);
    step("Previous page").click();
    await settle(() => page() === "6\u201310 of 12");

    button("Clear").click();
    await settle(() => names()[0] === "Name 00");
    expect(host.querySelector("[data-sorted]")?.textContent).toBe("none");
    expect(host.querySelector("thead th")?.hasAttribute("aria-sort")).toBe(false);

    const pageLength = host.querySelector<HTMLElement>('[aria-label="Rows per page"]')!;
    pageLength.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    pageLength.click();
    flush();
    await waitUntil(() =>
      [...document.body.querySelectorAll('[role="option"]')].some(
        (option) => option.textContent?.trim() === "10",
      ),
    );
    [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent?.trim() === "10")!
      .click();
    await settle(() => names().length === 10);
    expect(page()).toBe("1\u201310 of 12");
  });

  test("DataTable keeps controlled selection and sort when its native component is recreated", async () => {
    const [visible, setVisible] = createSignal(true);
    const [selected, setSelected] = createSignal<readonly string[]>([]);
    const [sort, setSort] = createSignal<{ key: "name" | "age"; descending?: boolean } | null>({
      key: "name",
    });
    const [columns, setColumns] = createSignal<readonly { key: "name" | "age"; header: string }[]>([
      { key: "name", header: "Name" },
    ]);
    const m = mount(() => (
      <Show when={visible()}>
        <DataTable
          data={people}
          columns={columns()}
          getRowId={(row) => row.name}
          initialSort={{ key: "name" }}
          selectedIds={selected()}
          onSelectionChange={(rows) => setSelected(rows.map((row) => row.name))}
          sort={sort()}
          onSortChange={setSort}
          selectable
        />
      </Show>
    ));
    mounted.push(m);
    flush();
    await tick();
    const names = () =>
      [...m.host.querySelectorAll("tbody tr")].map((row) => row.lastElementChild?.textContent);
    expect(names()).toEqual(["Ada", "Bea", "Cleo"]);
    m.host.querySelector<HTMLInputElement>("tbody tr input")!.click();
    flush();
    await waitUntil(() => selected().length === 1);
    m.host.querySelector<HTMLButtonElement>("thead button")!.click();
    flush();
    await waitUntil(() => names()[0] === "Cleo");

    setVisible(false);
    flush();
    await tick();
    setColumns([
      { key: "age", header: "Age" },
      { key: "name", header: "Name" },
    ]);
    setVisible(true);
    flush();
    await tick();
    expect(
      [...m.host.querySelectorAll("tbody tr[data-state=selected]")].map(
        (row) => row.lastElementChild?.textContent,
      ),
    ).toEqual(["Ada"]);
    expect(names()).toEqual(["Cleo", "Bea", "Ada"]);
    expect(
      [...m.host.querySelectorAll("thead th")]
        .find((th) => th.textContent?.includes("Name"))
        ?.getAttribute("aria-sort"),
    ).toBe("descending");

    setSelected([]);
    setSort(null);
    flush();
    await waitUntil(() => m.host.querySelectorAll("tbody tr[data-state=selected]").length === 0);
    expect(names()).toEqual(["Cleo", "Ada", "Bea"]);
    expect(m.host.querySelector("[aria-sort]")).toBeNull();

    setVisible(false);
    flush();
    await tick();
    setColumns([{ key: "name", header: "Name" }]);
    setSelected(["Bea"]);
    setSort({ key: "age" });
    setVisible(true);
    flush();
    await tick();
    expect(names()).toEqual(["Bea", "Cleo", "Ada"]);
    expect(
      m.host.querySelector("tbody tr[data-state=selected]")?.lastElementChild?.textContent,
    ).toBe("Bea");
    expect(m.host.querySelectorAll("thead th")).toHaveLength(2);
    m.host.querySelector<HTMLButtonElement>("thead button")!.click();
    flush();
    await waitUntil(() => sort()?.key === "name");
    expect(names()).toEqual(["Ada", "Bea", "Cleo"]);
    m.host.querySelector<HTMLInputElement>("thead input")!.click();
    flush();
    await waitUntil(() => selected().length === 3);
    expect([...m.host.querySelectorAll("tbody tr[data-state=selected]")]).toHaveLength(3);
  });
});

test("DataTable bulkActions show in the selection bar only while rows are selected", async () => {
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const m = mount(() => (
    <DataTable
      data={[
        { id: "a", name: "Ada" },
        { id: "b", name: "Bea" },
      ]}
      getRowId={(row) => row.id}
      columns={[{ key: "name", header: "Name" }]}
      searchable
      selectable
      selectedIds={selected()}
      onSelectionChange={(rows) => setSelected(rows.map((row) => row.id))}
      bulkActions={<button type="button">Remove selected</button>}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const bar = () => m.host.querySelector('[data-slot="data-table-bulk-bar"]');
  expect(bar()).toBeNull();
  expect(m.host.textContent).not.toContain("Remove selected");
  setSelected(["a", "b"]);
  flush();
  await waitUntil(() => bar() !== null);
  expect(bar()!.textContent).toBe("2 selectedRemove selectedClear");
  const clear = [...bar()!.querySelectorAll("button")].find((b) => b.textContent === "Clear")!;
  clear.focus();
  clear.click();
  flush();
  await waitUntil(() => bar() === null);
  expect(selected()).toEqual([]);
  // Focus moves from Clear to the search that replaces the bar.
  const search = m.host.querySelector('input[placeholder="Search"]');
  expect(search).not.toBeNull();
  await waitUntil(() => document.activeElement === search);
});

test("the selection bar keeps the toolbar's place, is announced from the first row, and a bulk remove returns focus", async () => {
  const [rows, setRows] = createSignal([
    { id: "a", name: "Ada" },
    { id: "b", name: "Bea" },
  ]);
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const m = mount(() => (
    <DataTable
      data={rows()}
      getRowId={(row) => row.id}
      columns={[{ key: "name", header: "Name" }]}
      selectable
      selectedIds={selected()}
      onSelectionChange={(picked) => setSelected(picked.map((row) => row.id))}
      bulkActions={
        <button
          type="button"
          onClick={() => {
            // A bulk remove: the refetch drops the rows, and the selection with them.
            setRows((all) => all.filter((row) => !selected().includes(row.id)));
            setSelected([]);
          }}
        >
          Remove selected
        </button>
      }
      actions={<button type="button">New</button>}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  // No search, but the toolbar is there before any selection, holding the actions at its end.
  const toolbar = m.host.querySelector('[data-slot="data-table-toolbar"]')!;
  expect(toolbar).not.toBeNull();
  expect(toolbar.textContent).toBe("New");
  const live = m.host.querySelector('[aria-live="polite"]')!;
  expect(live.textContent).toBe("");
  setSelected(["a"]);
  flush();
  await waitUntil(() => m.host.querySelector('[data-slot="data-table-bulk-bar"]') !== null);
  expect(m.host.querySelector('[data-slot="data-table-toolbar"]')).toBe(toolbar);
  expect(m.host.querySelector('[aria-live="polite"]')).toBe(live);
  expect(live.textContent).toBe("1 selected");
  const remove = [...toolbar.querySelectorAll("button")].find(
    (b) => b.textContent === "Remove selected",
  )!;
  remove.focus();
  remove.click();
  flush();
  await waitUntil(() => m.host.querySelector('[data-slot="data-table-bulk-bar"]') === null);
  expect(m.host.querySelectorAll("tbody tr")).toHaveLength(1);
  // Without a search, focus goes to Select all.
  await waitUntil(
    () =>
      document.activeElement?.closest('[aria-label="Select all rows"], [data-slot="checkbox"]') !==
        null && m.host.contains(document.activeElement),
  );
});

test("a date column decides date-only once: UTC midnight among instants keeps its time", async () => {
  const midnight = new Date("2026-11-16T00:00:00Z");
  const m = mount(() => (
    <DataTable
      data={[
        { id: "a", day: midnight, at: midnight },
        { id: "b", day: new Date("2026-11-17T00:00:00Z"), at: new Date("2026-11-16T09:30:00Z") },
      ]}
      getRowId={(row) => row.id}
      columns={[
        { key: "day", header: "Day" },
        { key: "at", header: "At" },
      ]}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const cells = [...m.host.querySelectorAll("tbody tr:first-child td")].map(
    (cell) => cell.textContent,
  );
  expect(cells).toEqual([
    "Nov 16, 2026",
    midnight.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }),
  ]);
});

test("DataTable empty replaces emptyText when there are no rows", async () => {
  const m = mount(() => (
    <DataTable
      data={[] as { id: string; name: string }[]}
      columns={[{ key: "name", header: "Name" }]}
      emptyText="No people."
      empty={<p data-testid="custom-empty">Nothing matches the filters.</p>}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect(m.host.querySelector('[data-testid="custom-empty"]')).not.toBeNull();
  expect(m.host.textContent).not.toContain("No people.");
});

describe("DataTable grouping", () => {
  test("groups precede user sorting, repeat across pages, and count filtered rows while selection stays row-based", async () => {
    const selected: string[][] = [];
    const m = mount(() => (
      <DataTable
        data={[
          { id: "c", name: "Keep C", status: "open" },
          { id: "d", name: "Keep D", status: "done" },
          { id: "a", name: "Keep A", status: "open" },
          { id: "b", name: "Drop B", status: "open" },
        ]}
        columns={[{ key: "name", header: "Name" }]}
        groupBy={{ key: "status", order: ["open", "done"] }}
        initialSort={{ key: "name" }}
        pageSize={2}
        searchable
        selectable
        getRowId={(row) => row.id}
        onSelectionChange={(rows) => selected.push(rows.map((row) => row.id))}
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    const headers = () =>
      [...m.host.querySelectorAll("tbody tr[data-group]")].map((row) => row.textContent);
    const names = () =>
      [...m.host.querySelectorAll("tbody tr:not([data-group])")].map(
        (row) => row.lastElementChild?.textContent,
      );
    expect(headers()).toEqual(["open (3)"]);
    expect(names()).toEqual(["Drop B", "Keep A"]);
    expect(m.host.querySelector("tbody tr[data-group] td")?.getAttribute("colspan")).toBe("2");
    m.host.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!.click();
    flush();
    await waitUntil(
      () => m.host.querySelector('[data-slot="data-table-page"]')?.textContent === "3\u20134 of 4",
    );
    expect(headers()).toEqual(["open (3)", "done (1)"]);
    expect(names()).toEqual(["Keep C", "Keep D"]);
    const search = m.host.querySelector<HTMLInputElement>('input[placeholder="Search"]')!;
    search.value = "Keep";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    await waitUntil(() => headers()[0] === "open (2)");
    expect(names()).toEqual(["Keep A", "Keep C"]);
    m.host.querySelector<HTMLInputElement>("tbody tr:not([data-group]) input")!.click();
    flush();
    await waitUntil(() => selected.length > 0);
    expect(selected.at(-1)).toEqual(["a"]);
    const sort = m.host.querySelector<HTMLButtonElement>("thead button")!;
    sort.click();
    flush();
    await waitUntil(() => names()[0] === "Keep C");
    expect(headers()).toEqual(["open (2)"]);
    expect(names()).toEqual(["Keep C", "Keep A"]);
    expect(m.host.querySelector('[data-slot="data-table-bulk-bar"]')?.textContent).toContain(
      "1 selected",
    );
  });

  test("date buckets remain ascending while sorting that date field within each bucket", async () => {
    const date = (day: number, hour: number) => new Date(2026, 9, day, hour);
    const m = mount(() => (
      <DataTable
        data={[
          { name: "Later day", at: date(9, 10) },
          { name: "Early", at: date(8, 9) },
          { name: "Late", at: date(8, 17) },
          { name: "Missing", at: null },
        ]}
        columns={[
          { key: "name", header: "Name" },
          { key: "at", header: "Date" },
        ]}
        groupBy={{ key: "at", bucket: "day" }}
        initialSort={{ key: "at", descending: true }}
      />
    ));
    mounted.push(m);
    flush();
    await tick();
    const names = () =>
      [...m.host.querySelectorAll("tbody tr:not([data-group])")].map(
        (row) => row.firstElementChild?.textContent,
      );
    const headers = () =>
      [...m.host.querySelectorAll("tbody tr[data-group]")].map((row) => row.textContent);
    // Day headings in words, ordered by the day.
    expect(headers()).toEqual(["Oct 8, 2026 (2)", "Oct 9, 2026 (1)", "(null) (1)"]);
    expect(names()).toEqual(["Late", "Early", "Later day", "Missing"]);
    [...m.host.querySelectorAll<HTMLButtonElement>("thead button")]
      .find((button) => button.textContent?.includes("Date"))!
      .click();
    flush();
    await waitUntil(() => names()[0] === "Early");
    expect(headers()).toEqual(["Oct 8, 2026 (2)", "Oct 9, 2026 (1)", "(null) (1)"]);
    expect(names()).toEqual(["Early", "Late", "Later day", "Missing"]);
  });
});

test("DataTable tones match enum and boolean text, keep unmatched cells plain and follow changed rules", async () => {
  const [tones, setTones] = createSignal<
    readonly { key: "status" | "active"; value: string; tone: "success" | "warning" }[]
  >([
    { key: "status", value: "done", tone: "success" },
    { key: "active", value: "true", tone: "warning" },
  ]);
  const m = mount(() => (
    <DataTable
      data={[
        { status: "done", active: true },
        { status: "open", active: false },
      ]}
      columns={[
        { key: "status", header: "Status" },
        { key: "active", header: "Active" },
      ]}
      tones={tones()}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  expect(m.host.querySelector("tbody .bg-success")?.textContent).toBe("done");
  // A boolean rule matches "true" and the badge shows the value as Yes.
  expect(m.host.querySelector("tbody .bg-warning")?.textContent).toBe("Yes");
  const last = m.host.querySelector("tbody tr:last-child")!;
  expect([...last.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["open", "No"]);
  expect(last.querySelector(".inline-flex")).toBeNull();
  setTones([{ key: "status", value: "open", tone: "warning" }]);
  flush();
  await waitUntil(() => m.host.querySelector("tbody .bg-warning")?.textContent === "open");
  expect(m.host.querySelector("tbody .bg-success")).toBeNull();
  expect(
    [...m.host.querySelectorAll("tbody .inline-flex")].map((badge) => badge.textContent),
  ).toEqual(["open"]);
});

test("DataTable keeps a row's cell content and its local state when refetched rows keep their ids", async () => {
  const [data, setData] = createSignal([
    { id: "a", name: "Ada", score: 1 },
    { id: "b", name: "Bea", score: 2 },
  ]);
  let mounts = 0;
  // Row-local state, like an open Edit dialog: it lives only while its cell content stays mounted.
  const RowState = (props: { readonly id: string }) => {
    mounts++;
    const [open, setOpen] = createSignal(false);
    return (
      <button data-action={props.id} onClick={() => setOpen(true)}>
        {open() ? "Editing" : "Edit"}
      </button>
    );
  };
  const m = mount(() => (
    <DataTable
      data={data()}
      getRowId={(row) => row.id}
      columns={[
        { key: "name", header: "Name", cell: (row) => <i>{row.name}</i> },
        { key: "score", header: "Score" },
        { key: "id", header: "", sortable: false, cell: (row) => <RowState id={row.id} /> },
      ]}
    />
  ));
  mounted.push(m);
  flush();
  await tick();
  const action = () => m.host.querySelector<HTMLButtonElement>('[data-action="a"]')!;
  const rowNode = action().closest("tr");
  action().click();
  flush();
  await waitUntil(() => action().textContent === "Editing");
  expect(mounts).toBe(2);

  // A refetch: new objects with the same ids, one changed value.
  setData([
    { id: "a", name: "Ada Lovelace", score: 3 },
    { id: "b", name: "Bea", score: 2 },
  ]);
  flush();
  await waitUntil(() => m.host.querySelector("tbody i")?.textContent === "Ada Lovelace");
  expect([...rowNode!.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual([
    "Ada Lovelace",
    "3",
    "Editing",
  ]);
  expect(action().closest("tr")).toBe(rowNode);
  expect(rowNode!.isConnected).toBe(true);
  expect(mounts).toBe(2);
});

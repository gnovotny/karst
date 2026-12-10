// @vitest-environment jsdom
// Enum value colors from field metadata reach record views, forms and filters.
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { CreateRecordForm } from "../src/solid/composite/create-record-form";
import { DataTable } from "../src/solid/composite/data-table";
import { DetailList } from "../src/solid/composite/detail-list";
import { FilterBar } from "../src/solid/composite/filter-bar";
import { RecordCards } from "../src/solid/composite/record-cards";
import { recordValueColor, type RecordColors } from "../src/solid/composite/record-value";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

let restoreDom: (() => void) | undefined;
const mounted: Array<{ dispose(): void }> = [];
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
});
async function settle() {
  flush();
  await tick();
  flush();
}
async function render(fn: Parameters<typeof mount>[0]) {
  const view = mount(fn);
  mounted.push(view);
  await settle();
  return view.host;
}

type Task = { id: string; title: string; status: string | null; ownerId?: string };
const colors: RecordColors<Task> = [
  { key: "status", value: "open", color: "blue" },
  { key: "status", value: "done", color: "green" },
];
/** The palette hue a rendered Badge shows, from its `bg-tag-<hue>` class; undefined for plain text. */
const hueOf = (element: Element | null | undefined): string | undefined =>
  element?.querySelector("[class*='bg-tag-']")?.className.match(/\bbg-tag-(\w+)\b/)?.[1];

describe("recordValueColor", () => {
  test("finds the hue of a field's value; other fields, values and non-strings have none", () => {
    expect(recordValueColor(colors, "status", "done")).toBe("green");
    expect(recordValueColor(colors, "title", "done")).toBeUndefined();
    expect(recordValueColor(colors, "status", "blocked")).toBeUndefined();
    expect(recordValueColor(colors, "status", null)).toBeUndefined();
    expect(recordValueColor(undefined, "status", "done")).toBeUndefined();
  });
});

describe("record views", () => {
  const rows: Task[] = [
    { id: "t1", title: "Ship", status: "done" },
    { id: "t2", title: "Plan", status: null },
  ];

  test("DataTable shows a colored value as a Badge in its hue; a matching tone wins", async () => {
    const host = await render(() => (
      <DataTable
        data={rows}
        getRowId={(row) => row.id}
        colors={colors}
        columns={[
          { key: "title", header: "Title" },
          { key: "status", header: "Status" },
        ]}
      />
    ));
    const cells = [...host.querySelectorAll("tbody tr")].map((row) => [
      ...row.querySelectorAll("td"),
    ]);
    expect(cells.map((row) => row.map((cell) => hueOf(cell)))).toEqual([
      [undefined, "green"],
      [undefined, undefined],
    ]);
    const toned = await render(() => (
      <DataTable
        data={rows}
        getRowId={(row) => row.id}
        colors={colors}
        tones={[{ key: "status", value: "done", tone: "success" }]}
        columns={[{ key: "status", header: "Status" }]}
      />
    ));
    expect(hueOf(toned.querySelector("tbody td"))).toBeUndefined();
  });

  test("DetailList and RecordCards color enum values", async () => {
    const detail = await render(() => (
      <DetailList
        record={rows[0]!}
        fields={[
          { key: "title", label: "Title" },
          { key: "status", label: "Status" },
        ]}
        colors={colors}
      />
    ));
    expect([...detail.querySelectorAll("dd")].map((cell) => hueOf(cell))).toEqual([
      undefined,
      "green",
    ]);
    const cards = await render(() => (
      <RecordCards
        data={[{ id: "t3", title: "Ship", status: "open" } satisfies Task as Task]}
        getRowId={(row) => row.id}
        titleKey="title"
        descriptionKey="status"
        colors={colors}
      />
    ));
    expect(hueOf(cards)).toBe("blue");
  });

  test("a relationship label wins over a color for the same key", async () => {
    const labelled = [
      {
        id: "t1",
        title: "Ship",
        status: "u1",
        _labels: { status: { collection: "users", label: "Ada" } },
      },
    ];
    const host = await render(() => (
      <DetailList
        record={labelled[0]!}
        fields={[{ key: "status", label: "Status" }]}
        colors={[{ key: "status", value: "u1", color: "red" }]}
      />
    ));
    expect(host.querySelector("dd")!.textContent).toBe("Ada");
    expect(hueOf(host.querySelector("dd"))).toBeUndefined();
  });
});

describe("forms and filters", () => {
  test("FilterBar shows each enum option as a Badge in its hue, by value", async () => {
    const host = await render(() => (
      <FilterBar
        onChange={() => {}}
        fields={[
          {
            name: "status",
            label: "Status",
            kind: "enum",
            options: ["open", "done", "blocked"],
            colors: [
              { value: "done", color: "green" },
              { value: "open", color: "blue" },
            ],
          },
        ]}
      />
    ));
    const buttons = [...host.querySelectorAll('[data-filter-field="status"] button')];
    expect(buttons.map((button) => [button.textContent, hueOf(button)])).toEqual([
      ["open", "blue"],
      ["done", "green"],
      ["blocked", undefined],
    ]);
  });

  test("CreateRecordForm shows enum options as Badges in their hues", async () => {
    await render(() => (
      <CreateRecordForm
        label="Create"
        run={async () => {}}
        fields={[
          {
            name: "status",
            label: "Status",
            input: "enum",
            required: true,
            options: ["open", "done"],
            colors: [
              { value: "open", color: "blue" },
              { value: "done", color: "green" },
            ],
          },
        ]}
      />
    ));
    const trigger = document.querySelector<HTMLElement>('button[aria-label="Status"]')!;
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await settle();
    await waitUntil(() => document.querySelectorAll('[role="option"]').length === 2);
    expect(
      [...document.querySelectorAll('[role="option"]')].map((option) => [
        option.textContent?.trim(),
        hueOf(option),
      ]),
    ).toEqual([
      ["open", "blue"],
      ["done", "green"],
    ]);
  });
});

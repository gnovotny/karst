// @vitest-environment jsdom
// A multiple enum field (`multiple: true`, a set of its values) in record views, forms and filters.
import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { filterBarWhere } from "../src/logic/filter-bar-where";
import {
  CreateRecordForm,
  type CreateRecordField,
} from "../src/solid/composite/create-record-form";
import { DataTable } from "../src/solid/composite/data-table";
import { DetailList } from "../src/solid/composite/detail-list";
import { FilterBar, filterBarQueryWhere } from "../src/solid/composite/filter-bar";
import type { FilterBarField } from "../src/solid/composite/filter-bar";
import { InlineField } from "../src/solid/composite/inline-field";
import { RecordValue, type RecordColors } from "../src/solid/composite/record-value";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

let restoreDom: (() => void) | undefined;
const mounted: Array<{ dispose(): void }> = [];
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  while (mounted.length) mounted.pop()!.dispose();
  document.body.replaceChildren();
});
async function settle() {
  flush();
  await tick();
  flush();
}
async function render(fn: () => JSX.Element) {
  const view = mount(fn);
  mounted.push(view);
  await settle();
  return view.host;
}
function button(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) =>
      element.textContent?.trim() === text || element.getAttribute("aria-label") === text,
  )!;
}
async function click(element: HTMLElement) {
  element.click();
  await settle();
}

const FLATMATES = ["Ana", "Ben", "Chloe", "Dev"];
const TAGS = ["Food", "Rent", "Utilities", "Internet", "Cleaning", "Transport", "Furniture"];
const hues = [
  { value: "Ana", color: "blue" },
  { value: "Ben", color: "green" },
  { value: "Chloe", color: "amber" },
  { value: "Dev", color: "purple" },
] as const;

type Expense = { id: string; title: string; sharedBy: string[] | null };
const colors: RecordColors<Expense> = hues.map((hue) => ({ key: "sharedBy", ...hue }));

/** Each badge's text and palette hue, in order. */
const badges = (element: Element | null | undefined) =>
  [...(element?.querySelectorAll("[data-slot='record-value-badges'] > *") ?? [])].map((badge) => [
    badge.textContent,
    badge.className.match(/\bbg-tag-(\w+)\b/)?.[1],
  ]);

describe("record views", () => {
  test("RecordValue shows each value as a Badge in its hue, in the colors' order", async () => {
    const host = await render(() => (
      <div>
        <p id="ordered">
          <RecordValue value={["Dev", "Ana"]} colors={hues} />
        </p>
        <p id="plain">
          <RecordValue value={["Dev", "Ana"]} />
        </p>
        <p id="empty">
          <RecordValue value={null} colors={hues} />
          <RecordValue value={[]} colors={hues} />
        </p>
      </div>
    ));
    expect(badges(host.querySelector("#ordered"))).toEqual([
      ["Ana", "blue"],
      ["Dev", "purple"],
    ]);
    // Without colors the values keep their stored order, as secondary badges.
    expect(badges(host.querySelector("#plain"))).toEqual([
      ["Dev", undefined],
      ["Ana", undefined],
    ]);
    expect(host.querySelector("#empty")!.textContent).toBe("");
  });

  // Their layout, one line in a table cell and wrapped elsewhere, is checked in the browser lane
  // (catalog-surface-states-browser).
  test("DataTable and DetailList show the badges in declared order; a cell's title is the stored text", async () => {
    const rows: Expense[] = [
      { id: "e1", title: "Groceries", sharedBy: ["Dev", "Ana"] },
      { id: "e2", title: "Rent", sharedBy: null },
    ];
    const host = await render(() => (
      <DataTable
        data={rows}
        getRowId={(row) => row.id}
        colors={colors}
        columns={[
          { key: "title", header: "Title" },
          { key: "sharedBy", header: "Shared by" },
        ]}
      />
    ));
    const cell = host.querySelector("tbody tr td:last-child")!;
    expect(badges(cell)).toEqual([
      ["Ana", "blue"],
      ["Dev", "purple"],
    ]);
    expect(cell.querySelector("[title]")!.getAttribute("title")).toBe("Dev, Ana");
    // No value shows nothing.
    expect(host.querySelector("tbody tr:last-child td:last-child")!.textContent).toBe("");

    const detail = await render(() => (
      <DetailList
        record={rows[0]}
        colors={colors}
        fields={[{ key: "sharedBy", label: "Shared by" }]}
      />
    ));
    expect(badges(detail).map(([text]) => text)).toEqual(["Ana", "Dev"]);
  });
});

describe("forms", () => {
  const sharedBy = (required: boolean, options = FLATMATES): CreateRecordField => ({
    name: "sharedBy",
    label: "Shared by",
    input: "enum",
    multiple: true,
    required,
    options,
    colors: hues.filter((hue) => options.includes(hue.value)),
  });
  const box = (label: string) =>
    [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
      (input) => document.querySelector(`label[for="${input.id}"]`)?.textContent === label,
    )!;

  test("six options or fewer are checkboxes: picks submit in the options' order, none on a create is left out", async () => {
    const calls: unknown[] = [];
    const host = await render(() => (
      <CreateRecordForm
        fields={[
          { name: "title", label: "Title", input: "text", required: false },
          sharedBy(false),
        ]}
        run={async (values) => {
          calls.push(values);
        }}
      />
    ));
    expect(host.querySelector("legend")!.textContent).toBe("Shared by");
    expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(4);
    expect(host.querySelector('input[role="combobox"]')).toBeNull();
    await click(box("Dev"));
    await click(box("Ana"));
    await click(button("Create"));
    await waitUntil(() => calls.length === 1);
    expect(calls[0]).toEqual({ sharedBy: ["Ana", "Dev"] });
    // The form resets after a save; nothing picked leaves the field out.
    await click(button("Create"));
    await waitUntil(() => calls.length === 2);
    expect(calls[1]).toEqual({});
  });

  test("a required multiple enum blocks the submit while nothing is picked", async () => {
    const calls: unknown[] = [];
    const host = await render(() => (
      <CreateRecordForm
        fields={[sharedBy(true)]}
        run={async (values) => {
          calls.push(values);
        }}
      />
    ));
    await click(box("Ben"));
    await click(box("Ben"));
    await click(button("Create"));
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("Required: Shared by");
    expect(calls).toEqual([]);
    await click(box("Chloe"));
    await click(button("Create"));
    await waitUntil(() => calls.length === 1);
    expect(calls).toEqual([{ sharedBy: ["Chloe"] }]);
  });

  test("more than six options are a combobox of chips; an edit loads the picks and clearing them saves null", async () => {
    const calls: unknown[] = [];
    await render(() => (
      <CreateRecordForm
        fields={[{ ...sharedBy(false, TAGS), name: "tags", label: "Tags" }]}
        loadInitialValues={async () => ({ tags: ["Rent", "Food"] })}
        run={async (values) => {
          calls.push(values);
        }}
      />
    ));
    await click(button("Edit"));
    await waitUntil(
      () => document.querySelector('[role="dialog"] input[role="combobox"]') !== null,
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const chips = () =>
      [...dialog.querySelectorAll('[data-slot="combobox-chip"]')].map((chip) => chip.textContent);
    expect(chips()).toEqual(["Rent", "Food"]);
    expect(dialog.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    await click(button("Remove Food"));
    await click(button("Save"));
    await waitUntil(() => calls.length === 1);
    expect(calls[0]).toEqual({ tags: ["Rent"] });
    await click(button("Edit"));
    await waitUntil(() => document.querySelector('[data-slot="combobox-chip"]') !== null);
    await click(button("Remove Rent"));
    await click(button("Remove Food"));
    await click(button("Save"));
    await waitUntil(() => calls.length === 2);
    expect(calls[1]).toEqual({ tags: null });
  });

  test("InlineField saves the picks, and null once none is left", async () => {
    const calls: unknown[] = [];
    const host = await render(() => (
      <InlineField
        id="e1"
        record={{ sharedBy: ["Ben", "Ana"] }}
        field={sharedBy(false) as Parameters<typeof InlineField>[0]["field"]}
        run={async (_id, value) => {
          calls.push(value);
        }}
      />
    ));
    expect(host.querySelector("[data-inline-field-value]")!.textContent).toBe("Ben, Ana");
    await click(button("Edit Shared by"));
    expect(box("Ana").checked).toBe(true);
    await click(box("Dev"));
    await click(button("Save"));
    await waitUntil(() => calls.length === 1);
    expect(calls[0]).toEqual(["Ana", "Ben", "Dev"]);
    await click(button("Edit Shared by"));
    for (const name of ["Ana", "Ben"]) await click(box(name));
    await click(button("Save"));
    await waitUntil(() => calls.length === 2);
    expect(calls[1]).toBeNull();
  });

  // A held value the options no longer list (Zed) stays picked, after the listed ones, until the
  // person takes it out; nothing drops it silently.
  test("a checkbox edit keeps an unlisted held value unless it is unchecked", async () => {
    const calls: unknown[] = [];
    await render(() => (
      <CreateRecordForm
        fields={[sharedBy(false)]}
        loadInitialValues={async () => ({ sharedBy: ["Ana", "Zed"] })}
        run={async (values) => {
          calls.push(values);
        }}
      />
    ));
    await click(button("Edit"));
    await waitUntil(
      () => document.querySelector('[role="dialog"] input[type="checkbox"]') !== null,
    );
    // Four listed boxes, then Zed: still a checkbox group, which six listed options decide.
    expect(
      [...document.querySelectorAll('[role="dialog"] input[type="checkbox"]')].map(
        (input) => document.querySelector(`label[for="${input.id}"]`)!.textContent,
      ),
    ).toEqual(["Ana", "Ben", "Chloe", "Dev", "Zed"]);
    expect(box("Zed").checked).toBe(true);
    await click(box("Ben"));
    await click(button("Save"));
    await waitUntil(() => calls.length === 1);
    expect(calls[0]).toEqual({ sharedBy: ["Ana", "Ben", "Zed"] });
    await click(button("Edit"));
    await waitUntil(
      () => document.querySelector('[role="dialog"] input[type="checkbox"]') !== null,
    );
    await click(box("Zed"));
    await click(button("Save"));
    await waitUntil(() => calls.length === 2);
    expect(calls[1]).toEqual({ sharedBy: ["Ana"] });
  });

  test("a combobox edit keeps an unlisted held value as a chip unless it is removed", async () => {
    const calls: unknown[] = [];
    await render(() => (
      <CreateRecordForm
        fields={[{ ...sharedBy(false, TAGS), name: "tags", label: "Tags" }]}
        loadInitialValues={async () => ({ tags: ["Zed", "Rent"] })}
        run={async (values) => {
          calls.push(values);
        }}
      />
    ));
    await click(button("Edit"));
    await waitUntil(() => document.querySelector('[data-slot="combobox-chip"]') !== null);
    const chips = () =>
      [...document.querySelectorAll('[data-slot="combobox-chip"]')].map((chip) => chip.textContent);
    expect(chips()).toEqual(["Zed", "Rent"]);
    await click(button("Remove Rent"));
    await click(button("Save"));
    await waitUntil(() => calls.length === 1);
    expect(calls[0]).toEqual({ tags: ["Zed"] });
    await click(button("Edit"));
    await waitUntil(() => document.querySelector('[data-slot="combobox-chip"]') !== null);
    // The loader answers the same record again.
    await click(button("Remove Zed"));
    await click(button("Save"));
    await waitUntil(() => calls.length === 2);
    expect(calls[1]).toEqual({ tags: ["Rent"] });
  });

  test("InlineField keeps an unlisted held value unless it is unchecked", async () => {
    const calls: unknown[] = [];
    await render(() => (
      <InlineField
        id="e1"
        record={{ sharedBy: ["Zed", "Ben"] }}
        field={sharedBy(false) as Parameters<typeof InlineField>[0]["field"]}
        run={async (_id, value) => {
          calls.push(value);
        }}
      />
    ));
    await click(button("Edit Shared by"));
    await click(box("Ana"));
    await click(button("Save"));
    await waitUntil(() => calls.length === 1);
    expect(calls[0]).toEqual(["Ana", "Ben", "Zed"]);
    await click(button("Edit Shared by"));
    await click(box("Zed"));
    await click(button("Save"));
    await waitUntil(() => calls.length === 2);
    expect(calls[1]).toEqual(["Ben"]);
  });
});

describe("FilterBar", () => {
  const fields: readonly FilterBarField[] = [
    { name: "sharedBy", label: "Shared by", kind: "enum", multiple: true, options: FLATMATES },
    { name: "tags", label: "Tags", kind: "enum", multiple: true, options: TAGS },
    {
      name: "preset:0",
      label: "Ana's",
      kind: "preset",
      conditions: [{ sharedBy: { includes_any: ["Ana"] } }],
    },
  ];

  test("picks emit includes_any, never in, and keep the URL form of a single enum", async () => {
    const calls: { where: Record<string, unknown>; query: Record<string, unknown> }[] = [];
    const host = await render(() => (
      <FilterBar fields={fields} onChange={(where, query) => calls.push({ where, query })} />
    ));
    const pill = (label: string) =>
      [...host.querySelectorAll<HTMLElement>('[data-filter-field="sharedBy"] button')].find(
        (element) => element.textContent === label,
      )!;
    await click(pill("Dev"));
    await click(pill("Ben"));
    await waitUntil(() => calls.length === 2);
    expect(calls[1]).toEqual({
      where: { and: [{ sharedBy: { includes_any: ["Dev", "Ben"] } }] },
      query: { sharedBy: ["Dev", "Ben"], tags: null, preset: null },
    });
    expect(filterBarWhere(calls[1]!.where)).toBe(calls[1]!.where);
    // A preset's includes_any condition joins the list as written.
    await click(button("Ana's"));
    await waitUntil(() => calls.length === 3);
    expect(calls[2]!.where).toEqual({
      and: [
        { sharedBy: { includes_any: ["Dev", "Ben"] } },
        { sharedBy: { includes_any: ["Ana"] } },
      ],
    });
    expect(filterBarWhere(calls[2]!.where)).toBe(calls[2]!.where);
  });

  test("the URL's repeated keys read back as includes_any, values outside the options dropped", () => {
    expect(
      filterBarQueryWhere(fields, { sharedBy: ["Ben", "Eve"], tags: "Rent", preset: "Ana's" }),
    ).toEqual({
      and: [
        { sharedBy: { includes_any: ["Ben"] } },
        { tags: { includes_any: ["Rent"] } },
        { sharedBy: { includes_any: ["Ana"] } },
      ],
    });
  });
});

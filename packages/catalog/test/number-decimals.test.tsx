// @vitest-environment jsdom
// A number field's declared decimals reach record views and form inputs: 5.2 at 2 shows "5.20".
import type { JSX } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { CreateRecordForm } from "../src/solid/composite/create-record-form";
import { DataTable } from "../src/solid/composite/data-table";
import { DetailList } from "../src/solid/composite/detail-list";
import { RecordCards } from "../src/solid/composite/record-cards";
import { RecordListView } from "../src/solid/composite/record-list-view";
import { numberText } from "../src/solid/composite/record-values";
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
async function render(fn: () => JSX.Element) {
  const view = mount(fn);
  mounted.push(view);
  await settle();
  return view.host;
}

type Item = { id: string; name: string; price: number | null; stock: number };
const rows: Item[] = [
  { id: "i1", name: "Rye loaf", price: 5.2, stock: 12000 },
  { id: "i2", name: "Croissant", price: 5, stock: 3 },
  { id: "i3", name: "Gift box", price: 1234.5, stock: 0 },
];
const decimals = { price: 2 };

describe("numberText", () => {
  test("decimals fix the digits after the point; grouping still starts at five digits", () => {
    expect([5.2, 5, 1234.5, 12000, 0.005].map((value) => numberText(value, 2))).toEqual([
      "5.20",
      "5.00",
      "1234.50",
      "12,000.00",
      "0.01",
    ]);
    expect(numberText(5.25, 0)).toBe("5");
    // A negative value that rounds to zero shows no sign.
    expect([-0.001, -5.2].map((value) => numberText(value, 2))).toEqual(["0.00", "-5.20"]);
    expect([5.2, 12000].map((value) => numberText(value))).toEqual(["5.2", "12,000"]);
  });
});

describe("record views", () => {
  test("DataTable cells show the field's decimals; other number fields keep theirs", async () => {
    const host = await render(() => (
      <DataTable
        data={rows}
        getRowId={(row) => row.id}
        decimals={decimals}
        columns={[
          { key: "price", header: "Price" },
          { key: "stock", header: "Stock" },
        ]}
      />
    ));
    expect(
      [...host.querySelectorAll("tbody tr")].map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent),
      ),
    ).toEqual([
      ["5.20", "12,000"],
      ["5.00", "3"],
      ["1234.50", "0"],
    ]);
  });

  test("DetailList and RecordCards show the field's decimals", async () => {
    const detail = await render(() => (
      <DetailList
        record={rows[1]!}
        fields={[
          { key: "name", label: "Name" },
          { key: "price", label: "Price" },
        ]}
        decimals={decimals}
      />
    ));
    expect([...detail.querySelectorAll("dd")].map((cell) => cell.textContent)).toEqual([
      "Croissant",
      "5.00",
    ]);
    const cards = await render(() => (
      <RecordCards
        data={[rows[0]!]}
        getRowId={(row) => row.id}
        titleKey="name"
        fields={[{ key: "price", header: "Price" }]}
        decimals={decimals}
      />
    ));
    expect(cards.textContent).toContain("5.20");
    expect(cards.textContent).not.toContain("5.2 ");
  });

  test("RecordListView passes decimals to its table and its cards", async () => {
    for (const presentation of ["table", "cards"] as const) {
      const host = await render(() => (
        <RecordListView
          page={() => ({ rows })}
          titleKey="name"
          columns={[
            { key: "name", header: "Name" },
            { key: "price", header: "Price" },
          ]}
          decimals={decimals}
          presentation={presentation}
        />
      ));
      await waitUntil(() => host.textContent?.includes("Rye loaf") === true);
      expect(host.textContent).toContain("5.20");
      expect(host.textContent).toContain("1234.50");
    }
  });
});

describe("forms", () => {
  test("a number input with decimals shows the loaded value with them and steps by 0.01", async () => {
    const calls: unknown[] = [];
    await render(() => (
      <CreateRecordForm
        label="Edit"
        fields={[{ name: "price", label: "Price", input: "number", required: true }]}
        decimals={decimals}
        loadInitialValues={async () => ({ price: 5.2 })}
        run={async (value) => {
          calls.push(value);
        }}
      />
    ));
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((element) => element.textContent?.trim() === "Edit")!
      .click();
    await settle();
    await waitUntil(() => !!document.querySelector('[role="dialog"] input'));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const input = dialog.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
    await waitUntil(() => input.value === "5.20");
    dialog.querySelector<HTMLElement>('[aria-label="Increase Price"]')!.click();
    await settle();
    expect(input.value).toBe("5.21");
    [...dialog.querySelectorAll<HTMLButtonElement>("button")]
      .find((element) => element.textContent?.trim() === "Save")!
      .click();
    await settle();
    await waitUntil(() => calls.length === 1);
    expect(calls).toEqual([{ price: 5.21 }]);
  });

  // Types like a browser: each key inserts at the caret, then fires an insertText input event.
  function type(input: HTMLInputElement, text: string) {
    input.focus();
    for (const char of text) {
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      input.value = input.value.slice(0, start) + char + input.value.slice(end);
      input.setSelectionRange(start + 1, start + 1);
      input.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText", data: char }),
      );
      flush();
    }
  }
  async function priceForm(decimals: { price: number } | undefined, calls: unknown[] = []) {
    const host = await render(() => (
      <CreateRecordForm
        label="Create"
        fields={[{ name: "price", label: "Price", input: "number", required: true }]}
        decimals={decimals}
        run={async (value) => {
          calls.push(value);
        }}
      />
    ));
    return host.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
  }

  test("typed digits stay as typed and submit as typed without a blur, with and without decimals", async () => {
    for (const [decimals, typed, saved] of [
      [{ price: 2 }, "12.5", 12.5],
      [{ price: 2 }, "5.2", 5.2],
      [undefined, "5.2", 5.2],
      [undefined, "1234.75", 1234.75],
    ] as const) {
      const calls: unknown[] = [];
      const input = await priceForm(decimals, calls);
      type(input, typed);
      await settle();
      expect(input.value).toBe(typed);
      [...input.form!.querySelectorAll<HTMLButtonElement>("button")]
        .find((element) => element.textContent?.trim() === "Create")!
        .click();
      await settle();
      await waitUntil(() => calls.length === 1);
      expect(calls).toEqual([{ price: saved }]);
      while (mounted.length) mounted.pop()!.dispose();
    }
  });

  test("a blur formats the typed text with the field's digits", async () => {
    for (const [decimals, typed, shown] of [
      [{ price: 2 }, "12.5", "12.50"],
      [undefined, "1234.75", "1,234.75"],
    ] as const) {
      const input = await priceForm(decimals);
      type(input, typed);
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.blur();
      await settle();
      expect(input.value).toBe(shown);
      while (mounted.length) mounted.pop()!.dispose();
    }
  });

  test("a number input without decimals keeps whole steps", async () => {
    await render(() => (
      <CreateRecordForm
        label="Create"
        fields={[{ name: "stock", label: "Stock", input: "number", required: true }]}
        decimals={decimals}
        run={async () => {}}
      />
    ));
    const input = document.querySelector<HTMLInputElement>('input[inputmode="decimal"], input')!;
    document.querySelector<HTMLElement>('[aria-label="Increase Stock"]')!.click();
    await settle();
    expect(input.value).toBe("1");
  });
});

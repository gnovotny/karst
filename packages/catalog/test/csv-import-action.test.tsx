// @vitest-environment jsdom
import { flush } from "solid-js";
import { actionDepth } from "solid-js/internal";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { CsvImportAction } from "../src/solid/composite/csv-import-action";
import type { CsvImportRow } from "../src/solid/composite/csv-import";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";

let restoreDom: (() => void) | undefined;
const cleanups: (() => void)[] = [];
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const fields = [
  { name: "title", label: "Title", input: "text", required: true },
  { name: "amount", label: "Amount", input: "number", required: false },
  { name: "tags", label: "Tags", fixed: ["imported"] },
] as const;
const dialog = () => document.body.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (label: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
    (candidate) => candidate.textContent?.trim() === label,
  );
  expect(found, label).toHaveLength(1);
  return found[0]!;
};
async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}
/** Opens the dialog when it is closed, then chooses a file in its drop zone. */
async function choose(csv: string): Promise<void> {
  if (dialog() === null) {
    button("Import CSV").click();
    await settle();
    await waitUntil(() => dialog() !== null);
  }
  const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new File([csv], "rows.csv", { type: "text/csv" })],
  });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
  // The file reads asynchronously: wait for its preview or its refusal.
  await waitUntil(() => dialog()!.querySelector("table, [role='alert']") !== null);
}
async function render(
  run: (rows: readonly CsvImportRow[]) => Promise<{ count: number }>,
  onDone = () => undefined,
): Promise<HTMLElement> {
  const view = mount(() => (
    <CsvImportAction
      label="Import CSV"
      collection="tasks"
      fields={fields}
      run={run}
      onDone={onDone}
    />
  ));
  cleanups.push(view.dispose);
  await settle();
  return view.host;
}

describe("CsvImportAction", () => {
  test("previews actual converted rows, cancel makes no call, and confirmation submits the entire file once", async () => {
    let depth = 0;
    const run = vi.fn(async (rows: readonly CsvImportRow[]) => {
      depth = actionDepth;
      return { count: rows.length };
    });
    const done = vi.fn();
    await render(run, done);
    const csv = `Title,amount\n${Array.from({ length: 6 }, (_, index) => `Row ${index},${index}`).join("\n")}`;
    await choose(csv);
    await waitUntil(() => dialog() !== null);
    expect(dialog()!.textContent).toContain("Import 6 rows into tasks.");
    expect(dialog()!.textContent).toContain("The first 5 of 6 rows. At most 500 rows per import.");
    expect(dialog()!.querySelectorAll("tbody tr")).toHaveLength(5);
    expect(dialog()!.querySelector("tbody tr")!.textContent).toContain('Row 00["imported"]');
    expect(dialog()!.textContent).not.toContain("Row 5");
    expect(run).not.toHaveBeenCalled();
    button("Cancel").click();
    await settle();
    await waitUntil(() => dialog() === null);
    expect(run).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    await choose(csv);
    await waitUntil(() => dialog() !== null);
    button("Confirm").click();
    await settle();
    await waitUntil(() => dialog() === null);
    expect(depth).toBeGreaterThan(0);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      Array.from({ length: 6 }, (_, index) => ({
        title: `Row ${index}`,
        amount: index,
        tags: ["imported"],
      })),
    );
    expect(done).toHaveBeenCalledTimes(1);
  });

  test("refuses 501 rows with the stable code before confirmation or a server call", async () => {
    const run = vi.fn(async (rows: readonly CsvImportRow[]) => ({ count: rows.length }));
    await render(run);
    await choose(`title\n${Array.from({ length: 501 }, (_, index) => `Row ${index}`).join("\n")}`);
    await waitUntil(() => dialog()!.querySelector('[role="alert"]') !== null);
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain(
      "KST_CSV_IMPORT_REFUSED: Import at most 500 rows",
    );
    expect(dialog()!.querySelector("table")).toBeNull();
    expect(button("Confirm").disabled).toBe(true);
    expect(run).not.toHaveBeenCalled();
    // Remove clears the refusal and returns to the drop zone for another file.
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Remove rows.csv"]')!.click();
    await settle();
    expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
    expect(dialog()!.querySelector('[data-slot="file-drop-zone"]')).not.toBeNull();
  });

  test("keeps preview on a failed import and leaves completion uncalled", async () => {
    const run = vi.fn(async () => {
      throw new Error("duplicate title");
    });
    const done = vi.fn();
    await render(run, done);
    await choose("title\nFirst");
    await waitUntil(() => dialog() !== null);
    button("Confirm").click();
    await settle();
    await waitUntil(() => dialog()?.querySelector('[role="alert"]') != null);
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("duplicate title");
    expect(dialog()!.querySelector("tbody")!.textContent).toContain("First");
    expect(run).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
    button("Cancel").click();
    await settle();
    await waitUntil(() => dialog() === null);
  });

  test("pending confirmation blocks duplicate import calls and cancel until completion", async () => {
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const run = vi.fn(async (rows: readonly CsvImportRow[]) => {
      await pending;
      return { count: rows.length };
    });
    await render(run);
    await choose("title\nFirst");
    await waitUntil(() => dialog() !== null);
    const confirm = button("Confirm");
    confirm.click();
    confirm.click();
    await settle();
    expect(confirm.getAttribute("aria-busy")).toBe("true");
    expect(button("Cancel").disabled).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    complete();
    await settle();
    await waitUntil(() => dialog() === null);
  });
});

test("Remove during a read drops it, and a file without rows is refused", async () => {
  const run = vi.fn(async (rows: readonly CsvImportRow[]) => ({ count: rows.length }));
  await render(run);
  button("Import CSV").click();
  await settle();
  await waitUntil(() => dialog() !== null);
  const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new File(["title\nFirst"], "rows.csv", { type: "text/csv" })],
  });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  flush();
  // Remove before the read finishes: neither the rows nor the read's cancellation show.
  dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Remove rows.csv"]')!.click();
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await settle();
  expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
  expect(dialog()!.querySelector("table")).toBeNull();
  expect(dialog()!.querySelector('[data-slot="file-drop-zone"]')).not.toBeNull();
  await choose("title\n");
  // A header without rows is refused in the dialog.
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain(
    "KST_CSV_IMPORT_REFUSED",
  );
  expect(button("Confirm").disabled).toBe(true);
});

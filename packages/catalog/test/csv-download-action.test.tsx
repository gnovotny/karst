// @vitest-environment jsdom
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { CsvDownloadAction } from "../src/solid/composite/csv-download-action";
import { encodeCsvDownload, type CsvExportRefusal } from "../src/solid/composite/csv-download";
import { installCatalogDomShims, mount, tick, waitUntil } from "./solid-harness";
let restore: () => void;
const cleanups: (() => void)[] = [];
beforeAll(() => {
  restore = installCatalogDomShims();
});
afterAll(() => restore());
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const columns = [
  { key: "title", header: "Title" },
  { key: "value", header: "Value" },
];
const press = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent?.trim() === label)!
    .click();
/** The open dialog's confirm button, which repeats the action's label. */
const confirm = () =>
  [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
    .at(-1)!
    .click();
async function settle(): Promise<void> {
  flush();
  await tick();
  flush();
}
function urls() {
  const created = vi.fn((_blob: Blob) => "blob:csv-download");
  const revoked = vi.fn();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: created });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoked });
  const clicked = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => undefined);
  return { created, revoked, clicked };
}
test("quotes RFC 4180 cells, preserves null/boolean/JSON, and neutralizes formulas in cells and headers", () => {
  expect(
    encodeCsvDownload(
      [
        { title: 'comma, quote" and\nnewline', value: null },
        { title: "=SUM(A1)", value: false },
        { title: "+1", value: -2 },
        { title: "@formula", value: { name: "x" } },
      ],
      [{ key: "title", header: "=Title" }, columns[1]!],
    ),
  ).toBe(
    `'\u003dTitle,Value\r\n"comma, quote"" and\nnewline",\r\n'=SUM(A1),false\r\n'+1,'-2\r\n'@formula,"{""name"":""x""}"\r\n`,
  );
});
test("writes a multiple enum's values as one cell joined with a comma", () => {
  expect(
    encodeCsvDownload(
      [{ tags: ["Food", "Rent"] }, { tags: null }],
      [{ key: "tags", header: "Tags" }],
    ),
  ).toBe('Tags\r\n"Food, Rent"\r\n\r\n');
});
test("cancel reads nothing; confirm downloads all 75 rows through a revoked object URL", async () => {
  const rows = vi.fn(async () =>
    Array.from({ length: 75 }, (_, index) => ({ title: `Row ${index}`, value: index })),
  );
  const { created, revoked, clicked } = urls();
  const view = mount(() => (
    <CsvDownloadAction
      label="Export CSV"
      confirmation="Export tasks."
      rows={rows}
      columns={columns}
      filename="tasks.csv"
    />
  ));
  cleanups.push(view.dispose);
  await settle();
  press("Export CSV");
  await settle();
  press("Cancel");
  await settle();
  expect(rows).not.toHaveBeenCalled();
  press("Export CSV");
  await settle();
  confirm();
  await settle();
  await waitUntil(() => clicked.mock.calls.length === 1);
  expect(rows).toHaveBeenCalledTimes(1);
  expect(created).toHaveBeenCalledTimes(1);
  expect(created.mock.calls[0]![0]).toBeInstanceOf(Blob);
  expect((created.mock.calls[0]![0] as Blob).size).toBe(
    encodeCsvDownload(await rows(), columns).length,
  );
  expect(clicked.mock.instances[0]).toMatchObject({
    download: "tasks.csv",
    href: "blob:csv-download",
  });
  expect(revoked).toHaveBeenCalledExactlyOnceWith("blob:csv-download");
  expect(document.querySelector("a[download]")).toBeNull();
});
test("a coded cap refusal stays in the confirmation and creates no URL or download", async () => {
  const refusal: CsvExportRefusal = {
    ok: false,
    code: "KST_CSV_EXPORT_TOO_LARGE",
    fault: "user",
    message: "Narrow the export filter.",
    repair: {
      id: "reduce-csv-export",
      params: { reason: "row-cap", maxRows: 10000, rowsAtLeast: 10001 },
    },
  };
  const { created, clicked } = urls();
  const view = mount(() => (
    <CsvDownloadAction
      label="Export CSV"
      confirmation="Export tasks."
      rows={async () => refusal}
      columns={columns}
      filename="tasks.csv"
    />
  ));
  cleanups.push(view.dispose);
  await settle();
  press("Export CSV");
  await settle();
  confirm();
  await settle();
  // The refusal's own text, without its code.
  await waitUntil(
    () =>
      document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent ===
      "Narrow the export filter.",
  );
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(created).not.toHaveBeenCalled();
  expect(clicked).not.toHaveBeenCalled();
});
test("revokes the URL and removes the anchor when clicking the download fails", async () => {
  const { created, revoked, clicked } = urls();
  clicked.mockImplementation(() => {
    throw new Error("download failed");
  });
  const view = mount(() => (
    <CsvDownloadAction
      label="Export CSV"
      confirmation="Export tasks."
      rows={async () => []}
      columns={columns}
      filename="tasks.csv"
    />
  ));
  cleanups.push(view.dispose);
  await settle();
  press("Export CSV");
  await settle();
  confirm();
  await settle();
  await waitUntil(() => document.body.textContent!.includes("download failed"));
  expect(created).toHaveBeenCalledTimes(1);
  expect(revoked).toHaveBeenCalledExactlyOnceWith("blob:csv-download");
  expect(document.querySelector("a[download]")).toBeNull();
});
test("disposal during loading never starts a late download", async () => {
  const { created, clicked } = urls();
  let finish!: (rows: readonly { title: string }[]) => void;
  const rows = vi.fn(
    () =>
      new Promise<readonly { title: string }[]>((resolve) => {
        finish = resolve;
      }),
  );
  const view = mount(() => (
    <CsvDownloadAction
      label="Export CSV"
      confirmation="Export tasks."
      rows={rows}
      columns={columns}
      filename="tasks.csv"
    />
  ));
  await settle();
  press("Export CSV");
  await settle();
  confirm();
  await settle();
  expect(rows).toHaveBeenCalledTimes(1);
  view.dispose();
  finish([{ title: "Late" }]);
  await settle();
  expect(created).not.toHaveBeenCalled();
  expect(clicked).not.toHaveBeenCalled();
});
test("without a confirmation one click downloads at once while the button shows loading; a refusal shows inline", async () => {
  const { created, clicked } = urls();
  let finish!: (rows: readonly { title: string }[] | CsvExportRefusal) => void;
  const rows = vi.fn(
    () =>
      new Promise<readonly { title: string }[] | CsvExportRefusal>((resolve) => {
        finish = resolve;
      }),
  );
  const view = mount(() => (
    <CsvDownloadAction label="Export CSV" rows={rows} columns={columns} filename="tasks.csv" />
  ));
  cleanups.push(view.dispose);
  await settle();
  const button = view.host.querySelector("button")!;
  press("Export CSV");
  press("Export CSV");
  await settle();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(rows).toHaveBeenCalledTimes(1);
  expect(button.getAttribute("aria-busy")).toBe("true");
  finish([{ title: "Row" }]);
  await waitUntil(() => clicked.mock.calls.length === 1);
  expect(created).toHaveBeenCalledTimes(1);
  await waitUntil(() => button.getAttribute("aria-busy") !== "true");
  press("Export CSV");
  await settle();
  finish({
    ok: false,
    code: "KST_CSV_EXPORT_TOO_LARGE",
    fault: "user",
    message: "Narrow the export filter.",
    repair: {
      id: "reduce-csv-export",
      params: { reason: "row-cap", maxRows: 10000, rowsAtLeast: 10001 },
    },
  });
  await waitUntil(() => view.host.querySelector('[role="alert"]') !== null);
  expect(view.host.querySelector('[role="alert"]')!.textContent).toBe("Narrow the export filter.");
  expect(clicked).toHaveBeenCalledTimes(1);
});

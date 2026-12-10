import { isTextList } from "./record-values";

export type CsvDownloadRow = Readonly<Record<string, unknown>>;
export type CsvDownloadColumn = { readonly key: string; readonly header: string };
export type CsvExportRefusal = {
  readonly ok: false;
  readonly code: "KST_CSV_EXPORT_TOO_LARGE";
  readonly fault: "user";
  readonly message: string;
  readonly repair: {
    readonly id: "reduce-csv-export";
    readonly params: {
      readonly reason: "row-cap";
      readonly maxRows: number;
      readonly rowsAtLeast: number;
    };
  };
};

/**
 * RFC 4180 cells, a multiple enum's values joined with ", "; neutralize spreadsheet formulas
 * before quoting headers and values.
 */
function cell(value: unknown): string {
  const text =
    value === null || value === undefined
      ? ""
      : value instanceof Date
        ? value.toISOString()
        : isTextList(value)
          ? value.join(", ")
          : typeof value === "object"
            ? JSON.stringify(value)
            : // oxlint-disable-next-line typescript/no-base-to-string -- objects take the JSON branch above
              String(value);
  const safe = /^[=+\-@]/u.test(text) ? `'${text}` : text;
  return /[,"\r\n]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function encodeCsvDownload(
  rows: readonly CsvDownloadRow[],
  columns: readonly CsvDownloadColumn[],
): string {
  return (
    [
      columns.map((column) => cell(column.header)).join(","),
      ...rows.map((row) => columns.map((column) => cell(row[column.key])).join(",")),
    ].join("\r\n") + "\r\n"
  );
}

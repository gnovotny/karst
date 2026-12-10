import { parseCsv, type CsvFailureReason } from "../../csv";
import type { CreateRecordField, CreateRecordValue } from "./create-record-form";

export const CSV_IMPORT_MAX_ROWS = 500;

/** A create-fields entry a CSV cell fills: no relationship, file or multiple enum entry. */
export type CsvImportField = Exclude<
  CreateRecordField,
  { readonly input: "relationship" | "file" } | { readonly multiple: true }
>;
export type CsvImportRow = Readonly<Record<string, CreateRecordValue>>;
export type CsvImportReason = "row-cap" | "invalid-csv" | "header-mismatch" | "invalid-value";
export type CsvImportRepairParams = {
  readonly reason: CsvImportReason;
  readonly maxRows: 500;
  /** One-based CSV record number, including the header. */
  readonly row: number | null;
  readonly field: string | null;
  readonly rows: number | null;
};

export class CsvImportError extends Error {
  readonly code = "KST_CSV_IMPORT_REFUSED";
  readonly fault = "user";
  readonly repair: { readonly id: "correct-csv-import"; readonly params: CsvImportRepairParams };

  constructor(
    reason: CsvImportReason,
    message: string,
    detail: Partial<Omit<CsvImportRepairParams, "reason" | "maxRows">> = {},
  ) {
    super(`KST_CSV_IMPORT_REFUSED: ${message}`);
    this.repair = {
      id: "correct-csv-import",
      params: {
        reason,
        maxRows: CSV_IMPORT_MAX_ROWS,
        row: null,
        field: null,
        rows: null,
        ...detail,
      },
    };
  }
}

const HEADER_MISMATCH =
  "Each CSV header must identify one editable field by name or label, without duplicates.";

/** The KST_CSV_IMPORT_REFUSED refusal for a file the CSV parser refuses. */
function csvRefusal(failure: {
  readonly reason: CsvFailureReason;
  readonly row?: number;
  readonly limit?: number;
}): CsvImportError {
  const at = failure.row === undefined ? {} : { row: failure.row };
  switch (failure.reason) {
    case "empty-source":
      return new CsvImportError(
        "invalid-csv",
        "Choose a CSV file with a header and at least one data row.",
      );
    case "bounds-rows":
      return new CsvImportError(
        "row-cap",
        `Import at most ${CSV_IMPORT_MAX_ROWS} rows at a time. Split this file before importing.`,
        { ...at, rows: CSV_IMPORT_MAX_ROWS + 1 },
      );
    case "empty-header":
    case "duplicate-header":
      return new CsvImportError("header-mismatch", HEADER_MISMATCH, at);
    case "bounds-columns":
      return new CsvImportError(
        "header-mismatch",
        `The CSV header has more than ${failure.limit} columns.`,
        at,
      );
    case "unquoted-quote":
      return new CsvImportError("invalid-csv", "Unexpected text beside a CSV quote.", at);
    case "unterminated-quote":
      return new CsvImportError("invalid-csv", "A quoted CSV cell is not closed.", at);
    case "inconsistent-record-width":
      return new CsvImportError(
        "invalid-csv",
        `CSV row ${failure.row} has a different number of columns from its header.`,
        at,
      );
    case "bounds-cell-bytes":
      return new CsvImportError(
        "invalid-csv",
        `CSV row ${failure.row} has a cell longer than ${failure.limit} bytes.`,
        at,
      );
    case "bounds-bytes":
      return new CsvImportError(
        "invalid-csv",
        `Choose a CSV file of at most ${failure.limit} bytes.`,
      );
    case "bare-cr":
      return new CsvImportError(
        "invalid-csv",
        "CSV lines must end in LF or CRLF. Save the file as CSV again.",
        at,
      );
    case "nul":
    case "lone-surrogate":
      return new CsvImportError("invalid-csv", "The file is not CSV text.", at);
  }
}

function convert(
  text: string,
  field: Exclude<CsvImportField, { readonly fixed: CreateRecordValue }>,
  row: number,
): CreateRecordValue | undefined {
  const trimmed = text.trim();
  const fail = (message: string): never => {
    throw new CsvImportError("invalid-value", message, { row, field: field.name });
  };
  if (trimmed === "")
    return field.required ? fail(`CSV row ${row}: ${field.label} is required.`) : undefined;
  switch (field.input) {
    case "text":
      return text;
    case "number": {
      const value = Number(trimmed);
      if (
        !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(trimmed) ||
        !Number.isFinite(value)
      ) {
        return fail(`CSV row ${row}: ${field.label} must be a finite number.`);
      }
      return value;
    }
    case "boolean": {
      if (trimmed.toLowerCase() === "true") return true;
      if (trimmed.toLowerCase() === "false") return false;
      return fail(`CSV row ${row}: ${field.label} must be true or false.`);
    }
    case "enum":
      return field.options.includes(trimmed)
        ? trimmed
        : fail(`CSV row ${row}: ${field.label} is not a listed option.`);
    case "date": {
      const value = new Date(`${trimmed}T00:00:00.000Z`);
      if (
        !/^\d{4}-\d{2}-\d{2}$/u.test(trimmed) ||
        !Number.isFinite(value.getTime()) ||
        value.toISOString().slice(0, 10) !== trimmed
      ) {
        return fail(`CSV row ${row}: ${field.label} must be a valid date in YYYY-MM-DD form.`);
      }
      return value;
    }
  }
}

/** Validate all headers and convert every row before a confirmation can call the server. */
export function parseCsvImport(
  source: string,
  fields: readonly CsvImportField[],
): readonly CsvImportRow[] {
  const parsed = parseCsv(source, { maxRows: CSV_IMPORT_MAX_ROWS });
  if (!parsed.ok) throw csvRefusal(parsed);
  const { header, rows } = parsed;
  const used = new Set<string>();
  const mapped = header.cells.map((raw) => {
    const name = raw.trim();
    const matches = fields.filter((field) => field.name === name || field.label === name);
    const field = matches[0];
    if (
      name === "" ||
      matches.length !== 1 ||
      field === undefined ||
      "fixed" in field ||
      used.has(field.name)
    ) {
      throw new CsvImportError("header-mismatch", HEADER_MISMATCH, {
        row: header.row,
        field: matches.length === 1 ? (field?.name ?? null) : null,
      });
    }
    used.add(field.name);
    return field;
  });
  for (const field of fields) {
    if (!("fixed" in field) && field.required && !used.has(field.name)) {
      throw new CsvImportError(
        "header-mismatch",
        `The CSV header is missing required field ${field.label}.`,
        { row: header.row, field: field.name },
      );
    }
  }
  const fixed = fields.flatMap((field) =>
    "fixed" in field ? [[field.name, field.fixed] as const] : [],
  );
  return rows.map(({ cells, row }) => {
    const values: (readonly [string, CreateRecordValue])[] = [...fixed];
    mapped.forEach((field, column) => {
      const value = convert(cells[column]!, field, row);
      if (value !== undefined) values.push([field.name, value]);
    });
    return Object.fromEntries(values);
  });
}

export function csvImportValueText(value: CreateRecordValue | undefined): string {
  if (value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

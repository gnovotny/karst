/**
 * Bounded single-pass CSV parser for spreadsheet imports.
 *
 * Dialect: comma separator; records end in LF or CRLF (a bare CR refuses); a quoted cell may hold
 * commas, line breaks and doubled quotes; an optional leading BOM. The first record is the header,
 * with non-empty, unique cells; every data record matches the header width. An empty line is
 * skipped anywhere; a line holding any character, `""` or `,` included, is a record. NUL and lone
 * UTF-16 surrogates refuse.
 *
 * Pure: no I/O. Byte, cell, column and row limits are enforced during the walk. A failure carries
 * a closed `reason` and location only, never cell text.
 */

/** Limits enforced while parsing; the caller sets `maxRows`, the rest default to {@link DEFAULT_CSV_LIMITS}. */
interface CsvLimits {
  /** UTF-8 bytes of the whole input, BOM included. */
  readonly maxBytes: number;
  /** Data records, header excluded. */
  readonly maxRows: number;
  /** Header cells. */
  readonly maxColumns: number;
  /** UTF-8 bytes of one cell. */
  readonly maxCellBytes: number;
}

const DEFAULT_CSV_LIMITS: Omit<CsvLimits, "maxRows"> = Object.freeze({
  maxBytes: 1024 * 1024,
  maxColumns: 64,
  maxCellBytes: 4 * 1024,
});

export type CsvFailureReason =
  | "bare-cr"
  | "bounds-bytes"
  | "bounds-cell-bytes"
  | "bounds-columns"
  | "bounds-rows"
  | "duplicate-header"
  | "empty-header"
  | "empty-source"
  | "inconsistent-record-width"
  | "lone-surrogate"
  | "nul"
  | "unquoted-quote"
  | "unterminated-quote";

/** One record and its one-based number in the file, header and skipped empty lines included. */
interface CsvRecord {
  readonly row: number;
  readonly cells: readonly string[];
}

/** A refusal. `row` is the one-based record number, `column` the one-based cell. */
interface CsvParseFail {
  readonly ok: false;
  readonly reason: CsvFailureReason;
  readonly row?: number;
  readonly column?: number;
  /** The exceeded limit, on `bounds-*` reasons. */
  readonly limit?: number;
}

type CsvParseResult =
  | {
      readonly ok: true;
      readonly header: CsvRecord;
      /** Data records only; each has the header's width. */
      readonly rows: readonly CsvRecord[];
    }
  | CsvParseFail;

function fail(
  reason: CsvFailureReason,
  extra: { readonly row?: number; readonly column?: number; readonly limit?: number } = {},
): CsvParseFail {
  return { ok: false, reason, ...extra };
}

/** Parse CSV text into its header and data records. */
export function parseCsv(
  text: string,
  limits: Pick<CsvLimits, "maxRows"> & Partial<CsvLimits>,
): CsvParseResult {
  const { maxBytes, maxRows, maxColumns, maxCellBytes } = { ...DEFAULT_CSV_LIMITS, ...limits };
  // Boxed: the nested record writer assigns it, which defeats narrowing of a plain `let`.
  const state: { header: CsvRecord | null } = { header: null };
  const rows: CsvRecord[] = [];
  let row = 1;
  let record: string[] = [];
  let cell = "";
  let cellBytes = 0;
  /** The record holds a character besides its terminator. */
  let material = false;
  let quoted = false;
  /** The current cell's closing quote was read. */
  let closed = false;
  let bytes = 0;

  const pushCell = (): void => {
    record.push(cell);
    cell = "";
    cellBytes = 0;
    closed = false;
  };
  const appendToCell = (chunk: string, size: number): CsvParseFail | null => {
    cell += chunk;
    cellBytes += size;
    return cellBytes > maxCellBytes
      ? fail("bounds-cell-bytes", { row, column: record.length + 1, limit: maxCellBytes })
      : null;
  };
  const endRecord = (): CsvParseFail | null => {
    if (material) {
      pushCell();
      if (state.header === null) {
        if (record.length > maxColumns) {
          return fail("bounds-columns", { row, limit: maxColumns });
        }
        const seen = new Set<string>();
        for (const [index, name] of record.entries()) {
          if (name === "") return fail("empty-header", { row, column: index + 1 });
          if (seen.has(name)) return fail("duplicate-header", { row, column: index + 1 });
          seen.add(name);
        }
        state.header = { row, cells: record };
      } else {
        if (record.length !== state.header.cells.length) {
          return fail("inconsistent-record-width", { row });
        }
        if (rows.length === maxRows) return fail("bounds-rows", { row, limit: maxRows });
        rows.push({ row, cells: record });
      }
      record = [];
      material = false;
    }
    row += 1;
    return null;
  };

  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  bytes = index * 3;
  if (bytes > maxBytes) return fail("bounds-bytes", { limit: maxBytes });
  while (index < text.length) {
    const unit = text.charCodeAt(index);
    let width = 1;
    let size = unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
    if (unit === 0) return fail("nul", { row });
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return fail("lone-surrogate", { row });
      width = 2;
      size = 4;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return fail("lone-surrogate", { row });
    }
    bytes += size;
    if (bytes > maxBytes) return fail("bounds-bytes", { limit: maxBytes });
    const char = text.slice(index, index + width);
    index += width;
    if (unit === 0x0d && text.charCodeAt(index) !== 0x0a) return fail("bare-cr", { row });

    if (quoted) {
      if (unit === 0x22 && text.charCodeAt(index) === 0x22) {
        index += 1;
        bytes += 1;
        if (bytes > maxBytes) return fail("bounds-bytes", { limit: maxBytes });
        const failure = appendToCell('"', 1);
        if (failure !== null) return failure;
      } else if (unit === 0x22) {
        quoted = false;
        closed = true;
      } else {
        const failure = appendToCell(char, size);
        if (failure !== null) return failure;
      }
      continue;
    }
    // The LF after a CR ends the record.
    if (unit === 0x0d) continue;
    if (unit === 0x0a) {
      const failure = endRecord();
      if (failure !== null) return failure;
      continue;
    }
    material = true;
    if (unit === 0x2c) {
      pushCell();
      // Refuse an over-wide record before reading the rest of it.
      if (state.header === null && record.length >= maxColumns) {
        return fail("bounds-columns", { row, limit: maxColumns });
      }
      if (state.header !== null && record.length >= state.header.cells.length) {
        return fail("inconsistent-record-width", { row });
      }
      continue;
    }
    if (closed || (unit === 0x22 && cell !== "")) return fail("unquoted-quote", { row });
    if (unit === 0x22) {
      quoted = true;
      continue;
    }
    const failure = appendToCell(char, size);
    if (failure !== null) return failure;
  }
  if (quoted) return fail("unterminated-quote", { row });
  const failure = endRecord();
  if (failure !== null) return failure;
  if (state.header === null || rows.length === 0) return fail("empty-source");
  return { ok: true, header: state.header, rows };
}

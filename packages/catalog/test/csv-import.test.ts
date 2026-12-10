import { describe, expect, test } from "vitest";

import {
  CsvImportError,
  parseCsvImport,
  type CsvImportField,
} from "../src/solid/composite/csv-import";

const title: CsvImportField = { name: "title", label: "Title", input: "text", required: true };
const fields: readonly CsvImportField[] = [
  title,
  { name: "amount", label: "Amount", input: "number", required: false },
  { name: "done", label: "Done", input: "boolean", required: false },
  { name: "status", label: "Status", input: "enum", options: ["open", "done"], required: false },
  { name: "due", label: "Due", input: "date", required: false },
  { name: "tags", label: "Tags", fixed: ["imported"] },
];

describe("CSV import preparation", () => {
  test("maps names and labels, reads BOM/CRLF/quoted multiline cells, and converts fields before preview", () => {
    const rows = parseCsvImport(
      '\uFEFFTitle,amount,Done,status,Due\r\n"A, ""quoted"" title",0,false,open,2026-10-04\r\n"two\nlines",-2.5e2,TRUE,done,\r\n',
      fields,
    );
    expect(rows).toEqual([
      {
        title: 'A, "quoted" title',
        amount: 0,
        done: false,
        status: "open",
        due: new Date("2026-10-04T00:00:00.000Z"),
        tags: ["imported"],
      },
      { title: "two\nlines", amount: -250, done: true, status: "done", tags: ["imported"] },
    ]);
    expect(parseCsvImport("title\nOnly a title\n", fields)).toEqual([
      { title: "Only a title", tags: ["imported"] },
    ]);
  });

  test.each([
    "unknown\nvalue",
    "title,Title\nA,B",
    "amount\n1",
    "title,Tags\nA,bad",
    "title,\nA,B",
  ])("refuses headers without silently dropping or overwriting imported values: %s", (source) => {
    expect(() => parseCsvImport(source, fields)).toThrow(CsvImportError);
    try {
      parseCsvImport(source, fields);
    } catch (error) {
      expect(error).toMatchObject({
        code: "KST_CSV_IMPORT_REFUSED",
        fault: "user",
        repair: {
          id: "correct-csv-import",
          params: { reason: "header-mismatch", maxRows: 500, row: 1 },
        },
      });
    }
  });

  test("refuses an ambiguous label and reports the original record number after skipped blank records", () => {
    expect(() =>
      parseCsvImport("Title\nA", [
        title,
        { name: "other", label: "Title", input: "text", required: false },
      ]),
    ).toThrow(CsvImportError);
    expect(() => parseCsvImport("title,amount\n\nA,invalid", fields)).toThrow(
      expect.objectContaining({
        repair: {
          id: "correct-csv-import",
          params: { reason: "invalid-value", maxRows: 500, row: 3, field: "amount", rows: null },
        },
      }),
    );
  });

  test.each([
    ["title,amount\nA,Infinity", "invalid-value", "amount"],
    ["title,done\nA,no", "invalid-value", "done"],
    ["title,status\nA,missing", "invalid-value", "status"],
    ["title,due\nA,2026-02-30", "invalid-value", "due"],
    ["title,amount\n,1", "invalid-value", "title"],
    ["title,amount\nA", "invalid-csv", null],
    ['title\n"unterminated', "invalid-csv", null],
    ['title\n"quoted"tail', "invalid-csv", null],
  ] as const)("refuses malformed or unconvertible rows: %s", (source, reason, field) => {
    expect(() => parseCsvImport(source, fields)).toThrow(
      expect.objectContaining({
        code: "KST_CSV_IMPORT_REFUSED",
        repair: {
          id: "correct-csv-import",
          params: { reason, maxRows: 500, row: 2, field, rows: null },
        },
      }),
    );
  });

  test.each([
    ["amount", " +1 ", 1],
    ["amount", ".5", 0.5],
    ["amount", "\u00A01e3\u00A0", 1000],
    ["done", "TRUE", true],
    ["done", " False ", false],
    ["due", "2024-02-29", new Date("2024-02-29T00:00:00.000Z")],
  ] as const)("converts %s cell %j", (name, cell, value) => {
    expect(parseCsvImport(`title,${name}\nA,"${cell}"`, fields)).toEqual([
      { title: "A", [name]: value, tags: ["imported"] },
    ]);
  });

  test.each([
    ["amount", "1e309"],
    ["amount", "NaN"],
    ["amount", "0x10"],
    ["amount", "1,000"],
    ["done", "yes"],
    ["due", "2023-02-29"],
    ["due", "2020-01-01T00:00:00Z"],
    ["due", "01/15/2026"],
  ] as const)("refuses %s cell %j", (name, cell) => {
    expect(() => parseCsvImport(`title,${name}\nA,"${cell}"`, fields)).toThrow(
      expect.objectContaining({
        repair: {
          id: "correct-csv-import",
          params: { reason: "invalid-value", maxRows: 500, row: 2, field: name, rows: null },
        },
      }),
    );
  });

  test.each([
    ["title\rA", "invalid-csv", 1, /LF or CRLF/],
    ["title\nA\u0000", "invalid-csv", 2, /not CSV text/],
    ["title\nA\uD800", "invalid-csv", 2, /not CSV text/],
    [`title\n${"x".repeat(4097)}`, "invalid-csv", 2, /longer than 4096 bytes/],
    [
      `${Array.from({ length: 65 }, (_, i) => `c${i}`).join(",")}\nA`,
      "header-mismatch",
      1,
      /more than 64 columns/,
    ],
    ["title,title\nA,B", "header-mismatch", 1, /without duplicates/],
  ] as const)(
    "maps a parser refusal to KST_CSV_IMPORT_REFUSED: %j",
    (source, reason, row, message) => {
      expect(() => parseCsvImport(source, fields)).toThrow(message);
      expect(() => parseCsvImport(source, fields)).toThrow(
        expect.objectContaining({
          code: "KST_CSV_IMPORT_REFUSED",
          repair: {
            id: "correct-csv-import",
            params: { reason, maxRows: 500, row, field: null, rows: null },
          },
        }),
      );
    },
  );

  test("refuses a file over 1 MiB before converting it", () => {
    const source = `title\n${`${"x".repeat(4000)}\n`.repeat(300)}`;
    expect(() => parseCsvImport(source, [title])).toThrow(
      expect.objectContaining({
        message: "KST_CSV_IMPORT_REFUSED: Choose a CSV file of at most 1048576 bytes.",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "invalid-csv", row: null }),
        }),
      }),
    );
  });

  test("accepts 500 data rows and refuses the next row with typed repair before submission", () => {
    const csv = `title\n${Array.from({ length: 500 }, (_, index) => `Row ${index}`).join("\n")}`;
    expect(parseCsvImport(csv, [title])).toHaveLength(500);
    expect(() => parseCsvImport(`${csv}\nOverflow`, [title])).toThrow(
      expect.objectContaining({
        code: "KST_CSV_IMPORT_REFUSED",
        fault: "user",
        repair: {
          id: "correct-csv-import",
          params: {
            reason: "row-cap",
            maxRows: 500,
            row: 502,
            field: null,
            rows: 501,
          },
        },
      }),
    );
  });

  test("preserves explicit empty and whitespace records and counts them against the row cap", () => {
    const optionalTitle: CsvImportField = { ...title, required: false };
    expect(parseCsvImport('title\n\n""\n"   "\n   \n', [optionalTitle])).toEqual([{}, {}, {}]);
    expect(() => parseCsvImport('title\n""', [title])).toThrow(
      expect.objectContaining({
        repair: {
          id: "correct-csv-import",
          params: { reason: "invalid-value", maxRows: 500, row: 2, field: "title", rows: null },
        },
      }),
    );
    const csv = `title\n${Array.from({ length: 500 }, () => '""').join("\n")}`;
    expect(parseCsvImport(csv, [optionalTitle])).toHaveLength(500);
    expect(() => parseCsvImport(`${csv}\n""`, [optionalTitle])).toThrow(
      expect.objectContaining({
        code: "KST_CSV_IMPORT_REFUSED",
        repair: {
          id: "correct-csv-import",
          params: {
            reason: "row-cap",
            maxRows: 500,
            row: 502,
            field: null,
            rows: 501,
          },
        },
      }),
    );
  });
});

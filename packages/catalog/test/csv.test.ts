/**
 * Golden tables for the bounded CSV parser.
 */
import { describe, expect, test } from "vitest";

import { parseCsv } from "../src/csv";

type Limits = Parameters<typeof parseCsv>[1];

const ROWS = { maxRows: 1000 };

function ok(text: string, limits: Limits = ROWS) {
  const result = parseCsv(text, limits);
  expect(result.ok, result.ok ? "" : result.reason).toBe(true);
  if (!result.ok) throw new Error("expected ok");
  return result;
}

function failure(text: string, reason: string, limits: Limits = ROWS) {
  const result = parseCsv(text, limits);
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected a refusal");
  expect(result.reason).toBe(reason);
  // Never echo raw CSV text into the failure.
  expect(JSON.stringify(result)).not.toMatch(/Acme|attacker|Name With/);
  return result;
}

const cellsOf = (result: ReturnType<typeof ok>) => result.rows.map((row) => [...row.cells]);

describe("parseCsv — dialect golden table", () => {
  test.each([
    {
      name: "simple LF",
      input: "name,stage\nAcme,lead\n",
      header: ["name", "stage"],
      rows: [["Acme", "lead"]],
    },
    {
      name: "CRLF",
      input: "name,stage\r\nAcme,lead\r\n",
      header: ["name", "stage"],
      rows: [["Acme", "lead"]],
    },
    { name: "optional BOM", input: "﻿name\nAcme\n", header: ["name"], rows: [["Acme"]] },
    {
      name: "quoted comma",
      input: 'name,note\n"Acme, Inc",x\n',
      header: ["name", "note"],
      rows: [["Acme, Inc", "x"]],
    },
    {
      name: "quoted newline LF",
      input: 'name,note\n"line1\nline2",x\n',
      header: ["name", "note"],
      rows: [["line1\nline2", "x"]],
    },
    {
      name: "quoted CRLF inside field",
      input: 'name,note\n"line1\r\nline2",x\n',
      header: ["name", "note"],
      rows: [["line1\r\nline2", "x"]],
    },
    {
      name: "doubled quote",
      input: 'name\n"say ""hi"""\n',
      header: ["name"],
      rows: [['say "hi"']],
    },
    { name: "no final terminator", input: "name\nAcme", header: ["name"], rows: [["Acme"]] },
    {
      name: "empty lines are skipped anywhere",
      input: "\nname\r\n\r\nAcme\n\n\n",
      header: ["name"],
      rows: [["Acme"]],
    },
    {
      name: "explicit empty records are data",
      input: 'a,b\n1,2\n,\n""\n',
      header: ["a", "b"],
      rows: [
        ["1", "2"],
        ["", ""],
      ],
      refusedWidth: true,
    },
    {
      name: "multiple data rows preserve order",
      input: "name\nA\nB\nC\n",
      header: ["name"],
      rows: [["A"], ["B"], ["C"]],
    },
  ])("$name", ({ input, header, rows, refusedWidth }) => {
    if (refusedWidth === true) {
      // `""` is one empty cell, so it refuses against a two-column header.
      expect(failure(input, "inconsistent-record-width").row).toBe(4);
      const result = ok(input.replace('""\n', ""));
      expect([...result.header.cells]).toEqual(header);
      expect(cellsOf(result)).toEqual(rows);
      return;
    }
    const result = ok(input);
    expect([...result.header.cells]).toEqual(header);
    expect(cellsOf(result)).toEqual(rows);
  });

  test("numbers records in the file, counting the header and skipped empty lines", () => {
    const result = ok('\nname\n\nA\n"two\nlines"\nB\n');
    expect(result.header.row).toBe(2);
    expect(result.rows.map((row) => row.row)).toEqual([4, 5, 6]);
  });
});

describe("parseCsv — reject golden table", () => {
  test.each([
    { name: "bare CR", input: "name\rAcme\n", reason: "bare-cr", row: 1 },
    { name: "bare CR mid-file", input: "name,age\nAda\rBob,1\n", reason: "bare-cr", row: 2 },
    { name: "bare CR in a quoted cell", input: 'name\n"A\rB"\n', reason: "bare-cr", row: 2 },
    { name: "unquoted quote", input: 'name\nAc"me\n', reason: "unquoted-quote", row: 2 },
    {
      name: "text after a closing quote",
      input: 'name\n"Acme"x\n',
      reason: "unquoted-quote",
      row: 2,
    },
    { name: "unterminated quote", input: 'name\n"Acme\n', reason: "unterminated-quote", row: 2 },
    { name: "NUL", input: "name\nAc\u0000me\n", reason: "nul", row: 2 },
    { name: "lone high surrogate", input: "name\nA\uD800B\n", reason: "lone-surrogate", row: 2 },
    { name: "lone low surrogate", input: "name\nA\uDC00B\n", reason: "lone-surrogate", row: 2 },
    { name: "width short", input: "a,b\n1\n", reason: "inconsistent-record-width", row: 2 },
    { name: "width long", input: "a,b\n1,2,3\n", reason: "inconsistent-record-width", row: 2 },
    {
      name: "over-wide empty record",
      input: "a\nx\n,,\n",
      reason: "inconsistent-record-width",
      row: 3,
    },
    { name: "empty header cell", input: "a,\n1,2\n", reason: "empty-header", row: 1 },
    { name: "empty quoted header", input: '""', reason: "empty-header", row: 1 },
    { name: "empty quoted header with LF", input: '""\n', reason: "empty-header", row: 1 },
    { name: "duplicate header", input: "a,a\n1,2\n", reason: "duplicate-header", row: 1 },
    { name: "header only", input: "name\n", reason: "empty-source" },
    { name: "header only without LF", input: "name", reason: "empty-source" },
    { name: "empty string", input: "", reason: "empty-source" },
    { name: "header then empty lines", input: "name\n\n\n", reason: "empty-source" },
  ])("$name → $reason", ({ input, reason, row }) => {
    expect(failure(input, reason).row).toBe(row);
  });
});

describe("parseCsv — bounds during walk", () => {
  test("default column bound is 64", () => {
    const columns = (count: number) => Array.from({ length: count }, (_, i) => `c${i}`).join(",");
    const values = (count: number) => Array(count).fill("x").join(",");
    expect(failure(`${columns(65)}\n${values(65)}\n`, "bounds-columns").limit).toBe(64);
    expect(ok(`${columns(64)}\n${values(64)}\n`).header.cells).toHaveLength(64);
  });

  test("default cell bound is 4 KiB of UTF-8", () => {
    failure(`name\n${"x".repeat(4097)}\n`, "bounds-cell-bytes");
    expect(ok(`name\n${"x".repeat(4096)}\n`).rows[0]!.cells[0]).toHaveLength(4096);
    // Each € is 3 UTF-8 bytes: 1366 × 3 = 4098.
    failure(`name\n${"€".repeat(1366)}\n`, "bounds-cell-bytes");
  });

  test("default byte bound is 1 MiB", () => {
    const text = `name\n${"x\n".repeat(600_000)}`;
    expect(failure(text, "bounds-bytes", { maxRows: 600_000 }).limit).toBe(1024 * 1024);
  });

  test("configured limits replace the defaults", () => {
    expect(
      failure(`name\n${"x".repeat(24)}\n`, "bounds-bytes", { ...ROWS, maxBytes: 20 }).limit,
    ).toBe(20);
    expect(failure("name\nA\nB\nC\n", "bounds-rows", { maxRows: 2 })).toMatchObject({
      row: 4,
      limit: 2,
    });
    expect(ok("name\nA\nB\n", { maxRows: 2 }).rows).toHaveLength(2);
    expect(failure("a,b,c\n1,2,3\n", "bounds-columns", { ...ROWS, maxColumns: 2 }).limit).toBe(2);
    expect(failure("a\nxyz\n", "bounds-cell-bytes", { ...ROWS, maxCellBytes: 2 })).toMatchObject({
      row: 2,
      column: 1,
      limit: 2,
    });
  });

  test("explicit empty records count toward the row bound; empty lines do not", () => {
    failure(`name\n${'""\n'.repeat(3)}`, "bounds-rows", { maxRows: 2 });
    expect(ok(`name\n${"\n".repeat(10)}x\n`, { maxRows: 1 }).rows).toHaveLength(1);
  });
});

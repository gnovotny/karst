/**
 * `"use autocommit"` and `"use transaction"` are read from a function body's leading strings. A
 * placement that would silently do nothing refuses KST_COMMIT_DIRECTIVE_INVALID, at normalization when the source
 * alone shows it and at the project check when only the route inventory can.
 */
import { describe, expect, test } from "vitest";

import {
  commitDirectiveDiagnosticsV1,
  commitDirectiveOfFunctionV1,
  commitDirectiveOfServerCallableV1,
} from "../src/native-facts-file-routes";
import { normalizeSource } from "../src/normalize-source";
import { moduleStatements } from "@karst/nf-core";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const PATH = "app/routes/api/x.ts";
const module = (source: string) =>
  normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
const reasons = async (source: string, handlers: readonly string[] = ["POST"]) =>
  commitDirectiveDiagnosticsV1([{ path: PATH, module: await module(source) }], (_, name) =>
    handlers.includes(name),
  ).map((row) => {
    expect(row.code).toBe("KST_COMMIT_DIRECTIVE_INVALID");
    return row.repair.params.reason;
  });

describe("commit directives", () => {
  test("reads the directive of a top-level function, after other leading strings", async () => {
    const nf = await module(`export async function POST() { "use autocommit"; return 1; }
export async function PUT() { "use strict"; "use transaction"; return 2; }
export async function GET() { return 3; }
`);
    expect(commitDirectiveOfFunctionV1(nf, "POST")).toBe("use autocommit");
    expect(commitDirectiveOfFunctionV1(nf, "PUT")).toBe("use transaction");
    expect(commitDirectiveOfFunctionV1(nf, "GET")).toBeUndefined();
  });

  test("a directive an edit places in a switch clause is misplaced, though no source can hold it", async () => {
    const source = `export function POST(x) { switch (x) { case 1: "held"; default: "held"; } return 1; }\n`;
    const nf = JSON.parse(
      JSON.stringify(await module(source)).replaceAll('"held"', '"use autocommit"'),
    );
    const rows = commitDirectiveDiagnosticsV1([{ path: PATH, module: nf }], () => true);
    expect(rows.map((row) => row.repair.params.reason)).toEqual(["misplaced", "misplaced"]);
  });

  test.each([
    ["module level", `"use autocommit";\nexport function POST() { return 1; }\n`],
    [
      "after an import",
      `import "./a";\n"use transaction";\nexport function POST() { return 1; }\n`,
    ],
    ["later in a body", `export function POST() { const a = 1; "use autocommit"; return a; }\n`],
    ["in a nested block", `export function POST() { { "use autocommit"; } return 1; }\n`],
    ["parenthesized", `export function POST() { ("use autocommit"); return 1; }\n`],
    ["a template", "export function POST() { `use autocommit`; return 1; }\n"],
  ])("refuses at normalization: %s", async (_, source) => {
    await expect(
      normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({
      code: "KST_COMMIT_DIRECTIVE_INVALID",
      repair: { id: "fix-commit-directive", params: { reason: "misplaced" } },
    });
  });

  test("leaves an unrelated string statement alone", async () => {
    expect(
      await reasons(`export function POST() { const a = 1; "use nothing"; return a; }\n`),
    ).toEqual([]);
  });

  test("admits either directive on a handler", async () => {
    expect(await reasons(`export function POST() { "use autocommit"; return 1; }\n`)).toEqual([]);
    expect(await reasons(`export function POST() { "use transaction"; return 1; }\n`)).toEqual([]);
  });

  test("refuses a function that is not a handler", async () => {
    expect(await reasons(`export function helper() { "use autocommit"; return 1; }\n`)).toEqual([
      "not-handler",
    ]);
    expect(
      await reasons(
        `export function POST() { const f = () => { "use transaction"; }; return f; }\n`,
      ),
    ).toEqual(["not-handler"]);
  });

  test("refuses two directives in one body", async () => {
    expect(
      await reasons(`export function POST() { "use autocommit"; "use transaction"; return 1; }\n`),
    ).toEqual(["conflicting"]);
  });

  test("reads either directive on a server function, a module export or an inline one", async () => {
    for (const directive of ["use autocommit", "use transaction"]) {
      expect(
        await reasons(`"use server";\nexport async function run() { "${directive}"; return 1; }\n`),
      ).toEqual([]);
      const nf = await module(
        `export async function run() { "use server"; "${directive}"; return 1; }\n`,
      );
      expect(commitDirectiveOfServerCallableV1(moduleStatements(nf)[0] as never)).toBe(directive);
    }
    const plain = await module(`export async function run() { "use server"; return 1; }\n`);
    expect(commitDirectiveOfServerCallableV1(moduleStatements(plain)[0] as never)).toBeUndefined();
  });

  test('a program refuses "use autocommit" on a server function; it has no immediate mode', async () => {
    const reasonsIn = async (source: string) =>
      commitDirectiveDiagnosticsV1(
        [{ path: PATH, module: await module(source) }],
        () => false,
        true,
      ).map((row) => row.repair.params.reason);
    expect(
      await reasonsIn(
        `export async function run() { "use server"; "use autocommit"; return 1; }\n`,
      ),
    ).toEqual(["program"]);
    expect(
      await reasonsIn(
        `export async function run() { "use server"; "use transaction"; return 1; }\n`,
      ),
    ).toEqual([]);
  });

  test("refuses two directives in one server function", async () => {
    expect(
      await reasons(
        `export async function run() { "use server"; "use autocommit"; "use transaction"; return 1; }\n`,
      ),
    ).toEqual(["conflicting"]);
    expect(
      await reasons(
        `"use server";\nexport const run = async () => { "use autocommit"; "use transaction"; return 1; };\n`,
      ),
    ).toEqual(["conflicting"]);
  });
});

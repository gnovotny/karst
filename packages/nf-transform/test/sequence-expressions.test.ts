import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { deepEqualNode } from "@karst/nf-core";
import { printModule } from "../src/print";
import { admitWireProject } from "../src/wire-admission";
import { normalizeSource } from "./solid-source";
import { normalizeProjectModules } from "../src/project";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

async function canonical(source: string): Promise<string> {
  const nf = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const printed = printModule(nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(deepEqualNode(nf, reparsed)).toBe(true);
  expect(reparsed.id).toBe(nf.id);
  expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed);
  await expect(admitWireProject([{ path: "app/main.tsx", nf }], "wire")).resolves.toBeDefined();
  return printed;
}

test("the captured weekly recurrence update preserves native evaluation order", async () => {
  const source = `function run() {
    const firstStart = "2026-10-02T09:00:00.000Z";
    const until = new Date("2026-10-23T09:00:00.000Z");
    let count = 0;
    const out = [];
    for (let cursor = new Date(firstStart); cursor <= until && count < 104; cursor.setDate(cursor.getDate() + 7), count += 1) {
      out.push([cursor.toISOString(), count]);
    }
    return out;
  }`;
  const printed = await canonical(source);
  expect(printed).toContain("cursor.setDate(cursor.getDate() + 7) , count += 1");
  expect(runInNewContext(`${printed}; run();`)).toEqual(runInNewContext(`${source}; run();`));
  expect(runInNewContext(`${printed}; run();`)).toHaveLength(4);
});

test("sequence precedence preserves argument, array, property and assignment boundaries", async () => {
  const source = `function run() {
    const log = [];
    function stamp(n) { log.push(n); return n; }
    function take(a, b) { return [a, b]; }
    let n = 0;
    n = (stamp(1), stamp(2));
    return [take((stamp(3), stamp(4)), 5), [(stamp(6), stamp(7))], {value: (stamp(8), stamp(9))}, n, log];
  }`;
  const printed = await canonical(source);
  expect(runInNewContext(`${printed}; run();`)).toEqual([
    [4, 5],
    [7],
    { value: 9 },
    2,
    [1, 2, 3, 4, 6, 7, 8, 9],
  ]);
});

test("right-nested sequences retain grouping and callable receiver detachment", async () => {
  const source = `function run() {
    const receiver = {method: function() { return this === undefined; }};
    return [(1, (2, 3)), (0, receiver.method)()];
  }`;
  const printed = await canonical(source);
  expect(printed).toContain("1 , (2 , 3)");
  expect(runInNewContext(`"use strict"; ${printed}; run();`)).toEqual([3, true]);
});

test("the byte-exact rejected operations candidate preserves its comma across project wire admission", async () => {
  const files = ["schema", "operations"].map((name) => ({
    path: `src/${name}.tsx`,
    source: readFileSync(
      new URL(`./fixtures/sequence-expressions/${name}.tsx.txt`, import.meta.url),
      "utf8",
    ),
  }));
  // Batch27 run5 call5. This proves canonical admission; the candidate also
  // has independent status:string versus enum TypeScript errors.
  const project = await normalizeProjectModules(files, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(
    printModule(project.files.find((file) => file.path === "src/operations.tsx")!.nf, {
      specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS,
    }),
  ).toContain("cursor.setDate(cursor.getDate() + 7) , count += 1");
  await expect(
    admitWireProject(
      project.files.map(({ path, nf, imports }) => ({ path, nf, imports })),
      "wire",
    ),
  ).resolves.toBeDefined();
});

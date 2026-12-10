import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";
import { analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const foreignImports = ["first", "second"].map((local) => ({
  local,
  imported: local,
  specifier: "pkg",
}));

test("later initializer retains the earlier callable binding and loop shadows do not escape", async () => {
  const root = await normalizeSource(
    `import { first, second } from "pkg";
export function run() {
  for (let local = first, invoke = local; false;) invoke();
  for (let first = second, invoke = first; true;) { invoke(); break; }
  first();
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(root, { foreignImports, grants: [] }).functions.run!.effects.map(renderEffect),
  ).toEqual(["calls foreign:pkg#first (envelope)", "calls foreign:pkg#second (envelope)"]);
});

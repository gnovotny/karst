import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { expect, test } from "vitest";
import { analyzeModule, renderEffect } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const foreignImports = [
  { local: "first", specifier: "pkg", imported: "first" },
  { local: "second", specifier: "pkg", imported: "second" },
];

test("the original standalone receiver block retains its updated callable authority", async () => {
  const root = await normalizeSource(
    `import { first, second } from "pkg";
export function App() {
 const methods = {change() {this.run = second;}};
 {
  const receiver = {run: first, change: methods.change};
  receiver.change(); receiver.run();
 }
 return <main/>;
}
`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(root, { foreignImports, grants: [] }).functions.App!.effects.map(renderEffect),
  ).toEqual(["calls foreign:pkg#second (envelope)"]);
});

test("standalone block shadows do not replace an enclosing imported callable", async () => {
  const root = await normalizeSource(
    `import { first, second } from "pkg";
export function App() {
  { const first = second; first(); }
  first();
  return <main />;
}`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(root, { foreignImports, grants: [] }).functions.App!.effects.map(renderEffect),
  ).toEqual(["calls foreign:pkg#first (envelope)", "calls foreign:pkg#second (envelope)"]);
});

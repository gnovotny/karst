import { expect, test } from "vitest";
import { decode, deepEqualNode, encode, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { printModule } from "@karst/nf-transform/print";
import { analyzeCallableModule, analyzeModule, renderEffect } from "../src/index";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";

test("compiled browser handlers retain bare prompt through canonical and wire roundtrips", async () => {
  const root = await normalizeSource(
    `export function App() {
    return <button onClick={() => {
      const next = prompt("Rename task", "Current title");
      if (next?.trim()) console.log(next.trim());
    }}>Rename</button>;
  }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const printed = printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
  expect(printed).toContain('prompt("Rename task", "Current title")');
  expect(
    deepEqualNode(await normalizeSource(printed, { catalogRecords: NO_CATALOG_RECORDS_V1 }), root),
  ).toBe(true);
  expect(deepEqualNode(decode(encode(root)), root)).toBe(true);
  expect(analyzeModule(root, { grants: [] }).functions.App!.effects).toEqual([]);
});

test("a lexical prompt shadow keeps its capability authority", async () => {
  const root = await normalizeSource(
    `import { notify } from "effects-test-capability";
    export function App() {
      const prompt = () => notify("renamed");
      return <button onClick={() => prompt()}>Rename</button>;
    }`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(
    analyzeModule(root, {
      capabilityImports: [{ local: "notify", path: ["notify"] }],
      grants: [{ grant: "service:notify" }],
    }).functions.App!.effects.map(renderEffect),
  ).toEqual(["calls notify (exact)"]);
});

test("interpreted callable inputs receive no ambient prompt", async () => {
  const root = await normalizeSource('() => prompt("Rename task", "Current title")', {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  expect(() => analyzeCallableModule(root, { name: "rename", bindings: {} })).toThrow(
    /KST_AMBIENT_AUTHORITY_FORBIDDEN/,
  );
});

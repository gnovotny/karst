import { expect, test } from "vitest";

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PACKAGE_NAME, normalizeSource, printModule } from "../src/index";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const manifest = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"),
) as { exports: Record<string, string> };

test("@karst/nf-transform smoke", () => {
  expect(PACKAGE_NAME).toBe("@karst/nf-transform");
});

test("public normalizeSource lowers a minimal module", async () => {
  await expect(
    normalizeSource("const value = 1;", { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).resolves.toMatchObject({ kind: "Module" });
});

test("public printModule prints normalized source", async () => {
  const module = await normalizeSource("const value = 1;", {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  expect(printModule(module, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toContain(
    "const value = 1;",
  );
});

test("public normalize-print-normalize composition preserves the module id", async () => {
  const first = await normalizeSource("export function value() { return 1; }", {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const second = await normalizeSource(
    printModule(first, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(second.id).toBe(first.id);
});

test("published leaf subpaths stay listed and point at the owning modules", () => {
  expect(manifest.exports).toMatchObject({
    ".": "./src/index.ts",
    "./testing": "./src/testing/index.ts",
    "./normalize-source": "./src/normalize-source.ts",
    "./print": "./src/print.ts",
    "./project-correspondence": "./src/project-correspondence.ts",
    "./styled-project-hash": "./src/styled-project-hash.ts",
    "./project": "./src/project.ts",
    "./proto": "./src/proto.ts",
  });
});

test("the normalize-source subpath is the same function the barrel re-exports", async () => {
  const { normalizeSource: viaSubpath } = await import("@karst/nf-transform/normalize-source");
  expect(viaSubpath).toBe(normalizeSource);
});

test("normalize-source does not import the multi-file project module", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "src", "normalize-source.ts"),
    "utf8",
  );
  expect(source).not.toMatch(/from ["']\.\/project["']/);
});

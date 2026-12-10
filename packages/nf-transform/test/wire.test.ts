import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { decode, deepEqualNode, encodeToString } from "@karst/nf-core";

import { normalizeSource } from "../src/normalize-source";
import { GROUPS } from "./fixtures/groups";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

// Conformance family: IR encode/decode round-trip goldens + size budgets
// (real blake3 ids end-to-end).

const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), "goldens", "wire");
const UPDATE = process.env["UPDATE_GOLDENS"] === "1";

const PATCH_BUDGET = 4096; // single-expression patch chunk ≤ 4 KiB
const MODULE_BUDGET = 32768; // ~50-node module chunk ≤ 32 KiB

describe("source → normalize → encode → decode round-trip preserves ids", () => {
  for (const group of GROUPS) {
    test(group.name, async () => {
      const root = await normalizeSource(group.variants[0]!, {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      const decoded = decode(encodeToString(root));
      expect(decoded.id).toBe(root.id);
      expect(deepEqualNode(decoded, root)).toBe(true);
    });
  }
});

describe("wire goldens (frozen encoded form — wire format stability)", () => {
  for (const name of ["arith-formatting", "module-slice"] as const) {
    test(name, async () => {
      const group = GROUPS.find((g) => g.name === name)!;
      const wire = encodeToString(
        await normalizeSource(group.variants[0]!, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      );
      const path = join(GOLDEN_DIR, `${name}.json`);
      if (UPDATE) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, `${wire}\n`);
        return;
      }
      expect(wire).toBe(readFileSync(path, "utf8").trimEnd());
    });
  }
});

describe("size budgets (measured, tightened on evidence)", () => {
  test("single-expression patch chunk ≤ 4 KiB", async () => {
    const root = await normalizeSource("const total = subtotal + tax(subtotal, region);", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const bytes = Buffer.byteLength(encodeToString(root), "utf8");
    expect(bytes).toBeLessThanOrEqual(PATCH_BUDGET);
  });

  test("module fixture chunk ≤ 32 KiB", async () => {
    const group = GROUPS.find((g) => g.name === "module-slice")!;
    const root = await normalizeSource(group.variants[0]!, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const bytes = Buffer.byteLength(encodeToString(root), "utf8");
    expect(bytes).toBeLessThanOrEqual(MODULE_BUDGET);
  });
});

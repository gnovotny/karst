import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { ResolvedStyleImport, StylesheetNF } from "@karst/nf-transform";
import { describe, expect, test } from "vitest";

import { stylesheetIdOf } from "../src/import-resolver";

describe("stylesheet identity", () => {
  test("stylesheet identity frames ordered import tuples but excludes authority labels", () => {
    const nf: StylesheetNF = { version: "stylesheet-nf-v1", nodes: [] };
    const imports: readonly ResolvedStyleImport[] = [
      {
        specifier: "tailwindcss",
        virtualPath: "tailwindcss",
        contentId: `b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        authorityId: "authority-a",
      },
      {
        specifier: "tailwindcss/theme.css",
        virtualPath: "tailwindcss/theme.css",
        contentId: `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        authorityId: "authority-b",
      },
    ];
    const labelledDifferently = imports.map((item) => ({ ...item, authorityId: "other" }));
    expect(stylesheetIdOf(nf, imports)).toBe(stylesheetIdOf(nf, labelledDifferently));
    expect(stylesheetIdOf(nf, imports)).not.toBe(stylesheetIdOf(nf, [...imports].reverse()));
  });
});

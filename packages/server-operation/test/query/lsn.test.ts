import { describe, expect, test } from "vitest";

import { normalizeLsn } from "../../src/query/index";

describe("normalizeLsn (change-feed commit ordering)", () => {
  test("produces fixed-width, lexically-ordered hex", () => {
    const a = normalizeLsn("0/16B3748");
    const b = normalizeLsn("0/16B3750");
    expect(a).toHaveLength(16);
    expect(a < b).toBe(true);
  });

  test("orders across the LSN high word (the naive-string trap)", () => {
    // "1/0" > "0/FFFFFFFF" numerically, but "0/FFFFFFFF" > "1/0" as raw strings.
    // Normalization must restore numeric order.
    const low = normalizeLsn("0/FFFFFFFF");
    const high = normalizeLsn("1/0");
    expect(high > low).toBe(true);
  });

  test("equal LSNs normalize equal", () => {
    expect(normalizeLsn("2A/3C4D")).toBe(normalizeLsn("2A/3C4D"));
  });
});

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, test } from "vitest";
import { deepEqualNode } from "@karst/nf-core";
import type { NormNode } from "@karst/nf-core";

import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { MAX_NF_DEPTH, NormalizeError } from "../src/proto";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

// Conformance for: the TS→NF normalizer and the NF printer recurse on
// the host native stack. Without a deterministic bound, deeply nested source
// overflows with a raw host RangeError at a host-dependent depth — so identical
// input can normalize on one machine and throw on another (a
// parse(print(g)) ≅ g / determinism hazard). This is the same defect class
// fixed for the interpreter (finding #7 → KST_EVALUATION_DEPTH_EXCEEDED, MAX_EVAL_DEPTH). The fix: a
// deterministic depth bound (MAX_NF_DEPTH) raising a stable code (KST_SOURCE_NESTING_DEPTH_EXCEEDED).

// ---- deep-source generators (nesting level n) ----
const binary = (n: number) => `const x = 1${" + 1".repeat(n)};`; // left-Binary chain (TS parses via a loop)
const member = (n: number) => `const x = a${".b".repeat(n)};`; //   Member chain (TS parses via a loop)
const nestedIf = (n: number) => `${"if (true) { ".repeat(n)}1;${" }".repeat(n)}`; // statement/block nesting
const array = (n: number) => `const x = ${"[".repeat(n)}0${"]".repeat(n)};`; // ArrayLit nesting (recurses TS's own parser)
const paren = (n: number) => `const x = ${"(".repeat(n)}0${")".repeat(n)};`; // paren nesting (recurses TS's own parser)

async function codeOf(src: string): Promise<string> {
  return normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
    () => "OK",
    (e: unknown) =>
      e instanceof NormalizeError ? e.code : `RAW:${(e as Error).constructor?.name ?? typeof e}`,
  );
}

const OVER = MAX_NF_DEPTH + 500; // safely past the bound
const UNDER = MAX_NF_DEPTH - 200; // safely inside the bound

describe("the depth bound is a deterministic constant, not host-stack probing", () => {
  test("MAX_NF_DEPTH is a fixed constant above the interp fixtures' depth (1200)", () => {
    expect(Number.isInteger(MAX_NF_DEPTH)).toBe(true);
    expect(MAX_NF_DEPTH).toBeGreaterThan(1200); // interp's finding-#7 fixture (1200-deep) must still normalize
  });
});

describe("deep chains raise a stable code, never a raw RangeError (was: host overflow)", () => {
  for (const [name, gen] of [
    ["binary chain", binary],
    ["member chain", member],
    ["nested-if statements", nestedIf],
  ] as const) {
    test(`${name} past the bound → KST_SOURCE_NESTING_DEPTH_EXCEEDED`, async () => {
      expect(await codeOf(gen(OVER))).toBe("KST_SOURCE_NESTING_DEPTH_EXCEEDED");
    });
  }
});

describe("shapes that overflow TS's own delegated parser are re-coded, not raw", () => {
  // TS's recursive-descent parser overflows on deep parens/arrays at a
  // host-dependent depth *below* our bound, before our walk runs. That raw
  // RangeError must surface as a stable code, never escape as a host error.
  for (const [name, gen] of [
    ["paren nesting", paren],
    ["array nesting", array],
  ] as const) {
    test(`${name} → KST_SOURCE_NESTING_DEPTH_EXCEEDED (never RAW:RangeError)`, async () => {
      const code = await codeOf(gen(OVER));
      expect(code).not.toMatch(/^RAW:/);
      expect(code).toBe("KST_SOURCE_NESTING_DEPTH_EXCEEDED");
    });
  }
});

describe("the bound is stable across runs (identical input → identical outcome)", () => {
  test("over-bound input yields KST_SOURCE_NESTING_DEPTH_EXCEEDED on every evaluation", async () => {
    expect([await codeOf(binary(OVER)), await codeOf(binary(OVER))]).toEqual([
      "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
      "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
    ]);
  });
  test("under-bound input normalizes on every evaluation", async () => {
    expect([await codeOf(binary(UNDER)), await codeOf(binary(UNDER))]).toEqual(["OK", "OK"]);
  });
});

describe("the KST_SOURCE_NESTING_DEPTH_EXCEEDED diagnostic carries the registry contract (fault: user, bounded repair)", () => {
  test("code + message shape", async () => {
    const err = (await normalizeSource(binary(OVER), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }).then(
      () => null,
      (e: unknown) => e,
    )) as NormalizeError;
    expect(err).toBeInstanceOf(NormalizeError);
    expect(err.code).toBe("KST_SOURCE_NESTING_DEPTH_EXCEEDED");
    expect(err.message).toContain("KST_SOURCE_NESTING_DEPTH_EXCEEDED");
    expect(err.message).toMatch(new RegExp(String(MAX_NF_DEPTH))); // names the bound for repair
  });
});

describe("parse(print(g)) ≅ g still holds at depth just under the bound", () => {
  test("a deep binary chain round-trips exactly", async () => {
    const g = await normalizeSource(binary(UNDER), { catalogRecords: EMPTY_CATALOG_RECORDS });
    const printed = printModule(g, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(reparsed.id).toBe(g.id);
    expect(deepEqualNode(reparsed, g)).toBe(true);
    expect(printModule(reparsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(printed); // idempotent at depth
  });
});

// ---- printer treatment: it recurses on the same shapes and overflows too ----
const ID = `b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const nn = (kind: string, atoms: string[], children: NormNode[]): NormNode =>
  ({ kind, atoms, children, id: ID }) as NormNode;
function deepArrayNode(d: number): NormNode {
  let x: NormNode = nn("NumLit", ["0"], []);
  for (let i = 0; i < d; i++) x = nn("ArrayLit", [], [x]);
  return nn("Module", [], [nn("ExprStmt", [], [x])]);
}
function deepBinaryNode(d: number): NormNode {
  let x: NormNode = nn("NumLit", ["1"], []);
  for (let i = 0; i < d; i++) x = nn("Binary", ["+"], [x, nn("NumLit", ["1"], [])]);
  return nn(
    "Module",
    [],
    [nn("VarDecl", ["const"], [nn("Ident", ["x"], []), nn("Missing", [], []), x])],
  );
}

describe("printer: deep trees raise a stable code, never a raw RangeError", () => {
  // The printer only ever receives trees from the (now-bounded) normalizer, but
  // it is exported and consumed directly (daemon splice, cli). A tree deeper
  // than the printer's own native ceiling must yield a stable code, not a host
  // RangeError. deepArrayNode overflows the printer's native stack (below the
  // bound); deepBinaryNode is caught by the deterministic bound.
  for (const [name, build] of [
    ["deep ArrayLit tree (native ceiling below the bound)", deepArrayNode],
    ["deep Binary tree (deterministic bound)", deepBinaryNode],
  ] as const) {
    test(`printModule(${name}) → KST_SOURCE_NESTING_DEPTH_EXCEEDED`, () => {
      let thrown: unknown;
      try {
        printModule(build(OVER + 1500), { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(NormalizeError);
      expect((thrown as NormalizeError).code).toBe("KST_SOURCE_NESTING_DEPTH_EXCEEDED");
    });
  }

  test("printModule still prints an under-bound tree unchanged", () => {
    expect(printModule(deepBinaryNode(3), { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS })).toBe(
      "const x = 1 + 1 + 1 + 1;\n",
    );
  });
});

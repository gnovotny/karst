import { expect, test } from "vitest";
import type { NormNode } from "@karst/nf-core";

import { normalizeSource } from "../src/normalize-source";
import { MERKLE_PAIR } from "./fixtures/groups";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

// Content-derived stable IDs make incrementality salsa-style —
// a one-statement edit must not disturb sibling subtree ids (merkle locality).

function childByKind(node: NormNode, kind: string): NormNode {
  const found = node.children.find((c) => c.kind === kind);
  if (!found) throw new Error(`no ${kind} child`);
  return found;
}

test("shared function subtree keeps its id across an unrelated module edit", async () => {
  const a = await normalizeSource(MERKLE_PAIR.a, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const b = await normalizeSource(MERKLE_PAIR.b, { catalogRecords: EMPTY_CATALOG_RECORDS });

  expect(a.id).not.toBe(b.id); // the edit is real…
  const funcA = childByKind(a, "FuncDecl");
  const funcB = childByKind(b, "FuncDecl");
  expect(funcA.id).toBe(funcB.id); // …but the untouched subtree is byte-stable.
});

test("edit localizes: only the ancestor chain of the change diverges", async () => {
  const a = await normalizeSource(MERKLE_PAIR.a, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const b = await normalizeSource(MERKLE_PAIR.b, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const declA = childByKind(a, "VarDecl");
  const declB = childByKind(b, "VarDecl");
  expect(declA.id).not.toBe(declB.id);
  // Inside the changed declaration, the untouched name subtree is stable.
  expect(declA.children[0]!.id).toBe(declB.children[0]!.id);
  expect(declA.children[2]!.id).not.toBe(declB.children[2]!.id);
});

test("ids are pure functions of content: same source twice → identical tree ids", async () => {
  const first = await normalizeSource(MERKLE_PAIR.a, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const second = await normalizeSource(MERKLE_PAIR.a, { catalogRecords: EMPTY_CATALOG_RECORDS });
  const collect = (n: NormNode, acc: string[] = []): string[] => {
    acc.push(n.id);
    n.children.forEach((c) => collect(c, acc));
    return acc;
  };
  expect(collect(second)).toEqual(collect(first));
});

test("editing a function body changes that function's id", async () => {
  const before = childByKind(
    await normalizeSource("export function value() { return 1; }", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
    "FuncDecl",
  );
  const after = childByKind(
    await normalizeSource("export function value() { return 2; }", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
    "FuncDecl",
  );

  expect(after.id).not.toBe(before.id);
});

test("inserting a sibling changes the module but preserves the untouched sibling id", async () => {
  const before = await normalizeSource("export function stable() { return 1; }", {
    catalogRecords: EMPTY_CATALOG_RECORDS,
  });
  const after = await normalizeSource(
    ["const inserted = 2;", "export function stable() { return 1; }"].join("\n"),
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  const stableBefore = childByKind(before, "FuncDecl");
  const stableAfter = childByKind(after, "FuncDecl");

  expect(after.id).not.toBe(before.id);
  expect(stableAfter.id).toBe(stableBefore.id);
});

test("exportedness participates in declaration identity", async () => {
  const privateFn = childByKind(
    await normalizeSource("function value() { return 1; }", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
    "FuncDecl",
  );
  const exportedFn = childByKind(
    await normalizeSource("export function value() { return 1; }", {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
    "FuncDecl",
  );

  expect(exportedFn.id).not.toBe(privateFn.id);
});

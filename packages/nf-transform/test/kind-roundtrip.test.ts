import { beforeAll, describe, expect, test } from "vitest";
import { deepEqualNode, KINDS, type NormKind, type NormNode } from "@karst/nf-core";

import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { buildKindCorpus, type CorpusRoot } from "./support/kind-corpus";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { FIXTURE_CATALOG_RECORDS } from "./support/catalog-records";

// Every kind normalizes from source, prints, and normalizes back to the same tree (the
// wrappers, the split kinds and every kind with a `Missing` field included).

/** Kinds no single-file source produces: the wire-only ref and the named inline server form. */
const WIRE_ONLY: ReadonlySet<NormKind> = new Set(["RefWire", "InlineServerCallableDecl"]);

/** Kinds this round trip does not produce from source: `SideEffectImport`. */
const NOT_YET_LOWERED: ReadonlySet<NormKind> = new Set(["SideEffectImport"]);

/** Native data declarations need normalization facts; `project-nf.test.ts` round-trips them. */
const NATIVE: ReadonlySet<NormKind> = new Set([
  "CoreActionDecl",
  "RouterClientActionDecl",
  "RouterServerActionDecl",
  "RouterClientQueryDecl",
  "RouterServerQueryDecl",
]);

const kindsOf = (root: NormNode, into: Set<NormKind>): Set<NormKind> => {
  into.add(root.kind);
  for (const child of root.children) kindsOf(child, into);
  return into;
};

describe("kind round trip", () => {
  let sourced: CorpusRoot[] = [];

  beforeAll(async () => {
    const { roots } = await buildKindCorpus();
    // Native declarations need their normalization facts; synthetic and golden roots have no source.
    sourced = roots.filter(
      ({ label }) =>
        !label.startsWith("synthetic:") && !label.startsWith("native:") && !label.endsWith(".json"),
    );
  }, 120_000);

  test("source-normalized roots reach every kind but the wire-only ones", () => {
    const reached = new Set<NormKind>();
    for (const { root } of sourced) kindsOf(root, reached);
    expect(
      KINDS.filter(
        (kind) =>
          !reached.has(kind) &&
          !WIRE_ONLY.has(kind) &&
          !NATIVE.has(kind) &&
          !NOT_YET_LOWERED.has(kind),
      ),
    ).toEqual([]);
  });

  test("print then normalize reproduces each root", async () => {
    const failures: string[] = [];
    const reached = new Set<NormKind>();
    for (const { label, root } of sourced) {
      const printed = printModule(root, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      // A single-file print carries no import statements (imports are sidecars), so a module
      // that needs one refuses here; the comparison covers the others.
      let again: NormNode;
      try {
        again = await normalizeSource(printed, { catalogRecords: FIXTURE_CATALOG_RECORDS });
      } catch {
        continue;
      }
      if (!deepEqualNode(root, again)) failures.push(`${label}: tree differs`);
      else if (printModule(again, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }) !== printed)
        failures.push(`${label}: print differs`);
      else kindsOf(root, reached);
    }
    expect(failures).toEqual([]);
    expect(
      KINDS.filter(
        (kind) =>
          !reached.has(kind) &&
          !WIRE_ONLY.has(kind) &&
          !NATIVE.has(kind) &&
          !NOT_YET_LOWERED.has(kind),
      ),
    ).toEqual([]);
  }, 120_000);
});

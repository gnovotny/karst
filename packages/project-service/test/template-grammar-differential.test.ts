/**
 * CI differential for the template expression grammar.
 *
 * Every enumerated grammar case to the fixed depth whose grammar verdict is decided (not `checker`),
 * including the `new Date("…")` construction against each result type and in comparisons
 *:
 * (a) its TSX source normalizes with @karst/nf-transform to the case's NF, ignoring ids;
 * (b) installed checker, through the snippet checker, agrees with the grammar on ok vs not-ok.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { emitProjectDialectDts, normalizeSource } from "@karst/nf-transform";
import {
  enumerateGrammarCases,
  TEMPLATE_GRAMMAR_CASE_MAX_DEPTH,
  type GrammarCase,
  type NormNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { installedCheckerProjectDialectV1 } from "@karst/ts-checker";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import {
  createTemplateExpressionCheckerV1,
  type TemplateExpressionCheckerV1,
} from "../src/template-expression-check.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  testCheckerInputs,
} from "./project-dependencies-fixture.js";

/** Fills per snippet document; one diagnostic query per document. */
const BATCH = 1_000;

interface Shape {
  readonly kind: string;
  readonly atoms: readonly string[];
  readonly children: readonly Shape[];
}

const shape = (node: NormNode): Shape => ({
  kind: node.kind,
  atoms: node.atoms,
  children: node.children.map(shape),
});

function freeNames(node: NormNode, out: Set<string> = new Set()): Set<string> {
  // `new Date(...)` reads the global constructor; binding `Date` would shadow it.
  if (node.kind === "Ident" && node.atoms[0] !== "Date") out.add(node.atoms[0]!);
  for (const child of node.children) freeNames(child, out);
  return out;
}

/**
 * NF of the case's source as authored in a scope that binds every name it reads. Binding the
 * misspelled names too keeps the normalizer's unresolved-identifier refusal out of a shape check.
 */
async function normalizedExpression(c: GrammarCase): Promise<Shape> {
  const params = [...freeNames(c.expression)].join(", ");
  const module = await normalizeSource(
    `function __case(${params}) {\n  const __fill = ${c.expressionSource};\n}\n`,
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const block = module.children[0]!.children[2]!;
  const declaration = block.children[0]!;
  if (module.children.length !== 1 || block.kind !== "Block" || declaration.kind !== "VarDecl") {
    throw new Error(`unexpected wrapper NF for ${c.id}`);
  }
  return shape(declaration.children[2]!);
}

let root: string;
let checker: TemplateExpressionCheckerV1;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-template-differential-"));
  await installTestReleasePackages(root);
  const installed = await installTestDependencies(root);
  const dialect = installedCheckerProjectDialectV1(
    emitProjectDialectDts(createProjectCatalogServing().servingProjection),
  );
  checker = createTemplateExpressionCheckerV1(
    installedTypeCheckerAuthority(...testCheckerInputs(installed), dialect, "tsrs"),
    { checker: "tsrs" },
  );
}, 60_000);

afterAll(async () => {
  await checker?.close();
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

it("grammar verdicts and NF agree with @karst/nf-transform and the installed checker over the enumerated cases", async () => {
  const started = performance.now();
  const all = [...enumerateGrammarCases({ maxDepth: TEMPLATE_GRAMMAR_CASE_MAX_DEPTH })];
  const cases = all.filter((c) => c.expected.ok !== "checker");
  expect(cases.some((c) => c.expected.ok === true)).toBe(true);
  expect(cases.some((c) => c.expected.ok === false)).toBe(true);

  const nfMismatches: string[] = [];
  for (const c of cases) {
    const actual = await normalizedExpression(c);
    if (JSON.stringify(actual) !== JSON.stringify(shape(c.expression)))
      nfMismatches.push(`${c.id}: ${c.expressionSource}`);
  }
  const nfMs = performance.now() - started;

  const verdictMismatches: string[] = [];
  let codeMismatches = 0;
  for (let offset = 0; offset < cases.length; offset += BATCH) {
    const batch = cases.slice(offset, offset + BATCH);
    const outcome = await checker.check({
      fills: batch.map((c) => ({
        slot: c.id,
        source: c.expressionSource,
        slotType: c.slot,
        scope: c.scope,
      })),
    });
    if (outcome.kind !== "checked")
      throw new Error(`The checker held: ${JSON.stringify(outcome.diagnostics)}`);
    outcome.results.forEach((result, index) => {
      const c = batch[index]!;
      if (result.ok !== c.expected.ok) {
        verdictMismatches.push(
          `${c.id}: ${c.expressionSource} grammar=${JSON.stringify(c.expected)} installedChecker=${JSON.stringify(result)}`,
        );
      } else if (
        result.ok === false &&
        c.expected.ok === false &&
        result.code !== c.expected.code
      ) {
        codeMismatches += 1;
      }
    });
  }
  const totalMs = performance.now() - started;
  console.info(
    `template grammar differential: ${cases.length} decided cases of ${all.length} ` +
      `(${cases.filter((c) => c.expected.ok === true).length} valid, ${cases.filter((c) => c.expected.ok === false).length} invalid); ` +
      `NF ${nfMs.toFixed(0)} ms, the checker ${(totalMs - nfMs).toFixed(0)} ms, total ${totalMs.toFixed(0)} ms; ` +
      `verdict mismatches ${verdictMismatches.length}, KST_TEMPLATE_FILL_TYPE_MISMATCH/KST_TEMPLATE_FILL_SCOPE_MISMATCH differences on agreed refusals ${codeMismatches}`,
  );
  expect(nfMismatches).toEqual([]);
  expect(verdictMismatches).toEqual([]);
  // Codes are not compared: with several errors in one fill, the grammar reports its first finding
  // in evaluation order and the snippet checker its first diagnostic in source order, so
  // `row.owner < crurentUser` is KST_TEMPLATE_FILL_SCOPE_MISMATCH from the grammar and KST_TEMPLATE_FILL_TYPE_MISMATCH from the checker. The count is logged.
}, 180_000);

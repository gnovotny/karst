/**
 * The restart analysis snapshot is trusted when its epoch matches
 * (`docs/specs/preparation-and-admission.md#cold-recovery-and-the-analysis-snapshot`): nothing in the stored data notices that a newer
 * Karst build computes a restored analysis differently, so a change to one without an epoch bump
 * restores the older build's results (a KST_SERVER_FUNCTION_INVALID table that admits what the new build refuses).
 * Two pins stand beside the epoch:
 * - the output digest: one fixture's stored placement tables (statement reach, placement uses),
 *   environment reads, unit environment names and closure analysis parts (each entry's read log
 *   and result), so a semantic change anywhere in the code that computes them (including the
 *   shared nf-core walkers) fails it;
 * - the source digests: the codec of the snapshot and the main producers of its restored analyses.
 *   A change the fixture does not exercise still fails here.
 *
 * When it fails:
 * 1. Bump `PROJECT_ANALYSIS_SNAPSHOT_EPOCH_V2` in `src/project-analysis-snapshot-v2.ts`. Every pin
 *    change bumps the epoch, including a comment or a refactor with equal output: the bump costs one
 *    cold restart, a missed bump restores wrong results.
 * 2. Copy the printed epoch and digests into `PINNED` (the bump itself changes the digest of
 *    `project-analysis-snapshot-v2.ts`).
 * A file that starts or stops producing a restored result joins or leaves `SOURCES`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { closureAnalysisPartV1, resetClosureAnalysisMemoV1 } from "@karst/nf-core";
import {
  moduleAnalysisTablesV1,
  seedUnitEnvironmentReadNamesV1,
  unitEnvironmentReadNamesRowsV1,
  unitEnvironmentReadNamesV1,
} from "@karst/nf-transform";

import { PROJECT_ANALYSIS_SNAPSHOT_EPOCH_V2 } from "../src/project-analysis-snapshot-v2.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../src/project-revision-codecs.js";
import { deriveColdProjectFacts } from "../src/project-revision-preparer.js";

const E = new TextEncoder();
const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));

/** The codec of the snapshot and the main producers of its restored analyses, from `packages/`. */
const SOURCES = [
  // Per-module placement reach, placement uses and environment reads; unit environment names.
  "nf-transform/src/server-operation-admission.ts",
  // `admittedClosures`, restored with each derived module, and the stored closure analyses: their
  // codec, and every module the analysis reads through. A read the stored log lacks still replays.
  "nf-core/src/closure-analysis.ts",
  "nf-core/src/closure-analysis-memo.ts",
  "nf-core/src/closure-analysis-part.ts",
  "nf-core/src/resolve-binding.ts",
  "nf-core/src/declaration-dependencies.ts",
  "nf-core/src/decl-index.ts",
  "nf-core/src/lexical-scope.ts",
  "nf-core/src/plan-captures.ts",
  "nf-core/src/executor-policy.ts",
  "nf-core/src/tier.ts",
  "nf-core/src/deterministic-stdlib.ts",
  "nf-core/src/generated/browser-value-globals.gen.ts",
  "nf-core/src/kinds.ts",
  "nf-core/src/binding-names.ts",
  "nf-core/src/import-target.ts",
  "nf-core/src/project-path.ts",
  "nf-core/src/schema/walk.ts",
  "nf-core/src/schema/atom-grammar.ts",
  "nf-core/src/schema/node-family.ts",
  "authoring/src/derived-module-restore.ts",
  "authoring/src/project-normalization-restore.ts",
  "authoring/src/project-analysis-parts.ts",
  "authoring/src/project-analysis-snapshot-v2.ts",
] as const;

/** Every stored table kind: db and Storage placement, `process.env` and `import.meta.env` reads. */
const FIXTURE: Readonly<Record<string, string>> = {
  "app/helper.ts": [
    'import { find } from "karst/db";',
    'export async function readItems() { return await find({ collection: "items" }); }',
    "export function bridge() { return readItems(); }",
    "export function secret() { return process.env.SECRET ?? import.meta.env.PUBLIC_X; }",
    "export function named() { const { PUBLIC_C } = import.meta.env; return PUBLIC_C; }",
  ].join("\n"),
  "app/store.ts": 'import { Storage } from "karst/storage";\nexport const bucket = Storage;',
  // Closure analyses: a handler and a JSX expression reaching a module-local helper.
  "app/page.tsx": [
    "function label(value: string) { return value.toUpperCase(); }",
    'export function Page() { return <button onClick={() => label("b")}>{label("t")}</button>; }',
  ].join("\n"),
  "app/ops.ts": [
    'import { bridge } from "./helper";',
    'export async function list() { "use server"; await import("./helper"); return await bridge(); }',
  ].join("\n"),
};

const PINNED = {
  epoch: "project-analysis/69",
  output: "87b16824f353db0c",
  sources: {
    "nf-transform/src/server-operation-admission.ts": "b3d2c8f56ab3ed55",
    "nf-core/src/closure-analysis.ts": "505f1de88931f065",
    "nf-core/src/closure-analysis-memo.ts": "6b2d704994ce7507",
    "nf-core/src/closure-analysis-part.ts": "689f5cfded51bea6",
    "nf-core/src/resolve-binding.ts": "79c7b135dda07d04",
    "nf-core/src/declaration-dependencies.ts": "df919fad5c239f23",
    "nf-core/src/decl-index.ts": "0f0689634e2d32cd",
    "nf-core/src/lexical-scope.ts": "37cfd34ec289c06c",
    "nf-core/src/plan-captures.ts": "f1cd48c84b035e2c",
    "nf-core/src/executor-policy.ts": "ec4e21442b7051e8",
    "nf-core/src/tier.ts": "d329212b81794546",
    "nf-core/src/deterministic-stdlib.ts": "e02de80cf0ccad7b",
    "nf-core/src/generated/browser-value-globals.gen.ts": "da1b7cc033094cc0",
    "nf-core/src/kinds.ts": "002c505eab824b1f",
    "nf-core/src/binding-names.ts": "151586292e087e6d",
    "nf-core/src/import-target.ts": "bd822310f3de9d36",
    "nf-core/src/project-path.ts": "d8919e19d3bc7ebb",
    "nf-core/src/schema/walk.ts": "e6a1f2386d36892b",
    "nf-core/src/schema/atom-grammar.ts": "69781c2d698b80e9",
    "nf-core/src/schema/node-family.ts": "7ea4b9f72de57a97",
    "authoring/src/derived-module-restore.ts": "bada54bc1ba654ce",
    "authoring/src/project-normalization-restore.ts": "b70a2d17e781d998",
    "authoring/src/project-analysis-parts.ts": "3d3bf69308399fa6",
    "authoring/src/project-analysis-snapshot-v2.ts": "0f5ed1f5b30b16c4",
  },
};

const digest = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 16);

/** The fixture's stored per-module tables, unit environment names and closure parts. */
async function storedOutput(): Promise<unknown> {
  // Only this derivation's analyses: another test's in the worker would join the parts.
  resetClosureAnalysisMemoV1();
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: `${kind}-epoch`, version: "v1", bytes: E.encode(kind) }],
    });
  const { facts } = await deriveColdProjectFacts(
    {
      recordStore: { readCatalogRecords: () => new Map() },
      source: {
        revision: 1,
        files: Object.entries(FIXTURE).map(([path, text]) => ({
          path,
          kind: "module" as const,
          bytes: E.encode(text),
        })),
      },
      assets: { revision: 1, assets: [] },
      derivationContext: resolvedDerivationContextV1({
        revision: 1,
        admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
        parserCompiler: authority("parser-compiler"),
        catalogContracts: authority("catalog-contracts"),
        importResolution: authority("import-resolution"),
        correspondenceImpact: authority("correspondence-impact"),
        claimExtraction: authority("claim-extraction"),
        authorityInputDerivation: authority("authority-input-derivation"),
        preparationAlgorithm: authority("preparation-algorithm"),
      }),
    },
    new AbortController().signal,
  );
  const tables = facts.derived.files.map((file) => [
    file.path,
    moduleAnalysisTablesV1({ path: file.path, module: file.module.nf, imports: file.imports }),
  ]);
  // One server unit per module keeping every top-level statement.
  seedUnitEnvironmentReadNamesV1([]);
  unitEnvironmentReadNamesV1(
    facts.derived.files.map((file, at) => ({
      id: `u:${file.path}`,
      node: file.module.nf,
      unit: {
        projection: "server",
        body: (tables[at]![1] as { reaches: readonly unknown[] }).reaches.map((_, index) => index),
      },
    })),
  );
  const closureParts = facts.derived.files.flatMap((file) => {
    const part = closureAnalysisPartV1(file.path, file.module.nf);
    return part === undefined ? [] : [[file.path, new TextDecoder().decode(part.bytes)]];
  });
  expect(closureParts.length).toBeGreaterThan(0);
  return { tables, unitEnvironmentNames: unitEnvironmentReadNamesRowsV1(), closureParts };
}

test("restored analyses change only with a snapshot epoch bump", async () => {
  const actual = {
    epoch: PROJECT_ANALYSIS_SNAPSHOT_EPOCH_V2,
    output: digest(JSON.stringify(await storedOutput())),
    sources: Object.fromEntries(
      SOURCES.map((path) => [path, digest(readFileSync(`${PACKAGES}${path}`))]),
    ),
  };
  expect(
    actual,
    "a restored analysis changed: bump the snapshot epoch, then update PINNED (see this file's " +
      `header): ${JSON.stringify(actual)}`,
  ).toEqual(PINNED);
});

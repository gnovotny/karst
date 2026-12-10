/**
 * Golden refusals of complete preparation: a restart restored from the analysis snapshot skips
 * them, because the accepted revision passed them. That binding holds only if a changed check
 * changes `preparation-algorithm` authority, so each stored input must still produce its stored
 * outcome until `FINAL_DERIVATION_VERSION` is bumped. Regenerate the fixture after a bump with
 * KARST_REGENERATE_REFUSAL_CORPUS=1; without a bump, regenerating a changed outcome throws.
 *
 * Each code the skipped refusals hold has a case and a near miss, except those no authored input
 * reaches:
 * - KST_MALFORMED_WIRE_INPUT and KST_INLINE_HANDLER_ID_MISMATCH: system faults, internal mismatches of a producer's own facts.
 * - KST_QUERY_CAPABILITY_INVALID: a system fault for missing artifact pins, which the provider always supplies.
 * - KST_AMBIENT_AUTHORITY_FORBIDDEN: server analysis passes `freeCallRoots: "runtime"`, so a free call root is admitted,
 *   and an undeclared one refuses KST_UNRESOLVED_IDENTIFIER at normalization first (a case here). A relaxed server
 *   unit's call of a name outside its table (`queueMicrotask`) refuses KST_AMBIENT_AUTHORITY_FORBIDDEN in publish's linked
 *   analysis (`publish.ts`), which complete preparation does not run: such a project prepares here.
 * KST_UNRESOLVED_IDENTIFIER, KST_SERVER_FUNCTION_INVALID, KST_DUPLICATE_IMPORT_LOCAL and KST_INLINE_HANDLER_INVALID reach their case at normalization, whose result the
 * snapshot also stores; the analyzer's own KST_UNRESOLVED_IDENTIFIER and KST_DUPLICATE_IMPORT_LOCAL throws sit behind those.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { asReleaseImageId } from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import { createProjectOwnerProviderV1 } from "../../authoring/src/project-owner-provider.js";
import {
  DEFAULT_ADMISSION_CONFIGURATION_V1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../../authoring/src/project-revision-codecs.js";
import { deriveColdProjectFacts } from "../../authoring/src/project-revision-preparer.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../../authoring/src/publish.js";

import { FINAL_DERIVATION_VERSION } from "../src/session-authorities.js";

const E = new TextEncoder();
const FIXTURE = fileURLToPath(new URL("./fixtures/refusal-corpus.json", import.meta.url));

interface RefusalCase {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  /** The refusal code, or `admit` for a near miss that prepares. */
  readonly expect: string;
}

interface Corpus {
  readonly revision: string;
  readonly cases: readonly RefusalCase[];
}

const stored = (): Corpus => JSON.parse(readFileSync(FIXTURE, "utf8")) as Corpus;

async function outcomeOf(files: RefusalCase["files"]): Promise<string> {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(kind: K) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [{ revision: 1, name: kind, version: "1", bytes: E.encode(kind) }],
    });
  const provider = createProjectOwnerProviderV1({
    projectId: "refusal-corpus",
    tenantId: "refusal-corpus",
    activationId: `b3:${"a".repeat(64)}`,
    linkedProfile: BOUNDED_SERVER_NF_PROFILE,
    preferredModule: "src/App.tsx",
    clientPorts: {
      publish: async (modules) => ({
        imageId: asReleaseImageId(
          hashCanonicalId("b3:", E.encode(modules.map((module) => module.hash).join("\0"))),
        ),
      }),
    },
    sourceRosterHead: (projectId) => ({
      sessionId: "refusal-corpus",
      walEpoch: "epoch",
      seq: 1,
      projectId,
    }),
  });
  try {
    const { facts } = await deriveColdProjectFacts(
      {
        recordStore: { readCatalogRecords: () => new Map() },
        source: {
          revision: 1,
          files: Object.entries(files).map(([path, text]) => ({
            path,
            kind: "module" as const,
            bytes: E.encode(text),
          })),
        },
        assets: { revision: 1, assets: [] },
        derivationContext: resolvedDerivationContextV1({
          revision: 1,
          // With analysis on: off mode skips the analysis refusals and keeps every other one.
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
    const prepared = await provider.prepare(facts, new AbortController().signal);
    if (prepared.kind === "prepared") return "admit";
    if (prepared.kind === "refused") return prepared.diagnostics[0].code;
    return prepared.kind;
  } catch (error) {
    const failure = error as { code?: string; cause?: { code?: string } };
    return failure.code ?? failure.cause?.code ?? String(error);
  }
}

if (process.env.KARST_REGENERATE_REFUSAL_CORPUS === "1") {
  const corpus = stored();
  const cases: RefusalCase[] = [];
  for (const row of corpus.cases) {
    const outcome = await outcomeOf(row.files);
    if (outcome !== row.expect && corpus.revision === FINAL_DERIVATION_VERSION) {
      throw new Error(
        `${row.name}: ${row.expect} became ${outcome}; bump FINAL_DERIVATION_VERSION to regenerate`,
      );
    }
    cases.push({ ...row, expect: outcome });
  }
  writeFileSync(
    FIXTURE,
    `{\n  "revision": ${JSON.stringify(FINAL_DERIVATION_VERSION)},\n  "cases": [\n${cases
      .map((row) => `    ${JSON.stringify(row)}`)
      .join(",\n")}\n  ]\n}\n`,
  );
}

describe("complete preparation's refusal corpus", () => {
  test("is stored under the current preparation algorithm", () => {
    expect(stored().revision).toBe(FINAL_DERIVATION_VERSION);
  });

  test.each(stored().cases.map((row) => [row.name, row] as const))(
    "%s",
    { timeout: 60_000 },
    async (_name, row) => {
      expect(await outcomeOf(row.files)).toBe(row.expect);
    },
  );
});

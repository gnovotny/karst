import { describe, expect, test, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  COLD_STYLE_LIMITS_ID,
  createColdStyleProvider,
  type AcceptedColdStyleMaterialV1,
  type ColdStyleCompileRequest,
  type ColdStyleCorpusV1,
  type IncrementalStyleProviderOptions,
  type PreparedColdStyleV1,
} from "@karst/style-engine/cold-style-provider";
import {
  encodeFinalStyleSafetyCertificateV1,
  encodeStyleCandidateAccumulatorV1,
  finalStyleArtifactV1,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
  finalStyleEvidenceV2,
  finalStyleSafetyCertificateV1,
  observeFinalStyleCanonicalConstructionsV1,
  type FinalStyleEvidenceV2,
} from "@karst/style-engine/final-style-codecs";

import {
  projectStylePublicationAuthorityV1,
  projectStylePublicationV1,
} from "../src/project-style-publication";

const E = new TextEncoder();
const id = <P extends string>(prefix: P, label: string): `${P}${string}` =>
  hashCanonicalId(prefix, E.encode(label)) as `${P}${string}`;

const ZERO_COMPILE_WORK = Object.freeze({
  tailwindBuilds: 0,
  tailwindCandidatesSubmitted: 0,
  tailwindCompilerRebuilds: 0,
  lightningPasses: 0,
  assetRewritePasses: 0,
  finalStyleInspections: 0,
});

function evidence(label: string): FinalStyleEvidenceV2 {
  return finalStyleEvidenceV2({
    revision: 2,
    occurrenceRoot: id("b3:", `${label}:occurrence`),
    importChainRoot: id("b3:", "imports"),
    catalogEvidenceRoot: id("b3:", "catalog"),
    preservedMappingRoot: id("b3:", "mappings"),
  });
}

function corpus(): ColdStyleCorpusV1 {
  const authorityId = (name: string) => id("b3:", name);
  return Object.freeze({
    selectedCssGraphId: authorityId("css-graph"),
    projectAssetGraphId: authorityId("asset-graph"),
    candidateDiscovery: "nf",
    catalogActive: false,
    selectedAssets: Object.freeze([]),
    authority: Object.freeze({
      sourceSelectionId: authorityId("source-selection"),
      catalogAuthorityId: authorityId("catalog-authority"),
      scannerAuthorityId: authorityId("scanner-authority"),
      harvesterAuthorityId: authorityId("harvester-authority"),
      canonicalPrinterId: authorityId("printer-authority"),
      tailwindAuthorityId: authorityId("tailwind-authority"),
      lightningAuthorityId: authorityId("lightning-authority"),
      toolchainAuthorityId: authorityId("toolchain-authority"),
      nativeBindingAuthorityId: authorityId("native-authority"),
      resolverPolicyId: authorityId("resolver-policy"),
      optimizerPolicyId: authorityId("optimizer-policy"),
      safetyPolicyId: authorityId("safety-policy"),
      limitsId: COLD_STYLE_LIMITS_ID,
      urlRewritePolicyId: authorityId("url-policy"),
    }),
    providerInput: Object.freeze({}),
  }) as unknown as ColdStyleCorpusV1;
}

function harness() {
  let evidenceLabel = "opening";
  const compile = async (request: ColdStyleCompileRequest) => {
    const css = finalStyleCssV1({ revision: 1, bytes: E.encode(".p-4{}") });
    const emittedAssets = finalStyleEmittedAssetManifestV1({ revision: 1, assets: [] });
    const artifact = finalStyleArtifactV1({
      revision: 1,
      cssContentId: css.cssContentId,
      emittedAssetManifestId: emittedAssets.manifestId,
      urlRewritePolicyId: request.corpus.authority.urlRewritePolicyId,
      css,
      emittedAssets,
    });
    return {
      ok: true as const,
      artifact,
      safetyCertificate: finalStyleSafetyCertificateV1({
        revision: 1,
        compileInputId: request.compileInput.compileInputId,
        artifactId: artifact.artifactId,
        safetyPolicyId: request.compileInput.safetyPolicyId,
        inputTrustClasses: ["open-workspace"],
      }),
      work: ZERO_COMPILE_WORK,
      frontier: Object.freeze({ kind: "cold-style-compiler-frontier" as const }),
    };
  };
  const options = {
    async discover() {
      return {
        ok: true as const,
        value: {
          projectCandidates: ["p-4"],
          catalogCandidates: [],
          evidence: evidence(evidenceLabel),
          retainedEvidence: Object.freeze({
            kind: "retained-style-evidence-v1" as const,
            evidenceStateId: id("b3:", `${evidenceLabel}:retained`),
            evidenceId: evidence(evidenceLabel).evidenceId,
            candidateDiscovery: "nf" as const,
          }),
        },
        work: { candidateSourceUnitsScanned: 1, styleEvidenceUnitsRecomputed: 1 },
      };
    },
    async discoverWarm() {
      return {
        ok: true as const,
        value: {
          projectCandidates: ["p-4"],
          catalogCandidates: [],
          evidence: evidence(evidenceLabel),
          retainedEvidence: Object.freeze({
            kind: "retained-style-evidence-v1" as const,
            evidenceStateId: id("b3:", `${evidenceLabel}:retained`),
            evidenceId: evidence(evidenceLabel).evidenceId,
            candidateDiscovery: "nf" as const,
          }),
        },
        work: {
          candidateSourceUnitsScanned: 1,
          styleEvidenceUnitsRecomputed: 1,
          retainedEvidenceUnitsReused: 1,
        },
      };
    },
    compile,
    async compileWarm(request) {
      return {
        ...(await compile(request)),
        warmWork: {
          compilerMutationLocks: 1,
          acceptedFrontierReconstructions: 0,
        },
      };
    },
    async loadAccepted() {
      throw new Error("not used");
    },
    async discardFrontier() {},
    async promoteFrontier() {},
    async discardAcceptedFrontier() {},
    async rekeyAcceptedFrontier() {},
  } satisfies IncrementalStyleProviderOptions;
  return {
    provider: createColdStyleProvider(options),
    setEvidence(label: string) {
      evidenceLabel = label;
    },
  };
}

async function accept(
  provider: ReturnType<typeof harness>["provider"],
  prepared: PreparedColdStyleV1,
): Promise<AcceptedColdStyleMaterialV1> {
  const preparedRevisionId = id("prep3_b3:", "prepared");
  const acceptedRevisionId = id("apr2_b3:", "accepted");
  const bound = await provider.bindSettlement(prepared.settlement, preparedRevisionId);
  if (bound.kind !== "bound") throw new Error("style settlement did not bind");
  const settled = await provider.settle(bound.value, {
    kind: "committed",
    preparedRevisionId,
    acceptedRevisionId,
  });
  if (settled.kind !== "settled") throw new Error("style settlement did not commit");
  return Object.freeze({
    acceptedRevisionId,
    acceptedRecordId: id("aprr3_b3:", "accepted-record"),
    ...prepared.material,
  });
}

describe("project style publication", () => {
  test("a no-addition warm publication reuses immutable accepted bytes and reports current work", async () => {
    const h = harness();
    const selected = corpus();
    const opening = await h.provider.prepare(
      {
        kind: "opening",
        normalizedProjectRevisionId: id("npr2_b3:", "opening"),
        corpus: selected,
      },
      new AbortController().signal,
    );
    if (opening.kind !== "prepared") throw new Error("opening style did not prepare");
    const openingPublication = projectStylePublicationV1(opening.value);
    expect(openingPublication.work).toMatchObject({
      styleObjectsPublishedFresh: 8,
      styleObjectsPublishedReused: 0,
    });

    const accepted = await accept(h.provider, opening.value);
    const artifactOnly = Object.freeze({
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      acceptedStyleState: accepted.artifact,
      epoch: accepted.artifact,
      accumulator: accepted.artifact,
      projection: accepted.artifact,
      evidence: accepted.artifact,
      compileInput: accepted.artifact,
      artifact: accepted.artifact,
      safetyCertificate: accepted.artifact,
    }) as unknown as AcceptedColdStyleMaterialV1;
    const malformed = await h.provider.prepareWarm(
      {
        normalizedProjectRevisionId: id("npr2_b3:", "malformed-family"),
        corpus: selected,
        accepted: artifactOnly,
        changedSourcePaths: [],
        changedAssetPaths: [],
      },
      new AbortController().signal,
    );
    expect(malformed.kind).toBe("held");
    if (malformed.kind !== "held") throw new Error("wrong-family accepted material was not held");
    expect(malformed.diagnostics[0]).toMatchObject({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      message: "accepted style state has missing or unexpected fields",
    });

    h.setEvidence("successor");
    const observed = vi.fn();
    const constructions: { readonly kind: string; readonly encodedByteLength: number }[] = [];
    const { warm, result } = await observeFinalStyleCanonicalConstructionsV1(
      (construction) => constructions.push(construction),
      async () => {
        const warm = await h.provider.prepareWarm(
          {
            normalizedProjectRevisionId: id("npr2_b3:", "successor"),
            corpus: selected,
            accepted,
            changedSourcePaths: ["src/app.tsx"],
            changedAssetPaths: [],
          },
          new AbortController().signal,
        );
        if (warm.kind !== "prepared") throw new Error("warm style did not prepare");
        return { warm, result: projectStylePublicationV1(warm.value, observed) };
      },
    );
    expect(constructions.length).toBeGreaterThan(0);
    expect(constructions.every((construction) => construction.encodedByteLength > 0)).toBe(true);
    expect(
      constructions.filter(({ kind }) => kind === "accumulator" || kind === "artifact"),
    ).toEqual([]);
    expect(projectStylePublicationAuthorityV1(result.publication)).toBe(warm.value.material);
    expect(projectStylePublicationAuthorityV1({ ...result.publication })).toBeUndefined();
    expect(result.work).toMatchObject({
      styleObjectsPublishedFresh: 2,
      styleObjectsPublishedReused: 6,
    });
    expect(result.work.styleObjectBytesPublishedFresh).toBeGreaterThan(0);
    expect(result.work.styleObjectBytesPublishedReused).toBeGreaterThan(0);
    expect(observed).toHaveBeenCalledTimes(8);
    expect(observed.mock.calls.map(([delta]) => delta)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ styleObjectsPublishedFresh: 1, styleObjectsPublishedReused: 0 }),
        expect.objectContaining({ styleObjectsPublishedFresh: 0, styleObjectsPublishedReused: 1 }),
      ]),
    );

    const openingById = new Map(
      openingPublication.publication.objects.map((object) => [object.id, object.bytes]),
    );
    const reused = result.publication.objects.filter((object) => openingById.has(object.id));
    expect(reused).toHaveLength(6);
    for (const object of reused) expect(object.bytes).toEqual(openingById.get(object.id));

    const accumulator = warm.value.material.accumulator;
    const copied = { ...accumulator, candidates: ["forged"] };
    expect(() => encodeStyleCandidateAccumulatorV1(copied)).toThrow(
      "style accumulator id mismatch",
    );
    expect(() =>
      encodeFinalStyleSafetyCertificateV1(
        warm.value.material.artifact as unknown as Parameters<
          typeof encodeFinalStyleSafetyCertificateV1
        >[0],
      ),
    ).toThrow("style safety certificate");

    result.publication.objects[2]!.bytes[0] ^= 1;
    expect(projectStylePublicationV1(warm.value).publication.objects[2]!.bytes).toEqual(
      openingById.get(accumulator.accumulatorId),
    );

    const partialWork: object[] = [];
    expect(() =>
      projectStylePublicationV1(warm.value, (delta) => {
        partialWork.push(delta);
        if (partialWork.length === 3) throw new Error("later publication failure");
      }),
    ).toThrow("later publication failure");
    expect(partialWork).toHaveLength(3);
    expect(partialWork.every(Object.isFrozen)).toBe(true);
  });
});
